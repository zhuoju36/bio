/**
 * 几何命令表测试（Node，不加载 DOM / three）。
 *
 * 钉住验收脚本依赖的稳定契约：
 *  - 十五个命令的 id / 中文标题 / 页签 / 组 / 顺序（P170/M2a 新增
 *    圆/弧/椭圆/样条/移动点）；
 *  - 未加载、忙、点数量不足、没有选择、没有历史时的禁用与原因；
 *  - 「移动点」只在选中点对象时启用（选曲线/面一律禁用）；
 *  - 拾取控制器：圆/椭圆拾取中心后交给对话框、弧三点直接提交、样条 Enter/
 *    双击结束；失败时 `notify` 收到原文，无论成败都刷新功能区。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoCommands,
  createGeoPickController,
  geoPointCount,
  selectedObject,
} from '../geo-commands.js'

function makeDocument(pointCount) {
  const objects = []
  for (let index = 1; index <= pointCount; index += 1) {
    objects.push({ kind: 'point', id: `pt-${index}`, point: [index, 0, 0] })
  }
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: pointCount, curve: 0, surface: 0 },
    objects,
  }
}

/** 两点 + 一条直线 + 一个矩形面：用于验证「移动点」只认点对象。 */
function makeMixedDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 4, curve: 1, surface: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 4, 0] },
      { kind: 'point', id: 'pt-4', point: [3, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ],
  }
}

function makeState(overrides = {}) {
  return {
    document: makeDocument(0),
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: null,
    loaded: true,
    busy: false,
    status: 'ready',
    lastError: null,
    objectCount: 0,
    ...overrides,
  }
}

function makeActions(calls, overrides = {}) {
  const action = (name, result = { ok: true }) => async () => {
    calls.push(name)
    return result
  }
  return {
    pointDialog: action('pointDialog'),
    startLine: action('startLine'),
    startPolyline: action('startPolyline'),
    startSurface: action('startSurface'),
    startCircle: action('startCircle'),
    startArc: action('startArc'),
    startEllipse: action('startEllipse'),
    startSpline: action('startSpline'),
    movePoint: action('movePoint'),
    deleteSelected: action('deleteSelected'),
    undo: action('undo'),
    redo: action('redo'),
    save: action('save'),
    open: action('open'),
    newDocument: action('newDocument'),
    ...overrides,
  }
}

function harness(overrides = {}) {
  const notified = []
  const refreshed = []
  const calls = []
  let state = makeState(overrides)
  const actions = makeActions(calls, overrides.actions)
  const commands = createGeoCommands({
    getState: () => state,
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions,
  })
  return {
    commands,
    calls,
    notified,
    refreshed,
    setState: (next) => {
      state = { ...state, ...next }
    },
    byId: (id) => commands.find((command) => command.id === id),
  }
}

test('命令表：建模页「几何」组，十五个命令的 id/标题/顺序固定', () => {
  const { commands } = harness()
  assert.deepEqual(
    commands.map((command) => [
      command.id,
      command.title,
      command.tab,
      command.group,
      command.groupLabel,
    ]),
    [
      ['cad3d.geo.point', '点…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.line', '直线', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.polyline', '多段线', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.circle', '圆…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.arc', '弧', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.ellipse', '椭圆…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.spline', '样条', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.surface', '矩形面', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.move', '移动点…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.delete', '删除', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.undo', '撤销', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.redo', '重做', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.save', '保存', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.open', '打开', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.new', '新建', 'model', 'cad3d-geo', '几何'],
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.order),
    [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150],
  )
  assert.ok(
    commands.every((command) => typeof command.icon === 'string' && command.icon.includes('<svg')),
  )
})

test('未加载：所有命令禁用，原因可读', () => {
  const { commands } = harness({ loaded: false, document: null, status: 'idle' })
  for (const command of commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /尚未加载/, command.id)
  }
})

