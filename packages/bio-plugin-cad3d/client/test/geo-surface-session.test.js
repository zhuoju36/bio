/**
 * 曲面内核会话测试（Node + mock fetch，不加载 three / DOM）。
 *
 * 钉住 P172/M3 的客户端契约：
 *  - 每个曲面对象：GET surface-spec → POST surface（create）→ POST surface/tessellate；
 *  - 几何签名没变时**零请求**（缓存命中）；点移动/参数变化才 dispose 旧面并重建；
 *  - 删除对象、disposeAll、退出时释放内核面；
 *  - 内核 503 / 422 / 网络错误的 message **原样**进状态，不伪造 mesh/面积；
 *  - 平面面（planar-surface）也走同一条内核路径（surface-spec 支持）。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoSurfaceSession,
  GEO_SURFACE_CHAIN_ENDPOINTS,
  GEO_SURFACE_ENDPOINTS,
  surfaceChainSteps,
} from '../geo-surface-session.js'
import {
  SURFACE_ANALYSIS_ENDPOINT,
} from '../geo-surface-analysis.js'

const POINTS = [
  { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
  { kind: 'point', id: 'pt-2', point: [4, 0, 0] },
  { kind: 'point', id: 'pt-3', point: [4, 2, 0] },
  { kind: 'point', id: 'pt-4', point: [0, 2, 0] },
]

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: POINTS.length, curve: 0, surface: 4 },
    objects: normalizeLegacyObjects([...POINTS, ...objects]),
  }
}

const EXTRUDE = {
  kind: 'extrude-surface',
  id: 'sf-1',
  profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
  vector: [0, 0, 2],
}

const REVOLVE = {
  kind: 'revolve-surface',
  id: 'sf-2',
  profile: ['pt-1', 'pt-2', 'pt-3'],
  axisOrigin: [0, 0, 0],
  axisDirection: [0, 0, 1],
  angle: Math.PI,
}

/** tessellate 的网格：4 顶点 2 三角形 + 一条边。 */
const MESH = {
  positions: [0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2, 0, 2, 3],
  faceOfTriangle: [0, 0],
  edges: [{ points: [0, 0, 0, 4, 0, 0] }],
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

function pointAt(document, id) {
  const object = document.objects.find((candidate) => candidate.id === id)
  return object === undefined ? undefined : object.point
}

/** 文档对象 → 内核 spec（与 server `resolveSurfaceGeometry` 同口径，测试自带）。 */
function specFor(document, objectId) {
  const object = document.objects.find((candidate) => candidate.id === objectId)
  if (object === undefined) return undefined
  const profile = (ids) => ids.map((id) => pointAt(document, id))
  switch (object.kind) {
    case 'planar-surface':
      return {
        kind: 'planar',
        points: [pointAt(document, object.origin), pointAt(document, object.u), pointAt(document, object.v)],
      }
    case 'extrude-surface':
      return { kind: 'extrude', profile: profile(object.profile), vector: object.vector }
    case 'revolve-surface':
      return {
        kind: 'revolve',
        profile: profile(object.profile),
        axisOrigin: object.axisOrigin,
        axisDirection: object.axisDirection,
        angle: object.angle,
      }
    default:
      return undefined
  }
}

/**
 * mock 内核：默认行为是一条完整可用的内核；测试用 overrides 覆盖单个端点。
 *
 * @param {object} initial 文档
 * @param {{spec?:Function, create?:Function, tessellate?:Function, dispose?:Function}} [overrides]
 */
function makeHarness(initial, overrides = {}) {
  let document = initial
  const calls = []
  let surfaceCounter = 0
  const surfaces = new Map()

  const defaults = {
    [GEO_SURFACE_ENDPOINTS.spec]: ({ path }) => {
      const objectId = new URL(`http://local${path}`).searchParams.get('objectId')
      const spec = specFor(document, objectId)
      if (spec === undefined) {
        return response(404, {
          ok: false,
          error: { code: 'geo-not-found', message: `未找到几何对象 ${objectId}` },
        })
      }
      return response(200, { ok: true, objectId, spec })
    },
    [GEO_SURFACE_ENDPOINTS.create]: ({ body }) => {
      surfaceCounter += 1
      const surfaceId = `surface-${surfaceCounter}`
      surfaces.set(surfaceId, body)
      return response(200, {
        ok: true,
        surface: {
          surfaceId,
          kind: body.kind,
          area: body.kind === 'revolve' ? 12.5 : 40,
          bounds: { min: [0, 0, 0], max: [4, 2, 2] },
          faceCount: 6,
        },
      })
    },
    [GEO_SURFACE_ENDPOINTS.tessellate]: () =>
      response(200, { ok: true, mesh: MESH, faceCount: 6 }),
    [GEO_SURFACE_ENDPOINTS.dispose]: ({ body }) => {
      surfaces.delete(body.surfaceId)
      return response(200, { ok: true, disposed: true })
    },
  }

  const fetchImpl = async (path, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { path, method, body }
    calls.push(call)
    const pathname = path.split('?')[0]
    const handler = overrides[pathname] ?? defaults[pathname]
    if (handler === undefined) {
      return response(404, {
        ok: false,
        error: { code: 'geo-not-found', message: `没有 ${pathname}` },
      })
    }
    return handler({ path, method, body, calls, document, surfaces })
  }

  const session = createGeoSurfaceSession({ fetchImpl })
  return {
    session,
    calls,
    setDocument(next) {
      document = next
    },
    getDocument() {
      return document
    },
    surfaces,
    /** 请求序列（只留 method + pathname，断言更聚焦）。 */
    sequence() {
      return calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)
    },
    setDocumentCalls() {
      calls.length = 0
    },
  }
}

