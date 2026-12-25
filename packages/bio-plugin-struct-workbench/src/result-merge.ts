/**
 * 两次求解结果的**合并规则**（B-03）。
 *
 * 局部求解（`run({ caseName })` / 外部 worker 回传的局部结果）会天然只带本次
 * 算出的工况，而同一 `inputHash` 下先前算好的其它工况仍然有效。磁盘结果缓存
 * （`bio-demo-web/src/result-store.ts`）早就在合并，内存里的 `adoptRun` 却直接
 * 覆盖 `#lastRun`，于是"磁盘上有、界面里没了"。
 *
 * 把规则下沉到工作台包：内存与磁盘必须回答同一个问题——"同一份输入下，这次
 * 没算的工况该保留还是该丢掉"。规则只有一份，才不会在一边修好、另一边继续错。
 *
 * 合并语义（与磁盘缓存完全一致）：
 *  - `inputHash` 不同 → 拒绝合并，直接返回新结果（不同输入的结果混在一起，
 *    会让"这份结果对应哪份模型"无法判定，比丢一份旧结果危险）；
 *  - `cases` / `combinations` / `statuses` / `problems` 四张按名字索引的表做并集，
 *    同名以新结果为准；
 *  - 新结果把某工况标成 `not-run`（这次没跑）且没有产出它的结果时，保留旧的
 *    `finished` 状态——否则一次单工况求解会把其余已算工况显示成"未运行"；
 *  - 新结果把某工况标成**真正失败**（`could-not-start` / `not-finished` 等）时，
 *    旧的同工况 case 结果与旧组合结果都不再可信：丢弃旧 case，并丢弃旧
 *    combinations（合并时不知道每条组合引用了哪些工况，宁可交给 recompute
 *    按来源状态重建，也不能留下引用了失败工况的旧数值）；
 *  - 合并范围**超过本次 `caseName`**（结果里出现了本批次之外的 case / 组合 /
 *    状态；问题清单不参与这个判断——旧失败 problem 可能在重跑成功后才清理，
 *    不能因此把"只解了屈曲参考工况"的 `caseName` 清掉）时清空 `caseName`；
 *    否则界面会把"A+B 的合并结果"说成"只解了最后一批 B"；
 *  - 顶层字段（`solverId` / `elapsedMs` / `ranAt` / `skippedCombinations` /
 *    `warnings` / provenance）取**新**结果：它们描述"最近一次求解"；`caseName`
 *    按上面规则保留或清空。
 */

import type { AnalysisRun } from './services.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** `run` 的最小形状检查：畸形数据不参与合并。 */
function isRunLike(value: unknown): value is AnalysisRun {
  if (!isRecord(value)) return false
  if (typeof value['inputHash'] !== 'string' || value['inputHash'] === '') return false
  return isRecord(value['result'])
}

/**
 * 同名键并集：先放旧值、再放新值（新结果覆盖同名）。
 *
 * 用 `Object.create(null)` 避免工况名 `__proto__` / `constructor` 触发原型链
 * 行为（工况名来自用户文档，不可信）。
 */
function unionByName<T>(previous: unknown, next: Readonly<Record<string, T>>): Record<string, T> {
  const merged = Object.create(null) as Record<string, T>
  if (isRecord(previous)) {
    for (const [name, value] of Object.entries(previous)) {
      merged[name] = value as T
    }
  }
  for (const [name, value] of Object.entries(next)) merged[name] = value
  return merged
}

/** `mergeRunsDetailed` 的结果：合并后的 run + 本批被替换 / 失效的工况名。 */
export interface MergeRunsResult {
  readonly run: AnalysisRun
  /**
   * 本批**来源发生变化**的工况名（新结果里产出了 case 的工况 + 本批真正失败的
   * 工况）。调用方据此只重算受影响的已有组合，避免每次批量求解都全量合成。
   */
  readonly changedCases: readonly string[]
}

/**
 * 合并两次求解：只合四张按名字索引的表，顶层字段取新结果。
 *
 * 见文件头。`inputHash` 不同时直接返回新结果，不做任何跨输入混合。
 */
export function mergeRuns(previous: AnalysisRun, next: AnalysisRun): AnalysisRun {
  return mergeRunsDetailed(previous, next).run
}

/**
 * 清理已被成功工况或已补算组合修复的历史 `problems`（ADR-0079 A-17）。
 *
 * 内存侧由 `recomputeRunCombinations` 负责清理，但磁盘落盘（`saveRunFragment`）
 * 直接对磁盘旧文件与新结果做 `mergeRuns`，若不清理会导致重启恢复后旧失败记录
 * 与 `combination-skipped` “复活”。
 */
export function pruneResolvedProblems(run: AnalysisRun): AnalysisRun {
  const problems = run.result.problems
  if (!isRecord(problems)) return run
  const statuses = isRecord(run.result.statuses) ? run.result.statuses : {}
  const combinations = isRecord(run.result.combinations) ? run.result.combinations : {}
  let changed = false
  const nextProblems = Object.create(null) as Record<string, (typeof problems)[string]>
  for (const [name, problem] of Object.entries(problems)) {
    if (statuses[name] === 'finished' && problem.code !== 'combination-skipped') {
      changed = true
      continue
    }
    if (Object.hasOwn(combinations, name) && problem.code === 'combination-skipped') {
      changed = true
      continue
    }
    nextProblems[name] = problem
  }
  if (!changed) return run
  return {
    ...run,
    result: {
      ...run.result,
      problems: nextProblems,
    },
  }
}

