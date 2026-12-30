use crate::discovery::observer::CapturedConn;
use crate::model::{AppGroup, DiscoveryMode, ProbeStatus, ProxyMode, ProxyProtocol};
use crate::pac::compiler::{PacCompileInput, ProxyTarget};
use crate::pac::evaluator::evaluate_url;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

const MAX_CONCURRENT_PROBES: usize = 16;

const MULTI_PART_PUBLIC_SUFFIXES: &[&str] = &[
    "co.uk", "org.uk", "ac.uk", "gov.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
    "com.hk", "com.tw", "org.tw", "com.sg", "com.au", "co.jp", "ne.jp", "or.jp", "co.kr",
    "com.br", "com.mx", "co.in", "co.nz", "co.za", "com.tr", "com.my", "com.vn",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProbeSuggestion {
    pub host: String,
    pub port: u16,
    pub process_name: Option<String>,
    pub hit_count: u64,
    pub direct_ok: bool,
    pub direct_status: ProbeStatus,
    pub direct_latency_ms: Option<u32>,
    pub proxy_ok: bool,
    pub proxy_status: ProbeStatus,
    pub proxy_latency_ms: Option<u32>,
    pub recommended: bool,
    pub already_in_rules: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WildcardSuggestion {
    pub base_domain: String,
    pub suggested_pattern: String,
    pub matched_domains: Vec<String>,
}

fn format_url_host(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{}]", host)
    } else {
        host.to_string()
    }
}

fn format_dial_target(host: &str, port: u16) -> String {
    format!("{}:{}", format_url_host(host), port)
}

fn build_rule_check_input(existing_rules: &[AppGroup]) -> PacCompileInput {
    PacCompileInput {
        proxy_mode: ProxyMode::Whitelist,
        default_target: ProxyTarget {
            id: "default".to_string(),
            protocol: ProxyProtocol::Http,
            host: "127.0.0.1".to_string(),
            port: 7890,
        },
        targets: BTreeMap::new(),
        groups: existing_rules.to_vec(),
        diagnostic: None,
    }
}

fn is_matched_as_proxy(input: &PacCompileInput, host: &str, port: u16, is_https: bool) -> bool {
    let scheme = if is_https || port == 443 {
        "https"
    } else {
        "http"
    };
    let url = format!("{}://{}:{}/", scheme, format_url_host(host), port);
    let eval = evaluate_url(input, &url);
    eval.decision != "DIRECT"
}

fn map_io_error_to_status(err: &std::io::Error) -> ProbeStatus {
    match err.kind() {
        std::io::ErrorKind::TimedOut => ProbeStatus::Timeout,
        std::io::ErrorKind::ConnectionReset
        | std::io::ErrorKind::ConnectionRefused
        | std::io::ErrorKind::ConnectionAborted
        | std::io::ErrorKind::BrokenPipe => ProbeStatus::Reset,
        _ => {
            let msg = err.to_string().to_ascii_lowercase();
            if msg.contains("dns")
                || msg.contains("lookup")
                || msg.contains("nodename")
                || msg.contains("name or service not known")
                || msg.contains("no such host")
            {
                ProbeStatus::DnsError
            } else {
                ProbeStatus::Reset
            }
        }
    }
}

