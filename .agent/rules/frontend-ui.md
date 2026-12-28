---
title: 前端 UI/UX 与工程规范
summary: 定义 src/ 下的 React/TypeScript 组件规范、Lite/Full 条件渲染红线、视觉 Token 遵循与状态同步规范。
tags: [rules, frontend, react, ui]
updated: 2026-12-29
---

# 前端 UI/UX 与工程规范

## 1. 视觉与交互一致性
- 所有页面样式、色彩、间距、状态徽章与交互流程必须严格遵循 `docs/design/ui-ux-spec.md`（经用户确认的视觉与交互规范）。
- 支持浅色/深色主题跟随系统，确保状态指示（白名单 / 全局 / 直连 / 诊断中 / 节点失效阻断）高辨识度且不刺眼。

## 2. Lite / Full 条件渲染红线
- 启动时通过 `get_app_capabilities()` 获取 `has_embedded_core`。
- 当 `has_embedded_core === false`（Lite 版）时：
  - 彻底隐藏「策略通道与端口」「订阅与节点池」导航与所有节点/策略选择器控件；
  - 规则分组仅绑定「外部代理端口」，绝不出现任何 Mihomo 或节点相关文案。

## 3. 类型与 IPC 约束
- 所有 Tauri `invoke` 调用统一收敛在 `src/api/tauri.ts`，请求/响应类型与 `src/types/ipc.ts` 保持强类型同步，禁止在页面组件里散落裸 `invoke`。
- 修改后必须通过 `npm run typecheck && npm run build`。
