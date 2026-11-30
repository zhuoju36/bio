/**
 * 曲线内核会话测试（Node + mock fetch，不加载 three / DOM）。
 *
 * 钉住 P174/M2b 的客户端契约：
 *  - 文档曲线 → GET curve-spec → 建 base → 重放 trim/offset → 内核 curveId；
 *  - **base 建一次**：共享同一 base 的 trimmed/offset 不重复建；定义哈希命中零请求；
 *  - 点移动/参数变化 → dispose 旧链并重建；删除对象/卸载 dispose；
 *  - 求交返回内核交点；内核 503/422/网络错误的 message 原样进结果，不伪造交点；
 *  - line/polyline 不可内核化，直接给可操作原因且不发请求。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoCurveSession,
  curveDefinitionSignature,
  GEO_CURVE_ENDPOINTS,
} from '../geo-curve-session.js'

const CIRCLE_SPEC = { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 }
const CIRCLE_INFO = {
  curveId: 'curve-1',
  kind: 'circle',
  length: 4 * Math.PI,
  bounds: { min: [-2, -2, 0], max: [2, 2, 0] },
}

function makeDocument(point = [0, 0, 0], trimEnd = 0.5) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 1, curve: 2, surface: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', point },
      { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
      { kind: 'trimmed-curve', id: 'cv-2', source: 'cv-1', start: 0, end: trimEnd },
    ],
  }
}

const KNOT_EDIT_PAYLOAD = {
  ok: true,
  curveId: 'curve-1',
  controlPoints: {
    degree: 2,
    rational: false,
    periodic: false,
    poles: [
      [0, 0, 0],
      [1, 1, 0],
      [2, 1, 0],
      [4, 0, 0],
    ],
    weights: null,
    knots: [0, 0.5, 1],
    multiplicities: [3, 1, 3],
  },
  info: {
    length: 12.5,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
  },
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (body === undefined) throw new Error('no json')
      return body
    },
  }
}

/**
 * mock fetch：按路径分发，记录 `{path, method, body}`。
 *
 * `options` 可以覆盖任一步骤的响应，用来测 503/422 与坏响应。
 */
