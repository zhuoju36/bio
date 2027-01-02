import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDefaultPvProject } from '@building-in-one/bio-pv-core'
import type { HttpRouteRequest } from '@building-in-one/bio-sdk'

import {
  createPvProjectHttpRoute,
  handlePvProjectHttp,
  PV_PROJECT_ENDPOINT,
} from './http.ts'

function request(overrides: Partial<HttpRouteRequest> = {}): HttpRouteRequest {
  return {
    method: 'POST',
    pathname: PV_PROJECT_ENDPOINT,
    search: new URLSearchParams(),
    body: {},
    ...overrides,
  }
}

test('POST default 返回可派生的 M0 示例项目', () => {
  const response = handlePvProjectHttp(
    request({ body: { action: 'default', id: 'pv-test', name: '测试屋顶' } }),
  )
  assert.equal(response.status, 200)
  const json = response.json as {
    ok: boolean
    project: { id: string; name: string }
    derived: { summary: { moduleCount: number; dcCapacityKWp: number } }
  }
  assert.equal(json.ok, true)
  assert.equal(json.project.id, 'pv-test')
  assert.equal(json.project.name, '测试屋顶')
  assert.equal(json.derived.summary.moduleCount, 18)
  assert.equal(json.derived.summary.dcCapacityKWp, 9.9)
})

test('POST inspect 校验非法项目并返回 422 诊断', () => {
  const response = handlePvProjectHttp(
    request({ body: { action: 'inspect', project: { ...createDefaultPvProject(), formatVersion: 99 } } }),
  )
  assert.equal(response.status, 422)
  const json = response.json as { ok: boolean; issues: readonly { code: string; path: string }[] }
  assert.equal(json.ok, false)
  assert.equal(json.issues.some((item) => item.code === 'pv-version-unsupported'), true)
})

test('非 POST、坏 action、非对象 body 都返回可读错误', () => {
  assert.equal(handlePvProjectHttp(request({ method: 'GET' })).status, 405)
  assert.equal(handlePvProjectHttp(request({ body: { action: 'explode' } })).status, 400)
  assert.equal(handlePvProjectHttp(request({ body: null })).status, 400)
  assert.equal(handlePvProjectHttp(request({ pathname: '/api/pv/nope' })).status, 404)
})

test('路由描述声明 JSON 错误与请求体上限', () => {
  const route = createPvProjectHttpRoute()
  assert.deepEqual(route.prefixes, [PV_PROJECT_ENDPOINT])
  assert.equal(route.maxBodyBytes, 2 * 1024 * 1024)
  assert.equal(route.invalidJsonError?.code, 'pv-invalid-json')
})
