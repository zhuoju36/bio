import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcEndpoints,
  entityBounds,
  arcFromThreePoints,
  arcMidpoint,
  arcPolyline,
  angleInArcRange,
  distanceToSegment,
  midpoint,
  normalizeAngle,
  chamferLines,
  circleCircleIntersections,
  distanceToEntity,
  dividePositions,
  entityLength,
  filletLines,
  lineCircleIntersections,
  measurePositions,
  mirrorEntity,
  mirrorPoint,
  projectPointOnSegment,
  rotateEntity,
  rotatePoint,
  scaleEntity,
  rectangleCorners,
  segmentIntersection,
} from '../client/geometry.js'

const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance

test('几何：点到线段距离（含端点外推）', () => {
  assert.equal(distanceToSegment(5, 3, 0, 0, 10, 0), 3)
  assert.equal(distanceToSegment(-2, 0, 0, 0, 10, 0), 2, '端点外应量到端点')
  assert.equal(distanceToSegment(5, 0, 0, 0, 10, 0), 0)
})

test('几何：中线与矩形四角', () => {
  assert.deepEqual(midpoint(0, 0, 10, 4), [5, 2])
  // 对角点顺序无关，四角按逆时针返回
  assert.deepEqual(rectangleCorners(10, 4, 0, 0), [
    [0, 0],
    [10, 0],
    [10, 4],
    [0, 4],
  ])
})

test('几何：角度归一化到 [0, 2π)', () => {
  assert.ok(near(normalizeAngle(-Math.PI / 2), (3 * Math.PI) / 2))
  assert.ok(near(normalizeAngle(3 * Math.PI), Math.PI))
})

test('几何：三点弧求圆心与半径（半圆）', () => {
  // 起点 (-1,0)、终点 (1,0)、弧上点 (0,1) → 圆心 (0,0)、半径 1
  const arc = arcFromThreePoints(-1, 0, 1, 0, 0, 1)
  assert.ok(arc)
  assert.ok(near(arc.cx, 0, 1e-9))
  assert.ok(near(arc.cy, 0, 1e-9))
  assert.ok(near(arc.r, 1, 1e-9))
  // 从 (-1,0) 经 (0,1) 到 (1,0)：角度 π → π/2 → 0 是**递减**，即顺时针
  assert.equal(arc.counterClockwise, false, '经上半圆应为顺时针')
})

test('几何：三点弧无论方向，点集都正确', () => {
  // 上半圆：存储的 [startAngle, endAngle] 按逆时针扫描恰好覆盖同一段弧
  const upper = arcFromThreePoints(-1, 0, 1, 0, 0, 1)
  const upperPoints = arcPolyline(upper.cx, upper.cy, upper.r, upper.startAngle, upper.endAngle, 16)
  const upperMidX = upperPoints[Math.floor(upperPoints.length / 2) - 1]
  const upperMidY = upperPoints[Math.floor(upperPoints.length / 2)]
  assert.ok(upperMidY > 0.9, `中点应在上半圆，实际 y=${upperMidY}`)
  assert.ok(Math.abs(upperMidX) < 0.1, `中点 x 应接近 0，实际 ${upperMidX}`)

  // 下半圆：经 (0,-1)
  const lower = arcFromThreePoints(-1, 0, 1, 0, 0, -1)
  const lowerPoints = arcPolyline(lower.cx, lower.cy, lower.r, lower.startAngle, lower.endAngle, 16)
  const lowerMidY = lowerPoints[Math.floor(lowerPoints.length / 2)]
  assert.ok(lowerMidY < -0.9, `中点应在下半圆，实际 y=${lowerMidY}`)
})

test('几何：三点共线返回 null 而不是乱画一个圆', () => {
  assert.equal(arcFromThreePoints(0, 0, 1, 1, 2, 2), null)
})

test('几何：弧端点与弧中点落在圆上', () => {
  const arc = arcFromThreePoints(-1, 0, 1, 0, 0, 1)
  const ends = arcEndpoints(arc.cx, arc.cy, arc.r, arc.startAngle, arc.endAngle)
  for (const [x, y] of ends) assert.ok(near(Math.hypot(x, y), 1, 1e-9))

  const [mx, my] = arcMidpoint(arc.cx, arc.cy, arc.r, arc.startAngle, arc.endAngle)
  assert.ok(near(Math.hypot(mx, my), 1, 1e-9))
  assert.ok(near(my, 1, 1e-9), '半圆的中点在 (0,1)')
})

