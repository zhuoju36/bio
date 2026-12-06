# ADR-0061：文档曲线改为类型化存储（Rhino 级保真第一阶段）

状态：已接受（2026-12-06，用户裁决：**一步到位**——存储与编辑改为类型化曲线，
不再保留 `nurbs-curve` + `primitive` 提示两步走）
影响：bio-arch 文档版本 v6（即 `bio-geo` 的 `ARCH_DOCUMENT_VERSION`，v5 一次迁移）、
`GeoNurbsCurveDef` / `GeoCurvePrimitive` 删除与拆分、`geom-rs` `Curve` 类型化扩展
（R1 已落地）、3dm/DXF/glTF 导入导出、曲线编辑/trim/join/offset、UI 类型显示、
黄金夹具与 AI 工具快照

## 背景

当前（v5）3D 文档把曲线统一压成 **`nurbs-curve` + `primitive` 派生提示**：

- `GeoNurbsCurveDef` 是真值（次数/极点/权/节点），`primitive?: GeoCurvePrimitive`
  是“这条 NURBS 原本是线/折线/圆/弧/椭圆/样条”的**提示**；
- `curve-access.ts` 的 `classifyNurbsCurve` 从几何反推提示，加载期与提示比对，
  不一致直接报 `geo-nurbs-primitive-mismatch`；
- 3dm 导入先转 NURBS，再写提示；3dm 导出只能写 `bspline`；DXF/glTF 同理。

这条路线被证明有三个结构性问题：

1. **类型不是真值，只是缓存**：提示删除/重算依赖编辑方自觉；一旦几何编辑后
   没重算，提示与真值漂移，只能报错或静默退化；
2. **表达不了复合曲线与分段类型**：Rhino 的 `PolyCurve`（多段、每段各自类型、
   接点 G0/G1）没有对应结构；join 只能拼成一条 NURBS，接点处变成 C0；
3. **解析算法与交换格式被迫降级**：圆/弧/椭圆/线在编辑、offset、求交、3dm/DXF
   往返里都只能走 NURBS 通路——Rhino 里“这条圆还是圆”的语义在 bio 里丢失；
   trim 后的一段圆弧也变成 NURBS，无法再按弧编辑。

用户决定**一步到位**：存储与编辑都改为类型化曲线，追求 Rhino 级保真
（编辑 / trim / join / offset / 3dm 往返不丢类型）。几何内核已完成 M0–M4
（ADR-0060），`geom-rs` 的 `Curve` 原先只有 `Line/Arc/Polyline/Nurbs`；本阶段
R1 补齐内核类型化能力，R2–R4 完成 bio 侧接线与验收。

## 决策

### 1. 文档曲线改为类型化 union

`bio-geo` 文档（v6）的曲线对象从 `nurbs-curve` 单一类型改为以下 union
（`kind` 判别，kebab-case）：

| `kind` | 语义 | 关键字段 |
|---|---|---|
| `line` | 直线段 | `start`, `end` |
| `arc` | 圆弧（含整圆，整圆 = 扫角 `2π`） | `center`, `radius`, `normal`, `xAxis`, `startAngle`, `endAngle` |
| `ellipse` | 椭圆 / 椭圆弧 | `center`, `normal`, `xAxis`（长轴方向）、`majorRadius`, `minorRadius`, `startAngle`, `endAngle` |
| `polyline` | 折线 | `points[]`, `closed` |
| `polycurve` | 复合曲线（段保型 + 接点 G0/G1） | `segments[]`, `segmentDomains[]`, `continuity[]`, `closed` |
| `nurbs-curve` | 自由 NURBS（兜底） | `degree`, `controlPoints`, `weights?`, `knots`, `multiplicities`, `periodic` |

**删除 `GeoNurbsCurveDef.primitive` 与 `GeoCurvePrimitive`**（及其分类器
`classifyNurbsCurve` / `curvePrimitiveEquivalent`）。类型就是对象本身，不再有
“提示/真值”两套口径，也不需要加载期重分类比对。

字段口径（与 `geom-rs` `docs/schema.md` §3.1 对齐）：

- 所有曲线都有 `reversed: boolean`（使用方向与几何自然方向相反）；
- `arc`/`ellipse` 参数域是角度，绕 `normal` 逆时针为正，`startAngle < endAngle`；
  整圆/整椭圆为 `[0, 2π)`；
- `ellipse.xAxis` 是**长轴方向（单位向量）**，即“绕 `normal` 的 rotation”；
  比存一个角度更无歧义（与 OpenNURBS `ON_Plane` 的 xaxis 同口径）。需要角度时
  按 `planeBasis(normal)` 约定换算；
