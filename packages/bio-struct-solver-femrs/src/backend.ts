/**
 * 求解器**内核边界**（`FemrsBackend`）与模型程序记录器。
 *
 * ## 为什么要有这一层
 *
 * `FemrsSolver` 负责 Bio 的编排（IR 校验、工况图、截面/荷载投影、组合、溯源），
 * 这些逻辑**与内核跑在哪个进程无关**。内核调用面单独抽出来：
 *
 * - 所有模型构建方法（`addNode` / `addFrame3D` / `setFrameLoad` …）记录成一份
 *   与 `FemrsModel` 同构的**操作序列**（{@link FemrsOp}，参数顺序即方法参数顺序），
 *   求解调用记录成 {@link FemrsSolveCall}；
 * - 后端接收「模型程序 + 求解调用」，返回与 `Femrs*Result` 同形的结果。
 *
 * WASM 后端在进程内直接调内核；原生后端把同一份程序经 sidecar 协议 v2 发给
 * `femrs --sidecar`。**一次顶层求解只用一个后端**，不混内核；后端选择在求解开始
 * 之前完成（见 `selectFemrsBackend`）。
 *
 * ## 记录器的能力面与真实内核一致
 *
 * WASM 记录器在记录的同时把每个调用**立即转发**给真实的 `FemrsModel`，因此：
 *  - 内核在构建期抛错的时机与错误原文不变；
 *  - 旧产物缺某个可选入口（如 `addMPC` / `setFrameLoad`）时，记录器上对应属性
 *    同样为 `undefined`，适配层现有的「缺入口就显式失败」分支照样生效。
 */

import { analysisOptionsOf, LINK_PROPERTY_TYPES } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, AnalysisType } from '@building-in-one/bio-struct-analysis'
import type {
  FemrsArcLengthResult,
  FemrsBucklingResult,
  FemrsModel,
  FemrsModalResult,
  FemrsNonlinearResult,
  FemrsPDeltaResult,
  FemrsStagedModel,
  FemrsStagedResult,
  FemrsStaticResult,
  FemrsTransientResult,
} from './module.ts'

/** 内核后端的种类（不是求解器身份；`solverId` 恒为 `femrs`）。 */
export type FemrsBackendKind = 'wasm' | 'native'

/** 非线性 Link 本构类型（`linear` / `coupled-linear` 之外的 v10 Link 属性类型）。 */
const NONLINEAR_LINK_PROPERTY_TYPES: ReadonlySet<string> = new Set(
  LINK_PROPERTY_TYPES.filter((type) => type !== 'linear' && type !== 'coupled-linear'),
)

/**
 * 能力声明（协议 v2 握手的 `capabilities`）。
 *
 * 枚举的都是**稳定字符串标签**；未声明 = 不可用。`kernelVersion` 只用于溯源，
 * 不能用来推断能力。
 */
export interface FemrsCapabilities {
  /** 内核求解入口（不是 Bio 的分析类型名）。 */
  readonly analysis: readonly string[]
  /** Bio 元素类型 id 语义能力（粗粒度，与 `FEMRS_SUPPORTED_TYPES` 同词表）。 */
  readonly elements: readonly string[]
  /** 跨分析 / 跨单元的特性位；能力判定以它为准。 */
  readonly features: readonly string[]
  readonly limits?: FemrsCapabilityLimits
}

export interface FemrsCapabilityLimits {
  readonly ndfMax?: number
  readonly maxOpsPerChunk?: number
  /** `solve.batch` 单个工况允许的最大 op 数；缺省 = 未声明，调用方自行回退。 */
  readonly maxBatchOpsPerCase?: number
  /** sidecar 单次会话同时允许打开的结果句柄上限（默认 16）。 */
  readonly maxResults?: number
  readonly maxResultValuesPerRead?: number
}

/** 一次后端握手/加载得到的信息。 */
export interface FemrsBackendInfo {
  readonly kind: FemrsBackendKind
  /** 实际执行内核的版本；写进 `provenance.kernelVersion`。 */
  readonly kernelVersion: string
  readonly protocolVersion?: number
  readonly pid?: number
  readonly sessionId?: string
  readonly threads?: number
  readonly capabilities?: FemrsCapabilities
}

/** 一个模型操作：`op` 是 `FemrsModel` 方法名，`args` 按该方法参数顺序排列。 */
export interface FemrsOp {
  readonly op: string
  readonly args: readonly unknown[]
}

/**
 * 模型程序：`kind: 'staged'` 对应 `FemrsStagedModel`（阶段化 / 续算链）。
 *
 * `ndf` 与 `FemrsModel` 构造参数一致。
 */
export interface FemrsModelProgram {
  readonly kind: 'model' | 'staged'
  readonly ndf: number
  readonly ops: readonly FemrsOp[]
}

/** 由后端构建的模型；类型上仍是 `FemrsModel` 的操作面，另可取出模型程序。 */
export type FemrsBackendModel = FemrsModel & { readonly program: FemrsModelProgram }
export type FemrsBackendStagedModel = FemrsStagedModel & { readonly program: FemrsModelProgram }

