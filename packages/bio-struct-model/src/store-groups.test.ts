/**
 * 通用显式编组的**存储命令**（ADR-0035 D3/D4；v7：组成员仍是 `member.groupIds`，
 * 节点成员是 `group.jointIds`）。
 *
 * 覆盖决策点：
 *  1. `addGroupV8` 接受 membership，`explicit` 组的 kind 不要求注册（store 不管特化）；
 *  2. assign / remove / set 都是**一条命令 = 一步撤销**，undo/redo 逐字段往返；
 *  3. 写入的 groupIds 去重、升序，空集合合并成省略字段；
 *  4. `removeGroup` 在同一条命令里清掉全部成员的该组引用（构件保留）；
 *  5. 删构件后组成员计数自然减少（成员关系只存构件一侧）；
 *  6. `updateMemberV8(..., 'patch')` 保留未提交的 groupIds；
 *  7. 非法输入（resolved 组仍有显式成员 / 不存在构件 / 空数组 / 非法 membership）显式失败。
 *
 * v7 删掉了 `assignMembersToGroup` / `removeMembersFromGroup` / `setGroupMembers`
 * 三个 store 方法（成员关系只剩 `member.groupIds` 一个真相源）；这里用
 * `test-support.ts` 的事务组合 helper 复现 v6 的入口语义，断言文档与撤销步数。
 * "resolved 组不能有显式成员" 的守卫在 v7 迁到了文档校验层（见最后一个用例）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates, CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { changeGroupMembersFromNodeRefs as changeGroupMembers, setGroupMembersFromCoords as setGroupMembers, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const MATERIAL = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })

function baseDocumentV6(): TestDocument {
  const frame = (id: number, x: number): CoordinateMemberV8 => ({
    id,
    kind: 'frame',
    name: `F${id}`,
    sectionId: 'sec-4',
    points: [
      [x, 0, 0],
      [x, 4, 0],
    ],
  })
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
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
    solidSections: [],
    cableSections: [],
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
  return store.memberV8(memberId)?.groupIds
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
  return store.membersV8().filter((member) => (member.groupIds ?? []).includes(groupId)).length
}

/* ────────────────────── 1. 建组 + 批量加入 ────────────────────── */

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('addGroupV8 接受 explicit；批量写去重升序 groupIds，且是一条撤销步', () => {
  const store = createStore()
  const groupId = store.addGroupV8({
    kind: '用户编组',
    name: '编组 1',
    membership: 'explicit',
    attributes: {},
  })
  assert.equal(memberCount(store, groupId), 0, '新组是空组')

  changeGroupMembers(store, groupId, [3, 1, 1, 2], true)
  assert.deepEqual(groupIdsOf(store, 1), [groupId], '构件 1 挂组')
  assert.deepEqual(groupIdsOf(store, 2), [groupId])
  assert.deepEqual(groupIdsOf(store, 3), [groupId])
  assert.equal(memberCount(store, groupId), 3)

  // 单步撤销：一次 assign 三个构件只占一步。
  assert.equal(store.undo(), true)
  assert.equal(memberCount(store, groupId), 0, '撤销后成员关系全部回退')
  assert.equal(groupIdsOf(store, 1), undefined, '空集合合并成省略字段，不写 groupIds: []')
  assert.equal(store.redo(), true)
  assert.equal(memberCount(store, groupId), 3, '重做恢复全部成员')

  // 文档往返（存盘的真实形态）：组与成员关系都在文档里。
  const wire: unknown = JSON.parse(JSON.stringify(store.documentV8()))
  const reopened = StructModelStore.from(wire)
  assert.equal(reopened.getGroupV8(groupId)?.membership, 'explicit')
  assert.equal(memberCount(reopened, groupId), 3)
})

test('assign 到多个组：groupIds 始终升序，不丢已有组', () => {
  const store = createStore()
  const first = store.addGroupV8({ kind: 'a', name: '组 A', membership: 'explicit', attributes: {} })
  const second = store.addGroupV8({ kind: 'b', name: '组 B', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, second, [1], true)
  changeGroupMembers(store, first, [1], true)
  assert.deepEqual(groupIdsOf(store, 1), [first, second].sort((a, b) => a - b))
})

test('remove：移除一个成员是一步撤销；不在组里的构件不报错也不占撤销步', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [1, 2], true)

  // 构件 3 不在组里：按集合语义无操作，也不占撤销步。
  const beforeUndo = store.documentV8()
  const commandsBefore = store.commands.size
  changeGroupMembers(store, groupId, [3], false)
  assert.deepEqual(store.documentV8(), beforeUndo, '移除一个本来就不在组里的构件是无操作')
  assert.equal(store.commands.size, commandsBefore, '无操作不得占用撤销步')

  changeGroupMembers(store, groupId, [2], false)
  assert.deepEqual(groupIdsOf(store, 2), undefined)
  assert.deepEqual(groupIdsOf(store, 1), [groupId], '其它成员不受影响')
  assert.equal(store.undo(), true)
  assert.deepEqual(groupIdsOf(store, 2), [groupId])
  assert.deepEqual(groupIdsOf(store, 1), [groupId])
})

test('setGroupMembers：整体设置成员集（加入 + 移出同一条命令）', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [1, 2], true)

  setGroupMembers(store, groupId, [2, 3])
  assert.equal(memberCount(store, groupId), 2)
  assert.deepEqual(groupIdsOf(store, 1), undefined)
  assert.deepEqual(groupIdsOf(store, 2), [groupId])
  assert.deepEqual(groupIdsOf(store, 3), [groupId])

  // 一次撤销回到 [1,2]（不是只回退一半）。
  assert.equal(store.undo(), true)
  assert.deepEqual(groupIdsOf(store, 1), [groupId])
  assert.deepEqual(groupIdsOf(store, 2), [groupId])
  assert.deepEqual(groupIdsOf(store, 3), undefined)

  // 清空成员但保留组本身。
  setGroupMembers(store, groupId, [])
  assert.equal(store.getGroupV8(groupId)?.name, '组', '空成员集不删组')
  assert.equal(memberCount(store, groupId), 0)
})

