# 桌面原生 femrs sidecar：协议 v2 与 Bio 侧接口（能力对齐设计，M0/M1）

> 状态：**设计稿（M0/M1），未实现**。
> 基线：Bio `1e16c2b5`，同层仓库 fem-rs `4119d83`。
> 范围：桌面走原生 `femrs --sidecar`、最终移除桌面 WASM 的**协议与 Bio 侧对接设计**。
> 关联：[solve-backends 路线图](../roadmap-solve-backends.md)、
> [桌面部署与内存墙](../architecture/desktop-memory-strategy.md)、
> [Node sidecar（P164）](../solve-sidecar.md)。

## 0. 结论摘要

1. **TS 仍是唯一编排层。** 工况依赖图、荷载投影、截面主惯性矩投影、组合/叠加、端力
   组装、反应谱组合、溯源全部留在 `FemrsSolver`；Rust sidecar 只做**内核调用面的投影**，
   不实现 Bio 的 8 类分析逻辑。
2. 内核调用抽成 `FemrsBackend`：一个后端接收**与 `FemrsModel` 同构的操作序列（模型程序）
   + 一次求解调用**，返回与 `Femrs*Result` 同构的结果。WASM 后端在进程内直接调内核；
   原生后端把同一份模型程序经 NDJSON 发给 `femrs --sidecar`。
3. 协议 v2 = **握手能力 + 会话 + 模型程序（分块构建）+ 求解 + 结果分块拉取 + 诊断查询
   + 关闭**。结果按 **f64 小端 base64 分块**传输，不复用一行一个整包的 `AnalysisRun`。
4. `SolveBackend`（`/api/solve` 的在途/取消/409 契约）**不替换**；`FemrsBackend` 位于其内部
   的求解宿主里。桌面原生优先在求解宿主内按模型能力路由到 native / wasm，过渡期 WASM 仍在。
5. `StructSolverService` 只有**一个** `femrs` 求解器；**不**注册 native/wasm 两个 solverId。
   `supportedAnalysisTypes` / `supportedTypes` 表达"产品保证能算"，不跟随运行期后端健康状态。
   桌面 WASM 的移除以"原生对每个分析类型的完整 Bio 特性面达到 parity"为门，而不是逐模型悄悄降级。
6. 溯源增加 `backend`，`kernelVersion` 取实际执行后端；一次顶层求解只用一个后端，
   不混内核。回退必须显式记录原因，不能静默。

---

## 1. 现状与差距

### 1.1 两个都叫 sidecar 的东西，先分清

| 名称 | 代码 | 是什么 |
|---|---|---|
| **Node sidecar**（P164） | `examples/bio-demo-web/src/solve-sidecar.ts` / `solve-sidecar-runner.ts` | 求解**作业宿主**：一个 Node 子进程里跑现有 TS 求解服务（WASM 内核），NDJSON 一个请求一次求解。`SOLVE_RUNTIME=sidecar` 可选。 |
| **原生 femrs sidecar** | `packages/bio-struct-solver-femrs/src/sidecar-client.ts`、fem-rs `crates/fem-cli/src/sidecar.rs` | 原生**内核**进程：`femrs --sidecar`，常驻、NDJSON 请求/响应。**当前未接入求解路径**。 |

本文所说的"协议 v2"只指**原生 femrs sidecar**。Node sidecar 的协议继续服务"求解作业宿主"，
两者不是一套协议，也不应合并。

### 1.2 原生 v1 与 WASM 能力的实际差距

证据：`packages/bio-struct-solver-femrs/src/module.ts`（WASM 内核绑定面）、
`packages/bio-struct-solver-femrs/src/solver.ts`（Bio 实际使用面）、
`crates/fem-cli/src/sidecar.rs`（原生 v1 面）、`crates/fem-wasm/src/lib.rs`（内核导出）。
内核侧 `fem-core` 已提供多类分析入口（`analysis.rs`、`modal.rs`、`buckling.rs`、`pdelta.rs`、
`nonlinear.rs`、`arclength.rs`、`transient.rs`、`staged.rs`），**缺的是 sidecar 暴露面**，不是内核能力。

| 维度 | WASM 适配层（`solver.ts` / `module.ts`） | 原生 sidecar v1（`sidecar.rs`） |
|---|---|---|
| 分析类型 | 8 类：`linear`、`nonlinear-static`、`arc-length`、`p-delta`、`modal`、`buckling`、`time-history`、`response-spectrum`（`FEMRS_SUPPORTED_ANALYSIS_TYPES`） | 4 类：`linear`、`modal`、`buckling`、`pdelta` |
| 单元类型 | 22 种（`FEMRS_SUPPORTED_TYPES`，含共旋、塑性铰、壳/板/膜、实体、拉索、link） | 5 种：`truss`、`frame2d`、`frame3d`、`shell4`、`link`（Bio 并不使用前两种） |
| 模型接口 | 状态式 builder：`addNode` / `addFrame3D` / `setFrameLoad` / `setElementTemperature` / `setElementInitialStrain` / `addMPC` / `setNodeAxes` / `addPattern` …（见 `FemrsModel`，`module.ts:445`） | 一次性声明式 `ModelSpec`；仅节点/单元/约束/弹簧/集中质量/节点荷载；`frame3d` 无释放、无分布荷载、无密度/剪切面积/惯性积/刚臂；`shell4` 无密度/压力 |
| 结果字段 | `Femrs*Result` 含弹簧反力、端力 CSR、端位移、自动约束/自动局部基、模态参与系数等 | 仅位移/反力（线性、P-Δ）、模态频率/振型（无参与系数）、屈曲因子/振型；无端力 |
| 握手 | 无 capability 概念；`version()` | `ready` 只有 `protocolVersion=1` / `kernelVersion` / `pid` / `threads`；客户端把 `protocolVersion` 缺省当 1，**不校验** |
| 接入 | `FemrsSolver` 直接持有 `FemrsModule` | 有低层 client 与插件 status，**求解路径从未调用** |
| 编排 | 全部在 TS | 无，也不应有 |

### 1.3 结论

差距不是"在 Rust 再写 4 类分析"，而是：
- **模型操作面**要补齐到 `FemrsModel` 使用的同等 op（Bio 用不到的可不暴露）；
- **结果契约**要补齐到 `Femrs*Result` 的同等字段；
- **能力声明**要可协商，Bio 才能安全路由与回退。

v1 的声明式 `ModelSpec` 无法表达 `setFrameLoad` 这类"必须在 `addFrame3D` 之后"的有序语义，
每加一个 Bio 特性都要改 Rust schema——这是不建议继续扩展 v1 的原因。

**证据边界**：本文中"内核有"指 `fem-core`/`fem-wasm` 源码里存在对应入口；"sidecar 有"只指
`sidecar.rs` 已暴露。逐 op、逐结果字段的完整清单尚未逐项验证；下文的"应支持"是目标，
不是已实现。哪些 op/结果字段属于某个分析的**最小完整集**，需在 S1/S2 用测试钉住。

---

## 2. 目标架构

### 2.1 分层

