use crate::logs::LogEntry;
use crate::model::{
    AppGroup, AppSettings, ExternalPortConfig, ProxyMode, RuleAction, RuleType,
};
use crate::pac::{
    build_structured_preview, evaluate_url, PacEvalResult, PacImportStrategy, PacStructuredPreview,
};
use crate::state::{AppState, AppStateSnapshot, PacImportResult};
use crate::sysproxy::ManualProxyConflict;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
pub fn get_state(state: State<'_, Arc<AppState>>) -> Result<AppStateSnapshot, String> {
    Ok(state.snapshot())
}

#[tauri::command]
pub fn set_proxy_mode(
    state: State<'_, Arc<AppState>>,
    mode: ProxyMode,
) -> Result<AppStateSnapshot, String> {
    state.set_proxy_mode(mode)
}

#[tauri::command]
pub fn set_sysproxy_enabled(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<AppStateSnapshot, String> {
    state.set_sysproxy_enabled(enabled)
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
pub fn safe_quit(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state.shutdown_cleanup();
    app.exit(0);
    Ok(())
}
