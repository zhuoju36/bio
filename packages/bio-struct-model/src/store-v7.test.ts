/**
 * Phase 2：文档仓库内部表示切到 **v7**（joints 一等实体），对外仍是 v6 视图。
 *
 * 这些用例锁的是"切换内部表示"之后**用户能看见的后果**，而不是实现细节：
 *
 *  1. 打开 v6 文档：迁移到 v7 之后 `snapshot()` 必须逐字段还是原来那份 v6 文档
 *     （既有消费者 / 派生层 / 客户端不需要任何改动）；
 *  2. 画一根新构件：端点按 1 µm 容差**吸附**到已有 joint，没命中才新建；
 *     删掉构件**不回收** joint（它变成孤立结点），撤销一次全部回来；
 *  3. `joinJoints` / `splitJoint` / `removeJoint`：joint 身份操作必须一步撤销、
 *     引用全部重映射、有引用时拒绝并列出引用方；
 *  4. `interiorJoints`（T 形连接）：落在直线上才能加、按 t 排序、几何变更后
 *     偏离直线**整体拒绝**（不能把 T 形连接悄悄抹掉）；
 *  5. 批量原语在 v7 下仍然是"一次派生、一步撤销"；
 *  6. 10 万构件文档的 `snapshot()` 投影只做一次（同一代际复用缓存）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  migrateV6ToV7,
  toV6View,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentMember,
  FrameSectionDef,
  MaterialDef,
  ProjectDocument,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 1, name: 'C30', kind: 'concrete', E: 3e10 }

const ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

function frame(id: number, points: readonly [readonly [number, number, number], readonly [number, number, number]]): DocumentMember {
  return { id, kind: 'frame', sectionId: SECTION.id, materialId: C30.id, points }
}

/** 一个最小的可派生 v6 文档：一根梁 (0,0,0)–(6,0,0)。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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

/** 两根梁 + 支座 + 结点荷载 + 编组 + 刚性连接：用来验 node 引用重映射。 */
function furnishedDocument(): ProjectDocument {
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
  const joint = store.jointAt(point as unknown as [number, number, number])
  assert.ok(joint, `坐标 ${point.join(',')} 上应有一个 joint`)
  return joint.id
}

/** 两根梁在 (3,0,0) **共享**一个 joint（v6 视图里是同一个坐标）。 */
function sharedJointDocument(): ProjectDocument {
  return baseDocument({
    nextId: 3,
    members: [frame(1, [[0, 0, 0], [3, 0, 0]]), frame(2, [[3, 0, 0], [6, 0, 0]])],
  })
}

/* ───────────────────── 1. 打开 v6 → 迁移 v7 → snapshot 仍逐字段一致 ───────────────────── */

test('v7：from(v6) / open(v6) 迁移后 snapshot() 与输入 v6 文档逐字段一致', () => {
  const document = furnishedDocument()

  const fromStore = StructModelStore.from(document)
  assert.deepEqual(fromStore.snapshot(), document, 'from 不得改写文档（迁移只影响内部表示）')
  assert.deepEqual(
    fromStore.joints().map((joint) => joint.coords),
    [
      [0, 0, 0],
      [3, 0, 0],
      [3.5, 0, 0],
      [6, 0, 0],
    ],
    '迁移按 v6 派生遍历顺序分配 joint：构件端点 → 共享点只出现一次',
  )

  const opened = StructModelStore.open(document, { mode: 'strict' })
  assert.deepEqual(opened.store.snapshot(), document)
  assert.deepEqual(opened.store.joints(), fromStore.joints())
  // 迁移报告里的 warning 不应冒充 error：严格打开照常成功。
  assert.equal(
    opened.issues.filter((issue) => issue.severity === 'error').length,
    0,
    'v6 输入的自洽文档迁移后不应产生新 error',
  )
})

