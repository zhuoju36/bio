/**
 * 原生控制网客户端契约测试（P258/S5，Node + mock fetch）。
 *
 * 钉住的决策点：
 *  - 响应归一化：畸形控制网/网格**不画**（返回 null），不把 NaN 塞进渲染层；
 *  - 几何：2×2/3×3 控制网线段数与极点下标；拖动预览只改被拖极点；
 *  - 能力：无 binary / 握手失败 / 构建未声明 → `controlNetReason` 给可读原因，
 *    命令据此禁用；可用返回 null；
 *  - 选择 → 2×2 精确极点：只有"平面四边面"能转，其它曲面显式拒绝并说明原因；
 *  - 会话：状态/建面/改极点/重建/关闭；失败保留服务端原文，不拿上一版冒充。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTROL_NET_ENDPOINTS,
  buildControlNetSpecFromSelection,
  buildDefaultControlNetSpec,
  buildPoleEditPayload,
  controlNetPoles,
  controlNetReason,
  controlNetSegments,
  controlNetSummary,
  createControlNetSession,
  describeControlNetState,
  normalizeControlNet,
  normalizeUntrimmedFace,
  untrimmedFaceSummary,
} from '../geo-control-net.js'

const NET = {
  surfaceId: 'surface-1',
  degreeU: 1,
  degreeV: 1,
  poles: [
    [
      [0, 0, 0],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [1, 1, 0],
    ],
  ],
  weights: null,
  rational: false,
  knotsU: [0, 1],
  knotsV: [0, 1],
  multiplicitiesU: [2, 2],
  multiplicitiesV: [2, 2],
  periodic: false,
}

const FACE = {
  surfaceId: 'surface-1',
  faceId: 'face-1',
  faceCount: 1,
  triangleCount: 2,
  area: 1,
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  mesh: {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    indices: [0, 1, 2, 0, 2, 3],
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

/** mock fetch：按 pathname 分派；记录请求体。 */
function makeHarness(handlers = {}) {
  const calls = []
  const defaults = {
    [CONTROL_NET_ENDPOINTS.status]: () =>
      response(200, { ok: true, available: true, binPath: '/tmp/bin', occtVersion: '7.9.1' }),
    [CONTROL_NET_ENDPOINTS.create]: () =>
      response(200, { ok: true, controlNet: NET, face: FACE }),
    [CONTROL_NET_ENDPOINTS.read]: () => response(200, { ok: true, controlNet: NET }),
    [CONTROL_NET_ENDPOINTS.pole]: () =>
      response(200, { ok: true, controlNet: NET, face: FACE }),
    [CONTROL_NET_ENDPOINTS.untrim]: () => response(200, { ok: true, face: FACE }),
    [CONTROL_NET_ENDPOINTS.network]: () =>
      response(200, {
        ok: true,
        snapshot: {
          brep: { codec: 'occt-brep@1', dataBase64: 'QUJD' },
          topology: { solid: false, faces: [{ area: 1, triangleCount: 2 }], edges: [] },
          mesh: { positionsBase64: 'AAAA', indicesBase64: 'AAAA', triangleCount: 2, vertexCount: 4 },
          area: 1,
          bounds: { min: [0, 0, 0], max: [1, 1, 0] },
          valid: true,
          mode: 'network-2x2',
        },
      }),
    [CONTROL_NET_ENDPOINTS.close]: () => response(200, { ok: true, closed: true }),
  }
  const fetchImpl = async (path, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method, body })
    const pathname = path.split('?')[0]
    const handler = handlers[pathname] ?? defaults[pathname]
    if (handler === undefined) {
      return response(404, { ok: false, error: { code: 'native-surface-unknown-route', message: pathname } })
    }
    return handler({ path, method, body })
  }
  const session = createControlNetSession({ fetchImpl })
  return { session, calls }
}

/* ─────────────────────────── 归一化 / 几何 ─────────────────────────── */

test('normalizeControlNet：合法控制网保留极点/阶数，权值为 null', () => {
  const net = normalizeControlNet(NET)
  assert.ok(net !== null)
  assert.equal(net.surfaceId, 'surface-1')
  assert.equal(net.degreeU, 1)
  assert.equal(net.poles.length, 2)
  assert.deepEqual(net.poles[0][1], [0, 1, 0])
  assert.equal(net.weights, null)
  assert.equal(net.rational, false)
})

