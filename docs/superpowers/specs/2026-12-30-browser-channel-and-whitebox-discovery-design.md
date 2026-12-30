---
title: 浏览器专属端口通道、插件 v2 与白盒化自动探测设计规格
summary: 定义浏览器专属端口多策略通道（方案 A 独立浏览器规则与分组）、浏览器插件开关与 SwitchyOmega 风格编辑/智能分组匹配，以及自动探测根因修复与科技感白盒可视化设计。
tags: [design, browser-channel, browser-extension, mihomo, discovery, whitebox-ui]
updated: 2026-12-30
---

# 浏览器专属端口通道、插件 v2 与白盒化自动探测设计规格

## 1. 背景与目标

围绕三个紧密关联的痛点进行一次性架构升级：
1. **浏览器专属端口通道（客户端）**：在策略通道模块新增「浏览器专属端口」，与「主路由端口」保持一致的多策略共存能力，支持从主端口一键复制策略，专供浏览器插件使用，与系统主端口规则互不干扰。
2. **浏览器插件 v2（独立作用域 + 代理总开关 + SwitchyOmega 交互 + 智能分组）**：插件不再读写全量规则，仅读写浏览器专属端口通道内的策略与独立规则分组；新增启用/关闭代理总开关（启用走客户端浏览器专属端口，关闭浏览器直连）；引入 SwitchyOmega 风格条件编辑（手工编辑 + 通配符/精确快速切换）；新增智能分组匹配与内置默认分组。
3. **自动探测根因修复与白盒化可视化**：根治探测漏检（如本机 Gemini 内启动 Antigravity 产生的失败请求未被探测到）的问题，并将探测过程完全白盒化——实时图形化呈现进程、目标域名/IP、协议、来源通道、直连/代理探测阶段与状态，兼具科技感与可观测性。

## 2. 方案对比与决策（Approaches）

针对「浏览器专属端口的规则与分组存储作用域」，评估了两种方案：

| 方案 | 说明 | 权衡 |
|---|---|---|
| **方案 A（已选定）**：独立浏览器规则与分组作用域 | `PersistedState` 新增独立的 `browser_groups: Vec<AppGroup>`（含内置默认分组 `browser_default`「浏览器默认」），Mihomo 使用 `IN-NAME,browser_port` 规则隔离浏览器端口流量，插件仅 CRUD `browser_groups` 与 `ChannelKind::BrowserPort` 策略。 | 与系统主端口 PAC/规则完全隔离，不会误删或污染系统规则；数据结构清晰；仍支持按域名关键词参考预设分组名进行智能分组推荐。 |
| **方案 B（未采纳）**：复用全局 `AppGroup` 按通道过滤 | 插件与全局规则共用一套 `AppGroup`，仅按 `target_id` 过滤显示。 | 浏览器侧与系统侧规则混杂，修改/删除容易误伤系统侧规则。 |

## 3. 工程红线与约束

- **双版本隔离**：所有 Mihomo 配置生成、监听器与调度逻辑严格保留在 `core_mihomo/` 与 `core_cmds.rs` 并以 `#[cfg(feature = "core-mihomo")]` 隔离；Lite 与 Full 必须同时通过编译与单测。
- **白名单优先**：浏览器专属端口未命中任何浏览器规则时，Mihomo 规则末尾以 `IN-NAME,browser_port,DIRECT` 兜底直连，不泄露流量。
- **零提权与零 MITM**：自动探测不安装驱动、不解密 HTTPS 内容，TLS 检测仅发送标准 ClientHello 检测握手是否被重置/超时，不触碰业务载荷。
- **防断网与安全**：自动探测仍受硬超时保护，超时或手动停止后立即恢复系统代理；`/api/v1/*` 桥接接口严格限制 loopback 访问。

---

## 4. 模块一：浏览器专属端口通道（后端 + 客户端 UI）

### 4.1 数据模型扩展

1. `src-tauri/src/model/network.rs`：
   - `ChannelKind` 新增变体：
     ```rust
     pub enum ChannelKind {
         #[default]
         MainPort,
         BrowserPort,
         StandalonePort {
             port: u16,
             listen_policy: Option<ListenPolicy>,
         },
     }
     ```
   - `AppSettings` 新增字段（带 serde default 向后兼容）：
     - `browser_proxy_port: u16`（默认 `17895`）
     - `browser_proxy_listen_policy: ListenPolicy`（默认 `ListenPolicy::LoopbackOnly`）
