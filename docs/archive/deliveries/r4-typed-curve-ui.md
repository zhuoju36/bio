# R4：CAD3D 类型化曲线 UI/编辑 + 保型回归

状态：已实现并验收（R4）。关联：[R2 文档 v6 类型化](r2-typed-curves.md)、
[ADR-0061](../../adr/0061-typed-curve-storage.md)。
范围：`packages/bio-plugin-cad3d/client/**`、`examples/bio-demo-web/**`；
配套修改 `packages/bio-geo-model`（shape 补丁）、`packages/bio-3dm`（PolyCurve
导入与近似弧守卫）、`packages/bio-geo`（整圆扫角浮点容差）。**未改**
geom-rs / C++ sidecar，未改 R2/R3 的 v6 文档契约。

## 1. 显示 / 选择 / 属性

### 1.1 客户端曲线适配层

新增 `packages/bio-plugin-cad3d/client/geo-typed-curve.js`（纯 JS、无 three/DOM）：

- 读取/校验六种 v6 曲线 shape：line / arc / ellipse / polyline / polycurve /
  nurbs-curve；
- 采样：线/折线直接取顶点，弧/椭圆按扫角分配段数（整圆/整椭圆闭合），
  polycurve 逐段拼接，NURBS 用 de Boor（周期曲线先做 Piegl & Tiller 的
  unperiodize 再采样）；
- 解析长度：线、弧（r·扫角）、椭圆（复合 Simpson 数值积分）、折线、复合曲线、
  NURBS 采样近似；
- 包围盒、端点、闭合判定、反向、拆分、修剪、连接、偏移、参数编辑、NURBS 降级；
- 稳定指纹（采样缓存）与类型直方图。

`geo-model.js` 接入：

- `GEO_CURVE_KINDS` / `GEO_KERNEL_CURVE_KINDS` 扩到六种类型化曲线；
- `isArchDocument` 接受 **v6**（R2 之后客户端此前只认 v2–v5，会把服务端
  返回的每一份文档判成“未加载”，这是 R4 修掉的一个实际断点）；
- `buildDrawData`：曲线统一走 `curves` 桶，输出 `primitiveKind`（typed kind 或
  旧 primitive）、`segments`、`closed`、`length`；polycurve 额外给
  `parts[]`（逐段 kind/采样/长度）与 `partCount`/`continuity`；NURBS 额外给
  `controlPoints`/`degree`/`weights`（控制点显示）；
- `sampleCurveObject` / `curveLengthObject` / `curveSampleSignature` 覆盖新 kind；
- `closedCurvePolygon`、`objectOutline`、`objectCenter`、`collectBounds`、
  `selectionSummary`、`groupObjects`、拾取优先级全部覆盖新 kind；
- 选择过滤器新增「复合曲线」桶（17 类）；typed 整圆按扫角 2π 归入「圆」。

### 1.2 属性面板（按类型）

`geo-panel.js` 新增分支：

| 类型 | 面板字段 |
|---|---|
| line | 起点/终点/长度/方向角（XY，逆时针为正） |
| arc | 圆心/半径/起始角/终止角/圆心角/法向/是否整圆/弧长/端点 |
| ellipse | 中心/长半轴/短半轴/长轴 xAxis/起止角/是否整周/周长（数值积分）/弧长 |
| polyline | 顶点数/闭合/长度/顶点预览 |
| polycurve | 段数/段类型直方图/continuity（G0/G1）/闭合/总长/逐段类型/参数域 |
| nurbs-curve | 次数/极点/节点/重数/有理/周期/控制点组/权重/长度（近似） |

NURBS 老分支保留（v5 文档的 `nurbs-curve + primitive` 仍可读）；`kindLabel`
直接按 v6 kind 显示「直线/圆弧/椭圆/多段线/复合曲线」。

## 2. 编辑命令与降级规则

### 2.1 服务端写入面（必要扩展）

- `bio-geo-model.store`：`GeoObjectUpdatePatch` 新增 `shape`（整条
  `GeoCurveShape` 替换）。允许在六种曲线 kind 之间切换（全部共用 `cv-` 前缀与
  curve 计数器），用于显式降级；`id`/`layerId` 始终来自目标对象，样式缺省保留。
  几何合法性仍由原有 `#commit` 全量校验兜底。
