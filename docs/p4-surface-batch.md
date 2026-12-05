# P4：曲面 / 网格合批 + 屏幕空间 LOD

> 范围：`packages/bio-plugin-cad3d/client/geo-surface-batch.js`（新增）、
> `geo-viewport.js`（接线）、`client/test/`（新增验收）。
> 不改 P1 增量文档协议、不改 P5 图层树虚拟化、不改服务端。

## 1. 问题与目标

P295/P301 把曲线/点合批后，1.73 GiB 文档（6,700 对象，其中 900 个
`extrude-surface` 曲面、5,777 条曲线、23 个点）的帧成本主要落在曲面上：

- 每个曲面/网格 = 一个 `BufferGeometry` + 一个材质 + 一个 `Mesh`，**再加**
  一条边界 `LineSegments`；
- 880 个可见曲面 → 1,760 个 three 对象；实测单帧 **2,659 draw call**，
  SwiftShader 下 idle FPS 5.1、拖拽 3.7、连续编辑 4.2，编辑窗口内 17 个
  >50 ms 长任务。

目标是按材质语义把静态曲面/网格合并成少量 `BufferGeometry`，把 draw call
压到 <50，同时保留对象级拾取、选中高亮、P2/P3 增量与 sceneDigest 语义。

## 2. 合批策略与分组键

实现：`geo-surface-batch.js::SurfaceBatchBuilder`。

**分组键只取材质语义 + LOD 档**（选中不分组——选中只改顶点色）：

| 键 | 材质 | 用途 |
|---|---|---|
| `surface\|full` / `surface\|proxy` | `MeshBasicMaterial`：`vertexColors`(RGBA)、`transparent`、`depthWrite:false`、`DoubleSide` | 生成曲面 / 多重曲面 / 平面面 |
| `mesh\|plain\|full/proxy` | `MeshStandardMaterial`：`vertexColors`(RGB)、不透明、`depthWrite:true` | 三角网格 |
| `mesh\|locked\|full/proxy` | 同上 + `transparent`、`opacity:0.4`、`depthWrite:false` | 锁定网格（要整体半透明） |

- 颜色/透明度/选中/锁定都写进**逐顶点色**：曲面用 RGBA（alpha = 透明度，
  保持“半透明叠在其它几何上”的混合语义）；网格用 RGB + 组材质透明度。
  因此选中高亮只改对应记录的顶点色，**不重建几何、不换材质**。
- 分块：按记录包围盒中心递归二分，目标块数 1/2/4/8（≤160 对象 1 块），
  每块一个 `Mesh` + 一个边界线 `LineSegments`（边界线用 RGBA 顶点色 +
  `transparent`，与逐对象路径 `LineBasicMaterial(opacity)` 同种 alpha 混合，
  不再预混到画布底色）。880 曲面实测 5 块 Mesh + 1 块边界线 = **6 draw
  call**（未被视锥剔除的块）。
- 材质按分组复用（`faceMaterials`/`edgeMaterials` Map），并登记到视口既有的
  面/线材质通道：剖切、显示模式（着色/线框/半透明）、斑马线、网格显示选项
  都不需要为合批写第二套逻辑。半透明模式把顶点 alpha 反向缩放
  （`1 / 0.3`），避免 `material.opacity × vertexAlpha = 0.25 × 0.3` 把面压到
  几乎不可见。

## 3. id → 段映射与拾取

每条记录保存：

```js
{ id, kind, variant, groupKey, chunk,
  vertexStart/vertexCount, indexStart/indexCount,
  edgeStart/edgeVertexCount,
  base, locked, selected, baseColors,
  sourcePositions/sourceIndices/sourceNormals/sourceEdges,  // 源数组（文档/内核）
  renderPositions/renderNormals/renderEdges,                // 当前 LOD 的渲染基准
  pickProxy, removed }
```

- **渲染**：`chunk.positions/indices/colors` 是合并后的数组，顶点区间由记录
  的 `vertexStart` 决定；三角形索引在合并时**重基**（`+ vertexStart`）。
- **拾取**：每个对象一个不可见拾取代理 `Mesh`（不进场景、不产生 draw call），
  几何**直接引用对象自己的 `positions/indices`**（不复制），包围球取对象
  包围盒。`Raycaster` 的宽相只精测射线附近的几个对象；命中后由
  `userData.geoId/geoKind` 反查对象，`faceIndex` 就是对象局部三角形号。
  拾取代理**始终是完整网格**，与 LOD 无关——远处用 bbox 渲染时点击语义不变。
- **子对象**：合批的网格/多重曲面仍按 id 填 `meshGeometryById` /
  `polySurfaceGeometryById`（顶点/边/面选择、面高亮、法向覆盖层共用同一份
  文档拓扑），子对象命令不需要知道对象是合批画的。
- **Gumball**：`writePreview(id, matrix)` / `restorePreview(id)` 把该记录的
  渲染基准顶点（含法向与边界线）写进分块；松手后还原。

## 4. 屏幕空间 LOD

