# 原生 femrs sidecar 与 BiO 求解器能力对齐矩阵（M0）

> **后续更新（B-06）**：本文是 M0 基线审计。B-06 后 sidecar 新增能力位
> `modal.solver-options` 与 modal 选项 `subspaceExtra`；`tol` / `maxIter` 沿用
> 旧字段。Bio 只在握手声明该能力时下发 `subspaceExtra`，旧能力显式失败；
> `tolerance` / `maxIter` / `subspaceExtra` 已进入模态工况文档、IR 与输入哈希。
> 旧条目里的“缺 capacity”描述仍保留为当时基线，不代表当前实现状态。

> 交付物：M0 能力对齐矩阵。  
> 审计基线：bio `main` @ `1e16c2b5`；fem-rs `main` @ `4119d83`。  
> 方法：只读源码审计；**未运行数值对拍或性能基准，未改动任何求解代码**。  
> 引用约定：bio 路径相对 bio 仓库根；fem-rs 路径相对 fem-rs 仓库根（少数写成
> `../fem-rs/crates/...` 的按 bio 根引用）。文中 `sidecar.rs` 均指
> `fem-rs/crates/fem-cli/src/sidecar.rs`，`model.rs` / `analysis.rs` / `modal.rs` /
> `pdelta.rs` / `transient.rs` / `staged.rs` / `mpc.rs` / `arclength.rs` / `nonlinear.rs`
> 均指 `fem-rs/crates/fem-core/src/` 下的同名文件。
>
> 本文的“BiO 当前 8 类”指 `FEMRS_SUPPORTED_ANALYSIS_TYPES` 的 8 个分析类型
> （`packages/bio-struct-solver-femrs/src/solver.ts:239-248`）。IR 声明层另有
> `pushover`（`packages/bio-struct-analysis/src/document.ts:4710-4720`），BiO 适配层
> 也未实现（`solver.ts:1339-1344`），不计入“当前支持”。施工阶段、续算链不是分析类型，
> 而是另外的求解入口，单列在 §4.4。

## 1. 结论摘要

| 维度 | BiO `FemrsSolver`（WASM 适配层） | 原生 sidecar 当前 | 差距 |
|---|---|---|---|
| 分析类型 | 8 类 | 4 类（`linear` / `modal` / `buckling` / `pdelta`） | 缺 4 类 |
| 单元类型 | 22 类 | 5 种 `ElementSpec` | 交集仅 3 类；BiO 侧 19 类无对应；sidecar 另有 2 类 BiO 无对应 |
| 结果契约 | `SolveResult` / `CaseResult` / `ModalOutcome` / … 全量 | 仅位移、反力、频率/振型、屈曲因子等基础量 | 端力、端位移、弹簧力、质量、自动约束/局部基、参与系数、应力、时程、阶段结果等均缺 |
| 阶段 / 续算 | `solveStaged` / `solveChain` | 无 | 缺阶段序列协议与跨请求状态 |
| 接入路径 | `FemrsSolver` 走 WASM | 插件只暴露 `sidecarStatus()` / `getSidecarClient()`；`solve` 等仍转发给 WASM 适配层 | 还没有求解路由 |

核心判断：

1. **sidecar 当前不是 BiO 求解器的等价后端，也不是“BiO IR 级”求解器。** 它直接暴露
   fem-core 的底层模型（`Model` / `Loads` / `ElementSpec`），没有工况图、荷载组合、
   结果溯源、求解器服务契约（`packages/bio-struct-solver-femrs/src/plugin.ts:141-168,189-193,207-252`；
   `../fem-rs/crates/fem-cli/src/sidecar.rs:29-179,397-555`）。
2. **绝大多数对齐缺口不是“内核没有算力”，而是 sidecar DTO 没有把 fem-core 已算出的
   数据搬出来。** 例如 sidecar 的 `linear` 调用 `solve_linear`，其 `LinearResult` 已包含
   端力、端位移、弹簧力、质量、自动约束/自动局部基
   （`../fem-rs/crates/fem-core/src/analysis.rs:449-560`），但响应只序列化 `displacements`
   与 `reactions`（`sidecar.rs:430-439`）；`solve_modal` 默认计算参与系数
   （`../fem-rs/crates/fem-core/src/modal.rs:101-112,158-159`），响应也把它丢掉了
   （`sidecar.rs:466-478`）。
3. **真正需要新设计的，主要是“协议/状态/传输”三件事**：阶段与续算的多阶段请求/状态；
   大结果（尤其时程）的分块/流式/取消；能力协商与失败关闭。需要新“数值计算能力”的
   项目，大多数是 **BiO 自己当前也不支持**的扩展，不属于本轮对齐的前置项（见 §7）。
4. **反应谱不需要在 sidecar 内重写一套算法**：BiO 在 `solveModal` 之后由
   `computeSpectrumResponse` 在 JS 里做谱组合（`solver.ts:230-234,2385-2444`）。sidecar
   只要返回模态参与系数即可；`pushover` 则两边都未实现。
5. 当前 sidecar 有 **`truss` / `frame2d` 两种 BiO 单元词表里没有的单元**
   （`sidecar.rs:139-179`；BiO 的 `element-types.ts` 无这两个 id），而 BiO 的 19 类
   单元在 sidecar 中无对应。这个“反向缺口”同样需要处理（删除、保留为内核测试能力，
   或扩展 BiO 词表）。

## 2. 分析类型矩阵

判定依据：

- sidecar 只 import 了线性、模态、屈曲、P-Δ 相关入口，未 import 非线性、弧长、时程或
  阶段模块（`../fem-rs/crates/fem-cli/src/sidecar.rs:12-25`）。
- sidecar 的 `execute_solve` 只匹配 `linear` / `modal` / `buckling` / `pdelta`，
  其它一律 `unsupported_analysis`（`sidecar.rs:411-554`，错误文案见 `547-553`）。
- 客户端类型联合也固定为 4 个（`packages/bio-struct-solver-femrs/src/sidecar-client.ts:64-70`）。

