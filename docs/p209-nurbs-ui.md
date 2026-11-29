# P209 NURBS 曲线 UI（阶段 B）

> 状态：**完成（2026-11-29）**
> 关联：[p207-nurbs-kernel.md](p207-nurbs-kernel.md)、[p208-nurbs-doc.md](p208-nurbs-doc.md)、[p205-controlpoints-a.md](p205-controlpoints-a.md)。
> 验收：`docs/ui-mockups/real/p209-acceptance.mjs`（72/72）。

## 1. 创建/显示
- `cad3d.geo.nurbs`「控制点曲线…」：连续点选 ≥2 极点 → 对话框 degree（1..min(3,poles-1)）、periodic（本期只支持开放，勾选拒绝）；
- clamped uniform knots/mults（首尾 p+1、中间 1）；`POST /api/geo/objects kind:nurbs-curve`，一条 undo；
- 客户端 de Boor 有理采样（开放 clamped），绘制/长度近似/包围盒/拾取；面板次数/极点/是否有理/周期/控制点组/权重。

## 2. 控制点/权重
- 阶段 A 控制点模式新增 nurbs 组 `[controlPoints]`，控制网=极点多边形；拖极点（底层 pt）曲线随动；
- 增删极点拒绝并给原因（需节点插入并同步 knots/mults）；
- `cad3d.geo.nurbs-weight`：恰 1 条 NURBS + 1 极点（或选中极点反查），weight>0；非有理先补全 1；一次 update 一条 undo；非法内联；
- `cad3d.geo.nurbs-info` 只读显示 degree/knots/mults。

## 3. 内核/HTTP
- `/api/geo/curve` 新增 `kind:'nurbs'` → `createGeoNurbsCurve`；project/intersect/trim/split 可用；offset 禁用（无平面法向）；
- `curve-spec` 已支持 nurbs base（p208）。

## 4. 实测（p209 72/72）
- 3 极点 degree2：knots [0,1]/mults [3,3]；一条 undo；视口/面板正确；
- 控制点 3 极点 2 段；Gumball 拖中间极点曲线变化 + undo；
- weight 1→0.5 曲线变化 + undo；非法 0 内联；
- 内核投影 `kind=nurbs` 成功（curve-1）；
- 594 tests（client 533 + geo-api 61）；0 pageerror/0 非预期 error。

## 5. 与 Rhino 的剩余差异
- 周期 NURBS：文档/内核支持，UI 本期只开放曲线，未做周期展开/闭合创建；
- 极点增删/节点插入/升阶/重建：未做；
- 权重只支持单独极点编辑，无权重表/批量；
- 曲面控制点：OCCT Array2 未绑定、改后无法回贴 BRep 面，只能读/几何对象级改；需 native 才能对齐 Rhino。
