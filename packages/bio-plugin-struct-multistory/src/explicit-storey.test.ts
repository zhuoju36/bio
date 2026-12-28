import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  Group,
  GroupV7,
  JsonValue,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import {
  explicitStoreyJointIds,
  explicitStoreyMemberIds,
  isExplicitStoreyGroup,
  parseStoreyAttribute,
  proposeExplicitStoreys,
  storeyAttributeOf,
  storeyGroups,
  storeyMembers,
  storeyNodeSets,
  storeyTowerKeyOf,
  suggestStoreyGeometry,
} from './storey.ts'

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '显式楼层测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 1000,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(document).document
}

function frame(id: number, points: readonly Point3[], groupIds?: readonly number[]): CoordinateMemberV8 {
  return { id, kind: 'frame', points, ...(groupIds === undefined ? {} : { groupIds }) }
}

function explicitGroup(
  id: number,
  name: string,
  storey: JsonValue,
  extra: Partial<Group> = {},
): Group {
  return {
    id,
    kind: 'selection',
    name,
    membership: 'explicit',
    attributes: { color: '#4CC2FF', storey },
    ...extra,
  }
}

function modelOf(doc: ProjectDocumentV8): AnalysisModel {
  return {
    dofs: 6,
    nodes: doc.joints.map((joint) => ({ id: joint.id, coords: joint.coords })),
    elements: [],
  }
}

function groupOf(doc: ProjectDocumentV8, id: number): GroupV7 {
  const group = doc.groups.find((candidate) => candidate.id === id)
  assert.ok(group, `缺少分组 ${id}`)
  return group
}

test('parseStoreyAttribute：合法对象归一化；缺字段 / 非有限数 / 负层高 / 坏塔号都给出可操作原因', () => {
  assert.deepEqual(parseStoreyAttribute({ elevation: 3, height: 4, tower: ' T1 ', order: 2 }), {
    ok: true,
    value: { elevation: 3, height: 4, tower: 'T1', order: 2 },
  })
  assert.deepEqual(parseStoreyAttribute({ elevation: 0, height: 0 }), {
    ok: true,
    value: { elevation: 0, height: 0 },
  })
  for (const bad of [
    null,
    [],
    { height: 4 },
    { elevation: 0 },
    { elevation: Number.NaN, height: 4 },
    { elevation: 0, height: Number.POSITIVE_INFINITY },
    { elevation: 0, height: -1 },
    { elevation: 0, height: 4, tower: '' },
    { elevation: 0, height: 4, tower: [] },
    { elevation: 0, height: 4, order: Number.NaN },
  ]) {
    const parsed = parseStoreyAttribute(bad)
    assert.equal(parsed.ok, false, `应判非法：${JSON.stringify(bad)}`)
    if (!parsed.ok) assert.ok(parsed.reason.length > 0)
  }
})

test('storeyGroups：显式 attributes.storey（含待校验）与旧规则组都识别，未指定的显式组不混入', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 4]], [11, 13])],
    groups: [
      explicitGroup(11, '已指定显式', { elevation: 0, height: 4 }),
      explicitGroup(12, '未指定显式', {}, { attributes: { color: '#4CC2FF' } }),
      // storey 键存在但值非法：仍是"待校验的显式楼层"，必须被列出并报 skipped。
      explicitGroup(13, '非法显式', { elevation: 'bad' }),
      { id: 14, kind: 'storey', name: '规则层', attributes: { elevation: 0, height: 4 } },
      { id: 15, kind: 'span', name: '其它', attributes: {} },
    ],
  })
  assert.deepEqual(
    storeyGroups(doc).map((group) => group.id),
    [11, 13, 14],
  )
  assert.equal(isExplicitStoreyGroup(groupOf(doc, 11)), true)
  assert.equal(isExplicitStoreyGroup(groupOf(doc, 12)), false)
  assert.equal(storeyAttributeOf(groupOf(doc, 13)).ok, false)
  assert.equal(storeyAttributeOf(groupOf(doc, 12)).ok, false)
})

