# P170 曲线族与 OCCT 几何 shape 内核（M2a + M1b）

> 状态：**完成（2026-11-28）**
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M2 / M1b、
> [p169-geo-foundation.md](p169-geo-foundation.md)（底座）。
> 验收：`docs/ui-mockups/real/p170-acceptance.mjs`（58/58）。

## 1. 交付范围

本批同时落地两条互不依赖的线：

- **M2a 曲线族**：圆、三点弧、椭圆、样条（拟合点）的契约/存储/HTTP/UI；
- **M1b 内核**：OCCT 的顶点/边/折线/平面面 shape 构造、网格化、射线拾取、
  包围盒、释放，以及 `/api/geo/shape/*` 路由。

**不含**：曲线求交/修剪/分割/连接/偏移（M2b）、NURBS 控制点编辑、
内核曲线构造（圆/弧/椭圆/样条仍由客户端采样显示）、把面显示切到内核（M3）。

## 2. 数据模型（`bio-geo`）

在 P169 的 point/line/polyline/planar-surface 之上新增（id 仍 `cv-`，共用 `counters.curve`）：

| kind | 字段 | 校验 |
|---|---|---|
| `circle` | `center`(point) / `normal` / `radius` | center 存在、normal 非零、radius > tolerance |
| `arc` | `start` / `through` / `end`（均 point） | 三点不重复、不共线（叉积 > tolerance·尺度） |
| `ellipse` | `center` / `normal` / `majorRadius` / `minorRadius` / `rotation` | major ≥ minor > tolerance、normal 非零、rotation 有限 |
| `spline` | `fitPoints[]` / `closed` | open ≥2、closed ≥3、点不重复 |

同时收紧 P169 遗留：**闭合多段线至少 3 点**（原允许 2 点）。

查询/纯函数：`circleCenter`、`arcPoints`、`arcGeometry`（三点外心 + sweep∈(0,2π)）、
`ellipseParams`、`splineFitPoints`、`sampleCurve`（圆/椭圆 64 段、弧按 sweep、
样条 centripetal Catmull-Rom 每段 8 细分）、`curveLength`（圆周/弧长解析、
椭圆 Ramanujan、样条折线近似）、`curveBounds`；`documentBounds` 纳入曲线；
`refsOf/referrersOf` 覆盖新引用。

> 采样与长度是**显示/属性近似**；M2b 再用 OCCT 精确曲线/长度。

## 3. HTTP `/api/geo/*`

`POST /api/geo/objects` 新增：

```json
{"kind":"circle","center":"pt-1","normal":[0,0,1],"radius":2}
{"kind":"arc","start":"pt-1","through":"pt-3","end":"pt-2"}
{"kind":"ellipse","center":"pt-1","normal":[0,0,1],"majorRadius":3,"minorRadius":1.5,"rotation":0}
{"kind":"spline","fitPoints":["pt-1","pt-2","pt-3"],"closed":false}
```

`POST /api/geo/update` 按 kind 透传 patch；字段白名单/类型错 400，
几何非法 422（带 issues），删除被引用 409（带 referrers）。
保存/打开/撤销/新建行为不变。

## 4. UI（`bio-plugin-cad3d`）

新增命令（建模页「几何」组，共 **15 条**）：

| id | 标题 | 交互 |
|---|---|---|
| `cad3d.geo.circle` | 圆… | 拾取 1 个已有点作中心 → 半径对话框（m，>0）→ 创建；normal 固定 +Z |
| `cad3d.geo.arc` | 弧 | 依次拾取 3 个已有点（start/through/end）→ 创建 |
| `cad3d.geo.ellipse` | 椭圆… | 拾取 1 点作中心 → 长/短半轴 + 旋转角（°）→ 创建；normal +Z |
| `cad3d.geo.spline` | 样条 | 连续拾取点，Enter/双击结束（≥2）→ 创建 open 样条 |
| `cad3d.geo.move` | 移动点… | 恰选中 1 个点 → X/Y/Z 绝对坐标对话框 → 更新（一次 undo） |

