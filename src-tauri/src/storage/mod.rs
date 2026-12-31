pub mod presets;

pub use presets::{load_bundled_presets, merge_presets_with_overlay, BUNDLED_PRESETS_JSON};

use crate::model::PersistedState;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};

#[derive(Debug)]
pub enum StorageError {
    Io(std::io::Error),
    Json(serde_json::Error),
    InvalidBundle(String),
}

impl fmt::Display for StorageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StorageError::Io(e) => write!(f, "storage I/O error: {}", e),
            StorageError::Json(e) => write!(f, "storage JSON error: {}", e),
            StorageError::InvalidBundle(msg) => write!(f, "invalid bundle: {}", msg),
        }
    }
}

impl std::error::Error for StorageError {}

impl From<std::io::Error> for StorageError {
    fn from(value: std::io::Error) -> Self {
        StorageError::Io(value)
    }
}

impl From<serde_json::Error> for StorageError {
    fn from(value: serde_json::Error) -> Self {
        StorageError::Json(value)
    }
}

impl Serialize for StorageError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type StorageResult<T> = Result<T, StorageError>;

const STATE_FILE_NAME: &str = "state.json";
const BUNDLE_FORMAT: &str = "mei-pac-bundle";
const BUNDLE_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ExportBundle {
    format: String,
    version: u32,
    state: PersistedState,
}

#[derive(Debug, Clone)]
pub struct Storage {
    dir: PathBuf,
}

impl Storage {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn load(dir: &Path) -> StorageResult<PersistedState> {
        let path = dir.join(STATE_FILE_NAME);
        if !path.exists() {
            return Ok(PersistedState::default());
        }
        let content = std::fs::read_to_string(&path)?;
        let state: PersistedState = serde_json::from_str(&content)?;
        Ok(state)
    }

    pub fn save(&self, state: &PersistedState) -> StorageResult<()> {
        std::fs::create_dir_all(&self.dir)?;
        let target = self.dir.join(STATE_FILE_NAME);
        let tmp = self.dir.join(format!("{}.tmp", STATE_FILE_NAME));
        let json = serde_json::to_string_pretty(state)?;
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &target)?;
        Ok(())
    }
}

pub fn export_bundle(state: &PersistedState) -> StorageResult<String> {
    let bundle = ExportBundle {
        format: BUNDLE_FORMAT.to_string(),
        version: BUNDLE_VERSION,
        state: state.clone(),
    };
    let json = serde_json::to_string_pretty(&bundle)?;
    Ok(json)
}

pub fn import_bundle(json: &str) -> StorageResult<PersistedState> {
    let bundle: ExportBundle = serde_json::from_str(json)?;
    if bundle.format != BUNDLE_FORMAT {
        return Err(StorageError::InvalidBundle(format!(
            "unsupported bundle format: {}",
            bundle.format
        )));
    }
    if bundle.version > BUNDLE_VERSION {
        return Err(StorageError::InvalidBundle(format!(
            "unsupported bundle version: {}",
            bundle.version
        )));
    }
    Ok(bundle.state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        AppGroup, ChannelKind, ChannelStrategy, GroupOverlay, ListenPolicy, NodeRef, ProxyMode,
        RuleAction, RuleItem, RuleSource, RuleType, StrategyChannel,
    };
    use std::net::{IpAddr, Ipv4Addr};

    #[test]
    fn test_listen_policy_bind_addr_resolution() {
        assert_eq!(
            ListenPolicy::LoopbackOnly.bind_ip(),
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))
        );
        assert_eq!(
            ListenPolicy::LanAll.bind_ip(),
            IpAddr::V4(Ipv4Addr::new(0, 0, 0, 0))
        );
        let custom_ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5));
        assert_eq!(ListenPolicy::Custom(custom_ip).bind_ip(), custom_ip);

        // Serialization roundtrip check
        let serialized = serde_json::to_string(&ListenPolicy::Custom(custom_ip)).unwrap();
        let deserialized: ListenPolicy = serde_json::from_str(&serialized).unwrap();
        assert_eq!(deserialized, ListenPolicy::Custom(custom_ip));
    }

    #[test]
    fn test_export_import_roundtrip() {
        let mut state = PersistedState::default();
        state.proxy_mode = ProxyMode::Global;
        state.settings.pac_listen_policy = ListenPolicy::LanAll;
        state.settings.main_proxy_listen_policy =
            ListenPolicy::Custom(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5)));
        state.preset_overlay.groups.insert(
            "preset_github".to_string(),
            GroupOverlay {
                enabled: Some(true),
                target_id: Some("ch_fixed_us".to_string()),
                disabled_rule_ids: vec!["gh_assets".to_string()],
                added_rules: vec![],
            },
        );
        state.custom_groups.push(AppGroup {
            id: "custom_work".to_string(),
            name: "Work".to_string(),
            category: "custom".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: Some("ch_fixed_us".to_string()),
            rules: vec![RuleItem {
                id: "rule_1".to_string(),
                rule_type: RuleType::DomainSuffix,
                pattern: "internal.example.com".to_string(),
                action: RuleAction::Proxy,
                enabled: true,
                target_id: None,
                source: RuleSource::Manual,
                note: Some("corp".to_string()),
            }],
        });
        state.strategy_channels.push(StrategyChannel {
            id: "ch_fixed_us".to_string(),
            name: "Fixed US".to_string(),
            enabled: true,
            channel_kind: ChannelKind::StandalonePort {
                port: 17891,
                listen_policy: Some(ListenPolicy::LanAll),
            },
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "sub_1".to_string(),
                    node_name: "US-West-01".to_string(),
                },
                block_on_missing: true,
                fallback_node: None,
            },
            subscription_ids: vec!["sub_1".to_string()],
            keyword_filter: Some("US".to_string()),
            excluded_nodes: Vec::new(),
        });

        let exported = export_bundle(&state).expect("export_bundle should succeed");
        let imported = import_bundle(&exported).expect("import_bundle should succeed");
        assert_eq!(imported, state);
    }

    #[test]
    fn test_storage_load_default_and_save_roundtrip() {
        let unique_dir = std::env::temp_dir().join(format!(
            "mei_pac_storage_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let loaded_default = Storage::load(&unique_dir).expect("missing file should yield default");
        assert_eq!(loaded_default, PersistedState::default());

        let mut modified = loaded_default;
        modified.proxy_mode = ProxyMode::Direct;
        let storage = Storage::new(&unique_dir);
        storage.save(&modified).expect("save should succeed");

        let reloaded = Storage::load(&unique_dir).expect("reload should succeed");
        assert_eq!(reloaded, modified);

        let _ = std::fs::remove_dir_all(&unique_dir);
    }

    #[test]
    fn test_proxy_mode_smart_alias() {
        let mode: ProxyMode = serde_json::from_str("\"smart\"").unwrap();
        assert_eq!(mode, ProxyMode::Whitelist);
    }

    #[test]
    fn test_import_bundle_rejects_invalid_format() {
        let bad = r#"{"format":"other-app","version":1,"state":{}}"#;
        let err = import_bundle(bad).expect_err("must reject wrong bundle format");
        assert!(matches!(err, StorageError::InvalidBundle(_)));
    }
}
