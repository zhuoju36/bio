/**
 * 变换 / 复制 / 阵列 / 镜像的 **v7 joints 原生**行为（P20）。
 *
 * 锁住的决策点（与旧的 v6 坐标簇路径相反）：
 *
 *  - 变换直接在 `#doc` 的 `joints` 上工作：非共享 joint 的 id 不变；
 *  - 共享 joint 按 `splitJoint` 语义拆开：**未选中引用保留原 joint id**，
 *    选中引用拿新 joint id（未选中的构件不被拖动）；
 *  - `targets.jointIds` 精确选中结点（不按坐标换算），显式选中 = 全部引用一起动；
 *  - 内部连接点（interiorJoints）不满足"仍在杆上 / 段内"时整批拒绝；
 *  - 复制 / 阵列 / 镜像的副本从 `nextJointId` 发新号，批内共享端点复用同一个
 *    新 joint；副本不复用原文档的 joint；
 *  - 一条命令 = 一步撤销，撤销恢复**原 v7 文档**（joint id 逐字段稳定）；
 *  - 10 万构件一次编辑 = 0 次整份 v6→v7 换算、1 次派生。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_V7 } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMemberV7,
  Joint,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

import {
  StructModelStore,
  derivationCallCount,
  v6EditConversionCount,
} from './store.ts'
import type { TransformCommand } from './store.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

const ANALYSIS_CONFIG = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
} as const

function frame(id: number, joints: readonly number[]): DocumentMemberV7 {
  return { id, kind: 'frame', joints, sectionId: SECTION.id, materialId: C30.id }
}

/** 门式刚架（v7 直接构造）：joint 2 / 3 是柱顶与梁端的**共享**结点。 */
function portalV7(): ProjectDocumentV7 {
  return {
    formatVersion: FORMAT_VERSION_V7,
    guid: newGuid(),
    name: 'joints 原生变换',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [6, 0, 4] },
      { id: 4, coords: [6, 0, 0] },
    ],
    members: [frame(1, [1, 2]), frame(2, [2, 3]), frame(3, [3, 4])],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
  }
}

const translate = (
  targets: TransformCommand['targets'],
  delta: readonly [number, number, number],
  mode?: TransformCommand['mode'],
): TransformCommand => ({
  kind: 'translate',
  targets,
  delta,
  ...(mode === undefined ? {} : { mode }),
})

function jointCoords(store: StructModelStore, id: number): readonly number[] | undefined {
  return store.getJoint(id)?.coords
}

/* ─────────────────────── joint id 稳定性 ─────────────────────── */

/** 捕获可操作错误消息（`assert.throws` 不返回错误对象）。 */
function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

test('auto：只选梁 → 两端共享结点拆开，未选中构件保留原 joint', () => {
  const store = StructModelStore.from(portalV7())
  const before = structuredClone(store.documentV7())
  const result = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 1]))
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.splitNodes, 2, '梁两端都与柱共享')

  // 选中引用拿新 joint（5 / 6，按 nextJointId 顺序），梁仍引用这两个新身份。
  assert.deepEqual(store.memberJoints(2), [5, 6])
  assert.deepEqual(jointCoords(store, 5), [0, 0, 5])
  assert.deepEqual(jointCoords(store, 6), [6, 0, 5])
  // 未选中的柱 1 / 3 保留原 joint 2 / 3（坐标不动）——没有被拖动。
  assert.deepEqual(store.memberJoints(1), [1, 2])
  assert.deepEqual(store.memberJoints(3), [3, 4])
  assert.deepEqual(jointCoords(store, 2), [0, 0, 4])
  assert.deepEqual(jointCoords(store, 3), [6, 0, 4])
  // 非共享 joint（1 / 4）的 id 与坐标都不变。
  assert.deepEqual(jointCoords(store, 1), [0, 0, 0])
  assert.deepEqual(jointCoords(store, 4), [6, 0, 0])

  // 一步撤销：joint id 逐字段恢复（新 joint 消失、引用回到 2 / 3）。
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV7(), before)
  assert.deepEqual(store.memberJoints(2), [2, 3])
})

