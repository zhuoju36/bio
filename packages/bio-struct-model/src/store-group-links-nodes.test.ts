/**
 * P7.4 存储命令：编组成员扩展到**连接**与**节点引用**。
 *
 * 覆盖决策点：
 *  1. assign / remove 可以一次处理 构件 + 连接 + 节点，且**只占一个撤销步**；
 *  2. 写入路径把节点坐标按 `nodeKey` 量化、去重、按 (x,y,z) 排序；
 *  3. 删组在同一条命令里清掉构件与连接的 groupIds，并丢弃节点引用（可撤销）；
 *  4. 删连接后组计数自然下降（成员关系只存连接一侧）；
 *  5. updateGroup 拒绝 explicit → resolved（含仅连接 / 仅节点引用的组）；
 *  6. 非法输入（不存在的连接 / 坏坐标 / resolved 组带 nodeRefs）显式失败。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  NODE_SNAP_TOLERANCE,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  DocumentMember,
  Group,
  ProjectDocument,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION = { id: 4, name: '梁 300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const MATERIAL = { id: 5, name: 'C30', kind: 'concrete' as const, E: 3e10 }

function frame(id: number, x: number): DocumentMember {
  return {
    id,
    kind: 'frame',
    name: `F${id}`,
    sectionId: 4,
    materialId: 5,
    points: [
      [x, 0, 0],
      [x + 0.001, 4, 0],
    ],
  }
}

function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
  return store.addGroup({ kind: 'zone', name, membership: 'explicit', attributes: {} })
}

function linkOf(store: StructModelStore, id: number): DocumentLink | undefined {
  return store.getLink(id)
}

function groupOf(store: StructModelStore, id: number): Group | undefined {
  return store.getGroup(id)
}

function nodeRefsOf(store: StructModelStore, id: number): readonly (readonly number[])[] {
  const refs = groupOf(store, id)?.nodeRefs
  return Array.isArray(refs) ? refs : []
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

test('assign：2 构件 + 1 连接 + 2 节点 = 一条撤销步，undo 全部回退、redo 全部恢复', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [1, 2], {
    linkIds: [6],
    nodeRefs: [
      [0, 0, 3],
      [0, 0, 0],
    ],
  })
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
  assert.deepEqual(store.get(2)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.deepEqual(
    nodeRefsOf(store, groupId).map((point) => nodeKey(point as [number, number, number])),
    [nodeKey([0, 0, 0]), nodeKey([0, 0, 3])],
    '节点引用按 (x,y,z) 字典序规范化',
  )

  assert.equal(store.undo(), true)
  assert.equal(store.get(1)?.groupIds, undefined)
  assert.equal(store.get(2)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.deepEqual(nodeRefsOf(store, groupId), [], '撤销一步就把三类成员一起回退')

  assert.equal(store.redo(), true)
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 2)
})

test('assign 只给连接 / 只给节点也合法（不必凑一个构件 id）', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], { linkIds: [6] })
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  store.assignMembersToGroup(groupId, [], { nodeRefs: [[0, 0, 0]] })
  assert.equal(nodeRefsOf(store, groupId).length, 1)
  assert.equal(store.get(1)?.groupIds, undefined, '没给的构件不应被写入')
})

test('remove：三类成员同时移除 = 一条撤销步', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [1], {
    linkIds: [6],
    nodeRefs: [[0, 0, 0]],
  })
  store.removeMembersFromGroup(groupId, [1], {
    linkIds: [6],
    nodeRefs: [[0, 0, 0]],
  })
  assert.equal(store.get(1)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.deepEqual(nodeRefsOf(store, groupId), [])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 1)
})

test('节点引用写入：容差内重复只留一项、-0 归一、再写一次是无操作（不占撤销步）', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], {
    nodeRefs: [
      [0.3, 0, 0],
      [0.3 + NODE_SNAP_TOLERANCE / 5, 0, 0],
      [-0, -0, -0],
    ],
  })
  const refs = nodeRefsOf(store, groupId)
  assert.equal(refs.length, 2)
  assert.equal(Object.is(refs[0]?.[0], 0), true)
  const before = JSON.stringify(store.getGroup(groupId))
  store.assignMembersToGroup(groupId, [], { nodeRefs: [[0, 0, 0]] })
  assert.equal(JSON.stringify(store.getGroup(groupId)), before, '重复加入同一节点不改文档')
  assert.equal(store.undo(), true)
  assert.deepEqual(nodeRefsOf(store, groupId), [], 'undo 回到"没有节点成员"')
})

/* ────────────────────── 2. 删组 / 删连接级联 ────────────────────── */

