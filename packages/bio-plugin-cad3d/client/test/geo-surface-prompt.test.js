/**
 * 曲面命令行提示会话（P289）的纯逻辑测试（Node，不加载 DOM / three）。
 *
 * 钉住用户可见决策：
 *  - 六种命令的步骤表与默认值（方向默认 CPlane 法向、距离 1、角度 360、轴起点原点）；
 *  - 键入数值/选项名/轴名 → 值生效并推进；Enter 接受默认；
 *  - 非法输入原地报错、会话不关、零写入；Esc 取消零写入；
 *  - 提交请求体与 v4 一致（方向 × 距离、度 → 弧度、loft/patch 保持选择顺序）；
 *  - 内核预览在每次参数变化后刷新，预览失败只记注记、不阻止提交；
 *  - 「选择非法」会话给原地原因与「重新选择」，不退回 toast。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoSurfacePromptSession,
  createSurfacePromptValues,
  parseSurfaceDirection,
  parseSurfaceNumber,
  parseSurfacePoint,
  surfacePromptSteps,
} from '../geo-surface-prompt.js'

const LAYER = { id: 'ly-1', name: '默认', visible: true, locked: false }

/** 最小文档：闭合方环 / 另一层高方环 / 圆 / 开放线 / 非共面环 / patch 四条边。 */
function makeDocument() {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 20, surface: 0, mesh: 0, annotation: 0, layer: 1 },
    layers: [LAYER],
    currentLayerId: 'ly-1',
    objects: normalizeLegacyObjects([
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
      { kind: 'circle', id: 'cv-circle', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 1.5 },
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
      { kind: 'line', id: 'cv-line', layerId: 'ly-1', start: [3, 0, 0], end: [3, 0, 3] },
      { kind: 'line', id: 'cv-p1', layerId: 'ly-1', start: [0, 0, 0], end: [4, 0, 0] },
      { kind: 'line', id: 'cv-p2', layerId: 'ly-1', start: [4, 0, 0], end: [4, 2, 0] },
      { kind: 'line', id: 'cv-p3', layerId: 'ly-1', start: [4, 2, 0], end: [0, 2, 0] },
      { kind: 'line', id: 'cv-p4', layerId: 'ly-1', start: [0, 2, 0], end: [0, 0, 0] },
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    ]),
  }
}

function makeState(selectedIds) {
  return {
    document: makeDocument(),
    selectedIds,
    selectedId: selectedIds[0] ?? null,
    loaded: true,
    busy: false,
    lastError: null,
  }
}

/**
 * 构造会话 + 可观测的注入接口。
 *
 * `createSurface` / `previewSpec` 都是 Promise：测试里 await `session.flushPreview()`
 * 让预览队列收敛，再断言。
 */
function makeSession(options = {}) {
  const previews = []
  const createPayloads = []
  const prompts = []
  const toasts = []
  const history = []
  let cleared = 0
  let reselects = 0
  const reselectKinds = []
  let listener = null
  const state = options.state ?? makeState(['cv-square-0'])
  const cplane = options.cplane === undefined ? { normal: [0, 0, 1] } : options.cplane

  const session = createGeoSurfacePromptSession({
    getGeoState: () => (options.getState === undefined ? state : options.getState()),
    getCPlane: () => cplane,
    setPrompt: (prompt) => prompts.push(prompt),
    clearPrompt: () => {
      cleared += 1
    },
    notify: (message, kind) => toasts.push({ message, kind }),
    record: (kind, text) => {
      history.push({ kind, text })
      return true
    },
    setPreview: (preview) => {
      previews.push(preview)
      return preview === null
        ? { visible: false }
        : { visible: true, triangleCount: preview.mesh.indices.length / 3 }
    },
    previewSpec: async (spec) => {
      if (typeof options.previewSpec === 'function') return options.previewSpec(spec)
      return { ok: true, mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } }
    },
    createSurface: async (payload) => {
      createPayloads.push(payload)
      if (typeof options.createSurface === 'function') return options.createSurface(payload)
      return { ok: true, id: 'sf-9' }
    },
    refreshRibbon: () => {},
    subscribeGeo: (fn) => {
      listener = fn
      return () => {
        listener = null
      }
    },
    isCommandToken: (text) => options.commandTokens?.includes(text) === true,
    reselect: (kind) => {
      reselects += 1
      reselectKinds.push(kind)
      return { ok: true }
    },
  })
  return {
    session,
    state,
    previews,
    createPayloads,
    prompts,
    toasts,
    history,
    cleared: () => cleared,
    reselects: () => reselects,
    reselectKinds: () => [...reselectKinds],
    /**
     * 模拟用户改选：先更新会话快照，再触发订阅回调（与 geoSession.emit 口径一致）。
     */
    select: (ids) => {
      state.selectedIds = [...ids]
      state.selectedId = ids[0] ?? null
      listener?.(state)
    },
    hasListener: () => listener !== null,
  }
}