test('normalizeControlNet：畸形/非矩形/NaN 极点返回 null（不画坏几何）', () => {
  assert.equal(normalizeControlNet(null), null)
  assert.equal(normalizeControlNet({ ...NET, poles: undefined }), null)
  assert.equal(
    normalizeControlNet({
      ...NET,
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [[1, 0, 0]],
      ],
    }),
    null,
  )
  assert.equal(
    normalizeControlNet({
      ...NET,
      poles: [
        [
          [0, 0, Number.NaN],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    }),
    null,
  )
  assert.equal(normalizeControlNet({ ...NET, degreeU: 0 }), null)
})

test('normalizeControlNet：有理曲面权值同形校验，非正权值拒绝', () => {
  const rational = normalizeControlNet({
    ...NET,
    weights: [
      [1, 1],
      [1, 1],
    ],
    rational: true,
  })
  assert.ok(rational !== null)
  assert.equal(rational.rational, true)
  assert.deepEqual(rational.weights, [
    [1, 1],
    [1, 1],
  ])
  assert.equal(normalizeControlNet({ ...NET, weights: [[1, 1]] }), null)
  assert.equal(
    normalizeControlNet({
      ...NET,
      weights: [
        [1, 0],
        [1, 1],
      ],
    }),
    null,
  )
})

test('normalizeUntrimmedFace：合法网格保留面积/包围盒；缺 mesh 返回 null', () => {
  const face = normalizeUntrimmedFace(FACE)
  assert.ok(face !== null)
  assert.equal(face.faceId, 'face-1')
  assert.equal(face.area, 1)
  assert.deepEqual(face.mesh.indices, [0, 1, 2, 0, 2, 3])
  assert.equal(normalizeUntrimmedFace({ ...FACE, mesh: undefined }), null)
  assert.equal(normalizeUntrimmedFace({ ...FACE, mesh: { positions: [0, 0, 0] } }), null)
})

test('controlNetSegments：2×2 网 4 段（u 方向 2 + v 方向 2），3×3 网 12 段', () => {
  const net = normalizeControlNet(NET)
  const segments = controlNetSegments(net)
  assert.equal(segments.length, 4)
  const three = normalizeControlNet({
    ...NET,
    poles: [
      [
        [0, 0, 0],
        [0, 1, 0],
        [0, 2, 0],
      ],
      [
        [1, 0, 0],
        [1, 1, 0],
        [1, 2, 0],
      ],
      [
        [2, 0, 0],
        [2, 1, 0],
        [2, 2, 0],
      ],
    ],
  })
  assert.equal(controlNetSegments(three).length, 12)
})

test('controlNetSegments：拖动预览只替换被拖极点（其余仍读控制网）', () => {
  const net = normalizeControlNet(NET)
  const preview = { u: 1, v: 1, position: [1, 1, 5] }
  const segments = controlNetSegments(net, preview)
  // u=1,v=1 只出现在两条段里（u 方向的 v0-v1、v 方向的 u0-u1）。
  const moved = segments.filter((segment) =>
    segment.some((point) => point[2] === 5),
  )
  assert.equal(moved.length, 2)
  assert.ok(segments.some((segment) => segment[1][2] === 5 || segment[0][2] === 5))
})

test('controlNetPoles：0 基 u/v 与坐标一一对应', () => {
  const net = normalizeControlNet(NET)
  const poles = controlNetPoles(net)
  assert.equal(poles.length, 4)
  assert.deepEqual(poles[3], { u: 1, v: 1, position: [1, 1, 0] })
})

test('摘要：控制网给极点网格/阶数，未修剪面给面积/三角形数', () => {
  const net = normalizeControlNet(NET)
  assert.match(controlNetSummary(net), /2×2 极点/)
  assert.match(controlNetSummary(net), /度 u=1 \/ v=1/)
  assert.match(untrimmedFaceSummary(normalizeUntrimmedFace(FACE)), /1\.000000 m²/)
})

/* ─────────────────────────── 能力原因 ─────────────────────────── */

test('controlNetReason：未查询 → 正在读取；不可用 → 服务端原因原文；可用 → null', () => {
  assert.match(controlNetReason(null), /正在读取/)
  const reason = controlNetReason({
    available: false,
    reason: '未设置 BIO_OCCT_NATIVE_BIN（原生 sidecar 路径）',
  })
  assert.match(reason, /原生控制网不可用/)
  assert.match(reason, /BIO_OCCT_NATIVE_BIN/)
  assert.equal(controlNetReason({ available: true }), null)
})

/* ─────────────────────── 选择 → 2×2 控制网 ─────────────────────── */

function documentWith(objects) {
  const points = [
    { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', point: [4, 0, 0] },
    { kind: 'point', id: 'pt-3', point: [4, 2, 0] },
    { kind: 'point', id: 'pt-4', point: [0, 2, 0] },
    { kind: 'point', id: 'pt-5', point: [0, 0, 2] },
  ]
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 5, curve: 1, surface: objects.length },
    objects: normalizeLegacyObjects([...points, ...objects]),
  }
}

