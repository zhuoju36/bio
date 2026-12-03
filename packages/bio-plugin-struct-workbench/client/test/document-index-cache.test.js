/**
 * 文档级派生缓存与索引（`nodes.js` P2 性能）。
 *
 * 10 万构件时 `deriveNodes` 是几百毫秒，`endpointAnchorsAt` / `members.find`
 * 每个结点 / 每个 id 都重扫全表。这里把"按文档身份缓存 + Map 索引"的契约钉住：
 *
 *  - 同一份文档只派生一次（同一数组实例）；内容相同但对象不同的文档各自派生；
 *  - `membersById` 与 `Array.prototype.find` 同语义：同 id 取第一个，非法 id 跳过；
 *  - `endpointAnchorsAt` 与测试内**独立写的一份全表扫描旧实现**逐项一致，
 *    且返回数组是副本——调用方改动不会污染缓存；
 *  - `resolveSelectionTargets` 在含共享端点 / 零长构件 / 缺 points 体块的夹具上，
 *    与同一份旧实现（`members.find` + 全表扫锚点）输出完全一致。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { assignSelectionOf } from '../assign-commands.js'
import { t } from '../i18n.js'
import { memberKindLabel } from '../labels.js'
import {
  SPAN_POINT_TYPE,
  endLabelKey,
  loadTypeLabel,
  memberAcceptsLoad,
  membersOfSelection,
  noCompatibleSelectionText,
  resolveSelectionTargets,
} from '../load-target.js'
import {
  deriveNodes,
  derivedNodesOf,
  endpointAnchorsAt,
  endpointPointOf,
  findNode,
  memberAnchorPoints,
  membersById,
  nodeKey,
  nodesByKeyOf,
  readPoint,
} from '../nodes.js'
import { sampleDocument } from './fixtures.js'

/** 共享端点：构件 3 的 j 端与构件 1 的 i 端。 */
const SHARED = [0, 0, 4]
/** 零长构件：i / j 同一坐标，两个锚点都要出现。 */
const ZERO_LENGTH = [2, 2, 2]

/** 缺 `points` 的体块：P5.1 的合法写法，端点回退到 `vertices[0]` / `vertices[last]`。 */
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
 * 锚点索引夹具：共享端点、零长构件、同坐标多构件、缺 points 体块、
 * 非法 id / 无点的构件各一处。
 */
function anchorFixture() {
  return {
    members: [
      { id: 3, kind: 'frame', points: [[0, 0, 0], SHARED] },
      { id: 1, kind: 'frame', points: [SHARED, [6, 0, 4]] },
      { id: 2, kind: 'frame', points: [ZERO_LENGTH, ZERO_LENGTH] },
      { id: 5, kind: 'solid', vertices: HEX_CUBE },
      { id: 4, kind: 'surface', points: [[0, 0, 0], [6, 0, 0]] },
      { id: 6, kind: 'frame' },
      { id: 0, kind: 'frame', points: [[0, 0, 0], [1, 0, 0]] },
    ],
  }
}

function anchorLabels(anchors) {
  return anchors.map((anchor) => `${String(anchor.member.id)}:${anchor.end}`)
}

/* ─────────────── 旧实现（改动前算法，作为独立参考） ─────────────── */

/** 旧实现：`Array.prototype.find` 按 id 找构件（同 id 第一个）。 */
function legacyMemberById(document, id) {
  const members = Array.isArray(document?.members) ? document.members : []
  return members.find((candidate) => candidate?.id === id)
}

function legacyEndpointPointOf(member, end) {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length === 0) return undefined
  return readPoint(end === 'j' ? anchors[anchors.length - 1] : anchors[0])
}

/** 旧实现：每次查询全表扫描构件、重新算 nodeKey。 */
function legacyEndpointAnchorsAt(document, point) {
  const wanted = readPoint(point)
  if (wanted === undefined) return []
  let key
  try {
    key = nodeKey(wanted)
  } catch {
    return []
  }
  const members = Array.isArray(document?.members) ? document.members : []
  const anchors = []
  for (const member of members) {
    const id = member?.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    for (const end of ['i', 'j']) {
      const endpoint = legacyEndpointPointOf(member, end)
      if (endpoint === undefined) continue
      if (nodeKey(endpoint) !== key) continue
      anchors.push({ member, end })
    }
  }
  anchors.sort((left, right) => {
    if (left.member.id !== right.member.id) return left.member.id - right.member.id
    return left.end === right.end ? 0 : left.end === 'i' ? -1 : 1
  })
  return anchors
}

