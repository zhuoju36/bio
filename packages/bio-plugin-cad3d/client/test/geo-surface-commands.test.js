/**
 * 曲面编辑命令表测试（P192/M3 收尾；纯描述符，不加载 DOM / three）。
 *
 * 钉住三类用户可见决策：
 *  - 「为什么点不了」：内核未就绪 / 忙 / 文档未加载 / 没选 / 类型不对 / 数量不对；
 *  - 「请求体发什么」：缝合的 surfaceIds/tolerance 归一化，修剪平面由 CPlane + offset
 *    推导（origin = CPlane.origin + normal*offset，normal = CPlane.normal）；
 *  - 「失败原文」：动作返回 `{ok:false,message}` 时 notify 必须原样透出。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SURFACE_EDGE_SELECTION,
  SURFACE_EXTEND_SELECTION,
  SURFACE_JOIN_SELECTION,
  SURFACE_MATCH_SELECTION,
  SURFACE_NETWORK_SELECTION,
  SURFACE_OFFSET_SELECTION,
  SURFACE_POLY_FILLET_SELECTION,
  SURFACE_POLY_UNTRI_M_SELECTION,
  SURFACE_REBUILD_SELECTION,
  SURFACE_SHELL_SELECTION,
  SURFACE_SINGLE_SELECTION,
  SURFACE_SWEEP2_SELECTION,
  SURFACE_TRIM_CURVE_KEEPS,
  SURFACE_TRIM_CURVE_SELECTION,
  SURFACE_TRIM_KEEP_SIDES,
  SURFACE_TRIM_OFFSET_LIMIT,
  buildEdgeSurfacePayload,
  buildFlipPatch,
  buildJoinPayload,
  buildMatchSurfacePatch,
  buildNetworkSurfacePayload,
  buildOffsetSurfacePayload,
  buildPolySurfacePayload,
  buildSewPayload,
  buildShellSurfacePayload,
  buildSweep2KernelSpec,
  buildTrimCurvePayload,
  createGeoSurfaceCommands,
  extendExtrudeSurfacePatch,
  extendNurbsSurfacePatch,
  isClosedCurveObject,
  isGeneratedSurfaceObject,
  matchSurfaceReport,
  resolveEdgeSurfaceSpec,
  resolveNetworkSurfaceSpec,
  resolveSurfaceMatchSpec,
  resolveSweep2Spec,
  resolveTrimCutterPolygons,
  surfaceEdgeReason,
  surfaceEdgeSelection,
  surfaceNativeBlockedReason,
  selectedSurfaceObjects,
  surfaceEditReason,
  surfaceHistoryBaseReason,
  surfaceHistoryReason,
  surfaceBlendReason,
  surfaceMatchReason,
  surfaceMatchSelection,
  surfaceNetworkReason,
  surfaceNetworkSelection,
  surfacePolyBlendReason,
  surfaceHistorySelection,
  surfacePolyFilletReason,
  surfacePolySurfaceReason,
  surfacePolyUntrimReason,
  suggestMatchSides,
  trimPlaneOf,
} from '../geo-surface-commands.js'

const POINT = { kind: 'point', id: 'pt-1', point: [0, 0, 0] }
const PLANAR_A = {
  kind: 'planar-surface',
  id: 'sf-1',
  origin: 'pt-1',
  u: 'pt-2',
  v: 'pt-3',
}
const PLANAR_B = {
  kind: 'planar-surface',
  id: 'sf-2',
  origin: 'pt-4',
  u: 'pt-5',
  v: 'pt-6',
}
const EXTRUDE = {
  kind: 'extrude-surface',
  id: 'sf-3',
  profile: ['pt-1', 'pt-2', 'pt-3'],
  vector: [0, 0, 2],
}
const CLOSED_CIRCLE = normalizeLegacyObjects([{
  kind: 'circle',
  id: 'cv-1',
  center: [2, 2, 0],
  normal: [0, 0, 1],
  radius: 1,
}])[0]
const OPEN_POLYLINE = normalizeLegacyObjects([{
  kind: 'polyline',
  id: 'cv-2',
  points: [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ],
  closed: false,
}])[0]
const TRIMMED = {
  kind: 'trimmed-surface',
  id: 'sf-trim',
  source: 'sf-1',
  cutters: ['cv-1'],
  keep: 'inside',
}

function makeDocument(objects = [POINT, PLANAR_A, PLANAR_B, EXTRUDE]) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 6, curve: 0, surface: 3, mesh: 0 },
    objects: normalizeLegacyObjects(objects),
  }
}

function geoState(overrides = {}) {
  return {
    document: makeDocument(),
    selectedIds: [],
    loaded: true,
    busy: false,
    lastError: null,
    ...overrides,
  }
}

function kernelState(overrides = {}) {
  return {
    kernel: { ready: true, message: '' },
    busy: false,
    ...overrides,
  }
}

function makeHarness({
  state = geoState(),
  kernel = kernelState(),
  native = null,
  nativeSurface = null,
  actions = {},
} = {}) {
  const toasts = []
  const calls = []
  const defaults = {
    sew: async () => {
      calls.push('sew')
      return { ok: true }
    },
    trim: async () => {
      calls.push('trim')
      return { ok: true }
    },
    join: async () => {
      calls.push('join')
      return { ok: true }
    },
    trimCurve: async () => {
      calls.push('trimCurve')
      return { ok: true }
    },
    untrim: async () => {
      calls.push('untrim')
      return { ok: true }
    },
    offsetSrf: async () => {
      calls.push('offsetSrf')
      return { ok: true }
    },
    shell: async () => {
      calls.push('shell')
      return { ok: true }
    },
    edgeSrf: async () => {
      calls.push('edgeSrf')
      return { ok: true }
    },
    flip: async () => {
      calls.push('flip')
      return { ok: true }
    },
    rebuild: async () => {
      calls.push('rebuild')
      return { ok: true }
    },
    seam: async () => {
      calls.push('seam')
      return { ok: true }
    },
    networkSrf: async () => {
      calls.push('networkSrf')
      return { ok: true }
    },
    matchSrf: async () => {
      calls.push('matchSrf')
      return { ok: true }
    },
  }
  const commands = createGeoSurfaceCommands({
    getGeoState: () => state,
    getKernelState: () => kernel,
    getNativeBrepState: () => native,
    getNativeSurfaceState: () => nativeSurface,
    notify: (message, kind) => toasts.push({ message, kind }),
    actions: { ...defaults, ...actions },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  return { commands, byId, toasts, calls }
}

test('命令表：S3+S4 固定 id + 建模页「曲面编辑」组', () => {
  const { commands } = makeHarness()
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.surface.sew',
      'cad3d.surface.trim',
      'cad3d.surface.join',
      'cad3d.surface.trim-curve',
      'cad3d.surface.untrim',
      'cad3d.surface.offset-srf',
      'cad3d.surface.shell',
      'cad3d.surface.edge-srf',
      'cad3d.surface.flip',
      'cad3d.surface.rebuild',
      'cad3d.surface.seam',
      'cad3d.surface.polysurface',
      'cad3d.surface.extract-face',
      'cad3d.surface.explode',
      'cad3d.surface.face-color-clear',
      'cad3d.surface.split',
      'cad3d.surface.polysurface-rebuild',
      'cad3d.surface.fillet-edge',
      'cad3d.surface.blend-edge',
      'cad3d.surface.untrim-face',
      'cad3d.surface.blend',
      'cad3d.surface.fillet-srf',
      'cad3d.surface.match-srf',
      'cad3d.surface.network',
      'cad3d.surface.match',
      'cad3d.surface.sweep2',
      'cad3d.surface.extend',
      'cad3d.surface.network-srf',
    ],
  )
  // Join / trim-curve 的 hint 必须与 Sew/按平面 trim 明确区分（历史 vs 临时）。
  assert.match(commands[2].hint, /保留历史/)
  assert.match(commands[2].hint, /一条 undo/)
  assert.match(commands[3].hint, /trimmed-surface/)
  assert.match(commands[0].hint, /临时结果/)
  for (const command of commands) {
    assert.equal(command.tab, 'model')
    assert.equal(command.group, 'cad3d-surface')
    assert.equal(command.groupLabel, '曲面编辑')
    assert.equal(typeof command.run, 'function')
  }
})

test('生成曲面：六种 kind 都算，点/曲线不算', () => {
  for (const kind of [
    'planar-surface',
    'extrude-surface',
    'revolve-surface',
    'loft-surface',
    'sweep-surface',
    'patch-surface',
  ]) {
    assert.equal(isGeneratedSurfaceObject({ kind }), true, kind)
  }
  assert.equal(isGeneratedSurfaceObject(POINT), false)
  assert.equal(isGeneratedSurfaceObject({ kind: 'line' }), false)
  assert.equal(isGeneratedSurfaceObject(null), false)
})

test('内核未就绪：禁用并原样显示内核 message', () => {
  const { byId } = makeHarness({
    state: geoState({ selectedIds: ['sf-1', 'sf-2'] }),
    kernel: kernelState({
      kernel: { ready: false, message: 'OCCT wasm 尚未加载完成' },
    }),
  })
  const sew = byId.get('cad3d.surface.sew')
  assert.equal(sew.enabled(), false)
  assert.equal(sew.disabledReason(), 'OCCT wasm 尚未加载完成')
})

test('忙 / 文档未加载：给可行动原因', () => {
  const busyKernel = makeHarness({
    state: geoState({ selectedIds: ['sf-1', 'sf-2'] }),
    kernel: kernelState({ busy: true }),
  }).byId.get('cad3d.surface.sew')
  assert.equal(busyKernel.disabledReason(), '正在执行三维操作，请稍候。')

  const busyGeo = makeHarness({
    state: geoState({ selectedIds: ['sf-1', 'sf-2'], busy: true }),
  }).byId.get('cad3d.surface.trim')
  assert.equal(busyGeo.disabledReason(), '正在执行几何操作，请稍候。')

  const unloaded = makeHarness({
    state: geoState({ document: null, loaded: false, lastError: '几何服务暂时不可用（HTTP 503）。' }),
  }).byId.get('cad3d.surface.trim')
  assert.equal(unloaded.enabled(), false)
  assert.equal(unloaded.disabledReason(), '几何服务暂时不可用（HTTP 503）。')
})

test('选择规则：缝合 ≥2 曲面、修剪恰好 1 曲面、非曲面与已删除对象', () => {
  // 没选：两条命令都禁用，文案分别是"至少 2 / 1"。
  const empty = makeHarness()
  assert.equal(
    empty.byId.get('cad3d.surface.sew').disabledReason(),
    '先选中至少 2 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。',
  )
  assert.equal(
    empty.byId.get('cad3d.surface.trim').disabledReason(),
    '先选中 1 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。',
  )

  // 只选 1 个曲面：缝合并发不了，修剪可以。
  const one = makeHarness({ state: geoState({ selectedIds: ['sf-1'] }) })
  assert.equal(one.byId.get('cad3d.surface.sew').enabled(), false)
  assert.match(one.byId.get('cad3d.surface.sew').disabledReason(), /至少需要 2 个曲面/)
  assert.equal(one.byId.get('cad3d.surface.trim').enabled(), true)
  assert.equal(one.byId.get('cad3d.surface.trim').disabledReason(), '')

  // 两个曲面：两条都可用。
  const two = makeHarness({ state: geoState({ selectedIds: ['sf-1', 'sf-2'] }) })
  assert.equal(two.byId.get('cad3d.surface.sew').enabled(), true)
  assert.equal(two.byId.get('cad3d.surface.trim').enabled(), false)
  assert.match(two.byId.get('cad3d.surface.trim').disabledReason(), /恰好 1 个曲面/)

  // 选中点：不是曲面，原因带 id 与 kind。
  const point = makeHarness({ state: geoState({ selectedIds: ['sf-1', 'pt-1'] }) })
  assert.match(point.byId.get('cad3d.surface.sew').disabledReason(), /pt-1 不是曲面/)
  assert.match(point.byId.get('cad3d.surface.sew').disabledReason(), /kind=point/)

  // 选中对象已不存在：不按"数量足够"放行。
  const missing = makeHarness({ state: geoState({ selectedIds: ['sf-1', 'sf-999'] }) })
  assert.equal(
    missing.byId.get('cad3d.surface.sew').disabledReason(),
    '选中的对象已不存在，请重新选择。',
  )

  // 纯函数也能拿到选择对象（已删除的被单列）。
  const selected = selectedSurfaceObjects(geoState({ selectedIds: ['sf-1', 'sf-999'] }))
  assert.deepEqual(selected.objects.map((object) => object.id), ['sf-1'])
  assert.deepEqual(selected.missing, ['sf-999'])
})

test('surfaceEditReason：kernelState 就绪 + 切到挤出/旋转等 kind 都可用', () => {
  assert.equal(
    surfaceEditReason(geoState({ selectedIds: ['sf-3'] }), kernelState(), 'trim'),
    null,
  )
  assert.equal(
    surfaceEditReason(geoState({ selectedIds: ['sf-1', 'sf-3'] }), kernelState(), 'sew'),
    null,
  )
})

test('命令 run：失败原文透出，成功不额外播报，finally 刷新功能区', async () => {
  const toasts = []
  let refreshed = 0
  const commands = createGeoSurfaceCommands({
    getGeoState: () => geoState({ selectedIds: ['sf-1', 'sf-2'] }),
    getKernelState: () => kernelState(),
    notify: (message, kind) => toasts.push({ message, kind }),
    refreshRibbon: () => {
      refreshed += 1
    },
    actions: {
      sew: async () => ({ ok: false, message: '缝合失败：曲面没有可缝合的边' }),
      trim: async () => ({ ok: true }),
    },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  await byId.get('cad3d.surface.sew').run()
  assert.equal(refreshed, 1)
  assert.deepEqual(toasts, [
    { message: '缝合失败：曲面没有可缝合的边', kind: 'error' },
  ])
  await byId.get('cad3d.surface.trim').run()
  assert.equal(refreshed, 2)
  assert.equal(toasts.length, 1, '成功由动作自己 notify，命令包装器不重复播报')
})

test('buildSewPayload：≥2 个去空/去重，tolerance 缺省不写字段', () => {
  assert.deepEqual(buildSewPayload(['surface-1', 'surface-2']), {
    ok: true,
    payload: { surfaceIds: ['surface-1', 'surface-2'] },
  })
  assert.deepEqual(buildSewPayload(['surface-1', 'surface-2'], 1e-4), {
    ok: true,
    payload: { surfaceIds: ['surface-1', 'surface-2'], tolerance: 1e-4 },
  })
  // 只接受内核 surface-N 字符串；文档 sf id 由命令层先 ensure，不在这里猜。
  assert.equal(buildSewPayload('surface-1').ok, false)
  assert.equal(buildSewPayload([]).ok, false)
  assert.equal(buildSewPayload(['surface-1']).ok, false)
  assert.equal(buildSewPayload(['surface-1', 'surface-1']).ok, false)
  assert.equal(buildSewPayload(['surface-1', '']).ok, false)
  assert.equal(buildSewPayload(['surface-1', 2]).ok, false)
  assert.equal(buildSewPayload(['surface-1', 'surface-2'], 0).ok, false)
  assert.equal(buildSewPayload(['surface-1', 'surface-2'], Number.NaN).ok, false)
  assert.equal(buildSewPayload(['surface-1', 'surface-2'], -1).ok, false)
})

test('trimPlaneOf：origin = CPlane.origin + normal*offset，normal = CPlane.normal', () => {
  const world = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }
  assert.deepEqual(trimPlaneOf(world, 0, 'positive'), {
    ok: true,
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], keepSide: 'positive' },
  })
  assert.deepEqual(trimPlaneOf(world, 2.5, 'negative').plane, {
    origin: [0, 0, 2.5],
    normal: [0, 0, 1],
    keepSide: 'negative',
  })

  // 右视：法向 +X、origin 在 (2,0,0)；offset -1 把平面移到 x=1。
  const right = { origin: [2, 0, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] }
  assert.deepEqual(trimPlaneOf(right, -1, 'positive').plane, {
    origin: [1, 0, 0],
    normal: [1, 0, 0],
    keepSide: 'positive',
  })

  // 畸形/越界：报原因，不静默夹到边界。
  assert.equal(trimPlaneOf(world, SURFACE_TRIM_OFFSET_LIMIT + 0.1, 'positive').ok, false)
  assert.equal(trimPlaneOf(world, Number.NaN, 'positive').ok, false)
  assert.equal(trimPlaneOf(world, 0, 'both').ok, false)
  assert.deepEqual(SURFACE_TRIM_KEEP_SIDES, ['positive', 'negative'])
})

test('历史命令的选择规则：join ≥2 曲面、trim-curve 1 曲面 + ≥1 闭合边界、untrim 1 个 trimmed-surface', () => {
  const empty = makeHarness()
  // C2：join / trim-curve 的按钮只看忙/内核/文档；“有没有选对”进入选择阶段处理。
  assert.equal(surfaceHistoryBaseReason(geoState(), kernelState()), null)
  for (const id of ['cad3d.surface.join', 'cad3d.surface.trim-curve']) {
    assert.equal(empty.byId.get(id).enabled(), true, id)
    assert.equal(empty.byId.get(id).disabledReason(), '', id)
    assert.ok(empty.byId.get(id).selection !== undefined, `${id} 有 selection 计划`)
  }
  assert.equal(Array.isArray(empty.byId.get('cad3d.surface.trim-curve').selection), true)
  assert.equal(empty.byId.get('cad3d.surface.trim-curve').selection.length, 2)
  assert.equal(empty.byId.get('cad3d.surface.join').selection.min, 2)
  // 选择规则本身仍由纯函数在动作/对话框提交时复核，不因按钮可用而放松。
  assert.equal(
    surfaceHistoryReason(geoState(), kernelState(), 'join'),
    '先选中至少 2 个曲面，再连接（保留来源历史）。',
  )
  assert.equal(
    surfaceHistoryReason(geoState(), kernelState(), 'trim-curve'),
    '先选中 1 个曲面 + 至少 1 条闭合边界曲线（圆/椭圆/闭合多段线/闭合样条）。',
  )
  assert.equal(
    empty.byId.get('cad3d.surface.untrim').disabledReason(),
    '先选中 1 个修剪面（trimmed-surface），再恢复修剪。',
  )
  // 内核未就绪时 join / trim-curve 仍禁用（与选择无关的前提）。
  const noKernel = makeHarness({
    kernel: kernelState({ kernel: { ready: false, message: 'OCCT wasm 尚未加载完成' } }),
  })
  assert.equal(noKernel.byId.get('cad3d.surface.join').enabled(), false)
  assert.equal(noKernel.byId.get('cad3d.surface.join').disabledReason(), 'OCCT wasm 尚未加载完成')

  const oneState = geoState({ selectedIds: ['sf-1'] })
  const one = makeHarness({ state: oneState })
  assert.equal(one.byId.get('cad3d.surface.join').enabled(), true)
  assert.match(surfaceHistoryReason(oneState, kernelState(), 'join'), /至少需要 2 个曲面/)

  const extraCurveState = geoState({
    document: makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, CLOSED_CIRCLE]),
    selectedIds: ['sf-1', 'sf-2', 'cv-1'],
  })
  const extraCurve = makeHarness({ state: extraCurveState })
  assert.match(surfaceHistoryReason(extraCurveState, kernelState(), 'join'), /还有 1 条曲线/)
  assert.equal(extraCurve.byId.get('cad3d.surface.join').enabled(), true)

  const document = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, CLOSED_CIRCLE, OPEN_POLYLINE])
  const twoState = geoState({ document, selectedIds: ['sf-1', 'sf-2', 'cv-1'] })
  const two = makeHarness({ state: twoState })
  // 两个曲面 + 一条闭合边界：提交时仍因曲面多于 1 个而报错。
  assert.match(surfaceHistoryReason(twoState, kernelState(), 'trim-curve'), /恰好 1 个曲面/)

  const trimReady = makeHarness({
    state: geoState({ document, selectedIds: ['sf-1', 'cv-1'] }),
  })
  assert.equal(trimReady.byId.get('cad3d.surface.trim-curve').enabled(), true)
  assert.equal(trimReady.byId.get('cad3d.surface.trim-curve').disabledReason(), '')

  const openCutterState = geoState({ document, selectedIds: ['sf-1', 'cv-2'] })
  const openCutter = makeHarness({ state: openCutterState })
  assert.match(surfaceHistoryReason(openCutterState, kernelState(), 'trim-curve'), /只接受曲面或闭合边界曲线/)
  // C2：开放切割曲线由选择计划的 check 拒绝，不再让按钮灰掉。
  assert.equal(openCutter.byId.get('cad3d.surface.trim-curve').enabled(), true)
  const cutterCheck = SURFACE_TRIM_CURVE_SELECTION[1].check
  assert.match(cutterCheck(openCutterState, OPEN_POLYLINE), /不是闭合曲线/)
  assert.equal(cutterCheck(openCutterState, CLOSED_CIRCLE), null)
  assert.equal(SURFACE_JOIN_SELECTION.kinds.includes('planar-surface'), true)

  const untrimReady = makeHarness({
    state: geoState({ document, selectedIds: ['sf-trim'] }),
  })
  assert.equal(untrimReady.byId.get('cad3d.surface.untrim').enabled(), true)
  const wrongKind = makeHarness({ state: geoState({ selectedIds: ['sf-1'] }) })
  assert.match(wrongKind.byId.get('cad3d.surface.untrim').disabledReason(), /只接受修剪面/)
})

test('surfaceHistorySelection / isClosedCurveObject：按闭合性拆选择', () => {
  assert.equal(isClosedCurveObject(CLOSED_CIRCLE), true)
  assert.equal(isClosedCurveObject(normalizeLegacyObjects([{ kind: 'polyline', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true }])[0]), true)
  assert.equal(isClosedCurveObject(normalizeLegacyObjects([{ kind: 'spline', fitPoints: [[0, 0, 0], [1, 1, 0]], closed: false }])[0]), false)
  assert.equal(isClosedCurveObject(OPEN_POLYLINE), false)
  assert.equal(isClosedCurveObject(POINT), false)
  const document = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, CLOSED_CIRCLE, OPEN_POLYLINE])
  const selection = surfaceHistorySelection({
    document,
    selectedIds: ['sf-1', 'cv-1', 'cv-2'],
  })
  assert.deepEqual(selection.surfaces.map((object) => object.id), ['sf-1'])
  assert.deepEqual(selection.cutters.map((object) => object.id), ['cv-1'])
  assert.deepEqual(selection.others.map((object) => object.id), ['cv-2'])
  assert.deepEqual(selection.missing, [])
})

test('buildTrimCurvePayload / buildJoinPayload：本地拦注定 422 的形态', () => {
  assert.deepEqual(buildTrimCurvePayload('sf-1', ['cv-1'], 'inside'), {
    ok: true,
    payload: { kind: 'trimmed-surface', source: 'sf-1', cutters: ['cv-1'], keep: 'inside' },
  })
  for (const [surfaceId, cutters, keep] of [
    ['', ['cv-1'], 'inside'],
    ['sf-1', [], 'inside'],
    ['sf-1', ['sf-1'], 'inside'],
    ['sf-1', ['cv-1', 'cv-1'], 'inside'],
    ['sf-1', ['cv-1'], 'positive'],
  ]) {
    assert.equal(buildTrimCurvePayload(surfaceId, cutters, keep).ok, false)
  }
  assert.deepEqual(buildJoinPayload(['sf-1', 'sf-2']), {
    ok: true,
    payload: { kind: 'joined-surface', sources: ['sf-1', 'sf-2'] },
  })
  assert.equal(buildJoinPayload(['sf-1']).ok, false)
  assert.equal(buildJoinPayload(['sf-1', 'sf-1']).ok, false)
  assert.equal(buildJoinPayload(['sf-1', '']).ok, false)
})

test('resolveTrimCutterPolygons：闭合边界采样 + 共面预检（非共面/开放都零请求失败）', () => {
  const document = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, CLOSED_CIRCLE])
  const circle = resolveTrimCutterPolygons({
    document,
    selectedIds: ['sf-1', 'cv-1'],
  })
  assert.equal(circle.ok, true)
  assert.equal(circle.cutterIds[0], 'cv-1')
  assert.ok(circle.polygons[0].length >= 3)

  const skew = {
    kind: 'polyline',
    id: 'cv-3',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0.01],
      [0, 2, 0],
    ],
    closed: true,
  }
  const skewDocument = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, skew])
  const nonPlanar = resolveTrimCutterPolygons({
    document: skewDocument,
    selectedIds: ['sf-1', 'cv-3'],
  })
  assert.equal(nonPlanar.ok, false)
  assert.match(nonPlanar.message, /不共面/)

  const openDocument = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, OPEN_POLYLINE])
  const open = resolveTrimCutterPolygons({
    document: openDocument,
    selectedIds: ['sf-1', 'cv-2'],
  })
  assert.equal(open.ok, false)
})

test('新 action 的 run 会调用对应动作并 finally 刷新功能区', async () => {
  const document = makeDocument([POINT, PLANAR_A, PLANAR_B, TRIMMED, CLOSED_CIRCLE])
  const calls = []
  const { byId } = makeHarness({
    state: geoState({ document, selectedIds: ['sf-1', 'cv-1'] }),
    actions: {
      trimCurve: async () => {
        calls.push('trimCurve')
        return { ok: true }
      },
    },
  })
  await byId.get('cad3d.surface.trim-curve').run()
  assert.deepEqual(calls, ['trimCurve'])
})

// ─────────────────────────── S4 高级曲面编辑 ───────────────────────────

test('S4 EdgeSrf：2–4 条开放边合法，闭合/1 条/5 条明确不可用', () => {
  const lineA = { kind: 'line', id: 'cv-a', start: [0, 0, 0], end: [4, 0, 0] }
  const lineB = { kind: 'line', id: 'cv-b', start: [0, 0, 2], end: [4, 0, 2] }
  const lineC = { kind: 'line', id: 'cv-c', start: [4, 0, 0], end: [2, 4, 0] }
  const lineD = { kind: 'line', id: 'cv-d', start: [2, 4, 0], end: [0, 0, 0] }
  const five = { kind: 'line', id: 'cv-e', start: [1, 1, 0], end: [2, 1, 0] }
  const doc = makeDocument([lineA, lineB, lineC, lineD, five, CLOSED_CIRCLE])
  const state = geoState({ document: doc, selectedIds: ['cv-a', 'cv-b'] })
  assert.equal(surfaceEdgeReason(state, kernelState()), null)
  assert.deepEqual(surfaceEdgeSelection(state).curves.map((curve) => curve.id), ['cv-a', 'cv-b'])

  const tooFew = geoState({ document: doc, selectedIds: ['cv-a'] })
  assert.match(surfaceEdgeReason(tooFew, kernelState()), /2–4 条/)
  const tooMany = geoState({ document: doc, selectedIds: ['cv-a', 'cv-b', 'cv-c', 'cv-d', 'cv-e'] })
  assert.match(surfaceEdgeReason(tooMany, kernelState()), /最多 4 条/)
  const closed = geoState({ document: doc, selectedIds: ['cv-a', 'cv-1'] })
  assert.equal(surfaceEdgeReason(closed, kernelState()), null)
  assert.match(resolveEdgeSurfaceSpec(closed).message, /闭合曲线/)

  const spec = resolveEdgeSurfaceSpec(state)
  assert.equal(spec.ok, true)
  assert.equal(spec.spec.kind, 'patch')
  assert.equal(spec.spec.boundaries.length, 2)
})

test('S4 payload：偏移距离非零、壁厚为正、EdgeSrf 2–4 条、翻转 options 取反', () => {
  assert.deepEqual(buildOffsetSurfacePayload('sf-1', 0.5), {
    ok: true,
    payload: { kind: 'offset-surface', source: 'sf-1', distance: 0.5 },
  })
  assert.equal(buildOffsetSurfacePayload('sf-1', 0).ok, false)
  assert.equal(buildOffsetSurfacePayload('sf-1', Number.NaN).ok, false)
  assert.deepEqual(buildShellSurfacePayload('sf-1', 0.1), {
    ok: true,
    payload: { kind: 'shell-surface', source: 'sf-1', thickness: 0.1 },
  })
  assert.equal(buildShellSurfacePayload('sf-1', 0).ok, false)
  assert.equal(buildShellSurfacePayload('sf-1', -0.1).ok, false)
  assert.deepEqual(buildEdgeSurfacePayload(['cv-a', 'cv-b']), {
    ok: true,
    payload: { kind: 'patch-surface', boundaries: ['cv-a', 'cv-b'] },
  })
  assert.equal(buildEdgeSurfacePayload(['cv-a']).ok, false)
  assert.equal(buildEdgeSurfacePayload(['cv-a', 'cv-b', 'cv-c', 'cv-d', 'cv-e']).ok, false)
  assert.equal(buildEdgeSurfacePayload(['cv-a', 'cv-a']).ok, false)

  const flipped = buildFlipPatch({ id: 'sf-1', kind: 'extrude-surface', options: { solid: true } })
  assert.equal(flipped.ok, true)
  assert.deepEqual(flipped.patch, { options: { solid: true, flipped: true } })
  assert.equal(flipped.nextFlipped, true)
  const back = buildFlipPatch({ id: 'sf-1', kind: 'extrude-surface', options: { flipped: true } })
  assert.equal(back.ok, true)
  assert.deepEqual(back.patch, { options: { flipped: false } })
  assert.equal(back.nextFlipped, false)
})

test('S4 能力阻塞命令：fillet-srf / match-srf 仍禁用（不伪造）', () => {
  const { byId } = makeHarness()
  for (const [id, feature] of [
    ['cad3d.surface.fillet-srf', 'surfaceFillet'],
    ['cad3d.surface.match-srf', 'surfaceMatch'],
  ]) {
    const command = byId.get(id)
    assert.ok(command !== undefined, id)
    assert.equal(command.enabled(), false, id)
    assert.match(command.disabledReason(), new RegExp(feature), id)
    assert.match(command.disabledReason(), /native/i, id)
  }
  assert.match(surfaceNativeBlockedReason('surfaceFillet', '曲面圆角'), /surfaceFillet/)
  assert.match(surfaceNativeBlockedReason('surfaceFillet', '曲面圆角'), /不伪造/)
})

test('P305 边混接/面混接：原生能力闸门（未查→禁用；能力缺失→禁用；握手→启用）', () => {
  // 还没查过原生状态：禁用并显示"正在读取…"，不假装可用。
  const pending = makeHarness()
  const pendingEdge = pending.byId.get('cad3d.surface.blend-edge')
  const pendingSurface = pending.byId.get('cad3d.surface.blend')
  assert.ok(pendingEdge !== undefined && pendingSurface !== undefined)
  assert.equal(pendingEdge.enabled(), false)
  assert.match(pendingEdge.disabledReason(), /brepBlend/)
  assert.match(pendingEdge.disabledReason(), /正在读取/)
  assert.equal(pendingSurface.enabled(), false)
  assert.match(pendingSurface.disabledReason(), /surfaceBlend/)
  assert.match(pendingSurface.disabledReason(), /正在读取/)

  // 有 binary 但该构建未声明能力：禁用并给出能力项名。
  const missing = makeHarness({
    native: { nativeStatus: { available: true, brepBlend: false, surfaceBlend: false } },
  })
  assert.equal(missing.byId.get('cad3d.surface.blend-edge').enabled(), false)
  assert.match(missing.byId.get('cad3d.surface.blend-edge').disabledReason(), /brepBlend/)
  assert.match(missing.byId.get('cad3d.surface.blend-edge').disabledReason(), /blendBrepEdges/)
  assert.equal(missing.byId.get('cad3d.surface.blend').enabled(), false)
  assert.match(missing.byId.get('cad3d.surface.blend').disabledReason(), /surfaceBlend/)

  // 握手声明：两条命令都启用（几何可行性/选择由动作层再判）。
  const enabled = makeHarness({
    native: { nativeStatus: { available: true, brepBlend: true, surfaceBlend: true } },
  })
  assert.equal(enabled.byId.get('cad3d.surface.blend-edge').enabled(), true)
  assert.equal(enabled.byId.get('cad3d.surface.blend').enabled(), true)
  assert.equal(surfacePolyBlendReason(geoState(), kernelState(), {
    nativeStatus: { available: true, brepBlend: true },
  }), null)
  assert.equal(surfaceBlendReason(geoState(), kernelState(), {
    nativeStatus: { available: true, surfaceBlend: true },
  }), null)
  assert.equal(surfacePolyBlendReason(geoState(), kernelState(), null)?.includes('brepBlend'), true)
})


test('P259 多重曲面：≥1 个曲面可用、payload 带 BRep/拓扑/网格；缺快照拒绝', () => {
  const state = {
    loaded: true,
    busy: false,
    document: {
      format: 'bio-arch',
      version: 4,
      units: 'm',
      tolerance: 1e-6,
      layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
      currentLayerId: 'ly-1',
      counters: { point: 0, curve: 1, surface: 2, mesh: 0, annotation: 0, block: 0, layer: 1 },
      objects: normalizeLegacyObjects([
        {
          kind: 'planar-surface',
          id: 'sf-1',
          layerId: 'ly-1',
          boundaries: ['cv-1'],
        },
        {
          kind: 'polysurface',
          id: 'sf-2',
          layerId: 'ly-1',
          sources: [],
        },
      ]),
    },
    selectedIds: ['sf-1'],
    selectedId: 'sf-1',
  }
  const kernel = { busy: false, kernel: { ready: true } }
  assert.equal(surfacePolySurfaceReason(state, kernel), null)
  assert.match(
    surfacePolySurfaceReason({ ...state, selectedIds: ['sf-2'], selectedId: 'sf-2' }, kernel),
    /已经是多重曲面/,
  )
  assert.match(surfacePolySurfaceReason({ ...state, selectedIds: [], selectedId: null }, kernel), /至少 1 个曲面/)

  const snapshot = {
    brep: { codec: 'occt-brep@1', dataBase64: 'ZmFrZQ==' },
    topology: {
      solid: false,
      faces: [{ area: 8 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh: { positionsBase64: 'AAAA', indicesBase64: 'AAAA', triangleCount: 0, vertexCount: 0 },
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
  }
  const built = buildPolySurfacePayload(['sf-1'], snapshot)
  assert.equal(built.ok, true)
  assert.equal(built.payload.kind, 'polysurface')
  assert.deepEqual(built.payload.sources, ['sf-1'])
  assert.equal(built.payload.brep.dataBase64, 'ZmFrZQ==')
  assert.equal(built.payload.area, 8)
  assert.equal(built.payload.valid, true)
  // 空来源 / 缺 brep / 缺 mesh 都必须在发请求前拒绝。
  assert.equal(buildPolySurfacePayload([], snapshot).ok, false)
  assert.equal(buildPolySurfacePayload(['sf-1'], { ...snapshot, brep: { codec: 'occt-brep@1', dataBase64: '' } }).ok, false)
  assert.equal(buildPolySurfacePayload(['sf-1'], { ...snapshot, mesh: null }).ok, false)
  assert.equal(buildPolySurfacePayload(['sf-1', 'sf-1'], snapshot).ok, false)
})

/* ─────────────────── P269：边圆角能力闸门 ─────────────────── */

