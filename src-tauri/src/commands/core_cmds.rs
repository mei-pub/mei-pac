use crate::core_mihomo::{
    evaluate_channel_target, fetch_subscription_url, generate_mihomo_config, ChannelDecision,
    ChannelRuntimeStatus, SubscriptionRecord,
};
use crate::model::StrategyChannel;
use crate::state::{
    unique_id, AppState, AppStateSnapshot, MihomoRuntimeStatus, SubscriptionSummaryWithRaw,
    UnifiedNodeInfo,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const DEFAULT_VALIDATION_CONTROLLER_PORT: u16 = 19090;

fn summaries_from_state(state: &AppState) -> Vec<SubscriptionSummaryWithRaw> {
    let subs = state
        .mihomo
        .subscriptions
        .read()
        .unwrap_or_else(|p| p.into_inner());
    subs.iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect()
}

#[tauri::command]
pub fn list_subscriptions(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    Ok(summaries_from_state(&state))
}

#[tauri::command]
pub async fn add_subscription_url(
    state: State<'_, Arc<AppState>>,
    name: String,
    url: String,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let trimmed_name = name.trim().to_string();
    let trimmed_url = url.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("Subscription name cannot be empty".to_string());
    }
    if trimmed_url.is_empty() {
        return Err("Subscription URL cannot be empty".to_string());
    }

    let sub_id = unique_id("s");
    let record = fetch_subscription_url(&sub_id, &trimmed_name, &trimmed_url)
        .await
        .map_err(|e| e.to_string())?;

    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        subs.push(record);
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    Ok(snapshot_subs
        .iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect())
}

#[tauri::command]
pub async fn import_subscription_yaml(
    state: State<'_, Arc<AppState>>,
    name: String,
    yaml_content: String,
    manual_quota_gb: Option<f64>,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("Subscription name cannot be empty".to_string());
    }

    let sub_id = unique_id("s");
    let record = SubscriptionRecord::from_local_yaml(
        &sub_id,
        &trimmed_name,
        &yaml_content,
        manual_quota_gb,
    )
    .map_err(|e| e.to_string())?;

    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        subs.push(record);
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    Ok(snapshot_subs
        .iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect())
}

#[tauri::command]
pub async fn refresh_subscription(
    state: State<'_, Arc<AppState>>,
    sub_id: String,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let existing = {
        let subs = state
            .mihomo
            .subscriptions
            .read()
            .unwrap_or_else(|p| p.into_inner());
        subs.iter().find(|s| s.id == sub_id).cloned()
    };

    let Some(existing) = existing else {
        return Err(format!("Subscription not found: {sub_id}"));
    };

    let Some(url) = existing.url.clone() else {
        return Err("Local YAML subscription has no remote URL to refresh".to_string());
    };

    let mut refreshed = fetch_subscription_url(&existing.id, &existing.name, &url)
        .await
        .map_err(|e| e.to_string())?;
    refreshed.enabled = existing.enabled;
    refreshed.manual_quota_gb = existing.manual_quota_gb;

    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(slot) = subs.iter_mut().find(|s| s.id == sub_id) {
            *slot = refreshed;
        }
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    Ok(snapshot_subs
        .iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect())
}

#[tauri::command]
pub async fn delete_subscription(
    state: State<'_, Arc<AppState>>,
    sub_id: String,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        let before = subs.len();
        subs.retain(|s| s.id != sub_id);
        if subs.len() == before {
            return Err(format!("Subscription not found: {sub_id}"));
        }
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    Ok(snapshot_subs
        .iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect())
}

#[tauri::command]
pub async fn set_subscription_manual_quota(
    state: State<'_, Arc<AppState>>,
    sub_id: String,
    manual_quota_gb: Option<f64>,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        let Some(slot) = subs.iter_mut().find(|s| s.id == sub_id) else {
            return Err(format!("Subscription not found: {sub_id}"));
        };
        slot.manual_quota_gb = manual_quota_gb;
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    Ok(snapshot_subs
        .iter()
        .map(SubscriptionSummaryWithRaw::from_record)
        .collect())
}

#[tauri::command]
pub fn get_unified_nodes(state: State<'_, Arc<AppState>>) -> Result<Vec<UnifiedNodeInfo>, String> {
    let pool = state.unified_pool();
    let delays = state
        .mihomo
        .node_delays
        .read()
        .unwrap_or_else(|p| p.into_inner());

    Ok(pool
        .nodes
        .into_iter()
        .map(|node| {
            let delay_ms = delays.get(&node.namespaced_name).copied();
            UnifiedNodeInfo {
                namespaced_name: node.namespaced_name,
                subscription_id: node.subscription_id,
                subscription_name: node.subscription_name,
                original_name: node.original_name,
                node_type: node.node_type,
                delay_ms,
            }
        })
        .collect())
}

