---
title: Rust 后端开发规范
summary: 定义 src-tauri 下的模块边界、core-mihomo 特性隔离、跨平台条件编译与 TDD 测试要求。
tags: [rules, rust, tauri, backend]
updated: 2026-12-29
---

# Rust 后端开发规范

## 1. 模块与特性隔离
- Lite 与 Full 共享模块：`model/`、`storage/`、`pac/`、`sysproxy/`、`discovery/`、`commands/{pac_cmds,discovery_cmds}.rs`。
- Full 专属模块：`core_mihomo/`、`commands/core_cmds.rs`，必须标注 `#[cfg(feature = "core-mihomo")]`。
- 禁止在共享模块中无条件引用 `core_mihomo` 或 `serde_yaml` 的 Mihomo 专属逻辑。

## 2. 跨平台边界
- macOS 系统代理实现置于 `sysproxy/macos.rs`（`#[cfg(target_os = "macos")]`），Windows 实现置于 `sysproxy/windows.rs`（`#[cfg(target_os = "windows")]`）。
- 所有涉及 OS 代理写入的逻辑必须通过 `trait SysProxyDriver` 抽象，单元测试统一使用 Mock 驱动，避免污染开发机真实系统代理。

## 3. 错误处理与资源清理
- 外部 IO、网络探测、文件读写禁止使用 `unwrap()` / `expect()`（测试代码除外），统一返回结构化 `Result<T, AppError>`。
- 诊断观测口、PAC 服务与 Mihomo 子进程必须实现优雅停止逻辑，应用退出钩子需确保系统代理快照还原。

## 4. 验证门禁
- 每次修改后必须同时验证：`cargo test --manifest-path src-tauri/Cargo.toml` 与 `cargo test --manifest-path src-tauri/Cargo.toml --features core-mihomo`。
