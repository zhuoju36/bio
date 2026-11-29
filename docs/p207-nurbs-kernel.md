# P207 NURBS 曲线控制点读写/重建（阶段 B 内核）

> 状态：**完成（2026-11-29）**
> 关联：[p206-nurbs-spike.md](p206-nurbs-spike.md)、[p205-controlpoints-a.md](p205-controlpoints-a.md)。
> 验收：`solid-curve-nurbs-kernel.integration.test.ts`（7 例，85 处断言）。

## 1. 契约

`GeoCurveKernel` 新增：
```ts
createGeoNurbsCurve({degree,poles,weights?,knots,multiplicities,periodic})
readGeoCurveControlPoints(curveId)   // 圆/弧/椭圆 → null；spline/nurbs 返回真 poles/knots/mults/weights
setGeoCurvePoles(curveId, edits)     // 同一 curveId 重建
setGeoCurveWeights(curveId, edits)   // 仅 rational
```
- `GeoCurveKind` 增加 `'nurbs'`，独立入口，不改既有 create 判别联合；
- worker 4 个新 op（30→34）；新曲线进 `curve-N`，可 tessellate/project/split/trim/dispose；offset 不支持（无平面法向）。

## 2. 关键重载/数字

- 重建：`Geom_BSplineCurve_1(poles,knots,mults,degree,periodic)`（5 参全给）或 `_2(...,weights,...,true)`（7 参）；
- 读：**用 `_1` 输出参数**；spike 说 `Weights_2()` 可删是错的——删后同一条圆长度变 ~0，生产统一用 `_1`；
- 校验：非周期 `sum(mults)=poles+degree+1`；周期 `sum - mults[0]=poles`（按 `BSplCLib::NbPoles`，不是简写）；
- 6 点 spline read：degree 3、poles 6、knots [0,0.5,1]、mults [4,2,4]、length 7.158061629；改 pole1 y+1 → 7.681442084；
- 1/4 圆有理二次：length **1.5707965592414295**（π/2 差 2.32e-7）；改 weight 0.5 → 1.525971763；
- 周期三次 8 极点：periodic true、length 5.662296593；改 pole0 x=1.2 → 5.916671103，仍 periodic；
- 91 内核 integration tests + 75 bio-solid tests；build/typecheck/styles 0。

## 3. 限制

- split/trim 段是 Geom_TrimmedCurve，read 返回 null、set 422（不拥有 poles/knots）；
- 非有理曲线不能改权重；越界/非法参数 400；
- 文档/HTTP/UI 待阶段 B2（[p208]）。
