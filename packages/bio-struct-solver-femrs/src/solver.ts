import {
  DEFAULT_ARCLENGTH,
  DEFAULT_MODAL_COUNT,
  DEFAULT_NONLINEAR,
  DEFAULT_PDELTA,
  ElementTypeRegistry,
  FRAME3D_COROTATIONAL_ELEMENT_TYPE,
  FRAME3D_ELEMENT_TYPE,
  FRAME3D_PLASTIC_ELEMENT_TYPE,
  IYZ_ZERO_TOLERANCE,
  LINK_ELEMENT_TYPE,
  LINK_STIFFNESS_KEYS,
  PRINCIPAL_ANGLE_TOLERANCE,
  SHELL4_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  SHELL4_MEMBRANE_Q1_COMPONENT,
  SHELL4_MEMBRANE_Q2_COMPONENT,
  SHELL4_PRESSURE_COMPONENT,
  TRUSS_COROTATIONAL_ELEMENT_TYPE,
  checkTypeSupport,
  frameAxes,
  hashAnalysisModel,
  projectPrincipalMoments,
  projectShearAreas,
  sectionAxesProblem,
  isShellElementType,
  validateAnalysisModel,
  hashStagedAnalysis,
  computeSpectrumResponse,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisType,
  ArcLengthOutcome,
  BucklingOutcome,
  CaseResult,
  ElementEndForceBasis,
  ElementLocalEndForces,
  ElementTemperature,
  LoadCase,
  LocalEndForcesOmission,
  ModalOutcome,
  ModalParticipation,
  NonlinearOutcome,
  PDeltaOutcome,
  Provenance,
  Restraint,
  SolveOptions,
  SolveResult,
  SpectrumOutcome,
  StagedSolveInput,
  StagedSolveResult,
  StagedSolveStageOutcome,
  StructSolverService,
  TimeHistoryOutcome,
} from '@zhuoju36/bio-struct-analysis'

import { rectanglePrincipalMoments } from '@zhuoju36/bio-struct-model'
import type { PrincipalMoments, Vector3 } from '@zhuoju36/bio-struct-model'

import type {
  FemrsArcLengthResult,
  FemrsBucklingResult,
  FemrsModalResult,
  FemrsModel,
  FemrsModule,
  FemrsNonlinearResult,
  FemrsPDeltaResult,
  FemrsStagedModel,
  FemrsTransientResult,
} from './module.ts'

/** 适配层选项。 */
export interface FemrsSolverOptions {
  /** 加载 femrs WASM 模块。模块形态随构建目标而异，故由调用方注入。 */
  readonly load: () => FemrsModule | Promise<FemrsModule>
  /** 派生规则指纹，写进溯源信息。 */
  readonly derivationFingerprint?: string
  /** 引用的规范版本。 */
  readonly standards?: readonly string[]
  /**
   * 重力加速度（m/s²），默认 9.80665。
   *
   * IR 的 `LoadCase.gravity` 是**自重系数**（1.0 = 按材料容重施加），
   * 适配层把它乘以本值再传给内核的 `solveStaticWithGravity`（内核要的是加速度，
   * 不是系数）。材料缺 `density` 时内核仍按 0 算——那条由派生层显式拒绝。
   */
  readonly gravity?: number
  /** 求解器代码哈希（随版本变化）。 */
  readonly codeHash?: string
}

/**
 * femrs 适配层支持的单元类型。
 *
 * `shell4` 自本任务起接通（内核 `addShell4` 早已存在，此前 bio 侧没接）。
 * 壳的**面荷载**也一并接通：内核 `addShell4(..., pressure?)` 收一个沿单元法向的
 * 标量压力（`Shell4::pressure`），路由见本文件的 {@link FemrsSolver.#buildGeometry}。
 *
 * 共旋梁柱 / 共旋桁架自几何非线性任务起接通：它们**只能**在
 * `analysisType: 'nonlinear-static'` 下使用（线性分析里出现会被显式拒绝，
 * 见 {@link FemrsSolver.#buildGeometry}），避免"共旋单元按线性求解"的静默降级。
 *
 * `shell4-corotational`（共旋 MITC4 壳）自"板墙大位移"任务起接通：与线性壳
 * **共用同一套 props（E/ν/t/density）与面荷载分量语义**（内核两份签名逐位对齐），
 * 差别只在"几何非线性"——它**只能**在 `nonlinear-static` / `arc-length` 下使用
 * （`solveStatic` 在零构形取一次切线，等价于线性壳）。端力与线性壳相同：
 * **全局 24 分量**（4 节点 × 6），`bases = 'global'`。温度不支持（内核
 * `NOT_IMPLEMENTED`），派生 / IR 校验 / 适配层三层显式拒绝。
 *
 * `link`（两结点全局坐标 6 刚度线性连接）自文档层接通：线性路径与非线性路径
 * **都允许**（内核 Newton 装配按单元遍历，线性 Link 与共旋单元可混用）；
 * 它的端力是全局 12 元组，所以在两条路径里 `bases` 都标 `'global'`。
 *
 * `frame3d-plastic`（集中塑性铰，材料非线性）自文档层塑性铰接通：**只能**在
 * `nonlinear-static` 下使用（与共旋单元共用 `solveNonlinear` 的 Newton 路径），
 * 线性 / P-Δ 里出现会被显式拒绝。它的端力是**局部** 12 元组（与 `frame3d` 同口径），
 * 所以在两张端力表里都标 `'local'`。
 */
export const FEMRS_SUPPORTED_TYPES = [
  'frame3d',
  FRAME3D_COROTATIONAL_ELEMENT_TYPE.id,
  FRAME3D_PLASTIC_ELEMENT_TYPE.id,
  TRUSS_COROTATIONAL_ELEMENT_TYPE.id,
  'shell4',
  SHELL4_COROTATIONAL_ELEMENT_TYPE.id,
  LINK_ELEMENT_TYPE.id,
] as const

/**
 * femrs 适配层支持的分析类型。
 *
 * 六条路径都已接通：`solveStatic` / `solveStaticWithGravity`（linear）、
 * `solveModal`（modal）、`solveBuckling`（buckling）、`solveTransient`（time-history）、
 * `solveNonlinear`（nonlinear-static，共旋单元 + Newton 增量加载）、
 * `solvePDelta`（p-delta，线性单元 + 几何刚度 `K_g` 迭代）。
 *
 * 弧长法（`arc-length`）自本期接通：单元与 `nonlinear-static` 相同（共旋单元），
 * 但求解入口是 `solveArcLength`——它把载荷因子 λ 也当未知量，结果是一条**路径**
 * （见 `ArcLengthOutcome`），而不是"λ=1 的终态"。两条路径**不能互相冒充**：
 * 力控制遇到极限点时可能跳到远分支，弧长法不会；反过来弧长法的末态也不对应
 * 任何设计荷载。
 *
 * P-Δ 与 nonlinear-static **是两条不同的路径**，不能互相冒充：前者是
 * 小转角下"线性刚度 + 几何刚度折减"，后者在变形后构形上做平衡迭代。
 *
 * 反应谱（`response-spectrum`）自本期接通：它没有独立的内核入口，而是在**同一次
 * 求解**里先调 `solveModal`（取频率 / 振型 / 参与系数），再由契约包的
 * `computeSpectrumResponse` 做 SRSS / CQC / ABS 组合。这一步是纯 JS 数学，
 * 因此它不需要新内核能力——但**需要内核导出参与系数**（旧内核缺 `participation`
 * 时本适配层对 reaction-spectrum 显式失败，不会用 `Γ=1` 近似）。
 *
 * pushover 仍不在这里声明：内核没有对应入口，声明了就会被 `pick`
 * 选中、把未完成的链路暴露成"能算"。
 */
export const FEMRS_SUPPORTED_ANALYSIS_TYPES = [
  'linear',
  'nonlinear-static',
  'arc-length',
  'p-delta',
  'modal',
  'buckling',
  'time-history',
  'response-spectrum',
] as const

/**
 * 阶段化非线性分析（T3）可以使用的单元类型。
 *
 * 内核 `StagedFemModel` 的建模器本身还支持 `frame3d`（线性弹性）、`truss`、
 * `cable`，但**本适配层在 `nonlinear-static` 下不接受它们**：
 *
 *  - `frame3d`：切线在零构形上取一次就固定，放进"非线性"里等价于一根线性
 *    Euler–Bernoulli 梁——"算完了"却没有几何非线性（与一次性非线性路径的拒绝
 *    理由完全相同，见 `#buildGeometry` 的 `mode === 'nonlinear'` 分支）；
 *  - `truss` / `cable`：bio 的派生层**不产出**这两种类型（没有对应的构件种类 /
 *    单元声明），所以这里不写它们的建模分支。等 bio 支持它们时再补——
 *    现在写分支就是"永远不会执行、也就永远不会被验证"的代码。
 *
 * 壳 / Link 也不在集合里：内核 `solve_staged_nonlinear` 对它们直接
 * NOT_IMPLEMENTED（壳的 `u_act` 涉及翘曲法向、Link 没有出生构形）。
 */
export const FEMRS_STAGED_TYPES = [
  FRAME3D_COROTATIONAL_ELEMENT_TYPE.id,
  FRAME3D_PLASTIC_ELEMENT_TYPE.id,
  TRUSS_COROTATIONAL_ELEMENT_TYPE.id,
] as const

/** 阶段化支持的单元类型集合（查表用，避免每次 `includes`）。 */
const STAGED_TYPE_SET: ReadonlySet<string> = new Set(FEMRS_STAGED_TYPES)

/**
 * 阶段化建模前的能力检查：只允许 {@link FEMRS_STAGED_TYPES}。
 *
 * 每一次拒绝都点名"内核支持什么、bio 为什么不接受"，而不是让内核抛一条
 * 没有上下文的 `NOT_IMPLEMENTED`——这是"不静默降级"的另一半：**显式失败也要可操作**。
 */
