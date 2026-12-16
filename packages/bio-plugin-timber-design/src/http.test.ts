import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { handleTimberApi } from './http.ts'
import { TimberDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'

function makeService() {
  return new TimberDesignService({
    analysis: fakeAnalysis(),
    dataDir: mkdtempSync(join(tmpdir(), 'bio-timber-http-')),
  })
}

const emptySearch = new URLSearchParams()

test('HTTP：state / run / query / preferences / report 路由', () => {
  const service = makeService()
  const state = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/state',
    search: emptySearch,
    body: undefined,
  })
  assert.equal(state.status, 200)
  assert.equal((state.json as { ok: boolean }).ok, true)

  // 运行验算只接受 POST。
  const getRun = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/run',
    search: emptySearch,
    body: undefined,
  })
  assert.equal(getRun.status, 405)

  const run = handleTimberApi(service, {
    method: 'POST',
    pathname: '/api/timber/run',
    search: emptySearch,
    body: {},
  })
  assert.equal(run.status, 200)
  const runJson = run.json as { ok: boolean; result: { members: unknown[] }; state: { result: unknown } }
  assert.equal(runJson.ok, true)
  assert.equal(runJson.result.members.length, 2)
  assert.ok(runJson.state.result !== null)

  const query = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/query',
    search: new URLSearchParams({ view: 'governing', limit: '10' }),
    body: undefined,
  })
  assert.equal(query.status, 200)
  const queryJson = query.json as { query: { total: number; rows: unknown[] } }
  assert.equal(queryJson.query.total, 2)
  assert.ok(queryJson.query.rows.length > 0)

  const preference = handleTimberApi(service, {
    method: 'POST',
    pathname: '/api/timber/preferences',
    search: emptySearch,
    body: { gradeGroup: 'B' },
  })
  assert.equal(preference.status, 200)
  const preferenceJson = preference.json as { state: { preferences: { gradeGroup: string } } }
  assert.equal(preferenceJson.state.preferences.gradeGroup, 'B')

  const badPreference = handleTimberApi(service, {
    method: 'POST',
    pathname: '/api/timber/preferences',
    search: emptySearch,
    body: { gradeGroup: 'C' },
  })
  assert.equal(badPreference.status, 400)
  assert.equal((badPreference.json as { ok: boolean }).ok, false)

  // 改首选项后结果过期，重新运行再导出报告。
  assert.equal(
    handleTimberApi(service, { method: 'POST', pathname: '/api/timber/run', search: emptySearch, body: {} }).status,
    200,
  )
  const report = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/report',
    search: new URLSearchParams({ format: 'markdown' }),
    body: undefined,
  })
  assert.equal(report.status, 200)
  assert.match((report.json as { content: string }).content, /GB 50005-2017/)

  const unknown = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/nope',
    search: emptySearch,
    body: undefined,
  })
  assert.equal(unknown.status, 404)
})

test('HTTP：无结果时 report 409/400 可操作错误；run body 校验', () => {
  const service = makeService()
  const noResult = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/result',
    search: emptySearch,
    body: undefined,
  })
  assert.equal(noResult.status, 409)
  const report = handleTimberApi(service, {
    method: 'GET',
    pathname: '/api/timber/report',
    search: new URLSearchParams({ format: 'markdown' }),
    body: undefined,
  })
  assert.equal(report.status, 400)
  assert.match((report.json as { error: { message: string } }).error.message, /没有可导出的验算结果/)

  const badMemberIds = handleTimberApi(service, {
    method: 'POST',
    pathname: '/api/timber/run',
    search: emptySearch,
    body: { memberIds: ['x'] },
  })
  assert.equal(badMemberIds.status, 400)
})
