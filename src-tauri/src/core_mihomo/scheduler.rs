use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock as StdRwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use tokio::sync::{watch, Mutex, RwLock, Semaphore};
use tokio::task::{JoinHandle, JoinSet};

use crate::core_mihomo::config_gen::channel_group_name;
use crate::core_mihomo::sidecar::MihomoController;
use crate::core_mihomo::subscription::{
    namespace_name, SubscriptionSummary, UnifiedNode, UnifiedNodePool,
};
use crate::model::{ChannelStrategy, NodeRef, StrategyChannel};

const REJECT_TARGET: &str = "REJECT";
const MAX_CONCURRENT_DELAY_PROBES: usize = 8;
pub const MIN_SCHEDULER_INTERVAL_SECS: u64 = 15;
pub const MAX_SCHEDULER_INTERVAL_SECS: u64 = 3600;
pub const DEFAULT_SCHEDULER_INTERVAL_SECS: u64 = 300;

pub fn compute_scheduler_interval_secs(channels: &[StrategyChannel]) -> u64 {
    channels
        .iter()
        .filter(|c| c.enabled)
        .filter_map(|c| match &c.strategy {
            ChannelStrategy::Fastest { interval_secs, .. } => Some(*interval_secs),
            ChannelStrategy::QuotaFirst { interval_secs, .. } => Some(*interval_secs),
            ChannelStrategy::Fixed { .. } => None,
        })
        .min()
        .unwrap_or(DEFAULT_SCHEDULER_INTERVAL_SECS)
        .clamp(MIN_SCHEDULER_INTERVAL_SECS, MAX_SCHEDULER_INTERVAL_SECS)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelDecision {
    Selected(String),
    BlockedMissingFixedNode { expected: String },
    NoHealthyNodes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelRuntimeStatus {
    pub channel_id: String,
    pub selected_node: Option<String>,
    pub delay_ms: Option<u32>,
    pub blocked_reason: Option<String>,
    pub last_evaluated_unix: u64,
}

#[derive(Debug, Clone)]
pub struct SchedulerConfig {
    pub tick_interval: Duration,
    pub delay_test_url: String,
    pub delay_timeout_ms: u64,
}

impl Default for SchedulerConfig {
    fn default() -> Self {
        Self {
            tick_interval: Duration::from_secs(60),
            delay_test_url: "https://www.gstatic.com/generate_204".to_string(),
            delay_timeout_ms: 5000,
        }
    }
}

fn current_unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn matches_keyword_filter(
    keyword: Option<&str>,
    original_name: &str,
    namespaced_name: &str,
) -> bool {
    let Some(kw) = keyword.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    if let Ok(re) = RegexBuilder::new(kw).case_insensitive(true).build() {
        re.is_match(original_name) || re.is_match(namespaced_name)
    } else {
        let kw_lower = kw.to_lowercase();
        original_name.to_lowercase().contains(&kw_lower)
            || namespaced_name.to_lowercase().contains(&kw_lower)
    }
}

fn is_node_excluded(channel: &StrategyChannel, node: &UnifiedNode) -> bool {
    if !matches!(
        channel.strategy,
        ChannelStrategy::Fastest { .. } | ChannelStrategy::QuotaFirst { .. }
    ) {
        return false;
    }
    channel.excluded_nodes.iter().any(|excluded| {
        let expected = expected_namespaced_name(excluded);
        node.namespaced_name == expected
            || (node.subscription_id == excluded.subscription_id
                && (node.original_name == excluded.node_name
                    || node.namespaced_name == excluded.node_name))
    })
}

fn filter_candidates<'a>(
    channel: &StrategyChannel,
    pool: &'a UnifiedNodePool,
) -> Vec<&'a UnifiedNode> {
    pool.nodes
        .iter()
        .filter(|node| {
            (channel.subscription_ids.is_empty()
                || channel.subscription_ids.contains(&node.subscription_id))
                && matches_keyword_filter(
                    channel.keyword_filter.as_deref(),
                    &node.original_name,
                    &node.namespaced_name,
                )
                && !is_node_excluded(channel, node)
        })
        .collect()
}

fn expected_namespaced_name(node_ref: &NodeRef) -> String {
    let prefix = format!("sub_{}::", node_ref.subscription_id);
    if node_ref.node_name.starts_with(&prefix) {
        node_ref.node_name.clone()
    } else {
        namespace_name(&node_ref.subscription_id, &node_ref.node_name)
    }
}

fn find_node_in_pool(pool: &UnifiedNodePool, node_ref: &NodeRef) -> Option<String> {
    let expected = expected_namespaced_name(node_ref);
    pool.nodes
        .iter()
        .find(|node| {
            node.namespaced_name == expected
                || (node.subscription_id == node_ref.subscription_id
                    && (node.original_name == node_ref.node_name
                        || node.namespaced_name == node_ref.node_name))
        })
        .map(|node| node.namespaced_name.clone())
}

fn healthy_delay(delays: &HashMap<String, u32>, namespaced_name: &str) -> Option<u32> {
    delays.get(namespaced_name).copied().filter(|&d| d > 0)
}

