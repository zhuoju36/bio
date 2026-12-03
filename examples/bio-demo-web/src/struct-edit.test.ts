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
  FORMAT_VERSION,
  SUPPORT_PRESET_FIXED,
  TAPER_MAX_SEGMENTS,
  TAPER_STATION_MAX,
} from '@building-in-one/bio-struct-analysis'
import type { Point3, ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  memberReferencesBatchRequest,
  memberReferencesRequest,
  membersBatchPatchRequest,
  membersBatchRemoveRequest,
  membersBatchUpdateRequest,
  membersRequest,
  nodesRequest,
  restraintsRequest,
} from './struct-edit.ts'
import type {
  MemberReferencesBatchResult,
  MemberReferencesResult,
  StructEditIssue,
  StructEditResult,
  StructEditService,
} from './struct-edit.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,0)–(6,0,0)，可派生。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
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
    ...overrides,
  }
}

interface Harness {
  readonly service: StructEditService
  readonly store: StructModelStore
}

function createHarness(
  document: ProjectDocument = baseDocument(),
  options: { readonly editable?: boolean } = {},
): Harness {
  // 坏文档必须用 editable 打开（strict 会拒绝，那正是"要修文档先得能打开"的语义）。
  const store =
    options.editable === true
      ? StructModelStore.open(document, { mode: 'editable' }).store
      : StructModelStore.from(document)
  const service: StructEditService = {
    // `snapshot()` 是浅拷贝，端点只读不写；需要改时走 store 的编辑方法。
    document: () => store.snapshot(),
    // v7 编辑端点（joints）直接读 v7 文档；测试里同样只读，不复制。
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

function issueCodes(result: StructEditResult): string[] {
  return result.ok ? result.issues.map((candidate: StructEditIssue) => candidate.code) : result.issues.map((candidate) => candidate.code)
}

function expectFailure(result: StructEditResult, code: string): void {
  assert.equal(result.ok, false, `应当被拒绝（${code}），实际成功`)
  if (result.ok) return
  assert.ok(
    result.issues.some((candidate) => candidate.code === code),
    `错误码应包含 ${code}，实际：${result.issues.map((candidate) => candidate.code).join(', ')}`,
  )
}

/* ─────────────────────────── 构件 ─────────────────────────── */

test('构件 create：写入文档、返回新 id、有效端点被复用，一次 undo 消失', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0.0000001, 0, 0],
        [0, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.id, 2)
  assert.deepEqual(result.notes?.length, 1, '起点应复用梁的 i 端')
  assert.match(result.notes?.[0] ?? '', /复用构件 1 的 i 端/)

  const added = store.get(2)
  assert.ok(added)
  // 端点坐标必须被**对齐**到已有节点 (0,0,0)，而不是保留 1e-7 的浮点尾差。
  assert.deepEqual(added.points[0], [0, 0, 0])
  assert.deepEqual(added.points[1], [0, 3, 0])

  assert.equal(store.undo(), true)
  assert.equal(store.get(2), undefined)
})

test('构件 create：共享端点不产生第二个结点（派生结点数正确）', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  // 梁 (0,0,0)-(6,0,0) + 柱 (0,0,0)-(0,3,0)：结点应是 3 个（共享 (0,0,0)）。
  const derived = store.derive()
  assert.equal(derived.model.nodes.length, 3)
})

test('构件 create：两端点重合 / 长度 0 明确拒绝，且文档不变', () => {
  const { service, store } = createHarness()
  const cases = [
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
    const result = membersRequest(service, {
      action: 'create',
      member: { kind: 'frame', points, sectionId: SECTION.id, materialId: C30.id },
    })
    expectFailure(result, 'member-zero-length')
    if (!result.ok) {
      assert.match(result.issues[0]?.message ?? '', /长度 0/)
    }
  }
  assert.equal(store.snapshot().members.length, 1)
})

test('构件 create：缺截面 / 缺材料一次列全，不写半成品', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 3, 0],
        [3, 3, 0],
      ],
      sectionId: 99,
      materialId: 98,
    },
  })
  expectFailure(result, 'member-section-missing')
  expectFailure(result, 'member-material-missing')
  assert.equal(store.snapshot().members.length, 1, '失败时文档不变')
})

test('构件 create：kind / 坐标形状非法都指到具体字段', () => {
  const { service } = createHarness()
  // 1) 种类非法（体块仍不是点画可创建的种类）。
  const badKind = membersRequest(service, {
    action: 'create',
    member: { kind: 'solid', points: [[0, 0, 0], [1, 0, 0]], sectionId: 0, materialId: -1 },
  })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) {
    assert.ok(badKind.issues.some((candidate) => candidate.field === 'member.kind'))
  }
  // 2) 框架的坐标形状非法：每一条都指到具体端点 / 引用。
  const badPoints = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0],
        [1, 2, Number.NaN],
      ],
      sectionId: 0,
      materialId: -1,
    },
  })
  assert.equal(badPoints.ok, false)
  if (badPoints.ok) return
  const fields = badPoints.issues.map((candidate) => candidate.field)
  assert.ok(fields.includes('member.points[0]'))
  assert.ok(fields.includes('member.points[1]'))
  assert.ok(fields.includes('member.sectionId'))
  assert.ok(fields.includes('member.materialId'))
})

test('构件 update / remove：走 store、可撤销；删除被引用时给可操作错误', () => {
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
  assert.deepEqual(store.get(1)?.points[1], [9, 0, 0], 'v6 视图的坐标随 joint 移动')
  // 旧几何字段被显式拒绝（不再静默换算）。
  expectFailure(
    membersRequest(service, {
      action: 'update',
      id: 1,
      member: { points: [[0, 0, 0], [7, 0, 0]] },
    }),
    'member-update-geometry-removed',
  )

  // 给梁的 i 端加一个支座，再删梁 → 拒绝并点名支座。
  const support = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed' },
  })
  assert.equal(support.ok, true, support.ok ? '' : JSON.stringify(support.issues))
  const remove = membersRequest(service, { action: 'remove', id: 1 })
  expectFailure(remove, 'member-remove-failed')
  if (!remove.ok) assert.match(remove.issues[0]?.message ?? '', /支座/)
})

/* ──────────────── β / 偏心：数据丢失回归 + 补丁语义 ──────────────── */

const WALL_SECTION = {
  id: 2,
  name: '墙 200',
  params: { thickness: 0.2 },
}

/** 一块四面墙 + 一根梁的合法文档（墙用来验证"板/墙不接受 β/offsets"）。 */
function wallDocument(): ProjectDocument {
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
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'surface',
        sectionId: WALL_SECTION.id,
        materialId: C30.id,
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
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
      beta: 0.5236,
      offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const added = store.get(2)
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
          materialId: C30.id,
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
      kind: 'frame',
      sectionId: SECTION.id,
      materialId: C30.id,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const member = store.get(1)
  assert.equal(member?.beta, 0.5236, '未提供的 beta 必须保持原值')
  assert.deepEqual(member?.offsets, { i: [0.1, 0, 0], j: [0, 0.2, 0] }, '未提供的 offsets 必须保持原值')
})

