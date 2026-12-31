import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  availableCombinationNames,
  combinationCaseNamesOf,
  combinationIsAvailable,
  completedCaseNamesOf,
} from './combination-availability.ts'
import type { CombinationAvailabilityRun } from './combination-availability.ts'

function runOf(
  cases: readonly string[],
  statuses: Readonly<Record<string, string>> | undefined,
): CombinationAvailabilityRun {
  const caseRecord = Object.fromEntries(cases.map((name) => [name, { kind: 'static' }]))
  return {
    cases: caseRecord,
    ...(statuses === undefined ? {} : { statuses }),
  } as unknown as CombinationAvailabilityRun
}

function combination(name: string, factors: Readonly<Record<string, number>> | undefined) {
  return { name, ...(factors === undefined ? {} : { factors }) } as never
}

test('completedCaseNamesOf：状态 finished 且结果存在才算完成；无状态表按结果判定', () => {
  const withStatuses = runOf(['恒载', '风载'], { 恒载: 'finished', 风载: 'not-run' })
  assert.deepEqual([...completedCaseNamesOf(withStatuses)], ['恒载'])

  const noStatuses = runOf(['恒载', '风载'], undefined)
  assert.deepEqual([...completedCaseNamesOf(noStatuses)], ['恒载', '风载'])

  // 状态表说 finished、cases 却没有结果：不能当成可用工况。
  const missingOutcome = {
    cases: {},
    statuses: { 恒载: 'finished' },
  } as unknown as CombinationAvailabilityRun
  assert.deepEqual([...completedCaseNamesOf(missingOutcome)], [])
})

test('combinationIsAvailable：依赖工况全部完成才可用', () => {
  const run = runOf(['恒载', '风载'], { 恒载: 'finished', 风载: 'could-not-start' })
  assert.equal(combinationIsAvailable(combination('基本组合', { 恒载: 1.2, 风载: 1.4 }), run), false)
  assert.equal(combinationIsAvailable(combination('恒载组合', { 恒载: 1 }), run), true)
  assert.equal(combinationIsAvailable(combination('无分项组合', {}), run), false)
  assert.equal(combinationIsAvailable(combination('缺分项字段', undefined), run), false)
})

test('combinationCaseNamesOf：畸形 factors 安全返回 undefined', () => {
  assert.deepEqual(combinationCaseNamesOf(combination('A', { 恒载: 1 })), ['恒载'])
  assert.deepEqual(combinationCaseNamesOf(combination('B', {})), [])
  assert.equal(combinationCaseNamesOf(combination('C', undefined)), undefined)
  assert.equal(combinationCaseNamesOf({ name: 'D', factors: [] } as never), undefined)
})

test('availableCombinationNames：按文档顺序过滤掉依赖工况未运行的组合', () => {
  const combinations = [
    combination('基本组合', { 恒载: 1.2, 风载: 1.4 }),
    combination('恒载组合', { 恒载: 1 }),
    combination('风载组合', { 风载: 1 }),
    combination('空组合', {}),
  ]
  const run = runOf(['恒载', '风载'], { 恒载: 'finished', 风载: 'not-run' })
  assert.deepEqual(availableCombinationNames(combinations, run), ['恒载组合'])
})

test('availableCombinationNames：运行结果完全没有工况明细时保留全部文档组合', () => {
  const combinations = [
    combination('C1', { L1: 1 }),
    combination('C2', { L1: 1, RSA1: 1 }),
  ]
  assert.deepEqual(availableCombinationNames(combinations, undefined), ['C1', 'C2'])
  assert.deepEqual(
    availableCombinationNames(combinations, runOf([], {})),
    ['C1', 'C2'],
    '旧宿主只带组合结果、没有工况明细时不擅自清空',
  )
})

test('availableCombinationNames：有状态表但没有 cases 结果时不把状态 finished 当可用', () => {
  const combinations = [combination('C1', { L1: 1 })]
  const run = {
    cases: {},
    statuses: { L1: 'finished' },
  } as unknown as CombinationAvailabilityRun
  assert.deepEqual(availableCombinationNames(combinations, run), [])
})
