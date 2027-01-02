import {
  CASE_TYPE_LABELS,
  DEFAULT_ARCLENGTH,
  DEFAULT_MODAL_COUNT,
  DEFAULT_MODAL_OPTIONS,
  MAX_MODAL_ITER,
  MAX_MODAL_SUBSPACE_EXTRA,
  DEFAULT_NONLINEAR,
  DEFAULT_PDELTA,
  CABLE_ELEMENT_TYPE,
  ElementTypeRegistry,
  FRAME3D_COROTATIONAL_ELEMENT_TYPE,
  FRAME3D_ELEMENT_TYPE,
  FRAME3D_PLASTIC_ELEMENT_TYPE,
  HEX8_ELEMENT_TYPE,
  HEX8_J2_ELEMENT_TYPE,
  HEX8_TL_ELEMENT_TYPE,
  IVW_ZERO_TOLERANCE,
  LINK_ELEMENT_TYPE,
  LINK_STIFFNESS_KEYS,
  LINK_PROPERTY_TYPES,
  MAX_TIME_SERIES_POINTS,
  MEMBRANE3_COROTATIONAL_ELEMENT_TYPE,
  MEMBRANE3_ELEMENT_TYPE,
  MEMBRANE4_COROTATIONAL_ELEMENT_TYPE,
  TENSION_MEMBRANE4_ELEMENT_TYPE,
  MEMBRANE4_ELEMENT_TYPE,
  PLATE3_COROTATIONAL_ELEMENT_TYPE,
  PLATE3_ELEMENT_TYPE,
  PLATE4_COROTATIONAL_ELEMENT_TYPE,
  PLATE4_ELEMENT_TYPE,
  PRINCIPAL_ANGLE_TOLERANCE,
  SHELL3_ELEMENT_TYPE,
  SHELL3_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  SHELL4_MEMBRANE_Q1_COMPONENT,
  SHELL4_MEMBRANE_Q2_COMPONENT,
  SHELL4_PRESSURE_COMPONENT,
  LOCAL_AXES_TOLERANCE,
  TET4_ELEMENT_TYPE,
  TRUSS_COROTATIONAL_ELEMENT_TYPE,
  checkTypeSupport,
  buildCaseGraphFrom,
  isCableElementType,
  frameAxes,
  hashAnalysisModel,
  isLocalAxesShape,
  projectPrincipalMoments,
  projectShearAreas,
  sectionAxesProblem,
  isCorotationalPlateMembraneElementType,
  isInitialStrain2DElementType,
  isLinearPlateMembraneElementType,
  isMembraneElementType,
  isPlateElementType,
  isPlateMembraneElementType,
  isQuadSurfaceElementType,
  isTrianglePlateMembraneElementType,
  isTensionMembrane4ElementType,
  isShell3ElementType,
  isShellElementType,
  isSolidElementType,
  isAnySolidElementType,
  isHex8TlElementType,
  isHex8J2ElementType,
  localAxesResiduals,
  validateAnalysisModel,
  hashStagedAnalysis,
  computeSpectrumResponse,
  analysisOptionsOf,
  caseAnalysisType,
  isCaseType,
  isNotImplementedCaseType,
  continuationChainClassOf,
} from '@building-in-one/bio-struct-analysis'
import { runAnalysis } from '@building-in-one/bio-struct-orchestrator'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisOptions,
  AnalysisType,
  ArcLengthOutcome,
  AutoLocalAxis,
  BucklingOutcome,
  CaseMassSource,
  CaseOutcome,
  CaseResult,
  ChainSolveInput,
  ChainSolveResult,
  ElementCatenaryForce,
  ElementCatenaryShape,
  ElementEndDisplacements,
  ElementEndForceBasis,
  ElementInitialStrain,
  ElementInitialStrain2D,
  ElementSolidStress,
  ElementSolidStressSkip,
  ElementTensionMembraneForce,
  ElementLoad,
  ElementLocalEndForces,
  ElementTemperature,
  GroundMotionLoad,
  LoadCase,
  LoadEntry,
  ModalOutcome,
  ModalParticipation,
  NodeLocalAxes,
  NonlinearOutcome,
  NonlinearStepSnapshot,
  PDeltaOutcome,
  Provenance,
  ReleaseDof,
  Restraint,
  SolveOptions,
  SolveResult,
  SpectrumAmplitudeOmission,
  SpectrumOutcome,
  SpectrumModeForces,
  StagedSolveInput,
  StagedSolveResult,
  StagedSolveStageOutcome,
  StructSolverService,
  SolidStressPoint,
  TimeHistoryOutcome,
  TimeSeriesPoint,
} from '@building-in-one/bio-struct-analysis'

import { rectanglePrincipalMoments } from '@building-in-one/bio-struct-model'
import type { PrincipalMoments, Vector3 } from '@building-in-one/bio-struct-model'

import type {
  FemrsArcLengthResult,
  FemrsBucklingResult,
  FemrsModel,
  FemrsModalResult,
  FemrsModule,
  FemrsNonlinearResult,
  FemrsPDeltaResult,
  FemrsStagedModel,
  FemrsStaticResult,
  FemrsTransientResult,
} from './module.ts'
import {
  FemrsQueryUnavailableError,
  deriveFemrsRequirements,
  selectFemrsBackend,
} from './backend.ts'
import type {
  FemrsBackend,
  FemrsBackendModel,
  FemrsBackendPolicy,
  FemrsBackendSelection,
  FemrsLinearBatchCase,
  FemrsModelProgram,
  FemrsQueryKind,
} from './backend.ts'
import { WasmFemrsBackend } from './backend-wasm.ts'
import { effectiveThermalAlphas, resolveThermalScaling } from './thermal-alpha.ts'

/** 适配层选项。 */
export interface FemrsSolverOptions {
  /** 加载 femrs WASM 模块。模块形态随构建目标而异，故由调用方注入。 */
  readonly load?: () => FemrsModule | Promise<FemrsModule>
  /** 直接注入内核后端（WASM / 原生 sidecar）；与 `load` 二选一，优先本项。 */
  readonly backends?: readonly FemrsBackend[]
  /**
   * 后端策略：`auto`（缺省，native-first，求解开始前可回退 WASM）、
   * `native`（强制原生，不回退）、`wasm`（强制 WASM）。
   */
  readonly backendPolicy?: FemrsBackendPolicy
  /** 派生规则指纹，写进溯源信息。 */
  readonly derivationFingerprint?: string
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
 * `shell4` 自本任务起接通（内核 `addShell4` 早已存在，此前 BiO 侧没接）。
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
 * 它的端力是 SAP2000 局部 `(u, v, w)` 12 元组（`Link::local_end_forces`；零长
 * 且 `beta = 0` 时局部系与全局系重合），所以在两条路径里 `bases` 都标 `'local'`。
 * 它的**端位移**则走默认实现、是全局节点分量（`bases` 标 `'global'`）。
 *
 * `frame3d-plastic`（集中塑性铰，材料非线性）自文档层塑性铰接通：**只能**在
 * `nonlinear-static` 下使用（与共旋单元共用 `solveNonlinear` 的 Newton 路径），
 * 线性 / P-Δ 里出现会被显式拒绝。它的端力是**局部** 12 元组（与 `frame3d` 同口径），
 * 所以在两张端力表里都标 `'local'`。
 *
 * `plate3` / `membrane3`（P4.2b 三角纯板 / 纯膜）自"三角面接入"任务起接通：
 * 与四边形版同一套 props / 面荷载分量 / 路径门禁语义，只是内核入口换成 3 结点的
 * `addPlate3` / `addMembrane3`（DKT / CST）。共旋三角版
 * `plate3-corotational` / `membrane3-corotational` 只在 nonlinear-static /
 * arc-length 下使用。端力是**全局** 18 元组（3 结点 × 6），`bases = 'global'`。
 *
 * `shell3` / `shell3-corotational`（完整三角壳）与 `shell4` / `shell4-corotational`
 * 同一套能力：线性压力量 / 膜荷载 / 温度 / 面内初应变 / 几何刚度 / 模态，非线性
 * 用共旋版。端力是**全局** 18 元组（3 结点 × 6），`bases = 'global'`。
 */
export const FEMRS_SUPPORTED_TYPES = [
  'frame3d',
  FRAME3D_COROTATIONAL_ELEMENT_TYPE.id,
  FRAME3D_PLASTIC_ELEMENT_TYPE.id,
  TRUSS_COROTATIONAL_ELEMENT_TYPE.id,
  CABLE_ELEMENT_TYPE.id,
  SHELL3_ELEMENT_TYPE.id,
  SHELL3_COROTATIONAL_ELEMENT_TYPE.id,
  'shell4',
  SHELL4_COROTATIONAL_ELEMENT_TYPE.id,
  PLATE4_ELEMENT_TYPE.id,
  MEMBRANE4_ELEMENT_TYPE.id,
  PLATE3_ELEMENT_TYPE.id,
  MEMBRANE3_ELEMENT_TYPE.id,
  PLATE4_COROTATIONAL_ELEMENT_TYPE.id,
  MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id,
  PLATE3_COROTATIONAL_ELEMENT_TYPE.id,
  MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id,
  TENSION_MEMBRANE4_ELEMENT_TYPE.id,
  HEX8_ELEMENT_TYPE.id,
  HEX8_J2_ELEMENT_TYPE.id,
  HEX8_TL_ELEMENT_TYPE.id,
  TET4_ELEMENT_TYPE.id,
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

/** 非线性 Link 本构类型（`linear` / `coupled-linear` 之外的 v10 Link 属性类型）。 */
const NONLINEAR_LINK_PROPERTY_TYPES: ReadonlySet<string> = new Set(
  LINK_PROPERTY_TYPES.filter((type) => type !== 'linear' && type !== 'coupled-linear'),
)

/**
 * 非线性时程的内核积分缺省（`NonlinearTransientOptions::default`，与 wasm
 * `solveNonlinearTransient` 的缺省一致）：HHT-α 取 −0.05，每步 Newton 上限 30，
 * 相对残差容差 1e-8。文档 / IR 的时程 spec 目前没有这三个字段，因此按内核
 * 缺省传（不是"凭空造参数"，而是与内核同一默认值并显式写在这里）。
 */
const NONLINEAR_TRANSIENT_DEFAULTS = {
  alpha: -0.05,
  maxIter: 30,
  tolerance: 1e-8,
} as const

/** Link 的 `props` 是否携带 v10 扩展字段（决定走 addLinkEx 还是旧 addLink）。 */
function isExtendedLinkProps(props: Readonly<Record<string, unknown>>): boolean {
  return (
    props['linkPropertyId'] !== undefined ||
    props['linkPropertyType'] !== undefined ||
    props['coupledStiffness'] !== undefined ||
    props['coupledDamping'] !== undefined ||
    props['beta'] !== undefined ||
    props['axes'] !== undefined ||
    props['mass'] !== undefined ||
    props['rotInertia'] !== undefined ||
    props['weight'] !== undefined ||
    props['pDelta'] !== undefined ||
    props['frequencyDependent'] !== undefined ||
    props['fixed'] !== undefined ||
    props['linkGround'] === true ||
    props['directions'] !== undefined ||
    props['c1'] !== undefined
  )
}

/** Link 属性是否声明了任意 `nonlinear: true` 的方向。 */
function linkHasNonlinearDirections(props: Readonly<Record<string, unknown>>): boolean {
  const propertyType = props['linkPropertyType']
  if (
    typeof propertyType !== 'string' ||
    !NONLINEAR_LINK_PROPERTY_TYPES.has(propertyType)
  ) {
    return false
  }
  const directions = props['directions']
  if (typeof directions !== 'object' || directions === null || Array.isArray(directions)) {
    return false
  }
  return Object.values(directions as Record<string, unknown>).some(
    (direction) =>
      typeof direction === 'object' &&
      direction !== null &&
      (direction as Record<string, unknown>)['nonlinear'] === true,
  )
}

/** Link 是否有 `fixed: true` 的方向（内核用 MPC 实现，只在线性静力可用）。 */
function linkHasFixedDirections(props: Readonly<Record<string, unknown>>): boolean {
  const fixed = props['fixed']
  return Array.isArray(fixed) && fixed.some((value) => value === true)
}

/**
 * 阶段化非线性分析（T3）可以使用的单元类型。
 *
 * 内核 `StagedFemModel` 的建模器本身还支持 `frame3d`（线性弹性）、`truss`、
 * `cable`，但**本适配层在 `nonlinear-static` 下不接受线性弹性 / 直线索**：
 *
 *  - `frame3d`：切线在零构形上取一次就固定，放进"非线性"里等价于一根线性
 *    Euler–Bernoulli 梁——"算完了"却没有几何非线性（与一次性非线性路径的拒绝
 *    理由完全相同，见 `#buildGeometry` 的 `mode === 'nonlinear'` 分支）；
 *  - `truss`：BiO 的派生层**不产出**这种类型（没有对应的构件种类 / 单元声明）；
 *  - `cable`：BiO 现在派生的是悬链线索（`CatenaryCable`），不是直线 `Cable`。
 *    施工阶段用 `addCatenaryCableFromStrain` / `setCatenaryDistributedLoad`，
 *    由内核按阶段出生构形重算无应力长度，见 `#addStagedElement` 的 cable 分支。
 *
 * 线性壳 `shell3` / `shell4` 在集合里：内核阶段求解器对完整行为的线性壳支持
 * `u_act` 出生无应力。**共旋壳**（`shell3-corotational` / `shell4-corotational`）
 * 与 Link 不在集合里（阶段求解器没有对应的共旋 / 出生构形入口），显式拒绝。
 */
export const FEMRS_STAGED_TYPES = [
  FRAME3D_COROTATIONAL_ELEMENT_TYPE.id,
  FRAME3D_PLASTIC_ELEMENT_TYPE.id,
  TRUSS_COROTATIONAL_ELEMENT_TYPE.id,
  CABLE_ELEMENT_TYPE.id,
  SHELL3_ELEMENT_TYPE.id,
  SHELL4_ELEMENT_TYPE.id,
] as const

/** 阶段化支持的单元类型集合（查表用，避免每次 `includes`）。 */
const STAGED_TYPE_SET: ReadonlySet<string> = new Set(FEMRS_STAGED_TYPES)

/**
 * 阶段化建模前的能力检查：只允许 {@link FEMRS_STAGED_TYPES}。
 *
 * 每一次拒绝都点名"内核支持什么、BiO 为什么不接受"，而不是让内核抛一条
 * 没有上下文的 `NOT_IMPLEMENTED`——这是"不静默降级"的另一半：**显式失败也要可操作**。
 */
function assertStagedElementTypes(model: AnalysisModel): void {
  for (const element of model.elements) {
    if (STAGED_TYPE_SET.has(element.type)) continue
    if (isAnySolidElementType(element.type)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）是实体单元，但本次是「施工阶段 + nonlinear-static」：` +
          'P5.2 的实体只有一次性静力（线性 / 几何非线性 / 弧长）与线性实体的模态入口，' +
          '内核的阶段建模器没有实体单元（新体块的无应力安装构形也没有定义）。' +
          '改法：把分析类型改回 linear（体块必须一次激活），或删除施工阶段做一次性非线性分析。',
      )
    }
    if (isShellElementType(element.type) || isShell3ElementType(element.type)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）是共旋壳，但本次是「施工阶段 + nonlinear-static」：` +
          '内核阶段求解器只支持**线性**壳（Shell3 / Shell4）的 `u_act` 出生无应力；' +
          '共旋壳的阶段化没有内核入口（`staged_supported` 对共旋壳为 false）。' +
          '不会把共旋壳悄悄降级成线性壳。请把阶段模型的壳派生/写为线性 shell3 / shell4，' +
          '或改用一次性 nonlinear-static 求解，或把该面的阶段化需求改成线性壳计算。',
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
        `内核的阶段建模器提供杆系单元（共旋梁柱 / 塑性铰 / 桁架 / 索）与线性壳（Shell3 / Shell4），` +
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
      '非线性 / 阶段释放未实现——释放会改变单元刚体模式与安装构形 u_act 的采样，' +
      '内核的阶段建模器没有表达它的地方。请改用 linear 分析，或把铰接处拆成两个结点' +
      '（坐标错开，此时释放为 0，模型完全精确）。',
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
  // 结点局部轴（ADR-0057）不在这里判：它是**模型级**声明（`model.nodeAxes`），
  // 不是单条约束的属性。`solveStaged` 入口已经用 `assertNoNodeAxes` 在任何阶段
  // 模型构造之前拒绝（阶段化内核没有 `setNodeAxes`），所以逐条约束看不到轴。
}

/**
 * 工况级**强制节点位移**（`LoadCase.prescribedDisplacements`）的路径守卫。
 *
 * 只有 `linear` / `p-delta` 有施加位置：两者都用线性单元、**每个工况独立建模型**，
 * 建好模型后可以 `setConstraint`。其它路径（非线性 / 弧长 / 模态 / 屈曲 / 时程 /
 * 反应谱 / 施工阶段）没有"按工况指定位移"的入口——静默忽略会让"加了位移"与
 * "没加"结果完全一样，所以必须在求解前显式失败。
 *
 * 放在适配层（而不是只靠 IR 校验）是因为 `solve` / `solveCase` 是公开入口，
 * 调用方可以绕过校验直接解 IR。
 */
function assertNoPrescribedDisplacements(
  loadCase: Pick<AnalysisCase, 'name' | 'prescribedDisplacements'>,
  where: string,
): void {
  const entries = loadCase.prescribedDisplacements
  if (entries === undefined) return
  if (entries.length === 0) return
  throw new Error(
    `${where}不支持按工况的强制节点位移，但工况「${loadCase.name}」带 ` +
      `prescribedDisplacements（${entries.length} 条）：` +
      '非线性 / 弧长把位移与荷载一起放进 λ 路径，施工阶段走内核 StagedFemModel，' +
      '模态 / 屈曲 / 时程 / 反应谱入口也都不消费约束位移。' +
      '静默忽略会让位移看起来施加了、结果却与没加一样。' +
      '请改用 linear-static / p-delta，或删除该工况的强制位移后重算。',
  )
}

/**
 * `LoadCase.prescribedDisplacements` 的**累加后结果**（按 (结点, 自由度) 求和）。
 *
 * 为什么先累加再 `setConstraint`：内核 `setConstraint` 是**覆盖**语义，
 * 同一 (结点, 自由度) 的多条记录逐条调用只会留下最后一条（0.01 + 0.005
 * 变成 0.005），位移静默偏小且不报错。IR 契约规定多条按自由度线性累加。
 *
 * 返回 `undefined` = 本工况没有指定位移（不调用任何 `setConstraint`，
 * 与"把每个自由度都固定到 0"不同）。
 */
function aggregatePrescribedDisplacements(
  loadCase: AnalysisCase,
  dofs: number,
  nodeIds: ReadonlySet<number>,
): Map<string, { readonly node: number; readonly dof: number; readonly value: number }> | undefined {
  const entries = loadCase.prescribedDisplacements
  if (entries === undefined || entries.length === 0) return undefined
  const aggregated = new Map<
    string,
    { readonly node: number; readonly dof: number; readonly value: number }
  >()
  for (const [index, entry] of entries.entries()) {
    const label = `工况「${loadCase.name}」的 prescribedDisplacements 第 ${index + 1} 项`
    const node: unknown = entry.node
    if (typeof node !== 'number' || !Number.isInteger(node) || !nodeIds.has(node)) {
      throw new Error(
        `${label} 的结点 ${describeValue(node)} 不在模型结点里；` +
          '强制位移按派生后的结点号施加，请修正 IR 或重新派生。',
      )
    }
    const values: unknown = entry.values
    if (!Array.isArray(values) || values.length !== dofs) {
      throw new Error(
        `${label} 的 values 必须是长度 ${dofs} 的数组（每个自由度一个值），` +
          `实际 ${describeValue(values)}。长度不符会把位移施加到错误的自由度上。`,
      )
    }
    for (const [dof, value] of values.entries()) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(
          `${label} 的第 ${dof} 个分量 ${describeValue(value)} 不是有限数：` +
            'NaN / Infinity 会让整条位移向量变成 NaN。',
        )
      }
      if (value === 0) continue
      const key = `${node}:${dof}`
      const existing = aggregated.get(key)
      aggregated.set(
        key,
        existing === undefined ? { node, dof, value } : { ...existing, value: existing.value + value },
      )
    }
  }
  return aggregated.size === 0 ? undefined : aggregated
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
 * 地面运动方向 → 内核分量下标（`setGroundMotion(comp, …)`）。
 *
 * ADR-0026 §② 的方向是 `UX/UY/UZ`，内核要的是 `0/1/2`。映射只写在这里：
 * 调用点各自写 `dof === 'UX' ? 0 : …` 时，多一个分支就可能把 X 的地震波
 * 施加到 Y 上——结果"算出来了"，却是另一个方向的响应。
 */
const GROUND_MOTION_COMPONENTS: Readonly<Record<'UX' | 'UY' | 'UZ', number>> = {
  UX: 0,
  UY: 1,
  UZ: 2,
}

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
 * 结点局部坐标轴（ADR-0027）在**当前求解路径**上的能力声明。
 *
 * 内核 v1 只在线性静力（`solveStatic` / `solveStaticWithGravity`）里装配结点旋转；
 * 模态 / 屈曲 / 瞬态 / 非线性 / 弧长 / P-Δ / 施工阶段 / 影响线一旦检测到任一结点
 * 有局部轴就抛 `NOT_IMPLEMENTED`。适配层**在调用内核之前**按这张表拒绝，并且
 * 错误里带**路径名**——内核对"这是 BiO 的哪条业务路径"一无所知，它的
 * `NOT_IMPLEMENTED` 只能给出一句通用说明。
 *
 * 用对象而不是布尔值：`supported` 表达能力，`name` 表达"哪条路径"；两者在
 * 调用点必须成对给出，漏写路径名会直接是类型错误。
 */
interface NodeAxesPath {
  readonly supported: boolean
  /** 人读的路径名，进入错误文案。 */
  readonly name: string
}

/** 线性静力：唯一接受结点局部坐标轴的路径。 */
const NODE_AXES_LINEAR_STATIC: NodeAxesPath = { supported: true, name: '线性静力' }

/** 构造一条"不接受结点局部坐标轴"的求解路径声明。 */
function rejectNodeAxes(pathName: string): NodeAxesPath {
  return { supported: false, name: pathName }
}

/**
 * 结点局部坐标轴不被当前路径支持时的统一错误。
 *
 * 文案必须包含三件事（用户才能自己修）：
 *  1. **结点号**——模型里哪条支座带的轴；
 *  2. **路径名**——本次是什么分析（模态 / 屈曲 / …）；
 *  3. **能力边界 + 改法**——v1 只支持线性静力，可以改工况或删 axes。
 */
function nodeAxesUnsupportedError(node: number, pathName: string): Error {
  return new Error(
    `结点 ${node} 的支座带局部坐标轴（axes），但本次是${pathName}：` +
      'femrs 内核 v1 的结点局部坐标轴只支持线性静力（solveStatic / solveStaticWithGravity）；' +
      '模态、屈曲、瞬态、时程（含模态叠加）、非线性、P-Δ、弧长、施工阶段、影响线都会在' +
      '检测到局部轴时显式 NOT_IMPLEMENTED。半支持（按全局轴或只转一部分）会得到' +
      '"看起来算完、方向却错了"的结果，所以适配层在调用内核前就拒绝，绝不静默忽略 axes。' +
      '请把该工况改成 linear-static，或删除该支座的 axes（改用全局方向约束；' +
      '斜向约束可把方向分解到全局分量，或把构件与支座一起转到目标方向后建模）。',
  )
}

/**
 * 纯板 / 纯膜 + 结点局部坐标系（`model.nodeAxes`）的**互斥门禁**（P4.2）。
 *
 * 倾斜纯板 / 纯膜的结点局部基由内核按面法向**自动生成**；用户 `setNodeAxes`
 * 也在改变同一批结点的自由度基。内核遇到"自动基 + 用户基"同时存在会报
 * `NOT_IMPLEMENTED`，绝不静默选择其中一套。
 *
 * 适配层在装配前给出点名消息（内核文案只说结点/单元号，用户不知道是哪条业务
 * 规则），判据与内核一致：只要模型里有纯板 / 纯膜、且 `nodeAxes` 非空就拒绝。
 * 替代方案：去掉 nodeAxes（把斜向约束分解到全局分量），或把该面改成 shell。
 */
function assertNoPlateMembraneNodeAxes(
  model: { readonly elements: readonly AnalysisElement[]; readonly nodeAxes?: readonly NodeLocalAxes[] },
  pathLabel: string,
): void {
  if (!model.elements.some((element) => isPlateMembraneElementType(element.type))) return
  const declared = model.nodeAxes ?? []
  if (declared.length === 0) return
  const nodes = declared.map((entry) => entry.node)
  throw new Error(
    `plate-membrane-restraint-axes-unsupported: ${pathLabel} 的模型同时含纯板 / 纯膜与` +
      `结点局部坐标系（结点 ${nodes.join('、')} 的 nodeAxes）：` +
      '内核自动局部基与用户结点局部轴互斥；请去掉 nodeAxes 或改用 shell。' +
      '倾斜纯板 / 纯膜的结点局部基由内核按面法向自动生成（无需输入、结果里以 ' +
      'autoLocalAxes 透出），用户 nodeAxes 会与它冲突（内核报 NOT_IMPLEMENTED，' +
      '不会静默覆盖任意一套）。需要斜向支座时请把方向分解到全局分量，' +
      '或把该面改成 shell（完整壳支持倾斜面、且不与自动基冲突）。适配层不会静默忽略 nodeAxes。',
  )
}

/**
 * 老 WASM 产物缺少 `setNodeAxes` 导出时的统一错误。
 *
 * 这是"内核产物过旧"的唯一可操作提示：不重建产物就无法把轴交给内核，而按全局轴
 * 求解会静默算错，因此必须显式失败（不能因为"导出不存在"就跳过 axes）。
 */
function nodeAxesCapabilityMissingError(nodes: readonly number[]): Error {
  return new Error(
    `结点 ${nodes.join('、')} 的支座带局部坐标轴（axes），但当前加载的 femrs WASM 产物` +
      '没有 `setNodeAxes` 导出：适配层无法把局部轴交给内核。继续求解只能按全局轴算，' +
      '斜向约束会静默错误，因此这里显式拒绝。' +
      '这通常说明 WASM 产物是旧内核构建的。请重建 femrs 的产物：' +
      'cd crates/fem-wasm && wasm-pack build --target nodejs --release --no-opt --out-dir pkg --out-name femrs；' +
      '或联系管理员安装与新内核匹配的求解组件。',
  )
}

/**
 * 从可能是任意运行时值的对象里读字符串字段。
 *
 * `solveCase` 接收的是**公共 IR**，可以被手写 JSON / 第三方直接构造：`spec`
 * 缺字段或不是对象时，直接读 `spec.method` 会抛原生 TypeError，把"该工况不
 * 支持局部轴"变成"程序崩了"。这里统一返回 `undefined`，让后面的 IR 校验给出
 * "spec 非法"的可操作说明。
 */
function readOptionalString(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' ? field : undefined
}

/**
 * 任何**非线性静力**工况都拒绝结点局部坐标轴（ADR-0027 §②）。
 *
 * 为什么在 `solveCase` 入口就判、而不是等各 `#solve*` 走到 `#applyRestraints`：
 * 一些工况类型在到达约束装配之前就会被别的守卫拦下（施工阶段走 `solveStaged`、
 * 移动荷载 / 稳态 / PSD 目前 NOT_IMPLEMENTED、时程的模态叠加 / 非线性时程也是），
 * 那些守卫的文案不包含"局部坐标轴"。用户真正需要先知道的是"带 axes 的模型在
 * 这条路径上不支持"——否则他会按提示去改一个别的问题，改完仍然算不了。
 *
 * 返回 `undefined` = 线性静力（接受）；返回字符串 = 拒绝时的路径名。
 */
function nodeAxesPathNameOfCase(loadCase: AnalysisCase): string | undefined {
  if (loadCase.type === 'linear-static') return undefined
  if (loadCase.type === 'staged-construction') return '施工阶段（staged-construction）'
  if (isNotImplementedCaseType(loadCase.type)) {
    return loadCase.type === 'moving-load'
      ? '影响线 / 移动荷载（moving-load）'
      : `${CASE_TYPE_LABELS[loadCase.type]}（${loadCase.type}）`
  }
  if (loadCase.type === 'time-history') {
    // IR 可被手改：spec 缺字段时这里读坏值不能抛 TypeError，交给后面的 IR
    // 校验报"spec 非法"才是可操作的错误。
    if (readOptionalString(loadCase.spec, 'method') === 'modal') {
      return '时程分析（method=modal，模态叠加）'
    }
    if (readOptionalString(loadCase.spec, 'linearity') === 'nonlinear') {
      return '非线性时程分析（time-history，linearity=nonlinear）'
    }
    return '时程分析（time-history）'
  }
  switch (loadCase.type) {
    case 'modal':
      return '模态分析（modal）'
    case 'response-spectrum':
      return '反应谱分析（response-spectrum，内部先解模态）'
    case 'buckling':
      return '屈曲分析（buckling）'
    case 'nonlinear-static':
      switch (readOptionalString(loadCase.spec, 'solution') ?? 'standard') {
        case 'p-delta':
          return 'P-Δ（二阶）分析（p-delta）'
        case 'arc-length':
          return '弧长法（arc-length）'
        case 'displacement-control':
          return '位移控制 / pushover（nonlinear-static displacement-control）'
        case 'standard':
          return '几何非线性静力（nonlinear-static）'
      }
  }
}

/**
 * 纯板 / 纯膜的**分析路径门禁**（ADR-0029 §2.6 / P4.2）。
 *
 * 可用路径只有两条：`linear` / `modal`（线性 `plate4` / `membrane4`）与
 * `nonlinear-static` / `arc-length`（共旋 `plate4-corotational` /
 * `membrane4-corotational`）。这里按**本次工况的分析类型**分两段判：
 *
 *  - 非线性 / 弧长：**线性**纯板膜显式拒绝（内核 ensure_no_linear_plate_or_membrane）；
 *  - 其余（P-Δ / 屈曲 / 时程 / 反应谱 / 施工阶段 / pushover）：所有纯板膜都拒绝
 *    （没有几何刚度 / 动力基准 / 阶段安装构形）。
 *
 * 放在 `#solveOneCase` 的入口而不是各 `#solve*` 里：所有路径都经过这里，
 * 少一处漏加就会变成"某条路径静默按线性算"。
 */
function assertNoPlateMembraneForPath(
  model: { readonly elements: readonly AnalysisElement[] },
  analysisType: string,
  pathLabel: string,
): void {
  const surfaces = model.elements.filter((element) =>
    isPlateMembraneElementType(element.type),
  )
  if (surfaces.length === 0) return
  const sampleOf = (elements: readonly AnalysisElement[]): string =>
    elements
      .slice(0, 5)
      .map((element) => `${element.id}（${element.type}）`)
      .join('、') + (elements.length > 5 ? ` 等 ${elements.length} 个` : '')

  const nonlinearPath = analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  if (nonlinearPath) {
    const linear = surfaces.filter((element) => isLinearPlateMembraneElementType(element.type))
    if (linear.length === 0) return
    throw new Error(
      `[NOT_IMPLEMENTED] ${pathLabel} 对**线性**纯板 / 纯膜显式拒绝：模型里有 ` +
        `${sampleOf(linear)}。线性 plate4 / membrane4 只有小位移刚度，` +
        '内核在这两条路径上只接受共旋版（plate4-corotational / membrane4-corotational）。' +
        '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
        '请改用共旋版本（派生层会按分析类型自动选型），或把工况改成 linear-static / modal。',
    )
  }
  throw new Error(
    `[NOT_IMPLEMENTED] ${pathLabel} 对纯板 / 纯膜显式拒绝：模型里有 ${sampleOf(surfaces)}。` +
      '纯板 / 纯膜只支持 **线性静力 / 模态**（线性 plate4 / membrane4）与 ' +
      '**非线性静力 / 弧长**（共旋 plate4-corotational / membrane4-corotational）。' +
      'P-Δ / 屈曲没有纯板膜的几何刚度入口（需要面内预应力请用 shell4；共旋版的几何刚度' +
      '已含在一致切线里，用增量加载代替线性屈曲）；时程 / 反应谱 / 施工阶段没有板膜装配路径。' +
      '请改用上述路径，或把相关面的行为改回 shell。',
  )
}

/**
 * 实体单元 + 结点局部坐标系（`model.nodeAxes`）的**互斥门禁**（ADR-0030 D3/P5.1）。
 *
 * 6 自由度含实体模型里，实体结点没有转动自由度：`rx/ry/rz` 由内核按
 * **全局分量**做零刚度自动约束。结点局部轴会改变自由度基，自动约束的判据
 * （哪一列对角为零、哪一列隐式固定）就不再是全局分量——内核因此把整条
 * "自动约束 + 局部轴"组合显式拒绝。内核文案是 P4.1 时期的
 * "纯板/纯膜不支持结点局部轴"，对实体模型会误导用户，所以适配层先给出实体专属消息。
 *
 * 判据与内核一致：只要模型里**有实体单元**（hex8 / tet4 / hex8-tl）且 `nodeAxes`
 * 非空，就拒绝（内核只在 `suppressed` 非空时检查，而 6 自由度实体一定让
 * `suppressed` 非空）。
 * 替代方案：
 *  - 删除该结点的 `nodeAxes`，把斜向约束分解到全局分量；
 *  - 或把该结点改用框架 / 壳承接（框架提供转动刚度，转动分量不再被自动约束）；
 *  - 方向约束（斜向支座）归 P5.2。
 */
function assertNoSolidNodeAxes(
  model: { readonly elements: readonly AnalysisElement[]; readonly nodeAxes?: readonly NodeLocalAxes[] },
  pathLabel: string,
): void {
  if (!model.elements.some((element) => isAnySolidElementType(element.type))) return
  const declared = model.nodeAxes ?? []
  if (declared.length === 0) return
  const nodes = declared.map((entry) => entry.node)
  throw new Error(
    `solid-node-axes-unsupported: ${pathLabel} 的模型同时含实体单元（hex8 / tet4 / hex8-tl）与` +
      `结点局部坐标系（结点 ${nodes.join('、')} 的 nodeAxes）：` +
      '实体结点的转动分量靠内核"零刚度自动约束"隐式固定，而自动约束按**全局分量**判定；' +
      '结点局部轴会改变自由度基，两者互斥（内核会直接拒绝，且文案是 P4.1 纯板 / 纯膜的，' +
      '对实体模型会误导）。替代方案：' +
      '① 删除该结点的 nodeAxes，把斜向约束分解到全局分量；' +
      '② 或把该结点改用框架 / 壳承接（框架提供转动刚度，转动分量不再被自动约束）；' +
      '③ 方向约束（斜向支座）归 P5.2。适配层不会静默忽略 nodeAxes。',
  )
}

/**
 * 实体单元的**分析路径门禁**（P5.2 / ADR-0040 §2；P5.2b / ADR-0049）。
 *
 * | 分析类型 | 线性 `hex8` / `tet4` | `hex8-tl` | `hex8-j2` |
 * |---|---|---|---|
 * | linear | ✅ | ✅（零构形切线 = 线性实体） | ❌（内核无 solveStatic 入口） |
 * | nonlinear-static / arc-length | ❌ → 点名改派 | ✅ | ✅ |
 * | modal | ✅ | ❌（无 TL 一致质量） | ❌（无模态状态量） |
 * | buckling / p-delta / time-history / response-spectrum | ❌ | ❌ | ❌ |
 *
 * 派生层已经按分析类型选型，正常文档不会走到被拒的组合；但 `AnalysisModel` 是
 * 求解器的权威输入、可以由调用方手写（或换一套派生规则），所以适配层必须再判
 * 一次，且点名**单元、路径、改法**，而不是把内核的通用错误抛给用户。
 *
 * 放在 `#solveOneCase` 入口（所有单工况路径都经过它）；`solveStaged` /
 * `solveChain` 是另外的入口，各自也有门禁。
 */
function assertNoSolidForPath(
  model: { readonly elements: readonly AnalysisElement[] },
  pathLabel: string,
  analysisType: string,
): void {
  const solids = model.elements.filter((element) => isAnySolidElementType(element.type))
  if (solids.length === 0) return
  const describe = (element: AnalysisElement): string => `${element.id}（${element.type}）`
  const sample = solids.slice(0, 5).map(describe).join('、')
  const more = solids.length > 5 ? ` 等 ${solids.length} 个` : ''
  const j2 = solids.filter((element) => isHex8J2ElementType(element.type))
  const tl = solids.filter((element) => isHex8TlElementType(element.type))

  // 几何 + 材料耦合未实现：两种非线性实体不能共用一张单元表。
  if (tl.length > 0 && j2.length > 0) {
    throw new Error(
      `[NOT_IMPLEMENTED] ${pathLabel} 的模型同时含几何非线性实体（hex8-tl）与材料非线性实体` +
        `（hex8-j2）：几何 + 材料耦合（有限应变 J2）本期未实现，内核显式拒绝混用。` +
        '一份模型只能选一种非线性；请把它们拆成两份模型。',
    )
  }

  if (analysisType === 'linear') {
    // 线性静力：线性实体与 hex8_tl 都可以（零构形切线一致）；hex8_j2 没有线性入口。
    if (j2.length === 0) return
    throw new Error(
      `[NOT_IMPLEMENTED] ${pathLabel} 对材料非线性实体显式拒绝：模型里有 ` +
        `${j2.slice(0, 5).map(describe).join('、')}${j2.length > 5 ? ` 等 ${j2.length} 个` : ''}。` +
        '内核 solveStatic 对 hex8_j2 报 NOT_IMPLEMENTED——J2 单元只有非线性静力 / 弧长入口。' +
        '请把该工况改成 nonlinear-static / arc-length，或把实体改回线性 hex8 / tet4 做线性分析。',
    )
  }

  if (analysisType === 'nonlinear-static' || analysisType === 'arc-length') {
    const linear = solids.filter((element) => isSolidElementType(element.type))
    if (linear.length === 0) return
    const linearSample = linear.slice(0, 5).map(describe).join('、')
    const linearMore = linear.length > 5 ? ` 等 ${linear.length} 个` : ''
    const hasTet4 = linear.some((element) => element.type === TET4_ELEMENT_TYPE.id)
    throw new Error(
      `[NOT_IMPLEMENTED] ${pathLabel} 对**线性**实体单元显式拒绝：模型里有 ` +
        `${linearSample}${linearMore}。非线性 / 弧长只接受几何非线性实体 ` +
        `${HEX8_TL_ELEMENT_TYPE.id} 或材料非线性实体 ${HEX8_J2_ELEMENT_TYPE.id}` +
        '（线性实体的切线在零构形取一次就固定，跑非线性等价于小位移解）。' +
        (hasTet4
          ? '⚠️ tet4 没有非线性版本（hex8_tl / hex8_j2 只覆盖六面体）：请把四面体改成 8 顶点六面体，或改用线性静力。'
          : '请重新派生（nonlinear-static / arc-length 下 8 顶点体块会派生 hex8-tl / hex8-j2），或改用线性静力。') +
        `其余 ${sample} 中的非线性实体可以继续。`,
    )
  }

  if (analysisType === 'modal') {
    if (tl.length === 0 && j2.length === 0) return
    throw new Error(
      `[NOT_IMPLEMENTED] ${pathLabel} 对非线性实体显式拒绝：模型里有 ` +
        `${[...tl, ...j2].slice(0, 5).map(describe).join('、')}` +
        `${tl.length + j2.length > 5 ? ` 等 ${tl.length + j2.length} 个` : ''}。` +
        `内核没有 ${HEX8_TL_ELEMENT_TYPE.id} 的一致质量 / 预应力模态语义，也没有 J2 单元的` +
        '模态状态量，频率会缺一块质量（偏高）且结果看起来正常。' +
        '请把模态与非线性拆成两份模型（模态用线性实体 hex8 / tet4），或把模态工况改成线性静力。',
    )
  }

  throw new Error(
    `[NOT_IMPLEMENTED] ${pathLabel} 对实体单元显式拒绝：模型里有 ${sample}${more}。` +
      '实体的可用路径只有线性静力 / 几何非线性静力（standard）/ 材料非线性静力 / 弧长，' +
      '以及线性实体的模态；屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段都没有实体装配路径。' +
      '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
      '请改用 linear-static / nonlinear-static / arc-length / modal，或把实体单元移出该路径。',
  )
}

/**
 * 路径不支持结点局部轴时，在**任何内核调用之前**拒绝（附结点号）。
 *
 * 判据是模型级的 `model.nodeAxes`：IR 已经保证每个结点至多一条，所以"有没有轴"
 * 与"哪条约束带轴"无关。声明了哪怕一个结点就拒绝——半支持（只按全局轴算一部分）
 * 会得到"看起来算完、方向却错了"的结果。
 */
function assertNoNodeAxes(model: AnalysisModel, pathName: string): void {
  const first = (model.nodeAxes ?? [])[0]
  if (first === undefined) return
  throw nodeAxesUnsupportedError(first.node, pathName)
}

/**
 * **单工况求解视图**：把"公共 IR（结点 / 单元 / 约束 / 工况表）"适配成
 * "一条工况 + 它的求解参数"。
 *
 * ## 为什么要有这层内部视图
 *
 * 内核入口按**分析类型**分派（`solveModal` / `solveNonlinear` / `solveTransient` …），
 * 而 v4 的分析类型在**工况**上（ADR-0024 §1）。既有的全部装配代码（`#buildGeometry`
 * / `#applyLoads` / `#applyRestraints` / 各 `#solve*`）都按"一个模型一种分析、
 * 一条参考工况"写的——它们本身是对的，错的只是"分析类型从模型读"。
 *
 * 这层视图只做**投影**，不改写任何数值语义：
 *  - `loadCases` = 这一条工况（内核入口一次只解一条）；
 *  - `analysisType` = `caseAnalysisType(该工况)`（nonlinear-static 的 solution
 *    也在这里收敛成内核入口类型：p-delta / arc-length / nonlinear-static）；
 *  - `analysisOptions` = `analysisOptionsOf(该工况, 模型工况表)`（spec → 求解参数
 *    的唯一映射；反应谱在 `maxModes` 缺省时据此沿用 `modalCase` 的 `numModes`）。
 *
 * 它是**私有的**：对外契约（`AnalysisModel` / `SolveResult`）没有模型级分析类型。
 * 视图只活在 `solveCase` 内部，不参与 `hashAnalysisModel`——哈希绑定的是
 * **含 spec 的公共 IR**（换 `numModes` / `dt` 必然变哈希）。
 */
interface CaseSolveView extends AnalysisModel {
  readonly loadCases: readonly AnalysisCase[]
  readonly analysisType: AnalysisType
  readonly analysisOptions: AnalysisOptions
}

/** 由公共 IR + 一条工况构造求解视图（见 {@link CaseSolveView}）。 */
function caseSolveView(model: AnalysisModel, loadCase: AnalysisCase): CaseSolveView {
  return {
    ...model,
    // 一条工况：内核入口一次只解一条参考工况；多条时由编排层分别调用。
    loadCases: [loadCase],
    analysisType: caseAnalysisType(loadCase),
    analysisOptions: analysisOptionsOf(loadCase, model.cases),
  }
}

/**
 * 一次顶层求解（`solve`）内的模态结果缓存。
 *
 * 反应谱由 TS 侧按模态结果组合；同一模型里多个方向 / 多条谱工况的模态部分
 * 完全相同。缓存以**当前顶层求解的输入哈希**为作用域，条目键再区分请求阶数
 * 与有效质量源——阶数或质量源不同的结果绝不复用。
 */
interface ModalReuseScope {
  readonly inputHash: string
  /** key = inputHash + 请求阶数 + 有效质量源；value = 含逐模力的内核原始模态结果。 */
  readonly entries: Map<string, FemrsModalResult>
  /**
   * 可以顺带请求逐模力的模态工况：被某条 RSA 以**相同请求阶数 / 有效质量源**
   * 引用，算出来的模态结果能直接供该 RSA 复用。没有这种引用时不为模态工况
   * 多算逐模力，保持普通模态分析的既有开销与行为。
   */
  readonly modeForceSeedCases: ReadonlySet<string>
}

/**
 * 一次顶层 `solve()` 内共享的预检结果。
 *
 * 批量路径先算完所有工况结果，但 `runAnalysis` **仍会逐工况回调
 * `solveCase`**；`solveCase` 的 `#preflight` 会再算整模型哈希与 IR 校验。
 * 6 工况就是 8 次全模型 canonicalize + 6 次 validateAnalysisModel——在
 * 大模型上比内核本身还贵。这里把同一次顶层求解的哈希 / 类型支持 / IR 校验
 * 结果复用，每项只算一次；直接的 `solveCase` / `solveChain` 不建立作用域，
 * 仍然独立校验。
 */
interface PreflightMemo {
  readonly model: AnalysisModel
  readonly inputHash: string
  support?: ReturnType<typeof checkTypeSupport>
  validation?: ReturnType<typeof validateAnalysisModel>
}

/**
 * 有效质量源的稳定键。
 *
 * 缺省质量源与显式 `{ selfWeight: true, nodalMasses: [] }` 质量矩阵相同，必须
 * 视为同源；`nodalMasses` 已按结点求和，这里再按结点排序，避免等价质量源
 * 只因条目顺序不同而错过复用。
 */
function effectiveMassSourceKeyOf(massSource: CaseMassSource | undefined): string {
  const selfWeight = massSource?.selfWeight !== false
  const nodalMasses = [...(massSource?.nodalMasses ?? [])]
    .map((entry) => ({ node: entry.node, values: [...entry.values] }))
    .sort((left, right) => left.node - right.node)
  return JSON.stringify({ selfWeight, nodalMasses })
}

function modalReuseKeyOf(
  inputHash: string,
  requestedModes: number,
  massSource: CaseMassSource | undefined,
  modalOptions: AnalysisOptions['modal'],
): string {
  return (
    `${inputHash}|${requestedModes}|${effectiveMassSourceKeyOf(massSource)}|` +
    modalSolverOptionsKeyOf(modalOptions)
  )
}

/**
 * 模态子空间迭代参数的稳定键（B-06）。
 *
 * 缺省值按 {@link DEFAULT_MODAL_OPTIONS} 归一化：`tolerance: undefined` 与
 * 显式写 `1e-10` 对内核是同一个请求，必须得到同一个键；不同容差 / 迭代上限 /
 * 子空间维数则必须得到不同键，否则模态 seed 结果会被错误复用给另一组参数
 * 的反应谱——频率与组合幅值都会悄悄对不上。
 */
function modalSolverOptionsKeyOf(options: AnalysisOptions['modal']): string {
  return JSON.stringify({
    tolerance: options?.tolerance ?? DEFAULT_MODAL_OPTIONS.tolerance,
    maxIter: options?.maxIter ?? DEFAULT_MODAL_OPTIONS.maxIter,
    subspaceExtra: options?.subspaceExtra ?? DEFAULT_MODAL_OPTIONS.subspaceExtra,
  })
}

/**
 * 找出"被 RSA 以相同阶数 / 有效质量源引用"的模态工况名。
 *
 * 只有命中这里的模态工况才额外请求 `includeModeForces`，让它算出的结果
 * 可直接喂给引用它的 RSA；阶数或质量源不一致时保持普通的 `solveModal`
 * （不请求逐模力），避免为不会被复用的结果增加开销。
 */
/**
 * 请求工况及其依赖闭包（供模态 seed 限定与回归测试）。
 *
 * `buildCaseGraphFrom` 对**每一条依赖边**产出一个同名 node（例如同时有
 * `continuesFrom` 与 `modalCase` 时有两个 node）；这里必须按 name 合并所有
 * `dependsOn`，不能用后一个 node 覆盖前一个。
 */
export function caseDependencyClosureOf(
  model: AnalysisModel,
  requestedCaseNames: readonly string[],
): ReadonlySet<string> {
  const graph = buildCaseGraphFrom(model.cases, model.combinations)
  const dependencies = new Map<string, Set<string>>()
  for (const node of graph.nodes) {
    if (node.kind !== 'case') continue
    const set = dependencies.get(node.name) ?? new Set<string>()
    for (const dependency of node.dependsOn) set.add(dependency)
    dependencies.set(node.name, set)
  }
  const closure = new Set<string>()
  const pending = [...requestedCaseNames]
  while (pending.length > 0) {
    const name = pending.pop()
    if (name === undefined || closure.has(name)) continue
    closure.add(name)
    for (const dependency of dependencies.get(name) ?? []) {
      if (!closure.has(dependency)) pending.push(dependency)
    }
  }
  return closure
}

function modalForceSeedCaseNamesOf(
  model: AnalysisModel,
  requestedCaseNames?: readonly string[],
): ReadonlySet<string> {
  const cases = model.cases ?? []
  // 只统计本次实际会执行的工况（含依赖闭包）：`solve({caseName:'模态'})` 时
  // 模型里即使存在同阶 RSA，也不该为模态工况白算逐模力。
  const requested =
    requestedCaseNames === undefined
      ? undefined
      : caseDependencyClosureOf(model, requestedCaseNames)
  const modalCases = new Map<string, AnalysisCase>()
  for (const loadCase of cases) {
    if (loadCase.type === 'modal') modalCases.set(loadCase.name, loadCase)
  }
  const names = new Set<string>()
  for (const loadCase of cases) {
    if (requested !== undefined && !requested.has(loadCase.name)) continue
    if (loadCase.type !== 'response-spectrum') continue
    const modalCase = modalCases.get(loadCase.spec.modalCase)
    if (modalCase === undefined) continue
    const rsaOptions = analysisOptionsOf(loadCase, cases)
    const spectrumOptions = rsaOptions.responseSpectrum
    if (spectrumOptions === undefined) continue
    const requestedModes =
      spectrumOptions.maxModes ?? rsaOptions.numModes ?? DEFAULT_MODAL_COUNT
    const modalModes = analysisOptionsOf(modalCase).numModes ?? DEFAULT_MODAL_COUNT
    if (requestedModes !== modalModes) continue
    // 参数不同的模态结果不能互相充当 seed：反应谱必须用与所引用模态工况
    // 完全相同的一组收敛参数，否则复用的频率 / 振型与它自己重算的结果不同。
    if (
      modalSolverOptionsKeyOf(rsaOptions.modal) !==
      modalSolverOptionsKeyOf(analysisOptionsOf(modalCase).modal)
    ) {
      continue
    }
    if (
      effectiveMassSourceKeyOf(loadCase.massSource) !==
      effectiveMassSourceKeyOf(modalCase.massSource)
    ) {
      continue
    }
    names.add(modalCase.name)
  }
  return names
}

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
  readonly #backends: readonly FemrsBackend[]
  readonly #policy: FemrsBackendPolicy
  #version = 'unknown'
  /** `solve()` / `solveChain()` / `solveStaged()` 在本次顶层调用中钉住的后端选择。 */
  #pinned: FemrsBackendSelection | undefined
  #lastSelection: FemrsBackendSelection | undefined
  /** 最近一次 `#preflight` 算出的模型输入哈希（缓存作用域匹配用）。 */
  #lastInputHash: string | undefined
  /** 仅在一次顶层 `solve()` 期间存在；复用整模型哈希 / 类型支持 / IR 校验。 */
  #preflightMemo: PreflightMemo | undefined
  /** 仅在一次 `solve()` 顶层调用期间存在；直接 `solveCase` 不复用缓存。 */
  #modalReuse: ModalReuseScope | undefined
  /**
   * 本次顶层 `solve()` 预计算的线性静力批量结果（按工况名）。
   *
   * 只在 `#withPinnedSelection` 的一次调用内有效；`#solveCaseStatic` 命中它时
   * 跳过逐工况建模 / 求解。失败 / 不满足条件时为 undefined，自动回到原路径。
   */
  #linearBatchResults: ReadonlyMap<string, CaseResult> | undefined
  /** 顶层 `solve()` 的运行令牌：模态缓存作用域与后端选择都是实例级状态。 */
  #solveInProgress = false
  /** 顶层 `solve()` 调编排层回调 `this.solveCase` / `this.solveChain` 时的同步重入令牌。 */
  #reentrantChildPermit = false

  /** 求解器版本，加载模块后才有确定值。 */
  get solverVersion(): string {
    return this.#version
  }

  constructor(options: FemrsSolverOptions) {
    this.#options = options
    const backends =
      options.backends !== undefined && options.backends.length > 0
        ? [...options.backends]
        : options.load === undefined
          ? []
          : [new WasmFemrsBackend({ load: options.load })]
    if (backends.length === 0) {
      throw new Error(
        'femrs 求解器缺少内核后端：请提供 `load()`（WASM 内核）或 `backends`（WASM / 原生）。',
      )
    }
    this.#backends = backends
    this.#policy = options.backendPolicy ?? 'auto'
    // frame3d 的能力声明只有一份，放在契约包里（`FRAME3D_ELEMENT_TYPE`）：
    // 派生层的 local-x 早失败守卫与这里的 IR 校验都读它，适配层不再另写一份。
    this.#types.register(FRAME3D_ELEMENT_TYPE)
    // 壳的能力声明只有一份，放在契约包里（`SHELL4_ELEMENT_TYPE`）：
    // 派生层据此产出 props 与面荷载分量，这里据此做 IR 校验。
    // `loadComponents = 3` / `supportedLoadComponents = [0, 1, 2]` 是内核
    // "面内牵引（setShellMembraneLoad）+ 法向压力（addShell4 的 pressure）"
    // 两个独立入口的如实表达。
    this.#types.register(SHELL4_ELEMENT_TYPE)
    // 三角壳（P6.2 / ADR-0038）：能力声明同样只有一份（契约包）。内核入口
    // `addShell3(id, nodes[3], E, ν, t, density, pressure?)` 的压力 / 膜荷载 /
    // 密度 / 温度 / 面内初应变 / 几何刚度与 `addShell4` 对齐；非线性用下方
    // 共旋三角壳。
    this.#types.register(SHELL3_ELEMENT_TYPE)
    // 共旋三角壳：与线性三角壳同一套 props / 面荷载分量，差别只在几何非线性
    // 与必须走 nonlinear-static / arc-length 入口。
    this.#types.register(SHELL3_COROTATIONAL_ELEMENT_TYPE)
    // 共旋壳：与线性壳同一套 props / 面荷载分量语义（内核两份入口逐位对齐），
    // 差别只在"几何非线性"与"必须走非线性 / 弧长入口"。声明同样只有一份。
    this.#types.register(SHELL4_COROTATIONAL_ELEMENT_TYPE)
    // P4.1 纯板 / 纯膜：能力声明同样只有一份（契约包）。分量能力（plate 只收
    // 法向压力、membrane 只收面内牵引；温度分量同理）由声明决定，派生 / IR
    // 校验 / 适配层都读它，不在各处另写清单。
    this.#types.register(PLATE4_ELEMENT_TYPE)
    this.#types.register(MEMBRANE4_ELEMENT_TYPE)
    // P4.2b 三角纯板 / 纯膜：与四边形版同一套 props / 分量语义，只是内核入口
    // 换成 3 结点的 addPlate3 / addMembrane3（DKT / CST）。声明同样只有一份。
    this.#types.register(PLATE3_ELEMENT_TYPE)
    this.#types.register(MEMBRANE3_ELEMENT_TYPE)
    // P4.2 共旋纯板 / 纯膜：与线性版同一套 props / 分量语义，只在
    // nonlinear-static / arc-length 下使用（路径门禁在 #solveOneCase / #buildGeometry）。
    this.#types.register(PLATE4_COROTATIONAL_ELEMENT_TYPE)
    this.#types.register(MEMBRANE4_COROTATIONAL_ELEMENT_TYPE)
    // P4.2b 共旋三角纯板 / 纯膜：同上，内核入口 addPlate3Corotational /
    // addMembrane3Corotational。
    this.#types.register(PLATE3_COROTATIONAL_ELEMENT_TYPE)
    this.#types.register(MEMBRANE3_COROTATIONAL_ELEMENT_TYPE)
    // P4-B 张拉膜：元素级只拉 + 预张力 + 几何非线性，只允许 nonlinear-static。
    this.#types.register(TENSION_MEMBRANE4_ELEMENT_TYPE)
    // P5.1 实体单元（hex8 / tet4）：能力声明只有一份（契约包）。没有分布荷载
    // 分量（loadComponents = 0），IR 校验据此拒绝任何 ElementLoad。
    this.#types.register(HEX8_ELEMENT_TYPE)
    // 几何非线性实体 hex8_tl（P5.2）：与 hex8 同结点数 / 同 props；只在
    // 非线性 / 弧长（以及线性静力）里使用，路径门禁在 `#solveOneCase` / `#buildGeometry`。
    this.#types.register(HEX8_J2_ELEMENT_TYPE)
    this.#types.register(HEX8_TL_ELEMENT_TYPE)
    this.#types.register(TET4_ELEMENT_TYPE)
    // 共旋单元的能力声明同样只有一份（契约包）。它们只在 nonlinear-static 下可用：
    // 用在哪条分析路径由本适配层的 `#buildGeometry` 把关，类型声明只表达
    // 分量语义与必需属性。
    this.#types.register(FRAME3D_COROTATIONAL_ELEMENT_TYPE)
    this.#types.register(TRUSS_COROTATIONAL_ELEMENT_TYPE)
    // 只受拉索（P4-A）：只在 nonlinear-static 下可用（路径门禁在
    // `#buildGeometry` 与本文件的 `#assertLinear...` 处）。
    this.#types.register(CABLE_ELEMENT_TYPE)
    // 集中塑性铰（材料非线性）同样只在 nonlinear-static 下可用；requiredProps
    // 里的 `plastic` 是 4 个铰容量 + 硬化比，由派生层写入（见 derive.ts）。
    this.#types.register(FRAME3D_PLASTIC_ELEMENT_TYPE)
    // Link：声明只有一份（契约包），派生与 IR 校验都按它判断
    // "几个结点 / 几个荷载分量 / 需要哪些 props"，适配层不再另写一份。
    this.#types.register(LINK_ELEMENT_TYPE)
  }

  /**
   * **跑全部请求工况**（便捷入口）。
   *
   * 内部就是编排层：`runAnalysis` 建依赖图、按拓扑序逐工况调 {@link solveCase}、
   * 最后合成组合。这样"单工况"与"跑全部"共享同一条分派与同一份组合实现，
   * 不存在"两个入口算出两套数"。
   *
   * 错误口径：全部请求工况都没能完成时**抛出第一条原始错误**（单工况调用的常见
   * 情形，调用方期望 `rejects`）；只要有一条完成就返回部分结果 + `statuses` /
   * `problems`——失败不中断整批（ADR-0024 §2），但"一条都没成"返回空结果会让
   * 调用方以为"没有工况"，所以必须抛。
   */
  async #withExclusiveSolve<T>(entryName: string, fn: () => Promise<T>): Promise<T> {
    if (this.#solveInProgress) {
      throw new Error(
        `femrs 求解器不支持并发 ${entryName}()：上一次顶层求解尚未结束。` +
          '请等待它完成后再发起，或为并发请求使用独立的 FemrsSolver 实例。',
      )
    }
    this.#solveInProgress = true
    try {
      return await fn()
    } finally {
      this.#solveInProgress = false
    }
  }

  /** 按本次请求的目标工况依赖闭包收窄能力推导视图，避免少量工况的求解被其它工况特性阻塞。 */
  #capabilityScopeModel(
    model: AnalysisModel,
    caseNames: readonly string[] | undefined,
  ): AnalysisModel {
    if (
      caseNames === undefined ||
      caseNames.length === 0 ||
      model.cases === undefined ||
      model.cases.length === 0
    ) {
      return model
    }
    const known = new Set(model.cases.map((candidate) => candidate.name))
    const requested = caseNames.filter((name) => known.has(name))
    if (requested.length === 0) return model
    const closure = caseDependencyClosureOf(model, requested)
    const scopedCases = model.cases.filter((candidate) => closure.has(candidate.name))
    return scopedCases.length === 0 ? model : { ...model, cases: scopedCases }
  }

  async solve(model: AnalysisModel, options: SolveOptions = {}): Promise<SolveResult> {
    return this.#withExclusiveSolve('solve', async () => {
      // 与重构前一致：哈希（纯 CPU）必须先于内核加载。`runAnalysis` 也会再算一次
      // （同一个纯函数）；这里提前一次是为了让"IR 不可哈希"在启动原生 sidecar /
      // 加载 WASM 之前失败。
      const inputHash = hashAnalysisModel(model)
      const requestedCaseNames =
        options.caseNames ?? (options.caseName === undefined ? undefined : [options.caseName])
      // 一次顶层求解只选一个后端，并在整个 `runAnalysis` 期间钉住：组合若跨内核
      // 混算，数值口径与溯源都不可解释（见设计文档 §4.2）。
      const capabilityModel = this.#capabilityScopeModel(model, requestedCaseNames)
      const selection = await this.#selectBackend(
        capabilityModel,
        this.#analysesOfModel(capabilityModel),
      )
      return await this.#withPinnedSelection(selection, async () => {
        // 模态缓存只在本次顶层求解内有效：不跨 `solve()` 调用、不跨模型 / 哈希。
        const previousModalReuse = this.#modalReuse
        const previousLinearBatchResults = this.#linearBatchResults
        const previousPreflightMemo = this.#preflightMemo
        this.#preflightMemo = { model, inputHash }
        this.#modalReuse = {
          inputHash,
          entries: new Map(),
          modeForceSeedCases: modalForceSeedCaseNamesOf(
            model,
            requestedCaseNames,
          ),
        }
        // 编排层通过 `this.solveCase` / `this.solveChain` 回调当前求解器（保留实例/测试覆盖钩子），
        // 仅在同步分派瞬间授予一次性重入令牌，既不自锁又拦截一切外部并发调用。
        const solverSelf = this
        const invokeChild = <T>(call: () => Promise<T>): Promise<T> => {
          this.#reentrantChildPermit = true
          try {
            return call()
          } finally {
            this.#reentrantChildPermit = false
          }
        }
        // 先跑一次类型支持与 IR 校验（结果写进 #preflightMemo，后续 solveCase 直接复用）：
        // 避免非法模型白跑一次原生建模 + solve.batch 再被回退拒绝。
        const preSupport = this.#preflightMemo?.support ?? checkTypeSupport(model, this.#types)
        if (this.#preflightMemo !== undefined && this.#preflightMemo.support === undefined) {
          this.#preflightMemo.support = preSupport
        }
        const preValidation = preSupport.ok
          ? (this.#preflightMemo?.validation ?? validateAnalysisModel(model, this.#types))
          : undefined
        if (
          this.#preflightMemo !== undefined &&
          this.#preflightMemo.validation === undefined &&
          preValidation !== undefined
        ) {
          this.#preflightMemo.validation = preValidation
        }
        const preValid =
          preSupport.ok &&
          preValidation !== undefined &&
          !preValidation.issues.some((issue) => issue.severity !== 'warning')
        // 线性静力批量是本次 `solve()` 的优化路径：一旦可用，后面的
        // `runAnalysis → solveCase` 会直接取走每工况结果，仍由编排层负责依赖图、
        // 组合与状态表。失败 / 不满足条件时返回 undefined，调用方无感回退逐工况；
        // 批量本身不改变任何数值口径。
        this.#linearBatchResults = preValid
          ? await this.#prepareLinearBatch(selection.backend, model, requestedCaseNames)
          : undefined
        const internalDriver: Parameters<typeof runAnalysis>[0] = {
          solverId: this.solverId,
          get solverVersion() {
            return solverSelf.solverVersion
          },
          supportedTypes: this.supportedTypes,
          solve: (m: AnalysisModel, o?: SolveOptions) => this.solve(m, o),
          solveCase: (m: AnalysisModel, c: string, o?: SolveOptions) =>
            invokeChild(() => this.solveCase(m, c, o)),
          solveChain: (i: ChainSolveInput, o?: SolveOptions) =>
            invokeChild(() => this.solveChain(i, o)),
        }
        try {
          const result = await runAnalysis(internalDriver, model, options)
          if (
            Object.keys(result.cases).length === 0 &&
            Object.keys(result.combinations).length === 0
          ) {
            const first = Object.values(result.problems)[0]
            if (first !== undefined) throw new Error(first.message)
          }
          // 编排层只知道 solverId / solverVersion / inputHash；**适配层自己的**溯源
          // （派生指纹、代码哈希）只有这里知道。丢掉了就再也没处补：
          // provenance 的用途正是"这份结果由哪个实现、哪份派生算的"。
          return {
            ...result,
            provenance: this.#provenance(result.provenance.inputHash, result.provenance.elementTypes),
          }
        } finally {
          this.#preflightMemo = previousPreflightMemo
          this.#modalReuse = previousModalReuse
          this.#linearBatchResults = previousLinearBatchResults
        }
      })
    })
  }

  /**
   * **单工况求解**（ADR-0024 §2 的编排单元）。
   *
   * 分派链：
   *
   * ```text
   * solveCase(model, caseName)
   *   → 找工况（找不到显式失败）
   *   → 续算：P4 之前拒绝（绝不再从零算）
   *   → 未实现类型：拒绝（编排层也会先拦）
   *   → 公共校验（哈希 / 单元类型 / IR 自洽）
   *   → caseSolveView → 按 caseAnalysisType 分派到既有内核入口
   * ```
   *
   * `inputHash` 用**公共 IR**（含该工况的 `spec`）计算：换 `numModes` /
   * `referenceCase` / `dt` 必然改变哈希，旧结果才能正确过期。
   * 错误原文原样冒泡——各分支的消息由内核能力边界决定，统一改写成"求解失败"
   * 会把"为什么算不了"抹掉。
   */
  async solveCase(
    model: AnalysisModel,
    caseName: string,
    options: SolveOptions = {},
  ): Promise<CaseOutcome> {
    if (this.#reentrantChildPermit) {
      this.#reentrantChildPermit = false
      return this.#solveCaseInternal(model, caseName, options)
    }
    return this.#withExclusiveSolve('solveCase', () =>
      this.#solveCaseInternal(model, caseName, options),
    )
  }

  async #solveCaseInternal(
    model: AnalysisModel,
    caseName: string,
    _options: SolveOptions = {},
  ): Promise<CaseOutcome> {
    const loadCase = (model.cases ?? []).find((candidate) => candidate.name === caseName)
    if (loadCase === undefined) {
      const available = (model.cases ?? []).map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `模型中没有工况 ${JSON.stringify(caseName)}；` +
          (available.length === 0 ? '当前模型没有任何工况。' : `现有工况：${available.join('、')}。`),
      )
    }
    // ADR-0027：结点局部坐标轴 v1 只支持线性静力。放在**所有**其它检查之前——
    // 后面有几条守卫（未实现工况类型 / 施工阶段转入口 / 时程模态叠加）会先报
    // 自己的错误，那些文案不含"局部坐标轴"，用户会按错误的提示去改。
    const axesPathName = nodeAxesPathNameOfCase(loadCase)
    if (axesPathName !== undefined) assertNoNodeAxes(model, axesPathName)
    if (!isCaseType(loadCase.type)) {
      throw new Error(
        `工况 ${JSON.stringify(caseName)} 的类型 ${String(loadCase.type)} 不被本程序识别；` +
          '可用类型：linear-static / nonlinear-static / staged-construction / modal / ' +
          'response-spectrum / buckling / time-history。',
      )
    }
    if (isNotImplementedCaseType(loadCase.type)) {
      throw new Error(
        `工况 ${JSON.stringify(caseName)} 的类型 ${loadCase.type} 尚未实现（NOT_IMPLEMENTED）：` +
          '不会按线性静力凑合算。',
      )
    }
    if (loadCase.continuesFrom !== undefined) {
      // 编排层只会对链的**链头**单独调本入口；带 continuesFrom 的工况走到这里说明
      // 调用方绕过了链（或直接解 IR）。单工况入口拿不到前置末态，从零算会把
      // "继承末态"偷换成"独立加载"——这是 ADR-0024 §5 明令禁止的静默降级。
      throw new Error(
        `工况 ${JSON.stringify(caseName)} 声明了 continuesFrom=${JSON.stringify(loadCase.continuesFrom)}：` +
          '单工况入口拿不到前置工况的末态，从零计算会把"继承末态"偷换成"独立加载"。' +
          '续算链必须整条交给 `solveChain` 执行（P4，内核工况步 + 材料状态跨步传递）。',
      )
    }
    // 时程的模态叠加（`method: 'modal'`）仍需显式拒绝：内核入口只做直接积分。
    // `linearity: 'nonlinear'` 自 fem-rs 0.4.0 起走 `solveNonlinearTransient`
    // （见 `#solveTimeHistory`）；旧产物缺该入口时在那里显式失败，绝不退回线性
    // `solveTransient`。
    if (loadCase.type === 'time-history') {
      if (loadCase.spec.method === 'modal') {
        throw new Error(
          `时程工况 ${JSON.stringify(caseName)} 使用 method='modal'（模态叠加 / FNA）：` +
            'femrs 的 solveTransient 是**直接积分**入口，没有模态叠加；' +
            '按直接积分算会得到另一套数值却自称模态法结果。请改用 method: \'direct\'，或等模态叠加落地。',
        )
      }
    }
    if (loadCase.type === 'staged-construction') {
      throw new Error(
        `工况 ${JSON.stringify(caseName)} 是施工阶段（staged-construction）：` +
          '阶段序列由 `solveStaged` 一次算完（阶段之间的状态传递与安装构形必须由内核处理），' +
          '不能用单工况入口逐阶段独立求解。请通过阶段化入口执行，或删除阶段工况。',
      )
    }
    // 工况级强制节点位移只支持 linear / p-delta。放在入口统一判定：模态 / 屈曲 /
    // 时程 / 反应谱的 `#solve*` 各自还有守卫，但入口这一道能保证单工况调用
    // （编排层走的就是它）不会被"看起来算了"掩盖。
    const prescribedPath = caseAnalysisType(loadCase)
    if (prescribedPath !== 'linear' && prescribedPath !== 'p-delta') {
      assertNoPrescribedDisplacements(loadCase, `分析类型 ${prescribedPath}`)
    }

    const { backend } = await this.#preflight(model, [caseAnalysisType(loadCase)], {
      capabilityModel: this.#capabilityScopeModel(model, [caseName]),
    })
    const view = caseSolveView(model, loadCase)
    return this.#solveOneCase(backend, view)
  }

  /**
   * 公共预检：输入哈希、内核加载、单元类型支持、IR 自洽性。
   *
   * 放在**每条工况求解之前**而不是每批一次：
   *  - `solveCase` 是公开入口，调用方可以只解一条（编排层就是这么用的），
   *    不能依赖"某次 solve() 已经校验过"；
   *  - 早失败：模型不自洽时不应该先跑完一条工况再报。
   *
   * 但顶层 `solve()` 内部，`runAnalysis` 会逐工况回调 `solveCase`；大模型上
   * 整模型 canonicalize/hash 与 IR 校验不是可忽略的线性扫描。`solve()`
   * 因此建立一次 `#preflightMemo`，让同一次求解内的哈希、类型支持与 IR 校验
   * 只算一次；公开的直接调用没有这个作用域，仍然独立预检。
   */
  async #preflight(
    model: AnalysisModel,
    analyses: readonly AnalysisType[],
    options: { readonly staged?: boolean; readonly capabilityModel?: AnalysisModel } = {},
  ): Promise<{ readonly backend: FemrsBackend; readonly inputHash: string }> {
    const memo = this.#preflightMemo?.model === model ? this.#preflightMemo : undefined
    // 实体 + 结点局部轴互斥：必须在内核装配前拒绝，否则内核会把一条
    // "P4.1 纯板/纯膜"的文案抛给实体模型的用户。
    assertNoSolidNodeAxes(model, '分析')
    // 纯板 / 纯膜 + 结点局部轴互斥（P4.2）：倾斜面的自动局部基与 setNodeAxes
    // 会互相覆盖；在内核装配前给出可操作消息。
    assertNoPlateMembraneNodeAxes(model, '分析')
    // 先算哈希：IR 里若混入 Map/Date/类实例，立刻失败，而不是算完才发现。
    // 同一次顶层 solve 的批量结果仍会经 runAnalysis 逐工况回调 solveCase；
    // 这里复用顶层 solve 已算出的哈希，避免把 90 MB 级模型重复规范化 6 次。
    const inputHash = memo?.inputHash ?? hashAnalysisModel(model)
    this.#lastInputHash = inputHash
    const selection = await this.#selectBackend(
      options.capabilityModel ?? model,
      analyses,
      options,
    )
    const info = await selection.backend.ensureReady()
    this.#lastSelection = selection
    this.#version = info.kernelVersion

    const support = memo?.support ?? checkTypeSupport(model, this.#types)
    if (memo !== undefined && memo.support === undefined) memo.support = support
    if (!support.ok) {
      throw new Error(
        `femrs 不支持这些单元类型: ${support.missing.join(', ')}。` +
          `femrs 当前只提供 ${FEMRS_SUPPORTED_TYPES.join(', ')}。`,
      )
    }
    const validation =
      memo?.validation ?? validateAnalysisModel(model, this.#types)
    if (memo !== undefined && memo.validation === undefined) memo.validation = validation
    const validationErrors = validation.issues.filter((issue) => issue.severity !== 'warning')
    if (validationErrors.length > 0) {
      const detail = validationErrors.map((i) => `${i.code}: ${i.message}`).join('; ')
      throw new Error(`分析模型不自洽，拒绝求解：${detail}`)
    }
    return { backend: selection.backend, inputHash }
  }

  /**
   * 按**求解视图**的分派（既有 `#solve*` 装配的入口）。
   *
   * 这里不复制任何数值逻辑：每个分支只是把"既有方法返回的旧形状"包成
   * `CaseOutcome`（判别联合），并保留各分支原本的结果字段。
   */
  async #solveOneCase(backend: FemrsBackend, view: CaseSolveView): Promise<CaseOutcome> {
    if (view.analysisType !== 'linear' && view.analysisType !== 'modal') {
      assertNoPlateMembraneForPath(view, view.analysisType, `分析类型 ${view.analysisType}`)
    }
    // 实体门禁对**所有**分析类型都要跑：linear 全放行、nonlinear/arc-length 只放行
    // hex8-tl、modal 只放行线性实体、其余一律拒绝。
    assertNoSolidForPath(view, `分析类型 ${view.analysisType}`, view.analysisType)
    // 刚性连接（MPC）只在内核的**静力线性**装配里生效：模态 / 屈曲 / 时程 /
    // 反应谱 / P-Δ / 非线性 / 弧长 / 施工阶段都没有 MPC 入口。模型级 `mpcs`
    // 可能来自一份同时含线性与非线性工况的 IR——按**当前工况**判，而不是
    // 让一条非线化工况把整份模型的所有工况都判死（用户仍能先算线性工况）。
    if ((view.mpcs ?? []).length > 0 && view.analysisType !== 'linear') {
      throw new Error(
        `[NOT_IMPLEMENTED] 分析类型 ${view.analysisType} 不支持刚性连接（MPC）：` +
          '内核 addMPC 只在**静力线性**装配里生效；模态 / 屈曲 / 时程 / 反应谱 / ' +
          'P-Δ / 非线性 / 弧长 / 施工阶段都没有对应的约束一致化。' +
          '请把该工况改成 linear-static，或删掉刚性连接（注意：删掉后两端按**铰接**传力，' +
          '不是刚接；实体-框架的弯矩刚接还需要多点运动学 MPC）。',
      )
    }
    // Link 的 fixed 方向由内核 `addLinkEx` 内部的模型 MPC 实现（u2 = u1），
    // 与刚性连接同一限制：只有线性静力（`linear`）支持 MPC。其余路径必须
    // 显式拒绝，不能把 fixed 当普通刚度（那会少约束、结果偏软且不报错）。
    const fixedLinkIds = view.elements
      .filter(
        (element) =>
          element.type === LINK_ELEMENT_TYPE.id &&
          linkHasFixedDirections(element.props ?? {}),
      )
      .map((element) => element.id)
    if (fixedLinkIds.length > 0 && view.analysisType !== 'linear') {
      throw new Error(
        `[NOT_IMPLEMENTED] 分析类型 ${view.analysisType} 不支持 Link 的 fixed 方向` +
          `（单元 ${fixedLinkIds.slice(0, 5).join('、')}${fixedLinkIds.length > 5 ? ' 等' : ''}）：` +
          'femrs 的 fixed 用模型 MPC 实现（两边相对变形固结），内核只在**线性静力**装配里' +
          '支持 MPC；模态 / 屈曲 / 时程 / 反应谱 / P-Δ / 非线性 / 弧长都没有对应约束一致化。' +
          '请把该工况改成 linear-static，或把 fixed 方向改成一个很大的有效刚度（显式近似，' +
          '不是强约束；不要误以为它与 fixed 等价）。',
      )
    }
    switch (view.analysisType) {
      case 'linear':
        return { kind: 'static', result: await this.#solveCaseStatic(backend, view) }
      case 'modal':
        return { kind: 'modal', modal: await this.#solveModal(backend, view, {}) }
      case 'buckling':
        return { kind: 'buckling', buckling: await this.#solveBuckling(backend, view, {}) }
      case 'time-history':
        return {
          kind: 'time-history',
          timeHistory: await this.#solveTimeHistory(backend, view, {}),
        }
      case 'response-spectrum':
        return {
          kind: 'response-spectrum',
          responseSpectrum: await this.#solveResponseSpectrum(backend, view, {}),
        }
      case 'nonlinear-static': {
        const outcome = await this.#solveNonlinearStatic(backend, view, {})
        const result = outcome.cases[view.loadCases[0]?.name ?? '']
        if (result === undefined) {
          throw new Error(
            '几何非线性静力没有产出参考工况结果：适配层内部不一致，请报告这个缺陷。',
          )
        }
        return { kind: 'nonlinear', result, nonlinear: outcome.nonlinear }
      }
      case 'p-delta': {
        const outcome = await this.#solvePDelta(backend, view, {})
        const result = outcome.cases[view.loadCases[0]?.name ?? '']
        if (result === undefined) {
          throw new Error('P-Δ 分析没有产出参考工况结果：适配层内部不一致，请报告这个缺陷。')
        }
        return { kind: 'p-delta', result, pDelta: outcome.pDelta }
      }
      case 'arc-length': {
        const outcome = await this.#solveArcLength(backend, view, {})
        const result = outcome.cases[view.loadCases[0]?.name ?? '']
        if (result === undefined) {
          throw new Error('弧长法分析没有产出参考工况结果：适配层内部不一致，请报告这个缺陷。')
        }
        return { kind: 'arc-length', result, arcLength: outcome.arcLength }
      }
      case 'pushover':
        throw new Error(
          '位移控制（pushover）工况尚未接通求解器入口：nonlinear-static 的 ' +
            "solution: 'displacement-control' 需要目标位移与侧向力模式，内核当前没有对应入口。" +
            '请改用 standard / p-delta / arc-length，或等 pushover 落地。',
        )
    }
  }

  /** 线性静力：解**一条**工况（组合由编排层做，不在求解器里叠加）。 */
  async #solveCaseStatic(backend: FemrsBackend, view: CaseSolveView): Promise<CaseResult> {
    const loadCase = view.loadCases[0]
    if (loadCase === undefined) {
      throw new Error('线性静力求解缺少工况：求解视图必须恰好含一条工况。')
    }
    // 本次顶层 `solve()` 已用多列 RHS 一次算完的工况：直接取结果。校验 / 依赖图 /
    // 组合仍由 `runAnalysis` 与每工况 `#preflight` 把关；预检失败时这里根本走不到。
    const cached = this.#linearBatchResults?.get(loadCase.name)
    if (cached !== undefined) return cached
    return this.#solveCase(backend, view, loadCase)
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
   *    悬链线索的分布荷载走内核 `setCatenaryDistributedLoad`（全局 N/m、沿无应力
   *    弧长），不折算成节点力；
   * 5. 结点荷载：`addLoad` **只加本阶段新增的**（内核语义：增量）。
   *
   * ## 阶段自重与悬链线索
   *
   * `beginStage(gravity)` 的内核语义是**增量**：只对本阶段新激活单元调用
   * `Element::self_weight`。悬链线索的 `density` 由 `#addStagedElement` 传入；内核在
   * 出生钩子里按实际安装弦长重算无应力原长，并把 `−ρAg` 写成恒定分布 dead load
   * （2D 沿 −y、3D 沿 −z），不走节点等效。旧单元自重在其出生阶段已计入，不重复。
   * 其它单元的 `density` 是否传入取决于各 `add*` 入口的契约（当前本适配层只为
   * cable 传）；缺 density 时内核自重为 0。
   *
   * 适配层照内核契约传 `beginStage(gravity·g)`（系数 × 重力加速度），不自己折算成
   * 结点力（ADR-0022 §二④：自重装配只有内核一份实现，重写必然漂移）。
   *
   * ## 结果口径
   *
   * 返回**逐阶段累计量**（内核就是累计量），不折算增量：增量 = 相邻两阶段相减，
   * 由编排层做（`StagedAnalysisRun.incremental`）。端力从内核阶段结果的
   * `element_forces` 逐阶段切片（`stagedStageEndForces`），并用本适配层把框架 udl
   * 折算成节点荷载的那份折算量扣减；旧产物缺字段时缺省，不补 0、不在外部按位移复算。
   * **映射边界**：单阶段（无安装构形偏移）与全悬链线索多阶段序列映射端力；含
   * u_act 单元（共旋 / 桁架等）的多阶段序列暂不映射——内核用位移偏移表示安装
   * 初始转动时，阶段端力与实际安装几何存在已知偏差（见 `canMapStagedEndForces`）。
   */
  async solveStaged(
    input: StagedSolveInput,
    options: SolveOptions = {},
  ): Promise<StagedSolveResult> {
    return this.#withExclusiveSolve('solveStaged', () =>
      this.#solveStagedInternal(input, options),
    )
  }

  async #solveStagedInternal(
    input: StagedSolveInput,
    _options: SolveOptions = {},
  ): Promise<StagedSolveResult> {
    const fullModel = input.model
    // 实体 + 局部轴互斥：先给出实体专属消息（阶段化本身也会拒绝实体，
    // 但"为什么 axes 不行"与"为什么实体不能阶段化"是两件事，先报前者）。
    assertNoSolidNodeAxes(fullModel, '施工阶段（staged-construction）')
    // ADR-0057：结点局部轴是模型级声明（model.nodeAxes），阶段化入口没有
    // setNodeAxes（`StagedFemModel` 也不该被悄悄当成全局轴模型算）。在任何内核
    // 调用 / 阶段模型构造之前就拒绝，并点名结点。
    assertNoNodeAxes(fullModel, '施工阶段（staged-construction，solveStaged）')
    // P4.1：纯板 / 纯膜的阶段化没有内核入口，显式拒绝（不能按线性阶段凑合）。
    assertNoPlateMembraneForPath(fullModel, 'staged-construction', '施工阶段（staged-construction）')
    // 刚性连接（MPC）在阶段建模器里没有入口：内核 StagedFemModel 只接受
    // fixNode / 单元级约束，MPC 需要每次装配后重建（阶段拆除 / 新增都会改变约束集）。
    if ((fullModel.mpcs ?? []).length > 0) {
      throw new Error(
        '[NOT_IMPLEMENTED] 施工阶段（staged-construction）不支持刚性连接（MPC）：' +
          '阶段建模器没有 addMPC 入口，且阶段间的约束集变化没有定义。' +
          '请改用一次性的 linear-static / nonlinear-static，或把刚性连接改成共用结点（= 铰接）。',
      )
    }
    // ── 0. 分析类型：阶段化只有非线性静力走这条入口 ──────────────
    // v4 没有模型级分析类型（ADR-0024 §1）：阶段序列走内核入口的判据是
    // "模型里有一条 nonlinear-static 工况"。线性阶段化是编排层逐阶段 `solve`
    // （T2），不走这里；其它类型没有阶段语义。
    const nonlinearCase = (fullModel.cases ?? []).find(
      (candidate) => isCaseType(candidate.type) && caseAnalysisType(candidate) === 'nonlinear-static',
    )
    const analysisType: AnalysisType = nonlinearCase === undefined ? 'linear' : 'nonlinear-static'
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
    // 端力映射边界：单阶段没有安装构形偏移（u_act = 0），与一次性端力逐位一致；
    // 全悬链线索模型不使用 u_act，阶段端力由实际位移恢复。含共旋/桁架等 u_act
    // 单元的多阶段序列，在内核按"位移偏移"表示安装初始转动时，阶段端力与
    // 实际安装几何不一致（自检现场：两层柱 2% 偏差）。这类序列先不映射端力，
    // 避免把不一致的弯矩交给下游；待内核用安装几何作为单元参考后自动放开。
    const canMapStagedEndForces =
      input.stages.length === 1 ||
      input.stages.every((stage) =>
        stage.model.elements.every((element) => isCableElementType(element.type)),
      )
    // 阶段化只有零位移约束：`StagedFemModel.fixNode` 没有"按阶段施加指定位移"的
    // 入口（内核明确要求对每个阶段单独 solve_static_nonlinear_from）。工况级
    // 强制位移必须在任何阶段模型构造之前拒绝，而不是留一个"约束丢了"的解。
    for (const candidate of fullModel.cases ?? []) {
      assertNoPrescribedDisplacements(candidate, '施工阶段（staged-construction）')
    }
    for (const stage of input.stages) {
      for (const candidate of stage.model.cases ?? []) {
        assertNoPrescribedDisplacements(
          candidate,
          `施工阶段「${stage.name}」（staged-construction）`,
        )
      }
    }

    // ── 1. 输入哈希：绑定**有序阶段序列**（早失败，复用给 provenance） ──
    const inputHash = hashStagedAnalysis(input.stages)
    const selection = await this.#selectBackend(fullModel, ['nonlinear-static'], {
      staged: true,
    })
    const info = await selection.backend.ensureReady()
    this.#lastSelection = selection
    this.#version = info.kernelVersion
    const backend = selection.backend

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
    const stagedModel = backend.createStagedModel?.(dofs)
    if (stagedModel === undefined) {
      const subject =
        backend.kind === 'wasm'
          ? '当前 femrs 产物没有 `StagedFemModel`'
          : '当前原生 femrs 后端没有可用的阶段建模入口'
      throw new Error(
        `${subject}：这个内核版本不支持非线性阶段化。` +
          '本适配层需要 `StagedFemModel`（对应内核 `solve_staged_nonlinear`）。' +
          '不会退回"逐阶段 solve"——那会丢掉安装构形 u_act 与塑性铰状态，' +
          '结果看起来完整却物理错误。',
      )
    }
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
    // Bio 把共旋 / 塑性铰框架的 udl 折算成了节点死荷载（`dense`）。端力恢复
    // 需要用同一份折算量把这些单元的 f_equiv 扣掉，否则自由端会留下假端力。
    // 旧单元的折算量在它出生的阶段产生，之后每个阶段都要继续扣。
    const cumulativeFrameDeadLoads = new Map<number, FrameDeadLoad>()
    const frameDeadLoadsByStage: ReadonlyMap<number, FrameDeadLoad>[] = []

    for (const stage of input.stages) {
      const stageModel = stage.model
      const loadCases = stageModel.cases ?? []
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
      const gravityFilter =
        incrementalCase === undefined
          ? undefined
          : this.#gravityElementFilter(stageModel, incrementalCase)
      const distributedLoads = elementDistributedLoadByElement(incrementalCase)
      const catenaryLoads = catenaryDistributedLoadByElement(incrementalCase, stageModel)
      const shellSurfaceLoads = elementShellSurfaceLoadByElement(incrementalCase)
      const stagedShellIds = new Set(
        stageModel.elements
          .filter(
            (element) =>
              element.type === SHELL3_ELEMENT_TYPE.id || element.type === SHELL4_ELEMENT_TYPE.id,
          )
          .map((element) => element.id),
      )
      const newElements = stageModel.elements.filter(
        (element) => !previousElementIds.has(element.id),
      )
      const newElementIds = new Set(newElements.map((element) => element.id))
      // `gravityElements` 只作用于被列入单元的自重；若本阶段新增单元均不在白名单里，
      // 不对本阶段新单元施加重力。
      const stageHasGravityOnNew =
        gravityFactor !== 0 &&
        (gravityFilter === undefined ||
          newElements.some((element) => gravityFilter.has(element.id)))
      // 悬链线索的 density 已由 #addStagedElement 传入；其它单元按各自入口现状。
      stagedModel.beginStage(stageHasGravityOnNew ? gravityFactor * gravityAcceleration : 0)
      // 旧单元在本阶段**不能**再被施加分布荷载：内核的 udl 是单元属性、只在出生阶段
      // 计入增量（后来加 / 改会出现在 f_int 里却不在 F_prev 里，等于凭空多一份内力）。
      for (const elementId of distributedLoads.keys()) {
        if (newElementIds.has(elementId)) continue
        const element = stageModel.elements.find((candidate) => candidate.id === elementId)
        // 索的全局线荷载走 `catenaryLoads`，下面用索专属文案报。
        if (element !== undefined && isCableElementType(element.type)) continue
        throw new Error(
          `施工阶段「${stage.name}」给前序阶段已建成的单元 ${elementId} 施加了分布荷载：` +
            '内核的阶段求解把单元分布荷载当作**出生阶段**的属性（`setFrameLoad` 在每个阶段模型里' +
            '重放，但增量荷载只取新增单元的 `f_equiv`），后期再加会只进内力、不进外荷载，' +
            '等于凭空多一份约束力。请把该荷载移到单元出生的阶段。',
        )
      }
      for (const elementId of catenaryLoads.keys()) {
        if (newElementIds.has(elementId)) continue
        throw new Error(
          `施工阶段「${stage.name}」给前序阶段已建成的索单元 ${elementId} 施加了悬链线索荷载：` +
            '内核的阶段求解把单元分布荷载当作**出生阶段**的属性，后期再加只会进索内力、' +
            '不进阶段增量外荷载。请把该线荷载移到索单元出生的阶段。',
        )
      }
      for (const elementId of shellSurfaceLoads.keys()) {
        if (!stagedShellIds.has(elementId)) continue
        if (newElementIds.has(elementId)) continue
        throw new Error(
          `施工阶段「${stage.name}」给前序阶段已建成的壳单元 ${elementId} 施加了面荷载：` +
            '内核的阶段求解把壳的压力 / 膜荷载当作**出生阶段**的单元属性，后期再加只会进内力、' +
            '不进阶段增量外荷载。请把该面荷载移到壳单元出生的阶段。',
        )
      }
      if ((incrementalCase?.elementPointLoads ?? []).length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」带悬链线索内集中荷载（elementPointLoads）：` +
            '内核的阶段建模器没有索内集中力入口（StagedFemModel 没有 setCatenaryPointLoads）。' +
            '请把该集中荷载折算成结点力、移到索单元出生的阶段，或改用一次性分析。',
        )
      }
      if ((incrementalCase?.temperatureLoads ?? []).length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」带温度荷载：内核的阶段建模器没有温度入口` +
            '（`StagedFemModel` 没有 `setTemperature`），阶段化温度无法表达。' +
            '请把温度荷载放到一次性分析，或从阶段工况里去掉。',
        )
      }
      if ((incrementalCase?.initialStrainLoads ?? []).length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」带初始应变荷载（预应力）：内核的阶段建模器没有初应变入口` +
            '（`StagedFemModel` 没有 `setElementInitialStrain`），阶段化预应力无法表达。' +
            '请把应变荷载放到一次性分析，或从阶段工况里去掉。',
        )
      }
      if ((incrementalCase?.initialStrain2DLoads ?? []).length > 0) {
        throw new Error(
          `施工阶段「${stage.name}」带面内初始应变荷载（面应变 / 面内预应力）：` +
            '内核的阶段建模器没有壳 / 膜面内初应变入口（`StagedFemModel` 没有 ' +
            '`setElementInitialStrain2D`），阶段化面内预应力无法表达。' +
            '请把面应变荷载放到一次性分析，或从阶段工况里去掉。',
        )
      }

      // 坐标表（单元构造与死荷载折算都要）。
      const coords = new Map<number, Vector3>()
      for (const node of stageModel.nodes) {
        coords.set(node.id, [node.coords[0], node.coords[1], node.coords[2]])
      }
      const dense = new Map<number, FrameDeadLoad>()
      for (const element of newElements) {
        this.#addStagedElement(
          stagedModel,
          element,
          coords,
          distributedLoads,
          catenaryLoads,
          dense,
          shellSurfaceLoads,
          gravityFilter,
        )
      }
      for (const [elementId, correction] of dense) {
        cumulativeFrameDeadLoads.set(elementId, correction)
      }
      frameDeadLoadsByStage.push(new Map(cumulativeFrameDeadLoads))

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
    if (nonlinearCase === undefined) {
      throw new Error(
        '阶段化求解缺少 nonlinear-static 工况：内核入口需要它的增量 / 收敛参数。',
      )
    }
    const parameters = this.#nonlinearParameters(caseSolveView(fullModel, nonlinearCase))
    let result
    try {
      const outcome = await backend.solve({
        program: stagedModel.program,
        call: {
          analysis: 'staged-nonlinear',
          maxIter: parameters.maxIter,
          tolerance: parameters.tolerance,
          substeps: parameters.loadSteps,
        },
      })
      if (outcome.analysis !== 'staged-nonlinear') {
        throw new Error('femrs 阶段求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
      }
      result = outcome.result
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
      const endForces = canMapStagedEndForces
        ? stagedStageEndForces(result, stage.model, index, frameDeadLoadsByStage[index])
        : undefined
      stageOutcomes.push({
        name: stage.name,
        displacements: result.displacements.slice(start, start + expectedDofs),
        reactions: result.reactions.slice(start, start + expectedDofs),
        activated: Array.from(result.activated.subarray(activatedStart, activatedEnd)),
        iterations: result.iterations[index] ?? 0,
        ...(endForces === undefined ? {} : { endForces }),
      })
    }
    return {
      stages: stageOutcomes,
      converged: result.converged,
      provenance: this.#provenance(inputHash, [...elementTypes].sort()),
    }
  }

  /**
   * **续算链求解**（ADR-0024 §3 / §5，P4）——把 `continuesFrom` 链真正算出来。
   *
   * ## 两条路径（为什么线性链不走内核 staged）
   *
   * | 链类别 | 内核入口 | 状态传递 |
   * |---|---|---|
   * | `linear-static` | **逐步骤加荷载 + 一次线性求解**（`#solveCase`） | 不需要：叠加原理成立，累计荷载的解就是该步末态 |
   * | `nonlinear-static` | `StagedFemModel.solve`（`solve_staged_nonlinear`） | **材料内部变量**由内核 `export_stage_state` / `import_stage_state` 跨阶段搬运 |
   *
   * 线性链走"累加荷载"不是图快：内核的阶段建模器**不接受**线性 `frame3d`
   * （`FEMRS_STAGED_TYPES` 只有共旋 / 塑性铰 / 共旋桁架，理由见
   * `assertStagedElementTypes` 的文案），而 `linear-static` 工况派生的正是
   * `frame3d`。把线性链塞进 staged 会先撞上"线性单元不能进非线性路径"的
   * 显式拒绝——这正说明"线性链 = 荷载累加"就是它该有的计算方式。
   *
   * 累加**按链上顺序**做：集中力按 `(node, dof)` 求和（顺序 = 首次出现顺序），
   * 分布荷载按链上顺序拼接（求解侧逐分量求和，每条自己的 `ramp` 语义不变），
   * 温度按单元求和，自重系数求和。于是"第 k 步"的解与"一次性加载到第 k 步总荷载"
   * 走的是**同一条**代码路径、同一个荷载向量——ADR-0024 §5 对拍①要的逐位一致
   * 由此在结构上成立，而不是靠容差凑。
   *
   * ## 非线性链：同模型 + 增量荷载 + 状态跨阶段
   *
   * 链上的模型**不变**（不激活 / 不拆除任何构件），所以每个阶段都是"同一套单元 +
   * 本步的增量荷载"：第 0 阶段把全部单元加进去，之后每阶段只 `addLoad` 增量。
   * 这是 `solve_staged_nonlinear` 的语义在"活动集不增长"时的特例，
   * 也正是施工阶段被泛化成"工况步"（ADR-0024 §5）后它就跑的东西。
   *
   * 单元分布荷载与一次性非线性路径**同一套折算**（{@link frameDeadLoadOf}：
   * 参考构形的 Hermite 一致节点力，死荷载），逐步骤加为增量结点力；末态端力里
   * 按**累计**死荷载扣掉固端力（原因见 `elementEndForcesOf` 的注释）。
   *
   * ## 明确拒绝（不静默降级）
   *
   *  - 链结构不合法 / 链类别不支持 / 线性与非线性混链 → 抛可操作错误；
   *  - 非线性链上的**自重**：非线性静力本身不允许 `gravity`（内核 Newton 路径没有
   *    重力项），IR 校验的 `loadcase-gravity-in-nonlinear` 在 `#preflight` 就拦下；
   *    链上更不能有——内核 staged 入口只对"本阶段新激活单元"施加重力，链上后续步
   *    没有新增单元，那份自重即使过了 IR 校验也会被**静默丢掉**。
   *    自重请折算成结点力（工况的 `forces`），或改用 `linear-static` 链
   *    （线性链的自重按系数累加，是精确的）；
   *  - 非线性链上各步的增量参数（`numSteps` / `maxIterations` / `tolerance`）不同 →
   *    显式拒绝：`solve_staged_nonlinear` 的选项是**整条链一份**，用某一步的
   *    参数偷偷算全部步，等于改了别步的 spec。
   *
   * ## 结果里**没有**的字段
   *
   * 内核 staged 入口只导出逐阶段位移 / 反力 / 端力：`mass` 与 `springForces`
   * 在链的每一步结果里**缺省**（缺省 = 求解器没有导出，不是 0）。节点弹簧在
   * staged 装配里本身就是 NOT_IMPLEMENTED，`#applyStagedRestraints` 会先拒绝；
   * 所以 `springForces` 缺失与"没有弹簧"一致，`mass` 则请从模型 / 一次性分析读。
   */
  async solveChain(
    input: ChainSolveInput,
    options: SolveOptions = {},
  ): Promise<ChainSolveResult> {
    if (this.#reentrantChildPermit) {
      this.#reentrantChildPermit = false
      return this.#solveChainInternal(input, options)
    }
    return this.#withExclusiveSolve('solveChain', () =>
      this.#solveChainInternal(input, options),
    )
  }

  async #solveChainInternal(
    input: ChainSolveInput,
    _options: SolveOptions = {},
  ): Promise<ChainSolveResult> {
    const model = input.model
    // 续算链按增量求解：MPC 是"整个模型一次装配"的约束，链上每一步的约束集
    // 相同、但增量语义下没有定义（且非线性链的 Newton 装配没有 MPC 入口）。
    // 显式拒绝，不让用户以为"续算还能带刚接"。
    if ((model.mpcs ?? []).length > 0) {
      throw new Error(
        '[NOT_IMPLEMENTED] 续算链（solveChain）不支持刚性连接（MPC）：' +
          'MPC 只在内核的一次性静力线性装配里生效，增量链没有对应的约束一致化。' +
          '请把刚性连接建模为共用结点（= 铰接），或改用单工况 linear-static。',
      )
    }
    const chain = this.#chainCasesOf(model, input.caseNames)
    const analyses: AnalysisType[] = []
    for (const loadCase of chain) {
      const analysis = caseAnalysisType(loadCase)
      if (!analyses.includes(analysis)) analyses.push(analysis)
    }
    const nonlinearChain = chain[0]?.type === 'nonlinear-static'
    const { backend, inputHash } = await this.#preflight(model, analyses, {
      staged: nonlinearChain,
    })
    const provenance = this.#provenance(
      inputHash,
      [...new Set(model.elements.map((element) => element.type))].sort(),
    )
    // 结构已校验：链上全部工况同类（`#chainCasesOf` 保证）。
    return chain[0]?.type === 'linear-static'
      ? this.#solveLinearChain(backend, model, chain, provenance)
      : this.#solveNonlinearChain(backend, model, chain, provenance)
  }

  /**
   * 校验并取回链上的工况（按链序），同时钉住"这条链的两条硬约束"：
   *
   *  1. **链头从零开始**（不带 `continuesFrom`）、相邻两条真的接上；
   *  2. **全链同类**：线性 ↔ 线性、非线性 ↔ 非线性；混链一律拒绝。
   *
   * 混合链为什么拒绝而不是近似：从线性末态续算非线性，前置只留下一份位移场，
   * 没有可继承的材料状态（线性分析本来就没有），"几何非线性从一开始就带着
   * 前一步的位移"是另一套语义（暖启动），不是续算；从非线性末态续算线性更需要
   * 该状态的切线刚度与内力向量，内核没有这个入口（ADR-0024 §3 的兼容表）。
   */
  #chainCasesOf(model: AnalysisModel, caseNames: readonly string[]): readonly AnalysisCase[] {
    const label = caseNames.length === 0 ? '（空）' : caseNames.map((name) => JSON.stringify(name)).join(' → ')
    if (caseNames.length === 0) {
      throw new Error(
        '续算链是空的：至少要有链头（无 continuesFrom 的工况）才谈得上"从它续算"。' +
          '请把链头一起放进 caseNames（链头在链序的第一个）。',
      )
    }
    const byName = new Map<string, AnalysisCase>()
    for (const loadCase of model.cases ?? []) byName.set(loadCase.name, loadCase)

    const chain: AnalysisCase[] = []
    for (const name of caseNames) {
      const loadCase = byName.get(name)
      if (loadCase === undefined) {
        throw new Error(
          `续算链 ${label} 上的工况 ${JSON.stringify(name)} 不在模型里：链上的每一步都必须是` +
            '模型里真实存在的工况，否则无法确定它的荷载与初始条件。',
        )
      }
      if (!isCaseType(loadCase.type)) {
        throw new Error(
          `续算链 ${label} 上的工况 ${JSON.stringify(name)} 类型 ${String(loadCase.type)} 不被本程序识别。`,
        )
      }
      if (isNotImplementedCaseType(loadCase.type)) {
        throw new Error(
          `续算链 ${label} 上的工况 ${JSON.stringify(name)} 类型 ${loadCase.type} 尚未实现（NOT_IMPLEMENTED）：` +
            '续算链不能包含未实现的工况类型。',
        )
      }
      // 按工况强制位移是**本步**的边界条件，不是可继承的"末态"：线性链每一步
      // 从零重算累计荷载，若只施加当前步的位移会与"累计边界条件"语义不符；
      // 非线性链的内核阶段入口也只有零位移约束。在链入口显式拒绝，不静默错算。
      if ((loadCase.prescribedDisplacements ?? []).length > 0) {
        throw new Error(
          `续算链 ${label} 上的工况 ${JSON.stringify(name)} 带 prescribedDisplacements（按工况强制位移）：` +
            '续算链的每一步都是增量状态，线性链按累计荷载从零重算、非线性链走内核阶段入口，' +
            '两者都没有"累计指定位移"的语义（内核阶段入口只接受零位移约束）。' +
            '请改用单工况 linear-static / p-delta，或从链上工况删除强制位移。',
        )
      }
      if (continuationChainClassOf(loadCase) === undefined) {
        throw new Error(
          `续算链 ${label} 上的工况 ${JSON.stringify(name)}（${loadCase.type}）没有"从某工况末态续算"的内核入口：` +
            '本适配层支持 linear-static（线性静力）与 nonlinear-static 的 standard 解（非线性静力）。' +
            '线性时程从零开始；时程续算需要瞬态状态传递（内核的瞬态积分不含状态更新）；' +
            'p-Δ / 弧长 / 位移控制每一步都是"一次加载到参考荷载"的终态，不是可叠加的增量状态；' +
            '模态 / 屈曲 / 反应谱 / 施工阶段没有该语义（ADR-0024 §3）。',
        )
      }
      chain.push(loadCase)
    }

    const head = chain[0]
    if (head === undefined) {
      throw new Error(`续算链 ${label} 解析为空：这不该发生，请报告这个缺陷。`)
    }
    if (head.continuesFrom !== undefined) {
      throw new Error(
        `续算链 ${label} 的第一条工况 ${JSON.stringify(head.name)} 声明了 continuesFrom=` +
          `${JSON.stringify(head.continuesFrom)}：链必须从**链头**（从零开始的工况）起，` +
          '否则它的初始状态无从确定。请把前置工况补到 caseNames 的最前面。',
      )
    }
    for (const [index, loadCase] of chain.entries()) {
      if (index === 0) continue
      const previous = chain[index - 1]
      if (previous === undefined) continue
      if (loadCase.continuesFrom !== previous.name) {
        throw new Error(
          `续算链 ${label} 在第 ${index + 1} 条断开：工况 ${JSON.stringify(loadCase.name)} 的 ` +
            `continuesFrom=${describeValue(loadCase.continuesFrom)}，但它前一条是 ` +
            `${JSON.stringify(previous.name)}。链上相邻两条必须真的接上（continuesFrom 指向前一条），` +
            '否则中间那段状态没有来源。',
        )
      }
    }
    const firstClass = continuationChainClassOf(head)
    for (const loadCase of chain) {
      const chainClass = continuationChainClassOf(loadCase)
      if (chainClass !== firstClass) {
        throw new Error(
          `续算链 ${label} 混了不同类别：链头 ${JSON.stringify(head.name)} 是 ${String(firstClass)}，` +
            `而 ${JSON.stringify(loadCase.name)}（${loadCase.type}）是 ${String(chainClass)}。` +
            '线性 ↔ 非线性混链不是"续算"：线性分析没有可继承的材料状态，' +
            '而非线性末态的切线刚度 / 内力向量也没有线性续算入口（ADR-0024 §3 的兼容表）。' +
            '请把链拆成同类的两段，或把整条链改成同一条分析路径。',
        )
      }
    }
    return chain
  }

  /**
   * **线性链**：第 k 步 = 把链上前 k+1 步的荷载累加后做一次线性求解。
   *
   * 结果是**累计量**（该步末态相对全局零状态），与"一次加载到同一总荷载"同口径；
   * 增量 = 相邻两步相减（由调用方做，见 `ChainSolveResult` 的说明）。
   */
  async #solveLinearChain(
    backend: FemrsBackend,
    model: AnalysisModel,
    chain: readonly AnalysisCase[],
    provenance: Provenance,
  ): Promise<ChainSolveResult> {
    // 1. **先算完全部累计荷载**：链必须可表示（自重范围 / 温度 α / 截面高度一致），
    //    否则是"这条链本来就表达不了"的**前置条件问题**，不是"某一步没算出来"。
    //    混在一起会让编排层把"链不合法"误报成 not-finished。
    const accumulatedByStep: AccumulatedChainLoads[] = []
    let accumulated: AccumulatedChainLoads = NO_CHAIN_LOADS
    for (const loadCase of chain) {
      accumulated = accumulateChainLoads(accumulated, loadCase)
      accumulatedByStep.push(accumulated)
    }

    // 2. 逐步骤解：每步用"到该步为止的累计荷载"做一次线性求解（累计量口径）。
    const cases: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
    for (const [index, loadCase] of chain.entries()) {
      const loads = accumulatedByStep[index]
      if (loads === undefined) {
        throw new Error(
          `续算链累加荷载时少了第 ${index + 1} 步（工况 ${JSON.stringify(loadCase.name)}）：` +
            '这不该发生，请报告这个缺陷。',
        )
      }
      try {
        const result = await this.#solveCase(backend, model, caseWithChainLoads(loadCase, loads))
        cases[loadCase.name] = { kind: 'static', result }
      } catch (error) {
        // 某一步**数值失败**：已完成的前缀保留结果，不抛出整个调用——编排层据此
        // 把下游置 could-not-start（ADR-0024 §2 执行规则 2）。
        return {
          cases,
          failure: { caseName: loadCase.name, code: 'solve-failed', message: describeError(error) },
          provenance,
        }
      }
    }
    return { cases, provenance }
  }

  /**
   * **非线性链**：整条链交给内核 `solve_staged_nonlinear`（同模型 + 增量荷载 +
   * 状态跨阶段），逐阶段结果映射成各步的 `CaseOutcome`。
   *
   * 与 {@link solveStaged} 的差别只有一条：这里的"阶段"不激活新构件——全部单元在
   * 第 0 阶段一次加齐，之后每阶段只加本步增量荷载。状态传递（`Frame3DPlastic`
   * 的 4 个铰 `θp / β / Wp / max|M|`）完全由内核做，本方法只负责建模与读数。
   */
  async #solveNonlinearChain(
    backend: FemrsBackend,
    model: AnalysisModel,
    chain: readonly AnalysisCase[],
    provenance: Provenance,
  ): Promise<ChainSolveResult> {
    const label = chain.map((loadCase) => JSON.stringify(loadCase.name)).join(' → ')
    // ADR-0057：非线性链与施工阶段走同一个内核入口（`StagedFemModel`），而它没有
    // `setNodeAxes`。以前这条边界由 `assertStagedRestraintSupported` 逐条查
    // `restraint.axes` 兜住；轴改成模型级 `model.nodeAxes` 后，必须在链入口
    // 显式拒绝——否则约束会按全局轴装配，得到"算完、方向却错了"的结果。
    assertNoNodeAxes(model, `非线性续算链（${label}）`)
    // 能力边界与阶段化同一份：内核阶段求解只支持 2 结点杆系（共旋 / 塑性铰 / 共旋桁架）。
    assertStagedElementTypes(model)
    // 非线性续算链的单元是共旋 / 塑性铰，内核 setElementInitialStrain 对它们
    // 报 NOT_IMPLEMENTED；IR 校验已按分析类型拒绝，这里再兜一层（链可以绕过校验）。
    for (const loadCase of chain) {
      if ((loadCase.initialStrainLoads ?? []).length > 0) {
        throw new Error(
          `非线性续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 带初始应变荷载：` +
            '非线性链的梁柱是共旋 / 集中塑性铰单元，内核 setElementInitialStrain 对它们报 ' +
            'NOT_IMPLEMENTED；阶段建模器也没有初应变入口。请改用 linear-static 链，' +
            '或从链上工况删除应变荷载。不会静默忽略。',
        )
      }
      if ((loadCase.initialStrain2DLoads ?? []).length > 0) {
        throw new Error(
          `非线性续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 带面内初始应变荷载：` +
            '非线性链的面是共旋壳 / 膜，内核 setElementInitialStrain2D 对它们没有入口；' +
            '阶段建模器也没有面内初应变入口。请改用 linear-static 链，' +
            '或从链上工况删除面应变荷载。不会静默忽略。',
        )
      }
      // 阶段建模器只有零位移约束，没有"按工况指定位移"的入口。
      assertNoPrescribedDisplacements(loadCase, `非线性续算链 ${label}`)
    }
    const parameters = chain.map((loadCase) => this.#nonlinearParameters(caseSolveView(model, loadCase)))
    const head = parameters[0]
    if (head === undefined) {
      throw new Error(`非线性续算链 ${label} 没有可用工况：这不该发生，请报告这个缺陷。`)
    }
    for (const [index, loadCase] of chain.entries()) {
      const current = parameters[index]
      if (current === undefined) continue
      if (
        current.loadSteps !== head.loadSteps ||
        current.maxIter !== head.maxIter ||
        current.tolerance !== head.tolerance
      ) {
        throw new Error(
          `非线性续算链 ${label} 上各步的增量参数不一致：工况 ${JSON.stringify(loadCase.name)} 是 ` +
            `numSteps=${current.loadSteps} / maxIterations=${current.maxIter} / tolerance=${current.tolerance}，` +
            `而链头 ${JSON.stringify(chain[0]?.name ?? '')} 是 numSteps=${head.loadSteps} / ` +
            `maxIterations=${head.maxIter} / tolerance=${head.tolerance}。` +
            '内核 `solve_staged_nonlinear` 的选项是**整条链一份**（它一次推进整条路径），' +
            '用某一步的参数算别的步等于悄悄改了那些步的 spec。请把链上各步的参数调成一致，' +
            '或把链拆开。',
        )
      }
    }
    // 自重：非线性静力**根本不允许** gravity（内核的非线性 / 弧长求解没有重力项，
    // 单元带 density 也不会折算成节点力）——IR 校验的 `loadcase-gravity-in-nonlinear`
    // 已经在 `#preflight` 里把整份模型拦下，所以这里不再重复判定。链上更要拒绝：
    // 内核 staged 入口只对"本阶段新激活单元"施加重力，链上后续步没有新增单元，
    // 那份自重即使能过 IR 校验也会被静默丢掉（`solve_staged_nonlinear` §2.4）。

    // ── 建模：全部结点 / 约束一次建好（所有阶段共用）────────────────
    const dofs = model.dofs
    const stagedModel = backend.createStagedModel?.(dofs)
    if (stagedModel === undefined) {
      throw new Error(
        `当前 femrs 后端没有可用的阶段建模入口（\`StagedFemModel\`），无法计算非线性续算链 ${label}：` +
          '本适配层需要内核 `solve_staged_nonlinear` 的状态跨阶段能力。' +
          '不会退回"逐工况 solveCase"——那会丢掉塑性铰状态，' +
          '结果看起来完整却物理错误。',
      )
    }
    const coords = new Map<number, Vector3>()
    for (const node of model.nodes) {
      const coordinate: Vector3 = [node.coords[0], node.coords[1], node.coords[2]]
      coords.set(node.id, coordinate)
      stagedModel.addNode(node.id, coordinate[0], coordinate[1], coordinate[2])
    }
    this.#applyStagedRestraints(stagedModel, model, dofs, [{ name: `续算链 ${label}`, model }])

    const gravityAcceleration = this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION
    const elementById = new Map<number, AnalysisElement>()
    for (const element of model.elements) elementById.set(element.id, element)
    const noDistributedLoads: ReadonlyMap<number, ElementDistributedLoad> = new Map()

    /** 每个阶段末的**累计**折算死荷载（端力修正要用累计量）。 */
    const cumulativeDeadByStage: (ReadonlyMap<number, FrameDeadLoad> | undefined)[] = []
    let cumulativeDead: ReadonlyMap<number, FrameDeadLoad> | undefined

    for (const [index, loadCase] of chain.entries()) {
      const gravityFactor = loadCase.gravity ?? 0
      const gravityFilter = this.#gravityElementFilter(model, loadCase)
      if (gravityFactor !== 0) {
        if (index > 0) {
          throw new Error(
            `非线性续算链 ${label} 的第 ${index + 1} 步工况 ${JSON.stringify(loadCase.name)} ` +
              `带 gravity=${String(gravityFactor)}：内核 solve_staged_nonlinear 只在阶段 0 ` +
              '激活单元时施加自重，后续步没有新增单元，自重无法作为续算增量施加。' +
              '请把自重放在链头工况，或改用施工阶段求解（solveStaged）。',
          )
        }
        const unsupportedDense = model.elements.find((element) => {
          if (isCableElementType(element.type)) return false
          if (gravityFilter !== undefined && !gravityFilter.has(element.id)) return false
          const density = this.#density(element) ?? 0
          return density > 0
        })
        if (unsupportedDense !== undefined) {
          throw new Error(
            `非线性续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 带 gravity=${String(gravityFactor)}，` +
              `但非索单元 ${unsupportedDense.id}（${unsupportedDense.type}）带正密度：` +
              '非线性续算链只支持全悬链线索自重（其它单元的 density 不会折算成阶段自重）。',
          )
        }
      }
      const catenaryLineLoads = catenaryLineLoadsByElement(loadCase, model)
      const catenaryDistributedLoads = new Map<number, CatenaryDistributedLoad>()
      const catenaryNonUniformLoads = new Map<number, CatenaryLineLoadVector>()
      for (const [elementId, line] of catenaryLineLoads) {
        const uniform =
          line.start[0] === line.end[0] &&
          line.start[1] === line.end[1] &&
          line.start[2] === line.end[2]
        if (uniform) {
          catenaryDistributedLoads.set(elementId, {
            wx: line.start[0],
            wy: line.start[1],
            wz: line.start[2],
          })
        } else {
          catenaryNonUniformLoads.set(elementId, line)
        }
      }
      const catenaryPointLoads = catenaryPointLoadsByElement(loadCase, model)
      const thermalLoads = loadCase.temperatureLoads ?? []

      if (index > 0) {
        if (catenaryLineLoads.size > 0) {
          throw new Error(
            `非线性续算链 ${label} 的第 ${index + 1} 步工况 ${JSON.stringify(loadCase.name)} ` +
              '给索单元施加了分布荷载：内核阶段求解把悬链线线荷载绑定在单元出生阶段，' +
              '不能在后续步增量改写。请放在链头工况，或改用一次性非线性分析。',
          )
        }
        if (catenaryPointLoads.size > 0) {
          throw new Error(
            `非线性续算链 ${label} 的第 ${index + 1} 步工况 ${JSON.stringify(loadCase.name)} ` +
              '带索内集中荷载（elementPointLoads）：不能在续算后续步新增或改写。',
          )
        }
        if (thermalLoads.length > 0) {
          throw new Error(
            `非线性续算链 ${label} 的第 ${index + 1} 步工况 ${JSON.stringify(loadCase.name)} ` +
              '带温度荷载（temperatureLoads）：不能在续算后续步新增或改写。',
          )
        }
      }

      const stageHasGravity =
        index === 0 &&
        gravityFactor !== 0 &&
        (gravityFilter === undefined || model.elements.some((el) => gravityFilter.has(el.id)))
      stagedModel.beginStage(stageHasGravity ? gravityFactor * gravityAcceleration : 0)
      if (index === 0) {
        // 全部单元在第 0 阶段出生（链不激活 / 不拆除构件）；框架分布荷载不随单元传，
        // 而是逐步骤折算成增量结点力；悬链线索的均布荷载随阶段 0 单元传入。
        for (const element of model.elements) {
          this.#addStagedElement(
            stagedModel,
            element,
            coords,
            noDistributedLoads,
            catenaryDistributedLoads,
            new Map(),
            new Map(),
            gravityFilter,
          )
        }
        if (catenaryNonUniformLoads.size > 0) {
          const clearLine = stagedModel.clearCatenaryLineLoads
          const addLine = stagedModel.addCatenaryLineLoad
          if (typeof clearLine !== 'function' || typeof addLine !== 'function') {
            throw new Error(
              `非线性续算链 ${label} 的链头工况含悬链线梯形 / 变分布荷载，但当前 femrs ` +
                '阶段建模器没有 `clearCatenaryLineLoads` / `addCatenaryLineLoad` 入口。请升级 femrs 产物。',
            )
          }
          for (const [elementId, line] of catenaryNonUniformLoads) {
            clearLine.call(stagedModel, elementId)
            addLine.call(
              stagedModel,
              elementId,
              false,
              line.start[0],
              line.start[1],
              line.start[2],
              line.end[0],
              line.end[1],
              line.end[2],
              true,
            )
          }
        }
        if (catenaryPointLoads.size > 0) {
          const clearPoints = stagedModel.clearCatenaryPointLoads
          const addPoint = stagedModel.addCatenaryPointLoad
          if (typeof clearPoints !== 'function' || typeof addPoint !== 'function') {
            throw new Error(
              `非线性续算链 ${label} 的链头工况含索内集中荷载（elementPointLoads），但当前 femrs ` +
                '阶段建模器没有 `clearCatenaryPointLoads` / `addCatenaryPointLoad` 入口。请升级 femrs 产物。',
            )
          }
          for (const [elementId, points] of catenaryPointLoads) {
            clearPoints.call(stagedModel, elementId)
            for (const point of points) {
              addPoint.call(
                stagedModel,
                elementId,
                point.atFraction,
                point.frame === 'local',
                point.force[0],
                point.force[1],
                point.force[2],
                true,
              )
            }
          }
        }
        if (thermalLoads.length > 0) {
          const setCatenaryTemp = stagedModel.setCatenaryTemperature
          for (const thermal of thermalLoads) {
            const target = elementById.get(thermal.element)
            if (target === undefined || !isCableElementType(target.type)) {
              throw new Error(
                `非线性续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 给非索单元 ` +
                  `${thermal.element} 施加了温度荷载：非线性续算链暂只允许索单元的温度荷载。`,
              )
            }
            if ((thermal.dtGradient ?? 0) !== 0 || thermal.sectionDepth !== undefined) {
              throw new Error(
                `非线性续算链 ${label} 的索单元 ${thermal.element} 不支持温度梯度 / sectionDepth。`,
              )
            }
            if (typeof setCatenaryTemp !== 'function') {
              throw new Error(
                `非线性续算链 ${label} 带索温度荷载，但当前 femrs 阶段建模器缺少 ` +
                  '`setCatenaryTemperature` 入口。请升级 femrs 产物。',
              )
            }
            setCatenaryTemp.call(
              stagedModel,
              thermal.element,
              thermal.dtUniform ?? 0,
              thermal.alpha,
            )
          }
        }
      }
      const distributed = elementDistributedLoadByElement(loadCase)
      const shellSurfaceLoads = elementShellSurfaceLoadByElement(loadCase)
      const loadedShells = [...shellSurfaceLoads.keys()].filter((elementId) => {
        const element = elementById.get(elementId)
        return (
          element !== undefined &&
          (element.type === SHELL3_ELEMENT_TYPE.id || element.type === SHELL4_ELEMENT_TYPE.id)
        )
      })
      if (loadedShells.length > 0) {
        throw new Error(
          `续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 给壳单元 ` +
            `${loadedShells.slice(0, 5).join('、')} 施加了压力 / 膜荷载：` +
            '非线性续算链的壳单元按阶段 0 出生建模，后续步骤的面荷载无法作为增量外荷载施加' +
            '（内核只把壳的压力 / 膜荷载计入出生阶段）。请改用施工阶段求解（solveStaged），' +
            '或把面荷载从续算链工况移到一次性的非线性静力分析。',
        )
      }
      const stepDead = new Map<number, FrameDeadLoad>()
      for (const [elementId, load] of distributed) {
        const element = elementById.get(elementId)
        if (element === undefined) {
          throw new Error(
            `续算链 ${label} 的工况 ${JSON.stringify(loadCase.name)} 给不存在的单元 ${elementId} ` +
              '施加了分布荷载：无法折算成一致节点力。请检查 IR 的 elementLoads。',
          )
        }
        // 悬链线索的全局分布荷载已走 staged CatenaryCable 入口，不能按梁局部 UDL 折算。
        if (isCableElementType(element.type)) continue
        const endpoints = frameEndpoints(element, coords)
        stepDead.set(elementId, frameDeadLoadOf(element, endpoints.p1, endpoints.p2, load))
      }
      cumulativeDead = mergeFrameDeadLoads(cumulativeDead, stepDead)
      cumulativeDeadByStage.push(cumulativeDead)

      // ── 本步增量荷载 = 工况 forces + 本步分布荷载折算的死荷载 ─────────
      // 先按 (node, dof) 求和再 addLoad：staged 的 addLoad 对同一 (node, comp)
      // **累加**，但共享结点上多条折算贡献会与 forces 落到同一自由度，
      // 逐条施加虽然结果相同却依赖内核实现细节；合并施加与 `#applyLoads` 同口径。
      const merged = new Map<string, NodalLoadContribution>()
      const pushLoad = (contribution: NodalLoadContribution): void => {
        const key = `${contribution.node}:${contribution.dof}`
        const existing = merged.get(key)
        if (existing === undefined) merged.set(key, contribution)
        else
          merged.set(key, {
            node: contribution.node,
            dof: contribution.dof,
            value: existing.value + contribution.value,
          })
      }
      for (const force of loadCase.forces ?? []) {
        pushLoad({ node: force.node, dof: force.dof, value: force.value })
      }
      for (const contribution of nodalLoadsOfFrameDeadLoads(model, stepDead)) pushLoad(contribution)
      for (const contribution of merged.values()) {
        stagedModel.addLoad(contribution.node, contribution.dof, contribution.value)
      }
    }

    // ── 一次推进整条链 ─────────────────────────────────────────────
    let result
    try {
      const outcome = await backend.solve({
        program: stagedModel.program,
        call: {
          analysis: 'staged-nonlinear',
          maxIter: head.maxIter,
          tolerance: head.tolerance,
          substeps: head.loadSteps,
        },
      })
      if (outcome.analysis !== 'staged-nonlinear') {
        throw new Error('femrs 阶段求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
      }
      result = outcome.result
    } catch (error) {
      // 内核整条链一起推进，错误不带"第几步"：整条链失败，把错误原文交回编排层
      // （不猜是哪一步背锅，见 ChainSolveFailure.caseName 的说明）。
      return {
        cases: Object.create(null) as Record<string, CaseOutcome>,
        failure: {
          code: 'solve-failed',
          message:
            `非线性续算链 ${label} 求解失败（内核 solve_staged_nonlinear）：${describeError(error)}`,
        },
        provenance,
      }
    }

    const expectedDofs = model.nodes.length * dofs
    if (result.dofs !== expectedDofs) {
      throw new Error(
        `内核对续算链 ${label} 报告 ${result.dofs} 个自由度，但模型是 ` +
          `${model.nodes.length} 个结点 × ${dofs} = ${expectedDofs}：自由度布局对不上，` +
          '位移无法按 id 归位（不会按错位的数据切片）。',
      )
    }
    if (result.stageCount !== chain.length) {
      throw new Error(
        `内核返回 ${result.stageCount} 个阶段，续算链 ${label} 是 ${chain.length} 步：阶段结果无法按工况名对应。`,
      )
    }

    const cases: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
    for (const [index, loadCase] of chain.entries()) {
      const start = index * expectedDofs
      const displacements = result.displacements.slice(start, start + expectedDofs)
      const reactions = result.reactions.slice(start, start + expectedDofs)
      const globalEndForces = stagedStageEndForces(
        result,
        model,
        index,
        cumulativeDeadByStage[index],
      )
      // 逐步残差诊断：内核的阶段入口只给"该阶段 Newton 迭代总次数"，
      // 不给逐步迭代数 / 残差序列。两个数组留空 = **未知**，不是"0 次迭代"
      // （见 NonlinearOutcome 的说明）。loadSteps 是请求的增量步数；
      // 内核折半重试会改变实际步数，这里不编造。
      const nonlinear: NonlinearOutcome = {
        loadSteps: head.loadSteps,
        iterations: result.iterations[index] ?? 0,
        converged: result.converged,
        loadFactor: 1,
        residualHistory: [],
        stepIterations: [],
        displacements,
        reactions,
      }
      cases[loadCase.name] = {
        kind: 'nonlinear',
        result: {
          displacements,
          reactions,
          ...(globalEndForces === undefined ? {} : { globalEndForces }),
        },
        nonlinear,
      }
    }
    return { cases, provenance }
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
    catenaryLoads: ReadonlyMap<number, CatenaryDistributedLoad>,
    dense: Map<number, FrameDeadLoad>,
    shellSurfaceLoads: ReadonlyMap<number, ShellSurfaceLoad>,
    gravityFilter?: ReadonlySet<number>,
  ): void {
    const distributed = distributedLoads.get(element.id)
    const allowGravity = gravityFilter === undefined || gravityFilter.has(element.id)
    if (element.type === SHELL3_ELEMENT_TYPE.id || element.type === SHELL4_ELEMENT_TYPE.id) {
      const shell = this.#shellProperties(element)
      const density = allowGravity ? (this.#density(element) ?? 0) : 0
      const surfaceLoad = shellSurfaceLoads.get(element.id)
      const pressure = surfaceLoad?.q3
      const nodes = element.nodes
      const expectedCount = element.type === SHELL3_ELEMENT_TYPE.id ? 3 : 4
      if (nodes.length !== expectedCount) {
        throw new Error(
          `单元 ${element.id}（${element.type}）的结点数为 ${nodes.length}，应为 ${expectedCount}；` +
            'IR 校验本应按 nodeCount 拦下，请检查是否绕过了 validateAnalysisModel。',
        )
      }
      if (element.type === SHELL3_ELEMENT_TYPE.id) {
        const addShell3 = stagedModel.addShell3
        if (typeof addShell3 !== 'function') {
          throw new Error(
            `单元 ${element.id} 是施工阶段三角壳（shell3），但当前 femrs 内核没有 ` +
              '`StagedFemModel.addShell3` 入口。请升级并重建 femrs 产物 ' +
              '（需要 `addShell3(id, nodes[3], E, nu, thickness, density, pressure?)`）。',
          )
        }
        addShell3.call(
          stagedModel,
          element.id,
          nodes,
          shell.E,
          shell.nu,
          shell.thickness,
          density,
          pressure === 0 ? undefined : pressure,
        )
      } else {
        const addShell4 = stagedModel.addShell4
        if (typeof addShell4 !== 'function') {
          throw new Error(
            `单元 ${element.id} 是施工阶段四角壳（shell4），但当前 femrs 内核没有 ` +
              '`StagedFemModel.addShell4` 入口。请升级并重建 femrs 产物 ' +
              '（需要 `addShell4(id, nodes[4], E, nu, thickness, density, pressure?)`）。',
          )
        }
        addShell4.call(
          stagedModel,
          element.id,
          nodes,
          shell.E,
          shell.nu,
          shell.thickness,
          density,
          pressure === 0 ? undefined : pressure,
        )
      }
      if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
        const setMembraneLoad = stagedModel.setShellMembraneLoad
        if (typeof setMembraneLoad !== 'function') {
          throw new Error(
            `单元 ${element.id}（${element.type}）在施工阶段有面内牵引荷载` +
              `（q1=${surfaceLoad.q1}、q2=${surfaceLoad.q2} N/m²），但当前 femrs 内核没有 ` +
              '`StagedFemModel.setShellMembraneLoad` 入口。请升级并重建 femrs 产物。',
          )
        }
        setMembraneLoad.call(stagedModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
      }
      return
    }
    if (element.type === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) {
      const endpoints = frameEndpoints(element, coords)
      const properties = this.#sectionProperties(element, endpoints.p1, endpoints.p2)
      if (properties.iyz !== undefined) {
        throw new Error(
          `${describeUnit(element, element.props ?? {})} 是共旋单元，但 props 给出非零惯性积 ` +
            `Ivw=${describeValue(properties.iyz)}：共旋刚度是对角的 EIy/EIz，` +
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
            `Ivw=${describeValue(properties.iyz)}：内核 frame3d_plastic 只做主轴弯曲（NOT_IMPLEMENTED）。`,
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
    if (isCableElementType(element.type)) {
      const endpoints = frameEndpoints(element, coords)
      const cable = this.#cableProperties(element)
      const addCatenary = stagedModel.addCatenaryCableFromStrain
      if (typeof addCatenary !== 'function') {
        throw new Error(
          `单元 ${element.id}（cable）需要施工阶段悬链线索入口 ` +
            '`StagedFemModel.addCatenaryCableFromStrain`，但当前 femrs 内核没有它。' +
            '请升级 @building-in-one/fem-wasm 到 0.3.1+（或把 FEMRS_MODULE 指向新的产物）；' +
            '不会退回直线 Cable 或逐阶段单独求解。',
        )
      }
      addCatenary.call(
        stagedModel,
        element.id,
        endpoints.n1,
        endpoints.n2,
        cable.E,
        cable.A,
        cable.prestrain,
        allowGravity ? cable.density : 0,
      )
      const lineLoad = catenaryLoads.get(element.id)
      if (lineLoad !== undefined) {
        const setCatenary = stagedModel.setCatenaryDistributedLoad
        if (typeof setCatenary !== 'function') {
          throw new Error(
            `单元 ${element.id}（cable）带全局线荷载，但当前 femrs 内核没有 ` +
              '`StagedFemModel.setCatenaryDistributedLoad`。请升级 fem-wasm 到 0.3.1+。',
          )
        }
        setCatenary.call(
          stagedModel,
          element.id,
          lineLoad.wx,
          lineLoad.wy,
          lineLoad.wz,
          true,
        )
      }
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
    const selection = this.#pinned ?? this.#lastSelection
    return {
      solverId: this.solverId,
      solverVersion: this.solverVersion,
      kernelVersion: selection?.info.kernelVersion ?? this.solverVersion,
      ...(selection === undefined ? {} : { backend: selection.backend.kind }),
      ...(selection?.fallback === undefined ? {} : { backendFallback: selection.fallback }),
      inputHash,
      elementTypes,
      timestamp: new Date().toISOString(),
      ...(this.#options.derivationFingerprint !== undefined
        ? { derivationFingerprint: this.#options.derivationFingerprint }
        : {}),
      ...(this.#options.codeHash !== undefined ? { codeHash: this.#options.codeHash } : {}),
    }
  }

  /**
   * 当前参与复用的模态缓存作用域；直接 `solveCase` 或当前工况哈希与作用域
   * 不一致时返回 `undefined`（不复用，也不写入）。
   */
  #currentModalReuse(): ModalReuseScope | undefined {
    const scope = this.#modalReuse
    if (scope === undefined) return undefined
    return this.#lastInputHash === scope.inputHash ? scope : undefined
  }

  /** 在本次顶层求解期间钉住后端选择（`solve` / `solveChain` / `solveStaged`）。 */
  async #withPinnedSelection<T>(
    selection: FemrsBackendSelection,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = this.#pinned
    this.#pinned = selection
    try {
      return await run()
    } finally {
      this.#pinned = previous
    }
  }

  /** 选择本次求解的后端；已钉住时直接用（`runAnalysis` 内的逐工况调用）。 */
  async #selectBackend(
    model: AnalysisModel,
    analyses: readonly AnalysisType[],
    options: { readonly staged?: boolean } = {},
  ): Promise<FemrsBackendSelection> {
    if (this.#pinned !== undefined) return this.#pinned
    return selectFemrsBackend({
      backends: this.#backends,
      policy: this.#policy,
      requirement: deriveFemrsRequirements(model, analyses, options),
    })
  }

  /** 模型里出现的分析类型（去重；未实现的工况类型交给各自入口显式失败）。 */
  #analysesOfModel(model: AnalysisModel): readonly AnalysisType[] {
    const analyses: AnalysisType[] = []
    for (const loadCase of model.cases ?? []) {
      if (!isCaseType(loadCase.type)) continue
      const analysis = caseAnalysisType(loadCase)
      if (!analyses.includes(analysis)) analyses.push(analysis)
    }
    return analyses
  }

  /**
   * 模态分析：整体特征值问题，**不按工况叠加**。
   *
   * - 荷载不参与特征值问题，`options.caseName` 没有意义 → 显式拒绝，不静默忽略；
   * - 质量来自材料密度（内核用 lumped mass），缺密度 → 显式失败（见 `#assertMass`）；
   * - 频率 / 特征值 / 振型三者同源同序，直接取自内核。
   */
  async #solveModal(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<ModalOutcome> {
    if (options.caseName !== undefined) {
      throw new Error(
        `模态分析不使用荷载工况，不能传 caseName=${JSON.stringify(options.caseName)}：` +
          '质量来自材料密度，模态与施加了哪些荷载无关。请去掉 caseName 后重试。',
      )
    }
    this.#assertMass(model, '模态分析')
    const numModes = this.#numModes(model)
    const modalOptions = this.#modalSolverOptions(model)
    const scope = this.#currentModalReuse()
    const modalCaseName = model.loadCases[0]?.name
    // 只有被某条 RSA 以相同阶数 / 有效质量源引用的模态工况才顺带请求逐模力：
    // 这份结果随后可直接供那些 RSA 复用；普通模态工况保持不请求逐模力的旧开销。
    const includeModeForces =
      scope !== undefined &&
      modalCaseName !== undefined &&
      scope.modeForceSeedCases.has(modalCaseName)

    const femrsModel = backend.createModel(model.dofs)
    // 模态不需要荷载（传 undefined 表示不施加任何单元荷载）。
    // 质量源决定本工况是否计入材料密度质量，并追加节点集中质量。
    const massSource = model.loadCases[0]?.massSource
    this.#buildGeometry(femrsModel, model, undefined, 'linear', undefined, massSource)
    this.#applyNodalMasses(femrsModel, model, '模态分析')
    this.#applyRestraints(femrsModel, model, 'linear', rejectNodeAxes('模态分析（modal）'))

    const outcome = await backend.solve({
      program: femrsModel.program,
      call: {
        analysis: 'modal',
        numModes,
        ...(includeModeForces ? { includeModeForces: true } : {}),
        ...modalOptions,
      },
    })
    if (outcome.analysis !== 'modal') {
      throw new Error('femrs 模态求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    const result = outcome.result
    // 只把"确实带逐模力"的结果放进缓存；includeModeForces 请求在旧内核上
    // 可能退化成无逐模力结果，那种结果不能冒充可复用给 RSA 的带力模态结果。
    if (includeModeForces) {
      if (scope !== undefined && result.modeForces?.included === true) {
        scope.entries.set(
          modalReuseKeyOf(
            scope.inputHash,
            numModes,
            massSource,
            model.analysisOptions?.modal,
          ),
          result,
        )
      }
    }
    return modalOutcomeOf(result)
  }

  /**
   * 反应谱分析：**同一次求解两步**——先解特征值，再按谱组合。
   *
   * ## 为什么请求阶数不是 `numModes` 而可能更大
   *
   * `responseSpectrum.maxModes` 是"最多用多少阶"，显式给出时它就是请求阶数
   * （否则它永远不可能超过 `numModes`，那条"超过 rank(M) 用 rank 并 warning"
   * 就无从发生）。缺省时用 `analysisOptions.numModes`——求解视图通过
   * `analysisOptionsOf` 从所引用模态工况的 `numModes` 取得；只有连模态工况都
   * 找不到 / 非法时才落回 `DEFAULT_MODAL_COUNT`（10）。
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
  async #solveResponseSpectrum(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<SpectrumOutcome> {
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
    const modalOptions = this.#modalSolverOptions(model)

    // 谱组合不需要荷载（传 undefined 表示不施加任何荷载）。
    const massSource = model.loadCases[0]?.massSource
    const scope = this.#currentModalReuse()
    const reuseKey =
      scope === undefined
        ? undefined
        : modalReuseKeyOf(
            scope.inputHash,
            requestedModes,
            massSource,
            model.analysisOptions?.modal,
          )
    const cached =
      scope !== undefined && reuseKey !== undefined ? scope.entries.get(reuseKey) : undefined

    let rawResult: FemrsModalResult
    if (cached !== undefined) {
      // 同一模型里相同请求阶数 / 有效质量源的 RSA 直接复用首次的模态结果：
      // 不再重建几何/质量，也不再启动或调用内核。
      rawResult = cached
    } else {
      const femrsModel = backend.createModel(model.dofs)
      this.#buildGeometry(femrsModel, model, undefined, 'linear', undefined, massSource)
      this.#applyNodalMasses(femrsModel, model, '反应谱分析')
      this.#applyRestraints(
        femrsModel,
        model,
        'linear',
        rejectNodeAxes('反应谱分析（response-spectrum，内部先解模态）'),
      )

      const modalOutcome = await backend.solve({
        program: femrsModel.program,
        call: {
          analysis: 'modal',
          numModes: requestedModes,
          includeModeForces: true,
          ...modalOptions,
        },
      })
      if (modalOutcome.analysis !== 'modal') {
        throw new Error('femrs 模态求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
      }
      rawResult = modalOutcome.result
      // 只缓存"确实带逐模力"的结果；旧内核回退 `solveModal` 得到的
      // 无逐模力结果不能冒充带力结果复用（那会掩盖 omissions 的来源）。
      if (
        scope !== undefined &&
        reuseKey !== undefined &&
        rawResult.modeForces?.included === true
      ) {
        scope.entries.set(reuseKey, rawResult)
      }
    }
    const modal = modalOutcomeOf(rawResult)
    if (modal.participation === undefined) {
      throw new Error(
        '内核没有返回模态参与系数（solveModal().participation）：' +
          '反应谱需要 Γ 才能把谱值换成模态响应。不会用 Γ=1 之类的近似顶替——' +
          '那会让模态截断与组合结果整体失真。请升级 femrs 内核（需含参与系数导出），' +
          '或改用 modal 分析。',
      )
    }
    // 逐模端力 / 反力（ADR-0075）：内核只在 0.3.2+（WASM `solveModalWithForces` /
    // sidecar `modal.mode-forces`）提供；旧内核由下面映射成显式 omissions，位移
    // 幅值照常给出，不因缺逐模力而失败，也不补零。
    const modeForces = spectrumModeForcesOf(rawResult, model)
    const outcome = computeSpectrumResponse(modal, spectrumOptions, modeForces)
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
   * 参考工况由屈曲工况自己的 `spec.referenceCase` 决定（ADR-0024 §1）；
   * 调用方给的 `options.caseName` 只允许与它一致。
   *
   * ## 自重（`gravity ≠ 0`）：折成等效结点力并入参考工况
   *
   * 内核 `solveBuckling` 只用 `solve_linear` 的内力、**没有** gravity 参数：
   * 直接解会把自重轴力静默丢掉。这里先用 {@link #gravityEquivalentNodalLoads}
   * 把参考工况的自重按内核 `self_weight` 折成等效结点力，再与参考工况的
   * `forces` 合并施加到**同一个** `FemModel` 上——于是 `solveBuckling` 的
   * 参考静力状态里含自重轴力。自重只在这一条 `solve_linear` 里出现一次
   * （参考工况自己的静力结果是另一次独立求解，屈曲不复用、也不重复叠加）。
   */
  async #solveBuckling(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<BucklingOutcome> {
    const reference = this.#referenceCase(model, options)
    const numModes = this.#numModes(model)
    const gravityFactor = reference.gravity ?? 0
    const gravityElements = this.#gravityElementFilter(model, reference)

    const femrsModel = backend.createModel(model.dofs)
    // `gravityElements` 与静力自重同一份密度过滤：只让列出的单元有密度。
    // 屈曲自身不读密度；这里传同一口径是为了孪生模型与静力自重完全同源。
    this.#buildGeometry(femrsModel, model, reference, 'linear', gravityElements)
    this.#applyRestraints(femrsModel, model, 'linear', rejectNodeAxes('屈曲分析（buckling）'))

    // 与静力路径同一条件：gravity = 0，或自重范围为空集时，没有自重可加。
    const gravityLoads =
      gravityFactor === 0 || (gravityElements !== undefined && gravityElements.size === 0)
        ? undefined
        : await this.#gravityEquivalentNodalLoads(backend, model, reference, gravityElements)
    this.#applyLoads(femrsModel, model, reference, gravityLoads)
    // 悬链线的预加载平衡 / 参考应力状态需要单元线荷载与自重显式写入。
    this.#applyCatenaryLoads(femrsModel, model, reference)

    const outcome = await backend.solve({
      program: femrsModel.program,
      call: { analysis: 'buckling', numModes },
    })
    if (outcome.analysis !== 'buckling') {
      throw new Error('femrs 屈曲求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    return bucklingOutcomeOf(outcome.result)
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
  async #solveTimeHistory(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<TimeHistoryOutcome> {
    const loadCase = this.#timeHistoryCase(model, options)
    const nonlinearLinearity =
      loadCase.type === 'time-history' && loadCase.spec.linearity === 'nonlinear'
    if ((loadCase.gravity ?? 0) !== 0) {
      throw new Error(
        `时程分析工况「${loadCase.name}」带 gravity=${String(loadCase.gravity)}：` +
          'femrs 的时程入口（solveTransient / solveNonlinearTransient）没有重力入口（只接受 addPattern 的时间序列荷载），' +
          '自重会被静默丢失。请把自重折算成 const 类型的时间序列荷载，' +
          '或把该工况的 gravity 置 0 后重算。',
      )
    }
    const timeSeries = loadCase.timeSeries ?? []
    const groundMotion = loadCase.groundMotion
    if (timeSeries.length === 0 && groundMotion === undefined) {
      throw new Error(
        `时程分析工况「${loadCase.name}」既没有时间序列荷载（timeSeries 为空）也没有地面运动` +
          '（groundMotion 缺省）：没有外载就只是自由振动；' +
          '请给出至少一条 { node, dof, kind, a } 时程荷载，或给 spec.groundMotion 一个基底加速度时程。',
      )
    }

    const parameters = this.#timeHistoryParameters(model)
    // 时程需要质量；缺密度时内核按 0 质量算，位移历史会是无意义的 NaN/Inf。
    // 地面运动本身也要质量（`−M·r·a_g`），同一条检查覆盖两种输入。
    this.#assertMass(model, '时程分析')

    const femrsModel = backend.createModel(model.dofs)
    // 不施加静力荷载（单元 udl / 静力结点力都不进入瞬态分析）。
    const massSource = model.loadCases[0]?.massSource
    // 非线性时程：Link 属性含非线性本构时走 addNonlinearLink；线性时程
    // （含 linearity 缺省 / 'linear'）一律用 effective* 线性属性，绝不进入本构。
    this.#buildGeometry(
      femrsModel,
      model,
      undefined,
      'linear',
      undefined,
      massSource,
      nonlinearLinearity ? 'nonlinear' : 'linear',
    )
    this.#applyNodalMasses(femrsModel, model, '时程分析')
    this.#applyRestraints(
      femrsModel,
      model,
      'transient',
      rejectNodeAxes('时程分析（time-history）'),
    )
    for (const load of timeSeries) {
      const label = `时程工况「${loadCase.name}」的结点 ${load.node}、dof ${load.dof} 时程荷载`
      // 表格（ADR-0026 §①）：逐点跨 wasm 边界，**不**走 addPattern 的闭式参数。
      if (load.kind === 'table') {
        const table = tableArraysOf(load.points, label)
        femrsModel.addPatternTable(load.node, load.dof, table.times, table.values)
        continue
      }
      // trig 的周期是除数量：0 / 负数会让内核算出 NaN 时程且不报错。
      // IR 校验已拦，这里再兜一层（`solve` 可能被绕过校验直接调用）。
      if (load.kind === 'trig' && (load.b === undefined || !Number.isFinite(load.b) || load.b <= 0)) {
        throw new Error(
          `时程工况「${loadCase.name}」的 trig 荷载周期 b=${String(load.b)} 非法：` +
            '必须是正的有限数（单位 s），否则 a·sin(2πt/b + c) 没有定义。',
        )
      }
      // IR 校验要求闭式波形有有限 a；这里再兜一层，类型上 `a` 可选是因为
      // `table` 不需要它，闭式缺了会让整条历史变成 NaN 而不报错。
      if (load.a === undefined || !Number.isFinite(load.a)) {
        throw new Error(
          `${label} 是 ${load.kind}（闭式波形）但 a=${String(load.a)} 不是有限数：` +
            'const / linear / trig 必须给有限的 a（N 或 N·m）；只有 table 用 points。',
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

    // 地面运动（ADR-0026 §②）：**只在给出时调用**。没有地面运动时不碰任何
    // 地面运动入口，既有模型的运动方程右端项逐位不变（ADR-0026 验证矩阵第 5 条）。
    if (groundMotion !== undefined) {
      this.#applyGroundMotion(femrsModel, groundMotion, loadCase.name)
    }

    if (nonlinearLinearity) {
      const outcome = await backend.solve({
        program: femrsModel.program,
        call: {
          analysis: 'nonlinear-transient',
          dt: parameters.dt,
          steps: parameters.steps,
          rayleighMass: parameters.rayleighMass,
          rayleighStiffness: parameters.rayleighStiffness,
          alpha: NONLINEAR_TRANSIENT_DEFAULTS.alpha,
          maxIter: NONLINEAR_TRANSIENT_DEFAULTS.maxIter,
          tolerance: NONLINEAR_TRANSIENT_DEFAULTS.tolerance,
        },
      })
      if (outcome.analysis !== 'nonlinear-transient') {
        throw new Error(
          'femrs 非线性时程求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。',
        )
      }
      return timeHistoryOutcomeOf(
        outcome.result,
        parameters,
        model.dofs,
        model.nodes.length,
        groundMotion,
        true,
      )
    }
    const outcome = await backend.solve({
      program: femrsModel.program,
      call: {
        analysis: 'time-history',
        dt: parameters.dt,
        steps: parameters.steps,
        rayleighMass: parameters.rayleighMass,
        rayleighStiffness: parameters.rayleighStiffness,
      },
    })
    if (outcome.analysis !== 'time-history') {
      throw new Error('femrs 时程求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    return timeHistoryOutcomeOf(
      outcome.result,
      parameters,
      model.dofs,
      model.nodes.length,
      groundMotion,
    )
  }

  /**
   * 把 IR 的地面运动交给内核（`setGroundMotion` / `setGroundMotionTable`）。
   *
   * `dof` 是文档/IR 的**方向名**（UX/UY/UZ），内核要的是分量下标 0/1/2；
   * 映射写在一处，避免调用点各自写 `dof === 'UX' ? 0 : ...` 时接错位。
   * 转动方向没有映射（文档与 IR 的类型都只允许平动），运行时值坏了也显式失败。
   *
   * 错误文本：内核 `[INVALID_MODEL]` 原文**透传**——那是内核对同一份数据
   * （无密度、表格非法、转动方向）的判定，改写会让用户拿不到内核的原话。
   */
  #applyGroundMotion(
    femrsModel: FemrsModel,
    groundMotion: NonNullable<LoadCase['groundMotion']>,
    caseName: string,
  ): void {
    const comp = GROUND_MOTION_COMPONENTS[groundMotion.dof]
    if (comp === undefined) {
      throw new Error(
        `时程工况「${caseName}」的地面运动 dof=${String(groundMotion.dof)} 非法：` +
          '只支持平动方向 UX / UY / UZ（转动地面运动没有工程含义）。',
      )
    }
    if (groundMotion.kind === 'table') {
      const table = tableArraysOf(groundMotion.points, `时程工况「${caseName}」的地面运动`)
      femrsModel.setGroundMotionTable(comp, table.times, table.values)
      return
    }
    if (
      groundMotion.kind === 'trig' &&
      (groundMotion.b === undefined || !Number.isFinite(groundMotion.b) || groundMotion.b <= 0)
    ) {
      throw new Error(
        `时程工况「${caseName}」的地面运动是 trig（简谐），但周期 b=${String(groundMotion.b)} 非法：` +
          '必须是正的有限数（单位 s），否则 a·sin(2πt/b + c) 没有定义。',
      )
    }
    if (groundMotion.a === undefined || !Number.isFinite(groundMotion.a)) {
      throw new Error(
        `时程工况「${caseName}」的地面运动是 ${groundMotion.kind}（闭式波形）` +
          `但 a=${String(groundMotion.a)} 不是有限数：` +
          'const / linear / trig 必须给有限的 a（m/s²，基底加速度）；只有 table 用 points。',
      )
    }
    femrsModel.setGroundMotion(
      comp,
      groundMotion.kind,
      groundMotion.a,
      groundMotion.b ?? 0,
      groundMotion.c ?? 0,
    )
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
   *  - 端力放进 `globalEndForces`，**不放** `localEndForces`：非线性参考工况
   *    不按工况叠加；该表允许逐单元 `bases`（共旋梁柱/桁架是变形后局部端力，
   *    壳/索/实体是全局节点分量，集中塑性铰是局部 12 元组），`types` 逐单元
   *    给出内核实际类型；长度一致性由 {@link elementEndForcesOf} 在产出点保证；
   *  - 末态端力还要减去**按参考构形折算的固端力**（`λ = 1`）：共旋 / 塑性铰单元
   *    内部没有 `f_equiv`，不扣的话自由端会残留假端弯矩（见
   *    {@link elementEndForcesOf} 的 `deadLoadCorrections`）；
   *  - `converged === false` 时**照常返回**结果（残差/迭代数有诊断价值），
   *    由编排层决定是否当作失败——求解器不替调用方吞掉"没收敛"这个事实。
   */
  async #solveNonlinearStatic(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<{ cases: Record<string, CaseResult>; nonlinear: NonlinearOutcome }> {
    const loadCase = this.#nonlinearCase(model, options)
    const parameters = this.#nonlinearParameters(model)

    const femrsModel = backend.createModel(model.dofs)
    // 单元荷载随几何一次传入：壳走内核原生 pressure / 膜入口，
    // 共旋梁柱与塑性铰的 udl 折算成死荷载节点力（返回给 #applyLoads 合并施加）。
    const deadLoads = this.#buildGeometry(femrsModel, model, loadCase, 'nonlinear')
    // 悬链线索：密度不自重，自重以恒定 dead load 施加；显式线荷载走比例荷载。
    // 必须在单元构造之后、求解之前调用，且不能再由 #nonlinearGravityNodalLoads
    // 折算节点力（会重复计载）。
    this.#applyCatenaryLoads(femrsModel, model, loadCase)
    this.#applyRestraints(
      femrsModel,
      model,
      'nonlinear',
      rejectNodeAxes('几何非线性静力（nonlinear-static）'),
    )
    // 折算出的一致节点力必须与工况的 forces **先合并再 addLoad**（内核 addLoad 是
    // 覆盖语义，逐条施加会静默丢力），见 #applyLoads。
    //
    // 仍需折算成节点力的非线性自重（当前只剩张拉膜）：内核非线性路径没有重力项，
    // 膜的自重 ρ·t·A₀·g 均分到四个结点并入参考荷载（与 `deadLoads` 同一条合并路径）。
    // 悬链线索已在上面由 `#applyCatenaryLoads` 施加 dead load；其它带密度的单元
    // 在这里显式失败（见 `#nonlinearGravityNodalLoads`）。
    const gravityNodalLoads = this.#nonlinearGravityNodalLoads(model, loadCase)
    this.#applyLoads(femrsModel, model, loadCase, [
      ...nodalLoadsOfFrameDeadLoads(model, deadLoads),
      ...gravityNodalLoads,
    ])

    const outcome = await backend.solve({
      program: femrsModel.program,
      call: {
        analysis: 'nonlinear-static',
        loadSteps: parameters.loadSteps,
        maxIter: parameters.maxIter,
        tolerance: parameters.tolerance,
      },
    })
    if (outcome.analysis !== 'nonlinear-static') {
      throw new Error('femrs 非线性静力求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    const result = outcome.result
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
    // 应力恢复（P5.2b）：hex8-j2 用**收敛位移**调 `solidStresses` 取已提交塑性状态的
    // 应力；hex8-tl 内核未接，结果里显式给 skipped（不是应力零，也不静默省略）。
    // 模型没有可恢复实体时 `solidStressesOf` 返回 undefined / 只有 skipped，
    // 既有几何非线性结果对象逐位不变。
    const solidStressResult = await solidStressesOf(
      backend,
      femrsModel,
      model,
      nonlinear.displacements,
    )
    // 张拉膜结果（P4-B）：元素级 Nx/Ny/Nxy + 松弛标记。模型没有张拉膜时缺省，
    // 既有几何非线性结果对象逐位不变。
    const tensionMembraneForces = await tensionMembraneForcesOf(
      backend,
      femrsModel,
      model,
      nonlinear.displacements,
    )
    // 悬链线索结果与真实索形：端力/张力/松弛走专用字段，索形由内核采样。
    const catenaryFields = await catenaryFieldsOf(
      backend,
      femrsModel,
      model,
      nonlinear.displacements,
    )
    cases[loadCase.name] = {
      displacements: nonlinear.displacements,
      reactions: result.reactions,
      ...(globalEndForces === undefined ? {} : { globalEndForces }),
      // 弹簧反力：内核 Newton 装配包含节点弹簧（`ffa6890`），与线性同口径。
      // 旧产物没导出该字段时缺省，而不是补 0。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
      ...(solidStressResult?.stresses === undefined
        ? {}
        : { solidStresses: solidStressResult.stresses }),
      ...(solidStressResult?.skipped === undefined
        ? {}
        : { solidStressesSkipped: solidStressResult.skipped }),
      ...(tensionMembraneForces === undefined ? {} : { tensionMembraneForces }),
      ...catenaryFields,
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
   *  - 末态端力进 `globalEndForces`（共旋梁柱/桁架给**变形后局部**端力，
   *    壳/索/实体给全局节点分量），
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
  async #solveArcLength(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<{ cases: Record<string, CaseResult>; arcLength: ArcLengthOutcome }> {
    const loadCase = this.#nonlinearCase(model, options, '弧长法（arc-length）分析')
    const parameters = this.#arcLengthParameters(model)

    const femrsModel = backend.createModel(model.dofs)
    // 与非线性静力同一条装配路径：壳走原生 pressure / 膜入口，
    // 共旋梁柱与塑性铰的 udl 折算成死荷载节点力。
    const deadLoads = this.#buildGeometry(femrsModel, model, loadCase, 'nonlinear')
    this.#applyRestraints(
      femrsModel,
      model,
      'arc-length',
      rejectNodeAxes('弧长法（arc-length）'),
    )
    this.#applyLoads(femrsModel, model, loadCase, nodalLoadsOfFrameDeadLoads(model, deadLoads))
    // 弧长法里悬链线比例单元荷载随 λ 变化：显式写入单元，内核用 ∂f_int/∂λ
    // 作为增广切线的载荷方向。
    this.#applyCatenaryLoads(femrsModel, model, loadCase)

    const outcome = await backend.solve({
      program: femrsModel.program,
      call: {
        analysis: 'arc-length',
        maxSteps: parameters.maxSteps,
        maxIter: parameters.maxIter,
        tolerance: parameters.tolerance,
        psi: parameters.psi,
      },
    })
    if (outcome.analysis !== 'arc-length') {
      throw new Error('femrs 弧长法求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    const result = outcome.result
    const arcLength = arcLengthOutcomeOf(result)
    // 末态端力与非线性同口径（共旋梁柱/桁架是变形后局部端力，壳/索等是全局
    // 节点分量），但要扣掉**末态 λ** 对应的
    // 固端力：折算过的单元荷载只随 λ 进参考荷载，K·u 里没有它。
    const finalLoadFactor = arcLength.path[arcLength.path.length - 1]?.loadFactor
    const globalEndForces = elementEndForcesOf(
      result,
      model,
      'nonlinear',
      scaleFrameDeadLoads(deadLoads, finalLoadFactor ?? 0),
    )

    const cases = emptyCases()
    // 末态应力恢复（P5.2b）：hex8-j2 用弧长末态位移取已提交塑性状态；hex8-tl 仍 skipped。
    const solidStressResult = await solidStressesOf(
      backend,
      femrsModel,
      model,
      arcLength.finalDisplacements,
    )
    cases[loadCase.name] = {
      displacements: arcLength.finalDisplacements,
      ...(arcLength.finalReactions === undefined ? {} : { reactions: arcLength.finalReactions }),
      ...(globalEndForces === undefined ? {} : { globalEndForces }),
      // 末态弹簧反力：弧长装配包含节点弹簧（`ffa6890`），与末态位移对应。
      // 旧产物缺该字段时缺省，而不是补 0。
      ...(result.finalSpringForces === undefined
        ? {}
        : { springForces: result.finalSpringForces }),
      ...(solidStressResult?.stresses === undefined
        ? {}
        : { solidStresses: solidStressResult.stresses }),
      ...(solidStressResult?.skipped === undefined
        ? {}
        : { solidStressesSkipped: solidStressResult.skipped }),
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
  async #solvePDelta(
    backend: FemrsBackend,
    model: CaseSolveView,
    options: SolveOptions,
  ): Promise<{ cases: Record<string, CaseResult>; pDelta: PDeltaOutcome }> {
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

    const femrsModel = backend.createModel(model.dofs)
    // P-Δ 走**线性**装配路径（单元 udl 随 addFrame3D / addShell4 一次传入）；
    // 共旋单元已由 `#assertLinearUnitsForPDelta` 显式拒绝，不会走到这个模式的拒绝分支。
    this.#buildGeometry(femrsModel, model, loadCase, 'linear')
    this.#applyRestraints(
      femrsModel,
      model,
      'linear',
      rejectNodeAxes('P-Δ（二阶）分析（p-delta）'),
    )
    // P-Δ 与线性静力共用同一套线性单元装配，工况级强制位移同样在模型级约束
    // 之后施加；非零弹簧冲突由 #applyPrescribedDisplacements 显式拒绝。
    this.#applyPrescribedDisplacements(femrsModel, model, loadCase)
    this.#applyLoads(femrsModel, model, loadCase)
    this.#applyCatenaryLoads(femrsModel, model, loadCase)

    const outcome = await backend.solve({
      program: femrsModel.program,
      call: { analysis: 'p-delta', maxIter: parameters.maxIter, tolerance: parameters.tolerance },
    })
    if (outcome.analysis !== 'p-delta') {
      throw new Error('femrs P-Δ 求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    const result = outcome.result
    const pDelta = pDeltaOutcomeOf(result)
    // 端力口径与线性相同（frame3d / link 局部 12 元组、shell4 全局分量）。
    const localEndForces = elementEndForcesOf(result, model, 'linear')
    const catenaryFields = await catenaryFieldsOf(
      backend,
      femrsModel,
      model,
      result.displacements,
    )

    const cases = emptyCases()
    cases[loadCase.name] = {
      displacements: result.displacements,
      reactions: result.reactions,
      ...(localEndForces === undefined ? {} : { localEndForces }),
      // 弹簧反力是结果的一部分（P-Δ 的装配含节点弹簧）；旧产物没导出时缺省，
      // 而不是补一组 0（那会把"没算"写成"弹簧力为零"）。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
      ...catenaryFields,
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
  #pDeltaParameters(model: CaseSolveView): { maxIter: number; tolerance: number } {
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
    model: CaseSolveView,
    options: SolveOptions,
    label = '几何非线性静力',
  ): AnalysisCase {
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
  #nonlinearParameters(model: CaseSolveView): {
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
  #arcLengthParameters(model: CaseSolveView): {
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
   * 与屈曲的"参考工况"规则不同：这里的候选是"声明了 `timeSeries` **或**
   * `groundMotion` 的工况"，不带任何时程输入的工况（恒载、风载……）不参与
   * 时程分析，也不参与候选计数。这样一份"恒载 + 地震时程"的文档不会因为
   * 恒载工况的存在而无法做时程分析；"只有地面运动、没有结点力"的地震工况
   * 同样是候选（ADR-0026 §②：地面运动本身就是激励）。
   */
  #timeHistoryCase(
    model: CaseSolveView,
    options: SolveOptions,
  ): AnalysisCase {
    const cases = model.loadCases ?? []
    if (options.caseName !== undefined) {
      const found = cases.find((candidate) => candidate.name === options.caseName)
      if (found === undefined) {
        const available = cases.map((candidate) => JSON.stringify(candidate.name))
        throw new Error(
          `模型中没有工况 ${JSON.stringify(options.caseName)}，无法作为时程分析工况。` +
            (available.length === 0
              ? '当前模型没有任何荷载工况；时程分析至少需要一个带 timeSeries 或 groundMotion 的工况。'
              : `当前模型有：${available.join('、')}。请检查工况名是否拼错。`),
        )
      }
      return found
    }
    const candidates = cases.filter(
      (candidate) => candidate.timeSeries !== undefined || candidate.groundMotion !== undefined,
    )
    if (candidates.length === 0) {
      throw new Error(
        '时程分析需要一个带时间序列荷载（timeSeries）或地面运动（groundMotion）的荷载工况，' +
          '但模型里一个都没有：内核的时程荷载是模型级的 addPattern / setGroundMotion，' +
          '没有任何时程输入就只是自由振动。请在荷载工况的 timeSeries 里给出 ' +
          '{ node, dof, kind, a } 时程荷载，或给 spec.groundMotion 一个基底加速度时程。',
      )
    }
    if (candidates.length > 1) {
      const names = candidates.map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `时程分析一次只跑一条工况：模型有 ${candidates.length} 个工况带 timeSeries / groundMotion` +
          `（${names.join('、')}）。请用 options.caseName 指定一个，或只保留一个带 ` +
          '时程输入的工况——内核的时程荷载是模型级的，求解器不会替你挑一条。',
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
  #timeHistoryParameters(model: CaseSolveView): {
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

  /**
   * 模态数：`analysisOptions.numModes`，缺省 {@link DEFAULT_MODAL_COUNT}。
   *
   * IR 校验已拦非法值；这里再兜一层，因为 `solve` 可能被绕开校验直接调用
   * （契约允许外部自己解 IR），而内核收到 0/负数会静默返回空结果。
   */
  #numModes(model: CaseSolveView): number {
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
   * 模态子空间迭代参数（B-06）：`analysisOptions.modal`，缺省见
   * {@link DEFAULT_MODAL_OPTIONS}。
   *
   * IR 校验已拦非法值；这里再兜一层，因为调用方可能绕开校验直接解 IR。
   * 与 `#numModes` 不同，缺省时返回**空对象**——不把默认值显式写进调用，
   * 才能保证"用户没给参数"的路径与既有默认调用逐位一致。
   */
  #modalSolverOptions(model: CaseSolveView): {
    readonly tolerance?: number
    readonly maxIter?: number
    readonly subspaceExtra?: number
  } {
    const raw = model.analysisOptions?.modal
    if (raw === undefined || raw === null) return {}
    const tolerance = raw.tolerance
    if (
      tolerance !== undefined &&
      (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
    ) {
      throw new Error(
        `analysisOptions.modal.tolerance=${String(tolerance)} 非法：必须是正的有限数` +
          `（缺省 ${DEFAULT_MODAL_OPTIONS.tolerance}）。`,
      )
    }
    const maxIter = raw.maxIter
    if (
      maxIter !== undefined &&
      (typeof maxIter !== 'number' ||
        !Number.isInteger(maxIter) ||
        maxIter < 1 ||
        maxIter > MAX_MODAL_ITER)
    ) {
      throw new Error(
        `analysisOptions.modal.maxIter=${String(maxIter)} 非法：必须是 1–${MAX_MODAL_ITER} 的整数` +
          `（缺省 ${DEFAULT_MODAL_OPTIONS.maxIter}）。`,
      )
    }
    const subspaceExtra = raw.subspaceExtra
    if (
      subspaceExtra !== undefined &&
      (typeof subspaceExtra !== 'number' ||
        !Number.isInteger(subspaceExtra) ||
        subspaceExtra < 0 ||
        subspaceExtra > MAX_MODAL_SUBSPACE_EXTRA)
    ) {
      throw new Error(
        `analysisOptions.modal.subspaceExtra=${String(subspaceExtra)} 非法：必须是 ` +
          `0–${MAX_MODAL_SUBSPACE_EXTRA} 的整数（缺省 ${DEFAULT_MODAL_OPTIONS.subspaceExtra}）。`,
      )
    }
    return {
      ...(tolerance === undefined ? {} : { tolerance }),
      ...(maxIter === undefined ? {} : { maxIter }),
      ...(subspaceExtra === undefined ? {} : { subspaceExtra }),
    }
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
  #assertMass(model: CaseSolveView, label: string): void {
    const massSource = model.loadCases[0]?.massSource
    const positiveNodeMass = model.nodes.some((node) =>
      (node.mass ?? []).some((value) => Number.isFinite(value) && value > 0),
    )
    const positiveSourceMass = (massSource?.nodalMasses ?? []).some((entry) =>
      entry.values.some((value) => Number.isFinite(value) && value > 0),
    )
    const hasNodalMass = positiveNodeMass || positiveSourceMass
    // 质量源把自重质量关掉时，单元密度**本来就不写**（见 #buildGeometry），
    // 再要求每个单元有 density 会拒绝一份合法的"只用附加质量"的模型。
    // 反过来，此时必须确认附加质量真的非零，否则质量矩阵全零。
    if (massSource?.selfWeight === false) {
      if (!hasNodalMass) {
        throw new Error(
          `${label}的质量源把 selfWeight 设为 false，但没有任何附加节点质量：` +
            '质量矩阵将全为零，固有频率 / 位移历史无意义。' +
            '请在结点属性 mass 上给附加质量、在质量源里补上可转质量的荷载样式，或把 selfWeight 改回 true。',
        )
      }
      return
    }
    let anyMass = hasNodalMass
    for (const element of model.elements) {
      if (element.type === LINK_ELEMENT_TYPE.id) {
        // Link 没有材料密度：它的集中质量来自 Link 属性的 `mass` / `rotInertia`
        // （`addLinkEx` 写入质量矩阵），不是 density。缺省 mass=0 表示该 Link
        // 不贡献质量，但不能因此要求它带 density（旧 addLink 没有质量入口）。
        const props = element.props ?? {}
        const mass = props['mass']
        const rotInertia = props['rotInertia']
        if (typeof mass === 'number' && Number.isFinite(mass) && mass > 0) anyMass = true
        if (
          Array.isArray(rotInertia) &&
          rotInertia.some((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)
        ) {
          anyMass = true
        }
        continue
      }
      if (this.#density(element) !== undefined) {
        anyMass = true
        continue
      }
      // 结点已有集中质量时，缺 density 的单元只是"没有材料质量"，不是"整个
      // 模型没有质量"：频率 / 时程仍由结点质量撑起，不该在这里拒绝。
      if (hasNodalMass) continue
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
    if (!anyMass) {
      throw new Error(
        `${label}需要质量，但模型没有任何质量来源：没有带 density 的单元，` +
          '也没有带 mass / rotInertia 的 Link 或节点集中质量。' +
          '请在材料定义里补上 density（kg/m³）、给 Link 属性补 mass，或改用线性静力分析。',
      )
    }
  }

  /**
   * 把本工况质量源里的**节点集中质量**交给内核（模态 / 时程 / 反应谱）。
   *
   * `values` 是 6 分量（kg / kg·m²），按模型自由度施加前 `dofs` 个：
   *  - 6 自由度：平动 0..2 + 转动 3..5；
   *  - 3 自由度：只有平动 0..2；转动分量非零时 IR 校验已拦，这里再兜一层
   *    （`solve` 可以被绕过校验直接调用）。
   *
   * 内核 `addNodalMass` 是**累加**语义，同结点同分量已由派生求和成一条，
   * 不会重复施加。
   */
  #applyNodalMasses(
    femrsModel: FemrsModel,
    model: CaseSolveView,
    label: string,
  ): void {
    const apply = (
      node: number,
      values: readonly number[],
      ownerLabel: string,
    ): void => {
      for (const [component, value] of values.entries()) {
        if (component >= 6) break
        if (component >= model.dofs) {
          if (value !== 0) {
            throw new Error(
              `${ownerLabel}在结点 ${node} 的第 ${component} 自由度上给了 ` +
                `质量 ${String(value)}，但模型每结点只有 ${model.dofs} 个自由度；` +
                '转动惯量无处施加，会被静默丢掉。请删掉转动分量，或把模型改为 6 自由度。',
            )
          }
          continue
        }
        if (value === 0) continue
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(
            `${ownerLabel}在结点 ${node}、分量 ${component} 上给了非法质量 ` +
              `${String(value)}：必须是有限非负数。`,
          )
        }
        femrsModel.addNodalMass(node, component, value)
      }
    }
    // 结点属性上的附加质量是模型级输入：对所有需要质量矩阵的工况生效，
    // 不随本工况是否选用了质量源变化。
    for (const node of model.nodes) {
      if (node.mass === undefined) continue
      apply(node.id, node.mass, `${label}的结点 ${node.id} 附加质量`)
    }
    const massSource = model.loadCases[0]?.massSource
    if (massSource === undefined) return
    for (const entry of massSource.nodalMasses) {
      apply(entry.node, entry.values, `${label}的质量源`)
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
    model: CaseSolveView,
    options: SolveOptions,
  ): AnalysisCase {
    // v4：参考工况是**屈曲工况自己的 `spec.referenceCase`**（ADR-0024 §1），
    // 不再是"模型里唯一的工况"。`options.caseName` 只允许与它一致——不接受
    // "调用方临时换一个参考工况"，那会让结果与文档声明的输入脱钩。
    const bucklingCase = model.loadCases[0]
    if (bucklingCase === undefined || bucklingCase.type !== 'buckling') {
      throw new Error(
        '屈曲分析缺少 buckling 工况：适配层内部不一致（求解视图里应恰好有一条 buckling 工况），' +
          '请报告这个缺陷。',
      )
    }
    const referenceName = bucklingCase.spec.referenceCase
    if (options.caseName !== undefined && options.caseName !== referenceName) {
      throw new Error(
        `屈曲工况 ${JSON.stringify(bucklingCase.name)} 声明参考工况 ` +
          `${JSON.stringify(referenceName)}，但调用方传了 caseName=${JSON.stringify(options.caseName)}：` +
          '参考工况是文档里写死的输入，不能由调用方临时替换（换了参考工况，屈曲因子的含义就变了）。' +
          '请修改工况的 spec.referenceCase 后重新派生。',
      )
    }
    const found = (model.cases ?? []).find((candidate) => candidate.name === referenceName)
    if (found === undefined) {
      const available = (model.cases ?? []).map((candidate) => JSON.stringify(candidate.name))
      throw new Error(
        `屈曲参考工况 ${JSON.stringify(referenceName)} 不存在于模型里（由工况 ` +
          `${JSON.stringify(bucklingCase.name)} 的 spec.referenceCase 指定）；` +
          (available.length === 0
            ? '当前模型没有任何荷载工况；屈曲分析至少需要一个参考工况。'
            : `当前模型有：${available.join('、')}。请检查工况名是否拼错，或修正 spec.referenceCase。`),
      )
    }
    return found
  }

  /**
   * 参考工况自重的**等效结点力**（内核同一份 `Element::self_weight` 一致荷载）。
   *
   * ## 为什么用"全约束孪生模型 + 支反力"
   *
   * 内核 `solveBuckling` 只接受模型上已加的荷载（`addLoad` 与单元荷载），
   * **没有** gravity 参数；`solveStaticWithGravity` 会把自重折成结点力，但只
   * 返回位移 / 反力，不导出荷载向量。而在全约束模型上位移恒为 0、单元内力
   * 恒为 0，支反力 `R = Σf_int − F_applied` 就精确等于 `−F_applied`；孪生模型
   * 不施加任何结点力或单元荷载，所以 `−R` 恰好是内核自己算出的自重一致荷载。
   *
   * 这样**不需要在 TS 里重写任何单元的 `self_weight`**（杆件 ρ·A·g 的 Hermite
   * 一致荷载、含端部释放 / 刚臂凝聚；壳 ρ·t·g 的角点分配）：重写必然与内核
   * 漂移，而漂移的后果正是"自重少算却不报错"（见 `#buildGeometry` 的注释）。
   *
   * 孪生模型的几何 / 材料 / 密度与屈曲模型**完全相同**：同一份 `#buildGeometry`
   * 与同一个 `gravityElements` 过滤；但**不带 `loadCase`**——参考工况的结点力
   * 与单元荷载不在孪生模型里施加，否则它们会混进反力、再并入屈曲工况 → 双计。
   * 参考工况的荷载仍由 `#applyLoads` 加到屈曲模型上；重力这份经
   * `extraNodalLoads` 与 `forces` 先按 (结点, 自由度) 求和再 `addLoad`
   * （femrs 的 `addLoad` 是覆盖语义，逐条施加会静默丢力）。
   *
   * 参考工况的静力结果（若它有独立的静力工况结果）是另一次 `solve_linear`；
   * 屈曲这里只把同一份自重**加一次**，不存在双计。
   */
  async #gravityEquivalentNodalLoads(
    backend: FemrsBackend,
    model: CaseSolveView,
    reference: AnalysisCase,
    gravityElements: ReadonlySet<number> | undefined,
  ): Promise<readonly NodalLoadContribution[]> {
    const twin = backend.createModel(model.dofs)
    // 只建几何 / 密度：不传 loadCase ⇒ 不加参考工况的结点力与单元荷载。
    this.#buildGeometry(twin, model, undefined, 'linear', gravityElements)
    // 悬链线自重不走内核 self_weight；它由屈曲模型自己的 `#applyCatenaryLoads`
    // 作为单元 dead load 施加（一次），因此孪生模型不重复加，只提取其它单元的
    // 重力等效结点力。
    // 全部自由度固定：位移 = 0 ⇒ 反力 = −自重等效结点力（逐位等于内核装配值）。
    const allComponents = Array.from({ length: model.dofs }, (_, comp) => comp)
    for (const node of model.nodes) twin.fixNode(node.id, allComponents)

    const gravityFactor = reference.gravity ?? 0
    const acceleration =
      gravityFactor * (this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION)
    let reactions: Float64Array
    try {
      const outcome = await backend.solve({
        program: twin.program,
        call: { analysis: 'linear', gravity: acceleration },
      })
      if (outcome.analysis !== 'linear') {
        throw new Error('femrs 线性静力求解返回了不匹配的分析结果：适配层内部不一致。')
      }
      reactions = outcome.result.reactions
    } catch (error) {
      throw new Error(
        `屈曲参考工况「${reference.name}」带 gravity=${String(gravityFactor)}：` +
          `提取自重等效结点力失败（${describeError(error)}）。` +
          '屈曲的几何刚度由参考工况内力决定，自重轴力不能静默丢弃；' +
          '请检查单元类型 / 材料密度是否支持自重，或把该工况的 gravity 置 0 后重算' +
          '（此时屈曲结果明确不含自重）。',
      )
    }
    const expected = model.nodes.length * model.dofs
    if (reactions.length !== expected) {
      throw new Error(
        `屈曲参考工况「${reference.name}」的自重等效结点力提取返回 ${reactions.length} 个反力，` +
          `但模型有 ${expected} 个自由度（${model.nodes.length} 结点 × ${model.dofs}）：` +
          '无法把自重折算成结点力，不会静默丢弃。请报告这个缺陷。',
      )
    }
    const loads: NodalLoadContribution[] = []
    for (const [index, node] of model.nodes.entries()) {
      for (let comp = 0; comp < model.dofs; comp++) {
        // 全约束时 R = −F_applied ⇒ 等效结点力 = −R；`reactions` 已按上面校验长度。
        const value = -(reactions[index * model.dofs + comp]!)
        if (!Number.isFinite(value)) {
          throw new Error(
            `屈曲参考工况「${reference.name}」的自重等效结点力在结点 ${node.id}、` +
              `自由度 ${comp} 上是 ${describeValue(value)}：非有限值会让整条屈曲荷载变成 NaN。` +
              '不会静默丢弃自重，请检查单元密度 / 几何是否退化。',
          )
        }
        if (value !== 0) loads.push({ node: node.id, dof: comp, value })
      }
    }
    return loads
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
    loadCase: AnalysisCase,
  ): ReadonlySet<number> | undefined {
    return gravityElementFilterOf(loadCase, new Set(model.elements.map((element) => element.id)))
  }

  /** 求解单个工况。 */
  async #solveCase(
    backend: FemrsBackend,
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): Promise<CaseResult> {
    const femrsModel = backend.createModel(model.dofs)
    // 自重范围先于几何：单元密度要按它过滤（见 #gravityElementFilter）。
    const gravityFilter = this.#gravityElementFilter(model, loadCase)
    // 均布荷载只能随单元一次性传入（见 #buildGeometry 的说明），
    // 因此建几何时必须知道本工况的单元荷载。
    this.#buildGeometry(femrsModel, model, loadCase, 'linear', gravityFilter)
    // 线性静力是 v1 唯一接受结点局部坐标轴（ADR-0027）的路径。
    this.#applyRestraints(femrsModel, model, 'linear', NODE_AXES_LINEAR_STATIC)
    // 工况级强制节点位移**在模型级约束之后**：同一自由度的工况值覆盖模型级沉降
    // （setConstraint 覆盖语义）。只支持 linear-static / p-delta，其它路径在入口
    // 或各自的 `#solve*` 里显式拒绝。
    this.#applyPrescribedDisplacements(femrsModel, model, loadCase)
    this.#applyLoads(femrsModel, model, loadCase)
    // 悬链线索的线荷载 / 索内集中荷载 / 自重要显式写入单元（线性路径由内核
    // 先求预加载参考平衡，再在参考切线上解工况荷载）。
    this.#applyCatenaryLoads(femrsModel, model, loadCase)

    const gravityFactor = loadCase.gravity ?? 0
    // IR 的 gravity 是**系数**（1.0 = 按容重施加）；内核要的是重力加速度。
    // 不乘 g 会让 gravity: 1.0 只施加 1 m/s² 的自重（偏小约 9.8 倍）且不报错。
    const gravityAcceleration = gravityFactor * (this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION)
    // 显式空数组 = 本工况不施加任何自重：密度已全部清零，连重力路径都不走
    // （走它也只是 0×g，但那样"有没有重力"就看不出来了）。
    const appliesGravity =
      gravityFactor !== 0 && (gravityFilter === undefined || gravityFilter.size > 0)
    const outcome = await backend.solve({
      program: femrsModel.program,
      call: appliesGravity
        ? { analysis: 'linear', gravity: gravityAcceleration }
        : { analysis: 'linear' },
    })
    if (outcome.analysis !== 'linear') {
      throw new Error('femrs 线性静力求解返回了不匹配的分析结果：适配层内部不一致，请报告这个缺陷。')
    }
    return this.#linearCaseResult(
      backend,
      femrsModel,
      model,
      loadCase,
      gravityFilter,
      outcome.result,
    )
  }

  /**
   * 把一个线性静力结果转成 Bio 的 `CaseResult`。
   *
   * 单工况 `#solveCase` 与批量 `#prepareLinearBatch` 共用这份收尾，确保两条
   * 路径的端力口径、缺省字段（`mass` / 端位移 / 弹簧力）、自动约束 / 局部基
   * 与派生查询完全一致。批量路径传入的 `femrsModel` 是基模型（无本工况荷载），
   * 但只有无实体 / 无悬链线模型才进入批量，因此这里不会真正发起查询。
   */
  async #linearCaseResult(
    backend: FemrsBackend,
    femrsModel: FemrsBackendModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
    gravityFilter: ReadonlySet<number> | undefined,
    result: FemrsStaticResult,
  ): Promise<CaseResult> {

    // 端力是**可选**的：端力导出晚于本适配层，旧产物（以及单元测试里的替身模块）
    // 没有这三个字段。缺了就当作"该求解器不提供端力"，而不是补一组 0——
    // 后者会把"没算"写成"内力为零"（见 CaseResult.localEndForces 的说明）。
    // 线性表里逐单元带口径：frame3d 是局部 12 元组、shell4 是全局 24 元组。
    const localEndForces = elementEndForcesOf(result, model, 'linear')

    // 端位移**只在模型确实有释放时**取：没有释放时节点位移就是端位移，
    // 多传一份 12×单元数的数组只会放大响应体积（`/api/solve` 的目标是
    // 大模型 8.8 MB 量级，必须按需下发）。旧内核产物没有该字段 → 缺省，
    // 不是"端位移为零"（见 CaseResult.elementEndDisplacements）。
    const elementEndDisplacements = modelHasReleases(model)
      ? elementEndDisplacementsOf(result, model)
      : undefined

    // `gravityElements` 只覆盖部分单元时，密度过滤让 mass 变成"被列出单元的质量"；
    // 那不是模型的固有质量，不能冒充（见 #gravityElementFilter 的说明）。
    const massIsComplete =
      gravityFilter === undefined ||
      model.elements.every((element) => gravityFilter.has(element.id))
    // 非空才写（见返回对象里的说明）。
    const autoConstrained = autoConstrainedOf(result)
    // 倾斜面自动局部基（P4.2）：轴对齐模型为空 → 不写键，旧结果序列化逐位不变。
    const autoLocalAxes = autoLocalAxesOf(result)
    // 实体应力恢复（P5.2）：模型没有实体时**不调用、不写键**，既有模型的结果
    // 对象逐位不变；有线性实体而 wasm 缺 `solidStresses` 时显式失败；
    // hex8-tl 没有应力恢复 → 写 `solidStressesSkipped`（不是应力零）。
    const solidStressResult = await solidStressesOf(
      backend,
      femrsModel,
      model,
      result.displacements,
    )
    const catenaryFields = await catenaryFieldsOf(
      backend,
      femrsModel,
      model,
      result.displacements,
    )

    return {
      displacements: result.displacements,
      reactions: result.reactions,
      ...(massIsComplete ? { mass: result.mass } : {}),
      ...(localEndForces === undefined ? {} : { localEndForces }),
      ...(elementEndDisplacements === undefined ? {} : { elementEndDisplacements }),
      // 弹簧反力（结构 → 地面，与 reactions 反号）：设计要读"弹簧支座反力"。
      // 旧内核产物没有该字段 → 缺省，而不是补一组 0。
      ...(result.springForces === undefined ? {} : { springForces: result.springForces }),
      // 零刚度自动约束（P4.1 纯板 / 纯膜 / P5.1 实体结点转动分量）：**非空才写**，
      // 避免给既有 shell/frame 结果平白增加一个空键、干扰逐位回归。
      // 非空时 UI 必须提示，不能静默。
      ...(autoConstrained === undefined ? {} : { autoConstrained }),
      ...(autoLocalAxes === undefined ? {} : { autoLocalAxes }),
      ...(solidStressResult?.stresses === undefined
        ? {}
        : { solidStresses: solidStressResult.stresses }),
      ...(solidStressResult?.skipped === undefined
        ? {}
        : { solidStressesSkipped: solidStressResult.skipped }),
      ...catenaryFields,
    }
  }

  /**
   * 为本次顶层 `solve()` 预计算线性静力批量；不满足条件或任何一步失败时返回
   * `undefined`，由调用方自动回退逐工况。这是**优化路径**，不改变数值口径：
   * 每个 case 的完整荷载状态仍由 `#recordLinearBatchCaseLoads` 记录成独立的
   * 荷载程序，内核一次分解 + 多列 RHS 回代后，再用同一份 `#linearCaseResult`
   * 收尾。
   *
   * 资格故意保守：只接 `frame3d` / `shell3` / `shell4` 的线性静力、无 MPC、
   * 无续算链、无工况强制位移、无实体 / 悬链线 / 无索内集中荷载、无实体面压。
   * 其余模型仍走原路径，避免把"不支持"伪装成"批量算过了"。
   */
  async #prepareLinearBatch(
    backend: FemrsBackend,
    model: AnalysisModel,
    requestedCaseNames: readonly string[] | undefined,
  ): Promise<ReadonlyMap<string, CaseResult> | undefined> {
    const solveLinearBatch = backend.solveLinearBatch
    if (solveLinearBatch === undefined) return undefined
    if ((model.mpcs ?? []).length > 0) return undefined
    if (model.elements.length === 0) return undefined
    const batchableElement =
      (type: string): boolean =>
        type === FRAME3D_ELEMENT_TYPE.id ||
        type === SHELL3_ELEMENT_TYPE.id ||
        type === SHELL4_ELEMENT_TYPE.id
    if (!model.elements.every((element) => batchableElement(element.type))) return undefined

    try {
      const allCases = model.cases ?? []
      const requested = new Set(
        requestedCaseNames ?? allCases.map((loadCase) => loadCase.name),
      )
      // 续算链的链头和链成员都由编排层交给 `solveChain`，不预计算；否则会白算
      // 一整条链，还可能让 `#linearBatchResults` 与链的真实末态混淆。
      const chainParticipants = new Set<string>()
      for (const loadCase of allCases) {
        if (loadCase.continuesFrom !== undefined) {
          chainParticipants.add(loadCase.name)
          chainParticipants.add(loadCase.continuesFrom)
        }
      }
      const elementById = new Map(model.elements.map((element) => [element.id, element]))
      const eligible = allCases.filter(
        (loadCase) =>
          requested.has(loadCase.name) &&
          !chainParticipants.has(loadCase.name) &&
          this.#linearBatchCaseEligible(loadCase, elementById),
      )
      if (eligible.length < 2) return undefined

      const info = await backend.ensureReady()
      if (!(info.capabilities?.features ?? []).includes('linear.batch-rhs')) {
        return undefined
      }

      // 基模型：结构 + 约束，但不含任何工况荷载。每个 case 的密度过滤由
      // `LinearCase.gravity_elements` 在内核侧完成，因此这里必须保留全量密度。
      const base = backend.createModel(model.dofs)
      this.#buildGeometry(base, model, undefined, 'linear')
      this.#applyRestraints(base, model, 'linear', NODE_AXES_LINEAR_STATIC)

      const prepared: {
        readonly caseId: string
        readonly loadCase: AnalysisCase
        readonly gravityFilter: ReadonlySet<number> | undefined
      }[] = []
      const batchCases: FemrsLinearBatchCase[] = []
      for (const loadCase of eligible) {
        const gravityFilter = this.#gravityElementFilter(model, loadCase)
        const gravityFactor = loadCase.gravity ?? 0
        const gravityAcceleration =
          gravityFactor * (this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION)
        const appliesGravity =
          gravityFactor !== 0 && (gravityFilter === undefined || gravityFilter.size > 0)
        const loadModel = backend.createModel(model.dofs)
        this.#recordLinearBatchCaseLoads(loadModel, model, loadCase)
        batchCases.push({
          caseId: loadCase.name,
          loadProgram: loadModel.program,
          gravity: appliesGravity ? gravityAcceleration : 0,
          ...(gravityFilter === undefined
            ? {}
            : { gravityElements: [...gravityFilter] }),
        })
        prepared.push({ caseId: loadCase.name, loadCase, gravityFilter })
      }

      // 批量请求一次携带全部工况 op；旧 / 小上限时提前回退，避免把会超限的
      // 整个批次发出去再被 sidecar 拒绝（逐工况仍能正常算）。
      const maxBatchOps = info.capabilities?.limits?.maxBatchOpsPerCase
      if (
        maxBatchOps !== undefined &&
        batchCases.some((batchCase) => batchCase.loadProgram.ops.length > maxBatchOps)
      ) {
        return undefined
      }

      const outcome = await solveLinearBatch.call(backend, {
        program: base.program,
        cases: batchCases,
      })
      if (outcome.cases.length !== prepared.length) return undefined
      const byCaseId = new Map(
        outcome.cases.map((entry) => [entry.caseId, entry.result] as const),
      )
      const results = new Map<string, CaseResult>()
      for (const item of prepared) {
        const batchResult = byCaseId.get(item.caseId)
        if (batchResult === undefined || batchResult.analysis !== 'linear') return undefined
        const result = await this.#linearCaseResult(
          backend,
          base,
          model,
          item.loadCase,
          item.gravityFilter,
          batchResult.result,
        )
        results.set(item.caseId, result)
      }
      return results
    } catch (error) {
      // 批量只是加速：任何能力 / 建模 / 协议错误都回退逐工况，后者会给出真正的
      // 错误与状态；绝不把半成品批量结果写入工况表。超时 / 崩溃额外留告警便于排查。
      const code =
        error !== null && typeof error === 'object' && 'code' in error
          ? (error as { readonly code?: unknown }).code
          : undefined
      if (code === 'sidecar-timeout' || code === 'sidecar-crashed') {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[bio-struct-solver-femrs] 线性批量求解 ${code}，回退逐工况：${message}`)
      }
      return undefined
    }
  }

  /** 单个工况是否适合进入线性批量（模型级白名单与链排除在调用方完成）。 */
  #linearBatchCaseEligible(
    loadCase: AnalysisCase,
    elementById: ReadonlyMap<number, AnalysisElement>,
  ): boolean {
    if (loadCase.type !== 'linear-static') return false
    if (loadCase.name.length === 0) return false
    if (loadCase.continuesFrom !== undefined) return false
    if (loadCase.gravityElements !== undefined && !Array.isArray(loadCase.gravityElements)) {
      return false
    }
    if ((loadCase.prescribedDisplacements ?? []).length > 0) return false
    if ((loadCase.elementPointLoads ?? []).length > 0) return false
    if ((loadCase.facePressures ?? []).length > 0) return false
    // frame3d 的温度梯度需要 setFrameSectionDepth；它不在批量荷载 op 白名单里，
    // 也不是可逐工况重置的纯荷载状态（clearLoads 不清它）。这种工况回退逐工况。
    for (const thermal of loadCase.temperatureLoads ?? []) {
      const element = elementById.get(thermal.element)
      if (
        element?.type === FRAME3D_ELEMENT_TYPE.id &&
        (thermal.dtGradient ?? 0) !== 0
      ) {
        return false
      }
    }
    return true
  }

  /**
   * 把一个工况的荷载记录进“纯荷载程序”。
   *
   * 基模型已经建好（无单元荷载），这里只追加本工况的荷载 setter 与节点力 /
   * 温度 / 初应变。frame3d 的 y/z 分量要**总是**写（包括 0），与旧路径
   * `addFrame3D(..., udlY, udlZ)` 在 `distributed` 存在时把两个方向都写成
   * `Some(...)` 的状态一致；x 只在非零时写，与旧路径 `applyRampLoads` 一致。
   *
   * 写入顺序（单元荷载 → `#applyLoads`）与旧 `#buildGeometry` 后 `#applyLoads`
   * 的顺序一致；线性静力下两者是独立的单元状态，顺序不影响装配结果。
   */
  #recordLinearBatchCaseLoads(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): void {
    const distributedLoads = elementDistributedLoadByElement(loadCase)
    const shellSurfaceLoads = elementShellSurfaceLoadByElement(loadCase)
    const elementById = new Map(model.elements.map((element) => [element.id, element]))

    for (const [elementId, distributed] of distributedLoads) {
      const element = elementById.get(elementId)
      if (element?.type !== FRAME3D_ELEMENT_TYPE.id) continue
      const setFrameLoad = femrsModel.setFrameLoad
      if (typeof setFrameLoad !== 'function') {
        throw new Error(
          'linear-batch-frame-load-kernel-missing: 当前 femrs 产物没有 setFrameLoad，' +
            '无法记录批量工况的分布荷载。',
        )
      }
      if (distributed.x1 !== 0 || distributed.x2 !== 0) {
        setFrameLoad.call(femrsModel, elementId, 'x', distributed.x1, distributed.x2)
      }
      // y / z 总是写：旧路径在存在 distributed 时由 addFrame3D 同时设定这两个
      // 方向的 `Option`（包括 (0,0)），与“只写非零分量”在内核里数值等价，
      // 但保持逐位相同的状态更稳妥。
      setFrameLoad.call(femrsModel, elementId, 'y', distributed.y1, distributed.y2)
      setFrameLoad.call(femrsModel, elementId, 'z', distributed.z1, distributed.z2)
    }

    for (const [elementId, surface] of shellSurfaceLoads) {
      const element = elementById.get(elementId)
      if (
        element === undefined ||
        (element.type !== SHELL3_ELEMENT_TYPE.id && element.type !== SHELL4_ELEMENT_TYPE.id)
      ) {
        continue
      }
      if (surface.q3 !== 0) {
        const setPressure = femrsModel.setElementPressure
        if (typeof setPressure !== 'function') {
          throw new Error(
            'linear-batch-shell-pressure-kernel-missing: 当前 femrs 产物没有 setElementPressure，' +
              '无法记录批量工况的壳 / 板压力。',
          )
        }
        setPressure.call(femrsModel, elementId, surface.q3)
      }
      if (surface.q1 !== 0 || surface.q2 !== 0) {
        const setMembraneLoad = femrsModel.setShellMembraneLoad
        if (typeof setMembraneLoad !== 'function') {
          throw new Error(
            'linear-batch-shell-membrane-kernel-missing: 当前 femrs 产物没有 setShellMembraneLoad，' +
              '无法记录批量工况的壳面内荷载。',
          )
        }
        setMembraneLoad.call(femrsModel, elementId, surface.q1, surface.q2)
      }
    }

    this.#applyLoads(femrsModel, model, loadCase)
  }

  /**
   * 建模：结点与单元。
   *
   * ⚠️ **frame3d 的横向均布荷载在 `addFrame3D` 传入**（`udlY/udlZ` 是它的入口）；
   * 轴向分布（无论均布）与横向梯形/三角形则在 `addFrame3D` 之后调用
   * `setFrameLoad(id, "x"|"y"|"z", q1, q2)`（内核要求单元先存在）。因此每个
   * frame3d 仍然**只调用一次** `addFrame3D`，横向均布与释放走该次调用，再按需补
   * `setFrameLoad`。
   * 同一单元同方向的多条 IR 荷载已在 {@link elementDistributedLoadByElement}
   * 按两端叠加——`setFrameLoad` 是覆盖语义，不能依赖它累加。
   *
   * ⚠️ 共旋/塑性铰框架没有内核 udl 入口，走 `frameDeadLoadOf` 折算；本分支的
   * `setFrameLoad` 只服务线性 `frame3d`。旧 femrs 产物没有该入口时**显式失败**，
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
  /**
   * **刚性连接（MPC）** → 内核 `addMPC`（P5.2 / ADR-0040）。
   *
   * 每条 IR `AnalysisMpc` 展开成 `dofs.length` 条一自由度约束：
   * `u[slave][dof] = u[master][dof]`（`coefs=[1]`、`rhs=0`）。内核
   * `addRigidLink` 内部就是 6 条这样的 MPC，本适配层**不用**它——它不能只绑
   * 3 个平动，而"实体-框架默认平动刚接"正需要掩码。
   *
   * ## 能力检测
   *
   * 旧 WASM 产物没有 `addMPC` 时**显式失败**（提示升级），不会静默跳过——
   * 跳过会让"刚接"变成"两端互不相连"，结果可能奇异或严重偏小。
   */
  #applyMpcs(femrsModel: Pick<FemrsModel, 'addMPC'>, model: AnalysisModel): void {
    const addMPC = femrsModel.addMPC
    if (typeof addMPC !== 'function') {
      throw new Error(
        'rigid-link-kernel-missing: 当前 femrs WASM 产物没有 `addMPC` 入口，' +
          '无法施加刚性连接。请升级并重建 femrs 产物（P5.2 需要 ' +
          '`addMPC(slave, slaveComp, masterNodes, masterComps, coefs, rhs)`）。' +
          '不会静默跳过——那会把"刚接"变成"两端互不相连"。',
      )
    }
    for (const mpc of model.mpcs ?? []) {
      for (const dof of mpc.dofs) {
        try {
          addMPC.call(
            femrsModel,
            mpc.slave,
            dof,
            [mpc.master],
            [dof],
            [1],
            0,
          )
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(
            `刚性连接（结点 ${mpc.master} → ${mpc.slave}，自由度 ${dof}）施加失败：${reason}。` +
              '常见原因：从自由度已被支座固定 / 已被另一条 MPC 约束，或结点号不存在。' +
              '请检查支座与刚性连接是否作用在同一自由度上。',
          )
        }
      }
    }
  }

  #buildGeometry(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase | undefined,
    mode: 'linear' | 'nonlinear' = 'linear',
    /**
     * 自重作用范围（`LoadCase.gravityElements`）：`undefined` = 全部单元；
     * 给集合时**未列出的单元密度置 0**（不产生自重、也不产生集中质量）。
     * 由线性静力的 {@link #solveCase} 与屈曲的自重等效结点力（
     * {@link #gravityEquivalentNodalLoads}）传——其余路径要么不走自重
     * （非线性 / P-Δ / 时程都显式拒绝 gravity），要么不读密度
     * （模态 / 时程的密度用于质量，与自重范围无关）。
     */
    gravityElements?: ReadonlySet<number>,
    /**
     * 本工况的质量源（只由模态 / 时程 / 反应谱传）。
     *
     * `selfWeight === false` 时**本工况**的单元密度一律置 0：质量只来自
     * `addNodalMass`。这是一个**按工况的建模决定**，不改共享 IR——同一份 IR
     * 里的静力工况仍然按材料密度施加自重/质量（静力不读质量源）。
     */
    massSource?: CaseMassSource,
    /**
     * Link 本构选择：`'linear'` 用 effective* 线性属性；`'nonlinear'` 在属性
     * 声明了非线性方向时用 addNonlinearLink（仅 nonlinear-static / arc-length /
     * linearity='nonlinear' 的时程传）。缺省跟随 `mode`：几何非线性路径默认
     * 非线性 Link，线性路径默认线性。
     */
    linkNonlinearity?: 'linear' | 'nonlinear',
  ): ReadonlyMap<number, FrameDeadLoad> {
    const effectiveLinkNonlinearity =
      linkNonlinearity ?? (mode === 'nonlinear' ? 'nonlinear' : 'linear')
    const coords = new Map<number, Vector3>()
    for (const node of model.nodes) {
      const c: Vector3 = [node.coords[0], node.coords[1], node.coords[2]]
      coords.set(node.id, c)
      femrsModel.addNode(node.id, c[0], c[1], c[2])
    }
    // 刚性连接（P5.2）：结点全部加入之后逐自由度调用 `addMPC`（u_slave = u_master）。
    // 放在单元构造之前：MPC 只引用结点，与单元顺序无关；越早施加，一旦入口缺失
    // 或结点号非法就在装配开头失败，而不是先算完一堆单元再报。
    if ((model.mpcs ?? []).length > 0) this.#applyMpcs(femrsModel, model)

    // 单元密度：`gravityElements` 缺省时不动；给了范围时，未列出的单元传 0
    // （内核语义 `density > 0` 才产生自重与质量，所以 0 = 不施加）。
    // `massSource.selfWeight === false` 更进一步：本工况完全不写密度。
    // 这里不重写自重装配——内核的 `self_weight` 是唯一的体积力实现
    // （杆件 ρ·A·g、壳 ρ·t·g 的角点分配）；改写它必然与内核漂移（ADR-0022 §二④）。
    const massSelfWeight = massSource?.selfWeight !== false
    const effectiveDensity = (element: AnalysisElement): number | undefined => {
      if (!massSelfWeight) return 0
      const density = this.#density(element)
      if (density === undefined) return undefined
      if (gravityElements === undefined) return density
      return gravityElements.has(element.id) ? density : 0
    }

    const distributedLoads = elementDistributedLoadByElement(loadCase)
    const shellSurfaceLoads = elementShellSurfaceLoadByElement(loadCase)
    // 实体面压力（P5.2）：按 (单元, 面) 求和后逐个面调用内核入口；线性与非线性
    // 路径都走同一份数据（hex8_tl 的面压力是初始构形上的死荷载）。
    const solidFacePressures = elementFacePressureByElement(loadCase)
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
              `但 props 给出非零惯性积 Ivw=${describeValue(properties.iyz)}：` +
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
      if (isCableElementType(element.type)) {
        // 悬链线索在所有受支持路径上都由内核 `CatenaryCable` 表示：
        //  - nonlinear / arc-length：Newton 直接追踪悬链线平衡；
        //  - linear / modal / buckling / p-delta / transient：内核先在悬链线单元
        //    自身荷载（prestrain / 线荷载 / 温度 / 初应变）下求预加载参考平衡，
        //    再在参考切线上线性化（见 fem-core `solve_preload_equilibrium`）。
        // 因此这里不再按 mode 拒绝；IR 校验仍对未接通路径 fail-closed。
        const endpoints = frameEndpoints(element, coords)
        const cable = this.#cableProperties(element)
        // 内核 `addCatenaryCableFromStrain(...)`：`eps0` 仍按 L_s=L0(1+eps0)
        // 给出无应力长度；density 只进集中质量，**不会自动产生自重**——自重与
        // 显式线荷载都在 `#applyCatenaryLoads` 里用 setCatenaryDistributedLoad
        // 以 dead / proportional 两种口径显式施加。
        if (typeof femrsModel.addCatenaryCableFromStrain !== 'function') {
          throw new Error(
            `单元 ${element.id}（cable）需要弹性悬链线索单元，但当前 femrs 内核没有 ` +
              '`addCatenaryCableFromStrain` 入口。请升级 @building-in-one/fem-wasm 到 0.3.0+ ' +
              '（或把 FEMRS_MODULE 指向新的产物）；不会静默退回只受拉直线 Cable：' +
              '那既不支持线荷载，也不会有真实悬链线索形。',
          )
        }
        femrsModel.addCatenaryCableFromStrain(
          element.id,
          endpoints.n1,
          endpoints.n2,
          cable.E,
          cable.A,
          cable.prestrain,
          cable.density,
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
              `但 props 给出非零惯性积 Ivw=${describeValue(properties.iyz)}：` +
              '内核 frame3d_plastic 只做主轴弯曲，Ivw 耦合报 NOT_IMPLEMENTED。' +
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
        const { releaseI, releaseJ } = releaseMasks(element)
        const distributed = distributedLoads.get(element.id)
        const density = effectiveDensity(element)
        // `hinge1/hinge2` 传 false：释放统一由尾部位掩码表达。旧球铰
        // `['ry','rz']` 的掩码是 0x30，与 `hinge()` 逐位等价；不再同时传两套
        // （内核虽然取并集，但重复传会让"到底哪套生效"难以排查）。
        femrsModel.addFrame3D(
          element.id,
          n1,
          n2,
          properties.E,
          properties.A,
          properties.Iy,
          properties.Iz,
          properties.J,
          false,
          false,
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
          // 每端 6 位释放掩码（bit0..5 = ux,uy,uz,rx,ry,rz）；0 = 刚接。
          releaseI,
          releaseJ,
        )
        // 轴向（无论均布）与横向梯形/三角形：`setFrameLoad` 在单元加入模型
        // **之后**调用；横向均布仍由上面的 addFrame3D 传，与改造前逐位一致。
        applyRampLoads(femrsModel, element.id, distributed)
        continue
      }
      if (isAnySolidElementType(element.type)) {
        // P5.2 实体单元：
        //  - 线性 `hex8` / `tet4`：只有线性静力 / 模态（`#solveOneCase` 已按分析
        //    类型前置拒绝；这里再挡一次——`#buildGeometry` 被多条入口复用，
        //    漏一处就会变成"非线性里静默按线性实体装配"）；
        //  - 几何非线性 `hex8-tl`：线性静力（零构形切线）与非线性 / 弧长都允许；
        //  - 材料非线性 `hex8-j2`：只有非线性 / 弧长（内核无 solveStatic 入口）。
        const geometricSolid = isHex8TlElementType(element.type)
        const materialSolid = isHex8J2ElementType(element.type)
        if (materialSolid && mode === 'linear') {
          throw new Error(
            `[NOT_IMPLEMENTED] 单元 ${element.id} 是材料非线性实体（${element.type}），` +
              '不能进入线性装配：内核 solveStatic 对 hex8_j2 报 NOT_IMPLEMENTED。' +
              '请把该工况改成 nonlinear-static / arc-length，或改用线性实体（hex8 / tet4）。',
          )
        }
        if (!geometricSolid && !materialSolid && mode !== 'linear') {
          throw new Error(
            `[NOT_IMPLEMENTED] 单元 ${element.id} 是**线性**实体单元（${element.type}），` +
              '不能进入非线性装配：非线性 / 弧长只接受几何非线性实体 ' +
              `${HEX8_TL_ELEMENT_TYPE.id} 或材料非线性实体 ${HEX8_J2_ELEMENT_TYPE.id}` +
              '（线性实体的切线在零构形取一次就固定）。' +
              '请重新派生（nonlinear-static / arc-length 下 8 顶点体块会派生 hex8-tl / hex8-j2），' +
              '或改用线性静力。',
          )
        }
        const expectedCount =
          geometricSolid || materialSolid || element.type === HEX8_ELEMENT_TYPE.id ? 8 : 4
        if (element.nodes.length !== expectedCount) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点数为 ${element.nodes.length}，` +
              `应为 ${expectedCount}；IR 校验本应按 nodeCount 拦下，` +
              '请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const solid = this.#solidProperties(element)
        const density = effectiveDensity(element) ?? 0
        const nodes = [...element.nodes]
        if (geometricSolid) {
          const addHex8TL = femrsModel.addHex8TL
          if (typeof addHex8TL !== 'function') {
            throw new Error(
              `单元 ${element.id} 是几何非线性实体（hex8-tl），但当前 femrs WASM 产物没有 ` +
                '`addHex8TL` 入口。请升级并重建 femrs 的 WASM 产物（P5.2 需要 ' +
                '`addHex8TL(id, nodes[8], E, nu, density)`）。' +
                '不会静默退回线性 hex8——那会把几何非线性算成小位移解且看起来正常。',
            )
          }
          addHex8TL.call(femrsModel, element.id, nodes, solid.E, solid.nu, density)
        } else if (materialSolid) {
          const j2 = this.#solidJ2Properties(element)
          const addHex8J2 = femrsModel.addHex8J2
          if (typeof addHex8J2 !== 'function') {
            throw new Error(
              `单元 ${element.id} 是材料非线性实体（hex8-j2），但当前 femrs WASM 产物没有 ` +
                '`addHex8J2` 入口。请升级并重建 femrs 的 WASM 产物（P5.2b 需要 ' +
                '`addHex8J2(id, nodes[8], E, nu, fy, H, density)`）。' +
                '不会静默退回线性 hex8 / hex8-tl——那会把材料非线性算成弹性 / 几何非线性。',
            )
          }
          addHex8J2.call(
            femrsModel,
            element.id,
            nodes,
            solid.E,
            solid.nu,
            j2.fy,
            j2.hardening,
            density,
          )
        } else if (element.type === HEX8_ELEMENT_TYPE.id) {
          const addHex8 = femrsModel.addHex8
          if (typeof addHex8 !== 'function') {
            throw new Error(
              `单元 ${element.id} 是实体单元（hex8），但当前 femrs WASM 产物没有 ` +
                '`addHex8` 入口。请升级并重建 femrs 的 WASM 产物（P5.1 需要 ' +
                '`addHex8(id, nodes[8], E, nu, density)`）。' +
                '不会静默改用其它单元——那会把三维实体算成面 / 杆。',
            )
          }
          addHex8.call(femrsModel, element.id, nodes, solid.E, solid.nu, density)
        } else {
          const addTet4 = femrsModel.addTet4
          if (typeof addTet4 !== 'function') {
            throw new Error(
              `单元 ${element.id} 是实体单元（tet4），但当前 femrs WASM 产物没有 ` +
                '`addTet4` 入口。请升级并重建 femrs 的 WASM 产物（P5.1 需要 ' +
                '`addTet4(id, nodes[4], E, nu, density)`）。' +
                '不会静默改用其它单元——那会把三维实体算成面 / 杆。',
            )
          }
          addTet4.call(femrsModel, element.id, nodes, solid.E, solid.nu, density)
        }
        // 面压力必须在单元加入模型之后施加（内核按单元查面）。
        applySolidFacePressures(femrsModel, element, solidFacePressures.get(element.id))
        continue
      }
      if (isShell3ElementType(element.type)) {
        // 三角壳（shell3 / shell3-corotational）：荷载入口与 addShell4 对齐
        // （pressure + setShellMembraneLoad + density 自重）。共旋版只在
        // nonlinear-static / arc-length 下合法；线性版与 shell4 一样可用于
        // 线性静力 / 模态 / 屈曲 / P-Δ / 时程 / 反应谱，也可与共旋单元混合。
        const corotational = element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
        if (corotational && mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋三角壳（${SHELL3_COROTATIONAL_ELEMENT_TYPE.id}），` +
              '但本次分析不是 nonlinear-static / arc-length：' +
              'solveStatic 在零构形上取一次切线，等价于一块线性 DKT 三角壳（大位移下结果无意义）；' +
              '共旋三角壳的切线只对 Newton 大位移路径有意义。' +
              '请把分析类型改为 nonlinear-static / arc-length，或把该单元派生回 shell3。',
          )
        }
        const nodes = [element.nodes[0], element.nodes[1], element.nodes[2]]
        if (nodes.some((node) => node === undefined)) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点不足 3 个，无法构造三角壳；` +
              'IR 校验本应按 nodeCount 拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const shell3 = this.#shellProperties(element)
        const density = effectiveDensity(element) ?? 0
        const surfaceLoad = shellSurfaceLoads.get(element.id)
        const pressure = surfaceLoad?.q3
        if (corotational) {
          const addCorotational = femrsModel.addShell3Corotational
          if (typeof addCorotational !== 'function') {
            throw new Error(
              `单元 ${element.id} 是共旋三角壳（${element.type}），但当前 femrs WASM 产物没有 ` +
                '`addShell3Corotational` 入口。请升级并重建 femrs 的 WASM 产物 ' +
                '（需要 `addShell3Corotational(id, nodes[3], E, nu, t, density, pressure?)`）。',
            )
          }
          addCorotational.call(
            femrsModel,
            element.id,
            nodes as [number, number, number],
            shell3.E,
            shell3.nu,
            shell3.thickness,
            density,
            pressure === 0 ? undefined : pressure,
          )
        } else {
          femrsModel.addShell3(
            element.id,
            nodes as [number, number, number],
            shell3.E,
            shell3.nu,
            shell3.thickness,
            density,
            pressure === 0 ? undefined : pressure,
          )
        }
        // 面内牵引走独立入口，且必须在单元加入模型之后调用。
        if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
          const setMembraneLoad = femrsModel.setShellMembraneLoad
          if (typeof setMembraneLoad !== 'function') {
            throw new Error(
              `单元 ${element.id}（${element.type}）有面内牵引荷载（q1=${surfaceLoad.q1}、` +
                `q2=${surfaceLoad.q2} N/m²），但当前 femrs 产物没有 ` +
                '`setShellMembraneLoad` 入口。请升级并重建 femrs 的 WASM 产物。',
            )
          }
          setMembraneLoad.call(femrsModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
        }
        continue
      }
      if (isTensionMembrane4ElementType(element.type)) {
        // P4-B 张拉膜：4 结点 TL 膜（3 平动 / 结点），只接非线性静力。
        //
        // 与壳分支的差别：
        //  - 构造入口 `addTensionMembrane4`（没有 6 自由度、没有共旋框架）；
        //  - 法向压力 **可以** 传（横向刚度来自预张力几何刚度），面内牵引走同一个
        //    `setShellMembraneLoad`；
        //  - 预张力（面内初始应变）来自单元 props `prestrainX/prestrainY`
        //    （由面截面派生，负值 = 预张），与索的 `eps0` 同号；
        //  - 只有 `nonlinear-static` 一条路径：线性 / 模态 / 屈曲 / P-Δ / 时程都
        //    没有"张紧 ⇄ 松弛"状态量（IR 校验已按工况拦，这里对直接调 solve 再挡一次）。
        if (mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是张拉膜（${TENSION_MEMBRANE4_ELEMENT_TYPE.id}），` +
              '但本次分析不是几何非线性静力：张拉膜的只拉主动集与预张力释放只在 ' +
              'Newton 路径上追踪；线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都没有这条状态机。' +
              '请把分析类型改为 nonlinear-static。',
          )
        }
        const [m1, m2, m3, m4] = element.nodes
        if (m1 === undefined || m2 === undefined || m3 === undefined || m4 === undefined) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点不足 4 个，无法构造张拉膜单元；` +
              'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const membrane = this.#shellProperties(element)
        const density = effectiveDensity(element) ?? 0
        const surfaceLoad = shellSurfaceLoads.get(element.id)
        const pressure = surfaceLoad?.q3
        const prestrain = this.#tensionMembranePrestrain(element)
        if (typeof femrsModel.addTensionMembrane4 !== 'function') {
          throw new Error(
            `单元 ${element.id} 是张拉膜（${TENSION_MEMBRANE4_ELEMENT_TYPE.id}），但当前 femrs ` +
              'WASM 产物没有 `addTensionMembrane4` 入口。请升级并重建 femrs 的 WASM 产物——' +
              '本适配层需要 `addTensionMembrane4(id, nodes, E, nu, t, density, pressure?, ' +
              'prestrainX?, prestrainY?, prestrainXY?)`。不会静默退回壳 / 普通膜：' +
              '那会把只拉与预张力语义丢掉。',
          )
        }
        femrsModel.addTensionMembrane4(
          element.id,
          [m1, m2, m3, m4],
          membrane.E,
          membrane.nu,
          membrane.thickness,
          density,
          pressure === 0 ? undefined : pressure,
          prestrain.x === 0 ? undefined : prestrain.x,
          prestrain.y === 0 ? undefined : prestrain.y,
          prestrain.xy === 0 ? undefined : prestrain.xy,
        )
        // 面内牵引走同一个内核入口（必须在单元加入模型之后调用）。
        if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
          const setMembraneLoad = femrsModel.setShellMembraneLoad
          if (typeof setMembraneLoad !== 'function') {
            throw new Error(
              `单元 ${element.id} 有面内牵引荷载（q1=${surfaceLoad.q1}、q2=${surfaceLoad.q2} N/m²），` +
                '但当前 femrs 产物没有 setShellMembraneLoad 入口。请升级并重建 WASM 产物。',
            )
          }
          setMembraneLoad.call(femrsModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
        }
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
      if (isTrianglePlateMembraneElementType(element.type)) {
        // P4.2b 三角纯板 / 纯膜（3 结点）。与四边形版（下一分支）共用同一套
        // props / 面荷载分量 / 路径门禁语义，只有**结点数**与内核入口不同：
        //  - plate3 / membrane3：线性静力 + 模态；
        //  - plate3-corotational / membrane3-corotational：非线性静力 + 弧长。
        const corotational = isCorotationalPlateMembraneElementType(element.type)
        if (corotational && mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋三角纯板 / 纯膜（${element.type}），但本次分析不是 ` +
              'nonlinear-static / arc-length：共旋版只有几何非线性语义（共旋切线只对 ' +
              'Newton 大位移路径有意义；模态没有共旋一致质量）。' +
              '请把分析类型改为 nonlinear-static / arc-length，或把该单元派生回线性 plate3 / membrane3。',
          )
        }
        if (!corotational && mode !== 'linear') {
          throw new Error(
            `[NOT_IMPLEMENTED] 单元 ${element.id} 是线性三角纯板/纯膜（${element.type}），` +
              '不能进入非线性装配：线性版只有小位移刚度，非线性 / 弧长需要共旋三角板/膜。' +
              '请改用共旋版本，或用线性静力 / 模态求解。',
          )
        }
        const [n1, n2, n3] = element.nodes
        if (n1 === undefined || n2 === undefined || n3 === undefined) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点不足 3 个，无法构造三角面单元；` +
              'IR 校验本应按 nodeCount 拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const props = this.#shellProperties(element)
        const density = effectiveDensity(element) ?? 0
        const surfaceLoad = shellSurfaceLoads.get(element.id)
        const nodes: [number, number, number] = [n1, n2, n3]
        const pressure = surfaceLoad?.q3
        if (isPlateElementType(element.type)) {
          if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
            throw new Error(
              `surface-load-plate-in-plane-unsupported: 单元 ${element.id} 是纯三角板（${element.type}），` +
                `但本工况有非零面内牵引 q1=${surfaceLoad.q1}、q2=${surfaceLoad.q2} N/m²：` +
                '纯板没有膜刚度，面内牵引没有传力路径。IR 校验本应拦下；' +
                '请把该面的行为改成 shell / membrane，或删除面内分量。',
            )
          }
          if (corotational) {
            const addCorotational = femrsModel.addPlate3Corotational
            if (typeof addCorotational !== 'function') {
              throw new Error(
                `单元 ${element.id} 是共旋三角纯板（${element.type}），但当前 femrs WASM 产物没有 ` +
                  '`addPlate3Corotational` 入口。请升级并重建 femrs 的 WASM 产物（P4.2b 需要 ' +
                  '`addPlate3Corotational(id, nodes[3], E, nu, t, density, pressure?)`）。' +
                  '不会静默改用线性 plate3——那会把大位移结果算成小位移解。',
              )
            }
            addCorotational.call(
              femrsModel,
              element.id,
              nodes,
              props.E,
              props.nu,
              props.thickness,
              density,
              pressure === 0 ? undefined : pressure,
            )
          } else {
            const addPlate3 = femrsModel.addPlate3
            if (typeof addPlate3 !== 'function') {
              throw new Error(
                `单元 ${element.id} 是纯三角板（plate3），但当前 femrs WASM 产物没有 ` +
                  '`addPlate3` 入口。请升级并重建 femrs 的 WASM 产物（P4.2b 需要 ' +
                  '`addPlate3(id, nodes[3], E, nu, t, density, pressure?)`）。' +
                  '不会静默改用 shell3——那会把"无膜刚度"算成"有膜刚度"。',
              )
            }
            addPlate3.call(
              femrsModel,
              element.id,
              nodes,
              props.E,
              props.nu,
              props.thickness,
              density,
              pressure === 0 ? undefined : pressure,
            )
          }
          continue
        }
        // 纯三角膜：没有 pressure 参数，法向压力必须显式拒绝。
        if (pressure !== undefined && pressure !== 0) {
          throw new Error(
            `surface-load-membrane-normal-unsupported: 单元 ${element.id} 是纯三角膜（${element.type}），` +
              `但本工况有非零法向压力 q3=${pressure} N/m²：纯膜没有弯曲刚度，` +
              '法向压力没有传力路径。IR 校验本应拦下；请把该面的行为改成 shell / plate，' +
              '或删除法向分量。',
          )
        }
        if (corotational) {
          const addCorotational = femrsModel.addMembrane3Corotational
          if (typeof addCorotational !== 'function') {
            throw new Error(
              `单元 ${element.id} 是共旋三角纯膜（${element.type}），但当前 femrs WASM 产物没有 ` +
                '`addMembrane3Corotational` 入口。请升级并重建 femrs 的 WASM 产物（P4.2b 需要 ' +
                '`addMembrane3Corotational(id, nodes[3], E, nu, t, density)`）。' +
                '不会静默改用线性 membrane3——那会把大位移结果算成小位移解。',
            )
          }
          addCorotational.call(
            femrsModel,
            element.id,
            nodes,
            props.E,
            props.nu,
            props.thickness,
            density,
          )
        } else {
          const addMembrane3 = femrsModel.addMembrane3
          if (typeof addMembrane3 !== 'function') {
            throw new Error(
              `单元 ${element.id} 是纯三角膜（membrane3），但当前 femrs WASM 产物没有 ` +
                '`addMembrane3` 入口。请升级并重建 femrs 的 WASM 产物（P4.2b 需要 ' +
                '`addMembrane3(id, nodes[3], E, nu, t, density)`）。' +
                '不会静默改用 shell3——那会把"无弯曲刚度"算成"有弯曲刚度"。',
            )
          }
          addMembrane3.call(
            femrsModel,
            element.id,
            nodes,
            props.E,
            props.nu,
            props.thickness,
            density,
          )
        }
        if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
          const setMembraneLoad = femrsModel.setShellMembraneLoad
          if (typeof setMembraneLoad !== 'function') {
            throw new Error(
              `单元 ${element.id}（${element.type}）有面内牵引荷载（q1=${surfaceLoad.q1}、` +
                `q2=${surfaceLoad.q2} N/m²），但当前 femrs 产物没有 ` +
                '`setShellMembraneLoad` 入口。请升级并重建 femrs 的 WASM 产物。',
            )
          }
          setMembraneLoad.call(femrsModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
        }
        continue
      }
      if (isPlateMembraneElementType(element.type)) {
        // P4.1 线性 / P4.2 共旋纯板 / 纯膜：与壳共用同一套 props（E/ν/t）与几何
        // （4 个角点），但内核入口与荷载能力不同：
        //  - plate：只有法向压力（pressure），面内牵引无传力路径；
        //  - membrane：只有面内牵引（setShellMembraneLoad），没有压力参数；
        //  - 线性版只能进 linear 装配，共旋版只能进 nonlinear 装配。
        const corotational = isCorotationalPlateMembraneElementType(element.type)
        if (corotational && mode !== 'nonlinear') {
          throw new Error(
            `单元 ${element.id} 是共旋纯板 / 纯膜（${element.type}），但本次分析不是 ` +
              'nonlinear-static / arc-length：共旋版只有几何非线性语义（共旋切线只对 ' +
              'Newton 大位移路径有意义；模态没有共旋一致质量）。' +
              '请把分析类型改为 nonlinear-static / arc-length，或把该单元派生回线性 plate4 / membrane4。',
          )
        }
        if (!corotational && mode !== 'linear') {
          throw new Error(
            `[NOT_IMPLEMENTED] 单元 ${element.id} 是线性纯板/纯膜（${element.type}），` +
              '不能进入非线性装配：线性版只有小位移刚度，非线性 / 弧长需要共旋板/膜。' +
              '请改用共旋版本，或用线性静力 / 模态求解。',
          )
        }
        const [n1, n2, n3, n4] = element.nodes
        if (n1 === undefined || n2 === undefined || n3 === undefined || n4 === undefined) {
          throw new Error(
            `单元 ${element.id}（${element.type}）的结点不足 4 个，无法构造面单元；` +
              'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
          )
        }
        const props = this.#shellProperties(element)
        const density = effectiveDensity(element) ?? 0
        const surfaceLoad = shellSurfaceLoads.get(element.id)
        const nodes: [number, number, number, number] = [n1, n2, n3, n4]
        const pressure = surfaceLoad?.q3
        if (isPlateElementType(element.type)) {
          if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
            throw new Error(
              `surface-load-plate-in-plane-unsupported: 单元 ${element.id} 是纯板（${element.type}），` +
                `但本工况有非零面内牵引 q1=${surfaceLoad.q1}、q2=${surfaceLoad.q2} N/m²：` +
                '纯板没有膜刚度，面内牵引没有传力路径。IR 校验本应拦下；' +
                '请把该面的行为改成 shell / membrane，或删除面内分量。',
            )
          }
          if (corotational) {
            const addCorotational = femrsModel.addPlate4Corotational
            if (typeof addCorotational !== 'function') {
              throw new Error(
                `单元 ${element.id} 是共旋纯板（${element.type}），但当前 femrs WASM 产物没有 ` +
                  '`addPlate4Corotational` 入口。请升级并重建 femrs 的 WASM 产物（P4.2 需要 ' +
                  '`addPlate4Corotational(id, nodes, E, nu, t, density, pressure?)`）。' +
                  '不会静默改用线性 plate4——那会把大位移结果算成小位移解。',
              )
            }
            addCorotational.call(
              femrsModel,
              element.id,
              nodes,
              props.E,
              props.nu,
              props.thickness,
              density,
              pressure === 0 ? undefined : pressure,
            )
          } else {
            const addPlate4 = femrsModel.addPlate4
            if (typeof addPlate4 !== 'function') {
              throw new Error(
                `单元 ${element.id} 是纯板（plate4），但当前 femrs WASM 产物没有 ` +
                  '`addPlate4` 入口。请升级并重建 femrs 的 WASM 产物（P4.1 需要 ' +
                  '`addPlate4(id, nodes, E, nu, t, density, pressure?)`）。' +
                  '不会静默改用 shell4——那会把"无膜刚度"算成"有膜刚度"。',
              )
            }
            addPlate4.call(
              femrsModel,
              element.id,
              nodes,
              props.E,
              props.nu,
              props.thickness,
              density,
              pressure === 0 ? undefined : pressure,
            )
          }
          continue
        }
        // 纯膜：没有 pressure 参数，法向压力必须显式拒绝。
        if (pressure !== undefined && pressure !== 0) {
          throw new Error(
            `surface-load-membrane-normal-unsupported: 单元 ${element.id} 是纯膜（${element.type}），` +
              `但本工况有非零法向压力 q3=${pressure} N/m²：纯膜没有弯曲刚度，` +
              '法向压力没有传力路径。IR 校验本应拦下；请把该面的行为改成 shell / plate，' +
              '或删除法向分量。',
          )
        }
        if (corotational) {
          const addCorotational = femrsModel.addMembrane4Corotational
          if (typeof addCorotational !== 'function') {
            throw new Error(
              `单元 ${element.id} 是共旋纯膜（${element.type}），但当前 femrs WASM 产物没有 ` +
                '`addMembrane4Corotational` 入口。请升级并重建 femrs 的 WASM 产物（P4.2 需要 ' +
                '`addMembrane4Corotational(id, nodes, E, nu, t, density)`）。' +
                '不会静默改用线性 membrane4——那会把大位移结果算成小位移解。',
            )
          }
          addCorotational.call(
            femrsModel,
            element.id,
            nodes,
            props.E,
            props.nu,
            props.thickness,
            density,
          )
        } else {
          const addMembrane4 = femrsModel.addMembrane4
          if (typeof addMembrane4 !== 'function') {
            throw new Error(
              `单元 ${element.id} 是纯膜（membrane4），但当前 femrs WASM 产物没有 ` +
                '`addMembrane4` 入口。请升级并重建 femrs 的 WASM 产物（P4.1 需要 ' +
                '`addMembrane4(id, nodes, E, nu, t, density)`）。' +
                '不会静默改用 shell4——那会把"无弯曲刚度"算成"有弯曲刚度"。',
            )
          }
          addMembrane4.call(
            femrsModel,
            element.id,
            nodes,
            props.E,
            props.nu,
            props.thickness,
            density,
          )
        }
        if (surfaceLoad !== undefined && (surfaceLoad.q1 !== 0 || surfaceLoad.q2 !== 0)) {
          const setMembraneLoad = femrsModel.setShellMembraneLoad
          if (typeof setMembraneLoad !== 'function') {
            throw new Error(
              `单元 ${element.id}（${element.type}）有面内牵引荷载（q1=${surfaceLoad.q1}、` +
                `q2=${surfaceLoad.q2} N/m²），但当前 femrs 产物没有 ` +
                '`setShellMembraneLoad` 入口。请升级并重建 femrs 的 WASM 产物。',
            )
          }
          setMembraneLoad.call(femrsModel, element.id, surfaceLoad.q1, surfaceLoad.q2)
        }
        continue
      }
      if (element.type === LINK_ELEMENT_TYPE.id) {
        // Link 不接受任何分布荷载（IR 校验按 loadComponents=0 机械拒绝），这里
        // 不读 udls / shellSurfaceLoads。构造分派见 `#addLinkElement`：
        // 旧 k1..k6 → addLink；扩展 → addLinkEx；非线性本构 → addNonlinearLink。
        this.#addLinkElement(
          femrsModel,
          element,
          effectiveLinkNonlinearity === 'nonlinear',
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
   * **非线性静力仍需折算成结点力的自重**（当前只剩张拉膜）。
   *
   * 悬链线索（cable）的密度只进集中质量，内核不会自动产生自重；它的自重由
   * {@link #applyCatenaryLoads} 以恒定 dead distributed load 施加到单元本身，
   * **不能**在这里再加两端节点力（那会重复计载）。张拉膜仍没有内核分布荷载
   * 入口，所以 ρ·t·A₀·g 继续按参考构形均分到四个结点。
   *
   * ## 只支持全索 / 膜模型
   *
   * 框架 / 壳 / 实体在非线性路径里没有 density 入口；若它们也带自重，静默只施加
   * 一部分会让总荷载偏小。因此只要模型里有"带密度的非索/非膜单元"，这里显式
   * 失败并给出替代（把框架自重折算成节点力写入工况 forces）。IR 校验的
   * `loadcase-gravity-in-nonlinear` 按同一条判据放行 / 拒绝——两层是同一口径。
   */
  #nonlinearGravityNodalLoads(
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): readonly NodalLoadContribution[] {
    const gravityFactor = loadCase.gravity ?? 0
    if (gravityFactor === 0) return []
    const gravityFilter = this.#gravityElementFilter(model, loadCase)
    const included = (elementId: number): boolean =>
      gravityFilter === undefined || gravityFilter.has(elementId)
    const acceleration = this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION
    // 结点坐标：张拉膜的参考面积用。
    const coords = new Map<number, readonly [number, number, number]>()
    for (const node of model.nodes) coords.set(node.id, node.coords)
    const loads: NodalLoadContribution[] = []
    for (const element of model.elements) {
      const density = this.#density(element)
      if (isTensionMembrane4ElementType(element.type)) {
        // 张拉膜自重（P4-B）：与索同一思路——内核非线性路径没有重力项，
        // 适配层把 ρ·t·A₀·g 均分到 4 个结点（全局 −Z）。A₀ 取参考构形的
        // 三角形面积（对角线叉积；平面四边形精确）。
        if (!included(element.id)) continue
        if (density === undefined) continue
        const thickness = element.props?.['thickness']
        if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
          throw new Error(
            `单元 ${element.id}（tension-membrane4）带 density 但 thickness=${describeValue(thickness)} 非法：` +
              '自重按 ρ·t·A₀ 计算，厚度必须是正的有限数（米）。',
          )
        }
        const corners = element.nodes
        if (corners.length !== 4) {
          throw new Error(
            `单元 ${element.id}（tension-membrane4）的结点数 ${corners.length} ≠ 4，无法计算膜面积与自重。`,
          )
        }
        const p0 = coords.get(corners[0]!)
        const p1 = coords.get(corners[1]!)
        const p2 = coords.get(corners[2]!)
        const p3 = coords.get(corners[3]!)
        if (p0 === undefined || p1 === undefined || p2 === undefined || p3 === undefined) {
          throw new Error(
            `单元 ${element.id}（tension-membrane4）的结点坐标缺失，无法计算膜面积与自重；` +
              '请检查模型结点表是否被裁剪。',
          )
        }
        const d1 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]] as const
        const d2 = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]] as const
        const cross = [
          d1[1] * d2[2] - d1[2] * d2[1],
          d1[2] * d2[0] - d1[0] * d2[2],
          d1[0] * d2[1] - d1[1] * d2[0],
        ] as const
        const area = Math.hypot(cross[0], cross[1], cross[2]) / 2
        if (!(area > 0)) {
          throw new Error(`单元 ${element.id}（tension-membrane4）参考面积为 0，无法计算自重。`)
        }
        if (model.dofs < 3) {
          throw new Error(
            `工况「${loadCase.name}」带 gravity，但模型自由度数 dofs=${String(model.dofs)} < 3：` +
              '重力是全局 −Z 方向，2 自由度模型没有竖向自由度，自重无法施加。',
          )
        }
        const weight = density * thickness * area * acceleration * gravityFactor
        if (!Number.isFinite(weight)) {
          throw new Error(
            `单元 ${element.id}（tension-membrane4）自重 ${String(weight)} 不是有限数：` +
              '请检查 density / thickness / 膜面积。',
          )
        }
        if (weight === 0) continue
        for (const node of corners) loads.push({ node, dof: 2, value: -weight / 4 })
        continue
      }
      if (isCableElementType(element.type)) {
        // 悬链线索自重走 `#applyCatenaryLoads` 的内核 dead load，
        // 这里绝不能再折算节点力。
        continue
      }
      if (density !== undefined && included(element.id)) {
        throw new Error(
          `loadcase-gravity-in-nonlinear: 工况「${loadCase.name}」带 gravity=${String(gravityFactor)}，` +
            `但模型里的单元 ${element.id}（${element.type}）既不是张拉膜（折算节点力）也不是悬链线索` +
            `（走 dead load），却带 density=${String(density)}：` +
            '框架 / 壳 / 实体的非线性自重没有装配路径，静默只加一部分会让总荷载偏小。' +
            '请把这些单元的自重折算成结点力写入工况的 forces，或把 gravity 置 0。',
        )
      }
    }
    return loads
  }

  /**
   * 给悬链线索施加本工况的线荷载、索内集中荷载与自重。
   *
   * - 线荷载：IR `ElementLoad.components` 对 cable 已是**全局**向量（局部方向在
   *   派生层按参考弦线局部基解析）；`ramp` 是 j 端集度。两端相同的均布走
   *   `setCatenaryDistributedLoad(..., true)`（向后兼容），梯形 / 三角形走
   *   `clearCatenaryLineLoads` + `addCatenaryLineLoad`，由内核分段积分；
   * - 索内集中荷载：`elementPointLoads` 走 `clearCatenaryPointLoads` +
   *   `addCatenaryPointLoad`，按 `atFraction` 在悬链线平衡里切开积分区间；
   * - `gravity ≠ 0` 时材料自重 `ρ·A·g` 以恒定 dead load 施加；
   * - `gravityOnly = true` 时只施加自重（用于屈曲自重等效结点力的孪生模型，
   *   不能把参考工况的线荷载 / 集中荷载混进孪生模型）。
   */
  #applyCatenaryLoads(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
    gravityOnly = false,
  ): void {
    const cables = model.elements.filter((element) => isCableElementType(element.type))
    if (cables.length === 0) return
    const setDistributed = femrsModel.setCatenaryDistributedLoad
    if (typeof setDistributed !== 'function') {
      throw new Error(
        '当前 femrs 内核没有 `setCatenaryDistributedLoad` 入口，无法给悬链线索施加自重 / ' +
          '线荷载。请升级 @building-in-one/fem-wasm 到 0.3.0+，并把 FEMRS_MODULE 指向新的产物；' +
          '不会静默忽略这部分荷载。',
      )
    }
    const lineLoads = gravityOnly
      ? new Map<number, CatenaryLineLoadVector>()
      : catenaryLineLoadsByElement(loadCase, model)
    const pointLoads = gravityOnly
      ? new Map<number, readonly CatenaryPointLoadVector[]>()
      : catenaryPointLoadsByElement(loadCase, model)
    const gravityFactor = loadCase.gravity ?? 0
    const gravityFilter = this.#gravityElementFilter(model, loadCase)
    const acceleration = this.#options.gravity ?? DEFAULT_GRAVITY_ACCELERATION
    for (const element of cables) {
      const line = lineLoads.get(element.id)
      if (line !== undefined) {
        const uniform =
          line.start[0] === line.end[0] &&
          line.start[1] === line.end[1] &&
          line.start[2] === line.end[2]
        if (uniform) {
          setDistributed.call(
            femrsModel,
            element.id,
            line.start[0],
            line.start[1],
            line.start[2],
            true,
          )
        } else {
          const clearLine = femrsModel.clearCatenaryLineLoads
          const addLine = femrsModel.addCatenaryLineLoad
          if (typeof clearLine !== 'function' || typeof addLine !== 'function') {
            throw new Error(
              `单元 ${element.id}（cable）带梯形 / 三角形线荷载（两端集度不同），但当前 femrs ` +
                '产物没有 `clearCatenaryLineLoads` / `addCatenaryLineLoad` 入口：' +
                '不会静默退化成均布（那会改变沿索荷载分布与垂度）。请升级并重建 femrs WASM。',
            )
          }
          clearLine.call(femrsModel, element.id)
          addLine.call(
            femrsModel,
            element.id,
            false,
            line.start[0],
            line.start[1],
            line.start[2],
            line.end[0],
            line.end[1],
            line.end[2],
            true,
          )
        }
      }
      const points = pointLoads.get(element.id)
      if (points !== undefined && points.length > 0) {
        const clearPoints = femrsModel.clearCatenaryPointLoads
        const addPoint = femrsModel.addCatenaryPointLoad
        if (typeof clearPoints !== 'function' || typeof addPoint !== 'function') {
          throw new Error(
            `单元 ${element.id}（cable）带索内集中荷载（elementPointLoads），但当前 femrs ` +
              '产物没有 `clearCatenaryPointLoads` / `addCatenaryPointLoad` 入口：' +
              '不会静默把它折算成端部节点力。请升级并重建 femrs WASM。',
          )
        }
        clearPoints.call(femrsModel, element.id)
        for (const point of points) {
          addPoint.call(
            femrsModel,
            element.id,
            point.atFraction,
            point.frame === 'local',
            point.force[0],
            point.force[1],
            point.force[2],
            true,
          )
        }
      }
      if (gravityFactor === 0) continue
      if (gravityFilter !== undefined && !gravityFilter.has(element.id)) continue
      const density = this.#density(element)
      if (density === undefined || density === 0) continue
      const { A } = this.#cableProperties(element)
      if (model.dofs < 3) {
        throw new Error(
          `工况「${loadCase.name}」带 gravity，但模型自由度数 dofs=${String(model.dofs)} < 3：` +
            '重力是全局 −Z 方向，2 自由度（只 uX/uY）模型没有竖向自由度，' +
            '悬链线索的自重无法作为 dead load 施加。请用 3 个以上自由度的模型，或把 gravity 置 0。',
        )
      }
      const weight = density * A * acceleration * gravityFactor
      if (!Number.isFinite(weight)) {
        throw new Error(
          `单元 ${element.id}（cable）自重 ${String(weight)} 不是有限数：请检查 density / A / gravity。`,
        )
      }
      if (weight === 0) continue
      setDistributed.call(femrsModel, element.id, 0, 0, -weight, false)
    }
  }

  /**
   * 索单元的建模参数（`E` / `A` / `ε0` / `density`）。
   *
   * 与 `#trussProperties` 同一口径：`A` 只取**显式** `props.A`，不从 b/h 猜——
   * 索截面是 `CableSection`（材料 + 面积），派生一定写 `A`；手写 IR 漏了 A
   * 就显式失败，不拿一个"看起来合理"的面积继续算。
   *
   * `prestrain` 是均匀无应力应变 ε0：缺省 / null = 0；必须有限且 > −1
   * （无应力长度 `L0·(1+ε0)` 必须为正）。`density` 缺省 = 0（无质量；悬链线
   * 内核也不会自动产生自重），给出时必须是非负有限数。
   */
  #cableProperties(element: AnalysisElement): {
    readonly E: number
    readonly A: number
    readonly prestrain: number
    readonly density: number
  } {
    const props = element.props ?? {}
    const E = props['E']
    if (!isPositive(E)) {
      throw new Error(
        `单元 ${element.id}（cable）的弹性模量 E=${describeValue(E)} 非法：` +
          '必须是正的有限数（Pa）；零 / 非有限值会让轴向刚度退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    const A = props['A']
    if (!isPositive(A)) {
      throw new Error(
        `单元 ${element.id}（cable）的截面积 A=${describeValue(A)} 非法：` +
          '必须是正的有限数（m²）；索只受轴力，A 是唯一的几何量。' +
          '请给 props.A（派生层由 CableSection.area 写入）。',
      )
    }
    const rawPrestrain: unknown = props['prestrain']
    const prestrain = rawPrestrain === undefined || rawPrestrain === null ? 0 : rawPrestrain
    if (typeof prestrain !== 'number' || !Number.isFinite(prestrain)) {
      throw new Error(
        `单元 ${element.id}（cable）的 prestrain=${describeValue(prestrain)} 非法：` +
          '必须是有限数（无应力应变 ε0，无量纲；负 = 预张）。',
      )
    }
    if (!(prestrain > -1)) {
      throw new Error(
        `单元 ${element.id}（cable）的 prestrain=${String(prestrain)} 必须 > −1：` +
          '无应力长度 L0·(1+ε0) 在 ε0 ≤ −1 时为 0 或负，索无法定义。',
      )
    }
    const rawDensity: unknown = props['density']
    const density = rawDensity === undefined || rawDensity === null ? 0 : rawDensity
    if (typeof density !== 'number' || !Number.isFinite(density) || density < 0) {
      throw new Error(
        `单元 ${element.id}（cable）的 density=${describeValue(density)} 非法：` +
          '必须是非负有限数（kg/m³）；0 = 无质量 / 无自重。',
      )
    }
    return { E, A, prestrain, density }
  }

  /**
   * 实体单元（hex8 / tet4）的弹性参数（`E` / `ν`）。
   *
   * 键的**存在性**由 IR 校验的 `requiredProps = ['E', 'nu']` 保证，这里校验
   * **值的合法性**：`E` 必须正有限；ν 必须满足 `−1 < ν < 0.5`（三维弹性矩阵
   * `D(E,ν)` 的分母 `(1+ν)(1−2ν)` 在 ν = −1 / 0.5 处退化——内核 `d_solid`
   * 不会报错，只会给出 ±Infinity / 0 的刚度）。
   *
   * 密度不在这里：它由 {@link FemrsSolver.#density} 从 props 读，缺省 0
   * （无质量 / 无自重），"模态 / 自重缺密度"由 `#assertMass` 与派生层拒绝。
   */
  #solidProperties(element: AnalysisElement): { readonly E: number; readonly nu: number } {
    const props = element.props ?? {}
    const E = props['E']
    if (!isPositive(E)) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的弹性模量 E=${describeValue(E)} 非法：` +
          '必须是正的有限数（Pa）；零 / 非有限值会让三维刚度矩阵退化或变成 NaN。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
      )
    }
    const nu = props['nu']
    if (typeof nu !== 'number' || !Number.isFinite(nu) || nu <= -1 || nu >= 0.5) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的泊松比 nu=${describeValue(nu)} 非法：` +
          '三维实体要求 −1 < ν < 0.5（D(E,ν) 的分母 (1+ν)(1−2ν) 在端点退化；' +
          'ν → 0.5 还会体积自锁）。实体没有 wasm 兼容缺省可退——派生层必须显式写一个 ν。',
      )
    }
    return { E, nu }
  }

  /**
   * `hex8-j2` 的塑性参数（`fy` / `hardening`；P5.2b）。
   *
   * `fy` 的**存在性**由 IR 校验的 `requiredProps` 保证（`E`/`nu`/`fy`），这里校验
   * **值**：内核 `addHex8J2` 的 `fy` 必须是正的有限数，`H` 必须是有限非负数
   * （缺省 0 = 理想塑性）。给 NaN 会让屈服判定恒真/恒假，结果看起来正常却完全
   * 不是 J2——所以必须在装配前显式失败。
   */
  #solidJ2Properties(element: AnalysisElement): { readonly fy: number; readonly hardening: number } {
    const props = element.props ?? {}
    const fy = props['fy']
    if (typeof fy !== 'number' || !Number.isFinite(fy) || fy <= 0) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的屈服强度 fy=${describeValue(fy)} 非法：` +
          'J2 单元要求 fy 为正的有限数（Pa）。' +
          `实际 props 键：[${Object.keys(props).sort().join(', ')}]；` +
          '派生层在材料缺少 fy 时已拒绝，这里挡绕过派生的手写 IR。',
      )
    }
    const rawHardening = props['hardening']
    const hardening = rawHardening === undefined ? 0 : rawHardening
    if (typeof hardening !== 'number' || !Number.isFinite(hardening) || hardening < 0) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的等向硬化模量 hardening=${describeValue(rawHardening)} 非法：` +
          'J2 单元要求 H 为有限的非负数（Pa），缺省 0 = 理想塑性；负硬化（软化）本期未定义。',
      )
    }
    return { fy, hardening }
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
   * 张拉膜的面内**初始（无应力）应变**（IR props `prestrainX/Y`，无量纲、
   * **负值 = 预张**）。缺省 / 省略 = 0。
   *
   * IR 是求解器的权威输入，可能由调用方手写（不经派生层），所以这里按内核
   * `TensionMembrane4` 的同一套规则再查一遍：有限、`> −1`（−1 对应零尺寸）。
   * 不把非法值写进单元——NaN 会让只拉判据恒为 false，元素永远"松弛"。
   */
  #tensionMembranePrestrain(
    element: AnalysisElement,
  ): { readonly x: number; readonly y: number; readonly xy: number } {
    const props = element.props ?? {}
    const read = (key: string): number => {
      const raw = props[key]
      if (raw === undefined) return 0
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new Error(
          `单元 ${element.id}（${element.type}）的张拉膜预张力 ${key}=${describeValue(raw)} 非法：` +
            '必须是有限数（无量纲无应力应变，负值 = 预张）。',
        )
      }
      if (raw <= -1) {
        throw new Error(
          `单元 ${element.id}（${element.type}）的张拉膜预张力 ${key}=${String(raw)} 必须 > −1：` +
            '初始应变 −1 对应零尺寸的无应力构形，张拉膜无法定义。',
        )
      }
      return raw
    }
    return { x: read('prestrainX'), y: read('prestrainY'), xy: read('prestrainXY') }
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
    for (const key of LINK_STIFFNESS_KEYS) {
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

  /** 读取并校验 Link 的 6 个对角刚度（扩展 Link 允许全 0，由 fixed / 耦合矩阵承担连接）。 */
  #linkDiagonalValues(
    element: AnalysisElement,
    allowAllZero: boolean,
  ): readonly [number, number, number, number, number, number] {
    const props = element.props ?? {}
    const values: number[] = []
    for (const key of LINK_STIFFNESS_KEYS) {
      const value = props[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(
          `单元 ${element.id}（link）的刚度 ${key}=${describeValue(value)} 非法：` +
            '6 个刚度必须是非负有限数（k1..k3 平动 N/m、k4..k6 转动 N·m/rad；' +
            '0 = 该分量不连接）。负刚度会让结构自激失稳，内核也会报 INVALID_MODEL。' +
            `实际 props 键：[${Object.keys(props).sort().join(', ')}]`,
        )
      }
      values.push(value)
    }
    if (!allowAllZero && values.every((value) => value === 0)) {
      throw new Error(
        `单元 ${element.id}（link）的 6 个刚度全是 0：它不连接任何自由度（等于没建），` +
          '会让相关自由度矩阵奇异。请至少给一个非零刚度，或从模型里删掉这个单元。',
      )
    }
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

  /** 扩展线性 Link 的 `addLinkEx` paramsJson（只含内核 `LinkExParams` 认识的键）。 */
  #linkExParams(element: AnalysisElement): Record<string, unknown> {
    const props = element.props ?? {}
    const params: Record<string, unknown> = { k: [...this.#linkDiagonalValues(element, true)] }
    const parser = this.#linkParamParser(element, props, params)
    const cKeys = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] as const
    if (cKeys.some((key) => props[key] !== undefined)) {
      params['c'] = cKeys.map((key, index) => {
        const value = props[key]
        if (value === undefined) return 0
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error(
            `单元 ${element.id}（link）的阻尼 ${key}=${describeValue(value)} 非法：` +
              '阻尼必须是非负有限数（N·s/m 或 N·m·s/rad）。',
          )
        }
        void index
        return value
      })
    }
    parser.copy('beta')
    parser.axes()
    parser.copyNonnegative('mass')
    parser.rotInertia()
    parser.copyNonnegative('weight')
    parser.pDelta()
    parser.matrix('coupledStiffness')
    parser.matrix('coupledDamping')
    parser.fixed()
    parser.frequencyDependent()
    return params
  }

  /** 非线性 Link 的 `addNonlinearLink` paramsJson（`type` 单独传）。 */
  #nonlinearLinkParams(
    element: AnalysisElement,
    propertyType: string,
  ): Record<string, unknown> {
    const props = element.props ?? {}
    const directions = props['directions']
    if (typeof directions !== 'object' || directions === null || Array.isArray(directions)) {
      throw new Error(
        `单元 ${element.id}（link）是非线性 Link 属性（${propertyType}），但 props.directions ` +
          `不是按 U1..R3 索引的对象（实际 ${describeValue(directions)}）；无法构造非线性本构。`,
      )
    }
    const params: Record<string, unknown> = { directions }
    const parser = this.#linkParamParser(element, props, params)
    parser.copy('beta')
    parser.axes()
    parser.copyNonnegative('mass')
    parser.rotInertia()
    parser.copyNonnegative('weight')
    parser.pDelta()
    return params
  }

  /**
   * Link 参数 JSON 的公共字段收集器：只搬 `LinkExParams` / `NonlinearLinkParams`
   * 认识的键，并在写进 JSON 前按内核同一口径检查形状。返回对象直接写入 params。
   */
  #linkParamParser(
    element: AnalysisElement,
    props: Readonly<Record<string, unknown>>,
    target?: Record<string, unknown>,
  ): {
    copy(key: string): void
    copyNonnegative(key: string): void
    axes(): void
    rotInertia(): void
    pDelta(): void
    matrix(key: string): void
    fixed(): void
    frequencyDependent(): void
  } {
    const out = target ?? ({} as Record<string, unknown>)
    const valueOf = (key: string): unknown => props[key]
    const descriptor = {
      copy(key: string): void {
        const value = valueOf(key)
        if (value === undefined) return
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(
            `单元 ${element.id}（link）的 ${key}=${describeValue(value)} 非法：必须是有限数。`,
          )
        }
        out[key] = value
      },
      copyNonnegative(key: string): void {
        const value = valueOf(key)
        if (value === undefined) return
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error(
            `单元 ${element.id}（link）的 ${key}=${describeValue(value)} 非法：必须是非负有限数。`,
          )
        }
        out[key] = value
      },
      axes(): void {
        const value = valueOf('axes')
        if (value === undefined) return
        const rows = Array.isArray(value)
          ? value.length === 9
            ? [
                value.slice(0, 3),
                value.slice(3, 6),
                value.slice(6, 9),
              ]
            : value
          : undefined
        if (
          !Array.isArray(rows) ||
          rows.length !== 3 ||
          !rows.every(
            (row) =>
              Array.isArray(row) &&
              row.length === 3 &&
              row.every((component) => typeof component === 'number' && Number.isFinite(component)),
          )
        ) {
          throw new Error(
            `单元 ${element.id}（link）的 axes=${describeValue(value)} 非法：` +
              '必须是 3×3 有限数（行 = 局部 x/y/z）或 9 个数的扁平数组。',
          )
        }
        out['axes'] = rows
      },
      rotInertia(): void {
        const value = valueOf('rotInertia')
        if (value === undefined) return
        if (
          !Array.isArray(value) ||
          value.length !== 3 ||
          !value.every((component) => typeof component === 'number' && Number.isFinite(component))
        ) {
          throw new Error(
            `单元 ${element.id}（link）的 rotInertia=${describeValue(value)} 非法：` +
              '必须是 3 个有限数 [rx, ry, rz]（kg·m²）。',
          )
        }
        out['rotInertia'] = value
      },
      pDelta(): void {
        const value = valueOf('pDelta')
        if (value === undefined) return
        if (
          !Array.isArray(value) ||
          value.length !== 4 ||
          !value.every((component) => typeof component === 'number' && Number.isFinite(component))
        ) {
          throw new Error(
            `单元 ${element.id}（link）的 pDelta=${describeValue(value)} 非法：` +
              '必须是 4 个有限数 [PDM2I, PDM2J, PDM3I, PDM3J]。',
          )
        }
        out['pDelta'] = value
      },
      matrix(key: string): void {
        const value = valueOf(key)
        if (value === undefined) return
        if (
          !Array.isArray(value) ||
          value.length !== 36 ||
          !value.every((component) => typeof component === 'number' && Number.isFinite(component))
        ) {
          throw new Error(
            `单元 ${element.id}（link）的 ${key}=${describeValue(value)} 非法：` +
              '必须是 6×6 行主序的 36 个有限数。',
          )
        }
        out[key] = value
      },
      fixed(): void {
        const value = valueOf('fixed')
        if (value === undefined) return
        if (
          !Array.isArray(value) ||
          value.length !== 6 ||
          !value.every((flag) => typeof flag === 'boolean')
        ) {
          throw new Error(
            `单元 ${element.id}（link）的 fixed=${describeValue(value)} 非法：` +
              '必须是 6 个布尔值（U1/U2/U3/R1/R2/R3 相对变形是否固结）。',
          )
        }
        out['fixed'] = value
      },
      frequencyDependent(): void {
        const value = valueOf('frequencyDependent')
        if (value === undefined) return
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new Error(
            `单元 ${element.id}（link）的 frequencyDependent=${describeValue(value)} 非法：` +
              '必须是 { frequencies, stiffness, damping } 对象。',
          )
        }
        out['frequencyDependent'] = value
      },
    }
    return descriptor
  }

  /**
   * 构造一个 Link 单元：
   *  - 旧 IR（只有 k1..k6，没有 v10 扩展字段）→ 旧 `addLink`，逐位保持旧模型；
   *  - 非线性分析且属性含 `nonlinear: true` 方向 → `addNonlinearLink`；
   *  - 其余扩展 Link → `addLinkEx`（线性分析 / 线性时程 / 模态用 effective*）。
   *
   * 旧产物缺 `addLinkEx` / `addNonlinearLink` 时显式失败并提示升级 0.4.0，
   * 绝不退回 `addLink`（会丢掉局部轴 / 阻尼 / 耦合 / fixed / 本构）。
   */
  #addLinkElement(
    femrsModel: FemrsModel,
    element: AnalysisElement,
    nonlinearPath: boolean,
  ): void {
    const props = element.props ?? {}
    const [n1, n2] = element.nodes
    if (n1 === undefined || n2 === undefined) {
      throw new Error(
        `单元 ${element.id}（link）的结点不足 2 个，无法构造 Link；` +
          'IR 校验本应拦下，请检查是否绕过了 validateAnalysisModel。',
      )
    }
    if (!isExtendedLinkProps(props)) {
      const stiffness = this.#linkStiffness(element)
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
      return
    }
    const propertyTypeRaw = props['linkPropertyType']
    const propertyType =
      typeof propertyTypeRaw === 'string' ? propertyTypeRaw : undefined
    const useNonlinear = nonlinearPath && linkHasNonlinearDirections(props)
    if (useNonlinear) {
      if (linkHasFixedDirections(props)) {
        throw new Error(
          `单元 ${element.id}（link）的非线性 Link 含 fixed 方向：femrs 用模型 MPC 实现 fixed，` +
            '但非线性分析路径没有 MPC 入口（内核会报 NOT_IMPLEMENTED）。' +
            '请把 fixed 方向改成有效刚度，或把该方向从非线性 Link 中移除后再做非线性分析。',
        )
      }
      if (propertyType === undefined || !NONLINEAR_LINK_PROPERTY_TYPES.has(propertyType)) {
        throw new Error(
          `单元 ${element.id}（link）标为非线性 Link，但 linkPropertyType=` +
            `${describeValue(propertyTypeRaw)} 不是非线性本构类型；无法调用 addNonlinearLink。`,
        )
      }
      const addNonlinear = femrsModel.addNonlinearLink
      if (typeof addNonlinear !== 'function') {
        throw new Error(
          `单元 ${element.id}（link）需要 femrs 的 addNonlinearLink 入口（非线性 Link 本构 ` +
            `${propertyType}）：当前 WASM 产物没有该导出，需要 fem-rs 0.4.0+。` +
            '请升级并重建 WASM 产物；不会用 addLinkEx 的线性有效刚度代替（那会漏掉非线性本构）。',
        )
      }
      addNonlinear.call(
        femrsModel,
        element.id,
        n1,
        n2,
        propertyType,
        JSON.stringify(this.#nonlinearLinkParams(element, propertyType)),
      )
      return
    }
    const addLinkEx = femrsModel.addLinkEx
    if (typeof addLinkEx !== 'function') {
      throw new Error(
        `单元 ${element.id}（link）是 v10 扩展 Link（局部轴 / 阻尼 / 耦合 / 质量 / fixed / ` +
          'Link 属性），需要 femrs 的 addLinkEx 入口（fem-rs 0.4.0+）：当前 WASM 产物没有该导出。' +
          '请升级并重建 WASM 产物；不会退回旧 addLink（那会丢掉扩展属性）。',
      )
    }
    addLinkEx.call(
      femrsModel,
      element.id,
      n1,
      n2,
      JSON.stringify(this.#linkExParams(element)),
    )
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

    const { u, v, w } = frameAxes(p1, p2)
    // 截面轴守卫（ADR-0021）：投影公式假设 {bDir=w, hDir=v} 是垂直于杆轴 u 的单位正交基。
    const axesProblem = sectionAxesProblem(bDir, hDir, u)
    if (axesProblem !== undefined) {
      throw new Error(
        `${describeUnit(element, props)}：${axesProblem}` +
          '截面轴与杆轴不垂直或不是单位正交基，拒绝投影；' +
          '请重新派生该单元（u/v/w 与 bDir=w、hDir=v 构成右手正交基）。',
      )
    }

    const moments = sectionMoments(element, props)
    const local = localFrameMoments(element, props, moments, { v: hDir, w: bDir }, v, w)
    // 组合截面（P2-B）：IR 同时给 `density`（等效密度 ρ_eq）与 `massPerLength`
    // （真实线质量 Σρ_iA_i）。求解器对杆件只认 `density × A × L`，一旦两者
    // 不自洽（例如手写 IR 或用旧派生），质量会静默偏离 ΣρA。派生层已经保证
    // `ρ_eq·A_eq = massPerLength`，这里做**消费侧**最后一道对拍：不一致就
    // 显式失败，不让"质量看起来正常、频率略偏"进结果。
    const massPerLength = props['massPerLength']
    if (massPerLength !== undefined) {
      if (
        typeof massPerLength !== 'number' ||
        !Number.isFinite(massPerLength) ||
        massPerLength <= 0
      ) {
        throw new Error(
          `单元 ${element.id} 的 props.massPerLength=${describeValue(massPerLength)} 非法：` +
            '真实线质量必须是正的有限数（kg/m）。组合截面的质量链不允许这个键坏掉。',
        )
      }
      const density = this.#density(element)
      if (density !== undefined) {
        const computed = density * moments.A
        const relative = Math.abs(computed - massPerLength) / massPerLength
        if (relative > 1e-9) {
          throw new Error(
            `mass-per-length-inconsistent: 单元 ${element.id} 的 props.density×A = ` +
              `${computed} kg/m，与 props.massPerLength=${massPerLength} kg/m ` +
              `相差 ${(relative * 100).toFixed(6)}%。` +
              '组合截面的 density 必须是等效密度 ρ_eq = Σρ_iA_i / A_eq；' +
              '两者不一致时 femrs 会按 density×A×L 装配质量 / 自重，' +
              '结果会静默偏离真实质量。请重新派生，不要手写这两个键。',
          )
        }
      }
    }

    return {
      E,
      A: moments.A,
      Iy: local.Iy,
      Iz: local.Iz,
      iyz: local.iyz,
      J: moments.J,
      nu: this.#poissonRatio(element),
      ...sectionShearAreas(element, props, { v: hDir, w: bDir }, v, w),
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
            '若可接受矩形近似，请在截面 properties 里显式给出 Asv = Asw = 5/6·A；' +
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
    if (typeof density !== 'number' || !Number.isFinite(density) || density < 0) {
      throw new Error(
        `单元 ${element.id} 的 density=${String(density)} 非法：质量密度必须是非负有限数（kg/m³）；` +
          '0 = 显式无质量 / 无自重，负值会让自重反向。',
      )
    }
    return density
  }

  /**
   * 结点局部坐标系（ADR-0057）的**适配层独立防守校验**。
   *
   * IR 校验（`validateAnalysisModel` 的 `node-axes-*`）已经按形状 → 单位 → 正交 →
   * 右手查过一遍，但这里**必须再查**：`solve` 允许直接解 IR（手写 JSON /
   * 第三方求解器 / 绕过校验的调用），而坏轴基会让内核把约束施在错误方向上，
   * 且没有另一层会报错。
   *
   * 数据源是**模型级** `model.nodeAxes`（每结点至多一条，IR 结构已保证唯一）。
   * "同一结点多套轴 / 一条带轴一条不带轴"两种守卫随 `Restraint.axes` 一起删除：
   * 新 IR 里这两形态根本表达不出来，留着只会让人误以为适配层还要兜它。
   *
   * 返回 `结点 → 9 个行优先分量`（局部 x/y/z 轴在全局中的方向余弦）。
   *
   * @param path 当前求解路径的能力声明；`supported=false` 时连几何都不查，
   *             直接拒绝（路径不支持时轴对不对已无关紧要，统一文案更重要）。
   */
  #nodeAxesOf(model: AnalysisModel, path: NodeAxesPath): ReadonlyMap<number, readonly number[]> {
    const byNode = new Map<number, readonly number[]>()
    const declared = model.nodeAxes ?? []
    if (declared.length === 0) return byNode
    if (!path.supported) {
      const first = declared[0]
      if (first !== undefined) throw nodeAxesUnsupportedError(first.node, path.name)
      return byNode
    }
    // 结点号必须落在 model.nodes 里：`setNodeAxes` 对一个不存在的结点没有意义，
    // 静默丢弃又会让约束按全局系解释，所以这里显式拒绝。
    const nodeIds = new Set(model.nodes.map((node) => node.id))
    for (const [index, entry] of declared.entries()) {
      // IR 可以被手写 / 手改：entry 不是对象时直接读 `.node` 会抛原生 TypeError，
      // 把"轴基非法"变成"程序崩了"。
      if (typeof entry !== 'object' || entry === null) {
        throw new Error(
          `nodeAxes 第 ${index + 1} 项 ${describeValue(entry)} 不是 { node, axes } 对象：` +
            '局部坐标系只能声明在结点上；请修正 IR。',
        )
      }
      const rawEntry = entry as { readonly node?: unknown; readonly axes?: unknown }
      const node: unknown = rawEntry.node
      if (typeof node !== 'number' || !Number.isInteger(node) || !nodeIds.has(node)) {
        throw new Error(
          `nodeAxes 第 ${index + 1} 项的结点 ${describeValue(node)} 不存在：局部坐标系只能挂在 ` +
            'model.nodes 的结点上。结点号写错会让约束分量被按错误（或不存在的）结点解释；' +
            '请修正 nodeAxes 的 node，或补上该结点。',
        )
      }
      const raw: unknown = rawEntry.axes
      // 顺序是判据的一部分：形状不对时长度 / 点积 / 行列式可能是 NaN，而任何与
      // NaN 的比较都是 false——先算几何会把坏轴基"静默放行"。
      if (!isLocalAxesShape(raw)) {
        throw new Error(
          `结点 ${node} 的结点局部坐标系（nodeAxes）形状非法：必须是 { x, y, z } 三个长度为 3 的` +
            `有限数值向量（局部 x/y/z 轴在全局中的方向余弦），实际 ${describeValue(raw)}。` +
            '形状不对就无法确定约束方向；请补齐三个分量，或删除 nodeAxes（缺省 = 全局轴）。',
        )
      }
      const residuals = localAxesResiduals(raw)
      const axisNames = ['x', 'y', 'z'] as const
      const nonUnit = axisNames
        .map((name, index) => ({ name, norm: residuals.norms[index] ?? Number.NaN }))
        .filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
      if (nonUnit.length > 0) {
        throw new Error(
          `结点 ${node} 的结点局部坐标系（nodeAxes）不是单位基：` +
            nonUnit
              .map(
                (row) =>
                  `${row.name} 行长度 ${String(row.norm)}` +
                  `（判据 |‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）`,
              )
              .join('、') +
            '。方向余弦必须归一化：未归一化的轴会按长度比例放大 / 缩小约束与弹簧刚度，' +
            '结果看似算完、量值已偏。请把每行除以自身长度（同时保持右手性）。',
        )
      }
      const pairNames = ['x·y', 'y·z', 'z·x'] as const
      const nonOrthogonal = pairNames
        .map((pair, index) => ({ pair, dot: residuals.dots[index] ?? Number.NaN }))
        .filter((row) => Math.abs(row.dot) > LOCAL_AXES_TOLERANCE)
      if (nonOrthogonal.length > 0) {
        throw new Error(
          `结点 ${node} 的结点局部坐标系（nodeAxes）不是正交基：` +
            nonOrthogonal
              .map(
                (row) =>
                  `${row.pair} = ${String(row.dot)}（判据 |dot| > ${LOCAL_AXES_TOLERANCE}）`,
              )
              .join('、') +
            '。局部轴必须两两垂直：不正交时三个局部自由度会互相耦合，而约束仍逐分量施加，' +
            '同一组位移在两层解释不同。请重新构造右手正交基。',
        )
      }
      // 右手单位基的行列式必须是 +1（判据 |det−1| > 1e-9）；左手基为 −1、
      // 退化为 0。左手基会把局部 y 轴翻 180°，转动约束与弯矩反力随之反号。
      if (Math.abs(residuals.determinant - 1) > LOCAL_AXES_TOLERANCE) {
        throw new Error(
          `结点 ${node} 的结点局部坐标系（nodeAxes）不是右手单位基：` +
            `det = ${String(residuals.determinant)}` +
            `（判据 |det−1| > ${LOCAL_AXES_TOLERANCE}；右手单位基应为 +1，左手为 −1，退化为 0）。` +
            '左手基会把局部 y 轴方向翻 180°，转动约束与弯矩反力的符号随之反号。' +
            '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
        )
      }
      byNode.set(node, [...raw.x, ...raw.y, ...raw.z])
    }
    return byNode
  }

  /**
   * 施加约束：固定掩码 → `fixNode`、指定位移 → `setConstraint`、弹簧 → `addSpring`、
   * 结点局部坐标系 → `setNodeAxes`（ADR-0057）。
   *
   * ## 顺序：轴先于约束
   *
   * 先校验并下发 `setNodeAxes`，再 `fixNode` / `setConstraint` / `addSpring`。
   * 这样任何一条轴非法、或 WASM 产物没有该导出，都会在**第一次约束调用之前**
   * 失败——不会留下"约束已按全局轴施加、轴却丢了"的半施加状态。
   *
   * ## 顺序与覆盖（约束之间）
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
   *   同样显式失败（见下方 ②）；
   * - 结点局部坐标轴：内核 v1 **只在线性静力里装配**。`axesPath.supported=false`
   *   时在 `#nodeAxesOf` 里直接拒绝（`solveCase` 的入口守卫会先一步拦下，
   *   这里是第二道防线，防未来新增路径漏判）。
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
    axesPath: NodeAxesPath,
  ): void {
    // ① 局部坐标系：先校验（形状 / 单位 / 正交 / 右手 / 结点存在 + 能力检测），
    //    再下发。必须在任何 fixNode / setConstraint / addSpring 之前完成。
    const nodeAxes = this.#nodeAxesOf(model, axesPath)
    const setNodeAxes = femrsModel.setNodeAxes
    if (nodeAxes.size > 0 && typeof setNodeAxes !== 'function') {
      throw nodeAxesCapabilityMissingError([...nodeAxes.keys()])
    }
    if (setNodeAxes !== undefined) {
      for (const [node, axes] of nodeAxes) {
        // 内核签名是 9 个数行优先（`femModel.setNodeAxes(node, axes9)`）。
        setNodeAxes.call(femrsModel, node, [...axes])
      }
    }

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
   * 施加**本工况的强制节点位移**（`LoadCase.prescribedDisplacements`）。
   *
   * ## 位置与时序
   *
   * 必须在 `#applyRestraints`（模型级 `fixNode` / `setConstraint` / `addSpring`）
   * **之后**调用：内核 `setConstraint` 是覆盖语义，模型级沉降先写、工况值后写，
   * 于是"同一结点同一自由度同时有沉降与工况位移"自然落到**工况值优先**。
   * 也必须在内核求解之前——约束是边界条件，不是荷载。
   *
   * ## 只施加非零分量
   *
   * IR 的 `values` 是整条自由度向量（未指定的分量为 0）。0 在沉降 / 指定位移
   * 约定里一直是"该分量没有指定"，不是"把该自由度约束到 0"；若对 0 也调用
   * `setConstraint`，同一结点上模型级沉降的其它分量会被静默取消。
   * 因此这里跳过 0：工况值覆盖的是它**真的指定了**的自由度。
   *
   * ## 累加，不是覆盖
   *
   * 同一 (结点, 自由度) 的多条记录先在 `aggregatePrescribedDisplacements` 里
   * 求和再调用一次 `setConstraint`：逐条调用只会留下最后一条（内核覆盖语义），
   * 0.01 + 0.005 会静默变成 0.005。
   *
   * ## 弹簧冲突
   *
   * 被强制的自由度再挂非零弹簧在物理上矛盾（内核报 `INVALID_MODEL`）。
   * IR 校验已拦，这里再兜一层并给出可读原因——`solve` 允许绕过校验直接解 IR。
   */
  #applyPrescribedDisplacements(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): void {
    const aggregated = aggregatePrescribedDisplacements(
      loadCase,
      model.dofs,
      new Set(model.nodes.map((node) => node.id)),
    )
    if (aggregated === undefined) return

    const restraintByNode = new Map<number, Restraint>()
    for (const restraint of model.restraints ?? []) {
      if (!restraintByNode.has(restraint.node)) restraintByNode.set(restraint.node, restraint)
    }

    for (const { node, dof, value } of aggregated.values()) {
      if (!Number.isFinite(value)) {
        throw new Error(
          `工况「${loadCase.name}」在结点 ${node}、自由度 ${dof} 的强制位移 ` +
            `${describeValue(value)} 不是有限数：NaN / Infinity 会让整条位移向量变成 NaN。`,
        )
      }
      const springs = restraintByNode.get(node)?.springs
      const stiffness = Array.isArray(springs) ? springs[dof] : undefined
      if (typeof stiffness === 'number' && Number.isFinite(stiffness) && stiffness !== 0) {
        throw new Error(
          `工况「${loadCase.name}」在结点 ${node} 的自由度 ${dof} 指定了位移 ${String(value)}，` +
            `但该自由度同时挂着弹簧 k=${String(stiffness)}：` +
            '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL）。请二选一。',
        )
      }
      femrsModel.setConstraint(node, dof, value)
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
    loadCase: AnalysisCase,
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
    this.#applyInitialStrains(femrsModel, model, loadCase)
    this.#applyInitialStrains2D(femrsModel, model, loadCase)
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
   * ## 双 α（轴向 / 弯曲）
   *
   * 组合截面（SRC / CFST）的均匀升温轴力 `ΣE_iA_iα_iΔt` 与梯度弯矩
   * `ΣE_iI_iα_iΔT/h` 对 α 的权重不同，两个等效 α 一般不相等；而内核只有一个
   * α。温度效应对 α 与温差都是线性的，所以这里用
   * {@link resolveThermalScaling} 把 IR 的 `alpha`（轴向）/ `alphaBending`
   * 换算成"单 α + 缩放温差"：内核 α 取轴向值，梯度按 α_bend/α_ax 缩放；
   * 某个分量的 α 为 0 时走显式分支（不做 0/0），两个都为 0 则整条荷载跳过。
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
   * ## shell4 / shell3
   *
   * 壳的梯度沿板厚，内核从 `addShell4` / `addShell3` 的 `thickness` 取 `t`，
   * 不需要额外高度；直接传 ΔT 与 α，也不调用 `setFrameSectionDepth`。
   *
   * ## shell4-corotational / shell3-corotational：显式拒绝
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
    loadCase: AnalysisCase,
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

      // 双 α → 单 α + 缩放温差（唯一换算实现见 thermal-alpha.ts）。
      // `skip` = 温度效应整体为零（两个 α 都为 0，或温差都是 0）：不调用内核。
      // 内核只接受正的 α，往它传 α=0 会被拒；跳过等价于"零温度效应"。
      const scaling = resolveThermalScaling(thermal)
      if (scaling.skip) continue

      if (element.type === SHELL4_ELEMENT_TYPE.id || element.type === SHELL3_ELEMENT_TYPE.id) {
        setTemperature.call(
          femrsModel,
          thermal.element,
          scaling.dtUniform,
          scaling.dtGradient,
          scaling.alpha,
        )
        continue
      }

      if (isSolidElementType(element.type)) {
        // P5.2：线性实体只有 `setSolidTemperature(id, dtUniform, alpha)`——均匀升温，
        // 没有梯度。IR 校验已按同一口径拦过；这里再挡一次（`solve` 不是唯一入口）。
        const dtGradient = thermal.dtGradient ?? 0
        if (dtGradient !== 0) {
          throw new Error(
            `temperature-solid-gradient-unsupported: 单元 ${thermal.element}（${element.type}）` +
              `给了温度梯度 dtGradient=${String(dtGradient)} K：实体只支持**均匀升温**` +
              '（ε0 = α·Δt·[1,1,1,0,0,0]），没有沿截面高度的梯度定义。' +
              '请把梯度改成 0、只给 dtUniform；沿厚度的温度梯度请用壳 / 板单元。',
          )
        }
        if (thermal.sectionDepth !== undefined) {
          throw new Error(
            `temperature-section-depth-not-applicable: 单元 ${thermal.element}（${element.type}）` +
              `给了 sectionDepth=${String(thermal.sectionDepth)}：实体温度只支持均匀升温，` +
              '不需要截面高度。请删除该键。',
          )
        }
        const setSolidTemperature = femrsModel.setSolidTemperature
        if (typeof setSolidTemperature !== 'function') {
          throw new Error(
            'temperature-kernel-missing: 当前 femrs WASM 产物没有 `setSolidTemperature` 入口，' +
              '无法施加实体温度荷载。请升级并重建 femrs 产物' +
              '（需要 `setSolidTemperature(id, dtUniform, alpha)`）。' +
              '不会静默按"没有温度"求解——那会把零温度结果当成温度结果。',
          )
        }
        setSolidTemperature.call(femrsModel, thermal.element, scaling.dtUniform, scaling.alpha)
        continue
      }

      if (isHex8TlElementType(element.type)) {
        throw new Error(
          `solid-temperature-unsupported: 单元 ${thermal.element} 是几何非线性实体` +
            `（${element.type}）：内核 setSolidTemperature 只覆盖线性 hex8 / tet4，` +
            'hex8-tl 没有温度自由应变。请改用 linear 分析施加温度，或从该工况删除温度荷载。',
        )
      }

      if (isCorotationalPlateMembraneElementType(element.type)) {
        // P4.2 共旋板 / 膜**没有**温度入口（内核 setElementTemperature 报
        // NOT_IMPLEMENTED）。派生层与 IR 校验本应拦下；这里再兜一层，因为
        // `solve` 不是唯一入口、IR 也可能来自外部拼装。
        throw new Error(
          `temperature-plate-membrane-corotational-unsupported: 单元 ${thermal.element} 是共旋` +
            `纯板 / 纯膜（${element.type}），但**共旋版温度未实现**：` +
            '内核 setElementTemperature 对共旋板 / 膜显式报 NOT_IMPLEMENTED' +
            '（温度自由应变在当前构形下的客观性未实现）。' +
            '请改用 linear 分析施加温度（该面会派生线性 plate4 / membrane4），' +
            '或从该工况删除温度荷载。不会静默按"没有温度"求解。',
        )
      }

      if (isPlateMembraneElementType(element.type)) {
        // P4.1 纯板 / 纯膜：内核有温度状态量，但分量能力受限——
        //  - plate4：只接受梯度（均匀升温无膜刚度 → 不产生应力）；
        //  - membrane4：只接受均匀升温（梯度无弯曲刚度 → 不产生曲率）。
        // 派生 / IR 校验本应拦下；这里再挡一次，因为 `solve` 不是唯一入口。
        const dtGradient = thermal.dtGradient ?? 0
        if (isPlateElementType(element.type) && thermal.dtUniform !== 0) {
          throw new Error(
            `temperature-plate-uniform-unsupported: 单元 ${thermal.element} 是纯板（${element.type}），` +
              `但温度荷载给出非零均匀升温 dtUniform=${String(thermal.dtUniform)} K：` +
              '纯板没有膜刚度，均匀升温不产生应力。纯板只接受温度梯度；' +
              '需要均匀温度效应请把该面的行为改成 shell / membrane。',
          )
        }
        if (isMembraneElementType(element.type) && dtGradient !== 0) {
          throw new Error(
            `temperature-membrane-gradient-unsupported: 单元 ${thermal.element} 是纯膜（${element.type}），` +
              `但温度荷载给出非零梯度 dtGradient=${String(dtGradient)} K：` +
              '纯膜没有弯曲刚度，梯度不产生曲率。纯膜只接受均匀升温；' +
              '需要梯度效应请把该面的行为改成 shell / plate。',
          )
        }
        if (thermal.sectionDepth !== undefined) {
          throw new Error(
            `temperature-section-depth-not-applicable: 单元 ${thermal.element}（${element.type}）` +
              `给了 sectionDepth=${String(thermal.sectionDepth)}：面单元的温度梯度沿板厚，` +
              '高度由厚度（props.thickness）决定，不需要 sectionDepth。请删除该键。',
          )
        }
        setTemperature.call(
          femrsModel,
          thermal.element,
          // 纯板只写梯度（dtUniform 必须为 0）；纯膜只写均匀项。
          isPlateElementType(element.type) ? 0 : scaling.dtUniform,
          scaling.dtGradient,
          scaling.alpha,
        )
        continue
      }

      if (
        element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id ||
        element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
      ) {
        // 共旋壳**没有**温度入口（内核 setShellTemperature 对共旋框架报
        // NOT_IMPLEMENTED）。派生层与 IR 校验本应在出 IR / 求解前拦下；这里
        // 再兜一层，因为 `solve` 不是唯一的入口、IR 也可能来自外部拼装。
        throw new Error(
          `temperature-shell-corotational-unsupported: 单元 ${thermal.element} 是共旋壳` +
            `（${element.type}），但**共旋壳不支持温度荷载**：` +
            '内核 setShellTemperature / setElementTemperature 对共旋框架显式报 NOT_IMPLEMENTED' +
            '（温度自由曲率在当前构形下的客观性未实现）。' +
            '请改用 linear 分析施加温度（板 / 墙会派生线性 shell4 / shell3），或从该工况删除温度荷载。' +
            '不会静默按"没有温度"求解——那会把零温度结果当成温度结果。',
        )
      }

      if (isCableElementType(element.type)) {
        const dtGradient = thermal.dtGradient ?? 0
        if (dtGradient !== 0) {
          throw new Error(
            `temperature-cable-gradient-unsupported: 悬链线索单元 ${thermal.element} 给了温度梯度 ` +
              `dtGradient=${String(dtGradient)} K：悬链线索只支持均匀温度变化（自由热应变 ` +
              'ε_T=αΔT），没有沿截面高度的梯度。请把梯度改成 0，或从该工况删除温度。',
          )
        }
        if (thermal.sectionDepth !== undefined) {
          throw new Error(
            `temperature-section-depth-not-applicable: 悬链线索单元 ${thermal.element} 给了 ` +
              'sectionDepth：悬链线只支持均匀温度变化，不需要截面高度。请删除该键。',
          )
        }
        const setCatenaryTemperature = femrsModel.setCatenaryTemperature
        if (typeof setCatenaryTemperature !== 'function') {
          throw new Error(
            'temperature-kernel-missing: 当前 femrs WASM 产物没有 `setCatenaryTemperature` 入口，' +
              '无法给悬链线索施加温度荷载。请升级并重建 femrs 产物；' +
              '不会静默按"没有温度"求解。',
          )
        }
        setCatenaryTemperature.call(
          femrsModel,
          thermal.element,
          scaling.dtUniform,
          scaling.alpha,
        )
        continue
      }

      if (element.type !== FRAME3D_ELEMENT_TYPE.id) {
        throw new Error(
          `temperature-element-unsupported: 单元 ${thermal.element}（${element.type}）没有温度入口；` +
            '内核只对 frame3d / 线性 shell4 / shell3 / plate3 / plate4（仅梯度）/ ' +
            'membrane3 / membrane4（仅均匀升温）实现温度荷载。请重新派生或从工况里删除温度。',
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

      setTemperature.call(
        femrsModel,
        thermal.element,
        scaling.dtUniform,
        scaling.dtGradient,
        scaling.alpha,
      )
    }
  }

  /**
   * 单元**均匀初始应变** → 内核 `setElementInitialStrain`。
   *
   * ## 为什么与温度分开两个入口
   *
   * 两者在内核里数学等价（`ε0 ↔ α·Δt`），但适配层不合并：温度写的是温差 + α
   * （经过线膨胀系数），初应变写的是无量纲 ε0（不经过 α）。合并会让"预应力工况"
   * 与"温度工况"在结果溯源上不可区分，也会在 α 缺失时逼出一个假值。内核允许两者
   * **共存**（一致节点荷载相加），所以这里各自施加、互不覆盖。
   *
   * ## 为什么在几何之后
   *
   * `setElementInitialStrain` 要求单元已存在（`addFrame3D` 之后），且是**覆盖**
   * 语义。IR 校验已保证同一工况同一单元只有一条；这里不再合并。
   *
   * ## 能力边界（显式失败，不静默）
   *
   * 内核只对 Frame2D / Frame3D / Truss / Cable 实现初应变。BiO 派生出的非线性
   * 梁柱是共旋 / 集中塑性铰单元，壳 / Link / 桁架也都没有入口。遇到不支持的类型
   * **显式失败**——静默跳过会让"加了应变"与"没加"结果完全一样。
   *
   * ## 旧内核产物
   *
   * 没有 `setElementInitialStrain` 时显式失败，不静默按"没有初应变"算。
   */
  #applyInitialStrains(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): void {
    const strains: readonly ElementInitialStrain[] = loadCase.initialStrainLoads ?? []
    if (strains.length === 0) return

    const setStrain = femrsModel.setElementInitialStrain
    if (typeof setStrain !== 'function') {
      throw new Error(
        'initial-strain-kernel-missing: 当前 femrs WASM 产物没有 `setElementInitialStrain` 入口，' +
          '无法施加初始应变（预应力）荷载。请升级并重建 femrs 产物' +
          '（需要 `setElementInitialStrain(id, eps0)`）。' +
          '不会静默按"没有初始应变"求解——那会把零应变结果当成预应力结果。',
      )
    }

    const elementById = new Map<number, AnalysisElement>()
    for (const element of model.elements) elementById.set(element.id, element)

    for (const strain of strains) {
      const element = elementById.get(strain.element)
      if (element === undefined) {
        throw new Error(
          `初始应变荷载引用了不存在的单元 ${strain.element}：无法施加初始应变。` +
            '请检查派生结果 / IR 的 initialStrainLoads。',
        )
      }
      if (element.type !== FRAME3D_ELEMENT_TYPE.id && !isCableElementType(element.type)) {
        throw new Error(
          `initial-strain-element-unsupported: 单元 ${strain.element}（${element.type}）` +
            '没有初始应变入口：内核 setElementInitialStrain 只对 Frame2D / Frame3D / ' +
            'Truss / Cable 实现；共旋梁柱 / 集中塑性铰 / 壳 / Link 都不支持。' +
            '请改用 linear / p-delta / nonlinear-static（悬链线）或从工况删除应变荷载。' +
            '不会静默按"没有初始应变"求解。',
        )
      }
      if (typeof strain.eps0 !== 'number' || !Number.isFinite(strain.eps0)) {
        throw new Error(
          `initial-strain-eps0-invalid: 单元 ${strain.element} 的 eps0=${String(strain.eps0)} ` +
            '必须是有限数值（无量纲）。IR 校验本应拦下；请重新派生。',
        )
      }
      setStrain.call(femrsModel, strain.element, strain.eps0)
    }
  }

  /**
   * 单元**面内初始应变** → 内核 `setElementInitialStrain2D`。
   *
   * ## 与标量初应变的关系
   *
   * 两条入口并列、互不覆盖：`setElementInitialStrain` 只处理杆系单轴 `eps0`，
   * `setElementInitialStrain2D` 处理壳 / 膜的面内三分量 `(ex, ey, gxy)`。
   * 内核把两者的一致节点荷载与温度一起相加。
   *
   * ## 为什么在几何之后
   *
   * 入口要求单元已存在（`addShell4` / `addMembrane4` 之后），且是**覆盖**语义。
   * IR 校验已保证同一工况同一单元只有一条；这里不再合并。
   *
   * ## 能力边界（显式失败，不静默）
   *
   * 内核只对 shell4 / shell3 / membrane4 / membrane3 实现。纯弯板没有膜自由度、
   * 共旋壳 / 膜没有本入口、杆系 / Link / 实体也没有——遇到不支持的类型显式失败，
   * 静默跳过会让"加了应变"与"没加"结果完全一样。
   *
   * ## 旧内核产物
   *
   * 没有 `setElementInitialStrain2D` 时显式失败，不静默按"没有面内应变"算。
   */
  #applyInitialStrains2D(
    femrsModel: FemrsModel,
    model: AnalysisModel,
    loadCase: AnalysisCase,
  ): void {
    const strains: readonly ElementInitialStrain2D[] = loadCase.initialStrain2DLoads ?? []
    if (strains.length === 0) return

    const setStrain = femrsModel.setElementInitialStrain2D
    if (typeof setStrain !== 'function') {
      throw new Error(
        'initial-strain-2d-kernel-missing: 当前 femrs WASM 产物没有 `setElementInitialStrain2D` 入口，' +
          '无法施加面内初始应变（面应变 / 面内预应力）荷载。请升级并重建 femrs 产物' +
          '（需要 `setElementInitialStrain2D(id, ex, ey, gxy)`）。' +
          '不会静默按"没有初始应变"求解——那会把零应变结果当成预应力结果。',
      )
    }

    const elementById = new Map<number, AnalysisElement>()
    for (const element of model.elements) elementById.set(element.id, element)

    for (const strain of strains) {
      const element = elementById.get(strain.element)
      if (element === undefined) {
        throw new Error(
          `面内初始应变荷载引用了不存在的单元 ${strain.element}：无法施加初始应变。` +
            '请检查派生结果 / IR 的 initialStrain2DLoads。',
        )
      }
      if (isPlateElementType(element.type)) {
        throw new Error(
          `initial-strain-2d-element-unsupported: 单元 ${strain.element}（${element.type}）是纯弯板：` +
            '纯弯板没有膜自由度，内核 setElementInitialStrain2D 对它显式拒绝。' +
            '请改用壳 / 膜单元，或改用温度 / 面荷载表达。不会静默按"没有初始应变"求解。',
        )
      }
      if (!isInitialStrain2DElementType(element.type)) {
        throw new Error(
          `initial-strain-2d-element-unsupported: 单元 ${strain.element}（${element.type}）` +
            '没有面内初始应变入口：内核 setElementInitialStrain2D 只对 shell4 / shell3 / ' +
            'membrane4 / membrane3 实现；共旋壳 / 膜、杆系、Link 都不支持。' +
            '请改用 linear / p-delta，或从工况删除面应变荷载。' +
            '不会静默按"没有初始应变"求解。',
        )
      }
      for (const [key, value] of [
        ['ex', strain.ex],
        ['ey', strain.ey],
        ['gxy', strain.gxy],
      ] as const) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(
            `initial-strain-2d-component-invalid: 单元 ${strain.element} 的 ${key}=${String(value)} ` +
              '必须是有限数值（无量纲）。IR 校验本应拦下；请重新派生。',
          )
        }
      }
      setStrain.call(femrsModel, strain.element, strain.ex, strain.ey, strain.gxy)
    }
  }

}

/**
 * 一个单元在本工况下的局部轴向/横向**分布**荷载（N/m），按两端给集度。
 *
 * 约定与 IR 一致：`x1/y1/z1` 是 **i 端**（`nodes[0]`）集度、`x2/y2/z2` 是
 * **j 端**（`nodes[1]`）集度，中间线性变化。横向均布走 `addFrame3D` 的
 * `udlY/udlZ` 入口（与改造前逐位一致）；轴向（无论均布）以及任一端不同的横向
 * 分量必须在单元加入模型后调用 `setFrameLoad`。
 */
interface ElementDistributedLoad {
  x1: number
  x2: number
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
 *  - `global` 用于 `addLoad` 施加（内核只认全局自由度）；
 *  - `local` 用于共旋梁柱/桁架与集中塑性铰的端力修正（前两者的端力是
 *    **变形后局部**系，后者是初始局部系）。
 *    ⚠️ 这里扣的是按**参考构形**局部轴折算的固端力；共旋局部轴随构形转动，
 *    严格的大转动 UDL 端力应由内核导出变形后 `local_end_axes` 后旋转修正量。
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
 *  - 局部 x（轴向）：`f[0]=L(2x1+x2)/6`、`f[6]=L(x1+2x2)/6`（无端弯矩）；
 *  - 局部 y（绕 z 弯曲，`rz = dv/ds`）：`f[1]=v1, f[5]=t1, f[7]=v2, f[11]=t2`；
 *  - 局部 z（绕 y 弯曲，`ry = −dw/ds`）：`f[2]=w1, f[4]=−a1, f[8]=w2, f[10]=−a2`；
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
  // 局部 x（轴向）：线性端度一致节点力；均布时走 qL/2 的旧分支。
  if (distributed.x1 === distributed.x2) {
    local[0] = (distributed.x1 * length) / 2
    local[6] = (distributed.x1 * length) / 2
  } else {
    local[0] = (length * (2 * distributed.x1 + distributed.x2)) / 6
    local[6] = (length * (distributed.x1 + 2 * distributed.x2)) / 6
  }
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

  const { u, v, w } = frameAxes(p1, p2)
  // v_global = Rᵀ·v_local（R 的行 = u/v/w）。平动与转动 4 个 3 元块用同一个 R：
  // 小转动向量同样按矢量变换。
  const global = new Array<number>(12).fill(0)
  for (let block = 0; block < 4; block++) {
    const base = block * 3
    const t0 = local[base]!
    const t1Local = local[base + 1]!
    const t2Local = local[base + 2]!
    for (let axis = 0; axis < 3; axis++) {
      global[base + axis] = u[axis]! * t0 + v[axis]! * t1Local + w[axis]! * t2Local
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

/* ─────────────────────── 续算链：荷载累加（P4） ─────────────────────── */

/**
 * 续算链上"到当前步为止"的**累计荷载**（线性链用；ADR-0024 §5）。
 *
 * 为什么不是"把每个工况的荷载向量加起来再求解"这么一句就完事：IR 的荷载有四种
 * 载体（结点力 / 单元分布荷载 / 温度 / 自重系数），各自的合并语义不同——
 *
 * | 载体 | 合并 | 为什么 |
 * |---|---|---|
 * | `forces` | 按 `(node, dof)` **求和**，顺序 = 链上首次出现顺序 | 同一自由度只能有一个值；顺序固定保证求和与舍入路径可复现 |
 * | `elementLoads` | 按链上顺序**拼接** | 求解侧（`elementDistributedLoadByElement`）逐分量求和，每条自己的 `ramp` 语义不能丢 |
 * | `temperatureLoads` | 按单元求和（Δt / ΔTg） | 温度是**应变增量**，线性叠加；但轴向 / 弯曲 α 与截面高度必须一致，否则不是同一个温度场 |
 * | `initialStrainLoads` | 按单元求和（ε0） | 初应变也是**应变增量**，线性叠加（预应力可分步张拉） |
 * | `initialStrain2DLoads` | 按单元求和（ex / ey / gxy） | 面内初应变同样是**应变增量**，三个分量分别叠加 |
 * | `gravity` | 系数**求和** | 自重也是一种荷载样式；链上第 2 步再施加 50% 自重 = 累计 100% |
 *
 * 温度与自重都只能是"链上各步的贡献之和"，不能"后者覆盖前者"：覆盖会把前一步
 * 已经加上去的温度 / 自重丢掉，结果偏小却看不出来。
 */
interface AccumulatedChainLoads {
  readonly forces: readonly LoadEntry[]
  readonly elementLoads: readonly ElementLoad[]
  readonly temperatureLoads: readonly ElementTemperature[]
  readonly initialStrainLoads: readonly ElementInitialStrain[]
  readonly initialStrain2DLoads: readonly ElementInitialStrain2D[]
  readonly gravity: number
  /**
   * 自重作用范围（`gravityElements`）。
   *
   * 累计后**只能**表达一种情况：所有施加自重的步要么都没给范围（= 全部单元），
   * 要么给的是同一个单元集合。范围不同就无法用一对 `(gravity, gravityElements)`
   * 表达"这批单元按这个系数、那批按那个系数"，此时显式失败（见
   * {@link combineGravityElements}）。
   */
  readonly gravityElements?: readonly number[]
}

/** 续算链的"还没有累加任何一步"的荷载（全空 / 无自重）。 */
const NO_CHAIN_LOADS: AccumulatedChainLoads = {
  forces: [],
  elementLoads: [],
  temperatureLoads: [],
  initialStrainLoads: [],
  initialStrain2DLoads: [],
  gravity: 0,
}

/** 把一条工况的荷载累加到链上已有的累计荷载里（见 {@link AccumulatedChainLoads}）。 */
function accumulateChainLoads(
  previous: AccumulatedChainLoads,
  loadCase: AnalysisCase,
): AccumulatedChainLoads {
  // ── 结点力：按 (node, dof) 求和，顺序 = 链上首次出现顺序 ──────────
  const forces: LoadEntry[] = previous.forces.map((force) => ({
    node: force.node,
    dof: force.dof,
    value: force.value,
  }))
  const forceIndex = new Map<string, number>()
  for (const [index, force] of forces.entries()) {
    forceIndex.set(`${force.node}:${force.dof}`, index)
  }
  for (const force of loadCase.forces ?? []) {
    const key = `${force.node}:${force.dof}`
    const at = forceIndex.get(key)
    if (at === undefined) {
      forceIndex.set(key, forces.length)
      forces.push({ node: force.node, dof: force.dof, value: force.value })
      continue
    }
    const existing = forces[at]
    if (existing === undefined) continue
    forces[at] = { node: existing.node, dof: existing.dof, value: existing.value + force.value }
  }

  // ── 分布荷载：按链上顺序拼接（求解侧逐分量求和）────────────────────
  const elementLoads: ElementLoad[] = [
    ...previous.elementLoads,
    ...(loadCase.elementLoads ?? []),
  ]

  // ── 温度：按单元求和（应变增量线性叠加）───────────────────────────
  const temperatureLoads: ElementTemperature[] = previous.temperatureLoads.map((thermal) => ({
    ...thermal,
  }))
  const thermalIndex = new Map<number, number>()
  for (const [index, thermal] of temperatureLoads.entries()) thermalIndex.set(thermal.element, index)
  for (const thermal of loadCase.temperatureLoads ?? []) {
    const at = thermalIndex.get(thermal.element)
    if (at === undefined) {
      thermalIndex.set(thermal.element, temperatureLoads.length)
      temperatureLoads.push({ ...thermal })
      continue
    }
    const existing = temperatureLoads[at]
    if (existing === undefined) continue
    // 双 α：轴向与弯曲**分别**要求一致。只在一方向都贡献分量时才比较——
    // 另一边该分量的温差是 0，它的 α 取什么值不影响叠加结果。
    const previousAlphas = effectiveThermalAlphas(existing)
    const nextAlphas = effectiveThermalAlphas(thermal)
    if (
      existing.dtUniform !== 0 &&
      thermal.dtUniform !== 0 &&
      previousAlphas.axial !== nextAlphas.axial
    ) {
      throw new Error(
        `续算链上单元 ${thermal.element} 的温度荷载轴向 α 不一致：工况 ` +
          `${JSON.stringify(loadCase.name)} 给 ${String(nextAlphas.axial)}，前面的步给 ` +
          `${String(previousAlphas.axial)}。轴向 α 不同意味着均匀温度不是同一个温度场，` +
          '逐项相加没有物理意义。请把该单元的轴向 α 统一（同一材料），' +
          '或把这些温度荷载拆到不重叠的单元上。',
      )
    }
    const previousGradient = existing.dtGradient ?? 0
    const nextGradient = thermal.dtGradient ?? 0
    if (
      previousGradient !== 0 &&
      nextGradient !== 0 &&
      previousAlphas.bending !== nextAlphas.bending
    ) {
      throw new Error(
        `续算链上单元 ${thermal.element} 的温度荷载弯曲 α 不一致：工况 ` +
          `${JSON.stringify(loadCase.name)} 给 ${String(nextAlphas.bending)}，前面的步给 ` +
          `${String(previousAlphas.bending)}。弯曲 α 不同意味着梯度温度不是同一个温度场，` +
          '逐项相加没有物理意义。请把该单元的弯曲 α 统一（同一材料），' +
          '或把这些温度荷载拆到不重叠的单元上。',
      )
    }
    const depth = combineSectionDepth(existing, thermal, loadCase.name)
    // 合并后的 α：哪一步贡献了该分量，就用那一步的 α（两边都贡献时已校验相等）。
    const axial = thermal.dtUniform !== 0 ? nextAlphas.axial : previousAlphas.axial
    const bending = nextGradient !== 0 ? nextAlphas.bending : previousAlphas.bending
    temperatureLoads[at] = {
      element: existing.element,
      dtUniform: existing.dtUniform + thermal.dtUniform,
      ...(existing.dtGradient === undefined && thermal.dtGradient === undefined
        ? {}
        : { dtGradient: (existing.dtGradient ?? 0) + (thermal.dtGradient ?? 0) }),
      alpha: axial,
      ...(bending === axial ? {} : { alphaBending: bending }),
      ...(depth === undefined ? {} : { sectionDepth: depth }),
    }
  }

  // ── 初始应变：按单元求和（应变增量线性叠加）────────────────────────
  const initialStrainLoads: ElementInitialStrain[] = previous.initialStrainLoads.map((strain) => ({
    ...strain,
  }))
  const strainIndex = new Map<number, number>()
  for (const [index, strain] of initialStrainLoads.entries()) strainIndex.set(strain.element, index)
  for (const strain of loadCase.initialStrainLoads ?? []) {
    const at = strainIndex.get(strain.element)
    if (at === undefined) {
      strainIndex.set(strain.element, initialStrainLoads.length)
      initialStrainLoads.push({ ...strain })
      continue
    }
    const existing = initialStrainLoads[at]
    if (existing === undefined) continue
    initialStrainLoads[at] = { element: existing.element, eps0: existing.eps0 + strain.eps0 }
  }

  // ── 面内初始应变：按单元求和（三分量分别叠加）────────────────────
  const initialStrain2DLoads: ElementInitialStrain2D[] = previous.initialStrain2DLoads.map(
    (strain) => ({ ...strain }),
  )
  const strain2DIndex = new Map<number, number>()
  for (const [index, strain] of initialStrain2DLoads.entries()) {
    strain2DIndex.set(strain.element, index)
  }
  for (const strain of loadCase.initialStrain2DLoads ?? []) {
    const at = strain2DIndex.get(strain.element)
    if (at === undefined) {
      strain2DIndex.set(strain.element, initialStrain2DLoads.length)
      initialStrain2DLoads.push({ ...strain })
      continue
    }
    const existing = initialStrain2DLoads[at]
    if (existing === undefined) continue
    initialStrain2DLoads[at] = {
      element: existing.element,
      ex: existing.ex + strain.ex,
      ey: existing.ey + strain.ey,
      gxy: existing.gxy + strain.gxy,
    }
  }

  // ── 自重：系数求和 + 范围合并 ───────────────────────────────────
  const gravity = previous.gravity + (loadCase.gravity ?? 0)
  const gravityElements = combineGravityElements(previous, loadCase)

  return {
    forces,
    elementLoads,
    temperatureLoads,
    initialStrainLoads,
    initialStrain2DLoads,
    gravity,
    ...(gravityElements === undefined ? {} : { gravityElements }),
  }
}

/**
 * 同一单元的两条温度梯度荷载能否相加：截面高度必须一致。
 *
 * `sectionDepth` 决定自由曲率 `κ0 = −α·ΔTg/h`；两次加载的 `h` 不同意味着
 * 同一个梯度对应不同的曲率，相加就是错的。缺省（都不给）时保持一致。
 */
function combineSectionDepth(
  previous: ElementTemperature,
  next: ElementTemperature,
  caseName: string,
): number | undefined {
  if (previous.sectionDepth === undefined) return next.sectionDepth
  if (next.sectionDepth === undefined) return previous.sectionDepth
  if (previous.sectionDepth === next.sectionDepth) return previous.sectionDepth
  throw new Error(
    `续算链上单元 ${next.element} 的温度梯度截面高度不一致：工况 ${JSON.stringify(caseName)} 给 ` +
      `${String(next.sectionDepth)}，前面的步给 ${String(previous.sectionDepth)}。` +
      '截面高度不同 → 同一 ΔTg 的自由曲率不同，相加没有意义。请统一 sectionDepth。',
  )
}

/**
 * 合并两步的**自重作用范围**（`gravityElements`）。
 *
 * 累计后的 `(gravity, gravityElements)` 只能表达"这一批单元按同一个系数"，
 * 所以只有当所有**施加自重**的步范围一致（都没给 = 全部，或给的是同一个集合）
 * 时才可表达；否则显式失败——静默取其中一个范围会让另一批单元的自重凭空消失或
 * 被重复施加，而结果看起来完全正常。
 */
function combineGravityElements(
  previous: AccumulatedChainLoads,
  loadCase: AnalysisCase,
): readonly number[] | undefined {
  const previousApplies = previous.gravity !== 0
  const nextApplies = (loadCase.gravity ?? 0) !== 0
  const nextRange = loadCase.gravityElements
  if (!previousApplies) return nextRange
  if (!nextApplies) return previous.gravityElements
  const previousRange = previous.gravityElements
  if (previousRange === undefined && nextRange === undefined) return undefined
  if (previousRange !== undefined && nextRange !== undefined && sameElementSet(previousRange, nextRange)) {
    return previousRange
  }
  throw new Error(
    `续算链上多个工况同时施加自重，但作用范围不一致（工况 ${JSON.stringify(loadCase.name)} 给 ` +
      `${nextRange === undefined ? '全部单元' : `[${nextRange.join(', ')}]`}，前面的步给 ` +
      `${previousRange === undefined ? '全部单元' : `[${previousRange.join(', ')}]`}）。` +
      'IR 的自重是"一个系数 + 一个单元范围"，表达不了"这批按这个系数、那批按另一个"；' +
      '请把范围统一，或把不同范围的自重折算成结点力。',
  )
}

/** 两个单元 id 列表是否表示同一个集合（顺序无关）。 */
function sameElementSet(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false
  const leftSet = new Set(left)
  for (const value of right) {
    if (!leftSet.has(value)) return false
  }
  return true
}

/**
 * 用**累计荷载**造一条"合成工况"给线性求解用。
 *
 * 只替换 `LoadCase` 的荷载字段，`type` / `spec` 原样保留（求解类型、哈希语义
 * 都不变）；`continuesFrom` 也原样带着——线性数值入口（`#solveCase`）不读它，
 * 带着只是让调试时能从工况对象看出"这是链上的一步"。
 *
 * 断言说明：`{...loadCase, ...}` 里新增的键（forces / elementLoads /
 * temperatureLoads / gravity / gravityElements）都在 `AnalysisCaseBase` 上，
 * 所以展开联合后的类型仍落在 `AnalysisCase` 内；TypeScript 对"跨两个字段的
 * 判别联合"不做相关收窄（见 `model.ts` 的 `AnalysisCase` 注释），这里的字段
 * 投影不改变 `type` / `spec` 的配对关系，因此不需要额外断言。
 */
function caseWithChainLoads(
  loadCase: AnalysisCase,
  loads: AccumulatedChainLoads,
): AnalysisCase {
  return {
    ...loadCase,
    ...(loads.forces.length === 0 ? {} : { forces: loads.forces }),
    ...(loads.elementLoads.length === 0 ? {} : { elementLoads: loads.elementLoads }),
    ...(loads.temperatureLoads.length === 0 ? {} : { temperatureLoads: loads.temperatureLoads }),
    ...(loads.initialStrainLoads.length === 0
      ? {}
      : { initialStrainLoads: loads.initialStrainLoads }),
    ...(loads.initialStrain2DLoads.length === 0
      ? {}
      : { initialStrain2DLoads: loads.initialStrain2DLoads }),
    ...(loads.gravity === 0 ? {} : { gravity: loads.gravity }),
    ...(loads.gravityElements === undefined ? {} : { gravityElements: loads.gravityElements }),
  }
}

/**
 * 逐个累加折算死荷载（链上各步的分布荷载 → 一致节点力，线性叠加）。
 *
 * 端力恢复要扣的是**累计**固端力：第 k 步的端力 = K·u − Σ_{j≤k} f_equiv,j
 * （内核完全不知道"曾经有分布荷载"，它被折算成 `addLoad` 了，见
 * `elementEndForcesOf` 的注释）。
 */
function mergeFrameDeadLoads(
  previous: ReadonlyMap<number, FrameDeadLoad> | undefined,
  next: ReadonlyMap<number, FrameDeadLoad>,
): ReadonlyMap<number, FrameDeadLoad> {
  const merged = new Map<number, FrameDeadLoad>()
  if (previous !== undefined) {
    for (const [elementId, deadLoad] of previous) merged.set(elementId, deadLoad)
  }
  for (const [elementId, deadLoad] of next) {
    const existing = merged.get(elementId)
    if (existing === undefined) {
      merged.set(elementId, deadLoad)
      continue
    }
    merged.set(elementId, {
      local: existing.local.map((value, index) => value + (deadLoad.local[index] ?? 0)),
      global: existing.global.map((value, index) => value + (deadLoad.global[index] ?? 0)),
    })
  }
  return merged
}

/**
 * 从内核**逐阶段端力**里取出第 `stageIndex` 个阶段的那一段，交给
 * {@link elementEndForcesOf} 做统一校验 / 口径标注。
 *
 * 内核导出的是**两级偏移**（段偏移 + 阶段偏移，见 `FemrsStagedResult`）：
 * 活动集逐阶段增长时一个阶段占若干"段"，段偏移是**全局**的（跨阶段连续），
 * 所以取某阶段前必须把段偏移**重新基准到 0**，否则 `elementEndForcesOf`
 * 的"首元素必须为 0"校验会失败——更重要的是那会把别的阶段的数值误当本阶段。
 *
 * 缺省（旧产物没有这些字段）= 没有端力，返回 `undefined`，**不补 0**。
 */
function stagedStageEndForces(
  result: {
    readonly elementForces?: Float64Array
    readonly elementForceOffsets?: Uint32Array
    readonly elementForceStageOffsets?: Uint32Array
    readonly elementIds?: Uint32Array
  },
  model: AnalysisModel,
  stageIndex: number,
  deadLoadCorrections?: ReadonlyMap<number, FrameDeadLoad>,
): ElementLocalEndForces | undefined {
  const values = result.elementForces
  const offsets = result.elementForceOffsets
  const stageOffsets = result.elementForceStageOffsets
  const elementIds = result.elementIds
  if (
    values === undefined ||
    offsets === undefined ||
    stageOffsets === undefined ||
    elementIds === undefined
  ) {
    return undefined
  }
  const segmentStart = stageOffsets[stageIndex]
  const segmentEnd = stageOffsets[stageIndex + 1]
  if (segmentStart === undefined || segmentEnd === undefined) {
    throw new Error(
      `内核逐阶段端力的阶段偏移没有第 ${stageIndex + 1} 个阶段（长度 ${stageOffsets.length}）：` +
        '端力无法按阶段切片。',
    )
  }
  if (segmentStart > segmentEnd) {
    throw new Error(
      `内核逐阶段端力的阶段偏移在第 ${stageIndex + 1} 个阶段不单调：${segmentStart} > ${segmentEnd}。`,
    )
  }
  const base = offsets[segmentStart]
  if (base === undefined) {
    throw new Error(`内核逐阶段端力的段偏移缺少第 ${segmentStart} 段：无法定位本阶段端力的起点。`)
  }
  const rebased = new Uint32Array(segmentEnd - segmentStart + 1)
  for (let index = 0; index <= segmentEnd - segmentStart; index++) {
    const value = offsets[segmentStart + index]
    if (value === undefined) {
      throw new Error(
        `内核逐阶段端力的段偏移缺少第 ${segmentStart + index} 段：端力区间不完整。`,
      )
    }
    rebased[index] = value - base
  }
  const end = offsets[segmentEnd]
  if (end === undefined) {
    throw new Error(`内核逐阶段端力的段偏移缺少第 ${segmentEnd} 段：端力区间不完整。`)
  }
  return elementEndForcesOf(
    {
      elementForces: values.slice(base, end),
      elementForceOffsets: rebased,
      elementIds: elementIds.slice(segmentStart, segmentEnd),
    },
    model,
    'nonlinear',
    deadLoadCorrections,
  )
}

/**
 * 内核模态结果 → 分析层契约。
 *
 * `Array.from` 把 `Float64Array` 转成普通数组、把 `js_sys::Array` 转成数组；
 * 不做逐振型深拷贝：振型很大，且结果层只读（`ModalOutcome.modes` 是只读数组）。
 * `converged === true` 而不是布尔强转：缺失该字段的旧产物按"未收敛"对待，
 * 不能把 undefined 说成"收敛"。
 */
/**
 * 内核 `solidStresses(disp)` → 契约的逐单元应力（P5.1；ADR-0030 D7；P5.2b）。
 *
 * - 模型里没有实体单元 → `undefined`（**不调用内核**，既有模型结果逐位不变）；
 * - 有可恢复应力的实体（线性 hex8 / tet4、材料非线性 hex8_j2）但 wasm 产物没有
 *   `solidStresses` → **显式失败**（提示升级）；
 * - 返回顺序 / 覆盖必须与这些单元一一对应；缺一个或重复都是结果契约缺陷，
 *   显式失败而不是跳过（跳过会让下游把"没算"当成"该单元不存在"）；
 * - 数值只做形状与有限性校验：分量顺序 / 符号由内核定义，适配层不改写；
 * - `hex8_j2` 的 `equivalentPlasticStrain` / `plastic` 按内核值透出；线性实体的
 *   结果**不带**这两个键（内核返回 null / false），保证旧结果对象逐位不变。
 */
/**
 * 读取张拉膜结果（P4-B）：`tensionMembraneResults(disp)` → IR 结果契约。
 *
 * 只在模型里**确实有**张拉膜单元时调用；模型没有张拉膜时返回 `undefined`
 * （既有结果对象逐位不变）。产物缺该入口时**显式失败**——"张拉膜算完了但没有
 * 膜力"与"模型没有张拉膜"必须可区分，不能静默不给。
 *
 * 校验口径与 {@link solidStressesOf} 一致：返回数组、逐字段有限数；异常值直接
 * 报错，绝不把 NaN 传进结果表（NaN 会让"看起来有膜力"与"数值坏了"分不开）。
 */
async function runFemrsQuery(
  backend: FemrsBackend,
  program: FemrsModelProgram,
  kind: FemrsQueryKind,
  displacements: Float64Array,
  extra: {
    readonly catenaryElementIds?: readonly number[]
    readonly pointsPerElement?: number
  } = {},
): Promise<unknown> {
  if (backend.query === undefined) {
    throw new FemrsQueryUnavailableError(kind, backend.kind)
  }
  const outcome = await backend.query({ kind, program, displacements, ...extra })
  return outcome.values
}

function queryBackendLabel(kind: FemrsBackend['kind']): string {
  return kind === 'wasm' ? 'WASM 产物' : '原生后端'
}

/** 派生查询缺入口时的可操作消息（WASM 文案保持重构前原文）。 */
function queryUnavailableMessage(
  backendKind: FemrsBackend['kind'],
  query: FemrsQueryKind,
  count: number,
): string {
  if (query === 'solid-stresses') {
    if (backendKind === 'wasm') {
      return (
        `模型里含 ${count} 个可恢复应力的实体单元（hex8 / tet4 / hex8_j2），` +
        '但当前 femrs WASM 产物没有 `solidStresses` 入口。实体的结果必须给出应力' +
        '（只有位移 / 反力没有验算价值）。请升级并重建 femrs 的 WASM 产物——' +
        '本适配层需要 `solidStresses(disp)`。' +
        '不会静默不返回应力：那会让"实体已算完"与"没有应力结果"分不开。'
      )
    }
    return (
      `模型里含 ${count} 个可恢复应力的实体单元（hex8 / tet4 / hex8_j2），` +
      '但当前原生 femrs 后端（协议 v2 握手）没有声明/实现 `solidStresses` 查询。' +
      '实体的结果必须给出应力（只有位移 / 反力没有验算价值）；' +
      '请升级原生 sidecar 或改用 WASM 后端。不会静默不返回应力。'
    )
  }
  if (query === 'tension-membrane') {
    if (backendKind === 'wasm') {
      return (
        `模型里含 ${count} 个张拉膜单元（tension-membrane4），但当前 femrs WASM ` +
        '产物没有 `tensionMembraneResults` 入口。张拉膜必须给出膜力 Nx/Ny/Nxy 与松弛标记' +
        '（只有位移 / 反力没有验算价值）。请升级并重建 femrs 的 WASM 产物——本适配层需要 ' +
        '`tensionMembraneResults(disp)`。不会静默不给结果：那会让"张拉膜已算完"与' +
        '"没有膜力结果"分不开。'
      )
    }
    return (
      `模型里含 ${count} 个张拉膜单元（tension-membrane4），但当前原生 femrs 后端` +
      '（协议 v2 握手）没有声明/实现 `tensionMembraneResults` 查询。' +
      '张拉膜必须给出膜力与松弛标记；请升级原生 sidecar 或改用 WASM 后端。' +
      '不会静默不给结果。'
    )
  }
  if (query === 'catenary') {
    if (backendKind === 'wasm') {
      return (
        `模型里含 ${count} 个悬链线索单元（cable），但当前 femrs WASM 产物没有 ` +
        '`catenaryResults` 入口。悬链线索必须给出端力 / 两端张力 / 最小张力 / 松弛状态，' +
        '不能用 j 端范数代替。请升级 @building-in-one/fem-wasm 到 0.3.0+，或把 ' +
        'FEMRS_MODULE 指向新的产物。不会静默不给结果。'
      )
    }
    return (
      `模型里含 ${count} 个悬链线索单元（cable），但当前原生 femrs 后端没有声明/实现 ` +
      '`query.catenary`；请升级原生 sidecar，或改用 WASM 后端（真实索形当前只在 WASM 提供）。'
    )
  }
  // catenary-shape
  if (backendKind === 'wasm') {
    return (
      `模型里含 ${count} 个悬链线索单元（cable），但当前 femrs WASM 产物没有 ` +
      '`sampleCatenaryPoints` 入口。真实索形需要该入口；请升级 @building-in-one/fem-wasm ' +
      '到 0.3.0+，或用 FEMRS_MODULE 指向新的产物。不会用直线冒充真实悬链线索形。'
    )
  }
  return (
    `模型里含 ${count} 个悬链线索单元（cable），但当前原生 femrs 后端（协议 v2 握手）` +
    '没有悬链线索形采样入口；真实索形只在 WASM 提供。请改用 WASM 后端，' +
    '或用 auto 策略让本次求解回退到 WASM。'
  )
}

async function tensionMembraneForcesOf(
  backend: FemrsBackend,
  femrsModel: FemrsBackendModel,
  model: AnalysisModel,
  displacements: Float64Array,
): Promise<readonly ElementTensionMembraneForce[] | undefined> {
  const membranes = model.elements.filter((element) =>
    isTensionMembrane4ElementType(element.type),
  )
  if (membranes.length === 0) return undefined
  let raw: unknown
  try {
    raw = await runFemrsQuery(backend, femrsModel.program, 'tension-membrane', displacements)
  } catch (error) {
    if (error instanceof FemrsQueryUnavailableError) {
      throw new Error(queryUnavailableMessage(backend.kind, 'tension-membrane', membranes.length))
    }
    throw error
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `femrs 的 tensionMembraneResults(disp) 必须返回数组（实际 ${typeof raw}）；` +
        `无法把张拉膜膜力交给结果契约。请检查 femrs ${queryBackendLabel(backend.kind)}版本。`,
    )
  }
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const finite = (value: unknown, where: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`femrs 的张拉膜结果 ${where}=${String(value)} 不是有限数；无法作为结果使用。`)
    }
    return value
  }
  return raw.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`femrs 的张拉膜结果 [${index}] 必须是对象。`)
    }
    const where = `[${index}]`
    const element = finite(entry['element'], `${where}.element`)
    return {
      element,
      nx: finite(entry['nx'], `${where}.nx`),
      ny: finite(entry['ny'], `${where}.ny`),
      nxy: finite(entry['nxy'], `${where}.nxy`),
      sigmaX: finite(entry['sigmaX'], `${where}.sigmaX`),
      sigmaY: finite(entry['sigmaY'], `${where}.sigmaY`),
      tauXY: finite(entry['tauXY'], `${where}.tauXY`),
      principalMax: finite(entry['principalMax'], `${where}.principalMax`),
      principalMin: finite(entry['principalMin'], `${where}.principalMin`),
      slack: entry['slack'] === true,
      area: finite(entry['area'], `${where}.area`),
    }
  })
}

/** 悬链线索形默认采样点数（含两端；与前端绘制约定一致）。 */
const CATENARY_SHAPE_POINTS = 21

/**
 * 读取悬链线索的端力 / 张力 / 松弛结果（`catenaryResults`）。
 *
 * 模型里没有 cable 时缺省（不改变既有结果对象）；有 cable 但后端缺失入口 /
 * 返回坏形状时显式失败。结果按模型单元顺序返回。
 */
/** 读取悬链线索端力与索形采样（仅在模型含索时查询；无索时返回空对象）。 */
async function catenaryFieldsOf(
  backend: FemrsBackend,
  femrsModel: FemrsBackendModel,
  model: AnalysisModel,
  displacements: Float64Array,
): Promise<{
  readonly catenaryForces?: readonly ElementCatenaryForce[]
  readonly catenaryShapes?: readonly ElementCatenaryShape[]
}> {
  const catenaryForces = await catenaryResultsOf(backend, femrsModel, model, displacements)
  if (catenaryForces === undefined) return {}
  const catenaryShapes = await catenaryShapesOf(backend, femrsModel, model, displacements)
  return {
    catenaryForces,
    ...(catenaryShapes === undefined ? {} : { catenaryShapes }),
  }
}

async function catenaryResultsOf(
  backend: FemrsBackend,
  femrsModel: FemrsBackendModel,
  model: AnalysisModel,
  displacements: Float64Array,
): Promise<readonly ElementCatenaryForce[] | undefined> {
  const cables = model.elements.filter((element) => isCableElementType(element.type))
  if (cables.length === 0) return undefined
  let raw: unknown
  try {
    raw = await runFemrsQuery(backend, femrsModel.program, 'catenary', displacements)
  } catch (error) {
    if (error instanceof FemrsQueryUnavailableError) {
      throw new Error(queryUnavailableMessage(backend.kind, 'catenary', cables.length))
    }
    throw error
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `femrs 的 catenaryResults(disp) 必须返回数组（实际 ${typeof raw}）；` +
        `无法把悬链线索结果交给结果契约。请检查 femrs ${queryBackendLabel(backend.kind)}版本。`,
    )
  }
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const finite = (value: unknown, where: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`femrs 的悬链线索结果 ${where}=${String(value)} 不是有限数；无法作为结果使用。`)
    }
    return value
  }
  const vector3 = (value: unknown, where: string): readonly [number, number, number] => {
    const arrayLike =
      typeof value === 'object' && value !== null
        ? (value as { readonly length?: unknown })
        : undefined
    if (arrayLike === undefined || arrayLike.length !== 3) {
      throw new Error(`femrs 的悬链线索结果 ${where} 必须是长度为 3 的全局向量。`)
    }
    const vector = Array.from(value as ArrayLike<number>)
    if (vector.some((component) => typeof component !== 'number' || !Number.isFinite(component))) {
      throw new Error(`femrs 的悬链线索结果 ${where} 含非有限分量。`)
    }
    return [vector[0]!, vector[1]!, vector[2]!]
  }
  const cableIds = new Set(cables.map((element) => element.id))
  const byElement = new Map<number, ElementCatenaryForce>()
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) throw new Error(`femrs 的悬链线索结果 [${index}] 必须是对象。`)
    const where = `[${index}]`
    const element = finite(entry['element'], `${where}.element`)
    if (!Number.isInteger(element) || element <= 0) {
      throw new Error(`femrs 的悬链线索结果 ${where}.element=${String(element)} 不是正整数。`)
    }
    if (!cableIds.has(element)) {
      throw new Error(`femrs 的悬链线索结果 ${where} 引用了模型里不是 cable 的单元 ${element}。`)
    }
    if (byElement.has(element)) {
      throw new Error(`femrs 的悬链线索结果里单元 ${element} 重复。`)
    }
    const slack = entry['slack']
    if (typeof slack !== 'boolean') {
      throw new Error(`femrs 的悬链线索结果 ${where}.slack 必须是布尔值。`)
    }
    byElement.set(element, {
      element,
      endForce1: vector3(entry['endForce1'], `${where}.endForce1`),
      endForce2: vector3(entry['endForce2'], `${where}.endForce2`),
      tension1: finite(entry['tension1'], `${where}.tension1`),
      tension2: finite(entry['tension2'], `${where}.tension2`),
      minTension: finite(entry['minTension'], `${where}.minTension`),
      slack,
    })
  }
  if (byElement.size !== cables.length) {
    const missing = cables.filter((element) => !byElement.has(element.id)).map((element) => element.id)
    throw new Error(
      `femrs 的 catenaryResults(disp) 返回 ${byElement.size} 个悬链线索结果，但模型里有 ` +
        `${cables.length} 个 cable 单元；缺少单元 ${missing.join('、')} 的结果——不能按"没有结果"处理。`,
    )
  }
  return cables.map((element) => {
    const result = byElement.get(element.id)
    if (result === undefined) {
      throw new Error(`femrs 缺少 cable 单元 ${element.id} 的悬链线索结果。`)
    }
    return result
  })
}

/**
 * 读取悬链线索的真实变形索形采样点（`sampleCatenaryPoints`）。
 *
 * 后端没有该入口时显式失败；`auto` 后端选择在能力检查阶段会优先落回 WASM。
 * 返回每个 cable 的全局、未放大的真实坐标（默认 21 点）。
 */
async function catenaryShapesOf(
  backend: FemrsBackend,
  femrsModel: FemrsBackendModel,
  model: AnalysisModel,
  displacements: Float64Array,
): Promise<readonly ElementCatenaryShape[] | undefined> {
  const cables = model.elements.filter((element) => isCableElementType(element.type))
  if (cables.length === 0) return undefined
  let raw: unknown
  try {
    raw = await runFemrsQuery(backend, femrsModel.program, 'catenary-shape', displacements, {
      catenaryElementIds: cables.map((element) => element.id),
      pointsPerElement: CATENARY_SHAPE_POINTS,
    })
  } catch (error) {
    if (error instanceof FemrsQueryUnavailableError) {
      throw new Error(queryUnavailableMessage(backend.kind, 'catenary-shape', cables.length))
    }
    throw error
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `femrs 的悬链线索形采样必须返回数组（实际 ${typeof raw}）；` +
        `无法把真实索形交给结果契约。请检查 femrs ${queryBackendLabel(backend.kind)}版本。`,
    )
  }
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const cableIds = new Set(cables.map((element) => element.id))
  const byElement = new Map<number, ElementCatenaryShape>()
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) throw new Error(`femrs 的悬链线索形 [${index}] 必须是对象。`)
    const element = entry['element']
    if (typeof element !== 'number' || !Number.isInteger(element) || !cableIds.has(element)) {
      throw new Error(`femrs 的悬链线索形 [${index}].element=${String(element)} 不是模型里的 cable 单元。`)
    }
    if (byElement.has(element)) {
      throw new Error(`femrs 的悬链线索形里单元 ${element} 重复。`)
    }
    const pointsRaw = entry['points']
    const arrayLike =
      typeof pointsRaw === 'object' && pointsRaw !== null
        ? (pointsRaw as { readonly length?: unknown })
        : undefined
    if (arrayLike === undefined || typeof arrayLike.length !== 'number') {
      throw new Error(`femrs 的悬链线索形 [${index}].points 必须是坐标数组。`)
    }
    const flat = Array.from(pointsRaw as ArrayLike<number>)
    if (flat.length < 6 || flat.length % 3 !== 0) {
      throw new Error(
        `femrs 的悬链线索形 [${index}].points 长度 ${String(flat.length)} 非法：` +
          '必须是至少两个三维点（长度 ≥ 6 且为 3 的倍数）。',
      )
    }
    if (flat.some((component) => typeof component !== 'number' || !Number.isFinite(component))) {
      throw new Error(`femrs 的悬链线索形 [${index}].points 含非有限坐标。`)
    }
    const points: [number, number, number][] = []
    for (let at = 0; at < flat.length; at += 3) {
      points.push([flat[at]!, flat[at + 1]!, flat[at + 2]!])
    }
    byElement.set(element, { element, points })
  }
  if (byElement.size !== cables.length) {
    const missing = cables.filter((element) => !byElement.has(element.id)).map((element) => element.id)
    throw new Error(
      `femrs 的悬链线索形返回 ${byElement.size} 个单元，但模型里有 ${cables.length} 个 cable；` +
        `缺少单元 ${missing.join('、')} 的索形。`,
    )
  }
  return cables.map((element) => {
    const shape = byElement.get(element.id)
    if (shape === undefined) {
      throw new Error(`femrs 缺少 cable 单元 ${element.id} 的悬链线索形。`)
    }
    return shape
  })
}

async function solidStressesOf(
  backend: FemrsBackend,
  femrsModel: FemrsBackendModel,
  model: AnalysisModel,
  displacements: Float64Array,
): Promise<{
  readonly stresses?: readonly ElementSolidStress[]
  readonly skipped?: readonly ElementSolidStressSkip[]
} | undefined> {
  const solidElements = model.elements.filter((element) => isAnySolidElementType(element.type))
  if (solidElements.length === 0) return undefined
  // 应力恢复覆盖线性实体（hex8 / tet4）与材料非线性实体（hex8_j2）；
  // hex8-tl 的第二 PK / 柯西应力 push-forward 内核未接。**必须显式列为 skipped**：
  // 静默省略会让下游把"没有应力"当成"应力为零"。
  const stressSolids = model.elements.filter(
    (element) => isSolidElementType(element.type) || isHex8J2ElementType(element.type),
  )
  const skipped = solidStressSkipsOf(model)
  const withSkips = skipped.length === 0 ? {} : { skipped }

  if (stressSolids.length === 0) {
    // 只有 hex8-tl：不调用内核（内核里没有可恢复的实体），但仍给 skipped。
    return withSkips
  }

  let raw: unknown
  try {
    raw = await runFemrsQuery(backend, femrsModel.program, 'solid-stresses', displacements)
  } catch (error) {
    if (error instanceof FemrsQueryUnavailableError) {
      throw new Error(queryUnavailableMessage(backend.kind, 'solid-stresses', stressSolids.length))
    }
    throw error
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `femrs 的 solidStresses(disp) 必须返回数组（实际 ${typeof raw}）；` +
        '无法把实体应力交给结果契约。请检查 WASM 产物版本。',
    )
  }

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const finiteNumber = (value: unknown, where: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`femrs 的实体应力 ${where}=${String(value)} 不是有限数；无法作为结果使用。`)
    }
    return value
  }
  const pointOf = (value: unknown, where: string): SolidStressPoint => {
    if (!isRecord(value)) throw new Error(`femrs 的实体应力 ${where} 必须是对象。`)
    const sigma = value['sigma']
    if (!Array.isArray(sigma) || sigma.length !== 6) {
      throw new Error(`femrs 的实体应力 ${where}.sigma 必须是 6 个分量（σxx..τzx）。`)
    }
    const components = sigma.map((component, index) =>
      finiteNumber(component, `${where}.sigma[${index}]`),
    )
    // 塑性字段（P5.2b）：内核只对 hex8_j2 给数值 / 布尔；线性实体给 null / false。
    // 只有**存在且类型正确**时才写进结果——线性实体的结果对象因此与 P5.1 逐位一致。
    const rawEps = value['equivalentPlasticStrain']
    const rawPlastic = value['plastic']
    const plasticFields = {
      ...(typeof rawEps === 'number' && Number.isFinite(rawEps)
        ? { equivalentPlasticStrain: rawEps }
        : {}),
      ...(typeof rawPlastic === 'boolean' ? { plastic: rawPlastic } : {}),
    }
    return {
      xi: finiteNumber(value['xi'], `${where}.xi`),
      eta: finiteNumber(value['eta'], `${where}.eta`),
      zeta: finiteNumber(value['zeta'], `${where}.zeta`),
      // 上面已确认长度 6；这个断言只为把 number[] 收窄成 6 元组。
      sigma: components as unknown as [number, number, number, number, number, number],
      vonMises: finiteNumber(value['vonMises'], `${where}.vonMises`),
      ...plasticFields,
    }
  }

  // 模型单元类型 → 内核 `solidStresses` 的 kind 口径（hex8-j2 ↔ hex8_j2）。
  const kernelKindOf = (type: string): 'hex8' | 'tet4' | 'hex8_j2' =>
    type === HEX8_ELEMENT_TYPE.id
      ? 'hex8'
      : type === TET4_ELEMENT_TYPE.id
        ? 'tet4'
        : 'hex8_j2'
  const expected = new Map(stressSolids.map((element) => [element.id, kernelKindOf(element.type)]))
  const seen = new Set<number>()
  const results: ElementSolidStress[] = []
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      throw new Error(`femrs 的 solidStresses[${index}] 必须是对象。`)
    }
    const elementId = finiteNumber(entry['element'], `solidStresses[${index}].element`)
    if (!Number.isInteger(elementId) || elementId <= 0) {
      throw new Error(
        `femrs 的 solidStresses[${index}].element=${String(entry['element'])} 不是正整数单元号。`,
      )
    }
    const modelKind = expected.get(elementId)
    if (modelKind === undefined) {
      throw new Error(
        `femrs 的 solidStresses 返回了模型里不存在（或没有应力恢复）的单元 ${elementId}；` +
          '无法把该条应力对应到模型单元（hex8-tl 的应力恢复内核未接，不应出现在这里）。',
      )
    }
    if (seen.has(elementId)) {
      throw new Error(`femrs 的 solidStresses 重复返回单元 ${elementId} 的应力。`)
    }
    seen.add(elementId)
    const kind = entry['kind']
    if (kind !== 'hex8' && kind !== 'tet4' && kind !== 'hex8_j2') {
      throw new Error(`femrs 的 solidStresses 单元 ${elementId} 的 kind=${String(kind)} 非法。`)
    }
    if (kind !== modelKind) {
      throw new Error(
        `femrs 的 solidStresses 把单元 ${elementId} 标成 ${kind}，但模型里它是 ${modelKind}；` +
          '类型不一致说明结果与模型不是同一次求解。',
      )
    }
    const pointsRaw = entry['points']
    if (!Array.isArray(pointsRaw) || pointsRaw.length === 0) {
      throw new Error(`femrs 的 solidStresses 单元 ${elementId} 的 points 必须是非空数组。`)
    }
    const points = pointsRaw.map((point, pointIndex) =>
      pointOf(point, `单元 ${elementId}.points[${pointIndex}]`),
    )
    const centroid = pointOf(entry['centroid'], `单元 ${elementId}.centroid`)
    let maxVonMises = centroid.vonMises
    for (const point of points) {
      if (point.vonMises > maxVonMises) maxVonMises = point.vonMises
    }
    // 塑性汇总只在 hex8_j2 上出现：线性实体的点没有这两个字段。
    let maxEquivalentPlasticStrain: number | undefined
    let plastic = false
    for (const point of [...points, centroid]) {
      const eps = point.equivalentPlasticStrain
      if (eps !== undefined) {
        maxEquivalentPlasticStrain =
          maxEquivalentPlasticStrain === undefined ? eps : Math.max(maxEquivalentPlasticStrain, eps)
      }
      if (point.plastic === true) plastic = true
    }
    results.push({
      element: elementId,
      kind,
      maxVonMises,
      ...(maxEquivalentPlasticStrain === undefined ? {} : { maxEquivalentPlasticStrain }),
      ...(maxEquivalentPlasticStrain === undefined ? {} : { plastic }),
      points,
      centroid,
    })
  }

  for (const element of stressSolids) {
    if (seen.has(element.id)) continue
    throw new Error(
      `femrs 的 solidStresses 没有返回实体单元 ${element.id}（${element.type}）的应力：` +
        '结果必须覆盖模型的全部可恢复应力实体单元，缺一个就等于让下游把"没算"当成"该单元不存在"。',
    )
  }
  return { stresses: results, ...withSkips }
}

/**
 * `hex8-tl` 等**不能**恢复应力的实体单元清单（P5.2）。
 *
 * 目前只有几何非线性实体（内核 `recover_solid_stress` 对它返回 `None`）。
 * 原因写进结果（`solidStressesSkipped[].reason`），**不**当作应力 0。
 */
function solidStressSkipsOf(model: AnalysisModel): readonly ElementSolidStressSkip[] {
  const skipped: ElementSolidStressSkip[] = []
  for (const element of model.elements) {
    if (!isHex8TlElementType(element.type)) continue
    skipped.push({
      element: element.id,
      kind: element.type,
      reason:
        'hex8-tl 的应力恢复内核未接：总 Lagrangian 单元需要把第二 PK 应力 push-forward ' +
        '到当前构形（σ = F·S·Fᵀ/J）并按单元输出，内核 solidStresses 暂只覆盖线性 hex8 / tet4。' +
        '本单元**没有**应力结果，不是应力为零；需要大变形应力时请细化网格后用外部后处理。',
    })
  }
  return skipped
}

/**
 * 内核结果的**零刚度自动约束** → 契约的 `readonly number[]`（P4.1 纯板 / 纯膜）。
 *
 * - **缺省**（旧产物 / 替身没有该字段）→ `undefined`，表示"求解器没有导出"，
 *   不是"没有自动约束"；
 * - **空数组** → `undefined`：UI 的诊断只在非空时有意义，空数组会让既有
 *   shell/frame 结果的序列化多出一个键（逐位回归会被无意义地扰动）；
 * - **非空** → 校验为升序、非负整数后转普通数组（JSON 友好；跨 wasm 边界
 *   不能把 `Uint32Array` 直接塞进结果契约）。
 *
 * 形状不对时显式失败：把一组坏下标交给 UI 会标错节点 / 分量，比不显示更糟。
 */
function autoConstrainedOf(result: {
  readonly autoConstrained?: Uint32Array
}): readonly number[] | undefined {
  const raw: unknown = result.autoConstrained
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) && !(raw instanceof Uint32Array)) {
    throw new Error(
      'femrs 结果的 autoConstrained 不是 Uint32Array / 普通数组：无法把自动约束自由度交给诊断层。',
    )
  }
  const list = Array.from(raw)
  for (let index = 0; index < list.length; index += 1) {
    const value = list[index]!
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(
        `femrs 结果的 autoConstrained[${index}] = ${String(value)} 非法：全局自由度编号必须是非负整数。`,
      )
    }
    if (index > 0 && value <= list[index - 1]!) {
      throw new Error(
        'femrs 结果的 autoConstrained 不是严格升序：无法按自由度编号解释这组自动约束。',
      )
    }
  }
  return list.length === 0 ? undefined : list
}

/**
 * 内核结果的**自动结点局部基** → 契约的 `readonly AutoLocalAxis[]`（P4.2）。
 *
 * 内核把倾斜纯板 / 纯膜的结点基导出成两个平行数组：
 * `autoLocalAxisNodes`（结点号）与 `autoLocalAxes`（每结点 9 个、行主序 e1/e2/e3）。
 * 契约把两者合并成逐结点对象：分开传两个数组会让消费方有机会用错下标对齐。
 *
 * - **缺省 / 空** → `undefined`：轴对齐模型不生成基，既有 shell/frame 结果
 *   序列化逐位不变（与 `autoConstrained` 同一省略规则）；
 * - 形状不一致（长度不是 9×结点数 / 含非有限值 / 结点号非法或重复）→ **显式失败**：
 *   把一组错位的基交给 UI 会标错结点与分量，比不显示更糟。
 */
function autoLocalAxesOf(result: {
  readonly autoLocalAxes?: Float64Array
  readonly autoLocalAxisNodes?: Uint32Array
}): readonly AutoLocalAxis[] | undefined {
  const rawAxes: unknown = result.autoLocalAxes
  const rawNodes: unknown = result.autoLocalAxisNodes
  if (rawAxes === undefined && rawNodes === undefined) return undefined
  if (!Array.isArray(rawAxes) && !(rawAxes instanceof Float64Array)) {
    throw new Error(
      'femrs 结果的 autoLocalAxes 不是 Float64Array / 普通数组：无法把自动结点局部基交给诊断层。',
    )
  }
  if (!Array.isArray(rawNodes) && !(rawNodes instanceof Uint32Array)) {
    throw new Error(
      'femrs 结果的 autoLocalAxisNodes 不是 Uint32Array / 普通数组：无法把自动局部基对应到结点。',
    )
  }
  const axes = Array.from(rawAxes)
  const nodes = Array.from(rawNodes)
  if (nodes.length === 0 && axes.length === 0) return undefined
  if (axes.length !== nodes.length * 9) {
    throw new Error(
      `femrs 结果的自动局部基长度不一致：autoLocalAxisNodes 有 ${nodes.length} 个结点，` +
        `autoLocalAxes 应有 ${nodes.length * 9} 个数，实际 ${axes.length}。`,
    )
  }
  const out: AutoLocalAxis[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (!Number.isInteger(node) || node <= 0) {
      throw new Error(
        `femrs 结果的 autoLocalAxisNodes[${index}] = ${String(node)} 非法：结点号必须是正整数。`,
      )
    }
    if (index > 0 && node <= nodes[index - 1]!) {
      throw new Error(
        'femrs 结果的 autoLocalAxisNodes 不是严格升序：无法按结点号解释自动局部基。',
      )
    }
    const values = axes.slice(index * 9, index * 9 + 9)
    if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(
        `femrs 结果的 autoLocalAxes 第 ${index + 1} 个结点（${node}）含非有限数值：` +
          '无法解释该结点的局部基。',
      )
    }
    out.push({ node, axes: values })
  }
  return out
}

function modalOutcomeOf(result: FemrsModalResult): ModalOutcome {
  const participation = modalParticipationOf(result)
  const autoConstrained = autoConstrainedOf(result)
  const autoLocalAxes = autoLocalAxesOf(result)
  return {
    frequencies: Array.from(result.frequencies),
    eigenvalues: Array.from(result.eigenvalues),
    modes: Array.from(result.modes),
    converged: result.converged === true,
    ...(participation === undefined ? {} : { participation }),
    ...(autoConstrained === undefined ? {} : { autoConstrained }),
    // 倾斜面自动局部基（P4.2）：与 autoConstrained 同一省略规则（空/缺省不写键）。
    ...(autoLocalAxes === undefined ? {} : { autoLocalAxes }),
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
 * 把内核模态结果的 `modeForces`（WASM `solveModalWithForces` / sidecar
 * `includeModeForces`）映射成分析层的 {@link SpectrumModeForces}（ADR-0075）。
 *
 * 映射规则：
 *  - 内核未提供（旧 WASM 没有 `solveModalWithForces`、旧 sidecar 没有
 *    `modal.mode-forces`，或 `modeForces.included=false`）：写成**显式**的
 *    `end-forces` / `reactions` omissions，不补空表、不补零、不硬失败；
 *  - 端力：校验 CSR 偏移 / 逐模态偏移 / 单元顺序 / 覆盖整个模型，然后按模型
 *    逐单元派生 `bases` 与 `types`（与静力端力同一 {@link endForceBasisOf} 口径：
 *    frame3d / link 局部 12 元组（link 为 SAP2000 局部 (u,v,w)）、truss / shell /
 *    plate / membrane / solid 全局；
 *    不假设全表 12 元组）。原生 sidecar 的 `meta.elementTypes` / `elementBases`
 *    若存在，逐单元核对派生结果；
 *  - 反力：校验 `modeReactions` 长度 = 模态数 × 总自由度数、`reactionDofs`
 *    下标范围，原样传递 `omittedReactionDofs`（未恢复的弹簧支座自由度）；
 *  - 内核 `omitted` 里与 RSA 输出量相关的条目（`mode-element-forces` /
 *    `mode-reactions` / `spring-reactions`）映射到 `end-forces` / `reactions`；
 *    `element-stresses` / `von-mises` 不属于本层输出量，不写入 omissions。
 */
export function spectrumModeForcesOf(
  result: FemrsModalResult,
  model: AnalysisModel,
): SpectrumModeForces {
  const modeForces = result.modeForces
  const modeCount = result.modes.length
  const omissions: SpectrumAmplitudeOmission[] = []
  const appendOmission = (
    quantity: SpectrumAmplitudeOmission['quantity'],
    reason: string,
  ): void => {
    if (omissions.some((item) => item.quantity === quantity && item.reason === reason)) return
    omissions.push({ quantity, reason })
  }

  if (modeForces === undefined || modeForces.included !== true) {
    const prefix =
      modeForces === undefined
        ? 'femrs 内核未提供逐模端力/反力恢复（旧 WASM 产物没有 solveModalWithForces，' +
          '或原生 sidecar 未声明 modal.mode-forces）'
        : 'femrs 内核本次求解未恢复逐模端力/反力（modeForces.included=false，例如只调用了 solveModal）'
    return {
      omissions: [
        {
          quantity: 'end-forces',
          reason: `${prefix}：端力幅值整量省略，不按 0 补，也不能由位移幅值反推。`,
        },
        {
          quantity: 'reactions',
          reason: `${prefix}：反力幅值整量省略，不按 0 补，也不能由位移幅值反推。`,
        },
      ],
    }
  }
  if (modeForces.numModes !== undefined && modeForces.numModes !== modeCount) {
    throw new Error(
      `femrs 结果的 modeForces.numModes=${String(modeForces.numModes)} 与模态阶数 ` +
        `${modeCount} 不一致：无法按同阶逐模力组合。`,
    )
  }

  // 内核显式缺项：只映射本轮 RSA 输出的两个量。
  const mappedQuantityOf = (
    quantity: string,
  ): SpectrumAmplitudeOmission['quantity'] | undefined => {
    switch (quantity) {
      case 'element-stresses':
      case 'von-mises':
        return undefined
      case 'mode-element-forces':
        return 'end-forces'
      case 'mode-reactions':
      case 'spring-reactions':
        return 'reactions'
      default:
        if (quantity.includes('reaction')) return 'reactions'
        if (quantity.includes('force')) return 'end-forces'
        return undefined
    }
  }
  for (const omission of modeForces.omitted ?? []) {
    if (typeof omission.quantity !== 'string' || typeof omission.reason !== 'string') {
      throw new Error(
        'femrs 结果的 modeForces.omitted 条目必须是 {quantity, reason} 字符串对象。',
      )
    }
    const quantity = mappedQuantityOf(omission.quantity)
    if (quantity !== undefined) appendOmission(quantity, omission.reason)
  }

  const elementCount = model.elements.length
  const ndof = result.modes[0]?.length ?? model.nodes.length * model.dofs

  // ── 逐模端力 ──────────────────────────────────────────────
  let endForces: ElementLocalEndForces[] | undefined
  if (modeForces.elementForcesAvailable === true) {
    const elementIds = modeForces.elementIds
    const elementForceOffsets = modeForces.elementForceOffsets
    const modeElementForces = modeForces.modeElementForces
    const modeElementForceOffsets = modeForces.modeElementForceOffsets
    if (
      elementIds === undefined ||
      elementForceOffsets === undefined ||
      modeElementForces === undefined ||
      modeElementForceOffsets === undefined
    ) {
      throw new Error(
        'femrs 结果的 modeForces 标记逐模端力可用（elementForcesAvailable=true），但缺少 ' +
          'elementIds / elementForceOffsets / modeElementForces / modeElementForceOffsets。',
      )
    }
    if (elementIds.length !== elementCount) {
      throw new Error(
        `femrs 逐模端力表覆盖 ${elementIds.length} 个单元，与模型单元数 ${elementCount} 不符：` +
          '无法为每个单元标注端力口径与类型。',
      )
    }
    // 单元顺序必须与分析模型一致（内核承诺「顺序 = 模型单元顺序」，且端力段
    // 的下标就是 elementIds 的下标；顺序错位会把 A 单元的力标到 B 单元上）。
    for (let index = 0; index < elementCount; index += 1) {
      const expected = model.elements[index]!
      if (elementIds[index] !== expected.id) {
        throw new Error(
          `femrs 逐模端力第 ${index + 1} 个单元 id ${String(elementIds[index])} 与模型 ` +
            `单元顺序不一致（期望 ${expected.id}）：不能按错位下标解释端力。`,
        )
      }
    }
    if (elementForceOffsets.length !== elementCount + 1) {
      throw new Error(
        `femrs 逐模端力的 elementForceOffsets 长度 ${elementForceOffsets.length} ` +
          `与单元数 ${elementCount} 不符（应为单元数 + 1）。`,
      )
    }
    if (elementForceOffsets[0] !== 0) {
      throw new Error(
        `femrs 逐模端力的 elementForceOffsets 首元素为 ${String(elementForceOffsets[0])}，应恒为 0。`,
      )
    }
    for (let index = 0; index < elementCount; index += 1) {
      if (elementForceOffsets[index]! > elementForceOffsets[index + 1]!) {
        throw new Error(
          `femrs 逐模端力的 elementForceOffsets 在单元 ${String(elementIds[index])} 处不单调。`,
        )
      }
    }
    const perMode = elementForceOffsets[elementCount]!
    if (modeElementForceOffsets.length !== modeCount + 1) {
      throw new Error(
        `femrs 逐模端力的 modeElementForceOffsets 长度 ${modeElementForceOffsets.length} ` +
          `与模态数 ${modeCount} 不符（应为模态数 + 1）。`,
      )
    }
    if (modeElementForceOffsets[0] !== 0) {
      throw new Error(
        `femrs 逐模端力的 modeElementForceOffsets 首元素为 ` +
          `${String(modeElementForceOffsets[0])}，应恒为 0。`,
      )
    }
    for (let mode = 0; mode < modeCount; mode += 1) {
      const start = modeElementForceOffsets[mode]!
      const end = modeElementForceOffsets[mode + 1]!
      if (start > end || end > modeElementForces.length) {
        throw new Error(
          `femrs 逐模端力在第 ${mode + 1} 阶的模态偏移越界：${start}..${end} ` +
            `（modeElementForces 长度 ${modeElementForces.length}）。`,
        )
      }
      if (end - start !== perMode) {
        throw new Error(
          `femrs 逐模端力第 ${mode + 1} 阶的段长度 ${end - start} 与单元端力总长 ` +
            `${perMode} 不一致：无法逐分量组合。`,
        )
      }
    }
    if (modeElementForceOffsets[modeCount] !== modeElementForces.length) {
      throw new Error(
        `femrs 逐模端力 modeElementForceOffsets 末元素 ` +
          `${String(modeElementForceOffsets[modeCount])} 与 modeElementForces 长度 ` +
          `${modeElementForces.length} 不一致。`,
      )
    }

    // 口径 / 类型从分析模型派生（WASM 不返回 elementTypes/elementBases）；与静力
    // 端力共用 endForceBasisOf，保证混合单元模型逐单元口径一致。
    const bases: ElementEndForceBasis[] = []
    const types: string[] = []
    // ADR-0076 F-07：Bio IR 的 `cable` 在 femrs 内核里是 `catenary-cable`。
    // 对外输出的 `types` 仍保持 Bio IR 口径（`cable`），只在校验内核
    // `elementTypes` 元数据时使用内核类型名。
    const kernelTypes: string[] = []
    for (const element of model.elements) {
      bases.push(endForceBasisOf(element.id, element.type, 'linear'))
      types.push(element.type)
      kernelTypes.push(element.type === 'cable' ? 'catenary-cable' : element.type)
    }
    const metaTypes = modeForces.elementTypes
    const metaBases = modeForces.elementBases
    if ((metaTypes === undefined) !== (metaBases === undefined)) {
      throw new Error(
        'femrs 结果的 modeForces.elementTypes / elementBases 必须同时出现或同时缺省。',
      )
    }
    if (metaTypes !== undefined && metaBases !== undefined) {
      if (metaTypes.length !== elementCount || metaBases.length !== elementCount) {
        throw new Error(
          `femrs 结果的 modeForces.elementTypes / elementBases 长度必须等于单元数 ` +
            `${elementCount}（实际 ${metaTypes.length} / ${metaBases.length}）。`,
        )
      }
      for (let index = 0; index < elementCount; index += 1) {
        if (metaTypes[index] !== kernelTypes[index]) {
          throw new Error(
            `femrs 结果的 elementTypes[${index}]=${String(metaTypes[index])} 与模型单元 ` +
              `${model.elements[index]!.id} 的内核类型 ${String(kernelTypes[index])} 不一致：` +
              '拒绝按错位类型解释端力。',
          )
        }
        if (metaBases[index] !== bases[index]) {
          throw new Error(
            `femrs 结果的 elementBases[${index}]=${String(metaBases[index])} 与模型单元 ` +
              `${model.elements[index]!.id} 的端力口径 ${String(bases[index])} 不一致：` +
              '拒绝按错位口径解释端力。',
          )
        }
      }
    }

    const offsets = Uint32Array.from(elementForceOffsets)
    const elementIdsCopy = Uint32Array.from(elementIds)
    endForces = []
    for (let mode = 0; mode < modeCount; mode += 1) {
      const start = modeElementForceOffsets[mode]!
      // 拷贝每阶端力：内核 getter / 侧车缓存可能在后续调用中失效。
      const values = modeElementForces.slice(start, start + perMode)
      endForces.push({
        values,
        offsets,
        elementIds: elementIdsCopy,
        bases,
        types,
      })
    }
  } else {
    if (
      (modeForces.elementIds?.length ?? 0) > 0 ||
      (modeForces.modeElementForces?.length ?? 0) > 0
    ) {
      throw new Error(
        'femrs 结果的 modeForces 标记逐模端力不可用（elementForcesAvailable=false），' +
          '但仍带有端力数据：协议矛盾，拒绝猜测哪一份可信。',
      )
    }
    if (!omissions.some((item) => item.quantity === 'end-forces')) {
      appendOmission(
        'end-forces',
        'femrs 内核标记逐模端力不可用（elementForcesAvailable=false）且未给出原因：' +
          '端力幅值整量省略，不按 0 补。',
      )
    }
  }

  // ── 逐模支座反力 ──────────────────────────────────────────
  let reactions: Float64Array[] | undefined
  let reactionDofs: Uint32Array | undefined
  let omittedReactionDofs: Uint32Array | undefined
  if (modeForces.reactionsAvailable === true) {
    const flat = modeForces.modeReactions
    if (flat === undefined) {
      throw new Error(
        'femrs 结果的 modeForces 标记逐模反力可用（reactionsAvailable=true），但缺少 modeReactions。',
      )
    }
    if (flat.length !== modeCount * ndof) {
      throw new Error(
        `femrs 逐模反力长度 ${flat.length} 与「模态数 × 总自由度数」` +
          `（${modeCount} × ${ndof}）不一致。`,
      )
    }
    if (modeForces.reactionDofs !== undefined) {
      reactionDofs = Uint32Array.from(modeForces.reactionDofs)
      for (const dof of reactionDofs) {
        if (dof >= ndof) {
          throw new Error(
            `femrs 逐模反力的 reactionDofs 含越界自由度 ${String(dof)}（总自由度数 ${ndof}）。`,
          )
        }
      }
    }
    if (modeForces.omittedReactionDofs !== undefined) {
      omittedReactionDofs = Uint32Array.from(modeForces.omittedReactionDofs)
      for (const dof of omittedReactionDofs) {
        if (dof >= ndof) {
          throw new Error(
            `femrs 逐模反力的 omittedReactionDofs 含越界自由度 ${String(dof)}` +
              `（总自由度数 ${ndof}）。`,
          )
        }
      }
    }
    reactions = []
    for (let mode = 0; mode < modeCount; mode += 1) {
      reactions.push(flat.slice(mode * ndof, (mode + 1) * ndof))
    }
  } else {
    if ((modeForces.modeReactions?.length ?? 0) > 0) {
      throw new Error(
        'femrs 结果的 modeForces 标记逐模反力不可用（reactionsAvailable=false），' +
          '但仍带有反力数据：协议矛盾，拒绝猜测哪一份可信。',
      )
    }
    if (!omissions.some((item) => item.quantity === 'reactions')) {
      appendOmission(
        'reactions',
        'femrs 内核标记逐模反力不可用（reactionsAvailable=false）且未给出原因：' +
          '反力幅值整量省略，不按 0 补。',
      )
    }
  }

  return {
    ...(endForces === undefined ? {} : { endForces }),
    ...(reactions === undefined
      ? {}
      : {
          reactions,
          ...(reactionDofs === undefined ? {} : { reactionDofs }),
          ...(omittedReactionDofs === undefined ? {} : { omittedReactionDofs }),
        }),
    ...(omissions.length === 0 ? {} : { omissions }),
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
 * 表格采样点 → 内核要的两个 `Float64Array`（跨 wasm 边界只传数值）。
 *
 * 适配层**自己再校验一遍**是因为 `solve` 可能被绕过 IR 校验直接调用（契约允许
 * 外部自己解 IR）。内核也会校验并返回 `INVALID_MODEL`，但那里的文本只说"第几点
 * 不满足"，这里的 label 能带上"哪条工况 / 哪条荷载 / 哪个方向"；两者都不改写
 * 对方——内核抛出的错误本适配层不 catch、不包装。
 */
function tableArraysOf(
  points: readonly TimeSeriesPoint[] | undefined,
  label: string,
): { readonly times: Float64Array; readonly values: Float64Array } {
  if (points === undefined || points.length < 2) {
    throw new Error(
      `${label} 是表格（kind: 'table'），但 points ` +
        (points === undefined ? '缺省' : `只有 ${points.length} 点`) +
        '：表格波形至少需要 2 个采样点。',
    )
  }
  if (points.length > MAX_TIME_SERIES_POINTS) {
    throw new Error(
      `${label} 的表格有 ${points.length} 点，超过上限 ${MAX_TIME_SERIES_POINTS} 点：` +
        '请先重采样（首版 wasm 传参上限，见 ADR-0026「后果」）。',
    )
  }
  const times = new Float64Array(points.length)
  const values = new Float64Array(points.length)
  let previous = Number.NEGATIVE_INFINITY
  for (const [index, point] of points.entries()) {
    const t = point.t
    const a = point.a
    if (!Number.isFinite(t) || !Number.isFinite(a)) {
      throw new Error(
        `${label} 的表格第 ${index + 1} 点（t=${String(t)}，a=${String(a)}）不是有限数：` +
          'NaN / Infinity 会让整条位移历史变成 NaN，内核不会报错。',
      )
    }
    if (t <= previous) {
      throw new Error(
        `${label} 的表格时间必须严格递增：第 ${index + 1} 点 t=${String(t)} ` +
          `不大于前一点 t=${String(previous)}。`,
      )
    }
    times[index] = t
    values[index] = a
    previous = t
  }
  return { times, values }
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
  groundMotion?: GroundMotionLoad,
  allowAdaptiveSubsteps = false,
): TimeHistoryOutcome {
  const nDofs = dofs * nodeCount
  const expectedSteps = parameters.steps + 1
  const times = Array.from(result.time)
  if (allowAdaptiveSubsteps) {
    if (times.length < expectedSteps) {
      throw new Error(
        `femrs 非线性时程结果的时刻数组长度 ${times.length} 小于请求步数 ${expectedSteps}（含 t=0）。`,
      )
    }
  } else if (times.length !== expectedSteps) {
    throw new Error(
      `femrs 时程结果的时刻数组长度 ${times.length} 与请求不符：` +
        `dt=${parameters.dt}、steps=${parameters.steps} 时应为 ${expectedSteps}（含 t=0）。`,
    )
  }
  const actualSteps = times.length
  const displacements = timeHistoryHistoryOf(result.displacements, 'displacements', actualSteps, nDofs)
  const velocities = timeHistoryHistoryOf(result.velocities, 'velocities', actualSteps, nDofs)
  const accelerations = timeHistoryHistoryOf(
    result.accelerations,
    'accelerations',
    actualSteps,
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
    // 只有给出地面运动时才写这个字段（缺省 = 没有地面运动，不是"参与了但为 0"）。
    ...(groundMotion === undefined
      ? {}
      : {
          groundMotion: {
            dof: groundMotion.dof,
            kind: groundMotion.kind,
            ...(groundMotion.points === undefined
              ? {}
              : { pointCount: groundMotion.points.length }),
          },
        }),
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

  // ── 逐荷载步位移：成对可选，缺省保持“未知”，绝不按 loadSteps 伪造 ──────
  // 旧内核/旧侧车没有这两个数组。界面只有在真正拿到每步位移时才能做逐荷载
  // 步查看；缺省时退回“只画末态”，不能把请求步数当成结果步数。
  const hasStepLoadFactors = result.stepLoadFactors !== undefined
  const hasStepDisplacements = result.stepDisplacements !== undefined
  if (hasStepLoadFactors !== hasStepDisplacements) {
    throw new Error(
      'femrs 非线性结果的 stepLoadFactors / stepDisplacements 必须成对出现：' +
        '只有荷载因子或只有位移都无法重建荷载步。',
    )
  }
  let stepHistory: NonlinearStepSnapshot[] | undefined
  if (hasStepLoadFactors && hasStepDisplacements) {
    const loadFactors = Array.from(result.stepLoadFactors)
    const flat = result.stepDisplacements
    const ndof = result.displacements.length
    if (loadFactors.length !== steps) {
      throw new Error(
        `femrs 非线性结果的 stepLoadFactors 长度 ${loadFactors.length} 与步数 ${steps} 不符：` +
          '每个成功增量步必须有且只有一个荷载因子。',
      )
    }
    if (ndof <= 0) {
      throw new Error(
        `femrs 非线性结果的最终位移长度为 ${ndof}，无法确定逐荷载步的行宽。`,
      )
    }
    if (flat.length !== steps * ndof) {
      throw new Error(
        `femrs 非线性结果的 stepDisplacements 长度 ${flat.length} 与 ${steps} × ${ndof} 不符：` +
          '逐荷载步位移必须是 steps 行、每行与最终位移同长。',
      )
    }
    stepHistory = []
    for (let step = 0; step < steps; step += 1) {
      const loadFactor = loadFactors[step]!
      if (!Number.isFinite(loadFactor)) {
        throw new Error(
          `femrs 非线性结果第 ${step + 1} 步的荷载因子 ${String(loadFactor)} 不是有限数。`,
        )
      }
      stepHistory.push({
        loadFactor,
        displacements: flat.slice(step * ndof, (step + 1) * ndof),
        iterations: stepIterations[step]!,
      })
    }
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
    ...(stepHistory === undefined ? {} : { stepHistory }),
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
 *  - 线性：`frame3d` 给局部 12 元组、`shell4` 给全局 24 元组、`link` 给
 *    SAP2000 局部 `(u,v,w)` 12 元组，三者都在同一张表里，靠 `bases/types` 逐单元区分
 *    （口径不同不是"整表同一套"，不能靠猜）；
 *  - 非线性：共旋梁柱 / 共旋桁架给**变形后局部**端力（`local_end_forces`），
 *    壳/板/膜/实体/索给全局节点分量；**集中塑性铰**是局部 12 元组。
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
 *  - 共旋梁柱 / 共旋桁架与集中塑性铰的端力都是**局部**端力（前两者是变形后
 *    局部系，后者是初始局部系）→ 都扣 `local`；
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
  // 共旋梁柱/桁架是变形后局部端力，集中塑性铰是初始局部端力 → 都扣 local。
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
 *  - 非线性路径：共旋梁柱/共旋桁架导出**变形后局部坐标系**下的端力
 *    （`local_end_forces`；梁柱 12 元组、桁架 `2·ndim` 元组），必须标 local；
 *    壳/板/膜/实体/索是全局节点分量；集中塑性铰是局部 12 元组。所以非线性表
 *    **不是**整表 global——必须逐单元读 `bases`；
 *  - 线性路径：`frame3d` 是局部 12 元组；`link` 是 SAP2000 局部
 *    `(u, v, w)` 12 元组（`Link::local_end_forces`，零长且 `beta=0` 时与全局
 *    重合）；`shell4` / `shell4-corotational` 是全局节点分量（壳是 24 元组 =
 *    4 节点 × 6）。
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
  // 共旋梁柱 / 共旋桁架：内核 `local_end_forces` 把全局节点力旋到**变形后局部
  // 坐标系**（不是全局节点分量，也不是初始构形局部系）。端力标 local；端位移
  // 另由 `endDisplacementBasisOf` 标 global（内核默认实现给节点全局分量）。
  if (elementType === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) return 'local'
  if (elementType === TRUSS_COROTATIONAL_ELEMENT_TYPE.id) return 'local'
  // 悬链线索（P4-A 升级）：`local_end_forces` 的默认实现返回**全局节点分量**
  // （2D 4 元组 / 3D 6 元组），与共旋桁架同口径。沿程张力与索形由专用
  // catenaryResults / sampleCatenaryPoints 恢复，不能再用 j 端范数代替。
  if (isCableElementType(elementType)) return 'global'
  // ADR-0076 F-06：Link 的 `local_end_forces` 在非零长（或 beta ≠ 0）时把端力旋到
  // SAP2000 局部 `(u, v, w)`（零长且 beta = 0 时该局部系就是全局系、数值相同）。
  // 这个口径与分析路径无关：非线性 / 弧长 / 施工阶段同样走 `local_end_forces`，
  // 因此必须在 `path === 'nonlinear'` 的整表缺省之前显式列出。
  if (elementType === LINK_ELEMENT_TYPE.id) return 'local'
  if (path === 'nonlinear') return 'global'
  if (elementType === 'frame3d') return 'local'
  // 两种壳都是全局 24 元组（`local_end_forces` 的默认实现；共旋壳没有独立局部
  // 转角坐标，与共旋梁柱同口径）。显式列出共旋壳，而不是靠 `path === 'nonlinear'`
  // 的缺省：线性路径里出现它虽然是错误（`#buildGeometry` 会先拒绝），但口径判定
  // 也不该依赖"另一处已经拒绝"这个前提。
  // 纯板 / 纯膜与壳同一布局：内核只导出 4 节点 × 6 的**全局节点分量**，
  // 没有独立的局部转角坐标（`Shell4::local_end_forces` 默认实现）。
  if (isQuadSurfaceElementType(elementType)) return 'global'
  // 三角壳（P6.2）：内核 `Shell3::local_end_forces` 用默认实现，返回
  // **3 结点 × 6 的全局节点分量**（18 元组），没有独立局部转角坐标。
  if (isShell3ElementType(elementType)) return 'global'
  // 三角纯板 / 纯膜（P4.2b）：与三角壳同一布局——`Plate3` / `Membrane3` 的
  // `local_end_forces` 也是默认实现，返回 **3 结点 × 6 的全局节点分量**（18 元组）。
  if (isTrianglePlateMembraneElementType(elementType)) return 'global'
  // 实体单元（hex8 / tet4）：内核 `local_end_forces` 的默认实现返回
  // "每结点 comps 个全局节点分量"（hex8 24 元组、tet4 12 元组），没有局部转角
  // 坐标。标 `'global'` 让 `localBasisEndForces` 把它们归入 skipped，
  // 而不是按 12 元组 frame 口径误读。
  if (isAnySolidElementType(elementType)) return 'global'
  throw new Error(
      `无法判断单元 ${elementId}（类型「${elementType}」）的端力口径：` +
      'femrs 适配层只为 frame3d（局部）、shell3 / shell4 / shell4-corotational / ' +
      'plate3 / plate4 / membrane3 / membrane4 / link（SAP2000 局部）定义了口径；' +
      '未知类型的端力不能被默认标成局部，否则下游会按错误坐标解释数值。',
  )
}

/**
 * 一个单元的**端部位移**口径。
 *
 * 端部位移与端力不是同一套：`Link` 的 `Element::end_displacements` 走默认实现，
 * 返回**全局节点分量**（两端节点位移），而它的端力是 SAP2000 局部 `(u,v,w)`。
 * 不能把 `endForceBasisOf` 直接套到端位移上（ADR-0076 F-06）。其余类型与端力
 * 同口径（frame3d 局部端面位移、壳/板/膜/实体全局节点分量）。
 */
function endDisplacementBasisOf(
  elementId: number,
  elementType: string,
): ElementEndForceBasis {
  if (elementType === LINK_ELEMENT_TYPE.id) return 'global'
  // 共旋梁柱/桁架的**端位移**是节点全局分量（内核默认实现），与它们的端力
  // （变形后局部系）不是同一套口径；不能套用 endForceBasisOf 的 local 结论。
  if (elementType === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) return 'global'
  if (elementType === TRUSS_COROTATIONAL_ELEMENT_TYPE.id) return 'global'
  return endForceBasisOf(elementId, elementType, 'linear')
}

/** 模型里是否有任何非空的端部释放。 */
function modelHasReleases(model: AnalysisModel): boolean {
  return model.elements.some((element) => {
    for (const end of ['i', 'j'] as const) {
      const released = element.releases?.[end]
      if (Array.isArray(released) && released.length > 0) return true
    }
    return false
  })
}

/**
 * femrs 静力结果的**端部位移** → 契约的 {@link ElementEndDisplacements}。
 *
 * 只在模型有释放时调用（见 `#solveCase`）：没有释放时节点位移就是端位移，
 * 不必多传一份 12×单元数的数据。
 *
 * 三件套（`elementEndDisplacements` / `elementEndDisplacementOffsets` /
 * `elementIds`）与端力表同一套 CSR 口径，因此校验同一组不变量：
 *  - 三者同时出现（部分出现 = 绑定层/替身不一致，显式失败）；
 *  - 偏移长度 = 单元数 + 1、首元素 0、末元素 = values 长度、单调不越界；
 *  - 覆盖模型的全部单元（漏一个就是"没算"被当成"这一段不存在"）；
 *  - 结果里的单元 id 在模型里存在且不重复（口径/类型只能来自模型）。
 *
 * 旧内核产物没有字段 → `undefined`（缺省，不是零）。
 */
function elementEndDisplacementsOf(
  result: {
    readonly elementEndDisplacements?: Float64Array
    readonly elementEndDisplacementOffsets?: Uint32Array
    readonly elementIds?: Uint32Array
  },
  model: AnalysisModel,
): ElementEndDisplacements | undefined {
  const values = result.elementEndDisplacements
  const offsets = result.elementEndDisplacementOffsets
  const elementIds = result.elementIds

  const present = [values, offsets].filter((field) => field !== undefined).length
  if (present === 0) return undefined
  if (values === undefined || offsets === undefined || elementIds === undefined) {
    throw new Error(
      'femrs 结果的端位移字段不完整：elementEndDisplacements / ' +
        `elementEndDisplacementOffsets / elementIds 必须同时出现（实际给了 ${present + (elementIds === undefined ? 0 : 1)} 个）。` +
        '缺一个就无法把端位移对应到单元 id。',
    )
  }

  const elementCount = elementIds.length
  if (offsets.length !== elementCount + 1) {
    throw new Error(
      `femrs 结果的端位移偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符：` +
        'CSR 偏移长度必须是「单元数 + 1」。',
    )
  }
  if (offsets[0] !== 0) {
    throw new Error(`femrs 结果的端位移偏移首元素为 ${String(offsets[0])}，应恒为 0。`)
  }
  for (let i = 0; i < elementCount; i++) {
    const start = offsets[i]!
    const end = offsets[i + 1]!
    if (start > end) {
      throw new Error(
        `femrs 结果的端位移偏移在单元 ${String(elementIds[i])} 处不单调：${start} > ${end}。`,
      )
    }
    if (end > values.length) {
      throw new Error(
        `femrs 结果的端位移在单元 ${String(elementIds[i])} 处越界：` +
          `偏移 ${end} 超过端位移数组长度 ${values.length}。`,
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    throw new Error(
      `femrs 结果的端位移数组长度 ${values.length} 与偏移末元素 ` +
        `${String(offsets[elementCount])} 不符：会有单元读不到端位移或尾部多余数据。`,
    )
  }

  const typeByElementId = new Map<number, string>()
  for (const element of model.elements) {
    if (typeByElementId.has(element.id)) {
      throw new Error(
        `分析模型里单元 id ${element.id} 重复：无法确定该 id 的端位移口径与类型。`,
      )
    }
    typeByElementId.set(element.id, element.type)
  }
  if (elementCount !== model.elements.length) {
    throw new Error(
      `femrs 结果的端位移表覆盖 ${elementCount} 个单元，与模型单元数 ` +
        `${model.elements.length} 不符：端位移表必须逐单元覆盖整个模型。`,
    )
  }

  const bases: ElementEndForceBasis[] = []
  const types: string[] = []
  for (let i = 0; i < elementCount; i++) {
    const elementId = elementIds[i]!
    const elementType = typeByElementId.get(elementId)
    if (elementType === undefined) {
      throw new Error(
        `femrs 结果的端位移表引用了模型里不存在的单元 ${String(elementId)}：` +
          '无法判断该段的单元类型与口径。',
      )
    }
    // 端位移口径与端力分开判定：Link 的端位移是全局节点分量（见
    // endDisplacementBasisOf）。
    bases.push(endDisplacementBasisOf(elementId, elementType))
    types.push(elementType)
  }

  return { values, offsets, elementIds, bases, types }
}

/**
 * 把本工况的单元荷载按单元汇总成 femrs 的两端集度（`x1/x2`、`y1/y2`、`z1/z2`）。
 *
 * IR 的 `ElementLoad.components` 对 frame3d 是
 * `[qx, qy, qz, mx, my, mz]`（**局部**坐标，力 N/m、力矩 N·m/m），可选的
 * `ramp` 是同一分量在 **j 端**（`nodes[1]`）的集度；缺省 `ramp` = 均布。
 *
 * femrs 的两条入口：
 *  - `addFrame3D(..., udlY, udlZ)`：**均布**横向荷载（没有轴向参数）；
 *  - `setFrameLoad(id, "x"|"y"|"z", q1, q2)`：**两端集度**（梯形 / 三角形），必须在
 *    单元加入模型**之后**调用，且重复调用会覆盖同方向此前的设置（含 udl）。
 *
 * 因此这里把同一单元的**多条** `ElementLoad` 先按两端分别叠加（IR 契约规定的
 * 合并规则：均布 + 梯形仍是梯形、两端各自相加），再交给适配层：
 *  - 横向均布分量（`q1 == q2`）走 `addFrame3D` 的 udl，与改造前逐位一致；
 *  - 轴向分量（无论均布与否）与任一端不同的横向分量在 `addFrame3D` 之后调用
 *    `setFrameLoad`（`x` 没有 add 位置的参数）。
 *
 * 不能依赖内核累加：`setFrameLoad` 是**覆盖**语义（内核事实），后一条梯形荷载
 * 会把前一条同方向的分布荷载抹掉。这就是"合并必须发生在适配层"的原因。
 *
 * 线性 `frame3d` 在注册单元类型时声明支持 `[0,1,2]`；共旋/塑性铰的同三个
 * 分量由 `frameDeadLoadOf` 折算成一致节点力，不走 `addFrame3D` 的 udl。
 * `mx/my/mz` 仍由校验器机械拒绝，不会走到这里。
 */
function elementDistributedLoadByElement(
  loadCase: AnalysisCase | undefined,
): ReadonlyMap<number, ElementDistributedLoad> {
  const byElement = new Map<number, ElementDistributedLoad>()
  // undefined = 本分析不施加任何荷载（模态），不是"荷载为零"的工况。
  if (loadCase === undefined) return byElement
  for (const load of loadCase.elementLoads ?? []) {
    const x1 = load.components[0] ?? 0
    const y1 = load.components[1] ?? 0
    const z1 = load.components[2] ?? 0
    // `ramp` 缺省 = 均布（j 端等于 i 端）；长度/有限性/类型支持由 IR 校验负责，
    // 这里只做读取：越界分量不存在（undefined）按"该分量不施加"处理。
    const x2 = load.ramp?.[0] ?? x1
    const y2 = load.ramp?.[1] ?? y1
    const z2 = load.ramp?.[2] ?? z1
    // 两端都是 0 时传 undefined，让内核保持"该单元没有分布荷载"。
    if (x1 === 0 && x2 === 0 && y1 === 0 && y2 === 0 && z1 === 0 && z2 === 0) continue
    const existing = byElement.get(load.element)
    if (existing) {
      existing.x1 += x1
      existing.x2 += x2
      existing.y1 += y1
      existing.y2 += y2
      existing.z1 += z1
      existing.z2 += z2
    } else {
      byElement.set(load.element, { x1, x2, y1, y2, z1, z2 })
    }
  }
  return byElement
}

/**
 * 悬链线索的全局均布荷载（N/m，沿无应力弧长）。与 frame3d 的局部
 * `[qx,qy,qz]` 不同，IR 的 cable `ElementLoad.components` 本身就是全局
 * `[wx,wy,wz]`。
 */
interface CatenaryDistributedLoad {
  wx: number
  wy: number
  wz: number
}

/**
 * 把本工况的 cable 单元荷载汇总成全局悬链线向量。
 *
 * 只读取实际目标为 cable 的 `ElementLoad`；`ramp` 由 IR 校验拒绝（内核没有
 * 两端集度入口），这里再做一次防线：遇到 cable 的 ramp 就直接失败，不静默
 * 当作均布。多条荷载按分量求和。
 */
/** 合并后的悬链线梯形 / 三角形线荷载（全局，沿无应力弧长）。 */
interface CatenaryLineLoadVector {
  readonly start: readonly [number, number, number]
  readonly end: readonly [number, number, number]
}

/** 一条索内集中荷载（IR `ElementPointLoad` 的求解器视图）。 */
interface CatenaryPointLoadVector {
  readonly atFraction: number
  readonly frame: 'global' | 'local'
  readonly force: readonly [number, number, number]
}

/**
 * 把本工况的 cable `ElementLoad` 按两端集度线性叠加，得到每个索单元一条
 * 梯形 / 均布线荷载（全局分量）。`ramp` 缺省视为与 `components` 相同；多条
 * 荷载按分量相加（均布 + 梯形仍是梯形）。
 */
function catenaryLineLoadsByElement(
  loadCase: AnalysisCase | undefined,
  model: AnalysisModel,
): ReadonlyMap<number, CatenaryLineLoadVector> {
  const byElement = new Map<number, { start: [number, number, number]; end: [number, number, number] }>()
  if (loadCase === undefined) return byElement
  const cableIds = new Set(
    model.elements.filter((element) => isCableElementType(element.type)).map((element) => element.id),
  )
  for (const load of loadCase.elementLoads ?? []) {
    if (!cableIds.has(load.element)) continue
    const ramp = load.ramp ?? load.components
    if (load.components.length !== 3 || ramp.length !== 3) {
      throw new Error(
        `cable-line-load-components: 单元 ${load.element}（cable）的 components / ramp 必须是 3 个分量`,
      )
    }
    const start: [number, number, number] = [
      load.components[0] ?? 0,
      load.components[1] ?? 0,
      load.components[2] ?? 0,
    ]
    const end: [number, number, number] = [ramp[0] ?? 0, ramp[1] ?? 0, ramp[2] ?? 0]
    if ([...start, ...end].some((value) => !Number.isFinite(value))) {
      throw new Error(
        `cable-line-load-invalid: 单元 ${load.element}（cable）的线荷载含非有限分量。`,
      )
    }
    if ([...start, ...end].every((value) => value === 0)) continue
    const existing = byElement.get(load.element)
    if (existing === undefined) {
      byElement.set(load.element, { start, end })
    } else {
      for (let i = 0; i < 3; i++) {
        existing.start[i] = (existing.start[i] ?? 0) + (start[i] ?? 0)
        existing.end[i] = (existing.end[i] ?? 0) + (end[i] ?? 0)
      }
    }
  }
  return byElement
}

/** 汇总本工况的索内集中荷载（每条保留原顺序；内核会在同一位置自动叠加）。 */
function catenaryPointLoadsByElement(
  loadCase: AnalysisCase | undefined,
  model: AnalysisModel,
): ReadonlyMap<number, readonly CatenaryPointLoadVector[]> {
  const byElement = new Map<number, CatenaryPointLoadVector[]>()
  if (loadCase === undefined) return byElement
  const cableIds = new Set(
    model.elements.filter((element) => isCableElementType(element.type)).map((element) => element.id),
  )
  for (const point of loadCase.elementPointLoads ?? []) {
    if (!cableIds.has(point.element)) {
      throw new Error(
        `element-point-load-element-unsupported: 单元 ${point.element}（非 cable）不能施加索内集中荷载；` +
          '请直接使用结点荷载 forces。',
      )
    }
    if (point.components.length !== 3) {
      throw new Error(
        `element-point-load-components: 单元 ${point.element}（cable）的集中荷载必须是 3 个分量`,
      )
    }
    if (!Number.isFinite(point.atFraction) || point.atFraction <= 0 || point.atFraction >= 1) {
      throw new Error(
        `element-point-load-position-invalid: 单元 ${point.element}（cable）的 atFraction=` +
          `${String(point.atFraction)} 必须满足 0 < at < 1。`,
      )
    }
    const force: [number, number, number] = [
      point.components[0] ?? 0,
      point.components[1] ?? 0,
      point.components[2] ?? 0,
    ]
    if (force.some((value) => !Number.isFinite(value))) {
      throw new Error(
        `element-point-load-component-invalid: 单元 ${point.element}（cable）的集中荷载含非有限分量。`,
      )
    }
    if (force.every((value) => value === 0)) continue
    const list = byElement.get(point.element) ?? []
    list.push({
      atFraction: point.atFraction,
      frame: point.frame === 'local' ? 'local' : 'global',
      force,
    })
    byElement.set(point.element, list)
  }
  return byElement
}

function catenaryDistributedLoadByElement(
  loadCase: AnalysisCase | undefined,
  model: AnalysisModel,
): ReadonlyMap<number, CatenaryDistributedLoad> {
  const byElement = new Map<number, CatenaryDistributedLoad>()
  if (loadCase === undefined) return byElement
  const cableIds = new Set(
    model.elements.filter((element) => isCableElementType(element.type)).map((element) => element.id),
  )
  for (const load of loadCase.elementLoads ?? []) {
    if (!cableIds.has(load.element)) continue
    if (load.ramp !== undefined) {
      throw new Error(
        `cable-line-load-uniform-only: 单元 ${load.element}（cable）的分布荷载带 ramp；` +
          '悬链线索只接受均布全局向量，不能表达两端不同集度。',
      )
    }
    const wx = load.components[0] ?? 0
    const wy = load.components[1] ?? 0
    const wz = load.components[2] ?? 0
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) {
      throw new Error(
        `cable-line-load-invalid: 单元 ${load.element}（cable）的分布荷载含非有限分量。`,
      )
    }
    if (wx === 0 && wy === 0 && wz === 0) continue
    const existing = byElement.get(load.element)
    if (existing !== undefined) {
      existing.wx += wx
      existing.wy += wy
      existing.wz += wz
    } else {
      byElement.set(load.element, { wx, wy, wz })
    }
  }
  return byElement
}

/**
 * 横向对**两端集度不同**的分量、轴向对**任意非零**分量调用 `setFrameLoad`
 * （轴向没有 addFrame3D 的 udl 参数）。
 *
 * 调用时机是 `addFrame3D` **之后**（内核要求单元已存在）。横向均布（两端相同）
 * 不调用：继续走 `addFrame3D` 的 `udlY/udlZ`，与内核改造前的闭式逐位一致；
 * 轴向（即使均布）一律调用，因为 `addFrame3D` 没有轴向参数。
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
  const needsX = distributed.x1 !== 0 || distributed.x2 !== 0
  const needsY = distributed.y1 !== distributed.y2
  const needsZ = distributed.z1 !== distributed.z2
  if (!needsX && !needsY && !needsZ) return
  const setFrameLoad = femrsModel.setFrameLoad
  if (typeof setFrameLoad !== 'function') {
    throw new Error(
      `单元 ${elementId} 有梯形分布荷载（同一分量的两端集度不同），但当前 femrs 产物没有 ` +
        '`setFrameLoad` 入口。请升级并重建 femrs 的 WASM 产物——本适配层需要 ' +
        '`setFrameLoad(id, "x"|"y"|"z", q1, q2)`（在 addFrame3D 之后调用）。' +
        '不会静默退化成均布：那会让梁跨内弯矩与真实分布不符，却给出看起来正常的结果。',
    )
  }
  if (needsX) setFrameLoad.call(femrsModel, elementId, 'x', distributed.x1, distributed.x2)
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
  loadCase: AnalysisCase | undefined,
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
 * IR 的实体面压力 → `单元 id → (面号 → q)` 的求和视图（P5.2）。
 *
 * `LoadCase.facePressures` 允许多条（不同样式 / 工况系数）；内核
 * `setHex8FacePressure` / `setTet4FacePressure` 是**覆盖**语义，所以适配层必须
 * 先按 `(element, face)` 求和，再每个面只调用一次——否则后一条会静默覆盖前一条，
 * 面压力偏小且不报错。
 *
 * `loadCase === undefined`（模态等不施加静力荷载的入口）返回空表。
 * `q === 0` 跳过：调用内核零压力没有意义，也会让"净压力为零"看起来像施压。
 */
function elementFacePressureByElement(
  loadCase: AnalysisCase | undefined,
): ReadonlyMap<number, ReadonlyMap<number, number>> {
  const byElement = new Map<number, Map<number, number>>()
  if (loadCase === undefined) return byElement
  for (const pressure of loadCase.facePressures ?? []) {
    if (pressure.q === 0) continue
    let faces = byElement.get(pressure.element)
    if (faces === undefined) {
      faces = new Map<number, number>()
      byElement.set(pressure.element, faces)
    }
    faces.set(pressure.face, (faces.get(pressure.face) ?? 0) + pressure.q)
  }
  return byElement
}

/**
 * 给一个已构造好的实体单元施加面压力（按面逐个调用，求和已在上游完成）。
 *
 * 入口按单元类型分派：`hex8` / `hex8-tl` → `setHex8FacePressure`，
 * `tet4` → `setTet4FacePressure`。旧 WASM 产物缺入口时**显式失败**（提示升级），
 * 不会静默跳过——跳过会让"加了面压力"与"没加"结果完全一样。
 */
function applySolidFacePressures(
  femrsModel: Pick<FemrsModel, 'setHex8FacePressure' | 'setTet4FacePressure'>,
  element: AnalysisElement,
  faces: ReadonlyMap<number, number> | undefined,
): void {
  if (faces === undefined || faces.size === 0) return
  const hex8Like = element.type === HEX8_ELEMENT_TYPE.id || isHex8TlElementType(element.type)
  const setter = hex8Like
    ? femrsModel.setHex8FacePressure
    : element.type === TET4_ELEMENT_TYPE.id
      ? femrsModel.setTet4FacePressure
      : undefined
  if (typeof setter !== 'function') {
    throw new Error(
      `单元 ${element.id}（${element.type}）有面压力，但当前 femrs WASM 产物没有 ` +
        `${hex8Like ? 'setHex8FacePressure' : 'setTet4FacePressure'} 入口。` +
        '请升级并重建 femrs 产物（P5.2 需要按面施加 q 的入口）。' +
        '不会静默跳过——那会让"加了面压力"与"没加"结果完全一样。',
    )
  }
  for (const [face, q] of faces) {
    if (q === 0) continue
    setter.call(femrsModel, element.id, face, q)
  }
}

/**
 * IR 端部释放分量 → femrs `addFrame3D` 尾部的每端位掩码。
 *
 * 内核事实（`femrs/docs/frame3d-releases.md`、`fem-wasm` 的 `addFrame3D` 尾部参数）：
 *
 * | 分量 | 局部 DOF | 释放后为 0 的端力 | 位 |
 * |---|---|---|---|
 * | `ux` | 轴向平动 | 轴力 `N` | 0（`1`） |
 * | `uy` | 局部 y 平动 | 剪力 `V_y` | 1（`2`） |
 * | `uz` | 局部 z 平动 | 剪力 `V_z` | 2（`4`） |
 * | `rx` | 扭转 | 扭矩 `T` | 3（`8`） |
 * | `ry` | 绕局部 y 弯曲 | 弯矩 `M_y` | 4（`16`） |
 * | `rz` | 绕局部 z 弯曲 | 弯矩 `M_z` | 5（`32`） |
 *
 * 旧 `hinge1/hinge2` 语义是"该端球铰 = ry+rz"，正好等于掩码 `0x30`；
 * 因此本适配层**只传掩码**、`hinge1/hinge2` 一律传 `false`，不会重复施加。
 *
 * 机构组合（两端同名平动 / 扭转）已在 IR 校验拦下；`solve` 允许绕过校验被直接
 * 调用，这里再挡一次并给出单元号 + 分量名，避免把内核的 `INVALID_MODEL` 原文
 * 原样抛给用户（原文有分量但没有"哪条规则"的上下文）。
 */
const RELEASE_BITS: Readonly<Record<ReleaseDof, number>> = {
  du: 1 << 0,
  dv: 1 << 1,
  dw: 1 << 2,
  ru: 1 << 3,
  rv: 1 << 4,
  rw: 1 << 5,
}

/** 两端同时释放就构成机构的分量（与 IR 校验的 `MECHANISM_DOFS` 同一口径）。 */
const DOUBLE_RELEASE_MECHANISM_DOFS: readonly ReleaseDof[] = ['du', 'dv', 'dw', 'ru']

/** 单元两端的 femrs 释放位掩码；非法组合显式失败。 */
function releaseMasks(element: AnalysisElement): { releaseI: number; releaseJ: number } {
  const releaseI = releaseMaskOf(element, 'i')
  const releaseJ = releaseMaskOf(element, 'j')
  for (const dof of DOUBLE_RELEASE_MECHANISM_DOFS) {
    const bit = RELEASE_BITS[dof]
    if ((releaseI & bit) !== 0 && (releaseJ & bit) !== 0) {
      throw new Error(
        `单元 ${element.id} 的 i、j 两端都释放了 ${dof}：` +
          '两端同名平动（du/dv/dw）或扭转（ru）释放使该方向两端都没有力边界，' +
          '单元内部构成机构（内核报 INVALID_MODEL）。' +
          '请只释放一端，或改用桁架单元 / 拆结点；两端弯曲释放（rv/rw）是允许的。',
      )
    }
  }
  return { releaseI, releaseJ }
}

/** 单个端的位掩码。未知分量显式失败——绝不能悄悄当成"没释放"。 */
function releaseMaskOf(element: AnalysisElement, end: 'i' | 'j'): number {
  const released = element.releases?.[end]
  if (released === undefined || released.length === 0) return 0
  let mask = 0
  for (const dof of released) {
    // 运行期防御：`releases` 可以来自外部 JSON（绕过类型检查），下标表取不到就是
    // 未知分量；报出单元号、端与原文，而不是把 NaN 参与位运算变成 0。
    const bit: number | undefined = (
      RELEASE_BITS as Readonly<Record<string, number | undefined>>
    )[dof]
    if (bit === undefined) {
      throw new Error(
        `单元 ${element.id} 的 ${end} 端释放了未知分量 ${JSON.stringify(dof)}；` +
          '可用值：du/dv/dw（平动）、ru（扭转）、rv/rw（弯曲）。',
      )
    }
    mask |= bit
  }
  return mask
}

/**
 * 组合端力的布局一致性检查。
 *
 * 同一模型各工况由**同一套单元**求解，`elementIds`、`offsets`、`bases`、`types`
 * 本应逐项相同。不一致只可能来自"结果不是同一份模型"（替身/外部拼装）——此时
 * 按下标累加会把不同单元的端力加到一起、或把不同口径的分量混成一段，
 * 而且不报任何错。宁可显式失败。
 */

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

/** 数组按系数累加。 */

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
const EXPLICIT_SECTION_PROPERTY_KEYS = ['A', 'Iv', 'Iw', 'J'] as const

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
      `principalAngle=${angle} rad（${degrees}°），但本单元 props 没有局部系的 Ivw/sectionAngle，` +
      '适配层无法表达惯性积耦合，拒绝求解。' +
      '原因：未给 Ivw/sectionAngle 时适配层按几何轴 bDir/hDir 投影，斜主轴截面会被强行摆正，' +
      '并丢掉 Ivw 耦合项——结果看起来正常、实际算错，且不会报错。' +
      '修法：重新派生（v9 起会自动输出 Iv/Iw/Ivw/sectionAngle），' +
      '或在该截面的 properties 里直接给出按几何轴折算后的 A/Iv/Iw/J 且把 principalAngle 取 0。',
  )
}

/** 局部 `(v, w)` 系下的弯曲惯性矩（`iyz` 传给 femrs，省略 = 0 = 两向解耦）。 */
interface LocalFrameMoments {
  readonly Iy: number
  readonly Iz: number
  /** 惯性积 `+∫v·w dA`；`undefined` 表示按 0 处理（内核走解耦旧路径）。 */
  readonly iyz: number | undefined
}

/**
 * 解析局部 `(v, w)` 系的弯曲惯性矩，两条来源互斥：
 *
 *  1. **带 `Ivw` / `sectionAngle`（派生含旋转或显式给耦合项）**：props 里的 `Iv`/`Iw`/`Ivw`
 *     已经是相对单元参考局部轴 `(v, w)` 的张量。直接使用（femrs 内核参数名
 *     `iy = Iv, iz = Iw, iyz = Ivw`）；`|Ivw|` 低于 {@link IVW_ZERO_TOLERANCE}
 *     时返回 `undefined`。
 *  2. **主轴 / 轮廓轴直接定义（无 `Ivw` 且无 `sectionAngle`）**：把 `Iv/Iw` 按
 *     `{ v: hDir, w: bDir }` 投影到单元参考轴 `(v, w)`；若此时 `principalAngle`
 *     非零且没有 `Ivw`，{@link assertLegacySectionNotTilted} 显式拒绝。
 */
function localFrameMoments(
  element: AnalysisElement,
  props: Readonly<Record<string, unknown>>,
  moments: PrincipalMoments,
  axes: { readonly v: Vector3; readonly w: Vector3 },
  v: Vector3,
  w: Vector3,
): LocalFrameMoments {
  const hasIvw = props['Ivw'] !== undefined || props['sectionAngle'] !== undefined
  if (!hasIvw) {
    assertLegacySectionNotTilted(element, props)
    const projected = projectPrincipalMoments({ Iv: moments.Iv, Iw: moments.Iw }, axes, { v, w })
    const scale = Math.sqrt(projected.Iv * projected.Iw)
    return {
      Iy: projected.Iv,
      Iz: projected.Iw,
      iyz: Math.abs(projected.Ivw) <= IVW_ZERO_TOLERANCE * scale ? undefined : projected.Ivw,
    }
  }

  const Iv = props['Iv']
  const Iw = props['Iw']
  const Ivw = props['Ivw']
  if (!isPositive(Iv) || !isPositive(Iw)) {
    throw new Error(
      `${describeUnit(element, props)}：局部系截面特性 Iv/Iw 不合法` +
        `（Iv=${describeValue(Iv)}、Iw=${describeValue(Iw)}）。` +
        '派生层写出的 Iv/Iw 必须是正的有限数（m⁴）；它们由 IvStar/IwStar 与 sectionAngle ' +
        '按旋转公式算出，出现 0 / 负数 / NaN 说明派生或外部 IR 已经坏了。',
    )
  }
  if (Ivw !== undefined && (typeof Ivw !== 'number' || !Number.isFinite(Ivw))) {
    throw new Error(
      `${describeUnit(element, props)}：惯性积 Ivw=${describeValue(Ivw)} 非法：` +
        '必须是有限数（m⁴，约定 +∫v·w dA）；NaN / Infinity 会让弯曲刚度矩阵失效。',
    )
  }
  const ivw = typeof Ivw === 'number' ? Ivw : 0
  if (!(Iv * Iw > ivw * ivw)) {
    throw new Error(
      `${describeUnit(element, props)}：截面惯性矩矩阵非正定（Iv=${describeValue(Iv)}、` +
        `Iw=${describeValue(Iw)}、Ivw=${describeValue(ivw)}，` +
        `Iv·Iw − Ivw² = ${describeValue(Iv * Iw - ivw * ivw)} ≤ 0）。` +
        '物理上必须 Iv·Iw > Ivw²，否则弯曲刚度矩阵退化或不定；' +
        '请检查派生出的 sectionAngle 与 IvStar/IwStar 是否自洽。',
    )
  }
  const scale = Math.sqrt(Iv * Iw)
  return {
    Iy: Iv,
    Iz: Iw,
    iyz: Math.abs(ivw) <= IVW_ZERO_TOLERANCE * scale ? undefined : ivw,
  }
}

/**
 * 从单元 props 解析截面惯性矩 `(Iv, Iw)`（m⁴）。
 *
 * 判定顺序固定，两条来源互斥：
 *  1. `A/Iv/Iw/J` 出现任一 → 四项必须**全部**是正的有限数，用它们并把 `J` 原样带上；
 *     **完全不看 `b/h`**（同时给出也不许覆盖）。
 *  2. 四项一个都没有 → 退回矩形 `b/h`；`b`/`h` 必须是正的有限数。
 *  3. 两条都不成立 → 显式失败，消息列出两类键名与实际拿到的键。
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
        `单元 ${element.id} 的截面特性 A/Iv/Iw/J 不合法：` +
          `${invalid.join(' / ')} 缺失或不是正的有限数（A 用 m²，Iv/Iw/J 用 m⁴；实际 ${actual}）。` +
          '给出截面特性时四项必须齐全且 > 0——不会退回 b/h，' +
          '否则用户明确给出的特性会被悄悄换成按尺寸算的另一套截面。',
      )
    }
    // 类型守卫已确认四个键都是 number；断言只为把 unknown 收窄到 PrincipalMoments。
    return {
      A: props['A'] as number,
      Iv: props['Iv'] as number,
      Iw: props['Iw'] as number,
      J: props['J'] as number,
    }
  }

  const b = props['b']
  const h = props['h']
  if (!isPositive(b) || !isPositive(h)) {
    throw new Error(
      `单元 ${element.id} 无法确定截面特性：要么给截面特性 properties.A/Iv/Iw/J` +
        `（A 用 m²，Iv/Iw/J 用 m⁴，均须为正的有限数），` +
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
  axes: { readonly v: Vector3; readonly w: Vector3 },
  v: Vector3,
  w: Vector3,
): { asY: number | undefined; asZ: number | undefined } {
  const Asv = props['Asv']
  const Asw = props['Asw']
  if (Asv === undefined && Asw === undefined) return { asY: undefined, asZ: undefined }
  if (Asv === undefined || Asw === undefined) {
    throw new Error(
      `单元 ${element.id} 只给出了一个主方向剪切面积（Asv=${describeValue(Asv)}、` +
        `Asw=${describeValue(Asw)}）：两者是同一对主轴上的剪切面积，必须成对给出` +
        '（m²，可为 Infinity 表示该方向忽略剪切）。两项都不给则由内核按 κ·A 缺省。',
    )
  }
  const principal = {
    Asv: requireShearArea(element, 'Asv', Asv),
    Asw: requireShearArea(element, 'Asw', Asw),
  }
  const projected = projectShearAreas(principal, axes, { v, w })
  return {
    asY: checkedShearArea(element, 'as_y', projected.Asv),
    asZ: checkedShearArea(element, 'as_z', projected.Asw),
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
  key: 'Asv' | 'Asw',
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
