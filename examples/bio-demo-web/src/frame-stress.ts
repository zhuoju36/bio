/**
 * 「框架应力」云图的数据层：逐**构件**的截面应力分量（Pa）。
 *
 * ```
 * 分析模型 + 该工况结果 ── frameStressComponents（analysis 包）──▶ 逐单元两端分量
 *                                  │
 *                        memberToElements（派生）
 *                                  ▼
 *                     逐构件 i / j / peak（本文件）
 * ```
 *
 * ## 为什么在演示宿主聚合，而不是 analysis 包
 *
 * `bio-struct-analysis` 不认识"构件"（它只有派生 IR 的单元）。构件是文档层的
 * 概念，把"构件 → 单元"的映射放在结果层会让 analysis 反向依赖模型包；
 * 而本文件只做一次 `Map` 归并，没有任何力学公式——公式与 `skipped` 判定全部
 * 复用 `stress.ts` 的 {@link frameStressComponents}。
 *
 * ## 端点口径（与文档/图例逐字一致）
 *
 *  - `i`：该构件**第一个单元**的 i 端；`j`：**最后一个单元**的 j 端；
 *  - `peak`：该构件所有单元两端的绝对值最大者（轴向保留符号；剪应力/vm 为正）；
 *  - 变截面构件按沿杆长顺序的单元列表取首尾——按节点或几何猜必然错。
 *
 * ## 只读、允许锁定态
 *
 * 端点只读工作台缓存（`derivedModel()` / `result()`），不写文档、不写结果、
 * 不占撤销栈；模型锁不影响它（与导出/检查同一立场）。
 *
 * ## 状态码（HTTP 帧在 server.ts）
 *
 *  - 503 当前 profile 没有结构工作台；
 *  - 409 没有可分析文档 / 没有结果（含结果已过期）；
 *  - 422 工况不存在、或该工况不是静力结果（模态/时程/屈曲/反应谱没有端力）；
 *  - 200 成功（没有框架构件时 `members: []`，并在 `skipped`/`notes` 说明）。
 *
 * ## 组合截面（SRC / CFST）的读数口径
 *
 * 组合截面的 IR props `A/Iv/Iw` 是换算截面、`E` 是参考材料 E，所以这里给出的
 * `axial` / 弯曲分量是**换算名义应力** `N/A_eq ± M/I_eq`，不是某一块材料的
 * 真实应力。分区材料的真实应力 = 名义应力 × `n_i = E_i/E_ref`
 * （`props.composite.parts[i].n`，见 analysis 包的 `compositeStressScaleOf`）。
 * 云图/图例若只写"应力"应理解为参考材料的换算名义应力；P2-B 不在界面上按
 * 分区着色（UI 归 P2-A），此处只把口径写死，避免把名义应力当成钢材应力。
 */
import {
  caseResultOf,
  frameStressComponents,
  isEnvelopeCaseResult,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  EnvelopeCaseResult,
  FrameStressComponentValues,
} from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

/** 端点路径（客户端 `store.ensureFrameStress()` 与验收脚本共用）。 */
export const FRAME_STRESS_ENDPOINT = '/api/struct/frame-stress'

/** 一个构件端部（或峰值）的四个应力分量，单位 Pa。 */
export interface FrameStressEndValues {
  readonly axial: number
  readonly shearV: number
  readonly shearW: number
  readonly vonMises: number
}

/** 一个框架构件的框架应力摘要。 */
export interface FrameStressMember {
  /** 文档构件 id。 */
  readonly member: number
  /** 第一个单元的 i 端。 */
  readonly i: FrameStressEndValues
  /** 最后一个单元的 j 端。 */
  readonly j: FrameStressEndValues
  /** 该构件所有单元两端的绝对值最大者（轴向保留符号；剪/ vm 为正）。 */
  readonly peak: FrameStressEndValues
}

/** 一个被跳过的单元（`skipped` 不当 0）。 */
export interface FrameStressSkip {
  /** 所属构件（单元不属于任何构件时省略）。 */
  readonly member?: number
  readonly element: number
  readonly reason: string
}

/** 成功响应体（数值单位 Pa；客户端换算 MPa 显示）。 */
export interface FrameStressSuccessBody {
  readonly ok: true
  readonly caseName: string
  readonly units: 'Pa'
  readonly members: readonly FrameStressMember[]
  readonly skipped: readonly FrameStressSkip[]
  readonly notes: readonly string[]
}

/** 失败响应体（与其它结构端点的错误形状一致）。 */
export interface FrameStressFailureBody {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
}

export type FrameStressStatus = 200 | 400 | 409 | 422 | 500 | 503

export interface FrameStressResponse {
  readonly status: FrameStressStatus
  readonly body: FrameStressSuccessBody | FrameStressFailureBody
}

/** 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface FrameStressService {
  derivedModel():
    | {
        readonly model: AnalysisModel
        readonly memberToElements: ReadonlyMap<number, readonly number[]>
      }
    | undefined
  result(): AnalysisRun | undefined
  /** 按需合成一条组合（求解结果只含工况时使用）；缺省退回结果里的 combinations。 */
  combinationResult?(name: string): CaseResult | EnvelopeCaseResult
}

