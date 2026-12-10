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
  BREP_KIND_LABELS,
  BREP_RESULT_KINDS,
  BREP_SURFACE_KINDS,
  GEO_BREP_ENDPOINTS,
  faceIdOfTriangle,
  flattenBrepEdges,
  normalizeBrepTessellation,
  normalizeFaceIds,
  trianglesOfFaces,
  validateBrepOp,
  validateChainSteps,
  validateSewSurfaceIds,
  validateTrimCurveKeep,
  validateTrimCutters,
  validateTrimPlane,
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

/* ───────── 曲面级 B-rep 结果：缝合成 / 修剪（P192/M3 收尾） ───────── */

/** 与真实内核同形状的曲面级结果（sew 面积 16、trim 面积 8）。 */
function surfaceResult(kind, extra = {}) {
  return {
    brepId: kind === 'sew' ? 'brep-sew-1' : 'brep-trim-1',
    kind,
    area: kind === 'sew' ? 16 : 8,
    bounds: { min: [0, 0, 0], max: kind === 'sew' ? [8, 2, 0] : [4, 4, 0] },
    faceCount: kind === 'sew' ? 2 : 1,
    valid: true,
    ...extra,
  }
}

test('结果种类：sew/trim/offset/shell/flip 属于结果 kind 且有中文标签，但不进 apply 的 op 白名单', () => {
  assert.deepEqual(BREP_SURFACE_KINDS, ['sew', 'trim', 'offset', 'shell', 'flip'])
  assert.deepEqual(BREP_RESULT_KINDS, [
    'fillet',
    'chamfer',
    'shell',
    'offset',
    'thicken',
    'section',
    'sew',
    'trim',
    'offset',
    'shell',
    'flip',
  ])
  assert.equal(BREP_KIND_LABELS.sew, '缝合曲面')
  assert.equal(BREP_KIND_LABELS.trim, '修剪曲面')
  assert.equal(BREP_KIND_LABELS.flip, '翻转方向')
  assert.equal(validateBrepOp({ kind: 'sew', bodyId: 'body-1' }).ok, false)
  assert.equal(validateBrepOp({ kind: 'trim' }).ok, false)
})

test('adopt：登记裸 GeoBrepResult，不发请求、选中结果、能网格化', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.tessellate]: () => response(200, tessellation()),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const adopted = await session.adopt(surfaceResult('sew'), {
    sourceSurfaceIds: ['surface-1', 'surface-2'],
  })
  assert.equal(adopted.ok, true)
  assert.equal(adopted.brepId, 'brep-sew-1')
  assert.equal(adopted.result.kind, 'sew')
  assert.deepEqual(calls, [], 'adopt 是纯登记，不发 HTTP')
  const state = session.state()
  assert.equal(state.results.length, 1)
  assert.equal(state.results[0].kind, 'sew')
  assert.equal(state.results[0].area, 16)
  assert.equal(state.results[0].faceCount, 2)
  assert.equal(state.results[0].valid, true)
  assert.equal(state.results[0].volume, null, '曲面结果没有体积，不补 0')
  assert.deepEqual(state.results[0].sourceSurfaceIds, ['surface-1', 'surface-2'])
  assert.equal(state.selectedBrepId, 'brep-sew-1')
  assert.equal(state.displayMode, 'result')
  const tessellated = await session.tessellate('brep-sew-1')
  assert.equal(tessellated.ok, true)
  assert.deepEqual(calls.map((call) => call.path), [GEO_BREP_ENDPOINTS.tessellate])
})

test('adopt：坏结果报 brep-invalid-response；同一 brepId 重复采纳不重复入列表', async () => {
  const session = createGeoBrepSession({ fetchImpl: async () => response(200, { ok: true }) })
  const bad = await session.adopt({ brepId: 'brep-1', kind: 'sew' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'brep-invalid-response')
  assert.equal(session.state().results.length, 0)

  const unknownKind = await session.adopt({ ...surfaceResult('sew'), kind: 'blob' })
  assert.equal(unknownKind.ok, false)
  assert.equal(session.state().results.length, 0)

  await session.adopt(surfaceResult('sew'))
  await session.adopt(surfaceResult('sew', { area: 15 }))
  const state = session.state()
  assert.equal(state.results.length, 1, '同一 brepId 只出现一次')
  assert.equal(state.results[0].area, 15, '后一次登记覆盖前一次')
})

test('sew：POST /sew 的 body 是 {surfaceIds}，缺省 tolerance 不写字段', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.sew]: () =>
      response(200, { ok: true, result: surfaceResult('sew') }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const sewn = await session.sew(['surface-1', 'surface-2'])
  assert.equal(sewn.ok, true)
  assert.equal(sewn.result.kind, 'sew')
  assert.equal(sewn.result.area, 16)
  assert.deepEqual(calls, [
    {
      path: GEO_BREP_ENDPOINTS.sew,
      method: 'POST',
      body: { surfaceIds: ['surface-1', 'surface-2'] },
    },
  ])
  assert.deepEqual(session.state().results[0].sourceSurfaceIds, ['surface-1', 'surface-2'])
  assert.equal(session.state().displayMode, 'result')
})

