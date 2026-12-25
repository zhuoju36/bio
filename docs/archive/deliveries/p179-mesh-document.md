# P179 网格文档对象（M5b 文档层）

> 状态：**文档/HTTP 完成（2026-11-28）**；UI 待接。
> 关联：[p175-mesh-foundation.md](p175-mesh-foundation.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5。
> 验收：bio-geo/model + geo-api **117 tests**。

## 1. MeshDef

```ts
{ kind:'mesh', id:'ms-N', layerId,
  positionsBase64, indicesBase64, normalsBase64?,
  triangleCount, vertexCount, style? }
```
- 小端 Float32/Uint32 base64；`counters.mesh`；无引用；
- 校验：base64 严格解码、4 字节对齐、计数匹配、索引 < vertexCount、normals 长度；
  **单对象解码后 ≤16 MB**（`geo-mesh-too-large`）；错误 `geo-mesh-invalid`；
- 纯函数：`encodeMesh/decodeMeshDef/decodeMeshBase64/meshBounds/meshVolume/meshStats`；
- `documentBounds` 纳入全部顶点；`documentStats.meshes`。
- Store `createMesh/updateMesh`（重编码+校验，一条 undo）；保存/打开/图层/批量兼容；
  旧 v2 文档缺 `counters.mesh` 在 parse/open 补 0（版本仍 2）。
- HTTP 走既有 `/api/geo/objects` 与 `/api/geo/update`：服务端从 base64 重算 vertex/triangle 数（不信客户端）。

## 2. 实测

- 8 顶点/12 三角单位立方体：创建 200（客户端谎报 999 被重算为 12/8）、state 849 B、bounds 0..1、volume **1**；
- 更新平移 +2 → bounds 2..3、volume 1；坏 base64 400；索引越界 422 `geo-mesh-invalid`；
- save 969 B、new/open 恢复 counters.mesh=1、delete/undo；
- 117 tests（geo 8 + store 3 + HTTP 2 新增）0 fail；typecheck/styles 0。

## 3. 限制 / 后续

- state 携带 base64，满额 16 MB 网格约 21.3 MB 响应；M5b 需分片/外置文件；
- 未做 mesh UI（导入/显示/布尔/减面/修复/导出）；M5b 接 `/api/mesh/*` 与 `/api/geo/objects`；
- 16 MB/对象上限；无 glTF/3MF、无 remesh/SubD。
