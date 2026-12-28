---
title: Mei-PAC 分阶段实现计划
summary: 覆盖 10 个独立可测任务（Tauri v2 双版本骨架、Overlay 存储、PAC 引擎、系统代理、隔离探测、Mihomo 多订阅与策略调度、UI 与 CI）的详细实现计划。
tags: [plan, roadmap, tdd, tasks]
updated: 2026-12-29
---

# Mei-PAC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建跨 macOS 与 Windows 的白名单优先 PAC 管理软件 **Mei-PAC**，同一代码库编译产出 **Lite 版**（纯 PAC 生产与生效，仅管理外部端口）与 **Full 版**（集成 Mihomo 内核，支持多订阅统一节点池、单端口多策略路由 + 按需独立直通端口、可配置监听策略）。

**Architecture:** 采用「PAC 生产层（规则与隔离式增量/全量探测）→ PAC 生效层（PAC 编译、HTTP 服务、跨平台系统代理快照/恢复）→ 代理策略层（仅 Full 版，Mihomo Sidecar + 多策略调度引擎）」三层独立解耦架构，由 Cargo feature `core-mihomo` 与 Tauri 叠加配置在编译期隔离 Lite/Full 变体。

**Tech Stack:** Tauri v2, Rust (`tokio`, `axum`, `serde`, `serde_yaml`, `reqwest`, `ipnet`, `sysinfo`), React 19 + TypeScript + Vite + Tailwind CSS v4, Mihomo (Clash.Meta) sidecar binary (Full 版).