function assertStagedElementTypes(model: AnalysisModel): void {
  for (const element of model.elements) {
    if (STAGED_TYPE_SET.has(element.type)) continue
    if (isShellElementType(element.type)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）是壳，但本次是「施工阶段 + nonlinear-static」：` +
          '**内核已支持非线性阶段，但不支持壳的阶段化**（新壳片的无应力安装构形要连法向翘曲一起定，' +
          '`solve_staged_nonlinear` 对壳直接 NOT_IMPLEMENTED）。' +
          '改法：把分析类型改回 linear（壳必须第 1 阶段激活），或删除施工阶段做一次性非线性分析。',
      )
    }
    if (element.type === LINK_ELEMENT_TYPE.id) {
      throw new Error(
        `单元 ${element.id} 是 Link，但本次是「施工阶段 + nonlinear-static」：` +
          '**内核已支持非线性阶段，但不支持 Link 的阶段化**（Link 没有出生构形，直接 NOT_IMPLEMENTED）。' +
          '改法：把分析类型改回 linear，或删除 Link 改用刚性梁 / 桁架单元显式建模。',
      )
    }
    if (element.type === FRAME3D_ELEMENT_TYPE.id) {
      throw new Error(
        `单元 ${element.id} 是线性 frame3d，但本次是「施工阶段 + nonlinear-static」：` +
          '线性 frame3d 的切线在零构形上取一次就固定，逐阶段加载不会得到几何非线性' +
          '（等价于一根线性梁，新单元出生时的安装构形也只剩一阶近似）。' +
          '非线性梁柱请用共旋单元（frame3d-corotational）或集中塑性铰单元（frame3d-plastic）。' +
          '请重新派生（把文档分析类型设为 nonlinear-static），或改用 linear 分析。',
      )
    }
    throw new Error(
      `单元 ${element.id}（${element.type}）不支持阶段化非线性分析：` +
        `内核的阶段建模器只提供 2 结点杆系单元（共旋梁柱 / 塑性铰 / 桁架），` +
        `本适配层接受 ${FEMRS_STAGED_TYPES.join(' / ')}。`,
    )
  }
}

/**
 * 阶段化建模不接受**端部释放**。
 *
 * `StagedFemModel.addFrame3DCorotational` / `addFrame3DPlastic` 没有 `hinge1/hinge2`
 * 参数（不像 `FemModel.addFrame3D`），而释放会改变单元的刚体模式与 `u_act` 的采样，
 * 不能静默忽略。IR 校验对非线性路径已拒绝释放（`element-release-in-nonlinear`），
 * 这里再挡一次，因为 `solveStaged` 允许绕过校验被直接调用。
 */
function assertNoStagedReleases(element: AnalysisElement): void {
  const ends: ('i' | 'j')[] = []
  for (const end of ['i', 'j'] as const) {
    const released = element.releases?.[end]
    if (Array.isArray(released) && released.length > 0) ends.push(end)
  }
  if (ends.length === 0) return
  throw new Error(
    `单元 ${element.id}（${element.type}）的 ${ends.join(' / ')} 端有释放 [${ends
      .map((end) => (element.releases?.[end] ?? []).join(', '))
      .join(' | ')}]，但阶段化的共旋 / 塑性铰单元没有铰参数：` +
      '释放会改变单元刚体模式与安装构形 u_act 的采样，内核的阶段建模器没有表达它的地方。' +
      '请把铰接处拆成两个结点（此时释放为 0，模型完全精确），或改用 linear 分析。',
  )
}

/**
 * 阶段化的约束能力边界：**只接受零位移约束**。
 *
 * 内核 `StagedFemModel.fixNode` 只有"约束到 0"：
 *  - 节点弹簧 → `solve_staged_nonlinear` 的阶段装配直接 NOT_IMPLEMENTED；
 *  - 非零沉降 / 支座移动 → 内核明确要求"对每个阶段单独调用
 *    `solve_static_nonlinear_from`"，阶段化 v1 不支持。
 *
 * 两处都在这里**显式失败**并给出改法，而不是让内核抛一条没有上下文的错误。
 */
function assertStagedRestraintSupported(restraint: Restraint, where: string): void {
  const springs = restraint.springs
  if (Array.isArray(springs) && springs.some((stiffness) => stiffness !== 0)) {
    throw new Error(
      `${where}结点 ${restraint.node} 带节点弹簧刚度 [${springs.join(', ')}]，但本次是阶段化非线性分析：` +
        '内核的阶段装配只接受零位移约束，节点弹簧直接 NOT_IMPLEMENTED。' +
        '请把弹簧改用显式的 Link / 杆单元，或把分析类型改回 linear（线性阶段化支持弹簧）。',
    )
  }
  const settlement = restraint.settlement
  if (Array.isArray(settlement) && settlement.some((value) => value !== 0)) {
    throw new Error(
      `${where}结点 ${restraint.node} 有非零沉降 [${settlement.join(', ')}]，但本次是阶段化非线性分析：` +
        '内核 v1 不支持"在某一阶段施加强制位移 / 支座移动"，`StagedFemModel` 只有零位移约束。' +
        '请把沉降置 0，或删除施工阶段做一次性分析。',
    )
  }
}

/**
 * `LoadCase.gravityElements` 的**有效自重范围**（ADR-0022 §二④）。
 *
 * 返回 `undefined` = 缺省语义「全部单元」（IR 没给该字段，或自重系数为 0——
 * 后者本来就不施加任何自重，范围没有意义；此时也**不能**把密度清零，否则
 * `mass` 会从"模型质量"变成"0"）；返回集合 = 只对**集合内**的单元施加自重。
 *
 * ## 空数组 = 一个单元都不施加（不是"全部"）
 *
 * 这是本适配层自己的兜底读法：IR 契约规定"缺省 = 全部"，而空数组会被误读成
 * "没有任何构件自重"，所以校验器把它报成 `loadcase-gravity-elements-empty`
 * error。正常 `solve` 路径走不到这里；但 `solve` 是公开入口（可以绕过校验直接
 * 调），若真收到空数组，唯一安全的读法是"一个都不施加"——把它理解成"全部"
 * 会把整份自重加进去。
 *
 * ## 为什么用密度过滤而不是等效节点力
 *
 * 自重是**体积力**：杆件 `ρ·A·g`、壳 `ρ·t·g`，由内核 `Element::self_weight`
 * 装配成一致的节点力（壳按面积分到角点，一般四边形的角点分配并不等于每点
 * `A/4`）。把未列出的单元密度置 0 等于"这些单元不产生自重"，而列出的单元
 * **沿用内核自己的装配**——不写第二份等效节点力实现（ADR-0022 §二"被否"最后
 * 一行：两份实现必然漂移）。算例 D（单阶段 = 一次性 `gravity`）因此能逐位对上。
 *
 * ## 显式失败
 *
 * 非法 id（非正整数）、悬空 id（模型里没有那个单元）一律抛可操作错误：
 * 悬空 id 会被静默忽略、导致自重偏小，那比报错危险得多。
 *
 * @param elementIds 模型里**真实存在**的单元 id 集合（用于悬空检查）。
 */
export function gravityElementFilterOf(
  loadCase: Pick<LoadCase, 'name' | 'gravity' | 'gravityElements'>,
  elementIds: ReadonlySet<number>,
): ReadonlySet<number> | undefined {
  const raw: unknown = loadCase.gravityElements
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new Error(
      `工况「${loadCase.name}」的 gravityElements=${describeValue(raw)} 非法：` +
        '必须是单元 id 数组（正整数）。它决定自重作用范围，非法值无法确定施加到哪些单元。',
    )
  }
  if ((loadCase.gravity ?? 0) === 0) {
    // 没有自重系数：范围不会被读取。IR 校验会报 warning；这里按"全部"处理，
    // 以免把密度清零后 `mass` 悄悄变成 0（那是更危险的静默错误）。
    return undefined
  }
  const filter = new Set<number>()
  for (const value of raw as readonly unknown[]) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new Error(
        `工况「${loadCase.name}」的 gravityElements 含非法单元 id ${describeValue(value)}：` +
          '必须是正整数。非正/非整数 id 无法定位单元，自重的施加范围会失去意义。',
      )
    }
    if (!elementIds.has(value)) {
      throw new Error(
        `工况「${loadCase.name}」的 gravityElements 引用了不存在的单元 ${value}：` +
          '自重的展开按单元定位，悬空 id 会被静默忽略、导致自重偏小。' +
          '请删除该 id，或确认模型是否少了那根构件。',
      )
    }
    filter.add(value)
  }
  return filter
}

/** 默认重力加速度（m/s²）；`LoadCase.gravity` 是系数，必须乘上它才是内核要的量。 */
const DEFAULT_GRAVITY_ACCELERATION = 9.80665

/**
 * 施加约束时所处的分析路径。
 *
 * 它决定哪些**约束来源**在这条路径上真的会被内核使用——不是"顺手换个分支"：
 *
 *  - `'linear'`：静力 / 自重 / 模态 / 屈曲 / P-Δ。内核装配（`analysis::assemble`）
 *    同时包含节点弹簧与指定位移，三者都原样传给内核；
 *  - `'nonlinear'`：几何非线性静力。内核 Newton 装配**包含节点弹簧**（残差与
 *    切线显式叠加 `k·u` / `k`，内核 `ffa6890`），非零 `springs` 正常传入；
 *    指定位移则与荷载一起走 λ 路径，也可以传；
 *  - `'arc-length'`：弧长法。与 `'nonlinear'` 共用共旋单元装配，节点弹簧同样
 *    进入切线 / 残差；**额外**拒绝非零指定位移——弧长法要求"单一参考荷载向量
 *    比例加载"，指定位移不是参考荷载的倍数，内核直接报错；
 *  - `'transient'`：时程分析。内核以**零初始构形**积分，指定位移只被当成
 *    "该自由度固定"、非零值会被静默丢掉，所以非零 `settlement` 必须显式拒绝；
 *    弹簧在瞬态装配里是包含的，可以传。
 */
type RestraintPath = 'linear' | 'nonlinear' | 'arc-length' | 'transient'

/**
 * femrs 求解器适配。
 *
 * 它做三件事：
 *  1. **校验**：单元类型支持性 + 模型自洽性，不通过就**显式失败**；
 *  2. **换算**：分析模型 IR → femrs 的调用序列，
 *     包括把截面的主惯性矩**投影**到 femrs 的局部轴上；
 *  3. **求解**：逐工况求解，线性静力下按叠加原理得到组合结果。
 *
 * ## 默认已是 Timoshenko（含剪切变形）
 *
 * 内核的 `Frame3D` 默认 `φ = 12·E·I/(G·A_s·L²)`，刚度块整体带 `1/(1+φ)`；
 * `G = E/(2(1+ν))` **同时**决定剪切刚度与扭转刚度 `GJ`。适配层的接线是：
 *  - `nu`：IR props 给了就传；没给传 `undefined` → wasm 绑定层的兼容缺省
 *    **0.3**（内核本身要求 ν 必填）。适配层**不自己补 0.3**，
 *    否则"材料没给"与"材料给了 0.3"在结果里再也分不开。
 *  - `as_y` / `as_z`：IR props 的 `Asu`/`Asv` 按与 `Iu`/`Iv` **相同**的方式
 *    投影到局部轴；两项都没给时传 `undefined` → 内核按 **κ·A** 缺省。
 *    ⚠️ 非矩形截面（H / 箱形）的 κ·A 只是**近似**（真实剪切面积主要由腹板承担），
 *    这类截面建议在文档层显式给出 `Asu/Asv`。
 *
 * 要让某个方向退回 Euler–Bernoulli，在 IR props 里给 `Asu`/`Asv = Infinity`：
 * 内核把 `A_s = ∞` 解释为 `φ = 0`，刚度块逐位退化为经典梁理论。
 *
 * ## 壳单元（`shell4`）
 *
 * `shell4` 直接映射到内核的 4 结点平壳（膜 Q4 + MITC4 板弯曲 + 钻孔弹簧），
 * 每结点 6 自由度。IR props 只需 `E` / `nu` / `thickness`（可选 `density` 供自重）。
 *
 * 壳的**面荷载**走 IR 的 `ElementLoad.components[2]`（局部 z = 法向，单位 N/m²），
 * 映射到 `addShell4` / `addShell4Corotational` 尾部的 `pressure` 参数。这不是
 * "借用梁的 qz"：壳的局部 z 本来就是法向，分量语义由 `SHELL4_LOAD_COMPONENTS` /
 * `ElementTypeSpec` 声明。同一单元的多条 `ElementLoad` 仍按 IR 契约线性叠加
 * （派生层通常已合并成一条）。
 *
 * ## 壳单元（`shell4-corotational`）
 *
 * `nonlinear-static` / `arc-length` 下板/墙派生的是**共旋壳**（几何非线性 MITC4），
 * 构造入口 `addShell4Corotational`，参数与 `addShell4` 逐位对齐；面内牵引仍走
 * `setShellMembraneLoad`（同一套 `q1/q2`）。核内核非线性装配把单元等效荷载
 * 加回外部荷载向量，所以压力 / 膜荷载与结点力走**同一条 λ 路径**。
 * 端力是**全局 24 分量**（与线性壳同布局），`bases = 'global'`。
 */
export class FemrsSolver implements StructSolverService {
  readonly solverId = 'femrs'
  readonly supportedTypes: readonly string[] = FEMRS_SUPPORTED_TYPES
  readonly supportedAnalysisTypes: readonly AnalysisType[] = FEMRS_SUPPORTED_ANALYSIS_TYPES

  readonly #types = new ElementTypeRegistry()
  readonly #options: FemrsSolverOptions
  #module: FemrsModule | undefined
  #version = 'unknown'

  /** 求解器版本，加载模块后才有确定值。 */
  get solverVersion(): string {
    return this.#version
  }

  constructor(options: FemrsSolverOptions) {
    this.#options = options
    // frame3d 的能力声明只有一份，放在契约包里（`FRAME3D_ELEMENT_TYPE`）：
    // 派生层的 local-x 早失败守卫与这里的 IR 校验都读它，适配层不再另写一份。
    this.#types.register(FRAME3D_ELEMENT_TYPE)
    // 壳的能力声明只有一份，放在契约包里（`SHELL4_ELEMENT_TYPE`）：
    // 派生层据此产出 props 与面荷载分量，这里据此做 IR 校验。
    // `loadComponents = 3` / `supportedLoadComponents = [0, 1, 2]` 是内核
    // "面内牵引（setShellMembraneLoad）+ 法向压力（addShell4 的 pressure）"
    // 两个独立入口的如实表达。
    this.#types.register(SHELL4_ELEMENT_TYPE)
    // 共旋壳：与线性壳同一套 props / 面荷载分量语义（内核两份入口逐位对齐），
    // 差别只在"几何非线性"与"必须走非线性 / 弧长入口"。声明同样只有一份。
    this.#types.register(SHELL4_COROTATIONAL_ELEMENT_TYPE)
    // 共旋单元的能力声明同样只有一份（契约包）。它们只在 nonlinear-static 下可用：
    // 用在哪条分析路径由本适配层的 `#buildGeometry` 把关，类型声明只表达
    // 分量语义与必需属性。
    this.#types.register(FRAME3D_COROTATIONAL_ELEMENT_TYPE)
    this.#types.register(TRUSS_COROTATIONAL_ELEMENT_TYPE)
    // 集中塑性铰（材料非线性）同样只在 nonlinear-static 下可用；requiredProps
    // 里的 `plastic` 是 4 个铰容量 + 硬化比，由派生层写入（见 derive.ts）。
    this.#types.register(FRAME3D_PLASTIC_ELEMENT_TYPE)
    // Link：声明只有一份（契约包），派生与 IR 校验都按它判断
    // "几个结点 / 几个荷载分量 / 需要哪些 props"，适配层不再另写一份。
    this.#types.register(LINK_ELEMENT_TYPE)
  }

  async solve(model: AnalysisModel, options: SolveOptions = {}): Promise<SolveResult> {
    // ── 0. 先算输入哈希 ──────────────────────────────────────
    // 放在加载内核之前：IR 里若混入 Map/Date/类实例等无法规范化的东西，
    // 这里立刻失败，而不是算完一遍、拼 provenance 时才发现。
    // 同时避免大模型白算一遍——哈希只算一次，随后直接复用。
    const inputHash = hashAnalysisModel(model)
    // 缺省 linear：本字段引入之前的 IR 都是静力模型。
    const analysisType: AnalysisType = model.analysisType ?? 'linear'

    const module = await this.#load()
    this.#version = module.version()

    // ── 1. 校验：单元类型支持性 ────────────────────────────────
    const support = checkTypeSupport(model, this.#types)
    if (!support.ok) {
      throw new Error(
        `femrs 不支持这些单元类型: ${support.missing.join(', ')}。` +
          `femrs 当前只提供 ${FEMRS_SUPPORTED_TYPES.join(', ')}。`,
      )
    }

    // ── 2. 校验：模型自洽性 ──────────────────────────────────
    // warning（例如给静力模型配了模态数）不阻断求解：它只是"配置多半写错了"的提示。
    // 只有 error 拒绝，并且一次列全。
    const validation = validateAnalysisModel(model, this.#types)
    const validationErrors = validation.issues.filter((issue) => issue.severity !== 'warning')
    if (validationErrors.length > 0) {
      const detail = validationErrors.map((i) => `${i.code}: ${i.message}`).join('; ')
      throw new Error(`分析模型不自洽，拒绝求解：${detail}`)
    }

    // ── 2b. 求解器能力：指定位移的路径差异 ──────────────────────
    // 约束在**求解时**才展开（`#applyRestraints`）：
    //  - 节点弹簧：线性 / 模态 / 屈曲 / 时程 / P-Δ / 非线性静力 / 弧长法
    //    的内核装配都包含它，一律原样传入；
    //  - 指定位移：线性/屈曲/非线性会用它的值，时程以零初始构形积分、只当固定，
    //    弧长法要求单一参考荷载比例加载。这两条由 `#applyRestraints` 按路径显式
    //    拒绝，不会静默忽略。

    const provenance = this.#provenance(inputHash, support.required)

    // ── 3. 按分析类型分派 ────────────────────────────────────
    // 未实现的类型已由 IR 校验拒绝；这里再兜一层，防止调用方绕过校验直接解 IR。
    // 绝不在 default 里退回静力：那正是"选了 modal、实际做静力"的静默降级。
    switch (analysisType) {
      case 'linear':
        return { cases: this.#solveLinear(module, model, options), provenance }
      case 'modal':
        return {
          cases: emptyCases(),
          modal: this.#solveModal(module, model, options),
          provenance,
        }
      case 'buckling':
        return {
          cases: emptyCases(),
          buckling: this.#solveBuckling(module, model, options),
          provenance,
        }
      case 'time-history':
        return {
          cases: emptyCases(),
          timeHistory: this.#solveTimeHistory(module, model, options),
          provenance,
        }
      case 'nonlinear-static': {
        const outcome = this.#solveNonlinearStatic(module, model, options)
        return {
          // 非线性不按工况叠加，但**保留一条参考工况**，让工具/结果统一读取位移与反力。
          cases: outcome.cases,
          nonlinear: outcome.nonlinear,
          provenance,
        }
      }
      case 'arc-length': {
        const outcome = this.#solveArcLength(module, model, options)
        return {
          // 弧长法同样不按工况叠加，`cases` 只保留一条参考工况的**末态**，
          // 供应力/验算复用现有链路；整条路径在 `arcLength.path`（只含 λ 与范数）。
          cases: outcome.cases,
          arcLength: outcome.arcLength,
          provenance,
        }
      }
      case 'p-delta': {
        const outcome = this.#solvePDelta(module, model, options)
        // P-Δ 与线性同口径的端力进 `localEndForces`（不是 nonlinear 的 globalEndForces），
        // 同时也只保留一条参考工况——它同样不按组合叠加。
        return {
          cases: outcome.cases,
          pDelta: outcome.pDelta,
          provenance,
        }
      }
      case 'response-spectrum':
        return {
          // 反应谱不是"某工况的响应"：谱代表地面运动，`cases` 必须为空。
          // 模态结果只在内部使用，**不回填** `modal`——避免调用方把"顺带算的
          // 中间量"当成一次模态分析结果（modal 字段的契约是
          // analysisType === 'modal' 才给）。
          cases: emptyCases(),
          responseSpectrum: this.#solveResponseSpectrum(module, model, options),
          provenance,
        }
      default:
        throw new Error(
          `femrs 适配层不支持分析类型 ${String(analysisType)}：` +
            `只支持 ${FEMRS_SUPPORTED_ANALYSIS_TYPES.join(' / ')}。` +
            '请把文档的分析类型改成这八者之一（不会按线性静力凑合算）。',
        )
    }
  }

  /**
   * **阶段化求解**（ADR-0022 §三 / §六，T3）：整条阶段序列交给内核
   * `StagedFemModel`（`solve_staged_nonlinear`）一次算完。
   *
   * ## 为什么必须一次算完
   *
   * 线性阶段化可以"逐阶段解子模型再累加"（叠加原理）。非线性下不行：
   * 新单元出生时要固定**安装构形** `u_act`（阶段起点位移在单元自由度上的采样），
   * 塑性铰的 `θp` 要跨阶段累积——这两件事只有内核的阶段求解器知道，拆成多次
   * `solve` 会得到"新构件一出生就带着前期变形"和"每个阶段从零屈服"的假结果。
   *
   * ## 本方法的建模序列（与内核调用约定逐条对应）
   *
   * 1. **全部结点**（完整模型的结点表，含尚未激活的）一次 `addNode`：
   *    内核要求每阶段模型的 `ndf` / 结点数 / `n_dofs` / 结点 id 顺序**完全一致**，
   *    所以不能只加"本阶段活动"的结点；
   * 2. 约束一次 `fixNode`（阶段化 v1 只有零位移约束）；
   * 3. 逐阶段 `beginStage(gravity)` + 只 `add*` **本阶段新出现的单元**；
   *    内核在之后每个阶段模型里按同一套参数重放它们（这就是"每阶段重建全部活动
   *    单元"的实现方式——不是我们在 JS 里重复 add，而是内核的 build_stage 重放）；
   * 4. 单元的分布荷载：内核 `add*` 没有 udl 参数，只有 `setFrameLoad(id, comp, q1, q2)`。
   *    但 `frame3d-corotational` / `frame3d-plastic` 的 `set_element_local_distributed_load`
   *    在核心里是 NOT_IMPLEMENTED（与一次性非线性路径同一处境），所以这两类单元的
   *    udl 按**参考构形**折算成 Hermite 一致节点力（死荷载），在**出生阶段**用
   *    `addLoad` 施加——与 `#solveNonlinearStatic` 对同两类单元的处理完全一致；
   * 5. 结点荷载：`addLoad` **只加本阶段新增的**（内核语义：增量）。
   *
   * ## 阶段自重的现状（⚠️ 内核产物缺口，不是本适配层的取舍）
   *
   * `beginStage(gravity)` 的内核语义是**增量**：只对本阶段新激活单元调用
   * `Element::self_weight`。但当前 wasm 建模器的 `StagedElem::build()` 从不给单元
   * 传 `density`（`addFrame3D` 等入口也没有这个参数），而 `Frame3D::self_weight`
   * 在 `density <= 0` 时直接返回零——**本次构建的产物里阶段自重会是 0**。
   * 适配层照内核契约传 `beginStage(gravity·g)`（系数 × 重力加速度），不自己折算成
   * 结点力（ADR-0022 §二④：自重装配只有内核一份实现，重写必然漂移）。
   *
   * 解除条件（femrs 侧）：`StagedElem` 各变体加 `density` 并在 `build()` 里
   * `with_density`、wasm `addFrame3D` / `addTruss` / `addCable` 增可选末位 `density`。
   * 产物到位后本方法**无需改动**即生效（重力加速度已经在传）。
   *
   * ## 结果口径
   *
   * 返回**逐阶段累计量**（内核就是累计量），不折算增量：增量 = 相邻两阶段相减，
   * 由编排层做（`StagedAnalysisRun.incremental`）。端力目前**缺省**——内核 Rust 侧
   * 有 `element_forces`，但 wasm 绑定还没导出（见 `FemrsStagedResult.elementForces`
   * 的说明）；不补 0，也不在外部按位移复算（共旋单元端力取决于 `u_act` 与塑性状态）。
   */
  async solveStaged(
    input: StagedSolveInput,
    _options: SolveOptions = {},
  ): Promise<StagedSolveResult> {
    const fullModel = input.model
    // ── 0. 分析类型：阶段化只有非线性静力走这条入口 ──────────────
    // 线性阶段化是编排层逐阶段 `solve`（T2），不走这里；其它类型没有阶段语义。
    const analysisType: AnalysisType = fullModel.analysisType ?? 'linear'
    if (analysisType !== 'nonlinear-static') {
      throw new Error(
        `solveStaged 只处理「施工阶段 + nonlinear-static」，本次模型的分析类型是 ${analysisType}。` +
          '线性阶段化由编排层逐阶段调用 solve 再累加（T2），不需要本入口；' +
          'p-Δ / 弧长 / 模态 / 屈曲 / 时程 / 反应谱 没有阶段语义，不该走到这里。',
      );
    }
    if (input.stages.length === 0) {
      throw new Error(
        'solveStaged 需要至少一个施工阶段：空阶段序列没有"阶段化分析"可言' +
          '（把"没有阶段"当成"0 个阶段"会让结果归属不可判定）。',
      );
    }

    // ── 1. 输入哈希：绑定**有序阶段序列**（早失败，复用给 provenance） ──
    const inputHash = hashStagedAnalysis(input.stages)
    const module = await this.#load()
    this.#version = module.version()
    const StagedModel = module.StagedFemModel
    if (StagedModel === undefined) {
      throw new Error(
        '当前 femrs 产物没有 `StagedFemModel`：这个内核版本不支持非线性阶段化。' +
          '请升级并重建 femrs 的 WASM 产物（本适配层需要 `StagedFemModel`，' +
          '对应内核 `solve_staged_nonlinear`）。不会退回"逐阶段 solve"——' +
          '那会丢掉安装构形 u_act 与塑性铰状态，结果看起来完整却物理错误。',
      )
    }

    // ── 2. 单元类型能力：逐阶段检查（阶段子模型的单元集是累计的，检查全序列） ──
    const elementTypes = new Set<string>()
    const everActive = new Set<number>()
    for (const stage of input.stages) {
      assertStagedElementTypes(stage.model)
      for (const element of stage.model.elements) {
        elementTypes.add(element.type)
        everActive.add(element.id)
      }
    }
    // 完整模型里"一次也没被任何阶段激活"的单元会静默地不进刚度矩阵：结果里没有它的
    // 内力，却也没有任何提示。派生层的 `stage-member-unassigned` 本该拦下；这里再兜一层，
    // 因为 `solveStaged` 允许绕过派生直接调用（IR 是求解器的权威输入）。
    for (const element of fullModel.elements) {
      if (everActive.has(element.id)) continue
      throw new Error(
        `完整模型里的单元 ${element.id}（${element.type}）没有被任何施工阶段激活：` +
          '它一次也不会进入阶段刚度矩阵，结果里也不会有它的内力。' +
          '请把它加进某个阶段的激活集合（派生层 stage-member-unassigned 也会报这一点）。',
      )
    }

    // ── 3. 逐阶段 IR 自洽性（与一次性同口径，但允许阶段工况带 gravity） ──
    for (const stage of input.stages) {
      const report = validateAnalysisModel(stage.model, this.#types, { staged: true })
      const errors = report.issues.filter((issue) => issue.severity !== 'warning')
      if (errors.length > 0) {
        const detail = errors.map((issue) => `${issue.code}: ${issue.message}`).join('; ')
        throw new Error(`施工阶段「${stage.name}」的分析模型不自洽，拒绝阶段化求解：${detail}`)
      }
    }

    // ── 4. 建模：全部结点 + 全局约束（一次建好，所有阶段共用） ──────
    const dofs = fullModel.dofs
    const nodeById = new Map<number, AnalysisModel['nodes'][number]>()
    for (const node of fullModel.nodes) nodeById.set(node.id, node)
    const stagedModel = new StagedModel(dofs)
    for (const node of fullModel.nodes) {
      stagedModel.addNode(node.id, node.coords[0], node.coords[1], node.coords[2])
    }
    // 阶段子模型的结点必须是完整模型的子集：内核按**结点位置**算自由度，
    // 子模型里冒出一个完整模型没有的结点，位移就无法按 id 归位。
    for (const stage of input.stages) {
      for (const node of stage.model.nodes) {
        if (!nodeById.has(node.id)) {
          throw new Error(
            `施工阶段「${stage.name}」的结点 ${node.id} 不在完整模型里：` +
              '阶段子模型必须用完整模型的那套结点 id，否则求解结果无法按 id 归位。',
          )
        }
      }
    }
    this.#applyStagedRestraints(stagedModel, fullModel, dofs, input.stages)

    // ── 5. 逐阶段：beginStage + 只加新增单元 / 新增荷载 ────────────
    const gravityAcceleration =
      this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION
    const previousElementIds = new Set<number>()
    const previousNodeIds = new Set<number>()

    for (const [index, stage] of input.stages.entries()) {
      const stageModel = stage.model
      const loadCases = stageModel.loadCases ?? []
      if (loadCases.length > 1) {
        throw new Error(
          `施工阶段「${stage.name}」有 ${loadCases.length} 个荷载工况：阶段化一次只解**一条**增量工况` +
            '（阶段内多条荷载工况应当先合并成一条——同一活动集、同一刚度，线性可叠加；' +
            '非线性下多条工况没有"先后顺序"的定义）。',
        )
      }
      const incrementalCase = loadCases[0]

      // 活动集单调增长（内核也会查，这里给出更有上下文的说明）。
      for (const elementId of previousElementIds) {
        if (!stageModel.elements.some((element) => element.id === elementId)) {
          throw new Error(
            `施工阶段「${stage.name}」少了前序阶段的单元 ${elementId}：` +
              '阶段化 v1 只支持"新增单元"，不支持拆除 / 钝化（内核 check_monotone_growth 会报 INVALID_MODEL）。',
          )
        }
      }
      const nodeIds = new Set(stageModel.nodes.map((node) => node.id))
      for (const nodeId of previousNodeIds) {
        if (!nodeIds.has(nodeId)) {
          throw new Error(
            `施工阶段「${stage.name}」少了前序阶段的结点 ${nodeId}：` +
              '活动集只能"只增不减"（v1 不支持拆除 / 钝化）。',
          )
        }
      }

      // 阶段自重：内核语义 = 本阶段**新激活单元**的自重加速度（增量，不是整模型）。
      const gravityFactor = incrementalCase?.gravity ?? 0
      // 语义：本阶段**新激活单元**的自重加速度（增量）。当前产物的 density 缺口见方法 JSDoc。
      stagedModel.beginStage(gravityFactor * gravityAcceleration)

      const distributedLoads = elementDistributedLoadByElement(incrementalCase)
      const newElements = stageModel.elements.filter(
        (element) => !previousElementIds.has(element.id),
      )
      const newElementIds = new Set(newElements.map((element) => element.id))
      // 旧单元在本阶段**不能**再被施加分布荷载：内核的 udl 是单元属性、只在出生阶段
      // 计入增量（后来加 / 改会出现在 f_int 里却不在 F_prev 里，等于凭空多一份内力）。
      for (const elementId of distributedLoads.keys()) {
        if (!newElementIds.has(elementId)) {
          throw new Error(
            `施工阶段「${stage.name}」给前序阶段已建成的单元 ${elementId} 施加了分布荷载：` +
              '内核的阶段求解把单元分布荷载当作**出生阶段**的属性（`setFrameLoad` 在每个阶段模型里' +
              '重放，但增量荷载只取新增单元的 `f_equiv`），后期再加会只进内力、不进外荷载，' +
              '等于凭空多一份约束力。请把该荷载移到单元出生的阶段。',
          )
        }
      }
      if ((incrementalCase?.temperatureLoads ?? []).length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」带温度荷载：内核的阶段建模器没有温度入口` +
            '（`StagedFemModel` 没有 `setTemperature`），阶段化温度无法表达。' +
            '请把温度荷载放到一次性分析，或从阶段工况里去掉。',
        )
      }

      // 坐标表（单元构造与死荷载折算都要）。
      const coords = new Map<number, Vector3>()
      for (const node of stageModel.nodes) {
        coords.set(node.id, [node.coords[0], node.coords[1], node.coords[2]])
      }
      const dense = new Map<number, FrameDeadLoad>()
      for (const element of newElements) {
        this.#addStagedElement(stagedModel, element, coords, distributedLoads, dense)
      }

      // ── 结点荷载 = 本阶段工况的 forces + （新单元分布荷载折算出的）死荷载 ──
      // `addLoad` 在 FemModel 上是覆盖语义，在 `StagedFemModel` 上是按
      // (stage, node, comp) 累加的；两者都要求**先合并再施加**，否则相邻单元在
      // 共享结点上的贡献会互相顶掉（内核实测：4 单元悬臂反力 400 → 250，不报错）。
      const merged = new Map<string, NodalLoadContribution>()
      const pushLoad = (contribution: NodalLoadContribution): void => {
        const key = `${contribution.node}:${contribution.dof}`
        const existing = merged.get(key)
        if (existing === undefined) merged.set(key, contribution)
        else merged.set(key, { node: contribution.node, dof: contribution.dof, value: existing.value + contribution.value })
      }
      for (const force of incrementalCase?.forces ?? []) {
        pushLoad({ node: force.node, dof: force.dof, value: force.value })
      }
      if (dense.size > 0) {
        for (const contribution of nodalLoadsOfFrameDeadLoads(stageModel, dense)) pushLoad(contribution)
      }
      for (const contribution of merged.values()) {
        stagedModel.addLoad(contribution.node, contribution.dof, contribution.value)
      }

      for (const elementId of newElementIds) previousElementIds.add(elementId)
      for (const nodeId of nodeIds) previousNodeIds.add(nodeId)
    }

    // ── 6. 求解 ────────────────────────────────────────────────────
    const parameters = this.#nonlinearParameters(fullModel)
    let result
    try {
      result = stagedModel.solve(parameters.maxIter, parameters.tolerance, parameters.loadSteps)
    } catch (error) {
      // 内核的错误码（INVALID_MODEL / NOT_IMPLEMENTED / MATRIX_SINGULAR …）原样带出，
      // 前面补上"阶段化"上下文，否则用户只看到一句没有上下文的 Rust 错误。
      throw new Error(
        `施工阶段非线性求解失败（内核 solve_staged_nonlinear）：${describeError(error)}`,
        { cause: error },
      )
    }

    // ── 7. 结果映射：逐阶段切片（内核给累计量） ────────────────────
    const expectedDofs = fullModel.nodes.length * dofs
    if (result.dofs !== expectedDofs) {
      throw new Error(
        `内核对阶段模型报告 ${result.dofs} 个自由度，但完整模型是 ` +
          `${fullModel.nodes.length} 个结点 × ${dofs} = ${expectedDofs}：` +
          '自由度布局对不上，位移无法按 id 归位（不会按错位的数据切片）。',
      )
    }
    if (result.stageCount !== input.stages.length) {
      throw new Error(
        `内核返回 ${result.stageCount} 个阶段，输入是 ${input.stages.length} 个：阶段结果无法按名字对应。`,
      )
    }
    const stageOutcomes: StagedSolveStageOutcome[] = []
    for (const [index, stage] of input.stages.entries()) {
      const start = index * expectedDofs
      const activatedStart = result.activatedOffsets[index] ?? 0
      const activatedEnd = result.activatedOffsets[index + 1] ?? activatedStart
      stageOutcomes.push({
        name: stage.name,
        displacements: result.displacements.slice(start, start + expectedDofs),
        reactions: result.reactions.slice(start, start + expectedDofs),
        activated: Array.from(result.activated.subarray(activatedStart, activatedEnd)),
        iterations: result.iterations[index] ?? 0,
        // ⚠️ 端力：内核 Rust 有 element_forces，wasm 绑定还没导出。
        // 产物补齐后在这里按 `result.elementForces / Offsets / Ids / Bases / Types`
        // 拼 ElementLocalEndForces（与 elementEndForcesOf 同构）；现在**不补 0**。
      })
    }
    return {
      stages: stageOutcomes,
      converged: result.converged,
      provenance: this.#provenance(inputHash, [...elementTypes].sort()),
    }
  }

  /**
   * 阶段化建模：把**一个**单元加进 `StagedFemModel`（只加新单元）。
   *
   * 能力边界与一次性非线性路径**同一份**实现口径（`#buildGeometry('nonlinear')`）：
   * 共旋 / 塑性铰单元没有 udl 入口 → 分布荷载折算成一致节点力（返回 `dense`）；
   * 端部释放 / 刚臂 / 剪切面积 / Iyz 没有参数 → 显式失败。这里不重复写一遍
   * 数学，只复用 {@link frameDeadLoadOf} 与已有的属性解析。
   */
  #addStagedElement(
    stagedModel: FemrsStagedModel,
    element: AnalysisElement,
    coords: ReadonlyMap<number, Vector3>,
    distributedLoads: ReadonlyMap<number, ElementDistributedLoad>,
    dense: Map<number, FrameDeadLoad>,
  ): void {
    const distributed = distributedLoads.get(element.id)
    if (element.type === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) {
      const endpoints = frameEndpoints(element, coords)
      const properties = this.#sectionProperties(element, endpoints.p1, endpoints.p2)
      if (properties.iyz !== undefined) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是共旋单元，但 props 给出非零惯性积 ` +
            `Iyz=${describeValue(properties.iyz)}：共旋刚度是对角的 EIy/EIz，` +
            '内核报 NOT_IMPLEMENTED。请把构件 beta 取 0，或改用 linear 分析。',
        )
      }
      const offsets = frameOffsets(element)
      if (offsets.i !== undefined || offsets.j !== undefined) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是共旋单元，但 props 给出端部刚臂偏移 ` +
            'offI/offJ：共旋构形下刚臂运动学没有定义（内核 NOT_IMPLEMENTED）。' +
            '请在偏移点建结点（此时偏移为 0，模型完全精确）。',
        )
      }
      assertNoStagedReleases(element)
      stagedModel.addFrame3DCorotational(
        element.id,
        endpoints.n1,
        endpoints.n2,
        properties.E,
        properties.A,
        properties.Iy,
        properties.Iz,
        properties.J,
        // wasm 的阶段建模器把 nu 声明为必传 f64（不像 FemModel 的 `nu?`）：
        // 缺省取 0.3，与 `addFrame3D` 的 wasm 缺省一致，保证两种单元同一个 G。
        properties.nu ?? 0.3,
      )
      if (distributed !== undefined) {
        dense.set(
          element.id,
          frameDeadLoadOf(element, endpoints.p1, endpoints.p2, distributed),
        )
      }
      return
    }
    if (element.type === FRAME3D_PLASTIC_ELEMENT_TYPE.id) {
      const endpoints = frameEndpoints(element, coords)
      const properties = this.#sectionProperties(element, endpoints.p1, endpoints.p2)
      if (properties.iyz !== undefined) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是集中塑性铰单元，但 props 给出非零惯性积 ` +
            `Iyz=${describeValue(properties.iyz)}：内核 frame3d_plastic 只做主轴弯曲（NOT_IMPLEMENTED）。`,
        )
      }
      const offsets = frameOffsets(element)
      if (offsets.i !== undefined || offsets.j !== undefined) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是集中塑性铰单元，但 props 给出端部刚臂偏移：` +
            'wasm `addFrame3DPlastic` 不暴露偏移参数（内核 NOT_IMPLEMENTED）。请在偏移点建结点。',
        )
      }
      assertNoStagedReleases(element)
      this.#assertPlasticHingeShearAreas(element, properties)
      const plastic = this.#plasticHingeParameters(element)
      stagedModel.addFrame3DPlastic(
        element.id,
        endpoints.n1,
        endpoints.n2,
        properties.E,
        properties.A,
        properties.Iy,
        properties.Iz,
        properties.J,
        // 与 `#buildGeometry` 同一口径：wasm 把 nu 声明为必传 f64，
        // 缺省取 0.3，保证与线性单元的 G 一致。
        properties.nu ?? 0.3,
        plastic.myI,
        plastic.mzI,
        plastic.myJ,
        plastic.mzJ,
        plastic.alpha,
      )
      if (distributed !== undefined) {
        dense.set(
          element.id,
          frameDeadLoadOf(element, endpoints.p1, endpoints.p2, distributed),
        )
      }
      return
    }
    if (element.type === TRUSS_COROTATIONAL_ELEMENT_TYPE.id) {
      const endpoints = frameEndpoints(element, coords)
      const truss = this.#trussProperties(element)
      assertNoStagedReleases(element)
      if (distributed !== undefined) {
        throw new Error(
          `施工阶段里的共旋桁架单元 ${element.id} 有分布荷载：桁架只承轴力，内核没有 udl 入口。`,
        )
      }
      stagedModel.addTrussCorotational(element.id, endpoints.n1, endpoints.n2, truss.E, truss.A)
      return
    }
    // 其余类型在校验阶段已经拒绝（见 assertStagedElementTypes），走到这里是缺陷。
    throw new Error(`阶段化建模不支持单元类型 ${element.type}（单元 ${element.id}），本应被前置校验拦下。`)
  }

  /**
   * 阶段建模的约束：**只接受零位移约束**。
   *
   * 内核 `StagedFemModel.fixNode` 只有"约束到 0"，没有 `setConstraint` / `addSpring`：
   *  - 节点弹簧 → `solve_staged_nonlinear` 的装配直接 NOT_IMPLEMENTED；
   *  - 非零沉降 / 支座移动 → 内核明确要求"对每个阶段单独调用
   *    `solve_static_nonlinear_from`"，阶段化 v1 不支持。
   *
   * 两处都在这里**显式失败**并给出改法，而不是让内核抛一条没有上下文的错误。
   */
  #applyStagedRestraints(
    stagedModel: FemrsStagedModel,
    model: AnalysisModel,
    dofs: number,
    stages: readonly { readonly name: string; readonly model: AnalysisModel }[],
  ): void {
    // 约束是**全局**的：只按完整模型施加（阶段子模型的 restraints 是它的子集）。
    // 但弹簧 / 沉降要在**所有**阶段子模型里查一遍——手写 IR 可能只在某个阶段子模型里
    // 写了弹簧，静默忽略它等于换了一个结构。
    for (const stage of stages) {
      for (const restraint of stage.model.restraints ?? []) {
        assertStagedRestraintSupported(restraint, `施工阶段「${stage.name}」`)
      }
    }
    for (const restraint of model.restraints ?? []) {
      assertStagedRestraintSupported(restraint, '完整模型')
      const comps: number[] = []
      const fixed = restraint.fixed ?? 0
      for (let component = 0; component < dofs; component++) {
        if (((fixed >> component) & 1) === 1) comps.push(component)
      }
      if (comps.length > 0) stagedModel.fixNode(restraint.node, comps)
    }
  }

  /** 拼溯源信息。 */
  #provenance(inputHash: string, elementTypes: readonly string[]): Provenance {
    return {
      solverId: this.solverId,
      solverVersion: this.solverVersion,
      kernelVersion: this.solverVersion,
      inputHash,
      elementTypes,
      timestamp: new Date().toISOString(),
      ...(this.#options.derivationFingerprint !== undefined
        ? { derivationFingerprint: this.#options.derivationFingerprint }
        : {}),
      ...(this.#options.standards !== undefined ? { standards: this.#options.standards } : {}),
      ...(this.#options.codeHash !== undefined ? { codeHash: this.#options.codeHash } : {}),
    }
  }

  /** 线性静力：逐工况求解 + 按叠加原理得到组合结果（行为与分派之前逐位一致）。 */
  #solveLinear(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): Record<string, CaseResult> {
    const caseNames = this.#caseNames(model, options)
    // null 原型：工况名来自文档字符串，`__proto__` 这类键用普通对象赋值会改原型，
    // 让工况从 `Object.keys` / 组合查找里静默消失。结果对象只当字典用，不需要原型。
    const cases = emptyCases()

    // ── 逐工况求解 ────────────────────────────────────────────
    for (const name of caseNames) {
      const loadCase = model.loadCases?.find((c) => c.name === name)
      if (!loadCase) continue
      cases[name] = this.#solveCase(module, model, loadCase)
    }

    // ── 组合：线性叠加 ────────────────────────────────────────
    for (const combination of model.combinations ?? []) {
      const combined = this.#superpose(cases, combination.factors, combination.name)
      if (combined) cases[combination.name] = combined
    }

    return cases
  }

  /**
   * 模态分析：整体特征值问题，**不按工况叠加**。
   *
   * - 荷载不参与特征值问题，`options.caseName` 没有意义 → 显式拒绝，不静默忽略；
   * - 质量来自材料密度（内核用 lumped mass），缺密度 → 显式失败（见 `#assertMass`）；
   * - 频率 / 特征值 / 振型三者同源同序，直接取自内核。
   */
  #solveModal(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): ModalOutcome {
    if (options.caseName !== undefined) {
      throw new Error(
        `模态分析不使用荷载工况，不能传 caseName=${JSON.stringify(options.caseName)}：` +
          '质量来自材料密度，模态与施加了哪些荷载无关。请去掉 caseName 后重试。',
      )
    }
    this.#assertMass(model, '模态分析')
    const numModes = this.#numModes(model)

    const femrsModel = new module.FemModel(model.dofs)
    // 模态不需要荷载（传 undefined 表示不施加任何单元荷载）。
    this.#buildGeometry(femrsModel, model, undefined)
    this.#applyRestraints(femrsModel, model, 'linear')

    const result = femrsModel.solveModal(numModes)
    return modalOutcomeOf(result)
  }

  /**
   * 反应谱分析：**同一次求解两步**——先解特征值，再按谱组合。
   *
   * ## 为什么请求阶数不是 `numModes` 而可能更大
   *
   * `responseSpectrum.maxModes` 是"最多用多少阶"，显式给出时它就是请求阶数
   * （否则它永远不可能超过 `numModes`，那条"超过 rank(M) 用 rank 并 warning"
   * 就无从发生）。缺省时用 `analysisOptions.numModes`（派生写 10）。
   *
   * ## 为什么必须有参与系数
   *
   * `q_j = Γ_j S_a(T_j)/ω_j²`：没有 `Γ` 就没有模态响应。旧内核没有
   * `participation` 时本方法**显式失败**，不会用 `Γ=1` 近似——那会把
   * 质量参与与模态截断判断整体做错，而结果看起来完全正常。
   *
   * ## 与 modal 的相同与不同
   *
   * 相同：质量来自材料密度（`#assertMass`）、荷载不参与、`caseName` 无意义
   * （显式拒绝）、不按组合叠加。不同：结果不是"频率表"，而是按用户给的谱与
   * 组合方法算出的峰值位移响应（见 {@link SpectrumOutcome}）。
   */
  #solveResponseSpectrum(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): SpectrumOutcome {
    if (options.caseName !== undefined) {
      throw new Error(
        `反应谱分析不使用荷载工况，不能传 caseName=${JSON.stringify(options.caseName)}：` +
          '谱代表地面运动，与施加了哪些荷载无关。请去掉 caseName 后重试。',
      )
    }
    const spectrumOptions = model.analysisOptions?.responseSpectrum
    if (spectrumOptions === undefined) {
      // IR 校验已拦；这里兜一层，防止调用方绕过校验直接解 IR。
      throw new Error(
        '反应谱分析缺少 analysisOptions.responseSpectrum：需要组合方法（SRSS/CQC/ABS）' +
          '与至少一个方向的谱数据。平台不内置任何规范谱。',
      )
    }
    this.#assertMass(model, '反应谱分析')

    // maxModes 显式给出时才是请求阶数；否则按 numModes（派生写缺省模态数）。
    const requestedModes = spectrumOptions.maxModes ?? this.#numModes(model)

    const femrsModel = new module.FemModel(model.dofs)
    // 谱组合不需要荷载（传 undefined 表示不施加任何荷载）。
    this.#buildGeometry(femrsModel, model, undefined)
    this.#applyRestraints(femrsModel, model, 'linear')

    const modalResult = femrsModel.solveModal(requestedModes)
    const modal = modalOutcomeOf(modalResult)
    if (modal.participation === undefined) {
      throw new Error(
        '内核没有返回模态参与系数（solveModal().participation）：' +
          '反应谱需要 Γ 才能把谱值换成模态响应。不会用 Γ=1 之类的近似顶替——' +
          '那会让模态截断与组合结果整体失真。请升级 femrs 内核（需含参与系数导出），' +
          '或改用 modal 分析。',
      )
    }
    const outcome = computeSpectrumResponse(modal, spectrumOptions)
    // 特征值迭代未收敛时，频率/振型精度不足，但结果仍有参考价值：
    // 不隐藏，也不静默当成已收敛（与 modal 摘要的口径一致）。
    return modal.converged
      ? outcome
      : {
          ...outcome,
          warnings: [
            ...outcome.warnings,
            '模态特征值迭代未收敛（converged=false）：频率与振型可能未达到求解精度，' +
              '响应谱结果只能作为参考，不能直接用于设计。',
          ],
        }
  }

  /**
   * 线性特征值屈曲：在**参考工况**的应力状态上解 `(K + λK_g)φ = 0`。
   *
   * 参考工况的确定规则（全部显式，绝不挑一个算）：
   *  - 给了 `options.caseName` → 用它（名字不存在则失败）；
   *  - 否则模型必须**恰好有一个**荷载工况；0 个或多个都显式失败并说明怎么改。
   *
   * ⚠️ 内核 `solveBuckling` 只用 `solve_linear` 的内力，不施加重力：
   * 参考工况带 `gravity ≠ 0` 时自重轴力会缺失，因此显式拒绝而不是悄悄少算。
   */
  #solveBuckling(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): BucklingOutcome {
    const reference = this.#referenceCase(model, options)
    this.#assertNoGravityForBuckling(reference)
    const numModes = this.#numModes(model)

    const femrsModel = new module.FemModel(model.dofs)
    this.#buildGeometry(femrsModel, model, reference)
    this.#applyRestraints(femrsModel, model, 'linear')
    this.#applyLoads(femrsModel, model, reference)

    const result = femrsModel.solveBuckling(numModes)
    return bucklingOutcomeOf(result)
  }

  /**
   * 时程分析：内核 `solveTransient`（Newmark-β 平均加速度法 + Rayleigh 阻尼）。
   *
   * ## 为什么"一次只跑一条工况"
   *
   * 内核的时程荷载是**模型级**的（`addPattern` 不属于任何工况），一个模型上
   * 只能有一组时会程。因此本适配层只取**一个**带 `timeSeries` 的工况：
   *  - 一个都没有 → 显式失败（没有时间序列荷载就只是阻尼自由振动）；
   *  - 多于一个 → 显式失败并列出工况名，**绝不替调用方挑一条**
   *    （挑错工况的结果看起来完整却答非所问）；
   *  - 给了 `options.caseName` → 用它（编排层只解部分工况时会先过滤模型）。
   *
   * 时间序列荷载转成 `addPattern` 调用，`b`/`c` 按语义补缺省（linear 斜率 0、
   * trig 相位 0）；`trig` 的周期必须 > 0，否则时程没有定义（校验器已拦，
   * 这里再兜一层，因为 `solve` 可能被绕过校验直接调用）。
   *
   * ## 被忽略的荷载：不静默
   *
   * 内核瞬态分析只有时间序列荷载入口：
   *  - 同一工况的静态 `forces` / `elementLoads` 不施加（IR 校验报 warning 说明）；
   *  - 带 `gravity ≠ 0` 时自重视同缺失，适配层**显式失败**——自重在时程里往往是
   *    主要荷载，静默少算比报错危险得多。
   */
  #solveTimeHistory(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): TimeHistoryOutcome {
    const loadCase = this.#timeHistoryCase(model, options)
    if ((loadCase.gravity ?? 0) !== 0) {
      throw new Error(
        `时程分析工况「${loadCase.name}」带 gravity=${String(loadCase.gravity)}：` +
          'femrs 的 solveTransient 没有重力入口（只接受 addPattern 的时间序列荷载），' +
          '自重会被静默丢失。请把自重折算成 const 类型的时间序列荷载，' +
          '或把该工况的 gravity 置 0 后重算。',
      )
    }
    const timeSeries = loadCase.timeSeries
    if (timeSeries === undefined || timeSeries.length === 0) {
      throw new Error(
        `时程分析工况「${loadCase.name}」没有时间序列荷载（timeSeries 为空）：` +
          '没有外载就只是自由振动；请给出至少一条 { node, dof, kind, a } 时程荷载。',
      )
    }

    const parameters = this.#timeHistoryParameters(model)
    // 时程需要质量；缺密度时内核按 0 质量算，位移历史会是无意义的 NaN/Inf。
    this.#assertMass(model, '时程分析')

    const femrsModel = new module.FemModel(model.dofs)
    // 不施加静力荷载（单元 udl / 静力结点力都不进入瞬态分析）。
    this.#buildGeometry(femrsModel, model, undefined)
    this.#applyRestraints(femrsModel, model, 'transient')
    for (const load of timeSeries) {
      // trig 的周期是除数量：0 / 负数会让内核算出 NaN 时程且不报错。
      // IR 校验已拦，这里再兜一层（`solve` 可能被绕过校验直接调用）。
      if (load.kind === 'trig' && (load.b === undefined || !Number.isFinite(load.b) || load.b <= 0)) {
        throw new Error(
          `时程工况「${loadCase.name}」的 trig 荷载周期 b=${String(load.b)} 非法：` +
            '必须是正的有限数（单位 s），否则 a·sin(2πt/b + c) 没有定义。',
        )
      }
      // `addPattern` 是内核 `add_pattern` 的 JS 名；b / c 在内核里是必传 f64。
      femrsModel.addPattern(
        load.node,
        load.dof,
        load.kind,
        load.a,
        load.b ?? 0,
        load.c ?? 0,
      )
    }

    const result = femrsModel.solveTransient(
      parameters.dt,
      parameters.steps,
      parameters.rayleighMass,
      parameters.rayleighStiffness,
    )
    return timeHistoryOutcomeOf(result, parameters, model.dofs, model.nodes.length)
  }

  /**
   * 几何非线性静力：共旋单元 + Newton–Raphson 增量加载（内核 `solveNonlinear`）。
   *
   * ## 载荷路径
   *
   * 参考荷载来自**一条**工况，按 `λ = 1/loadSteps … 1` 线性加载，包括：
   *  - 结点集中力（`addLoad`）；
   *  - **壳的面荷载**（`shell4` / `shell4-corotational`）：随单元构造一次传入
   *    （`pressure` + `setShellMembraneLoad`）。内核非线性装配把单元的等效荷载
   *    `f_equiv` 加回外部荷载向量，净系数正是 λ（见 fem-core `nonlinear.rs` 的
   *    "等效节点荷载只在 RHS"一节），所以板墙上的压力/膜荷载与结点力走**同一条**
   *    载荷路径，不是"只施一次的死荷载"；
   *  - **共旋梁柱 / 集中塑性铰的 udl / ramp**：内核这两个单元没有 udl 入口
   *    （`NOT_IMPLEMENTED`，也没有 `equivalent_nodal_loads`），由适配层按**参考
   *    构形**折算成 Hermite 一致节点力（死荷载，`addLoad`），并在端力恢复时扣掉
   *    同一份固端力（弧长按末态 λ 缩放）——否则自由端会残留 `(1−λ)` 假弯矩。
   *
   * 自重仍不施加：内核非线性路径没有重力项，`gravity ≠ 0` 由 IR 校验显式拒绝，
   * 也**不会**"顺手"把 gravity 折算成结点力：那是由调用方显式完成的工程判断。
   *
   * ## 结果口径
   *
   *  - `cases` 里只放**一条**参考工况（非线性不按工况叠加），位移/反力与非线性结果同源；
   *  - 端力放进 `globalEndForces`，**不放** `localEndForces`：共旋单元给的是
   *    **全局节点分量**，混进"逐工况可叠加"的局部端力表会污染应力恢复与组合
   *    （见 `CaseResult.globalEndForces`）。该表的 `bases` 全部是 `'global'`，
   *    `types` 逐单元给出内核实际类型；长度一致性由 {@link elementEndForcesOf}
   *    在产出点保证；
   *  - 末态端力还要减去**按参考构形折算的固端力**（`λ = 1`）：共旋 / 塑性铰单元
   *    内部没有 `f_equiv`，不扣的话自由端会残留假端弯矩（见
   *    {@link elementEndForcesOf} 的 `deadLoadCorrections`）；
   *  - `converged === false` 时**照常返回**结果（残差/迭代数有诊断价值），
   *    由编排层决定是否当作失败——求解器不替调用方吞掉"没收敛"这个事实。
   */
  #solveNonlinearStatic(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): { cases: Record<string, CaseResult>; nonlinear: NonlinearOutcome } {
    const loadCase = this.#nonlinearCase(model, options)
    const parameters = this.#nonlinearParameters(model)

    const femrsModel = new module.FemModel(model.dofs)
    // 单元荷载随几何一次传入：壳走内核原生 pressure / 膜入口，
    // 共旋梁柱与塑性铰的 udl 折算成死荷载节点力（返回给 #applyLoads 合并施加）。
    const deadLoads = this.#buildGeometry(femrsModel, model, loadCase, 'nonlinear')
    this.#applyRestraints(femrsModel, model, 'nonlinear')
    // 折算出的一致节点力必须与工况的 forces **先合并再 addLoad**（内核 addLoad 是
    // 覆盖语义，逐条施加会静默丢力），见 #applyLoads。
    this.#applyLoads(femrsModel, model, loadCase, nodalLoadsOfFrameDeadLoads(model, deadLoads))

    const result = femrsModel.solveNonlinear(
      parameters.loadSteps,
      parameters.maxIter,
      parameters.tolerance,
    )
    const nonlinear = nonlinearOutcomeOf(result)
    // 末态端力要扣掉**与最终载荷因子同比例**的固端力：折算过的单元荷载已作为
    // 结点力参与求解，内核端力（K·u）里没有它；不扣会在自由端留下假端弯矩。
    const globalEndForces = elementEndForcesOf(
      result,
      model,
      'nonlinear',
      scaleFrameDeadLoads(deadLoads, nonlinear.loadFactor),
    )

    const cases = emptyCases()
    cases[loadCase.name] = {
      displacements: nonlinear.displacements,
      reactions: result.reactions,
      ...(globalEndForces === undefined ? {} : { globalEndForces }),
      // 弹簧反力：内核 Newton 装配包含节点弹簧（`ffa6890`），与线性同口径。
      // 旧产物没导出该字段时缺省，而不是补 0。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
    }
    return { cases, nonlinear }
  }

  /**
   * 弧长法：共旋单元 + Crisfield 球面弧长约束（内核 `solveArcLength`）。
   *
   * ## 与 `#solveNonlinearStatic` 的关系
   *
   * 单元、几何、约束与载荷路径的**输入**完全相同（共旋单元 + 结点集中力 +
   * 单元荷载），区别只在"载荷因子是不是未知量"：
   *  - 非线性静力：力控制，必须把 λ 加到 1，结果是一个终态；
   *  - 弧长法：λ 与 u 一起解，结果是一条路径，末态不一定对应任何设计荷载。
   * 因此**不能**在同一个方法里换参数，也不能互相回退（见 `ArcLengthOutcome`）。
   *
   * ## 参考工况
   *
   * `addLoad` 与单元荷载给的是**参考荷载** `F_ref`：路径点上的实际荷载 = `λ·F_ref`。
   * 单元荷载的施加方式与非线性静力完全相同（见 `#buildGeometry`）：壳走内核原生
   * pressure / 膜入口，杆件按参考构形折算成死荷载节点力——折算出的节点力同样是
   * `F_ref` 的一部分，随 λ 一起缩放（这正是"比例加载"的含义）。
   * 工况选择规则与非线性静力一致（`#nonlinearCase`，一次只跑一条、绝不替调用方挑）。
   * 自重仍不施加（内核弧长入口没有重力项，IR 校验拒绝）；非零指定位移也由
   * `#applyRestraints('arc-length')` 显式拒绝。
   *
   * ## 结果口径
   *
   *  - `cases` 里只放**一条**参考工况的**末态**（位移 / 反力），便于应力与验算
   *    复用现有链路；整条路径只在 `arcLength.path`（λ 与位移范数），
   *    完整位移路径**不跨层传输**（`(steps+1)×ndof` 个数只适合程序化后处理）；
   *  - 末态端力进 `globalEndForces`（共旋单元给的是**全局节点分量**），
   *    与 `nonlinear-static` 同口径；`bases` 由 {@link elementEndForcesOf} 逐单元标注；
   *  - 末态端力要减去**按末态 λ 缩放**的固端力：折算过的单元荷载只随 λ 进参考荷载，
   *    内核端力（K·u）里没有它（见 `elementEndForcesOf` 的 `deadLoadCorrections`）；
   *  - `converged === false` 时**照常返回**已走过的路径（有诊断价值），
   *    由编排层决定是否当作失败——求解器不替调用方吞掉"没走完"这个事实。
   *
   * ## 极限点
   *
   * 内核的 `limitPoints` 是路径里 λ **局部极大**的下标。适配层只取**首个**作为
   * `limitPoint`（载荷极限点），并置 `limitPointDetected`。注意：
   *  - `false` **不**证明结构没有极限点，可能只是 `maxSteps` 不够；
   *  - 极限点之后 λ 可以下降甚至反号，末态完全可能落在"荷载更低"的远分支上，
   *    此时末态位移/内力**不能**当设计荷载下的静力解。
   */
  #solveArcLength(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): { cases: Record<string, CaseResult>; arcLength: ArcLengthOutcome } {
    const loadCase = this.#nonlinearCase(model, options, '弧长法（arc-length）分析')
    const parameters = this.#arcLengthParameters(model)

    const femrsModel = new module.FemModel(model.dofs)
    // 与非线性静力同一条装配路径：壳走原生 pressure / 膜入口，
    // 共旋梁柱与塑性铰的 udl 折算成死荷载节点力。
    const deadLoads = this.#buildGeometry(femrsModel, model, loadCase, 'nonlinear')
    this.#applyRestraints(femrsModel, model, 'arc-length')
    this.#applyLoads(femrsModel, model, loadCase, nodalLoadsOfFrameDeadLoads(model, deadLoads))

    const result = femrsModel.solveArcLength(
      parameters.maxSteps,
      parameters.maxIter,
      parameters.tolerance,
      parameters.psi,
    )
    const arcLength = arcLengthOutcomeOf(result)
    // 末态端力与非线性同口径（共旋单元是全局节点分量），但要扣掉**末态 λ** 对应的
    // 固端力：折算过的单元荷载只随 λ 进参考荷载，K·u 里没有它。
    const finalLoadFactor = arcLength.path[arcLength.path.length - 1]?.loadFactor
    const globalEndForces = elementEndForcesOf(
      result,
      model,
      'nonlinear',
      scaleFrameDeadLoads(deadLoads, finalLoadFactor ?? 0),
    )

    const cases = emptyCases()
    cases[loadCase.name] = {
      displacements: arcLength.finalDisplacements,
      ...(arcLength.finalReactions === undefined ? {} : { reactions: arcLength.finalReactions }),
      ...(globalEndForces === undefined ? {} : { globalEndForces }),
      // 末态弹簧反力：弧长装配包含节点弹簧（`ffa6890`），与末态位移对应。
      // 旧产物缺该字段时缺省，而不是补 0。
      ...(result.finalSpringForces === undefined
        ? {}
        : { springForces: result.finalSpringForces }),
    }
    return { cases, arcLength }
  }

  /**
   * P-Δ（二阶）分析：线性单元 + 几何刚度 `K_g` 迭代（内核 `solvePDelta`）。
   *
   * ## 与非线性静力的分工
   *
   * 两条路径**不能互相替代**：
   *  - P-Δ：小转角假设下的二阶效应，`K_t = K_L + K_g(u)` 反复回代；梁柱用
   *    **线性 `frame3d`**，板/墙用线性 `shell4`，Link 也允许（`K_g = 0`）；
   *  - nonlinear-static：共旋单元 + Newton，平衡在变形后构形上。
   * 派生层按分析类型选单元，所以 p-delta 文档派生出来的一定是线性单元；
   * 本方法仍显式拒绝共旋单元——手写/外部拼装的 IR 可能绕过派生。
   *
   * ## 结果口径
   *
   *  - `cases` 里只放**一条**参考工况（P-Δ 同样不按组合叠加）；
   *  - 端力进 `localEndForces`（**不是** `globalEndForces`）：内核 `finalize`
   *    用与线性路径相同的 `local_end_forces`，`frame3d` 段是局部 12 元组；
   *  - `converged === false` / `nearCritical === true` 时**照常返回**结果
   *    （迭代史与位移有诊断价值），由编排层决定是否当作失败。
   *
   * ## 自重
   *
   * 内核 `solve_p_delta(model, loads, opts)` **没有重力参数**，线性基准解也不含
   * 自重。`gravity ≠ 0` 时自重轴力会被静默丢掉，而 P-Δ 的几何刚度正由轴力驱动，
   * 会让二阶效应偏小。IR 校验已按同一口径拒绝；这里再兜一层，因为 `solve`
   * 可能被绕过校验直接调用。
   */
  #solvePDelta(
    module: FemrsModule,
    model: AnalysisModel,
    options: SolveOptions,
  ): { cases: Record<string, CaseResult>; pDelta: PDeltaOutcome } {
    const loadCase = this.#nonlinearCase(model, options, 'P-Δ（二阶）分析')
    const gravityFactor = loadCase.gravity ?? 0
    if (gravityFactor !== 0) {
      throw new Error(
        `P-Δ（二阶）分析工况「${loadCase.name}」带 gravity=${String(gravityFactor)}：` +
          'femrs 的 solvePDelta 没有重力入口（只按已施加的荷载做线性解 + 几何刚度迭代），' +
          '自重轴力会被静默丢掉；而 P-Δ 的几何刚度由轴力驱动，少掉自重会让二阶效应偏小。' +
          '请把自重折算成等效结点力写入该工况的 forces，或把 gravity 置 0 后重算。',
      )
    }
    this.#assertLinearUnitsForPDelta(model)
    const parameters = this.#pDeltaParameters(model)

    const femrsModel = new module.FemModel(model.dofs)
    // P-Δ 走**线性**装配路径（单元 udl 随 addFrame3D / addShell4 一次传入）；
    // 共旋单元已由 `#assertLinearUnitsForPDelta` 显式拒绝，不会走到这个模式的拒绝分支。
    this.#buildGeometry(femrsModel, model, loadCase, 'linear')
    this.#applyRestraints(femrsModel, model, 'linear')
    this.#applyLoads(femrsModel, model, loadCase)

    const result = femrsModel.solvePDelta(parameters.maxIter, parameters.tolerance)
    const pDelta = pDeltaOutcomeOf(result)
    // 端力口径与线性相同（frame3d 局部 12 元组、shell4/link 全局分量）。
    const localEndForces = elementEndForcesOf(result, model, 'linear')

    const cases = emptyCases()
    cases[loadCase.name] = {
      displacements: result.displacements,
      reactions: result.reactions,
      ...(localEndForces === undefined ? {} : { localEndForces }),
      // 弹簧反力是结果的一部分（P-Δ 的装配含节点弹簧）；旧产物没导出时缺省，
      // 而不是补一组 0（那会把"没算"写成"弹簧力为零"）。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
    }
    return { cases, pDelta }
  }

  /**
   * P-Δ 只能使用**线性**单元。
   *
   * 共旋单元（`frame3d-corotational` / `truss-corotational`）的切线是给 Newton
   * 大位移路径用的，内核 P-Δ 的 `geometric_stiffness` 对它们直接报
   * `NOT_IMPLEMENTED`；集中塑性铰（`frame3d-plastic`）的状态量只接在 Newton
   * 路径上，P-Δ 没有对应的塑性回代。派生层按分析类型选单元，所以正常文档不会
   * 走到这里；但 IR 是求解器的权威输入、可以由调用方手写，必须显式失败而不是
   * 让内核抛一条没有上下文的错误。
   */
  #assertLinearUnitsForPDelta(model: AnalysisModel): void {
    for (const element of model.elements) {
      if (element.type === FRAME3D_PLASTIC_ELEMENT_TYPE.id) {
        throw new Error(
          `单元 ${element.id} 是集中塑性铰单元（${element.type}），但本次分析是 P-Δ（二阶）：` +
            '塑性铰是**小位移材料非线性**，内核只把它接在 Newton 路径（solveNonlinear）上，' +
            'P-Δ 的几何刚度回代没有对应的塑性状态量；两者同时用还会把"二阶效应"与' +
            '"塑性重分配"混成一个无法解释的结果。' +
            '请改用 nonlinear-static（材料非线性）或 p-delta（二阶弹性）之一，' +
            '不要在同一模型里同时要求两者。',
        )
      }
      if (
        element.type !== FRAME3D_COROTATIONAL_ELEMENT_TYPE.id &&
        element.type !== TRUSS_COROTATIONAL_ELEMENT_TYPE.id
      ) {
        continue
      }
      throw new Error(
        `单元 ${element.id} 是共旋单元（${element.type}），但本次分析是 P-Δ（二阶）：` +
          'P-Δ 的假定是"线性单元 + 几何刚度 K_g 迭代"，共旋单元的切线只对 Newton ' +
          '大位移路径有意义，内核也没有为它提供几何刚度（会报 NOT_IMPLEMENTED）。' +
          '请重新派生（把文档分析类型设为 p-delta，梁柱会派生回 frame3d），' +
          '或改用 nonlinear-static 做真正的几何非线性分析。',
      )
    }
  }

  /**
   * P-Δ 迭代参数：`analysisOptions.pDelta`，缺省 {@link DEFAULT_PDELTA}。
   *
   * 缺省**合法**（IR 校验也是这么判的）；给出时再兜一层合法性——
   * `solve` 已先跑 IR 校验，但契约允许外部直接解 IR，且这些值直接决定
   * "在哪一轮停止 / 是否判成收敛"，错值会变成一次假的收敛结果。
   */
  #pDeltaParameters(model: AnalysisModel): { maxIter: number; tolerance: number } {
    const raw: unknown = model.analysisOptions?.pDelta
    // null 与 undefined 同义：JSON 存盘把"没有值"写成 null，按"未指定"处理。
    if (raw === undefined || raw === null) return { ...DEFAULT_PDELTA }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(
        `analysisOptions.pDelta=${describeValue(raw)} 非法：必须是对象 ` +
          '{ maxIter?, tolerance? }，或整个省略以使用缺省值（20 / 1e-6）。',
      )
    }
    const record = raw as Readonly<Record<string, unknown>>
    const maxIter = record['maxIter'] ?? DEFAULT_PDELTA.maxIter
    if (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1) {
      throw new Error(
        `analysisOptions.pDelta.maxIter=${describeValue(maxIter)} 非法：` +
          '必须是 ≥ 1 的整数（几何刚度回代的最大轮数）。',
      )
    }
    const tolerance = record['tolerance'] ?? DEFAULT_PDELTA.tolerance
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
      throw new Error(
        `analysisOptions.pDelta.tolerance=${describeValue(tolerance)} 非法：` +
          '必须是正的有限数（位移相对收敛容差）。',
      )
    }
    return { maxIter, tolerance }
  }

  /**
   * 一次只跑**一条参考荷载工况**的分析（nonlinear-static / p-delta）的工况选择。
   *
   * 规则与屈曲一致：给了 `options.caseName` 就用它；否则模型必须恰好一个工况。
   * 多个工况时**绝不替调用方挑一条**——这类结果对应的是"哪条工况加载到 1"，
   * 挑错一条的结论看起来完整却答非所问。
   *
   * @param label 分析名称，用于把错误写成"P-Δ（二阶）分析需要…"而不是误称非线性。
   */
  #nonlinearCase(
    model: AnalysisModel,
    options: SolveOptions,
    label = '几何非线性静力',
  ): NonNullable<AnalysisModel['loadCases']>[number] {
    const cases = model.loadCases ?? []
    if (options.caseName !== undefined) {
      const found = cases.find((candidate) => candidate.name === options.caseName)
      if (found === undefined) {
        const available = cases.map((candidate) => JSON.stringify(candidate.name))
        throw new Error(
          `模型中没有工况 ${JSON.stringify(options.caseName)}，无法作为${label}的参考工况。` +
            (available.length === 0
              ? `当前模型没有任何荷载工况；${label}至少需要一个参考荷载工况。`
              : `当前模型有：${available.join('、')}。请检查工况名是否拼错。`),
        )
      }
      return found
    }
    if (cases.length === 0) {
      throw new Error(
        `${label}需要一个参考荷载工况，但模型没有荷载工况：` +
          '求解的是"该工况的参考荷载从 0 加载到 1"的路径，没有参考荷载就无从定义。' +
          '请先添加一个工况，并把荷载写成结点集中力（forces）。',
      )
    }
    if (cases.length > 1) {
      const names = cases.map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `${label}一次只跑一条工况：模型有 ${cases.length} 个工况（${names.join('、')}）。` +
          '请用 options.caseName 指定要跑的那条工况，或只保留一个工况——' +
          '求解器不会替你挑一条："加载的是哪条工况"必须由调用方决定。',
      )
    }
    const only = cases[0]
    if (only === undefined) {
      throw new Error(`${label}需要参考荷载工况，但取不到第一个工况（模型数据异常）。`)
    }
    return only
  }

  /**
   * 非线性增量 / 收敛参数：`analysisOptions.nonlinear`，缺省 {@link DEFAULT_NONLINEAR}。
   *
   * 缺省**合法**（IR 校验也是这么判的）；给出时再兜一层合法性——
   * `solve` 已先跑 IR 校验，但契约允许外部直接解 IR，且这些值直接决定
   * "能不能收敛"，错值会变成长时间空转或一份假的收敛结果。
   */
  #nonlinearParameters(model: AnalysisModel): {
    loadSteps: number
    maxIter: number
    tolerance: number
  } {
    const raw: unknown = model.analysisOptions?.nonlinear
    // null 与 undefined 同义：JSON 存盘把"没有值"写成 null，按"未指定"处理。
    if (raw === undefined || raw === null) return { ...DEFAULT_NONLINEAR }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(
        `analysisOptions.nonlinear=${describeValue(raw)} 非法：必须是对象 ` +
          '{ loadSteps?, maxIter?, tolerance? }，或整个省略以使用缺省值。',
      )
    }
    const record = raw as Readonly<Record<string, unknown>>
    const loadSteps = record['loadSteps'] ?? DEFAULT_NONLINEAR.loadSteps
    if (typeof loadSteps !== 'number' || !Number.isInteger(loadSteps) || loadSteps < 1) {
      throw new Error(
        `analysisOptions.nonlinear.loadSteps=${describeValue(loadSteps)} 非法：` +
          '必须是 ≥ 1 的整数（载荷增量步数）。',
      )
    }
    const maxIter = record['maxIter'] ?? DEFAULT_NONLINEAR.maxIter
    if (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1) {
      throw new Error(
        `analysisOptions.nonlinear.maxIter=${describeValue(maxIter)} 非法：` +
          '必须是 ≥ 1 的整数（每个增量步的 Newton 迭代上限）。',
      )
    }
    const tolerance = record['tolerance'] ?? DEFAULT_NONLINEAR.tolerance
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
      throw new Error(
        `analysisOptions.nonlinear.tolerance=${describeValue(tolerance)} 非法：` +
          '必须是正的有限数（残差相对容差）。',
      )
    }
    return { loadSteps, maxIter, tolerance }
  }

  /**
   * 弧长法路径参数：`analysisOptions.arcLength`，缺省 {@link DEFAULT_ARCLENGTH}。
   *
   * 四项**全部可缺省**（IR 契约给了 100 / 50 / 1e-8 / 0.1）；给出时再兜一层合法性——
   * `solve` 已先跑 IR 校验，但契约允许外部直接解 IR，而且内核对这些值的处理是
   * **静默退回缺省**（`max_steps = 0 → 100`、`psi ≤ 0 → 0.1`）：
   * 用户以为改过的参数实际没生效，路径却看起来算完了。适配层不替内核做这件事。
   */
  #arcLengthParameters(model: AnalysisModel): {
    maxSteps: number
    maxIter: number
    tolerance: number
    psi: number
  } {
    const raw: unknown = model.analysisOptions?.arcLength
    // null 与 undefined 同义：JSON 存盘把"没有值"写成 null，按"未指定"处理。
    if (raw === undefined || raw === null) return { ...DEFAULT_ARCLENGTH }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(
        `analysisOptions.arcLength=${describeValue(raw)} 非法：必须是对象 ` +
          '{ maxSteps?, maxIter?, tolerance?, psi? }，或整个省略以使用缺省值' +
          '（100 / 50 / 1e-8 / 0.1）。',
      )
    }
    const record = raw as Readonly<Record<string, unknown>>
    const maxSteps = record['maxSteps'] ?? DEFAULT_ARCLENGTH.maxSteps
    if (typeof maxSteps !== 'number' || !Number.isInteger(maxSteps) || maxSteps < 1) {
      throw new Error(
        `analysisOptions.arcLength.maxSteps=${describeValue(maxSteps)} 非法：` +
          '必须是 ≥ 1 的整数（最多走多少个路径点）。',
      )
    }
    const maxIter = record['maxIter'] ?? DEFAULT_ARCLENGTH.maxIter
    if (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1) {
      throw new Error(
        `analysisOptions.arcLength.maxIter=${describeValue(maxIter)} 非法：` +
          '必须是 ≥ 1 的整数（每个路径点的 Newton 迭代上限）。',
      )
    }
    const tolerance = record['tolerance'] ?? DEFAULT_ARCLENGTH.tolerance
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
      throw new Error(
        `analysisOptions.arcLength.tolerance=${describeValue(tolerance)} 非法：` +
          '必须是正的有限数（每个路径点的残差相对容差）。',
      )
    }
    const psi = record['psi'] ?? DEFAULT_ARCLENGTH.psi
    if (typeof psi !== 'number' || !Number.isFinite(psi) || psi <= 0) {
      throw new Error(
        `analysisOptions.arcLength.psi=${describeValue(psi)} 非法：` +
          '必须是正的有限数（首个增量步的载荷因子，经验值 0.05–0.2）；' +
          '0 / 负数 / NaN 会被内核静默当作缺省 0.1。',
      )
    }
    return { maxSteps, maxIter, tolerance, psi }
  }

  /**
   * 时程分析的**唯一**荷载工况。
   *
   * 与屈曲的"参考工况"规则不同：这里的候选是"声明了 `timeSeries` 的工况"，
   * 不带时程荷载的工况（恒载、风载……）不参与时程分析，也不参与候选计数。
   * 这样一份"恒载 + 地震时程"的文档不会因为恒载工况的存在而无法做时程分析。
   */
  #timeHistoryCase(
    model: AnalysisModel,
    options: SolveOptions,
  ): NonNullable<AnalysisModel['loadCases']>[number] {
    const cases = model.loadCases ?? []
    if (options.caseName !== undefined) {
      const found = cases.find((candidate) => candidate.name === options.caseName)
      if (found === undefined) {
        const available = cases.map((candidate) => JSON.stringify(candidate.name))
        throw new Error(
          `模型中没有工况 ${JSON.stringify(options.caseName)}，无法作为时程分析工况。` +
            (available.length === 0
              ? '当前模型没有任何荷载工况；时程分析至少需要一个带 timeSeries 的工况。'
              : `当前模型有：${available.join('、')}。请检查工况名是否拼错。`),
        )
      }
      return found
    }
    const candidates = cases.filter((candidate) => candidate.timeSeries !== undefined)
    if (candidates.length === 0) {
      throw new Error(
        '时程分析需要一个带时间序列荷载（timeSeries）的荷载工况，但模型里一个都没有：' +
          '内核的时程荷载是模型级的 addPattern，没有 timeSeries 就没有外载。' +
          '请在荷载工况的 timeSeries 里给出 { node, dof, kind, a } 时程荷载。',
      )
    }
    if (candidates.length > 1) {
      const names = candidates.map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `时程分析一次只跑一条工况：模型有 ${candidates.length} 个工况带 timeSeries` +
          `（${names.join('、')}）。请用 options.caseName 指定一个，或只保留一个带 ` +
          'timeSeries 的工况——内核的时程荷载是模型级的，求解器不会替你挑一条。',
      )
    }
    const only = candidates[0]
    if (only === undefined) {
      throw new Error('时程分析需要时程荷载工况，但取不到第一个工况（模型数据异常）。')
    }
    return only
  }

  /**
   * 时程积分参数：`analysisOptions.timeHistory`。
   *
   * IR 校验已拦非法值；这里再兜一层（`solve` 可能被绕过校验直接调用）。
   * 缺参数时**不猜默认值**：dt / steps 直接决定结果，编一个默认值会让
   * "跑了 1 秒"与"跑了 10 秒"看起来一样。
   */
  #timeHistoryParameters(model: AnalysisModel): {
    dt: number
    steps: number
    rayleighMass: number
    rayleighStiffness: number
  } {
    const raw = model.analysisOptions?.timeHistory
    if (raw === undefined || raw === null || typeof raw !== 'object') {
      throw new Error(
        '时程分析缺 analysisOptions.timeHistory 积分参数：需要 { dt（s，> 0）, ' +
          'steps（≥ 1 的整数）, rayleighMass?, rayleighStiffness? }。' +
          '没有它们就没有可执行的积分，适配层不会编一组默认值继续算。',
      )
    }
    if (!Number.isFinite(raw.dt) || raw.dt <= 0) {
      throw new Error(
        `analysisOptions.timeHistory.dt=${String(raw.dt)} 非法：必须是正的有限数（单位 s）。`,
      )
    }
    if (!Number.isInteger(raw.steps) || raw.steps < 1) {
      throw new Error(
        `analysisOptions.timeHistory.steps=${String(raw.steps)} 非法：必须是 ≥ 1 的整数。`,
      )
    }
    const rayleighMass = raw.rayleighMass ?? 0
    if (!Number.isFinite(rayleighMass) || rayleighMass < 0) {
      throw new Error(
        `analysisOptions.timeHistory.rayleighMass=${String(rayleighMass)} 非法：` +
          '必须是有限且 ≥ 0 的数（C = αM + βK 中的 α；负值会给系统注入能量）。',
      )
    }
    const rayleighStiffness = raw.rayleighStiffness ?? 0
    if (!Number.isFinite(rayleighStiffness) || rayleighStiffness < 0) {
      throw new Error(
        `analysisOptions.timeHistory.rayleighStiffness=${String(rayleighStiffness)} 非法：` +
          '必须是有限且 ≥ 0 的数（C = αM + βK 中的 β；负值会给系统注入能量）。',
      )
    }
    return { dt: raw.dt, steps: raw.steps, rayleighMass, rayleighStiffness }
  }

  /** 本次要解的工况名。 */
  #caseNames(model: AnalysisModel, options: SolveOptions): readonly string[] {
    const all = (model.loadCases ?? []).map((c) => c.name)
    if (options.caseName !== undefined) {
      if (!all.includes(options.caseName)) {
        throw new Error(`模型中没有工况 ${options.caseName}`)
      }
      return [options.caseName]
    }
    return all
  }

  /**
   * 模态数：`analysisOptions.numModes`，缺省 {@link DEFAULT_MODAL_COUNT}。
   *
   * IR 校验已拦非法值；这里再兜一层，因为 `solve` 可能被绕开校验直接调用
   * （契约允许外部自己解 IR），而内核收到 0/负数会静默返回空结果。
   */
  #numModes(model: AnalysisModel): number {
    const raw = model.analysisOptions?.numModes
    if (raw === undefined) return DEFAULT_MODAL_COUNT
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
      throw new Error(
        `analysisOptions.numModes=${String(raw)} 非法：必须是 ≥ 1 的整数` +
          `（缺省 ${DEFAULT_MODAL_COUNT} 阶）。`,
      )
    }
    return raw
  }

  /**
   * 模态 / 时程分析必须有质量。
   *
   * femrs 的质量来自单元的 **lumped mass**（材料密度 × 体积）。缺 `density` 时
   * 模型没有质量，内核会返回全零/退化频率或 NaN 位移而**不报错**——那种
   * "算出来了"的结果比报错危险得多，所以在这里逐单元显式检查。
   *
   * @param label 分析名称，用于把错误写成"模态分析需要质量" / "时程分析需要质量"
   */
  #assertMass(model: AnalysisModel, label: string): void {
    for (const element of model.elements) {
      if (this.#density(element) !== undefined) continue
      const fromProps = element.props?.['material']
      const materialName =
        typeof fromProps === 'string' && fromProps.length > 0
          ? fromProps
          : element.material
      const elementLabel =
        materialName === undefined || materialName.length === 0
          ? `单元 ${element.id}`
          : `材料「${materialName}」（单元 ${element.id}，${element.type}）`
      throw new Error(
        `${label}需要质量，但${elementLabel}没有 density（kg/m³）：` +
          'femrs 的质量来自材料密度（lumped mass），没有密度就没有质量，' +
          '固有频率 / 位移历史无意义。' +
          '请在材料定义里补上 density（kg/m³），或改用线性静力分析。',
      )
    }
  }

  /**
   * 屈曲分析的**参考荷载工况**。
   *
   * 规则全部显式：给了 `caseName` 就用它；否则模型必须恰好只有一个工况。
   * 多个工况时**绝不替调用方挑一个**——屈曲因子是"参考工况荷载的放大倍数"，
   * 参考错一条工况，结论会看起来完整却答非所问。
   */
  #referenceCase(
    model: AnalysisModel,
    options: SolveOptions,
  ): NonNullable<AnalysisModel['loadCases']>[number] {
    const cases = model.loadCases ?? []
    if (options.caseName !== undefined) {
      const found = cases.find((candidate) => candidate.name === options.caseName)
      if (found === undefined) {
        const available = cases.map((candidate) => JSON.stringify(candidate.name))
        throw new Error(
          `模型中没有工况 ${JSON.stringify(options.caseName)}，无法作为屈曲参考工况。` +
            (available.length === 0
              ? '当前模型没有任何荷载工况；屈曲分析至少需要一个参考工况。'
              : `当前模型有：${available.join('、')}。请检查工况名是否拼错。`),
        )
      }
      return found
    }
    if (cases.length === 0) {
      throw new Error(
        '屈曲分析需要一个参考荷载工况，但模型没有荷载工况：' +
          '屈曲因子是"该工况荷载的放大倍数"，没有参考荷载就无从定义。请先添加一个荷载工况。',
      )
    }
    if (cases.length > 1) {
      const names = cases.map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `屈曲分析需要唯一的参考荷载工况：模型有 ${cases.length} 个（${names.join('、')}）。` +
          '请用 options.caseName 指定参考工况，或只保留一个工况——' +
          '求解器不会替你挑一个："参考的是哪个工况"必须由调用方决定。',
      )
    }
    const only = cases[0]
    if (only === undefined) {
      throw new Error('屈曲分析需要参考荷载工况，但取不到第一个工况（模型数据异常）。')
    }
    return only
  }

  /**
   * 屈曲参考工况不能带自重。
   *
   * 内核 `solveBuckling` 的内力来自 `solve_linear`（没有 gravity 参数），
   * 自重轴力会**静默缺失**。把重力折算成结点力是工程上可解释的做法，
   * 但必须由调用方显式完成，不能由适配层假装做了。
   */
  #assertNoGravityForBuckling(
    reference: NonNullable<AnalysisModel['loadCases']>[number],
  ): void {
    const factor = reference.gravity ?? 0
    if (factor === 0) return
    throw new Error(
      `屈曲参考工况「${reference.name}」带 gravity=${factor}：` +
        'femrs 的 solveBuckling 只用 solve_linear 的内力状态，不施加重力，' +
        '自重产生的轴力会缺失且不报错。请把自重折算成结点力并入该工况，' +
        '或把该工况的 gravity 置 0 后重算。',
    )
  }

  /**
   * 本工况的**自重作用范围**（`LoadCase.gravityElements`，ADR-0022 §二④）。
   *
   * 实现与语义见模块级 {@link gravityElementFilterOf}；这里只是把完整模型换算成
   * 单元 id 集合。抽成导出函数是为了让"空数组 = 一个都不施加（不是全部）"这条
   * 语义可以被**单独测试**：IR 校验器会先把空数组判成 error，正常 `solve` 路径
   * 到不了那个分支。
   */
  #gravityElementFilter(
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): ReadonlySet<number> | undefined {
    return gravityElementFilterOf(loadCase, new Set(model.elements.map((element) => element.id)))
  }

  /** 求解单个工况。 */
  #solveCase(
    module: FemrsModule,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): CaseResult {
    const femrsModel = new module.FemModel(model.dofs)
    // 自重范围先于几何：单元密度要按它过滤（见 #gravityElementFilter）。
    const gravityFilter = this.#gravityElementFilter(model, loadCase)
    // 均布荷载只能随单元一次性传入（见 #buildGeometry 的说明），
    // 因此建几何时必须知道本工况的单元荷载。
    this.#buildGeometry(femrsModel, model, loadCase, 'linear', gravityFilter)
    this.#applyRestraints(femrsModel, model, 'linear')
    this.#applyLoads(femrsModel, model, loadCase)

    const gravityFactor = loadCase.gravity ?? 0
    // IR 的 gravity 是**系数**（1.0 = 按容重施加）；内核要的是重力加速度。
    // 不乘 g 会让 gravity: 1.0 只施加 1 m/s² 的自重（偏小约 9.8 倍）且不报错。
    const gravityAcceleration = gravityFactor * (this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION)
    // 显式空数组 = 本工况不施加任何自重：密度已全部清零，连重力路径都不走
    // （走它也只是 0×g，但那样"有没有重力"就看不出来了）。
    const appliesGravity =
      gravityFactor !== 0 && (gravityFilter === undefined || gravityFilter.size > 0)
    const result = appliesGravity
      ? femrsModel.solveStaticWithGravity(gravityAcceleration)
      : femrsModel.solveStatic()

    // 端力是**可选**的：端力导出晚于本适配层，旧产物（以及单元测试里的替身模块）
    // 没有这三个字段。缺了就当作"该求解器不提供端力"，而不是补一组 0——
    // 后者会把"没算"写成"内力为零"（见 CaseResult.localEndForces 的说明）。
    // 线性表里逐单元带口径：frame3d 是局部 12 元组、shell4 是全局 24 元组。
    const localEndForces = elementEndForcesOf(result, model, 'linear')

    // `gravityElements` 只覆盖部分单元时，密度过滤让 mass 变成"被列出单元的质量"；
    // 那不是模型的固有质量，不能冒充（见 #gravityElementFilter 的说明）。
    const massIsComplete =
      gravityFilter === undefined ||
      model.elements.every((element) => gravityFilter.has(element.id))

    return {
      displacements: result.displacements,
      reactions: result.reactions,
      ...(massIsComplete ? { mass: result.mass } : {}),
      ...(localEndForces === undefined ? {} : { localEndForces }),
      // 弹簧反力（结构 → 地面，与 reactions 反号）：设计要读"弹簧支座反力"。
      // 旧内核产物没有该字段 → 缺省，而不是补一组 0。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
    }
  }

  /**
   * 建模：结点与单元。
   *
   * ⚠️ **frame3d 的单元均布荷载必须在这一步传入**：femrs 的 `addFrame3D` 是
   * `udlY/udlZ` 的唯一入口（`femrs/crates/fem-wasm/src/lib.rs`）；两端集度不同的
   * **梯形荷载**则在 `addFrame3D` 之后补调 `setFrameLoad(id, "y"|"z", q1, q2)`
   * （内核要求单元先存在）。因此每个 frame3d 仍然**只调用一次** `addFrame3D`，
   * 把均布部分与释放作为这一次调用的参数带上，再按需覆盖为梯形。
   * 同一单元同方向的多条 IR 荷载已在 {@link elementDistributedLoadByElement}
   * 按两端叠加——`setFrameLoad` 是覆盖语义，不能依赖它累加。
   *
   * ⚠️ 梯形荷载只可能落在 `frame3d` 上（IR 校验按类型拒绝其它单元），
   * 所以 `setFrameLoad` 只在这个分支调用；旧 femrs 产物没有该入口时**显式失败**，
   * 不静默退化成均布（那会给出跨内弯矩偏小的"正常"结果）。
   *
   * 壳单元（`shell4`）的**面荷载分两处传入**：法向压力走 `addShell4` 尾部的
   * `pressure`（`Shell4::pressure`），面内牵引走 `setShellMembraneLoad(id, q1, q2)`
   * （**必须在 `addShell4` 之后调用**）。两者相互独立、可同时存在，等效节点力
   * 线性相加。同一壳在本工况的多条 `ElementLoad` 先按分量叠加成一组
   * `[q1, q2, q3]`（见 {@link elementShellSurfaceLoadByElement}），再分别交给
   * 两个内核入口。
   *
   * `loadCase` 为 `undefined` 时表示**不施加任何单元荷载**（模态分析）：
   * 不是"施加了一个 0 荷载"，而是根本不传 udl / pressure。
   *
   * ## 非线性 / 弧长下的单元荷载：两条施加路径
   *
   * 内核 `fix/nl-load-double` 修掉了"非线性装配把 f_equiv 同时算进外荷载与内力"
   * 的 2× 缺陷（`femrs/docs/audit-nonlinear-load-double-counting.md`），所以
   * `nonlinear-static` / `arc-length` 现在可以带单元荷载。但两类单元的能力不同：
   *
   *  - **壳 `shell4`**：内核原生支持 `addShell4(..., pressure)` +
   *    `setShellMembraneLoad(id, q1, q2)`，与线性路径**同一套调用**（装配器修好后
   *    `f_equiv` 只进残差 RHS，净系数 λ）；
   *  - **共旋梁柱 / 集中塑性铰**：内核**没有 udl 入口**（`addFrame3DCorotational`
   *    与 `addFrame3DPlastic` 都不接受分布荷载）。适配层把 udl / ramp 按
   *    **参考构形**折算成 Hermite 一致节点力（死荷载：参考长度、参考局部轴，
   *    算一次、不随变形更新），再用 `addLoad` 施加。这与 `frame3d` 的等效节点力
   *    闭式逐项相同（`Frame3D::local_consistent_load`）：均布 `qL/2`、`±qL²/12`，
   *    梯形用 `L(7q₁+3q₂)/20` 等闭式；`q1 == q2` 走均布分支，与被替代的
   *    `addFrame3D` udl 路径逐位一致。
   *    这些节点力是**参考荷载 `F_ref` 的一部分**（弧长法里随 λ 缩放）。
   *
   * 因为这两类单元的端力是 `K·u`（内核不知道曾经有过分布荷载），
   * {@link elementEndForcesOf} 必须用这里返回的固端力把它扣掉，否则自由端会残留
   * 假端弯矩/剪力。返回值就是"本工况折算过的杆件死荷载"（按单元 id）；
   * 壳与线性 `frame3d` 不在这里——它们的 `f_equiv` 由内核自己处理。
   *
   * `mode` 决定**单元类型与分析的匹配**（不是"顺手换个分支"）：
   *  - `'linear'`：`frame3d` 按线性求解；共旋单元出现在线性分析里**显式失败**
   *    （共旋单元的切线只对非线性求解有意义）；
   *  - `'nonlinear'`：共旋梁柱/桁架与集中塑性铰走内核非线性入口；线性 `frame3d`
   *    **显式失败**（不是"跑不了"，而是"跑出来的是线性解"，与用户选择
   *    nonlinear-static 的意图不符）。
   * 壳单元：**线性** `shell4` 两种模式都允许（内核允许线性单元与共旋单元混用，
   * 壳的端力本就是全局分量）；**共旋** `shell4-corotational` 只在 `'nonlinear'`
   * 下允许——它的切线只对 Newton 大位移路径有意义（`solveStatic` 在零构形取一次
   * 切线，等价于线性壳）。本方法的 `loadCase` 因此不能对非线性路径传 `undefined`：
   * 壳的面荷载必须在构造单元时一次性给出（`pressure` + `setShellMembraneLoad`）。
   *
   * 端力口径**不是**按路径整表统一：集中塑性铰在非线性路径里仍给局部 12 元组
   * （内核 `local_end_forces` 与 `frame3d` 同口径），所以非线性的
   * `globalEndForces` 表可以同时含 global 与 local 段，下游必须读 `bases[i]`。
   *
   * @returns 本工况按参考构形折算成节点力的杆件固端力（按单元 id）；线性路径 /
   *          没有杆件单元荷载时为空 Map。供 {@link elementEndForcesOf} 做端力修正。
   */
  #buildGeometry(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number] | undefined,
    mode: 'linear' | 'nonlinear' = 'linear',
    /**
     * 自重作用范围（`LoadCase.gravityElements`）：`undefined` = 全部单元；
     * 给集合时**未列出的单元密度置 0**（不产生自重、也不产生集中质量）。
     * 只由线性静力的 {@link #solveCase} 传——其余路径要么不走自重
     * （非线性 / P-Δ / 屈曲 / 时程都显式拒绝 gravity），要么不读密度
     * （模态 / 时程的密度用于质量，与自重范围无关）。
     */
    gravityElements?: ReadonlySet<number>,
  ): ReadonlyMap<number, FrameDeadLoad> {
    const coords = new Map<number, Vector3>()
    for (const node of model.nodes) {
      const c: Vector3 = [node.coords[0], node.coords[1], node.coords[2]]
      coords.set(node.id, c)
      femrsModel.addNode(node.id, c[0], c[1], c[2])
    }

    // 单元密度：`gravityElements` 缺省时不动；给了范围时，未列出的单元传 0
    // （内核语义 `density > 0` 才产生自重与质量，所以 0 = 不施加）。
    // 这里不重写自重装配——内核的 `self_weight` 是唯一的体积力实现
    // （杆件 ρ·A·g、壳 ρ·t·g 的角点分配）；改写它必然与内核漂移（ADR-0022 §二④）。
    const effectiveDensity = (element: AnalysisElement): number | undefined => {
      const density = this.#density(element)
      if (density === undefined) return undefined
      if (gravityElements === undefined) return density
      return gravityElements.has(element.id) ? density : 0
    }

    const distributedLoads = elementDistributedLoadByElement(loadCase)
    const shellSurfaceLoads = elementShellSurfaceLoadByElement(loadCase)
    // 只有非线性路径会把杆件 udl 折算成节点力（线性 frame3d 有原生 udl 入口）。
    const deadLoads = new Map<number, FrameDeadLoad>()

    for (const element of model.elements) {
      if (element.type === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) {
        if (mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋单元（${FRAME3D_COROTATIONAL_ELEMENT_TYPE.id}），` +
              '但本次分析不是 nonlinear-static：共旋单元的切线只对非线性求解有意义，' +
              '在线性分析里使用它不会得到线性解，也不会得到大位移解。' +
              '请把分析类型改为 nonlinear-static，或把该单元派生回 frame3d。',
          )
        }
        const endpoints = frameEndpoints(element, coords)
        const properties = this.#sectionProperties(element, endpoints.p1, endpoints.p2)
        const offsets = frameOffsets(element)
        // 共旋**梁柱**没有 udl 入口（内核 `addFrame3DCorotational` 对非零 udl 报
        // NOT_IMPLEMENTED），所以本工况的 udl / ramp 由下面的 `frameDeadLoadOf`
        // 按参考构形**折算**成 Hermite 一致节点力（死荷载）——**不在这里报错**。
        // 折算出的固端力同时返回给 `elementEndForcesOf` 做端力修正。
        // 共旋单元只接受几何/材料参数：udl、hinge、density、有限剪切面积都会被
        // 内核报 NOT_IMPLEMENTED。IR 校验已按分析类型拦下 udl / hinge / gravity，
        // 这里也不传，让"共旋单元的能力边界"只有一个版本（而不是校验器一套、
        // 适配层又一套）。
        // 剪切面积：共旋局部刚度是 Euler–Bernoulli，只接受省略/Infinity；
        // 省略即"无剪切变形"，正是它的模型假定。
        //
        // `Iyz` 与端部刚臂同样**没有共旋实现**：派生层/IR 校验已按分析类型
        // 拒绝，这里再显式挡一次——把非零值传进内核只会得到一条 NOT_IMPLEMENTED，
        // 不如在适配层点名是哪一项（诊断信息可定位到单元与截面）。
        if (properties.iyz !== undefined) {
          throw new Error(
            `${describeUnit(element, element.props ?? {})} 是共旋单元，` +
              `但 props 给出非零惯性积 Iyz=${describeValue(properties.iyz)}：` +
              '共旋弯曲刚度是对角的 EIy/EIz，没有 Iyz 耦合项，内核报 NOT_IMPLEMENTED。' +
              '请改用 linear 分析，或把构件 beta 取 0 / 换用主轴与几何轴重合的截面。',
          )
        }
        if (offsets.i !== undefined || offsets.j !== undefined) {
          throw new Error(
            `${describeUnit(element, element.props ?? {})} 是共旋单元，` +
              '但 props 给出端部刚臂偏移 offI/offJ：共旋构形下刚臂运动学没有定义，' +
              '内核报 NOT_IMPLEMENTED。请在偏移点建节点（此时偏移为 0，模型完全精确），' +
              '或改用 linear 分析。',
          )
        }
        // 共旋单元的 Iy/Iz 口径已与线性单元一致（femrs `1ff1c74` 修复了此前的
        // `strain_energy` 互换缺陷）。守卫测试：`非线性真机：大位移悬臂双向与
        // Bisshopp–Drucker 对拍`——它用 `Iy ≠ Iz` 的矩形截面双向加载，若口径再次
        // 反掉（或有人把交叉传参加回来），两个方向的挠度会立刻相差 `Iy/Iz` 倍。
        femrsModel.addFrame3DCorotational(
          element.id,
          endpoints.n1,
          endpoints.n2,
          properties.E,
          properties.A,
          // 内核已修复（femrs `1ff1c74`）：共旋单元与线性单元同口径——绕 y 用 Iy、绕 z 用 Iz。
          properties.Iy,
          properties.Iz,
          properties.J,
          false,
          false,
          undefined,
          undefined,
          undefined,
          properties.nu,
          undefined,
          undefined,
        )
        // 共旋单元没有 udl 入口：把本工况的 udl / ramp 按参考构形折算成 Hermite
        // 一致节点力（死荷载）再用 addLoad 施加。内核在此处的错误信息也是这么建议的
        // （`add_frame3d_corotational` 的 udl 分支）。折算出的节点力同时返回给
        // 端力恢复，用来扣掉固端力（否则自由端会残留假端弯矩）。
        const distributed = distributedLoads.get(element.id)
        if (distributed !== undefined) {
          const deadLoad = frameDeadLoadOf(
            element,
            endpoints.p1,
            endpoints.p2,
            distributed,
          )
          deadLoads.set(element.id, deadLoad)
        }
        continue
      }
      if (element.type === TRUSS_COROTATIONAL_ELEMENT_TYPE.id) {
        if (mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋桁架（${TRUSS_COROTATIONAL_ELEMENT_TYPE.id}），` +
              '但本次分析不是 nonlinear-static：共旋桁架没有线性小位移入口。' +
              '请把分析类型改为 nonlinear-static，或改用支持线性桁架的求解器。',
          )
        }
        const endpoints = frameEndpoints(element, coords)
        const truss = this.#trussProperties(element)
        femrsModel.addTrussCorotational(
          element.id,
          endpoints.n1,
          endpoints.n2,
          truss.E,
          truss.A,
        )
        continue
      }
      if (element.type === FRAME3D_PLASTIC_ELEMENT_TYPE.id) {
        if (mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是集中塑性铰单元（${FRAME3D_PLASTIC_ELEMENT_TYPE.id}），` +
              '但本次分析不是 nonlinear-static：塑性铰是**材料非线性**，内核只在 ' +
              '`solveNonlinear` 的 Newton 路径上累计塑性转角；线性 `solveStatic` 与 ' +
              'P-Δ（二阶）都不会让铰屈服，算出来的是"设了铰却按弹性"的假结果。' +
              '请把分析类型改为 nonlinear-static，或删除 plasticHinge。',
          )
        }
        const [n1, n2] = element.nodes as [number, number]
        const p1 = coords.get(n1)
        const p2 = coords.get(n2)
        if (!p1 || !p2) {
          throw new Error(`单元 ${element.id} 的结点坐标缺失`)
        }
        const plastic = this.#plasticHingeParameters(element)
        // 塑性铰与端部释放互斥（内核 `check_supported` 报 INVALID_MODEL）：
        // 释放端弯矩恒为零，铰不可能屈服。IR 校验对 nonlinear-static 的任何
        // 释放已报 error；这里再挡一次，因为 `solve` 可以被绕过校验直接调用。
        if (element.releases !== undefined) {
          const releasedEnds = (['i', 'j'] as const).filter((end) => {
            const released = element.releases?.[end]
            return Array.isArray(released) && released.length > 0
          })
          if (releasedEnds.length > 0) {
            throw new Error(
              `单元 ${element.id}（frame3d-plastic）的 ${releasedEnds.join(' / ')} 端同时有` +
                '端部释放与塑性铰：释放把该端弯矩强制为零，塑性铰在零弯矩下永远不可能屈服' +
                '（内核报 INVALID_MODEL）。请把铰接处拆成两个结点，或去掉释放；' +
                '两者在同一端同时给在物理上自相矛盾。',
            )
          }
        }
        const properties = this.#sectionProperties(element, p1, p2)
        // wasm `addFrame3DPlastic` 没有 Iyz / 偏移 / 剪切面积参数：派生层已拒绝
        // beta≠0 与 offsets，这里对**手写 IR** 再挡一次，绝不把"会改变刚度"的
        // 量静默丢掉。
        if (properties.iyz !== undefined) {
          throw new Error(
            `${describeUnit(element, element.props ?? {})} 是集中塑性铰单元，` +
              `但 props 给出非零惯性积 Iyz=${describeValue(properties.iyz)}：` +
              '内核 frame3d_plastic 只做主轴弯曲，Iyz 耦合报 NOT_IMPLEMENTED。' +
              '请把构件 beta 取 0 / 换用主轴与几何轴重合的截面，或改用 linear 分析。',
          )
        }
        const offsets = frameOffsets(element)
        if (offsets.i !== undefined || offsets.j !== undefined) {
          throw new Error(
            `${describeUnit(element, element.props ?? {})} 是集中塑性铰单元，` +
              '但 props 给出端部刚臂偏移 offI/offJ：wasm `addFrame3DPlastic` 不暴露' +
              '偏移参数（内核报 NOT_IMPLEMENTED）。请在偏移点建节点（偏移为 0，' +
              '模型完全精确），或删除 plasticHinge。',
          )
        }
        this.#assertPlasticHingeShearAreas(element, properties)
        femrsModel.addFrame3DPlastic(
          element.id,
          n1,
          n2,
          properties.E,
          properties.A,
          properties.Iy,
          properties.Iz,
          properties.J,
          // ⚠️ 这里与 `addFrame3D` 的 nu 缺省不同：wasm 的 `addFrame3DPlastic`
          // 把 nu 声明为必传 f64（不是 Option），传 undefined 会在 JS→wasm
          // 边界变成 NaN。wasm 的 `addFrame3D` 用 0.3 作兼容缺省，这里取同一个
          // 值，保证"材料没给 nu"在两种单元上得到同一个 G。
          properties.nu ?? 0.3,
          plastic.myI,
          plastic.mzI,
          plastic.myJ,
          plastic.mzJ,
          plastic.alpha,
        )
        // 集中塑性铰同样没有 udl 入口（`addFrame3DPlastic` 的参数表里没有分布荷载）：
        // 与共旋梁柱同一套参考构形折算。它的端力是**局部** 12 元组，修正时用 local。
        const distributed = distributedLoads.get(element.id)
        if (distributed !== undefined) {
          const deadLoad = frameDeadLoadOf(element, p1, p2, distributed)
          deadLoads.set(element.id, deadLoad)
        }
        continue
      }
      if (element.type === 'frame3d') {
        if (mode === 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是线性 frame3d，但本次分析是 nonlinear-static：` +
              '线性 frame3d 的切线在零构形上取一次就固定，跑非线性求解等价于' +
              '一根线性 Euler–Bernoulli 梁——"算完了"却没有几何非线性。' +
              '非线性梁柱请用共旋单元（frame3d-corotational）或集中塑性铰单元' +
              '（frame3d-plastic，材料非线性）；两者可以在同一模型里混用，' +
              '端力口径由端力表的 bases 逐单元标注。' +
              '请重新派生（把文档分析类型设为 nonlinear-static），或改用 linear 分析。',
          )
        }
        const [n1, n2] = element.nodes as [number, number]
        const p1 = coords.get(n1)
        const p2 = coords.get(n2)
        if (!p1 || !p2) {
          throw new Error(`单元 ${element.id} 的结点坐标缺失`)
        }
        const properties = this.#sectionProperties(element, p1, p2)
        const offsets = frameOffsets(element)
        const { hinge1, hinge2 } = releaseFlags(element)
        const distributed = distributedLoads.get(element.id)
        const density = effectiveDensity(element)
        femrsModel.addFrame3D(
          element.id,
          n1,
          n2,
          properties.E,
          properties.A,
          properties.Iy,
          properties.Iz,
          properties.J,
          hinge1,
          hinge2,
          // i 端集度先按均布传给 addFrame3D；j 端不同时下面用 setFrameLoad 覆盖。
          distributed?.y1,
          distributed?.z1,
          density,
          // 尾部是向后兼容的新参数：缺省一律传 undefined，让内核用它自己的
          // 缺省（ν=0.3 由 wasm 层、A_s=κ·A 由内核），适配层不编一个值。
          properties.nu,
          properties.asY,
          properties.asZ,
          // Iyz：`undefined`（= 0）与端部刚臂全零都让内核走改造前的独立分支，
          // 与旧结果**逐位一致**（femrs 的 `zero_iyz_is_bit_identical_to_legacy`
          // 与 `zero_offset_is_bit_identical_to_legacy`）。
          properties.iyz,
          offsets.i?.[0],
          offsets.i?.[1],
          offsets.i?.[2],
          offsets.j?.[0],
          offsets.j?.[1],
          offsets.j?.[2],
        )
        // 梯形 / 三角形：`setFrameLoad` 在单元加入模型**之后**调用，且会覆盖该
        // 方向此前由 addFrame3D 设的 udl——所以只对"两端不同"的方向调用。
        // 两端相同（均布）时保持上面 addFrame3D 的参数，与改造前逐位一致。
        applyRampLoads(femrsModel, element.id, distributed)
        continue
      }
      if (isShellElementType(element.type)) {
        // 线性壳与共旋壳共用**同一段**构造代码：结点数、props、面荷载分量、
        // 膜荷载入口全部一致（内核两份签名逐位对齐）。两者的差别只有两条：
        //  1. 构造入口（addShell4 / addShell4Corotational）；
        //  2. 允许出现在哪条分析路径——共旋壳的切线只对 Newton 大位移路径有意义，
        //     `solveStatic` 在零构形取一次切线，等价于线性壳（内核文档原话），
        //     所以线性 / P-Δ / 模态 / 屈曲 / 时程里出现它必须显式失败。
        const corotational = element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id
        if (corotational && mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋壳（${SHELL4_COROTATIONAL_ELEMENT_TYPE.id}），` +
              '但本次分析不是 nonlinear-static / arc-length：' +
              'solveStatic 在零构形上取一次切线，等价于一块线性 MITC4 壳（大位移下结果无意义）；' +
              '共旋壳的切线只对 Newton 大位移路径有意义。' +
              '请把分析类型改为 nonlinear-static / arc-length，或把该单元派生回 shell4。',
          )
        }
        // 结点顺序由派生保证（corners 沿周边 1→2→3→4）；IR 校验已按
        // nodeCount = 4 检查过个数，这里仍逐个取，避免对数组长度做断言。
        const [n1, n2, n3, n4] = element.nodes
        if (n1 === undefined || n2 === undefined || n3 === undefined || n4 === undefined) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点不足 4 个，无法构造壳单元；` +
              'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const shell = this.#shellProperties(element)
        // `addShell4` / `addShell4Corotational` 的 density 是必传的 f64
        // （不像 addFrame3D 是 Option）：缺省传 0 = 内核不产生自重。
        // 派生层已保证"自重工况 + 缺 density"显式失败。
        // 壳的自重是**体积力**（ρ·t·g，由内核 `Shell4::self_weight` 装配到
        // 4 个角点）；`gravityElements` 只控制哪些壳参与，不改变"怎么分"
        // （ADR-0022 §六：壳的体积力必须按与内核相同的装配算，不能按面积均分）。
        const density = effectiveDensity(element) ?? 0
        // 本工况没有面荷载时传 undefined：内核压力保持 None，
        // 与"施加了一个 q = 0 的压力"在结果上一致，但语义更明确。
        const surfaceLoad = shellSurfaceLoads.get(element.id)
        const pressure = surfaceLoad?.q3
        const nodes: [number, number, number, number] = [n1, n2, n3, n4]
        if (corotational) {
          femrsModel.addShell4Corotational(
            element.id,
            nodes,
            shell.E,
            shell.nu,
            shell.thickness,
            density,
            pressure === 0 ? undefined : pressure,
          )
        } else {
          femrsModel.addShell4(
            element.id,
            nodes,
            shell.E,
            shell.nu,
            shell.thickness,
            density,
            pressure === 0 ? undefined : pressure,
          )
        }
        // 面内牵引走**另一个**内核入口，且必须在壳加入模型之后调用。
        // 只有 q1/q2 都为零时才不调用：那等于"设了一个 (0,0) 膜荷载"，
        // 内核上与不设完全一致，但会多一次无意义的调用。
        if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
          const setMembraneLoad = femrsModel.setShellMembraneLoad
          if (typeof setMembraneLoad !== 'function') {
            throw new Error(
              `单元 ${element.id}（${element.type}）有面内牵引荷载（q1=${surfaceLoad.q1}、` +
                `q2=${surfaceLoad.q2} N/m²），但当前 femrs 产物没有 ` +
                '`setShellMembraneLoad` 入口。请升级并重建 femrs 的 WASM 产物——' +
                '本适配层需要 `setShellMembraneLoad(id, q1, q2)`（在壳单元加入模型之后调用）。' +
                '不会静默只算法向压力：那会丢掉整片墙/板的面内荷载，结果却看起来正常。',
            )
          }
          setMembraneLoad.call(femrsModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
        }
        continue
      }
      if (element.type === LINK_ELEMENT_TYPE.id) {
        // Link 是**线性**单元：两条分析路径都允许（内核 Newton 装配按单元遍历，
        // 线性 Link 与共旋单元可以混用；Link 的 tangent 与几何无关，不会引入
        // "线性单元混进非线性"的端力口径问题——它的端力本来就是全局分量）。
        // 它不接受任何分布荷载：IR 校验按 `loadComponents = 0` 机械拒绝，
        // 因此这里不读 udls / shellSurfaceLoads，也不存在"接进来却没用上"的入口。
        const stiffness = this.#linkStiffness(element)
        const [n1, n2] = element.nodes
        if (n1 === undefined || n2 === undefined) {
          throw new Error(
            `单元 ${element.id}（link）的结点不足 2 个，无法构造 Link；` +
              'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        femrsModel.addLink(
          element.id,
          n1,
          n2,
          stiffness[0],
          stiffness[1],
          stiffness[2],
          stiffness[3],
          stiffness[4],
          stiffness[5],
        )
        continue
      }
      throw new Error(`femrs 适配层不支持单元类型 ${element.type}（单元 ${element.id}）`)
    }
    return deadLoads
  }

  /**
   * 共旋桁架的刚度参数（`E` / `A`）。
   *
   * 桁架不传递弯矩，只需要弹性模量与截面积：`A` 优先取 props 的显式 `A`，
   * 没有时退回矩形 `b·h`（与 `frame3d` 的截面来源规则一致）。
   * `bDir`/`hDir`/`Iu`/`Iv`/`J` 即使给了也不参与——不要为了"和梁一致"编造刚度。
   */
  #trussProperties(element: AnalysisElement): { E: number; A: number } {
    const props = element.props ?? {}
    const E = props['E']
    if (!isPositive(E)) {
      throw new Error(
        `单元 ${element.id}（truss-corotational）的弹性模量 E=${describeValue(E)} 非法：` +
          '必须是正的有限数（Pa）；零/非有限值会让轴向刚度退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    const explicitA = props['A']
    if (explicitA !== undefined) {
      if (!isPositive(explicitA)) {
        throw new Error(
          `单元 ${element.id}（truss-corotational）的截面积 A=${describeValue(explicitA)} 非法：` +
            '必须是正的有限数（m²）。',
        )
      }
      return { E, A: explicitA }
    }
    const b = props['b']
    const h = props['h']
    if (!isPositive(b) || !isPositive(h)) {
      throw new Error(
        `单元 ${element.id}（truss-corotational）无法确定截面积：` +
          '要么给 props.A（m²，正数），要么给矩形尺寸 b/h（米，正数）；' +
          `实际 A=${describeValue(explicitA)}、b=${describeValue(b)}、h=${describeValue(h)}。`,
      )
    }
    return { E, A: b * h }
  }

  /**
   * 壳单元的刚度参数（`E` / `ν` / `t`）。
   *
   * 键的**存在性**由 IR 校验的 `requiredProps` 保证（`E`/`nu`/`thickness`），
   * 这里校验**值的合法性**——非有限数会让膜/弯曲刚度整片 NaN，而内核不会报错。
   *
   * ν 的范围取 `(−1, 1)`：板弯曲刚度 `D = E·t³/(12(1−ν²))` 要求 `|ν| < 1`，
   * 剪切模量 `G = E/(2(1+ν))` 要求 `ν > −1`；契约建议的工程范围是 `(0, 0.5)`
   * （文档校验器对材料 ν 就按这个范围检查），这里只挡数学上会退化的值，
   * 不把工程习惯当硬约束。
   */
  #shellProperties(element: AnalysisElement): ShellSectionParameters {
    const props = element.props ?? {}
    const E = props['E']
    if (!isPositive(E)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的弹性模量 E=${describeValue(E)} 非法：` +
          '必须是正的有限数（Pa）；零/非有限值会让刚度矩阵退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    const thickness = props['thickness']
    if (!isPositive(thickness)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的壳厚 thickness=${describeValue(thickness)} 非法：` +
          '必须是正的有限数（米）；零/负/NaN 会让膜刚度与弯曲刚度退化或变号。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    const nu = props['nu']
    if (typeof nu !== 'number' || !Number.isFinite(nu) || nu <= -1 || nu >= 1) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的泊松比 nu=${describeValue(nu)} 非法：` +
          '必须是有限数且 −1 < ν < 1（D = E·t³/(12(1−ν²)) 与 G = E/(2(1+ν)) 都要为正；' +
          '契约建议工程范围 (0, 0.5)）。' +
          '壳没有 wasm 兼容缺省可退——派生层必须显式写一个 ν（材料没给时写 0.2）。',
      )
    }
    return { E, nu, thickness }
  }

  /**
   * Link 的 6 个刚度（`k1..k6`，全局坐标；平动 N/m、转动 N·m/rad）。
   *
   * IR 是求解器的权威输入，可能由调用方手写（不经文档校验器），所以这里按
   * **内核 `addLink` 会拒绝的同一套规则**再查一遍：每个分量必须有限非负；
   * 六个全 0 也显式拒绝——它不连接任何自由度，派生出这种单元只会让相关
   * 自由度矩阵奇异（内核报 `MATRIX_SINGULAR`），错误离原因太远。
   *
   * 键名与内核参数逐位同名（`LINK_STIFFNESS_KEYS`），不按"kx/ky/kz"重命名：
   * `k4..k6` 是**转动**刚度，叫 kx/ky/kz 会被误读成平动，接线错了测试也看不出来。
   */
  #linkStiffness(
    element: AnalysisElement,
  ): readonly [number, number, number, number, number, number] {
    const props = element.props ?? {}
    const values: number[] = []
    for (const [index, key] of LINK_STIFFNESS_KEYS.entries()) {
      const value = props[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(
          `单元 ${element.id}（link）的刚度 ${key}=${describeValue(value)} 非法：` +
            '6 个刚度必须是非负有限数（k1..k3 平动 N/m、k4..k6 转动 N·m/rad；' +
            '0 = 该分量不连接）。负刚度会让结构自激失稳，内核 addLink 也会报 INVALID_MODEL。' +
            `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
        )
      }
      values.push(value)
    }
    if (values.every((value) => value === 0)) {
      throw new Error(
        `单元 ${element.id}（link）的 6 个刚度全是 0：它不连接任何自由度（等于没建），` +
          '会让相关自由度矩阵奇异。请至少给一个非零刚度，或从模型里删掉这个单元。',
      )
    }
    // `values.push` 的次数由 LINK_STIFFNESS_KEYS 固定为 6；这里逐项取并显式判空，
    // 不用非空断言掩盖"常量与函数体可能漂移"。
    const [k1, k2, k3, k4, k5, k6] = values
    if (
      k1 === undefined ||
      k2 === undefined ||
      k3 === undefined ||
      k4 === undefined ||
      k5 === undefined ||
      k6 === undefined
    ) {
      throw new Error(
        `单元 ${element.id}（link）的刚度键与 LINK_STIFFNESS_KEYS 不一致（内部缺陷）：` +
          `期望 6 项，实际 ${values.length} 项。请报告这个缺陷。`,
      )
    }
    return [k1, k2, k3, k4, k5, k6]
  }

  /**
   * 把单元属性换算成 femrs 需要的 (E, A, Iy, Iz, Iyz, J, ν, as_y, as_z)。
   *
   * ⭐ **关键一步**：femrs 的 `iy`/`iz`/`iyz`/`as_y`/`as_z` 都是相对它自己的
   * **局部轴**的。派生层（fingerprint v15 起）在 `props` 里直接给出局部系的
   * `Iy/Iz/Iyz`，适配层**直接用**它们，不再做投影；`bDir/hDir` 只用于把
   * 主方向剪切面积 `Asu/Asv` 投到局部轴。
   *
   * 旧 IR / 自定义派生规则没有 `Iy/Iz/Iyz`（fingerprint < v15）：走原来的
   * 投影路径——把 `Iu/Iv` 按 `bDir/hDir` 投到局部轴，`Iyz` 缺省 0。这条路径
   * 只接受 `principalAngle ≈ 0`；主轴斜而 `Iyz` 无处安放时必须显式失败，
   * 绝不能按几何轴"照常"算（见 {@link assertLegacySectionNotTilted}）。
   *
   * 剪切面积与 ν 都**允许缺省**：缺省时传 `undefined`，由内核/wasm 层决定
   * （`κ·A` 与 0.3），适配层不替它们编值。见 {@link sectionShearAreas}。
   */
  #sectionProperties(
    element: AnalysisElement,
    p1: Vector3,
    p2: Vector3,
  ): FrameSectionParameters {
    const props = element.props ?? {}
    const E = props['E']
    const bDir = props['bDir']
    const hDir = props['hDir']

    if (!isPositive(E)) {
      // 键的**存在性**已由 IR 校验的 requiredProps 保证；能走到这里通常是值非法
      // （字符串、0、NaN、Infinity）。这些值会让刚度矩阵退化或整片变成 NaN，
      // 而内核不会报错——只能是适配层显式拒绝。
      throw new Error(
        `单元 ${element.id} 的弹性模量 E=${describeValue(E)} 非法：必须是正的有限数（Pa）；` +
          '零/非有限值会让刚度矩阵退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    if (!isVector3(bDir) || !isVector3(hDir)) {
      throw new Error(
        `单元 ${element.id} 缺少截面方向 bDir / hDir。` +
          `femrs 的 iy/iz 相对其局部轴，必须由派生规则给出截面主轴方向。`,
      )
    }

    const { e1, e2, e3 } = frameAxes(p1, p2)
    // 截面轴守卫（ADR-0021 §5.3 / §5.4）：投影公式假设 {bDir, hDir} 是垂直于
    // 杆轴的单位正交基。§5.3 修复前派生的旧 IR 里，斜杆的 hDir 仍是 (0,0,1)，
    // 它会静默地把绕局部 z 的刚度乘上 e1_z²——应力层早就挡住了，求解侧过去没有。
    // 旧 IR 可能在缓存/外部文件里继续存在，所以这道闸放在**投影之前**，
    // 只拦真正坏的基（ORTHOGONALITY_TOLERANCE），不误伤水平/竖直/斜杆。
    const axesProblem = sectionAxesProblem(bDir, hDir, e1)
    if (axesProblem !== undefined) {
      throw new Error(
        `${describeUnit(element, props)}：${axesProblem}` +
          '截面轴与杆轴不垂直或不是单位正交基，拒绝投影；' +
          '请重新派生该单元（派生 v23 起斜杆的 hDir = e1 × bDir，不再取全局 Z）。',
      )
    }

    const moments = sectionMoments(element, props)
    const local = localFrameMoments(element, props, moments, { u: bDir, v: hDir }, e2, e3)

    return {
      E,
      A: moments.A,
      Iy: local.Iy,
      Iz: local.Iz,
      iyz: local.iyz,
      J: moments.J,
      nu: this.#poissonRatio(element),
      ...sectionShearAreas(element, props, { u: bDir, v: hDir }, e2, e3),
    }
  }

  /**
   * 集中塑性铰的 4 个容量 + 硬化比（IR `props.plastic`）。
   *
   * 键名与 wasm `addFrame3DPlastic` 的参数**逐位同名**：
   * `{ myI, mzI, myJ, mzJ, alpha }`（N·m / 无量纲）。注意内核内部存的是
   * `[mz_i, my_i, mz_j, my_j]`，调用点必须按 wasm 签名传，不能按内部顺序。
   *
   * ## 容量的合法值
   *
   * 正的有限数，或 `Infinity`（该端该轴不屈服——派生层对"省略的一端"就写这个）。
   * 显式拒绝 0 / 负数 / NaN / `-Infinity`：内核把 `≤ 0` 解释为"不屈服"，
   * 静默接受会把"用户写了 0"变成"没有铰"，而这正是本项目要消灭的静默降级；
   * 要表达"不设铰"请给 `Infinity`（或从 IR 里删掉该端）。
   *
   * ## alpha
   *
   * 必须有限且落在 `[0, 0.5)`；缺省（手写 IR 没写）按 0 处理——与文档层
   * "0 与缺省等价（wasm 把 0 解释为 0.02）"同一口径。
   */
  #plasticHingeParameters(element: AnalysisElement): {
    myI: number
    mzI: number
    myJ: number
    mzJ: number
    alpha: number
  } {
    const raw: unknown = element.props?.['plastic']
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error(
        `单元 ${element.id}（frame3d-plastic）的 props.plastic=${describeValue(raw)} 非法：` +
          '必须是对象 `{ myI, mzI, myJ, mzJ, alpha }`（N·m / 无量纲）。' +
          '这段 IR 应由派生层从文档的 member.plasticHinge 生成；手写 IR 请补齐四个容量。',
      )
    }
    const record = raw as Readonly<Record<string, unknown>>
    const capacity = (key: 'myI' | 'mzI' | 'myJ' | 'mzJ'): number => {
      const value = record[key]
      // Infinity 是"该端该轴不屈服"的显式表达（派生层对省略端就写它）。
      if (value === Number.POSITIVE_INFINITY) return value
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error(
          `单元 ${element.id}（frame3d-plastic）的 props.plastic.${key}=${describeValue(value)} 非法：` +
            '塑性弯矩容量必须是正的有限数（N·m），或 `Infinity` 表示该端该轴不屈服。' +
            '0 / 负数 / NaN 在内核里会被当成"不屈服"，静默接受会得到"设了铰却永远弹性"的结果。',
        )
      }
      return value
    }
    const alpha = record['alpha']
    if (alpha !== undefined && (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha >= 0.5)) {
      throw new Error(
        `单元 ${element.id}（frame3d-plastic）的 props.plastic.alpha=${describeValue(alpha)} 非法：` +
          '硬化比必须在 [0, 0.5) 内（屈服后刚度 H = α·K_e）。',
      )
    }
    return {
      myI: capacity('myI'),
      mzI: capacity('mzI'),
      myJ: capacity('myJ'),
      mzJ: capacity('mzJ'),
      alpha: alpha ?? 0,
    }
  }

  /**
   * 集中塑性铰单元**没有剪切面积入口**（wasm `addFrame3DPlastic` 的签名只有
   * `E/A/Iy/Iz/J/nu` + 4 容量 + alpha），内核固定用矩形近似 `κ·A = 5/6·A`。
   *
   * 派生层总是把 `Asu/Asv` 写进 props（矩形 = 5/6·A，H/箱形/圆管是各自的
   * 薄壁近似）。如果投影到局部轴后的值与 `5/6·A` **不同**，把它静默丢掉就等于
   * 换了一套剪切刚度——这会改变位移与内力分配，却不会报任何错。所以这里
   * 显式失败，并给出两条可行路径：
   *
   *  1. 在截面 `properties` 里显式写 `Asu = Asv = 5/6·A`（= 明确接受矩形近似）；
   *  2. 该截面改用 `frame3d`（线性）或换内核（有剪切面积入口的塑性单元）。
   *
   * 相等的情形（矩形截面）继续算：内核缺省与派生值**逐位同源**，不是静默替换。
   */
  #assertPlasticHingeShearAreas(
    element: AnalysisElement,
    properties: FrameSectionParameters,
  ): void {
    // 与内核 `SHEAR_FACTOR_RECT` 同一个数（femrs `frame3d.rs:301`）。
    const kernelDefault = (5 / 6) * properties.A
    const tolerance = 1e-12 * Math.abs(kernelDefault)
    for (const [name, value] of [
      ['as_y', properties.asY],
      ['as_z', properties.asZ],
    ] as const) {
      if (value === undefined) continue
      if (!Number.isFinite(value) || Math.abs(value - kernelDefault) > tolerance) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是集中塑性铰单元，但截面剪切面积 ` +
            `${name}=${describeValue(value)} m² 不等于内核固定缺省 κ·A = 5/6·A = ` +
            `${kernelDefault} m²：wasm addFrame3DPlastic **没有**剪切面积参数` +
            '（内核固定按矩形近似），继续算会把非矩形截面的剪切刚度静默换成另一套假设。' +
            '若可接受矩形近似，请在截面 properties 里显式给出 Asu = Asv = 5/6·A；' +
            '否则请改用线性 frame3d，或换成有剪切面积入口的塑性单元。',
        )
      }
    }
  }

  /**
   * 材料的泊松比 ν（决定 `G = E/(2(1+ν))` 与剪切/扭转刚度）。
   *
   * 缺省返回 `undefined`，把缺省交给 wasm 绑定层（0.3）——适配层**不**补，
   * 否则"材料没给 ν"与"材料给了 0.3"在结果里再也分不开。
   * 给出时必须 `> −1`：否则 G ≤ 0，刚度矩阵会退化或变号。
   *
   * ⚠️ 例外：集中塑性铰的 `addFrame3DPlastic` 把 `nu` 声明为必传 `f64`
   * （不是 `Option`），调用点必须用 0.3 兜底（见 `#buildGeometry`）——
   * 那里的 0.3 与 wasm `addFrame3D` 的兼容缺省是同一个数，不是另一个猜测。
   */
  #poissonRatio(element: AnalysisElement): number | undefined {
    const nu = element.props?.['nu']
    if (nu === undefined) return undefined
    if (typeof nu !== 'number' || !Number.isFinite(nu) || nu <= -1) {
      throw new Error(
        `单元 ${element.id} 的泊松比 nu=${describeValue(nu)} 非法：` +
          '必须是有限数且 > -1（G = E/(2(1+ν)) 必须为正；契约建议 (0, 0.5)）。' +
          '要使用 wasm 的兼容缺省 0.3，请删除该键。',
      )
    }
    return nu
  }

  /**
   * 单元的质量密度（kg/m³），用于自重。
   *
   * 缺省返回 `undefined`，让内核保持"密度 0 → 没有自重"；**不会**在这里猜一个
   * 密度——缺密度 + gravity ≠ 0 的组合已由派生层显式拒绝。这里只校验给出值合法。
   */
  #density(element: AnalysisElement): number | undefined {
    const density = element.props?.['density']
    if (density === undefined) return undefined
    if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0) {
      throw new Error(
        `单元 ${element.id} 的 density=${String(density)} 非法：质量密度必须是正数（kg/m³）；` +
          '非正/非有限值会让自重变成 0、反向或 NaN。',
      )
    }
    return density
  }

  /**
   * 施加约束：固定掩码 → `fixNode`、指定位移 → `setConstraint`、弹簧 → `addSpring`。
   *
   * ## 顺序与覆盖
   *
   * 先 `fixNode`（把掩码里的自由度约束到 0），再 `setConstraint`（把非零沉降
   * 写到同一自由度上）。内核 `setConstraint` **覆盖**旧值（不叠加），所以
   * "沉降落在 fixed 位上"是允许的：指定位移优先，文档校验也不拦这种组合。
   *
   * ## 路径差异（不静默忽略）
   *
   * - 节点弹簧：所有路径的内核装配都包含它（线性 / 模态 / 屈曲 / 时程 /
   *   P-Δ / 非线性 Newton / 弧长法，内核 `ffa6890`），一律原样传入；
   * - `'transient'`：内核瞬态以零初始构形积分，指定位移只被当作"固定 0"，
   *   非零 `settlement` 会静默丢失，必须显式失败；
   * - `'arc-length'`：指定位移不是单一参考荷载的倍数，内核没有它的位置，
   *   同样显式失败（见下方 ②）。
   *
   * ## 冲突
   *
   * 同一自由度既约束（`fixed` 位或非零沉降）又带非零弹簧 → 与内核同口径的物理
   * 矛盾。文档校验已在打开文档时拦截；这里再兜一层（`solve` 允许直接解 IR），
   * 给出比内核 `INVALID_MODEL` 更可操作的说明。
   */
  #applyRestraints(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    path: RestraintPath,
  ): void {
    for (const restraint of model.restraints ?? []) {
      const node = restraint.node
      const fixed = restraint.fixed
      const springs = restraint.springs
      const settlement = restraint.settlement

      const springAt = (dof: number): number => {
        const value = springs?.[dof]
        return value ?? 0
      }

      // ① 固定掩码 → fixNode。
      const comps: number[] = []
      for (let dof = 0; dof < model.dofs; dof++) {
        if (((fixed >> dof) & 1) === 1) comps.push(dof)
      }
      if (comps.length > 0) femrsModel.fixNode(node, comps)

      if (springs !== undefined) {
        if (!Array.isArray(springs) || springs.length !== model.dofs) {
          throw new Error(
            `结点 ${node} 的弹簧刚度必须是 ${model.dofs} 个数值（实际 ${describeValue(springs)}）；` +
              '长度必须与模型自由度一致——IR 的 Restraint.springs 是"每个自由度一个刚度"。',
          )
        }
      }

      // ② 指定位移 → setConstraint（非零分量才调用：0 等价于 fixNode，已由掩码处理）。
      if (settlement !== undefined) {
        if (!Array.isArray(settlement) || settlement.length !== model.dofs) {
          throw new Error(
            `结点 ${node} 的沉降 settlement 必须是 ${model.dofs} 个数值（实际 ${describeValue(settlement)}）；` +
              '长度必须与模型自由度一致。',
          )
        }
        for (let dof = 0; dof < model.dofs; dof++) {
          const value = settlement[dof]
          if (value === undefined || value === 0) continue
          if (!Number.isFinite(value)) {
            throw new Error(
              `结点 ${node} 自由度 ${dof} 的指定位移 ${describeValue(value)} 不是有限数：` +
                'NaN / Infinity 会让整条位移向量变成 NaN。',
            )
          }
          if (path === 'transient') {
            throw new Error(
              `结点 ${node} 的指定位移（dof ${dof} = ${String(value)}）无法在时程分析里施加：` +
                'femrs 的 solveTransient 以零初始构形积分，指定位移只被当作"该自由度固定"，' +
                '非零值会被静默丢掉。请改用线性静力/非线性静力分析沉降，' +
                '或把沉降折算成等效荷载后另行叠加。',
            )
          }
          if (path === 'arc-length') {
            throw new Error(
              `结点 ${node} 的指定位移（dof ${dof} = ${String(value)}）无法在弧长法分析里施加：` +
                'femrs 的 solveArcLength 要求"单一参考荷载向量比例加载"——载荷因子 λ 是未知量，' +
                '指定位移不是参考荷载的倍数，内核没有它的位置（直接报错）。' +
                '请把沉降折算成等效荷载并入参考工况的 forces；若确实需要位移控制，' +
                '请改用 nonlinear-static（它把指定位移与荷载一起走 λ 路径）。',
            )
          }
          // 沉降落在 fixed 位上是允许的：setConstraint 覆盖 fixNode 写入的 0。
          if (springAt(dof) !== 0) {
            throw new Error(
              `结点 ${node} 的自由度 ${dof} 同时有非零沉降（${String(value)}）与弹簧刚度` +
                `（${String(springAt(dof))}）：被强制的自由度再挂弹簧在物理上是矛盾的` +
                '（内核会报 INVALID_MODEL）。请二选一。',
            )
          }
          femrsModel.setConstraint(node, dof, value)
        }
      }

      // ③ 弹簧 → addSpring（0 = 不连接，逐分量跳过；内核约束冲突由上面的检查兜住）。
      if (springs !== undefined) {
        for (let dof = 0; dof < model.dofs; dof++) {
          const stiffness = springAt(dof)
          if (stiffness === 0) continue
          if (!Number.isFinite(stiffness) || stiffness < 0) {
            throw new Error(
              `结点 ${node} 自由度 ${dof} 的弹簧刚度 ${describeValue(stiffness)} 非法：` +
                '必须是有限非负数（N/m 或 N·m/rad）；负刚度会让结构自激失稳。',
            )
          }
          if (((fixed >> dof) & 1) === 1) {
            throw new Error(
              `结点 ${node} 的自由度 ${dof} 同时被固定（fixed 掩码）又挂了弹簧刚度` +
                `（k=${String(stiffness)}）：物理上矛盾（内核会报 INVALID_MODEL）。` +
                '请二选一。',
            )
          }
          femrsModel.addSpring(node, dof, stiffness)
        }
      }
    }
  }

  /**
   * 施加结点集中荷载、**非线性路径折算出的杆件死荷载**与单元温度荷载。
   *
   * 单元均布荷载不在这里——线性路径随单元在 {@link FemrsSolver.#buildGeometry}
   * 的那一次 `addFrame3D` 调用里传入；非线性路径因为共旋 / 塑性铰单元没有 udl
   * 入口，改由 `#buildGeometry` 折算成 `extraNodalLoads` 后在这里与 `forces`
   * **合并施加**。温度荷载则相反：`setElementTemperature` 要求单元**已经存在**，
   * 所以只能在几何建好之后调用（见 {@link FemrsSolver.#applyTemperatures}）。
   *
   * ## 为什么要先合并再 addLoad
   *
   * femrs 的 `addLoad` 是**覆盖**语义（`self.loads.insert((node, comp), value)`），
   * 不是累加。非线性折算会在共享结点上产生多条同一 (结点, 自由度) 的力，
   * 也会与工况自己的 `forces` 落到同一自由度：逐条 addLoad 只保留最后一条，
   * 荷载会**静默变少**（实测 4 单元悬臂的竖向反力从 400 变成 250）。
   * 所以本方法把 `forces` 与 `extraNodalLoads` 先按 (结点, 自由度) 求和，
   * 每个自由度只调一次 addLoad——这与内核线性装配 `f[d] += v` 的口径一致。
   *
   * 线性路径（`extraNodalLoads === undefined`）保持逐条 addLoad 的旧行为：
   * 派生层保证同一工况不会重复给同一 (结点, 自由度)，且不改变既有数值路径。
   */
  #applyLoads(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
    extraNodalLoads?: readonly NodalLoadContribution[],
  ): void {
    if (extraNodalLoads === undefined) {
      for (const force of loadCase.forces ?? []) {
        femrsModel.addLoad(force.node, force.dof, force.value)
      }
    } else {
      const aggregated = new Map<string, NodalLoadContribution>()
      const accumulate = (node: number, dof: number, value: number): void => {
        const key = `${node}:${dof}`
        const existing = aggregated.get(key)
        aggregated.set(
          key,
          existing === undefined
            ? { node, dof, value }
            : { node, dof, value: existing.value + value },
        )
      }
      for (const force of loadCase.forces ?? []) accumulate(force.node, force.dof, force.value)
      for (const load of extraNodalLoads) accumulate(load.node, load.dof, load.value)
      for (const load of aggregated.values()) {
        femrsModel.addLoad(load.node, load.dof, load.value)
      }
    }
    this.#applyTemperatures(femrsModel, model, loadCase)
  }

  /**
   * 单元温度荷载 → 内核 `setElementTemperature`（按单元类型分派）。
   *
   * ## 为什么在几何之后
   *
   * 内核入口要求单元已存在（`addFrame3D` / `addShell4` 之后），并且
   * `setElementTemperature` 是**覆盖**语义（含 α）。IR 校验已保证同一工况同一
   * 单元只有一条；这里不再合并，也不允许调用方靠"多调几次"去叠加温度。
   *
   * ## frame 梯度的截面高度
   *
   * 内核 `frame3d` 的自由曲率是 `κ0 = −α·ΔTg/h`：`h` 优先取
   * `setFrameSectionDepth(h)`，没给时按矩形等效 `h = sqrt(12·Iy/A)` 反算
   * ——后者只对矩形精确，H 型钢 / 箱形 / 圆管会把温度弯矩按 `h_eq/h_真实`
   * 算错。所以**有非零梯度时**必须把 IR 里的真实 `sectionDepth` 设给内核
   * （在 `addFrame3D` 之后、`setElementTemperature` 之前；内核按单元级状态保存）。
   * 均匀项 `ε0 = α·Δt` 与 `h` 无关，因此没有梯度时**不调用**该入口。
   *
   * 这个分支同时兜住两种"看起来像成功了"的退化，都显式失败：
   *  - 梯度非零但 `sectionDepth` 缺失 / 非法 → 不退回矩形等效；
   *  - 旧内核产物没有 `setFrameSectionDepth` → 不退回历史上那套
   *    `ΔTg·h_eq/h_真实` 缩放（两条路径长期并存必然漂移）。
   *
   * ## shell4
   *
   * 壳的梯度沿板厚，内核从 `addShell4(..., thickness, ...)` 取 `t`，不需要
   * 额外高度；直接传 ΔT 与 α，也不调用 `setFrameSectionDepth`。
   *
   * ## shell4-corotational：显式拒绝
   *
   * 共旋壳**没有**温度状态量：内核 `setShellTemperature` / `setElementTemperature`
   * 对共旋框架报 `NOT_IMPLEMENTED`（温度自由曲率在当前构形下的客观性未实现）。
   * 派生层与 IR 校验本应拦下，这里再兜一次并点名原因，绝不静默跳过。
   *
   * ## 旧内核产物
   *
   * 没有 `setElementTemperature` 时显式失败，不静默按"没有温度"算——
   * 那会让"加了温度"与"没加温度"结果完全一样。
   */
  #applyTemperatures(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  ): void {
    const temperatures: readonly ElementTemperature[] = loadCase.temperatureLoads ?? []
    if (temperatures.length === 0) return

    const setTemperature = femrsModel.setElementTemperature
    if (typeof setTemperature !== 'function') {
      throw new Error(
        'temperature-kernel-missing: 当前 femrs WASM 产物没有 `setElementTemperature` 入口，' +
          '无法施加温度荷载。请升级并重建 femrs 产物' +
          '（需要 `setElementTemperature(id, dtUniform, dtGradient, alpha)`）。' +
          '不会静默按"没有温度"求解——那会把零温度结果当成温度结果。',
      )
    }

    const elementById = new Map<number, AnalysisElement>()
    for (const element of model.elements) elementById.set(element.id, element)

    for (const thermal of temperatures) {
      const element = elementById.get(thermal.element)
      if (element === undefined) {
        // IR 校验本应拦下；`solve` 总会先跑校验，这里再兜一层说明是"表坏了"。
        throw new Error(
          `温度荷载引用了不存在的单元 ${thermal.element}：无法施加温度。` +
            '请检查派生结果 / IR 的 temperatureLoads。',
        )
      }

      if (element.type === SHELL4_ELEMENT_TYPE.id) {
        setTemperature.call(
          femrsModel,
          thermal.element,
          thermal.dtUniform,
          thermal.dtGradient ?? 0,
          thermal.alpha,
        )
        continue
      }

      if (element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id) {
        // 共旋壳**没有**温度入口（内核 setShellTemperature 对共旋框架报
        // NOT_IMPLEMENTED）。派生层与 IR 校验本应在出 IR / 求解前拦下；这里
        // 再兜一层，因为 `solve` 不是唯一的入口、IR 也可能来自外部拼装。
        throw new Error(
          `temperature-shell-corotational-unsupported: 单元 ${thermal.element} 是共旋壳` +
            `（${SHELL4_COROTATIONAL_ELEMENT_TYPE.id}），但**共旋壳不支持温度荷载**：` +
            '内核 setShellTemperature / setElementTemperature 对共旋框架显式报 NOT_IMPLEMENTED' +
            '（温度自由曲率在当前构形下的客观性未实现）。' +
            '请改用 linear 分析施加温度（板 / 墙会派生线性 shell4），或从该工况删除温度荷载。' +
            '不会静默按"没有温度"求解——那会把零温度结果当成温度结果。',
        )
      }

      if (element.type !== FRAME3D_ELEMENT_TYPE.id) {
        throw new Error(
          `temperature-element-unsupported: 单元 ${thermal.element}（${element.type}）没有温度入口；` +
            '内核只对 frame3d / 线性 shell4 实现温度荷载。请重新派生或从工况里删除温度。',
        )
      }

      const dtGradient = thermal.dtGradient ?? 0
      if (dtGradient !== 0) {
        const sectionDepth = thermal.sectionDepth
        if (
          sectionDepth === undefined ||
          typeof sectionDepth !== 'number' ||
          !Number.isFinite(sectionDepth) ||
          sectionDepth <= 0
        ) {
          throw new Error(
            `temperature-section-depth-missing: 单元 ${thermal.element}（frame3d）有温度梯度` +
              `ΔT=${String(dtGradient)} K，但 sectionDepth=${String(sectionDepth)} 非法/缺失；` +
              '温度梯度需要截面高度。IR 校验本应拦下；请重新派生（从 properties.h 或形状参数取高度）。',
          )
        }
        // 旧内核产物可能已有温度入口却没有截面高度入口（两个 API 不是同一次加的）。
        // 这时**不能**退回 ΔTg 缩放：那会让同一物理模型长期存在两条数学等价、
        // 数值上却可能漂移的路径，且缩放后的 ΔTg 不再是物理输入。
        const setSectionDepth = femrsModel.setFrameSectionDepth
        if (typeof setSectionDepth !== 'function') {
          throw new Error(
            'temperature-kernel-missing: 当前 femrs WASM 产物没有 `setFrameSectionDepth` 入口，' +
              '无法给温度梯度设置真实截面高度。请升级并重建 femrs 产物' +
              '（需要 `setFrameSectionDepth(id, depth)` 与 `setElementTemperature(...)`）。' +
              '不会退回按 h_eq/h_真实 缩放 ΔTg：两条路径长期并存必然漂移。',
          )
        }
        // 真实截面高度 → 内核按 κ0 = −α·ΔTg/h_真实 算自由曲率；ΔTg 原样传，
        // 均匀项（dtUniform）本来就与 h 无关，不需要也不应该缩放。
        setSectionDepth.call(femrsModel, thermal.element, sectionDepth)
      }

      setTemperature.call(femrsModel, thermal.element, thermal.dtUniform, dtGradient, thermal.alpha)
    }
  }

  /**
   * 线性叠加：由各工况结果按系数合成组合结果。
   *
   * ## 哪些量叠加、哪些不叠加
   *
   * 叠加原理只对"与荷载成线性关系的量"成立：
   *
   *  - ✅ `displacements`：逐分量按系数累加；
   *  - ✅ `reactions`：支座反力是位移的线性函数，逐分量累加；
   *  - ✅ `springForces`：`springForces = k·u`，同样是位移的线性函数；
   *  - ✅ `localEndForces`：线性静力下端力同样是位移的线性函数，逐分量累加；
   *  - ❌ `mass`：**模型的固有属性**（材料密度 × 体积），与荷载、组合系数无关。
   *    组合结果取任一来源的 `mass`（同一模型各工况必须逐位相同），**绝不**
   *    `Σ 系数 × mass`——门式刚架「1.2 恒载 + 1.4 风载」曾因此报出
   *    2.6 × 5900 kg 的假质量。各来源不一致 → 显式失败；全缺 → 组合也不给；
   *    部分缺 → 显式失败（无法确认同属一个模型）；
   *  - ❌ `globalEndForces`：几何非线性参考工况的端力，不属于可叠加的线性结果，
   *    本函数**根本不读**它——组合结果不会凭空多出一份非线性端力；
   *  - ❌ `localEndForcesOmission`：它是**组合过程产出的标记**，不是可叠加的
   *    物理量；由本函数按"哪些来源缺端力"重新生成。
   *
   * 质量一致性用**逐位**比较（见 {@link assertSameMass}）：同一模型的集中质量
   * 由同一组输入算出，任何数值差异都说明来源不是同一模型/同一次求解；
   * 引入容差只会把"不同模型"的差异当成可接受漂移。
   *
   * ## 端力的额外规矩
   *
   *  - 某个来源工况**没有端力**（旧求解器、替身、或早于端力导出的缓存）时，
   *    **整条组合都不给端力**，并留下 {@link CaseResult.localEndForcesOmission}。
   *    缺端力按 0 叠加会得到"部分真实 + 部分为零"的假端力：它看起来是一条完整的
   *    组合端力，实际把"没算"写成了"内力为零"——这是最容易被当真的一类静默错误。
   *  - 各来源的 `offsets` / `elementIds` 必须逐项一致（同一模型的各工况本来就该一致）。
   *    不一致时显式失败，不按下标硬加：那会把不同单元的端力加到一起。
   */
  #superpose(
    cases: Readonly<Record<string, CaseResult>>,
    factors: Readonly<Record<string, number>>,
    combinationName: string,
  ): CaseResult | undefined {
    const entries = Object.entries(factors)
    if (entries.length === 0) return undefined

    let displacements: Float64Array | undefined
    let reactions: Float64Array | undefined
    // 质量**不叠加**：只保留首个有质量的来源作基准，其余来源逐位核对（见函数头）。
    // 用对象而不是两个平行变量，是为了在收窄分支里直接拿到 caseName 与数组，
    // 不必对 `caseName | undefined` 做类型断言。
    let massReference: { readonly caseName: string; readonly values: Float64Array } | undefined
    const massMissingCases: string[] = []
    let springForces: Float64Array | undefined
    let springForcesMissing = false
    let endForceValues: Float64Array | undefined
    let endForceOffsets: Uint32Array | undefined
    let endForceElementIds: Uint32Array | undefined
    let endForceBases: readonly ElementEndForceBasis[] | undefined
    let endForceTypes: readonly string[] | undefined
    const endForceMissingCases: string[] = []

    for (const [caseName, factor] of entries) {
      const source = cases[caseName]
      if (!source) {
        throw new Error(`组合引用了未求解的工况 ${caseName}`)
      }
      displacements = accumulate(displacements, source.displacements, factor)
      reactions = accumulate(reactions, source.reactions, factor)
      // 质量是模型固有属性，与组合系数无关：**不做 accumulate**。
      // 取首个来源作基准并复制一份（组合结果不与来源共享缓冲区），
      // 其余来源逐位核对；不一致时显式失败，绝不"取第一个/最后一个"凑合。
      if (source.mass === undefined) {
        massMissingCases.push(caseName)
      } else if (massReference === undefined) {
        massReference = { caseName, values: source.mass.slice() }
      } else {
        assertSameMass(combinationName, caseName, massReference, source.mass)
      }
      // 弹簧反力同样是位移的线性函数（springForces = k·u），可按组合系数叠加。
      // 但**缺字段不按 0 叠加**：那会把"该工况没导出弹簧反力"写成"弹簧力为零"。
      if (source.springForces === undefined) springForcesMissing = true
      else springForces = accumulate(springForces, source.springForces, factor)

      const sourceEndForces = source.localEndForces
      if (sourceEndForces === undefined) {
        endForceMissingCases.push(caseName)
        continue
      }
      if (
        endForceValues === undefined ||
        endForceOffsets === undefined ||
        endForceElementIds === undefined ||
        endForceBases === undefined ||
        endForceTypes === undefined
      ) {
        endForceOffsets = sourceEndForces.offsets
        endForceElementIds = sourceEndForces.elementIds
        // 口径/类型只取决于模型与单元类型，各工况必然相同；从首个来源原样带出，
        // 后续来源由 assertSameEndForceLayout 逐项核对，绝不"顺手取后者"。
        endForceBases = sourceEndForces.bases
        endForceTypes = sourceEndForces.types
        endForceValues = sourceEndForces.values.map((value) => value * factor)
        continue
      }
      assertSameEndForceLayout(combinationName, caseName, {
        offsets: endForceOffsets,
        elementIds: endForceElementIds,
        values: endForceValues,
        bases: endForceBases,
        types: endForceTypes,
      }, sourceEndForces)
      for (let i = 0; i < endForceValues.length; i++) {
        // 两端数组长度已由 assertSameEndForceLayout 逐项确认一致；
        // `!` 只为把 noUncheckedIndexedAccess 下的 `number | undefined` 收窄。
        endForceValues[i]! += sourceEndForces.values[i]! * factor
      }
    }

    // 部分来源有质量、部分没有：不能拿有值的那一份凑成组合质量（无法确认
    // 它们同属一个模型），也不补 0。同一求解器对同一模型的所有工况要么都导出
    // 质量、要么都不导出；混合只说明来源/求解器不一致，显式失败。
    if (massReference !== undefined && massMissingCases.length > 0) {
      throw new Error(
        `组合「${combinationName}」的质量来源不一致：工况「` +
          `${massMissingCases.join('」「')}」没有 mass，而「${massReference.caseName}」有。` +
          '质量是模型固有属性，同一模型的各工况必须**一致地**导出（要么都有、要么都没有）；' +
          '只有部分来源有质量时，无法确认组合的质量与其余来源同属一个模型。' +
          '不会拿有值的那一份凑成组合质量，也不会补 0。' +
          '请用统一导出 mass 的求解器重算这些工况，或只查看单工况结果。',
      )
    }

    const result: CaseResult = {}
    if (displacements) Object.assign(result, { displacements })
    if (reactions) Object.assign(result, { reactions })
    // 全缺 mass 时 massReference 仍是 undefined → 组合也不给 mass（不补 0）。
    if (massReference !== undefined) Object.assign(result, { mass: massReference.values })
    // 任一来源缺弹簧反力就不给组合的：部分真实 + 部分为零的"弹簧反力"比缺省更危险。
    if (springForces && !springForcesMissing) Object.assign(result, { springForces })

    if (endForceMissingCases.length > 0) {
      const omission: LocalEndForcesOmission = {
        reason:
          `组合「${combinationName}」的端力被整条跳过：工况「` +
          `${endForceMissingCases.join('」「')}」没有端力（求解器未返回）。` +
          '缺端力不能按 0 参与叠加——那会把“没算”写成“内力为零”，' +
          '再被当成一条完整的组合端力使用。请用提供端力的求解器重算这些工况，' +
          '或只单独查看有端力的工况结果。',
        sourceCases: endForceMissingCases,
      }
      Object.assign(result, { localEndForcesOmission: omission })
    } else if (
      endForceValues &&
      endForceOffsets &&
      endForceElementIds &&
      endForceBases &&
      endForceTypes
    ) {
      Object.assign(result, {
        localEndForces: {
          values: endForceValues,
          offsets: endForceOffsets,
          elementIds: endForceElementIds,
          bases: endForceBases,
          types: endForceTypes,
        },
      })
    }

    return result
  }

  async #load(): Promise<FemrsModule> {
    this.#module ??= await this.#options.load()
    return this.#module
  }
}