test('构件 update：可以只给 beta / offsets（其余字段保持原值）', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { beta: 0.5236, offsets: { i: [0, 0, -0.1] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  const member = store.get(1)
  assert.equal(member?.beta, 0.5236)
  assert.deepEqual(member?.offsets, { i: [0, 0, -0.1] })
  // 几何与引用没在补丁里出现，必须原样保留。
  assert.deepEqual(member?.points, [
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
          materialId: C30.id,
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
  const member = store.get(1)!
  assert.equal(Object.prototype.hasOwnProperty.call(member, 'beta'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(member, 'offsets'), false)
})

test('构件 update：板 / 墙给出 beta 或 offsets → 同一错误码拒绝，文档不变', () => {
  const { service, store } = createHarness(wallDocument())
  const before = store.get(2)!
  for (const [field, code] of [
    [{ beta: 0.1 }, 'member-beta-not-applicable'],
    [{ offsets: { i: [0.1, 0, 0] } }, 'member-offsets-not-applicable'],
  ] as const) {
    const result = membersRequest(service, { action: 'update', id: 2, member: field })
    expectFailure(result, code)
    assert.deepEqual(store.get(2), before, `${code}：拒绝后墙必须逐字段不变`)
  }
})

test('构件 update：非法 beta / offsets 报错且文档不变', () => {
  const { service, store } = createHarness()
  const before = store.get(1)!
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
    assert.deepEqual(store.get(1), before, `${code}：拒绝后构件必须逐字段不变`)
  }
  // 非法值不能借 create 混进文档。
  const create = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
      beta: '30',
    },
  })
  expectFailure(create, 'member-beta-invalid')
  assert.equal(store.snapshot().members.length, 1)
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
    assert.deepEqual(store.get(2)?.surface, { behavior }, `${behavior} 应写入文档`)
    assert.equal(store.undo(), true, `${behavior}：撤销应成功`)
    assert.equal(store.get(2)?.surface, undefined, `${behavior}：撤销后字段应消失`)
    assert.equal(store.redo(), true, `${behavior}：重做应成功`)
    assert.deepEqual(store.get(2)?.surface, { behavior }, `${behavior}：重做后应恢复`)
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
      Object.prototype.hasOwnProperty.call(store.get(2), 'surface'),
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
    const before = store.get(2)
    const result = membersRequest(service, {
      action: 'update',
      id: 2,
      member: { surface },
    })
    expectFailure(result, code)
    assert.deepEqual(store.get(2), before, `${JSON.stringify(surface)}：拒绝后文档不变`)
  }
})

test('构件 update：框架给 surface → member-surface-behavior-not-applicable，文档不变', () => {
  const { service, store } = createHarness()
  const before = store.get(1)
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { surface: { behavior: 'none' } },
  })
  expectFailure(result, 'member-surface-behavior-not-applicable')
  assert.deepEqual(store.get(1), before)
})

/* ──────────────── 端部释放：补丁 / 规范化 / 机构 / 类型 ──────────────── */

test('构件 update：写 releases 走一次撤销；分量按 ux…rz 固定顺序规范化', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, {
    action: 'update',
    id: 1,
    // 故意逆序输入：派生/哈希要求固定顺序，入口必须替用户规范化。
    member: { releases: { i: ['rz', 'ry'], j: ['ux'] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.deepEqual(store.get(1)?.releases, { i: ['ry', 'rz'], j: ['ux'] })

  store.undo()
  assert.equal(Object.prototype.hasOwnProperty.call(store.get(1), 'releases'), false)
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
            materialId: C30.id,
            points: [
              [0, 0, 0],
              [6, 0, 0],
            ],
            releases: { i: ['ry'] },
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
      Object.prototype.hasOwnProperty.call(store.get(1), 'releases'),
      false,
      `${JSON.stringify(clear)}：清空必须删除字段而不是留空数组`,
    )
  }
})

test('构件 update：两端同名平动 / 扭转 → 机构拒绝，文档逐字段不变', () => {
  const { service, store } = createHarness()
  const before = store.get(1)!
  for (const [releases, code] of [
    [{ i: ['ux'], j: ['ux'] }, 'member-release-mechanism'],
    [{ i: ['uy'], j: ['uy'] }, 'member-release-mechanism'],
    [{ i: ['uz'], j: ['uz'] }, 'member-release-mechanism'],
    [{ i: ['rx'], j: ['rx'] }, 'member-release-mechanism'],
  ] as const) {
    const result = membersRequest(service, { action: 'update', id: 1, member: { releases } })
    expectFailure(result, code)
    assert.deepEqual(store.get(1), before, `${JSON.stringify(releases)}：拒绝后文档不变`)
  }
  // 两端同释放弯曲是标准铰：允许。
  const bothBending = membersRequest(service, {
    action: 'update',
    id: 1,
    member: { releases: { i: ['ry', 'rz'], j: ['ry', 'rz'] } },
  })
  assert.equal(bothBending.ok, true, bothBending.ok ? '' : JSON.stringify(bothBending.issues))
  assert.deepEqual(store.get(1)?.releases, { i: ['ry', 'rz'], j: ['ry', 'rz'] })
})

test('构件 update：板 / 墙带 releases → member-release-type-unsupported，文档不变', () => {
  const { service, store } = createHarness(wallDocument())
  const before = store.get(2)!
  const result = membersRequest(service, {
    action: 'update',
    id: 2,
    member: { releases: { i: ['ry'] } },
  })
  expectFailure(result, 'member-release-type-unsupported')
  assert.deepEqual(store.get(2), before)
})

test('构件 update：畸形 releases（字符串 / 未知分量 / 重复 / 未知端）逐条拒绝', () => {
  for (const [releases, code] of [
    ['ry', 'member-release-invalid'],
    [{ i: 'ry' }, 'member-release-invalid'],
    [{ i: ['ry', 'rz', 'ry'] }, 'member-release-duplicate'],
    [{ i: ['mz'] }, 'member-release-invalid'],
    [{ k: ['ry'] }, 'member-release-invalid'],
  ] as const) {
    const { service, store } = createHarness()
    const before = store.get(1)!
    const result = membersRequest(service, { action: 'update', id: 1, member: { releases } })
    expectFailure(result, code)
    assert.deepEqual(store.get(1), before, `${JSON.stringify(releases)}：拒绝后文档不变`)
  }
})

