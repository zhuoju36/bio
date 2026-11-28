# P180 B-rep / 网格 HTTP 路由（M4/M5a 接线）

> 状态：**完成（2026-11-28）**
> 关联：[p178-brep.md](p178-brep.md)、[p175-mesh-foundation.md](p175-mesh-foundation.md)、[p179-mesh-document.md](p179-mesh-document.md)。
> 验收：`geo-brep-api.test.ts` + `mesh-api.test.ts`（27 tests，真实 manifold wasm）。

## 1. B-rep：`/api/solid/brep*`

| 路由 | 请求 | 返回 |
|---|---|---|
| `POST /api/solid/brep` | `GeoBrepOp` | `{ok,result}` |
| `POST /api/solid/brep/tessellate` | `{brepId, options?}` | `{ok,mesh,faceCount}` |
| `POST /api/solid/brep/dispose` | `{brepId}` | `{ok,disposed}` |

- `parseGeoBrepOp` 在 service 层，字段错误重定基（`field` 去 `spec.`）；`httpStatusOf` 400/404/422/503；
- 未知路由/非 POST → 404 `geo-brep-unknown-route`；
- cad3d 门禁：struct profile 503 `geo-disabled`。

## 2. 网格：`/api/mesh*`

`create`（base64 或数组）/ `boolean` / `simplify` / `repair` / `measure` / `read` / `export` / `import` / `dispose`；
- 懒加载单例 `createManifoldMeshKernel()`；wasm 加载失败 503 `mesh-unavailable`；
- 错误：`mesh-invalid-parameter` 400、`mesh-not-found` 404、`mesh-not-manifold`/`mesh-operation-failed` 422、
  `mesh-unsupported-format` 400、`mesh-unavailable` 503、>16MB 413 `mesh-too-large`、未知路由 404 `mesh-unknown-route`；
- `export` 返回 `bytesBase64`，`read` 返回数组化 MeshData 供 three 渲染。

## 3. 实测

- B-rep：box 1m → fillet 0.1 **volume 0.9755870138909416**、26 面、valid；tessellate 1608 positions/1884 indices；dispose/404；
- 网格：单位立方体 volume **1**、12 三角；union **1.5**；export obj 260 B base64 → import volume 1；read 24/36；
- 27 tests（brep-api 12 + mesh-api 15，真实 manifold wasm）0 fail；build/typecheck/styles 0；
- struct profile：两族路由 503 `geo-disabled`。

## 4. 待接

客户端 M4 UI（圆角/倒角/抽壳/偏移/加厚/截面）与 M5b 网格 UI（导入/显示/布尔/减面/修复/测量/导出）；两者都消费本路由。