/// Builds a minimal RFC 5246/8446 TLS ClientHello with SNI extension (for non-IP hosts)
/// to verify whether direct TLS handshake is reset or blackholed without decrypting any traffic.
pub fn build_tls_client_hello(sni_host: &str) -> Vec<u8> {
    let mut extensions = Vec::new();

    // SNI extension (0x0000) only for valid hostnames, not raw IP literals
    let clean_host = sni_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.');
    if !clean_host.is_empty() && clean_host.parse::<IpAddr>().is_err() {
        let host_bytes = clean_host.as_bytes();
        let list_len = (host_bytes.len() + 3) as u16;
        let ext_len = list_len + 2;
        extensions.extend_from_slice(&[0x00, 0x00]); // server_name
        extensions.extend_from_slice(&ext_len.to_be_bytes());
        extensions.extend_from_slice(&list_len.to_be_bytes());
        extensions.push(0x00); // host_name
        extensions.extend_from_slice(&(host_bytes.len() as u16).to_be_bytes());
        extensions.extend_from_slice(host_bytes);
    }

    // supported_versions (0x002b): TLS 1.3 + TLS 1.2
    extensions.extend_from_slice(&[0x00, 0x2b, 0x00, 0x05, 0x04, 0x03, 0x04, 0x03, 0x03]);
    // supported_groups (0x000a): x25519, secp256r1
    extensions.extend_from_slice(&[0x00, 0x0a, 0x00, 0x06, 0x00, 0x04, 0x00, 0x1d, 0x00, 0x17]);
    // signature_algorithms (0x000d)
    extensions.extend_from_slice(&[
        0x00, 0x0d, 0x00, 0x08, 0x00, 0x06, 0x04, 0x03, 0x08, 0x04, 0x04, 0x01,
    ]);

    let mut body = Vec::with_capacity(96 + extensions.len());
    body.extend_from_slice(&[0x03, 0x03]); // ClientHello legacy_version = TLS 1.2
    body.extend_from_slice(&[0x55; 32]); // Random (32 bytes)
    body.push(0x00); // session_id_len = 0
    // Cipher suites (4 common TLS 1.3 + TLS 1.2 suites)
    body.extend_from_slice(&[
        0x00, 0x08, 0x13, 0x01, 0x13, 0x02, 0xc0, 0x2f, 0xc0, 0x2b,
    ]);
    body.extend_from_slice(&[0x01, 0x00]); // compression_methods: null
    body.extend_from_slice(&(extensions.len() as u16).to_be_bytes());
    body.extend_from_slice(&extensions);

    let body_len = body.len();
    let mut handshake = Vec::with_capacity(4 + body_len);
    handshake.push(0x01); // HandshakeType::ClientHello
    handshake.push(((body_len >> 16) & 0xff) as u8);
    handshake.push(((body_len >> 8) & 0xff) as u8);
    handshake.push((body_len & 0xff) as u8);
    handshake.extend_from_slice(&body);

    let mut record = Vec::with_capacity(5 + handshake.len());
    record.push(0x16); // ContentType::Handshake
    record.extend_from_slice(&[0x03, 0x01]); // TLS 1.0 record layer for max compatibility
    record.extend_from_slice(&(handshake.len() as u16).to_be_bytes());
    record.extend_from_slice(&handshake);
    record
}

pub async fn probe_direct(
    host: &str,
    port: u16,
    is_https: bool,
    timeout: Duration,
) -> (bool, ProbeStatus, Option<u32>, Option<String>) {
    let dial = format_dial_target(host, port);
    let started = Instant::now();
    let mut stream = match tokio::time::timeout(timeout, TcpStream::connect(&dial)).await {
        Ok(Ok(s)) => s,
        Ok(Err(err)) => {
            let st = map_io_error_to_status(&err);
            let note = match st {
                ProbeStatus::DnsError => Some("直连 DNS 解析失败".to_string()),
                ProbeStatus::Timeout => Some("直连 TCP 超时".to_string()),
                _ => Some("直连 TCP 被重置/拒绝".to_string()),
            };
            return (false, st, None, note);
        }
        Err(_) => return (false, ProbeStatus::Timeout, None, Some("直连 TCP 超时".to_string())),
    };

    // For HTTPS / port 443, verify TLS ClientHello + ServerHello to catch SNI resets/blackholes
    if is_https || port == 443 {
        let hello = build_tls_client_hello(host);
        let remaining = timeout.saturating_sub(started.elapsed()).max(Duration::from_millis(350));
        let tls_check = async {
            stream.write_all(&hello).await?;
            let mut hdr = [0u8; 5];
            let n = stream.read(&mut hdr).await?;
            if n >= 2 && (hdr[0] == 0x16 || hdr[0] == 0x15) && hdr[1] == 0x03 {
                Ok::<bool, std::io::Error>(true)
            } else {
                Ok::<bool, std::io::Error>(false)
            }
        };

        match tokio::time::timeout(remaining, tls_check).await {
            Ok(Ok(true)) => (
                true,
                ProbeStatus::Reachable,
                Some(started.elapsed().as_millis().min(u32::MAX as u128) as u32),
                None,
            ),
            Ok(Ok(false)) => (
                false,
                ProbeStatus::TlsError,
                None,
                Some("直连 TLS SNI 握手异常/被中断".to_string()),
            ),
            Ok(Err(err)) => {
                let st = map_io_error_to_status(&err);
                let effective = if st == ProbeStatus::Reset {
                    ProbeStatus::TlsError
                } else {
                    st
                };
                (
                    false,
                    effective,
                    None,
                    Some("直连 TLS SNI 握手被重置".to_string()),
                )
            }
            Err(_) => (
                false,
                ProbeStatus::Timeout,
                None,
                Some("直连 TLS 握手超时".to_string()),
            ),
        }
    } else {
        (
            true,
            ProbeStatus::Reachable,
            Some(started.elapsed().as_millis().min(u32::MAX as u128) as u32),
            None,
        )
    }
}

