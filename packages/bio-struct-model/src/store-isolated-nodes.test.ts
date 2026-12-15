/**
 * 孤立结点（点画锚点）在**模型仓库**里的生命周期——v7 口径。
 *
 * v7 取消了 `TestDocument.isolatedNodes`：**没有被任何文档实体引用的 joint
 * 就是孤立结点**（见 ADR-0017 三层数据与 P21 迁移计划）。所以本文件从
 * `addIsolatedNode` / `removeIsolatedNode`（v6 入口，已删除）迁到 v7 的
 * `addJoint` / `removeJoint` / `addJoints`，锁住同一批用户可见的顺序与粒度：
 *
 *  - 新建 / 删除孤立结点各是一条命令，撤销回到命令前（joint id 与 nextJointId
 *    一起恢复）；
 *  - 删除后撤销要**插回原下标**（`joints` 的顺序对用户可见）；
 *  - 新建构件时复用同坐标的既有结点必须与新建落在**同一条命令**里：
 *    按一次撤销 → 构件消失、结点重新变成无引用；
 *  - `documentV8()` → `from()` 往返不能丢字段（丢了会在存盘/打开后消失）。
 *
 * 孤立结点**不进派生 IR**：这里同时钉住"加了结点之后 `derive().model.nodes`
 * 不变"，避免有人顺手把它塞进 IR 让求解器矩阵奇异。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates, CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  Joint,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { addMemberFromCoords, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/** 一根梁 (0,0,0)–(6,0,0)，可派生。 */
function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '点画',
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
    cableSections: [],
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

/** 打开基础文档，再按 v7 原生入口补几个无引用结点（一条命令）。 */
function storeWith(nodes: readonly Point3[]): StructModelStore {
  const store = StructModelStore.from(baseDocument())
  if (nodes.length > 0) store.addJoints(nodes)
  return store
}

/** v7 的"孤立结点"：没有任何文档实体（构件 / 支座 / 荷载 / 编组 / 刚性连接）引用。 */
function isolatedJoints(store: StructModelStore): readonly Joint[] {
  return store.documentV8().joints.filter((joint) => store.jointReferences(joint.id).length === 0)
}

/** 孤立结点的坐标（按 `joints` 文档顺序）。 */
function isolatedCoords(store: StructModelStore): readonly Point3[] {
  return isolatedJoints(store).map((joint) => joint.coords)
}

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('addJoint：写入文档、返回 id，一次 undo 回到没有该结点（id 与水位线一起恢复）', () => {
  const store = StructModelStore.from(baseDocument())
  assert.deepEqual(isolatedCoords(store), [], '基础文档的两个端点都有构件引用')
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  const id = store.addJoint([0, 3, 0])
  assert.ok(Number.isInteger(id) && id > 0)
  assert.deepEqual(store.getJoint(id)?.coords, [0, 3, 0])
  assert.deepEqual(isolatedCoords(store), [[0, 3, 0]])
  assert.equal(store.documentV8().joints.length, before.joints.length + 1)
  assert.equal(store.commands.size, stepsBefore + 1, '新建结点 = 一步撤销')

  assert.equal(store.undo(), true)
  // 撤销后连水位线一起消失：文档与调用前逐字段一致。
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.getJoint(id), undefined)

  assert.equal(store.redo(), true)
  assert.deepEqual(store.getJoint(id)?.coords, [0, 3, 0])
})

test('addJoint：同一坐标吸附既有结点（不占撤销步）；坏坐标在入口拒绝', () => {
  const store = storeWith([[0, 3, 0]])
  const existing = isolatedJoints(store)[0]
  assert.ok(existing !== undefined)
  const stepsBefore = store.commands.size
  const jointsBefore = store.documentV8().joints.length

  // 容差内（1e-6 m）视为同一结点：v7 的坐标只有一种身份，不产生重复 joint。
  assert.equal(store.addJoint([0, 3, 0.0000001]), existing.id)
  assert.equal(store.commands.size, stepsBefore, '吸附不占撤销步')
  assert.equal(store.documentV8().joints.length, jointsBefore)

  // 与梁的 i 端 (0,0,0) 重合：吸附到那个端点 joint（同一坐标不能有两个身份）。
  const endpointJoint = store.jointAt([0, 0, 0])
  assert.ok(endpointJoint !== undefined)
  assert.equal(store.addJoint([0, 0, 0]), endpointJoint.id)

  assert.throws(() => store.addJoint([Number.NaN, 0, 0]), /3 个有限数/)
  assert.deepEqual(store.documentV8().joints.length, jointsBefore, '失败的调用不改文档')
})

