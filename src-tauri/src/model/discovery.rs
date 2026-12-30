use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DiscoveryMode {
    #[default]
    Incremental,
    FullDirect,
    Prune,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProbeStatus {
    #[default]
    Pending,
    Reachable,
    Timeout,
    Reset,
    TlsError,
    DnsError,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedHost {
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub process_name: Option<String>,
    #[serde(default)]
    pub hit_count: u64,
    #[serde(default)]
    pub status: ProbeStatus,
    #[serde(default)]
    pub latency_ms: Option<u32>,
    #[serde(default)]
    pub suggested_pattern: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct DiscoverySessionState {
    pub active: bool,
    pub mode: DiscoveryMode,
    pub started_at_ms: Option<u64>,
    pub timeout_secs: u64,
    pub observer_port: Option<u16>,
}
