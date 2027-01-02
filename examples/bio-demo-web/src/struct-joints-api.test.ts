/**
 * v7 joints 编辑端点（Phase 7）的契约测试。
 *
 * 端点只做 HTTP 适配（读 body / 调纯函数）；这里直接调纯函数，钉住的是：
 *  - 请求体形状（`coords` / `joints`）与**joint id 身份**，不是坐标；
 *  - 错误码可操作（悬空结点 / 仍有引用 → 409 + 引用清单）；
 *  - 响应把创建出的 joints 带回，客户端下一次移动不必按坐标猜身份。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  createMemberFromCoordsRequest,
  jointPatchRequest,
  jointRemoveRequest,
  jointSplitRequest,
  jointsBatchPatchRequest,
  jointsBatchRemoveRequest,
  jointsCreateRequest,
  jointsJoinRequest,
  jointsListRequest,
  membersRequest,
} from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { pointsOf, projectV6 } from './test-support.ts'
import { materialOf, rectFrameSection } from './struct-v8.ts'

const SECTION = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/**
 * 两根首尾相接的梁：1 → (0,0,0)–(6,0,0)，2 → (6,0,0)–(6,0,3)。
 *
 * 迁移后 joint：1 = (0,0,0)、2 = (6,0,0)、3 = (6,0,3)；构件 1 用 [1,2]、
 * 构件 2 用 [2,3]。共享结点 2 正好用来验证 join / split 与"删除有引用结点"。
 */
