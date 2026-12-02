/**
 * `/api/steel/*` 纯函数路由单测（不起 HTTP 服务）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { handleSteelApi } from './http.ts'
import { SteelDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'

function withService(run: (service: SteelDesignService) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'bio-steel-http-'))
  try {
    run(new SteelDesignService({ analysis: fakeAnalysis(), dataDir: dir }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const get = (service: SteelDesignService, pathname: string, search = '') =>
  handleSteelApi(service, { method: 'GET', pathname, search: new URLSearchParams(search), body: undefined })
const post = (service: SteelDesignService, pathname: string, body: unknown) =>
  handleSteelApi(service, { method: 'POST', pathname, search: new URLSearchParams(), body })

test('GET /api/steel/state：返回首选项/构件/空结果与 sidecar 状态', () => {
  withService((service) => {
    const response = get(service, '/api/steel/state')
    assert.equal(response.status, 200)
    const json = response.json as any
    assert.equal(json.ok, true)
    assert.equal(json.documentGuid, 'test-steel-doc')
    assert.equal(json.members.length, 2)
    assert.equal(json.analysisReady, true)
    assert.equal(json.result, null)
    assert.equal(json.resultStale, false)
    assert.equal(json.preferences.codeVersion, 'GB 50017-2017')
  })
})

test('POST /api/steel/preferences：保存并读回；非法值 400', () => {
  withService((service) => {
    const ok = post(service, '/api/steel/preferences', { defaultKx: 1.3 })
    assert.equal(ok.status, 200)
    assert.equal((get(service, '/api/steel/state').json as any).preferences.defaultKx, 1.3)
    const bad = post(service, '/api/steel/preferences', { dcLimit: 2 })
    assert.equal(bad.status, 400)
    assert.match((bad.json as any).error.message, /dcLimit/)
  })
})

test('设计组 / 覆盖项 / 构件解析：routes 写路径闭环', () => {
  withService((service) => {
    const group = post(service, '/api/steel/groups', {
      id: 'g1',
      name: '首层柱',
      memberIds: [1],
      overrides: { '1': { Kx: 1.5 } },
    })
    assert.equal(group.status, 200)
    assert.deepEqual((group.json as any).state.groups[0].memberIds, [1])

    const override = post(service, '/api/steel/overrides/set', { memberId: 1, fields: { Cb: 1.2 } })
    assert.equal(override.status, 200)
    const member = get(service, '/api/steel/member', 'memberId=1')
    assert.equal(member.status, 200)
    assert.equal((member.json as any).member.Kx, 1.5)
    assert.equal((member.json as any).member.Cb, 1.2)
    assert.equal((member.json as any).member.sources['Kx'], 'group')
    assert.equal((member.json as any).member.sources['Cb'], 'override')

    const cleared = post(service, '/api/steel/overrides/clear', { memberId: 1, field: 'Cb' })
    assert.equal(cleared.status, 200)
    assert.equal((get(service, '/api/steel/member', 'memberId=1').json as any).member.Cb, 1)

    const deleted = post(service, '/api/steel/groups/delete', { id: 'g1' })
    assert.equal(deleted.status, 200)
    assert.equal((deleted.json as any).state.groups.length, 0)
  })
})

test('POST /api/steel/run：用户触发验算，返回结果与状态；report 三种格式', () => {
  withService((service) => {
    const ran = post(service, '/api/steel/run', {})
    assert.equal(ran.status, 200)
    const ranBody = ran.json as any
    assert.equal(ranBody.ok, true)
    assert.equal(ranBody.result.members.length, 2)
    assert.equal(ranBody.state.analysisReady, true)
    assert.equal(ranBody.state.resultStale, false)
    assert.equal(get(service, '/api/steel/result').status, 200)
    const md = get(service, '/api/steel/report', 'format=markdown')
    assert.equal(md.status, 200)
    const mdBody = md.json as any
    assert.match(mdBody.filename, /\.md$/)
    assert.match(mdBody.content, /GB 50017-2017/)
    assert.equal(get(service, '/api/steel/report', 'format=xlsx').status, 400)
  })
})

test('路由错误：未知路径 404、方法 405、body 畸形 400、不存在的构件 400', () => {
  withService((service) => {
    assert.equal(get(service, '/api/steel/nope').status, 404)
    assert.equal(handleSteelApi(service, { method: 'POST', pathname: '/api/steel/state', search: new URLSearchParams(), body: {} }).status, 405)
    assert.equal(post(service, '/api/steel/groups', 'not-object').status, 400)
    assert.equal(post(service, '/api/steel/overrides/set', { memberId: 999, fields: {} }).status, 400)
    assert.equal(get(service, '/api/steel/member', 'memberId=0').status, 400)
  })
})

test('未运行验算时 /result 与 /report 给 409/400 可操作原因（不是空壳 200）', () => {
  withService((service) => {
    const result = get(service, '/api/steel/result')
    assert.equal(result.status, 409)
    assert.match((result.json as any).error.message, /运行验算/)
    const report = get(service, '/api/steel/report')
    assert.equal(report.status, 400)
    assert.match((report.json as any).error.message, /没有可导出的验算结果/)
  })
})

test('GET /api/steel/query：默认只给筛选元数据；governing/stats 按请求取数', () => {
  withService((service) => {
    // 没验算时也不能 500：resultReady=false，行空，候选值空。
    const before = get(service, '/api/steel/query')
    assert.equal(before.status, 200)
    const empty = (before.json as any).query
    assert.equal(empty.view, 'filters')
    assert.equal(empty.resultReady, false)
    assert.equal(empty.resultStale, false)
    assert.deepEqual(empty.rows, [])
    assert.equal(empty.memberCount, 2)

    post(service, '/api/steel/run', {})
    const filters = (get(service, '/api/steel/query', 'view=filters').json as any).query
    assert.deepEqual(filters.rows, [], 'filters 视图不返回行')
    assert.equal(filters.resultReady, true)
    assert.ok(filters.facets.combinations.includes('C1'))

    const governing = (get(service, '/api/steel/query', 'view=governing&limit=1').json as any).query
    assert.equal(governing.rows.length, 1)
    assert.equal(governing.total, 2)

    const filtered = (
      get(service, '/api/steel/query', 'view=governing&material=Q355&status=pass&q=%E6%9F%B1').json as any
    ).query
    assert.equal(filtered.total, 1, '材料+状态+搜索取交集')
    assert.equal(filtered.rows[0].memberId, 1)

    const stats = (get(service, '/api/steel/query', 'view=stats').json as any).query
    assert.equal(stats.view, 'stats')
    assert.equal(stats.rows.length, 0)
    assert.equal(stats.stats.checkedCount, 2)
    assert.ok(stats.stats.max >= stats.stats.min)

    // 未选构件时「当前选中构件」如实为空，而不是悄悄退回全部。
    const selectedEmpty = (get(service, '/api/steel/query', 'view=governing&scope=selected').json as any).query
    assert.equal(selectedEmpty.total, 0)
    const selected = (
      get(service, '/api/steel/query', 'view=governing&scope=selected&memberIds=2').json as any
    ).query
    assert.equal(selected.total, 1)
    assert.equal(selected.rows[0].memberId, 2)

    const system = (get(service, '/api/steel/query', 'view=system').json as any).query
    assert.ok(Array.isArray(system.notes))
    assert.ok(Array.isArray(system.systemChecks))
  })
})

test('GET /api/steel/detail：一根构件的设计参数 + 计算过程；错误 id 400', () => {
  withService((service) => {
    post(service, '/api/steel/run', {})
    const detail = get(service, '/api/steel/detail', 'memberId=1')
    assert.equal(detail.status, 200)
    const body = (detail.json as any).detail
    assert.equal(body.memberId, 1)
    assert.equal(body.resultReady, true)
    assert.equal(body.member.memberId, 1)
    assert.equal(body.design.memberId, 1)
    assert.ok(body.member.stations.length > 0)
    assert.equal(typeof body.member.stations[0].combinations[0].checks[0].provision, 'string')
    assert.equal(get(service, '/api/steel/detail', 'memberId=0').status, 400)
    assert.equal(get(service, '/api/steel/detail').status, 400)
  })
})
