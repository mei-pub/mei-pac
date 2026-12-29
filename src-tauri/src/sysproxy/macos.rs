use super::{
    ManualProxyConflict, OsProxySnapshot, ServiceProxySnapshot, SysProxyDriver, SysProxyError,
};
use std::collections::HashSet;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Default, Clone)]
pub struct MacOsSysProxyDriver;

impl MacOsSysProxyDriver {
    pub fn new() -> Self {
        Self
    }

    fn list_active_services(&self) -> Result<Vec<String>, SysProxyError> {
        let output = run_networksetup(&["-listallnetworkservices"])?;
        Ok(parse_network_services(&output))
    }

    fn capture_service(&self, service: &str) -> Result<ServiceProxySnapshot, SysProxyError> {
        let web_out = run_networksetup(&["-getwebproxy", service])?;
        let (web_enabled, web_server, web_port) = parse_proxy_info(&web_out);

        let secure_out = run_networksetup(&["-getsecurewebproxy", service])?;
        let (secure_enabled, secure_server, secure_port) = parse_proxy_info(&secure_out);

        let socks_out = run_networksetup(&["-getsocksfirewallproxy", service])?;
        let (socks_enabled, socks_server, socks_port) = parse_proxy_info(&socks_out);

        let auto_out = run_networksetup(&["-getautoproxyurl", service])?;
        let (auto_enabled, auto_url) = parse_auto_proxy_url(&auto_out);

        Ok(ServiceProxySnapshot {
            service_name: service.to_string(),
            web_proxy_enabled: web_enabled,
            web_proxy_server: web_server,
            web_proxy_port: web_port,
            secure_web_proxy_enabled: secure_enabled,
            secure_web_proxy_server: secure_server,
            secure_web_proxy_port: secure_port,
            socks_proxy_enabled: socks_enabled,
            socks_proxy_server: socks_server,
            socks_proxy_port: socks_port,
            auto_proxy_enabled: auto_enabled,
            auto_proxy_url: auto_url,
            proxy_override: None,
        })
    }
    fn restore_service(&self, svc: &ServiceProxySnapshot) -> Result<(), SysProxyError> {
        let service = svc.service_name.as_str();

        if svc.auto_proxy_enabled && !svc.auto_proxy_url.is_empty() {
            run_networksetup(&["-setautoproxyurl", service, &svc.auto_proxy_url])?;
            run_networksetup(&["-setautoproxystate", service, "on"])?;
        } else {
            run_networksetup(&["-setautoproxystate", service, "off"])?;
        }

        if svc.web_proxy_enabled && !svc.web_proxy_server.is_empty() && svc.web_proxy_port > 0 {
            let port = svc.web_proxy_port.to_string();
            run_networksetup(&["-setwebproxy", service, &svc.web_proxy_server, &port])?;
            run_networksetup(&["-setwebproxystate", service, "on"])?;
        } else {
            run_networksetup(&["-setwebproxystate", service, "off"])?;
        }

        if svc.secure_web_proxy_enabled
            && !svc.secure_web_proxy_server.is_empty()
            && svc.secure_web_proxy_port > 0
        {
            let port = svc.secure_web_proxy_port.to_string();
            run_networksetup(&[
                "-setsecurewebproxy",
                service,
                &svc.secure_web_proxy_server,
                &port,
            ])?;
            run_networksetup(&["-setsecurewebproxystate", service, "on"])?;
        } else {
            run_networksetup(&["-setsecurewebproxystate", service, "off"])?;
        }

        if svc.socks_proxy_enabled
            && !svc.socks_proxy_server.is_empty()
            && svc.socks_proxy_port > 0
        {
            let port = svc.socks_proxy_port.to_string();
            run_networksetup(&[
                "-setsocksfirewallproxy",
                service,
                &svc.socks_proxy_server,
                &port,
            ])?;
            run_networksetup(&["-setsocksfirewallproxystate", service, "on"])?;
        } else {
            run_networksetup(&["-setsocksfirewallproxystate", service, "off"])?;
        }

        Ok(())
    }
}