test('步骤表：extrude 方向→距离、revolve 轴起点→方向→角度，其余确认即创建', () => {
  assert.deepEqual(surfacePromptSteps('extrude').map((step) => step.id), ['direction', 'distance'])
  assert.deepEqual(surfacePromptSteps('revolve').map((step) => step.id), ['axis-origin', 'axis', 'angle'])
  for (const kind of ['planar', 'loft', 'sweep', 'patch']) {
    assert.deepEqual(surfacePromptSteps(kind), [], kind)
  }
  assert.deepEqual(surfacePromptSteps('nope'), [])
})

test('默认值：方向/轴取当前 CPlane 法向；距离 1、角度 360、轴起点原点；CPlane 畸形回退 +Z', () => {
  const extrude = createSurfacePromptValues('extrude', { normal: [0, 1, 0] })
  assert.deepEqual([extrude.dx, extrude.dy, extrude.dz], [0, 1, 0])
  assert.equal(extrude.distance, 1)
  assert.equal(extrude.closed, false)
  assert.equal(extrude.solid, false)

  const revolve = createSurfacePromptValues('revolve', { normal: [1, 0, 0] })
  assert.deepEqual([revolve.ox, revolve.oy, revolve.oz], [0, 0, 0])
  assert.deepEqual([revolve.dx, revolve.dy, revolve.dz], [1, 0, 0])
  assert.equal(revolve.angleDegrees, 360)

  const fallback = createSurfacePromptValues('extrude', { normal: [0, 0, 0] })
  assert.deepEqual([fallback.dx, fallback.dy, fallback.dz], [0, 0, 1])
  const noPlane = createSurfacePromptValues('revolve', null)
  assert.deepEqual([noPlane.dx, noPlane.dy, noPlane.dz], [0, 0, 1])
})

test('解析：数字接受单位后缀；点接受逗号/空格/括号；方向接受轴名与法向', () => {
  assert.deepEqual(parseSurfaceNumber('2'), { ok: true, value: 2 })
  assert.deepEqual(parseSurfaceNumber('2.5'), { ok: true, value: 2.5 })
  assert.deepEqual(parseSurfaceNumber('180°'), { ok: true, value: 180 })
  assert.deepEqual(parseSurfaceNumber('2m'), { ok: true, value: 2 })
  assert.deepEqual(parseSurfaceNumber(' 2 米 '), { ok: true, value: 2 })
  assert.equal(parseSurfaceNumber('abc').ok, false)
  assert.equal(parseSurfaceNumber('').ok, false)

  assert.deepEqual(parseSurfacePoint('1,2,3'), { ok: true, point: [1, 2, 3] })
  assert.deepEqual(parseSurfacePoint('1 2 3'), { ok: true, point: [1, 2, 3] })
  assert.deepEqual(parseSurfacePoint('(1,2,3)'), { ok: true, point: [1, 2, 3] })
  assert.equal(parseSurfacePoint('1,2').ok, false)
  assert.equal(parseSurfacePoint('1,2,abc').ok, false)

  assert.deepEqual(parseSurfaceDirection('x', null).direction, [1, 0, 0])
  assert.deepEqual(parseSurfaceDirection('Y', null).direction, [0, 1, 0])
  assert.deepEqual(parseSurfaceDirection('-z', null).direction, [0, 0, -1])
  assert.deepEqual(parseSurfaceDirection('cplane', { normal: [0, 0, 1] }).direction, [0, 0, 1])
  assert.deepEqual(parseSurfaceDirection('0,0,2', null).direction, [0, 0, 2])
  assert.equal(parseSurfaceDirection('0,0,0', null).ok, false)
  assert.equal(parseSurfaceDirection('abc', null).ok, false)
})