pub async fn probe_single_target(
    host: &str,
    port: u16,
    is_https: bool,
    proxy_addr: SocketAddr,
    timeout: Duration,
) -> (
    (bool, ProbeStatus, Option<u32>, Option<String>),
    (bool, ProbeStatus, Option<u32>),
) {
    tokio::join!(
        probe_direct(host, port, is_https, timeout),
        probe_via_http_connect_proxy(proxy_addr, host, port, timeout),
    )
}

async fn probe_via_http_connect_proxy(
    proxy_addr: SocketAddr,
    host: &str,
    port: u16,
    timeout: Duration,
) -> (bool, ProbeStatus, Option<u32>) {
    let started = Instant::now();
    let target = format_dial_target(host, port);

    let fut = async move {
        let mut stream = TcpStream::connect(proxy_addr).await?;
        let req = format!(
            "CONNECT {} HTTP/1.1\r\nHost: {}\r\nProxy-Connection: close\r\n\r\n",
            target, target
        );
        stream.write_all(req.as_bytes()).await?;

        let mut buf = [0u8; 256];
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            return Ok(false);
        }
        let resp = String::from_utf8_lossy(&buf[..n]);
        let first_line = resp.lines().next().unwrap_or_default();
        let status_code = first_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok());
        Ok::<bool, std::io::Error>(matches!(status_code, Some(200..=299)))
    };

    match tokio::time::timeout(timeout, fut).await {
        Ok(Ok(true)) => (
            true,
            ProbeStatus::Reachable,
            Some(started.elapsed().as_millis().min(u32::MAX as u128) as u32),
        ),
        Ok(Ok(false)) => (false, ProbeStatus::Reset, None),
        Ok(Err(err)) => (false, map_io_error_to_status(&err), None),
        Err(_) => (false, ProbeStatus::Timeout, None),
    }
}

pub async fn probe_candidates(
    captured: &[CapturedConn],
    proxy_addr: SocketAddr,
    existing_rules: &[AppGroup],
    mode: DiscoveryMode,
) -> Vec<ProbeSuggestion> {
    probe_candidates_with_timeout(
        captured,
        proxy_addr,
        existing_rules,
        mode,
        Duration::from_secs(3),
    )
    .await
}

pub async fn probe_candidates_with_timeout(
    captured: &[CapturedConn],
    proxy_addr: SocketAddr,
    existing_rules: &[AppGroup],
    mode: DiscoveryMode,
    timeout: Duration,
) -> Vec<ProbeSuggestion> {
    // 1. Deduplicate and aggregate captured targets by (host, port)
    let mut dedup: BTreeMap<(String, u16), CapturedConn> = BTreeMap::new();
    for conn in captured {
        let host = conn
            .host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if host.is_empty() {
            continue;
        }
        dedup
            .entry((host.clone(), conn.port))
            .and_modify(|e| {
                e.hit_count = e.hit_count.saturating_add(conn.hit_count);
                e.direct_failed |= conn.direct_failed;
                e.is_https |= conn.is_https;
                if e.process_name.is_none() && conn.process_name.is_some() {
                    e.process_name = conn.process_name.clone();
                }
            })
            .or_insert_with(|| CapturedConn {
                host,
                port: conn.port,
                is_https: conn.is_https,
                process_name: conn.process_name.clone(),
                pid: conn.pid,
                src_port: conn.src_port,
                parent_process: conn.parent_process.clone(),
                protocol: conn.protocol.clone(),
                source: conn.source.clone(),
                resolved_ip: conn.resolved_ip.clone(),
                note: conn.note.clone(),
                hit_count: conn.hit_count,
                direct_failed: conn.direct_failed,
                first_seen_ms: conn.first_seen_ms,
                last_seen_ms: conn.last_seen_ms,
            });
    }

    // 2. Filter / tag against existing rules
    let rule_input = build_rule_check_input(existing_rules);
    let mut targets: Vec<(CapturedConn, bool)> = Vec::new();
    for conn in dedup.into_values() {
        let already_in_rules = is_matched_as_proxy(&rule_input, &conn.host, conn.port, conn.is_https);
        if mode == DiscoveryMode::Incremental && already_in_rules {
            continue;
        }
        if mode == DiscoveryMode::Prune && !already_in_rules {
            continue;
        }
        targets.push((conn, already_in_rules));
    }

    // 3. Concurrently probe Direct vs HTTP CONNECT proxy with bounded semaphore
    let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_PROBES));
    let mut join_set = JoinSet::new();

    for (conn, already_in_rules) in targets {
        let sem_clone = Arc::clone(&sem);
        join_set.spawn(async move {
            let _permit = sem_clone.acquire_owned().await.ok();
            let (direct_res, proxy_res) = tokio::join!(
                probe_direct(&conn.host, conn.port, conn.is_https, timeout),
                probe_via_http_connect_proxy(proxy_addr, &conn.host, conn.port, timeout),
            );
            let (direct_ok, direct_status, direct_latency_ms, _note) = direct_res;
            let (proxy_ok, proxy_status, proxy_latency_ms) = proxy_res;
            let recommended = match mode {
                DiscoveryMode::Prune => direct_ok,
                DiscoveryMode::Incremental | DiscoveryMode::FullDirect => !direct_ok && proxy_ok,
            };

            ProbeSuggestion {
                host: conn.host,
                port: conn.port,
                process_name: conn.process_name,
                hit_count: conn.hit_count,
                direct_ok,
                direct_status,
                direct_latency_ms,
                proxy_ok,
                proxy_status,
                proxy_latency_ms,
                recommended,
                already_in_rules,
            }
        });
    }

    let mut results = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            results.push(item);
        }
    }

    // Deterministic ordering: recommended first, then hit_count desc, then host/port asc
    results.sort_by(|a, b| {
        b.recommended
            .cmp(&a.recommended)
            .then_with(|| b.hit_count.cmp(&a.hit_count))
            .then_with(|| a.host.cmp(&b.host))
            .then_with(|| a.port.cmp(&b.port))
    });

    results
}

