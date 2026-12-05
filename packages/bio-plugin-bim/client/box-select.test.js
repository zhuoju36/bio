/**
 * BIM 框选纯逻辑单测：窗口/交叉判定、方向约定、8 角投影与 3000 构件预算。
 *
 * 这些判定错只会表现为"框到了不该框的构件"或"框了没反应"，截图看不出来；
 * 所以用一个显式正交投影（x/y 直接当屏幕坐标）把几何语义钉死。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  boxCorners,
  boxSelectMode,
  normalizeScreenBox,
  pointInScreenBox,
  segmentIntersectsScreenBox,
  selectElementsInBox,
} from './box-select.js'

/** 一个 AABB 的 8 个角点投影到屏幕：直接把 x/y 当像素（正交、无透视）。 */
function projectBox(min, max) {
  return boxCorners(min, max).map((point) => [point[0], point[1]])
}

function candidate(id, min, max) {
  return { id, points: projectBox(min, max) }
}

test('boxCorners：8 个角点覆盖 AABB 的全部组合', () => {
  const corners = boxCorners([0, 1, 2], [3, 4, 5])
  assert.equal(corners.length, 8)
  assert.deepEqual(new Set(corners.map((point) => point.join(','))).size, 8)
  for (const point of corners) {
    assert.ok(point[0] === 0 || point[0] === 3)
    assert.ok(point[1] === 1 || point[1] === 4)
    assert.ok(point[2] === 2 || point[2] === 5)
  }
  assert.deepEqual(boxCorners(null, [1, 2, 3]), [], '坏输入返回空数组而不是半套角点')
})

test('normalizeScreenBox：反向拖拽也得到 left<=right、top<=bottom', () => {
  assert.deepEqual(
    normalizeScreenBox({ x: 30, y: 40 }, { x: 10, y: 20 }),
    { left: 10, top: 20, right: 30, bottom: 40 },
  )
  assert.equal(normalizeScreenBox({ x: 0, y: 0 }, null), null)
  assert.equal(normalizeScreenBox({ x: NaN, y: 0 }, { x: 1, y: 1 }), null)
})

test('boxSelectMode：左→右窗口、右→左交叉；纯上下拖按窗口（保守）', () => {
  assert.equal(boxSelectMode(10, 30), 'window')
  assert.equal(boxSelectMode(30, 10), 'crossing')
  assert.equal(boxSelectMode(10, 10), 'window')
  assert.equal(boxSelectMode(NaN, 10), 'window')
})

test('pointInScreenBox：闭区间，边界上的点算内', () => {
  const box = { left: 10, top: 20, right: 30, bottom: 40 }
  assert.equal(pointInScreenBox([10, 20], box), true)
  assert.equal(pointInScreenBox([30, 40], box), true)
  assert.equal(pointInScreenBox([9.99, 20], box), false)
  assert.equal(pointInScreenBox(null, box), false)
  assert.equal(pointInScreenBox([20, 30], null), false)
})

test('segmentIntersectsScreenBox：穿过、端点在内、整段在内都算相交', () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 }
  assert.equal(segmentIntersectsScreenBox([-5, 5], [15, 5], box), true, '横穿')
  assert.equal(segmentIntersectsScreenBox([5, 5], [15, 5], box), true, '一个端点在框内')
  assert.equal(segmentIntersectsScreenBox([2, 2], [8, 8], box), true, '整段在框内')
  assert.equal(segmentIntersectsScreenBox([-5, -5], [-1, -1], box), false, '框外')
  assert.equal(segmentIntersectsScreenBox([-5, 20], [20, 20], box), false, '从框下方经过')
})

test('窗口选择：8 角全部在框内才选', () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 }
  const inside = candidate('inside', [1, 1, 0], [4, 4, 1])
  const straddle = candidate('straddle', [8, 8, 0], [12, 12, 1])
  const far = candidate('far', [30, 30, 0], [40, 40, 1])
  assert.deepEqual(selectElementsInBox([inside, straddle, far], box, 'window'), ['inside'])
})

