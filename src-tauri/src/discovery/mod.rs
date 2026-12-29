pub mod observer;
pub mod prober;
pub mod process;

pub use observer::{CapturedConn, ObserverHandle, ObserverServer, DEFAULT_OBSERVER_PORT};
pub use prober::{
    probe_candidates, probe_candidates_with_timeout, suggest_wildcard_merges, ProbeSuggestion,
    WildcardSuggestion,
};
pub use process::{list_running_apps, lookup_process_by_local_port};

use crate::model::DiscoveryMode;
use serde::Serialize;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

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

#[derive(Debug, Clone)]
pub struct DiscoverySessionConfig {
    pub mode: DiscoveryMode,
    pub timeout: Duration,
    pub preferred_port: u16,
    pub connect_timeout: Duration,
    pub target_app: Option<String>,
}

impl DiscoverySessionConfig {
    pub fn new(mode: DiscoveryMode, timeout: Duration) -> Self {
        Self {
            mode,
            timeout,
            preferred_port: DEFAULT_OBSERVER_PORT,
            connect_timeout: Duration::from_secs(3),
            target_app: None,
        }
    }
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

pub(crate) fn filter_captured_by_app(
    captured: Vec<CapturedConn>,
    target_app: Option<&str>,
) -> Vec<CapturedConn> {
    let Some(filter) = target_app.map(str::trim).filter(|s| !s.is_empty()) else {
        return captured;
    };
    let needle = filter.to_ascii_lowercase();
    captured
        .into_iter()
        .filter(|conn| {
            conn.process_name
                .as_deref()
                .map(|name| name.to_ascii_lowercase().contains(&needle))
                .unwrap_or(false)
        })
        .collect()
}

pub struct DiscoverySession;

pub struct DiscoverySessionHandle {
    mode: DiscoveryMode,
    target_app: Option<String>,
    started_at_ms: u64,
    timeout: Duration,
    observer: Option<ObserverHandle>,
    stopped: Arc<AtomicBool>,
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
        let raw = self
            .observer
            .as_ref()
            .map(|o| o.snapshot())
            .unwrap_or_default();
        filter_captured_by_app(raw, self.target_app.as_deref())
    }

    pub fn stop(mut self) -> DiscoveryResult<Vec<CapturedConn>> {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(tx) = self.cancel_timer_tx.take() {
            let _ = tx.send(());
        }
        let captured = self
            .observer
            .take()
            .map(|o| o.stop())
            .unwrap_or_default();
        Ok(filter_captured_by_app(captured, self.target_app.as_deref()))
    }
}

impl Drop for DiscoverySessionHandle {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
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

        let timeout = config.timeout;
        let stopped_for_timer = Arc::clone(&stopped);
        tokio::spawn(async move {
            tokio::select! {
                _ = tokio::time::sleep(timeout) => {
                    if !stopped_for_timer.swap(true, Ordering::SeqCst) {
                        let _ = observer_shutdown.send(true);
                        (on_restore)();
                    }
                }
                _ = cancel_timer_rx => {
                    // Stopped manually before timeout expired.
                }
            }
        });

        let started_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let target_app = normalize_target_app(config.target_app);

        Ok(DiscoverySessionHandle {
            mode: config.mode,
            target_app,
            started_at_ms,
            timeout: config.timeout,
            observer: Some(observer),
            stopped,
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

        // Wait past the hard timeout without calling stop()
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            restore_calls.load(Ordering::SeqCst),
            1,
            "hard auto-timeout must invoke restore callback exactly once"
        );
        assert!(handle.is_stopped());

        // Calling stop() after timeout should cleanly return captured connections without re-triggering restore
        let _captured = handle
            .stop()
            .expect("stop after auto-timeout should still return captured list");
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

        // Wait past the original timeout; timer must have been cancelled
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            restore_calls.load(Ordering::SeqCst),
            0,
            "manual stop must cancel auto-timeout callback"
        );
    }

    #[test]
    fn test_filter_captured_by_app_matches_case_insensitively() {
        let mk = |host: &str, proc_name: Option<&str>| CapturedConn {
            host: host.to_string(),
            port: 443,
            is_https: true,
            process_name: proc_name.map(String::from),
            hit_count: 1,
            direct_failed: true,
            first_seen_ms: 1,
            last_seen_ms: 1,
        };
        let all = vec![
            mk("api.cursor.sh", Some("Cursor Helper")),
            mk("openai.com", Some("Google Chrome")),
            mk("unknown.example", None),
        ];

        assert_eq!(filter_captured_by_app(all.clone(), None).len(), 3);
        let filtered = filter_captured_by_app(all, Some("cursor"));
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].host, "api.cursor.sh");
    }
}
