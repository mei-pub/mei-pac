use crate::discovery::process::lookup_process_by_local_port;
use crate::discovery::{DiscoveryError, DiscoveryResult};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

pub const DEFAULT_OBSERVER_PORT: u16 = 17889;
const MAX_PORT_FALLBACK_ATTEMPTS: u16 = 20;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapturedConn {
    pub host: String,
    pub port: u16,
    pub is_https: bool,
    pub process_name: Option<String>,
    pub hit_count: u64,
    pub direct_failed: bool,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
}

type CapturedStore = Arc<Mutex<BTreeMap<(String, u16), CapturedConn>>>;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn record_connection(
    store: &CapturedStore,
    host: &str,
    port: u16,
    is_https: bool,
    process_name: Option<String>,
    direct_failed: bool,
) {
    let norm_host = normalize_host(host);
    if norm_host.is_empty() {
        return;
    }
    let ts = now_ms();
    let mut guard = store
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let key = (norm_host.clone(), port);
    guard
        .entry(key)
        .and_modify(|entry| {
            entry.hit_count = entry.hit_count.saturating_add(1);
            entry.last_seen_ms = ts;
            entry.direct_failed |= direct_failed;
            entry.is_https |= is_https;
            if entry.process_name.is_none() && process_name.is_some() {
                entry.process_name = process_name.clone();
            }
        })
        .or_insert_with(|| CapturedConn {
            host: norm_host,
            port,
            is_https,
            process_name,
            hit_count: 1,
            direct_failed,
            first_seen_ms: ts,
            last_seen_ms: ts,
        });
}

fn attach_process_name(store: &CapturedStore, host: &str, port: u16, process_name: String) {
    let norm_host = normalize_host(host);
    let mut guard = store
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(entry) = guard.get_mut(&(norm_host, port)) {
        if entry.process_name.is_none() {
            entry.process_name = Some(process_name);
        }
    }
}

fn normalize_host(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

/// Parses `host:port`, `[ipv6]:port`, or `host` (falling back to `default_port`).
fn parse_host_port(authority: &str, default_port: u16) -> Option<(String, u16)> {
    let trimmed = authority.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some(rest) = trimmed.strip_prefix('[') {
        let end = rest.find(']')?;
        let host = normalize_host(&rest[..end]);
        if host.is_empty() {
            return None;
        }
        let after = &rest[end + 1..];
        let port = if after.is_empty() {
            default_port
        } else {
            let port_str = after.strip_prefix(':')?;
            port_str.parse::<u16>().ok()?
        };
        return Some((host, port));
    }

    // Bare IPv6 without brackets
    if trimmed.matches(':').count() > 1 {
        let host = normalize_host(trimmed);
        return (!host.is_empty()).then_some((host, default_port));
    }

    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            let host = normalize_host(h);
            if !host.is_empty() {
                return Some((host, port));
            }
        }
    }

    let host = normalize_host(trimmed);
    (!host.is_empty()).then_some((host, default_port))
}

fn format_dial_target(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{}]:{}", host, port)
    } else {
        format!("{}:{}", host, port)
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

async fn read_http_head(stream: &mut TcpStream) -> Option<(Vec<u8>, Vec<u8>)> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    loop {
        let read_res = tokio::time::timeout(HEADER_READ_TIMEOUT, stream.read(&mut chunk)).await;
        let n = match read_res {
            Ok(Ok(0)) => return None,
            Ok(Ok(n)) => n,
            _ => return None,
        };
        buf.extend_from_slice(&chunk[..n]);

        if let Some(header_end) = find_header_end(&buf) {
            let trailing = buf.split_off(header_end);
            return Some((buf, trailing));
        }

        if buf.len() >= MAX_HEADER_BYTES {
            return None;
        }
    }
}

enum ParsedRequest {
    Connect {
        host: String,
        port: u16,
    },
    PlainHttp {
        host: String,
        port: u16,
        rewritten_head: Vec<u8>,
    },
}

