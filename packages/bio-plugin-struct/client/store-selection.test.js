/**
 * 多选状态与鼠标 profile 的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住的是**决策点**：
 *
 *  - `selectMany` 的 replace / add / toggle 三种模式与"主选中 = 最后加入"；
 *  - 非法 id（NaN / 0 / 负数 / 小数）被丢弃而不是留在集合里（后面会被拿去
 *    批量删除与高亮，留脏 id 会让计数对不上）；
 *  - `selectionCount()` 与单选 `select()` 的兼容；
 *  - profile 的合法值校验、持久化字段、重复设置不 emit。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SELECT_REQUEST_EVENT,
  SELECTION_CHANGED_EVENT,
  applySelectRequest,
  broadcastSelectionChanged,
  mergeSelectionIds,
  normalizeSelectionIds,
  store,
} from './store.js'

function reset() {
  store.selectedMembers = []
  store.selectedNodes = []
  store.selectedLink = null
  store.selectedSupport = null
  store.selectedAxisIds = []
  store.hiddenAxisIds = new Set()
  store.hiddenJointIds = new Set()
  store.axesGeometry = null
  store.selection = null
  store.selectionRef = null
}

test('select() 单选：写入主选中与集合，selectionCount 为 1', () => {
  reset()
  store.select({ kind: 'member', id: 3 })
  assert.equal(store.selection, 3)
  assert.deepEqual(store.selectionRef, { kind: 'member', id: 3 })
  assert.deepEqual(store.selectedMembers, [3])
  assert.deepEqual(store.selectedNodes, [])
  assert.deepEqual(store.selectionCount(), { members: 1, nodes: 0 })

  store.select(null)
  assert.equal(store.selection, null)
  assert.deepEqual(store.selectionCount(), { members: 0, nodes: 0 })
})

test('select() 兼容数字与结点 kind；未知输入不写坏状态', () => {
  reset()
  store.select(5)
  assert.equal(store.selection, 5)
  store.select({ kind: 'node', id: 7 })
  assert.equal(store.selection, 7)
  assert.deepEqual(store.selectedNodes, [7])
  assert.deepEqual(store.selectionRef, { kind: 'node', id: 7 })

  store.select({ kind: 'member', id: Number.NaN })
  assert.equal(store.selection, 7, '坏 id 不改变已有选择')
  store.select('nope')
  assert.equal(store.selection, 7)
})

test('selectMany：replace / add / toggle 三种模式', () => {
  reset()
  store.selectMany({ members: [1, 2], nodes: [10] }, { mode: 'replace' })
  assert.deepEqual(store.selectedMembers, [1, 2])
  assert.deepEqual(store.selectedNodes, [10])
  assert.equal(store.selection, 2, '主选中 = 最后加入的构件')

  store.selectMany({ members: [2, 3], nodes: [] }, { mode: 'add' })
  assert.deepEqual(store.selectedMembers, [1, 2, 3], 'add 去重并保留旧集合')
  assert.deepEqual(store.selectedNodes, [10], 'add 不清空另一类集合')
  assert.equal(store.selection, 3)

  store.selectMany({ members: [1, 9], nodes: [] }, { mode: 'toggle' })
  assert.deepEqual(store.selectedMembers, [2, 3, 9], 'toggle 移除已选的 1、加入 9')
  assert.equal(store.selection, 9)

  // toggle 一个已选 id 把它移除；主选中回退到剩下的最后一个。
  store.selectMany({ members: [9], nodes: [] }, { mode: 'toggle' })
  assert.deepEqual(store.selectedMembers, [2, 3])
  assert.equal(store.selection, 3)
})

test('selectMany：空集合 + replace 清空；未知模式按 replace', () => {
  reset()
  store.selectMany({ members: [4, 5], nodes: [8] }, { mode: 'replace' })
  store.selectMany({ members: [], nodes: [] }, { mode: 'replace' })
  assert.equal(store.selection, null)
  assert.deepEqual(store.selectionCount(), { members: 0, nodes: 0 })

  store.selectMany({ members: [6], nodes: [] }, { mode: 'explode' })
  assert.deepEqual(store.selectedMembers, [6], '未知模式不把选择弄成不可预期')
})

test('selectMany：非法/越界 id（NaN、0、负数、小数）忽略且去重', () => {
  reset()
  store.selectMany(
    {
      members: [Number.NaN, 0, -3, 1.5, 7, 7, Number.POSITIVE_INFINITY],
      nodes: [2, 2, 0, -1],
    },
    { mode: 'replace' },
  )
  assert.deepEqual(store.selectedMembers, [7])
  assert.deepEqual(store.selectedNodes, [2])
})

test('selectMany：畸形 selection/options 不抛异常', () => {
  reset()
  assert.equal(store.selectMany(null), true)
  assert.deepEqual(store.selectionCount(), { members: 0, nodes: 0 })
  store.selectMany({ members: 'nope', nodes: 42 }, { mode: 'replace' })
  assert.deepEqual(store.selectionCount(), { members: 0, nodes: 0 })
  // 可迭代但内容非法：逐项过滤。
  store.selectMany({ members: new Set([1, 'x', 2]), nodes: undefined }, { mode: 'replace' })
  assert.deepEqual(store.selectedMembers, [1, 2])
})

test('normalizeSelectionIds / mergeSelectionIds 是纯函数（不改入参）', () => {
  const base = [1, 2]
  const incoming = [2, 3]
  assert.deepEqual(mergeSelectionIds(base, incoming, 'add'), [1, 2, 3])
  assert.deepEqual(base, [1, 2], 'mergeSelectionIds 不修改入参')
  assert.deepEqual(incoming, [2, 3])
  assert.deepEqual(normalizeSelectionIds([1, 1, 2]), [1, 2])
  assert.deepEqual(normalizeSelectionIds(null), [])
})

test('selectLink：连接占据主选中、清空构件/结点集合，并随广播派发 links', () => {
  reset()
  store.selectMany({ members: [2, 4], nodes: [9] }, { mode: 'replace' })
  assert.equal(store.selectLink(12), true)
  assert.deepEqual(store.selectionRef, { kind: 'link', id: 12 })
  assert.equal(store.selectedLink, 12)
  assert.deepEqual(store.selectedMembers, [])
  assert.deepEqual(store.selectedNodes, [])
  assert.equal(store.selection, null, '连接不是构件，selection（构件 id）必须清空')
  // 非法 id 不写坏状态。
  assert.equal(store.selectLink(0), false)
  assert.equal(store.selectLink(1.5), false)
  assert.deepEqual(store.selectionRef, { kind: 'link', id: 12 })

  // 再选构件时连接选中被清掉（同一时刻只有一个主选中）。
  store.select({ kind: 'member', id: 3 })
  assert.equal(store.selectedLink, null)

  const target = new EventTarget()
  const received = []
  target.addEventListener(SELECTION_CHANGED_EVENT, (event) => received.push(event.detail))
  store.selectLink(12)
  assert.equal(broadcastSelectionChanged(target), true)
  assert.deepEqual(received, [
    {
      members: [],
      nodes: [],
      links: [12],
      axes: [],
      primary: { kind: 'link', id: 12 },
    },
  ])
})

test('selectAxes：单/多选轴线，与构件/结点/连接互斥，坏 id 过滤', () => {
  reset()
  store.selectMany({ members: [2], nodes: [7] }, { mode: 'replace' })
  store.selectLink(12)
  assert.equal(store.selectedLink, 12)

  assert.equal(store.selectAxes([3, 0, Number.NaN, 3.5], { mode: 'replace' }), true)
  assert.deepEqual(store.selectedAxisIds, [3], '坏 id 被丢弃、重复只留一次')
  assert.deepEqual(store.selectedMembers, [])
  assert.deepEqual(store.selectedNodes, [])
  assert.equal(store.selectedLink, null)
  assert.equal(store.selection, null)
  assert.deepEqual(store.selectionRef, { kind: 'axis', id: 3 })

  // 追加 / 切换两种模式走同一份 mergeSelectionIds。
  store.selectAxes([5], { mode: 'add' })
  assert.deepEqual(store.selectedAxisIds, [3, 5])
  assert.deepEqual(store.selectionRef, { kind: 'axis', id: 5 })
  store.selectAxes([3], { mode: 'toggle' })
  assert.deepEqual(store.selectedAxisIds, [5])

  // 再选构件：轴线选择被清空（另一个方向）。
  store.select({ kind: 'member', id: 8 })
  assert.deepEqual(store.selectedAxisIds, [])
  assert.deepEqual(store.selectedMembers, [8])
})

test('pruneAxesSelectionForVisibility：逐轴 visible=false / 视图隐藏移出选择', () => {
  reset()
  store.axesGeometry = [
    { id: 1, visible: true, closed: false, points: [[0, 0, 0], [1, 0, 0]] },
    { id: 2, visible: false, closed: false, points: [[0, 0, 0], [2, 0, 0]] },
    { id: 3, visible: true, closed: false, points: [[0, 0, 0], [3, 0, 0]] },
  ]
  store.selectAxes([1, 2, 3], { mode: 'replace' })
  store.hiddenAxisIds = new Set([3])
  assert.equal(store.pruneAxesSelectionForVisibility(), true)
  assert.deepEqual(store.selectedAxisIds, [1], '2 文档不可见、3 视图隐藏')
  assert.deepEqual(store.selectionRef, { kind: 'axis', id: 1 })

  store.hiddenAxisIds = new Set([1])
  assert.equal(store.pruneAxesSelectionForVisibility(), true)
  assert.deepEqual(store.selectedAxisIds, [])
  assert.equal(store.selectionRef, null)

  // 快照没到（null）= 不知道，不能把选择裁光。
  store.axesGeometry = null
  store.selectAxes([1], { mode: 'replace' })
  assert.equal(store.pruneAxesSelectionForVisibility(), false)
  assert.deepEqual(store.selectedAxisIds, [1])
  store.axesGeometry = null
  store.hiddenAxisIds = new Set()
})

test('setHiddenAxes / setShowAxes：视图状态写入与同值不 emit', () => {
  reset()
  let events = 0
  const off = store.subscribe(() => {
    events += 1
  })
  try {
    assert.equal(store.setHiddenAxes([2, 2, 0]), true)
    assert.deepEqual([...store.hiddenAxisIds], [2])
    assert.equal(events >= 1, true)
    const after = events
    assert.equal(store.setHiddenAxes([2]), false, '同集合不 emit')
    assert.equal(events, after)

    const original = store.showAxes
    if (original !== false) assert.equal(store.setShowAxes(false), true)
    assert.equal(store.showAxes, false)
    assert.equal(store.setShowAxes(false), false)
    store.setShowAxes(original)
  } finally {
    store.setHiddenAxes([])
    off()
  }
})

test('broadcastSelectionChanged：把规范化集合派发到 window 的跨包事件', () => {
  reset()
  const target = new EventTarget()
  const received = []
  target.addEventListener(SELECTION_CHANGED_EVENT, (event) => received.push(event.detail))
  store.selectMany({ members: [2, 4], nodes: [9] }, { mode: 'replace' })
  assert.equal(broadcastSelectionChanged(target), true)
  assert.deepEqual(received, [
    {
      members: [2, 4],
      nodes: [9],
      links: [],
      axes: [],
      primary: { kind: 'member', id: 4 },
    },
  ])
  // 没有 window（Node 测试环境的默认路径）时静默返回 false。
  assert.equal(broadcastSelectionChanged(undefined), false)
  assert.equal(broadcastSelectionChanged({}), false)
})


test('applySelectRequest：建立树 → 视口反向通道，画布删除不再"没有选中"', () => {
  reset()
  // 工作台树点击派发的载荷：{ kind:'member', id }。
  assert.equal(applySelectRequest({ kind: 'member', id: 8 }), true)
  assert.equal(store.selection, 8)
  assert.deepEqual(store.selectionRef, { kind: 'member', id: 8 })
  assert.deepEqual(store.selectedMembers, [8])

  // 结点 / 连接走各自入口。
  assert.equal(applySelectRequest({ kind: 'node', id: 3 }), true)
  assert.deepEqual(store.selectionRef, { kind: 'node', id: 3 })
  store.selectLink(12)
  assert.equal(applySelectRequest({ kind: 'link', id: 12 }), true)
  assert.deepEqual(store.selectionRef, { kind: 'link', id: 12 })

  // 畸形载荷既不抛也不清掉已有选择。
  for (const bad of [null, undefined, 'nope', {}, { kind: 'material', id: 1 }, { kind: 'member', id: 0 }]) {
    assert.equal(applySelectRequest(bad), false)
  }
  assert.deepEqual(store.selectionRef, { kind: 'link', id: 12 }, '坏请求不改已有选中')
})

test('applySelectRequest：支座不是视口选择，孤立结点按 node（joint id）落地', () => {
  reset()
  // 支座随结点（ADR-0057）：没有独立的 support 选择，请求被忽略。
  assert.equal(applySelectRequest({ kind: 'support', id: 5 }), false)
  assert.equal(store.selectionRef, null)
  assert.equal(store.selectedSupport, null, 'store 不再维护支座选中状态')

  // 孤立结点就是 `node` 选择：id 是 joint id，不是数组下标。
  assert.equal(applySelectRequest({ kind: 'node', id: 7 }), true)
  assert.deepEqual(store.selectedNodes, [7])
  assert.deepEqual(store.selectionRef, { kind: 'node', id: 7 })

  assert.equal(applySelectRequest({ kind: 'node', id: -1 }), false)
  assert.deepEqual(store.selectionRef, { kind: 'node', id: 7 }, '非法 id 不改选中')

  // 再选构件时，结点选中被清掉。
  store.select({ kind: 'member', id: 2 })
  assert.deepEqual(store.selectionRef, { kind: 'member', id: 2 })
})

test('applySelectRequest：逐节点隐藏的 node 不能被选中', () => {
  reset()
  store.hiddenJointIds = new Set([7])
  assert.equal(applySelectRequest({ kind: 'node', id: 7 }), false)
  assert.equal(store.selectedNodes.length, 0)
  assert.equal(applySelectRequest({ kind: 'node', id: 8 }), true)
  assert.deepEqual(store.selectedNodes, [8])
})

test('applySelectRequest：kind=node 的集合请求不重排 members', () => {
  reset()
  assert.equal(
    applySelectRequest({ kind: 'node', id: 7, members: [1, 2, 7], nodes: [7] }),
    true,
  )
  assert.deepEqual(store.selectedMembers, [1, 2, 7], '选结点时构件顺序保持请求原样')
  assert.deepEqual(store.selectedNodes, [7])
})

test('广播结点：工作台据此更新主选中（支座没有独立广播）', () => {
  reset()
  const target = new EventTarget()
  const received = []
  target.addEventListener(SELECTION_CHANGED_EVENT, (event) => received.push(event.detail))
  store.selectMany({ members: [], nodes: [7] }, { mode: 'replace' })
  assert.equal(broadcastSelectionChanged(target), true)
  assert.deepEqual(received, [
    {
      members: [],
      nodes: [7],
      links: [],
      axes: [],
      primary: { kind: 'node', id: 7 },
    },
  ])
})

test('SELECT_REQUEST_EVENT：浏览器里的监听器把工作台请求落到视口', async () => {
  reset()
  // Node 测试没有 window；用一个最小替身验证事件名与监听路径确实接上了。
  const originalWindow = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    // 重新 import 模块不会重新挂监听；这里直接调用导出的应用函数，
    // 事件名的契约由 SELECT_REQUEST_EVENT 常量与 src 侧监听共同保证。
    target.addEventListener(SELECT_REQUEST_EVENT, (event) => applySelectRequest(event.detail))
    target.dispatchEvent(new CustomEvent(SELECT_REQUEST_EVENT, { detail: { kind: 'member', id: 6 } }))
    assert.equal(store.selection, 6)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('applySelectRequest({members:[1,3]})：一次选中多根构件、顺序稳定、非法 id 过滤', () => {
  reset()
  const request = { members: [1, 3], handled: false }
  assert.equal(applySelectRequest(request), true)
  assert.deepEqual(store.selectedMembers, [1, 3])
  assert.deepEqual(store.selectionRef, { kind: 'member', id: 3 }, '主选中 = 最后一个')
  assert.equal(request.handled, true, '视口处理过要回填 handled')

  // 非法 id 被过滤，重复去重（与 selectMany 同一套规范化）。
  const dirty = { members: [3, Number.NaN, 0, -1, 1.5, 3, 7], handled: false }
  assert.equal(applySelectRequest(dirty), true)
  assert.deepEqual(store.selectedMembers, [3, 7])
  assert.equal(dirty.handled, true)

  // `id` 给了且在集合里 → 主选中是它（排到最后），集合本身不变。
  const withPrimary = { members: [1, 3, 7], id: 1, handled: false }
  assert.equal(applySelectRequest(withPrimary), true)
  assert.deepEqual(store.selectedMembers, [3, 7, 1])
  assert.equal(store.selection, 1)
})

test('applySelectRequest({nodes:[...]})：结点集合形态同样落地', () => {
  reset()
  const request = { nodes: [5, 6, 0], handled: false }
  assert.equal(applySelectRequest(request), true)
  assert.deepEqual(store.selectedNodes, [5, 6])
  assert.equal(store.selection, 6)
  assert.equal(request.handled, true)
})

test('applySelectRequest：构件+结点混合集合落地，空集合同步清空（Ctrl 取消最后一项）', () => {
  reset()
  const mixed = { members: [1, 3], nodes: [5], handled: false }
  assert.equal(applySelectRequest(mixed), true)
  assert.deepEqual(store.selectedMembers, [1, 3])
  assert.deepEqual(store.selectedNodes, [5])
  assert.equal(mixed.handled, true)

  const cleared = { members: [], nodes: [], handled: false }
  assert.equal(applySelectRequest(cleared), true)
  assert.deepEqual(store.selectedMembers, [])
  assert.deepEqual(store.selectedNodes, [])
  assert.equal(store.selectionRef, null)
  assert.equal(cleared.handled, true)
})

test('SELECT_REQUEST_EVENT：派发 {members:[1,3]} 时监听器把 handled 置 true', () => {
  reset()
  const originalWindow = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    target.addEventListener(SELECT_REQUEST_EVENT, (event) => applySelectRequest(event.detail))
    const detail = { members: [1, 3], handled: false }
    target.dispatchEvent(new CustomEvent(SELECT_REQUEST_EVENT, { detail }))
    assert.deepEqual(store.selectedMembers, [1, 3])
    assert.equal(detail.handled, true)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})
