/**
 * 用**已有的工况结果**补算荷载组合（B-03）。
 *
 * 组合是纯代数叠加，不调用求解器：只要它引用的全部工况在合并后的结果里都
 * `finished`，就能按同一套规则合成。问题在于"分批求解"时，任何单个批次都
 * 看不到另一批的工况，于是跨批次的组合永远算不出来。本模块在合并之后补上
 * 这些组合，规则与 `bio-struct-orchestrator` 的求解后组合段保持一致：
 *
 *  - `srss` 不能按 `CaseResult` 合成（频域量），跳过并写 `combination-skipped`；
 *  - `linear-add` 引用非线性 / P-Δ / 弧长结果时不能叠加（ADR-0076 F-18），跳过；
 *  - 只有 `linear-add` 允许反应谱参与，用 `combineCaseResultsWithResponseSpectrum`
 *    形成 min/max/governing 包络（ADR-0075）；
 *  - 引用了未完成工况的组合跳过，并把原因写进 `problems`（不伪造结果）。
 *
 * "跳过"必须留下记录：没有结果又没有原因的条目会被界面读成"还没算"，
 * 而不是"算不了"。因此这里与求解管线一样写 `problems[name]`（code =
 * `combination-skipped`、status = `not-run`）并维护 `skippedCombinations`。
 */

import {
  combineCaseResults,
  combineCaseResultsWithResponseSpectrum,
  normalizeCombinationResultFields,
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseProblem,
  CaseResult,
  CaseStatus,
  CombinationResultField,
  EnvelopeCaseResult,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'

import type { AnalysisRun, SkippedCombination } from './services.ts'

/**
 * 不按组合叠加的分析类型（与 workbench 的 `NON_STACKING_ANALYSIS_TYPES` 同源）。
 *
 * 这些类型的结果不是"某条工况的线性状态"，组合本来就不该算；补算器必须
 * 与求解管线口径一致，否则会在模态 / 时程结果上凭空造出组合。
 */
const NON_STACKING: ReadonlySet<string> = new Set([
  'modal',
  'buckling',
  'time-history',
  'nonlinear-static',
  'arc-length',
  'p-delta',
])

/** 该结果按组合叠加吗？缺省（旧结果）视为 linear。 */
export function combinationsExpectedOf(run: AnalysisRun): boolean {
  const type = run.analysisType
  return type === undefined || !NON_STACKING.has(type)
}

/** 一次补算的结果。 */
export interface CombinationRecomputeOutcome {
  /** 合并了补算组合 / 问题记录后的结果（即使没变化也是等价的新对象）。 */
  readonly run: AnalysisRun
  /** 本次新算出的组合名（按模型顺序）。 */
  readonly added: readonly string[]
  /** 仍未算出的组合及原因。 */
  readonly skipped: readonly SkippedCombination[]
  /** 结果是否有实际变化（新增组合或问题记录变化）。 */
  readonly changed: boolean
}

/** 只读对象自身属性：工况名可能叫 `constructor` / `__proto__`。 */
function ownEntry<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined
}

function problemOf(code: CaseProblem['code'], message: string): CaseProblem {
  return { status: 'not-run', code, message }
}

/**
 * 从结果里推断某条工况的有效状态。
 *
 * 旧求解器 / 测试替身可能不返回状态表；此时"结果里有没有这条工况"才是唯一
 * 可判定的依据。把缺失说成 `not-run` 会让补算器拒绝一个其实已经算完的工况。
 */
function effectiveStatus(
  name: string,
  statuses: Readonly<Record<string, CaseStatus>>,
  outcomes: Readonly<Record<string, CaseOutcome>>,
): CaseStatus {
  const status = ownEntry(statuses, name)
  if (status !== undefined) return status
  return ownEntry(outcomes, name) === undefined ? 'not-run' : 'finished'
}

/**
 * 补算 / 重验组合的选项。
 *
 * `changedCases` 给定时只重验"来源与这些工况有交集"的已有组合（增量）；不给
 * 时重验全部已有组合（显式 `recomputeCombinations()` 的全量入口）。缺失组合
 * 无论哪种模式都会补算——跨批次组合正是这么来的。
 */
