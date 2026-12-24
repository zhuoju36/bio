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
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseProblem,
  CaseResult,
  CaseStatus,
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
 * 为 `run` 补算所有"引用工况已全部完成"但结果里还没有的组合。
 *
 * 纯函数：不修改传入的 run，返回新对象；调用方负责把它写回缓存并落盘。
 */
export function recomputeRunCombinations(
  run: AnalysisRun,
  model: AnalysisModel,
): CombinationRecomputeOutcome {
  if (!combinationsExpectedOf(run)) {
    return { run, added: [], skipped: [], changed: false }
  }

  const combinations = Object.create(null) as Record<string, CaseResult | EnvelopeCaseResult>
  for (const [name, value] of Object.entries(run.result.combinations ?? {})) {
    combinations[name] = value
  }
  const problems = Object.create(null) as Record<string, CaseProblem>
  for (const [name, value] of Object.entries(run.result.problems ?? {})) {
    problems[name] = value
  }
  const statuses = run.result.statuses ?? {}
  const outcomes = run.result.cases ?? {}

  const added: string[] = []
  const skipped: SkippedCombination[] = []
  for (const combination of model.combinations ?? []) {
    const name = combination.name
    if (Object.hasOwn(combinations, name)) continue

    if (combination.kind === 'srss') {
      const message =
        `组合 ${JSON.stringify(name)} 的 kind=srss：SRSS 只对模态结果有意义，` +
        '不能按 `CaseResult`（时域 / 静力量）合成；反应谱当前只允许参与 linear-add ' +
        '（ADR-0075），srss 引用 RSA 的语义尚未定义。请改用 linear-add / absolute-add / envelope。'
      problems[name] = problemOf('combination-skipped', message)
      skipped.push({ name, reason: message })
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
      problems[name] = problemOf('combination-skipped', skipReason)
      skipped.push({ name, reason: skipReason })
      continue
    }

    try {
      if (Object.keys(spectrumSources).length > 0) {
        combinations[name] = combineCaseResultsWithResponseSpectrum(combination, {
          staticResults: staticSources,
          spectra: spectrumSources,
        })
      } else {
        combinations[name] = combineCaseResults(combination, staticSources)
      }
      added.push(name)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      problems[name] = problemOf('combination-skipped', message)
      skipped.push({ name, reason: message })
    }
  }

  // 已完成的工况不应留下问题记录；组合的诊断不能被"工况 finished"的清理误删
  // （与求解管线的收尾口径一致）。
  for (const [name, status] of Object.entries(statuses)) {
    if (status === 'finished' && problems[name]?.code !== 'combination-skipped') {
      delete problems[name]
    }
  }
  for (const name of added) {
    if (problems[name]?.code === 'combination-skipped') delete problems[name]
  }

  // skippedCombinations 也要跟着结果更新：已经补算出来的不能再报"跳过"。
  const addedSet = new Set(added)
  const skippedByName = new Map(skipped.map((entry) => [entry.name, entry]))
  const nextSkipped: SkippedCombination[] = []
  for (const entry of run.skippedCombinations ?? []) {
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
