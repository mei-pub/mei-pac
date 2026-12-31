use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

fn default_true() -> bool {
    true
}

fn default_pac_port() -> u16 {
    17888
}

fn default_main_proxy_port() -> u16 {
    17890
}

fn default_browser_proxy_port() -> u16 {
    17895
}

fn default_theme() -> String {
    "system".to_string()
}

fn default_log_level() -> String {
    "info".to_string()
}

fn default_discovery_timeout_secs() -> u64 {
    60
}

fn default_tolerance_ms() -> u32 {
    80
}

fn default_interval_secs() -> u64 {
    300
}

fn default_min_remaining_gb() -> f64 {
    10.0
}

fn default_quota_interval_secs() -> u64 {
    300
}

pub fn default_system_proxy_bypass() -> Vec<String> {
    vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
        "10.0.0.0/8".to_string(),
        "172.16.0.0/12".to_string(),
        "192.168.0.0/16".to_string(),
        "*.local".to_string(),
    ]
}

pub fn default_tun_stack() -> String {
    "mixed".to_string()
}

pub fn default_delay_test_url() -> String {
    "https://www.gstatic.com/generate_204".to_string()
}

pub fn default_tray_quick_actions() -> Vec<String> {
    vec![
        "discovery_incremental".to_string(),
        "copy_browser_port".to_string(),
        "copy_pac_url".to_string(),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NetworkTakeoverMode {
    #[default]
    Pac,
    SystemProxy,
    Tun,
    TransparentProxy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TunElevationMode {
    #[default]
    PromptEachTime,
    PersistentOnce,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "type", content = "ip", rename_all = "snake_case")]
pub enum ListenPolicy {
    #[default]
    LoopbackOnly,
    LanAll,
    Custom(IpAddr),
}

impl ListenPolicy {
    pub fn bind_ip(&self) -> IpAddr {
        match self {
            ListenPolicy::LoopbackOnly => IpAddr::V4(Ipv4Addr::LOCALHOST),
            ListenPolicy::LanAll => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            ListenPolicy::Custom(ip) => *ip,
        }
    }

    pub fn socket_addr(&self, port: u16) -> SocketAddr {
        SocketAddr::new(self.bind_ip(), port)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProxyProtocol {
    #[default]
    Http,
    Socks5,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalPortConfig {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub protocol: ProxyProtocol,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeRef {
    pub subscription_id: String,
    pub node_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelKind {
    #[default]
    MainPort,
    BrowserPort,
    StandalonePort {
        port: u16,
        #[serde(default)]
        listen_policy: Option<ListenPolicy>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelStrategy {
    Fixed {
        node_ref: NodeRef,
        #[serde(default = "default_true")]
        block_on_missing: bool,
        #[serde(default)]
        fallback_node: Option<NodeRef>,
    },
    Fastest {
        #[serde(default = "default_tolerance_ms")]
        tolerance_ms: u32,
        #[serde(default = "default_interval_secs")]
        interval_secs: u64,
    },
    QuotaFirst {
        #[serde(default = "default_min_remaining_gb")]
        min_remaining_gb: f64,
        #[serde(default = "default_quota_interval_secs")]
        interval_secs: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StrategyChannel {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub channel_kind: ChannelKind,
    pub strategy: ChannelStrategy,
    #[serde(default)]
    pub subscription_ids: Vec<String>,
    #[serde(default)]
    pub keyword_filter: Option<String>,
    #[serde(default)]
    pub excluded_nodes: Vec<NodeRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_pac_port")]
    pub pac_port: u16,
    #[serde(default)]
    pub pac_listen_policy: ListenPolicy,
    #[serde(default = "default_main_proxy_port")]
    pub main_proxy_port: u16,
    #[serde(default)]
    pub main_proxy_listen_policy: ListenPolicy,
    #[serde(default = "default_browser_proxy_port")]
    pub browser_proxy_port: u16,
    #[serde(default)]
    pub browser_proxy_listen_policy: ListenPolicy,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default)]
    pub silent_start: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_log_level")]
    pub log_level: String,
    #[serde(default = "default_true")]
    pub auto_check_update: bool,
    #[serde(default = "default_discovery_timeout_secs")]
    pub discovery_timeout_secs: u64,
    #[serde(default)]
    pub network_takeover_mode: NetworkTakeoverMode,
    #[serde(default = "default_system_proxy_bypass")]
    pub system_proxy_bypass: Vec<String>,
    #[serde(default)]
    pub tun_enabled: bool,
    #[serde(default = "default_tun_stack")]
    pub tun_stack: String,
    #[serde(default = "default_true")]
    pub tun_dns_hijack: bool,
    #[serde(default)]
    pub tun_elevation_mode: TunElevationMode,
    #[serde(default)]
    pub ipv6_enabled: bool,
    #[serde(default = "default_delay_test_url")]
    pub delay_test_url: String,
    #[serde(default = "default_tray_quick_actions")]
    pub tray_quick_actions: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_adapt_network_change: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            pac_port: default_pac_port(),
            pac_listen_policy: ListenPolicy::LoopbackOnly,
            main_proxy_port: default_main_proxy_port(),
            main_proxy_listen_policy: ListenPolicy::LoopbackOnly,
            browser_proxy_port: default_browser_proxy_port(),
            browser_proxy_listen_policy: ListenPolicy::LoopbackOnly,
            autostart: false,
            silent_start: false,
            theme: default_theme(),
            log_level: default_log_level(),
            auto_check_update: true,
            discovery_timeout_secs: default_discovery_timeout_secs(),
            network_takeover_mode: NetworkTakeoverMode::Pac,
            system_proxy_bypass: default_system_proxy_bypass(),
            tun_enabled: false,
            tun_stack: default_tun_stack(),
            tun_dns_hijack: true,
            tun_elevation_mode: TunElevationMode::PromptEachTime,
            ipv6_enabled: false,
            delay_test_url: default_delay_test_url(),
            tray_quick_actions: default_tray_quick_actions(),
            auto_adapt_network_change: true,
        }
    }
}