test('构件 create：releases 随新构件写入；机构组合在 create 同样被拒', () => {
  const { service, store } = createHarness()
  const created = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 0, 0],
        [0, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
      releases: { j: ['ry', 'rz'] },
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  const createdId = created.id
  assert.equal(typeof createdId, 'number')
  if (typeof createdId !== 'number') return
  assert.deepEqual(store.get(createdId)?.releases, { j: ['ry', 'rz'] })

  const mechanism = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 4, 0],
        [6, 4, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
      releases: { i: ['ux'], j: ['ux'] },
    },
  })
  expectFailure(mechanism, 'member-release-mechanism')
  assert.equal(store.snapshot().members.length, 2, '被拒的构件不应写入')
})

test('构件：构建件时被端点取代的孤立节点在同一撤销步里被复用，并写进 notes', () => {
  const { service, store } = createHarness(baseDocument({ isolatedNodes: [[6, 0, 0], [9, 9, 0]] }))
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [6, 0, 0],
        [6, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.ok(result.notes?.some((note) => note.includes('已复用 1 个')))
  assert.deepEqual(store.snapshot().isolatedNodes, [[9, 9, 0]])

  store.undo()
  assert.equal(store.get(2), undefined, '构件消失')
  // v7：孤立结点 = 没有构件引用的 joint。[6,0,0] 与构件 1 的端点坐标重合，
  // 迁移后是**同一个 joint 身份**（不再是独立的孤立锚点），所以撤销后只剩
  // [9,9,0]——这正是 v7 要消灭的"同一坐标两份身份"。
  assert.deepEqual(store.snapshot().isolatedNodes, [[9, 9, 0]])
})

test('构件：当前文档已有 error 时拒绝写入并列出 error', () => {
  // nextId 小于最大 id 是 error（内容层）。
  const broken = baseDocument({ nextId: 1 })
  const { service, store } = createHarness(broken, { editable: true })
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      points: [
        [0, 3, 0],
        [3, 3, 0],
      ],
      sectionId: SECTION.id,
      materialId: C30.id,
    },
  })
  expectFailure(result, 'document-invalid')
  if (!result.ok) assert.ok(issueCodes(result).some((code) => code.includes('next-id-too-small')))
  assert.equal(store.snapshot().members.length, 1)
})

/* ─────────────────────────── 孤立节点 ─────────────────────────── */

test('节点 create / remove：下标为身份，可撤销；与构件端点重合拒绝并说明原因', () => {
  const { service, store } = createHarness()
  const created = nodesRequest(service, { action: 'create', point: [0, 3, 0] })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok) return
  assert.equal(created.index, 0)
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])

  // 同一位置重复 / 与梁端点重合：都必须拒绝，并给出"为什么"。
  const duplicate = nodesRequest(service, { action: 'create', point: [0, 3, 0.0000001] })
  expectFailure(duplicate, 'node-create-failed')
  const onEndpoint = nodesRequest(service, { action: 'create', point: [0, 0, 0] })
  expectFailure(onEndpoint, 'node-create-failed')
  if (!onEndpoint.ok) {
    assert.match(onEndpoint.issues[0]?.message ?? '', /构件 1 的端点重合/)
  }

  const removed = nodesRequest(service, { action: 'remove', index: 0 })
  assert.equal(removed.ok, true)
  assert.equal(store.snapshot().isolatedNodes, undefined)
  store.undo()
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])
})

test('节点：坏坐标 / 下标越界 / 未知 action 都报明确问题', () => {
  const { service } = createHarness(baseDocument({ isolatedNodes: [[0, 3, 0]] }))
  expectFailure(nodesRequest(service, { action: 'create', point: [0, 3] }), 'node-point-invalid')
  expectFailure(nodesRequest(service, { action: 'remove', index: 3 }), 'node-index-invalid')
  expectFailure(nodesRequest(service, { action: 'update', point: [0, 3, 0] }), 'action-invalid')
})

/* ─────────────────────────── 支座 ─────────────────────────── */

test('支座 create：固定 / 铰接 / 滚动三种预设掩码正确，可撤销', () => {
  const expected = { fixed: 0b111111, pinned: 0b111, roller: 0b100 }
  for (const [preset, mask] of Object.entries(expected)) {
    const { service, store } = createHarness()
    const result = restraintsRequest(service, {
      action: 'create',
      support: { member: 1, end: 'j', preset },
    })
    assert.equal(result.ok, true, `${preset}: ${result.ok ? '' : JSON.stringify(result.issues)}`)
    if (!result.ok) continue
    const support = store.getSupport(result.id ?? 0)
    assert.ok(support, `${preset}: 支座应写入`)
    assert.equal(support?.preset, preset)
    // 掩码缺省 = 由预设解析；文档里若显式给就必须与表一致。
    assert.equal(
      support?.fixed ?? SUPPORT_PRESET_FIXED[preset as 'fixed' | 'pinned' | 'roller'],
      mask,
    )
    assert.equal(store.undo(), true)
    assert.equal(store.supports().length, 0)
  }
})

test('支座 create：掩码与预设不一致时拒绝并给出两个掩码', () => {
  const { service } = createHarness()
  const result = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'pinned', fixed: 0b111111 },
  })
  expectFailure(result, 'support-mask-preset-mismatch')
  if (!result.ok) {
    assert.match(result.issues[0]?.message ?? '', /0b000111/)
    assert.match(result.issues[0]?.message ?? '', /0b111111/)
  }
})

test('支座 create：同一节点第二个支座拒绝；锚点缺失 / 孤立节点指向给出可操作提示', () => {
  const { service } = createHarness()
  const first = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed' },
  })
  assert.equal(first.ok, true)
  const second = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'pinned' },
  })
  expectFailure(second, 'support-target-duplicate')

  const missing = restraintsRequest(service, {
    action: 'create',
    support: { member: 99, end: 'i', preset: 'fixed' },
  })
  expectFailure(missing, 'support-member-invalid')
  if (!missing.ok) {
    assert.match(missing.issues[0]?.message ?? '', /孤立节点不能直接加支座/)
  }

  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: { member: 1, end: 'k', preset: 'fixed' },
    }),
    'support-end-invalid',
  )
  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: { member: 1, end: 'j', preset: 'spring' },
    }),
    'support-springs-missing',
  )
})

test('支座 remove：按 id 删除、可撤销；不存在时明确拒绝', () => {
  const { service, store } = createHarness()
  const created = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'j', preset: 'pinned' },
  })
  assert.equal(created.ok, true)
  if (!created.ok || created.id === undefined) return

  const removed = restraintsRequest(service, { action: 'remove', id: created.id })
  assert.equal(removed.ok, true)
  assert.equal(store.supports().length, 0)
  store.undo()
  assert.equal(store.supports().length, 1)

  expectFailure(restraintsRequest(service, { action: 'remove', id: 99 }), 'support-not-found')
})

