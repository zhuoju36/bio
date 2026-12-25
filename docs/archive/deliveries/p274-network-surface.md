# P274 NetworkSrf：原生曲线网建面

> 状态：**完成（2026-11-30）**。`surfaceNetwork` 从 native-only 能力表项变成
> **原生实际绑定**：sidecar 的 `networkSurface` 方法用 OCCT `GeomFill_NSections`
> （2 条截面）与 `GeomFill_ConstrainedFilling`（3–4 条闭环 Coons 填充）生成
> B 样条面，返回 BRep/面积/valid/网格；HTTP、Node 客户端与
> `cad3d.surface.network` 命令全部走同一条链路（旧 id `cad3d.surface.network-srf`
> 保留为始终禁用的兼容入口，见 §2.4）。
> 关联：[p257-surface-advanced.md](p257-surface-advanced.md)、
> [native-occt-k3.md](../../native-occt-k3.md)、[p269-polysurface-fillet.md](p269-polysurface-fillet.md)。

## 1. 为什么不是 `GeomFill_NetworkSurface`

OCCT 7.9.1（本仓库 sidecar 的构建版本）**没有** `GeomFill_NetworkSurface`
这个类；`src/GeomFill` 与安装头文件里都不存在。可用的"按曲线生成 B 样条面"
入口是：

| 输入 | OCCT API | 结果 |
|---|---|---|
| 2 条截面 | `GeomFill_NSections`（`BSplineSurface()`） | 过两张截面的规则/放样面 |
| 3 条闭环边 | `GeomFill_ConstrainedFilling` 三 bound | Coons 三角填充面 |
| 4 条闭环边 / 2×2 曲线网 | `GeomFill_ConstrainedFilling` 四 bound | Coons 四边填充面（= 双线性曲线网面） |

因此 P274 用**正确 API** 落地，而不是伪造一个不存在的类。2×2 曲线网（两条 U
+ 两条 V）的四条边界正是 Coons 面的四条 bound，几何上与网络面一致；能力项名
仍叫 `surfaceNetwork`，与 Rhino `NetworkSrf` 的语义对齐。

## 2. 协议/HTTP/客户端

### 2.1 sidecar `networkSurface`

```json
{
  "sessionId": "session-1",
  "curves": [[[0,0,0],[1,0,0]], [[0,1,0],[1,1,0]], [[0,0,0],[0,1,0]], [[1,0,0],[1,1,0]]],
  "uCount": 2,
  "tolerance": 0.001,
  "deflection": 0.01
}
```

- `curves`：2–4 条折线（每条 2–5000 点，世界坐标/米）。连续重复点会去重；
  首尾重合的闭合曲线直接 400（用「平面面」/「按曲线修剪」）。
- `uCount`：U 方向曲线数。4 条给 2 = 2×2 曲线网；3 条给 1 或 2；2 条省略或给 2
  （两张截面放样）。分组只影响结果里的 `mode`/计数，不改变几何算法。
- `tolerance`：3/4 条曲线端点闭合容差（米，缺省 1e-3，(0,1]）。
- 返回：`shapeId, brepBase64, byteLength, faceCount, edgeCount, vertexCount,
  solid:false, valid, area, bounds, mesh, topology{solid,faceAreas,
  faceTriangleCounts,edges}, curveCount, uCurveCount, vCurveCount, mode, closed,
  surfaceType:'bspline', degreeU, degreeV`。
- BRep 字节在返回前用 `BRepTools::Read` 读回比对面数/面积，确保调用方拿到的
  快照可被 `restoreGeoBrep` 重新打开。
- 握手新增 `capabilities.networkSurface`（加法项，协议版本仍为 1；旧 sidecar
  缺省 false）。

### 2.2 HTTP `POST /api/native/surface/network`

请求体与 sidecar 同形（去掉 `sessionId`）。成功 200：

```json
{ "ok": true, "snapshot": { "brepBase64": "…", "topology": { "solid": false,
  "faces": [{ "area": 1, "triangleCount": 2 }], "edges": [] }, "mesh":
  { "positionsBase64": "…", "indicesBase64": "…", "triangleCount": 2,
  "vertexCount": 4 }, "area": 1, "valid": true, "mode": "network-2x2", … } }
```

`GET /api/native/surface/status` 新增 `surfaceNetwork`（sidecar 实际声明
`networkSurface` 才 true）。无 binary / 握手失败 / 旧构建时：

- status：200 + `available:false` + 原因原文（含 `BIO_OCCT_NATIVE_BIN`）；
- `POST /network`：503 `geometry-native-unavailable`；
- 参数形态错误：400 `native-surface-invalid`；
- 端点不接/分叉/成面无效：422 `solid-operation-failed`，message 是 sidecar
  的可操作原文（含哪条曲线、容差多少），**不返回快照**。

### 2.3 Node 客户端

```ts
const kernel = await NativeOcctKernel.open(transport)
kernel.capabilities.surfaceNetwork // 来自握手 networkSurface
const result = await kernel.buildNetworkSurface({ curves, uCount: 2 })
result.area       // GProp 精确面积
result.valid      // BRepCheck_Analyzer
result.bytes      // OCCT BREP 文本，可 restoreGeoBrep
```