test('v7：open(v6) 后派生结果与迁移前一致（v6 视图仍是派生输入）', () => {
  const document = furnishedDocument()
  const store = StructModelStore.from(document)
  const derived = store.derive()
  assert.equal(derived.model.nodes.length, 4, '四个结点：0 / 3 / 3.5 / 6')
  assert.equal(derived.model.elements.length, 2)
  assert.deepEqual(store.memberJoints(1), [1, 2])
  assert.deepEqual(store.memberJoints(2), [3, 4])
})

/* ───────────────────── 2. 画构件：端点吸附 / 新建 joint；删构件保留 joint ───────────────────── */

test('v7：画新构件时端点吸附已有 joint、未命中才新建；snapshot() 投影正确', () => {
  const store = StructModelStore.from(baseDocument())
  const startJoint = jointId(store, [0, 0, 0])
  const endJoint = jointId(store, [6, 0, 0])
  const jointsBefore = store.joints().length

  const memberId = store.addMember({
    kind: 'frame',
    sectionId: SECTION.id,
    materialId: C30.id,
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

  const snapshot = store.snapshot()
  assert.deepEqual(
    snapshot.members.find((member) => member.id === memberId)?.points,
    [
      [0, 0, 0],
      [0, 3, 0],
    ],
    'v6 视图必须投影出原有坐标（既有消费者按 points 读几何）',
  )
  assert.equal(store.derive().model.nodes.length, 3, '三结点：0 / 6 / (0,3,0)')
})

test('v7：删除构件不回收 joint——它变成孤立结点，撤销一次全部回来', () => {
  const store = StructModelStore.from(baseDocument())
  const jointsBefore = store.joints().map((joint) => joint.id).sort((left, right) => left - right)
  const memberId = store.addMember({
    kind: 'frame',
    sectionId: SECTION.id,
    materialId: C30.id,
    points: [
      [0, 0, 0],
      [0, 3, 0],
    ],
  })
  const jointCount = store.joints().length

  store.removeMember(memberId)

  assert.equal(store.joints().length, jointCount, '删除构件后 joint 数量不变（身份不回收）')
  assert.deepEqual(
    store.snapshot().isolatedNodes,
    [[0, 3, 0]],
    '没有构件引用的 joint 在 v6 视图里就是孤立结点',
  )
  assert.equal(store.getJoint(jointId(store, [0, 0, 0]))?.id, jointId(store, [0, 0, 0]))
  assert.equal(store.derive().model.nodes.length, 2, '孤立结点不进派生 IR')

  assert.equal(store.undo(), true)
  assert.equal(store.snapshot().isolatedNodes, undefined, '撤销后没有多余的孤立结点')
  assert.equal(store.snapshot().members.length, 2)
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
  const before = store.snapshot()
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
    ['group', 'load', 'member-endpoint', 'member-endpoint', 'rigid-link', 'support'],
    '合并后的 joint 被六处引用：两根构件端点 + 支座 + 荷载 + 编组 + 刚性连接',
  )

  const after = store.snapshot()
  assert.deepEqual(
    after.members.map((member) => [member.id, member.points]),
    [
      [1, [[0, 0, 0], [3, 0, 0]]],
      [2, [[3, 0, 0], [6, 0, 0]]],
    ],
    'v6 视图里构件 2 的 i 端跟着 joint 移到 (3,0,0)',
  )
  assert.deepEqual(after.groups[0]?.nodeRefs, [[3, 0, 0]], '编组节点成员跟着重映射')
  assert.deepEqual(
    after.rigidLinks?.[0]?.positions,
    [[3, 0, 0], [6, 0, 0]],
    '刚性连接两端跟着重映射',
  )
  // v6 视图的支座 / 结点荷载只能锚到"某一根构件的端部"：同一坐标上按
  // "member id 最小、end 优先 i" 规范化（`toV6View` 的既有规则）。
  assert.deepEqual(after.supports[0]?.target, { kind: 'member-end', member: 1, end: 'j' })
  assert.deepEqual(after.patterns[0]?.loads[0], {
    kind: 'nodal',
    member: 1,
    end: 'j',
    direction: 'gravity',
    q: 1000,
  })

  assert.equal(store.commands.size, stepsBefore + 1, '合并 = 一步撤销')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.snapshot(), before, '撤销把 v7 文档逐字段恢复（joint id 也回来）')
  assert.deepEqual(store.joints().map((joint) => joint.id), [1, 2, 3, 4])
})

