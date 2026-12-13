/**
 * 一等轴线对象的 **store 变更与 undo** 测试（ADR-0070 M0）。
 *
 * 钉住：
 *  - add / update / remove 各算**一条**撤销步，undo / redo 同时回退 `axes` 与
 *    `nextAxisId` 水位线（逐字段）；
 *  - 删除轴线**不级联**任何构件 / 结点；
 *  - 非法曲线在写入口被同一份 `validateAxes` 拒绝：零写入、不占撤销步；
 *  - 轴线不参与派生：含 / 不含轴线的文档派生结果逐字段一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_V8,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  ProjectDocumentV8,
  StructAxis,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from './store.ts'

const C30: StructMaterial = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3e7, nu: 0.2, density: 25 },
}

const SECTION: FrameSection = {
  id: 'sec-1',
  name: '300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }],
}

const LINE: StructAxis['curve'] = {
  kind: 'line',
  start: [0, 0, 0],
  end: [6, 0, 0],
}

const ARC: StructAxis['curve'] = {
  kind: 'arc',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 3,
  startAngle: 0,
  endAngle: Math.PI / 2,
}

const NURBS: StructAxis['curve'] = {
  kind: 'nurbs-curve',
  degree: 2,
  controlPoints: [
    [0, 0, 0],
    [3, 3, 0],
    [6, 0, 0],
  ],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

/** 一根梁 (0,0,0)–(6,0,0)：joint 1 / 2，构件 1。 */
function v8Document(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: newGuid(),
    name: '轴线 store',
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
  return StructModelStore.from(v8Document(overrides))
}

test('addAxis：分配 id = nextAxisId、水位线前进；undo / redo 同时回退两者', () => {
  const store = harness({ axes: [], nextAxisId: 1 })
  const before = store.documentV8()
  const axis = store.addAxis({ name: 'A1', curve: LINE })

  assert.deepEqual(axis, { id: 1, name: 'A1', curve: LINE })
  assert.deepEqual(store.axes(), [{ id: 1, name: 'A1', curve: LINE }])
  assert.equal(store.documentV8().nextAxisId, 2, '水位线前进到 id+1')
  assert.equal(store.commands.size, 1, '一次 addAxis = 一条撤销步')
  const afterAdd = store.documentV8()

  assert.equal(store.undo(), true)
  assert.equal(store.documentV8(), before, 'undo 恢复原文档对象')
  assert.deepEqual(store.documentV8().axes, [])
  assert.equal(store.documentV8().nextAxisId, 1, '水位线一起回退')

  assert.equal(store.redo(), true)
  assert.deepEqual(store.documentV8(), afterAdd, 'redo 恢复 axis + 水位线')
  assert.deepEqual(store.documentV8().axes, [{ id: 1, name: 'A1', curve: LINE }])
  assert.equal(store.documentV8().nextAxisId, 2)
})

test('addAxis：水位线缺省时按 max(id)+1 推导，连续新增不重号', () => {
  const store = harness()
  assert.equal(store.documentV8().nextAxisId, undefined, '夹具本身没有水位线字段')

  const first = store.addAxis({ curve: LINE })
  const second = store.addAxis({ curve: NURBS })
  assert.equal(first.id, 1)
  assert.equal(second.id, 2)
  assert.equal(store.documentV8().nextAxisId, 3)
  assert.deepEqual(store.axes().map((axis) => axis.id), [1, 2])

  // 删除后不回退水位线：下一次分配继续往后走，已删除的 id 不复用。
  store.removeAxis(1)
  assert.equal(store.documentV8().nextAxisId, 3)
  const third = store.addAxis({ curve: ARC })
  assert.equal(third.id, 3, '删除的 id 1 不复用')
  assert.deepEqual(store.axes().map((axis) => axis.id), [2, 3])
})

test('updateAxis：改 curve / name / visible；undo / redo 逐字段一致', () => {
  const store = harness()
  store.addAxis({ name: 'A1', curve: LINE })
  const beforeUpdate = store.documentV8()

  const updated = store.updateAxis(1, { name: 'A1-改', curve: NURBS, visible: false })
  assert.deepEqual(updated, { id: 1, name: 'A1-改', curve: NURBS, visible: false })
  assert.deepEqual(store.getAxis(1), updated)
  assert.equal(store.commands.size, 2, 'add 一条 + update 一条')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), beforeUpdate, 'undo 回到 update 之前')
  assert.deepEqual(store.getAxis(1), { id: 1, name: 'A1', curve: LINE })
  assert.equal(store.documentV8().nextAxisId, 2, 'update 不动水位线')

  assert.equal(store.redo(), true)
  assert.deepEqual(store.getAxis(1), updated)
})

