# ADR-0101：非线性 Link 本构与非线性时程积分

- **状态**：已接受（实施中）
- **日期**：2026-12-31
- **影响**：
  - `fem-rs`（workspace 版本 `0.3.10 → 0.4.0`）：Link 非线性本构、切线刚度 / 阻尼、HHT-α 非线性时程、状态提交 / 回退、稳态谐波；
  - `bio-struct-solver-femrs` / sidecar v2：`addNonlinearLink`、`solveNonlinearTransient`、`solveSteadyState` 与 capabilities；
  - `bio-struct-analysis` / `bio-struct-model`：非线性 Link 的 IR 映射、线性/非线性工况分派、`ke/ce` 告警与溯源、结果与耗能输出；
  - `examples/bio-demo-web` / 工作台：非线性时程入口、线性等效口径醒目标注、结果 / 滞回展示；
  - 规范 / 设计插件：中震、大震及减隔震验算的硬门禁——必须校验引用时程的 provenance，拒绝以有效刚度线性时程替代非线性结果。
- **关联**：[ADR-0017](0017-struct-core-and-specializations.md)（分析层与求解器）、[ADR-0021](0021-sign-conventions.md)（局部轴与符号）、[ADR-0049](0049-solid-material-nonlinear-integration.md)（材料非线性先例）、[ADR-0073](0073-cable-catenary-upgrade.md)（非线性索单元）、[ADR-0096](0096-bridge-design-suite-architecture.md)（K9 非线性减隔震为后续内核专项）、[ADR-0099](0099-document-v10-and-migration.md)、[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)、[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)
- **共享契约**：[`docs/plans/struct-link-suite-v10-implementation.md`](../plans/struct-link-suite-v10-implementation.md)

---

## 背景

v9 及更早的 Link 只有线性六对角刚度，`fem-rs` 的时程入口是**常刚度线性积分**。这无法覆盖隔震与消能减震的核心需求：

- 橡胶支座 / 高阻尼橡胶支座的屈服、刚度 / 强度退化与双向剪切滞回；
- 摩擦摆的滑移、速度相关摩擦、起滑与上拔；
- Gap / Hook 的接触与脱离；
- 粘滞阻尼器的速度指数非线性；
- 多折线弹性 / 弹塑性与 Wen 塑性。

[ADR-0096](0096-bridge-design-suite-architecture.md) 已把“非线性减隔震、滞回支座、gap/hook、非线性 F-D 曲线”列为后期内核专项，并指出不能靠 TS 插件硬凑。本轮 v10 提供第一个可落地的通用契约：**Link 属性在文档中声明非线性参数，内核按 SAP 规则用有效刚度做线性分析、用非线性本构做非线性分析**。

关键风险是“看着能算”：如果用线性有效刚度跑非线性 Link 的时程，位移、内力、支座耗能都会与真实滞回差一个量级，且没有报错。因此本 ADR 同时决定求解路径与强制门禁。

---

## 决策

### D1 非线性本构族与参数

本构参数来自 [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md) 的 `LinkDirectionalProps`；每个局部自由度按自己的类型参数独立构造，类型声明了多自由度耦合（如隔震剪切的 U2/U3）时按类型契约耦合处理。