function sharedJointDocument(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: 'joints',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 3,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-1',
        points: [
          [6, 0, 0],
          [6, 0, 3],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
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

function createHarness(): { readonly service: StructEditService; readonly store: StructModelStore } {
  const store = openStore(sharedJointDocument())
  const service: StructEditService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: DocumentV8CoordinateSource): StructModelStore {
  return StructModelStore.from(documentV8FromCoordinates(document).document)
}

test('POST joints：批量建点返回 id；1 µm 内复用、snap:false 强制新建', () => {
  const { service, store } = createHarness()
  const result = jointsCreateRequest(service, {
    coords: [
      [0.0000002, 0, 0],
      [0, 3, 0],
    ],
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(
    result.joints.map((joint) => joint.id),
    [1, 4],
    '容差内复用 joint 1，新点拿 4（nextJointId）',
  )
  assert.equal(result.joints[0]?.created, false)
  assert.equal(result.joints[1]?.created, true)
  assert.deepEqual(store.getJoint(4)?.coords, [0, 3, 0])

  const forced = jointsCreateRequest(service, { coords: [[0, 0, 0]], snap: false })
  assert.equal(forced.ok, true)
  if (!forced.ok) return
  assert.notEqual(forced.joints[0]?.id, 1, 'snap:false 不使用已有坐标的身份')
})

test('POST joints：坏请求一次列全（空数组 / 非三元坐标）', () => {
  const { service } = createHarness()
  const empty = jointsCreateRequest(service, { coords: [] })
  assert.equal(empty.ok, false)
  if (empty.ok) return
  assert.equal(empty.issues[0]?.code, 'joint-coords-invalid')

  const bad = jointsCreateRequest(service, {
    coords: [
      [0, 0, Number.NaN],
      [0, 0],
    ],
  })
  assert.equal(bad.ok, false)
  if (bad.ok) return
  assert.deepEqual(
    bad.issues.map((candidate) => candidate.field),
    ['coords[0]', 'coords[1]'],
  )
})

test('PATCH joints/:id：按 id 移动，引用它的构件端点跟着走；响应回带最新结点', () => {
  const { service, store } = createHarness()
  const result = jointPatchRequest(service, 2, { coords: [8, 0, 0] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.deepEqual(store.getJoint(2)?.coords, [8, 0, 0])
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [8, 0, 0],
  ])
  assert.deepEqual(pointsOf(store, 2), [
    [8, 0, 0],
    [6, 0, 3],
  ], '共享该 joint 的另一根构件同样跟随')

  assert.deepEqual(result.joints[0]?.coords, [8, 0, 0])
  assert.equal(result.joints[0]?.id, 2)

  const missing = jointPatchRequest(service, 99, { coords: [0, 0, 0] })
  assert.equal(missing.ok, false)
  if (missing.ok) return
  assert.equal(missing.status, 404)
  assert.equal(missing.issues[0]?.code, 'joint-not-found')
})

test('DELETE joints/:id：仍有引用 → 409 + 逐条引用清单；无引用才删除', () => {
  const { service, store } = createHarness()
  const blocked = jointRemoveRequest(service, 2)
  assert.equal(blocked.ok, false)
  if (blocked.ok) return
  assert.equal(blocked.status, 409)
  assert.ok(
    blocked.issues.some((candidate) => candidate.code === 'joint-still-referenced'),
  )
  assert.ok(
    blocked.issues.some((candidate) => candidate.code === 'joint-referenced' && /构件 1/.test(candidate.message)),
  )
  assert.ok(
    blocked.issues.some((candidate) => candidate.code === 'joint-referenced' && /构件 2/.test(candidate.message)),
  )
  assert.notEqual(store.getJoint(2), undefined, '拒绝时文档不动')

  // 第 4 号结点没有任何引用：可以删除，且一条撤销恢复。
  const created = jointsCreateRequest(service, { coords: [[0, 9, 0]] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = created.joints[0]?.id ?? 0
  const removed = jointRemoveRequest(service, id)
  assert.equal(removed.ok, true, removed.ok ? '' : JSON.stringify(removed.issues))
  assert.equal(store.getJoint(id), undefined)
  assert.equal(store.undo(), true)
  assert.notEqual(store.getJoint(id), undefined)
})

test('POST joints/batch-remove：批量删节点 = 一步撤销，缺省自动修正编组 / 荷载 / 刚性连接', () => {
  const { service, store } = createHarness()
  const created = store.addJoints(
    [
      [20, 0, 0],
      [22, 0, 0],
    ],
    { snap: false },
  )
  const [first, second] = created
  assert.notEqual(first, undefined)
  assert.notEqual(second, undefined)
  if (first === undefined || second === undefined) return

  const groupId = store.addGroupV8({
    kind: 'point',
    name: '锚点组',
    membership: 'explicit',
    jointIds: [first.id],
    attributes: {},
  })
  const patternId = store.addPattern({ name: '恒载', kind: 'dead', loads: [] })
  const linkId = store.addRigidLinkV8({ master: first.id, slave: second.id, dofs: 7 })
  // 节点荷载的入口守卫要求锚点是构件端点：先建一根临时构件把这两个节点接上，
  // 借它把节点荷载写进文档，再删构件——荷载留在 joint 上（真实地"构件没了、
  // 荷载还锚在孤立节点上"），正好是删结点要自动修正的场景。
  const temporaryMember = store.addMemberV8({
    kind: 'frame',
    joints: [first.id, second.id],
    sectionId: 'sec-1',
  })
  store.addLoadV7(patternId, { kind: 'nodal', joint: first.id, components: { fz: -1000 } })
  store.removeMember(temporaryMember)
  assert.notEqual(store.getJoint(first.id), undefined, '删构件不回收 joint，节点荷载仍锚在它上面')
  const sizeBefore = store.commands.size

  const result = jointsBatchRemoveRequest(service, { ids: [first.id, second.id] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [first.id, second.id])
  assert.deepEqual(result.removed, [first.id, second.id])
  assert.deepEqual(result.cascaded?.groups, [groupId])
  assert.deepEqual(result.cascaded?.rigidLinks, [linkId])
  assert.deepEqual(result.cascaded?.patternLoads, [{ patternId, loadIndex: 0 }])
  assert.ok((result.cascaded?.notes?.length ?? 0) >= 1, 'notes 说明删了哪条刚性连接')

  assert.equal(store.getJoint(first.id), undefined)
  assert.equal(store.getJoint(second.id), undefined)
  assert.deepEqual(store.documentV8().groups[0]?.jointIds, undefined, '组里的节点成员被移除')
  assert.equal(store.rigidLinksV8().length, 0)
  assert.equal(store.commands.size, sizeBefore + 1, '两个节点 + 全部引用修正 = 一步撤销')

  assert.equal(store.undo(), true)
  assert.ok(store.getJoint(first.id))
  assert.equal(store.rigidLinksV8().length, 1)
  assert.deepEqual(store.documentV8().groups[0]?.jointIds, [first.id])
})

test('POST joints/batch-remove：cascade:false / 构件引用 → 409 + 引用清单，零写入', () => {
  const { service, store } = createHarness()
  const created = store.addJoints([[30, 0, 0]], { snap: false })
  const joint = created[0]
  assert.notEqual(joint, undefined)
  if (joint === undefined) return
  const groupId = store.addGroupV8({
    kind: 'point',
    name: '锚点组',
    membership: 'explicit',
    jointIds: [joint.id],
    attributes: {},
  })
  const patternId = store.addPattern({ name: '恒载', kind: 'dead', loads: [] })
  // 同上：借临时构件把节点荷载写进文档，再删构件（荷载留在 joint 上）。
  const companion = store.addJoints([[32, 0, 0]], { snap: false })[0]
  assert.notEqual(companion, undefined)
  if (companion === undefined) return
  const temporaryMember = store.addMemberV8({
    kind: 'frame',
    joints: [joint.id, companion.id],
    sectionId: 'sec-1',
  })
  store.addLoadV7(patternId, { kind: 'nodal', joint: joint.id, components: { fz: -1000 } })
  // 该用例要单独测试“节点仍被编组/荷载引用时删除被拒绝”。给节点一个名称，
  // 让“删构件清理无约束孤立节点”的新规则不把它顺手删掉。
  store.setJointName(joint.id, '锚点')
  store.removeMember(temporaryMember)
  const before = structuredClone(store.documentV8())
  const sizeBefore = store.commands.size

  const blocked = jointsBatchRemoveRequest(service, { ids: [joint.id], cascade: false })
  assert.equal(blocked.ok, false)
  if (blocked.ok) return
  assert.equal(blocked.status, 409)
  assert.equal(blocked.issues[0]?.code, 'joints-remove-failed')
  assert.match(blocked.issues[0]?.message ?? '', /编组/)
  assert.match(blocked.issues[0]?.message ?? '', /荷载样式/)
  assert.deepEqual(store.documentV8(), before, '拒绝时零写入')
  assert.equal(store.commands.size, sizeBefore, '拒绝不占撤销步')
  assert.ok(groupId > 0)

  // 构件端点：任何模式都拒绝（构件不能没有结点）。
  const memberJoint = store.memberJoints(1)?.[0]
  assert.notEqual(memberJoint, undefined)
  if (memberJoint === undefined) return
  const memberBlocked = jointsBatchRemoveRequest(service, { ids: [memberJoint] })
  assert.equal(memberBlocked.ok, false)
  if (memberBlocked.ok) return
  assert.equal(memberBlocked.status, 409)
})

test('POST joints/join：合并两端会得到零长度单元时整条拒绝', () => {
  const { service, store } = createHarness()
  // 构件 1 的两端 joint 1 / 2 合并 → [1,1]，零长度单元：必须拒绝。
  const degenerate = jointsJoinRequest(service, { target: 1, source: 2 })
  assert.equal(degenerate.ok, false)
  if (degenerate.ok) return
  assert.equal(degenerate.issues[0]?.code, 'joints-join-failed')
  assert.match(degenerate.issues[0]?.message ?? '', /重复的 joint id/)
  assert.deepEqual(store.memberJoints(1), [1, 2], '拒绝时文档不动')
})

test('POST joints/join：source 并入 target，引用全部重映射（可撤销）', () => {
  const { service, store } = createHarness()
  const created = store.addJoints(
    [
      [0, 0, 5],
      [0, 0, 6],
    ],
    { snap: false },
  )
  const [first, second] = created
  assert.notEqual(first, undefined)
  assert.notEqual(second, undefined)
  if (first === undefined || second === undefined) return
  const memberId = store.addMemberV8({
    kind: 'frame',
    joints: [first.id, second.id],
    sectionId: 'sec-1',
  })
  const joined = jointsJoinRequest(service, { target: 3, source: second.id })
  assert.equal(joined.ok, true, joined.ok ? '' : JSON.stringify(joined.issues))
  assert.equal(store.getJoint(second.id), undefined)
  assert.deepEqual(store.memberJoints(memberId), [first.id, 3], 'source 的引用改锚到 target')
  assert.deepEqual(store.memberJoints(1), [1, 2], '其它构件不受影响')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberJoints(memberId), [first.id, second.id], '一步撤销恢复合并')
})

test('POST joints/:id/split：共享结点按引用点拆成同坐标多身份', () => {
  const { service, store } = createHarness()
  // 结点属性留在原结点、新结点不继承——把属性放上去才能在响应里看到这条说明。
  store.setJointSupport(2, { preset: 'pinned' })
  const split = jointSplitRequest(service, 2)
  assert.equal(split.ok, true, split.ok ? '' : JSON.stringify(split.issues))
  if (!split.ok) return
  assert.equal(split.joints.length, 2)
  assert.deepEqual(
    split.joints.map((joint) => joint.id),
    [2, 4],
  )
  assert.deepEqual(store.getJoint(4)?.coords, [6, 0, 0], '拆出来的身份坐标相同')
  assert.notDeepEqual(store.memberJoints(1), store.memberJoints(2))
  // 拆分对结点属性做了用户看不见的裁决（原结点保留、新结点不继承）。
  // 响应必须把 notes 透出，否则用户只看到"拆完以后其中一个结点没有支座了"。
  assert.ok(Array.isArray(split.notes) && split.notes.length > 0, '响应必须带 notes')
})

test('PATCH joints/:id：结点属性 patch 后响应回带 support / csys / mass（GET 也读得到）', () => {
  const { service } = createHarness()
  const csys = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const patched = jointPatchRequest(service, 2, {
    support: { preset: 'pinned' },
    csys,
    name: '共享节点',
    mass: [1000, 0, 0, 0, 5, 0],
  })
  assert.equal(patched.ok, true, patched.ok ? '' : JSON.stringify(patched.issues))
  if (!patched.ok) return
  assert.equal(patched.joints[0]?.support?.preset, 'pinned')
  assert.deepEqual(patched.joints[0]?.csys, csys)
  assert.equal(patched.joints[0]?.name, '共享节点')
  assert.deepEqual(patched.joints[0]?.mass, [1000, 0, 0, 0, 5, 0])

  const listed = jointsListRequest(service)
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const joint = listed.joints.find((candidate) => candidate.id === 2)
  assert.equal(joint?.support?.preset, 'pinned')
  assert.deepEqual(joint?.csys, csys)
  assert.equal(joint?.name, '共享节点')
  assert.deepEqual(joint?.mass, [1000, 0, 0, 0, 5, 0])
})

test('PATCH joints/:id：非法 mass 拒绝且不写；null 清除 mass', () => {
  const { service } = createHarness()
  for (const bad of [[1, -1, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [1, 0, 0]]) {
    const rejected = jointPatchRequest(service, 2, { mass: bad })
    assert.equal(rejected.ok, false)
    if (!rejected.ok) {
      assert.ok(rejected.issues.some((issue) => issue.code.startsWith('joint-mass-')))
    }
  }
  assert.equal(service.document().joints.find((joint) => joint.id === 2)?.mass, undefined)
  const set = jointPatchRequest(service, 2, { mass: [1, 0, 0, 0, 0, 0] })
  assert.equal(set.ok, true)
  const cleared = jointPatchRequest(service, 2, { mass: null })
  assert.equal(cleared.ok, true)
  if (cleared.ok) assert.equal(cleared.joints[0]?.mass, undefined)
})

test('POST joints/batch-update：多条补丁 = 一步事务，一次 undo 全部恢复', () => {
  const { service, store } = createHarness()
  const csys = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const sizeBefore = store.commands.size
  const result = jointsBatchPatchRequest(service, {
    updates: [
      { id: 1, patch: { support: { preset: 'pinned' }, name: '柱脚1' } },
      { id: 2, patch: { support: { preset: 'fixed' }, csys, mass: [2000, 0, 0, 0, 0, 0] } },
    ],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'update')
  assert.deepEqual(result.ids, [1, 2])
  assert.equal(result.joints.length, 2)
  assert.equal(result.joints[0]?.support?.preset, 'pinned')
  assert.equal(result.joints[0]?.name, '柱脚1')
  assert.equal(result.joints[1]?.support?.preset, 'fixed')
  assert.deepEqual(result.joints[1]?.csys, csys)
  assert.deepEqual(result.joints[1]?.mass, [2000, 0, 0, 0, 0, 0])
  assert.equal(store.getJoint(1)?.support?.preset, 'pinned')
  assert.equal(store.getJoint(2)?.support?.preset, 'fixed')
  assert.deepEqual(store.getJoint(2)?.mass, [2000, 0, 0, 0, 0, 0])
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一步撤销')

  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(1)?.support, undefined)
  assert.equal(store.getJoint(1)?.name, undefined)
  assert.equal(store.getJoint(2)?.support, undefined)
  assert.equal(store.getJoint(2)?.csys, undefined)
})

test('POST joints/batch-update：任一补丁非法整批拒绝、零写入、不占撤销步', () => {
  const { service, store } = createHarness()
  const before = JSON.parse(JSON.stringify(store.documentV8()))
  const sizeBefore = store.commands.size

  const unknownField = jointsBatchPatchRequest(service, {
    updates: [
      { id: 1, patch: { support: { preset: 'pinned' } } },
      { id: 2, patch: { axis: [1, 0, 0] } },
    ],
  })
  assert.equal(unknownField.ok, false)
  if (!unknownField.ok) {
    assert.ok(
      unknownField.issues.some(
        (candidate) =>
          candidate.code === 'joint-patch-unknown-field' &&
          candidate.field === 'updates[1].patch.axis',
      ),
    )
  }
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, sizeBefore)

  const duplicate = jointsBatchPatchRequest(service, {
    updates: [
      { id: 1, patch: { support: { preset: 'pinned' } } },
      { id: 1, patch: { support: { preset: 'fixed' } } },
    ],
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) {
    assert.ok(duplicate.issues.some((candidate) => candidate.code === 'ids-duplicate'))
  }
  assert.deepEqual(store.documentV8(), before)

  const missing = jointsBatchPatchRequest(service, {
    updates: [
      { id: 1, patch: { support: { preset: 'pinned' } } },
      { id: 99, patch: { support: { preset: 'pinned' } } },
    ],
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 404)
    assert.ok(
      missing.issues.some(
        (candidate) =>
          candidate.code === 'joint-not-found' && candidate.field === 'updates[1].id',
      ),
    )
  }
  assert.deepEqual(store.documentV8(), before)

  const badSupport = jointsBatchPatchRequest(service, {
    updates: [{ id: 1, patch: { support: { preset: 'not-a-preset' } } }],
  })
  assert.equal(badSupport.ok, false)
  if (!badSupport.ok) {
    assert.ok(badSupport.issues.some((candidate) => candidate.code === 'support-preset-invalid'))
  }
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, sizeBefore)
})

test('GET joints：返回坐标与引用数（用于"移动前先查身份"）', () => {
  const { service } = createHarness()
  const listed = jointsListRequest(service)
  assert.equal(listed.ok, true)
  if (!listed.ok) return
  const byId = new Map(listed.joints.map((joint) => [joint.id, joint]))
  assert.equal(byId.get(2)?.references, 2, '共享结点被两根构件引用')
  assert.equal(byId.get(1)?.references, 1)
  assert.equal(byId.get(3)?.references, 1)
})

/* ─────────────────── 构件 create / update 走 joints ─────────────────── */

test('create：只给 joints → 按身份建构件，响应带 member + joints，0 次整份换算', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 3], sectionId: 'sec-1'},
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  const id = result.id ?? 0
  assert.deepEqual(store.memberJoints(id), [1, 3])
  assert.deepEqual(result.member, { id, kind: 'frame', joints: [1, 3] })
  assert.deepEqual(
    result.joints?.map((joint) => joint.id),
    [1, 3],
  )
  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(id), undefined)
})

test('create：joints 里有悬空 id → 逐项点名，文档不动', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const result = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 99], sectionId: 'sec-1'},
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.issues[0]?.code, 'member-joint-missing')
  assert.equal(result.issues[0]?.field, 'member.joints[1]')
  assert.deepEqual(projectV6(store), before)
})