fn pick_fastest_candidate(
    candidates: &[&UnifiedNode],
    delays: &HashMap<String, u32>,
    current: Option<&str>,
    tolerance_ms: u32,
) -> ChannelDecision {
    let mut healthy: Vec<(&UnifiedNode, u32)> = candidates
        .iter()
        .filter_map(|node| {
            healthy_delay(delays, &node.namespaced_name).map(|delay| (*node, delay))
        })
        .collect();

    if healthy.is_empty() {
        return ChannelDecision::NoHealthyNodes;
    }

    healthy.sort_by(|(a, da), (b, db)| {
        da.cmp(db)
            .then_with(|| a.namespaced_name.cmp(&b.namespaced_name))
    });

    let (best_node, best_delay) = healthy[0];

    if let Some(curr_name) = current {
        if let Some((_, curr_delay)) = healthy
            .iter()
            .find(|(node, _)| node.namespaced_name == curr_name)
        {
            if *curr_delay <= best_delay.saturating_add(tolerance_ms) {
                return ChannelDecision::Selected(curr_name.to_string());
            }
        }
    }

    ChannelDecision::Selected(best_node.namespaced_name.clone())
}

fn summary_remaining_gb(sub: &SubscriptionSummary) -> Option<f64> {
    if let Some(gb) = sub.effective_remaining_gb {
        return Some(gb);
    }
    if let Some(info) = &sub.userinfo {
        if info.total > 0 {
            return Some(info.remaining_gb());
        }
    }
    sub.manual_quota_gb
}

fn evaluate_quota_first(
    channel: &StrategyChannel,
    pool: &UnifiedNodePool,
    delays: &HashMap<String, u32>,
    min_remaining_gb: f64,
    now_unix: u64,
) -> ChannelDecision {
    let candidates = filter_candidates(channel, pool);
    let mut healthy_by_sub: HashMap<&str, Vec<(&UnifiedNode, u32)>> = HashMap::new();

    for node in candidates {
        if let Some(delay) = healthy_delay(delays, &node.namespaced_name) {
            healthy_by_sub
                .entry(node.subscription_id.as_str())
                .or_default()
                .push((node, delay));
        }
    }

    if healthy_by_sub.is_empty() {
        return ChannelDecision::NoHealthyNodes;
    }

    for list in healthy_by_sub.values_mut() {
        list.sort_by(|(a, da), (b, db)| {
            da.cmp(db)
                .then_with(|| a.namespaced_name.cmp(&b.namespaced_name))
        });
    }

    let summary_map: HashMap<&str, &SubscriptionSummary> = pool
        .subscriptions
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();

    // Tier 1: non-expired subscriptions with known remaining quota >= min_remaining_gb
    let mut known_qualifying: Vec<(f64, u32, &str, &str)> = Vec::new();
    // Tier 2: non-expired subscriptions with unknown quota (fallback only when Tier 1 is empty)
    let mut unknown_quota: Vec<(u32, &str)> = Vec::new();

    for (sub_id, nodes) in &healthy_by_sub {
        let Some((best_node, best_delay)) = nodes.first().copied() else {
            continue;
        };

        if let Some(summary) = summary_map.get(sub_id) {
            if !summary.enabled {
                continue;
            }
            if summary
                .userinfo
                .as_ref()
                .map(|u| u.is_expired(now_unix))
                .unwrap_or(false)
            {
                continue;
            }

            match summary_remaining_gb(summary) {
                Some(remaining_gb) if remaining_gb.is_finite() => {
                    if remaining_gb >= min_remaining_gb {
                        known_qualifying.push((
                            remaining_gb,
                            best_delay,
                            *sub_id,
                            best_node.namespaced_name.as_str(),
                        ));
                    }
                }
                _ => {
                    unknown_quota.push((best_delay, best_node.namespaced_name.as_str()));
                }
            }
        } else {
            unknown_quota.push((best_delay, best_node.namespaced_name.as_str()));
        }
    }

    if !known_qualifying.is_empty() {
        known_qualifying.sort_by(|a, b| {
            b.0.total_cmp(&a.0)
                .then_with(|| a.1.cmp(&b.1))
                .then_with(|| a.2.cmp(b.2))
        });
        return ChannelDecision::Selected(known_qualifying[0].3.to_string());
    }

    if !unknown_quota.is_empty() {
        unknown_quota.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
        return ChannelDecision::Selected(unknown_quota[0].1.to_string());
    }

    ChannelDecision::NoHealthyNodes
}

pub fn evaluate_channel_target_at(
    channel: &StrategyChannel,
    pool: &UnifiedNodePool,
    delays: &HashMap<String, u32>,
    current: Option<&str>,
    now_unix: u64,
) -> ChannelDecision {
    match &channel.strategy {
        ChannelStrategy::Fixed {
            node_ref,
            block_on_missing,
            fallback_node,
        } => {
            if let Some(found) = find_node_in_pool(pool, node_ref) {
                return ChannelDecision::Selected(found);
            }

            if let Some(fb) = fallback_node {
                if let Some(found_fb) = find_node_in_pool(pool, fb) {
                    return ChannelDecision::Selected(found_fb);
                }
            }

            if *block_on_missing {
                ChannelDecision::BlockedMissingFixedNode {
                    expected: expected_namespaced_name(node_ref),
                }
            } else {
                let candidates = filter_candidates(channel, pool);
                pick_fastest_candidate(&candidates, delays, current, 0)
            }
        }
        ChannelStrategy::Fastest { tolerance_ms, .. } => {
            let candidates = filter_candidates(channel, pool);
            pick_fastest_candidate(&candidates, delays, current, *tolerance_ms)
        }
        ChannelStrategy::QuotaFirst {
            min_remaining_gb, ..
        } => evaluate_quota_first(channel, pool, delays, *min_remaining_gb, now_unix),
    }
}