```text
/api/solve, /api/solve/stream, /api/solve/cancel      （HTTP 契约不变）
        │
   SolveBackend（examples/bio-demo-web/src/solve-backend.ts）
        │  作业宿主：现为 worker / Node sidecar；负责在途、取消、409、超时
        │
   FemrsSolver（packages/bio-struct-solver-femrs/src/solver.ts）
        │  唯一编排：IR 校验 / 工况图 / 组合 / 端力组装 / 溯源
        │  构造「模型程序 + 求解调用」，决定后端
        ├── FemrsBackend(wasm)   → 进程内 FemModel（现有 WASM 内核）
        └── FemrsBackend(native) → femrs --sidecar（协议 v2）
```

- **`FemrsBackend` 是内核边界，不是作业边界**。它不管理 `/api/solve` 的 solveId、HTTP
  状态码、取消行、超时；这些仍是 `SolveBackend` 的职责。
- **`SolveBackend` 与 `FemrsBackend` 是嵌套关系**：前者决定"这次求解在哪个进程/宿主里跑、
  怎么取消"，后者决定"宿主里的内核调用落在 WASM 还是原生进程"。二者不合并，也不互相替换。
- `/api/solve` 的后端选择仍由 `SolveBackend` 实现与现有 `SOLVE_RUNTIME` 决定；原生只改变
  宿主内部的内核后端。

### 2.2 FemrsBackend 接口（Bio 侧建议形态）

```ts
type FemrsBackendKind = 'wasm' | 'native'

interface FemrsBackend {
  readonly kind: FemrsBackendKind
  /** 加载内核 / 握手；返回内核版本与能力声明。 */
  ensureReady(): Promise<FemrsBackendInfo>
  /** 执行「模型程序 + 求解调用」。 */
  solve(request: {
    program: FemrsModelProgram
    call: FemrsSolveCall
  }): Promise<FemrsSolveOutcome>
  /** 求解后的派生查询（当前内核有 solidStresses / tensionMembraneResults）。 */
  query?(request: FemrsQueryRequest): Promise<FemrsQueryOutcome>
  /** 释放原生子进程/模型/结果句柄。 */
  close?(): Promise<void>
}
```

- `FemrsModelProgram`：`{ kind: 'model' | 'staged'; ndf: number; ops: FemrsOp[] }`。
  `FemrsOp` 是 `FemrsModel` / `FemrsStagedModel` 方法的**逐方法投影**（见 §3.6）。
- `FemrsSolveCall`：`analysis` + 参数（重力加速度、阶数、迭代上限/容差等；见 §3.7）。
- `FemrsSolveOutcome`：与现有 `FemrsStaticResult` / `FemrsModalResult` / `FemrsBucklingResult` /
  `FemrsPDeltaResult` 等同形的结果（原生后端从协议重建）。
- WASM 实现：`#buildGeometry` 等代码不再直接持 `FemrsModel`，而是写入一个共享的
  **模型程序记录器**（与 `FemrsModel` 同名方法）；随后 `solve` 把程序喂给 WASM 内核。
  这样 `#buildGeometry`、荷载投影、工况门禁等 TS 代码基本不动。
- 原生实现：把同一程序按协议 v2 发给 sidecar，把返回的列重建成同样的结果对象。
- 现有 `#solveCase` / `#solveModal` / `#solveBuckling` / `#solvePDelta` 等内部函数需要从
  同步调用改为 `await backend.solve(...)`；`ElementEndForces` 等纯 JS 后处理不动。
  **`FemrsSolver` 的对外契约与结果形状不变。**

### 2.3 与现有 `/api/solve` 的共存方式

- `examples/bio-demo-web/src/solve-backend.ts` 的 `SolveBackend`、`SolveWorkerRegistry`、
  `SolveSidecarBackend`、`server.ts` 的 `/api/solve`、`/api/solve/stream`、`/api/solve/cancel`
  **都不改语义**。
- 现有 worker / Node sidecar 宿主的 `createSolveService`（`solve-service.ts`）在创建
  `FemrsSolver` 时注入后端配置：WASM 模块 + 可选原生 sidecar。求解宿主内按能力路由。
  对应地 `solve-worker.ts` / `solve-sidecar.ts` / `solve-worker-protocol.ts` 需允许"没有
  `femrsModule`、只有原生 sidecar"的输入（这是"移除桌面 WASM"必须改的入口）。
- **主线程工作台**的 `FemrsSolverPlugin`（`plugin.ts`）在 M1 仍以 WASM 为默认内核（用于能力
  声明、基准端点 `/api/bench` 等进程内求解）；它暴露的 `supported*` 是产品保证集（§4.3）。
  正式切换到 native-only 时，它同样改为原生后端。
- **`/api/solver/sidecar`**（`server.ts`）目前只按二进制是否存在返回 `native-sidecar` /
  `wasm-fallback`，不启动进程、不含协议握手。后续应扩展为展示协议版本、内核版本、能力摘要
  与实际选中的后端；状态标签需与 provenance 的 backend 统一（见 §6）。
- 原生进程归属：它由**求解宿主**创建。M1 建议桌面继续用 **worker 宿主**（现有默认）承载
  原生后端：worker 线程与 server 同属一个 OS 进程，原生子进程是 server 进程的直接子进程，
  取消/强制终止时 server 可按记录的 PID 兜底清理；若走 Node sidecar 宿主，则会多一层
  "Node 子进程 → 原生子进程"，强制终止时的孤儿风险更高。**这一条列为 M1 验收项，不是可选项。**

### 2.4 为什么不把 Bio 的分析逻辑搬到 Rust

| 留在 TS（`FemrsSolver`） | 投影到 Rust sidecar |
|---|---|
| 文档/IR 校验、分析类型门禁 | 内核模型操作（`add*`/`set*`/`fix*`） |
| 工况依赖图、续算链、施工阶段编排 | 内核求解入口（linear / modal / buckling / pdelta / nonlinear / …） |
| 截面主惯性矩 → `iy`/`iz` 的投影、局部轴、释放掩码 | 求解选项转发 |
| 荷载投影（自重过滤、分布荷载折算、指定位移） | 结果字段导出（含端力/参与系数/自动约束） |
| 组合/叠加、响应谱 `computeSpectrumResponse` | 无 |
| 结果对象组装、`inputHash`、provenance | 无 |

Rust 侧允许按 `analysis` 名字分派到**内核入口**（v1 已经这么做，例如 `solve_linear`/
`solve_modal`）。这就是"内核入口分发"，不是 Bio 的 8 类分析逻辑；`response-spectrum`
由 TS 用 modal 结果合成，sidecar 不提供该分析入口。

---

## 3. sidecar 协议 v2

### 3.1 传输与帧

- `stdin`/`stdout` 是协议通道，UTF-8 NDJSON：一行一个 JSON 对象；`stderr` 只放诊断。
- **客户端先发 `hello`，服务端回 `ready`**。v1 是服务端先发 `ready`；v2 改为客户端先行，
  避免在版本未协商前服务端就按新帧格式输出。旧 v1 客户端连接 v2 会等不到 `ready`，按握手
  超时失败；是否让 v2 服务端兼容 v1 见 §6。
