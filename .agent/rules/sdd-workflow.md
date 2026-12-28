---
title: SDD 与渐进式记忆维护规范
summary: 规范 Spec-Driven Development 流程、Markdown frontmatter 书写格式以及自动索引维护机制。
tags: [rules, sdd, memory, index]
updated: 2026-12-29
---

# SDD 与渐进式记忆维护规范

## 1. Spec-First 流程
- 重大架构或交互变更，先更新 `docs/specs/`、新增 `docs/adr/` 或更新 `docs/design/`，再改代码。
- 禁止在未同步 Spec 的情况下悄悄改变核心行为（如 PAC 优先级、系统代理接管策略、双版本边界）。

## 2. Frontmatter 规范（供自动索引脚本解析）
所有放在 `docs/` 与 `.agent/memory/` 下的 Markdown 文件（自动生成的 `INDEX.md` 除外）均应包含 YAML frontmatter：
```yaml
---
title: 简短标题
summary: 一句话摘要，说明何时应该按需读取本文件
tags: [tag1, tag2]
updated: YYYY-MM-DD
---
```

## 3. 自动索引维护
- 运行 `node scripts/sync-agent-index.mjs` 会自动扫描 `docs/` 与 `.agent/memory/` 并重建 `docs/INDEX.md` 与 `.agent/memory/INDEX.md`。
- `.githooks/pre-commit` 已启用自动同步：提交时若检测到文档或记忆变更，会自动刷新索引并 `git add` 进本次提交。
- 禁止手动编辑自动生成的 `INDEX.md` 文件。