test('auto：只选柱（一端共享）→ 只拆开共享端，另一端 id 不变', () => {
  const store = StructModelStore.from(portalV7())
  const result = store.transformSelection(translate({ memberIds: [1] }, [0, 0, 1]))
  assert.equal(result.counts.splitNodes, 1, '只有 joint 2 与梁共享')
  // joint 1 只被柱引用 → 整体移动、id 不变。
  assert.deepEqual(store.memberJoints(1), [1, 5])
  assert.deepEqual(jointCoords(store, 1), [0, 0, 1])
  assert.deepEqual(jointCoords(store, 5), [0, 0, 5])
  // 未选中的梁保留原 joint 2。
  assert.deepEqual(store.memberJoints(2), [2, 3])
  assert.deepEqual(jointCoords(store, 2), [0, 0, 4])
})

test('targets.jointIds：按 id 精确选中，显式选中 = 全部引用一起动', () => {
  const store = StructModelStore.from(portalV7())
  const result = store.transformSelection(translate({ jointIds: [2] }, [0, 0, 1]))
  assert.equal(result.counts.splitNodes, 0)
  assert.deepEqual(store.memberJoints(1), [1, 2])
  assert.deepEqual(store.memberJoints(2), [2, 3])
  assert.deepEqual(jointCoords(store, 2), [0, 0, 5])
  assert.match(
    errorMessage(() => store.transformSelection(translate({ jointIds: [99] }, [0, 0, 1]))),
    /不存在的结点 99/,
  )
})

/* ─────────────── 内部连接点：整根动可以，拽一端拒绝 ─────────────── */

function interiorDocument(): ProjectDocumentV7 {
  return {
    ...portalV7(),
    nextId: 2,
    nextJointId: 4,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [3, 0, 0] },
    ],
    members: [{ ...frame(1, [1, 2]), interiorJoints: [3] }],
    analysisConfig: ANALYSIS_CONFIG,
  }
}

test('内部连接点：整根刚性移动保持 id / 杆上位置；拽一端让内部点偏离 → 整批拒绝', () => {
  const store = StructModelStore.from(interiorDocument())
  const before = structuredClone(store.documentV7())
  const moved = store.transformSelection(translate({ memberIds: [1] }, [0, 0, 1]))
  assert.equal(moved.counts.members, 1)
  assert.deepEqual(store.memberInteriorJoints(1), [3], '内部连接点 id 不变')
  assert.deepEqual(jointCoords(store, 3), [3, 0, 1])
  assert.deepEqual(store.memberJoints(1), [1, 2])

  // 只拽 i 端：内部点仍留在 (3,0,1)，不再落在新杆线上 → v7 校验拒绝。
  const steps = store.commands.size
  assert.throws(
    () => store.transformSelection(translate({ jointIds: [1] }, [0, 1, 0], 'detach')),
    /内部连接点|interior-joint-not-on-member|被拒绝/,
  )
  assert.equal(store.commands.size, steps, '拒绝的变换不占撤销步')
  assert.deepEqual(store.memberJoints(1), [1, 2])
  assert.notDeepEqual(store.documentV7(), before, '前面那次整根移动仍然有效')
})

/* ─────────────────────── 复制 / 阵列 / 镜像的 joint ─────────────────────── */

test('clone：副本从 nextJointId 发新号，批内共享端点复用同一个新 joint', () => {
  const store = StructModelStore.from(portalV7())
  const beforeJointIds = new Set(store.joints().map((joint) => joint.id))
  const result = store.cloneSelection({
    targets: { memberIds: [1, 2] },
    transform: { kind: 'translate', delta: [0, 1, 0] },
  })
  assert.equal(result.counts.members, 2)
  // 构件 1 / 2 共享 joint 2 → 副本共享同一个新 joint（不是各建一个）。
  const copies = store.documentV7().members.filter((member) => member.id > 3)
  assert.equal(copies.length, 2)
  const copy1 = copies.find((member) => member.id === 4)
  const copy2 = copies.find((member) => member.id === 5)
  assert.ok(copy1 !== undefined && copy2 !== undefined)
  assert.equal(copy1.joints[1], copy2.joints[0], '副本在共享端点复用同一个新 joint')
  assert.ok(
    copy1.joints.every((jointId) => !beforeJointIds.has(jointId)),
    '副本不复用原文档的 joint id',
  )
  const coords = copy1.joints.map((jointId) => store.getJoint(jointId)?.coords)
  assert.deepEqual(coords, [
    [0, 1, 0],
    [0, 1, 4],
  ])
  // 一步撤销恢复 nextJointId 与全部新 joint。
  assert.equal(store.undo(), true)
  assert.equal(store.joints().length, 4)
})

