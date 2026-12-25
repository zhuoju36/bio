# P190 曲线连接 + 点到曲线投影（M2b 收尾）

> 状态：**完成（2026-11-29）**
> 关联：[p174-curve-edit-ui.md](p174-curve-edit-ui.md)、[p170-curves.md](p170-curves.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M2b。
> 验收：`docs/ui-mockups/real/p190-acceptance.mjs`（44 断言全通过；脚本已迁移到 v4 坐标语义）。

## 1. 连接（join）
- 命令 `cad3d.geo.join` 连接：恰选 ≥2 条 line/polyline；端点距离 ≤1e-6 连成单链；
- v4 直线/折线顶点自带 `[x,y,z]` 坐标；`joinPolylines` 同时接受坐标与 v1–v3 的
  `pt-N` 点引用（坐标顶点用 `@x,y,z` 标签参与排链，写入文档的是坐标）；
- 有分叉/断口给可操作错误（最近端点距离）；首尾重合则 closed，去重首尾；
- 用 `/api/geo/script` 事务同时 create 新 polyline + delete 原线（一条 undo）；点对象不在删除列表；
- 圆/弧/椭圆/样条禁用（内核无精确 join），给原因；
- 纯函数 `joinPolylines`：链排序/翻转/端点比较/闭合判定/错误原因。

## 2. 点到曲线投影
- 新增 `POST /api/geo/curve/project {curveId, point}`（内核 `projectPointToGeoCurve`）→ 最近点/距离/参数；
- 命令 `cad3d.geo.project-to-curve`：恰选 1 点 + 1 条内核曲线（circle/arc/ellipse/spline/trimmed/offset）；
  通过 curve-spec 建内核曲线 → 投影 → 批量建 point（一条 undo）；
- 投影点与已有点重合（<1e-6）不重复建，直接选中；line/polyline 禁用。

## 3. 实测（p190 44/44）
- 两条共端点线 join → 1 条 3 顶点坐标 polyline，删除 2 条源线、对象数减 1，一条 undo 恢复 2 条线；
- 点+圆投影生成曲线上的点、距离正确；重复投影不新增；
- 不支持类型禁用/错误原文；0 pageerror、0 非预期 console error；
- 390 tests（client+geo-api）全绿；typecheck/styles 0。

## 4. 限制
- join 只支持 line/polyline；曲线 join 需内核新增精确连接；
- 投影只针对内核曲线，不含曲面投影；
- 投影/join 不使用子对象选择（需先选中整条曲线/点）。

> 后续（`fix-legacy-acceptance`）：P231/v3 坐标化后 `joinPolylines` 仍只接受点引用，
> 真实文档上「连接」必然报“顶点不存在/坐标非法”；已补坐标顶点解析并新增单测，
> p190 脚本改断言坐标 polyline（44/44）。
