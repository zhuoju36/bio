/**
 * B-rep 编辑会话测试（P181/M4；Node + mock fetch，不加载 three / DOM）。
 *
 * 钉住客户端契约：
 *  - `apply` 的请求体**就是** GeoBrepOp，结果按 brepId 缓存；
 *  - 400/404/422/503 的 message 原文进结果，不伪造体积/面数；
 *  - `tessellate` 缓存网格；截面纯边（无三角形）也能通过归一化；
 *  - `faceIdOfTriangle` / `trianglesOfFaces` 是 shell 面选择唯一依赖的纯函数；
 *  - dispose/clearAll 失败保留原文，但本地结果列表照样清空。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BREP_DISPLAY_MODES,
  GEO_BREP_ENDPOINTS,
  faceIdOfTriangle,
  flattenBrepEdges,
  normalizeBrepTessellation,
  normalizeFaceIds,
  trianglesOfFaces,
  validateBrepOp,
  createGeoBrepSession,
} from '../geo-brep-session.js'

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

/** 按 URL 路由的 mock；记录每次调用，便于断言顺序/次数/请求体。 */
function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body })
    const handler = routes[path]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'geo-brep-unknown-route', message: `没有 ${path}` } })
    }
    return handler({ path, method: init.method ?? 'GET', body, calls })
  }
  return { fetchImpl, calls }
}

function filletResult(extra = {}) {
  return {
    brepId: 'brep-1',
    kind: 'fillet',
    volume: 0.9755870138909416,
    area: 5.473628179866694,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    faceCount: 26,
    valid: true,
    ...extra,
  }
}

function tessellation(overrides = {}) {
  return {
    ok: true,
    mesh: {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      faceOfTriangle: [0],
      edges: [{ points: [0, 0, 0, 1, 0, 0] }],
      ...overrides,
    },
    faceCount: 1,
  }
}

function sectionTessellation() {
  return {
    ok: true,
    mesh: {
      positions: [],
      normals: [],
      indices: [],
      faceOfTriangle: [],
      edges: [
        { points: [1, 0, 0, 1, 0, 1] },
        { points: [0.5, 0, 1, 1, 0, 1] },
      ],
    },
    faceCount: 0,
  }
}

test('faceIdOfTriangle：三角形下标映射面号，缺字段/越界返回 null', () => {
  const faceOfTriangle = Uint32Array.from([0, 0, 3, 5])
  assert.equal(faceIdOfTriangle(faceOfTriangle, 0), 0)
  assert.equal(faceIdOfTriangle(faceOfTriangle, 2), 3)
  assert.equal(faceIdOfTriangle(faceOfTriangle, 4), null, '越界不能回落到 0')
  assert.equal(faceIdOfTriangle(faceOfTriangle, -1), null)
  assert.equal(faceIdOfTriangle(faceOfTriangle, 1.5), null)
  assert.equal(faceIdOfTriangle(null, 0), null, '缺 faceOfTriangle 时点面应失败')
  assert.equal(faceIdOfTriangle(Uint32Array.from([999]), 0), 999)
})

test('trianglesOfFaces：按面号找三角形，空选择返回空数组', () => {
  const faceOfTriangle = Uint32Array.from([0, 1, 0, 2, 1])
  assert.deepEqual(trianglesOfFaces(faceOfTriangle, [0]), [0, 2])
  assert.deepEqual(trianglesOfFaces(faceOfTriangle, [1, 2]), [1, 3, 4])
  assert.deepEqual(trianglesOfFaces(faceOfTriangle, []), [])
  assert.deepEqual(trianglesOfFaces(faceOfTriangle, [7]), [])
  assert.deepEqual(trianglesOfFaces(null, [0]), [])
})

test('normalizeFaceIds：去重升序；null/空数组＝封闭空腔', () => {
  assert.deepEqual(normalizeFaceIds([3, 1, 3]), { ok: true, faceIds: [1, 3] })
  assert.deepEqual(normalizeFaceIds([]), { ok: true, faceIds: null })
  assert.deepEqual(normalizeFaceIds(null), { ok: true, faceIds: null })
  const bad = normalizeFaceIds([1, -2])
  assert.equal(bad.ok, false)
  assert.match(bad.message, /非负整数/)
})

