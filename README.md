# Mei-PAC（Mei PAC & MeiRoute）

跨 macOS / Windows 的白名单优先 PAC 管理与多策略路由桌面客户端，基于 **Tauri v2 + Rust + React/TypeScript + Mihomo** 构建。

## 双版本单代码库

本项目通过 Cargo feature（`core-mihomo`）与 Tauri 叠加配置在同一代码库中构建两个独立发行版本：

| 版本 | 产品名称 | 定位 | 构建配置 |
|---|---|---|---|
| **Lite（默认）** | **Mei PAC** | 纯 PAC 生产与生效管理，对接用户已有的外部代理端口（如 Clash / V2Ray / Sing-box） | `src-tauri/tauri.conf.json` |
| **Full** | **MeiRoute** | 在 Lite 基础上内置 Mihomo 代理核心，支持多 Clash 订阅节点池、策略通道与按需独立直通端口 | `src-tauri/tauri.full.conf.json` + `--features core-mihomo` |

## 三层解耦架构

1. **PAC 生产层**：单一规则源（预设模板 + 用户分组叠加），编译生成白名单优先、无阻塞的 `proxy.pac`（未命中一律 `DIRECT`，严格禁止对域名调用同步 `dnsResolve()`）。
2. **PAC 生效层**：本地轻量 HTTP 服务承载 `/proxy.pac`（自动按请求 Host 重写代理地址）与系统代理接管器（接管前持久化快照，退出或崩溃重启自动恢复，防止断网）。
3. **代理策略层（仅 MeiRoute）**：内置 Mihomo Sidecar，提供多 Clash 订阅命名空间隔离、单主多策略路由端口 + 按需独立直通端口，以及固定节点 / 速度优先 / 剩余流量策略调度。

## 核心特性

- **智能连接与白名单规则**：按应用分组管理域名/后缀规则，支持 HTTPS 路径剥离、规则去重与实时 PAC 预览测试。
- **增量 / 全量自动探测**：一键开启带硬超时保护的临时诊断模式，通过本地观测口捕获增量或全量域名并执行批量代理探测，勾选即可写入应用分组并立即生效。
- **策略通道与独立直通端口（MeiRoute）**：
  - 支持导入多个 Clash 订阅并自动命名空间隔离，避免节点重名冲突；
  - 支持 **固定节点**（节点失效默认阻断并告警，绝不静默漂移）、**速度优先**、**剩余流量优先** 三种策略；
  - 任意策略通道可按需暴露独立直通端口，供终端、浏览器容器或指定工具直连固定出口。
- **可配置监听策略与安全红线**：
  - 业务端口（PAC 服务 / 主代理端口 / 独立端口）支持 `仅本机 (127.0.0.1)`、`局域网全网卡 (0.0.0.0)` 与 `自定义 IP`；
  - Mihomo Controller API **始终强制仅绑定 `127.0.0.1` + 随机 Secret**；
  - 零提权（不装 TUN / 不装系统守护进程）、零 MITM（不解密 HTTPS 流量）。

## 本地开发、测试与构建

### 环境要求

- Node.js 22+
- Rust stable（含目标平台工具链）
- macOS（Xcode Command Line Tools）或 Windows（MSVC Build Tools + WebView2）

### 常用命令

```bash
# 安装前端依赖
npm ci

# 启动开发模式
npm run dev:lite          # 启动 Mei PAC (Lite)
npm run dev:full          # 启动 MeiRoute (Full，需先下载 Mihomo sidecar)

# 下载固定版本的 Mihomo sidecar（仅 MeiRoute 需要）
node scripts/fetch-mihomo.mjs --dry-run
node scripts/fetch-mihomo.mjs --target aarch64-apple-darwin
# 可选指定版本：--version v1.19.10 或设置环境变量 MIHOMO_VERSION

# 运行全量测试与类型检查
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo
npm run typecheck && npm run build

# 构建桌面安装包
npm run build:lite        # 构建 Mei PAC
npm run build:full        # 构建 MeiRoute（需先执行 fetch-mihomo.mjs）
```

## 工程文档与渐进式索引

项目采用 SDD（Specification-Driven Development）与渐进式 Agent 文档索引：

- 项目工程红线与入口导航：[AGENTS.md](AGENTS.md)
- 全仓规格、ADR、UI/UX 设计与实现计划索引：[docs/INDEX.md](docs/INDEX.md)
- 历史决策与避坑记忆索引：[.agent/memory/INDEX.md](.agent/memory/INDEX.md)
- 刷新渐进式索引：`npm run sync:index`
