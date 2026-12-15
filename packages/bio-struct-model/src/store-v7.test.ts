/**
 * v7 文档仓库（joints 一等实体）的编辑原语：迁移、结点身份、内部连接点、批量原语。
 *
 * 这些用例锁的是"v7 成为唯一文档表示"之后**用户能看见的后果**，而不是实现细节：
 *
 *  1. 打开 v6 文档：迁移到 v7 之后 `documentV8()` 是 v7 形状（构件只存 joints、
 *     支座只存 joint、编组只存 jointIds），且不污染输入文档；
 *  2. 画一根新构件：端点按 1 µm 容差**吸附**到已有 joint，没命中才新建；
 *     删掉构件**不回收** joint（它变成无引用的孤立结点），撤销一次全部回来；
 *  3. `joinJoints` / `splitJoint` / `removeJoint`：joint 身份操作必须一步撤销、
 *     引用全部重映射、有引用时拒绝并列出引用方；
 *  4. `interiorJoints`（T 形连接）：落在直线上才能加、按 t 排序、几何变更后
 *     偏离直线**整体拒绝**（不能把 T 形连接悄悄抹掉）；
 *  5. 批量原语在 v7 下仍然是"一次派生、一步撤销"；
 *  6. 10 万构件文档的迁移只做一次，`documentV8()` 在同一代际返回同一份文档。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  CoordinateMemberV8,
  FrameSection,
  Joint,
  LocalAxes,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { addMemberFromCoords, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)

const C30: StructMaterial = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

const ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

function frame(id: number, points: readonly [readonly [number, number, number], readonly [number, number, number]]): CoordinateMemberV8 {
  return { id, kind: 'frame', sectionId: SECTION.id, points }
}

/** 一个最小的可派生 v6 坐标形状文档：一根梁 (0,0,0)–(6,0,0)。 */
function baseDocumentV6(overrides: Partial<TestDocument> = {}): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: 'v7 仓库',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    members: [frame(1, [[0, 0, 0], [6, 0, 0]])],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
    ...overrides,
  }
}

/** 最小 v7 文档（构造核心把坐标落成 joints）。 */
function baseDocument(overrides: Partial<TestDocument> = {}): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6(overrides)).document
}

/** 两根梁 + 支座 + 结点荷载 + 编组 + 刚性连接：用来验 node 引用重映射。 */
function furnishedDocument(): ProjectDocumentV8 {
  return baseDocument({
    nextId: 20,
    members: [frame(1, [[0, 0, 0], [3, 0, 0]]), frame(2, [[3.5, 0, 0], [6, 0, 0]])],
    groups: [
      {
        id: 10,
        kind: 'point',
        name: '锚点组',
        membership: 'explicit',
        nodeRefs: [[3.5, 0, 0]],
        attributes: {},
      },
    ],
    supports: [
      { id: 6, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
    ],
    patterns: [
      {
        id: 7,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 2, end: 'i', direction: 'gravity', q: 1000 }],
      },
    ],
    rigidLinks: [{ id: 8, positions: [[3.5, 0, 0], [6, 0, 0]], dofs: 7 }],
  })
}

function jointId(store: StructModelStore, point: readonly [number, number, number]): number {
  const joint = store.jointAt(point as unknown as Point3)
  assert.ok(joint, `坐标 ${point.join(',')} 上应有一个 joint`)
  return joint.id
}

/** v7 没有 `isolatedNodes` 字段：没有任何引用的 joint 就是孤立结点。 */
function isolatedJoints(store: StructModelStore): readonly Joint[] {
  return store.joints().filter((joint) => store.jointReferences(joint.id).length === 0)
}

function isolatedJointCoords(store: StructModelStore): readonly Point3[] {
  return isolatedJoints(store).map((joint) => joint.coords)
}

