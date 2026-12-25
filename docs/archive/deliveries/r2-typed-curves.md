# R2：文档曲线类型化（v6）+ v5 迁移

状态：已实现（R2）。关联 ADR：[ADR-0061](../../adr/0061-typed-curve-storage.md)。
范围：`bio-geo` 文档契约、迁移、`bio-3dm` / `bio-3dm-native` / `bio-gltf` /
DXF 交换；`bio-geo-model` 存储与显示查询。几何内核（geom-rs）由 R1 提供，本阶段
**不改**；UI 交互（按类型属性面板、typed 编辑）留给 R4。

## 1. 文档 v6：曲线 union

`ARCH_DOCUMENT_VERSION = 6`。曲线对象是 `GeoCurveIdentity & GeoCurveShape`：

| kind | 字段 | 语义 |
|---|---|---|
| `line` | `start`, `end` | 直线段 |
| `arc` | `center`, `normal`, `radius`, `xAxis?`, `startAngle`, `endAngle` | 圆弧；**整圆 = 扫角 2π**。`xAxis` 是角度 0 的参考轴，缺省 `planeBasis(normal).u` |
| `ellipse` | `center`, `normal`, `xAxis`, `majorRadius`, `minorRadius`, `startAngle`, `endAngle` | 椭圆/椭圆弧；`xAxis` 是长轴方向，`majorRadius >= minorRadius > 0` |
| `polyline` | `vertices`, `closed` | 折线；`closed` 表示首尾隐式相连（顶点不重复首点） |
| `polycurve` | `segments`, `segmentDomains?`, `continuity`, `closed` | 复合曲线；段各自保型、不能嵌套 `polycurve`；`continuity` 是接点最低连续性 |
| `nurbs-curve` | `degree`, `controlPoints`, `weights?`, `knots`, `multiplicities`, `periodic` | 自由 NURBS 兜底；`rational` = 是否给 `weights`，`closed` = `periodic` 或首尾重合，均为派生量，不落盘 |

- 删除 `GeoCurvePrimitive` 与 `GeoNurbsCurveDef.primitive`：v6 文档不写该字段，
  迁移与导入路径都会剥掉它；校验器与旧版一样只读已知字段，不因多余键报错。
- `trimmed-curve` / `offset-curve` 仍在：它们是内核历史包装，source 可以是任意
  类型化曲线；offset 的 base 只允许 `arc`（含整圆）与 `ellipse`。
- 序列化：写出永远是 v6；v6 **不向后兼容**旧二进制/旧客户端。
- 旧创建入参 `GeoCurvePrimitiveInput`（line/polyline/circle/arc/ellipse/spline）
  仅作 HTTP/AI 的**创建 DTO**保留，不落盘；`bio-geo-model` 的旧
  `createNurbsCurveFromPrimitive` 仍写自由 NURBS（保证 R2 的 UI/编辑行为不变），
  类型化创建走 `createObjects([{kind:'line',…}])` 等 typed input。

## 2. 校验（`validateArchDocument`）

- line：端点有限、不重合；
- arc：`normal`/`xAxis` 非零且正交、半径 > 文档容差、`endAngle > startAngle`、
  扫角 ≤ 2π；
- ellipse：`majorRadius >= minorRadius > 容差`、`xAxis` 单位正交于 `normal`、
  角度区间同上；
- polyline：≥2 点（闭合 ≥3）、相邻点不重合、闭合不重复首点；
- polycurve：段非空、段不能是 `polycurve`、`segmentDomains` 与段数等长且首尾相接
  严格递增、`continuity ∈ {g0,g1}`；
- nurbs-curve：原有 OCCT `Geom_BSplineCurve_1` 同口径（次数/极点/权/节点重数/
  周期重数），并继续拒绝重复极点；
- 曲面引用的闭合/点数信息由 `registerCurveShape` 从 typed 形或分类结果生成；
  offset 白名单按 base 曲线类型判断（`arc`/`ellipse`）。

错误码新增：`geo-line-curve-invalid`、`geo-arc-curve-invalid`、
`geo-ellipse-curve-invalid`、`geo-polyline-curve-invalid`、
`geo-polycurve-curve-invalid`；删除 `geo-nurbs-primitive-mismatch`。

## 3. v5 → v6 迁移

入口：`parseArchDocument` 打开 v5 时**显式一次性迁移**（`migrateArchDocumentV5ToV6`），
随后按 v6 校验并深拷贝。v1–v4 仍报 `geo-version-unsupported`。

单条策略（`migrateCurveV5ToV6`）：

1. 旧对象是 `nurbs-curve` + `primitive`：
   - 提示为 line/polyline/circle/arc/ellipse：按提示参数构造 typed shape，再转回
     精确 NURBS 与旧 NURBS 比对：结构一致走快速路径，否则 129 点采样求最大偏差；
     偏差 ≤ 文档容差 → 落成 typed；
   - 提示为 spline / 无提示 → 保留 `nurbs-curve`；
   - 提示构造退化或几何超差 → 保留 `nurbs-curve`，计入 `mismatch`；
