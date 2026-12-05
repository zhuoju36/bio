/**
 * 按曲线创建曲面（P238）的纯逻辑测试（Node，不加载 DOM / three）。
 *
 * 钉住用户可见决策：
 *  - 六条命令的 id/组/启用原因（没选/已删除/忙/未加载 → 可行动文案）；
 *  - 选择口径：闭合性、共面性、截面点数一致、扫掠按闭合性识别轨道/轮廓、
 *    patch 2–4 条可选但创建需恰好 4 条（v4 schema 不允许改）；
 *  - 请求体：v4 字段名与曲线引用、方向+距离 → vector、轴+度 → 弧度、options 透传；
 *  - 非法输入（零方向、负距离、越界角、嵌套 options）报原因、不抛异常。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MIGRATED_SURFACE_CREATE_KINDS,
  SURFACE_CREATE_COMMAND_IDS,
  SURFACE_CREATE_KINDS,
  SURFACE_CREATE_SELECTION,
  boundaryPlanarity,
  buildExtrudeVector,
  buildRevolveAxis,
  buildSurfaceCreatePayload,
  buildSurfacePreviewSpec,
  createGeoSurfaceCreateCommands,
  describeSurfaceCreateSelection,
  normalizeSurfaceOptions,
  parseSurfaceOptionsText,
  resolveSurfaceCreateSelection,
  selectedCurveObjects,
  surfaceCreateCommandReason,
  surfaceOptionsFromFields,
} from '../geo-surface-commands.js'

const LAYER = { id: 'ly-1', name: '默认', visible: true, locked: false }

/** 一组合法曲线：闭合折线/圆/开放线各就位。 */
function makeDocument(overrides = []) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 20, surface: 0, mesh: 0, annotation: 0, layer: 1 },
    layers: [LAYER],
    currentLayerId: 'ly-1',
    objects: normalizeLegacyObjects([
      // 4 点方环，z=0（平面面 / 拉伸 / 放样截面 1）。
      {
        kind: 'polyline',
        id: 'cv-square-0',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
          [0, 2, 0],
        ],
        closed: true,
      },
      // 另一个 4 点方环，z=3（放样截面 2）。
      {
        kind: 'polyline',
        id: 'cv-square-3',
        layerId: 'ly-1',
        points: [
          [0, 0, 3],
          [2, 0, 3],
          [2, 2, 3],
          [0, 2, 3],
        ],
        closed: true,
      },
      // 3 点闭合三角：与 4 点截面点数不一致，放样必须报错。
      {
        kind: 'polyline',
        id: 'cv-triangle',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [2, 0, 0],
          [1, 2, 0],
        ],
        closed: true,
      },
      // 不闭合折线：不能当轮廓，但能当扫掠轨道。
      {
        kind: 'polyline',
        id: 'cv-open',
        layerId: 'ly-1',
        points: [
          [3, 0, 0],
          [3, 0, 2],
          [5, 0, 2],
        ],
        closed: false,
      },
      { kind: 'circle', id: 'cv-circle', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 1.5 },
      { kind: 'line', id: 'cv-line', layerId: 'ly-1', start: [3, 0, 0], end: [3, 0, 3] },
      { kind: 'arc', id: 'cv-arc', layerId: 'ly-1', start: [0, 0, 0], through: [2, 0, 2], end: [4, 0, 0] },
      // 非共面闭合折线：z 交替，平面面必须拒绝。
      {
        kind: 'polyline',
        id: 'cv-skew',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [2, 0, 1],
          [2, 2, 0],
          [0, 2, 1],
        ],
        closed: true,
      },
      // patch 四条边界（2 点开放线）。
      { kind: 'line', id: 'cv-p1', layerId: 'ly-1', start: [0, 0, 0], end: [4, 0, 0] },
      { kind: 'line', id: 'cv-p2', layerId: 'ly-1', start: [4, 0, 0], end: [4, 2, 0] },
      { kind: 'line', id: 'cv-p3', layerId: 'ly-1', start: [4, 2, 0], end: [0, 2, 0] },
      { kind: 'line', id: 'cv-p4', layerId: 'ly-1', start: [0, 2, 0], end: [0, 0, 0] },
      // 不是曲线：用来验证"只接受曲线"。
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      ...overrides,
    ]),
  }
}