test('sew：显式 tolerance 透传；本地参数错误零请求', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.sew]: () =>
      response(200, { ok: true, result: surfaceResult('sew') }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.sew(['surface-1', 'surface-2'], 0.0001)
  assert.deepEqual(calls[0].body, {
    surfaceIds: ['surface-1', 'surface-2'],
    tolerance: 0.0001,
  })

  for (const ids of [[], ['surface-1'], ['surface-1', 'surface-1'], ['surface-1', '']]) {
    const rejected = await session.sew(ids)
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'brep-invalid-parameter')
  }
  const badTolerance = await session.sew(['surface-1', 'surface-2'], 0)
  assert.equal(badTolerance.ok, false)
  assert.equal(calls.length, 1, '本地拒绝必须零请求')
  assert.equal(session.state().results.length, 1, '失败不产生假结果')
})

test('sew：内核失败/响应 kind 不符都不登记结果', async () => {
  let failure = null
  const { fetchImpl } = mockFetch({
    [GEO_BREP_ENDPOINTS.sew]: () =>
      failure ?? response(200, { ok: true, result: surfaceResult('sew') }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  failure = response(404, {
    ok: false,
    error: { code: 'solid-body-not-found', message: 'surface 不存在或已 dispose：surface-9' },
  })
  const missing = await session.sew(['surface-1', 'surface-9'])
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'solid-body-not-found')
  assert.equal(missing.message, 'surface 不存在或已 dispose：surface-9')
  assert.equal(missing.status, 404)
  assert.equal(session.state().results.length, 0)

  // 路由/内核错位：/sew 返回 trim 结果时不能当成功登记。
  failure = response(200, { ok: true, result: surfaceResult('trim') })
  const mismatched = await session.sew(['surface-1', 'surface-2'])
  assert.equal(mismatched.ok, false)
  assert.equal(mismatched.code, 'brep-invalid-response')
  assert.match(mismatched.message, /返回了 trim 结果/)
  assert.equal(session.state().results.length, 0)
})

test('trim：POST /trim 的 body 是 {surfaceId, plane}，结果记 surface 来源', async () => {
  const plane = {
    origin: [2, 0, 0],
    normal: [1, 0, 0],
    keepSide: 'positive',
  }
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.trim]: () =>
      response(200, { ok: true, result: surfaceResult('trim') }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const trimmed = await session.trim('surface-1', plane)
  assert.equal(trimmed.ok, true)
  assert.equal(trimmed.result.kind, 'trim')
  assert.equal(trimmed.result.area, 8)
  assert.equal(trimmed.result.faceCount, 1)
  assert.deepEqual(calls, [
    {
      path: GEO_BREP_ENDPOINTS.trim,
      method: 'POST',
      body: { surfaceId: 'surface-1', plane },
    },
  ])
  assert.deepEqual(session.state().results[0].sourceSurfaceIds, ['surface-1'])
  assert.equal(session.state().results[0].volume, null)
})

test('trim：坏平面/坏 surfaceId 本地拒绝；内核错误原文进 lastError', async () => {
  let failure = null
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.trim]: () =>
      failure ?? response(200, { ok: true, result: surfaceResult('trim') }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const goodPlane = { origin: [0, 0, 0], normal: [0, 0, 1], keepSide: 'positive' }
  for (const plane of [
    null,
    { origin: [0, 0], normal: [0, 0, 1], keepSide: 'positive' },
    { origin: [0, 0, 0], normal: [0, 0, 1], keepSide: 'both' },
    { origin: [0, 0, 0], normal: [0, Number.NaN, 1], keepSide: 'positive' },
  ]) {
    const rejected = await session.trim('surface-1', plane)
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'brep-invalid-parameter')
  }
  const noId = await session.trim('', goodPlane)
  assert.equal(noId.ok, false)
  assert.equal(calls.length, 0)

  failure = response(422, {
    ok: false,
    error: {
      code: 'solid-operation-failed',
      message: '修剪平面把对象整块裁掉，结果为空',
      field: 'plane.origin',
    },
  })
  const clipped = await session.trim('surface-1', goodPlane)
  assert.equal(clipped.ok, false)
  assert.equal(clipped.status, 422)
  assert.equal(clipped.message, '修剪平面把对象整块裁掉，结果为空')
  assert.equal(session.state().lastError, '修剪平面把对象整块裁掉，结果为空')
})

test('清空命令释放缝合/修剪结果（与 M4 结果共用 clearAll）', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.sew]: () =>
      response(200, { ok: true, result: surfaceResult('sew') }),
    [GEO_BREP_ENDPOINTS.trim]: () =>
      response(200, { ok: true, result: surfaceResult('trim') }),
    [GEO_BREP_ENDPOINTS.dispose]: ({ body }) =>
      response(200, { ok: true, disposed: body.brepId !== 'brep-trim-1' }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  await session.sew(['surface-1', 'surface-2'])
  await session.trim('surface-3', { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'negative' })
  assert.equal(session.state().results.length, 2)
  const cleared = await session.clearAll()
  assert.equal(cleared.ok, true)
  assert.equal(cleared.cleared, 2)
  assert.equal(session.state().results.length, 0)
  assert.deepEqual(
    calls
      .filter((call) => call.path === GEO_BREP_ENDPOINTS.dispose)
      .map((call) => call.body.brepId),
    ['brep-sew-1', 'brep-trim-1'],
  )
})

