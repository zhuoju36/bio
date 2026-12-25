# 原生 OCCT K3：完整 `SolidKernel` 核心 + 控制网/未修剪面

> 状态：**K3 完整核心已实现**（分支 `feat-native-kernel-main`，基于 main
> `a3e334bc`）。真机验证用 `/tmp` 重建的 sidecar（OCCT 7.9.1），无 binary 的
> 机器上真机测试与验收项**明确 skipped**，不冒充通过。
>
> 一句话：原生 sidecar 已绑定 `SolidKernel` 的**核心 body 契约**——建体
> （箱/球/柱/锥）、布尔、变换、网格化、查询、BREP/STL IO、dispose；控制网与
> 未修剪面继续可用。STEP/IGES 因最小构建未编 DataExchange 而**明确 false**；
> 曲线/曲面构造/B-rep 编辑等扩展仍不绑定。

- 适配：`packages/bio-occt-native/src/kernel.ts`（`NativeOcctKernel`）
- sidecar：`native/occt-sidecar/**`（OCCT 7.9.1，最小构建）
- 工厂：`examples/bio-demo-web/src/solid-native.ts` 的
  `NativeOcctKernelFactory.create()`
- 前置：K2 的 [native-occt-sidecar.md](native-occt-sidecar.md)（协议、构建、
  许可）与 ADR-0054（wasm 优先、native 按需）
- 实测报告：[p263-native-solid-kernel.md](archive/deliveries/p263-native-solid-kernel.md)
- 验收：`docs/ui-mockups/real/p263-acceptance.mjs`

---

## 1. 交付范围

| 能力 | K3 | 说明 |
|---|---|---|
| sidecar 握手 / session / status | ✅ | 沿用 K2 传输；status 映射进 `SolidKernelStatus` |
| `SolidKernel.create` | ✅ | box / sphere / cylinder / cone；`position` 建后平移 |
| `SolidKernel.boolean` | ✅ | union / cut / common；新建 body，输入保留 |
| `SolidKernel.transform` | ✅ | 缩放 → 旋转 → 平移；bodyId 不变 |
| `SolidKernel.tessellate` | ✅ | 网格 + 12 条箱棱等真实 B-Rep 边折线 |
| `SolidKernel.query` | ✅ | mass（含可选惯性）/ bbox / valid / ray |
| `SolidKernel.import` | ✅（brep） | `BRepTools::Read`；STEP/IGES 明确拒绝 |
| `SolidKernel.export` | ✅（brep / stl） | BREP 文本 + 二进制 STL；STEP/IGES 明确拒绝 |
| `SolidKernel.dispose` | ✅ | 只释放该 body；不存在返回 `false` |
| `SolidKernel.close` | ✅ | dispose session + 关进程，幂等 |
| 控制网建 / 读 / 改 | ✅ | `createGeoBsplineSurface` / `readGeoSurfaceControlNet` / `setGeoSurfacePole` |
| 未修剪面重建 + 网格化 | ✅ | `untrimGeoSurface`（自然参数域；语义同 K3 早期） |
| 曲线（`GeoCurveKernel`） | ❌ | 未绑定；wasm 后端可用 |
| 曲面构造（拉伸/旋转/放样/扫掠/patch） | ❌ | 未绑定；控制网是**另一种**曲面入口 |
| B-rep 编辑（圆角/抽壳/修剪/缝合…） | ⚠️ 部分 | P269 绑定**选定边倒圆角**（`filletBrepEdges`，`brepFillet`）；抽壳/修剪/缝合等仍未绑定 |
| 曲线网建面（NetworkSrf） | ✅ | P274 绑定 `networkSurface`（`surfaceNetwork`）；2 条截面放样 / 3–4 条闭环 Coons 填充，返回 B 样条面 BRep 快照 |
| STEP/IGES 导入导出 | ❌ | sidecar 最小构建关掉 DataExchange；握手逐项 false |
| 修剪历史 / 曲面混合 | ❌ | 未绑定；能力表 false |

能力表**只陈述当前构建已实现的东西**：旧 sidecar 没报 `solidKernel` 时，
`NativeOcctKernel` 的 body 方法仍以 `solid-kernel-unavailable` 明确拒绝，不会
把未知方法发出去。

---

## 2. 能力表（native 实际值）

