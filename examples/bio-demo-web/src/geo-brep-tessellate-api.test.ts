/**
 * `/api/geo/brep/tessellate` 的契约测试（M2-B）。
 *
 * 锁的是用户/客户端依赖的决策点：批量上限与参数范围、逐 Brep 失败不整体
 * 失败、sidecar 缺失/超时映射成 503/504、路由只接受 POST。用假内核，不 spawn
 * 真 sidecar；mesh 是不是显示缓存、是否写文档，由"服务不持有 store"保证。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GeomSidecarError } from '@building-in-one/bio-geom/node'
import type { GeomTessellateRunResult } from '@building-in-one/bio-geom/node'
import type { BioGeomBrep, BioGeomMesh } from '@building-in-one/bio-geom'
import { brepFromThreeDmRecord } from '@building-in-one/bio-geom'
import { readFileSync } from 'node:fs'

import {
  MAX_TESSELLATE_BREPS,
  createGeoBrepTessellateService,
  resolveGeoBrepTessellateRoute,
} from './geo-brep-tessellate-api.ts'
import type {
  BrepTessellateInput,
  BrepTessellateKernel,
  BrepTessellateParams,
} from './geo-brep-tessellate-api.ts'

const MESH: BioGeomMesh = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  triangleCount: 1,
}

function fixture(name: string): unknown {
  const url = new URL('../../../packages/bio-geom/test/fixtures/' + name, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8')) as unknown
}

function importFixture(): BioGeomBrep {
  const result = brepFromThreeDmRecord(fixture('brep-topology.json'))
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result.brep
}

interface KernelCall {
  breps: readonly BrepTessellateInput[]
  params: BrepTessellateParams
}

/** 假内核：默认全部成功；可注入逐条/整体失败。 */
function fakeKernel(
  behavior: (call: KernelCall) => GeomTessellateRunResult | Promise<GeomTessellateRunResult>,
): { kernel: BrepTessellateKernel; calls: KernelCall[] } {
  const calls: KernelCall[] = []
  return {
    calls,
    kernel: {
      async tessellate(breps, params) {
        calls.push({ breps, params })
        return behavior({ breps, params })
      },
    },
  }
}

function runResult(
  breps: readonly BrepTessellateInput[],
  options: { readonly failIds?: readonly string[] } = {},
): GeomTessellateRunResult {
  const failIds = new Set(options.failIds ?? [])
  return {
    results: breps.map((entry) =>
      failIds.has(entry.id)
        ? { ok: false, error: { code: 'geo-geom-tessellate-failed', message: `失败：${entry.id}` } }
        : { ok: true, mesh: MESH },
    ),
    stats: {
      spawns: 1,
      breps: breps.length,
      triangles: breps.length,
      meshVertices: breps.length * 3,
      tessellationMs: 2,
      elapsedMs: 3,
    },
    binPath: '/fake/geom-sidecar',
    source: 'explicit',
  }
}

function bodyOf(response: { body: Record<string, unknown> }): Record<string, unknown> {
  return response.body
}

test('合法批量：逐 Brep 返回网格/错误，统计可读，不碰文档', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps, { failIds: ['bad'] }))
  const service = createGeoBrepTessellateService(kernel)
  const response = await service.tessellate({
    breps: [
      { id: 'good', brep },
      { id: 'bad', brep },
    ],
    deflection: 0.02,
    maxTriangles: 12_345,
  })
  assert.equal(response.status, 200)
  const body = bodyOf(response)
  assert.equal(body['ok'], true)
  const meshes = body['meshes'] as Array<Record<string, unknown>>
  assert.equal(meshes.length, 2)
  assert.equal(meshes[0]?.['id'], 'good')
  assert.deepEqual(meshes[0]?.['mesh'], MESH)
  assert.equal(meshes[1]?.['id'], 'bad')
  assert.deepEqual(meshes[1]?.['error'], {
    code: 'geo-geom-tessellate-failed',
    message: '失败：bad',
  })
  const stats = body['stats'] as Record<string, unknown>
  assert.equal(stats['requested'], 2)
  assert.equal(stats['tessellated'], 1)
  assert.equal(stats['failed'], 1)
  assert.equal(stats['triangles'], 2)
  assert.equal(stats['backend'], 'geom-sidecar')
  // 参数原样进内核（缺省值由服务填好）。
  assert.equal(calls[0]?.params.deflection, 0.02)
  assert.equal(calls[0]?.params.maxTriangles, 12_345)
  assert.equal(calls[0]?.params.angle, 0.35)
})

test('缺省参数：deflection/angle/maxTriangles 由服务补齐', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const service = createGeoBrepTessellateService(kernel)
  const response = await service.tessellate({ breps: [{ id: 'a', brep }] })
  assert.equal(response.status, 200)
  assert.equal(calls[0]?.params.deflection, 0.01)
  assert.equal(calls[0]?.params.angle, 0.35)
  assert.equal(calls[0]?.params.maxTriangles, 200_000)
})

