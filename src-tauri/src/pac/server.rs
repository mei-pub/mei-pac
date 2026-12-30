use crate::model::{AppGroup, ListenPolicy, RuleAction, RuleType, BROWSER_DEFAULT_GROUP_ID};
use crate::pac::compiler::{compile_pac, PacCompileInput};
use axum::extract::{ConnectInfo, Path as AxumPath, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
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

/// Validates that a host string is either a valid IP literal (with optional `[...]` for IPv6)
/// or a valid RFC-1123 hostname (preventing JS injection via crafted `Host` headers).
fn is_valid_pac_proxy_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }

    if host.starts_with('[') && host.ends_with(']') {
        let inner = &host[1..host.len() - 1];
        return inner.parse::<std::net::Ipv6Addr>().is_ok();
    }

    if host.parse::<IpAddr>().is_ok() {
        return true;
    }

    // RFC-1123 hostname: dot-separated labels of 1..=63 ASCII alphanumerics or '-',
    // not starting or ending with '-'.
    host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

/// Extracts and validates the host portion from an HTTP `Host` header (stripping `:port`).
fn extract_request_host(host_header: &str) -> Option<String> {
    let trimmed = host_header.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if trimmed.starts_with('[') {
        let end = trimmed.find(']')?;
        let rest = &trimmed[end + 1..];
        if !rest.is_empty() {
            let port_str = rest.strip_prefix(':')?;
            if port_str.is_empty() || !port_str.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
        }
        &trimmed[..=end]
    } else {
        match trimmed.rsplit_once(':') {
            Some((h, port_str))
                if !h.is_empty()
                    && !port_str.is_empty()
                    && port_str.chars().all(|c| c.is_ascii_digit()) =>
            {
                h
            }
            _ => trimmed,
        }
    };

    if is_valid_pac_proxy_host(candidate) {
        Some(candidate.to_string())
    } else {
        None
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeHealthResponse {
    pub status: String,
    pub app: String,
    pub version: String,
    pub proxy_mode: String,
    pub pac_port: u16,
    pub pac_revision: u64,
    #[serde(default)]
    pub browser_proxy_port: u16,
    #[serde(default)]
    pub browser_channels_count: usize,
    #[serde(default)]
    pub has_embedded_core: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeGroupSummary {
    pub id: String,
    pub name: String,
    pub category: String,
    pub enabled: bool,
    pub is_preset: bool,
    pub rule_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBrowserChannel {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub strategy_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBrowserStateResponse {
    pub browser_proxy_port: u16,
    pub has_embedded_core: bool,
    pub default_group_id: String,
    pub channels: Vec<BridgeBrowserChannel>,
    pub groups: Vec<AppGroup>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeMatchGroupRequest {
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub hosts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeMatchGroupResponse {
    pub group_id: String,
    pub group_name: String,
    pub matched_by: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeRuleInput {
    pub pattern: String,
    #[serde(default)]
    pub rule_type: Option<RuleType>,
    #[serde(default)]
    pub action: Option<RuleAction>,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBrowserAddRulesRequest {
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub new_group_name: Option<String>,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub rules: Vec<BridgeRuleInput>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBrowserUpdateRuleRequest {
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default)]
    pub rule_type: Option<RuleType>,
    #[serde(default)]
    pub action: Option<RuleAction>,
    #[serde(default)]
    pub target_id: Option<Option<String>>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub new_group_id: Option<String>,
    #[serde(default)]
    pub note: Option<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBrowserMutationResponse {
    pub ok: bool,
    pub added: usize,
    pub skipped_duplicates: usize,
    pub group_id: String,
    pub group_name: String,
    #[serde(default)]
    pub rule_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBatchAddRequest {
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub new_group_name: Option<String>,
    #[serde(default)]
    pub rule_type: Option<RuleType>,
    #[serde(default)]
    pub action: Option<RuleAction>,
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(default)]
    pub rules: Vec<BridgeRuleInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeBatchAddResponse {
    pub ok: bool,
    pub added: usize,
    pub skipped_duplicates: usize,
    pub group_id: String,
    pub group_name: String,
    pub pac_revision: u64,
}

pub type BridgeFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

pub trait ExtensionBridgeHandler: Send + Sync {
    fn health(&self) -> BridgeHealthResponse;
    fn list_groups(&self) -> Vec<BridgeGroupSummary>;
    fn batch_add_rules(
        &self,
        req: BridgeBatchAddRequest,
    ) -> BridgeFuture<Result<BridgeBatchAddResponse, String>>;

    fn browser_state(&self) -> BridgeBrowserStateResponse {
        BridgeBrowserStateResponse {
            browser_proxy_port: 17895,
            has_embedded_core: cfg!(feature = "core-mihomo"),
            default_group_id: BROWSER_DEFAULT_GROUP_ID.to_string(),
            channels: Vec::new(),
            groups: Vec::new(),
        }
    }

    fn match_browser_group(&self, _req: BridgeMatchGroupRequest) -> BridgeMatchGroupResponse {
        BridgeMatchGroupResponse {
            group_id: BROWSER_DEFAULT_GROUP_ID.to_string(),
            group_name: "浏览器默认".to_string(),
            matched_by: "default".to_string(),
            reason: "未匹配到特定分组，已自动归入内置默认分组".to_string(),
        }
    }

    fn browser_add_rules(
        &self,
        _req: BridgeBrowserAddRulesRequest,
    ) -> BridgeFuture<Result<BridgeBrowserMutationResponse, String>> {
        Box::pin(async { Err("Browser bridge not implemented".to_string()) })
    }

    fn browser_update_rule(
        &self,
        _group_id: String,
        _rule_id: String,
        _req: BridgeBrowserUpdateRuleRequest,
    ) -> BridgeFuture<Result<BridgeBrowserMutationResponse, String>> {
        Box::pin(async { Err("Browser bridge not implemented".to_string()) })
    }

    fn browser_delete_rule(
        &self,
        _group_id: String,
        _rule_id: String,
    ) -> BridgeFuture<Result<BridgeBrowserMutationResponse, String>> {
        Box::pin(async { Err("Browser bridge not implemented".to_string()) })
    }
}

#[derive(Clone)]
struct PacRouterState {
    pac_state: SharedPacState,
    bridge: Arc<RwLock<Option<Arc<dyn ExtensionBridgeHandler>>>>,
}

/// Strictly enforces that `/api/v1/*` requests originate from a loopback peer.
pub(crate) fn is_loopback_peer(peer_addr: &SocketAddr) -> bool {
    match peer_addr.ip() {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
    }
}

fn is_allowed_bridge_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.contains('\r') || trimmed.contains('\n') {
        return false;
    }
    trimmed.starts_with("chrome-extension://")
        || trimmed.starts_with("moz-extension://")
        || trimmed.starts_with("http://127.0.0.1")
        || trimmed.starts_with("http://localhost")
        || trimmed.starts_with("http://[::1]")
}

fn build_bridge_cors_headers(req_headers: &HeaderMap) -> HeaderMap {
    let mut resp_headers = HeaderMap::new();
    if let Some(origin) = req_headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if is_allowed_bridge_origin(origin) {
            if let Ok(val) = HeaderValue::from_str(origin.trim()) {
                resp_headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
            }
        }
    }
    resp_headers.insert(
        HeaderName::from_static("access-control-allow-methods"),
        HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
    );
    resp_headers.insert(
        HeaderName::from_static("access-control-allow-headers"),
        HeaderValue::from_static("Content-Type"),
    );
    resp_headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    resp_headers
}

fn forbidden_non_loopback() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({
            "ok": false,
            "error": "Forbidden: /api/v1/* is restricted to loopback clients"
        })),
    )
        .into_response()
}

async fn serve_pac(
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let host_header = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let script = router_state.pac_state.compiled_script();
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

async fn bridge_options(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    (StatusCode::NO_CONTENT, resp_headers).into_response()
}

async fn bridge_health(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    match handler {
        Some(h) => (StatusCode::OK, resp_headers, Json(h.health())).into_response(),
        None => (
            StatusCode::OK,
            resp_headers,
            Json(BridgeHealthResponse {
                status: "ok".to_string(),
                app: if cfg!(feature = "core-mihomo") {
                    "MeiRoute".to_string()
                } else {
                    "Mei PAC".to_string()
                },
                version: env!("CARGO_PKG_VERSION").to_string(),
                proxy_mode: "whitelist".to_string(),
                pac_port: 0,
                pac_revision: router_state.pac_state.revision(),
                browser_proxy_port: 17895,
                browser_channels_count: 0,
                has_embedded_core: cfg!(feature = "core-mihomo"),
            }),
        )
            .into_response(),
    }
}

async fn bridge_list_groups(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    match handler {
        Some(h) => (StatusCode::OK, resp_headers, Json(h.list_groups())).into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({
                "ok": false,
                "error": "Extension bridge is not attached"
            })),
        )
            .into_response(),
    }
}

async fn bridge_batch_add_rules(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
    Json(payload): Json<BridgeBatchAddRequest>,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    let Some(h) = handler else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({
                "ok": false,
                "error": "Extension bridge is not attached"
            })),
        )
            .into_response();
    };

    match h.batch_add_rules(payload).await {
        Ok(res) => (StatusCode::OK, resp_headers, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            resp_headers,
            Json(serde_json::json!({
                "ok": false,
                "error": err
            })),
        )
            .into_response(),
    }
}

async fn bridge_browser_state(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    match handler {
        Some(h) => (StatusCode::OK, resp_headers, Json(h.browser_state())).into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": "Extension bridge is not attached" })),
        )
            .into_response(),
    }
}

