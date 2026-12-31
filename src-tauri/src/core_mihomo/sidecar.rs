use std::collections::hash_map::RandomState;
use std::fmt;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::core_mihomo::tun_elevation::{spawn_elevated_mihomo, stop_elevated_mihomo};
use crate::logs::{parse_mihomo_log_line, AppLogBuffer};
use crate::model::TunElevationMode;
use serde::{Deserialize, Serialize};
use serde_json::json;

const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 10;
const HEALTH_POLL_INTERVAL_MS: u64 = 100;

static SECRET_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarError {
    EmptySecret,
    SpawnFailed(String),
    HealthCheckTimeout { port: u16, timeout_ms: u64 },
    HttpError(String),
    ApiError { status: u16, body: String },
    InvalidResponse(String),
    ProcessControl(String),
}

impl fmt::Display for SidecarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptySecret => write!(f, "Mihomo controller secret must not be empty"),
            Self::SpawnFailed(msg) => write!(f, "failed to spawn Mihomo sidecar: {msg}"),
            Self::HealthCheckTimeout { port, timeout_ms } => {
                write!(
                    f,
                    "Mihomo controller on 127.0.0.1:{port} did not become ready within {timeout_ms}ms"
                )
            }
            Self::HttpError(msg) => write!(f, "Mihomo controller HTTP error: {msg}"),
            Self::ApiError { status, body } => {
                write!(f, "Mihomo controller API error (HTTP {status}): {body}")
            }
            Self::InvalidResponse(msg) => {
                write!(f, "invalid Mihomo controller response: {msg}")
            }
            Self::ProcessControl(msg) => write!(f, "Mihomo process control error: {msg}"),
        }
    }
}

impl std::error::Error for SidecarError {}

pub fn generate_controller_secret() -> String {
    let mut bytes = [0u8; 32];

    #[cfg(unix)]
    let filled_from_os = {
        use std::io::Read;
        std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut bytes))
            .is_ok()
    };

    #[cfg(not(unix))]
    let filled_from_os = false;

    if !filled_from_os {
        let pid = std::process::id();
        for chunk in bytes.chunks_exact_mut(8) {
            let state = RandomState::new();
            let mut hasher = state.build_hasher();
            let seq = SECRET_COUNTER.fetch_add(1, Ordering::Relaxed);
            hasher.write_u64(seq);
            hasher.write_u32(pid);
            chunk.copy_from_slice(&hasher.finish().to_le_bytes());
        }
    }

    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn encode_path_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len() * 3);
    for byte in segment.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

#[derive(Debug, Deserialize)]
struct DelayResponse {
    delay: u32,
}