fn registrable_base_domain(raw: &str) -> Option<String> {
    let host = raw
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if host.is_empty() || host.parse::<IpAddr>().is_ok() {
        return None;
    }

    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    if labels.len() < 2 {
        return None;
    }

    if labels.len() >= 3 {
        let last_two = format!("{}.{}", labels[labels.len() - 2], labels[labels.len() - 1]);
        if MULTI_PART_PUBLIC_SUFFIXES.contains(&last_two.as_str()) {
            return Some(format!(
                "{}.{}",
                labels[labels.len() - 3],
                last_two
            ));
        }
    }

    Some(format!(
        "{}.{}",
        labels[labels.len() - 2],
        labels[labels.len() - 1]
    ))
}

pub fn suggest_wildcard_merges(domains: &[String]) -> Vec<WildcardSuggestion> {
    let mut grouped: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    for domain in domains {
        let normalized = domain
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let Some(base) = registrable_base_domain(&normalized) else {
            continue;
        };
        grouped.entry(base).or_default().insert(normalized);
    }

    grouped
        .into_iter()
        .filter(|(_, members)| members.len() >= 2)
        .map(|(base_domain, members)| WildcardSuggestion {
            suggested_pattern: format!("*.{}", base_domain),
            base_domain,
            matched_domains: members.into_iter().collect(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{RuleAction, RuleItem, RuleSource, RuleType};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn test_prober_marks_direct_fail_proxy_ok_as_recommended_and_tags_existing_in_full_direct()
    {
        // Reserve a closed port so direct TCP connect to 127.0.0.1:<closed_port> fails
        let tmp = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let closed_port = tmp.local_addr().unwrap().port();
        drop(tmp);

        // Start a mock HTTP CONNECT proxy that accepts CONNECT requests with 200 OK
        let proxy_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let proxy_addr = proxy_listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = proxy_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    if let Ok(n) = sock.read(&mut buf).await {
                        if n > 0 {
                            let req = String::from_utf8_lossy(&buf[..n]);
                            if req.starts_with("CONNECT ") {
                                let _ = sock
                                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                                    .await;
                            }
                        }
                    }
                });
            }
        });

        let existing_rules = vec![AppGroup {
            id: "grp_existing".to_string(),
            name: "Existing".to_string(),
            category: "dev".to_string(),
            icon: None,
            enabled: true,
            is_preset: false,
            target_id: None,
            rules: vec![RuleItem {
                id: "r_cidr_loopback".to_string(),
                rule_type: RuleType::DomainExact,
                pattern: "existing.invalid".to_string(),
                action: RuleAction::Proxy,
                enabled: true,
                target_id: None,
                source: RuleSource::Manual,
                note: None,
            }],
        }];

        let captured = vec![
            CapturedConn {
                host: "127.0.0.1".to_string(),
                port: closed_port,
                is_https: true,
                process_name: Some("curl".to_string()),
                pid: None,
                src_port: None,
                parent_process: None,
                protocol: "HTTPS".to_string(),
                source: "observer".to_string(),
                resolved_ip: None,
                note: None,
                hit_count: 3,
                direct_failed: true,
                first_seen_ms: 1000,
                last_seen_ms: 2000,
            },
            CapturedConn {
                host: "existing.invalid".to_string(),
                port: 443,
                is_https: true,
                process_name: Some("browser".to_string()),
                pid: None,
                src_port: None,
                parent_process: None,
                protocol: "HTTPS".to_string(),
                source: "observer".to_string(),
                resolved_ip: None,
                note: None,
                hit_count: 5,
                direct_failed: true,
                first_seen_ms: 1000,
                last_seen_ms: 2000,
            },
        ];

        // 1. Incremental mode: existing.invalid is omitted; 127.0.0.1:<closed_port> is recommended
        let inc_results = probe_candidates_with_timeout(
            &captured,
            proxy_addr,
            &existing_rules,
            DiscoveryMode::Incremental,
            Duration::from_millis(800),
        )
        .await;
        assert_eq!(inc_results.len(), 1);
        assert_eq!(inc_results[0].host, "127.0.0.1");
        assert!(!inc_results[0].direct_ok);
        assert!(inc_results[0].proxy_ok);
        assert!(inc_results[0].recommended);
        assert!(!inc_results[0].already_in_rules);

        // 2. FullDirect mode: existing.invalid is kept and tagged already_in_rules = true
        let full_results = probe_candidates_with_timeout(
            &captured,
            proxy_addr,
            &existing_rules,
            DiscoveryMode::FullDirect,
            Duration::from_millis(800),
        )
        .await;
        assert_eq!(full_results.len(), 2);
        let existing_entry = full_results
            .iter()
            .find(|r| r.host == "existing.invalid")
            .expect("FullDirect must keep existing rule domains");
        assert!(existing_entry.already_in_rules);
        assert!(existing_entry.proxy_ok);
        assert!(existing_entry.recommended);

        let new_entry = full_results
            .iter()
            .find(|r| r.host == "127.0.0.1")
            .expect("FullDirect must include new blocked domain");
        assert!(!new_entry.already_in_rules);
        assert!(!new_entry.direct_ok);
        assert!(new_entry.proxy_ok);
        assert!(new_entry.recommended);
    }

    #[test]
    fn test_wildcard_merge_groups_multiple_subdomains_under_registrable_domain() {
        let domains = vec![
            "api.github.com".to_string(),
            "gist.github.com".to_string(),
            "raw.github.com".to_string(),
            "a.service.co.uk".to_string(),
            "b.service.co.uk".to_string(),
            "solo.example.org".to_string(),
            "1.1.1.1".to_string(),
            "8.8.8.8".to_string(),
        ];

        let suggestions = suggest_wildcard_merges(&domains);
        assert_eq!(suggestions.len(), 2);

        let gh = suggestions
            .iter()
            .find(|s| s.base_domain == "github.com")
            .expect("should group github.com subdomains");
        assert_eq!(gh.suggested_pattern, "*.github.com");
        assert_eq!(
            gh.matched_domains,
            vec!["api.github.com", "gist.github.com", "raw.github.com"]
        );

        let uk = suggestions
            .iter()
            .find(|s| s.base_domain == "service.co.uk")
            .expect("should respect multi-part suffix co.uk");
        assert_eq!(uk.suggested_pattern, "*.service.co.uk");
        assert_eq!(uk.matched_domains, vec!["a.service.co.uk", "b.service.co.uk"]);
    }

    #[tokio::test]
    async fn test_probe_direct_detects_tls_sni_reset_as_failed() {
        // Simulate a GFW SNI reset: accept TCP connection, read ClientHello, then immediately drop/close!
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 512];
                let _ = sock.read(&mut buf).await;
                drop(sock);
            }
        });

        let (ok, status, _latency, note) =
            probe_direct("127.0.0.1", port, true, Duration::from_millis(800)).await;
        assert!(!ok, "TLS reset/EOF must not be marked direct_ok");
        assert_eq!(status, ProbeStatus::TlsError);
        assert!(note.is_some());
    }
}