/**
 * 一个单元在本工况下的局部横向**分布**荷载（N/m），按两端给集度。
 *
 * 约定与 IR 一致：`y1/z1` 是 **i 端**（`nodes[0]`）集度、`y2/z2` 是 **j 端**
 * （`nodes[1]`）集度，中间线性变化。`y1 === y2`（且 `z1 === z2`）就是均布荷载，
 * 走 `addFrame3D` 的 `udlY/udlZ` 入口（与改造前逐位一致）；任一端不同则必须
 * 在单元加入模型后调用 `setFrameLoad` 设置该方向的梯形荷载。
 */
interface ElementDistributedLoad {
  y1: number
  y2: number
  z1: number
  z2: number
}

/**
 * 一根杆件的分布荷载按**参考构形**折算出的死荷载节点力（12 元量 = 两端 × 6）。
 *
 * `local` 与内核 `Frame3D::local_consistent_load` 同口径（局部 x/y/z），
 * `global` 是把它用参考构形的局部轴 `[e1, e2, e3]` 转到全局后的结果。
 *
 * 为什么同时留两份：
 *  - `global` 用于 `addLoad` 施加（核内核只认全局自由度）与共旋梁柱的端力修正
 *    （它的端力是**全局节点分量**）；
 *  - `local` 用于集中塑性铰的端力修正（它的端力是**局部** 12 元组）。
 * 两者是同一份力的两种表达，不是两次计算：`global` 由 `local` 变换而来。
 */
