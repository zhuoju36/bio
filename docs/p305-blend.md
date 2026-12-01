# P305 BlendEdge 与 Surface Blend（native OCCT）

> 状态：**落地**（2026-12-01）。sidecar 新增真实方法
> `blendBrepEdges`（BlendEdge：变半径 / 两端不同 / G1·G2）与
> `blendBrepSurfaces`（Surface Blend：两条开放边界边之间的 G0/G1 过渡面）；
> Node 客户端、HTTP、能力表、曲面功能区命令、AI 工具与手册同步完成。
> 前置：[p269-polysurface-fillet.md](p269-polysurface-fillet.md)（FilletEdge 的
> 边选择/快照/写回契约）、[p274-network-surface.md](p274-network-surface.md)。
> 验收：`docs/ui-mockups/real/p305-acceptance.mjs`（**66/66**，0 pageerror /
> 0 非预期 HTTP 错误 / 0 原生 dialog）。
> 回归：p269 **67/67**、p290 **67/67**、p296、p235。

## 1. 本机 OCCT 能力确认（先查后写）

本机 `/tmp/occt/install` 为 **OCCT 7.9.1**（`Standard_Version.hxx`：
`OCC_VERSION_COMPLETE "7.9.1"`），最小构建包含 ModelingAlgorithms，头文件与
库都可用于本次实现：

| 类 | 头文件 | 用途 |
|---|---|---|
| `BRepFilletAPI_MakeFillet` | `BRepFilletAPI_MakeFillet.hxx` | 边圆角/混接：`SetContinuity`、`Add(radius, edge)`、`Add(R1,R2,edge)`、`Add(TColgp_Array1OfPnt2d, edge)` |
| `ChFi3d_FilBuilder` / `ChFi3d_Builder` | 库内（`TKFillet`） | `BRepFilletAPI` 的内部 builder；`SetContinuity(InternalContinuity, AngularTolerance)` 的默认角容差是 0.01 rad |
| `BRepOffsetAPI_MakeFilling` | `BRepOffsetAPI_MakeFilling.hxx` | 面混接：N 边填充，`Add(edge, support, GeomAbs_G0/G1/G2, IsBound)`，`G0Error()/G1Error()/G2Error()` |
| `BRepBuilderAPI_Sewing` | 已用于 P262/P274 | 混接面与输入形状缝合；闭合单壳用 `BRepBuilderAPI_MakeSolid` 提升 |
| `BRepFill_Filling` / `BRepFill_CurveConstraint` | `BRepFill_*.hxx` | MakeFilling 的底层实现（本批不直接使用） |

`BRepBlend_*` 与 `GeomFill_*` 也在最小构建里，但它们是 MakeFillet/MakeFilling
**内部**的 walking/approximation 组件：直接实例化需要自己维护
`BRepBlend_Line`、约束与逼近，几何可行性和失败恢复都由调用方负责。本批不
绕过上层 API 自己拼内部类，避免"看起来能跑、实际不可靠"的假实现。

## 2. 能力表与路由

| 层 | 结果 |
|---|---|
| sidecar 握手 | `blendBrepEdges: true`、`blendBrepSurfaces: true`（加法能力项，协议版本仍为 1） |
| Node 客户端 | `NativeOcctSidecar.blendBrepEdges` / `blendBrepSurfaces`；`NativeOcctKernel` 的同名方法；结果严格校验 |
| 能力表 | `nativeKernelCapabilities.brepBlend` / `.surfaceBlend` 由握手推导；wasm 能力表恒 false |
| HTTP | `POST /api/native/brep/blend-edges`、`POST /api/native/brep/blend-surfaces`；`GET /api/native/brep/status` 增加 `brepBlend` / `surfaceBlend` |
| UI | `cad3d.surface.blend-edge`（边混接…）、`cad3d.surface.blend`（混接曲面…）按原生能力启用；对话框 + 预览成功才写回（一条 undo） |
| AI | `cad.blend_polysurface_edges`、`cad.blend_polysurface_surfaces` |
| 文档 | `docs/p269-polysurface-fillet.md` 的限制条目更新；`docs/ai-tools/cad-geometry.md` 与 `docs/ai-tools/index.md` 同步 |

