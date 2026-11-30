# P266 Polysurface P3：面级编辑（Split / Untrim / FilletEdge / 偏移壳 / 重建）

> 状态：**能落地部分完成**（2026-11-30）。Split（按面/按边）、面级编辑溯源
> `editHistory`、多重曲面重建、多面 OffsetSrf/Shell（复用 S4）落地；
> FilletEdge 由 **P269** 原生落地（见 [p269-polysurface-fillet.md](p269-polysurface-fillet.md)）；
> BlendEdge / 面级 Untrim 仍登记能力表并**明确禁用**（native 未绑定）。
> 前置：[p259-polysurface.md](p259-polysurface.md)（P1 持久多重曲面）、
> [p261-polysurface-subobject.md](p261-polysurface-subobject.md)（P2 面/边子对象）、
> [p257-surface-advanced.md](p257-surface-advanced.md)（S4 偏移/壳/翻转）、
> [p255-selection-c3.md](p255-selection-c3.md)（C3 子对象命令通道）、
> [native-occt-k3.md](native-occt-k3.md)（K3 能力表）。
> 验收：`docs/ui-mockups/real/p266-acceptance.mjs`（**73/73**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。
> 回归：p261 **64/64**、p259 **84/84**、p257 **77/77**、p235 **82/82**。

## 1. 本批目标与结论

P1 把多重曲面存成「精确 B-Rep + 拓扑 + 显示网格」，P2 补了面/边选择与
ExtractSrf/Explode。P3 回答三个 P1/P2 留下的问题：

1. **面级编辑之后怎么"重建"**：P1 明确写了"不可局部编辑，改几何必须重新 capture
   （或后续增加 recapture 命令）"——本批就是那条 recapture 路径（`rebuild`），
   并把"这张面来自哪里"记成 `editHistory`；
2. **多面对象能不能用 S4 的偏移/壳**：能，靠给重建链加一个 `brep` 底步骤，
   把持久化 B-Rep 直接交给 `offset`/`shell` 链，不另立一套文档对象；
3. **面级 Split / Untrim / FilletEdge 哪些能真做**：Split 能（多面缝合 + 一次
   restore）；Untrim / FilletEdge / BlendEdge 需要 native B-rep 编辑，
   **明确禁用**，不拿曲面圆角或网格近似冒充。

| 能力 | 本批结果 | 依据 |
|---|---|---|
| Split（按面 / 按边） | ✅ 落地 | 内核多面捕获 + 面邻接连通分量 |
| 面级编辑溯源 `editHistory` | ✅ 落地 | 文档契约 + 校验 + 深拷贝 |
| 多重曲面重建 `rebuild` | ✅ 落地 | restore→capture 写回同一对象，一条 undo |
| OffsetSrf / Shell（多面） | ✅ 落地（复用 S4） | 重建链 `brep` 底步骤 |
| ExtractSrf / Explode | ✅ 回归 + 补溯源 | P2 能力不变，结果加 `editHistory` |
| Untrim（面级） | ❌ 明确禁用 | 需要 native B-rep 面反修剪（`brepUntrim`） |
| FilletEdge / BlendEdge | ✅ FilletEdge（P269） / ❌ BlendEdge | P269 起 `brepFillet` 由原生 sidecar 绑定（`filletBrepEdges`）；`brepBlend` 仍禁用。详见 [p269-polysurface-fillet.md](p269-polysurface-fillet.md) |

## 2. 文档契约（v4 纯增量，不升 version）

### 2.1 面级编辑溯源 `editHistory`

```ts
interface GeoPolySurfaceEditStep {
  op: 'split' | 'extract' | 'explode'  // P266 只写这三种面级编辑
  sourceId: string                     // 派生来源（可以是已删除对象）
  faces?: readonly number[]            // 本对象来自来源的哪几张面（0 基、升序）
}

interface GeoPolySurfaceDef {
  // …
  editHistory?: readonly GeoPolySurfaceEditStep[]  // 最多 32 步
}
```

**为什么不用 `sources` 存**：`sources` 是**引用**（`refsOf` 会算进删除保护）。
P2 的 Explode 因此只能丢掉来源历史（同事务删原对象会被 409 拦下）。`editHistory`
是**溯源信息**，`refsOf` 不包含它，所以：

- Split / Explode 可以在同一事务里"建结果 + 删原对象"，同时保留"来自谁、哪几张面"；
- 来源被删掉后历史仍然可读（面板/脚本能回答"它是从哪个对象分割出来的"）；
- 校验器**不**要求 `sourceId` 仍存在（这正是它和 `sources` 的区别）。