test('validateSewSurfaceIds / validateTrimPlane：与内核同一口径的本地校验', () => {
  assert.deepEqual(validateSewSurfaceIds(['surface-1', 'surface-2']), {
    ok: true,
    surfaceIds: ['surface-1', 'surface-2'],
  })
  assert.equal(validateSewSurfaceIds([]).ok, false)
  assert.equal(validateSewSurfaceIds(['surface-1']).ok, false)
  assert.equal(validateSewSurfaceIds(['surface-1', 'surface-1']).ok, false)
  assert.equal(validateSewSurfaceIds('surface-1').ok, false)

  const plane = validateTrimPlane({
    origin: [2, 0, 0],
    normal: [1, 0, 0],
    keepSide: 'negative',
  })
  assert.equal(plane.ok, true)
  assert.deepEqual(plane.plane, {
    origin: [2, 0, 0],
    normal: [1, 0, 0],
    keepSide: 'negative',
  })
  assert.equal(validateTrimPlane({ origin: [0, 0, 0], normal: [0, 0, 1] }).ok, false)
  assert.equal(
    validateTrimPlane({ origin: [0, 0, 0], normal: [0, 0, 1], keepSide: 'both' }).ok,
    false,
  )
})

test('trimByCurves / previewChain：请求体、结果 kind 自洽、预览结果立即释放', async () => {
  const trimmed = {
    ...surfaceResult('trim'),
    brepId: 'brep-trim-curves-1',
    area: 3.1365484905,
    faceCount: 1,
  }
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.trimCurves]: () => response(200, { ok: true, result: trimmed }),
    [GEO_BREP_ENDPOINTS.chain]: () => response(200, { ok: true, result: { ...trimmed, brepId: 'brep-chain-1' } }),
    [GEO_BREP_ENDPOINTS.dispose]: () => response(200, { ok: true, disposed: true }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.trimByCurves(
    'surface-1',
    [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }],
    'inside',
  )
  assert.equal(result.ok, true)
  assert.equal(result.brepId, 'brep-trim-curves-1')
  assert.deepEqual(calls[0].body, {
    surfaceId: 'surface-1',
    cutters: [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }],
    keep: 'inside',
  })

  const preview = await session.previewChain([
    { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
    { type: 'trim', keep: 'inside', cutters: [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }] },
  ])
  assert.equal(preview.ok, true)
  assert.equal(preview.result.brepId, 'brep-chain-1')
  // 预览不登记到结果列表，并立即 dispose 内核结果。
  assert.equal(session.state().results.some((entry) => entry.brepId === 'brep-chain-1'), false)
  assert.deepEqual(
    calls.filter((call) => call.path === GEO_BREP_ENDPOINTS.dispose).map((call) => call.body.brepId),
    ['brep-chain-1'],
  )
})