### 2.1 `KernelCapabilities`（`bio-solid` 契约）

| 项 | 值 | 依据 |
|---|---|---|
| `backend` | `native` | 工厂 |
| `occtVersion` | `occt@7.9.1` | 握手 `occtVersion` |
| `curve` | false | 没有 `GeoCurveKernel` 方法 |
| `surface` | false | 没有拉伸/旋转/放样/扫掠/patch |
| `brep` | false | 没有 `GeoBrepKernel` |
| `surfaceControlNet` | true | `createBsplineSurface && readSurfaceControlNet && setSurfacePole` |
| `trimHistory` | false | 未绑定 |
| `untrim` | true | `rebuildFace`（限定语义，见 §6） |
| `surfaceBlend` / `surfaceFillet` / `surfaceMatch` | false | 未绑定 |
| `surfaceNetwork` | true | `networkSurface`（P274 曲线网建面） |

**为什么 body 方法不在 `KernelCapabilities` 里**：这张表是"核心契约之外的
可协商功能粒度"（曲线/曲面/B-rep/控制网…）；create/boolean/tessellate 是
`SolidKernel` 的**基础方法**，它们的绑定状态由握手的 `solidKernel` 与逐方法
`body*` 项表达。把基础方法塞进扩展能力表会让 wasm 的同一张表多出没有意义的
字段。

### 2.2 sidecar 握手能力（`NativeSidecarCapabilities`）

| 项 | 值 | 说明 |
|---|---|---|
| `solidKernel` | true | 完整核心 body 契约已绑定 |
| `bodyCreate` / `bodyBoolean` / `bodyTransform` / `bodyTessellate` / `bodyQuery` / `bodyDispose` | true | 逐方法绑定 |
| `brepImport` / `brepExport` | true | `BRepTools`（ModelingData） |
| `stlExport` | true | BRepMesh 三角化直接写二进制 STL |
| `stepImport` / `igesImport` / `stepExport` / `igesExport` | **false** | 最小构建未编 DataExchange |
| `meshToBrep` | true | P262 |
| `filletBrepEdges` | true | P269（任意 B-Rep 选定边倒圆角；`brepFillet` 能力由它推导） |
| `networkSurface` | true | P274（2–4 条曲线的曲线网建面；`surfaceNetwork` 能力由它推导） |
| 控制网/未修剪面各项 | true | K3 早期 |

旧 sidecar 缺 K3 新增项时，客户端按 false 处理（协议信封不变，
`protocolVersion` 仍为 **1**）。

---

## 3. 用法

```ts
import { NativeOcctKernelFactory } from './solid-native.ts'

const factory = new NativeOcctKernelFactory({
  binPath: '/opt/bio-occt/bin/bio-occt-sidecar',
})
const kernel = await factory.create()

const box = await kernel.create({ kind: 'box', size: [1, 2, 3] }) // V=6, A=22, F=6
const moved = await kernel.transform({
  bodyId: box.bodyId,
  scale: 2,
  translate: [10, 0, 0],
})
const union = await kernel.boolean('union', box.bodyId, moved.bodyId)
const tess = await kernel.tessellate(box.bodyId, { lod: 'coarse' })
const mass = await kernel.query(box.bodyId, { kind: 'mass', withInertia: true })
const hit = await kernel.query(box.bodyId, {
  kind: 'ray',
  ray: { origin: [-1, 1, 1.5], direction: [1, 0, 0] },
})
const brep = await kernel.export(box.bodyId, 'brep')
const restored = await kernel.import('brep', brep.bytes)
await kernel.dispose(restored.bodyId)
await kernel.close()
```

`selectGeometryKernel()` 的 `auto` 会在握手 `solidKernel=true` 时选 native；
旧 sidecar（`contract:'minimal'`）仍继续用 wasm 并把原因写进 `reason`。显式
`BIO_GEOMETRY_RUNTIME=native` 时尊重配置。

demo 的 `/api/solid/*` 服务层仍只接 wasm `SolidKernelClient` 形状；native
分支尚未接进 HTTP（见 §9），本期的 native HTTP 仍是 `/api/native/surface/*`
与 `/api/native/brep/mesh-to-nurbs`。

---

## 4. body 方法与协议

