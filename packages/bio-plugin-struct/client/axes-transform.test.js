/**
 * 轴线曲线纯变换的单测（node --test，无 DOM / 无 three / 无网络）。
 *
 * 钉住：
 *  - line / polyline / arc / ellipse / nurbs-curve / polycurve 的平移、旋转、
 *    镜像字段结果；
 *  - polycurve 递归变换且 `segmentDomains` 原样保留；
 *  - NURBS 只动控制点，权重 / 节点 / 重数 / degree 不动；
 *  - 镜像的右手帧口径（`normal` 镜像后取反、`xAxis` 镜像、角度不变）；
 *  - 镜像两次回到原值（1e-9）；零长度镜像轴 / 非有限输入返回 `{error}` 不抛。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  defaultXAxis,
  mirrorCurve,
  rotateCurve,
  translateCurve,
} from './axes-transform.js'

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

const closePoint = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, 3)
  for (let index = 0; index < 3; index += 1) close(actual[index], expected[index], tolerance)
}

const closePoints = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < actual.length; index += 1) {
    closePoint(actual[index], expected[index], tolerance)
  }
}

const LINE = {
  kind: 'line',
  start: [1, 2, 0],
  end: [4, 2, 0],
}

const POLYLINE = {
  kind: 'polyline',
  vertices: [
    [0, 0, 0],
    [3, 0, 0],
    [3, 2, 0],
  ],
  closed: false,
}

const ARC = {
  kind: 'arc',
  center: [1, 1, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI / 2,
}

const ELLIPSE = {
  kind: 'ellipse',
  center: [1, 1, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  majorRadius: 2,
  minorRadius: 1,
  startAngle: 0,
  endAngle: Math.PI,
}

const NURBS = {
  kind: 'nurbs-curve',
  degree: 2,
  controlPoints: [
    [0, 0, 0],
    [1, 2, 0],
    [3, 0, 0],
  ],
  weights: [1, 1, 1],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

const POLYCURVE = {
  kind: 'polycurve',
  segments: [LINE, ARC],
  segmentDomains: [
    [0, 1],
    [1, 2],
  ],
  continuity: 'g0',
  closed: false,
}

const CURVES = [
  ['line', LINE],
  ['polyline', POLYLINE],
  ['arc', ARC],
  ['ellipse', ELLIPSE],
  ['nurbs-curve', NURBS],
  ['polycurve', POLYCURVE],
]

const expectOk = (result) => {
  assert.equal(result.error, undefined, result.error)
  assert.ok(result.curve, '成功结果应带 curve')
  return result.curve
}

/* ─────────────────────────── 平移 ─────────────────────────── */

test('translateCurve：六种曲线逐字段平移，非几何字段保持不变', () => {
  const delta = [10, -2, 3]
  const line = expectOk(translateCurve(LINE, delta))
  closePoint(line.start, [11, 0, 3])
  closePoint(line.end, [14, 0, 3])

  const polyline = expectOk(translateCurve(POLYLINE, delta))
  closePoints(polyline.vertices, [
    [10, -2, 3],
    [13, -2, 3],
    [13, 0, 3],
  ])
  assert.equal(polyline.closed, false)

  const arc = expectOk(translateCurve(ARC, delta))
  closePoint(arc.center, [11, -1, 3])
  closePoint(arc.normal, [0, 0, 1], 0)
  closePoint(arc.xAxis, [1, 0, 0], 0)
  close(arc.radius, 2, 0)
  close(arc.startAngle, 0, 0)
  close(arc.endAngle, Math.PI / 2)

  const ellipse = expectOk(translateCurve(ELLIPSE, delta))
  closePoint(ellipse.center, [11, -1, 3])
  close(ellipse.majorRadius, 2, 0)
  close(ellipse.minorRadius, 1, 0)

  const nurbs = expectOk(translateCurve(NURBS, delta))
  closePoints(nurbs.controlPoints, [
    [10, -2, 3],
    [11, 0, 3],
    [13, -2, 3],
  ])
  assert.deepEqual(nurbs.weights, NURBS.weights, '权重不动')
  assert.deepEqual(nurbs.knots, NURBS.knots, '节点不动')
  assert.deepEqual(nurbs.multiplicities, NURBS.multiplicities)
  assert.equal(nurbs.degree, 2)

  const polycurve = expectOk(translateCurve(POLYCURVE, delta))
  assert.equal(polycurve.segments.length, 2)
  closePoint(polycurve.segments[0].start, [11, 0, 3])
  closePoint(polycurve.segments[1].center, [11, -1, 3])
  assert.deepEqual(polycurve.segmentDomains, POLYCURVE.segmentDomains, '段域原样保留')
  assert.equal(polycurve.continuity, 'g0')
})

