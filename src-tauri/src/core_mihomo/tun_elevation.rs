use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::model::TunElevationMode;

pub const TUN_HELPER_SCRIPT: &str = "/usr/local/libexec/meiroute-tun-helper.sh";
pub const TUN_SUDOERS_FILE: &str = "/etc/sudoers.d/meiroute-tun";
pub const TUN_STOP_FILE_NAME: &str = "tun.stop";
pub const TUN_PID_FILE_NAME: &str = "tun.pid";
pub const TUN_LOG_FILE_NAME: &str = "tun.log";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TunElevationStatus {
    pub mode: TunElevationMode,
    pub persistent_installed: bool,
    pub tun_active: bool,
    pub helper_path: String,
    pub sudoers_path: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransparentProxyStatus {
    pub supported_os: bool,
    pub extension_bundled: bool,
    pub active: bool,
    pub bundle_id: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TunDnsConflictInfo {
    pub has_conflict: bool,
    pub detected_apps: Vec<String>,
    pub loopback_dns_detected: bool,
    pub reason: String,
    pub recommended_action: String,
}

pub fn tun_stop_file(work_dir: &Path) -> PathBuf {
    work_dir.join(TUN_STOP_FILE_NAME)
}

pub fn tun_pid_file(work_dir: &Path) -> PathBuf {
    work_dir.join(TUN_PID_FILE_NAME)
}

pub fn tun_log_file(work_dir: &Path) -> PathBuf {
    work_dir.join(TUN_LOG_FILE_NAME)
}

fn shell_quote(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "'\\''"))
}

fn build_helper_script_content() -> &'static str {
    r#"#!/bin/sh
set -eu
CMD="${1:-}"
case "$CMD" in
  start)
    MIHOMO_BIN="$2"
    WORK_DIR="$3"
    CONFIG_PATH="$4"
    PARENT_PID="$5"
    STOP_FILE="$6"
    PID_FILE="$7"
    LOG_FILE="$8"
    rm -f "$STOP_FILE" "$PID_FILE"
    "$MIHOMO_BIN" -d "$WORK_DIR" -f "$CONFIG_PATH" </dev/null >"$LOG_FILE" 2>&1 &
    CHILD_PID=$!
    echo "$CHILD_PID" > "$PID_FILE"
    (
      while kill -0 "$CHILD_PID" 2>/dev/null; do
        if [ -f "$STOP_FILE" ] || ! kill -0 "$PARENT_PID" 2>/dev/null; then
          kill -TERM "$CHILD_PID" 2>/dev/null || true
          sleep 1
          kill -KILL "$CHILD_PID" 2>/dev/null || true
          break
        fi
        sleep 0.5
      done
      rm -f "$PID_FILE" "$STOP_FILE"
    ) </dev/null >/dev/null 2>&1 &
    ;;
  *)
    exit 2
    ;;
esac
"#
}

