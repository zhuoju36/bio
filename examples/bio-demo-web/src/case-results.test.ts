/**
 * `POST /api/struct/case-results` 的测试（删除单条工况结果）。
 *
 * 钉住的决策点：
 *
 *  1. 只接受 `action:'remove'`；`caseName` / `caseNames` 至少给一个；
 *  2. 结果正常时把**服务端返回的状态表**带回去（界面据此立刻重画徽标）；
 *  3. 服务的拒绝（没有结果 / 已过期 / 工况没有结果）翻成可操作的 `{ code, message, field }`；
 *  4. 这不是文档编辑：端点不调 `edit()`、不改文档（服务替身只暴露
 *     `deleteCaseResults`，请求里根本没有文档）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CaseStatus } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { caseResultsRequest } from './case-results.ts'

/** 造一个只有状态表有意义的 AnalysisRun（本端点只读 statuses）。 */
function runWith(statuses: Readonly<Record<string, CaseStatus>>): AnalysisRun {
  return {
    solverId: 'fake',
    inputHash: 'fake-hash',
    dofs: 6,
    derivedFingerprint: 'test/v1',
    result: {
      cases: {},
      combinations: {},
      statuses,
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '0.0.0-test',
        inputHash: 'fake-hash',
        elementTypes: [],
        timestamp: new Date(0).toISOString(),
      },
    },
    elapsedMs: 0,
    ranAt: new Date(0).toISOString(),
  }
}

/** 只实现 `deleteCaseResults` 的替身：本端点不该碰别的服务方法。 */
function fakeService(
  statuses: Readonly<Record<string, CaseStatus>>,
  overrides: { deleteCaseResults?: (caseNames: readonly string[]) => AnalysisRun } = {},
) {
  const calls: string[][] = []
  return {
    calls,
    deleteCaseResults(caseNames: readonly string[]): AnalysisRun {
      calls.push([...caseNames])
      if (typeof overrides.deleteCaseResults === 'function') {
        return overrides.deleteCaseResults(caseNames)
      }
      const nextStatuses: Record<string, CaseStatus> = { ...statuses }
      for (const name of caseNames) nextStatuses[name] = 'not-run'
      return runWith(nextStatuses)
    },
  }
}

test('删除结果：单条 caseName → 调服务并回传状态表', () => {
  const service = fakeService({ 恒载: 'finished', 风载: 'finished' })
  const result = caseResultsRequest(service, { action: 'remove', caseName: '恒载' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.caseNames, ['恒载'])
  assert.equal(result.statuses['恒载'], 'not-run')
  assert.deepEqual(service.calls, [['恒载']])
})

test('删除结果：批量 caseNames 去重后交给服务', () => {
  const service = fakeService({ 恒载: 'finished', 风载: 'finished' })
  const result = caseResultsRequest(service, {
    action: 'remove',
    caseNames: ['恒载', '恒载', '风载'],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(service.calls, [['恒载', '恒载', '风载']])
})

test('删除结果：缺 caseName / caseNames 混入非字符串 → 400 字段定位', () => {
  const service = fakeService({})
  const missing = caseResultsRequest(service, { action: 'remove' })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.error.code, 'case-name-missing')
    assert.equal(missing.error.field, 'caseName')
  }
  const bad = caseResultsRequest(service, { action: 'remove', caseNames: ['恒载', 3] })
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.equal(bad.error.code, 'invalid-case-names')
    assert.equal(bad.error.field, 'caseNames[1]')
  }
  const badAction = caseResultsRequest(service, { action: 'add', caseName: '恒载' })
  assert.equal(badAction.ok, false)
  if (!badAction.ok) assert.equal(badAction.error.field, 'action')
  assert.deepEqual(service.calls, [], '请求不合法时一次服务调用都不发')
})

test('删除结果：服务拒绝（没有结果 / 已过期）翻成可操作错误', () => {
  const missing = fakeService(
    {},
    {
      deleteCaseResults: () => {
        throw new Error('工况 "恒载"（状态 not-run）当前没有结果可删除：只有已完成的工况才有结果。')
      },
    },
  )
  const first = caseResultsRequest(missing, { action: 'remove', caseName: '恒载' })
  assert.equal(first.ok, false)
  if (!first.ok) {
    assert.equal(first.error.code, 'case-result-missing')
    assert.match(first.error.message, /没有结果可删除/)
  }

  const stale = fakeService(
    {},
    {
      deleteCaseResults: () => {
        throw new Error('结果已过期（当前文档派生出的 inputHash 与它不一致），不能删除单条工况结果。')
      },
    },
  )
  const second = caseResultsRequest(stale, { action: 'remove', caseName: '恒载' })
  assert.equal(second.ok, false)
  if (!second.ok) {
    assert.equal(second.error.code, 'result-stale')
    assert.equal(second.error.field, 'result')
  }
})