校验（`bio-geo/src/validation.ts`，`geo-polysurface-invalid`）：数组、已知 op、
非空 `sourceId`、`faces` 是非负整数且不重复、步数 ≤ 32；畸形输入**只报 issue 不抛**。
`cloneArchDocument` / 块定义复制深拷贝每步的 `faces` 数组。

### 2.2 多重曲面成为重建链的底（`brep` 步骤）

`bio-solid` 的 `GeoBrepChainStep` 新增：

```ts
{ readonly type: 'brep'; readonly bytesBase64: string }  // 只能出现在链首
```

`bio-geo` 的 `resolveSurfaceChain` 对 `polysurface` 返回
`[{ type: 'brep', bytesBase64: object.brepBase64 }]`（此前是"不能重建"的明确拒绝）。
于是 `offset-surface` / `shell-surface` 只要 `source` 指向多重曲面，链就是
`brep → offset|shell`，显示/面积/历史全部复用 S4 既有路径。

参数层限制：`brep` 步骤必须在链首（前面已有结果 → 400）、base64 必须合法、
解码后 ≤ 8 MB（`SOLID_MAX_CHAIN_BREP_BYTES`，与文档层 `GEO_POLYSURFACE_MAX_BREP_BYTES`
同一数字；两包不能互相 import，方向是 solid → geo）。

### 2.3 重建的写入口（专用路由，不扩 `patch`）

```
POST /api/geo/polysurfaces/recapture
{ id, brepBase64, topology, mesh, area, bounds, valid }
```

`PATCH /api/geo/update` 的 `polysurface` 白名单仍然只有 `style` / `faceColors`
——改几何只能走 recapture（**完整快照**，不是增量补丁）。store 的
`recapturePolySurface` 一条 undo（label「重建多重曲面」），保留样式、`sources`
与 `editHistory`，**逐面颜色按新面数裁剪**（越界面号删掉，避免重建后文档非法）。
`create` spec 接受 `editHistory`，所以 Split 的结果可以在同一条事务里落地。

## 3. 内核契约

### 3.1 多面捕获 `captureGeoBrepFaces`

```ts
captureGeoBrepFaces(brepId, faceIds: readonly number[]): Promise<GeoBrepSnapshot>
```

把一组面用 `BRepBuilderAPI_Sewing` **缝回壳**再快照（不是 N 张面的 compound）：
共边重新合并、边相邻面真实。`faceIds` 非空、不重复、非负整数、不得越界
（越界**不静默丢弃**：丢弃会让"分割"少一块）。worker 侧
`brep-capture-faces`，客户端 `geo-brep-session.extractFaces/splitFaces`。

### 3.2 HTTP

| 方法 + 路径 | 请求 | 响应 |
|---|---|---|
| `POST /api/solid/brep/extract-faces` | `{bytesBase64, faceIds}` | 与 `/snapshot` 同形（一组面缝成壳） |
| `POST /api/solid/brep/split` | `{bytesBase64, faceGroups}` | `{parts:[{faceIds, snapshot}]}` |

`/split` **一次 restore 覆盖全部分组、最后统一 dispose**：几十张面时比"每组各
restore 一次"少一个数量级的 IO。组必须非空、互不重叠；组之间不必覆盖全部面
（"只炸开一部分"是合法用法）。临时 `brep-N` 不出现在响应里。失败（越界/坏字节）
同样释放临时结果。

## 4. 客户端

### 4.1 纯函数（`geo-polysurface-subobject.js`）

| 函数 | 作用 |
|---|---|
| `splitFaceGroupsByFace(object, faceIndices)` | 选中面 = 一块、其余面 = 一块；选全部/0 张拒绝 |
| `splitFaceGroupsByEdges(object, edgeIndices)` | 把边当"剪开"，面邻接图并查集取连通分量；只 1 个分量拒绝 |
| `buildSplitPolySurfacePayload({sourceId, op}, faceIndices, snapshot)` | 结果 payload：`sources: []` + `editHistory` |
| `checkPolySurfaceRebuild(object, snapshot)` | 重建前面数/面积一致性复核（面数变化如实报告） |

按边分割的两个真实拓扑细节（都有单测）：

- **同一几何边的重复拓扑边一起剪**：OCCT 逐面导出边，两块面共享的同一条几何边
  可能落成两条 `TopoDS_Edge`（端点相同）。只剪一条时两张面仍连通，用户点的是
  "一条看得见的边"，所以按端点对（1e-6 m 精度）把等价边一起算作剪开；
