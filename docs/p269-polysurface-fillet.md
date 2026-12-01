# P269 Polysurface 边圆角（FilletEdge，native）

> 状态：**落地**（2026-11-30）。sidecar 新方法 `filletBrepEdges`（真正调用
> `BRepFilletAPI_MakeFillet`）、Node 客户端、HTTP
> `POST /api/native/brep/fillet-edges`、multiple-surface 边选择/半径对话框/预览应用、
> 能力表 `brepFillet` native 绑定全部完成。
> 前置：[p259-polysurface.md](p259-polysurface.md)（持久多重曲面）、
> [p261-polysurface-subobject.md](p261-polysurface-subobject.md)（面/边子对象）、
> [p266-polysurface-p3.md](p266-polysurface-p3.md)（P3 面级编辑；P269 把其中
> FilletEdge 从"明确禁用"改成原生落地）。
> 验收：`docs/ui-mockups/real/p269-acceptance.mjs`（**67/67**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。
> 回归：p266 **73/73**、p261 **64/64**、p235 **82/82**。

## 1. 目标与结论

P266 把 FilletEdge 登记为 native-only 但 `brepFillet=false`（wasm 没有接线
`BRepFilletAPI_MakeFillet`，K3 native 也没绑定）。P269 补上这条 native 路径：

| 层 | 结果 |
|---|---|
| sidecar | 新方法 `filletBrepEdges`：输入 BRep 字节 + 边索引/几何选择器/全选 + 半径，返回**新** BRep 完整快照（面/边/顶点数、面积、体积、valid、显示网格、逐面拓扑） |
| Node 客户端 | `NativeOcctSidecar.filletBrepEdges` + `NativeOcctKernel.filletBrepEdges`，结果严格校验（字节长度/拓扑/面三角数/索引） |
| HTTP | `GET /api/native/brep/status`、`POST /api/native/brep/fillet-edges`；无 binary 503 |
| 能力表 | `nativeKernelCapabilities.brepFillet` 由握手 `capabilities.filletBrepEdges` 推导（true when handshake）；`wasmKernelCapabilities.brepFillet` 恒 false |
| UI | 选中多重曲面**边** → 半径对话框 → 预览（原生计算）成功才写回**同一个对象**（一条 undo）；失败零写入，保留原对象 |
| 文档 | 写回走既有 `POST /api/geo/polysurfaces/recapture`，不新增几何 patch 通道；`editHistory` 本批**不新增**（避免为一个操作扩契约，见 §6） |

## 2. sidecar 协议

### 2.1 新方法 `filletBrepEdges`

```jsonc
// request
{
  "sessionId": "session-1",
  "bytesBase64": "<OCCT BREP 文本的 base64>",
  "radius": 0.05,
  // 三种选择方式恰好给一个：
  "edgeIndices": [0, 2, 5],                       // 0 基，与本地 TopExp::MapShapes 一致
  "edgeSelectors": [                              // 几何选择器（跨内核稳定）
    { "points": [[0,0,0],[0,0,0.5],[0,0,1]], "tolerance": 0.002 }
  ],
  "selectAll": true,
  "deflection": 0.01                              // 可选，结果网格弦高
}

// response（成功）
{
  "shapeId": "shape-7",
  "brepBase64": "…",
  "byteLength": 6123,
  "faceCount": 7, "edgeCount": 20, "vertexCount": 12,
  "solid": true, "valid": true,
  "area": 5.9774, "volume": 0.99946,
  "bounds": { "min": [0,0,0], "max": [1,1,1] },
  "mesh": { "positions": [...], "normals": [...], "indices": [...], "faceOfTriangle": [...] },
  "topology": {
    "solid": true,
    "faceAreas": [...],
    "faceTriangleCounts": [...],
    "edges": [{ "points": [...], "faceIndices": [0, 1] }]
  },
  "selectedEdgeCount": 1,
  "radius": 0.05
}
```

握手新增能力项 `filletBrepEdges: true`；协议版本仍为 1（能力项是加法，旧
sidecar 缺省按 false，客户端在发请求前报 `sidecar-capability-missing`）。

### 2.2 为什么需要 `edgeSelectors`

