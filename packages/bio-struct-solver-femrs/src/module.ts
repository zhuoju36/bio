/**
 * femrs WASM 模块的**结构化类型**。
 *
 * 只声明适配层真正用到的那部分方法，
 * 这样适配层不依赖 femrs 的具体包形态（nodejs / web / bundler 目标产物不同），
 * 也便于用替身做单元测试。
 *
 * 实际签名以 `femrs/crates/fem-wasm/src/lib.rs` 为准。
 */

/** 静力分析结果。 */
export interface FemrsStaticResult {
  readonly displacements: Float64Array
  readonly reactions: Float64Array
  readonly mass: Float64Array
  readonly nDofs: number
  readonly nSystemDofs: number
  /**
   * **弹簧支座反力**（长度 = 总自由度数）。
   *
   * 内核约定（`fem-core/src/analysis.rs` 的 `LinearResult::spring_forces`）：
   * `springForces[d] = k·u`，即**结构作用在弹簧/地面上的力**（与位移同号）；
   * 它出现在 {@link reactions} 里时是 `−k·u`，两者反号。只有挂了弹簧的自由度非零。
   *
   * **可选**：早于弹簧支座的 femrs 产物没有这个字段；缺了就当作"该求解器不导出
   * 弹簧反力"，而不是补一组 0（那会把"没算"写成"弹簧力为零"）。
   */
  readonly springForces?: Float64Array
  /**
   * **逐单元端力**（按单元顺序拼接的 `Float64Array`，与 {@link elementIds} 一一对应）。
   *
   * 第 `i` 个单元的端力 = `elementForces.slice(offsets[i], offsets[i+1])`。
   *
   * ⚠️ **口径随单元类型变**，不是一个统一的"局部端力"：
   * - `frame3d` / `frame2d`：**局部**坐标 12 元组（`local = T · f_int`，节点作用在单元上的力）；
   * - `link`：**SAP2000 局部** `(u, v, w)` 12 元组（`Link::local_end_forces`；零长
   *   且 `beta = 0` 时与全局系重合）；
 * - `shell4` / 共旋板壳：**全局**节点分量（元组长度也不同，壳是 24）；
 * - `frame3d-corotational` / `truss-corotational`：**变形后局部**端力
 *   （梁柱 12 元组、桁架 `2·ndim` 元组；见 {@link FemrsNonlinearResult} 的说明）。
   *
   * BiO 适配层会逐单元标 `bases/types`（`ElementLocalEndForces`），下游**必须**读这两个字段，
   * 禁止假设全表同一口径。符号约定抄自内核 rustdoc（`fem-core/src/analysis.rs`）：
   * 端力 = **节点作用在单元上的力**（`f_int = K·u − f_equiv`），单元作用在节点上取其相反数；
   * frame3d 轴力 `N = −local[0] = +local[6]`（拉正），扭矩 `T = −local[3] = +local[9]`。
   *
   * **可选**：内核在导出端力之前构建的产物、以及单元测试里的替身模块都没有这个字段。
   * 三者（本字段、`elementForceOffsets`、`elementIds`）要么全有、要么全无。
   */
  readonly elementForces?: Float64Array
  /**
   * 端力偏移量（`Uint32Array`，长度 = 单元数 + 1，首元素恒为 0）。
   *
   * 第 `i` 个单元的端力区间为 `[offsets[i], offsets[i+1])`。
   * 与 {@link elementForces} 同时出现或同时缺省。
   */
  readonly elementForceOffsets?: Uint32Array
  /** 单元编号（`Uint32Array`，顺序与内核 `Model::elements` 一致）。与端力同时出现或同时缺省。 */
  readonly elementIds?: Uint32Array
  /**
   * **逐单元端部位移**（CSR 式扁平数组，偏移见 `elementEndDisplacementOffsets`）。
   *
   * 与 `elementForces` 共用 `elementIds` 与同一套单元顺序：
   * - `frame3d`：**局部坐标**下的 12 元组 `[u,v,w,rx,ry,rz] × 2`。被端部释放的
   *   自由度上是**回代得到的真实端部位移** `u_b`（不是节点位移向量上的 0），
   *   与"释放端力恒为 0"配套；画变形图/内力图必须用它（铰接节点转角不是物理量）；
   * - 其它单元（壳 / Link / 桁架）：**全局节点分量**（与 `displacements` 在该单元
   *   自由度上的分量相同）。
   *
   * **可选**：早于该出口的 femrs 产物没有这两个字段；它们与
   * `elementEndDisplacementOffsets` **同时出现或同时缺省**。
   */
  readonly elementEndDisplacements?: Float64Array
  /**
   * 端部位移偏移量（`Uint32Array`，长度 = 单元数 + 1，首元素恒为 0）。
   *
   * 与 {@link elementEndDisplacements} 同时出现或同时缺省；通常与
   * `elementForceOffsets` 相同（同一单元的自由度数）。
   */
  readonly elementEndDisplacementOffsets?: Uint32Array
  /**
   * **被内核零刚度自动约束的全局自由度编号**（升序；P4.1 纯板 / 纯膜）。
   *
   * 编号 `d = nodeIndex * ndf + comp`（`nodeIndex` 从 0 开始，按模型结点顺序）。
   * 这些不是用户显式加的支座：它们是纯板 / 纯膜声明无刚度、装配后
   * `diag(K) == 0`、无弹簧/MPC、且没有外荷载的分量，内核按隐式固定处理。
   *
   * **可选**：早于 P4.1 的 femrs 产物没有这个字段；缺了就当作"没有自动约束
   * 需要报告"（模型里没有纯板 / 纯膜时内核也会给空数组）。
   */
  readonly autoConstrained?: Uint32Array
  /**
   * **倾斜纯板 / 纯膜的自动结点局部基**（P4.2；内核 `StaticResult.autoLocalAxes`）。
   *
   * 每个结点 9 个（行主序 `e1/e2/e3`），结点号在
   * {@link autoLocalAxisNodes}；轴对齐模型里两个数组都是空的。
   * 与 {@link autoConstrained} 配套：倾斜结点的约束分量按这里的局部基解释。
   *
   * **可选**：早于 P4.2 的 femrs 产物没有这个字段；缺了就当作"内核没有导出
   * 自动局部基"，不是"没有倾斜面"。
   */
  readonly autoLocalAxes?: Float64Array
  /** 自动局部基对应的结点号（与 {@link autoLocalAxes} 同时出现/缺省）。 */
  readonly autoLocalAxisNodes?: Uint32Array
}

/**
 * **P-Δ（二阶）分析结果**（`solvePDelta`；对应内核 `solve_p_delta`）。
 *
 * 字段与 {@link FemrsStaticResult} 对齐（位移 / 反力 / 弹簧反力 / 端力三件套），
 * 外加几何刚度回代的迭代诊断。端力口径与线性路径**相同**：
 * `frame3d` / `link` 是局部 12 元组（link 为 SAP2000 `(u,v,w)`）、`shell4` 是全局节点分量
 * （内核 `finalize` 用同一个 `local_end_forces`），所以 BiO 侧按线性路径标注。
 */
export interface FemrsPDeltaResult {
  /** 最终（或最后一轮稳定）构形的全局位移，长度 = 总自由度数。 */
  readonly displacements: Float64Array
  /** 支座反力（含 `K_g·u` 项），长度 = 总自由度数。 */
  readonly reactions: Float64Array
  /** 弹簧反力 `k·u`（与位移同号 = 结构作用在地面上；仅弹簧自由度非零）。 */
  readonly springForces: Float64Array
  /**
   * 逐单元端力（CSR values，顺序 = `Model::elements`；口径与线性路径相同）。
   *
   * 由最终位移恢复：一阶弹性端力 `K_L·u` **加上**几何刚度项 `K_g(u)·u`。
   * 轴力与一阶相同，弯矩/剪力是二阶值。
   */
  readonly elementForces: Float64Array
  /** 端力偏移量（长度 = 单元数 + 1，首元素恒为 0）。 */
  readonly elementForceOffsets: Uint32Array
  /** 单元编号（顺序 = 内核 `Model::elements`）。 */
  readonly elementIds: Uint32Array
  /** 实际执行的几何刚度回代轮数。 */
  readonly iterations: number
  /** 是否收敛；false 时位移是最后一轮值，**不能当平衡解用**。 */
  readonly converged: boolean
  /** 是否接近临界荷载（位移放大异常大或迭代不收敛）；true 时结果不可用于设计。 */
  readonly nearCritical: boolean
  /**
   * 每轮迭代的位移相对变化 `‖u_k − u_{k−1}‖/‖u_k‖`（诊断，长度 = {@link iterations}）。
   *
   * 第 1 项天然可以很大（相对线性解的一次修正），**收敛性看最后一项**。
   */
  readonly iterationHistory: Float64Array
}

/**
 * 模态参与系数（内核 `ModalResultJs.participation`）。
 *
 * 布局与 `bio-struct-analysis` 的 `ModalParticipation` 一致：`[mode][dir]` 展平，
 * `dir: 0 = X, 1 = Y, 2 = Z`。**不在这里重新解释数值**——尤其是振型整体符号任意，
 * `factors` 会随内核符号变号；适配层只做搬运，组合只用 `Γ²` / 双线性型。
 */
export interface FemrsModalParticipation {
  /** 每阶每方向参与系数 `Γ`（长度 = numModes × 3）。 */
  readonly factors: Float64Array
  /** 每阶每方向有效模态质量 `Γ²`（kg，布局同上）。 */
  readonly effectiveMass: Float64Array
  /** 各方向累计质量参与比（长度 3）。 */
  readonly cumulativeRatio: Float64Array
  /** 逐阶累计质量参与比（长度 = numModes × 3）。 */
  readonly cumulativeRatios: Float64Array
  /** 各方向总质量（kg，长度 3）。 */
  readonly totalMass: Float64Array
  /** 返回的模态阶数。 */
  readonly numModes: number
  /** 方向数（恒为 3）。 */
  readonly numDirs: number
}

/** 逐模端力 / 反力的内核显式缺项（`{quantity, reason}`；与 sidecar `meta.modeForces.omitted` 同形）。 */
export interface FemrsModeForceOmission {
  /** 稳定量名（0.3.2：`element-stresses` / `von-mises` / `spring-reactions` / `mode-reactions` / `mode-element-forces`）。 */
  readonly quantity: string
  readonly reason: string
}

/**
 * 逐模态端力 / 支座反力（`solveModalWithForces` 的 `modeForces`；ADR-0075 决策 3）。
 *
 * 布局与内核 wasm `ModalForcesJs` / sidecar v2 的 `meta.modeForces` 一致：
 *  - `elementIds` / `elementForceOffsets` 与静力 `elementForces` 同口径（单元顺序 = 模型单元顺序）；
 *  - `modeElementForces` 按模态展平，模态偏移见 `modeElementForceOffsets`（长度 = 模态数 + 1）；
 *  - `modeReactions` 为 `[mode][globalDof]` 展平（长度 = 模态数 × nDofs）。
 *
 * **可选**：早于 0.3.2 的 WASM 产物没有 `solveModalWithForces`，结果里也就没有本字段；
 * 原生 sidecar 只有在握手 `features` 含 `modal.mode-forces` 且请求了 `includeModeForces`
 * 时才会带它。缺省 = 内核未提供，适配层据此写成显式 omissions，**不补零**。
 *
 * `elementTypes` / `elementBases` 只在原生 sidecar 的 `meta` 里给出（WASM 不提供）；
 * 适配层用它们核对从分析模型派生出的单元类型 / 端力口径。
 */
export interface FemrsModeForces {
  /** 是否包含逐模力 / 反力（`solveModal` 为 `false`）。 */
  readonly included: boolean
  /** 逐模端力表是否可用；`false` 时 `modeElementForces` 为空，原因见 `omitted`。 */
  readonly elementForcesAvailable: boolean
  /** 逐模反力表是否可用；`false` 时 `modeReactions` 为空，原因见 `omitted`。 */
  readonly reactionsAvailable: boolean
  /** 单元编号（顺序 = 模型单元顺序）；端力表不可用时可能为空数组。 */
  readonly elementIds?: Uint32Array
  /** 每个单元端力的偏移（长度 = 单元数 + 1；端力表不可用时为空数组）。 */
  readonly elementForceOffsets?: Uint32Array
  /** 逐模端力展平值。 */
  readonly modeElementForces?: Float64Array
  /** 逐模端力的按模态偏移（长度 = 模态数 + 1；端力表不可用时为空数组）。 */
  readonly modeElementForceOffsets?: Uint32Array
  /** 逐模反力（`模态数 × nDofs` 展平）。 */
  readonly modeReactions?: Float64Array
  /** 反力有效的全局自由度（升序）。 */
  readonly reactionDofs?: Uint32Array
  /** 被显式省略的弹簧支座自由度（升序；反力表中为 0 不代表反力为 0）。 */
  readonly omittedReactionDofs?: Uint32Array
  /** 显式未提供的量及原因。 */
  readonly omitted?: readonly FemrsModeForceOmission[]
  /** 原生 sidecar 的 `meta.elementTypes`（与 `elementIds` 同序）；WASM 缺省。 */
  readonly elementTypes?: readonly string[]
  /** 原生 sidecar 的 `meta.elementBases`（`local` / `global`）；WASM 缺省。 */
  readonly elementBases?: readonly string[]
  /**
   * 逐模力对应的模态阶数。原生 sidecar 为 `meta.modeForces.numModes`，WASM 为
   * `modeForces.numModes`（旧产物可能缺省，此时由 `modes.length` 得知）。
   */
  readonly numModes?: number
}

