/**
 * `/api/concrete/*` 纯函数路由单测（不起 HTTP 服务）。
 *
 * 重点是 P333 新增的轻量查询/详情：打开对话框不拉全量结果，筛选/统计按需取。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { handleConcreteApi } from './http.ts'
import { ConcreteDesignService } from './service.ts'
import { fakeAnalysis } from './test-support.ts'

function withService(run: (service: ConcreteDesignService) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'bio-concrete-http-'))
  try {
    run(new ConcreteDesignService({ analysis: fakeAnalysis(), dataDir: dir }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const get = (service: ConcreteDesignService, pathname: string, search = '') =>
  handleConcreteApi(service, { method: 'GET', pathname, search: new URLSearchParams(search), body: undefined })
const post = (service: ConcreteDesignService, pathname: string, body: unknown) =>
  handleConcreteApi(service, { method: 'POST', pathname, search: new URLSearchParams(), body })

test('GET /api/concrete/query：默认只给筛选元数据；查询后才取行', () => {
  withService((service) => {
    const before = get(service, '/api/concrete/query')
    assert.equal(before.status, 200)
    const empty = (before.json as any).query
    assert.equal(empty.view, 'filters')
    assert.equal(empty.resultReady, false)
    assert.deepEqual(empty.rows, [])
    assert.equal(empty.memberCount, 2)

    assert.equal(post(service, '/api/concrete/run', {}).status, 200)
    const filters = (get(service, '/api/concrete/query', 'view=filters').json as any).query
    assert.deepEqual(filters.rows, [])
    assert.ok(filters.facets.combinations.includes('C1'))

    const governing = (get(service, '/api/concrete/query', 'view=governing&limit=1').json as any).query
    assert.equal(governing.rows.length, 1)
    assert.equal(governing.total, 2)

    const filtered = (
      get(service, '/api/concrete/query', 'view=governing&material=C30&status=pass&q=%E6%9F%B1').json as any
    ).query
    assert.equal(filtered.total, 1)
    assert.equal(filtered.rows[0].memberId, 1)

    const stats = (get(service, '/api/concrete/query', 'view=stats').json as any).query
    assert.equal(stats.stats.checkedCount, 2)
    assert.ok(stats.stats.max >= stats.stats.min)

    const selectedEmpty = (get(service, '/api/concrete/query', 'view=governing&scope=selected').json as any).query
    assert.equal(selectedEmpty.total, 0)
    const selected = (
      get(service, '/api/concrete/query', 'view=governing&scope=selected&memberIds=2').json as any
    ).query
    assert.equal(selected.total, 1)

    const system = (get(service, '/api/concrete/query', 'view=system').json as any).query
    assert.ok(Array.isArray(system.notes))
  })
})

test('GET /api/concrete/detail：设计参数 + 站/组合/判据；错误 id 400', () => {
  withService((service) => {
    post(service, '/api/concrete/run', {})
    const detail = get(service, '/api/concrete/detail', 'memberId=1')
    assert.equal(detail.status, 200)
    const body = (detail.json as any).detail
    assert.equal(body.memberId, 1)
    assert.equal(body.resultReady, true)
    assert.equal(body.member.memberId, 1)
    assert.equal(body.design.memberId, 1)
    assert.ok(body.member.stations.length > 0)
    assert.equal(typeof body.member.stations[0].combinations[0].checks[0].provision, 'string')
    assert.equal(get(service, '/api/concrete/detail', 'memberId=0').status, 400)
    assert.equal(get(service, '/api/concrete/detail').status, 400)
  })
})

test('POST /api/concrete/run：默认返回紧凑摘要 + 明细入口；full:true 才给旧全量', () => {
  withService((service) => {
    const compact = post(service, '/api/concrete/run', {})
    assert.equal(compact.status, 200)
    const body = compact.json as any
    assert.equal(body.ok, true)
    assert.equal(body.view, 'summary')
    assert.equal(body.result.compact, true)
    assert.equal(typeof body.result.summary.noResultMemberCount, 'number')
    assert.ok(Array.isArray(body.result.summary.skipReasons))
    const member = body.result.members.find((entry: any) => entry.memberId === 1)
    assert.ok(member !== undefined)
    // 默认不返回逐站/逐组合/逐判据明细。
    assert.equal(member.stations, undefined)
    assert.ok(body.result.members.length > 0)
    assert.ok(Array.isArray(body.result.combinations))
    assert.ok(body.result.summary.stationCount > 0)
    // state 也必须是摘要，否则等于把 stations 又塞回来。
    assert.equal(body.state.result.compact, true)
    assert.equal(body.state.result.members[0].stations, undefined)
    // 后续取详情的引用/分页信息。
    assert.match(body.detail.member, /^\/api\/concrete\/detail\?memberId=\{memberId\}$/)
    assert.match(body.detail.query, /^\/api\/concrete\/query\?view=\{view\}/)
    assert.ok(body.detail.views.includes('stations'))
    assert.ok(body.detail.maxLimit >= body.detail.defaultLimit)
    assert.equal(body.detail.fullResult, '/api/concrete/result')

    // 完整明细仍可按需获取：detail 与 query 没被摘要接口破坏。
    const detail = get(service, '/api/concrete/detail', 'memberId=1')
    assert.ok((detail.json as any).detail.member.stations.length > 0)
    const rows = (get(service, '/api/concrete/query', 'view=stations&limit=1').json as any).query
    assert.equal(rows.rows.length, 1)

    // state 默认仍是旧的全量结构，?view=summary 才换摘要。
    const fullState = (get(service, '/api/concrete/state').json as any)
    assert.ok(fullState.result.members[0].stations.length > 0)
    const summaryState = (get(service, '/api/concrete/state', 'view=summary').json as any)
    assert.equal(summaryState.result.compact, true)
    assert.equal(summaryState.result.members[0].stations, undefined)

    // 显式 full:true 兼容旧调用方（大模型需自担风险）。
    const full = post(service, '/api/concrete/run', { full: true })
    assert.equal(full.status, 200)
    assert.ok((full.json as any).result.members[0].stations.length > 0)
    assert.ok((full.json as any).state.result.members[0].stations.length > 0)

    // full 非法类型 → 400（不静默当 false）。
    const bad = post(service, '/api/concrete/run', { full: 'yes' })
    assert.equal(bad.status, 400)
  })
})

test('路由错误：未知路径 404、方法 405', () => {
  withService((service) => {
    assert.equal(get(service, '/api/concrete/nope').status, 404)
    assert.equal(
      handleConcreteApi(service, {
        method: 'POST',
        pathname: '/api/concrete/state',
        search: new URLSearchParams(),
        body: {},
      }).status,
      405,
    )
  })
})
