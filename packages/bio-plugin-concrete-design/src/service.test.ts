import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ConcreteDesignService } from './service.ts'
import { ConcreteDesignError, memberSummaries } from './design.ts'
import { emptySidecar } from './sidecar.ts'
import { handleConcreteApi } from './http.ts'
import { fakeAnalysis, testDocument, testRun } from './test-support.ts'
import type { ConcreteSidecar } from './types.ts'

function serviceWith(options: Parameters<typeof fakeAnalysis>[0] = {}): {
  service: ConcreteDesignService
  dir: string
  cleanup: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'bio-concrete-service-'))
  const service = new ConcreteDesignService({
    analysis: fakeAnalysis(options),
    dataDir: dir,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  })
  return { service, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function stateWith(overrides: Partial<ConcreteSidecar> = {}): ConcreteSidecar {
  const base = emptySidecar('test-concrete-doc')
  return { ...base, ...overrides }
}

test('service：snapshot 返回构件清单 + 默认首选项 + 无结果', () => {
  const { service, cleanup } = serviceWith()
  try {
    const snapshot = service.snapshot()
    assert.equal(snapshot.documentGuid, 'test-concrete-doc')
    assert.equal(snapshot.members.length, 2)
    assert.deepEqual(snapshot.combinations, ['C1', 'C2'])
    assert.equal(snapshot.preferences.concreteGrade, 'C30')
    assert.equal(snapshot.analysisReady, true)
    assert.equal(snapshot.result, null)
    assert.equal(snapshot.resultStale, false)
  } finally {
    cleanup()
  }
})

test('service：组合列表只保留依赖工况都有运行结果的组合', () => {
  const run = testRun()
  const { service, cleanup } = serviceWith({
    run: {
      ...run,
      result: { ...run.result, statuses: { L1: 'not-run' } },
    },
  })
  try {
    assert.deepEqual(service.snapshot().combinations, [])
  } finally {
    cleanup()
  }
})

test('service：更新首选项写盘 + 校验失败 400 语义', () => {
  const { service, cleanup } = serviceWith()
  try {
    const mutation = service.updatePreferences({ coverMm: 30, defaultLongitudinalRatio: 1.2 })
    assert.equal(mutation.state.preferences.coverMm, 30)
    assert.match(mutation.path, /concrete-design\/test-concrete-doc\.json$/)
    assert.throws(
      () => service.updatePreferences({ dcLimit: 2 }),
      (error: unknown) => error instanceof ConcreteDesignError && /dcLimit/.test(error.message),
    )
  } finally {
    cleanup()
  }
})

test('service：设计组/覆盖项三层继承与恢复', () => {
  const { service, cleanup } = serviceWith()
  try {
    service.saveGroup({
      id: 'g1',
      name: '首层柱',
      memberIds: [1],
      overrides: { '1': { coverMm: 30, seismicGrade: '二级' } },
    })
    service.setMemberOverride(1, { as: 45, dcLimit: 0.9 })
    const resolved = service.resolveMember(1)
    assert.equal(resolved.coverMm, 30)
    assert.equal(resolved.sources['coverMm'], 'group')
    assert.equal(resolved.asMm, 45)
    assert.equal(resolved.sources['as'], 'override')
    assert.equal(resolved.seismicGrade, '二级')
    service.clearMemberOverrideField(1, 'as')
    const after = service.resolveMember(1)
    assert.equal(after.asMm, 40)
    assert.equal(after.sources['as'], 'preference')
    service.clearMemberOverride(1)
    assert.equal(service.resolveMember(1).sources['coverMm'], 'group')
  } finally {
    cleanup()
  }
})

test('service：run 读求解结果并缓存；换 inputHash 后过期', () => {
  const analysis = fakeAnalysis()
  const dir = mkdtempSync(join(tmpdir(), 'bio-concrete-service-'))
  try {
    const service = new ConcreteDesignService({ analysis, dataDir: dir })
    const result = service.run()
    assert.equal(result.members.length, 2)
    assert.equal(service.result()?.inputHash, 'hash-concrete-1')
    analysis.runValue = testRun('hash-concrete-2')
    assert.equal(service.result(), null)
    const snapshot = service.snapshot()
    assert.equal(snapshot.result, null)
    assert.equal(snapshot.resultStale, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('service：snapshotSummary 只给构件概要，snapshot 仍保留完整站/组合结果', () => {
  const { service, cleanup } = serviceWith()
  try {
    service.run()
    const full = service.snapshot()
    const fullResult = full.result
    assert.ok(fullResult !== null)
    if (fullResult === null) throw new Error('expected a complete design result')
    const firstFullMember = fullResult.members[0]
    assert.ok(firstFullMember !== undefined)
    if (firstFullMember === undefined) throw new Error('expected at least one design member')
    assert.ok(firstFullMember.stations.length > 0)
    const summary = service.snapshotSummary()
    assert.equal(summary.result?.compact, true)
    assert.equal(summary.result?.members[0]?.memberId, fullResult.members[0]?.memberId)
    assert.equal((summary.result?.members[0] as { stations?: unknown }).stations, undefined)
    assert.equal(summary.result?.summary.stationCount, fullResult.summary.stationCount)
    // 状态元数据与完整快照一致。
    assert.equal(summary.documentGuid, full.documentGuid)
    assert.equal(summary.analysisReady, full.analysisReady)
    assert.equal(summary.resultStale, full.resultStale)
  } finally {
    cleanup()
  }
})

test('service：设计参数变化让旧验算结果过期（不只盯 inputHash）', () => {
  const { service, cleanup } = serviceWith()
  try {
    service.run()
    assert.notEqual(service.result(), null)
    service.updatePreferences({ coverMm: 30 })
    assert.equal(service.result(), null)
    const snapshot = service.snapshot()
    assert.equal(snapshot.result, null)
    assert.equal(snapshot.resultStale, true)
    // 重新运行后恢复（参数已经落在新结果里）。
    assert.notEqual(service.run(), null)
    assert.equal(service.snapshot().resultStale, false)
  } finally {
    cleanup()
  }
})

test('service：没有求解结果时 run 抛可操作错误', () => {
  const { service, cleanup } = serviceWith({ run: undefined })
  try {
    assert.equal(service.snapshot().analysisReady, false)
    assert.throws(
      () => service.run(),
      (error: unknown) => error instanceof ConcreteDesignError && /求解/.test(error.message),
    )
  } finally {
    cleanup()
  }
})

test('HTTP：state / preferences / member / run / report 路由', () => {
  const { service, cleanup } = serviceWith()
  try {
    const call = (request: {
      readonly method: string
      readonly pathname: string
      readonly search?: URLSearchParams
      readonly body?: unknown
    }) =>
      handleConcreteApi(service, {
        method: request.method,
        pathname: request.pathname,
        search: request.search ?? new URLSearchParams(),
        body: request.body,
      })
    assert.equal(call({ method: 'GET', pathname: '/api/concrete/state' }).status, 200)
    assert.equal(
      call({ method: 'POST', pathname: '/api/concrete/preferences', body: { coverMm: 30 } }).status,
      200,
    )
    assert.equal(call({ method: 'GET', pathname: '/api/concrete/member', search: new URLSearchParams('memberId=1') }).status, 200)
    assert.equal(call({ method: 'POST', pathname: '/api/concrete/run', body: {} }).status, 200)
    assert.equal(call({ method: 'GET', pathname: '/api/concrete/report', search: new URLSearchParams('format=csv') }).status, 200)
    const nmReport = call({
      method: 'GET',
      pathname: '/api/concrete/report',
      search: new URLSearchParams('format=csv&force=N&length=mm'),
    })
    assert.equal(nmReport.status, 200)
    assert.ok(String((nmReport.json as { content?: string })?.content ?? '').includes('站(mm)'))
    assert.ok(String((nmReport.json as { content?: string })?.content ?? '').includes('N(N)'))
    assert.equal(
      call({ method: 'GET', pathname: '/api/concrete/report', search: new URLSearchParams('format=csv&force=kips') }).status,
      400,
    )
    assert.equal(call({ method: 'GET', pathname: '/api/concrete/nope' }).status, 404)
    assert.equal(call({ method: 'GET', pathname: '/api/concrete/run' }).status, 405)
  } finally {
    cleanup()
  }
})

test('HTTP：非法首选项 400；未运行报告 400', () => {
  const { service, cleanup } = serviceWith()
  try {
    const bad = handleConcreteApi(service, {
      method: 'POST',
      pathname: '/api/concrete/preferences',
      search: new URLSearchParams(),
      body: { dcLimit: 2 },
    })
    assert.equal(bad.status, 400)
    const report = handleConcreteApi(service, {
      method: 'GET',
      pathname: '/api/concrete/report',
      search: new URLSearchParams('format=markdown'),
      body: undefined,
    })
    assert.equal(report.status, 400)
  } finally {
    cleanup()
  }
})

test('memberSummaries：只列 frame 构件，带文档截面/材料名', () => {
  const document = testDocument()
  const state = stateWith()
  const summaries = memberSummaries(document, state)
  assert.equal(summaries.length, 2)
  assert.equal(summaries[0]?.sectionName, '矩形 500×500')
  assert.equal(summaries[0]?.materialName, 'C30')
})
