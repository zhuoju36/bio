import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SELECTION_AI_TOOL_NAMES,
  createSelectionAiTools,
  readSelectionSnapshot,
} from './selection-ai-tools.js'

function createStore() {
  const store = {
    document: {
      members: [
        { id: 1, kind: 'frame' },
        { id: 2, kind: 'surface' },
        { id: 3, kind: 'frame' },
        { id: 4, kind: 'link' },
      ],
      joints: [{ id: 10 }, { id: 11 }],
      axes: [{ id: 20 }],
    },
    selectedMembers: [1],
    selectedNodes: [10],
    selectedLink: null,
    selectedAxisIds: [],
    hiddenMemberIds: new Set(),
    hiddenJointIds: new Set(),
    hiddenAxisIds: new Set(),
    showNodes: true,
    hiddenMembersForView() {
      return new Set(this.hiddenMemberIds)
    },
    selectMany(selection, options) {
      this.selectedMembers = [...selection.members]
      this.selectedNodes = [...selection.nodes]
      this.selectedLink = null
      this.selectedAxisIds = []
      this.mode = options?.mode
    },
    selectLink(id) {
      this.selectedMembers = []
      this.selectedNodes = []
      this.selectedLink = id
      this.selectedAxisIds = []
    },
    selectAxes(ids) {
      this.selectedMembers = []
      this.selectedNodes = []
      this.selectedLink = null
      this.selectedAxisIds = [...ids]
    },
  }
  return store
}

function toolsFor(store) {
  const tools = createSelectionAiTools({ store })
  return new Map(tools.map((tool) => [tool.name, tool]))
}

test('工具名与 CLI 形状：query_selection 只读，select_objects 改会话选择', () => {
  const tools = createSelectionAiTools({ store: createStore() })
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [SELECTION_AI_TOOL_NAMES.query, SELECTION_AI_TOOL_NAMES.select],
  )
  assert.equal(tools.find((tool) => tool.name === 'struct.query_selection').impact, 'read')
  assert.equal(tools.find((tool) => tool.name === 'struct.select_objects').impact, 'reversible')
  assert.ok(tools.every((tool) => typeof tool.handler === 'function'))
})

test('query_selection：返回当前 memberIds / jointIds / linkId / axisIds 与摘要', async () => {
  const store = createStore()
  store.selectedMembers = [1, 2]
  store.selectedNodes = [10]
  store.selectedLink = null
  store.selectedAxisIds = []
  const tools = toolsFor(store)
  const result = await tools.get('struct.query_selection').handler({})
  assert.deepEqual(result.memberIds, [1, 2])
  assert.deepEqual(result.jointIds, [10])
  assert.equal(result.linkId, null)
  assert.deepEqual(result.axisIds, [])
  assert.equal(result.count, 3)
  assert.match(result.summary, /2 个构件/)
})

test('select_objects：构件 + 节点一起替换；隐藏 / 缺失 / 连接 id 进 ignored', async () => {
  const store = createStore()
  store.hiddenMemberIds.add(3)
  const tools = toolsFor(store)
  const result = await tools.get('struct.select_objects').handler({
    memberIds: [1, 3, 4, 999],
    jointIds: [10, 999],
  })
  assert.deepEqual(store.selectedMembers, [1])
  assert.deepEqual(store.selectedNodes, [10])
  assert.equal(store.mode, 'replace')
  assert.deepEqual(result.memberIds, [1])
  assert.deepEqual(
    result.ignored.map((entry) => [entry.id, entry.reason]),
    [
      [3, '构件已隐藏'],
      [4, '这是连接，请用 linkId'],
      [999, '构件不存在'],
      [999, '节点不存在'],
    ],
  )
})

test('select_objects：连接 / 轴线单独选择；clear 清空', async () => {
  const store = createStore()
  const tools = toolsFor(store)
  await tools.get('struct.select_objects').handler({ linkId: 4 })
  assert.equal(store.selectedLink, 4)
  assert.deepEqual(store.selectedMembers, [])

  await tools.get('struct.select_objects').handler({ axisIds: [20] })
  assert.deepEqual(store.selectedAxisIds, [20])
  assert.equal(store.selectedLink, null)

  await tools.get('struct.select_objects').handler({ clear: true })
  assert.deepEqual(store.selectedMembers, [])
  assert.deepEqual(store.selectedNodes, [])
  assert.equal(store.selectedLink, null)
  assert.deepEqual(store.selectedAxisIds, [])
})

test('select_objects：隐藏节点不可选，未隐藏节点仍可选', async () => {
  const store = createStore()
  store.hiddenJointIds.add(10)
  const tools = toolsFor(store)
  const result = await tools.get('struct.select_objects').handler({ jointIds: [10, 11] })
  assert.deepEqual(result.jointIds, [11])
  assert.deepEqual(store.selectedNodes, [11])
  assert.equal(result.ignored[0]?.reason, '节点已隐藏')
})

test('select_objects：连接与构件不能混选；全部不可选时不改选择', async () => {
  const store = createStore()
  store.hiddenMemberIds.add(1)
  const tools = toolsFor(store)
  const mixed = await tools.get('struct.select_objects').handler({
    memberIds: [1],
    linkId: 4,
  })
  assert.equal(mixed.ok, false)
  assert.match(mixed.error, /不能同时选中/)

  const none = await tools.get('struct.select_objects').handler({ memberIds: [1, 999] })
  assert.equal(none.ok, false)
  assert.deepEqual(store.selectedMembers, [1], '失败时保持原选择')
  assert.equal(readSelectionSnapshot(store).memberIds[0], 1)
})