/** 模态分析结果（`solveModal`；对应内核 `solve_modal_js`）。 */
export interface FemrsModalResult {
  /** 固有频率（Hz，升序）。 */
  readonly frequencies: Float64Array
  /** 特征值 `λ = ω²`（rad²/s²），与频率一一对应。 */
  readonly eigenvalues: Float64Array
  /** 振型：每个长度 = 总自由度数（被约束自由度为 0，质量归一化）。 */
  readonly modes: readonly Float64Array[]
  /** 子空间迭代次数。 */
  readonly iterations: number
  readonly converged: boolean
  /**
   * 参与系数 / 有效模态质量。
   *
   * **可选**：旧内核产物没有该字段。模态分析本身不依赖它（照常给频率/振型）；
   * 但反应谱分析**必须**有它——适配层遇缺省会显式失败，不会用 `Γ=1` 近似。
   */
  readonly participation?: FemrsModalParticipation
  /**
   * **被内核零刚度自动约束的全局自由度编号**（P4.1 纯板 / 纯膜）。
   *
   * 与 `solveStatic().autoConstrained` 同一口径；这些自由度不进入特征值问题，
   * 其上的集中质量随自由度一起消去。**可选**（旧产物没有该字段）。
   */
  readonly autoConstrained?: Uint32Array
  /** 倾斜纯板 / 纯膜的自动结点局部基（P4.2；口径同 {@link FemrsStaticResult.autoLocalAxes}）。 */
  readonly autoLocalAxes?: Float64Array
  /** 自动局部基对应的结点号（与 {@link autoLocalAxes} 同时出现/缺省）。 */
  readonly autoLocalAxisNodes?: Uint32Array
  /**
   * 逐模态端力 / 支座反力（`solveModalWithForces` 才填充）。
   *
   * **可选**：早于 0.3.2 的产物没有该字段；`solveModal` 在 0.3.2 上返回
   * `included = false`。缺省 / `included=false` = 内核没有提供逐模力，适配层
   * 写成显式 omissions，不由位移幅值反推、不补零。
   */
  readonly modeForces?: FemrsModeForces
}

/**
 * 一个实体应力点（内核 `solidStresses(disp)` 的 JS 对象）。
 *
 * `sigma = [σxx, σyy, σzz, τxy, τyz, τzx]`（Pa，拉为正），与材料矩阵的工程应变
 * 顺序一一对应；`xi/eta/zeta` 是参数坐标。
 *
 * `equivalentPlasticStrain` / `plastic` 只由 `hex8_j2`（P5.2b）给出；线性实体
 * 返回 `null` / `false`（此处在类型上如实表达为可缺省，适配层只在数值 / 布尔
 * 存在时透出，保证既有 hex8 / tet4 结果对象逐位不变）。
 */
export interface FemrsSolidStressPoint {
  readonly xi: number
  readonly eta: number
  readonly zeta: number
  readonly sigma: readonly number[]
  readonly vonMises: number
  readonly equivalentPlasticStrain?: number | null
  readonly plastic?: boolean
}

/**
 * 一个实体单元的应力恢复结果（P5.1；P5.2b 增加 `hex8_j2`）。
 *
 * - `points`：hex8 为 8 个 2×2×2 Gauss 点，tet4 为 1 个常应变点，
 *   hex8_j2 为 8 个 Gauss 点（已提交塑性状态的返回映射应力）；
 * - `centroid`：参数原点 `(0,0,0)` 处的代表值（tet4 与积分点相同）。
 */
export interface FemrsSolidStress {
  readonly element: number
  readonly kind: 'hex8' | 'tet4' | 'hex8_j2'
  readonly points: readonly FemrsSolidStressPoint[]
  readonly centroid: FemrsSolidStressPoint
}

/**
 * 一个张拉膜单元的结果（P4-B；内核 `tensionMembraneResults(disp)` 的 JS 对象）。
 *
 * **元素级代表值**（2×2 Gauss 点按 `detJ` 面积加权平均），不是逐点场：
 * 结果面板"每个面一个值"与它一致。`nx/ny/nxy` 是**单位宽度膜力**（N/m），
 * 口径是 TL 格式的**第二 Piola–Kirchhoff 应力合力**（`S·t`），小应变下与
 * Cauchy 膜力相差 O(ε)。`slack === true` 时所有分量恒为 0。
 */
export interface FemrsTensionMembraneResult {
  readonly element: number
  readonly nx: number
  readonly ny: number
  readonly nxy: number
  readonly sigmaX: number
  readonly sigmaY: number
  readonly tauXY: number
  readonly principalMax: number
  readonly principalMin: number
  readonly slack: boolean
  readonly area: number
}

/**
 * 一个悬链线索单元（`CatenaryCable`）的结果（`catenaryResults(disp)` 的 JS 对象）。
 *
 * - `endForce1` / `endForce2` 是**节点作用在索上的力**（全局三分量，N）；
 * - `tension1` / `tension2` 是两端张力标量（N），`minTension` 是沿程最小张力；
 * - `slack` 只在 `w_eff = 0` 且弦长 ≤ L_s 时为 true；有分布荷载时内核恒报 Taut。
 */
export interface FemrsCatenaryResult {
  readonly element: number
  readonly endForce1: Float64Array
  readonly endForce2: Float64Array
  readonly tension1: number
  readonly tension2: number
  readonly minTension: number
  readonly slack: boolean
}

/** 线性特征值屈曲结果（`solveBuckling`；对应内核 `solve_buckling_js`）。 */
export interface FemrsBucklingResult {
  /** 屈曲因子（升序，只含正值）：临界荷载 = 因子 × 参考工况荷载。 */
  readonly factors: Float64Array
  /** 屈曲模态：每个长度 = 总自由度数。 */
  readonly modes: readonly Float64Array[]
  readonly iterations: number
  readonly converged: boolean
}

/**
 * 瞬态动力分析结果（`solveTransient`；对应内核 `solve_transient_js`）。
 *
 * 内核把 `js_sys::Array` 当普通 JS 数组交给调用方，因此这里按
 * `readonly Float64Array[]` 声明（运行时的每个元素就是 `Float64Array`）。
 *
 * - `time`：长度 = `steps + 1`（含 t = 0），单位 s；
 * - `displacements[s]` / `velocities[s]` / `accelerations[s]`：长度 = **总自由度数**
 *   （全局数组，被约束自由度为 0）；
 * - `energy`：长度 = `steps + 1`，每一步的**总**能量
 *   `½u̇ᵀMu̇ + ½uᵀKu`——内核不拆分动能 / 应变能，也没有阻尼耗散项。
 */
export interface FemrsTransientResult {
  readonly time: Float64Array
  readonly displacements: readonly Float64Array[]
  readonly velocities: readonly Float64Array[]
  readonly accelerations: readonly Float64Array[]
  readonly energy: Float64Array
  /**
   * 弹簧支座反力历史（`solveNonlinearTransient` 起导出；旧 `solveTransient`
   * 产物没有该字段）。缺省 = 求解器没有导出，不是"弹簧力为零"。
   */
  readonly springForces?: readonly Float64Array[]
  /**
   * 非线性时程每步的 Link 局部端力 + 局部相对变形展平（每 Link 18 个值）；
   * 只有 `solveNonlinearTransient` 导出。缺省 ≠ 没有 Link。
   */
  readonly linkForces?: readonly Float64Array[]
  /** 非线性时程的时间子步二分次数（`solveNonlinearTransient` 导出）。 */
  readonly cutbacks?: number
}

/**
 * **几何非线性静力结果**（`solveNonlinear`；对应内核 `solve_nonlinear_js`）。
 *
 * 字段命名与线性 {@link FemrsStaticResult} 对齐，便于 BiO 侧共用结果读取代码；
 * 增量 / 收敛信息是本结果独有的。
 */
export interface FemrsNonlinearResult {
  /** 最终构形下的全局位移（长度 = 总自由度）。转动自由度是旋转向量（弧度）。 */
  readonly displacements: Float64Array
  /** 约束反力（自由自由度上为 0）。 */
  readonly reactions: Float64Array
  /**
   * **弹簧支座反力**（长度 = 总自由度数）。
   *
   * 口径与 {@link FemrsStaticResult.springForces} 相同：`springForces[d] = k·u`，
   * 即结构作用在弹簧/地面上的力，与位移同号；它出现在 {@link reactions} 里时
   * 是 `−k·u`，两者反号。内核 `solve_nonlinear_js` 的 Newton 装配自 `ffa6890`
   * 起包含节点弹簧（残差与切线都显式叠加 `k·u` / `k`），因此非线性结果与线性
   * 结果同口径，不再有"非线性忽略弹簧"的例外。
   *
   * **可选**：早于该修复的内核产物没有这个字段；缺了就当作"该求解器不导出
   * 弹簧反力"，而不是补一组 0（那会把"没算"写成"弹簧力为零"）。
   */
  readonly springForces?: Float64Array
  /**
   * **最终构形下的逐单元端力**（CSR values，与 {@link elementIds} 一一对应）。
   *
   * ⚠️ 分量口径与线性结果**不同**，且逐单元：
   *  - 共旋梁柱 / 共旋桁架 → **变形后局部**端力（`local_end_forces`；梁柱
   *    12 元组、桁架 `2·ndim` 元组）；
   *  - 壳 / 板 / 膜 / 实体 / 索 → **全局节点分量**（没有局部转角坐标）；
   *  - 集中塑性铰 → **初始局部** 12 元组。
   *
   * 因此 BiO 适配层把整张表放进 `CaseResult.globalEndForces`（表名保留，允许
   * 逐单元 `bases` 混合），而**不是** `localEndForces`——后者会被应力恢复按
   * **初始局部** 12 元组解释，套不到变形后局部系上。下游必须逐单元读 `bases`。
   */
  readonly elementForces?: Float64Array
  /** 端力偏移量（长度 = 单元数 + 1，首元素恒为 0）。 */
  readonly elementForceOffsets?: Uint32Array
  /** 单元编号（顺序 = 内核 `Model::elements`）。 */
  readonly elementIds?: Uint32Array
  /** **每步** Newton 迭代次数（长度 = {@link steps}）。 */
  readonly stepIterations: Uint32Array
  /**
   * **每个成功增量步的荷载因子**（长度 = {@link steps}；按步顺序）。
   *
   * 可选：旧内核 / 旧原生侧车不导出；缺省 ≠ 没有步，只是无法逐步查看。
   */
  readonly stepLoadFactors?: Float64Array
  /**
   * **每个成功增量步的总位移**（行主序扁平化，长度 = `steps × 总自由度`）。
   *
   * 每行长度与 {@link displacements} 相同。可选，与 {@link stepLoadFactors}
   * 必须成对出现；缺省时界面退回只看末态。
   */
  readonly stepDisplacements?: Float64Array
  /**
   * **残差历史**（CSR：`residualHistory[residualOffsets[i] .. residualOffsets[i+1]]`
   * = 第 i 个增量步的相对残差序列 `‖R‖/‖λF‖`）。
   *
   * 首项是该步未做任何修正前的残差，末项是最后一次迭代开始时的残差。
   */
  readonly residualHistory: Float64Array
  /** 残差历史偏移量（长度 = {@link steps} + 1，首元素 0）。 */
  readonly residualOffsets: Uint32Array
  /** Newton 迭代总次数。 */
  readonly iterations: number
  /** 成功完成的增量步数（正常 = 请求的 loadSteps；折半重试时会更多）。 */
  readonly steps: number
  /** 最终达到的载荷因子（力控制下收敛时恒为 1）。 */
  readonly loadFactor: number
  /** 是否收敛到 `loadFactor = 1`。 */
  readonly converged: boolean
  /**
   * **每个成功增量步的切线刚度负主元数**（长度 = {@link steps}）。
   *
   * 0 = 稳定；由 0 变 ≥ 1 表示加载路径跨过极限点/失稳。由内核
   * `NonlinearResult::negative_pivots` 导出，可定位失稳发生在第几步。
   *
   * **可选**：稳定性诊断加入之前的旧内核产物没有这个字段；缺了就当作
   * "该内核不提供稳定性诊断"（未知），而不是补一组 0。
   */
  readonly negativePivots?: Uint32Array
  /**
   * **是否检测到失稳**：负主元数在加载过程中增加过（跨过极限点）。
   *
   * 载荷控制与位移控制都会置位，不区分"是否落在跳跃后的分支"。
   * **可选**：旧内核没有该字段（未知），不是 `false`。
   */
  readonly instabilityDetected?: boolean
  /**
   * **是否疑似跳支**：结果可能落在跳跃后的平衡分支上。
   *
   * 载荷控制下越过极限点时为 `true`；纯位移控制下只有位移增量突跳才置位。
   * `true` 时 BiO 侧应把结果判为不可用。
   *
   * **可选**：旧内核没有该字段（未知），不是 `false`。
   */
  readonly snapThroughSuspected?: boolean
  /**
   * 载荷因子达到 1、但加载过程中检测到失稳时的可操作警告；
   * `undefined` = 内核没有给（不代表没有失稳）。
   *
   * **可选**：旧内核没有该字段。
   */
  readonly warning?: string
}

/**
 * **弧长法分析结果**（`solveArcLength`；对应内核 `solve_arc_length`）。
 *
 * 与 {@link FemrsNonlinearResult} 的**形状差异来自问题本身**：弧长法没有目标
 * 载荷因子 λ，结果是一条**路径**（每个路径点的 λ 与位移），末态只是最后一点。
 * 跨 wasm 边界返回时路径按**点行主序扁平化**（`Vec<Vec<f64>>` 会变成上百个
 * 小数组，GC 压力大且每次读取都要跨边界拷贝）；端力与末态结果仍是 CSR / 扁平数组。
 *
 * 字段名对齐内核 `ArcLengthResult`（见 `femrs/crates/fem-wasm/pkg/femrs.d.ts`）。
 */