function makeState(selectedIds, overrides = {}) {
  return {
    document: makeDocument(),
    selectedIds,
    selectedId: selectedIds[0] ?? null,
    loaded: true,
    busy: false,
    lastError: null,
    ...overrides,
  }
}

function selectionOf(state, kind) {
  const result = resolveSurfaceCreateSelection(state, kind)
  assert.equal(result.ok, true, `${kind} 应合法：${result.message ?? ''}`)
  return result.selection
}

function makeCommands(state = makeState([]), actions = {}) {
  const toasts = []
  let refreshed = 0
  const calls = []
  const commands = createGeoSurfaceCreateCommands({
    getGeoState: () => state,
    notify: (message, kind) => toasts.push({ message, kind }),
    refreshRibbon: () => {
      refreshed += 1
    },
    actions: Object.fromEntries(
      SURFACE_CREATE_KINDS.map((kind) => [
        kind,
        async () => {
          calls.push(kind)
          if (actions[kind] !== undefined) return actions[kind]()
          return { ok: true, opened: true }
        },
      ]),
    ),
  })
  return {
    commands,
    byId: new Map(commands.map((command) => [command.id, command])),
    toasts,
    calls,
    refreshed: () => refreshed,
  }
}

test('命令表：六个固定 id、曲面「创建」组、顺序 = 声明顺序', () => {
  const { commands } = makeCommands()
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.surface.planar',
      'cad3d.surface.extrude',
      'cad3d.surface.revolve',
      'cad3d.surface.loft',
      'cad3d.surface.sweep',
      'cad3d.surface.patch',
    ],
  )
  assert.deepEqual(Object.values(SURFACE_CREATE_COMMAND_IDS), commands.map((c) => c.id))
  for (const command of commands) {
    assert.equal(command.group, 'cad3d-surface-create')
    assert.equal(command.groupLabel, '创建')
    assert.equal(typeof command.run, 'function')
    assert.equal(typeof command.enabled, 'function')
    assert.ok(command.title.endsWith('…'), command.title)
  }
})

test('启用原因：忙/未加载禁用；选择不再是启用闸门（P289 命令先启动再提示选择）', () => {
  assert.equal(
    surfaceCreateCommandReason(makeState([], { busy: true })),
    '正在执行几何操作，请稍候。',
  )
  assert.equal(
    surfaceCreateCommandReason(makeState([], { loaded: false, lastError: '几何服务暂时不可用。' })),
    '几何服务暂时不可用。',
  )
  assert.equal(surfaceCreateCommandReason(makeState([])), null)
  // 无选择时六条命令仍可启动：没有选择就进入 awaitSelection，而不是灰按钮。
  const none = makeCommands(makeState([]))
  for (const kind of SURFACE_CREATE_KINDS) {
    const command = none.byId.get(SURFACE_CREATE_COMMAND_IDS[kind])
    assert.equal(command.enabled(), true, kind)
    assert.equal(command.disabledReason(), '', kind)
    assert.ok(command.selection !== undefined, `${kind} 有 selection 元数据`)
  }
})

