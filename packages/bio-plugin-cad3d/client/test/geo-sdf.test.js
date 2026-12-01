/**
 * SDF 客户端模型 + 会话单测（P245）。
 *
 * 覆盖的是"客户端自己负责的口径"：
 *  - 包围盒推导（有限/无界/平滑外扩/旋转 AABB）；
 *  - 树构造与参数校验（交给内核之前先给出人话）；
 *  - 会话的建树/组合/变换/选择/删除；
 *  - `/api/sdf/mesh` 请求体与响应归一化、失败原文保留；
 *  - 转网格写文档的 payload（`kind:'mesh'` + base64 + count）。
 *
 * 不覆盖 wasm/真实内核——那是 `bio-sdf` 与自己那条服务端路由的测试范围。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { decodeMeshGeometry } from '../geo-model.js'
import {
  SDF_DEFAULT_BOUNDS,
  parseSdfResolution,
  resolveSdfBounds,
  sdfCombineNode,
  sdfNodeBounds,
  sdfNodeStats,
  sdfNodeSummary,
  sdfPreviewKey,
  sdfPrimitiveNode,
  sdfTransformNode,
  stableSdfStringify,
  validateSdfBounds,
} from '../geo-sdf-model.js'
import { createGeoSdfSession } from '../geo-sdf-session.js'

/** 一个正方形（4 顶点 / 2 三角）的预览夹具。 */
const MESH_FIXTURE = {
  mesh: {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    indices: [0, 1, 2, 0, 2, 3],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  },
  cells: 64,
  meshMs: 12.5,
  vertexCount: 4,
  triangleCount: 2,
  minFeature: 0.015625,
  bounds: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  resolution: 64,
  padding: 0.0078125,
  key: 'sdf-key-fixture',
  cached: false,
}

