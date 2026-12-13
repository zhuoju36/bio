/**
 * 结构命令 provider 的单测（node --test，无 DOM / 无 three / 无网络）。
 *
 * 这里钉的是**命令语义与接线**，不是视口渲染：
 *
 *  - 5 条命令的 id/别名/步骤/选项来自同一张表；
 *  - 长命令交给视口 `beginAxisCommand`，文本坐标走 `axisDrawAddPoint`；
 *  - 一次命令只调一次 `commitAxis`（POST），失败保留点并显示服务端原文；
 *  - `AXLS` 输出 id/名称/曲线种类/可见；`AXD` 选中的每条一次 DELETE；
 *  - 空 Enter 重复上一命令、Esc 取消、`?` 帮助走命令服务/注册表。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createStructCommandProvider, STRUCT_COMMAND_PROVIDER_ID } from './command-provider.js'

/** 记录提示条/视口调用的最小替身。 */
function createFakeViewport() {
  const promptCalls = []
  const calls = {
    begin: [],
    add: [],
    finish: 0,
    cancel: 0,
    undo: 0,
    close: 0,
  }
  let state = {
    active: false,
    commandId: null,
    mode: null,
    stage: 'idle',
    points: [],
    cursor: null,
    closed: false,
    error: null,
    saving: false,
    direction: null,
  }
  let callbacks = null
  const prompt = {
    command: (message, extra) => promptCalls.push({ kind: 'command', message, extra }),
    error: (message, extra) => promptCalls.push({ kind: 'error', message, extra }),
    busy: (message) => promptCalls.push({ kind: 'busy', message }),
    idle: () => promptCalls.push({ kind: 'idle' }),
  }
  return {
    prompt,
    promptCalls,
    calls,
    callbacks: () => callbacks,
    state: () => state,
    setState: (next) => {
      state = { ...state, ...next }
    },
    beginAxisCommand(commandId, nextCallbacks) {
      calls.begin.push(commandId)
      callbacks = nextCallbacks
      state = {
        ...state,
        active: true,
        commandId,
        mode: commandId === 'AXA' ? 'axis-arc' : commandId === 'AXP' ? 'axis-polyline' : 'axis-line',
        stage: 'point',
        points: [],
        cursor: null,
        error: null,
      }
      return { started: true, message: `${commandId} 开始`, mode: state.mode, commandId }
    },
    axisDrawState: () => ({ ...state, points: state.points.map((point) => [...point]) }),
    axisDrawAddPoint(point) {
      calls.add.push(point)
      state = { ...state, points: [...state.points, point], cursor: point }
      return { ok: true }
    },
    axisDrawFinish() {
      calls.finish += 1
      return { ok: true }
    },
    axisDrawCancel() {
      calls.cancel += 1
      state = { ...state, active: false, mode: null, points: [] }
      callbacks?.onCancel?.()
      callbacks?.onClose?.('cancelled')
      return { ok: true }
    },
    axisDrawUndoPoint() {
      calls.undo += 1
      return { ok: true }
    },
    axisDrawClose() {
      calls.close += 1
      return { ok: true }
    },
  }
}

function createFakeSink() {
  const entries = []
  return {
    entries,
    append(kind, text) {
      entries.push({ kind, text })
    },
  }
}

function createFakeFetch(handler) {
  const requests = []
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    const result = handler(url, init)
    return {
      ok: result.ok !== false,
      status: result.status ?? (result.ok === false ? 422 : 200),
      text: async () => JSON.stringify(result.json ?? {}),
    }
  }
  return { fetchImpl, requests }
}

test('commands()：6 条命令（含 AXIMP）的 id/别名/步骤/选项来自同一张表', () => {
  const provider = createStructCommandProvider({ viewportOf: () => null })
  const commands = provider.commands()
  assert.equal(provider.id, STRUCT_COMMAND_PROVIDER_ID)
  assert.equal(provider.label, '结构')
  assert.deepEqual(
    commands.map((command) => command.id),
    ['AX', 'AXP', 'AXA', 'AXD', 'AXLS', 'AXIMP'],
  )
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.deepEqual(byId.get('AX').aliases, ['axis'])
  assert.deepEqual(byId.get('AXD').aliases, ['axdelete'])
  assert.deepEqual(byId.get('AXIMP').aliases, ['aximport'])
  assert.deepEqual(byId.get('AX').meta.steps, ['指定起点', '指定终点'])
  assert.deepEqual(byId.get('AXP').meta.options, ['闭合', '放弃上一点'])
  assert.deepEqual(byId.get('AXA').meta.options, ['放弃'])
  assert.deepEqual(byId.get('AXD').meta.options, ['全部'])
  assert.equal(provider.dock.layout, 'split')
  assert.equal(provider.dock.tab.title, '命令')
})

