/**
 * 选择 → 菜单/删除动作：钉住"选中板不出现「删除构件」"这类决策点。
 *
 * 这些函数是纯的（只读文档），所以能在 Node 里逐条断言；DOM 与 HTTP 的
 * 集成在 `viewport.js`，不在这里测。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SELECTION_ACTIONS,
  contextMenuFor,
  deleteOperationsFor,
  readSelection,
  shellCornersOf,
  summarizeSelection,
  supportsOnMembers,
} from './selection-actions.js'

const DOCUMENT = {
  members: [
    { id: 1, kind: 'frame', points: [[0, 0, 0], [0, 0, 3]] },
    { id: 2, kind: 'frame', points: [[0, 0, 3], [6, 0, 3]] },
    { id: 5, kind: 'surface', corners: [[0, 0, 3], [6, 0, 3], [6, 6, 3], [0, 6, 3]] },
    { id: 6, kind: 'surface', corners: [[0, 0, 0], [6, 0, 0], [6, 0, 3], [0, 0, 3]] },
  ],
  supports: [
    { id: 11, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    { id: 12, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
  ],
}

const empty = {
  refKind: null,
  refId: Number.NaN,
  memberIds: [],
  nodeIds: [],
  linkId: null,
  supportId: null,
  isolatedIndex: null,
}

function summarize(overrides) {
  return summarizeSelection({ ...empty, ...overrides }, DOCUMENT)
}

test('readSelection：从视口 store 形状读取（含孤立节点下标 0）', () => {
  assert.deepEqual(
    readSelection({
      selectionRef: { kind: 'isolated-node', id: 0 },
      selectedMembers: [1, 1, 0, -2, 2.5],
      selectedNodes: [4],
      selectedLink: null,
      selectedSupport: 9,
      selectedIsolatedNode: 0,
    }),
    {
      refKind: 'isolated-node',
      refId: 0,
      memberIds: [1],
      nodeIds: [4],
      linkId: null,
      supportId: 9,
      isolatedIndex: 0,
    },
  )
  assert.deepEqual(readSelection(null), {
    refKind: null,
    refId: Number.NaN,
    memberIds: [],
    nodeIds: [],
    linkId: null,
    supportId: null,
    isolatedIndex: null,
  })
  // `Number(null) === 0`：没选中孤立节点时不能被读成"选中下标 0"。
  assert.equal(
    readSelection({ selectedIsolatedNode: null, selectedSupport: null }).isolatedIndex,
    null,
  )
  assert.equal(readSelection({ selectedIsolatedNode: 0 }).isolatedIndex, 0)
})

test('summarizeSelection：构件按文档 kind 分成板墙 / 杆件', () => {
  const summary = summarize({ memberIds: [1, 2, 5, 6] })
  assert.equal(summary.kind, 'members')
  assert.deepEqual(summary.frameIds, [1, 2])
  assert.deepEqual(summary.shellIds, [5, 6])
  assert.deepEqual(summary.attachedSupportIds, [11, 12])
})

test('summarizeSelection：文档读不到时按杆件处理（不猜成板）', () => {
  const summary = summarizeSelection({ ...empty, memberIds: [5] }, null)
  assert.deepEqual(summary.shellIds, [])
  assert.deepEqual(summary.frameIds, [5])
})

test('contextMenuFor：选中板/墙只出现「删除板/墙」，不出现「删除构件」', () => {
  const actions = contextMenuFor(summarize({ memberIds: [5] })).map((item) => item.action)
  assert.deepEqual(actions, [SELECTION_ACTIONS.deleteShells, SELECTION_ACTIONS.releaseSupports])
  assert.ok(!actions.includes(SELECTION_ACTIONS.deleteMembers))
})

test('contextMenuFor：选中杆件不出现「删除板/墙」', () => {
  const actions = contextMenuFor(summarize({ memberIds: [1] })).map((item) => item.action)
  assert.deepEqual(actions, [SELECTION_ACTIONS.deleteMembers, SELECTION_ACTIONS.releaseSupports])
})

test('contextMenuFor：混合选择两个动作都给（各自删各自子集）', () => {
  const actions = contextMenuFor(summarize({ memberIds: [1, 5] })).map((item) => item.action)
  assert.deepEqual(actions, [
    SELECTION_ACTIONS.deleteMembers,
    SELECTION_ACTIONS.deleteShells,
    SELECTION_ACTIONS.releaseSupports,
  ])
})

test('contextMenuFor：支座/连接/孤立节点各有自己的动作', () => {
  assert.deepEqual(
    contextMenuFor(summarize({ supportId: 11 })).map((item) => item.action),
    [SELECTION_ACTIONS.releaseSupports],
  )
  assert.deepEqual(
    contextMenuFor(summarize({ linkId: 4 })).map((item) => item.action),
    [SELECTION_ACTIONS.deleteLink],
  )
  assert.deepEqual(
    contextMenuFor(summarize({ isolatedIndex: 0 })).map((item) => item.action),
    [SELECTION_ACTIONS.deleteIsolated],
  )
})

test('contextMenuFor：无选中 / 只有派生结点给可读说明项，不给占位删除', () => {
  for (const summary of [summarize({}), summarize({ nodeIds: [3] })]) {
    const items = contextMenuFor(summary)
    assert.equal(items.length, 1)
    assert.equal(items[0].action, SELECTION_ACTIONS.none)
    assert.equal(items[0].enabled, false)
    assert.match(items[0].labelKey, /^struct\.viewport\.menu\./)
  }
})

test('deleteOperationsFor：Delete 键只删当前对象，不顺手释放支座', () => {
  assert.deepEqual(deleteOperationsFor(summarize({ memberIds: [1, 5] })), [
    { action: SELECTION_ACTIONS.deleteMembers, ids: [1] },
    { action: SELECTION_ACTIONS.deleteShells, ids: [5] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({ supportId: 11 })), [
    { action: SELECTION_ACTIONS.releaseSupports, ids: [11] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({ linkId: 4 })), [
    { action: SELECTION_ACTIONS.deleteLink, ids: [4] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({ isolatedIndex: 0 })), [
    { action: SELECTION_ACTIONS.deleteIsolated, indexes: [0] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({})), [])
  assert.deepEqual(deleteOperationsFor(summarize({ nodeIds: [3] })), [])
})

test('supportsOnMembers / shellCornersOf：只返选中构件的支座与合法角点', () => {
  assert.deepEqual(supportsOnMembers(DOCUMENT, [1]), [11])
  assert.deepEqual(supportsOnMembers(DOCUMENT, [2, 6]), [12])
  assert.deepEqual(supportsOnMembers(DOCUMENT, []), [])
  assert.deepEqual(supportsOnMembers(null, [1]), [])

  assert.deepEqual(shellCornersOf(DOCUMENT, [5]), [
    [0, 0, 3],
    [6, 0, 3],
    [6, 6, 3],
    [0, 6, 3],
  ])
  assert.deepEqual(shellCornersOf(DOCUMENT, [1]), [], '杆件没有角点')
  // 畸形角点被跳过，不抛异常。
  assert.deepEqual(
    shellCornersOf({ members: [{ id: 9, corners: [null, [1, 2], [1, 2, Number.NaN], [1, 2, 3]] }] }, [9]),
    [[1, 2, 3]],
  )
})