`NativeOcctSidecar.networkSurface(sessionId, spec)` 是传输层方法；
`NativeOcctKernel.buildNetworkSurface(spec)` 是内核扩展方法。旧 sidecar 未声明
能力时，客户端在发请求前报 `sidecar-capability-missing` / `solid-kernel-unavailable`。

### 2.4 命令 `cad3d.surface.network`

- 选中 2–4 条**开放**曲线 → 命令可用（能力来自原生 status，不要求 wasm 内核）；
- 4 条传 `uCount:2`（2×2 曲线网）；3 条单闭环；2 条截面放样；
- 成功：把快照写成 `polysurface` 文档对象（`sources: []`，BRep 为几何真值），
  选中新对象，一条 undo；通知面积/valid/分组；
- 失败：toast 原文，文档零写入（不建残对象）；
- 无 binary：按钮禁用，`disabledReason` 带 `surfaceNetwork` 与 `native` 原文，
  不发请求、不伪造面。
- **兼容旧 id**：`cad3d.surface.network-srf`（P257 登记的占位命令）保留在
  「高级编辑」组，始终禁用并在原因里指向新入口；p257/p238 的旧断言不破。
  P274 不删除旧 id，但唯一可点入口是 `cad3d.surface.network`。

## 3. 实测数字（真机 OCCT 7.9.1）

`packages/bio-occt-native/src/native.integration.test.ts`（binary 存在时）：

| 用例 | 实测 |
|---|---|
| 2×2 曲线网（4 条 1 m 边） | mode `network-2x2`、面积 **1**、1 面、4 边、valid、degree 1×1 |
| 4 边闭环（无分组） | mode `boundary-4`、面积 **1**、valid |
| 3 边三角 | mode `boundary-3`、面积 **0.5**、valid |
| 2 条平行截面 | mode `loft-2`、面积 **2**、非闭环、valid |
| 3 条端点不接 | 422 `曲线网不闭合：curves[0] 的起点没有与任何其它曲线的端点相接…` |
| 4 条共端点（分叉） | 422 `曲线网端点分叉：… 4 个端点重合（简单闭环要求恰好 2 个）…` |
| 首尾闭合曲线 | 400 `首尾重合（闭合曲线不能作为曲线网边界）…` |

3 条三角填充的 BRep 面是矩形参数域曲面，拓扑上会带 **1 条零长度退化边**
（`edgeCount=4`）；面积/valid 不受影响。这是 Coons 三角填充的 OCCT 行为，
不是统计错误；需要严格 3 条拓扑边时应改用裁剪面（不在本方法范围）。

## 4. 能力表

| 能力项 | wasm | native | 依据 |
|---|---|---|---|
| `surfaceNetwork` | ❌ | ✅（P274） | 握手 `networkSurface` |
| `brepFillet` | ❌ | ✅（P269） | 握手 `filletBrepEdges` |
| `surfaceControlNet` | ❌ | ✅（K3） | 握手三项 |
| 其余 native-only | ❌ | 未绑定 | 能力表 false |

`/api/solid/status`（wasm 后端）中 `surfaceNetwork` 仍为 `available:false,
nativeOnly:true`：P274 没有把 wasm 伪装成支持网络面；只有切到原生 sidecar 才
放行。

## 5. 已知限制（如实）

- **没有真正的多曲线 Gordon 网络**：OCCT 7.9 没有 `GeomFill_NetworkSurface`，
  本实现支持的 2×2 / 3 边 / 4 边都是 Coons 填充；U/V 各超过 2 条的内部曲线网
  不在本方法范围（会按 4 条上限拒绝）。
- **2 条曲线是截面放样**，不是"两条交叉曲线"；交叉的 2 条曲线无法定义一张
  网络面，本方法不做猜测。
- **3 边填充有一条退化边**（见 §3），不裁剪成 3 条拓扑边。
- **不写文档的是服务端**：HTTP 只返回快照；写 `polysurface` 由客户端命令在
  成功后才做（一条 undo），预览失败不产生对象。
- **端点闭合容差是几何判定**：超过 `tolerance` 的端点按"不接"拒绝，不自动
  吸附；需要吸附时请先修曲线。

## 6. 验证

```bash
# 1) 重建 sidecar（OCCT 7.9.1 最小构建见 native/occt-sidecar/README.md）
native/occt-sidecar/scripts/build-sidecar.sh --build-dir /tmp/bio-occt-sidecar-build-p274 \
  --prefix /tmp/bio-occt-sidecar-p274

# 2) 单测 + 真机
node --test packages/bio-occt-native/src/client.test.ts
node --test packages/bio-occt-native/src/protocol.test.ts
node --test packages/bio-occt-native/src/kernel.test.ts
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p274/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts
node --test examples/bio-demo-web/src/native-surface-api.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js

# 3) 真机验收 + 回归
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p274/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p274-acceptance.mjs
node docs/ui-mockups/real/p257-acceptance.mjs
node docs/ui-mockups/real/p238-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
```

验收脚本把两段都跑：无 binary（命令禁用/503）与有 binary（真实 sidecar）。
日志写 `docs/ui-mockups/real/p274-verify-log.txt`。
