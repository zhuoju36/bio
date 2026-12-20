/**
 * `POST /api/struct/groups` 的**契约测试**（ADR-0035）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点：
 *  - create + assign 是**一个用户动作**：一次撤销同时回退组与成员关系；
 *  - 成功响应带**最新文档**（客户端据此重画树/属性，不猜规范化结果）；
 *  - 只创建 explicit 通用编组；resolved（特化分组）被拒；
 *  - 坏 id / 空 memberIds / 不存在的组 / 改 membership 都显式失败且不改文档；
 *  - update 是部分补丁：只改 name 时成员与 membership 都保留。
 *
 * 服务面替身用真 `StructModelStore`（撤销语义就是生产用的那份）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore, derivationCallCount } from '@building-in-one/bio-struct-model'

import { groupLockedError, groupsRequest } from './struct-edit.ts'
import type { GroupEditResult, StructEditService } from './struct-edit.ts'
import {v8Document,  projectV6 } from './test-support.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

function baseDocument(): ProjectDocument {
  const frame = (id: number, x: number) => ({
    id,
    kind: 'frame' as const,
    sectionId: 1,
    materialId: 1,
    points: [
      [x, 0, 0],
      [x, 4, 0],
    ] as const,
  })
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '编组端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [frame(1, 0), frame(2, 1), frame(3, 2)],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(): Harness {
  const store = openStore(baseDocument())
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

function expectFailure(result: GroupEditResult, code: string): void {
  assert.equal(result.ok, false, `应当被拒绝（${code}），实际成功`)
  if (result.ok) return
  assert.ok(
    result.issues.some((candidate) => candidate.code === code),
    `错误码应包含 ${code}，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
  )
}

function membershipCount(document: ProjectDocument | ProjectDocumentV8, groupId: number): number {
  return document.members.filter((member) =>
    Array.isArray(member.groupIds) ? member.groupIds.includes(groupId) : false,
  ).length
}

/* ────────────────────── 1. create / assign ────────────────────── */


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(v8Document(document))
}

test('create：默认 explicit，一次命令写入组 + 3 个成员，一步撤销全部回退', () => {
  const { service, store } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '编组 1' },
    memberIds: [3, 1, 2],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.action, 'create')
  assert.equal(result.memberCount, 3, '返回改完后的成员数')
  assert.ok(result.document !== undefined, '成功响应必须带最新文档')

  const group = result.document?.groups.find((candidate) => candidate.id === result.id)
  assert.equal(group?.membership, 'explicit', '端点创建的通用编组必须显式')
  assert.equal(group?.kind, 'group', 'kind 缺省是自由标签 group')
  assert.deepEqual(group?.attributes, {})
  assert.equal(result.document?.members.length, 3, '构件本身不动')
  assert.deepEqual(
    result.document?.members.map((member) => member.groupIds),
    [[result.id], [result.id], [result.id]],
  )
  assert.match((result.notes ?? []).join(' '), /加入 3 个构件/)

  // 一个用户动作 = 一步撤销：组与全部成员关系一起回退。
  assert.equal(store.undo(), true)
  assert.equal(store.getGroupV8(result.id), undefined)
  for (const member of store.membersV8()) assert.equal(member.groupIds, undefined)
})

test('create：多成员建组只派生一次（不按成员数重复全量 derive）', () => {
  const { service } = createHarness()
  const before = derivationCallCount()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '批量组' },
    memberIds: [1, 2, 3],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(
    derivationCallCount() - before,
    1,
    '组 + 成员关系属于同一个用户动作，只能触发一次派生',
  )
})

test('create：不给 memberIds 创建空编组；kind/attributes 原样存（自由标签）', () => {
  const { service } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '区域 A', kind: 'zone', attributes: { note: '用户自定义' } },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(result.memberCount, 0)
  assert.equal(result.document?.groups[0]?.kind, 'zone')
  assert.deepEqual(result.document?.groups[0]?.attributes, { note: '用户自定义' })
})

test('create：拒绝 membership: resolved（特化分组不走本端点）', () => {
  const { service, store } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '楼层式', membership: 'resolved' },
  })
  expectFailure(result, 'group-membership-not-explicit')
  assert.equal(store.groupsV8().length, 0, '失败时文档不变')
})