/** 求解调用（与 `FemrsModel.solve*` 一一对应）。 */
export type FemrsSolveCall =
  | { readonly analysis: 'linear'; readonly gravity?: number }
  | {
      readonly analysis: 'modal'
      readonly numModes: number
      /**
       * 模态子空间迭代的显式收敛参数（B-06）；缺省 = 内核 `ModalOptions::default()`。
       *
       * 只有用户至少显式给出其中一项时才出现。WASM 侧需要产物提供
       * `solveModalWithOptions` / `solveModalWithForcesWithOptions`；旧产物缺入口时
       * 后端必须显式失败（不能静默忽略用户参数）。原生 sidecar 的 `tol` / `maxIter`
       * 旧版本已支持，`subspaceExtra` 则要求握手声明 `modal.solver-options`。
       */
      readonly tolerance?: number
      readonly maxIter?: number
      readonly subspaceExtra?: number
      /**
       * **请求逐模端力 / 支座反力**（ADR-0075；响应谱路径用）。
       *
       * 缺省 / false = 保持既有 `solveModal` 行为（不带逐模力、不增加开销）。
       * WASM 后端在模块有 `solveModalWithForces` 时调用它，旧产物退回 `solveModal`；
       * 原生后端只有握手 `features` 含 `modal.mode-forces` 时才把
       * `includeModeForces` 发给 sidecar（旧 sidecar 的选项结构 `deny_unknown_fields`，
       * 不能盲发，否则旧内核直接报错）。
       */
      readonly includeModeForces?: boolean
    }
  | { readonly analysis: 'buckling'; readonly numModes: number }
  | {
      readonly analysis: 'nonlinear-static'
      readonly loadSteps: number
      readonly maxIter: number
      readonly tolerance: number
    }
  | {
      readonly analysis: 'arc-length'
      readonly maxSteps: number
      readonly maxIter: number
      readonly tolerance: number
      readonly psi: number
    }
  | { readonly analysis: 'p-delta'; readonly maxIter: number; readonly tolerance: number }
  | {
      readonly analysis: 'time-history'
      readonly dt: number
      readonly steps: number
      readonly rayleighMass: number
      readonly rayleighStiffness: number
    }
  | {
      /** 非线性瞬态（TimeHistory `linearity: 'nonlinear'`；fem-rs 0.4.0+）。 */
      readonly analysis: 'nonlinear-transient'
      readonly dt: number
      readonly steps: number
      readonly rayleighMass: number
      readonly rayleighStiffness: number
      readonly alpha: number
      readonly maxIter: number
      readonly tolerance: number
    }
  | {
      readonly analysis: 'staged-nonlinear'
      readonly maxIter: number
      readonly tolerance: number
      readonly substeps: number
    }

/** 各分析类型对应的内核结果类型。 */
export interface FemrsSolveResultMap {
  readonly linear: FemrsStaticResult
  readonly modal: FemrsModalResult
  readonly buckling: FemrsBucklingResult
  readonly 'nonlinear-static': FemrsNonlinearResult
  readonly 'arc-length': FemrsArcLengthResult
  readonly 'p-delta': FemrsPDeltaResult
  readonly 'time-history': FemrsTransientResult
  readonly 'nonlinear-transient': FemrsTransientResult
  readonly 'staged-nonlinear': FemrsStagedResult
}

/** 一次求解的产出（判别联合，`analysis` 与调用一致）。 */
export type FemrsSolveOutcome = {
  [A in keyof FemrsSolveResultMap]: {
    readonly analysis: A
    readonly result: FemrsSolveResultMap[A]
  }
}[keyof FemrsSolveResultMap]

export interface FemrsSolveRequest {
  readonly program: FemrsModelProgram
  readonly call: FemrsSolveCall
}

/**
 * 线性静力批量中的一个工况。
 *
 * `loadProgram` 只应包含施加本工况荷载的 op（`addLoad` / `setFrameLoad` /
 * `setElementPressure` / 温度 / 初应变等）；结构仍在 `FemrsLinearBatchRequest.program`
 * 里。原生 sidecar 会先 `clearLoads` 再重放这些 op，所以每个工况都从干净荷载状态
 * 开始，不依赖上一个工况残留了什么。
 */
export interface FemrsLinearBatchCase {
  readonly caseId: string
  readonly loadProgram: FemrsModelProgram
  /** 本工况重力加速度（m/s²）；缺省 0。 */
  readonly gravity?: number
  /**
   * 本工况参与自重 / 集中质量的单元范围（`LoadCase.gravityElements`）。
   * 缺省 = 全部单元；空数组 = 全部不参与。
   */
  readonly gravityElements?: readonly number[]
}

/** 一次线性静力批量：一个结构基模型 + 多个工况荷载。 */
export interface FemrsLinearBatchRequest {
  readonly program: FemrsModelProgram
  readonly cases: readonly FemrsLinearBatchCase[]
}

/**
 * 批量中的一个已完成线性结果。
 *
 * 只承诺线性静力：`solveLinearBatch` 是线性专用优化入口；非线性 / 模态 / 时程
 * 仍走各自的 `solve`。批量结果不保留查询句柄（`query` 需要按 `resultId` 绑定
 * 模型荷载状态），需要实体应力 / 悬链线查询的模型不应进入批量路径。
 */
