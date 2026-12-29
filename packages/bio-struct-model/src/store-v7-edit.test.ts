/**
 * v7 编辑面（joints 硬切，Phase 7）：构件 / 支座 / 荷载 / 编组 / 刚性连接
 * 都按 joint id 读写，**不经过 v6 视图**。
 *
 * 这里钉的是决策点，不是行覆盖率：
 *  - 结点身份（吸附复用 / `snap:false` 强制新建 / 移动后引用跟随）；
 *  - 引用守卫（悬空 joint、重复支座、同一构件重复 joint）在写入前拒绝；
 *  - 一步撤销恢复**原 v7 文档本身**（joint id 与内部连接点逐字段稳定）；
 *  - 10 万构件一次编辑只派生一次。P21 删除 v6 视图后"不整份 v6→v7 换算"
 *    成为结构事实（没有 v6 入口可走），原本的计数器断言随之删除。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
} from '@building-in-one/bio-struct-analysis'
import type { Point3, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore, derivationCallCount } from './store.ts'
import { rectFrameSection, rectSurfaceSection, materialOf } from './test-support.ts'

const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })
const SECTION = rectFrameSection('sec-1', '300×600', C30.id, 0.3, 0.6)
const SURFACE_SECTION = rectSurfaceSection('sec-2', '板 150', C30.id, 0.15)

/** 一根梁 (0,0,0)–(6,0,0)：joint 1 / 2，构件 1。 */
function v7Document(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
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
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' }],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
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

function harness(overrides: Partial<ProjectDocumentV8> = {}): StructModelStore {
  return StructModelStore.from(v7Document(overrides))
}

/** 一根梁 + 一块 6×4 m 四角面 + 一个空荷载样式。 */
function v7SurfaceDocument(behavior?: 'shell' | 'none'): ProjectDocumentV8 {
  return v7Document({
    nextId: 3,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 0, 4] },
      { id: 4, coords: [0, 0, 4] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' },
      {
        id: 2,
        kind: 'surface',
        joints: [1, 2, 3, 4],
        sectionId: 'sec-2',
        ...(behavior === undefined ? {} : { surface: { behavior } }),
      },
    ],
    surfaceSections: [SURFACE_SECTION],
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
  })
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

test('addMemberV8：合法构件写入后 memberJoints 逐位一致，可撤销', () => {
  const store = harness()
  const newJoint = store.addJoint([6, 3, 0])
  const id = store.addMemberV8({
    kind: 'frame',
    joints: [2, newJoint],
    sectionId: 'sec-1',
  })
  assert.deepEqual(store.memberJoints(id), [2, newJoint])
  assert.equal(store.undo(), true, '撤销构件')
  assert.equal(store.memberV8(id), undefined)
  assert.notEqual(store.getJoint(newJoint), undefined, '撤销构件不删结点')
})

test('addMemberV8：悬空 joint / 重复 joint / 个数不对都拒绝且不写', () => {
  const store = harness()
  const before = store.documentV8()
  assert.throws(
    () => store.addMemberV8({ kind: 'frame', joints: [1, 99], sectionId: 'sec-1' }),
    /joint 99 不存在/,
  )
  assert.throws(
    () => store.addMemberV8({ kind: 'frame', joints: [1, 1], sectionId: 'sec-1' }),
    /重复引用/,
  )
  assert.throws(
    () => store.addMemberV8({ kind: 'surface', joints: [1, 2], sectionId: 'sec-2' }),
    /需要 3 \/ 4 个 joint/,
  )
  assert.equal(store.documentV8(), before, '失败不改文档（同一份内部对象）')
})

test('updateMemberV8：按 joint id 改几何；一步撤销恢复原文档', () => {
  const store = harness()
  const moved = store.addJoint([9, 0, 0])
  store.updateMemberV8(1, { joints: [1, moved] })
  assert.deepEqual(store.memberJoints(1), [1, moved])
  assert.deepEqual(store.getJoint(moved)?.coords, [9, 0, 0])
  assert.equal(store.undo(), true)
  assert.deepEqual(store.memberJoints(1), [1, 2], '撤销恢复原 joint 引用')
})