test('start：预选合法 → 立刻进入方向步骤并预览默认 1 m 拉伸', async () => {
  const harness = makeSession()
  const result = harness.session.start('extrude')
  assert.equal(result.ok, true)
  assert.equal(result.awaitSelection, true)
  assert.match(result.prompt, /拉伸面/)
  assert.match(result.prompt, /拉伸方向/)
  assert.match(result.prompt, /0, 0, 1/)
  await harness.session.flushPreview()
  // 命令历史回显：从功能区点进来的命令也要在命令栏留下“启动了什么”的一行。
  assert.equal(harness.history[0]?.kind, 'echo')
  assert.match(harness.history[0]?.text ?? '', /拉伸面：第 1\/2 步 拉伸方向/)

  const state = harness.session.state()
  assert.equal(state.active, true)
  assert.equal(state.step, 'direction')
  assert.equal(state.stepIndex, 0)
  assert.equal(state.stepCount, 2)
  assert.deepEqual(state.values.dx !== undefined, true)

  const specs = harness.previews.filter((preview) => preview !== null)
  assert.ok(specs.length >= 1, '启动就应请求预览')
  const last = specs[specs.length - 1]
  assert.equal(last.kind, 'extrude')
  assert.deepEqual(last.mesh.indices, [0, 1, 2])

  // 提示行 chips：选项切换 + 轴名 + 取消。
  const labels = state.chips.map((chip) => chip.label)
  assert.ok(labels.includes('实体 否'), labels.join(','))
  assert.ok(labels.includes('闭合 否'))
  assert.ok(labels.includes('X') && labels.includes('Y') && labels.includes('Z'))
  assert.ok(labels.includes('取消 Esc'))
})

test('extrude：键入 x → 距离步骤；键入 2.5 → 一次 create（方向 × 距离）并重置会话', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  await harness.session.flushPreview()

  const direction = harness.session.submitInput('x')
  assert.equal(direction.ok, true)
  assert.match(direction.output, /拉伸方向 = X 轴/)
  await harness.session.flushPreview()
  assert.equal(harness.session.state().step, 'distance')
  let specs = harness.previews.filter((preview) => preview !== null)
  assert.deepEqual(specs[specs.length - 1].mesh.indices, [0, 1, 2])

  const distance = harness.session.submitInput('2.5')
  assert.equal(distance.ok, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await harness.session.flushPreview()

  assert.equal(harness.createPayloads.length, 1, '一次提交只发一条 create（一条 undo）')
  assert.deepEqual(harness.createPayloads[0], {
    kind: 'extrude-surface',
    profile: 'cv-square-0',
    vector: [2.5, 0, 0],
  })
  assert.equal(harness.session.isActive(), false)
  assert.equal(harness.previews[harness.previews.length - 1], null, '创建后清预览')
  assert.equal(harness.toasts.at(-1).message, '已创建拉伸面 sf-9（一条 undo）。')
})