fn parse_proxy_request(head: &[u8]) -> Option<ParsedRequest> {
    let head_str = std::str::from_utf8(head).ok()?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    let version = parts.next().unwrap_or("HTTP/1.1");

    if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = parse_host_port(target, 443)?;
        return Some(ParsedRequest::Connect { host, port });
    }

    // Plain HTTP request: extract host/port from absolute-form URI or Host header
    let mut host_header_val: Option<&str> = None;
    let mut kept_headers: Vec<&str> = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("host") {
                host_header_val = Some(val.trim());
            }
            if name.eq_ignore_ascii_case("proxy-connection") {
                continue;
            }
        }
        kept_headers.push(line);
    }

    let (host, port, origin_target) = if let Ok(parsed_url) = url::Url::parse(target) {
        let h = normalize_host(parsed_url.host_str()?);
        let p = parsed_url.port_or_known_default().unwrap_or(80);
        let mut path = parsed_url.path().to_string();
        if path.is_empty() {
            path.push('/');
        }
        if let Some(q) = parsed_url.query() {
            path.push('?');
            path.push_str(q);
        }
        (h, p, path)
    } else {
        let host_hdr = host_header_val?;
        let (h, p) = parse_host_port(host_hdr, 80)?;
        (h, p, target.to_string())
    };

    let mut rewritten = format!("{} {} {}\r\n", method, origin_target, version);
    for h in kept_headers {
        rewritten.push_str(h);
        rewritten.push_str("\r\n");
    }
    rewritten.push_str("\r\n");

    Some(ParsedRequest::PlainHttp {
        host,
        port,
        rewritten_head: rewritten.into_bytes(),
    })
}

async fn handle_client(
    mut client: TcpStream,
    peer_addr: SocketAddr,
    store: CapturedStore,
    connect_timeout: Duration,
) {
    let Some((head, trailing)) = read_http_head(&mut client).await else {
        return;
    };

    let Some(parsed) = parse_proxy_request(&head) else {
        let _ = client
            .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return;
    };

    let client_port = peer_addr.port();
    // Kick off client process attribution immediately while the client TCP socket
    // is guaranteed ESTABLISHED (before upstream dial can fail and close the connection).
    let proc_task = tokio::task::spawn_blocking(move || lookup_process_by_local_port(client_port));

    match parsed {
        ParsedRequest::Connect { host, port } => {
            let dial = format_dial_target(&host, port);
            let connect_res = tokio::time::timeout(connect_timeout, TcpStream::connect(&dial)).await;
            match connect_res {
                Ok(Ok(mut upstream)) => {
                    record_connection(&store, &host, port, true, None, false);
                    spawn_attach_process(Arc::clone(&store), host.clone(), port, proc_task);

                    if client
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await
                        .is_err()
                    {
                        return;
                    }
                    if !trailing.is_empty() && upstream.write_all(&trailing).await.is_err() {
                        return;
                    }
                    // Direct TCP passthrough: zero TLS interception / zero MITM
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                }
                _ => {
                    let proc_name = await_process_name(proc_task).await;
                    record_connection(&store, &host, port, true, proc_name, true);
                    let _ = client
                        .write_all(
                            b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        )
                        .await;
                }
            }
        }
        ParsedRequest::PlainHttp {
            host,
            port,
            rewritten_head,
        } => {
            let dial = format_dial_target(&host, port);
            let connect_res = tokio::time::timeout(connect_timeout, TcpStream::connect(&dial)).await;
            match connect_res {
                Ok(Ok(mut upstream)) => {
                    record_connection(&store, &host, port, false, None, false);
                    spawn_attach_process(Arc::clone(&store), host.clone(), port, proc_task);

                    if upstream.write_all(&rewritten_head).await.is_err() {
                        return;
                    }
                    if !trailing.is_empty() && upstream.write_all(&trailing).await.is_err() {
                        return;
                    }
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                }
                _ => {
                    let proc_name = await_process_name(proc_task).await;
                    record_connection(&store, &host, port, false, proc_name, true);
                    let _ = client
                        .write_all(
                            b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        )
                        .await;
                }
            }
        }
    }
}