| 本构族 | v10 类型 | 主要参数 | 物理含义 / 线性分析代表值 |
|---|---|---|---|
| 多折线弹性（MLE） | `multi-linear-elastic` | `curve`（位移升序的 F-D 点列）、`stiffness`（初始） | 单调沿骨架曲线、卸载沿原曲线，**无滞回耗能**；线性分析用 `effectiveStiffness` |
| 多折线弹塑性 | `multi-linear-plastic` | `curve`、`hysteresis`（`kinematic` / `takeda` / `pivot`）、`stiffness` | 骨架 + 滞回：Kinematic 为运动硬化；Takeda 含卸载刚度退化；Pivot 含捏拢 / 指向点规则；线性分析用 `effectiveStiffness` |
| Gap | `gap` | `opening`、`stiffness`、可选阻尼 | 初始允许开口，闭合后受压刚度；受拉不传递（可脱离）；线性分析用 `effectiveStiffness` |
| Hook | `hook` | `opening`、`stiffness`、可选阻尼 | 初始允许受拉间隙，拉紧后受拉刚度；受压不传递；线性分析用 `effectiveStiffness` |
| Damper | `damper` | `damping`（C）、`dampingExponent`（α）、`stiffness`（可选并联弹簧） | 力 `F = C·sign(v)·\|v\|^α`（α=1 为线性粘滞）；静力下 v=0，阻尼项不产生力；线性分析用 `effectiveStiffness` / `effectiveDamping` |
| Plastic Wen | `plastic-wen` | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、`yieldExponent`、退化参数 | Wen 光滑滞回：屈服强度 Fy、屈服后刚度比 α、屈服指数 n（n=1 为常见双线性极限），可含刚度 / 强度退化 |
| Rubber Isolator | `rubber-isolator` | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、退化参数 | 橡胶支座（低阻尼）剪切弹塑性；线性分析用 `effectiveStiffness` / `effectiveDamping` |
| HDRB | `high-damping-rubber-isolator` | `stiffness`、`yieldStrength`、`postYieldStiffnessRatio`、退化和滞回参数 | 高阻尼橡胶支座；剪切历史相关、双向耦合、刚度 / 强度退化；线性分析用 `effective*` |
| Friction Isolator | `friction-isolator` | `radius`、`frictionCoefficientSlow/Fast`、`rateParameter`、`uplift`、`upliftClearance` | 摩擦摆：滑移面半径 R 决定回复刚度，摩擦系数随速度由慢 / 快值过渡；可上拔脱离；线性分析用 `effective*` |
| T/C Friction Isolator | `tc-friction-isolator` | 摩擦摆参数 + `tensionStiffness`、`tensionYieldStrength` | 拉压（T/C）摩擦摆：除滑移 / 摩擦外，受拉有独立刚度 / 屈服，允许抗拉；线性分析用 `effective*` |

补充规则：

- `opening` 的符号与 Gap / Hook 的闭合 / 张紧方向以 SAP 定义为准；U 方向为 m、R 方向为 rad。文档不另立相对变形符号，沿用 fem-rs Link 既有相对变形 / 端力约定与 ADR-0021 的 `(u,v,w)`。
- Damper 在**静力**下没有速度项：无并联 `stiffness` 的纯阻尼器静力不产生力，必须在文档 / UI / 结果中说明；有并联弹性刚度时静力只出现弹性力。
- `multi-linear-plastic` 的 `curve` 必须有足够点形成屈服平台；`yieldStrength` / `postYieldStiffnessRatio` 用于 Plastic Wen 与隔震类型，不替代 `curve` 的骨架含义。
- 参数非法（曲线位移非严格升序、刚度为负、α ≤ 0、半径 ≤ 0、摩擦系数为负或 > 1、opening 为负等）在校验阶段报错，不进入 IR。
- 非线性本构是**逐方向**的状态机；使用显式 `curve` / `hysteresis` 的类型不得被近似为线性弹簧。对未实现的方向或组合，派生 / 求解必须显式拒绝。

### D2 `ke/ce`：线性分析与非线性分析的取值规则

`ke` = `effectiveStiffness`（SAP Effective Stiffness），`ce` = `effectiveDamping`（SAP Effective Damping）。