P259/P261 文档里的 `topology.edges` 来自**显示内核**的逐面边导出：一条几何边
会被相邻两张面各导出一次（1 m 盒体快照是 24 条，而 OCCT 的唯一边表是 12 条）。
文档边号与 sidecar 的 `TopExp::MapShapes` 边号**不保证一一对应**（wasm/native
可能是不同 OCCT 版本）。

P269 因此同时支持两种选择：

- `edgeIndices`：调用方与 sidecar 的唯一边表一致时用（例如本进程刚导出的
  BRep、测试、脚本）；
- `edgeSelectors`：UI 把选中文档边的**首/中/尾点**打包传过来，sidecar 在本地
  形状上按首尾（可反向）+ 中点匹配，**恰好一条**才接受；两条文档边指向同一条
  几何边时自动去重。

匹配失败/歧义/重复都明确报错，不静默挑一条；容差默认 1e-3 m，UI 用 0.02 m
（文档边折线是 1 cm 弦高三角化的采样）。

### 2.3 失败语义

| 场景 | 行为 |
|---|---|
| 开放边界边（相邻面 1 张） | 进 OCCT 前拒绝：`边 N 有 1 张不同相邻面（倒圆角要求恰好 2 张）` |
| 接缝/非流形边（唯一相邻面 != 2） | 同上，明确不支持 |
| 半径过大 / 相邻圆角互相吞并 | `BRepFilletAPI_MakeFillet` 未完成 → 带失败轮廓/顶点数的可操作错误；**不返回半成品** |
| 结果 `BRepCheck_Analyzer` 无效 | 明确失败，不把无效 B-Rep 交给文档层 |
| 边索引越界/重复、选择器二选一冲突、半径 ≤ 0 | `sidecar-invalid-parameter`，不进 OCCT |
| BRep 文本 > 16 MiB | `sidecar-limit-exceeded`，不进 OCCT |

BREP 字节在返回前用 `BRepTools::Read` 读回，面数/面积必须与写入前一致（同
`meshToBrep` 的往返校验），避免"保存成功、restore 失败"。

## 3. Node 客户端与 HTTP

- `packages/bio-occt-native`：`NativeBrepFilletSpec`（`bytes` / `radius` /
  `edgeIndices?` / `edgeSelectors?` / `selectAll?` / `deflection?`）、
  `NativeBrepFilletResult`（严格校验的完整快照）、`parseBrepFilletResult`。
- `NativeOcctKernel.filletBrepEdges(spec)`：传输层扩展方法，调用前查
  `capabilities.brepFillet`；旧 sidecar/替身缺失时报
  `solid-kernel-unavailable`（field `brepFillet`），不发未知方法。
- `GET /api/native/brep/status` → `{available, brepFillet, meshToBrep, occtVersion?,
  binPath?, reason?}`；不可用也是 200 的值。
- `POST /api/native/brep/fillet-edges` → `{ok:true, snapshot:{…}}`，`snapshot`
  与 `/api/solid/brep/snapshot` **同形**（`brepBase64` + `topology` +
  base64 `mesh` + `area`/`bounds`/`valid`/计数），客户端不需要转换就能走
  `POST /api/geo/polysurfaces/recapture`。
- 无 binary：两个操作都 503 `geometry-native-unavailable`，原因含
  `BIO_OCCT_NATIVE_BIN` 与构建指引；`GET /status` 仍 200（UI 据此禁用命令）。

## 4. UI 流程

命令 `cad3d.surface.fillet-edge`（曲面页「编辑」组）：

1. 选择计划 `SURFACE_POLY_FILLET_SELECTION`：**只接受** `poly-edge`，
   `required:true`（进入命令即切子对象边档）；
2. 动作只处理**恰好 1 个**多重曲面的边；面/对象/多对象混选明确拒绝；
3. 打开半径对话框（`data-geo-dialog="surface-fillet-edge"`），提交文案是
   「预览并应用」；
4. 提交时先把选中文档边的几何选择器发给原生 sidecar **计算新快照**（预览），
   成功后才 `geoSession.recapturePolySurface` 写回**同一个对象**（一条 undo）；
5. 失败（半径过大/无 binary/选择器失配/选择已变化）只在对话框错误条或 toast
   显示原文，**零写入**，原对象与 undo 栈不变；
6. 成功后清除子选择（边号已重排），播报面数变化/面积/体积。