export interface FemrsArcLengthResult {
  /** 成功完成的增量步数（= {@link pointCount} − 1）。 */
  readonly steps: number
  /**
   * 是否完成了请求的 `maxSteps` 步。
   *
   * **不是**"收敛到 λ=1"：弧长法没有目标载荷。`false` 表示某步折半重试仍不收敛
   * 而提前结束，此时已收敛的路径仍然有效（原因见 {@link failure}）。
   */
  readonly converged: boolean
  /** 路径点数（= `steps + 1`，含 λ=0 的初始点）。 */
  readonly pointCount: number
  /** 每个路径点的载荷因子（长度 = {@link pointCount}；首元素 0）。 */
  readonly loadFactors: Float64Array
  /** 每个路径点的总自由度位移范数 `‖u_k‖`（长度 = {@link pointCount}）。 */
  readonly displacementNorms: Float64Array
  /**
   * **扁平化**位移路径（长度 = `pointCount * dofsPerPoint`，点行主序）。
   *
   * 本适配层只把它当"末态的来源"读取；整条路径不跨层传输（见 `ArcLengthOutcome`）。
   */
  readonly displacements: Float64Array
  /** 每个路径点的自由度数（{@link displacements} 的行宽）。 */
  readonly dofsPerPoint: number
  /** **末态**位移（长度 = 总自由度数）。 */
  readonly finalDisplacements: Float64Array
  /** **末态**反力（仅被约束自由度非零）。 */
  readonly finalReactions: Float64Array
  /**
   * **末态弹簧支座反力** `k·u`（长度 = 总自由度数；口径同 `solveStatic`）。
   *
   * 弧长法的切线 / 残差自 `ffa6890` 起包含节点弹簧，末态弹簧力与末态位移
   * 一一对应。载荷因子 λ 只缩放参考荷载，**不**缩放这里的 `k·u`：它是末态
   * 位移的真实弹簧力。
   *
   * **可选**：旧内核产物没有该字段；缺了当作"不导出"，不补 0。
   */
  readonly finalSpringForces?: Float64Array
  /**
   * 载荷极限点在路径里的下标（λ 的局部极大；长度 = 极限点个数，升序）。
   *
   * 空数组 = **没有检测到**极限点；不证明结构没有极限点——可能只是步数不够。
   */
  readonly limitPoints: Uint32Array
  /** 末态逐单元端力（CSR values，与 {@link elementIds} 一一对应）。 */
  readonly elementForces?: Float64Array
  /** 末态端力偏移（长度 = 单元数 + 1，首元素 0）。 */
  readonly elementForceOffsets?: Uint32Array
  /** 末态单元编号（顺序 = `Model::elements`）。 */
  readonly elementIds?: Uint32Array
  /** 提前结束（`converged === false`）时的可操作原因；`undefined` = 无。 */
  readonly failure?: string
}

/** femrs 的模型对象。 */
export interface FemrsModel {
  addNode(id: number, x: number, y: number, z: number): void
  /**
   * 给结点加**集中质量**（模态 / 时程 / 反应谱用）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_nodal_mass` 与内核
   * `Model::add_nodal_mass` 为准：
   *  - `node` 必须是已加入模型的结点，否则报 `UNKNOWN_NODE`；
   *  - `comp` 是**每结点自由度序号**（0..ndf−1）：6 自由度模型里 0..2 是平动质量、
   *    3..5 是转动惯量；3 自由度模型只接受 0..2；
   *  - `mass` 的单位随自由度：平动 kg、转动 kg·m²；**累加**语义（重复调用相加，
   *    不是覆盖）；
   *  - 与材料密度产生的 lumped mass **相加**，共同组成质量矩阵。
   */
  addNodalMass(node: number, comp: number, mass: number): void
  addTruss(id: number, n1: number, n2: number, e: number, a: number): void
  /**
   * 添加**只受拉索单元**（2 结点、平动自由度、几何非线性 + 均匀初始应变）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `addCable` 为准：
   *  - `e` Pa、`a` m²，都必须正有限；`eps0` 是无量纲**无应力应变**，
   *    **负 = 预张**（无应力长度更短、索被拉紧），省略 / `null` = 0；
   *  - `density` kg/m³ 可选，`>0` 时只参与线性路径自重 / 集中质量；
   *    非线性求解没有重力项（自重需调用方折算成节点力）；
   *  - 空间维数取 `min(ndf, dim)`（≤ 3），与 `addTruss` 同一口径；
   *  - 只能在 `solveNonlinear` / `solveNonlinearFrom` 上追踪张紧-松弛切换；
   *    `solveLinear` 只按 `u = 0` 线性化（不追踪松弛）。
   */
  addCable(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    eps0?: number | null,
    density?: number | null,
  ): void
  /**
   * 添加**弹性悬链线索单元**（`CatenaryCable`，femrs 0.3.0+）。
   *
   * `unstressedLength` 是无应力原长 `L_s > 0`；`density` 只用于质量，
   * 不会自动产生自重；`wx/wy/wz` 是沿无应力弧长的全局比例均布荷载（N/m）。
   * 当前内核支持非线性静力、施工阶段，以及在预加载参考平衡上线性化的
   * linear / modal / buckling / p-delta / time-history / arc-length 路径。
   *
   * **可选**：0.3.0 之前的产物没有该入口；适配层做能力检测并给出升级提示。
   */
  addCatenaryCable?(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    unstressedLength: number,
    density?: number | null,
    wx?: number | null,
    wy?: number | null,
    wz?: number | null,
  ): void
  /**
   * 由参考几何弦长与初始应变 `eps0` 添加悬链线索单元（`L_s = L0·(1+ε0)`）。
   *
   * 参数语义与 {@link addCatenaryCable} 相同；`eps0` 为负表示预张。
   * **可选**：同 {@link addCatenaryCable}，0.3.0+ 才提供。
   */
  addCatenaryCableFromStrain?(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    eps0: number,
    density?: number | null,
    wx?: number | null,
    wy?: number | null,
    wz?: number | null,
  ): void
  /**
   * 设置悬链线索的全局均布荷载 `[wx, wy, wz]`（N/m，沿无应力弧长）。
   *
   * `proportional = true`（缺省）写随非线性载荷因子 λ 缩放的比例荷载；
   * `false` 写恒定死荷载（如自重）。两类向量互不覆盖。
   * **可选**：0.3.0+ 才提供。
   */
  setCatenaryDistributedLoad?(
    id: number,
    wx: number,
    wy: number,
    wz: number,
    proportional?: boolean | null,
  ): void
  /** 清空悬链线索的梯形 / 局部线荷载（随后用 `addCatenaryLineLoad` 追加）。 */
  clearCatenaryLineLoads?(id: number): void
  /**
   * 给悬链线索追加一条梯形 / 三角形线荷载：`start` 在 i 端、`end` 在 j 端
   *（N/m，沿无应力弧长）。`local=true` 时分量沿参考弦线局部基 `[e1,e2,e3]`。
   */
  addCatenaryLineLoad?(
    id: number,
    local: boolean,
    s0x: number,
    s0y: number,
    s0z: number,
    s1x: number,
    s1y: number,
    s1z: number,
    proportional?: boolean | null,
  ): void
  /** 清空悬链线索内集中荷载。 */
  clearCatenaryPointLoads?(id: number): void
  /**
   * 给悬链线索追加一条索内集中荷载：`atFraction ∈ (0,1)` 为无应力弧长比例，
   * `force` 为 N；`local=true` 时沿参考弦线局部基。
   */
  addCatenaryPointLoad?(
    id: number,
    atFraction: number,
    local: boolean,
    fx: number,
    fy: number,
    fz: number,
    proportional?: boolean | null,
  ): void
  /** 设置悬链线索均匀温度变化 `deltaT` 与线膨胀系数 `alpha`。 */
  setCatenaryTemperature?(id: number, deltaT: number, alpha: number): void
  /** 设置悬链线索独立初始应变荷载（区别于构造 prestrain）。 */
  setCatenaryInitialStrainLoad?(id: number, eps: number): void
  /**
   * 添加空间刚架单元（2 结点，每结点 6 自由度）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_frame3d` 为准：
   *
   *  - **默认 Timoshenko（含剪切变形）**：剪切面积缺省 `A_s = κ·A`
   *    （矩形 κ = 5/6），剪切模量 `G = E/(2(1+ν))`；扭转刚度 `GJ/L` 用**同一个** G。
   *  - `hinge1` / `hinge2`：i / j 端是否**球铰**（旧语义）。它等价于释放
   *    `ry` 与 `rz`（掩码 `0x30`），轴力与扭转仍传递。
   *  - `releaseI` / `releaseJ`：i / j 端的 **6 位释放掩码**（bit 0..5 =
   *    `ux,uy,uz,rx,ry,rz`，即轴力、两向剪力、扭矩、两向弯矩）。这是本版新增的
   *    完整入口；与 `hinge1/hinge2` 同时给出时内核取**并集**。BiO 适配层统一用
   *    掩码表达释放，`hinge1/hinge2` 传 `false`。
   *  - 机构限制：两端同时释放同名平动（`ux/uy/uz`）或扭转 `rx` → `INVALID_MODEL`；
   *    两端弯曲释放允许；部分单元释放（梁端铰 + 柱刚接）允许。
   *  - `udlY` / `udlZ`：沿**局部 y / z** 方向的横向均布荷载，单位 **N/m**，
   *    正号沿局部轴正向。等效节点荷载见
   *    `femrs/crates/fem-core/src/element/frame3d.rs` 的 `local_equivalent_load`。
   *  - `density`：材料密度（kg/m³），只在 `solveStaticWithGravity` 中产生自重。
   *  - `nu`：泊松比。`undefined` → **0.3**（⚠️ 这只是 wasm 绑定层的兼容缺省；
   *    内核 `Frame3D::new` 要求 ν 必填，不再写死 0.3）。
   *  - `asY` / `asZ`：局部 y / z 向剪切面积（m²）。`undefined` → 内核按 `κ·A`。
   *    `asY` 用于**绕 z** 弯曲（横向剪力沿局部 y），`asZ` 用于**绕 y** 弯曲。
   *    传 `Number.POSITIVE_INFINITY` 让该方向退化为 Euler–Bernoulli。
   *  - `iyz`：**惯性积** `Iyz = +∫y·z dA`（局部截面坐标，m⁴）。`undefined` / `0`
   *    → 主惯性轴（两向弯曲解耦，与旧版逐位一致）；非零时弯曲刚度取
   *    `E·[[Iy, Iyz],[Iyz, Iz]]`，单独 `My` 会产生 `κz`。要求
   *    `Iy·Iz > Iyz²`（否则内核报 `INVALID_MODEL`）。符号约定见
   *    `femrs/crates/fem-core/src/element/frame3d.rs` 模块文档。
   *  - `oiX/oiY/oiZ`、`ojX/ojY/ojZ`：**构件端面相对节点的刚臂偏移**
   *    （全局坐标，m）；`undefined` / 全 0 → 无偏移（与旧版逐位一致）。
   *    构件端面位于 `节点 + 偏移`，端力报**构件端面**的力（刚臂内部不输出内力）；
   *    节点侧关系为 `M_node = M_member + r × F_member`。
   *
   * > 尾部参数是**向后兼容的追加**：只传前 13 个参数时行为与旧签名一致
   * > （只是内核现在默认 Timoshenko，ν 取 0.3、A_s 取 κ·A）。
   */
  addFrame3D(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    hinge1?: boolean,
    hinge2?: boolean,
    udlY?: number,
    udlZ?: number,
    density?: number,
    nu?: number,
    asY?: number,
    asZ?: number,
    iyz?: number,
    oiX?: number,
    oiY?: number,
    oiZ?: number,
    ojX?: number,
    ojY?: number,
    ojZ?: number,
    releaseI?: number,
    releaseJ?: number,
  ): void
  /**
   * 设置**沿杆长线性变化**的轴向/横向分布荷载（梯形 / 三角形）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `set_frame_load` 与内核
   * `frame3d.rs` 的"分布荷载的形函数与符号约定"为准：
   *
   *  - `comp`：局部平动方向，只能是 `"x"`、`"y"` 或 `"z"`（写成别的值内核报 `INVALID_MODEL`）；
   *  - `q1` / `q2`：**两端集度**（N/m，沿局部 +x / +y / +z），`q1` 在 `nodes[0]`
   *    （`s = 0`）、`q2` 在 `nodes[1]`（`s = L`），中间按
   *    `q(s) = q1 + (q2 − q1)·s/L` 线性变化；
   *  - 三角形取 `q1 = 0`（或 `q2 = 0`）；`q1 == q2` 即均布。横向均布与
   *    `addFrame3D` 的 `udlY/udlZ` 路径**逐位一致**；轴向没有 add 参数，
   *    均布也必须走本入口，一致节点力为 `L(2q1+q2)/6` 与 `L(q1+2q2)/6`；
   *  - 一致节点荷载闭式：`f_v1 = L(7q1+3q2)/20`、`f_v2 = L(3q1+7q2)/20`、
   *    `f_θ1 = +L²(3q1+2q2)/60`、`f_θ2 = −L²(2q1+3q2)/60`。
   *
   * ⚠️ **必须在 `addFrame3D` 之后调用**：单元要先存在（`UNKNOWN_ELEMENT`），
   * 而重复调用会**覆盖**该方向此前的设置（含 `addFrame3D` 的 `udl_*`），
   * 只覆盖被点名的方向。因此同一单元同一方向的多条 IR 荷载必须先在适配层
   * 按两端分别叠加，不能依赖内核累加。
   *
   * `x/y/z` 入口只对线性 `frame3d` 有效；共旋 / 集中塑性铰没有原生 udl 入口，
   * 适配层把它们的 `qu/qv/qw` 与 `ramp` 按参考构形折算成一致节点力，不调用本
   * 入口；壳 / Link 仍拒绝 `ramp`。
   */
  setFrameLoad(id: number, comp: 'x' | 'y' | 'z', q1: number, q2: number): void