test('P289：六种按曲线创建命令全部接入 awaitSelection（预选优先、无选择可启动）', () => {
  const none = makeCommands(makeState([]))
  assert.deepEqual([...MIGRATED_SURFACE_CREATE_KINDS], [...SURFACE_CREATE_KINDS])
  for (const kind of MIGRATED_SURFACE_CREATE_KINDS) {
    const command = none.byId.get(SURFACE_CREATE_COMMAND_IDS[kind])
    assert.equal(command.enabled(), true, kind)
    assert.equal(command.disabledReason(), '', kind)
    assert.ok(command.selection !== undefined, `${kind} 有 selection 元数据`)
  }
  // 结构性输入：planar/extrude/revolve 恰 1 条；loft ≥2；sweep 恰 2；patch 恰 4。
  assert.equal(SURFACE_CREATE_SELECTION.planar.min, 1)
  assert.equal(SURFACE_CREATE_SELECTION.planar.max, 1)
  assert.equal(SURFACE_CREATE_SELECTION.extrude.max, 1)
  assert.equal(SURFACE_CREATE_SELECTION.revolve.max, 1)
  assert.equal(SURFACE_CREATE_SELECTION.loft.min, 2)
  assert.equal(SURFACE_CREATE_SELECTION.sweep.min, 2)
  assert.equal(SURFACE_CREATE_SELECTION.sweep.max, 2)
  // patch 创建需要恰好 4 条：选择阶段就收紧，避免“选 2 条再被原地拒绝”。
  assert.equal(SURFACE_CREATE_SELECTION.patch.min, 4)
  assert.equal(SURFACE_CREATE_SELECTION.patch.max, 4)
  // 选择复核仍给出具体几何原因（供命令行提示会话原地显示，零写入）。
  assert.match(
    resolveSurfaceCreateSelection(makeState(['cv-line']), 'extrude').message,
    /不是闭合曲线/,
  )
  assert.match(
    resolveSurfaceCreateSelection(makeState(['cv-square-0', 'cv-999']), 'planar').message,
    /不存在/,
  )
})

test('选择：planar 恰好 1 条闭合共面曲线', () => {
  const planar = selectionOf(makeState(['cv-square-0']), 'planar')
  assert.deepEqual(planar.boundaries, ['cv-square-0'])
  assert.equal(planar.polygons[0].length, 4)

  const two = resolveSurfaceCreateSelection(makeState(['cv-square-0', 'cv-square-3']), 'planar')
  assert.equal(two.ok, false)
  assert.match(two.message, /恰好 1 条/)
  assert.match(two.message, /单条外边界/)

  const open = resolveSurfaceCreateSelection(makeState(['cv-open']), 'planar')
  assert.equal(open.ok, false)
  assert.match(open.message, /不是闭合曲线/)

  const skew = resolveSurfaceCreateSelection(makeState(['cv-skew']), 'planar')
  assert.equal(skew.ok, false)
  assert.match(skew.message, /不在同一平面/)

  const notCurve = resolveSurfaceCreateSelection(makeState(['pt-1']), 'planar')
  assert.equal(notCurve.ok, false)
  assert.match(notCurve.message, /只接受曲线对象/)
  assert.match(notCurve.message, /是 point/)

  const missing = resolveSurfaceCreateSelection(makeState(['cv-999']), 'planar')
  assert.equal(missing.ok, false)
  assert.match(missing.message, /已不存在/)
})

test('选择：extrude/revolve 恰好 1 条闭合轮廓；圆/闭合样条可用', () => {
  for (const kind of ['extrude', 'revolve']) {
    const selection = selectionOf(makeState(['cv-circle']), kind)
    assert.equal(selection.profile, 'cv-circle')
    assert.equal(selection.polygon.length, 64)
    const two = resolveSurfaceCreateSelection(makeState(['cv-circle', 'cv-square-0']), kind)
    assert.equal(two.ok, false)
    assert.match(two.message, /恰好 1 条/)
    const open = resolveSurfaceCreateSelection(makeState(['cv-open']), kind)
    assert.equal(open.ok, false)
    assert.match(open.message, /不是闭合曲线/)
  }
})