function mockFetch(options = {}) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { path, method: init.method ?? 'GET', body }
    calls.push(call)
    if (path.startsWith(GEO_CURVE_ENDPOINTS.spec)) {
      const objectId = new URL(`http://x${path}`).searchParams.get('objectId')
      if (options.specError !== undefined) return options.specError
      if (options.steps !== undefined) return response(200, { ok: true, steps: options.steps })
      const steps =
        objectId === 'cv-2'
          ? [
              { type: 'base', spec: CIRCLE_SPEC },
              { type: 'trim', start: 0, end: 0.5 },
            ]
          : [{ type: 'base', spec: CIRCLE_SPEC }]
      return response(200, { ok: true, objectId, steps })
    }
    if (path === GEO_CURVE_ENDPOINTS.create) {
      if (options.createError !== undefined) return options.createError
      return response(200, { ok: true, curve: CIRCLE_INFO })
    }
    if (path === GEO_CURVE_ENDPOINTS.trim) {
      if (options.trimError !== undefined) return options.trimError
      return response(200, {
        ok: true,
        segment: {
          curveId: 'curve-2',
          kind: 'circle',
          length: 2 * Math.PI,
          bounds: { min: [-2, 0, 0], max: [2, 2, 0] },
          parameterRange: [body.start, body.end],
        },
      })
    }
    if (path === GEO_CURVE_ENDPOINTS.offset) {
      if (options.offsetError !== undefined) return options.offsetError
      return response(200, {
        ok: true,
        curve: { curveId: 'curve-3', kind: 'circle', length: 5 * Math.PI },
      })
    }
    if (path === GEO_CURVE_ENDPOINTS.divide) {
      if (options.divideError !== undefined) return options.divideError
      return response(200, {
        ok: true,
        division: options.division ?? {
          points: [
            { point: [2, 0, 0], parameter: 0 },
            { point: [0, 2, 0], parameter: 0.25 },
          ],
          segments: body.request.segments ?? 4,
          length: 4 * Math.PI,
          remainder: 0,
          closed: true,
        },
      })
    }
    if (path === GEO_CURVE_ENDPOINTS.intersect) {
      if (options.intersectError !== undefined) return options.intersectError
      return response(200, {
        ok: true,
        intersections: options.intersections ?? [
          { point: [1, 0, 0], parameterA: 0.25, parameterB: 0.5, separation: 1e-14 },
        ],
      })
    }
    if (path === GEO_CURVE_ENDPOINTS.project) {
      if (options.projectError !== undefined) return options.projectError
      const projection =
        options.projection === undefined
          ? { point: [2, 0, 0], distance: 1, parameter: 0.25 }
          : options.projection
      // null 表示服务端返回了缺字段的坏结果（只有 ok:true，没有投影字段）。
      return response(200, projection === null ? { ok: true } : { ok: true, ...projection })
    }
    if (
      path === GEO_CURVE_ENDPOINTS.insertKnot ||
      path === GEO_CURVE_ENDPOINTS.removeKnot
    ) {
      const error =
        path === GEO_CURVE_ENDPOINTS.insertKnot ? options.insertKnotError : options.removeKnotError
      if (error !== undefined) return error
      const payload =
        options.knotEdit === undefined ? KNOT_EDIT_PAYLOAD : options.knotEdit
      return response(200, payload)
    }
    if (path === GEO_CURVE_ENDPOINTS.dispose) {
      return response(200, { ok: true, disposed: true })
    }
    return response(404, { ok: false, error: { code: 'curve-not-found', message: `没有 ${path}` } })
  }
  const paths = () => calls.map((call) => call.path)
  return { fetchImpl, calls, paths }
}

test('求交：base 建一次、trim 重放、内核精确求交；定义哈希命中零请求', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeDocument()
  await session.sync(document)
  assert.equal(mock.calls.length, 0, 'sync 不预热内核曲线')

  const result = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(result.ok, true)
  assert.equal(result.intersections.length, 1)
  assert.deepEqual(result.intersections[0].point, [1, 0, 0])
  assert.equal(result.intersections[0].parameterA, 0.25)
  assert.equal(result.curveA, 'curve-1')
  assert.equal(result.curveB, 'curve-2')

  // 顺序：cv-1 spec → 建 base → cv-2 spec → trim → intersect；base 只建一次。
  assert.deepEqual(mock.paths(), [
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`,
    GEO_CURVE_ENDPOINTS.create,
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-2`,
    GEO_CURVE_ENDPOINTS.trim,
    GEO_CURVE_ENDPOINTS.intersect,
  ])
  assert.equal(mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length, 1)
  assert.deepEqual(mock.calls[3].body, { curveId: 'curve-1', start: 0, end: 0.5 })
  assert.deepEqual(mock.calls[4].body, { a: 'curve-1', b: 'curve-2' })

  const states = session.state()
  assert.equal(states.length, 2)
  const byId = Object.fromEntries(states.map((state) => [state.objectId, state]))
  assert.equal(byId['cv-1'].curveId, 'curve-1')
  assert.equal(byId['cv-2'].curveId, 'curve-2')
  assert.equal(byId['cv-1'].loading, false)
  assert.equal(byId['cv-1'].error, null)
  assert.equal(session.getKernelCurveId('cv-2'), 'curve-2')

  // 第二次求交：两条曲线都有缓存，只发 intersect；sync 同一份文档零请求。
  const again = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(again.ok, true)
  assert.equal(mock.paths().length, 6)
  assert.equal(mock.calls[5].path, GEO_CURVE_ENDPOINTS.intersect)
  await session.sync(document)
  assert.equal(mock.paths().length, 6, '定义未变时 sync 不发请求')
})

