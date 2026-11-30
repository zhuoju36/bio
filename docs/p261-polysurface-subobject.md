# P261 Polysurface P2：面 / 边子对象、逐面样式与面级命令

> 状态：**完成（2026-11-30）**
> 前置：[p259-polysurface.md](p259-polysurface.md)（P1 持久多重曲面：BRep/拓扑/网格）、
> [p240-mesh-subobject.md](p240-mesh-subobject.md)（网格子对象）、
> [p255-selection-c3.md](p255-selection-c3.md)（子对象/过滤器接入 `awaitSelection`）。
> 验收：`docs/ui-mockups/real/p261-acceptance.mjs`（**64/64**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。
> 回归：p259 **84/84**、p238 **91/91**、p235 **81/81**。
> 真机内核：`examples/bio-demo-web/src/solid-polysurface.integration.test.ts`
> （4/4，含逐面提取与越界面号拒绝）。

## 1. 本批目标

P259 把多重曲面存成了「精确 B-Rep + face/edge 拓扑 + 显示网格」，但对象整体仍是
一个不可分的曲面：**点不中某一张面/某一条边**，属性面板只有整体面积/面数，
ExtractSrf/Explode 这类 Rhino 常用面级命令没有入口。P2 补上：

1. 面/边选择与高亮（真实鼠标点选、框选、C3 命令选择阶段）；
2. 面/边属性（面面积/三角数/相邻边、边长度/相邻面）；
3. 逐面颜色（持久化到文档，一条 undo）与清除；
4. `ExtractSrf` / `Explode` 面级命令（精确 B-Rep 单面快照，不降级成网格）；
5. 选择过滤器/隐藏/锁定对子对象逐项生效。

## 2. 文档契约（v4 纯增量，不升 version）

### 2.1 逐面三角形计数

`packages/bio-geo/src/types.ts` 的 `GeoPolySurfaceFaceInfo` 新增可选：

```ts
interface GeoPolySurfaceFaceInfo {
  area: number
  triangleCount?: number  // 这张面在 mesh 里占用的连续三角形数（P261）
}
```

内核 tessellate 按 `TopExp_Explorer` 的面顺序逐面追加三角形，所以第 i 张面的
三角形区间 = 前面各张 `triangleCount` 的前缀和。存计数而不是整份
`faceOfTriangle`，大对象能省 4 字节/三角；缺字段（P259 旧对象）= 映射不可用，
选择层明确提示「请重新生成多重曲面」，**不拿三角形序号冒充面号**。

校验（`packages/bio-geo/src/validation.ts`，`geo-polysurface-invalid`）：

- `triangleCount` 必须是非负整数；
- 每张面都有计数时，总和必须等于 `mesh.triangleCount`，否则面选择会指错面；
- 只有部分面带计数按「不可映射」处理（不报错，P259 旧文档仍可打开）。

### 2.2 逐面颜色

`GeoPolySurfaceDef` 新增可选：

```ts
faceColors?: Readonly<Record<string, string>>  // key = 0 基面号，value = #RRGGBB
```

- key 必须是 `[0, faces.length)` 的十进制字符串，value 是 `#RRGGBB`；
- 缺省 = 没有覆盖（用对象/图层色）；空对象 = 全部清除；
- 只存颜色，**不存材质/纹理/逐面显示模式**（见限制）。

HTTP：

- `PATCH /api/geo/update`（以及 batch）的 `polysurface` 白名单从 `['style']`
  扩到 `['style', 'faceColors']`；几何字段（`brepBase64`/`topology`/`mesh`）
  仍然 400——改几何必须重新 capture；
- 颜色格式在 HTTP 层拒成 400，面号越界由写闸门判 422，零写入；
- store 的 `updatePolySurface({ faceColors })` 是**整表替换**（空对象 = 清空），
  一条 undo；`cloneArchDocument`/图层迁移/块定义复制深拷贝该表。

## 3. 内核：逐面计数与单面捕获

`packages/bio-solid/src/types.ts`：

```ts
interface GeoBrepTopology {
  faceAreas: readonly number[]
  faceTriangleCounts: readonly number[]  // 与 faceAreas 等长（P261）
  edges: readonly GeoBrepEdgeInfo[]
}

interface GeoBrepKernel {
  captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot>
}
```