interface FrameDeadLoad {
  readonly local: readonly number[]
  readonly global: readonly number[]
}

/**
 * 分布荷载 → **参考构形上的 Hermite 一致节点荷载**（局部 12 元量）。
 *
 * 与内核 `Frame3D::local_consistent_load` **逐项相同**（均布分支也逐位一致）：
 *  - 局部 y（绕 z 弯曲，`rz = dv/ds`）：`f[1]=v1, f[5]=t1, f[7]=v2, f[11]=t2`；
 *  - 局部 z（绕 y 弯曲，`ry = −dw/ds`）：`f[2]=w1, f[4]=−a1, f[8]=w2, f[10]=−a2`；
 *  - 轴向 qx 不在这里：`frame3d` / 共旋单元都只声明了 y/z 两个横向分量
 *    （`supportedLoadComponents: [1, 2]`），qx 由 IR 校验机械拒绝。
 *
 * ## 为什么用"参考构形一次算好"的死荷载
 *
 * 共旋梁柱 / 集中塑性铰在内核里**没有 udl 入口**（`addFrame3DCorotational` /
 * `addFrame3DPlastic` 对非零 udl 报 `NOT_IMPLEMENTED`），内核错误信息推荐的做法
 * 就是"用 addLoad 施加等效节点力（两端剪力 + 端弯矩）"。
 * 折算发生在**参考构形**（参考长度、参考局部轴），与增量步 / 当前变形无关：
 * 这正是"死荷载"（dead load）的定义，与共旋单元"构件随变形转动、荷载不随动"
 * 的口径一致。因此在弧长法里它是参考荷载 `F_ref` 的一部分，随 λ 缩放。
 *
 * ## 边界
 *
 * `element.nodes` 必须恰好两个、坐标必须存在；长度非正说明模型已坏，
 * 显式失败而不是算出 NaN 荷载（NaN 会让整个残差变成 NaN，并且求解器未必报错）。
 */