function meshResponse(overrides = {}) {
  return new Response(JSON.stringify({ ok: true, ...MESH_FIXTURE, ...overrides }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function errorResponse(status, error) {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** 记录请求的 mock fetch。 */
function recorder(handler) {
  const calls = []
  const fetchImpl = async (path, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, body, init })
    return handler(path, body)
  }
  return { calls, fetchImpl }
}

/** 文档会话 mock：只实现 `toMesh` 用到的 getState/create。 */
function fakeGeoSession() {
  const created = []
  let selectedId = null
  return {
    created,
    getState: () => ({ loaded: true, busy: false, document: { objects: [] } }),
    create: async (payload) => {
      created.push(payload)
      selectedId = 'ms-1'
      return { ok: true, id: 'ms-1' }
    },
    select: (id) => {
      selectedId = id
    },
    selectedId: () => selectedId,
  }
}

/* ─────────────────────────── 包围盒 ─────────────────────────── */

test('包围盒：六种基元与组合/变换/偏移', () => {
  assert.deepEqual(sdfNodeBounds({ op: 'sphere', r: 1 }), {
    min: [-1, -1, -1],
    max: [1, 1, 1],
  })
  assert.deepEqual(sdfNodeBounds({ op: 'box', size: [2, 4, 6] }), {
    min: [-1, -2, -3],
    max: [1, 2, 3],
  })
  assert.deepEqual(sdfNodeBounds({ op: 'cylinder', r: 1, h: 4 }), {
    min: [-1, -1, -2],
    max: [1, 1, 2],
  })
  assert.deepEqual(sdfNodeBounds({ op: 'cone', r1: 1, r2: 3, h: 2 }), {
    min: [-3, -3, -1],
    max: [3, 3, 1],
  })
  assert.deepEqual(sdfNodeBounds({ op: 'torus', R: 2, r: 0.5 }), {
    min: [-2.5, -2.5, -0.5],
    max: [2.5, 2.5, 0.5],
  })
  // 无限平面没有有限盒：必须由上层退回求解范围。
  assert.equal(sdfNodeBounds({ op: 'plane', normal: [0, 0, 1] }), null)

  const union = sdfNodeBounds({
    op: 'union',
    children: [
      { op: 'sphere', r: 1 },
      { op: 'box', size: [4, 2, 2] },
    ],
  })
  assert.deepEqual(union, { min: [-2, -1, -1], max: [2, 1, 1] })

  // 平滑并集必须在几何外侧留出 k 的过渡带，否则鼓包被切。
  const smooth = sdfNodeBounds({
    op: 'smoothUnion',
    k: 0.5,
    children: [
      { op: 'sphere', r: 1 },
      { op: 'sphere', r: 1 },
    ],
  })
  assert.deepEqual(smooth, { min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5] })

  // intersect(plane, box) = 盒子有限范围；单独 plane 才是无界。
  const clipped = sdfNodeBounds({
    op: 'intersect',
    children: [
      { op: 'plane', normal: [0, 0, 1], offset: 0 },
      { op: 'box', size: [2, 2, 2] },
    ],
  })
  assert.deepEqual(clipped, { min: [-1, -1, -1], max: [1, 1, 1] })

  // 差集不超出被减对象 a。
  const subtracted = sdfNodeBounds({
    op: 'subtract',
    children: [
      { op: 'box', size: [2, 2, 2] },
      { op: 'sphere', r: 5 },
    ],
  })
  assert.deepEqual(subtracted, { min: [-1, -1, -1], max: [1, 1, 1] })

  assert.deepEqual(
    sdfNodeBounds({ op: 'translate', by: [1, 2, 3], child: { op: 'sphere', r: 1 } }),
    { min: [0, 1, 2], max: [2, 3, 4] },
  )
  // 绕 Z 转 90°：X/Y 轴互换。
  assert.deepEqual(
    sdfNodeBounds({
      op: 'rotate',
      euler: [0, 0, Math.PI / 2],
      child: { op: 'box', size: [2, 4, 2] },
    }).min.map((value) => Math.round(value * 1e6) / 1e6),
    [-2, -1, -1],
  )
  assert.deepEqual(
    sdfNodeBounds({ op: 'scale', by: [2, 3, 4], child: { op: 'box', size: [2, 2, 2] } }),
    { min: [-2, -3, -4], max: [2, 3, 4] },
  )
  assert.deepEqual(
    sdfNodeBounds({ op: 'offset', amount: 0.5, child: { op: 'sphere', r: 1 } }),
    { min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5] },
  )
})

test('包围盒：无界树退回求解范围，有限树优先自动包围盒', () => {
  const fallback = { min: [-10, -10, -10], max: [10, 10, 10] }
  assert.deepEqual(
    resolveSdfBounds({ op: 'plane', normal: [0, 0, 1] }, fallback),
    fallback,
  )
  assert.deepEqual(
    resolveSdfBounds({ op: 'sphere', r: 1 }, fallback),
    { min: [-1, -1, -1], max: [1, 1, 1] },
  )
  assert.deepEqual(
    resolveSdfBounds({ op: 'plane', normal: [0, 0, 1] }, null),
    SDF_DEFAULT_BOUNDS,
  )
})

test('包围盒/分辨率校验与稳定键', () => {
  assert.equal(validateSdfBounds({ min: [-1, -1, -1], max: [1, 1, 1] }), null)
  assert.match(validateSdfBounds({ min: [1, -1, -1], max: [1, 1, 1] }), /max 必须大于 min/)
  assert.match(validateSdfBounds({ min: [0, 0], max: [1, 1] }), /三个有限数字/)

  assert.deepEqual(parseSdfResolution('96'), { ok: true, value: 96 })
  assert.equal(parseSdfResolution('63').ok, false)
  assert.equal(parseSdfResolution('256').ok, true)
  assert.equal(parseSdfResolution('257').ok, false)
  assert.equal(parseSdfResolution('96.5').ok, false)
  assert.equal(parseSdfResolution('').ok, false)

  // 键顺序不影响缓存键（对象的语义相同）。
  const first = sdfPreviewKey({ op: 'sphere', r: 1 }, { min: [0, 0, 0], max: [1, 1, 1] }, 64)
  const second = sdfPreviewKey(
    { r: 1, op: 'sphere' },
    { max: [1, 1, 1], min: [0, 0, 0] },
    64,
  )
  assert.equal(first, second)
  assert.notEqual(first, sdfPreviewKey({ op: 'sphere', r: 2 }, { min: [0, 0, 0], max: [1, 1, 1] }, 64))
  assert.equal(stableSdfStringify({ b: 1, a: 2 }), '{"a":2,"b":1}')
})