const RECT_CURVE = {
  kind: 'polyline',
  id: 'cv-1',
  points: [
    [0, 0, 0],
    [4, 0, 0],
    [4, 2, 0],
    [0, 2, 0],
  ],
  closed: true,
}

const PLANAR = { kind: 'planar-surface', id: 'sf-1', boundaries: ['cv-1'] }
const EXTRUDE = {
  kind: 'extrude-surface',
  id: 'sf-2',
  profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
  vector: [0, 0, 2],
}

test('buildControlNetSpecFromSelection：平面四边面 → 2×2 极点（沿边界环）', () => {
  const document = documentWith([RECT_CURVE, PLANAR])
  const built = buildControlNetSpecFromSelection({ document, selectedIds: ['sf-1'] })
  assert.equal(built.ok, true)
  assert.equal(built.objectId, 'sf-1')
  assert.deepEqual(built.spec.poles, [
    [
      [0, 0, 0],
      [0, 2, 0],
    ],
    [
      [4, 0, 0],
      [4, 2, 0],
    ],
  ])
  assert.equal(built.spec.degreeU, 1)
  assert.equal(built.spec.degreeV, 1)
})

test('buildControlNetSpecFromSelection：非四角曲面/未选/多选都给可读原因', () => {
  const document = documentWith([RECT_CURVE, PLANAR, EXTRUDE])
  const none = buildControlNetSpecFromSelection({ document, selectedIds: [] })
  assert.equal(none.ok, false)
  assert.match(none.message, /四角曲面/)

  const many = buildControlNetSpecFromSelection({ document, selectedIds: ['sf-1', 'sf-2'] })
  assert.equal(many.ok, false)
  assert.match(many.message, /只处理 1 张/)

  const notSurface = buildControlNetSpecFromSelection({ document, selectedIds: ['cv-1'] })
  assert.equal(notSurface.ok, false)
  assert.match(notSurface.message, /不是曲面/)

  const extrude = buildControlNetSpecFromSelection({ document, selectedIds: ['sf-2'] })
  assert.equal(extrude.ok, false)
  assert.match(extrude.message, /没有 4 个角点/)
})

test('buildDefaultControlNetSpec：3×3 默认网（只拷贝，不改常量）', () => {
  const spec = buildDefaultControlNetSpec()
  assert.equal(spec.poles.length, 3)
  assert.equal(spec.poles[0].length, 3)
  spec.poles[0][0][0] = 999
  assert.notEqual(buildDefaultControlNetSpec().poles[0][0][0], 999)
})

test('buildPoleEditPayload：u/v 整数、point 有限；非法给可读原因', () => {
  const ok = buildPoleEditPayload('surface-1', 1, 1, [1, 1, 2])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.payload, { surfaceId: 'surface-1', u: 1, v: 1, point: [1, 1, 2] })
  assert.equal(buildPoleEditPayload('', 0, 0, [0, 0, 0]).ok, false)
  assert.equal(buildPoleEditPayload('surface-1', -1, 0, [0, 0, 0]).ok, false)
  assert.equal(buildPoleEditPayload('surface-1', 0.5, 0, [0, 0, 0]).ok, false)
  assert.equal(buildPoleEditPayload('surface-1', 0, 0, [0, 0, Number.NaN]).ok, false)
})