2. `src-tauri/src/model/mod.rs`（`PersistedState`）：
   - 新增 `browser_groups: Vec<AppGroup>`（`#[serde(default)]`）。
   - 初始化及加载状态时，若 `browser_groups` 不包含内置默认分组（`id = "browser_default"`, `name = "浏览器默认"`, `category = "browser"`, `is_preset = false`, `enabled = true`），自动补齐该内置默认分组（允许向其中增删改规则，不可删除该分组本身）。

### 4.2 Mihomo 配置生成（Full 版）

在 `src-tauri/src/core_mihomo/config_gen.rs` 中：
- 端口冲突校验将 `browser_port` 纳入 `used_ports`（仅当存在启用的 `BrowserPort` 策略或浏览器端口开启时校验；默认总是启用监听，以便插件开关随时可用）。
- 生成独立 `mixed` listener：
  ```yaml
  listeners:
    - name: browser_port
      type: mixed
      port: 17895
      listen: 127.0.0.1
      # 不指定 proxy 字段，使其进入 rules 规则引擎
  ```
- 为所有 `ChannelKind::BrowserPort` 策略生成对应的 `proxy-groups`（`ch_<id>`），`scheduler.rs` 无需特殊分支即可自动接管测速/配额/固定节点调度。
- **浏览器端口隔离规则**（插在主端口规则之前，按 `Direct -> DomainExact -> DomainSuffix -> IpCidr -> Fallback DIRECT` 顺序）：
  - 对 `browser_groups` 中启用的规则，生成带 `IN-NAME,browser_port` 复合条件的 Mihomo 规则：
    - `AND,((IN-NAME,browser_port),(DOMAIN,example.com)),ch_<target>`
    - `AND,((IN-NAME,browser_port),(DOMAIN-SUFFIX,github.com)),ch_<target>`
    - `AND,((IN-NAME,browser_port),(IP-CIDR,1.1.1.0/24,no-resolve)),ch_<target>`
    - 若 `action == Direct`，目标为 `DIRECT`。
    - 若规则未指定 `target_id` 且分组未指定 `target_id`，默认指向第一个启用的 `BrowserPort` 策略通道（若无则 `DIRECT`）。
  - 浏览器规则段末尾追加兜底：`IN-NAME,browser_port,DIRECT`（确保浏览器端口严格白名单优先，不会落入主端口的 `MATCH`）。
- 若用户处于 Lite 版（无内置 Mihomo），`browser_groups` 和 `/api/v1/browser/*` API 依然可用，`/api/v1/health` 返回 `browser_proxy_port`（Full 版为 `settings.browser_proxy_port`，Lite 版回退为默认外部代理端口），保证插件在双版本下均有明确行为。

### 4.3 客户端 UI（`StrategyChannelsPage.tsx`）

- 顶部 Tab 扩展为 3 个：`主路由端口` | `浏览器专属端口` | `独立直通端口`。
- 在 `浏览器专属端口` Tab 中：
  - **端口与监听配置卡片**：展示/修改 `browser_proxy_port`（默认 `17895`）与 `browser_proxy_listen_policy`，提供一键复制地址与状态指示。
  - **一键从主端口复制策略**：点击「从主端口复制策略」可将当前 `MainPort` 的策略通道列表复制为 `BrowserPort` 策略（生成新 ID、保留策略类型/订阅过滤/关键词），方便快速初始化。
  - **策略通道列表**：与主端口一致，支持新增、编辑、启停、删除、查看实时选中节点与延迟。
  - **浏览器专属规则分组预览与管理**：展示 `browser_groups`（含内置「浏览器默认」分组）的规则列表，支持展开查看、新增/编辑/删除规则及调整目标浏览器策略通道，与浏览器插件实时同步。

### 4.4 本地桥接 API 扩展（`pac/server.rs` + `state.rs`）

