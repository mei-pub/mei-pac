#[cfg(feature = "core-mihomo")]
pub mod core_mihomo;
pub mod discovery;
pub mod model;
pub mod pac;
pub mod storage;
pub mod sysproxy;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppCapabilities {
    pub has_embedded_core: bool,
    pub app_version: String,
    pub edition: String,
}

pub fn build_app_capabilities() -> AppCapabilities {
    let has_embedded_core = cfg!(feature = "core-mihomo");
    let edition = if has_embedded_core {
        "meiroute"
    } else {
        "mei-pac"
    };

    AppCapabilities {
        has_embedded_core,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        edition: edition.to_string(),
    }
}

#[tauri::command]
fn get_app_capabilities() -> AppCapabilities {
    build_app_capabilities()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_app_capabilities])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_capabilities_reflect_cargo_feature() {
        let caps = build_app_capabilities();
        assert_eq!(caps.has_embedded_core, cfg!(feature = "core-mihomo"));
        assert!(!caps.app_version.is_empty());
        if cfg!(feature = "core-mihomo") {
            assert_eq!(caps.edition, "meiroute");
        } else {
            assert_eq!(caps.edition, "mei-pac");
        }
    }
}