export interface FemrsLinearBatchOutcomeCase {
  readonly caseId: string
  readonly result: Extract<FemrsSolveOutcome, { readonly analysis: 'linear' }>
}

/** 线性静力批量结果，按请求里的 case 顺序返回。 */
export interface FemrsLinearBatchOutcome {
  readonly cases: readonly FemrsLinearBatchOutcomeCase[]
}

/** 求解后的派生查询（当前内核有 solidStresses / tensionMembraneResults / catenaryResults）。 */
export type FemrsQueryKind =
  | 'solid-stresses'
  | 'tension-membrane'
  | 'catenary'
  | 'catenary-shape'

export interface FemrsQueryRequest {
  readonly kind: FemrsQueryKind
  readonly program: FemrsModelProgram
  /** 求解得到的位移向量。 */
  readonly displacements: Float64Array
  /** `catenary-shape` 要采样的单元 id（按模型顺序）。其它查询忽略。 */
  readonly catenaryElementIds?: readonly number[]
  /** `catenary-shape` 每个单元采样点数（含两端；至少 2）。其它查询忽略。 */
  readonly pointsPerElement?: number
}

export interface FemrsQueryOutcome {
  readonly kind: FemrsQueryKind
  /** 内核原始返回值（适配层负责逐字段校验与契约映射）。 */
  readonly values: unknown
}

/** 后端没有该派生查询入口（对应旧 WASM 产物缺 `solidStresses`）。 */
export class FemrsQueryUnavailableError extends Error {
  override readonly name = 'FemrsQueryUnavailableError'
  readonly queryKind: FemrsQueryKind
  readonly backendKind: FemrsBackendKind

  constructor(queryKind: FemrsQueryKind, backendKind: FemrsBackendKind, message?: string) {
    super(message ?? `femrs 后端（${backendKind}）没有 ${queryKind} 查询入口`)
    this.queryKind = queryKind
    this.backendKind = backendKind
  }
}

/** 后端错误（带稳定的分类码，供路由 / 作业层映射）。 */
export class FemrsBackendError extends Error {
  override readonly name = 'FemrsBackendError'
  readonly code: string

  constructor(code: string, message: string, options?: { readonly cause?: unknown }) {
    super(message, options)
    this.code = code
  }
}

/**
 * 内核边界。
 *
 * `solve` 接收「模型程序 + 求解调用」；WASM 后端通过创建模型时登记的绑定
 * （{@link registerProgramTarget}）拿到真实内核模型，原生后端按协议重新构建。
 */
export interface FemrsBackend {
  readonly kind: FemrsBackendKind
  /** 加载内核 / 握手；返回内核版本与能力声明。 */
  ensureReady(): Promise<FemrsBackendInfo>
  /** 创建模型构建器（记录操作序列，同时绑定到本后端的内核模型）。 */
  createModel(ndf: number): FemrsBackendModel
  /** 创建阶段模型构建器；后端不支持阶段化时返回 `undefined`。 */
  createStagedModel?(ndf: number): FemrsBackendStagedModel | undefined
  /** 执行「模型程序 + 求解调用」。 */
  solve(request: FemrsSolveRequest): Promise<FemrsSolveOutcome>
  /**
   * 一次分解、多列 RHS 回代的线性静力批量（可选）。
   *
   * 仅当握手声明 `linear.batch-rhs` 时才应实现；不支持时缺省本方法，调用方
   * 回退逐工况 `solve`，不会把批量失败伪装成数值结果。
   */
  solveLinearBatch?(request: FemrsLinearBatchRequest): Promise<FemrsLinearBatchOutcome>
  /** 求解后的派生查询。 */
  query?(request: FemrsQueryRequest): Promise<FemrsQueryOutcome>
  /** 释放原生子进程 / 模型 / 结果句柄。 */
  close?(): Promise<void>
}

/** 模型程序 → 后端内部已构建模型（WASM 用；原生后端不使用）。 */
const BUILT_TARGETS = new WeakMap<FemrsModelProgram, unknown>()

/** 登记一个模型程序对应的后端内部模型。 */
export function registerProgramTarget(program: FemrsModelProgram, target: unknown): void {
  BUILT_TARGETS.set(program, target)
}

/** 取回模型程序对应的后端内部模型（没有则 undefined）。 */
export function programTargetOf(program: FemrsModelProgram): unknown {
  return BUILT_TARGETS.get(program)
}

/**
 * `FemrsModel` 的**构建操作**（不含 `solve*` 与派生查询）。
 *
 * 顺序即语义：`set*` 必须在对应 `add*` 之后，记录与转发都按调用顺序。
 */