/* ───────────────── 结点属性：支座 / 局部坐标系（ADR-0057 §6） ───────────────── */

/** 绕全局 z 轴转 90° 的右手单位基（精确 0 / ±1，数值断言不会有浮点尾巴）。 */
const CSYS_90 = { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] } as const

test('setJointSupport：设置 / 覆写 / 清除都走一条命令，撤销重做逐字段往返', () => {
  const store = harness()
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  store.setJointSupport(1, { preset: 'fixed' })
  assert.deepEqual(store.getJoint(1)?.support, { preset: 'fixed' })
  assert.equal(store.commands.size, stepsBefore + 1, '一步撤销')

  store.setJointSupport(1, { preset: 'spring', springs: [1e6, 0, 0, 0, 0, 0] })
  assert.deepEqual(store.getJoint(1)?.support, {
    preset: 'spring',
    springs: [1e6, 0, 0, 0, 0, 0],
  })

  // 无变化不占撤销步：重复设置同一个值不该留下空命令。
  const stepsAfterSet = store.commands.size
  store.setJointSupport(1, { preset: 'spring', springs: [1e6, 0, 0, 0, 0, 0] })
  assert.equal(store.commands.size, stepsAfterSet)

  store.setJointSupport(1, undefined)
  assert.equal(store.getJoint(1)?.support, undefined, '清除 = 没有该属性（不是 null）')
  assert.equal('support' in (store.getJoint(1) ?? {}), false)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.getJoint(1)?.support, { preset: 'spring', springs: [1e6, 0, 0, 0, 0, 0] })
  assert.equal(store.redo(), true)
  assert.equal(store.getJoint(1)?.support, undefined)

  // 一路撤销回到初始：支座属性也随之消失。
  while (store.undo()) {
    // all the way back
  }
  assert.deepEqual(store.documentV8(), before)
})

test('setJointSupport：预设 / 掩码 / 弹簧 / 沉降非法时拒绝且不占撤销步', () => {
  const store = harness()
  const before = store.documentV8()
  const stepsBefore = store.commands.size
  assert.throws(
    () => store.setJointSupport(1, { preset: 'bogus' as unknown as 'fixed' }),
    /预设/,
  )
  assert.throws(
    () => store.setJointSupport(1, { preset: 'custom', fixed: 0 }),
    /不约束任何自由度/,
  )
  assert.throws(
    () => store.setJointSupport(1, { preset: 'fixed', fixed: 0b111 }),
    /应为/,
  )
  assert.throws(() => store.setJointSupport(99, { preset: 'fixed' }), /不存在/)
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, stepsBefore)
})

test('setJointCsys：写入 / 清除可撤销，守卫与校验器 joint-csys-* 同口径', () => {
  const store = harness()
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  store.setJointCsys(1, CSYS_90)
  assert.deepEqual(store.getJoint(1)?.csys, CSYS_90)
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(1)?.csys, undefined, '撤销清掉局部坐标系')
  assert.equal(store.redo(), true)
  assert.deepEqual(store.getJoint(1)?.csys, CSYS_90, '重做恢复同一套轴基')
  store.setJointCsys(1, undefined)
  assert.equal(store.getJoint(1)?.csys, undefined)

  // 非法轴基逐类拒绝；每一次都不占撤销步、不改文档。
  const stepsAfterValid = store.commands.size
  const documentAfterValid = store.documentV8()
  assert.throws(
    () => store.setJointCsys(1, { x: [1, 0] as unknown as Point3, y: [0, 1, 0], z: [0, 0, 1] }),
    /csys 必须是/,
  )
  assert.throws(
    () => store.setJointCsys(1, { x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }),
    /单位基/,
  )
  assert.throws(
    () => store.setJointCsys(1, { x: [1, 0, 0], y: [1, 0, 0], z: [0, 0, 1] }),
    /正交基/,
  )
  assert.throws(
    () => store.setJointCsys(1, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] }),
    /右手基/,
  )
  assert.deepEqual(store.documentV8(), documentAfterValid)
  assert.equal(store.commands.size, stepsAfterValid)

  while (store.undo()) {
    // all the way back
  }
  assert.deepEqual(store.documentV8(), before)
})

