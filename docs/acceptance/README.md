# 验收档案（历史记录）

本目录保存各 P 任务的验收证据与说明（日志、结果摘要、截图说明、真机脚本输出）。
**它们是当时的记录，不是现行契约**：

- 2026-12-04 起结构文档模型为 **v7**（`joints` 一等实体，见
  [ADR-0056](../adr/0056-struct-document-v7-joints-first.md)）。
- 本目录较早的验收说明里出现的 `points` / `corners` / `vertices`、`nodeRefs`、
  `isolatedNodes`、`member-end`、`snapshot()` 等字段属于**v6 口径**，保留原样以
  保持证据真实；按 v6 形状断言的验收脚本由另一分支统一迁移（任务书口径 49 个）。
- 现行契约以 `docs/ai-tools/`、`docs/struct-data-inventory.md` 与 ADR-0056 为准；
  代码 / 文档冲突时以代码为准，并登记到
  [`docs/schema-v3-joints-refactor-plan.md`](../schema-v3-joints-refactor-plan.md) §11.2。