test('选择：loft 按选择顺序 ≥2 条且点数一致', () => {
  const loft = selectionOf(makeState(['cv-square-0', 'cv-square-3']), 'loft')
  assert.deepEqual(loft.sections, ['cv-square-0', 'cv-square-3'], '顺序必须保持 selectedIds 顺序')

  const reversed = selectionOf(makeState(['cv-square-3', 'cv-square-0']), 'loft')
  assert.deepEqual(reversed.sections, ['cv-square-3', 'cv-square-0'])

  const one = resolveSurfaceCreateSelection(makeState(['cv-square-0']), 'loft')
  assert.equal(one.ok, false)
  assert.match(one.message, /至少需要 2 条/)

  const mismatch = resolveSurfaceCreateSelection(makeState(['cv-square-0', 'cv-triangle']), 'loft')
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.message, /顶点数必须一致/)
  assert.match(mismatch.message, /第 2 条/)

  const openSection = resolveSurfaceCreateSelection(makeState(['cv-square-0', 'cv-open']), 'loft')
  assert.equal(openSection.ok, false)
  assert.match(openSection.message, /第 2 条截面/)
})

test('选择：sweep 按闭合性识别轨道/轮廓，顺序不限', () => {
  const railFirst = selectionOf(makeState(['cv-open', 'cv-circle']), 'sweep')
  assert.equal(railFirst.rail, 'cv-open')
  assert.equal(railFirst.profile, 'cv-circle')

  const profileFirst = selectionOf(makeState(['cv-circle', 'cv-open']), 'sweep')
  assert.equal(profileFirst.rail, 'cv-open')
  assert.equal(profileFirst.profile, 'cv-circle')

  const one = resolveSurfaceCreateSelection(makeState(['cv-circle']), 'sweep')
  assert.equal(one.ok, false)
  assert.match(one.message, /1 条开放轨道 \+ 1 条闭合轮廓/)

  const bothClosed = resolveSurfaceCreateSelection(makeState(['cv-circle', 'cv-square-0']), 'sweep')
  assert.equal(bothClosed.ok, false)
  assert.match(bothClosed.message, /闭合 2 条、开放 0 条/)
})

test('选择：patch 2–4 条可选，但创建需要恰好 4 条（v4 不改 schema）', () => {
  const four = selectionOf(makeState(['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4']), 'patch')
  assert.deepEqual(four.boundaries, ['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4'])

  for (const ids of [['cv-p1', 'cv-p2'], ['cv-p1', 'cv-p2', 'cv-p3']]) {
    const result = resolveSurfaceCreateSelection(makeState(ids), 'patch')
    assert.equal(result.ok, false)
    assert.match(result.message, /恰好 4 条/)
    assert.match(result.message, /当前 2 条|当前 3 条/)
  }

  const five = resolveSurfaceCreateSelection(
    makeState(['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4', 'cv-line']),
    'patch',
  )
  assert.equal(five.ok, false)
  assert.match(five.message, /2–4 条/)
})

test('选择摘要：明确 loft/patch 的顺序，且畸形状态不抛异常', () => {
  const loft = describeSurfaceCreateSelection(makeState(['cv-square-3', 'cv-square-0']), 'loft')
  assert.match(loft, /截面顺序/)
  assert.ok(loft.indexOf('cv-square-3') < loft.indexOf('cv-square-0'))
  const patch = describeSurfaceCreateSelection(makeState(['cv-p2', 'cv-p1']), 'patch')
  assert.match(patch, /边界环顺序/)

  // 畸形输入：缺 document / 非数组 selectedIds / null 对象都不能让校验器抛 TypeError。
  assert.doesNotThrow(() => selectedCurveObjects(null))
  assert.doesNotThrow(() => resolveSurfaceCreateSelection(null, 'planar'))
  assert.doesNotThrow(() =>
    resolveSurfaceCreateSelection({ loaded: true, document: { objects: null }, selectedIds: [null, 2] }, 'loft'),
  )
  assert.equal(resolveSurfaceCreateSelection(null, 'planar').ok, false)
  assert.equal(boundaryPlanarity(null).planar, false)
  assert.equal(boundaryPlanarity([[0, 0, 0], [1, 0, 0], [Number.NaN, 1, 0]]).planar, false)
})