export interface CombinationRecomputeOptions {
  readonly changedCases?: readonly string[]
  /**
   * 按需视图只合成这些字段；省略 = 全部字段。
   *
   * **只用于不写回的临时视图**（单条组合查看）：给定后组合结果会被裁剪，不能
   * 当作完整结果持久化或广播给需要别的字段的消费者。`recomputeCombinations()`
   * 与求解管线不传它，保持完整结果。
   */
  readonly fields?: readonly CombinationResultField[]
}

/**
 * 为 `run` 补算所有"引用工况已全部完成"但结果里还没有的组合，并按来源状态
 * 重验 / 重算受影响的已有组合。
 *
 * 纯函数：不修改传入的 run，返回新对象；调用方负责把它写回缓存并落盘。
 */
export function recomputeRunCombinations(
  run: AnalysisRun,
  model: AnalysisModel,
  options: CombinationRecomputeOptions = {},
): CombinationRecomputeOutcome {
  const fields = normalizeCombinationResultFields(options.fields)
  const statuses = run.result.statuses ?? {}
  const outcomes = run.result.cases ?? {}
  const problems = Object.create(null) as Record<string, CaseProblem>
  for (const [name, value] of Object.entries(run.result.problems ?? {})) {
    problems[name] = value
  }

  // 已完成的工况不应留下问题记录；组合的诊断不能被"工况 finished"的清理误删
  // （与求解管线的收尾口径一致）。这一步必须在非叠加分析类型的提前返回之前做：
  // 模态 / 时程等重跑成功后，上一轮失败留下的 problem 也要清掉。
  for (const [name, status] of Object.entries(statuses)) {
    if (status === 'finished' && problems[name]?.code !== 'combination-skipped') {
      delete problems[name]
    }
  }

  if (!combinationsExpectedOf(run)) {
    const changed = !sameProblems(run.result.problems ?? {}, problems)
    if (!changed) return { run, added: [], skipped: [], changed: false }
    return {
      run: {
        ...run,
        result: { ...run.result, problems },
      },
      added: [],
      skipped: [],
      changed: true,
    }
  }

  const combinations = Object.create(null) as Record<string, CaseResult | EnvelopeCaseResult>
  for (const [name, value] of Object.entries(run.result.combinations ?? {})) {
    combinations[name] = value
  }

  // 组合定义来自**当前模型**：模型里已删除的组合不能继续留在结果里。旧结果
  // （例如显式全量补算后用户又删了组合）可能带着它们，按需物化必须裁剪掉。
  const declaredNames = new Set((model.combinations ?? []).map((combination) => combination.name))
  let pruned = false
  for (const name of Object.keys(combinations)) {
    if (!declaredNames.has(name)) {
      delete combinations[name]
      pruned = true
    }
  }
  for (const [name, problem] of Object.entries(problems)) {
    if (problem.code === 'combination-skipped' && !declaredNames.has(name)) {
      delete problems[name]
      pruned = true
    }
  }

  const added: string[] = []
  const skipped: SkippedCombination[] = []
  let combinationChanged = false
  const changedCases = options.changedCases === undefined ? undefined : new Set(options.changedCases)
  for (const combination of model.combinations ?? []) {
    const name = combination.name
    const previousCombination = Object.hasOwn(combinations, name) ? combinations[name] : undefined
    const existed = previousCombination !== undefined
    // 增量模式（run/adoptRun）：来源工况没变的已有组合直接信任——批量求解
    // 不应每次都把所有组合重新合成（45 组合 × 6 万 DOF 是实打实的 CPU）。
    if (
      existed &&
      changedCases !== undefined &&
      !Object.keys(combination.factors).some((caseName) => changedCases.has(caseName))
    ) {
      continue
    }

    const skip = (reason: string): void => {
      if (existed) {
        delete combinations[name]
        combinationChanged = true
      }
      problems[name] = problemOf('combination-skipped', reason)
      skipped.push({ name, reason })
    }

    if (combination.kind === 'srss') {
      skip(
        `组合 ${JSON.stringify(name)} 的 kind=srss：SRSS 只对模态结果有意义，` +
          '不能按 `CaseResult`（时域 / 静力量）合成；反应谱当前只允许参与 linear-add ' +
          '（ADR-0075），srss 引用 RSA 的语义尚未定义。请改用 linear-add / absolute-add / envelope。',
      )
      continue
    }

    const staticSources = Object.create(null) as Record<string, CaseResult>
    const spectrumSources = Object.create(null) as Record<string, SpectrumOutcome>
    const notFinished: string[] = []
    const noSupportedResult: string[] = []
    const nonlinearSources: { readonly name: string; readonly kind: string }[] = []
    for (const caseName of Object.keys(combination.factors)) {
      const status = effectiveStatus(caseName, statuses, outcomes)
      const outcome = ownEntry(outcomes, caseName)
      if (status !== 'finished' || outcome === undefined) {
        notFinished.push(caseName)
        continue
      }
      if (outcome.kind === 'response-spectrum') {
        spectrumSources[caseName] = outcome.responseSpectrum
        continue
      }
      if (
        combination.kind === 'linear-add' &&
        (outcome.kind === 'nonlinear' || outcome.kind === 'p-delta' || outcome.kind === 'arc-length')
      ) {
        nonlinearSources.push({ name: caseName, kind: outcome.kind })
        continue
      }
      const result = staticResultOf(outcome)
      if (result === undefined) noSupportedResult.push(caseName)
      else staticSources[caseName] = result
    }

    let skipReason: string | undefined
    if (notFinished.length > 0) {
      skipReason =
        `组合 ${JSON.stringify(name)} 被跳过：它引用的工况 ` +
        `${notFinished.map((caseName) => JSON.stringify(caseName)).join('、')} 没有完成。` +
        '组合只允许引用已完成的工况；缺一项就无法给出组合结果。'
    } else if (nonlinearSources.length > 0) {
      const kindLabel = (kind: string): string =>
        kind === 'p-delta' ? 'P-Δ' : kind === 'arc-length' ? '弧长法' : '非线性静力'
      skipReason =
        `组合 ${JSON.stringify(name)} 是 linear-add（线性叠加），但引用了` +
        `${nonlinearSources
          .map((source) => `${kindLabel(source.kind)}工况 ${JSON.stringify(source.name)}`)
          .join('、')}。` +
        '非线性 / P-Δ / 弧长结果不是单一线性状态，不能按系数叠加；' +
        '请改用 envelope / absolute-add（对结果取包络），或把结果分开保留。'
    } else if (Object.keys(spectrumSources).length > 0 && combination.kind !== 'linear-add') {
      skipReason =
        `组合 ${JSON.stringify(name)} 被跳过：kind=${combination.kind} 引用了反应谱工况 ` +
        `${Object.keys(spectrumSources).map((caseName) => JSON.stringify(caseName)).join('、')}。` +
        'ADR-0075 当前只允许反应谱参与 linear-add 组合（min = S − R、max = S + R）；' +
        'absolute-add / envelope / srss 引用 RSA 的语义尚未定义，显式拒绝。'
    } else if (noSupportedResult.length > 0) {
      skipReason =
        `组合 ${JSON.stringify(name)} 被跳过：工况 ` +
        `${noSupportedResult.map((caseName) => JSON.stringify(caseName)).join('、')} ` +
        '没有静力类结果（模态 / 屈曲 / 时程 / 阶段结果不能按位移叠加；' +
        '反应谱只能以 linear-add 的幅值包络参与，不能当静力结果）。'
    }
    if (skipReason !== undefined) {
      skip(skipReason)
      continue
    }

    try {
      const computed =
        Object.keys(spectrumSources).length > 0
          ? combineCaseResultsWithResponseSpectrum(
              combination,
              {
                staticResults: staticSources,
                spectra: spectrumSources,
              },
              fields,
            )
          : combineCaseResults(combination, staticSources, fields)
      if (problems[name]?.code === 'combination-skipped') delete problems[name]
      if (!existed) {
        combinations[name] = computed
        added.push(name)
      } else if (!sameResultValue(previousCombination, computed)) {
        // 来源工况被重新求解过时，旧组合的数值要跟着更新（按当前 cases 重算）。
        combinations[name] = computed
        combinationChanged = true
      }
    } catch (error) {
      skip(error instanceof Error ? error.message : String(error))
    }
  }

  // skippedCombinations 也要跟着结果更新：已经补算出来的不能再报"跳过"。
  const addedSet = new Set(added)
  const skippedByName = new Map(skipped.map((entry) => [entry.name, entry]))
  const nextSkipped: SkippedCombination[] = []
  for (const entry of run.skippedCombinations ?? []) {
    // 组合已从当前模型删掉：它的"跳过"说明也没有意义了。
    if (!declaredNames.has(entry.name)) continue
    if (addedSet.has(entry.name)) continue
    // 旧结果的跳过说明可能来自上一次局部求解；补算合并后该组合已经有结果
    // （来自更早批次），不能再把它报成跳过。
    if (Object.hasOwn(combinations, entry.name)) continue
    nextSkipped.push(skippedByName.get(entry.name) ?? entry)
  }
  const listed = new Set(nextSkipped.map((entry) => entry.name))
  for (const entry of skipped) {
    if (!listed.has(entry.name)) nextSkipped.push(entry)
  }

  // 无变化就不算 changed：第二次连续补算时，仍然缺失的组合会再次出现在
  // `skipped` 里，但结果内容与上次完全相同——不能因此反复发事件 / 落盘。
  const changed =
    added.length > 0 ||
    combinationChanged ||
    pruned ||
    !sameProblems(run.result.problems ?? {}, problems) ||
    !sameSkipped(run.skippedCombinations ?? [], nextSkipped)
  if (!changed) {
    // 无变化时返回**原对象**：调用方据此判断"结果槽没变"（不发事件、不落盘），
    // 也让"首次完整求解"的 `result() === run` 对象身份契约继续成立。
    return { run, added: [], skipped, changed: false }
  }
  const base: AnalysisRun = {
    ...run,
    result: {
      ...run.result,
      combinations,
      problems,
    },
  }
  const nextRun: AnalysisRun =
    nextSkipped.length === 0 ? withoutSkippedCombinations(base) : { ...base, skippedCombinations: nextSkipped }
  return { run: nextRun, added, skipped, changed }
}