/* ─────────────────────────── 旋转 ─────────────────────────── */

test('rotateCurve：绕 Z 逆时针 90°，六种曲线都按刚体旋转（Z 不变）', () => {
  const angle = Math.PI / 2
  const line = expectOk(rotateCurve(LINE, [0, 0, 0], angle))
  closePoint(line.start, [-2, 1, 0])
  closePoint(line.end, [-2, 4, 0])

  const polyline = expectOk(rotateCurve(POLYLINE, [0, 0, 0], angle))
  closePoints(polyline.vertices, [
    [0, 0, 0],
    [0, 3, 0],
    [-2, 3, 0],
  ])

  const arc = expectOk(rotateCurve(ARC, [0, 0, 0], angle))
  closePoint(arc.center, [-1, 1, 0])
  closePoint(arc.normal, [0, 0, 1], 0)
  closePoint(arc.xAxis, [0, 1, 0])
  close(arc.startAngle, 0, 0, '参考轴随几何旋转，角度区间不变')
  close(arc.endAngle, Math.PI / 2, 0)

  const ellipse = expectOk(rotateCurve(ELLIPSE, [0, 0, 0], angle))
  closePoint(ellipse.center, [-1, 1, 0])
  closePoint(ellipse.xAxis, [0, 1, 0])

  const nurbs = expectOk(rotateCurve(NURBS, [0, 0, 0], angle))
  closePoints(nurbs.controlPoints, [
    [0, 0, 0],
    [-2, 1, 0],
    [0, 3, 0],
  ])
  assert.deepEqual(nurbs.weights, NURBS.weights)

  const polycurve = expectOk(rotateCurve(POLYCURVE, [0, 0, 0], angle))
  closePoint(polycurve.segments[0].start, [-2, 1, 0])
  closePoint(polycurve.segments[1].center, [-1, 1, 0])
  assert.deepEqual(polycurve.segmentDomains, POLYCURVE.segmentDomains)
})

test('rotateCurve：绕非原点基点旋转（基点不动）', () => {
  const line = expectOk(rotateCurve(LINE, [1, 2, 0], Math.PI))
  closePoint(line.start, [1, 2, 0], 1e-12)
  closePoint(line.end, [-2, 2, 0])
})

/* ─────────────────────────── 镜像 ─────────────────────────── */

test('mirrorCurve：沿 X 轴镜像 → y 取反、Z 保持，六种曲线都镜像', () => {
  const p1 = [0, 0, 0]
  const p2 = [1, 0, 0]
  const line = expectOk(mirrorCurve(LINE, p1, p2))
  closePoint(line.start, [1, -2, 0])
  closePoint(line.end, [4, -2, 0])

  const polyline = expectOk(mirrorCurve(POLYLINE, p1, p2))
  closePoints(polyline.vertices, [
    [0, 0, 0],
    [3, 0, 0],
    [3, -2, 0],
  ])

  const nurbs = expectOk(mirrorCurve(NURBS, p1, p2))
  closePoints(nurbs.controlPoints, [
    [0, 0, 0],
    [1, -2, 0],
    [3, 0, 0],
  ])
  assert.deepEqual(nurbs.weights, NURBS.weights)
  assert.deepEqual(nurbs.knots, NURBS.knots)

  const polycurve = expectOk(mirrorCurve(POLYCURVE, p1, p2))
  closePoint(polycurve.segments[0].start, [1, -2, 0])
  closePoint(polycurve.segments[1].center, [1, -1, 0])
  assert.deepEqual(polycurve.segmentDomains, POLYCURVE.segmentDomains)
})

test('mirrorCurve：椭圆 normal 翻转、xAxis 镜像、角度不变；镜像两次回到原值', () => {
  const p1 = [0, 0, 0]
  const p2 = [1, 0, 0]
  const mirrored = expectOk(mirrorCurve(ELLIPSE, p1, p2))
  closePoint(mirrored.center, [1, -1, 0])
  // 反手变换下保持右手帧：normal 镜像后再取反（+Z → -Z）。
  closePoint(mirrored.normal, [0, 0, -1], 0)
  closePoint(mirrored.xAxis, [1, 0, 0], 0)
  close(mirrored.startAngle, 0, 0)
  close(mirrored.endAngle, Math.PI, 0)

  const twice = expectOk(mirrorCurve(mirrored, p1, p2))
  closePoint(twice.center, ELLIPSE.center)
  closePoint(twice.normal, ELLIPSE.normal)
  closePoint(twice.xAxis, ELLIPSE.xAxis)
  close(twice.startAngle, ELLIPSE.startAngle, 0)
  close(twice.endAngle, ELLIPSE.endAngle, 0)
})