- 服务端按收到顺序串行处理命令（模型构建期间做流式分块构建；求解期间不读下一条命令）。
  v2 不承诺同一进程内的并发求解或交错执行。
- 帧大小上限继续存在（避免对端 bug 吃满内存）；但**正常的大模型/大结果不应接近上限**：
  模型按块发送（§3.6），结果按列分块拉取（§3.7）。

### 3.2 握手与 capability

```json
// 客户端 → 服务端
{"type":"hello","protocolVersion":2,"client":"bio-struct-solver-femrs/0.1.1"}

// 服务端 → 客户端
{
  "type":"ready",
  "protocolVersion":2,
  "kernelVersion":"0.9.3",
  "pid":4321,
  "threads":8,
  "sessionId":"s-3f2a9c",
  "capabilities":{
    "analysis":["linear","modal","buckling","pdelta"],
    "elements":["frame3d","shell4","link"],
    "features":[
      "gravity","modal.participation","modal.mode-forces","modal.solver-options",
      "frame3d.releases","frame3d.udl",
      "frame3d.ramp","frame3d.offsets","frame3d.iyz","frame3d.shear-areas",
      "shell4.pressure","shell4.membrane-load","mpc","node-local-axes",
      "springs","prescribed-displacement","result.element-forces",
      "result.element-end-displacements","result.spring-forces",
      "result.auto-constrained","result.auto-local-axes"
    ],
    "limits":{"ndfMax":6,"maxOpsPerChunk":10000,"maxResultValuesPerRead":1048576}
  }
}
```

**字段语义**

- `protocolVersion`：整数主版本。客户端与服务端必须一致；不一致直接失败，不做"尽量兼容"。
- `kernelVersion`：内核 `KERNEL_VERSION`。**只用于溯源/日志/展示，不用来推断能力。**
- `threads`：进程可用并行度。**当前内核单次求解是单线程**（`fem-core` 无 rayon/线程池；
  v1 的并行来自 `batch_solve` 用 `std::thread::scope` 并行多个独立作业）。因此
  `threads` 不能解释为"单次求解会用 N 线程"。Bio 不应据此承诺加速比。
- `sessionId`：本进程生命周期的会话标识，见 §3.3。
- `capabilities.analysis`：**内核求解入口**能力，不是 Bio 的分析类型名。Bio 的
  `response-spectrum` 不在此列（它由 `modal` + `modal.participation` 组合，见 §4.1）。
- `capabilities.elements`：**Bio 元素类型 id** 语义能力（与 `FEMRS_SUPPORTED_TYPES` 同词表）；
  是给 Bio 路由/展示用的粗粒度声明。精确可执行性由 `features` 与结果能力决定。
- `capabilities.features`：跨分析/跨单元的特性位，例如释放、分布荷载、温度、初应变、
  MPC、结果字段。**能力断言以它为准**；未声明 = 不可用。
- `capabilities.limits`：`ndfMax` 等硬上限；缺省表示服务端不承诺。

**为什么用字符串标签而不是整数位掩码？** 特性数量会随内核增长（>64），位掩码需要冻结
位序并与客户端版本同时发布，读日志也不自描述。握手只发生一次，带宽不是问题。若将来
确需紧凑编码，可在同一 `capabilities` 对象内追加 `bits`（附 `capabilityRevision`），
但语义与判定仍以标签为准。**本设计默认不做位掩码**；这是 §6 的一个裁决点。

### 3.3 会话与请求标识

- 一个进程 = 一个会话；`sessionId` 用于让客户端识别"服务端是否已经重启"。
- 会话内模型句柄 `modelId`、结果句柄 `resultId` 由服务端分配，**只在当前会话有效**。
  连接断开/进程重启后旧句柄全部失效：对旧句柄的请求返回 `unknown_model` / `unknown_result`。
- 请求可带 `id`（客户端生成）用于日志与错误关联；响应原样回带。**不用于并发多路复用**
  （服务端串行处理）。不带 `id` 时错误帧仍给出 `id:null` 与错误码。
- 客户端不得通过重启服务端来"继续"一个已发出的求解；重启即新会话，需重新握手。

### 3.4 请求串行性

服务端一次只处理一个命令。其直接后果：

- 求解进行中，即使客户端再写 `cancel`，服务端也要等当前求解返回后才读到它。**因此
  v2 不在求解进行中承诺协作式取消**（见 §3.8）。
- 模型构建是多次 `model.extend`，两次扩展之间服务端会处理其他命令；但 Bio 客户端只做
  顺序构建，不依赖交错。
- 若未来内核支持按迭代检查点中断，可把求解放到工作线程并开放 `concurrency`/`cancel.cooperative`
  能力；届时才增加并发语义。

### 3.5 命令总览

| 命令（客户端 → 服务端） | 响应 | 说明 |
|---|---|---|
| `hello` | `ready` / `error` | 版本与能力协商；握手失败后服务端退出 |
| `ping` | `pong {kernelVersion}` | 存活探测 |
| `status` | `status {sessionId,kernelVersion,models,results}` | 诊断/查询（可选命令，能力声明） |
| `model.begin {ndf}` | `{type:"model", modelId}` | 申请构建中的模型，尚未可求解 |
| `model.extend {modelId,index,ops:[…]}` | `{type:"model.ack", modelId,index,applied}` | 追加一段模型操作；`index` 从 0 递增 |
| `model.commit {modelId}` | `{type:"model.committed", modelId, counts}` | 校验成功、建完；之后可求解/查询 |
| `model.release {modelId}` | `model.released` | 释放模型（含其上的结果） |
| `solve {modelId, analysis, options}` | `result.open` / `error` | 内核求解；成功返回结果句柄与列清单 |
| `result.read {resultId,column,offset,count}` | `result.data` | 分块拉取一列 |
| `result.release {resultId}` | `result.released` | 释放结果 |
| `query {modelId,fromResultId,kind}` | `result.open` | 派生查询（固体应力/张拉膜结果）；结果用同一套 `result.read` 拉取 |
| `shutdown` | `bye` | 优雅退出 |
| `cancel` | 保留 | M1 不声明能力、不发送；见 §3.8 |

v1 的 `bench` 与 `batch_solve` 不属于 Bio 求解路径：M1 不把它们纳入 v2 的核心命令面
（可保留为独立诊断命令/CLI，并在能力位中声明）；若保留批量求解，它只是"同一宿主内多个
独立求解"的执行优化，**不承担 Bio 的工况调度**（见 §7 第 10 条）。`threads` 因此只作为进程级
并行度信息；单次求解仍按单线程理解。

### 3.6 模型构建命令边界

- **操作名与参数名直接影射 `FemrsModel` 方法**（`module.ts:445`），减少 Bio 侧与 Rust 侧的
  映射分叉。线协议示例：

