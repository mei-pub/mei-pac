---
title: 浏览器专属端口通道、插件 v2 与白盒化自动探测实施计划
summary: 分 7 个可独立验证的任务落地浏览器专属端口通道（方案 A）、macOS 友好扩展目录、浏览器插件 v2（开关/SwitchyOmega/智能分组）及白盒化自动探测重构。
tags: [plan, browser-channel, browser-extension, mihomo, discovery, whitebox-ui]
updated: 2026-12-30
---

# 浏览器专属端口通道、插件 v2 与白盒化自动探测 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地客户端「浏览器专属端口多策略通道」（含独立浏览器规则分组）、macOS 友好插件同步目录、浏览器插件 v2（总开关 + SwitchyOmega 风格手工编辑 + 智能分组匹配 + 通道内 CRUD），以及自动探测根因修复（多源采集 + 进程树子进程联动 + TLS SNI 握手探测）与科技感白盒实时可视化界面。

**Architecture:** 后端采用方案 A 将浏览器规则分组（`browser_groups`，含不可删除的 `browser_default`「浏览器默认」分组）与系统主端口规则彻底隔离；Mihomo 侧通过独立 `mixed` 监听器 `browser_port` + `AND,((IN-NAME,browser_port),...)` + `IN-NAME,browser_port,DIRECT` 实现多策略白名单分流；自动探测升级为三源融合（Observer HTTP+SOCKS5 / Mihomo `/connections` / 无提权进程树 Socket 嗅探）+ 实时边抓边测 + Tauri Event 白盒流推送。

**Tech Stack:** Rust (Tauri v2, Tokio, Axum, Mihomo Meta v1.19.10), React + TypeScript + Tailwind CSS + Lucide SVG, Chrome Extension Manifest V3 (`chrome.proxy`, `chrome.webRequest`).

**Spec:** [2026-12-30-browser-channel-and-whitebox-discovery-design.md](../specs/2026-12-30-browser-channel-and-whitebox-discovery-design.md)

## Global Constraints

- **双版本严格隔离**：所有 Mihomo 逻辑必须位于 `core_mihomo/` 或 `core_cmds.rs`，用 `#[cfg(feature = "core-mihomo")]` 隔离；每个任务完成后 Lite 与 Full 编译测试均需通过。
- **白名单优先**：浏览器专属端口末尾以 `IN-NAME,browser_port,DIRECT` 兜底；PAC 禁止 `dnsResolve()`。
- **零提权与零 MITM**：不装驱动、不解密 HTTPS，TLS 探测仅发送标准 ClientHello 检测 SNI 阻断。
- **防断网与安全**：自动探测保留硬超时自动恢复；`/api/v1/*` 严格限制 loopback；Mihomo Controller 仅绑定 `127.0.0.1` + 随机 secret。
- **无 Emoji UI 规范**：前端与插件界面使用线性 SVG 图标，不混用 Emoji。

## Review Focus

- **旧版 `state.json` 升级兼容**：缺少 `browser_groups`、`browser_proxy_port`、`browser_proxy_listen_policy` 字段时必须无报错反序列化，并自动补齐 `browser_default` 内置默认分组。
- **浏览器端口与主端口/独立端口冲突**：配置相同端口时 `generate_mihomo_config_with_options` 必须返回 `ConfigGenError::DuplicatePort`。
- **内置默认分组保护**：调用删除/修改接口不能删除 `browser_default` 分组本身，但可自由增删改其内部规则。
- **限定应用探测子进程（如 Gemini -> Antigravity）**：父进程名匹配目标应用时，子进程发起的连接即使进程名不含父应用关键字也必须被保留并标注 `parent_process`。
- **macOS 扩展目录同步权限/回退**：优先同步至 `~/Documents/MeiSmartHelper`，当 `document_dir()` 不可用或写入失败时平滑回退到 `data_dir/browser-extension`。

---

### Task 1: 后端数据模型与 Mihomo 浏览器专属端口配置生成

**Files:**
- Modify: `src-tauri/src/model/network.rs`
- Modify: `src-tauri/src/model/mod.rs`
- Modify: `src-tauri/src/core_mihomo/config_gen.rs`
- Modify: `src-tauri/src/state.rs` (加载/初始化自动确保 `browser_default` 分组存在，传递 `browser_groups` 与 `browser_proxy_port` 给 Mihomo 配置生成器)