test('surfacePolyFilletReason：没查过/不可用都禁用且文案带 brepFillet，可用才 null', () => {
  const geo = geoState()
  const kernel = kernelState()
  assert.match(
    surfacePolyFilletReason(geo, kernel, null),
    /正在读取.*brepFillet/,
    '没查完不能假装可用',
  )
  const unavailable = {
    nativeStatus: {
      available: false,
      brepFillet: false,
      reason: 'BIO_OCCT_NATIVE_BIN 未设置',
    },
  }
  const reason = surfacePolyFilletReason(geo, kernel, unavailable)
  assert.match(reason, /brepFillet/)
  assert.match(reason, /BIO_OCCT_NATIVE_BIN/)
  assert.match(reason, /wasm 后端恒为 false/)
  assert.equal(
    surfacePolyFilletReason(geo, kernel, {
      nativeStatus: { available: true, brepFillet: true },
    }),
    null,
  )
  // available 但该构建没声明 filletBrepEdges → 仍禁用。
  assert.match(
    surfacePolyFilletReason(geo, kernel, {
      nativeStatus: { available: true, brepFillet: false, reason: '旧构建' },
    }),
    /brepFillet/,
  )
  // 文档未加载优先于能力。
  assert.match(
    surfacePolyFilletReason(geoState({ loaded: false }), kernel, {
      nativeStatus: { available: true, brepFillet: true },
    }),
    /尚未加载/,
  )
})

