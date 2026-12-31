---
title: 策略通道节点排除与浏览器插件 SwitchyOmega 化升级设计
summary: 为速度优先/流量优先策略通道增加按节点勾选排除能力，对齐浏览器插件与应用图标，并参考 SwitchyOmega 重构插件请求不通监测与规则添加交互。
tags: [design, strategy-channel, node-exclusion, browser-extension, switchyomega, icons]
updated: 2026-12-31
---

# 策略通道节点排除与浏览器插件 SwitchyOmega 化升级设计

## 背景与目标
1. **策略通道排除特定节点**：在「速度优先 (`fastest`)」与「剩余流量优先 (`quota_first`)」策略下，部分节点虽然延迟低，但计费倍率高（如 2x/3x），需要人工从日常自动择优候选池中排除，同时保留这些节点供「固定节点 (`fixed`)」等特殊通道使用。
2. **浏览器插件图标对齐主应用**：当前 `browser-extension/icons/` 使用了 Lite 版（Mei PAC）蓝色盾牌图标，与 Full 版（MeiRoute）应用图标不一致。需默认对齐 MeiRoute 图标，并在客户端同步扩展目录时按当前编译版本（Lite/Full）自动写入对应的应用图标。
3. **浏览器插件 SwitchyOmega 化升级**：
   - 重构请求不通监测：补齐 `onBeforeRequest` 5 秒挂起超时监测、`main_frame` 导航/刷新重置、响应成功自动消警与噪声错误过滤。
   - 吸收 SwitchyOmega 高效交互：当前页规则命中透视、未加载资源一屏直达与一键添加、加完规则自动刷新开关、多级域名快速切换。

## 非目标
- 本期不做排除关键词/正则（用户确认先做「按具体节点勾选排除」）。
- 本期不做全局节点黑名单（排除仅在单策略通道内生效）。
- 本期不做 SwitchyOmega 临时规则（Temp Rule，留作后续迭代）。

## 详细设计

### 1. 策略通道排除特定节点
- **数据模型 (`src-tauri/src/model/network.rs` & `src/types/ipc.ts`)**：
  - `StrategyChannel` 新增 `#[serde(default)] pub excluded_nodes: Vec<NodeRef>`。
  - 前端 `StrategyChannel` 新增 `excluded_nodes?: NodeRef[]`。
  - 向后兼容：旧配置文件缺少该字段时默认为空数组。
- **后端筛选与配置生成**：
  - `src-tauri/src/core_mihomo/scheduler.rs`：新增辅助函数 `is_node_excluded(channel, node)`（同时兼容 `original_name` 与 `namespaced_name` 匹配）；`filter_candidates` 仅在策略为 `Fastest` 或 `QuotaFirst` 时排除 `excluded_nodes`（`Fixed` 策略忽略 `excluded_nodes`）。`probe_delays` 复用 `filter_candidates`，自动跳过已排除节点。
  - `src-tauri/src/core_mihomo/config_gen.rs`：构建 `proxy-groups` 的 `member_proxies` 时，若通道策略为 `Fastest` 或 `QuotaFirst`，同步过滤掉 `excluded_nodes`。
- **前端界面 (`src/pages/StrategyChannelsPage.tsx`)**：
  - 编辑/新建弹窗中，当策略为 `fastest` 或 `quota_first` 时显示「排除特定节点」面板：
    - 展示当前符合所选订阅与关键词过滤的候选节点列表，支持关键字搜索。
    - 每行显示节点名、所属订阅、协议类型与当前延迟（若有），支持勾选/取消排除。
    - 顶部展示已排除节点数量、快捷「清空排除」及已排除节点标签（支持单独移除，即便该节点暂时不在当前订阅中也可移除）。
  - 策略通道卡片展示 `已排除 N 个节点` 徽标（当 `excluded_nodes.length > 0` 且为速度/流量优先策略时）。

