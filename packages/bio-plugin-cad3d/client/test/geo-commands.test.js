/**
 * 几何命令表测试（Node，不加载 DOM / three）。
 *
 * 钉住验收脚本依赖的稳定契约：
 *  - 十个命令的 id / 中文标题 / 页签 / 组 / 顺序；
 *  - 未加载、忙、点数量不足、没有选择、没有历史时的禁用与原因；
 *  - 失败时 `notify` 收到原文，成功不弹错误，无论成败都刷新功能区。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoCommands, createGeoPickController, geoPointCount } from '../geo-commands.js'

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

function harness(overrides = {}) {
  const notified = []
  const refreshed = []
  const calls = []
  let state = makeState(overrides)
  const actions = {
    pointDialog: async () => {
      calls.push('pointDialog')
      return { ok: true }
    },
    startLine: () => {
      calls.push('startLine')
      return { ok: true }
    },
    startPolyline: () => {
      calls.push('startPolyline')
      return { ok: true }
    },
    startSurface: () => {
      calls.push('startSurface')
      return { ok: true }
    },
    deleteSelected: async () => {
      calls.push('deleteSelected')
      return { ok: true }
    },
    undo: async () => {
      calls.push('undo')
      return { ok: true }
    },
    redo: async () => {
      calls.push('redo')
      return { ok: true }
    },
    save: async () => {
      calls.push('save')
      return { ok: true }
    },
    open: async () => {
      calls.push('open')
      return { ok: true }
    },
    newDocument: async () => {
      calls.push('newDocument')
      return { ok: true }
    },
  }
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

test('命令表：建模页「几何」组，十个命令的 id/标题/顺序固定', () => {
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
      ['cad3d.geo.surface', '矩形面', 'model', 'cad3d-geo', '几何'],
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
    [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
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

test('点数为 0：只能建点/保存/打开/新建；线/面/删除/撤销/重做禁用', () => {
  const { byId } = harness()
  assert.equal(byId('cad3d.geo.point').enabled(), true)
  assert.equal(byId('cad3d.geo.save').enabled(), true)
  assert.equal(byId('cad3d.geo.open').enabled(), true)
  assert.equal(byId('cad3d.geo.new').enabled(), true)

  for (const [id, reason] of [
    ['cad3d.geo.line', /2 个点/],
    ['cad3d.geo.polyline', /2 个点/],
    ['cad3d.geo.surface', /3 个点/],
  ]) {
    assert.equal(byId(id).enabled(), false, id)
    assert.match(byId(id).disabledReason(), reason, id)
  }
  assert.equal(byId('cad3d.geo.delete').enabled(), false)
  assert.match(byId('cad3d.geo.delete').disabledReason(), /先选择一个几何对象/)
  assert.equal(byId('cad3d.geo.undo').enabled(), false)
  assert.match(byId('cad3d.geo.undo').disabledReason(), /没有可撤销/)
  assert.equal(byId('cad3d.geo.redo').enabled(), false)
  assert.match(byId('cad3d.geo.redo').disabledReason(), /没有可重做/)
})

test('点数门槛：2 点可建直线/多段线，3 点才可建矩形面', () => {
  const document2 = makeDocument(2)
  const { byId, setState } = harness({ document: document2, objectCount: 2 })
  assert.equal(geoPointCount(makeState({ document: document2 })), 2)
  assert.equal(byId('cad3d.geo.line').enabled(), true)
  assert.equal(byId('cad3d.geo.polyline').enabled(), true)
  assert.equal(byId('cad3d.geo.surface').enabled(), false)
  assert.match(byId('cad3d.geo.surface').disabledReason(), /3 个点/)

  setState({ document: makeDocument(3), objectCount: 3 })
  assert.equal(byId('cad3d.geo.surface').enabled(), true)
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
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(2), objectCount: 2 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: {
      pointDialog: async () => ({ ok: false, message: '点坐标必须是有限数' }),
      startLine: () => ({ ok: true }),
      startPolyline: () => ({ ok: true }),
      startSurface: () => ({ ok: true }),
      deleteSelected: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
      redo: async () => ({ ok: true }),
      save: async () => ({ ok: true }),
      open: async () => ({ ok: true }),
      newDocument: async () => ({ ok: true }),
    },
  })
  const point = commands.find((command) => command.id === 'cad3d.geo.point')
  await point.run()
  assert.deepEqual(notified, [{ message: '点坐标必须是有限数', kind: 'error' }])
  assert.equal(refreshed.length, 1)
})

test('run：成功不弹错误；抛异常时也给出原文并刷新', async () => {
  const notified = []
  const refreshed = []
  let shouldThrow = false
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(3), objectCount: 3 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: {
      pointDialog: async () => ({ ok: true }),
      startLine: () => (shouldThrow ? (() => { throw new Error('渲染器未就绪') })() : { ok: true }),
      startPolyline: () => ({ ok: true }),
      startSurface: () => ({ ok: true }),
      deleteSelected: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
      redo: async () => ({ ok: true }),
      save: async () => ({ ok: true }),
      open: async () => ({ ok: true }),
      newDocument: async () => ({ ok: true }),
    },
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
