# P259 Polysurface P1：持久化多重曲面对象

> 状态：**完成（2026-11-30）**
> 关联：[p244-surface-trim.md](p244-surface-trim.md)（Join/Sew 的区别）、
> [p257-surface-advanced.md](p257-surface-advanced.md)（S4 曲面编辑）、
> [p182-3dm.md](p182-3dm.md)（3dm 交换）、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p259-acceptance.mjs`（**84/84**）；真机集成
> `examples/bio-demo-web/src/solid-polysurface.integration.test.ts`（3/3）。
> 回归：p238 **91/91**、p244 **56/56**、p257 **77/77**。

## 1. 问题：Join/Sew 结果原来只是“临时 brep-N”

P244 把 Join 写成了 `joined-surface`（保留来源历史）而 Sew 只产生内核 `brep-N`：

- `joined-surface` 的几何是**实时重放**的来源链：删来源、改来源曲线、内核重启都会
  影响它；显示/面积要重新执行 chain；来源删除后对象就不可用。
- Sew 的 `brep-N` 只活在 worker 会话里：刷新/重启即失，保存/打开完全没有它；
  3dm/其它交换也无从拿到结果。

P259 增加 `polysurface` 文档对象，把**执行结果本身**持久化：精确多面 B-rep 字节、
face/edge 拓扑摘要与显示网格都写进 `arch-geo.json`，保存/重开不再依赖来源曲面或
内核会话。

## 2. 文档契约（v4 纯增量，不升 version）

`packages/bio-geo/src/types.ts`：

```ts
interface GeoPolySurfaceDef {
  kind: 'polysurface'
  id: string                 // sf-N，共用 counters.surface
  layerId: string
  sources: string[]          // 捕获时的来源曲面（可为空；只用于历史/删除保护）
  brepBase64: string         // OCCT BRepTools.Write 字节（精确多面 B-rep 快照）
  topology: {
    solid: boolean
    faces: { area: number }[]
    edges: { points: Vec3[]; faceIndices: number[] }[]
  }
  mesh: {                     // 三角化显示网格（与 GeoMeshDef 同口径）
    positionsBase64: string
    indicesBase64: string
    normalsBase64?: string
    triangleCount: number
    vertexCount: number
  }
  area: number                // 精确表面积（m²，GProp）
  bounds: { min: Vec3; max: Vec3 }
  valid: boolean              // BRepCheck_Analyzer
  style?: GeoStyle
}
```

选择“存三份”的理由：

| 数据 | 回答的问题 | 不存会怎样 |
|---|---|---|
| `brepBase64` | 精确几何是什么、能否再编辑/还原 | 只剩网格近似；内核重启后无法恢复 |
| `topology` | 几张面/几条边、边相邻哪张面、是否封闭 | 边界线/统计/选择要回内核，保存后不可用 |
| `mesh` | 没有内核时怎么画 | 打开文档空白，或必须每帧重建 |

约束（`bio-geo/src/validation.ts`，错误码 `geo-polysurface-invalid` /
`geo-polysurface-too-large`）：

- `sources` 可为空；不得自引用、重复；每个来源必须是曲面；
- `brepBase64` 必须是**非空、可解码、≤ 8 MB** 的标准 base64；BRep 的几何有效性
  以 `valid` + 内核 restore 为准（文档层不解析 OCCT 文本格式）；
- `topology.faces` 至少 1 项，面积有限且 ≥ 0；`edges[].points` 至少 2 点，
  `faceIndices` 落在 `[0, faces.length)`；边折线总点数 ≤ 200,000；
- `mesh` 复用网格契约（16 MB、计数/索引/法向长度一致）；
- `bounds` 有限且 min ≤ max；`area` 有限且 ≥ 0。

引用/包围盒/统计：`refsOf` 把 `sources` 算作引用（删除保护仍生效），但
`documentBounds` 直接用保存的 `bounds`，不再按来源曲线近似——BRep 才是这份对象的
几何真值，来源可能在捕获后被删除或修改。

## 3. 内核：capture / restore

`packages/bio-solid/src/types.ts` 的 `GeoBrepKernel` 新增：

```ts
captureGeoBrep(brepId): Promise<GeoBrepSnapshot>
captureGeoSurface(surfaceId): Promise<GeoBrepSnapshot>
restoreGeoBrep(bytes): Promise<GeoBrepResult>
```

`GeoBrepSnapshot` = OCCT BREP 字节 + `topology` + `MeshData` + `area/bounds/valid/
faceCount/edgeCount/vertexCount`。worker 实现：

- 用 `BRepTools.Write_2` 把形状写成 BREP（MEMFS 短文件名，与既有 export 同一条路径）；
- 逐面 `GProp.SurfaceProperties` 得 faceAreas；`BRepMesh_IncrementalMesh` 得显示网格与
  边折线；`TopExp_Explorer` 数面/边/顶点；
- `restoreGeoBrep` 用 `BRepTools.Read_2` 读回并注册成新的 `brep-N`（kind=`polysurface`），
  损坏字节报 422 `solid-import-failed`，不返回空形状。

HTTP（`examples/bio-demo-web/src/geo-brep-api.ts`）：

| 方法 + 路径 | 请求 | 响应 |
|---|---|---|
| `POST /api/solid/brep/snapshot` | `{brepId}` 或 `{surfaceId}` 恰好一个 | `{brepBase64, topology, mesh:{positionsBase64,…}, area, bounds, valid, faceCount, edgeCount, vertexCount}` |
| `POST /api/solid/brep/restore` | `{bytesBase64}` | `{result}`（新 `brep-N`，可 tessellate/dispose） |

客户端侧 `geo-brep-session.snapshot()` 只做一次 POST，不登记结果；命令层把响应
原样交给 `buildPolySurfacePayload()` → `POST /api/geo/objects`。

## 4. 客户端：显示/选择/命令

- **显示**：`geo-model.buildDrawData` 把 polysurface 的 `mesh` 解码后放进
  `data.surfaces`（kind=`polysurface`），`geo-viewport` 复用 `addSurfaceMesh` 画网格与
  拓扑边折线。**不经过 `geo-surface-session`**（该会话只吃内核可重建的曲面），因此
  内核未就绪也能画；`collectBounds`/`objectCenter`/`objectOutline` 用保存的
  `bounds`，框选/取景不依赖内核。
- **属性面板**：显示面积、面/边数、网格顶点/三角、封闭实体、BRep 有效与包围盒；
  `describeObject` 新增 `polySurface` 摘要。
- **命令**：曲面页「编辑」组新增 `cad3d.surface.polysurface`（多重曲面…）：
  - 选择 ≥1 个曲面（基础曲面/trimmed/joined/offset/shell 都可以）；
  - 单张：ensure 后按 `surfaceId` 或历史面 `brepId` capture；
  - 多张：按 Join 同一条重建链 `surface… + sew` 先得临时 `brep-N`，capture 后立即
    dispose（不把临时结果留在 B-rep 列表里）；
  - 写 `polysurface` 文档对象、选中新对象、一条 undo（label「创建多重曲面」）。
  - 选择计划 `SURFACE_POLYSURFACE_SELECTION` 支持 P254 的 `awaitSelection` 流程。

因此 Join/Sew 的结果有两条落库路径：

1. 选中来源曲面 →「多重曲面…」：内部执行与 Join/Sew 相同的 sew，然后捕获；
2. 先 Join 成 `joined-surface` → 选中它 →「多重曲面…」：按 join 链重放后捕获。

Sew 本身仍是**临时结果**（p244 回归口径不变）；它的来源组合可以通过路径 1 持久化，
不再只能靠 `brep-N`。

## 5. 3dm 导出（能落地部分）

`bio-3dm` 的 `export3dm` 新增 `polysurface` 分支：把文档里的显示网格写成 3dm
`Mesh`，并写一条告警：

> 多重曲面 sf-N 以三角网格导出为 3dm Mesh（M 三角）；Rhino Brep/NURBS 的多面体
> 序列化未落地，精确 B-Rep 仍保存在 .bio 文档的 brepBase64

**限制如实报告**：

- rhino3dm 8.35 没有“从任意 OCCT BREP 字节构造 Rhino Brep”的 API；
  `Brep.createFromMesh` 会把每个三角变成一张双线性面片，**不是**真实的 NURBS 多面体，
  因此不采用（避免“看起来是 Brep”的假承诺）；
- 导出的是三角网格，曲面边界在低 LOD 下是折线；需要精确 B-Rep 时请保留 `.bio`
  文档并走 `restoreGeoBrep`（或后续 native/STEP 通道）；
- 导入 3dm 仍把 Mesh 读成 `mesh` 对象，不会自动重建 `polysurface`（没有 BREP 来源，
  不猜拓扑）。

## 6. 实测数字（真机）

集成测试 `solid-polysurface.integration.test.ts`（真实 worker + wasm）：

| 场景 | 实测 |
|---|---|
| 两张 4×4 共边平面 sew → capture | BRep 字节 **2016 B**、2 面、面积 **32**、8 条边、4 三角/8 顶点、valid |
| 每张面面积 | **16 / 16** |
| `restoreGeoBrep` 往返 | 面积 **32**、2 面、valid；再 capture 面积仍 32 |
| 单张 4×4 平面 captureGeoSurface | 1 面、面积 **16**、BRep 字节非空 |
| 损坏 BREP 字节 | 422 `solid-import-failed`（不产生空结果） |

验收 `p259-acceptance.mjs` 另外锁住：写对象一条 undo、保存/打开逐字节保留
`brepBase64`/拓扑/网格/id、3dm 告警、坏 base64 422 且 issues 带
`geo-polysurface-invalid`、patch 几何字段 400、客户端 0 pageerror。

## 7. 已知限制（P1 范围）

- **BRep 序列化是 OCCT 私有格式**：`brepBase64` 只能由 OCCT 读回，不是 STEP/IGES/
  3dm 交换格式；其它 CAD 读不了。跨 CAD 交换请导出 STEP（BRep 可被其它系统读取）。
- **文档体积**：BRep + 拓扑 + 网格三份数据都会进 `arch-geo.json`；上限 8 MB BRep /
  16 MB 网格 / 20 万边点。P1 不做“只存 BRep、打开时网格化”的两阶段加载。
- **不可局部编辑**：`patch` 只允许样式；改几何必须重新 capture（删掉重建，或后续
  增加 recapture 命令）。这与“BRep 快照”的语义一致，不假装能改控制点。
- **来源不参与重算**：`sources` 只用于历史/删除保护；改来源曲面**不会**改
  polysurface（与 joined-surface 的实时重放相反）。要跟随来源请用 joined-surface/
  trimmed-surface。
- **3dm 只落地网格**：见 §5；Rhino Brep/NURBS 导出未实现。
- **块内 polysurface 不能炸开**：文档层无法对 BRep 字节做相似变换（需要内核），
  `expandBlockInstance` 明确报不可用，不复制未变换的 BRep。
- **AI 工具/剪贴板未接**：P1 只做“显示/选择/落库/3dm”，复制/镜像/脚本工具对
  polysurface 仍按不支持处理；后续可复用 `cloneGeoObject` 增加。

## 8. 验证命令

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node --test examples/bio-demo-web/src/solid-polysurface.integration.test.ts
node --test packages/bio-geo/src/*.test.ts
node --test packages/bio-geo-model/src/*.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js
node --test packages/bio-3dm/src/io.test.ts
node --test examples/bio-demo-web/src/geo-api.test.ts examples/bio-demo-web/src/geo-brep-api.test.ts
node docs/ui-mockups/real/p259-acceptance.mjs
```

## 9. 提交

- `feat(geo)：polysurface 持久多面 B-rep 文档契约与校验（P259）`
- `feat(cad3d)：多重曲面 capture/restore、显示选择与落库命令（P259）`
- `test(p259)：真机验收、BRep 往返/3dm 限制与回归（P259）`