/* ─────────────────────────── 构造/摘要 ─────────────────────────── */

test('节点构造：合法参数与错误文案', () => {
  assert.deepEqual(sdfPrimitiveNode('sphere', { r: 1 }).node, { op: 'sphere', r: 1 })
  assert.equal(sdfPrimitiveNode('sphere', { r: 0 }).ok, false)
  assert.equal(sdfPrimitiveNode('box', { size: [1, 0, 1] }).ok, false)
  assert.equal(sdfPrimitiveNode('cone', { r1: 0, r2: 0, h: 1 }).ok, false)
  assert.equal(sdfPrimitiveNode('plane', { normal: [0, 0, 0] }).ok, false)
  assert.equal(sdfPrimitiveNode('plane', { normal: [0, 0, 1] }).node.offset, 0)

  const first = { op: 'sphere', r: 1 }
  const second = { op: 'box', size: [1, 1, 1] }
  assert.deepEqual(sdfCombineNode('union', first, second).node, {
    op: 'union',
    children: [first, second],
  })
  assert.equal(sdfCombineNode('smoothUnion', first, second, { k: 0 }).ok, false)
  assert.equal(sdfCombineNode('subtract', first, second).node.op, 'subtract')
  assert.equal(sdfCombineNode('intersect', first, second).node.op, 'intersect')

  const moved = sdfTransformNode('translate', first, { by: [1, 2, 3] })
  assert.deepEqual(moved.node, { op: 'translate', by: [1, 2, 3], child: first })
  assert.equal(sdfTransformNode('scale', first, { by: [1, 0, 1] }).ok, false)
  assert.equal(sdfTransformNode('offset', first, { amount: 0.1 }).node.amount, 0.1)
})

test('摘要/统计：单行文案与节点数/深度', () => {
  assert.equal(sdfNodeSummary({ op: 'sphere', r: 1 }), '球 r=1')
  assert.equal(sdfNodeSummary({ op: 'box', size: [2, 2, 2] }), '盒 2×2×2')
  assert.match(sdfNodeSummary({ op: 'rotate', euler: [Math.PI / 2, 0, 0], child: { op: 'sphere', r: 1 } }), /旋转 \(90,0,0\)°/)

  const tree = {
    op: 'union',
    children: [
      { op: 'sphere', r: 1 },
      { op: 'translate', by: [1, 0, 0], child: { op: 'box', size: [1, 1, 1] } },
    ],
  }
  const stats = sdfNodeStats(tree)
  assert.equal(stats.nodes, 4)
  assert.equal(stats.depth, 2)
  assert.deepEqual(stats.ops.sort(), ['box', 'sphere', 'translate', 'union'])
})

/* ─────────────────────────── 会话 ─────────────────────────── */

