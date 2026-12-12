# `@building-in-one/bio-plugin-arch-mass`

建筑方案标高、轴网与体块语义插件（[ADR-0066](../../docs/adr/0066-arch-scheme-massing-and-levels.md)）。

| 里程碑 | 交付 | 状态 |
|---|---|---|
| **M0** | 零 DOM / 零 three / 零 fetch 的语义模型与切片内核：`LevelTable` / `BuildingSpec` 校验与持久化契约、三角网格水平剖切逐层面积 | 已完成 |
| **M1** | 「体块」Ribbon 页签（`order: 91`）、文档级语义存储、标高/轴网管理面板、体块标注、标高线/轴网/派生楼板线叠加（300 ms 节流） | 已完成 |
| **M2** | 立面分段/朝向窗墙比、体形系数、`arch_mass.*` 六条 AI 工具、`arch-mass.context.v1.getFloorAreas()` 与指标插件（ADR-0067）联动（逐层面积优先、估算回退） | 已完成 |

M1 起只通过官方 addon `@building-in-one/bio-bundle-addon-arch-mass` 叠加到
`arch-scheme`；`modeling` / `cad-only` / `struct` / `bim` 都不装。服务端入口仍是
最小 cordis 组件（无 IO / 无服务），全部 UI 与文档读写都在 `client/`。

## 提供什么

| 模块 | 内容 |
|---|---|
| `client/semantics/level-table.js` | 项目级标高表：`normalizeLevelTable` / `serializeLevelTable` / `parseLevelTable` / `levelAtElevation` / `totalHeight`；M0 键名常量 `bio.arch-mass.levels.v1` |
| `client/semantics/building-spec.js` | 单体语义：`normalizeBuildingSpec` / `serializeBuildingSpec` / `parseBuildingSpec`；M2 增补 `wwrByOrientation` / `facades`（朝向 + 高度区间，同朝向不重叠） |
| `client/semantics/slice.js` | 水平剖切内核：`sliceMeshAtZ` / `sliceMeshLevels`（每层结果带 `loops` 供 M1 画楼板线）/ `meshSliceRange` / `readMeshData` |
| `client/semantics/facades.js` | **M2**：`computeFacadeAreas`——法向与朝向夹角 < 45° 的三角形面积之和，按立面高度区间裁剪；无匹配 → 面积 0 + warning |
| `client/semantics/shape.js` | **M2**：`meshSurfaceArea` / `meshVolume`（散度定理 + 半边闭合检查）/ `shapeCoefficient`（外表面积 / 体积，1/m） |
| `client/semantics/document-store.js` | **M1**：文档级记录 `bio.arch-mass.doc.v1` 的校验/序列化/解析、`parseGridValueList`、`createDocumentStore`（读-改-写、坏数据不覆盖、只读服务数据源） |
| `client/semantics/index.js` | 上述公开 API 的唯一入口 |
| `client/mass-panel.js` | **M1**：「体块」面板（标高 / 体块标注 / 轴网 + 摘要） |
| `client/mass-overlay.js` | **M1**：SceneProvider——标高线 / 正交轴网 / M0 切片楼板线，300 ms 节流重建 |
| `client/tools.js` | **M2**：`arch_mass.*` 六条 AI 工具（context / levels / building / floor areas / shape coefficient / wwr） |
| `client/mass-floor-cache.js` | **M2**：逐层面积同步缓存——叠加层算完切片后写入，`arch-mass.context.v1.getFloorAreas()` 直接读；无缓存返回 `null` |
| `client/index.js` | **M1/M2**：Ribbon 页签（`order 91`）、四条命令、面板/provider/工具注册、`arch-mass.context.v1` 只读服务（`get` / `subscribe` / `getFloorAreas`） |

输入长度一律 **mm**、面积 **mm²**；切片结果另给 `areaM2 = area / 1e6`。
M2 的体形系数口径：**外表面积 / 体积（1/m）**，只对闭合、外向绕序网格有效
（未闭合 / 体积 ≤ 0 → `{ok:false, reason}`，不返回负数）。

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

## M1：文档存储与装配

### 文档级 `userStrings`

```text
ArchDocument.userStrings['bio.arch-mass.doc.v1'] =
  '{"version":1,"levels":{...},"buildings":{"<bodyId>":{...}},"grids":{...}}'
```

- `levels` 内嵌 M0 `LevelTable`（`{version, levels[]}`，mm）；
- `buildings` 键是 `sceneMesh()` 的 `bodyId`，值按 M0 `BuildingSpec` 校验；
- `grids` 是 `{x:{values},y:{values},labels}`，轴线坐标 mm、排序去重；
- 所有写路径（`setLevels` / `setBuilding` / `removeBuilding` / `setGrids`）都是
  **读-改-写**：GET 文档 → 只改本插件的键 → POST `/api/geo/document`，
  **一次写 = 一条 undo**，其它 `userStrings` 原样保留；
- 坏 JSON / 坏结构 → `{ok:false, reason}`，写路径**拒绝覆盖**并说明原因。

### 只读服务

`api.services.provide('arch-mass.context.v1', { get(), subscribe() })`。只在
**本插件读成功 / 写成功后**推送；`subscribe` 与 `PluginServices` 同口径，订阅时
立即回调一次当前值，**启动读成功也通知一次**。

### Ribbon / 面板 / 叠加层

| 贡献 | 内容 |
|---|---|
| 页签 | `mass`「体块」，`order: 91` |
| 命令 | `mass.levels` / `mass.buildings` / `mass.grids` / `mass.sync` |
| 面板 | `bio-plugin-arch-mass.panel`（右栏 analysis；`data-role` 见下） |
| 叠加层 | 标高线（每层底/顶，共 `层数 × 2` 段）、正交轴网（`X+Y` 条，截断到场景 AABB）、楼板线（M0 切片环） |

面板 `data-role`：`mass-levels-list`、`mass-level-add`、`mass-level-elevation`、
`mass-level-height`、`mass-level-remove`、`mass-building-select`、
`mass-building-usetype`、`mass-building-counted`、`mass-building-wwr`、
`mass-building-enable-levels`、`mass-grids-x`、`mass-grids-y`、`mass-grids-apply`、
`mass-summary`。

叠加层性能闸值：已标注 body **> 100 个**或顶点 **> 500 000** 时只画标高/轴网，
跳过逐层切片，并在面板摘要（`state.overlayNote`）里说明。空网格 / 文档无语义
时清空叠加层，不保留旧线。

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
pnpm run check:ai-tools  # 301 工具 / 20 主题（M2 新增 arch_mass 六条工具与 arch-mass 主题）
```

## 已知限制（M1）

- **窗墙比只持久化**：M1 未做立面分段/朝向窗墙比 UI，也未联动日照/采光/能耗；
- **未做体形系数**（表面积/体积比）面板与 `arch_mass.*` AI 工具，也未与指标插件
  （ADR-0067）联调——这些是 M2；
- **未做半透明表皮**：M1 只有标高线/轴网/楼板线，`cad3d` 网格本身不透明；
- **标高/轴号气泡标签未画**：M1 先画线 + 面板列表；sprite/canvas texture 后置；
- 切片只处理三角网格，不直接对 `cad3d` B-Rep 求交；网格来自 `sceneMesh()`；
- 不做自交轮廓修复、不做布尔并集；同层多个 body 的面积相加由 M2 消费方决定；
- 纯 double 运算 + 1e-6 mm 容差，不做精确谓词；极端薄片可能被容差合并。
