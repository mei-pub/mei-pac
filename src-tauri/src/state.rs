use crate::discovery::{
    DiscoverySessionHandle, ProbeSuggestion, WildcardSuggestion,
};
use crate::logs::AppLogBuffer;
use crate::model::{
    AppGroup, AppSettings, DiscoveryMode, ExternalPortConfig, NetworkTakeoverMode, PersistedState,
    PresetGroup, ProxyMode, ProxyProtocol, RuleAction, RuleItem, RuleSource, RuleType,
};
use crate::pac::{
    DiagnosticState, PacCompileInput, PacServer, PacServerHandle, ProxyTarget, SharedPacState,
};
use crate::storage::{
    export_bundle, import_bundle, load_bundled_presets, merge_presets_with_overlay, Storage,
};
use crate::sysproxy::{
    ManualProxyConflict, PlatformSysProxyDriver, SysProxyManager, SysProxyStatus,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(feature = "core-mihomo")]
use crate::core_mihomo::{
    build_unified_node_pool, compute_scheduler_interval_secs, generate_controller_secret,
    generate_mihomo_config_with_options, ChannelRuntimeStatus, MihomoController,
    MihomoExtraOptions, SchedulerConfig, StrategyScheduler, SubscriptionRecord,
    SubscriptionUserinfo, UnifiedNodePool,
};
#[cfg(feature = "core-mihomo")]
use crate::model::ChannelKind;
#[cfg(feature = "core-mihomo")]
use std::collections::{HashMap, VecDeque};
#[cfg(feature = "core-mihomo")]
use std::time::Duration;

#[cfg(feature = "core-mihomo")]
const SUBSCRIPTIONS_FILE_NAME: &str = "subscriptions.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveryStatus {
    pub active: bool,
    pub mode: DiscoveryMode,
    pub started_at_ms: Option<u64>,
    pub timeout_secs: u64,
    pub remaining_secs: u64,
    pub observer_port: Option<u16>,
    pub captured_count: usize,
    #[serde(default)]
    pub target_app: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveryProbeResult {
    pub mode: DiscoveryMode,
    pub captured_count: usize,
    pub suggestions: Vec<ProbeSuggestion>,
    pub wildcard_suggestions: Vec<WildcardSuggestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppStateSnapshot {
    pub state: PersistedState,
    pub groups: Vec<AppGroup>,
    pub pac_url: String,
    pub pac_port: u16,
    pub pac_revision: u64,
    pub sysproxy_status: SysProxyStatus,
    pub manual_proxy_conflict: Option<ManualProxyConflict>,
    pub discovery_status: DiscoveryStatus,
}

#[cfg(feature = "core-mihomo")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubscriptionSummaryWithRaw {
    pub id: String,
    pub name: String,
    pub url: Option<String>,
    pub enabled: bool,
    pub node_count: usize,
    pub provider_count: usize,
    pub userinfo: Option<SubscriptionUserinfo>,
    pub manual_quota_gb: Option<f64>,
    pub remaining_gb: Option<f64>,
    pub last_updated: Option<u64>,
    pub update_interval_mins: Option<u64>,
}

#[cfg(feature = "core-mihomo")]
impl SubscriptionSummaryWithRaw {
    pub fn from_record(rec: &SubscriptionRecord) -> Self {
        Self {
            id: rec.id.clone(),
            name: rec.name.clone(),
            url: rec.url.clone(),
            enabled: rec.enabled,
            node_count: rec.proxies.len(),
            provider_count: rec.proxy_providers.len(),
            userinfo: rec.userinfo.clone(),
            manual_quota_gb: rec.manual_quota_gb,
            remaining_gb: rec.effective_remaining_gb(),
            last_updated: rec.last_updated,
            update_interval_mins: rec.update_interval_mins,
        }
    }
}

#[cfg(feature = "core-mihomo")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnifiedNodeInfo {
    pub namespaced_name: String,
    pub subscription_id: String,
    pub subscription_name: String,
    pub original_name: String,
    pub node_type: String,
    pub server: Option<String>,
    pub port: Option<u16>,
    pub udp: Option<bool>,
    pub delay_ms: Option<u32>,
}

#[cfg(feature = "core-mihomo")]
pub fn mihomo_extra_options(settings: &AppSettings) -> MihomoExtraOptions {
    MihomoExtraOptions {
        tun_enabled: settings.tun_enabled,
        tun_stack: settings.tun_stack.clone(),
        tun_dns_hijack: settings.tun_dns_hijack,
        ipv6_enabled: settings.ipv6_enabled,
    }
}

#[cfg(feature = "core-mihomo")]
fn effective_delay_test_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        crate::model::default_delay_test_url()
    } else {
        trimmed.to_string()
    }
}

#[cfg(feature = "core-mihomo")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MihomoRuntimeStatus {
    pub running: bool,
    pub version: Option<String>,
    pub binary_path: Option<String>,
    pub work_dir: String,
    pub controller_port: Option<u16>,
    pub main_proxy_port: u16,
    pub active_channels: usize,
    pub total_nodes: usize,
    pub scheduler_interval_secs: u64,
    pub last_error: Option<String>,
}

#[cfg(feature = "core-mihomo")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelExitIpInfo {
    pub target_id: String,
    pub label: String,
    pub node_name: Option<String>,
    pub port: Option<u16>,
    pub ip: Option<String>,
    pub country: Option<String>,
    pub city: Option<String>,
    pub isp: Option<String>,
    pub latency_ms: Option<u32>,
    pub error: Option<String>,
    pub checked_at_ms: u64,
}

#[cfg(feature = "core-mihomo")]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrafficSample {
    pub timestamp_ms: u64,
    pub up_bps: u64,
    pub down_bps: u64,
    pub upload_total: u64,
    pub download_total: u64,
    pub memory_bytes: u64,
}

#[cfg(feature = "core-mihomo")]
const MAX_TRAFFIC_SAMPLES: usize = 60;

#[cfg(feature = "core-mihomo")]
pub struct MihomoRuntimeState {
    pub subscriptions: StdRwLock<Vec<SubscriptionRecord>>,
    pub controller: StdMutex<Option<Arc<MihomoController>>>,
    pub scheduler: StdMutex<Option<Arc<StrategyScheduler>>>,
    pub controller_port: StdRwLock<Option<u16>>,
    pub controller_secret: String,
    pub version: StdRwLock<Option<String>>,
    pub binary_path: StdRwLock<Option<String>>,
    pub last_error: StdRwLock<Option<String>>,
    pub node_delays: Arc<StdRwLock<HashMap<String, u32>>>,
    pub traffic_history: Arc<StdRwLock<VecDeque<TrafficSample>>>,
    pub traffic_sampler: StdMutex<Option<tokio::task::JoinHandle<()>>>,
}