const SELECTION_KIND_KEYS = { frame: 'frames', surface: 'surfaces', solid: 'solids' }

function legacyCountSelection(document, selectionSet) {
  const counts = { frames: 0, surfaces: 0, solids: 0, nodes: 0, unknown: 0 }
  const members = Array.isArray(document?.members) ? document.members : []
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = legacyMemberById(document, id)
    const key = SELECTION_KIND_KEYS[member?.kind]
    if (key === undefined) {
      counts.unknown += 1
      continue
    }
    counts[key] += 1
  }
  const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  for (const id of nodeIds) {
    if (typeof id === 'number' && Number.isInteger(id) && id >= 0) counts.nodes += 1
  }
  return counts
}

function legacyMemberIdsText(memberIds) {
  const ids = (Array.isArray(memberIds) ? memberIds : []).filter(
    (id) => typeof id === 'number' && Number.isInteger(id) && id > 0,
  )
  return ids.length === 0 ? '' : ids.map((id) => `#${String(id)}`).join('、')
}

function legacyNodeProblemText(problem) {
  if (problem.reason === 'node-missing') {
    return t('workbench.loads.target.node-missing', { node: String(problem.nodeId ?? '?') })
  }
  if (problem.reason === 'not-loadable') {
    return t('workbench.loads.target.node-solid', {
      node: String(problem.nodeId ?? '?'),
      members: legacyMemberIdsText(problem.memberIds),
    })
  }
  if (problem.reason === 'not-an-endpoint') {
    return t('workbench.loads.target.node-not-endpoint', {
      node: String(problem.nodeId ?? '?'),
      members: legacyMemberIdsText(problem.memberIds),
    })
  }
  return t('workbench.loads.target.node-link-only', {
    node: String(problem.nodeId ?? '?'),
    links: legacyMemberIdsText(problem.linkIds),
  })
}

function legacyResolveNodeAnchor(document, nodeId, type = 'nodal') {
  const wanted = Number(nodeId)
  if (!Number.isInteger(wanted) || wanted < 0) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  const node = findNode(deriveNodes(document).nodes, wanted)
  if (node === undefined) {
    return { ok: false, reason: 'node-missing', node: undefined, nodeId: wanted, memberIds: [], linkIds: [] }
  }
  const allAnchors = legacyEndpointAnchorsAt(document, node.point)
  const anchors = allAnchors.filter((anchor) => memberAcceptsLoad(anchor.member.kind, type))
  const memberIds = Array.isArray(node.memberIds) ? node.memberIds : []
  const linkIds = Array.isArray(node.linkIds) ? node.linkIds : []
  if (anchors.length > 0) {
    const first = anchors[0]
    return { ok: true, node, anchors, memberId: first.member.id, end: first.end }
  }
  if (allAnchors.length > 0) {
    return { ok: false, reason: 'not-loadable', node, nodeId: wanted, memberIds, linkIds }
  }
  if (memberIds.length > 0) {
    return { ok: false, reason: 'not-an-endpoint', node, nodeId: wanted, memberIds, linkIds }
  }
  return { ok: false, reason: 'link-only', node, nodeId: wanted, memberIds, linkIds }
}

