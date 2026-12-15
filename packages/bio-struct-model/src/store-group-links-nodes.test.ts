/**
 * P7.4 存储命令：编组成员扩展到**连接**与**节点引用**（v7 口径）。
 *
 * 覆盖决策点：
 *  1. assign / remove 可以一次处理 构件 + 连接 + 节点，且**只占一个撤销步**；
 *  2. 写入路径把节点成员收敛成 joint id：按结点身份去重（1 µm 容差）、升序；
 *  3. 删组在同一条命令里清掉构件与连接的 groupIds，并丢弃 jointIds（可撤销）；
 *  4. 删连接后组计数自然下降（成员关系只存对象一侧）；
 *  5. updateGroup 拒绝 explicit → resolved（含仅连接 / 仅节点引用的组）——
 *     节点引用的守卫仍在 store（`updateGroupV8`），连接成员的守卫迁到文档校验层；
 *  6. 非法输入（不存在的连接 / 坏坐标 / resolved 组带 jointIds）显式失败。
 *
 * v7 删掉了 `assignMembersToGroup` / `removeMembersFromGroup` 两个 store 方法
 * （成员关系只剩 `member.groupIds` 与 `group.jointIds` 两个真相源）。这里用
 * `test-support.ts` 的一次事务组合 helper 复现 v6 入口语义，并把节点坐标换成
 * joint id——v6 的"按 nodeKey 量化 / 排序"在 v7 由结点身份与升序 jointIds 承担。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates,
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  NODE_SNAP_TOLERANCE,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  DocumentMemberV8,
  GroupV7,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { changeGroupMembersFromNodeRefs as changeGroupMembers, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const MATERIAL = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })

function frame(id: number, x: number): CoordinateMemberV8 {
  return {
    id,
    kind: 'frame',
    name: `F${id}`,
    sectionId: 'sec-4',
    points: [
      [x, 0, 0],
      [x + 0.001, 4, 0],
    ],
  }
}

function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: 'P7.4 编组连接与节点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [frame(1, 0), frame(2, 2)],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [MATERIAL],
    groups: [],
    links: [
      {
        id: 6,
        positions: [
          [0, 0, 0],
          [0, 0, 3],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: false, slabInplaneStiffness: false },
    },
  }
}

function createStore(): StructModelStore {
  return StructModelStore.from(baseDocument())
}

function addExplicitGroup(store: StructModelStore, name = '编组 1'): number {
  return store.addGroupV8({ kind: 'zone', name, membership: 'explicit', attributes: {} })
}

/** v7 里连接是 `members` 中 `kind: 'link'` 的条目；按 id 读并核对种类。 */
function linkOf(store: StructModelStore, id: number): DocumentMemberV8 | undefined {
  const member = store.memberV8(id)
  return member?.kind === 'link' ? member : undefined
}

function groupOf(store: StructModelStore, id: number): GroupV7 | undefined {
  return store.getGroupV8(id)
}

/**
 * 编组节点成员（v7：jointIds）→ 坐标，按 `nodeKey` 排序后返回。
 *
 * v6 的 `Group.nodeRefs` 是一个"量化 + 升序"的坐标数组；v7 的真相是 joint id
 * 集合（升序）。这里按 v6 投影（`toV6View`）同一口径还原成坐标视图，让原断言
 * 仍然表达"节点成员是去重、有序的集合"。
 */
function nodeRefsOf(store: StructModelStore, id: number): readonly Point3[] {
  const jointIds = groupOf(store, id)?.jointIds ?? []
  const coords = jointIds.map((jointId) => {
    const joint = store.getJoint(jointId)
    if (joint === undefined) {
      throw new Error(`编组 ${id} 的 jointIds 引用了不存在的结点 ${jointId}`)
    }
    return joint.coords
  })
  return coords.sort((left, right) => nodeKey(left).localeCompare(nodeKey(right)))
}

function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

