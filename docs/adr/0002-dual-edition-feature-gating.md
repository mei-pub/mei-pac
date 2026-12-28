---
title: ADR-0002 单代码库双版本编译隔离（Lite vs Full）
summary: 使用 Cargo feature core-mihomo 与 Tauri 叠加配置实现 Lite（纯 PAC）与 Full（含 Mihomo）零侵入隔离。
tags: [build, tauri, cargo-features, lite, full]
updated: 2026-12-29
---

# ADR-0002: 单代码库双版本编译隔离（Lite vs Full）

## 状态
已采纳（2026-12-29）

## 背景
产物需要同时提供 Lite 版（纯 PAC 生产与生效，不管理节点、只关注外部端口，体积极小）和 Full 版（内置 Mihomo 代理策略层）。

## 决策
1. **Rust 编译隔离**：`src-tauri/Cargo.toml` 默认不启用 `core-mihomo`；所有 Mihomo 订阅、Sidecar、配置生成与策略调度代码集中在 `src-tauri/src/core_mihomo/` 与 `commands/core_cmds.rs`，严格使用 `#[cfg(feature = "core-mihomo")]` 隔离。
2. **Tauri 打包隔离**：`tauri.conf.json` 定义 Lite 版（无 `externalBin`）；`tauri.full.conf.json` 叠加覆盖产品名与 `externalBin: ["binaries/mihomo"]`。
3. **前端条件渲染**：前端启动时查询 `get_app_capabilities()`，根据 `has_embedded_core` 决定挂载「外部代理端口」还是「策略通道与端口 + 订阅与节点池」。

## 后果
- Lite 版安装包无 Mihomo 二进制与相关依赖，保持 ~5–10MB 极致轻量。
- 所有 CI/本地改动必须同时通过 `cargo test`（Lite）与 `cargo test --features core-mihomo`（Full）。