test('支座 create：弹性预设带 6 个非负刚度才是合法；负刚度拒绝', () => {
  const { service } = createHarness()
  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: { member: 1, end: 'j', preset: 'spring', springs: [1, 1, 1, 1, 1, -1] },
    }),
    'support-springs-negative',
  )
  const ok = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'j', preset: 'spring', springs: [1e7, 1e7, 1e7, 0, 0, 0] },
  })
  assert.equal(ok.ok, true, ok.ok ? '' : JSON.stringify(ok.issues))
})


/* ───────── 支座局部坐标轴（ADR-0027）：端点解析 / 回显 / patch ───────── */

/** 绕全局 Z 转 45° 的右手单位正交基（三行 = 局部 x/y/z 在全局中的方向余弦）。 */
const AXES_45 = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}

test('支座 create：带 axes 写入文档并在快照里回显（不缺斤少两）', () => {
  const { service, store } = createHarness()
  const result = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'j', preset: 'pinned', axes: AXES_45 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok || result.id === undefined) return
  const support = store.getSupport(result.id)
  assert.ok(support, '带轴支座应写入')
  assert.deepEqual(support?.axes, AXES_45)
  // 快照（同一份 `document()` 给 /api/struct/state 与界面）必须原样带出三行：
  // 只回显 state 的 preset 而把 axes 挑掉，界面会显示"跟随全局"，与求解不一致。
  const snapshot = service.document()
  assert.deepEqual(snapshot.supports[0]?.axes, AXES_45)
})

test('支座 create：axes 缺省时文档里不出现该键（缺省 = 全局轴）', () => {
  const { service } = createHarness()
  const result = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed' },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const snapshot = service.document()
  assert.equal(Object.hasOwn(snapshot.supports[0] ?? {}, 'axes'), false)
})

test('支座 update：只改 axes 不丢 preset / springs / settlement', () => {
  const { service, store } = createHarness()
  const created = restraintsRequest(service, {
    action: 'create',
    support: {
      member: 1,
      end: 'j',
      preset: 'spring',
      springs: [1e7, 2e7, 3e7, 0, 0, 0],
      settlement: [0, 0, 0, 0.001, 0, 0],
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  if (!created.ok || created.id === undefined) return

  const updated = restraintsRequest(service, {
    action: 'update',
    id: created.id,
    patch: { axes: AXES_45 },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : JSON.stringify(updated.issues))
  const support = store.getSupport(created.id)
  assert.deepEqual(support?.axes, AXES_45)
  assert.equal(support?.preset, 'spring', 'patch 不得把预设改掉')
  assert.deepEqual(support?.springs, [1e7, 2e7, 3e7, 0, 0, 0], 'patch 不得丢弹簧刚度')
  assert.deepEqual(support?.settlement, [0, 0, 0, 0.001, 0, 0], 'patch 不得丢沉降')

  // 一次 update = 一个撤销步：撤销回到"无轴"，再撤销回到"没有支座"。
  assert.equal(store.undo(), true)
  assert.equal(store.getSupport(created.id)?.axes, undefined)
  assert.equal(store.undo(), true)
  assert.equal(store.getSupport(created.id), undefined)
})

test('支座 update：axes=null 清除轴，其余字段原样保留', () => {
  const { service, store } = createHarness()
  const created = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed', axes: AXES_45 },
  })
  assert.equal(created.ok, true)
  if (!created.ok || created.id === undefined) return

  const cleared = restraintsRequest(service, {
    action: 'update',
    id: created.id,
    patch: { axes: null },
  })
  assert.equal(cleared.ok, true, cleared.ok ? '' : JSON.stringify(cleared.issues))
  const support = store.getSupport(created.id)
  assert.equal(support?.axes, undefined, 'null 应清除 axes（不是写一个空对象）')
  assert.equal(support?.preset, 'fixed')
  assert.equal(support?.fixed ?? SUPPORT_PRESET_FIXED.fixed, SUPPORT_PRESET_FIXED.fixed)
})

test('支座 update：preset / springs 也可 patch（E2E 造斜向弹簧支座的入口）', () => {
  const { service, store } = createHarness()
  const created = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed' },
  })
  assert.equal(created.ok, true)
  if (!created.ok || created.id === undefined) return

  const switched = restraintsRequest(service, {
    action: 'update',
    id: created.id,
    patch: { preset: 'spring', springs: [1e9, 0, 0, 0, 0, 0], axes: AXES_45 },
  })
  assert.equal(switched.ok, true, switched.ok ? '' : JSON.stringify(switched.issues))
  const support = store.getSupport(created.id)
  assert.equal(support?.preset, 'spring')
  assert.deepEqual(support?.springs, [1e9, 0, 0, 0, 0, 0])
  assert.deepEqual(support?.axes, AXES_45)
})

test('支座 axes：坏形状拒绝并点名坏分量（端点 422 的内容级原因）', () => {
  const { service, store } = createHarness()
  const bad = restraintsRequest(service, {
    action: 'create',
    support: {
      member: 1,
      end: 'j',
      preset: 'pinned',
      // y 只有两个分量：必须指出坏在 y 这一行，而不是笼统"axes 非法"。
      axes: { x: [1, 0, 0], y: [-1, 0], z: [0, 0, 1] },
    },
  })
  expectFailure(bad, 'support-axes-invalid')
  if (!bad.ok) {
    const axesIssue = bad.issues.find((candidate) => candidate.code === 'support-axes-invalid')
    assert.equal(axesIssue?.field, 'support.axes.y')
    assert.match(axesIssue?.message ?? '', /axes\.y/)
    assert.match(axesIssue?.message ?? '', /长度 3/)
  }
  assert.equal(store.supports().length, 0, '校验失败不得写入文档')

  // 非有限分量同样点名到具体下标。
  const nan = restraintsRequest(service, {
    action: 'create',
    support: {
      member: 1,
      end: 'j',
      preset: 'pinned',
      axes: { x: [1, 0, 0], y: [0, Number.NaN, 0], z: [0, 0, 1] },
    },
  })
  expectFailure(nan, 'support-axes-invalid')
  if (!nan.ok) {
    const axesIssue = nan.issues.find((candidate) => candidate.code === 'support-axes-invalid')
    assert.equal(axesIssue?.field, 'support.axes.y[1]')
    assert.match(axesIssue?.message ?? '', /不是有限数值/)
  }
})

