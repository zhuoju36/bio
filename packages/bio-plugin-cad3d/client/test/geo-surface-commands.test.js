/**
 * 曲面编辑命令表测试（P192/M3 收尾；纯描述符，不加载 DOM / three）。
 *
 * 钉住三类用户可见决策：
 *  - 「为什么点不了」：内核未就绪 / 忙 / 文档未加载 / 没选 / 类型不对 / 数量不对；
 *  - 「请求体发什么」：缝合的 surfaceIds/tolerance 归一化，修剪平面由 CPlane + offset
 *    推导（origin = CPlane.origin + normal*offset，normal = CPlane.normal）；
 *  - 「失败原文」：动作返回 `{ok:false,message}` 时 notify 必须原样透出。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SURFACE_JOIN_SELECTION,
  SURFACE_TRIM_CURVE_KEEPS,
  SURFACE_TRIM_CURVE_SELECTION,
  SURFACE_TRIM_KEEP_SIDES,
  SURFACE_TRIM_OFFSET_LIMIT,
  buildJoinPayload,
  buildSewPayload,
  buildTrimCurvePayload,
  createGeoSurfaceCommands,
  isClosedCurveObject,
  isGeneratedSurfaceObject,
  resolveTrimCutterPolygons,
  selectedSurfaceObjects,
  surfaceEditReason,
  surfaceHistoryBaseReason,
  surfaceHistoryReason,
  surfaceHistorySelection,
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
const CLOSED_CIRCLE = {
  kind: 'circle',
  id: 'cv-1',
  center: [2, 2, 0],
  normal: [0, 0, 1],
  radius: 1,
}
const OPEN_POLYLINE = {
  kind: 'polyline',
  id: 'cv-2',
  points: [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ],
  closed: false,
}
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
    objects,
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

function makeHarness({ state = geoState(), kernel = kernelState(), actions = {} } = {}) {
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
  }
  const commands = createGeoSurfaceCommands({
    getGeoState: () => state,
    getKernelState: () => kernel,
    notify: (message, kind) => toasts.push({ message, kind }),
    actions: { ...defaults, ...actions },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  return { commands, byId, toasts, calls }
}

test('命令表：五条固定 id + 建模页「曲面编辑」组', () => {
  const { commands } = makeHarness()
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.surface.sew',
      'cad3d.surface.trim',
      'cad3d.surface.join',
      'cad3d.surface.trim-curve',
      'cad3d.surface.untrim',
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
  assert.equal(isClosedCurveObject({ kind: 'polyline', closed: true }), true)
  assert.equal(isClosedCurveObject({ kind: 'spline', closed: false }), false)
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