| 分析类型 | 非线性 Link 的取值 | 告警 / 溯源 |
|---|---|---|
| `linear-static` | 使用 `ke`；`ce` 不参与静力 | 结果 warnings 记录 `linkEffectiveStiffnessUsed`（列出 Link 属性 / 方向），provenance 标记使用有效刚度 |
| `modal` | 使用 `ke`（模态刚度）；`ce` 不进入特征值问题 | 同上 |
| `response-spectrum` | 使用 `ke`；`ce` 不产生模态阻尼（除非实现另有全局阻尼规则，须登记） | 同上 |
| 线性 `time-history`（`linearity: 'linear'`） | 按 SAP2000 规则使用 `ke` 与 `ce`（线性积分，不进入非线性本构） | 同上（允许在含非线性 Link 的同一模型里运行小震弹性时程/风振/S2K 对拍，但必须记录 `link-effective-stiffness-used` 告警并在 provenance/UI 标注线性口径；若非线性 Link 的 `ke=0 && ce=0` 需提示该工况下该连接不起作用） |
| `nonlinear-static` | `nonlinear: true` 的方向使用非线性本构；其余方向使用 `ke` / `ce`（阻尼项在静力为零） | 标记本次使用的本构族；纯 Damper 无弹性并联时给出“静力不产生力”说明 |
| `time-history`（非线性） | `nonlinear: true` 的方向使用非线性本构；其余方向使用 `ke` / `ce` 线性项 | 标记非线性积分方式与每个 Link 使用 `effective*` 或非线性本构 |

- 线性分析中的 `ke` / `ce` 是**用户给定的有效值**，不是由非线性参数自动估算的割线刚度；实现不得擅自用 `curve` 端点或 `stiffness` 替算 `ke` / `ce`。
- 结果必须能回答“这次结果里某个 Link 是用有效刚度还是非线性本构算的”：至少以 warnings（`linkEffectiveStiffnessUsed`）和 provenance 记录；UI / 报告在展示非线性 Link 结果时同时显示该口径。
- `effectiveDamping` 的缺省是 0；若用户依赖 `ce` 但未填写，不默认补成 1% / 5%。

### D3 非线性静力：Newton 路径

- `nonlinear-static` 对非线性 Link 使用本构残差与切线刚度，按荷载 / 位移增量做 Newton-Raphson 平衡迭代，直到满足力 / 位移容差。
- 每个增量步在 Link 上使用**试算状态**：迭代中可累积塑性 / 摩擦 / 损伤变量，但只有增量收敛后才 commit；不收敛时 revert 到增量开始状态并缩小增量 / 重试（若实现采用载荷子步控制）。
- 不得在 Newton 不收敛时退回线性 `ke` 继续计算；不得把未收敛结果当作收敛结果提交。
- 既有线性 / 共旋 / 塑性铰 / 索 / 支座弹簧的 `nonlinear-static` 路径不变；本 ADR 只新增 Link 本构进入残差 / 切线。

### D4 非线性时程：HHT-α + Newton

- 入口：`solveNonlinearTransient(dt, steps, rayleighMass, rayleighStiffness, alpha, maxIter, tolerance)`（fem-rs 新增；参数语义见 D6）。
- 时间积分：HHT-α 法，`α ∈ [-1/3, 0]`；`α = 0` 退化为梯形 Newmark（平均加速度）。平衡方程（`F_int` 为含 Link 本构的内力）：
  $$M a_{n+1} + (1+\alpha) C v_{n+1} - \alpha C v_n + (1+\alpha) F_{int}(u_{n+1}) - \alpha F_{int}(u_n) = (1+\alpha) P_{n+1} - \alpha P_n$$
- 每个时间步内用 Newton-Raphson 求解；切线矩阵包含：
  - 结构弹性 / 几何切线（沿用既有单元）；
  - Link 的材料切线（本构对位移的导数）；
  - 速度相关 Link（Damper）的切线阻尼（本构对速度的导数）；
  - 质量项与 Rayleigh 阻尼项。
- 收敛判据由 `maxIter` 与 `tolerance` 控制；收敛判据必须同时覆盖位移增量与残差（实现可定义组合范数，但要写入结果 provenance）。
- **子步二分回退**：某时间步在 `maxIter` 内不收敛时，revert 该步全部 Link 状态到步初，令 `dt ← dt/2`（必要时多次二分）重试；达到实现定义的最小步长 / 最大二分次数仍不收敛时，返回**显式错误**（含步号、时间、Link、方向、残差与已尝试子步），不得输出“看似成功”的部分时程。
- 每一步收敛后 commit 所有 Link 的状态（塑性变形、滞回内变量、摩擦滑移、损伤、历史积分变量、阻尼器速度历史）；回退必须恢复步初状态，不能只恢复位移。
- 线性材料 / 线性 Link 仍可走既有线性时程；非线性时程允许模型同时含线性单元与线性 Link（使用 `ke` / `ce`）。
- `solveTransient` 的旧签名 / 结果对既有模型逐位不变（见 D6 回归要求）。

