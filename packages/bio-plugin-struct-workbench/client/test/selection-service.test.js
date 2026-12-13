/**
 * 结构选择服务（`bio.selection.v1`）的纯逻辑测试。
 *
 * 钉住结构特有的合并口径：
 *  - 主选中 `state.selection` 与集合 `state.selectionSet` 合并、去重；
 *  - ids 用 `member:<id>` / `node:<id>` 前缀，构件与节点不撞车；
 *  - summary 是"已选中 2 个构件、1 个节点"这类拆分文案；
 *  - 只收成员/节点，材料/截面/编组/连接不冒充构件；
 *  - store 的任何 emit 只有选择真变才通知（同值不重复）、dispose 退订。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BIO_SELECTION_SERVICE_ID,
  SELECTION_DOMAIN,
  createSelectionService,
} from '../selection-service.js'

/** 最小 store 替身：`state` + `subscribe`（同步广播）。 */
function createStoreStub(initialState) {
  let state = initialState
  const listeners = new Set()
  return {
    get state() {
      return state
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      state = next
      for (const listener of [...listeners]) listener(state)
    },
    listenerCount: () => listeners.size,
  }
}

function stateOf(selection, selectionSet = { members: [], nodes: [] }) {
  return { selection, selectionSet }
}

function serviceOf(stub) {
  return createSelectionService({
    getState: () => stub.state,
    subscribe: (listener) => stub.subscribe(listener),
  })
}

test('服务 id 与领域：bio.selection.v1 / struct', () => {
  assert.equal(BIO_SELECTION_SERVICE_ID, 'bio.selection.v1')
  assert.equal(SELECTION_DOMAIN, 'struct')
})

test('无选择：固定空快照', () => {
  const stub = createStoreStub(stateOf(null))
  assert.deepEqual(serviceOf(stub).get(), {
    domain: 'struct',
    revision: 0,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: '未选中任何对象',
  })
})

test('单主选中（构件）：ids 带 member: 前缀，label 构件#id', () => {
  const stub = createStoreStub(stateOf({ kind: 'member', id: 3 }, { members: [3], nodes: [] }))
  const snapshot = serviceOf(stub).get()
  assert.equal(snapshot.count, 1)
  assert.deepEqual(snapshot.ids, ['member:3'])
  assert.deepEqual(snapshot.items, [
    { id: 'member:3', kind: 'member', label: '构件#3' },
  ])
  assert.deepEqual(snapshot.faces, [])
  assert.equal(snapshot.summary, '已选中 1 个构件')
})

test('多选（构件 + 节点）：members 优先、nodes 追加，summary 分组计数', () => {
  const stub = createStoreStub(
    stateOf({ kind: 'member', id: 4 }, { members: [3, 4], nodes: [9] }),
  )
  const snapshot = serviceOf(stub).get()
  assert.equal(snapshot.count, 3)
  assert.deepEqual(snapshot.ids, ['member:3', 'member:4', 'node:9'])
  assert.deepEqual(
    snapshot.items.map((item) => item.label),
    ['构件#3', '构件#4', '节点#9'],
  )
  assert.equal(snapshot.summary, '已选中 2 个构件、1 个节点')
})

test('主选中不在集合里时补进来（节点），且不重复', () => {
  const stub = createStoreStub(stateOf({ kind: 'node', id: 9 }, { members: [3], nodes: [] }))
  const snapshot = serviceOf(stub).get()
  assert.deepEqual(snapshot.ids, ['member:3', 'node:9'])
  assert.equal(snapshot.summary, '已选中 1 个构件、1 个节点')

  // 已经在集合里：不再追加。
  const dup = createStoreStub(stateOf({ kind: 'node', id: 9 }, { members: [3], nodes: [9] }))
  assert.deepEqual(serviceOf(dup).get().ids, ['member:3', 'node:9'])
})