- 只相邻 1 张面的边（开放边界/悬边）剪了不改变连通性 → 分组数仍是 1 → 拒绝并
  说明原因（否则会产出一个与原对象一模一样的对象，静默数据重复）。

### 4.2 命令（曲面页「编辑」/「高级编辑」组）

| 命令 id | 选择 | 行为 |
|---|---|---|
| `cad3d.surface.split`（分割多重曲面…） | 多重曲面**面或边** ≥1（`subObjects.required`，两种 kind） | 按面：选中面/其余面两块；按边：剪开后取连通分量。**同一事务**建结果 + 删原对象，一条 undo |
| `cad3d.surface.polysurface-rebuild`（重建多重曲面…） | 恰 1 个多重曲面 | restore→capture 写回同一对象（刷新 B-Rep/拓扑/网格/面积/包围盒），一条 undo；多选拒绝 |
| `cad3d.surface.fillet-edge`（边圆角…） | 多重曲面边 ≥1 | **P269 起**：原生 sidecar 声明 `filletBrepEdges` 时启用（选边 → 半径 → 预览并写回，一条 undo）；无 binary/旧构建仍禁用并复述 `brepFillet` 原因 |
| `cad3d.surface.blend-edge`（边混接…） | — | **始终禁用**，原因复述 `brepBlend` |
| `cad3d.surface.untrim-face`（反修剪面…） | — | **始终禁用**，原因复述 `brepUntrim` |

C3 集成：Split 用 `selection.subObjects.kinds = ['poly-face','poly-edge']`，
提示行同时给出「面」「边」两档 chips；一次只接受**一种**输入（面/边混选没有
优先级，猜一个会做出用户没要求的切割）。

失败保留（验收里锁住）：原对象被 `offset-surface` 等引用时，删除保护会拦下
同一事务的 delete → 写**零**条 undo、原对象/对象数/历史都不变，只播报可读原因
（"几何对象 sf-1 仍被 1 个对象引用，不能删除…"）。

## 5. 能力表（真实值）

新增三项，全部 native-only、当前构建 false：

| 能力项 | wasm | native（K3） | 说明 |
|---|---|---|---|
| `brepFillet`（边圆角 FilletEdge） | ❌ | ✅（P269；sidecar 声明 `filletBrepEdges` 时） | wasm 仍为 false；native 真正调用 `BRepFilletAPI_MakeFillet`，见 p269 |
| `brepBlend`（边混接 BlendEdge） | ❌ | ❌ | 变半径/混接过渡同样未接线 |
| `brepUntrim`（面级反修剪） | ❌ | ❌ | 要"取 B-Rep 面的底层曲面 + 重建未修剪边界"；K3 的 `untrim` 是控制网语义（`rebuildFace`），不是 B-Rep 面反修剪 |

`GET /api/solid/status` 的 `features` 逐项给出 `{feature, available, nativeOnly}`，
验收逐项断言；三个命令的 `disabledReason` 直接复述能力表结论（并写清"wasm 为
false + K3 native 也没绑定"两条），**不伪造结果**，也不在 wasm 上做近似。

## 6. 实测数字（真机 wasm）

| 场景 | 实测 |
|---|---|
| 两张 4×4 共边平面 sew → snapshot | 2 面，面积 **32** |
| `extract-faces` [0,1] | 2 面、面积 **32**（缝成一块，不是两张孤面） |
| `extract-faces` 越界面号 [5] | **400**（不返回空形状） |
| `split` [[0],[1]] | 2 块、每块 1 面、面积 **16 / 16** |
| `split` 组重叠 / 空组 | **400 / 400**（不进内核） |
| 链 `brep + offset 0.5` | 面积 **32**、bounds z = **0.5** |
| 链 `brep + shell 0.1` | 体积 **3.2**、面积 65.6 |
| 链只有 `brep` 底 / 坏 base64 | **400 / 400** |
| recapture（同一快照） | 一条 undo、label「重建多重曲面」 |
| recapture 面/三角计数不一致 | **422**，issues 带 `geo-polysurface-invalid` |
| recapture 未知字段 / 非多重曲面 | **400 / 400** |
| `patch { brepBase64 }` | **400**（几何字段仍不可 patch） |

客户端（真实鼠标 + C3）：

- Split 无选择 → `awaitSelection`，chips 同时有「面」「边」；点面 → 1 个
  `poly-face` → Enter → 2 个面块、原对象删除、结果 `editHistory` =
  `[{op:'split', sourceId:'sf-1', faces:[0|1]}]`、一条 undo、撤销恢复；
- 按边：选中两面共边（选中 1 条边）→ 2 个对象（重复拓扑边一起剪）；
- Rebuild：一条 undo、播报「已重建多重曲面 sf-1：2 面，面积 32.000 m²」；
  多选 → 拒绝且零写入；