test('removeAxis：一条撤销步，不级联任何构件 / 结点', () => {
  const store = harness()
  store.addAxis({ name: 'A1', curve: LINE })
  const beforeRemove = store.documentV8()
  const memberCount = beforeRemove.members.length
  const jointCount = beforeRemove.joints.length

  const removed = store.removeAxis(1)
  assert.deepEqual(removed, { id: 1, name: 'A1', curve: LINE })
  assert.deepEqual(store.axes(), [])
  assert.equal(store.documentV8().nextAxisId, 2, '删除不回退水位线')
  assert.equal(store.documentV8().members.length, memberCount, '构件不被级联删除')
  assert.equal(store.documentV8().joints.length, jointCount, '结点不被级联删除')
  assert.deepEqual(
    store.documentV8().members.map((member) => member.id),
    [1],
    '构件内容逐字段不变',
  )

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), beforeRemove, 'undo 恢复被删轴线与水线')
  assert.deepEqual(store.getAxis(1), { id: 1, name: 'A1', curve: LINE })
  assert.equal(store.redo(), true)
  assert.deepEqual(store.axes(), [])
})

test('非法曲线在 store 写入口被拒绝：零写入、不占撤销步', () => {
  const store = harness({ axes: [], nextAxisId: 1 })
  const before = store.documentV8()
  const size = store.commands.size

  assert.throws(
    () => store.addAxis({ curve: { kind: 'line', start: [Number.NaN, 0, 0], end: [6, 0, 0] } }),
    /axis-curve-invalid/,
  )
  assert.throws(
    () =>
      store.addAxis({
        curve: { kind: 'spline' } as unknown as StructAxis['curve'],
      }),
    /axis-curve-unsupported/,
  )
  assert.equal(store.documentV8(), before, '失败不改文档（同一份内部对象）')
  assert.deepEqual(store.axes(), [])
  assert.equal(store.commands.size, size, '失败不占撤销步')

  // 合法写入后用 updateAxis 写坏曲线：同样被拒且不动现有轴线。
  store.addAxis({ curve: LINE })
  const beforeUpdate = store.documentV8()
  const sizeAfterAdd = store.commands.size
  assert.throws(
    () => store.updateAxis(1, { curve: { kind: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 0, startAngle: 0, endAngle: 1 } }),
    /axis-curve-invalid/,
  )
  assert.equal(store.documentV8(), beforeUpdate)
  assert.deepEqual(store.getAxis(1), { id: 1, curve: LINE })
  assert.equal(store.commands.size, sizeAfterAdd)
})

test('updateAxis / removeAxis：不存在的 id 与空补丁显式拒绝，不占撤销步', () => {
  const store = harness()
  store.addAxis({ curve: LINE })
  const size = store.commands.size

  assert.throws(() => store.updateAxis(99, { name: 'X' }), /不存在/)
  assert.throws(() => store.removeAxis(99), /不存在/)
  assert.throws(() => store.updateAxis(1, {}), /至少需要给出/)
  assert.throws(() => store.updateAxis(1, { visible: 'yes' as unknown as boolean }), /布尔值/)
  assert.equal(store.commands.size, size, '被拒调用不占撤销步')
  assert.deepEqual(store.axes().map((axis) => axis.id), [1])
})

test('轴线不参与派生：含 / 不含轴线的文档派生结果逐字段一致', () => {
  const withoutAxes = StructModelStore.from(v8Document())
  const withAxes = StructModelStore.from(
    v8Document({
      axes: [
        { id: 1, name: 'A1', curve: LINE },
        { id: 2, name: 'A2', curve: NURBS },
      ],
      nextAxisId: 3,
    }),
  )
  assert.equal(validateProjectDocumentV8(withAxes.documentV8()).ok, true, '含轴线文档合法')

  const baseline = withoutAxes.derive()
  const derived = withAxes.derive()
  assert.equal(derived.model.nodes.length, baseline.model.nodes.length, '结点数一致')
  assert.equal(derived.model.elements.length, baseline.model.elements.length, '单元数一致')
  assert.deepEqual(derived.model, baseline.model, '派生 IR 逐字段一致（轴线不进 IR）')

  // 已经派生过的仓库再加轴线：模型仍是同一份（不重算、不改变结果）。
  const store = StructModelStore.from(v8Document())
  const before = store.derive().model
  store.addAxis({ name: 'A1', curve: LINE })
  assert.deepEqual(store.derive().model, before, '加轴线后派生结果不受影响')
})