export const FEMRS_MODEL_OPS = [
  'addNode',
  'addNodalMass',
  'addTruss',
  'addCable',
  'addCatenaryCable',
  'addCatenaryCableFromStrain',
  'setCatenaryDistributedLoad',
  'clearCatenaryLineLoads',
  'addCatenaryLineLoad',
  'clearCatenaryPointLoads',
  'addCatenaryPointLoad',
  'setCatenaryTemperature',
  'setCatenaryInitialStrainLoad',
  'addFrame3D',
  'setFrameLoad',
  'setElementTemperature',
  'setElementInitialStrain',
  'setElementInitialStrain2D',
  'setFrameSectionDepth',
  'addFrame3DPlastic',
  'addFrame3DCorotational',
  'addTrussCorotational',
  'addShell3',
  'addShell3Corotational',
  'addShell4',
  'setElementPressure',
  'addHex8',
  'addHex8TL',
  'addHex8J2',
  'addTet4',
  'setHex8FacePressure',
  'setTet4FacePressure',
  'setSolidTemperature',
  'addMPC',
  'addPlate4',
  'addMembrane4',
  'addPlate3',
  'addMembrane3',
  'addPlate3Corotational',
  'addMembrane3Corotational',
  'addPlate4Corotational',
  'addMembrane4Corotational',
  'addTensionMembrane4',
  'addShell4Corotational',
  'setShellMembraneLoad',
  'addLink',
  'addLinkEx',
  'addNonlinearLink',
  'setNodeAxes',
  'fixNode',
  'setConstraint',
  'prescribeNode',
  'addSpring',
  'addLoad',
  'addPattern',
  'addPatternTable',
  'setGroundMotion',
  'setGroundMotionTable',
] as const

/** `FemrsStagedModel` 的构建操作。 */
export const FEMRS_STAGED_OPS = [
  'addNode',
  'fixNode',
  'beginStage',
  'addFrame3D',
  'addFrame3DCorotational',
  'addFrame3DPlastic',
  'addTruss',
  'addTrussCorotational',
  'addCable',
  'addCatenaryCable',
  'addCatenaryCableFromStrain',
  'setCatenaryDistributedLoad',
  'clearCatenaryLineLoads',
  'addCatenaryLineLoad',
  'clearCatenaryPointLoads',
  'addCatenaryPointLoad',
  'setCatenaryTemperature',
  'setCatenaryInitialStrainLoad',
  'addShell3',
  'addShell4',
  'setShellMembraneLoad',
  'setFrameLoad',
  'addLoad',
] as const

type RecorderTarget = Record<string, unknown>

/**
 * 创建一个模型程序记录器。
 *
 * 给了 `target` 时：
 *  - 记录后立即把同一参数转发给 target 的同名方法（保留构建期错误时机）；
 *  - 仅当 target 上该方法是函数时才暴露（保留旧产物缺入口的显式失败分支）。
 *
 * 没给 target 时（原生后端）所有已知操作都暴露，只记录不执行。
 */
function createRecorder(
  kind: FemrsModelProgram['kind'],
  ndf: number,
  target: RecorderTarget | undefined,
  opNames: readonly string[],
): { readonly model: unknown; readonly program: FemrsModelProgram } {
  const ops: FemrsOp[] = []
  const program: FemrsModelProgram = { kind, ndf, ops }
  if (target !== undefined) registerProgramTarget(program, target)
  const known = new Set(opNames)
  const cache = new Map<string, (...args: unknown[]) => unknown>()

  const proxy = new Proxy(
    {},
    {
      get(_self, property) {
        if (property === 'program') return program
        if (typeof property !== 'string') return undefined
        if (!known.has(property)) return undefined
        if (target !== undefined && typeof target[property] !== 'function') return undefined
        let method = cache.get(property)
        if (method === undefined) {
          method = (...args: unknown[]): unknown => {
            ops.push({ op: property, args })
            if (target === undefined) return undefined
            const fn = target[property]
            return typeof fn === 'function' ? fn.apply(target, args) : undefined
          }
          cache.set(property, method)
        }
        return method
      },
    },
  )
  return { model: proxy, program }
}

/** 创建普通模型记录器（WASM 后端传入真实 `FemrsModel`）。 */
export function createModelRecorder(
  ndf: number,
  target?: FemrsModel,
): FemrsBackendModel {
  const { model } = createRecorder(
    'model',
    ndf,
    target as unknown as RecorderTarget | undefined,
    FEMRS_MODEL_OPS,
  )
  return model as FemrsBackendModel
}

/** 创建阶段模型记录器（WASM 后端传入真实 `FemrsStagedModel`）。 */
export function createStagedModelRecorder(
  ndf: number,
  target?: FemrsStagedModel,
): FemrsBackendStagedModel {
  const { model } = createRecorder(
    'staged',
    ndf,
    target as unknown as RecorderTarget | undefined,
    FEMRS_STAGED_OPS,
  )
  return model as FemrsBackendStagedModel
}

/** 分析类型 → 内核能力标签。`response-spectrum` 由 `modal` + 参与系数组合。 */
export function femrsAnalysisCapabilityOf(analysis: AnalysisType): readonly string[] {
  switch (analysis) {
    case 'linear':
      return ['linear']
    case 'nonlinear-static':
      return ['nonlinear']
    case 'arc-length':
      return ['arc-length']
    case 'p-delta':
      return ['pdelta']
    case 'modal':
      return ['modal']
    case 'buckling':
      return ['buckling']
    case 'time-history':
      return ['transient']
    case 'response-spectrum':
      return ['modal']
    default:
      return []
  }
}

