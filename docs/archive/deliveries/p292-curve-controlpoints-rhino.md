# P292 曲线控制点编辑对齐 Rhino（多选 / 框选 / Gumball / 坐标输入）

> 状态：**完成**（2026-11-30）
> 关联：[p205-controlpoints-a.md](p205-controlpoints-a.md)（阶段 A：控制网/增删）、
> [p232](../../ui-mockups/real/p232-acceptance.mjs)（v3 虚拟控制点基线）、
> [p195](../../ui-mockups/real/p195-acceptance.mjs)（Gumball 手柄语义）。
> 验收：`docs/ui-mockups/real/p292-acceptance.mjs`（**93/93**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。

## 1. 本批目标

把“单控制点拖动”升级为 Rhino 式控制点编辑：多选（跨曲线、框选）、整组拖动、
控制点 Gumball、方向键微调与命令行坐标输入、批量删除；**一条拖动/一次输入
只写一条 undo**，Esc 取消零写入，控制点选择不破坏对象选择。

## 2. 状态与 API

`geoSession` 新增 `controlPointSelectionSet`（有序、去重）：

```js
[{ curveId, groupIndex, pointIndex }, ...]
```

- `controlPointSelection` 保留为**焦点**（最后/仍有效的选中项），面板/状态栏
  `控制点 i/N`、插入控制点仍用它；
- 虚拟控制点（v3 曲线）以所属曲线作为对象选择锚点，并**保留**已有非点对象
  选择（跨曲线 Shift/框选才能继续看到其它曲线的控制点）；
- 点引用控制点（旧 v2 文档）仍以底层 `pt-N` 作为对象选择锚点，保持旧行为；
- 对象选择换成别的对象时集合自动失效；`applyDocument`（undo/换文档/节点编辑）
  会逐项归一化，删掉失效控制点。

调试 API（`window.__cad3dGeo`）：

| API | 作用 |
|---|---|
| `controlPoints().selectionSet / selectedCount / selectedCurveCount / centroid` | 多选快照 |
| `selectControlPoints(entries, {mode})` | `replace` / `append` / `remove` / `toggle` |
| `controlPointCentroid()` | 选中集合质心 |
| `controlPointBoxSelect(drag, modifiers)` | 窗口/交叉框选（页面坐标） |
| `moveControlPoints(delta)` / `moveControlPointsInput(text)` | 整组平移 / 命令行坐标 |
| `transformControlPoints(op, entries?)` | 与 Gumball 同一套变换规格 |
| `nudgeControlPoints(direction, {step})` / `setControlPointNudgeStep(v)` | 方向键微调与步长 |
| `dragControlPoints(moves)` | 调试/验收直接提交多点拖动 |
| `startControlPointMove()` / `cancelControlPointMove()` | 命令行移动输入会话 |
| `controlPointMarkers()` | 标记含 `selected` / `key`，验收断言高亮 |

纯函数层：`client/geo-controlpoint-edit.js`（归一化、质心、框选、平移/旋转/
缩放规格、批量删除、坐标解析、nudge 方向），不 import three/DOM。

## 3. 交互

### 3.1 选择
- 单击：覆盖为一个控制点；**Shift** 加选；**Ctrl/⌘** 已选则减选、未选则加选；
- 框选：左→右 = **窗口**（严格在框内）；右→左 = **交叉**（标记方块半宽 6 px
  与窗口边界接触也算命中）；Shift/Ctrl 分别加选/减选；
- 跨曲线：支持选中多条曲线后跨曲线单击/框选；所有选中标记橙色高亮；
- 控制点模式下框选**不**改对象框选结果；拖空白仍走普通对象框选。

### 3.2 拖动
- 拖任意选中点：整组按同一 delta 移动；拖未选中点先并入选择（Shift/Ctrl 语义）；
- 拖动平面 = 过被拖点、法向为当前工作平面；视线与平面近乎平行时退回相机朝向；
- **Snap**：捕捉命中把被拖点吸到捕捉点（会跳过“吸附到同曲线已有点导致重复点”
  的非法目标）；**CPlane**：方向沿当前工作平面；
- **Shift** 轴锁：保留世界位移最大的轴；
- 松手一次 `script(update)` = 一条 undo；Esc/pointercancel 只清预览，零写入。

### 3.3 Gumball
- 控制点选择非空时 Gumball 出现在选中集合质心，作用于这组控制点；
- 平移/旋转/缩放与对象 Gumball 同一套手柄/数值输入，松开一次一条 undo；
- 与对象 Gumball 互斥：控制点选择优先；清空控制点选择后回到对象目标；
- 控制点模式下 Gumball 拖拽预览只覆盖控制点坐标，提交后才写文档。