| BiO 分析类型 | BiO 求解入口 / case 形状 | sidecar `analysis` | 判定 | 明确依据与缺口 |
|---|---|---|---|---|
| `linear` | `linear-static` 工况 → `#solveCase` → `solveStatic` / `solveStaticWithGravity`（`solver.ts:1299-1301,3514-3593`） | `linear` | **入口存在，能力不完整** | `solve_linear` 支持求解（`sidecar.rs:412-447`）；但模型只能表达结点荷载、固定约束、弹簧与结点质量，结果缺端力/端位移/弹簧力/质量/自动约束等。无重力入口（调用 `solve_linear` 而非 `solve_linear_with`）。 |
| `nonlinear-static` | `nonlinear-static` 工况（`spec.solution` 缺省/`standard`）→ `solveNonlinear`（`solver.ts:1296-1298,1313-1322,2687-2760`） | 无 | **缺失** | `unsupported_analysis`（`sidecar.rs:547-553`）。fem-core 已有 `solve_static_nonlinear`（`../fem-rs/crates/fem-core/src/nonlinear.rs:548`），WASM 也导出 `solveNonlinear` / `solveNonlinearIncremental`（`../fem-rs/crates/fem-wasm/src/lib.rs:1713-1842`）。 |
| `arc-length` | `nonlinear-static` 工况 + `spec.solution: 'arc-length'` → `solveArcLength`（`solver.ts:2804-2859`） | 无 | **缺失** | 同上。fem-core 已有 `solve_arc_length`（`../fem-rs/crates/fem-core/src/arclength.rs:974`），WASM 已导出（`fem-wasm/src/lib.rs:1844-1967`）。 |
| `p-delta` | `nonlinear-static` 工况 + `spec.solution: 'p-delta'` → `solvePDelta`（`solver.ts:2890-2937`） | `pdelta` | **入口存在，能力不完整、名称需映射** | 入口在 `sidecar.rs:518-546`，但 sidecar 不支持 `p-delta` 这个拼写；须在适配层把 BiO 的 `p-delta` 映射成 `pdelta`。结果缺 `nearCritical` / `iterationHistory`（BiO 见 `packages/bio-struct-analysis/src/solver.ts:1235-1255`；内核结果见 `../fem-rs/crates/fem-core/src/pdelta.rs:174-260`）。 |
| `modal` | `modal` 工况 → `solveModal`（`solver.ts:1302-1303,2338-2361`） | `modal` | **入口存在，能力不完整** | 频率/特征值/振型/迭代/收敛有（`sidecar.rs:261-270,448-486`）；但响应不含 `participation`、`autoConstrained`、`autoLocalAxes`。内核默认计算参与系数（`fem-core/src/modal.rs:101-112,158-159`），WASM 也已导出（`fem-wasm/src/lib.rs:2652-2728`；`results.rs:331-418`）。 |
| `buckling` | `buckling` 工况 → `solveBuckling`（`solver.ts:1304-1305,2461-2486`） | `buckling` | **入口存在（对当前载荷模型）** | 返回 `loadFactors` / `modes` / `referenceDisplacements`（`sidecar.rs:487-517`）；模型/荷载能力缺口同 `linear`。BiO 的自重是在适配层折算成等效结点力后传入（`solver.ts:2478-2484`），sidecar 若只接收等效结点力可复用这一做法。 |
| `time-history` | `time-history` 工况 → `solveTransient`（`solver.ts:1306-1307,2511-2599`） | 无 | **缺失** | 没有 `analysis: "time-history"`；也没有 `dt` / `steps` / Rayleigh 阻尼 / `timeSeries` / `groundMotion` 字段（`sidecar.rs:78-137`）。fem-core 已有 `solve_transient`（`../fem-rs/crates/fem-core/src/transient.rs:299`），WASM 已导出（`fem-wasm/src/lib.rs:2606-2651`）。 |
| `response-spectrum` | `response-spectrum` 工况 → 先模态，再 `computeSpectrumResponse`（`solver.ts:1308-1312,2385-2444`） | 无 | **无独立 sidecar 入口（可补齐）** | sidecar 没有该分析类型；但谱组合是 BiO 的 JS 逻辑（`solver.ts:230-234,2431`），不需要内核新算法。前置条件是 sidecar `modal` 返回 `participation`；否则 BiO 会显式拒绝（`solver.ts:2423-2430`）。 |

**分析类型层面的结论**：4 个已有入口，4 个缺失。已存在的 4 个也都只覆盖“最小模型”；
不能仅凭入口存在判断与 BiO 等价。

## 3. 单元类型矩阵

BiO 的 22 类来自 `FEMRS_SUPPORTED_TYPES`（`solver.ts:188-211`）；sidecar 的 5 类来自
`ElementSpec`（`../fem-rs/crates/fem-cli/src/sidecar.rs:139-179`，`build_model` 的分派见
`309-369`），即 `truss` / `frame2d` / `frame3d` / `shell4` / `link`。所有 BiO 单元类型在 fem-wasm 都有对应导出（下表的 `fem-wasm` 行号），
并直接映射到对应 fem-core 单元；因此“缺失”主要是 **sidecar 没有暴露**，不是内核缺失。

| BiO 单元 id | sidecar `ElementSpec.kind` | sidecar 当前参数 | 判定 | fem-core / 绑定依据 |
|---|---|---|---|---|
| `frame3d` | `frame3d` | `e, nu, a, iy, iz, j` | **部分**（缺质量和端部释放等） | `fem-wasm` `addFrame3D`：`fem-wasm/src/lib.rs:1164-1257`；内核 `Frame3D::new` 及 `with_*`：`fem-core/src/element/frame3d.rs:770-977` |
| `frame3d-corotational` | 无 | — | **缺失** | `addFrame3DCorotational`：`fem-wasm/src/lib.rs:1504-1595` |
| `frame3d-plastic` | 无 | — | **缺失** | `addFrame3DPlastic`：`fem-wasm/src/lib.rs:1352-1379` |
| `truss-corotational` | 无 | — | **缺失** | `addTrussCorotational`：`fem-wasm/src/lib.rs:1596-1649` |
| `cable` | 无 | — | **缺失** | `addCable`：`fem-wasm/src/lib.rs:1650-1711` |
| `shell3` | 无 | — | **缺失** | `addShell3`：`fem-wasm/src/lib.rs:310-347` |
| `shell4` | `shell4` | `e, nu, thickness` | **部分** | `addShell4`：`fem-wasm/src/lib.rs:348-398`；`Shell4::new` / `with_*`：`fem-core/src/element/shell4.rs:378-512` |
| `shell4-corotational` | 无 | — | **缺失** | `addShell4Corotational`：`fem-wasm/src/lib.rs:800-856` |
| `plate4` | 无 | — | **缺失** | `addPlate4`：`fem-wasm/src/lib.rs:399-434` |
| `membrane4` | 无 | — | **缺失** | `addMembrane4`：`fem-wasm/src/lib.rs:435-466` |
| `plate3` | 无 | — | **缺失** | `addPlate3`：`fem-wasm/src/lib.rs:533-567` |
| `membrane3` | 无 | — | **缺失** | `addMembrane3`：`fem-wasm/src/lib.rs:568-599` |
| `plate4-corotational` | 无 | — | **缺失** | `addPlate4Corotational`：`fem-wasm/src/lib.rs:467-498` |
| `membrane4-corotational` | 无 | — | **缺失** | `addMembrane4Corotational`：`fem-wasm/src/lib.rs:499-532` |
| `plate3-corotational` | 无 | — | **缺失** | `addPlate3Corotational`：`fem-wasm/src/lib.rs:600-631` |
| `membrane3-corotational` | 无 | — | **缺失** | `addMembrane3Corotational`：`fem-wasm/src/lib.rs:632-695` |
| `tension-membrane4` | 无 | — | **缺失** | `addTensionMembrane4`：`fem-wasm/src/lib.rs:696-741` |
| `hex8` | 无 | — | **缺失** | `addHex8`：`fem-wasm/src/lib.rs:857-896` |
| `hex8-j2` | 无 | — | **缺失** | `addHex8J2`：`fem-wasm/src/lib.rs:999-1063` |
| `hex8-tl` | 无 | — | **缺失** | `addHex8TL`：`fem-wasm/src/lib.rs:942-998` |
| `tet4` | 无 | — | **缺失** | `addTet4`：`fem-wasm/src/lib.rs:897-941` |
| `link` | `link` | `stiffness: [f64; 6]` | **参数对齐**（BiO 侧只有 `k1..k6`；内核额外的 `beta` WASM/BiO 均未接） | `addLink`：`fem-wasm/src/lib.rs:3096-3153`；`Link::with_beta`：`fem-core/src/element/link.rs:90-103` |