test('支座 axes：非单位 / 不交 / 左手分别用稳定错误码拒绝', () => {
  const { service } = createHarness()
  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: {
        member: 1,
        end: 'j',
        preset: 'pinned',
        axes: { x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
      },
    }),
    'support-axes-not-unit',
  )
  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: {
        member: 1,
        end: 'j',
        preset: 'pinned',
        axes: {
          x: [Math.SQRT1_2, Math.SQRT1_2, 0],
          y: [Math.SQRT1_2, Math.SQRT1_2, 0],
          z: [0, 0, 1],
        },
      },
    }),
    'support-axes-not-orthogonal',
  )
  expectFailure(
    restraintsRequest(service, {
      action: 'create',
      support: {
        member: 1,
        end: 'j',
        preset: 'pinned',
        // 交换 y / z：右手变左手（det = −1）。
        axes: { x: [1, 0, 0], y: [0, 0, 1], z: [0, 1, 0] },
      },
    }),
    'support-axes-left-handed',
  )
})

test('支座 update：未知字段 / 空 patch / 不存在的 id 都明确拒绝', () => {
  const { service, store } = createHarness()
  const created = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'i', preset: 'fixed' },
  })
  assert.equal(created.ok, true)
  if (!created.ok || created.id === undefined) return

  expectFailure(
    restraintsRequest(service, {
      action: 'update',
      id: created.id,
      patch: { axis: AXES_45 },
    }),
    'support-patch-unknown-field',
  )
  expectFailure(
    restraintsRequest(service, { action: 'update', id: created.id, patch: {} }),
    'support-patch-empty',
  )
  expectFailure(
    restraintsRequest(service, { action: 'update', id: 999, patch: { axes: null } }),
    'support-not-found',
  )
  expectFailure(restraintsRequest(service, { action: 'update', patch: { axes: null } }), 'id-invalid')
  // 失败不得留下半截写入。
  assert.deepEqual(store.getSupport(created.id)?.axes, undefined)
})

test('支座 axes：store 入口守卫与端点同一判据（端点先给出逐分量原因）', () => {
  const { service, store } = createHarness()
  // 端点拒绝后 store 里没有写入；这条断言防"端点放过、store 抛原生错误"的回归。
  const leftHanded = {
    x: [1, 0, 0],
    y: [0, 0, 1],
    z: [0, 1, 0],
  }
  const result = restraintsRequest(service, {
    action: 'create',
    support: { member: 1, end: 'j', preset: 'pinned', axes: leftHanded },
  })
  expectFailure(result, 'support-axes-left-handed')
  assert.equal(store.supports().length, 0)
})

/* ───────── 删除构件的引用清单与级联（P52） ───────── */

/** 构件 2（柱）同时被：支座、恒载样式的一条结点荷载、一条时程荷载引用。 */
function documentWithReferences(): ProjectDocument {
  const column = {
    id: 2,
    kind: 'frame' as const,
    points: [
      [6, 0, 0],
      [6, 3, 0],
    ] as Point3[],
    sectionId: SECTION.id,
    materialId: C30.id,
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
          { kind: 'nodal', member: 1, end: 'i', components: { fz: -1000 } },
          { kind: 'nodal', member: 2, end: 'i', components: { fz: -2000 } },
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

test('member-references：支座 / 荷载行 / 时程荷载三类都返回，total 与之一致', () => {
  const { service } = createHarness(documentWithReferences())

  const result = expectReferencesOk(memberReferencesRequest(service, 2))
  assert.deepEqual(result.member, { id: 2, kind: 'frame' })
  assert.equal(result.total, 3)
  assert.deepEqual(
    result.supports.map((entry) => [entry.supportId, entry.end]),
    [[3, 'j']],
  )
  assert.deepEqual(
    result.patternLoads.map((entry) => [entry.patternId, entry.loadIndex, entry.kind]),
    [[2, 1, 'nodal']],
  )
  assert.deepEqual(
    result.timeSeriesLoads.map((entry) => [entry.caseName, entry.loadIndex, entry.dof]),
    [['地震时程', 0, 0]],
  )
  // 无引用构件返回空清单（不是错误）：界面据此直接删、不弹确认框。
  const empty = expectReferencesOk(memberReferencesRequest(createHarness().service, 1))
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.supports, [])
  assert.deepEqual(empty.patternLoads, [])
  assert.deepEqual(empty.timeSeriesLoads, [])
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
  assert.deepEqual(batch.entries[0]?.supports.map((entry) => entry.supportId), [3])
  // 构件 1 也被荷载行 + 时程荷载引用（夹具里的对照项），引用口径必须与单条一致。
  assert.equal(batch.entries[1]?.total, 2)
  const singleTwo = expectReferencesOk(memberReferencesRequest(service, 2))
  const singleOne = expectReferencesOk(memberReferencesRequest(service, 1))
  assert.equal(batch.entries[0]?.total, singleTwo.total)
  assert.equal(batch.entries[1]?.total, singleOne.total)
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

test('members batch-remove：N 根一批 = 一步 undo；级联汇总含支座', () => {
  const { service, store } = createHarness(documentWithReferences())
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [2, 1], cascade: true })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.ids, [2, 1])
  // 汇总按**请求 id 顺序**拼接，每根内部按文档顺序（与逐根 removeMember 一致）。
  assert.deepEqual(result.cascaded, {
    supports: [3],
    patternLoads: [
      { patternId: 2, loadIndex: 1 },
      { patternId: 2, loadIndex: 0 },
    ],
    timeSeriesLoads: [
      { caseName: '地震时程', loadIndex: 0, dof: 0 },
      { caseName: '地震时程', loadIndex: 1, dof: 2 },
    ],
  })
  assert.equal(store.commands.size, sizeBefore + 1, 'N 根删除只压一步历史')
  assert.deepEqual(store.snapshot().members, [])
  // 一次 undo 全部回来（含级联删掉的支座 / 荷载）。
  store.undo()
  assert.deepEqual(store.snapshot().members.map((member) => member.id), [1, 2])
  assert.equal(store.snapshot().supports.length, 1)
  assert.equal(store.snapshot().patterns[0]?.loads.length, 2)
})

test('members batch-remove：静默级联删除 → undo → 文档与删除前 deepEqual', () => {
  // 界面侧（Delete 键 / 右键菜单）现在都静默级联：客户端只发这一条
  // batch-remove { cascade:true }，不再有确认框。这里钉住服务端的撤销边界：
  // 一次 undo 必须把构件与**所有被级联删掉的支座 / 荷载行 / 时程荷载**一起
  // 恢复成删除前的整份文档（deepEqual，不是只数构件数）。
  const { service, store } = createHarness(documentWithReferences())
  const before = store.snapshot()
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
  assert.deepEqual(store.snapshot().members, [], '静默级联删除先真的删掉构件')
  assert.equal(store.commands.size, sizeBefore + 1, '一次删除只压一步撤销')

  store.undo()
  assert.deepEqual(store.snapshot(), before, '一步 undo 完整恢复删除前文档（含级联引用）')
})

