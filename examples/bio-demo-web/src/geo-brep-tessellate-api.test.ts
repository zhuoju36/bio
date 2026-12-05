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
  BrepMeshCacheAdapter,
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


/* ───────────────────── M3：LOD 档位 + 磁盘缓存 ───────────────────── */

function memoryCache(): {
  adapter: BrepMeshCacheAdapter
  meshes: Map<string, BioGeomMesh>
  setKeys: string[]
  gets: () => number
} {
  const meshes = new Map<string, BioGeomMesh>()
  const setKeys: string[] = []
  let gets = 0
  return {
    meshes,
    setKeys,
    gets: () => gets,
    adapter: {
      async get(key) {
        gets += 1
        return meshes.get(key)
      },
      async set(key, mesh) {
        setKeys.push(key)
        meshes.set(key, mesh)
        return true
      },
      stats: () => ({ entries: meshes.size }),
      async clear() {
        const removed = meshes.size
        meshes.clear()
        return { removed }
      },
    },
  }
}

test('M3 LOD：只给 tier 时用档位缺省，显式参数覆盖；tier 进缓存键', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const cache = memoryCache()
  const service = createGeoBrepTessellateService(kernel, { cache: cache.adapter })
  const response = await service.tessellate({
    breps: [{ id: 'a', brep }],
    tier: 'coarse',
  })
  assert.equal(response.status, 200)
  assert.equal(calls[0]?.params.deflection, 0.2)
  assert.equal(calls[0]?.params.angle, 0.6)
  assert.equal(calls[0]?.params.maxTriangles, 20_000)
  const stats = response.body['stats'] as Record<string, unknown>
  assert.deepEqual((stats['cache'] as Record<string, unknown>)['tier'], 'coarse')
  assert.match(cache.setKeys[0] ?? '', /tier=coarse$/)

  // 显式 maxTriangles 覆盖粗档缺省，但 deflection/angle 保持档位值。
  await service.tessellate({
    breps: [{ id: 'b', brep }],
    tier: 'coarse',
    maxTriangles: 8_000,
  })
  assert.equal(calls[1]?.params.maxTriangles, 8_000)
  assert.equal(calls[1]?.params.deflection, 0.2)
})

test('M3 LOD：非法 tier → 400，不调用内核', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const service = createGeoBrepTessellateService(kernel)
  for (const body of [
    { breps: [{ id: 'a', brep }], tier: 'medium' },
    { breps: [{ id: 'a', brep }], tier: 1 },
  ]) {
    const response = await service.tessellate(body)
    assert.equal(response.status, 400)
    assert.equal(
      ((response.body['error'] ?? {}) as Record<string, unknown>)['field'],
      'tier',
    )
  }
  assert.equal(calls.length, 0)
})

test('M3 磁盘缓存：第二次请求命中，不再 spawn；逐条 cached + 统计', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const cache = memoryCache()
  const service = createGeoBrepTessellateService(kernel, { cache: cache.adapter })

  const first = await service.tessellate({ breps: [{ id: 'a', brep }], tier: 'coarse' })
  assert.equal(first.status, 200)
  assert.equal(calls.length, 1, '首次未命中要真求值')
  assert.equal(cache.meshes.size, 1, '成功后必须落缓存')
  const firstStats = first.body['stats'] as Record<string, unknown>
  const firstCache = firstStats['cache'] as Record<string, unknown>
  assert.equal(firstCache['hits'], 0)
  assert.equal(firstCache['misses'], 1)

  const second = await service.tessellate({ breps: [{ id: 'a', brep }], tier: 'coarse' })
  assert.equal(second.status, 200)
  assert.equal(calls.length, 1, '命中缓存不得再 spawn sidecar')
  const meshes = second.body['meshes'] as Array<Record<string, unknown>>
  assert.equal(meshes[0]?.['cached'], true)
  assert.deepEqual(meshes[0]?.['mesh'], MESH)
  const secondStats = second.body['stats'] as Record<string, unknown>
  assert.equal(secondStats['backend'], 'mesh-cache')
  const secondCache = secondStats['cache'] as Record<string, unknown>
  assert.equal(secondCache['hits'], 1)
  assert.equal(secondCache['misses'], 0)
  assert.equal(secondStats['triangles'], 1, '命中网格的三角数也要统计')
})

test('M3 缓存是纯优化：get/set 抛错仍返回真实网格', async () => {
  const brep = importFixture()
  const { kernel, calls } = fakeKernel(({ breps }) => runResult(breps))
  const throwing: BrepMeshCacheAdapter = {
    get() {
      throw new Error('磁盘坏了')
    },
    set() {
      throw new Error('磁盘满了')
    },
    stats() {
      throw new Error('stats 坏了')
    },
    clear() {
      throw new Error('clear 坏了')
    },
  }
  const service = createGeoBrepTessellateService(kernel, { cache: throwing })
  const response = await service.tessellate({ breps: [{ id: 'a', brep }], tier: 'fine' })
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  const meshes = response.body['meshes'] as Array<Record<string, unknown>>
  assert.deepEqual(meshes[0]?.['mesh'], MESH)
  // 统计接口坏掉也不能让路由 500：返回 enabled 但不带明细。
  assert.equal(service.cacheStats()['enabled'], true)
  assert.equal((await service.clearCache())['enabled'], true)
})

test('M3 缓存运维：cacheStats/clearCache；无缓存时 enabled=false', async () => {
  const { kernel } = fakeKernel(({ breps }) => runResult(breps))
  const cache = memoryCache()
  const service = createGeoBrepTessellateService(kernel, { cache: cache.adapter })
  const brep = importFixture()
  await service.tessellate({ breps: [{ id: 'a', brep }], tier: 'coarse' })
  assert.equal(service.cacheStats()['enabled'], true)
  assert.equal(service.cacheStats()['entries'], 1)
  const cleared = await service.clearCache()
  assert.equal(cleared['removed'], 1)
  assert.equal(cache.meshes.size, 0)

  const plain = createGeoBrepTessellateService(kernel)
  assert.equal(plain.cacheStats()['enabled'], false)
  assert.equal((await plain.clearCache())['enabled'], false)
})

test('M3 路由：缓存统计 GET / 清空 POST，其它方法 405', () => {
  assert.deepEqual(resolveGeoBrepTessellateRoute('GET', '/api/geo/brep/tessellate/cache'), {
    kind: 'cache-stats',
  })
  assert.deepEqual(
    resolveGeoBrepTessellateRoute('POST', '/api/geo/brep/tessellate/cache/clear'),
    { kind: 'cache-clear' },
  )
  const getClear = resolveGeoBrepTessellateRoute('GET', '/api/geo/brep/tessellate/cache/clear')
  assert.equal(getClear.kind, 'response')
  if (getClear.kind === 'response') assert.equal(getClear.response.status, 405)
  const postStats = resolveGeoBrepTessellateRoute('POST', '/api/geo/brep/tessellate/cache')
  assert.equal(postStats.kind, 'response')
  if (postStats.kind === 'response') assert.equal(postStats.response.status, 405)
})