**sidecar 独有的单元**（BiO IR 没有对应 id，`packages/bio-struct-analysis/src/element-types.ts`
中不存在 `frame2d` / `truss` 类型定义）：

- `truss`：`e, a, dim`（`sidecar.rs:142-149`）。
- `frame2d`：`e, a, iz`（`sidecar.rs:150-156`）。

**属性层面的具体缺口**（以 BiO 当前实际会传的属性为准）：

| 单元 | sidecar 已接收 | BiO/内核已有、sidecar 未暴露 |
|---|---|---|
| `frame3d` | `e, nu, a, iy, iz, j`（`sidecar.rs:157-166`） | `density`、端部释放 `releases`、剪切面积 `as_y/as_z`、惯性积 `iyz`、刚域偏移 `offset_i/offset_j`、`sectionDepth`、单元分布荷载、温度、初始应变（`Frame3D` 构造器和 `with_*`：`fem-core/src/element/frame3d.rs:770-977`；WASM 参数：`fem-wasm/src/lib.rs:1166-1192`） |
| `shell4` | `e, nu, thickness`（`sidecar.rs:167-173`） | `density`、法向压力、膜荷载、温度、面内初始应变（`Shell4::new` + `with_*`：`fem-core/src/element/shell4.rs:378-512`） |

> 内核还有、但 BiO 当前未接入的能力：`Frame3D::with_beta`、`Shell4::with_local_angle` /
> `with_behavior` / `drilling_factor`、`Link::with_beta`，以及 `ShellBehavior` 的
> “同一壳单元可当纯板/纯膜”等。它们不是当前 BiO 的对齐缺口，不应为了让 sidecar
> “看起来更全”而先于 BiO 实际需要的属性引入。

**阶段化专属边界**：BiO 的 `FEMRS_STAGED_TYPES` 只允许
`frame3d-corotational` / `frame3d-plastic` / `truss-corotational`
（`solver.ts:266-270`），并在适配层显式拒绝壳、Link、实体、线性 `frame3d`、释放、
弹簧/沉降、结点局部轴、MPC（`solver.ts:281-321,332-379,1412-1429`）。sidecar 目前
既不支持阶段求解，也没有这 3 类元素；若实现阶段化，应默认镜像这些拒绝，而不是
先实现一个更宽、却未被验证的阶段入口。

## 4. 输入 / 结果缺口清单

### 4.1 荷载

sidecar 当前只有结点荷载 `LoadSpec { node, dof, value }`（`sidecar.rs:132-137`），
并在 `build_loads` 里按 `(node, dof)` 累加（`sidecar.rs:389-395`）。
BiO 的 `LoadCase` 字段见 `packages/bio-struct-analysis/src/model.ts:844-957`。

| BiO IR 字段 | 类型 / 出处 | sidecar 当前 | 缺口判定 |
|---|---|---|---|
| `forces`（结点集中力/力矩） | `LoadEntry`：`model.ts:267-272` | `LoadSpec`，可表达；累加语义 | **对齐** |
| `elementLoads`（分布/梯形荷载） | `ElementLoad { element, components, ramp? }`：`model.ts:454-519` | 无 | **缺失**。内核已有 `set_element_local_distributed_load`（`fem-core/src/model.rs:749-772`）；壳/膜的面内牵引与压力见下。`frame3d-corotational` / `frame3d-plastic` 内核无原生分布荷载入口，BiO 目前在 JS 折算成一致结点力（`solver.ts:2696-2698`），sidecar 若只接收原始工况需保留这层折算或新增内核能力。 |
| `facePressures`（实体面压力） | `ElementFacePressure { element, face, q }`：`model.ts:543-549` | 无 | **缺失**。内核已有 `set_element_face_pressure`（`fem-core/src/model.rs:838-852`）；绑定覆盖 `hex8` / `hex8-tl` / `tet4`（`fem-wasm/src/lib.rs:2172-2227`）。 |
| `temperatureLoads` | `ElementTemperature { dtUniform, dtGradient, alpha, alphaAxial, alphaBending, sectionDepth }`：`model.ts:701-729` | 无 | **缺失**。内核 `set_element_temperature`（`model.rs:773-798`）、`set_element_nodal_temperature`（恒 NOT_IMPLEMENTED，`model.rs:824-836`）、按类型的温度入口；BiO 适配层在 `solver.ts:5802-5910` 处理双 α 与 `sectionDepth`。 |
| `initialStrainLoads` | `ElementInitialStrain { element, eps0 }`：`model.ts:748-757` | 无 | **缺失**。内核 `Element::set_initial_strain` 已有（`fem-core/src/element/mod.rs:398`），WASM `setElementInitialStrain` 已导出（`fem-wasm/src/lib.rs:2272-2294`）。 |
| `initialStrain2DLoads` | `ElementInitialStrain2D { ex, ey, gxy }`：`model.ts:781-789` | 无 | **缺失**。内核 `set_element_initial_strain_2d`（`model.rs:800-822`），WASM 已导出（`fem-wasm/src/lib.rs:2314-2341`）。 |
| `gravity` / `gravityElements` | `model.ts:931-957` | 无 | **缺失**。sidecar 线性路径调用 `solve_linear` 而非 `solve_linear_with(..., gravity)`（`sidecar.rs:414`；内核见 `analysis.rs:565-586`）。BiO 在非线性/时程/P-Δ 对 gravity 的处理分别是显式拒绝或折算（`solver.ts:2517-2524,2897-2904,3533-3543`）；sidecar 应先对齐这些**边界**，不要更宽松地静默丢重力。 |
| `timeSeries` | `TimeSeriesLoad { node, dof, kind, a?, b?, c?, points? }`：`model.ts:360-385,915-922` | 无 | **缺失**。内核 `LoadPattern` / `TimeSeries`（`fem-core/src/transient.rs:192-200`），WASM `addPattern` / `addPatternTable`（`fem-wasm/src/lib.rs:2477-2538`）已有。 |
| `groundMotion` | `GroundMotionLoad { dof: 'UX' / 'UY' / 'UZ', kind, ... }`：`model.ts:402-415,923-930` | 无 | **缺失**。内核 `GroundMotion`（`fem-core/src/transient.rs:204-235`），WASM `setGroundMotion` / `setGroundMotionTable`（`fem-wasm/src/lib.rs:2540-2576`）已有。 |
| `prescribedDisplacements`（工况级强制位移） | `PrescribedDisplacement`：`model.ts:824-836,903-914` | 无 | **缺失**。内核 `set_constraint` / `prescribe`（`model.rs:880-916`）已有；BiO 仅 `linear` / `p-delta` 支持（`solver.ts:382-408`）。 |
| `massSource` / `nodalMasses` | `CaseMassSource` / `NodalMass`：`model.ts:988-1022` | 有 `masses: MassSpec[]`，但只能按 `node,dof,mass` 加结点质量（`sidecar.rs:125-130,381-385`） | **部分**。可表达结点集中质量（内核 `add_nodal_mass`：`model.rs:997-1011`），但无法表达 `selfWeight: false`（按工况清零单元密度；BiO 见 `model.ts:1005-1006`），因为 sidecar 的单元规格也没有 `density`。 |
| `equivalentLoads` | 仅溯源；求解不读，等效后的力已写进 `forces`：`model.ts:851-861` | — | **不需要**进入 sidecar 求解输入。 |