```json
{"type":"model.extend","modelId":"m-1","index":0,"ops":[
  {"op":"addNode","args":{"id":1,"x":0,"y":0,"z":0}},
  {"op":"addFrame3D","args":{"id":10,"n1":1,"n2":2,"e":3.0e10,"a":0.02,
    "iy":1.6e-4,"iz":8.0e-5,"j":2.0e-4,"nu":0.3,
    "releaseI":0,"releaseJ":0,"density":7850}},
  {"op":"fixNode","args":{"node":1,"comps":[0,1,2,3,4,5]}}
]}
```

- 可用的 op 至少覆盖 `FemrsModel` 的构建/修改方法（按能力分批实现）：
  - 几何：`addNode`；
  - 单元：`addFrame3D`（含释放、udl、密度、ν、剪切面积、惯性积、刚臂偏移等尾参）、
    `addFrame3DCorotational`、`addFrame3DPlastic`、`addTrussCorotational`、`addCable`、
    `addShell3`、`addShell4`、`addShell4Corotational`、`addPlate4`、`addMembrane4`、
    `addPlate3`、`addMembrane3`、`addPlate4Corotational`、`addMembrane4Corotational`、
    `addPlate3Corotational`、`addMembrane3Corotational`、`addTensionMembrane4`、`addHex8`、
    `addHex8J2`、`addHex8TL`、`addTet4`、`addLink`；
  - 单元后置：`setFrameLoad`、`setElementTemperature`、`setElementInitialStrain`、
    `setElementInitialStrain2D`、`setFrameSectionDepth`、`setShellMembraneLoad`、
    `setHex8FacePressure`、`setTet4FacePressure`、`setSolidTemperature`；
  - 约束/质量：`fixNode`、`setConstraint`、`addSpring`、`addNodalMass`、`addMPC`、
    `setNodeAxes`；
  - 荷载/时程：`addLoad`、`addPattern`、`addPatternTable`、`setGroundMotion`、
    `setGroundMotionTable`；
  - 阶段：`beginStage` 以及阶段版 `add*`（`kind:"staged"` 程序；阶段接口在 `FemrsStagedModel`）。
- **顺序即语义**：op 按数组顺序应用，`setFrameLoad` 必须在对应 `addFrame3D` 之后，
  `setElementTemperature` 必须在单元存在之后。服务端不重排。
- **分块**：`model.begin` → 多个 `model.extend`（每块 ≤ `maxOpsPerChunk`）→ `model.commit`。
  这样大模型不必塞进一个 NDJSON 行；`extend.index` 必须严格递增，乱序返回
  `model-sequence-mismatch`。
- **原子性**：在 `model.commit` 成功之前模型不可求解。任何 op 失败立即以 `error` 结束本次
  构建，`error.opIndex` / `error.op` 指向首个失败位置；该 `modelId` 作废，只能 release。
  服务端不保证回滚已应用的 op（客户端必须重建）。
- **参数校验**：未知字段、缺失必填字段、非有限数、越界值一律失败，不静默取缺省。
  op 语义与内核一致（缺省值由 Rust 内核决定，不要由 Bio 另编一套）。
- **不含 Bio 语义**：协议里没有"工况""组合""分析法"等 Bio 概念；这些是 TS 编排的产物，
  最终体现为若干 op + 一次 `solve`。

### 3.7 求解、结果与查询

**求解调用**：

```json
{"type":"solve","id":"r-1","modelId":"m-1","analysis":"linear",
 "options":{"gravity":9.80665}}
```

- `analysis` 词表对应内核求解入口，当前 v1 已有 `linear` / `modal` / `buckling` / `pdelta`；
  原生要补齐 `nonlinear`、`arc-length`、`transient` 等（与 `FemrsModel.solve*` 对齐）。
  `linear` 用 `options.gravity` 表示自重（取代 v1 的"只线性"语义；具体是否合并成独立
  `linear-gravity` 建议见 §6）。
- 选项按内核调用参数映射（`numModes`、`maxIter`、`tol`/`tolerance`、gravity、求解器
  选择等）；未知选项失败，不静默忽略。
- 求解成功返回 `result.open`：

```json
{"type":"result.open","id":"r-1","resultId":"res-1","analysis":"linear",
 "kernelVersion":"0.9.3","timingMs":123.4,
 "columns":[
   {"name":"displacements","dtype":"f64","length":36},
   {"name":"reactions","dtype":"f64","length":36},
   {"name":"elementForces","dtype":"f64","length":144},
   {"name":"elementForceOffsets","dtype":"u32","length":5},
   {"name":"elementIds","dtype":"u32","length":4}
 ],
 "meta":{"nDofs":36,"nSystemDofs":36}}
```

- **列名称与 `Femrs*Result` 字段一致**（`module.ts`）：例如 linear 的 `displacements`/
  `reactions`/`mass`/`springForces`/`elementForces`/`elementForceOffsets`/`elementIds`/
  `elementEndDisplacements`/`elementEndDisplacementOffsets`/`autoConstrained`/`autoLocalAxes`/
  `autoLocalAxisNodes`；modal 的 `frequencies`/`eigenvalues`/`modes`（行数组）/`participation.*`/
  `autoConstrained`/…；buckling 的 `factors`/`modes`；pdelta 的 `displacements`/`reactions`/
  `springForces`/`elementForces`/…/`iterationHistory`。**可选字段缺省 = 内核未导出**，
  不用空数组/0 冒充。每个数组的形状（行数组）放列元数据或 `meta`。
- 结果传输用**拉取式分块**，不把整份结果塞一行、也不做推送式流：

```json
{"type":"result.read","id":"r-2","resultId":"res-1",
 "column":"displacements","offset":0,"count":100000}
{"type":"result.data","id":"r-2","resultId":"res-1","column":"displacements",
 "offset":0,"count":100000,"dtype":"f64","encoding":"f64le-base64",
 "data":"AAAAAAAA8D8AAAAAAADwPw=="}
```

  - `count` 不超过 `maxResultValuesPerRead`；客户端可逐列、逐块拉取，服务端可做背压。
  - f64 用**小端 IEEE-754 位模式 base64**，不做 JSON 十进制；这样 `NaN`/`±Infinity`/`-0`
    与 WASM 结果逐位一致（与现有 Node sidecar 的 `$bioNumber` 目的相同，但更紧凑）。
    u32 列用 `u32le-base64`。
  - 选中拉取还允许只取需要的列（例如不需要 `modes` 时不拉）。
  - 取舍：推送式流省一次往返，但会在 stdout 上交错"求解结果帧"与"后续命令响应"，
    且没有天然背压；v2 M1 用拉取式，逻辑更简单、结果生命周期显式（`result.release`）。
    未来若做二进制帧，可以替换 `encoding`，控制面与命令不变。
- **派生查询**：`FemrsModel.solidStresses(disp)`、`tensionMembraneResults(disp)` 是在 solve
  之后用位移再调内核的接口（`solver.ts` 的 `solidStressesOf` / `tensionMembraneForcesOf`）。
  v2 提供 `query {modelId, fromResultId, kind:"solid-stresses"|"tension-membrane"}`，由服务端
  用自己保存的模型与结果计算，避免把位移数组回传。响应仍是 `result.open`，用同一套
  `result.read` 拉取。M1 若只做 frame3d/shell4/link 可以暂不实现该命令，但**协议边界先留好**。