function frameDeadLoadOf(
  element: AnalysisElement,
  p1: Vector3,
  p2: Vector3,
  distributed: ElementDistributedLoad,
): FrameDeadLoad {
  const length = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2])
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(
      `单元 ${element.id} 的长度 ${String(length)} 非法：无法把分布荷载折算成节点力。`,
    )
  }
  const local = new Array<number>(12).fill(0)
  // 局部 y：绕 z 弯曲（rz = dv/ds）
  const [v1, t1, v2, t2] = trapezoidHermite(distributed.y1, distributed.y2, length)
  local[1] = v1
  local[5] = t1
  local[7] = v2
  local[11] = t2
  // 局部 z：绕 y 弯曲（ry = −dw/ds），两个力矩分量取反
  const [w1, a1, w2, a2] = trapezoidHermite(distributed.z1, distributed.z2, length)
  local[2] = w1
  local[4] = -a1
  local[8] = w2
  local[10] = -a2

  const { e1, e2, e3 } = frameAxes(p1, p2)
  // v_global = Rᵀ·v_local（R 的行 = e1/e2/e3）。平动与转动 4 个 3 元块用同一个 R：
  // 小转动向量同样按矢量变换。
  const global = new Array<number>(12).fill(0)
  for (let block = 0; block < 4; block++) {
    const base = block * 3
    const t0 = local[base]!
    const t1Local = local[base + 1]!
    const t2Local = local[base + 2]!
    for (let axis = 0; axis < 3; axis++) {
      global[base + axis] = e1[axis]! * t0 + e2[axis]! * t1Local + e3[axis]! * t2Local
    }
  }
  return { local, global }
}

