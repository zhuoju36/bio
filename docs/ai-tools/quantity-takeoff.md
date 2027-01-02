# 结构工程量统计：按编组查看内外表面积、体积、重量与质量

> 工程量是当前结构项目文档的只读派生：按所选编组的成员统计构件内/外表面积（m²）、体积（m³）、重量（kN）与质量（t），不写回文档、不要求先求解；组合截面暂不计算表面积并显式进入 skipped。

## 1. 什么时候用

- 用户问“按组/楼层统计工程量”“这根梁的内外表面积、体积和重量”“导出工程量明细 CSV”时使用。
- 这是**默认内置**能力（`@building-in-one/bio-plugin-struct-quantity-takeoff` 随 `struct` 工作台提供），不需要安装多高层 Addon，也不要求先求解。
- 界面入口在独立的 Ribbon「工程量」页签 →「工程量统计…」；对话框是非模态的，可按组筛选并切换“按组汇总 / 按构件明细”。
- 工程量不是求解结果，不要为了统计调用 `struct.run`。

## 2. 三个工具怎么选

1. **`struct.quantity_takeoff`**（read）：按组汇总每组（或 `groupId` 指定的组）的构件数、外表面积、内表面积、体积、重量与质量，同时返回当前范围 `totals`、`skipped`、`meta` 与 `facets.groups`。`groupId` 省略表示全部构件。
2. **`struct.quantity_takeoff_detail`**（read）：逐构件明细，含构件 id/名称/种类、截面/材料、长度、内外表面积、体积、重量、质量与所属组。`groupId` 可选，`limit` 缺省 200、上限 5000；返回 `total` / `truncated`。完整导出用 `struct.export_quantity_takeoff`。
3. **`struct.export_quantity_takeoff`**（irreversible，L2 项目操作）：把 `view: "summary" | "details"` 导出为 CSV（BOM + CRLF + RFC 4180），含组过滤、口径与 skipped 数元数据。需要 L2 项目权限并逐次确认；`path` 相对当前项目目录，沿用项目文件写入规则（禁止绝对路径 / `..` / 反斜杠 / 隐藏目录，父目录必须存在，不能覆盖 `project.json`，单文件上限 256KB；可覆盖同名文件）；省略时写入 `quantity-takeoff-<view>-<时间戳>.csv`。

## 3. 口径与常见坑

- **计入范围**：`frame` / `surface` / `solid` / `cable`；`link` 是连接刚度抽象，不计入。
- **杆件（frame）**：外表面积 = 截面外轮廓周长 × 实际长度；内表面积 = 封闭空心截面（`circle-tube` / `rect-tube` / `box`）内轮廓周长 × 实际长度，实心与开口截面（rect / circle / I / tee / channel / angle / zed / rebar-layer）内表面积为 0。杆件/索表面积是**侧表面**，不含端面（端盖）；相邻构件接触面不扣除。
- **变截面**：`linear` 取各桩号间两端周长平均值积分（支持形状的周长对插值参数为一次函数，精确），`stepped` 取区间下侧桩号周长；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，不重复计数。线性变截面的支持形状与内置材料派生核心一致：rect / circle / circle-tube / rect-tube / I / box。
- **面（surface）**：按有厚度板体，外表面积 = 2 × 平面面积 + `thickness` × 平面轮廓周长，内表面积 = 0；平面面积与内置材料派生核心同口径（Newell 面积）。
- **体块（solid）**：外表面积 = 全部外表面面积（tet4 的 4 个三角面；hex8 的 6 个四边形按 1-2-3 + 1-3-4 三角化），内表面积 = 0。
- **索（cable）**：`cableSections` 只给面积，按圆形截面反推周长 `2·√(π·A)` 再乘长度作为外表面积，内表面积 = 0。
- **组合截面（多 part）**：外表面积需要 part 并集的边界轮廓，不能把各 part 周长相加（会把内部接合面算成外表面），因此本版 `outerSurfaceArea` / `innerSurfaceArea` 为 `null`、`surfaceAreaAvailable:false` 并进入 `skipped`（`quantity-surface-unavailable`，`severity:"warning"`、`partial:true`）；体积、重量、质量仍按材料 part 计入。
- **体积 / 重量 / 质量**：由工程量插件内置的材料派生核心统一计算（原 ADR-0086 的能力已并入）。`重量(kN) = 体积(m³) × elastic.density(kN/m³)`；`质量(t) = 重量(kN) ÷ 9.80665`。重度缺失/非法时体积仍保留、重量与质量不可用；`density=0` 合法且重量/质量为 0。重量是物理重度对应的 kN，不是荷载组合设计值。
- **组（group）**：只接受当前文档 `groups` 中的单个正整数 `groupId`，成员取构件 `groupIds` 的并集并去重；不解析 `attributes.storey`，不依赖多高层 Addon。未选组时 `summary` 的每个组行可以重叠，**不能跨组直接相加**；`totals` 是当前范围（全部或选中组）内构件的去重合计。
- **不可用不是 0**：缺 `sectionId` / 未知截面 / 截面族不匹配 / 缺材料 / 非法几何会沿用内置材料派生的 `skipped`（如 `section-not-found`、`material-not-found`、`member-geometry-invalid`）；组合截面表面积缺失则是 `quantity-surface-unavailable`。先按原因修模型或补定义再重查。
- **不纳入**：连接件/节点板/螺栓/焊缝、钢筋配料表、模板、脚手架、防火防腐、施工损耗、造价、建筑方案体块/IFC/BIM 装饰材料；也不从求解/验算/配筋结果反推。
- **刷新**：结果不缓存为文档真值；修改模型后重新调用或刷新界面。

## 4. 典型调用

- 先 `struct.quantity_takeoff`（可带 `groupId`）看每组小计、当前范围合计与 skipped；再用 `struct.quantity_takeoff_detail` 定位具体构件。
- 需要完整明细或离线表格时，确认后调用 `struct.export_quantity_takeoff`，`view` 必填（`summary` 按组汇总 / `details` 按构件明细）。
- 若工具返回 `quantity-takeoff-filter-invalid`，先确认 `groupId` 是当前文档 `groups` 里的正整数（`facets.groups` 或 `struct.get_document` 可查），或省略表示全部。

## 相关工具（真实名）

- `struct.quantity_takeoff` — 按组汇总内外表面积、体积、重量与质量，并返回当前范围合计与未统计项。
- `struct.quantity_takeoff_detail` — 逐构件明细，支持 `groupId` 与 `limit` 截断。
- `struct.export_quantity_takeoff` — 把汇总或明细 CSV 写入当前项目目录（L2，需逐次确认）。
