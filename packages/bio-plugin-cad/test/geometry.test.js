import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcEndpoints,
  arcFromThreePoints,
  arcMidpoint,
  arcPolyline,
  angleInArcRange,
  distanceToSegment,
  midpoint,
  normalizeAngle,
  rectangleCorners,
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