### D5 阻尼矩阵与 Rayleigh 阻尼

- 有效阻尼矩阵：`C_eff = C_elem(切线阻尼) + rayleighMass · M + rayleighStiffness · K_elastic`。
- `C_elem` 包含：
  - Link 属性中线性方向的 `ce`（或 6×6 `coupledDamping`）；
  - Damper 的切线阻尼 `dF/dv = C·α·|v|^(α-1)`（α=1 时为 C）；
  - 其他类型的速度相关项（如有）。
  对非线性方向，**不得**把 `ce` 与非线性本构的阻尼重复叠加；线性分析里的 `ce` 只在非线性分析中未启用非线性本构的方向上作为线性阻尼使用。
- `rayleighStiffness` **只作用在弹性刚度 `K_elastic` 上**，不作用在非线性切线刚度上；否则会在屈服 / 滑移段产生虚假数值阻尼，改变滞回耗能。
- `K_elastic` 取 Link 的初始 / 弹性刚度（`stiffness`，缺省 `effectiveStiffness`）与线弹性单元的刚度；不含几何非线性切线。
- 质量矩阵包含 Link 的 `mass` / `rotInertia` 与既有单元质量；`rayleighMass` 项按同一质量矩阵装配。
- HHT-α 的数值阻尼与物理阻尼 / 滞回耗能分开记账；能量输出必须能区分数值耗散与真实耗能（见 D7）。

### D6 fem-rs 0.4.0 接口要点

- workspace 版本从 `0.3.10` 升到 **`0.4.0`**（`Cargo.toml` / 各 crate 同步；若使用 workspace 版本则改一处），并同步 npm / wasm / 原生 sidecar 的版本与 capabilities。
- 新增 / 扩展接口（wasm 与 sidecar v2 都要暴露，旧接口保留）：
  1. `addLinkEx(id, n1, n2, paramsJson)`：线性 Link 扩展；`paramsJson` 含 `k[6]`、`c[6]`、`beta`、`axes`（3×3 或 9 个数）、`mass`、`rotInertia[3]`、`pDelta[4]`、可选 `coupledStiffness[36]` / `coupledDamping[36]`；`k` / `c` 非负有限；耦合矩阵对称且（默认）半正定；有完整矩阵时 `K_global = Rᵀ K_local R`。
  2. `addNonlinearLink(id, n1, n2, type, paramsJson)`：`type` 为 ADR-0100 的 10 个非线性类型之一；`paramsJson` 至少含 `directions`（字段同 `LinkDirectionalProps`）、`mass`、`rotInertia`、`beta`、`axes`、`pDelta`；内核按 `directions[dof]` 构造本构。
  3. `solveNonlinearTransient(dt, steps, rayleighMass, rayleighStiffness, alpha, maxIter, tolerance)`：HHT-α + Newton + 子步二分 / commit-revert；结果至少含 `time`、`displacements`、`velocities`、`accelerations`、`reactions?`、`linkForces?`、`energy`，与现有 `TransientResultJs` 兼容；扩展字段可新增。
  4. `solveSteadyState(frequencies, optionsJson)`：频域复阻抗 / 复刚度求解，支持 `frequencyDependent` 的每频率 6×6 刚度 / 阻尼；返回各频率复位幅值 / 相位（或实 / 虚部）。
- 旧 `addLink` 与旧 `solveTransient` 的签名、默认行为与结果对既有模型逐位不变；新能力不得改变旧模型的选择路径（按能力 / 参数显式选择新入口）。
- sidecar capabilities 必须列出新增能力，远程 / 原生 / WASM 后端缺失时明确返回不支持，不能静默回退到旧的线性入口。
- 求解失败（不收敛、步长不足、无此类型、参数非法）必须返回可判别的错误码 / 消息，不得只返回空结果或 0 结果。

