---
title: 工程约定与命名记忆
summary: 记录端口段、文件命名、前后端约定与本地环境信息。
tags: [memory, conventions, env]
updated: 2026-12-29
---

# 工程约定与命名记忆

- **默认端口建议段**：
  - 本地 PAC HTTP 服务：`17888`（冲突顺延）
  - 临时诊断观测口：`17889`（仅诊断期开启）
  - Full 版 Mihomo 主多策略路由端口：`17890`
  - Full 版 Mihomo Controller API：随机空闲端口或 `17899`（强制 `127.0.0.1` + 随机 secret）
  - Full 版按需独立直通端口：`17900+`（用户可自定义，校验无冲突）
- **命名空间约定**：多订阅节点池统一使用 `sub_<sub_id>::<node_name>`；Mihomo 策略通道组名统一使用 `ch_<channel_id>`。
- **本机环境现状（2026-12-29）**：macOS，`/opt/homebrew/bin/node` 与 `npm` 已安装；`rustc`/`cargo` 尚未安装，进入代码实现前需安装 `rustup`。
