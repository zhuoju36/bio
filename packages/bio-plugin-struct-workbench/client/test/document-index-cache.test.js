/**
 * 文档级**结点视图索引**与缓存（`nodes.js`，v7 joints 一等实体）。
 *
 * v7 的结点列表直接取 `document.joints`，不再按坐标容差合并；这里钉住的是
 * "反向引用 + 索引只建一次"的契约：
 *
 *  - `documentNodesOf` 同一份文档返回同一结果实例，内容相同的另一份各自建；
 *  - `membersById` 与 `Array.prototype.find` 同语义：同 id 取第一个，非法 id 跳过；
 *  - `endpointAnchorsAt(document, jointId)` 按 **joint 身份**取端点锚，排序仍是
 *    member id 升序、同 id 时 `i` 在前；返回数组是副本；
 *  - 构件端点的 `i` / `j` 仍按 v6 锚点口径（面取 `joints[0]` / `joints[2]`），
 *    因为编辑端点本阶段仍收 `{member,end}`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { assignSelectionOf } from '../assign-commands.js'
import {
  noCompatibleSelectionText,
  membersOfSelection,
  resolveSelectionTargets,
} from '../load-target.js'
import {
  anchorByJointOf,
  documentNodesOf,
  endpointAnchorsAt,
  endpointPointOf,
  findDocumentNode,
  findNode,
  memberEndpointPoints,
  memberEndJointIds,
  membersById,
  readPoint,
} from '../nodes.js'
import { sampleDocument, v7Fixture } from './fixtures.js'

/** 共享端点：构件 3 的 j 端与构件 1 的 i 端。 */
const SHARED = [0, 0, 4]
/** 零长构件：i / j 同一坐标，两个锚点都要出现。 */
const ZERO_LENGTH = [2, 2, 2]

/** 缺 `points` 的体块：端点回退到 `vertices[0]` / `vertices[last]`（v6 口径）。 */
const HEX_CUBE = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

/**
 * 锚点索引夹具：共享端点、零长构件、同坐标多构件、体块、面、非法 id 各一处。
 *
 * 用 v6 形状写、由 {@link v7Fixture} 直接构造 v7（测试不依赖产品迁移函数）。
 */
function anchorFixture() {
  return v7Fixture({
    members: [
      { id: 3, kind: 'frame', points: [[0, 0, 0], SHARED] },
      { id: 1, kind: 'frame', points: [SHARED, [6, 0, 4]] },
      { id: 2, kind: 'frame', points: [ZERO_LENGTH, ZERO_LENGTH] },
      { id: 5, kind: 'solid', vertices: HEX_CUBE },
      {
        id: 4,
        kind: 'surface',
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
      },
      { id: 6, kind: 'frame' },
      { id: 0, kind: 'frame', points: [[0, 0, 0], [1, 0, 0]] },
    ],
  })
}

function anchorLabels(anchors) {
  return anchors.map((anchor) => `${String(anchor.member.id)}:${anchor.end}`)
}

/** 坐标 → joint id（按 `nodeKey` 容差；测试不自己猜 id 分配顺序）。 */
function jointOf(document, point) {
  for (const node of documentNodesOf(document).nodes) {
    if (readPoint(node.point) === undefined) continue
    const same =
      Math.abs(node.point[0] - point[0]) < 1e-6 &&
      Math.abs(node.point[1] - point[1]) < 1e-6 &&
      Math.abs(node.point[2] - point[2]) < 1e-6
    if (same) return node.id
  }
  return undefined
}

/* ─────────────── 结点视图缓存 ─────────────── */

test('documentNodesOf：同一份文档只建一次，内容相同的另一份文档各自建', () => {
  const document = sampleDocument()
  const first = documentNodesOf(document)
  const second = documentNodesOf(document)
  assert.equal(first, second, '同一文档必须返回同一结果实例')
  assert.equal(first.nodes, second.nodes)

  const twin = sampleDocument()
  assert.notEqual(twin, document)
  const twinResult = documentNodesOf(twin)
  assert.notEqual(twinResult, first, '不同文档对象不能共享缓存')
  assert.deepEqual(twinResult, first, '内容相同的文档结果深度相等')
})