/** 构件端点坐标（`member.joints` → `joints[].coords`）。 */
function coordsOfMember(store: StructModelStore, memberId: number): readonly Point3[] {
  const joints = store.memberJoints(memberId)
  assert.ok(joints, `未知构件: ${memberId}`)
  return joints.map((id) => {
    const joint = store.getJoint(id)
    assert.ok(joint, `构件 ${memberId} 引用了不存在的 joint ${id}`)
    return joint.coords
  })
}

/** 绕全局 z 轴转 90° 的右手单位基（精确 0 / ±1）。 */
const CSYS_90: LocalAxes = { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] }
/** 绕全局 z 轴转 180° 的右手单位基（与 {@link CSYS_90} 不同）。 */
const CSYS_180: LocalAxes = { x: [-1, 0, 0], y: [0, -1, 0], z: [0, 0, 1] }

/** 两根梁在 (3,0,0) **共享**一个 joint（同一个坐标）。 */
function sharedJointDocument(): ProjectDocumentV8 {
  return baseDocument({
    nextId: 3,
    members: [frame(1, [[0, 0, 0], [3, 0, 0]]), frame(2, [[3, 0, 0], [6, 0, 0]])],
  })
}

/* ───────────────────── 2. 画构件：端点吸附 / 新建 joint；删构件保留 joint ───────────────────── */

test('v7：画新构件时端点吸附已有 joint、未命中才新建；构件只存 joint 引用', () => {
  const store = StructModelStore.from(baseDocument())
  const startJoint = jointId(store, [0, 0, 0])
  const endJoint = jointId(store, [6, 0, 0])
  const jointsBefore = store.joints().length

  // 坐标夹具仍按"点"描述几何，但写入走 v7：`addJoints` 吸附已有 joint，
  // 再由 `addMemberV8` 存引用（不是 v6 的 points 入口）。
  const memberId = addMemberFromCoords(store, {
    kind: 'frame',
    sectionId: SECTION.id,
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })

  assert.equal(store.joints().length, jointsBefore + 1, '起点吸附、终点新建 → 只多一个 joint')
  const memberJoints = store.memberJoints(memberId)
  assert.ok(memberJoints)
  assert.equal(memberJoints[0], startJoint, '起点必须吸附到已有 joint（id 不变）')
  const createdJoint = jointId(store, [0, 3, 0])
  assert.equal(memberJoints[1], createdJoint)
  assert.notEqual(createdJoint, endJoint)

  assert.deepEqual(
    coordsOfMember(store, memberId),
    [
      [0, 0, 0],
      [0, 3, 0],
    ],
    'v7 构件按 joint 引用读回原有坐标',
  )
  assert.equal(store.derive().model.nodes.length, 3, '三结点：0 / 6 / (0,3,0)')
})

test('v7：删除构件不回收 joint——它变成无引用的孤立结点，撤销一次全部回来', () => {
  const store = StructModelStore.from(baseDocument())
  const jointsBefore = store.joints().map((joint) => joint.id).sort((left, right) => left - right)
  const memberId = addMemberFromCoords(store, {
    kind: 'frame',
    sectionId: SECTION.id,
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })
  const jointCount = store.joints().length

  store.removeMember(memberId)

  assert.equal(store.joints().length, jointCount, '删除构件后 joint 数量不变（身份不回收）')
  assert.deepEqual(
    isolatedJointCoords(store),
    [[0, 3, 0]],
    '没有构件引用的 joint 就是孤立结点',
  )
  assert.equal(store.getJoint(jointId(store, [0, 0, 0]))?.id, jointId(store, [0, 0, 0]))
  assert.equal(store.derive().model.nodes.length, 2, '孤立结点不进派生 IR')

  assert.equal(store.undo(), true)
  assert.deepEqual(isolatedJoints(store), [], '撤销后没有多余的孤立结点')
  assert.equal(store.documentV8().members.length, 2)
  assert.equal(store.joints().length, jointCount)
  assert.notDeepEqual(
    store.joints().map((joint) => joint.id).sort((left, right) => left - right),
    jointsBefore,
    '新建构件确实新增了 joint（上一条断言不是空转）',
  )
})

