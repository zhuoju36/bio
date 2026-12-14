# ADR-0070：结构文档一等轴线对象（复用三维建模曲线）

- **状态**：已实施（M0–M3 完成；2026-12-15 回写）
- **日期**：2026-12-13
- **影响**：`bio-struct-analysis`（`ProjectDocumentV8` 增加 `axes` 与 `nextAxisId`、校验、store 变更与 undo）、`bio-struct-model`（保存/打开往返）、`bio-plugin-struct`（3D 视口轴线叠加与显隐、捕捉候选源）、`bio-struct-workbench`（轴网生成对话框以轴线为参照）、AI 工具面

---

## 背景

结构设计里"轴线"是**定位基准**：构件、荷载、支座、绘图都依附于它。当前实现有两个缺口：

1. **文档里没有轴线对象**。`ProjectDocumentV8`（`bio-struct-analysis/src/document.ts:5614`）只有 `joints` / `members` / 截面 / 材料 / 荷载等；"轴网"只是**生成计划**——`generate-frame.ts` 的 `planFrame` 把 X/Y/Z 网格直接展开成节点与构件坐标（`generate-frame.ts:1094` 的 grid 点去重），生成后轴线本身不保留。改一根轴线要重跑生成或手工改构件，无法"轴线驱动几何"。
2. **没有统一的曲线几何**。三维建模（`bio-geo`）已有一等曲线模型与纯求值实现：`GeoCurveShape`（直线/多段线/圆弧/椭圆/NURBS/复合曲线，`bio-geo/src/types.ts:325`）、`evaluateCurveShape` / `sampleCurveShape` / `curveShapeLength` / `curveShapeIsClosed`（`bio-geo/src/curve-access.ts:318/382/438/509`）。结构侧没有等价物，所以用户要求"直线、圆弧、椭圆、一般 NURBS"时只能重造一套，必然与建模侧漂移。

同时，捕捉内核已经就绪：`bio-viewport/src/snap.ts` 定义了 `SnapCandidateSource` 契约与 `endpoint / intersection / center / quadrant / midpoint / nearest / grid` 类型（`snap.ts:65`），结构专业的候选源在 `bio-plugin-struct/client/snap-source.js`（当前只生成 node / endpoint / midpoint / grid，`intersection` 明确留 TODO）。三维视口也已有共享 provider 架构（`viewport-scene-provider.js` / `viewport-overlay-provider.js`）。

---

## 决策

### 1. 轴线是文档一等对象，不是生成计划的副产物

`ProjectDocumentV8` 增加**可选**字段（保持 v8，不升版本）：

```ts
export interface StructAxis {
  readonly id: number                 // 文档内唯一，不复用（独立水位线 nextAxisId）
  readonly name?: string              // 仅显示与溯源，不参与计算
  readonly curve: GeoCurveShape       // 与三维建模完全同一套曲线类型
  readonly visible?: boolean          // 缺省 true；只影响显示，不影响捕捉配置
}

interface ProjectDocumentV8 {
  // …既有字段不变
  readonly axes?: readonly StructAxis[]
  readonly nextAxisId?: number
}
```

- **不升 v9**：轴线是纯几何标注，不参与派生、求解、规范验算；缺省（字段缺省）= 无轴线，旧文档零迁移；升版本会让所有既有 v8 文档与上千个夹具同时失效，收益不成立。
- 打开格式仍然**只接受 v8**（`document.ts:72/83`）；轴线校验失败按错误码拒绝整份文档，不静默丢弃。
- 曲线几何**直接复用 `bio-geo` 的 `GeoCurveShape`**：`bio-struct-analysis` 增加对 `@building-in-one/bio-geo` 的依赖（`bio-geo` 只依赖纯数学包 `bio-geom`，无环）。这不是"跨专业插件耦合"，而是两个模型包共用同一曲线契约；不允许结构侧另写一套曲线类型。

支持形式（与三维建模逐项一致）：`line`、`polyline`（含闭合）、`arc`、`ellipse`、`nurbs-curve`、`polycurve`（复合曲线）。坐标是世界坐标（米、Z 向上），与 `joints` 同一空间。

### 2. 校验与错误码

打开文档时逐条校验，首条错误即拒绝并给出稳定码：

| 码 | 条件 |
|---|---|
| `axis-id-invalid` | id 不是正整数、重复，或 ≥ `nextAxisId` |
| `axis-curve-unsupported` | `curve.kind` 不在支持集合 |
| `axis-curve-invalid` | 控制点非有限、NURBS 权重 ≤0/数量不匹配、圆弧半径/角度非法、点数不足 |
| `axis-name-invalid` | `name` 存在但不是字符串 |