### 3.4 微调 / 坐标输入
- 方向键 `←/→/↑/↓` 沿工作平面 X/Y，`PageUp/PageDown` 沿法向；
- 默认步长 0.1 m（与网格最小格一致），`setControlPointNudgeStep` 可改；
- 命令行坐标：
  - `dx,dy,dz`（可 2 个）= 相对增量（沿工作平面）；
  - `@dx,dy` = 同上（Rhino 相对坐标写法）；
  - `w x,y,z` = **绝对世界坐标**（选中集合质心落到该点）；
  - `a x,y,z` = 绝对工作平面坐标（u,v,w）；
- 控制点选中且没有活动命令时，命令栏直接输入坐标即移动；`cpmove` /
  `cad3d.controlpoints.move` 进入显式输入态（命令栏提示 + Enter 提交 / Esc 取消）。

### 3.5 插入/删除
- 插入保持“当前焦点”（选中点之后插入，新点成为焦点）；
- 删除：单点仍走原命令；**多选**（跨曲线/跨组）按对象/组倒序删除，合并成一次
  `script` = 一条 undo；最低点数（开放 2 / 闭合 3 / patch 边 2）整批拒绝；
  共享点只解除引用，最后一条引用删掉才删 `pt-N`；
- `Delete/Backspace` 在控制点模式下删除选中控制点（不是整条曲线）。

## 4. 不变式

- **一条手势/一条命令 = 一条 undo**：多点拖动、Gumball、nudge、坐标输入、
  批量删除都只发一次文档事务；
- **Esc 零写入**：拖动、Gumball、移动输入、批量会话取消都不写文档；
- **选择不破坏对象**：虚拟控制点选择保留已有对象选择，属性面板/图层命令仍能
  定位曲线；
- **权重/节点命令不动**：`cad3d.geo.nurbs-weight`、`cad3d.nurbs.insert-knot`、
  `cad3d.nurbs.remove-knot` 仍注册、行为不变；控制点选择不写权重。

## 5. 验收

`node docs/ui-mockups/real/p292-acceptance.mjs`（端口 5392，arch-scheme）：

- **93/93**：单击/Shift/Ctrl、窗口/交叉框选、跨曲线高亮、多点拖动同 delta、
  CPlane/Shift 轴锁、Snap 端点、Esc 零写入、控制点 Gumball 平移/旋转/缩放、
  方向键默认/可设步长、`@`/裸增量/`w` 绝对坐标、`cpmove` 提示/提交/Esc、
  批量删除/Delete 键/最小值拒绝/插入保持焦点、权重/节点命令仍在；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog；
- 回归：p232 67/67、p236 70/70、p235 72/72、p289 105/105。
  （p236 脚本在 P291 起底部 dock 默认 AI 标签后需先显式打开命令标签，已补一行。）

## 6. 未支持 / 差异

- **权重**：控制点模式不编辑 NURBS 权重（UI/命令仍是 `编辑权重…`，与 P221 一致）；
- **控制点锁定**：没有 Rhino 的“锁定控制点/解锁”状态与命令；
- **点引用控制点的拖动预览**：提交正确（写 `pt-N`），但拖动中只移动控制点标记，
  底层点对象在松手后由文档刷新到位；虚拟控制点的预览是逐点实时覆盖；
- **共享点**：点引用曲线共享同一个 `pt-N` 时，移动该控制点会同时改变引用它的
  所有曲线（文档拓扑决定，非本批引入）；删除时只解除被编辑对象的引用；
- **复制/镜像控制点**：未提供“只复制选中控制点”的独立命令，仍走对象复制。

## 7. 文件

- 新增：`packages/bio-plugin-cad3d/client/geo-controlpoint-edit.js`
  与 `client/test/geo-controlpoint-edit.test.js`；
- 修改：`geo-controlpoints.js`（焦点兼容/面板多选）、`geo-session.js`（多选状态）、
  `geo-viewport.js`（多选高亮/框选/多点拖动/控制点 Gumball/nudge）、
  `index.js`（命令动作/坐标输入/调试 API/Delete 键）、
  `geo-controlpoint-commands.js`（`移动控制点`）、`geo-commandline.js`（`cpm/cpmove`）、
  `ribbon-layout.js`（功能区 6 条控制点命令）。