- 求解失败返回 `error`，`code` 见 §3.9；内核错误原文（Rust `Display`）放 `message`，不重写。

### 3.8 取消与关闭

- **M1 不实现协议内对在途求解的取消**。原因：sidecar 单线程同步求解，读不到后续命令；
  内核也没有协作式中断点。写一个"取消命令能立刻停"的协议是在说谎。
- 真正的取消仍由作业层完成：终止持有 sidecar 的求解宿主（或由宿主强制结束原生子进程）。
  语义保持现有口径：**取消后没有部分结果**；结果以 `solve-cancelled` 结束。服务端被杀后，
  新会话要重新握手、旧句柄全部失效。
- 能力位预留：若将来内核暴露迭代检查点，sidecar 可把求解放工作线程，声明
  `cancel.cooperative` 并启用 `cancel` 命令；客户端必须先检查能力位。
- `model.release` / `result.release` 释放单个资源；`shutdown` 先回 `bye` 再退出；读端
  EOF 也可让服务端正常退出。客户端关闭时先尝试 `shutdown`，超时后再强制结束进程。
- **子进程清理是验收项**：求解宿主在取消/退出路径必须关闭原生子进程并等它退出；强制
  终止路径必须能按记录的 PID 兜底，不能留下孤儿原生进程（见 §5.4）。

### 3.9 错误模型与错误码

错误帧：`{"type":"error","id":…,"code":"…","message":"…","opIndex"?:n,"op"?:"…"}`。

| 类别 | code（示例） | 处置 |
|---|---|---|
| 传输/宿主（Bio 作业层映射） | `sidecar-missing`、`sidecar-start-failed`、`sidecar-crashed`、`sidecar-protocol-invalid`、`sidecar-version-mismatch` | 503/500；可回退 WASM（按策略） |
| 协议（致命） | `invalid_json`、`unknown_message`、`unsupported_protocol_version`、`session_mismatch` | 会话不可继续：报错并退出/重启 |
| 模型构建 | `invalid_op`、`invalid_op_args`、`invalid_model`、`model_sequence_mismatch`、`model_not_committed`、`unknown_model` | 本次求解/建模失败（通常 422）；不重试 |
| 求解 | `unsupported_analysis`、`unsupported_element`、`unsupported_feature`、`invalid_options`、`solve_failed`、`worker_panicked` | 求解失败；`unsupported_feature` 是能力缺口，本次不应重试同一后端 |
| 查询 | `unknown_result`、`unknown_column`、`invalid_query` | 客户端实现错误/结果已被释放 |

- 语义错误（模型/参数/求解失败）**非致命**：会话与已提交的模型/结果仍可使用。
- 协议级畸形帧**致命**：服务端回一条 `error` 后退出，避免半截状态继续被使用。
- Bio 作业层把原生错误映射到现有 HTTP 口径，保持：
  缺少二进制/版本不匹配 → 503；文档/模型/求解失败 → 422；取消 → 409；超时 → 504；
  崩溃/协议错误 → 500。具体映射表在 `solve-worker-protocol.ts` 现有的 code 体系上扩展，
  不把 Rust 的 `code` 直接暴露成 HTTP 码。

### 3.10 版本与兼容规则

- `protocolVersion` 主版本必须相等；不匹配时客户端不得发 `solve`。过渡期 `auto` 策略允许
  在启动/握手阶段回退 WASM（**必须记录原因**）；显式 native 策略直接失败。
- 能力是**运行时可协商**的：客户端按 `capabilities` 判断能否执行，不按 `kernelVersion`
  字符串推断。协议新增能力先用新 tag，旧客户端忽略未知 tag 或拒绝；不会静默执行。
- `kernelVersion` 只用于溯源；不同后端的内核版本可以不相等。发布包建议把 WASM 与原生
  sidecar 钉在同一 fem-rs 提交；**是否在运行期要求两者相等**是待裁决点（§6）。
- v1 → v2 是破坏性变更：client 与 server 必须一起升级。桌面打包把二进制与 Bio 适配层
  版本绑定；`/api/solver/sidecar` 可展示二者版本以便诊断。

---

## 4. 能力路由与回退

### 4.1 能力需求（requirements）

在 Bio 侧定义**一份**需求推导：输入 `AnalysisModel` + 本次要跑的分析类型/工况，输出一组
能力 tag（`analysis` + `elements` + `features` + 结果字段能力）。示例：

| 模型/分析事实 | 需要的 tag |
|---|---|
| `linear` | `linear`（有自重时加 `gravity`） |
| `modal` | `modal`；反应谱还要 `modal.participation`；显式 `subspaceExtra` 还要 `modal.solver-options`（`tolerance` / `maxIter` 是旧字段，不额外要求） |
| `buckling` / `p-delta` | `buckling` / `pdelta` |
| 单元 `frame3d` | `frame3d`；有释放 → `frame3d.releases`；有 udl/ramp → `frame3d.udl`/`frame3d.ramp`；有偏移 → `frame3d.offsets`；有 Iyz → `frame3d.iyz`；有限剪切面积 → `frame3d.shear-areas` |
| 单元 `shell4` | `shell4`；有压力 → `shell4.pressure`；有膜荷载 → `shell4.membrane-load` |
| 单元 `link` | `link` |
| 模型有弹簧/指定位移/MPC/结点局部轴 | `springs` / `prescribed-displacement` / `mpc` / `node-local-axes` |
| 需要端力/端位移/参与系数/自动约束 | `result.element-forces` / `result.element-end-displacements` / `modal.participation` / `result.auto-constrained` … |
| 单元温度/初应变/构件截面高度 | `temperature` / `initial-strain` / `initial-strain-2d` / `frame.section-depth` |

- 需求应由一个纯函数从 IR 推导（在求解前即可得到），而不是等 op 失败后再猜。它可能与
  实际生成的 op 有保守差异（过近似）；**要求实现的映射与生成的模型程序保持一致**，
  用测试钉住（见 §5.4）。若实际程序需要未声明的能力，后端以 `unsupported_feature`
  显式失败，不允许运行时偷偷换后端。
- `response-spectrum` 的需求是 `modal` + `modal.participation`（不含 sidecar 的
  `response-spectrum` 能力，因为它不是内核入口）；反应谱的模态收敛参数从所引用
  `modalCase` 继承，能力需求也按该模态工况上的显式参数推导。
- 结果能力也必须参与路由：不能让原生"能算但少返回端力"却成功返回一个没有端力的结果。
  以 `Femrs*Result` 与 `solver.ts` 实际读取的字段为准（M1 四个分析必须结果字段 parity）。

### 4.2 路由决策

- **决策粒度：一次顶层求解调用**（`FemrsSolver.solve` / `solveCase` / `solveChain` /
  `solveStaged`）只选一个后端，覆盖这次调用内所有工况与组合。理由：
  `AnalysisRun` 只有一份 provenance；组合若跨内核混算，数值口径与溯源都不可解释。
  `solve()` 内部的 `runAnalysis` 会多次调 `solveCase`，因此需要在顶层"钉住"后端，不能
  每条工况重新选（实现时用私有 pin 传入，`solveCase` 在没有 pin 时自行决策）。