test('几何：弧离散点数与端点吻合', () => {
  const points = arcPolyline(0, 0, 1, 0, Math.PI / 2, 8)
  assert.equal(points.length, (8 + 1) * 2)
  assert.ok(near(points[0], 1))
  assert.ok(near(points[1], 0))
  assert.ok(near(points[points.length - 2], 0, 1e-9))
  assert.ok(near(points[points.length - 1], 1, 1e-9))
})

test('几何：角度是否落在弧区间内（含跨 0 的情形）', () => {
  // 0 → π/2
  assert.ok(angleInArcRange(Math.PI / 4, 0, Math.PI / 2))
  assert.ok(!angleInArcRange(Math.PI, 0, Math.PI / 2))
  // 跨 0：π/2 → 3π/2（经 π）
  assert.ok(angleInArcRange(Math.PI, Math.PI / 2, (3 * Math.PI) / 2))
  assert.ok(!angleInArcRange(0, Math.PI / 2, (3 * Math.PI) / 2))
})

test('几何：线段 × 线段求交（十字、端点接触、平行、延长才交）', () => {
  // 十字：两条对角线的中点
  const cross = segmentIntersection(0, 0, 10, 10, 0, 10, 10, 0)
  assert.ok(cross)
  assert.ok(near(cross.x, 5))
  assert.ok(near(cross.y, 5))
  assert.ok(near(cross.t, 0.5))
  assert.ok(near(cross.u, 0.5))

  // T 形：一条的端点落在另一条中间，端点接触算相交
  const touch = segmentIntersection(0, 5, 10, 5, 5, 5, 5, 15)
  assert.ok(touch)
  assert.ok(near(touch.x, 5) && near(touch.y, 5))
  assert.ok(near(touch.t, 0.5))

  // 平行与共线：没有唯一交点
  assert.equal(segmentIntersection(0, 0, 10, 0, 0, 1, 10, 1), null, '平行')
  assert.equal(segmentIntersection(0, 0, 10, 0, 5, 0, 15, 0), null, '共线有无穷多交点')

  // 延长后才交：线段范围外不算相交
  assert.equal(segmentIntersection(0, 0, 1, 0, 0, 1, 0, 5), null)
})

test('几何：线段 × 圆求交（穿过、相切、相离、线段够不到）', () => {
  const through = lineCircleIntersections(-5, 0, 5, 0, 0, 0, 2)
  assert.equal(through.length, 2)
  assert.ok(near(Math.abs(through[0].x), 2, 1e-9))
  assert.ok(near(through[0].y, 0, 1e-9))

  // 切线：只有 1 个交点
  const tangent = lineCircleIntersections(-5, 2, 5, 2, 0, 0, 2)
  assert.equal(tangent.length, 1)
  assert.ok(near(tangent[0].x, 0, 1e-9))
  assert.ok(near(tangent[0].y, 2, 1e-9))

  assert.equal(lineCircleIntersections(-5, 3, 5, 3, 0, 0, 2).length, 0, '相离')
  assert.equal(lineCircleIntersections(3, 0, 5, 0, 0, 0, 2).length, 0, '线段在圆外')
})

test('几何：圆 × 圆求交（两交点、相切、相离、同心）', () => {
  // 半径 1，圆心 (0,0) 与 (1,0)：交点在 x=0.5，y=±√3/2
  const pair = circleCircleIntersections(0, 0, 1, 1, 0, 1)
  assert.equal(pair.length, 2)
  for (const point of pair) {
    assert.ok(near(point.x, 0.5, 1e-9))
    assert.ok(near(Math.abs(point.y), Math.sqrt(3) / 2, 1e-9))
  }

  const tangent = circleCircleIntersections(0, 0, 1, 2, 0, 1)
  assert.equal(tangent.length, 1, '外切只有 1 个交点')
  assert.ok(near(tangent[0].x, 1, 1e-9))

  assert.equal(circleCircleIntersections(0, 0, 1, 5, 0, 1).length, 0, '相离')
  assert.equal(circleCircleIntersections(0, 0, 1, 0, 0, 1).length, 0, '同心无孤立交点')
})

test('几何：点到线段的投影参数（含夹取到端点）', () => {
  const middle = projectPointOnSegment(5, 3, 0, 0, 10, 0)
  assert.ok(near(middle.t, 0.5))
  assert.ok(near(middle.y, 0))

  const before = projectPointOnSegment(-4, 0, 0, 0, 10, 0)
  assert.equal(before.t, 0, '投影落在端点外时夹到 0')
  assert.equal(before.x, 0)

  const after = projectPointOnSegment(14, 0, 0, 0, 10, 0)
  assert.equal(after.t, 1)
})