async fn await_process_name(
    proc_task: tokio::task::JoinHandle<Option<String>>,
) -> Option<String> {
    match tokio::time::timeout(Duration::from_millis(200), proc_task).await {
        Ok(Ok(name)) => name,
        _ => None,
    }
}

fn spawn_attach_process(
    store: CapturedStore,
    host: String,
    port: u16,
    proc_task: tokio::task::JoinHandle<Option<String>>,
) {
    tokio::spawn(async move {
        if let Some(proc_name) = await_process_name(proc_task).await {
            attach_process_name(&store, &host, port, proc_name);
        }
    });
}

async fn bind_loopback_with_fallback(preferred_port: u16) -> DiscoveryResult<TcpListener> {
    let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);

    if preferred_port == 0 {
        let addr = SocketAddr::new(loopback, 0);
        return TcpListener::bind(addr)
            .await
            .map_err(|e| DiscoveryError::BindFailed(format!("{}: {}", addr, e)));
    }

    for offset in 0..MAX_PORT_FALLBACK_ATTEMPTS {
        let Some(candidate) = preferred_port.checked_add(offset) else {
            break;
        };
        let addr = SocketAddr::new(loopback, candidate);
        match TcpListener::bind(addr).await {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => continue,
            Err(e) => return Err(DiscoveryError::BindFailed(format!("{}: {}", addr, e))),
        }
    }

    let addr = SocketAddr::new(loopback, 0);
    TcpListener::bind(addr)
        .await
        .map_err(|e| DiscoveryError::BindFailed(format!("ephemeral fallback {}: {}", addr, e)))
}

pub struct ObserverHandle {
    port: u16,
    store: CapturedStore,
    shutdown_tx: watch::Sender<bool>,
}

impl ObserverHandle {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn snapshot(&self) -> Vec<CapturedConn> {
        let guard = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.values().cloned().collect()
    }

    pub(crate) fn shutdown_sender(&self) -> watch::Sender<bool> {
        self.shutdown_tx.clone()
    }

    pub fn signal_shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    pub fn stop(self) -> Vec<CapturedConn> {
        self.signal_shutdown();
        self.snapshot()
    }
}

impl Drop for ObserverHandle {
    fn drop(&mut self) {
        let _ = self.shutdown_tx.send(true);
    }
}

pub struct ObserverServer;

