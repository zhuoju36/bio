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
    variant: [],
  }
  let state = {
    active: false,
    commandId: null,
    mode: null,
    stage: 'idle',
    variant: null,
    points: [],
    cursor: null,
    closed: false,
    error: null,
    saving: false,
    direction: null,
  }
  let callbacks = null
  let pointer = null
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
    setPointer: (point) => {
      pointer = point
    },
    pointerPoint: () => pointer,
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
    axisDrawSetVariant(variant) {
      calls.variant.push(variant)
      state = { ...state, variant }
      return { ok: true, message: `已切换为${variant}` }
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

test('commands()：11 条命令（含 AXIMP / REFIMP / REFMGR 与三条变换）的 id/别名/步骤/选项来自同一张表', () => {
  const provider = createStructCommandProvider({ viewportOf: () => null })
  const commands = provider.commands()
  assert.equal(provider.id, STRUCT_COMMAND_PROVIDER_ID)
  assert.equal(provider.label, '结构')
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'AX',
      'AXP',
      'AXA',
      'AXD',
      'AXLS',
      'AXIMP',
      'AXMOVE',
      'AXROTATE',
      'AXMIRROR',
      'REFIMP',
      'REFMGR',
    ],
  )
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.deepEqual(byId.get('AX').aliases, ['axis'])
  assert.deepEqual(byId.get('AXD').aliases, ['axdelete'])
  assert.deepEqual(byId.get('AXIMP').aliases, ['aximport'])
  assert.deepEqual(byId.get('REFIMP').aliases, ['refimp', 'refimport'])
  assert.deepEqual(byId.get('REFMGR').aliases, ['refmgr', 'refmanager'])
  assert.deepEqual(byId.get('AXMOVE').aliases, ['axmove', 'move'])
  assert.deepEqual(byId.get('AXROTATE').aliases, ['axrotate', 'rotate', 'rot'])
  assert.deepEqual(byId.get('AXMIRROR').aliases, ['axmirror', 'mirror', 'mir'])
  assert.deepEqual(byId.get('AX').meta.steps, ['指定起点', '指定终点'])
  assert.deepEqual(byId.get('AXP').meta.options, ['闭合', '放弃上一点'])
  assert.deepEqual(byId.get('AXA').meta.options, ['三点弧（3P）', '放弃'])
  assert.deepEqual(byId.get('AXD').meta.options, ['全部'])
  assert.equal(byId.get('AXMOVE').meta.kind, 'axes-transform')
  assert.equal(byId.get('AXROTATE').meta.transform, 'rotate')
  assert.equal(byId.get('AXMIRROR').meta.transform, 'mirror')
  assert.equal(byId.get('REFIMP').meta.kind, 'reference-import')
  assert.equal(byId.get('REFMGR').meta.kind, 'reference-manager')
  assert.equal(provider.dock.layout, 'split')
  assert.equal(provider.dock.tab.title, '命令')
  assert.equal(provider.dock.tab.order, 10)
  assert.equal(provider.dock.tab.icon, '>')
  assert.equal(provider.dock.rootClassName, 'bio-cmd-dock')
  assert.equal(provider.dock.classNames.side, 'bio-cmd-dock-side')
  assert.equal(provider.dock.initialPrompt().chips.length > 0, true)
  assert.match(provider.dock.placeholder, /AXMOVE/)
})