test('边圆角命令：能力缺失始终禁用（原因带 brepFillet），能力可用时启用', () => {
  const disabled = makeHarness()
  const fillet = disabled.byId.get('cad3d.surface.fillet-edge')
  assert.equal(fillet.enabled(), false)
  assert.match(fillet.disabledReason(), /brepFillet/)

  const enabled = makeHarness({
    native: { nativeStatus: { available: true, brepFillet: true } },
  })
  const live = enabled.byId.get('cad3d.surface.fillet-edge')
  assert.equal(live.enabled(), true)
  assert.equal(live.disabledReason(), '')
  assert.equal(typeof live.run, 'function')
  // 选择计划：只接受多重曲面的边，且必须进入子对象档。
  assert.equal(live.selection, SURFACE_POLY_FILLET_SELECTION)
  assert.deepEqual(live.selection.subObjects.kinds, ['poly-edge'])
  assert.equal(live.selection.subObjects.required, true)
})

test('边圆角命令 run：调用 filletPolySurfaceEdges 并 finally 刷新功能区', async () => {
  const calls = []
  const { byId, toasts } = makeHarness({
    native: { nativeStatus: { available: true, brepFillet: true } },
    actions: {
      filletPolySurfaceEdges: async () => {
        calls.push('fillet')
        return { ok: false, message: '半径过大' }
      },
    },
  })
  await byId.get('cad3d.surface.fillet-edge').run()
  assert.deepEqual(calls, ['fillet'])
  assert.equal(toasts.at(-1).message, '半径过大')
  assert.equal(toasts.at(-1).kind, 'error')
})

