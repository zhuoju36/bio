/**
 * `offset-polygon.js`（二维内缩/退距）的算法测试（ADR-0065 M1）。
 *
 * 钉住 ADR-0065 M1 的退距口径：
 *
 *  1. **向内**偏移：1000×1000 的红线四边各退 100 → 面积 (1000−200)² = 640000 mm²；
 *  2. **逐边不同退距**：东 100 / 南 200 / 西 300 / 北 400 的坐标逐点断言
 *     （中文方向键与 `edge-N` 也走同一条解析）；
 *  3. **尖角 miter 截断**：超限时沿角平分线截断并报告 warning，而不是产生自交；
 *  4. **失败要拒绝**：退距过大（偏移线在中心交叉）、退化输入、自交输入、
 *     缺规则/未知方向键都返回 `{ok:false, reason}`，不返回坏几何；
 *  5. **凹多边形**（L 形）内缩后仍然简单（不自交）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale } from '../i18n.js'
import {
  DEFAULT_MITER_LIMIT,
  SIDE_LABELS,
  isSimplePolygon2d,
  offsetPolygon2d,
  pointInPolygon2d,
  sideLabel,
  signedArea2d,
} from '../offset-polygon.js'

/** 1000 mm 见方、CCW 的红线。 */
const SQUARE = [
  [0, 0],
  [1000, 0],
  [1000, 1000],
  [0, 1000],
]

/** L 形凹多边形（CCW）：整体 1000×1000 去掉右上 600×600。 */
const L_SHAPE = [
  [0, 0],
  [1000, 0],
  [1000, 400],
  [400, 400],
  [400, 1000],
  [0, 1000],
]

/** 尖角菱形：左右两个内角约 28°，miter 长度 412 mm。 */
const RHOMBUS = [
  [0, 0],
  [4000, -1000],
  [8000, 0],
  [4000, 1000],
]

function assertPointClose(actual, expected, tolerance = 1e-6, label = '') {
  assert.ok(
    Math.abs(actual[0] - expected[0]) <= tolerance && Math.abs(actual[1] - expected[1]) <= tolerance,
    `${label}期望 [${expected}]，实际 [${actual}]`,
  )
}

function assertRingClose(actual, expected, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length, `点数不一致：${JSON.stringify(actual)}`)
  for (let index = 0; index < expected.length; index += 1) {
    assertPointClose(actual[index], expected[index], tolerance, `第 ${index} 点：`)
  }
}

test('正方形四边等距内缩：面积 = (1000 - 2×100)² = 640000 mm²，方向不变', () => {
  const result = offsetPolygon2d(SQUARE, { default: 100 })
  assert.equal(result.ok, true)
  assertRingClose(result.points, [
    [100, 100],
    [900, 100],
    [900, 900],
    [100, 900],
  ])
  assert.equal(result.area, 640000)
  assert.equal(result.inputArea, 1_000_000)
  assert.equal(result.orientation, 1)
  assert.deepEqual(result.distances, [100, 100, 100, 100])
  assert.deepEqual(result.sides, ['south', 'east', 'north', 'west'])
  assert.deepEqual(result.warnings, [])
  assert.ok(isSimplePolygon2d(result.points), '内缩结果必须是简单多边形')
})