test('REFIMP / REFMGR：只打开注入的参照对话框，不写文档；未注入时报可读错误', async () => {
  const opened = []
  const provider = createStructCommandProvider({
    viewportOf: () => null,
    openReferenceImport: () => {
      opened.push('import')
      return {}
    },
    openReferenceManager: () => {
      opened.push('manager')
      return {}
    },
  })
  const imported = await provider.execute({ text: 'REFIMP' })
  assert.equal(imported.ok, true)
  assert.equal(imported.executed, true)
  assert.equal(imported.data.commandId, 'REFIMP')
  assert.match(imported.output, /导入参照/u)
  const managed = await provider.execute({ text: 'refmanager' })
  assert.equal(managed.ok, true)
  assert.equal(managed.data.commandId, 'REFMGR')
  assert.match(managed.output, /参照管理/u)
  assert.deepEqual(opened, ['import', 'manager'])

  const missing = createStructCommandProvider({ viewportOf: () => null })
  const failed = await missing.execute({ text: 'REFIMP' })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /没有注入对话框能力/u)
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

test('AXD：多选确认只发 1 次批量 DELETE，body 含全部 id（一条 undo）', async () => {
  const viewport = createFakeViewport()
  const { fetchImpl, requests } = createFakeFetch((url, init) => {
    assert.equal(url, '/api/struct/axes')
    assert.equal(init.method, 'DELETE')
    const body = JSON.parse(init.body)
    assert.deepEqual(body.ids, [3, 4])
    return { json: { ok: true, removedIds: [3, 4], remaining: 0, nextAxisId: 5, issues: [] } }
  })
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [3, 4],
    fetchImpl,
    refresh: async () => {},
  })
  const started = await provider.execute({ text: 'AXD', commandId: 'AXD' })
  assert.equal(started.ok, true)
  assert.match(viewport.promptCalls.at(-1).message, /将删除 2 条轴线/)

  const confirmed = await provider.execute({ text: '', commandId: 'repeat' })
  assert.equal(confirmed.ok, true)
  assert.equal(requests.length, 1, '多选只发一次请求，不是 N 次单条 DELETE')
  assert.equal(requests[0].method, 'DELETE')
  assert.deepEqual(JSON.parse(requests[0].body).ids, [3, 4])
  assert.match(confirmed.output, /已删除 2 条轴线/)
})

test('AXD：单选仍走单条 DELETE /api/struct/axes/:id', async () => {
  const viewport = createFakeViewport()
  const { fetchImpl, requests } = createFakeFetch((url, init) => {
    assert.equal(url, '/api/struct/axes/3')
    assert.equal(init.method, 'DELETE')
    return { json: { ok: true, removedId: 3, axes: [], nextAxisId: 4, issues: [] } }
  })
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [3],
    fetchImpl,
    refresh: async () => {},
  })
  await provider.execute({ text: 'AXD', commandId: 'AXD' })
  const confirmed = await provider.execute({ text: '', commandId: 'repeat' })
  assert.equal(confirmed.ok, true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/axes/3')
  assert.match(confirmed.output, /已删除轴线 #3/)
})

test('AXD：批量失败零写入，提示服务端原文（不做部分成功）', async () => {
  const viewport = createFakeViewport()
  let calls = 0
  const { fetchImpl, requests } = createFakeFetch(() => {
    calls += 1
    return {
      ok: false,
      status: 404,
      json: {
        ok: false,
        issues: [{ code: 'axis-not-found', message: '轴线 id 99 不在当前文档中', field: 'ids', severity: 'error' }],
      },
    }
  })
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [3, 99],
    fetchImpl,
  })
  await provider.execute({ text: 'AXD', commandId: 'AXD' })
  const failed = await provider.execute({ text: '', commandId: 'repeat' })
  assert.equal(failed.ok, false)
  assert.equal(calls, 1, '只发一次请求（全有或全无）')
  assert.deepEqual(JSON.parse(requests[0].body).ids, [3, 99])
  assert.match(failed.message, /轴线 id 99 不在当前文档中/)
  const error = viewport.promptCalls.filter((call) => call.kind === 'error').at(-1)
  assert.match(error.message, /axis-not-found|99/)
})

test('AXD：没有选择时「全部」先列后一次批量删', async () => {
  const viewport = createFakeViewport()
  const { fetchImpl, requests } = createFakeFetch((url) => {
    if (url === '/api/struct/axes') {
      return { json: { ok: true, axes: [{ id: 1 }, { id: 2 }], nextAxisId: 3, issues: [] } }
    }
    assert.equal(url, '/api/struct/axes')
    return { json: { ok: true, removedIds: [1, 2], remaining: 0, nextAxisId: 3, issues: [] } }
  })
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => [],
    fetchImpl,
  })
  await provider.execute({ text: 'AXD', commandId: 'AXD' })
  assert.match(viewport.promptCalls.at(-1).message, /没有选中轴线/)
  const result = await provider.execute({ text: '全部', commandId: '全部' })
  assert.equal(result.ok, true)
  // 先 GET 列轴线，再 1 次批量 DELETE。
  assert.equal(requests.length, 2)
  assert.deepEqual(JSON.parse(requests[1].body).ids, [1, 2])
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

/* ─────────────────────── AXA 三点弧选项 ─────────────────────── */

