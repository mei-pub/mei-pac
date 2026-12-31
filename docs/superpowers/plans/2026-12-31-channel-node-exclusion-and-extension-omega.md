---
title: 策略通道节点排除与浏览器插件 SwitchyOmega 化升级实施计划
summary: 分 4 个独立可验证任务落地策略通道节点排除（后端+前端）、插件图标与主应用对齐、以及 SwitchyOmega 风格请求不通监测与快捷规则交互升级。
tags: [plan, strategy-channel, node-exclusion, browser-extension, switchyomega, icons]
updated: 2026-12-31
---

# 策略通道节点排除与浏览器插件 SwitchyOmega 化升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为速度优先/流量优先策略通道增加按节点勾选排除能力，将浏览器插件图标与主应用对齐，并参考 SwitchyOmega 重构浏览器插件请求不通监测与规则添加交互。

**Architecture:** 后端在 `StrategyChannel` 增加向后兼容的 `excluded_nodes: Vec<NodeRef>`，由 `scheduler.rs` 和 `config_gen.rs` 在 `Fastest`/`QuotaFirst` 策略下统一过滤；客户端同步扩展目录时按 Lite/Full 特性写入对应应用图标；浏览器插件在 `background.js` 实现基于 `onBeforeRequest` + 5 秒超时 + `main_frame` 重置 + 成功消警的请求状态机，并在 `popup.js` 实现当前页规则透视、未加载资源一键添加、多级域名切换与自动刷新开关。

**Tech Stack:** Rust (Tauri v2), React 19 + TypeScript, Chrome Extension MV3 (Vanilla JS/HTML/CSS)

**Spec:** `docs/superpowers/specs/2026-12-31-channel-node-exclusion-and-extension-omega-design.md`

## Global Constraints
- 必须同时通过 Lite (`cargo test --manifest-path src-tauri/Cargo.toml`) 与 Full (`cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`) 测试。
- 前端必须通过 `npm run typecheck && npm run build`。
- 所有持久化模型变更必须使用 `#[serde(default)]` 保证旧配置平滑反序列化。

## Review Focus
- 旧配置 JSON 不含 `excluded_nodes` 字段时反序列化必须成功且默认为空。
- `Fixed` 策略即使配置了 `excluded_nodes` 也不能误排除其固定节点。
- 当所有健康节点均被排除时，`Fastest` 和 `QuotaFirst` 应返回 `NoHealthyNodes` 而非崩溃或回退到被排除节点。
- 浏览器 F5 刷新（`changeInfo.url` 为空）与主框架导航必须清空旧 Tab 失败记录且取消旧请求超时计时器。
- 扩展同步目录在 Lite 与 Full 版本下写入的 `icon32/64/128.png` 必须与各自版本主应用图标字节一致。

---

### Task 1: 后端模型、策略调度器与 Mihomo 配置生成的节点排除（TDD）

**Files:**
- Modify: `src-tauri/src/model/network.rs`
- Modify: `src-tauri/src/core_mihomo/scheduler.rs`
- Modify: `src-tauri/src/core_mihomo/config_gen.rs`
- Modify: `src-tauri/src/model/mod.rs` & `src-tauri/src/storage/mod.rs` (补充结构体字面量字段)

- [ ] **Step 1: 在 `StrategyChannel` 新增 `excluded_nodes: Vec<NodeRef>`**
  - 在 `src-tauri/src/model/network.rs` 的 `StrategyChannel` 中添加 `#[serde(default)] pub excluded_nodes: Vec<NodeRef>`。
  - 更新所有现有 Rust 结构体初始化处补充 `excluded_nodes: vec![]`（或 `Default`）。

- [ ] **Step 2: 编写调度器与配置生成的单元测试**
  - `scheduler.rs`:
    - `test_fastest_excludes_specified_nodes`：最快节点被加入 `excluded_nodes` 后，选择次快节点；全部排除时返回 `NoHealthyNodes`。
    - `test_quota_first_excludes_specified_nodes`：余量最多订阅内最快节点被排除后，选该订阅内次快节点；若该订阅全部节点被排除，则切换至次优订阅。
    - `test_fixed_ignores_excluded_nodes`：`Fixed` 策略不受 `excluded_nodes` 影响。
  - `config_gen.rs`:
    - `test_config_gen_excludes_nodes_for_fastest_and_quota_first`：生成的 YAML `proxy-groups` 中，`Fastest`/`QuotaFirst` 通道不包含 `excluded_nodes`，`Fixed` 通道不受影响。

- [ ] **Step 3: 实现 `is_node_excluded` 过滤逻辑**
  - 在 `scheduler.rs` 的 `filter_candidates` 中（当策略为 `Fastest` 或 `QuotaFirst` 时）过滤掉命中 `channel.excluded_nodes` 的节点（匹配 `subscription_id` 且匹配 `original_name` 或 `namespaced_name`）。
  - 在 `config_gen.rs` 构建 `member_proxies` 时执行相同的排除过滤。

- [ ] **Step 4: 运行 Lite 与 Full 测试验证通过**
  - `cargo test --manifest-path src-tauri/Cargo.toml`
  - `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`

---

### Task 2: 前端策略通道编辑弹窗与卡片的排除节点交互