### 4.2 约束、释放、弹簧、MPC、结点局部轴

| BiO IR 字段 | 出处 | sidecar 当前 | 缺口 |
|---|---|---|---|
| `Restraint.fixed`（固定掩码） | `model.ts:204-257` | `RestraintSpec { node, dofs }`，由 `model.fix` 施加（`sidecar.rs:112-116,371-375`） | **可表达**（需把位掩码翻译成 dofs 列表） |
| `Restraint.springs` | `model.ts:217-233` | `ModelSpec.springs`（`sidecar.rs:118-123,376-380`） | **可表达**（拆成逐 dof 条目；未做 BiO 的固定/弹簧冲突预检，内核会 `INVALID_MODEL`） |
| `Restraint.settlement` | `model.ts:234-256` | 无 | **缺失**。内核 `set_constraint` 已有（`model.rs:880-916`）。 |
| `model.nodeAxes`（结点局部轴） | `model.ts:174-179,1473` | 无 | **缺失**。内核 `set_node_axes` 已有（`model.rs:402-433`）；BiO 仅线性静力使用（`solver.ts:570-610`），其它路径显式拒绝。sidecar 若实现，须先设轴、再下约束/弹簧，并镜像分析类型限制。 |
| `model.mpcs`（刚性连接） | `AnalysisMpc`：`model.ts:571-583,1484` | 无 | **缺失**。内核 `add_mpc` / `add_rigid_link` 已有（`fem-core/src/mpc.rs:610-614,838-859`）；BiO 仅 `linear` 使用（`solver.ts:1281-1293`），并且 `solveChain` / `solveStaged` 显式拒绝（`solver.ts:1422-1429,1764-1775`）。 |
| 单元端部释放 `AnalysisElement.releases` | `model.ts:145-152`；`ElementReleases` | 无 | **缺失**。内核 `Frame3D::with_releases` 与 `Element::set_release_bits` 已有（`fem-core/src/element/frame3d.rs:840`、`element/mod.rs:597`；WASM `setFrame3DReleases`：`fem-wasm/src/lib.rs:1281-1350`）。BiO 释放只允许线性 `frame3d`（`model.ts:148-150`）。 |

补充：sidecar 的 `NodeSpec` 只接收 `id/coords`；`ModelSpec` 没有 `nodeAxes`、`mpcs`、
`dim` 等字段（`sidecar.rs:91-130`）。`RestraintSpec` 只能表示“固定到 0”，不能表示
指定位移；`SpringSpec` 只有单个自由度刚度，这与 BiO 的 `Restraint.springs` 向量
只是“形状不同”，能力上可对齐。

### 4.3 温度、初应变、面压汇总

- **温度**：BiO 有 `ElementTemperature`（均匀升温、梯度、双 α、`sectionDepth`），
  sidecar 无温度字段。内核按类型分派（`frame3d` / `shell4` / `plate4` / `membrane4` /
  `plate3` / `membrane3` / `hex8` / `tet4`；`model.ts:603-616`），边界由
  `set_element_temperature`（`model.rs:773-798`）与 `setSolidTemperature`
  （`fem-wasm/src/lib.rs:2228-2271`）承担。BiO 适配层还负责：`alphaAxial`/`alphaBending`
  的双 α 缩放（`solver.ts:5833-5837`）、`frame3d` 梯度的真实 `sectionDepth`
  （`solver.ts:5772-5785`）、共旋壳/共旋板膜的拒绝（`solver.ts:5791-5795`）。
- **初应变**：杆系 `eps0` 与面内 `ex/ey/gxy` 都是内核已有能力
  （`element/mod.rs:398,420`；`model.rs:800-822`），sidecar 都没有字段。BiO 对哪些
  单元支持哪些初应变也有集中清单（`model.ts:629,641-646`）。
- **面压**：壳/板/膜的法向压力通过 `addShell4(..., pressure?)` / `Shell4::with_pressure`
  等进入（`shell4.rs:420`）；壳/膜的膜荷载通过 `set_membrane_load` /
  `addShell4Corotational` 等进入（`element/mod.rs:437`）；实体面压是
  `set_element_face_pressure`（`model.rs:838-852`）。sidecar 当前没有任何面压字段，
  连 `shell4` 的 `pressure` 也没有暴露（`sidecar.rs:167-173`）。

### 4.4 阶段与续算

**BiO 的两条独立入口**：

- `solveStaged`：输入完整模型 + 有序阶段数组（每个阶段带一个活动子模型），整条序列交给
  内核一次算完（`packages/bio-struct-analysis/src/solver.ts:1550-1584`；
  适配层 `solver.ts:1357-1404`）。结果逐阶段给出累计位移、反力、端力、新激活单元、
  迭代数（`StagedSolveStageOutcome`：`packages/bio-struct-analysis/src/solver.ts:1588-1613`）。
- `solveChain`：续算链按拓扑序整条交给求解器；线性链逐步骤累计荷载重算，非线性链
  用内核 `StagedFemModel` 传递塑性状态（`solver.ts:1759-1804,1897-2110`）。结果逐工况
  给出，失败给 `failure`（`ChainSolveResult`：`packages/bio-struct-analysis/src/solver.ts:1668-1681`）。

**sidecar 现状**：

- 请求只有单模型 `solve` 与 `batch_solve`（`sidecar.rs:40-47,557-609`）；**没有阶段序列、
  没有跨请求状态**。`batch_solve` 的每个 job 独立求解，不能把上一个 job 的塑性状态或
  安装构形带到下一个 job。
- 阶段化与非线性续算在内核中已有对应能力：`solve_staged_nonlinear`
  （`../fem-rs/crates/fem-core/src/staged.rs:286`）；WASM `StagedFemModel` 导出
  位移、反力、激活单元、逐阶段端力等（`../fem-rs/crates/fem-wasm/src/staged.rs:740-1006`）。
  因此这是“**内核已有、需要 sidecar 多阶段/状态协议**”，不是纯加字段。
- 当前阶段化边界很窄：只接受 3 类 2 结点杆系单元（`solver.ts:266-270`），并且明确拒绝
  壳/Link/实体/线性 frame3d、释放、弹簧/沉降、结点局部轴、MPC
  （`solver.ts:281-321,332-379,1412-1429`）。sidecar 若补齐，应复用这些门禁；若要
  “更宽”的阶段化（例如阶段化壳、阶段化实体），那是新的 fem-core 能力。
- **阶段自重也还不是可对齐项**：BiO 当前用于阶段化的 3 类杆系单元，其自重实现明确
  不支持 `density > 0`（共旋梁柱 `frame3d_corotational.rs:447-460`、塑性铰
  `frame3d_plastic.rs:1102-1112`、共旋桁架 `truss_corotational.rs:230-238` 都显式
  `NOT_IMPLEMENTED`）；BiO 适配层的 `#addStagedElement` 当前也没有向阶段建模器传
  `density`（`solver.ts:2197-2206`）。因此阶段自重不是“sidecar 补一个字段”就能解决；
  若要支持，需要新的计算能力，或继续用“线性单元承担自重 / 折算节点力”的替代做法。

### 4.5 结果字段

BiO 结果按工况类型判别（`SolveResult` / `CaseOutcome`：
`packages/bio-struct-analysis/src/solver.ts:1349-1378,1429-1436`）。sidecar 的
`SolvePayload` 只有 4 个变体（`sidecar.rs:251-289`），差异如下。

