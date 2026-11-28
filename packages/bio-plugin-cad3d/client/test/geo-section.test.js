/**
 * 剖切平面纯函数测试（M7）。
 *
 * 钉住的契约：
 *  - 剖切面来自工作平面：origin 沿未翻转法向平移 offset，flip 只反转保留侧、
 *    不移动平面；constant 与 three.js `Plane` 同口径（负侧被裁）；
 *  - 缺省/畸形工作平面与 offset 不抛异常，按 World XY / 0 处理；
 *  - offset 有效范围由包围盒半对角线给出，空/畸形包围盒回满量程；
 *  - 状态栏文案只报开关与 offset。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SECTION_OFFSET_LIMIT,
  createSectionState,
  formatSectionState,
  sectionOffsetLimits,
  sectionPlaneFromCPlane,
} from '../geo-section.js'
import { FRONT_CPLANE, RIGHT_CPLANE, WORLD_CPLANE } from '../geo-cplane.js'

const EPS = 1e-9

function near(actual, expected, tolerance = EPS) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${actual} ≈ ${expected}（容差 ${tolerance}）`,
  )
}

function nearPoint(actual, expected, tolerance = EPS) {
  assert.equal(actual.length, 3)
  for (let axis = 0; axis < 3; axis += 1) near(actual[axis], expected[axis], tolerance)
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** three 的平面距离：negative 侧被裁掉。 */
function planeDistance(plane, point) {
  return dot(plane.normal, point) + plane.constant
}

test('缺省状态：关闭、World XY 法向、offset 0', () => {
  const state = createSectionState()
  assert.equal(state.enabled, false)
  nearPoint(state.origin, [0, 0, 0])
  nearPoint(state.normal, [0, 0, 1])
  assert.equal(state.offset, 0)
  assert.equal(state.flipped, false)
  assert.equal(state.constant, 0)
})

test('World XY：offset 沿 +Z 平移，constant 与 Plane 距离一致', () => {
  const plane = sectionPlaneFromCPlane(WORLD_CPLANE, 2, false)
  assert.equal(plane.enabled, true)
  nearPoint(plane.origin, [0, 0, 2])
  nearPoint(plane.normal, [0, 0, 1])
  near(plane.constant, -2)
  near(plane.offset, 2)
  assert.equal(plane.flipped, false)
  // 平面上点的距离为 0，z 更大为正（保留侧），更小为负（裁掉侧）。
  near(planeDistance(plane, [0, 0, 2]), 0)
  near(planeDistance(plane, [3, -4, 3]), 1)
  near(planeDistance(plane, [0, 0, 1]), -1)
})

test('flip：只反转保留侧，不移动切口位置', () => {
  const normal = sectionPlaneFromCPlane(WORLD_CPLANE, 2, false)
  const flipped = sectionPlaneFromCPlane(WORLD_CPLANE, 2, true)
  nearPoint(flipped.origin, normal.origin)
  nearPoint(flipped.normal, [0, 0, -1])
  near(flipped.constant, 2)
  nearPoint(flipped.origin, [0, 0, 2])
  assert.equal(flipped.flipped, true)
  // 翻转后：z 更大变成负侧（被裁），z 更小变成保留侧。
  near(planeDistance(flipped, [0, 0, 3]), -1)
  near(planeDistance(flipped, [0, 0, 1]), 1)
  // 翻转法向必须仍与“平面上任意点”距离为 0。
  near(planeDistance(flipped, flipped.origin), 0)
})

test('Front / Right：法向与原点随工作平面走', () => {
  const front = sectionPlaneFromCPlane(FRONT_CPLANE, 1, false)
  nearPoint(front.normal, [0, -1, 0])
  nearPoint(front.origin, [0, -1, 0])
  near(front.constant, -1)
  // Front 法向 -Y：y 更小是保留侧。
  near(planeDistance(front, [0, -2, 0]), 1)
  near(planeDistance(front, [0, 0, 0]), -1)

  const right = sectionPlaneFromCPlane(RIGHT_CPLANE, -0.5, false)
  nearPoint(right.normal, [1, 0, 0])
  nearPoint(right.origin, [-0.5, 0, 0])
  near(right.constant, 0.5)
  near(planeDistance(right, [0, 7, 9]), 0.5)
})

test('畸形输入：坏平面/坏 offset 不抛异常，按 World XY / 0 处理', () => {
  const fromNull = sectionPlaneFromCPlane(null, Number.NaN, 'yes')
  nearPoint(fromNull.origin, [0, 0, 0])
  nearPoint(fromNull.normal, [0, 0, 1])
  near(fromNull.constant, 0)
  near(fromNull.offset, 0)
  assert.equal(fromNull.flipped, false)

  const badKeys = sectionPlaneFromCPlane({ origin: { x: 1, y: 2 }, normal: [1, 0] }, Infinity, true)
  // normalizeCPlane 按右手系重算法向：坏轴回退 World XY，法向 +Z；flip 后 -Z。
  nearPoint(badKeys.normal, [0, 0, -1])
  nearPoint(badKeys.origin, [0, 0, 0])
  near(badKeys.offset, 0)
  assert.equal(badKeys.flipped, true)
})

test('sectionOffsetLimits：半对角线、下限 0.5、上限 ±50', () => {
  assert.equal(SECTION_OFFSET_LIMIT, 50)
  const none = sectionOffsetLimits(null)
  assert.deepEqual(none, { min: -50, max: 50 })
  assert.deepEqual(sectionOffsetLimits(undefined), { min: -50, max: 50 })

  // 1 m 立方体：对角线 √3，半对角线 0.866。
  const cube = sectionOffsetLimits({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] })
  near(cube.min, -0.866)
  near(cube.max, 0.866)

  // 巨大模型：截到硬上限，不会给出 1000 m 的输入提示。
  const huge = sectionOffsetLimits({ min: [-1000, -1000, -1000], max: [1000, 1000, 1000] })
  assert.deepEqual(huge, { min: -50, max: 50 })

  // 退化到点：仍有可操作的窄范围。
  const point = sectionOffsetLimits({ min: [2, 3, 4], max: [2, 3, 4] })
  assert.deepEqual(point, { min: -0.5, max: 0.5 })

  // 畸形包围盒（反向/NaN/缺字段）回满量程，不抛异常。
  assert.deepEqual(sectionOffsetLimits({ min: [1, 0, 0], max: [0, 1, 1] }), { min: -50, max: 50 })
  assert.deepEqual(
    sectionOffsetLimits({ min: [Number.NaN, 0, 0], max: [1, 1, 1] }),
    { min: -50, max: 50 },
  )
  assert.deepEqual(sectionOffsetLimits({ min: [0, 0, 0] }), { min: -50, max: 50 })
})

test('formatSectionState：关 / 开（offset m）', () => {
  assert.equal(formatSectionState(null), '剖切：关')
  assert.equal(formatSectionState(undefined), '剖切：关')
  assert.equal(formatSectionState(createSectionState()), '剖切：关')

  const enabled = sectionPlaneFromCPlane(WORLD_CPLANE, 0.5, false)
  assert.equal(formatSectionState(enabled), '剖切：开（0.50 m）')

  const negative = sectionPlaneFromCPlane(WORLD_CPLANE, -1.234, true)
  assert.equal(formatSectionState(negative), '剖切：开（-1.23 m）')
  // -0 不出现。
  const zero = sectionPlaneFromCPlane(WORLD_CPLANE, -0, false)
  assert.equal(formatSectionState(zero), '剖切：开（0.00 m）')
})
