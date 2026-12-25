# P174 曲线编辑 UI（M2b 交互层）

> 状态：**完成（2026-11-28）**
> 关联：[p170-curves.md](p170-curves.md)、[p173-curve-edit-model.md]（文档层）、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M2b。
> 验收：`docs/ui-mockups/real/p174-acceptance.mjs`（54/54）。

## 1. 交付

在 P173 的 `trimmed-curve` / `offset-curve` 文档对象与 M2b 内核之上，补四条 UI 命令与曲线内核 HTTP 桥：

| 命令 | 交互 | 写入 |
|---|---|---|
| `cad3d.geo.curve-offset` 偏移曲线… | 恰选 1 条圆/弧/椭圆（spline/链式 spline 源禁用）→ 距离（正外扩/负内缩） | `offset-curve{source,distance}` |
| `cad3d.geo.curve-trim` 修剪曲线… | 恰选 1 条曲线 → start/end（0..1，start<end） | `trimmed-curve{source,start,end}` |
| `cad3d.geo.curve-split` 分割曲线… | 恰选 1 条曲线 → 参数列表（升序、去重、(0,1)） | N+1 个 `trimmed-curve`，**批量一条 undo** |
| `cad3d.geo.curve-intersect` 求交… | 恰选 2 条内核曲线 → 内核求交 | 交点去重后**批量建 point，一条 undo** |

- 批量端点：`GeoStore.createObjects` + `POST /api/geo/objects/batch`（一次提交一条 undo，失败零写入）；
- 曲线内核桥：`POST /api/geo/curve`、`/curve/trim`、`/curve/offset`、`/curve/intersect`、`/curve/dispose`
  （`geo-api.ts` 纯函数服务；非 HTTP 层单独测）；
- `geo-curve-session.js`：文档曲线 → `curve-spec` → base 建一次 + trim/offset 重放；定义哈希缓存/引用计数；
  删除/卸载 dispose；内核 503/422 原文，不伪造交点；
- 显示/面板：`trimmed-curve`/`offset-curve` 客户端采样（切段/法向平移）、折线绘制、拾取、
  类型名与源 id/参数/近似长度；精确长度/包围盒以内核为准（注释）。

## 2. 验收数字

- p174 真机 **54/54**：偏移圆（近似长 15.701 m）、修剪弧、分割圆 3 段（一次 undo/redo）、
  两圆求交生成 2 个点（一条 undo）、无交点不写文档、spline 偏移禁用且有原因、
  批量 HTTP 一次 undo、0 pageerror / 0 非预期 console error；
- 客户端 161 + geo-api 37 = **198 tests**；全仓 7184 pass / 0 fail；
- typecheck 0、check:styles 新增 0。

## 3. 偏差 / 边界

- **line/polyline 对四条命令统一禁用**（内核无精确直线/折线曲线），比只禁 spline 更严格但避免注定失败；
- 偏移/修剪/分割的**文档对象**由文档层创建，内核只用于求交；面板长度是采样近似；
- 未做：连接/合并（join）、点到曲线投影的 UI、曲线-曲面投影；投影/连接在后续 M2b 收尾或 M7；
- 批量点/曲线是各自独立对象，没有“交点自动分割”一键流程（可后续组合）。
