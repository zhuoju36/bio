/**
 * v7 编辑面（joints 硬切，Phase 7）：构件 / 支座 / 荷载 / 编组 / 刚性连接
 * 都按 joint id 读写，**不经过 v6 视图**。
 *
 * 这里钉的是决策点，不是行覆盖率：
 *  - 结点身份（吸附复用 / `snap:false` 强制新建 / 移动后引用跟随）；
 *  - 引用守卫（悬空 joint、重复支座、同一构件重复 joint）在写入前拒绝；
 *  - 一步撤销恢复**原 v7 文档本身**（joint id 与内部连接点逐字段稳定）；
 *  - 10 万构件一次编辑**不再整份 v6→v7 换算**（计数器为 0），且只派生一次。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_V7,
} from '@building-in-one/bio-struct-analysis'
import type { Point3, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore, derivationCallCount, v6EditConversionCount } from './store.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,0)–(6,0,0)：joint 1 / 2，构件 1。 */
function v7Document(overrides: Partial<ProjectDocumentV7> = {}): ProjectDocumentV7 {
  return {
    formatVersion: FORMAT_VERSION_V7,
    guid: newGuid(),
    name: 'v7 编辑面',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 1, materialId: 1 }],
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

function harness(overrides: Partial<ProjectDocumentV7> = {}): StructModelStore {
  return StructModelStore.from(v7Document(overrides))
}

test('addJoints：1 µm 内吸附复用已有结点，snap:false 强制新建（身份明确）', () => {
  const store = harness()
  const reused = store.addJoints([
    [0.0000004, 0, 0],
    [3, 0, 0],
  ])
  assert.deepEqual(
    reused.map((joint) => joint.id),
    [1, 3],
    '容差内的点复用 joint 1，新点拿下一个结点号',
  )
  const forced = store.addJoints([[0, 0, 0]], { snap: false })
  assert.equal(forced[0]?.id, 4, 'snap:false 在同一坐标上新建独立身份')
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(4), undefined, '一次撤销删掉强制新建的结点')
  assert.notEqual(store.getJoint(3), undefined)
})

test('addJoints：空数组 / 非法坐标显式拒绝，不占撤销步', () => {
  const store = harness()
  const before = store.commands.size
  assert.throws(() => store.addJoints([]), /至少给出一个坐标/)
  assert.throws(() => store.addJoints([[0, 0, Number.NaN]]), /3 个有限数/)
  assert.equal(store.commands.size, before)
})

test('addMemberV7：合法构件写入后 memberJoints 逐位一致，可撤销', () => {
  const store = harness()
  const newJoint = store.addJoint([6, 3, 0])
  const id = store.addMemberV7({
    kind: 'frame',
    joints: [2, newJoint],
    sectionId: 1,
    materialId: 1,
  })
  assert.deepEqual(store.memberJoints(id), [2, newJoint])
  assert.equal(store.undo(), true, '撤销构件')
  assert.equal(store.memberV7(id), undefined)
  assert.notEqual(store.getJoint(newJoint), undefined, '撤销构件不删结点')
})

test('addMemberV7：悬空 joint / 重复 joint / 个数不对 / 未知材料都拒绝且不写', () => {
  const store = harness()
  const before = store.documentV7()
  assert.throws(
    () => store.addMemberV7({ kind: 'frame', joints: [1, 99], sectionId: 1, materialId: 1 }),
    /joint 99 不存在/,
  )
  assert.throws(
    () => store.addMemberV7({ kind: 'frame', joints: [1, 1], sectionId: 1, materialId: 1 }),
    /重复引用/,
  )
  assert.throws(
    () => store.addMemberV7({ kind: 'surface', joints: [1, 2], sectionId: 2, materialId: 1 }),
    /需要 3 \/ 4 个 joint/,
  )
  assert.throws(
    () => store.addMemberV7({ kind: 'frame', joints: [1, 2], sectionId: 1, materialId: 9 }),
    /不存在的材料/,
  )
  assert.equal(store.documentV7(), before, '失败不改文档（同一份内部对象）')
})

test('updateMemberV7：按 joint id 改几何；一步撤销恢复原文档', () => {
  const store = harness()
  const moved = store.addJoint([9, 0, 0])
  store.updateMemberV7(1, { joints: [1, moved] })
  assert.deepEqual(store.memberJoints(1), [1, moved])
  assert.deepEqual(store.getJoint(moved)?.coords, [9, 0, 0])
  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberJoints(1), [1, 2], '撤销恢复原 joint 引用')
})

