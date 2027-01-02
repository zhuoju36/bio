import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructModelStore } from './store.ts'
import type { StructModel } from './model.ts'
import { materialOf, rectFrameSection } from './test-support.ts'

/** 一根 6 m 悬臂梁：joint 1 = 根端，joint 2 = 端部。 */
function frameDocument(): StructModel {
  return {
    name: '节点附加质量',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
  }
}

test('Joint.mass：setJointMass 写结点属性、可撤销；与支座 / 局部系互不覆盖', () => {
  const store = new StructModelStore(frameDocument())
  store.setJointMass(2, [1000, 0, 0, 0, 5, 0])
  assert.deepEqual(store.documentV8().joints.find((joint) => joint.id === 2)?.mass, [
    1000, 0, 0, 0, 5, 0,
  ])

  store.setJointSupport(2, { preset: 'fixed' })
  store.setJointCsys(2, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })
  store.setJointName(2, '设备层')
  const joint = store.documentV8().joints.find((candidate) => candidate.id === 2)
  assert.deepEqual(joint?.mass, [1000, 0, 0, 0, 5, 0], '改其它结点属性不能丢掉 mass')
  assert.equal(joint?.support?.preset, 'fixed')
  assert.equal(joint?.name, '设备层')

  store.setJointMass(2, undefined)
  assert.equal(
    store.documentV8().joints.find((candidate) => candidate.id === 2)?.mass,
    undefined,
  )
  store.undo()
  assert.deepEqual(store.documentV8().joints.find((candidate) => candidate.id === 2)?.mass, [
    1000, 0, 0, 0, 5, 0,
  ])
})

test('Joint.mass：非法分量 / 全零 / 长度不对显式拒绝，不改文档', () => {
  const store = new StructModelStore(frameDocument())
  const before = JSON.stringify(store.documentV8())
  for (const bad of [
    [1, -1, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0],
    [1, 0, 0] as unknown as readonly [number, number, number, number, number, number],
    [Number.NaN, 0, 0, 0, 0, 0],
  ]) {
    // 断言说明：本用例故意构造非法分量 / 长度，运行时守卫必须拒绝。
    assert.throws(() => store.setJointMass(2, bad as never), /joint-mass-/)
  }
  assert.equal(JSON.stringify(store.documentV8()), before)
})

test('Joint.mass：复制结点时随 copySupports 一起复制；关掉时副本不带质量', () => {
  const store = new StructModelStore(frameDocument())
  store.setJointMass(2, [1000, 0, 0, 0, 0, 0])
  const copied = store.cloneSelection({
    targets: { memberIds: [1] },
    options: { copySupports: true, copyLoads: false },
  })
  assert.ok(copied.counts.members > 0)
  const masses = store.documentV8().joints.filter((joint) => joint.mass !== undefined)
  assert.equal(masses.length, 2, '原件与副本各一份结点质量')

  const store2 = new StructModelStore(frameDocument())
  store2.setJointMass(2, [1000, 0, 0, 0, 0, 0])
  store2.cloneSelection({
    targets: { memberIds: [1] },
    options: { copySupports: false, copyLoads: false },
  })
  assert.equal(
    store2.documentV8().joints.filter((joint) => joint.mass !== undefined).length,
    1,
    'copySupports=false 时副本是自由结点且不带质量',
  )
})

test('Joint.mass：setJointMass 深拷贝调用方数组并规范化 -0（B3-L1）', () => {
  const store = new StructModelStore(frameDocument())
  const input: [number, number, number, number, number, number] = [1000, -0, 0, -0, 5, 0]
  store.setJointMass(2, input)

  // 调用方事后修改原数组不得污染文档快照或撤销历史。
  input[0] = 9999
  input[4] = 888
  const stored = store.documentV8().joints.find((joint) => joint.id === 2)?.mass
  assert.ok(stored !== undefined)
  assert.notEqual(stored, input, '不能直接保存调用方数组引用')
  assert.deepEqual(stored, [1000, 0, 0, 0, 5, 0])
  assert.equal(Object.is(stored[1], 0), true, '-0 必须规范化为 +0')
  assert.equal(Object.is(stored[3], 0), true, '-0 必须规范化为 +0')

  // 清除再撤销后，恢复的仍是独立拷贝的原始数值。
  store.setJointMass(2, undefined)
  assert.equal(store.undo(), true)
  const restored = store.documentV8().joints.find((joint) => joint.id === 2)?.mass
  assert.deepEqual(restored, [1000, 0, 0, 0, 5, 0])
  assert.equal(Object.is(restored?.[1], 0), true)
})