保留旧 `/api/v1/health`（扩展返回 `browser_proxy_port`、`browser_channels_count`、`has_embedded_core`），新增浏览器专属命名空间（严格 loopback + CORS 允许 `GET, POST, PUT, DELETE, OPTIONS`）：
- `GET /api/v1/browser/state`：一次性返回 `{ browser_proxy_port, channels, groups, default_group_id }`（仅返回 `BrowserPort` 策略通道与 `browser_groups`）。
- `POST /api/v1/browser/match-group`：传入 `{ host }` 或 `{ hosts: [...] }`，返回智能匹配结果 `{ group_id, group_name, reason, matched_by }`（详见 5.3）。
- `POST /api/v1/browser/rules`：批量或单条新增规则到指定 `browser_groups` 分组（支持自动新建浏览器分组或写入默认分组 `browser_default`），写入后立即持久化并热重载 Mihomo 配置。
- `PUT /api/v1/browser/rules/:group_id/:rule_id`：修改指定浏览器规则的 `rule_type`、`pattern`、`action`、`target_id`、`enabled` 或移动至另一浏览器分组。
- `DELETE /api/v1/browser/rules/:group_id/:rule_id`：删除指定浏览器规则。

---

## 5. 模块二：浏览器插件 v2（`browser-extension/`）

### 5.1 代理启用/关闭总开关

- `manifest.json` 增加 `"proxy"` 权限。
- 顶部导航栏右侧（状态胶囊旁）新增醒目的 **代理总开关**（`已启用 · :17895` / `已关闭 · 浏览器直连`）：
  - **开启**：调用 `chrome.proxy.settings.set` 将浏览器代理指向 `127.0.0.1:<browser_proxy_port>`（HTTP 代理，`bypassList` 包含 `localhost`, `127.0.0.1`, `::1`, `<local>`），并持久化开关状态至 `chrome.storage.local`；Service Worker 启动时自动恢复该状态；图标徽标/状态点同步反馈。
  - **关闭**：调用 `chrome.proxy.settings.set({ value: { mode: "direct" }, scope: "regular" })`，浏览器完全直连。

### 5.2 SwitchyOmega 风格规则配置与手工编辑

参考用户提供的 SwitchyOmega 截图，重构插件主界面为双 Tab：**快速添加（当前页 & 手工添加）** 与 **规则管理（浏览器通道内 CRUD）**：
- **SwitchyOmega 风格条件编辑器**（用于新增和编辑规则）：
  - **条件类型（下拉框）**：
    - `域名通配符`（`domain_suffix`，显示为 `*.example.com`）
    - `域名精确匹配`（`domain_exact`，显示为 `api.example.com`）
    - `IP / CIDR`（`ip_cidr`，显示为 `1.1.1.1/32`）
    - `URL 通配符`（`url_pattern`，显示为 `*://example.com/api/*`）
  - **条件设置（可手工编辑输入框 + 右侧快速转换按钮 `⇄`）**：
    - 支持用户直接手工输入任意域名/通配符/IP/URL。
    - 点击右侧 `⇄` 按钮在「通配主域名 `*.github.com`」与「精确主机名 `api.github.com`」之间一键切换。
  - **情景模式（策略通道下拉框）**：
    - 仅列出客户端「浏览器专属端口」下的策略通道（带彩色圆点图标）+ `直接连接 (DIRECT)`。
  - **目标分组（智能预选 + 下拉可改 + 新建分组）**：
    - 自动预选智能匹配到的分组，旁显示「智能匹配」徽标提示；用户仍可随时下拉改选或新建。
- **失败请求列表集成**：点击当前页任意失败请求可直接填入上方条件编辑器手工微调，也支持多选一键批量写入。
- **规则管理 Tab（浏览器通道内完整 CRUD）**：
  - 仅展示 `browser_groups` 下的分组与规则，支持按关键字搜索、按分组筛选、开关单条规则、点击行内编辑（复用 SwitchyOmega 风格表单修改条件类型/内容/策略通道/分组）、一键删除。

### 5.3 智能匹配目标分组算法（`match-group`）