/**
 * 两端集度 `q1`（s=0）/ `q2`（s=L）→ Hermite 一致节点荷载
 * `(f_v1, f_θ1, f_v2, f_θ2)`（`θ = dv/ds`，不是 `ry`）。
 *
 * 闭式与内核 `Frame3D::trapezoid_hermite` 逐项相同；`q1 == q2` 走均布分支
 * （`qL/2`、`±qL²/12`）——与 `addFrame3D` 的 udl 路径**逐位一致**，
 * 而不是用梯形闭式在代数上相等、浮点上略有舍入差的写法。
 */
function trapezoidHermite(
  q1: number,
  q2: number,
  length: number,
): [number, number, number, number] {
  if (q1 === q2) {
    return [
      (q1 * length) / 2,
      (q1 * length * length) / 12,
      (q1 * length) / 2,
      (-q1 * length * length) / 12,
    ]
  }
  return [
    (length * (7 * q1 + 3 * q2)) / 20,
    (length * length * (3 * q1 + 2 * q2)) / 60,
    (length * (3 * q1 + 7 * q2)) / 20,
    (-length * length * (2 * q1 + 3 * q2)) / 60,
  ]
}

/** 一条待施加的结点集中荷载（非线性路径里由单元死荷载折算而来）。 */
interface NodalLoadContribution {
  readonly node: number
  readonly dof: number
  readonly value: number
}

/**
 * 把逐单元的固端力摊平成**结点集中荷载**（同一 (结点, 自由度) 的多条由
 * `#applyLoads` 统一累加）。
 *
 * `frame3d` 的局部横向荷载只有 y/z，但转动分量（端弯矩）同样要施加——少了它们
 * 跨内弯矩会按 `~1/n²` 偏小，正是"半半集中"与"一致节点荷载"的差别。
 *
 * ⚠️ 必须**先累加再调 `addLoad`**：femrs 的 `addLoad` 是
 * `self.loads.insert((node, comp), value)`——**覆盖**语义，不是累加。
 * 相邻单元在共享结点上的贡献若逐条 addLoad，只会保留最后一条（内核实测：
 * 4 单元悬臂的竖向反力会从 400 变成 250，且不报错）。累加由 `#applyLoads` 做。
 */
function nodalLoadsOfFrameDeadLoads(
  model: AnalysisModel,
  deadLoads: ReadonlyMap<number, FrameDeadLoad>,
): readonly NodalLoadContribution[] {
  if (deadLoads.size === 0) return []
  const byElementId = new Map<number, AnalysisElement>()
  for (const element of model.elements) byElementId.set(element.id, element)
  const nodalLoads: NodalLoadContribution[] = []
  for (const [elementId, deadLoad] of deadLoads) {
    const element = byElementId.get(elementId)
    if (element === undefined) continue
    const [n1, n2] = element.nodes
    if (n1 === undefined || n2 === undefined) {
      throw new Error(
        `单元 ${elementId} 的结点不足 2 个，无法把折算出的固端力施加到结点上；` +
          'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
      )
    }
    for (let dof = 0; dof < 6; dof++) {
      const atI = deadLoad.global[dof]!
      if (atI !== 0) nodalLoads.push({ node: n1, dof, value: atI })
      const atJ = deadLoad.global[dof + 6]!
      if (atJ !== 0) nodalLoads.push({ node: n2, dof, value: atJ })
    }
  }
  return nodalLoads
}

/**
 * 把参考构形的固端力按**载荷因子**缩放，供端力恢复扣减。
 *
 * 非线性静力末态 λ = 1（`loadFactor`）；弧长法末态 λ 是路径最后一个点的值，
 * 折算出的节点力随 λ 进了参考荷载，所以端力里也要扣 `λ·f_equiv`，否则中间/末态
 * 的端力会残留 `(1−λ)` 份假内力。空 Map 或 λ = 0 时返回 `undefined`（无需修正）。
 */
function scaleFrameDeadLoads(
  deadLoads: ReadonlyMap<number, FrameDeadLoad>,
  loadFactor: number,
): ReadonlyMap<number, FrameDeadLoad> | undefined {
  if (deadLoads.size === 0) return undefined
  if (!Number.isFinite(loadFactor)) {
    throw new Error(
      `载荷因子 ${String(loadFactor)} 不是有限数：无法按 λ 扣减折算出单元荷载的固端力。` +
        '端力会因此残留假弯矩/剪力，拒绝静默跳过修正。',
    )
  }
  if (loadFactor === 0) return undefined
  const scaled = new Map<number, FrameDeadLoad>()
  for (const [elementId, deadLoad] of deadLoads) {
    scaled.set(elementId, {
      local: deadLoad.local.map((value) => value * loadFactor),
      global: deadLoad.global.map((value) => value * loadFactor),
    })
  }
  return scaled
}

/** 空工况表：null 原型（与静力路径一致，防止 `__proto__` 工况名改写原型）。 */
function emptyCases(): Record<string, CaseResult> {
  return Object.create(null) as Record<string, CaseResult>
}

/**
 * 内核模态结果 → 分析层契约。
 *
 * `Array.from` 把 `Float64Array` 转成普通数组、把 `js_sys::Array` 转成数组；
 * 不做逐振型深拷贝：振型很大，且结果层只读（`ModalOutcome.modes` 是只读数组）。
 * `converged === true` 而不是布尔强转：缺失该字段的旧产物按"未收敛"对待，
 * 不能把 undefined 说成"收敛"。
 */
function modalOutcomeOf(result: FemrsModalResult): ModalOutcome {
  const participation = modalParticipationOf(result)
  return {
    frequencies: Array.from(result.frequencies),
    eigenvalues: Array.from(result.eigenvalues),
    modes: Array.from(result.modes),
    converged: result.converged === true,
    ...(participation === undefined ? {} : { participation }),
    // 人读口径的"逐阶参与比"由 **同一份** 原始数据归一化得到：
    // 在结果层再累加一遍前缀和必然与内核的 cumulativeRatios 漂移。
    ...(participation === undefined
      ? {}
      : {
          massParticipation: [0, 1, 2].map((dir) => {
            const ratios: number[] = []
            for (let mode = 0; mode < participation.numModes; mode++) {
              const total = participation.totalMass[dir] ?? 0
              const effective = participation.effectiveMass[mode * participation.numDirs + dir] ?? 0
              ratios.push(total > 0 ? effective / total : 0)
            }
            // `dir` 来自 [0,1,2].map，取值被同一处常量限定；断言只为让类型与
            // `direction: 0 | 1 | 2` 对齐（运行期不可能出现别的值）。
            return { direction: dir as 0 | 1 | 2, ratios }
          }),
        }),
  }
}

/**
 * 内核参与系数 → 分析层契约；**拷贝**每个数组。
 *
 * 内核的 getter 可能返回 wasm 线性内存上的视图：内核后续调用会覆盖那块内存，
 * 缓存/转移到其它 worker 后视图会读到垃圾。结果是要跨层传输的数据，必须拷贝。
 * 缺失（旧内核）时返回 `undefined`——缺省 = 内核没给，不是"全为 0"。
 */
function modalParticipationOf(result: FemrsModalResult): ModalParticipation | undefined {
  const raw = result.participation
  if (raw === undefined || raw === null) return undefined
  return {
    factors: Float64Array.from(raw.factors),
    effectiveMass: Float64Array.from(raw.effectiveMass),
    cumulativeRatio: Float64Array.from(raw.cumulativeRatio),
    cumulativeRatios: Float64Array.from(raw.cumulativeRatios),
    totalMass: Float64Array.from(raw.totalMass),
    numModes: raw.numModes,
    numDirs: raw.numDirs,
  }
}

/** 内核屈曲结果 → 分析层契约（因子升序，只含正值，内核保证）。 */
function bucklingOutcomeOf(result: FemrsBucklingResult): BucklingOutcome {
  return {
    factors: Array.from(result.factors),
    modes: Array.from(result.modes),
  }
}

/**
 * 内核瞬态结果 → 分析层契约的 {@link TimeHistoryOutcome}。
 *
 * 做三件事：
 *  1. **形状校验**：历史长度必须是 `steps + 1`，每一步长度必须是总自由度数。
 *     长度不符说明绑定层/替身模块与请求不一致，继续算只会让后处理按错位下标
 *     读出别人的位移；
 *  2. **有限性校验**：历史里出现 NaN / Infinity 时显式失败。负阻尼、零质量、
 *     非法截面都可能让内核"算出"一条 NaN 历史而不报错——那比报错危险得多；
 *  3. **峰值**：逐自由度取绝对值最大的那一步，保留**带符号**的位移值与时刻
 *     （绝对值无法说明往哪边变形）。
 *
 * ⚠️ 不导出 `energy`：内核只给每一步的**总**能量，不拆分动能/应变能、
 * 也没有阻尼耗散项，JS 侧没有 M/K 矩阵可自行拆分。按"缺省 = 求解器没有给出"处理。
 */
function timeHistoryOutcomeOf(
  result: FemrsTransientResult,
  parameters: { readonly dt: number; readonly steps: number },
  dofs: number,
  nodeCount: number,
): TimeHistoryOutcome {
  const nDofs = dofs * nodeCount
  const expectedSteps = parameters.steps + 1
  const times = Array.from(result.time)
  if (times.length !== expectedSteps) {
    throw new Error(
      `femrs 时程结果的时刻数组长度 ${times.length} 与请求不符：` +
        `dt=${parameters.dt}、steps=${parameters.steps} 时应为 ${expectedSteps}（含 t=0）。`,
    )
  }
  const displacements = timeHistoryHistoryOf(result.displacements, 'displacements', expectedSteps, nDofs)
  const velocities = timeHistoryHistoryOf(result.velocities, 'velocities', expectedSteps, nDofs)
  const accelerations = timeHistoryHistoryOf(
    result.accelerations,
    'accelerations',
    expectedSteps,
    nDofs,
  )
  if (displacements === undefined) {
    throw new Error('femrs 时程结果没有 displacements：时程结果必须有位移历史，不能缺省。')
  }

  const peak: { dof: number; value: number; time: number }[] = []
  for (let dofIndex = 0; dofIndex < nDofs; dofIndex++) {
    peak.push({ dof: dofIndex, value: 0, time: times[0] ?? 0 })
  }
  for (let step = 0; step < displacements.length; step++) {
    const values = displacements[step]
    if (values === undefined) continue
    const time = times[step] ?? 0
    for (let dofIndex = 0; dofIndex < nDofs; dofIndex++) {
      const value = values[dofIndex] ?? 0
      if (!Number.isFinite(value)) {
        throw new Error(
          `femrs 时程结果的位移在 step=${step}（t=${time} s）dof=${dofIndex} 处不是有限数` +
            `（${String(value)}）：积分发散或输入非法（质量/刚度/时程参数）。` +
            '结果不可用，不会把它当成"位移很小"继续后处理。',
        )
      }
      const current = peak[dofIndex]
      if (current === undefined) continue
      if (Math.abs(value) > Math.abs(current.value)) {
        peak[dofIndex] = { dof: dofIndex, value, time }
      }
    }
  }

  return {
    dt: parameters.dt,
    steps: parameters.steps,
    times,
    displacements,
    ...(velocities === undefined ? {} : { velocities }),
    ...(accelerations === undefined ? {} : { accelerations }),
    peak,
  }
}

/**
 * 把一条历程（`displacements` / `velocities` / `accelerations`）转成数组并校验长度。
 *
 * 返回 `undefined` 表示内核没有导出该历程（可选字段）；缺省不等于"全为 0"。
 */
function timeHistoryHistoryOf(
  raw: readonly Float64Array[] | undefined,
  name: string,
  expectedSteps: number,
  nDofs: number,
): readonly Float64Array[] | undefined {
  if (raw === undefined || raw === null) return undefined
  const history = Array.from(raw)
  if (history.length !== expectedSteps) {
    throw new Error(
      `femrs 时程结果的 ${name} 条数 ${history.length} 与请求不符：应为 ${expectedSteps}（含 t=0）。`,
    )
  }
  for (let step = 0; step < history.length; step++) {
    const values = history[step]
    if (values === undefined || values.length !== nDofs) {
      throw new Error(
        `femrs 时程结果的 ${name}[${step}] 长度 ${String(values?.length)} 与模型总自由度 ` +
          `${nDofs} 不符：无法把分量对应到结点/自由度。`,
      )
    }
  }
  return history
}

/**
 * 内核非线性结果 → 分析层契约的 {@link NonlinearOutcome}。
 *
 * 做三件事：
 *  1. **形状校验**：CSR 残差偏移必须是「步数 + 1」、每步迭代数个数必须等于步数；
 *     长度不符说明绑定层/替身与请求不一致，继续后处理会按错位下标读出**别的步**的残差；
 *  2. **原样保留数值**：不把非有限残差折成 0，也不因 `converged=false` 丢结果——
 *     发散时的残差序列正是诊断"为什么没收敛"的唯一线索。是否把不收敛当失败
 *     由编排层决定（工作台 `run()` 会抛错），求解器只如实返回；
 *  3. **稳定性诊断按"缺省 = 未知"透传**：`negativePivots` /
 *     `instabilityDetected` / `snapThroughSuspected` / `warning` 在旧内核产物里
 *     **不存在**时保持缺省，绝不能补成 `false` / 空数组——那会把"没诊断"伪装成
 *     "已诊断且稳定"，正是本任务要消灭的静默错误。
 */