test('create：坏 memberIds（0 / 字符串 / NaN）一次列全，一个都不写', () => {
  const { service, store } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '编组' },
    memberIds: [0, '2', Number.NaN],
  })
  expectFailure(result, 'group-member-id-invalid')
  assert.equal(store.groupsV8().length, 0, '失败时连组都不建')
})

test('assign / unassign：成员关系写构件侧，成功响应带最新文档', () => {
  const { service, store } = createHarness()
  const created = groupsRequest(service, { action: 'create', group: { name: '组' } })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return

  const assigned = groupsRequest(service, {
    action: 'assign',
    id: created.id,
    memberIds: [2, 1, 1],
  })
  assert.equal(assigned.ok, true, JSON.stringify(assigned))
  if (!assigned.ok) return
  assert.equal(assigned.memberCount, 2, '去重后 2 个成员')
  assert.deepEqual(store.memberV8(1)?.groupIds, [created.id])
  assert.deepEqual(store.memberV8(2)?.groupIds, [created.id])

  const unassigned = groupsRequest(service, {
    action: 'unassign',
    id: created.id,
    memberIds: [1],
  })
  assert.equal(unassigned.ok, true, JSON.stringify(unassigned))
  if (!unassigned.ok) return
  assert.equal(unassigned.memberCount, 1)
  assert.equal(store.memberV8(1)?.groupIds, undefined)
  assert.deepEqual(store.memberV8(2)?.groupIds, [created.id])
})

test('assign：不存在的构件 / 空 memberIds / 不存在的组都显式失败且不改文档', () => {
  const { service, store } = createHarness()
  const created = groupsRequest(service, { action: 'create', group: { name: '组' } })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const before = projectV6(store)

  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, memberIds: [99] }),
    'group-member-id-invalid',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, memberIds: [] }),
    'group-member-ids-empty',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: 999, memberIds: [1] }),
    'group-not-found',
  )
  assert.deepEqual(projectV6(store), before, '所有失败路径都不写文档')
})

/* ────────────────────── 2. update / remove ────────────────────── */

test('update：部分补丁只改名，membership 与成员关系保留', () => {
  const { service, store } = createHarness()
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '旧名', kind: 'zone' },
    memberIds: [1, 2],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return

  const renamed = groupsRequest(service, {
    action: 'update',
    id: created.id,
    group: { name: '新名' },
  })
  assert.equal(renamed.ok, true, JSON.stringify(renamed))
  if (!renamed.ok) return
  assert.equal(renamed.document?.groups[0]?.name, '新名')
  assert.equal(renamed.document?.groups[0]?.kind, 'zone', '未提交的 kind 保留')
  assert.equal(renamed.document?.groups[0]?.membership, 'explicit', 'membership 保留')
  assert.equal(renamed.memberCount, 2, '改名不影响成员')
  assert.deepEqual(store.memberV8(1)?.groupIds, [created.id])
})

test('update：拒绝改 membership（两套语义不能静默切换）', () => {
  const { service } = createHarness()
  const created = groupsRequest(service, { action: 'create', group: { name: '组' } })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  expectFailure(
    groupsRequest(service, {
      action: 'update',
      id: created.id,
      group: { membership: 'resolved' },
    }),
    'group-membership-immutable',
  )
})

test('remove：删组后构件保留、成员引用清空；一步撤销全部恢复', () => {
  const { service, store } = createHarness()
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '组' },
    memberIds: [1, 2, 3],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const before = projectV6(store)

  const removed = groupsRequest(service, { action: 'remove', id: created.id })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  if (!removed.ok) return
  assert.equal(removed.document?.groups.length, 0)
  assert.equal(removed.document?.members.length, 3, '构件保留')
  assert.equal(membershipCount(removed.document ?? baseDocument(), created.id), 0)
  assert.match((removed.notes ?? []).join(' '), /构件全部保留/)

  assert.equal(store.undo(), true)
  assert.deepEqual(projectV6(store), before, '撤销恢复组与成员关系')
})

test('update / remove / unassign 对不存在的组：group-not-found', () => {
  const { service } = createHarness()
  for (const payload of [
    { action: 'update', id: 999, group: { name: 'x' } },
    { action: 'remove', id: 999 },
    { action: 'unassign', id: 999, memberIds: [1] },
  ]) {
    expectFailure(groupsRequest(service, payload), 'group-not-found')
  }
})

