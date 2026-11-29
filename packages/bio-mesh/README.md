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
| `remesh.ts` | `remeshMesh`：各向同性三角重网格（split / collapse / flip / 切向松弛 / 投影） |
| `io.ts` | `parseObj` / `parseStl`（ASCII + 二进制）/ `parsePly` / `writeObj` / `writeStlAscii` / `writePly` |

单位一律 **SI（米）**；三角形顶点索引是 32 位无符号整数。

## 各向同性重网格（`remeshMesh`）

Botsch–Kobbelt 风格，纯函数：一轮迭代依次做 split（长边中点）→ collapse
（短边，带链接条件/翻转/价数检查）→ flip（价数向 6 靠拢）→ 切向 Laplacian
松弛 → 投影回**原始网格**最近点。边界顶点只沿原始边界折线移动、拐角钉住；闭合
实体的棱/角按二面角识别为特征，合并时保持特征位置，避免"削角"导致体积偏小。

```ts
import { remeshMesh } from '@zhuoju36/bio-mesh'
const result = remeshMesh(mesh, { targetEdgeLength: 0.25 })
// result.mesh / targetEdgeLength / inputTriangles / outputTriangles / iterations / warnings
```

- 输入非法（结构坏、空网格、非流形边、参数越界、超 `maxTriangles`）抛
  `{code,message,field?}`，不静默；
- 体积相对误差 > 1%（目标相对闭合体曲率过粗）会写进 `warnings`，不是错误；
- 输出 `faceOfTriangle` 全 0：重网格后三角与原始 B-Rep 面的对应无法保留。

## 未实现（后续）

- 四边/混合网格、UV、材质分组（当前只有三角网格）；
- 孔洞自动填补（`repairMesh` 只统计边界边，不缝合）；
- SubD / QuadRemesh（四边主导重网格）、体素重网格；
- glTF、3MF。

许可：MIT。