### D7 结果、耗能与滞回输出

- 非线性时程结果在现有 `TransientResultJs` 基础上增加（均为可选或新增字段，不破坏旧读取方）：
  - `time`、`displacements`、`velocities`、`accelerations`（节点自由度）；
  - `reactions?`（约束反力）；
  - `linkForces?`：每个 Link 在每个时间步的局部 6 分量端力（或等价的单元内力），能按 Link id / 自由度读取；
  - `energy`：按时间步输出 `kinetic`、`elastic`（应变能）、`damping`（粘滞 / Rayleigh）、`hysteretic`（Link 滞回耗能）、`external`（外力功）、`numerical`（HHT-α 数值耗散，能分离时）、`residual`（能量残差）等分量；
  - Link 滞回 / 状态历史：每个非线性 Link 的方向力–位移历程、塑性位移 / 摩擦滑移 / 损伤 / 退化状态、是否达到屈服 / 滑移 / 脱离 / 上拔；至少应能驱动结果 UI 绘制滞回曲线。
- 能量核验：无阻尼弹性自由振动时总能量相对漂移应在数值容差内（验收阈值见 D8）；HHT-α 的数值耗散单独记账，不能混进物理阻尼 / 滞回耗能。
- 线性时程的旧结果字段保持逐位不变；新字段只在非线性时程结果中出现（或存在但为空时明确表示“未输出 / 不适用”，不得用 0 伪装）。

### D8 线性/非线性时程分层规则与中震 / 大震设计门禁（2026-12-31 修订）

原稿曾将“含非线性 Link 禁止线性时程”设为模型级求解硬门禁，但与 SAP2000 的标准工程实践冲突：真实工程（如带阻尼器或隔震支座的大跨/高层模型及 S2K 往返对拍模型）常在**同一模型文件**里同时定义小震弹性时程（线性 `ke`/`ce`）和中震/大震减隔震时程（非线性本构）。修订为**分析层对齐 SAP2000、设计验算层做硬门禁**的两层策略：

- **分析 / 求解层（对齐 SAP2000，按工况 `linearity` 分派）**：
  - `time-history` 工况按其自身 `spec.linearity` 分流：`linearity: 'linear'`（或缺省）走 `solveTransient`，对非线性 Link 使用 `ke` / `ce`（绝不进入非线性本构，也不静默切换到非线性积分）；`linearity: 'nonlinear'` 走 `solveNonlinearTransient` 并对 `nonlinear: true` 的方向启用真实非线性本构。
  - 当模型含启用了非线性本构的 Link 且存在任意线性工况（含线性静力、模态、反应谱、P-Δ 线性装配及线性 `time-history`）时，派生/结果必须输出 `link-effective-stiffness-used` 警告并写入结果 provenance（明确标明 `linearity` 与受影响的 Link 列表），UI 结果面板必须醒目标注“线性等效刚度，未计入非线性本构”；若某非线性 Link 的 `effectiveStiffness = 0 && effectiveDamping = 0`（如仅填非线性参数的粘滞阻尼器），应额外提示其在线性工况下不提供刚度与阻尼。
- **设计 / 规范验算层（中震 / 大震与减隔震硬门禁）**：
  - **中震 / 大震**（设防地震 / 罕遇地震）及隔震 / 消能减震性能验算必须使用非线性时程结果，严禁以 `ke` / `ce` 的线性时程结果冒充非线性或作为减隔震验算依据。
  - 设计 / 规范插件在执行上述验算或出具报告时，**必须**检查所引用时程结果的 provenance（积分方式 / `linearity`）；若模型含非线性 Link 而引用结果为线性时程，验算必须**硬拒绝 / 报告标为无效**，不得给出“通过”。
- 线性静力 / 模态 / 反应谱同样按 D2 使用 `ke` / `ce` 并标记 `linkEffectiveStiffnessUsed`，不替代非线性时程验收。

### D9 测试与验收