test('加载失败时：禁用原因为服务端/网络原文', () => {
  const { commands } = harness({
    loaded: false,
    document: null,
    status: 'error',
    lastError: '几何服务暂时不可用（HTTP 503）。',
  })
  assert.match(commands[0].disabledReason(), /HTTP 503/)
})

test('忙时禁用所有几何命令，原因「正在执行几何操作」', () => {
  const { commands } = harness({ busy: true })
  for (const command of commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /正在执行几何操作/, command.id)
  }
})

test('点数为 0：只能建点/保存/打开/新建；曲线/面/移动/删除/撤销/重做禁用', () => {
  const { byId } = harness()
  assert.equal(byId('cad3d.geo.point').enabled(), true)
  assert.equal(byId('cad3d.geo.save').enabled(), true)
  assert.equal(byId('cad3d.geo.open').enabled(), true)
  assert.equal(byId('cad3d.geo.new').enabled(), true)

  for (const [id, reason] of [
    ['cad3d.geo.line', /2 个点/],
    ['cad3d.geo.polyline', /2 个点/],
    ['cad3d.geo.circle', /1 个点/],
    ['cad3d.geo.arc', /3 个点/],
    ['cad3d.geo.ellipse', /1 个点/],
    ['cad3d.geo.spline', /2 个点/],
    ['cad3d.geo.surface', /3 个点/],
  ]) {
    assert.equal(byId(id).enabled(), false, id)
    assert.match(byId(id).disabledReason(), reason, id)
  }
  assert.equal(byId('cad3d.geo.move').enabled(), false)
  assert.match(byId('cad3d.geo.move').disabledReason(), /先选中一个点对象/)
  assert.equal(byId('cad3d.geo.delete').enabled(), false)
  assert.match(byId('cad3d.geo.delete').disabledReason(), /先选择一个几何对象/)
  assert.equal(byId('cad3d.geo.undo').enabled(), false)
  assert.match(byId('cad3d.geo.undo').disabledReason(), /没有可撤销/)
  assert.equal(byId('cad3d.geo.redo').enabled(), false)
  assert.match(byId('cad3d.geo.redo').disabledReason(), /没有可重做/)
})

test('点数门槛：1 点可圆/椭圆，2 点可线/多段线/样条，3 点才可弧/矩形面', () => {
  const onePoint = makeDocument(1)
  const { byId, setState } = harness({ document: onePoint, objectCount: 1 })
  assert.equal(geoPointCount(makeState({ document: onePoint })), 1)
  assert.equal(byId('cad3d.geo.circle').enabled(), true)
  assert.equal(byId('cad3d.geo.ellipse').enabled(), true)
  assert.equal(byId('cad3d.geo.line').enabled(), false)
  assert.equal(byId('cad3d.geo.spline').enabled(), false)
  assert.equal(byId('cad3d.geo.arc').enabled(), false)

  setState({ document: makeDocument(2), objectCount: 2 })
  assert.equal(byId('cad3d.geo.line').enabled(), true)
  assert.equal(byId('cad3d.geo.polyline').enabled(), true)
  assert.equal(byId('cad3d.geo.spline').enabled(), true)
  assert.equal(byId('cad3d.geo.arc').enabled(), false)
  assert.match(byId('cad3d.geo.arc').disabledReason(), /3 个点/)

  setState({ document: makeDocument(3), objectCount: 3 })
  assert.equal(byId('cad3d.geo.arc').enabled(), true)
  assert.equal(byId('cad3d.geo.surface').enabled(), true)
})

test('移动点：只有选中点对象才启用；选线/面禁用', () => {
  const document = makeMixedDocument()
  const { byId, setState } = harness({ document, objectCount: document.objects.length })
  const move = byId('cad3d.geo.move')

  assert.equal(selectedObject(makeState({ document })), undefined)
  setState({ selectedId: 'cv-1' })
  assert.equal(selectedObject(makeState({ document, selectedId: 'cv-1' })).kind, 'line')
  assert.equal(move.enabled(), false)
  assert.match(move.disabledReason(), /先选中一个点对象/)

  setState({ selectedId: 'sf-1' })
  assert.equal(move.enabled(), false)

  setState({ selectedId: 'pt-2' })
  assert.equal(move.enabled(), true)
  assert.equal(move.disabledReason(), '')
})

