use crate::model::ListenPolicy;
use crate::pac::compiler::{compile_pac, PacCompileInput};
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use serde::Serialize;
use std::fmt;
use std::net::IpAddr;
use std::sync::{Arc, RwLock};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

const MAX_PORT_FALLBACK_ATTEMPTS: u16 = 20;

#[derive(Debug)]
pub enum PacError {
    Io(std::io::Error),
    BindFailed(String),
}

impl fmt::Display for PacError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PacError::Io(e) => write!(f, "PAC server I/O error: {}", e),
            PacError::BindFailed(msg) => write!(f, "PAC server bind failed: {}", msg),
        }
    }
}

impl std::error::Error for PacError {}

impl From<std::io::Error> for PacError {
    fn from(value: std::io::Error) -> Self {
        PacError::Io(value)
    }
}

impl Serialize for PacError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type PacResult<T> = Result<T, PacError>;

#[derive(Debug, Clone)]
pub struct SharedPacState {
    inner: Arc<RwLock<PacRuntimeState>>,
}

#[derive(Debug, Clone)]
struct PacRuntimeState {
    compiled_script: String,
    revision: u64,
}

impl SharedPacState {
    pub fn new(input: PacCompileInput) -> Self {
        let compiled_script = compile_pac(&input);
        Self {
            inner: Arc::new(RwLock::new(PacRuntimeState {
                compiled_script,
                revision: 1,
            })),
        }
    }

    pub fn update(&self, input: PacCompileInput) -> u64 {
        let compiled_script = compile_pac(&input);
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.compiled_script = compiled_script;
        guard.revision = guard.revision.saturating_add(1);
        guard.revision
    }

    pub fn revision(&self) -> u64 {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.revision
    }

    pub fn compiled_script(&self) -> String {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.compiled_script.clone()
    }
}

/// Extracts the host portion from an HTTP `Host` header (stripping `:port`).
fn extract_request_host(host_header: &str) -> Option<String> {
    let trimmed = host_header.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.starts_with('[') {
        let end = trimmed.find(']')?;
        let bracketed = &trimmed[..=end];
        return Some(bracketed.to_string());
    }

    let host = match trimmed.rsplit_once(':') {
        Some((h, port_str)) if !h.is_empty() && port_str.chars().all(|c| c.is_ascii_digit()) => h,
        _ => trimmed,
    };

    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

fn is_loopback_request_host(host: &str) -> bool {
    let unbracketed = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();

    if unbracketed.is_empty()
        || unbracketed == "localhost"
        || unbracketed == "127.0.0.1"
        || unbracketed == "::1"
        || unbracketed == "0.0.0.0"
    {
        return true;
    }

    if let Ok(ip) = unbracketed.parse::<IpAddr>() {
        return ip.is_loopback() || ip.is_unspecified();
    }

    false
}

/// Rewrites loopback proxy directives (`127.0.0.1` / `localhost`) to the request's LAN host.
pub(crate) fn rewrite_pac_for_request_host(script: &str, host_header: Option<&str>) -> String {
    let Some(raw_host) = host_header.and_then(extract_request_host) else {
        return script.to_string();
    };

    if is_loopback_request_host(&raw_host) {
        return script.to_string();
    }

    script
        .replace("PROXY 127.0.0.1:", &format!("PROXY {}:", raw_host))
        .replace("SOCKS5 127.0.0.1:", &format!("SOCKS5 {}:", raw_host))
        .replace("PROXY localhost:", &format!("PROXY {}:", raw_host))
        .replace("SOCKS5 localhost:", &format!("SOCKS5 {}:", raw_host))
}

async fn serve_pac(
    State(state): State<SharedPacState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let host_header = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let script = state.compiled_script();
    let body = rewrite_pac_for_request_host(&script, host_header);

    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/x-ns-proxy-autoconfig; charset=utf-8"),
    );
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, max-age=0"),
    );
    resp_headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));

    (StatusCode::OK, resp_headers, body)
}

async fn bind_with_fallback(policy: &ListenPolicy, preferred_port: u16) -> PacResult<TcpListener> {
    if preferred_port == 0 {
        let addr = policy.socket_addr(0);
        return TcpListener::bind(addr)
            .await
            .map_err(|e| PacError::BindFailed(format!("{}: {}", addr, e)));
    }

    for offset in 0..MAX_PORT_FALLBACK_ATTEMPTS {
        let Some(candidate) = preferred_port.checked_add(offset) else {
            break;
        };
        let addr = policy.socket_addr(candidate);
        match TcpListener::bind(addr).await {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => continue,
            Err(e) => return Err(PacError::BindFailed(format!("{}: {}", addr, e))),
        }
    }

    // All preferred range ports busy -> fall back to OS ephemeral port
    let addr = policy.socket_addr(0);
    TcpListener::bind(addr)
        .await
        .map_err(|e| PacError::BindFailed(format!("ephemeral fallback {}: {}", addr, e)))
}

pub struct PacServer;