| BiO 契约字段 / 结果类型 | 出处 | sidecar 当前 | 结论 |
|---|---|---|---|
| 位移、反力 | `CaseResult.displacements` / `reactions`：`solver.ts:335-339` | `Linear` / `PDelta` payload 有；非线性、弧长、时程、阶段没有 | **已有分析的基础量有，缺分析的完全没有** |
| 端力 `localEndForces` / `globalEndForces` | `ElementLocalEndForces`：`solver.ts:129-140`；`CaseResult`：`397,440` | 无任何端力 | **缺失**。CSR 表需要 `values/offsets/elementIds/bases/types`，且必须逐单元带 `bases`/`types`；不是只返回一组数。内核 `LinearResult.element_forces` 已有（`fem-core/src/analysis.rs:538`），`NonlinearResult.element_forces`、阶段端力也已存在（`nonlinear.rs:186-320`、`staged.rs:232-256`）。 |
| 端部位移 `elementEndDisplacements` | `ElementEndDisplacements`：`solver.ts:164-175`；线性路径只在有释放时下发：`solver.ts:3551-3557` | 无 | **缺失**。内核 `LinearResult.element_end_displacements` 已有（`analysis.rs:539-550`，底层 `recover_element_end_displacements`：`analysis.rs:181-220`）。 |
| 弹簧反力 `springForces` | `solver.ts:340-356` | 无 | **缺失**。内核 `LinearResult.spring_forces`（`analysis.rs:531-537`）、`PDeltaResult.spring_forces`（`pdelta.rs:198-201`）、非线性/弧长结果都有；sidecar 的 payload 没带。 |
| 质量 `mass` | `solver.ts:357-379` | 无 | **缺失**。内核 `LinearResult.mass`（`analysis.rs:551`）。 |
| `autoConstrained` / `autoLocalAxes` | `solver.ts:448-476` | 无 | **缺失**。内核 `LinearResult.auto_constrained` / `auto_local_axes`（`analysis.rs:518-530`），模态结果也有对应字段（`modal.rs:145-172`）。 |
| 模态参与系数 `participation` / `massParticipation` | `ModalParticipation`：`solver.ts:845-860`；`ModalOutcome`：`871-918` | 无 | **缺失**。内核 `ModalResult.participation`（`modal.rs:158-159`）默认计算；WASM 导出 `participation`（`fem-wasm/src/results.rs:331-418`）。这是反应谱的前置字段。 |
| 实体应力 `solidStresses` / `solidStressesSkipped` | `ElementSolidStress` / `SolidStressPoint`：`solver.ts:204-263`；`CaseResult`：`477-511` | 无 | **缺失**（sidecar 连实体单元都没有）。内核 `solid_stress` 模块、WASM `solidStresses`（`fem-wasm/src/lib.rs:1064-1163`）已有；`hex8-tl` 无应力恢复是内核与 BiO 的共同现状，BiO 用 `solidStressesSkipped` 标明（`solver.ts:7038-7048`）。 |
| 张拉膜结果 `tensionMembraneForces` | `ElementTensionMembraneForce`：`solver.ts:285-308`；`CaseResult`：`513-528` | 无 | **缺失**。内核 `TensionMembrane4`、WASM `tensionMembraneResults`（`fem-wasm/src/lib.rs:742-799`）已有。 |
| 屈曲因子 / 模态 | `BucklingOutcome`：`solver.ts:1036-1041` | `loadFactors` / `modes` 有；额外有 `referenceDisplacements` | **核心量对齐**；`referenceDisplacements` 是 sidecar 额外输出，不影响契约。 |
| P-Δ 诊断 | `PDeltaOutcome`：`solver.ts:1235-1255` | `iterations` / `converged` 有；`nearCritical` / `iterationHistory` 无 | **部分缺失**。内核 `PDeltaResult` 有 `near_critical`、`iteration_history`、`amplification`、`critical_factor_estimate`、`negative_pivots`、`warning`（`pdelta.rs:174-260`）。 |
| 非线性诊断 | `NonlinearOutcome`：`solver.ts:1121-1219` | 无（分析缺失） | **缺失**。内核 `NonlinearResult` 有 `load_factor`、`steps`、`step_iterations`、`residual_history`、`negative_pivots`、`instability_detected`、`snap_through_suspected`、`warning`（`nonlinear.rs:186-320`）。 |
| 弧长路径 / 极限点 | `ArcLengthOutcome`：`solver.ts:1276-1334` | 无（分析缺失） | **缺失**。内核 `ArcLengthResult`（`arclength.rs:302`）与 WASM `ArcLengthResultJs` 路径、`finalSpringForces`、端力等已有（`fem-wasm/src/results.rs:519-654`）。 |
| 时程 | `TimeHistoryOutcome`：`solver.ts:1053-1105`（时间、位移/速度/加速度、`peak`、能量字段说明） | 无（分析缺失） | **缺失**。内核 `TransientResult` 给 `time`、`displacements`、`velocities`、`accelerations`、`spring_forces`、`energy`（总能量，`transient.rs:275-298`）。注意 BiO 契约的 `energy` 拆分（动能/应变能/阻尼）当前明确不提供（`solver.ts:1071-1078`），属于共同缺口。 |
| 阶段结果 | `StagedSolveStageOutcome` / `StagedSolveResult`：`packages/bio-struct-analysis/src/solver.ts:1588-1623` | 无 | **缺失**。内核 `StagedNonlinearStageResult` 有 `displacements`、`reactions`、`iterations`、`converged`、`activated`、`element_forces`（`staged.rs:232-256`）。 |
| 续算链结果 | `ChainSolveResult`：`packages/bio-struct-analysis/src/solver.ts:1668-1681` | 无 | **缺失**。 |
| 溯源 `Provenance` | `Provenance`：`packages/bio-struct-analysis/src/solver.ts:41-65`；`SolveResult.provenance`：`1429-1436` | 只有握手里的 `kernelVersion`（`sidecar.rs:188-195`）；单个 `Result` 无 provenance | **缺失**。需在适配层/协议层组装 `solverId/version/kernelVersion/inputHash/elementTypes/timestamp` 等；sidecar 至少有 `kernelVersion`，但需明确是否由 sidecar 返回 `inputHash` 等。 |
| 结果错误码 | sidecar `Error { code, message }`（`sidecar.rs:243-248`） | BiO 目前主要以错误原文/错误类型呈现 | 需要映射策略；不要把内核 `NOT_IMPLEMENTED` 静默吞掉（BiO 的强制原则见 `solver.ts:158-186` 等）。 |

补充：sidecar 的 `Modal` payload **已有** `periodsS`（`sidecar.rs:265-267`），BiO 结果
没有该字段要求；`Buckling` payload 的 `referenceDisplacements` 也不是 BiO
`BucklingOutcome` 的必需字段。它们是额外信息，不构成缺口。

### 4.6 分析参数与协议契约