#[cfg(feature = "core-mihomo")]
impl MihomoRuntimeState {
    fn new(subscriptions: Vec<SubscriptionRecord>) -> Self {
        Self {
            subscriptions: StdRwLock::new(subscriptions),
            controller: StdMutex::new(None),
            scheduler: StdMutex::new(None),
            controller_port: StdRwLock::new(None),
            controller_secret: generate_controller_secret(),
            version: StdRwLock::new(None),
            binary_path: StdRwLock::new(
                resolve_mihomo_binary().map(|p| p.to_string_lossy().to_string()),
            ),
            last_error: StdRwLock::new(None),
            node_delays: Arc::new(StdRwLock::new(HashMap::new())),
            traffic_history: Arc::new(StdRwLock::new(VecDeque::with_capacity(MAX_TRAFFIC_SAMPLES))),
            traffic_sampler: StdMutex::new(None),
        }
    }
}

#[cfg(feature = "core-mihomo")]
fn mihomo_target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
}

#[cfg(feature = "core-mihomo")]
pub fn resolve_mihomo_binary() -> Option<PathBuf> {
    let exe_suffix = if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    };
    let plain_name = format!("mihomo{exe_suffix}");
    let triple_name = format!("mihomo-{}{exe_suffix}", mihomo_target_triple());

    // 1. Next to current executable (Tauri externalBin bundled location)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            for candidate_name in [&plain_name, &triple_name] {
                let candidate = exe_dir.join(candidate_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    // 2. Dev mode fallback: src-tauri/binaries/mihomo-<target_triple>[.exe]
    let dev_candidates = [
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(&triple_name),
        PathBuf::from("src-tauri").join("binaries").join(&triple_name),
        PathBuf::from("binaries").join(&triple_name),
    ];
    for candidate in dev_candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // 3. Final fallback: search PATH
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&plain_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

#[cfg(feature = "core-mihomo")]
pub fn pick_free_loopback_port(preferred: u16) -> u16 {
    if preferred > 0 {
        for offset in 0..30u16 {
            let Some(port) = preferred.checked_add(offset) else {
                break;
            };
            if port == 0 {
                continue;
            }
            if std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
                return port;
            }
        }
    }

    std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|l| l.local_addr())
        .map(|addr| addr.port())
        .unwrap_or_else(|_| preferred.max(19090))
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
    pub logs: Arc<AppLogBuffer>,
    pub storage: Storage,
    pub presets: Vec<PresetGroup>,
    pub persisted: StdRwLock<PersistedState>,
    pub pac_state: SharedPacState,
    pub pac_server: StdMutex<Option<PacServerHandle>>,
    pub sysproxy: StdMutex<SysProxyManager<PlatformSysProxyDriver>>,
    pub discovery: StdMutex<Option<DiscoverySessionHandle>>,
    #[cfg(feature = "core-mihomo")]
    pub mihomo: MihomoRuntimeState,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

static UNIQUE_ID_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn unique_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = UNIQUE_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{nanos:x}_{seq:x}")
}

#[cfg(feature = "core-mihomo")]
fn load_subscriptions(data_dir: &PathBuf) -> Vec<SubscriptionRecord> {
    let path = data_dir.join(SUBSCRIPTIONS_FILE_NAME);
    if !path.exists() {
        return Vec::new();
    }
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<SubscriptionRecord>>(&raw).ok())
        .unwrap_or_default()
}

#[cfg(feature = "core-mihomo")]
fn save_subscriptions_to_disk(
    data_dir: &PathBuf,
    subs: &[SubscriptionRecord],
) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("failed to create data dir: {e}"))?;
    let target = data_dir.join(SUBSCRIPTIONS_FILE_NAME);
    let tmp = data_dir.join(format!("{SUBSCRIPTIONS_FILE_NAME}.tmp"));
    let json = serde_json::to_string_pretty(subs)
        .map_err(|e| format!("failed to serialize subscriptions: {e}"))?;
    std::fs::write(&tmp, json).map_err(|e| format!("failed to write subscriptions tmp: {e}"))?;
    std::fs::rename(&tmp, &target).map_err(|e| format!("failed to persist subscriptions: {e}"))?;
    Ok(())
}

impl AppState {
    pub async fn initialize(data_dir: PathBuf, log_dir: PathBuf) -> Result<Arc<Self>, String> {
        let _ = std::fs::create_dir_all(&data_dir);
        let _ = std::fs::create_dir_all(&log_dir);

        let logs = Arc::new(AppLogBuffer::default());
        let storage = Storage::new(&data_dir);
        let persisted = Storage::load(&data_dir).unwrap_or_default();
        let presets = load_bundled_presets().map(|b| b.groups).unwrap_or_default();

        let mut sysproxy_mgr = SysProxyManager::new_platform(data_dir.clone());
        if let Ok(true) = sysproxy_mgr.recover_if_crashed() {
            logs.warn("sysproxy", "检测到上次异常退出残留，已自动还原系统代理快照");
        }

        let initial_input = build_pac_compile_input(&presets, &persisted, None);
        let pac_state = SharedPacState::new(initial_input);

        let pac_handle = PacServer::start(
            persisted.settings.pac_listen_policy.clone(),
            persisted.settings.pac_port,
            pac_state.clone(),
        )
        .await
        .map_err(|e| e.to_string())?;
        let actual_pac_port = pac_handle.port();
        logs.info(
            "pac",
            format!("本地 PAC 服务已启动，监听端口 :{actual_pac_port}"),
        );

        #[cfg(feature = "core-mihomo")]
        let mihomo = MihomoRuntimeState::new(load_subscriptions(&data_dir));

        let state = Arc::new(Self {
            data_dir,
            log_dir,
            logs,
            storage,
            presets,
            persisted: StdRwLock::new(persisted),
            pac_state,
            pac_server: StdMutex::new(Some(pac_handle)),
            sysproxy: StdMutex::new(sysproxy_mgr),
            discovery: StdMutex::new(None),
            #[cfg(feature = "core-mihomo")]
            mihomo,
        });
        state.logs.info("app", "应用初始化完成");

        #[cfg(feature = "core-mihomo")]
        {
            let _ = state.start_mihomo().await;
        }

        Ok(state)
    }