/** 一次求解需要的能力（从 IR + 分析类型推导；保守过近似，不按内核版本推断）。 */
export interface FemrsCapabilityRequirement {
  readonly analysis: readonly string[]
  readonly elements: readonly string[]
  readonly features: readonly string[]
}

const SOLID_TYPES: ReadonlySet<string> = new Set(['hex8', 'hex8-j2', 'hex8-tl', 'tet4'])

/**
 * 从 IR 与本次要跑的分析类型推导能力需求。
 *
 * 标签词表与协议 v2 的 `capabilities` 一致（见设计文档 §4.1）。这里**不**
 * 按 `kernelVersion` 推断；未声明 = 不可用。结果能力也参与判定：原生不能
 * 「能算但少返回端力」却成功返回一个没有端力的结果。
 */
export function deriveFemrsRequirements(
  model: AnalysisModel,
  analysisTypes: readonly AnalysisType[],
  options: { readonly staged?: boolean } = {},
): FemrsCapabilityRequirement {
  const staged = options.staged === true
  const analyses = new Set<string>()
  const features = new Set<string>()

  for (const analysis of analysisTypes) {
    if (staged && analysis === 'nonlinear-static') {
      // 阶段程序走独立的 `staged-nonlinear` 求解入口（与 `staged` 别名）；
      // 不要求普通 `nonlinear` 入口，但要求 `staged` 特性位与结果能力。
      analyses.add('staged-nonlinear')
      features.add('staged')
      features.add('result.staged')
      features.add('result.element-forces')
    } else {
      if (analysis === 'time-history') {
        // 线性时程走 `transient`；linearity='nonlinear' 时程必须走
        // `nonlinear-transient`（fem-rs 0.4.0+）。两类工况可能同模型并存：
        // 按实际工况分别要求能力，不能只写一个 `transient` 让旧内核蒙混过关。
        const timeHistoryCases = (model.cases ?? []).filter(
          (loadCase) => loadCase.type === 'time-history',
        )
        const hasNonlinear = timeHistoryCases.some(
          (loadCase) =>
            loadCase.type === 'time-history' && loadCase.spec.linearity === 'nonlinear',
        )
        const hasLinear =
          timeHistoryCases.length === 0 ||
          timeHistoryCases.some(
            (loadCase) =>
              loadCase.type === 'time-history' && loadCase.spec.linearity !== 'nonlinear',
          )
        if (hasLinear) analyses.add('transient')
        if (hasNonlinear) {
          analyses.add('nonlinear-transient')
          features.add('nonlinear-transient')
        }
      } else {
        for (const tag of femrsAnalysisCapabilityOf(analysis)) analyses.add(tag)
      }
    }
    if (analysis === 'response-spectrum') {
      features.add('modal.participation')
      // ADR-0076 F-08：反应谱需要逐模端力/反力。把能力位写进需求，
      // 让 auto 路由在旧原生缺少该能力时回退到支持它的 WASM；显式
      // native 仍允许旧内核降级为显式 omissions（见 selectFemrsBackend）。
      features.add('modal.mode-forces')
    }
    // B-06：`subspaceExtra` 是协议 v2 新增的 modal 选项字段。旧 sidecar 的
    // `ModalOptionsDto` 是 `deny_unknown_fields`，盲发会让整次求解报
    // `invalid_options`；所以只在用户显式请求该项时要求能力位。
    // `tol` / `maxIter` 旧 sidecar 已支持（沿用旧字段，不额外要求能力）。
    if (
      (analysis === 'modal' || analysis === 'response-spectrum') &&
      (model.cases ?? []).some((loadCase) => {
        if (loadCase.type !== 'modal' && loadCase.type !== 'response-spectrum') return false
        try {
          return analysisOptionsOf(loadCase, model.cases).modal?.subspaceExtra !== undefined
        } catch {
          // 畸形 spec 由校验器显式报告；这里不为它抛能力推导异常。
          return false
        }
      })
    ) {
      features.add('modal.solver-options')
    }
    if (
      !staged &&
      (analysis === 'linear' ||
        analysis === 'p-delta' ||
        analysis === 'nonlinear-static' ||
        analysis === 'arc-length')
    ) {
      features.add('result.element-forces')
    }
    if (analysis === 'linear') features.add('result.mass')
    if (analysis === 'p-delta') features.add('result.pdelta-diagnostics')
    if (analysis === 'nonlinear-static' && !staged) features.add('result.nonlinear-diagnostics')
    if (analysis === 'arc-length') features.add('result.arclength-path')
    if (analysis === 'time-history') features.add('result.time-history')
  }
  const hasLinear = analysisTypes.includes('linear')
  const hasModal = analysisTypes.includes('modal') || analysisTypes.includes('response-spectrum')
  const hasPDelta = analysisTypes.includes('p-delta')
  const hasNonlinear = analysisTypes.includes('nonlinear-static')
  const hasArcLength = analysisTypes.includes('arc-length')
  if (hasLinear || hasModal) {
    // 线性 / 模态结果都带自动约束与自动局部基（P4.1 / P4.2 口径）。
    features.add('result.auto-constrained')
    features.add('result.auto-local-axes')
  }

  const elements = new Set(model.elements.map((element) => element.type))
  if ((model.nodeAxes ?? []).length > 0) features.add('node-local-axes')
  if ((model.mpcs ?? []).length > 0) features.add('mpc')

  let hasSprings = false
  let hasSettlement = false
  for (const restraint of model.restraints ?? []) {
    if ((restraint.springs ?? []).some((value) => value !== 0)) hasSprings = true
    if ((restraint.settlement ?? []).some((value) => value !== 0)) hasSettlement = true
  }
  if (hasSprings) {
    features.add('springs')
    if (hasLinear || hasPDelta || hasNonlinear || hasArcLength) {
      features.add('result.spring-forces')
    }
  }
  if (hasSettlement) features.add('prescribed-displacement')

  let hasGravity = false
  let hasPrescribed = false
  const hasNodalMass =
    model.nodes.some((node) => node.mass !== undefined) ||
    (model.cases ?? []).some((loadCase) => (loadCase.massSource?.nodalMasses ?? []).length > 0)
  let hasLoadSeries = false
  let hasGroundMotion = false
  for (const loadCase of model.cases ?? []) {
    if ((loadCase.gravity ?? 0) !== 0) hasGravity = true
    if ((loadCase.prescribedDisplacements ?? []).length > 0) hasPrescribed = true
    if ((loadCase.timeSeries ?? []).length > 0) hasLoadSeries = true
    if (loadCase.groundMotion !== undefined) hasGroundMotion = true
    for (const load of loadCase.elementLoads ?? []) {
      const element = model.elements.find((candidate) => candidate.id === load.element)
      if (element === undefined) continue
      if (element.type === 'frame3d') {
        features.add('frame3d.udl')
        const ramp = load.ramp
        if (ramp !== undefined && ramp.some((value, index) => value !== load.components[index])) {
          features.add('frame3d.ramp')
        }
      } else if (element.type === 'shell4' || element.type === 'shell4-corotational') {
        if ((load.components[0] ?? 0) !== 0 || (load.components[1] ?? 0) !== 0) {
          features.add('shell4.membrane-load')
        }
        if ((load.components[2] ?? 0) !== 0) features.add('shell4.pressure')
      } else if (
        element.type === 'plate4' ||
        element.type === 'plate3' ||
        element.type === 'plate4-corotational' ||
        element.type === 'plate3-corotational'
      ) {
        if ((load.components[2] ?? 0) !== 0) features.add('plate.pressure')
      } else if (
        element.type === 'membrane4' ||
        element.type === 'membrane3' ||
        element.type === 'membrane4-corotational' ||
        element.type === 'membrane3-corotational' ||
        element.type === 'tension-membrane4'
      ) {
        if ((load.components[0] ?? 0) !== 0 || (load.components[1] ?? 0) !== 0) {
          features.add('membrane.membrane-load')
        }
        if ((load.components[2] ?? 0) !== 0) features.add('shell4.pressure')
      }
    }
    if ((loadCase.temperatureLoads ?? []).length > 0) {
      for (const load of loadCase.temperatureLoads ?? []) {
        if (load.sectionDepth !== undefined) features.add('frame.section-depth')
        const element = model.elements.find((candidate) => candidate.id === load.element)
        if (element !== undefined && SOLID_TYPES.has(element.type)) {
          features.add('solid.temperature')
        } else {
          features.add('temperature')
        }
      }
    }
    if ((loadCase.facePressures ?? []).length > 0) features.add('solid.face-pressure')
    if ((loadCase.initialStrainLoads ?? []).length > 0) features.add('initial-strain')
    if ((loadCase.initialStrain2DLoads ?? []).length > 0) features.add('initial-strain-2d')
  }
  if (hasGravity && (hasLinear || analysisTypes.includes('buckling') || staged)) {
    features.add('gravity')
  }
  if (hasPrescribed) features.add('prescribed-displacement')
  if (hasNodalMass) features.add('mass.nodal')
  if (hasLoadSeries) features.add('load.series')
  if (hasGroundMotion) features.add('ground-motion')

  let hasReleases = false
  let hasStressSolids = false
  let hasTensionMembrane = false
  let hasCatenaryCable = false
  for (const element of model.elements) {
    if ((element.releases?.i ?? []).length > 0 || (element.releases?.j ?? []).length > 0) {
      hasReleases = true
    }
    const type = element.type
    const props = element.props ?? {}
    const density = props['density']
    const hasDensity = typeof density === 'number' && Number.isFinite(density) && density > 0
    if (type === 'hex8' || type === 'tet4' || type === 'hex8-j2') hasStressSolids = true
    if (type === 'tension-membrane4') hasTensionMembrane = true
    if (type === 'cable') hasCatenaryCable = true
    if (type === 'link') {
      // 旧模型只有 k1..k6（addLink）；扩展 / 非线性属性需要 0.4.0 的 Link 能力。
      const hasAnyDamping = [1, 2, 3, 4, 5, 6].some(
        (d) => typeof props[`c${d}`] === 'number' && (props[`c${d}`] as number) !== 0,
      )
      const extended =
        props['linkPropertyId'] !== undefined ||
        props['linkPropertyType'] !== undefined ||
        props['beta'] !== undefined ||
        props['axes'] !== undefined ||
        props['linkGround'] === true ||
        props['coupledStiffness'] !== undefined ||
        props['coupledDamping'] !== undefined ||
        props['fixed'] !== undefined ||
        props['mass'] !== undefined ||
        props['rotInertia'] !== undefined ||
        props['weight'] !== undefined ||
        props['pDelta'] !== undefined ||
        props['frequencyDependent'] !== undefined ||
        props['directions'] !== undefined ||
        [1, 2, 3, 4, 5, 6].some((d) => props[`c${d}`] !== undefined)
      if (extended) features.add('link.extended')
      const propertyType = props['linkPropertyType']
      const directions = props['directions']
      const hasNonlinearAnalysis =
        staged ||
        features.has('nonlinear-transient') ||
        analysisTypes.some(
          (t) =>
            t === 'nonlinear-static' ||
            t === 'arc-length' ||
            t === 'p-delta' ||
            t === 'pushover',
        )
      if (
        hasNonlinearAnalysis &&
        typeof propertyType === 'string' &&
        NONLINEAR_LINK_PROPERTY_TYPES.has(propertyType) &&
        typeof directions === 'object' &&
        directions !== null
      ) {
        for (const direction of Object.values(directions as Record<string, unknown>)) {
          if (
            typeof direction === 'object' &&
            direction !== null &&
            (direction as Record<string, unknown>)['nonlinear'] === true
          ) {
            features.add('link.nonlinear')
            break
          }
        }
      }
      if (props['coupledStiffness'] !== undefined || props['coupledDamping'] !== undefined) {
        features.add('link.coupled')
      }
      const fixed = props['fixed']
      if (Array.isArray(fixed) && fixed.some((value) => value === true)) {
        features.add('link.fixed-mpc')
      }
      if (props['mass'] !== undefined || props['rotInertia'] !== undefined) {
        features.add('link.mass')
      }
      if (hasAnyDamping) features.add('element-damping')
      if (props['frequencyDependent'] !== undefined) features.add('link.frequency-dependent')
    } else if (type === 'frame3d') {
      if (hasDensity) features.add('frame3d.density')
      if (typeof props['iyz'] === 'number' && props['iyz'] !== 0) features.add('frame3d.iyz')
      if (
        (typeof props['asY'] === 'number' && Number.isFinite(props['asY'])) ||
        (typeof props['asZ'] === 'number' && Number.isFinite(props['asZ']))
      ) {
        features.add('frame3d.shear-areas')
      }
      if (
        (typeof props['oiX'] === 'number' && props['oiX'] !== 0) ||
        (typeof props['oiY'] === 'number' && props['oiY'] !== 0) ||
        (typeof props['oiZ'] === 'number' && props['oiZ'] !== 0) ||
        (typeof props['ojX'] === 'number' && props['ojX'] !== 0) ||
        (typeof props['ojY'] === 'number' && props['ojY'] !== 0) ||
        (typeof props['ojZ'] === 'number' && props['ojZ'] !== 0)
      ) {
        features.add('frame3d.offsets')
      }
    } else if (type === 'shell4' || type === 'shell4-corotational') {
      if (hasDensity) features.add('shell4.density')
    } else if (
      type === 'plate4' ||
      type === 'plate3' ||
      type === 'plate4-corotational' ||
      type === 'plate3-corotational'
    ) {
      if (hasDensity) features.add('plate.density')
    } else if (
      type === 'membrane4' ||
      type === 'membrane3' ||
      type === 'membrane4-corotational' ||
      type === 'membrane3-corotational'
    ) {
      if (hasDensity) features.add('membrane.density')
    }
  }
  if (hasReleases) {
    features.add('frame3d.releases')
    if (hasLinear) features.add('result.element-end-displacements')
  }
  // 派生查询：solver 在求解释放后立即用位移调 solidStresses / tensionMembraneResults
  // 的后处理路径需要对应的 query 能力（solid-stresses 覆盖 linear / nonlinear /
  // arc-length；tension-membrane 只在 nonlinear-static 中查询）。
  if (
    hasStressSolids &&
    (hasLinear || hasNonlinear || hasArcLength)
  ) {
    features.add('query.solid-stresses')
  }
  if (hasTensionMembrane && hasNonlinear && !staged) {
    features.add('query.tension-membrane')
  }
  // Bio 的 cable 现在由悬链线索单元实现：需要内核支持 catenary 单元；
  // 只有实际调用 catenaryResults / sampleCatenaryPoints 查询的非阶段静态路径
  // （linear / nonlinear-static / p-delta）才要求 query.catenary 与 query.catenary-shape，
  // staged / modal / buckling / time-history / arc-length 不应触发无谓查询门禁。
  if (hasCatenaryCable) {
    features.add('kernel-element.catenary-cable')
    if (!staged && (hasLinear || hasNonlinear || hasPDelta)) {
      features.add('query.catenary')
      features.add('query.catenary-shape')
    }
  }

  return {
    analysis: [...analyses].sort(),
    elements: [...elements].sort(),
    features: [...features].sort(),
  }
}