test('支座 v7：锚 joint、同结点唯一、可改可删可撤销', () => {
  const store = harness()
  const id = store.addSupportV7({ joint: 1, preset: 'fixed' })
  assert.equal(store.supportsV7().length, 1)
  assert.throws(() => store.addSupportV7({ joint: 1, preset: 'pinned' }), /已有支座/)
  store.updateSupportV7(id, { joint: 2, preset: 'pinned' })
  assert.equal(store.supportsV7()[0]?.joint, 2)
  assert.equal(store.undo(), true)
  assert.equal(store.supportsV7()[0]?.joint, 1, '撤销恢复锚点')
  assert.equal(store.removeSupportV7(id), true)
  assert.equal(store.supportsV7().length, 0)
  assert.equal(store.undo(), true, '撤销删除')
  assert.equal(store.supportsV7().length, 1)
})

test('支座 v7：joint 不存在 / 预设非法（与 v6 共用同一套力学守卫）', () => {
  const store = harness()
  assert.throws(() => store.addSupportV7({ joint: 99, preset: 'fixed' }), /不存在/)
  assert.throws(
    () => store.addSupportV7({ joint: 1, preset: 'bogus' as unknown as 'fixed' }),
    /预设/,
  )
  assert.throws(
    () => store.addSupportV7({ joint: 1, preset: 'custom', fixed: 0 }),
    /不约束任何自由度/,
  )
  assert.equal(store.supportsV7().length, 0)
})

test('荷载 v7：结点荷载锚 joint（翻译成 member-end 复用既有守卫）；悬空结点拒绝', () => {
  const store = harness({
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
    nextId: 3,
  })
  const index = store.addLoadV7(1, {
    kind: 'nodal',
    joint: 2,
    components: { fz: -1000 },
  })
  assert.equal(index, 0)
  const load = store.patternsV7()[0]?.loads[0]
  assert.deepEqual(load, { kind: 'nodal', joint: 2, components: { fz: -1000 } })
  assert.throws(
    () => store.addLoadV7(1, { kind: 'nodal', joint: 99, components: { fz: -1 } }),
    /不存在/,
  )
  assert.throws(
    () => store.addLoadV7(1, { kind: 'nodal', joint: 1, components: { fz: 0 } }),
    /全为零/,
  )
  assert.equal(store.undo(), true)
  assert.equal(store.patternsV7()[0]?.loads.length, 0)
})

test('荷载 v7：面应变 eps 可写 / 回填，纯弯板与框架目标显式拒绝', () => {
  const surfaceDoc: Partial<ProjectDocumentV7> = {
    nextId: 3,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 3, 0] },
      { id: 4, coords: [0, 3, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 1, materialId: 1 },
      { id: 2, kind: 'surface', joints: [1, 2, 3, 4], sectionId: 2, materialId: 1 },
    ],
    surfaceSections: [{ id: 2, name: '板 t=200', params: { thickness: 0.2 } }],
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
  }
  const store = harness(surfaceDoc)
  const index = store.addLoadV7(1, {
    kind: 'strain',
    member: 2,
    eps: [1e-3, -2e-4, 5e-5],
  })
  assert.equal(index, 0)
  assert.deepEqual(store.patternsV7()[0]?.loads[0], {
    kind: 'strain',
    member: 2,
    eps: [1e-3, -2e-4, 5e-5],
  })
  store.updateLoadV7(1, 0, { kind: 'strain', member: 2, eps: [0, 1e-3, 0] })
  assert.deepEqual(store.patternsV7()[0]?.loads[0], {
    kind: 'strain',
    member: 2,
    eps: [0, 1e-3, 0],
  })
  // 框架目标只收标量 eps0；面目标只收 eps。
  assert.throws(
    () => store.addLoadV7(1, { kind: 'strain', member: 1, eps: [1e-3, 0, 0] }),
    /只能施加在面构件/,
  )
  assert.throws(
    () => store.addLoadV7(1, { kind: 'strain', member: 2, eps0: -1e-4 }),
    /标量 eps0 只能施加在框架构件/,
  )
  // 三分量全 0 / 个数不对都在入口拒绝。
  assert.throws(
    () => store.addLoadV7(1, { kind: 'strain', member: 2, eps: [0, 0, 0] }),
    /全是 0/,
  )
  assert.throws(
    () =>
      store.addLoadV7(1, {
        kind: 'strain',
        member: 2,
        eps: [1e-3, 0] as unknown as readonly [number, number, number],
      }),
    /3 个分量/,
  )

  // 纯弯板：没有膜自由度，入口拒绝。
  const plateStore = harness({
    ...surfaceDoc,
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 1, materialId: 1 },
      {
        id: 2,
        kind: 'surface',
        joints: [1, 2, 3, 4],
        sectionId: 2,
        materialId: 1,
        surface: { behavior: 'plate' },
      },
    ],
  })
  assert.throws(
    () => plateStore.addLoadV7(1, { kind: 'strain', member: 2, eps: [1e-3, 0, 0] }),
    /纯弯板/,
  )
})

