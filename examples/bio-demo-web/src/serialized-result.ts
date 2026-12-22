/**
 * 结构求解结果的**唯一传输契约**（ADR-0074）。
 *
 * `cases` 是**按工况名的判别联合**：每个工况一条记录，`kind` 决定其余字段。
 * 静力类结果直接平铺（`displacements` / `localEndForces` / …），模态、屈曲、
 * 时程各自带自己的结果对象；`combinations` 独立成表，不混入 `cases`。
 *
 * 这份形状同时供：
 *  - `POST /api/solve` 的响应；
 *  - `GET /api/struct/state` 快照的 `run.result`；
 *  - `Export CSV` 与 AI 工具读取的结果快照。
 *
 * 写侧只产这一种形状；不再写顶层 `modal` / `buckling` / `timeHistories`，
 * 也不再按结果类型分 `modalCases` / `bucklingCases` / `nonlinearSteps` 等旁路表。
 * 旧形状的读取兼容已删除。
 */

import type {
  ArcLengthOutcome,
  CaseResult,
  EnvelopeCaseResult,
  ElementCatenaryForce,
  ElementCatenaryShape,
  ElementTensionMembraneForce,
  LocalEndForcesOmission,
  NonlinearOutcome,
  PDeltaOutcome,
  ProjectDocument,
  ProjectDocumentV8,
  Provenance,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'
import { isEnvelopeCaseResult } from '@building-in-one/bio-struct-analysis'

import type { SolvedElementEndDisplacements } from './end-displacements.ts'
import { endDisplacementsOf } from './end-displacements.ts'
import type { SolvedLocalEndForces } from './end-forces.ts'
import { endForcesOf } from './end-forces.ts'
import type { SerializedBuckling, SerializedModal } from './modal-results.ts'
import type { SerializedNonlinearSteps } from './nonlinear-steps.ts'
import { serializeNonlinearSteps } from './nonlinear-steps.ts'
import { serializeCaseOutcomeMaps } from './result-case-maps.ts'
import type { SolvedSolidStress, SolvedSolidStressSkip } from './solid-stress.ts'
import { solidStressSkipsOf, solidStressesOf } from './solid-stress.ts'
import type { SerializedTimeHistory } from './time-history.ts'
import { serializeTimeHistories } from './time-history.ts'
import type { SerializedSpectrumOutcome } from './spectrum-results.ts'
import { serializeSpectrumOutcome } from './spectrum-results.ts'

/** 一个静力类结果（位移 / 反力 / 端力）的 JSON 安全形状。 */
export interface SerializedCaseResult {
  readonly displacements?: readonly number[]
  readonly reactions?: readonly number[]
  /** 弹簧支座反力；口径见 `CaseResult.springForces`（与固定支座反力反号）。 */
  readonly springForces?: readonly number[]
  /** 集中质量数组（`lumped_mass`）。 */
  readonly mass?: readonly number[]
  /** 端部位移（有释放的静力模型才有）；缺省 = 没有，不是零。 */
  readonly elementEndDisplacements?: SolvedElementEndDisplacements
  /** 逐单元端力表；缺省 = 求解器没有导出，不是内力为零。 */
  readonly localEndForces?: SolvedLocalEndForces
  /** 组合端力整条被省略时的可查询原因（缺省 = 没有发生）。 */
  readonly localEndForcesOmission?: SerializedLocalEndForcesOmission
  readonly globalEndForces?: SolvedLocalEndForces
  readonly tensionMembraneForces?: readonly ElementTensionMembraneForce[]
  readonly catenaryForces?: readonly ElementCatenaryForce[]
  readonly catenaryShapes?: readonly ElementCatenaryShape[]
  readonly solidStresses?: readonly SolvedSolidStress[]
  readonly solidStressesSkipped?: readonly SolvedSolidStressSkip[]
  readonly autoConstrained?: readonly number[]
  readonly autoLocalAxes?: readonly { readonly node: number; readonly axes: readonly number[] }[]
}

/** 组合端力被整条省略的原因（与求解器 `LocalEndForcesOmission` 同形）。 */
export interface SerializedLocalEndForcesOmission {
  readonly reason: string
  readonly sourceCases: readonly string[]
}

/**
 * 几何非线性的收敛 / 稳定性诊断。
 *
 * 逐荷载步位移仍单独走 `stepHistory`（体积保护）；这里保留收敛、残差、负主元
 * 与跳支判定这些**不能丢**的诊断字段，`undefined` 继续表示"内核没提供"。
 */
export interface SerializedNonlinearDiagnostics {
  readonly loadSteps: number
  readonly iterations: number
  readonly converged: boolean
  readonly loadFactor: number
  readonly residualHistory: readonly (readonly number[])[]
  readonly stepIterations: readonly number[]
  readonly negativePivots?: readonly number[]
  readonly instabilityDetected?: boolean
  readonly snapThroughSuspected?: boolean
  readonly instabilityWarning?: string
}

/** P-Δ 收敛 / 近临界诊断。 */
export interface SerializedPDeltaDiagnostics {
  readonly iterations: number
  readonly converged: boolean
  readonly nearCritical: boolean
  readonly iterationHistory?: readonly number[]
}

/** 弧长法的收敛 / 极限点诊断。 */
export interface SerializedArcLengthDiagnostics {
  readonly steps: number
  readonly converged: boolean
  readonly path: readonly { readonly loadFactor: number; readonly displacementNorm: number }[]
  readonly limitPointDetected?: boolean
  readonly limitPoint?: {
    readonly loadFactor: number
    readonly displacementNorm: number
  }
}

/** 含 RSA 的 `linear-add` 组合：逐分量 min/max 包络（ADR-0075）。 */
export interface SerializedEnvelopeCaseResult {
  readonly kind: 'envelope'
  readonly min: SerializedCaseResult
  readonly max: SerializedCaseResult
  readonly governing: SerializedCaseResult
  readonly sources: readonly {
    readonly name: string
    readonly factor: number
    readonly kind: 'static' | 'response-spectrum'
  }[]
  readonly omissions: readonly {
    readonly quantity: 'displacements' | 'reactions' | 'end-forces'
    readonly reason: string
    readonly source?: string
  }[]
}

/** 求解结果里每个工况的判别联合。 */
export type SerializedCaseOutcome =
  | ({ readonly kind: 'static' } & SerializedCaseResult)
  | ({
      readonly kind: 'nonlinear'
      /** 逐荷载步位移；缺省 = 内核未导出或体积保护没有下发。 */
      readonly stepHistory?: SerializedNonlinearSteps
      /** 收敛 / 失稳诊断；缺省 = 求解器没有提供该结果。 */
      readonly nonlinear?: SerializedNonlinearDiagnostics
    } & SerializedCaseResult)
  | ({
      readonly kind: 'p-delta'
      readonly pDelta?: SerializedPDeltaDiagnostics
    } & SerializedCaseResult)
  | ({
      readonly kind: 'arc-length'
      readonly arcLength?: SerializedArcLengthDiagnostics
    } & SerializedCaseResult)
  | { readonly kind: 'modal'; readonly modal: SerializedModal }
  | { readonly kind: 'buckling'; readonly buckling: SerializedBuckling }
  | { readonly kind: 'time-history'; readonly timeHistory: SerializedTimeHistory }
  | {
      readonly kind: 'response-spectrum'
      readonly responseSpectrum: SerializedSpectrumOutcome
    }

/** 工况状态表/问题表里可以直接展示的字段。 */
export interface SerializedCaseProblem {
  readonly status: string
  readonly code: string
  readonly message: string
}

/**
 * 可序列化的求解结果。
 *
 * 不再有顶层 `modal` / `buckling` / `timeHistories`；它们都是 `cases[name]` 的
 * 一个变体。`combinations` 与 `cases` 并列：组合没有工况状态，不能伪装成工况。
 */
export interface SerializedSolveResult {
  readonly cases: Readonly<Record<string, SerializedCaseOutcome>>
  readonly combinations: Readonly<
    Record<string, SerializedCaseResult | SerializedEnvelopeCaseResult>
  >
  readonly statuses: Readonly<Record<string, string>>
  readonly problems: Readonly<Record<string, SerializedCaseProblem>>
  readonly provenance: Provenance
}

function setOwn<T>(target: Record<string, T>, name: string, value: T): void {
  // 工况名是用户可写数据；`target['__proto__'] = value` 会改原型而不是加键。
  Object.defineProperty(target, name, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

/**
 * 单个静力类结果 → JSON 安全形状。
 *
 * 缺省 = 求解器没有导出该量：位移/反力/质量/弹簧力等缺省就省略，不补空数组；
 * 端力表缺省时整个键消失，避免界面把"没算"显示成"内力为零"。
 */
export function serializeCaseResult(value: CaseResult): SerializedCaseResult {
  const localEndForces = endForcesOf(value.localEndForces)
  const globalEndForces = endForcesOf(value.globalEndForces)
  const elementEndDisplacements = endDisplacementsOf(value.elementEndDisplacements)
  const solidStresses = solidStressesOf(value.solidStresses)
  const solidStressesSkipped = solidStressSkipsOf(value.solidStressesSkipped)
  const autoConstrained =
    value.autoConstrained === undefined || value.autoConstrained.length === 0
      ? undefined
      : Array.from(value.autoConstrained)
  const autoLocalAxes =
    value.autoLocalAxes === undefined || value.autoLocalAxes.length === 0
      ? undefined
      : value.autoLocalAxes.map((entry) => ({
          node: entry.node,
          axes: Array.from(entry.axes),
        }))
  return {
    ...(value.displacements === undefined
      ? {}
      : { displacements: Array.from(value.displacements) }),
    ...(value.reactions === undefined ? {} : { reactions: Array.from(value.reactions) }),
    ...(value.springForces === undefined
      ? {}
      : { springForces: Array.from(value.springForces) }),
    ...(value.mass === undefined ? {} : { mass: Array.from(value.mass) }),
    ...(elementEndDisplacements === undefined ? {} : { elementEndDisplacements }),
    ...(localEndForces === undefined ? {} : { localEndForces }),
    ...(globalEndForces === undefined ? {} : { globalEndForces }),
    ...(value.localEndForcesOmission === undefined
      ? {}
      : { localEndForcesOmission: serializeLocalEndForcesOmission(value.localEndForcesOmission) }),
    ...(value.tensionMembraneForces === undefined
      ? {}
      : { tensionMembraneForces: value.tensionMembraneForces }),
    ...(value.catenaryForces === undefined ? {} : { catenaryForces: value.catenaryForces }),
    ...(value.catenaryShapes === undefined ? {} : { catenaryShapes: value.catenaryShapes }),
    ...(solidStresses === undefined ? {} : { solidStresses }),
    ...(solidStressesSkipped === undefined ? {} : { solidStressesSkipped }),
    ...(autoConstrained === undefined ? {} : { autoConstrained }),
    ...(autoLocalAxes === undefined ? {} : { autoLocalAxes }),
  }
}

function serializeLocalEndForcesOmission(
  value: LocalEndForcesOmission,
): SerializedLocalEndForcesOmission {
  return {
    reason: value.reason,
    sourceCases: Array.from(value.sourceCases),
  }
}

function serializeNonlinearDiagnostics(
  value: NonlinearOutcome,
): SerializedNonlinearDiagnostics {
  return {
    loadSteps: value.loadSteps,
    iterations: value.iterations,
    converged: value.converged,
    loadFactor: value.loadFactor,
    // 旧内核可能缺逐步诊断数组；不要让整个结果序列化抛错。
    residualHistory: Array.isArray(value.residualHistory)
      ? value.residualHistory.map((step) => (Array.isArray(step) ? Array.from(step) : []))
      : [],
    stepIterations: Array.isArray(value.stepIterations) ? Array.from(value.stepIterations) : [],
    ...(value.negativePivots === undefined
      ? {}
      : { negativePivots: Array.from(value.negativePivots) }),
    ...(value.instabilityDetected === undefined
      ? {}
      : { instabilityDetected: value.instabilityDetected }),
    ...(value.snapThroughSuspected === undefined
      ? {}
      : { snapThroughSuspected: value.snapThroughSuspected }),
    ...(value.instabilityWarning === undefined
      ? {}
      : { instabilityWarning: value.instabilityWarning }),
  }
}

function serializePDeltaDiagnostics(value: PDeltaOutcome): SerializedPDeltaDiagnostics {
  return {
    iterations: value.iterations,
    converged: value.converged,
    nearCritical: value.nearCritical,
    ...(value.iterationHistory === undefined || !Array.isArray(value.iterationHistory)
      ? {}
      : { iterationHistory: Array.from(value.iterationHistory) }),
  }
}

function serializeArcLengthDiagnostics(
  value: ArcLengthOutcome,
): SerializedArcLengthDiagnostics {
  return {
    steps: value.steps,
    converged: value.converged,
    path: Array.isArray(value.path)
      ? value.path.map((point) => ({
          loadFactor: point.loadFactor,
          displacementNorm: point.displacementNorm,
        }))
      : [],
    ...(value.limitPointDetected === undefined
      ? {}
      : { limitPointDetected: value.limitPointDetected }),
    ...(value.limitPoint === undefined
      ? {}
      : {
          limitPoint: {
            loadFactor: value.limitPoint.loadFactor,
            displacementNorm: value.limitPoint.displacementNorm,
          },
        }),
  }
}

/**
 * 含 RSA 的 `linear-add` 组合 → JSON 安全形状。
 *
 * 三支都平铺为 `SerializedCaseResult`（不再包一层 kind）；`kind: 'envelope'`
 * 只出现在组合结果本身，客户端据此与普通组合分派。
 */
export function serializeEnvelopeCaseResult(
  value: EnvelopeCaseResult,
): SerializedEnvelopeCaseResult {
  return {
    kind: 'envelope',
    min: serializeCaseResult(value.min),
    max: serializeCaseResult(value.max),
    governing: serializeCaseResult(value.governing),
    sources: value.sources.map((source) => ({
      name: source.name,
      factor: source.factor,
      kind: source.kind,
    })),
    omissions: value.omissions.map((omission) => ({
      quantity: omission.quantity,
      reason: omission.reason,
      ...(omission.source === undefined ? {} : { source: omission.source }),
    })),
  }
}

/**
 * 求解结果 → 判别联合。
 *
 * 模态/屈曲/时程/非线性步的专门序列化器各自保持体积保护；这里只负责把它们
 * 放回各自工况的 `cases[name]`。`response-spectrum` 由
 * {@link serializeSpectrumOutcome} 序列化（ADR-0075）；`staged` 仍在快照前
 * 被投影成静态工况，不在这里伪造。
 */
export function serializeSolveResult(
  result: SolveResult,
  document?: ProjectDocument | ProjectDocumentV8,
  requestedCaseName?: string,
): SerializedSolveResult {
  const { modalCases, bucklingCases } = serializeCaseOutcomeMaps(
    result,
    document,
    requestedCaseName,
  )
  const timeHistories = serializeTimeHistories(result)
  const nonlinearSteps = serializeNonlinearSteps(result)

  const cases: Record<string, SerializedCaseOutcome> = {}
  for (const [name, outcome] of Object.entries(result.cases)) {
    if (typeof name !== 'string' || name === '') continue
    let serialized: SerializedCaseOutcome | undefined
    switch (outcome.kind) {
      case 'static':
        serialized = { kind: 'static', ...serializeCaseResult(outcome.result) }
        break
      case 'nonlinear': {
        const stepHistory = nonlinearSteps?.[name]
        serialized = {
          kind: 'nonlinear',
          ...serializeCaseResult(outcome.result),
          nonlinear: serializeNonlinearDiagnostics(outcome.nonlinear),
          ...(stepHistory === undefined ? {} : { stepHistory }),
        }
        break
      }
      case 'p-delta':
        serialized = {
          kind: 'p-delta',
          ...serializeCaseResult(outcome.result),
          pDelta: serializePDeltaDiagnostics(outcome.pDelta),
        }
        break
      case 'arc-length':
        serialized = {
          kind: 'arc-length',
          ...serializeCaseResult(outcome.result),
          arcLength: serializeArcLengthDiagnostics(outcome.arcLength),
        }
        break
      case 'modal': {
        const modal = modalCases[name]
        if (modal !== undefined) serialized = { kind: 'modal', modal }
        break
      }
      case 'buckling': {
        const buckling = bucklingCases[name]
        if (buckling !== undefined) serialized = { kind: 'buckling', buckling }
        break
      }
      case 'time-history': {
        const timeHistory = timeHistories?.[name]
        if (timeHistory !== undefined) serialized = { kind: 'time-history', timeHistory }
        break
      }
      case 'response-spectrum':
        serialized = {
          kind: 'response-spectrum',
          responseSpectrum: serializeSpectrumOutcome(outcome.responseSpectrum),
        }
        break
      case 'staged':
        // 阶段结果在快照前已被投影成静态工况；不把不支持的形状塞进 cases。
        break
    }
    if (serialized !== undefined) setOwn(cases, name, serialized)
  }

  const combinations: Record<
    string,
    SerializedCaseResult | SerializedEnvelopeCaseResult
  > = {}
  for (const [name, combination] of Object.entries(result.combinations)) {
    if (typeof name !== 'string' || name === '') continue
    setOwn(
      combinations,
      name,
      isEnvelopeCaseResult(combination)
        ? serializeEnvelopeCaseResult(combination)
        : serializeCaseResult(combination),
    )
  }

  return {
    cases,
    combinations,
    // 键来自文档，用 fromEntries 的 CreateDataProperty 语义（包含 `__proto__`）。
    statuses: Object.fromEntries(
      Object.entries(result.statuses ?? {}).map(([name, status]) => [name, String(status)]),
    ),
    problems: Object.fromEntries(
      Object.entries(result.problems ?? {}).map(([name, problem]) => [
        name,
        {
          status: String(problem.status),
          code: String(problem.code),
          message: String(problem.message),
        },
      ]),
    ),
    provenance: result.provenance,
  }
}