pub fn evaluate_channel_target(
    channel: &StrategyChannel,
    pool: &UnifiedNodePool,
    delays: &HashMap<String, u32>,
    current: Option<&str>,
) -> ChannelDecision {
    evaluate_channel_target_at(channel, pool, delays, current, current_unix_timestamp())
}

struct SchedulerState {
    controller: Arc<MihomoController>,
    pool: RwLock<UnifiedNodePool>,
    channels: RwLock<Vec<StrategyChannel>>,
    statuses: RwLock<HashMap<String, ChannelRuntimeStatus>>,
    shared_delays: Arc<StdRwLock<HashMap<String, u32>>>,
    delay_test_url: RwLock<String>,
    delay_timeout_ms: u64,
}

impl SchedulerState {
    async fn probe_node_set(&self, nodes_to_probe: HashSet<String>) -> HashMap<String, u32> {
        let probed_names: Vec<String> = nodes_to_probe.iter().cloned().collect();
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_DELAY_PROBES));
        let delay_url = self.delay_test_url.read().await.clone();
        let mut join_set = JoinSet::new();

        for node_name in nodes_to_probe {
            let controller = Arc::clone(&self.controller);
            let url = delay_url.clone();
            let timeout_ms = self.delay_timeout_ms;
            let sem = Arc::clone(&semaphore);

            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let delay = controller
                    .test_node_delay(&node_name, &url, timeout_ms)
                    .await
                    .ok()?;
                Some((node_name, delay))
            });
        }

        let mut delays = HashMap::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some((name, delay))) = res {
                if delay > 0 {
                    delays.insert(name, delay);
                }
            }
        }

        {
            let mut guard = self
                .shared_delays
                .write()
                .unwrap_or_else(|p| p.into_inner());
            for name in &probed_names {
                if let Some(&delay) = delays.get(name) {
                    guard.insert(name.clone(), delay);
                } else {
                    guard.remove(name);
                }
            }
        }

        delays
    }

    async fn probe_delays(
        &self,
        pool: &UnifiedNodePool,
        channels: &[StrategyChannel],
    ) -> HashMap<String, u32> {
        let mut nodes_to_probe: HashSet<String> = HashSet::new();

        for ch in channels.iter().filter(|c| c.enabled) {
            match &ch.strategy {
                ChannelStrategy::Fixed {
                    node_ref,
                    block_on_missing,
                    fallback_node,
                } => {
                    if let Some(found) = find_node_in_pool(pool, node_ref) {
                        nodes_to_probe.insert(found);
                    } else if let Some(fb) =
                        fallback_node.as_ref().and_then(|f| find_node_in_pool(pool, f))
                    {
                        nodes_to_probe.insert(fb);
                    } else if !*block_on_missing {
                        for cand in filter_candidates(ch, pool) {
                            nodes_to_probe.insert(cand.namespaced_name.clone());
                        }
                    }
                }
                ChannelStrategy::Fastest { .. } | ChannelStrategy::QuotaFirst { .. } => {
                    for cand in filter_candidates(ch, pool) {
                        nodes_to_probe.insert(cand.namespaced_name.clone());
                    }
                }
            }
        }

        self.probe_node_set(nodes_to_probe).await
    }

    async fn probe_all_nodes(&self) -> HashMap<String, u32> {
        let pool = self.pool.read().await.clone();
        let all_nodes: HashSet<String> = pool
            .nodes
            .iter()
            .map(|n| n.namespaced_name.clone())
            .collect();
        self.probe_node_set(all_nodes).await
    }

    async fn probe_single_node(&self, namespaced_name: &str) -> Option<u32> {
        let delay_url = self.delay_test_url.read().await.clone();
        let result = self
            .controller
            .test_node_delay(namespaced_name, &delay_url, self.delay_timeout_ms)
            .await
            .ok()
            .filter(|&d| d > 0);

        {
            let mut guard = self
                .shared_delays
                .write()
                .unwrap_or_else(|p| p.into_inner());
            if let Some(delay) = result {
                guard.insert(namespaced_name.to_string(), delay);
            } else {
                guard.remove(namespaced_name);
            }
        }

        result
    }

    async fn evaluate_with_delays(
        &self,
        delays: &HashMap<String, u32>,
    ) -> HashMap<String, ChannelRuntimeStatus> {
        let pool = self.pool.read().await.clone();
        let channels = self.channels.read().await.clone();
        let prev_statuses = self.statuses.read().await.clone();
        let now_unix = current_unix_timestamp();

        let mut next_statuses: HashMap<String, ChannelRuntimeStatus> = HashMap::new();

        for ch in channels.iter().filter(|c| c.enabled) {
            let prev_selected = prev_statuses
                .get(&ch.id)
                .and_then(|st| st.selected_node.as_deref())
                .filter(|&name| name != REJECT_TARGET);

            let decision = evaluate_channel_target_at(ch, &pool, delays, prev_selected, now_unix);
            let group_name = channel_group_name(&ch.id);

            let status = match decision {
                ChannelDecision::Selected(target) => {
                    let select_res = self.controller.select_node(&group_name, &target).await;
                    let delay_ms = healthy_delay(delays, &target);
                    match select_res {
                        Ok(()) => ChannelRuntimeStatus {
                            channel_id: ch.id.clone(),
                            selected_node: Some(target),
                            delay_ms,
                            blocked_reason: None,
                            last_evaluated_unix: now_unix,
                        },
                        Err(err) => ChannelRuntimeStatus {
                            channel_id: ch.id.clone(),
                            selected_node: prev_selected.map(str::to_string),
                            delay_ms: None,
                            blocked_reason: Some(format!("Failed to select node `{target}`: {err}")),
                            last_evaluated_unix: now_unix,
                        },
                    }
                }
                ChannelDecision::BlockedMissingFixedNode { expected } => {
                    let _ = self.controller.select_node(&group_name, REJECT_TARGET).await;
                    ChannelRuntimeStatus {
                        channel_id: ch.id.clone(),
                        selected_node: Some(REJECT_TARGET.to_string()),
                        delay_ms: None,
                        blocked_reason: Some(format!("Fixed node missing: {expected}")),
                        last_evaluated_unix: now_unix,
                    }
                }
                ChannelDecision::NoHealthyNodes => ChannelRuntimeStatus {
                    channel_id: ch.id.clone(),
                    selected_node: prev_selected.map(str::to_string),
                    delay_ms: None,
                    blocked_reason: Some("No healthy nodes available".to_string()),
                    last_evaluated_unix: now_unix,
                },
            };

            next_statuses.insert(ch.id.clone(), status);
        }

        let mut guard = self.statuses.write().await;
        *guard = next_statuses.clone();
        next_statuses
    }

    async fn evaluate_now(&self) -> HashMap<String, ChannelRuntimeStatus> {
        let pool = self.pool.read().await.clone();
        let channels = self.channels.read().await.clone();
        let delays = self.probe_delays(&pool, &channels).await;
        self.evaluate_with_delays(&delays).await
    }
}