/** 旧实现：选择快照 → 施加目标（`members.find` + 全表扫锚点）。 */
function legacyResolveSelectionTargets(document, selectionSet, type) {
  const counts = legacyCountSelection(document, selectionSet)
  const targets = { memberIds: [], surfaceIds: [], joints: [] }
  const skippedReasons = []
  const notes = []
  let compatible = 0
  let skipped = 0
  let isolated = 0
  const memberIds = Array.isArray(selectionSet?.members) ? selectionSet.members : []
  for (const id of memberIds) {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const member = legacyMemberById(document, id)
    if (member === undefined) {
      skipped += 1
      skippedReasons.push(t('workbench.loads.target.member-missing', { id: String(id) }))
      continue
    }
    const accepts =
      type === SPAN_POINT_TYPE
        ? member.kind === 'frame'
        : memberAcceptsLoad(member.kind, type)
    if (!accepts) {
      skipped += 1
      skippedReasons.push(
        t('workbench.loads.target.incompatible', {
          kind: memberKindLabel(member),
          id: String(id),
          type: loadTypeLabel(type),
        }),
      )
      continue
    }
    if (member.kind === 'surface') targets.surfaceIds.push(id)
    else targets.memberIds.push(id)
    compatible += 1
  }
  const nodeIds = Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []
  if (type === 'nodal' || type === 'displacement' || type === SPAN_POINT_TYPE) {
    for (const nodeId of nodeIds) {
      if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId < 0) continue
      if (type === SPAN_POINT_TYPE) {
        skipped += 1
        continue
      }
      const anchor = legacyResolveNodeAnchor(document, nodeId, type)
      if (!anchor.ok) {
        skipped += 1
        if (anchor.reason === 'link-only') isolated += 1
        skippedReasons.push(legacyNodeProblemText(anchor))
        continue
      }
      targets.joints.push([...anchor.node.point])
      compatible += 1
      if (anchor.anchors.length > 1) {
        notes.push(
          t('workbench.loads.target.node-normalized', {
            node: String(nodeId),
            count: String(anchor.anchors.length),
            member: String(anchor.memberId),
            end: t(endLabelKey(anchor.end)),
          }),
        )
      }
    }
  } else if (counts.nodes > 0) {
    skipped += counts.nodes
    skippedReasons.push(
      t('workbench.loads.target.node-not-applicable', {
        node: '选中节点',
        members: '—',
        type: loadTypeLabel(type),
      }),
    )
  }

  const reason =
    compatible > 0
      ? ''
      : type === SPAN_POINT_TYPE
        ? t('workbench.loads.select.span-point-empty')
        : noCompatibleSelectionText(type)

  return { targets, counts, compatible, skipped, skippedReasons, notes, isolated, reason }
}

/* ─────────────── 派生结点缓存 ─────────────── */

test('derivedNodesOf：同一份文档只派生一次，内容相同的另一份文档各自派生', () => {
  const document = sampleDocument()
  const first = derivedNodesOf(document)
  const second = derivedNodesOf(document)
  assert.equal(first, second, '同一文档必须返回同一结果实例')
  assert.equal(first.nodes, second.nodes)
  assert.deepEqual(first, deriveNodes(document), '缓存结果与直接派生完全一致')

  const twin = sampleDocument()
  assert.notEqual(twin, document)
  const twinResult = derivedNodesOf(twin)
  assert.notEqual(twinResult, first, '不同文档对象不能共享缓存')
  assert.deepEqual(twinResult, first, '内容相同的文档结果深度相等')
})

test('derivedNodesOf：null / undefined 不缓存也不抛异常', () => {
  assert.deepEqual(derivedNodesOf(null), { nodes: [] })
  assert.deepEqual(derivedNodesOf(undefined), { nodes: [] })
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

test('endpointAnchorsAt：与全表扫描的旧实现逐项一致', () => {
  const document = anchorFixture()
  const points = [
    [0, 0, 0],
    SHARED,
    ZERO_LENGTH,
    [0, 1, 1],
    [6, 0, 0],
    [1, 0, 0],
    // 1e-6 m 容差内的同桶坐标。
    [0, 0, 4e-7],
    // 没有锚点的坐标。
    [9, 9, 9],
  ]
  for (const point of points) {
    const actual = endpointAnchorsAt(document, point)
    const legacy = legacyEndpointAnchorsAt(document, point)
    assert.equal(
      actual.length,
      legacy.length,
      `锚点数量不一致（${JSON.stringify(point)}）`,
    )
    assert.deepEqual(anchorLabels(actual), anchorLabels(legacy), JSON.stringify(point))
    for (let index = 0; index < actual.length; index += 1) {
      assert.equal(actual[index].member, legacy[index].member, '必须是同一批构件对象')
      assert.equal(actual[index].end, legacy[index].end)
    }
  }

  // 零长构件：i / j 同坐标，两个锚点、i 在前。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, ZERO_LENGTH)), ['2:i', '2:j'])
  // 共享端点：按 member id 升序（1 的 i 在 3 的 j 之前）。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, SHARED)), ['1:i', '3:j'])
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, [0, 0, 0])), ['3:i', '4:i', '5:i'])
  // 缺 points 的体块回退到 vertices[last]；非法 id 的构件不参与索引。
  assert.deepEqual(anchorLabels(endpointAnchorsAt(document, [0, 1, 1])), ['5:j'])
  assert.deepEqual(endpointAnchorsAt(document, [9, 9, 9]), [])
})

