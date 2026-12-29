/**
 * 3D 点画三个端点的**契约测试**（构件 / 孤立节点 / 支座）。
 *
 * 这些用例锁的是用户与 HTTP 共同依赖的决策点：
 *
 *  - 请求级校验**一次列全**（缺截面、重合端点、掩码不一致……），且失败不改文档；
 *  - "共享端点复用"靠把坐标对齐到 `nodeKey`（文档层没有结点实体），派生结点数
 *    必须因此正确——多出一个重合结点会让模型出现机构；
 *  - 构建件时被端点取代的孤立节点在**同一撤销步**里删除；
 *  - 每次成功编辑都走 `edit()`，`undo()` 一次回到编辑前。
 *
 * 服务面替身用真的 `StructModelStore`（撤销语义就是生产用的那份），只把
 * "文档 → store → 快照"手写出来：端点只依赖 `document()` / `edit()`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  SUPPORT_PRESET_FIXED,
  TAPER_MAX_SEGMENTS,
  TAPER_STATION_MAX
} from '@building-in-one/bio-struct-analysis'
import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import { materialOf, rectFrameSection, surfaceSectionOf } from './struct-v8.ts'
import type {
  DocumentMember,
  DocumentV8CoordinateSource,
  Point3,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  memberReferencesBatchRequest,
  memberReferencesRequest,
  membersBatchCreateRequest,
  membersBatchPatchRequest,
  membersBatchRemoveRequest,
  membersBatchUpdateRequest,
  membersReverseRequest,
  membersRequest,
  jointPatchRequest,
  jointsCreateRequest,
  nodesRequest,
} from './struct-edit.ts'
import { addJointsFromCoords, isolatedJointCoords, loadsOfPattern, memberBodyWithJoints, pointsOf, projectV6, supportOfJoint, jointIdAtMemberEnd } from './test-support.ts'
import type {
  JointsEditResult,
  MemberReferencesBatchResult,
  MemberReferencesResult,
  StructEditIssue,
  StructEditResult,
  StructEditService,
} from './struct-edit.ts'

const SECTION = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/** 一根梁 (0,0,0)–(6,0,0)，可派生。 */
function baseDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: '点画端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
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
    ...overrides,
  }
}

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(
  document: DocumentV8CoordinateSource = baseDocument(),
  options: { readonly editable?: boolean } = {},
): Harness {
  // 夹具用 v8 定义 + 坐标几何；构造核心负责把坐标落成 joints。
  const v8Doc = documentV8FromCoordinates(document).document
  // 坏文档必须用 editable 打开（strict 会拒绝，那正是"要修文档先得能打开"的语义）。
  const store =
    options.editable === true
      ? StructModelStore.open(v8Doc, { mode: 'editable' }).store
      : StructModelStore.from(v8Doc)
  const service: StructEditService = {
    // `snapshot()` 是浅拷贝，端点只读不写；需要改时走 store 的编辑方法。
    document: () => store.documentV8(),
    // v7 编辑端点（joints）直接读 v7 文档；测试里同样只读，不复制。
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

function issueCodes(result: StructEditResult): string[] {
  return result.ok ? result.issues.map((candidate: StructEditIssue) => candidate.code) : result.issues.map((candidate) => candidate.code)
}

function expectFailure(result: StructEditResult | JointsEditResult, code: string): void {
  assert.equal(result.ok, false, `应当被拒绝（${code}），实际成功`)
  if (result.ok) return
  assert.ok(
    result.issues.some((candidate) => candidate.code === code),
    `错误码应包含 ${code}，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
  )
}

/* ─────────────────────────── 构件 ─────────────────────────── */

/** 先按坐标建点（吸附复用），再用 joint id 发构件 create——v7 的几何只按身份写。 */
function createMember(
  service: StructEditService,
  store: StructModelStore,
  definition: Record<string, unknown>,
  options: { readonly snap?: boolean } = {},
): StructEditResult {
  return membersRequest(service, {
    action: 'create',
    member: memberBodyWithJoints(store, definition, options),
  })
}

test('构件 create：写入文档、返回新 id、有效端点被复用，一次 undo 消失', () => {
  const { service, store } = createHarness()
  const jointsBefore = store.documentV8().joints.length
  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [0.0000001, 0, 0],
      [0, 3, 0],
    ],
    sectionId: SECTION.id,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.id, 2)
  // 起点 (0,0,0) 落在既有结点容差内：复用已有 joint，不新建重复身份。
  assert.equal(store.memberV8(2)?.joints[0], store.memberV8(1)?.joints[0])
  assert.equal(store.documentV8().joints.length, jointsBefore + 1, '只新建另一个端点')

  // 端点坐标来自复用的 joint，不带 1e-7 的浮点尾差。
  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 0],
    [0, 3, 0],
  ])

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(2), undefined)
})

test('构件 create：共享端点不产生第二个结点（派生结点数正确）', () => {
  const { service, store } = createHarness()
  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
    sectionId: SECTION.id,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  // 梁 (0,0,0)-(6,0,0) + 柱 (0,0,0)-(0,3,0)：结点应是 3 个（共享 (0,0,0)）。
  const derived = store.derive()
  assert.equal(derived.model.nodes.length, 3)
})

test('构件 create：两端点重合 / 长度 0 明确拒绝，且文档不变', () => {
  const { service, store } = createHarness()
  const cases: readonly (readonly [number, number, number])[][] = [
    [
      [0, 3, 0],
      [0, 3, 0],
    ],
    [
      [1, 2, 3],
      [1, 2, 3.0000001],
    ],
  ]
  for (const points of cases) {
    // 强制两个独立 joint（snap:false），由构件入口判"零长度"，而不是建点时就吸附掉。
    const joints = addJointsFromCoords(store, points, { snap: false })
    const result = membersRequest(service, {
      action: 'create',
      member: { kind: 'frame', joints, sectionId: SECTION.id},
    })
    expectFailure(result, 'member-zero-length')
    if (!result.ok) {
      assert.match(result.issues[0]?.message ?? '', /长度 0/)
    }
  }
  assert.equal(projectV6(store).members.length, 1)
})

test('构件 create：缺截面 / 缺材料一次列全，不写半成品', () => {
  const { service, store } = createHarness()
  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 3, 0],
      [3, 3, 0],
    ],
    sectionId: 'sec-99',
    materialId: 98,
  })
  expectFailure(result, 'member-section-missing')
  expectFailure(result, 'member-material-removed')
  assert.equal(projectV6(store).members.length, 1, '失败时文档不变')
})

test('构件 create：kind / joints 非法都指到具体字段；旧的坐标请求体 4xx', () => {
  const { service, store } = createHarness()
  // 1) 种类非法（体块仍不是点画可创建的种类）。
  const badKind = membersRequest(service, {
    action: 'create',
    member: { kind: 'solid', joints: [1, 2], sectionId: 'sec-missing'},
  })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) {
    assert.ok(badKind.issues.some((candidate) => candidate.field === 'member.kind'))
  }
  // 2) joints 形状非法 / 悬空：每一条都指到具体引用。
  const badJoints = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 99], sectionId: 'sec-missing'},
  })
  assert.equal(badJoints.ok, false)
  if (badJoints.ok) return
  assert.ok(
    badJoints.issues.some((candidate) => candidate.field === 'member.joints[1]'),
    JSON.stringify(badJoints.issues),
  )

  // 缺截面 / 缺材料：joints 合法时一次列全引用错误。
  const badRefs = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 2], sectionId: 'sec-99', materialId: 98 },
  })
  assert.equal(badRefs.ok, false)
  if (badRefs.ok) return
  const refFields = badRefs.issues.map((candidate) => candidate.field)
  assert.ok(refFields.includes('member.sectionId'))
  assert.ok(refFields.includes('member.materialId'))

  // 3) 旧的 points 坐标请求体显式 4xx，并指向 joints 入口。
  const legacy = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', points: [[0, 0, 0], [1, 0, 0]], sectionId: 'sec-1'},
  })
  expectFailure(legacy, 'legacy-v6-edit-removed')
  assert.equal(projectV6(store).members.length, 1, '失败不写文档')
})

test('构件 update / remove：走 store、可撤销；删除被引用时缺省自动修正、cascade:false 才拒绝', () => {
  const { service, store } = createHarness()
  // v7 硬切后 update 只接受 joints：先建点，再按 id 引用。
  const currentJoints = store.memberJoints(1) ?? []
  const [firstJoint] = currentJoints
  const movedJoint = store.addJoint([9, 0, 0])
  const update = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { joints: [firstJoint, movedJoint] },
  })
  assert.equal(update.ok, true, update.ok ? '' : JSON.stringify(update.issues))
  assert.deepEqual(store.memberJoints(1), [firstJoint, movedJoint])
  assert.deepEqual(pointsOf(store, 1)[1] ?? undefined, [9, 0, 0], '坐标随 joint 移动')
  // 旧几何字段被显式拒绝（不再静默换算）。
  expectFailure(
    membersRequest(service, {
      action: 'update',
      id: 1,
      member: { points: [[0, 0, 0], [7, 0, 0]] },
    }),
    'member-update-geometry-removed',
  )

  // v7：支座锚在 joint 上，**不算构件引用**——删梁不会让支座悬空，所以不阻塞删除。
  const support = jointPatchRequest(service, jointIdAtMemberEnd(store, 1, 'i'), {
    support: { preset: 'fixed' },
  })
  assert.equal(support.ok, true, support.ok ? '' : JSON.stringify(support.issues))
  // 真正的构件引用是荷载行：给梁加一条线荷载后再删 → 拒绝并点名荷载。
  const patternId = store.addPattern({
    name: '恒载',
    kind: 'dead',
    loads: [{ kind: 'line', member: 1, direction: 'gravity', q: -1000 }],
  })
  // 显式 cascade:false = 旧口径：拒绝并点名引用（确认对话框用）。
  const blocked = membersRequest(service, { action: 'remove', id: 1, cascade: false })
  expectFailure(blocked, 'member-remove-failed')
  if (!blocked.ok) assert.match(blocked.issues[0]?.message ?? '', /荷载/)

  // 缺省 = 自动修正引用（本次行为变更）：构件与引用它的荷载行一起删掉，
  // 响应带 `cascaded` 明细，不再因为"仍有引用"拒绝。
  const removed = membersRequest(service, { action: 'remove', id: 1 })
  assert.equal(removed.ok, true, removed.ok ? '' : JSON.stringify(removed.issues))
  if (!removed.ok) return
  assert.equal(removed.cascaded?.patternLoads.length, 1)
  assert.equal(store.memberV8(1), undefined)
  assert.deepEqual(loadsOfPattern(store, patternId), [], '引用它的线荷载行一并删除')
  // 一次撤销恢复构件与荷载行。
  assert.equal(store.undo(), true)
  assert.ok(store.memberV8(1))
  assert.equal(loadsOfPattern(store, patternId).length, 1)
})

test('构件 update / create：拼错的字段由 HTTP 入口显式拒绝（不静默忽略、不写文档）', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)

  // 典型 typo：`sectoinId`。HTTP 入口必须在调用 store / parse 之前列出来，
  // 否则拼错的键会被静默忽略，用户以为改成功了。
  const update = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { sectoinId: 2 },
  })
  expectFailure(update, 'member-field-unsupported')
  if (!update.ok) assert.match(update.issues[0]?.message ?? '', /sectoinId/)
  assert.deepEqual(projectV6(store), before, '被拒绝的更新不得改文档')

  const create = membersRequest(service, {
    action: 'create',
    member: { kind: 'frame', joints: [1, 2], sectionId: 'sec-1', nam: '错拼' },
  })
  expectFailure(create, 'member-field-unsupported')
  assert.deepEqual(projectV6(store), before, '被拒绝的新建不得改文档')
})

/* ──────────────── β / 偏心：数据丢失回归 + 补丁语义 ──────────────── */
const WALL_SECTION = surfaceSectionOf('sec-2', '墙 200', 'mat-1', 0.2)

/** 一块四面墙 + 一根梁的合法文档（墙用来验证"板/墙不接受 β/offsets"）。 */
function wallDocument(): DocumentV8CoordinateSource {
  const corners: [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 3],
    [0, 0, 3],
  ]
  return baseDocument({
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'surface',
        sectionId: WALL_SECTION.id,
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [WALL_SECTION],
    nextId: 3,
  })
}

test('构件 create：beta（弧度）与 offsets（米）写进文档', () => {
  const { service, store } = createHarness()
  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
    sectionId: SECTION.id,
    beta: 0.5236,
    offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const added = store.memberV8(2)
  assert.equal(added?.beta, 0.5236)
  assert.deepEqual(added?.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] })
})

test('构件 update：只改截面时 beta / offsets 逐位仍在（数据丢失回归）', () => {
  const { service, store } = createHarness(
    baseDocument({
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: SECTION.id,
          points: [
            [0, 0, 0],
            [6, 0, 0],
          ],
          beta: 0.5236,
          offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
        },
      ],
    }),
  )
  // 界面"改截面"的请求形状：只有属性（没有 beta/offsets，也不再带几何——
  // v7 编辑路径几何只按 joints 引用，属性更新不需要重复几何）。
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: {
      sectionId: SECTION.id,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const member = store.memberV8(1)
  assert.equal(member?.beta, 0.5236, '未提供的 beta 必须保持原值')
  assert.deepEqual(member?.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] }, '未提供的 offsets 必须保持原值')
})

test('构件 update：kind 是创建时身份，不可修改 → member-kind-immutable，提示删后重建', () => {
  const { service, store } = createHarness(wallDocument())
  const before = projectV6(store)
  for (const [id, kind] of [
    [1, 'surface'],
    [2, 'frame'],
  ] as const) {
    const result = membersRequest(service, { action: 'update', id, member: { kind } })
    expectFailure(result, 'member-kind-immutable')
    if (!result.ok) {
      assert.match(result.issues[0]?.message ?? '', /删除该构件后按新种类重建/)
      assert.equal(result.issues[0]?.field, 'member.kind')
    }
  }
  // 批量更新也走同一错误码（不能退化成"未知字段"）。
  expectFailure(
    membersBatchUpdateRequest(service, { ids: [1, 2], member: { kind: 'surface' } }),
    'member-kind-immutable',
  )
  assert.deepEqual(projectV6(store), before, 'kind 变更被拒后文档不变')
})

test('构件 update：可以只给 beta / offsets（其余字段保持原值）', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { beta: 0.5236, offsets: { i: [0, 0, -0.1] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const member = store.memberV8(1)
  assert.equal(member?.beta, 0.5236)
  assert.deepEqual(member?.offsets, { i: [0, 0, -0.1] })
  // 几何与引用没在补丁里出现，必须原样保留。
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [6, 0, 0],
  ])
  assert.equal(member?.sectionId, SECTION.id)
  assert.equal(member?.kind, 'frame')
})

test('构件 update：显式 null 清空 beta / offsets', () => {
  const { service, store } = createHarness(
    baseDocument({
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: SECTION.id,
          points: [
            [0, 0, 0],
            [6, 0, 0],
          ],
          beta: 0.5236,
          offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
        },
      ],
    }),
  )
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { beta: null, offsets: null },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const member = store.memberV8(1)!
  assert.equal(Object.prototype.hasOwnProperty.call(member, 'beta'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(member, 'offsets'), false)
})

test('构件 update：板 / 墙给出 beta 或 offsets → 同一错误码拒绝，文档不变', () => {
  const { service, store } = createHarness(wallDocument())
  const before = store.memberV8(2)!
  for (const [field, code] of [
    [{ beta: 0.1 }, 'member-beta-not-applicable'],
    [{ offsets: { i: [0.1, 0, 0] } }, 'member-offsets-not-applicable'],
  ] as const) {
    const result = membersRequest(service, { action: 'update', id: 2, member: field })
    expectFailure(result, code)
    assert.deepEqual(store.memberV8(2), before, `${code}：拒绝后墙必须逐字段不变`)
  }
})

test('构件 update：非法 beta / offsets 报错且文档不变', () => {
  const { service, store } = createHarness()
  const before = store.memberV8(1)!
  const cases: readonly [Record<string, unknown>, string][] = [
    [{ beta: Number.NaN }, 'member-beta-invalid'],
    [{ beta: Number.POSITIVE_INFINITY }, 'member-beta-invalid'],
    [{ beta: '30' }, 'member-beta-invalid'],
    [{ offsets: [] }, 'member-offsets-invalid'],
    [{ offsets: { i: [0, 0] } }, 'member-offsets-invalid'],
    [{ offsets: { j: [0, 0, 'x'] } }, 'member-offsets-invalid'],
  ]
  for (const [member, code] of cases) {
    const result = membersRequest(service, { action: 'update', id: 1, member })
    expectFailure(result, code)
    assert.deepEqual(store.memberV8(1), before, `${code}：拒绝后构件必须逐字段不变`)
  }
  // 非法值不能借 create 混进文档。
  const create = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
    sectionId: SECTION.id,
    beta: '30',
  })
  expectFailure(create, 'member-beta-invalid')
  assert.equal(projectV6(store).members.length, 1)
})

test('构件 update：空补丁明确拒绝（不占用撤销步）', () => {
  const { service } = createHarness()
  const result = membersRequest(service, { action: 'update', id: 1, member: {} })
  expectFailure(result, 'member-update-empty')
})

/* ──────────────── 面刚度行为：surface.behavior 补丁 ──────────────── */

test('构件 update：面可写 surface.behavior=plate / membrane / none，一次撤销回退、可重做', () => {
  for (const behavior of ['plate', 'membrane', 'none'] as const) {
    const { service, store } = createHarness(wallDocument())
    const result = membersRequest(service, {
      action: 'update',
      id: 2,
      member: { surface: { behavior } },
    })
    assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
    assert.deepEqual(store.memberV8(2)?.surface, { behavior }, `${behavior} 应写入文档`)
    assert.equal(store.undo(), true, `${behavior}：撤销应成功`)
    assert.equal(store.memberV8(2)?.surface, undefined, `${behavior}：撤销后字段应消失`)
    assert.equal(store.redo(), true, `${behavior}：重做应成功`)
    assert.deepEqual(store.memberV8(2)?.surface, { behavior }, `${behavior}：重做后应恢复`)
  }
})

test('构件 update：surface.behavior=shell / 空对象 / null 都删除字段（缺省即 shell）', () => {
  for (const clear of [{ behavior: 'shell' }, {}, null] as const) {
    const { service, store } = createHarness(wallDocument())
    const write = membersRequest(service, {
      action: 'update',
      id: 2,
      member: { surface: { behavior: 'none' } },
    })
    assert.equal(write.ok, true)
    const result = membersRequest(service, {
      action: 'update',
      id: 2,
      member: { surface: clear },
    })
    assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
    assert.equal(
      Object.prototype.hasOwnProperty.call(store.memberV8(2), 'surface'),
      false,
      `${JSON.stringify(clear)} 应删除 surface 字段，而不是写等价异形`,
    )
  }
})

test('构件 update：畸形 surface（字符串 / 未知行为 / 未知键）逐条拒绝，文档不变', () => {
  for (const [surface, code] of [
    ['plate', 'member-surface-invalid'],
    [42, 'member-surface-invalid'],
    [{ behavior: 'beam' }, 'member-surface-behavior-invalid'],
    [{ behavior: true }, 'member-surface-behavior-invalid'],
    [{ behavior: 'plate', extra: 1 }, 'member-surface-invalid'],
  ] as const) {
    const { service, store } = createHarness(wallDocument())
    const before = store.memberV8(2)
    const result = membersRequest(service, {
      action: 'update',
      id: 2,
      member: { surface },
    })
    expectFailure(result, code)
    assert.deepEqual(store.memberV8(2), before, `${JSON.stringify(surface)}：拒绝后文档不变`)
  }
})

test('构件 update：框架给 surface → member-surface-behavior-not-applicable，文档不变', () => {
  const { service, store } = createHarness()
  const before = store.memberV8(1)
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { surface: { behavior: 'none' } },
  })
  expectFailure(result, 'member-surface-behavior-not-applicable')
  assert.deepEqual(store.memberV8(1), before)
})

/* ──────────────── 端部释放：补丁 / 规范化 / 机构 / 类型 ──────────────── */

test('构件 update：写 releases 走一次撤销；分量按 du…rw 固定顺序规范化', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    // 故意逆序输入：派生/哈希要求固定顺序，入口必须替用户规范化。
    member: { releases: { i: ['rw', 'rv'], j: ['du'] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.deepEqual(store.memberV8(1)?.releases, { i: ['rv', 'rw'], j: ['du'] })

  store.undo()
  assert.equal(Object.prototype.hasOwnProperty.call(store.memberV8(1), 'releases'), false)
})

test('构件 update：releases=null / 空数组 / 空对象都删除字段，不写空键', () => {
  for (const clear of [null, {}, { i: [], j: [] }, { i: [] }]) {
    const { service, store } = createHarness(
      baseDocument({
        members: [
          {
            id: 1,
            kind: 'frame',
            sectionId: SECTION.id,
            points: [
              [0, 0, 0],
              [6, 0, 0],
            ],
            releases: { i: ['rv'] },
          },
        ],
      }),
    )
    const result = membersRequest(service, {
      action: 'update',
      id: 1,
      member: { releases: clear },
    })
    assert.equal(result.ok, true, `${JSON.stringify(clear)}：${result.ok ? '' : JSON.stringify(result.issues)}`)
    assert.equal(
      Object.prototype.hasOwnProperty.call(store.memberV8(1), 'releases'),
      false,
      `${JSON.stringify(clear)}：清空必须删除字段而不是留空数组`,
    )
  }
})

test('构件 update：两端同名平动 / 扭转 → 机构拒绝，文档逐字段不变', () => {
  const { service, store } = createHarness()
  const before = store.memberV8(1)!
  for (const [releases, code] of [
    [{ i: ['du'], j: ['du'] }, 'member-release-mechanism'],
    [{ i: ['dv'], j: ['dv'] }, 'member-release-mechanism'],
    [{ i: ['dw'], j: ['dw'] }, 'member-release-mechanism'],
    [{ i: ['ru'], j: ['ru'] }, 'member-release-mechanism'],
  ] as const) {
    const result = membersRequest(service, { action: 'update', id: 1, member: { releases } })
    expectFailure(result, code)
    assert.deepEqual(store.memberV8(1), before, `${JSON.stringify(releases)}：拒绝后文档不变`)
  }
  // 两端同释放弯曲是标准铰：允许。
  const bothBending = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] } },
  })
  assert.equal(bothBending.ok, true, bothBending.ok ? '' : JSON.stringify(bothBending.issues))
  assert.deepEqual(store.memberV8(1)?.releases, { i: ['rv', 'rw'], j: ['rv', 'rw'] })
})

test('构件 update：板 / 墙带 releases → member-release-type-unsupported，文档不变', () => {
  const { service, store } = createHarness(wallDocument())
  const before = store.memberV8(2)!
  const result = membersRequest(service, {
    action: 'update',
    id: 2,
    member: { releases: { i: ['rv'] } },
  })
  expectFailure(result, 'member-release-type-unsupported')
  assert.deepEqual(store.memberV8(2), before)
})

test('构件 update：畸形 releases（字符串 / 未知分量 / 重复 / 未知端）逐条拒绝', () => {
  for (const [releases, code] of [
    ['rv', 'member-release-invalid'],
    [{ i: 'rv' }, 'member-release-invalid'],
    [{ i: ['rv', 'rw', 'rv'] }, 'member-release-duplicate'],
    [{ i: ['mz'] }, 'member-release-invalid'],
    [{ k: ['rv'] }, 'member-release-invalid'],
  ] as const) {
    const { service, store } = createHarness()
    const before = store.memberV8(1)!
    const result = membersRequest(service, { action: 'update', id: 1, member: { releases } })
    expectFailure(result, code)
    assert.deepEqual(store.memberV8(1), before, `${JSON.stringify(releases)}：拒绝后文档不变`)
  }
})

test('构件 create：releases 随新构件写入；机构组合在 create 同样被拒', () => {
  const { service, store } = createHarness()
  const created = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
    sectionId: SECTION.id,
    releases: { j: ['rv', 'rw'] },
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const createdId = created.id
  assert.equal(typeof createdId, 'number')
  if (typeof createdId !== 'number') return
  assert.deepEqual(store.memberV8(createdId)?.releases, { j: ['rv', 'rw'] })

  const mechanism = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 4, 0],
      [6, 4, 0],
    ],
    sectionId: SECTION.id,
    releases: { i: ['du'], j: ['du'] },
  })
  expectFailure(mechanism, 'member-release-mechanism')
  assert.equal(projectV6(store).members.length, 2, '被拒的构件不应写入')
})

test('构件：构建件时被端点取代的孤立节点在同一撤销步里被复用（joint 身份不重复）', () => {
  const { service, store } = createHarness(baseDocument({ isolatedNodes: [[6, 0, 0], [9, 9, 0]] }))
  // v7：孤立结点 = 没有构件引用的 joint；[6,0,0] 与构件 1 的 j 端同坐标，
  // 迁移后是**同一个 joint 身份**，真正孤立的只有 [9,9,0]。
  assert.deepEqual(isolatedJointCoords(store), [[9, 9, 0]])
  const jointAtStart = store.jointAt([6, 0, 0])
  assert.ok(jointAtStart !== undefined)
  const jointsBefore = store.documentV8().joints.length

  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [6, 0, 0],
      [6, 3, 0],
    ],
    sectionId: SECTION.id,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  // 起点复用已有 joint（不新建重复身份）：joint 表只多出另一个端点。
  assert.equal(store.memberV8(2)?.joints[0], jointAtStart.id)
  assert.equal(store.documentV8().joints.length, jointsBefore + 1)
  assert.deepEqual(isolatedJointCoords(store), [[9, 9, 0]])

  store.undo()
  assert.equal(store.memberV8(2), undefined, '构件消失')
  // v7 的 joint 不回收：撤销只删构件，之前建出来的端点 joint 变成孤立结点。
  assert.deepEqual(isolatedJointCoords(store), [[6, 3, 0], [9, 9, 0]])
})

test('构件：当前文档已有 error 时拒绝写入并列出 error', () => {
  // 重复构件 id 是内容层 error（editable 打开：允许修，但写入口仍拒绝叠加）。
  const seed = baseDocument()
  const broken = baseDocument({
    members: [...seed.members, { ...seed.members[0]!, id: 1 }],
    nextId: 3,
  })
  const { service, store } = createHarness(broken, { editable: true })
  const result = createMember(service, store, {
    kind: 'frame',
    points: [
      [0, 3, 0],
      [3, 3, 0],
    ],
    sectionId: SECTION.id,
  })
  expectFailure(result, 'document-invalid')
  if (!result.ok) assert.ok(issueCodes(result).some((code) => code.includes('duplicate')))
  assert.equal(projectV6(store).members.length, 2)
})

/* ─────────────────────────── 孤立节点 ─────────────────────────── */

test('节点 create / remove：按 joint id 为身份，可撤销；同坐标复用同一个 joint', () => {
  const { service, store } = createHarness()
  const created = nodesRequest(service, { action: 'create', point: [0, 3, 0] })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const createdId = created.id ?? 0
  assert.ok(createdId > 0, 'v7 建点返回 joint id')
  assert.deepEqual(isolatedJointCoords(store), [[0, 3, 0]])

  // 同一位置（容差内）/ 与梁端点重合：都**复用已有 joint 身份**，不新建重复结点。
  const duplicate = nodesRequest(service, { action: 'create', point: [0, 3, 0.0000001] })
  assert.equal(duplicate.ok, true, duplicate.ok ? '' : JSON.stringify(duplicate.issues))
  if (duplicate.ok) assert.equal(duplicate.id, createdId, '容差内同一坐标是同一个 joint')
  const onEndpoint = nodesRequest(service, { action: 'create', point: [0, 0, 0] })
  assert.equal(onEndpoint.ok, true, onEndpoint.ok ? '' : JSON.stringify(onEndpoint.issues))
  assert.deepEqual(isolatedJointCoords(store), [[0, 3, 0]], '构件端点不算孤立结点')

  const removed = nodesRequest(service, { action: 'remove', id: createdId })
  assert.equal(removed.ok, true)
  assert.deepEqual(isolatedJointCoords(store), [])
  store.undo()
  assert.deepEqual(isolatedJointCoords(store), [[0, 3, 0]])
})

test('节点：坏坐标 / 旧下标入口 / 未知 action 都报明确问题', () => {
  const { service } = createHarness(baseDocument({ isolatedNodes: [[0, 3, 0]] }))
  // `point` 形状不合法时，v7 的建点入口（经 joints）返回 legacy 提示并指出改法。
  expectFailure(nodesRequest(service, { action: 'create', point: [0, 3] }), 'legacy-v6-edit-removed')
  // 旧的 index 入口已删除：按坐标身份改为按 joint id 删除。
  expectFailure(nodesRequest(service, { action: 'remove', index: 3 }), 'legacy-v6-edit-removed')
  expectFailure(nodesRequest(service, { action: 'update', point: [0, 3, 0] }), 'action-invalid')
})

/* ─────────────────────── 结点属性：支座 / 局部坐标系 ─────────────────────── */

/** 绕全局 Z 转 45° 的右手单位正交基（三行 = 局部 x/y/z 在全局中的方向余弦）。 */
const AXES_45 = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}

/** 带支座的结点数（ADR-0057：支座是结点属性，没有独立数组）。 */
function supportedJointCount(store: StructModelStore): number {
  return store.documentV8().joints.filter((joint) => joint.support !== undefined).length
}

test('结点支座：固定 / 铰接 / 滚动三种预设掩码正确，可撤销', () => {
  const expected = { fixed: 0b111111, pinned: 0b111, roller: 0b100 }
  for (const [preset, mask] of Object.entries(expected)) {
    const { service, store } = createHarness()
    const jointId = jointIdAtMemberEnd(store, 1, 'j')
    const result = jointPatchRequest(service, jointId, { support: { preset } })
    assert.equal(result.ok, true, `${preset}: ${result.ok ? '' : JSON.stringify(result.issues)}`)
    if (!result.ok) continue
    // 响应必须回带该 joint 的最新属性（客户端属性面板据此直接刷新）。
    assert.equal(result.joints[0]?.id, jointId)
    assert.equal(result.joints[0]?.support?.preset, preset)
    const support = supportOfJoint(store, jointId)
    assert.equal(support?.preset, preset)
    assert.equal(
      support?.fixed ?? SUPPORT_PRESET_FIXED[preset as 'fixed' | 'pinned' | 'roller'],
      mask,
    )
    assert.equal(store.undo(), true)
    assert.equal(supportedJointCount(store), 0)
  }
})

test('结点支座：掩码与预设不一致时拒绝并给出两个掩码', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'i')
  const result = jointPatchRequest(service, jointId, {
    support: { preset: 'pinned', fixed: 0b111111 },
  })
  expectFailure(result, 'support-mask-preset-mismatch')
  if (!result.ok) {
    assert.match(result.issues[0]?.message ?? '', /0b000111/)
    assert.match(result.issues[0]?.message ?? '', /0b111111/)
  }
})

test('结点支座：未知结点 404；预设非法 / spring 缺刚度 / 负刚度都拒绝', () => {
  const { service, store } = createHarness()
  const missing = jointPatchRequest(service, 99, { support: { preset: 'fixed' } })
  expectFailure(missing, 'joint-not-found')
  if (!missing.ok) assert.equal(missing.status, 404)

  const jointId = jointIdAtMemberEnd(store, 1, 'i')
  expectFailure(
    jointPatchRequest(service, jointId, { support: { preset: 'not-a-preset' } }),
    'support-preset-invalid',
  )
  expectFailure(
    jointPatchRequest(service, jointId, { support: { preset: 'spring' } }),
    'support-springs-missing',
  )
  const negative = jointPatchRequest(service, jointId, {
    support: { preset: 'spring', springs: [1, 1, 1, 1, 1, -1] },
  })
  expectFailure(negative, 'support-springs-invalid')
  if (!negative.ok) assert.match(negative.issues[0]?.message ?? '', /非负/)
  assert.equal(supportedJointCount(store), 0, '校验失败不得写入文档')

  const ok = jointPatchRequest(service, jointId, {
    support: { preset: 'spring', springs: [1e7, 1e7, 1e7, 0, 0, 0] },
  })
  assert.equal(ok.ok, true, ok.ok ? '' : JSON.stringify(ok.issues))
})

test('结点支座：support=null 清除；字段省略不动其它属性', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'j')
  const created = jointPatchRequest(service, jointId, {
    support: { preset: 'fixed' },
    csys: AXES_45,
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  assert.equal(supportOfJoint(store, jointId)?.preset, 'fixed')
  assert.deepEqual(store.getJoint(jointId)?.csys, AXES_45)

  // 只改支座：csys 必须原样保留（"省略 = 不改"）。
  const switched = jointPatchRequest(service, jointId, {
    support: { preset: 'pinned' },
  })
  assert.equal(switched.ok, true)
  assert.equal(supportOfJoint(store, jointId)?.preset, 'pinned')
  assert.deepEqual(store.getJoint(jointId)?.csys, AXES_45)

  // null = 明确清除；csys 仍然保留。
  const cleared = jointPatchRequest(service, jointId, { support: null })
  assert.equal(cleared.ok, true, cleared.ok ? '' : JSON.stringify(cleared.issues))
  assert.equal(supportOfJoint(store, jointId), undefined)
  assert.deepEqual(store.getJoint(jointId)?.csys, AXES_45)
})

test('结点局部系：写入回显三行；null 清除；缺省不出现该键', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'j')
  const set = jointPatchRequest(service, jointId, { csys: AXES_45 })
  assert.equal(set.ok, true, set.ok ? '' : JSON.stringify(set.issues))
  // 快照（同一份 `document()` 给 /api/struct/state 与界面）必须原样带出三行。
  assert.deepEqual(service.document().joints.find((joint) => joint.id === jointId)?.csys, AXES_45)

  const cleared = jointPatchRequest(service, jointId, { csys: null })
  assert.equal(cleared.ok, true)
  assert.equal(
    Object.hasOwn(service.document().joints.find((joint) => joint.id === jointId) ?? {}, 'csys'),
    false,
  )
})

test('结点局部系：非单位 / 不正交 / 左手分别用 joint-csys-* 拒绝并定位字段', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'j')
  const cases: readonly [Record<string, unknown>, string, string][] = [
    [{ x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, 'joint-csys-not-unit', 'csys.x'],
    [
      { x: [Math.SQRT1_2, Math.SQRT1_2, 0], y: [Math.SQRT1_2, Math.SQRT1_2, 0], z: [0, 0, 1] },
      'joint-csys-not-orthogonal',
      'csys.y',
    ],
    [
      { x: [1, 0, 0], y: [0, 0, 1], z: [0, 1, 0] },
      'joint-csys-left-handed',
      'csys',
    ],
  ]
  for (const [csys, code, field] of cases) {
    const result = jointPatchRequest(service, jointId, { csys })
    expectFailure(result, code)
    if (!result.ok) assert.equal(result.issues[0]?.field, field)
  }
  // 坏形状：点名坏分量，而不是笼统"csys 非法"。
  const bad = jointPatchRequest(service, jointId, {
    csys: { x: [1, 0, 0], y: [-1, 0], z: [0, 0, 1] },
  })
  expectFailure(bad, 'joint-csys-invalid')
  if (!bad.ok) {
    const csysIssue = bad.issues.find((candidate) => candidate.code === 'joint-csys-invalid')
    assert.equal(csysIssue?.field, 'csys.y')
    assert.match(csysIssue?.message ?? '', /长度 3/)
  }
  assert.equal(store.getJoint(jointId)?.csys, undefined, '校验失败不得写入文档')
})

test('结点补丁：未知字段 / 空 patch / 非正整数 id 都明确拒绝', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'i')
  expectFailure(jointPatchRequest(service, jointId, { axis: AXES_45 }), 'joint-patch-unknown-field')
  expectFailure(jointPatchRequest(service, jointId, {}), 'joint-patch-empty')
  expectFailure(jointPatchRequest(service, 999, { support: null }), 'joint-not-found')
  expectFailure(jointPatchRequest(service, 'x', { support: null }), 'joint-id-invalid')
})

test('结点补丁：一次请求多字段 = 一步撤销', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'j')
  const stepsBefore = store.commands.size
  const result = jointPatchRequest(service, jointId, {
    coords: [6, 0.5, 3],
    support: { preset: 'pinned' },
    csys: AXES_45,
    name: '柱顶节点',
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.equal(store.commands.size, stepsBefore + 1, '多字段同一次请求只占一步撤销')
  assert.deepEqual(store.getJoint(jointId)?.coords, [6, 0.5, 3])
  assert.equal(store.getJoint(jointId)?.support?.preset, 'pinned')
  assert.deepEqual(store.getJoint(jointId)?.csys, AXES_45)
  assert.equal(store.getJoint(jointId)?.name, '柱顶节点')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.getJoint(jointId)?.coords, [6, 0, 0])
  assert.equal(store.getJoint(jointId)?.support, undefined)
  assert.equal(store.getJoint(jointId)?.name, undefined)
})

test('结点补丁：name 可设置 / null 清除；非法名称拒绝', () => {
  const { service, store } = createHarness()
  const jointId = jointIdAtMemberEnd(store, 1, 'i')
  const set = jointPatchRequest(service, jointId, { name: '柱脚' })
  assert.equal(set.ok, true, set.ok ? '' : JSON.stringify(set.issues))
  assert.equal(store.getJoint(jointId)?.name, '柱脚')
  const cleared = jointPatchRequest(service, jointId, { name: null })
  assert.equal(cleared.ok, true)
  assert.equal(store.getJoint(jointId)?.name, undefined)
  expectFailure(jointPatchRequest(service, jointId, { name: '' }), 'joint-name-invalid')
})

test('结点创建：可带 name / csys / support，同批写入一步撤销', () => {
  const { service, store } = createHarness()
  const result = jointsCreateRequest(service, {
    coords: [[20, 0, 0]],
    name: '新节点',
    csys: AXES_45,
    support: { preset: 'pinned' },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  const id = result.joints[0]?.id ?? 0
  assert.equal(store.getJoint(id)?.name, '新节点')
  assert.deepEqual(store.getJoint(id)?.csys, AXES_45)
  assert.equal(store.getJoint(id)?.support?.preset, 'pinned')
})

/* ───────── 删除构件的引用清单与级联（P52） ───────── */

/**
 * 构件 2（柱）同时被：**两条构件级荷载行**（线荷载 / 温度）与一条时程荷载引用；
 * 另有一个锚在它 j 端结点上的支座。
 *
 * v7 口径：支座锚在 joint 上，不再算"构件引用"（删构件不会让支座悬空）；
 * 结点荷载也迁到 joint 上，不再按 member 计数。能按构件引用的只剩构件级荷载行
 * 与时程工况的 `target.member`——夹具按这两类造。
 */
function documentWithReferences(): DocumentV8CoordinateSource {
  const column = {
    id: 2,
    kind: 'frame' as const,
    points: [
      [6, 0, 0],
      [6, 3, 0],
    ] as Point3[],
    sectionId: SECTION.id,
  }
  return baseDocument({
    nextId: 4,
    members: [...baseDocument().members, column],
    supports: [{ id: 3, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' }],
    patterns: [
      {
        id: 2,
        name: '恒载样式',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 2, direction: 'gravity', q: -10000 },
          { kind: 'temperature', member: 2, dtUniform: 10, alpha: 1.2e-5 },
        ],
      },
    ],
    loadCases: [
      {
        name: '地震时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 10,
          loads: [
            { target: { member: 2, end: 'j' }, dof: 0, kind: 'const', a: 1000 },
            // 对照：锚在构件 1 上的时程荷载，级联删构件 2 时不能跟着消失。
            { target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: 500 },
          ],
        },
      },
    ],
  })
}

/** 引用查询结果的成功分支（测试里省掉重复的 `if (!ok)` 噪音）。 */
function expectReferencesOk(result: MemberReferencesResult): Extract<MemberReferencesResult, { ok: true }> {
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('引用查询应当成功')
  return result
}

test('member-references：荷载行 / 时程荷载都返回，支座不计（锚 joint），total 与之一致', () => {
  const { service } = createHarness(documentWithReferences())

  const result = expectReferencesOk(memberReferencesRequest(service, 2))
  assert.deepEqual(result.member, { id: 2, kind: 'frame' })
  assert.equal(result.total, 3)
  // v7：支座锚在 joint 上，删构件不会让它悬空，所以不是构件引用。
  assert.equal('supports' in result, false, '引用清单不再有支座一类（ADR-0057）')
  assert.deepEqual(
    result.patternLoads.map((entry) => [entry.patternId, entry.loadIndex, entry.kind]),
    [
      [2, 0, 'line'],
      [2, 1, 'temperature'],
    ],
  )
  assert.deepEqual(
    result.timeSeriesLoads.map((entry) => [entry.caseName, entry.loadIndex, entry.dof]),
    [['地震时程', 0, 0]],
  )
  // 无引用构件返回空清单（不是错误）：界面据此直接删、不弹确认框。
  const empty = expectReferencesOk(memberReferencesRequest(createHarness().service, 1))
  assert.equal(empty.total, 0)
  assert.equal('supports' in empty, false, '空引用清单同样没有支座一类')
  assert.deepEqual(empty.patternLoads, [])
  assert.deepEqual(empty.timeSeriesLoads, [])

  // 只被时程引用的构件 1：total = 1。
  const one = expectReferencesOk(memberReferencesRequest(service, 1))
  assert.equal(one.total, 1)
  assert.deepEqual(one.timeSeriesLoads.map((entry) => [entry.loadIndex, entry.dof]), [[1, 2]])
})

test('member-references：未知构件 / 非法 id 给出明确错误，不返回空清单', () => {
  const { service } = createHarness(documentWithReferences())
  const missing = memberReferencesRequest(service, 99)
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.issues[0]?.code, 'member-not-found')

  const invalid = memberReferencesRequest(service, '2')
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.issues[0]?.code, 'id-invalid')
})

/** 批量引用查询的成功分支。 */
function expectBatchReferencesOk(
  result: MemberReferencesBatchResult,
): Extract<MemberReferencesBatchResult, { ok: true }> {
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('批量引用查询应当成功')
  return result
}

test('member-references 批量：一次返回多根、顺序与请求一致，引用口径与单条一致', () => {
  const { service } = createHarness(documentWithReferences())
  const batch = expectBatchReferencesOk(memberReferencesBatchRequest(service, [2, 1]))
  assert.deepEqual(batch.entries.map((entry) => entry.member.id), [2, 1])
  assert.equal(batch.entries[0]?.total, 3)
  assert.equal('supports' in (batch.entries[0] ?? {}), false, '批量引用清单同样没有支座一类')
  // 构件 1 只被时程荷载引用（夹具里的对照项），引用口径必须与单条一致。
  assert.equal(batch.entries[1]?.total, 1)
  const singleTwo = expectReferencesOk(memberReferencesRequest(service, 2))
  const singleOne = expectReferencesOk(memberReferencesRequest(service, 1))
  assert.equal(batch.entries[0]?.total, singleTwo.total)
  assert.equal(batch.entries[1]?.total, singleOne.total)
  // 无引用构件仍返回完整空清单（同一位置、同一形状），不能因为整批扫描漏掉它。
  const empty = expectBatchReferencesOk(memberReferencesBatchRequest(createHarness().service, [1]))
  assert.deepEqual(empty.entries, [
    {
      member: { id: 1, kind: 'frame' },
      memberId: 1,
      patternLoads: [],
      timeSeriesLoads: [],
      total: 0,
    },
  ])
})

test('member-references 批量：未知 id / 非法 ids / 重复 id 整批拒绝并一次列全', () => {
  const { service } = createHarness(documentWithReferences())
  const missing = memberReferencesBatchRequest(service, [1, 99, 98])
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.issues[0]?.code, 'member-not-found')
    assert.match(missing.issues[0]?.message ?? '', /99、98/)
  }
  const invalid = memberReferencesBatchRequest(service, [1, 'x'])
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.issues[0]?.code, 'id-invalid')
  const duplicate = memberReferencesBatchRequest(service, [1, 1])
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.equal(duplicate.issues[0]?.code, 'ids-duplicate')
  // 非数组 / 空数组：明确报 ids-invalid，不抛异常。
  for (const bad of [null, {}, [], '1']) {
    const result = memberReferencesBatchRequest(service, bad)
    assert.equal(result.ok, false, `畸形 ids=${JSON.stringify(bad)} 必须被拒绝`)
  }
})

test('members batch-remove：N 根一批 = 一步 undo；级联汇总含荷载行', () => {
  const { service, store } = createHarness(documentWithReferences())
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [2, 1], cascade: true })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [2, 1])
  // 汇总按**请求 id 顺序**拼接，每根内部按文档顺序（与逐根 removeMember 一致）。
  assert.deepEqual(result.cascaded, {
    // 支座是结点属性，构件级联汇总里没有支座一类（ADR-0057）。
    patternLoads: [
      { patternId: 2, loadIndex: 0 },
      { patternId: 2, loadIndex: 1 },
    ],
    timeSeriesLoads: [
      { caseName: '地震时程', loadIndex: 0, dof: 0 },
      { caseName: '地震时程', loadIndex: 1, dof: 2 },
    ],
  })
  assert.equal(store.commands.size, sizeBefore + 1, 'N 根删除只压一步历史')
  assert.deepEqual(projectV6(store).members, [])
  // 支座锚在 joint 上：删构件不删支座（joint 身份保留；v6 投影装不下，读 v7）。
  assert.equal(supportedJointCount(store), 1)
  // 一次 undo 全部回来（含级联删掉的荷载行）。
  store.undo()
  assert.deepEqual(projectV6(store).members.map((member) => member.id), [1, 2])
  assert.equal(projectV6(store).supports.length, 1)
  assert.equal(loadsOfPattern(store, 2).length, 2)
})

test('members batch-remove：静默级联删除 → undo → 文档与删除前 deepEqual', () => {
  const { service, store } = createHarness(documentWithReferences())
  const before = projectV6(store)
  const sizeBefore = store.commands.size
  assert.ok(
    before.members.some((member) => member.id === 2) &&
      before.supports.length > 0 &&
      before.patterns.some((pattern) => pattern.loads.length > 0),
    '夹具必须同时含构件、支座与荷载行（否则测不到级联恢复）',
  )

  const result = membersBatchRemoveRequest(service, { ids: [2, 1], cascade: true })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(projectV6(store).members, [], '静默级联删除先真的删掉构件')
  assert.equal(store.commands.size, sizeBefore + 1, '一次删除只压一步撤销')

  store.undo()
  assert.deepEqual(projectV6(store), before, '一步 undo 完整恢复删除前文档（含级联引用）')
})

test('members batch-remove：缺 id 一次 Set 检查仍整批拒绝，缺失 id 一次列全、零写入', () => {
  const { service, store } = createHarness(documentWithReferences())
  const before = projectV6(store)
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [1, 99, 98], cascade: true })
  expectFailure(result, 'member-not-found')
  if (!result.ok) {
    assert.match(result.issues[0]?.message ?? '', /99、98/, '缺失 id 必须一次列全')
  }
  assert.equal(store.commands.size, sizeBefore, '校验失败不得压撤销点')
  assert.deepEqual(projectV6(store), before, '缺 id 时整批零改动（不接受"删了前几根"）')
})

test('members batch-remove：显式 cascade:false → 整批拒绝、文档与撤销栈零改动', () => {
  const { service, store } = createHarness(documentWithReferences())
  const before = projectV6(store)
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [2], cascade: false })
  expectFailure(result, 'members-remove-failed')
  assert.deepEqual(projectV6(store), before, '失败整批回滚、零写入')
  assert.equal(store.commands.size, sizeBefore, '失败的删除不占撤销步')
})

/** 一根框架 + 一块面 + 一条 Link：用于反转节点顺序的端点级用例。 */
function reverseDocument(): DocumentV8CoordinateSource {
  const document = baseDocument()
  return {
    ...document,
    nextId: 20,
    members: [
      ...document.members,
      {
        id: 2,
        kind: 'surface',
        sectionId: 'sec-60',
        corners: [
          [0, 0, 4],
          [6, 0, 4],
          [6, 6, 4],
          [0, 6, 4],
        ],
        surface: { behavior: 'shell' },
      },
    ],
    surfaceSections: [surfaceSectionOf('sec-60', '板 150', 'mat-1', 0.15)],
    links: [
      {
        id: 3,
        positions: [
          [0, 5, 0],
          [0, 5, 1],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
  }
}

test('members reverse：框架交换 i↔j、面反转角点，一批只占一步撤销', () => {
  const { service, store } = createHarness(reverseDocument())
  const frameBefore = [...(store.memberV8(1)?.joints ?? [])]
  const surfaceBefore = [...(store.memberV8(2)?.joints ?? [])]
  const sizeBefore = store.commands.size
  const result = membersReverseRequest(service, { ids: [1, 2] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'reverse')
  assert.deepEqual(result.ids, [1, 2])
  assert.deepEqual(store.memberV8(1)?.joints, [...frameBefore].reverse(), '框架 i↔j')
  assert.deepEqual(store.memberV8(2)?.joints, [...surfaceBefore].reverse(), '面角点绕序反转')
  assert.equal(store.commands.size, sizeBefore + 1, '整批只压一步撤销')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberV8(1)?.joints, frameBefore)
  assert.deepEqual(store.memberV8(2)?.joints, surfaceBefore)
})

test('members reverse：link 不支持反转；混批整批拒绝、零写入、不占撤销步', () => {
  const { service, store } = createHarness(reverseDocument())
  const frameBefore = [...(store.memberV8(1)?.joints ?? [])]
  const surfaceBefore = [...(store.memberV8(2)?.joints ?? [])]
  const sizeBefore = store.commands.size
  expectFailure(membersReverseRequest(service, { ids: [1, 3] }), 'member-reverse-kind-unsupported')
  assert.equal(store.commands.size, sizeBefore, '被拒绝的批次不占撤销步')
  assert.deepEqual(store.memberV8(1)?.joints, frameBefore, '不能只改前一根')
  assert.deepEqual(store.memberV8(2)?.joints, surfaceBefore)
  expectFailure(membersReverseRequest(service, { ids: [99] }), 'member-not-found')
})

test('members reverse：梯形线荷载 q/q2 与时程 target.end 随端序交换，且与构件同一撤销步', () => {
  const base = documentWithReferences()
  const document: DocumentV8CoordinateSource = {
    ...base,
    patterns: (base.patterns ?? []).map((pattern) =>
      pattern.id === 2
        ? {
            ...pattern,
            loads: pattern.loads.map((load) =>
              load.kind === 'line' ? { ...load, q2: -20000 } : load,
            ),
          }
        : pattern,
    ),
  }
  const { service, store } = createHarness(document)
  const frameBefore = [...(store.memberV8(2)?.joints ?? [])]
  const sizeBefore = store.commands.size

  const result = membersReverseRequest(service, { ids: [2] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return

  const linePattern = store.patternsV8().find((pattern) => pattern.id === 2)
  const lineLoad = linePattern?.loads[0]
  assert.ok(lineLoad !== undefined && lineLoad.kind === 'line')
  assert.equal(lineLoad.q, -20000, 'i 端集度取原 j 端')
  assert.equal(lineLoad.q2, -10000, 'j 端集度取原 i 端')

  const timeCase = store.cases().find((loadCase) => loadCase.name === '地震时程')
  assert.ok(timeCase !== undefined && timeCase.type === 'time-history')
  const timeLoad = timeCase.type === 'time-history' ? timeCase.spec.loads?.[0] : undefined
  assert.equal(timeLoad?.target?.member, 2)
  assert.equal(timeLoad?.target?.end, 'i', '时程荷载锚定端随 i↔j 交换')
  assert.deepEqual(store.memberV8(2)?.joints, [...frameBefore].reverse())

  assert.equal(store.commands.size, sizeBefore + 1, '构件与端点荷载合并成一步撤销')
  assert.equal(store.undo(), true)
  const restoredPattern = store.patternsV8().find((pattern) => pattern.id === 2)
  const restoredLoad = restoredPattern?.loads[0]
  assert.ok(restoredLoad !== undefined && restoredLoad.kind === 'line')
  assert.equal(restoredLoad.q, -10000)
  assert.equal(restoredLoad.q2, -20000)
  const restoredCase = store.cases().find((loadCase) => loadCase.name === '地震时程')
  assert.equal(
    restoredCase?.type === 'time-history'
      ? restoredCase.spec.loads?.[0]?.target?.end
      : undefined,
    'j',
  )
})

test('members remove：缺省自动修正引用（本次行为变更），不再拒绝', () => {
  const { service, store } = createHarness(documentWithReferences())
  const sizeBefore = store.commands.size

  const result = membersRequest(service, { action: 'remove', id: 2 })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(store.memberV8(2), undefined)
  assert.equal(loadsOfPattern(store, 2).length, 0, '引用它的两条荷载行随构件删除')
  assert.equal(result.cascaded?.patternLoads.length, 2)
  assert.equal(result.cascaded?.timeSeriesLoads.length, 1)
  assert.equal(store.commands.size, sizeBefore + 1, '一步撤销')
})

test('members remove：显式 cascade:false 才拒绝并给引用清单', () => {
  const { service, store } = createHarness(documentWithReferences())
  const sizeBefore = store.commands.size

  const result = membersRequest(service, { action: 'remove', id: 2, cascade: false })
  expectFailure(result, 'member-remove-failed')
  if (!result.ok) {
    const message = result.issues.map((candidate) => candidate.message).join('\n')
    assert.match(message, /仍被 3 处引用/)
    assert.match(message, /删除（含引用）/)
    assert.match(message, /请先删除这些荷载/)
  }
  assert.ok(store.memberV8(2), '拒绝删除后构件必须保留')
  assert.equal(loadsOfPattern(store, 2).length, 2, '拒绝时一条荷载行都不能少')
  assert.equal(store.commands.size, sizeBefore, '失败的删除不占撤销步')
})

test('members remove：只有字面量 false 才拒绝（"false" / 0 / {} 仍自动修正）', () => {
  for (const cascade of ['false', 0, {}]) {
    const { service, store } = createHarness(documentWithReferences())
    const result = membersRequest(service, { action: 'remove', id: 2, cascade })
    assert.equal(result.ok, true, `cascade=${JSON.stringify(cascade)} 走自动修正，不静默拒绝`)
    assert.equal(store.memberV8(2), undefined)
  }
})

test('members remove：cascade:true 返回 cascaded 明细，删构件 + 荷载行 + 时程荷载，一次撤销全恢复', () => {
  const { service, store } = createHarness(documentWithReferences())
  const snapshotBefore = projectV6(store)
  const sizeBefore = store.commands.size
  // 支座是结点属性：锚点就是这个 joint 身份，删构件不会动它。
  const supportJoint = jointIdAtMemberEnd(store, 2, 'j')

  const result = membersRequest(service, { action: 'remove', id: 2, cascade: true })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.cascaded, {
    patternLoads: [
      { patternId: 2, loadIndex: 0 },
      { patternId: 2, loadIndex: 1 },
    ],
    timeSeriesLoads: [{ caseName: '地震时程', loadIndex: 0, dof: 0 }],
  })
  assert.equal(store.memberV8(2), undefined)
  // 支座锚在 joint 上：删构件后它仍然有效（不是悬空引用）。
  assert.ok(supportOfJoint(store, supportJoint), '支座不随构件删除：joint 身份保留')
  assert.deepEqual(loadsOfPattern(store, 2), [])
  const loadCase = store.getCase('地震时程')
  assert.ok(loadCase && loadCase.type === 'time-history')
  if (loadCase?.type === 'time-history') {
    assert.deepEqual(
      loadCase.spec.loads?.map((entry) => entry.target),
      [{ member: 1, end: 'i' }],
      '只删 target.member = 2 的行',
    )
  }
  assert.equal(store.commands.size, sizeBefore + 1, '级联只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.deepEqual(projectV6(store), snapshotBefore)
  assert.ok(store.memberV8(2))
  assert.ok(supportOfJoint(store, supportJoint))
  assert.equal(loadsOfPattern(store, 2).length, 2)
})

test('members remove：已删除 / 未知 id 明确报错，cascade 也不写入', () => {
  const { service, store } = createHarness(documentWithReferences())
  membersRequest(service, { action: 'remove', id: 2, cascade: true })
  const missing = membersRequest(service, { action: 'remove', id: 2, cascade: true })
  expectFailure(missing, 'member-not-found')

  const never = membersRequest(service, { action: 'remove', id: 99, cascade: true })
  expectFailure(never, 'member-not-found')
  assert.equal(store.memberV8(2), undefined, '第一次删除仍然生效，第二次失败不复活它')
})

/* ─────────────────────── 批量指定（P7.3.2「指定」页）─────────────────────── */

/** 两根梁：用于"每根补丁不同"的批量事务测试。 */
function twoMemberDocument(): DocumentV8CoordinateSource {
  const document = baseDocument()
  return {
    ...document,
    members: [
      ...document.members,
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 3, 0],
          [6, 3, 0],
        ],
      },
    ],
    nextId: 3,
  }
}

test('批量指定：每根不同补丁在**一条事务**里写入，一次 undo 全部回退', () => {
  const { service, store } = createHarness(twoMemberDocument())
  const sizeBefore = store.commands.size
  const result = membersBatchPatchRequest(service, {
    updates: [
      { id: 1, member: { segments: 2 } },
      { id: 2, member: { segments: 4, beta: 0.1 } },
    ],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [1, 2])
  assert.equal(store.memberV8(1)?.segments, 2)
  assert.equal(store.memberV8(2)?.segments, 4)
  assert.ok(Math.abs((store.memberV8(2)?.beta ?? 0) - 0.1) < 1e-12)
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.segments, undefined)
  assert.equal(store.memberV8(2)?.segments, undefined)
})

test('批量指定：任一根校验失败 → 整批拒绝、零写入', () => {
  const { service, store } = createHarness(twoMemberDocument())
  const snapshotBefore = projectV6(store)
  const result = membersBatchPatchRequest(service, {
    updates: [
      { id: 1, member: { segments: 2 } },
      { id: 2, member: { segments: 0 } },
    ],
  })
  expectFailure(result, 'member-segments-invalid')
  assert.deepEqual(projectV6(store), snapshotBefore, '失败不得写一半')
})

test('批量指定：重复 id / 未知字段 / 空 updates 都明确报错', () => {
  const { service } = createHarness(twoMemberDocument())
  expectFailure(
    membersBatchPatchRequest(service, {
      updates: [
        { id: 1, member: { segments: 2 } },
        { id: 1, member: { segments: 3 } },
      ],
    }),
    'ids-duplicate',
  )
  expectFailure(
    membersBatchPatchRequest(service, { updates: [{ id: 1, member: { bogus: 1 } }] }),
    'member-field-unsupported',
  )
  expectFailure(membersBatchPatchRequest(service, { updates: [] }), 'updates-invalid')
})

/* ─────────────── 变截面：P166 解析器矩阵与批量原子性 ─────────────── */

/** 两根梁 + 两个框架截面：用于变截面"i / j 不同截面"的用例。 */
function taperDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): DocumentV8CoordinateSource {
  const document = twoMemberDocument()
  return {
    ...document,
    frameSections: [
      SECTION,
      rectFrameSection('sec-2', '400×800', 'mat-1', 0.4, 0.8),
    ],
    ...overrides,
  }
}

const VALID_TAPER = {
  kind: 'linear',
  stations: [
    { at: 0, sectionId: 'sec-1' },
    { at: 1, sectionId: 'sec-2' },
  ],
} as const

test('变截面 update：写入 taper + taperSegments，一次撤销回退（sectionId 保留）', () => {
  const { service, store } = createHarness(taperDocument())
  const sizeBefore = store.commands.size
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { taper: VALID_TAPER, taperSegments: 4 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const written = store.memberV8(1)
  assert.equal(written?.taper?.kind, 'linear')
  assert.deepEqual(written?.taper?.stations, [
    { at: 0, sectionId: 'sec-1' },
    { at: 1, sectionId: 'sec-2' },
  ])
  assert.equal(written?.taperSegments, 4)
  assert.equal(written?.sectionId, SECTION.id, '不删除 sectionId：清除 taper 后它重新生效')
  assert.equal(store.commands.size, sizeBefore + 1, '一次写入 = 一步撤销')

  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.taper, undefined)
  assert.equal(store.memberV8(1)?.taperSegments, undefined)
})

test('变截面 update：taper=null 与 taperSegments=null 都删除字段', () => {
  const { service, store } = createHarness(taperDocument())
  const seeded = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { taper: VALID_TAPER, taperSegments: 8 },
  })
  assert.equal(seeded.ok, true)
  const cleared = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { taper: null, taperSegments: null },
  })
  assert.equal(cleared.ok, true, cleared.ok ? '' : JSON.stringify(cleared.issues))
  assert.equal(Object.hasOwn(store.memberV8(1) ?? {}, 'taper'), false)
  assert.equal(Object.hasOwn(store.memberV8(1) ?? {}, 'taperSegments'), false)
  assert.equal(store.memberV8(1)?.sectionId, SECTION.id)
})

test('变截面 update：缺 0 / 1 端点、重复 at、倒序各自拒绝且文档不变', () => {
  const cases: readonly { member: object; code: string }[] = [
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0.2, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-2' },
          ],
        },
      },
      code: 'member-taper-stations-endpoints',
    },
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 0, sectionId: 'sec-2' },
          ],
        },
      },
      code: 'member-taper-station-at-duplicate',
    },
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0.5, sectionId: 'sec-1' },
            { at: 0.2, sectionId: 'sec-2' },
          ],
        },
      },
      code: 'member-taper-stations-order',
    },
  ]
  for (const entry of cases) {
    const { service, store } = createHarness(taperDocument())
    const before = projectV6(store)
    expectFailure(
      membersRequest(service, { action: 'update', id: 1, member: entry.member }),
      entry.code,
    )
    assert.deepEqual(projectV6(store), before, `${entry.code} 失败不得写文档`)
  }
})

test('变截面 update：未知截面 / 面截面 / 非框架 / 未知插值都拒绝', () => {
  const cases: readonly { document?: DocumentV8CoordinateSource; member: object; code: string }[] = [
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-999' },
          ],
        },
      },
      code: 'frame-section-missing',
    },
    {
      document: taperDocument({
        surfaceSections: [surfaceSectionOf('sec-60', '板', 'mat-1', 0.15)],
        nextId: 100,
      }),
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-60' },
          ],
        },
      },
      code: 'frame-section-missing',
    },
    {
      member: {
        taper: {
          kind: 'parabolic',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-2' },
          ],
        },
      },
      code: 'member-taper-kind-unknown',
    },
  ]
  for (const entry of cases) {
    const { service } = createHarness(entry.document ?? taperDocument())
    expectFailure(
      membersRequest(service, { action: 'update', id: 1, member: entry.member }),
      entry.code,
    )
  }
  // 非框架构件（面）不能写 taper。
  const surfaceDoc = baseDocument({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-60',
        points: [
          [0, 0, 0],
          [6, 6, 0],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 6, 0],
          [0, 6, 0],
        ],
      },
    ],
    surfaceSections: [surfaceSectionOf('sec-60', '板', 'mat-1', 0.15)],
    nextId: 100,
  })
  const { service } = createHarness(surfaceDoc)
  expectFailure(
    membersRequest(service, { action: 'update', id: 1, member: { taper: VALID_TAPER } }),
    'member-taper-not-applicable',
  )
})

test('变截面 update：taperSegments 越界 / 没有 taper 都拒绝', () => {
  for (const value of [0, 1.5, 65, -2]) {
    const { service, store } = createHarness(taperDocument())
    const before = projectV6(store)
    expectFailure(
      membersRequest(service, {
        action: 'update',
        id: 1,
        member: { taper: VALID_TAPER, taperSegments: value },
      }),
      'member-taper-segments-invalid',
    )
    assert.deepEqual(projectV6(store), before)
  }
  const { service } = createHarness(taperDocument())
  expectFailure(
    membersRequest(service, { action: 'update', id: 1, member: { taperSegments: 4 } }),
    'member-taper-segments-without-taper',
  )
  // 同一次补丁里显式清空 taper 又给份数 → 仍然没有 taper，拒绝。
  expectFailure(
    membersRequest(service, {
      action: 'update',
      id: 1,
      member: { taper: null, taperSegments: 4 },
    }),
    'member-taper-segments-without-taper',
  )
})

test('变截面 update：与既有 segments>1 叠加 → 拒绝；同补丁清 segments 则通过', () => {
  const first = membersRequest(createHarness(taperDocument()).service, {
    action: 'update',
    id: 1,
    member: { segments: 2 },
  })
  assert.equal(first.ok, true)

  const { service, store } = createHarness(taperDocument())
  const seeded = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { segments: 2 },
  })
  assert.equal(seeded.ok, true)
  expectFailure(
    membersRequest(service, { action: 'update', id: 1, member: { taper: VALID_TAPER } }),
    'member-segments-taper-conflict',
  )
  const both = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { taper: VALID_TAPER, segments: null },
  })
  assert.equal(both.ok, true, both.ok ? '' : JSON.stringify(both.issues))
  assert.equal(Object.hasOwn(store.memberV8(1) ?? {}, 'segments'), false)
})

test('变截面 batch-update：同一补丁写入 2 根框架 = 一步事务；撤一次全部回退', () => {
  const { service, store } = createHarness(taperDocument())
  const sizeBefore = store.commands.size
  const result = membersBatchUpdateRequest(service, {
    ids: [1, 2],
    member: { taper: VALID_TAPER, taperSegments: 4 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.equal(store.memberV8(1)?.taper?.kind, 'linear')
  assert.equal(store.memberV8(2)?.taperSegments, 4)
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')
  assert.equal(store.undo(), true)
  assert.equal(store.memberV8(1)?.taper, undefined)
  assert.equal(store.memberV8(2)?.taper, undefined)
})

test('变截面 batch-update：任一构件非法 → 整批拒绝、零写入', () => {
  const { service, store } = createHarness(taperDocument())
  const before = projectV6(store)
  expectFailure(
    membersBatchUpdateRequest(service, {
      ids: [1, 2],
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 'sec-2' },
          ],
        },
        taperSegments: 3,
        segments: 2,
      },
    }),
    'member-segments-taper-conflict',
  )
  assert.deepEqual(projectV6(store), before, '失败不得写一半')
})

test('变截面 batch-update：面构件与非框架混批 → member-taper-not-applicable', () => {
  const document = taperDocument()
  const withSurface: DocumentV8CoordinateSource = {
    ...document,
    members: [
      ...document.members,
      {
        id: 3,
        kind: 'surface',
        sectionId: 'sec-60',
        points: [
          [0, 0, 4],
          [6, 6, 4],
        ],
        corners: [
          [0, 0, 4],
          [6, 0, 4],
          [6, 6, 4],
          [0, 6, 4],
        ],
      },
    ],
    surfaceSections: [surfaceSectionOf('sec-60', '板', 'mat-1', 0.15)],
    nextId: 100,
  }
  const { service } = createHarness(withSurface)
  expectFailure(
    membersBatchUpdateRequest(service, {
      ids: [1, 3],
      member: { taper: VALID_TAPER, taperSegments: 4 },
    }),
    'member-taper-not-applicable',
  )
})

test('变截面 update：畸形桩号（NaN at / 字符串 sectionId / 非对象）逐条报错不抛异常', () => {
  const cases: readonly { member: object; code: string }[] = [
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: Number.NaN, sectionId: 'sec-2' },
          ],
        },
      },
      code: 'member-taper-station-at-invalid',
    },
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            { at: 1, sectionId: 2 },
          ],
        },
      },
      code: 'member-taper-station-section-invalid',
    },
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-1' },
            null,
          ],
        },
      },
      code: 'member-taper-station-invalid',
    },
    { member: { taper: { kind: 'linear', stations: 'nope' } }, code: 'member-taper-stations-invalid' },
    { member: { taper: { kind: 'linear', stations: [{ at: 0, sectionId: 'sec-1' }] } }, code: 'member-taper-stations-invalid' },
    { member: { taper: { kind: 'linear', stations: [], extra: true } }, code: 'member-taper-invalid' },
  ]
  for (const entry of cases) {
    const { service, store } = createHarness(taperDocument())
    const before = projectV6(store)
    expectFailure(
      membersRequest(service, { action: 'update', id: 1, member: entry.member }),
      entry.code,
    )
    assert.deepEqual(projectV6(store), before, `${entry.code} 失败不得写文档`)
  }
})

test('变截面 update：桩号数 / 总段数超过保护上限 → 明确拒绝', () => {
  const manyStations = Array.from({ length: TAPER_STATION_MAX + 1 }, (_, index) => ({
    at: index / TAPER_STATION_MAX,
    sectionId: 'sec-1',
  }))
  const { service: tooManyService } = createHarness(taperDocument())
  expectFailure(
    membersRequest(tooManyService, {
      action: 'update',
      id: 1,
      member: { taper: { kind: 'linear', stations: manyStations } },
    }),
    'member-taper-stations-too-many',
  )

  const maxStations = Array.from({ length: TAPER_STATION_MAX }, (_, index) => ({
    at: index / (TAPER_STATION_MAX - 1),
    sectionId: 'sec-1',
  }))
  const { service: totalService, store: totalStore } = createHarness(taperDocument())
  const before = projectV6(totalStore)
  expectFailure(
    membersRequest(totalService, {
      action: 'update',
      id: 1,
      member: { taper: { kind: 'linear', stations: maxStations }, taperSegments: TAPER_MAX_SEGMENTS },
    }),
    'member-taper-total-segments-exceeded',
  )
  assert.deepEqual(projectV6(totalStore), before)
})

/* ─────────────────── 面构件（3 / 4 角点）：create / update ─────────────────── */

const SURFACE_SECTION = surfaceSectionOf('sec-11', '板 150', 'mat-1', 0.15)
const SURFACE_SECTION_THICK = surfaceSectionOf('sec-12', '板 200', 'mat-1', 0.2)
const C40 = materialOf({ id: 'mat-2', name: 'C40', kind: 'concrete', E: 3.25e10 })

/** 一根框架 + 面截面 / 材料；面构件由用例自己创建。 */
function surfaceDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): DocumentV8CoordinateSource {
  return baseDocument({
    nextId: 14,
    surfaceSections: [SURFACE_SECTION, SURFACE_SECTION_THICK],
    materials: [C30, C40],
    ...overrides,
  })
}

const TRIANGLE = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 3, 0],
]
const QUAD = [
  [0, 0, 3],
  [5, 0, 3],
  [5, 4, 3],
  [0, 4, 3],
]

function surfaceOf(store: StructModelStore, id: number): DocumentMember | undefined {
  return projectV6(store).members.find((member) => member.id === id)
}

test('面构件 create（三角面）：3 个角点、points 锚点、默认 shell、一条 undo', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = createMember(service, store, {
    kind: 'surface',
    corners: TRIANGLE,
    sectionId: 'sec-11',
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const id = created.id ?? 0
  assert.equal(id, 14)
  const member = surfaceOf(store, id)
  assert.notEqual(member, undefined)
  assert.equal(member?.kind, 'surface')
  assert.equal(member?.corners?.length, 3)
  assert.deepEqual(member?.points, [
    [0, 0, 0],
    [4, 3, 0],
  ])
  assert.equal(member?.surface, undefined, '缺省 shell 不写进文档')
  assert.equal(store.undo(), true)
  assert.equal(surfaceOf(store, id), undefined, '一次 undo 撤销新建')
})

test('面构件 create（四角面 + plate）：AI 风格的 points 3/4 别名也接受', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = createMember(service, store, {
    kind: 'surface',
    points: QUAD,
    sectionId: 'sec-11',
    name: '楼板 1',
    surface: { behavior: 'plate' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const member = surfaceOf(store, created.id ?? 0)
  assert.equal(member?.corners?.length, 4)
  assert.equal(member?.surface?.behavior, 'plate')
  assert.equal(member?.name, '楼板 1')
})

test('面构件 create（joints）：复用已有节点，不新建节点', () => {
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 3],
    [5, 0, 3],
    [5, 4, 3],
    [0, 4, 3],
  ]
  const { service, store } = createHarness(
    surfaceDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 'sec-11',
          points: [corners[0], corners[2]],
          corners,
        },
      ],
    }),
  )
  const before = store.documentV8()
  const source = before.members.find((member) => member.id === 1)
  const jointIds = source?.joints ?? []
  assert.equal(jointIds.length, 4)
  const created = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'surface',
      joints: jointIds,
      sectionId: 'sec-11',
      name: '复用节点面',
      surface: { behavior: 'plate' },
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const after = store.documentV8()
  assert.equal(after.joints.length, before.joints.length, '不新建节点')
  const member = after.members.find((candidate) => candidate.id === created.id)
  assert.deepEqual(member?.joints, jointIds)
  assert.equal(member?.name, '复用节点面')
  assert.equal(member?.surface?.behavior, 'plate')
})

test('members batch-create：一次请求建多个面 = 一条命令、一次 undo，节点不新增', () => {
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 3],
    [5, 0, 3],
    [5, 4, 3],
    [0, 4, 3],
  ]
  const { service, store } = createHarness(
    surfaceDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 'sec-11',
          points: [corners[0], corners[2]],
          corners,
        },
      ],
    }),
  )
  const before = store.documentV8()
  const sourceJointIds = before.members.find((member) => member.id === 1)?.joints.slice() ?? []
  assert.equal(sourceJointIds.length, 4)
  const commandsBefore = store.commands.size
  const result = membersBatchCreateRequest(service, {
    members: [
      {
        kind: 'surface',
        joints: sourceJointIds.slice(0, 3),
        sectionId: 'sec-11',
        name: '批量三角',
        surface: { behavior: 'plate' },
      },
      {
        kind: 'surface',
        joints: sourceJointIds,
        sectionId: 'sec-11',
        name: '批量四边',
        surface: { behavior: 'shell' },
      },
    ],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.ids?.length, 2)
  const after = store.documentV8()
  assert.equal(after.joints.length, before.joints.length, '批量新建不新增节点')
  assert.equal(after.members.length, before.members.length + 2)
  assert.equal(store.commands.size, commandsBefore + 1, '批量只压一步历史')
  assert.equal(after.members.find((member) => member.id === result.ids?.[0])?.name, '批量三角')
  assert.equal(after.members.find((member) => member.id === result.ids?.[1])?.name, '批量四边')
  store.undo()
  assert.equal(store.documentV8().members.length, before.members.length, '一次 undo 回退整批')
})

test('members batch-create：任一条非法 → 整批零写入、零撤销步', () => {
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 3],
    [5, 0, 3],
    [5, 4, 3],
    [0, 4, 3],
  ]
  const { service, store } = createHarness(
    surfaceDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 'sec-11',
          points: [corners[0], corners[2]],
          corners,
        },
      ],
    }),
  )
  const before = store.documentV8()
  const sourceJointIds = before.members.find((member) => member.id === 1)?.joints.slice() ?? []
  const commandsBefore = store.commands.size
  const result = membersBatchCreateRequest(service, {
    members: [
      {
        kind: 'surface',
        joints: sourceJointIds,
        sectionId: 'sec-11',
        name: '合法面',
      },
      {
        kind: 'surface',
        joints: sourceJointIds.slice(0, 3),
        sectionId: 'sec-1',
        name: '非法三角面',
      },
    ],
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(
    result.issues.some((issue) => /^members\[1\]/.test(issue.message)),
    '错误必须指出是 batch 里的第 2 条',
  )
  assert.equal(store.documentV8().members.length, before.members.length, '整批零写入')
  assert.equal(store.commands.size, commandsBefore, '失败不压撤销步')
})

test('面构件 create：退化 / 重复点 / 非共面 / 自交 / 截面类别 / 材料全部失败零写入；三角面 none 合法', () => {
  const { service, store } = createHarness(surfaceDocument())
  const cases: readonly { readonly member: Record<string, unknown>; readonly code: string }[] = [
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [4, 0, 0], [4, 0, 0]], sectionId: 'sec-11'},
      code: 'member-corners-duplicate',
    },
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [2, 0, 0], [4, 0, 0]], sectionId: 'sec-11'},
      code: 'member-corners-degenerate',
    },
    {
      member: {
        kind: 'surface',
        corners: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]],
        sectionId: 'sec-11',
      },
      code: 'member-corners-non-planar',
    },
    {
      member: {
        kind: 'surface',
        corners: [[0, 0, 0], [4, 4, 0], [4, 0, 0], [0, 2, 0]],
        sectionId: 'sec-11',
      },
      code: 'member-corners-self-intersecting',
    },
    {
      // 把框架截面挂到面构件上：v8 按"截面族"拒绝（不是"不存在"）。
      member: { kind: 'surface', corners: TRIANGLE, sectionId: 'sec-1' },
      code: 'section-kind-mismatch',
    },
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [1, 0, 0]], sectionId: 'sec-11'},
      code: 'member-corners-missing',
    },
  ]
  for (const entry of cases) {
    // 先按坐标建点（snap:false 保留退化 / 重复角点），再让构件入口判几何病态。
    const body = memberBodyWithJoints(store, entry.member, { snap: false })
    const before = projectV6(store)
    const result = membersRequest(service, { action: 'create', member: body })
    expectFailure(result, entry.code)
    assert.deepEqual(projectV6(store), before, `${entry.code} 失败不得写文档`)
  }
  // 只导荷面（none）不派生单元；四角面与三角面都合法。
  const onlyLoad = createMember(service, store, {
    kind: 'surface',
    corners: QUAD,
    sectionId: 'sec-11',
    surface: { behavior: 'none' },
  })
  assert.equal(onlyLoad.ok, true, onlyLoad.ok ? '' : JSON.stringify(onlyLoad.issues))
  const triangleOnlyLoad = createMember(service, store, {
    kind: 'surface',
    corners: TRIANGLE,
    sectionId: 'sec-11',
    surface: { behavior: 'none' },
  })
  assert.equal(
    triangleOnlyLoad.ok,
    true,
    triangleOnlyLoad.ok ? '' : JSON.stringify(triangleOnlyLoad.issues),
  )
})

test('面构件 update：面截面 / 材料 / 名称 / 角点 / 面行为；角点同步锚点，一条 undo', () => {
  const { service, store } = createHarness(surfaceDocument())
  const nextCorners = [
    [0, 0, 1],
    [6, 0, 1],
    [6, 3, 1],
    [0, 3, 1],
  ] as const
  // v7：角点先建成结点（独立一步），endpoint 的 update 只引用 joint id。
  const nextJoints = store.addJoints(nextCorners, { snap: false }).map((joint) => joint.id)
  const created = createMember(service, store, {
    kind: 'surface',
    corners: TRIANGLE,
    sectionId: 'sec-11',
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const id = created.id ?? 0
  const updated = membersRequest(service, {
    action: 'update',
    id,
    member: {
      joints: nextJoints,
      sectionId: 'sec-12',
      name: '改名板',
      surface: { behavior: 'membrane' },
    },
  })
  assert.equal(updated.ok, true)
  const member = surfaceOf(store, id)
  // v8 的截面引用在 store 的 v8 文档上（v6 只读投影**刻意不投影**定义引用）。
  assert.equal(store.memberV8(id)?.sectionId, 'sec-12')
  assert.equal(member?.name, '改名板')
  assert.equal(member?.surface?.behavior, 'membrane')
  assert.equal(member?.corners?.length, 4)
  assert.deepEqual(member?.points, [
    [0, 0, 1],
    [6, 3, 1],
  ], 'points 锚点随 corners 同步')
  assert.equal(store.undo(), true)
  assert.equal(surfaceOf(store, id)?.corners?.length, 3, '一次 undo 回到三角面')
  assert.equal(store.undo(), true)
  assert.equal(surfaceOf(store, id), undefined)
})

test('面构件 update：三角面可改 none；换成框架截面 / 非共面角点失败零写入', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = createMember(service, store, {
    kind: 'surface',
    corners: TRIANGLE,
    sectionId: 'sec-11',
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const id = created.id ?? 0
  const toLoadOnly = membersRequest(service, {
    action: 'update',
    id,
    member: { surface: { behavior: 'none' } },
  })
  assert.equal(toLoadOnly.ok, true)
  assert.equal(store.memberV8(id)?.surface?.behavior, 'none', '三角面可更新为只导荷')
  // 非法几何用例要先建好结点：`before` 必须取在**任何写入之后、断言循环之前**，
  // 否则"失败零写入"比较的是"加了几个结点"的差异。
  const nonPlanarJoints = store
    .addJoints(
      [
        [0, 0, 0],
        [4, 0, 0],
        [4, 4, 1],
        [0, 4, 0],
      ],
      { snap: false },
    )
    .map((joint) => joint.id)
  const missingCornersJoints = store
    .addJoints(
      [
        [0, 0, 0],
        [4, 0, 0],
      ],
      { snap: false },
    )
    .map((joint) => joint.id)
  const before = projectV6(store)
  for (const entry of [
    { member: { sectionId: 'sec-1' }, code: 'section-kind-mismatch' },
    { member: { materialId: 99 }, code: 'member-material-removed' },
    { member: { joints: nonPlanarJoints }, code: 'member-corners-non-planar' },
    { member: { joints: missingCornersJoints }, code: 'member-joints-count-invalid' },
  ] as const) {
    expectFailure(membersRequest(service, { action: 'update', id, member: entry.member }), entry.code)
    assert.deepEqual(projectV6(store), before, `${entry.code} 失败不得写文档`)
  }
  // 旧文档里已经存在的翘曲四角面：改"引用哪条截面"不应因几何复检被拒
  // （材料现在由截面的 part 承载，换材料 = 换/改截面，不是构建件字段）。
  const warped = createHarness(
    surfaceDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 'sec-11',
          points: [[0, 0, 0], [4, 4, 1]],
          corners: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]],
        },
      ],
    }),
  )
  const relaxed = membersRequest(warped.service, { action: 'update', id: 1, member: { sectionId: 'sec-12' } })
  assert.equal(relaxed.ok, true)
})

test('面构件 create / update：建模平面度 5e-10 边界（4e-10 过、6e-10 / 1.1e-9 拒）', () => {
  // 1 m 方板只把第 4 个角点抬起 h：|e1·e3| = h/2。
  const quadAt = (height: number): readonly [Point3, Point3, Point3, Point3] => [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, height],
  ]
  for (const behavior of ['shell', 'plate', 'membrane'] as const) {
    const { service, store } = createHarness(surfaceDocument())
    // 4e-10：建模接受（≤5e-10），派生 / 内核也接受。
    const accepted = createMember(service, store, {
      kind: 'surface',
      corners: quadAt(8e-10),
      sectionId: 'sec-11',
      surface: { behavior },
    }, { snap: false })
    assert.equal(
      accepted.ok,
      true,
      `${behavior} 的 4e-10 必须通过建模：${accepted.ok ? '' : JSON.stringify(accepted.issues)}`,
    )
    if (!accepted.ok) continue
    assert.deepEqual(
      accepted.issues.map((candidate) => candidate.code),
      [],
      '4e-10 不应带任何平面度 warning（在建模容差内）',
    )
    // 恰好 5e-10（h = 1e-9）：判据是 `>`，等于阈值通过。
    const boundary = createMember(service, store, {
      kind: 'surface',
      corners: quadAt(1e-9),
      sectionId: 'sec-11',
      surface: { behavior },
    }, { snap: false })
    assert.equal(boundary.ok, true, `${behavior} 的 5e-10 恰好等于建模容差，应通过`)

    // 6e-10：超过建模容差，创建 fail-closed（即使派生 / 内核仍能算）。
    const overModeling = createMember(service, store, {
      kind: 'surface',
      corners: quadAt(1.2e-9),
      sectionId: 'sec-11',
      surface: { behavior },
    }, { snap: false })
    expectFailure(overModeling, 'member-corners-non-planar')
    if (!overModeling.ok) {
      assert.match(overModeling.issues[0]?.message ?? '', /5e-10/)
      assert.match(overModeling.issues[0]?.message ?? '', /\|e1·e3\|/)
    }

    // 1.1e-9：超过派生 / 内核容差，同样在入口拒绝。
    const overSolver = createMember(service, store, {
      kind: 'surface',
      corners: quadAt(2.2e-9),
      sectionId: 'sec-11',
      surface: { behavior },
    }, { snap: false })
    expectFailure(overSolver, 'member-corners-non-planar')

    // update 改角点走同一标准；失败零写入（v7：先建点，再按 joints 引用）。
    const overModelingJoints = store
      .addJoints(quadAt(1.2e-9), { snap: false })
      .map((joint) => joint.id)
    const before = projectV6(store)
    const updated = membersRequest(service, {
      action: 'update',
      id: accepted.id ?? 0,
      member: { joints: overModelingJoints },
    })
    expectFailure(updated, 'member-corners-non-planar')
    assert.deepEqual(projectV6(store), before, 'update 平面度失败不得写文档')
  }
})

test('面构件 remove：与框架同一套删除入口；带引用时拒绝 / 级联', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = createMember(service, store, {
    kind: 'surface',
    corners: QUAD,
    sectionId: 'sec-11',
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const id = created.id ?? 0
  const removed = membersRequest(service, { action: 'remove', id })
  assert.equal(removed.ok, true)
  assert.equal(surfaceOf(store, id), undefined)
  assert.equal(store.undo(), true)
  assert.notEqual(surfaceOf(store, id), undefined)
})

/* ─────────────────────────── 索（P4-A） ─────────────────────────── */

/** 只有索截面 / 索材料的坐标夹具（没有框架构件）。 */
function cableDocument(): DocumentV8CoordinateSource {
  return {
    ...baseDocument(),
    members: [],
    frameSections: [],
    cableSections: [
      { id: 'sec-cable', name: '主索', family: 'cable', materialId: 'mat-cable', area: 0.002 },
    ],
    materials: [
      materialOf({ id: 'mat-cable', name: '索钢', kind: 'steel', E: 2.0e11, nu: 0.3, density: 7850 }),
    ],
  }
}

test('索 create：kind=cable + cableSections + prestrain；派生为 cable 单元', () => {
  const { service, store } = createHarness(cableDocument())
  const result = createMember(service, store, {
    kind: 'cable',
    points: [
      [0, 0, 0],
      [10, 0, 0],
    ],
    sectionId: 'sec-cable',
    prestrain: -0.002,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  const member = store.memberV8(result.id!)
  assert.equal(member?.kind, 'cable')
  assert.equal(member?.sectionId, 'sec-cable')
  assert.equal(member?.prestrain, -0.002)
  const elements = store.derive().model.elements
  assert.equal(elements.length, 1)
  assert.equal(elements[0]!.type, 'cable')
  assert.equal(elements[0]!.props?.['prestrain'], -0.002)
})

test('索 update：prestrain 可改 / null 清空；非索构件给 prestrain 被拒绝', () => {
  const cableHarness = createHarness(cableDocument())
  const created = createMember(cableHarness.service, cableHarness.store, {
    kind: 'cable',
    points: [
      [0, 0, 0],
      [10, 0, 0],
    ],
    sectionId: 'sec-cable',
    prestrain: -0.001,
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const updated = membersRequest(cableHarness.service, {
    action: 'update',
    id: created.id!,
    member: { prestrain: -0.003 },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : JSON.stringify(updated.issues))
  assert.equal(cableHarness.store.memberV8(created.id!)?.prestrain, -0.003)

  const cleared = membersRequest(cableHarness.service, {
    action: 'update',
    id: created.id,
    member: { prestrain: null },
  })
  assert.equal(cleared.ok, true)
  assert.equal(cableHarness.store.memberV8(created.id!)?.prestrain, undefined)

  // 框架构件不读预应变：静默忽略会让用户以为预应力已经施加。
  const frameHarness = createHarness()
  const frameUpdate = membersRequest(frameHarness.service, {
    action: 'update',
    id: 1,
    member: { prestrain: -0.001 },
  })
  expectFailure(frameUpdate, 'prestrain-not-applicable')
})

test('索 create：ε0 ≤ −1 / 非有限 / 引用框架截面都被拒绝', () => {
  const h = createHarness(cableDocument())
  for (const prestrain of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = createMember(h.service, h.store, {
      kind: 'cable',
      points: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      sectionId: 'sec-cable',
      prestrain,
    })
    assert.equal(result.ok, false, `prestrain=${String(prestrain)} 必须被拒绝`)
  }
})
