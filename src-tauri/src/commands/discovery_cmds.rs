use crate::discovery::{
    list_running_apps as query_running_apps, probe_candidates, suggest_wildcard_merges,
    DiscoverySession, DiscoverySessionConfig,
};
use crate::model::DiscoveryMode;
use crate::state::{AppState, AppStateSnapshot, DiscoveryProbeResult, DiscoveryStatus};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;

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

    let handle = DiscoverySession::start_with_config(cfg, on_restore)
        .await
        .map_err(|e| e.to_string())?;
    let obs_port = handle.observer_port();

    {
        let mut guard = state.discovery.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(handle);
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
