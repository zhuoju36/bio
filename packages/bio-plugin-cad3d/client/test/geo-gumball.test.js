/**
 * Gumball 第二版纯函数测试（P195）：
 *  - 手柄拾取优先级（缩放 > 平移 > 旋转 > 中心）与坏命中过滤；
 *  - 拖拽数值解析（不接受指数/多小数点/空负数）；
 *  - Tab 轴循环 X → Y → Z → 取消；
 *  - 射线 → 旋转角（右手定则、轴/参考退化返回 null）；
 *  - 射线 → 缩放比例（轴向投影、clamp 0.05..20）。
 *
 * 全部不依赖 three/相机：视口把 Ray 降成数组后调用同一组函数。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GUMBALL_SCALE_MAX,
  GUMBALL_SCALE_MIN,
  angleFromRay,
  axisFromTabCycle,
  axisParameterFromRay,
  axisUnitVector,
  chooseGumballHandle,
  clampScaleFactor,
  intersectRayPlane,
  nearestAxisToDirection,
  parseDragNumber,
  scaleFromRay,
} from '../geo-gumball.js'

const ray = (origin, direction) => ({ origin, direction })
const close = (actual, expected, tolerance = 1e-9) =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance

test('手柄优先级：缩放 > 平移 > 旋转 > 中心，同类取最近', () => {
  // 四种手柄在同一射线上（距离故意反向）也必须按 kind 优先级裁决。
  assert.deepEqual(
    chooseGumballHandle([
      { axis: 'screen', kind: 'translate', distance: 1 },
      { axis: 'z', kind: 'rotate', distance: 2 },
      { axis: 'z', kind: 'translate', distance: 3 },
      { axis: 'z', kind: 'scale', distance: 9 },
    ]),
    { axis: 'z', kind: 'scale' },
  )
  assert.deepEqual(
    chooseGumballHandle([
      { axis: 'screen', kind: 'translate', distance: 1 },
      { axis: 'y', kind: 'rotate', distance: 2 },
      { axis: 'x', kind: 'translate', distance: 8 },
    ]),
    { axis: 'x', kind: 'translate' },
  )
  assert.deepEqual(
    chooseGumballHandle([
      { axis: 'screen', kind: 'translate', distance: 1 },
      { axis: 'z', kind: 'rotate', distance: 9 },
    ]),
    { axis: 'z', kind: 'rotate' },
  )
  assert.deepEqual(
    chooseGumballHandle([
      { axis: 'screen', kind: 'translate', distance: 1 },
      { axis: 'screen', kind: 'translate', distance: 0.2 },
    ]),
    { axis: 'screen', kind: 'translate' },
  )
  // 同优先级（两个旋转环）取距离更近的。
  assert.deepEqual(
    chooseGumballHandle([
      { axis: 'x', kind: 'rotate', distance: 4 },
      { axis: 'y', kind: 'rotate', distance: 1.5 },
    ]),
    { axis: 'y', kind: 'rotate' },
  )
})

test('手柄拾取：坏 axis/kind、中心环、空入参都安全忽略', () => {
  assert.equal(chooseGumballHandle(null), null)
  assert.equal(chooseGumballHandle([]), null)
  assert.equal(chooseGumballHandle([null, 42, 'x']), null)
  assert.equal(chooseGumballHandle([{ axis: 'q', kind: 'scale' }]), null)
  assert.equal(chooseGumballHandle([{ axis: 'x', kind: 'skew' }]), null)
  // 中心方块没有旋转/缩放语义。
  assert.equal(chooseGumballHandle([{ axis: 'screen', kind: 'rotate' }]), null)
  assert.deepEqual(chooseGumballHandle([{ axis: 'x', kind: 'rotate' }]), {
    axis: 'x',
    kind: 'rotate',
  })
})

test('parseDragNumber：十进制/负数/前导小数点；拒绝指数与畸形输入', () => {
  assert.equal(parseDragNumber('12'), 12)
  assert.equal(parseDragNumber(' 1.25 '), 1.25)
  assert.equal(parseDragNumber('-3.5'), -3.5)
  assert.equal(parseDragNumber('.5'), 0.5)
  assert.equal(parseDragNumber('2.'), 2)
  assert.equal(parseDragNumber('0'), 0)
  assert.equal(parseDragNumber('-0.125'), -0.125)
  for (const invalid of ['', ' ', '-', '.', '-.', '1.2.3', '1e3', '--1', 'abc', '+1', null, 3]) {
    assert.equal(parseDragNumber(invalid), null, `应拒绝 ${String(invalid)}`)
  }
})

test('axisFromTabCycle：X→Y→Z→取消，null 起锁 X', () => {
  assert.equal(axisFromTabCycle(null), 'x')
  assert.equal(axisFromTabCycle(undefined), 'x')
  assert.equal(axisFromTabCycle('x'), 'y')
  assert.equal(axisFromTabCycle('y'), 'z')
  assert.equal(axisFromTabCycle('z'), null)
  assert.equal(axisFromTabCycle('bad'), 'x')
})

test('nearestAxisToDirection：取分量绝对值最大的世界轴', () => {
  assert.equal(nearestAxisToDirection([0.1, -0.9, 0.2]), 'y')
  assert.equal(nearestAxisToDirection([0.2, 0.1, -0.9]), 'z')
  assert.equal(nearestAxisToDirection([5, 0, 0]), 'x')
  assert.equal(nearestAxisToDirection([0, 0, 0]), 'x')
  assert.equal(nearestAxisToDirection(null), 'x')
  assert.deepEqual(axisUnitVector('z'), [0, 0, 1])
  assert.equal(axisUnitVector('screen'), null)
})

test('intersectRayPlane / axisParameterFromRay：基本几何与平行退化', () => {
  assert.deepEqual(intersectRayPlane(ray([1, 0, 5], [0, 0, -1]), [0, 0, 0], [0, 0, 1]), [1, 0, 0])
  // 射线与平面平行：没有交点（方向落在 z=0 平面内）。
  assert.equal(intersectRayPlane(ray([0, 0, 5], [1, 0, 0]), [0, 0, 0], [0, 0, 1]), null)
  // 轴与视线平行：最近点参数无唯一解。
  assert.equal(
    axisParameterFromRay(ray([0, 0, 5], [0, 0, -1]), [0, 0, 0], [0, 0, 1]),
    null,
  )
  // 与轴垂直的射线：t 等于命中点沿轴分量。
  assert.ok(close(axisParameterFromRay(ray([2, 0, 1], [-1, 0, 0]), [0, 0, 0], [0, 0, 1]), 1))
  assert.ok(close(axisParameterFromRay(ray([2, 0, -2], [-1, 0, 0]), [0, 0, 0], [0, 0, 1]), -2))
})

test('angleFromRay：绕 Z 轴右手定则 0/90/-90/45 度', () => {
  const center = [0, 0, 0]
  const axis = [0, 0, 1]
  const reference = [1, 0, 0]
  assert.ok(close(angleFromRay(ray([1, 0, 5], [0, 0, -1]), center, axis, reference), 0))
  assert.ok(
    close(
      angleFromRay(ray([0, 1, 5], [0, 0, -1]), center, axis, reference),
      Math.PI / 2,
    ),
  )
  assert.ok(
    close(
      angleFromRay(ray([0, -1, 5], [0, 0, -1]), center, axis, reference),
      -Math.PI / 2,
    ),
  )
  assert.ok(
    close(
      angleFromRay(ray([1, 1, 5], [0, 0, -1]), center, axis, reference),
      Math.PI / 4,
    ),
  )
  // 绕 X 轴：YZ 平面里 +Y → +Z 是正角（右手：X × Y = Z）。
  assert.ok(
    close(
      angleFromRay(ray([5, 0, 1], [-1, 0, 0]), center, [1, 0, 0], [0, 1, 0]),
      Math.PI / 2,
    ),
  )
})

test('angleFromRay：平行射线/穿过中心/参考与轴平行都返回 null', () => {
  assert.equal(
    angleFromRay(ray([1, 0, 5], [1, 0, 0]), [0, 0, 0], [0, 0, 1], [1, 0, 0]),
    null,
  )
  assert.equal(
    angleFromRay(ray([0, 0, 5], [0, 0, -1]), [0, 0, 0], [0, 0, 1], [1, 0, 0]),
    null,
  )
  assert.equal(
    angleFromRay(ray([1, 0, 5], [0, 0, -1]), [0, 0, 0], [0, 0, 1], [0, 0, 1]),
    null,
  )
  assert.equal(
    angleFromRay(ray([1, 0, 5], [0, 0, -1]), [0, 0, 0], [0, 0, 0], [1, 0, 0]),
    null,
  )
})

test('scaleFromRay：轴向投影比例、正负取绝对值、clamp 0.05..20', () => {
  const center = [0, 0, 0]
  const axis = [0, 0, 1]
  // 起始 t=1，当前 t=1 → 1 倍；t=2 → 2 倍；t=0.5 → 0.5 倍。
  assert.ok(close(scaleFromRay(ray([2, 0, 1], [-1, 0, 0]), center, axis, 1), 1))
  assert.ok(close(scaleFromRay(ray([2, 0, 2], [-1, 0, 0]), center, axis, 1), 2))
  assert.ok(close(scaleFromRay(ray([2, 0, 0.5], [-1, 0, 0]), center, axis, 1), 0.5))
  // 相对起始距离：起始 2，当前 1 → 0.5。
  assert.ok(close(scaleFromRay(ray([2, 0, 1], [-1, 0, 0]), center, axis, 2), 0.5))
  // 指针拖到中心另一侧（t 为负）：比例仍取正，不翻面。
  assert.ok(close(scaleFromRay(ray([2, 0, -1], [-1, 0, 0]), center, axis, 1), 1))
  // 上下限。
  assert.equal(scaleFromRay(ray([2, 0, 100], [-1, 0, 0]), center, axis, 1), GUMBALL_SCALE_MAX)
  assert.equal(scaleFromRay(ray([2, 0, 0.001], [-1, 0, 0]), center, axis, 1), GUMBALL_SCALE_MIN)
  // base 用于 Tab 切换轴后保留已缩放的比例。
  assert.ok(close(scaleFromRay(ray([2, 0, 2], [-1, 0, 0]), center, axis, 1, { base: 3 }), 6))
  assert.equal(clampScaleFactor(0), GUMBALL_SCALE_MIN)
  assert.equal(clampScaleFactor(99), GUMBALL_SCALE_MAX)
  assert.equal(clampScaleFactor(Number.NaN), 1)
  // 起始距离为 0 / 射线平行：null（调用方回退到屏幕常量半径）。
  assert.equal(scaleFromRay(ray([2, 0, 2], [-1, 0, 0]), center, axis, 0), null)
  assert.equal(scaleFromRay(ray([0, 0, 2], [0, 0, -1]), center, axis, 1), null)
})