#[derive(Debug, Deserialize)]
struct VersionResponse {
    version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveConnectionInfo {
    pub id: String,
    pub host: String,
    pub dst_port: String,
    pub network: String,
    pub rule: String,
    pub chains: Vec<String>,
    pub upload: u64,
    pub download: u64,
    pub start: String,
    #[serde(default)]
    pub process: String,
    #[serde(default)]
    pub dst_ip: String,
    #[serde(default)]
    pub src_port: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MihomoConnectionsSnapshot {
    pub download_total: u64,
    pub upload_total: u64,
    pub memory: u64,
    pub connections: Vec<ActiveConnectionInfo>,
}

#[derive(Debug, Deserialize)]
struct RawConnectionsResponse {
    #[serde(rename = "downloadTotal", default)]
    download_total: u64,
    #[serde(rename = "uploadTotal", default)]
    upload_total: u64,
    #[serde(default)]
    memory: u64,
    #[serde(default)]
    connections: Option<Vec<RawConnectionItem>>,
}

#[derive(Debug, Deserialize)]
struct RawConnectionMetadata {
    #[serde(default)]
    network: String,
    #[serde(default)]
    host: String,
    #[serde(rename = "destinationIP", default)]
    destination_ip: String,
    #[serde(rename = "destinationPort", default)]
    destination_port: String,
    #[serde(rename = "sourcePort", default)]
    source_port: String,
    #[serde(default)]
    process: String,
    #[serde(rename = "processPath", default)]
    process_path: String,
}

#[derive(Debug, Deserialize)]
struct RawConnectionItem {
    #[serde(default)]
    id: String,
    metadata: Option<RawConnectionMetadata>,
    #[serde(default)]
    upload: u64,
    #[serde(default)]
    download: u64,
    #[serde(default)]
    start: String,
    #[serde(default)]
    chains: Vec<String>,
    #[serde(default)]
    rule: String,
    #[serde(rename = "rulePayload", default)]
    rule_payload: String,
}

pub struct MihomoController {
    controller_port: u16,
    secret: String,
    binary_path: Option<PathBuf>,
    work_dir: Option<PathBuf>,
    elevated: bool,
    client: reqwest::Client,
    child: Mutex<Option<Child>>,
}

impl MihomoController {
    pub fn from_existing(controller_port: u16, secret: String) -> Result<Self, SidecarError> {
        if secret.trim().is_empty() {
            return Err(SidecarError::EmptySecret);
        }

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .no_proxy()
            .build()
            .map_err(|e| SidecarError::HttpError(format!("failed to build HTTP client: {e}")))?;

        Ok(Self {
            controller_port,
            secret,
            binary_path: None,
            work_dir: None,
            elevated: false,
            client,
            child: Mutex::new(None),
        })
    }

    pub fn is_elevated(&self) -> bool {
        self.elevated
    }

    pub async fn start_elevated(
        binary_path: &Path,
        work_dir: &Path,
        config_path: &Path,
        controller_port: u16,
        secret: String,
        health_timeout: Duration,
        mode: TunElevationMode,
    ) -> Result<Self, SidecarError> {
        if secret.trim().is_empty() {
            return Err(SidecarError::EmptySecret);
        }

        let bin_owned = binary_path.to_path_buf();
        let work_owned = work_dir.to_path_buf();
        let cfg_owned = config_path.to_path_buf();
        tokio::task::spawn_blocking(move || {
            spawn_elevated_mihomo(&bin_owned, &work_owned, &cfg_owned, mode)
        })
        .await
        .map_err(|e| SidecarError::SpawnFailed(format!("elevated spawn task panicked: {e}")))?
        .map_err(SidecarError::SpawnFailed)?;

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .no_proxy()
            .build()
            .map_err(|e| SidecarError::HttpError(format!("failed to build HTTP client: {e}")))?;

        let controller = Self {
            controller_port,
            secret,
            binary_path: Some(binary_path.to_path_buf()),
            work_dir: Some(work_dir.to_path_buf()),
            elevated: true,
            client,
            child: Mutex::new(None),
        };

        let deadline = Instant::now() + health_timeout;
        loop {
            if controller.get_version().await.is_ok() {
                return Ok(controller);
            }
            if Instant::now() >= deadline {
                let _ = controller.stop();
                return Err(SidecarError::HealthCheckTimeout {
                    port: controller_port,
                    timeout_ms: health_timeout.as_millis() as u64,
                });
            }
            tokio::time::sleep(Duration::from_millis(HEALTH_POLL_INTERVAL_MS)).await;
        }
    }

    pub async fn start(
        binary_path: &Path,
        work_dir: &Path,
        config_path: &Path,
        controller_port: u16,
        secret: String,
        health_timeout: Duration,
    ) -> Result<Self, SidecarError> {
        Self::start_with_logs(
            binary_path,
            work_dir,
            config_path,
            controller_port,
            secret,
            health_timeout,
            None,
        )
        .await
    }

    pub async fn start_with_logs(
        binary_path: &Path,
        work_dir: &Path,
        config_path: &Path,
        controller_port: u16,
        secret: String,
        health_timeout: Duration,
        log_sink: Option<Arc<AppLogBuffer>>,
    ) -> Result<Self, SidecarError> {
        if secret.trim().is_empty() {
            return Err(SidecarError::EmptySecret);
        }

        let mut child = Command::new(binary_path)
            .arg("-d")
            .arg(work_dir)
            .arg("-f")
            .arg(config_path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                SidecarError::SpawnFailed(format!(
                    "failed to spawn `{}`: {e}",
                    binary_path.display()
                ))
            })?;

        if let Some(stdout) = child.stdout.take() {
            let sink = log_sink.clone();
            tokio::task::spawn_blocking(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(ref buf) = sink {
                        let (lvl, msg) = parse_mihomo_log_line(&line);
                        if !msg.is_empty() {
                            let _ = buf.push(&lvl, "mihomo", msg);
                        }
                    }
                }
            });
        }