test('链式 offset(trim(circle))：base 复用，按从内到外重放 trim → offset', async () => {
  const mock = mockFetch({
    steps: [
      { type: 'base', spec: CIRCLE_SPEC },
      { type: 'trim', start: 0.25, end: 0.75 },
      { type: 'offset', distance: 0.5 },
    ],
  })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeDocument()
  document.objects.push({
    kind: 'offset-curve',
    id: 'cv-3',
    source: 'cv-2',
    distance: 0.5,
  })
  document.counters.curve = 3
  await session.sync(document)

  const result = await session.intersectObjects('cv-3', 'cv-1')
  assert.equal(result.ok, true)
  assert.equal(mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length, 1)
  const trimIndex = mock.paths().indexOf(GEO_CURVE_ENDPOINTS.trim)
  const offsetIndex = mock.paths().indexOf(GEO_CURVE_ENDPOINTS.offset)
  assert.ok(trimIndex >= 0 && offsetIndex > trimIndex, '先 trim 后 offset')
  assert.deepEqual(mock.calls[trimIndex].body, { curveId: 'curve-1', start: 0.25, end: 0.75 })
  assert.deepEqual(mock.calls[offsetIndex].body, { curveId: 'curve-2', distance: 0.5 })
  assert.equal(session.getKernelCurveId('cv-3'), 'curve-3')
})

test('内核不可用（503）：message 原文进入结果与状态，不伪造交点', async () => {
  const unavailable = response(503, {
    ok: false,
    error: {
      code: 'solid-kernel-unavailable',
      message: '三维内核未就绪：缺少 OCCT wasm（请检查 opencascade.js 产物）',
    },
  })
  const mock = mockFetch({ createError: unavailable })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeDocument())

  const result = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'solid-kernel-unavailable')
  assert.equal(result.message, '三维内核未就绪：缺少 OCCT wasm（请检查 opencascade.js 产物）')
  assert.equal(result.intersections, undefined)
  const state = session.getInfo('cv-1')
  assert.equal(state.error, result.message)
  assert.equal(state.loading, false)
  assert.equal(state.hasCurve, false)
})

test('内核 422：trim 失败原文进结果；同一份坏定义 sync 不重试成请求风暴', async () => {
  const mock = mockFetch({
    trimError: response(422, {
      ok: false,
      error: { code: 'solid-operation-failed', message: 'Geom_TrimmedCurve 构造失败' },
    }),
  })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeDocument()
  await session.sync(document)

  const result = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'solid-operation-failed')
  assert.equal(result.message, 'Geom_TrimmedCurve 构造失败')
  const requests = mock.calls.length
  await session.sync(document)
  await session.sync(document)
  assert.equal(mock.calls.length, requests, '错误记录按签名缓存，不重复请求')

  // retry 显式清掉错误并重试（仍然失败，但会重新发请求）。
  const retried = await session.retry()
  assert.equal(retried.ok, true)
  assert.equal(mock.calls.length > requests, true)
  assert.match(session.getInfo('cv-2').error, /Geom_TrimmedCurve/)
})

test('定义变化 / 删除对象 / disposeAll：释放旧内核曲线与共享 base', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeDocument()
  await session.sync(document)
  await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(session.state().length, 2)

  // 点移动 → 两条链的签名都变：trim 段与其共享 base 都被释放。
  await session.sync(makeDocument([5, 0, 0]))
  assert.equal(session.state().length, 0)
  const disposed = mock.calls
    .filter((call) => call.path === GEO_CURVE_ENDPOINTS.dispose)
    .map((call) => call.body.curveId)
  assert.deepEqual(new Set(disposed), new Set(['curve-1', 'curve-2']))

  // 重新求交会重建（base 重新 create）。
  const before = mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length
  const rebuilt = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(rebuilt.ok, true)
  assert.equal(
    mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length,
    before + 1,
  )

  // 只删除 cv-2：只释放它的 trim 段，共享 base 还有 cv-1 引用，不释放。
  // 文档沿用上一步的点位置，否则 cv-1 也会因为“点移动”被释放。
  const withoutTrim = makeDocument([5, 0, 0])
  withoutTrim.objects = withoutTrim.objects.filter((object) => object.id !== 'cv-2')
  await session.sync(withoutTrim)
  assert.equal(session.getInfo('cv-2'), undefined)
  assert.equal(session.getKernelCurveId('cv-1'), 'curve-1')

  // disposeAll：base 在最后一个引用释放时被 dispose。
  await session.disposeAll()
  assert.equal(session.state().length, 0)
  const finalDisposed = mock.calls
    .filter((call) => call.path === GEO_CURVE_ENDPOINTS.dispose)
    .map((call) => call.body.curveId)
  assert.ok(finalDisposed.includes('curve-1'), JSON.stringify(finalDisposed))
})