无 binary / 旧构建：status 显式回 `brepBlend:false` / `surfaceBlend:false`，
两个 POST 都 503 `geometry-native-unavailable`。客户端先查能力，不把未知方法
发给旧 sidecar。

## 3. BlendEdge（`blendBrepEdges`）

### 3.1 请求

```jsonc
{
  "sessionId": "session-1",
  "bytesBase64": "<OCCT BREP 文本的 base64>",
  // 三种选择方式恰好一个（与 P269 同口径）：
  "edgeIndices": [0, 2],
  "edgeSelectors": [{ "points": [[0,0,0],[0,0,0.5],[0,0,1]], "tolerance": 0.002 }],
  "selectAll": true,

  "continuity": "G1",                 // G1（缺省）/ G2
  // 半径规律恰好一个：
  "radius": 0.05,                     // 常量
  "radiusLaw": { "type": "two-radii", "startRadius": 0.02, "endRadius": 0.05 },
  // 或
  "radiusLaw": {
    "type": "variable",
    "points": [{ "t": 0, "radius": 0.02 }, { "t": 0.5, "radius": 0.05 }, { "t": 1, "radius": 0.02 }]
  },

  "angularTolerance": 0.01,           // 可选，G1 相切判定角容差（rad）
  "deflection": 0.01                  // 可选，结果网格弦高
}
```

三条半径规律都映射到真实重载：

| 模式 | OCCT 调用 | 约束 |
|---|---|---|
| `constant` | `Add(radius, edge)` | radius ∈ (0, 1000] m |
| `two-radii` | `Add(R1, R2, edge)` | 只对**有两个不同端点**的边有效；闭合边提前拒绝 |
| `variable` | `Add(TColgp_Array1OfPnt2d, edge)` | 2–64 个点，t 严格递增、首 0 末 1、半径 > 0 |

### 3.2 G1 / G2 的真实含义（重要）

`continuity` 映射为 `SetContinuity(GeomAbs_C1/C2, angularTolerance)`：

- **G1**：fillet 曲面内部 C1（默认）；圆角横截面本身与两张支撑面相切。
- **G2**：fillet 曲面内部 C2。**它不承诺圆角面与支撑面的曲率连续**——OCCT
  的 `BRepFilletAPI_MakeFillet` 没有到支撑面的 G2 约束接口。UI/AI 文档都按
  这个口径写，不把"内部 C2"说成"到支撑面 G2"。
- `C0` / `G3` / `CN` **明确拒绝**（400 `sidecar-invalid-parameter`），不静默
  降级：C0 不是混接，G3 本批没有能力验证。

### 3.3 失败语义

- 开放边界边（相邻面 1 张）/ 接缝/非流形边（相邻面 != 2）：进 OCCT 前拒绝，
  说明相邻面数量；
- 闭合边 + `two-radii`：提前拒绝并建议常量或变半径（首末同半径）；
- 变半径控制点不覆盖 [0,1] / t 不递增 / 半径非正：参数错误；
- 半径过大、相邻圆角互相吞并、`SetContinuity(C2)` 不可行：`MakeFillet`
  未完成 → 返回失败轮廓/顶点数原文，**不返回半成品**；
- 结果 `BRepCheck_Analyzer` 无效：明确失败，不交给文档层。

### 3.4 实测（1 m 盒体，单棱文档边）

| 请求 | 结果 |
|---|---|
| 常量 R0.1 / G1 | 7 面、面积 5.9528 m²、体积 0.99785 m³、valid |
| 两端 0.02→0.05 / G1 | 7 面、面积 5.9844 m²、体积 0.99972 m³ |
| 变半径（0:0.02, 0.5:0.05, 1:0.02）/ G2 | 7 面、面积 5.9840 m²、体积 0.99969 m³ |
| G3 | 400，原文说明只支持 G1/G2 |