export interface FrameStressReport {
  readonly members: readonly FrameStressMember[]
  readonly skipped: readonly FrameStressSkip[]
  readonly notes: readonly string[]
}

const NOTES_BASE = [
  '应力单位 Pa；剪应力是 Timoshenko 平均剪应力 |V|/A_s（矩形截面真实峰值约为其 1.5 倍），',
  '按框架截面平均剪应力口径，不含扭转剪应力、不含翼缘局部剪应力。',
].join('')

/** 该端取值 → 响应里的四分量。 */
function endValuesOf(values: FrameStressComponentValues, end: 'i' | 'j'): FrameStressEndValues {
  return {
    axial: values.axial[end],
    shearV: values.shearV[end],
    shearW: values.shearW[end],
    vonMises: values.vonMises[end],
  }
}

/** 轴向按绝对值取控制值并保留符号；剪力/vm 取最大（非负）。 */
function peakOf(values: readonly FrameStressComponentValues[]): FrameStressEndValues {
  let axial = 0
  let shearV = 0
  let shearW = 0
  let vonMises = 0
  let found = false
  for (const item of values) {
    for (const end of ['i', 'j'] as const) {
      const candidate = endValuesOf(item, end)
      if (!found || Math.abs(candidate.axial) > Math.abs(axial)) axial = candidate.axial
      if (!found || candidate.shearV > shearV) shearV = candidate.shearV
      if (!found || candidate.shearW > shearW) shearW = candidate.shearW
      if (!found || candidate.vonMises > vonMises) vonMises = candidate.vonMises
      found = true
    }
  }
  return { axial, shearV, shearW, vonMises }
}

/**
 * 纯函数：逐构件聚合框架应力。
 *
 * `memberToElements` 是派生结果里的映射（按沿杆长顺序）；构件顺序按**id 升序**，
 * 与文档树一致（Map 的插入顺序在变截面/生成模型里不保证等于构件号）。
 *
 * 不给数值的单元进 `skipped` 并保留原因——**跳过不是 0**：把没算的构件当成
 * "应力为零"画成蓝色云图，比不画危险得多。
 */
export function frameStressReport(
  model: AnalysisModel,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  caseResult: CaseResult,
): FrameStressReport {
  const components = frameStressComponents(model, caseResult)
  const byElement = new Map<number, FrameStressComponentValues>()
  const skipReason = new Map<number, string>()
  for (const item of components) {
    if (item.skipped !== undefined) {
      skipReason.set(item.elementId, item.skipped)
      continue
    }
    byElement.set(item.elementId, item)
  }

  const members: FrameStressMember[] = []
  const skipped: FrameStressSkip[] = []
  const approximations = new Set<string>()
  const memberIds = [...memberToElements.keys()].sort((left, right) => left - right)
  for (const memberId of memberIds) {
    const elementIds = memberToElements.get(memberId) ?? []
    const available: FrameStressComponentValues[] = []
    for (const elementId of elementIds) {
      const values = byElement.get(elementId)
      if (values === undefined) {
        const reason =
          skipReason.get(elementId) ??
          `单元 ${elementId} 不在当前派生模型的可着色单元里（构件 #${memberId} 的映射与模型不一致；请重新派生）`
        skipped.push({ member: memberId, element: elementId, reason })
        continue
      }
      available.push(values)
      for (const note of values.approximations ?? []) approximations.add(note)
    }
    const first = available[0]
    const last = available[available.length - 1]
    if (first === undefined || last === undefined) continue
    members.push({
      member: memberId,
      i: endValuesOf(first, 'i'),
      j: endValuesOf(last, 'j'),
      peak: peakOf(available),
    })
  }

  const notes = [NOTES_BASE]
  for (const note of [...approximations].sort()) notes.push(`近似：${note}`)
  if (members.length === 0) {
    notes.push(
      '当前模型没有可给出框架应力的构件：只有 frame3d / frame3d-plastic 单元参与，' +
        '壳 / 实体单元的应力是另一套算法（见 skipped）。',
    )
  }
  if (skipped.length > 0) {
    notes.push(`有 ${skipped.length} 个单元被跳过（见 skipped）；跳过不等于应力为零。`)
  }
  return { members, skipped, notes }
}

