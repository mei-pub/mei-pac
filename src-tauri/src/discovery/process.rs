/// Best-effort lookup of the local process name owning a TCP client ephemeral port.
/// Never requires elevated privileges and never fails fatally.
pub fn lookup_process_by_local_port(local_port: u16) -> Option<String> {
    if local_port == 0 {
        return None;
    }
    lookup_platform(local_port)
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
}