test('storeyMembers：显式楼层只取该组显式成员，不按全模型标高带抢入其它组构件', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      frame(2, [[5, 0, 0], [5, 0, 4]], [12]),
      frame(3, [[0, 0, 0], [5, 0, 0]]),
    ],
    groups: [
      explicitGroup(11, 'T1 首层', { elevation: 0, height: 4, tower: 'T1' }),
      explicitGroup(12, 'T2 首层', { elevation: 0, height: 4, tower: 'T2' }),
    ],
  })
  assert.deepEqual(storeyMembers(doc, groupOf(doc, 11)), [1])
  assert.deepEqual(storeyMembers(doc, groupOf(doc, 12)), [2])
  assert.deepEqual(explicitStoreyMemberIds(doc, groupOf(doc, 11)), [1])
  assert.deepEqual(explicitStoreyJointIds(doc, groupOf(doc, 11)), doc.members[0]?.joints ?? [])
  assert.equal(storeyTowerKeyOf(groupOf(doc, 11)), 'T1')
  assert.equal(storeyTowerKeyOf(groupOf(doc, 12)), 'T2')
})

test('suggestStoreyGeometry：按编组包含的所有 joint（含成员端点）推算 min/max/height', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 3]], [11]), frame(2, [[2, 0, 3], [2, 0, 6]], [11])],
    groups: [explicitGroup(11, '组', { elevation: 0, height: 0 })],
  })
  assert.deepEqual(suggestStoreyGeometry(doc, groupOf(doc, 11)), { elevation: 0, height: 6 })
})

test('proposeExplicitStoreys：按标高带生成显式方案（成员、节点、attributes.storey 元数据）', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]]),
      frame(2, [[0, 0, 4], [0, 0, 8]]),
      frame(3, [[2, 0, 4], [4, 0, 4]]),
    ],
  })
  const proposals = proposeExplicitStoreys(doc, { tower: 'T1' })
  assert.equal(proposals.length, 3)
  assert.deepEqual(
    proposals.map((item) => ({
      name: item.name,
      elevation: item.geometry.elevation,
      height: item.geometry.height,
      tower: item.tower,
      members: item.memberIds,
    })),
    [
      { name: 'T1-1层', elevation: 0, height: 4, tower: 'T1', members: [1] },
      { name: 'T1-2层', elevation: 4, height: 4, tower: 'T1', members: [2, 3] },
      { name: 'T1-3层', elevation: 8, height: 4, tower: 'T1', members: [] },
    ],
  )
  for (const proposal of proposals) assert.ok(proposal.jointIds.length >= 0)
  assert.equal(proposals[0]?.order, 1)
  // 容差变大让 4 m 内的相邻标高分不开时，方案数量随之变化（可调容差）。
  assert.equal(proposeExplicitStoreys(doc, { tower: 'T1', tolerance: 5 }).length, 2)
})

test('storeyNodeSets：多塔同标高互不串层（各自只在自己的显式节点作用域内取顶/底）', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      frame(2, [[10, 0, 0], [10, 0, 4]], [12]),
    ],
    groups: [
      explicitGroup(11, 'T1 首层', { elevation: 0, height: 4, tower: 'T1' }),
      explicitGroup(12, 'T2 首层', { elevation: 0, height: 4, tower: 'T2' }),
    ],
  })
  const model = modelOf(doc)
  const storeys = storeyGroups(doc)
  const tower1 = storeyNodeSets(doc, model, groupOf(doc, 11), storeys)
  const tower2 = storeyNodeSets(doc, model, groupOf(doc, 12), storeys)
  assert.ok(tower1 && tower2)
  assert.equal(tower1.topNodeIds.length, 1)
  assert.equal(tower1.bottomNodeIds.length, 1)
  assert.notDeepEqual(tower1.topNodeIds, tower2.topNodeIds)
  assert.equal(tower1.topProblem, undefined)
  assert.equal(tower1.bottomProblem, undefined)
})

test('storeyNodeSets：纯楼面（缺层底）只在同塔找更低楼层顶；不同塔同标高不得借用', () => {
  const doc = blankDocument({
    members: [
      // T1 首层柱（0-4）与二层楼面梁（标高 8，只有层顶节点）
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      frame(2, [[2, 0, 8], [4, 0, 8]], [13]),
      // T2 同标高纯楼面（没有更低楼层）
      frame(3, [[10, 0, 8], [12, 0, 8]], [14]),
    ],
    groups: [
      explicitGroup(11, 'T1 首层', { elevation: 0, height: 4, tower: 'T1' }),
      explicitGroup(13, 'T1 二层', { elevation: 4, height: 4, tower: 'T1' }),
      explicitGroup(14, 'T2 二层', { elevation: 4, height: 4, tower: 'T2' }),
    ],
  })
  const model = modelOf(doc)
  const storeys = storeyGroups(doc)
  const t1Upper = storeyNodeSets(doc, model, groupOf(doc, 13), storeys)
  assert.ok(t1Upper)
  assert.equal(t1Upper.topNodeIds.length, 2)
  assert.equal(t1Upper.bottomSource, 'previous-storey')
  const lowerTop = storeyNodeSets(doc, model, groupOf(doc, 11), storeys)?.topNodeIds ?? []
  assert.deepEqual(t1Upper.bottomNodeIds, lowerTop, '底参照必须来自同塔下一层的层顶节点')

  const t2Upper = storeyNodeSets(doc, model, groupOf(doc, 14), storeys)
  assert.ok(t2Upper)
  assert.equal(t2Upper.bottomNodeIds.length, 0, 'T2 不得借用 T1 同标高的节点')
  assert.match(t2Upper.bottomProblem ?? '', /缺少层底节点/)
  assert.match(t2Upper.bottomProblem ?? '', /同塔/)
})

