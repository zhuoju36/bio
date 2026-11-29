/**
 * 三点工作平面拾取状态机测试（M7/P198）。
 *
 * 钉住的交互契约：
 *  - 第 1/2/3 点的进度与提示（1/3 → 2/3 → 3/3）；
 *  - 第 2 点与原点重合：不收点、退回第 2 点，原点保留；
 *  - 第 3 点共线：不收点、退回第 3 点，前两点保留，换成合法点即可完成；
 *  - 非法坐标不抛异常；取消清空并返回已收点；
 *  - 完成时法向由右手系给出（与 geo-cplane 的 cplaneFromPoints 一致）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cplanePickHint, createCPlanePointPicker } from '../geo-cplane-pick.js'

const EPS = 1e-9

function near(actual, expected, tolerance = EPS) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${actual} ≈ ${expected}（容差 ${tolerance}）`,
  )
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

test('进度：原点 → X → Y → complete，提示按步骤编号', () => {
  const picker = createCPlanePointPicker()
  assert.deepEqual(picker.state().points, [])
  assert.equal(picker.state().stage, 0)

  const first = picker.add([1, 2, 3])
  assert.equal(first.ok, true)
  assert.equal(first.complete, false)
  assert.equal(first.stage, 1)
  assert.match(first.hint, /2\/3/)
  assert.match(first.hint, /X 方向点/)

  const second = picker.add([4, 2, 3])
  assert.equal(second.ok, true)
  assert.equal(second.stage, 2)
  assert.match(second.hint, /3\/3/)
  assert.match(second.hint, /Y 方向点/)

  const third = picker.add([1, 5, 3])
  assert.equal(third.ok, true)
  assert.equal(third.complete, true)
  assert.equal(third.stage, 3)
  assert.equal(third.points.length, 3)
  assert.equal(third.cplane.name, '自定义')
  near(dot(third.cplane.xAxis, third.cplane.yAxis), 0)
  near(Math.hypot(...third.cplane.normal), 1)
  // 三次输入后状态机已复位，可直接开始下一次。
  assert.deepEqual(picker.state().points, [])
})

test('第 2 点与原点重合：不收点、退回第 2 点，修好后可继续', () => {
  const picker = createCPlanePointPicker()
  picker.add([0, 0, 0])
  const coincident = picker.add([0, 0, 0])
  assert.equal(coincident.ok, false)
  assert.equal(coincident.stage, 1)
  assert.match(coincident.message, /重合/)
  assert.equal(coincident.points.length, 1)

  // 已收的原点保留，用户只需要重点第 2 点。
  const validX = picker.add([2, 0, 0])
  assert.equal(validX.ok, true)
  assert.equal(validX.stage, 2)
  const completed = picker.add([0, 3, 0])
  assert.equal(completed.complete, true)
})

test('第 3 点共线：不收点、退回第 3 点，前两点保留', () => {
  const picker = createCPlanePointPicker()
  picker.add([0, 0, 0])
  picker.add([1, 0, 0])
  const collinear = picker.add([2, 0, 0])
  assert.equal(collinear.ok, false)
  assert.equal(collinear.stage, 2)
  assert.match(collinear.message, /共线/)
  assert.equal(collinear.points.length, 2)

  // 换成不共线的点即可完成（原点/X 点不需要重选）。
  const completed = picker.add([0, 1, 0])
  assert.equal(completed.complete, true)
  near(completed.cplane.normal[2], 1)
})

test('非法坐标：不抛异常、保持当前进度', () => {
  const picker = createCPlanePointPicker()
  for (const bad of [null, undefined, [0, 0], [Number.NaN, 0, 0], { x: 1, y: 2 }, 'point']) {
    const result = picker.add(bad)
    assert.equal(result.ok, false)
    assert.equal(result.points.length, 0)
    assert.match(result.message, /有限/)
  }
  // 已有两点时才出现的坏第 3 点也不会把进度清掉。
  picker.add({ x: 0, y: 0, z: 0 })
  picker.add({ x: 1, y: 0, z: 0 })
  const badThird = picker.add([0, Infinity, 0])
  assert.equal(badThird.ok, false)
  assert.equal(badThird.stage, 2)
  assert.equal(badThird.points.length, 2)
})

test('cancel：取消整条并返回已收点', () => {
  const picker = createCPlanePointPicker()
  assert.deepEqual(picker.cancel(), { ok: true, cancelled: false, points: [] })
  picker.add([0, 0, 0])
  picker.add([1, 0, 0])
  const cancelled = picker.cancel()
  assert.equal(cancelled.cancelled, true)
  assert.deepEqual(cancelled.points, [
    [0, 0, 0],
    [1, 0, 0],
  ])
  assert.deepEqual(picker.state().points, [])
  assert.equal(picker.state().active, false)
})

test('cplanePickHint：三个步骤的编号与约束说明', () => {
  assert.match(cplanePickHint(0), /^工作平面（1\/3）：点选原点/)
  assert.match(cplanePickHint(0), /不创建构造点/)
  assert.match(cplanePickHint(1), /^工作平面（2\/3）：点选X 方向点/)
  assert.match(cplanePickHint(1), /不重合/)
  assert.match(cplanePickHint(2), /^工作平面（3\/3）：点选Y 方向点/)
  assert.match(cplanePickHint(2), /共线/)
  // 非法 stage 退回第 1 步，不抛异常。
  assert.match(cplanePickHint(99), /1\/3/)
  assert.match(cplanePickHint(null), /1\/3/)
})