**Interfaces:**
- Produces:
  - `ChannelKind::BrowserPort`
  - `AppSettings::{browser_proxy_port: u16, browser_proxy_listen_policy: ListenPolicy}` (default `17895`, `LoopbackOnly`)
  - `PersistedState::browser_groups: Vec<AppGroup>` + `pub const BROWSER_DEFAULT_GROUP_ID: &str = "browser_default"` + `pub fn ensure_browser_default_group(groups: &mut Vec<AppGroup>)`
  - `MihomoExtraOptions::{browser_port: u16, browser_listen: ListenPolicy, browser_groups: Vec<AppGroup>}`
  - `pub const BROWSER_LISTENER_NAME: &str = "browser_port"`

- [ ] **Step 1: 编写失败单测**
  - 在 `src-tauri/src/core_mihomo/config_gen.rs` 新增 `test_config_gen_browser_port_multi_strategy_and_isolation`：验证生成 `listeners` 中的 `browser_port`（无 `proxy` 字段）、`AND,((IN-NAME,browser_port),(DOMAIN-SUFFIX,...)),ch_<browser_ch>` 规则、`IN-NAME,browser_port,DIRECT` 兜底，以及端口冲突检测。
  - 在 `src-tauri/src/model/mod.rs` 新增 `test_persisted_state_backwards_compat_and_browser_default_group`：验证旧 JSON 反序列化补齐 `browser_proxy_port = 17895` 与 `browser_default` 分组。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo browser_port`
- [ ] **Step 3: 实现模型、默认分组保障与 Mihomo 配置生成**
  - 更新 `network.rs`、`model/mod.rs`、`config_gen.rs` 及 `state.rs` 调用点。
- [ ] **Step 4: 验证 Lite 与 Full 测试通过**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml` 和 `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`

---

### Task 2: 浏览器专属桥接 API (`/api/v1/browser/*`)、智能分组匹配与 macOS 友好扩展目录

**Files:**
- Modify: `src-tauri/src/pac/server.rs`
- Modify: `src-tauri/src/state.rs`
- Modify: `src-tauri/src/commands/pac_cmds.rs`
- Modify: `src-tauri/src/commands/core_cmds.rs` (添加 `clone_main_channels_to_browser` / `save_browser_groups` Tauri 命令)
- Modify: `src-tauri/src/lib.rs` (注册新 Tauri 命令)

**Interfaces:**
- Consumes: Task 1 的 `ChannelKind::BrowserPort`, `PersistedState::browser_groups`, `BROWSER_DEFAULT_GROUP_ID`
- Produces:
  - `BridgeHealthResponse` 新增 `browser_proxy_port: u16`, `browser_channels_count: usize`, `has_embedded_core: bool`
  - HTTP Loopback API（CORS 允许 `GET, POST, PUT, DELETE, OPTIONS`）：
    - `GET /api/v1/browser/state`
    - `POST /api/v1/browser/match-group`
    - `POST /api/v1/browser/rules`
    - `PUT /api/v1/browser/rules/{group_id}/{rule_id}`
    - `DELETE /api/v1/browser/rules/{group_id}/{rule_id}`
  - Tauri 命令：`save_browser_groups`, `clone_main_channels_to_browser`
  - macOS 扩展目录：`resolve_and_sync_extension_dir` 在 `#[cfg(target_os = "macos")]` 下优先同步到 `~/Documents/MeiSmartHelper`，失败则回退 `data_dir/browser-extension`。

- [ ] **Step 1: 编写失败单测**
  - 在 `pac/server.rs` 与 `state.rs` 新增测试：验证 `/api/v1/browser/state` 仅返回 `BrowserPort` 通道与 `browser_groups`；验证新增/修改/删除规则、保护 `browser_default` 不可被删除；验证智能匹配（已有分组同主域命中 > 预设知识库关键词匹配 > `browser_default` 兜底）。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml bridge_browser`
- [ ] **Step 3: 实现桥接路由、CRUD 逻辑、智能匹配算法与 macOS `~/Documents/MeiSmartHelper` 同步**
- [ ] **Step 4: 验证 Lite 与 Full 测试通过**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml` 和 `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`