## 4. Surface Blend（`blendBrepSurfaces`）

### 4.1 请求

```jsonc
{
  "sessionId": "session-1",
  "bytesBase64": "<OCCT BREP 文本的 base64>",
  "edgeIndices": [1, 5],             // 恰好 2 条；或 edgeSelectors（恰好 2 个）
  "continuity": "G0",                // G0 / G1；G2 明确拒绝
  "output": "shell",                 // shell（缺省，缝合）/ face（只返回混接面）
  "tolerance": 0.0001,               // 可选，边界/缝合容差 (0,1] m
  "deflection": 0.01
}
```

### 4.2 算法与真实约束

1. 两条选中边必须都是**开放边界边**（相邻面恰好 1 张）。相邻面 2 张的实体
   棱"切到哪张面"没有唯一解，明确拒绝并提示改用 BlendEdge。
2. 找包含这两条边的**自由边界环**（按共享顶点 BFS；顶点相同或坐标距离
   ≤ 1e-7）。两条边不在同一环 → 拒绝：面混接面必须由一整圈边界围成。
   只把两条边交给 `MakeFilling` 时，OCCT 自动补的自由边不会并进 wire，结果
   面实测 `BRepCheck` 无效——这是本批改成"整环约束"的原因。
3. 把整环所有边加成边界约束，其中两条选中边按请求的 G0/G1（G1 时带各自
   支撑面），其余边只作 C0 边界。边按边号升序加入，保证同一输入可复现。
4. `Build()` 后检查 `G0Error/G1Error`：**"完成"不等于"约束满足"**。实测
   开口盒顶面四边这种边界环，MakeFilling 返回的平面与支撑面成 90°，
   `G1Error≈π/2`；本实现按实测误差判定，G1 > **0.05 rad（≈2.9°）** 时明确
   失败并给出误差与"改用 G0"的建议，不返回"名义 G1"的面。G0 也检查边界距离
   （阈值 max(1e-3, 10×tolerance)）。
5. `output="shell"`：`BRepBuilderAPI_Sewing(shape + fill)`；恰好一张闭合壳时
   用 `BRepBuilderAPI_MakeSolid` 提升为 solid。`output="face"`：只返回混接面，
   `solid=false`、无体积。两种输出都过 `BRepCheck_Analyzer`。

### 4.3 明确不支持

- **G2 面混接**：`MakeFilling` 有 G2 约束接口，但本批没有对任意边界验证曲率
  误差，明确 400 拒绝，不把未验证的连续性交给用户；
- 相邻面 2 张的实体棱（应使用 BlendEdge）；
- 两条边不在同一自由边界环、多个开口同时填充；
- 两张互不相连的独立面之间的"桥接"（本批要求同一个壳的自由边界环）；
- 不把 Surface Blend 伪装成 FilletEdge / FilletSrf。

### 4.4 实测（V 形开口壳：2 面 / 6 条自由边界边）

| 请求 | 结果 |
|---|---|
| G1 / shell（选对边 1、5） | 3 面 solid、1 张混接面、G1 误差 **0.02296 rad**、面积 5.2520 m²、valid |
| G0 / shell | 3 面 solid、1 张混接面、面积 5.0482 m² |
| G0 / face | 1 面 shell、面积 2.4869 m²、solid=false |
| G2 | 400，原文说明本批只支持 G0/G1 |
| 共享脊边 + 自由边 | 422，原文说明开放边界/相邻面要求 |
| 开口盒顶面两条对边 G1 | 422，G1 误差 ≈ π/2，提示改用 G0（几何上不可行） |

## 5. UI / AI 工具

