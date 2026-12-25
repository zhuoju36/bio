# P202 AI CAD 工具阶段 2（曲面 / B-rep）

> 状态：**完成（2026-11-29）**
> 关联：[p194-ai-tools-phase1.md](p194-ai-tools-phase1.md)、[p180-solid-mesh-api.md](p180-solid-mesh-api.md)。
> 验收：`docs/ui-mockups/real/p202-acceptance.mjs`（134/134）。

## 1. 工具表 29 → 43

新增 14 条（namespace `cad`）：
- 曲面：`create_planar_surface`、`create_revolve_surface`、`create_loft_surface`、`create_sweep_surface`、`create_patch_surface`、`sew_surfaces`、`trim_surface`
- B-rep：`fillet_body`、`chamfer_body`、`shell_body`、`offset_body`、`thicken_body`、`section_bodies`、`list_bodies`
- impact：read = list_bodies；其余写工具 reversible（曲面文档可 undo；brep 结果可 dispose）；删除对象仍 irreversible。

## 2. 实现

- index 创建 surfaceSession/brepSession 后注入 `createCadClientTools`；
- 曲面创建复用 `geo-surface-commands` 的 payload/可用性；sew/trim 用 `surfaceSession.ensure` + `brepSession.apply/adopt`；
- B-rep 工具接受显式 `bodyId`，调用 `/api/solid/brep`，返回 brepId/area/volume/faceCount/valid；
- 错误原文 `{ok:false,error}`，不伪造数字。

## 3. 实测（p202 134/134）

- 曲面五种创建 + sew（area 16）+ trim（area 8）；B-rep fillet/chamfer/shell/offset/section 成功，thicken 对实体 422 原文；
- 工具表 43 条、impact 正确；
- 482 client tests；0 非预期 error。

## 4. 限制

- B-rep 工具需调用方提供 bodyId（`list_bodies` 可用时由客户端列出；AI 无法凭空创建 body）；
- brep 结果仍是会话态，未写回文档；
- glTF/网格/3dm 工具留阶段 3。