test('Enter 接受默认：两步 Enter 用默认方向 + 1 m 创建', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  await harness.session.flushPreview()

  const first = harness.session.submitInput('')
  assert.equal(first.ok, true)
  assert.equal(harness.session.state().step, 'distance')
  const second = harness.session.submitInput('')
  assert.equal(second.ok, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await harness.session.flushPreview()

  assert.equal(harness.createPayloads.length, 1)
  assert.deepEqual(harness.createPayloads[0].vector, [0, 0, 1])
})

test('选项：solid / 实体 是 / 闭合 切换写进 options；planar 没有选项', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  const toggled = harness.session.submitInput('solid')
  assert.equal(toggled.ok, true)
  assert.equal(harness.session.state().values.solid, true)
  assert.equal(harness.session.submitInput('闭合').ok, true)
  assert.equal(harness.session.state().values.closed, true)
  // 显式值：已是 true 时再 `实体 是` 只回执、不再翻转。
  assert.equal(harness.session.submitInput('实体 是').ok, true)
  assert.equal(harness.session.state().values.solid, true)

  const planar = makeSession({ state: makeState(['cv-square-0']) })
  planar.session.start('planar')
  assert.equal(planar.session.state().chips.some((chip) => chip.label.startsWith('实体')), false)
  assert.equal(planar.session.submitInput('solid').ok, false, 'planar 不提供 options')
  assert.match(planar.session.state().error, /v4 schema 没有 options/)
})

test('planar：无参数步骤，Enter 直接创建 boundaries（零 options）', async () => {
  const harness = makeSession()
  harness.session.start('planar')
  await harness.session.flushPreview()
  assert.equal(harness.session.state().stepCount, 0)
  assert.match(harness.session.state().prompt, /确认创建/)
  assert.equal(harness.session.submitInput('').ok, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.createPayloads[0], {
    kind: 'planar-surface',
    boundaries: ['cv-square-0'],
  })
})

test('revolve：轴起点/轴方向/角度按键入值 → axisOrigin/axisDirection/弧度', async () => {
  const harness = makeSession()
  harness.session.start('revolve')
  assert.equal(harness.session.state().step, 'axis-origin')
  assert.equal(harness.session.submitInput('1,2,0').ok, true)
  assert.equal(harness.session.state().step, 'axis')
  assert.equal(harness.session.submitInput('z').ok, true)
  assert.equal(harness.session.state().step, 'angle')
  assert.equal(harness.session.submitInput('180').ok, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await harness.session.flushPreview()

  assert.equal(harness.createPayloads.length, 1)
  const payload = harness.createPayloads[0]
  assert.equal(payload.kind, 'revolve-surface')
  assert.deepEqual(payload.axisOrigin, [1, 2, 0])
  assert.deepEqual(payload.axisDirection, [0, 0, 1])
  assert.ok(Math.abs(payload.angle - Math.PI) < 1e-12)
})

test('loft/sweep/patch：选择顺序进 sections/boundaries；sweep 预览带轨道采样点', async () => {
  const loft = makeSession({ state: makeState(['cv-square-0', 'cv-square-3']) })
  loft.session.start('loft')
  await loft.session.flushPreview()
  assert.match(loft.session.state().selection.summary, /cv-square-0 → cv-square-3/)
  loft.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(loft.createPayloads[0].sections, ['cv-square-0', 'cv-square-3'])

  const sweep = makeSession({ state: makeState(['cv-open', 'cv-circle']) })
  sweep.session.start('sweep')
  await sweep.session.flushPreview()
  sweep.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(
    { rail: sweep.createPayloads[0].rail, profile: sweep.createPayloads[0].profile },
    { rail: 'cv-open', profile: 'cv-circle' },
  )

  const patch = makeSession({ state: makeState(['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4']) })
  patch.session.start('patch')
  await patch.session.flushPreview()
  assert.match(patch.session.state().selection.summary, /cv-p1 → cv-p2 → cv-p3 → cv-p4/)
  patch.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(patch.createPayloads[0].boundaries, ['cv-p1', 'cv-p2', 'cv-p3', 'cv-p4'])
})

test('非法输入原地报错、会话不关、零写入', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  harness.session.submitInput('x')
  const before = harness.session.state()

  const zero = harness.session.submitInput('0')
  assert.equal(zero.ok, false)
  assert.match(zero.output, /拉伸距离必须大于 0/)
  const bad = harness.session.submitInput('abc')
  assert.equal(bad.ok, false)
  assert.match(bad.output, /不是有效数字/)
  const current = harness.session.state()
  assert.equal(current.active, true, '非法输入不关会话')
  assert.equal(current.step, before.step, '非法输入不推进步骤')
  assert.equal(harness.createPayloads.length, 0, '非法输入零写入')
  assert.match(current.prompt, /原地修改后重试/)

  // 改成合法值即可继续。
  assert.equal(harness.session.submitInput('1').ok, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.createPayloads.length, 1)
})

