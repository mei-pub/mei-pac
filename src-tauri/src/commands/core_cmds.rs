use crate::core_mihomo::{
    evaluate_channel_target, fetch_subscription_url, generate_mihomo_config_with_options,
    ChannelDecision, ChannelRuntimeStatus, MihomoConnectionsSnapshot, SubscriptionRecord,
};
use crate::model::{ChannelKind, StrategyChannel};
use crate::state::{
    mihomo_extra_options, unique_id, AppState, AppStateSnapshot, ChannelExitIpInfo,
    MihomoRuntimeStatus, SubscriptionSummaryWithRaw, TrafficSample, UnifiedNodeInfo,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;
use tokio::sync::Semaphore;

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
    refreshed.update_interval_mins = existing.update_interval_mins;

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
pub async fn update_subscription_meta(
    state: State<'_, Arc<AppState>>,
    sub_id: String,
    name: String,
    url: Option<String>,
    enabled: bool,
    update_interval_mins: Option<u64>,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("Subscription name cannot be empty".to_string());
    }
    let normalized_url = url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());

    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        let Some(slot) = subs.iter_mut().find(|s| s.id == sub_id) else {
            return Err(format!("Subscription not found: {sub_id}"));
        };
        slot.name = trimmed_name;
        if normalized_url.is_some() || slot.url.is_some() {
            slot.url = normalized_url;
        }
        slot.enabled = enabled;
        slot.update_interval_mins = update_interval_mins.filter(|&m| m > 0);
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
pub async fn refresh_all_subscriptions(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<SubscriptionSummaryWithRaw>, String> {
    let remote_targets: Vec<SubscriptionRecord> = {
        let subs = state
            .mihomo
            .subscriptions
            .read()
            .unwrap_or_else(|p| p.into_inner());
        subs.iter()
            .filter(|s| s.enabled && s.url.as_deref().map(|u| !u.trim().is_empty()).unwrap_or(false))
            .cloned()
            .collect()
    };

    if remote_targets.is_empty() {
        return Ok(summaries_from_state(&state));
    }

    let mut refreshed_map: HashMap<String, SubscriptionRecord> = HashMap::new();
    let mut errors: Vec<String> = Vec::new();

    for existing in remote_targets {
        let Some(url) = existing.url.clone() else {
            continue;
        };
        match fetch_subscription_url(&existing.id, &existing.name, &url).await {
            Ok(mut updated) => {
                updated.enabled = existing.enabled;
                updated.manual_quota_gb = existing.manual_quota_gb;
                updated.update_interval_mins = existing.update_interval_mins;
                refreshed_map.insert(existing.id.clone(), updated);
            }
            Err(err) => {
                errors.push(format!("{}: {}", existing.name, err));
            }
        }
    }

    if refreshed_map.is_empty() && !errors.is_empty() {
        return Err(format!("全部订阅刷新失败: {}", errors.join("; ")));
    }

    let snapshot_subs = {
        let mut subs = state
            .mihomo
            .subscriptions
            .write()
            .unwrap_or_else(|p| p.into_inner());
        for slot in subs.iter_mut() {
            if let Some(updated) = refreshed_map.remove(&slot.id) {
                *slot = updated;
            }
        }
        subs.clone()
    };

    state.persist_subscriptions(&snapshot_subs)?;
    let _ = state.reload_mihomo_if_running().await;

    if !errors.is_empty() {
        state.logs.warn(
            "mihomo",
            format!("部分订阅刷新失败: {}", errors.join("; ")),
        );
    }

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
                server: node.server,
                port: node.port,
                udp: node.udp,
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

    let extra_opts = mihomo_extra_options(&persisted);
    generate_mihomo_config_with_options(
        &pool,
        &channels,
        &groups,
        persisted.settings.main_proxy_port,
        persisted.settings.main_proxy_listen_policy.clone(),
        controller_port,
        &state.mihomo.controller_secret,
        &extra_opts,
    )
    .map_err(|e| e.to_string())?;

    {
        let mut st = state.persisted.write().unwrap_or_else(|p| p.into_inner());
        st.strategy_channels = channels;
        state.storage.save(&st).map_err(|e| e.to_string())?;
    }

    state.logs.info("mihomo", "策略通道配置已更新并触发同步");
    state.reconcile_pac_and_sysproxy();
    state.reload_mihomo_if_running().await?;

    Ok(state.snapshot())
}

#[tauri::command]
pub async fn clone_main_channels_to_browser(
    state: State<'_, Arc<AppState>>,
) -> Result<AppStateSnapshot, String> {
    state.clone_main_channels_to_browser().await
}

#[tauri::command]
pub fn get_tun_elevation_status(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::core_mihomo::TunElevationStatus, String> {
    Ok(state.tun_elevation_status())
}

#[tauri::command]
pub fn install_tun_persistent_auth(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::core_mihomo::TunElevationStatus, String> {
    state.install_tun_persistent_auth()
}

#[tauri::command]
pub fn revoke_tun_persistent_auth(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::core_mihomo::TunElevationStatus, String> {
    state.revoke_tun_persistent_auth()
}

#[tauri::command]
pub fn get_transparent_proxy_status(
    state: State<'_, Arc<AppState>>,
) -> Result<crate::core_mihomo::TransparentProxyStatus, String> {
    Ok(state.transparent_proxy_status())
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
        let statuses = sched.evaluate_now().await;
        state.logs.info(
            "mihomo",
            format!("已完成策略通道评估（共 {} 个通道）", statuses.len()),
        );
        return Ok(statuses);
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

    let delay_url = state.persisted_clone().settings.delay_test_url;
    sched.set_delay_test_url(delay_url).await;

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

    let delay_url = state.persisted_clone().settings.delay_test_url;
    sched.set_delay_test_url(delay_url).await;

    Ok(sched.probe_single_node(&namespaced_name).await)
}

#[derive(Debug, Deserialize)]
struct IpApiResp {
    status: Option<String>,
    country: Option<String>,
    city: Option<String>,
    isp: Option<String>,
    query: Option<String>,
}

#[derive(Debug, Deserialize)]
struct IpifyResp {
    ip: String,
}

struct ExitIpTarget {
    target_id: String,
    label: String,
    node_name: Option<String>,
    port: Option<u16>,
}

async fn probe_single_exit_ip(target: ExitIpTarget) -> ChannelExitIpInfo {
    let started = Instant::now();
    let checked_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(5));
    builder = if let Some(port) = target.port {
        match reqwest::Proxy::all(format!("http://127.0.0.1:{port}")) {
            Ok(proxy) => builder.proxy(proxy),
            Err(e) => {
                return ChannelExitIpInfo {
                    target_id: target.target_id,
                    label: target.label,
                    node_name: target.node_name,
                    port: target.port,
                    ip: None,
                    country: None,
                    city: None,
                    isp: None,
                    latency_ms: None,
                    error: Some(format!("代理配置错误: {e}")),
                    checked_at_ms,
                };
            }
        }
    } else {
        builder.no_proxy()
    };

    let client = match builder.build() {
        Ok(c) => c,
        Err(e) => {
            return ChannelExitIpInfo {
                target_id: target.target_id,
                label: target.label,
                node_name: target.node_name,
                port: target.port,
                ip: None,
                country: None,
                city: None,
                isp: None,
                latency_ms: None,
                error: Some(format!("构建探测客户端失败: {e}")),
                checked_at_ms,
            };
        }
    };

    // Primary: ip-api.com (rich country / city / ISP metadata)
    let primary_err = match client
        .get("http://ip-api.com/json/?fields=status,country,city,isp,query&lang=zh-CN")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => match resp.json::<IpApiResp>().await {
            Ok(data) if data.status.as_deref() == Some("success") && data.query.is_some() => {
                let latency_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                return ChannelExitIpInfo {
                    target_id: target.target_id,
                    label: target.label,
                    node_name: target.node_name,
                    port: target.port,
                    ip: data.query,
                    country: data.country.filter(|s| !s.trim().is_empty()),
                    city: data.city.filter(|s| !s.trim().is_empty()),
                    isp: data.isp.filter(|s| !s.trim().is_empty()),
                    latency_ms: Some(latency_ms),
                    error: None,
                    checked_at_ms,
                };
            }
            Ok(_) => "ip-api 返回非成功状态".to_string(),
            Err(e) => format!("解析 ip-api 响应失败: {e}"),
        },
        Ok(resp) => format!("ip-api HTTP {}", resp.status().as_u16()),
        Err(e) => format!("连接失败: {e}"),
    };

    // Fallback: api.ipify.org
    let fb_start = Instant::now();
    match client
        .get("https://api.ipify.org?format=json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => match resp.json::<IpifyResp>().await {
            Ok(data) => {
                let latency_ms = fb_start.elapsed().as_millis().min(u32::MAX as u128) as u32;
                ChannelExitIpInfo {
                    target_id: target.target_id,
                    label: target.label,
                    node_name: target.node_name,
                    port: target.port,
                    ip: Some(data.ip),
                    country: None,
                    city: None,
                    isp: None,
                    latency_ms: Some(latency_ms),
                    error: None,
                    checked_at_ms,
                }
            }
            Err(e) => ChannelExitIpInfo {
                target_id: target.target_id,
                label: target.label,
                node_name: target.node_name,
                port: target.port,
                ip: None,
                country: None,
                city: None,
                isp: None,
                latency_ms: None,
                error: Some(format!("{primary_err}; 备用接口解析失败: {e}")),
                checked_at_ms,
            },
        },
        Ok(resp) => ChannelExitIpInfo {
            target_id: target.target_id,
            label: target.label,
            node_name: target.node_name,
            port: target.port,
            ip: None,
            country: None,
            city: None,
            isp: None,
            latency_ms: None,
            error: Some(format!(
                "{primary_err}; 备用接口 HTTP {}",
                resp.status().as_u16()
            )),
            checked_at_ms,
        },
        Err(e) => ChannelExitIpInfo {
            target_id: target.target_id,
            label: target.label,
            node_name: target.node_name,
            port: target.port,
            ip: None,
            country: None,
            city: None,
            isp: None,
            latency_ms: None,
            error: Some(format!("{primary_err}; 备用接口失败: {e}")),
            checked_at_ms,
        },
    }
}

#[tauri::command]
pub async fn check_exit_ips(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<ChannelExitIpInfo>, String> {
    let persisted = state.persisted_clone();
    let mihomo_running = state
        .mihomo
        .controller
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .is_some();
    let statuses = state.channel_statuses().await;

    let mut targets: Vec<ExitIpTarget> = Vec::new();
    targets.push(ExitIpTarget {
        target_id: "direct".to_string(),
        label: "本机直连".to_string(),
        node_name: None,
        port: None,
    });

    if mihomo_running {
        let main_node = persisted
            .strategy_channels
            .iter()
            .filter(|c| c.enabled && matches!(c.channel_kind, ChannelKind::MainPort))
            .find_map(|c| {
                statuses
                    .get(&c.id)
                    .and_then(|st| st.selected_node.clone())
                    .filter(|n| n != "REJECT")
            });
        targets.push(ExitIpTarget {
            target_id: "main_port".to_string(),
            label: "主策略端口".to_string(),
            node_name: main_node,
            port: Some(persisted.settings.main_proxy_port),
        });

        for ch in persisted.strategy_channels.iter().filter(|c| c.enabled) {
            if let ChannelKind::StandalonePort { port, .. } = &ch.channel_kind {
                let node_name = statuses
                    .get(&ch.id)
                    .and_then(|st| st.selected_node.clone());
                targets.push(ExitIpTarget {
                    target_id: ch.id.clone(),
                    label: ch.name.clone(),
                    node_name,
                    port: Some(*port),
                });
            }
        }
    }

    let sem = Arc::new(Semaphore::new(6));
    let mut handles = Vec::with_capacity(targets.len());
    for (idx, target) in targets.into_iter().enumerate() {
        let permit_sem = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = permit_sem.acquire().await;
            (idx, probe_single_exit_ip(target).await)
        }));
    }

    let mut indexed_results: Vec<(usize, ChannelExitIpInfo)> = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            indexed_results.push(item);
        }
    }
    indexed_results.sort_by_key(|(idx, _)| *idx);
    let results: Vec<ChannelExitIpInfo> = indexed_results.into_iter().map(|(_, r)| r).collect();

    state.logs.info(
        "mihomo",
        format!("已完成 {} 个出口 IP 检测", results.len()),
    );

    Ok(results)
}