- 每个非线性本构至少一个单自由度 / 手算解析解对拍：MLE 折线、Gap 闭合 / 脱离、Hook 张紧、Damper 谐波（α=1 与 α≠1）、Plastic Wen 屈服 / 滞回、Kinematic / Takeda / Pivot 滞回、橡胶 / HDRB 剪切、摩擦摆滑移与上拔、T/C 摩擦受拉。
- 非线性时程：收敛测试、不收敛强制二分测试、最小步长失败返回错误、每步 commit / revert 状态一致性；HHT-α 在 `α=0` 时退化为梯形 Newmark 的对照。
- 能量：无阻尼自由振动能量漂移；滞回环面积与解析 / 逐步积分对照；Rayleigh 刚度项只作用于弹性刚度（构造一个“若用切线刚度就会改变耗能”的反例测试）。
- 旧模型回归：v9 线性 Link 模型迁移到 v10 后，结果与 v9 逐位一致；`addLink` / `solveTransient` 的 baseline hash 不变；含 Link 的旧 S2K 模型（纯 Linear）往返后参数与结果一致。
- S2K / CSI Group 6 算例对照与 round-trip 验收见 [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)。

---

## 被否方案

1. **非线性 Link 在线性 / 时程分析中一律用 `ke` 近似。** 对隔震 / 阻尼器会给出数量级错误的位移与耗能，且用户无法从结果看出；必须区分线性分析与非线性分析，并在结果中溯源。
2. **含非线性 Link 时自动把线性时程静默切成非线性积分。** 会改变用户明确要求的分析口径与结果缓存；必须严格按工况 `linearity` 执行，并把线性等效口径显式写入告警、provenance 与 UI。
3. **在分析/求解层一刀切禁止含非线性 Link 的模型运行线性时程。** 会破坏 SAP2000 的标准多工况建模工作流（同一模型同时跑小震弹性时程与大震非线性时程）及 S2K 往返对拍；正确边界是分析层对齐 SAP2000（放行 + 强告警 + 溯源），安全硬门禁落在中震/大震及减隔震设计验算层。
4. **不收敛时用更小容差继续、或接受未收敛步。** 会污染滞回状态并给出不可复现的结果；必须回退 / 二分，最小步长仍失败则报错。
5. **用 `effectiveDamping` 代替 Damper 的切线阻尼。** 只在特定频率 / 幅值下近似成立，非线性时程的耗能会错；必须使用本构切线。
6. **Rayleigh 刚度项作用于非线性切线刚度。** 屈服 / 滑移后会产生额外虚假阻尼，改变滞回耗能；Rayleigh 刚度项只作用于弹性刚度。
7. **只输出节点位移，不输出 Link 力 / 滞回 / 能量。** 无法验证本构与能量守恒，也无法做隔震 / 消能验收；必须输出 Link 力、状态与能量分量。
8. **非线性 Link 只在内核实现，不暴露 sidecar capabilities。** 原生 / WASM / 远程后端行为不一致，用户会在不同机器得到不同结果；必须同时暴露并显式报告不支持。
9. **把中震 / 大震时程的线性 `ke` 结果当作非线性结果提交。** 规范 / 设计结论会偏危险；必须在设计/规范验算层拒绝并在报告中标记。
10. **用线性化等效刚度 + 等效阻尼做“等效线性化”时程并宣称与非线性等价。** 等效线性化可作为另行定义的近似方法，但不能冒充非线性时程；本 ADR 不做该近似。

---

## 后果与风险

- **正向**：v10 首次具备可用的非线性 Link 族与非线性时程；隔震 / 消能 / Gap-Hook / 阻尼器模型可在通用底座中求解；线性分析与非线性分析的口径差异显式可查。
- **代价 / 风险**：
  1. 非线性求解的收敛性、步长控制与状态管理是长期维护面；参数非法或本构病态可能频繁触发回退，需要清晰的诊断。
  2. 非线性时程结果体积远大于线性（每步 Link 力 / 滞回 / 能量），需沿用结果保留策略并限制默认输出粒度。
  3. 中震 / 大震及减隔震硬门禁落在设计/规范验算层（读取时程结果 provenance 的积分方式）；分析层则靠 `link-effective-stiffness-used` 告警与 UI 口径标注防止误读，不阻断合法的弹性时程工况。
  4. HDRB / T/C Friction 的参数细节与 S2K 分表依赖真实 SAP 导行核实；未核实前以显式“不支持 / 待核实”呈现。
  5. 非线性静力只保证 Newton 路径；Pushover 的位移控制、弧长、塑性铰混合等后续能力不在本 ADR 的交付范围（与 ADR-0096 K9 的后续项一致）。