test('mirrorCurve：六种曲线镜像两次都回到原值（容差 1e-9）', () => {
  const p1 = [0.5, 0.25, 0]
  const p2 = [1.5, -0.75, 0]
  for (const [label, curve] of CURVES) {
    const once = expectOk(mirrorCurve(curve, p1, p2))
    const twice = expectOk(mirrorCurve(once, p1, p2))
    if (label === 'line') {
      closePoint(twice.start, curve.start)
      closePoint(twice.end, curve.end)
    } else if (label === 'polyline') {
      closePoints(twice.vertices, curve.vertices)
    } else if (label === 'nurbs-curve') {
      closePoints(twice.controlPoints, curve.controlPoints)
      assert.deepEqual(twice.weights, curve.weights)
      assert.deepEqual(twice.knots, curve.knots)
      assert.deepEqual(twice.multiplicities, curve.multiplicities)
    } else if (label === 'polycurve') {
      assert.deepEqual(twice.segmentDomains, curve.segmentDomains)
      assert.equal(twice.segments.length, curve.segments.length)
      closePoint(twice.segments[0].start, curve.segments[0].start)
      closePoint(twice.segments[1].center, curve.segments[1].center)
      closePoint(twice.segments[1].normal, curve.segments[1].normal)
      closePoint(twice.segments[1].xAxis, curve.segments[1].xAxis)
    } else {
      // arc / ellipse：显式 xAxis 的 fixture，两次镜像逐字段回到原值。
      closePoint(twice.center, curve.center)
      closePoint(twice.normal, curve.normal)
      closePoint(twice.xAxis, curve.xAxis)
      close(twice.startAngle, curve.startAngle, 0)
      close(twice.endAngle, curve.endAngle, 0)
    }
  }
})

test('defaultXAxis：与 bio-geo 的 planeBasis(normal).u 同口径', () => {
  closePoint(defaultXAxis([0, 0, 1]), [1, 0, 0], 0)
  closePoint(defaultXAxis([0, 0, -1]), [-1, 0, 0], 0)
  closePoint(defaultXAxis([1, 0, 0]), [0, 0, -1], 0)
})

/* ─────────────────────────── 失败面 ─────────────────────────── */

test('非有限输入 / 零长度镜像轴 / 未知曲线类型 → {error}，不抛', () => {
  const badDelta = translateCurve(LINE, [Number.NaN, 0, 0])
  assert.equal(typeof badDelta.error, 'string')
  assert.match(badDelta.error, /平移向量/)

  const badCenter = rotateCurve(LINE, [0, 0, 0], Number.POSITIVE_INFINITY)
  assert.equal(typeof badCenter.error, 'string')
  assert.match(badCenter.error, /旋转角度/)

  const badPivot = rotateCurve(LINE, [Number.NaN, 0, 0], 1)
  assert.equal(typeof badPivot.error, 'string')

  const coincident = mirrorCurve(LINE, [1, 1, 0], [1, 1, 0])
  assert.equal(typeof coincident.error, 'string')
  assert.match(coincident.error, /镜像线两点重合/)

  const zOnly = mirrorCurve(LINE, [1, 1, 0], [1, 1, 5])
  assert.equal(typeof zOnly.error, 'string', '只有 Z 不同 = XY 内零长度轴')
  assert.match(zOnly.error, /镜像线两点重合/)

  const badCurve = translateCurve({ kind: 'spline' }, [1, 0, 0])
  assert.equal(typeof badCurve.error, 'string')
  assert.match(badCurve.error, /不支持的曲线类型/)
})

test('polycurve 段里的坏曲线把段号带进错误里', () => {
  const broken = {
    kind: 'polycurve',
    segments: [LINE, { kind: 'spline' }],
    segmentDomains: [
      [0, 1],
      [1, 2],
    ],
    continuity: 'g0',
    closed: false,
  }
  const result = translateCurve(broken, [1, 0, 0])
  assert.equal(typeof result.error, 'string')
  assert.match(result.error, /第 2 段/)
})