/* ────────────────────── 1. 一步撤销的三类成员 ────────────────────── */

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('assign：2 构件 + 1 连接 + 2 节点 = 一条撤销步，undo 全部回退、redo 全部恢复', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [1, 2], true, {
    linkIds: [6],
    nodeRefs: [
      [0, 0, 3],
      [0, 0, 0],
    ],
  })
  assert.deepEqual(store.memberV8(1)?.groupIds, [groupId])
  assert.deepEqual(store.memberV8(2)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  const jointIds = groupOf(store, groupId)?.jointIds ?? []
  assert.deepEqual(
    jointIds,
    [...jointIds].sort((left, right) => left - right),
    'jointIds 按升序规范化',
  )
  assert.deepEqual(
    nodeRefsOf(store, groupId).map((point) => nodeKey(point)),
    [nodeKey([0, 0, 0]), nodeKey([0, 0, 3])],
    '节点引用按 (x,y,z) 字典序还原（v7 存 joint id）',
  )

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.groupIds, undefined)
  assert.equal(store.memberV8(2)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.deepEqual(nodeRefsOf(store, groupId), [], '撤销一步就把三类成员一起回退')

  assert.equal(store.redo(), true)
  assert.deepEqual(store.memberV8(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 2)
})

test('assign 只给连接 / 只给节点也合法（不必凑一个构件 id）', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [], true, { linkIds: [6] })
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  changeGroupMembers(store, groupId, [], true, { nodeRefs: [[0, 0, 0]] })
  assert.equal(nodeRefsOf(store, groupId).length, 1)
  assert.equal(store.memberV8(1)?.groupIds, undefined, '没给的构件不应被写入')
})

test('remove：三类成员同时移除 = 一条撤销步', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [1], true, {
    linkIds: [6],
    nodeRefs: [[0, 0, 0]],
  })
  changeGroupMembers(store, groupId, [1], false, {
    linkIds: [6],
    nodeRefs: [[0, 0, 0]],
  })
  assert.equal(store.memberV8(1)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.deepEqual(nodeRefsOf(store, groupId), [])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 1)
})

test('节点引用写入：容差内重复只留一项、-0 归一、再写一次是无操作（不占撤销步）', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  // v7 的节点成员必须指向已存在的 joint：先在 0.3 处建一个结点。
  // (0,0,0) 与 (0,0,3) 已是 Link 6 的端点，直接复用。
  store.addJoint([0.3, 0, 0])
  changeGroupMembers(store, groupId, [], true, {
    nodeRefs: [
      [0.3, 0, 0],
      [0.3 + NODE_SNAP_TOLERANCE / 5, 0, 0],
      [-0, -0, -0],
    ],
  })
  const refs = nodeRefsOf(store, groupId)
  assert.equal(refs.length, 2)
  assert.equal(Object.is(refs[0]?.[0], 0), true)
  const before = JSON.stringify(store.getGroupV8(groupId))
  changeGroupMembers(store, groupId, [], true, { nodeRefs: [[0, 0, 0]] })
  assert.equal(JSON.stringify(store.getGroupV8(groupId)), before, '重复加入同一节点不改文档')
  assert.equal(store.undo(), true)
  assert.deepEqual(nodeRefsOf(store, groupId), [], 'undo 回到"没有节点成员"')
})

/* ────────────────────── 2. 删组 / 删连接级联 ────────────────────── */

test('removeGroup：清构件与连接的 groupIds、丢弃节点引用，一条命令可撤销', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [1, 2], true, {
    linkIds: [6],
    nodeRefs: [[0, 0, 3]],
  })
  store.removeGroup(groupId)
  assert.equal(store.memberV8(1)?.groupIds, undefined)
  assert.equal(store.memberV8(2)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.equal(store.getGroupV8(groupId), undefined)
  assert.equal(store.memberV8(1)?.id, 1, '构件本身保留（删组不是删构件）')
  assert.equal(linkOf(store, 6)?.id, 6, '连接本身保留')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 1)
})

test('删连接后组计数自然下降；连接 groupIds 随对象消失，不留悬空 id', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [], true, { linkIds: [6] })
  assert.equal(linkOf(store, 6)?.groupIds?.length, 1)
  store.removeMember(6)
  assert.equal(linkOf(store, 6), undefined)
  assert.equal(store.getGroupV8(groupId)?.id, groupId, '组本身不受影响')
  // 连接对象没了，组里不会留下"引用了不存在连接"的第二份成员表（成员只存对象侧）。
  assert.equal(
    store.membersV8().filter((member) => (member.groupIds ?? []).includes(groupId)).length,
    0,
    '组计数自然下降到 0，没有指向已删连接的成员关系',
  )
  assert.equal(
    Object.hasOwn(store.getGroupV8(groupId) ?? {}, 'linkIds'),
    false,
    'v7 编组不持有连接成员表（连接成员只在对象的 groupIds 上）',
  )
})

