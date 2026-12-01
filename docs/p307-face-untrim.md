# P307 面级 Untrim（B-Rep 单张面反修剪，native）

> 状态：**落地**（2026-12-01）。sidecar 新方法 `untrimBrepFace`（`BRep_Tool::Surface`
> → `BRepBuilderAPI_MakeFace` 自然参数域 → `BRepTools_ReShape` 单面替换 →
> `BRepBuilderAPI_Sewing` 尽量缝合）、Node 客户端、HTTP
> `POST /api/native/brep/untrim-face`、面板/命令行命令
> `cad3d.surface.untrim-face`、AI 工具 `cad.untrim_surface_face`、能力表
> `brepUntrim` native 绑定全部完成。
> 前置：[p259-polysurface.md](p259-polysurface.md)（持久多重曲面）、
> [p261-polysurface-subobject.md](p261-polysurface-subobject.md)（面/边子对象）、
> [p266-polysurface-p3.md](p266-polysurface-p3.md)（P3 面级编辑；P266 把
> Untrim 面登记为 native-only 但 `brepUntrim=false`）、
> [p269-polysurface-fillet.md](p269-polysurface-fillet.md)（同样的"原生临时几何
> → 客户端写回"链路）。

## 1. 目标与结论

P266 把「反修剪面…」明确禁用（`brepUntrim=false`），并写清阻塞点：面级
Untrim 要"取 B-Rep 面的底层曲面 + 重建未修剪边界"，K3 的 `untrim` 是控制网
语义（`rebuildFace`），不是 B-Rep 面的反修剪。P307 补上这条 native 路径：

| 层 | 结果 |
|---|---|
| sidecar | 新方法 `untrimBrepFace`：输入 BRep 字节 + 0 基面号，取该面底层 `Geom_BSplineSurface`，按**自然参数域**重建未修剪面，替换原面并尽量缝合；返回新 BRep 完整快照（面/边/顶点数、面积、valid、网格、逐面拓扑、目标面号、替换前后面积、自然 UV 界、壳开闭） |
| Node 客户端 | `NativeOcctSidecar.untrimBrepFace` + `NativeOcctKernel.untrimBrepFace`，结果严格校验（字节长度/拓扑/逐面三角数/自然域/开闭一致性） |
| HTTP | `GET /api/native/brep/status` 增加 `brepUntrim`；`POST /api/native/brep/untrim-face`；无 binary 503 `geometry-native-unavailable` |
| 能力表 | `nativeKernelCapabilities.brepUntrim` 由握手 `capabilities.untrimBrepFace` 推导；`wasmKernelCapabilities.brepUntrim` 恒 false（native-only 分类不变） |
| UI | 选中多重曲面的 **1 张面** → 「反修剪面…」直接执行（无对话框）；原生计算成功才写回**同一个对象**（一条 undo），失败零写入、保留原对象 |
| AI | `cad.untrim_surface_face(objectId, faceIndex)`：与命令层同一能力判据/同一写回路径 |
| 文档 | 写回走既有 `POST /api/geo/polysurfaces/recapture`；逐面颜色/样式/来源/editHistory 由 store 保留 |

**不是**文档级「恢复修剪」：`cad3d.surface.untrim` / `cad.untrim_surface` 删除
`trimmed-surface` 的修剪历史并恢复来源曲面；P307 改的是**已持久化多面 B-Rep
里的某一张面**，不删对象、不产生新对象。

## 2. sidecar 协议

### 2.1 新方法 `untrimBrepFace`