2. 无论哪条路径都删除 `primitive` 字段；迁移**不猜类型**（失败保留 NURBS）。

报告（`migrateArchDocumentV5ToV6(value).report`）：

```ts
{ migrated: number; keptNurbs: number; mismatch: number; warnings: string[] }
```

整圆提示迁移为 `arc`（`[0,2π)`）；旧 `ellipse.rotation` 迁移为 `ellipse.xAxis =
cosθ·planeBasis(normal).u + sinθ·planeBasis(normal).v`。

金样：`packages/bio-geo/src/migration.test.ts` 断言识别数/保留数/不一致数、类型
直方图（`arc/arc/ellipse/line/polyline`）、迁移后偏差 ≤ 1e-6、`primitive` 不再出现、
v6 文档二次 parse 幂等。

## 4. 导入/导出

- **3dm（wasm）**：`LineCurve` → `line`；`PolylineCurve` → `polyline`；
  `tryGetCircle`/整圆 `ArcCurve` → `arc`（整圆）；`tryGetArc` → `arc`；
  9 极点 conic → `ellipse`/`arc`；其余 NURBS 在容差内能精确识别为 typed 时落
  typed，否则 `nurbs-curve`；样条（控制点）保持 NURBS。导出：
  `line→LineCurve`、`polyline→PolylineCurve`、整圆/整椭圆→9 极点 conic、
  圆弧→`ArcCurve`、`polycurve→PolyCurve`（逐段追加）、NURBS→极点/节点。
- **3dm（native sidecar）**：sidecar 已输出 line/polyline/arc/circle/spline 源类型，
  映射同上；`spline` 仍按控制点重建 NURBS（协议无节点/权）。
- **glTF**：`extras.bio.curve` 保存完整 typed 几何，Bio→Bio 精确还原；glTF 本体
  只是 LINES 采样（line/polyline 精确、arc/ellipse 64/32 段）。旧文件兼容
  `extras.bio.primitive`。
- **DXF**：line/arc/circle/polyline 精确映射；椭圆/复合曲线/自由 NURBS 采样为
  `polyline3d` 并在 notes/告警里显式说明（draft-rs 没有 ELLIPSE/SPLINE 写出）；
  导入 SPLINE 有控制点+节点时精确 NURBS、只有拟合点时按样条拟合点重建。

## 5. `bio-geo-model` 与 UI 适配

- 曲线创建新增 typed inputs：`{kind:'line'|'arc'|'ellipse'|'polyline'|'polycurve'}`；
  旧 `primitive` 创建入参保留为 DTO，落盘仍是自由 NURBS（R2 不改变既有 UI 编辑）。
- `withLayerId` / `withObjectId` / 块炸开 / 块定义收集 / `refsOf` / 计数器 /
  克隆 / 投影显示全部覆盖新 kind。
- 块炸开：line/polyline 保型；arc/ellipse 在等比缩放下保型，非等比缩放显式转
  `nurbs-curve` 并写 warning（R3 typed 内核后可保型）。
- 显示/拾取/属性/包围盒/长度/闭合判定走 `sampleCurveShape` / `curveShapeLength` /
  `curveShapeIsClosed`；`nurbsControlPoints` 对 typed 曲线返回定义点（line 端点、
  polyline 顶点），arc/ellipse/polycurve 不伪造控制网。
- **R4 剩余 UI 工作**：属性面板按类型显示参数（半径/扫角/长短轴/xAxis）、
  typed 编辑（拖控制点/改半径/改扫角/拆合 polycurve）、cad3d 客户端
  `geo-*` 模块从 `primitive` 切换到 union；本阶段 UI 只保证编译/既有测试通过。

## 6. 测试

- `bio-geo`：`curve-access.test.ts`（typed 求值/长度/分类/NURBS 往返）、
  `curve-build.test.ts`（构造器数学正确性）、`migration.test.ts`（v5 金样）、
  `geo.test.ts`（文档/查询/曲面引用）。
- `bio-geo-model`：90 项（创建/更新/撤销/块/曲面引用/旧点数组兼容）。
- `bio-3dm`：类型计数 round-trip（line/arc/circle/ellipse/polyline/nurbs 直方图，
  两次往返一致）、六类曲线逐点误差 <1e-9、块/挤出。
- `bio-3dm-native`：sidecar NDJSON 映射与跨后端对拍。
- `bio-gltf`：typed `extras.bio.curve` 往返、采样段数。
- `examples/bio-demo-web`：HTTP 创建/更新/3dm/DXF/glTF/块流程全量回归。

## 7. 已知边界（诚实降级）

- `polycurve` 不能直接作为 trim/offset 的 base（`resolveCurveChain` 明确返回
  reason）；精确升次拼接留待 R3 的 join 算子。
- 非圆椭圆 offset、polycurve 拐角 offset 仍走近似/拒绝（R3）。
- 3dm 椭圆弧没有 `ON_Ellipse` 角度区间：导出为控制点 NURBS 并显式 warning。
- 点 id 入参仍被接受（`GeoPointInput`），但曲线落盘一律是坐标。