test('选择与历史：决定删除/撤销/重做是否可用', () => {
  const { byId, setState } = harness({
    history: { canUndo: true, canRedo: true, depth: 2 },
  })
  assert.equal(byId('cad3d.geo.undo').enabled(), true)
  assert.equal(byId('cad3d.geo.redo').enabled(), true)
  assert.equal(byId('cad3d.geo.delete').enabled(), false)

  setState({ selectedId: 'pt-1', objectCount: 1 })
  assert.equal(byId('cad3d.geo.delete').enabled(), true)
  assert.equal(byId('cad3d.geo.delete').disabledReason(), '')
})

test('run：失败把服务端原文交给 notify，并刷新功能区', async () => {
  const notified = []
  const refreshed = []
  const calls = []
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(2), objectCount: 2 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: makeActions(calls, {
      pointDialog: async () => ({ ok: false, message: '点坐标必须是有限数' }),
    }),
  })
  const point = commands.find((command) => command.id === 'cad3d.geo.point')
  await point.run()
  assert.deepEqual(notified, [{ message: '点坐标必须是有限数', kind: 'error' }])
  assert.equal(refreshed.length, 1)
})

test('run：成功不弹错误；抛异常时也给出原文并刷新', async () => {
  const notified = []
  const refreshed = []
  const calls = []
  let shouldThrow = false
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(3), objectCount: 3 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: makeActions(calls, {
      startLine: () =>
        shouldThrow
          ? (() => {
              throw new Error('渲染器未就绪')
            })()
          : { ok: true },
    }),
  })
  await commands.find((command) => command.id === 'cad3d.geo.point').run()
  assert.deepEqual(notified, [])
  assert.equal(refreshed.length, 1)

  shouldThrow = true
  await commands.find((command) => command.id === 'cad3d.geo.line').run()
  assert.deepEqual(notified, [{ message: '渲染器未就绪', kind: 'error' }])
  assert.equal(refreshed.length, 2)
})

test('拾取控制器：点数不足直接拒绝，不进入拾取模式', () => {
  const state = makeState({ document: makeDocument(1), objectCount: 1 })
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      create: async () => ({ ok: true }),
      getSelectedId: () => null,
    },
    notify: () => {},
  })
  const result = controller.startLine()
  assert.equal(result.ok, false)
  assert.match(result.message, /至少需要 2 个点对象/)
  assert.equal(controller.isActive(), false)
  const arc = controller.startArc()
  assert.equal(arc.ok, false)
  assert.match(arc.message, /至少需要 3 个点对象/)
  const spline = controller.startSpline()
  assert.equal(spline.ok, false)
  assert.match(spline.message, /至少需要 2 个点对象/)
  const circle = controller.startCircle()
  assert.equal(circle.ok, true)
  assert.equal(controller.getMode(), 'circle')
  controller.dispose()
})