/* ─────────────────── P307：面级反修剪能力闸门 ─────────────────── */

test('surfacePolyUntrimReason：没查过/不可用都禁用且文案带 brepUntrim，可用才 null', () => {
  const geo = geoState()
  const kernel = kernelState()
  assert.match(
    surfacePolyUntrimReason(geo, kernel, null),
    /正在读取.*brepUntrim/,
    '没查完不能假装可用',
  )
  const unavailable = {
    nativeStatus: {
      available: false,
      brepUntrim: false,
      reason: 'BIO_OCCT_NATIVE_BIN 未设置',
    },
  }
  const reason = surfacePolyUntrimReason(geo, kernel, unavailable)
  assert.match(reason, /brepUntrim/)
  assert.match(reason, /BIO_OCCT_NATIVE_BIN/)
  assert.match(reason, /wasm 后端恒为 false/)
  assert.equal(
    surfacePolyUntrimReason(geo, kernel, {
      nativeStatus: { available: true, brepUntrim: true },
    }),
    null,
  )
  // available 但该构建没声明 untrimBrepFace → 仍禁用。
  assert.match(
    surfacePolyUntrimReason(geo, kernel, {
      nativeStatus: { available: true, brepUntrim: false, reason: '旧构建' },
    }),
    /brepUntrim/,
  )
  // 文档未加载优先于能力。
  assert.match(
    surfacePolyUntrimReason(geoState({ loaded: false }), kernel, {
      nativeStatus: { available: true, brepUntrim: true },
    }),
    /尚未加载/,
  )
})