/* ────────────────────── 2. 删组 / 删构件 ────────────────────── */

test('removeGroup：同一条命令里清掉所有成员引用，构件保留，可撤销', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [1, 2, 3], true)
  const before = store.documentV8()

  store.removeGroup(groupId)
  assert.equal(store.getGroupV8(groupId), undefined, '组被删除')
  assert.equal(store.membersV8().length, 3, '构件本身保留（删组不是删构件）')
  for (const member of store.membersV8()) {
    assert.equal(member.groupIds, undefined, `构件 #${member.id} 的悬空引用被清除`)
  }
  // 校验兜底：删组后的文档自洽（没有 member-group-missing）。
  assert.equal(store.documentV8().groups.length, 1)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), before, '撤销同时恢复组与全部成员关系')
})

test('删构件后组成员计数自然减少（成员关系只存构件一侧，不留悬空 id）', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [1, 2], true)
  assert.equal(memberCount(store, groupId), 2)

  store.removeMember(2)
  assert.equal(memberCount(store, groupId), 1, '构件删除后组计数随之下降')
  assert.deepEqual(groupIdsOf(store, 1), [groupId], '剩余成员关系不受影响')
  assert.equal(store.memberV8(2), undefined, '被删构件不在文档里')
  assert.equal(
    store.membersV8().some((member) => (member.groupIds ?? []).includes(2)),
    false,
    '文档里不会留下指向已删构件的成员关系',
  )
})

/* ────────────────────── 3. patch 保留 groupIds ────────────────────── */

test('updateMemberV8(..., "patch") 保留未提交的 groupIds', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [1], true)

  store.updateMemberV8(1, { sectionId: 'sec-4' }, 'patch')
  assert.deepEqual(groupIdsOf(store, 1), [groupId], 'patch 只改提交的键，groupIds 保留')

  store.updateMemberV8(1, { name: '改名' }, 'patch')
  assert.deepEqual(groupIdsOf(store, 1), [groupId], '改名字也不丢成员关系')
})

/* ────────────────────── 4. 拒绝非法输入 ────────────────────── */

test('resolved 分组不能有显式成员（v7 守卫迁到文档校验层）', () => {
  const store = createStore()

  // 组 4 是 resolved（旧文档没有 membership）。v7 写入口只校验形状 / 引用，
  // 不拦 membership；文档校验必须把它报成 error —— 这正是 v6 store 的守卫意图。
  changeGroupMembers(store, 4, [1], true)
  const opened = StructModelStore.open(store.documentV8(), { mode: 'editable' })
  assert.ok(
    opened.issues.some(
      (issue) => issue.code === 'member-group-not-explicit' && issue.severity === 'error',
    ),
    '成员挂到 resolved 组必须报 member-group-not-explicit',
  )
  assert.equal(opened.analysisBlocked, true, '带 error 的文档只能编辑、不能分析')

  // explicit → resolved 时仍有成员：同样被校验挡住（v6 是 updateGroup 直接拒绝）。
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  changeGroupMembers(store, groupId, [2], true)
  store.updateGroupV8(groupId, { kind: 'zone', name: '组', attributes: {} })
  assert.equal(store.getGroupV8(groupId)?.membership, undefined, 'v7 写入口不拦 explicitly→resolved')
  const after = StructModelStore.open(store.documentV8(), { mode: 'editable' })
  assert.ok(
    after.issues.filter((issue) => issue.code === 'member-group-not-explicit').length >= 2,
    '两个 resolved 组上的显式成员都要报',
  )

  // 清空成员后重新校验不再报该问题。
  changeGroupMembers(store, groupId, [2], false)
  changeGroupMembers(store, 4, [1], false)
  const clean = StructModelStore.open(store.documentV8(), { mode: 'editable' })
  assert.equal(
    clean.issues.some((issue) => issue.code === 'member-group-not-explicit'),
    false,
  )
})

test('assign 拒绝不存在的构件 / 空数组 / 非法 id，并一次列出全部缺口', () => {
  const store = createStore()
  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  const missing = errorMessage(() => changeGroupMembers(store, groupId, [99, 98], true))
  assert.match(missing, /99/)
  assert.match(missing, /98/)
  assert.match(errorMessage(() => changeGroupMembers(store, groupId, [], true)), /至少一个构件/)
  assert.match(
    errorMessage(() => changeGroupMembers(store, groupId, [1, Number.NaN], true)),
    /非法值/,
  )
  assert.equal(memberCount(store, groupId), 0, '失败时一个构件都不写')
})

test('非法 membership：addGroupV8 / updateGroupV8 显式失败，不猜成 resolved', () => {
  const store = createStore()
  const bad = 'derived' as unknown as 'explicit'
  assert.match(
    errorMessage(() =>
      store.addGroupV8({
        kind: 'zone',
        name: '坏组',
        // 运行时来自手改 JSON：类型系统拦不住。
        membership: bad,
        attributes: {},
      }),
    ),
    /membership=/,
  )

  const groupId = store.addGroupV8({ kind: 'zone', name: '组', membership: 'explicit', attributes: {} })
  assert.match(
    errorMessage(() => store.updateGroupV8(groupId, { kind: 'zone', name: '组', membership: bad, attributes: {} })),
    /membership=/,
  )
})
