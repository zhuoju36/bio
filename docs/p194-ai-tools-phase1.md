# P194 AI CAD 工具阶段 1（曲线/变换/图层/选择）

> 状态：**完成（2026-11-29）**
> 关联：[p189-ai-client-tools.md](p189-ai-client-tools.md)、[p185-ai-script.md](p185-ai-script.md)。
> 验收：`docs/ui-mockups/real/p194-acceptance.mjs`（105/105）。

## 1. 工具表 10 → 29

新增 19 条，namespace `cad`，原 10 条顺序不变：

| 类别 | 工具 |
|---|---|
| 曲线 | `create_arc`、`create_ellipse`、`offset_curve`、`trim_curve`、`split_curve`、`join_curves`、`project_point`、`intersect_curves` |
| 变换 | `move_objects`、`rotate_objects`、`scale_objects`、`copy_objects` |
| 图层 | `list_layers`、`create_layer`、`update_layer`、`set_current_layer`、`assign_layer`、`delete_layer` |
| 选择 | `select_objects` |

impact：read = get_state/list_objects/get_selection/list_layers；irreversible = delete_objects；其余写工具 reversible（delete_layer 可 undo）。

## 2. 实现

- 全部复用现有 session/纯函数（`curveEditUnavailableReason`、`joinPolylines`、`buildJoinScriptActions`、`buildSplitPayloads`、`buildProjectPointPayload`、`curveSession.intersectObjects`、`buildTransformPatches`、`buildCopyPayload`）；
- 连接用 script 事务（create+delete）一条 undo；分割/交点批量一条 undo；投影 <1e-6 不新增；复制 id 预测不一致自动 undo；
- 参数表 ParamShape；union 不支持时 create_arc/create_ellipse 以坐标数组为主形式并允许点 id（description 说明不能混用）；ellipse rotation 度→弧度；
- 新对象进当前层（未加 layerId 参数）。

## 3. 实测（p194 105/105）

- `aiTools()` 29 条、impact 正确；19 条工具逐个调用；
- join undo 还原、图层删除 undo、当前层/在用层/最后层 409 原文；
- delete_objects 未确认被 `requiresConfirmation` 拦截且文档零变化；
- 377 client tests 全绿；0 pageerror/0 非预期 error（4 条预期 503/409）。

## 4. 限制

- 未加 layerId 创建参数；update_layer 只放行 name/color/visible/locked；
- 曲面/B-rep/网格/交换工具留阶段 2/3；
- `ParamShape` union 限制仍在。
