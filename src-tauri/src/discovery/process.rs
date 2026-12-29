/// Best-effort lookup of the local process name owning a TCP client ephemeral port.
/// Never requires elevated privileges and never fails fatally.
pub fn lookup_process_by_local_port(local_port: u16) -> Option<String> {
    if local_port == 0 {
        return None;
    }
    lookup_platform(local_port)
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
fn lookup_platform(local_port: u16) -> Option<String> {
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
    parse_lsof_output(&stdout, local_port, std::process::id())
}

#[cfg(target_os = "windows")]
fn lookup_platform(local_port: u16) -> Option<String> {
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
    parse_tasklist_csv_name(&csv)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn lookup_platform(_local_port: u16) -> Option<String> {
    None
}

/// Parses `lsof -nP -F pcn` output to find the client process owning `local_port`
/// as its local socket endpoint (excluding `self_pid`).
#[allow(dead_code)]
pub(crate) fn parse_lsof_output(output: &str, local_port: u16, self_pid: u32) -> Option<String> {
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
                    if let Some(cmd) = current_cmd.clone() {
                        return Some(cmd);
                    }
                }
            }
            _ => {}
        }
    }

    None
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
}