后端与插件协同，按优先级匹配目标分组：
1. **已有浏览器分组精确/后缀命中**：若某个 `browser_groups`（排除默认分组）已有相同主域名（eTLD+1）规则，直接匹配该分组。
2. **关键词 / 预设知识库启发式匹配**：利用内置预设包（`presets.json`）中的域名-分组映射（如 `github.com`/`githubusercontent.com` -> 匹配或建议「GitHub / 开发」；`openai.com`/`claude.ai`/`googleapis.com` -> 匹配「AI 服务」；`google.com`/`youtube.com` -> 匹配「Google / 媒体」）：
   - 先在现有 `browser_groups` 中寻找同名或同类别分组；若命中直接选中。
3. **内置默认分组兜底**：若以上均未命中，自动选中内置默认分组 `browser_default`（「浏览器默认」），零点击即可直接提交。

### 5.4 macOS 友好扩展目录同步（`pac_cmds.rs` + `ExtensionGuidePage.tsx`）

- 现状：`resolve_and_sync_extension_dir` 将插件同步到 `~/Library/Application Support/.../browser-extension`，macOS 浏览器文件选择框默认隐藏 `~/Library`，极难选择。
- 改进：macOS 下优先同步到用户「文稿」目录 `~/Documents/MeiSmartHelper`（侧边栏直达、非隐藏目录，支持 Chrome/Edge/Arc 选择或直接从 Finder 拖入 `chrome://extensions`），仅在无法获取 `document_dir` 时回退到 `data_dir/browser-extension`。

---

## 6. 模块三：自动探测根因修复与科技感白盒可视化

### 6.1 根因修复（针对 Gemini + Antigravity 漏检）

1. **修复流量捕获盲区（多源融合采集）**：
   - **源 1 — 观察代理扩展（`:17889`）**：
     - 除 HTTP/HTTPS `CONNECT` 外，增加 **SOCKS5** 握手解析支持（`0x05` + `ATYP` 域名/IPv4/IPv6）。
     - 当 `network_takeover_mode == SystemProxy` 时，开始探测同样临时将系统代理指向观察端口（停止/硬超时自动恢复快照），不再仅限 PAC 模式生效。
   - **源 2 — Mihomo 实时连接镜像（Full 版）**：
     - 探测期间每 `400ms` 轮询 Mihomo Controller `GET /connections`，捕获所有经过 Mihomo（含环境变量 `HTTP_PROXY`/`HTTPS_PROXY`、SystemProxy、TUN）的连接元数据（`host`, `destinationIP`, `destinationPort`, `network`, `process`, `processPath`, `chains`），与观察代理数据合并去重。
   - **源 3 — 进程树级系统 Socket 嗅探（无提权）**：
     - 探测期间每 `1000ms` 在后台线程执行一次轻量 `ps -eo pid,ppid,comm` 构建进程父子树，并结合 `lsof -nP -iTCP`（Windows 为 `netstat -ano`）扫描本机外连 TCP Socket（特别是 `SYN_SENT` / `CLOSE_WAIT` / `ESTABLISHED` 且远端为公网 IP 的连接），捕获那些**完全绕过系统代理/PAC 直接外连失败**的子进程请求（如 Gemini 内部拉起的 Antigravity / language_server）。
2. **修复进程归属丢失与子进程误过滤**：
   - 将单次进程查询超时从 `200ms` 放宽为后台异步缓存刷新（进程表每 `800ms` 刷新一次），避免每次连接阻塞等待 `lsof` 导致 `process_name = None`。
   - 当用户限定单个应用（如 `Gemini`）时，基于 `pid -> ppid` 进程树匹配**目标应用及其所有后代子进程**（例如 `Gemini` -> `Antigravity` / `language_server` / `node`），同时在白盒 UI 中展示进程归属链，并允许用户一键切换「显示未归属连接」以免误漏。
3. **修复直连探测假阳性（增加 TLS ClientHello / SNI 握手探测）**：
   - 在 `prober.rs` 中，对 `is_https == true` 或端口 `443` 的目标，`probe_direct` 在 TCP 建连成功后，**发送最小标准 TLS 1.2/1.3 ClientHello（携带目标域名的 SNI 扩展）**并等待服务端返回 TLS Record（`0x16 0x03 ...`）。
   - 若服务端立即 RST、EOF 或超时，准确标记为 `ProbeStatus::TlsError` / `ProbeStatus::Reset` / `ProbeStatus::Timeout`（`direct_ok = false`），彻底解决 GFW SNI 阻断被误判为「直连可通」的问题。

