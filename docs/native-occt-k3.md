# 原生 OCCT K3：控制网 / 未修剪面与最小 `SolidKernel`

> 状态：**K3 最小接入已实现**（分支 `feat-native-control`，基于 main
> `c323a72d`）。真机验证用 K2 构建的 sidecar（OCCT 7.9.1，`/tmp`），
> 无 binary 的机器上真机测试**明确 skipped**。完整 `SolidKernel` 仍未绑定，
> 本文逐项写清哪些方法可用、哪些拒绝、为什么这样切。

- 新增适配：`packages/bio-occt-native/src/kernel.ts`（`NativeOcctKernel`）
- 契约扩展：`bio-solid` 的 `GeoSurfaceControlNetKernel` / `GeoSurfaceControlNet`
  / `GeoUntrimmedFace`（仅 native 实现）
- 工厂：`examples/bio-demo-web/src/solid-native.ts` 的
  `NativeOcctKernelFactory.create()`（K3 起返回最小内核，不再一律
  `geometry-native-unavailable`）
- 前置：K2 的 [native-occt-sidecar.md](native-occt-sidecar.md)（协议、构建、
  许可）与 ADR-0054（wasm 优先、native 按需）

---

## 1. 交付范围

| 能力 | K3 | 说明 |
|---|---|---|
| sidecar 握手 / session / status | ✅ | 沿用 K2 传输；K3 把 status 映射进 `SolidKernelStatus` |
| `SolidKernel.capabilities` | ✅ | 从握手逐项推导，不写死 |
| `SolidKernel.close()` | ✅ | dispose session + 关进程，幂等 |
| B 样条控制网建 / 读 / 改 | ✅ | `createGeoBsplineSurface` / `readGeoSurfaceControlNet` / `setGeoSurfacePole` |
| 未修剪面重建 + 网格化 | ✅ | `untrimGeoSurface`（自然参数域；见 §4 的边界） |
| body 构造 / 布尔 / 变换 / 网格 / 查询 / IO / dispose | ❌ | 全部明确拒绝（`solid-kernel-unavailable`），不假成功 |
| 曲线（`GeoCurveKernel`） | ❌ | 未绑定；wasm 后端可用 |
| 曲面构造（拉伸/旋转/放样/扫掠/patch） | ❌ | 未绑定；控制网是**另一种**曲面入口 |
| B-rep 编辑（圆角/抽壳/修剪/缝合…） | ❌ | 未绑定；`brep` 能力 false |
| STEP/IGES/BREP 导入导出 | ❌ | sidecar 构建关掉了 DataExchange；`brepImport=false` |
| 修剪历史 / 曲面混合 | ❌ | 未绑定；能力表 false |

一句话：K3 交付的是**最小可用内核**，不是"完整 SolidKernel"。它的价值在
控制网与未修剪面这条原生专有链路，不在替换 wasm 的通用建模面。

---

## 2. 能力表（native 实际值）

`NativeOcctKernel.capabilities` 由握手推导；在 K2 binary 上实测：

| 项 | 值 | 依据 |
|---|---|---|
| `backend` | `native` | 工厂 |
| `occtVersion` | `occt@7.9.1` | 握手 `occtVersion` |
| `curve` | false | 没有 `GeoCurveKernel` 方法 |
| `surface` | false | 没有拉伸/旋转/放样/扫掠/patch |
| `brep` | false | 没有 `GeoBrepKernel` |
| `surfaceControlNet` | true | `createBsplineSurface && readSurfaceControlNet && setSurfacePole` |
| `trimHistory` | false | 未绑定 |
| `untrim` | true | `rebuildFace`（限定语义，见 §4） |
| `surfaceBlend` | false | 未绑定 |
| `surfaceFillet` | false | 未绑定（FilletSrf） |
| `surfaceMatch` | false | 未绑定（MatchSrf） |
| `surfaceNetwork` | false | 未绑定（NetworkSrf） |

P262 另外在客户端补了 `meshToBrep`（三角网格 → 多面 B-Rep）：它是
`NativeOcctKernel` 的 native-only 方法，**不在** `KernelCapabilities` / `SolidKernel`
契约里，能力由握手的 `capabilities.meshToBrep` 单独协商。见
[p262-mesh-to-nurbs.md](p262-mesh-to-nurbs.md)。

