# P204 真实模型端到端验收（DeepSeek → 工具 → 读回填）

> 状态：**通过（2026-11-29）**
> 关联：[p189-ai-client-tools.md](p189-ai-client-tools.md)、[p203-ai-tools-phase3.md](p203-ai-tools-phase3.md)。
> 验收：`docs/ui-mockups/real/p204-ai-e2e.mjs`（13/13）、`p204-verify-log.txt`。

## 场景

arch-scheme + DeepSeek `deepseek-flash` + 客户端 52 个 `cad.*` 工具；提示词：

> 创建一条从坐标 (0,0,0) 到 (1,0,0) 的直线。创建后读取文档，用一句话告诉我这条线的长度。

## 实测结果

1. 模型选择 `cad.create_line`，生成 2 项变更提案（start/end）；
2. 提案应用后文档出现 `pt-1 (0,0,0)`、`pt-2 (1,0,0)`、`cv-1` 线；
3. 模型继续调用 `cad.get_state` / `cad.list_objects` 读回，回复长度 **1 m**（按端点坐标计算，未伪造内核字段）；
4. UI 记录 `cad.create_line → 已完成`；
5. 0 pageerror、0 非预期 console error；一条 undo 可回退。

**结论：真实模型（DeepSeek）→ 工具选择 → 确认 → 执行 → 结果回填的端到端链路已打通。**
