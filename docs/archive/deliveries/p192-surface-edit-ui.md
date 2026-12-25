# P192 曲面缝合/修剪 HTTP + UI（M3 收口）

> 状态：**完成（2026-11-29）**
> 关联：[p191-surface-edit.md](p191-surface-edit.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M3。
> 验收：`docs/ui-mockups/real/p192-acceptance.mjs`（69/69）。

## 1. HTTP
- `POST /api/solid/brep/sew {surfaceIds, tolerance?}` → `sewGeoSurfaces`；
- `POST /api/solid/brep/trim {surfaceId, plane:{origin,normal,keepSide}}` → `trimGeoSurface`；
- 400/404/422/503 由 `httpStatusOf`；未知路径 404 `geo-brep-unknown-route`；cad3d 门禁沿用。

## 2. UI
- `cad3d.surface.sew` 缝合曲面…：≥2 个生成曲面（extrude/revolve/loft/sweep/patch/planar）→ 确保内核 surfaceId → POST sew → `brepSession.adopt(result)` 显示/选中；notify area/faceCount/valid；
- `cad3d.surface.trim` 修剪曲面…：恰 1 个曲面；对话框 `data-geo-dialog="surface-trim"`：
  `offset`（沿当前 CPlane 法向，−50..50）、`keepSide`（positive/negative）；origin=CPlane.origin+normal*offset；
- 两条命令在建模页「曲面编辑」组；结果与 M4 B-rep 共用 brep-N/结果列表/tessellate/清空释放；
- surfaceSession 新增 `ensure(objectId, document)`（缓存命中零请求，失败显式重试）。

## 3. 实测（p192 69/69）
- 两个共边 4×2 平面 UI 缝合：area **16.000**、faceCount 2、valid、视口 overlay=1；
- 4×4 平面（CPlane origin (2,0,0)、normal +X）offset=0 positive → area **8.000**；重建后 negative → **8.000**；
- 面板 缝合曲面/修剪曲面 + area/faceCount/valid；清空 3 个结果后 brep tessellate 404；
- 356 client + 19 geo-brep-api = **375 tests** 全绿；0 pageerror/0 非预期 error。

## 4. 限制

- 缝合无参数对话框（容差默认 1e-6）；不承诺单壳；
- 本页的修剪只支持平面；按曲线修剪/Join/Untrim 见 S3（[p244-surface-trim.md](p244-surface-trim.md)）；无封口 cap；
- 结果仍是会话态 brep，不写回文档/保存；
- M5 重网格/SubD、M6 DWG/3MF 未做。