曲线合法性复用 `bio-geo` 的求值/采样做冒烟校验（`sampleCurveShape` 能产出 ≥2 个有限点、长度有限），并在 `bio-struct-analysis` 内写显式的 kind 白名单——**不接受**"求值成功就算合法"。

### 3. 存储、undo 与保存往返

- `bio-struct-model` 的 store 增加文档级变更：`addAxis` / `updateAxis` / `removeAxis`（每个调用 = 一条 undo 事务，与成员/荷载同机制）；删除轴线**不级联**任何构件（轴线不是构件的几何来源，只是参考——见 §5）。
- `nextAxisId` 随事务一起前进；`undo/redo` 恢复轴线集合与水位线（沿用 store 既有快照机制）。
- 保存/打开：`GET /api/struct/document.json` 与 `POST /api/struct/document/open` 天然包含新字段；保存后重新打开必须逐字段一致（round-trip 测试）。校验端点 `/api/struct/document/validate` 同步支持。

### 4. 三维视口：轴线作为可开关的绘制参照

- `bio-plugin-struct` 的 3D 视口新增**轴线叠加层**（`viewport-scene-provider` 注册，采样成折线渲染，不参与拾取 AABB 的实体命中）：
  - 逐轴 `visible` + 全局"显示轴线"开关（视图页签/状态栏）；
  - 样式与结构构件区分（细线、低饱和度；选中轴线时高亮）；
  - 与既有图层/隔离/隐藏口径一致：隐藏的轴线不参与捕捉（与 `snap-source.js` 现有可见性过滤同一口径）。
- 显隐是**视图状态**（不进文档、不进 undo）；逐轴 `visible` 是文档字段。
- 轴线不参与求解、不派生节点/构件、不影响质量/荷载/结果。

### 5. 捕捉：端点 / 中点 / 圆心 / 象限点 / 交点

扩展 `bio-plugin-struct/client/snap-source.js`，为轴线生成候选（沿用内核类型与优先级）：

| 内核类型 | 轴线来源 |
|---|---|
| `endpoint` | 曲线起点/终点；闭合曲线的接缝点 |
| `midpoint` | 按**弧长**中点采样（不是弦中点） |
| `center` | 圆弧圆心、椭圆圆心 |
| `quadrant` | 椭圆四分之一点 |
| `intersection` | 轴线两两求交；曲线按自适应折线采样后线段求交，结果标注 `approximate`（NURBS 无解析交点） |

- 候选 `id` 用 `axis:<axisId>:<kind>:<index>`，`label` 如 `轴线 A1 · 端点`；
- 交点数量上限（例如 2000 个候选）与采样密度写进实现，超限截断并在诊断里报告，不静默丢；
- 捕捉半径/类型开关沿用内核 `SnapSettings`（用户可关掉交点）。

### 6. 轴网生成改为"以轴线为参照"

- `generate-frame` 的对话框在已有网格参数之外，可**把已存轴线作为参照线**显示在预览里（只读参考，不改变生成算法）；
- 生成仍产出节点/构件（求解不看轴线）；把"从轴线生成构件"作为后续可选增强，不在本期承诺。

### 7. 非目标

- 不做"轴线驱动构件自动更新"（改轴线自动挪构件）——会与 v8 的 joints 几何契约冲突，需单独 ADR；
- 不做轴号气泡自动排版（先画线 + 捕捉；标注留给后续）；
- 不做 2D 图纸轴线投影（`draft-rs` 侧另行处理）。

---

## 理由

1. **复用而非重造**：三维建模的曲线模型已有完整的类型/求值/采样/长度/闭合判定与测试；结构侧另写一套必然漂移，"完全一致"只能靠同一份代码保证。
2. **不升 v9**：纯标注字段缺省即无，既满足新需求又不制造全仓迁移；文档版本留给真正的几何/语义破坏性变更。
3. **轴线不是构件几何来源**：保持 `joints` 为唯一几何真相，避免"改轴线自动改构件"引入两套真相与撤销歧义。
4. **捕捉走既有内核**：`SnapCandidateSource` 与类型优先级已经过跨专业验证（CAD3D/结构共用），只需提供候选，不改内核。

---

## 被否方案

- **把轴线放进独立的 `.axes.json` 边车文件**：保存/打开/undo 三处都要另写一套同步，且工作区复制/分享容易漏；否。
- **把轴线存在 `specializations` 或 `codes` 字符串里**：无结构、无校验、无 undo；否。
- **轴线用 `members` 的 frame 表达（不可见截面）**：会进派生/求解/结果与质量统计，污染分析模型；否。
- **升 v9 并迁移所有夹具**：本期收益不足，风险大；否（留给未来破坏性变更）。
- **结构侧自建曲线类型**：与"完全一致"目标矛盾；否。