命令可用性由 `brepSession.refreshNativeStatus()` 的原生能力视图决定：
`available && brepFillet` 才启用；没查过时禁用并显示"正在读取…"，不假装可用。
文档内核是 wasm 时这条路径仍然工作（`BIO_GEOMETRY_RUNTIME=wasm` +
`BIO_OCCT_NATIVE_BIN` 可同时存在）。

## 5. 实测数字（真机 native，1 m 盒体 / L 形柱体）

| 场景 | 实测 |
|---|---|
| 盒体 12 棱 R0.1 | **26 面**、面积 **5.473628 m²**、体积 **0.975587 m³**、valid |
| 盒体选边 [0,1,2,3] R0.05 | 4 条边 → **10 面** |
| 盒体单棱 R0.05 | **7 面**、体积 0.999463 m³ |
| L 形柱体（14 面）R0.02 全选 | **48 面**、体积 **2.998296 m³**、valid |
| 文档 24 条（按面重复）边选择器 0/11 | 去重后 **1 条几何边** |
| 文档选择器 0/11/1/20 | **2 条唯一边** |
| 半径 1.2 m（1 m 盒体单棱） | 422、错误条带失败轮廓/顶点数、文档零写入 |
| 无 `BIO_OCCT_NATIVE_BIN` | status available=false/brepFillet=false；POST 503 |
| wasm `/api/solid/status` | `brepFillet=false`（native-only 口径不漂移） |

UI（真实鼠标 + C3）：点边 → 命令 → 半径 0.05 → 6 面变 7 面、一条 undo
（label「重建多重曲面」）、撤销恢复 6 面；半径 1.2 → 对话框错误条、零 undo、
对象不变；多选 4 条边 → 10 面、一条 undo。

## 6. 限制（如实）

**支持的边类型**

- 相邻面**恰好 2 张**的流形边：直线棱、圆弧棱、B-Rep 修剪边都可以（由
  `BRepFilletAPI_MakeFillet` 判定）；
- 同一次调用里**所有边共用同一个半径**；可以同时选多条边（含盒体 12 棱
  这种相邻圆角在角点相接的情况）；
- 输入可以是 shell 或 solid；结果是 solid/含 solid 的 compound 时给出体积。

**不支持的边类型 / 能力**

- **开放边界边**（相邻面 1 张）：明确拒绝（没有第二张面无法生成圆角曲面）；
- **接缝边 / 非流形边**（唯一相邻面不是 2）：明确拒绝；
- **变半径圆角**：没有实现（协议只有一个 `radius`）；沿边不同半径、控制点
  半径表都没有；
- **BlendEdge（边混接）**：P269 时 `brepBlend` 为 false、命令禁用；**P305 已补**（`docs/p305-blend.md`：变半径/两端不同/G1·G2 真实 `BRepFilletAPI_MakeFillet`）；
- **面级 Untrim**：`brepUntrim` 仍 false；
- **不同边不同半径**：一次调用只能一个半径；要不同半径需分多次调用（每次
  写回一个快照/一条 undo，当前 UI 不提供批量多半径对话框）；
- **圆角半径上限**没有几何预判：由 OCCT 判定失败并返回失败轮廓/顶点数；
  UI 只在半径 ≤ 0 时本地拒绝；
- **多面壳（非闭合 shell）** 的自由边无法圆角；闭合的多面壳/实体可以；
- 不把 FilletEdge 伪装成曲线/曲面圆角（FilletSrf），也不对 wasm 后端做近似。

## 7. 验收与回归

```
pnpm run build
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p269/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p269-acceptance.mjs   # 67/67
BIO_P266_PORT=5461 node docs/ui-mockups/real/p266-acceptance.mjs  # 73/73
BIO_P261_PORT=5462 node docs/ui-mockups/real/p261-acceptance.mjs  # 64/64
BIO_P235_PORT=5463 node docs/ui-mockups/real/p235-acceptance.mjs  # 82/82
```

单测覆盖：sidecar 真机集成（`native.integration.test.ts`：盒体全选/选边/
失败/开放边）、协议结果校验、客户端能力闸门、HTTP 服务解析/503/快照口径、
B-rep 会话原生 status/fillet、命令能力闸门与选择计划。