test('逐边不同退距：东 100 / 南 200 / 西 300 / 北 400 的坐标断言', () => {
  // 边序：0 = 南（y=0）、1 = 东（x=1000）、2 = 北（y=1000）、3 = 西（x=0）。
  const result = offsetPolygon2d(SQUARE, {
    bySide: { east: 100, south: 200, west: 300, north: 400 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.distances, [200, 100, 400, 300])
  assertRingClose(result.points, [
    [300, 200], // 西 300 / 南 200
    [900, 200], // 东 100 / 南 200
    [900, 600], // 东 100 / 北 400
    [300, 600], // 西 300 / 北 400
  ])
  // (900-300) × (600-200) = 600 × 400
  assert.equal(result.area, 240000)
  assert.equal(result.warnings.length, 0)
})

test('中文方向键与 edge-N / byEdge 等价：同一组退距得到同一条环', () => {
  const bySide = offsetPolygon2d(SQUARE, {
    bySide: { 东: 100, 南: 200, 西: 300, 北: 400 },
  })
  const byEdge = offsetPolygon2d(SQUARE, { byEdge: { 1: 200, 2: 100, 3: 400, 4: 300 } })
  const byEdgeKeys = offsetPolygon2d(SQUARE, {
    bySide: { 'edge-1': 200, 'edge-2': 100, 'edge-3': 400, 'edge-4': 300 },
  })
  assert.equal(bySide.ok, true)
  assert.equal(byEdge.ok, true)
  assert.equal(byEdgeKeys.ok, true)
  assertRingClose(bySide.points, byEdge.points)
  assertRingClose(bySide.points, byEdgeKeys.points)
})

test('尖角 miter 截断：菱形锐角 miter 超限 → 沿角平分线截断并报告 warning', () => {
  const result = offsetPolygon2d(RHOMBUS, { default: 100, miterLimit: 2 })
  assert.equal(result.ok, true, result.ok ? '' : result.reason)
  assert.equal(result.warnings.length, 2, '两个锐角各截断一次')
  for (const warning of result.warnings) {
    assert.equal(warning.kind, 'miter-truncated')
    assert.ok(warning.miterLength > warning.limit)
    assert.ok(Math.abs(warning.clippedDistance - warning.limit) <= 1e-9)
    assert.ok(warning.interiorAngleDeg > 0 && warning.interiorAngleDeg < 90)
    assert.match(warning.message, /截断/)
  }
  // 截断点仍在红线内部，环仍然是简单的（不静默产生自交）。
  for (const point of result.points) {
    assert.ok(pointInPolygon2d(point[0], point[1], RHOMBUS, 1e-6), '截断点必须在红线内部')
  }
  assert.ok(isSimplePolygon2d(result.points))
  // 截断后面积变小，但只是"少退一点"，不会变成反向小环。
  assert.ok(result.area > 0 && result.area < result.inputArea)
  // 默认阈值下同一菱形不截断（miter 长度 412 < 8 × 100）。
  const noTruncation = offsetPolygon2d(RHOMBUS, { default: 100 })
  assert.equal(noTruncation.ok, true)
  assert.deepEqual(noTruncation.warnings, [])
  assert.equal(noTruncation.miterLimit, DEFAULT_MITER_LIMIT)
})

test('退距过大：偏移线在内部交叉 → ok:false（不返回反向小环）', () => {
  const squareTooBig = offsetPolygon2d(SQUARE, { default: 600 })
  assert.equal(squareTooBig.ok, false)
  assert.match(squareTooBig.reason, /内切尺寸|越出|过大/)

  const narrow = offsetPolygon2d(
    [
      [0, 0],
      [1000, 0],
      [1000, 100],
      [0, 100],
    ],
    { default: 60 },
  )
  assert.equal(narrow.ok, false)
  assert.match(narrow.reason, /自交|退化|内切尺寸|面积/)

  // 刚好在临界内：499 mm 还能得到一个 2×2 mm 的合法小方环。
  const almost = offsetPolygon2d(SQUARE, { default: 499 })
  assert.equal(almost.ok, true)
  assert.equal(almost.area, 4)
})

test('凹多边形（L 形）内缩 100 不自交，面积按削角后的实际面积', () => {
  const result = offsetPolygon2d(L_SHAPE, { default: 100 })
  assert.equal(result.ok, true)
  assertRingClose(result.points, [
    [100, 100],
    [900, 100],
    [900, 300],
    [300, 300],
    [300, 900],
    [100, 900],
  ])
  assert.ok(isSimplePolygon2d(result.points))
  // 600×200 + 200×600 + 200×200 = 120000 + 120000 + 40000
  assert.equal(result.area, 280000)
  assert.ok(result.area < result.inputArea)
  assert.deepEqual(result.warnings, [])
})

test('退化/非法输入全部拒绝（点数不足、共线、自交、自接触）', () => {
  const twoPoints = offsetPolygon2d(
    [
      [0, 0],
      [100, 0],
    ],
    { default: 10 },
  )
  assert.equal(twoPoints.ok, false)
  assert.match(twoPoints.reason, /3 个/)

  const duplicate = offsetPolygon2d(
    [
      [0, 0],
      [0, 0],
      [100, 0],
    ],
    { default: 10 },
  )
  assert.equal(duplicate.ok, false)

  const collinear = offsetPolygon2d(
    [
      [0, 0],
      [100, 0],
      [200, 0],
    ],
    { default: 10 },
  )
  assert.equal(collinear.ok, false)
  assert.match(collinear.reason, /面积为零/)

  const selfIntersecting = offsetPolygon2d(
    [
      [0, 0],
      [1000, 1000],
      [1000, 0],
      [0, 300],
    ],
    { default: 10 },
  )
  assert.equal(selfIntersecting.ok, false)
  assert.match(selfIntersecting.reason, /自交/)

  const notArray = offsetPolygon2d('square', { default: 10 })
  assert.equal(notArray.ok, false)

  const badPoint = offsetPolygon2d(
    [
      [0, 0],
      [1000, 0],
      [1000, Number.NaN],
    ],
    { default: 10 },
  )
  assert.equal(badPoint.ok, false)
  assert.match(badPoint.reason, /有限坐标/)
})

test('退距规则校验：缺规则/未知字段/未知方向/非正数都拒绝，不静默当 0', () => {
  const noRules = offsetPolygon2d(SQUARE, {})
  assert.equal(noRules.ok, false)
  assert.match(noRules.reason, /缺少退距规则/)

  const missingEdge = offsetPolygon2d(SQUARE, { bySide: { east: 100 } })
  assert.equal(missingEdge.ok, false)
  assert.match(missingEdge.reason, /第 1 条边/)
  assert.match(missingEdge.reason, /南/)

  const unknownField = offsetPolygon2d(SQUARE, { default: 100, bySides: { east: 100 } })
  assert.equal(unknownField.ok, false)
  assert.match(unknownField.reason, /bySides/)

  const unknownSide = offsetPolygon2d(SQUARE, { bySide: { eastn: 100 } })
  assert.equal(unknownSide.ok, false)
  assert.match(unknownSide.reason, /不认识/)

  const zero = offsetPolygon2d(SQUARE, { default: 0 })
  assert.equal(zero.ok, false)
  assert.match(zero.reason, /大于 0/)

  const negative = offsetPolygon2d(SQUARE, { default: -5 })
  assert.equal(negative.ok, false)
  assert.match(negative.reason, /大于 0/)

  const badMiter = offsetPolygon2d(SQUARE, { default: 100, miterLimit: 0 })
  assert.equal(badMiter.ok, false)
  assert.match(badMiter.reason, /miterLimit/)

  const badByEdge = offsetPolygon2d(SQUARE, { byEdge: { east: 100 } })
  assert.equal(badByEdge.ok, false)
  assert.match(badByEdge.reason, /不是边序号/)
})

test('CW 输入（方向相反）按自己的内法向偏移，输出保持 CW', () => {
  const clockwise = [...SQUARE].reverse()
  assert.ok(signedArea2d(clockwise) < 0)
  const result = offsetPolygon2d(clockwise, { default: 100 })
  assert.equal(result.ok, true)
  assert.equal(result.orientation, -1)
  assert.ok(signedArea2d(result.points) < 0, '方向不能翻转')
  assert.equal(result.area, 640000)
  // 顶点顺序跟着输入顺序，不重排。
  assertRingClose(result.points, [
    [100, 900],
    [900, 900],
    [900, 100],
    [100, 100],
  ])
})

test('B3-L9：SIDE_LABELS 与缺失退距提示随语言切换动态更新', () => {
  const previous = getLocale()
  try {
    setLocale('zh-CN')
    assert.equal(SIDE_LABELS.east, '东')
    assert.equal(SIDE_LABELS.south, '南')
    assert.equal(sideLabel('north'), '北')

    setLocale('en-US')
    assert.equal(SIDE_LABELS.east, 'East')
    assert.equal(SIDE_LABELS.south, 'South')
    assert.equal(SIDE_LABELS.west, 'West')
    assert.equal(SIDE_LABELS.north, 'North')
    assert.equal(sideLabel('south'), 'South')

    const missingEdge = offsetPolygon2d(SQUARE, { bySide: { east: 100 } })
    assert.equal(missingEdge.ok, false)
    assert.match(missingEdge.reason, /Edge 1 \(South side\)/u)
  } finally {
    setLocale(previous)
  }
})
