/**
 * 类型化曲线纯几何（R4）：采样/长度/变换/拆分/连接/反转/偏移/降级。
 *
 * 数值口径与 `bio-geo` 对齐：弧长、椭圆积分、NURBS 采样都与服务端契约同量级；
 * 这里断言的是**客户端显示/编辑层**的纯函数，不涉及 DOM/three/HTTP。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TYPED_CURVE_KINDS,
  cloneCurveShape,
  curveShapeBounds,
  curveShapeEndpoints,
  curveShapeHistogram,
  curveShapeIsClosed,
  curveShapeLength,
  curveShapeOf,
  curveShapeSignature,
  curveShapeToNurbsShape,
  curveShapeSubRange,
  editCurveShape,
  ellipseCircumference,
  isTypedCurveObject,
  joinCurveShapes,
  offsetCurveShape,
  reverseCurveShape,
  sampleCurveShape,
  splitCurveShape,
  transformCurveShape,
  trimCurveShape,
  typedCurveCreateSpec,
} from '../geo-typed-curve.js'

function near(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: 期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

function identityTransform() {
  return {
    mapPoint: (point) => [...point],
    mapVector: (vector) => [...vector],
    uniform: true,
    scale: 1,
  }
}

const LINE = { kind: 'line', start: [0, 0, 0], end: [3, 4, 0] }
const ARC = {
  kind: 'arc',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI / 2,
}
const CIRCLE = { ...ARC, endAngle: Math.PI * 2 }
const ELLIPSE = {
  kind: 'ellipse',
  center: [1, 2, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  majorRadius: 4,
  minorRadius: 2,
  startAngle: 0,
  endAngle: Math.PI * 2,
}
const POLYLINE = {
  kind: 'polyline',
  vertices: [
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
    [0, 1, 0],
  ],
  closed: true,
}
const POLYCURVE = {
  kind: 'polycurve',
  segments: [
    { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
    {
      kind: 'arc',
      center: [2, 1, 0],
      normal: [0, 0, 1],
      radius: 1,
      startAngle: -Math.PI / 2,
      endAngle: 0,
    },
  ],
  continuity: 'g0',
  closed: false,
}
const NURBS_LINE = {
  kind: 'nurbs-curve',
  degree: 1,
  controlPoints: [
    [0, 0, 0],
    [6, 0, 0],
  ],
  knots: [0, 1],
  multiplicities: [2, 2],
  periodic: false,
}

test('六种曲线 kind 与形状读取：文档对象 → shape；坏数据返回 undefined', () => {
  assert.deepEqual(TYPED_CURVE_KINDS, [
    'line',
    'arc',
    'ellipse',
    'polyline',
    'polycurve',
    'nurbs-curve',
  ])
  for (const shape of [LINE, ARC, ELLIPSE, POLYLINE, POLYCURVE, NURBS_LINE]) {
    const object = { ...shape, id: 'cv-1', layerId: 'ly-1', style: { name: 'x' } }
    const parsed = curveShapeOf(object)
    assert.equal(parsed.kind, shape.kind)
    assert.equal(isTypedCurveObject(object), true)
  }
  assert.equal(curveShapeOf({ kind: 'line', start: [0, 0, 0], end: [0, 0, 0] }), undefined)
  assert.equal(curveShapeOf({ kind: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: -1, startAngle: 0, endAngle: 1 }), undefined)
  assert.equal(curveShapeOf({ kind: 'polycurve', segments: [POLYCURVE] }), undefined)
  assert.equal(curveShapeOf(null), undefined)
  assert.equal(curveShapeOf({ kind: 'nurbs-curve' }), undefined)
})

test('采样：线/弧/整圆/椭圆/折线/复合曲线/NURBS 的点数与闭合语义', () => {
  assert.deepEqual(sampleCurveShape(LINE).points, [[0, 0, 0], [3, 4, 0]])
  assert.equal(sampleCurveShape(LINE).closed, false)

  const arc = sampleCurveShape(ARC, 8)
  assert.equal(arc.points.length, 9)
  near(arc.points[0][0], 2, 1e-12, '弧起点 x')
  near(arc.points[arc.points.length - 1][1], 2, 1e-12, '弧终点 y')
  assert.equal(arc.closed, false)

  const circle = sampleCurveShape(CIRCLE, 16)
  assert.equal(circle.points.length, 17)
  assert.equal(circle.closed, true)
  near(circle.points[0][0], circle.points[16][0], 1e-12, '整圆首尾 x 重合')
  near(circle.points[0][1], circle.points[16][1], 1e-12, '整圆首尾 y 重合')

  const ellipse = sampleCurveShape(ELLIPSE, 16)
  assert.equal(ellipse.closed, true)
  near(ellipse.points[0][0], 5, 1e-12, '椭圆长轴端点 x')
  near(ellipse.points[4][1], 4, 1e-9, '椭圆短轴端点 y')

  const polyline = sampleCurveShape(POLYLINE)
  assert.equal(polyline.points.length, 4)
  assert.equal(polyline.closed, true)

  const polycurve = sampleCurveShape(POLYCURVE, 8)
  assert.equal(polycurve.closed, false)
  near(polycurve.points[0][0], 0, 1e-12, '复合曲线起点')
  near(polycurve.points[polycurve.points.length - 1][0], 3, 1e-9, '复合曲线终点')

  const nurbs = sampleCurveShape(NURBS_LINE, 4)
  assert.equal(nurbs.points.length, 5)
  near(nurbs.points[nurbs.points.length - 1][0], 6, 1e-9, 'NURBS 终点')
})

test('长度：线/弧/整圆/椭圆数值积分/闭合折线/复合曲线/NURBS 采样', () => {
  near(curveShapeLength(LINE), 5, 1e-12, '3-4-5 直线')
  near(curveShapeLength(ARC), Math.PI, 1e-12, '半圆? 90° 弧')
  near(curveShapeLength(CIRCLE), Math.PI * 4, 1e-12, '整圆')
  // a=4,b=2 的椭圆周长（标准值 19.376896441095…）。
  const expectedEllipse = 19.376896441095477
  near(curveShapeLength(ELLIPSE), expectedEllipse, 1e-6, '椭圆周长')
  near(ellipseCircumference(1, 1), Math.PI * 2, 1e-12, '圆退化')
  near(curveShapeLength(POLYLINE), 6, 1e-12, '闭合矩形周长')
  near(curveShapeLength(POLYCURVE), 2 + Math.PI / 2, 1e-9, '复合曲线长度')
  near(curveShapeLength(NURBS_LINE), 6, 1e-6, '1 次 NURBS 线段')
})

test('闭合判定 / 端点 / 包围盒', () => {
  assert.equal(curveShapeIsClosed(LINE), false)
  assert.equal(curveShapeIsClosed(CIRCLE), true)
  assert.equal(curveShapeIsClosed(ARC), false)
  assert.equal(curveShapeIsClosed(ELLIPSE), true)
  assert.equal(curveShapeIsClosed(POLYLINE), true)
  assert.equal(curveShapeIsClosed(POLYCURVE), false)
  assert.equal(curveShapeIsClosed(NURBS_LINE), false)

  const ends = curveShapeEndpoints(ARC)
  near(ends.start[0], 2, 1e-12, '弧起点 x')
  near(ends.end[1], 2, 1e-12, '弧终点 y')

  const bounds = curveShapeBounds(CIRCLE)
  near(bounds.min[0], -2, 1e-9, '整圆 bbox min x')
  near(bounds.max[1], 2, 1e-9, '整圆 bbox max y')
})

test('反向：line/polyline/arc/ellipse/polycurve/NURBS 都保型且端点交换', () => {
  const line = reverseCurveShape(LINE)
  assert.deepEqual(line, { kind: 'line', start: [3, 4, 0], end: [0, 0, 0] })

  const arc = reverseCurveShape(ARC)
  assert.equal(arc.kind, 'arc')
  near(arc.startAngle, -Math.PI / 2, 1e-12, '弧反向起角')
  near(arc.endAngle, -0, 1e-12, '弧反向止角')
  const arcEnds = curveShapeEndpoints(arc)
  near(arcEnds.start[1], 2, 1e-9, '弧反向后起点是原终点')
  near(arcEnds.end[0], 2, 1e-9, '弧反向后终点是原起点')

  const polyline = reverseCurveShape(POLYLINE)
  assert.deepEqual(polyline.vertices[0], [0, 1, 0])
  assert.equal(polyline.closed, true)

  const ellipse = reverseCurveShape(ELLIPSE)
  assert.equal(ellipse.kind, 'ellipse')
  near(ellipse.majorRadius, 4, 1e-12, '椭圆反向半轴')

  const polycurve = reverseCurveShape(POLYCURVE)
  assert.equal(polycurve.kind, 'polycurve')
  assert.equal(polycurve.segments[0].kind, 'arc')
  assert.equal(polycurve.segments[1].kind, 'line')

  const nurbs = reverseCurveShape(NURBS_LINE)
  assert.deepEqual(nurbs.controlPoints[0], [6, 0, 0])
  assert.deepEqual(nurbs.controlPoints[1], [0, 0, 0])
  near(curveShapeLength(nurbs), 6, 1e-6, 'NURBS 反向长度不变')
})

test('变换：移动/旋转/等比缩放保型；非等比缩放 arc/ellipse 显式降级 NURBS', () => {
  const move = transformCurveShape(ARC, {
    mapPoint: (point) => [point[0] + 10, point[1] - 2, point[2] + 1],
    mapVector: (vector) => [...vector],
    uniform: true,
    scale: 1,
  })
  assert.equal(move.ok, true)
  assert.equal(move.shape.kind, 'arc')
  assert.deepEqual(move.shape.center, [10, -2, 1])
  near(move.shape.radius, 2, 1e-12, '移动不改半径')

  const rotate = transformCurveShape(ARC, {
    mapPoint: (point) => [-point[1], point[0], point[2]],
    mapVector: (vector) => [-vector[1], vector[0], vector[2]],
    uniform: true,
    scale: 1,
  })
  assert.equal(rotate.shape.kind, 'arc')
  near(rotate.shape.startAngle, 0, 1e-12, '旋转不改起角')
  near(rotate.shape.normal[2], 1, 1e-12, '旋转不改法向')

  const uniformScale = transformCurveShape(ELLIPSE, {
    mapPoint: (point) => [point[0] * 2, point[1] * 2, point[2] * 2],
    mapVector: (vector) => [vector[0] * 2, vector[1] * 2, vector[2] * 2],
    uniform: true,
    scale: 2,
  })
  assert.equal(uniformScale.shape.kind, 'ellipse')
  near(uniformScale.shape.majorRadius, 8, 1e-12, '椭圆长半轴等比放大')
  near(uniformScale.shape.minorRadius, 4, 1e-12, '椭圆短半轴等比放大')

  const nonUniform = transformCurveShape(ARC, {
    mapPoint: (point) => [point[0] * 2, point[1], point[2]],
    mapVector: (vector) => [vector[0] * 2, vector[1], vector[2]],
    uniform: false,
    scale: 2,
  })
  assert.equal(nonUniform.ok, true)
  assert.equal(nonUniform.shape.kind, 'nurbs-curve')
  assert.equal(nonUniform.downgraded, true)
  assert.ok(nonUniform.warnings.length > 0, '降级必须带 warning')
  // 降级后的 NURBS 采样应贴合缩放后的弧（非等比缩放：x 半径 4、y 半径 2）。
  const sampled = sampleCurveShape(nonUniform.shape, 16)
  near(sampled.points[0][0], 4, 1e-9, '降级后起点 x')
  near(sampled.points[sampled.points.length - 1][1], 2, 1e-9, '降级后终点 y')
  // 有理二次参数化与角度参数不同，比较几何：所有点落在 x/4、y/2 的椭圆上。
  let maxConicError = 0
  for (const point of sampled.points) {
    maxConicError = Math.max(maxConicError, Math.abs((point[0] / 4) ** 2 + (point[1] / 2) ** 2 - 1))
  }
  assert.ok(maxConicError < 1e-9, `降级后几何偏差 ${maxConicError}`)

  const line = transformCurveShape(LINE, {
    mapPoint: (point) => [point[0] * 3, point[1] * 0.5, point[2]],
    mapVector: (vector) => vector,
    uniform: false,
    scale: 1,
  })
  assert.equal(line.shape.kind, 'line')
  assert.equal(line.downgraded, false)

  const polycurve = transformCurveShape(POLYCURVE, {
    mapPoint: (point) => [point[0] * 2, point[1], point[2]],
    mapVector: (vector) => [vector[0] * 2, vector[1], vector[2]],
    uniform: false,
    scale: 2,
  })
  assert.equal(polycurve.shape.kind, 'polycurve', '复合曲线整体保型')
  assert.equal(polycurve.downgraded, true, '内部弧段降级要计入')
})

test('镜像：arc/ellipse 用翻法向保型，端点与几何精确反射', () => {
  // 关于 XZ 平面反射：y → -y。反射矩阵 det=-1，法向应翻成 -Rn。
  const reflect = (point) => [point[0], -point[1], point[2]]
  const reflectVector = (vector) => [vector[0], -vector[1], vector[2]]
  const mapper = {
    mapPoint: reflect,
    mapVector: reflectVector,
    uniform: true,
    reversed: true,
    scale: 1,
  }
  const arc = transformCurveShape(ARC, mapper)
  assert.equal(arc.shape.kind, 'arc')
  const ends = curveShapeEndpoints(arc.shape)
  near(ends.start[0], 2, 1e-9, '镜像弧起点 x')
  near(ends.start[1], 0, 1e-9, '镜像弧起点 y')
  near(ends.end[0], 0, 1e-9, '镜像弧终点 x')
  near(ends.end[1], -2, 1e-9, '镜像弧终点 y')
  // 中间点（45°）也应精确落在反射位置。
  const sampled = sampleCurveShape(arc.shape, 8)
  const middle = sampled.points[4]
  near(middle[0], Math.SQRT2, 1e-9, '镜像弧中点 x')
  near(middle[1], -Math.SQRT2, 1e-9, '镜像弧中点 y')
})

test('按参数拆分：line/arc/ellipse/polyline/polycurve 保型；NURBS 交给内核', () => {
  const line = splitCurveShape(LINE, [0.5])
  assert.equal(line.ok, true)
  assert.equal(line.shapes.length, 2)
  assert.deepEqual(line.shapes[0], { kind: 'line', start: [0, 0, 0], end: [1.5, 2, 0] })
  assert.deepEqual(line.shapes[1], { kind: 'line', start: [1.5, 2, 0], end: [3, 4, 0] })

  const arc = splitCurveShape(ARC, [0.5])
  assert.equal(arc.ok, true)
  assert.equal(arc.shapes[0].kind, 'arc')
  near(arc.shapes[0].endAngle, Math.PI / 4, 1e-12, '弧拆分角度')

  const ellipse = splitCurveShape(ELLIPSE, [0.25, 0.75])
  assert.equal(ellipse.ok, true)
  assert.equal(ellipse.shapes.length, 3)
  assert.equal(ellipse.shapes[1].kind, 'ellipse')
  near(ellipse.shapes[1].startAngle, Math.PI / 2, 1e-12, '椭圆拆分区间起角')

  const polyline = splitCurveShape(
    { kind: 'polyline', vertices: [[0, 0, 0], [2, 0, 0], [2, 2, 0]], closed: false },
    [0.5],
  )
  assert.equal(polyline.ok, true)
  assert.equal(polyline.shapes.length, 2)
  near(polyline.shapes[0].vertices[polyline.shapes[0].vertices.length - 1][0], 2, 1e-12, '折线切点 x')
  near(polyline.shapes[0].vertices[polyline.shapes[0].vertices.length - 1][1], 0, 1e-12, '折线切点 y')

  const polycurve = splitCurveShape(POLYCURVE, [0.5])
  assert.equal(polycurve.ok, true)
  assert.equal(polycurve.shapes.length, 2)
  assert.equal(polycurve.shapes[0].kind, 'polycurve')
  assert.equal(polycurve.shapes[1].kind, 'polycurve')

  const nurbs = splitCurveShape(NURBS_LINE, [0.5])
  assert.equal(nurbs.ok, false)
  assert.equal(nurbs.code, 'kernel')
})

test('修剪：保留区间保型；子区间端点落在原曲线上', () => {
  const trimmed = trimCurveShape(ARC, [[0.25, 0.75]])
  assert.equal(trimmed.ok, true)
  assert.equal(trimmed.shapes[0].kind, 'arc')
  near(trimmed.shapes[0].startAngle, Math.PI / 8, 1e-12, '修剪起角')
  near(trimmed.shapes[0].endAngle, (3 * Math.PI) / 8, 1e-12, '修剪止角')

  const line = curveShapeSubRange(LINE, 0.2, 0.8)
  near(line.start[0], 0.6, 1e-9, '线的子区间起点')
  near(line.end[1], 3.2, 1e-9, '线的子区间终点')

  const polyline = trimCurveShape(
    { kind: 'polyline', vertices: [[0, 0, 0], [4, 0, 0], [8, 0, 0]], closed: false },
    [[0.25, 0.75]],
  )
  assert.equal(polyline.ok, true)
  assert.equal(polyline.shapes[0].kind, 'polyline')
  near(polyline.shapes[0].vertices[0][0], 2, 1e-9, '折线修剪起点')
  near(polyline.shapes[0].vertices[polyline.shapes[0].vertices.length - 1][0], 6, 1e-9, '折线修剪终点')
})

test('连接：同端点 → polycurve（保每段类型），自动翻转方向；分叉/断口拒绝', () => {
  const joined = joinCurveShapes([
    { kind: 'line', start: [2, 0, 0], end: [0, 0, 0] },
    ARC,
  ])
  assert.equal(joined.ok, true)
  assert.equal(joined.shape.kind, 'polycurve')
  assert.equal(joined.shape.segments.length, 2)
  // 从输入顺序的第一个自由端点（线终点 0,0,0）出发：第一段是翻转后的线，
  // 第二段是弧。连接结果不改变每段类型。
  assert.equal(joined.shape.segments[0].kind, 'line')
  assert.deepEqual(joined.shape.segments[0].start, [0, 0, 0])
  assert.deepEqual(joined.shape.segments[0].end, [2, 0, 0])
  assert.equal(joined.shape.segments[1].kind, 'arc')

  const closed = joinCurveShapes([
    { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
    { kind: 'line', start: [1, 0, 0], end: [1, 1, 0] },
    { kind: 'line', start: [1, 1, 0], end: [0, 0, 0] },
  ])
  assert.equal(closed.ok, true)
  assert.equal(closed.shape.closed, true)

  const gap = joinCurveShapes([
    { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
    { kind: 'line', start: [2, 0, 0], end: [3, 0, 0] },
  ])
  assert.equal(gap.ok, false)

  const closedCurve = joinCurveShapes([CIRCLE, { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }])
  assert.equal(closedCurve.ok, false)
})

test('偏移：圆弧解析保型；非圆椭圆显式 approximate；line 明确拒绝', () => {
  const arc = offsetCurveShape(ARC, 1)
  assert.equal(arc.ok, true)
  assert.equal(arc.shape.kind, 'arc')
  near(arc.shape.radius, 3, 1e-12, '外偏移半径')
  near(arc.shape.center[0], 0, 1e-12, '偏移不改圆心')

  const inward = offsetCurveShape(ARC, -1)
  assert.equal(inward.ok, true)
  near(inward.shape.radius, 1, 1e-12, '内偏移半径')

  const tooFar = offsetCurveShape(ARC, -3)
  assert.equal(tooFar.ok, false)

  const ellipse = offsetCurveShape(ELLIPSE, 0.5)
  assert.equal(ellipse.ok, false)
  assert.equal(ellipse.approximate, true)

  const line = offsetCurveShape(LINE, 1)
  assert.equal(line.ok, false)
  assert.equal(line.code, 'offset-kind')
})

test('NURBS 降级：整圆/椭圆周期 8 极点精确有理二次，采样偏差 < 1e-9', () => {
  const nurbs = curveShapeToNurbsShape(CIRCLE)
  assert.equal(nurbs.kind, 'nurbs-curve')
  assert.equal(nurbs.degree, 2)
  // 整圈用周期表示（8 极点），避免钳制表示复制首尾极点被文档校验拒绝。
  assert.equal(nurbs.controlPoints.length, 8)
  assert.equal(nurbs.weights.length, 8)
  assert.equal(nurbs.periodic, true)
  near(nurbs.weights[1], Math.SQRT1_2, 1e-12, '控制点权 = cos45°')
  // 有理二次参数化与圆弧的角度参数不一致，比较**几何**：每个采样点到圆心的
  // 距离都必须等于半径（整条曲线落在同一圆上）。
  const downgraded = sampleCurveShape(nurbs, 64)
  let maxRadialError = 0
  for (const point of downgraded.points) {
    maxRadialError = Math.max(maxRadialError, Math.abs(Math.hypot(point[0], point[1]) - 2))
  }
  assert.ok(maxRadialError < 1e-9, `整圆降级半径偏差 ${maxRadialError}`)

  const ellipse = curveShapeToNurbsShape(ELLIPSE)
  assert.equal(ellipse.controlPoints.length, 8)
  assert.equal(ellipse.periodic, true)
  const ellipseDowngraded = sampleCurveShape(ellipse, 64)
  let ellipseDeviation = 0
  for (const point of ellipseDowngraded.points) {
    const normalized =
      ((point[0] - 1) / 4) ** 2 + ((point[1] - 2) / 2) ** 2
    ellipseDeviation = Math.max(ellipseDeviation, Math.abs(normalized - 1))
  }
  assert.ok(ellipseDeviation < 1e-9, `椭圆降级偏差 ${ellipseDeviation}`)
})

test('参数编辑：线端点 / 弧半径角度 / 椭圆轴 / 折线顶点增删 / NURBS 权重', () => {
  const line = editCurveShape(LINE, { end: [6, 8, 0] })
  assert.deepEqual(line.shape.end, [6, 8, 0])
  assert.equal(editCurveShape(LINE, { start: [3, 4, 0], end: [3, 4, 0] }).ok, false)

  const arc = editCurveShape(ARC, { radius: 3, startAngle: 0.1, endAngle: 0.9 })
  near(arc.shape.radius, 3, 1e-12, '弧半径编辑')
  assert.equal(editCurveShape(ARC, { radius: 0 }).ok, false)

  const ellipse = editCurveShape(ELLIPSE, { majorRadius: 6, minorRadius: 3 })
  near(ellipse.shape.majorRadius, 6, 1e-12, '椭圆长轴编辑')
  assert.equal(editCurveShape(ELLIPSE, { majorRadius: 1, minorRadius: 2 }).ok, false)

  const polyline = editCurveShape(POLYLINE, { addVertexAfter: 1, vertex: [3, 0, 0] })
  assert.equal(polyline.shape.vertices.length, 5)
  const shrunk = editCurveShape(POLYLINE, { removeVertex: 1 })
  assert.equal(shrunk.shape.vertices.length, 3)

  const nurbs = editCurveShape(NURBS_LINE, {
    degree: 2,
    controlPoints: [
      [0, 0, 0],
      [3, 1, 0],
      [6, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    weights: [1, 2, 1],
  })
  assert.equal(nurbs.shape.controlPoints.length, 3)
  assert.deepEqual(nurbs.shape.weights, [1, 2, 1])
})

test('创建 spec / 指纹 / 直方图 / 深拷贝不共享数组', () => {
  const spec = typedCurveCreateSpec(LINE)
  assert.deepEqual(spec, LINE)
  assert.notEqual(spec.start, LINE.start, '创建 spec 必须深拷贝')

  const copy = cloneCurveShape(POLYCURVE)
  copy.segments[0].start[0] = 99
  assert.equal(POLYCURVE.segments[0].start[0], 0, '深拷贝不能改到原形状')

  assert.notEqual(curveShapeSignature(LINE), curveShapeSignature({ ...LINE, end: [3, 5, 0] }))
  assert.deepEqual(curveShapeHistogram([LINE, ARC, ELLIPSE, POLYLINE, POLYCURVE, NURBS_LINE]), {
    line: 1,
    arc: 1,
    ellipse: 1,
    polyline: 1,
    polycurve: 1,
    'nurbs-curve': 1,
  })
  assert.deepEqual(curveShapeHistogram([null, { kind: 'point' }]), {
    line: 0,
    arc: 0,
    ellipse: 0,
    polyline: 0,
    polycurve: 0,
    'nurbs-curve': 0,
  })
  assert.equal(identityTransform().scale, 1)
})
