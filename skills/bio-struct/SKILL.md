---
name: bio-struct
description: Structural engineering modeling, validation, finite-element solving (femrs native sidecar / optional WASM), result querying, GB code design checks (steel/concrete/aluminum/timber), and S2K/DXF/CSV export via BiO Headless HTTP API.
---

# BiO 结构工程无头 Skill（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 从工具注册表与 `docs/ai-tools/*.md` 生成（单一真相源）。
> 连接方式与鉴权请先阅读 [`../bio-headless/SKILL.md`](../bio-headless/SKILL.md)。

## 1. 适用前提与命名空间

- 确保目标 BiO Headless 实例已激活 `struct` profile（必要时先 `POST /api/profile/switch {"profileId":"struct","confirm":true}`）。
- 当前默认无头可用结构服务端工具共 **130** 个：`struct.*` (84)、`help.*` (2)、`steel.*` (11)、`concrete.*` (11)、`aluminum.*` (11)、`timber.*` (11)（另有 `python.*` 沙箱按运行态暴露；依赖浏览器视口的工具已自动剔除）。
- 多高层结构 Addon（可选，另有 **4** 个工具）：默认 `struct` profile 不包含；安装 `@building-in-one/bio-bundle-addon-struct-multistory` 后，`struct.list_storeys` / `struct.set_storey_groups` / `struct.propose_storeys` / `struct.storey_metrics` 才会出现在 `GET /api/tools`。手册见 [docs/ai-tools/multistory.md](../../../../docs/ai-tools/multistory.md)。
- **精确参数与必填项永远以运行期 `GET /api/tools` 或 `GET /api/openapi.json` 为准**，本 Skill 只负责工作流、物理口径与避坑指南。

## 2. 不可违背的工程红线

1. **SI 基准单位**：长度 `m`、力 `N`、应力 `Pa`、质量 `kg`、转角 `rad`（勿将 mm / kN / MPa 数值直接写入）。
2. **结果不入文档**：编辑模型后旧结果立即过期（`stale: true`），必须重新求解后才能读取内力、反力或运行规范验算。
3. **求解闸门**：`struct.run` / `struct.run_staged` 仅在服务端开启 `--allow-solve`（`BIO_ALLOW_AGENT_SOLVE=1`）时经 `/api/tools/call` 可用；否则走 `POST /api/solve` 或提示用户求解。
4. **确认闸门**：`reversible`（改内存文档）与 `irreversible`（写盘/导出）工具的确认取决于 `--confirm-policy`；`require` 模式下必须在请求体顶层传 `"confirmed": true`。
5. **RSA 包络口径**：含反应谱工况的 `linear-add` 组合结果在 `envelopes` 中以逐分量 `min/max/governing` 表达，绝不能当普通静力叠加解读。

## 3. 标准闭环工作流

1. **建/开项目**：通过 `struct.new_project` / `struct.open` 建立或打开工程，或先 `struct.get_document_stats` 摸清现状。
2. **建模与定义**：按「材料 → 截面 → 构件/节点 → 支座/连接 → 荷载工况/荷载/组合」顺序调用写工具。
3. **只读自检**：调用 `struct.validate` 确认 0 条 error（有 `issues` 按提示自修正）。
4. **有限元求解**：调用 `struct.run`（需 `--allow-solve`）或 `POST /api/solve`（底层优先走 ADR-0080 原生 `femrs --sidecar-v2`）。
5. **查结果与验算**：调用 `struct.query_result`、组合重算与 `steel.*` / `concrete.*` / `aluminum.*` / `timber.*` 规范设计工具。
6. **保存与导出**：按需调用 `struct.save` / `struct.export_s2k` / `struct.export_dxf` / `struct.export_csv`（均受 `--workspace-root` 约束）。

## 4. 渐进式参考文档（按需读取）

- [references/topics-index.md](references/topics-index.md) — 全部无头结构工具速查表（按影响面与主题索引）
- [references/workflow.md](references/workflow.md) — 总览、标准建模工作流与常见错误排错
- [references/modeling.md](references/modeling.md) — 构件/截面/材料、荷载/工况/组合、支座/连接、分组/阶段与导入导出
- [references/analysis-design.md](references/analysis-design.md) — 求解结果口径与钢/混/铝/木规范设计插件说明