**Files:**
- Modify: `src/types/ipc.ts`
- Modify: `src/api/mock.ts`
- Modify: `src/pages/StrategyChannelsPage.tsx`

- [ ] **Step 1: 更新 TypeScript 类型与 Mock 数据**
  - `src/types/ipc.ts`：`StrategyChannel` 增加 `excluded_nodes?: NodeRef[]`。
  - `src/api/mock.ts`：补充示例或默认 `excluded_nodes: []`。

- [ ] **Step 2: 实现通道编辑弹窗的「排除特定节点」选择器**
  - `ChannelDraft` 增加 `excludedNodes: NodeRef[]`。
  - 在 `StrategyChannelsPage.tsx` 弹窗中（当 `draft.strategyType === "fastest" || draft.strategyType === "quota_first"`）：
    - 增加搜索输入框 + 按当前 `draft.subscriptionIds` 和 `draft.keywordFilter` 实时筛选的候选节点滚动列表，支持勾选/取消排除并显示延迟与订阅来源。
    - 展示已排除节点 Chips（支持单条点 X 恢复，以及「清空排除」按钮）。
  - 保存时写入 `excluded_nodes: draft.strategyType === "fixed" ? [] : draft.excludedNodes`。
  - 通道卡片上显示 `已排除 N 个节点` 徽标（当数量 > 0 且非固定节点策略时）。

- [ ] **Step 3: 运行前端类型检查与构建**
  - `npm run typecheck && npm run build`

---

### Task 3: 浏览器插件图标与主应用图标对齐

**Files:**
- Modify: `browser-extension/icons/icon32.png`
- Modify: `browser-extension/icons/icon64.png`
- Modify: `browser-extension/icons/icon128.png`
- Modify: `src-tauri/src/commands/pac_cmds.rs`

- [ ] **Step 1: 将仓库内 `browser-extension/icons/` 对齐为 MeiRoute 主应用图标**
  - 复制 `src-tauri/icons-meiroute/{32x32,64x64,128x128}.png` 到 `browser-extension/icons/{icon32,icon64,icon128}.png`。

- [ ] **Step 2: 在 `pac_cmds.rs` 的 `sync_extension_dir` 中按编译版本同步应用图标并补充单测**
  - 使用 `include_bytes!` 在 `core-mihomo` 启用时写入 `icons-meiroute/*.png`，未启用时写入 `icons/*.png`。
  - 在 `pac_cmds.rs` 的测试中验证同步后的 `icons/icon32.png` 等与当前编译版本应用图标字节完全一致。

- [ ] **Step 3: 运行 Lite 与 Full 测试验证**

---

### Task 4: 浏览器插件 SwitchyOmega 风格请求不通监测与交互升级

**Files:**
- Modify: `browser-extension/background.js`
- Modify: `browser-extension/popup.html`
- Modify: `browser-extension/popup.css`
- Modify: `browser-extension/popup.js`
- Modify: `browser-extension/manifest.json` (bump version to `0.3.0`)

- [ ] **Step 1: 重构 `background.js` 请求不通监测状态机**
  - `onBeforeRequest`：`main_frame` 重置 Tab 失败记录与在途定时器；为非忽略外部请求挂 5s 超时定时器（超时标记 `TIMEOUT_HANG` 并更新角标）。
  - `onHeadersReceived` / `onBeforeRedirect` / `onResponseStarted`：取消定时器并撤销该请求的超时标记。
  - `onCompleted`：取消定时器，状态码 `< 400` 时自动消警该域名。
  - `onErrorOccurred`：取消定时器，过滤噪声错误（`ERR_ABORTED`, `ERR_BLOCKED_BY_CLIENT`, `ERR_CACHE_MISS`, `ERR_BLOCKED_BY_RESPONSE`, `ERR_CANCELED`, `ERR_FAILED`），记录真实网络错误并累加次数、刷新角标。
  - `tabs.onRemoved`：清理 Tab 记录与所有在途定时器。

- [ ] **Step 2: 升级 `popup.html` / `popup.css` / `popup.js` 交互体验**
  - **当前页命中透视卡片**：本地匹配 `state.groups` 规则，显示当前页域名命中的规则与通道（可一键编辑），或未命中（可一键加入当前通道）。
  - **多级域名快速切换芯片**：根据当前输入域名生成多级通配/精确候选芯片（如 `*.example.com` / `*.sub.example.com` / `api.sub.example.com`）。
  - **未加载资源（失败/超时域名）快捷添加**：区分显示「响应超时」与报错原因、失败次数、是否「已配规则」；每条支持「一键添加」和「编辑」，顶部支持「一键添加全部未配置域名」。
  - **加完规则自动刷新当前页开关**：持久化到 `chrome.storage.local`（默认开启），添加/修改/批量添加成功后自动刷新当前页。

- [ ] **Step 3: 语法检查与逻辑校验**
  - `node --check browser-extension/background.js && node --check browser-extension/popup.js`
  - 运行自动化校验脚本测试域名层级生成、本地规则命中匹配与失败列表消警逻辑。

- [ ] **Step 4: 全量校验与索引刷新**
  - `node scripts/sync-agent-index.mjs`
  - `cargo test --manifest-path src-tauri/Cargo.toml`
  - `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`
  - `npm run typecheck && npm run build`
