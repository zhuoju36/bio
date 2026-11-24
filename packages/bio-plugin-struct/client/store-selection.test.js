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
  SELECTION_CHANGED_EVENT,
  broadcastSelectionChanged,
  mergeSelectionIds,
  normalizeSelectionIds,
  store,
} from './store.js'

function reset() {
  store.selectedMembers = []
  store.selectedNodes = []
  store.selectedLink = null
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

test('setPointerProfile：合法值落地并持久化，非法值/重复值不 emit', () => {
  const original = store.pointerProfile
  const events = []
  const unsubscribe = store.subscribe(() => events.push(store.pointerProfile))
  try {
    store.setPointerProfile('sap')
    assert.equal(store.pointerProfile, 'sap')
    assert.equal(events.length, 1)

    store.setPointerProfile('sap')
    assert.equal(events.length, 1, '同一值重复设置不 emit')

    store.setPointerProfile('autocad')
    assert.equal(store.pointerProfile, 'sap', '非法 profile 被忽略')
    assert.equal(events.length, 1)
  } finally {
    store.pointerProfile = original
    unsubscribe()
  }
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
      primary: { kind: 'link', id: 12 },
    },
  ])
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
      primary: { kind: 'member', id: 4 },
    },
  ])
  // 没有 window（Node 测试环境的默认路径）时静默返回 false。
  assert.equal(broadcastSelectionChanged(undefined), false)
  assert.equal(broadcastSelectionChanged({}), false)
})
