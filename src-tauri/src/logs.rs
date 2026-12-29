use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_LOG_CAPACITY: usize = 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogEntry {
    pub id: u64,
    pub timestamp_ms: u64,
    pub level: String,
    pub source: String,
    pub message: String,
}

pub struct AppLogBuffer {
    capacity: usize,
    next_id: AtomicU64,
    entries: Mutex<VecDeque<LogEntry>>,
}

impl Default for AppLogBuffer {
    fn default() -> Self {
        Self::new(DEFAULT_LOG_CAPACITY)
    }
}

impl AppLogBuffer {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            next_id: AtomicU64::new(1),
            entries: Mutex::new(VecDeque::with_capacity(cap.min(1024))),
        }
    }

    pub fn push(&self, level: &str, source: &str, message: impl Into<String>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let norm_level = normalize_level(level).to_string();
        let entry = LogEntry {
            id,
            timestamp_ms,
            level: norm_level,
            source: source.trim().to_ascii_lowercase(),
            message: message.into(),
        };

        let mut guard = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        if guard.len() >= self.capacity {
            guard.pop_front();
        }
        guard.push_back(entry);
        id
    }

    pub fn info(&self, source: &str, message: impl Into<String>) {
        let _ = self.push("info", source, message);
    }

    pub fn warn(&self, source: &str, message: impl Into<String>) {
        let _ = self.push("warn", source, message);
    }

    pub fn error(&self, source: &str, message: impl Into<String>) {
        let _ = self.push("error", source, message);
    }

    pub fn debug(&self, source: &str, message: impl Into<String>) {
        let _ = self.push("debug", source, message);
    }

    pub fn query(
        &self,
        level_filter: Option<&str>,
        source_filter: Option<&str>,
        search: Option<&str>,
        limit: Option<usize>,
    ) -> Vec<LogEntry> {
        let level_norm = level_filter
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
            .map(normalize_level);
        let source_norm = source_filter
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
            .map(str::to_ascii_lowercase);
        let search_norm = search
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);

        let guard = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let mut matched: Vec<LogEntry> = guard
            .iter()
            .filter(|e| {
                if let Some(lvl) = level_norm {
                    if e.level != lvl {
                        return false;
                    }
                }
                if let Some(ref src) = source_norm {
                    if &e.source != src {
                        return false;
                    }
                }
                if let Some(ref kw) = search_norm {
                    let in_msg = e.message.to_ascii_lowercase().contains(kw);
                    let in_src = e.source.to_ascii_lowercase().contains(kw);
                    if !in_msg && !in_src {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();

        if let Some(lim) = limit {
            if lim == 0 {
                return Vec::new();
            }
            if matched.len() > lim {
                let start = matched.len() - lim;
                matched = matched.split_off(start);
            }
        }

        matched
    }

    pub fn clear(&self) {
        let mut guard = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        guard.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn normalize_level(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "warn" | "warning" => "warn",
        "err" | "error" | "fatal" | "panic" => "error",
        "debug" | "trace" => "debug",
        _ => "info",
    }
}

/// Parses a Mihomo structured log line such as:
/// `time="2025-05-01T10:00:00Z" level=warning msg="Start initial configuration in progress"`
/// or `level=info msg="RESTful API listening at: 127.0.0.1:19090"`
/// into `(normalized_level, clean_message)`.
pub fn parse_mihomo_log_line(line: &str) -> (String, String) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return ("info".to_string(), String::new());
    }

    let mut level = "info";
    if let Some(idx) = trimmed.find("level=") {
        let after = &trimmed[idx + 6..];
        let token = after
            .split_whitespace()
            .next()
            .unwrap_or("info")
            .trim_matches('"');
        level = normalize_level(token);
    }

    if let Some(idx) = trimmed.find("msg=") {
        let after = &trimmed[idx + 4..];
        let msg = if let Some(rest) = after.strip_prefix('"') {
            extract_quoted(rest)
        } else {
            after.trim().to_string()
        };
        if !msg.is_empty() {
            return (level.to_string(), msg);
        }
    }

    (level.to_string(), trimmed.to_string())
}

fn extract_quoted(rest: &str) -> String {
    let mut out = String::with_capacity(rest.len());
    let mut chars = rest.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                match next {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    'n' => out.push('\n'),
                    't' => out.push('\t'),
                    other => {
                        out.push('\\');
                        out.push(other);
                    }
                }
            }
        } else if c == '"' {
            break;
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_log_buffer_ring_cap_and_monotonic_ids() {
        let buf = AppLogBuffer::new(3);
        let id1 = buf.push("info", "app", "first");
        let id2 = buf.push("warn", "pac", "second");
        let id3 = buf.push("error", "sysproxy", "third");
        let id4 = buf.push("debug", "mihomo", "fourth");

        assert!(id1 < id2 && id2 < id3 && id3 < id4);
        assert_eq!(buf.len(), 3);

        let all = buf.query(None, None, None, None);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, id2);
        assert_eq!(all[0].message, "second");
        assert_eq!(all[2].id, id4);
        assert_eq!(all[2].message, "fourth");
    }

    #[test]
    fn test_log_buffer_query_filters_and_clear() {
        let buf = AppLogBuffer::default();
        buf.info("app", "Application started");
        buf.warn("pac", "PAC reload triggered for github.com");
        buf.error("mihomo", "Dial timeout for github.com");
        buf.debug("discovery", "Captured host api.openai.com");

        let warns = buf.query(Some("warn"), None, None, None);
        assert_eq!(warns.len(), 1);
        assert_eq!(warns[0].source, "pac");

        let mihomo_logs = buf.query(None, Some("mihomo"), None, None);
        assert_eq!(mihomo_logs.len(), 1);
        assert_eq!(mihomo_logs[0].level, "error");

        let github_logs = buf.query(None, None, Some("GITHUB"), None);
        assert_eq!(github_logs.len(), 2);

        let limited = buf.query(None, None, None, Some(2));
        assert_eq!(limited.len(), 2);
        assert_eq!(limited[0].source, "mihomo");
        assert_eq!(limited[1].source, "discovery");

        buf.clear();
        assert!(buf.is_empty());
        assert!(buf.query(None, None, None, None).is_empty());
    }

    #[test]
    fn test_parse_mihomo_log_line_variants() {
        let (lvl, msg) = parse_mihomo_log_line(
            r#"time="2026-01-01T12:00:00Z" level=info msg="RESTful API listening at: 127.0.0.1:19090""#,
        );
        assert_eq!(lvl, "info");
        assert_eq!(msg, "RESTful API listening at: 127.0.0.1:19090");

        let (lvl, msg) = parse_mihomo_log_line(
            r#"level=warning msg="Proxy \"HK-01\" dial failed""#,
        );
        assert_eq!(lvl, "warn");
        assert_eq!(msg, r#"Proxy "HK-01" dial failed"#);

        let (lvl, msg) = parse_mihomo_log_line("level=error msg=connection_refused");
        assert_eq!(lvl, "error");
        assert_eq!(msg, "connection_refused");

        let (lvl, msg) = parse_mihomo_log_line("plain raw stderr output");
        assert_eq!(lvl, "info");
        assert_eq!(msg, "plain raw stderr output");
    }
}