impl ObserverServer {
    pub async fn start(
        preferred_port: u16,
        connect_timeout: Duration,
    ) -> DiscoveryResult<ObserverHandle> {
        let listener = bind_loopback_with_fallback(preferred_port).await?;
        let actual_port = listener.local_addr()?.port();
        let store: CapturedStore = Arc::new(Mutex::new(BTreeMap::new()));
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let accept_store = Arc::clone(&store);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((stream, peer_addr)) => {
                                let conn_store = Arc::clone(&accept_store);
                                tokio::spawn(handle_client(stream, peer_addr, conn_store, connect_timeout));
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        Ok(ObserverHandle {
            port: actual_port,
            store,
            shutdown_tx,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[tokio::test]
    async fn test_observer_captures_connect_host_and_relays_direct_without_tls_mitm() {
        // Spin up a local echo TCP server (simulates an opaque TLS/TCP upstream)
        let echo_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let echo_port = echo_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = echo_listener.accept().await {
                let mut buf = [0u8; 1024];
                if let Ok(n) = sock.read(&mut buf).await {
                    if n > 0 {
                        let _ = sock.write_all(&buf[..n]).await;
                    }
                }
            }
        });

        let observer = ObserverServer::start(0, Duration::from_secs(2))
            .await
            .expect("observer should start");
        let obs_port = observer.port();

        let mut client = TcpStream::connect(("127.0.0.1", obs_port))
            .await
            .expect("should connect to observer");

        let connect_req = format!(
            "CONNECT 127.0.0.1:{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
            echo_port, echo_port
        );
        client.write_all(connect_req.as_bytes()).await.unwrap();

        // Read HTTP 200 Connection Established response
        let mut resp_buf = [0u8; 256];
        let n = client.read(&mut resp_buf).await.unwrap();
        let resp_str = String::from_utf8_lossy(&resp_buf[..n]);
        assert!(
            resp_str.starts_with("HTTP/1.1 200"),
            "expected 200 Connection Established, got: {}",
            resp_str
        );

        // Send opaque binary payload (simulating TLS ClientHello) and verify untouched echo
        let opaque_payload = b"\x16\x03\x01\x00\x05hello";
        client.write_all(opaque_payload).await.unwrap();
        let mut echo_buf = vec![0u8; opaque_payload.len()];
        client.read_exact(&mut echo_buf).await.unwrap();
        assert_eq!(&echo_buf, opaque_payload);

        drop(client);
        let captured = observer.stop();
        let entry = captured
            .iter()
            .find(|c| c.host == "127.0.0.1" && c.port == echo_port)
            .expect("observer should capture CONNECT target");
        assert!(entry.is_https);
        assert!(!entry.direct_failed);
        assert!(entry.hit_count >= 1);
    }

    #[tokio::test]
    async fn test_observer_records_direct_failed_on_unreachable_port() {
        // Reserve a port and immediately drop the listener so connecting to it fails
        let tmp_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let closed_port = tmp_listener.local_addr().unwrap().port();
        drop(tmp_listener);

        let observer = ObserverServer::start(0, Duration::from_millis(500))
            .await
            .expect("observer should start");
        let obs_port = observer.port();

        let mut client = TcpStream::connect(("127.0.0.1", obs_port))
            .await
            .expect("should connect to observer");

        let connect_req = format!(
            "CONNECT 127.0.0.1:{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
            closed_port, closed_port
        );
        client.write_all(connect_req.as_bytes()).await.unwrap();

        let mut resp_buf = [0u8; 256];
        let n = client.read(&mut resp_buf).await.unwrap();
        let resp_str = String::from_utf8_lossy(&resp_buf[..n]);
        assert!(
            resp_str.starts_with("HTTP/1.1 502"),
            "expected 502 Bad Gateway on unreachable target, got: {}",
            resp_str
        );

        drop(client);
        let captured = observer.stop();
        let entry = captured
            .iter()
            .find(|c| c.host == "127.0.0.1" && c.port == closed_port)
            .expect("observer should record failed CONNECT target");
        assert!(entry.direct_failed);
        assert!(entry.is_https);
    }

    #[tokio::test]
    async fn test_observer_captures_plain_http_request_and_relays_direct() {
        let http_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let http_port = http_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = http_listener.accept().await {
                let mut buf = [0u8; 1024];
                if let Ok(n) = sock.read(&mut buf).await {
                    let req = String::from_utf8_lossy(&buf[..n]);
                    assert!(
                        req.starts_with("GET /hello?x=1 HTTP/1.1\r\n"),
                        "observer should rewrite absolute-form to origin-form, got: {}",
                        req
                    );
                    let _ = sock
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                        )
                        .await;
                }
            }
        });

        let observer = ObserverServer::start(0, Duration::from_secs(2))
            .await
            .expect("observer should start");

        let mut client = TcpStream::connect(("127.0.0.1", observer.port()))
            .await
            .unwrap();
        let req = format!(
            "GET http://127.0.0.1:{}/hello?x=1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nProxy-Connection: keep-alive\r\nConnection: close\r\n\r\n",
            http_port, http_port
        );
        client.write_all(req.as_bytes()).await.unwrap();

        let mut resp = String::new();
        client.read_to_string(&mut resp).await.unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.ends_with("ok"));

        let captured = observer.stop();
        let entry = captured
            .iter()
            .find(|c| c.host == "127.0.0.1" && c.port == http_port)
            .expect("observer should capture plain HTTP target");
        assert!(!entry.is_https);
        assert!(!entry.direct_failed);
    }
}