/* ────────────────────── 3. updateGroup 守卫 ────────────────────── */

test('updateGroup：仅连接成员时 explicit → resolved 被文档校验拒绝（v7 守卫在打开路径）', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [], true, { linkIds: [6] })
  const message = errorMessage(() =>
    store.updateGroupV8(groupId, {
      kind: 'zone',
      name: '编组 1',
      membership: 'resolved',
      attributes: {},
    }),
  )
  // v7 的 updateGroupV8 只管编组定义本身，不看成员对象的 groupIds；连接成员
  // 挂到 resolved 组的问题由打开路径的文档校验报 error（原 v6 store 直接拒绝）。
  assert.equal(message, '', '写入口不再拦截（守卫迁到校验层）')
  const opened = StructModelStore.open(store.documentV8(), { mode: 'editable' })
  const issues = opened.issues.filter((issue) => issue.code === 'link-group-not-explicit')
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'error')
  assert.match(issues[0]?.message ?? '', /连接 6/)
  assert.match(issues[0]?.message ?? '', /resolved/)
  assert.equal(opened.analysisBlocked, true, '带 error 的文档只能编辑、不能分析')
  assert.equal(store.getGroupV8(groupId)?.membership, 'resolved')
})

test('updateGroup：仅节点引用时 explicit → resolved 也被拒绝；清空后可改', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [], true, { nodeRefs: [[0, 0, 0]] })
  const jointId = groupOf(store, groupId)?.jointIds?.[0]
  assert.ok(jointId !== undefined)
  const message = errorMessage(() =>
    store.updateGroupV8(groupId, {
      kind: 'zone',
      name: '编组 1',
      membership: 'resolved',
      jointIds: [jointId],
      attributes: {},
    }),
  )
  assert.match(message, /explicit/)
  assert.equal(store.getGroupV8(groupId)?.membership, 'explicit', '失败的更新不写文档')
  assert.deepEqual(store.getGroupV8(groupId)?.jointIds, [jointId])

  changeGroupMembers(store, groupId, [], false, { nodeRefs: [[0, 0, 0]] })
  store.updateGroupV8(groupId, {
    kind: 'zone',
    name: '编组 1',
    membership: 'resolved',
    attributes: {},
  })
  assert.equal(store.getGroupV8(groupId)?.membership, 'resolved')
})

/* ────────────────────── 4. 非法输入 ────────────────────── */

test('assign 拒绝不存在的连接 / 坏坐标，一次不写、不占撤销步', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  const documentBefore = JSON.stringify(store.documentV8())
  const commandsBefore = store.commands.size
  assert.match(
    errorMessage(() => changeGroupMembers(store, groupId, [], true, { linkIds: [99] })),
    /未知构件\/连接: 99/,
  )
  assert.match(
    errorMessage(() => changeGroupMembers(store, groupId, [], true, { linkIds: [0] })),
    /非法值/,
  )
  assert.match(
    errorMessage(() =>
      changeGroupMembers(store, groupId, [], true, {
        nodeRefs: [[0, 0, Number.NaN]],
      }),
    ),
    /不对应任何 joint/,
  )
  assert.equal(JSON.stringify(store.documentV8()), documentBefore, '失败的命令一次都不写')
  assert.equal(store.commands.size, commandsBefore, '失败的命令不占撤销步')
})

test('addGroup / updateGroup 拒绝在 resolved 组上写节点引用', () => {
  const store = createStore()
  const jointId = store.jointAt([0, 0, 0])?.id
  assert.ok(jointId !== undefined, '基准文档的 (0,0,0) 应是已存在的 joint')
  assert.match(
    errorMessage(() =>
      store.addGroupV8({
        kind: 'zone',
        name: '特化组',
        jointIds: [jointId],
        attributes: {},
      }),
    ),
    /explicit/,
  )
  const groupId = addExplicitGroup(store)
  changeGroupMembers(store, groupId, [], true, { nodeRefs: [[0, 0, 0]] })
  assert.match(
    errorMessage(() =>
      store.updateGroupV8(groupId, {
        kind: 'zone',
        name: '编组 1',
        membership: 'resolved',
        jointIds: [jointId],
        attributes: {},
      }),
    ),
    /explicit/,
  )
})