test('几何：图元到点的距离（命中测试与交点捕捉共用）', () => {
  assert.ok(near(distanceToEntity({ kind: 'line', points: [0, 0, 10, 0] }, 5, 3), 3))
  assert.ok(near(distanceToEntity({ kind: 'circle', points: [0, 0, 2] }, 0, 0), 2), '圆心到圆周')
  assert.equal(distanceToEntity({ kind: 'text', points: [0, 0] }, 3, 4), 5)
  assert.equal(distanceToEntity({ kind: 'other', points: [] }, 0, 0), Infinity)
})

test('几何：圆角（直角，R=2）的切点、圆心与弧', () => {
  const a1 = { x: 0, y: 0 }
  const a2 = { x: 10, y: 0 }
  const b1 = { x: 0, y: 0 }
  const b2 = { x: 0, y: 10 }
  const fillet = filletLines(a1, a2, b1, b2, 2)
  assert.ok(fillet)
  assert.ok(near(fillet.tangentA.x, 2) && near(fillet.tangentA.y, 0), '切点在 (2,0)')
  assert.ok(near(fillet.tangentB.x, 0) && near(fillet.tangentB.y, 2), '切点在 (0,2)')
  assert.ok(near(fillet.arc.cx, 2) && near(fillet.arc.cy, 2), '圆心在 (2,2)')
  assert.ok(near(fillet.arc.r, 2))
  // 圆角弧是短弧：圆心角 π/2
  const span = normalizeAngle(fillet.arc.endAngle - fillet.arc.startAngle)
  assert.ok(near(span, Math.PI / 2, 1e-9), `弧的圆心角应是 90°，实际 ${(span * 180) / Math.PI}`)
  // 弧的两端就是两个切点
  const ends = arcEndpoints(fillet.arc.cx, fillet.arc.cy, fillet.arc.r, fillet.arc.startAngle, fillet.arc.endAngle)
  const touches = (point) =>
    ends.some((end) => near(end[0], point.x, 1e-9) && near(end[1], point.y, 1e-9))
  assert.ok(touches(fillet.tangentA) && touches(fillet.tangentB))
})

test('几何：圆角半径 0 = 只收角，不产生弧', () => {
  const fillet = filletLines({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 }, 0)
  assert.ok(fillet)
  assert.equal(fillet.arc, null)
  assert.deepEqual(fillet.endA, { x: 10, y: 0 })
  assert.deepEqual(fillet.endB, { x: 0, y: 10 })
})

test('几何：圆角的两种失败（平行 / 半径超出线段）', () => {
  assert.equal(
    filletLines({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 }, 2),
    null,
    '平行线没有角点',
  )
  assert.equal(
    filletLines({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 }, 100),
    null,
    '半径 100 的切点落在两条线之外',
  )
})

test('几何：倒角的两条边各退一段', () => {
  const chamfer = chamferLines(
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    3,
    4,
  )
  assert.ok(chamfer)
  assert.deepEqual(chamfer.tangentA, { x: 3, y: 0 })
  assert.deepEqual(chamfer.tangentB, { x: 0, y: 4 })
  assert.equal(
    chamferLines({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 }, 50),
    null,
    '距离超出线段',
  )
})

test('几何：点关于直线镜像（轴为 y 轴 / 斜轴）', () => {
  assert.deepEqual(mirrorPoint(3, 4, 0, -10, 0, 10), [-3, 4], 'y 轴镜像翻转 x')
  // 轴 y=x：点 (3,1) 镜像到 (1,3)
  const mirrored = mirrorPoint(3, 1, 0, 0, 10, 10)
  assert.ok(near(mirrored[0], 1, 1e-9) && near(mirrored[1], 3, 1e-9))
  assert.deepEqual(mirrorPoint(3, 4, 1, 1, 1, 1), [3, 4], '退化轴原样返回')
})

test('几何：图元镜像（圆弧要翻转方向）', () => {
  const arc = { kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI / 2] }
  const mirrored = mirrorEntity(arc, -10, 0, 10, 0)
  assert.ok(mirrored)
  assert.equal(mirrored.points[0], 0)
  assert.equal(mirrored.points[1], 0)
  assert.equal(mirrored.points[2], 5)
  // x 轴镜像：0→0、π/2→-π/2（归一化 3π/2），起止交换
  assert.ok(near(mirrored.points[3], (3 * Math.PI) / 2, 1e-9))
  assert.ok(near(mirrored.points[4], 0, 1e-9))

  const text = { kind: 'text', layer: '标注', points: [2, 3], text: 'B1' }
  assert.deepEqual(mirrorEntity(text, 0, -10, 0, 10), {
    kind: 'text',
    layer: '标注',
    points: [-2, 3],
    text: 'B1',
  })
  assert.equal(mirrorEntity({ kind: 'other', layer: '0', points: [] }, 0, 0, 1, 1), null)
})