- ExtractSrf 结果 `editHistory` = `[{op:'extract', …}]`；Explode 结果
  `sources: []` 但 `editHistory` = `[{op:'explode', sourceId:'sf-1', faces:[i]}]`。

## 7. 回归

| 脚本 | 结果 |
|---|---|
| `p266-acceptance.mjs` | **73/73** |
| `p261-acceptance.mjs`（P2 面/边子对象） | **64/64** |
| `p259-acceptance.mjs`（P1 持久多重曲面） | **84/84** |
| `p257-acceptance.mjs`（S4 偏移/壳/EdgeSrf） | **77/77** |
| `p235-acceptance.mjs`（底部 dock） | **82/82** |

p235 说明：本分支基于 `a893169c`，其中 p235 的高度断言仍是 ca713410 之前的
"AI 标签默认 360"；ca713410 起命令与 AI 共用同一高度，该断言在基线上必然失败
（P265 已在 main 上改成"共用同一持久化高度"）。本批把同一口径同步到分支
（**只改验收脚本**，不动 dock 实现），复跑 82/82。这不是 P3 引入的回归。

`pnpm test`：1430 tests / 1420 pass / 0 fail / 10 skipped；
`pnpm run build` 0、`pnpm run typecheck` 0、`pnpm run check:styles` 新增违规 0。

## 8. 已知限制（如实）

- **Untrim（面级）未落地**：只做能力表 + 命令禁用。真正的面级反修剪要 native
  B-rep 编辑（取底层 `Geom_Surface` + 重建未修剪边界）；平面面的自然参数域是
  ±1e100，wasm 上"恢复未修剪边界"没有可解释的有限范围——不做近似。曲面级
  「恢复修剪…」（删除 trimmed-surface 历史）仍是 P257 的既有入口，语义不同。
- **FilletEdge / BlendEdge 未落地**：FilletSrf 的既有 native-only 结论同样适用，
  但这是**边**（B-rep）操作；K3 native 的 `brep` 能力为 false，所以两边都禁用。
- **Split 不级联删除引用者**：原对象被 `offset-surface` 等引用时直接失败（零写入），
  不自动删除下游。用户需要先删引用者（可撤销）。
- **Split 结果不带 `sources`**：与 Explode 同因（同事务删除原对象）。溯源由
  `editHistory` 承担；`editHistory` 是记录、**不回放**：改来源对象不会改本对象。
- **重建只处理 1 个对象**：每个对象一条 undo；多选会变成 N 条 undo，因此明确拒绝。
  重建按文档里的 `brepBase64` 重新捕获，**不**跟随来源对象的新几何。
- **多面偏移/壳仍是 S4 的历史对象**（`offset-surface` / `shell-surface`），不是
  新的持久 `polysurface` 快照：显示/面积/重开需要内核在线重放链。要"冻结"结果
  请再用「多重曲面…」捕获一次。
- **`brep` 链底把 B-Rep 字节塞进链 JSON**：单步上限 8 MB（与文档层一致），
  大对象连续操作会有传输成本；P4 可考虑服务端缓存 `brep-N` 引用。
- **按边分割依赖拓扑边相邻面**：`faceIndices` 由 P2 的 `IsSame` 配对填充，极端
  重复边可能少配，分组可能偏保守（宁少不多）。
- **`editHistory` 上限 32 步**：更长的链通常是脚本写坏文档，报 issue 拒绝。
- **多步选择计划仍不启用子对象通道**：C4 的既有边界不变；Split/Rebuild 都是单步。

## 9. 验证命令

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-geo/src/*.test.ts
node --test packages/bio-geo-model/src/*.test.ts
node --test packages/bio-solid/src/*.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js
node --test examples/bio-demo-web/src/geo-brep-api.test.ts
node --test examples/bio-demo-web/src/geo-api.test.ts
node --test examples/bio-demo-web/src/solid-worker.test.ts
node docs/ui-mockups/real/p266-acceptance.mjs
# 回归
node docs/ui-mockups/real/p261-acceptance.mjs
node docs/ui-mockups/real/p259-acceptance.mjs
node docs/ui-mockups/real/p257-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
```

## 10. 提交

- `feat(geo)：polysurface 面级编辑溯源、brep 链底与重建契约（P266）`
- `feat(cad3d)：面级分割/重建命令、多面偏移壳与能力阻塞（P266）`
- `test(p266)：面级验收 73/73、真机多面分割/偏移壳与 p261/p259/p257/p235 回归`