function nonlinearOutcomeOf(result: FemrsNonlinearResult): NonlinearOutcome {
  const steps = result.steps
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error(
      `femrs 非线性结果的成功增量步数 steps=${String(steps)} 非法：应为 ≥ 1 的整数。`,
    )
  }
  const stepIterations = Array.from(result.stepIterations)
  if (stepIterations.length !== steps) {
    throw new Error(
      `femrs 非线性结果的 stepIterations 长度 ${stepIterations.length} 与步数 ${steps} 不符：` +
        '每步必须有且只有一个迭代次数。',
    )
  }
  const offsets = result.residualOffsets
  // ── "没有自由自由度"的退化形状（内核提前返回路径）───────────────────
  // 当模型**全部**自由度都被约束 / 指定位移（例如整板刚体旋转的客观性检验：
  // 24 个 DOF 全部按刚体构型指定）时，内核 `solve_nonlinear` 走一条提前返回：
  // `steps = 1`、`step_iterations = [0]`、`residual_history = []`（一步也没有
  // Newton 迭代），因此 CSR 偏移只有 `[0]` 一个元素，**不是** `steps + 1 = 2`。
  // 这是内核输出的真实形状，不是坏数据；诊断数组必须如实透出为空，
  // 不能伪造成 `[0, 0]`，更不能因此把一条合法结果判成"结果表坏了"。
  const allPrescribed =
    steps === 1 &&
    stepIterations.length === 1 &&
    stepIterations[0] === 0 &&
    result.residualHistory.length === 0 &&
    offsets.length === 1 &&
    offsets[0] === 0
  if (offsets.length !== steps + 1 && !allPrescribed) {
    throw new Error(
      `femrs 非线性结果的残差偏移长度 ${offsets.length} 与步数 ${steps} 不符：` +
        'CSR 偏移长度必须是「步数 + 1」。',
    )
  }
  if (offsets[0] !== 0) {
    throw new Error(`femrs 非线性结果的残差偏移首元素为 ${String(offsets[0])}，应恒为 0。`)
  }
  if (!allPrescribed && offsets[steps] !== result.residualHistory.length) {
    throw new Error(
      `femrs 非线性结果的残差数组长度 ${result.residualHistory.length} 与偏移末元素 ` +
        `${String(offsets[steps])} 不符：会有步读不到残差或尾部多余数据。`,
    )
  }

  // 退化路径的"每步残差序列"就是「一步、零个残差」（`stepIterations = [0]` 的
  // 对应物）；正常路径按 CSR 逐段切开。
  const residualHistory: number[][] = []
  if (allPrescribed) {
    residualHistory.push([])
  } else {
    for (let step = 0; step < steps; step++) {
      // offsets.length === steps + 1 已确认，两次下标都在界内；
      // `!` 只为收窄 noUncheckedIndexedAccess。
      const start = offsets[step]!
      const end = offsets[step + 1]!
      if (start > end || end > result.residualHistory.length) {
        throw new Error(
          `femrs 非线性结果的残差偏移在第 ${step} 步不自洽：${start} → ${end}。`,
        )
      }
      residualHistory.push(Array.from(result.residualHistory.slice(start, end)))
    }
  }

  // ── 稳定性诊断：存在才透传，缺省保持"未知" ──────────────────────
  // 旧内核（稳定性诊断加入之前）没有这四个字段。这里绝不能补
  // `false` / 全 0：那会把"没做诊断"伪装成"诊断过且稳定"，而载荷控制下
  // 越过极限点恰恰会收敛到跳跃后的分支（本任务的起因）。
  let negativePivots: number[] | undefined
  if (result.negativePivots !== undefined && !allPrescribed) {
    negativePivots = Array.from(result.negativePivots)
    if (negativePivots.length !== steps) {
      throw new Error(
        `femrs 非线性结果的 negativePivots 长度 ${negativePivots.length} 与步数 ${steps} 不符：` +
          '负主元数按增量步一一对应，长度不符就无法用步号定位失稳发生在哪一步。',
      )
    }
  }
  assertOptionalBoolean('instabilityDetected', result.instabilityDetected)
  assertOptionalBoolean('snapThroughSuspected', result.snapThroughSuspected)
  if (result.warning !== undefined && typeof result.warning !== 'string') {
    throw new Error(
      `femrs 非线性结果的 warning 不是字符串（${typeof result.warning}）：` +
        '稳定性警告是给人读的文案，类型不符说明绑定层/替身已损坏。',
    )
  }

  return {
    // 报告**实际完成**的增量步数（折半重试时会多于请求值），与下面两个数组同长。
    loadSteps: steps,
    iterations: result.iterations,
    // 显式比较 true：缺字段的旧产物按"未收敛"对待，不能把 undefined 说成收敛。
    converged: result.converged === true,
    loadFactor: result.loadFactor,
    residualHistory,
    stepIterations,
    displacements: result.displacements,
    reactions: result.reactions,
    // 四个稳定性字段都用条件展开：缺省 ≠ false / 全 0（见上方注释）。
    ...(negativePivots === undefined ? {} : { negativePivots }),
    ...(result.instabilityDetected === undefined
      ? {}
      : { instabilityDetected: result.instabilityDetected }),
    ...(result.snapThroughSuspected === undefined
      ? {}
      : { snapThroughSuspected: result.snapThroughSuspected }),
    ...(result.warning === undefined ? {} : { instabilityWarning: result.warning }),
  }
}

/**
 * 内核弧长结果 → 分析层契约的 {@link ArcLengthOutcome}。
 *
 * 做三件事：
 *  1. **形状校验**：`pointCount === steps + 1`、`loadFactors` / `displacementNorms`
 *     长度都等于 `pointCount`。不一致时显式失败——否则会把别的路径点的 λ 与
 *     这个点的位移范数配成一对，画出一条不存在的 P–u 曲线；
 *  2. **有限性校验**：任一路径点的 λ / 范数出现 NaN / Infinity 时显式失败。
 *     NaN 的 λ 在内核里意味着平衡方程已经失效，不能当成"普通数值"交给上层；
 *  3. **极限点下标必须在路径范围内**。越界说明绑定层/替身损坏，不能静默丢掉
 *     （那会把"跨过了极限点"报告成"没有极限点"）。
 *
 * `path` 只投影 `{ loadFactor, displacementNorm }`：完整位移路径
 * （`pointCount × ndof`）不跨层传输，末态位移单独放在 `finalDisplacements`。
 */
function arcLengthOutcomeOf(result: FemrsArcLengthResult): ArcLengthOutcome {
  const steps = result.steps
  if (!Number.isInteger(steps) || steps < 0) {
    throw new Error(
      `femrs 弧长法结果的步数 steps=${String(steps)} 非法：应为 ≥ 0 的整数` +
        '（第一步就折半重试失败时可以是 0，此时路径只剩 λ=0 的初始点）。',
    )
  }
  const pointCount = result.pointCount
  if (!Number.isInteger(pointCount) || pointCount !== steps + 1) {
    throw new Error(
      `femrs 弧长法结果的路径点数 pointCount=${String(pointCount)} 与步数 ${String(steps)} 不符：` +
        '内核约定 `pointCount === steps + 1`（含未变形初始点）。',
    )
  }
  if (result.loadFactors.length !== pointCount) {
    throw new Error(
      `femrs 弧长法结果的 loadFactors 长度 ${result.loadFactors.length} 与路径点数 ` +
        `${pointCount} 不符：每个路径点必须有且只有一个载荷因子。`,
    )
  }
  if (result.displacementNorms.length !== pointCount) {
    throw new Error(
      `femrs 弧长法结果的 displacementNorms 长度 ${result.displacementNorms.length} 与路径点数 ` +
        `${pointCount} 不符：每个路径点必须有且只有一个位移范数。`,
    )
  }

  const path: { loadFactor: number; displacementNorm: number }[] = []
  for (let index = 0; index < pointCount; index++) {
    // 长度已在上面逐项确认，两次下标都在界内；显式判空只为收窄
    // noUncheckedIndexedAccess，不用非空断言掩盖"长度校验可能漂移"。
    const loadFactor = result.loadFactors[index]
    const displacementNorm = result.displacementNorms[index]
    if (loadFactor === undefined || displacementNorm === undefined) {
      throw new Error(
        `femrs 弧长法结果在路径点 ${index} 处缺少载荷因子或位移范数（内部缺陷）：` +
          `loadFactors ${result.loadFactors.length} 项、displacementNorms ` +
          `${result.displacementNorms.length} 项、路径点数 ${pointCount}。`,
      )
    }
    if (!Number.isFinite(loadFactor) || !Number.isFinite(displacementNorm)) {
      throw new Error(
        `femrs 弧长法结果在路径点 ${index} 处出现非有限值` +
          `（loadFactor=${String(loadFactor)}，displacementNorm=${String(displacementNorm)}）：` +
          'NaN / Infinity 的载荷因子说明平衡方程已经失效，不能当成普通数值交给上层。',
      )
    }
    path.push({ loadFactor, displacementNorm })
  }

  const limitPoints = Array.from(result.limitPoints)
  for (const index of limitPoints) {
    if (!Number.isInteger(index) || index < 0 || index >= pointCount) {
      throw new Error(
        `femrs 弧长法结果的极限点下标 ${String(index)} 超出路径范围 [0, ${pointCount})：` +
          '绑定的 limitPoints 与 loadFactors 不同源，拒绝对一个不存在的路径点命名极限点。',
      )
    }
  }
  // 只取**首个**局部极大作为载荷极限点：后续的 λ 局部极大属于远分支的二次上升，
  // 按"第一个越过即极限荷载"的工程口径，首个才是设计要用的那个。
  const firstLimit = limitPoints[0]
  let limitPoint: { loadFactor: number; displacementNorm: number } | undefined
  if (firstLimit !== undefined) {
    // 下标已在上面逐个确认落在 [0, pointCount)，这里显式判空只为收窄
    // noUncheckedIndexedAccess，不用非空断言掩盖"长度校验可能漂移"。
    const point = path[firstLimit]
    if (point === undefined) {
      throw new Error(
        `femrs 弧长法结果的极限点下标 ${String(firstLimit)} 取不到路径点（内部缺陷）：` +
          `路径点数 ${pointCount}。`,
      )
    }
    limitPoint = { loadFactor: point.loadFactor, displacementNorm: point.displacementNorm }
  }

  if (typeof result.converged !== 'boolean') {
    throw new Error(
      `femrs 弧长法结果的 converged 不是布尔值（${typeof result.converged}）：` +
        '收敛标记必须由内核给出；缺失时不能把结果当成"走完了请求的步数"。',
    )
  }

  return {
    steps,
    converged: result.converged,
    path,
    finalDisplacements: result.finalDisplacements,
    finalReactions: result.finalReactions,
    limitPointDetected: limitPoints.length > 0,
    ...(limitPoint === undefined ? {} : { limitPoint }),
  }
}

/**
 * 内核 P-Δ 结果 → 分析层契约的 {@link PDeltaOutcome}。
 *
 * 做三件事：
 *  1. **形状校验**：迭代数必须是非负整数、迭代史长度必须等于迭代数
 *     （内核约定"长度 = iterations"）；长度不符说明绑定层/替身与请求不一致，
 *     继续后处理会把别的轮次的变化率当成收敛判据；
 *  2. **有限性校验**：迭代史出现 NaN / Infinity 时显式失败——那正是"收敛判据
 *     已经失效"的证据，不能把它当成一组普通诊断数据交给上层；
 *  3. **标记必须由内核给出**：`converged` / `nearCritical` 缺一个就显式失败，
 *     不补 `false`。补 false 会把"没算/没诊断"伪装成"已收敛且远离临界"，
 *     而 `nearCritical` 为假正是设计采用这份结果的前提。
 *
 * `converged = false` 时**不丢结果**：位移与迭代史是诊断"卡在哪一轮"的唯一线索，
 * 是否把不收敛当失败由编排层决定（工作台 `run()` 会抛错）。
 */
function pDeltaOutcomeOf(result: FemrsPDeltaResult): PDeltaOutcome {
  const iterations = result.iterations
  if (!Number.isInteger(iterations) || iterations < 0) {
    throw new Error(
      `femrs P-Δ 结果的迭代数 iterations=${String(iterations)} 非法：应为 ≥ 0 的整数` +
        '（全部自由度被约束时为 0，没有可迭代的未知量）。',
    )
  }
  if (typeof result.converged !== 'boolean') {
    throw new Error(
      `femrs P-Δ 结果的 converged 不是布尔值（${typeof result.converged}）：` +
        '收敛标记必须由内核给出；缺失时不能把结果当成已收敛。',
    )
  }
  if (typeof result.nearCritical !== 'boolean') {
    throw new Error(
      `femrs P-Δ 结果的 nearCritical 不是布尔值（${typeof result.nearCritical}）：` +
        '近临界标记缺失时不能把结果当成"可作设计依据"。',
    )
  }
  const history = Array.from(result.iterationHistory ?? [])
  if (history.length !== iterations) {
    throw new Error(
      `femrs P-Δ 结果的迭代史长度 ${history.length} 与迭代数 ${iterations} 不符：` +
        '内核约定「长度 = iterations」，长度不符时最后一项不能当作收敛判据。',
    )
  }
  for (const [index, value] of history.entries()) {
    if (!Number.isFinite(value)) {
      throw new Error(
        `femrs P-Δ 结果的迭代史第 ${index} 项不是有限数（${String(value)}）：` +
          '收敛判据已失效（输入可能含 NaN/Infinity，或切线刚度分解异常），结果不可用。',
      )
    }
  }

  return {
    iterations,
    converged: result.converged,
    nearCritical: result.nearCritical,
    iterationHistory: history,
  }
}

/** 可选布尔字段的类型守卫：`undefined` 合法（旧内核缺字段），其它非布尔值显式失败。 */
function assertOptionalBoolean(name: string, value: unknown): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(
      `femrs 非线性结果的 ${name} 不是布尔值（${typeof value}）：` +
        '稳定性标志必须由内核给出 true/false；类型不符时无法判断结果是否落在跳跃后分支。',
    )
  }
}

/**
 * 内核结果的端力三件套 → 分析层契约的 CSR 端力表（**逐单元填好口径与类型**）。
 *
 * 线性静力与几何非线性静力的结果**形状相同**（都是 `elementForces` +
 * `elementForceOffsets` + `elementIds`），所以共用本函数；但**分量口径不同**：
 *
 *  - 线性：`frame3d` 给局部 12 元组、`shell4` 给全局 24 元组、`link` 给全局
 *    12 元组，三者都在同一张表里，靠 `bases/types` 逐单元区分
 *    （口径不同不是"整表同一套"，不能靠猜）；
 *  - 非线性：共旋梁柱 / 共旋桁架 / 壳给全局节点分量，**集中塑性铰除外**——
 *    它沿用 `frame3d` 的局部 12 元组（内核 `local_end_forces` 同口径）。
 *    非线性整表仍由调用方放进 `globalEndForces`，但 `bases` 逐单元不同，
 *    下游必须读 `bases[i]`，不能假设"非线性 = 全是全局分量"。
 *
 * `bases/types` 的**长度一致性由本产出点保证**：按模型单元的 id→type 表逐个填，
 * 并在下面显式拒绝三类不可解释的情形——
 *  1. 内核返回的单元 id 在模型里不存在（不知道类型与口径）；
 *  2. 端力表漏掉了模型里的单元（下游会把"没算"当"没有这一段"）；
 *  3. 模型里出现重复单元 id（同一 id 会有两个类型答案）。
 *
 * ## 非线性杆件的单元荷载修正（`deadLoadCorrections`）
 *
 * 共旋梁柱 / 集中塑性铰在内核里没有 udl 入口，适配层把 udl 按参考构形折算成
 * 一致节点力后用 `addLoad` 施加（见 {@link FemrsSolver.#buildGeometry}）。
 * 这些单元因此只会报 `K·u`：**不含固端力**。若不扣减，自由端会残留一个
 * 实际不存在的端弯矩/剪力（悬臂梁全跨均布荷载的自由端本应为 0），
 * 应力恢复会照着它算出假弯矩。
 *
 * `deadLoadCorrections` 就是"本工况折算过的杆件固端力"（按单元 id）：
 *  - 共旋梁柱的端力是**全局**节点分量 → 扣 `global`；
 *  - 集中塑性铰的端力是**局部** 12 元组 → 扣 `local`。
 * 两者分量顺序都是 `[ux,uy,uz,rx,ry,rz] × 2`。弧长法由调用方先按末态 λ 缩放。
 *
 * 只有**折算过**的单元才在表里；壳与线性 `frame3d` 的 `f_equiv` 由内核自己扣，
 * 不在修正表里（误加会扣两次）。
 *
 * ## “局部端力”是**构件端面**的力，不是节点处的力
 *
 * femrs `frame3d` 的端力按构件端面输出（内核 `local_end_forces`）；有端部刚臂
 * 偏移（`offI/offJ`）时节点侧还要叠加 `M_node = M_member + r × F_member`：
 *  - **刚臂内部不输出内力**（刚体没有内力），所以端力表里看不到刚臂本身的剪力/弯矩；
 *  - 节点弯矩 = 构件端面弯矩 + `r × F`，偏心越大附加节点弯矩越大；
 *  - 端部释放作用在**构件端面**（凝聚先于刚臂），铰端构件弯矩为 0，而节点处
 *    仍可能有 `r × F` 的偏心弯矩。
 * 本适配层不"翻译"这层关系：表里就是构件端面的力，节点反力请看 `reactions`。
 * （没有偏移时构件端面 = 节点，二者一致。）
 *
 * 旧内核产物没有端力字段：三者**同时**缺省时返回 `undefined`，保持向后兼容。
 * 只出现一部分则是绑定层/替身模块不一致，显式失败——静默当成"没有端力"
 * 会把一次接线错误藏成"求解器不支持端力"，排查时连方向都没有。
 *
 * 这里还校验 CSR 的基本不变量：数组不是适配层拼的，一旦内核回归出坏偏移，
 * 早失败远好过让组合/包络按错位下标读出**别的单元**的端力。
 */