test('validateBrepOp：六种 op 的字段口径与本地拒绝', () => {
  assert.deepEqual(validateBrepOp({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 }), {
    ok: true,
    op: { kind: 'fillet', bodyId: 'body-1', radius: 0.1 },
  })
  assert.deepEqual(
    validateBrepOp({ kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [2, 0, 2] }).op,
    { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 2] },
  )
  assert.deepEqual(
    validateBrepOp({ kind: 'shell', bodyId: 'body-1', thickness: 0.05 }).op,
    { kind: 'shell', bodyId: 'body-1', thickness: 0.05 },
    '没有面时请求体不带 faceIds（封闭空腔）',
  )
  assert.deepEqual(
    validateBrepOp({ kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' }).op,
    { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' },
  )
  assert.equal(validateBrepOp({ kind: 'fillet', bodyId: 'body-1', radius: 0 }).ok, false)
  assert.equal(validateBrepOp({ kind: 'chamfer', bodyId: 'body-1' }).ok, false)
  assert.equal(validateBrepOp({ kind: 'offset', bodyId: 'body-1', distance: 0 }).ok, false)
  assert.equal(
    validateBrepOp({ kind: 'section', bodyId: 'body-1', otherBodyId: 'body-1' }).ok,
    false,
  )
  assert.equal(validateBrepOp({ kind: 'unknown', bodyId: 'body-1' }).ok, false)
})

test('flattenBrepEdges：折线展开为线段对，坏边跳过', () => {
  const flat = flattenBrepEdges([
    { points: [0, 0, 0, 1, 0, 0, 1, 1, 0] },
    [2, 0, 0, 3, 0, 0],
    { points: [0, 0] },
    null,
  ])
  assert.equal(flat.edgeCount, 2)
  assert.equal(flat.segments.length, 18, '折线 2 段 + 直线 1 段 = 3 段 × 6 个数')
  assert.deepEqual([...flat.segments.slice(0, 12)], [0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0])
})

test('apply：请求体就是 op，结果按 brepId 缓存并切到「结果」显示', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () => response(200, { ok: true, result: filletResult() }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const applied = await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
  assert.equal(applied.ok, true)
  assert.equal(applied.brepId, 'brep-1')
  assert.equal(applied.result.volume, 0.9755870138909416)
  assert.deepEqual(calls[0], {
    path: GEO_BREP_ENDPOINTS.apply,
    method: 'POST',
    body: { kind: 'fillet', bodyId: 'body-1', radius: 0.1 },
  })
  const state = session.state()
  assert.equal(state.results.length, 1)
  assert.equal(state.results[0].faceCount, 26)
  assert.equal(state.results[0].valid, true)
  assert.equal(state.results[0].sourceBodyId, 'body-1')
  assert.equal(state.displayMode, 'result')
  assert.equal(session.lastResult().brepId, 'brep-1')
})

test('apply 失败：服务端 message/code/field 原文透传，不缓存假结果', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () =>
      response(422, {
        ok: false,
        error: {
          code: 'solid-operation-failed',
          message: '圆角失败：BRepFilletAPI 无法在边 3 上生成圆角',
          field: 'radius',
        },
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const applied = await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 10 })
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'solid-operation-failed')
  assert.equal(applied.message, '圆角失败：BRepFilletAPI 无法在边 3 上生成圆角')
  assert.equal(applied.field, 'radius')
  assert.equal(session.state().results.length, 0)
  assert.equal(session.state().lastError, '圆角失败：BRepFilletAPI 无法在边 3 上生成圆角')
  assert.equal(calls.length, 1, '失败后不再补发 tessellate')
})

test('apply 本地拒绝：半径 ≤ 0 零请求', async () => {
  const { fetchImpl, calls } = mockFetch({})
  const session = createGeoBrepSession({ fetchImpl })
  const applied = await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0 })
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'brep-invalid-parameter')
  assert.match(applied.message, /圆角半径/)
  assert.deepEqual(calls, [])
})

test('tessellate：请求 {brepId}，网格带 faceOfTriangle/边线，第二次命中缓存', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () => response(200, { ok: true, result: filletResult() }),
    [GEO_BREP_ENDPOINTS.tessellate]: () => response(200, tessellation()),
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
  const first = await session.tessellate('brep-1')
  assert.equal(first.ok, true)
  assert.equal(first.mesh.positions instanceof Float32Array, true)
  assert.deepEqual([...first.mesh.faceOfTriangle], [0])
  assert.equal(first.edgeCount, 1)
  assert.equal(first.triangleCount, 1)
  assert.deepEqual(
    calls.find((call) => call.path === GEO_BREP_ENDPOINTS.tessellate).body,
    { brepId: 'brep-1' },
  )
  const second = await session.tessellate('brep-1')
  assert.equal(second.cached, true)
  assert.equal(
    calls.filter((call) => call.path === GEO_BREP_ENDPOINTS.tessellate).length,
    1,
    '同一结果只网格化一次',
  )
  assert.equal(session.state().results[0].hasMesh, true)
})