#[cfg(target_os = "macos")]
fn run_macos_admin_shell(script: &str) -> Result<String, String> {
    let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
    let apple_script = format!("do shell script \"{escaped}\" with administrator privileges");
    let output = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(&apple_script)
        .output()
        .map_err(|e| format!("无法调用 macOS 管理员授权对话框: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.contains("-128") || stderr.to_lowercase().contains("user canceled") {
            return Err("用户已取消管理员授权".to_string());
        }
        return Err(if stderr.is_empty() {
            "管理员授权执行失败".to_string()
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn is_persistent_tun_auth_installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        if !Path::new(TUN_HELPER_SCRIPT).is_file() || !Path::new(TUN_SUDOERS_FILE).is_file() {
            return false;
        }
        Command::new("/usr/bin/sudo")
            .args(["-n", "-l", TUN_HELPER_SCRIPT])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

pub fn install_persistent_tun_auth() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let user = std::env::var("USER")
            .ok()
            .filter(|u| !u.trim().is_empty())
            .or_else(|| {
                Command::new("/usr/bin/id")
                    .arg("-un")
                    .output()
                    .ok()
                    .and_then(|o| String::from_utf8(o.stdout).ok())
                    .map(|s| s.trim().to_string())
            })
            .ok_or_else(|| "无法识别当前 macOS 用户名".to_string())?;

        // Validate username only contains safe characters for sudoers entry
        if !user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
        {
            return Err(format!("用户名 `{user}` 包含非法字符，无法写入 sudoers"));
        }

        let tmp_dir = std::env::temp_dir();
        let nonce = std::process::id();
        let tmp_helper = tmp_dir.join(format!("meiroute-tun-helper-{nonce}.sh"));
        let tmp_sudoers = tmp_dir.join(format!("meiroute-tun-sudoers-{nonce}"));

        std::fs::write(&tmp_helper, build_helper_script_content())
            .map_err(|e| format!("写入临时 helper 脚本失败: {e}"))?;
        let sudoers_line = format!("{user} ALL=(root) NOPASSWD: {TUN_HELPER_SCRIPT}\n");
        std::fs::write(&tmp_sudoers, sudoers_line)
            .map_err(|e| format!("写入临时 sudoers 配置失败: {e}"))?;

        let script = format!(
            "mkdir -p /usr/local/libexec /etc/sudoers.d && \
             install -o root -g wheel -m 0755 {th} {helper} && \
             install -o root -g wheel -m 0440 {ts} {sudoers} && \
             if ! /usr/sbin/visudo -cf {sudoers}; then rm -f {sudoers} {helper}; exit 1; fi",
            th = shell_quote(&tmp_helper.to_string_lossy()),
            helper = shell_quote(TUN_HELPER_SCRIPT),
            ts = shell_quote(&tmp_sudoers.to_string_lossy()),
            sudoers = shell_quote(TUN_SUDOERS_FILE),
        );

        let res = run_macos_admin_shell(&script);
        let _ = std::fs::remove_file(&tmp_helper);
        let _ = std::fs::remove_file(&tmp_sudoers);
        res?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前仅 macOS 支持一次性 TUN 授权脚本安装".to_string())
    }
}

pub fn revoke_persistent_tun_auth() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !Path::new(TUN_HELPER_SCRIPT).exists() && !Path::new(TUN_SUDOERS_FILE).exists() {
            return Ok(());
        }
        let script = format!(
            "rm -f {sudoers} {helper}",
            sudoers = shell_quote(TUN_SUDOERS_FILE),
            helper = shell_quote(TUN_HELPER_SCRIPT),
        );
        run_macos_admin_shell(&script)?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

pub fn spawn_elevated_mihomo(
    bin_path: &Path,
    work_dir: &Path,
    config_path: &Path,
    mode: TunElevationMode,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let stop_path = tun_stop_file(work_dir);
        let pid_path = tun_pid_file(work_dir);
        let log_path = tun_log_file(work_dir);
        let _ = std::fs::remove_file(&stop_path);
        let parent_pid = std::process::id().to_string();

        let bin_str = bin_path.to_string_lossy().to_string();
        let work_str = work_dir.to_string_lossy().to_string();
        let cfg_str = config_path.to_string_lossy().to_string();
        let stop_str = stop_path.to_string_lossy().to_string();
        let pid_str = pid_path.to_string_lossy().to_string();
        let log_str = log_path.to_string_lossy().to_string();

        if mode == TunElevationMode::PersistentOnce {
            if !is_persistent_tun_auth_installed() {
                install_persistent_tun_auth()?;
            }
            // Use Stdio::null() so Command::status() never blocks waiting for backgrounded
            // mihomo / watchdog grandchildren to close inherited pipe descriptors.
            let status = Command::new("/usr/bin/sudo")
                .args([
                    "-n",
                    TUN_HELPER_SCRIPT,
                    "start",
                    &bin_str,
                    &work_str,
                    &cfg_str,
                    &parent_pid,
                    &stop_str,
                    &pid_str,
                    &log_str,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map_err(|e| format!("免密拉起 TUN 内核失败: {e}"))?;

            if !status.success() {
                return Err(format!(
                    "免密拉起 TUN 内核失败（退出码 {:?}），请检查一次性授权状态",
                    status.code()
                ));
            }
            return Ok(());
        }

        // PromptEachTime: one-shot elevated launch with parent-PID + stop-file watchdog (zero system files left behind)
        let cmd = format!(
            "rm -f {stop} {pid}; \
             {bin} -d {work} -f {cfg} </dev/null >{log} 2>&1 & \
             CHILD_PID=$!; \
             echo \"$CHILD_PID\" > {pid}; \
             ( while kill -0 \"$CHILD_PID\" 2>/dev/null; do \
                 if [ -f {stop} ] || ! kill -0 {parent} 2>/dev/null; then \
                   kill -TERM \"$CHILD_PID\" 2>/dev/null || true; \
                   sleep 1; \
                   kill -KILL \"$CHILD_PID\" 2>/dev/null || true; \
                   break; \
                 fi; \
                 sleep 0.5; \
               done; \
               rm -f {pid} {stop}; \
             ) </dev/null >/dev/null 2>&1 &",
            stop = shell_quote(&stop_str),
            pid = shell_quote(&pid_str),
            bin = shell_quote(&bin_str),
            work = shell_quote(&work_str),
            cfg = shell_quote(&cfg_str),
            log = shell_quote(&log_str),
            parent = shell_quote(&parent_pid),
        );
        run_macos_admin_shell(&cmd)?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (bin_path, work_dir, config_path, mode);
        Err("当前平台暂未实现自动提权拉起 TUN，请以管理员身份运行应用".to_string())
    }
}

pub fn stop_elevated_mihomo(work_dir: &Path) {
    let stop_path = tun_stop_file(work_dir);
    let pid_path = tun_pid_file(work_dir);
    if pid_path.exists() {
        let _ = std::fs::write(&stop_path, b"stop\n");
        let deadline = Instant::now() + Duration::from_millis(2200);
        while pid_path.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = std::fs::remove_file(&stop_path);
}

pub fn build_tun_elevation_status(
    mode: TunElevationMode,
    tun_active: bool,
) -> TunElevationStatus {
    let persistent_installed = is_persistent_tun_auth_installed();
    let detail = match (mode, persistent_installed, tun_active) {
        (_, _, true) => "透明接管 (TUN) 运行中，不占用系统代理".to_string(),
        (TunElevationMode::PersistentOnce, true, false) => {
            "已完成一次性授权，下次开启 TUN 无需输入密码".to_string()
        }
        (TunElevationMode::PersistentOnce, false, false) => {
            "已选择一次性授权，点击「立即授权」或在开启 TUN 时完成一次授权即可免密".to_string()
        }
        (TunElevationMode::PromptEachTime, true, false) => {
            "当前为临时授权模式（每次询问），系统内仍存在旧的一次性授权，可随时撤销".to_string()
        }
        (TunElevationMode::PromptEachTime, false, false) => {
            "当前为临时授权模式（默认零提权，仅开启 TUN 时弹窗询问）".to_string()
        }
    };
    TunElevationStatus {
        mode,
        persistent_installed,
        tun_active,
        helper_path: TUN_HELPER_SCRIPT.to_string(),
        sudoers_path: TUN_SUDOERS_FILE.to_string(),
        detail,
    }
}

pub fn check_transparent_proxy_status() -> TransparentProxyStatus {
    let bundle_id = "com.mei.route.transparent-proxy".to_string();
    #[cfg(target_os = "macos")]
    {
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().and_then(|p| p.parent()).map(|p| p.to_path_buf()))
            .map(|contents| {
                contents
                    .join("Library")
                    .join("SystemExtensions")
                    .join("MeiRouteTransparentProxy.systemextension")
                    .exists()
            })
            .unwrap_or(false);

        let detail = if bundled {
            "已检测到 macOS 透明代理系统扩展，可在开启时向系统请求激活（不创建虚拟网卡、不占系统代理）"
                .to_string()
        } else {
            "当前构建未嵌入经 Apple Developer Portal NetworkExtension Profile 签名的系统扩展；请先用 Xcode / build-transparent-proxy.sh 签名打包，或先使用「透明接管 (TUN)」模式"
                .to_string()
        };

        TransparentProxyStatus {
            supported_os: true,
            extension_bundled: bundled,
            active: false,
            bundle_id,
            detail,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        TransparentProxyStatus {
            supported_os: false,
            extension_bundled: false,
            active: false,
            bundle_id,
            detail: "macOS 透明代理扩展仅支持 macOS 平台".to_string(),
        }
    }
}

pub fn detect_tun_dns_conflict_from_outputs(
    process_output: &str,
    dns_output: Option<&str>,
) -> TunDnsConflictInfo {
    let mut detected_apps: Vec<String> = Vec::new();
    let mut push_app = |name: &str| {
        if !detected_apps.iter().any(|existing| existing == name) {
            detected_apps.push(name.to_string());
        }
    };

    for raw_line in process_output.lines() {
        let lower = raw_line.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        if lower.contains("adguard") {
            push_app("AdGuard");
        } else if lower.contains("nextdns") {
            push_app("NextDNS");
        } else if lower.contains("cloudflarewarp") || lower.contains("warp-svc") {
            push_app("Cloudflare WARP");
        } else if lower.contains("littlesnitch") {
            push_app("Little Snitch");
        } else if lower.contains("nssurge") || lower.contains("surge-mac") {
            push_app("Surge");
        } else if lower.contains("smartdns") {
            push_app("SmartDNS");
        } else if lower.contains("mosdns") {
            push_app("MosDNS");
        } else if lower.contains("dnscrypt-proxy") {
            push_app("DNSCrypt");
        } else if lower.ends_with("/dnsmasq") || lower == "dnsmasq" || lower.contains("\"dnsmasq") {
            push_app("dnsmasq");
        }
    }

    let loopback_dns_detected = dns_output
        .map(|text| {
            text.lines().any(|line| {
                let trimmed = line.trim();
                if let Some((_, rhs)) = trimmed.split_once("nameserver[") {
                    if let Some((_, ip)) = rhs.split_once(':') {
                        let ip = ip.trim();
                        return ip.starts_with("127.") || ip == "::1";
                    }
                }
                false
            })
        })
        .unwrap_or(false);

    let has_conflict = !detected_apps.is_empty() || loopback_dns_detected;
    let (reason, recommended_action) = if !detected_apps.is_empty() {
        let joined = detected_apps.join("、");
        let extra = if loopback_dns_detected {
            "且系统 DNS 已指向本机回环代理（127.x / ::1）"
        } else {
            "可能已接管系统 DNS 或拦截外部 UDP:53"
        };
        (
            format!("检测到 {joined} 正在运行，{extra}；若同时开启「TUN DNS 劫持」，双方可能抢占 53 端口导致域名解析超时。"),
            format!("建议关闭「TUN DNS 劫持」，由 {joined} 继续处理 DNS，MeiRoute TUN 专注白名单流量分流。"),
        )
    } else if loopback_dns_detected {
        (
            "检测到系统 DNS 指向本机回环地址（127.x / ::1），本机可能已运行其他 DNS 代理服务；同时开启「TUN DNS 劫持」可能产生解析冲突。".to_string(),
            "建议关闭「TUN DNS 劫持」以与本机 DNS 代理兼容共存。".to_string(),
        )
    } else {
        (
            "未检测到与 TUN DNS 劫持冲突的本机 DNS 过滤或代理软件。".to_string(),
            "可正常保持「TUN DNS 劫持」开启。".to_string(),
        )
    };

    TunDnsConflictInfo {
        has_conflict,
        detected_apps,
        loopback_dns_detected,
        reason,
        recommended_action,
    }
}

pub fn detect_tun_dns_conflict() -> TunDnsConflictInfo {
    #[cfg(target_os = "macos")]
    {
        let ps_out = Command::new("/bin/ps")
            .args(["-Ao", "comm="])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();
        let dns_out = Command::new("/usr/sbin/scutil")
            .arg("--dns")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string());
        detect_tun_dns_conflict_from_outputs(&ps_out, dns_out.as_deref())
    }
    #[cfg(target_os = "windows")]
    {
        let tasklist_out = Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();
        detect_tun_dns_conflict_from_outputs(&tasklist_out, None)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        detect_tun_dns_conflict_from_outputs("", None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shell_quote_escapes_single_quotes() {
        assert_eq!(shell_quote("/a/b c/d"), "'/a/b c/d'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
    }

    #[test]
    fn test_helper_script_contains_watchdog_and_stop_file() {
        let script = build_helper_script_content();
        assert!(script.contains("STOP_FILE"));
        assert!(script.contains("PARENT_PID"));
        assert!(script.contains("kill -TERM"));
    }

    #[test]
    fn test_stop_elevated_mihomo_noop_when_no_pid_file() {
        let dir = std::env::temp_dir().join(format!("mei-tun-stop-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        stop_elevated_mihomo(&dir);
        assert!(!tun_stop_file(&dir).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_detect_tun_dns_conflict_detects_adguard_and_dedups() {
        let ps = "/Applications/AdGuard.app/Contents/MacOS/AdGuard\n/Library/SystemExtensions/xxx/com.adguard.mac.adguard.network-extension\n/usr/bin/zsh\n";
        let dns = "resolver #1\n  nameserver[0] : 127.0.0.1\n";
        let info = detect_tun_dns_conflict_from_outputs(ps, Some(dns));
        assert!(info.has_conflict);
        assert_eq!(info.detected_apps, vec!["AdGuard".to_string()]);
        assert!(info.loopback_dns_detected);
        assert!(info.reason.contains("AdGuard"));
    }

    #[test]
    fn test_detect_tun_dns_conflict_clean_system() {
        let ps = "/Applications/MeiRoute.app/Contents/MacOS/meiroute\n/usr/bin/zsh\n";
        let dns = "resolver #1\n  nameserver[0] : 192.168.1.1\n";
        let info = detect_tun_dns_conflict_from_outputs(ps, Some(dns));
        assert!(!info.has_conflict);
        assert!(info.detected_apps.is_empty());
        assert!(!info.loopback_dns_detected);
    }
}