| 项目 | BiO | sidecar 当前 | 缺口 |
|---|---|---|---|
| 求解器选项 | BiO 侧由 `solverId` 选求解器，IR 的求解参数随工况 `spec` 派生（`analysisOptionsOf`：`model.ts:1120-...`；`AnalysisOptions`：`model.ts:1317-1430`） | `solver`、`numModes`、`maxIter`、`tol`（`sidecar.rs:78-89`） | 缺 `loadSteps` / `maxIter` / `tolerance`（非线性）、`arcLength.maxSteps/maxIter/tolerance/psi`、`timeHistory.dt/steps/rayleighMass/rayleighStiffness`、`responseSpectrum` 参数；`pDelta` 的 `maxIter/tolerance` 与现有 `maxIter/tol` 只是名称可勉强对应，需显式映射。 |
| 能力协商 | `StructSolverService.supportedTypes` / `supportedAnalysisTypes`；插件显式转发（`plugin.ts:120-134`） | `ready` 只报 `protocolVersion` / `kernelVersion` / `threads`（`sidecar.rs:188-195`） | **缺 capabilities 声明**。不同 femrs 版本能力不同，客户端无法在求解前拒绝，只能碰到错误；建议握手或独立请求返回 unit/analysis 能力。 |
| 进度 / 取消 / 流式 | roadmap 的后端统一接口要求 `capabilities` / `estimate` / `solve`（流式进度+分块结果）/ `cancel` / `provenance`（`docs/roadmap-solve-backends.md:31-34`） | 只有 `ping` / `solve` / `batch_solve` / `bench` / `shutdown`（`sidecar.rs:29-58`）；`batch_solve` 收齐后一次性返回（`557-609`） | **缺进度、取消、分块结果**。对于大时程结果，这既是内存策略问题，也是 UI 可取消性问题（`docs/architecture/desktop-memory-strategy.md:40-43,47-51`）。 |
| 结果传输格式 | roadmap 明确 IPC 要“二进制分块，不要一次 JSON 序列化千万 DOF 结果”（`desktop-memory-strategy.md:40-43`） | 每行一条 JSON（`sidecar.rs:705-709`）；`SolvePayload` 用 `Vec<f64>` 等序列化（`251-289`） | **当前协议是 JSON 单行**；大结果效率/内存未验证。 |
| 未知字段处理 | BiO 的原则是“算不了就显式失败，不静默降级”（多处，例如 `solver.ts:263-321`） | `ElementSpec` 等结构未发现 `#[serde(deny_unknown_fields)]`；客户端 `ElementSpec` 还带 `[key: string]: unknown`（`sidecar-client.ts:30-35`） | **风险**：按 serde 默认行为，额外字段可能被忽略；调用方不要把“客户端类型允许额外键”当成“内核会消费”。建议 M1 明确未知字段策略并测试。 |

## 5. 可复用的现有测试与夹具

### 5.1 sidecar / 协议侧

| 测试 / 夹具 | 位置 | 可复用点 |
|---|---|---|
| 假 sidecar 脚本与客户端测试 | `packages/bio-struct-solver-femrs/src/sidecar-client.test.ts:14-37,69-115` | 不需要 Rust 构建即可测 ready / ping / solve / batch / error / shutdown；可扩展新消息类型 |
| 原生二进制真机测试 | 同文件 `117-210` | 解析解 truss（`u = FL/EA`）、4 工况并行 batch 保序；是“真 binary + 客户端”的入口 |
| Rust sidecar 端到端测试 | `../fem-rs/crates/fem-cli/tests/sidecar.rs` | `SidecarChild` handshake / NDJSON 驱动（1-135）、truss 解析解（158-203）、frame3d/shell4/link/springs（230-354）、求解器选择（355-386）、batch（387-474）、错误路径（475-587）、modal/buckling/pdelta/bench（588-670） |
| sidecar 单元测试 | `../fem-rs/crates/fem-cli/src/sidecar.rs:712-785` | 协议解析、blank line、未知 tag、`build_loads` 累加 |
| 基准 | `sidecar.rs:48-57,642-676` | 现有 bench 入口，可作为后续性能基准的载体 |

### 5.2 BiO IR / 结果夹具（WASM 侧已有大量数值断言）

| 夹具 / 测试 | 位置 | 可复用点 |
|---|---|---|
| `RecordedFrame` 等替身模块 | `packages/bio-struct-solver-femrs/src/solver.test.ts:45-...` | 验证适配层参数投影；跨后端对拍前可先保证两边拿到同一组内核参数 |
| 基础模型夹具 | 同文件 `beamAlongX()`：1099-1131；`columnAlongZ()`：1133-...；`beamWithLoadCase()`：2447；`beamWithReleases()`：2456；`modalModel()`：4922；`bucklingModel()`：4947；`timeHistoryModel()`：5612；`nonlinearCantileverModel()` / `arcLengthCantileverModel()`：6122 / 6190；`pDeltaBeam()`：7972 | 这些是 IR 级输入，可直接转为跨后端用例；多数已有解析解或数值断言 |
| 面/板/墙夹具 | 同文件 `shellModel()`：3018；`simplySupportedPlate()`：3597；`shearWall()`：3914；`plateMembraneModel()`：9593；`trianglePlateMembraneModel()`：9723 | 覆盖壳/板/膜、面荷载、压力与自动局部基 |
| 实体夹具 | 同文件 `hex8Model()`：10206；`tet4Model()`：10225；`j2Model()`：10574 | 线性/材料非线性实体 |
| 图式对照 | `packages/bio-struct-solver-femrs/src/local-axes-crosscheck.test.ts` | 用端力反推内核局部轴的“交叉对拍”写法可借鉴到 sidecar 与 WASM 对拍 |
| 真机解析解 | `packages/bio-struct-solver-femrs/src/femrs.integration.test.ts` | 悬臂挠度/端力（82、145）、端部释放（429、494）、模态频率（898）、屈曲（1212、1347）、时程（1579、1631）、弹簧（1908）、沉降（1828）等 |
| 单元专项 | 同包 `shell3.integration.test.ts`、`plate-membrane.integration.test.ts`、`plate3-membrane3.integration.test.ts`、`solid.integration.test.ts`、`solid-p52.integration.test.ts`、`solid-j2.integration.test.ts`、`tension-membrane.integration.test.ts`、`cable-p4a.integration.test.ts`、`taper-acceptance.test.ts` 等 | 各单元族的解析解/回归；可作为首批补测的期望值来源 |
| 阶段 / 续算 | `staged-nonlinear.integration.test.ts`、`chain.integration.test.ts` | “阶段 vs 一次性”“链 vs 一次性”的现成断言（如 `staged-nonlinear.integration.test.ts:189,329,447`；`chain.integration.test.ts:292,359,423,455`） |
| 结果投影 | `packages/bio-struct-solver-femrs/src/test-support.ts:55-...` | `toLegacyResult` 可把新 `SolveResult` 投成旧式视图，便于复用旧数值断言；sidecar 适配器也应产出同构 `SolveResult` |
| 文档全链 | `packages/bio-struct-solver-femrs/src/timehist-document.test.ts`、`gravity-elements.integration.test.ts`、`node-axes.integration.test.ts`、`forced-displacement.integration.test.ts` | 从文档→派生→IR→求解的端到端链路，适合验证 sidecar 接入后不破坏派生层 |

**当前没有**的测试：BiO IR/WASM 结果与 sidecar 结果的跨后端对拍。现有 sidecar 测试
只验证协议/解析解；BiO 测试只验证 WASM。两者之间缺一个“同模型、同工况”的对拍层。

## 6. 建议的跨后端对拍测试矩阵（按优先级）

约定：