function elementEndForcesOf(
  result: {
    readonly elementForces?: Float64Array
    readonly elementForceOffsets?: Uint32Array
    readonly elementIds?: Uint32Array
  },
  model: AnalysisModel,
  path: 'linear' | 'nonlinear',
  deadLoadCorrections?: ReadonlyMap<number, FrameDeadLoad>,
): ElementLocalEndForces | undefined {
  const values = result.elementForces
  const offsets = result.elementForceOffsets
  const elementIds = result.elementIds

  const present = [values, offsets, elementIds].filter((field) => field !== undefined).length
  if (present === 0) return undefined
  if (values === undefined || offsets === undefined || elementIds === undefined) {
    throw new Error(
      'femrs 结果的端力字段不完整：elementForces / elementForceOffsets / elementIds ' +
        `必须同时出现（实际给了 ${present} 个）。缺一个就无法把端力对应到单元 id。`,
    )
  }

  const elementCount = elementIds.length
  if (offsets.length !== elementCount + 1) {
    throw new Error(
      `femrs 结果的端力偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符：` +
        'CSR 偏移长度必须是「单元数 + 1」。',
    )
  }
  if (offsets[0] !== 0) {
    throw new Error(`femrs 结果的端力偏移首元素为 ${String(offsets[0])}，应恒为 0。`)
  }
  for (let i = 0; i < elementCount; i++) {
    // 已确认 offsets.length === elementCount + 1，两次下标都在界内；
    // `!` 只为把 noUncheckedIndexedAccess 下的 `number | undefined` 收窄。
    const start = offsets[i]!
    const end = offsets[i + 1]!
    if (start > end) {
      throw new Error(
        `femrs 结果的端力偏移在单元 ${String(elementIds[i])} 处不单调：${start} > ${end}。`,
      )
    }
    if (end > values.length) {
      throw new Error(
        `femrs 结果的端力在单元 ${String(elementIds[i])} 处越界：偏移 ${end} 超过端力数组长度 ${values.length}。`,
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    throw new Error(
      `femrs 结果的端力数组长度 ${values.length} 与偏移末元素 ` +
        `${String(offsets[elementCount])} 不符：会有单元读不到端力或尾部多余数据。`,
    )
  }

  // ── 逐单元填口径 / 类型 ─────────────────────────────────────
  // 类型只能来自模型（内核结果只带 id）。重复 id 会让"这一段是什么类型"出现
  // 两个答案：IR 校验已拒绝，这里再兜一层，因为 `solve` 可以被绕过校验直接调用。
  const typeByElementId = new Map<number, string>()
  for (const element of model.elements) {
    if (typeByElementId.has(element.id)) {
      throw new Error(
        `分析模型里单元 id ${element.id} 重复：无法确定该 id 的端力口径与类型。` +
          '请先修正模型（单元 id 必须唯一）。',
      )
    }
    typeByElementId.set(element.id, element.type)
  }

  // 端力表必须覆盖模型的**全部**单元：漏掉一个就等于让下游把"没算"当成
  // "这一段不存在"（应力/包络会显式跳过它，但那时已经丢失了原因）。
  if (elementCount !== model.elements.length) {
    throw new Error(
      `femrs 结果的端力表覆盖 ${elementCount} 个单元，与模型单元数 ${model.elements.length} 不符：` +
        '端力表必须逐单元覆盖整个模型，否则无法为每段标注口径。请检查内核导出或模型是否被改过。',
    )
  }

  const bases: ElementEndForceBasis[] = []
  const types: string[] = []
  for (let i = 0; i < elementCount; i++) {
    const elementId = elementIds[i]!
    const elementType = typeByElementId.get(elementId)
    if (elementType === undefined) {
      throw new Error(
        `femrs 结果的端力表引用了模型里不存在的单元 ${String(elementId)}：` +
          '无法判断该段的单元类型与端力口径，拒绝把没有口径标记的数值交给下游。',
      )
    }
    bases.push(endForceBasisOf(elementId, elementType, path))
    types.push(elementType)
  }

  // ── 非线性杆件：扣掉按参考构形折算的固端力 ─────────────────────
  // 内核这两个单元完全不知道"曾经有分布荷载"（它被折算成 addLoad 了），
  // 所以端力 = K·u，自由端会残留假端弯矩/剪力。修正量按单元的端力口径选：
  // 共旋梁柱是全局分量 → global；集中塑性铰是局部 12 元组 → local。
  const corrected =
    deadLoadCorrections === undefined || deadLoadCorrections.size === 0
      ? values
      : Float64Array.from(values)
  if (corrected !== values) {
    for (let i = 0; i < elementCount; i++) {
      const elementId = elementIds[i]!
      const correction = deadLoadCorrections!.get(elementId)
      if (correction === undefined) continue
      const start = offsets[i]!
      const end = offsets[i + 1]!
      const length = end - start
      if (length !== 12) {
        throw new Error(
          `单元 ${elementId} 的端力有 ${length} 个分量，但折算过的杆件端力应为 12 个：` +
            '无法把 12 元固端力逐分量扣减，拒绝交给下游（会把不同口径的数错位相减）。',
        )
      }
      const basis = bases[i]!
      const vector = basis === 'global' ? correction.global : correction.local
      for (let k = 0; k < 12; k++) {
        corrected[start + k] = corrected[start + k]! - vector[k]!
      }
    }
  }

  return { values: corrected, offsets, elementIds, bases, types }
}

/**
 * 一个单元的端力口径（由**单元类型 + 分析路径**决定，不是猜出来的）。
 *
 *  - 非线性路径：共旋梁柱/共旋桁架/壳（线性与共旋）只导出全局节点分量（内核事实）；
 *    集中塑性铰是**局部** 12 元组（与 `frame3d` 同口径），所以非线性表**不是**
 *    整表 global——必须逐单元读 `bases`；
 *  - 线性路径：`frame3d` 是局部 12 元组；`shell4` / `shell4-corotational` /
 *    `link` 是全局节点分量（壳是 24 元组 = 4 节点 × 6）。
 *
 * 其它单元类型出现在这里说明 `#buildGeometry` 的支持性检查被绕过：显式失败，
 * 绝不默认成 `'local'`（那会让下游按局部分量读全局数）。
 */
function endForceBasisOf(
  elementId: number,
  elementType: string,
  path: 'linear' | 'nonlinear',
): ElementEndForceBasis {
  // 集中塑性铰的端力与 `frame3d` 同口径（局部 12 元组），**两条路径都一样**：
  // 它虽然只在 nonlinear-static 下可用，但内核给的是构件局部端面力，不是全局分量。
  // 这条必须放在 `path === 'nonlinear'` 之前，否则会被错标成 global。
  if (elementType === FRAME3D_PLASTIC_ELEMENT_TYPE.id) return 'local'
  if (path === 'nonlinear') return 'global'
  if (elementType === 'frame3d') return 'local'
  // 两种壳都是全局 24 元组（`local_end_forces` 的默认实现；共旋壳没有独立局部
  // 转角坐标，与共旋梁柱同口径）。显式列出共旋壳，而不是靠 `path === 'nonlinear'`
  // 的缺省：线性路径里出现它虽然是错误（`#buildGeometry` 会先拒绝），但口径判定
  // 也不该依赖"另一处已经拒绝"这个前提。
  if (isShellElementType(elementType)) return 'global'
  // Link 的 `local_end_forces` 默认实现就是"原样返回全局节点分量"，没有局部轴
  // （零长度单元没有唯一局部轴，内核刻意不做坐标变换）。所以标 `'global'`。
  if (elementType === LINK_ELEMENT_TYPE.id) return 'global'
  throw new Error(
    `无法判断单元 ${elementId}（类型「${elementType}」）的端力口径：` +
      'femrs 适配层只为 frame3d（局部）、shell4 / shell4-corotational / link（全局）定义了口径；' +
      '未知类型的端力不能被默认标成局部，否则下游会按错误坐标解释数值。',
  )
}

/**
 * 把本工况的单元荷载按单元汇总成 femrs 的两端集度（`y1/y2`、`z1/z2`）。
 *
 * IR 的 `ElementLoad.components` 对 frame3d 是
 * `[qx, qy, qz, mx, my, mz]`（**局部**坐标，力 N/m、力矩 N·m/m），可选的
 * `ramp` 是同一分量在 **j 端**（`nodes[1]`）的集度；缺省 `ramp` = 均布。
 *
 * femrs 的两条入口：
 *  - `addFrame3D(..., udlY, udlZ)`：**均布**横向荷载；
 *  - `setFrameLoad(id, "y"|"z", q1, q2)`：**两端集度**（梯形 / 三角形），必须在
 *    单元加入模型**之后**调用，且重复调用会覆盖同方向此前的设置（含 udl）。
 *
 * 因此这里把同一单元的**多条** `ElementLoad` 先按两端分别叠加（IR 契约规定的
 * 合并规则：均布 + 梯形仍是梯形、两端各自相加），再交给适配层：
 *  - 均布分量（`q1 == q2`）走 `addFrame3D` 的 udl，与改造前逐位一致；
 *  - 任一端不同的分量在 `addFrame3D` 之后补一次 `setFrameLoad`。
 *
 * 不能依赖内核累加：`setFrameLoad` 是**覆盖**语义（内核事实），后一条梯形荷载
 * 会把前一条同方向的分布荷载抹掉。这就是"合并必须发生在适配层"的原因。
 *
 * `qy` / `qz` 是本适配层在注册单元类型时声明的支持范围
 * （`supportedLoadComponents: [1, 2]`，见构造函数）；其余分量由校验器
 * 机械拒绝，不会走到这里。
 */
function elementDistributedLoadByElement(
  loadCase: NonNullable<AnalysisModel['loadCases']>[number] | undefined,
): ReadonlyMap<number, ElementDistributedLoad> {
  const byElement = new Map<number, ElementDistributedLoad>()
  // undefined = 本分析不施加任何荷载（模态），不是"荷载为零"的工况。
  if (loadCase === undefined) return byElement
  for (const load of loadCase.elementLoads ?? []) {
    const y1 = load.components[1] ?? 0
    const z1 = load.components[2] ?? 0
    // `ramp` 缺省 = 均布（j 端等于 i 端）；长度/有限性/类型支持由 IR 校验负责，
    // 这里只做读取：越界分量不存在（undefined）按"该分量不施加"处理。
    const y2 = load.ramp?.[1] ?? y1
    const z2 = load.ramp?.[2] ?? z1
    // 两端都是 0 时传 undefined，让内核保持"该单元没有分布荷载"。
    if (y1 === 0 && y2 === 0 && z1 === 0 && z2 === 0) continue
    const existing = byElement.get(load.element)
    if (existing) {
      existing.y1 += y1
      existing.y2 += y2
      existing.z1 += z1
      existing.z2 += z2
    } else {
      byElement.set(load.element, { y1, y2, z1, z2 })
    }
  }
  return byElement
}

/**
 * 对**两端集度不同**的分量调用 `setFrameLoad`（梯形 / 三角形荷载）。
 *
 * 调用时机是 `addFrame3D` **之后**（内核要求单元已存在）。两端相同的分量不调用：
 * 均布荷载继续走 `addFrame3D` 的 `udlY/udlZ`，与内核改造前的闭式逐位一致
 * （`setFrameLoad` 的均布退化虽然数值等价，但舍入路径不同）。
 *
 * 旧 femrs 产物没有 `setFrameLoad` 时显式失败：静默按均布施加会让梁跨内弯矩
 * 与真实梯形分布不符，而且结果看起来完全正常——这正是要消灭的静默降级。
 */
function applyRampLoads(
  femrsModel: FemrsModel,
  elementId: number,
  distributed: ElementDistributedLoad | undefined,
): void {
  if (distributed === undefined) return
  const needsY = distributed.y1 !== distributed.y2
  const needsZ = distributed.z1 !== distributed.z2
  if (!needsY && !needsZ) return
  const setFrameLoad = femrsModel.setFrameLoad
  if (typeof setFrameLoad !== 'function') {
    throw new Error(
      `单元 ${elementId} 有梯形分布荷载（同一分量的两端集度不同），但当前 femrs 产物没有 ` +
        '`setFrameLoad` 入口。请升级并重建 femrs 的 WASM 产物——本适配层需要 ' +
        '`setFrameLoad(id, "y"|"z", q1, q2)`（在 addFrame3D 之后调用）。' +
        '不会静默退化成均布：那会让梁跨内弯矩与真实分布不符，却给出看起来正常的结果。',
    )
  }
  if (needsY) setFrameLoad.call(femrsModel, elementId, 'y', distributed.y1, distributed.y2)
  if (needsZ) setFrameLoad.call(femrsModel, elementId, 'z', distributed.z1, distributed.z2)
}

/**
 * 一个壳单元在本工况内的**面荷载三分量**：局部 `[q1, q2, q3]`，单位 N/m²。
 *
 * `q1/q2` 是面内牵引（膜荷载，分别沿局部 `e1` / `e2`），`q3` 是法向压力。
 * 三者来自 IR 的 `ElementLoad.components`，下标由契约包的
 * `SHELL4_MEMBRANE_Q1_COMPONENT` / `SHELL4_MEMBRANE_Q2_COMPONENT` /
 * `SHELL4_PRESSURE_COMPONENT` 定死。
 */
interface ShellSurfaceLoad {
  q1: number
  q2: number
  q3: number
}

/**
 * 把本工况的壳单元荷载汇总成每个单元**一组面荷载分量**（局部 `[q1,q2,q3]`，N/m²）。
 *
 * IR 对 `shell4` 的分量是局部 `[qx, qy, qz]`（见 `SHELL4_LOAD_COMPONENTS`）：
 * `[0]/[1]` 走内核 `setShellMembraneLoad(id, q1, q2)`，`[2]` 走 `addShell4` 的
 * `pressure`。两个入口相互独立、可同时存在，所以这里**按分量分别累加**，
 * 不把任意两个分量揉成一个标量。
 *
 * 同一单元出现多条 `ElementLoad` 时按**线性叠加**求和（IR 契约规定的合并规则）。
 * 派生层通常已把同一工况内的多条面荷载合并成一条；这里仍然累加，是为了让
 * 外部构造/缓存回放的 IR 也按同一契约被正确解释，而不是静默只取其中一条。
 *
 * 映射按**单元 id** 分开存放，因此同一个 Index 里也会出现 frame3d 单元的条目
 * （它的 `[0..2]` 是 qx/qy/qz）；调用方只在 `shell4` 分支取值，
 * 不会把梁的 qz 当成壳压力。三个分量全为 0 的条目不写入——
 * 它对结果没有任何作用，写进去只会让"零荷载"看起来像"施加了荷载"。
 */
function elementShellSurfaceLoadByElement(
  loadCase: NonNullable<AnalysisModel['loadCases']>[number] | undefined,
): ReadonlyMap<number, ShellSurfaceLoad> {
  const byElement = new Map<number, ShellSurfaceLoad>()
  // undefined = 本分析不施加任何荷载（模态）。
  if (loadCase === undefined) return byElement
  for (const load of loadCase.elementLoads ?? []) {
    const q1 = load.components[SHELL4_MEMBRANE_Q1_COMPONENT] ?? 0
    const q2 = load.components[SHELL4_MEMBRANE_Q2_COMPONENT] ?? 0
    const q3 = load.components[SHELL4_PRESSURE_COMPONENT] ?? 0
    if (q1 === 0 && q2 === 0 && q3 === 0) continue
    const accumulated = byElement.get(load.element) ?? { q1: 0, q2: 0, q3: 0 }
    byElement.set(load.element, {
      q1: accumulated.q1 + q1,
      q2: accumulated.q2 + q2,
      q3: accumulated.q3 + q3,
    })
  }
  return byElement
}

/**
 * IR 端部释放 → femrs 的 `hinge1` / `hinge2`。
 *
 * 内核事实（以只读源码为依据）：
 *  - `addFrame3D` 只接受 `hinge1` / `hinge2` 两个布尔量，分别映射到
 *    `Releases3D::hinge()` 或 `Releases3D::fixed()`
 *    （`femrs/crates/fem-wasm/src/lib.rs:298-310`）；
 *  - `Releases3D::hinge()` **只**释放 `bend_y` 与 `bend_z`，即局部 `ry` 与 `rz`
 *    （`femrs/crates/fem-core/src/element/frame3d.rs:41-49`），轴力与扭转（`rx`）仍然传递；
 *  - 因此 `['ry','rz']` 之外的任何组合（仅 ry、仅 rz、含 rx）**无法表达**，
 *    必须显式失败——否则会给出"看起来铰接了、实际仍传递弯矩"的结果。
 */
function releaseFlags(element: AnalysisElement): { hinge1: boolean; hinge2: boolean } {
  return {
    hinge1: endIsHinge(element, 'i'),
    hinge2: endIsHinge(element, 'j'),
  }
}

/** 单个端部是否等价于 femrs 的球铰。 */
function endIsHinge(element: AnalysisElement, end: 'i' | 'j'): boolean {
  const released = element.releases?.[end]
  if (released === undefined || released.length === 0) return false
  const unique = new Set(released)
  if (unique.size === 2 && unique.has('ry') && unique.has('rz')) return true
  throw new Error(
    `单元 ${element.id} 的 ${end} 端释放 [${released.join(', ')}] 无法用 femrs 表达：` +
      `femrs 的 hinge 只提供「同时释放 ry 与 rz」的球铰（Releases3D::hinge），` +
      `轴力与扭转 rx 仍传递，也没有只释放 ry 或只释放 rz 的开关。` +
      `请把该端改成 ['ry', 'rz']（铰接处需要拆分结点），或去掉该端释放；` +
      `单轴/扭转铰需要内核新增参数，不能在这里悄悄丢掉。`,
  )
}

/**
 * 组合端力的布局一致性检查。
 *
 * 同一模型各工况由**同一套单元**求解，`elementIds`、`offsets`、`bases`、`types`
 * 本应逐项相同。不一致只可能来自"结果不是同一份模型"（替身/外部拼装）——此时
 * 按下标累加会把不同单元的端力加到一起、或把不同口径的分量混成一段，
 * 而且不报任何错。宁可显式失败。
 */
function assertSameEndForceLayout(
  combinationName: string,
  caseName: string,
  reference: {
    readonly offsets: Uint32Array
    readonly elementIds: Uint32Array
    readonly values: Float64Array
    readonly bases: readonly ElementEndForceBasis[]
    readonly types: readonly string[]
  },
  other: ElementLocalEndForces,
): void {
  const layoutHint =
    `组合「${combinationName}」里的工况「${caseName}」与首个参与叠加的工况端力布局不一致。` +
    '同一模型各工况必须给出逐项相同的单元 id、CSR 偏移、端力口径与单元类型；' +
    '否则按下标叠加会把不同单元/不同口径的端力加到一起。' +
    '请确认这些结果来自同一次模型求解。'

  if (other.elementIds.length !== reference.elementIds.length) {
    throw new Error(
      `${layoutHint}单元数 ${other.elementIds.length} ≠ ${reference.elementIds.length}。`,
    )
  }
  if (other.offsets.length !== reference.offsets.length) {
    throw new Error(
      `${layoutHint}偏移数组长度 ${other.offsets.length} ≠ ${reference.offsets.length}。`,
    )
  }
  for (let i = 0; i < reference.elementIds.length; i++) {
    // 布局一致时两次下标都在界内；不一致会在下面的比较里抛错。
    // `!` 只为把 noUncheckedIndexedAccess 下的 `number | undefined` 收窄。
    if (reference.elementIds[i] !== other.elementIds[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元 id ${String(other.elementIds[i])} ≠ ` +
          `${String(reference.elementIds[i])}。`,
      )
    }
    if (reference.offsets[i] !== other.offsets[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的开始偏移 ${String(other.offsets[i])} ≠ ` +
          `${String(reference.offsets[i])}。`,
      )
    }
    if (reference.offsets[i + 1] !== other.offsets[i + 1]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的结束偏移 ${String(other.offsets[i + 1])} ≠ ` +
          `${String(reference.offsets[i + 1])}。`,
      )
    }
    // 口径/类型不一致 = 同一段在不同来源里被解释成不同坐标，叠加结果没有物理意义。
    if (reference.bases[i] !== other.bases[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的端力口径 ${String(other.bases[i])} ≠ ` +
          `${String(reference.bases[i])}。`,
      )
    }
    if (reference.types[i] !== other.types[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的类型 ${String(other.types[i])} ≠ ` +
          `${String(reference.types[i])}。`,
      )
    }
  }
}

/**
 * 组合里各来源质量的一致性检查（**逐位**，不按系数、不带容差）。
 *
 * 质量是模型的固有属性（材料密度 × 体积），与施加了哪些荷载、组合系数是多少
 * 都无关：同一模型的所有工况必须给出逐分量相同的集中质量。不一致只可能来自
 * "这些结果不是同一模型的同一次求解"（外部拼装的结果、按工况换了密度、
 * 或求解器自身的质量导出有问题）。
 *
 * 组合结果**不能挑一个来源凑合**：那会把一条来路不明（或错误）的质量写在
 * 组合结果上，而下游（"质量是否为零""质量参与""工具摘要"）会把它当真。
 * 也**不能引入容差**：质量是同一组输入算出的同一结果，任何数值差异都说明
 * 来源不同；容差只会把真实差异当成可接受漂移。
 *
 * 逐位比较的两点说明：
 *  - `+0` / `−0` 用 `===` 视为相等：质量分量为 0 时符号没有物理含义；
 *  - 两侧同为 `NaN` 视为"一致"：同一份坏结果不该在这里被误报成"来源不同"，
 *    让下游摘要去报"含非有限值"（它本来就有这条明确结论）。
 */
function assertSameMass(
  combinationName: string,
  caseName: string,
  reference: { readonly caseName: string; readonly values: Float64Array },
  other: Float64Array,
): void {
  const hint =
    `组合「${combinationName}」里的工况「${caseName}」与「${reference.caseName}」的质量不一致：` +
    '同一模型不同工况的质量必须逐位相同（质量是模型固有属性，不随荷载或组合系数变化），' +
    '不一致说明求解器或模型有问题，或这些结果不是同一模型的同一次求解。' +
    '组合结果不会挑一个来源的质量凑合，也不会按组合系数叠加质量；' +
    '请确认这些结果来自同一模型，并检查质量导出（材料密度 / 单元体积）后重算。'

  if (other.length !== reference.values.length) {
    throw new Error(`${hint}长度 ${other.length} ≠ ${reference.values.length}。`)
  }
  for (let i = 0; i < reference.values.length; i++) {
    const a = reference.values[i]
    const b = other[i]
    // 两侧同为 NaN 时上面的 `===` 为 false，单独认作"同一份坏结果"（见函数头）。
    if (a === b || (a !== a && b !== b)) continue
    throw new Error(`${hint}首个不一致的分量 ${i}：${String(b)} ≠ ${String(a)}。`)
  }
}

/** 数组按系数累加。 */
function accumulate(
  target: Float64Array | undefined,
  source: Float64Array | undefined,
  factor: number,
): Float64Array | undefined {
  if (!source) return target
  if (!target) return source.map((v) => v * factor)
  const result = new Float64Array(target.length)
  for (let i = 0; i < target.length; i++) {
    result[i] = target[i]! + source[i]! * factor
  }
  return result
}

/**
 * 两结点杆单元的端点与坐标（共旋梁柱 / 共旋桁架共用）。
 *
 * 结点个数已由 IR 校验按 `nodeCount = 2` 检查；这里仍逐个取，
 * 避免对数组长度做类型断言（`as [number, number]`），也让"绕过校验直接解 IR"
 * 的调用方得到一条可读错误，而不是 `undefined` 传到内核。
 */
function frameEndpoints(
  element: AnalysisElement,
  coords: ReadonlyMap<number, Vector3>,
): { n1: number; n2: number; p1: Vector3; p2: Vector3 } {
  const n1 = element.nodes[0]
  const n2 = element.nodes[1]
  if (n1 === undefined || n2 === undefined) {
    throw new Error(
      `单元 ${element.id}（${element.type}）的结点不足 2 个，无法构造杆单元；` +
        'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
    )
  }
  const p1 = coords.get(n1)
  const p2 = coords.get(n2)
  if (!p1 || !p2) {
    throw new Error(`单元 ${element.id} 的结点坐标缺失`)
  }
  return { n1, n2, p1, p2 }
}

/** 判断值是否为三维向量。 */
function isVector3(value: unknown): value is Vector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  )
}

/** 有限正数守卫：刚度/几何量非正或非有限都会让结果失去意义。 */
function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 显式截面特性键（A 用 m²，Iu/Iv/J 用 m⁴）。
 *
 * 只要 props 里出现**其中任何一个**，就认定走"显式特性"路径——
 * 不按"哪些键有效"来选路径，正是为了不把用户明确给出的特性悄悄换成 `b/h`。
 */
const EXPLICIT_SECTION_PROPERTY_KEYS = ['A', 'Iu', 'Iv', 'J'] as const

/**
 * 错误消息里安全地呈现未知值。
 *
 * `String()` 对 `Object.create(null)` 这类无原型对象会抛 TypeError；
 * 诊断消息本身不该再制造异常（IR 可能来自外部文档，值不一定是数字）。
 */
/** 把 catch 到的未知错误压成一句可读文案（与编排层的同名工具同口径）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON。
  }
  return `<${typeof value}>`
}

/**
 * 诊断消息里的单元标识（可诊断性用）。
 *
 * 派生层会在单元 props 里写人读的 `section` 名与 `sectionId`；有就附上，
 * 让用户从"单元 3"进一步定位到文档里的哪个截面。props 来自外部文档，
 * 所以对两个字段都先验类型，畸形值只是不显示，绝不让诊断消息再抛异常。
 */
function describeUnit(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
): string {
  const parts: string[] = []
  const name = props['section']
  if (typeof name === 'string' && name.length > 0) parts.push(`截面「${name}」`)
  const id = props['sectionId']
  if (typeof id === 'number' && Number.isFinite(id)) parts.push(`截面 id ${id}`)
  return parts.length === 0 ? `单元 ${element.id}` : `单元 ${element.id}（${parts.join('，')}）`
}

/**
 * 旧 IR（没有局部系 `Iy/Iz/Iyz`）里的主轴转角安全闸。
 *
 * ## 为什么只剩旧 IR 需要它
 *
 * fingerprint v15 起，派生层把 `beta + principalAngle` 合成为 `sectionAngle`，
 * 并按旋转公式写出局部系的 `Iy/Iz/Iyz`；有这组键时适配层直接使用，主轴转角
 * 已经被"折进"惯性积耦合项，不需要也不应该再拒绝（T13 的闸门因此被取代）。
 *
 * 但外部 IR / 自定义派生规则可能只给 `Iu/Iv`，没有 `Iyz`。这时适配层只能把
 * `Iu/Iv` 按 `bDir/hDir` 投影到几何轴——这条路径只认得"主轴与几何轴重合"。
 * 若 `principalAngle ≠ 0`，忽略它等于把强度轴放到错误方向、并丢掉 `Iyz` 耦合，
 * 结果看起来正常却算错。此时**必须显式失败**，而不是把角度当 0。
 *
 * 缺省（省略键）或 `|angle| <= 1e-9` 放行——对称截面的派生值就是精确 0。
 * 非有限数 / 非数值也显式失败：无法确认它是 0 时不能按几何轴"照常"算。
 */
function assertLegacySectionNotTilted(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
): void {
  const angle = props['principalAngle']
  if (angle === undefined) return
  if (typeof angle !== 'number' || !Number.isFinite(angle)) {
    throw new Error(
      `${describeUnit(element, props)}：principalAngle=${describeValue(angle)} 非法：` +
        '主轴转角必须是有限数（弧度）。无法确认它是 0 时，适配层不能按几何轴取惯性矩；' +
        '请删除该键（缺省等同 0），或给出正确的有限数值。',
    )
  }
  if (Math.abs(angle) <= PRINCIPAL_ANGLE_TOLERANCE) return

  const degrees = (angle * 180) / Math.PI
  throw new Error(
    `${describeUnit(element, props)}：截面主轴相对几何轴有转角 ` +
      `principalAngle=${angle} rad（${degrees}°），但本单元 props 没有局部系的 Iy/Iz/Iyz，` +
      '适配层无法表达惯性积耦合，拒绝求解。' +
      '原因：只给 Iu/Iv 时适配层按几何轴 bDir/hDir 投影，斜主轴截面会被强行摆正，' +
      '并丢掉 Iuv（即内核的 Iyz 耦合项）——结果看起来正常、实际算错，且不会报错。' +
      '修法：重新派生（fingerprint v15 起会自动输出 Iy/Iz/Iyz/sectionAngle），' +
      '或在该截面的 properties 里直接给出“按几何轴折算后”的 A/Iu/Iv/J 且把 principalAngle 取 0。',
  )
}

/** 局部 y/z 系下的弯曲惯性矩（`iyz` 省略 = 0 = 两向解耦）。 */
interface LocalFrameMoments {
  readonly Iy: number
  readonly Iz: number
  /** 惯性积 `+∫y·z dA`；`undefined` 表示按 0 处理（内核走解耦旧路径）。 */
  readonly iyz: number | undefined
}

/**
 * 解析局部 y/z 系的弯曲惯性矩，两条来源互斥：
 *
 *  1. **新 IR（v15 起）**：props 有 `Iy`/`Iz`（可带 `Iyz`）。直接使用；
 *     `Iy`、`Iz` 必须是正的有限数，`Iyz` 必须有限且满足 `Iy·Iz > Iyz²`。
 *     `|Iyz|` 低于 {@link IYZ_ZERO_TOLERANCE} 时返回 `undefined`，让内核走
 *     与改造前逐位一致的解耦路径（`beta=90°` 这类理论无耦合的角度）。
 *  2. **旧 IR / 自定义规则**：没有这组键，退回"把 `Iu/Iv` 按 `bDir/hDir`
 *     投影到局部轴"的老路径，`Iyz = 0`；此时`principalAngle` 必须为 0
 *     （{@link assertLegacySectionNotTilted}）。
 *
 * 混用（只给 `Iy` 或只给 `Iz`）显式失败：两项是同一组局部轴上的对角量，
 * 缺一个就无法判断另一个该用什么，静默补一个等于混进两套假设。
 */
function localFrameMoments(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
  moments: PrincipalMoments,
  axes: { readonly u: Vector3; readonly v: Vector3 },
  e2: Vector3,
  e3: Vector3,
): LocalFrameMoments {
  const hasIy = props['Iy'] !== undefined
  const hasIz = props['Iz'] !== undefined
  const hasIyz = props['Iyz'] !== undefined
  if (!hasIy && !hasIz && !hasIyz) {
    assertLegacySectionNotTilted(element, props)
    const projected = projectPrincipalMoments(moments, axes, { e2, e3 })
    return {
      Iy: projected.I2,
      Iz: projected.I3,
      iyz: undefined,
    }
  }

  const Iy = props['Iy']
  const Iz = props['Iz']
  const Iyz = props['Iyz']
  if (!isPositive(Iy) || !isPositive(Iz)) {
    throw new Error(
      `${describeUnit(element, props)}：局部系截面特性 Iy/Iz 不合法` +
        `（Iy=${describeValue(Iy)}、Iz=${describeValue(Iz)}）。` +
        '派生层写出的 Iy/Iz 必须是正的有限数（m⁴）；它们由 Iu/Iv 与 sectionAngle ' +
        '按旋转公式算出，出现 0 / 负数 / NaN 说明派生或外部 IR 已经坏了。',
    )
  }
  if (Iyz !== undefined && (typeof Iyz !== 'number' || !Number.isFinite(Iyz))) {
    throw new Error(
      `${describeUnit(element, props)}：惯性积 Iyz=${describeValue(Iyz)} 非法：` +
        '必须是有限数（m⁴，内核约定 +∫y·z dA）；NaN / Infinity 会让弯曲刚度矩阵失效。',
    )
  }
  const iyz = typeof Iyz === 'number' ? Iyz : 0
  if (!(Iy * Iz > iyz * iyz)) {
    throw new Error(
      `${describeUnit(element, props)}：截面惯性矩矩阵非正定（Iy=${describeValue(Iy)}、` +
        `Iz=${describeValue(Iz)}、Iyz=${describeValue(iyz)}，` +
        `Iy·Iz − Iyz² = ${describeValue(Iy * Iz - iyz * iyz)} ≤ 0）。` +
        '物理上必须 Iy·Iz > Iyz²，否则弯曲刚度矩阵退化或不定；' +
        '请检查派生出的 sectionAngle 与 Iu/Iv 是否自洽。',
    )
  }
  const scale = Math.sqrt(Iy * Iz)
  return {
    Iy,
    Iz,
    iyz: Math.abs(iyz) <= IYZ_ZERO_TOLERANCE * scale ? undefined : iyz,
  }
}

/**
 * 从单元 props 解析**主惯性矩**（相对截面自身 u、v 主轴）。
 *
 * 判定顺序固定，两条来源互斥：
 *  1. `A/Iu/Iv/J` 出现任一 → 四项必须**全部**是正的有限数，用它们并把 `J` 原样带上；
 *     **完全不看 `b/h`**（同时给出也不许覆盖）。
 *  2. 四项一个都没有 → 退回矩形 `b/h`（现状行为）；`b`/`h` 必须是正的有限数。
 *  3. 两条都不成立 → 显式失败，消息列出两类键名与实际拿到的键。
 *
 * ⚠️ 第 1 步"出现即认领"是刻意的：若 `A=0` 时退回 `b/h`，用户明确给出的特性
 * 会被静默替换成按尺寸算的另一套截面——比报错危险得多（派生层 `sectionProps`
 * 同时给出 properties 时不再输出 b/h，就是为了在同一处堵住这种混用）。
 *
 * 这里只决定"特性从哪来"；把 Iu/Iv 投影到求解器局部轴仍由调用方
 * 用 `projectPrincipalMoments` 完成，两条路径共用同一套几何。
 */
function sectionMoments(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
): PrincipalMoments {
  const claimedExplicit = EXPLICIT_SECTION_PROPERTY_KEYS.some((key) => key in props)
  if (claimedExplicit) {
    const invalid = EXPLICIT_SECTION_PROPERTY_KEYS.filter((key) => !isPositive(props[key]))
    if (invalid.length > 0) {
      const actual = EXPLICIT_SECTION_PROPERTY_KEYS.map(
        (key) => `${key}=${describeValue(props[key])}`,
      ).join('、')
      throw new Error(
        `单元 ${element.id} 的截面特性 A/Iu/Iv/J 不合法：` +
          `${invalid.join(' / ')} 缺失或不是正的有限数（A 用 m²，Iu/Iv/J 用 m⁴；实际 ${actual}）。` +
          '给出截面特性时四项必须齐全且 > 0——不会退回 b/h，' +
          '否则用户明确给出的特性会被悄悄换成按尺寸算的另一套截面。',
      )
    }
    // 类型守卫已确认四个键都是 number；断言只为把 unknown 收窄到 PrincipalMoments。
    return {
      A: props['A'] as number,
      Iu: props['Iu'] as number,
      Iv: props['Iv'] as number,
      J: props['J'] as number,
    }
  }

  const b = props['b']
  const h = props['h']
  if (!isPositive(b) || !isPositive(h)) {
    throw new Error(
      `单元 ${element.id} 无法确定截面特性：要么给截面特性 properties.A/Iu/Iv/J` +
        `（A 用 m²，Iu/Iv/J 用 m⁴，均须为正的有限数），` +
        `要么给矩形截面尺寸 b/h（米，均须为正的有限数）；` +
        `实际 props 键：[${Object.keys(props).sort().join(', ')}]` +
        `（b=${describeValue(b)}、h=${describeValue(h)}）。` +
        '两条都不成立就拼不出刚度矩阵，适配层不猜截面。',
    )
  }

  return rectanglePrincipalMoments({ b, h })
}

/** 一个 `shell4` 单元传给内核的全部刚度参数。 */
interface ShellSectionParameters {
  readonly E: number
  readonly nu: number
  readonly thickness: number
}

/** 一个 `frame3d` 单元传给内核的全部刚度参数（含 Timoshenko 的 ν 与剪切面积）。 */
interface FrameSectionParameters {
  readonly E: number
  readonly A: number
  /** 局部 y 轴惯性矩（绕 y 弯曲）。 */
  readonly Iy: number
  /** 局部 z 轴惯性矩（绕 z 弯曲）。 */
  readonly Iz: number
  /** 惯性积 `+∫y·z dA`；`undefined` = 0（内核走解耦旧路径，逐位兼容）。 */
  readonly iyz: number | undefined
  readonly J: number
  /** 泊松比；`undefined` → wasm 层的兼容缺省 0.3。 */
  readonly nu: number | undefined
  /** 局部 y 向剪切面积（m²，用于绕 z 弯曲）；`undefined` → 内核缺省 κ·A。 */
  readonly asY: number | undefined
  /** 局部 z 向剪切面积（m²，用于绕 y 弯曲）；`undefined` → 内核缺省 κ·A。 */
  readonly asZ: number | undefined
}

/** 单元端部刚臂偏移（全局坐标，米）；缺省端 = `undefined`。 */
interface FrameOffsets {
  readonly i: Vector3 | undefined
  readonly j: Vector3 | undefined
}

/**
 * 从单元 props 读端部刚臂偏移 `offI/offJ`（全局坐标，米）。
 *
 * 两端独立、可各自缺省；给出时必须是 3 个有限数值。**零向量按缺省处理**
 * （返回 `undefined`），让显式写 `[0,0,0]` 与省略在结果上逐位等价——
 * 内核的 `Iyz == 0` / `offset == [0,0,0]` 走独立分支。
 */
function frameOffsets(element: AnalysisElement): FrameOffsets {
  const read = (key: 'offI' | 'offJ'): Vector3 | undefined => {
    const value = element.props?.[key]
    if (value === undefined) return undefined
    if (!Array.isArray(value) || value.length !== 3) {
      throw new Error(
        `单元 ${element.id} 的 ${key}=${describeValue(value)} 非法：` +
          '端部刚臂偏移必须是 3 个有限数值（米，全局坐标）。',
      )
    }
    for (const component of value) {
      if (typeof component !== 'number' || !Number.isFinite(component)) {
        throw new Error(
          `单元 ${element.id} 的 ${key}=${describeValue(value)} 含非有限分量：` +
            '刚臂偏移必须是 3 个有限数值（米，全局坐标）；NaN / Infinity 会污染刚度矩阵。',
        )
      }
    }
    if (value[0] === 0 && value[1] === 0 && value[2] === 0) return undefined
    return [value[0] as number, value[1] as number, value[2] as number]
  }
  return { i: read('offI'), j: read('offJ') }
}

/**
 * IR props 的主方向剪切面积 `Asu/Asv` → femrs 局部 y / z 向的 `as_y` / `as_z`。
 *
 * ## 坐标映射（本次接线的关键约定）
 *
 * 文档层给的是**截面主方向**的剪切面积：`Asu` 是剪力沿 u（宽 b）方向时的有效
 * 面积，`Asv` 沿 v（高 h）方向。femrs 要的是**单元局部方向**的：
 *
 *  - `as_y`：横向剪力沿局部 y 时的剪切面积 → 用于**绕 z** 弯曲；
 *  - `as_z`：横向剪力沿局部 z 时的剪切面积 → 用于**绕 y** 弯曲。
 *
 * 换算方式与 `Iu/Iv → Iy/Iz` **完全相同**（见 {@link projectShearAreas}）：
 * 先把 `bDir/hDir` 当作主方向、把局部 `ey/ez` 当作目标轴做投影。
 * 默认截面方向下 u 恒对应局部 y、v 恒对应局部 z，于是 `as_y = Asu`、`as_z = Asv`：
 * 水平梁（沿 +X）的 `bDir = 全局 Y`、`hDir = 全局 Z`；竖杆的局部 y/z 退化为
 * 全局 x/y，但 u→y、v→z 的对应关系不变。截面主轴任意旋转时按平方权重混合
 * （见 {@link projectShearAreas}）。这层映射由 `solver.test.ts` 的三条投影测试钉住——
 * 方向搞反不会报错，只会让两个方向的剪切刚度悄悄互换。
 *
 * ## 缺省链（一律传 `undefined`，不在这里编值）
 *
 *  - 两项都不给 → `as_y/as_z` 都传 `undefined`，内核按 `κ·A` 缺省；
 *  - 只给一项 → **显式失败**：同一对主轴上的两个剪切面积，缺一个就无从判断
 *    另一个方向该用什么，静默补 `κ·A` 等于把两套假设混进同一个截面。
 *
 * `Infinity` 是合法值：表示该主方向忽略剪切变形（退化 Euler–Bernoulli），
 * 内核据此令 `φ = 0`。
 */
function sectionShearAreas(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
  axes: { readonly u: Vector3; readonly v: Vector3 },
  e2: Vector3,
  e3: Vector3,
): { asY: number | undefined; asZ: number | undefined } {
  const Asu = props['Asu']
  const Asv = props['Asv']
  if (Asu === undefined && Asv === undefined) return { asY: undefined, asZ: undefined }
  if (Asu === undefined || Asv === undefined) {
    throw new Error(
      `单元 ${element.id} 只给出了一个主方向剪切面积（Asu=${describeValue(Asu)}、` +
        `Asv=${describeValue(Asv)}）：两者是同一对主轴上的剪切面积，必须成对给出` +
        '（m²，可为 Infinity 表示该方向忽略剪切）。两项都不给则由内核按 κ·A 缺省。',
    )
  }
  const principal = {
    Asu: requireShearArea(element, 'Asu', Asu),
    Asv: requireShearArea(element, 'Asv', Asv),
  }
  const projected = projectShearAreas(principal, axes, { e2, e3 })
  return {
    asY: checkedShearArea(element, 'as_y', projected.As2),
    asZ: checkedShearArea(element, 'as_z', projected.As3),
  }
}

/**
 * 单个主方向剪切面积的合法性：正的有限数（m²），或 `Infinity`（该方向忽略剪切）。
 *
 * 零 / 负 / NaN 都必须挡住：内核不会对 `A_s ≤ 0` 报错，只会给出 `φ = ∞` 或
 * 负刚度——前者让弯曲刚度整块变 0，后者让矩阵非正定，结果看起来像是"软件坏了"。
 */
function requireShearArea(
  element: AnalysisElement,
  key: 'Asu' | 'Asv',
  value: unknown,
): number {
  if (value === Number.POSITIVE_INFINITY) return value
  if (!isPositive(value)) {
    throw new Error(
      `单元 ${element.id} 的 ${key}=${describeValue(value)} 非法：` +
        '剪切面积必须是正的有限数（m²），或 Infinity 表示该方向忽略剪切变形。' +
        '零/负/NaN 会让剪切刚度退化为 0 或变号，内核不会报错。',
    )
  }
  return value
}

/**
 * 投影后的剪切面积再检查一次：投影把"主轴上的两个数"变成"沿某个局部轴的数"。
 *
 * 正常情形一定为正或 `Infinity`；为 0 说明 `bDir/hDir` 与杆轴的关系不成立
 * （两个主方向都垂直于目标轴），那时内核会把弯曲刚度算成 0，必须在这里失败。
 */
function checkedShearArea(
  element: AnalysisElement,
  name: string,
  value: number,
): number {
  if (value === Number.POSITIVE_INFINITY) return value
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `单元 ${element.id} 投影后的 ${name}=${describeValue(value)} 非法：` +
        '截面主方向 bDir/hDir 必须与杆轴垂直、并张成垂直于杆轴的平面，' +
        '否则 Asu/Asv 投影不出任何有效剪切面积（内核会得到 φ = ∞ 的零弯曲刚度）。',
    )
  }
  return value
}