test('endpointAnchorsAt：非法 point 返回空数组，不抛异常', () => {
  const document = anchorFixture()
  assert.deepEqual(endpointAnchorsAt(document, undefined), [])
  assert.deepEqual(endpointAnchorsAt(document, null), [])
  assert.deepEqual(endpointAnchorsAt(document, [0, 0]), [])
  assert.deepEqual(endpointAnchorsAt(document, [Number.NaN, 0, 0]), [])
  assert.deepEqual(endpointAnchorsAt(document, [Number.POSITIVE_INFINITY, 0, 0]), [])
  assert.deepEqual(endpointAnchorsAt(null, [0, 0, 0]), [])
})

test('endpointAnchorsAt：返回数组是副本，调用方修改不污染缓存', () => {
  const document = anchorFixture()
  const first = endpointAnchorsAt(document, [0, 0, 0])
  const second = endpointAnchorsAt(document, [0, 0, 0])
  assert.notEqual(first, second, '每次查询返回新数组')
  assert.deepEqual(anchorLabels(first), ['3:i', '4:i', '5:i'])

  // 改副本（截断 / 追加 / 反转）不得影响下一次查询。
  first.length = 0
  first.push({ member: { id: 999 }, end: 'i' })
  first.reverse()
  const third = endpointAnchorsAt(document, [0, 0, 0])
  assert.deepEqual(anchorLabels(third), ['3:i', '4:i', '5:i'])
  assert.notEqual(third, second)
})

test('endpointPointOf：从 nodes.js 导出，体块缺 points 仍回退 vertices', () => {
  assert.deepEqual(endpointPointOf({ id: 1, kind: 'solid', vertices: HEX_CUBE }, 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf({ id: 1, kind: 'solid', vertices: HEX_CUBE }, 'j'), [0, 1, 1])
  assert.equal(endpointPointOf({ id: 2, kind: 'frame' }, 'i'), undefined)
})

test('endpointAnchorsAt：点不是任何构件端点（面中间角点 / 纯孤立点）返回空数组', () => {
  const document = {
    members: [
      // 面构件的端点是首末 `points`；`corners` 的中间角点也是派生结点，但不是端点。
      {
        id: 1,
        kind: 'surface',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        corners: [
          [3, 0, 0],
          [3, 2, 0],
        ],
      },
    ],
  }
  // 角点确实在派生结点表里：这条断言区分"结点存在但端点不匹配"与"查不到结点"。
  const nodes = derivedNodesOf(document).nodes
  assert.ok(nodes.some((node) => node.point[0] === 3 && node.point[1] === 0))
  assert.deepEqual(endpointAnchorsAt(document, [3, 0, 0]), [], '中间角点不是端点')
  assert.deepEqual(endpointAnchorsAt(document, [3, 2, 0]), [], '中间角点不是端点')
  // 纯孤立点：任何构件都不经过它，连派生结点都没有。
  assert.deepEqual(endpointAnchorsAt(document, [9, 9, 9]), [])
})

test('endpointAnchorsAt：结点上构件端点读不到坐标时跳过，不抛异常', () => {
  const document = {
    members: [
      // `points` 非空但首末读不出坐标：`memberAnchorPoints` 以 points 为准、不回退
      // vertices，所以 i/j 都读不到；vertices 仍然是派生结点（memberIds 含 1）。
      { id: 1, kind: 'solid', points: [null, null], vertices: HEX_CUBE },
    ],
  }
  const node = derivedNodesOf(document).nodes.find(
    (item) => item.point[0] === 0 && item.point[1] === 0 && item.point[2] === 1,
  )
  assert.ok(node !== undefined, '体块顶点必须仍是派生结点')
  assert.deepEqual(node.memberIds, [1], '结点上确实挂着该构件')
  assert.doesNotThrow(() => endpointAnchorsAt(document, [0, 0, 1]))
  assert.deepEqual(endpointAnchorsAt(document, [0, 0, 1]), [])
})

test('nodesByKeyOf：与 derivedNodesOf 共用同一份派生缓存（不额外遍历）', () => {
  const document = anchorFixture()
  const byKey = nodesByKeyOf(document)
  assert.equal(nodesByKeyOf(document), byKey, '同一文档复用同一张索引')
  const { nodes } = derivedNodesOf(document)
  assert.equal(byKey.size, nodes.length)
  for (const node of nodes) {
    assert.equal(byKey.get(nodeKey(node.point)), node, '索引指向同一批结点实例')
  }
  assert.equal(nodesByKeyOf(null).size, 0, '非对象文档不抛异常')
})

/* ─────────────── 选择目标解析的语义等价 ─────────────── */

/**
 * 选择目标夹具：共享端点、零长构件、缺 points 体块、面构件、无点构件。
 *
 * 派生结点按"构件顺序 + 控制点顺序"首次出现编号；测试不猜下标，按坐标反查 id。
 */
function selectionFixture() {
  return {
    members: [
      { id: 2, kind: 'surface', points: [[0, 0, 0], [6, 0, 0]] },
      { id: 1, kind: 'frame', points: [[0, 0, 0], SHARED] },
      { id: 3, kind: 'frame', points: [SHARED, [6, 0, 4]] },
      { id: 4, kind: 'solid', vertices: HEX_CUBE },
      { id: 6, kind: 'frame' },
    ],
    links: [],
    supports: [],
  }
}

test('resolveSelectionTargets：与旧版 members.find + 全表扫实现逐字段一致', () => {
  const document = selectionFixture()

  // 派生结点 id 不是持久身份，按坐标反查（避免测试自己猜下标）。
  const nodes = derivedNodesOf(document).nodes
  const idOfPoint = (point) =>
    nodes.find(
      (node) =>
        node.point[0] === point[0] && node.point[1] === point[1] && node.point[2] === point[2],
    )?.id
  const originId = idOfPoint([0, 0, 0])
  const surfaceEndId = idOfPoint([6, 0, 0])
  const sharedId = idOfPoint(SHARED)
  const middleVertexId = idOfPoint([1, 0, 0])
  const solidEndId = idOfPoint([0, 1, 1])
  assert.equal(
    [originId, surfaceEndId, sharedId, middleVertexId, solidEndId].filter((id) => id === undefined)
      .length,
    0,
    '夹具的派生结点必须齐全',
  )

  const cases = [
    {
      type: 'nodal',
      selectionSet: {
        members: [1, 2, 3, 4, 6, 999, 0, '2', Number.NaN],
        nodes: [originId, surfaceEndId, sharedId, middleVertexId, solidEndId, 99],
      },
    },
    { type: 'displacement', selectionSet: { members: [2], nodes: [sharedId] } },
    { type: 'line', selectionSet: { members: [1, 4, 999], nodes: [originId, surfaceEndId] } },
    { type: 'surface', selectionSet: { members: [2, 3], nodes: [originId] } },
    { type: 'nodal', selectionSet: { members: [], nodes: [] } },
  ]

  for (const item of cases) {
    assert.deepEqual(
      resolveSelectionTargets(document, item.selectionSet, item.type),
      legacyResolveSelectionTargets(document, item.selectionSet, item.type),
      `type=${item.type}`,
    )
  }
})

/* ─────────────── 选择 id → 构件列表（荷载对话框多选） ─────────────── */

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
  // 同 id 取第一个；字符串 / NaN / 0 / 负数 / 小数 id 跳过；缺失 id 跳过。
  assert.deepEqual(
    membersOfSelection(document, [7, '8', Number.NaN, 0, -3, 2.5, 2, 7, 999]),
    [first, surface, first],
  )
  // 顺序跟输入走（不是文档顺序）。
  assert.deepEqual(membersOfSelection(document, [2, 7]), [surface, first])
  // 非数组输入不抛异常。
  assert.deepEqual(membersOfSelection(document, null), [])
  assert.deepEqual(membersOfSelection(null, [7]), [])
})