### 2. 浏览器插件图标对齐应用图标
- 将 `browser-extension/icons/{icon32,icon64,icon128}.png` 替换为 `src-tauri/icons-meiroute/{32x32,64x64,128x128}.png`。
- 在 `src-tauri/src/commands/pac_cmds.rs` 的 `sync_extension_dir` 中，复制完扩展文件后按编译特性写入当前版本的官方应用图标：
  - `#[cfg(feature = "core-mihomo")]` 写入 `icons-meiroute/{32x32,64x64,128x128}.png`；
  - `#[cfg(not(feature = "core-mihomo"))]` 写入 `icons/{32x32,64x64,128x128}.png`。

### 3. 浏览器插件 SwitchyOmega 化升级 (`browser-extension/`)
- **`background.js` 请求不通监测状态机**：
  - `webRequest.onBeforeRequest`：
    - 当 `details.type === "main_frame"` 且 `tabId >= 0` 时，重置该 Tab 的失败集合、清除该 Tab 下所有在途计时器并刷新角标（同时解决 F5 刷新与导航清空问题）。
    - 对有效外部 HTTP(S) 请求登记 `inFlightRequests.set(requestId, { tabId, host, url, type, timer, timedOut })`，启动 **5000ms** 超时定时器；超时触发时将该域名标记为 `TIMEOUT_HANG`（响应超时）并刷新角标。
  - `webRequest.onHeadersReceived` / `webRequest.onBeforeRedirect` / `webRequest.onResponseStarted`：
    - 清除对应 `requestId` 的超时定时器；若该请求曾触发超时，清除其超时计数（若域名无其他错误则自动消警）。
  - `webRequest.onCompleted`：
    - 清除超时定时器；若 `statusCode < 400`，将该域名从失败列表中自动消警（说明已可正常访问）并刷新角标。
  - `webRequest.onErrorOccurred`：
    - 清除超时定时器；过滤 `ERR_ABORTED`、`ERR_BLOCKED_BY_CLIENT`、`ERR_CACHE_MISS`、`ERR_BLOCKED_BY_RESPONSE`、`ERR_CANCELED`、`ERR_FAILED` 等噪声错误；记录真实网络错误并累加 `errorCount`、更新 `lastError` 与角标。
  - `tabs.onRemoved`：清理 Tab 失败记录与在途请求定时器。
  - 保留 `chrome.storage.session` 持久化，适配 MV3 Service Worker 休眠。
- **`popup.html` / `popup.js` / `popup.css` 交互升级**：
  - **当前页命中透视卡片**：本地按 Mihomo/PAC 规则优先级（精确域名 > 域名后缀 > IP/CIDR > URL 通配）匹配当前标签页 URL，显示：
    - 命中状态：`已命中规则 (*.github.com) → 通道名 / DIRECT`，支持一键「编辑该规则」；
    - 或未命中状态：`未命中规则 → 直连 (DIRECT)`，支持一键加入当前选中通道。
  - **未加载资源（请求不通）快速处理**：
    - 区分显示「响应超时」与具体网络错误（连接重置、DNS 失败等）及失败次数。
    - 自动检测每条失败域名是否已被现有浏览器规则覆盖：已覆盖标为 `已配规则`，未覆盖提供 **一键添加** 按钮（直接按通配主域写入当前选中通道与智能匹配分组）。
    - 顶部提供 **一键添加全部**（仅写入尚未配规则的失败域名）。
  - **多级域名快速切换**：对当前输入域名（如 `api.v2.github.com`）生成可选层级芯片（`*.github.com` / `*.v2.github.com` / `api.v2.github.com`），点击即时切换条件类型与表达式。
  - **加完规则自动刷新开关**：记住用户偏好（`chrome.storage.local`），默认开启；添加/修改/一键添加规则成功后自动刷新当前标签页（仍保留结果提示条与手动刷新按钮）。

## 工程红线检查
- `core-mihomo` 特性隔离：所有 Mihomo 调度与配置改动均在 `core_mihomo/` 内，`model/network.rs` 仅含纯数据结构，Lite 与 Full 均可独立通过编译和测试。
- 前端与后端类型强一致，通过 `npm run typecheck && npm run build`。
