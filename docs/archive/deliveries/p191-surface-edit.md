# P191 曲面缝合 / 按平面修剪内核（M3 收尾）

> 状态：**内核完成（2026-11-29）**；HTTP/UI 见 p192。
> 关联：[p172-surfaces.md](p172-surfaces.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M3。
> 验收：`solid-surface-edit-kernel.integration.test.ts`（90 处断言，真实 worker）。

## 1. 契约

`GeoBrepKernel` 新增：
```ts
sewGeoSurfaces(surfaceIds: string[], tolerance?): Promise<GeoBrepResult>
trimGeoSurface(surfaceId, {origin, normal, keepSide:'positive'|'negative'}): Promise<GeoBrepResult>
```
- 结果进 `brep-N`，复用 tessellate/dispose；kind 扩展 `'sew' | 'trim'`；
- 校验：sew ≥2 个 surface、id 不重复、tolerance >0；trim origin/normal 有限、零法向 400、keepSide 枚举；
- 错误：参数 400 / surface 不存在 404 / 几何 422。

## 2. 实测（真机）

- 共边 2×(4×2) 平面 sew：area **16**、faceCount 2、valid、bounds 0..8×0..2；
- 不共边（y 错开 3）sew：area 16、2 面、valid，OCCT 返回复合体（契约不承诺单壳）；
- 4×4 z=0 平面按 x=2 trim：positive area **8**（x 2..4）；negative area 7.999999999999999（x 0..2）；
- 斜切（法向 [1,1,0] 过 (2,2,0)）：两侧各 8，面积和 16；
- 4×2×2 拉伸实体 trim：volume **7.999999999999998**、area 24、6 面；
- 整块裁空 → 422「保留侧没有剩余面」；反向保留 → 完整 16。

## 3. 实现

- sew：`BRepBuilderAPI_Sewing(tol, true,true,true,true)`（0–4 参 BindingError）+ `Perform(progress)`；
- trim：`BRepPrimAPI_MakeBox_4(gp_Ax2, dx,dy,dz)` 按法向构半空间盒（边长=包围盒对角线×2）→ `BRepAlgoAPI_Common_3` 精确交；裁空 422；
- worker ops `brep-sew`/`brep-trim`，客户端方法同名。

## 4. 限制

- sew 只接受 `surface-N`；不承诺结果一定是单壳（按 OCCT 实际报告）；
- trim 语义 = 保留 `dot(p-origin, normal) >= 0` 一侧；平面不与模型相交但保留侧包含全部时返回完整形状；
- 按曲线修剪见 S3（[p244-surface-trim.md](p244-surface-trim.md)）；本页的按平面修剪保留；无封口 cap；
- HTTP/UI 待 p192 接线。