/* ───────────────────────────── 3. joinJoints：重映射 + 撤回 ───────────────────────────── */

test('v7：joinJoints 重映射构件端点 / 支座 / 荷载 / 编组 / 刚性连接，可一步撤销', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = store.documentV8()
  const keep = jointId(store, [3, 0, 0])
  const drop = jointId(store, [3.5, 0, 0])
  const tail = jointId(store, [6, 0, 0])
  const stepsBefore = store.commands.size

  store.joinJoints(keep, drop)

  assert.equal(store.getJoint(drop), undefined, 'source joint 已删除')
  assert.deepEqual(store.memberJoints(2), [keep, tail], '构件 2 的 i 端重映射到 target')
  assert.deepEqual(store.memberJoints(1), [1, keep], '构件 1 的 j 端不受影响')

  const sites = store.jointReferences(keep)
  assert.deepEqual(
    sites.map((site) => site.kind).sort(),
    ['group', 'load', 'member-endpoint', 'member-endpoint', 'rigid-link'],
    '合并后的 joint 被五处引用：两根构件端点 + 荷载 + 编组 + 刚性连接（支座不是引用）',
  )

  const after = store.documentV8()
  // joint 合并后引用一律指向 target（keep）：构件 2 的 i 端跟着 joint 移到 (3,0,0)。
  assert.deepEqual(
    after.members.map((member) => [member.id, member.joints]),
    [
      [1, [1, keep]],
      [2, [keep, tail]],
    ],
    '构件 2 的 i 端重映射到 keep',
  )
  assert.deepEqual(after.groups[0]?.jointIds, [keep], '编组节点成员跟着重映射')
  assert.equal(after.rigidLinks?.[0]?.master, keep, '刚性连接 master 跟着重映射')
  assert.equal(after.rigidLinks?.[0]?.slave, tail, '刚性连接 slave 跟着重映射')
  // 支座是结点属性：target 没有、source 有 → 继承（ADR-0057 §6）。
  assert.deepEqual(
    store.getJoint(keep)?.support,
    { preset: 'pinned' },
    'source 的支座被 target 继承',
  )
  assert.deepEqual(after.patterns[0]?.loads[0], {
    kind: 'nodal',
    joint: keep,
    direction: 'gravity',
    q: 1000,
  })

  assert.equal(store.commands.size, stepsBefore + 1, '合并 = 一步撤销')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), before, '撤销把 v7 文档逐字段恢复（joint id 也回来）')
  assert.deepEqual(store.joints().map((joint) => joint.id), [1, 2, 3, 4])
})

test('v7：joinJoints 会造零长度构件 / 重复 joint / 自连刚性连接时整批拒绝', () => {
  const store = StructModelStore.from(sharedJointDocument())
  const before = store.documentV8()
  const stepsBefore = store.commands.size
  const first = jointId(store, [0, 0, 0])
  const shared = jointId(store, [3, 0, 0])

  // 把构件 1 的 i 端并入它的 j 端 → 构件 1 变成零长度。
  assert.throws(
    () => store.joinJoints(shared, first),
    (error: unknown) =>
      error instanceof Error &&
      /被拒绝/.test(error.message) &&
      /member-joint-duplicate|member-degenerate/.test(error.message),
    '合并不合法时必须整批拒绝并说明原因',
  )
  assert.deepEqual(store.documentV8(), before, '拒绝时不改文档')
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')
})