### 6.2 白盒化探测事件模型与实时推送

- 后端在 `DiscoverySession` 中维护实时的白盒探测快照与事件流（通过 Tauri Event `discovery-telemetry` 每 `350ms` 推送增量/快照，同时提供 `get_discovery_telemetry` 命令兜底拉取）：
  ```rust
  pub struct LiveProbeEvent {
      pub id: String,
      pub timestamp_ms: u64,
      pub source: String,          // "observer" | "mihomo" | "socket"
      pub process_name: Option<String>,
      pub parent_process: Option<String>,
      pub pid: Option<u32>,
      pub host: String,
      pub resolved_ip: Option<String>,
      pub port: u16,
      pub protocol: String,        // "HTTPS" | "HTTP" | "SOCKS5" | "TCP"
      pub phase: String,           // "captured" | "probing_direct" | "probing_proxy" | "done"
      pub direct_status: ProbeStatus,
      pub direct_latency_ms: Option<u32>,
      pub proxy_status: ProbeStatus,
      pub proxy_latency_ms: Option<u32>,
      pub hit_count: u64,
      pub note: Option<String>,    // 如 "TLS SNI 被重置" / "直连超时" / "子进程继承自 Gemini"
  }
  ```
- **实时边抓边测**：捕获到新域名后，立即在后台并发触发轻量 Direct(TCP+TLS) 与 Proxy 探针，实时更新该条目的 `phase`、`direct_status`、`proxy_status` 与耗时，用户无需等到点「停止」就能看到谁挂了、为什么挂、走代理通不通。

### 6.3 科技感白盒前端渲染（`DiscoveryPage.tsx`）

探测启动后，在 `DiscoveryPage` 中展开「白盒实时探测台」（深色科技感 HUD 面板，适配浅/深色主题并遵循无 Emoji 线性 SVG 规范）：
1. **顶部实时遥测条（HUD Telemetry Bar）**：
   - 动态扫描脉冲指示 + 倒计时进度条 + 多源采集计数（`观察代理` / `Mihomo 镜像` / `Socket 嗅探`）+ 实时统计芯片（`已捕获` / `直连受阻` / `代理可通` / `活跃进程数`）。
2. **左侧/上方：交互式进程-目标拓扑图（SVG Node Graph）**：
   - 以简洁科技感 SVG 动态连线呈现：`[应用/进程节点（含父子进程标签）] ──(协议/端口流光连线)──> [目标域名 / IP 节点] ──> [直连状态 / 代理状态]`。
   - 颜色语义：受阻/TLS 重置呈脉冲红橙、代理可通呈青绿、直连正常呈冷灰；点击任意进程节点可即时筛选下方明细流。
3. **下方：实时白盒探测流（Live Probe Stream）**：
   - 表格/终端风格流式列表，展示：`时间`、`来源标签(OBS/MIHOMO/SOCK)`、`进程(含父进程)`、`目标域名 & IP:端口`、`协议`、`直连探针(TCP+TLS 状态与耗时)`、`代理探针(状态与耗时)`、`诊断说明(如 TLS SNI 重置)`。
   - 支持按状态筛选（全部 / 仅看直连失败 / 仅看推荐代理）和搜索过滤；停止探测后平滑衔接现有的「通配符合并 & 一键写入规则分组」流程。

---

## 7. 验证与交付标准

1. **后端编译与测试**：
   - `cargo test --manifest-path src-tauri/Cargo.toml`（Lite 全量通过）
   - `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`（Full 全量通过）
   - 新增单元测试覆盖：`ChannelKind::BrowserPort` Mihomo `IN-NAME` 规则生成与兜底直连、`/api/v1/browser/*` CRUD 与智能分组匹配、TLS ClientHello 构造与 SNI 失败识别、进程树子进程匹配。
2. **前端检查**：
   - `npm run typecheck && npm run build` 零错误。
3. **浏览器插件检查**：
   - `manifest.json` 合法性校验、JS 语法检查（`node --check`）及关键逻辑单测。
4. **文档索引同步**：
   - 运行 `node scripts/sync-agent-index.mjs` 更新渐进式索引。
