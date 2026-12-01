/**
 * 通用显式编组的**存储命令**（ADR-0035 D3/D4）。
 *
 * 覆盖决策点：
 *  1. `addGroup` 接受 membership，`explicit` 组的 kind 不要求注册（store 不管特化）；
 *  2. assign / remove / set 都是**一条命令 = 一步撤销**，undo/redo 逐字段往返；
 *  3. 写入的 groupIds 去重、升序，空集合合并成省略字段；
 *  4. `removeGroup` 在同一条命令里清掉全部成员的该组引用（构件保留）；
 *  5. 删构件后组成员计数自然减少（成员关系只存构件一侧）；
 *  6. `updateMember(..., 'patch')` 保留未提交的 groupIds；
 *  7. 非法输入（resolved 组 / 不存在构件 / 空数组 / 非法 membership）显式失败。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentMember, ProjectDocument } from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION = { id: 4, name: '梁 300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const MATERIAL = { id: 5, name: 'C30', kind: 'concrete' as const, E: 3e10 }

function baseDocument(): ProjectDocument {
  const frame = (id: number, x: number): DocumentMember => ({
    id,
    kind: 'frame',
    name: `F${id}`,
    sectionId: 4,
    materialId: 5,
    points: [
      [x, 0, 0],
      [x, 4, 0],
    ],
  })
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'P7.1 编组',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 6,
    members: [frame(1, 0), frame(2, 2), frame(3, 4)],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [MATERIAL],
    // 旧文档：resolved 组没有 membership、成员没有 groupIds。
    groups: [{ id: 4, kind: 'zone', name: '特化分组', attributes: {} }],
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

function groupIdsOf(store: StructModelStore, memberId: number): readonly number[] | undefined {
  return store.get(memberId)?.groupIds
}

function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

/** 成员计数与 UI 同一口径：从构件侧数（不存 Group.memberIds）。 */
function memberCount(store: StructModelStore, groupId: number): number {
  return store.members().filter((member) => (member.groupIds ?? []).includes(groupId)).length
}

/* ────────────────────── 1. 建组 + 批量加入 ────────────────────── */

test('addGroup 接受 explicit；assignMembersToGroup 写去重升序 groupIds，且是一条撤销步', () => {
  const store = createStore()
  const groupId = store.addGroup({
    kind: '用户编组',
    name: '编组 1',
    membership: 'explicit',
    attributes: {},
  })
  assert.equal(memberCount(store, groupId), 0, '新组是空组')

  store.assignMembersToGroup(groupId, [3, 1, 1, 2])
  assert.deepEqual(store.get(1)?.groupIds, [groupId], '构件 1 挂组')
  assert.deepEqual(store.get(2)?.groupIds, [groupId])
  assert.deepEqual(store.get(3)?.groupIds, [groupId])
  assert.equal(memberCount(store, groupId), 3)

  // 单步撤销：一次 assign 三个构件只占一步。
  assert.equal(store.undo(), true)
  assert.equal(memberCount(store, groupId), 0, '撤销后成员关系全部回退')
  assert.equal(groupIdsOf(store, 1), undefined, '空集合合并成省略字段，不写 groupIds: []')
  assert.equal(store.redo(), true)
  assert.equal(memberCount(store, groupId), 3, '重做恢复全部成员')

  // 快照往返（存盘的真实形态）：组与成员关系都在文档里。
  const wire: unknown = JSON.parse(JSON.stringify(store.snapshot()))
  const reopened = StructModelStore.from(wire)
  assert.equal(reopened.getGroup(groupId)?.membership, 'explicit')
  assert.equal(memberCount(reopened, groupId), 3)
})

test('assign 到多个组：groupIds 始终升序，不丢已有组', () => {
  const store = createStore()
  const first = store.addGroup({ kind: 'a', name: '组 A', membership: 'explicit', attributes: {} })
  const second = store.addGroup({ kind: 'b', name: '组 B', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(second, [1])
  store.assignMembersToGroup(first, [1])
  assert.deepEqual(store.get(1)?.groupIds, [first, second].sort((a, b) => a - b))
})

test('removeMembersFromGroup：移除一个成员是一步撤销；不在组里的构件不报错', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1, 2])

  // 构件 3 不在组里：按集合语义无操作，也不占撤销步。
  const beforeUndo = store.snapshot()
  store.removeMembersFromGroup(groupId, [3])
  assert.deepEqual(store.snapshot(), beforeUndo, '移除一个本来就不在组里的构件是无操作')

  store.removeMembersFromGroup(groupId, [2])
  assert.deepEqual(store.get(2)?.groupIds, undefined)
  assert.deepEqual(store.get(1)?.groupIds, [groupId], '其它成员不受影响')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(2)?.groupIds, [groupId])
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
})