test('AXA：绘制态输入 3P / 三点弧 → 切换三点弧变体（chips 同一条入口）', async () => {
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({ viewportOf: () => viewport })
  const started = await provider.execute({ text: 'AXA', commandId: 'AXA' })
  assert.equal(started.ok, true)
  assert.deepEqual(viewport.calls.begin, ['AXA'])

  const switched = await provider.execute({ text: '3P', commandId: '3P' })
  assert.equal(switched.ok, true)
  assert.deepEqual(viewport.calls.variant, ['three-point'])

  await provider.execute({ text: '三点弧', commandId: '三点弧' })
  assert.deepEqual(viewport.calls.variant, ['three-point', 'three-point'])

  // 三点弧只属于 AXA：其它轴线命令给出可操作原因。
  viewport.callbacks().onClose('cancelled')
  await provider.execute({ text: 'AXP', commandId: 'AXP' })
  const wrong = await provider.execute({ text: '3P', commandId: '3P' })
  assert.equal(wrong.ok, false)
  assert.match(wrong.message, /三点弧.*AXA/)
})

/* ─────────────────────── 变换命令 ─────────────────────── */

const TRANSFORM_AXES = [
  { id: 1, name: 'A1', curve: { kind: 'line', start: [0, 0, 0], end: [3, 0, 0] } },
  {
    id: 2,
    name: 'A2',
    curve: {
      kind: 'arc',
      center: [1, 1, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
      radius: 2,
      startAngle: 0,
      endAngle: Math.PI / 2,
    },
  },
]

function createTransformHarness(selection, axes = TRANSFORM_AXES) {
  const patches = []
  const { fetchImpl, requests } = createFakeFetch((url, init) => {
    if (init.method === 'GET') {
      return { json: { ok: true, axes: structuredClone(axes), nextAxisId: 3, issues: [] } }
    }
    assert.equal(url, '/api/struct/axes')
    const body = JSON.parse(init.body)
    patches.push(body)
    return { json: { ok: true, axes: body.updates.map((update) => ({ id: update.id, curve: update.patch.curve })), issues: [] } }
  })
  const viewport = createFakeViewport()
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    selectionOf: () => selection,
    fetchImpl,
    refresh: async () => {},
  })
  return { provider, viewport, patches, requests }
}