test('拾取控制器：选择同步与多段线结束规则', async () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const created = []
  let selected = null
  const session = {
    getState: () => state,
    select: (id) => {
      selected = id
      return id
    },
    getSelectedId: () => selected,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-1' }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  // 不在拾取模式：点击交给选择，空白清空。
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(selected, 'pt-1')
  controller.handlePick(null)
  assert.equal(selected, null)

  const started = controller.startPolyline()
  assert.equal(started.ok, true)
  assert.equal(controller.getMode(), 'polyline')
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  // 双击的第二次点击落在同一个末点：静默忽略，不产生重复点。
  const duplicate = controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.equal(duplicate.duplicate, true)
  const ended = await controller.handleDoubleClick()
  assert.equal(ended.ok, true)
  assert.deepEqual(created[0], { kind: 'polyline', points: ['pt-1', 'pt-2'], closed: false })
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：直线/弧达到点数直接创建，payload 字段与契约一致', async () => {
  const state = makeState({ document: makeDocument(4), objectCount: 4 })
  const created = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: `cv-${created.length}` }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  controller.startLine()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  await controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.deepEqual(created[0], { kind: 'line', start: 'pt-1', end: 'pt-2' })

  const arcStarted = controller.startArc()
  assert.equal(arcStarted.ok, true)
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  const arcDone = await controller.handlePick({ id: 'pt-3', kind: 'point' })
  assert.equal(arcDone.ok, true)
  assert.deepEqual(created[1], { kind: 'arc', start: 'pt-1', through: 'pt-2', end: 'pt-3' })
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：圆/椭圆拾取中心后打开对话框，拾取器本身不发创建请求', async () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const created = []
  const opened = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-9' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: () => {},
    dialogs: {
      circle: (centerId) => {
        opened.push(['circle', centerId])
        return { ok: true, opened: true }
      },
      ellipse: (centerId) => {
        opened.push(['ellipse', centerId])
        return { ok: true, opened: true }
      },
    },
  })

  const circle = controller.startCircle()
  assert.equal(circle.ok, true)
  assert.equal(controller.getMode(), 'circle')
  const circleResult = await controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.equal(circleResult.ok, true)
  assert.deepEqual(opened[0], ['circle', 'pt-2'])
  assert.equal(controller.isActive(), false, '打开对话框前结束拾取模式')
  assert.deepEqual(created, [], '创建请求由对话框发，控制器不重复发')

  controller.startEllipse()
  await controller.handlePick({ id: 'pt-3', kind: 'point' })
  assert.deepEqual(opened[1], ['ellipse', 'pt-3'])
  controller.dispose()
})

test('拾取控制器：圆对话框打不开时给出错误原文并退出拾取', async () => {
  const state = makeState({ document: makeDocument(1), objectCount: 1 })
  const messages = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      getSelectedId: () => null,
      create: async () => ({ ok: true }),
    },
    notify: (message) => messages.push(message),
    dialogs: {
      circle: () => ({ ok: false, message: '当前宿主没有对话框能力（openDialog），无法创建圆。' }),
    },
  })
  controller.startCircle()
  const result = await controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(result.ok, false)
  assert.match(result.message, /openDialog/)
  assert.ok(messages.some((message) => message.includes('openDialog')))
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：样条连续拾取，Enter/双击结束（≥2 点），Esc 取消', async () => {
  const state = makeState({ document: makeDocument(4), objectCount: 4 })
  const created = []
  const messages = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-1' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: (message) => messages.push(message),
  })

  assert.equal(controller.startSpline().ok, true)
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  // 双击结束：第二次点击落在同一个末点，静默忽略。
  assert.equal(controller.handlePick({ id: 'pt-3', kind: 'point' }).duplicate, true)
  const ended = await controller.handleDoubleClick()
  assert.equal(ended.ok, true)
  assert.deepEqual(created[0], {
    kind: 'spline',
    fitPoints: ['pt-1', 'pt-2', 'pt-3'],
    closed: false,
  })
  assert.equal(controller.isActive(), false)

  // 少于 2 点时结束被拒绝，不产生对象。
  controller.startSpline()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  const short = await controller.endSpline()
  assert.equal(short.ok, false)
  assert.match(short.message, /至少需要 2 个点/)
  assert.ok(messages.some((message) => message.includes('样条至少需要 2 个点')))
  assert.equal(created.length, 1)
  controller.cancel()
  controller.dispose()
})

test('拾取控制器：只接受点对象，Esc 取消不提交', () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const messages = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      create: async () => {
        throw new Error('不应提交')
      },
      getSelectedId: () => null,
    },
    notify: (message) => messages.push(message),
  })
  controller.startLine()
  const rejected = controller.handlePick({ id: 'cv-1', kind: 'line' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /请点选点对象/)
  assert.equal(controller.getPicked().length, 0)
  controller.cancel()
  assert.equal(controller.isActive(), false)
  assert.ok(messages.some((message) => message.includes('已取消')))
  controller.dispose()
})
