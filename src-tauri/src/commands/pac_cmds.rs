use crate::logs::LogEntry;
use crate::model::{
    AppGroup, AppSettings, ExternalPortConfig, ProxyMode, RuleAction, RuleType,
};
use crate::pac::{
    build_structured_preview, evaluate_url, PacEvalResult, PacImportStrategy, PacStructuredPreview,
};
use crate::state::{AppState, AppStateSnapshot, PacImportResult};
use crate::sysproxy::ManualProxyConflict;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
pub fn get_state(state: State<'_, Arc<AppState>>) -> Result<AppStateSnapshot, String> {
    Ok(state.snapshot())
}

#[tauri::command]
pub async fn set_proxy_mode(
    state: State<'_, Arc<AppState>>,
    mode: ProxyMode,
) -> Result<AppStateSnapshot, String> {
    let snapshot = state.set_proxy_mode(mode)?;
    #[cfg(feature = "core-mihomo")]
    {
        let _ = state.inner().reload_mihomo_if_running().await;
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn set_sysproxy_enabled(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<AppStateSnapshot, String> {
    state.inner().set_takeover_enabled(enabled).await
}

#[tauri::command]
pub fn save_app_group(
    state: State<'_, Arc<AppState>>,
    group: AppGroup,
) -> Result<AppStateSnapshot, String> {
    state.save_app_group(group)
}

#[tauri::command]
pub fn delete_custom_group(
    state: State<'_, Arc<AppState>>,
    group_id: String,
) -> Result<AppStateSnapshot, String> {
    state.delete_custom_group(&group_id)
}

#[tauri::command]
pub fn toggle_group_enabled(
    state: State<'_, Arc<AppState>>,
    group_id: String,
    enabled: bool,
) -> Result<AppStateSnapshot, String> {
    state.toggle_group_enabled(&group_id, enabled)
}

#[tauri::command]
pub fn quick_add_rule(
    state: State<'_, Arc<AppState>>,
    group_id: String,
    rule_type: RuleType,
    value: String,
    action: RuleAction,
    target_id: Option<String>,
) -> Result<AppStateSnapshot, String> {
    state.quick_add_rule(&group_id, rule_type, value, action, target_id)
}

#[tauri::command]
pub fn save_external_ports(
    state: State<'_, Arc<AppState>>,
    ports: Vec<ExternalPortConfig>,
) -> Result<AppStateSnapshot, String> {
    state.save_external_ports(ports)
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, Arc<AppState>>,
    settings: AppSettings,
) -> Result<AppStateSnapshot, String> {
    state.save_settings(settings).await
}

#[tauri::command]
pub fn preview_pac(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    Ok(state.pac_state.compiled_script())
}

#[tauri::command]
pub fn get_pac_structured_preview(
    state: State<'_, Arc<AppState>>,
) -> Result<PacStructuredPreview, String> {
    let input = state.current_pac_compile_input();
    Ok(build_structured_preview(&input))
}

#[tauri::command]
pub fn evaluate_pac_url(
    state: State<'_, Arc<AppState>>,
    raw_url: String,
) -> Result<PacEvalResult, String> {
    let input = state.current_pac_compile_input();
    Ok(evaluate_url(&input, &raw_url))
}

#[tauri::command]
pub fn export_config_json(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    state.export_config_json()
}

#[tauri::command]
pub fn import_config_json(
    state: State<'_, Arc<AppState>>,
    json: String,
) -> Result<AppStateSnapshot, String> {
    state.import_config_json(&json)
}

#[tauri::command]
pub async fn import_pac_rules(
    state: State<'_, Arc<AppState>>,
    pac_content: String,
    strategy: PacImportStrategy,
    target_group_id: Option<String>,
    new_group_name: Option<String>,
    target_id: Option<String>,
) -> Result<PacImportResult, String> {
    state
        .import_pac_rules(
            &pac_content,
            strategy,
            target_group_id,
            new_group_name,
            target_id,
        )
        .await
}

#[tauri::command]
pub fn check_sysproxy_conflict(
    state: State<'_, Arc<AppState>>,
) -> Result<Option<ManualProxyConflict>, String> {
    state.check_sysproxy_conflict()
}

#[tauri::command]
pub fn get_log_dir_path(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    Ok(state.log_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_app_logs(
    state: State<'_, Arc<AppState>>,
    level: Option<String>,
    source: Option<String>,
    search: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<LogEntry>, String> {
    Ok(state
        .logs
        .query(level.as_deref(), source.as_deref(), search.as_deref(), limit))
}

#[tauri::command]
pub fn clear_app_logs(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state.logs.clear();
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
struct TrayNavigatePayload {
    page: String,
    channels_tab: Option<String>,
}

#[tauri::command]
pub fn open_main_window(
    app: AppHandle,
    page: Option<String>,
    channels_tab: Option<String>,
) -> Result<(), String> {
    if let Some(popover) = app.get_webview_window("tray-popover") {
        let _ = popover.hide();
    }
    crate::set_macos_dock_visible(&app, true);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    if let Some(page) = page {
        let _ = app.emit("tray-navigate", TrayNavigatePayload { page, channels_tab });
    }
    Ok(())
}

#[tauri::command]
pub fn hide_tray_popover(app: AppHandle) -> Result<(), String> {
    if let Some(popover) = app.get_webview_window("tray-popover") {
        let _ = popover.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn resize_tray_popover(app: AppHandle, height: f64) -> Result<(), String> {
    if let Some(popover) = app.get_webview_window("tray-popover") {
        let clamped_h = height.clamp(280.0, 760.0);
        #[cfg(feature = "core-mihomo")]
        let target_w = 360.0;
        #[cfg(not(feature = "core-mihomo"))]
        let target_w = 324.0;
        let _ = popover.set_size(tauri::LogicalSize::new(target_w, clamped_h));
    }
    Ok(())
}

#[tauri::command]
pub fn safe_quit(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state.shutdown_cleanup();
    app.exit(0);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionGuideInfo {
    pub bridge_url: String,
    pub bridge_port: u16,
    pub bridge_online: bool,
    pub extension_dir: String,
    pub exists: bool,
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("failed to create directory {}: {e}", dst.display()))?;
    let mut copied = 0usize;
    let entries = fs::read_dir(src)
        .map_err(|e| format!("failed to read directory {}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to read directory entry: {e}"))?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let from = entry.path();
        let to = dst.join(&name);
        let file_type = entry
            .file_type()
            .map_err(|e| format!("failed to inspect {}: {e}", from.display()))?;
        if file_type.is_dir() {
            copied += copy_dir_recursive(&from, &to)?;
        } else if file_type.is_file() {
            fs::copy(&from, &to).map_err(|e| {
                format!(
                    "failed to copy {} to {}: {e}",
                    from.display(),
                    to.display()
                )
            })?;
            copied += 1;
        }
    }
    Ok(copied)
}

#[cfg(feature = "core-mihomo")]
const EDITION_APP_ICON_32: &[u8] = include_bytes!("../../icons-meiroute/32x32.png");
#[cfg(feature = "core-mihomo")]
const EDITION_APP_ICON_64: &[u8] = include_bytes!("../../icons-meiroute/64x64.png");
#[cfg(feature = "core-mihomo")]
const EDITION_APP_ICON_128: &[u8] = include_bytes!("../../icons-meiroute/128x128.png");

#[cfg(not(feature = "core-mihomo"))]
const EDITION_APP_ICON_32: &[u8] = include_bytes!("../../icons/32x32.png");
#[cfg(not(feature = "core-mihomo"))]
const EDITION_APP_ICON_64: &[u8] = include_bytes!("../../icons/64x64.png");
#[cfg(not(feature = "core-mihomo"))]
const EDITION_APP_ICON_128: &[u8] = include_bytes!("../../icons/128x128.png");

fn sync_edition_extension_icons(target_dir: &Path) -> Result<(), String> {
    let icons_dir = target_dir.join("icons");
    fs::create_dir_all(&icons_dir)
        .map_err(|e| format!("failed to create {}: {e}", icons_dir.display()))?;
    for (filename, bytes) in [
        ("icon32.png", EDITION_APP_ICON_32),
        ("icon64.png", EDITION_APP_ICON_64),
        ("icon128.png", EDITION_APP_ICON_128),
    ] {
        let dest = icons_dir.join(filename);
        fs::write(&dest, bytes)
            .map_err(|e| format!("failed to write {}: {e}", dest.display()))?;
    }
    Ok(())
}

pub(crate) fn sync_extension_dir(source_dir: &Path, target_dir: &Path) -> Result<usize, String> {
    if !source_dir.join("manifest.json").is_file() {
        return Err(format!(
            "extension manifest.json not found in {}",
            source_dir.display()
        ));
    }
    let copied = copy_dir_recursive(source_dir, target_dir)?;
    sync_edition_extension_icons(target_dir)?;
    Ok(copied)
}

fn resolve_preferred_extension_target_dirs(app: &AppHandle, data_dir: &Path) -> Vec<PathBuf> {
    let mut targets = Vec::new();
    #[cfg(target_os = "macos")]
    {
        // macOS Chrome/Edge file picker hides ~/Library by default; sync into ~/Documents/MeiSmartHelper first
        if let Ok(doc_dir) = app.path().document_dir() {
            targets.push(doc_dir.join("MeiSmartHelper"));
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    targets.push(data_dir.join("browser-extension"));
    targets
}

fn resolve_and_sync_extension_dir(app: &AppHandle, data_dir: &Path) -> (PathBuf, bool) {
    let target_dirs = resolve_preferred_extension_target_dirs(app, data_dir);
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("browser-extension"));
        candidates.push(resource_dir.join("_up_").join("browser-extension"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../browser-extension"));

    for target_dir in &target_dirs {
        for candidate in &candidates {
            if candidate.join("manifest.json").is_file()
                && sync_extension_dir(candidate, target_dir).is_ok()
                && target_dir.join("manifest.json").is_file()
            {
                return (target_dir.clone(), true);
            }
        }
    }

    for target_dir in &target_dirs {
        if target_dir.join("manifest.json").is_file() {
            return (target_dir.clone(), true);
        }
    }

    let fallback = target_dirs
        .into_iter()
        .next()
        .unwrap_or_else(|| data_dir.join("browser-extension"));
    (fallback, false)
}

#[tauri::command]
pub async fn save_browser_groups(
    state: State<'_, Arc<AppState>>,
    groups: Vec<AppGroup>,
) -> Result<AppStateSnapshot, String> {
    state.save_browser_groups(groups).await
}

#[tauri::command]
pub fn get_extension_info(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<ExtensionGuideInfo, String> {
    let (_, bridge_port) = state.pac_url_and_port();
    let bridge_online = state
        .pac_server
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .is_some();
    let bridge_url = format!("http://127.0.0.1:{bridge_port}/api/v1");
    let (ext_dir, exists) = resolve_and_sync_extension_dir(&app, &state.data_dir);

    Ok(ExtensionGuideInfo {
        bridge_url,
        bridge_port,
        bridge_online,
        extension_dir: ext_dir.to_string_lossy().to_string(),
        exists,
    })
}

#[tauri::command]
pub fn open_extension_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let (ext_dir, exists) = resolve_and_sync_extension_dir(&app, &state.data_dir);
    if !exists {
        return Err(format!(
            "未找到可用的浏览器扩展目录：{}",
            ext_dir.display()
        ));
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&ext_dir)
            .spawn()
            .map_err(|e| format!("无法在访达中打开目录 {}: {e}", ext_dir.display()))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&ext_dir)
            .spawn()
            .map_err(|e| format!("无法在资源管理器中打开目录 {}: {e}", ext_dir.display()))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&ext_dir)
            .spawn()
            .map_err(|e| format!("无法打开目录 {}: {e}", ext_dir.display()))?;
    }

    Ok(ext_dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_sync_extension_dir_copies_manifest_and_icons() {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../browser-extension");
        assert!(
            source.join("manifest.json").is_file(),
            "workspace browser-extension/manifest.json should exist"
        );

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_root = std::env::temp_dir().join(format!(
            "mei-pac-ext-sync-test-{}-{nonce}",
            std::process::id()
        ));
        let target = temp_root.join("browser-extension");

        let copied = sync_extension_dir(&source, &target).expect("sync should succeed");
        assert!(copied >= 6, "expected extension files and icons to be copied");
        assert!(target.join("manifest.json").is_file());
        assert!(target.join("background.js").is_file());
        assert!(target.join("popup.html").is_file());
        assert!(target.join("popup.css").is_file());
        assert!(target.join("popup.js").is_file());
        assert!(target.join("icons").join("icon128.png").is_file());
        assert!(target.join("icons").join("icon64.png").is_file());
        assert!(target.join("icons").join("icon32.png").is_file());
        assert_eq!(
            fs::read(target.join("icons").join("icon32.png")).unwrap(),
            EDITION_APP_ICON_32
        );
        assert_eq!(
            fs::read(target.join("icons").join("icon64.png")).unwrap(),
            EDITION_APP_ICON_64
        );
        assert_eq!(
            fs::read(target.join("icons").join("icon128.png")).unwrap(),
            EDITION_APP_ICON_128
        );

        // Re-syncing over existing directory should also succeed cleanly
        let copied_again = sync_extension_dir(&source, &target).expect("re-sync should succeed");
        assert_eq!(copied, copied_again);

        let _ = fs::remove_dir_all(&temp_root);
    }
}