test('v7：joinJoints 的 support / csys 合并三条规则（继承 / 都相同 / 冲突拒绝）', () => {
  // 1) target 没有 → 继承 source 的属性。
  const inherit = StructModelStore.from(baseDocument())
  const keepInherit = jointId(inherit, [0, 0, 0])
  const sourceInherit = inherit.addJoint([0, 3, 0])
  inherit.setJointSupport(sourceInherit, { preset: 'pinned' })
  inherit.setJointCsys(sourceInherit, CSYS_90)
  inherit.joinJoints(keepInherit, sourceInherit)
  assert.deepEqual(inherit.getJoint(keepInherit)?.support, { preset: 'pinned' })
  assert.deepEqual(inherit.getJoint(keepInherit)?.csys, CSYS_90)

  // 2) 两者都有且**逐字段相同** → 视为同一个，合并成功、保留 target 的身份。
  const equal = StructModelStore.from(baseDocument())
  const keepEqual = jointId(equal, [0, 0, 0])
  const sourceEqual = equal.addJoint([0, 3, 0])
  for (const id of [keepEqual, sourceEqual]) {
    equal.setJointSupport(id, { preset: 'pinned' })
    equal.setJointCsys(id, CSYS_90)
  }
  equal.joinJoints(keepEqual, sourceEqual)
  assert.equal(equal.getJoint(sourceEqual), undefined)
  assert.deepEqual(equal.getJoint(keepEqual)?.support, { preset: 'pinned' })
  assert.deepEqual(equal.getJoint(keepEqual)?.csys, CSYS_90)

  // 3) 两者都有且不同 → 整批拒绝（合并不替用户在两条约束里做选择）。
  const supportConflict = StructModelStore.from(baseDocument())
  const keepConflict = jointId(supportConflict, [0, 0, 0])
  const sourceConflict = supportConflict.addJoint([0, 3, 0])
  supportConflict.setJointSupport(keepConflict, { preset: 'pinned' })
  supportConflict.setJointSupport(sourceConflict, { preset: 'fixed' })
  const beforeConflict = supportConflict.documentV8()
  const stepsConflict = supportConflict.commands.size
  assert.throws(
    () => supportConflict.joinJoints(keepConflict, sourceConflict),
    (error: unknown) =>
      error instanceof Error &&
      /会丢掉一个支座/.test(error.message) &&
      /被拒绝/.test(error.message),
  )
  assert.deepEqual(supportConflict.documentV8(), beforeConflict, '拒绝时不改文档')
  assert.equal(supportConflict.commands.size, stepsConflict, '拒绝时不占撤销步')

  const csysConflict = StructModelStore.from(baseDocument())
  const keepCsys = jointId(csysConflict, [0, 0, 0])
  const sourceCsys = csysConflict.addJoint([0, 3, 0])
  csysConflict.setJointCsys(keepCsys, CSYS_90)
  csysConflict.setJointCsys(sourceCsys, CSYS_180)
  assert.throws(
    () => csysConflict.joinJoints(keepCsys, sourceCsys),
    /局部坐标系 csys/,
  )
  assert.equal(csysConflict.getJoint(sourceCsys)?.id, sourceCsys, '拒绝后 source 仍在')
})

test('v7：splitJoint 的新结点不继承 csys（只继承"没有"），原结点保留', () => {
  const store = StructModelStore.from(sharedJointDocument())
  const shared = jointId(store, [3, 0, 0])
  store.setJointCsys(shared, CSYS_90)

  const { created, notes } = store.splitJoint(shared)
  const second = created[0]
  assert.ok(second !== undefined)
  assert.deepEqual(store.getJoint(shared)?.csys, CSYS_90, '原结点保留局部坐标系')
  assert.equal(store.getJoint(second)?.csys, undefined, '新结点不继承 csys')
  assert.match(notes.join('\n'), /局部坐标系/)
})

/* ───────────────────────────── 4. removeJoint：引用守卫 ───────────────────────────── */