test('setJointName：改名可撤销、空串=清除、无变化不占步、不让结果过期', () => {
  const store = harness()
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  store.setJointName(1, '柱底')
  assert.equal(store.getJoint(1)?.name, '柱底')
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(1)?.name, undefined, '撤销恢复原名')
  assert.equal(store.redo(), true)
  assert.equal(store.getJoint(1)?.name, '柱底', '重做恢复新名')

  // 同名重复提交不占撤销步（界面重复渲染不该污染撤销栈）。
  const stepsAfterRename = store.commands.size
  store.setJointName(1, '柱底')
  assert.equal(store.commands.size, stepsAfterRename)

  // 空串 / undefined 都是清除。
  store.setJointName(1, '')
  assert.equal(store.getJoint(1)?.name, undefined)
  store.setJointName(1, '   ')
  assert.equal(store.getJoint(1)?.name, undefined)
  assert.throws(() => store.setJointName(99, '不存在'), /不存在/)

  while (store.undo()) {
    // all the way back
  }
  assert.deepEqual(store.documentV8(), before)
})

test('addJoint：name / csys / support 与结点同一条命令写入（一步撤销）', () => {
  const store = harness()
  const stepsBefore = store.commands.size
  const id = store.addJoint([0, 3, 0], {
    name: '柱顶',
    csys: CSYS_90,
    support: { preset: 'pinned' },
  })
  assert.equal(store.commands.size, stepsBefore + 1, '属性不是第二次编辑')
  const joint = store.getJoint(id)
  assert.equal(joint?.name, '柱顶')
  assert.deepEqual(joint?.csys, CSYS_90)
  assert.deepEqual(joint?.support, { preset: 'pinned' })
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(id), undefined, '一步撤销把结点与属性一起删掉')

  // 非法属性在写入前就拒绝（与 setJointSupport / setJointCsys 同一份判据）。
  assert.throws(
    () => store.addJoint([0, 5, 0], { support: { preset: 'bogus' as unknown as 'fixed' } }),
    /预设/,
  )
  assert.throws(
    () => store.addJoint([0, 5, 0], { csys: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] } }),
    /右手基/,
  )
  assert.equal(store.getJoint(store.jointAt([0, 5, 0])?.id ?? 0), undefined)
})

test('addJoint：吸附已有结点时**不改**它的属性（新建不是"改造成我要的样子"）', () => {
  const store = harness()
  store.setJointSupport(1, { preset: 'fixed' })
  const stepsBefore = store.commands.size
  const reused = store.addJoint([0, 0, 0], {
    csys: CSYS_90,
    support: { preset: 'pinned' },
  })
  assert.equal(reused, 1, '容差内复用已有结点')
  assert.deepEqual(store.getJoint(1)?.support, { preset: 'fixed' }, '已有支座不被覆盖')
  assert.equal(store.getJoint(1)?.csys, undefined, '已有结点也不会被塞一套 csys')
  assert.equal(store.commands.size, stepsBefore, '纯吸附不占撤销步')
})

test('addJoints：属性与 addJoint 同口径，施加在这一批新建的每个结点上', () => {
  const store = harness()
  const joints = store.addJoints(
    [
      [0, 3, 0],
      [0, 6, 0],
    ],
    { support: { preset: 'pinned' }, csys: CSYS_90 },
  )
  assert.equal(joints.length, 2)
  for (const joint of joints) {
    assert.deepEqual(store.getJoint(joint.id)?.support, { preset: 'pinned' })
    assert.deepEqual(store.getJoint(joint.id)?.csys, CSYS_90)
  }
  assert.equal(store.undo(), true)
  assert.equal(store.getJoint(joints[0]!.id), undefined, '一条命令撤销整批')
})

/* ───────────────── 删除结点即删除支座（无需先删支座） ───────────────── */