test('只收成员/节点：材料/截面/编组/连接不冒充构件', () => {
  for (const kind of ['material', 'section', 'group', 'link']) {
    const stub = createStoreStub(stateOf({ kind, id: 7 }))
    const snapshot = serviceOf(stub).get()
    assert.equal(snapshot.count, 0, `${kind} 不应进选择快照`)
    assert.equal(snapshot.summary, '未选中任何对象')
  }
})

test('summary 只统计构件/节点数量（不重复罗列 label）', () => {
  const stub = createStoreStub(
    stateOf({ kind: 'member', id: 1 }, { members: [1, 2, 3, 4], nodes: [] }),
  )
  const snapshot = serviceOf(stub).get()
  assert.equal(snapshot.summary, '已选中 4 个构件')
})

test('同值不重复：store emit 但选择没变不通知，变了才 +revision', () => {
  const stub = createStoreStub(stateOf(null))
  const service = serviceOf(stub)
  const received = []
  service.subscribe((snapshot) => received.push(snapshot))
  assert.equal(stub.listenerCount(), 1, '服务内部订阅 store')

  // 其它状态变化（求解进度/消息）：选择没变，不通知。
  stub.set(stateOf(null))
  assert.equal(received.length, 0)

  stub.set(stateOf({ kind: 'member', id: 3 }, { members: [3], nodes: [] }))
  assert.equal(received.length, 1)
  assert.equal(received[0].revision, 1)
  assert.equal(received[0].summary, '已选中 1 个构件')

  // 同值再 emit。
  stub.set(stateOf({ kind: 'member', id: 3 }, { members: [3], nodes: [] }))
  assert.equal(received.length, 1)
  assert.equal(service.get().revision, 1)

  stub.set(stateOf({ kind: 'node', id: 9 }, { members: [3], nodes: [9] }))
  assert.equal(received.length, 2)
  assert.equal(received[1].revision, 2)
})

test('退订后不再收到通知', () => {
  const stub = createStoreStub(stateOf(null))
  const service = serviceOf(stub)
  let calls = 0
  const off = service.subscribe(() => {
    calls += 1
  })
  stub.set(stateOf({ kind: 'member', id: 3 }, { members: [3], nodes: [] }))
  assert.equal(calls, 1)
  off()
  off() // 幂等
  stub.set(stateOf(null))
  assert.equal(calls, 1)
})

test('dispose：退订 store、清空监听，之后 emit 不通知', () => {
  const stub = createStoreStub(stateOf(null))
  const service = serviceOf(stub)
  let calls = 0
  service.subscribe(() => {
    calls += 1
  })
  assert.equal(stub.listenerCount(), 1)
  service.dispose()
  assert.equal(stub.listenerCount(), 0, 'dispose 必须退订 store')
  stub.set(stateOf({ kind: 'member', id: 3 }, { members: [3], nodes: [] }))
  assert.equal(calls, 0)
  // dispose 幂等。
  assert.doesNotThrow(() => service.dispose())
})

test('get() 永不抛：getState 抛错时按空选择处理', () => {
  const service = createSelectionService({
    getState: () => {
      throw new Error('store 断开')
    },
    subscribe: () => () => {},
  })
  assert.deepEqual(service.get(), {
    domain: 'struct',
    revision: 0,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: '未选中任何对象',
  })
})

test('截断：ids ≤ 500、items ≤ 50、truncated:true，count 与 ids 一致', () => {
  const members = []
  for (let id = 1; id <= 600; id += 1) members.push(id)
  const stub = createStoreStub(stateOf({ kind: 'member', id: 1 }, { members, nodes: [] }))
  const snapshot = serviceOf(stub).get()
  assert.equal(snapshot.ids.length, 500)
  assert.equal(snapshot.items.length, 50)
  assert.equal(snapshot.count, snapshot.ids.length)
  assert.equal(snapshot.truncated, true)
  assert.equal(snapshot.ids[0], 'member:1')
  assert.equal(snapshot.ids[499], 'member:500')
  assert.equal(snapshot.summary, '已选中 500 个构件')
})