- worker 的 `snapshotShape` 从 `mesh.faceOfTriangle` 直方图得到
  `faceTriangleCounts`；
- 同时补上 P259 只声明未落地的**边相邻面**：`collectEdges` 原本不带 `faceIds`，
  P2 逐面遍历边、用 `IsSame` 与整体边表配对（端点桶预筛），填进
  `topology.edges[].faceIndices`；
- `captureGeoBrepFace` 把第 `faceId` 张面当独立 shape 做同一份快照（BRep 字节/
  拓扑/网格/面积/valid）；越界报 400 `solid-invalid-parameter`，不返回空形状。

HTTP 新增 `POST /api/solid/brep/extract-face`：

- 请求 `{bytesBase64, faceId}`；
- 服务端 `restoreGeoBrep` → `captureGeoBrepFace` → `disposeGeoBrep`，临时
  `brep-N` 不出现在结果列表、也不返回给客户端；失败仍释放临时结果；
- 响应与 `/snapshot` 同形，客户端直接当 `polysurface` 创建 payload。

## 4. 客户端

### 4.1 子对象 kind 与纯函数

`geo-subobject.js` 新增 `poly-face` / `poly-edge` 两个 kind（与 `mesh-*` 分开，
合法性看所属对象是不是 polysurface；错误提示不会把「网格面」说成「多重曲面面」）。
`normalizeSubSelection`/`subSelectionKey`/标签/`collectMeshEditTarget` 都已覆盖；
poly 子对象不会混进网格编辑索引。

新增纯函数模块 `geo-polysurface-subobject.js`：

| 函数 | 作用 |
|---|---|
| `polySurfaceFaceRanges(topology)` | 逐面 `triangleCount` → 前缀和区间；旧对象返回原因 |
| `polyFaceFromTriangle(topology, tri)` | 三角形 → B-Rep 面号（无映射时 `mapped:false`） |
| `polyEdgeLength` / `polyEdgeMidpoint` | 折线长度/弧长中点（属性与框选） |
| `polyFaceCentroid` | 面重心（窗口框选的「代表点」） |
| `polySurfaceSubObjectProperties` | 面面积/三角数/相邻边/颜色；边长度/点数/相邻面 |
| `collectPolySurfaceSelectionTarget` | 子选择按对象分组成面号/边号（命令共用） |
| `buildExtractedPolySurfacePayload` | 单面快照 → polysurface 创建 payload |
| `applyFaceColors` | 在现有覆盖表上设置/清除选中面颜色（整表替换） |

### 4.2 显示与拾取

- `geo-model.buildDrawData` 给 polysurface 增加 `faces:[{index,area,triangleStart,
  triangleEnd,color}]`、`edges:[{points,faceIndices}]`、`faceRangesMapped`；
  坏边用空折线**占位**，保证 draw data 的边号与 `topology.edges` 一一对应。
- `geo-viewport` 新增 `polySurfaceGeometryById`（positions/indices/faces/edges）：
  - 面拾取：Raycaster 命中的三角形 → 前缀和 → B-Rep 面号；
  - 边拾取：对**内核边折线**做屏幕最近线段判定（10 px），不依赖网格三角边；
    剪影/面外沿射线打不到三角面时，边档位仍按折线兜底拾取；
  - 高亮：面 = 该面全部三角形半透明 + **只属于这张面**的边界（按边出现次数
    求边界，不画内部三角剖分线）；边 = 折线高亮；`depthTest:false` 穿过外壳可见；
  - 框选：`selectPolySurfaceSubObjectsInRect` 与网格框选合并结果——面用重心
    （窗口）/边界边（交叉），边用中点（窗口）/折线段（交叉）；顶点不在 P2 能力内。
- **P259 显示缺陷修复**：`addSurfaceMesh` 原用 `Array.isArray` 判网格，而文档解码
  结果是 `Float32Array/Uint32Array`，导致多重曲面整片不渲染；P2 接受 typed array，
  并把 `setIndex` 改为 `new THREE.BufferAttribute(...)`（three r187 的 `setIndex`
  不认裸 TypedArray，会写出没有 `.array` 的 index，渲染时抛 `byteLength`）。

