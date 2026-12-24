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