- 策略：`native`（强制原生）、`wasm`（强制 WASM）、`auto`。桌面默认 `auto` = native-first。
- `auto` 步骤：
  1. 计算需求（§4.1）；
  2. 原生可用且能力覆盖 → native；
  3. 否则 WASM 可用且覆盖 → WASM，并记录**回退原因**（缺哪些 tag / 二进制缺失 / 握手
     失败 / 版本不匹配）；
  4. 都不行 → 显式失败，列出缺失能力与已可用后端。
- **只允许在"未开始求解"的阶段回退**（例如握手/能力检查失败）。一旦向某后端发出了
  模型/求解，失败就是失败，不在同一次调用中换后端重算。这样不会出现"前半部分 native、
  后半部分 wasm"的结果。
- 策略来源：部署配置（环境变量/插件配置）与后续 UI 选择。**`PickOptions.preferredId`
  是求解器选择，不是后端选择**（见 §4.3）。

### 4.3 `supportedAnalysisTypes` / `supportedTypes` 与 `pick()` 如何不产生歧义

现状（`solver.ts`、`solvers.ts`）：
- `pick` 只按"所需单元类型 + 每条工况的分析类型 + `preferredId`"筛选；不检查特性级能力。
- 只有一个 `femrs` 求解器；`FemrsSolver` 与插件 `FemrsSolverPlugin` 都转发同样的
  `FEMRS_SUPPORTED_TYPES` / `FEMRS_SUPPORTED_ANALYSIS_TYPES`。

设计规则（M0 必须钉住）：

1. **后端不是求解器身份。** 不注册 `femrs-native` 或 `femrs-wasm` 之类的第二个求解器；
   不把后端名字塞进 `solverId` 或 `preferredId`。否则同一模型会出现 `ambiguous`，或
   `preferredId` 既表达求解器又表达后端、语义混乱。
2. **声明的 `supportedTypes` / `supportedAnalysisTypes` 是"产品保证集"**：对其中任一
   元素类型/分析类型，至少有一个当前**随发行版提供**的后端能覆盖该分析类型下 Bio 合法的
   完整特性面（§4.1 的需求）。声明不跟随某时刻后端是否在线/健康而抖动。
3. **过渡期（桌面仍内置 WASM）**：WASM 提供完整保证集，所以求解器照常声明全部 8 类分析与
   22 种类型；原生即使只覆盖 4 类分析的部分特性，也不改变声明。此时 `pick` 结果稳定：
   模型能算就会选中 `femrs`，至于实际由 native 还是 wasm 算，由 §4.2 在求解内部决定。
   若原生缺少某个特性，`auto` 用它可用的 WASM 回退，provenance 记为 wasm。
4. **移除桌面 WASM 的门**：只有当原生对某分析类型的完整 Bio 特性面 parity 后，才可以在
   不再有 WASM 的桌面上声明该分析类型。若发行版只打算部分支持，应从声明里移除对应分析/
   元素（缺口在特性级时只能移除整个分析类型，因为 `pick` 看不到特性，无法替调用方判断），
   而不是保留声明、等用户模型触发特性失败。
   若确实需要"部分特性仍算支持"的精细表达，需要扩展 `StructSolverService` 的模型级能力
   判定接口；不在 M0/M1 范围内（见 §6）。
5. **运行期故障不是能力问题**：native 进程崩溃/二进制丢失是运行时错误（可回退、可报 503），
   不改写 `supported*`，也不让 `pick` 重新变成 `no-solver`。动态改声明会令 UI、缓存与
   已选中的求解器在请求之间不一致。

对 `pick` 的直接含义：M1 不需要改 `pick` 实现；只需保证注册的 `femrs` 仍只有一份、
声明仍是完整保证集。测试需覆盖：wasm 存在时 `pick` 选 femrs；原生-only 实验配置
（若暴露）不声明未完成 parity 的分析；后端故障时 `pick` 不崩/不返回另一个身份。

### 4.4 provenance 记录

`Provenance`（`packages/bio-struct-analysis/src/solver.ts:41`）已有 `solverId`、
`solverVersion`、`kernelVersion?`。建议增加：

```ts
readonly backend?: 'wasm' | 'native' | 'remote'
```

- 具体值：
  - `wasm`：WASM 内核（进程内或 worker 内的 WASM）。
  - `native`：原生 fem-rs 内核（承载进程是 sidecar 是传输细节，不进枚举；若团队坚持，
    可命名 `native-sidecar`，但需与路线图 `'wasm'|'native'|'remote'` 及 `/api/solver/sidecar`
    的现状标签统一——见 §6）。
  - `remote`：预留，本期不实现。
- `kernelVersion` 取**实际执行后端**的内核版本：WASM 用 `module.version()`，原生用握手
  `kernelVersion`。`solverVersion` 保持现有语义（当前实现等于内核版本），不因后端变化
  而另造一个值。
- 一次顶层求解只有一个后端，所以一份 provenance 足够；`solveStaged` / `solveChain`
  的 provenance 同样填该次实际后端。
- **回退原因**：建议在 provenance 增加可选 `backendFallback?: { from: 'native'; reason: string }`
  或由响应 `notes` + 日志携带。仅记录 `backend='wasm'` 能证明"实际是谁算的"，但不能证明
  "为什么不是 native"；审计/报告要能解释，故推荐保留原因（字段位置见 §6）。
- 组合/结果缓存消费方读 provenance 时，应能展示"由 native femrs <kernelVersion> 计算"。

### 4.5 结果缓存与跨后端复用（必须处理的坑）

现有结果持久化按 **`inputHash` 一个文件**（`examples/bio-demo-web/src/result-store.ts`、
`result-persistence.ts`），`inputHash` 只绑定 IR（`hashAnalysisModel`），**不含后端与内核
版本**。因此同一模型先由 WASM 算过、之后 native-first 再算同一模型，可能直接复用/显示
旧 WASM 结果而没有提示。这是引入多后端后最容易被忽略的一致性问题。

建议（M1 至少要做到提醒，不能静默）：
- 采纳持久化结果前比对 `provenance.backend` / `kernelVersion` 与当前策略；若当前策略要求
  native 而缓存来自 wasm（或 kernel 版本不同），标记为"口径不同/已过期"，提示重算或
  显式允许复用。
- 不擅自把 backend/kernelVersion 加进 `inputHash`：`inputHash` 的契约是 IR 哈希
  （`bio-struct-analysis` 文档），改它会破坏结果归属、撤销与测试。是否把后端纳入缓存键
  是单独的 ADR/裁决点（见 §6）。
- 至少在新结果的 provenance 中记录实际后端；这样即使复用，也能看出设备差异。

### 4.6 UI / 诊断

- `/api/solver/sidecar` 增加：`protocolVersion`、`kernelVersion`、`capabilities` 摘要、
  `sessionId`（若已握手）、以及"上次实际使用/回退原因"。不启动进程的 `available` 判断
  保留，别把"二进制存在"说成"可用"。