- 曲面页「高级编辑」组：
  - **边混接…**（`cad3d.surface.blend-edge`）：选择计划只收 `poly-edge`；
    对话框 `data-geo-dialog="surface-blend-edge"` 含连续性（G1/G2）、半径规律
    （常量/两端不同/沿边变半径，变半径用 `t:半径, …` 文本）、起点/终点半径。
    提交先原生预览，成功才 `recapturePolySurface` 写回同一个对象（一条 undo）；
    失败只显示原文、零写入、对话框保留可改参数重试。
  - **混接曲面…**（`cad3d.surface.blend`）：选择计划要求恰好 2 条 `poly-edge`；
    对话框 `data-geo-dialog="surface-blend"` 含连续性（G0/G1）与输出（壳/面）。
    动作层再判同一个对象、恰好 2 条边，失败原文零写入。
- AI 工具：`cad.blend_polysurface_edges`（radius/start+end/radiusPoints 三选一）、
  `cad.blend_polysurface_surfaces`（恰好 2 条边、G0/G1、face/shell），能力未
  握手时返回同一句阻塞原因。
- 中文手册：`docs/ai-tools/cad-geometry.md`；索引由 `pnpm run docs:ai-tools`
  重新生成（190 个工具 / 14 主题）。

## 6. 协议通道修复（本批发现的真实缺陷）

OCCT 的默认消息打印器写 `std::cout`。`MakeFilling` 在边界 wire 不完整时会打印
`WireFromList: can't find the next edge…` 警告，混进 sidecar 的 stdout 后会让
Node 客户端把整行 NDJSON 解析失败（实测 P305 开发期复现）。修复：`main.cpp`
启动时 `Message::DefaultMessenger()->RemovePrinters(STANDARD_TYPE(Message_PrinterOStream))`。
真实错误仍通过 `Standard_Failure` 异常/协议 error 返回；警告不再污染协议通道。
（这也是 Surface Blend 只给两条边时"结果无效/解析失败"的排查起点。）

## 7. 验收与回归

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
pnpm run check:ai-tools

BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p305/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p305-acceptance.mjs          # 66/66
BIO_P269_PORT=5412 BIO_OCCT_NATIVE_BIN=… \
  node docs/ui-mockups/real/p269-acceptance.mjs          # 67/67
BIO_P290_PORT=5413 node docs/ui-mockups/real/p290-acceptance.mjs  # 67/67
BIO_P296_PORT=5414 node docs/ui-mockups/real/p296-acceptance.mjs
BIO_P235_PORT=5415 node docs/ui-mockups/real/p235-acceptance.mjs
```

单元/集成测试：

- `packages/bio-occt-native/src/protocol.test.ts`：BlendEdge/Surface Blend 结果的
  元数据解码与畸形结果拒绝；
- `packages/bio-occt-native/src/native.integration.test.ts`：真机 BlendEdge 三种
  半径规律 + G2、Surface Blend G1 缝合 / G0 面 / G2 拒绝（需
  `BIO_OCCT_NATIVE_BIN`）；
- UI/HTTP 覆盖在 p305 真机验收里（含真实鼠标点边、对话框、一条 undo、失败
  零写入）。

## 8. 限制（如实）

- **G2 只到 fillet 曲面内部 C2**，不是到支撑面的曲率连续；
- **Surface Blend 不承诺"任意两条边都能混接"**：要求同壳自由边界环上的两条
  开放边界边；G1 是否可行由 OCCT 实测误差判定（阈值 0.05 rad），不可行时
  明确失败；
- Surface Blend 的 `shell` 输出会把整环开口补满（这是"填满开口"语义），不是
  只生成一条窄过渡带；需要窄带请用 BlendEdge/FilletEdge；
- 一次调用只处理一个形状/一组边；不同边不同半径需分多次调用（每次一条
  undo）；
- 半径上限没有几何预判（由 OCCT 判定）；变半径控制点最多 64 个；
- 不接 `BRepBlend_*` 内部 walking 类、不做 G3/CN、不对 wasm 后端近似。