test('v7：removeJoint 有引用时拒绝并列出全部引用方，文档不变', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = store.documentV8()
  const stepsBefore = store.commands.size
  const target = jointId(store, [3.5, 0, 0])

  assert.throws(
    () => store.removeJoint(target),
    (error: unknown) =>
      error instanceof Error &&
      /结点 3/.test(error.message) &&
      /构件 2 的 i 端点/.test(error.message) &&
      !/支座/.test(error.message) &&
      /荷载样式「恒载」的 loads\[0\]/.test(error.message) &&
      /编组 10/.test(error.message) &&
      /刚性连接 8/.test(error.message),
    '错误必须点名全部引用方（用户才知道先改哪一条）',
  )
  assert.deepEqual(store.documentV8(), before, '拒绝时文档零改动')
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')
})

test('v7：没有引用的 joint 可以删除，且可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const created = store.addJoint([0, 3, 0])
  assert.deepEqual(isolatedJointCoords(store), [[0, 3, 0]])

  store.removeJoint(created)
  assert.equal(store.getJoint(created), undefined)
  assert.deepEqual(isolatedJoints(store), [])

  assert.equal(store.undo(), true)
  assert.ok(store.getJoint(created), '撤销把结点与 id 一起恢复')
  assert.deepEqual(isolatedJointCoords(store), [[0, 3, 0]])
})

/* ───────────────────────────── 5. splitJoint：断开共享结点 ───────────────────────────── */

test('v7：splitJoint 把共享 joint 拆成每构件一个（坐标不变、身份分开）', () => {
  const store = StructModelStore.from(sharedJointDocument())
  const shared = jointId(store, [3, 0, 0])
  const stepsBefore = store.commands.size

  const { created } = store.splitJoint(shared)
  assert.equal(created.length, 1, '两个引用点 → 新建一个 joint，第一个保留原 id')
  const second = created[0]
  assert.ok(second)
  assert.deepEqual(store.memberJoints(1), [1, shared], '第一个引用点保留原 joint')
  assert.deepEqual(store.memberJoints(2), [second, jointId(store, [6, 0, 0])])
  assert.deepEqual(store.getJoint(shared)?.coords, [3, 0, 0])
  assert.deepEqual(store.getJoint(second)?.coords, [3, 0, 0], '拆开只改身份，不改坐标')
  assert.notEqual(shared, second)

  // 拆分只改身份、不改坐标：几何不变，但 v7 的派生按 joint 身份发结点，
  // 同坐标的两个 joint 是两个结点（这正是拆分的分析意义）。
  assert.deepEqual(coordsOfMember(store, 1), [[0, 0, 0], [3, 0, 0]])
  assert.deepEqual(coordsOfMember(store, 2), [[3, 0, 0], [6, 0, 0]])
  assert.equal(store.derive().model.nodes.length, 4, '拆分后同坐标的两个 joint 各是一个结点')
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(second), undefined, '撤销删掉拆出来的 joint')
  assert.deepEqual(store.memberJoints(2), [shared, jointId(store, [6, 0, 0])])
})