test('storeyNodeSets：错层（下层顶与本层层底不吻合）不得借用，即使同塔且有更低楼层', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 3]], [21]),
      // 本层 elevation=5、height=3，层顶 8；下层却只有 0~3（层顶 3 != 5）。
      frame(2, [[2, 0, 8], [4, 0, 8]], [22]),
    ],
    groups: [
      explicitGroup(21, 'T1 首层', { elevation: 0, height: 3, tower: 'T1' }),
      explicitGroup(22, 'T1 错层', { elevation: 5, height: 3, tower: 'T1' }),
    ],
  })
  const model = modelOf(doc)
  const storeys = storeyGroups(doc)
  const upper = storeyNodeSets(doc, model, groupOf(doc, 22), storeys)
  assert.ok(upper)
  assert.equal(upper.topNodeIds.length, 2)
  assert.equal(upper.bottomNodeIds.length, 0, '下层顶 3 m 不能当 5 m 层底')
  assert.match(upper.bottomProblem ?? '', /缺少层底节点/)
})

test('storeyNodeSets：单塔最底层缺层底时可用标高处支座节点兜底', () => {
  const doc = blankDocument({
    members: [
      // 本层只有标高 8 的楼面水平构件；层底 5 m 没有组内节点。
      frame(1, [[0, 0, 8], [2, 0, 8]], [31]),
      // 不在组内的构件在标高 5 m 处带固定支座，作为底参照。
      frame(2, [[5, 0, 5], [5, 0, 8]]),
    ],
    supports: [
      {
        id: 1,
        target: { kind: 'member-end' as const, member: 2, end: 'i' as const },
        preset: 'fixed' as const,
      },
    ],
    groups: [explicitGroup(31, 'T1 上层', { elevation: 5, height: 3, tower: 'T1' })],
  })
  const model = modelOf(doc)
  const sets = storeyNodeSets(doc, model, groupOf(doc, 31), storeyGroups(doc))
  assert.ok(sets)
  assert.equal(sets.topNodeIds.length, 2)
  assert.equal(sets.bottomSource, 'support')
  assert.equal(sets.bottomNodeIds.length, 1)
  const supportNode = doc.joints.find((joint) => joint.support !== undefined)
  assert.ok(supportNode)
  assert.deepEqual(sets.bottomNodeIds, [supportNode.id])
  assert.equal(sets.bottomProblem, undefined)
})

test('storeyNodeSets：几何非法返回 undefined，非法原因包含具体字段', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 4]], [11])],
    groups: [explicitGroup(11, '坏层', { elevation: 0, height: -2 })],
  })
  const model = modelOf(doc)
  assert.equal(storeyNodeSets(doc, model, groupOf(doc, 11), storeyGroups(doc)), undefined)
  const parsed = storeyAttributeOf(groupOf(doc, 11))
  assert.equal(parsed.ok, false)
  if (!parsed.ok) assert.match(parsed.reason, /height=-2/)
})


test('未安装多高层特化时：显式 attributes.storey 组不报 group-kind-unknown，属性原样保留', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 4]], [11])],
    groups: [explicitGroup(11, '显式楼层', { elevation: 0, height: 4, tower: 'T1' })],
  })
  // 默认空特化注册表 = 没装多高层 Addon 的通用核视角。
  const report = validateProjectDocumentV8(doc)
  const codes = report.issues.map((issue) => issue.code)
  assert.equal(codes.includes('group-kind-unknown'), false)
  assert.equal(codes.includes('group-attributes-invalid'), false)
  const group = doc.groups.find((candidate) => candidate.id === 11)
  assert.deepEqual(group?.attributes['storey'], { elevation: 0, height: 4, tower: 'T1' })
})