test('会话：建基元/组合/变换/选择/删除都只动客户端状态', async () => {
  const notifications = []
  const session = createGeoSdfSession({
    fetchImpl: async () => new Response('{}', { status: 200 }),
    onChange: (state) => notifications.push(state),
  })
  assert.equal(session.getState().objects.length, 0)

  const sphere = session.addPrimitive('sphere', { r: 1 })
  assert.equal(sphere.ok, true)
  assert.equal(session.getState().objects.length, 1)
  assert.equal(session.getState().selectedId, sphere.id)
  assert.equal(session.getState().objects[0].name, `球 ${sphere.id}`)

  const box = session.addPrimitive('box', { size: [2, 2, 2] })
  assert.equal(box.ok, true)
  assert.equal(session.getState().objects.length, 2)

  const union = session.addCombine('union', sphere.id, box.id)
  assert.equal(union.ok, true)
  assert.equal(session.getState().objects.length, 3)
  assert.equal(session.getState().objects[2].node.op, 'union')
  // 源对象保留。
  assert.deepEqual(
    session.getState().objects.slice(0, 2).map((object) => object.node.op),
    ['sphere', 'box'],
  )

  // 同一个对象不能和自己组合。
  assert.equal(session.addCombine('union', sphere.id, sphere.id).ok, false)

  const translated = session.applyTransform('translate', sphere.id, { by: [1, 0, 0] })
  assert.equal(translated.ok, true)
  const stored = session.getState().objects.find((object) => object.id === sphere.id)
  assert.equal(stored.node.op, 'translate')
  assert.deepEqual(stored.node.child, { op: 'sphere', r: 1 })

  assert.equal(session.select(box.id).ok, true)
  assert.equal(session.getState().selectedId, box.id)
  assert.equal(session.select('sdf-999').ok, false)

  assert.equal(session.remove(box.id).ok, true)
  assert.equal(session.getState().objects.length, 2)
  assert.notEqual(session.getState().selectedId, box.id)

  session.clear()
  assert.equal(session.getState().objects.length, 0)
  assert.equal(session.getState().selectedId, null)
  assert.ok(notifications.length > 0)
})

test('会话：分辨率/求解范围会清掉旧预览', async () => {
  const session = createGeoSdfSession({ fetchImpl: async () => meshResponse() })
  session.addPrimitive('sphere', { r: 1 })
  // 先真的生成一次预览，再改参数：旧预览必须失效，不能拿上一棵树的结果冒充。
  assert.equal((await session.preview()).ok, true)
  assert.notEqual(session.getState().preview, null)

  assert.equal(session.setResolution('96').ok, true)
  assert.equal(session.getState().resolution, 96)
  assert.equal(session.getState().preview, null)

  assert.equal(session.setBounds({ min: [-2, -2, -2], max: [2, 2, 2] }).ok, true)
  assert.deepEqual(session.getState().bounds, { min: [-2, -2, -2], max: [2, 2, 2] })
  assert.equal(session.setBounds({ min: [1, 0, 0], max: [1, 1, 1] }).ok, false)
  assert.equal(session.setResolution('32').ok, false)
})

test('会话：预览请求体、响应归一化与失败原文', async () => {
  const { calls, fetchImpl } = recorder(() => meshResponse())
  const session = createGeoSdfSession({ fetchImpl })
  const sphere = session.addPrimitive('sphere', { r: 1 })
  session.setResolution('64')

  const result = await session.preview()
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/sdf/mesh')
  assert.deepEqual(calls[0].body.node, { op: 'sphere', r: 1 })
  assert.equal(calls[0].body.resolution, 64)
  assert.deepEqual(calls[0].body.bounds, { min: [-1, -1, -1], max: [1, 1, 1] })

  const state = session.getState()
  assert.equal(state.preview.objectId, sphere.id)
  assert.equal(state.preview.mesh.positions.length, 12)
  assert.equal(state.preview.mesh.indices.length, 6)
  assert.equal(state.preview.info.triangleCount, 2)
  assert.equal(state.preview.info.cells, 64)
  assert.equal(state.preview.info.key, 'sdf-key-fixture')
  assert.equal(state.previewError, null)

  // 换成失败响应：错误码/字段/原文都要保留，且旧预览清空。
  const failing = recorder(() =>
    errorResponse(422, {
      code: 'sdf-mesh-empty',
      message: 'SDF 网格为空：表面不在包围盒内，或单独对无限平面求网格。',
      field: 'node',
    }),
  )
  const broken = createGeoSdfSession({ fetchImpl: failing.fetchImpl })
  broken.addPrimitive('plane', { normal: [0, 0, 1] })
  const failure = await broken.preview()
  assert.equal(failure.ok, false)
  assert.equal(failure.code, 'sdf-mesh-empty')
  assert.match(failure.message, /网格为空/)
  assert.equal(broken.getState().preview, null)
  assert.equal(broken.getState().previewError.code, 'sdf-mesh-empty')
  assert.equal(broken.getState().previewError.field, 'node')
  assert.equal(broken.getState().previewBusy, false)
})

