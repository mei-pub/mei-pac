use std::collections::HashMap;
use std::net::IpAddr;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessInfo {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProcessTreeSnapshot {
    by_pid: HashMap<u32, ProcessInfo>,
}

impl ProcessTreeSnapshot {
    pub fn from_entries(entries: Vec<ProcessInfo>) -> Self {
        let by_pid = entries.into_iter().map(|p| (p.pid, p)).collect();
        Self { by_pid }
    }

    pub fn capture() -> Self {
        capture_process_tree_platform()
    }

    pub fn get(&self, pid: u32) -> Option<&ProcessInfo> {
        self.by_pid.get(&pid)
    }

    /// Checks whether `pid` or any of its ancestors matches `target_app` (case-insensitive substring).
    /// Returns `Some((process_name, matched_ancestor_name_if_different))`.
    pub fn matches_app_or_descendant(
        &self,
        pid: u32,
        target_app: &str,
    ) -> Option<(String, Option<String>)> {
        let needle = target_app.trim().to_ascii_lowercase();
        let own = self.by_pid.get(&pid)?;
        if needle.is_empty() {
            return Some((own.name.clone(), None));
        }
        if own.name.to_ascii_lowercase().contains(&needle) {
            return Some((own.name.clone(), None));
        }

        let mut cursor = own.ppid;
        for _ in 0..16 {
            if cursor == 0 || cursor == 1 {
                break;
            }
            let Some(parent) = self.by_pid.get(&cursor) else {
                break;
            };
            if parent.name.to_ascii_lowercase().contains(&needle) {
                return Some((own.name.clone(), Some(parent.name.clone())));
            }
            if parent.ppid == cursor {
                break;
            }
            cursor = parent.ppid;
        }
        None
    }

    pub fn parent_name(&self, pid: u32) -> Option<String> {
        let info = self.by_pid.get(&pid)?;
        self.by_pid.get(&info.ppid).map(|p| p.name.clone())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedSocketConn {
    pub pid: u32,
    pub process_name: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub tcp_state: String,
}

/// Best-effort lookup of the local process (pid, name) owning a TCP client ephemeral port.
pub fn lookup_process_detail_by_local_port(local_port: u16) -> Option<(u32, String)> {
    if local_port == 0 {
        return None;
    }
    lookup_detail_platform(local_port)
}

/// Best-effort lookup of the local process name owning a TCP client ephemeral port.
/// Never requires elevated privileges and never fails fatally.
pub fn lookup_process_by_local_port(local_port: u16) -> Option<String> {
    lookup_process_detail_by_local_port(local_port).map(|(_, name)| name)
}

/// Scans active outbound non-loopback TCP sockets AND builds a local ephemeral port -> (pid, name) map
/// in a single unprivileged pass.
pub fn scan_outbound_tcp_sockets_with_ports(
    self_pid: u32,
) -> (Vec<ObservedSocketConn>, HashMap<u16, (u32, String)>) {
    scan_outbound_tcp_sockets_with_ports_platform(self_pid)
}

/// Scans active outbound non-loopback TCP sockets without elevated privileges.
pub fn scan_outbound_tcp_sockets(self_pid: u32) -> Vec<ObservedSocketConn> {
    scan_outbound_tcp_sockets_with_ports(self_pid).0
}

/// Lists deduplicated, sorted user-facing running application / process names.
/// Never requires elevated privileges and returns an empty list on failure.
pub fn list_running_apps() -> Vec<String> {
    list_running_apps_platform()
}

#[cfg(target_os = "macos")]
fn list_running_apps_platform() -> Vec<String> {
    use std::process::Command;

    let Ok(output) = Command::new("ps").args(["-eo", "comm="]).output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ps_comm_output(&stdout)
}

#[cfg(target_os = "windows")]
fn list_running_apps_platform() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let Ok(output) = Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_tasklist_csv_apps(&stdout)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn list_running_apps_platform() -> Vec<String> {
    Vec::new()
}

/// Parses `ps -eo comm=` output on macOS, filtering system daemons and extracting
/// deduplicated, sorted application / binary basenames.
#[allow(dead_code)]
pub(crate) fn parse_ps_comm_output(output: &str) -> Vec<String> {
    use std::collections::HashSet;

    const EXCLUDED_PREFIXES: &[&str] = &[
        "/usr/sbin/",
        "/sbin/",
        "/usr/libexec/",
        "/System/Library/",
        "/Library/Apple/",
    ];

    let mut seen_lower = HashSet::new();
    let mut apps = Vec::new();

    for raw_line in output.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if EXCLUDED_PREFIXES
            .iter()
            .any(|prefix| trimmed.starts_with(prefix))
        {
            continue;
        }

        let basename = trimmed
            .rsplit('/')
            .next()
            .unwrap_or(trimmed)
            .trim_start_matches('-')
            .trim();

        if basename.is_empty() || basename == "ps" || basename == "lsof" {
            continue;
        }

        let key = basename.to_ascii_lowercase();
        if seen_lower.insert(key) {
            apps.push(basename.to_string());
        }
    }

    apps.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
    apps
}

/// Parses `tasklist /FO CSV /NH` output on Windows, filtering noisy system services
/// and returning deduplicated, sorted process names.
#[allow(dead_code)]
pub(crate) fn parse_tasklist_csv_apps(csv: &str) -> Vec<String> {
    use std::collections::HashSet;

    const EXCLUDED_SYSTEM: &[&str] = &[
        "system",
        "system idle process",
        "registry",
        "smss.exe",
        "csrss.exe",
        "wininit.exe",
        "services.exe",
        "lsass.exe",
        "svchost.exe",
        "fontdrvhost.exe",
        "dwm.exe",
        "tasklist.exe",
    ];

    let mut seen_lower = HashSet::new();
    let mut apps = Vec::new();

    for line in csv.lines() {
        let Some(name) = parse_tasklist_csv_name(line) else {
            continue;
        };
        let key = name.to_ascii_lowercase();
        if EXCLUDED_SYSTEM.contains(&key.as_str()) {
            continue;
        }
        if seen_lower.insert(key) {
            apps.push(name);
        }
    }

    apps.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
    apps
}

#[cfg(target_os = "macos")]
fn capture_process_tree_platform() -> ProcessTreeSnapshot {
    use std::process::Command;

    let Ok(output) = Command::new("ps").args(["-eo", "pid=,ppid=,comm="]).output() else {
        return ProcessTreeSnapshot::default();
    };
    if !output.status.success() {
        return ProcessTreeSnapshot::default();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ps_tree_output(&stdout)
}

#[cfg(not(target_os = "macos"))]
fn capture_process_tree_platform() -> ProcessTreeSnapshot {
    ProcessTreeSnapshot::default()
}

#[allow(dead_code)]
pub(crate) fn parse_ps_tree_output(output: &str) -> ProcessTreeSnapshot {
    let mut entries = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(pid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Some(ppid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let comm_rest: String = parts.collect::<Vec<_>>().join(" ");
        let basename = comm_rest
            .rsplit('/')
            .next()
            .unwrap_or(&comm_rest)
            .trim_start_matches('-')
            .trim();
        if basename.is_empty() {
            continue;
        }
        entries.push(ProcessInfo {
            pid,
            ppid,
            name: basename.to_string(),
        });
    }
    ProcessTreeSnapshot::from_entries(entries)
}

fn is_local_or_lan_ip(host: &str) -> bool {
    let clean = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    // Filter IPv6 link-local (including macOS kernel-embedded scope id like fe80:15::...) & ULA
    if (clean.starts_with("fe80:") || clean.starts_with("fc") || clean.starts_with("fd"))
        && clean.contains(':')
    {
        return true;
    }
    if let Ok(ip) = clean.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_multicast()
            }
            IpAddr::V6(v6) => {
                let seg0 = v6.segments()[0];
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || (seg0 & 0xffc0) == 0xfe80
                    || (seg0 & 0xfe00) == 0xfc00
            }
        }
    } else {
        clean == "localhost" || clean.ends_with(".local")
    }
}

#[cfg(target_os = "macos")]
fn scan_outbound_tcp_sockets_with_ports_platform(
    self_pid: u32,
) -> (Vec<ObservedSocketConn>, HashMap<u16, (u32, String)>) {
    use std::process::Command;

    let Ok(output) = Command::new("lsof")
        .args(["-nP", "-iTCP", "-F", "pcnT"])
        .output()
    else {
        return (Vec::new(), HashMap::new());
    };
    if !output.status.success() {
        return (Vec::new(), HashMap::new());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_lsof_outbound_and_ports(&stdout, self_pid)
}

#[cfg(not(target_os = "macos"))]
fn scan_outbound_tcp_sockets_with_ports_platform(
    _self_pid: u32,
) -> (Vec<ObservedSocketConn>, HashMap<u16, (u32, String)>) {
    (Vec::new(), HashMap::new())
}

#[allow(dead_code)]
pub(crate) fn parse_lsof_outbound_tcp_sockets(output: &str, self_pid: u32) -> Vec<ObservedSocketConn> {
    parse_lsof_outbound_and_ports(output, self_pid).0
}

#[allow(dead_code)]
pub(crate) fn parse_lsof_outbound_and_ports(
    output: &str,
    self_pid: u32,
) -> (Vec<ObservedSocketConn>, HashMap<u16, (u32, String)>) {
    let mut results = Vec::new();
    let mut port_map: HashMap<u16, (u32, String)> = HashMap::new();
    let mut current_pid: Option<u32> = None;
    let mut current_cmd: Option<String> = None;
    let mut pending_remote: Option<(String, u16)> = None;

    for line in output.lines() {
        let Some(first) = line.as_bytes().first().copied() else {
            continue;
        };
        let rest = &line[1..];
        match first {
            b'p' => {
                current_pid = rest.trim().parse::<u32>().ok();
                current_cmd = None;
                pending_remote = None;
            }
            b'c' => {
                let name = rest.trim();
                if !name.is_empty() {
                    current_cmd = Some(name.to_string());
                }
            }
            b'n' => {
                pending_remote = None;
                let Some((local, remote)) = rest.split_once("->") else {
                    continue;
                };
                if let (Some(pid), Some(cmd)) = (current_pid, current_cmd.as_ref()) {
                    let lower = cmd.to_ascii_lowercase();
                    if pid != self_pid
                        && !lower.contains("mihomo")
                        && !lower.contains("mei-pac")
                        && !lower.contains("meiroute")
                    {
                        if let Some((_, local_port)) = parse_socket_endpoint(local) {
                            if local_port > 0 {
                                port_map.entry(local_port).or_insert_with(|| (pid, cmd.clone()));
                            }
                        }
                    }
                }
                if let Some((host, port)) = parse_socket_endpoint(remote) {
                    if !is_local_or_lan_ip(&host) && port > 0 {
                        pending_remote = Some((host, port));
                    }
                }
            }
            b'T' => {
                if let Some(state_str) = rest.strip_prefix("ST=") {
                    let st = state_str.trim();
                    if matches!(st, "SYN_SENT" | "ESTABLISHED" | "CLOSE_WAIT" | "FIN_WAIT_1") {
                        if let (Some(pid), Some(cmd), Some((remote_host, remote_port))) =
                            (current_pid, current_cmd.clone(), pending_remote.take())
                        {
                            let lower = cmd.to_ascii_lowercase();
                            if pid != self_pid
                                && !lower.contains("mihomo")
                                && !lower.contains("mei-pac")
                                && !lower.contains("meiroute")
                            {
                                results.push(ObservedSocketConn {
                                    pid,
                                    process_name: cmd,
                                    remote_host,
                                    remote_port,
                                    tcp_state: st.to_string(),
                                });
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (results, port_map)
}

fn parse_socket_endpoint(endpoint: &str) -> Option<(String, u16)> {
    let trimmed = endpoint.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        let end = rest.find(']')?;
        let host = rest[..end].to_string();
        let port = rest[end + 1..].strip_prefix(':')?.parse::<u16>().ok()?;
        return Some((host, port));
    }
    let (h, p) = trimmed.rsplit_once(':')?;
    let port = p.parse::<u16>().ok()?;
    Some((h.to_string(), port))
}

#[cfg(target_os = "macos")]
fn lookup_detail_platform(local_port: u16) -> Option<(u32, String)> {
    use std::process::Command;

    let output = Command::new("lsof")
        .args([
            "-nP",
            "-sTCP:ESTABLISHED",
            "-F",
            "pcn",
            &format!("-iTCP:{}", local_port),
        ])
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_lsof_detail_output(&stdout, local_port, std::process::id())
}

#[cfg(target_os = "windows")]
fn lookup_detail_platform(local_port: u16) -> Option<(u32, String)> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let netstat = Command::new("netstat")
        .args(["-ano", "-p", "tcp"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    if !netstat.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&netstat.stdout);
    let pid = parse_netstat_pid(&stdout, local_port, std::process::id())?;

    let tasklist = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {}", pid), "/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    if !tasklist.status.success() {
        return None;
    }

    let csv = String::from_utf8_lossy(&tasklist.stdout);
    let name = parse_tasklist_csv_name(&csv)?;
    Some((pid, name))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn lookup_detail_platform(_local_port: u16) -> Option<(u32, String)> {
    None
}

/// Parses `lsof -nP -F pcn` output to find the client (pid, process_name) owning `local_port`.
#[allow(dead_code)]
pub(crate) fn parse_lsof_detail_output(
    output: &str,
    local_port: u16,
    self_pid: u32,
) -> Option<(u32, String)> {
    let mut current_pid: Option<u32> = None;
    let mut current_cmd: Option<String> = None;
    let port_needle = format!(":{}->", local_port);

    for line in output.lines() {
        let Some(first) = line.as_bytes().first().copied() else {
            continue;
        };
        let rest = &line[1..];
        match first {
            b'p' => {
                current_pid = rest.trim().parse::<u32>().ok();
                current_cmd = None;
            }
            b'c' => {
                let name = rest.trim();
                if !name.is_empty() {
                    current_cmd = Some(name.to_string());
                }
            }
            b'n' => {
                if current_pid == Some(self_pid) {
                    continue;
                }
                if rest.contains(&port_needle) {
                    if let (Some(pid), Some(cmd)) = (current_pid, current_cmd.clone()) {
                        return Some((pid, cmd));
                    }
                }
            }
            _ => {}
        }
    }

    None
}

/// Parses `lsof -nP -F pcn` output to find the client process owning `local_port`
/// as its local socket endpoint (excluding `self_pid`).
#[allow(dead_code)]
pub(crate) fn parse_lsof_output(output: &str, local_port: u16, self_pid: u32) -> Option<String> {
    parse_lsof_detail_output(output, local_port, self_pid).map(|(_, cmd)| cmd)
}

/// Parses `netstat -ano -p tcp` output to find the PID whose local endpoint uses `local_port`
/// (excluding `self_pid`).
#[allow(dead_code)]
pub(crate) fn parse_netstat_pid(output: &str, local_port: u16, self_pid: u32) -> Option<u32> {
    let port_suffix = format!(":{}", local_port);
    for line in output.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        if !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let local_addr = cols[1];
        if !local_addr.ends_with(&port_suffix) {
            continue;
        }
        if let Ok(pid) = cols[4].parse::<u32>() {
            if pid != 0 && pid != self_pid {
                return Some(pid);
            }
        }
    }
    None
}

/// Parses the first CSV row from `tasklist /FO CSV /NH` (`"curl.exe","1234",...`).
#[allow(dead_code)]
pub(crate) fn parse_tasklist_csv_name(csv: &str) -> Option<String> {
    let first_line = csv.lines().find(|l| !l.trim().is_empty())?.trim();
    if !first_line.starts_with('"') {
        return None;
    }
    let after_open = &first_line[1..];
    let end = after_open.find('"')?;
    let name = after_open[..end].trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_lsof_output_skips_self_pid_and_matches_client_port() {
        let sample = "\
p1000
cmei-pac
n127.0.0.1:17889->127.0.0.1:54321
p2000
ccurl
n127.0.0.1:54321->127.0.0.1:17889
";
        assert_eq!(
            parse_lsof_output(sample, 54321, 1000).as_deref(),
            Some("curl")
        );
        assert_eq!(parse_lsof_output(sample, 9999, 1000), None);
    }

    #[test]
    fn test_parse_netstat_and_tasklist_helpers() {
        let netstat = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    127.0.0.1:17889        127.0.0.1:54321        ESTABLISHED     1000
  TCP    127.0.0.1:54321        127.0.0.1:17889        ESTABLISHED     2345
";
        assert_eq!(parse_netstat_pid(netstat, 54321, 1000), Some(2345));
        assert_eq!(
            parse_tasklist_csv_name("\"chrome.exe\",\"2345\",\"Console\",\"1\",\"45,000 K\"\r\n")
                .as_deref(),
            Some("chrome.exe")
        );
    }

    #[test]
    fn test_parse_ps_comm_and_tasklist_apps_filters_and_dedups() {
        let ps_sample = "\
/sbin/launchd
/usr/sbin/mDNSResponder
/usr/libexec/logd
/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder
/Applications/Cursor.app/Contents/MacOS/Cursor
/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
/Applications/Cursor.app/Contents/MacOS/Cursor
-zsh
   
/opt/homebrew/bin/node
";
        let apps = parse_ps_comm_output(ps_sample);
        assert_eq!(apps, vec!["Cursor", "Google Chrome", "node", "zsh"]);

        let win_sample = "\
\"System Idle Process\",\"0\",\"Services\",\"0\",\"8 K\"
\"svchost.exe\",\"812\",\"Services\",\"0\",\"12,000 K\"
\"Cursor.exe\",\"4200\",\"Console\",\"1\",\"210,000 K\"
\"chrome.exe\",\"4300\",\"Console\",\"1\",\"180,000 K\"
\"chrome.exe\",\"4310\",\"Console\",\"1\",\"90,000 K\"
";
        let win_apps = parse_tasklist_csv_apps(win_sample);
        assert_eq!(win_apps, vec!["chrome.exe", "Cursor.exe"]);
    }

    #[test]
    fn test_process_tree_matches_child_process_of_target_app() {
        let ps_tree = "\
100 1 /Applications/Gemini.app/Contents/MacOS/Gemini
200 100 /Applications/Gemini.app/Contents/Helpers/Antigravity
300 200 /Users/dev/.antigravity/language_server_macos_arm
400 1 /Applications/Safari.app/Contents/MacOS/Safari
";
        let tree = parse_ps_tree_output(ps_tree);

        // Grandchild language_server_macos_arm inherits from Gemini -> must match!
        let matched = tree.matches_app_or_descendant(300, "gemini");
        assert_eq!(
            matched,
            Some((
                "language_server_macos_arm".to_string(),
                Some("Gemini".to_string())
            ))
        );

        // Unrelated app Safari must not match
        assert_eq!(tree.matches_app_or_descendant(400, "gemini"), None);
    }

    #[test]
    fn test_parse_lsof_outbound_tcp_sockets() {
        let sample = "\
p1000
cmei-pac
n127.0.0.1:17889->127.0.0.1:54321
TST=ESTABLISHED
p2500
cAntigravity
n192.168.1.5:51234->142.250.190.46:443
TST=SYN_SENT
n192.168.1.5:51235->127.0.0.1:17890
TST=ESTABLISHED
";
        let conns = parse_lsof_outbound_tcp_sockets(sample, 1000);
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0].pid, 2500);
        assert_eq!(conns[0].process_name, "Antigravity");
        assert_eq!(conns[0].remote_host, "142.250.190.46");
        assert_eq!(conns[0].remote_port, 443);
        assert_eq!(conns[0].tcp_state, "SYN_SENT");
    }
}