        if let Some(stderr) = child.stderr.take() {
            let sink = log_sink;
            tokio::task::spawn_blocking(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(ref buf) = sink {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let (mut lvl, msg) = parse_mihomo_log_line(trimmed);
                        if !trimmed.contains("level=") {
                            lvl = "warn".to_string();
                        }
                        if !msg.is_empty() {
                            let _ = buf.push(&lvl, "mihomo", msg);
                        }
                    }
                }
            });
        }

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .no_proxy()
            .build()
            .map_err(|e| SidecarError::HttpError(format!("failed to build HTTP client: {e}")))?;

        let controller = Self {
            controller_port,
            secret,
            binary_path: Some(binary_path.to_path_buf()),
            work_dir: Some(work_dir.to_path_buf()),
            elevated: false,
            client,
            child: Mutex::new(Some(child)),
        };

        if let Err(err) = controller.wait_for_ready(health_timeout).await {
            let _ = controller.stop();
            return Err(err);
        }

        Ok(controller)
    }

    async fn wait_for_ready(&self, timeout: Duration) -> Result<(), SidecarError> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(mut guard) = self.child.lock() {
                if let Some(child) = guard.as_mut() {
                    if let Ok(Some(status)) = child.try_wait() {
                        return Err(SidecarError::SpawnFailed(format!(
                            "Mihomo sidecar exited prematurely with status {status}"
                        )));
                    }
                }
            }

            if matches!(self.health_check().await, Ok(true)) {
                return Ok(());
            }

            if Instant::now() >= deadline {
                return Err(SidecarError::HealthCheckTimeout {
                    port: self.controller_port,
                    timeout_ms: timeout.as_millis().min(u64::MAX as u128) as u64,
                });
            }

            tokio::time::sleep(Duration::from_millis(HEALTH_POLL_INTERVAL_MS)).await;
        }
    }

    pub fn controller_port(&self) -> u16 {
        self.controller_port
    }

    pub fn binary_path(&self) -> Option<&Path> {
        self.binary_path.as_deref()
    }

    pub fn work_dir(&self) -> Option<&Path> {
        self.work_dir.as_deref()
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.controller_port)
    }

    fn auth_header(&self) -> String {
        format!("Bearer {}", self.secret)
    }

    pub async fn health_check(&self) -> Result<bool, SidecarError> {
        let url = format!("{}/version", self.base_url());
        let resp = self
            .client
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        Ok(resp.status().is_success())
    }

    pub async fn get_version(&self) -> Result<String, SidecarError> {
        let url = format!("{}/version", self.base_url());
        let resp = self
            .client
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(SidecarError::ApiError {
                status: status.as_u16(),
                body,
            });
        }

        let parsed: VersionResponse = resp
            .json()
            .await
            .map_err(|e| SidecarError::InvalidResponse(e.to_string()))?;
        Ok(parsed.version)
    }

    pub async fn reload_config(&self, path: &Path) -> Result<(), SidecarError> {
        let url = format!("{}/configs?force=true", self.base_url());
        let resp = self
            .client
            .put(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .json(&json!({ "path": path.to_string_lossy() }))
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        ensure_success(resp).await
    }

    pub async fn select_node(
        &self,
        group_name: &str,
        node_name: &str,
    ) -> Result<(), SidecarError> {
        let encoded_group = encode_path_segment(group_name);
        let url = format!("{}/proxies/{encoded_group}", self.base_url());
        let resp = self
            .client
            .put(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .json(&json!({ "name": node_name }))
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        ensure_success(resp).await
    }

    pub async fn test_node_delay(
        &self,
        node_name: &str,
        url: &str,
        timeout_ms: u64,
    ) -> Result<u32, SidecarError> {
        let encoded_node = encode_path_segment(node_name);
        let endpoint = format!("{}/proxies/{encoded_node}/delay", self.base_url());
        let timeout_str = timeout_ms.to_string();
        let req_timeout = Duration::from_millis(timeout_ms.saturating_add(3_000));

        let resp = self
            .client
            .get(&endpoint)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .query(&[("url", url), ("timeout", timeout_str.as_str())])
            .timeout(req_timeout)
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(SidecarError::ApiError {
                status: status.as_u16(),
                body,
            });
        }

        let parsed: DelayResponse = resp
            .json()
            .await
            .map_err(|e| SidecarError::InvalidResponse(e.to_string()))?;
        Ok(parsed.delay)
    }

    pub async fn get_connections(&self) -> Result<MihomoConnectionsSnapshot, SidecarError> {
        let url = format!("{}/connections", self.base_url());
        let resp = self
            .client
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(SidecarError::ApiError {
                status: status.as_u16(),
                body,
            });
        }

        let parsed: RawConnectionsResponse = resp
            .json()
            .await
            .map_err(|e| SidecarError::InvalidResponse(e.to_string()))?;

        let connections = parsed
            .connections
            .unwrap_or_default()
            .into_iter()
            .map(|c| {
                let meta = c.metadata.unwrap_or(RawConnectionMetadata {
                    network: String::new(),
                    host: String::new(),
                    destination_ip: String::new(),
                    destination_port: String::new(),
                    source_port: String::new(),
                    process: String::new(),
                    process_path: String::new(),
                });
                let dst_ip = meta.destination_ip.clone();
                let src_port = meta.source_port.parse::<u16>().unwrap_or(0);
                let proc_name = if !meta.process.trim().is_empty() {
                    meta.process.trim().to_string()
                } else if !meta.process_path.trim().is_empty() {
                    meta.process_path
                        .trim()
                        .rsplit(['/', '\\'])
                        .next()
                        .unwrap_or("")
                        .to_string()
                } else {
                    String::new()
                };
                let host = if !meta.host.trim().is_empty() {
                    meta.host
                } else {
                    meta.destination_ip
                };
                let rule = if c.rule_payload.trim().is_empty() {
                    c.rule
                } else if c.rule.trim().is_empty() {
                    c.rule_payload
                } else {
                    format!("{} ({})", c.rule, c.rule_payload)
                };
                ActiveConnectionInfo {
                    id: c.id,
                    host,
                    dst_port: meta.destination_port,
                    network: meta.network,
                    rule,
                    chains: c.chains,
                    upload: c.upload,
                    download: c.download,
                    start: c.start,
                    process: proc_name,
                    dst_ip,
                    src_port,
                }
            })
            .collect();

        Ok(MihomoConnectionsSnapshot {
            download_total: parsed.download_total,
            upload_total: parsed.upload_total,
            memory: parsed.memory,
            connections,
        })
    }

    pub async fn close_connection(&self, id: &str) -> Result<(), SidecarError> {
        let encoded_id = encode_path_segment(id);
        let url = format!("{}/connections/{encoded_id}", self.base_url());
        let resp = self
            .client
            .delete(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        ensure_success(resp).await
    }

    pub async fn close_all_connections(&self) -> Result<(), SidecarError> {
        let url = format!("{}/connections", self.base_url());
        let resp = self
            .client
            .delete(&url)
            .header(reqwest::header::AUTHORIZATION, self.auth_header())
            .send()
            .await
            .map_err(|e| SidecarError::HttpError(e.to_string()))?;

        ensure_success(resp).await
    }

    pub fn stop(&self) -> Result<(), SidecarError> {
        if self.elevated {
            if let Some(ref wd) = self.work_dir {
                stop_elevated_mihomo(wd);
            }
        }

        let mut guard = self
            .child
            .lock()
            .map_err(|e| SidecarError::ProcessControl(format!("child mutex poisoned: {e}")))?;

        if let Some(mut child) = guard.take() {
            match child.try_wait() {
                Ok(Some(_)) => {}
                Ok(None) => {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SidecarError::ProcessControl(e.to_string()));
                }
            }
        }

        Ok(())
    }
}