test('removeJoint：支座随结点一起消失，不再拦删除', () => {
  const store = harness()
  const id = store.addJoint([0, 3, 0], { support: { preset: 'fixed' } })
  assert.deepEqual(store.getJoint(id)?.support, { preset: 'fixed' })
  // 支座不是"引用"：不该出现在引用清单里，也不该出现在拒绝消息里。
  assert.deepEqual(store.jointReferences(id), [])
  store.removeJoint(id)
  assert.equal(store.getJoint(id), undefined, '结点与它的支座一起消失')
  assert.equal(store.undo(), true)
  assert.deepEqual(store.getJoint(id)?.support, { preset: 'fixed' }, '撤销把支座一起恢复')
})

test('removeJoint：只有构件引用时拒绝，消息不提支座（支座不是删除障碍）', () => {
  const store = harness()
  store.setJointSupport(1, { preset: 'fixed' })
  let message = ''
  try {
    store.removeJoint(1)
  } catch (error) {
    message = (error as Error).message
  }
  assert.match(message, /构件 1 的 i 端点/)
  assert.doesNotMatch(message, /支座/, '支座是结点属性，不该成为"先删引用"的一项')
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
  const load = store.patternsV8()[0]?.loads[0]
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
  assert.equal(store.patternsV8()[0]?.loads.length, 0)
})

test('面荷载 transfer 写入守卫：合法组合可写；未知枚举 / 非法组合显式拒绝且不占撤销步', () => {
  const loadOnly = StructModelStore.from(v7SurfaceDocument('none'))
  const stepsBefore = loadOnly.commands.size
  const baseLoad = { kind: 'surface', member: 2, direction: 'gravity', q: -1000 } as const
  assert.throws(
    () => loadOnly.addLoadV7(1, { ...baseLoad, transfer: { target: 'shell' } }),
    /只导荷虚面/,
  )
  assert.throws(
    () => loadOnly.addLoadV7(1, { ...baseLoad, transfer: { target: 'roof' } } as unknown as Parameters<typeof loadOnly.addLoadV7>[1]),
    /transfer.target/,
  )
  assert.throws(
    () => loadOnly.addLoadV7(1, { ...baseLoad, transfer: { target: 'frames', distribution: 'both' } } as unknown as Parameters<typeof loadOnly.addLoadV7>[1]),
    /transfer.distribution/,
  )
  assert.throws(
    () => loadOnly.addLoadV7(1, { ...baseLoad, transfer: { target: 'joints', distribution: 'two-way' } }),
    /不接受 distribution/,
  )
  assert.equal(loadOnly.commands.size, stepsBefore, '全部拒绝，不占撤销步')
  assert.equal(loadOnly.patternsV8()[0]?.loads.length, 0)

  const framesIndex = loadOnly.addLoadV7(1, {
    ...baseLoad,
    transfer: { target: 'frames', distribution: 'one-way' },
  })
  assert.equal(framesIndex, 0)
  assert.deepEqual(loadOnly.patternsV8()[0]?.loads[0], {
    ...baseLoad,
    transfer: { target: 'frames', distribution: 'one-way' },
  })

  // 参与刚度的面显式选到壳合法；不写 transfer 的旧文档也照常写入。
  const shellStore = StructModelStore.from(v7SurfaceDocument())
  assert.equal(
    shellStore.addLoadV7(1, { ...baseLoad, transfer: { target: 'shell' } }),
    0,
  )
  const legacyStore = StructModelStore.from(v7SurfaceDocument('none'))
  assert.equal(legacyStore.addLoadV7(1, baseLoad), 0)
})