---

### Task 3: 客户端策略通道 UI（浏览器专属端口 Tab）与扩展指南页更新

**Files:**
- Modify: `src/types/ipc.ts`
- Modify: `src/api/tauri.ts`
- Modify: `src/api/mock.ts`
- Modify: `src/pages/StrategyChannelsPage.tsx`
- Modify: `src/pages/ExtensionGuidePage.tsx`
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: Task 1 & 2 的 `ChannelKind` (`browser_port`), `AppSettings.browser_proxy_port`, `PersistedState.browser_groups`, `save_browser_groups`, `clone_main_channels_to_browser`
- Produces: `ChannelsTab = "main" | "browser" | "standalone"`，客户端「浏览器专属端口」完整管理面板（端口配置、一键复制主端口策略、多策略列表、浏览器专属规则分组管理）及 `ExtensionGuidePage` 对 `~/Documents/MeiSmartHelper` 和浏览器专属端口的指引。

- [ ] **Step 1: 更新 `src/types/ipc.ts`、`src/api/tauri.ts`、`src/api/mock.ts`**
- [ ] **Step 2: 扩展 `StrategyChannelsPage.tsx` 支持 3 Tab 及浏览器专属端口完整管理**
- [ ] **Step 3: 更新 `ExtensionGuidePage.tsx` 与 `App.tsx` 透传属性与回调**
- [ ] **Step 4: 运行前端类型检查与构建验证**
  - Run: `npm run typecheck && npm run build`

---

### Task 4: 浏览器插件 v2（总开关 + SwitchyOmega 风格编辑 + 智能分组 + 独立通道 CRUD）

**Files:**
- Modify: `browser-extension/manifest.json` (增加 `"proxy"` 权限，升级版本 `0.2.0`)
- Modify: `browser-extension/background.js` (实现 `chrome.proxy` 启停管理：开启走 `127.0.0.1:<browser_proxy_port>`、关闭走 `direct`，冷启动自动恢复状态)
- Modify: `browser-extension/popup.html`
- Modify: `browser-extension/popup.css`
- Modify: `browser-extension/popup.js`

**Interfaces:**
- Consumes: Task 2 的 `/api/v1/health` 与 `/api/v1/browser/*` 全套接口
- Produces:
  - 顶部代理总开关（启用走客户端浏览器专属端口 / 关闭浏览器直连）
  - 双 Tab 弹窗：**规则添加**（SwitchyOmega 风格条件类型 + 可手工编辑条件输入框 + `⇄` 快速切换通配/精确 + 仅限浏览器通道的情景模式下拉 + 智能预选目标分组含内置默认分组 + 当前页失败请求快速填入/批量写入）与 **规则管理**（仅浏览、搜索、编辑、启停、删除浏览器通道内的规则）。

- [ ] **Step 1: 更新 `manifest.json` 与 `background.js` 实现 `chrome.proxy` 启停控制与消息处理**
- [ ] **Step 2: 重构 `popup.html` / `popup.css` / `popup.js` 实现总开关、SwitchyOmega 风格手工编辑器、智能分组匹配与规则 CRUD Tab**
- [ ] **Step 3: 校验 JSON 与 JS 语法**
  - Run: `node -e "JSON.parse(require('fs').readFileSync('browser-extension/manifest.json','utf8'))" && node --check browser-extension/background.js && node --check browser-extension/popup.js`

---

### Task 5: 自动探测后端根因修复（多源采集 + 进程树子进程联动 + TLS SNI 探针 + 实时白盒遥测）

