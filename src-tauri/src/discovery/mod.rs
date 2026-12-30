pub mod observer;
pub mod prober;
pub mod process;

pub use observer::{CapturedConn, ObserverHandle, ObserverServer, DEFAULT_OBSERVER_PORT};
pub use prober::{
    probe_candidates, probe_candidates_with_timeout, probe_single_target, suggest_wildcard_merges,
    ProbeSuggestion, WildcardSuggestion,
};
pub use process::{
    list_running_apps, lookup_process_by_local_port, scan_outbound_tcp_sockets,
    scan_outbound_tcp_sockets_with_ports, ProcessTreeSnapshot,
};

use crate::model::{DiscoveryMode, ProbeStatus};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{oneshot, watch, Semaphore};

#[derive(Debug)]
pub enum DiscoveryError {
    Io(std::io::Error),
    BindFailed(String),
    AlreadyStopped,
    InvalidState(String),
}

impl fmt::Display for DiscoveryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DiscoveryError::Io(e) => write!(f, "discovery I/O error: {}", e),
            DiscoveryError::BindFailed(msg) => write!(f, "discovery observer bind failed: {}", msg),
            DiscoveryError::AlreadyStopped => write!(f, "discovery session already stopped"),
            DiscoveryError::InvalidState(msg) => write!(f, "discovery invalid state: {}", msg),
        }
    }
}

impl std::error::Error for DiscoveryError {}

impl From<std::io::Error> for DiscoveryError {
    fn from(value: std::io::Error) -> Self {
        DiscoveryError::Io(value)
    }
}