---

## 后果

### 正面

- 轴线成为可存储、可编辑、可捕捉、可保存往返的一等对象；
- 曲线形式与三维建模完全一致（直线/多段线/圆弧/椭圆/NURBS/复合）；
- 绘制框架时可用轴线作视觉参照，端点/中点/圆心/象限/交点可捕捉；
- 为后续"轴线驱动生成""轴号标注""2D 投影"留出干净基础。

### 代价与风险

1. `bio-struct-analysis` 新增对 `bio-geo` 的依赖：两个模型包之间多一条边，需在 ADR 记录并防止反向依赖（`bio-geo` 不得 import 结构包）；
2. 曲线校验边界多（NURBS 权重/点数、圆弧非法参数），需要专门用例；
3. 交点捕捉对 NURBS 是近似（采样折线），必须标注 `approximate`，不能宣称解析精确；
4. store 的 undo 事务与 `nextAxisId` 需要仔细处理（撤销要连水位线一起回退）；
5. 大文档（数百轴线 × 采样点）的视口与捕捉性能需要闸值（候选上限 + 采样密度）。

---

## 路线图与里程碑

| 阶段 | 目标 | 主要交付 | 验收要点 |
|---|---|---|---|
| **M0（文档模型与存储）** | 轴线能存、能校验、能往返 | `StructAxis` 类型与 `axes`/`nextAxisId` 字段；校验（4 个错误码）；store 的 add/update/remove（一条 undo）+ 水位线回退；保存/打开 round-trip；曲线四形式用例 | 新建/编辑/删除轴线后保存再打开逐字段一致；undo/redo 恢复轴线与水位线；非法曲线按码拒绝且不落盘；缺省字段 = 无轴线（旧文档可开） |
| **M1（3D 视口与显隐）** | 轴线在三维视图可见、可开关 | 轴线叠加层（采样折线）；逐轴 `visible` + 全局开关；样式与高亮；与图层/隔离口径一致 | 打开文档即见轴线；全局/逐轴显隐即时生效且不进 undo；隐藏轴线不参与捕捉；10 万构件文档加载无显著回退 |
| **M2（捕捉）** | 端点/中点/圆心/象限/交点可捕捉 | `snap-source.js` 轴线候选；弧长中点；椭圆象限；曲线两两求交（采样近似，标 `approximate`）；候选上限与诊断 | 在轴线端点/中点/圆心/象限/交点附近画构件能精确吸附；关闭交点类型后不再出现交点候选；近似候选有标注 |
| **M3（生成参照与工具）** | 生成对话框以轴线为参照 | 生成预览叠加轴线；`struct.axis_*` 只读/写 AI 工具（列/加/改/删）；文档页与快捷键 | AI 可列出轴线并新建一条 NURBS 轴线；生成预览显示参照；真机验收 |

---

## 实施记录（M2 / M3）

- **M2（命令 + 捕捉 + Ribbon）**：`AX` / `AXP` / `AXA` / `AXD` 命令、捕捉候选（端点 / 中点 / 圆心 / 象限 / 交点，交点标 `approximate`）、Ribbon「轴网」组与 DXF/DWG 导入均已完成（`c03745bd` 及之前的提交）。真机验收：捕捉 `22/22`、导入 `28/28`、Ribbon「轴网」组 `61/61`，均 `ALL_OK`、0 pageerror。
- **M3（生成参照 + AI 工具）**：生成对话框打开时并发读 `GET /api/struct/axes` 与 `GET /api/struct/state.axesGeometry`，用与网格**同一对** `mapX` / `mapY` 把采样折线叠成虚线路径（`data-role="axis-reference"`，闭合曲线用 `Z` 收口，`visible=false` 不画）；图例 `参照：N 条轴线` 只在 N>0 时出现。预览请求、节点/构件计数与文档均未改变——参照层是只读叠加。
- `struct.axis_list` / `axis_create` / `axis_update` / `axis_delete` 四条**客户端** AI 工具经 `api.tools.register` 注册，直接调用既有 HTTP 端点；写成功后 `store.refreshDocument()`。AI 工具手册由 `301 → 305` 个工具（主题仍 20 篇）。
- 单测：生成对话框 `13/13`（含新增 3 条轴线参照用例：坐标映射 + 闭合 + 隐藏 + 0 条 + 端点失败）；轴线工具 `12/12`（URL/method/body、成功/失败、issues 透传、刷新、未打开文档、无 fetch、网络失败）。
- 真机（`BIO_PROFILE=struct`，27/27 `ALL_OK`）：2 可见 + 1 隐藏时 SVG 轴线路径 `2`、图例 `参照：2 条轴线`；隐藏后路径 `1`、图例 `参照：1 条轴线`；删除全部后路径 `0`、不显示图例。`struct.axis_create` 建 1 条 line（`createdIds=[4]`）→ `GET /api/struct/axes` 4 条；`axis_list`（`includeCurve:false`）不带控制点；`axis_update` 改名落库；`axis_delete` 返回 `removedId=4 / remaining=3`；0 pageerror、0 非预期 console error。
- **已知限制**：① 参照层不参与生成（不驱动节点/构件，生成算法仍只看跨度/层高）；② AI 工具仅客户端注册，服务端 `/api/tools` 看不到，且要求文档已打开；③ 写操作各为一条 undo（批量创建也是一条）；④ 曲线坏的轴线会被 `axesGeometry` 跳过（该条不画，不影响其余）；⑤ 预览不可用时参照层也不画；⑥ 轴线端点在预览跨度外时按平面区域裁剪；⑦ `includeCurve:false` 只有摘要，改曲线前仍需默认读一次完整曲线。