test('交叉选择：碰到就选（跨边界的一半在框外的构件）', () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 }
  const straddle = candidate('straddle', [8, 8, 0], [12, 12, 1])
  const far = candidate('far', [30, 30, 0], [40, 40, 1])
  assert.deepEqual(selectElementsInBox([straddle, far], box, 'crossing'), ['straddle'])
})

test('交叉选择：矩形完全落在构件投影内部也算相交', () => {
  const box = { left: 4, top: 4, right: 6, bottom: 6 }
  // 一个巨大的构件把矩形整个包住：没有角点在框内、也没有棱穿过框，
  // 但两者在屏幕上确实重叠。只有屏幕 AABB 包含判据能覆盖这种情况。
  const huge = candidate('huge', [0, 0, 0], [100, 100, 10])
  assert.deepEqual(selectElementsInBox([huge], box, 'window'), [])
  assert.deepEqual(selectElementsInBox([huge], box, 'crossing'), ['huge'])
})

test('交叉选择：相机背后的角点不参与"矩形在 AABB 内"判据', () => {
  const box = { left: 4, top: 4, right: 6, bottom: 6 }
  const points = projectBox([0, 0, 0], [100, 100, 10])
  points[0] = null
  // 有一个角点无效时，包围盒不再可信，不能因为"看起来包住"就选它；
  // 其余有效角点也都不在框内/棱不穿框。
  assert.deepEqual(selectElementsInBox([{ id: 'partial', points }], box, 'crossing'), [])
})

test('窗口选择：缺一个角点就不能断言完全包含', () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 }
  const points = projectBox([1, 1, 0], [4, 4, 1])
  points[5] = null
  assert.deepEqual(selectElementsInBox([{ id: 'partial', points }], box, 'window'), [])
})

test('输出按构件首次出现顺序去重；同一 id 的多个 chunk 聚合判定', () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 }
  const a = candidate('a', [1, 1, 0], [2, 2, 1])
  const b = candidate('b', [1, 1, 0], [2, 2, 1])
  const aAgain = candidate('a', [3, 3, 0], [4, 4, 1])
  assert.deepEqual(selectElementsInBox([a, b, aAgain], box, 'window'), ['a', 'b'])

  // 同一构件的两个 chunk：一个在框内、一个在框外。
  //  - 窗口选择：必须两个都在内 → 不选；
  //  - 交叉选择：任意一个相交 → 选。
  const inside = candidate('two', [1, 1, 0], [2, 2, 1])
  const outside = candidate('two', [20, 20, 0], [21, 21, 1])
  assert.deepEqual(selectElementsInBox([inside, outside], box, 'window'), [])
  assert.deepEqual(selectElementsInBox([inside, outside], box, 'crossing'), ['two'])
  // 反过来顺序也一致（结论与 chunk 顺序无关）。
  assert.deepEqual(selectElementsInBox([outside, inside], box, 'crossing'), ['two'])

  assert.deepEqual(selectElementsInBox(null, box, 'window'), [])
  assert.deepEqual(selectElementsInBox([a], null, 'window'), [])
})

test('性能：3000 个构件的 8 角判定远低于 20 ms 预算', () => {
  const box = { left: 0, top: 0, right: 2000, bottom: 2000 }
  const candidates = []
  for (let index = 0; index < 3000; index += 1) {
    const x = (index % 60) * 32
    const y = Math.floor(index / 60) * 32
    candidates.push(candidate(`e${index}`, [x, y, 0], [x + 24, y + 24, 6]))
  }
  // 预热一次，排除首次 JIT 的影响；正式计时跑 5 次取中位数。
  selectElementsInBox(candidates, box, 'crossing')
  const samples = []
  for (let run = 0; run < 5; run += 1) {
    const started = performance.now()
    const picked = selectElementsInBox(candidates, box, 'crossing')
    samples.push(performance.now() - started)
    assert.equal(picked.length, 3000)
  }
  samples.sort((left, right) => left - right)
  const median = samples[2]
  assert.ok(median < 20, `3000 构件框选应 <20 ms，实测中位数 ${median.toFixed(2)} ms`)
})