test('sync：spec → create → tessellate 请求序列，缓存 surfaceId/area/mesh', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const result = await harness.session.sync(harness.getDocument())

  assert.equal(result.ok, true)
  assert.deepEqual(harness.sequence(), [
    `GET ${GEO_SURFACE_ENDPOINTS.spec}`,
    `POST ${GEO_SURFACE_ENDPOINTS.create}`,
    `POST ${GEO_SURFACE_ENDPOINTS.tessellate}`,
  ])
  // GET 带 objectId；create 请求体就是 surface-spec 返回的 spec。
  assert.match(harness.calls[0].path, /objectId=sf-1/)
  assert.deepEqual(harness.calls[1].body, {
    kind: 'extrude',
    profile: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 2, 0],
      [0, 2, 0],
    ],
    vector: [0, 0, 2],
  })
  assert.deepEqual(harness.calls[2].body, { surfaceId: 'surface-1' })

  const state = harness.session.state()
  assert.equal(state.length, 1)
  assert.equal(state[0].objectId, 'sf-1')
  assert.equal(state[0].kind, 'extrude-surface')
  assert.equal(state[0].surfaceId, 'surface-1')
  assert.equal(state[0].area, 40)
  assert.equal(state[0].loading, false)
  assert.equal(state[0].error, null)
  assert.equal(state[0].hasMesh, true)
  assert.equal(state[0].mesh, undefined, 'state() 不暴露大数组 mesh')

  const record = harness.session.get('sf-1')
  assert.equal(record.mesh.positions.length, 12)
  // P289：视口 addSurfaceMesh 用 BufferAttribute 直接吃网格，HTTP JSON 的普通
  // 数组会在 rebuild 时抛错（整层曲线消失）。会话层必须归一化成 TypedArray。
  assert.equal(record.mesh.positions instanceof Float32Array, true, 'positions 是 Float32Array')
  assert.equal(record.mesh.indices instanceof Uint32Array, true, 'indices 是 Uint32Array')
  assert.equal(record.mesh.normals instanceof Float32Array, true, 'normals 是 Float32Array')
  assert.deepEqual(Array.from(record.mesh.indices), [0, 1, 2, 0, 2, 3])
  assert.equal(record.mesh.edges.length, 1)
  assert.equal(record.info.faceCount, 6)
})

test('缓存命中：同一份文档再次 sync 一个请求都不发', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const document = harness.getDocument()
  await harness.session.sync(document)
  harness.setDocumentCalls()

  const second = await harness.session.sync(document)
  assert.equal(second.ok, true)
  assert.deepEqual(harness.calls, [], '几何签名没变 → 零请求')
  assert.equal(harness.session.state()[0].surfaceId, 'surface-1')
  assert.equal(harness.session.state()[0].area, 40)
})

test('定义变化：引用点移动 → dispose 旧面后重建（surfaceId 更新）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  await harness.session.sync(harness.getDocument())

  // 移动 pt-2：引用它的拉伸轮廓改变，必须重建。
  const moved = makeDocument([EXTRUDE])
  moved.objects = moved.objects.map((object) =>
    object.id === 'pt-2' ? { ...object, point: [5, 0, 0] } : object,
  )
  harness.setDocument(moved)
  harness.setDocumentCalls()
  await harness.session.sync(moved)

  assert.deepEqual(harness.sequence(), [
    `POST ${GEO_SURFACE_ENDPOINTS.dispose}`,
    `GET ${GEO_SURFACE_ENDPOINTS.spec}`,
    `POST ${GEO_SURFACE_ENDPOINTS.create}`,
    `POST ${GEO_SURFACE_ENDPOINTS.tessellate}`,
  ])
  assert.deepEqual(harness.calls[0].body, { surfaceId: 'surface-1' })
  assert.equal(harness.session.state()[0].surfaceId, 'surface-2')
  assert.equal(harness.session.state()[0].area, 40)
})