test('removeJoint：按下标删除；撤销插回原下标（顺序可见）', () => {
  const store = storeWith([
    [0, 3, 0],
    [3, 3, 0],
    [6, 3, 0],
  ])
  const before = structuredClone(store.documentV8())
  const ids = isolatedJoints(store).map((joint) => joint.id)
  assert.equal(ids.length, 3)
  const middle = ids[1]
  assert.ok(middle !== undefined)

  store.removeJoint(middle)
  assert.deepEqual(isolatedCoords(store), [
    [0, 3, 0],
    [6, 3, 0],
  ])
  assert.equal(store.undo(), true)
  assert.deepEqual(
    store.documentV8().joints,
    before.joints,
    '撤销必须插回原下标，不能追加到末尾',
  )
  assert.throws(() => store.removeJoint(9999), /结点 9999 不存在/)
  assert.throws(() => store.removeJoint(-1), /正整数结点 id/)
})

test('removeJoint：仍被 Link / 刚性连接 / 编组引用时整条拒绝（不占撤销步）', () => {
  const point: Point3 = [0, 3, 0]
  // v6 坐标形状构造：`links` / `rigidLinks` / `groups.nodeRefs` 在构造时落到
  // 同一个 joint 身份上（按坐标先到先得），正好用来验证 v7 的引用守卫。
  const store = StructModelStore.from(documentV8FromCoordinates({
    ...baseDocumentV6(),
    nextId: 11,
    isolatedNodes: [point],
    links: [{ id: 8, positions: [point, [6, 3, 0]], stiffness: [0, 0, 1e6, 0, 0, 0] }],
    rigidLinks: [{ id: 9, positions: [point, [6, 0, 0]], dofs: 7 }],
    groups: [
      {
        id: 10,
        kind: 'point',
        name: '锚点组',
        membership: 'explicit',
        nodeRefs: [point],
        attributes: {},
      },
    ],
  }).document)
  const joint = store.jointAt(point)
  assert.ok(joint !== undefined)
  const before = structuredClone(store.documentV8())
  assert.throws(
    () => store.removeJoint(joint.id),
    (error: unknown) =>
      error instanceof Error &&
      /构件 8 的 i 端点/.test(error.message) &&
      /刚性连接 9/.test(error.message) &&
      /编组 10/.test(error.message),
    '错误里必须点名全部引用方，用户才知道先删什么',
  )
  assert.deepEqual(store.documentV8(), before, '失败的删除不改文档')
  assert.equal(store.undo(), false, '失败的删除不占撤销步')

  // 解除引用后同一个结点可以删除；删除仍然可撤销（按原下标插回）。
  store.removeMember(8)
  store.removeRigidLinkV7(9)
  store.removeGroup(10)
  const jointsBeforeRemove = structuredClone(store.documentV8().joints)
  store.removeJoint(joint.id)
  assert.equal(
    isolatedJoints(store).some((candidate) => candidate.id === joint.id),
    false,
    '目标结点被删除',
  )
  store.undo()
  assert.deepEqual(store.documentV8().joints, jointsBeforeRemove, '撤销把结点按原下标插回')
})

