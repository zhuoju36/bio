# @building-in-one/bio-mesh

网格内核**契约**与纯函数（M5a / P173），零运行时依赖。

## 定位

- `MeshData` 与 `bio-solid` 的网格结构**同构**（positions / normals / indices /
  faceOfTriangle / edges），但本包不依赖 `bio-solid`：网格子系统要在内核、
  浏览器与测试里独立复用。
- `MeshKernel` 是 SPI：建网格、布尔、减面、修复、测量、导入导出与释放。
  实现见 `@building-in-one/bio-mesh-manifold`（manifold-3d wasm）。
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
| `plane.ts` | `splitMeshByPlane` / `trimMeshByPlane`（平面切割/修剪，可选封口）/ `buildBoundaryCutter`（闭合折线 → 棱柱切割体） |
| `join.ts` | `joinMeshes`：多网格拼接 + 按容差焊接重合顶点（Join/Weld，不是布尔） |
| `edges.ts` | `extractEdgeLines`：边界环 / 特征边折线（世界坐标） |
| `io.ts` | `parseObj` / `parseStl`（ASCII + 二进制）/ `parsePly` / `writeObj` / `writeStlAscii` / `writePly` |

单位一律 **SI（米）**；三角形顶点索引是 32 位无符号整数。

## 各向同性重网格（`remeshMesh`）

Botsch–Kobbelt 风格，纯函数：一轮迭代依次做 split（长边中点）→ collapse
（短边，带链接条件/翻转/价数检查）→ flip（价数向 6 靠拢）→ 切向 Laplacian
松弛 → 投影回**原始网格**最近点。边界顶点只沿原始边界折线移动、拐角钉住；闭合
实体的棱/角按二面角识别为特征，合并时保持特征位置，避免"削角"导致体积偏小。

```ts
import { remeshMesh } from '@building-in-one/bio-mesh'
const result = remeshMesh(mesh, { targetEdgeLength: 0.25 })
// result.mesh / targetEdgeLength / inputTriangles / outputTriangles / iterations / warnings
```

- 输入非法（结构坏、空网格、非流形边、参数越界、超 `maxTriangles`）抛
  `{code,message,field?}`，不静默；
- 体积相对误差 > 1%（目标相对闭合体曲率过粗）会写进 `warnings`，不是错误；
- 输出 `faceOfTriangle` 全 0：重网格后三角与原始 B-Rep 面的对应无法保留。

## M3：布尔 / 切割 / 修剪 / 合并 / 边线（P250）

- **布尔**（`MeshKernel.boolean`）由 manifold-3d 实现，输入保留；结果带
  `MeshBooleanStats`（输入面数、结果面数、水密检查）。
- **平面切割** `splitMeshByPlane`：把三角形按有符号距离裁成两侧，输出两个新网格；
  不要求闭合流形，默认不封口（与 Rhino MeshSplit 一致），`cap:true` 只封切口
  的边界环，不动输入原有的洞。
- **平面修剪** `trimMeshByPlane`：保留法线正/负侧；统计里 `removedTriangles`
  只数「完全落在被丢弃一侧」的输入三角形。
- **边界修剪** `buildBoundaryCutter`：闭合折线 → Newell 平面 → 耳切三角化 →
  拉伸成闭合棱柱；非平面折线投影到最佳拟合平面并回报 `planarityError`。
- **合并** `joinMeshes`：拼顶点/三角 + `weldVertices`；返回焊接数与水密检查。
  不做 union：共享面的两块网格会如实报告非流形边。
- **边线** `extractEdgeLines`：边界边串成环、特征边按二面角阈值串成开放折线；
  输出世界坐标，供 UI 直接建 polyline。

水密口径：`checkWatertight(mesh)` = 每条边恰好 2 面、朝向一致、没有边界/非流形边。

## 未实现（后续）

- 四边/混合网格、UV、材质分组（当前只有三角网格）；
- 孔洞自动填补（`repairMesh` 只统计边界边，不缝合）；
- SubD / QuadRemesh（四边主导重网格）、体素重网格；
- glTF、3MF。

许可：MIT。
