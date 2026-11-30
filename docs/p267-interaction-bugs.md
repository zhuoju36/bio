# P267 交互缺陷修复：框选/空白取消/多段线偶数段/交互式曲线创建/Delete

> 状态：**完成**
> 关联：[p184-interaction.md](p184-interaction.md)、[p200-selection2.md](p200-selection2.md)、
> [p240-mesh-subobject.md](p240-mesh-subobject.md)、[p249-selection-c1.md](p249-selection-c1.md)、
> [p242-command-selection.md](p242-command-selection.md)。
> 验收：`docs/ui-mockups/real/p267-acceptance.mjs`（110/110，真实浏览器；
> 0 pageerror / 0 非预期 console error / 0 原生 dialog）。
> 回归：p236 70/70、p232 67/67、p235 82/82、p240 69/69。

## 1. 用户报告与根因

| # | 现象 | 根因 |
|---|---|---|
| 1 | 有对象时空白拖框不框选 | `createGeoDrawController.reset()` 只关了 `bio-cad3d-picking` class，**没有 `setDrawActive(false)`**。视口 `drawActive` 是独立闩锁，一次绘制结束后仍为 true；`onPointerMove` 把所有移动当成橡皮筋、`onPointerUp` 把所有点击当成取点，永远走不到框选/空白选择分支。用户是在“画完对象之后”框选，所以看起来是“有对象就不灵”。 |
| 2 | 空白单击不能取消选中 | 同上：pointerup 被 `drawActive` 分支截走，`onPick(null)` 根本不触发。 |
| 3 | 多段线完成后只看到奇数段 | 绘制层 `addSegments` 按“端点对”两两消费坐标（`index += 2`），而多段线给的是**连续顶点**。4 个顶点只画出 0-1、2-3 两段，1-2、3-4 被丢掉。line 只有 2 点所以看不出来，注释线段本来就是端点对所以也没暴露。 |
| 4 | 点/圆/椭圆/弧/样条/NURBS 只能先建点再点选 | 命令表与功能区仍挂旧点选路径（要求文档里已有 `pt-N`）。P231/v3 起曲线已是坐标直写，但交互没跟上。 |
| 5 | Delete 键无效 | `cad3d.geo.delete` 只有命令/按钮入口，没有任何键盘入口；Delete/Backspace 在 body/画布聚焦时没有监听。 |

## 2. 修法与边界

### 2.1 绘制态复位（根因，不叠特判）

`reset()` 在清预览/拾取态时同步 `viewport.setDrawActive(false)`。成功提交、Esc、非法输入后取消、视口重挂都走同一个 `reset()`，不存在第二条收尾路径。

键盘（Esc/Enter/Backspace）改为**window 捕获阶段**：绘制会话激活时这几个键属于绘制，不会被底部 AI 抽屉的 `document` 监听先 `preventDefault` 吞掉；输入框聚焦仍提前返回，交给 dock 自己的文本语义。

### 2.2 框选与空白单击

视口原有窗口/交叉语义保持不变；本轮只修掉“绘制态抢占”。框选提示仍走视口窄条（不堆 toast）：

- 左→右 = 窗口选择；右→左 = 交叉选择（CSS class `is-crossing`，实线边框）。
- 无修饰替换选择；Shift/Ctrl/⌘ 追加。编组展开、选择过滤器、可见/锁定排除沿用 P200/P212。
- 空白单击（未拖动、未命中）`select(null)`；命中对象仍按原优先级选中。

### 2.3 多段线逐段预览与全部段写入

- 预览：每个 `pointermove` 用“已取点 + 光标点”重建橡皮筋，第 N 次点击后立刻有 N 段预览；`drawPreviewInfo` 同时返回 `points`（标记）与 `path`（曲线折线）。
- 绘制层：多段线改用 `addCurve`（连续折线 + 闭合补边），不再走按端点对消费的 `addSegments`。新增调试快照 `polylineRender()` → `{id, vertexCount, segmentCount}`，验收直接断言 5 顶点 / 4 段。
- 坐标直写、一条 create（一条 undo）不变。

### 2.4 交互式曲线创建（命令优先）

同一命令 ID / 功能区入口改为新交互，坐标直写，不再引用 point 对象：

| 命令 | 取点 | 产物 |
|---|---|---|
| `cad3d.geo.point` | 单击/坐标 1 点 | `{kind:'point', point}` |
| `cad3d.geo.circle` | 圆心 + 半径点 | `{kind:'circle', center, normal, radius}`，半径 = 平面内两点距离 |
| `cad3d.geo.ellipse` | 中心 + 长轴端点 + 短轴端点 | `{kind:'ellipse', center, normal, majorRadius, minorRadius, rotation}`；短轴更长时交换半轴并转 90° |
| `cad3d.geo.arc` | 三点弧；或 C/提示行切换圆心-起点-终点 | `{kind:'arc', start, through, end}`（圆心模式换算中点） |
| `cad3d.geo.spline` | 连续拟合点，Enter 结束 | `{kind:'spline', fitPoints, closed:false}` |
| `cad3d.geo.nurbs` | 连续极点，Enter 结束 | `{kind:'nurbs-curve', controlPoints, degree, knots, multiplicities, periodic:false}`；次数自动取 `min(3, 极点数-1)`，clamped uniform 节点 |

所有模式共用 `createGeoDrawController`：实时预览（圆/椭圆闭合采样、弧/样条/NURBS 真实采样折线，不是标记连线）、Backspace 撤上一点、Esc 零写入、非法坐标留在绘制态并在 dock/命令历史内联报错、提交只走一次 `geoSession.create`。

旧“先建点再选点”的 line/polyline/点/圆/弧/椭圆/样条/NURBS 命令已从命令表与功能区移除；`geo-commands.js` 里的点选控制器只保留给曲面/注释/测量等仍按“点选已有点”工作的命令。

### 2.5 Delete / Backspace

`index.js` 新增视口键盘监听（`Delete` 与 `Backspace`）：

- 只认 body/画布/视口内元素聚焦；输入框、`contenteditable`、对话框、原生 `<dialog open>` 一律不抢。
- 绘制/拾取/命令选择会话进行中、Gumball/控制点拖动中不删除。
- 有选中（含网格子对象）→ 调用**同一个** `cad3d.geo.delete` 命令描述符，即同一个 `deleteSelected` 动作：多选/组/子对象/引用保护语义一致，一条 undo。
- 无选择 → 只给提示（“没有选中对象：先在视口点选对象，再按 Delete 删除。”），不进入等待选择的新会话、不产生 undo。

## 3. 验证

```bash
./node_modules/.bin/tsc -b
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-plugin-cad3d/client/test/*.test.js
node docs/ui-mockups/real/p267-acceptance.mjs
node docs/ui-mockups/real/p236-acceptance.mjs
node docs/ui-mockups/real/p232-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
node docs/ui-mockups/real/p240-acceptance.mjs
```

- p267：110/110（含真实鼠标逐段多段线、窗口/交叉框选、空白取消、Shift/Ctrl、Delete/Backspace 与输入框聚焦保护、六种交互式曲线 + 预览 + Esc 零写入 + 一条 undo）。
- p236 70/70、p232 67/67、p235 82/82、p240 69/69。
- `pnpm test` 中 `examples/bio-demo-web/src/solid-worker.test.ts` 的
  `SOLID_WORKER_OPS.length === 41` 断言在本分支基线上已是 42（本轮未改
  solid worker / bio-solid 任何文件，属既有失败，如实记录）。