test('结点荷载 / 强制位移：带位置键（member / end / at / t / position）显式拒绝', () => {
  const store = harness({
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
    nextId: 3,
  })
  const stepsBefore = store.commands.size
  // 节点荷载没有位置概念（ADR-0057 §1）：位置键必须报错，不静默忽略。
  for (const positional of [
    { member: 1 },
    { end: 'i' },
    { at: 0.5 },
    { t: 0.5 },
    { position: [0.5, 0, 0] },
  ]) {
    assert.throws(
      () =>
        store.addLoadV7(1, {
          kind: 'nodal',
          joint: 1,
          components: { fz: -1 },
          ...positional,
        } as unknown as Parameters<typeof store.addLoadV7>[1]),
      /没有位置概念，只锚 joint/,
      `位置键 ${Object.keys(positional).join()} 必须被拒绝`,
    )
    assert.throws(
      () =>
        store.addLoadV7(1, {
          kind: 'displacement',
          joint: 1,
          components: { ux: -0.01 },
          ...positional,
        } as unknown as Parameters<typeof store.addLoadV7>[1]),
      /没有位置概念，只锚 joint/,
    )
  }
  assert.equal(store.patternsV8()[0]?.loads.length, 0, '全部拒绝，一条都没写')
  assert.equal(store.commands.size, stepsBefore, '拒绝不占撤销步')

  // 去掉位置键后同一条荷载照常写入。
  assert.equal(store.addLoadV7(1, { kind: 'nodal', joint: 1, components: { fz: -1 } }), 0)
  assert.deepEqual(store.patternsV8()[0]?.loads[0], {
    kind: 'nodal',
    joint: 1,
    components: { fz: -1 },
  })
})

test('荷载 v7：面应变 eps 可写 / 回填，纯弯板与框架目标显式拒绝', () => {
  const surfaceDoc: Partial<ProjectDocumentV8> = {
    nextId: 3,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [4, 3, 0] },
      { id: 4, coords: [0, 3, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' },
      { id: 2, kind: 'surface', joints: [1, 2, 3, 4], sectionId: 'sec-2' },
    ],
    surfaceSections: [rectSurfaceSection('sec-2', '板 t=200', 'mat-1', 0.2)],
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
  }
  const store = harness(surfaceDoc)
  const index = store.addLoadV7(1, {
    kind: 'strain',
    member: 2,
    eps: [1e-3, -2e-4, 5e-5],
  })
  assert.equal(index, 0)
  assert.deepEqual(store.patternsV8()[0]?.loads[0], {
    kind: 'strain',
    member: 2,
    eps: [1e-3, -2e-4, 5e-5],
  })
  store.updateLoadV7(1, 0, { kind: 'strain', member: 2, eps: [0, 1e-3, 0] })
  assert.deepEqual(store.patternsV8()[0]?.loads[0], {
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
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' },
      {
        id: 2,
        kind: 'surface',
        joints: [1, 2, 3, 4],
        sectionId: 'sec-2',
        surface: { behavior: 'plate' },
      },
    ],
  })
  assert.throws(
    () => plateStore.addLoadV7(1, { kind: 'strain', member: 2, eps: [1e-3, 0, 0] }),
    /纯弯板/,
  )
})

test('ignored 温度 / 应变荷载：显式忽略可写入，非布尔 / 非温度应变拒绝', () => {
  const store = harness({
    nextId: 3,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 0, 4] },
      { id: 4, coords: [0, 0, 4] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' },
      {
        id: 2,
        kind: 'surface',
        joints: [1, 2, 3, 4],
        sectionId: 'sec-2',
        surface: { behavior: 'plate' },
      },
    ],
    surfaceSections: [rectSurfaceSection('sec-2', '板 150', C30.id, 0.15)],
    patterns: [{ id: 1, name: 'DL', kind: 'dead', loads: [] }],
  })
  // 没有 ignored 时纯弯板应变仍在 store 入口拒绝；显式忽略才允许写入。
  assert.throws(
    () => store.addLoadV7(1, { kind: 'strain', member: 2, eps: [1e-3, 0, 0] }),
    /纯弯板/,
  )
  assert.equal(
    store.addLoadV7(1, { kind: 'strain', member: 2, eps: [1e-3, 0, 0], ignored: true }),
    0,
  )
  assert.equal(
    store.addLoadV7(1, {
      kind: 'temperature',
      member: 2,
      dtUniform: 10,
      alpha: 1.2e-5,
      ignored: true,
    }),
    1,
  )
  assert.equal(
    store
      .patternsV8()[0]
      ?.loads.every(
        (load) =>
          (load.kind === 'temperature' || load.kind === 'strain') && load.ignored === true,
      ),
    true,
  )

  assert.throws(
    () =>
      store.addLoadV7(1, {
        kind: 'temperature',
        member: 1,
        dtUniform: 10,
        alpha: 1.2e-5,
        ignored: 'yes',
      } as unknown as Parameters<typeof store.addLoadV7>[1]),
    /必须是布尔值/,
  )
  assert.throws(
    () =>
      store.addLoadV7(1, {
        kind: 'line',
        member: 1,
        direction: 'local-v',
        q: -1000,
        ignored: true,
      } as unknown as Parameters<typeof store.addLoadV7>[1]),
    /不支持 ignored/,
  )
})

