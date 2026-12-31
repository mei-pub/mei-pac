---
title: 透明接管（TUN 按需提权 + macOS 透明扩展）与进程级规则实施计划
summary: 分 5 个独立可验证任务落地四档生效模式（PAC / 系统代理直连 / TUN 按需提权 / macOS Proxifier 风格透明代理扩展）、双授权模式切换与撤销、PROCESS-NAME 进程规则及全链路测试。
tags: [plan, tun, transparent-proxy, privilege-elevation, process-rules, macos]
updated: 2026-12-31
---

# 透明接管（TUN 按需提权 + macOS 透明扩展）与进程级规则实施计划

**Goal:** 为 MeiRoute 新增不占用系统代理的 `tun`（按需提权虚拟网卡）与 `transparent_proxy`（macOS Proxifier 风格透明代理扩展）两档生效模式，支持「临时授权（每次询问）」与「一次性授权（免密复用）」自由切换及撤销，并新增 `PROCESS-NAME` 进程级规则。

**Architecture:**
- `model/network.rs` 扩展 `NetworkTakeoverMode`（`Pac` / `SystemProxy` / `Tun` / `TransparentProxy`）与 `TunElevationMode`（`PromptEachTime` / `PersistentOnce`）；`model/rules.rs` 扩展 `RuleType::ProcessName`。
- 新增 `core_mihomo/tun_elevation.rs`（`#[cfg(feature = "core-mihomo")]`）封装 macOS 按需提权引擎：临时授权用 `osascript` + 父进程心跳守护 + stop-file 无密停止；一次性授权安装受控只读根属脚本 `/Library/Application Support/MeiRoute/tun-helper.sh` + 经 `visudo -cf` 校验的 `/etc/sudoers.d/meiroute-tun`，并支持随时撤销清理。
- `core_mihomo/config_gen.rs` 支持 `PROCESS-NAME,{pattern},{target}` 规则生成，并在 `Tun` / `TransparentProxy` 模式下保持 `MATCH,DIRECT` 白名单兜底。
- 新增 `src-tauri/macos-transparent-proxy/` Swift `NETransparentProxyProvider` 系统扩展源码与构建配置，后端提供 `get_transparent_proxy_status` 检测扩展是否已签名嵌入。
- 前端更新 `SettingsPage.tsx`（四档生效模式卡片 + TUN 授权模式切换/授权/撤销面板）、`RulesPage.tsx`（支持进程名规则）、`App.tsx` / `TrayPopover.tsx`（状态展示与一键启停）。

**Tech Stack:** Rust (Tauri v2), React 19 + TypeScript, macOS Swift (`NetworkExtension`), Mihomo

**Spec:** `docs/superpowers/specs/2026-12-31-tun-transparent-takeover-and-process-rules-design.md`

## Tasks

### Task 1: 数据模型扩展（`NetworkTakeoverMode`、`TunElevationMode`、`RuleType::ProcessName`）
- `src-tauri/src/model/network.rs`：`NetworkTakeoverMode` 新增 `Tun`、`TransparentProxy`；新增 `TunElevationMode`（默认 `PromptEachTime`）；`AppSettings` 新增 `tun_elevation_mode`（`#[serde(default)]`）。
- `src-tauri/src/model/rules.rs`：`RuleType` 新增 `ProcessName`。
- `src-tauri/src/pac/compiler.rs` & `evaluator.rs`：安全跳过 `RuleType::ProcessName`（仅内核层生效，不影响 Lite 版与 PAC）。
- `src-tauri/src/core_mihomo/config_gen.rs`：支持 `RuleType::ProcessName` 生成 `PROCESS-NAME,{pattern},{target}`，并补充单元测试。

### Task 2: macOS TUN 按需提权引擎与防断网守护 (`core_mihomo/tun_elevation.rs` & `sidecar.rs` & `state.rs`)
- 新建 `src-tauri/src/core_mihomo/tun_elevation.rs`：
  - `TunElevationStatus`（`mode`、`persistent_installed`、`tun_active`、`helper_path`、`sudoers_path`、`detail`）
  - `install_persistent_tun_helper()`：通过一次 macOS 管理员弹窗安装 `root:wheel 0755` 的 `/Library/Application Support/MeiRoute/tun-helper.sh` 和经 `visudo -cf` 校验的 `/etc/sudoers.d/meiroute-tun`。
  - `revoke_persistent_tun_helper()`：通过管理员弹窗清理 sudoers 与 helper 脚本。
  - `spawn_elevated_mihomo(...)`：根据 `TunElevationMode` 选择 `sudo -n .../tun-helper.sh`（免密）或 `osascript ... with administrator privileges`（临时弹窗），内建父进程 PID 存活监控 + `tun.stop` 文件监控，关闭或崩溃 0.5s 内自动 `SIGTERM` 清理 `utun` 与路由表。
  - `stop_elevated_mihomo(...)`：写入 `tun.stop` 信号文件等待进程优雅退出（无需二次输密码）。
- `src-tauri/src/state.rs` & `commands/core_cmds.rs`：
  - `set_sysproxy_enabled(true)` 在 `NetworkTakeoverMode::Tun` 下：先确保系统代理处于释放状态（不占用系统代理），再以提权模式启动带 `tun: enable: true` 的 Mihomo；关闭时停止提权 Mihomo 并切回普通非提权 Mihomo。
  - `set_sysproxy_enabled(true)` 在 `NetworkTakeoverMode::TransparentProxy` 下：检测 macOS 透明扩展是否已签名嵌入，未就绪时返回清晰引导错误（不触发提权）。
  - 新增 IPC 命令：`get_tun_elevation_status`、`install_tun_persistent_auth`、`revoke_tun_persistent_auth`、`get_transparent_proxy_status`。

### Task 3: macOS Proxifier 风格透明代理扩展 (`src-tauri/macos-transparent-proxy/`)
- 创建 `NETransparentProxyProvider` Swift 源码、Entitlements、Info.plist 与签名打包脚本，支持将 TCP/UDP 流量透明转发至 `127.0.0.1:17890`。

### Task 4: 前端 UI 联动（设置页四档生效模式、双授权切换与撤销、进程规则管理）
- `src/types/ipc.ts`、`src/api/tauri.ts`、`src/api/mock.ts`：同步新类型与 IPC 调用。
- `src/pages/SettingsPage.tsx`：升级网络接管方式为四档卡片（Full 版显示 `PAC` / `系统代理直连` / `透明接管 TUN` / `macOS 透明代理扩展 (Proxifier 风格)`），在 TUN 区域提供「临时授权（每次询问）」与「一次性授权（免密复用）」自由切换 + 「立即授权 / 撤销一次性授权」按钮与状态展示。
- `src/pages/RulesPage.tsx`：规则类型下拉框增加「进程名 (PROCESS-NAME)」支持。
- `src/App.tsx`、`src/components/TrayPopover.tsx`：支持 `tun` / `transparent_proxy` 模式文案与状态同步。

### Task 5: 全量双版本测试、索引同步与本地重装重启
- `node scripts/sync-agent-index.mjs`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`
- `npm run typecheck && npm run build`
- 重新编译安装 `/Applications/MeiRoute.app` 并重启验证。