test('describeControlNetState：未创建/不可用/有网三种文案', () => {
  assert.match(
    describeControlNetState({
      status: null,
      net: null,
      face: null,
      error: null,
    }),
    /未创建/,
  )
  assert.match(
    describeControlNetState({
      status: { available: false, reason: '没 binary' },
      net: null,
      face: null,
      error: null,
    }),
    /不可用/,
  )
  const text = describeControlNetState({
    status: { available: true },
    net: normalizeControlNet(NET),
    face: normalizeUntrimmedFace(FACE),
    error: null,
  })
  assert.match(text, /2×2 极点/)
  assert.match(text, /face-1/)
})

/* ─────────────────────────── 会话 ─────────────────────────── */

test('会话：status 不可用时给原因，create 不会拿旧控制网冒充', async () => {
  const harness = makeHarness({
    [CONTROL_NET_ENDPOINTS.status]: () =>
      response(200, {
        ok: true,
        available: false,
        reason: '未设置 BIO_OCCT_NATIVE_BIN（原生 sidecar 路径）',
      }),
    [CONTROL_NET_ENDPOINTS.create]: () =>
      response(503, {
        ok: false,
        error: {
          code: 'geometry-native-unavailable',
          message: '原生曲面需要 OCCT sidecar：BIO_OCCT_NATIVE_BIN 未设置',
        },
      }),
  })
  const status = await harness.session.refreshStatus()
  assert.equal(status.ok, true)
  const state = harness.session.getState()
  assert.equal(state.status.available, false)
  assert.match(state.text, /不可用/)
  const created = await harness.session.create(buildDefaultControlNetSpec())
  assert.equal(created.ok, false)
  assert.equal(created.code, 'geometry-native-unavailable')
  assert.match(created.message, /BIO_OCCT_NATIVE_BIN/)
  assert.equal(harness.session.getState().net, null)
  assert.equal(harness.session.getState().error !== null, true)
})

test('会话：create 返回控制网 + 未修剪面（一条请求），状态可读', async () => {
  const harness = makeHarness()
  const created = await harness.session.create(buildDefaultControlNetSpec())
  assert.equal(created.ok, true)
  assert.equal(harness.calls.length, 1)
  assert.deepEqual(harness.calls[0].body, buildDefaultControlNetSpec())
  const state = harness.session.getState()
  assert.equal(state.net.surfaceId, 'surface-1')
  assert.equal(state.face.faceId, 'face-1')
  assert.match(state.text, /2×2 极点/)
  assert.equal(harness.session.getNet().surfaceId, 'surface-1')
  assert.equal(harness.session.getFace().area, 1)
})

test('会话：setPole 后控制网/面一起更新；失败保留上一版并给原文', async () => {
  const harness = makeHarness()
  await harness.session.create(buildDefaultControlNetSpec())
  const moved = await harness.session.setPole(1, 1, [1, 1, 3])
  assert.equal(moved.ok, true)
  assert.deepEqual(harness.calls.at(-1).body, {
    surfaceId: 'surface-1',
    u: 1,
    v: 1,
    point: [1, 1, 3],
  })
  assert.deepEqual(harness.session.getState().lastPole, { u: 1, v: 1, position: [1, 1, 3] })

  // 服务端拒绝：状态里保留上一版控制网，error 是原文。
  const failing = makeHarness({
    [CONTROL_NET_ENDPOINTS.pole]: () =>
      response(400, {
        ok: false,
        error: { code: 'solid-invalid-parameter', message: 'u 超出控制网范围', field: 'u' },
      }),
  })
  await failing.session.create(buildDefaultControlNetSpec())
  const rejected = await failing.session.setPole(9, 9, [0, 0, 0])
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'solid-invalid-parameter')
  assert.match(rejected.message, /超出控制网范围/)
  assert.equal(failing.session.getState().net.surfaceId, 'surface-1')
  assert.match(failing.session.getState().error, /超出控制网范围/)
})

