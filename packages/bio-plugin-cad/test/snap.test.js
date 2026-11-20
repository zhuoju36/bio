import assert from 'node:assert/strict'
import { test } from 'node:test'

import { collectSnapPoints, findSnap, resolvePoint } from '../client/snap.js'

const LINE = { id: 1, kind: 'line', layer: '梁', points: [0, 0, 10, 0] }
const POLYLINE = { id: 2, kind: 'polyline', layer: '梁', points: [0, 5, 10, 5, 10, 15] }
const CIRCLE = { id: 3, kind: 'circle', layer: '柱', points: [20, 20, 3] }
const ARC = { id: 4, kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI] }
const POINT = { id: 5, kind: 'point', layer: '梁', points: [40, 40] }

test('捕捉：线段给出两个端点与一个中点', () => {
  const points = collectSnapPoints(LINE)
  assert.equal(points.filter((p) => p.type === 'endpoint').length, 2)
  assert.equal(points.filter((p) => p.type === 'midpoint').length, 1)
  assert.deepEqual(
    points.find((p) => p.type === 'midpoint'),
    { x: 5, y: 0, type: 'midpoint', entityId: 1 },
  )
})

test('捕捉：多段线给出每个顶点与每段中点', () => {
  const points = collectSnapPoints(POLYLINE)
  assert.equal(points.filter((p) => p.type === 'endpoint').length, 3)
  assert.equal(points.filter((p) => p.type === 'midpoint').length, 2)
})

test('捕捉：圆给出圆心与四个象限点', () => {
  const points = collectSnapPoints(CIRCLE)
  assert.deepEqual(points.find((p) => p.type === 'center'), {
    x: 20,
    y: 20,
    type: 'center',
    entityId: 3,
  })
  const quadrants = points.filter((p) => p.type === 'quadrant')
  assert.equal(quadrants.length, 4)
  assert.ok(quadrants.some((p) => Math.abs(p.x - 23) < 1e-9 && Math.abs(p.y - 20) < 1e-9))
})

test('捕捉：圆弧只给出跨度内的象限点', () => {
  // 半圆（0..π）：0、90、180 在跨度内，270 不在
  const points = collectSnapPoints(ARC).filter((p) => p.type === 'quadrant')
  assert.equal(points.length, 3)
  assert.ok(points.every((p) => p.y >= -1e-9))
})

test('捕捉：圆心与象限点可取（findSnap）', () => {
  const center = findSnap([CIRCLE], 20.2, 20.1, 0.5, { center: true })
  assert.equal(center.type, 'center')
  const quadrant = findSnap([CIRCLE], 23.1, 20, 0.5, { quadrant: true })
  assert.equal(quadrant.type, 'quadrant')
  assert.ok(Math.abs(quadrant.x - 23) < 1e-9)
})

test('捕捉：垂足（需要上一个点）', () => {
  // 从 (5,5) 出发，光标靠近线上 (5,0) 处
  const snap = findSnap([LINE], 5, 0.2, 0.5, { perpendicular: true }, { x: 5, y: 5 })
  assert.equal(snap.type, 'perpendicular')
  assert.ok(Math.abs(snap.x - 5) < 1e-9 && Math.abs(snap.y) < 1e-9)
})

test('捕捉：切点（圆外一点到圆）', () => {
  const from = { x: 30, y: 20 }
  const snap = findSnap([CIRCLE], 20.9, 22.85, 0.6, { tangent: true }, from)
  assert.equal(snap.type, 'tangent')
  // 切点到圆心的距离必须等于半径
  assert.ok(Math.abs(Math.hypot(snap.x - 20, snap.y - 20) - 3) < 1e-9)
})

test('捕捉：最近点默认关闭，显式打开才生效', () => {
  assert.equal(findSnap([LINE], 3, 0.2, 0.5), null)
  const snap = findSnap([LINE], 3, 0.2, 0.5, {
    endpoint: false,
    midpoint: false,
    nearest: true,
  })
  assert.equal(snap.type, 'nearest')
  assert.ok(Math.abs(snap.x - 3) < 1e-9 && Math.abs(snap.y) < 1e-9)
})

test('捕捉：精确点优先于最近点', () => {
  const snap = findSnap([LINE], 0.2, 0.1, 0.5, {
    endpoint: true,
    midpoint: true,
    nearest: true,
  })
  assert.equal(snap.type, 'endpoint')
})

test('捕捉：垂足优先于最近点', () => {
  const snap = findSnap(
    [LINE],
    5,
    0.2,
    0.5,
    { endpoint: false, midpoint: false, perpendicular: true, nearest: true },
    { x: 5, y: 5 },
  )
  assert.equal(snap.type, 'perpendicular')
})

test('捕捉：圆弧给出两端点与弧中点', () => {
  const points = collectSnapPoints(ARC)
  assert.equal(points.filter((p) => p.type === 'endpoint').length, 2)
  const mid = points.find((p) => p.type === 'midpoint')
  assert.ok(mid)
  assert.ok(Math.abs(mid.x - 0) < 1e-9, `弧中点 x 应为 0，实际 ${mid.x}`)
  assert.ok(Math.abs(mid.y - 5) < 1e-9, `弧中点 y 应为 5，实际 ${mid.y}`)
})

test('捕捉：点图元可被捕捉', () => {
  assert.deepEqual(collectSnapPoints(POINT), [
    { x: 40, y: 40, type: 'endpoint', entityId: 5 },
  ])
})

test('捕捉：容差内取最近的点', () => {
  const snap = findSnap([LINE], 0.2, 0.1, 0.5)
  assert.equal(snap.type, 'endpoint')
  assert.equal(snap.x, 0)
})

test('捕捉：超出容差返回 null', () => {
  assert.equal(findSnap([LINE], 100, 100, 0.5), null)
})

test('捕捉：关掉端点后只剩中点', () => {
  const snap = findSnap([LINE], 0.1, 0, 0.5, { endpoint: false, midpoint: true })
  assert.equal(snap, null, '端点关掉后原处不应再命中')

  const mid = findSnap([LINE], 5.1, 0, 0.5, { endpoint: false, midpoint: true })
  assert.equal(mid.type, 'midpoint')
})

test('捕捉：全关时 resolvePoint 用原始坐标', () => {
  const resolved = resolvePoint([LINE], 3.3, 1.7, 1, { endpoint: false, midpoint: false })
  assert.equal(resolved.snap, null)
  assert.equal(resolved.x, 3.3)
  assert.equal(resolved.y, 1.7)
})

test('捕捉：命中时 resolvePoint 返回捕捉点的坐标', () => {
  const resolved = resolvePoint([LINE], 0.3, 0.2, 1)
  assert.ok(resolved.snap)
  assert.equal(resolved.x, 0)
  assert.equal(resolved.y, 0)
})