- 决策：对象包围球直径 / `worldPerPixel()`；`>36 px` 用完整网格，`≤18 px`
  降为 bbox 占位（滞回，避免来回抖）；三角形 ≤64 的对象始终完整网格
  （降档只省几何不省 draw call）。
- bbox 占位：24 顶点 / 12 三角形、逐面法向；**不画边界线**。
- 切换：`setLod` 只把旧/新分组标脏，`flush()` 只重建受影响分组（不整场景
  rebuild）；相机变化去抖 180 ms 后再算，连续拖拽只算一次。
- 拾取不受影响（见 §3）。验收/截图脚本可用 `setSurfaceLodLock('full'|'proxy'|null)`
  锁定档位，`refreshSurfaceLod()` 立即按当前相机重算。

真实 1.73 GiB 文档里曲面三角形数差异很大：109 个小曲面（≤64 三角形）保持
完整网格，771 个大曲面在取景视角降为 bbox——这正是 LOD 想要的效果。

## 5. 与 P1/P2/P3 增量更新兼容

1. **同一文档引用**（只有选择变化）：`refreshSnapshotState` 调
   `surfaceBatch.updateSelection(selectedSet, changedIds)`，只重写受影响记录的
   顶点色/边界色，不重建几何。
2. **`lastDelta` 增量**（`applyDeltaToScene`）：
   - 变化对象是合批曲面/网格 → `surfaceBatch.updateEntry(entry)` 原地重写
     顶点/索引/颜色，只上传受影响分块；返回 `resized/moved`（顶点数、索引数、
     分组变化）时只重建那个分组，返回 `missing` 才回退；
   - 同一套 entry 工厂（`surfaceEntryFromDefinition`）保证增量与全量重建的
     条目逐字段一致；
   - 删除/隐藏合批曲面 → `removeEntries`：记录标 `removed`、三角形压成退化
     三角形、边界线压零长、拾取代理从射线目标里摘掉，不整层重建；
   - 新增对象仍显式回退全量重建（P2 既有语义）。
3. **`surfaceSession` 网格到达/更新**：不再每次 emit 都整场景 rebuild。新的
   `refreshSurfaceBatchFromSession` 按 `record.mesh` 引用比对：
   - 引用没变 → 什么都不做；
   - 变了 → 原地更新该对象（同拓扑）或只重建它的分组；
   - 定义变化被内核清空（`mesh=null`）→ 撤掉该合批记录，不继续画上一版几何；
   - 旧网格错误/缺失 → 记录不进合批，由 `fallbacks` 显式报告。
4. **`sceneDigest`**：新增 `surfaces` 桶，按**源几何**（文档/内核数组）而不是
   渲染分块计算，因此 LOD 切档不改变摘要；合批路径从记录读，逐对象路径用
   同一套 entry 工厂算，两条路径可逐字段对比。

## 6. 无法合批的对象（显式回退，不静默画错）

`surfaceBatchInfo().fallbacks` 逐条报告：

- `block-primitive`：块实例内的网格/平面面图元——块按实例 id 整体拾取，仍走
  逐对象路径（每个图元一个 three 对象）；
- `mesh-pending`：生成曲面还没拿到内核网格（旧路径也不画，不伪造）；
- `invalid-mesh` / `invalid-planar`：坏网格/坏三角形定义；
- `unsupported-surface`：其它不认识的曲面定义。

## 7. 验收

### 7.1 单测（`node --test packages/bio-plugin-cad3d/client/test/*.test.js`）

新增 2 个测试文件（1162 用例全绿，原 1160 不回归）：

- `geo-surface-batch.fixture.mjs`（子进程真 three）：
  分组键/分块、id→记录映射、选中只改顶点色（几何/位置不变）、同拓扑原地
  增量、拓扑变化只重建分组、LOD bbox 占位 + 完整网格拾取、删除脏更新、
  边界线合批 + Gumball 预览、RGBA 边色；
- `viewport-surface-batch.fixture.mjs`（子进程真 `geo-viewport`）：
  180 个曲面/网格 → 合批生效（≤8 draw 对象）、回退报告、**`sceneDigest().surfaces`
  与未合批路径逐字段相等**、选择快路径与全量重建摘要一致、delta 同拓扑/
  拓扑变化/删除/隐藏、`surfaceSession` 网格增量（含 mesh 清空）、LOD 切换
  后拾取语义与摘要不变。

### 7.2 工程门禁

- `npx tsc -b`：0；
- `pnpm typecheck`：0（design-token 新增违规 0）；
- 不 commit/push；注释中文。

### 7.3 真机（独立端口 5295，真 3dm 文档，SwiftShader，1024×768）

`docs/ui-mockups/real/p4-surface-benchmark.mjs`：自起演示服务（`BIO_PROFILE=modeling`），
用 `/api/geo/import-3dm-path` 导入真实文档，页面用产品同一份
`createGeoViewportOverlay` + `createGeoSurfaceSession`（真内核 tessellate）+
真 WebGL；同一份文档分别跑「逐对象基线（`surfaceBatch:false`）」与「合批 +
LOD」，测 draw call（`renderer.info` + WebGL draw 钩子交叉校验）、FPS
（idle/drag/连续编辑）、>50 ms 长任务、拾取/选择延迟、像素差异。