```jsonc
// request
{
  "sessionId": "session-1",
  "bytesBase64": "<OCCT BREP 文本的 base64>",
  "faceId": 0,              // 0 基，与 topology.faces / TopExp_Explorer 面序一致
  "tolerance": 0.0001,      // 可选，缝合容差（米，默认 1e-4，范围 (0,1]）
  "deflection": 0.01        // 可选，结果网格弦高（米）
}

// response（成功）
{
  "shapeId": "shape-7",
  "brepBase64": "…", "byteLength": 1888,
  "faceCount": 1, "edgeCount": 4, "vertexCount": 4,
  "solid": false, "valid": true, "area": 1.1478,
  "bounds": { "min": [0,0,-0.02], "max": [1,1,0.3] },
  "mesh": { "positions": [...], "normals": [...], "indices": [...], "faceOfTriangle": [...] },
  "topology": {
    "solid": false,
    "faceAreas": [1.1478],
    "faceTriangleCounts": [512],
    "edges": [{ "points": [...], "faceIndices": [0] }]
  },
  "faceId": 0,
  "previousFaceArea": 0.5739,   // 替换前（被修剪的）目标面精确面积
  "newFaceArea": 1.1478,        // 自然参数域面的精确面积
  "naturalBounds": { "u": [0, 1], "v": [0, 1] },
  "surfaceType": "bspline", "degreeU": 3, "degreeV": 3,
  "closed": false, "freeEdgeCount": 8, "nonManifoldEdgeCount": 0,
  "sewTolerance": 0.0001, "sewApplied": true
}
```

### 2.2 几何路径与取舍

1. **取底层曲面**：`BRep_Tool::Surface(face, location)`。只有
   `Geom_BSplineSurface`（`Handle::DownCast`）继续；B 样条面有界，`Bounds`
   给出有限自然 UV 域。
2. **空操作判定**：原面只有单外环、且 `BRepTools::UVBounds` 与自然域一致
   （1e-7 相对容差）→ 明确拒绝（"已经是自然参数域，无需反修剪"），不返回
   一份"看起来成功"的同一张面。
3. **重建自然域面**：`BRepBuilderAPI_MakeFace(bspline, 1e-7)`；面若有
   `TopLoc_Location`，用 `Moved(location)` 还原到世界坐标。重建面先过
   `BRepCheck_Analyzer`，面积必须为正。
4. **单面替换**：`BRepTools_ReShape::Replace(oldFace, newFace)` 后
   `Apply(shape)`。其它面的 TShape 原样保留（这是"其它面/逐面颜色不变"的
   结构保证，不只是数值相等）。
5. **尽量缝合**：`BRepBuilderAPI_Sewing(tolerance)` 对整体再缝一次。缝合结果
   只有在"面数不变 + 其它面面积序列逐位不变"时才采用；否则退回 ReShape
   结果（保面序），`sewApplied=false`。自然域超出原修剪边界时，接不上的边
   成为自由边 → `closed=false` + `freeEdgeCount>0`，这是反修剪的几何事实，
   **不是失败**。单张封闭壳会提升为 Solid（`solid=true`），其余保持壳。
6. **结果校验**：`BRepCheck_Analyzer` 无效 → 422 拒绝；BRep 文本写-读往返
   面数/面积不一致 → 拒绝。任何失败都**不返回半成品**。

### 2.3 明确拒绝（不伪造"已恢复"）

| 情况 | 结果 |
|---|---|
| 面号越界 | 400 `sidecar-invalid-parameter`，消息含"共 N 张面，0 基" |
| 底层曲面非 B 样条（平面/圆柱/圆锥/球面/圆环/拉伸/旋转/偏移） | 422 `sidecar-operation-failed`，消息给出 OCCT 曲面类型与"自然参数域无界"原因 |
| 该面已经是自然参数域（未修剪） | 422，消息"无需反修剪；未写回任何结果" |
| 自然域面无效 / 面积非正 | 422，不返回结果 |
| 结果 `BRepCheck_Analyzer` 无效 | 422，不返回结果 |
| 无 native binary / 旧构建未声明 `untrimBrepFace` | HTTP 503 / 客户端 `sidecar-capability-missing`，命令禁用并显示原文原因 |

## 3. 客户端 / UI / AI

### 3.1 选择与命令

- 命令 id：`cad3d.surface.untrim-face`，标题「反修剪面…」，曲面页「曲面编辑」组。
- 选择计划 `SURFACE_POLY_UNTRI_M_SELECTION`：`poly-face`（面）子对象档，
  必须进入子对象模式。
- 动作层校验（可操作错误）：
  - 没选面 → "先选中多重曲面的 1 张面（子对象模式 · 面）再反修剪。"
  - 多张面 → "一次只处理 1 张面（当前选了 N 张）；请只保留一张面…"
  - 多个对象 / 还选了边 / 对象已删除 / 对象不是 polysurface / 无面拓扑 /
    面号越界 → 各自一句可操作原因。
