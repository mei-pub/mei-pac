---
title: ADR-0001 三层解耦架构（PAC 生产 / PAC 生效 / 代理策略层）
summary: 确定单一规则源、单主多策略路由端口 + 按需独立直通端口，以及可配置监听策略（本机/局域网/自定义 IP）的架构边界。
tags: [architecture, pac, mihomo, multi-port, listen-policy]
updated: 2026-12-29
---

# ADR-0001: 三层解耦与单主端口 + 按需独立端口架构

## 状态
已采纳（2026-12-29）

## 背景
用户希望白名单优先分流，同时不同业务对出口节点诉求不同（固定 IP 防漂移、速度优先、剩余流量充足优先），且希望浏览器插件或局域网设备能按需直连特定策略通道。

## 决策
1. **第一层（PAC 生产层）**：维护唯一规则源 `rules.json`，规则仅绑定逻辑出口 ID（Lite 版为外部端口 ID，Full 版为策略通道 ID）。
2. **第二层（PAC 生效层）**：编译标准 `proxy.pac`，通过本地 HTTP 服务提供并管理 macOS/Windows 系统代理。Full 版白名单统一指向主路由单端口，未命中一律 `DIRECT`。
3. **第三层（代理策略层，仅 Full 版）**：
   - 1 个主多策略路由端口（`mixed-port`）承载系统 PAC 白名单，使用 Mei-PAC 从 `rules.json` 自动同步的极简路由表，剥离机场订阅自带 `rules`。
   - 任意策略通道可按需勾选「暴露独立直通端口」（Mihomo `listeners` + `proxy: ch_<id>`），绕过域名分流直接走该策略通道。
   - 所有业务端口（PAC 服务、主端口、独立端口）支持可配置监听策略（`LoopbackOnly` / `LanAll` / `Custom(IpAddr)`）；Mihomo Controller API 始终强制仅绑定 `127.0.0.1` + 随机 secret。

## 后果
- 策略调度引擎通过 Mihomo API 热切换底层节点时，本地端口不变、无需重写 PAC、零断连。
- 避免“每端口一套独立规则表”导致的心智与维护复杂度爆炸。