- demo `geo-api`：开放 typed create（line/arc/ellipse/polyline/polycurve）、
  typed patch（`shape`），并补上 `GEO_OBJECT_KINDS`；新增递归 shape 解析器。
- 旧 `nurbs-curve + primitive` 创建/编辑路径保持可用（v5 兼容）。

### 2.2 绘制 / 新建

`geo-draw.js` 的 line/polyline/circle/arc/ellipse 改为发 **typed create**：
圆 = 扫角 2π 的 arc；椭圆带 xAxis 与整周角度。spline 仍走
`nurbs-curve + primitive`（v6 没有 spline kind），NURBS 控制点曲线直接发
nurbs-curve。

### 2.3 通用变换

`geo-transform.js` / `geo-mirror-array.js`：

- line/polyline/polycurve：任意仿射保型（polycurve 逐段变换）；
- arc/ellipse：移动/旋转/等比缩放/镜像保型；
- 镜像：`normal' = -R(normal)`、`xAxis' = R(xAxis)`、角度不变（det<0），
  arc/ellipse 端点与几何精确反射；
- **轴向非等比缩放 arc/ellipse**：显式降级为 NURBS（精确有理二次/周期表示），
  `describeTransform` 与 toast 带 warning；polycurve 整体保持 polycurve，
  内部 arc/ellipse 段降级为 NURBS 段并带 warning；
- nurbs-curve 仍走 `controlPoints` 补丁，避免与旧 HTTP 字段重复。

### 2.4 曲线编辑

`geo-curve-edit.js`：

- `splitCurvePayloads` / `piecesForIntervals` 对 typed 曲线直接产出**同类型**
  shape：line→line、arc→arc、ellipse→ellipse、polyline→polyline、
  polycurve→polycurve；NURBS 仍走内核 `trimmed-curve`；
- `joinTypedCurves` + `buildTypedJoinScriptActions`：同端点（1e-6）的
  line/arc/ellipse/polyline/polycurve 连成一条 **polycurve**，自动排序/翻转；
  闭合对象、断口、分叉给可读原因；一次脚本事务 create + delete = 一条 undo；
- `reverseCurveShape`：line 交换端点、polyline 倒序、arc/ellipse 翻法向并取负
  角度、polycurve 段倒序并逐段反向、NURBS 极点/节点反排；
- `offsetCurveShape`：圆弧/整圆解析保型（r±d）；非圆椭圆显式返回
  `approximate`，UI 落 `offset-curve` + warning；line/polyline/polycurve/
  nurbs 明确拒绝（与 R2 offset 白名单一致）；
- 参数编辑：`editCurveShape` 支持 line 端点、arc 圆心/半径/起止角、
  ellipse 中心/长短轴/起止角、polyline 顶点增删/闭合、NURBS 控制点/权重；
- 面板入口：`[data-action="edit-curve"]` 打开「曲线参数…」对话框，
  `[data-action="reverse-curve"]` 反转；都走 `session.update({shape})` = 一条 undo。

## 3. 保型率与类型计数

夹具与命令：`packages/bio-plugin-cad3d/client/test/geo-typed-preservation.test.js`
（固定种子，每类 **12 条随机尺寸**，共 84 条；结果写
`/tmp/r4-preservation-results.json`）。

操作：move / rotate / uniform-scale / nonuniform-scale / mirror / split /
trim / reverse / edit / join / offset，共 **924 次**。

| 指标 | 数值 |
|---|---|
| 总执行 | 924 |
| 进入类型/几何判定（applied） | 804 |
| 进入判定且保型（preserved） | **756** |
| 显式降级（nonuniform arc/ellipse/polycurve 内段） | 48 |
| 显式近似（非圆椭圆 offset → offset-curve） | 12 |
| 明确拒绝（内核路径/闭合 join/白名单外 offset 等） | 108 |
| 失败（类型突变 / 几何超差 / 降级无 warning） | **0** |
| **保型率** | **756 / (804 − 48) = 100%（≥95%）** |
| 最大几何误差（512 段双向点—折线距离） | **3.34e-4 m**（阈值 1e-3，采样分辨率限制） |

按类型（保型 / 参与判定）：

