# 结构材料统计（材料表）：按材料汇总、按构件明细与 CSV 导出

> 材料统计是当前结构项目文档的**只读派生**：按截面 `parts[].materialId` 统计已建模的 frame / surface / solid / cable 材料体积（m³）与质量（t），不写回文档、不要求先求解；未建模的钢筋配料、模板、连接件与造价不纳入，缺截面/材料/重度/非法几何进结构化 skipped。

## 1. 什么时候用

- 用户问“这个模型用了多少混凝土/钢材”“按材料列出体积/质量”“按层或按组看材料量”“导出材料表 CSV”时使用。
- 这是**默认内置**能力（`@building-in-one/bio-plugin-struct-material-takeoff` 随 `struct` 套件提供）；不需要安装多高层 Addon，也不要求先求解。
- 界面入口在 Ribbon「构件设计 → 材料 → 材料统计…」（不放在按结果状态启用的「结果」页；有项目文档即可打开）。
- 材料表不是求解结果，也不反推配筋/验算结果；不要为了材料表调用 `struct.run`。

## 2. 三个工具怎么选

1. **`struct.material_takeoff`**（read）：按材料汇总（材料名称/种类、体积、质量、贡献构件数），同时返回 `skipped`（未统计/警告）与 `meta`（来源 revision/hash、生成时间、单位、纳入/排除口径）。支持按构件种类、材料种类、截面、单个组过滤。
2. **`struct.material_takeoff_detail`**（read）：构件 × 材料 part 明细（构件 id/名称、种类、截面/规格、part、材料、长度/面积、体积/质量、组）。参数支持同样过滤与 `limit`（缺省 200、上限 5000）；返回 `total` / `truncated`，完整导出用导出工具。
3. **`struct.export_material_takeoff`**（irreversible，L2 项目操作）：把 `view: "summary" | "details"` 当前视图导出为 CSV（BOM + CRLF + RFC 4180 转义，含过滤条件/范围/未统计数元数据）。需要 L2 项目受控权限并逐次确认；`path` 相对当前项目目录，沿用项目文件写入规则（禁止绝对路径 / `..` / 反斜杠 / 隐藏目录，父目录必须存在，不能覆盖 `project.json`，单文件上限 256 KB；可覆盖同名文件）；省略 `path` 时写到 `material-takeoff-<view>-<时间戳>.csv`。

## 3. 口径与常见坑

- **计入**：具有有效截面的 `frame` / `surface` / `solid` / `cable`；`link` 是连接刚度抽象，不计入材料。面 `surface.behavior="none"` 只要面截面/材料有效照常计入。
- **组合截面**：按 `parts[].materialId` 分别计真实几何面积（SRC / CFST 不会用换算截面或参考材料替代）；同一构件会为多个材料各贡献一次，因此各材料构件数之和不必等于总构件数。
- **杆件几何**：按实际长度 × 截面各 part 真实面积；变截面（`taper`）按桩号间实际截面分布积分（`stepped` 取区间下侧桩号截面；`linear` 只支持与现有派生一致的 `rect` / `circle` / `circle-tube` / `rect-tube` / `I` / `box` 同形状同材料 part，`tee` / `channel` / `angle` / `zed` / `rebar-layer` 等线性变截面显式 skipped）；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，**不重复计数**。
- **面截面**：必须恰好 1 个 `rect` / `circle` part；多 part 或其它形状显式 skipped，不能把同一块面面积重复计入。
- **`general` 等效截面**：`general` part 只有显式 `A/I/J` 等等效力学特性、没有真实材料轮廓，任何入口（均匀 / 组合 / 变截面 / 面）都显式 skipped（`section-part-equivalent-unsupported`，`partial:false`），不能按等效面积乘长度计入。
- **质量单位**：以文档 `material.elastic.density`（kN/m³）为唯一来源，`质量(t) = 体积(m³) × 重度(kN/m³) ÷ 9.80665`；重度缺失/非法时体积仍计入、`massAvailable=false` 且质量不可用，并进入 `skipped`（`severity:"warning"`, `partial:true`）；`density=0` 合法且质量为 0。
- **过滤与组**：过滤条件同时作用于汇总、明细与未统计列表，汇总由同一份过滤后明细聚合；组过滤只按**单个** `groupId` 或“全部”，成员可属于多个组但不会按组过滤重复计数。楼层只是通用编组的一种用法，工具不依赖 `attributes.storey`。
- **未统计不是 0**：缺 `sectionId`/截面族不匹配/截面 `parts` 缺失/part 缺材料/材料不存在/截面几何或构件几何非法等都会出现在 `skipped`（带 `code`、构件与原因）；不要把这些构件当成 0 材料，先按原因补定义或修几何再重查。常见码：`member-section-missing`、`section-not-found`、`section-kind-mismatch`、`material-not-found`、`section-part-invalid`、`section-part-geometry-invalid`、`section-part-equivalent-unsupported`、`taper-section-unsupported`、`member-geometry-invalid`、`member-joint-not-found`、`material-density-missing` / `material-density-invalid`。
- **不纳入首版**：完整钢筋配料表（根数/下料长度/箍筋表）、模板、脚手架、连接件/节点板/螺栓/焊缝、防火防腐、施工损耗、材料价格/造价、建筑方案体块/IFC/BIM 装饰材料；也不从求解、验算或配筋结果反推数量。范围说明随 `meta.scope` 返回。
- **需要更多细节时**：先 `struct.material_takeoff_detail` 定位到构件与 part，再到 `struct.get_member` / `struct.get_document` 查看构件定义；修改模型后材料表需重新调用（不缓存为文档真值）。

## 相关工具（真实名）

- `struct.material_takeoff` — 按材料汇总（体积/质量/贡献构件数），返回未统计项、范围与过滤 facets。
- `struct.material_takeoff_detail` — 按构件 × 材料 part 展开明细，支持过滤与 `limit` 上限。
- `struct.export_material_takeoff` — 把汇总或明细导出为 CSV 写入当前项目目录（L2，需确认）。