test('面反修剪命令：能力缺失始终禁用（原因带 brepUntrim），能力可用时启用', () => {
  const disabled = makeHarness()
  const untrim = disabled.byId.get('cad3d.surface.untrim-face')
  assert.equal(untrim.enabled(), false)
  assert.match(untrim.disabledReason(), /brepUntrim/)

  const enabled = makeHarness({
    native: { nativeStatus: { available: true, brepUntrim: true } },
  })
  const live = enabled.byId.get('cad3d.surface.untrim-face')
  assert.equal(live.enabled(), true)
  assert.equal(live.disabledReason(), '')
  assert.equal(typeof live.run, 'function')
  // 选择计划：只接受多重曲面的面，且必须进入子对象档。
  assert.equal(live.selection, SURFACE_POLY_UNTRI_M_SELECTION)
  assert.deepEqual(live.selection.subObjects.kinds, ['poly-face'])
  assert.equal(live.selection.subObjects.required, true)
})

test('面反修剪命令 run：调用 untrimPolySurfaceFace 并 finally 刷新功能区', async () => {
  const calls = []
  const { byId, toasts } = makeHarness({
    native: { nativeStatus: { available: true, brepUntrim: true } },
    actions: {
      untrimPolySurfaceFace: async () => {
        calls.push('untrimFace')
        return { ok: false, message: '第 0 张面是平面，只支持 B 样条面' }
      },
    },
  })
  await byId.get('cad3d.surface.untrim-face').run()
  assert.deepEqual(calls, ['untrimFace'])
  assert.equal(toasts.at(-1).message, '第 0 张面是平面，只支持 B 样条面')
  assert.equal(toasts.at(-1).kind, 'error')
})