test('不可内核化 / 参数错误：直接给可操作原因，不发请求', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeDocument()
  document.objects.push({ kind: 'line', id: 'cv-9', start: 'pt-1', end: 'pt-1' })
  await session.sync(document)

  const line = await session.intersectObjects('cv-9', 'cv-1')
  assert.equal(line.ok, false)
  assert.equal(line.code, 'curve-not-kernelizable')
  assert.match(line.message, /line/)
  assert.match(line.message, /精确直线\/折线曲线/)
  assert.equal(mock.calls.length, 0)

  const same = await session.intersectObjects('cv-1', 'cv-1')
  assert.equal(same.ok, false)
  assert.equal(same.code, 'curve-invalid-parameter')
  const missing = await session.intersectObjects('cv-1', 'cv-99')
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'curve-not-found')
  assert.equal(mock.calls.length, 0)
})

test('坏 curve-spec 响应：判定为 curve-invalid-response，不重放半条链', async () => {
  const mock = mockFetch({ steps: [] })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeDocument())
  const result = await session.intersectObjects('cv-1', 'cv-2')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'curve-invalid-response')
  assert.match(result.message, /curve-spec/)
  assert.equal(mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length, 0)
  assert.equal(session.getInfo('cv-1').error, result.message)
})

test('curveDefinitionSignature：点移动/trim 参数变化会变，line 返回 null', () => {
  const document = makeDocument()
  const circle = document.objects.find((object) => object.id === 'cv-1')
  const trimmed = document.objects.find((object) => object.id === 'cv-2')
  const circleSignature = curveDefinitionSignature(document, circle)
  const trimmedSignature = curveDefinitionSignature(document, trimmed)
  assert.equal(typeof circleSignature, 'string')
  assert.equal(typeof trimmedSignature, 'string')
  assert.notEqual(circleSignature, trimmedSignature)
  const movedDocument = makeDocument([0, 1, 0])
  assert.notEqual(
    curveDefinitionSignature(movedDocument, movedDocument.objects.find((object) => object.id === 'cv-1')),
    circleSignature,
  )
  const changedTrim = makeDocument([0, 0, 0], 0.75).objects.find((object) => object.id === 'cv-2')
  assert.notEqual(curveDefinitionSignature(makeDocument([0, 0, 0], 0.75), changedTrim), trimmedSignature)
  assert.equal(curveDefinitionSignature(document, { kind: 'line', id: 'cv-9' }), null)
})

