# P206 真 NURBS 控制点可行性 spike

> 状态：**结论已出（2026-11-29）**；曲线可行，曲面到 BRep 面级不可行。
> 关联：[p205-controlpoints-a.md](p205-controlpoints-a.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。

## 1. 结论

- **曲线：可以做到真 NURBS**：全字段（degree/poles/weights/knots/mults/periodic）可读，可按控制点精确重建，改 pole/weight/degree/knots 后重建；周期曲线可重建；从 BRep edge 可反读+`Copy()` 编辑。
- **曲面：只能到几何对象级**：已有 BSpline 面可读 `Pole(i,j)`、`Copy()` 后 `SetPole_1`、`MakeFace_8` 重量面积；但 **Array2 未绑定**，不能从控制点网格从零建面，也不能把改后曲面贴回带修剪的 BRep face（无 `BRep_Builder.UpdateFace`；`MakeFace_21` 改后面积 0；原地改面使 BRep 无效）。
- **圆/弧/椭圆没有精确转 BSpline 的路**（`GeomConvert_CompCurveToBSplineCurve` 不可用），所以真 NURBS 控制点只对 `spline`/NURBS 曲线开放。

## 2. 曲线关键重载/数字

- 读：`Poles_2()/Knots_2()/Multiplicities_2()` 返回 Array1 副本；`Weights_2()` 仅 `IsRational()`；`Degree()/IsPeriodic()`。
- 重建：`Geom_BSplineCurve_1(poles,knots,mults,degree,periodic)`（5 参）或 `_2(poles,weights,knots,mults,degree,periodic,true)`（7 参）；
- 6 点样条全字段重建：length `10.315250398437353` → 同值（Δ=0），bbox 一致；
- 改第 2 个 pole y+1：length **11.089090439144465**（+7.502%），bbox min y +0.156106、max y +0.562282；
- 1/4 圆有理曲线（degree 2、weights [1,√2/2,1]）：length 1.570796559 vs π/2，Δ 2.32e-7；
- 周期 8 点：periodic=true、knots [0,1]、mults [8,8]；重建必须把 periodic 原样传，否则抛裸异常；
- `SetPeriodic()` 原地改不可逆，生产只对自建 closed 样条使用。

## 3. 曲面关键数字/限制

- loft 面 2×3 poles、面积 8；改 pole(2,2) y+0.5（copy）→ `MakeFace_8` 面积 **8.1513168**（+1.891%），原 face 仍 8；
- patch 面 9×8 poles：改 pole z+0.5 → 面积 10.9881315→10.9910991；`SetPoleCol_1` 整列可改；
- `Geom_BSplineSurface_1/_2`、`PointsToBSplineSurface_2..5` 因 `NCollection_Array2` 未绑定全部不可用；`TColgp_Array2OfPnt` 不存在；
- 回贴修剪面：`MakeFace_21(editedSurface, 原wire)` 面积 0；原地改共享面 bbox 不变且 BRepCheck invalid；需要 native OCCT 或 C++ helper 暴露 pcurve 重建。

## 4. 建议

- 阶段 B 先做**曲线**：新增 `nurbs-curve` 文档对象 + kernel create/read/setPoles/setWeights + UI 控制点/权重/节点；
- 曲面控制网暂不承诺写入：可做只读控制点显示，写入/回贴需 native sidecar 或后续专门 spike。
