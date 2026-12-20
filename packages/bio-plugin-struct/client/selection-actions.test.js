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
  invertVisibleMembers,
  isolateVisibleMembers,
  isolateVisibleNodes,
  readSelection,
  shellCornersOf,
  summarizeSelection,
  viewMenuFor,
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
}

const empty = {
  refKind: null,
  refId: Number.NaN,
  memberIds: [],
  nodeIds: [],
  axisIds: [],
  linkId: null,
}

function summarize(overrides, options) {
  return summarizeSelection({ ...empty, ...overrides }, DOCUMENT, options)
}

test('readSelection：从视口 store 形状读取（结点 id 就是 joint id）', () => {
  assert.deepEqual(
    readSelection({
      selectionRef: { kind: 'node', id: 4 },
      selectedMembers: [1, 1, 0, -2, 2.5],
      selectedNodes: [4, 99],
      selectedLink: null,
    }),
    {
      refKind: 'node',
      refId: 4,
      memberIds: [1],
      nodeIds: [4, 99],
      axisIds: [],
      linkId: null,
    },
  )
  assert.deepEqual(readSelection(null), empty)
})

test('summarizeSelection：构件按文档 kind 分成板墙 / 杆件', () => {
  const summary = summarize({ memberIds: [1, 2, 5, 6] })
  assert.equal(summary.kind, 'members')
  assert.deepEqual(summary.frameIds, [1, 2])
  assert.deepEqual(summary.shellIds, [5, 6])
})

test('summarizeSelection：文档读不到时按杆件处理（不猜成板）', () => {
  const summary = summarizeSelection({ ...empty, memberIds: [5] }, null)
  assert.deepEqual(summary.shellIds, [])
  assert.deepEqual(summary.frameIds, [5])
})

test('contextMenuFor：选中板/墙有端点选择与「删除板/墙」，不出现「删除构件」', () => {
  const actions = contextMenuFor(summarize({ memberIds: [5] })).map((item) => item.action)
  assert.deepEqual(actions, [
    SELECTION_ACTIONS.selectMemberEndpoints,
    SELECTION_ACTIONS.deleteShells,
  ])
  assert.ok(!actions.includes(SELECTION_ACTIONS.deleteMembers))
})

test('contextMenuFor：选中杆件有端点选择，不出现「删除板/墙」', () => {
  const actions = contextMenuFor(summarize({ memberIds: [1] })).map((item) => item.action)
  assert.deepEqual(actions, [
    SELECTION_ACTIONS.selectMemberEndpoints,
    SELECTION_ACTIONS.deleteMembers,
  ])
})

test('contextMenuFor：混合选择两个动作都给（各自删各自子集）', () => {
  const actions = contextMenuFor(summarize({ memberIds: [1, 5] })).map((item) => item.action)
  assert.deepEqual(actions, [
    SELECTION_ACTIONS.selectMemberEndpoints,
    SELECTION_ACTIONS.deleteMembers,
    SELECTION_ACTIONS.deleteShells,
  ])
})