- `majorRadius >= minorRadius`；`normal`/`xAxis` 单位正交；
- `polycurve.segmentDomains[i]` 是第 `i` 段在复合曲线总参数域中的区间，
  首尾相接、严格递增；`continuity[i]` 是第 `i` 个接点的 `G0`/`G1` 检查结果；
- 2D trim 曲线与 3D 边曲线**共用同一 union**（2D 时 `z = 0`）。

**椭圆弧的边界说明**：Rhino 的 `ON_Ellipse` 只有整椭圆，椭圆弧在 Rhino 里是
NURBS。本决策允许 `ellipse` 携带角度区间，是为了让 trim/split **保型**；
3dm 导出时整椭圆映射 `ON_Ellipse`，椭圆弧转 NURBS（`isApproximate` 语义显式）。

### 2. B-Rep trim 保持 “2D pcurve + 3D 类型化曲线”

B-Rep 的 `trim.curve2d`（参数域 pcurve）与 `trim.curve3d` / `edge` 的 3D 曲线
都使用上面的同一 union，**不**因为属于 B-Rep 就压回 NURBS：

- 2D pcurve 用 `line/arc/ellipse/polyline/polycurve/nurbs-curve`（`z = 0`）；
- 3D 边曲线保留线/弧/椭圆/复合类型；
- 曲面 trim 的“曲线 → UV”投影按类型走解析映射（线/弧/椭圆在等距平面参数化下
  精确），只有非平面或非等距轴才退回采样折线（显式标记 pcurve 为 `polyline`）；
- `loop` 的闭合判定、`trim.reversed`、`edge.domain` 语义保持不变。

### 3. 类型识别（迁移与导入共用）

`geom-rs` 提供 `geom_nurbs::typed_from_nurbs(curve, tolerance)`：

- **结构优先**：只认规范 knot 结构——一次曲线（line/polyline）、每段独立有理
  二次 Bézier（arc/ellipse）；一般二次 B 样条、自由 NURBS 不认；
- **几何验证**：圆/椭圆由第一段解析反推中心与仿射轴，再用 `tolerance` 验证
  所有采样点落在同一圆锥上，并校验首末点与角度区间；
- **失败显式**：认不出返回 `None`，调用方保留 `nurbs-curve`；**不拟合、不硬转、
  不返回“看起来像”的类型**；
- v5 迁移不信任旧 `primitive` 提示：以 NURBS 几何重新识别；旧提示若与识别
  结果不一致，记录迁移诊断后以识别结果为准（不因提示阻塞迁移）。

### 4. 编辑语义：优先保型，退化显式

- `join_curves`：端点相接（G0）时**优先输出 `polycurve`**（保留两段类型与
  参数化），不再拼成 NURBS；接点 G0/G1 由几何检查记录；
- `split`/`trim`：Line/Arc/Ellipse/Polyline/PolyCurve 返回同类型；PolyCurve
  按段映射，保留各段类型；
- `offset`：Line/Arc 解析保型；**圆（含 `ellipse` 特例）解析保型**；非圆椭圆的
  平行曲线一般不是椭圆，退回“解析采样 + B 样条拟合”，`isApproximate=true`
  并给 warning；PolyCurve 逐段偏移后检查接点 G0/G1，接不上显式报错；
- 任何“保不了型”的路径必须显式标记（`isApproximate` / warning / 错误码），
  不允许静默转 NURBS。

## 理由

1. **类型保真**：Rhino/OpenNURBS 的可编辑性来自类型本身（圆可改半径、圆弧可
   改扫角、PolyCurve 可拆段）；把类型存成真值才能让编辑/trim/join/offset 在
   类型层工作，而不是每次先反推。
2. **解析算法**：线/弧/椭圆的求值、导数、弧长（弧长积分）、最近点、offset、
   求交都有解析通路，比 NURBS 通用通路更稳、更快、更可预测；类型化后可以直接
   选解析实现。
3. **3dm/DXF 往返**：3dm 的 `ON_LineCurve/ON_ArcCurve/ON_Ellipse/ON_PolylineCurve/
   ON_PolyCurve/ON_NurbsCurve` 与 DXF 的 `LINE/ARC/CIRCLE/ELLIPSE/LWPOLYLINE/
   SPLINE` 都是类型化的；文档类型化后导入/导出可以逐类型映射，round-trip
   不再“进去是圆、出来是样条”。
4. **编辑语义**：join 保留段类型、trim 后圆弧还是圆弧、offset 圆还是圆——
   这些是 Rhino 用户的默认预期，也是后续类型化编辑 UI（属性面板按类型给参数）
   的前提。
5. **失败可解释**：类型识别失败保留 NURBS、保型失败显式标记，比“提示 vs 真值
   不一致”的加载期报错更容易定位。

## 被否方案