test('v7：拆分出来的 joint 在后续非几何编辑中保持独立（不被按坐标合并回去）', () => {
  const store = StructModelStore.from(
    baseDocument({
      nextId: 20,
      members: [frame(1, [[0, 0, 0], [3, 0, 0]]), frame(2, [[3, 0, 0], [6, 0, 0]])],
      supports: [
        { id: 6, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
      ],
      patterns: [
        {
          id: 7,
          name: '恒载',
          kind: 'dead',
          loads: [{ kind: 'nodal', member: 2, end: 'i', direction: 'gravity', q: 1000 }],
        },
      ],
      groups: [
        {
          id: 10,
          kind: 'point',
          name: '锚点组',
          membership: 'explicit',
          nodeRefs: [[3, 0, 0]],
          attributes: {},
        },
      ],
    }),
  )
  const shared = jointId(store, [3, 0, 0])
  // 迁移后支座是 shared joint 的属性（v6 的 member 2 i 端 → joint id）。
  assert.deepEqual(store.getJoint(shared)?.support, { preset: 'pinned' })

  const { created, notes } = store.splitJoint(shared)
  const [second] = created
  assert.ok(second)
  assert.notEqual(shared, second)
  // 支座 / 荷载 / 编组按"第一个引用点保留原 joint"留在 shared 上；
  // 新结点**不继承**支座 / csys（凭空多一个支座是错的），并在 notes 里写明。
  assert.deepEqual(store.getJoint(shared)?.support, { preset: 'pinned' })
  assert.equal(store.getJoint(second)?.support, undefined, '新结点不继承支座')
  assert.match(notes.join('\n'), /不继承支座/)
  assert.ok(store.jointReferences(shared).some((site) => site.kind === 'load'))
  assert.ok(store.jointReferences(shared).some((site) => site.kind === 'group'))

  // 不动物理的编辑（只改 beta）走 v7 patch：拆分身份不能被合并回去。
  store.updateMemberPatchesV8([{ id: 1, patch: { beta: 0.1 } }])
  assert.deepEqual(store.memberJoints(1), [jointId(store, [0, 0, 0]), shared])
  assert.deepEqual(store.memberJoints(2), [second, jointId(store, [6, 0, 0])])
  assert.deepEqual(store.joints().filter((joint) => joint.coords[0] === 3).length, 2, '同坐标仍是两个 joint')

  // 只动构件 2 的 i 端：构件 1 的 j 端不受影响（这就是拆分的意义）。
  store.updateJoint(second, [4, 0, 0])
  const document = store.documentV8()
  assert.deepEqual(coordsOfMember(store, 1), [[0, 0, 0], [3, 0, 0]])
  assert.deepEqual(coordsOfMember(store, 2), [[4, 0, 0], [6, 0, 0]])
  assert.deepEqual(
    store.getJoint(shared)?.support,
    { preset: 'pinned' },
    '支座仍在未移动的原 joint 上',
  )
  assert.deepEqual(document.patterns[0]?.loads[0], {
    kind: 'nodal',
    joint: shared,
    direction: 'gravity',
    q: 1000,
  })
})

test('v7：只有一个引用点（或没有）的 joint 拆分是空操作，不占撤销步', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size
  const solo = jointId(store, [0, 0, 0])
  assert.deepEqual(store.splitJoint(solo).created, [])
  assert.equal(store.commands.size, stepsBefore)
})

/* ─────────────────────── 6. interiorJoints：T 形 / 中段交点 ─────────────────────── */

test('v7：addInteriorJoint 只接受直线段上的内部点，并按 t 升序保存', () => {
  const store = StructModelStore.from(baseDocument())
  const near = store.addJoint([1.5, 0, 0])
  const far = store.addJoint([4.5, 0, 0])

  // 逆序登记：保存顺序必须按沿杆 t 排，而不是按调用顺序。
  store.addInteriorJoint(1, far)
  store.addInteriorJoint(1, near)
  assert.deepEqual(store.memberInteriorJoints(1), [near, far])

  // 构件本身不拆：仍是一根构件、两个端点 joint。
  assert.deepEqual(store.memberJoints(1), [jointId(store, [0, 0, 0]), jointId(store, [6, 0, 0])])
  assert.equal(store.documentV8().members.length, 1)
  // 内部连接点只记在构件 `interiorJoints` 上，结点本身仍在 v7 文档里。
  assert.ok(store.getJoint(near))
  assert.ok(store.getJoint(far))

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberInteriorJoints(1), [far])
  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberInteriorJoints(1), [])
})