test('validateTrimCutters / validateTrimCurveKeep / validateChainSteps：本地拦注定 400 的形态', () => {
  assert.equal(validateTrimCutters([{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }]).ok, true)
  assert.equal(validateTrimCutters([]).ok, false)
  assert.equal(validateTrimCutters('x').ok, false)
  assert.equal(validateTrimCutters([{ points: [[0, 0, 0], [1, 0, 0]] }]).ok, false)
  assert.equal(validateTrimCutters([{ points: [[0, 0, 0], [1, 0, 0], [1, Number.NaN, 0]] }]).ok, false)
  assert.equal(validateTrimCurveKeep('inside').ok, true)
  assert.equal(validateTrimCurveKeep('outside').ok, true)
  assert.equal(validateTrimCurveKeep('positive').ok, false)

  const surface = { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } }
  assert.equal(validateChainSteps([surface, { type: 'sew', sourceCount: 1 }]).ok, false)
  assert.equal(validateChainSteps([surface]).ok, false, '链尾必须是 trim/sew')
  assert.equal(validateChainSteps([surface, { type: 'trim', keep: 'inside', cutters: [] }]).ok, false)
  assert.equal(validateChainSteps([]).ok, false)
})

test('P261 extractFace：一次 POST 带 brepBase64/faceId，返回单面快照；坏参数零请求', async () => {
  const route = GEO_BREP_ENDPOINTS.extractFace
  const snapshot = {
    ok: true,
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: { solid: false, faces: [{ area: 16, triangleCount: 2 }], edges: [] },
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: 2, vertexCount: 4 },
    area: 16,
    bounds: { min: [0, 0, 0], max: [4, 4, 0] },
    valid: true,
  }
  const { fetchImpl, calls } = mockFetch({ [route]: () => response(200, snapshot) })
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.extractFace({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, 1)
  assert.equal(result.ok, true)
  assert.equal(result.brep.dataBase64, 'AAAA')
  assert.equal(result.topology.faces[0].triangleCount, 2)
  assert.deepEqual(calls[0], {
    path: route,
    method: 'POST',
    body: { codec: 'occt-brep@1', dataBase64: 'AAAA', faceId: 1 },
  })

  // 本地校验：空 base64 / 负 faceIndex 不发请求。
  assert.equal((await session.extractFace('', 0)).ok, false)
  assert.equal((await session.extractFace('AAAA', -1)).ok, false)
  assert.equal(calls.length, 1)
  session.release?.()
})

