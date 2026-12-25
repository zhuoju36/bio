# P201 重网格 UI（M5c）

> 状态：**完成（2026-11-29）**
> 关联：[p193-remesh.md](p193-remesh.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5。
> 验收：`docs/ui-mockups/real/p201-acceptance.mjs`（47/47）。

## 1. 命令/对话框
- `cad3d.geo.mesh-remesh`「重网格…」（网格组）：
  - 恰选 1 个网格；未加载/忙/非网格/多选/锁定给原因；
  - `data-geo-dialog="mesh-remesh"`：`targetEdgeLength`（m，默认当前平均边长，0/空=自动）、`iterations`（1–100，默认 5）、`preserveBoundary`、`projectToSurface`；
  - 非法目标内联报错、零请求；取消无请求。
- 会话 `remeshObject`：ensure → `/api/mesh/remesh` → `/api/mesh/read` → `/api/geo/update` 替换原对象（一条 undo）→ 选中；
- notify：`重网格 12 → 240 三角，目标 0.25 m，体积 0.998 m³`；warnings 有则显示首条/总数；
- 面板三角数/体积刷新；视口重建。

## 2. 实测（p201 47/47）
- 立方体 12 三角 → target 0.25 → **240 三角**、体积 **0.998413**（面板 0.998 m³）；
- 一条 undo 恢复 12 三角；非法 target 内联错误零请求；
- 锁定图层后对象掉出选择、命令禁用；
- 472 client tests；0 pageerror/0 非预期 error/0 原生 dialog。

## 3. 偏差
- `/api/mesh/remesh` 仅返回 `{ok, info}`，内核 warnings 未过 HTTP；客户端只在响应带 `warnings` 时展示（真机无该字段，未伪造）；
- target 自动时 toast 显示「目标 自动」（HTTP 不回显实际 target）；
- 面板面积/流形在 update 后仍显示「—」（沿用减面行为）；
- 边界/精度完全由内核决定。