test('contextMenuFor：连接 / 孤立节点各有自己的动作（支座随结点，没有独立动作）', () => {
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
  assert.deepEqual(deleteOperationsFor(summarize({ linkId: 4 })), [
    { action: SELECTION_ACTIONS.deleteLink, ids: [4] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({ nodeIds: [99] })), [
    { action: SELECTION_ACTIONS.deleteIsolated, ids: [99] },
  ])
  assert.deepEqual(deleteOperationsFor(summarize({ memberIds: [1], nodeIds: [99] })), [
    { action: SELECTION_ACTIONS.deleteMembers, ids: [1] },
    { action: SELECTION_ACTIONS.deleteIsolated, ids: [99] },
  ])
  assert.deepEqual(
    contextMenuFor(summarize({ memberIds: [1], nodeIds: [99] })).map((item) => item.action),
    [
      SELECTION_ACTIONS.selectMemberEndpoints,
      SELECTION_ACTIONS.deleteMembers,
      SELECTION_ACTIONS.deleteIsolated,
    ],
  )
  assert.deepEqual(deleteOperationsFor(summarize({})), [])
  assert.deepEqual(deleteOperationsFor(summarize({ nodeIds: [3] })), [])
})

test('summarizeSelection：构件端点只收未入选择集、可见的 joint，并保留已有选择', () => {
  const summary = summarize({ memberIds: [1, 5], nodeIds: [1, 5] })
  assert.deepEqual(summary.pendingEndpointIds, [2, 3, 4], '已选的 1/5 不重复，杆件端点与面角点都算')

  const hidden = summarize({ memberIds: [1, 5], nodeIds: [1, 5] }, { hiddenNodes: new Set([2]) })
  assert.deepEqual(hidden.pendingEndpointIds, [3, 4], '隐藏节点不可加入选择集')

  const noNodes = summarize({ memberIds: [1, 5] }, { showNodes: false })
  assert.deepEqual(noNodes.pendingEndpointIds, [], '结点整类隐藏时不产生端点候选')
})

test('contextMenuFor：所有端点已在选择集时“选择构件端点”仍可点（动作会提示无新增）', () => {
  const items = contextMenuFor(
    summarize({ memberIds: [1], nodeIds: [1, 2] }),
  )
  const item = items.find((candidate) => candidate.action === SELECTION_ACTIONS.selectMemberEndpoints)
  assert.ok(item)
  assert.equal(item.enabled, true)
  assert.equal(item.labelKey, 'struct.viewport.menu.select-endpoints')
})

test('shellCornersOf：只返选中面的合法角点（支座不是构件引用）', () => {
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

test('axisIds：选中轴线给「删除轴线」菜单与删除操作', () => {
  const summary = summarizeSelection(
    readSelection({ selectedAxisIds: [10, 12, 10] }),
    DOCUMENT,
  )
  assert.equal(summary.kind, 'axes')
  assert.deepEqual(summary.axisIds, [10, 12])
  assert.deepEqual(contextMenuFor(summary), [
    { action: SELECTION_ACTIONS.deleteAxes, labelKey: 'struct.viewport.menu.delete-axis', enabled: true },
  ])
  assert.deepEqual(deleteOperationsFor(summary), [
    { action: SELECTION_ACTIONS.deleteAxes, ids: [10, 12] },
  ])
})

test('viewMenuFor：右键菜单固定带反选 / 隔离选中 / 隐藏选中 / 显示全部', () => {
  assert.deepEqual(viewMenuFor(), [
    { action: SELECTION_ACTIONS.invertSelection, labelKey: 'struct.view.invert', enabled: true },
    { action: SELECTION_ACTIONS.isolateSelection, labelKey: 'struct.view.isolate', enabled: true },
    { action: SELECTION_ACTIONS.hideSelected, labelKey: 'struct.view.hideSelected', enabled: true },
    { action: SELECTION_ACTIONS.showAll, labelKey: 'struct.view.showAll', enabled: true },
  ])
})

test('invertVisibleMembers：只反选可见非连接构件；隐藏与已选都排除', () => {
  assert.deepEqual(
    invertVisibleMembers(
      {
        members: [
          { id: 1, kind: 'frame' },
          { id: 2, kind: 'frame' },
          { id: 3, kind: 'surface' },
          { id: 4, kind: 'link' },
          { id: 0, kind: 'frame' },
        ],
      },
      [1],
      new Set([2]),
    ),
    { next: [3], visibleCount: 2 },
  )
  // 空选择 = 选中全部可见构件；全部已选 = 反选为空但仍可清空选择。
  assert.deepEqual(
    invertVisibleMembers({ members: [{ id: 1 }, { id: 2 }] }, [], new Set()),
    { next: [1, 2], visibleCount: 2 },
  )
  assert.deepEqual(
    invertVisibleMembers({ members: [{ id: 1 }, { id: 2 }] }, [1, 2], new Set()),
    { next: [], visibleCount: 2 },
  )
  assert.deepEqual(invertVisibleMembers(null, [1], new Set()), { next: [], visibleCount: 0 })
})

test('isolateVisibleMembers：只保留选中构件 / 连接，其余全部隐藏', () => {
  const document = {
    members: [
      { id: 1, kind: 'frame' },
      { id: 2, kind: 'surface' },
      { id: 4, kind: 'link' },
      { id: 0, kind: 'frame' },
    ],
  }
  assert.deepEqual(isolateVisibleMembers(document, [1, 2], null), {
    hidden: [4],
    kept: 2,
  })
  assert.deepEqual(isolateVisibleMembers(document, [], 4), {
    hidden: [1, 2],
    kept: 1,
  })
  assert.deepEqual(isolateVisibleMembers(null, [1], null), { hidden: [], kept: 0 })
})

test('isolateVisibleNodes：保留选中节点，其余全部隐藏', () => {
  const document = {
    joints: [
      { id: 1 },
      { id: 2 },
      { id: 3 },
      { id: 0 },
      { id: 99 },
    ],
  }
  assert.deepEqual(isolateVisibleNodes(document, [2, 2]), {
    hidden: [1, 3, 99],
    kept: 1,
  })
  assert.deepEqual(isolateVisibleNodes(document, []), {
    hidden: [1, 2, 3, 99],
    kept: 0,
  })
  assert.deepEqual(isolateVisibleNodes(null, [1]), { hidden: [], kept: 0 })
})