async fn ensure_success(resp: reqwest::Response) -> Result<(), SidecarError> {
    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else {
        let body = resp.text().await.unwrap_or_default();
        Err(SidecarError::ApiError {
            status: status.as_u16(),
            body,
        })
    }
}

impl Drop for MihomoController {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path as AxumPath, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::{delete, get, put};
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex as StdMutex};

    #[derive(Clone, Default)]
    struct MockState {
        expected_secret: String,
        reloaded_paths: Arc<StdMutex<Vec<String>>>,
        selected_nodes: Arc<StdMutex<Vec<(String, String)>>>,
        delay_queries: Arc<StdMutex<Vec<(String, String, String)>>>,
        closed_connections: Arc<StdMutex<Vec<String>>>,
        closed_all: Arc<StdMutex<bool>>,
    }

    fn verify_auth(headers: &HeaderMap, expected_secret: &str) -> Result<(), StatusCode> {
        let expected = format!("Bearer {expected_secret}");
        match headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
        {
            Some(actual) if actual == expected => Ok(()),
            _ => Err(StatusCode::UNAUTHORIZED),
        }
    }

    #[test]
    fn test_generate_controller_secret_is_non_empty_and_unique() {
        let s1 = generate_controller_secret();
        let s2 = generate_controller_secret();
        assert!(s1.len() >= 32, "secret should have at least 32 chars");
        assert_ne!(s1, s2, "consecutive secrets should be distinct");
        assert!(s1.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn test_from_existing_rejects_empty_secret() {
        let err = MihomoController::from_existing(19090, "  ".to_string())
            .err()
            .expect("empty secret must fail");
        assert_eq!(err, SidecarError::EmptySecret);
    }

    #[tokio::test]
    async fn test_mihomo_controller_rest_api_with_bearer_auth() {
        let secret = "test-secret-xyz".to_string();
        let state = MockState {
            expected_secret: secret.clone(),
            ..Default::default()
        };

        let app = Router::new()
            .route(
                "/version",
                get(|State(st): State<MockState>, headers: HeaderMap| async move {
                    if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                        return (code, Json(json!({ "message": "unauthorized" })));
                    }
                    (StatusCode::OK, Json(json!({ "version": "1.18.0" })))
                }),
            )
            .route(
                "/configs",
                put(
                    |State(st): State<MockState>,
                     headers: HeaderMap,
                     Query(params): Query<HashMap<String, String>>,
                     Json(body): Json<Value>| async move {
                        if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                            return code;
                        }
                        if params.get("force").map(String::as_str) != Some("true") {
                            return StatusCode::BAD_REQUEST;
                        }
                        if let Some(p) = body.get("path").and_then(|v| v.as_str()) {
                            st.reloaded_paths.lock().unwrap().push(p.to_string());
                            StatusCode::NO_CONTENT
                        } else {
                            StatusCode::BAD_REQUEST
                        }
                    },
                ),
            )
            .route(
                "/proxies/{group}",
                put(
                    |State(st): State<MockState>,
                     headers: HeaderMap,
                     AxumPath(group): AxumPath<String>,
                     Json(body): Json<Value>| async move {
                        if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                            return code;
                        }
                        if let Some(name) = body.get("name").and_then(|v| v.as_str()) {
                            st.selected_nodes
                                .lock()
                                .unwrap()
                                .push((group, name.to_string()));
                            StatusCode::NO_CONTENT
                        } else {
                            StatusCode::BAD_REQUEST
                        }
                    },
                ),
            )
            .route(
                "/proxies/{node}/delay",
                get(
                    |State(st): State<MockState>,
                     headers: HeaderMap,
                     AxumPath(node): AxumPath<String>,
                     Query(params): Query<HashMap<String, String>>| async move {
                        if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                            return (code, Json(json!({ "message": "unauthorized" })));
                        }
                        let url = params.get("url").cloned().unwrap_or_default();
                        let timeout = params.get("timeout").cloned().unwrap_or_default();
                        st.delay_queries
                            .lock()
                            .unwrap()
                            .push((node, url, timeout));
                        (StatusCode::OK, Json(json!({ "delay": 42 })))
                    },
                ),
            )
            .route(
                "/connections",
                get(|State(st): State<MockState>, headers: HeaderMap| async move {
                    if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                        return (code, Json(json!({ "message": "unauthorized" })));
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "downloadTotal": 20480,
                            "uploadTotal": 4096,
                            "memory": 33554432,
                            "connections": [
                                {
                                    "id": "conn-1",
                                    "metadata": {
                                        "network": "tcp",
                                        "host": "github.com",
                                        "destinationIP": "140.82.121.4",
                                        "destinationPort": "443"
                                    },
                                    "upload": 1024,
                                    "download": 8192,
                                    "start": "2026-01-01T00:00:00Z",
                                    "chains": ["sub_a::US 01", "ch_main_fast"],
                                    "rule": "DOMAIN-SUFFIX",
                                    "rulePayload": "github.com"
                                }
                            ]
                        })),
                    )
                })
                .delete(|State(st): State<MockState>, headers: HeaderMap| async move {
                    if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                        return code;
                    }
                    *st.closed_all.lock().unwrap() = true;
                    StatusCode::NO_CONTENT
                }),
            )
            .route(
                "/connections/{id}",
                delete(
                    |State(st): State<MockState>,
                     headers: HeaderMap,
                     AxumPath(id): AxumPath<String>| async move {
                        if let Err(code) = verify_auth(&headers, &st.expected_secret) {
                            return code;
                        }
                        st.closed_connections.lock().unwrap().push(id);
                        StatusCode::NO_CONTENT
                    },
                ),
            )
            .with_state(state.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock controller");
        let port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let controller = MihomoController::from_existing(port, secret.clone())
            .expect("create controller client");

        assert!(controller.health_check().await.expect("health check"));
        assert_eq!(
            controller.get_version().await.expect("get_version"),
            "1.18.0"
        );

        controller
            .reload_config(Path::new("/tmp/mihomo-runtime.yaml"))
            .await
            .expect("reload_config should succeed");

        controller
            .select_node("ch_ai_fixed", "sub_a::US 01")
            .await
            .expect("select_node should succeed");

        let delay = controller
            .test_node_delay("sub_a::US 01", "https://www.gstatic.com/generate_204", 3000)
            .await
            .expect("test_node_delay should succeed");
        assert_eq!(delay, 42);

        let conns = controller
            .get_connections()
            .await
            .expect("get_connections should succeed");
        assert_eq!(conns.download_total, 20480);
        assert_eq!(conns.upload_total, 4096);
        assert_eq!(conns.memory, 33554432);
        assert_eq!(conns.connections.len(), 1);
        assert_eq!(conns.connections[0].host, "github.com");
        assert_eq!(conns.connections[0].dst_port, "443");
        assert_eq!(conns.connections[0].rule, "DOMAIN-SUFFIX (github.com)");

        controller
            .close_connection("conn-1")
            .await
            .expect("close_connection should succeed");
        controller
            .close_all_connections()
            .await
            .expect("close_all_connections should succeed");
        assert_eq!(
            state.closed_connections.lock().unwrap().as_slice(),
            &["conn-1".to_string()]
        );
        assert!(*state.closed_all.lock().unwrap());

        // Wrong secret should be rejected with 401 ApiError
        let bad_controller = MihomoController::from_existing(port, "wrong-secret".to_string())
            .expect("create bad controller");
        let err = bad_controller
            .select_node("ch_ai_fixed", "sub_a::US 01")
            .await
            .expect_err("wrong secret must fail");
        assert!(matches!(err, SidecarError::ApiError { status: 401, .. }));

        server_handle.abort();

        assert_eq!(
            state.reloaded_paths.lock().unwrap().as_slice(),
            &["/tmp/mihomo-runtime.yaml".to_string()]
        );
        assert_eq!(
            state.selected_nodes.lock().unwrap().as_slice(),
            &[("ch_ai_fixed".to_string(), "sub_a::US 01".to_string())]
        );
        assert_eq!(
            state.delay_queries.lock().unwrap().as_slice(),
            &[(
                "sub_a::US 01".to_string(),
                "https://www.gstatic.com/generate_204".to_string(),
                "3000".to_string()
            )]
        );
    }
}