### 4.3 逐面颜色绘制

显示网格按面展开顶点（不同面不共享顶点），因此逐面颜色用**顶点色**实现：一张
面一个颜色只多一份颜色属性，一次 draw call；选中/锁定态仍用整体选中色/锁定色
（高亮优先于逐面样式），锁定对象置灰。颜色改动走 `faceColors` patch → 文档
变化 → 视口重建，不额外维护渲染状态。

## 5. 属性面板

`geo-panel.js` 新增「子对象属性」区（`data-role="poly-subobject-props"`）：

- 面：面号、面积（多选求和）、显示三角数、每面相邻边数、面颜色；
- 边：边号、长度（折线，多选求和）、点数、相邻面；
- 颜色输入 `<input type="color" data-role="poly-face-color">` + 「清除面颜色」
  按钮，走 `setPolyFaceColor` action（一条 undo）；输入初值取主题 token，不写死
  颜色字面量（design-token 门禁）。
- 数据全部来自文档拓扑，不需要内核；畸形文档跳过该区而不抛异常。

## 6. 命令与 C3 集成

曲面页「编辑」组新增：

| 命令 id | 选择要求 | 行为 |
|---|---|---|
| `cad3d.surface.extract-face`（提取面…） | 多重曲面面 ≥1（`subObjects.required`，仅 `poly-face`） | 每张面 = 一个 `polysurface` 对象；来源保留（`sources:[原 sf]`）；整批一条 undo |
| `cad3d.surface.explode`（炸开多重曲面…） | 多重曲面对象 ≥1 | 按面炸开 + 同一事务删除原对象；结果不带 `sources`；一条 undo |
| `cad3d.surface.face-color-clear`（清除面颜色…） | 多重曲面面 ≥1 | 删除选中面的颜色覆盖（只改样式，一条 undo） |

C3（`geo-command-session.js`）：

- `selection.subObjects.kinds` 接受 `poly-face`/`poly-edge`；
- 提示行 chips 按**命令允许的 kind**反查档位（`subSelectionKindForMode`），
  多重曲面命令显示「面」而不是固定映射到 `mesh-face`；
- `subObjectObjectReason` 先按 kind 判家族（poly-* → polysurface，mesh-* → mesh），
  再判档位/可见/锁定；网格命令收到多重曲面面、或反之，都给可读原因；
- required 命令进入时自动打开子对象模式并切到第一档；Esc 仍恢复进入前的
  模式/档位/选择；`handleSubPick`/`handleSubBox`/完成闸门对 poly 选择原样生效；
- 选择过滤器：子对象点选/框选先查**所属多重曲面**；隐藏/锁定逐项拒绝；
- 多步计划仍不启用子对象通道（C4 的既有边界不变）。

命令动作在 `index.js`：`extractFace` 逐面调用
`geoBrepSession.extractFace(object.brepBase64, faceIndex)` → `createBatch`；
`explode` 先逐面取 payload，再用 `POST /api/geo/script` 的
`create + delete` 事务一次提交；`clearFaceColor` 与面板颜色输入共用
`applyPolyFaceColor`。

## 7. 验收与回归

`p261-acceptance.mjs`（64/64，端口 5399，`BIO_PROFILE=arch-scheme`，
隔离 `/tmp/p261-arch-*`）覆盖：

- 内核：逐面 `triangleCount` 存在且和 = 网格三角数、边带相邻面；
  `extract-face` 单面面积 16/带计数、坏 `faceId` 400；
- 文档：创建 polysurface、`faceColors` patch 一条 undo、面号越界 422
  （issues 带 `geo-polysurface-invalid`）、坏颜色 400、几何字段仍 400；
  保存/重开保留 `triangleCount` 与 `faceColors`；
- 客户端：逐面区间连续、draw data 带颜色；属性面板显示子对象属性/面面积/
  颜色输入；真实鼠标点面（poly-face）→ 高亮 + 所属对象进选择；真实鼠标点边
  （poly-edge）→ 面板显示长度/相邻面；整幅画布框选命中 2 个面；颜色输入改
  `#00FF00` 一条 undo、撤销恢复；
