pub mod discovery;
pub mod network;
pub mod rules;

pub use discovery::*;
pub use network::*;
pub use rules::*;

use serde::{Deserialize, Serialize};

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PersistedState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub proxy_mode: ProxyMode,
    #[serde(default)]
    pub settings: AppSettings,
    #[serde(default)]
    pub preset_overlay: PresetOverlay,
    #[serde(default)]
    pub custom_groups: Vec<AppGroup>,
    #[serde(default)]
    pub external_ports: Vec<ExternalPortConfig>,
    #[serde(default)]
    pub strategy_channels: Vec<StrategyChannel>,
}

impl Default for PersistedState {
    fn default() -> Self {
        Self {
            schema_version: default_schema_version(),
            proxy_mode: ProxyMode::Whitelist,
            settings: AppSettings::default(),
            preset_overlay: PresetOverlay::default(),
            custom_groups: Vec::new(),
            external_ports: vec![ExternalPortConfig {
                id: "ext_default".to_string(),
                name: "Default Proxy".to_string(),
                host: "127.0.0.1".to_string(),
                port: 7890,
                protocol: ProxyProtocol::Http,
                is_default: true,
                enabled: true,
            }],
            strategy_channels: vec![StrategyChannel {
                id: "ch_default".to_string(),
                name: "Default Fastest".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 80,
                    interval_secs: 300,
                },
                subscription_ids: Vec::new(),
                keyword_filter: None,
            }],
        }
    }
}