impl SysProxyDriver for MacOsSysProxyDriver {
    fn capture_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError> {
        let services = self.list_active_services()?;
        let mut snapshots = Vec::with_capacity(services.len());
        for service in services {
            snapshots.push(self.capture_service(&service)?);
        }

        let captured_at_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        Ok(OsProxySnapshot {
            platform: "macos".to_string(),
            captured_at_unix,
            services: snapshots,
        })
    }

    fn apply_pac(&self, pac_url: &str, disable_manual_proxies: bool) -> Result<(), SysProxyError> {
        let services = self.list_active_services()?;
        for service in &services {
            if disable_manual_proxies {
                run_networksetup(&["-setwebproxystate", service, "off"])?;
                run_networksetup(&["-setsecurewebproxystate", service, "off"])?;
                run_networksetup(&["-setsocksfirewallproxystate", service, "off"])?;
            }
            run_networksetup(&["-setautoproxyurl", service, pac_url])?;
            run_networksetup(&["-setautoproxystate", service, "on"])?;
        }
        Ok(())
    }

    fn apply_manual_proxy(
        &self,
        host: &str,
        port: u16,
        bypass: &[String],
    ) -> Result<(), SysProxyError> {
        let services = self.list_active_services()?;
        let port_str = port.to_string();
        for service in &services {
            run_networksetup(&["-setautoproxystate", service, "off"])?;
            run_networksetup(&["-setwebproxy", service, host, &port_str])?;
            run_networksetup(&["-setwebproxystate", service, "on"])?;
            run_networksetup(&["-setsecurewebproxy", service, host, &port_str])?;
            run_networksetup(&["-setsecurewebproxystate", service, "on"])?;
            run_networksetup(&["-setsocksfirewallproxy", service, host, &port_str])?;
            run_networksetup(&["-setsocksfirewallproxystate", service, "on"])?;

            let clean_bypass: Vec<&str> = bypass
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            if clean_bypass.is_empty() {
                run_networksetup(&["-setproxybypassdomains", service, "Empty"])?;
            } else {
                let mut args: Vec<&str> = Vec::with_capacity(2 + clean_bypass.len());
                args.push("-setproxybypassdomains");
                args.push(service.as_str());
                args.extend(clean_bypass);
                run_networksetup(&args)?;
            }
        }
        Ok(())
    }

    fn refresh_pac(&self, pac_url: &str) -> Result<(), SysProxyError> {
        self.apply_pac(pac_url, false)
    }

    fn restore_snapshot(&self, snapshot: &OsProxySnapshot) -> Result<(), SysProxyError> {
        let active_services: HashSet<String> =
            self.list_active_services()?.into_iter().collect();

        let mut errors: Vec<String> = Vec::new();
        let mut saw_permission_denied = false;

        for svc in &snapshot.services {
            if !active_services.contains(&svc.service_name) {
                continue;
            }
            if let Err(err) = self.restore_service(svc) {
                if matches!(err, SysProxyError::PermissionDenied(_)) {
                    saw_permission_denied = true;
                }
                errors.push(format!("{}: {}", svc.service_name, err));
            }
        }

        if errors.is_empty() {
            Ok(())
        } else if saw_permission_denied {
            Err(SysProxyError::PermissionDenied(errors.join("; ")))
        } else {
            Err(SysProxyError::CommandFailed(errors.join("; ")))
        }
    }

    fn query_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError> {
        let services = self.list_active_services()?;
        for service in services {
            let svc = self.capture_service(&service)?;
            let http = svc
                .web_proxy_enabled
                .then(|| format!("{}:{}", svc.web_proxy_server, svc.web_proxy_port));
            let https = svc
                .secure_web_proxy_enabled
                .then(|| format!("{}:{}", svc.secure_web_proxy_server, svc.secure_web_proxy_port));
            let socks = svc
                .socks_proxy_enabled
                .then(|| format!("{}:{}", svc.socks_proxy_server, svc.socks_proxy_port));

            if http.is_some() || https.is_some() || socks.is_some() {
                return Ok(Some(ManualProxyConflict {
                    service_name: svc.service_name,
                    http_proxy: http,
                    https_proxy: https,
                    socks_proxy: socks,
                    reason: "Manual proxy is enabled on macOS network service while PAC is active"
                        .to_string(),
                }));
            }
        }
        Ok(None)
    }
}