#[tauri::command]
pub async fn save_strategy_channels(
    state: State<'_, Arc<AppState>>,
    channels: Vec<StrategyChannel>,
) -> Result<AppStateSnapshot, String> {
    // Validate ports and config generation before persisting
    let pool = state.unified_pool();
    let persisted = state.persisted_clone();
    let groups = state.merged_groups(&persisted);
    let controller_port = state
        .mihomo
        .controller_port
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .unwrap_or(DEFAULT_VALIDATION_CONTROLLER_PORT);

    generate_mihomo_config(
        &pool,
        &channels,
        &groups,
        persisted.settings.main_proxy_port,
        persisted.settings.main_proxy_listen_policy.clone(),
        controller_port,
        &state.mihomo.controller_secret,
    )
    .map_err(|e| e.to_string())?;

    {
        let mut st = state.persisted.write().unwrap_or_else(|p| p.into_inner());
        st.strategy_channels = channels;
        state.storage.save(&st).map_err(|e| e.to_string())?;
    }

    state.reconcile_pac_and_sysproxy();
    state.reload_mihomo_if_running().await?;

    Ok(state.snapshot())
}

#[tauri::command]
pub async fn get_channel_statuses(
    state: State<'_, Arc<AppState>>,
) -> Result<HashMap<String, ChannelRuntimeStatus>, String> {
    Ok(state.channel_statuses().await)
}

#[tauri::command]
pub async fn trigger_strategy_evaluation(
    state: State<'_, Arc<AppState>>,
) -> Result<HashMap<String, ChannelRuntimeStatus>, String> {
    let mut scheduler = {
        state
            .mihomo
            .scheduler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    if scheduler.is_none() {
        let _ = state.start_mihomo().await;
        scheduler = {
            state
                .mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };
    }

    if let Some(sched) = scheduler {
        return Ok(sched.evaluate_now().await);
    }

    // Offline deterministic evaluation when Mihomo sidecar is not actively running
    let pool = state.unified_pool();
    let persisted = state.persisted_clone();
    let delays = state
        .mihomo
        .node_delays
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone();
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut statuses = HashMap::new();
    for ch in persisted.strategy_channels.iter().filter(|c| c.enabled) {
        let decision = evaluate_channel_target(ch, &pool, &delays, None);
        let status = match decision {
            ChannelDecision::Selected(node) => ChannelRuntimeStatus {
                channel_id: ch.id.clone(),
                delay_ms: delays.get(&node).copied(),
                selected_node: Some(node),
                blocked_reason: None,
                last_evaluated_unix: now_unix,
            },
            ChannelDecision::BlockedMissingFixedNode { expected } => ChannelRuntimeStatus {
                channel_id: ch.id.clone(),
                selected_node: Some("REJECT".to_string()),
                delay_ms: None,
                blocked_reason: Some(format!("Fixed node missing: {expected}")),
                last_evaluated_unix: now_unix,
            },
            ChannelDecision::NoHealthyNodes => ChannelRuntimeStatus {
                channel_id: ch.id.clone(),
                selected_node: None,
                delay_ms: None,
                blocked_reason: Some("No healthy nodes available".to_string()),
                last_evaluated_unix: now_unix,
            },
        };
        statuses.insert(ch.id.clone(), status);
    }

    Ok(statuses)
}

#[tauri::command]
pub fn get_mihomo_status(state: State<'_, Arc<AppState>>) -> Result<MihomoRuntimeStatus, String> {
    Ok(state.mihomo_status())
}

#[tauri::command]
pub async fn start_mihomo(
    state: State<'_, Arc<AppState>>,
) -> Result<MihomoRuntimeStatus, String> {
    state.start_mihomo().await
}

#[tauri::command]
pub fn stop_mihomo(state: State<'_, Arc<AppState>>) -> Result<MihomoRuntimeStatus, String> {
    Ok(state.stop_mihomo())
}

#[tauri::command]
pub async fn restart_mihomo(
    state: State<'_, Arc<AppState>>,
) -> Result<MihomoRuntimeStatus, String> {
    state.restart_mihomo().await
}

#[tauri::command]
pub async fn test_all_nodes_delay(
    state: State<'_, Arc<AppState>>,
) -> Result<HashMap<String, u32>, String> {
    let mut scheduler = {
        state
            .mihomo
            .scheduler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    if scheduler.is_none() {
        state.start_mihomo().await?;
        scheduler = {
            state
                .mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };
    }

    let Some(sched) = scheduler else {
        return Err("Mihomo 内核未运行，无法执行测速".to_string());
    };

    let delays = sched.probe_all_nodes().await;
    let _ = sched.evaluate_with_delays(&delays).await;
    Ok(delays)
}

#[tauri::command]
pub async fn test_single_node_delay(
    state: State<'_, Arc<AppState>>,
    namespaced_name: String,
) -> Result<Option<u32>, String> {
    let mut scheduler = {
        state
            .mihomo
            .scheduler
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    if scheduler.is_none() {
        state.start_mihomo().await?;
        scheduler = {
            state
                .mihomo
                .scheduler
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
        };
    }

    let Some(sched) = scheduler else {
        return Err("Mihomo 内核未运行，无法执行测速".to_string());
    };

    Ok(sched.probe_single_node(&namespaced_name).await)
}