- 输入：同一份 IR（或等价的 raw `ModelSpec`，由测试侧统一构造/序列化），分别走
  `FemrsSolver`（WASM）和 `FemrsSidecarClient` 原生 sidecar；分析参数、求解器选择
  尽量一致。
- 比较：同一 `protocolVersion` / `kernelVersion` 下，位移、反力、端力、频率等按**相对
  容差**比较；roadmap 已明确“按相对容差对拍（不承诺 bit 级）”
  （`docs/roadmap-solve-backends.md:34`）。建议先取 `1e-9`（同算法、同内核）；
  若一侧走迭代法/不同分解，再按迭代容差放宽并显式注明。振型/屈曲模态的整体符号
  任意，比较应使用绝对值/MAC；参与系数 `Γ` 比较使用 `Γ²` 或有效模态质量。
- 现有 sidecar 解析解测试可作为“单侧正确性”锚点；本节要求增加“双侧对拍”。

| 优先级 | 对拍用例 | 主要断言 | 可复用的 BiO 参照 | 需要先补的 sidecar 能力 |
|---|---|---|---|---|
| P0-1 | `frame3d` 悬臂（轴力 + 弯曲），固定端 + 端结点力 | 位移、反力、端力；与 Timoshenko / 解析解一致 | `femrs.integration.test.ts:82,145`；`solver.test.ts:1099`；sidecar `tests/sidecar.rs:230-354` | 端力结果（若只比位移/反力则当前即可先跑最小切片） |
| P0-2 | 简支梁均布/梯形荷载（`frame3d`） | 跨中挠度、端弯矩/剪力 | `solver.test.ts:2447-2590`；`femrs.integration.test.ts:390` | `ElementLoad` / `setFrameLoad`；端力 |
| P0-3 | 弹簧支座 + 模型级沉降 + 工况级强制位移 | 位移、反力、`springForces`、覆盖关系 | `femrs.integration.test.ts:1828,1908`；`solver.test.ts:2048-2115,2180-2269` | `springForces`、`settlement`、`prescribedDisplacements` |
| P0-4 | 端部释放（简支/连续梁） | 端力、`elementEndDisplacements`、释放端回代转角 | `femrs.integration.test.ts:429,494`；`solver.test.ts:2456,2628-...` | `releases`、`elementEndDisplacements` |
| P0-5 | 模态 + 参与系数 + 自动约束/自动局部基 | 频率/特征值、模态质量归一化、`participation` 的 `Γ²`/累计质量比 | `femrs.integration.test.ts:898`；`solver.test.ts:4922,5338` | `participation`、`autoConstrained`、`autoLocalAxes`、`mass` |
| P0-6 | 屈曲 + P-Δ | 屈曲因子；P-Δ 位移/反力、`converged`、`nearCritical`、`iterationHistory` | `femrs.integration.test.ts:1212,1318`；`solver.test.ts:4947,7972,8170`；sidecar `tests/sidecar.rs:588-...` | 端力/弹簧等结果；P-Δ 诊断字段 |
| P0-7 | `shell4` + 压力/膜荷载；`plate4` / `membrane4` / `plate3` / `membrane3` | 位移、反力、面荷载等效；`autoConstrained` / `autoLocalAxes` | `solver.test.ts:3018,3597,4050,9593`；sidecar `tests/sidecar.rs:230-354` | 对应单元、面荷载/压力、自动字段 |
| P0-8 | 线性实体 `hex8` / `tet4` + 面压 | 位移/反力、`solidStresses` / `solidStressesSkipped` | `solver.test.ts:10206,10225`；`solid.integration.test.ts`、`solid-p52.integration.test.ts` | 实体单元、`facePressures`、应力结果 |
| P0-9 | 温度、初应变、自重、结点局部轴、MPC | 位移/反力/端力；自重总反力；局部轴解析解；刚性连接一致性 | `solver.test.ts:1759-1980,2048-2150,8834-9300,10438-...`；`femrs.integration.test.ts`、`gravity-elements.integration.test.ts`、`node-axes.integration.test.ts` | 对应荷载/约束字段与 `nodeAxes` / `mpcs` |
| P0-10 | 几何非线性静力（`frame3d-corotational` / `frame3d-plastic` / 壳/实体按现有允许路径） | 终态位移/反力/端力、`converged`、`loadFactor`、残差/负主元/失稳标志 | `solver.test.ts:6122,8400`；`staged-nonlinear` 等集成测试 | `nonlinear-static` 分析入口 + 非线性诊断/端力 |
| P0-11 | 弧长法（`frame3d-corotational` 等） | 路径点（`loadFactor`、`displacementNorm`）、极限点、末态 | `solver.test.ts:6190,6637-...` | `arc-length` 入口 + 路径结果 |
| P0-12 | 时程（`frame3d`/`shell4`，时程序列 + 地面运动） | `time`、位移/速度/加速度历史、`peak`；与静力极限/解析解对照 | `solver.test.ts:5612`；`timehist-document.test.ts:244`；`femrs.integration.test.ts:1579,1631` | `time-history` 入口 + 时程荷载/地面运动 + 结果传输 |
| P0-13 | 阶段化与续算链 | 逐阶段累计位移/反力/端力/激活单元/迭代数；链末态与一次性末态一致 | `staged-nonlinear.integration.test.ts:189,329,447,503`；`chain.integration.test.ts:292,359,423,455,512` | 多阶段请求/状态协议；`solve_staged_nonlinear` 映射 |
| P1-1 | 其余单元族：`shell3`、共旋板/膜、`tension-membrane4`、`cable`、`hex8-j2`、`hex8-tl` 等 | 各单元解析解/文献解；材料非线性状态与应力 | 对应 `*.integration.test.ts`、`solver.test.ts` 中单元专项 | 对应单元、材料非线性参数、结果字段 |
| P1-2 | 失败关闭一致性 | 不支持的单元/分析/组合两边都在求解前报错，且不静默降级 | `solver.test.ts` 各拒绝测试；`femrs.integration.test.ts` | 错误码映射、能力协商、未知字段拒绝 |
| P1-3 | 大模型 / 并行 / 内存基准 | 同模型耗时、峰值 RSS、结果大小；`batch_solve` 并行吞吐 | 现有 `bench`（`sidecar.rs:642-676`）与 roadmap 的基准计划（`desktop-memory-strategy.md:52-53`） | 流式/分块结果、取消、性能采集 |

**关于 response-spectrum**：不必单独设 sidecar 用例；在 P0-5 模态对拍通过、
`participation` 一致后，额外断言 BiO JS 的 `computeSpectrumResponse` 输入与输出即可
（对比对象是“同一模态结果 + 同一谱设置”，不是内核新算法）。

## 7. P0 / P1 缺口排序建议

排序原则：先让 sidecar 能**正确表达并返回一个真实的 BiO 模型**，再谈新能力。
这是“能力闭包”的优先级，不是要求一次性实现全部项；实现上可按分析做纵向切片
（例如先把 `linear` 的一个真实模型端到端跑通，再扩展 `modal` / `buckling` / `pdelta`
和其余分析），但 schema 和失败关闭语义应先立住。
“归属”列中：

- **E**：fem-core 已有，sidecar 只是没暴露（含字段/DTO 与入口）。
- **P**：fem-core 已有数学能力，但 sidecar 需要协议/状态/传输设计。
- **N**：需要新的计算或协议/工程能力。
- **O**：应由 BiO 编排层/JS 继续承担，不应搬进 sidecar。