/**
 * 结构相等（用于判断重算后的组合是否真的变了）。
 *
 * 结果里既有普通数组、嵌套对象，也有 Float64Array / Uint32Array 等 TypedArray；
 * 逐项比较字节/元素，避免把"来源工况更新后组合重算出的同值"误报为变化。
 */
function sameResultValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b)
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  const aView = ArrayBuffer.isView(a)
  const bView = ArrayBuffer.isView(b)
  if (aView || bView) {
    if (!aView || !bView) return false
    const aBytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    const bBytes = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    if (aBytes.length !== bBytes.length) return false
    for (let index = 0; index < aBytes.length; index += 1) {
      if (aBytes[index] !== bBytes[index]) return false
    }
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!sameResultValue(a[index], b[index])) return false
    }
    return true
  }
  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  const aKeys = Object.keys(aRecord)
  const bKeys = Object.keys(bRecord)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.hasOwn(bRecord, key)) return false
    if (!sameResultValue(aRecord[key], bRecord[key])) return false
  }
  return true
}

/** 两份问题表是否逐条相同（状态 / 原因码 / 消息）。 */
function sameProblems(
  previous: Readonly<Record<string, CaseProblem>>,
  next: Readonly<Record<string, CaseProblem>>,
): boolean {
  const previousKeys = Object.keys(previous)
  if (previousKeys.length !== Object.keys(next).length) return false
  for (const name of previousKeys) {
    const before = previous[name]
    const after = next[name]
    if (before === undefined || after === undefined) return false
    if (
      before.status !== after.status ||
      before.code !== after.code ||
      before.message !== after.message
    ) {
      return false
    }
  }
  return true
}

/** 两份跳过组合表是否逐条相同（名字 + 原因）。 */
function sameSkipped(
  previous: readonly SkippedCombination[],
  next: readonly SkippedCombination[],
): boolean {
  if (previous.length !== next.length) return false
  for (let index = 0; index < previous.length; index += 1) {
    const before = previous[index]
    const after = next[index]
    if (before === undefined || after === undefined) return false
    if (before.name !== after.name || before.reason !== after.reason) return false
  }
  return true
}

/**
 * 去掉 `skippedCombinations` 字段。
 *
 * 契约里该字段"没有跳过任何东西"时**缺省**而不是空数组；直接赋 `undefined`
 * 在 exactOptionalPropertyTypes 下不合法，所以复制后删除键。
 */
function withoutSkippedCombinations(run: AnalysisRun): AnalysisRun {
  const copy: Record<string, unknown> = { ...run }
  delete copy['skippedCombinations']
  // 断言说明：复制自一个合法的 AnalysisRun，只删掉了可选字段。
  return copy as unknown as AnalysisRun
}
