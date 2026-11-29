# P208 NURBS 曲线文档层（阶段 B）

> 状态：**完成（2026-11-29）**
> 关联：[p207-nurbs-kernel.md](p207-nurbs-kernel.md)、[p205-controlpoints-a.md](p205-controlpoints-a.md)。
> 验收：bio-geo/model + geo-api **164 tests**；HTTP 冒烟通过。

## 1. 文档对象

```ts
{ kind:'nurbs-curve', id:'cv-N', layerId,
  degree, controlPoints:[pt...], weights?, knots, multiplicities, periodic, style? }
```
- 极点用 point 引用；共用 `counters.curve`；refsOf/图层/撤销/保存/批量/脚本兼容；
- 校验与 `Geom_BSplineCurve_1` 同口径：degree 1..25、极点数≥degree+1、极点不重复、weights 长度/正数、knots 严格升序、mults 同长且正整数、
  非周期 `sum(mults)=poles+degree+1`、周期 `sum-mults[0]=poles`；错误 `geo-nurbs-curve-invalid`；
- `resolveCurveChain` 支持 nurbs base，返回内核同构 spec；trimmed source 接受 nurbs，offset 仍只允许圆/弧/椭圆；
- 客户端采样目前是**控制多边形近似**（精确走内核）。

## 2. HTTP/Store
- `POST /api/geo/objects` kind nurbs-curve；`/update`、`/update/batch` 白名单；
- `GET /api/geo/curve-spec` 返回 nurbs base spec（poles 坐标化）；
- `createNurbsCurve`/`updateNurbsCurve` 一条 undo、失败零写入；save/open 兼容。

## 3. 实测

- 3 极点二次 NURBS（knots [0,1]、mults [3,3]）创建 200、curve-spec 200；移动中间极点后 spec 坐标跟随；save/open 保留；
- 164 tests（新增 25）0 fail；typecheck/styles 0；curl 端口 5271 通过。

## 4. 限制

- 文档层采样是控制多边形近似；UI 需 de Boor/内核；
- 3dm/glTF 导出暂跳过 nurbs 并 warning；
- UI 创建/控制点/权重编辑在 p209。