function failure(
  status: FrameStressStatus,
  code: string,
  message: string,
  field: string,
): FrameStressResponse {
  return { status, body: { ok: false, error: { code, message, field } } }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 处理一次框架应力请求（纯异步函数，无 HTTP 依赖）。
 *
 * @returns 状态码 + 响应体；**不抛异常**（异常一律折成可读失败）。
 */
export async function frameStressRequest(options: {
  /** 结构工作台服务面；未装配时 503。 */
  readonly service?: FrameStressService | undefined
  /** 查询参数 `case`（运行时不可信）。 */
  readonly caseName?: string | undefined
}): Promise<FrameStressResponse> {
  const service = options.service
  if (service === undefined) {
    return failure(
      503,
      'capability-missing',
      '当前 profile 没有装配结构工作台（bio-plugin-struct-workbench），无法读取框架应力。',
      'document',
    )
  }

  const caseName = typeof options.caseName === 'string' ? options.caseName.trim() : ''
  if (caseName === '') {
    return failure(
      400,
      'frame-stress-case-missing',
      '缺少查询参数 case：需要 ?case=<工况名>，例如 /api/struct/frame-stress?case=恒载。',
      'case',
    )
  }

  let derived: ReturnType<FrameStressService['derivedModel']>
  try {
    derived = service.derivedModel()
  } catch (error) {
    return failure(
      500,
      'frame-stress-failed',
      `读取派生模型失败：${messageOf(error)}。这是程序缺陷，请连同当前文档一起报告。`,
      'document',
    )
  }
  if (derived === undefined) {
    return failure(
      409,
      'document-missing',
      '还没有打开可分析的项目文档（或文档存在 error 级问题 / 派生或 IR 校验未通过），' +
        '无法计算框架应力。请先打开工作区并修正文档问题。',
      'document',
    )
  }

  let run: AnalysisRun | undefined
  try {
    run = service.result()
  } catch (error) {
    return failure(
      500,
      'frame-stress-failed',
      `读取求解结果失败：${messageOf(error)}。这是程序缺陷，请连同当前文档一起报告。`,
      'result',
    )
  }
  if (run === undefined) {
    return failure(
      409,
      'result-missing',
      '当前文档没有可用结果（从未求解，或编辑后结果已过期）：请先求解该工况，再看框架应力。',
      'result',
    )
  }

  const result = run.result
  const cases = isRecordValue(result.cases) ? result.cases : {}
  const combinations = isRecordValue(result.combinations) ? result.combinations : {}
  const combinationNames = new Set<string>(Object.keys(combinations))
  for (const combination of derived.model.combinations ?? []) {
    combinationNames.add(combination.name)
  }
  const hasCase = Object.hasOwn(cases, caseName)
  const hasCombination = combinationNames.has(caseName)
  if (!hasCase && !hasCombination) {
    return failure(
      422,
      'frame-stress-case-not-found',
      `结果里没有工况/组合「${caseName}」：可选 ${[
        ...Object.keys(cases),
        ...combinationNames,
      ].join(' / ') || '（无）'}。请检查工况名是否写错，或先求解该工况。`,
      'case',
    )
  }

  // 同名工况优先：既在 cases 又在 combinations 时按工况导出（老行为是组合
  // 覆盖工况，用户拿到的会是与所选工况无关的那份结果）。
  let combination: CaseResult | EnvelopeCaseResult | undefined
  if (!hasCase && hasCombination) {
    combination = combinations[caseName]
    if (combination === undefined && typeof service.combinationResult === 'function') {
      try {
        // 结果只含工况（组合按需派生）：用当前工况结果合成所选的这一条。
        combination = service.combinationResult(caseName)
      } catch (error) {
        return failure(
          422,
          'frame-stress-combination-failed',
          `组合「${caseName}」无法用于框架应力：${messageOf(error)}`,
          'case',
        )
      }
    }
    if (isEnvelopeCaseResult(combination)) {
      return failure(
        422,
        'frame-stress-envelope-unsupported',
        `组合「${caseName}」是含反应谱的逐分量 min/max 包络（ADR-0075）：` +
          '包络不代表单一受力状态，且组合里非 RSA 来源的应力也不能与 RSA 包络混合；' +
          '本版本不提供包络组合的框架应力。',
        'case',
      )
    }
    if (combination === undefined) {
      return failure(
        422,
        'frame-stress-case-not-found',
        `结果里没有组合「${caseName}」（组合可能尚未计算，或当前求解器/宿主未提供按需组合）。`,
        'case',
      )
    }
  }

  // 静力类工况从 `staticResultOf` 取；普通组合直接是 CaseResult。
  const caseResult: CaseResult | undefined = hasCase
    ? caseResultOf(result, caseName)
    : (combination as CaseResult | undefined)
  if (caseResult === undefined) {
    return failure(
      422,
      'frame-stress-case-not-static',
      `工况「${caseName}」不是静力结果（模态 / 时程 / 屈曲 / 反应谱没有逐单元端力），` +
        '框架应力只对静力工况与组合可用。请选择静力工况或组合。',
      'case',
    )
  }

  try {
    const report = frameStressReport(derived.model, derived.memberToElements, caseResult)
    return {
      status: 200,
      body: {
        ok: true,
        caseName,
        units: 'Pa',
        members: report.members,
        skipped: report.skipped,
        notes: report.notes,
      },
    }
  } catch (error) {
    return failure(
      500,
      'frame-stress-failed',
      `框架应力计算失败：${messageOf(error)}。这是程序缺陷，请连同当前文档与工况一起报告。`,
      'result',
    )
  }
}