| 场景 | 模式 | 曲面 | draw calls | FPS idle | FPS drag | FPS edit | 编辑同步 p95 | >50ms 长任务 | 选择 p95 |
|---|---|---|---|---|---|---|---|---|---|
| 1.73 GiB（6,700 对象 / 900 曲面） | 逐对象基线 | 880 可见 | 2,659 | 4.0 | 3.1 | 2.9 | 25.3 ms | 13 | 129 ms |
| 1.73 GiB | 合批 + LOD | 880 → 6 draw 对象 | **30** | **18.8** | **14.2** | **17.1** | **7.9 ms** | **1** | **1.8 ms** |
| 206 MiB（1,934 对象 / 332 曲面） | 逐对象基线 | 332 可见 | 1,001 | 5.7 | 5.8 | 5.9 | 4.1 ms | 5 | 51.9 ms |
| 206 MiB | 合批 + LOD | 332 → 4 draw 对象 | **12** | **10.9** | **7.8** | **9.7** | **3.8 ms** | **1** | **1.3 ms** |

> 完整日志见 `docs/ui-mockups/real/p4-surface-verify-log.txt`；`draw calls` 同时由
> `renderer.info.render.calls` 与 WebGL `drawElements/drawArrays` 钩子给出，两者
> 逐帧一致。SwiftShader 上 FPS 受机器负载影响有 ±20% 波动（同页多轮实测），
> draw call / 编辑同步时间更稳。

像素对比（锁定 LOD full，只比合批本身；Playwright/SwiftShader 同相机）：

| 场景 | 视图 | 不同像素 | 比例 | 平均通道差 |
|---|---|---|---|---|
| 1.73 GiB | 全图取景 | 1,316 / 786,432 | 0.167% | 0.385 / 255 |
| 1.73 GiB | 近景细节 | 375 / 786,432 | 0.048% | 0.027 / 255 |
| 206 MiB | 全图取景 | 8 / 786,432 | 0.001% | 0.001 / 255 |
| 206 MiB | 近景细节 | 36 / 786,432 | 0.005% | 0.002 / 255 |

剩余差异集中在边界线与半透明面交叠的少数像素（合批后按分块排序，逐对象是
按对象排序），没有成片缺失/错色。截图见
`docs/ui-mockups/real/p4-surfaces-<label>-{legacy,batched,batched-lod}.png`。

### 7.4 合批初始 rebuild 成本

合批首建与逐对象同量级（1.73 GiB：1,038 ms → 927 ms；206 MiB：881 ms →
843 ms）：合并数组要多复制一遍顶点/索引，但省掉了约 1,700 个 three 对象与
材质的创建，两者大致抵消。随后的选择/编辑/网格到达都走增量，不再整场景
rebuild。唯一明显的一次性成本是内核 tessellate 本身（§8 第 10 条）。

## 8. 剩余限制

1. **LOD 的远处近似是 bbox**：远处小对象形状变成盒子（拾取仍是完整网格）；
   若需要“低模”而非 bbox，需要内核提供多分辨率网格。
2. **拾取代理是每对象一个**：一次点击的宽相是 O(对象数)（实测 p50 2.3 ms /
   880 对象，可接受）；进一步可给分块加 BVH。
3. **合批首建有一次性拷贝成本**（见 §7.4）；大文档首次打开比逐对象慢约
   0.5–0.7 s。
4. **顶层三角形仍全量参与精测**：拾取只在包围球命中的对象上遍历三角形，
   没有做对象内空间索引。
5. **上传按记录区间做 `updateRanges`（P4 已优化）**：选择/编辑只 `bufferSubData`
   记录所在的顶点/索引区间，不再整块重传（206 MiB 文档选择 p95 144 ms →
   1.3 ms）。仍未做「跨帧合批多个小 range」的全局打包，分块首次上传仍是全量。
6. **半透明交叠的绘制顺序与逐对象不完全一致**：合批按分块中心排序，逐对象
   按对象中心排序；像素对比 0.05–0.17% 的差异主要来自这里。
7. **块/注释仍逐对象**：块图元按实例 id 展开，无法跨实例合并；注释文字是
   Sprite，不在 P4 范围。
8. **合批阈值 64**：小文档继续走逐对象路径，保证既有材质计数/验收口径不变；
   64 个以下曲面的文档没有收益（也没有必要）。
9. **LOD 不减少 draw call**：它只减少远处对象的顶点/三角形；draw call 的
   收益来自合批（880 → 6）。真实文档里 109 个 ≤64 三角形的小曲面按设计
   保持完整网格，所以 LOD 不会把它们降档。
10. **内核 tessellate 是串行 HTTP**：900 个 extrusion 曲面真机 tessellate
    约 247 s（这是内核/worker 侧成本，与合批无关；合批让“网格到达”走增量，
    不再每到一个面就整场景 rebuild）。