test('删除对象：从文档移除曲面 → dispose 并清掉状态', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE, REVOLVE]))
  await harness.session.sync(harness.getDocument())
  assert.equal(harness.session.state().length, 2)

  const withoutRevolve = makeDocument([EXTRUDE])
  harness.setDocument(withoutRevolve)
  harness.setDocumentCalls()
  await harness.session.sync(withoutRevolve)

  assert.deepEqual(harness.sequence(), [`POST ${GEO_SURFACE_ENDPOINTS.dispose}`])
  assert.deepEqual(harness.calls[0].body, { surfaceId: 'surface-2' })
  assert.deepEqual(
    harness.session.state().map((record) => record.objectId),
    ['sf-1'],
  )
})

test('disposeAll：释放剩余曲面（插件卸载/新文档）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE, REVOLVE]))
  await harness.session.sync(harness.getDocument())
  harness.setDocumentCalls()

  const result = await harness.session.disposeAll()
  assert.equal(result.ok, true)
  assert.equal(result.disposed, 2)
  assert.deepEqual(
    harness.calls.map((call) => call.body.surfaceId).sort(),
    ['surface-1', 'surface-2'],
  )
  assert.deepEqual(harness.session.state(), [])
})

test('spec 404：服务端原文进 error，不伪造 surfaceId/area/mesh', async () => {
  const harness = makeHarness(makeDocument([{ ...EXTRUDE, id: 'sf-9' }]), {
    [GEO_SURFACE_ENDPOINTS.spec]: () =>
      response(404, {
        ok: false,
        error: { code: 'geo-not-found', message: '未找到几何对象 sf-9' },
      }),
  })
  const result = await harness.session.sync(harness.getDocument())
  assert.equal(result.ok, true, '单个曲面失败不影响对账本身')

  const state = harness.session.state()[0]
  assert.equal(state.objectId, 'sf-9')
  assert.equal(state.surfaceId, null)
  assert.equal(state.area, null)
  assert.equal(state.loading, false)
  assert.equal(state.error, '未找到几何对象 sf-9')
  assert.equal(state.hasMesh, false)
  assert.deepEqual(harness.sequence(), [`GET ${GEO_SURFACE_ENDPOINTS.spec}`])
})

test('create 503：错误原文进状态，不发 tessellate', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [GEO_SURFACE_ENDPOINTS.create]: () =>
      response(503, {
        ok: false,
        error: { code: 'solid-unavailable', message: '曲面内核不可用：OCCT wasm 未加载' },
      }),
  })
  await harness.session.sync(harness.getDocument())

  const state = harness.session.state()[0]
  assert.equal(state.error, '曲面内核不可用：OCCT wasm 未加载')
  assert.equal(state.surfaceId, null)
  assert.equal(state.area, null)
  assert.equal(state.hasMesh, false)
  assert.deepEqual(harness.sequence(), [
    `GET ${GEO_SURFACE_ENDPOINTS.spec}`,
    `POST ${GEO_SURFACE_ENDPOINTS.create}`,
  ])
})

test('tessellate 422：保留 create 的面积/info，mesh 为空、错误原文可见', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [GEO_SURFACE_ENDPOINTS.tessellate]: () =>
      response(422, {
        ok: false,
        error: { code: 'solid-operation-failed', message: '网格化失败：面退化' },
      }),
  })
  await harness.session.sync(harness.getDocument())

  const state = harness.session.state()[0]
  assert.equal(state.surfaceId, 'surface-1')
  assert.equal(state.area, 40, 'create 已给面积，可以显示')
  assert.equal(state.error, '网格化失败：面退化')
  assert.equal(state.hasMesh, false)
  assert.equal(harness.session.get('sf-1').mesh, null)
})

test('网络异常：带原文进 error，sync 不抛异常', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const failing = createGeoSurfaceSession({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED 127.0.0.1:5241')
    },
  })
  const result = await failing.sync(harness.getDocument())
  assert.equal(result.ok, true)
  assert.match(failing.state()[0].error, /ECONNREFUSED 127\.0\.0\.1:5241/)
  assert.equal(failing.state()[0].hasMesh, false)
})

test('平面面也走内核；非曲面对象被忽略', async () => {
  const planar = {
    kind: 'planar-surface',
    id: 'sf-p',
    origin: 'pt-1',
    u: 'pt-2',
    v: 'pt-3',
  }
  const harness = makeHarness(makeDocument([planar, EXTRUDE]))
  await harness.session.sync(harness.getDocument())

  const state = harness.session.state()
  assert.equal(state.length, 2, '点对象不进曲面会话')
  const planarState = state.find((record) => record.objectId === 'sf-p')
  assert.equal(planarState.kind, 'planar-surface')
  assert.equal(planarState.surfaceId, 'surface-1')
  assert.equal(planarState.area, 40)
  const extrudeCalls = harness.calls.filter(
    (call) => call.method === 'POST' && call.path === GEO_SURFACE_ENDPOINTS.create,
  )
  assert.equal(extrudeCalls.length, 2)
  assert.equal(extrudeCalls[0].body.kind, 'planar')
})