test('编组 v7：jointIds 去重升序；悬空结点 / resolved 组带 jointIds 拒绝', () => {
  const store = harness({ nextId: 3 })
  const id = store.addGroupV7({
    kind: 'user',
    name: '节点组',
    membership: 'explicit',
    jointIds: [2, 1, 2],
    attributes: {},
  })
  assert.deepEqual(store.getGroupV7(id)?.jointIds, [1, 2])
  assert.throws(
    () => store.addGroupV7({ kind: 'user', name: 'x', membership: 'explicit', jointIds: [99], attributes: {} }),
    /不存在/,
  )
  assert.throws(
    () => store.addGroupV7({ kind: 'user', name: 'x', jointIds: [1], attributes: {} }),
    /explicit/,
  )
  assert.equal(store.undo(), true)
  assert.equal(store.getGroupV7(id), undefined)
})

test('刚性连接 v7：master / slave 是 joint id；自连接与重复对拒绝', () => {
  const store = harness({ nextId: 3 })
  const id = store.addRigidLinkV7({ master: 1, slave: 2, dofs: 0b111111 })
  assert.deepEqual(
    store.rigidLinksV7().map((link) => [link.id, link.master, link.slave]),
    [[id, 1, 2]],
  )
  assert.throws(() => store.addRigidLinkV7({ master: 1, slave: 1 }), /同一个结点/)
  assert.throws(() => store.addRigidLinkV7({ master: 2, slave: 1 }), /已有刚性连接/)
  assert.equal(store.removeRigidLinkV7(id), true)
  assert.equal(store.rigidLinksV7().length, 0)
  assert.equal(store.undo(), true)
  assert.equal(store.rigidLinksV7().length, 1)
})

/* ────────────── 10 万构件：编辑不再整份换算 ────────────── */

/** 生成 10 万根互不共享结点的框架构件（v7 文档；不经 v6 迁移）。 */
function hugeV7Document(memberCount: number): ProjectDocumentV7 {
  const joints: { readonly id: number; readonly coords: Point3 }[] = []
  const members: ProjectDocumentV7['members'][number][] = []
  for (let index = 0; index < memberCount; index += 1) {
    const first = 2 * index + 1
    const second = first + 1
    joints.push({ id: first, coords: [index * 2, 0, 0] })
    joints.push({ id: second, coords: [index * 2 + 1, 0, 0] })
    members.push({
      id: index + 1,
      kind: 'frame',
      joints: [first, second],
      sectionId: 1,
      materialId: 1,
    })
  }
  return v7Document({
    nextId: memberCount + 1,
    nextJointId: 2 * memberCount + 1,
    joints,
    members,
  })
}

test('10 万构件：一次 v7 构件编辑 = 0 次整份换算、1 次派生', () => {
  const store = StructModelStore.from(hugeV7Document(100_000))
  const targetId = 1
  const [firstJoint] = store.memberJoints(targetId) ?? []
  assert.notEqual(firstJoint, undefined)
  const originalSecond =
    store.memberJoints(targetId)?.at(-1)
  assert.notEqual(originalSecond, undefined)
  if (firstJoint === undefined || originalSecond === undefined) return

  const conversionsBefore = v6EditConversionCount()
  const derivationsBefore = derivationCallCount()
  // 移动端点：新建一个结点并改引用（v7 原生，不经过 v6 视图）。
  const moved = store.addJoint([0.5, 0.5, 0])
  store.updateMemberV7(targetId, { joints: [firstJoint, moved] })
  assert.equal(
    v6EditConversionCount() - conversionsBefore,
    0,
    '编辑路径不得再调用 toV7PreservingJoints（10 万构件一次约 1 s）',
  )
  assert.equal(
    derivationCallCount() - derivationsBefore,
    1,
    '一次构件几何编辑只派生一次',
  )
  assert.deepEqual(store.memberJoints(targetId), [firstJoint, moved])
})