/* ─────────────── 指定命令的选择快照 ─────────────── */

test('assignSelectionOf：构件 / 结点 / 连接主选中、重复 id 去重、缺文档不抛', () => {
  const document = sampleDocument()
  document.links = [{ id: 3, kind: 'rigid', positions: [[0, 0, 0], [1, 0, 0]] }]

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
  // membersOfKinds 仍按文档顺序过滤（与选择顺序无关）。
  assert.deepEqual(
    memberSelection.membersOfKinds(['frame']).map((member) => member.id),
    [1, 2],
  )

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
    '结点列表按派生顺序过滤',
  )

  const linkSelection = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'link', id: 3 },
      selectionSet: { members: [], nodes: [] },
    },
  })
  assert.equal(linkSelection.link?.id, 3)
  assert.deepEqual(linkSelection.memberIds, [])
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
  assert.deepEqual(missingDocument.nodes, [], '缺文档时派生结点为空，不抛异常')
  assert.equal(missingDocument.link, undefined)
})

test('assignSelectionOf：结点列表读的是按文档缓存的派生结果', () => {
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
  assert.equal(first.nodes, derivedNodesOf(document).nodes, '缓存来源必须是 derivedNodesOf')
  assert.equal(first.nodes, first.nodes, '同一快照重复读取返回同一数组')
})