test('v7：偏离直线 / 落在端点 / 重复登记的内部连接点被拒绝（文档与撤销栈不变）', () => {
  const store = StructModelStore.from(baseDocument())
  const offLine = store.addJoint([1.5, 1, 0])
  const atEnd = jointId(store, [0, 0, 0])
  const stepsBefore = store.commands.size

  assert.throws(
    () => store.addInteriorJoint(1, offLine),
    /不在构件 1 的直线段上/,
    '偏离直线必须拒绝，消息给出距离与容差',
  )
  assert.throws(
    () => store.addInteriorJoint(1, atEnd),
    /已经是构件 1 的端点/,
  )
  const onLine = store.addJoint([1.5, 0, 0])
  store.addInteriorJoint(1, onLine)
  const stepsAfterAdd = store.commands.size
  assert.throws(() => store.addInteriorJoint(1, onLine), /已经是构件 1 的内部连接点/)
  assert.equal(store.commands.size, stepsAfterAdd, '重复登记不占撤销步')
  assert.deepEqual(store.memberInteriorJoints(1), [onLine])
  assert.ok(stepsAfterAdd >= stepsBefore + 2, '两个 addJoint + 一次登记都进了撤销栈')
})

test('v7：几何变更让内部连接点偏离直线 → 整体拒绝；不动的编辑保留它', () => {
  const store = StructModelStore.from(baseDocument())
  const joint = store.addJoint([3, 0, 0])
  store.addInteriorJoint(1, joint)
  const before = store.documentV8()
  const stepsBefore = store.commands.size

  const endJoint = jointId(store, [6, 0, 0])
  // 移动构件端点 joint 就是改几何：必须复检内部连接点仍在直线上。
  assert.throws(
    () => store.updateJoint(endJoint, [6, 1, 0]),
    (error: unknown) =>
      error instanceof Error &&
      /内部连接点/.test(error.message) &&
      /member-interior-joint-not-on-member/.test(error.message),
    '几何变更必须复检内部点仍在线上（可操作错误）',
  )
  assert.deepEqual(store.documentV8(), before, '拒绝时文档不变（整体回滚）')
  assert.deepEqual(store.memberInteriorJoints(1), [joint])
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')

  // 几何没动、只改属性的编辑：内部连接点必须保留。
  store.updateMemberV8(1, { beta: 0.1 }, 'patch')
  assert.deepEqual(store.memberInteriorJoints(1), [joint], '非几何编辑不得丢内部连接点')
  assert.equal(store.documentV8().members[0]?.beta, 0.1)
})

test('v7：removeInteriorJoint 断开 T 形连接；无其它引用时 joint 一起删除，可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const joint = store.addJoint([3, 0, 0])
  store.addInteriorJoint(1, joint)

  store.removeInteriorJoint(1, joint)
  assert.deepEqual(store.memberInteriorJoints(1), [])
  assert.equal(store.getJoint(joint), undefined, '内部连接点断开后没有引用 → 结点删除')
  assert.deepEqual(isolatedJoints(store), [])

  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberInteriorJoints(1), [joint])
  assert.ok(store.getJoint(joint), '撤销把 T 形连接整条恢复')
})

/* ───────────────────── 7. 批量原语：一次派生、一步撤销 ───────────────────── */

/** 统计 `derive()` 调用次数（批量原语"一次派生"的计数断言）。 */
function countDerivations(store: StructModelStore): { count: number } {
  const stats = { count: 0 }
  const original = store.derive.bind(store)
  store.derive = (() => {
    stats.count += 1
    return original()
  }) as typeof store.derive
  return stats
}

function manyMembersDocument(count: number): ProjectDocumentV8 {
  const members: CoordinateMemberV8[] = []
  for (let index = 0; index < count; index += 1) {
    members.push(frame(index + 1, [[index, 0, 0], [index, 3, 0]]))
  }
  return baseDocument({ nextId: count + 1, members })
}

