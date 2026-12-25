# P178 B-rep 编辑内核（M4）

> 状态：**内核完成（2026-11-28）**；HTTP/UI 待接。
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M4、[p172-surfaces.md](p172-surfaces.md)。
> 验收：`solid-brep-kernel.integration.test.ts`（9 例真机，95 断言）。

## 1. 契约

`@building-in-one/bio-solid` 新增 `GeoBrepKernel`：
```ts
applyGeoBrep(op)        // fillet/chamfer/shell/offset/thicken/section
tessellateGeoBrep(id)   // 与 surface 同构 MeshData
disposeGeoBrep(id)
```
- 结果存 `brep-N` 独立命名空间；源 body/shape/surface 不改；
- `valid` 用 `BRepCheck_Analyzer`；失败不注册半成品；
- 错误复用 `solid-invalid-parameter`/`solid-body-not-found`/`solid-operation-failed`。

## 2. 实测（1 m 立方体，真机 OCCT）

| op | 结果 |
|---|---|
| fillet r=0.1 | volume **0.9755870138909416**、area 5.4736、26 面、valid |
| chamfer d=0.1 | volume **0.9453333333333331**、area 5.2669、26 面、valid |
| shell t=0.05（开 faceId 0） | volume **0.2305**、area 9.42、11 面、valid |
| shell t=0.05（封闭空腔） | volume **0.271**、area 10.86、12 面、valid |
| offset 0.1 | volume **1.6984365737320355**、bbox -0.1..1.1、26 面 |
| thicken 4×2 面 0.1 | volume **0.8**、area 17.2、6 面、bbox z -0.1..0 |
| section 两立方体 | 6 条交线、valid；不相交 422、同 id 400 |

重载：`MakeFillet(shape,ChFi3d_FilletShape)` 2 参、`Add_2(r,edge)`；`MakeThickSolid_1()` + `MakeThickSolidByJoin` 9 参；`MakeOffsetShape_1()` + `PerformByJoin` 8 参；`BRepAlgoAPI_Section_3(a,b,true)`。

## 3. 限制

- fillet/chamfer v1 **全部边**（无稳定 edgeId）；
- fillet/chamfer/shell 需实体体积；单张面走 thicken/offset；
- shell 支持多 faceIds 但只测了单开口；thicken 只测 planar face；section 只测 body×body；
- section 结果是边：faceCount/area=0、无 volume，用 tessellate edges 判非空。

## 4. 待接

HTTP `/api/solid/brep*`、客户端命令（圆角/倒角/抽壳/偏移/加厚/截面）与 brep 渲染；shell 面选择用 tessellate 的 `faceOfTriangle`。