  /**
   * 设置单元的**温度荷载状态**：均匀升温 `dtUniform`、梯度 `dtGradient`、线膨胀系数 `alpha`。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `set_element_temperature` 为准：
   *
   *  - 温度产生的是**约束应变（初应变）**，不是外力：自由时内力为零、被约束时才有内力；
   *  - 内核按单元类型分派：`frame2d` / `frame3d` / `shell4` 有实现；
   *    共旋 / 集中塑性铰 / Link / 桁架 / 实体走 trait 默认实现、报 `NOT_IMPLEMENTED`；
   *  - `dtGradient` 的方向：`frame3d` 沿**局部 +z**（截面高度，绕 y 弯曲），
   *    `shell4` 沿**板厚法向**；正值 = 正侧更热；
   *  - `alpha` 由调用方按材料给出（内核不查表），必须是正的有限数；
   *  - 重复调用**覆盖**此前的温度状态（含 α）——所以同一单元只能施加一次。
   *
   * ⚠️ **截面高度限制**：内核 `frame3d` 的梯度需要 `h_z`，优先
   * {@link setFrameSectionDepth}；未给出时按矩形等效 `h_z = sqrt(12·Iy/A)` 反算
   * （只对矩形精确）。BiO 适配层因此对**有非零梯度**的 frame3d 先调
   * `setFrameSectionDepth(id, 真实 h)`，再把真实 `dtGradient` 原样传入
   * （见 `solver.ts` 的 `#applyTemperatures`）；**不要**再缩放 `dtGradient`。
   *
   * 错误：单元不存在 → `UNKNOWN_ELEMENT`；参数非有限 → `INVALID_MODEL`；
   * 单元类型不支持温度 → `NOT_IMPLEMENTED`。
   *
   * （另有 `setFrameTemperature` / `setShellTemperature` 两个**同语义别名**，
   * 本适配层用通用入口，不按类型写两套调用。）
   */
  setElementTemperature(id: number, dtUniform: number, dtGradient: number, alpha: number): void

  /**
   * 设置单元的**均匀初始（无应力）应变** `eps0`（无量纲，等效预应力）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `set_element_initial_strain` 与
   * 内核 `frame3d.rs` 模块文档"初始应变（预应力）"为准：
   *
   *  - 与温度均匀分量**数学等价**（`ε0 ↔ α·Δt`），但不经过线膨胀系数：
   *    量纲是无量纲应变，`α` 可以保持 0；两者可**共存**（一致节点荷载相加）；
   *  - 符号：`eps0 < 0` = **预张**（无应力长度更短，受约束时轴力 `N > 0`）；
   *    `eps0 > 0` = 预压；两端固定、`u = 0` 时 `N = −E·A·ε0`；
   *  - 只支持**沿杆长常数**；沿截面高度的梯度是曲率，走 `setElementTemperature`
   *    的 `dtGradient`，不是初应变；
   *  - 内核按单元类型分派：`Frame2D` / `Frame3D` / `Truss` / `Cable` 支持；
   *    共旋 / 集中塑性铰 / 壳 / Link / 实体走 trait 默认实现、报 `NOT_IMPLEMENTED`；
   *  - 重复调用**覆盖**此前的初应变——同一单元只能施加一次。
   *
   * 错误：单元不存在 → `UNKNOWN_ELEMENT`；参数非有限 → `INVALID_MODEL`；
   * 单元类型不支持 → `NOT_IMPLEMENTED`。
   */
  setElementInitialStrain(id: number, eps0: number): void

  /**
   * 设置壳 / 膜单元的**面内（膜）初始应变** `(εx0, εy0, γxy0)`（无量纲），
   * 即"面应变荷载"/ 面内预应力。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `set_element_initial_strain_2d`
   * 与内核 `element/mod.rs` 为准：
   *
   *  - 三个分量都是**单元局部坐标**下的量（`e1/e2` 约定与 `addShell4` /
   *    `addMembrane4` 的局部系一致），`gxy` 是**工程剪应变**；
   *  - `ε0` 是**无应力应变**：机械应变 = 总应变 − 温度自由应变 − `ε0`；
   *    自由壳 / 膜只产生 `u = ε0·x` 型一致应变、应力为零，受约束时才有内力；
   *  - 与温度荷载**独立累加**（`α` 可保持 0，预应力工况可与温度工况区分）；
   *  - 支持 `shell4` / `shell3` / `membrane4` / `membrane3`；**纯弯板**
   *    `plate4` / `plate3` 没有膜自由度、显式 `INVALID_MODEL`；重复调用**覆盖**。
   *
   * 错误：单元不存在 → `UNKNOWN_ELEMENT`；参数非有限 → `INVALID_MODEL`；
   * 单元类型不支持（纯板 / 框架 / 实体等）→ `INVALID_MODEL` / `NOT_IMPLEMENTED`。
   */
  setElementInitialStrain2D(id: number, ex: number, ey: number, gxy: number): void

  /**
   * 设置 `addFrame3D` 单元的**截面高度** `h`（米），用于温度梯度换算
   * `κ0 = −α·ΔTg/h`。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `set_frame_section_depth` 为准：
   *
   *  - 必须在 `addFrame3D` 之后调用（单元要先存在）；重复调用**覆盖**；
   *  - `depth` 是**真实外轮廓高度**（沿局部 z，即温度梯度方向），必须正的有限值；
   *    `≤ 0` / `NaN` / `±Infinity` → `INVALID_MODEL`；
   *  - 只对 `addFrame3D` 有效：`shell4`（梯度沿板厚，`t` 已在 `addShell4` 参数里）、
   *    `frame2d`、`truss` 等 → `NOT_IMPLEMENTED`；未知单元 → `UNKNOWN_ELEMENT`；
   *  - 未调用时内核按矩形等效 `h = sqrt(12·Iy/A)` 反算（只对矩形精确）。
   *
   * 该入口出现后，适配层不再用 `ΔTg·h_eq/h_真实` 缩放来补偿错误高度：真实 `h`
   * 是物理输入，两条路径长期并存必然漂移。旧内核产物没有本方法时适配层
   * **显式失败**，不静默退回缩放。
   */
  setFrameSectionDepth(id: number, depth: number): void

  /**
   * 添加**集中塑性铰空间梁柱单元**（材料非线性、小位移；双线性随动硬化）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_frame3d_plastic` 为准：
   *
   *  - 弹性部分与 {@link addFrame3D} **逐位一致**（Timoshenko，`G = E/(2(1+ν))`、
   *    剪切面积缺省 `κ·A`）；本绑定**没有** `as_y/as_z` 参数，非矩形截面的
   *    剪切面积传不进来（BiO 适配层据此显式拒绝不等价的情形）；
   *  - `nu` 是**必传** `f64`（不像 `addFrame3D` 是 `Option<f64>`）。传 `undefined`
   *    会被 JS→wasm 变成 NaN，刚度矩阵立刻非有限——适配层必须显式给缺省；
   *  - `myI / mzI / myJ / mzJ`：i / j 端绕**局部 y / z** 的塑性弯矩容量（N·m）。
   *    ⚠️ 这是 **wasm 参数顺序**，内核内部存的是 `[mz_i, my_i, mz_j, my_j]`
   *    （铰自由度顺序 `[rz_i, ry_i, rz_j, ry_j]`），不要按内部顺序传；
   *    非有限容量（`Infinity`）表示该端该轴**不屈服**（内核 `capacities[a] > 0`
   *    的判据对 Infinity 恒不成立）；
   *  - `alpha`：硬化比 `H = α·K_e`。`0`（或负数）由 wasm 解释为缺省 **0.02**。
   *
   * ## 用法与能力边界
   *
   *  - **必须**用 {@link FemrsModel.solveNonlinear} 做非线性分析（`solveStatic`
   *    里它退化为纯弹性，结果与 `addFrame3D` 一致，可用来验证建模）；
   *  - 端部释放与塑性铰**互斥**（内核报 `INVALID_MODEL`）；`Iyz ≠ 0` 与端部刚臂
   *    偏移报 `NOT_IMPLEMENTED`（wasm 绑定不暴露这两个参数）；
   *  - 分布荷载 / 自重 / 质量：该单元返回 0（非线性求解本来也没有重力项）。
   *    IR 的 `elementLoads` 由适配层按参考构形折算成节点力（与共旋梁柱同一套
   *    Hermite 一致荷载），不经过本入口；端力是**局部** 12 元组，修正时用 local；
   *  - 共旋 / 大位移 / P-Δ：本单元是**小位移**材料非线性，没有几何非线性入口。
   */
  addFrame3DPlastic(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    nu: number,
    myI: number,
    mzI: number,
    myJ: number,
    mzJ: number,
    alpha: number,
  ): void

