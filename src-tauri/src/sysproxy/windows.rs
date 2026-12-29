use super::{
    ManualProxyConflict, OsProxySnapshot, ServiceProxySnapshot, SysProxyDriver, SysProxyError,
};
use std::io::ErrorKind;
use std::time::{SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Networking::WinInet::{
    InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

const INTERNET_SETTINGS_PATH: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const SERVICE_NAME: &str = "Internet Settings";

#[derive(Debug, Default, Clone)]
pub struct WindowsSysProxyDriver;

impl WindowsSysProxyDriver {
    pub fn new() -> Self {
        Self
    }

    fn open_read(&self) -> Result<RegKey, SysProxyError> {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(INTERNET_SETTINGS_PATH, KEY_READ)
            .map_err(map_winreg_error)
    }

    fn open_write(&self) -> Result<RegKey, SysProxyError> {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(INTERNET_SETTINGS_PATH, KEY_READ | KEY_WRITE)
            .map_err(map_winreg_error)
    }
}

impl SysProxyDriver for WindowsSysProxyDriver {
    fn capture_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError> {
        let key = self.open_read()?;
        let proxy_enable: u32 = key.get_value("ProxyEnable").unwrap_or(0);
        let proxy_server: String = key.get_value("ProxyServer").unwrap_or_default();
        let proxy_override: Option<String> = key.get_value("ProxyOverride").ok();
        let auto_config_url: String = key.get_value("AutoConfigURL").unwrap_or_default();

        let captured_at_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let service = ServiceProxySnapshot {
            service_name: SERVICE_NAME.to_string(),
            web_proxy_enabled: proxy_enable != 0,
            web_proxy_server: proxy_server,
            web_proxy_port: 0,
            secure_web_proxy_enabled: false,
            secure_web_proxy_server: String::new(),
            secure_web_proxy_port: 0,
            socks_proxy_enabled: false,
            socks_proxy_server: String::new(),
            socks_proxy_port: 0,
            auto_proxy_enabled: !auto_config_url.is_empty(),
            auto_proxy_url: auto_config_url,
            proxy_override,
        };

        Ok(OsProxySnapshot {
            platform: "windows".to_string(),
            captured_at_unix,
            services: vec![service],
        })
    }

    fn apply_pac(&self, pac_url: &str, disable_manual_proxies: bool) -> Result<(), SysProxyError> {
        let key = self.open_write()?;
        if disable_manual_proxies {
            key.set_value("ProxyEnable", &0u32)
                .map_err(map_winreg_error)?;
        }
        key.set_value("AutoConfigURL", &pac_url)
            .map_err(map_winreg_error)?;
        notify_wininet();
        Ok(())
    }

    fn apply_manual_proxy(
        &self,
        host: &str,
        port: u16,
        bypass: &[String],
    ) -> Result<(), SysProxyError> {
        let key = self.open_write()?;
        delete_value_if_present(&key, "AutoConfigURL")?;
        key.set_value("ProxyEnable", &1u32)
            .map_err(map_winreg_error)?;
        let server = format!("{host}:{port}");
        key.set_value("ProxyServer", &server)
            .map_err(map_winreg_error)?;
        let clean_bypass: Vec<&str> = bypass
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if clean_bypass.is_empty() {
            delete_value_if_present(&key, "ProxyOverride")?;
        } else {
            let override_str = clean_bypass.join(";");
            key.set_value("ProxyOverride", &override_str)
                .map_err(map_winreg_error)?;
        }
        notify_wininet();
        Ok(())
    }

    fn refresh_pac(&self, pac_url: &str) -> Result<(), SysProxyError> {
        self.apply_pac(pac_url, false)
    }

    fn restore_snapshot(&self, snapshot: &OsProxySnapshot) -> Result<(), SysProxyError> {
        let Some(svc) = snapshot.services.first() else {
            return Ok(());
        };
        let key = self.open_write()?;

        let proxy_enable: u32 = if svc.web_proxy_enabled { 1 } else { 0 };
        key.set_value("ProxyEnable", &proxy_enable)
            .map_err(map_winreg_error)?;

        if !svc.web_proxy_server.is_empty() {
            key.set_value("ProxyServer", &svc.web_proxy_server)
                .map_err(map_winreg_error)?;
        } else {
            delete_value_if_present(&key, "ProxyServer")?;
        }

        if let Some(override_val) = &svc.proxy_override {
            key.set_value("ProxyOverride", override_val)
                .map_err(map_winreg_error)?;
        } else {
            delete_value_if_present(&key, "ProxyOverride")?;
        }

        if svc.auto_proxy_enabled && !svc.auto_proxy_url.is_empty() {
            key.set_value("AutoConfigURL", &svc.auto_proxy_url)
                .map_err(map_winreg_error)?;
        } else {
            delete_value_if_present(&key, "AutoConfigURL")?;
        }

        notify_wininet();
        Ok(())
    }

    fn query_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError> {
        let key = self.open_read()?;
        let proxy_enable: u32 = key.get_value("ProxyEnable").unwrap_or(0);
        if proxy_enable == 0 {
            return Ok(None);
        }

        let proxy_server: String = key.get_value("ProxyServer").unwrap_or_default();
        let (http_proxy, https_proxy, socks_proxy) = parse_windows_proxy_server(&proxy_server);

        Ok(Some(ManualProxyConflict {
            service_name: SERVICE_NAME.to_string(),
            http_proxy,
            https_proxy,
            socks_proxy,
            reason: "Windows Internet Settings ProxyEnable is active alongside PAC".to_string(),
        }))
    }
}

fn map_winreg_error(err: std::io::Error) -> SysProxyError {
    if err.kind() == ErrorKind::PermissionDenied {
        SysProxyError::PermissionDenied(err.to_string())
    } else {
        SysProxyError::Io(err)
    }
}

fn delete_value_if_present(key: &RegKey, name: &str) -> Result<(), SysProxyError> {
    match key.delete_value(name) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(map_winreg_error(err)),
    }
}

fn notify_wininet() {
    // SAFETY: InternetSetOptionW with NULL handle and NULL buffer for
    // SETTINGS_CHANGED and REFRESH is the documented WinINet notification call.
    unsafe {
        InternetSetOptionW(
            std::ptr::null_mut(),
            INTERNET_OPTION_SETTINGS_CHANGED,
            std::ptr::null(),
            0,
        );
        InternetSetOptionW(
            std::ptr::null_mut(),
            INTERNET_OPTION_REFRESH,
            std::ptr::null(),
            0,
        );
    }
}

fn parse_windows_proxy_server(
    raw: &str,
) -> (Option<String>, Option<String>, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (None, None, None);
    }

    if !trimmed.contains('=') {
        return (Some(trimmed.to_string()), Some(trimmed.to_string()), None);
    }

    let mut http = None;
    let mut https = None;
    let mut socks = None;

    for part in trimmed.split(';') {
        if let Some((scheme, addr)) = part.split_once('=') {
            let addr = addr.trim();
            if addr.is_empty() {
                continue;
            }
            match scheme.trim().to_ascii_lowercase().as_str() {
                "http" => http = Some(addr.to_string()),
                "https" => https = Some(addr.to_string()),
                "socks" => socks = Some(addr.to_string()),
                _ => {}
            }
        }
    }

    (http, https, socks)
}