test('create（坐标入口）：服务端建点后写 joint 引用；校验阶段只读一份文档', () => {
  const store = openStore(sharedJointDocument())
  let reads = 0
  let readsBeforeFirstEdit = -1
  const service: StructEditService = {
    document: () => {
      reads += 1
      return store.documentV8()
    },
    edit: (mutate) => {
      // 校验必须在 edit 之前完成；第一次 edit 时的读次数就是"同一请求为校验
      // 读了几份文档"（edit 之后的响应回读不算）。
      if (readsBeforeFirstEdit === -1) readsBeforeFirstEdit = reads
      mutate(store)
    },
  }

  const result = createMemberFromCoordsRequest(service, {
    member: {
      kind: 'frame',
      // 一端落在已有 joint 1，另一端是新点——坐标入口由服务端建点并复用身份。
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: 'sec-1',
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(readsBeforeFirstEdit, 1, '坐标分支只读一份文档做校验')
  assert.deepEqual(store.memberJoints(result.id ?? 0), [1, 4], '复用已有 joint，新点拿新 id')
  assert.deepEqual(
    result.joints?.map((joint) => joint.id),
    [1, 4],
    '响应里的 joints 来自真实建点结果，不是坐标兜底',
  )

  // 同一函数也接受 joints（AI 工具可能直接给身份）：走同一条实现。
  const byJoints = createMemberFromCoordsRequest(service, {
    member: { kind: 'frame', joints: [1, 3], sectionId: 'sec-1'},
  })
  assert.equal(byJoints.ok, true, byJoints.ok ? '' : JSON.stringify(byJoints.issues))
  if (!byJoints.ok) return
  assert.equal(readsBeforeFirstEdit, 1, 'joints 分支与坐标分支同一实现、同样只读一次')
  assert.deepEqual(store.memberJoints(byJoints.id ?? 0), [1, 3])
})

test('create（两条入口的 4xx 契约）：缺几何 / 混用坐标与 joints 各自保留错误码', () => {
  const { service } = createHarness()

  const noGeometry = createMemberFromCoordsRequest(service, {
    member: { kind: 'frame', sectionId: 'sec-1'},
  })
  assert.equal(noGeometry.ok, false)
  if (!noGeometry.ok) assert.equal(noGeometry.issues[0]?.code, 'member-points-invalid')

  // 只收 joints 的编辑端点仍明确提示"需要 member.joints"（不被坐标入口的文案吞掉）。
  const jointsMissing = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', sectionId: 'sec-1'},
  })
  assert.equal(jointsMissing.ok, false)
  if (!jointsMissing.ok) assert.equal(jointsMissing.issues[0]?.code, 'member-joints-missing')

  // joints 与旧几何字段同时给没有无歧义语义：按 v7 硬切口径拒绝，不静默挑一个。
  const mixed = createMemberFromCoordsRequest(service, {
    member: {
      kind: 'frame',
      joints: [1, 3],
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: 'sec-1',
    },
  })
  assert.equal(mixed.ok, false)
  if (!mixed.ok) assert.equal(mixed.issues[0]?.code, 'legacy-v6-edit-removed')
})

test('create：points 绘图捷径已删除 → 4xx 并指向 joints 入口', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 0, 6],
      ],
      sectionId: 'sec-1',
    },
  })
  assert.equal(result.ok, false, 'v7 硬切后 points 必须被拒绝')
  if (result.ok) return
  assert.equal(result.issues[0]?.code, 'legacy-v6-edit-removed')
  assert.match(result.issues[0]?.message ?? '', /joints/)
  assert.deepEqual(projectV6(store), before, '被拒请求不得写文档')
})

