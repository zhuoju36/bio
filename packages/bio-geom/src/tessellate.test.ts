/**
 * 显示三角化客户端（M2-B）：网格行解析、缓存键/ LRU、HTTP 客户端的
 * 批量/逐条失败/超时/取消。
 *
 * 不 spawn sidecar（那是 `sidecar.test.ts`）：这里用一个可断言请求体、可控制
 * 返回/延迟的 `fetch` 桩，锁住协议与"一个坏 Brep 不拖垮整批"的语义。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  BREP_TESSELLATE_TIER_DEFAULTS,
  brepMeshCacheKey,
  brepTessellationKey,
  brepFromThreeDmRecord,
  createTessellationCache,
  isBrepTessellationTier,
  normalizeTessellateParams,
  parseMeshLine,
  parseMeshPayload,
  tessellateBrep,
  tessellateBreps,
  tessellateParamsKey,
  tessellationTierParams,
} from './index.ts'
import type {
  BioGeomBrep,
  BioGeomMesh,
  TessellationFetch,
  TessellationFetchInit,
  TessellationFetchResponse,
} from './index.ts'

function fixture(name: string): unknown {
  const url = new URL(`../test/fixtures/${name}`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8')) as unknown
}

function importFixture(): BioGeomBrep {
  const result = brepFromThreeDmRecord(fixture('brep-topology.json'))
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result.brep
}

const MESH_LINE = {
  format: 'bio-geom-mesh',
  version: 1,
  positions: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  normals: [
    [0, 0, 1],
    [0, 0, 1],
    [0, 0, 1],
  ],
  indices: [[0, 1, 2]],
  triangleCount: 1,
  stats: { faces: 1, skippedFaces: 0, refinementLevel: 0, weldedVertices: 0, elapsedMs: 2 },
}

const MESH: BioGeomMesh = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  triangleCount: 1,
}

function response(status: number, body: unknown): TessellationFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

type Recorded = { url: string; init: TessellationFetchInit }

function fakeFetch(
  handler: (record: Recorded) => Promise<TessellationFetchResponse> | TessellationFetchResponse,
  recorded: Recorded[] = [],
): TessellationFetch {
  return async (url, init) => {
    const record = { url, init }
    recorded.push(record)
    return handler(record)
  }
}

test('parseMeshLine 摊平 sidecar 的嵌套数组并带统计', () => {
  const mesh = parseMeshLine(MESH_LINE)
  assert.notEqual(mesh, undefined)
  assert.deepEqual(mesh?.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0])
  assert.deepEqual(mesh?.indices, [0, 1, 2])
  assert.equal(mesh?.triangleCount, 1)
  assert.equal(mesh?.stats?.elapsedMs, 2)
})

test('parseMeshLine 拒绝坏行（越界索引/格式号/长度不匹配）', () => {
  assert.equal(parseMeshLine(null), undefined)
  assert.equal(parseMeshLine({ ...MESH_LINE, format: 'other' }), undefined)
  assert.equal(parseMeshLine({ ...MESH_LINE, version: 2 }), undefined)
  assert.equal(parseMeshLine({ ...MESH_LINE, indices: [[0, 1, 9]] }), undefined)
  assert.equal(parseMeshLine({ ...MESH_LINE, normals: [[0, 0, 1]] }), undefined)
  assert.equal(parseMeshLine({ ...MESH_LINE, positions: [[0, 0, Number.NaN]] }), undefined)
})

test('parseMeshPayload 校验扁平网格（服务端响应形状）', () => {
  assert.deepEqual(parseMeshPayload(MESH), MESH)
  assert.equal(parseMeshPayload({ ...MESH, indices: [0, 1, 7] }), undefined)
  assert.equal(parseMeshPayload({ ...MESH, positions: [0, 0, 0] }), undefined)
  assert.equal(parseMeshPayload({ ...MESH, normals: [] }), undefined)
})

test('缓存键：同一 Brep + 参数稳定，参数/几何变化换键', () => {
  const brep = importFixture()
  const key = brepTessellationKey(brep, { deflection: 0.02, maxTriangles: 1000 })
  assert.equal(key, brepTessellationKey(brep, { deflection: 0.02, maxTriangles: 1000 }))
  assert.notEqual(key, brepTessellationKey(brep, { deflection: 0.03, maxTriangles: 1000 }))
  assert.notEqual(key, brepTessellationKey(brep, { deflection: 0.02, maxTriangles: 2000 }))
  assert.match(key, /deflection=0\.02;angle=0\.35;maxTriangles=1000/)
  // 缺省参数也进键；不同 Brep 的键不同。
  const facesOnly = brepFromThreeDmRecord(fixture('brep-faces-only.json'))
  assert.equal(facesOnly.ok, true)
  if (facesOnly.ok) {
    assert.notEqual(brepTessellationKey(brep), brepTessellationKey(facesOnly.brep))
  }
  assert.equal(normalizeTessellateParams({}).deflection, 0.01)
  assert.match(tessellateParamsKey({}), /maxTriangles=200000/)
})

test('LOD 档位：coarse/fine 参数预设、覆盖只作用于显式字段', () => {
  assert.equal(isBrepTessellationTier('coarse'), true)
  assert.equal(isBrepTessellationTier('fine'), true)
  assert.equal(isBrepTessellationTier('medium'), false)
  assert.equal(isBrepTessellationTier(undefined), false)

  const coarse = tessellationTierParams('coarse')
  assert.equal(coarse.deflection, 0.2)
  assert.equal(coarse.angle, 0.6)
  assert.equal(coarse.maxTriangles, 20_000)
  const fine = tessellationTierParams('fine')
  assert.equal(fine.deflection, 0.01)
  assert.equal(fine.angle, 0.35)
  assert.equal(fine.maxTriangles, 120_000)
  assert.equal(BREP_TESSELLATE_TIER_DEFAULTS.coarse.deflection, 0.2)

  // 只覆盖 maxTriangles：deflection/angle 必须保持档位缺省，不被归一化缺省拉走。
  const custom = tessellationTierParams('coarse', { maxTriangles: 8_000 })
  assert.equal(custom.maxTriangles, 8_000)
  assert.equal(custom.deflection, 0.2)
  assert.equal(custom.angle, 0.6)
})

test('mesh 缓存键：参数 + 档位；同一 Brep 两档不同键', () => {
  const brep = importFixture()
  const coarseKey = brepMeshCacheKey(brep, tessellationTierParams('coarse'), 'coarse')
  const fineKey = brepMeshCacheKey(brep, tessellationTierParams('fine'), 'fine')
  assert.notEqual(coarseKey, fineKey)
  assert.match(coarseKey, /tier=coarse$/)
  assert.match(fineKey, /tier=fine$/)
  // 不传档位时与 M2-B 的键完全一致（旧缓存/旧调用方语义不变）。
  assert.equal(
    brepMeshCacheKey(brep, { deflection: 0.02 }),
    brepTessellationKey(brep, { deflection: 0.02 }),
  )
})

test('LRU：命中移队尾、按条目上限淘汰、统计命中/未命中', () => {
  const cache = createTessellationCache({ maxEntries: 2 })
  cache.set('a', MESH)
  cache.set('b', { ...MESH, triangleCount: 2 })
  assert.equal(cache.get('a')?.triangleCount, 1)
  cache.set('c', MESH)
  // a 刚被命中，淘汰的是 b。
  assert.equal(cache.has('b'), false)
  assert.equal(cache.has('a'), true)
  assert.equal(cache.has('c'), true)
  assert.equal(cache.stats().entries, 2)
  assert.equal(cache.stats().hits, 1)
  assert.equal(cache.stats().misses, 0)
  assert.equal(cache.stats().evictions, 1)
  cache.delete('a')
  assert.equal(cache.size, 1)
})

test('tessellateBrep 发单条请求并解析网格', async () => {
  const brep = importFixture()
  const recorded: Recorded[] = []
  const fetchImpl = fakeFetch(
    () => response(200, { ok: true, meshes: [{ id: 'brep-0', mesh: MESH }] }),
    recorded,
  )
  const result = await tessellateBrep(brep, { fetch: fetchImpl })
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.mesh.triangleCount, 1)
  assert.equal(recorded.length, 1)
  const body = JSON.parse(recorded[0]?.init.body ?? '{}') as Record<string, unknown>
  const breps = body['breps'] as Array<{ id: string; brep: unknown }>
  assert.equal(breps.length, 1)
  assert.equal(breps[0]?.id, 'brep-0')
  assert.equal(body['deflection'], 0.01)
  assert.equal(body['maxTriangles'], 200_000)
  assert.match(recorded[0]?.url ?? '', /\/api\/geo\/brep\/tessellate$/)
})

test('批量：逐条成功/失败不整体失败，id 按请求回填', async () => {
  const brep = importFixture()
  const fetchImpl = fakeFetch(() =>
    response(200, {
      ok: true,
      meshes: [
        { id: 'good', mesh: MESH },
        { id: 'bad', error: { code: 'geo-geom-tessellate-failed', message: '几何校验失败' } },
      ],
    }),
  )
  const entries = await tessellateBreps(
    [
      { id: 'good', brep },
      { id: 'bad', brep },
    ],
    { fetch: fetchImpl },
  )
  assert.equal(entries.length, 2)
  assert.equal(entries[0]?.id, 'good')
  assert.equal(entries[0]?.result.ok, true)
  assert.equal(entries[1]?.id, 'bad')
  assert.equal(entries[1]?.result.ok, false)
  if (entries[1]?.result.ok === false) {
    assert.equal(entries[1].result.error.code, 'geo-geom-tessellate-failed')
    assert.match(entries[1].result.error.message, /几何校验失败/)
  }
})

test('批量超过 16 条自动分片，结果顺序与请求一致', async () => {
  const brep = importFixture()
  const requests = Array.from({ length: 20 }, (_, index) => ({ id: `b${index}`, brep }))
  const recorded: Recorded[] = []
  const fetchImpl = fakeFetch((record) => {
    const body = JSON.parse(record.init.body) as {
      breps: Array<{ id: string }>
    }
    return response(200, {
      ok: true,
      meshes: body.breps.map((entry) => ({ id: entry.id, mesh: MESH })),
    })
  }, recorded)
  const entries = await tessellateBreps(requests, { fetch: fetchImpl })
  assert.equal(recorded.length, 2, '20 条按 16 + 4 分两片')
  const first = JSON.parse(recorded[0]?.init.body ?? '{}') as { breps: unknown[] }
  const second = JSON.parse(recorded[1]?.init.body ?? '{}') as { breps: unknown[] }
  assert.equal(first.breps.length, 16)
  assert.equal(second.breps.length, 4)
  assert.deepEqual(
    entries.map((entry) => entry.id),
    requests.map((request) => request.id),
  )
  assert.equal(entries.every((entry) => entry.result.ok === true), true)
})

test('HTTP 503 错误带安装提示时映射成整批可读错误', async () => {
  const brep = importFixture()
  const fetchImpl = fakeFetch(() =>
    response(503, {
      ok: false,
      error: {
        code: 'geo-geom-sidecar-unavailable',
        message: '找不到 geom-sidecar',
        install: ['cargo build'],
      },
    }),
  )
  const [entry] = await tessellateBreps([{ id: 'x', brep }], { fetch: fetchImpl })
  assert.equal(entry?.result.ok, false)
  if (entry?.result.ok === false) {
    assert.equal(entry.result.error.code, 'geo-geom-sidecar-unavailable')
    assert.equal(entry.result.error.message, '找不到 geom-sidecar')
  }
})

test('坏响应/缺网格给可读错误，不抛异常', async () => {
  const brep = importFixture()
  const malformed = await tessellateBreps([{ id: 'x', brep }], {
    fetch: fakeFetch(() => response(200, { ok: true, meshes: [] })),
  })
  assert.equal(malformed[0]?.result.ok, false)
  if (malformed[0]?.result.ok === false) {
    assert.equal(malformed[0].result.error.code, 'geo-tessellate-missing-mesh')
  }
  const badMesh = await tessellateBreps([{ id: 'x', brep }], {
    fetch: fakeFetch(() => response(200, { ok: true, meshes: [{ id: 'x', mesh: { positions: [] } }] })),
  })
  assert.equal(badMesh[0]?.result.ok, false)
  if (badMesh[0]?.result.ok === false) {
    assert.equal(badMesh[0].result.error.code, 'geo-tessellate-invalid-response')
  }
})

test('超时：abort 后返回 geo-tessellate-timeout', async () => {
  const brep = importFixture()
  const fetchImpl: TessellationFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    })
  const [entry] = await tessellateBreps([{ id: 'x', brep }], {
    fetch: fetchImpl,
    timeoutMs: 5,
  })
  assert.equal(entry?.result.ok, false)
  if (entry?.result.ok === false) {
    assert.equal(entry.result.error.code, 'geo-tessellate-timeout')
  }
})

test('外部 signal 取消：返回 geo-tessellate-aborted', async () => {
  const brep = importFixture()
  const controller = new AbortController()
  const fetchImpl: TessellationFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
      // 模拟调用方在请求发出后立刻取消。
      controller.abort()
    })
  const [entry] = await tessellateBreps([{ id: 'x', brep }], {
    fetch: fetchImpl,
    signal: controller.signal,
    timeoutMs: 1000,
  })
  assert.equal(entry?.result.ok, false)
  if (entry?.result.ok === false) {
    assert.equal(entry.result.error.code, 'geo-tessellate-aborted')
  }
})

test('网络错误：返回 geo-tessellate-network-error', async () => {
  const brep = importFixture()
  const fetchImpl: TessellationFetch = async () => {
    throw new Error('ECONNREFUSED')
  }
  const [entry] = await tessellateBreps([{ id: 'x', brep }], { fetch: fetchImpl })
  assert.equal(entry?.result.ok, false)
  if (entry?.result.ok === false) {
    assert.equal(entry.result.error.code, 'geo-tessellate-network-error')
    assert.match(entry.result.error.message, /ECONNREFUSED/)
  }
})