- **继续 NURBS + `primitive` 两步走**：提示是派生缓存，编辑后必须重算；漂移
  只能靠加载期比对兜底；表达不了 `polycurve` 的分段类型与 G0/G1；本质仍是
  “类型靠猜”，达不到 Rhino 级保真。否。
- **全 NURBS（彻底删类型）**：3dm/DXF 往返必丢类型；圆/弧/椭圆的解析算法无法
  使用；join/trim 后只剩 NURBS；与用户“Rhino 级”的目标直接冲突。否。
- **只做导出保型（存储仍 NURBS，导出时识别）**：导入已经把类型丢了，编辑过程
  也丢；round-trip 只能单向；识别错误会污染导出。否。
- **新增 `primitive` 之外的第二份类型字段，双写**：双真值必然漂移，迁移与
  一致性成本更高。否。

## 里程碑与验收

### R1：geom-rs 类型化内核（本 ADR 同期落地）

- `geom-core::Curve` 增加 `Ellipse(EllipseCurve)`、`PolyCurve(PolyCurve)`；
  `Ellipse` 覆盖求值/导数/弧长/最近点/精确 NURBS 转换；`PolyCurve` 覆盖段参数
  映射、G0/G1 检查、逐段弧长/最近点、升次拼接单 NURBS；
- `geom_nurbs::typed_from_nurbs(curve, tol)` 识别 line/polyline/arc/ellipse，
  自由 NURBS 返回 `None`；
- `join` → PolyCurve、split/trim 保型、offset 解析优先且退化显式；
- 3dm 风格 fixture（rational circle）类型识别 + 几何 round-trip 测试通过；
- `cargo test` / `cargo fmt --check` / `clippy -D warnings` 在 R1 涉及的各
  crate（geom-core/geom-nurbs/geom-ops/geom-mesh/geom-adv 等）全绿。

具体 API（R2 直接对接）：

| 能力 | API |
|---|---|
| 椭圆解析 | `geom_nurbs::ellipse::{evaluate, derivatives, tangent, normal, arc_length, arc_length_between, closest_point, to_nurbs}` |
| 复合曲线 | `geom_nurbs::polycurve::{domain, segment_at, evaluate, tangent, derivatives, closest_point, arc_length, junction_continuity, polycurve_continuity, make_polycurve, to_nurbs}` |
| 统一分派 | `geom_nurbs::{any_domain, evaluate_any, tangent_any, derivatives_any, arc_length_any, to_nurbs}` |
| 类型识别 | `geom_nurbs::typed_from_nurbs(nurbs, tol) -> Option<Curve>` |
| 编辑 | `geom_ops::{split_curve, trim_curve, join_curves, extend_curve, reverse_curve, offset_curve_with_options}` |
| 序列化 | `Curve` serde：`kind = line / arc / ellipse / polyline / polycurve / nurbs`（`PolyCurve.continuity = g0/g1`） |

### R2：bio 文档 v6 + 迁移 + 适配器

- `bio-geo` 曲线 union 落地，删除 `primitive`；文档版本 `v5 → v6`；
- v5 迁移：逐条 NURBS 重新识别 → 类型化；识别失败保留 `nurbs-curve`；删除提示
  字段；迁移诊断（识别计数、保留 NURBS 计数、旧提示不一致计数）；
- 3dm/DXF/glTF 导入导出逐类型映射；B-Rep trim 的 2D/3D 曲线类型化；
- 编辑算子（移动/旋转/镜像/复制/split/trim/join/offset）走 `geom-rs` 类型化
  通路；UI 属性面板按类型显示参数；
- 夹具重生成：黄金文档、3dm 导入/导出夹具、glTF/DXF 快照、AI 工具快照；
- 验收：迁移后文档校验全绿；夹具类型直方图与迁移前识别结果一致。

### R3：编辑保型与复合曲线

- join 默认产出 `polycurve`，split/trim 保留段类型，互操作（explode/join）闭合；
- offset 逐段 + 接点检查；非圆椭圆/复合曲线的近似路径显式报告；
- trim/join/offset 的保型率与退化率可度量；
- 验收：类型计数 round-trip、编辑后保型率、trim/join/offset 保型三项指标达到
  下方门限。

#### R3 实施记录（3dm / B-Rep 部分，已落地）

- **C++ sidecar**：B-Rep 的 `topology.curves[]` / `trims[].curve2d` /
  `faces[].loops[].trims[].edge3d` 在既有 NURBS 字段之后追加
  `curveType` / `typedCurve`；`edges[]` 追加 `typedDomain`（类型参数域）。
  顶层对象新增 `kind:"ellipse"`（`ON_Curve::IsEllipse` 只认圆，椭圆由有理二次
  结构 + 采样验证反推）。`--no-typed-curves` 关闭后逐字节回到 R2。