/** 详细合并的选项。 */
export interface MergeRunsDetailedOptions {
  /**
   * 出现真正失败时，是否保留旧组合交给调用方按来源状态移除。
   *
   * 纯合并（磁盘结果缓存）不知道组合引用了谁，失败时只能把旧组合整体丢掉；
   * 编排层（adoptRun / run 缓存）有 IR，能把失败工况交给增量 recompute 精确
   * 移除受影响的组合，其余组合不必重算、也不应被丢弃。
   */
  readonly keepUnchangedCombinationsOnFailure?: boolean
}

/** 合并的详细版本：同时回答"本批哪些工况来源变了"（增量组合重算用）。 */
export function mergeRunsDetailed(
  previous: AnalysisRun,
  next: AnalysisRun,
  options: MergeRunsDetailedOptions = {},
): MergeRunsResult {
  if (!isRunLike(previous) || !isRunLike(next)) return { run: next, changedCases: [] }
  if (previous.inputHash !== next.inputHash) return { run: next, changedCases: [] }
  const previousResult: Record<string, unknown> = isRecord(previous.result) ? previous.result : {}
  const nextCases = next.result.cases ?? {}
  const nextCombinations = next.result.combinations ?? {}
  const nextStatuses = next.result.statuses ?? {}
  const nextProblems = next.result.problems ?? {}
  const statuses = unionByName(previousResult['statuses'], nextStatuses)

  // 真正失败（不是 not-run）的工况：旧结果不能继续冒充"能用的数"。
  const failedNames = new Set(
    Object.entries(nextStatuses)
      .filter(([, status]) => status !== 'finished' && status !== 'not-run')
      .map(([name]) => name),
  )
  const previousCases = Object.create(null) as Record<string, unknown>
  if (isRecord(previousResult['cases'])) {
    for (const [name, value] of Object.entries(previousResult['cases'])) {
      if (!failedNames.has(name)) previousCases[name] = value
    }
  }
  // 组合的引用关系只有 IR 知道；出现真正失败时丢掉全部旧组合，由 recompute
  // 按当前工况状态重建（它会把不依赖失败工况、来源已完成的组合补回来）。
  const previousCombinations =
    (failedNames.size === 0 || options.keepUnchangedCombinationsOnFailure === true) &&
    isRecord(previousResult['combinations'])
      ? previousResult['combinations']
      : {}

  // 部分工况求解的 statuses 里，**没跑**的工况会被标成 `not-run`；
  // 直接按"新覆盖旧"会让保留下来的旧结果在界面上变成"未运行"。
  // 判据不是"状态名相同"，而是"这次结果到底有没有产出它"：新结果的
  // cases/combinations 里没有该名字、且新状态只是 `not-run`，就保留旧状态。
  // 保留的不只是 `finished`：上一轮真正失败（could-not-start / not-finished）
  // 的工况这次没跑，也不能被 `not-run` 抹掉，否则 failedCases 变 0 而旧的
  // problem 还在（问题记录与状态表自相矛盾）。
  const previousStatuses = isRecord(previousResult['statuses']) ? previousResult['statuses'] : {}
  for (const [name, previousStatus] of Object.entries(previousStatuses)) {
    if (previousStatus === 'not-run') continue
    if (statuses[name] !== 'not-run') continue
    if (Object.hasOwn(nextCases, name) || Object.hasOwn(nextCombinations, name)) continue
    // 断言说明：previousStatus 来自我们自己写出的结果（状态表值），已排
    // 'not-run'；与 next.result.statuses 的 CaseStatus 同域。
    statuses[name] = previousStatus as (typeof statuses)[string]
  }

  const mergedCases = unionByName(previousCases, nextCases)
  const mergedCombinations = unionByName(previousCombinations, nextCombinations)
  const mergedProblems = unionByName(previousResult['problems'], nextProblems)
  const merged: AnalysisRun = {
    ...next,
    result: {
      ...next.result,
      cases: mergedCases,
      combinations: mergedCombinations,
      statuses,
      problems: mergedProblems,
    },
  }
  // 本批被替换的工况：出现了新 case，或本批真正失败（旧组合被丢弃 / 需要移除）。
  const changedCases = new Set<string>([
    ...Object.keys(nextCases),
    ...failedNames,
  ])
  const finalRun =
    next.caseName === undefined
      ? merged
      : hasExtraKeys(mergedCases, nextCases) ||
          hasExtraKeys(mergedCombinations, nextCombinations) ||
          hasExtraKeys(statuses, nextStatuses)
        ? withoutCaseName(merged)
        : merged
  return { run: finalRun, changedCases: [...changedCases] }
}

/** `merged` 是否含有 `next` 里没有的键（合并范围超出本批次）。 */
function hasExtraKeys(
  merged: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
): boolean {
  return Object.keys(merged).some((name) => !Object.hasOwn(next, name))
}

/** 去掉顶层 `caseName`（合并后已不是"只解了这一条工况"）。 */
function withoutCaseName(run: AnalysisRun): AnalysisRun {
  const copy: Record<string, unknown> = { ...run }
  delete copy['caseName']
  // 断言说明：复制自合法的 AnalysisRun，只删掉了可选字段。
  return copy as unknown as AnalysisRun
}