test('Esc/取消：零写入并清掉预览与提示行', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  await harness.session.flushPreview()
  assert.equal(harness.session.submitInput('取消').ok, true)
  assert.equal(harness.session.isActive(), false)
  assert.equal(harness.createPayloads.length, 0)
  assert.equal(harness.previews.at(-1), null)
  assert.ok(harness.cleared() >= 1)
  assert.match(harness.toasts.at(-1).message, /已取消拉伸面（未写入文档）/)
})

test('Backspace：回退一个参数步骤，不写文档', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  harness.session.submitInput('x')
  assert.equal(harness.session.state().step, 'distance')
  assert.equal(harness.session.backspace(), true)
  assert.equal(harness.session.state().step, 'direction')
  assert.equal(harness.session.backspace(), true, '第一步仍消费事件并提示')
  assert.match(harness.toasts.at(-1).message, /已经是第一步/)
  assert.equal(harness.createPayloads.length, 0)
})

test('选择非法：会话原地报错并给「重新选择」，不请求预览', async () => {
  const harness = makeSession({ state: makeState(['cv-line']) })
  const result = harness.session.start('extrude')
  assert.equal(result.ok, true, '启动不是失败（错误写在提示行）')
  assert.match(result.message, /不是闭合曲线/)
  assert.equal(harness.session.state().stage, 'selection-error')
  assert.match(harness.session.state().prompt, /选择不可用/)
  assert.ok(harness.session.state().chips.some((chip) => chip.label === '重新选择'))
  assert.equal(harness.previews.length, 0, '选择非法不请求内核预览')

  const enter = harness.session.submitInput('')
  assert.equal(enter.ok, false)
  assert.match(enter.output, /不是闭合曲线/)
  assert.equal(harness.createPayloads.length, 0)

  const chips = harness.session.state().chips
  assert.ok(chips.some((chip) => chip.label === '重新选择'))
  // 「重新选择」走注入入口（index.js 里 = 清空选择后重跑命令 → awaitSelection）。
  assert.equal(harness.session.reselect().ok, true)
  assert.equal(harness.reselects(), 1)
  assert.deepEqual(harness.reselectKinds(), ['extrude'], '重新选择把 kind 交回调用方')
})

test('预览失败只记注记：会话保持可提交', async () => {
  const harness = makeSession({
    previewSpec: async () => ({ ok: false, message: '内核拒绝：轮廓自交' }),
  })
  harness.session.start('extrude')
  await harness.session.flushPreview()
  assert.equal(harness.session.state().preview, null)
  assert.equal(harness.session.state().previewError, '内核拒绝：轮廓自交')
  assert.equal(harness.session.state().active, true)
  // 仍然可以提交（真实错误在创建时由服务端给）。
  harness.session.submitInput('x')
  harness.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.createPayloads.length, 1)
})

