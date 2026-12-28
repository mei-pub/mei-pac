---
title: 项目核心决策记忆
summary: 记录已与用户拍板的关键架构、产品与边界决策，避免后续会话重复讨论或翻案。
tags: [memory, decisions, product, architecture]
updated: 2026-12-29
---

# 项目核心决策记忆

- **技术栈**：Tauri v2（Rust 后端 + React/TS 前端）+ Mihomo Sidecar（仅 Full 版）。
- **双版本边界**：Lite 版始终只聚焦 PAC 生产与生效、只关注外部端口，绝不管理节点/订阅；Full 版启用代理策略层。
- **三层解耦**：PAC 生产层（唯一 `rules.json`）→ PAC 生效层（编译、HTTP 服务、系统代理）→ 代理策略层（仅 Full 版，单主路由端口 + 任意策略通道按需暴露独立直通端口）。
- **多订阅与策略**：Full 版支持多 Clash YAML 订阅（`proxies` + `proxy-providers`）合并统一节点池，策略通道支持「固定节点（失效默认阻断防漂移）」「速度优先（带防抖）」「剩余流量充足优先（解析 `Subscription-Userinfo` + 手动额度兜底）」。
- **监听策略**：不写死 `127.0.0.1`，PAC 服务、主端口、独立端口均支持本机/局域网/自定义 IP；Mihomo Controller API 强制仅绑定 `127.0.0.1` + 随机 secret。
- **双模式探测**：自动探测支持「增量发现（基于已配置 PAC）」与「全量发现（纯 Direct）」。
- **执行方式**：用户选定 Subagent-driven，且在写业务代码前必须先完成视觉与交互设计确认。