test('几何：点与图元绕基点旋转', () => {
  const rotated = rotatePoint(1, 0, 0, 0, Math.PI / 2)
  assert.ok(near(rotated[0], 0, 1e-9) && near(rotated[1], 1, 1e-9))

  const line = rotateEntity({ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }, 0, 0, Math.PI / 2)
  assert.ok(near(line.points[2], 0, 1e-9) && near(line.points[3], 10, 1e-9))

  // 圆弧：起止角同加旋转角
  const arc = rotateEntity(
    { kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI / 2] },
    0,
    0,
    Math.PI / 2,
  )
  assert.ok(near(arc.points[3], Math.PI / 2, 1e-9))
  assert.ok(near(arc.points[4], Math.PI, 1e-9))

  assert.equal(rotateEntity({ kind: 'other', layer: '0', points: [] }, 0, 0, 1), null)
})

test('几何：图元关于基点缩放（半径跟着缩放）', () => {
  const line = scaleEntity({ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }, 0, 0, 2)
  assert.ok(near(line.points[2], 20, 1e-9))

  const circle = scaleEntity({ kind: 'circle', layer: '柱', points: [5, 5, 3] }, 0, 0, 2)
  assert.deepEqual(circle.points, [10, 10, 6])

  const arc = scaleEntity({ kind: 'arc', layer: '梁', points: [0, 0, 5, 0, 1] }, 0, 0, 0.5)
  assert.ok(near(arc.points[2], 2.5, 1e-9))
  assert.equal(scaleEntity({ kind: 'line', layer: '梁', points: [0, 0, 1, 1] }, 0, 0, -1), null)
})

test('几何：定数等分（开放图元 N-1 点，圆 N 点）', () => {
  const line = { kind: 'line', layer: '梁', points: [0, 0, 10, 0] }
  const points = dividePositions(line, 5)
  assert.equal(points.length, 4)
  assert.deepEqual(points.map((point) => point[0]), [2, 4, 6, 8])

  const circle = { kind: 'circle', layer: '柱', points: [0, 0, 10] }
  const around = dividePositions(circle, 4)
  assert.equal(around.length, 4, '闭合图元给 4 个点')
  assert.ok(near(around[0][0], 10, 1e-9) && near(around[0][1], 0, 1e-9), '首点在 0°')
  assert.ok(near(around[1][0], 0, 1e-9) && near(around[1][1], 10, 1e-9))

  // 多段线按弧长等分（两段各长 5，共 10）
  const polyline = { kind: 'polyline', layer: '梁', points: [0, 0, 5, 0, 5, 5] }
  const along = dividePositions(polyline, 4)
  assert.deepEqual(along, [
    [2.5, 0],
    [5, 0],
    [5, 2.5],
  ])
})

test('几何：定距等分与图元长度', () => {
  const line = { kind: 'line', layer: '梁', points: [0, 0, 10, 0] }
  const points = measurePositions(line, 3)
  assert.deepEqual(points.map((point) => point[0]), [3, 6, 9])

  assert.equal(measurePositions(line, 0).length, 0, '距离必须为正')
  assert.equal(measurePositions(line, 20).length, 0, '距离超过长度就没有点')

  assert.ok(near(entityLength(line), 10))
  assert.ok(near(entityLength({ kind: 'circle', layer: '柱', points: [0, 0, 1] }), Math.PI * 2))
  assert.ok(near(entityLength({ kind: 'polyline', layer: '梁', points: [0, 0, 3, 4] }), 5))
  assert.equal(entityLength({ kind: 'text', layer: '标注', points: [0, 0] }), 0)
})

test('entityBounds：圆/弧按半径外扩，折线取点范围，无线图元为 null', () => {
  assert.deepEqual(entityBounds({ kind: 'circle', points: [5, 5, 2] }), {
    minX: 3,
    minY: 3,
    maxX: 7,
    maxY: 7,
  })
  assert.deepEqual(entityBounds({ kind: 'arc', points: [0, 0, 1, 0, 1.5] }), {
    minX: -1,
    minY: -1,
    maxX: 1,
    maxY: 1,
  })
  assert.deepEqual(entityBounds({ kind: 'line', points: [2, 3, -1, 8] }), {
    minX: -1,
    minY: 3,
    maxX: 2,
    maxY: 8,
  })
  assert.equal(entityBounds({ kind: 'text', points: [] }), null)
})