    pub fn persisted_clone(&self) -> PersistedState {
        self.persisted
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn merged_groups(&self, state: &PersistedState) -> Vec<AppGroup> {
        let mut groups = merge_presets_with_overlay(&self.presets, &state.preset_overlay);
        groups.extend(state.custom_groups.iter().cloned());
        groups
    }

    pub fn current_diagnostic(&self) -> Option<DiagnosticState> {
        let guard = self.discovery.lock().unwrap_or_else(|p| p.into_inner());
        guard.as_ref().and_then(|handle| {
            if handle.is_stopped() {
                None
            } else {
                Some(DiagnosticState {
                    mode: handle.mode(),
                    observer_port: handle.observer_port(),
                })
            }
        })
    }

    pub fn current_pac_compile_input(&self) -> PacCompileInput {
        let state = self.persisted_clone();
        let diag = self.current_diagnostic();
        build_pac_compile_input(&self.presets, &state, diag)
    }

    pub fn active_proxy_addr(&self) -> SocketAddr {
        let state = self.persisted_clone();
        let target = resolve_default_target(&state);
        if let Ok(ip) = target.host.parse::<IpAddr>() {
            SocketAddr::new(ip, target.port)
        } else {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), target.port)
        }
    }

    pub fn pac_url_and_port(&self) -> (String, u16) {
        let guard = self.pac_server.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(handle) = guard.as_ref() {
            (handle.url(), handle.port())
        } else {
            let state = self.persisted_clone();
            let port = state.settings.pac_port;
            let rev = self.pac_state.revision();
            (format!("http://127.0.0.1:{port}/proxy.pac?rev={rev}"), port)
        }
    }

    pub fn reconcile_pac_and_sysproxy(&self) {
        let input = self.current_pac_compile_input();
        let rev = self.pac_state.update(input);
        let (pac_url, _) = self.pac_url_and_port();
        self.logs
            .info("pac", format!("PAC 脚本已热更新至 rev #{rev}"));
        let takeover_mode = self.persisted_clone().settings.network_takeover_mode;
        if takeover_mode == NetworkTakeoverMode::Pac {
            let mut sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
            let _ = sp.refresh_pac_url(&pac_url);
        }
    }

    pub fn discovery_status(&self) -> DiscoveryStatus {
        let guard = self.discovery.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(handle) = guard.as_ref() {
            let active = !handle.is_stopped();
            let timeout_secs = handle.timeout().as_secs();
            let started_at_ms = handle.started_at_ms();
            let remaining_secs = if active {
                let elapsed_secs = now_ms().saturating_sub(started_at_ms) / 1000;
                timeout_secs.saturating_sub(elapsed_secs)
            } else {
                0
            };
            DiscoveryStatus {
                active,
                mode: handle.mode(),
                started_at_ms: Some(started_at_ms),
                timeout_secs,
                remaining_secs,
                observer_port: if active {
                    Some(handle.observer_port())
                } else {
                    None
                },
                captured_count: handle.snapshot().len(),
                target_app: handle.target_app().map(String::from),
            }
        } else {
            let timeout_secs = self.persisted_clone().settings.discovery_timeout_secs;
            DiscoveryStatus {
                active: false,
                mode: DiscoveryMode::Incremental,
                started_at_ms: None,
                timeout_secs,
                remaining_secs: 0,
                observer_port: None,
                captured_count: 0,
                target_app: None,
            }
        }
    }

    pub fn snapshot(&self) -> AppStateSnapshot {
        let state = self.persisted_clone();
        let groups = self.merged_groups(&state);
        let (pac_url, pac_port) = self.pac_url_and_port();
        let pac_revision = self.pac_state.revision();
        let (sysproxy_status, manual_proxy_conflict) = {
            let sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
            let status = sp.status().clone();
            let conflict = if state.settings.network_takeover_mode == NetworkTakeoverMode::Pac {
                sp.check_manual_proxy_conflict().ok().flatten()
            } else {
                None
            };
            (status, conflict)
        };
        let discovery_status = self.discovery_status();

        AppStateSnapshot {
            state,
            groups,
            pac_url,
            pac_port,
            pac_revision,
            sysproxy_status,
            manual_proxy_conflict,
            discovery_status,
        }
    }

    pub fn set_proxy_mode(&self, mode: ProxyMode) -> Result<AppStateSnapshot, String> {
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            state.proxy_mode = mode;
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.logs
            .info("app", format!("代理模式已切换为 {:?}", mode));
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn set_sysproxy_enabled(&self, enabled: bool) -> Result<AppStateSnapshot, String> {
        let persisted = self.persisted_clone();
        let (pac_url, _) = self.pac_url_and_port();
        let proxy_addr = self.active_proxy_addr();
        let mode = persisted.settings.network_takeover_mode;
        let bypass = persisted.settings.system_proxy_bypass;

        {
            let mut sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
            if enabled {
                match mode {
                    NetworkTakeoverMode::Pac => {
                        sp.enable_pac(&pac_url).map_err(|e| e.to_string())?;
                    }
                    NetworkTakeoverMode::SystemProxy => {
                        let host = proxy_addr.ip().to_string();
                        sp.enable_manual_proxy(&host, proxy_addr.port(), &bypass)
                            .map_err(|e| e.to_string())?;
                    }
                }
            } else {
                sp.restore_snapshot().map_err(|e| e.to_string())?;
            }
        }
        if enabled {
            match mode {
                NetworkTakeoverMode::Pac => {
                    self.logs
                        .info("sysproxy", format!("已开启系统 PAC 接管: {pac_url}"));
                }
                NetworkTakeoverMode::SystemProxy => {
                    self.logs.info(
                        "sysproxy",
                        format!("已开启系统代理直连: {}:{}", proxy_addr.ip(), proxy_addr.port()),
                    );
                }
            }
        } else {
            self.logs.info("sysproxy", "已停用系统代理接管并还原代理快照");
        }
        Ok(self.snapshot())
    }

    pub fn save_app_group(&self, mut group: AppGroup) -> Result<AppStateSnapshot, String> {
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            if let Some(base_preset) = self.presets.iter().find(|p| p.id == group.id) {
                let base_rule_ids: HashSet<&str> =
                    base_preset.rules.iter().map(|r| r.id.as_str()).collect();
                let incoming_by_id: BTreeMap<&str, &RuleItem> = group
                    .rules
                    .iter()
                    .map(|r| (r.id.as_str(), r))
                    .collect();

                let mut disabled_rule_ids = Vec::new();
                for base_rule in &base_preset.rules {
                    match incoming_by_id.get(base_rule.id.as_str()) {
                        Some(r) if r.enabled => {}
                        _ => disabled_rule_ids.push(base_rule.id.clone()),
                    }
                }

                let added_rules: Vec<RuleItem> = group
                    .rules
                    .into_iter()
                    .filter(|r| !base_rule_ids.contains(r.id.as_str()))
                    .collect();

                let overlay = state
                    .preset_overlay
                    .groups
                    .entry(group.id.clone())
                    .or_default();
                overlay.enabled = Some(group.enabled);
                overlay.target_id = group.target_id.clone();
                overlay.disabled_rule_ids = disabled_rule_ids;
                overlay.added_rules = added_rules;
            } else {
                group.is_preset = false;
                if let Some(existing) = state
                    .custom_groups
                    .iter_mut()
                    .find(|g| g.id == group.id)
                {
                    *existing = group;
                } else {
                    state.custom_groups.push(group);
                }
            }
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn delete_custom_group(&self, group_id: &str) -> Result<AppStateSnapshot, String> {
        if self.presets.iter().any(|p| p.id == group_id) {
            return Err("Cannot delete built-in preset group".to_string());
        }
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            let before = state.custom_groups.len();
            state.custom_groups.retain(|g| g.id != group_id);
            if state.custom_groups.len() == before {
                return Err(format!("Custom group not found: {group_id}"));
            }
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn toggle_group_enabled(
        &self,
        group_id: &str,
        enabled: bool,
    ) -> Result<AppStateSnapshot, String> {
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            if self.presets.iter().any(|p| p.id == group_id) {
                let overlay = state
                    .preset_overlay
                    .groups
                    .entry(group_id.to_string())
                    .or_default();
                overlay.enabled = Some(enabled);
            } else if let Some(custom) = state
                .custom_groups
                .iter_mut()
                .find(|g| g.id == group_id)
            {
                custom.enabled = enabled;
            } else {
                return Err(format!("Group not found: {group_id}"));
            }
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn quick_add_rule(
        &self,
        group_id: &str,
        rule_type: RuleType,
        value: String,
        action: RuleAction,
        target_id: Option<String>,
    ) -> Result<AppStateSnapshot, String> {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            return Err("Rule value cannot be empty".to_string());
        }

        let new_rule = RuleItem {
            id: unique_id("rule"),
            rule_type,
            pattern: trimmed,
            action,
            enabled: true,
            target_id,
            source: RuleSource::Manual,
            note: None,
        };

        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            if self.presets.iter().any(|p| p.id == group_id) {
                let overlay = state
                    .preset_overlay
                    .groups
                    .entry(group_id.to_string())
                    .or_default();
                overlay.added_rules.push(new_rule);
            } else if let Some(custom) = state
                .custom_groups
                .iter_mut()
                .find(|g| g.id == group_id)
            {
                custom.rules.push(new_rule);
            } else {
                return Err(format!("Group not found: {group_id}"));
            }
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn save_external_ports(
        &self,
        ports: Vec<ExternalPortConfig>,
    ) -> Result<AppStateSnapshot, String> {
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            state.external_ports = ports;
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub async fn save_settings(
        self: &Arc<Self>,
        settings: AppSettings,
    ) -> Result<AppStateSnapshot, String> {
        let old_settings = self.persisted_clone().settings;
        let need_pac_rebind = old_settings.pac_port != settings.pac_port
            || old_settings.pac_listen_policy != settings.pac_listen_policy;
        let need_sysproxy_reapply = old_settings.network_takeover_mode
            != settings.network_takeover_mode
            || old_settings.system_proxy_bypass != settings.system_proxy_bypass
            || old_settings.main_proxy_port != settings.main_proxy_port;
        #[cfg(feature = "core-mihomo")]
        let need_mihomo_reload = old_settings.main_proxy_port != settings.main_proxy_port
            || old_settings.main_proxy_listen_policy != settings.main_proxy_listen_policy
            || old_settings.tun_enabled != settings.tun_enabled
            || old_settings.tun_stack != settings.tun_stack
            || old_settings.tun_dns_hijack != settings.tun_dns_hijack
            || old_settings.ipv6_enabled != settings.ipv6_enabled
            || old_settings.delay_test_url != settings.delay_test_url;

        if need_pac_rebind {
            let old_actual_port = {
                let mut guard = self.pac_server.lock().unwrap_or_else(|p| p.into_inner());
                let prev_port = guard
                    .as_ref()
                    .map(|h| h.port())
                    .unwrap_or(old_settings.pac_port);
                if let Some(old) = guard.take() {
                    old.shutdown();
                }
                prev_port
            };

            match PacServer::start(
                settings.pac_listen_policy.clone(),
                settings.pac_port,
                self.pac_state.clone(),
            )
            .await
            {
                Ok(new_handle) => {
                    let mut guard = self.pac_server.lock().unwrap_or_else(|p| p.into_inner());
                    *guard = Some(new_handle);
                }
                Err(bind_err) => {
                    // Roll back: restart PAC server on previous policy & port without persisting broken settings
                    if let Ok(restored) = PacServer::start(
                        old_settings.pac_listen_policy.clone(),
                        old_actual_port,
                        self.pac_state.clone(),
                    )
                    .await
                    {
                        let mut guard = self.pac_server.lock().unwrap_or_else(|p| p.into_inner());
                        *guard = Some(restored);
                    }
                    return Err(bind_err.to_string());
                }
            }
        }

        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            let prev = state.settings.clone();
            state.settings = settings;
            if let Err(err) = self.storage.save(&state) {
                state.settings = prev;
                return Err(err.to_string());
            }
        }

        self.reconcile_pac_and_sysproxy();

        if need_sysproxy_reapply {
            let is_active = {
                let sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
                !matches!(sp.status(), SysProxyStatus::Inactive)
            };
            if is_active {
                let current = self.persisted_clone().settings;
                let (pac_url, _) = self.pac_url_and_port();
                let proxy_addr = self.active_proxy_addr();
                let mut sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
                match current.network_takeover_mode {
                    NetworkTakeoverMode::Pac => {
                        let _ = sp.enable_pac(&pac_url);
                    }
                    NetworkTakeoverMode::SystemProxy => {
                        let host = proxy_addr.ip().to_string();
                        let _ = sp.enable_manual_proxy(
                            &host,
                            proxy_addr.port(),
                            &current.system_proxy_bypass,
                        );
                    }
                }
            }
        }

        #[cfg(feature = "core-mihomo")]
        if need_mihomo_reload {
            self.reload_mihomo_if_running().await?;
        }

        Ok(self.snapshot())
    }

    pub fn toggle_autostart(&self, enabled: bool) -> Result<(), String> {
        let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
        state.settings.autostart = enabled;
        self.storage.save(&state).map_err(|e| e.to_string())
    }

    pub fn export_config_json(&self) -> Result<String, String> {
        let state = self.persisted_clone();
        export_bundle(&state).map_err(|e| e.to_string())
    }

    pub fn import_config_json(&self, json: &str) -> Result<AppStateSnapshot, String> {
        let imported = import_bundle(json).map_err(|e| e.to_string())?;
        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            *state = imported;
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }
        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    pub fn check_sysproxy_conflict(&self) -> Result<Option<ManualProxyConflict>, String> {
        if self.persisted_clone().settings.network_takeover_mode != NetworkTakeoverMode::Pac {
            return Ok(None);
        }
        let sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
        sp.check_manual_proxy_conflict().map_err(|e| e.to_string())
    }

    pub fn apply_discovery_suggestions(
        &self,
        group_id: String,
        new_group_name: Option<String>,
        target_id: Option<String>,
        domains: Vec<String>,
        as_suffix: bool,
    ) -> Result<AppStateSnapshot, String> {
        let mut unique_domains: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for d in domains {
            let norm = d.trim().trim_start_matches("*.").trim_start_matches('.').to_ascii_lowercase();
            if !norm.is_empty() && seen.insert(norm.clone()) {
                unique_domains.push(norm);
            }
        }

        let rule_type = if as_suffix {
            RuleType::DomainSuffix
        } else {
            RuleType::DomainExact
        };

        let make_rule = |domain: String, idx: usize| RuleItem {
            id: format!("{}_{}", unique_id("disc"), idx),
            rule_type,
            pattern: domain,
            action: RuleAction::Proxy,
            enabled: true,
            target_id: None,
            source: RuleSource::Discovery,
            note: Some("Added via Auto-Discovery".to_string()),
        };

        {
            let mut state = self.persisted.write().unwrap_or_else(|p| p.into_inner());
            if let Some(base_preset) = self.presets.iter().find(|p| p.id == group_id) {
                let overlay = state
                    .preset_overlay
                    .groups
                    .entry(group_id.clone())
                    .or_default();
                let existing_patterns: HashSet<String> = base_preset
                    .rules
                    .iter()
                    .chain(overlay.added_rules.iter())
                    .map(|r| {
                        r.pattern
                            .trim()
                            .trim_start_matches("*.")
                            .trim_start_matches('.')
                            .to_ascii_lowercase()
                    })
                    .collect();
                for (idx, domain) in unique_domains.into_iter().enumerate() {
                    if !existing_patterns.contains(&domain) {
                        overlay.added_rules.push(make_rule(domain, idx));
                    }
                }
                if target_id.is_some() {
                    overlay.target_id = target_id;
                }
            } else if let Some(custom) = state
                .custom_groups
                .iter_mut()
                .find(|g| g.id == group_id)
            {
                let existing_patterns: HashSet<String> = custom
                    .rules
                    .iter()
                    .map(|r| r.pattern.to_ascii_lowercase())
                    .collect();
                for (idx, domain) in unique_domains.into_iter().enumerate() {
                    if !existing_patterns.contains(&domain) {
                        custom.rules.push(make_rule(domain, idx));
                    }
                }
                if target_id.is_some() {
                    custom.target_id = target_id;
                }
            } else {
                let new_id = if group_id.trim().is_empty() {
                    unique_id("custom")
                } else {
                    group_id
                };
                let name = new_group_name
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Discovered Apps".to_string());
                let rules = unique_domains
                    .into_iter()
                    .enumerate()
                    .map(|(idx, d)| make_rule(d, idx))
                    .collect();
                state.custom_groups.push(AppGroup {
                    id: new_id,
                    name,
                    category: "custom".to_string(),
                    icon: None,
                    enabled: true,
                    is_preset: false,
                    target_id,
                    rules,
                });
            }
            self.storage.save(&state).map_err(|e| e.to_string())?;
        }

        self.reconcile_pac_and_sysproxy();
        Ok(self.snapshot())
    }

    #[cfg(feature = "core-mihomo")]
    pub fn persist_subscriptions(&self, subs: &[SubscriptionRecord]) -> Result<(), String> {
        save_subscriptions_to_disk(&self.data_dir, subs)
    }

    #[cfg(feature = "core-mihomo")]
    pub fn unified_pool(&self) -> UnifiedNodePool {
        let subs = self
            .mihomo
            .subscriptions
            .read()
            .unwrap_or_else(|p| p.into_inner());
        build_unified_node_pool(&subs)
    }

    #[cfg(feature = "core-mihomo")]
    pub async fn start_mihomo(self: &Arc<Self>) -> Result<MihomoRuntimeStatus, String> {
        {
            let running = self
                .mihomo
                .controller
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .is_some();
            if running {
                return Ok(self.mihomo_status());
            }
        }

        let Some(binary_path) = resolve_mihomo_binary() else {
            let msg = "未找到 Mihomo 内核二进制文件，请确认已内置或放入 PATH".to_string();
            *self
                .mihomo
                .last_error
                .write()
                .unwrap_or_else(|p| p.into_inner()) = Some(msg.clone());
            return Err(msg);
        };

        let binary_path_str = binary_path.to_string_lossy().to_string();
        *self
            .mihomo
            .binary_path
            .write()
            .unwrap_or_else(|p| p.into_inner()) = Some(binary_path_str);

        let pool = self.unified_pool();
        let state = self.persisted_clone();
        let groups = self.merged_groups(&state);
        let controller_port = pick_free_loopback_port(19090);

        let extra_opts = mihomo_extra_options(&state.settings);
        let yaml = match generate_mihomo_config_with_options(
            &pool,
            &state.strategy_channels,
            &groups,
            state.settings.main_proxy_port,
            state.settings.main_proxy_listen_policy.clone(),
            controller_port,
            &self.mihomo.controller_secret,
            &extra_opts,
        ) {
            Ok(yaml) => yaml,
            Err(err) => {
                let msg = err.to_string();
                *self
                    .mihomo
                    .last_error
                    .write()
                    .unwrap_or_else(|p| p.into_inner()) = Some(msg.clone());
                return Err(msg);
            }
        };

        let mihomo_dir = self.data_dir.join("mihomo");
        if let Err(err) = std::fs::create_dir_all(&mihomo_dir) {
            let msg = format!("failed to create mihomo work dir: {err}");
            *self
                .mihomo
                .last_error
                .write()
                .unwrap_or_else(|p| p.into_inner()) = Some(msg.clone());
            return Err(msg);
        }

        let config_path = mihomo_dir.join("config.yaml");
        if let Err(err) = std::fs::write(&config_path, yaml) {
            let msg = format!("failed to write mihomo config: {err}");
            *self
                .mihomo
                .last_error
                .write()
                .unwrap_or_else(|p| p.into_inner()) = Some(msg.clone());
            return Err(msg);
        }

        let controller = match MihomoController::start_with_logs(
            &binary_path,
            &mihomo_dir,
            &config_path,
            controller_port,
            self.mihomo.controller_secret.clone(),
            Duration::from_secs(10),
            Some(Arc::clone(&self.logs)),
        )
        .await
        {
            Ok(ctrl) => Arc::new(ctrl),
            Err(err) => {
                let msg = err.to_string();
                self.logs
                    .error("mihomo", format!("内置内核启动失败: {msg}"));
                *self
                    .mihomo
                    .last_error
                    .write()
                    .unwrap_or_else(|p| p.into_inner()) = Some(msg.clone());
                return Err(msg);
            }
        };

        let version = controller.get_version().await.ok();
        self.logs.info(
            "mihomo",
            format!(
                "内置内核已启动{}，主端口 :{}，控制器 127.0.0.1:{}",
                version
                    .as_deref()
                    .map(|v| format!(" ({v})"))
                    .unwrap_or_default(),
                state.settings.main_proxy_port,
                controller_port
            ),
        );
        let interval_secs = compute_scheduler_interval_secs(&state.strategy_channels);
        let scheduler = Arc::new(StrategyScheduler::start_with_shared_delays(
            Arc::clone(&controller),
            pool.clone(),
            state.strategy_channels.clone(),
            SchedulerConfig {
                tick_interval: Duration::from_secs(interval_secs),
                delay_test_url: effective_delay_test_url(&state.settings.delay_test_url),
                ..Default::default()
            },
            Arc::clone(&self.mihomo.node_delays),
        ));

        // Spawn 1s real-time traffic sampler (60s ring buffer)
        let sampler_ctrl = Arc::clone(&controller);
        let sampler_hist = Arc::clone(&self.mihomo.traffic_history);
        let sampler_handle = tokio::spawn(async move {
            let mut prev_up: Option<u64> = None;
            let mut prev_down: Option<u64> = None;
            let mut prev_ts: Option<u64> = None;
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            loop {
                interval.tick().await;
                if let Ok(snap) = sampler_ctrl.get_connections().await {
                    let ts = now_ms();
                    let (up_bps, down_bps) = match (prev_up, prev_down, prev_ts) {
                        (Some(pu), Some(pd), Some(pt)) => {
                            let dt_ms = ts.saturating_sub(pt).max(1);
                            let du = snap.upload_total.saturating_sub(pu);
                            let dd = snap.download_total.saturating_sub(pd);
                            (
                                du.saturating_mul(1000) / dt_ms,
                                dd.saturating_mul(1000) / dt_ms,
                            )
                        }
                        _ => (0, 0),
                    };
                    prev_up = Some(snap.upload_total);
                    prev_down = Some(snap.download_total);
                    prev_ts = Some(ts);

                    let sample = TrafficSample {
                        timestamp_ms: ts,
                        up_bps,
                        down_bps,
                        upload_total: snap.upload_total,
                        download_total: snap.download_total,
                        memory_bytes: snap.memory,
                    };

                    let mut hist = sampler_hist.write().unwrap_or_else(|p| p.into_inner());
                    if hist.len() >= MAX_TRAFFIC_SAMPLES {
                        hist.pop_front();
                    }
                    hist.push_back(sample);
                }
            }
        });

        {
            *self
                .mihomo
                .controller_port
                .write()
                .unwrap_or_else(|p| p.into_inner()) = Some(controller_port);
            *self
                .mihomo
                .version
                .write()
                .unwrap_or_else(|p| p.into_inner()) = version;
            *self
                .mihomo
                .last_error
                .write()
                .unwrap_or_else(|p| p.into_inner()) = None;
            *self
                .mihomo
                .controller
                .lock()
                .unwrap_or_else(|p| p.into_inner()) = Some(controller);
            *self
                .mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner()) = Some(Arc::clone(&scheduler));
            if let Some(old_sampler) = self
                .mihomo
                .traffic_sampler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .replace(sampler_handle)
            {
                old_sampler.abort();
            }
        }

        // Trigger an initial non-blocking evaluation so latencies and optimal nodes populate immediately.
        let sched_bg = Arc::clone(&scheduler);
        tokio::spawn(async move {
            let _ = sched_bg.evaluate_now().await;
        });

        Ok(self.mihomo_status())
    }

    #[cfg(feature = "core-mihomo")]
    pub fn stop_mihomo(&self) -> MihomoRuntimeStatus {
        if let Some(handle) = self
            .mihomo
            .traffic_sampler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            handle.abort();
        }
        if let Some(sched) = self
            .mihomo
            .scheduler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            drop(sched);
        }
        if let Some(ctrl) = self
            .mihomo
            .controller
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            let _ = ctrl.stop();
            self.logs.info("mihomo", "内置内核已停止");
        }
        *self
            .mihomo
            .controller_port
            .write()
            .unwrap_or_else(|p| p.into_inner()) = None;
        *self
            .mihomo
            .version
            .write()
            .unwrap_or_else(|p| p.into_inner()) = None;

        self.mihomo_status()
    }

    #[cfg(feature = "core-mihomo")]
    pub async fn restart_mihomo(self: &Arc<Self>) -> Result<MihomoRuntimeStatus, String> {
        self.stop_mihomo();
        self.start_mihomo().await
    }

    #[cfg(feature = "core-mihomo")]
    pub async fn reload_mihomo_if_running(self: &Arc<Self>) -> Result<(), String> {
        let controller = {
            self.mihomo
                .controller
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };
        let scheduler = {
            self.mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };

        let Some(ctrl) = controller else {
            if resolve_mihomo_binary().is_some() {
                let _ = self.start_mihomo().await?;
            }
            return Ok(());
        };

        let pool = self.unified_pool();
        let state = self.persisted_clone();
        let groups = self.merged_groups(&state);

        if let Some(sched) = &scheduler {
            sched
                .update_inputs(pool.clone(), state.strategy_channels.clone())
                .await;
            sched
                .set_delay_test_url(effective_delay_test_url(&state.settings.delay_test_url))
                .await;
        }

        let controller_port = ctrl.controller_port();
        let extra_opts = mihomo_extra_options(&state.settings);
        let yaml = generate_mihomo_config_with_options(
            &pool,
            &state.strategy_channels,
            &groups,
            state.settings.main_proxy_port,
            state.settings.main_proxy_listen_policy.clone(),
            controller_port,
            &self.mihomo.controller_secret,
            &extra_opts,
        )
        .map_err(|e| e.to_string())?;

        let mihomo_dir = self.data_dir.join("mihomo");
        std::fs::create_dir_all(&mihomo_dir)
            .map_err(|e| format!("failed to create mihomo work dir: {e}"))?;
        let config_path = mihomo_dir.join("config.yaml");
        std::fs::write(&config_path, yaml)
            .map_err(|e| format!("failed to write mihomo config: {e}"))?;

        if let Err(err) = ctrl.reload_config(&config_path).await {
            self.logs
                .error("mihomo", format!("内核配置热重载失败: {err}"));
            *self
                .mihomo
                .last_error
                .write()
                .unwrap_or_else(|p| p.into_inner()) = Some(err.to_string());
            return Err(err.to_string());
        }
        self.logs.info("mihomo", "内核配置已热重载");
        *self
            .mihomo
            .last_error
            .write()
            .unwrap_or_else(|p| p.into_inner()) = None;

        if let Some(sched) = scheduler {
            if !pool.nodes.is_empty() {
                tokio::spawn(async move {
                    let _ = sched.evaluate_now().await;
                });
            }
        }

        Ok(())
    }

    #[cfg(feature = "core-mihomo")]
    pub fn mihomo_status(&self) -> MihomoRuntimeStatus {
        let controller_guard = self
            .mihomo
            .controller
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let running = controller_guard.is_some();
        let ctrl_binary = controller_guard
            .as_ref()
            .and_then(|c| c.binary_path())
            .map(|p| p.to_string_lossy().to_string());
        drop(controller_guard);

        let controller_port = *self
            .mihomo
            .controller_port
            .read()
            .unwrap_or_else(|p| p.into_inner());
        let version = self
            .mihomo
            .version
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let binary_path = ctrl_binary.or_else(|| {
            self.mihomo
                .binary_path
                .read()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        });
        let work_dir = self.data_dir.join("mihomo").to_string_lossy().to_string();

        let state = self.persisted_clone();
        let active_channels = state
            .strategy_channels
            .iter()
            .filter(|c| c.enabled)
            .count();
        let total_nodes = self.unified_pool().nodes.len();
        let scheduler_interval_secs = self
            .mihomo
            .scheduler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .map(|s| s.interval_secs())
            .unwrap_or_else(|| compute_scheduler_interval_secs(&state.strategy_channels));
        let last_error = self
            .mihomo
            .last_error
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone();

        MihomoRuntimeStatus {
            running,
            version,
            binary_path,
            work_dir,
            controller_port,
            main_proxy_port: state.settings.main_proxy_port,
            active_channels,
            total_nodes,
            scheduler_interval_secs,
            last_error,
        }
    }

    #[cfg(feature = "core-mihomo")]
    pub async fn channel_statuses(&self) -> HashMap<String, ChannelRuntimeStatus> {
        let scheduler = {
            self.mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };
        if let Some(sched) = scheduler {
            sched.statuses().await
        } else {
            HashMap::new()
        }
    }

    #[cfg(feature = "core-mihomo")]
    pub fn traffic_history(&self) -> Vec<TrafficSample> {
        self.mihomo
            .traffic_history
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    /// Idempotent synchronous cleanup invoked on safe quit and app exit.
    pub fn shutdown_cleanup(&self) {
        self.logs.info("app", "正在执行安全退出清理");
        // 1. Stop active discovery session if any
        if let Some(handle) = self
            .discovery
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            let _ = handle.stop();
        }

        // 2. Restore system proxy snapshot so user never loses internet
        {
            let mut sp = self.sysproxy.lock().unwrap_or_else(|p| p.into_inner());
            let _ = sp.restore_snapshot();
        }

        // 3. Shutdown local PAC HTTP server
        if let Some(handle) = self
            .pac_server
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            handle.shutdown();
        }

        // 4. Stop Mihomo scheduler and sidecar process (Full edition only)
        #[cfg(feature = "core-mihomo")]
        {
            if let Some(handle) = self
                .mihomo
                .traffic_sampler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take()
            {
                handle.abort();
            }
            if let Some(sched) = self
                .mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take()
            {
                drop(sched);
            }
            if let Some(ctrl) = self
                .mihomo
                .controller
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take()
            {
                let _ = ctrl.stop();
            }
        }
    }
}