fn run_networksetup(args: &[&str]) -> Result<String, SysProxyError> {
    let output = Command::new("networksetup").args(args).output()?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    if !output.status.success() {
        let combined = match (stderr.trim().is_empty(), stdout.trim().is_empty()) {
            (false, false) => format!("{}; {}", stderr.trim(), stdout.trim()),
            (false, true) => stderr.trim().to_string(),
            (true, false) => stdout.trim().to_string(),
            (true, true) => format!("networksetup {:?} exited with {}", args, output.status),
        };
        if is_permission_denied_message(&combined) {
            return Err(SysProxyError::PermissionDenied(combined));
        }
        return Err(SysProxyError::CommandFailed(combined));
    }

    Ok(stdout)
}

pub(crate) fn is_permission_denied_message(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("authorization")
        || lower.contains("permission")
        || lower.contains("denied")
        || lower.contains("not permitted")
        || lower.contains("administrator")
        || lower.contains("not authorized")
        || lower.contains("privilege")
}

pub(crate) fn parse_network_services(output: &str) -> Vec<String> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && !line.starts_with("An asterisk (*)")
                && !line.starts_with('*')
        })
        .map(ToString::to_string)
        .collect()
}

pub(crate) fn parse_proxy_info(output: &str) -> (bool, String, u16) {
    let mut enabled = false;
    let mut server = String::new();
    let mut port: u16 = 0;

    for line in output.lines() {
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            let val = value.trim();
            match key {
                "Enabled" => enabled = val.eq_ignore_ascii_case("yes"),
                "Server" => {
                    if val != "(null)" {
                        server = val.to_string();
                    }
                }
                "Port" => {
                    port = val.parse::<u16>().unwrap_or(0);
                }
                _ => {}
            }
        }
    }

    (enabled, server, port)
}

pub(crate) fn parse_auto_proxy_url(output: &str) -> (bool, String) {
    let mut enabled = false;
    let mut url = String::new();

    for line in output.lines() {
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            let val = value.trim();
            match key {
                "Enabled" => enabled = val.eq_ignore_ascii_case("yes"),
                "URL" => {
                    if val != "(null)" {
                        url = val.to_string();
                    }
                }
                _ => {}
            }
        }
    }

    (enabled, url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_network_services_filters_header_and_disabled() {
        let raw = "\
An asterisk (*) denotes that a network service is disabled.
Wi-Fi
*Bluetooth PAN
Thunderbolt Bridge
";
        assert_eq!(
            parse_network_services(raw),
            vec!["Wi-Fi".to_string(), "Thunderbolt Bridge".to_string()]
        );
    }

    #[test]
    fn test_parse_proxy_info_and_auto_proxy_url() {
        let web_raw = "\
Enabled: Yes
Server: 127.0.0.1
Port: 7890
Authenticated Proxy Enabled: 0
";
        assert_eq!(
            parse_proxy_info(web_raw),
            (true, "127.0.0.1".to_string(), 7890)
        );

        let pac_raw = "\
URL: http://127.0.0.1:17890/proxy.pac?v=3
Enabled: Yes
";
        assert_eq!(
            parse_auto_proxy_url(pac_raw),
            (true, "http://127.0.0.1:17890/proxy.pac?v=3".to_string())
        );

        let empty_pac = "\
URL: (null)
Enabled: No
";
        assert_eq!(parse_auto_proxy_url(empty_pac), (false, String::new()));
    }

    #[test]
    fn test_permission_denied_classifier() {
        assert!(is_permission_denied_message(
            "** Error: The parameters were not valid. Authorization denied."
        ));
        assert!(is_permission_denied_message(
            "You need administrator privileges to modify network settings."
        ));
        assert!(!is_permission_denied_message(
            "Wi-Fi is not a recognized network service."
        ));
    }
}