test('retry：失败记录清签名后重新走同一文档', async () => {
  let failing = true
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [GEO_SURFACE_ENDPOINTS.spec]: ({ path }) => {
      if (failing) {
        return response(503, {
          ok: false,
          error: { code: 'geo-disabled', message: '曲面内核正在启动' },
        })
      }
      const objectId = new URL(`http://local${path}`).searchParams.get('objectId')
      return response(200, { ok: true, objectId, spec: specFor(harness.getDocument(), objectId) })
    },
  })
  await harness.session.sync(harness.getDocument())
  assert.equal(harness.session.state()[0].error, '曲面内核正在启动')

  harness.setDocumentCalls()
  // 签名没变时普通 sync 不重试（避免请求风暴）。
  await harness.session.sync(harness.getDocument())
  assert.deepEqual(harness.calls, [])

  failing = false
  harness.setDocumentCalls()
  await harness.session.retry()
  assert.equal(harness.session.state()[0].surfaceId, 'surface-1')
  assert.equal(harness.session.state()[0].error, null)
  assert.equal(harness.calls.length, 3)
})

test('subscribe：状态变化通知订阅者；release 后不再通知', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const emissions = []
  const unsubscribe = harness.session.subscribe((states) => emissions.push(states.length))
  await harness.session.sync(harness.getDocument())
  assert.ok(emissions.length >= 2, '开始 loading 与完成各通知一次')
  assert.equal(emissions[emissions.length - 1], 1)

  unsubscribe()
  const before = emissions.length
  harness.session.release()
  const result = await harness.session.sync(harness.getDocument())
  assert.equal(result.ok, false)
  assert.equal(emissions.length, before)
  assert.deepEqual(harness.session.state(), [])
})

test('ensure：按对象 id 建面并返回 surfaceId；签名没变时零请求', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const first = await harness.session.ensure('sf-1', harness.getDocument())
  assert.equal(first.ok, true)
  assert.equal(first.objectId, 'sf-1')
  assert.equal(first.surfaceId, 'surface-1')
  assert.equal(first.area, 40)
  assert.equal(first.faceCount, 6)
  assert.equal(first.hasMesh, true)
  assert.deepEqual(harness.sequence(), [
    `GET ${GEO_SURFACE_ENDPOINTS.spec}`,
    `POST ${GEO_SURFACE_ENDPOINTS.create}`,
    `POST ${GEO_SURFACE_ENDPOINTS.tessellate}`,
  ])

  harness.setDocumentCalls()
  const second = await harness.session.ensure('sf-1', harness.getDocument())
  assert.equal(second.ok, true)
  assert.equal(second.surfaceId, 'surface-1')
  assert.deepEqual(harness.calls, [], '同一份定义命中缓存')
})

test('ensure：不存在/非曲面/未加载文档都给可读原因，不伪造 surfaceId', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]))
  const missing = await harness.session.ensure('sf-999', harness.getDocument())
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'surface-not-found')
  assert.match(missing.message, /未找到曲面对象 sf-999/)

  const notSurface = await harness.session.ensure('pt-1', harness.getDocument())
  assert.equal(notSurface.ok, false)
  assert.equal(notSurface.code, 'surface-not-found')
  assert.match(notSurface.message, /不是曲面/)

  const noDocument = await harness.session.ensure('sf-1', null)
  assert.equal(noDocument.ok, false)
  assert.equal(noDocument.code, 'surface-not-found')
  assert.deepEqual(harness.calls, [], '坏对象/坏文档不发请求')
})

test('ensure：上次失败后显式 ensure 会重试并恢复', async () => {
  let failing = true
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [GEO_SURFACE_ENDPOINTS.spec]: ({ path }) => {
      if (failing) {
        return response(503, {
          ok: false,
          error: { code: 'geo-disabled', message: '曲面内核正在启动' },
        })
      }
      const objectId = new URL(`http://local${path}`).searchParams.get('objectId')
      return response(200, { ok: true, objectId, spec: specFor(harness.getDocument(), objectId) })
    },
  })
  const failed = await harness.session.ensure('sf-1', harness.getDocument())
  assert.equal(failed.ok, false)
  assert.equal(failed.message, '曲面内核正在启动')

  failing = false
  harness.setDocumentCalls()
  const retried = await harness.session.ensure('sf-1', harness.getDocument())
  assert.equal(retried.ok, true)
  assert.equal(retried.surfaceId, 'surface-1')
  assert.equal(harness.calls.length, 3)
})

const CIRCLE = {
  kind: 'circle',
  id: 'cv-1',
  center: [2, 2, 0],
  normal: [0, 0, 1],
  radius: 1,
}

const TRIMMED = {
  kind: 'trimmed-surface',
  id: 'sf-trim',
  source: 'sf-1',
  cutters: ['cv-1'],
  keep: 'inside',
}