**为什么基础三项是 false**：K1 的 native 骨架曾把 `curve/surface/brep` 写死
true，表示"原生后端必须补上的契约承诺"。K3 没有补这些方法，继续报 true 会
让能力闸门放行一个没有对应实现的后端。现在 `nativeKernelCapabilities()` 的
每个能力项都由绑定方显式传入，默认 false；等 K4 真正绑上曲线/曲面/B-rep 时
再逐项打开。能力表**只陈述当前构建已实现的东西**。

wasm 的能力表不变（基础三项 true、native-only 四项 false）。

---

## 3. 用法

```ts
import { NativeOcctKernelFactory } from './solid-native.ts'

const factory = new NativeOcctKernelFactory({
  binPath: '/opt/bio-occt/bin/bio-occt-sidecar',
  // 可选：sidecarOptions: { timeoutMs: 30_000, startupTimeoutMs: 15_000 }
})

const kernel = await factory.create() // 启动 + 握手 + createSession
if (!kernel.capabilities.surfaceControlNet) throw new Error('该 sidecar 未绑定控制网')
if (!kernel.capabilities.untrim) throw new Error('该 sidecar 未绑定未修剪面')

const net = await kernel.createGeoBsplineSurface({
  poles: [
    [[0, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0]],
  ],
})
const read = await kernel.readGeoSurfaceControlNet(net.surfaceId)
const changed = await kernel.setGeoSurfacePole(net.surfaceId, { u: 1, v: 1, point: [1, 1, 2] })
const face = await kernel.untrimGeoSurface(net.surfaceId, {
  tolerance: 1e-6,
  tessellation: { lod: 'medium' }, // chord → sidecar deflection
})
// face.mesh: Float32Array/Uint32Array；face.area 来自 GProp 精确积分
await kernel.close()
```

`NativeOcctKernel` 同时实现：

- `SolidKernel`：`version` / `capabilities` / `status` / `close` 可用；
- `GeoSurfaceControlNetKernel`：控制网建/读/改 + 未修剪面。

调用方**先查能力表**再调用；不要把 `NativeOcctKernel` 传给只认完整
`SolidKernel` 的装配代码（如 demo 的 `SolidKernelClient` 服务层）。

`selectGeometryKernel()` 的 `auto` 仍不会选 K3 最小内核：sidecar 握手
`capabilities.solidKernel=false`，探测结果 `contract='minimal'`，`auto` 继续
用 wasm 并把原因写进 `reason`；只有显式 `BIO_GEOMETRY_RUNTIME=native` 才会
拿到 `NativeOcctKernelFactory.create()` 的最小内核。

曲面与面句柄都在 session 内：sidecar 没有单曲面释放方法，统一由
`kernel.close()` 释放 session/进程；不要依赖 GC 或进程退出时机做资源管理。

---

## 4. 未修剪面（untrim）的准确边界

`untrimGeoSurface(surfaceId)` 的语义是：

> 取一张**未修剪的 B 样条曲面**，按它的自然参数域用
> `BRepBuilderAPI_MakeFace(surface, tol)` 重建面，并网格化。

它**不是**"撤销一次 trim"：

- 不接收 trimmed face / trim 历史；
- 不能恢复"已被裁掉的参数区域"（sidecar 不保存 trim 边界）；
- 文档层的撤销修剪仍是 P244 的"删除 trim 对象"路径，不经过本方法。

因此 `capabilities.untrim = true` 只表示这条"曲面 → 未修剪面"的链路可用。
如果调用方需要真正的反修剪（从 trimmed B-Rep 恢复区域），K3 不支持，应继续
使用 wasm 的文档层恢复或等 K4 的 B-Rep 历史绑定。

`tessellation` 只映射 `chord`（sidecar 的 deflection）；`angle` 被忽略
（sidecar 固定 0.5 rad）。`area` 来自 GProp 积分，不受网格影响。

---

## 5. 仍拒绝的 `SolidKernel` 方法