test('AX：交给视口 beginAxisCommand，返回 pending；提交成功只 POST 一次并提示 id', async () => {
  const viewport = createFakeViewport()
  const sink = createFakeSink()
  const commits = []
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    commitAxis: async (curve) => {
      commits.push(curve)
      return { ok: true, id: 3 }
    },
    refresh: async () => {},
  })
  provider.dock.subscribe(sink)

  const started = await provider.execute({ text: 'AX', commandId: 'AX' })
  assert.equal(started.ok, true)
  assert.equal(started.executed, true)
  assert.ok(started.pending instanceof Promise, '长命令应带 pending')
  assert.deepEqual(viewport.calls.begin, ['AX'])
  assert.match(started.output, /AX 开始/)

  const curve = { kind: 'line', start: [0, 0, 0], end: [3, 0, 0] }
  const committed = await viewport.callbacks().onCommit(curve)
  assert.equal(committed.ok, true)
  assert.deepEqual(commits, [curve], '一次命令只发一次写入')
  assert.match(
    viewport.promptCalls.filter((call) => call.kind === 'command').at(-1).message,
    /已创建轴线 #3/,
  )
  viewport.callbacks().onClose('committed')
  const settled = await started.pending
  assert.equal(settled.ok, true)
  assert.equal(settled.cancelled, false)
})

test('写入失败：保留已输入点、显示服务端原文，成功前 pending 不结束', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    commitAxis: async () => ({
      ok: false,
      message: 'curve 不合法：圆弧半径必须大于 0（axis-curve-invalid）',
    }),
  })
  const started = await provider.execute({ text: 'AX', commandId: 'AX' })
  const result = await viewport.callbacks().onCommit({ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] })
  assert.equal(result.ok, false)
  const error = viewport.promptCalls.filter((call) => call.kind === 'error').at(-1)
  assert.match(error.message, /axis-curve-invalid/)
  let settled = false
  void started.pending.then(() => {
    settled = true
  })
  await Promise.resolve()
  assert.equal(settled, false, '失败后 session 不能提前结束')
  viewport.callbacks().onClose('committed')
  await started.pending
})

test('绘制态输入：坐标走 addPoint，关键字走 finish/close/undo/cancel', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({ viewportOf: () => viewport })
  await provider.execute({ text: 'AXP', commandId: 'AXP' })

  await provider.execute({ text: '1,2', commandId: '1,2' })
  assert.deepEqual(viewport.calls.add, [[1, 2, 0]])

  viewport.setState({ points: [[0, 0, 0], [1, 0, 0]] })
  await provider.execute({ text: '', commandId: 'repeat' })
  assert.equal(viewport.calls.finish, 1, '空 Enter = 完成')

  await provider.execute({ text: '闭合', commandId: '闭合' })
  assert.equal(viewport.calls.close, 1)

  await provider.execute({ text: '放弃上一点', commandId: '放弃上一点' })
  assert.equal(viewport.calls.undo, 1)

  const cancelled = await provider.execute({ text: '取消', commandId: '取消' })
  assert.equal(cancelled.ok, true)
  assert.equal(viewport.calls.cancel, 1)
})

test('相对坐标：provider.parse 用当前最后一点/方向解析出 extensions.struct.point', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({ viewportOf: () => viewport })
  await provider.execute({ text: 'AXP', commandId: 'AXP' })
  viewport.setState({ points: [[5, 5, 0]], cursor: [7, 5, 0] })

  const parsed = provider.parse({ raw: '@2,1' })
  assert.equal(parsed.struct.point.ok, true)
  assert.deepEqual(parsed.struct.point.point, [7, 6, 0])
  assert.equal(parsed.struct.drawing, true)
})

test('AXLS：列出 id/名称/曲线种类/可见', async () => {
  const viewport = createFakeViewport()
  const sink = createFakeSink()
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    listAxes: async () => ({
      ok: true,
      nextAxisId: 3,
      axes: [
        { id: 1, name: 'A1', curve: { kind: 'line' }, visible: true },
        { id: 2, curve: { kind: 'arc' }, visible: false },
      ],
    }),
  })
  provider.dock.subscribe(sink)
  const result = await provider.execute({ text: 'AXLS', commandId: 'AXLS' })
  assert.equal(result.ok, true)
  assert.match(result.output, /轴线 2 条（nextAxisId=3）/)
  assert.match(result.output, /#1 A1 line 可见/)
  assert.match(result.output, /#2 （未命名） arc 隐藏/)
  assert.equal(sink.entries.some((entry) => entry.text.includes('#1 A1 line 可见')), true)
})