test('update：拒绝 points / corners / vertices（改按 joints 引用），错误码可操作', () => {
  const { service, store } = createHarness()
  for (const key of ['points', 'corners', 'vertices']) {
    const result = membersRequest(service, {
      action: 'update',
      id: 1,
      member: { [key]: [[0, 0, 0], [1, 0, 0]] },
    })
    assert.equal(result.ok, false, `${key} 必须被拒绝`)
    if (result.ok) continue
    assert.equal(result.issues[0]?.code, 'member-update-geometry-removed')
    assert.match(result.issues[0]?.message ?? '', /joints/)
  }
  assert.deepEqual(store.memberJoints(1), [1, 2], '被拒请求不改几何')
})

test('update：只给 joints + 属性 → joint 身份保持，属性与几何一起生效', () => {
  const { service, store } = createHarness()
  const created = jointsCreateRequest(service, { coords: [[0, 0, 2]] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const newJoint = created.joints[0]?.id ?? 0
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { joints: [1, newJoint], name: '斜梁', beta: 0.1 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(store.memberJoints(1), [1, newJoint])
  assert.equal(store.memberV8(1)?.name, '斜梁')
  assert.equal(store.memberV8(1)?.beta, 0.1)
  assert.deepEqual(result.member?.joints, [1, newJoint])
})

test('update：joints 个数不对 / 悬空 → 拒绝且不写（与 create 同一套守卫）', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const badCount = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { joints: [1] },
  })
  assert.equal(badCount.ok, false)
  if (!badCount.ok) {
    assert.equal(badCount.issues[0]?.code, 'member-joints-count-invalid')
    assert.match(badCount.issues[0]?.message ?? '', /2 个 joint/)
  }

  const dangling = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { joints: [1, 99] },
  })
  assert.equal(dangling.ok, false)
  assert.deepEqual(projectV6(store), before)
})