pub struct StrategyScheduler {
    state: Arc<SchedulerState>,
    shutdown_tx: watch::Sender<bool>,
    interval_tx: watch::Sender<Duration>,
    task_handle: Mutex<Option<JoinHandle<()>>>,
}

impl StrategyScheduler {
    pub fn start(
        controller: Arc<MihomoController>,
        pool: UnifiedNodePool,
        channels: Vec<StrategyChannel>,
        config: SchedulerConfig,
    ) -> Self {
        Self::start_with_shared_delays(
            controller,
            pool,
            channels,
            config,
            Arc::new(StdRwLock::new(HashMap::new())),
        )
    }

    pub fn start_with_shared_delays(
        controller: Arc<MihomoController>,
        pool: UnifiedNodePool,
        channels: Vec<StrategyChannel>,
        config: SchedulerConfig,
        shared_delays: Arc<StdRwLock<HashMap<String, u32>>>,
    ) -> Self {
        let state = Arc::new(SchedulerState {
            controller,
            pool: RwLock::new(pool),
            channels: RwLock::new(channels),
            statuses: RwLock::new(HashMap::new()),
            shared_delays,
            delay_test_url: RwLock::new(config.delay_test_url),
            delay_timeout_ms: config.delay_timeout_ms,
        });

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let initial_interval = config.tick_interval.max(Duration::from_secs(1));
        let (interval_tx, mut interval_rx) = watch::channel(initial_interval);
        let bg_state = Arc::clone(&state);

        let handle = tokio::spawn(async move {
            loop {
                let wait_dur = *interval_rx.borrow();
                tokio::select! {
                    _ = tokio::time::sleep(wait_dur) => {
                        let _ = bg_state.evaluate_now().await;
                    }
                    changed = interval_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        });

        Self {
            state,
            shutdown_tx,
            interval_tx,
            task_handle: Mutex::new(Some(handle)),
        }
    }

    pub async fn update_inputs(&self, pool: UnifiedNodePool, channels: Vec<StrategyChannel>) {
        let next_interval = Duration::from_secs(compute_scheduler_interval_secs(&channels));
        *self.state.pool.write().await = pool;
        *self.state.channels.write().await = channels;
        if *self.interval_tx.borrow() != next_interval {
            let _ = self.interval_tx.send(next_interval);
        }
    }

    pub async fn set_delay_test_url(&self, url: String) {
        let trimmed = url.trim();
        let effective = if trimmed.is_empty() {
            "https://www.gstatic.com/generate_204".to_string()
        } else {
            trimmed.to_string()
        };
        *self.state.delay_test_url.write().await = effective;
    }

    pub fn interval_secs(&self) -> u64 {
        self.interval_tx.borrow().as_secs()
    }

    pub fn node_delays(&self) -> HashMap<String, u32> {
        self.state
            .shared_delays
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub async fn probe_all_nodes(&self) -> HashMap<String, u32> {
        self.state.probe_all_nodes().await
    }

    pub async fn probe_single_node(&self, namespaced_name: &str) -> Option<u32> {
        self.state.probe_single_node(namespaced_name).await
    }

    pub async fn evaluate_now(&self) -> HashMap<String, ChannelRuntimeStatus> {
        self.state.evaluate_now().await
    }

    pub async fn evaluate_cached_now(&self) -> HashMap<String, ChannelRuntimeStatus> {
        let cached = self.node_delays();
        self.state.evaluate_with_delays(&cached).await
    }

    pub async fn evaluate_with_delays(
        &self,
        delays: &HashMap<String, u32>,
    ) -> HashMap<String, ChannelRuntimeStatus> {
        self.state.evaluate_with_delays(delays).await
    }

    pub async fn statuses(&self) -> HashMap<String, ChannelRuntimeStatus> {
        self.state.statuses.read().await.clone()
    }

    pub async fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        let handle = self.task_handle.lock().await.take();
        if let Some(handle) = handle {
            let _ = handle.await;
        }
    }
}

impl Drop for StrategyScheduler {
    fn drop(&mut self) {
        let _ = self.shutdown_tx.send(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_mihomo::subscription::{
        build_unified_node_pool, SubscriptionRecord, SubscriptionUserinfo,
    };
    use crate::model::{ChannelKind, ChannelStrategy, NodeRef};
    use serde_json::json;
    use std::collections::BTreeMap;

    const GIB: u64 = 1024 * 1024 * 1024;

    fn make_proxy(name: &str) -> serde_json::Value {
        json!({
            "name": name,
            "type": "ss",
            "server": "1.1.1.1",
            "port": 443
        })
    }

    fn make_sub(
        id: &str,
        names: &[&str],
        userinfo: Option<SubscriptionUserinfo>,
        manual_quota_gb: Option<f64>,
    ) -> SubscriptionRecord {
        SubscriptionRecord {
            id: id.to_string(),
            name: format!("Sub {id}"),
            url: None,
            enabled: true,
            proxies: names.iter().map(|n| make_proxy(n)).collect(),
            proxy_providers: BTreeMap::new(),
            userinfo,
            manual_quota_gb,
            last_updated: None,
            update_interval_mins: None,
        }
    }

    #[test]
    fn test_fixed_strategy_blocks_by_default_when_node_missing() {
        let pool_with_target = build_unified_node_pool(&[
            make_sub("a", &["US 01", "HK 01"], None, None),
            make_sub("b", &["JP 01"], None, None),
        ]);
        let pool_missing_target = build_unified_node_pool(&[
            make_sub("a", &["HK 01"], None, None),
            make_sub("b", &["JP 01"], None, None),
        ]);
        let delays = HashMap::from([
            ("sub_a::US 01".to_string(), 80),
            ("sub_a::HK 01".to_string(), 30),
            ("sub_b::JP 01".to_string(), 45),
        ]);

        let channel_default = StrategyChannel {
            id: "ai_fixed".to_string(),
            name: "AI Fixed".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "US 01".to_string(),
                },
                block_on_missing: true,
                fallback_node: None,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![],
        };

        // Present -> selects locked node
        assert_eq!(
            evaluate_channel_target(&channel_default, &pool_with_target, &delays, None),
            ChannelDecision::Selected("sub_a::US 01".to_string())
        );

        // Missing & no fallback -> blocks with BlockedMissingFixedNode (never drifts to HK 01 or JP 01)
        assert_eq!(
            evaluate_channel_target(
                &channel_default,
                &pool_missing_target,
                &delays,
                Some("sub_a::US 01")
            ),
            ChannelDecision::BlockedMissingFixedNode {
                expected: "sub_a::US 01".to_string()
            }
        );

        // Explicit fallback_node configured and present -> uses fallback_node
        let channel_with_fallback = StrategyChannel {
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "US 01".to_string(),
                },
                block_on_missing: true,
                fallback_node: Some(NodeRef {
                    subscription_id: "b".to_string(),
                    node_name: "JP 01".to_string(),
                }),
            },
            ..channel_default.clone()
        };
        assert_eq!(
            evaluate_channel_target(&channel_with_fallback, &pool_missing_target, &delays, None),
            ChannelDecision::Selected("sub_b::JP 01".to_string())
        );

        // Explicit fallback_node configured but also missing -> blocks
        let channel_with_missing_fallback = StrategyChannel {
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "US 01".to_string(),
                },
                block_on_missing: true,
                fallback_node: Some(NodeRef {
                    subscription_id: "b".to_string(),
                    node_name: "SG 99".to_string(),
                }),
            },
            ..channel_default
        };
        assert_eq!(
            evaluate_channel_target(
                &channel_with_missing_fallback,
                &pool_missing_target,
                &delays,
                None
            ),
            ChannelDecision::BlockedMissingFixedNode {
                expected: "sub_a::US 01".to_string()
            }
        );
    }

    #[test]
    fn test_fastest_strategy_respects_debounce_tolerance() {
        let pool = build_unified_node_pool(&[
            make_sub("a", &["HK 01", "HK 02", "HK 03", "US 01"], None, None),
            make_sub("b", &["HK 99"], None, None),
        ]);

        let channel = StrategyChannel {
            id: "fast_hk".to_string(),
            name: "Fast HK".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fastest {
                tolerance_ms: 50,
                interval_secs: 300,
            },
            subscription_ids: vec!["a".to_string()],
            keyword_filter: Some("hk".to_string()),
            excluded_nodes: vec![],
        };

        // Current at 120ms, fastest candidate (HK 02) at 95ms, tolerance = 50ms -> 120 <= 95 + 50 -> keep HK 01
        // Note: US 01 (20ms) is excluded by keyword_filter, sub_b::HK 99 (10ms) is excluded by subscription_ids.
        let delays_within_tolerance = HashMap::from([
            ("sub_a::HK 01".to_string(), 120),
            ("sub_a::HK 02".to_string(), 95),
            ("sub_a::US 01".to_string(), 20),
            ("sub_b::HK 99".to_string(), 10),
        ]);
        assert_eq!(
            evaluate_channel_target(
                &channel,
                &pool,
                &delays_within_tolerance,
                Some("sub_a::HK 01")
            ),
            ChannelDecision::Selected("sub_a::HK 01".to_string())
        );

        // Another candidate (HK 03) at 60ms -> 120 > 60 + 50 -> switches to HK 03
        let delays_exceeds_tolerance = HashMap::from([
            ("sub_a::HK 01".to_string(), 120),
            ("sub_a::HK 02".to_string(), 95),
            ("sub_a::HK 03".to_string(), 60),
        ]);
        assert_eq!(
            evaluate_channel_target(
                &channel,
                &pool,
                &delays_exceeds_tolerance,
                Some("sub_a::HK 01")
            ),
            ChannelDecision::Selected("sub_a::HK 03".to_string())
        );

        // No healthy candidates -> NoHealthyNodes
        let empty_delays = HashMap::new();
        assert_eq!(
            evaluate_channel_target(&channel, &pool, &empty_delays, Some("sub_a::HK 01")),
            ChannelDecision::NoHealthyNodes
        );
    }

    #[test]
    fn test_quota_first_prefers_highest_remaining_quota_healthy_subscription() {
        // Sub A: 5GB remaining (below min_remaining_gb=10.0)
        let sub_a = make_sub(
            "a",
            &["A 01"],
            Some(SubscriptionUserinfo {
                upload: 0,
                download: 95 * GIB,
                total: 100 * GIB,
                expire: Some(4_000_000_000),
            }),
            None,
        );
        // Sub B: 80GB remaining (healthy, non-expired)
        let sub_b = make_sub(
            "b",
            &["B Slow", "B Fast"],
            Some(SubscriptionUserinfo {
                upload: 0,
                download: 20 * GIB,
                total: 100 * GIB,
                expire: Some(4_000_000_000),
            }),
            None,
        );
        // Sub C: 200GB remaining, but EXPIRED (year 2001)
        let sub_c = make_sub(
            "c",
            &["C 01"],
            Some(SubscriptionUserinfo {
                upload: 0,
                download: 0,
                total: 200 * GIB,
                expire: Some(1_000_000_000),
            }),
            None,
        );
        // Sub D: 150GB manual quota, no healthy nodes in delays
        let sub_d = make_sub("d", &["D Dead"], None, Some(150.0));

        let pool = build_unified_node_pool(&[sub_a.clone(), sub_b.clone(), sub_c, sub_d]);

        let channel = StrategyChannel {
            id: "quota_main".to_string(),
            name: "Quota Main".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::QuotaFirst {
                min_remaining_gb: 10.0,
                interval_secs: 300,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![],
        };

        let delays = HashMap::from([
            ("sub_a::A 01".to_string(), 25),
            ("sub_b::B Slow".to_string(), 110),
            ("sub_b::B Fast".to_string(), 55),
            ("sub_c::C 01".to_string(), 15),
        ]);

        // Should pick fastest healthy node from Sub B (80GB), skipping Sub A (5GB < 10GB),
        // Sub C (expired), and Sub D (unhealthy).
        assert_eq!(
            evaluate_channel_target(&channel, &pool, &delays, None),
            ChannelDecision::Selected("sub_b::B Fast".to_string())
        );

        // When Subscription-Userinfo is absent, manual_quota_gb is used.
        let sub_e_manual = make_sub("e", &["E 01", "E 02"], None, Some(120.0));
        let pool_with_manual = build_unified_node_pool(&[sub_a, sub_b, sub_e_manual]);
        let delays_manual = HashMap::from([
            ("sub_a::A 01".to_string(), 20),
            ("sub_b::B Fast".to_string(), 55),
            ("sub_e::E 01".to_string(), 90),
            ("sub_e::E 02".to_string(), 70),
        ]);
        assert_eq!(
            evaluate_channel_target(&channel, &pool_with_manual, &delays_manual, None),
            ChannelDecision::Selected("sub_e::E 02".to_string())
        );

        // Unknown-quota subscription is used as fallback only when no known-quota sub qualifies
        let sub_low = make_sub("low", &["Low 01"], None, Some(2.0));
        let sub_unknown = make_sub("unk", &["Unk 01"], None, None);
        let pool_fallback = build_unified_node_pool(&[sub_low, sub_unknown]);
        let delays_fallback = HashMap::from([
            ("sub_low::Low 01".to_string(), 20),
            ("sub_unk::Unk 01".to_string(), 85),
        ]);
        assert_eq!(
            evaluate_channel_target(&channel, &pool_fallback, &delays_fallback, None),
            ChannelDecision::Selected("sub_unk::Unk 01".to_string())
        );
    }

    #[tokio::test]
    async fn test_strategy_scheduler_evaluate_now_and_shutdown() {
        use axum::extract::{Path as AxumPath, State};
        use axum::http::StatusCode;
        use axum::routing::{get, put};
        use axum::{Json, Router};
        use serde_json::Value;
        use std::sync::Mutex as StdMutex;

        #[derive(Clone, Default)]
        struct MockMihomo {
            selected: Arc<StdMutex<Vec<(String, String)>>>,
            delays: Arc<HashMap<String, u32>>,
        }

        let mock = MockMihomo {
            selected: Arc::new(StdMutex::new(Vec::new())),
            delays: Arc::new(HashMap::from([
                ("sub_a::HK 01".to_string(), 140),
                ("sub_a::HK 02".to_string(), 55),
            ])),
        };

        let app = Router::new()
            .route(
                "/proxies/{group}",
                put(
                    |State(st): State<MockMihomo>,
                     AxumPath(group): AxumPath<String>,
                     Json(body): Json<Value>| async move {
                        if let Some(name) = body.get("name").and_then(|v| v.as_str()) {
                            st.selected.lock().unwrap().push((group, name.to_string()));
                            StatusCode::NO_CONTENT
                        } else {
                            StatusCode::BAD_REQUEST
                        }
                    },
                ),
            )
            .route(
                "/proxies/{node}/delay",
                get(
                    |State(st): State<MockMihomo>, AxumPath(node): AxumPath<String>| async move {
                        if let Some(&delay) = st.delays.get(&node) {
                            (StatusCode::OK, Json(json!({ "delay": delay })))
                        } else {
                            (
                                StatusCode::GATEWAY_TIMEOUT,
                                Json(json!({ "message": "timeout" })),
                            )
                        }
                    },
                ),
            )
            .with_state(mock.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock mihomo");
        let port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let controller = Arc::new(
            MihomoController::from_existing(port, "test-secret".to_string())
                .expect("create controller"),
        );

        let pool = build_unified_node_pool(&[make_sub("a", &["HK 01", "HK 02"], None, None)]);
        let channels = vec![
            StrategyChannel {
                id: "fast".to_string(),
                name: "Fast".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 50,
                    interval_secs: 60,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "ai_fixed".to_string(),
                name: "AI Fixed".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fixed {
                    node_ref: NodeRef {
                        subscription_id: "a".to_string(),
                        node_name: "US Missing".to_string(),
                    },
                    block_on_missing: true,
                    fallback_node: None,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
        ];

        let scheduler = StrategyScheduler::start(
            controller,
            pool,
            channels,
            SchedulerConfig {
                tick_interval: Duration::from_secs(3600),
                ..Default::default()
            },
        );

        let statuses = scheduler.evaluate_now().await;
        assert_eq!(statuses.len(), 2);

        let fast_st = statuses.get("fast").expect("fast status");
        assert_eq!(fast_st.selected_node.as_deref(), Some("sub_a::HK 02"));
        assert_eq!(fast_st.delay_ms, Some(55));
        assert!(fast_st.blocked_reason.is_none());
        assert!(fast_st.last_evaluated_unix > 0);

        let fixed_st = statuses.get("ai_fixed").expect("ai_fixed status");
        assert_eq!(fixed_st.selected_node.as_deref(), Some("REJECT"));
        assert_eq!(fixed_st.delay_ms, None);
        assert!(fixed_st
            .blocked_reason
            .as_deref()
            .unwrap_or("")
            .contains("sub_a::US Missing"));

        let stored = scheduler.statuses().await;
        assert_eq!(stored, statuses);

        // Shared delays should have been populated by evaluate_now
        let measured = scheduler.node_delays();
        assert_eq!(measured.get("sub_a::HK 01").copied(), Some(140));
        assert_eq!(measured.get("sub_a::HK 02").copied(), Some(55));

        // probe_all_nodes & probe_single_node should also work and sync delays
        let all_delays = scheduler.probe_all_nodes().await;
        assert_eq!(all_delays.len(), 2);
        assert_eq!(
            scheduler.probe_single_node("sub_a::HK 02").await,
            Some(55)
        );
        assert_eq!(
            scheduler.probe_single_node("sub_a::MISSING").await,
            None
        );

        scheduler.shutdown().await;
        server_handle.abort();

        let calls = mock.selected.lock().unwrap().clone();
        assert!(calls.contains(&("ch_fast".to_string(), "sub_a::HK 02".to_string())));
        assert!(calls.contains(&("ch_ai_fixed".to_string(), "REJECT".to_string())));
    }

    #[test]
    fn test_compute_scheduler_interval_secs_clamps_and_takes_minimum() {
        let channels = vec![
            StrategyChannel {
                id: "c1".to_string(),
                name: "Fast".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::Fastest {
                    tolerance_ms: 50,
                    interval_secs: 180,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
            StrategyChannel {
                id: "c2".to_string(),
                name: "Quota".to_string(),
                enabled: true,
                channel_kind: ChannelKind::MainPort,
                strategy: ChannelStrategy::QuotaFirst {
                    min_remaining_gb: 10.0,
                    interval_secs: 60,
                },
                subscription_ids: vec![],
                keyword_filter: None,
                excluded_nodes: vec![],
            },
        ];
        assert_eq!(compute_scheduler_interval_secs(&channels), 60);

        let too_small = vec![StrategyChannel {
            strategy: ChannelStrategy::Fastest {
                tolerance_ms: 50,
                interval_secs: 3,
            },
            ..channels[0].clone()
        }];
        assert_eq!(
            compute_scheduler_interval_secs(&too_small),
            MIN_SCHEDULER_INTERVAL_SECS
        );

        assert_eq!(
            compute_scheduler_interval_secs(&[]),
            DEFAULT_SCHEDULER_INTERVAL_SECS
        );
    }

    #[test]
    fn test_fastest_excludes_specified_nodes() {
        let pool = build_unified_node_pool(&[make_sub(
            "a",
            &["HK 01 (3x)", "HK 02 (1x)", "HK 03 (1x)"],
            None,
            None,
        )]);
        let delays = HashMap::from([
            ("sub_a::HK 01 (3x)".to_string(), 25),
            ("sub_a::HK 02 (1x)".to_string(), 65),
            ("sub_a::HK 03 (1x)".to_string(), 90),
        ]);

        let channel = StrategyChannel {
            id: "fast_daily".to_string(),
            name: "Fast Daily".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fastest {
                tolerance_ms: 50,
                interval_secs: 300,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![NodeRef {
                subscription_id: "a".to_string(),
                node_name: "HK 01 (3x)".to_string(),
            }],
        };

        // Even if current was the now-excluded fastest node, must switch to HK 02 (1x)
        assert_eq!(
            evaluate_channel_target(&channel, &pool, &delays, Some("sub_a::HK 01 (3x)")),
            ChannelDecision::Selected("sub_a::HK 02 (1x)".to_string())
        );

        // If all healthy nodes are excluded, return NoHealthyNodes
        let all_excluded = StrategyChannel {
            excluded_nodes: vec![
                NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "HK 01 (3x)".to_string(),
                },
                NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "HK 02 (1x)".to_string(),
                },
                NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "HK 03 (1x)".to_string(),
                },
            ],
            ..channel
        };
        assert_eq!(
            evaluate_channel_target(&all_excluded, &pool, &delays, None),
            ChannelDecision::NoHealthyNodes
        );
    }

    #[test]
    fn test_quota_first_excludes_specified_nodes() {
        let sub_a = make_sub("a", &["A Fast 3x", "A Normal 1x"], None, Some(100.0));
        let sub_b = make_sub("b", &["B Normal 1x"], None, Some(60.0));
        let pool = build_unified_node_pool(&[sub_a, sub_b]);
        let delays = HashMap::from([
            ("sub_a::A Fast 3x".to_string(), 20),
            ("sub_a::A Normal 1x".to_string(), 80),
            ("sub_b::B Normal 1x".to_string(), 40),
        ]);

        // Exclude fastest node in sub_a -> picks sub_a's next fastest healthy node
        let channel = StrategyChannel {
            id: "quota_daily".to_string(),
            name: "Quota Daily".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::QuotaFirst {
                min_remaining_gb: 10.0,
                interval_secs: 300,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![NodeRef {
                subscription_id: "a".to_string(),
                node_name: "A Fast 3x".to_string(),
            }],
        };
        assert_eq!(
            evaluate_channel_target(&channel, &pool, &delays, None),
            ChannelDecision::Selected("sub_a::A Normal 1x".to_string())
        );

        // Exclude all nodes in sub_a -> falls back to next highest quota subscription sub_b
        let channel_skip_a = StrategyChannel {
            excluded_nodes: vec![
                NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "A Fast 3x".to_string(),
                },
                NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "A Normal 1x".to_string(),
                },
            ],
            ..channel
        };
        assert_eq!(
            evaluate_channel_target(&channel_skip_a, &pool, &delays, None),
            ChannelDecision::Selected("sub_b::B Normal 1x".to_string())
        );
    }

    #[test]
    fn test_fixed_ignores_excluded_nodes() {
        let pool = build_unified_node_pool(&[make_sub("a", &["US 01 (3x)"], None, None)]);
        let delays = HashMap::from([("sub_a::US 01 (3x)".to_string(), 120)]);
        let channel = StrategyChannel {
            id: "fixed_us".to_string(),
            name: "Fixed US".to_string(),
            enabled: true,
            channel_kind: ChannelKind::MainPort,
            strategy: ChannelStrategy::Fixed {
                node_ref: NodeRef {
                    subscription_id: "a".to_string(),
                    node_name: "US 01 (3x)".to_string(),
                },
                block_on_missing: true,
                fallback_node: None,
            },
            subscription_ids: vec![],
            keyword_filter: None,
            excluded_nodes: vec![NodeRef {
                subscription_id: "a".to_string(),
                node_name: "US 01 (3x)".to_string(),
            }],
        };
        assert_eq!(
            evaluate_channel_target(&channel, &pool, &delays, None),
            ChannelDecision::Selected("sub_a::US 01 (3x)".to_string())
        );
    }
}