test('编组 v7：jointIds 去重升序；悬空结点 / resolved 组带 jointIds 拒绝', () => {
  const store = harness({ nextId: 3 })
  const id = store.addGroupV8({
    kind: 'user',
    name: '节点组',
    membership: 'explicit',
    jointIds: [2, 1, 2],
    attributes: {},
  })
  assert.deepEqual(store.getGroupV8(id)?.jointIds, [1, 2])
  assert.throws(
    () => store.addGroupV8({ kind: 'user', name: 'x', membership: 'explicit', jointIds: [99], attributes: {} }),
    /不存在/,
  )
  assert.throws(
    () => store.addGroupV8({ kind: 'user', name: 'x', jointIds: [1], attributes: {} }),
    /explicit/,
  )
  assert.equal(store.undo(), true)
  assert.equal(store.getGroupV8(id), undefined)
})

test('刚性连接 v7：master / slave 是 joint id；自连接与重复对拒绝', () => {
  const store = harness({ nextId: 3 })
  const id = store.addRigidLinkV8({ master: 1, slave: 2, dofs: 0b111111 })
  assert.deepEqual(
    store.rigidLinksV8().map((link) => [link.id, link.master, link.slave]),
    [[id, 1, 2]],
  )
  assert.throws(() => store.addRigidLinkV8({ master: 1, slave: 1 }), /同一个结点/)
  assert.throws(() => store.addRigidLinkV8({ master: 2, slave: 1 }), /已有刚性连接/)
  assert.equal(store.removeRigidLinkV7(id), true)
  assert.equal(store.rigidLinksV8().length, 0)
  assert.equal(store.undo(), true)
  assert.equal(store.rigidLinksV8().length, 1)
})

/* ────────────── 10 万构件：编辑不再整份换算 ────────────── */

/** 生成 10 万根互不共享结点的框架构件（v7 文档；不经 v6 迁移）。 */
function hugeV7Document(memberCount: number): ProjectDocumentV8 {
  const joints: { readonly id: number; readonly coords: Point3 }[] = []
  const members: ProjectDocumentV8['members'][number][] = []
  for (let index = 0; index < memberCount; index += 1) {
    const first = 2 * index + 1
    const second = first + 1
    joints.push({ id: first, coords: [index * 2, 0, 0] })
    joints.push({ id: second, coords: [index * 2 + 1, 0, 0] })
    members.push({
      id: index + 1,
      kind: 'frame',
      joints: [first, second],
      sectionId: 'sec-1',
    })
  }
  return v7Document({
    nextId: memberCount + 1,
    nextJointId: 2 * memberCount + 1,
    joints,
    members,
  })
}

test('10 万构件：一次 v7 构件编辑 = 1 次派生（无整份换算可走）', () => {
  const store = StructModelStore.from(hugeV7Document(100_000))
  const targetId = 1
  const [firstJoint] = store.memberJoints(targetId) ?? []
  assert.notEqual(firstJoint, undefined)
  const originalSecond =
    store.memberJoints(targetId)?.at(-1)
  assert.notEqual(originalSecond, undefined)
  if (firstJoint === undefined || originalSecond === undefined) return

  const derivationsBefore = derivationCallCount()
  // 移动端点：新建一个结点并改引用（v7 原生，不经过 v6 视图）。
  const moved = store.addJoint([0.5, 0.5, 0])
  store.updateMemberV8(targetId, { joints: [firstJoint, moved] })
  assert.equal(
    derivationCallCount() - derivationsBefore,
    1,
    '一次构件几何编辑只派生一次',
  )
  assert.deepEqual(store.memberJoints(targetId), [firstJoint, moved])
})
