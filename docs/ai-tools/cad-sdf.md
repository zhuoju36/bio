# SDF 客户端树：建基元、组合、变换、分辨率、预览与转网格

> SDF 树只在**当前页面会话**里：不进几何文档 schema、没有 undo、刷新即丢；只有 `cad.sdf_to_mesh` 会把结果写成文档网格（一条 undo）。转出的是 Dual Contouring 近似网格，不是 B-rep 实体。

## 1. 边界先弄清（它和普通几何工具不一样）

- SDF 对象 id 是 `sdf-1`、`sdf-2`…，只在 `cad.sdf_get_state` 里可见；它们**不是**文档对象，`cad.list_objects` 看不到。
- 树编辑（建体/组合/变换/分辨率/范围/选择）只改页面内存：`impact: reversible` 指“可再建、可重来”，但**没有撤销栈**——错误操作只能手工重建。
- `cad.sdf_delete` 标 `impact: irreversible`：会话里删掉的对象无法撤销；AI 面板会先要求用户确认。
- 刷新/关闭页面会丢整棵树；文档里已经转出的网格不受影响。
- 预览与转网格都作用于**当前选中对象**；`cad.sdf_select` 切换选中，带 `id` 的预览/转网格工具会先切过去。

## 2. 创建基元

`cad.sdf_create_primitive` 的 `kind` 决定必填参数（单位米、右手坐标、Z 向上）：

| kind | 必填 | 说明 |
|---|---|---|
| `sphere` | `r` | 球半径 |
| `box` | `size` | 全尺寸 `[x, y, z]`，各 > 0 |
| `cylinder` | `r`、`h` | 轴向 Z，中心在原点 |
| `cone` | `r1`、`r2`、`h` | 底/顶半径，可一端为 0，但不能同时 0 |
| `torus` | `R`、`r` | 大半径与管半径，绕 Z |
| `plane` | `normal` | 无限半空间；`offset` 可选（米） |

每个基元是一个**独立对象**，不会自动并到当前树；要组合请显式走第 3 节。参数非法时返回 SDF 校验器的原文（例如“球半径 r 必须是大于 0 的有限数字（米）”），不会创建半个对象。

## 3. 组合

- `cad.sdf_combine`：`op` 接受 `union` / `smoothUnion` / `subtract` / `intersect`。
- 两个输入用 `idA`、`idB` 点名，必须不同；**源对象保留**，结果是一个新 SDF 对象。
- `smoothUnion` 必须给 `k`（过渡带宽，米，> 0）；其余 op 不接受/不需要 `k`。
- `subtract` 是 `a − b`：a 保留、b 被挖掉；`intersect` 常用于“无限平面 ∩ 盒”切出有限块。

## 4. 变换

`cad.sdf_transform` 对指定对象包一层变换，**替换该对象的根节点**（不新建对象）：

| op | 参数 | 说明 |
|---|---|---|
| `translate` | `by` | 平移量（米） |
| `rotate` | `eulerDeg` | X/Y/Z 欧拉角（**度**，工具内部转弧度，按 Rz·Ry·Rx） |
| `scale` | `scale` 或 `by` | `scale` 是均匀系数；`by` 是三轴系数（各 > 0） |
| `offset` | `amount` | 米；正外扩、负内缩 |

非均匀缩放的 SDF 是近似距离，但符号与体积仍正确；连续变换会叠加在同一棵树上。

## 5. 分辨率与求解范围

- `cad.sdf_set_resolution`：目标最长轴 cell 数，64–256 的整数。交互预览建议 64–96；转正式网格再调高，代价是三角数与耗时上升。
- `cad.sdf_set_bounds`：设置**无界树**（例如单独平面）的求解包围盒；有限树仍用自动推导的内容包围盒，`min` 各分量必须小于 `max`。
- 两者都会清掉旧预览（数值变了画面必须重算），只改会话、不写文档。

## 6. 预览

- `cad.sdf_preview` 对当前选中（或 `id` 指定）对象做 Dual Contouring，返回顶点/三角/分辨率/cells/耗时与 `cached`。
- `impact: read`：结果只进会话预览与视口，不写文档、不占 undo。
- 无界树没给足够范围、网格为空、内核超时都会原文返回（`sdf-mesh-empty` / `sdf-mesh-timeout` 等）；按提示调范围/分辨率/换基元，不要重复同一个调用。

## 7. 转网格（唯一写文档的动作）

- `cad.sdf_to_mesh`：先复用同树同参数的预览，没有就补一次；成功后把预览网格写成**文档网格对象**（`kind:'mesh'`），返回新 `id` 与 `vertexCount/triangleCount/resolution`。
- 一条 undo：转出后可用应用内 Ctrl+Z 撤销；SDF 树保留，可再次转换。
- 转出后预览会被清掉（避免同一份三角网在场景里存两份）；要再转换重新预览即可。
- 几何文档未加载时拒绝（`sdf-geo-not-loaded`），不会凭空建对象。

## 8. 推荐工作流

1. `cad.sdf_get_state` 看现有对象与选中项（开始时通常为空）。
2. 建 1–2 个基元（如球 + 盒），需要过渡圆角就用 `smoothUnion`。
3. 用 `cad.sdf_transform` 摆到目标位置/尺寸。
4. `cad.sdf_set_resolution` 调细，`cad.sdf_preview` 确认三角数与外观。
5. `cad.sdf_to_mesh` 落到文档；之后按网格工具继续（`cad.mesh_measure` / `cad.mesh_stats` / `cad.mesh_repair`）。
6. 需要清理会话对象时用 `cad.sdf_delete`（不可撤销，先确认不再需要）。

## 9. 失败与确认口径

- 树编辑失败不影响已有对象：SDF 校验器在创建/组合/变换前逐项检查，返回可操作中文。
- `cad.sdf_delete` 是唯一 `irreversible` 的 SDF 工具；其余树编辑是 `reversible`（会话内可重建），`cad.sdf_preview` / `cad.sdf_get_state` 是 `read`。
- 不要用 SDF 工具去改文档对象：文档网格用 `cad.mesh_measure` / `cad.mesh_stats` 等网格工具，B-rep 用 `cad.fillet_body` 等实体工具。
- AI 面板看到的 SDF 树与用户眼前的面板是**同一个会话实例**；不要假设有第二棵树。

## 相关工具（真实名）

cad.sdf_get_state、cad.sdf_create_primitive、cad.sdf_combine、cad.sdf_transform、cad.sdf_set_resolution、cad.sdf_set_bounds、cad.sdf_select、cad.sdf_delete、cad.sdf_preview、cad.sdf_to_mesh