pub struct PacServerHandle {
    port: u16,
    policy: ListenPolicy,
    state: SharedPacState,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl PacServerHandle {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn revision(&self) -> u64 {
        self.state.revision()
    }

    pub fn url(&self) -> String {
        let host = match self.policy {
            ListenPolicy::LoopbackOnly | ListenPolicy::LanAll => "127.0.0.1".to_string(),
            ListenPolicy::Custom(IpAddr::V4(v4)) => v4.to_string(),
            ListenPolicy::Custom(IpAddr::V6(v6)) => format!("[{}]", v6),
        };
        format!(
            "http://{}:{}/proxy.pac?rev={}",
            host,
            self.port,
            self.state.revision()
        )
    }

    pub fn update_state(&self, input: PacCompileInput) -> u64 {
        self.state.update(input)
    }

    pub fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for PacServerHandle {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl PacServer {
    pub async fn start(
        policy: ListenPolicy,
        port: u16,
        state: SharedPacState,
    ) -> PacResult<PacServerHandle> {
        let listener = bind_with_fallback(&policy, port).await?;
        let actual_port = listener.local_addr()?.port();

        let router = Router::new()
            .route("/proxy.pac", get(serve_pac))
            .with_state(state.clone());

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        Ok(PacServerHandle {
            port: actual_port,
            policy,
            state,
            shutdown_tx: Some(shutdown_tx),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        AppGroup, ProxyMode, ProxyProtocol, RuleAction, RuleItem, RuleSource, RuleType,
    };
    use crate::pac::compiler::ProxyTarget;
    use std::collections::BTreeMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    fn sample_input() -> PacCompileInput {
        PacCompileInput {
            proxy_mode: ProxyMode::Whitelist,
            default_target: ProxyTarget {
                id: "default".to_string(),
                protocol: ProxyProtocol::Http,
                host: "127.0.0.1".to_string(),
                port: 17890,
            },
            targets: BTreeMap::new(),
            groups: vec![AppGroup {
                id: "grp_gh".to_string(),
                name: "GitHub".to_string(),
                category: "dev".to_string(),
                icon: None,
                enabled: true,
                is_preset: false,
                target_id: None,
                rules: vec![RuleItem {
                    id: "r_gh".to_string(),
                    rule_type: RuleType::DomainSuffix,
                    pattern: "github.com".to_string(),
                    action: RuleAction::Proxy,
                    enabled: true,
                    target_id: None,
                    source: RuleSource::Manual,
                    note: None,
                }],
            }],
            diagnostic: None,
        }
    }

    #[tokio::test]
    async fn test_pac_server_rewrites_proxy_host_for_lan_request() {
        let state = SharedPacState::new(sample_input());
        let handle = PacServer::start(ListenPolicy::LoopbackOnly, 0, state)
            .await
            .expect("PAC server should start");
        let port = handle.port();

        // Send HTTP GET /proxy.pac with LAN Host header
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("should connect to PAC server");
        let req = "GET /proxy.pac HTTP/1.1\r\nHost: 192.168.1.10:17888\r\nConnection: close\r\n\r\n";
        stream.write_all(req.as_bytes()).await.unwrap();

        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();

        let lower = resp.to_ascii_lowercase();
        assert!(
            resp.starts_with("HTTP/1.1 200"),
            "Expected 200 OK, got: {}",
            resp
        );
        assert!(
            lower.contains("content-type: application/x-ns-proxy-autoconfig; charset=utf-8"),
            "Expected PAC Content-Type header, got: {}",
            resp
        );
        assert!(
            lower.contains("cache-control: no-store, max-age=0"),
            "Expected no-store Cache-Control header, got: {}",
            resp
        );
        assert!(
            resp.contains("PROXY 192.168.1.10:17890"),
            "Expected rewritten LAN proxy host in PAC body, got: {}",
            resp
        );
        // Ensure LAN bypass check for "localhost" wasn't corrupted
        assert!(resp.contains("h === \"localhost\""));

        // Loopback request should keep 127.0.0.1
        let mut local_stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("should connect to PAC server");
        let local_req = format!(
            "GET /proxy.pac?rev=1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            port
        );
        local_stream.write_all(local_req.as_bytes()).await.unwrap();
        let mut local_resp = String::new();
        local_stream.read_to_string(&mut local_resp).await.unwrap();
        assert!(local_resp.contains("PROXY 127.0.0.1:17890"));

        handle.shutdown();
    }

    #[tokio::test]
    async fn test_pac_server_port_conflict_fallback_and_revision_update() {
        // Occupy an ephemeral port
        let occupied = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let busy_port = occupied.local_addr().unwrap().port();

        let state = SharedPacState::new(sample_input());
        let handle = PacServer::start(ListenPolicy::LoopbackOnly, busy_port, state)
            .await
            .expect("PAC server should fall back to next available port");

        assert_ne!(handle.port(), busy_port);
        assert!(handle.url().contains(&format!(":{}/proxy.pac?rev=1", handle.port())));

        let mut updated = sample_input();
        updated.proxy_mode = ProxyMode::Direct;
        let rev = handle.update_state(updated);
        assert_eq!(rev, 2);
        assert!(handle.url().ends_with("?rev=2"));

        drop(occupied);
        handle.shutdown();
    }
}
