# 建筑体块：楼层表、业态、窗墙比与 arch_mass.* 工具

> 体块插件（`bio-plugin-arch-mass`）面向"建筑方案"：把场景里的体块标注成建筑单体（业态/计容/窗墙比/是否逐层切片），维护项目层表与正交轴网，并用 M0 水平剖切内核给出**逐层面积**与**体形系数**。`arch_mass.*` 工具读写这些语义，指标插件的精确面积也来自这里；口径是 **mm、Z 向上**，逐层面积来自**三角网格切片**（不是 AABB 估算），体形系数 = 外表面积 / 体积（1/m，只对闭合体块有效）。

## 1. 边界先弄清

- 体块插件**只装配到 `arch-scheme`**；`modeling`、`cad-only`、`struct`、`bim` 里没有「体块」页签（`order 91`）、体块面板与这些工具。
- 语义不写在几何对象上：整份记录存成文档级 `userStrings['bio.arch-mass.doc.v1']`，包含层表、`{bodyId: BuildingSpec}` 与正交轴网。一次写 = **一条 undo**；读-改-写由 document store 完成。
- 工具**不修改网格**：只读写语义与做只读计算；视口叠加层（标高线/轴网/楼板线）是本插件自建的几何，不动 cad3d 网格。
- 逐层面积由叠加层算过并缓存；跨插件只读服务 `arch-mass.context.v1` 暴露 `get()` / `subscribe()` / `getFloorAreas()`，指标插件只读它，**不 import 本插件内部模块**。

## 2. 六条工具与推荐顺序

| 步骤 | 工具 | impact | 说明 |
|---|---|---|---|
| 1 | `arch_mass.get_context` | `read` | 先读：层表（id/名称/底标高/层高/层顶，mm）、已标注单体（业态/计容/窗墙比/切片开关）、轴网、已标注体块数 |
| 2 | `arch_mass.set_levels` | `reversible` | 写项目层表；底标高严格递增、层与层不重叠，层高 > 0（一条 undo） |
| 3 | `arch_mass.assign_building` | `reversible` | 给体块分配业态/计容/计容系数/窗墙比/是否逐层切片；只覆盖传入字段（一条 undo） |
| 4 | `arch_mass.compute_floor_areas` | `read` | 用 M0 切片算逐层面积（层中切片，m²），失败层给 reason |
| 5 | `arch_mass.shape_coefficient` | `read` | 外表面积 / 体积 / 体形系数（1/m）；未闭合体块明确失败 |
| 6 | `arch_mass.set_wwr` | `reversible` | 写整栋 / 按朝向 / 立面分段窗墙比；越界与重叠拒绝（一条 undo） |

推荐顺序：先 `arch_mass.get_context` 看有没有层表与已标注体块；没有层表先 `set_levels`，再 `assign_building` 标注（`enableLevels` 保持 true 才参与逐层切片）；需要核对面积用 `compute_floor_areas`，需要核对体形用 `shape_coefficient`；窗墙比用 `set_wwr` 一次写清（整栋/朝向/分段三选一，不要混着猜）。指标插件的 `metrics.*` 会自动读取这里发布的逐层面积。

## 3. 口径（模型最容易搞错的地方）

- **单位 mm、Z 向上**：`elevation` / `height` / `from` / `to` 都是 mm；结果面积 m²（1 m² = 1e6 mm²）、体积 m³（1 m³ = 1e9 mm³）只是读数。
- **层表约束**：按 `elevation` 严格递增，下一层底 `>=` 上一层顶（可留空缝，不可重叠）；`height > 0`；`id` 唯一、`name` 非空。非法层表整条拒绝，不钳制。
- **逐层面积 = 三角网格切片**：每层在**层中**（层底 + 层高 × 0.5）水平剖切，交线闭合成环后求平面面积；开链**不猜**（该层 `ok:false` 并给 reason，面积记 0）。
- **立面面积 = 法向分类**：法向与朝向夹角**严格小于 45°**（`n̂·d > √2/2`）的三角形面积之和，按立面高度区间 `[from, to]`（mm，闭区间）裁剪；不是把斜面投影到竖直面。无匹配三角形 → 面积 0 + warning，不拿包围盒补值。
- **窗墙比三字段共存**：`wwr` 是整栋缺省值、`wwrByOrientation` 是按朝向（`north/east/south/west`）、`facades` 是带 `from/to` 的立面分段（`N/E/S/W`）；校验 0–1，**同朝向分段不得重叠**（相邻合法）。
- **体形系数 = 外表面积 / 体积（1/m）**：不做任何经验折算。先做半边拓扑检查（每条边恰好 2 个三角形、方向相反），未闭合/非流形/体积 ≤ 0 → 失败，**不返回负数**。注意：任务书里"10×10×6 立方体表面 600 m²"是笔误——正确外表面积是 2(ab+bc+ca)=**440 m²**。
- **计容**：`counted:false`（架空/避难）的面积计入总建面但不计容；`grossFactor` 缺省 1。

## 4. 与指标插件联调（`metrics.*`）

- 指标插件每次重算先读 `arch-mass.context.v1` 的 `getFloorAreas()`；某体块 `enableLevels !== false` 且有正面积层时，总建面/计容用**逐层面积之和**（方法 `sliced`、`methods.exact:true`）。
- 没有服务 / `getFloorAreas()` 返回 `null` / 切片全空 / `enableLevels:false` → **逐体块回退** AABB 估算（方法 `estimated`），`warnings` 写明原因；`metrics.get_kpis` 的 `caliber.floorAreaSource` 会标 `arch-mass` 或 `aabb-bbox`。
- 基底面积仍是 AABB 包围盒（建筑密度的口径不因逐层切片而变）；净用地仍来自 `site.context.v1`。

## 5. 常见失败与修正

- `文档还没有标高表` → 先 `arch_mass.set_levels`；层表为空时 `compute_floor_areas` 不猜层数。
- `体块「…」标注为不参与逐层切片（enableLevels:false）` → 用 `assign_building` 把 `enableLevels` 设为 true，或不要对它调用逐层面积。
- `场景网格里没有 bodyId「…」` → 先用 `get_context` 或 `cad.get_state` 确认场景里真实存在的 bodyId；不伪造 id。
- `网格未闭合：N 条边只被 1 个三角形共享…` → 体形系数需要闭合实体；让用户修模/补面后再算，不要拿开网格硬算。
- `立面分段与已有区间重叠` → 先删/调已有分段；工具不静默合并，也不覆盖人工面积之外的旧值。
- `wwr 必须是 0–1` → 越界整条拒绝，不钳制。
- `没有 arch-mass.context.v1 服务`（指标侧）→ 不是错误，面积会回退 AABB 估算并标 `exact:false`。

## 相关工具（真实名）

- `arch_mass.get_context`：读层表 / 已标注单体 / 轴网摘要与已标注体块数（只读）。
- `arch_mass.set_levels`：写项目标高表（一条 undo，非法层表整条拒绝）。
- `arch_mass.assign_building`：给体块分配业态/计容/窗墙比/切片开关（一条 undo）。
- `arch_mass.compute_floor_areas`：用三角网格切片算逐层面积（只读，失败层给 reason）。
- `arch_mass.shape_coefficient`：外表面积 / 体积 / 体形系数（1/m，未闭合明确失败）。
- `arch_mass.set_wwr`：写整栋 / 按朝向 / 立面分段窗墙比（越界与重叠拒绝）。
- 下游：`metrics.get_kpis` / `metrics.diagnose_over_limit` 消费这里的逐层面积与业态；`cad.get_state` / `cad.list_objects` 找场景体块。