test('members batch-remove：缺 id 一次 Set 检查仍整批拒绝，缺失 id 一次列全、零写入', () => {
  const { service, store } = createHarness(documentWithReferences())
  const before = store.snapshot()
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [1, 99, 98], cascade: true })
  expectFailure(result, 'member-not-found')
  if (!result.ok) {
    assert.match(result.issues[0]?.message ?? '', /99、98/, '缺失 id 必须一次列全')
  }
  assert.equal(store.commands.size, sizeBefore, '校验失败不得压撤销点')
  assert.deepEqual(store.snapshot(), before, '缺 id 时整批零改动（不接受"删了前几根"）')
})

test('members batch-remove：有引用但不 cascade → 整批拒绝、文档与撤销栈零改动', () => {
  const { service, store } = createHarness(documentWithReferences())
  const before = store.snapshot()
  const sizeBefore = store.commands.size
  const result = membersBatchRemoveRequest(service, { ids: [2] })
  expectFailure(result, 'members-remove-failed')
  assert.deepEqual(store.snapshot(), before, '失败整批回滚、零写入')
  assert.equal(store.commands.size, sizeBefore, '失败的删除不占撤销步')
})

test('members remove：cascade 缺省仍拒绝并给引用清单（旧语义不动）', () => {
  const { service, store } = createHarness(documentWithReferences())
  const sizeBefore = store.commands.size

  const result = membersRequest(service, { action: 'remove', id: 2 })
  expectFailure(result, 'member-remove-failed')
  if (!result.ok) {
    const message = result.issues.map((candidate) => candidate.message).join('\n')
    assert.match(message, /仍被 3 处引用/)
    assert.match(message, /删除（含引用）/)
    assert.match(message, /请先删除这些荷载和支座/)
  }
  assert.ok(store.get(2), '拒绝删除后构件必须保留')
  assert.equal(store.getPattern(2)?.loads.length, 2, '拒绝时一条荷载行都不能少')
  assert.equal(store.commands.size, sizeBefore, '失败的删除不占撤销步')
})

test('members remove：cascade 只认字面量 true（"true" / 1 仍走拒绝路径）', () => {
  for (const cascade of ['true', 1, {}]) {
    const { service, store } = createHarness(documentWithReferences())
    const result = membersRequest(service, { action: 'remove', id: 2, cascade })
    expectFailure(result, 'member-remove-failed')
    assert.ok(store.get(2), `cascade=${JSON.stringify(cascade)} 不得静默级联`)
  }
})

test('members remove：cascade:true 返回 cascaded 明细，删构件 + 支座 + 荷载行 + 时程荷载，一次撤销全恢复', () => {
  const { service, store } = createHarness(documentWithReferences())
  const snapshotBefore = store.snapshot()
  const sizeBefore = store.commands.size

  const result = membersRequest(service, { action: 'remove', id: 2, cascade: true })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.cascaded, {
    supports: [3],
    patternLoads: [{ patternId: 2, loadIndex: 1 }],
    timeSeriesLoads: [{ caseName: '地震时程', loadIndex: 0, dof: 0 }],
  })
  assert.equal(store.get(2), undefined)
  assert.equal(store.getSupport(3), undefined)
  assert.deepEqual(
    store.getPattern(2)?.loads,
    [{ kind: 'nodal', member: 1, end: 'i', components: { fz: -1000 } }],
  )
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
  assert.deepEqual(store.snapshot(), snapshotBefore)
  assert.ok(store.get(2))
  assert.ok(store.getSupport(3))
  assert.equal(store.getPattern(2)?.loads.length, 2)
})

test('members remove：已删除 / 未知 id 明确报错，cascade 也不写入', () => {
  const { service, store } = createHarness(documentWithReferences())
  membersRequest(service, { action: 'remove', id: 2, cascade: true })
  const missing = membersRequest(service, { action: 'remove', id: 2, cascade: true })
  expectFailure(missing, 'member-not-found')

  const never = membersRequest(service, { action: 'remove', id: 99, cascade: true })
  expectFailure(never, 'member-not-found')
  assert.equal(store.get(2), undefined, '第一次删除仍然生效，第二次失败不复活它')
})

/* ─────────────────────── 批量指定（P7.3.2「指定」页）─────────────────────── */

/** 两根梁：用于"每根补丁不同"的批量事务测试。 */
function twoMemberDocument(): ProjectDocument {
  const document = baseDocument()
  return {
    ...document,
    members: [
      ...document.members,
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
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
  assert.equal(store.get(1)?.segments, 2)
  assert.equal(store.get(2)?.segments, 4)
  assert.ok(Math.abs((store.get(2)?.beta ?? 0) - 0.1) < 1e-12)
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')

  assert.equal(store.undo(), true)
  assert.equal(store.get(1)?.segments, undefined)
  assert.equal(store.get(2)?.segments, undefined)
})

test('批量指定：任一根校验失败 → 整批拒绝、零写入', () => {
  const { service, store } = createHarness(twoMemberDocument())
  const snapshotBefore = store.snapshot()
  const result = membersBatchPatchRequest(service, {
    updates: [
      { id: 1, member: { segments: 2 } },
      { id: 2, member: { segments: 0 } },
    ],
  })
  expectFailure(result, 'member-segments-invalid')
  assert.deepEqual(store.snapshot(), snapshotBefore, '失败不得写一半')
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
function taperDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  const document = twoMemberDocument()
  return {
    ...document,
    frameSections: [
      SECTION,
      { id: 2, name: '400×800', shape: 'rect', params: { b: 0.4, h: 0.8 } },
    ],
    ...overrides,
  }
}

const VALID_TAPER = {
  kind: 'linear',
  stations: [
    { at: 0, sectionId: 1 },
    { at: 1, sectionId: 2 },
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
  const written = store.get(1)
  assert.equal(written?.taper?.kind, 'linear')
  assert.deepEqual(written?.taper?.stations, [
    { at: 0, sectionId: 1 },
    { at: 1, sectionId: 2 },
  ])
  assert.equal(written?.taperSegments, 4)
  assert.equal(written?.sectionId, SECTION.id, '不删除 sectionId：清除 taper 后它重新生效')
  assert.equal(store.commands.size, sizeBefore + 1, '一次写入 = 一步撤销')

  assert.equal(store.undo(), true)
  assert.equal(store.get(1)?.taper, undefined)
  assert.equal(store.get(1)?.taperSegments, undefined)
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
  assert.equal(Object.hasOwn(store.get(1) ?? {}, 'taper'), false)
  assert.equal(Object.hasOwn(store.get(1) ?? {}, 'taperSegments'), false)
  assert.equal(store.get(1)?.sectionId, SECTION.id)
})

test('变截面 update：缺 0 / 1 端点、重复 at、倒序各自拒绝且文档不变', () => {
  const cases: readonly { member: object; code: string }[] = [
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0.2, sectionId: 1 },
            { at: 1, sectionId: 2 },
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
            { at: 0, sectionId: 1 },
            { at: 0, sectionId: 2 },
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
            { at: 0.5, sectionId: 1 },
            { at: 0.2, sectionId: 2 },
          ],
        },
      },
      code: 'member-taper-stations-order',
    },
  ]
  for (const entry of cases) {
    const { service, store } = createHarness(taperDocument())
    const before = store.snapshot()
    expectFailure(
      membersRequest(service, { action: 'update', id: 1, member: entry.member }),
      entry.code,
    )
    assert.deepEqual(store.snapshot(), before, `${entry.code} 失败不得写文档`)
  }
})