**Spec:** [mei-pac-design.md](file:///Users/income/.gemini/antigravity/brain/cd164568-a9e7-4653-beec-860d5ed4d609/mei-pac-design.md)

---

## User Review Required

> [!IMPORTANT]
> **本地构建环境检查结果**：当前机器已安装 `node` / `npm`（位于 `/opt/homebrew/bin`），但尚未安装 Rust 工具链（`rustc` / `cargo`）。进入执行阶段前需要先安装 `rustup`（`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`）。

> [!NOTE]
> **Mihomo 二进制获取**：Full 版打包依赖对应平台的预编译 `mihomo` sidecar 二进制（不直接提交进 Git 仓库，而是在 Task 10 中提供拉取校验脚本及 GitHub Actions 自动化构建流水线，支持本地一键下载对应架构二进制）。

---

## Global Constraints

- **双版本隔离**：`cargo build` 默认产出 `Lite` 版（零 Mihomo 依赖、不含节点/订阅/策略调度代码）；`cargo build --features core-mihomo` + `tauri.full.conf.json` 产出 `Full` 版。
- **白名单优先**：未命中白名单一律返回 `DIRECT`；PAC 中禁止对域名调用同步 `dnsResolve()`。
- **零提权运行**：不安装 TUN 虚拟网卡、不装提权守护进程、不做 HTTPS MITM 解密。
- **监听策略与安全红线**：PAC HTTP 服务、Full 版主路由端口与独立直通端口均支持 `LoopbackOnly (127.0.0.1)`（默认）/ `LanAll (0.0.0.0)` / `Custom(IpAddr)`；Mihomo Controller API 始终强制仅绑定 `127.0.0.1` + 随机 secret。
- **退出与崩溃防断网**：接管系统代理前必须持久化原代理快照，正常退出自动恢复，启动时检测崩溃锁文件自愈。
- **诊断防遗忘**：临时诊断观测口内置 60 秒默认硬超时（可续时/手动停止），关闭窗口或退出时强制恢复正常 PAC。

---

## Review Focus

以下 5 类高危边界条件均已绑定到对应 Task 的自动化测试用例中：
1. **崩溃残留导致断网**：应用异常终止未恢复系统代理，下次启动检测到快照锁文件后自动恢复或重新接管（→ Task 4 `test_crash_recovery_restores_snapshot`）。
2. **局域网设备拉取 PAC 拿到 `127.0.0.1`**：PAC 服务开启局域网监听后，手机/其他设备通过 `http://192.168.1.10:17888/proxy.pac` 拉取时，返回脚本内的代理主机必须自动替换为 `192.168.1.10`（→ Task 3 `test_pac_server_rewrites_proxy_host_for_lan_request`）。
3. **多订阅同名节点冲突**：两个机场订阅都包含名为 `HK 01` 的节点，合并节点池时必须按 `sub_<id>::<name>` 严格命名空间隔离（→ Task 6 `test_multi_subscription_namespaces_duplicate_node_names`）。
4. **固定节点失效静默漂移触发风控**：「固定节点」策略锁定的节点在订阅更新后消失，默认必须阻断并上报失效告警，绝不静默切往其他节点（→ Task 8 `test_fixed_strategy_blocks_by_default_when_node_missing`）。
5. **HTTPS 路径在 PAC 测试器中假阳性**：浏览器调用 PAC 前会剥离 HTTPS 路径，`PAC 预览与测试` 必须同样剥离 `https://example.com/path?a=1` 的路径部分再匹配（→ Task 3 `test_pac_evaluator_strips_https_path_like_browsers`）。

---

## File Structure

```text
/Users/income/Codes/mei-pac/
├── package.json                          # 前端依赖与 lite/full 构建脚本
├── vite.config.ts                        # Vite + React + Tailwind 配置
├── tsconfig.json
├── index.html
├── .github/workflows/release.yml         # Mac (arm64/x64) + Win (x64) × Lite/Full 自动打包
├── scripts/
│   └── fetch-mihomo.mjs                  # 按平台架构下载并校验 mihomo sidecar 二进制
├── src/                                  # React + TypeScript 前端
│   ├── main.tsx
│   ├── App.tsx                           # 依据 hasEmbeddedCore 条件挂载 Lite/Full 路由
│   ├── types/ipc.ts                      # 前后端统一类型定义
│   ├── api/tauri.ts                      # Tauri invoke 封装
│   ├── components/
│   │   ├── Sidebar.tsx                   # Lite / Full 自适应侧边栏
│   │   └── ModeSwitchBar.tsx             # 白名单 / 全局 / 直连 顶部快捷切换
│   └── pages/
│       ├── OverviewPage.tsx              # 概览、模式、冲突提示、系统代理开关
│       ├── RulesPage.tsx                 # 内置预设(Overlay)、自定义分组、规则 CRUD
│       ├── DiscoveryPage.tsx             # 增量/全量临时诊断、批量探测、建议勾选审核
│       ├── ExternalPortsPage.tsx         # Lite 版：外部代理端口管理
│       ├── StrategyChannelsPage.tsx      # Full 版：策略通道与主端口/独立直通端口管理
│       ├── SubscriptionsPage.tsx         # Full 版：多订阅管理、流量余量、统一节点池测速
│       ├── PacTesterPage.tsx             # PAC 源码预览与浏览器等效命中测试器
│       └── SettingsPage.tsx              # 监听策略、自启、配置导入导出、诊断超时设置
└── src-tauri/                            # Rust 后端 (Tauri v2)
    ├── Cargo.toml                        # 定义 default = [] (Lite) 与 core-mihomo (Full)
    ├── tauri.conf.json                   # 基础配置 (Mei-PAC Lite)
    ├── tauri.full.conf.json              # Full 版叠加配置 (Mei-PAC + externalBin mihomo)
    ├── resources/
    │   └── presets.json                  # 离线内置常见应用预设库 (GitHub/Cursor/OpenAI 等)
    └── src/
        ├── main.rs
        ├── lib.rs                        # Tauri Builder、托盘、退出恢复钩子、IPC 注册
        ├── state.rs                      # 全局 AppState 与异步协调
        ├── model/
        │   ├── mod.rs
        │   ├── rules.rs                  # AppGroup, RuleItem, PresetOverlay, ProxyMode
        │   ├── network.rs                # ListenPolicy, ExternalPortConfig, StrategyChannel
        │   └── discovery.rs              # DiscoveryMode, CapturedConn, ProbeSuggestion
        ├── storage/
        │   ├── mod.rs                    # JSON 持久化、Overlay 合并、导入导出
        │   └── presets.rs                # 内置 presets.json 加载与版本升级 Overlay 保留
        ├── pac/
        │   ├── mod.rs
        │   ├── compiler.rs               # 白名单优先 PAC 编译器 + 诊断态 PAC 编译
        │   ├── evaluator.rs              # 纯 Rust 浏览器等效 PAC 命中测试器 (含 HTTPS 路径剥离)
        │   └── server.rs                 # Axum PAC HTTP 服务 (no-store + 局域网 Host 重写)
        ├── sysproxy/
        │   ├── mod.rs                    # SysProxySnapshot, Lockfile 崩溃恢复, 冲突检测
        │   ├── macos.rs                  # networksetup 实现 + MDM 权限受限降级
        │   └── windows.rs                # WinINet 注册表 + InternetSetOption 刷新
        ├── discovery/
        │   ├── mod.rs                    # 诊断会话状态机 + 60s 硬超时自动恢复
        │   ├── observer.rs               # 轻量 HTTP/CONNECT 观测口 (不解密 TLS, 直连透传)
        │   ├── process.rs                # 客户端临时端口 -> 本机进程名反查 (macOS/Windows)
        │   └── prober.rs                 # 并发「直连 vs 上游代理」探测器 + 泛域名归并建议
        ├── core_mihomo/                  # #[cfg(feature = "core-mihomo")] 仅 Full 版编译
        │   ├── mod.rs
        │   ├── subscription.rs           # 多 Clash YAML 订阅解析 (proxies + proxy-providers + 流量头)
        │   ├── config_gen.rs             # 运行期 Mihomo 配置生成 (单主端口多策略 + 按需独立直通端口)
        │   ├── sidecar.rs                # Mihomo 进程启停、随机密钥、健康检查、API 客户端
        │   └── scheduler.rs              # 策略调度引擎 (fixed / fastest / quota_first)
        └── commands/
            ├── mod.rs
            ├── pac_cmds.rs               # 规则、模式、PAC 预览测试、系统代理 IPC
            ├── discovery_cmds.rs         # 诊断启停、探测触发、建议写入 IPC
            └── core_cmds.rs              # #[cfg(feature = "core-mihomo")] 订阅、策略通道、测速 IPC
```

---

## Tasks

### Task 1: Project Scaffolding & Dual-Variant Build System

**Files:**
- Create: `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/App.tsx`
- Create: `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/tauri.full.conf.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`
- Create: `.github/workflows/release.yml`, `scripts/fetch-mihomo.mjs`

**Interfaces:**
- Produces: Tauri command `get_app_capabilities() -> AppCapabilities { has_embedded_core: bool, app_version: String, edition: String }`
- Produces: npm scripts `dev:lite`, `dev:full`, `build:lite`, `build:full`

- [ ] **Step 1: Verify local Rust toolchain & initialize Git repo**
  Run: `git init && rustc --version && cargo --version && node --version`
  Expected: Git repo initialized; `rustc`, `cargo`, `node` print valid versions (install `rustup` first if missing).
- [ ] **Step 2: Scaffold Tauri v2 + React/TS/Tailwind workspace with dual-variant Cargo features**
  Configure `src-tauri/Cargo.toml` with `[features] default = []` and `core-mihomo = []`; configure `tauri.conf.json` (`productName: "Mei-PAC Lite"`) and `tauri.full.conf.json` (`productName: "Mei-PAC"`, `bundle.externalBin: ["binaries/mihomo"]`).
- [ ] **Step 3: Implement `get_app_capabilities` and write feature-flag unit test**
  Test `test_capabilities_reflect_cargo_feature` asserts `has_embedded_core == cfg!(feature = "core-mihomo")`.
- [ ] **Step 4: Verify both Lite and Full Rust targets compile and pass tests**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml` and `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`
  Expected: Both PASS with 0 errors.
- [ ] **Step 5: Commit**
  `git commit -m "chore: scaffold Tauri v2 dual-variant (Lite/Full) workspace"`

---

### Task 2: Core Domain Model, Storage & Built-in App Presets (Overlay)

**Files:**
- Create: `src-tauri/src/model/mod.rs`, `src-tauri/src/model/rules.rs`, `src-tauri/src/model/network.rs`, `src-tauri/src/model/discovery.rs`
- Create: `src-tauri/src/storage/mod.rs`, `src-tauri/src/storage/presets.rs`
- Create: `src-tauri/resources/presets.json`

**Interfaces:**
- Produces: `ProxyMode` (`Whitelist | Global | Direct`), `ListenPolicy` (`LoopbackOnly | LanAll | Custom(IpAddr)`), `RuleType` (`DomainExact | DomainSuffix | IpCidr | UrlPattern`), `RuleAction` (`Proxy | Direct`), `AppGroup`, `RuleItem`, `ExternalPortConfig`, `StrategyChannel`
- Produces: `Storage::load(dir: &Path) -> Result<PersistedState>`, `Storage::save(&self, state: &PersistedState) -> Result<()>`, `merge_presets_with_overlay(presets: &[PresetGroup], overlay: &PresetOverlay) -> Vec<AppGroup>`, `export_bundle(&PersistedState) -> Result<String>`, `import_bundle(&str) -> Result<PersistedState>`

- [ ] **Step 1: Write failing unit tests for Overlay merge, ListenPolicy serialization, and import/export**
  Tests in `src-tauri/src/storage/presets.rs` and `src-tauri/src/storage/mod.rs`:
  - `test_preset_overlay_preserves_disabled_and_added_rules_across_preset_upgrade`: disabling a base preset rule and adding a discovered rule inside `preset_github` survives when the bundled preset adds a new domain in a newer version.
  - `test_listen_policy_bind_addr_resolution`: `LoopbackOnly` → `127.0.0.1`, `LanAll` → `0.0.0.0`, `Custom(192.168.1.5)` → `192.168.1.5`.
  - `test_export_import_roundtrip`: exported JSON re-imports identically.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml storage::`
  Expected: FAIL (modules not implemented).
- [ ] **Step 3: Implement domain models, `presets.json` (GitHub, Cursor, OpenAI, Claude, Google, Discord, Telegram, Steam), and `Storage` with Overlay merge**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml storage::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat: add core domain models, JSON storage, and preset overlay engine"`

---

### Task 3: PAC Compiler, Browser-Accurate Evaluator & Local PAC HTTP Server

**Files:**
- Create: `src-tauri/src/pac/mod.rs`, `src-tauri/src/pac/compiler.rs`, `src-tauri/src/pac/evaluator.rs`, `src-tauri/src/pac/server.rs`

**Interfaces:**
- Consumes: `AppGroup`, `RuleItem`, `ProxyMode`, `ListenPolicy`, `DiscoveryMode` from Task 2
- Produces:
  - `compile_pac(input: &PacCompileInput) -> String` (no `dnsResolve()` calls; supports normal `Whitelist/Global/Direct` and diagnostic `Incremental/FullDirect` modes)
  - `evaluate_url(input: &PacCompileInput, raw_url: &str) -> PacEvalResult { decision, matched_rule, normalized_url, https_path_stripped: bool }`
  - `PacServer::start(policy: ListenPolicy, port: u16, state: SharedPacState) -> Result<PacServerHandle>` (serves `/proxy.pac` with `Cache-Control: no-store, max-age=0`, dynamically rewrites proxy host from request `Host` header when accessed over LAN)

- [ ] **Step 1: Write failing tests covering compiler priority, diagnostic modes, HTTPS path stripping, and LAN Host rewriting**
  - `test_pac_compiler_whitelist_priority_and_no_dns_resolve`: verifies LAN bypass → Direct exception → Exact domain → Most-specific suffix → Literal IP/CIDR → URL pattern → `DIRECT` fallback, and asserts `!script.contains("dnsResolve")`.
  - `test_pac_compiler_diagnostic_incremental_vs_full_direct`: `Incremental` routes whitelisted domains to upstream proxy and unmatched to `observer_port`; `FullDirect` routes all non-LAN domains to `observer_port`.
  - `test_pac_evaluator_strips_https_path_like_browsers` *(Review Focus #5)*: `https://example.com/secret/path?k=v` is stripped to `https://example.com/` before `UrlPattern` evaluation and sets `https_path_stripped = true`.
  - `test_pac_server_rewrites_proxy_host_for_lan_request` *(Review Focus #2)*: HTTP GET `/proxy.pac` with `Host: 192.168.1.10:17888` returns PAC containing `PROXY 192.168.1.10:17890` and `Cache-Control: no-store, max-age=0`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml pac::`
  Expected: FAIL.
- [ ] **Step 3: Implement `compiler.rs`, `evaluator.rs`, and `server.rs`**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml pac::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat: implement PAC compiler, browser-accurate evaluator, and LAN-aware PAC HTTP server"`

---

### Task 4: Cross-Platform OS System Proxy Controller

**Files:**
- Create: `src-tauri/src/sysproxy/mod.rs`, `src-tauri/src/sysproxy/macos.rs`, `src-tauri/src/sysproxy/windows.rs`

**Interfaces:**
- Produces: `trait SysProxyDriver` (mockable for tests), `SysProxyManager::enable_pac(&mut self, pac_url: &str) -> Result<SysProxyStatus>`, `SysProxyManager::refresh_pac_url(&mut self, pac_url: &str) -> Result<()>`, `SysProxyManager::restore_snapshot(&mut self) -> Result<()>`, `SysProxyManager::recover_if_crashed(&mut self) -> Result<bool>`, `SysProxyManager::check_manual_proxy_conflict(&self) -> Result<Option<ManualProxyConflict>>`

- [ ] **Step 1: Write failing unit tests using a mock `SysProxyDriver`**
  - `test_enable_pac_snapshots_and_disables_manual_proxy_then_restores_on_exit`
  - `test_crash_recovery_restores_snapshot` *(Review Focus #1)*: simulates an existing snapshot lockfile left by a crashed run; calling `recover_if_crashed()` restores original settings and cleans the lockfile.
  - `test_detects_external_manual_proxy_conflict`: returns `Some(ManualProxyConflict)` when mock driver reports manual HTTP proxy re-enabled while PAC is active.
  - `test_macos_permission_denied_falls_back_to_manual_mode`: returns `SysProxyStatus::ManualFallback { pac_url, reason }` when `networksetup` returns authorization error.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml sysproxy::`
  Expected: FAIL.
- [ ] **Step 3: Implement `SysProxyManager` state machine + `macos.rs` (`networksetup` across active services) + `windows.rs` (WinINet `HKCU\...\Internet Settings` + `InternetSetOptionW`)**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml sysproxy::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat: add cross-platform system proxy controller with snapshot restore and conflict detection"`

---

### Task 5: Isolated Discovery Observer & Concurrent Batch Proxy Prober

**Files:**
- Create: `src-tauri/src/discovery/mod.rs`, `src-tauri/src/discovery/observer.rs`, `src-tauri/src/discovery/process.rs`, `src-tauri/src/discovery/prober.rs`

**Interfaces:**
- Consumes: `DiscoveryMode` (`Incremental | FullDirect`), `PacServerHandle`, `SysProxyManager`
- Produces:
  - `DiscoverySession::start(mode: DiscoveryMode, timeout_secs: u64, ...) -> Result<DiscoverySessionHandle>`
  - `DiscoverySessionHandle::stop() -> Result<Vec<CapturedConn>>`
  - `probe_candidates(captured: &[CapturedConn], proxy_addr: SocketAddr, existing_rules: &[AppGroup], mode: DiscoveryMode) -> Vec<ProbeSuggestion>`
  - `suggest_wildcard_merges(domains: &[String]) -> Vec<WildcardSuggestion>`

- [ ] **Step 1: Write failing tests for observer CONNECT capture, auto-timeout recovery, concurrent prober filtering, and wildcard merge**
  - `test_observer_captures_connect_host_and_relays_direct_without_tls_mitm`: spins up a local echo TCP server, sends `CONNECT 127.0.0.1:<echo_port> HTTP/1.1` to observer, asserts host captured and bytes relayed transparently.
  - `test_observer_records_direct_failed_on_unreachable_port`
  - `test_discovery_auto_timeout_triggers_restore_callback`
  - `test_prober_marks_direct_fail_proxy_ok_as_recommended_and_tags_existing_in_full_direct`
  - `test_wildcard_merge_groups_multiple_subdomains_under_registrable_domain`
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml discovery::`
  Expected: FAIL.
- [ ] **Step 3: Implement `observer.rs` (HTTP + CONNECT direct passthrough), `process.rs` (macOS `lsof`/`libproc` & Windows `GetExtendedTcpTable` local-ephemeral-port → process name lookup), `prober.rs` (concurrent `tokio` Direct vs HTTP CONNECT/SOCKS5 probe), and `mod.rs` (timeout guard)**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml discovery::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat: implement isolated discovery observer, process attribution, and batch prober"`

---

### Task 6: Full Edition — Multi-Subscription Manager & Unified Node Pool

**Files:**
- Create: `src-tauri/src/core_mihomo/mod.rs`, `src-tauri/src/core_mihomo/subscription.rs`
- Gate: All code under `#[cfg(feature = "core-mihomo")]`

**Interfaces:**
- Produces:
  - `SubscriptionRecord { id, name, url, enabled, proxies, proxy_providers, userinfo: Option<SubscriptionUserinfo>, manual_quota_gb: Option<f64>, last_updated }`
  - `parse_subscription_userinfo(header: &str) -> Option<SubscriptionUserinfo>`
  - `parse_clash_yaml(sub_id: &str, yaml_text: &str) -> Result<ParsedSubscription>`
  - `build_unified_node_pool(subs: &[SubscriptionRecord]) -> UnifiedNodePool`

- [ ] **Step 1: Write failing tests for YAML parsing (`proxies` + `proxy-providers`), `Subscription-Userinfo` parsing, and duplicate node namespacing**
  - `test_multi_subscription_namespaces_duplicate_node_names` *(Review Focus #3)*: two subscriptions both defining `"HK 01"` yield `"sub_a::HK 01"` and `"sub_b::HK 01"` with zero collision.
  - `test_parse_subscription_userinfo_header`: parses `upload=100; download=400; total=1000; expire=1800000000` → remaining `500` bytes (50%).
  - `test_parse_clash_yaml_extracts_proxies_and_providers_while_ignoring_rules`: verifies subscription `rules:` are stripped/ignored.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::subscription::`
  Expected: FAIL.
- [ ] **Step 3: Implement `subscription.rs` (HTTP fetch + `Subscription-Userinfo` extraction + local YAML import + `serde_yaml` parser + unified node pool builder)**
- [ ] **Step 4: Run tests to verify pass (and verify Lite still compiles cleanly)**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::subscription:: && cargo check --manifest-path src-tauri/Cargo.toml`
  Expected: Both PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(full): add multi-subscription Clash YAML parser and unified node pool"`

---

### Task 7: Full Edition — Mihomo Runtime Config Generator & Sidecar Lifecycle

**Files:**
- Create: `src-tauri/src/core_mihomo/config_gen.rs`, `src-tauri/src/core_mihomo/sidecar.rs`
- Gate: `#[cfg(feature = "core-mihomo")]`

**Interfaces:**
- Consumes: `UnifiedNodePool` (Task 6), `AppGroup` / `StrategyChannel` / `ListenPolicy` (Task 2)
- Produces:
  - `generate_mihomo_config(pool: &UnifiedNodePool, channels: &[StrategyChannel], groups: &[AppGroup], main_port: u16, main_listen: ListenPolicy, controller_port: u16, secret: &str) -> String`
  - `MihomoController::start(...)`, `reload_config(&self, path: &Path)`, `select_node(&self, group_name: &str, node_name: &str)`, `test_node_delay(&self, node_name: &str, url: &str, timeout_ms: u64) -> Result<u32>`, `stop(&self)`

- [ ] **Step 1: Write failing tests for Mihomo config generation**
  - `test_config_gen_single_main_port_multi_strategy_and_optional_exposed_listeners`: verifies `mixed-port: 17890`, `bind-address` matching `ListenPolicy`, `external-controller: 127.0.0.1:<port>` (always loopback!), `secret` non-empty, `proxy-groups` with `type: select` per channel, synced `rules:` mapping domains/IPs to channel names, and `listeners:` ONLY for channels with `exposed_port: Some(...)` with `proxy: "ch_<id>"`.
  - `test_config_gen_rejects_duplicate_exposed_ports`: returns validation error if two channels claim the same port or collide with `main_port`.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::config_gen::`
  Expected: FAIL.
- [ ] **Step 3: Implement `config_gen.rs` and `sidecar.rs` (spawn sidecar, wait for loopback health check, REST client with `Authorization: Bearer <secret>`, graceful shutdown on drop/exit)**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(full): implement Mihomo config generator (main port + optional listeners) and sidecar controller"`

---

### Task 8: Full Edition — Strategy Channel Scheduler (`fixed` / `fastest` / `quota_first`)

**Files:**
- Create: `src-tauri/src/core_mihomo/scheduler.rs`
- Gate: `#[cfg(feature = "core-mihomo")]`

**Interfaces:**
- Consumes: `UnifiedNodePool` (Task 6), `MihomoController` (Task 7), `StrategyChannel` (Task 2)
- Produces:
  - `evaluate_channel_target(channel: &StrategyChannel, pool: &UnifiedNodePool, delays: &HashMap<String, u32>, current: Option<&str>) -> ChannelDecision { Selected(String) | BlockedMissingFixedNode { expected: String } | NoHealthyNodes }`
  - `StrategyScheduler::start(...)` (periodic background loop calling `MihomoController::select_node` without restarting Mihomo or touching PAC)

- [ ] **Step 1: Write failing unit tests for all 3 strategy types**
  - `test_fixed_strategy_blocks_by_default_when_node_missing` *(Review Focus #4)*: returns `BlockedMissingFixedNode` (routes Mihomo group to `REJECT`) when locked node disappears and `fallback_node` is `None`; uses `fallback_node` only when explicitly configured.
  - `test_fastest_strategy_respects_debounce_tolerance`: keeps current node at `120ms` if fastest is `95ms` with `tolerance_ms = 50`; switches when another node is `60ms`.
  - `test_quota_first_prefers_highest_remaining_quota_healthy_subscription`: chooses fastest healthy node from Sub B (80GB remaining) over Sub A (5GB remaining), and skips expired/below-threshold subscriptions; uses `manual_quota_gb` when `Subscription-Userinfo` is absent.
- [ ] **Step 2: Run tests to verify failure**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::scheduler::`
  Expected: FAIL.
- [ ] **Step 3: Implement `scheduler.rs` (pure decision engine + async background scheduler loop)**
- [ ] **Step 4: Run tests to verify pass**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo core_mihomo::scheduler::`
  Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(full): add strategy channel scheduler (fixed, fastest, quota_first)"`

---

### Task 9: Tauri IPC Wiring, System Tray & React Frontend

**Files:**
- Create: `src-tauri/src/state.rs`, `src-tauri/src/commands/{mod.rs,pac_cmds.rs,discovery_cmds.rs,core_cmds.rs}`
- Modify: `src-tauri/src/lib.rs` (system tray menu, mode/status icon, window close-to-tray, exit hook restoring `SysProxyManager` & stopping Mihomo)
- Create: `src/types/ipc.ts`, `src/api/tauri.ts`, `src/components/{Sidebar.tsx,ModeSwitchBar.tsx}`
- Create: `src/pages/{OverviewPage.tsx,RulesPage.tsx,DiscoveryPage.tsx,ExternalPortsPage.tsx,StrategyChannelsPage.tsx,SubscriptionsPage.tsx,PacTesterPage.tsx,SettingsPage.tsx}`

**Interfaces:**
- Connects all backend services (`Storage`, `PacServer`, `SysProxyManager`, `DiscoverySession`, and `#[cfg(feature = "core-mihomo")]` `MihomoController` + `StrategyScheduler`) to React views via typed Tauri IPC commands.

- [ ] **Step 1: Wire `AppState`, IPC commands (`pac_cmds`, `discovery_cmds`, `core_cmds`), system tray, and exit cleanup hook in `src-tauri/src/lib.rs`**
- [ ] **Step 2: Implement typed frontend API layer and shared UI components (`Sidebar`, `ModeSwitchBar`)**
- [ ] **Step 3: Implement Lite & shared pages (`OverviewPage`, `RulesPage`, `DiscoveryPage`, `ExternalPortsPage`, `PacTesterPage`, `SettingsPage`)**
- [ ] **Step 4: Implement Full-only pages (`StrategyChannelsPage` with main-port + per-channel exposed direct port + Listen Policy controls; `SubscriptionsPage` with multi-sub quota display & unified node pool delay testing)**
- [ ] **Step 5: Verify TypeScript typecheck and frontend production build**
  Run: `npm run typecheck && npm run build`
  Expected: 0 TypeScript errors, clean Vite production bundle.
- [ ] **Step 6: Commit**
  `git commit -m "feat: implement Tauri IPC, system tray, and Lite/Full React UI"`

---

### Task 10: Mihomo Sidecar Fetcher, Dual-Variant Packaging & CI Workflow

**Files:**
- Modify: `scripts/fetch-mihomo.mjs`, `.github/workflows/release.yml`, `package.json`
- Create: `README.md`

- [ ] **Step 1: Implement `scripts/fetch-mihomo.mjs` to download pinned Mihomo release binary for target triple (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-pc-windows-msvc`) into `src-tauri/binaries/mihomo-<target-triple>[.exe]`**
- [ ] **Step 2: Configure GitHub Actions `.github/workflows/release.yml` matrix producing 4 artifacts (macOS Apple Silicon/Intel & Windows x64 × Lite & Full)**
- [ ] **Step 3: Run full automated test suite across both Cargo feature sets and build Lite bundle locally**
  Run: `cargo test --manifest-path src-tauri/Cargo.toml && cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo && npm run build:lite`
  Expected: All unit & integration tests PASS; Lite desktop bundle builds cleanly.
- [ ] **Step 4: Commit**
  `git commit -m "build: add Mihomo fetcher, dual-variant build scripts, and release CI workflow"`

---

## Verification Plan

### Automated Tests
```bash
# 1. Lite 版后端全量单元与集成测试（PAC 编译、HTTPS 路径剥离、局域网 Host 重写、系统代理快照/崩溃恢复、观测口与探测器）
cargo test --manifest-path src-tauri/Cargo.toml

# 2. Full 版后端全量测试（额外包含多订阅命名空间隔离、Mihomo 单端口+独立直通端口配置生成、固定/速度/流量策略调度）
cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo

# 3. 前端类型检查与构建
npm run typecheck && npm run build
```

### Manual Verification
1. **Lite 版端到端验证**：启动 Mei-PAC Lite → 填写外部 Clash 端口 → 开启系统 PAC（确认原手动代理被自动接管关闭）→ 在 `PAC 预览与测试` 验证白名单命中与默认 `DIRECT` → 退出软件确认原系统代理被完整恢复。
2. **自动探测验证（增量 & 全量）**：分别开启「增量发现」与「全量发现」→ 访问一个被墙页面 → 点击停止诊断并执行批量代理探测 → 勾选建议域名写入应用分组并验证立即生效。
3. **Full 版多策略 & 独立端口验证**：导入 2 个 Clash 订阅 → 创建 `高速日常`（速度优先）与 `固定美西IP`（固定节点，并勾选暴露独立端口 `17891`）→ 验证主端口 `17890` 按白名单规则分流，同时用 `curl -x http://127.0.0.1:17891 https://api.ipify.org` 验证独立端口直通固定节点 → 开启局域网监听并在局域网设备验证 `/proxy.pac` 返回本机局域网 IP。