test('截面：纯边结果通过归一化（无三角形但有交线）', async () => {
  const { fetchImpl } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () =>
      response(200, {
        ok: true,
        result: {
          brepId: 'brep-2',
          kind: 'section',
          area: 0,
          bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
          faceCount: 0,
          valid: true,
        },
      }),
    [GEO_BREP_ENDPOINTS.tessellate]: () => response(200, sectionTessellation()),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const applied = await session.apply({ kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' })
  assert.equal(applied.ok, true)
  assert.deepEqual(applied.result.sourceBodyIds, undefined, 'publicRecord 里没有 sourceBodyIds 以外的伪造字段')
  const tessellated = await session.tessellate('brep-2')
  assert.equal(tessellated.ok, true)
  assert.equal(tessellated.triangleCount, 0)
  assert.equal(tessellated.edgeCount, 2)
  assert.equal(tessellated.mesh.edges.length, 12)
  const state = session.state().results[0]
  assert.equal(state.volume, null, '截面没有体积，不补 0')
  assert.equal(state.faceCount, 0)
  assert.equal(state.edgeCount, 2)
})

test('normalizeBrepTessellation：既无三角形也无边线时报坏响应', () => {
  const empty = normalizeBrepTessellation({
    ok: true,
    mesh: { positions: [], normals: [], indices: [], edges: [] },
  })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /既没有三角形也没有边线/)
  const badFace = normalizeBrepTessellation(tessellation({ faceOfTriangle: [2] }))
  assert.equal(badFace.ok, false)
  assert.match(badFace.message, /faceOfTriangle/)
})

test('tessellate 失败：结果保留、meshError 原文、下次可重试', async () => {
  let fails = 1
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () => response(200, { ok: true, result: filletResult() }),
    [GEO_BREP_ENDPOINTS.tessellate]: () =>
      fails-- > 0
        ? response(503, { ok: false, error: { code: 'solid-kernel-unavailable', message: 'OCCT wasm 尚未加载完成' } })
        : response(200, tessellation()),
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
  const failed = await session.tessellate('brep-1')
  assert.equal(failed.ok, false)
  assert.equal(failed.message, 'OCCT wasm 尚未加载完成')
  assert.equal(session.state().results.length, 1, '网格失败不丢掉内核已生成的结果')
  assert.equal(session.state().results[0].meshError, 'OCCT wasm 尚未加载完成')
  const retried = await session.tessellate('brep-1')
  assert.equal(retried.ok, true)
  assert.equal(session.state().results[0].meshError, null)
  assert.equal(calls.filter((call) => call.path === GEO_BREP_ENDPOINTS.tessellate).length, 2)
})

test('dispose：成功后从结果列表移除；失败保留原文与结果', async () => {
  let fail = false
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: () => response(200, { ok: true, result: filletResult() }),
    [GEO_BREP_ENDPOINTS.dispose]: () =>
      fail
        ? response(422, { ok: false, error: { code: 'solid-operation-failed', message: 'brep-1 正被引用' } })
        : response(200, { ok: true, disposed: true }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
  fail = true
  const rejected = await session.dispose('brep-1')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.message, 'brep-1 正被引用')
  assert.equal(session.state().results.length, 1)
  fail = false
  const disposed = await session.dispose('brep-1')
  assert.equal(disposed.ok, true)
  assert.equal(disposed.disposed, true)
  assert.equal(session.state().results.length, 0)
  assert.equal(calls.filter((call) => call.path === GEO_BREP_ENDPOINTS.dispose).length, 2)
})

test('clearAll：dispose 失败也清空本地列表，返回第一条服务端原文', async () => {
  let disposals = 0
  const { fetchImpl } = mockFetch({
    [GEO_BREP_ENDPOINTS.apply]: ({ body }) =>
      response(200, { ok: true, result: filletResult({ brepId: body.kind === 'fillet' ? 'brep-1' : 'brep-2' }) }),
    [GEO_BREP_ENDPOINTS.dispose]: () => {
      disposals += 1
      return disposals === 2
        ? response(500, { ok: false, error: { code: 'solid-kernel-crashed', message: 'worker 崩溃，已重启' } })
        : response(200, { ok: true, disposed: true })
    },
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
  await session.apply({ kind: 'chamfer', bodyId: 'body-1', distance: 0.1 })
  assert.equal(session.state().results.length, 2)
  const cleared = await session.clearAll()
  assert.equal(cleared.ok, false)
  assert.equal(cleared.message, 'worker 崩溃，已重启')
  assert.equal(cleared.cleared, 2)
  assert.equal(session.state().results.length, 0)
})

test('显示模式：setDisplayMode 校验枚举，cycle 按固定顺序循环', () => {
  const session = createGeoBrepSession({ fetchImpl: async () => response(200, { ok: true }) })
  assert.deepEqual(BREP_DISPLAY_MODES, ['result', 'both', 'source'])
  assert.equal(session.setDisplayMode('nope').ok, false)
  assert.equal(session.state().displayMode, 'both')
  assert.equal(session.cycleDisplayMode(), 'source')
  assert.equal(session.cycleDisplayMode(), 'result')
  assert.equal(session.cycleDisplayMode(), 'both')
  assert.equal(session.setDisplayMode('source').ok, true)
  assert.equal(session.state().displayMode, 'source')
})