- 拾取提示继续走视口底部窄条；Esc 取消；非法输入内联报错、零请求；
- 新曲线用 `THREE.Line` 绘制采样折线（闭合首尾相连），拾取按折线=线优先级；
- 右栏面板：圆（中心/半径/长度）、弧（三点/半径/圆心角/弧长）、
  椭圆（中心/半轴/旋转/长度）、样条（拟合点数/闭合/长度）。

## 5. OCCT shape 内核（M1b）

契约（`bio-solid`，独立于 `SolidKernel`，向后兼容）：

- `GeoShapeSpec`：`vertex` / `edge` / `polyline` / `face`；
- `GeoShapeKernel`：`createGeoShape`、`updateGeoShape`、`tessellateGeoShape`、
  `raycastGeoShape`、`disposeGeoShape`。

HTTP：`POST /api/geo/shape`、`/update`、`/tessellate`、`/ray`、`/dispose`
（`capabilities.cad3d` 门禁，错误沿用 `solid-*` 码 + `httpStatusOf`）。

实测（真实 OCCT worker）：

| 用例 | 数字 |
|---|---|
| face 4×2 | area **8**，bounds 4×2，faceCount 1 |
| tessellate | 4 节点（positions 12）/ 2 三角形（indices 6）/ 4 条边 |
| ray `(2,1,1)+[0,0,-1]` | hit `(2,1,0)`，distance **1**，faceId 0 |
| edge `(0,0,0)-(3,4,0)` | length **5** |
| dispose | `true` → 再 dispose `false`；不存在 shape → 404 |

实现要点/坑：

- `MakeEdge_3(p1,p2)`、`MakePolygon_1 + Add_1 + Close + Wire`、
  `MakeFace_15(wire,false)`（**只认 TopoDS_Wire**）、
  `BRepMesh_IncrementalMesh_2(shape, defl, false, angle, false)`（5 参）、
  `BRep_Tool.Triangulation(face, loc)`（只认 TopoDS_Face，节点为局部坐标，需 `loc.Transformation()`）；
- 拾取用 `gp_Lin_3 + IntCurvesFace_ShapeIntersector`，必须过滤 `WParameter < 0`
  （否则从面背后打射线会返回负距离）；
- shape bbox 必须 `BRepBndLib.Add(shape, box, false)`（`true` 会得空盒）；
- 修了 `solid-loader` 的 `TopExp_Explorer_2` 声明（实际 3 参）；调用点本来就传 3 参；
- 新增 `solid-worker.test.ts`（不加载 wasm 的协议/校验测试）。

## 6. 验收数字（合并后 main）

| 项 | 结果 |
|---|---|
| p170 真机 | **58 / 58 PASS**：圆 12.566 m、椭圆 14.533 m、半圆弧 6.283 m/180°、样条长度与 bio-geo 一致、移动中心后引用跟随、撤销、删除 409、保存重开 id 稳定 |
| OCCT shape | face 面积 8、2 三角形/4 节点、射线距离 1、edge 5、dispose/404 |
| p169 回归 | **61 / 61 PASS** |
| p144 回归 | **50 / 50 PASS，0 SKIP** |
| 全量 `pnpm test` | 见本轮合并后记录（0 fail） |
| typecheck / styles | 0 / 新增 0 |

## 7. 明确未做 / 下一步

- **M2b**：曲线求交（curve-curve/curve-surface）、投影、修剪/分割/连接、
  偏移（2D/3D）、圆角/混接；内核曲线构造（OCCT 的 `Geom_Circle/TrimmedCurve/PointsToBSpline`）。
- **NURBS 控制点/权值编辑**（当前样条用拟合点 + Catmull-Rom 显示近似）。
- 把面/曲线显示切到内核 tessellate（M3 与曲面一起做）。
- 圆/椭圆固定 normal +Z；工作平面/CPlane 在 M7。
- 弧只支持三点；圆心-起终点/角度模式可后补。