test('clone：零偏移时副本仍有独立 joint id（不把原件端点变成同一个结点）', () => {
  const store = StructModelStore.from(portalV7())
  const result = store.cloneSelection({ targets: { memberIds: [2] } })
  assert.equal(result.counts.mergedNodes, 2, '坐标重合照旧计入 mergedNodes warning')
  const original = store.memberJoints(2)
  const copy = store.documentV7().members.find((member) => member.id === 4)
  assert.ok(copy !== undefined)
  assert.deepEqual(original, [2, 3])
  assert.notDeepEqual(copy.joints, original, '副本不复用原 joint')
  // 移动副本的一个端点不会拖动原件。
  const copyJoint = copy.joints[0]
  assert.notEqual(copyJoint, undefined)
  if (copyJoint === undefined) return
  store.transformSelection(translate({ jointIds: [copyJoint] }, [0, 0, 1]))
  assert.deepEqual(jointCoords(store, 2), [0, 0, 4], '原件 joint 坐标不动')
})

test('array：线性阵列每份副本的结点坐标与构件引用正确', () => {
  const store = StructModelStore.from(portalV7())
  const result = store.arraySelection({
    memberIds: [2],
    kind: 'linear',
    direction: [0, 1, 0],
    spacing: 1,
    count: 2,
  })
  assert.equal(result.counts.members, 2)
  const copies = store.documentV7().members.filter((member) => member.id > 3)
  assert.equal(copies.length, 2)
  for (const [index, copy] of copies.entries()) {
    const coords = copy.joints.map((jointId) => store.getJoint(jointId)?.coords)
    assert.deepEqual(coords, [
      [0, index + 1, 4],
      [6, index + 1, 4],
    ])
  }
  assert.equal(store.undo(), true)
  assert.equal(store.joints().length, 4, '一步撤销删掉所有副本 joint')
})

test('mirror：副本 joint 坐标按平面反射，frame 的 i/j 交换只改引用顺序', () => {
  const store = StructModelStore.from(portalV7())
  const result = store.mirrorCopySelection({
    targets: { memberIds: [2] },
    plane: { point: [0, 0, 0], normal: [1, 0, 0] },
  })
  assert.equal(result.counts.members, 1)
  const copy = store.documentV7().members.find((member) => member.id === 4)
  assert.ok(copy !== undefined)
  const coords = copy.joints.map((jointId) => store.getJoint(jointId)?.coords)
  // 原件 (0,0,4)→(6,0,4)；镜像后 j 端先、i 端后（交换 i/j）。
  assert.deepEqual(coords, [
    [-6, 0, 4],
    [0, 0, 4],
  ])
  assert.deepEqual(store.memberJoints(2), [2, 3], '原件引用逐位不变')
})

/* ─────────────────────── 10 万构件：0 换算 / 1 派生 ─────────────────────── */

function hugeV7Document(memberCount: number): ProjectDocumentV7 {
  const joints: Joint[] = []
  const members: DocumentMemberV7[] = []
  for (let index = 0; index < memberCount; index += 1) {
    const first = index * 2 + 1
    const second = first + 1
    joints.push(
      { id: first, coords: [index * 2, 0, 0] },
      { id: second, coords: [index * 2 + 1, 0, 0] },
    )
    members.push(frame(index + 1, [first, second]))
  }
  return {
    ...portalV7(),
    nextId: memberCount + 1,
    nextJointId: memberCount * 2 + 1,
    joints,
    members,
  }
}

test('10 万构件：一次变换 = 0 次整份 v6→v7 换算、1 次派生', () => {
  const store = StructModelStore.from(hugeV7Document(100_000))
  const conversionsBefore = v6EditConversionCount()
  const derivationsBefore = derivationCallCount()
  const result = store.transformSelection(translate({ memberIds: [1] }, [0, 0, 1]))
  assert.equal(result.counts.members, 1)
  assert.deepEqual(store.memberJoints(1), [1, 2])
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
})