/* ────────────────────── 3. 请求体畸形 / 成功 issues ────────────────────── */

test('锁定态：编组端点用 422 + 解锁指引（与其它编辑端点的 409 区分）', () => {
  const error = groupLockedError()
  assert.equal(error.code, 'model-locked')
  assert.equal(error.field, 'document')
  assert.match(error.message, /锁定/)
  assert.match(error.message, /「模型」页解锁/, '必须给出可操作的解锁路径')
  assert.match(error.message, /查看、选择与求解不受影响/, '说明哪些能力仍然可用')
})

test('update / assign 的坏 id：id-invalid（0 / 字符串 / 小数）', () => {
  const { service } = createHarness()
  for (const id of [0, '1', 1.5, Number.NaN]) {
    const result = groupsRequest(service, { action: 'update', id, group: { name: 'x' } })
    expectFailure(result, 'id-invalid')
  }
})

test('请求体畸形与未知 action：400 形状的可读 issues，不抛异常', () => {
  const { service } = createHarness()
  expectFailure(groupsRequest(service, null), 'request-invalid')
  expectFailure(groupsRequest(service, { action: 'explode' }), 'action-invalid')
  expectFailure(groupsRequest(service, { action: 'create', group: null }), 'group-body-invalid')
  expectFailure(
    groupsRequest(service, { action: 'create', group: { name: '' } }),
    'group-name-invalid',
  )
  expectFailure(
    groupsRequest(service, { action: 'create', group: { name: 'x', membership: 'weird' } }),
    'group-membership-invalid',
  )
})

