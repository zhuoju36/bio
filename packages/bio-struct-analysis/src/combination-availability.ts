/**
 * 后处理（结果选择器 / 构件验算）中**组合列表的可用性**判据。
 *
 * 组合是纯代数叠加：它引用的每一条工况都必须有**已完成**的结果，才算“可用”。
 * 用户只勾选部分工况求解时，未选中的工况在结果状态表里仍是 `not-run`；
 * 依赖它们的组合如果继续出现在结果选择器 / 构件设计的“选择组合验算”里，
 * 用户点下去只能得到“无法合成”。所以后处理列表必须按依赖过滤，而不是照抄
 * 文档里的全部组合。
 *
 * 口径：
 *  - `statuses` 有该工况：必须是 `finished`，且 `cases` 里确有结果；
 *  - 没有状态表（旧宿主 / 测试替身）：有 `cases` 结果即算完成；
 *  - 运行的工况明细整体缺失（旧结果只带组合）：无法按依赖判定，保持旧行为
 *    返回全部声明组合，不凭空白名单把列表清空。
 */

import type { DocumentLoadCombination } from './document.ts'
import type { SolveResult } from './solver.ts'

/** 判定组合可用性所需的最小结果形状。 */
export type CombinationAvailabilityRun = Pick<SolveResult, 'cases' | 'statuses'>

/** 一条组合声明的分项工况名；定义缺失 / factors 不是普通对象时返回 undefined。 */
export function combinationCaseNamesOf(
  combination: Pick<DocumentLoadCombination, 'name' | 'factors'> | null | undefined,
): readonly string[] | undefined {
  if (combination === null || combination === undefined || typeof combination !== 'object') {
    return undefined
  }
  const factors = combination.factors
  if (factors === null || typeof factors !== 'object' || Array.isArray(factors)) return undefined
  return Object.keys(factors)
}

/**
 * 当前结果里**真正有可用结果**的工况名集合。
 *
 * `cases` 键决定“有没有结果”；有状态表时再要求状态为 `finished`。未知工况名
 * 不因为状态表里写着 `finished` 就被当成完成——结果必须同时在 `cases` 里。
 */
export function completedCaseNamesOf(
  run: CombinationAvailabilityRun | null | undefined,
): ReadonlySet<string> {
  const names = new Set<string>()
  const cases = run?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') return names
  const statuses = run?.statuses
  for (const name of Object.keys(cases)) {
    const status =
      statuses !== null &&
      statuses !== undefined &&
      typeof statuses === 'object' &&
      Object.hasOwn(statuses, name)
        ? statuses[name]
        : undefined
    if (status === undefined || status === 'finished') names.add(name)
  }
  return names
}

/** 根据 outcome.kind 判断单个工况是否支持按指定组合类型参与合成。 */
function outcomeCompatibleWithCombinationKind(
  outcome: unknown,
  combinationKind: string | undefined,
): boolean {
  if (combinationKind === 'srss') return false
  if (outcome === null || outcome === undefined || typeof outcome !== 'object') return true
  const kind = (outcome as { readonly kind?: unknown }).kind
  if (typeof kind !== 'string') return true
  if (kind === 'modal' || kind === 'buckling' || kind === 'time-history') return false
  if (kind === 'response-spectrum') {
    return combinationKind === undefined || combinationKind === 'linear-add'
  }
  if (kind === 'nonlinear' || kind === 'p-delta' || kind === 'arc-length') {
    return combinationKind !== 'linear-add'
  }
  return true
}

/** 一条组合引用的所有工况是否都已有可用结果（且组合类型与工况类型兼容）。 */
export function combinationIsAvailable(
  combination: Pick<DocumentLoadCombination, 'name' | 'factors'> & {
    readonly kind?: DocumentLoadCombination['kind']
  } | null | undefined,
  run: CombinationAvailabilityRun | null | undefined,
): boolean {
  const names = combinationCaseNamesOf(combination)
  if (names === undefined || names.length === 0) return false
  const finished = completedCaseNamesOf(run)
  const cases = run?.cases
  return names.every((name) => {
    if (!finished.has(name)) return false
    const outcome =
      cases !== null && cases !== undefined && typeof cases === 'object' && Object.hasOwn(cases, name)
        ? cases[name]
        : undefined
    return outcomeCompatibleWithCombinationKind(outcome, combination?.kind)
  })
}

/**
 * 文档声明顺序的可用组合名。
 *
 * 运行结果完全没有工况明细时（`cases` / `statuses` 都为空，典型是旧宿主或
 * 只带组合结果的测试替身）无法按依赖判断，保留全部文档组合；一旦有工况明细，
 * 就严格只留“引用工况全部完成且类型可合成”的组合。
 */
export function availableCombinationNames(
  combinations: readonly (Pick<DocumentLoadCombination, 'name' | 'factors'> & {
    readonly kind?: DocumentLoadCombination['kind']
  })[] | null | undefined,
  run: CombinationAvailabilityRun | null | undefined,
): readonly string[] {
  const list = Array.isArray(combinations) ? combinations : []
  const cases = run?.cases
  const statuses = run?.statuses
  const hasCaseData =
    (cases !== null && cases !== undefined && typeof cases === 'object' && Object.keys(cases).length > 0) ||
    (statuses !== null &&
      statuses !== undefined &&
      typeof statuses === 'object' &&
      Object.keys(statuses).length > 0)
  if (!hasCaseData) return list.map((combination) => combination.name)
  const finished = completedCaseNamesOf(run)
  return list
    .filter((combination) => {
      const names = combinationCaseNamesOf(combination)
      if (names === undefined || names.length === 0) return false
      return names.every((name) => {
        if (!finished.has(name)) return false
        const outcome =
          cases !== null &&
          cases !== undefined &&
          typeof cases === 'object' &&
          Object.hasOwn(cases, name)
            ? cases[name]
            : undefined
        return outcomeCompatibleWithCombinationKind(outcome, combination.kind)
      })
    })
    .map((combination) => combination.name)
}