test('AXMOVE：基点 → 第二点，一次批量 PATCH = 一条 undo，结束提示「已移动 N 条轴线」', async () => {
  const { provider, patches, requests } = createTransformHarness([1, 2])
  const started = await provider.execute({ text: 'AXMOVE', commandId: 'AXMOVE' })
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.deepEqual(started.data.ids, [1, 2])
  await provider.execute({ text: '0,0', commandId: '0,0' })
  const moved = await provider.execute({ text: '3,4', commandId: '3,4' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  assert.match(moved.output, /已移动 2 条轴线/)
  // GET 一次 + PATCH 一次（不是每根轴线各一次 PATCH）。
  assert.equal(requests.filter((request) => request.method === 'PATCH').length, 1)
  assert.equal(patches.length, 1)
  assert.deepEqual(patches[0].updates.map((update) => update.id), [1, 2])
  const line = patches[0].updates[0].patch.curve
  assert.deepEqual(line.start, [3, 4, 0])
  assert.deepEqual(line.end, [6, 4, 0])
  const arc = patches[0].updates[1].patch.curve
  assert.deepEqual(arc.center, [4, 5, 0])
})

test('AXROTATE：基点 → 90°（度），绕 Z 逆时针；一次批量 PATCH', async () => {
  const { provider, patches } = createTransformHarness([1])
  await provider.execute({ text: 'AXROTATE', commandId: 'AXROTATE' })
  await provider.execute({ text: '0,0', commandId: '0,0' })
  const rotated = await provider.execute({ text: '90', commandId: '90' })
  assert.equal(rotated.ok, true, JSON.stringify(rotated))
  assert.match(rotated.output, /已旋转 1 条轴线/)
  assert.equal(patches.length, 1)
  const curve = patches[0].updates[0].patch.curve
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`)
  close(curve.start[0], 0)
  close(curve.start[1], 0)
  close(curve.end[0], 0)
  close(curve.end[1], 3)
})

test('AXROTATE：点方向输入（0,1）等价 90°；方向点与基点重合 / 0° 给出原因', async () => {
  const { provider, patches } = createTransformHarness([1])
  await provider.execute({ text: 'AXROTATE', commandId: 'AXROTATE' })
  await provider.execute({ text: '0,0', commandId: '0,0' })

  const zero = await provider.execute({ text: '0', commandId: '0' })
  assert.equal(zero.ok, false, '0° 不占撤销步')
  assert.match(zero.message, /0°|360°/)
  const same = await provider.execute({ text: '0,0', commandId: '0,0' })
  assert.equal(same.ok, false)
  assert.match(same.message, /重合/)
  assert.equal(patches.length, 0)

  const rotated = await provider.execute({ text: '0,1', commandId: '0,1' })
  assert.equal(rotated.ok, true, JSON.stringify(rotated))
  assert.equal(patches.length, 1)
  assert.ok(Math.abs(patches[0].updates[0].patch.curve.end[0]) < 1e-9)
  assert.ok(Math.abs(patches[0].updates[0].patch.curve.end[1] - 3) < 1e-9)
})

test('AXMIRROR：镜像线 X 轴 → y 取反（Z 保持），一次批量 PATCH', async () => {
  const { provider, patches } = createTransformHarness([1])
  await provider.execute({ text: 'AXMIRROR', commandId: 'AXMIRROR' })
  await provider.execute({ text: '0,0', commandId: '0,0' })
  const mirrored = await provider.execute({ text: '1,0', commandId: '1,0' })
  assert.equal(mirrored.ok, true, JSON.stringify(mirrored))
  assert.match(mirrored.output, /已镜像 1 条轴线/)
  const curve = patches[0].updates[0].patch.curve
  assert.deepEqual(curve.start, [0, 0, 0])
  assert.deepEqual(curve.end, [3, 0, 0])
  // 沿 X 轴镜像：一条沿 X 轴的线不动；换一条斜线验证 y 取反。
  const { provider: slopeProvider, patches: slopePatches } = createTransformHarness([1], [
    { id: 1, curve: { kind: 'line', start: [1, 2, 0], end: [4, 2, 0] } },
  ])
  await slopeProvider.execute({ text: 'AXMIRROR', commandId: 'AXMIRROR' })
  await slopeProvider.execute({ text: '0,0', commandId: '0,0' })
  await slopeProvider.execute({ text: '1,0', commandId: '1,0' })
  assert.deepEqual(slopePatches[0].updates[0].patch.curve.start, [1, -2, 0])
  assert.deepEqual(slopePatches[0].updates[0].patch.curve.end, [4, -2, 0])
})

test('变换命令：无选择 → 「先选择轴线」并结束；选中 id 已不存在也拒绝', async () => {
  const blank = createTransformHarness([])
  const noSelection = await blank.provider.execute({ text: 'AXMOVE', commandId: 'AXMOVE' })
  assert.equal(noSelection.ok, false)
  assert.match(noSelection.message, /先选择轴线/)
  assert.equal(blank.requests.length, 0, '没有选择时不读也不写')

  const stale = createTransformHarness([1, 99])
  const missing = await stale.provider.execute({ text: 'AXMOVE', commandId: 'AXMOVE' })
  assert.equal(missing.ok, false)
  assert.match(missing.message, /#99/)
})

test('AXMOVE：直接距离用鼠标方向解析（先 move 指针再输入纯数字）', async () => {
  const { provider, viewport, patches } = createTransformHarness([1])
  await provider.execute({ text: 'AXMOVE', commandId: 'AXMOVE' })
  await provider.execute({ text: '0,0', commandId: '0,0' })
  viewport.setPointer([1, 0, 0])
  const moved = await provider.execute({ text: '5', commandId: '5' })
  assert.equal(moved.ok, true, JSON.stringify(moved))
  assert.deepEqual(patches[0].updates[0].patch.curve.start, [5, 0, 0])
})

test('变换命令：Esc 取消、空输入不写入', async () => {
  const { provider, patches, viewport } = createTransformHarness([1])
  await provider.execute({ text: 'AXMOVE', commandId: 'AXMOVE' })
  const empty = await provider.execute({ text: '', commandId: '' })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /基点/)
  const cancelled = provider.cancel()
  assert.equal(cancelled.ok, true)
  assert.match(cancelled.message, /已取消轴线变换/)
  const after = await provider.execute({ text: '1,1', commandId: '1,1' })
  assert.equal(after.ok, false, '取消后不再处于变换会话')
  assert.equal(patches.length, 0)
  assert.equal(viewport.calls.begin.length, 0)
})