test('会话：转网格复用预览、写 kind:mesh payload、保留 SDF 树', async () => {
  const { calls, fetchImpl } = recorder(() => meshResponse())
  const geo = fakeGeoSession()
  const session = createGeoSdfSession({ fetchImpl, geoSession: geo })
  const sphere = session.addPrimitive('sphere', { r: 1 })
  session.setResolution('64')
  const preview = await session.preview()
  assert.equal(preview.ok, true)
  assert.equal(calls.length, 1)

  const converted = await session.toMesh()
  assert.equal(converted.ok, true)
  assert.equal(converted.id, 'ms-1')
  assert.equal(converted.triangleCount, 2)
  // 复用预览：没有再发第二次请求。
  assert.equal(calls.length, 1)
  assert.equal(geo.created.length, 1)
  const payload = geo.created[0]
  assert.equal(payload.kind, 'mesh')
  assert.equal(payload.vertexCount, 4)
  assert.equal(payload.triangleCount, 2)
  assert.equal(typeof payload.positionsBase64, 'string')
  assert.equal(typeof payload.indicesBase64, 'string')
  const decoded = decodeMeshGeometry(payload)
  assert.equal(decoded.positions.length, 12)
  assert.deepEqual([...decoded.indices], [0, 1, 2, 0, 2, 3])
  // 树仍在，且记住了转换结果。
  assert.equal(session.getState().objects.length, 1)
  assert.equal(session.getState().objects[0].id, sphere.id)
  assert.equal(session.getState().lastMesh.id, 'ms-1')
  // 转换后预览清掉：文档网格自己会画，避免两层几何重叠。
  assert.equal(session.getState().preview, null)
})

test('会话：无预览时转网格会先补一次预览；文档未加载/无选择直接失败', async () => {
  const { calls, fetchImpl } = recorder(() => meshResponse())
  const geo = fakeGeoSession()
  const session = createGeoSdfSession({ fetchImpl, geoSession: geo })
  assert.equal((await session.toMesh()).ok, false)

  session.addPrimitive('sphere', { r: 1 })
  const converted = await session.toMesh()
  assert.equal(converted.ok, true)
  assert.equal(calls.length, 1)

  const unloaded = createGeoSdfSession({
    fetchImpl,
    geoSession: {
      getState: () => ({ loaded: false, busy: false, document: null }),
      create: async () => {
        throw new Error('不应写入未加载的文档')
      },
    },
  })
  unloaded.addPrimitive('sphere', { r: 1 })
  const blocked = await unloaded.toMesh()
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /文档尚未加载/)
})

test('P312：SDF 树的眼睛只改 visible，选中/预览不被删除', async () => {
  const session = createGeoSdfSession({
    fetchImpl: async () => {
      throw new Error('可见性测试不应发请求')
    },
  })
  const created = session.addPrimitive('sphere', { r: 1 })
  assert.equal(created.ok, true)
  const id = created.id
  assert.equal(session.getState().objects[0].visible, true)

  const hidden = session.setVisible(id, false)
  assert.deepEqual(hidden, { ok: true, id, visible: false })
  assert.equal(session.getState().objects[0].visible, false)
  assert.equal(session.getState().objects.length, 1, '隐藏不是删除')
  assert.equal(session.getState().selectedId, id, '隐藏不改变选中')
  assert.equal(session.setVisible('missing', false).ok, false)

  session.setVisible(id, true)
  assert.equal(session.getState().objects[0].visible, true)
})
