# Mei-PAC Agent Guide（渐进式入口）

> **渐进式加载原则**：本文件只保留项目核心红线与导航索引。执行具体任务时，先读对应索引再按需加载单篇文档，不要一次性把全仓文档塞进上下文。

## 项目定位
- **Mei-PAC**：跨 macOS / Windows 的白名单优先 PAC 管理软件（Tauri v2 + Rust + React/TS + Mihomo）。
- **双版本单代码库**：
  - `Lite`（默认）：仅聚焦 **PAC 生产层 + PAC 生效层**，不管理节点/订阅，只关注外部代理端口。
  - `Full`（`--features core-mihomo`）：额外启用 **代理策略层**（内置 Mihomo + 多 Clash 订阅节点池 + 单主路由端口 + 按需独立直通端口 + 固定/速度/剩余流量策略）。

## 不可违反的工程红线
1. **双版本严格隔离**：所有 Mihomo / 订阅 / 策略调度代码必须位于 `core_mihomo/` 或 `core_cmds.rs`，并用 `#[cfg(feature = "core-mihomo")]` 隔离；任何提交前必须同时通过 Lite 与 Full 编译测试。
2. **白名单优先与无阻塞 PAC**：未命中白名单一律 `DIRECT`；PAC 中禁止对域名调用同步 `dnsResolve()`。
3. **零提权与零 MITM**：不装 TUN、不装提权守护进程、不解密 HTTPS 流量。
4. **防断网与防漂移**：接管系统代理前必须持久化快照并在退出/崩溃重启时恢复；「固定节点」策略节点失效默认阻断并告警，绝不静默漂移；诊断模式强制带硬超时恢复。
5. **安全红线**：业务端口支持 `LoopbackOnly / LanAll / Custom(IpAddr)` 监听策略，但 Mihomo Controller API **始终强制仅绑定 `127.0.0.1` + 随机 secret**。

## 渐进式文档索引（按需加载）
| 你要做什么 | 先读这个（轻量索引 / 规范） |
|---|---|
| 了解全仓规格、计划、ADR、设计稿 | [docs/INDEX.md](docs/INDEX.md) |
| 检索项目历史决策、约定、避坑记忆 | [.agent/memory/INDEX.md](.agent/memory/INDEX.md) |
| 修改 Rust 后端 (`src-tauri/`) | [.agent/rules/rust-backend.md](.agent/rules/rust-backend.md) |
| 修改前端界面 (`src/`) | [.agent/rules/frontend-ui.md](.agent/rules/frontend-ui.md) |
| 更新规格 / 计划 / 记忆 / 维护索引 | [.agent/rules/sdd-workflow.md](.agent/rules/sdd-workflow.md) |

## 常用校验命令
- 刷新渐进式索引：`node scripts/sync-agent-index.mjs`（pre-commit 钩子也会自动执行）
- Lite 后端测试：`cargo test --manifest-path src-tauri/Cargo.toml`
- Full 后端测试：`cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`
- 前端检查：`npm run typecheck && npm run build`