---

## 实施记录（轴网命令增强批次）

- **批量写入（一条 undo，全有或全无）**：新增集合端点 `DELETE /api/struct/axes {ids}` 与 `PATCH /api/struct/axes {updates}`；形状坏（空数组 / 重复 id / 空 patch）400，任一目标缺失 404 `axis-not-found` 且零写入，任一曲线坏 422 且零写入；成功在一个 `store.transaction` 里完成，HTTP 撤销栈也只占一步。单条 `PATCH/DELETE /api/struct/axes/:id` 行为不变。`AXD` 多选与「全部」改走一次批量 DELETE。
- **`AXA` 三点弧**：`axis-draw.js` 增加 `variant: 'three-point'`（起点 → 弧上一点 → 终点）；`threePointArcCurve` 求外接圆并选择能经过第二点的起止角方向；三点共线 / 重合 / Z 不同当场拒绝且不写坏轴。命令默认仍是四步，绘制态输入 `3P` / `三点弧` 或点提示条「三点弧」在落第一个点之前切换。
- **变换命令**：新增纯函数 `axes-transform.js`（`translateCurve` / `rotateCurve` / `mirrorCurve`，支持 line / polyline / arc / ellipse / nurbs-curve / polycurve；NURBS 只动控制点，polycurve 保留 `segmentDomains`）。`AXMOVE` / `AXROTATE` / `AXMIRROR` 先读选中轴线，再**一次**批量 PATCH 写回（一条 undo）；Ribbon「轴网」组新增 order 27–29 三个小按钮。镜像口径：世界 XY 平面内过两点的直线、**Z 保持**；conic 取 `normal' = -reflect(normal)`、`xAxis' = reflect(xAxis)`、角度区间不变，从而保持右手帧且镜像两次逐字段回到原值。
- **真机**：`docs/ui-mockups/real/axes-transform-acceptance.mjs`（自起 5943）35/35 `ALL_OK`、0 pageerror；覆盖 M1 点选/Shift 选中两条、移动/旋转/镜像各一次批量 PATCH + 一次 undo 全回退、`AXA 3P` 三点弧过第二点（距离 0）、`AXD` 多选一次批量 DELETE + 一次 undo 恢复。
- **已知限制**：① 变换命令的选择集来自 M1 的选中轴线，没有选择时不猜目标；② 变换会话只收坐标文本（绝对 / 相对 / 极坐标 / 鼠标方向 + 直接距离），不接受画布点选落点；③ 镜像线取世界 XY 平面内的两点、Z 保持（不是任意三维平面）；④ 圆弧 / 椭圆的镜像通过翻转 `normal/xAxis` 表达，起止角不变；⑤ 超出曲线白名单的 kind 返回 `{error}`，不静默透传。

---

## 关联

- [ADR-0056：结构文档 v7 joints 一等实体](0056-struct-document-v7-joints-first.md)（几何唯一真相）
- [ADR-0059：材料对象 + 截面 parts 组合 v8](0059-section-material-composition-v8.md)（当前文档版本）
- [ADR-0068：二维制图 AutoCAD 式命令行](0068-cad2d-autocad-command-prompt.md)（捕捉/命令交互参考）
- `bio-geo/src/curve-access.ts`（复用的曲线求值实现）
- `bio-viewport/src/snap.ts`（捕捉内核契约）
- `bio-plugin-struct/client/snap-source.js`（本 ADR 要扩展的候选源）
