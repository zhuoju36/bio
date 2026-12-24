/**
 * 内存 adoptRun 与磁盘结果缓存共用的合并规则（B-03）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  AnalysisModel,
  CaseOutcome,
  CaseStatus,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import type { AnalysisRun } from './services.ts'
import { recomputeRunCombinations } from './result-combinations.ts'
import { mergeRuns, mergeRunsDetailed, pruneResolvedProblems } from './result-merge.ts'
import { summarizeRun } from './run-summary.ts'

function run(
  inputHash: string,
  cases: Record<string, CaseOutcome>,
  overrides: Partial<Omit<SolveResult, 'provenance'>> = {},
  elapsedMs = 42,
): AnalysisRun {
  const statuses: Record<string, CaseStatus> = {}
  for (const name of Object.keys(cases)) statuses[name] = 'finished'
  return {
    solverId: 'test-solver',
    inputHash,
    dofs: 3,
    derivedFingerprint: 'test/v1',
    result: {
      cases,
      combinations: {},
      statuses,
      problems: {},
      provenance: {
        solverId: 'test-solver',
        solverVersion: '1.0.0',
        inputHash,
        elementTypes: ['frame3d'],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      ...overrides,
    },
    elapsedMs,
    ranAt: '2026-01-01T00:00:01.000Z',
  }
}

const staticCase = (value: number): CaseOutcome => ({
  kind: 'static',
  result: { displacements: new Float64Array([value]) },
})

test('mergeRuns：inputHash 不同直接返回新结果，不混合两份输入', () => {
  const previous = run('aaaa', { 恒载: staticCase(1) })
  const next = run('bbbb', { 活载: staticCase(2) })
  const merged = mergeRuns(previous, next)
  assert.equal(merged.inputHash, 'bbbb')
  assert.deepEqual(Object.keys(merged.result.cases), ['活载'])
})

test('mergeRuns：同 inputHash 保留旧工况、同名覆盖、not-run 不抹掉旧 finished', () => {
  const previous = run('same', { 恒载: staticCase(1), 活载: staticCase(2) })
  const next = run(
    'same',
    { 恒载: staticCase(9) },
    {
      combinations: {},
      statuses: { 恒载: 'finished', 活载: 'not-run' },
      problems: {},
    },
    7,
  )
  const merged = mergeRuns(previous, next)
  assert.deepEqual(Object.keys(merged.result.cases).sort(), ['恒载', '活载'])
  assert.equal(merged.result.statuses['恒载'], 'finished')
  assert.equal(merged.result.statuses['活载'], 'finished', '本次没跑的工况保留旧 finished')
  assert.equal(merged.result.statuses['恒载'], 'finished')
  assert.equal(merged.elapsedMs, 7, '顶层字段描述最近一次求解，取新结果')
  // 同名覆盖：恒载用新值 9。
  const heng = merged.result.cases['恒载']
  assert.ok(heng?.kind === 'static')
  if (heng?.kind === 'static') assert.deepEqual([...(heng.result.displacements ?? [])], [9])
})

test('mergeRuns：新结果真正失败（could-not-start）不被旧 finished 掩盖', () => {
  const previous = run('same', { 恒载: staticCase(1) })
  const next = run(
    'same',
    {},
    {
      statuses: { 恒载: 'could-not-start' },
      problems: {
        恒载: { status: 'could-not-start', code: 'predecessor-not-finished', message: '前置未完成' },
      },
    },
  )
  const merged = mergeRuns(previous, next)
  assert.equal(merged.result.statuses['恒载'], 'could-not-start')
  assert.equal(merged.result.problems['恒载']?.code, 'predecessor-not-finished')
})

test('mergeRuns：合并范围超过本次 caseName 时清空 caseName；只合并本批次时保留', () => {
  const previous = run('same', { 恒载: staticCase(1) }, {
    combinations: { 恒载组合: { displacements: new Float64Array([1]) } },
    statuses: { 恒载: 'finished' },
  })
  const next = run('same', { 风载: staticCase(2) }, {
    statuses: { 风载: 'finished', 恒载: 'not-run' },
  })
  const merged = mergeRuns(previous, { ...next, caseName: '风载' })
  assert.equal(merged.caseName, undefined, '合并结果含 A+B，不能再称"只解了风载"')
  assert.deepEqual(Object.keys(merged.result.cases).sort(), ['恒载', '风载'])
  assert.deepEqual(Object.keys(merged.result.combinations), ['恒载组合'])

  // 只保留本批次能覆盖的内容时 caseName 保留。
  const same = mergeRuns(run('same', { 风载: staticCase(2) }), { ...next, caseName: '风载' })
  assert.equal(same.caseName, '风载')
})

test('mergeRuns：旧成功 + 新失败 → 丢弃旧 case 与旧组合，状态保留失败', () => {
  const previous = run('same', { 恒载: staticCase(1) }, {
    combinations: { 恒载组合: { displacements: new Float64Array([1]) } },
    statuses: { 恒载: 'finished' },
  })
  const next = run('same', {}, {
    statuses: { 恒载: 'not-finished' },
    problems: { 恒载: { status: 'not-finished', code: 'solve-failed', message: '求解失败' } },
  })
  const merged = mergeRuns(previous, next)
  assert.deepEqual(Object.keys(merged.result.cases), [], '失败的工况不能保留旧数值')
  assert.deepEqual(Object.keys(merged.result.combinations), [], '旧组合不再可信（交给 recompute 重建）')
  assert.equal(merged.result.statuses['恒载'], 'not-finished')
  assert.equal(merged.result.problems['恒载']?.code, 'solve-failed')
})


test('mergeRuns：旧失败状态不被后续 not-run 抹掉，problem 保留且 failedCases 正确', () => {
  const previous = run('same', {}, {
    statuses: { 恒载: 'not-finished' },
    problems: { 恒载: { status: 'not-finished', code: 'solve-failed', message: '上一轮失败' } },
  })
  const next = run('same', { 风载: staticCase(2) }, {
    statuses: { 恒载: 'not-run', 风载: 'finished' },
  })
  const merged = mergeRuns(previous, next)
  assert.equal(merged.result.statuses['恒载'], 'not-finished', '没跑的旧失败不能被 not-run 覆盖')
  assert.equal(merged.result.problems['恒载']?.code, 'solve-failed')
  // 断言说明：summarizeRun 只读 model.cases 与 run 的状态表；这里只构造 cases 一项。
  const model = { cases: [{ name: '恒载' }], combinations: [] } as unknown as AnalysisModel
  const summary = summarizeRun(merged, model)
  assert.equal(summary.failedCases, 1)
  assert.equal(summary.notRunCases, 0, '旧失败仍在，不能算成"没跑"')
})

test('caseName：旧 problem 不参与 coverage；单工况成功重跑后 caseName 保留（buckling 参考工况不变）', () => {
  const previous = run('same', {}, {
    statuses: { 恒载: 'not-finished' },
    problems: { 恒载: { status: 'not-finished', code: 'solve-failed', message: '上一轮失败' } },
  })
  const next = {
    ...run('same', { 恒载: staticCase(1) }, { statuses: { 恒载: 'finished' }, problems: {} }),
    analysisType: 'buckling' as const,
    caseName: '恒载',
  }
  const merged = mergeRuns(previous, next)
  assert.equal(merged.caseName, '恒载', '旧 problem 不能让 caseName 被误清')
  assert.equal(merged.analysisType, 'buckling')
  assert.equal(merged.result.problems['恒载']?.code, 'solve-failed', 'problem 留给 recompute 清理')

  // 断言说明：recompute 对非叠加分析只读 combinations（这里空）；
  // 清理 finished 工况的旧 problem 后 caseName 仍保留（屈曲参考工况不被改）。
  const cleaned = recomputeRunCombinations(merged, { combinations: [] } as unknown as AnalysisModel)
  assert.equal(cleaned.run.result.problems['恒载'], undefined)
  assert.equal(cleaned.run.caseName, '恒载')
})

test('mergeRunsDetailed：changedCases 只含本批产出或失败的工况', () => {
  const previous = run('same', { 恒载: staticCase(1) })
  const next = run('same', { 风载: staticCase(2) }, {
    statuses: { 风载: 'finished', 恒载: 'not-run' },
  })
  assert.deepEqual([...mergeRunsDetailed(previous, next).changedCases].sort(), ['风载'])

  const failed = run('same', {}, {
    statuses: { 恒载: 'not-finished' },
    problems: { 恒载: { status: 'not-finished', code: 'solve-failed', message: '失败' } },
  })
  assert.deepEqual(mergeRunsDetailed(previous, failed).changedCases, ['恒载'])
})

test('mergeRunsDetailed(keepUnchangedCombinationsOnFailure)：失败时保留旧组合，交给增量 recompute 精确移除', () => {
  const previous = run('same', { A: staticCase(1), B: staticCase(2) }, {
    combinations: {
      C1: { displacements: new Float64Array([1]) },
      C2: { displacements: new Float64Array([2]) },
    },
    statuses: { A: 'finished', B: 'finished' },
  })
  const next = run('same', {}, {
    statuses: { A: 'not-finished' },
    problems: { A: { status: 'not-finished', code: 'solve-failed', message: '失败' } },
  })
  const detailed = mergeRunsDetailed(previous, next, { keepUnchangedCombinationsOnFailure: true })
  assert.deepEqual(detailed.changedCases, ['A'])
  assert.deepEqual(Object.keys(detailed.run.result.combinations).sort(), ['C1', 'C2'])
  // 断言说明：recompute 只用 combinations 的 name/kind/factors。
  const model = {
    combinations: [
      { name: 'C1', kind: 'linear-add', factors: { A: 1 } },
      { name: 'C2', kind: 'linear-add', factors: { B: 1 } },
    ],
  } as unknown as AnalysisModel
  const result = recomputeRunCombinations(detailed.run, model, { changedCases: detailed.changedCases })
  assert.deepEqual(Object.keys(result.run.result.combinations), ['C2'], '只移除引用失败工况 A 的 C1')
  assert.equal(result.run.result.problems['C2'], undefined, '不受影响的 C2 保持可用')
  assert.equal(result.run.result.problems['C1']?.code, 'combination-skipped')
})

test('ADR-0079 A-17：pruneResolvedProblems 清理 mergeRuns 后已成功工况和已补算组合的旧 problems，防止写盘复活', () => {
  const previous = run('same', {}, {
    statuses: { A: 'not-finished' },
    problems: {
      A: { status: 'not-finished', code: 'solve-failed', message: '首次失败' },
      C1: { status: 'not-run', code: 'combination-skipped', message: '缺工况 A' },
    },
  })
  const next = run(
    'same',
    { A: staticCase(1) },
    {
      combinations: { C1: { displacements: new Float64Array([1]) } },
      statuses: { A: 'finished' },
    },
  )
  const merged = pruneResolvedProblems(mergeRuns(previous, next))
  assert.equal(merged.result.statuses['A'], 'finished')
  assert.equal(merged.result.problems['A'], undefined, '已成功工况的历史失败记录必须清除')
  assert.equal(merged.result.problems['C1'], undefined, '已补算组合的 combination-skipped 必须清除')
})