- **geom-core `io::three_dm`**：typed 字段优先建 `Line/Arc/Ellipse/Polyline`，
  无 typed / 子区间 / 字段非法时回退 NURBS；被 edge 引用的曲线只有每条 edge
  都给 `typedDomain` 才切换参数域。回写写 typed-only，再读类型/域不变。
- **bio-geom**：`BioGeomCurve` 增加 `ellipse`；`three-dm.ts` 双向 `typed` 映射
  （sidecar NURBS+typed / typed-only 都能读），`document.ts` 序列化同步。
- **bio-3dm-native**：顶层椭圆按 `xAxis`（长轴方向）直接映射，旧 `rotation`
  仅在无 `xAxis` 时兜底；B-Rep 经 bio-geom 落文档，类型随 JSON 保持。
- **bio-geo**：`resolveCurveChain` 对 `polycurve` 返回 `base-polycurve` 逐段
  spec（trim 可用）；offset 明确拒绝并提示逐段偏移。

尚未落地（留 R3 余量/R4）：join 产出 `polycurve`、split/trim 保型度量、
offset 逐段 + 接点检查。这三项属编辑算子层，不在本轮 3dm/DXF 类型保真范围。

### R4：验收与收口

- 全量 3dm/DXF 夹具类型计数 round-trip；性能不回退（类型化不引入额外转换）；
- 文档、schema、AI 工具说明、迁移指南同步；旧 `primitive` 口径删除；
- 验收：见下。

### 验收指标

| 指标 | 口径 | 门限 |
|---|---|---|
| 类型计数 round-trip | 对夹具语料统计 `line/arc/ellipse/polyline/polycurve/nurbs` 直方图，3dm/DXF 导入 → 文档 → 导出 → 再导入 后逐类型计数一致（文档中说明的 NURBS 降级项除外） | ≥ 99% 曲线类型一致；降级项 100% 显式标记 |
| 编辑后保型率 | 对 split/trim/join/offset/transform 前后统计“输入类型可表示且输出仍为同类型”的比例 | ≥ 95%（解析可保型算子）；非可表示路径 100% 显式 `isApproximate`/warning/错误 |
| trim/join/offset 保型 | 专项用例集：圆弧 trim 后仍为 arc、join 后为 polycurve、圆 offset 后仍为圆、椭圆 trim 后仍为 ellipse | 100% 通过；不允许静默转 NURBS |
| 迁移正确性 | v5 → v6：类型识别失败保留 NURBS 的曲线，几何逐点误差 | 识别成功者误差 ≤ 文档容差；失败者几何不变 |

## 后果

- **文档版本**：`bio-geo` v5 → v6；v1–v4 继续不支持，v5 提供一次性迁移
  （NURBS + primitive → 类型化；无法识别保留 NURBS）；写出永远是最新 v6；
- **代码面**：`GeoNurbsCurveDef` 拆成 6 个曲线定义；`curve-access.ts` 的分类器
  删除或降级为迁移/诊断工具；`curve-build.ts` 构造器改为直接构造类型化曲线；
  `bio-3dm` / `bio-gltf` / DXF 导入导出按类型映射；
- **B-Rep**：trim 的 2D/3D 曲线不再强制 NURBS；3dm sidecar 的 NURBS 输出需要
  bio 侧识别后再写入类型化对象（R2），无法识别保留 `nurbs-curve`；
- **UI/编辑**：曲线属性按类型给参数（圆半径、弧扫角、椭圆长短轴/转角、PolyCurve
  段列表）；explode/join 语义变化；`curveKindOf` 不再依赖提示；
- **夹具与快照**：黄金文档、3dm/DXF/glTF 夹具、AI 工具快照全部重生成；旧夹具
  只作为迁移输入保留在测试中；
- **风险**：类型识别是“结构 + 容差”而非任意拟合，自由 NURBS 会在迁移/导入后
  保持 NURBS；非圆椭圆 offset、PolyCurve 拐角 offset 会显式近似/报错——这是
  有意的诚实降级，不是回归；
- **许可**：无变化（`geom-rs` 仍 MIT OR Apache-2.0，净室；不复制 OCCT 源码）。

## 关联

- [ADR-0060](0060-brep-kernel-openNURBS-storage.md)（NURBS/B-Rep 存储与 geom-rs）
- [ADR-0010](0010-dwg-as-exchange-layer.md)（DXF 交换层）
- [ADR-0031](0031-dxf-import.md) / [ADR-0037](0037-dxf-export.md)（DXF 导入导出）
- [ADR-0054](0054-occt-wasm-first-3d-cad-kernel.md)（OCCT 过渡与内核边界）
- `geom-rs/docs/schema.md` §3.1（类型化曲线字段口径）
- `bio/docs/p170-curves.md`、`bio/docs/p298-curve-edit-rhino.md`（现有曲线口径）