/** 历史面的 mock：spec 给 steps，chain/tessellate/dispose 走 brep 命名空间。 */
function makeHistoryHarness() {
  let chainCounter = 0
  return makeHarness(makeDocument([EXTRUDE, CIRCLE, TRIMMED]), {
    [GEO_SURFACE_ENDPOINTS.spec]: ({ path }) => {
      const objectId = new URL(`http://local${path}`).searchParams.get('objectId')
      if (objectId !== TRIMMED.id) return response(404, { ok: false, error: { code: 'geo-not-found', message: objectId } })
      return response(200, {
        ok: true,
        objectId,
        steps: [
          { type: 'surface', spec: { kind: 'extrude', profile: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]], vector: [0, 0, 2] } },
          { type: 'trim', keep: 'inside', cutters: [{ objectId: 'cv-1', points: [[1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0]] }] },
        ],
        sourceIds: ['sf-1', 'cv-1'],
      })
    },
    [GEO_SURFACE_CHAIN_ENDPOINTS.chain]: ({ body }) => {
      chainCounter += 1
      assert.deepEqual(body.steps[1], {
        type: 'trim',
        keep: 'inside',
        cutters: [{ points: [[1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0]] }],
      })
      return response(200, {
        ok: true,
        result: {
          brepId: `brep-${chainCounter}`,
          kind: 'trim',
          area: 3.1365,
          bounds: { min: [1, 1, 0], max: [3, 3, 2] },
          faceCount: 1,
          valid: true,
        },
      })
    },
    [GEO_SURFACE_CHAIN_ENDPOINTS.tessellate]: () =>
      response(200, { ok: true, mesh: MESH, faceCount: 1 }),
    [GEO_SURFACE_CHAIN_ENDPOINTS.dispose]: () =>
      response(200, { ok: true, disposed: true }),
  })
}

test('历史面（trimmed）：量 steps → POST /api/solid/brep/chain → brep tessellate，不建 surface', async () => {
  const harness = makeHistoryHarness()
  const result = await harness.session.sync(harness.getDocument())
  assert.equal(result.ok, true)
  assert.equal(harness.calls.some((call) => call.path === GEO_SURFACE_ENDPOINTS.create), false)
  assert.equal(harness.calls.some((call) => call.path === GEO_SURFACE_ENDPOINTS.tessellate), false)
  const state = harness.session.state().find((entry) => entry.objectId === TRIMMED.id)
  assert.ok(state !== undefined)
  assert.equal(state.kernelKind, 'brep')
  assert.equal(state.brepId, 'brep-1')
  assert.equal(state.surfaceId, null)
  assert.equal(state.area, 3.1365)
  assert.equal(state.faceCount, 1)
  assert.equal(state.error, null)
  assert.notEqual(harness.session.get(TRIMMED.id).mesh, null)
})

test('历史面定义变化：释放旧 brep 后重放新链；ensure 返回 brepId', async () => {
  const harness = makeHistoryHarness()
  await harness.session.sync(harness.getDocument())
  assert.equal(harness.session.getInfo(TRIMMED.id).brepId, 'brep-1')

  const next = makeDocument([EXTRUDE, { ...CIRCLE, radius: 1.5 }, TRIMMED])
  harness.setDocument(next)
  harness.setDocumentCalls()
  await harness.session.sync(next)
  assert.equal(
    harness.calls.some(
      (call) => call.path === GEO_SURFACE_CHAIN_ENDPOINTS.dispose && call.body.brepId === 'brep-1',
    ),
    true,
  )
  assert.equal(
    harness.calls.some((call) => call.path === GEO_SURFACE_CHAIN_ENDPOINTS.chain),
    true,
  )
  const ensured = await harness.session.ensure(TRIMMED.id, next)
  assert.equal(ensured.ok, true)
  assert.equal(ensured.kernelKind, 'brep')
  assert.equal(ensured.brepId, 'brep-2')
})

test('surfaceChainSteps：spec → 一条 surface 步；steps 原样裁剪成内核字段', () => {
  assert.deepEqual(surfaceChainSteps({ spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } }), [
    { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
  ])
  assert.deepEqual(
    surfaceChainSteps({
      steps: [
        { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
        { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
        { type: 'sew', sourceCount: 2 },
      ],
    }),
    [
      { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
      { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] } },
      { type: 'sew', sourceCount: 2 },
    ],
  )
  // 结构不认识时返回 null（不猜），由调用方写 error。
  assert.equal(surfaceChainSteps({ steps: [{ type: 'bogus' }] }), null)
  assert.equal(surfaceChainSteps({}), null)
})

test('S4 chain 映射：offset/shell/flip 原样进内核步骤，坏参数不猜', () => {
  const payload = {
    steps: [
      { type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] } },
      { type: 'offset', distance: 0.5 },
      { type: 'shell', thickness: 0.1 },
      { type: 'flip' },
    ],
  }
  assert.deepEqual(surfaceChainSteps(payload).map((step) => step.type), [
    'surface',
    'offset',
    'shell',
    'flip',
  ])
  assert.equal(surfaceChainSteps({ steps: [{ type: 'offset', distance: 0 }] }), null)
  assert.equal(surfaceChainSteps({ steps: [{ type: 'shell', thickness: -1 }] }), null)
  assert.equal(surfaceChainSteps({ steps: [{ type: 'flip' }] }).length, 1)
})