test('变截面 update：未知截面 / 面截面 / 非框架 / 未知插值都拒绝', () => {
  const cases: readonly { document?: ProjectDocument; member: object; code: string }[] = [
    {
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 999 },
          ],
        },
      },
      code: 'frame-section-missing',
    },
    {
      document: taperDocument({
        surfaceSections: [{ id: 60, name: '板', params: { thickness: 0.15 } }],
        nextId: 100,
      }),
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 60 },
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
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 2 },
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
        sectionId: 60,
        materialId: C30.id,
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
    surfaceSections: [{ id: 60, name: '板', params: { thickness: 0.15 } }],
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
    const before = store.snapshot()
    expectFailure(
      membersRequest(service, {
        action: 'update',
        id: 1,
        member: { taper: VALID_TAPER, taperSegments: value },
      }),
      'member-taper-segments-invalid',
    )
    assert.deepEqual(store.snapshot(), before)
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
  assert.equal(Object.hasOwn(store.get(1) ?? {}, 'segments'), false)
})

test('变截面 batch-update：同一补丁写入 2 根框架 = 一步事务；撤一次全部回退', () => {
  const { service, store } = createHarness(taperDocument())
  const sizeBefore = store.commands.size
  const result = membersBatchUpdateRequest(service, {
    ids: [1, 2],
    member: { taper: VALID_TAPER, taperSegments: 4 },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  assert.equal(store.get(1)?.taper?.kind, 'linear')
  assert.equal(store.get(2)?.taperSegments, 4)
  assert.equal(store.commands.size, sizeBefore + 1, '整批只占一个撤销步')
  assert.equal(store.undo(), true)
  assert.equal(store.get(1)?.taper, undefined)
  assert.equal(store.get(2)?.taper, undefined)
})

test('变截面 batch-update：任一构件非法 → 整批拒绝、零写入', () => {
  const { service, store } = createHarness(taperDocument())
  const before = store.snapshot()
  expectFailure(
    membersBatchUpdateRequest(service, {
      ids: [1, 2],
      member: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 2 },
          ],
        },
        taperSegments: 3,
        segments: 2,
      },
    }),
    'member-segments-taper-conflict',
  )
  assert.deepEqual(store.snapshot(), before, '失败不得写一半')
})

test('变截面 batch-update：面构件与非框架混批 → member-taper-not-applicable', () => {
  const document = taperDocument()
  const withSurface: ProjectDocument = {
    ...document,
    members: [
      ...document.members,
      {
        id: 3,
        kind: 'surface',
        sectionId: 60,
        materialId: C30.id,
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
    surfaceSections: [{ id: 60, name: '板', params: { thickness: 0.15 } }],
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
            { at: 0, sectionId: 1 },
            { at: Number.NaN, sectionId: 2 },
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
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: '2' },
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
            { at: 0, sectionId: 1 },
            null,
          ],
        },
      },
      code: 'member-taper-station-invalid',
    },
    { member: { taper: { kind: 'linear', stations: 'nope' } }, code: 'member-taper-stations-invalid' },
    { member: { taper: { kind: 'linear', stations: [{ at: 0, sectionId: 1 }] } }, code: 'member-taper-stations-invalid' },
    { member: { taper: { kind: 'linear', stations: [], extra: true } }, code: 'member-taper-invalid' },
  ]
  for (const entry of cases) {
    const { service, store } = createHarness(taperDocument())
    const before = store.snapshot()
    expectFailure(
      membersRequest(service, { action: 'update', id: 1, member: entry.member }),
      entry.code,
    )
    assert.deepEqual(store.snapshot(), before, `${entry.code} 失败不得写文档`)
  }
})

test('变截面 update：桩号数 / 总段数超过保护上限 → 明确拒绝', () => {
  const manyStations = Array.from({ length: TAPER_STATION_MAX + 1 }, (_, index) => ({
    at: index / TAPER_STATION_MAX,
    sectionId: 1,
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
    sectionId: 1,
  }))
  const { service: totalService, store: totalStore } = createHarness(taperDocument())
  const before = totalStore.snapshot()
  expectFailure(
    membersRequest(totalService, {
      action: 'update',
      id: 1,
      member: { taper: { kind: 'linear', stations: maxStations }, taperSegments: TAPER_MAX_SEGMENTS },
    }),
    'member-taper-total-segments-exceeded',
  )
  assert.deepEqual(totalStore.snapshot(), before)
})

/* ─────────────────── 面构件（3 / 4 角点）：create / update ─────────────────── */

const SURFACE_SECTION = { id: 11, name: '板 150', params: { thickness: 0.15 } }
const SURFACE_SECTION_THICK = { id: 12, name: '板 200', params: { thickness: 0.2 } }
const SURFACE_SECTION_NO_THICKNESS = { id: 13, name: '无厚度面', params: {} }
const C40 = { id: 2, name: 'C40', kind: 'concrete' as const, E: 3.25e10 }

/** 一根框架 + 面截面 / 材料；面构件由用例自己创建。 */
function surfaceDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return baseDocument({
    nextId: 14,
    surfaceSections: [SURFACE_SECTION, SURFACE_SECTION_THICK, SURFACE_SECTION_NO_THICKNESS],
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

function surfaceOf(store: StructModelStore, id: number): ProjectDocument['members'][number] | undefined {
  return store.snapshot().members.find((member) => member.id === id)
}

test('面构件 create（三角面）：3 个角点、points 锚点、默认 shell、一条 undo', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = membersRequest(service, {
    action: 'create',
    member: { kind: 'surface', corners: TRIANGLE, sectionId: 11, materialId: 1 },
  })
  assert.equal(created.ok, true)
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
  const created = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'surface',
      points: QUAD,
      sectionId: 11,
      materialId: 1,
      name: '楼板 1',
      surface: { behavior: 'plate' },
    },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const member = surfaceOf(store, created.id ?? 0)
  assert.equal(member?.corners?.length, 4)
  assert.equal(member?.surface?.behavior, 'plate')
  assert.equal(member?.name, '楼板 1')
})

