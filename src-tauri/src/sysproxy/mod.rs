#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "windows")]
pub mod windows;

use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};

pub const SNAPSHOT_FILE_NAME: &str = "sysproxy-snapshot.json";

#[derive(Debug)]
pub enum SysProxyError {
    Io(std::io::Error),
    Json(serde_json::Error),
    PermissionDenied(String),
    CommandFailed(String),
    UnsupportedPlatform(String),
}

impl fmt::Display for SysProxyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SysProxyError::Io(e) => write!(f, "sysproxy I/O error: {}", e),
            SysProxyError::Json(e) => write!(f, "sysproxy JSON error: {}", e),
            SysProxyError::PermissionDenied(msg) => {
                write!(f, "sysproxy permission denied: {}", msg)
            }
            SysProxyError::CommandFailed(msg) => write!(f, "sysproxy command failed: {}", msg),
            SysProxyError::UnsupportedPlatform(msg) => {
                write!(f, "sysproxy unsupported platform: {}", msg)
            }
        }
    }
}

impl std::error::Error for SysProxyError {}

impl From<std::io::Error> for SysProxyError {
    fn from(value: std::io::Error) -> Self {
        SysProxyError::Io(value)
    }
}

impl From<serde_json::Error> for SysProxyError {
    fn from(value: serde_json::Error) -> Self {
        SysProxyError::Json(value)
    }
}

