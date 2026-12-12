/**
 * `footprint-union.js` 的测试（ADR-0067 M0）。
 *
 * 钉住三件事：
 *
 *  1. **正交多边形精确并集**：裙房（120 m × 100 m = 12000 m²）里落两座塔楼
 *     （各 20 m × 20 m）→ 并集面积等于裙房面积 `12,000,000,000 mm²`（12000 m²），
 *     `exact:true`；两塔楼相邻/部分重叠/完全重合的手算矩形也对得上；
 *  2. **非正交明确降级**：带 45° 斜边的 L 形 → `exact:false`、
 *     `method:'grid-sampling'`，面积落在解析真值 ±2% 内，并回传实际分辨率；
 *  3. **退化输入不静默**：少于 3 点、非有限坐标、零面积 → `{ok:false, reason}`；
 *     空输入 → 面积 0 且精确（"没有基底"不是错误，也不是估算）。
 *
 * 单位：输入 mm，面积 mm²；`/1e6` 即 m²。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_SAMPLING_RESOLUTION,
  isRectilinear,
  polygonArea2d,
  polygonsOverlap,
  unionFootprints,
} from '../metrics/footprint-union.js'

/** 轴对齐矩形 `[x0, y0] - [x1, y1]` 的逆时针环。 */
function rectangle(x0, y0, x1, y1) {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]
}

const MM2_PER_M2 = 1e6

/* ── 正交精确并集 ─────────────────────────────────────────────────── */

test('正交并集：裙房 + 落在裙房内的两座塔楼 = 裙房面积（重叠只算一次）', () => {
  // 裙房 120 m × 100 m = 1.2e10 mm² = 12000 m²。
  const podium = rectangle(0, 0, 120000, 100000)
  // 两座塔楼各 20 m × 20 m = 4e8 mm² = 400 m²，完全落在裙房轮廓内。
  const towerA = rectangle(10000, 10000, 30000, 30000)
  const towerB = rectangle(90000, 10000, 110000, 30000)

  const result = unionFootprints([
    { id: 'podium', polygon: podium },
    { id: 'tower-a', polygon: towerA },
    { id: 'tower-b', polygon: towerB },
  ])

  assert.equal(result.ok, true)
  assert.equal(result.exact, true)
  assert.equal(result.method, 'rectilinear-sweep')
  // 塔楼与裙房重叠的 2 × 400 m² 不能重复计入。
  assert.equal(result.area, 120000 * 100000)
  assert.equal(result.area / MM2_PER_M2, 12000)
})

test('正交并集：两座相邻但不重叠的塔楼，面积相加', () => {
  const towerA = rectangle(0, 0, 20000, 20000) // 400 m²
  const towerB = rectangle(20000, 0, 40000, 20000) // 400 m²，与 A 共一条边

  const result = unionFootprints([
    { id: 'a', polygon: towerA },
    { id: 'b', polygon: towerB },
  ])

  assert.equal(result.ok, true)
  assert.equal(result.exact, true)
  assert.equal(result.area, 2 * 20000 * 20000) // 8e8 mm² = 800 m²（共边不算重叠）
})

test('正交并集：两座部分重叠的塔楼，减去重叠矩形', () => {
  // A：x ∈ [0, 20000]，B：x ∈ [10000, 30000]，y 都是 [0, 20000]。
  // 各 4e8 mm²，重叠 10000 × 20000 = 2e8 mm² → 并集 6e8 mm²（600 m²）。
  const towerA = rectangle(0, 0, 20000, 20000)
  const towerB = rectangle(10000, 0, 30000, 20000)

  const result = unionFootprints([
    { id: 'a', polygon: towerA },
    { id: 'b', polygon: towerB },
  ])

  assert.equal(result.ok, true)
  assert.equal(result.area, 20000 * 20000 + 20000 * 20000 - 10000 * 20000)
  assert.equal(result.area / MM2_PER_M2, 600)
})

test('正交并集：完全重合的两个基底只算一次；闭合重复点不影响面积', () => {
  const square = rectangle(0, 0, 20000, 20000)
  const closed = [...square, [0, 0]] // 首尾重复写法

  const duplicated = unionFootprints([
    { id: 'a', polygon: square },
    { id: 'b', polygon: square },
  ])
  assert.equal(duplicated.ok, true)
  assert.equal(duplicated.area, 20000 * 20000)

  const withClosingPoint = unionFootprints([{ id: 'closed', polygon: closed }])
  assert.equal(withClosingPoint.ok, true)
  assert.equal(withClosingPoint.area, 20000 * 20000)
})

/* ── 非正交降级 ───────────────────────────────────────────────────── */

test('非正交：45° 斜边 L 形降级为网格采样，面积在解析真值 ±2% 内', () => {
  // 30 m × 30 m 方形切掉右上角 10 m × 10 m 的等腰直角三角形：
  //   真值 = 30000² − (10000 × 10000) / 2 = 9e8 − 5e7 = 8.5e8 mm²（850 m²）。
  const shape = [
    [0, 0],
    [20000, 0],
    [30000, 10000],
    [30000, 30000],
    [0, 30000],
  ]
  assert.equal(isRectilinear(shape), false)
  const truth = 30000 * 30000 - (10000 * 10000) / 2

  const result = unionFootprints([{ id: 'chamfered', polygon: shape }])

  assert.equal(result.ok, true)
  assert.equal(result.exact, false)
  assert.equal(result.method, 'grid-sampling')
  assert.equal(result.resolution, DEFAULT_SAMPLING_RESOLUTION)
  const relativeError = Math.abs(result.area - truth) / truth
  assert.ok(
    relativeError < 0.02,
    `采样面积 ${result.area} 与真值 ${truth} 相对误差 ${relativeError} 超过 2%`,
  )
})