test('v7：joinJoints 会造零长度构件 / 重复 joint / 自连刚性连接时整批拒绝', () => {
  const store = StructModelStore.from(sharedJointDocument())
  const before = store.snapshot()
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
  assert.deepEqual(store.snapshot(), before, '拒绝时不改文档')
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')
})

/* ───────────────────────────── 4. removeJoint：引用守卫 ───────────────────────────── */

test('v7：removeJoint 有引用时拒绝并列出全部引用方，文档不变', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  const target = jointId(store, [3.5, 0, 0])

  assert.throws(
    () => store.removeJoint(target),
    (error: unknown) =>
      error instanceof Error &&
      /结点 3/.test(error.message) &&
      /构件 2 的 i 端点/.test(error.message) &&
      /支座 6/.test(error.message) &&
      /荷载样式「恒载」的 loads\[0\]/.test(error.message) &&
      /编组 10/.test(error.message) &&
      /刚性连接 8/.test(error.message),
    '错误必须点名全部引用方（用户才知道先改哪一条）',
  )
  assert.deepEqual(store.snapshot(), before, '拒绝时文档零改动')
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')
})

test('v7：没有引用的 joint 可以删除，且可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const created = store.addJoint([0, 3, 0])
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])

  store.removeJoint(created)
  assert.equal(store.getJoint(created), undefined)
  assert.equal(store.snapshot().isolatedNodes, undefined)

  assert.equal(store.undo(), true)
  assert.ok(store.getJoint(created), '撤销把结点与 id 一起恢复')
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])
})

/* ───────────────────────────── 5. splitJoint：断开共享结点 ───────────────────────────── */

test('v7：splitJoint 把共享 joint 拆成每构件一个（坐标不变、身份分开）', () => {
  const store = StructModelStore.from(sharedJointDocument())
  const shared = jointId(store, [3, 0, 0])
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  const created = store.splitJoint(shared)
  assert.equal(created.length, 1, '两个引用点 → 新建一个 joint，第一个保留原 id')
  const second = created[0]
  assert.ok(second)
  assert.deepEqual(store.memberJoints(1), [1, shared], '第一个引用点保留原 joint')
  assert.deepEqual(store.memberJoints(2), [second, jointId(store, [6, 0, 0])])
  assert.deepEqual(store.getJoint(shared)?.coords, [3, 0, 0])
  assert.deepEqual(store.getJoint(second)?.coords, [3, 0, 0], '拆开只改身份，不改坐标')
  assert.notEqual(shared, second)

  // v6 视图里两根构件仍是同一个坐标（v6 没有结点身份），几何与派生结果不变。
  const after = store.snapshot()
  assert.deepEqual(after.members.map((member) => member.points), before.members.map((member) => member.points))
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(second), undefined, '撤销删掉拆出来的 joint')
  assert.deepEqual(store.memberJoints(2), [shared, jointId(store, [6, 0, 0])])
})