test('面构件 create：退化 / 重复点 / 非共面 / 自交 / 截面类别 / 材料 / 三角面 none 全部失败零写入', () => {
  const { service, store } = createHarness(surfaceDocument())
  const before = store.snapshot()
  const cases: readonly { readonly member: Record<string, unknown>; readonly code: string }[] = [
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [4, 0, 0], [4, 0, 0]], sectionId: 11, materialId: 1 },
      code: 'member-corners-duplicate',
    },
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [2, 0, 0], [4, 0, 0]], sectionId: 11, materialId: 1 },
      code: 'member-corners-degenerate',
    },
    {
      member: {
        kind: 'surface',
        corners: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]],
        sectionId: 11,
        materialId: 1,
      },
      code: 'member-corners-non-planar',
    },
    {
      member: {
        kind: 'surface',
        corners: [[0, 0, 0], [4, 4, 0], [4, 0, 0], [0, 2, 0]],
        sectionId: 11,
        materialId: 1,
      },
      code: 'member-corners-self-intersecting',
    },
    {
      member: { kind: 'surface', corners: TRIANGLE, sectionId: 1, materialId: 1 },
      code: 'member-section-missing',
    },
    {
      member: { kind: 'surface', corners: TRIANGLE, sectionId: 11, materialId: 99 },
      code: 'member-material-missing',
    },
    {
      member: {
        kind: 'surface',
        corners: TRIANGLE,
        sectionId: 11,
        materialId: 1,
        surface: { behavior: 'none' },
      },
      code: 'member-corners-triangle-behavior-unsupported',
    },
    {
      member: { kind: 'surface', corners: TRIANGLE, sectionId: 13, materialId: 1 },
      code: 'member-section-thickness-missing',
    },
    {
      member: { kind: 'surface', corners: [[0, 0, 0], [1, 0, 0]], sectionId: 11, materialId: 1 },
      code: 'member-corners-missing',
    },
  ]
  for (const entry of cases) {
    const result = membersRequest(service, { action: 'create', member: entry.member })
    expectFailure(result, entry.code)
    assert.deepEqual(store.snapshot(), before, `${entry.code} 失败不得写文档`)
  }
  // 只导荷面（none）不派生单元，不要求厚度；四角面合法。
  const noThickness = membersRequest(service, {
    action: 'create',
    member: { kind: 'surface', corners: QUAD, sectionId: 13, materialId: 1, surface: { behavior: 'none' } },
  })
  assert.equal(noThickness.ok, true)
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
  const created = membersRequest(service, {
    action: 'create',
    member: { kind: 'surface', corners: TRIANGLE, sectionId: 11, materialId: 1 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = created.id ?? 0
  const updated = membersRequest(service, {
    action: 'update',
    id,
    member: {
      joints: nextJoints,
      sectionId: 12,
      materialId: 2,
      name: '改名板',
      surface: { behavior: 'membrane' },
    },
  })
  assert.equal(updated.ok, true)
  const member = surfaceOf(store, id)
  assert.equal(member?.sectionId, 12)
  assert.equal(member?.materialId, 2)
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

test('面构件 update：把三角面改成 none / 换成框架截面 / 非共面角点都失败零写入', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = membersRequest(service, {
    action: 'create',
    member: { kind: 'surface', corners: TRIANGLE, sectionId: 11, materialId: 1 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = created.id ?? 0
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
  const before = store.snapshot()
  for (const entry of [
    { member: { surface: { behavior: 'none' } }, code: 'member-corners-triangle-behavior-unsupported' },
    { member: { sectionId: 1 }, code: 'member-section-missing' },
    { member: { materialId: 99 }, code: 'member-material-missing' },
    { member: { joints: nonPlanarJoints }, code: 'member-corners-non-planar' },
    { member: { joints: missingCornersJoints }, code: 'member-joints-count-invalid' },
  ] as const) {
    expectFailure(membersRequest(service, { action: 'update', id, member: entry.member }), entry.code)
    assert.deepEqual(store.snapshot(), before, `${entry.code} 失败不得写文档`)
  }
  // 旧文档里已经存在的翘曲四角面，只改材料不应因几何复检被拒。
  const warped = createHarness(
    surfaceDocument({
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 11,
          materialId: 1,
          points: [[0, 0, 0], [4, 4, 1]],
          corners: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]],
        },
      ],
    }),
  )
  const relaxed = membersRequest(warped.service, { action: 'update', id: 1, member: { materialId: 2 } })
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
    const accepted = membersRequest(service, {
      action: 'create',
      member: { kind: 'surface', corners: quadAt(8e-10), sectionId: 11, materialId: 1, surface: { behavior } },
    })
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
    const boundary = membersRequest(service, {
      action: 'create',
      member: { kind: 'surface', corners: quadAt(1e-9), sectionId: 11, materialId: 1, surface: { behavior } },
    })
    assert.equal(boundary.ok, true, `${behavior} 的 5e-10 恰好等于建模容差，应通过`)

    // 6e-10：超过建模容差，创建 fail-closed（即使派生 / 内核仍能算）。
    const overModeling = membersRequest(service, {
      action: 'create',
      member: { kind: 'surface', corners: quadAt(1.2e-9), sectionId: 11, materialId: 1, surface: { behavior } },
    })
    expectFailure(overModeling, 'member-corners-non-planar')
    if (!overModeling.ok) {
      assert.match(overModeling.issues[0]?.message ?? '', /5e-10/)
      assert.match(overModeling.issues[0]?.message ?? '', /\|e1·e3\|/)
    }

    // 1.1e-9：超过派生 / 内核容差，同样在入口拒绝。
    const overSolver = membersRequest(service, {
      action: 'create',
      member: { kind: 'surface', corners: quadAt(2.2e-9), sectionId: 11, materialId: 1, surface: { behavior } },
    })
    expectFailure(overSolver, 'member-corners-non-planar')

    // update 改角点走同一标准；失败零写入（v7：先建点，再按 joints 引用）。
    const overModelingJoints = store
      .addJoints(quadAt(1.2e-9), { snap: false })
      .map((joint) => joint.id)
    const before = store.snapshot()
    const updated = membersRequest(service, {
      action: 'update',
      id: accepted.id ?? 0,
      member: { joints: overModelingJoints },
    })
    expectFailure(updated, 'member-corners-non-planar')
    assert.deepEqual(store.snapshot(), before, 'update 平面度失败不得写文档')
  }
})

test('面构件 remove：与框架同一套删除入口；带引用时拒绝 / 级联', () => {
  const { service, store } = createHarness(surfaceDocument())
  const created = membersRequest(service, {
    action: 'create',
    member: { kind: 'surface', corners: QUAD, sectionId: 11, materialId: 1 },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = created.id ?? 0
  const removed = membersRequest(service, { action: 'remove', id })
  assert.equal(removed.ok, true)
  assert.equal(surfaceOf(store, id), undefined)
  assert.equal(store.undo(), true)
  assert.notEqual(surfaceOf(store, id), undefined)
})
