use crate::discovery::{
    list_running_apps as query_running_apps, probe_candidates, suggest_wildcard_merges,
    DiscoverySession, DiscoverySessionConfig, DiscoveryTelemetrySnapshot,
};
use crate::model::DiscoveryMode;
use crate::state::{AppState, AppStateSnapshot, DiscoveryProbeResult, DiscoveryStatus};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

const RADAR_WINDOW_LABEL: &str = "discovery-radar";

#[tauri::command]
pub fn list_running_apps() -> Vec<String> {
    query_running_apps()
}

#[tauri::command]
pub async fn start_discovery(
    state: State<'_, Arc<AppState>>,
    mode: DiscoveryMode,
    timeout_secs: Option<u64>,
    target_app: Option<String>,
) -> Result<DiscoveryStatus, String> {
    // Stop any previously active discovery session first
    {
        let mut guard = state.discovery.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(old) = guard.take() {
            let _ = old.stop();
        }
    }

    let timeout = timeout_secs
        .unwrap_or_else(|| state.persisted_clone().settings.discovery_timeout_secs)
        .clamp(5, 300);

    let app_state_for_restore = Arc::clone(state.inner());
    let on_restore = Arc::new(move || {
        // Hard timeout fired: handle is already marked stopped by DiscoverySession,
        // so reconcile_pac_and_sysproxy() compiles normal PAC and refreshes sysproxy.
        app_state_for_restore
            .logs
            .warn("discovery", "自动探测硬超时到达，已自动还原正常 PAC");
        app_state_for_restore.reconcile_pac_and_sysproxy();
    });

    let mut cfg = DiscoverySessionConfig::new(mode, Duration::from_secs(timeout));
    cfg.target_app = target_app.clone();
    cfg.proxy_addr = Some(state.active_proxy_addr());
    if mode == DiscoveryMode::Prune {
        cfg.seed_conns = state.build_prune_seed_conns(target_app.as_deref());
    }
    #[cfg(feature = "core-mihomo")]
    {
        cfg.extra_poller = Some(state.inner().build_mihomo_discovery_poller());
    }

    let handle = DiscoverySession::start_with_config(cfg, on_restore)
        .await
        .map_err(|e| e.to_string())?;
    let obs_port = handle.observer_port();

    {
        let mut guard = state.discovery.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(handle);
    }
    {
        let mut last = state
            .last_discovery_telemetry
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *last = None;
    }

    state.logs.info(
        "discovery",
        format!(
            "已启动自动探测 (模式: {:?}, 观察端口 :{}, 超时 {}s{})",
            mode,
            obs_port,
            timeout,
            target_app
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|a| format!(", 限定应用: {a}"))
                .unwrap_or_default()
        ),
    );

    // Switch PAC to diagnostic mode & refresh sysproxy URL
    state.reconcile_pac_and_sysproxy();

    Ok(state.discovery_status())
}

#[tauri::command]
pub async fn stop_discovery_and_probe(
    state: State<'_, Arc<AppState>>,
) -> Result<DiscoveryProbeResult, String> {
    let handle = {
        let mut guard = state.discovery.lock().unwrap_or_else(|p| p.into_inner());
        guard.take()
    };

    let Some(handle) = handle else {
        return Err("No active discovery session".to_string());
    };

    let mode = handle.mode();
    let mut final_telemetry = handle.telemetry_snapshot();
    final_telemetry.active = false;
    final_telemetry.remaining_secs = 0;
    final_telemetry.observer_port = None;
    {
        let mut last = state
            .last_discovery_telemetry
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *last = Some(final_telemetry);
    }
    let captured = handle.stop().map_err(|e| e.to_string())?;
    state.logs.info(
        "discovery",
        format!("已停止自动探测，共捕获 {} 个候选主机，开始并发可达性验证", captured.len()),
    );

    // Immediately restore normal PAC & refresh sysproxy before running probes
    state.reconcile_pac_and_sysproxy();

    let persisted = state.persisted_clone();
    let existing_rules = state.merged_groups(&persisted);
    let proxy_addr = state.active_proxy_addr();

    let suggestions = probe_candidates(&captured, proxy_addr, &existing_rules, mode).await;

    let recommended_domains: Vec<String> = suggestions
        .iter()
        .filter(|s| s.recommended)
        .map(|s| s.host.clone())
        .collect();
    let wildcard_suggestions = suggest_wildcard_merges(&recommended_domains);

    Ok(DiscoveryProbeResult {
        mode,
        captured_count: captured.len(),
        suggestions,
        wildcard_suggestions,
    })
}

#[tauri::command]
pub fn get_discovery_status(state: State<'_, Arc<AppState>>) -> Result<DiscoveryStatus, String> {
    Ok(state.discovery_status())
}

#[tauri::command]
pub fn get_discovery_telemetry(
    state: State<'_, Arc<AppState>>,
) -> Result<DiscoveryTelemetrySnapshot, String> {
    Ok(state.discovery_telemetry())
}

#[tauri::command]
pub fn apply_discovery_suggestions(
    state: State<'_, Arc<AppState>>,
    group_id: String,
    new_group_name: Option<String>,
    target_id: Option<String>,
    domains: Vec<String>,
    as_suffix: bool,
) -> Result<AppStateSnapshot, String> {
    state.apply_discovery_suggestions(group_id, new_group_name, target_id, domains, as_suffix)
}

#[tauri::command]
pub async fn prune_discovery_rules(
    state: State<'_, Arc<AppState>>,
    domains: Vec<String>,
) -> Result<AppStateSnapshot, String> {
    let snap = state.prune_discovery_rules(domains)?;
    #[cfg(feature = "core-mihomo")]
    {
        let _ = state.inner().reload_mihomo_if_running().await;
    }
    Ok(snap)
}

#[tauri::command]
pub fn open_discovery_radar_window(app: AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(RADAR_WINDOW_LABEL) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    let (x, y, width, height) = if let Some(mon) = monitor {
        let scale = mon.scale_factor();
        let pos = mon.position().to_logical::<f64>(scale);
        let size = mon.size().to_logical::<f64>(scale);
        (pos.x, pos.y, size.width, size.height)
    } else {
        (0.0, 0.0, 1440.0, 900.0)
    };

    let builder = WebviewWindowBuilder::new(
        &app,
        RADAR_WINDOW_LABEL,
        WebviewUrl::App("index.html?view=radar".into()),
    )
    .title("MeiRoute 白盒探测台")
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .position(x, y)
    .inner_size(width, height)
    .visible(true);

    let win = builder
        .build()
        .map_err(|e| format!("无法创建全屏探测窗口: {e}"))?;
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn close_discovery_radar_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(RADAR_WINDOW_LABEL) {
        let _ = win.close();
    }
    Ok(())
}