test('请求体：六种 payload 字段与 v4 一致', () => {
  const values = { options: {} }
  const planar = buildSurfaceCreatePayload('planar', selectionOf(makeState(['cv-square-0']), 'planar'), values)
  assert.deepEqual(planar.payload, { kind: 'planar-surface', boundaries: ['cv-square-0'] })

  const extrude = buildSurfaceCreatePayload(
    'extrude',
    selectionOf(makeState(['cv-square-0']), 'extrude'),
    { dx: 0, dy: 0, dz: 2, distance: 3, options: {} },
  )
  assert.deepEqual(extrude.payload, {
    kind: 'extrude-surface',
    profile: 'cv-square-0',
    vector: [0, 0, 3],
  })

  const revolve = buildSurfaceCreatePayload(
    'revolve',
    selectionOf(makeState(['cv-circle']), 'revolve'),
    { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 1, angle: 180, options: {} },
  )
  assert.equal(revolve.payload.kind, 'revolve-surface')
  assert.equal(revolve.payload.profile, 'cv-circle')
  assert.deepEqual(revolve.payload.axisOrigin, [0, 0, 0])
  assert.deepEqual(revolve.payload.axisDirection, [0, 0, 1])
  assert.ok(Math.abs(revolve.payload.angle - Math.PI) < 1e-12)

  const loft = buildSurfaceCreatePayload(
    'loft',
    selectionOf(makeState(['cv-square-0', 'cv-square-3']), 'loft'),
    values,
  )
  assert.deepEqual(loft.payload, { kind: 'loft-surface', sections: ['cv-square-0', 'cv-square-3'] })

  const sweep = buildSurfaceCreatePayload(
    'sweep',
    selectionOf(makeState(['cv-open', 'cv-circle']), 'sweep'),
    values,
  )
  assert.deepEqual(sweep.payload, { kind: 'sweep-surface', rail: 'cv-open', profile: 'cv-circle' })

  const patch = buildSurfaceCreatePayload(
    'patch',
    selectionOf(makeState(['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4']), 'patch'),
    values,
  )
  assert.deepEqual(patch.payload, {
    kind: 'patch-surface',
    boundaries: ['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4'],
  })

  // 未知 kind / 失效选择：报原因，不抛异常。
  assert.equal(buildSurfaceCreatePayload('bogus', planar, values).ok, false)
  assert.equal(buildSurfaceCreatePayload('planar', null, values).ok, false)
  assert.equal(
    buildSurfaceCreatePayload('extrude', { kind: 'planar', boundaries: ['cv-square-0'] }, values).ok,
    false,
  )
})

test('options：扁平标量透传；闭合/实体复选框覆盖同名额外键', () => {
  const options = surfaceOptionsFromFields({
    closed: true,
    solid: true,
    extraOptions: '{"cap":true,"tolerance":0.001,"name":"面"}',
  })
  assert.equal(options.ok, true)
  assert.deepEqual(options.options, {
    cap: true,
    tolerance: 0.001,
    name: '面',
    closed: true,
    solid: true,
  })
  assert.deepEqual(surfaceOptionsFromFields({ closed: false, solid: false, extraOptions: '' }).options, {})
  assert.deepEqual(parseSurfaceOptionsText('').options, {})
  assert.deepEqual(parseSurfaceOptionsText('{}').options, {})

  const nested = parseSurfaceOptionsText('{"a":{"b":1}}')
  assert.equal(nested.ok, false)
  assert.match(nested.message, /只能是字符串\/布尔\/有限数字/)
  assert.equal(parseSurfaceOptionsText('[').ok, false)
  assert.equal(parseSurfaceOptionsText('[1,2]').ok, false)
  assert.equal(normalizeSurfaceOptions('nope').ok, false)
  assert.equal(normalizeSurfaceOptions({ a: Number.NaN }).ok, false)
  assert.equal(normalizeSurfaceOptions({ ['' ]: 1 }).ok, false)
  assert.equal(normalizeSurfaceOptions(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i]))).ok, false)

  // 五个带 options 字段的 kind 原样透传（extrude 为例）。
  const payload = buildSurfaceCreatePayload(
    'extrude',
    selectionOf(makeState(['cv-square-0']), 'extrude'),
    { dx: 0, dy: 0, dz: 1, distance: 1, options: { cap: true, closed: true } },
  )
  assert.deepEqual(payload.payload.options, { cap: true, closed: true })

  // planar 的 v4 schema 没有 options 字段：显式拒绝而不是发必 400 的请求。
  const planarOptions = buildSurfaceCreatePayload(
    'planar',
    selectionOf(makeState(['cv-square-0']), 'planar'),
    { options: { cap: true } },
  )
  assert.equal(planarOptions.ok, false)
  assert.match(planarOptions.message, /没有 options 字段/)
})