/* ─────────── S5/P258：曲面只读分析（会话层） ─────────── */

/** 曲率分析响应：values 是普通数组（JSON 没有 TypedArray）。 */
const CURVATURE_ANALYSIS = {
  ok: true,
  analysis: {
    kind: 'curvature',
    curvature: 'gaussian',
    vertexCount: 4,
    triangleCount: 2,
    values: [0, 0, 0, 0],
    min: 0,
    max: 0,
    mean: 0,
    boundaryVertices: 4,
    interiorVertices: 0,
    totalAngleDefect: 6.283185307179586,
  },
}

test('analyze：把会话缓存的网格带上，结果写进记录（state 带 analysis）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [SURFACE_ANALYSIS_ENDPOINT]: () => response(200, CURVATURE_ANALYSIS),
  })
  await harness.session.sync(harness.getDocument())
  harness.setDocumentCalls()
  const result = await harness.session.analyze('sf-1', { kind: 'curvature' })
  assert.equal(result.ok, true)
  assert.equal(result.analysis.kind, 'curvature')
  assert.deepEqual(harness.sequence(), [`POST ${SURFACE_ANALYSIS_ENDPOINT}`])
  const request = harness.calls[0].body
  assert.equal(request.kind, 'curvature')
  // 网格来自会话缓存（同一份 tessellate 结果），不是重新请求内核。
  assert.deepEqual(request.mesh.positions, MESH.positions)
  assert.deepEqual(request.mesh.indices, MESH.indices)
  // 只读：不产生 dispose/create/tessellate。
  assert.ok(!harness.sequence().some((line) => line.includes('dispose')))
  const info = harness.session.getInfo('sf-1')
  assert.equal(info.analysis.kind, 'curvature')
  assert.equal(info.analysis.max, 0)
})

test('analyze：网格未就绪时失败，不发请求（不能分析空网格）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [SURFACE_ANALYSIS_ENDPOINT]: () => response(200, CURVATURE_ANALYSIS),
  })
  // 没有 sync：记录不存在。
  const missing = await harness.session.analyze('sf-1', { kind: 'curvature' })
  assert.equal(missing.ok, false)
  assert.match(missing.message, /未就绪/)
  assert.equal(harness.calls.length, 0)
})

test('analyze：服务端错误原文透出，且不写 analysis（不冒充本次结果）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [SURFACE_ANALYSIS_ENDPOINT]: () =>
      response(400, {
        ok: false,
        error: { code: 'geo-invalid-parameter', message: 'mesh.indices 越界', field: 'mesh.indices' },
      }),
  })
  await harness.session.sync(harness.getDocument())
  const result = await harness.session.analyze('sf-1', { kind: 'curvature' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-invalid-parameter')
  assert.match(result.message, /越界/)
  assert.equal(harness.session.getInfo('sf-1').analysis, null)
})

test('analyze：kind 不匹配的响应被拒绝（坏响应不上面板）', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [SURFACE_ANALYSIS_ENDPOINT]: () =>
      response(200, {
        ok: true,
        analysis: { ...CURVATURE_ANALYSIS.analysis, kind: 'draft' },
      }),
  })
  await harness.session.sync(harness.getDocument())
  const result = await harness.session.analyze('sf-1', { kind: 'curvature' })
  assert.equal(result.ok, false)
  assert.match(result.message, /无法识别/)
})

test('analyze：网格重建（定义变化）会清空上一版分析缓存', async () => {
  const harness = makeHarness(makeDocument([EXTRUDE]), {
    [SURFACE_ANALYSIS_ENDPOINT]: () => response(200, CURVATURE_ANALYSIS),
  })
  await harness.session.sync(harness.getDocument())
  await harness.session.analyze('sf-1', { kind: 'curvature' })
  assert.equal(harness.session.getInfo('sf-1').analysis.kind, 'curvature')
  // 改定义（vector 变化）→ 签名变化 → dispose 旧面 + 重建。
  const document = harness.getDocument()
  const moved = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'sf-1' ? { ...object, vector: [0, 0, 3] } : object,
    ),
  }
  harness.setDocument(moved)
  await harness.session.sync(moved)
  assert.equal(harness.session.getInfo('sf-1').analysis, null, '旧网格的结论不能留在新几何上')
})

/* ─────────────── P289 命令行实时预览（临时面 create → tessellate → dispose） ─────────────── */