async fn bridge_browser_match_group(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
    Json(payload): Json<BridgeMatchGroupRequest>,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    match handler {
        Some(h) => (
            StatusCode::OK,
            resp_headers,
            Json(h.match_browser_group(payload)),
        )
            .into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": "Extension bridge is not attached" })),
        )
            .into_response(),
    }
}

async fn bridge_browser_add_rules(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    headers: HeaderMap,
    Json(payload): Json<BridgeBrowserAddRulesRequest>,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    let Some(h) = handler else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": "Extension bridge is not attached" })),
        )
            .into_response();
    };

    match h.browser_add_rules(payload).await {
        Ok(res) => (StatusCode::OK, resp_headers, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn bridge_browser_update_rule(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    AxumPath((group_id, rule_id)): AxumPath<(String, String)>,
    headers: HeaderMap,
    Json(payload): Json<BridgeBrowserUpdateRuleRequest>,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    let Some(h) = handler else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": "Extension bridge is not attached" })),
        )
            .into_response();
    };

    match h.browser_update_rule(group_id, rule_id, payload).await {
        Ok(res) => (StatusCode::OK, resp_headers, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn bridge_browser_delete_rule(
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    State(router_state): State<PacRouterState>,
    AxumPath((group_id, rule_id)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if !is_loopback_peer(&peer_addr) {
        return forbidden_non_loopback();
    }
    let resp_headers = build_bridge_cors_headers(&headers);
    let handler = router_state
        .bridge
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();

    let Some(h) = handler else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": "Extension bridge is not attached" })),
        )
            .into_response();
    };

    match h.browser_delete_rule(group_id, rule_id).await {
        Ok(res) => (StatusCode::OK, resp_headers, Json(res)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            resp_headers,
            Json(serde_json::json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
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
    bridge: Arc<RwLock<Option<Arc<dyn ExtensionBridgeHandler>>>>,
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

    pub fn set_bridge_handler(&self, handler: Arc<dyn ExtensionBridgeHandler>) {
        let mut guard = self.bridge.write().unwrap_or_else(|p| p.into_inner());
        *guard = Some(handler);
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
        Self::start_with_bridge(policy, port, state, None).await
    }

    pub async fn start_with_bridge(
        policy: ListenPolicy,
        port: u16,
        state: SharedPacState,
        bridge: Option<Arc<dyn ExtensionBridgeHandler>>,
    ) -> PacResult<PacServerHandle> {
        let listener = bind_with_fallback(&policy, port).await?;
        let actual_port = listener.local_addr()?.port();

        let bridge_slot = Arc::new(RwLock::new(bridge));
        let router_state = PacRouterState {
            pac_state: state.clone(),
            bridge: Arc::clone(&bridge_slot),
        };

        let router = Router::new()
            .route("/proxy.pac", get(serve_pac))
            .route(
                "/api/v1/health",
                get(bridge_health).options(bridge_options),
            )
            .route(
                "/api/v1/groups",
                get(bridge_list_groups).options(bridge_options),
            )
            .route(
                "/api/v1/rules/batch-add",
                post(bridge_batch_add_rules).options(bridge_options),
            )
            .route(
                "/api/v1/browser/state",
                get(bridge_browser_state).options(bridge_options),
            )
            .route(
                "/api/v1/browser/match-group",
                post(bridge_browser_match_group).options(bridge_options),
            )
            .route(
                "/api/v1/browser/rules",
                post(bridge_browser_add_rules).options(bridge_options),
            )
            .route(
                "/api/v1/browser/rules/{group_id}/{rule_id}",
                put(bridge_browser_update_rule)
                    .delete(bridge_browser_delete_rule)
                    .options(bridge_options),
            )
            .with_state(router_state);

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
        });

        Ok(PacServerHandle {
            port: actual_port,
            policy,
            state,
            bridge: bridge_slot,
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

    #[tokio::test]
    async fn test_pac_server_rejects_malicious_host_header_injection() {
        // Direct unit tests for malicious Host header values
        let base_script = "function FindProxyForURL(u,h){ return \"PROXY 127.0.0.1:17890\"; }";
        for malicious in [
            "evil.com\"; alert(1); //:17888",
            "evil.com/path:17888",
            "evil.com;DIRECT:17888",
            "evil host:17888",
            "-bad.example.com:17888",
            "[::1;alert(1)]:17888",
        ] {
            let rewritten = rewrite_pac_for_request_host(base_script, Some(malicious));
            assert_eq!(
                rewritten, base_script,
                "Malicious Host header `{}` must not be interpolated",
                malicious
            );
        }

        // Valid IPv6 LAN Host header should still be accepted
        let ipv6_rewritten = rewrite_pac_for_request_host(base_script, Some("[fd00::10]:17888"));
        assert!(ipv6_rewritten.contains("PROXY [fd00::10]:17890"));

        // HTTP integration test with invalid Host header
        let state = SharedPacState::new(sample_input());
        let handle = PacServer::start(ListenPolicy::LoopbackOnly, 0, state)
            .await
            .expect("PAC server should start");
        let port = handle.port();

        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("should connect to PAC server");
        let req = "GET /proxy.pac HTTP/1.1\r\nHost: evil.com\";alert(1);//:17888\r\nConnection: close\r\n\r\n";
        stream.write_all(req.as_bytes()).await.unwrap();

        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();
        assert!(
            !resp.contains("alert(1)"),
            "Injected payload must never appear in PAC response: {}",
            resp
        );
        // Either HTTP 400 from hyper or 200 with safe unrewritten 127.0.0.1
        if resp.starts_with("HTTP/1.1 200") {
            assert!(resp.contains("PROXY 127.0.0.1:17890"));
        }

        handle.shutdown();
    }

    struct MockBridge;

    impl ExtensionBridgeHandler for MockBridge {
        fn health(&self) -> BridgeHealthResponse {
            BridgeHealthResponse {
                status: "ok".to_string(),
                app: "Mei PAC".to_string(),
                version: "0.1.2".to_string(),
                proxy_mode: "whitelist".to_string(),
                pac_port: 17888,
                pac_revision: 7,
                browser_proxy_port: 17895,
                browser_channels_count: 1,
                has_embedded_core: cfg!(feature = "core-mihomo"),
            }
        }

        fn list_groups(&self) -> Vec<BridgeGroupSummary> {
            vec![BridgeGroupSummary {
                id: "grp_gh".to_string(),
                name: "GitHub".to_string(),
                category: "dev".to_string(),
                enabled: true,
                is_preset: false,
                rule_count: 1,
            }]
        }

        fn batch_add_rules(
            &self,
            req: BridgeBatchAddRequest,
        ) -> BridgeFuture<Result<BridgeBatchAddResponse, String>> {
            Box::pin(async move {
                let count = req.domains.len() + req.rules.len();
                Ok(BridgeBatchAddResponse {
                    ok: true,
                    added: count,
                    skipped_duplicates: 0,
                    group_id: req.group_id.unwrap_or_else(|| "grp_new".to_string()),
                    group_name: req.new_group_name.unwrap_or_else(|| "Extension".to_string()),
                    pac_revision: 8,
                })
            })
        }
    }

    #[test]
    fn test_is_loopback_peer_rejects_lan_and_public_ips() {
        assert!(is_loopback_peer(&"127.0.0.1:54321".parse().unwrap()));
        assert!(is_loopback_peer(&"[::1]:54321".parse().unwrap()));
        assert!(is_loopback_peer(&"[::ffff:127.0.0.1]:54321".parse().unwrap()));

        assert!(!is_loopback_peer(&"192.168.1.20:54321".parse().unwrap()));
        assert!(!is_loopback_peer(&"10.0.0.5:54321".parse().unwrap()));
        assert!(!is_loopback_peer(&"8.8.8.8:54321".parse().unwrap()));
        assert!(!is_loopback_peer(&"[fd00::1]:54321".parse().unwrap()));
    }

    #[tokio::test]
    async fn test_extension_bridge_endpoints_and_cors() {
        let state = SharedPacState::new(sample_input());
        let handle = PacServer::start_with_bridge(
            ListenPolicy::LoopbackOnly,
            0,
            state,
            Some(Arc::new(MockBridge)),
        )
        .await
        .expect("PAC server with bridge should start");
        let port = handle.port();

        // 1. GET /api/v1/health with chrome-extension Origin
        let mut s1 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req1 = format!(
            "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: chrome-extension://abcdef123456\r\nConnection: close\r\n\r\n"
        );
        s1.write_all(req1.as_bytes()).await.unwrap();
        let mut resp1 = String::new();
        s1.read_to_string(&mut resp1).await.unwrap();
        assert!(resp1.starts_with("HTTP/1.1 200"), "health failed: {resp1}");
        assert!(
            resp1
                .to_ascii_lowercase()
                .contains("access-control-allow-origin: chrome-extension://abcdef123456"),
            "missing CORS header: {resp1}"
        );
        assert!(resp1.contains("\"pac_revision\":7"));

        // 2. GET /api/v1/groups
        let mut s2 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req2 = format!(
            "GET /api/v1/groups HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        );
        s2.write_all(req2.as_bytes()).await.unwrap();
        let mut resp2 = String::new();
        s2.read_to_string(&mut resp2).await.unwrap();
        assert!(resp2.starts_with("HTTP/1.1 200"), "groups failed: {resp2}");
        assert!(resp2.contains("\"id\":\"grp_gh\""));

        // 3. OPTIONS preflight for /api/v1/rules/batch-add
        let mut s3 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req3 = format!(
            "OPTIONS /api/v1/rules/batch-add HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: chrome-extension://abcdef123456\r\nConnection: close\r\n\r\n"
        );
        s3.write_all(req3.as_bytes()).await.unwrap();
        let mut resp3 = String::new();
        s3.read_to_string(&mut resp3).await.unwrap();
        assert!(resp3.starts_with("HTTP/1.1 204"), "preflight failed: {resp3}");
        assert!(resp3
            .to_ascii_lowercase()
            .contains("access-control-allow-methods: get, post, put, delete, options"));

        // 4. POST /api/v1/rules/batch-add
        let body = r#"{"group_id":"grp_gh","domains":["shopify.com","gemini.google.com"]}"#;
        let mut s4 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req4 = format!(
            "POST /api/v1/rules/batch-add HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:5173\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        s4.write_all(req4.as_bytes()).await.unwrap();
        let mut resp4 = String::new();
        s4.read_to_string(&mut resp4).await.unwrap();
        assert!(resp4.starts_with("HTTP/1.1 200"), "batch-add failed: {resp4}");
        assert!(resp4.contains("\"added\":2"));
        assert!(resp4.contains("\"pac_revision\":8"));

        handle.shutdown();
    }
}