test('P274 NetworkSrf 能力原因：只有原生握手声明 surfaceNetwork 才启用', () => {
  const geo = geoState()
  const kernel = kernelState()
  // 还没查完：禁用并说明在读取，不能假装可用。
  assert.match(surfaceNetworkReason(geo, kernel, null), /正在读取/)
  assert.match(surfaceNetworkReason(geo, kernel, null), /surfaceNetwork/)
  assert.match(surfaceNetworkReason(geo, kernel, null), /native/i)

  // 无 binary / 旧构建：原因原样透出，命令禁用。
  const unavailable = surfaceNetworkReason(geo, kernel, {
    nativeStatus: {
      available: false,
      surfaceNetwork: false,
      reason: 'BIO_OCCT_NATIVE_BIN 未设置',
    },
  })
  assert.match(unavailable, /surfaceNetwork/)
  assert.match(unavailable, /native/i)
  assert.match(unavailable, /BIO_OCCT_NATIVE_BIN/)

  // available=true 但该构建未绑定 networkSurface：仍禁用，不拿 available 冒充。
  const notBound = surfaceNetworkReason(geo, kernel, {
    nativeStatus: { available: true, surfaceNetwork: false, reason: '旧 sidecar' },
  })
  assert.match(notBound, /旧 sidecar/)

  // 实际绑定：可用（null）。
  assert.equal(
    surfaceNetworkReason(geo, kernel, {
      nativeStatus: { available: true, surfaceNetwork: true },
    }),
    null,
  )
  // 忙 / 文档未加载优先于能力判断。
  assert.match(surfaceNetworkReason(geoState({ busy: true }), kernel, {
    nativeStatus: { available: true, surfaceNetwork: true },
  }), /请稍候/)
  assert.match(surfaceNetworkReason(geoState({ loaded: false }), kernel, null), /尚未加载/)
})

test('P274 NetworkSrf 命令：能力可用时启用并调用 networkSrf 动作', async () => {
  const curves = [
    { kind: 'polyline', id: 'cv-11', points: [[0, 0, 0], [1, 0, 0]], closed: false },
    { kind: 'polyline', id: 'cv-12', points: [[0, 1, 0], [1, 1, 0]], closed: false },
    { kind: 'polyline', id: 'cv-13', points: [[0, 0, 0], [0, 1, 0]], closed: false },
    { kind: 'polyline', id: 'cv-14', points: [[1, 0, 0], [1, 1, 0]], closed: false },
  ]
  const doc = makeDocument([...curves])
  const { byId, calls } = makeHarness({
    state: geoState({ document: doc, selectedIds: curves.map((curve) => curve.id) }),
    nativeSurface: { nativeStatus: { available: true, surfaceNetwork: true } },
  })
  const command = byId.get('cad3d.surface.network')
  assert.ok(command !== undefined)
  assert.equal(command.enabled(), true)
  assert.equal(command.disabledReason(), '')
  await command.run()
  assert.deepEqual(calls, ['networkSrf'])

  const disabled = makeHarness({ state: geoState({ document: doc }) }).byId.get(
    'cad3d.surface.network',
  )
  assert.equal(disabled.enabled(), false)
  assert.match(disabled.disabledReason(), /surfaceNetwork/)
  assert.match(disabled.disabledReason(), /native/i)

  // 旧 id 保留为兼容入口：始终禁用，p257/p238 的断言口径不变。
  const legacy = byId.get('cad3d.surface.network-srf')
  assert.ok(legacy !== undefined)
  assert.equal(legacy.enabled(), false)
  assert.match(legacy.disabledReason(), /surfaceNetwork/)
  assert.match(legacy.disabledReason(), /native/i)
})

test('P274 resolveNetworkSurfaceSpec：2/3/4 条开放曲线；4 条给 uCount=2', () => {
  const makeCurve = (id, points) => ({ kind: 'polyline', id, points, closed: false })
  const four = [
    makeCurve('cv-21', [[0, 0, 0], [1, 0, 0]]),
    makeCurve('cv-22', [[0, 1, 0], [1, 1, 0]]),
    makeCurve('cv-23', [[0, 0, 0], [0, 1, 0]]),
    makeCurve('cv-24', [[1, 0, 0], [1, 1, 0]]),
  ]
  const fourSpec = resolveNetworkSurfaceSpec(
    geoState({ document: makeDocument(four), selectedIds: four.map((curve) => curve.id) }),
  )
  assert.equal(fourSpec.ok, true)
  assert.equal(fourSpec.spec.curves.length, 4)
  assert.equal(fourSpec.spec.uCount, 2)

  const threeSpec = resolveNetworkSurfaceSpec(
    geoState({
      document: makeDocument(four.slice(0, 3)),
      selectedIds: four.slice(0, 3).map((curve) => curve.id),
    }),
  )
  assert.equal(threeSpec.ok, true)
  assert.equal(threeSpec.spec.uCount, undefined)

  const twoSpec = resolveNetworkSurfaceSpec(
    geoState({
      document: makeDocument(four.slice(0, 2)),
      selectedIds: four.slice(0, 2).map((curve) => curve.id),
    }),
  )
  assert.equal(twoSpec.ok, true)
  assert.equal(twoSpec.spec.curves.length, 2)

  // 闭合曲线：明确拒绝（不猜建面方向）。
  const closed = normalizeLegacyObjects([{ kind: 'polyline', id: 'cv-30', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true }])[0]
  const closedResult = resolveNetworkSurfaceSpec(
    geoState({ document: makeDocument([closed, four[1]]), selectedIds: ['cv-30', 'cv-22'] }),
  )
  assert.equal(closedResult.ok, false)
  assert.match(closedResult.message, /闭合/)

  for (const ids of [[], ['cv-21'], ['sf-1', 'cv-22']]) {
    const result = resolveNetworkSurfaceSpec(
      geoState({ document: makeDocument(four), selectedIds: ids }),
    )
    assert.equal(result.ok, false, JSON.stringify(ids))
  }
})

test('P274 buildNetworkSurfacePayload：sources 为空、BRep/拓扑/网格必填、valid 必 true', () => {
  const snapshot = {
    brep: { codec: 'occt-brep@1', dataBase64: 'QUJD' },
    topology: { solid: false, faces: [{ area: 1, triangleCount: 2 }], edges: [] },
    mesh: { positionsBase64: 'AAAA', indicesBase64: 'AAAA', triangleCount: 2, vertexCount: 4 },
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  }
  const built = buildNetworkSurfacePayload(snapshot)
  assert.equal(built.ok, true)
  assert.equal(built.payload.kind, 'polysurface')
  assert.deepEqual(built.payload.sources, [])
  assert.equal(built.payload.brep.dataBase64, 'QUJD')
  assert.equal(built.payload.valid, true)

  for (const bad of [
    null,
    { ...snapshot, brep: { codec: 'occt-brep@1', dataBase64: '' } },
    { ...snapshot, topology: null },
    { ...snapshot, mesh: null },
    { ...snapshot, area: 0 },
    { ...snapshot, bounds: null },
    { ...snapshot, valid: false },
  ]) {
    assert.equal(buildNetworkSurfacePayload(bad).ok, false, JSON.stringify(bad))
  }
})

/* ───────────────────────── 曲面匹配（P306 MatchSrf） ───────────────────────── */