impl Serialize for DiscoveryError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type DiscoveryResult<T> = Result<T, DiscoveryError>;
pub type RestoreCallback = Arc<dyn Fn() + Send + Sync>;
pub type ExtraConnPoller =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Vec<CapturedConn>> + Send>> + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveProbeEvent {
    pub id: String,
    pub timestamp_ms: u64,
    pub source: String,
    pub process_name: Option<String>,
    pub parent_process: Option<String>,
    pub pid: Option<u32>,
    pub host: String,
    pub resolved_ip: Option<String>,
    pub port: u16,
    pub protocol: String,
    pub phase: String, // "captured" | "probing" | "done"
    pub direct_status: ProbeStatus,
    pub direct_latency_ms: Option<u32>,
    pub proxy_status: ProbeStatus,
    pub proxy_latency_ms: Option<u32>,
    pub hit_count: u64,
    pub matched_target_app: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoverySourceCounts {
    pub observer: usize,
    pub mihomo: usize,
    pub socket: usize,
    #[serde(default)]
    pub rules: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveryTelemetrySnapshot {
    pub active: bool,
    pub mode: DiscoveryMode,
    pub target_app: Option<String>,
    pub observer_port: Option<u16>,
    pub remaining_secs: u64,
    pub timeout_secs: u64,
    pub source_counts: DiscoverySourceCounts,
    pub events: Vec<LiveProbeEvent>,
}

#[derive(Clone)]
pub struct DiscoverySessionConfig {
    pub mode: DiscoveryMode,
    pub timeout: Duration,
    pub preferred_port: u16,
    pub connect_timeout: Duration,
    pub target_app: Option<String>,
    pub proxy_addr: Option<SocketAddr>,
    pub extra_poller: Option<ExtraConnPoller>,
    pub seed_conns: Vec<CapturedConn>,
}

impl DiscoverySessionConfig {
    pub fn new(mode: DiscoveryMode, timeout: Duration) -> Self {
        Self {
            mode,
            timeout,
            preferred_port: DEFAULT_OBSERVER_PORT,
            connect_timeout: Duration::from_secs(3),
            target_app: None,
            proxy_addr: None,
            extra_poller: None,
            seed_conns: Vec::new(),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_target_app(target_app: Option<String>) -> Option<String> {
    target_app.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn conn_matches_target_app(conn: &CapturedConn, target_app: Option<&str>) -> bool {
    let Some(filter) = target_app.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let needle = filter.to_ascii_lowercase();
    let self_match = conn
        .process_name
        .as_deref()
        .map(|name| name.to_ascii_lowercase().contains(&needle))
        .unwrap_or(false);
    let parent_match = conn
        .parent_process
        .as_deref()
        .map(|name| name.to_ascii_lowercase().contains(&needle))
        .unwrap_or(false);
    self_match || parent_match
}

pub(crate) fn filter_captured_by_app(
    captured: Vec<CapturedConn>,
    target_app: Option<&str>,
) -> Vec<CapturedConn> {
    let Some(filter) = target_app.map(str::trim).filter(|s| !s.is_empty()) else {
        return captured;
    };
    captured
        .into_iter()
        .filter(|conn| conn_matches_target_app(conn, Some(filter)))
        .collect()
}

const MAX_LIVE_TELEMETRY_EVENTS: usize = 500;

#[derive(Default)]
struct LiveTelemetryStore {
    captured: BTreeMap<(String, u16), CapturedConn>,
    events: BTreeMap<(String, u16), LiveProbeEvent>,
    probed_keys: HashSet<(String, u16)>,
}

fn merge_conn_into_store(
    store: &mut LiveTelemetryStore,
    mut conn: CapturedConn,
    tree: &ProcessTreeSnapshot,
    port_map: &HashMap<u16, (u32, String)>,
    target_app: Option<&str>,
) -> Option<(String, u16, bool)> {
    let norm_host = conn
        .host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if norm_host.is_empty() {
        return None;
    }
    conn.host = norm_host.clone();

    // If Mihomo/Observer didn't populate process_name, resolve via cached local source_port -> (pid, name) map
    if conn.process_name.is_none() {
        if let Some(sp) = conn.src_port {
            if let Some((pid, name)) = port_map.get(&sp) {
                conn.pid = Some(*pid);
                conn.process_name = Some(name.clone());
            }
        }
    }

    // Enrich parent_process using process tree so child processes (e.g. Antigravity under Gemini) are linked!
    if let Some(pid) = conn.pid {
        if let Some(filter) = target_app {
            if let Some((own_name, ancestor)) = tree.matches_app_or_descendant(pid, filter) {
                if conn.process_name.is_none() {
                    conn.process_name = Some(own_name);
                }
                if let Some(anc) = ancestor {
                    conn.parent_process = Some(anc.clone());
                    if conn.note.is_none() {
                        conn.note = Some(format!("子进程归属自 {anc}"));
                    }
                }
            }
        }
        if conn.parent_process.is_none() {
            conn.parent_process = tree.parent_name(pid);
        }
    }

    let key = (norm_host.clone(), conn.port);
    if !store.events.contains_key(&key) && store.events.len() >= MAX_LIVE_TELEMETRY_EVENTS {
        return None;
    }
    let matched = conn_matches_target_app(&conn, target_app);

    store
        .captured
        .entry(key.clone())
        .and_modify(|e| {
            e.hit_count = e.hit_count.max(conn.hit_count);
            e.last_seen_ms = e.last_seen_ms.max(conn.last_seen_ms);
            e.direct_failed |= conn.direct_failed;
            e.is_https |= conn.is_https;
            if e.process_name.is_none() && conn.process_name.is_some() {
                e.process_name = conn.process_name.clone();
            }
            if e.pid.is_none() && conn.pid.is_some() {
                e.pid = conn.pid;
            }
            if e.parent_process.is_none() && conn.parent_process.is_some() {
                e.parent_process = conn.parent_process.clone();
            }
            if e.resolved_ip.is_none() && conn.resolved_ip.is_some() {
                e.resolved_ip = conn.resolved_ip.clone();
            }
            if e.note.is_none() && conn.note.is_some() {
                e.note = conn.note.clone();
            }
        })
        .or_insert_with(|| conn.clone());

    let effective = store.captured.get(&key).cloned().unwrap_or(conn);
    let effective_matched = matched || conn_matches_target_app(&effective, target_app);

    store
        .events
        .entry(key.clone())
        .and_modify(|ev| {
            ev.timestamp_ms = ev.timestamp_ms.max(effective.last_seen_ms);
            ev.hit_count = ev.hit_count.max(effective.hit_count);
            ev.matched_target_app |= effective_matched;
            if ev.process_name.is_none() && effective.process_name.is_some() {
                ev.process_name = effective.process_name.clone();
            }
            if ev.parent_process.is_none() && effective.parent_process.is_some() {
                ev.parent_process = effective.parent_process.clone();
            }
            if ev.pid.is_none() && effective.pid.is_some() {
                ev.pid = effective.pid;
            }
            if ev.resolved_ip.is_none() && effective.resolved_ip.is_some() {
                ev.resolved_ip = effective.resolved_ip.clone();
            }
            if ev.note.is_none() && effective.note.is_some() {
                ev.note = effective.note.clone();
            }
        })
        .or_insert_with(|| LiveProbeEvent {
            id: format!("{}:{}", key.0, key.1),
            timestamp_ms: effective.last_seen_ms,
            source: effective.source.clone(),
            process_name: effective.process_name.clone(),
            parent_process: effective.parent_process.clone(),
            pid: effective.pid,
            host: key.0.clone(),
            resolved_ip: effective.resolved_ip.clone(),
            port: key.1,
            protocol: effective.protocol.clone(),
            phase: "captured".to_string(),
            direct_status: if effective.direct_failed {
                ProbeStatus::Reset
            } else {
                ProbeStatus::Pending
            },
            direct_latency_ms: None,
            proxy_status: ProbeStatus::Pending,
            proxy_latency_ms: None,
            hit_count: effective.hit_count,
            matched_target_app: effective_matched,
            note: effective.note.clone(),
        });

    if store.probed_keys.insert(key.clone()) {
        Some((key.0, key.1, effective.is_https))
    } else {
        None
    }
}

pub struct DiscoverySession;

pub struct DiscoverySessionHandle {
    mode: DiscoveryMode,
    target_app: Option<String>,
    started_at_ms: u64,
    timeout: Duration,
    observer: Option<ObserverHandle>,
    telemetry: Arc<Mutex<LiveTelemetryStore>>,
    stopped: Arc<AtomicBool>,
    stop_aggregator_tx: watch::Sender<bool>,
    cancel_timer_tx: Option<oneshot::Sender<()>>,
}

impl DiscoverySessionHandle {
    pub fn mode(&self) -> DiscoveryMode {
        self.mode
    }

    pub fn target_app(&self) -> Option<&str> {
        self.target_app.as_deref()
    }

    pub fn started_at_ms(&self) -> u64 {
        self.started_at_ms
    }

    pub fn timeout(&self) -> Duration {
        self.timeout
    }

    pub fn observer_port(&self) -> u16 {
        self.observer.as_ref().map(|o| o.port()).unwrap_or(0)
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    pub fn snapshot(&self) -> Vec<CapturedConn> {
        let mut merged: BTreeMap<(String, u16), CapturedConn> = BTreeMap::new();
        if let Some(obs) = self.observer.as_ref() {
            for c in obs.snapshot() {
                merged.insert((c.host.clone(), c.port), c);
            }
        }
        {
            let guard = self.telemetry.lock().unwrap_or_else(|p| p.into_inner());
            for (k, v) in &guard.captured {
                merged.entry(k.clone()).or_insert_with(|| v.clone());
            }
        }
        filter_captured_by_app(merged.into_values().collect(), self.target_app.as_deref())
    }

    pub fn telemetry_snapshot(&self) -> DiscoveryTelemetrySnapshot {
        let active = !self.is_stopped();
        let timeout_secs = self.timeout.as_secs();
        let remaining_secs = if active {
            let elapsed_secs = now_ms().saturating_sub(self.started_at_ms) / 1000;
            timeout_secs.saturating_sub(elapsed_secs)
        } else {
            0
        };

        let guard = self.telemetry.lock().unwrap_or_else(|p| p.into_inner());
        let mut counts = DiscoverySourceCounts::default();
        let mut events: Vec<LiveProbeEvent> = guard.events.values().cloned().collect();
        for ev in &events {
            match ev.source.as_str() {
                "mihomo" => counts.mihomo += 1,
                "socket" => counts.socket += 1,
                "rules" => counts.rules += 1,
                _ => counts.observer += 1,
            }
        }
        events.sort_by_key(|a| std::cmp::Reverse(a.timestamp_ms));

        DiscoveryTelemetrySnapshot {
            active,
            mode: self.mode,
            target_app: self.target_app.clone(),
            observer_port: if active {
                Some(self.observer_port())
            } else {
                None
            },
            remaining_secs,
            timeout_secs,
            source_counts: counts,
            events,
        }
    }

    pub fn stop(mut self) -> DiscoveryResult<Vec<CapturedConn>> {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.stop_aggregator_tx.send(true);
        if let Some(tx) = self.cancel_timer_tx.take() {
            let _ = tx.send(());
        }
        let mut merged: BTreeMap<(String, u16), CapturedConn> = BTreeMap::new();
        if let Some(observer) = self.observer.take() {
            for c in observer.stop() {
                merged.insert((c.host.clone(), c.port), c);
            }
        }
        {
            let guard = self.telemetry.lock().unwrap_or_else(|p| p.into_inner());
            for (k, v) in &guard.captured {
                merged.entry(k.clone()).or_insert_with(|| v.clone());
            }
        }
        Ok(filter_captured_by_app(
            merged.into_values().collect(),
            self.target_app.as_deref(),
        ))
    }
}

impl Drop for DiscoverySessionHandle {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.stop_aggregator_tx.send(true);
        if let Some(tx) = self.cancel_timer_tx.take() {
            let _ = tx.send(());
        }
        if let Some(observer) = self.observer.take() {
            let _ = observer.stop();
        }
    }
}

impl DiscoverySession {
    pub async fn start(
        mode: DiscoveryMode,
        timeout_secs: u64,
        on_restore: RestoreCallback,
    ) -> DiscoveryResult<DiscoverySessionHandle> {
        Self::start_with_config(
            DiscoverySessionConfig::new(mode, Duration::from_secs(timeout_secs)),
            on_restore,
        )
        .await
    }

    pub async fn start_with_config(
        config: DiscoverySessionConfig,
        on_restore: RestoreCallback,
    ) -> DiscoveryResult<DiscoverySessionHandle> {
        let observer = ObserverServer::start(config.preferred_port, config.connect_timeout).await?;
        let observer_shutdown = observer.shutdown_sender();
        let stopped = Arc::new(AtomicBool::new(false));
        let (cancel_timer_tx, cancel_timer_rx) = oneshot::channel::<()>();
        let (stop_aggregator_tx, mut stop_aggregator_rx) = watch::channel(false);

        let timeout = config.timeout;
        let stopped_for_timer = Arc::clone(&stopped);
        let agg_stop_for_timer = stop_aggregator_tx.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = tokio::time::sleep(timeout) => {
                    if !stopped_for_timer.swap(true, Ordering::SeqCst) {
                        let _ = observer_shutdown.send(true);
                        let _ = agg_stop_for_timer.send(true);
                        (on_restore)();
                    }
                }
                _ = cancel_timer_rx => {}
            }
        });

        let started_at_ms = now_ms();
        let target_app = normalize_target_app(config.target_app);
        let telemetry = Arc::new(Mutex::new(LiveTelemetryStore::default()));

        // Background multi-source White-Box Telemetry Aggregator + Real-time Prober
        if config.proxy_addr.is_some()
            || config.extra_poller.is_some()
            || !config.seed_conns.is_empty()
        {
            let agg_telemetry = Arc::clone(&telemetry);
            let agg_target = target_app.clone();
            let agg_proxy = config.proxy_addr;
            let agg_extra = config.extra_poller.clone();
            let agg_mode = config.mode;
            let mut initial_seeds = config.seed_conns;
            let obs_snapshot_port = observer.port();
            let _ = obs_snapshot_port;
            let obs_store_clone = observer.store_clone();
            let probe_sem = Arc::new(Semaphore::new(8));

            tokio::spawn(async move {
                let mut tick: u64 = 0;
                let mut cached_tree = ProcessTreeSnapshot::default();
                let mut cached_port_map: HashMap<u16, (u32, String)> = HashMap::new();

                // Immediately seed any preloaded targets (e.g. existing proxy rules in Prune mode)
                if !initial_seeds.is_empty() {
                    let mut newly_seeded = Vec::new();
                    {
                        let mut store = agg_telemetry.lock().unwrap_or_else(|p| p.into_inner());
                        for conn in initial_seeds.drain(..) {
                            if let Some(new_target) = merge_conn_into_store(
                                &mut store,
                                conn,
                                &cached_tree,
                                &cached_port_map,
                                agg_target.as_deref(),
                            ) {
                                newly_seeded.push(new_target);
                            }
                        }
                    }
                    if let Some(proxy_addr) = agg_proxy {
                        for (host, port, is_https) in newly_seeded {
                            let t_store = Arc::clone(&agg_telemetry);
                            let sem = Arc::clone(&probe_sem);
                            tokio::spawn(async move {
                                let _permit = sem.acquire_owned().await.ok();
                                {
                                    let mut g = t_store.lock().unwrap_or_else(|p| p.into_inner());
                                    if let Some(ev) = g.events.get_mut(&(host.clone(), port)) {
                                        ev.phase = "probing".to_string();
                                    }
                                }
                                let ((d_ok, d_st, d_lat, d_note), (_p_ok, p_st, p_lat)) =
                                    probe_single_target(
                                        &host,
                                        port,
                                        is_https,
                                        proxy_addr,
                                        Duration::from_secs(3),
                                    )
                                    .await;
                                let mut g = t_store.lock().unwrap_or_else(|p| p.into_inner());
                                if let Some(ev) = g.events.get_mut(&(host.clone(), port)) {
                                    ev.phase = "done".to_string();
                                    ev.direct_status = d_st;
                                    ev.direct_latency_ms = d_lat;
                                    ev.proxy_status = p_st;
                                    ev.proxy_latency_ms = p_lat;
                                    if !d_ok {
                                        if let Some(n) = d_note {
                                            ev.note = Some(n);
                                        }
                                    }
                                }
                            });
                        }
                    }
                }

                loop {
                    tokio::select! {
                        changed = stop_aggregator_rx.changed() => {
                            if changed.is_err() || *stop_aggregator_rx.borrow() {
                                break;
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_millis(500)) => {
                            tick = tick.saturating_add(1);

                            // 1. Capture process tree + outbound TCP sockets + local port map.
                            // In Prune mode we skip lsof socket scanning completely to save CPU.
                            let socket_conns = if agg_mode == DiscoveryMode::Prune {
                                if tick % 4 == 1 {
                                    let tree = tokio::task::spawn_blocking(ProcessTreeSnapshot::capture)
                                        .await
                                        .unwrap_or_default();
                                    cached_tree = tree;
                                }
                                Vec::new()
                            } else if tick % 2 == 1 {
                                let self_pid = std::process::id();
                                let (tree, socks, pmap) = tokio::task::spawn_blocking(move || {
                                    let tree = ProcessTreeSnapshot::capture();
                                    let (socks, pmap) = scan_outbound_tcp_sockets_with_ports(self_pid);
                                    (tree, socks, pmap)
                                })
                                .await
                                .unwrap_or_default();
                                cached_tree = tree;
                                cached_port_map = pmap;
                                socks
                            } else {
                                Vec::new()
                            };

                            // 2. Collect observer connections
                            let mut batch: Vec<CapturedConn> = {
                                let g = obs_store_clone.lock().unwrap_or_else(|p| p.into_inner());
                                g.values().cloned().collect()
                            };

                            // 3. Collect Mihomo live connections if poller provided
                            if let Some(poller) = &agg_extra {
                                let mihomo_conns = (poller)().await;
                                batch.extend(mihomo_conns);
                            }

                            // 4. Convert outbound socket connections into CapturedConn
                            let ts = now_ms();
                            for sc in socket_conns {
                                let direct_failed = matches!(
                                    sc.tcp_state.as_str(),
                                    "SYN_SENT" | "CLOSE_WAIT" | "FIN_WAIT_1"
                                );
                                batch.push(CapturedConn {
                                    host: sc.remote_host.clone(),
                                    port: sc.remote_port,
                                    is_https: sc.remote_port == 443,
                                    process_name: Some(sc.process_name),
                                    pid: Some(sc.pid),
                                    src_port: None,
                                    parent_process: None,
                                    protocol: if sc.remote_port == 443 {
                                        "HTTPS".to_string()
                                    } else {
                                        "TCP".to_string()
                                    },
                                    source: "socket".to_string(),
                                    resolved_ip: Some(sc.remote_host),
                                    note: Some(format!("Socket 状态: {}", sc.tcp_state)),
                                    hit_count: 1,
                                    direct_failed,
                                    first_seen_ms: ts,
                                    last_seen_ms: ts,
                                });
                            }

                            // 5. Merge into live telemetry store and trigger real-time probes for new hosts
                            let mut newly_discovered = Vec::new();
                            {
                                let mut store = agg_telemetry.lock().unwrap_or_else(|p| p.into_inner());
                                for conn in batch {
                                    if let Some(new_target) = merge_conn_into_store(
                                        &mut store,
                                        conn,
                                        &cached_tree,
                                        &cached_port_map,
                                        agg_target.as_deref(),
                                    ) {
                                        newly_discovered.push(new_target);
                                    }
                                }
                            }

                            if let Some(proxy_addr) = agg_proxy {
                                for (host, port, is_https) in newly_discovered {
                                    let t_store = Arc::clone(&agg_telemetry);
                                    let sem = Arc::clone(&probe_sem);
                                    tokio::spawn(async move {
                                        let _permit = sem.acquire_owned().await.ok();
                                        {
                                            let mut g = t_store.lock().unwrap_or_else(|p| p.into_inner());
                                            if let Some(ev) = g.events.get_mut(&(host.clone(), port)) {
                                                ev.phase = "probing".to_string();
                                            }
                                        }
                                        let ((d_ok, d_st, d_lat, d_note), (_p_ok, p_st, p_lat)) =
                                            probe_single_target(
                                                &host,
                                                port,
                                                is_https,
                                                proxy_addr,
                                                Duration::from_secs(3),
                                            )
                                            .await;
                                        let mut g = t_store.lock().unwrap_or_else(|p| p.into_inner());
                                        if let Some(ev) = g.events.get_mut(&(host.clone(), port)) {
                                            ev.phase = "done".to_string();
                                            ev.direct_status = d_st;
                                            ev.direct_latency_ms = d_lat;
                                            ev.proxy_status = p_st;
                                            ev.proxy_latency_ms = p_lat;
                                            if !d_ok {
                                                if let Some(n) = d_note {
                                                    ev.note = Some(n);
                                                }
                                            }
                                        }
                                    });
                                }
                            }
                        }
                    }
                }
            });
        }

        Ok(DiscoverySessionHandle {
            mode: config.mode,
            target_app,
            started_at_ms,
            timeout: config.timeout,
            observer: Some(observer),
            telemetry,
            stopped,
            stop_aggregator_tx,
            cancel_timer_tx: Some(cancel_timer_tx),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[tokio::test]
    async fn test_discovery_auto_timeout_triggers_restore_callback() {
        let restore_calls = Arc::new(AtomicUsize::new(0));
        let restore_calls_clone = Arc::clone(&restore_calls);

        let mut cfg =
            DiscoverySessionConfig::new(DiscoveryMode::Incremental, Duration::from_millis(80));
        cfg.preferred_port = 0;

        let handle = DiscoverySession::start_with_config(
            cfg,
            Arc::new(move || {
                restore_calls_clone.fetch_add(1, Ordering::SeqCst);
            }),
        )
        .await
        .expect("discovery session should start");

        assert!(handle.observer_port() > 0);

        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(restore_calls.load(Ordering::SeqCst), 1);
        assert!(handle.is_stopped());

        let _captured = handle.stop().expect("stop after auto-timeout should succeed");
        assert_eq!(restore_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn test_discovery_manual_stop_cancels_auto_timeout() {
        let restore_calls = Arc::new(AtomicUsize::new(0));
        let restore_calls_clone = Arc::clone(&restore_calls);

        let mut cfg =
            DiscoverySessionConfig::new(DiscoveryMode::FullDirect, Duration::from_millis(120));
        cfg.preferred_port = 0;

        let handle = DiscoverySession::start_with_config(
            cfg,
            Arc::new(move || {
                restore_calls_clone.fetch_add(1, Ordering::SeqCst);
            }),
        )
        .await
        .expect("discovery session should start");

        let _captured = handle.stop().expect("manual stop should succeed");

        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(restore_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn test_filter_captured_by_app_matches_case_insensitively() {
        let mk = |host: &str, proc_name: Option<&str>, parent: Option<&str>| CapturedConn {
            host: host.to_string(),
            port: 443,
            is_https: true,
            process_name: proc_name.map(String::from),
            pid: None,
            src_port: None,
            parent_process: parent.map(String::from),
            protocol: "HTTPS".to_string(),
            source: "observer".to_string(),
            resolved_ip: None,
            note: None,
            hit_count: 1,
            direct_failed: true,
            first_seen_ms: 1,
            last_seen_ms: 1,
        };
        let all = vec![
            mk("api.cursor.sh", Some("Cursor Helper"), None),
            mk("daily-cloudcode-pa.googleapis.com", Some("Antigravity"), Some("Gemini")),
            mk("openai.com", Some("Google Chrome"), None),
            mk("unknown.example", None, None),
        ];

        assert_eq!(filter_captured_by_app(all.clone(), None).len(), 4);
        let filtered_cursor = filter_captured_by_app(all.clone(), Some("cursor"));
        assert_eq!(filtered_cursor.len(), 1);
        assert_eq!(filtered_cursor[0].host, "api.cursor.sh");

        let filtered_gemini = filter_captured_by_app(all, Some("gemini"));
        assert_eq!(filtered_gemini.len(), 1);
        assert_eq!(filtered_gemini[0].host, "daily-cloudcode-pa.googleapis.com");
    }
}
