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
  joints: [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 3] },
    { id: 3, coords: [6, 0, 3] },
    { id: 4, coords: [6, 6, 3] },
    { id: 5, coords: [0, 6, 3] },
    { id: 6, coords: [6, 0, 0] },
    { id: 7, coords: [0, 0, 3] },
    // 没有被任何构件引用的 joint = 孤立结点。
    { id: 99, coords: [9, 9, 9] },
  ],
  members: [
    { id: 1, kind: 'frame', joints: [1, 2] },
    { id: 2, kind: 'frame', joints: [2, 3] },
    { id: 5, kind: 'surface', joints: [2, 3, 4, 5] },
    { id: 6, kind: 'surface', joints: [1, 6, 7] },
  ],
  supports: [
    { id: 11, joint: 1, preset: 'fixed' },
    { id: 12, joint: 3, preset: 'pinned' },
  ],
}

const empty = {
  refKind: null,
  refId: Number.NaN,
  memberIds: [],
  nodeIds: [],
  linkId: null,
  supportId: null,
}

function summarize(overrides) {
  return summarizeSelection({ ...empty, ...overrides }, DOCUMENT)
}

test('readSelection：从视口 store 形状读取（结点 id 就是 joint id）', () => {
  assert.deepEqual(
    readSelection({
      selectionRef: { kind: 'node', id: 4 },
      selectedMembers: [1, 1, 0, -2, 2.5],
      selectedNodes: [4, 99],
      selectedLink: null,
      selectedSupport: 9,
    }),
    {
      refKind: 'node',
      refId: 4,
      memberIds: [1],
      nodeIds: [4, 99],
      linkId: null,
      supportId: 9,
    },
  )
  assert.deepEqual(readSelection(null), empty)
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
    contextMenuFor(summarize({ nodeIds: [99] })).map((item) => item.action),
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
  assert.deepEqual(deleteOperationsFor(summarize({ nodeIds: [99] })), [
    { action: SELECTION_ACTIONS.deleteIsolated, ids: [99] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({})), [])
  assert.deepEqual(deleteOperationsFor(summarize({ nodeIds: [3] })), [])
})

test('supportsOnMembers / shellCornersOf：只返选中构件的支座与合法角点', () => {
  assert.deepEqual(supportsOnMembers(DOCUMENT, [1]), [11])
  // v7 支座锚 joint；joint 1 同时被构件 1 / 6 引用，所以选中 6 也会带上它。
  assert.deepEqual(supportsOnMembers(DOCUMENT, [2, 6]), [11, 12])
  assert.deepEqual(supportsOnMembers(DOCUMENT, []), [])
  assert.deepEqual(supportsOnMembers(null, [1]), [])

  assert.deepEqual(shellCornersOf(DOCUMENT, [5]), [
    [0, 0, 3],
    [6, 0, 3],
    [6, 6, 3],
    [0, 6, 3],
  ])
  assert.deepEqual(shellCornersOf(DOCUMENT, [1]), [], '杆件没有角点')
  // 畸形 joint 被跳过，不抛异常。
  assert.deepEqual(
    shellCornersOf(
      {
        joints: [
          { id: 100, coords: [1, 2, 3] },
          { id: 101, coords: null },
          { id: 102, coords: [Number.NaN, 0, 0] },
        ],
        members: [{ id: 9, kind: 'surface', joints: [101, 102, 100] }],
      },
      [9],
    ),
    [[1, 2, 3]],
  )
})