const MATCH_POLES = [
  [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
  [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
  [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
]
const NURBS_A = {
  kind: 'nurbs-surface',
  id: 'sf-91',
  layerId: 'ly-1',
  degreeU: 2,
  degreeV: 2,
  poles: MATCH_POLES,
  knotsU: [0, 1],
  multiplicitiesU: [3, 3],
  knotsV: [0, 1],
  multiplicitiesV: [3, 3],
  closedU: false,
  closedV: false,
}
const NURBS_B = {
  ...NURBS_A,
  id: 'sf-92',
  poles: MATCH_POLES.map((row) => row.map((point) => [point[0], point[1] + 4, 0])),
}

function matchSnapshot(overrides = {}) {
  return {
    brep: { codec: 'occt-brep@1', dataBase64: 'ZmFrZQ==' },
    valid: true,
    poles: [
      [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
      [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
      [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
    ],
    deviation: {
      samples: 34,
      maxPosition: 4.9e-16,
      maxNormalAngleDeg: 0,
      maxCurvatureDelta: 8.9e-16,
    },
    sourceSide: 'v1',
    targetSide: 'v0',
    continuity: 'G1',
    orientation: 'forward',
    changed: true,
    ...overrides,
  }
}

test('P306 能力原因：只有原生握手声明 surfaceMatch 才启用', () => {
  const geo = geoState()
  const kernel = kernelState()
  assert.match(surfaceMatchReason(geo, kernel, null), /正在读取/)
  assert.match(surfaceMatchReason(geo, kernel, null), /surfaceMatch/)
  assert.match(surfaceMatchReason(geo, kernel, null), /native/i)
  const unavailable = surfaceMatchReason(geo, kernel, {
    nativeStatus: { available: false, surfaceMatch: false, reason: 'BIO_OCCT_NATIVE_BIN 未设置' },
  })
  assert.match(unavailable, /surfaceMatch/)
  assert.match(unavailable, /BIO_OCCT_NATIVE_BIN/)
  const notBound = surfaceMatchReason(geo, kernel, {
    nativeStatus: { available: true, surfaceMatch: false, reason: '旧 sidecar' },
  })
  assert.match(notBound, /旧 sidecar/)
  assert.equal(
    surfaceMatchReason(geo, kernel, { nativeStatus: { available: true, surfaceMatch: true } }),
    null,
  )
  assert.match(
    surfaceMatchReason(geoState({ busy: true }), kernel, {
      nativeStatus: { available: true, surfaceMatch: true },
    }),
    /请稍候/,
  )
  assert.match(surfaceMatchReason(geoState({ loaded: false }), kernel, null), /尚未加载/)
})

test('P306 命令：注册 cad3d.surface.match；能力绑定后启用并调用 matchSrf', async () => {
  const doc = makeDocument([NURBS_A, NURBS_B])
  const { byId, calls } = makeHarness({
    state: geoState({ document: doc, selectedIds: ['sf-91', 'sf-92'] }),
    nativeSurface: { nativeStatus: { available: true, surfaceMatch: true } },
  })
  const command = byId.get('cad3d.surface.match')
  assert.ok(command !== undefined)
  assert.equal(command.enabled(), true)
  assert.equal(command.disabledReason(), '')
  await command.run()
  assert.deepEqual(calls, ['matchSrf'])

  const disabled = makeHarness({ state: geoState({ document: doc }) }).byId.get(
    'cad3d.surface.match',
  )
  assert.equal(disabled.enabled(), false)
  assert.match(disabled.disabledReason(), /surfaceMatch/)
  assert.match(disabled.disabledReason(), /native/i)

  // 旧占位 id 保持始终禁用（p257 断言口径不变）。
  const legacy = byId.get('cad3d.surface.match-srf')
  assert.ok(legacy !== undefined)
  assert.equal(legacy.enabled(), false)
  assert.match(legacy.disabledReason(), /native/i)
})

test('P306 选择：恰好 2 个 nurbs-surface，第一个是源面', () => {
  const doc = makeDocument([NURBS_A, NURBS_B, PLANAR_A])
  const picked = surfaceMatchSelection(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-92'] }),
  )
  assert.deepEqual(picked.surfaces.map((object) => object.id), ['sf-91', 'sf-92'])
  assert.equal(picked.others.length, 0)
  const mixed = surfaceMatchSelection(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-1'] }),
  )
  assert.deepEqual(mixed.others.map((object) => object.id), ['sf-1'])
  const missing = surfaceMatchSelection(
    geoState({ document: doc, selectedIds: ['sf-404'] }),
  )
  assert.deepEqual(missing.missing, ['sf-404'])
})

test('P306 resolveSurfaceMatchSpec：合法 / 数量 / 类型 / 有理 / 边 / 连续级别', () => {
  const doc = makeDocument([NURBS_A, NURBS_B, PLANAR_A])
  const ok = resolveSurfaceMatchSpec(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-92'] }),
    { continuity: 'G1', sourceSide: 'v1', targetSide: 'v0' },
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.spec.sourceSide, 'v1')
  assert.equal(ok.spec.targetSide, 'v0')
  assert.equal(ok.spec.continuity, 'G1')
  assert.deepEqual(ok.spec.source.poles, MATCH_POLES)
  assert.equal(ok.source.id, 'sf-91')

  const count = resolveSurfaceMatchSpec(
    geoState({ document: doc, selectedIds: ['sf-91'] }),
    {},
  )
  assert.equal(count.ok, false)
  assert.match(count.message, /恰好 2 个/)
  const kind = resolveSurfaceMatchSpec(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-1'] }),
    {},
  )
  assert.equal(kind.ok, false)
  assert.match(kind.message, /nurbs-surface/)
  const badSide = resolveSurfaceMatchSpec(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-92'] }),
    { sourceSide: 'e0' },
  )
  assert.equal(badSide.ok, false)
  assert.match(badSide.message, /u0\/u1\/v0\/v1/)
  const badContinuity = resolveSurfaceMatchSpec(
    geoState({ document: doc, selectedIds: ['sf-91', 'sf-92'] }),
    { continuity: 'C1' },
  )
  assert.equal(badContinuity.ok, false)
  assert.match(badContinuity.message, /G0\/G1\/G2/)
  const rational = {
    ...NURBS_A,
    weights: [1, 2, 3].map(() => [1, 1, 1]),
  }
  const rationalDoc = makeDocument([rational, NURBS_B])
  const rationalResult = resolveSurfaceMatchSpec(
    geoState({ document: rationalDoc, selectedIds: ['sf-91', 'sf-92'] }),
    {},
  )
  assert.equal(rationalResult.ok, false)
  assert.match(rationalResult.message, /有理/)
})

test('P306 suggestMatchSides：按端点/中点距离建议最贴近的一对边', () => {
  const source = {
    ...NURBS_A,
    poles: MATCH_POLES.map((row) => row.map((point) => [point[0], point[1], 0])),
  }
  const target = {
    ...NURBS_B,
    poles: MATCH_POLES.map((row) => row.map((point) => [point[0], 4 - 0.25 * point[1] ** 2, 0.5 * point[1]])),
  }
  const suggestion = suggestMatchSides(source, target)
  assert.notEqual(suggestion, null)
  assert.equal(typeof suggestion.sourceSide, 'string')
  assert.equal(typeof suggestion.targetSide, 'string')
  assert.ok(Number.isFinite(suggestion.cost))
})

test('P306 buildMatchSurfacePatch：只改极点；形状/有效性/缺字段都拒绝', () => {
  const source = NURBS_A
  const built = buildMatchSurfacePatch(source, matchSnapshot())
  assert.equal(built.ok, true)
  assert.deepEqual(Object.keys(built.patch), ['poles'])
  assert.equal(built.patch.poles.length, 3)
  assert.equal(built.shape.rows, 3)

  assert.equal(buildMatchSurfacePatch(source, null).ok, false)
  assert.equal(
    buildMatchSurfacePatch(source, matchSnapshot({ brep: { codec: 'occt-brep@1', dataBase64: '' } })).ok,
    false,
  )
  assert.equal(buildMatchSurfacePatch(source, matchSnapshot({ valid: false })).ok, false)
  assert.equal(
    buildMatchSurfacePatch(source, matchSnapshot({ poles: [[[0, 0, 0], [0, 1, 0]]] })).ok,
    false,
  )
  assert.equal(
    buildMatchSurfacePatch(source, matchSnapshot({ poles: MATCH_POLES.slice(0, 2) })).ok,
    false,
    '极点网格行数与源曲面不同应拒绝',
  )
  assert.equal(
    buildMatchSurfacePatch(source, matchSnapshot({ poles: [MATCH_POLES[0]] })).ok,
    false,
  )
})

test('P306 matchSurfaceReport：只报实测偏差，按连续级别给不同文案', () => {
  const g0 = matchSurfaceReport(matchSnapshot({ continuity: 'G0', deviation: { samples: 34, maxPosition: 4.9e-16, maxNormalAngleDeg: 63.4, maxCurvatureDelta: 1 } }))
  assert.match(g0, /G0 位置/)
  assert.match(g0, /最大缝隙/)
  assert.match(g0, /法向夹角/)
  assert.doesNotMatch(g0, /主曲率差/)
  const g1 = matchSurfaceReport(matchSnapshot({ continuity: 'G1' }))
  assert.match(g1, /G1 切向/)
  assert.doesNotMatch(g1, /主曲率差/)
  const g2 = matchSurfaceReport(matchSnapshot({ continuity: 'G2' }))
  assert.match(g2, /G2 曲率/)
  assert.match(g2, /主曲率差/)
  const reversed = matchSurfaceReport(
    matchSnapshot({ continuity: 'G1', orientation: 'reversed' }),
  )
  assert.match(reversed, /反向对齐/)
})

test('Phase 2 命令优先交互：偏移/壳/边缘曲面/翻转/重建/接缝/网格/匹配接入 selection 计划且无预选也可启动', () => {
  const empty = makeHarness({
    nativeSurface: {
      nativeStatus: { available: true, surfaceNetwork: true, surfaceMatch: true },
    },
  })
  for (const id of [
    'cad3d.surface.offset-srf',
    'cad3d.surface.shell',
    'cad3d.surface.edge-srf',
    'cad3d.surface.flip',
    'cad3d.surface.rebuild',
    'cad3d.surface.seam',
    'cad3d.surface.network',
    'cad3d.surface.match',
  ]) {
    const command = empty.byId.get(id)
    assert.ok(command !== undefined, id)
    assert.equal(command.enabled(), true, `${id} 无预选时仍可点击进入 awaitSelection`)
    assert.ok(command.selection !== undefined, `${id} 必须挂载 selection 计划`)
  }
  assert.equal(empty.byId.get('cad3d.surface.offset-srf').selection, SURFACE_OFFSET_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.shell').selection, SURFACE_SHELL_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.edge-srf').selection, SURFACE_EDGE_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.flip').selection, SURFACE_SINGLE_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.rebuild').selection, SURFACE_REBUILD_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.seam').selection, SURFACE_SINGLE_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.network').selection, SURFACE_NETWORK_SELECTION)
  assert.equal(empty.byId.get('cad3d.surface.match').selection, SURFACE_MATCH_SELECTION)

  // EdgeSrf / NetworkSrf 选择阶段直接拒绝闭合曲线。
  const state = geoState({ document: makeDocument([CLOSED_CIRCLE, OPEN_POLYLINE]) })
  assert.match(SURFACE_EDGE_SELECTION.check(state, CLOSED_CIRCLE), /闭合曲线/)
  assert.equal(SURFACE_EDGE_SELECTION.check(state, OPEN_POLYLINE), null)
  assert.match(SURFACE_NETWORK_SELECTION.check(state, CLOSED_CIRCLE), /闭合曲线/)
  assert.equal(SURFACE_NETWORK_SELECTION.check(state, OPEN_POLYLINE), null)

  // MatchSrf 两步有序选择计划：源 NURBS 面 → 目标 NURBS 面。
  assert.equal(Array.isArray(SURFACE_MATCH_SELECTION), true)
  assert.equal(SURFACE_MATCH_SELECTION.length, 2)
  assert.deepEqual(SURFACE_MATCH_SELECTION[0].kinds, ['nurbs-surface'])
  assert.deepEqual(SURFACE_MATCH_SELECTION[1].kinds, ['nurbs-surface'])
})

test('Phase 3 Sweep2：双轨扫掠几何构造（闭合轮廓→loft 17站；开放截面→4边patch；反转第二轨）', () => {
  const rail1 = [[0, 0, 0], [5, 0, 0], [10, 0, 0]]
  const rail2 = [[0, 4, 0], [5, 6, 0], [10, 4, 0]]
  const closedProfile = [[0, 0, 0], [0, 4, 0], [0, 4, 1], [0, 0, 1]]

  const loftSpec = buildSweep2KernelSpec(rail1, rail2, [{ closed: true, points: closedProfile }])
  assert.equal(loftSpec.ok, true)
  assert.equal(loftSpec.spec.kind, 'loft')
  assert.equal(loftSpec.spec.sections.length, 17)
  assert.equal(loftSpec.spec.sections[0].length, 4)

  const openProfile = [[0, 0, 0], [0, 2, 1.5], [0, 4, 0]]
  const patchSpec = buildSweep2KernelSpec(rail1, rail2, [{ closed: false, points: openProfile }])
  assert.equal(patchSpec.ok, true)
  assert.equal(patchSpec.spec.kind, 'patch')
  assert.equal(patchSpec.spec.boundaries.length, 4)

  const reversedSpec = buildSweep2KernelSpec(
    rail1,
    [...rail2].reverse(),
    [{ closed: false, points: openProfile }],
    { reverseRail2: true },
  )
  assert.equal(reversedSpec.ok, true)
  assert.deepEqual(reversedSpec.spec.boundaries[2][0], [10, 4, 0])

  const r1Curve = { kind: 'polyline', id: 'cv-r1', points: rail1, closed: false }
  const r2Curve = { kind: 'polyline', id: 'cv-r2', points: rail2, closed: false }
  const pCurve = { kind: 'polyline', id: 'cv-prof', points: closedProfile, closed: true }
  const doc = makeDocument([pCurve, r1Curve, r2Curve])
  const resolved = resolveSweep2Spec(
    geoState({ document: doc, selectedIds: ['cv-prof', 'cv-r1', 'cv-r2'] }),
  )
  assert.equal(resolved.ok, true)
  assert.equal(resolved.spec.kind, 'loft')
  assert.deepEqual(resolved.rails.map((r) => r.id), ['cv-r1', 'cv-r2'])
  assert.deepEqual(resolved.sections.map((s) => s.id), ['cv-prof'])

  const emptySweep2 = makeHarness().byId.get('cad3d.surface.sweep2')
  assert.equal(emptySweep2.enabled(), true)
  assert.equal(emptySweep2.selection, SURFACE_SWEEP2_SELECTION)
})

test('Phase 3 ExtendSrf：拉伸面向量延伸与 NURBS 边界外推（零/负距离与非法边界拒绝）', () => {
  const extrudeObj = { id: 'sf-ext', kind: 'extrude-surface', profile: 'cv-1', vector: [0, 0, 3] }
  const ext = extendExtrudeSurfacePatch(extrudeObj, 2)
  assert.equal(ext.ok, true)
  assert.ok(Math.abs(ext.patch.vector[2] - 5) < 1e-9)
  assert.equal(extendExtrudeSurfacePatch(extrudeObj, 0).ok, false)
  assert.equal(extendExtrudeSurfacePatch(extrudeObj, -1).ok, false)

  const nurbsExt = extendNurbsSurfacePatch(NURBS_A, 'u1', 1.5)
  assert.equal(nurbsExt.ok, true)
  assert.equal(nurbsExt.patch.poles.length, 3)
  const expectedRow2X = NURBS_A.poles[2][0][0] + 1.5
  assert.ok(Math.abs(nurbsExt.patch.poles[2][0][0] - expectedRow2X) < 1e-9)
  assert.equal(extendNurbsSurfacePatch(NURBS_A, 'bad', 1).ok, false)
  assert.equal(extendNurbsSurfacePatch(NURBS_A, 'u0', 0).ok, false)

  const extendCmd = makeHarness().byId.get('cad3d.surface.extend')
  assert.equal(extendCmd.enabled(), true)
  assert.equal(extendCmd.selection, SURFACE_EXTEND_SELECTION)
})