test('方向/轴：归一化 × 距离、度 → 弧度；非法值带字段名', () => {
  assert.deepEqual(buildExtrudeVector({ dx: 0, dy: 0, dz: 2, distance: 3 }), {
    ok: true,
    vector: [0, 0, 3],
  })
  const diagonal = buildExtrudeVector({ dx: 3, dy: 4, dz: 0, distance: 10 })
  assert.equal(diagonal.ok, true)
  assert.deepEqual(diagonal.vector, [6, 8, 0])

  const zero = buildExtrudeVector({ dx: 0, dy: 0, dz: 0, distance: 1 })
  assert.equal(zero.ok, false)
  assert.equal(zero.field, 'dx')
  assert.match(zero.message, /不能为零/)

  const negative = buildExtrudeVector({ dx: 0, dy: 0, dz: 1, distance: 0 })
  assert.equal(negative.ok, false)
  assert.equal(negative.field, 'distance')
  assert.match(negative.message, /大于 0/)

  const nan = buildExtrudeVector({ dx: 0, dy: 0, dz: Number.NaN, distance: 1 })
  assert.equal(nan.ok, false)
  assert.equal(nan.field, 'dz')

  const axis = buildRevolveAxis({
    ox: 1,
    oy: 2,
    oz: 3,
    dx: 0,
    dy: 0,
    dz: 2,
    angleDegrees: 360,
  })
  assert.equal(axis.ok, true)
  assert.deepEqual(axis.axisOrigin, [1, 2, 3])
  assert.deepEqual(axis.axisDirection, [0, 0, 2])
  assert.ok(Math.abs(axis.angle - Math.PI * 2) < 1e-12)

  for (const angleDegrees of [0, -1, 360.1, Number.NaN]) {
    const bad = buildRevolveAxis({ ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 1, angleDegrees })
    assert.equal(bad.ok, false, String(angleDegrees))
    assert.equal(bad.field, 'angle')
  }
  const zeroAxis = buildRevolveAxis({
    ox: 0,
    oy: 0,
    oz: 0,
    dx: 0,
    dy: 0,
    dz: 0,
    angleDegrees: 90,
  })
  assert.equal(zeroAxis.ok, false)
  assert.equal(zeroAxis.field, 'dx')
})

test('命令 run：调用提示会话、透出 awaitSelection 回执、失败原文透出、finally 刷新功能区', async () => {
  const harness = makeCommands(makeState(['cv-square-0']), {
    planar: () => ({ ok: false, message: '内核拒绝：边界自交' }),
    extrude: () => ({ ok: true, active: true, awaitSelection: true, prompt: '拉伸面：方向 <0, 0, 1>' }),
  })
  const planarResult = await harness.byId.get('cad3d.surface.planar').run()
  assert.deepEqual(harness.calls, ['planar'])
  assert.deepEqual(harness.toasts, [{ message: '内核拒绝：边界自交', kind: 'error' }])
  assert.equal(harness.refreshed(), 1)
  assert.equal(planarResult.awaitSelection, undefined)

  // 提示会话已启动：command 回执带 prompt/awaitSelection，命令栏不关闭。
  const extrudeResult = await harness.byId.get('cad3d.surface.extrude').run()
  assert.deepEqual(extrudeResult, {
    ok: true,
    awaitSelection: true,
    prompt: '拉伸面：方向 <0, 0, 1>',
  })
  assert.equal(harness.refreshed(), 2)

  await harness.byId.get('cad3d.surface.loft').run()
  assert.deepEqual(harness.calls, ['planar', 'extrude', 'loft'])
  assert.equal(harness.toasts.length, 1, '提示会话启动不重复播报')

  // action 抛异常：原文透出，不让 Promise 拒绝冒到宿主。
  const throwing = makeCommands(makeState(['cv-square-0']), {
    extrude: () => {
      throw new Error('提示会话启动失败')
    },
  })
  await throwing.byId.get('cad3d.surface.extrude').run()
  assert.deepEqual(throwing.toasts, [{ message: '提示会话启动失败', kind: 'error' }])
})