test('documentNodesOf：null / undefined 不缓存也不抛异常', () => {
  assert.deepEqual(documentNodesOf(null), { nodes: [] })
  assert.deepEqual(documentNodesOf(undefined), { nodes: [] })
})

test('findDocumentNode：按文档 O(1) 找结点，重复 id 取第一个，与 findNode 同语义', () => {
  const first = { id: 7, coords: [0, 0, 0] }
  const duplicate = { id: 7, coords: [9, 9, 9] }
  const badCoords = { id: 9, coords: [Number.NaN, 0, 0] }
  const document = { joints: [first, duplicate, { id: 8, coords: [1, 2, 3] }, badCoords] }
  const nodes = documentNodesOf(document).nodes
  assert.deepEqual(
    findDocumentNode(document, 7)?.point,
    [0, 0, 0],
    '同 id 保留文档里第一个（与 findNode 一致）',
  )
  assert.deepEqual(findDocumentNode(document, 7)?.point, first.coords)
  assert.deepEqual(findDocumentNode(document, 7)?.point, findNode(nodes, 7)?.point)
  assert.equal(findDocumentNode(document, 7), findNode(nodes, 7))
  assert.equal(findDocumentNode(document, 7), nodes.find((node) => node.id === 7))
  assert.equal(findDocumentNode(document, 8)?.point[1], 2)
  assert.equal(findDocumentNode(document, 9), undefined, '坐标坏掉、不进视图的 joint 不命中')
  assert.equal(findDocumentNode(document, '7'), undefined, '字符串 id 不是数字 id')
  assert.equal(findDocumentNode(document, Number.NaN), undefined)
  assert.equal(findDocumentNode(document, 999), undefined, '缺失 id 返回 undefined')
  assert.equal(findDocumentNode(null, 7), undefined, '非对象文档不抛异常')
})

/* ─────────────── 构件 id 索引 ─────────────── */

test('membersById：同 id 取第一个，缺失返回 undefined，非法 id 跳过', () => {
  const first = { id: 7, kind: 'frame', name: 'first' }
  const second = { id: 7, kind: 'frame', name: 'second' }
  const document = {
    members: [
      first,
      second,
      { id: '8', kind: 'frame' },
      { id: Number.NaN, kind: 'frame' },
      { id: 0, kind: 'frame' },
      { id: -3, kind: 'frame' },
      { id: 9.5, kind: 'frame' },
      { id: 2, kind: 'surface' },
      { kind: 'frame' },
    ],
  }
  const index = membersById(document)
  assert.equal(index.get(7), first, '同 id 保留文档里第一个（与 find 一致）')
  assert.notEqual(index.get(7), second)
  assert.equal(index.has(8), false, '字符串 id 不是数字 id')
  assert.equal(index.has(Number.NaN), false)
  assert.equal(index.has(0), false)
  assert.equal(index.has(-3), false)
  assert.equal(index.has(9.5), false)
  assert.equal(index.get(2)?.kind, 'surface')
  assert.equal(index.get(999), undefined, '缺失 id 返回 undefined')
  assert.equal(membersById(document), index, '同一文档复用同一张索引')
  assert.equal(membersById(null).size, 0, '非对象文档不抛异常')
})

/* ─────────────── 端点锚点索引 ─────────────── */