- 回退时界面需要显示"本次由 WASM 完成（原因：…）"；结果面板/计算书引用 provenance 的
  backend 与 kernelVersion。
- 启动日志与 `SolveBackendHooks` 的观测回调继续使用；native 的握手/就绪耗时接入现有
  `onReady` 口径，避免两套计时语义。

---

## 5. 改造点与最小切片

### 5.1 fem-rs 侧（文件级）

| 文件 | 改动 |
|---|---|
| `crates/fem-cli/src/sidecar.rs` | 拆出 v2 协议模块（建议 `sidecar/` 目录：`protocol.rs`、`model_ops.rs`、`results.rs`、`serve.rs`）。保留 v1 代码或按 §6 决策处理。 |
| `crates/fem-cli/src/sidecar/model_ops.rs`（新） | `FemrsOp` 枚举与 `Model::add_*`/`set_*` 的薄分发；顺序执行；行/列式结果导出。**不做 Bio 编排**。 |
| `crates/fem-cli/src/sidecar/results.rs`（新） | 结果字段 → 列（含端力 CSR、参与系数、自动约束、端位移等）；`result.read` 的 base64 分块；特殊值的位模式保留。 |
| `crates/fem-cli/src/sidecar/protocol.rs`（新） | `hello`/`ready` capability、会话/句柄、命令校验、错误码、版本协商。 |
| `crates/fem-cli/src/main.rs` | `--sidecar` 启动 v2；按需增加 `--protocol`/能力查询入口（见 §6）。 |
| `crates/fem-cli/src/sidecar.rs` 的测试 | 用 `serve_ndjson` 覆盖握手、能力、句柄、分块、错误、shutdown。 |
| `crates/fem-core` | **不需要**新增分析逻辑；若结果导出需要公开已有内部字段，只做 getter/访问器补全。 |

### 5.2 Bio 侧（文件级）

**新增**
- `packages/bio-struct-solver-femrs/src/backend.ts`：`FemrsBackend`、`FemrsBackendKind`、
  `FemrsModelProgram`/`FemrsOp`、`FemrsSolveCall`、能力 tag、错误类型；**需求推导**
  （§4.1）与路由策略（§4.2）。
- `packages/bio-struct-solver-femrs/src/backend-wasm.ts`：以现有 `FemrsModule` 实现
  `FemrsBackend`；程序 → 内核 builder 的逐 op 应用；结果直接复用 `Femrs*Result`。
- `packages/bio-struct-solver-femrs/src/backend-native.ts`：协议 v2 客户端后端；程序分块
  发送、结果列重建、派生查询。
- `packages/bio-struct-solver-femrs/src/sidecar-v2-protocol.ts` / `sidecar-v2-client.ts`：
  v2 编解码与生命周期（不要与现有 v1 `sidecar-client.ts` 混改；v1 文件保留给旧二进制/测试，
  等 v2 稳定后再决定是否删除）。
- 测试：协议编解码、假二进制握手/分块/错误/崩溃、能力路由、需求推导与程序一致性、
  原生 vs WASM 对拍。

**修改**
- `packages/bio-struct-solver-femrs/src/solver.ts`：去掉直接 `FemrsModule` 字段；注入
  `FemrsBackend`（可多后端）；`#buildGeometry` 等改为写模型程序；`#solveCase` /
  `#solveModal` / `#solveBuckling` / `#solvePDelta`（以及后续路径）改为异步后端调用；
  `#preflight` 用后端版本；`#provenance` 填 `backend`；顶层调用钉住后端；
  `solidStressesOf` / `tensionMembraneForcesOf` 改走 `backend.query`。
- `packages/bio-struct-solver-femrs/src/module.ts`：不改结果语义；可增加程序记录器类型
  所需的最小类型导出（不改变 `FemrsModel` 本身）。
- `packages/bio-struct-solver-femrs/src/plugin.ts`：配置新增后端策略与原生路径（已有
  `femrsSidecarBin` 可复用）；不再"没有 WASM 模块就拒绝加载"——至少一个可用后端即可；
  转发/暴露能力与状态；`sidecarStatus` 与 v2 握手/能力对齐。
- `packages/bio-struct-solver-femrs/src/index.ts`：导出新类型/工厂。
- `packages/bio-struct-analysis/src/solver.ts`：`Provenance` 增可选 `backend`（及可能的
  回退原因字段）；不改 `StructSolverService` 现有字段语义，M1 不改 `pick`。
- `packages/bio-struct-orchestrator/src/orchestrate.ts`：检查 provenance 构造/透传
  （目前 `runAnalysis` 以 `solver.solverVersion` 初始化，`FemrsSolver.solve` 会覆盖；
  staged/chain 由适配层填）；确保 `backend` 不被丢掉。
- `examples/bio-demo-web/src/solve-service.ts`：`createSolveService` 接受后端配置，
  构造带 WASM/原生后端的 `FemrsSolver`；版本从实际后端取。
- `examples/bio-demo-web/src/solve-worker.ts` / `solve-worker-protocol.ts` / `solve-sidecar.ts`：
  允许 `femrsModule` 可缺省（原生-only）、传后端配置；取消/退出时关闭原生子进程。
- `examples/bio-demo-web/src/solve-worker-runner.ts` / `solve-sidecar-runner.ts`：作业取消路径
  需要能结束宿主内的原生子进程（M1 至少让 worker 报告 PID 或提供关闭握手，见 §2.3）。
- `examples/bio-demo-web/server.ts`：`/api/solver/sidecar` 扩展状态；`/api/solve` 语义不变；
  若 future native-only，`femrsModule` 缺失时不再启动失败而是交给后端判定。
- `examples/bio-demo-web/src/result-persistence.ts` / `result-store.ts`：缓存采纳前做
  backend/kernel 兼容性检查（§4.5，最低要求）。
- 文档：`docs/solve-sidecar.md` 的"将来"段与 `docs/roadmap-solve-backends.md` 在实现后
  更新；本设计阶段不改它们。

### 5.3 最小切片（先让 linear/modal/buckling/pdelta 在桌面跑通）

**S0（纯重构，不改行为）**
- 引入 `FemrsBackend` 与模型程序记录器；`solver.ts` 改由 WASM 后端执行；现有全部单测/
  集成测试必须保持不变。目的是把"内核调用面"与"分析逻辑"切开，避免后续协议改动与
  数值逻辑互相牵连。
- 此时还没有 native；`supported*` 与 `pick` 不变。

**S1（协议骨架 + 原生 linear，最小真实模型面）**
- fem-rs：实现 v2 握手、会话、模型句柄、分块 build、`solve`、`linear` 结果列与
  `result.read`、错误码、shutdown。
- 模型 op 先覆盖 Bio 在 linear 路径上对 `frame3d`/`shell4`/`link` 实际调用的部分：
  `addNode`、`addFrame3D`（完整尾参）、`setFrameLoad`、`addShell4`（含 density/pressure）、
  `setShellMembraneLoad`、`addLink`、`fixNode`、`setConstraint`、`addSpring`、
  `addNodalMass`、`addLoad`、`addMPC`、`setNodeAxes`；`linear` 支持自重。其余 op/能力
  不声明，自动回退 WASM。