test('P266 extractFaces/splitFaces：多面走一个请求，面号升序去重；坏参数零请求', async () => {
  const snapshot = (faceCount) => ({
    ok: true,
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: { solid: false, faces: Array.from({ length: faceCount }, () => ({ area: 16, triangleCount: 2 })), edges: [] },
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: faceCount * 2, vertexCount: 4 },
    area: 16 * faceCount,
    bounds: { min: [0, 0, 0], max: [4, 4, 0] },
    valid: true,
  })
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.extractFaces]: () => response(200, snapshot(2)),
    [GEO_BREP_ENDPOINTS.split]: () =>
      response(200, {
        ok: true,
        parts: [
          { faceIds: [0], snapshot: snapshot(1) },
          { faceIds: [1], snapshot: snapshot(1) },
        ],
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const extracted = await session.extractFaces({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, [2, 0])
  assert.equal(extracted.ok, true)
  // 面号本地升序：请求体与文档 editHistory 的 faces 口径一致。
  assert.deepEqual(calls[0].body, { codec: 'occt-brep@1', dataBase64: 'AAAA', faceIds: [0, 2] })

  const split = await session.splitFaces({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, [[1], [0]])
  assert.equal(split.ok, true)
  assert.equal(split.parts.length, 2)
  assert.deepEqual(split.parts[0].faceIds, [0])
  assert.equal(split.parts[1].topology.faces.length, 1)
  assert.deepEqual(calls[1].body, { codec: 'occt-brep@1', dataBase64: 'AAAA', faceGroups: [[1], [0]] })

  const before = calls.length
  assert.equal((await session.extractFaces({ codec: 'occt-brep@1', dataBase64: '' }, [0])).ok, false)
  assert.equal((await session.extractFaces({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, [])).ok, false)
  assert.equal((await session.extractFaces({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, [1, 1])).ok, false)
  assert.equal((await session.splitFaces({ codec: 'occt-brep@1', dataBase64: 'AAAA' }, [])).ok, false)
  assert.equal(calls.length, before, '坏参数不发请求')
  session.release?.()
})

test('P266 recaptureSnapshot：restore → snapshot → dispose 一次走完，临时 id 不外泄', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.restore]: () =>
      response(200, {
        ok: true,
        result: { brepId: 'brep-restore-1', kind: 'polysurface', area: 32, bounds: { min: [0, 0, 0], max: [8, 4, 0] }, faceCount: 2, valid: true },
      }),
    [GEO_BREP_ENDPOINTS.snapshot]: () =>
      response(200, {
        ok: true,
        brep: { codec: 'occt-brep@1', dataBase64: 'BBBB' },
        topology: { solid: false, faces: [{ area: 16, triangleCount: 2 }, { area: 16, triangleCount: 2 }], edges: [] },
        mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: 4, vertexCount: 4 },
        area: 32,
        bounds: { min: [0, 0, 0], max: [8, 4, 0] },
        valid: true,
      }),
    [GEO_BREP_ENDPOINTS.dispose]: () => response(200, { ok: true, disposed: true }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const captured = await session.recaptureSnapshot({ codec: 'occt-brep@1', dataBase64: 'AAAA' })
  assert.equal(captured.ok, true)
  assert.equal(captured.snapshot.brep.dataBase64, 'BBBB')
  assert.deepEqual(
    calls.map((call) => call.path),
    [GEO_BREP_ENDPOINTS.restore, GEO_BREP_ENDPOINTS.snapshot, GEO_BREP_ENDPOINTS.dispose],
  )
  // 临时结果不进结果列表（重建不产生可显示的 brep 结果）。
  assert.equal(session.state().results.length, 0)
  assert.equal((await session.recaptureSnapshot({ codec: 'occt-brep@1', dataBase64: '' })).ok, false)
  session.release?.()
})

test('P266 recaptureSnapshot：捕获失败也释放临时 brep-N（不留内核垃圾）', async () => {
  const { fetchImpl, calls } = mockFetch({
    [GEO_BREP_ENDPOINTS.restore]: () =>
      response(200, { ok: true, result: { brepId: 'brep-restore-2', kind: 'polysurface', area: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] }, faceCount: 0, valid: false } }),
    [GEO_BREP_ENDPOINTS.snapshot]: () =>
      response(422, { ok: false, error: { code: 'solid-operation-failed', message: 'BRep 读取失败' } }),
    [GEO_BREP_ENDPOINTS.dispose]: () => response(200, { ok: true, disposed: true }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const captured = await session.recaptureSnapshot({ codec: 'occt-brep@1', dataBase64: 'AAAA' })
  assert.equal(captured.ok, false)
  assert.equal(captured.message, 'BRep 读取失败')
  assert.deepEqual(
    calls.map((call) => call.path),
    [GEO_BREP_ENDPOINTS.restore, GEO_BREP_ENDPOINTS.snapshot, GEO_BREP_ENDPOINTS.dispose],
  )
  session.release?.()
})

/* ─────────────── P269：原生边圆角（status + fillet-edges） ─────────────── */

test('refreshNativeStatus：GET /api/native/brep/status，可用性与 brepFillet 归一化', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/api/native/brep/status': () =>
      response(200, {
        ok: true,
        available: true,
        brepFillet: true,
        meshToBrep: true,
        occtVersion: '7.9.1',
        binPath: '/tmp/sidecar',
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  assert.equal(session.state().nativeStatus, null, '没查过时是 null（命令显示"正在读取…"）')
  const result = await session.refreshNativeStatus()
  assert.equal(result.ok, true)
  assert.equal(result.status.available, true)
  assert.equal(result.status.brepFillet, true)
  assert.equal(session.state().nativeStatus.brepFillet, true)
  assert.equal(session.state().nativeError, null)
  assert.deepEqual(calls.map((call) => call.path), ['/api/native/brep/status'])
  session.release()
})

test('refreshNativeStatus：无 binary 是值（available=false + 原因），不是抛异常', async () => {
  const { fetchImpl } = mockFetch({
    '/api/native/brep/status': () =>
      response(200, {
        ok: true,
        available: false,
        brepFillet: false,
        reason: 'BIO_OCCT_NATIVE_BIN 未设置',
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.refreshNativeStatus()
  assert.equal(result.ok, true)
  assert.equal(result.status.available, false)
  assert.equal(result.status.brepFillet, false)
  assert.match(session.state().nativeStatus.reason, /BIO_OCCT_NATIVE_BIN/)
  session.release()
})

test('refreshNativeStatus：网络失败也记成不可用 + 原文，命令应被禁用', async () => {
  const { fetchImpl } = mockFetch({})
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.refreshNativeStatus()
  assert.equal(result.ok, false)
  assert.equal(session.state().nativeStatus.available, false)
  assert.equal(session.state().nativeStatus.brepFillet, false)
  assert.equal(session.state().nativeStatus.brepUntrim, false)
  assert.ok(session.state().nativeError.length > 0)
  session.release()
})

test('filletEdges：POST brepBase64/edgeIndices/radius，返回与 snapshot 同形', async () => {
  const snapshot = {
    brep: { codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' },
    topology: { solid: false, faces: [{ area: 0.5, triangleCount: 1 }], edges: [] },
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: 1, vertexCount: 3 },
    area: 0.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  }
  const { fetchImpl, calls } = mockFetch({
    '/api/native/brep/fillet-edges': () => response(200, { ok: true, snapshot }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.filletEdges({ codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' }, { edgeIndices: [0, 2], radius: 0.1 })
  assert.equal(result.ok, true)
  assert.equal(result.snapshot.brep.dataBase64, snapshot.brep.dataBase64)
  assert.deepEqual(calls[0].body, {
    codec: 'occt-brep@1',
    dataBase64: 'Q0FTQ0FERQ==',
    edgeIndices: [0, 2],
    radius: 0.1,
  })
  session.release()
})

test('untrimFace：POST brepBase64/faceId，返回与 snapshot 同形', async () => {
  const snapshot = {
    brep: { codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' },
    topology: { solid: false, faces: [{ area: 1.5, triangleCount: 2 }], edges: [] },
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: 2, vertexCount: 3 },
    area: 1.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
    faceId: 0,
    previousFaceArea: 0.5,
    newFaceArea: 1.5,
    closed: false,
    freeEdgeCount: 4,
    sewApplied: true,
  }
  const { fetchImpl, calls } = mockFetch({
    '/api/native/brep/untrim-face': () => response(200, { ok: true, snapshot }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const result = await session.untrimFace({ codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' }, 0, { tolerance: 1e-4 })
  assert.equal(result.ok, true)
  assert.equal(result.snapshot.brep.dataBase64, snapshot.brep.dataBase64)
  assert.deepEqual(calls[0].body, {
    codec: 'occt-brep@1',
    dataBase64: 'Q0FTQ0FERQ==',
    faceId: 0,
    tolerance: 1e-4,
  })
  session.release()
})

test('untrimFace：非法输入本地拒绝（零请求）；内核失败原文透出', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/api/native/brep/untrim-face': () =>
      response(422, {
        ok: false,
        error: {
          code: 'solid-operation-failed',
          message: '第 0 张面已经是自然参数域，无需反修剪',
        },
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const OK_BREP = { codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' }
  for (const [brep, faceId] of [
    [{ ...OK_BREP, dataBase64: '' }, 0],
    [OK_BREP, -1],
    [OK_BREP, 1.5],
    [OK_BREP, Number.NaN],
  ]) {
    const rejected = await session.untrimFace(brep, faceId)
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'brep-invalid-parameter')
  }
  assert.equal(calls.length, 0, '本地拒绝不发请求')
  const failed = await session.untrimFace(OK_BREP, 0)
  assert.equal(failed.ok, false)
  assert.match(failed.message, /自然参数域/)
  session.release()
})

test('filletEdges：非法输入本地拒绝（零请求）；内核失败原文透出', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/api/native/brep/fillet-edges': () =>
      response(422, {
        ok: false,
        error: { code: 'solid-operation-failed', message: '倒圆角失败：半径过大' },
      }),
  })
  const session = createGeoBrepSession({ fetchImpl })
  const OK_BREP = { codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' }
  for (const [brep, request] of [
    [{ ...OK_BREP, dataBase64: '' }, { edgeIndices: [0], radius: 0.1 }],
    [OK_BREP, { edgeIndices: [], radius: 0.1 }],
    [OK_BREP, { edgeIndices: [0], radius: 0 }],
  ]) {
    const rejected = await session.filletEdges(brep, request)
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'brep-invalid-parameter')
  }
  assert.equal(calls.length, 0, '本地拒绝不发请求')
  const failed = await session.filletEdges({ codec: 'occt-brep@1', dataBase64: 'Q0FTQ0FERQ==' }, { edgeIndices: [0], radius: 9 })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /半径过大/)
  session.release()
})