/** 预览用最小 fetch：记录请求；create 分配 surface-77，dispose 立刻回收。 */
function makePreviewHarness(overrides = {}) {
  const calls = []
  const surfaces = new Set()
  const fetchImpl = async (path, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path: path.split('?')[0], method, body })
    if (path === GEO_SURFACE_ENDPOINTS.create) {
      if (typeof overrides.create === 'function') return overrides.create(body)
      surfaces.add('surface-77')
      return response(200, {
        ok: true,
        surface: { surfaceId: 'surface-77', kind: body.kind, area: 5, faceCount: 1 },
      })
    }
    if (path === GEO_SURFACE_ENDPOINTS.tessellate) {
      if (typeof overrides.tessellate === 'function') return overrides.tessellate(body)
      return response(200, { ok: true, mesh: MESH, faceCount: 1 })
    }
    if (path === GEO_SURFACE_ENDPOINTS.dispose) {
      surfaces.delete(body.surfaceId)
      return response(200, { ok: true, disposed: true })
    }
    return response(404, { ok: false, error: { code: 'geo-not-found', message: '没有路由' } })
  }
  return { session: createGeoSurfaceSession({ fetchImpl }), calls, surfaces }
}

test('preview：create → tessellate → dispose；临时面不登记进文档曲面状态', async () => {
  const harness = makePreviewHarness()
  const result = await harness.session.preview({
    kind: 'planar',
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.mesh.positions.length, MESH.positions.length)
  assert.equal(result.area, 5)
  assert.equal(result.faceCount, 1)
  assert.deepEqual(
    harness.calls.map((call) => `${call.method} ${call.path}`),
    [
      `POST ${GEO_SURFACE_ENDPOINTS.create}`,
      `POST ${GEO_SURFACE_ENDPOINTS.tessellate}`,
      `POST ${GEO_SURFACE_ENDPOINTS.dispose}`,
    ],
  )
  // 请求体就是内核 spec / 临时面 id：没有文档层字段。
  assert.equal(harness.calls[0].body.kind, 'planar')
  assert.deepEqual(harness.calls[1].body, { surfaceId: 'surface-77' })
  assert.deepEqual(harness.calls[2].body, { surfaceId: 'surface-77' })
  assert.equal(harness.surfaces.size, 0, '预览面用完必须释放')
  assert.deepEqual(harness.session.state(), [], '预览不进入文档曲面状态')
  assert.equal(await harness.session.get('sf-1'), undefined)
})

test('preview：create 失败不发 tessellate；tessellate 失败也释放临时面', async () => {
  const createFailed = makePreviewHarness({
    create: () => response(422, { ok: false, error: { code: 'solid-invalid-parameter', message: '平面面点不共面' } }),
  })
  const failed = await createFailed.session.preview({ kind: 'planar', points: [] })
  assert.equal(failed.ok, false)
  assert.equal(failed.message, '平面面点不共面')
  assert.deepEqual(
    createFailed.calls.map((call) => call.path),
    [GEO_SURFACE_ENDPOINTS.create],
  )

  const tessellateFailed = makePreviewHarness({
    tessellate: () => response(422, { ok: false, error: { code: 'solid-operation-failed', message: '三角化失败' } }),
  })
  const tessellated = await tessellateFailed.session.preview({ kind: 'extrude', profile: [], vector: [0, 0, 1] })
  assert.equal(tessellated.ok, false)
  assert.equal(tessellated.message, '三角化失败')
  assert.deepEqual(
    tessellateFailed.calls.map((call) => call.path),
    [
      GEO_SURFACE_ENDPOINTS.create,
      GEO_SURFACE_ENDPOINTS.tessellate,
      GEO_SURFACE_ENDPOINTS.dispose,
    ],
    'tessellate 失败也要 dispose，不能在内核里留孤儿面',
  )
  assert.equal(tessellateFailed.surfaces.size, 0)
})

test('preview：畸形 spec 本地拒绝（零请求）；released 会话给出可读原因', async () => {
  const harness = makePreviewHarness()
  const invalid = await harness.session.preview(null)
  assert.equal(invalid.ok, false)
  assert.equal(harness.calls.length, 0)

  harness.session.release()
  const released = await harness.session.preview({ kind: 'planar', points: [[0, 0, 0]] })
  assert.equal(released.ok, false)
  assert.match(released.message, /已释放/)
  assert.equal(harness.calls.length, 0)
})

/* ───────── P293：文档级 NURBS 曲面（控制网 → native sidecar） ───────── */

const NATIVE_MESH = {
  positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0],
  indices: [0, 1, 2, 0, 2, 3],
}
const NATIVE_FACE = {
  surfaceId: 'surface-1',
  faceId: 'face-1',
  faceCount: 1,
  triangleCount: 2,
  area: 4,
  bounds: { min: [0, 0, 0], max: [2, 2, 0] },
  mesh: NATIVE_MESH,
}

function nurbsSurfaceDocument(poles) {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: normalizeLegacyObjects([
      {
        kind: 'nurbs-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        degreeU: 2,
        degreeV: 2,
        poles,
        knotsU: [0, 1],
        multiplicitiesU: [3, 3],
        knotsV: [0, 1],
        multiplicitiesV: [3, 3],
        closedU: false,
        closedV: false,
      },
    ]),
  }
}

