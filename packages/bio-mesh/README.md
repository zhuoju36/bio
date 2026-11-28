# @zhuoju36/bio-mesh

网格内核**契约**与纯函数（M5a / P173），零运行时依赖。

## 定位

- `MeshData` 与 `bio-solid` 的网格结构**同构**（positions / normals / indices /
  faceOfTriangle / edges），但本包不依赖 `bio-solid`：网格子系统要在内核、
  浏览器与测试里独立复用。
- `MeshKernel` 是 SPI：建网格、布尔、减面、修复、测量、导入导出与释放。
  实现见 `@zhuoju36/bio-mesh-manifold`（manifold-3d wasm）。
- 错误是**值**（`{code, message, field?}`），不是 `Error` 子类；码表见
  `MESH_ERROR_CODES`。

## 提供的能力

| 文件 | 内容 |
|---|---|
| `types.ts` | `MeshData` / `MeshInfo` / `MeshKernel` / 错误码 |
| `validate.ts` | `validateMeshData`（畸形输入报问题、不抛异常） |
| `geometry.ts` | `computeBounds` / `computeArea` / `computeVolume` / `isManifold` |
| `repair.ts` | `weldVertices` / `removeDegenerateTriangles` / `orientTriangles` / `repairMesh` |
| `io.ts` | `parseObj` / `parseStl`（ASCII + 二进制）/ `parsePly` / `writeObj` / `writeStlAscii` / `writePly` |

单位一律 **SI（米）**；三角形顶点索引是 32 位无符号整数。

## 未实现（M5b / 后续）

- 四边/混合网格、UV、材质分组（当前只有三角网格）；
- 孔洞自动填补（`repairMesh` 只统计边界边，不缝合）；
- 重网格 / SubD / QuadRemesh；
- glTF、3MF。

许可：MIT。