test('v7：拆分出来的 joint 在后续 v6 形状编辑中保持独立（不被按坐标合并回去）', () => {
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
  // 打开时 v6 视图就是输入文档本身（没有重新投影），支座保留用户写的锚点。
  assert.deepEqual(store.snapshot().supports[0]?.target, { kind: 'member-end', member: 2, end: 'i' })

  const [second] = store.splitJoint(shared)
  assert.ok(second)
  assert.notEqual(shared, second)
  // 支座 / 荷载 / 编组按"第一个引用点保留原 joint"留在 shared 上。
  assert.ok(store.jointReferences(shared).some((site) => site.kind === 'support'))
  assert.ok(store.jointReferences(shared).some((site) => site.kind === 'load'))
  assert.ok(store.jointReferences(shared).some((site) => site.kind === 'group'))

  // 不动物理的编辑（只改 beta）走的是传统 v6 形状入口：拆分身份不能被合并回去。
  store.updateMemberPatches([{ id: 1, patch: { beta: 0.1 } }])
  assert.deepEqual(store.memberJoints(1), [jointId(store, [0, 0, 0]), shared])
  assert.deepEqual(store.memberJoints(2), [second, jointId(store, [6, 0, 0])])
  assert.deepEqual(store.joints().filter((joint) => joint.coords[0] === 3).length, 2, '同坐标仍是两个 joint')

  // 只动构件 2 的 i 端：构件 1 的 j 端不受影响（这就是拆分的意义）。
  store.updateJoint(second, [4, 0, 0])
  const snapshot = store.snapshot()
  assert.deepEqual(snapshot.members[0]?.points, [[0, 0, 0], [3, 0, 0]])
  assert.deepEqual(snapshot.members[1]?.points, [[4, 0, 0], [6, 0, 0]])
  assert.deepEqual(snapshot.supports[0]?.target, { kind: 'member-end', member: 1, end: 'j' })
  assert.deepEqual(snapshot.patterns[0]?.loads[0], {
    kind: 'nodal',
    member: 1,
    end: 'j',
    direction: 'gravity',
    q: 1000,
  })
})

test('v7：只有一个引用点（或没有）的 joint 拆分是空操作，不占撤销步', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size
  const solo = jointId(store, [0, 0, 0])
  assert.deepEqual(store.splitJoint(solo), [])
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
  assert.equal(store.snapshot().members.length, 1)
  // snapshot 的 v6 形状装不下内部连接点，但结点本身仍在 v7 文档里。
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
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  assert.throws(
    () =>
      store.updateMember(1, {
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 1, 0],
        ],
      }),
    (error: unknown) =>
      error instanceof Error &&
      /内部连接点/.test(error.message) &&
      /removeInteriorJoint/.test(error.message),
    '几何变更必须复检内部点仍在线上（可操作错误）',
  )
  assert.deepEqual(store.snapshot(), before, '拒绝时文档不变（整体回滚）')
  assert.deepEqual(store.memberInteriorJoints(1), [joint])
  assert.equal(store.commands.size, stepsBefore, '拒绝时不占撤销步')

  // 几何没动、只改属性的编辑：内部连接点必须保留（v6 候选文档装不下它）。
  store.updateMember(1, {
    kind: 'frame',
    sectionId: SECTION.id,
    materialId: C30.id,
    beta: 0.1,
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
  })
  assert.deepEqual(store.memberInteriorJoints(1), [joint], '非几何编辑不得丢内部连接点')
  assert.equal(store.snapshot().members[0]?.beta, 0.1)
})