test('请求形状：空/超上限/非数组 → 400 且不调用内核', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const service = createGeoBrepTessellateService(kernel)
  for (const body of [
    {},
    { breps: [] },
    { breps: 'nope' },
    { breps: Array.from({ length: MAX_TESSELLATE_BREPS + 1 }, (_, index) => ({ id: `b${index}`, brep })) },
  ]) {
    const response = await service.tessellate(body)
    assert.equal(response.status, 400)
    const error = response.body['error'] as Record<string, unknown>
    assert.equal(error['code'], 'geo-invalid-parameter')
  }
  assert.equal(calls.length, 0)
})

test('参数范围：非正 deflection/angle、超上限 maxTriangles → 400', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const service = createGeoBrepTessellateService(kernel)
  for (const body of [
    { breps: [{ id: 'a', brep }], deflection: 0 },
    { breps: [{ id: 'a', brep }], deflection: -1 },
    { breps: [{ id: 'a', brep }], angle: Number.NaN },
    { breps: [{ id: 'a', brep }], maxTriangles: 0 },
    { breps: [{ id: 'a', brep }], maxTriangles: 1_000_001 },
    { breps: [{ id: 'a', brep }], weldTolerance: -1 },
  ]) {
    const response = await service.tessellate(body)
    assert.equal(response.status, 400)
  }
  assert.equal(calls.length, 0)
})

test('单条坏条目：逐条错误、不整体 400，内核只收到合法条目', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const service = createGeoBrepTessellateService(kernel)
  const response = await service.tessellate({
    breps: [
      { id: 'ok', brep },
      { id: 'missing-brep' },
      { id: 'ok', brep },
      null,
    ],
  })
  assert.equal(response.status, 200)
  const meshes = response.body['meshes'] as Array<Record<string, unknown>>
  assert.equal(meshes.length, 4)
  assert.equal(meshes[0]?.['id'], 'ok')
  assert.equal(meshes[1]?.['id'], 'missing-brep')
  assert.match(String((meshes[1]?.['error'] as Record<string, unknown>)['message']), /brep/)
  // 第 3 条重复 id：后者报错。
  assert.match(String((meshes[2]?.['error'] as Record<string, unknown>)['message']), /重复的 id/)
  assert.equal(meshes[3]?.['id'], 'brep-3')
  // 内核只收到 1 条合法输入（id=ok）。
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.breps.map((entry) => entry.id), ['ok'])
})

test('sidecar 缺失 → 503 带安装步骤；超时 → 504', async () => {
  const brep = importFixture()
  const missing = createGeoBrepTessellateService({
    async tessellate() {
      throw new GeomSidecarError('geo-geom-sidecar-unavailable', '找不到 geom-sidecar')
    },
  })
  const missingResponse = await missing.tessellate({ breps: [{ id: 'a', brep }] })
  assert.equal(missingResponse.status, 503)
  const error = missingResponse.body['error'] as Record<string, unknown>
  assert.equal(error['code'], 'geo-geom-sidecar-unavailable')
  assert.ok(Array.isArray(error['install']))

  const timeout = createGeoBrepTessellateService({
    async tessellate() {
      throw new GeomSidecarError('geo-geom-sidecar-timeout', '超时')
    },
  })
  const timeoutResponse = await timeout.tessellate({ breps: [{ id: 'a', brep }] })
  assert.equal(timeoutResponse.status, 504)
})

test('路由：只接受 POST /api/geo/brep/tessellate', () => {
  assert.deepEqual(resolveGeoBrepTessellateRoute('POST', '/api/geo/brep/tessellate'), {
    kind: 'action',
  })
  const get = resolveGeoBrepTessellateRoute('GET', '/api/geo/brep/tessellate')
  assert.equal(get.kind, 'response')
  if (get.kind === 'response') assert.equal(get.response.status, 405)
  const other = resolveGeoBrepTessellateRoute('POST', '/api/geo/brep/tessellate/extra')
  assert.equal(other.kind, 'response')
  if (other.kind === 'response') {
    assert.equal(other.response.status, 404)
    assert.equal(
      (other.response.body['error'] as Record<string, unknown>)['code'],
      'geo-brep-tessellate-unknown-route',
    )
  }
})

test('内核返回条数不足：该条给可读错误，不越界/不整批失败', async () => {
  const brep = importFixture()
  const { kernel } = fakeKernel(() => ({
    results: [{ ok: true, mesh: MESH }],
    stats: {
      spawns: 1,
      breps: 1,
      triangles: 1,
      meshVertices: 3,
      tessellationMs: 1,
      elapsedMs: 1,
    },
    binPath: '/fake',
    source: 'explicit',
  }))
  const service = createGeoBrepTessellateService(kernel)
  const response = await service.tessellate({
    breps: [
      { id: 'one', brep },
      { id: 'two', brep },
    ],
  })
  assert.equal(response.status, 200)
  const meshes = response.body['meshes'] as Array<Record<string, unknown>>
  assert.equal(meshes[0]?.['mesh'], MESH)
  assert.equal(
    ((meshes[1]?.['error'] ?? {}) as Record<string, unknown>)['code'],
    'geo-geom-tessellate-failed',
  )
})