- 原生计算成功 → `recapturePolySurface(object.id, snapshot)` 写回同一个对象
  （一条 undo），保留样式/来源/逐面颜色；通知带"目标面面积 a → b、壳封闭/
  开放（N 条自由边）、总面积"。

### 3.2 AI 工具

`cad.untrim_surface_face`：

```jsonc
{ "objectId": "sf-12", "faceIndex": 0 }
```

- 面号来自 `cad.get_polysurface` 的 `faces[].index`（0 基）；
- 能力判据与命令层同一句 `surfacePolyUntrimReason`，未握手时返回原文原因；
- 写回走同一个 `recapturePolySurface`（一条 undo），返回新面数、面积、
  `previousFaceArea`/`newFaceArea`、`closed`/`freeEdgeCount`。

## 4. 如实限制

1. **只支持 B 样条面**：解析面（平面/圆柱/球面…）的自然参数域无限或周期，
   无法用"自然域"定义一张有限未修剪面；本批明确拒绝，不做解析近似。
   需要对解析面"去修剪"，当前应走「恢复修剪…」（文档级）或先重建为 B 样条面。
2. **壳可能开放**：自然域面通常比修剪面大，超出相邻面的部分接不上；结果是
   一张更大的面 + 其它面不变，`closed=false`。本批**不**尝试延伸/修剪相邻面
   来重新封闭（那会改动其它面，违反"其它面不变"）。`freeEdgeCount` 如实返回。
3. **实体可能降为壳**：若原对象是实体且单面替换后仍只剩一张封闭壳，会提升回
   Solid；多壳（带空腔）结构保持壳，`solid=false`，不伪造体积。
4. **面序保持优先**：若缝合改变其它面的顺序（逐面颜色按面号存储会串色），
   退回单面替换结果并标 `sewApplied=false`；不为了让缝合生效而牺牲颜色正确性。
5. **不新增 editHistory op**：本批不扩 `GeoPolySurfaceEditStep` 契约；溯源仍靠
   `sources`/既有 `editHistory`。重启后 `brepBase64` 是唯一几何真值。
6. 面号跨内核的稳定性依赖文档 BRep 的 `TopExp_Explorer` 面序（与 P261
   ExtractSrf / P266 Split 同一个约定）；文档被外部改写后应先用
   「重建多重曲面…」刷新再选面。

## 5. 验收与回归

- 真机验收：`docs/ui-mockups/real/p307-acceptance.mjs` → **72/72 PASS**
  （真 sidecar + wasm 文档内核 + Playwright；日志 `p307-verify-log.txt`）。
  覆盖：无 native 503/禁用、能力表 native/wasm 两侧、夹具 2 面 B-Rep、
  HTTP 修剪面 200 与其它面不变、平面面 422、二次反修剪 422、参数 400/404、
  native kernel 直调、真实鼠标点面 → 写回同一个对象（一条 undo）、
  逐面颜色/样式不变、无面选择（面选择阶段）/多面选择（可操作错误）、
  undo 恢复、0 pageerror / 0 非预期 console error / 0 原生 dialog。
- 与 P305/P306 共存（main a055d235 + feat-p306 合并后）：
  - P305 BlendEdge/Surface Blend 真机 **66/66 PASS**；
  - P306 MatchSrf 真机 **59/59 PASS**；
  - 三条 native 扩展的 sidecar RPC 同进程可用（`untrimBrepFace` +
    `blendBrepEdges`/`blendBrepSurfaces` + `matchSurface`），能力表分别绑定
    `brepUntrim` / `brepBlend`+`surfaceBlend` / `surfaceMatch`；
  - 工具手册/index **192 工具**；客户端工具表 **106 条**；ribbon 命令 **216 条**
    （P305 移除 2 条 STL 入口 + P306 新增 match + P307 保留 untrim-face）。
- 回归（本批实测）：p257 **77/77 PASS**、p290 **67/67 PASS**、
  p296 **114/114 PASS**、p235 **73/73 PASS**。
- 构建闸门：`pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`、
  `pnpm run check:ai-tools` 全 0。