#[tauri::command]
pub async fn get_mihomo_connections(
    state: State<'_, Arc<AppState>>,
) -> Result<MihomoConnectionsSnapshot, String> {
    let controller = {
        state
            .mihomo
            .controller
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    let Some(ctrl) = controller else {
        return Ok(MihomoConnectionsSnapshot::default());
    };

    ctrl.get_connections().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_mihomo_connection(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let controller = {
        state
            .mihomo
            .controller
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    let Some(ctrl) = controller else {
        return Err("Mihomo 内核未运行".to_string());
    };

    ctrl.close_connection(&id)
        .await
        .map_err(|e| e.to_string())?;
    state.logs.info("mihomo", format!("已手动断开连接 {id}"));
    Ok(())
}

#[tauri::command]
pub async fn close_all_mihomo_connections(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let controller = {
        state
            .mihomo
            .controller
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    };

    let Some(ctrl) = controller else {
        return Err("Mihomo 内核未运行".to_string());
    };

    ctrl.close_all_connections()
        .await
        .map_err(|e| e.to_string())?;
    state.logs.info("mihomo", "已手动断开全部活跃连接");
    Ok(())
}

#[tauri::command]
pub fn get_traffic_history(state: State<'_, Arc<AppState>>) -> Result<Vec<TrafficSample>, String> {
    Ok(state.traffic_history())
}

#[tauri::command]
pub fn detect_tun_dns_conflict() -> Result<crate::core_mihomo::TunDnsConflictInfo, String> {
    Ok(crate::core_mihomo::detect_tun_dns_conflict())
}