fn resolve_default_target(state: &PersistedState) -> ProxyTarget {
    #[cfg(feature = "core-mihomo")]
    {
        ProxyTarget {
            id: "main_port".to_string(),
            protocol: ProxyProtocol::Http,
            host: "127.0.0.1".to_string(),
            port: state.settings.main_proxy_port,
        }
    }

    #[cfg(not(feature = "core-mihomo"))]
    {
        if let Some(ext) = state
            .external_ports
            .iter()
            .find(|p| p.enabled && p.is_default)
            .or_else(|| state.external_ports.iter().find(|p| p.enabled))
        {
            ProxyTarget::from_external_port(ext)
        } else {
            ProxyTarget {
                id: "ext_default".to_string(),
                protocol: ProxyProtocol::Http,
                host: "127.0.0.1".to_string(),
                port: 7890,
            }
        }
    }
}

pub fn build_pac_compile_input(
    presets: &[PresetGroup],
    state: &PersistedState,
    diagnostic: Option<DiagnosticState>,
) -> PacCompileInput {
    let mut groups = merge_presets_with_overlay(presets, &state.preset_overlay);
    groups.extend(state.custom_groups.iter().cloned());

    let default_target = resolve_default_target(state);
    let mut targets: BTreeMap<String, ProxyTarget> = BTreeMap::new();

    for ext in &state.external_ports {
        if ext.enabled {
            targets.insert(ext.id.clone(), ProxyTarget::from_external_port(ext));
        }
    }

    #[cfg(feature = "core-mihomo")]
    {
        for ch in &state.strategy_channels {
            if !ch.enabled {
                continue;
            }
            let port = match &ch.channel_kind {
                ChannelKind::MainPort => state.settings.main_proxy_port,
                ChannelKind::StandalonePort { port, .. } => *port,
            };
            targets.insert(
                ch.id.clone(),
                ProxyTarget {
                    id: ch.id.clone(),
                    protocol: ProxyProtocol::Http,
                    host: "127.0.0.1".to_string(),
                    port,
                },
            );
        }
    }

    PacCompileInput {
        proxy_mode: state.proxy_mode,
        default_target,
        targets,
        groups,
        diagnostic,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ListenPolicy, RuleAction, RuleItem, RuleSource, RuleType};

    async fn create_test_state(test_name: &str) -> (Arc<AppState>, PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "mei_pac_state_test_{}_{}_{}",
            test_name,
            std::process::id(),
            now_ms()
        ));
        let data_dir = base.join("data");
        let log_dir = base.join("logs");
        std::fs::create_dir_all(&data_dir).unwrap();

        let mut initial = PersistedState::default();
        initial.settings.pac_port = 0; // ephemeral port for isolated test
        #[cfg(feature = "core-mihomo")]
        {
            initial.settings.main_proxy_port = pick_free_loopback_port(0);
        }
        Storage::new(&data_dir).save(&initial).unwrap();

        let app_state = AppState::initialize(data_dir, log_dir)
            .await
            .expect("test AppState should initialize");
        (app_state, base)
    }

    #[tokio::test]
    async fn test_save_app_group_handles_preset_overlay_and_custom_group() {
        let (state, tmp_dir) = create_test_state("groups").await;

        let snap = state.snapshot();
        let initial_rev = snap.pac_revision;
        let mut gh = snap
            .groups
            .iter()
            .find(|g| g.id == "preset_github")
            .expect("preset_github should exist")
            .clone();

        // Disable first base rule and add a new manual rule
        gh.rules[0].enabled = false;
        let disabled_id = gh.rules[0].id.clone();
        gh.rules.push(RuleItem {
            id: "custom_gh_extra".to_string(),
            rule_type: RuleType::DomainSuffix,
            pattern: "gist.github.com".to_string(),
            action: RuleAction::Proxy,
            enabled: true,
            target_id: None,
            source: RuleSource::Manual,
            note: None,
        });

        let updated = state.save_app_group(gh).expect("save preset overlay");
        assert!(updated.pac_revision > initial_rev);

        let gh_after = updated
            .groups
            .iter()
            .find(|g| g.id == "preset_github")
            .unwrap();
        assert!(
            !gh_after
                .rules
                .iter()
                .find(|r| r.id == disabled_id)
                .unwrap()
                .enabled
        );
        assert!(gh_after.rules.iter().any(|r| r.id == "custom_gh_extra"));

        // Deleting a built-in preset must fail
        assert!(state.delete_custom_group("preset_github").is_err());

        // Add & delete custom group
        let custom = AppGroup {
            id: "custom_internal".to_string(),
            name: "Internal".to_string(),
            category: "custom".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: None,
            rules: vec![],
        };
        let with_custom = state.save_app_group(custom).expect("save custom group");
        assert!(with_custom.groups.iter().any(|g| g.id == "custom_internal"));

        let after_toggle = state
            .toggle_group_enabled("custom_internal", false)
            .expect("toggle custom");
        assert!(
            !after_toggle
                .groups
                .iter()
                .find(|g| g.id == "custom_internal")
                .unwrap()
                .enabled
        );

        let after_delete = state
            .delete_custom_group("custom_internal")
            .expect("delete custom");
        assert!(!after_delete.groups.iter().any(|g| g.id == "custom_internal"));

        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }

    #[tokio::test]
    async fn test_quick_add_rule_and_apply_discovery_suggestions() {
        let (state, tmp_dir) = create_test_state("quick_and_disc").await;

        let snap = state
            .quick_add_rule(
                "preset_github",
                RuleType::DomainExact,
                "api.github.com".to_string(),
                RuleAction::Proxy,
                None,
            )
            .expect("quick_add_rule should succeed");
        let gh = snap
            .groups
            .iter()
            .find(|g| g.id == "preset_github")
            .unwrap();
        assert!(gh.rules.iter().any(|r| r.pattern == "api.github.com"));

        // Apply discovery suggestions to a brand-new group with duplicates
        let snap2 = state
            .apply_discovery_suggestions(
                "disc_new_app".to_string(),
                Some("My App".to_string()),
                None,
                vec![
                    "*.example.org".to_string(),
                    "example.org".to_string(),
                    "cdn.example.net".to_string(),
                ],
                true,
            )
            .expect("apply_discovery_suggestions should create group");

        let new_group = snap2
            .groups
            .iter()
            .find(|g| g.id == "disc_new_app")
            .expect("new group should exist");
        assert_eq!(new_group.name, "My App");
        assert_eq!(new_group.rules.len(), 2);
        assert!(new_group
            .rules
            .iter()
            .all(|r| r.rule_type == RuleType::DomainSuffix && r.source == RuleSource::Discovery));

        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }

    #[tokio::test]
    async fn test_save_settings_rebinds_pac_server_and_export_import() {
        let (state, tmp_dir) = create_test_state("settings_export").await;

        let initial_snap = state.snapshot();
        assert!(initial_snap.pac_port > 0);

        let mut new_settings = initial_snap.state.settings.clone();
        new_settings.pac_listen_policy = ListenPolicy::LanAll;
        let rebound_snap = state
            .save_settings(new_settings)
            .await
            .expect("rebind should succeed");
        assert_eq!(
            rebound_snap.state.settings.pac_listen_policy,
            ListenPolicy::LanAll
        );

        let mode_snap = state
            .set_proxy_mode(ProxyMode::Global)
            .expect("set_proxy_mode should succeed");
        assert_eq!(mode_snap.state.proxy_mode, ProxyMode::Global);

        let exported = state.export_config_json().expect("export should succeed");
        let _ = state
            .set_proxy_mode(ProxyMode::Direct)
            .expect("switch to direct");
        let imported = state
            .import_config_json(&exported)
            .expect("import should succeed");
        assert_eq!(imported.state.proxy_mode, ProxyMode::Global);

        // Idempotent cleanup
        state.shutdown_cleanup();
        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }

    #[tokio::test]
    async fn test_save_settings_rolls_back_pac_server_and_settings_on_bind_failure() {
        let (state, tmp_dir) = create_test_state("rebind_rollback").await;
        let data_dir = tmp_dir.join("data");

        let before = state.snapshot();
        assert!(before.pac_port > 0);
        let original_settings = before.state.settings.clone();

        // Attempt to bind to TEST-NET-1 (192.0.2.1), which is non-local and unbindable
        let mut bad_settings = original_settings.clone();
        bad_settings.pac_listen_policy =
            ListenPolicy::Custom(IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1)));

        let err = state
            .save_settings(bad_settings)
            .await
            .expect_err("binding to unbindable IP must fail");
        assert!(
            err.to_ascii_lowercase().contains("bind")
                || err.to_ascii_lowercase().contains("address")
                || err.to_ascii_lowercase().contains("assign"),
            "unexpected error: {err}"
        );

        // Verify in-memory settings, persisted state.json, and live PacServer were all preserved
        let after = state.snapshot();
        assert_eq!(after.state.settings, original_settings);
        assert!(
            state.pac_server.lock().unwrap().is_some(),
            "PAC server handle must be restored after bind failure"
        );
        assert!(after.pac_port > 0);

        let on_disk = Storage::load(&data_dir).expect("reload state.json");
        assert_eq!(on_disk.settings, original_settings);

        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }

    #[tokio::test]
    async fn test_apply_discovery_suggestions_deduplicates_against_base_preset_rules() {
        let (state, tmp_dir) = create_test_state("preset_dedup").await;

        let base_gh = state
            .presets
            .iter()
            .find(|p| p.id == "preset_github")
            .expect("preset_github must exist");
        let existing_base_pattern = base_gh.rules[0].pattern.clone();

        let snap = state
            .apply_discovery_suggestions(
                "preset_github".to_string(),
                None,
                None,
                vec![
                    existing_base_pattern.clone(),
                    format!("*.{existing_base_pattern}"),
                    "fresh-discovered.github-example.com".to_string(),
                ],
                true,
            )
            .expect("apply_discovery_suggestions on preset should succeed");

        let overlay = snap
            .state
            .preset_overlay
            .groups
            .get("preset_github")
            .expect("preset_github overlay should exist");
        assert_eq!(
            overlay.added_rules.len(),
            1,
            "base preset rule must not be duplicated into overlay.added_rules"
        );
        assert_eq!(
            overlay.added_rules[0].pattern,
            "fresh-discovered.github-example.com"
        );

        // Consecutive unique_id calls must never collide
        let id1 = unique_id("disc");
        let id2 = unique_id("disc");
        assert_ne!(id1, id2);

        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }

    #[cfg(feature = "core-mihomo")]
    #[tokio::test]
    async fn test_core_mihomo_subscriptions_persistence_and_status() {
        let (state, tmp_dir) = create_test_state("core_subs").await;

        let yaml = r#"
proxies:
  - name: "Tokyo 01"
    type: ss
    server: 1.2.3.4
    port: 443
"#;
        let rec = SubscriptionRecord::from_local_yaml("sub1", "My Sub", yaml, Some(50.0))
            .expect("parse local yaml");
        {
            let mut subs = state.mihomo.subscriptions.write().unwrap();
            subs.push(rec);
            state.persist_subscriptions(&subs).expect("persist subs");
        }

        let pool = state.unified_pool();
        assert_eq!(pool.nodes.len(), 1);
        assert_eq!(pool.nodes[0].namespaced_name, "sub_sub1::Tokyo 01");

        let status = state.stop_mihomo();
        assert!(!status.running);
        assert_eq!(status.total_nodes, 1);
        assert_eq!(status.active_channels, 1);
        assert!(!status.work_dir.is_empty());
        assert!(status.scheduler_interval_secs >= 15);

        state.shutdown_cleanup();
        let _ = std::fs::remove_dir_all(tmp_dir);
    }
}