test('成功响应：issues 是文档校验结果（空数组 = 文档自洽），不是请求问题', () => {
  const { service } = createHarness()
  const result = groupsRequest(service, {
    action: 'create',
    group: { name: '组' },
    memberIds: [1],
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.deepEqual(result.issues, [], '自洽文档不应带任何 issue')
})

/* ───────────────── P7.4：连接 / 节点成员 ───────────────── */

/** 在基础夹具上加一条连接（id 9，端点 (0,0,0)–(0,4,0)，都落在构件 1 的端点上）。 */
function linkedDocument(): ProjectDocument {
  return {
    ...baseDocument(),
    nextId: 10,
    links: [
      {
        id: 9,
        positions: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
  }
}

function createLinkedHarness(): Harness {
  const store = openStore(linkedDocument())
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

test('create + assign：构件 / 连接 / 节点一次写入，分类计数与一步撤销', () => {
  const { service, store } = createLinkedHarness()
  // v7：节点成员按 joint id 引用（不再按坐标 nodeRefs）。
  const origin = store.jointAt([0, 0, 0])
  const top = store.jointAt([0, 4, 0])
  assert.ok(origin !== undefined && top !== undefined)
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '混合组' },
    memberIds: [1],
    jointIds: [top.id, origin.id],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.deepEqual(created.counts, { members: 1, links: 0, nodes: 2 })
  assert.equal(created.memberCount, 1)
  assert.equal(created.nodeCount, 2)
  assert.equal(created.linkCount, 0)
  assert.deepEqual(created.jointIds, [origin.id, top.id].sort((left, right) => left - right))
  // v7 编组的节点成员就是 joint id 集合（不再按坐标量化成 nodeRefs）。
  assert.deepEqual(
    created.document?.groups[0]?.jointIds,
    [origin.id, top.id].sort((left, right) => left - right),
    '节点引用按 (x,y,z) 字典序规范化（服务端与 store 同口径）',
  )
  assert.match((created.notes ?? []).join(' '), /1 个构件、2 个节点引用/)

  const assigned = groupsRequest(service, {
    action: 'assign',
    id: created.id,
    memberIds: [],
    linkIds: [9],
  })
  assert.equal(assigned.ok, true, JSON.stringify(assigned))
  if (!assigned.ok) return
  assert.deepEqual(assigned.counts, { members: 1, links: 1, nodes: 2 })
  assert.deepEqual(store.memberV8(9)?.groupIds, [created.id])

  // 建组 + 成员 = 一步；连接加入 = 第二步。撤销两步回到空文档。
  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(9)?.groupIds, undefined)
  assert.equal(store.undo(), true)
  assert.equal(store.getGroupV8(created.id), undefined)
})

test('assign 只给 linkIds / jointIds 也合法；unassign 三类一起移除', () => {
  const { service, store } = createLinkedHarness()
  const origin = store.jointAt([0, 0, 0])
  assert.ok(origin !== undefined)
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '组' },
    memberIds: [1, 2],
    linkIds: [9],
    jointIds: [origin.id],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.deepEqual(created.counts, { members: 2, links: 1, nodes: 1 })

  const removed = groupsRequest(service, {
    action: 'unassign',
    id: created.id,
    memberIds: [1],
    linkIds: [9],
    jointIds: [origin.id],
  })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  if (!removed.ok) return
  assert.deepEqual(removed.counts, { members: 1, links: 0, nodes: 0 })
  assert.equal(store.memberV8(9)?.groupIds, undefined)
  assert.equal(store.getGroupV8(created.id)?.jointIds, undefined)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(9)?.groupIds, [created.id])
  assert.equal(store.getGroupV8(created.id)?.jointIds?.length, 1)
})

test('坏 linkIds / 坏 jointIds：显式失败且不改文档', () => {
  const { service, store } = createLinkedHarness()
  const created = groupsRequest(service, { action: 'create', group: { name: '组' } })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const before = projectV6(store)

  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, linkIds: [99] }),
    'group-link-missing',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, linkIds: [0] }),
    'group-link-id-invalid',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, linkIds: 'x' }),
    'group-link-ids-invalid',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, jointIds: [99] }),
    'joint-not-found',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, jointIds: [0] }),
    'group-joint-id-invalid',
  )
  expectFailure(
    groupsRequest(service, { action: 'assign', id: created.id, jointIds: 'x' }),
    'group-joint-ids-invalid',
  )
  // 旧的 nodeRefs 请求体显式 4xx（不再按坐标二次换算）。
  expectFailure(
    groupsRequest(service, {
      action: 'assign',
      id: created.id,
      nodeRefs: [[0, 0, Number.NaN]],
    }),
    'legacy-v6-edit-removed',
  )
  // 嵌套在 `group` 里的 nodeRefs 同样必须拒绝：groupV7DefinitionOf 只写
  // jointIds，若在这里静默解析再丢掉，请求会"成功但节点成员没进组"。
  expectFailure(
    groupsRequest(service, {
      action: 'update',
      id: created.id,
      group: { nodeRefs: [[0, 0, 0]] },
    }),
    'legacy-v6-edit-removed',
  )
  expectFailure(
    groupsRequest(service, {
      action: 'create',
      group: { name: '坐标节点组', nodeRefs: [[0, 0, 0]] },
    }),
    'legacy-v6-edit-removed',
  )
  // 三类全空（空数组等价于省略）：不该占用撤销步，报同一个"没有对象"的错。
  expectFailure(
    groupsRequest(service, {
      action: 'assign',
      id: created.id,
      memberIds: [],
      linkIds: [],
      jointIds: [],
    }),
    'group-member-ids-empty',
  )
  assert.deepEqual(projectV6(store), before, '所有失败路径都不写文档')
})

test('update 改名保留 jointIds（部分补丁不能把组侧成员丢掉）', () => {
  const { service, store } = createLinkedHarness()
  const origin = store.jointAt([0, 0, 0])
  assert.ok(origin !== undefined)
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '旧名' },
    jointIds: [origin.id],
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const renamed = groupsRequest(service, {
    action: 'update',
    id: created.id,
    group: { name: '新名' },
  })
  assert.equal(renamed.ok, true, JSON.stringify(renamed))
  if (!renamed.ok) return
  assert.equal(renamed.document?.groups[0]?.name, '新名')
  assert.deepEqual(store.getGroupV8(created.id)?.jointIds, [origin.id])
})

test('jointIds 挂在 resolved 组上：create 明确拒绝（不静默丢掉节点成员）', () => {
  const { service, store } = createLinkedHarness()
  const origin = store.jointAt([0, 0, 0])
  assert.ok(origin !== undefined)
  expectFailure(
    groupsRequest(service, {
      action: 'create',
      group: { name: '特化组', membership: 'resolved' },
      jointIds: [origin.id],
    }),
    'group-membership-not-explicit',
  )
})