/** 缺哪些能力（返回未覆盖的标签；空数组 = 覆盖）。 */
export function missingFemrsCapabilities(
  requirement: FemrsCapabilityRequirement,
  capabilities: FemrsCapabilities | undefined,
): readonly string[] {
  if (capabilities === undefined) {
    return [
      ...requirement.analysis,
      ...requirement.elements,
      ...requirement.features,
    ]
  }
  const availableAnalysis = new Set(capabilities.analysis)
  const availableElements = new Set(capabilities.elements)
  const availableFeatures = new Set(capabilities.features)
  return [
    ...requirement.analysis.filter((tag) => !availableAnalysis.has(tag)),
    ...requirement.elements.filter((tag) => !availableElements.has(tag)),
    ...requirement.features.filter((tag) => !availableFeatures.has(tag)),
  ]
}

/** 后端策略：`auto` = native-first（只在求解开始前回退 WASM）。 */
export type FemrsBackendPolicy = 'auto' | 'native' | 'wasm'

/** 回退记录：从原生回退到 WASM 的原因。 */
export interface FemrsBackendFallback {
  readonly from: 'native'
  readonly reason: string
}

export interface FemrsBackendSelection {
  readonly backend: FemrsBackend
  readonly info: FemrsBackendInfo
  readonly fallback?: FemrsBackendFallback
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 在**求解开始前**选择后端。
 *
 * - `wasm`：强制 WASM；
 * - `native`：强制原生，不回退（缺二进制 / 握手失败 / 能力不足都直接失败）；
 * - `auto`：native-first；原生不可用或能力不覆盖时回退 WASM 并记录原因。
 *
 * 选中之后不会在同一次求解中途换后端。
 */
export async function selectFemrsBackend(options: {
  readonly backends: readonly FemrsBackend[]
  readonly policy: FemrsBackendPolicy
  readonly requirement: FemrsCapabilityRequirement
}): Promise<FemrsBackendSelection> {
  const { backends, policy, requirement } = options
  const wasm = backends.find((backend) => backend.kind === 'wasm')
  const native = backends.find((backend) => backend.kind === 'native')

  if (policy === 'wasm') {
    if (wasm === undefined) {
      throw new FemrsBackendError(
        'sidecar-missing',
        '后端策略为 wasm，但当前求解器没有可用的 WASM 内核后端。',
      )
    }
    return { backend: wasm, info: await wasm.ensureReady() }
  }

  if (policy === 'native') {
    if (native === undefined) {
      throw new FemrsBackendError(
        'sidecar-missing',
        '后端策略为 native，但当前求解器没有配置原生 femrs 后端。' +
          '显式 native 策略不会回退 WASM；请提供原生 sidecar 二进制或改用 auto / wasm。',
      )
    }
    let info: FemrsBackendInfo
    try {
      info = await native.ensureReady()
    } catch (error) {
      throw new FemrsBackendError(
        'sidecar-start-failed',
        `原生 femrs 后端启动/握手失败：${messageOf(error)}。` +
          '显式 native 策略不会回退 WASM。',
      )
    }
    const missing = missingFemrsCapabilities(requirement, info.capabilities)
    // ADR-0076 F-08：显式 native 保留旧内核的优雅降级语义；模态逐模力
    // 缺失由求解器写成显式 omissions，而不是让整次 RSA 求解失败。
    const hardMissing = missing.filter((feature) => feature !== 'modal.mode-forces')
    if (hardMissing.length > 0) {
      throw new FemrsBackendError(
        'unsupported_feature',
        `原生 femrs 后端缺少本次求解需要的能力：${hardMissing.join('、')}。` +
          '显式 native 策略不会回退 WASM；请改用 auto（缺失特性时整次回退 WASM）。',
      )
    }
    return { backend: native, info }
  }

  // auto = native-first；只在握手 / 能力检查阶段回退。
  let fallbackReason: string | undefined
  if (native !== undefined) {
    try {
      const info = await native.ensureReady()
      const missing = missingFemrsCapabilities(requirement, info.capabilities)
      if (missing.length === 0) return { backend: native, info }
      // 没有可回退的 WASM，且唯一缺的是可选的模态逐模力时，仍使用原生
      // 并让求解器以降级 omissions 继续；不把可选能力当成硬失败。
      if (missing.every((feature) => feature === 'modal.mode-forces') && wasm === undefined) {
        return { backend: native, info }
      }
      fallbackReason = `原生后端缺少能力：${missing.join('、')}`
    } catch (error) {
      fallbackReason = `原生后端不可用：${messageOf(error)}`
    }
  }
  if (wasm !== undefined) {
    const info = await wasm.ensureReady()
    return {
      backend: wasm,
      info,
      ...(fallbackReason === undefined
        ? {}
        : { fallback: { from: 'native' as const, reason: fallbackReason } }),
    }
  }
  throw new FemrsBackendError(
    'sidecar-missing',
    `没有可用的 femrs 内核后端` +
      (fallbackReason === undefined ? '。' : `（${fallbackReason}）。`) +
      '请安装/配置原生 femrs sidecar（@building-in-one/fem-native-* 或 FEMRS_SIDECAR_BIN），' +
      '或按需安装可选 WASM 回退包 @building-in-one/fem-wasm（FEMRS_MODULE）。',
  )
}