test('非正交：options.resolution 生效并如实回传（粗网格仍在 ±2% 内）', () => {
  const shape = [
    [0, 0],
    [20000, 0],
    [30000, 10000],
    [30000, 30000],
    [0, 30000],
  ]
  const truth = 8.5e8

  const result = unionFootprints([{ id: 'chamfered', polygon: shape }], { resolution: 50 })

  assert.equal(result.ok, true)
  assert.equal(result.exact, false)
  assert.equal(result.resolution, 50)
  assert.ok(Math.abs(result.area - truth) / truth < 0.02)
})

test('混合输入：只要有一个非正交轮廓，整体就是估算值', () => {
  const square = rectangle(0, 0, 10000, 10000)
  const triangle = [
    [20000, 0],
    [30000, 0],
    [30000, 10000],
  ]

  const result = unionFootprints([
    { id: 'square', polygon: square },
    { id: 'triangle', polygon: triangle },
  ])

  assert.equal(result.ok, true)
  assert.equal(result.exact, false)
  assert.equal(result.method, 'grid-sampling')
})

/* ── 退化 / 空输入 ────────────────────────────────────────────────── */

test('空输入：没有基底是合法的，面积 0 且精确', () => {
  const result = unionFootprints([])
  assert.deepEqual(result, {
    ok: true,
    exact: true,
    area: 0,
    method: 'rectilinear-sweep',
  })
})

test('退化输入：少于 3 点 / 非有限坐标 / 零面积 → ok:false 并指出基底', () => {
  const twoPoints = unionFootprints([{ id: 'thin', polygon: [[0, 0], [1000, 0]] }])
  assert.equal(twoPoints.ok, false)
  assert.match(twoPoints.reason, /"thin"/)
  assert.match(twoPoints.reason, /至少需要 3 个/)

  const nonFinite = unionFootprints([
    { id: 'nan', polygon: [[0, 0], [Infinity, 0], [0, 1000]] },
  ])
  assert.equal(nonFinite.ok, false)
  assert.match(nonFinite.reason, /非有限坐标/)

  const collinear = unionFootprints([
    { id: 'flat', polygon: [[0, 0], [1000, 0], [2000, 0]] },
  ])
  assert.equal(collinear.ok, false)
  assert.match(collinear.reason, /面积为 0/)

  const notArray = unionFootprints('nope')
  assert.equal(notArray.ok, false)
})

test('退化输入：非整/过小的采样分辨率 → ok:false', () => {
  const shape = [
    [0, 0],
    [10000, 0],
    [1000, 10000],
  ]
  for (const resolution of [0, 1, 2.5]) {
    const result = unionFootprints([{ id: 'tri', polygon: shape }], { resolution })
    assert.equal(result.ok, false, `resolution=${resolution} 应被拒绝`)
  }
})

/* ── 辅助几何函数 ─────────────────────────────────────────────────── */

test('polygonArea2d：shoelace 取绝对值，顺时针/逆时针同面积，退化返回 0', () => {
  const ccw = rectangle(0, 0, 20000, 10000)
  const cw = [...ccw].reverse()
  assert.equal(polygonArea2d(ccw), 20000 * 10000)
  assert.equal(polygonArea2d(cw), 20000 * 10000)
  assert.equal(polygonArea2d([[0, 0], [1000, 0]]), 0)
  assert.equal(polygonArea2d([[0, 0], [NaN, 0], [0, 1000]]), 0)
})

test('isRectilinear：矩形/L 形为真，含斜边或点数不足为假', () => {
  assert.equal(isRectilinear(rectangle(0, 0, 1000, 1000)), true)
  assert.equal(
    isRectilinear([
      [0, 0],
      [1000, 0],
      [1000, 400],
      [400, 400],
      [400, 1000],
      [0, 1000],
    ]),
    true,
  )
  assert.equal(
    isRectilinear([
      [0, 0],
      [1000, 0],
      [500, 1000],
    ]),
    false,
  )
  assert.equal(isRectilinear([[0, 0], [1, 1]]), false)
})

test('polygonsOverlap：贴边/相邻为假，部分重叠/包含/重合为真', () => {
  const a = rectangle(0, 0, 20000, 20000) // [0,20000]²
  const adjacent = rectangle(20000, 0, 40000, 20000)
  const partial = rectangle(10000, 0, 30000, 20000)
  const inside = rectangle(5000, 5000, 15000, 15000)
  const faraway = rectangle(100000, 100000, 120000, 120000)

  assert.equal(polygonsOverlap(a, adjacent), false, '共边相邻不算重叠')
  assert.equal(polygonsOverlap(a, partial), true)
  assert.equal(polygonsOverlap(a, inside), true, '包含关系算重叠')
  assert.equal(polygonsOverlap(a, a), true, '同一轮廓算重叠')
  assert.equal(polygonsOverlap(a, faraway), false)
})

test('polygonsOverlap：AABB 相交但内部不相交的互补 L 形判为不重叠', () => {
  // A 占满 20×20 方形，只留下右上 10×10 的缺口；B 正好填满缺口。
  // 两者 AABB 完全相交，但内部互不相交（只共边），并集面积 = 两者面积之和。
  const a = [
    [0, 0],
    [20000, 0],
    [20000, 10000],
    [10000, 10000],
    [10000, 20000],
    [0, 20000],
  ]
  const b = rectangle(10000, 10000, 20000, 20000)

  assert.equal(polygonArea2d(a), 3e8)
  assert.equal(polygonArea2d(b), 1e8)
  assert.equal(polygonsOverlap(a, b), false)
  // 跨过 x=10000 边界伸进 A 的左侧条带：内部真正相交。
  assert.equal(polygonsOverlap(a, rectangle(5000, 10000, 15000, 20000)), true)
})