impl Serialize for SysProxyError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SysProxyStatus {
    Inactive,
    Active { pac_url: String },
    ManualFallback { pac_url: String, reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManualProxyConflict {
    pub service_name: String,
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub socks_proxy: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ServiceProxySnapshot {
    pub service_name: String,
    pub web_proxy_enabled: bool,
    pub web_proxy_server: String,
    pub web_proxy_port: u16,
    pub secure_web_proxy_enabled: bool,
    pub secure_web_proxy_server: String,
    pub secure_web_proxy_port: u16,
    pub socks_proxy_enabled: bool,
    pub socks_proxy_server: String,
    pub socks_proxy_port: u16,
    pub auto_proxy_enabled: bool,
    pub auto_proxy_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OsProxySnapshot {
    pub platform: String,
    pub captured_at_unix: u64,
    pub services: Vec<ServiceProxySnapshot>,
}

pub trait SysProxyDriver: Send + Sync {
    fn capture_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError>;
    fn apply_pac(&self, pac_url: &str, disable_manual_proxies: bool) -> Result<(), SysProxyError>;
    fn apply_manual_proxy(
        &self,
        host: &str,
        port: u16,
        bypass: &[String],
    ) -> Result<(), SysProxyError>;
    fn refresh_pac(&self, pac_url: &str) -> Result<(), SysProxyError>;
    fn restore_snapshot(&self, snapshot: &OsProxySnapshot) -> Result<(), SysProxyError>;
    fn query_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError>;
}

#[cfg(target_os = "macos")]
pub type PlatformSysProxyDriver = macos::MacOsSysProxyDriver;

#[cfg(target_os = "windows")]
pub type PlatformSysProxyDriver = windows::WindowsSysProxyDriver;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[derive(Debug, Default, Clone)]
pub struct UnsupportedSysProxyDriver;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl SysProxyDriver for UnsupportedSysProxyDriver {
    fn capture_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError> {
        Err(SysProxyError::UnsupportedPlatform(
            std::env::consts::OS.to_string(),
        ))
    }

    fn apply_pac(&self, _pac_url: &str, _disable_manual_proxies: bool) -> Result<(), SysProxyError> {
        Err(SysProxyError::UnsupportedPlatform(
            std::env::consts::OS.to_string(),
        ))
    }

    fn apply_manual_proxy(
        &self,
        _host: &str,
        _port: u16,
        _bypass: &[String],
    ) -> Result<(), SysProxyError> {
        Err(SysProxyError::UnsupportedPlatform(
            std::env::consts::OS.to_string(),
        ))
    }

    fn refresh_pac(&self, _pac_url: &str) -> Result<(), SysProxyError> {
        Err(SysProxyError::UnsupportedPlatform(
            std::env::consts::OS.to_string(),
        ))
    }

    fn restore_snapshot(&self, _snapshot: &OsProxySnapshot) -> Result<(), SysProxyError> {
        Err(SysProxyError::UnsupportedPlatform(
            std::env::consts::OS.to_string(),
        ))
    }

    fn query_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError> {
        Ok(None)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub type PlatformSysProxyDriver = UnsupportedSysProxyDriver;

pub struct SysProxyManager<D: SysProxyDriver> {
    driver: D,
    state_dir: PathBuf,
    status: SysProxyStatus,
}

impl SysProxyManager<PlatformSysProxyDriver> {
    pub fn new_platform(state_dir: PathBuf) -> Self {
        Self::new(PlatformSysProxyDriver::default(), state_dir)
    }
}

impl<D: SysProxyDriver> SysProxyManager<D> {
    pub fn new(driver: D, state_dir: impl Into<PathBuf>) -> Self {
        Self {
            driver,
            state_dir: state_dir.into(),
            status: SysProxyStatus::Inactive,
        }
    }

    pub fn snapshot_path(&self) -> PathBuf {
        self.state_dir.join(SNAPSHOT_FILE_NAME)
    }

    pub fn state_dir(&self) -> &Path {
        &self.state_dir
    }

    pub fn status(&self) -> &SysProxyStatus {
        &self.status
    }

    pub fn driver(&self) -> &D {
        &self.driver
    }

    fn write_snapshot(&self, snapshot: &OsProxySnapshot) -> Result<(), SysProxyError> {
        std::fs::create_dir_all(&self.state_dir)?;
        let target = self.snapshot_path();
        let tmp = self.state_dir.join(format!("{}.tmp", SNAPSHOT_FILE_NAME));
        let json = serde_json::to_string_pretty(snapshot)?;
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &target)?;
        Ok(())
    }

    fn read_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError> {
        let content = std::fs::read_to_string(self.snapshot_path())?;
        let snapshot: OsProxySnapshot = serde_json::from_str(&content)?;
        Ok(snapshot)
    }

    pub fn enable_pac(&mut self, pac_url: &str) -> Result<SysProxyStatus, SysProxyError> {
        let snapshot_path = self.snapshot_path();
        let mut captured_snapshot: Option<OsProxySnapshot> = None;

        if !snapshot_path.exists() {
            let snapshot = match self.driver.capture_snapshot() {
                Ok(snap) => snap,
                Err(SysProxyError::PermissionDenied(reason)) => {
                    self.status = SysProxyStatus::ManualFallback {
                        pac_url: pac_url.to_string(),
                        reason,
                    };
                    return Ok(self.status.clone());
                }
                Err(err) => return Err(err),
            };
            self.write_snapshot(&snapshot)?;
            captured_snapshot = Some(snapshot);
        }

        match self.driver.apply_pac(pac_url, true) {
            Ok(()) => {
                self.status = SysProxyStatus::Active {
                    pac_url: pac_url.to_string(),
                };
                Ok(self.status.clone())
            }
            Err(SysProxyError::PermissionDenied(reason)) => {
                if let Some(snapshot) = captured_snapshot {
                    let _ = self.driver.restore_snapshot(&snapshot);
                    let _ = std::fs::remove_file(&snapshot_path);
                }
                self.status = SysProxyStatus::ManualFallback {
                    pac_url: pac_url.to_string(),
                    reason,
                };
                Ok(self.status.clone())
            }
            Err(err) => {
                if let Some(snapshot) = captured_snapshot {
                    if self.driver.restore_snapshot(&snapshot).is_ok() {
                        let _ = std::fs::remove_file(&snapshot_path);
                    }
                }
                Err(err)
            }
        }
    }

    pub fn enable_manual_proxy(
        &mut self,
        host: &str,
        port: u16,
        bypass: &[String],
    ) -> Result<SysProxyStatus, SysProxyError> {
        let snapshot_path = self.snapshot_path();
        let mut captured_snapshot: Option<OsProxySnapshot> = None;
        let endpoint_label = format!("http://{host}:{port}");

        if !snapshot_path.exists() {
            let snapshot = match self.driver.capture_snapshot() {
                Ok(snap) => snap,
                Err(SysProxyError::PermissionDenied(reason)) => {
                    self.status = SysProxyStatus::ManualFallback {
                        pac_url: endpoint_label,
                        reason,
                    };
                    return Ok(self.status.clone());
                }
                Err(err) => return Err(err),
            };
            self.write_snapshot(&snapshot)?;
            captured_snapshot = Some(snapshot);
        }

        match self.driver.apply_manual_proxy(host, port, bypass) {
            Ok(()) => {
                self.status = SysProxyStatus::Active {
                    pac_url: endpoint_label,
                };
                Ok(self.status.clone())
            }
            Err(SysProxyError::PermissionDenied(reason)) => {
                if let Some(snapshot) = captured_snapshot {
                    let _ = self.driver.restore_snapshot(&snapshot);
                    let _ = std::fs::remove_file(&snapshot_path);
                }
                self.status = SysProxyStatus::ManualFallback {
                    pac_url: endpoint_label,
                    reason,
                };
                Ok(self.status.clone())
            }
            Err(err) => {
                if let Some(snapshot) = captured_snapshot {
                    if self.driver.restore_snapshot(&snapshot).is_ok() {
                        let _ = std::fs::remove_file(&snapshot_path);
                    }
                }
                Err(err)
            }
        }
    }

    pub fn refresh_pac_url(&mut self, pac_url: &str) -> Result<SysProxyStatus, SysProxyError> {
        if matches!(self.status, SysProxyStatus::Inactive) {
            return Ok(SysProxyStatus::Inactive);
        }

        match self.driver.refresh_pac(pac_url) {
            Ok(()) => {
                self.status = SysProxyStatus::Active {
                    pac_url: pac_url.to_string(),
                };
                Ok(self.status.clone())
            }
            Err(SysProxyError::PermissionDenied(reason)) => {
                self.status = SysProxyStatus::ManualFallback {
                    pac_url: pac_url.to_string(),
                    reason,
                };
                Ok(self.status.clone())
            }
            Err(err) => Err(err),
        }
    }

    pub fn restore_snapshot(&mut self) -> Result<(), SysProxyError> {
        let path = self.snapshot_path();
        if !path.exists() {
            self.status = SysProxyStatus::Inactive;
            return Ok(());
        }

        let snapshot = self.read_snapshot()?;
        self.driver.restore_snapshot(&snapshot)?;
        std::fs::remove_file(&path)?;
        self.status = SysProxyStatus::Inactive;
        Ok(())
    }

    pub fn recover_if_crashed(&mut self) -> Result<bool, SysProxyError> {
        let path = self.snapshot_path();
        if !path.exists() {
            return Ok(false);
        }

        let snapshot = self.read_snapshot()?;
        self.driver.restore_snapshot(&snapshot)?;
        std::fs::remove_file(&path)?;
        self.status = SysProxyStatus::Inactive;
        Ok(true)
    }

    pub fn check_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError> {
        if !matches!(self.status, SysProxyStatus::Active { .. }) {
            return Ok(None);
        }
        self.driver.query_manual_proxy_conflict()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Debug, Clone)]
    struct MockOsState {
        service: ServiceProxySnapshot,
        fail_apply_with_permission_denied: Option<String>,
        fail_apply_midway_with_command_error: Option<String>,
        fail_restore_with_command_error: Option<String>,
        operations: Vec<String>,
    }

    #[derive(Clone)]
    struct MockSysProxyDriver {
        state: Arc<Mutex<MockOsState>>,
    }

    impl MockSysProxyDriver {
        fn new(initial: ServiceProxySnapshot) -> Self {
            Self {
                state: Arc::new(Mutex::new(MockOsState {
                    service: initial,
                    fail_apply_with_permission_denied: None,
                    fail_apply_midway_with_command_error: None,
                    fail_restore_with_command_error: None,
                    operations: Vec::new(),
                })),
            }
        }

        fn set_permission_denied(&self, reason: &str) {
            self.state.lock().unwrap().fail_apply_with_permission_denied = Some(reason.to_string());
        }

        fn set_midway_apply_failure(&self, reason: &str) {
            self.state
                .lock()
                .unwrap()
                .fail_apply_midway_with_command_error = Some(reason.to_string());
        }

        fn set_restore_failure(&self, reason: Option<&str>) {
            self.state.lock().unwrap().fail_restore_with_command_error =
                reason.map(ToString::to_string);
        }

        fn operations(&self) -> Vec<String> {
            self.state.lock().unwrap().operations.clone()
        }

        fn current_service(&self) -> ServiceProxySnapshot {
            self.state.lock().unwrap().service.clone()
        }

        fn set_external_manual_http_proxy(&self, server: &str, port: u16) {
            let mut st = self.state.lock().unwrap();
            st.service.web_proxy_enabled = true;
            st.service.web_proxy_server = server.to_string();
            st.service.web_proxy_port = port;
        }
    }

    impl SysProxyDriver for MockSysProxyDriver {
        fn capture_snapshot(&self) -> Result<OsProxySnapshot, SysProxyError> {
            let mut st = self.state.lock().unwrap();
            st.operations.push("capture_snapshot".to_string());
            Ok(OsProxySnapshot {
                platform: "mock".to_string(),
                captured_at_unix: 1_700_000_000,
                services: vec![st.service.clone()],
            })
        }

        fn apply_pac(
            &self,
            pac_url: &str,
            disable_manual_proxies: bool,
        ) -> Result<(), SysProxyError> {
            let mut st = self.state.lock().unwrap();
            st.operations.push(format!("apply_pac:{}", pac_url));
            if let Some(reason) = &st.fail_apply_with_permission_denied {
                return Err(SysProxyError::PermissionDenied(reason.clone()));
            }
            if disable_manual_proxies {
                st.service.web_proxy_enabled = false;
                st.service.secure_web_proxy_enabled = false;
                st.service.socks_proxy_enabled = false;
            }
            if let Some(reason) = &st.fail_apply_midway_with_command_error {
                // Simulate partial mutation (manual proxies disabled) before failing
                return Err(SysProxyError::CommandFailed(reason.clone()));
            }
            st.service.auto_proxy_enabled = true;
            st.service.auto_proxy_url = pac_url.to_string();
            Ok(())
        }

        fn apply_manual_proxy(
            &self,
            host: &str,
            port: u16,
            bypass: &[String],
        ) -> Result<(), SysProxyError> {
            let mut st = self.state.lock().unwrap();
            st.operations
                .push(format!("apply_manual_proxy:{host}:{port}"));
            if let Some(reason) = &st.fail_apply_with_permission_denied {
                return Err(SysProxyError::PermissionDenied(reason.clone()));
            }
            st.service.auto_proxy_enabled = false;
            st.service.auto_proxy_url.clear();
            if let Some(reason) = &st.fail_apply_midway_with_command_error {
                return Err(SysProxyError::CommandFailed(reason.clone()));
            }
            st.service.web_proxy_enabled = true;
            st.service.web_proxy_server = host.to_string();
            st.service.web_proxy_port = port;
            st.service.secure_web_proxy_enabled = true;
            st.service.secure_web_proxy_server = host.to_string();
            st.service.secure_web_proxy_port = port;
            st.service.socks_proxy_enabled = true;
            st.service.socks_proxy_server = host.to_string();
            st.service.socks_proxy_port = port;
            st.service.proxy_override = if bypass.is_empty() {
                None
            } else {
                Some(bypass.join(";"))
            };
            Ok(())
        }

        fn refresh_pac(&self, pac_url: &str) -> Result<(), SysProxyError> {
            let mut st = self.state.lock().unwrap();
            st.operations.push(format!("refresh_pac:{}", pac_url));
            if let Some(reason) = &st.fail_apply_with_permission_denied {
                return Err(SysProxyError::PermissionDenied(reason.clone()));
            }
            st.service.auto_proxy_enabled = true;
            st.service.auto_proxy_url = pac_url.to_string();
            Ok(())
        }

        fn restore_snapshot(&self, snapshot: &OsProxySnapshot) -> Result<(), SysProxyError> {
            let mut st = self.state.lock().unwrap();
            st.operations.push("restore_snapshot".to_string());
            if let Some(reason) = &st.fail_restore_with_command_error {
                return Err(SysProxyError::CommandFailed(reason.clone()));
            }
            if let Some(svc) = snapshot.services.first() {
                st.service = svc.clone();
            }
            Ok(())
        }

        fn query_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>, SysProxyError> {
            let st = self.state.lock().unwrap();
            let svc = &st.service;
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
                Ok(Some(ManualProxyConflict {
                    service_name: svc.service_name.clone(),
                    http_proxy: http,
                    https_proxy: https,
                    socks_proxy: socks,
                    reason: "Manual proxy is enabled alongside PAC".to_string(),
                }))
            } else {
                Ok(None)
            }
        }
    }

    fn temp_state_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "mei_pac_sysproxy_{}_{}_{}",
            label,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    fn sample_manual_service() -> ServiceProxySnapshot {
        ServiceProxySnapshot {
            service_name: "Wi-Fi".to_string(),
            web_proxy_enabled: true,
            web_proxy_server: "127.0.0.1".to_string(),
            web_proxy_port: 7890,
            secure_web_proxy_enabled: true,
            secure_web_proxy_server: "127.0.0.1".to_string(),
            secure_web_proxy_port: 7890,
            socks_proxy_enabled: true,
            socks_proxy_server: "127.0.0.1".to_string(),
            socks_proxy_port: 7891,
            auto_proxy_enabled: false,
            auto_proxy_url: String::new(),
            proxy_override: None,
        }
    }

    #[test]
    fn test_enable_pac_snapshots_and_disables_manual_proxy_then_restores_on_exit() {
        let dir = temp_state_dir("enable_restore");
        let initial = sample_manual_service();
        let driver = MockSysProxyDriver::new(initial.clone());
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let pac_url = "http://127.0.0.1:17890/proxy.pac?v=1";
        let status = mgr.enable_pac(pac_url).expect("enable_pac should succeed");
        assert_eq!(
            status,
            SysProxyStatus::Active {
                pac_url: pac_url.to_string()
            }
        );

        // Snapshot lockfile must exist on disk while active
        assert!(mgr.snapshot_path().exists());

        // Manual proxies disabled and PAC URL applied
        let active_svc = driver.current_service();
        assert!(!active_svc.web_proxy_enabled);
        assert!(!active_svc.secure_web_proxy_enabled);
        assert!(!active_svc.socks_proxy_enabled);
        assert!(active_svc.auto_proxy_enabled);
        assert_eq!(active_svc.auto_proxy_url, pac_url);

        // Refresh PAC URL
        let pac_url_v2 = "http://127.0.0.1:17890/proxy.pac?v=2";
        let refreshed = mgr
            .refresh_pac_url(pac_url_v2)
            .expect("refresh_pac_url should succeed");
        assert_eq!(
            refreshed,
            SysProxyStatus::Active {
                pac_url: pac_url_v2.to_string()
            }
        );
        assert_eq!(driver.current_service().auto_proxy_url, pac_url_v2);

        // Restore on exit: original OS proxy restored and lockfile removed
        mgr.restore_snapshot()
            .expect("restore_snapshot should succeed");
        assert_eq!(driver.current_service(), initial);
        assert!(!mgr.snapshot_path().exists());
        assert_eq!(mgr.status(), &SysProxyStatus::Inactive);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_crash_recovery_restores_snapshot() {
        let dir = temp_state_dir("crash_recovery");
        std::fs::create_dir_all(&dir).unwrap();

        let original = sample_manual_service();
        let stale_snapshot = OsProxySnapshot {
            platform: "mock".to_string(),
            captured_at_unix: 1_700_000_000,
            services: vec![original.clone()],
        };
        std::fs::write(
            dir.join(SNAPSHOT_FILE_NAME),
            serde_json::to_string_pretty(&stale_snapshot).unwrap(),
        )
        .unwrap();

        // Simulate crashed OS state where PAC was left enabled and manual proxy disabled
        let crashed_os_state = ServiceProxySnapshot {
            service_name: "Wi-Fi".to_string(),
            web_proxy_enabled: false,
            web_proxy_server: String::new(),
            web_proxy_port: 0,
            secure_web_proxy_enabled: false,
            secure_web_proxy_server: String::new(),
            secure_web_proxy_port: 0,
            socks_proxy_enabled: false,
            socks_proxy_server: String::new(),
            socks_proxy_port: 0,
            auto_proxy_enabled: true,
            auto_proxy_url: "http://127.0.0.1:17890/proxy.pac?v=99".to_string(),
            proxy_override: None,
        };
        let driver = MockSysProxyDriver::new(crashed_os_state);
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let recovered = mgr
            .recover_if_crashed()
            .expect("recover_if_crashed should succeed");
        assert!(recovered);
        assert_eq!(driver.current_service(), original);
        assert!(!mgr.snapshot_path().exists());

        // Calling again when no lockfile exists should be a no-op returning Ok(false)
        let recovered_again = mgr
            .recover_if_crashed()
            .expect("second recover_if_crashed should succeed");
        assert!(!recovered_again);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_detects_external_manual_proxy_conflict() {
        let dir = temp_state_dir("conflict");
        let driver = MockSysProxyDriver::new(sample_manual_service());
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        mgr.enable_pac("http://127.0.0.1:17890/proxy.pac?v=1")
            .expect("enable_pac should succeed");

        // No conflict immediately after enabling PAC (manual proxies disabled)
        assert_eq!(
            mgr.check_manual_proxy_conflict()
                .expect("conflict check should succeed"),
            None
        );

        // External app re-enables manual HTTP proxy
        driver.set_external_manual_http_proxy("127.0.0.1", 8888);

        let conflict = mgr
            .check_manual_proxy_conflict()
            .expect("conflict check should succeed")
            .expect("should detect manual proxy conflict");
        assert_eq!(conflict.service_name, "Wi-Fi");
        assert_eq!(conflict.http_proxy.as_deref(), Some("127.0.0.1:8888"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_macos_permission_denied_falls_back_to_manual_mode() {
        let dir = temp_state_dir("perm_denied");
        let initial = sample_manual_service();
        let driver = MockSysProxyDriver::new(initial.clone());
        driver.set_permission_denied("networksetup: authorization denied by MDM policy");
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let pac_url = "http://127.0.0.1:17890/proxy.pac?v=1";
        let status = mgr
            .enable_pac(pac_url)
            .expect("permission denied should gracefully fall back");

        assert_eq!(
            status,
            SysProxyStatus::ManualFallback {
                pac_url: pac_url.to_string(),
                reason: "networksetup: authorization denied by MDM policy".to_string(),
            }
        );
        // Snapshot lockfile must be cleaned up so we don't leave a stale lockfile
        assert!(!mgr.snapshot_path().exists());
        // Original OS proxy state must remain untouched
        assert_eq!(driver.current_service(), initial);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_enable_pac_rolls_back_and_cleans_lockfile_on_midway_apply_failure() {
        let dir = temp_state_dir("midway_rollback");
        let initial = sample_manual_service();
        let driver = MockSysProxyDriver::new(initial.clone());
        driver.set_midway_apply_failure("networksetup: failed setting auto proxy URL");
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let err = mgr
            .enable_pac("http://127.0.0.1:17890/proxy.pac?v=1")
            .expect_err("midway apply_pac failure must return Err");
        assert!(matches!(err, SysProxyError::CommandFailed(_)));

        // Rollback must have restored the original manual proxy settings and cleaned lockfile
        assert_eq!(driver.current_service(), initial);
        assert!(!mgr.snapshot_path().exists());
        assert_eq!(mgr.status(), &SysProxyStatus::Inactive);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_enable_pac_keeps_lockfile_when_midway_rollback_also_fails() {
        let dir = temp_state_dir("midway_rollback_fail");
        let initial = sample_manual_service();
        let driver = MockSysProxyDriver::new(initial.clone());
        driver.set_midway_apply_failure("networksetup: failed setting auto proxy URL");
        driver.set_restore_failure(Some("networksetup: transient error during rollback"));
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let err = mgr
            .enable_pac("http://127.0.0.1:17890/proxy.pac?v=1")
            .expect_err("midway apply_pac failure must return Err");
        assert!(matches!(err, SysProxyError::CommandFailed(_)));

        // Because rollback failed, lockfile MUST remain on disk so crash recovery can retry
        assert!(mgr.snapshot_path().exists());

        // Later recovery succeeds once driver is healthy again
        driver.set_restore_failure(None);
        let recovered = mgr
            .recover_if_crashed()
            .expect("recover_if_crashed should succeed");
        assert!(recovered);
        assert_eq!(driver.current_service(), initial);
        assert!(!mgr.snapshot_path().exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_refresh_pac_url_is_noop_when_inactive() {
        let dir = temp_state_dir("refresh_inactive");
        let initial = sample_manual_service();
        let driver = MockSysProxyDriver::new(initial.clone());
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let status = mgr
            .refresh_pac_url("http://127.0.0.1:17890/proxy.pac?v=2")
            .expect("refresh_pac_url when inactive should be a no-op");
        assert_eq!(status, SysProxyStatus::Inactive);
        assert!(driver.operations().is_empty());
        assert_eq!(driver.current_service(), initial);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_enable_manual_proxy_snapshots_and_restores_on_exit() {
        let dir = temp_state_dir("manual_proxy_restore");
        let initial = ServiceProxySnapshot {
            service_name: "Wi-Fi".to_string(),
            web_proxy_enabled: false,
            web_proxy_server: String::new(),
            web_proxy_port: 0,
            secure_web_proxy_enabled: false,
            secure_web_proxy_server: String::new(),
            secure_web_proxy_port: 0,
            socks_proxy_enabled: false,
            socks_proxy_server: String::new(),
            socks_proxy_port: 0,
            auto_proxy_enabled: true,
            auto_proxy_url: "http://127.0.0.1:17888/proxy.pac?v=1".to_string(),
            proxy_override: None,
        };
        let driver = MockSysProxyDriver::new(initial.clone());
        let mut mgr = SysProxyManager::new(driver.clone(), &dir);

        let bypass = vec!["localhost".to_string(), "127.0.0.1".to_string(), "*.local".to_string()];
        let status = mgr
            .enable_manual_proxy("127.0.0.1", 17890, &bypass)
            .expect("enable_manual_proxy should succeed");
        assert_eq!(
            status,
            SysProxyStatus::Active {
                pac_url: "http://127.0.0.1:17890".to_string()
            }
        );

        // Snapshot lockfile persisted on disk
        assert!(mgr.snapshot_path().exists());

        // Auto-proxy disabled, HTTP/HTTPS/SOCKS enabled with bypass
        let active_svc = driver.current_service();
        assert!(!active_svc.auto_proxy_enabled);
        assert!(active_svc.web_proxy_enabled);
        assert_eq!(active_svc.web_proxy_server, "127.0.0.1");
        assert_eq!(active_svc.web_proxy_port, 17890);
        assert!(active_svc.secure_web_proxy_enabled);
        assert_eq!(active_svc.secure_web_proxy_port, 17890);
        assert!(active_svc.socks_proxy_enabled);
        assert_eq!(active_svc.socks_proxy_port, 17890);
        assert_eq!(
            active_svc.proxy_override.as_deref(),
            Some("localhost;127.0.0.1;*.local")
        );

        // Restore on exit restores original OS state and deletes snapshot
        mgr.restore_snapshot()
            .expect("restore_snapshot should succeed");
        assert_eq!(driver.current_service(), initial);
        assert!(!mgr.snapshot_path().exists());
        assert_eq!(mgr.status(), &SysProxyStatus::Inactive);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
