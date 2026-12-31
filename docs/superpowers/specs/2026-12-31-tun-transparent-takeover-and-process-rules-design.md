---
title: 透明接管（TUN 按需提权）与进程级规则设计
summary: 为 MeiRoute 新增不占用系统代理的透明接管（TUN）生效模式，支持「临时授权（每次询问）」与「一次性授权（免密复用）」自由切换，并新增 PROCESS-NAME 进程级分流规则。
tags: [design, tun, privilege-elevation, process-rules, transparent-proxy, mihomo]
updated: 2026-12-31
---

# 透明接管（TUN 按需提权）与进程级规则设计

## 背景与目标
用户希望在不占用 macOS 系统代理的前提下，实现类似 Proxifier 的透明分流体验（如让 `Gemini.app` / `agy` 走指定策略通道，未命中流量全部直连），同时遵守「默认关闭、不开启绝不提权」原则。

## 核心设计

### 1. 三档生效模式 (`NetworkTakeoverMode`)
在现有 `pac`、`system_proxy` 之外，新增第三档（Full 版专属）：
- `pac`：PAC 智能连接（零提权默认）
- `system_proxy`：系统代理直连（HTTP/HTTPS/SOCKS，零提权，白名单分流）
- `tun`：透明接管模式（TUN · 不占系统代理，按需提权）

行为约束：
- **默认关闭**：启动与日常使用不触发任何提权；
- **不占系统代理**：开启 `tun` 接管时，若系统代理处于接管态则先还原系统代理快照，彻底释放系统代理，仅由提权版内置 Mihomo 的 `utun` 虚拟网卡 + `MATCH,DIRECT` 白名单规则分流；
- **防断网兜底**：提权拉起的 Mihomo 通过父进程心跳守护（watchdog）运行——当用户关闭接管、退出应用或应用异常崩溃时，watchdog 在 0.5s 内自动向 Mihomo 发送 `SIGTERM` 清理虚拟网卡与路由表，**无需再次弹窗输密码**。

### 2. 双授权模式与自由切换 (`TunElevationMode`)
`AppSettings` 新增 `tun_elevation_mode`:
- `prompt_each_time`（**临时授权 · 默认**）：每次开启 TUN 时弹出一次 macOS 管理员授权框（`osascript ... with administrator privileges`），不写任何系统持久化文件；关闭/退出即彻底结束。
- `persistent_once`（**一次性授权 · 免密复用**）：首次授权时弹窗一次，将受控的只读根属脚本安装到 `/Library/Application Support/MeiRoute/tun-helper.sh`（`root:wheel 0755`），并写入经 `visudo -cf` 校验的 `/etc/sudoers.d/meiroute-tun`（仅限当前用户免密执行该单脚本）；后续开关 TUN 全程免密。
- **自由切换与撤销**：用户在「系统设置」可随时在两种授权模式间切换，且支持一键「撤销一次性授权」（自动清理 sudoers 文件与 helper 脚本，不留系统残留）。

### 3. 进程级分流规则 (`RuleType::ProcessName`)
- `RuleType` 新增 `process_name`（如 `Gemini`、`agy`、`Cursor`）。
- `config_gen.rs` 在主路由规则中生成 `PROCESS-NAME,{pattern},{target}`（支持 `Proxy` 与 `Direct`，优先级高于域名后缀规则），配合 `find-process-mode: always` 实现 Proxifier 同款按进程分流。
- PAC 编译器自动忽略 `process_name` 规则（不影响 Lite 版与 PAC 语法）。
- 前端规则管理页支持添加/编辑「进程名」规则类型，并展示进程图标/标签。

## 工程红线检查
- Lite 与 Full 严格隔离：TUN 提权逻辑全部位于 `core_mihomo/` 与 `#[cfg(feature = "core-mihomo")]` 内，Lite 版保持纯 PAC 零提权。
- 所有新增模型字段均带 `#[serde(default)]` 向后兼容。
- 必须通过 Lite + Full `cargo test` 与 `npm run typecheck && npm run build`。