- **回滚**：fem-rs 0.4.0 是内核版本升级；回退到 0.3.x 会失去非线性 Link 能力，v10 文档中的非线性 Link 将无法求解（应显式报不支持，不得静默按线性）。v10 文档本身不回退到 v9（ADR-0099）。

---

## 实施现状（2026-12-31）

- **内核 0.4.0 已实现**：`LinkEx`（局部轴/beta/coupled 6×6/质量/转动惯量/自重/阻尼/频变属性；`fixed` 通过 MPC）、`NonlinearLink` 逐自由度本构（`multi-linear-elastic`、双线性 kinematic `multi-linear-plastic`、`gap`、`hook`、`damper`、`plastic-wen`、`rubber-isolator` 双轴随动硬化、`high-damping-rubber-isolator` 等效双轴随动硬化、`friction-isolator`、`tc-friction-isolator`）、单元阻尼矩阵与线性瞬态叠加、HHT-α + Newton 非线性瞬态（时间子步二分 `revert()`/`commit()`）、稳态谐波求解器（复数增广实数稀疏 LU）、wasm/sidecar v2 新入口与能力位；`cargo test --workspace` 1014 passed。
- **BiO 已接入**：Link 属性派生（effective 线性 vs 非线性分派）、线性工况/线性时程使用 `effectiveStiffness/effectiveDamping` 并给模型级 `link-effective-stiffness-used` warning、`nonlinear-static` 与 `time-history linearity='nonlinear'` 走非线性 Link / `solveNonlinearTransient`；fake-backend 适配测试与真实 0.4.0 LinkEx/非线性静力/非线性时程接口冒烟已通过。
- **明确未实现（显式 `NOT_IMPLEMENTED` 或拒绝，不静默降级）**：
  - `takeda` / `pivot` 滞回、`multi-linear-plastic` 多于 2 点的多线骨架；
  - `high-damping-rubber-isolator` 不是 CSI `S-TN-LNK-001` 的 DHI 变形历史积分模型，仅为等效双轴随动硬化；`stiffnessDegradation`/`strengthDegradation` 非零显式报错；
  - `pDelta` 几何刚度未实现（非零报 `NOT_IMPLEMENTED`）；
  - `fixed` 仅支持 MPC 路径（线性静力等），模态/瞬态/非线性/反应谱/P-Δ/弧长显式拒绝；
  - BiO 的 `steady-state` 工况仍保留 `NOT_IMPLEMENTED_CASE_TYPES`（内核已有求解器但核心工况/派生/适配/UI 尚未接完，留待后续）；
  - 非线性时程 Link 局部力 `linkForces` / `cutbacks` 仅在适配层结果类型声明，核心 `TimeHistoryOutcome` 尚未暴露；
  - 摩擦摆速度相关摩擦系数未提供速度导数切线；非线性瞬态能量为近似式；二分时结果时间点为实际接受子步。

---

## 关联

- 文档版本与迁移：[ADR-0099](0099-document-v10-and-migration.md)
- Link 属性契约 / 局部轴：[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)
- S2K Link 与验收：[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)
- 分析分层与内核：[ADR-0017](0017-struct-core-and-specializations.md)、[ADR-0073](0073-cable-catenary-upgrade.md)、[ADR-0079](0079-v0111-femrs036-audit-remediation.md)
- 材料非线性先例：[ADR-0049](0049-solid-material-nonlinear-integration.md)
- 桥梁非线性专项背景：[ADR-0096](0096-bridge-design-suite-architecture.md)
