# @building-in-one/bio-3dm

3dm（Rhino / OpenNURBS）交换格式：**导入为 `ArchDocument` v5、导出为 3dm 字节**。
只做格式转换，不碰 UI / HTTP；上层（cad3d、服务层）拿同一对同步函数。

```ts
import { import3dm, export3dm } from '@building-in-one/bio-3dm'

const { document, warnings } = import3dm(bytes)   // Uint8Array → ArchDocument v5
const { bytes: out, warnings: exportWarnings } = export3dm(document)
```

- `import3dm(bytes)`：坏字节 / 非 3dm 抛 `Bio3dmError`（`code: 'bio-3dm-invalid'`）；
  文件能读但个别对象类型不支持时，跳过并写 `warnings`，不静默丢数据。
- `export3dm(document)`：先跑 `validateArchDocument`，不合法直接抛 `bio-3dm-invalid`；
  未覆盖的对象类型写 `warnings` 并跳过，不伪造几何。

## 同步契约与 wasm

契约函数是**同步**的，而 `rhino3dm` 的 wasm 初始化是异步的。`src/rhino.ts` 用
**ESM 顶层 await** 在模块加载阶段完成一次初始化，之后所有导入/导出都是同步调用。
第一次 `import` 本包时会等待 wasm 就绪（Node 直接读包内的 `rhino3dm.wasm`）。

## 支持的类型

曲线统一后文档**只存 `nurbs-curve`**（极点/权/节点是几何真值，初等参数是
派生提示 `primitive`）；3dm 的原生类按提示双向映射：

| 3dm 几何 | ArchDocument | 说明 |
|---|---|---|
| `Point` | `point` | |
| `LineCurve` | `nurbs-curve`（提示 `line`） | 导入为一次 NURBS（2 极点）；导出写回 `LineCurve` |
| `PolylineCurve` | `nurbs-curve`（提示 `polyline`） | 首尾重合判定 `closed`，去掉重复闭点；导出写 `PolylineCurve`（闭合补首点） |
| `NurbsCurve`（整圆/整椭圆，9 点有理二次） | `nurbs-curve`（提示 `circle` / `ellipse`） | 长/短半轴、法向、rotation 从控制点反解；导出仍写 9 极点 clamped 有理二次 |
| `ArcCurve` / `NurbsCurve`（弧） | `nurbs-curve`（提示 `arc`） | 起止角按 `planeBasis(normal)` 重算；导出写三点 `ArcCurve` |
| `NurbsCurve`（直线/折线/样条等可精确分类） | `nurbs-curve` + 分类提示 | 由 `classifyNurbsCurve` 从极点/权/节点精确反推，不做拟合 |
| `NurbsCurve`（其它自由 NURBS） | `nurbs-curve`（无提示） | 极点/权/节点原样保存；导出直接写极点，不经拟合点 |
| `Mesh` | `mesh` | 三角面；四边形面按 `(a,b,c)+(a,c,d)` 三角化并告警 |
| `Extrusion` | 轮廓曲线（`nurbs-curve`）+ `extrude-surface` | 外层轮廓转 NURBS 后走同一条曲线导入链；`vector = pathEnd - pathStart`（换算到米）。轮廓不闭合整条跳过；封盖/内层洞没有文档语义，曲面照建并聚合告警 |

**M6 不支持（导入跳过 / 导出告警，绝不伪造）**：
`trimmed-curve`、`offset-curve`、`nurbs-surface` 以外尚未实现导出的 `*-surface`、
`Brep`、`Surface`、`PointCloud`、`TextDot`、`PolyCurve`、尺寸标注等。
`Extrusion` 自 2026-12-05 起导入为 `extrude-surface`（封盖/洞只告警，见上表）。

## 单位（与 `ArchDocument` 契约的偏差，已显式告警）

`ArchDocument.units` 是字面量 `'m'`（文档层一律 SI，见 `bio-geo` 契约与 AGENTS）。
因此 3dm 的 `modelUnitSystem` **不写进 `document.units`**：

- `m`：不换算、不告警；
- `mm` / `cm` / `ft` / `in` / `km` …：把坐标按系数换算成米，并写一条
  “已把坐标换算为米”的 warning；
- `None` / `Unset` / `CustomUnits` / 无法识别：按米处理并告警。

导出方向固定写 `UnitSystem.Meters`（文档只有米，不猜目标单位）。

## 图层

- 3dm 图层树的 `parentLayerId` / `fullPath` → `ly-N` + `parentId`；
- `color`（`#RRGGBB`）、`visible`、`locked` 原样映射；`order` 取图层表顺序；
- 图层名按 `bio-geo` 的约束清洗（非空、≤64 字符、无控制字符、不区分大小写唯一），
  发生改动时写 warning；
- 图层表为 0 行时补 `ly-1`「默认图层」；Rhino 保存的空文件会自带 `Default` 层，导入如实保留。

## 对象样式

导入读取 `ObjectAttributes` 的 `colorSource === ColorFromObject` 颜色、`name`、
`visible`、`mode === Locked`，落到 `style`（覆盖图层，ByLayer 语义不变）。
导出按同样三项写回；`style.visible === false` → `attributes.visible = false`，
`style.locked === true` → `attributes.mode = ObjectMode.Locked`。

## R5：块/组/用户字符串

- 块定义/实例沿 P251 映射（定义内几何留在定义里，实例保持实例语义）；R5 给
  定义补 `description`。
- 组：`file.groups()` → `document.groups`（成员按对象属性 `id` 映射，映射不到
  的成员丢弃并告警）；导出先建组表拿 index，再在对象属性上 `addToGroup`。
- 用户字符串：对象 `attributes.getUserStrings()` → `object.userStrings`；
  图层 `layer.getUserStrings()` → `layer.userStrings`；文档
  `file.strings()` ↔ `document.userStrings`。导出逐条 `setUserString`。
- 命名选择集：3dm 没有存储入口，导入不产生、导出写 warning N/A。
- 不透明用户数据：wasm 没有 `ON_UserData` 级 API，无法安全读写；只有 C++ 原生
  sidecar 能保留未知类字节。文档层支持字段，wasm 路径不伪造。

## 依赖与许可

| 依赖 | 版本 | 许可 | 说明 |
|---|---|---|---|
| [`rhino3dm`](https://www.npmjs.com/package/rhino3dm) | 8.35.0（精确锁定） | **MIT**（Robert McNeel & Associates） | 包内自带 `rhino3dm.wasm`（unpacked ≈ 6.7 MB）；运行时从包目录加载，不联网 |

本包自身许可为 MIT（与仓库一致）。

`rhino3dm@8.35.0` 的两个 API 事实（都已在本包内适配，不依赖未定义行为）：

1. `Ellipse` 的构造器没有暴露（`new Ellipse(...)` 抛 `no accessible constructor`），
   且 `Circle` 只能构造世界 XY 平面的圆 —— 圆/椭圆改用有理二次 NURBS 精确表示；
2. 大量 getter 在该构建里是**方法**（`file.settings()`、`curve.points()`、
   `mesh.vertices()`），按 `rhino3dm.d.ts` 的签名调用。

## 测试

```bash
node --test packages/bio-3dm/src/*.test.ts
```

测试全部使用**真实 rhino3dm wasm**：夹具由 rhino3dm / `bio-geo` 构造器现场构造
（图层/点/线/圆/椭圆/弧/折线/样条/网格/Extrusion），覆盖六种初等曲线与自由
NURBS 的精确往返（采样误差 <1e-9）、单位换算、空文档、坏字节、Extrusion 与
不支持类型的告警。