test('新建构件复用被端点取代的已有结点：构件与"结点被引用"同一步撤销', () => {
  const store = storeWith([
    [0, 3, 0],
    [0, 3, 6],
  ])
  const before = structuredClone(store.documentV8())
  const left = store.jointAt([0, 3, 0])
  const right = store.jointAt([0, 3, 6])
  assert.ok(left !== undefined && right !== undefined)
  const stepsBefore = store.commands.size

  // 从 (0,3,0) 画一根梁到 (0,3,6)：两端各有一个无引用结点，构件直接引用它们。
  const created = addMemberFromCoords(store, {
    kind: 'frame',
    sectionId: SECTION.id,
    points: [
      [0, 3, 0],
      [0, 3, 6],
    ],
  })
  assert.equal(created, 2)
  assert.equal(store.commands.size, stepsBefore + 1, '建点 + 建构件 = 一步撤销')
  assert.deepEqual(
    store.memberV8(created)?.joints,
    [left.id, right.id],
    '复用已有结点身份，不重复建点',
  )
  assert.deepEqual(isolatedCoords(store), [], '两端都被构件引用')
  assert.equal(store.documentV8().members.length, 2)

  assert.equal(store.undo(), true)
  assert.deepEqual(
    store.documentV8().joints,
    before.joints,
    '一次撤销：构件消失、结点重新变成无引用（且身份不变）',
  )
  assert.equal(store.memberV8(created), undefined)
  assert.deepEqual(isolatedCoords(store), [
    [0, 3, 0],
    [0, 3, 6],
  ])
})

test('新建构件按坐标吸附：只复用重合的结点；显式 snap:false 保留原结点身份', () => {
  const store = storeWith([
    [0, 3, 0],
    [3, 5, 0],
  ])
  addMemberFromCoords(store, {
    kind: 'frame',
    sectionId: SECTION.id,
    points: [
      [0, 3, 0],
      [0, 3, 6],
    ],
  })
  assert.deepEqual(isolatedCoords(store), [[3, 5, 0]], '只复用重合的那一个')

  // 轴网生成 / 图纸提取不应因为坐标碰巧重合就改点画数据：显式 snap:false
  // 建一个同坐标的新结点身份，原孤立结点原样保留。
  const preserved = store.jointAt([3, 5, 0])
  assert.ok(preserved !== undefined)
  store.transaction('画梁（不吸附）', (tx) => {
    const joints = tx.addJoints(
      [
        [3, 5, 0],
        [6, 5, 0],
      ],
      { snap: false },
    )
    tx.addMemberV8({
      kind: 'frame',
      sectionId: SECTION.id,
      joints: joints.map((joint) => joint.id),
    })
  })
  assert.deepEqual(store.getJoint(preserved.id)?.coords, [3, 5, 0])
  assert.deepEqual(
    isolatedCoords(store),
    [[3, 5, 0]],
    '原孤立结点没有被动过，新构件引用的是新结点身份',
  )
})

test('孤立结点不进派生 IR：derive().model.nodes 不变（否则求解矩阵奇异）', () => {
  const without = StructModelStore.from(baseDocument())
  const withNodes = storeWith([[0, 3, 0]])
  const a = without.derive()
  const b = withNodes.derive()
  assert.equal(b.model.nodes.length, a.model.nodes.length)
  assert.deepEqual(b.model.elements, a.model.elements)
  assert.equal(b.model.nodes.length, 2, '一根梁只有两个结点')
})

test('documentV8 → from 往返保留无引用结点与 nextJointId（存盘/打开后不丢）', () => {
  const store = storeWith([
    [0, 3, 0],
    [1.5, 0, 0],
  ])
  const before = structuredClone(store.documentV8())
  const roundTrip = StructModelStore.from(before)
  assert.deepEqual(roundTrip.documentV8().joints, before.joints)
  assert.equal(roundTrip.documentV8().nextJointId, before.nextJointId)
  assert.deepEqual(isolatedCoords(roundTrip), [
    [0, 3, 0],
    [1.5, 0, 0],
  ])
  assert.deepEqual(
    isolatedCoords(StructModelStore.from(roundTrip.documentV8())),
    isolatedCoords(roundTrip),
    '二次往返仍然稳定',
  )
})

test('isProjectDocument 之外的"最小模型"也能带 isolatedNodes（迁移成无引用 joint）', () => {
  const store = new StructModelStore({
    name: '最小模型',
    members: baseDocumentV6().members,
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    isolatedNodes: [[0, 3, 0]],
  })
  assert.deepEqual(isolatedCoords(store), [[0, 3, 0]])
})