sidecar 新增 8 个 NDJSON 方法（session 内句柄 `body-N`，与 `shape-N` 分开）：

| method | params | result |
|---|---|---|
| `createBody` | `{sessionId, kind, size, position?}` | `{bodyId, faceCount, mass}` |
| `booleanBody` | `{sessionId, op, a, b}` | `{bodyId, faceCount, mass}` |
| `transformBody` | `{sessionId, bodyId, translate?, rotate?, scale?}` | `{bodyId, faceCount, mass}` |
| `tessellateBody` | `{sessionId, bodyId, deflection?, angle?}` | `{bodyId, faceCount, triangleCount, mesh, bounds, area}` |
| `queryBody` | `{sessionId, bodyId, query}` | `{kind, …}`（mass/bbox/valid/ray） |
| `disposeBody` | `{sessionId, bodyId}` | `{disposed}` |
| `importBody` | `{sessionId, format:'brep', bytesBase64}` | `{bodyId, faceCount, mass}` |
| `exportBody` | `{sessionId, bodyId, format:'brep'|'stl'}` | `{bytesBase64, byteLength, filename}` |

`mass` 字段：`volume` / `area`（GProp 精确积分，不受网格影响）、`centroid`、
`bounds`；`query.mass` 的 `withInertia=true` 时附 9 个数（相对质心的 3×3，
行主序，kg·m²，密度按 1）。

`tessellateBody` 的 `mesh.edges` 是真实 B-Rep 边折线（世界坐标、米）与相邻面
0 基下标：箱是 12 条边。`deflection` 缺省 0.01 m，`angle` 缺省 0.5 rad；
`NativeOcctKernel.tessellate` 的 `lod` 由契约层 `resolveTessellationOptions`
解析后同时传 chord 与 angle。

---

## 5. 语义与边界

### 5.1 建体

- `size` 与契约一致：箱 `[dx,dy,dz]`、柱 `[r,h]`、锥 `[r1,r2,h]`（`r2=0`
  为尖锥）、球 `[r]`；分量必须有限，除锥的 `r2` 外必须 `> 0`。
- `position` 是**建后平移**（契约语义），不是构造原点。
- 未知 `kind`、缺分量、非正尺寸都在客户端/契约层拒绝为
  `solid-invalid-parameter`。

### 5.2 布尔与变换

- 布尔产生**新** body，输入保留；`a === b` 在客户端拒绝。
- 交集为空 / 被完全切除时 sidecar 返回 `sidecar-operation-failed`
  （"布尔结果为空"），不登记一个 `faceCount=0` 的 body——调用方无法从空体
  区分"合法空集"与"算错了"。
- 变换顺序固定 **缩放 → 旋转 → 平移**；`scale` 是绕原点的均匀缩放（非均匀
  缩放需要 `GTransform`，不在本期）；`rotate.center` 可指定旋转中心。
- 变换就地替换 body（bodyId 不变）。

### 5.3 查询

- `mass`：体积/面积/质心/包围盒；`withInertia` 才计算惯性矩阵。
- `bbox`：`BRepBndLib::AddOptimal` 的紧包围盒。
- `valid`：`BRepCheck_Analyzer` 的结论，不是"没抛异常"。
- `ray`：`IntCurvesFace_ShapeIntersector`，只取参数 `>= 0` 的朝前命中；
  `distance` 是沿归一化方向的米数。未命中返回 `hit: null`。

### 5.4 IO

- **BREP**：`BRepTools::Write/Read`，VERSION_1（与 wasm 侧旧 OCCT 可互读）。
- **STL**：二进制（80 B 头 + uint32 三角形数 + 50 B/三角），由 BRepMesh
  三角化直接写，不依赖 DataExchange 的 `StlAPI_Writer`。
- **STEP/IGES**：sidecar 最小构建没有编 DataExchange（见 K2 构建脚本），
  握手逐项 false，`import/export` 返回 `solid-unsupported-format`（HTTP 400），
  不会假装成功，也不会让调用方误以为是文件坏了。

---

## 6. 未修剪面（untrim）的准确边界

`untrimGeoSurface(surfaceId)` 的语义仍是：

> 取一张**未修剪的 B 样条曲面**，按它的自然参数域用
> `BRepBuilderAPI_MakeFace(surface, tol)` 重建面，并网格化。