| 方法 | 错误码 | 原因 |
|---|---|---|
| `create(spec)` | `solid-kernel-unavailable` | sidecar 只做箱/球**网格化**，不注册 `SolidKernel` body；柱/锥也没有绑定 |
| `boolean(op, a, b)` | `solid-kernel-unavailable` | 无 B-Rep 布尔 |
| `transform(spec)` | `solid-kernel-unavailable` | 无变换/重建 body |
| `tessellate(bodyId)` | `solid-kernel-unavailable` | 没有 body 可网格化；面网格走 `untrimGeoSurface` |
| `query(bodyId, q)` | `solid-kernel-unavailable` | 无 body 查询/射线 |
| `import(format, bytes)` | `solid-kernel-unavailable` | sidecar 未开 DataExchange |
| `export(bodyId, format)` | `solid-kernel-unavailable` | 同上 |
| `dispose(bodyId)` | `solid-kernel-unavailable` | 本内核没有 body；session/进程由 `close()` 释放 |

错误 message 会列出 K3 已绑定的能力并指向 wasm 后端；`field` 是对应方法名，
HTTP 层可直接 503。没有"返回默认值/空网格/成功"的分支。

---

## 6. 错误映射

`NativeOcctKernel` 把传输层错误翻译成契约错误，调用方按 `code` 分支：

| sidecar code | 契约 code | HTTP |
|---|---|---|
| `sidecar-invalid-parameter` | `solid-invalid-parameter` | 400 |
| `sidecar-shape-not-found` | `solid-body-not-found` | 404 |
| `sidecar-session-not-found` / `sidecar-handshake-required` | `solid-kernel-unavailable` | 503 |
| `sidecar-crashed` | `solid-kernel-crashed` | 503 |
| `sidecar-timeout` | `solid-timeout` | 503 |
| `sidecar-limit-exceeded` / `operation-failed` / `internal-error` / `protocol-invalid` | `solid-operation-failed` | 422 |
| `sidecar-missing` / `sidecar-start-failed` | `geometry-native-unavailable` | 503 |

启动/session 失败由工厂统一收敛成 `geometry-native-unavailable`，**不回退
wasm**（与 K1/K2 的选择语义一致）。

---

## 7. `status()` 字段口径

| 字段 | native 值 |
|---|---|
| `version` | `occt@<握手版本>` |
| `wasmBytes` | `0`（native 没有 wasm 模块；字段是契约必填，用 0 明示） |
| `memory.heapBytes` | `0`（原生内核不跑 JS 堆） |
| `memory.rssBytes` | sidecar 进程 RSS（Linux `/proc/<pid>/status`；读不到为 0） |
| `bodies` / `bodyIds` | `0` / `[]`（本内核没有 body） |
| `loadMs` | 启动 + 握手 + createSession 耗时 |
| `uptimeMs` / `sessions` / `shapes` | 来自 sidecar `status` |
| `surfaces` / `faces` | 本内核见过/重建过的曲面/面计数 |

---

## 8. 测试

无 binary（默认）：

```bash
node --test packages/bio-occt-native/src/*.test.ts
```

- 传输/协议测试照旧；
- `kernel.test.ts` 用内存传输替身覆盖：能力推导、status 映射、控制网、
  untrim、未绑定方法拒绝、错误映射、关闭幂等；
- `kernel.integration.test.ts` 与 factory 真机用例打印
  **`﹣ … (skipped) # 未设置 BIO_OCCT_NATIVE_BIN…`**，摘要计 skipped，
  不是"跳过即通过"。

有 binary：

```bash
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/kernel.integration.test.ts
```

真机 4 条全过（本项目实测）：capabilities、status、控制网读改 + 未修剪面、
未绑定方法拒绝。另在 `examples/bio-demo-web/src/solid-native.test.ts` 有一条
工厂真机用例（有 binary 才跑）。

---

## 9. K4 待办（明确不在 K3）

1. body 构造（箱/球/柱/锥）、布尔、变换、质量属性/惯性矩、射线查询；
2. 曲线/曲面构造（`GeoCurveKernel` / `GeoSurfaceKernel`）与 B-Rep 编辑；
3. 真正的 untrim（trimmed face + 历史）与 `trimHistory`；
4. STEP/IGES/BREP IO（重新打开 DataExchange，体积/许可再评估）；
5. 大装配/并行（TBB）与内存预算；session 持久化/回收；
6. 把 K3 的最小内核接进 demo 服务层需要先补 `SolidKernelClient` 形状的
   曲线/曲面/B-rep —— 那之前 demo 的 `/api/solid/*` 继续走 wasm。
