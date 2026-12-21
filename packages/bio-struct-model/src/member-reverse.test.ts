/**
 * 构件节点顺序反转（`reverseMemberV8Definition`）：
 *  - 面只反转角点绕序；
 *  - 框架 / 索交换 i ↔ j，框架的端部语义字段（释放 / 偏心 / 塑性铰 / 变截面 /
 *    内部连接点）跟着换端，物理端条件不漂移；`beta` 保持；
 *  - 不支持 link / solid；纯函数不修改入参。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DocumentMemberV8 } from '@building-in-one/bio-struct-analysis'
import { reverseMemberV8Definition } from './store.ts'

test('反转框架：i/j、内部点、端部释放/偏移/塑性铰、变截面桩号全部换端', () => {
  const member: DocumentMemberV8 = {
    id: 7,
    kind: 'frame',
    name: 'B7',
    joints: [101, 201],
    interiorJoints: [151, 152],
    sectionId: 'sec-1',
    beta: 0.3,
    groupIds: [9],
    segments: 2,
    taperSegments: 3,
    offsets: { i: [1, 2, 3], j: [4, 5, 6] },
    releases: { i: ['rv'], j: ['rw'] },
    plasticHinge: { i: { my: 1, mz: 2 }, j: { my: 3, mz: 4 }, alpha: 0.02 },
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 'sec-a' },
        { at: 0.25, sectionId: 'sec-b' },
        { at: 1, sectionId: 'sec-c' },
      ],
    },
  }
  const reversed = reverseMemberV8Definition(member)
  assert.deepEqual(reversed.joints, [201, 101])
  assert.deepEqual(reversed.interiorJoints, [152, 151])
  assert.deepEqual(reversed.offsets, { i: [4, 5, 6], j: [1, 2, 3] })
  assert.deepEqual(reversed.releases, { i: ['rw'], j: ['rv'] })
  assert.deepEqual(reversed.plasticHinge, {
    i: { my: 3, mz: 4 },
    j: { my: 1, mz: 2 },
    alpha: 0.02,
  })
  assert.deepEqual(
    reversed.taper?.stations.map((station) => [station.at, station.sectionId]),
    [
      [0, 'sec-c'],
      [0.75, 'sec-b'],
      [1, 'sec-a'],
    ],
  )
  // 不随端序变化的字段逐项保留。
  assert.equal(reversed.name, 'B7')
  assert.equal(reversed.sectionId, 'sec-1')
  assert.equal(reversed.beta, 0.3)
  assert.equal(reversed.segments, 2)
  assert.equal(reversed.taperSegments, 3)
  assert.deepEqual(reversed.groupIds, [9])
  // 入参没被副作用改写（调用方可能还要用旧定义）。
  assert.deepEqual(member.joints, [101, 201])
  assert.deepEqual(member.interiorJoints, [151, 152])
})

test('反转索与面：只反转 joints，索预应变 / 面行为保持', () => {
  const cable: DocumentMemberV8 = {
    id: 8,
    kind: 'cable',
    joints: [1, 2],
    sectionId: 'sec-c',
    prestrain: -0.002,
  }
  const reversedCable = reverseMemberV8Definition(cable)
  assert.deepEqual(reversedCable.joints, [2, 1])
  assert.equal(reversedCable.prestrain, -0.002)
  assert.equal('offsets' in reversedCable, false)

  const surface: DocumentMemberV8 = {
    id: 9,
    kind: 'surface',
    joints: [1, 2, 3, 4],
    sectionId: 'sec-s',
    surface: { behavior: 'shell' },
  }
  const reversedSurface = reverseMemberV8Definition(surface)
  assert.deepEqual(reversedSurface.joints, [4, 3, 2, 1])
  assert.deepEqual(reversedSurface.surface, { behavior: 'shell' })
  assert.equal(reversedSurface.sectionId, 'sec-s')
  assert.equal('id' in reversedSurface, false)
})

test('反转不支持 link / solid：显式拒绝，不静默给出错误轴系', () => {
  for (const kind of ['link', 'solid'] as const) {
    assert.throws(
      () => reverseMemberV8Definition({ id: 4, kind, joints: [1, 2] }),
      /reverse-member-kind-unsupported/,
      `${kind} 必须报错`,
    )
  }
})
