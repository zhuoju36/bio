# `@building-in-one/bio-plugin-arch-mass`

建筑方案标高、轴网与体块语义插件（[ADR-0066](../../docs/adr/0066-arch-scheme-massing-and-levels.md)）。

| 里程碑 | 交付 | 状态 |
|---|---|---|
| **M0** | 零 DOM / 零 three / 零 fetch 的语义模型与切片内核：`LevelTable` / `BuildingSpec` 校验与持久化契约、三角网格水平剖切逐层面积 | 已完成 |
| **M1** | 「体块」Ribbon 页签（`order: 91`）、标高/轴网管理面板、体块标注、Overlay 楼板线随体块编辑同步刷新 | 未开始 |
| **M2** | 立面分段/朝向窗墙比、体形系数、`arch_mass.*` AI 工具、与指标插件（ADR-0067）联动 | 未开始 |

M0 **不装配**：不加 Ribbon、不加面板、不加 Overlay、不注册 AI 工具、不写
addon / profile 清单，也不读写文档。M1 起只通过官方 addon 叠加到
`arch-scheme`；`modeling` / `cad-only` / `struct` / `bim` 都不装。

## 提供什么（M0）

| 模块 | 内容 |
|---|---|
| `client/semantics/level-table.js` | 项目级标高表：`normalizeLevelTable` / `serializeLevelTable` / `parseLevelTable` / `levelAtElevation` / `totalHeight`；持久化键 `bio.arch-mass.levels.v1` |
| `client/semantics/building-spec.js` | 单体语义：`normalizeBuildingSpec` / `serializeBuildingSpec` / `parseBuildingSpec`；持久化键 `bio.arch-mass.building.v1` |
| `client/semantics/slice.js` | 水平剖切内核：`sliceMeshAtZ` / `sliceMeshLevels` / `meshSliceRange` |
| `client/semantics/index.js` | 上述公开 API 的唯一入口（M1 只 import 它） |

输入长度一律 **mm**、面积 **mm²**；切片结果另给 `areaM2 = area / 1e6`。

## 数据契约

### 标高表（文档级 `userStrings`）

```json
{
  "version": 1,
  "levels": [
    { "id": "L1", "name": "1F", "elevation": 0,    "height": 3000 },
    { "id": "L2", "name": "2F", "elevation": 3000, "height": 3000 }
  ]
}
```

- `elevation` 可为负（地下室），`height` 必须 **> 0**；
- 至少 1 层，按 `elevation` 严格递增且**层间不重叠**（允许留空缝）；
- `id` 非空唯一，`name` 非空；未知字段丢弃；
- `normalizeLevelTable` **不抛异常**，非法输入返回 `{ ok:false, errors }`；
- `levelAtElevation` 采用**下界含、上界不含**：层覆盖
  `[elevation, elevation + height)`；落空缝返回 `null`（不猜最近层）；
- `totalHeight` = 最高层顶 − 最低层底。

### 单体语义（对象级 `userStrings`）

```json
{
  "version": 1,
  "name": "1# 住宅",
  "useType": "住宅",
  "counted": true,
  "grossFactor": 1.0,
  "wwr": 0.4,
  "enableLevels": true,
  "sliceStep": 3000
}
```

- `useType` 固定词表：`住宅 / 办公 / 商业 / 酒店 / 配套 / 架空 / 地下 / 未分类`，
  缺省 `未分类`（不推断业态）；
- `grossFactor > 0`、`wwr ∈ [0, 1]`、`sliceStep > 0`（mm）、`counted` /
  `enableLevels` 为布尔；未知字段丢弃；
- `normalizeBuildingSpec` **不抛异常**，非法输入返回 `{ ok:false, errors }`。

## 切片内核

`sliceMeshAtZ(mesh, z, { tolerance? })` 的 `mesh` 是
`api.viewport.sceneMesh()`（ADR-0065 M0）里的一条：

```js
{ positions: Float32Array, indices: Uint32Array } // 世界坐标，mm，Z-up
```

### 算法口径

1. **逐三角形与 Z=z 求交**：顶点按有符号距离分类为 `上 / 下 / 共面`
   （容差 `tolerance` 默认 **1e-6 mm**）。
   - 三顶点共面 → 三角面躺在切片平面内，**跳过**（避免重复计数，面积由相邻
     非共面三角面在平面内的边闭合出来）；
   - 一条边两端共面 → 该边即交线（"顶点共面时用边与平面求交"）；
   - 一个顶点共面 → 交点即该顶点（单点无线段）；两端异号 → 线性插值；同号无交点；
   - 退化三角形（面积 ≈ 0）跳过并记 warning。
2. **线段定向**：用三角形绕序算外向法向 `n`，水平方向
   `d = k × n = (-n_y, n_x)`（`k` = +Z）；把线段两端按 `d` 排序。于是
   **外环 CCW、洞 CW**，与"从 +Z 俯视"一致。
3. **链环**：端点按 `tolerance` 量化合并（3×3 邻格搜索）后首尾相接；分叉点
   选"转角最小"的下一段（确定性）。回到起点即闭环；走不通即开链——
   **开链不猜**，整单 `{ ok:false, reason:'切片未形成闭合环', openChainCount }`。
4. **面积**：每环取 shoelace 有符号面积；按嵌套深度（奇偶）判外环/洞，并与
   方向符号交叉校验（网格整体绕序反了也能识别）。面积 = 外环 − 洞。
5. **空结果**：空网格 / 平面与网格无交集 → `{ ok:true, area:0 }`（明确选择
   "合法空结果"，见单测）；非法坐标/索引 → `{ ok:false, reason }`。

**复杂度**：三角形数 `T`、线段数 `S`、闭环数 `L`、环顶点总数 `V` 时，
求交与端点合并 `O(T + S)`，链环 `O(S)`，嵌套判定 `O(L²·V)`（`L` 通常 < 10）。

`sliceMeshLevels(mesh, levelTable, { sampleRatio?, enableLevels? })` 对每层取
`elevation + height × sampleRatio`（默认 0.5 = 层中）切片；`sampleRatio` 夹在
`[0, 1]`（0 = 层底、1 = 层顶）；`enableLevels:false` 或
`building.enableLevels:false` 的建筑跳过（返回 `[]`）。

`meshSliceRange(mesh)` 返回 `{ minZ, maxZ }`；无效/空网格返回 `null`。

## 门禁

```bash
pnpm run build       # tsc -b，含本包
pnpm run typecheck   # 含 packages/bio-plugin-arch-mass/tsconfig.test.json
pnpm run test        # node --test，含 client/test/*.test.js
pnpm run check:ai-tools  # 295 工具 / 19 主题（M0 不加工具）
```

## 已知限制（M0 之后）

- 未做 Ribbon / 面板 / Overlay / 楼层线标注 / 窗墙比 UI / `arch_mass.*` AI 工具，
  也未与指标插件（ADR-0067）联动——这些是 M1 / M2；
- 切片只处理三角网格，不直接对 `cad3d` B-Rep 求交；网格来自 `sceneMesh()`；
- 不做自交轮廓修复、不做布尔并集；同层多个 body 的面积相加由 M2 消费方决定；
- 纯 double 运算 + 1e-6 mm 容差，不做精确谓词；极端薄片可能被容差合并。