- Bio：v2 client/native backend + 路由（native-first/auto）+ provenance backend + 缓存检查；
  用现有 WASM 路径做对拍。
- 退出条件：原生 `linear` 与 WASM 在同一模型上位移/反力/弹簧反力/端力 CSR/端位移/自动
  约束各字段在相对容差内一致；缺字段时显式失败而不是补 0；`/api/solve` 响应形状不变。

**S2（补齐 modal/buckling/pdelta）**
- fem-rs：新增结果列与 `solve` 分支（`modal` 含参与系数、`buckling`、`pdelta` 含弹簧力/
  端力/迭代诊断），以及所需选项（`numModes`/`maxIter`/`tol`）；模型 op 若在 S1 未覆盖，
  如 `addMPC` 的 modal 拒绝逻辑仍由 Bio 管，核内不重复实现 Bio 校验。
- Bio：这三个分析的 native 结果重建与字段完整性断言；`response-spectrum` 继续由 TS 用
  modal 结果合成。
- 退出条件：四个分析在 `auto` 下优先 native；模型含 native 未声明的特性时**整次调用**
  回退 WASM 并记录原因；`/api/solve` 的 modal/buckling 数字与 WASM 对拍；pdelta 的
  `nearCritical`/`converged` 等语义保留。

**S3（桌面 WASM 移除前的能力补齐，逐项做门）**
- 补齐其余单元 op、温度/初应变/面荷载/实体应力/张拉膜/时间相关/非线性/弧长/施工阶段
  等（按产品优先级）；
- 每个分析类型逐项建立"原生完整特性面"的 parity 报告；只有整类通过才允许在无 WASM 的
  桌面上继续声明该分析类型（§4.3）。
- 通过后才移除桌面安装包里的 WASM 与 `femrsModule` 依赖，`plugin.ts` 改为 native-only。

### 5.4 测试与验收

- **协议单测**：握手版本/能力、句柄失效、分块序号、畸形帧致命、模型 op 错误定位、
  `result.read` 分块重组、f64 特殊值位模式、查询结果、shutdown。
- **对拍**：同一 IR + 同一内核版本，native vs WASM，linear/modal/buckling/pdelta；
  比较位移、反力、频率/模态、屈曲因子、端力（相对容差；不是 bit 级跨后端承诺）。
  同时比较 `inputHash`、工况状态、provenance 的 backend/kernelVersion。
- **路由**：构造只能 WASM 算/只能 native 算/两者都能算的模型，验证 `auto` 选择、
  `native` 强制失败、回退原因、不混后端；验证 `pick` 结果不因后端健康状态改变。
- **无泄漏**：取消/崩溃/超时/正常结束，原生子进程均退出；`activeCount` 归零；
  退出后无孤儿（M1 验收必须包含 Linux/macOS/Windows 至少一个强制终止用例）。
- **不静默**：原生结果缺 `elementForces`/`participation` 等时，下游要么显式失败要么
  明确显示"未导出"，不能返回"0 端力/0 频率"。

---

## 6. 未决问题（需要裁决）

1. **能力表示**：接受"稳定字符串标签"作为线协议能力（推荐），还是坚持整数位掩码？
2. **协议版本不匹配时 `auto` 的行为**：回退 WASM（记录原因）还是直接失败？
   显式 native 模式是否允许回退？推荐：显式模式直接失败；`auto` 只在握手阶段回退。
3. **后端口径**：`provenance.backend` 取值用 `'wasm' | 'native' | 'remote'`（路线图口径）
   还是沿用 `/api/solver/sidecar` 的 `'native-sidecar' | 'wasm-fallback'`？是否同时记录
   回退原因字段？
4. **缓存与后端**：结果缓存只按 `inputHash`，是否改为带 backend/kernelVersion 的兼容性
   检查（推荐）或扩缓存键？这会动结果归属/复用的现有测试。
5. **主线程求解入口的范围**：除 `/api/solve`（worker/sidecar 宿主）外，基准端点
   `/api/bench` 等进程内求解在 M1 是否继续用 WASM？AI 工具是否有进程内求解路径？
   需要有清单后再决定 `FemrsSolverPlugin` 的 M1 配置。
6. **取消语义**：接受 M1"只有杀进程、无部分结果"（推荐），还是要求内核先提供检查点
   再推进原生路线？
7. **发布版本策略**：WASM 与原生 sidecar 是否必须同一 fem-rs 提交/内核版本？运行期是否
   要求 `kernelVersion` 相等，还是只记录并告警？
8. **是否保留 v1**：新二进制是否同时支持 v1 协议（方便旧适配层/工具），还是直接全面切 v2？
9. **`threads` 的承诺**：是否只用于 `batch_solve` 并明确"单解单线程"；未来若内核并行，
   再引入独立能力位？
10. **部分能力与 `pick`**：如果不肯为"完整特性面"做门，是否接受扩展
    `StructSolverService` 增加模型级能力判定（会改变 `pick` 语义与测试）？否则只能
    "能算整个分析类型才声明"。

---

## 7. 不建议的做法

1. **不在 Rust 重写 8 类分析编排**（工况图、组合、荷载/截面投影、端力组装、反应谱组合）。
   内核已有分析入口；sidecar 只做模型操作与求解入口的薄分发。
2. **不把 Bio IR / `ProjectDocument` 作为 sidecar 的输入**（继续扩 v1 `ModelSpec` 是同一
   问题）。那等于让 Rust 承担 IR 解释，Bio 每加特性都要改两边，且无法表达有序 builder 语义。
3. **不注册 native/wasm 两个求解器 id**，不用 `preferredId` 选择后端，不动态改
   `supportedAnalysisTypes` 来反映后端健康。
4. **不用 `kernelVersion` 字符串推断能力**（"版本够新所以应该支持某特性"）；能力只认
   capability 声明。
5. **不做静默回退/混内核**：一次顶层求解不得中途换后端；回退必须写 provenance 并可见。
6. **不设计"同步求解中可立即 cancel"的假协议**；M1 取消仍靠结束宿主进程，且不返回
   部分结果。
7. **不用单行 JSON 传整份模型或整份结果**，不用 JSON 十进制承载结果 f64 数组（特殊值、
   体积、精度都不合适）；结果走 base64 分块拉取。
8. **不为"少写 TS"让 sidecar 做 Bio 的校验/门禁**：例如"非线性的壳体拒绝""模态无 MPC"
   等错误语义仍是 Bio 的职责；Rust 只回内核错误。
9. **不在原生与 WASM 能力未对齐前删除桌面 WASM 或扩大声明**；不伪造已支持的分析类型/
   结果字段。
10. **不把 `batch_solve` 当作 Bio 工况并行的替代**：工况依赖与组合仍由 TS 调度；若未来
    需要并行独立工况，先改编排层，并单独评估 `batch_solve` 的语义/失败处理。