test('setGroupMembers：整体设置成员集（加入 + 移出同一条命令）', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1, 2])

  store.setGroupMembers(groupId, [2, 3])
  assert.equal(memberCount(store, groupId), 2)
  assert.deepEqual(store.get(1)?.groupIds, undefined)
  assert.deepEqual(store.get(2)?.groupIds, [groupId])
  assert.deepEqual(store.get(3)?.groupIds, [groupId])

  // 一次撤销回到 [1,2]（不是只回退一半）。
  assert.equal(store.undo(), true)
  assert.deepEqual(store.get(1)?.groupIds, [groupId])
  assert.deepEqual(store.get(2)?.groupIds, [groupId])
  assert.deepEqual(store.get(3)?.groupIds, undefined)

  // 清空成员但保留组本身。
  store.setGroupMembers(groupId, [])
  assert.equal(store.getGroup(groupId)?.name, '组', '空成员集不删组')
  assert.equal(memberCount(store, groupId), 0)
})

/* ────────────────────── 2. 删组 / 删构件 ────────────────────── */

test('removeGroup：同一条命令里清掉所有成员引用，构件保留，可撤销', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1, 2, 3])
  const before = store.snapshot()

  store.removeGroup(groupId)
  assert.equal(store.getGroup(groupId), undefined, '组被删除')
  assert.equal(store.members().length, 3, '构件本身保留（删组不是删构件）')
  for (const member of store.members()) {
    assert.equal(member.groupIds, undefined, `构件 #${member.id} 的悬空引用被清除`)
  }
  // 校验兜底：删组后的文档自洽（没有 member-group-missing）。
  const snapshot = store.snapshot()
  assert.equal(snapshot.groups.length, 1)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.snapshot(), before, '撤销同时恢复组与全部成员关系')
})

test('删构件后组成员计数自然减少（成员关系只存构件一侧，不留悬空 id）', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1, 2])
  assert.equal(memberCount(store, groupId), 2)

  store.removeMember(2)
  assert.equal(memberCount(store, groupId), 1, '构件删除后组计数随之下降')
  assert.deepEqual(store.get(1)?.groupIds, [groupId], '剩余成员关系不受影响')
  assert.equal(store.get(2), undefined, '被删构件不在文档里')
  assert.equal(
    store.members().some((member) => (member.groupIds ?? []).includes(2)),
    false,
    '文档里不会留下指向已删构件的成员关系',
  )
})

/* ────────────────────── 3. patch 保留 groupIds ────────────────────── */

test('updateMember(..., "patch") 保留未提交的 groupIds', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1])

  store.updateMember(1, { sectionId: 4 }, 'patch')
  assert.deepEqual(store.get(1)?.groupIds, [groupId], 'patch 只改提交的键，groupIds 保留')

  store.updateMember(1, { name: '改名' }, 'patch')
  assert.deepEqual(store.get(1)?.groupIds, [groupId], '改名字也不丢成员关系')
})

/* ────────────────────── 4. 拒绝非法输入 ────────────────────── */

test('assign / remove / set 拒绝 resolved（缺省 membership）分组', () => {
  const store = createStore()
  for (const run of [
    () => store.assignMembersToGroup(4, [1]),
    () => store.removeMembersFromGroup(4, [1]),
    () => store.setGroupMembers(4, [1]),
  ]) {
    const message = errorMessage(run)
    assert.match(message, /不是通用编组/)
    assert.match(message, /explicit/)
  }
  assert.equal(memberCount(store, 4), 0)
})

test('assign 拒绝不存在的构件 / 空数组 / 非法 id，并一次列出全部问题', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  const missing = errorMessage(() => store.assignMembersToGroup(groupId, [99, 98]))
  assert.match(missing, /#99/)
  assert.match(missing, /#98/)
  assert.match(errorMessage(() => store.assignMembersToGroup(groupId, [])), /至少一个构件/)
  assert.match(
    errorMessage(() => store.assignMembersToGroup(groupId, [1, Number.NaN])),
    /非法值/,
  )
  assert.equal(memberCount(store, groupId), 0, '失败时一个构件都不写')
})

test('非法 membership：addGroup / updateGroup 显式失败，不猜成 resolved', () => {
  const store = createStore()
  assert.match(
    errorMessage(() =>
      store.addGroup({
        kind: 'zone',
        name: '坏组',
        // 运行时来自手改 JSON：类型系统拦不住。
        membership: 'derived' as unknown as 'explicit',
        attributes: {},
      }),
    ),
    /membership=/,
  )
})

test('updateGroup：explicit → resolved 时仍有成员则拒绝，避免成员悬空', () => {
  const store = createStore()
  const groupId = store.addGroup({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  store.assignMembersToGroup(groupId, [1])
  const message = errorMessage(() =>
    store.updateGroup(groupId, { kind: 'zone', name: '组', attributes: {} }),
  )
  assert.match(message, /显式成员/)
  assert.equal(store.getGroup(groupId)?.membership, 'explicit', '拒绝时组定义不变')

  store.removeMembersFromGroup(groupId, [1])
  store.updateGroup(groupId, { kind: 'zone', name: '组', attributes: {} })
  assert.equal(store.getGroup(groupId)?.membership, undefined, '清空成员后可以改回 resolved')
})
