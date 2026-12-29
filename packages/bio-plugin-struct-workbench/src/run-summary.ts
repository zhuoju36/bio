/**
 * 求解结果的**完整性口径**（B-07）。
 *
 * `stale` 只回答"结果还对不对应当前模型输入"，不回答"这次求解算完了多少"。
 * 一批工况里大量 `not-finished` / `could-not-start` 的部分失败结果，同样
 * `stale:false`；用户与 AI 都容易把"结果最新"读成"已经算完、可以查组合了"。
 *
 * 本模块把"完整性"显式化：按当前模型声明的工况 / 组合，数出已完成、失败、
 * 未运行与缺失组合，并给出 `complete`。它是纯函数，工作台的 `run()`、外部
 * 结果的 `adoptRun()`、组合补算与 `/api/struct/state` 的 `runSummary` 共用
 * 同一套口径，避免界面、工具与脚本各算各的。
 */

import type { AnalysisModel, CaseStatus } from '@building-in-one/bio-struct-analysis'

import type { AnalysisRun, RunSummary } from './services.ts'
import { combinationsExpectedOf } from './result-combinations.ts'

function ownEntry<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined
}

/**
 * 某条声明工况的有效状态。
 *
 * 旧求解器 / 测试替身可能不返回状态表：有结果就算完成，没有才算未运行。
 * 不把"求解器没返回状态表"误报成失败。
 */
function effectiveStatus(
  name: string,
  statuses: Readonly<Record<string, CaseStatus>>,
  hasOutcome: boolean,
): CaseStatus {
  const status = ownEntry(statuses, name)
  if (status !== undefined) return status
  return hasOutcome ? 'finished' : 'not-run'
}

/** 汇总当前结果相对**模型声明**的完成情况。 */
export function summarizeRun(run: AnalysisRun, model: AnalysisModel): RunSummary {
  const statuses = run.result.statuses ?? {}
  const outcomes = run.result.cases ?? {}
  let solvedCases = 0
  let failedCases = 0
  let notRunCases = 0
  const declaredCases = model.cases ?? []
  for (const loadCase of declaredCases) {
    const name = loadCase.name
    const status = effectiveStatus(name, statuses, ownEntry(outcomes, name) !== undefined)
    if (status === 'finished') solvedCases += 1
    else if (status === 'not-run') notRunCases += 1
    else failedCases += 1
  }

  // 组合只对"按组合叠加"的分析类型有意义；模态 / 时程等本来就不组合，
  // 把它们也算成缺失会让 complete 永远为 false，反而失去告警价值。
  const declaredCombinations = model.combinations ?? []
  let skippedCombinations = 0
  // 按需派生模式（求解只产工况）：组合尚未合成是**正常状态**，不应计入
  // skipped，也不能让求解结果的 complete 永远为 false。完整性只看工况。
  if (run.combinationsDeferred !== true && combinationsExpectedOf(run)) {
    for (const combination of declaredCombinations) {
      if (!Object.hasOwn(run.result.combinations ?? {}, combination.name)) skippedCombinations += 1
    }
  }

  return {
    totalCases: declaredCases.length,
    solvedCases,
    failedCases,
    notRunCases,
    skippedCombinations,
    complete: failedCases === 0 && notRunCases === 0 && skippedCombinations === 0,
  }
}

/**
 * 给结果打上 `complete` / `runSummary` 字段。
 *
 * 每次合并、补算之后重新标注：合并保留了旧批次的结果，完整性只能按**合并后**
 * 的状态重新判断，不能沿用某一次局部求解的结论。
 */
export function annotateRun(run: AnalysisRun, model: AnalysisModel): AnalysisRun {
  const summary = summarizeRun(run, model)
  return { ...run, complete: summary.complete, runSummary: summary }
}
