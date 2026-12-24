/**
 * 内存 adoptRun 与磁盘结果缓存共用的合并规则（B-03）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CaseOutcome, CaseStatus, SolveResult } from '@building-in-one/bio-struct-analysis'

import type { AnalysisRun } from './services.ts'
import { mergeRuns } from './result-merge.ts'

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