### P0（对齐当前 BiO 契约的必要项）

1. **P0-1 模型/荷载/约束 DTO 对齐** — **E**。把 §3 的 22 类单元、§4.1/§4.2/§4.3 的
   全部字段、§4.6 的分析参数映射到 sidecar 请求；同时明确 `ndf`、节点局部轴、MPC、
   释放、弹簧/沉降、质量源与未知字段的失败策略。这是所有后续对拍和“真实模型可算”的
   前提。可分批实现，但协议 schema 应一次性包含全部单元词表，避免后续破坏性扩展。
2. **P0-2 结果字段对齐** — **E**。补齐 §4.5 中 sidecar 已能算出但未返回的字段：
   端力（含 `bases/types` 与 CSR 结构）、端位移、弹簧力、质量、自动约束/局部基、
   模态参与系数、实体应力、张拉膜结果、P-Δ/非线性/弧长/时程/阶段诊断。
   sidecar 当前的 `linear`/`modal` 已经在内核里拿到其中大部分字段
   （`analysis.rs:449-560`、`modal.rs:145-172,158-159`），这一步主要是序列化，不是算法。
3. **P0-3 补齐 4 个缺失分析入口** — **E**（`response-spectrum` 为 **O**）：
   - `nonlinear-static`、`arc-length`：复用 `solve_static_nonlinear` / `solve_arc_length`；
   - `time-history`：复用 `solve_transient`，并补 `dt/steps/Rayleigh`、时程序列与地面运动；
   - `response-spectrum`：不新增 sidecar 算法，只依赖 P0-2 的模态 `participation`，
     组合仍由 BiO JS 的 `computeSpectrumResponse` 完成（`solver.ts:230-234,2385-2444`）。
   - 同时处理 `p-delta` ↔ `pdelta` 名称映射。
4. **P0-4 阶段 / 续算协议** — **P**。内核已有 `solve_staged_nonlinear` 与状态传递
   （`fem-core/src/staged.rs:286`），但 sidecar 需新增多阶段请求（推荐一次性传完整模型 +
   阶段序列）或状态会话，并让 `batch_solve` 明确保持“独立 job”语义。若首期不做施工
   阶段，可顺延到 P1；但必须记录为已知缺口，不能把 `batch_solve` 误当续算。
5. **P0-5 能力协商 + 大结果传输** — **P**。在 `ready` 或独立请求中声明支持的
   analysis/unit；为大时程/大模型增加分块或流式结果、进度与取消，并补齐逐结果
   provenance。若首期只做小模型静力/模态，这一项可以降级；但若要兑现“原生 sidecar
   突破 wasm 内存墙”的目标，`time-history` 与流式/分块必须同批考虑
   （roadmap 要求：`docs/roadmap-solve-backends.md:31-34`；
   `desktop-memory-strategy.md:40-51`）。
6. **P0-6 失败关闭与错误路径** — **E/P**。把 BiO 适配层的“不能算就显式失败”原则
   搬到 sidecar：不支持的分析/单元/组合、非法参数、未知/多余字段都应有明确错误；
   不要出现“字段被忽略但算出一个看起来正常的结果”。这不是新数值能力，但对防止
   静默降级至关重要。

### P1（不阻塞对齐；包括新能力与后续优化）

1. **P1-1 新计算能力（BiO 与 fem-core 当前都没有）** — **N**：
   - `pushover`（BiO `solver.ts:1339-1344` 未实现；fem-core 无对应入口）；
   - 带壳/板/膜/实体/Link 的阶段化或阶段化释放/弹簧/MPC/nodeAxes（当前两边都拒绝，
     `fem-core/src/staged.rs:286` 的入口只支持杆系；BiO `solver.ts:266-270,281-321`）；
     阶段自重（内核共旋/塑性/共旋桁架不支持 `density > 0`，BiO 适配层也未传 density，见 §4.4）；
   - 时程分析的纯板/纯膜/实体支持（内核时程显式拒绝，见 `transient.rs:309-...` 的
     `ensure_no_plate_or_membrane` 等；BiO 同样受限）；
   - 非线性/模态等路径的结点局部轴与 MPC（当前内核/BiO 仅线性静力支持）；
   - 共旋/塑性单元的原生分布荷载（内核 `set_local_distributed_load` 对它们
     `NOT_IMPLEMENTED`；BiO 在 JS 折算，见 `solver.ts:2696-2698`）；
   - `hex8-tl` 应力恢复、时程能量三分量等；
   - `frame2d`/`truss` 若要在 BiO 中使用，需要扩展 BiO 单元词表或删除该 sidecar 能力。
   这些都不影响当前 8 类/现有边界的对齐；不要把 P1 的新能力混进 P0 的验收。
2. **P1-2 性能与内存治理** — **N**：10 万 / 50 万 DOF 的静力/模态/时程基准、峰值 RSS、
   迭代求解默认策略、结果裁剪/流式写盘；对应 roadmap 的 L3
   （`docs/roadmap-solve-backends.md:43-44`，`desktop-memory-strategy.md:52-62`）。
3. **P1-3 诊断信息与可观测性** — **E**：补齐 P-Δ 放大比/临界因子估计/负主元、非线性
   跳支/失稳诊断等（内核已有，sidecar 只是未传）；为计算书/UI 提供
   provenance 与版本信息。
4. **P1-4 `truss` / `frame2d` 的取舍** — **N/O**：sidecar 当前多出的两类能力如果不进
   BiO 词表，建议在协议文档中明确“内核测试/内部能力”，避免以后误以为 BiO 能直接算。

## 8. 需要先确认的架构问题

1. **sidecar 是“内核级协议”还是“IR 级协议”？** 当前实现是内核级：`ElementSpec` 是
   原始物理参数，没有工况、组合、材料/截面引用、派生语义。推荐继续走内核级：
   BiO 适配层负责 IR→raw spec 的投影、荷载折算、谱组合、组合与溯源；sidecar 只负责
   把 fem-core 能力完整暴露出来。若反过来让 sidecar 接收 IR，则 §4.1 的折算/组合依赖、
   §4.4 的阶段子模型、§4.6 的 provenance 等都要进入 Rust，范围会显著扩大。
2. **能力协商的粒度**：只在握手报版本，还是显式声明 supported analyses / element kinds /
   可选字段？后者能让 BiO 在“选择 sidecar 后端”时提前拒绝而不是求解到一半失败。
3. **是否把 `batch_solve` 当“多工况并行”**：它可以并行独立工况，但不替代续算链；
   施工阶段/非线性续算必须新增多阶段协议或带状态会话。
4. **未知字段策略**：serde 默认忽略未知字段会让“发了但没生效”的风险增加；建议在协议
   版本升级时加入显式校验/拒绝测试。
5. **基线范围**：本矩阵只覆盖 bio `1e16c2b5` 与 fem-rs `4119d83` 的当前 `main`。
   如果团队已有未合并的 sidecar 分支，需要以该分支重新核对本矩阵（尤其是 §2、§3）。
6. **版本闸门**：`FemrsSidecarClient` 当前对 `protocolVersion` / `kernelVersion` 只做
   缺省回填（缺省为 1 / `unknown`），不校验兼容性（`sidecar-client.ts:276-285`）。
   接入前需定“拒绝、回退还是记录告警”的策略，并把实际内核版本写入 provenance；
   否则不同 femrs 构建可能被当成同一后端混用。