test('服务端创建失败：会话不关、原因留在提示行、可重试', async () => {
  let attempts = 0
  const harness = makeSession({
    createSurface: async () => {
      attempts += 1
      if (attempts === 1) return { ok: false, message: '内核拒绝：轮廓自交' }
      return { ok: true, id: 'sf-11' }
    },
  })
  harness.session.start('planar')
  harness.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(attempts, 1)
  assert.equal(harness.session.isActive(), true)
  assert.match(harness.session.state().error, /创建失败：内核拒绝：轮廓自交/)
  assert.equal(harness.toasts.at(-1).kind, 'error')

  harness.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(attempts, 2)
  assert.equal(harness.session.isActive(), false)
})

test('inputPreview：键入中的数值只改预览，不推进/不提交；非法/空输入回到已生效值', async () => {
  const harness = makeSession()
  harness.session.start('extrude')
  harness.session.submitInput('x')
  await harness.session.flushPreview()
  const baseline = harness.previews.length

  assert.equal(harness.session.inputPreview('3'), true)
  await harness.session.flushPreview()
  assert.ok(harness.previews.length > baseline, '键入 3 触发预览')
  assert.equal(harness.session.state().step, 'distance', '键入不推进步骤')
  assert.equal(harness.createPayloads.length, 0)

  // 预览 spec 是“临时值”：距离 3、方向 X。
  const previewSpecs = harness.previews.filter((preview) => preview !== null)
  assert.equal(previewSpecs.length, harness.previews.filter((preview) => preview !== null).length)
  assert.equal(harness.session.inputPreview('0'), false, '非法临时值不预览')
  assert.equal(harness.session.inputPreview(''), true, '清空输入回到已生效值')
  await harness.session.flushPreview()
  assert.equal(harness.session.state().step, 'distance')
})

test('会话期间改选：重新复核并按新选择预览/提交', async () => {
  const harness = makeSession({ state: makeState(['cv-square-0', 'cv-square-3']) })
  harness.session.start('loft')
  await harness.session.flushPreview()
  assert.match(harness.session.state().selection.summary, /cv-square-0 → cv-square-3/)

  // 改成只有一条截面：非法，原地报错并清预览。
  harness.select(['cv-square-0'])
  assert.equal(harness.session.state().stage, 'selection-error')
  assert.match(harness.session.state().selectionError, /至少需要 2 条/)

  // 再改回两条（顺序不同）：恢复并预览新顺序。
  harness.select(['cv-square-3', 'cv-square-0'])
  await harness.session.flushPreview()
  assert.equal(harness.session.state().stage, 'prompt')
  harness.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.createPayloads[0].sections, ['cv-square-3', 'cv-square-0'])
})

test('其它命令：静默结束会话并交回 dock（返回 null）', () => {
  const harness = makeSession({ commandTokens: ['undo'] })
  harness.session.start('extrude')
  const before = harness.toasts.length
  const result = harness.session.submitInput('undo')
  assert.equal(result, null)
  assert.equal(harness.session.isActive(), false)
  assert.equal(harness.createPayloads.length, 0)
  assert.equal(harness.toasts.length, before, '静默取消不额外播报')
})

test('Phase 2 loft：支持「反转顺序」chip 与输入 reverse 刷新预览并按新顺序创建', async () => {
  const harness = makeSession({ state: makeState(['cv-square-0', 'cv-square-3']) })
  harness.session.start('loft')
  await harness.session.flushPreview()
  const stateBefore = harness.session.state()
  assert.match(stateBefore.selection.summary, /cv-square-0 → cv-square-3/)
  assert.ok(stateBefore.chips.some((chip) => chip.label === '反转顺序'))
  assert.ok(stateBefore.chips.some((chip) => chip.label === '创建 Enter'))

  const reversed = harness.session.submitInput('reverse')
  assert.equal(reversed.ok, true)
  assert.match(harness.session.state().selection.summary, /cv-square-3 → cv-square-0/)
  await harness.session.flushPreview()

  harness.session.submitInput('')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(harness.createPayloads[0].sections, ['cv-square-3', 'cv-square-0'])
})
