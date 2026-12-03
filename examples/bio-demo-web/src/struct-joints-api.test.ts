/**
 * v7 joints 编辑端点（Phase 7）的契约测试。
 *
 * 端点只做 HTTP 适配（读 body / 调纯函数）；这里直接调纯函数，钉住的是：
 *  - 请求体形状（`coords` / `joints`）与**joint id 身份**，不是坐标；
 *  - 错误码可操作（悬空结点 / 仍有引用 → 409 + 引用清单）；
 *  - 编辑一次**不整份换算**（`v6EditConversionCount` 增量为 0）；
 *  - 响应把创建出的 joints 带回，客户端下一次移动不必按坐标猜身份。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore, v6EditConversionCount } from '@building-in-one/bio-struct-model'

import {
  jointMoveRequest,
  jointRemoveRequest,
  jointSplitRequest,
  jointsCreateRequest,
  jointsJoinRequest,
  jointsListRequest,
  membersRequest,
} from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/**
 * 两根首尾相接的梁：1 → (0,0,0)–(6,0,0)，2 → (6,0,0)–(6,0,3)。
 *
 * 迁移后 joint：1 = (0,0,0)、2 = (6,0,0)、3 = (6,0,3)；构件 1 用 [1,2]、
 * 构件 2 用 [2,3]。共享结点 2 正好用来验证 join / split 与"删除有引用结点"。
 */
function sharedJointDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        sectionId: 1,
        materialId: 1,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 1,
        materialId: 1,
        points: [
          [6, 0, 0],
          [6, 0, 3],
        ],
      },
    ],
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

function createHarness(): { readonly service: StructEditService; readonly store: StructModelStore } {
  const store = StructModelStore.from(sharedJointDocument())
  const service: StructEditService = {
    document: () => store.snapshot(),
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

test('POST joints：批量建点返回 id；1 µm 内复用、snap:false 强制新建', () => {
  const { service, store } = createHarness()
  const conversions = v6EditConversionCount()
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
  assert.equal(v6EditConversionCount() - conversions, 0, '建点不做整份 v6→v7 换算')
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

test('PATCH joints/:id：按 id 移动，引用它的构件端点跟着走；未知 id → 404', () => {
  const { service, store } = createHarness()
  const result = jointMoveRequest(service, 2, { coords: [8, 0, 0] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.deepEqual(store.getJoint(2)?.coords, [8, 0, 0])
  assert.deepEqual(store.get(1)?.points, [
    [0, 0, 0],
    [8, 0, 0],
  ])
  assert.deepEqual(store.get(2)?.points, [
    [8, 0, 0],
    [6, 0, 3],
  ], '共享该 joint 的另一根构件同样跟随')

  const missing = jointMoveRequest(service, 99, { coords: [0, 0, 0] })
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
  const memberId = store.addMemberV7({
    kind: 'frame',
    joints: [first.id, second.id],
    sectionId: 1,
    materialId: 1,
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
  const conversions = v6EditConversionCount()
  const result = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 3], sectionId: 1, materialId: 1 },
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
  assert.equal(v6EditConversionCount() - conversions, 0)
  assert.equal(store.undo(), true)
  assert.equal(store.memberV7(id), undefined)
})

test('create：joints 里有悬空 id → 逐项点名，文档不动', () => {
  const { service, store } = createHarness()
  const before = store.snapshot()
  const result = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 99], sectionId: 1, materialId: 1 },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.issues[0]?.code, 'member-joint-missing')
  assert.equal(result.issues[0]?.field, 'member.joints[1]')
  assert.deepEqual(store.snapshot(), before)
})

test('create：仍接受 points 作为绘图捷径，但响应带回真实 joint id', () => {
  const { service, store } = createHarness()
  const conversions = v6EditConversionCount()
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 0, 6],
      ],
      sectionId: 1,
      materialId: 1,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  const id = result.id ?? 0
  const joints = store.memberJoints(id) ?? []
  assert.equal(joints.length, 2)
  assert.deepEqual(
    result.joints?.map((joint) => joint.id),
    joints,
    '响应里的 joints 与文档里的构件拓扑一致',
  )
  // 端点 (0,0,0) 落在既有 joint 1 上：复用身份，不新建重复结点。
  assert.equal(joints[0], 1)
  assert.equal(v6EditConversionCount() - conversions, 0, 'points 创建也直接写 v7')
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
  const conversions = v6EditConversionCount()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { joints: [1, newJoint], name: '斜梁', beta: 0.1 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(store.memberJoints(1), [1, newJoint])
  assert.equal(store.memberV7(1)?.name, '斜梁')
  assert.equal(store.memberV7(1)?.beta, 0.1)
  assert.equal(v6EditConversionCount() - conversions, 0)
  assert.deepEqual(result.member?.joints, [1, newJoint])
})

test('update：joints 个数不对 / 悬空 → 拒绝且不写（与 create 同一套守卫）', () => {
  const { service, store } = createHarness()
  const before = store.snapshot()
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
  assert.deepEqual(store.snapshot(), before)
})