- C3：ExtractSrf 无选择进入 `awaitSelection`、chips 有「面」、点面 + Enter
  写新对象（1 面/面积 16/sources 指向原对象/一条 undo）；Esc 零写入；
- 过滤器排除多重曲面 → 0 子对象候选 + 可读提示；锁定对象 → 0 候选；
- Explode → 2 个面对象、原对象删除、结果无 sources、一条 undo 恢复；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog。

单测：

- `bio-geo` `polysurface-p2.test.ts`（triangleCount/faceColors 校验、克隆/往返）；
- `bio-geo-model` store 的 `faceColors` patch/undo/重开；
- `cad3d` `geo-polysurface-subobject`、`geo-command-session-p261`、
  `geo-select`（poly 框选）、`geo-brep-session`（extract-face 请求体）；
- `examples/bio-demo-web` `geo-brep-api.test.ts`（extract-face 路由/释放/400）、
  `solid-polysurface.integration.test.ts`（真机逐面提取/越界面号）。

## 8. 验证命令

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-geo/src/*.test.ts
node --test packages/bio-geo-model/src/*.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js
node --test examples/bio-demo-web/src/geo-brep-api.test.ts
node --test examples/bio-demo-web/src/solid-polysurface.integration.test.ts
node docs/ui-mockups/real/p261-acceptance.mjs
# 回归
node docs/ui-mockups/real/p259-acceptance.mjs
node docs/ui-mockups/real/p238-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
```

## 9. 已知限制（如实）

- **P259 旧对象不能按面选择**：没有 `triangleCount` 就没有面/三角形映射；客户端
  明确提示「请重新生成多重曲面」，不把三角形序号当面号。没有迁移/回填命令。
- **顶点子对象未落地**：B-Rep 顶点不是显示网格顶点，硬凑会把「网格顶点」误报成
  「多重曲面顶点」；面/边之外的第三档留待后续。
- **边长度是折线近似**：属性/面板用内核 tessellate 的折线（chord 默认），不是
  精确曲线弧长；边拾取也基于折线屏幕距离。
- **边相邻面依赖 IsSame 配对**：P2 用端点桶 + `IsSame` 填 `faceIndices`；极端
  重复边（同一位置多条独立边）可能只配到一条，`faceIndices` 可能少于真实相邻面
  （宁缺不伪造）。P1 的 `edge.faceIds` 从未被内核填过，P2 才补上。
- **ExtractSrf 逐面调用内核**：每张面一次 `extract-face`（restore→capture→dispose）；
  几十张面以上会慢，且没有批量路由。P3 可加批量/直接面捕获通道。
- **Explode 不保留来源**：同一事务里删除原对象，若结果带 `sources` 会被删除保护
  拦成 409，因此炸开结果 `sources` 为空（来源历史丢失）；ExtractSrf 保留来源。
  炸开结果也是 `polysurface`（单面精确 B-Rep），不是 `trimmed-surface`。
- **逐面样式只有颜色**：没有逐面材质/纹理/显示模式/透明度的持久化；高亮与锁定
  会覆盖逐面颜色；`faceColors` 是整表替换，不能对单面增量 patch。
- **逐面隐藏/隔离未实现**：选择过滤器作用于所属对象，不是「只显示选中的面」。
- **命令入口只有面板颜色**：没有 `SetFaceColor` 命令行参数；颜色输入是面板
  `<input type="color">`，清除有独立命令。
- **多步选择计划不启用子对象**：C4 的既有边界不变；ExtractSrf 等是单步命令。
- P259 验收脚本在收尾时可能被演示服务的管道拖住（日志/结果已落盘）；P261 脚本
  已强制退出，P259 脚本本批未改。

## 10. 提交

- `feat(geo)：polysurface 逐面 triangleCount / faceColors 契约与校验（P261）`
- `feat(cad3d)：多重曲面面/边子对象选择、逐面颜色与提取/炸开（P261）`
- `test(p261)：面级验收、真机逐面提取与 p259/p238/p235 回归（P261）`