test('endpointAnchorsAt：按 joint 身份取端点锚，顺序与 v6 口径一致', () => {
  const document = anchorFixture()
  const origin = jointOf(document, [0, 0, 0])
  const shared = jointOf(document, SHARED)
  const zero = jointOf(document, ZERO_LENGTH)
  const solidLast = jointOf(document, [0, 1, 1])
  const surfaceMid = jointOf(document, [6, 0, 0])
  assert.ok(
    [origin, shared, zero, solidLast, surfaceMid].every((id) => id !== undefined),
    '夹具的 joint 必须齐全',
  )

  // 零长构件：i / j 同一个 joint，两个锚点、i 在前。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, zero)), ['2:i', '2:j'])
  // 共享端点：按 member id 升序（1 的 i 在 3 的 j 之前）。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, shared)), ['1:i', '3:j'])
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, origin)), ['3:i', '4:i', '5:i'])
  // 体块的 j 端 = vertices[last]。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, solidLast)), ['5:j'])
  // 面的 i / j 端按 v6 的 points = [corners[0], corners[2]]：corners[1] 不是端点。
  assert.deepEqual(endpointAnchorsAt(document, surfaceMid), [])
  assert.deepEqual(endpointAnchorsAt(document, 99999), [])
})

test('endpointAnchorsAt：非法 joint id 返回空数组，不抛异常', () => {
  const document = anchorFixture()
  for (const value of [undefined, null, [0, 0, 0], Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(endpointAnchorsAt(document, value), [])
  }
  assert.deepEqual(endpointAnchorsAt(null, 1), [])
})

test('endpointAnchorsAt：返回数组是副本，调用方修改不污染缓存', () => {
  const document = anchorFixture()
  const origin = jointOf(document, [0, 0, 0])
  const first = endpointAnchorsAt(document, origin)
  const second = endpointAnchorsAt(document, origin)
  assert.notEqual(first, second, '每次查询返回新数组')
  assert.deepEqual(anchorLabels(first), ['3:i', '4:i', '5:i'])

  first.length = 0
  first.push({ member: { id: 999 }, end: 'i' })
  const third = endpointAnchorsAt(document, origin)
  assert.deepEqual(anchorLabels(third), ['3:i', '4:i', '5:i'])
  assert.notEqual(third, second)
})

test('anchorByJointOf：每个 joint 的归一化锚（member id 最小、i 优先）', () => {
  const document = anchorFixture()
  const shared = jointOf(document, SHARED)
  const byJoint = anchorByJointOf(document)
  assert.deepEqual(byJoint.get(shared), { memberId: 1, end: 'i' })
  const zero = jointOf(document, ZERO_LENGTH)
  assert.deepEqual(byJoint.get(zero), { memberId: 2, end: 'i' })
})

test('endpointPointOf：按 member.joints 首末取坐标（面取 corners[0] / corners[2]）', () => {
  const document = v7Fixture({
    members: [
      { id: 1, kind: 'frame', points: [[0, 0, 0], [0, 0, 3]] },
      {
        id: 2,
        kind: 'surface',
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 0, 1],
          [0, 0, 1],
        ],
      },
      { id: 3, kind: 'solid', vertices: HEX_CUBE },
      { id: 4, kind: 'frame' },
    ],
  })
  const member = (id) => document.members.find((candidate) => candidate.id === id)
  assert.deepEqual(endpointPointOf(document, member(1), 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(document, member(1), 'j'), [0, 0, 3])
  assert.deepEqual(endpointPointOf(document, member(2), 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(document, member(2), 'j'), [1, 0, 1])
  assert.deepEqual(memberEndpointPoints(document, member(3)), [
    [0, 0, 0],
    [0, 1, 1],
  ])
  assert.equal(endpointPointOf(document, member(4), 'i'), undefined)
  // 畸形：null / 缺 joints。
  assert.equal(endpointPointOf(document, null, 'i'), undefined)
  assert.equal(memberEndJointIds({ kind: 'frame' }), undefined)
})

test('documentNodesOf：端点 / 内部连接点 / 支座 / Link 的反向引用', () => {
  const document = v7Fixture({
    members: [
      { id: 1, kind: 'frame', points: [[0, 0, 0], [0, 0, 4]] },
      { id: 2, kind: 'frame', points: [[3, 0, 0], [3, 0, 4]] },
    ],
    links: [{ id: 9, positions: [[0, 0, 0], [3, 0, 0]], stiffness: [1, 0, 0, 0, 0, 0] }],
    supports: [{ id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
  })
  // 加一个内部连接点（T 形）：它不属于构件端点，但引用它的构件要算进 memberIds。
  const tJoint = document.joints.length + 1
  document.joints = [...document.joints, { id: tJoint, coords: [0, 0, 2] }]
  document.nextJointId = tJoint + 1
  document.members = document.members.map((member) =>
    member.id === 1 ? { ...member, interiorJoints: [tJoint] } : member,
  )

  const nodes = documentNodesOf(document).nodes
  const node = (point) => findNode(nodes, jointOf(document, point))
  assert.equal(node([0, 0, 0])?.hasSupport, true)
  assert.equal(node([0, 0, 0])?.support?.preset, 'fixed')
  assert.deepEqual(node([0, 0, 0])?.linkIds, [9])
  assert.deepEqual(node([0, 0, 2])?.memberIds, [1], '内部连接点也算构件引用')
  const isolated = nodes.find(
    (candidate) => candidate.memberIds.length === 0 && candidate.linkIds.length === 0,
  )
  assert.ok(isolated === undefined, '本夹具没有孤立 joint')
})

/* ─────────────── 选择目标解析（v7） ─────────────── */

function selectionFixture() {
  return v7Fixture({
    members: [
      { id: 2, kind: 'surface', corners: [[0, 0, 0], [6, 0, 0], [6, 0, 4], [0, 0, 4]] },
      { id: 1, kind: 'frame', points: [[0, 0, 0], SHARED] },
      { id: 3, kind: 'frame', points: [SHARED, [6, 0, 4]] },
      { id: 4, kind: 'solid', vertices: HEX_CUBE },
      { id: 6, kind: 'frame' },
    ],
    links: [],
    supports: [],
  })
}

test('resolveSelectionTargets：按 joint id 解析，构件按种类分类', () => {
  const document = selectionFixture()
  const originId = jointOf(document, [0, 0, 0])
  const surfaceEndId = jointOf(document, [6, 0, 0])
  const sharedId = jointOf(document, SHARED)
  const middleVertexId = jointOf(document, [1, 0, 0])
  assert.ok([originId, surfaceEndId, sharedId, middleVertexId].every((id) => id !== undefined))

  const nodal = resolveSelectionTargets(
    document,
    {
      members: [1, 2, 3, 4, 6, 999, 0, '2', Number.NaN],
      nodes: [originId, surfaceEndId, sharedId, middleVertexId, 99],
    },
    'nodal',
  )
  // v7：结点荷载 / 强制位移的目标一律是 **joint id**（ADR-0057：没有位置概念），
  // 构件选择不是目标，显式计入跳过；构件 / 面不会留在 memberIds / surfaceIds 里。
  assert.deepEqual(nodal.targets.memberIds, [])
  assert.deepEqual(nodal.targets.surfaceIds, [])
  assert.deepEqual(
    [...nodal.targets.jointIds].sort((left, right) => left - right),
    [originId, sharedId].sort((left, right) => left - right),
  )
  // 构件 1 / 2 / 3 / 4 / 6（有 id 的全部 5 个）都不是节点荷载目标 → 跳过 5 个；
  // 节点里只有 origin / shared 是构件端点（middleVertex 不是端点、99 不存在）。
  assert.equal(nodal.compatible, 2)
  assert.equal(nodal.skipped, 9)
  assert.deepEqual(nodal.notes, [], '节点荷载没有"规范化锚点"，不再产生说明')

  const line = resolveSelectionTargets(document, { members: [1, 4, 999], nodes: [originId] }, 'line')
  assert.deepEqual(line.targets.memberIds, [1])
  assert.deepEqual(line.targets.surfaceIds, [])
  assert.equal(line.skipped, 3, '不兼容构件 4 / 缺失 999 / 节点选择对线荷载无入口')

  const empty = resolveSelectionTargets(document, { members: [], nodes: [] }, 'nodal')
  assert.equal(empty.compatible, 0)
  assert.equal(empty.reason, noCompatibleSelectionText('nodal'))
})

test('resolveSelectionTargets：畸形输入不抛异常', () => {
  assert.doesNotThrow(() => resolveSelectionTargets(null, null, 'nodal'))
  assert.doesNotThrow(() =>
    resolveSelectionTargets({ members: [null, 1] }, { members: [null], nodes: [null] }, 'line'),
  )
})

test('membersOfSelection：同 id 取第一个、缺失 / 非正整数跳过、顺序与输入一致', () => {
  const first = { id: 7, kind: 'frame', name: 'first' }
  const second = { id: 7, kind: 'frame', name: 'second' }
  const surface = { id: 2, kind: 'surface' }
  const document = {
    members: [
      first,
      second,
      surface,
      { id: '8', kind: 'frame' },
      { id: Number.NaN, kind: 'frame' },
      { id: 0, kind: 'frame' },
      { id: -3, kind: 'frame' },
      { id: 2.5, kind: 'frame' },
    ],
  }
  assert.deepEqual(
    membersOfSelection(document, [7, '8', Number.NaN, 0, -3, 2.5, 2, 7, 999]),
    [first, surface, first],
  )
  assert.deepEqual(membersOfSelection(document, [2, 7]), [surface, first])
  assert.deepEqual(membersOfSelection(document, null), [])
  assert.deepEqual(membersOfSelection(null, [7]), [])
})

/* ─────────────── 指定命令的选择快照 ─────────────── */

test('assignSelectionOf：构件 / 结点 / 连接主选中、重复 id 去重、缺文档不抛', () => {
  const document = sampleDocument()
  // v7：Link 在 members 里（`kind: 'link'`），不是独立 `document.links`。
  document.members = [
    ...document.members,
    { id: 99, kind: 'link', joints: [1, 2], stiffness: [1, 0, 0, 0, 0, 0] },
  ]

  const memberSelection = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'member', id: 2 },
      selectionSet: { members: [2, 1, 2], nodes: [] },
    },
  })
  assert.deepEqual(memberSelection.memberIds, [2, 1], '重复 id 去重，主选中不重复追加')
  assert.deepEqual(memberSelection.nodeIds, [])
  assert.equal(memberSelection.link, undefined)

  const nodeSelection = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'node', id: 2 },
      selectionSet: { members: [], nodes: [2, 3, 2] },
    },
  })
  assert.deepEqual(nodeSelection.nodeIds, [2, 3])
  assert.deepEqual(
    nodeSelection.selectedNodes().map((node) => node.id),
    [2, 3],
  )

  const linkSelection = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'link', id: 99 },
      selectionSet: { members: [], nodes: [] },
    },
  })
  assert.equal(linkSelection.link?.id, 99)
  assert.deepEqual(linkSelection.nodeIds, [])

  const missingDocument = assignSelectionOf({
    state: {
      document: null,
      selection: { kind: 'node', id: 1 },
      selectionSet: { members: [1, 1], nodes: [1] },
    },
  })
  assert.deepEqual(missingDocument.memberIds, [1])
  assert.deepEqual(missingDocument.nodeIds, [1])
  assert.deepEqual(missingDocument.nodes, [], '缺文档时结点为空，不抛异常')
  assert.equal(missingDocument.link, undefined)
})

test('assignSelectionOf：结点列表按文档缓存', () => {
  const document = sampleDocument()
  const store = {
    state: {
      document,
      selection: null,
      selectionSet: { members: [], nodes: [2] },
    },
  }
  const first = assignSelectionOf(store)
  const second = assignSelectionOf(store)
  assert.equal(first.nodes, second.nodes, '同一文档的两次快照共享缓存结点数组')
  assert.equal(first.nodes, documentNodesOf(document).nodes, '缓存来源必须是 documentNodesOf')
})
