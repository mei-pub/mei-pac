pub mod discovery;
pub mod network;
pub mod rules;

pub use discovery::*;
pub use network::*;
pub use rules::*;

use serde::{Deserialize, Serialize};

pub const BROWSER_DEFAULT_GROUP_ID: &str = "browser_default";
pub const BROWSER_DEFAULT_GROUP_NAME: &str = "浏览器默认";

fn default_schema_version() -> u32 {
    1
}

pub fn default_browser_group() -> AppGroup {
    AppGroup {
        id: BROWSER_DEFAULT_GROUP_ID.to_string(),
        name: BROWSER_DEFAULT_GROUP_NAME.to_string(),
        category: "browser".to_string(),
        icon: None,
        enabled: true,
        is_preset: false,
        target_id: None,
        rules: Vec::new(),
    }
}

pub fn ensure_browser_default_group(groups: &mut Vec<AppGroup>) {
    if !groups.iter().any(|g| g.id == BROWSER_DEFAULT_GROUP_ID) {
        groups.insert(0, default_browser_group());
    }
}

fn default_browser_groups() -> Vec<AppGroup> {
    vec![default_browser_group()]
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PersistedState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub proxy_mode: ProxyMode,
    #[serde(default)]
    pub sysproxy_enabled: bool,
    #[serde(default)]
    pub settings: AppSettings,
    #[serde(default)]
    pub preset_overlay: PresetOverlay,
    #[serde(default)]
    pub custom_groups: Vec<AppGroup>,
    #[serde(default = "default_browser_groups")]
    pub browser_groups: Vec<AppGroup>,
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
            sysproxy_enabled: false,
            settings: AppSettings::default(),
            preset_overlay: PresetOverlay::default(),
            custom_groups: Vec::new(),
            browser_groups: default_browser_groups(),
            external_ports: vec![ExternalPortConfig {
                id: "ext_default".to_string(),
                name: "Default Proxy".to_string(),
                host: "127.0.0.1".to_string(),
                port: 7890,
                protocol: ProxyProtocol::Http,
                is_default: true,
                enabled: true,
            }],
            strategy_channels: vec![
                StrategyChannel {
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
                    excluded_nodes: Vec::new(),
                },
                StrategyChannel {
                    id: "ch_browser_default".to_string(),
                    name: "浏览器日常通道".to_string(),
                    enabled: true,
                    channel_kind: ChannelKind::BrowserPort,
                    strategy: ChannelStrategy::Fastest {
                        tolerance_ms: 80,
                        interval_secs: 300,
                    },
                    subscription_ids: Vec::new(),
                    keyword_filter: None,
                    excluded_nodes: Vec::new(),
                },
            ],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_persisted_state_backwards_compat_and_browser_default_group() {
        let legacy_json = r#"{
            "schema_version": 1,
            "proxy_mode": "whitelist",
            "settings": { "pac_port": 17888, "main_proxy_port": 17890 },
            "custom_groups": [],
            "external_ports": [],
            "strategy_channels": []
        }"#;
        let mut parsed: PersistedState =
            serde_json::from_str(legacy_json).expect("legacy state.json should deserialize");
        assert!(!parsed.sysproxy_enabled);
        assert_eq!(parsed.settings.browser_proxy_port, 17895);
        assert_eq!(
            parsed.settings.browser_proxy_listen_policy,
            ListenPolicy::LoopbackOnly
        );
        assert_eq!(parsed.browser_groups.len(), 1);
        assert_eq!(parsed.browser_groups[0].id, BROWSER_DEFAULT_GROUP_ID);

        parsed.browser_groups.clear();
        ensure_browser_default_group(&mut parsed.browser_groups);
        assert_eq!(parsed.browser_groups.len(), 1);
        assert_eq!(parsed.browser_groups[0].id, BROWSER_DEFAULT_GROUP_ID);
    }
}
