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
 *  - 顶层字段（`solverId` / `elapsedMs` / `ranAt` / `caseName` /
 *    `skippedCombinations` / `warnings` / provenance）取**新**结果：它们描述
 *    "最近一次求解"，合并会制造一份没有真实出处的混合记录。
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

/**
 * 合并两次求解：只合四张按名字索引的表，顶层字段取新结果。
 *
 * 见文件头。`inputHash` 不同时直接返回新结果，不做任何跨输入混合。
 */
export function mergeRuns(previous: AnalysisRun, next: AnalysisRun): AnalysisRun {
  if (!isRunLike(previous) || !isRunLike(next)) return next
  if (previous.inputHash !== next.inputHash) return next
  const previousResult: Record<string, unknown> = isRecord(previous.result) ? previous.result : {}
  const nextCases = next.result.cases ?? {}
  const nextCombinations = next.result.combinations ?? {}
  const statuses = unionByName(previousResult['statuses'], next.result.statuses ?? {})

  // 部分工况求解的 statuses 里，**没跑**的工况会被标成 `not-run`；
  // 直接按"新覆盖旧"会让保留下来的旧结果在界面上变成"未运行"。
  // 判据不是"状态名相同"，而是"这次结果到底有没有产出它"：新结果的
  // cases/combinations 里没有该名字、且新状态只是 `not-run`，就保留旧的
  // `finished`。真正失败（could-not-start / not-finished）不保留，因为那表达的
  // 是"算过但没成"，必须让用户看到。
  const previousStatuses = isRecord(previousResult['statuses']) ? previousResult['statuses'] : {}
  for (const [name, previousStatus] of Object.entries(previousStatuses)) {
    if (previousStatus !== 'finished') continue
    if (statuses[name] !== 'not-run') continue
    if (Object.hasOwn(nextCases, name) || Object.hasOwn(nextCombinations, name)) continue
    // 断言说明：previousStatus 来自我们自己写出的结果（状态表值），已判等
    // 'finished'；与 next.result.statuses 的 CaseStatus 同域。
    statuses[name] = previousStatus as (typeof statuses)[string]
  }

  return {
    ...next,
    result: {
      ...next.result,
      cases: unionByName(previousResult['cases'], nextCases),
      combinations: unionByName(previousResult['combinations'], nextCombinations),
      statuses,
      problems: unionByName(previousResult['problems'], next.result.problems ?? {}),
    },
  }
}