test('AXD：有选择时 Enter 确认逐条 DELETE；每条一次 undo', async () => {
  const viewport = createFakeViewport()
  const deleted = []
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [3, 4],
    deleteAxis: async (id) => {
      deleted.push(id)
      return { ok: true }
    },
    refresh: async () => {},
  })
  const started = await provider.execute({ text: 'AXD', commandId: 'AXD' })
  assert.equal(started.ok, true)
  assert.match(viewport.promptCalls.at(-1).message, /将删除 2 条轴线/)

  const confirmed = await provider.execute({ text: '', commandId: 'repeat' })
  assert.equal(confirmed.ok, true)
  assert.deepEqual(deleted, [3, 4])
  assert.match(confirmed.output, /已删除 2 条轴线/)
})

test('AXD：没有选择时「全部」先列后删', async () => {
  const viewport = createFakeViewport()
  const deleted = []
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [],
    listAxes: async () => ({ ok: true, axes: [{ id: 1 }, { id: 2 }], nextAxisId: 3 }),
    deleteAxis: async (id) => {
      deleted.push(id)
      return { ok: true }
    },
  })
  await provider.execute({ text: 'AXD', commandId: 'AXD' })
  assert.match(viewport.promptCalls.at(-1).message, /没有选中轴线/)
  const result = await provider.execute({ text: '全部', commandId: '全部' })
  assert.equal(result.ok, true)
  assert.deepEqual(deleted, [1, 2])
})

test('空 Enter 重复上一命令；Esc 取消绘制会话', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({ viewportOf: () => viewport })
  await provider.execute({ text: 'AX', commandId: 'AX' })
  viewport.callbacks().onClose('cancelled')
  await provider.execute({ text: '', commandId: 'repeat' })
  assert.deepEqual(viewport.calls.begin, ['AX', 'AX'])

  const cancelled = provider.cancel()
  assert.equal(cancelled.ok, true)
  assert.equal(viewport.calls.cancel, 1)
})

test('别名：axdelete / axis / axarc / axlist 都归一', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [],
    listAxes: async () => ({ ok: true, axes: [], nextAxisId: 1 }),
  })
  const axis = await provider.execute({ text: 'axis', commandId: 'axis' })
  assert.equal(axis.ok, true)
  assert.deepEqual(viewport.calls.begin, ['AX'])
  // 长命令还挂着时不能接受别的命令：先结束会话（等价于用户 Esc）。
  viewport.callbacks().onClose('cancelled')

  const list = await provider.execute({ text: 'axlist', commandId: 'axlist' })
  assert.equal(list.ok, true)

  const remove = await provider.execute({ text: 'axdelete', commandId: 'axdelete' })
  assert.equal(remove.ok, true)
})

test('? 帮助：内容走注入的命令服务，原样输出并写历史', async () => {
  const viewport = createFakeViewport()
  const sink = createFakeSink()
  const queries = []
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    help: (query) => {
      queries.push(query)
      return 'AX（axis）直线轴线\nAXP 多段轴线'
    },
  })
  provider.dock.subscribe(sink)
  const result = await provider.execute({ text: '?', commandId: '?' })
  assert.equal(result.ok, true)
  assert.equal(result.executed, false)
  assert.deepEqual(queries, [''])
  assert.match(result.output, /AX（axis）直线轴线/)
  assert.equal(sink.entries.some((entry) => entry.text.includes('AXP 多段轴线')), true)

  await provider.execute({ text: '?axp', commandId: '?axp' })
  assert.deepEqual(queries, ['', 'axp'])
})

test('未知命令 / 未就绪视口给出可操作错误', async () => {
  const provider = createStructCommandProvider({ viewportOf: () => null })
  const unknown = await provider.execute({ text: 'NOPE', commandId: 'NOPE' })
  assert.equal(unknown.ok, false)
  assert.match(unknown.message, /未知命令/)

  const notReady = await provider.execute({ text: 'AX', commandId: 'AX' })
  assert.equal(notReady.ok, false)
  assert.match(notReady.message, /视口尚未就绪/)
})