它**不是**"撤销一次 trim"：不接收 trimmed face / trim 历史，不能恢复已裁掉
的参数区域。文档层的撤销修剪仍走 P244 的"删除 trim 对象"路径。

`tessellation` 只映射 `chord`（sidecar deflection）；`angle` 由固定 0.5 rad
兜底。`area` 来自 GProp 积分，不受网格影响。

---

## 7. 错误映射

`NativeOcctKernel` 把传输层错误翻译成契约错误：

| sidecar code | 契约 code | HTTP |
|---|---|---|
| `sidecar-invalid-parameter` | `solid-invalid-parameter` | 400 |
| `sidecar-shape-not-found` | `solid-body-not-found` | 404 |
| `sidecar-session-not-found` / `sidecar-handshake-required` / `sidecar-capability-missing` | `solid-kernel-unavailable` | 503 |
| `sidecar-crashed` | `solid-kernel-crashed` | 503 |
| `sidecar-timeout` | `solid-timeout` | 503 |
| `sidecar-limit-exceeded` / `operation-failed` / `internal-error` / `protocol-invalid` | `solid-operation-failed` | 422 |
| `sidecar-import-failed` | `solid-import-failed` | 422 |
| `sidecar-export-failed` | `solid-export-failed` | 422 |
| `sidecar-unsupported-format` | `solid-unsupported-format` | 400 |
| `sidecar-missing` / `sidecar-start-failed` | `geometry-native-unavailable` | 503 |

启动/session 失败由工厂统一收敛成 `geometry-native-unavailable`，**不回退
wasm**（与 K1/K2 的选择语义一致）。

---

## 8. `status()` 字段口径

| 字段 | native 值 |
|---|---|
| `version` | `occt@<握手版本>` |
| `wasmBytes` | `0`（native 没有 wasm 模块；字段是契约必填，用 0 明示） |
| `memory.heapBytes` | `0`（原生内核不跑 JS 堆） |
| `memory.rssBytes` | sidecar 进程 RSS（Linux `/proc/<pid>/status`；读不到为 0） |
| `bodies` / `bodyIds` | 本内核创建且未 dispose 的 body（旧 sidecar 恒 0） |
| `loadMs` | 启动 + 握手 + createSession 耗时 |
| `uptimeMs` / `sessions` / `shapes` | 来自 sidecar `status` |
| `surfaces` / `faces` | 本内核见过/重建过的曲面/面计数 |

---

## 9. 仍拒绝的方法与 K4 待办

明确拒绝（`solid-kernel-unavailable` 或格式级 400）：

- `GeoCurveKernel` 全部方法；
- 曲面构造（拉伸/旋转/放样/扫掠/patch）与 `GeoBrepKernel`（圆角/抽壳/修剪/
  缝合/偏移/加厚/截面）；
- 曲面混合 / 曲面圆角 / 曲面匹配 / 曲面网格；
- 真正的 untrim（trimmed face + 历史）与 `trimHistory`；
- STEP/IGES IO（需要重新打开 DataExchange，体积/许可再评估）。

K4 待办：

1. 曲线/曲面构造与 B-rep 编辑绑定；
2. 重新评估 DataExchange（STEP/IGES）构建与许可；
3. 把 native 完整内核接进 demo `SolidKernelClient` 形状的 `/api/solid/*`；
4. 大装配/并行（TBB）、内存预算与 session 持久化/回收；
5. 布尔/圆角的算法选项（fuzzy tolerance、glue、简化）与失败重试策略。

---

## 10. 测试

无 binary（默认）：

```bash
node --test packages/bio-occt-native/src/*.test.ts
```

- 传输/协议测试照旧；
- `kernel.test.ts` 用内存传输替身覆盖 body 能力闸门、参数校验、LOD 映射、
  import/export 格式拒绝、dispose 幂等；
- `kernel.integration.test.ts` 与 factory 真机用例打印
  **`﹣ … (skipped) # 未设置 BIO_OCCT_NATIVE_BIN…`**，摘要计 skipped。

有 binary：

```bash
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p263/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/kernel.integration.test.ts
```

真机 11 条全过：能力表、status、箱/球/柱/锥、布尔三运算、变换、网格化、
四类查询、BREP/STL IO、STEP/IGES 拒绝、dispose/畸形参数、控制网回归。