test('投影：base 复用、请求体 {curveId,point}、坏结果/内核错误不伪造投影', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeDocument())

  const projected = await session.projectPointToCurve('cv-1', [3, 0, 0])
  assert.equal(projected.ok, true)
  assert.deepEqual(projected.projection, { point: [2, 0, 0], distance: 1, parameter: 0.25 })
  assert.equal(projected.curveId, 'curve-1')
  // 顺序：curve-spec → 建 base → POST /project；请求体是内核 curveId + 目标点。
  assert.deepEqual(mock.paths(), [
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`,
    GEO_CURVE_ENDPOINTS.create,
    GEO_CURVE_ENDPOINTS.project,
  ])
  assert.deepEqual(mock.calls[2].body, { curveId: 'curve-1', point: [3, 0, 0] })

  // 同一曲线再投影：命中定义缓存，只发 project，不重建 base。
  const again = await session.projectPointToCurve('cv-1', [0, 3, 0])
  assert.equal(again.ok, true)
  assert.equal(
    mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.create).length,
    1,
  )

  // line/polyline 不可内核化：可操作原因，且不发任何请求。
  const withLine = makeDocument()
  withLine.objects.push({ kind: 'line', id: 'cv-9', start: 'pt-1', end: 'pt-1' })
  await session.sync(withLine)
  const requestsBefore = mock.calls.length
  const line = await session.projectPointToCurve('cv-9', [0, 0, 0])
  assert.equal(line.ok, false)
  assert.equal(line.code, 'curve-not-kernelizable')
  assert.match(line.message, /精确直线\/折线曲线/)
  assert.equal(mock.calls.length, requestsBefore)

  // 参数错误：坏坐标/缺 id/未知对象都直接失败，不伪造结果。
  const badPoint = await session.projectPointToCurve('cv-1', [0, Number.NaN, 0])
  assert.equal(badPoint.code, 'curve-invalid-parameter')
  const missing = await session.projectPointToCurve('cv-99', [0, 0, 0])
  assert.equal(missing.code, 'curve-not-found')
})

test('投影：内核 422 原文透出；坏响应判 curve-invalid-response', async () => {
  const failed = createGeoCurveSession({
    fetchImpl: mockFetch({
      projectError: response(422, {
        ok: false,
        error: { code: 'solid-operation-failed', message: 'GeomAPI_ProjectPointOnCurve 失败' },
      }),
    }).fetchImpl,
  })
  await failed.sync(makeDocument())
  const failure = await failed.projectPointToCurve('cv-1', [0, 0, 0])
  assert.equal(failure.ok, false)
  assert.equal(failure.code, 'solid-operation-failed')
  assert.equal(failure.message, 'GeomAPI_ProjectPointOnCurve 失败')
  assert.equal(failure.projection, undefined)

  const broken = createGeoCurveSession({
    fetchImpl: mockFetch({ projection: { point: [1, 2, 3], distance: 0 } }).fetchImpl,
  })
  await broken.sync(makeDocument())
  const invalid = await broken.projectPointToCurve('cv-1', [0, 0, 0])
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'curve-invalid-response')
  assert.match(invalid.message, /投影结果不完整/)
})

/* ─────────────────── 真 NURBS 曲线（阶段 B） ─────────────────── */

/** 非周期二次 NURBS：3 极点、knots [0,1]、mults [3,3]（与内核 spec 同形）。 */
const NURBS_SPEC = {
  kind: 'nurbs',
  degree: 2,
  poles: [
    [0, 0, 0],
    [2, 2, 0],
    [4, 0, 0],
  ],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

function makeNurbsDocument(weights) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 1, surface: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [2, 2, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      {
        kind: 'nurbs-curve',
        id: 'cv-1',
        degree: 2,
        controlPoints: ['pt-1', 'pt-2', 'pt-3'],
        ...(weights === undefined ? {} : { weights }),
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    ],
  }
}

test('NURBS：定义签名包含 degree/极点/权重/节点，ensure 把 kind=nurbs 交给内核', async () => {
  const plain = makeNurbsDocument()
  const signature = curveDefinitionSignature(plain, plain.objects[3])
  assert.match(signature, /^nurbs\|2\|/)
  assert.match(signature, /\[0,0,0\]/)
  assert.match(signature, /none\|/)
  const weighted = makeNurbsDocument([1, 0.5, 1])
  assert.notEqual(curveDefinitionSignature(weighted, weighted.objects[3]), signature)
  const moved = makeNurbsDocument()
  moved.objects[1].point = [2, 5, 0]
  assert.notEqual(curveDefinitionSignature(moved, moved.objects[3]), signature)

  const mock = mockFetch({ steps: [{ type: 'base', spec: NURBS_SPEC }] })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(plain)
  const projected = await session.projectPointToCurve('cv-1', [1, 1, 0])
  assert.equal(projected.ok, true)
  assert.deepEqual(mock.paths(), [
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`,
    GEO_CURVE_ENDPOINTS.create,
    GEO_CURVE_ENDPOINTS.project,
  ])
  assert.deepEqual(mock.calls[1].body, NURBS_SPEC)
  assert.equal(projected.curveId, 'curve-1')
})

