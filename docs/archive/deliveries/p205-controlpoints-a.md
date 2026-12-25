# P205 控制点阶段 A（Rhino 式显示/控制网/增删）

> 状态：**完成（2026-11-29）**
> 关联：[p170-curves.md](p170-curves.md)、[p172-surfaces.md](p172-surfaces.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p205-acceptance.mjs`（100/100）。

## 1. 控制点拓扑
`controlPointGroups` 支持：
- line 端点、polyline 顶点、arc 三点、circle/ellipse 圆心、spline 拟合点；
- trimmed/offset 递归源链（只读）；
- planar origin/u/v（第 4 角虚拟）、extrude/revolve profile、loft 每截面、sweep profile+path、patch 四边界；
- mesh 不提供（点太多）。

控制网：组内折线（闭合补回边）+ 等点数组间对应点连线；不等点数只画组内。

## 2. UI
- 命令组「控制点」：`cad3d.controlpoints.on/off/toggle/insert/delete`；状态栏「控制点：开/关」；
- 选中对象（及引用选中控制点的对象）绘制青绿控制网 + 小方块标记；选中控制点橙色；标记不参与拾取，点击命中底层 pt；
- 面板：组数/点数/可增删/原因/当前组；
- 增删：polyline/spline/extrude/revolve/loft/sweep/patch；插入=相邻点中点，loft 所有截面同步 index；删除保持开放≥2/闭合≥3/patch 边≥2；共享点只解引用；一条 undo。

## 3. 实测（p205 100/100）
- PointsOn/Off；拖控制点更新曲线/曲面；polyline/spline 增删；loft 全截面同步；patch 边界插入；
- 圆/弧/椭圆/trimmed/offset 增删拒绝并给原因；隐藏/锁定不显示；
- 520 client tests；0 pageerror/0 非预期 error。

## 4. 与 Rhino 的差异
本阶段控制点 = **点引用/拟合点**，不是真 NURBS 控制点：无节点矢量、权重、周期化控制点；
圆/弧/椭圆只显示圆心/三点，控制点增删拒绝。真 NURBS 曲线见阶段 B（[p206-nurbs-spike.md](p206-nurbs-spike.md)）。