| 类型 | 保型/判定 | 降级 | 近似 | 拒绝 |
|---|---|---|---|---|
| line | 120/120 | 0 | 0 | 12（offset 不支持） |
| arc | 120/120 | 12 | 0 | 0 |
| circle | 108/108 | 12 | 0 | 12（join 闭合） |
| ellipse | 108/108 | 12 | 12 | 0 |
| polyline | 108/108 | 0 | 0 | 24（闭合 join / offset） |
| polycurve | 96/96 | 12（内部段） | 0 | 24（join 闭合 / offset） |
| nurbs | 96/96 | 0 | 0 | 36（split/trim 交付内核 / join） |

按操作：

| 操作 | 保型 | 降级 | 近似 | 拒绝 |
|---|---|---|---|---|
| move / rotate / uniform-scale / mirror | 84/84 各 | 0 | 0 | 0 |
| nonuniform-scale | 36/84 | 48 | 0 | 0 |
| split | 68/68 | 0 | 0 | 16（NURBS 走内核） |
| trim | 68/68 | 0 | 0 | 16（NURBS 走内核） |
| reverse | 84/84 | 0 | 0 | 0 |
| edit | 72/72 | 0 | 0 | 12（polycurve 逐段编辑） |
| join | 68/68 | 0 | 0 | 16（闭合对象） |
| offset | 24/24（arc+circle） | 0 | 12（椭圆） | 48（其它类型） |

### 3dm 导出→重导入类型计数

同一夹具（整椭圆）84 条：line 12 / arc 24 / ellipse 12 / polyline 12 /
polycurve 12 / nurbs 12。

| | line | arc | ellipse | polyline | polycurve | nurbs | 一致率 |
|---|---|---|---|---|---|---|---|
| 导出前 | 12 | 24 | 12 | 12 | 12 | 12 | — |
| 重导入 | 12 | 24 | 12 | 12 | 12 | 12 | **84/84 = 100%（≥99%）** |

导出/导入 warnings 均为 0；二次往返直方图不变。为使 polycurve 计数一致，R4
补了 `bio-3dm` 的 `PolyCurve → polycurve` 导入分支；同时给
`tryGetArc`/`tryGetCircle` 增加**精确等价守卫**，避免非圆椭圆弧被近似成圆弧。

## 4. 真机数字与截图

脚本：`docs/ui-mockups/real/r4-acceptance.mjs`；日志
`docs/ui-mockups/real/r4-verify-log.txt`。
服务：端口 **5293**，`BIO_PROFILE=modeling`（含三维 CAD），隔离
`/tmp/r4-arch-*`。

- **31/31 PASS**，`0 pageerror`，`0 非预期 console error`；
- 新建 8 条曲线（line×2 / arc×2 = 弧+整圆 / ellipse / polyline / polycurve /
  nurbs），文档 v6 落盘类型正确；
- 属性面板：line 5.000 m / 36.870°；arc r=2、90°、弧长 3.142 m；
  ellipse 4/2、周长 19.377 m；polyline 4 顶点闭合；polycurve 2 段
  直线+圆弧、G0；NURBS 2 次 3 极点；
- 面板编辑：圆弧半径 2→3 仍为 arc；反转直线端点交换仍为 line；
- split：类型化直线 1→2 条 line；join：2 条 line → 1 条 2 段 polycurve；
  offset：圆弧 r=3→3.5 仍为 arc；
- 移动：line/arc 类型保持；轴向非等比缩放：arc/ellipse → nurbs-curve（2 条），
  toast 含「降级 2 条：圆弧在非等比缩放下不能保持类型…」；
- 保存→重开直方图一致：
  line 3 / arc 3 / ellipse 1 / polyline 1 / polycurve 2 / nurbs 1；
- 3dm 导出→重导入同一文档直方图一致（同上）；
- 截图（`/tmp/r4-typed-*.png`）：
  - `r4-typed-00-created.png`：六种曲线创建
  - `r4-typed-01-props-line.png`：直线属性
  - `r4-typed-02-props-types.png`：NURBS/复合曲线属性
  - `r4-typed-03-edit-dialog.png`：参数编辑对话框
  - `r4-typed-04-split-join-offset.png`：拆分/连接/偏移
  - `r4-typed-05-scale-downgrade.png`：非等比缩放降级
  - `r4-typed-06-reopen.png`：保存重开
  - `r4-typed-07-3dm-roundtrip.png`：3dm 往返