test('会话：untrim 只换面；close 清空并释放；读/关的失败原文透出', async () => {
  const harness = makeHarness({
    [CONTROL_NET_ENDPOINTS.untrim]: () =>
      response(200, { ok: true, face: { ...FACE, triangleCount: 152, area: 8.4 } }),
  })
  await harness.session.create(buildDefaultControlNetSpec())
  const untrimmed = await harness.session.untrim()
  assert.equal(untrimmed.ok, true)
  assert.equal(harness.session.getState().face.area, 8.4)

  const closed = await harness.session.close()
  assert.equal(closed.ok, true)
  assert.equal(harness.session.getState().net, null)
  assert.equal(harness.session.getState().face, null)

  const failing = makeHarness({
    [CONTROL_NET_ENDPOINTS.close]: () =>
      response(503, { ok: false, error: { code: 'geometry-native-unavailable', message: 'sidecar 已退出' } }),
  })
  await failing.session.create(buildDefaultControlNetSpec())
  const failedClose = await failing.session.close()
  assert.equal(failedClose.ok, false)
  assert.match(failedClose.message, /sidecar 已退出/)
  assert.equal(failing.session.getState().net, null, 'close 先清本地，不留"已关但画面还在"')
})

test('会话：网络错误 → 可读 message；release 后所有操作失败（不悬挂）', async () => {
  const network = makeHarness({
    [CONTROL_NET_ENDPOINTS.status]: () => {
      throw new Error('ECONNREFUSED')
    },
  })
  const status = await network.session.refreshStatus()
  assert.equal(status.ok, false)
  assert.match(network.session.getState().status.reason, /ECONNREFUSED/)

  const harness = makeHarness()
  harness.session.release()
  const result = await harness.session.create(buildDefaultControlNetSpec())
  assert.equal(result.ok, false)
  assert.equal(result.code, 'native-surface-released')
})

/* ───────────────────── P274：曲线网建面（NetworkSrf） ───────────────────── */

test('P274 会话：networkSurface 发曲线/分组，成功返回原生快照', async () => {
  const harness = makeHarness()
  const spec = {
    curves: [
      [[0, 0, 0], [1, 0, 0]],
      [[0, 1, 0], [1, 1, 0]],
      [[0, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [1, 1, 0]],
    ],
    uCount: 2,
  }
  const result = await harness.session.networkSurface(spec)
  assert.equal(result.ok, true)
  assert.equal(result.snapshot.brep.dataBase64, 'QUJD')
  assert.equal(result.snapshot.mode, 'network-2x2')
  const call = harness.calls.find((entry) => entry.path === CONTROL_NET_ENDPOINTS.network)
  assert.ok(call !== undefined)
  assert.equal(call.method, 'POST')
  assert.deepEqual(call.body, spec)
  assert.equal(harness.session.getState().error, null)
})

test('P274 会话：服务端 422 原文透出，不返回快照、不伪造网格', async () => {
  const harness = makeHarness({
    [CONTROL_NET_ENDPOINTS.network]: () =>
      response(422, {
        ok: false,
        error: {
          code: 'solid-operation-failed',
          message: '曲线网不闭合：curves[0] 的起点没有与任何其它曲线的端点相接。',
        },
      }),
  })
  const result = await harness.session.networkSurface({
    curves: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]],
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'solid-operation-failed')
  assert.match(result.message, /不闭合/)
  assert.equal(result.snapshot, undefined)
  assert.match(harness.session.getState().error, /不闭合/)
})

test('P274 会话：响应缺 brep → native-surface-invalid（不写半截快照）', async () => {
  const harness = makeHarness({
    [CONTROL_NET_ENDPOINTS.network]: () =>
      response(200, { ok: true, snapshot: { topology: {}, mesh: {} } }),
  })
  const result = await harness.session.networkSurface({
    curves: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]],
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'native-surface-invalid')
  assert.match(result.message, /brep/)
})

test('P274 状态归一化：保留 surfaceNetwork/brepFillet/meshToBrep 实际绑定', async () => {
  const harness = makeHarness({
    [CONTROL_NET_ENDPOINTS.status]: () =>
      response(200, {
        ok: true,
        available: true,
        surfaceNetwork: true,
        brepFillet: false,
        meshToBrep: true,
      }),
  })
  const status = await harness.session.refreshStatus()
  assert.equal(status.ok, true)
  const state = harness.session.getState().status
  assert.equal(state.surfaceNetwork, true)
  assert.equal(state.brepFillet, false)
  assert.equal(state.meshToBrep, true)
})
