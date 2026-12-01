/**
 * **测试专用**：把 v4 的判别联合结果投影成"按工况名索引的静力结果 + 顶层
 * modal / buckling / …"的旧式视图，供既有数值回归测试原样读取。
 *
 * ## 它做什么、**不**做什么
 *
 * - 只做**结果形状**的投影：`SolveResult.cases`（`CaseOutcome` 判别联合）与
 *   `SolveResult.combinations` → `LegacySolveResult.cases`（`CaseResult` 表）；
 *   没有静力结果的工况（模态 / 屈曲 / 时程 / 反应谱 / 阶段）只进各自的顶层槽。
 * - **不构造、也不推断任何工况 spec**：工况必须由测试自己写成
 *   `{ name, type, spec, … }` 的显式字面量，求解入口是生产入口
 *   （`solver.solve` / `solver.solveCase` / `solver.solveStaged`）。
 *   ADR-0024 §3 记录的"启发式合成 spec"适配层已随本任务删除。
 *
 * ## 为什么还保留这层投影
 *
 * 这些数值测试的断言逐条对应内核数值（端力 12 元组、频率、积分步长……）。
 * 迁移只改"工况怎么构造"，不改"钉住什么"；保留一份纯投影能让断言行逐字不变，
 * 从而让 `git diff` 里"数值期望没有被改动"是可机械核对的。
 */
import type { CaseOutcome, CaseResult, SolveResult } from '@building-in-one/bio-struct-analysis'
import { firstOutcomeOfKind, staticResultOf } from '@building-in-one/bio-struct-analysis'

/** 旧式结果视图（测试断言按它读）。 */
export interface LegacySolveResult {
  readonly cases: Readonly<Record<string, CaseResult>>
  readonly modal?: NonNullable<Extract<CaseOutcome, { kind: 'modal' }>['modal']>
  readonly buckling?: NonNullable<Extract<CaseOutcome, { kind: 'buckling' }>['buckling']>
  readonly timeHistory?: NonNullable<Extract<CaseOutcome, { kind: 'time-history' }>['timeHistory']>
  readonly responseSpectrum?: NonNullable<
    Extract<CaseOutcome, { kind: 'response-spectrum' }>['responseSpectrum']
  >
  readonly nonlinear?: NonNullable<Extract<CaseOutcome, { kind: 'nonlinear' }>['nonlinear']>
  readonly pDelta?: NonNullable<Extract<CaseOutcome, { kind: 'p-delta' }>['pDelta']>
  readonly arcLength?: NonNullable<Extract<CaseOutcome, { kind: 'arc-length' }>['arcLength']>
  readonly provenance: SolveResult['provenance']
}

/** 新结果 → 旧式结果视图（纯投影；不触碰工况 spec）。 */
export function toLegacyResult(result: SolveResult): LegacySolveResult {
  const cases: Record<string, CaseResult> = {}
  // 用 defineProperty 写自有键：工况名可能恰好是 `__proto__`（用户可写），
  // `cases[name] = ...` 会改原型而不是加键，结果表看起来"少了这条工况"。
  const setOwn = (name: string, value: CaseResult): void => {
    Object.defineProperty(cases, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  for (const [name, outcome] of Object.entries(result.cases)) {
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) setOwn(name, staticResult)
  }
  // v4 把组合结果拆到 `combinations`；旧式视图（以及这些数值回归测试）按
  // "工况名可索引的 CaseResult"读，合并回来才是等价投影。
  for (const [name, combination] of Object.entries(result.combinations)) {
    setOwn(name, combination)
  }
  return {
    cases,
    ...(firstOutcomeOfKind(result, 'modal') === undefined
      ? {}
      : { modal: firstOutcomeOfKind(result, 'modal')!.modal }),
    ...(firstOutcomeOfKind(result, 'buckling') === undefined
      ? {}
      : { buckling: firstOutcomeOfKind(result, 'buckling')!.buckling }),
    ...(firstOutcomeOfKind(result, 'time-history') === undefined
      ? {}
      : { timeHistory: firstOutcomeOfKind(result, 'time-history')!.timeHistory }),
    ...(firstOutcomeOfKind(result, 'response-spectrum') === undefined
      ? {}
      : { responseSpectrum: firstOutcomeOfKind(result, 'response-spectrum')!.responseSpectrum }),
    ...(firstOutcomeOfKind(result, 'nonlinear') === undefined
      ? {}
      : { nonlinear: firstOutcomeOfKind(result, 'nonlinear')!.nonlinear }),
    ...(firstOutcomeOfKind(result, 'p-delta') === undefined
      ? {}
      : { pDelta: firstOutcomeOfKind(result, 'p-delta')!.pDelta }),
    ...(firstOutcomeOfKind(result, 'arc-length') === undefined
      ? {}
      : { arcLength: firstOutcomeOfKind(result, 'arc-length')!.arcLength }),
    provenance: result.provenance,
  }
}
