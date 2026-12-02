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