test('预览 spec：六种选择 → 内核 GeoSurfaceSpec（方向 × 距离、度 → 弧度、顺序不变）', () => {
  const state = (ids) => makeState(ids)

  const planar = buildSurfacePreviewSpec('planar', selectionOf(state(['cv-square-0']), 'planar'), {})
  assert.equal(planar.ok, true)
  assert.equal(planar.spec.kind, 'planar')
  assert.equal(planar.spec.points.length, 4)

  const extrude = buildSurfacePreviewSpec(
    'extrude',
    selectionOf(state(['cv-square-0']), 'extrude'),
    { dx: 0, dy: 0, dz: 1, distance: 2 },
  )
  assert.equal(extrude.ok, true)
  assert.deepEqual(extrude.spec.vector, [0, 0, 2])
  assert.equal(extrude.spec.profile.length, 4)

  const revolve = buildSurfacePreviewSpec(
    'revolve',
    selectionOf(state(['cv-square-0']), 'revolve'),
    { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 1, angleDegrees: 180 },
  )
  assert.equal(revolve.ok, true)
  assert.ok(Math.abs(revolve.spec.angle - Math.PI) < 1e-12)
  assert.deepEqual(revolve.spec.axisOrigin, [0, 0, 0])
  assert.deepEqual(revolve.spec.axisDirection, [0, 0, 1])

  const loftSelection = selectionOf(state(['cv-square-0', 'cv-square-3']), 'loft')
  const loft = buildSurfacePreviewSpec('loft', loftSelection, {})
  assert.equal(loft.spec.sections.length, 2)

  // 扫掠预览需要轨道采样点：resolve 时就把 railPoints 算好。
  const sweepSelection = selectionOf(state(['cv-open', 'cv-circle']), 'sweep')
  assert.ok(Array.isArray(sweepSelection.railPoints) && sweepSelection.railPoints.length >= 2)
  const sweep = buildSurfacePreviewSpec('sweep', sweepSelection, {})
  assert.equal(sweep.spec.kind, 'sweep')
  assert.equal(sweep.spec.path.length, sweepSelection.railPoints.length)
  assert.ok(Array.isArray(sweep.spec.profile) && sweep.spec.profile.length >= 3)

  // patch 预览按环顺序给边界点列。
  const patchSelection = selectionOf(
    state(['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4']),
    'patch',
  )
  assert.equal(patchSelection.boundaryPoints.length, 4)
  const patch = buildSurfacePreviewSpec('patch', patchSelection, {})
  assert.equal(patch.spec.kind, 'patch')
  assert.equal(patch.spec.boundaries.length, 4)

  // 本地确定性校验：非法参数返回原因，不发预览请求。
  assert.match(
    buildSurfacePreviewSpec(
      'extrude',
      selectionOf(state(['cv-square-0']), 'extrude'),
      { dx: 0, dy: 0, dz: 0, distance: 1 },
    ).message,
    /不能为零/,
  )
  assert.match(
    buildSurfacePreviewSpec(
      'revolve',
      selectionOf(state(['cv-square-0']), 'revolve'),
      { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 1, angleDegrees: 0 },
    ).message,
    /旋转角/,
  )
  assert.match(buildSurfacePreviewSpec('planar', { kind: 'extrude' }, {}).message, /已失效/)
})