test('v7：removeInteriorJoint 断开 T 形连接；无其它引用时 joint 一起删除，可撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const joint = store.addJoint([3, 0, 0])
  store.addInteriorJoint(1, joint)

  store.removeInteriorJoint(1, joint)
  assert.deepEqual(store.memberInteriorJoints(1), [])
  assert.equal(store.getJoint(joint), undefined, '内部连接点断开后没有引用 → 结点删除')
  assert.equal(store.snapshot().isolatedNodes, undefined)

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

function manyMembersDocument(count: number): ProjectDocument {
  const members: DocumentMember[] = []
  for (let index = 0; index < count; index += 1) {
    members.push(frame(index + 1, [[index, 0, 0], [index, 3, 0]]))
  }
  return baseDocument({ nextId: count + 1, members })
}

test('v7：removeMembers 批量删除在 v7 下仍是"一次派生、一步撤销"', () => {
  const store = StructModelStore.from(manyMembersDocument(20))
  const derivations = countDerivations(store)
  const ids = [1, 2, 3, 4, 5]
  const before = store.snapshot()
  const jointsBefore = store.joints().length
  const stepsBefore = store.commands.size

  store.removeMembers(ids)

  assert.equal(store.commands.size, stepsBefore + 1, '五根构件 = 一条命令')
  assert.equal(derivations.count, 1, '写入只派生一次')
  assert.equal(store.snapshot().members.length, 15)
  assert.equal(
    store.joints().length,
    jointsBefore,
    '批量删除同样不回收 joint（被删构件引用过的坐标保留为孤立结点）',
  )
  assert.deepEqual(
    store.snapshot().isolatedNodes,
    [[0, 0, 0], [0, 3, 0], [1, 0, 0], [1, 3, 0], [2, 0, 0], [2, 3, 0], [3, 0, 0], [3, 3, 0], [4, 0, 0], [4, 3, 0]],
    '五根构件各两个端点 → 十个孤立结点（按删除时的文档顺序）',
  )

  derivations.count = 0
  assert.equal(store.undo(), true)
  assert.equal(derivations.count, 1, '撤销也只派生一次')
  assert.deepEqual(store.snapshot(), before, '一次撤销逐字段回到删除前')
})

test('v7：updateMemberPatches 批量补丁在 v7 下仍是"一次派生、一步撤销"', () => {
  const store = StructModelStore.from(manyMembersDocument(20))
  const derivations = countDerivations(store)
  const stepsBefore = store.commands.size

  store.updateMemberPatches(
    Array.from({ length: 10 }, (_, index) => ({ id: index + 1, patch: { beta: 0.2 } })),
  )

  assert.equal(store.commands.size, stepsBefore + 1, '十个补丁 = 一条命令')
  assert.equal(derivations.count, 1, '写入只派生一次')
  for (let id = 1; id <= 10; id += 1) {
    assert.equal(store.get(id)?.beta, 0.2)
  }
  assert.equal(store.get(11)?.beta, undefined, '没列出的构件不动')

  derivations.count = 0
  assert.equal(store.undo(), true)
  assert.equal(derivations.count, 1, '撤销也只派生一次')
  assert.equal(store.get(1)?.beta, undefined)
})

/* ───────────────────── 8. 10 万构件：snapshot 投影缓存 ───────────────────── */

test('v7：10 万构件 snapshot() 同一代际只投影一次，编辑后失效', () => {
  const count = 100_000
  const members: DocumentMember[] = []
  for (let index = 0; index < count; index += 1) {
    members.push(frame(index + 1, [[index, 0, 0], [index, 3, 0]]))
  }
  const document = baseDocument({ nextId: count + 1, members })

  // 迁移 + 投影的耗时（冷路径）。测试不把墙钟写成硬断言（会随宿主机负载抖动），
  // 只在失败时把数字带进断言消息；真正的性能数字见 Phase 2 交付报告。
  const migrationStart = performance.now()
  const migrated = migrateV6ToV7(document).document
  const migrationMs = performance.now() - migrationStart
  const projectionStart = performance.now()
  const projected = toV6View(migrated)
  const projectionMs = performance.now() - projectionStart
  assert.equal(projected.members.length, count)
  assert.equal(migrated.joints.length, count * 2)

  const store = StructModelStore.from(document)
  const first = store.snapshot()
  const cachedStart = performance.now()
  const second = store.snapshot()
  const cachedMs = performance.now() - cachedStart

  assert.equal(
    first.members,
    second.members,
    `同一代际的 snapshot() 必须复用同一份投影（不重新分配 members 数组）；` +
      `迁移 ${migrationMs.toFixed(0)} ms，投影 ${projectionMs.toFixed(0)} ms，缓存后 ${cachedMs.toFixed(3)} ms`,
  )
  assert.deepEqual(first, second)

  // joint 操作只改 v7、不做投影：下一次读 snapshot() 时才投影一次，再读复用。
  store.addJoint([-1, 0, 0])
  const afterEdit = store.snapshot()
  assert.notEqual(afterEdit.members, first.members, '文档变了 → 投影缓存失效')
  assert.equal(afterEdit.members.length, count)
  assert.equal(store.snapshot().members, afterEdit.members, '新代际同样只投影一次')

  // 传统编辑路径（v6 候选）直接产出视图，不再额外投影一次。
  store.removeMember(1)
  const afterLegacyEdit = store.snapshot()
  assert.equal(afterLegacyEdit.members, store.snapshot().members)
  assert.equal(afterLegacyEdit.members.length, count - 1)
})