test('v7：removeMembers 批量删除在 v7 下仍是"一次派生、一步撤销"', () => {
  const store = StructModelStore.from(manyMembersDocument(20))
  const derivations = countDerivations(store)
  const ids = [1, 2, 3, 4, 5]
  const before = store.documentV8()
  const jointsBefore = store.joints().length
  const stepsBefore = store.commands.size

  store.removeMembers(ids)

  assert.equal(store.commands.size, stepsBefore + 1, '五根构件 = 一条命令')
  assert.equal(derivations.count, 1, '写入只派生一次')
  assert.equal(store.documentV8().members.length, 15)
  assert.equal(
    store.joints().length,
    jointsBefore,
    '批量删除同样不回收 joint（被删构件引用过的坐标保留为孤立结点）',
  )
  assert.deepEqual(
    isolatedJointCoords(store),
    [[0, 0, 0], [0, 3, 0], [1, 0, 0], [1, 3, 0], [2, 0, 0], [2, 3, 0], [3, 0, 0], [3, 3, 0], [4, 0, 0], [4, 3, 0]],
    '五根构件各两个端点 → 十个无引用的孤立结点（按文档顺序）',
  )

  derivations.count = 0
  assert.equal(store.undo(), true)
  assert.equal(derivations.count, 1, '撤销也只派生一次')
  assert.deepEqual(store.documentV8(), before, '一次撤销逐字段回到删除前')
})

test('v7：updateMemberPatchesV8 批量补丁在 v7 下仍是"一次派生、一步撤销"', () => {
  const store = StructModelStore.from(manyMembersDocument(20))
  const derivations = countDerivations(store)
  const stepsBefore = store.commands.size

  store.updateMemberPatchesV8(
    Array.from({ length: 10 }, (_, index) => ({ id: index + 1, patch: { beta: 0.2 } })),
  )

  assert.equal(store.commands.size, stepsBefore + 1, '十个补丁 = 一条命令')
  assert.equal(derivations.count, 1, '写入只派生一次')
  for (let id = 1; id <= 10; id += 1) {
    assert.equal(store.memberV8(id)?.beta, 0.2)
  }
  assert.equal(store.memberV8(11)?.beta, undefined, '没列出的构件不动')

  derivations.count = 0
  assert.equal(store.undo(), true)
  assert.equal(derivations.count, 1, '撤销也只派生一次')
  assert.equal(store.memberV8(1)?.beta, undefined)
})

/* ───────────────────── 8. 10 万构件：documentV8() 同一代际稳定 ───────────────────── */

test('v7：10 万构件构造一次；documentV8() 同一代际是同一份文档，编辑后换代', () => {
  const count = 100_000
  const members: CoordinateMemberV8[] = []
  for (let index = 0; index < count; index += 1) {
    members.push(frame(index + 1, [[index, 0, 0], [index, 3, 0]]))
  }
  const started = performance.now()
  const document = documentV8FromCoordinates(baseDocumentV6({ nextId: count + 1, members })).document
  const constructMs = performance.now() - started
  assert.equal(document.members.length, count)
  assert.equal(document.joints.length, count * 2, '每根构件两个独立端点 joint')

  const store = StructModelStore.from(document)
  const first = store.documentV8()
  const readStart = performance.now()
  const second = store.documentV8()
  const readMs = performance.now() - readStart

  assert.equal(
    first,
    second,
    `同一代际的 documentV8() 必须返回同一份 v7 文档（不逐次重算 / 重新分配）；` +
      `构造 ${constructMs.toFixed(0)} ms，二次读取 ${readMs.toFixed(3)} ms`,
  )
  assert.equal(first.members.length, count)

  // joint 操作只改 v7 文档：新文档换代，但没被触及的构件数组保持同一份。
  store.addJoint([-1, 0, 0])
  const afterEdit = store.documentV8()
  assert.notEqual(afterEdit, first, '文档变了 → 换代')
  assert.equal(afterEdit.members, first.members, '新增孤立 joint 不重排构件数组')
  assert.equal(afterEdit.members.length, count)
  assert.equal(store.documentV8(), afterEdit, '新代际同样稳定')

  store.removeMember(1)
  const afterRemove = store.documentV8()
  assert.equal(afterRemove, store.documentV8())
  assert.equal(afterRemove.members.length, count - 1)
})