test('removeGroup：清构件与连接的 groupIds、丢弃节点引用，一条命令可撤销', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [1, 2], {
    linkIds: [6],
    nodeRefs: [[0, 0, 3]],
  })
  store.removeGroup(groupId)
  assert.equal(store.get(1)?.groupIds, undefined)
  assert.equal(store.get(2)?.groupIds, undefined)
  assert.equal(linkOf(store, 6)?.groupIds, undefined)
  assert.equal(store.getGroup(groupId), undefined)
  assert.equal(store.get(1)?.id, 1, '构件本身保留（删组不是删构件）')
  assert.equal(linkOf(store, 6)?.id, 6, '连接本身保留')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
  assert.deepEqual(linkOf(store, 6)?.groupIds, [groupId])
  assert.equal(nodeRefsOf(store, groupId).length, 1)
})

test('删连接后组计数自然下降；连接 groupIds 随对象消失，不留悬空 id', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], { linkIds: [6] })
  assert.equal(linkOf(store, 6)?.groupIds?.length, 1)
  store.removeLink(6)
  assert.equal(linkOf(store, 6), undefined)
  assert.equal(store.getGroup(groupId)?.id, groupId, '组本身不受影响')
  // 连接对象没了，组里不会留下"引用了不存在连接"的第二份成员表（成员只存对象侧）。
  assert.equal(JSON.stringify(store.snapshot()).includes(`"linkIds"`), false)
})

/* ────────────────────── 3. updateGroup 守卫 ────────────────────── */

test('updateGroup：仅连接成员时 explicit → resolved 也被拒绝', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], { linkIds: [6] })
  const message = errorMessage(() =>
    store.updateGroup(groupId, {
      kind: 'zone',
      name: '编组 1',
      membership: 'resolved',
      attributes: {},
    }),
  )
  assert.match(message, /连接 1 条/)
  assert.match(message, /explicit/)
  assert.equal(store.getGroup(groupId)?.membership, 'explicit', '失败的更新不写文档')
})

test('updateGroup：仅节点引用时 explicit → resolved 也被拒绝；清空后可改', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], { nodeRefs: [[0, 0, 0]] })
  const message = errorMessage(() =>
    store.updateGroup(groupId, {
      kind: 'zone',
      name: '编组 1',
      membership: 'resolved',
      attributes: {},
    }),
  )
  assert.match(message, /节点引用 1 个/)
  store.removeMembersFromGroup(groupId, [], { nodeRefs: [[0, 0, 0]] })
  store.updateGroup(groupId, {
    kind: 'zone',
    name: '编组 1',
    membership: 'resolved',
    attributes: {},
  })
  assert.equal(store.getGroup(groupId)?.membership, 'resolved')
})

/* ────────────────────── 4. 非法输入 ────────────────────── */

test('assign 拒绝不存在的连接 / 坏坐标，一次不写、不占撤销步', () => {
  const store = createStore()
  const groupId = addExplicitGroup(store)
  const documentBefore = JSON.stringify(store.snapshot())
  assert.match(
    errorMessage(() => store.assignMembersToGroup(groupId, [], { linkIds: [99] })),
    /不存在的连接/,
  )
  assert.match(
    errorMessage(() => store.assignMembersToGroup(groupId, [], { linkIds: [0] })),
    /linkIds 含 1 个非法值/,
  )
  assert.match(
    errorMessage(() =>
      store.assignMembersToGroup(groupId, [], {
        nodeRefs: [[0, 0, Number.NaN]],
      }),
    ),
    /nodeRefs\[0\]/,
  )
  assert.equal(JSON.stringify(store.snapshot()), documentBefore, '失败的命令一次都不写')
})

test('addGroup / updateGroup 拒绝在 resolved 组上写 nodeRefs', () => {
  const store = createStore()
  assert.match(
    errorMessage(() =>
      store.addGroup({
        kind: 'zone',
        name: '特化组',
        nodeRefs: [[0, 0, 0]],
        attributes: {},
      } as unknown as Omit<Group, 'id'>),
    ),
    /explicit/,
  )
  const groupId = addExplicitGroup(store)
  store.assignMembersToGroup(groupId, [], { nodeRefs: [[0, 0, 0]] })
  assert.match(
    errorMessage(() =>
      store.updateGroup(groupId, {
        kind: 'zone',
        name: '编组 1',
        membership: 'resolved',
        nodeRefs: [[0, 0, 0]],
        attributes: {},
      }),
    ),
    /resolve|resolved|explicit/,
  )
})