**Files:**
- Modify: `src-tauri/src/discovery/process.rs` (进程父子树快照 `ProcessTreeSnapshot`，支持匹配目标应用及其全部后代子进程；异步缓存避免 200ms `lsof` 超时；无提权 TCP Socket 外连快照)
- Modify: `src-tauri/src/discovery/observer.rs` (新增 SOCKS5 协议解析支持；记录协议、解析 IP、错误详情；支持实时事件回调)
- Modify: `src-tauri/src/discovery/prober.rs` (在 `probe_direct` 中对 HTTPS/443 目标发送最小 TLS ClientHello + SNI 扩展，准确检测 `ProbeStatus::TlsError` / `Reset` / `Timeout`)
- Modify: `src-tauri/src/discovery/mod.rs` (融合 Observer + Socket 进程树嗅探 + 可选 Mihomo `/connections` 轮询；维护实时白盒遥测 `Vec<LiveProbeEvent>` 并边抓边测)
- Modify: `src-tauri/src/state.rs` (在 `SystemProxy` 模式下启动探测也临时指向观察端口并在停止/超时后恢复；Full 版将 Mihomo Controller 句柄注入探测会话)
- Modify: `src-tauri/src/commands/discovery_cmds.rs` & `src-tauri/src/lib.rs` (暴露 `get_discovery_telemetry` 命令并定时发射 `discovery-telemetry` Tauri Event)

**Interfaces:**
- Produces:
  - `LiveProbeEvent` & `DiscoveryTelemetrySnapshot`
  - `ProcessTreeSnapshot::matches_app_or_descendant(&self, pid: u32, target_app: &str) -> Option<(String, Option<String>)>`
  - `build_tls_client_hello(sni_host: &str) -> Vec<u8>`
  - Tauri command `get_discovery_telemetry` + event `"discovery-telemetry"`

- [ ] **Step 1: 编写失败单测**
  - `process.rs`: `test_process_tree_matches_child_process_of_target_app`（模拟 `Gemini` -> `Antigravity` -> `language_server` 父子链，验证限定 `Gemini` 时子进程连接不被丢弃且带 `parent_process`）。
  - `prober.rs`: `test_probe_direct_detects_tls_sni_reset_as_failed`（本地监听 TCP 后在收到 ClientHello 时立即关闭/重置连接，验证 `direct_ok == false` 且状态为 `TlsError`/`Reset`）。
  - `observer.rs`: `test_observer_captures_socks5_domain_connect`（验证 SOCKS5 域名连接被正确捕获并记录 `protocol = "SOCKS5"`）。
- [ ] **Step 2: 运行测试确认失败**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml discovery::`
- [ ] **Step 3: 实现进程树、SOCKS5 观察器、TLS SNI 探针、多源融合采集与实时白盒遥测**
- [ ] **Step 4: 验证 Lite 与 Full 测试通过**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml` 和 `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`

---

### Task 6: 自动探测前端白盒化科技感 HUD 渲染 (`DiscoveryPage.tsx`)

**Files:**
- Modify: `src/types/ipc.ts` (新增 `LiveProbeEvent`, `DiscoveryTelemetrySnapshot`)
- Modify: `src/api/tauri.ts` (新增 `getDiscoveryTelemetry` + `listenDiscoveryTelemetry`)
- Modify: `src/api/mock.ts` (新增白盒探测模拟流数据)
- Create: `src/components/DiscoveryWhiteboxHud.tsx` (独立封装科技感白盒 HUD 组件：顶部扫描遥测条 + SVG 交互式进程-协议-目标拓扑流光图 + 实时白盒明细流表格，支持按进程点击筛选、按状态过滤、显示/隐藏未归属连接)
- Modify: `src/pages/DiscoveryPage.tsx` (接入实时白盒 HUD，停止探测后无缝衔接通配符合并与规则写入)

**Interfaces:**
- Consumes: Task 5 的 `get_discovery_telemetry` 与 `discovery-telemetry` 事件

- [ ] **Step 1: 更新前端类型与 API 桥接**
- [ ] **Step 2: 实现 `DiscoveryWhiteboxHud.tsx` 并集成到 `DiscoveryPage.tsx`**
- [ ] **Step 3: 运行前端类型检查与构建验证**
  - Run: `npm run typecheck && npm run build`

---

### Task 7: 全量验证与索引同步

**Files:**
- Modify: `docs/INDEX.md` (via `node scripts/sync-agent-index.mjs`)

- [ ] **Step 1: 同步渐进式索引**
  - Run: `node scripts/sync-agent-index.mjs`
- [ ] **Step 2: 全量编译与测试（Lite + Full + Frontend + Extension）**
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml`
  - Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`
  - Run: `npm run typecheck && npm run build`
  - Run: `node --check browser-extension/background.js && node --check browser-extension/popup.js`