## 5. 测试与门禁

| 门禁 | 结果 |
|---|---|
| `node --test packages/bio-plugin-cad3d/client/test/*.test.js` | **1208 / 1208 pass** |
| `node --test packages/bio-geo/src/*.test.ts` | **137 pass** |
| `node --test packages/bio-geo-model/src/*.test.ts` | **95 pass** |
| `node --test packages/bio-geom/src/*.test.ts` | **44 pass** |
| `node --test packages/bio-3dm/src/*.test.ts` | **26 pass** |
| `node --test examples/bio-demo-web/src/geo-*.test.ts` | **221 pass** |
| `tsc -b`（全仓） | **0** |
| `pnpm typecheck` | **0**（R4 期间并行 2D UI 新增样式后按仓库流程更新过一次 design-token 基线；R4 自身未新增 token 违规） |

新增/更新的关键测试：

- `client/test/geo-typed-curve.test.js`：采样/长度/闭合/反向/变换/镜像/
  split/trim/join/offset/NURBS 降级/参数编辑（14 项）；
- `client/test/geo-typed-model.test.js`：v6 文档绘制、属性、包围盒、拾取、
  摘要、过滤器（3 项）；
- `client/test/geo-typed-preservation.test.js`：上述保型回归 + 3dm 往返（2 项，
  同时产出报告数字）；
- `bio-geo-model/src/typed-curve-edit.test.ts`：shape 补丁、跨 kind 降级、
  undo/redo、保存重开（5 项）；
- `examples/bio-demo-web/src/geo-typed-api.test.ts`：typed create/patch、400/422、
  polycurve 嵌套拒绝（5 项）；
- `bio-3dm/src/io.test.ts`：PolyCurve 导入、椭圆弧不被近似成圆弧（2 项）；
- 既有 `geo-model` / `geo-draw` / `geo-filter` 测试按新契约更新。

## 6. 剩余缺口（诚实边界）

1. **非等比缩放 arc/ellipse 按设计降级**：48/48 条显式转 NURBS，warning 文案
   与直方图都记录降级；不是“保型失败”，但确实不是原类型。
2. **非圆椭圆 offset 不保型**：精确偏移不是椭圆，UI 落 `offset-curve`（内核
   近似）并 warning；批量回归记为 approximate（12 条），不计入保型率分母。
3. **椭圆弧的 3dm 交换**：3dm 的 `ON_Ellipse` 没有角度区间，R2 起就按控制点
   NURBS 导出并 warning；重导入是 NURBS（或经精确分类恢复为 `ellipse`）。
   3dm 类型计数夹具因此使用整椭圆；椭圆弧属于**显式已知降级**。
4. **NURBS 的 split/trim** 仍走内核 `trimmed-curve`（v6 历史包装），不在客户端
   切成 nurbs 段；NURBS 不参与 typed join（会明确拒绝）。
5. **polycurve 整体降级 NURBS 不支持**：非等比缩放保持 polycurve，仅把内部
   arc/ellipse 段降级；不做整条升次拼接（需要内核级 join/升次）。
6. **闭合 polyline/polycurve 的 split 拒绝**（避免跨接缝产生错误的两段），
   修剪用子区间 `curveShapeTrim` 支持；闭合曲线 join 拒绝。
7. **参数编辑对话框只覆盖 line/arc/ellipse/polyline**：polycurve 用 split/join
   管理段，NURBS 用控制点模式/权重/节点对话框（既有 P 系列入口）。
8. **真机新建路径**：验收脚本用客户端 `session.create`（与绘制命令完全相同的
   typed create 写入面）创建六类曲线，再走真实 UI 的选择/属性/参数编辑/
   split/join/offset/变换/保存重开/3dm；未逐条演示“视口点 2–4 次”的绘制手势。
9. **3dm 整圆扫角浮点容差**：修复了 `end = start + 2π` 时取模落入极小正数、
   把整圆误判成极短弧的问题（`bio-geo`/`bio-3dm`/客户端三处 `positiveSweep`
   同口径）；更一般的“非规范周期节点窗口”仍按 R2/R3 的近似兜底处理。