  /**
   * 添加**共旋 3D 梁柱单元**（几何非线性：大位移 / 大转动、小应变）。
   *
   * 参数表与 {@link addFrame3D} 逐位一致，便于两套单元共用同一个单元定义对象；
   * 但能力不同（以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_frame3d_corotational` 为准）：
   *
   *  - `hinge1`/`hinge2`：**必须为 false**，true 报 `NOT_IMPLEMENTED`（共旋局部刚度没有
   *    做静力凝聚；铰接处拆节点建模）；
   *  - `udlY`/`udlZ`：**必须省略或 0**，非零报 `NOT_IMPLEMENTED`（随动/死荷载的
   *    分布力在共旋构形下要单独定义；改用 `addLoad` 施加等效节点力）。
   *    BiO 适配层自"非线性 / 弧长放开单元荷载"起就是这样做的：把 IR 的 udl / ramp
   *    按**参考构形**折算成 Hermite 一致节点力（死荷载）再 `addLoad`，并在端力恢复时
   *    扣掉同一份固端力（见 `solver.ts` 的 `frameDeadLoadOf` / `elementEndForcesOf`）；
   *  - `density`：**必须省略或 0**，非零报 `NOT_IMPLEMENTED`（非线性求解没有重力项）；
   *  - `nu`：只进扭转刚度 `G = E/(2(1+ν))`；`undefined` → wasm 层兼容缺省 0.3；
   *  - `asY`/`asZ`：共旋局部刚度是 **Euler–Bernoulli**（无剪切变形），只接受
   *    省略或 `Number.POSITIVE_INFINITY`；有限值报 `NOT_IMPLEMENTED`。
   *  - `iyz`：**只接受省略 / 0**（非零报 `NOT_IMPLEMENTED`）；共旋弯曲刚度是
   *    对角的 `EIy/EIz`，没有惯性积耦合。
   *  - `oi_*` / `oj_*`：**只接受省略 / 0**（非零报 `NOT_IMPLEMENTED`）；共旋构形下
   *    刚臂运动学没有定义。需要偏心请用偏移点建节点。
   *
   * 适配层在非线性路径里只传几何/材料参数（不传 udl / hinge / density / 剪切面积），
   * 也不传 `iyz` / 偏移——派生层与 IR 校验已保证非线性模型不会带这两项；
   * IR 的 `elementLoads` 由适配层自己折算成节点力，**不经过**本入口的 udl 参数。
   */
  addFrame3DCorotational(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    hinge1: boolean,
    hinge2: boolean,
    udlY?: number,
    udlZ?: number,
    density?: number,
    nu?: number,
    asY?: number,
    asZ?: number,
    iyz?: number,
    oiX?: number,
    oiY?: number,
    oiZ?: number,
    ojX?: number,
    ojY?: number,
    ojZ?: number,
  ): void
  /**
   * 添加**共旋桁架单元**（几何非线性：大位移、小应变）。
   *
   * 自由度取 `min(模型 dofs, 3)` 个平动分量——6 自由度模型里也能与共旋梁柱混用。
   * `density` 不支持（非零报 `NOT_IMPLEMENTED`）：非线性求解没有重力项。
   */
  addTrussCorotational(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    density?: number,
  ): void
  /**
   * 添加**三角壳单元 `shell3`**（CST 膜 + DKT 弯曲 + 钻孔，3 结点 × 6 自由度；P6.2）。
   *
   * 内核入口 `addShell3(id, nodes[3], e, nu, thickness, density, pressure?)`
   * （femrs `crates/fem-wasm/src/lib.rs` → `Shell3::new`）。
   *
   * ## 荷载入口与 {@link addShell4} 对齐
   *
   * | 参数 | `addShell4` | `addShell3` |
   * |---|---|---|
   * | `density` | ✅（自重 / 质量） | ✅ |
   * | `pressure` | ✅（法向压力） | ✅ |
   * | `setShellMembraneLoad` | ✅ | ✅（面内牵引 q1/q2） |
   * | 温度 / 面内初应变 | ✅ | ✅ |
   * | 几何刚度（屈曲 / P-Δ） | ✅ | ✅（膜内力 + DKT 横向坡度） |
   * | 几何非线性（大位移） | `addShell4Corotational` | `addShell3Corotational` |
   *
   * 结点按 1→2→3 顺序（与文档 `corners` 一致）；局部系由内核 `Shell3::local_frame`
   * 定，端力是**全局 18 分量**（3 结点 × 6，`local_end_forces` 默认实现）。
   */
  addShell3(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加**共旋三角壳单元 `shell3-corotational`**（CST 膜 + DKT 弯曲 + 钻孔，
   * 3 结点 × 6 自由度；几何非线性：大位移、大转动、小应变）。
   *
   * 内核入口 `addShell3Corotational(id, nodes[3], e, nu, thickness, density, pressure?)`
   * （femrs `crates/fem-wasm/src/lib.rs` → `Shell3Corotational`）。
   * 参数与 {@link addShell4Corotational} 同口径：`pressure` 是按初始构形计算的
   * 死荷载，面内牵引走 {@link setShellMembraneLoad}（必须在单元加入之后调用）。
   * 温度不支持（与共旋四边形壳一致，内核显式 `NOT_IMPLEMENTED`）。
   */
  addShell3Corotational(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 加一个 4 节点壳单元（节点按 1→2→3→4 周边顺序）。
   *
   * - `thickness`：壳厚（米）；
   * - `pressure`：沿单元法向的均布压力（N/m²，正 `q` 沿 +n；`n` 由节点
   *   1→2→3→4 右手定则 `normalize((p3−p1)×(p4−p2))` 定）。省略 = 不受面荷载。
   *
   * 内核用 2×2 Gauss 积分把它化成一致节点力；矩形/平行四边形退化为 `q·A/4`。
   */
  addShell4(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加**六面体实体单元 `hex8`**（8 结点三线性，2×2×2 Gauss；P5.1）。
   *
   * 参数：`id, nodes[8], e, nu, density`（密度必填 f64，`0` = 无质量）。
   * 结点顺序 = 内核 `HEX_SIGNS`：底面 1-2-3-4 自外法向看逆时针，顶面 5-6-7-8
   * 与底面同名结点沿厚度方向一一对应（见契约包 `HEX8_ELEMENT_TYPE`）。
   *
   * 能力边界（与 `addHex8` 的内核实现一致）：
   *  - 分析：`solveStatic` / `solveStaticWithGravity` / `solveModal`；
   *    非线性 / 弧长 / 屈曲 / P-Δ / 时程 / 施工阶段 → `NOT_IMPLEMENTED`；
   *  - 每结点 3 个平动自由度；6 自由度模型里纯实体结点的 `rx/ry/rz`
   *    由内核零刚度自动约束（`solveStatic().autoConstrained`）；
   *  - 无分布荷载 / 面压力 / 温度 / 初应变入口（P5.2）；
   *  - 应力恢复走 {@link solidStresses}。
   *
   * **可选**：早于 P5.1 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addHex8(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    density: number,
  ): void
  /**
   * 添加**四面体实体单元 `tet4`**（4 结点常应变，1 点积分；P5.1）。
   *
   * 参数：`id, nodes[4], e, nu, density`。结点顺序 = 内核 `Tet4`：
   * 基面 1-2-3 自顶点 4 看逆时针（基面外法向背离顶点 4），顶点 4 与基面构成
   * 右手四面体（体积为正）。
   *
   * 能力边界与 {@link addHex8} 相同（线性静力 / 模态 / 自重 / 应力恢复；
   * 其余路径 NOT_IMPLEMENTED）。
   *
   * **可选**：早于 P5.1 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addTet4(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    density: number,
  ): void
  /**
   * 添加**几何非线性六面体实体单元 `hex8_tl`**（总 Lagrangian；P5.2）。
   *
   * 参数：`id, nodes[8], e, nu, density`——与 {@link addHex8} 逐位一致；
   * 结点顺序与参考构形也相同（`hex8` 的 8 点顺序）。
   *
   * 能力边界：
   *  - 线性静力 `solveStatic`：零构形切线 = 线性 hex8（结果一致 < 1e-11）；
   *  - **非线性静力 `solveNonlinear` / 弧长 `solveArcLength`**：唯一可用的实体；
   *  - `solveModal` / `solveBuckling` / `solvePDelta` / `solveTransient` /
   *    施工阶段 → `NOT_IMPLEMENTED`；
   *  - 面压力走 {@link setHex8FacePressure}（按**初始构形**面积，死荷载）；
   *  - 温度不支持（`setSolidTemperature` 只覆盖线性 hex8 / tet4）；
   *  - 应力恢复**不包含** hex8_tl（{@link solidStresses} 只返回线性实体）。
   *
   * **可选**：早于 P5.2 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addHex8TL?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    density: number,
  ): void
  /**
   * 添加**材料非线性六面体实体单元 `hex8_j2`**（J2 等向硬化弹塑性；P5.2b）。
   *
   * 参数：`id, nodes[8], e, nu, fy, h?, density?`：
   *  - `fy`：初始屈服应力（Pa，von Mises，> 0）；
   *  - `h`：等向硬化模量 `H`（Pa，缺省 0 = 理想塑性）；
   *  - `density`：质量密度（kg/m³，缺省 0 = 无质量）。
   *
   * 结点顺序与参考构形与 {@link addHex8} / {@link addHex8TL} 完全相同。
   *
   * 能力边界：
   *  - **非线性静力 `solveNonlinear` / 增量 `solveNonlinearIncremental` /
   *    弧长 `solveArcLength`**：唯一可用的实体；
   *  - `solveStatic` / `solveModal` / `solveBuckling` / `solvePDelta` /
   *    `solveTransient` / 施工阶段 → `NOT_IMPLEMENTED`；
   *  - 与 `hex8_tl` 混用 → 显式拒绝（几何 + 材料耦合未实现）；
   *  - 无面压力 / 温度 / 初应变入口；
   *  - 应力恢复走 {@link solidStresses}，塑料点带 `equivalentPlasticStrain` /
   *    `plastic`（已提交塑性状态）。
   *
   * **可选**：早于 P5.2b 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addHex8J2?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    fy: number,
    h?: number | null,
    density?: number | null,
  ): void

  /**
   * 设置 **hex8 / hex8_tl** 单元某个**面**的压力（P5.2）。
   *
   * 面编号从 **1** 开始（hex8 6 个面，结点顺序满足右手定则指向外法向；
   * 见 `femrs/docs/solid-elements.md` §2.3）。正 `q` 沿外法向（拉为正，N/m²）；
   * 重复调用**覆盖**该面。`q = 0` 等价于无压力（内核直接跳过）。
   *
   * **可选**：早于 P5.2 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  setHex8FacePressure?(id: number, face: number, q: number): void

  /** 设置 **tet4** 单元某个**面**的压力（4 个面；其余语义同 {@link setHex8FacePressure}）。 */
  setTet4FacePressure?(id: number, face: number, q: number): void

  /**
   * 给**线性**实体（`hex8` / `tet4`）设置**均匀升温**（P5.2）。
   *
   * 自由应变 `ε0 = α·Δt·[1,1,1,0,0,0]`；应力恢复扣掉 ε0（自由膨胀 ⇒ 零应力）。
   * 只支持均匀升温——温度梯度对实体没有唯一的"方向 / 截面高度"定义；
   * `hex8_tl` 没有温度入口。重复调用**覆盖**。
   *
   * **可选**：早于 P5.2 的产物没有该导出。
   */
  setSolidTemperature?(id: number, dtUniform: number, alpha: number): void

  /**
   * 添加一条**多点约束（MPC）**：
   * `u[slave_node][slave_comp] = Σ coef_i · u[master_nodes[i]][master_comps[i]] + rhs`。
   *
   * 刚性连接（`u_slave = u_master`）用 `master_nodes=[master]`、
   * `master_comps=[dof]`、`coefs=[1]`、`rhs=0` 逐个自由度调用。
   *
   * 只在**静力线性**路径生效（内核 addMPC 的同一限制）；模态 / 瞬态 / 屈曲 /
   * P-Δ / 非线性 / 弧长 / 施工阶段一律 `NOT_IMPLEMENTED`。
   *
   * **可选**：只有 P5.2 起的产物声明该导出；适配层做能力检测。
   */
  addMPC?(
    slave_node: number,
    slave_comp: number,
    master_nodes: readonly number[],
    master_comps: readonly number[],
    coefs: readonly number[],
    rhs: number,
  ): void

  /**
   * 添加 **P4.1 纯板单元 `Plate4`**（4 节点，每节点 6 自由度）。
   *
   * 参数与 {@link addShell4} **逐位一致**（`id, nodes, e, nu, thickness,
   * density, pressure?`）；内核只用弯曲 + 横向剪切项组装刚度（局部 `u/v`
   * 与 `θz` 精确为 0）。
   *
   * ## 能力边界（ADR-0029 / P4.1）
   *
   *  - 面朝向：**仅轴对齐平面**（法向沿 ±X/±Y/±Z）；倾斜/翘曲在装配时报
   *    `INCLINED_SURFACE_NOT_SUPPORTED`（P4.2）；
   *  - 荷载：只接受 `pressure`（局部法向 `q3`）；`setShellMembraneLoad` 对它报
   *    `INVALID_MODEL`；
   *  - 温度：只接受梯度；非零均匀升温 → `INVALID_MODEL`；
   *  - 分析：`solveStatic` / `solveModal`；非线性/屈曲/P-Δ/时程 → `NOT_IMPLEMENTED`；
   *  - 质量：同 `addShell4`（平动集中质量）；
   *  - 结果：`solveStatic().autoConstrained` 列出隐式固定的全局自由度。
   *
   * **可选**：早于 P4.1 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addPlate4(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加 **P4.1 纯膜单元 `Membrane4`**（4 节点，每节点 6 自由度）。
   *
   * 参数与 {@link addShell4} 相同但**没有 `pressure`**（纯膜无横向刚度）：
   * `id, nodes, e, nu, thickness, density`。面内牵引走
   * {@link setShellMembraneLoad}（必须在单元加入模型之后调用）。
   *
   * ## 能力边界（ADR-0029 / P4.1）
   *
   *  - 面朝向：**仅轴对齐平面**；倾斜/翘曲 → `INCLINED_SURFACE_NOT_SUPPORTED`；
   *  - 荷载：只接受面内牵引 `q1/q2`；法向压力没有入口；
   *  - 温度：只接受均匀升温；非零梯度 → `INVALID_MODEL`；
   *  - 分析：`solveStatic` / `solveModal`；其它路径 → `NOT_IMPLEMENTED`；
   *  - 质量：同 `addShell4`；
   *  - 结果：`solveStatic().autoConstrained` / `solveModal().autoConstrained`。
   *
   * **可选**：早于 P4.1 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addMembrane4(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
  ): void
  /**
   * 添加 **P4.2b 纯三角板单元 `Plate3`**（3 节点，每节点 6 自由度）。
   *
   * 参数与 {@link addPlate4} 同口径但**结点数为 3**：`id, nodes[3], e, nu,
   * thickness, density, pressure?`。内核复用 `Shell3` 的局部刚度积木，只做
   * **DKT 弯曲**（CST 膜与钻孔项完全不参与积分、被抑制分量为精确 0）。
   *
   * 能力边界（P4.2b，与 `Plate4` 同一套规则）：
   *  - 面朝向：**任意平面**（三角形三点必共面，没有四边形"翘曲面"情形）；
   *    倾斜面由内核自动结点局部基处理（`autoLocalAxes` 透出），零面积显式拒绝；
   *  - 荷载：只接受 `pressure`（局部法向 `q3`）；`setShellMembraneLoad` 报
   *    `INVALID_MODEL`；
   *  - 温度：只接受梯度；非零均匀升温 → `INVALID_MODEL`；
   *  - 分析：`solveStatic` / `solveModal`；非线性 / 屈曲 / P-Δ / 时程 / 施工阶段 → `NOT_IMPLEMENTED`；
   *  - 质量：平动集中质量 `ρtA/3`。
   *
   * **可选**：早于 P4.2b 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addPlate3(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加 **P4.2b 纯三角膜单元 `Membrane3`**（3 节点，每节点 6 自由度）。
   *
   * 参数：`id, nodes[3], e, nu, thickness, density`——与 {@link addMembrane4}
   * 同口径但结点数为 3。内核只做 **CST 面内刚度**（DKT 弯曲与钻孔项不参与积分）。
   * 面内牵引走 {@link setShellMembraneLoad}（必须在单元加入模型之后调用）。
   *
   * 能力边界：任意平面（自动结点局部基）；只接受面内牵引；温度只接受均匀升温；
   * 分析为 `solveStatic` / `solveModal`，其余路径 `NOT_IMPLEMENTED`；质量 `ρtA/3`。
   *
   * **可选**：早于 P4.2b 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addMembrane3(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
  ): void
  /**
   * 添加 **P4.2b 共旋纯三角板 `Plate3Corotational`**（3 节点，DKT 弯曲，几何非线性）。
   *
   * 参数与 {@link addPlate3} **逐位一致**（`id, nodes[3], e, nu, thickness,
   * density, pressure?`）；外层是与 P4.2 共旋四边形版同一套的共旋框架。
   * **必须**用 {@link FemrsModel.solveNonlinear} / `solveArcLength` 求解
   * （`solveStatic` 在零构形取一次切线，等价于线性三角板）。
   *
   * 能力边界：模态 / 屈曲 / P-Δ / 时程 / 施工阶段 → `NOT_IMPLEMENTED`；
   * 温度 → `NOT_IMPLEMENTED`（共旋下客观热应变未实现）；压力是**死荷载**
   * （沿初始局部法向）。
   *
   * **可选**：早于 P4.2b 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addPlate3Corotational?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加 **P4.2b 共旋纯三角膜 `Membrane3Corotational`**（3 节点，CST 面内，几何非线性）。
   *
   * 参数与 {@link addMembrane3} 相同（`id, nodes[3], e, nu, thickness, density`，
   * **没有 pressure**）；面内牵引仍走 {@link setShellMembraneLoad}。**必须**用
   * `solveNonlinear` / `solveArcLength` 求解。
   *
   * 能力边界同共旋三角纯板，差别是只有面内刚度。
   *
   * **可选**：早于 P4.2b 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addMembrane3Corotational?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
  ): void
  /**
   * 添加 **P4.2 共旋纯板单元 `Plate4Corotational`**（4 节点，只弯曲 + 横向剪切）。
   *
   * 参数与 {@link addPlate4} **逐位一致**（`id, nodes, e, nu, thickness, density,
   * pressure?`）；差别是外层共旋框架：**必须**用 `solveNonlinear` /
   * `solveArcLength` 求解（`solveStatic` 在零构形取一次切线，等价于线性纯板）。
   *
   * 能力边界（P4.2）：
   *  - 面朝向：任意平面（自动结点局部基）；
   *  - 荷载：只接受 `pressure`（死荷载、按参考构形法向）；
   *  - 温度：不支持（内核 `NOT_IMPLEMENTED`）；
   *  - 模态 / 屈曲 / P-Δ / 时程 / 施工阶段：`NOT_IMPLEMENTED`；
   *  - 结果：`solveStatic` / `solveModal` 的自动局部基字段同线性纯板；
   *    非线性结果不导出自动局部基（内核只有线性 / 模态结果带该字段）。
   *
   * **可选**：早于 P4.2 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addPlate4Corotational?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 添加 **P4.2 共旋纯膜单元 `Membrane4Corotational`**（4 节点，面内刚度）。
   *
   * 参数与 {@link addMembrane4} 相同（`id, nodes, e, nu, thickness, density`，
   * **没有 pressure**）；面内牵引仍走 {@link setShellMembraneLoad}（在单元加入
   * 模型之后调用）。**必须**用 `solveNonlinear` / `solveArcLength` 求解。
   *
   * 能力边界同共旋纯板，差别是只有面内刚度（法向压力无传力路径）。
   *
   * **可选**：早于 P4.2 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addMembrane4Corotational?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
  ): void
  /**
   * 添加 **P4-B 张拉膜 `TensionMembrane4`**（4 结点、每结点 **3 个平动**自由度，
   * 只拉 + 预张力 + 几何非线性）。
   *
   * 参数：`id, nodes[4], e, nu, thickness, density, pressure?, prestrainX?,
   * prestrainY?, prestrainXY?`。语义以 `femrs/crates/fem-wasm/src/lib.rs` 的
   * `add_tension_membrane4` 与内核 `element::tension_membrane` 为准：
   *
   *  - `pressure` 沿**初始**局部 `+n`（节点 1→2→3→4 右手定则），**死荷载**；
   *    张拉膜的横向刚度来自预张力几何刚度，所以压得住（普通纯膜不行）；
   *  - `prestrainX/Y/XY` 是面内**无应力应变**（无量纲），**负值 = 预张**；
   *    `prestrainXY` 是工程剪应变；省略 = 0；
   *  - 只拉是**元素级**：所有 2×2 Gauss 点最大主应力都 ≤ 0 时整块膜松弛
   *    （`f_int = 0`，预张力消失），切线退化避免奇异。**不是褶皱模型**；
   *  - **只能**用 `solveNonlinear`（线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都显式
   *    `NOT_IMPLEMENTED`）；
   *  - 结果用 {@link tensionMembraneResults} 读（Nx/Ny/Nxy + slack）。
   *
   * **可选**：早于 P4-B 的产物没有该导出；适配层做能力检测并显式提示升级。
   */
  addTensionMembrane4?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
    prestrainX?: number | null,
    prestrainY?: number | null,
    prestrainXY?: number | null,
  ): void
  /**
   * 加一个**共旋 MITC4 壳**单元（几何非线性：大位移 / 大转动、小应变）。
   *
   * 参数与 {@link addShell4} **逐位一致**（`id, nodes, e, nu, thickness, density,
   * pressure`），语义以 `femrs/crates/fem-wasm/src/lib.rs` 的
   * `add_shell4_corotational` 为准：
   *
   *  - 内层仍是现有 MITC4 线性壳（膜 Q4 + MITC4 弯曲 + 钻孔），外层包一层共旋框架；
   *  - `pressure`：与 {@link addShell4} **同一符号约定**（正沿单元法向；节点
   *    1→2→3→4 右手定则定法向），**死荷载、按初始构形计算**；
   *  - 膜荷载仍走 {@link setShellMembraneLoad}（**必须在单元加入模型之后调用**），
   *    与 `shell4` 同一入口、同一 `q1/q2` 约定；
   *  - `density`：非零时参与质量与自重（与线性壳同口径）；
   *  - **温度**：不支持。`setShellTemperature` / `setElementTemperature` 对它会
   *    显式报 `NOT_IMPLEMENTED`（共旋框架下温度自由曲率的客观性未实现）；
   *  - **必须**用 {@link FemrsModel.solveNonlinear}（或 `solveArcLength`）：
   *    `solveStatic` 在零构形取一次切线，等价于线性 MITC4 壳——大位移下无意义；
   *  - `solveBuckling`：未实现几何刚度 → `NOT_IMPLEMENTED`；
   *  - 端力 `elementForces` 是**全局节点分量**（与 `shell4` 同布局：4 节点 × 6 = 24）。
   */
  addShell4Corotational(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 设置 `addShell4` 单元的**面内（膜）均布牵引** `(q1, q2)`（N/m²）。
   *
   * 与 {@link addShell4} 的 `pressure` **相互独立**：两者可同时存在，一致节点力
   * 线性相加；膜荷载只影响面内（膜）变形，压力只影响面外（板弯曲）。
   * 重复调用**覆盖**此前的膜荷载（`(0, 0)` 等价于清除）。
   *
   * ## 方向约定
   *
   *  - `q1` 沿局部 `e1`：节点 **1→2** 边方向；
   *  - `q2` 沿局部 `e2 = e3 × e1`，`e3` 是节点 1→2→3→4 右手定则的法向
   *    （与 `pressure` 同一个 `e3`）；
   *  - 正值沿该局部轴正向。分量是**局部轴**下的量，不是全局 X/Y：斜板/墙要用
   *    全局方向时，调用方先投影到该单元的 `(e1, e2, e3)`。
   *
   * ⚠️ 交换角点顺序（法向反号）时 `e2 = e3×e1` 也反号：`q1` 的物理方向不变、
   * `q2` 反号——面内荷载**不随法向翻转**，这与 `pressure` 不同。
   *
   * ## 一致节点力
   *
   * 4 节点双线性形函数下 `f_i = ∫ N_i·(q1·e1 + q2·e2) dA`；平面矩形退化为
   * `f_i = (A/4)(q1·e1 + q2·e2)`，一般四边形用 2×2 Gauss，翘曲单元用**投影
   * 面积**；三角壳（`addShell3` / `addShell3Corotational`）退化为
   * `f_i = (A/3)(q1·e1 + q2·e2)`。零荷载与不设逐位一致；`ΣR = −q·A`。
   *
   * ⚠️ **必须在对应 `addShell*` / `addMembrane*` 之后调用**（单元要先存在，
   * 否则内核报 `UNKNOWN_ELEMENT`）。
   * 错误：参数非有限 → `INVALID_MODEL`；单元不存在 → `UNKNOWN_ELEMENT`；
   * 单元不支持膜荷载（纯板 / 框架 / 实体等）→ `INVALID_MODEL` / `NOT_IMPLEMENTED`
   * （不静默忽略）。
   */
  setShellMembraneLoad(id: number, q1: number, q2: number): void
  /**
   * 设置壳 / 板单元的法向均布压力（N/m²，正沿单元局部 `+n`）。
   *
   * `addShell4` / `addShell3` / `addPlate*` 的 `pressure` 参数与这里是同一内核
   * 状态；本入口用于在单元建好之后（例如批量工况重放荷载时）覆盖该压力。
   */
  setElementPressure(id: number, pressure: number): void
  /**
   * 添加**线性 Link 单元**（两节点、**全局坐标** 6 个对角刚度）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_link` 与
   * `fem-core/src/element/link.rs` 为准：
   *
   *  - `k1..k3`：全局 X/Y/Z 平动刚度（**N/m**）；`k4..k6`：绕全局 X/Y/Z 的
   *    转动刚度（**N·m/rad**）；
   *  - 每个分量是一根弹簧 `F_c = k_c·(u_c2 − u_c1)`，两节点等值反号耦合；
   *    刚体平移/转动不产生内力；
   *  - `k = 0` 表示该分量**不连接**（不是无穷大刚度）；某自由度没有任何刚度时
   *    整体矩阵奇异（内核报 `MATRIX_SINGULAR`）；
   *  - 内核**完全不使用节点坐标**：刚度与两节点相对位置无关，所以不会出现
   *    "坐标略有差异时局部轴翻转"；代价是 `k4..k6` 是**全局轴**转动刚度；
   *  - **允许 `n1 === n2`**（`add_element` 不检查节点互异），但此时刚度矩阵
   *    四个项落在同一自由度上互相抵消 → **刚度贡献为零**（实测端力全 0）；
   *  - Link 没有质量、不产生自重，**不接受任何分布荷载**；
   *  - 端力是 **12 元组全局节点分量** `[Fx1,Fy1,Fz1,Mx1,My1,Mz1, Fx2,...]`，
   *    符号与其它单元一致（节点作用在单元上的力），两端等值反号。
   *
   * ⚠️ 非线性静力（`solveNonlinear`）的装配按单元遍历，Link 作为线性单元
   * **可以**与共旋单元混用；适配层对它的端力口径标 `'global'`。
   */
  addLink(
    id: number,
    n1: number,
    n2: number,
    k1: number,
    k2: number,
    k3: number,
    k4: number,
    k5: number,
    k6: number,
  ): void
  /**
   * **扩展线性 Link**（fem-rs 0.4.0 起；内核 `addLinkEx`）。
   *
   * `paramsJson` 是 `{ k:[6], c:[6], beta, axes, mass, rotInertia, weight,
   * pDelta, coupledStiffness:[36], coupledDamping:[36], fixed, frequencyDependent }`
   * 的 JSON 字符串（字段名与 `LinkExParams` 的 camelCase 逐项一致，未知字段会被
   * 内核拒绝）。局部轴 / beta / 质量 / 阻尼 / 耦合 / fixed 都在这里表达。
   *
   * **可选**：0.3.x 产物没有该导出。适配层必须能力检测并显式提示升级，绝不能
   * 用旧 `addLink` 代替（那会丢掉局部轴 / 阻尼 / 耦合 / fixed）。
   */
  addLinkEx?(id: number, n1: number, n2: number, paramsJson: string): void
  /**
   * **非线性 Link**（fem-rs 0.4.0 起；内核 `addNonlinearLink`）。
   *
   * `type` 是 `multi-linear-elastic` / `multi-linear-plastic` / `gap` / `hook` /
   * `damper` / `plastic-wen` / `rubber-isolator` /
   * `high-damping-rubber-isolator` / `friction-isolator` /
   * `tc-friction-isolator`；`paramsJson` 至少含 `directions`（U1..R3 的
   * `LinkDirectionalProps`）以及 mass / rotInertia / beta / axes / pDelta / weight。
   * 线性分析仍按 `effectiveStiffness/effectiveDamping` 使用；非线性分析
   * （`solveNonlinear` / `solveNonlinearTransient`）按逐自由度本构。
   */
  addNonlinearLink?(
    id: number,
    n1: number,
    n2: number,
    type: string,
    paramsJson: string,
  ): void
  /**
   * 设置结点的**局部坐标轴**（ADR-0027；内核 `Model::set_node_axes`）。
   *
   * `axes` 是 9 个数、**行优先**：三行分别是局部 `x / y / z` 轴在全局坐标中的
   * 方向余弦（单位、两两正交、右手系，容差 1e-9）。设置后该结点的
   * `fixNode` / `setConstraint` 分量与 `addSpring` 刚度都按**局部系**解释；
   * 位移与反力仍按**全局**分量输出（内核已转回全局，适配层不再二次旋转）。
   *
   * **可选**：早于该内核能力的 WASM 产物没有这个导出。适配层据此做
   * `typeof femrsModel.setNodeAxes === 'function'` 的能力检测——缺导出时保持
   * 显式拒绝，绝不静默按全局轴求解（见 `solver.ts#applyRestraints`）。
   *
   * 错误（内核原文）：长度 ≠ 9 / 非单位 / 非正交 / 左手 / 非有限 → `[INVALID_MODEL]`；
   * 未知结点 → `[UNKNOWN_NODE]`。v1 只支持线性静力；其余入口一旦检测到任一
   * 结点有局部轴即 `[NOT_IMPLEMENTED]`。
   */
  setNodeAxes?(node: number, axes: Float64Array | number[]): void
  fixNode(node: number, comps: number[]): void
  /**
   * 施加**非零指定位移**（支座沉降 / 强制位移 / 给定位形）。
   *
   * 与 {@link fixNode} 的区别只是"约束值非零"：`value = 0` 与 `fixNode` 完全等价
   * （`fixNode` 就是按分量调 `setConstraint(.., 0)`）。语义以
   * `femrs/crates/fem-wasm/src/lib.rs` 的 `set_constraint` 为准：
   *
   *  - 方向沿该分量的**全局正方向**。全局 Z 向上时，向下沉降 `δ` 传 `-δ`；
   *    转动分量单位是 **rad**；
   *  - 同一自由度重复调用**覆盖**旧值（不叠加）；
   *  - 指定位移端的反力同样出现在 `solveStatic().reactions` 中
   *    （节点平衡未被破坏）；
   *  - 同一自由度既约束又加弹簧 → 内核抛 `INVALID_MODEL`（物理矛盾）；
   *  - 非线性入口 `solveNonlinear` 会把指定位移与荷载一起按 λ 路径加载。
   */
  setConstraint(node: number, comp: number, value: number): void
  /**
   * 指定位移的**便捷别名**（内核同一入口）：`prescribeNode(node, comp, value)`。
   *
   * 用于位移控制的基准测试与后续的位移控制分析；与 {@link setConstraint} 等价。
   * **可选**：以本适配层只依赖 `setConstraint`，旧产物缺该别名不影响生产路径。
   */
  prescribeNode?(node: number, comp: number, value: number): void
  /**
   * 添加**弹簧支座**：把节点 `node` 的分量 `comp` 用刚度 `k` 连到地面。
   *
   *  - `comp = 0/1/2`（平动）：`k` 单位 **N/m**；`comp = 3/4/5`（转动）：**N·m/rad**；
   *  - `k = 0`：**不连接**（不是无穷大刚度），调用无副作用——`Restraint.springs`
   *    的 6 分量向量可以逐分量原样传入；
   *  - 同一自由度多次调用按**并联**累加；
   *  - 弹簧只给该自由度的刚度对角加项，不影响质量；静力（含自重）/ 模态 /
   *    时程 / 屈曲 / **非线性静力（Newton）** / **弧长法** / P-Δ 都包含它。
   *    非线性的残差与切线显式叠加 `k·u` / `k`（内核 `ffa6890`）。
   *
   * 弹簧力 `k·u` 从各求解入口的结果读取：`solveStatic` / `solveNonlinear` /
   * `solvePDelta` 的 `springForces`，弧长法末态见
   * {@link FemrsArcLengthResult.finalSpringForces}。
   *
   * 同一自由度已被约束 → 抛 `INVALID_MODEL`；`k < 0` / 非有限值同样抛错。
   */
  addSpring(node: number, comp: number, k: number): void
  addLoad(node: number, comp: number, value: number): void
  /**
   * **恢复所有实体单元（hex8 / tet4）的应力**（P5.1）。
   *
   * `disp` 是线性静力结果的 `displacements`（长度 = 模型总自由度数）；
   * 返回顺序 = `Model::elements` 顺序、只含实体单元。每个条目给积分点与
   * 参数原点的 `[σxx,σyy,σzz,τxy,τyz,τzx]`（Pa，拉为正）与 von Mises。
   *
   * 退化 Jacobian（零体积 / 结点顺序写反）→ `DEGENERATE_ELEMENT`，点名单元；
   * 位移长度不符 → `DIMENSION_MISMATCH`。
   *
   * **可选**：早于 P5.1 的产物没有该导出；模型含实体单元而产物缺它时，
   * 适配层显式提示升级，不会静默不返回应力。
   */
  solidStresses?(disp: Float64Array | number[]): readonly FemrsSolidStress[]
  /**
   * **恢复所有张拉膜单元（`tension_membrane4`）的结果**（P4-B）。
   *
   * `disp` 是 `solveNonlinear` 结果的 `displacements`（长度 = 模型总自由度数）；
   * 返回顺序 = 单元添加顺序、只含张拉膜单元。每个条目是**元素级代表值**
   * （2×2 Gauss 点按 `detJ` 面积加权平均）：
   *
   * ```text
   *   { element, nx, ny, nxy,            // N/m，第二 Piola 应力合力（拉为正）
   *     sigmaX, sigmaY, tauXY,           // Pa
   *     principalMax, principalMin,      // Pa
   *     slack,                           // true = 只拉判据判为松弛，N = 0
   *     area }                           // 参考面积 m²
   * ```
   *
   * 松弛单元所有应力与膜力恒为 0（不产生压力，也不保留预张力）。
   * 位移长度不符 → `DIMENSION_MISMATCH`；单元退化 → `DEGENERATE_ELEMENT`。
   *
   * **可选**：早于 P4-B 的产物没有该导出；模型含张拉膜而产物缺它时，
   * 适配层显式提示升级，不会静默不返回膜力。
   */
  tensionMembraneResults?(disp: Float64Array | number[]): readonly FemrsTensionMembraneResult[]
  /**
   * 恢复所有悬链线索单元的端力、张力与松弛状态（`catenaryResults(disp)`）。
   *
   * 返回按加入顺序排列的全部悬链线索结果；`disp` 长度必须等于模型总自由度数。
   * **可选**：0.3.0+ 才提供。
   */
  catenaryResults?(disp: Float64Array | number[]): readonly FemrsCatenaryResult[]
  /**
   * 沿指定悬链线索的无应力弧长采样 `nPoints` 个变形后空间坐标。
   *
   * 返回扁平 `Float64Array [x0,y0,z0,...]`；`nPoints < 2` 或单元不是悬链线索时报错。
   * **可选**：0.3.0+ 才提供。
   */
  sampleCatenaryPoints?(
    id: number,
    disp: Float64Array | number[],
    nPoints: number,
  ): Float64Array
  solveStatic(): FemrsStaticResult
  solveStaticWithGravity(gravity: number): FemrsStaticResult
  /**
   * 模态分析：返回前 `numModes` 阶频率、振型与**参与系数**。
   *
   * 质量来自单元的 **lumped mass**（材料密度 × 体积，只分配到平动自由度），
   * 转动自由度质量为零，由内核用静力凝聚处理（见 fem-core `modal.rs`）。
   * 因此**材料没有密度时模型没有质量**，频率无意义——本适配层在调用前显式拒绝。
   *
   * 只用到模型几何、材料与约束；荷载不参与特征值问题。
   *
   * 请求阶数超过有质量自由度数时内核只返回 `rank(M)` 阶；调用方应读
   * `participation.numModes`，不要假定等于请求值。参与系数自内核版本
   * `fem-rs` 的 `solve_modal_js` 起给出（见 {@link FemrsModalParticipation}）。
   */
  solveModal(numModes: number): FemrsModalResult
  /**
   * **可配置模态收敛参数的分析**（B-06；fem-wasm 新产物）。
   *
   * 直接接收 `tolerance`（正的有限数）、`maxIter`（≥ 1）、`subspaceExtra`（≥ 0），
   * 对应内核 `ModalOptions` 的 `tol` / `max_iter` / `subspace_extra`。
   * **可选**：旧产物没有该入口；适配层在用户请求这些参数且入口缺失时**显式
   * 失败**，不会退回 `solveModal` 静默忽略参数。
   */
  solveModalWithOptions?(
    numModes: number,
    tolerance: number,
    maxIter: number,
    subspaceExtra: number,
  ): FemrsModalResult
  /**
   * **可配置模态收敛参数 + 逐模端力 / 反力恢复**（B-06；fem-wasm 新产物）。
   *
   * 参数与语义同 {@link solveModalWithOptions}；逐模力布局与
   * {@link solveModalWithForces} 完全一致。**可选**：旧产物缺入口时显式失败。
   */
  solveModalWithForcesWithOptions?(
    numModes: number,
    tolerance: number,
    maxIter: number,
    subspaceExtra: number,
  ): FemrsModalResult
  /**
   * **模态分析 + 逐模端力 / 支座反力恢复**（ADR-0075；fem-wasm 0.3.2+）。
   *
   * 返回与 {@link solveModal} 相同的模态字段，并在 `modeForces` 上给出逐模
   * 未缩放端力 / 反力。**可选**：旧产物没有该入口，适配层退回 `solveModal`
   * 并把"内核未提供逐模力"写成显式 omissions（不硬失败、不补零）。
   */
  solveModalWithForces?(numModes: number): FemrsModalResult
  /**
   * 线性特征值屈曲：在**当前已加到模型上的荷载**（`addLoad` 与单元 udl）
   * 形成的应力状态上解 `(K + λK_g)φ = 0`，返回屈曲因子与模态。
   *
   * ⚠️ 内核这条路径的内力来自 `solve_linear`（**没有** gravity 参数）：自重不会
   * 自动进入参考状态。适配层在参考工况 `gravity ≠ 0` 时先用
   * `solveStaticWithGravity` 把自重折成等效结点力、与工况 `forces` 合并后
   * `addLoad` 到同一模型（见 `solver.ts` 的 `#gravityEquivalentNodalLoads`），
   * 不会静默丢自重。
   */
  solveBuckling(numModes: number): FemrsBucklingResult
  /**
   * **几何非线性静力分析**（Newton–Raphson + 载荷增量 + 自动折半）；
   * 对应内核 `solve_nonlinear_js`（JS 名 `solveNonlinear`）。
   *
   * 荷载来自先前 `addLoad` / `prescribeNode` 的**参考荷载**，按
   * `λ = 1/loadSteps, …, 1` 线性加载；荷载方向在加载中不变（死荷载）。
   *
   *  - `loadSteps`：载荷增量步数，`0` → 内核缺省 10；
   *  - `maxIter`：每个增量步的 Newton 迭代上限，`0` → 缺省 50；
   *  - `tolerance`：残差**相对**容差，`0` → 缺省 1e-8。
   *
   * 力控制下 `loadFactor` 只会是 1（收敛）或函数报错；`converged === false`
   * 表示内核用尽折半重试仍未收敛，结果仍有诊断价值（见 {@link FemrsNonlinearResult}）。
   */
  solveNonlinear(
    loadSteps: number,
    maxIter: number,
    tolerance: number,
  ): FemrsNonlinearResult
  /**
   * **弧长法静力分析**（Crisfield 球面弧长）：跟踪越过极限点的**完整**平衡路径；
   * 对应内核 `solve_arc_length`（JS 名 `solveArcLength`）。
   *
   * ## 与 {@link solveNonlinear} 的本质区别
   *
   * - `solveNonlinear`：**载荷控制**——λ 是给定的，必须走到 1；给定荷载超过极限
   *   荷载时主路径上无解，Newton 可能静默跳到"跳跃后"的分支（`snapThroughSuspected`）。
   * - `solveArcLength`：把 λ 也当未知量，用弧长约束补一个方程。因此 λ 可以
   *   **下降、甚至反号**，能连续跟踪极限点、下降段与二次上升段，不会换支。
   *
   * ## 参数
   *
   * - `maxSteps`：最大增量步数（`0` → 内核缺省 100）；
   * - `maxIter`：每步最大 Newton 迭代（`0` → 缺省 50）；
   * - `tolerance`：残差相对容差（`0` → 缺省 1e-8）；
   * - `psi`：**首个增量步的载荷因子**（`≤ 0` 或非有限 → 缺省 0.1）。
   *
   * `addLoad` 给出的是**参考荷载** `F_ref`：路径点上的实际荷载 = `λ·F_ref`。
   *
   * ## 错误
   *
   * 无自由自由度、参考荷载在自由自由度上恒为 0、**非零指定位移**（弧长法要求
   * 比例加载的单一参考荷载向量）、初始切线奇异（机构）。某步折半重试仍不收敛时
   * **不抛错**，返回 `converged === false` + 已收敛路径 + `failure` 文案。
   */
  solveArcLength(
    maxSteps: number,
    maxIter: number,
    tolerance: number,
    psi: number,
  ): FemrsArcLengthResult
  /**
   * **P-Δ（二阶）分析**（线性单元 + 几何刚度 `K_g` 迭代）；
   * 对应内核 `solve_p_delta`（JS 名 `solvePDelta`）。
   *
   * 与 `solveNonlinear` 是两条不同的路径：
   *  - `solvePDelta`：小转角假设，平衡写在**未变形构形**上，把二阶效应压缩成
   *    "轴力对横向刚度的折减"（`K_t = K_L + K_g`）；线性单元（`frame3d` /
   *    `shell4` / `link`）都可用于此路径，端力口径与线性结果相同；
   *  - `solveNonlinear`：共旋单元 + Newton，平衡写在**变形后构形**上。
   *
   * 参数语义：`maxIter` 为 `0` → 内核缺省 20；`tolerance ≤ 0` → 缺省 1e-6。
   * 迭代次数用尽时**不报错**：返回最后一轮结果并置 `converged = false`；
   * 切线刚度失稳时提前停止并置 `nearCritical = true`。调用方必须读这两个标记。
   *
   * ⚠️ 内核 `solve_p_delta(model, loads, opts)` **没有重力参数**：自重不会自动
   * 进入线性基准解或轴力，适配层遇到 `gravity ≠ 0` 时显式拒绝。
   */
  solvePDelta(maxIter: number, tolerance: number): FemrsPDeltaResult
  /**
   * 添加**时程荷载模式**（瞬态分析用）；对应内核 `add_pattern`（JS 名 `addPattern`）。
   *
   * `kind` 与内核 `TimeSeries` 一一对应：
   *  - `"const"`：常量 `a`；
   *  - `"linear"`：`a + b·t`；
   *  - `"trig"`：`a·sin(2πt/b + c)`（`b` 是周期，`c` 是相位）。
   *
   * 多次调用是**叠加**的（内核把它们逐条求值后累加）。
   * 模式是**模型级**的，不属于任何工况——同一模型上只能有一组时会程。
   */
  addPattern(node: number, comp: number, kind: string, a: number, b: number, c: number): void
  /**
   * 添加**表格时程荷载**（ADR-0026 §①）；对应内核 `femmodel_addPatternTable`。
   *
   * `times` / `values` 长度相等、`times` 严格递增；求值为线性插值、区间外取
   * 端点值（不外推、不报错）。与 {@link addPattern} 一样是**叠加**的模型级模式。
   *
   * 长度不等、时间非递增、少于 2 点、含 NaN 时内核返回 `INVALID_MODEL`；
   * 适配层**不改写**这段文本（用户看到的是内核对同一份数据的判定）。
   */
  addPatternTable(
    node: number,
    comp: number,
    times: Float64Array | number[],
    values: Float64Array | number[],
  ): void
  /**
   * 设置**地面运动**（基底加速度，一致激励；ADR-0026 §②）。
   *
   * `comp` 是激励方向 0/1/2（UX/UY/UZ，转动由内核显式拒绝），`kind` 与
   * `addPattern` 同一套 `"const"` / `"linear"` / `"trig"`。求解时每个时间步的
   * 荷载向量是 `f_eff(t) = f_nodal(t) − M·r·a_g(t)`，与结点力时程**同时生效**。
   *
   * 需要质量矩阵：模型没有材料密度时内核返回 `INVALID_MODEL`（不会当 0 静默算）。
   */
  setGroundMotion(comp: number, kind: string, a: number, b: number, c: number): void
  /**
   * 设置**表格地面运动**（真实地震波）；对应内核 `femmodel_setGroundMotionTable`。
   *
   * 表格语义与 {@link addPatternTable} 相同（线性插值、区间外取端点值）。
   */
  setGroundMotionTable(
    comp: number,
    times: Float64Array | number[],
    values: Float64Array | number[],
  ): void
  /**
   * **瞬态动力分析**（Newmark-β 平均加速度法 + Rayleigh 阻尼）；
   * 对应内核 `solve_transient_js`（JS 名 `solveTransient`）。
   *
   * 求解 `M ü + C u̇ + K u = F(t)`，`C = rayleighMass·M + rayleighStiffness·K`。
   * 初位移与初速度均为 0（内核不提供初值入口），外载来自先前 `addPattern` /
   * `addPatternTable` 添加的时间序列荷载与 `setGroundMotion` /
   * `setGroundMotionTable` 设置的地面运动；单元荷载与 `addLoad` 的静力荷载**不参与**。
   *
   * 质量来自材料密度（与 modal 同一套 lumped mass）：缺密度时模型没有质量，
   * 结果无意义——本适配层在调用前显式拒绝。
   */
  solveTransient(
    dt: number,
    steps: number,
    rayleighMass: number,
    rayleighStiffness: number,
  ): FemrsTransientResult
  /**
   * **非线性瞬态动力分析**（fem-rs 0.4.0 起；内核 `solveNonlinearTransient`）：
   * HHT-α（`alpha ∈ [-1/3, 0]`；`alpha = 0` 退化为梯形 Newmark）+ Newton-Raphson，
   * 不收敛时时间子步二分并 `revert()`，最小步长仍不收敛返回显式错误。
   *
   * 荷载复用 `addPattern*` / `setGroundMotion*`；模型含非线性 Link 时必须走本入口
   *（线性 `solveTransient` 不会调用非线性本构）。结果与 `solveTransient` 兼容，
   * 另导出 `linkForces` / `cutbacks`。
   *
   * **可选**：0.3.x 产物没有该导出。适配层在需要非线性时程时必须显式失败。
   */
  solveNonlinearTransient?(
    dt: number,
    steps: number,
    rayleighMass: number,
    rayleighStiffness: number,
    alpha: number,
    maxIter: number,
    tolerance: number,
  ): FemrsTransientResult
}

/**
 * **施工阶段非线性求解结果**（`StagedFemModel.solve`；对应内核
 * `fem_core::staged::solve_staged_nonlinear`）。
 *
 * 字段名与内核 wasm 导出逐字对应（`femrs/crates/fem-wasm/src/lib.rs`
 * 的 `StagedNonlinearResultJs`）。
 *
 * ## 为什么只有"累计量"
 *
 * 内核逐阶段给出的是**阶段末状态**（同一套全局自由度上的位移/反力），可直接
 * 相减得到增量；反向（给增量、让调用方累加）会在新结点的安装位移 `u_act`
 * 上出错，所以不这样做。
 */
export interface FemrsStagedResult {
  /** 总自由度数（= 完整模型结点数 × ndf；全局 dof 布局）。 */
  readonly dofs: number
  /** 阶段数。 */
  readonly stageCount: number
  /** 逐阶段**累计**位移（长度 = stageCount × dofs，按阶段行主序）。 */
  readonly displacements: Float64Array
  /** 逐阶段**累计**支座反力（同布局；口径与 `solveNonlinear().reactions` 一致）。 */
  readonly reactions: Float64Array
  /** 每阶段 Newton 迭代总次数（长度 = stageCount）。 */
  readonly iterations: Uint32Array
  /** 各阶段**新激活单元 id**（拼接；偏移见 {@link activatedOffsets}）。 */
  readonly activated: Uint32Array
  /** 激活单元的阶段偏移（长度 = stageCount + 1，首元素 0）。 */
  readonly activatedOffsets: Uint32Array
  /** 是否所有阶段都收敛（成功返回时恒为 true；不收敛内核抛错）。 */
  readonly converged: boolean
  /** 末阶段（施工完成态）位移（长度 = dofs）。 */
  readonly finalDisplacements: Float64Array
  /** 末阶段支座反力（长度 = dofs）。 */
  readonly finalReactions: Float64Array
  /**
   * 逐阶段**累计**端力（CSR values）与偏移 / 单元 id / 逐单元口径列。
   *
   * **两级偏移**（`femrs` 的 `StagedNonlinearResultJs`，自 `50237a2` 起导出）：
   *  - {@link elementForceOffsets}：**段偏移**（每个"阶段里的一个单元"一段，
   *    长度 = 总段数 + 1，末项 = `elementForces.length`）；
   *  - {@link elementForceStageOffsets}：**阶段偏移**（每个阶段在段序列里的区间，
   *    长度 = `stageCount` + 1，末项 = `elementIds.length`）。
   *
   * 为什么需要两级：活动集逐阶段增长，各阶段单元数不同，一个
   * `stageCount × (n + 1)` 的二维偏移无法表达；两级偏移可自洽解码。
   * 同一单元在多个阶段各占一段（**不按 id 去重**），所以取某阶段的端力时
   * 要先按阶段偏移切段、再把段偏移**重新基准到 0**。
   *
   * ⚠️ **可选**：旧产物没有这些字段。缺省 = "这个产物没有端力"，而不是
   * "端力为零"——适配层据此缺省，不补 0。
   */
  readonly elementForces?: Float64Array
  readonly elementForceOffsets?: Uint32Array
  readonly elementForceStageOffsets?: Uint32Array
  readonly elementIds?: Uint32Array
  readonly elementForceBases?: readonly ('local' | 'global')[]
  readonly elementForceTypes?: readonly string[]
}

/**
 * **施工阶段建模器**（`fem-wasm` 的 `StagedFemModel`）。
 *
 * 它是内核 `solve_staged_nonlinear` 的 JS 侧入口。调用约定与语义（实读内核后归纳）：
 *
 *  - **结点、约束全局**：`addNode` / `fixNode` 一次建全，所有阶段共用；
 *  - **单元的"出生阶段" = 调用 `addFrame3D` / `addTruss` … 时的当前阶段**；
 *    同一 id 只能加一次（`DUPLICATE_ELEMENT`），内核在之后每个阶段模型里**重放**它；
 *  - `setFrameLoad` 是**单元自身**的分布荷载属性，随单元在**每个**阶段模型里重建
 *    （旧单元也必须带）；但本阶段**增量荷载**只取**新增单元**的等效节点荷载；
 *  - `addLoad` 是**本阶段新增**的集中荷载（同 `(node, comp)` 累加）；
 *  - `beginStage(gravity)`：本阶段**新激活单元**的自重加速度（增量语义，不是整模型）。
 *    内核 wasm 的阶段 `add*` 已接受可选 `density`（旧产物缺省 = 0）；本适配层为
 *    **悬链线索**传入密度，内核在出生阶段据 `beginStage(gravity)` 生成自重死荷载。
 *    其它单元入口尚未在本接口里声明/传入 `density`，按 0 处理（共旋 / 塑性铰 +
 *    `density > 0` 还会被内核显式拒绝）。
 *  - 每阶段模型 = "截至该阶段"的全部单元 + **全部结点**；结点 id 顺序必须全局一致
 *    （否则内核报 `DIMENSION_MISMATCH`）。
 */
export interface FemrsStagedModel {
  addNode(id: number, x: number, y: number, z: number): void
  /** 约束全局结点自由度（v1 只支持**零位移**约束）。 */
  fixNode(node: number, comps: readonly number[] | Uint32Array): void
  /** 开一个新阶段（`gravity` = 本阶段新激活单元的自重加速度，m/s²；0 = 不计）。 */
  beginStage(gravity: number): number
  /** 当前阶段号（1 基；0 = 还没 beginStage）。 */
  readonly stageCount: number
  addFrame3D(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    nu: number,
  ): void
  addFrame3DCorotational(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    nu: number,
  ): void
  addFrame3DPlastic(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    nu: number,
    myI: number,
    mzI: number,
    myJ: number,
    mzJ: number,
    alpha: number,
  ): void
  addTruss(id: number, n1: number, n2: number, e: number, a: number): void
  addTrussCorotational(id: number, n1: number, n2: number, e: number, a: number): void
  /** 只受拉索；`eps0` = 均匀初始应变（0 = 无预应力）。 */
  addCable(id: number, n1: number, n2: number, e: number, a: number, eps0: number): void
  /**
   * 施工阶段**线性三角壳 `Shell3`**（3 结点 × 6 自由度；CST 膜 + DKT 弯曲）。
   *
   * 阶段求解器只支持线性 Shell3；共旋三角壳没有阶段入口。`density` 用于
   * 出生阶段自重，`pressure` 是法向均布压力（死荷载）。
   */
  addShell3?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 施工阶段**线性四角壳 `Shell4`**（4 结点 × 6 自由度；Q4 膜 + MITC4 弯曲）。
   *
   * 阶段求解器只支持线性 Shell4；共旋四角壳没有阶段入口。
   */
  addShell4?(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  /**
   * 设置/覆盖施工阶段壳单元的**面内（膜）均布牵引** `(q1, q2)`（N/m²）。
   * 必须在对应壳单元加入之后调用；随该单元在每个阶段模型中重建。
   */
  setShellMembraneLoad?(id: number, q1: number, q2: number): void
  /**
   * 施工阶段弹性悬链线索（`CatenaryCable`，fem-wasm 0.3.1+）。
   *
   * 可选：旧内核没有它。`density` 是 kg/m³；出生阶段内核按实际安装弦长重算
   * 无应力原长，并把自重写成沿无应力弧长的恒定死荷载。
   */
  addCatenaryCableFromStrain?(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    eps0: number,
    density?: number,
  ): void
  /** 直接按无应力原长 `unstressedLength` 添加施工阶段悬链线索（可选入口）。 */
  addCatenaryCable?(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    unstressedLength: number,
    density?: number,
  ): void
  /**
   * 覆盖悬链线索的全局均布荷载 `[wx, wy, wz]`（N/m，沿无应力弧长）。
   * `proportional = true` 随阶段内载荷因子缩放，`false` 为恒定死荷载。
   */
  setCatenaryDistributedLoad?(
    id: number,
    wx: number,
    wy: number,
    wz: number,
    proportional?: boolean,
  ): void
  clearCatenaryLineLoads?(id: number): void
  addCatenaryLineLoad?(
    id: number,
    local: boolean,
    s0x: number,
    s0y: number,
    s0z: number,
    s1x: number,
    s1y: number,
    s1z: number,
    proportional?: boolean,
  ): void
  clearCatenaryPointLoads?(id: number): void
  addCatenaryPointLoad?(
    id: number,
    atFraction: number,
    local: boolean,
    fx: number,
    fy: number,
    fz: number,
    proportional?: boolean,
  ): void
  setCatenaryTemperature?(id: number, deltaT: number, alpha: number): void
  setCatenaryInitialStrainLoad?(id: number, eps: number): void
  /** 单元局部分布荷载（`comp`：0 = 局部 x、1 = 局部 y、2 = 局部 z；覆盖同向旧值）。 */
  setFrameLoad(id: number, comp: number, q1: number, q2: number): void
  /** 本阶段新增集中荷载（同一 `(node, comp)` 累加）。 */
  addLoad(node: number, comp: number, value: number): void
  /**
   * 求解：`maxIter` / `tolerance` / `substeps` 与 `FemModel.solveNonlinear`
   * 同义（`0` 分别取缺省 50 / 1e-8 / 4）。
   */
  solve(maxIter: number, tolerance: number, substeps: number): FemrsStagedResult
}

/** femrs 的 WASM 模块。 */
export interface FemrsModule {
  readonly FemModel: new (ndf: number) => FemrsModel
  /**
   * 施工阶段建模器。
   *
   * **可选**：早于 T3 的产物没有它。缺它就说明"这个内核版本不支持非线性阶段化"，
   * 适配层必须显式失败并提示升级产物——不能退回"逐阶段 solve"，那会丢掉
   * `u_act` 与塑性状态。
   */
  readonly StagedFemModel?: new (ndf: number) => FemrsStagedModel
  version(): string
}