test('节点编辑：insert/remove 先 ensure 内核曲线，再归一化 controlPoints/info', async () => {
  const document = makeNurbsDocument()
  const mock = mockFetch({ steps: [{ type: 'base', spec: NURBS_SPEC }] })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(document)

  const inserted = await session.insertKnot('cv-1', 0.5)
  assert.equal(inserted.ok, true)
  assert.equal(inserted.curveId, 'curve-1')
  assert.equal(inserted.controlPoints.degree, 2)
  assert.equal(inserted.controlPoints.rational, false)
  assert.equal(inserted.controlPoints.periodic, false)
  assert.equal(inserted.controlPoints.poles.length, 4)
  assert.equal(inserted.controlPoints.weights, null)
  assert.deepEqual(inserted.controlPoints.knots, [0, 0.5, 1])
  assert.deepEqual(inserted.controlPoints.multiplicities, [3, 1, 3])
  assert.equal(inserted.info.length, 12.5)
  // 请求体带的是**内核 curveId**（curve-1），不是文档对象 id（cv-1）。
  assert.deepEqual(mock.paths(), [
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`,
    GEO_CURVE_ENDPOINTS.create,
    GEO_CURVE_ENDPOINTS.insertKnot,
  ])
  assert.deepEqual(mock.calls[2].body, { curveId: 'curve-1', u: 0.5 })

  const withTimes = await session.insertKnot('cv-1', 0.25, 2)
  assert.equal(withTimes.ok, true)
  assert.deepEqual(mock.calls[3].body, { curveId: 'curve-1', u: 0.25, times: 2 })

  const removed = await session.removeKnot('cv-1', 2, 1)
  assert.equal(removed.ok, true)
  assert.deepEqual(mock.calls[4].body, { curveId: 'curve-1', index: 2, times: 1 })
  assert.equal(removed.controlPoints.poles.length, 4)
})

test('节点编辑：只接受 NURBS；样条给“先转 NURBS”，非有限参数不发请求', async () => {
  const mock = mockFetch({ steps: [{ type: 'base', spec: NURBS_SPEC }] })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  const document = makeNurbsDocument()
  document.objects.push({
    kind: 'spline',
    id: 'cv-spline',
    fitPoints: ['pt-1', 'pt-2', 'pt-3'],
    closed: false,
  })
  document.objects.push({ kind: 'line', id: 'cv-line', start: 'pt-1', end: 'pt-2' })
  document.counters.curve = 3
  await session.sync(document)

  const spline = await session.insertKnot('cv-spline', 0.5)
  assert.equal(spline.ok, false)
  assert.equal(spline.code, 'curve-not-nurbs')
  assert.match(spline.message, /先转为 NURBS/)
  const line = await session.removeKnot('cv-line', 2)
  assert.equal(line.ok, false)
  assert.equal(line.code, 'curve-not-nurbs')
  assert.match(line.message, /只支持 NURBS/)
  // 客户端参数校验同样零请求。
  const badU = await session.insertKnot('cv-1', Number.NaN)
  assert.equal(badU.code, 'curve-invalid-parameter')
  const badTimes = await session.insertKnot('cv-1', 0.5, 1.5)
  assert.equal(badTimes.code, 'curve-invalid-parameter')
  const badIndex = await session.removeKnot('cv-1', 0)
  assert.equal(badIndex.code, 'curve-invalid-parameter')
  assert.equal(mock.calls.length, 0, '上述失败都不该发请求')
})

test('节点编辑：内核 400/422 原文透出；坏响应归为 curve-invalid-response', async () => {
  const rejected = createGeoCurveSession({
    fetchImpl: mockFetch({
      steps: [{ type: 'base', spec: NURBS_SPEC }],
      insertKnotError: response(400, {
        ok: false,
        error: { code: 'solid-invalid-parameter', message: 'u 必须在参数区间内部', field: 'u' },
      }),
    }).fetchImpl,
  })
  await rejected.sync(makeNurbsDocument())
  const failure = await rejected.insertKnot('cv-1', 0.5)
  assert.equal(failure.ok, false)
  assert.equal(failure.code, 'solid-invalid-parameter')
  assert.equal(failure.message, 'u 必须在参数区间内部')
  assert.equal(failure.field, 'u')

  const failed = createGeoCurveSession({
    fetchImpl: mockFetch({
      steps: [{ type: 'base', spec: NURBS_SPEC }],
      removeKnotError: response(422, {
        ok: false,
        error: { code: 'solid-operation-failed', message: 'RemoveKnot 无法保持曲线几何' },
      }),
    }).fetchImpl,
  })
  await failed.sync(makeNurbsDocument())
  const removeFailure = await failed.removeKnot('cv-1', 2)
  assert.equal(removeFailure.code, 'solid-operation-failed')
  assert.match(removeFailure.message, /无法保持曲线几何/)

  const broken = createGeoCurveSession({
    fetchImpl: mockFetch({
      steps: [{ type: 'base', spec: NURBS_SPEC }],
      knotEdit: { ok: true, curveId: 'curve-1', controlPoints: { degree: 2 }, info: {} },
    }).fetchImpl,
  })
  await broken.sync(makeNurbsDocument())
  const malformed = await broken.insertKnot('cv-1', 0.5)
  assert.equal(malformed.ok, false)
  assert.equal(malformed.code, 'curve-invalid-response')
  assert.match(malformed.message, /节点插入结果不完整/)
})

test('节点编辑失败后 invalidate：释放已编辑的内核曲线，下次操作重建而不是命中旧哈希', async () => {
  const mock = mockFetch({ steps: [{ type: 'base', spec: NURBS_SPEC }] })
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeNurbsDocument())

  const inserted = await session.insertKnot('cv-1', 0.5)
  assert.equal(inserted.ok, true)
  assert.equal(session.state().length, 1)
  const invalidated = await session.invalidate('cv-1')
  assert.equal(invalidated.ok, true)
  assert.equal(invalidated.invalidated, true)
  assert.equal(session.state().length, 0)
  // 释放时 dispose 掉已编辑的 curveId。
  assert.ok(mock.paths().includes(GEO_CURVE_ENDPOINTS.dispose))
  const noop = await session.invalidate('cv-1')
  assert.equal(noop.invalidated, false)

  // 再操作会重新 curve-spec + create，而不是复用刚释放的那条曲线。
  const before = mock.calls.length
  const projected = await session.projectPointToCurve('cv-1', [1, 1, 0])
  assert.equal(projected.ok, true)
  assert.ok(mock.calls.length > before)
  assert.equal(mock.calls[before].path, `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`)
})

test('等分：先 ensure 内核曲线再 POST divide；只读、不建曲线、参数本地先拦', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeDocument())

  const divided = await session.divideObject('cv-1', { segments: 4 })
  assert.equal(divided.ok, true)
  assert.equal(divided.division.segments, 4)
  assert.equal(divided.division.points.length, 2)
  assert.deepEqual(mock.paths(), [
    `${GEO_CURVE_ENDPOINTS.spec}?objectId=cv-1`,
    GEO_CURVE_ENDPOINTS.create,
    GEO_CURVE_ENDPOINTS.divide,
  ])
  assert.deepEqual(mock.calls[2].body, { curveId: 'curve-1', request: { segments: 4 } })

  // 本地先拦：非法参数/line 不可内核化时不发 divide 请求。
  const before = mock.calls.length
  for (const request of [
    { segments: 0 },
    { segments: 2.5 },
    { distance: 0 },
    { distance: -1 },
    { segments: 4, distance: 1 },
    {},
  ]) {
    const rejected = await session.divideObject('cv-1', request)
    assert.equal(rejected.ok, false, JSON.stringify(request))
    assert.equal(rejected.code, 'curve-invalid-parameter')
  }
  assert.equal(mock.calls.length, before)

  const lineDocument = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 1, surface: 0 },
    objects: [{ kind: 'line', id: 'ln-1', start: [0, 0, 0], end: [1, 0, 0] }],
  }
  await session.sync(lineDocument)
  const notKernel = await session.divideObject('ln-1', { segments: 2 })
  assert.equal(notKernel.ok, false)
  assert.equal(notKernel.code, 'curve-not-kernelizable')
  assert.match(notKernel.message, /不能走内核等分/)

  // 内核失败原文透出，不伪造 division。
  await session.sync(makeDocument())
  const broken = createGeoCurveSession({
    fetchImpl: mockFetch({
      divideError: response(422, {
        ok: false,
        error: { code: 'solid-operation-failed', message: '均分失败' },
      }),
    }).fetchImpl,
  })
  await broken.sync(makeDocument())
  const failed = await broken.divideObject('cv-1', { segments: 4 })
  assert.equal(failed.ok, false)
  assert.equal(failed.message, '均分失败')
})

test('混合求交：line/polyline 分段建成 2 点样条临时曲线，参数映射回整条解析曲线后释放', async () => {
  const mock = mockFetch()
  const session = createGeoCurveSession({ fetchImpl: mock.fetchImpl })
  await session.sync(makeDocument())
  const segments = [
    {
      spec: { kind: 'spline', fitPoints: [[0, 0, 0], [4, 0, 0]], closed: false },
      startParameter: 0,
      endParameter: 0.5,
    },
    {
      spec: { kind: 'spline', fitPoints: [[4, 0, 0], [4, 4, 0]], closed: false },
      startParameter: 0.5,
      endParameter: 1,
    },
  ]
  const mixed = await session.intersectObjectWithSegments('cv-1', segments)
  assert.equal(mixed.ok, true)
  // mock 每段都返回同一点 [1,0,0] + parameterB 0.5：全局参数分别 0.25、0.75，
  // 但同位置去重后只保留一个（取排序后的第一个）。
  assert.equal(mixed.intersections.length, 1)
  assert.equal(mixed.intersections[0].parameterKernel, 0.25)
  assert.equal(mixed.intersections[0].parameterAnalytic, 0.25)

  const createCalls = mock.calls.filter(
    (call) => call.path === GEO_CURVE_ENDPOINTS.create && call.body?.kind === 'spline',
  )
  assert.equal(createCalls.length, 2, '两段各建一条临时曲线')
  assert.deepEqual(createCalls[0].body, segments[0].spec)
  const intersects = mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.intersect)
  assert.equal(intersects.length, 2)
  assert.deepEqual(intersects[0].body, { a: 'curve-1', b: 'curve-1' })
  const disposes = mock.calls.filter((call) => call.path === GEO_CURVE_ENDPOINTS.dispose)
  assert.equal(disposes.length, 2, '临时曲线用完即释放')

  // 目标不是内核曲线：本地拒绝，不发 create。
  await session.sync({
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 1, surface: 0 },
    objects: [{ kind: 'line', id: 'ln-1', start: [0, 0, 0], end: [1, 0, 0] }],
  })
  const before = mock.calls.length
  const rejected = await session.intersectObjectWithSegments('ln-1', segments)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'curve-not-kernelizable')
  assert.equal(mock.calls.length, before)
})