function controlNetSurface(poles) {
  return {
    kind: 'nurbs',
    degreeU: 2,
    degreeV: 2,
    poles,
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  }
}

function controlNetJson(surface, poles, mesh, area) {
  return {
    surfaceId: surface?.surfaceId ?? 'surface-1',
    degreeU: 2,
    degreeV: 2,
    poles,
    weights: null,
    rational: false,
    knotsU: [0, 1],
    knotsV: [0, 1],
    multiplicitiesU: [3, 3],
    multiplicitiesV: [3, 3],
    periodic: false,
    ...(mesh === undefined ? {} : { mesh }),
    ...(area === undefined ? {} : { area }),
  }
}

test('P293 控制网面：native create + 只改极点走 setPole 增量重建，不重复建面', async () => {
  const poles = [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
  let document = nurbsSurfaceDocument(poles)
  const calls = []
  let currentPoles = poles.map((row) => row.map((point) => [...point]))
  const fetchImpl = async (path, init = {}) => {
    calls.push({ path, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (path.startsWith(GEO_SURFACE_ENDPOINTS.spec)) {
      const surface = controlNetSurface(currentPoles)
      return response(200, { ok: true, objectId: 'sf-1', steps: [{ type: 'control-net', surface }] })
    }
    if (path === '/api/native/surface') {
      return response(200, {
        ok: true,
        controlNet: {
          surfaceId: 'surface-1',
          degreeU: 2,
          degreeV: 2,
          poles: currentPoles,
          weights: null,
          rational: false,
          knotsU: [0, 1],
          knotsV: [0, 1],
          multiplicitiesU: [3, 3],
          multiplicitiesV: [3, 3],
          periodic: false,
        },
        face: NATIVE_FACE,
      })
    }
    if (path === '/api/native/surface/pole') {
      return response(200, {
        ok: true,
        controlNet: {
          surfaceId: 'surface-1',
          degreeU: 2,
          degreeV: 2,
          poles: currentPoles,
          weights: null,
          rational: false,
          knotsU: [0, 1],
          knotsV: [0, 1],
          multiplicitiesU: [3, 3],
          multiplicitiesV: [3, 3],
          periodic: false,
        },
        face: { ...NATIVE_FACE, area: 6 },
      })
    }
    return response(404, { ok: false, error: { code: 'geo-not-found', message: path } })
  }
  const session = createGeoSurfaceSession({ fetchImpl })
  await session.sync(document)
  const record = session.get('sf-1')
  assert.ok(record !== undefined)
  assert.equal(record.error, null, record.error ?? '')
  assert.equal(record.kernelKind, 'native')
  assert.equal(record.surfaceId, 'surface-1')
  assert.equal(record.area, 4)
  assert.deepEqual(Array.from(record.mesh.positions.slice(0, 6)), [0, 0, 0, 2, 0, 0])
  assert.equal(calls.filter((call) => call.path === '/api/native/surface').length, 1)

  // 只改一个极点：同一份形状 → 走 setPole，不新建 sidecar 曲面。
  const moved = currentPoles.map((row) => row.map((point) => [...point]))
  moved[1][1] = [1, 1, 3]
  document = nurbsSurfaceDocument(moved)
  currentPoles = moved
  await session.sync(document)
  const refreshed = session.get('sf-1')
  assert.equal(refreshed.error, null, refreshed.error ?? '')
  assert.equal(refreshed.area, 6)
  assert.equal(calls.filter((call) => call.path === '/api/native/surface').length, 1)
  const poleCalls = calls.filter((call) => call.path === '/api/native/surface/pole')
  assert.equal(poleCalls.length, 1)
  assert.deepEqual(poleCalls[0].body, {
    surfaceId: 'surface-1',
    u: 1,
    v: 1,
    point: [1, 1, 3],
  })

  // 没有真正的极点变化（只改无关字段）：不发任何请求。
  const before = calls.length
  await session.sync(document)
  assert.equal(calls.length, before, '签名未变时零请求')
})

test('P293 控制网面：native 503 原文进 error，不伪造网格/面积', async () => {
  const poles = [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
  const document = nurbsSurfaceDocument(poles)
  const fetchImpl = async (path) => {
    if (path.startsWith(GEO_SURFACE_ENDPOINTS.spec)) {
      return response(200, {
        ok: true,
        objectId: 'sf-1',
        steps: [{ type: 'control-net', surface: controlNetSurface(poles) }],
      })
    }
    return response(503, {
      ok: false,
      error: { code: 'geometry-native-unavailable', message: 'BIO_OCCT_NATIVE_BIN 未设置' },
    })
  }
  const session = createGeoSurfaceSession({ fetchImpl })
  await session.sync(document)
  const record = session.get('sf-1')
  assert.ok(record !== undefined)
  assert.equal(record.mesh, null)
  assert.equal(record.area, undefined)
  assert.match(record.error, /BIO_OCCT_NATIVE_BIN/)
})
