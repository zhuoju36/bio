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

test('捕捉：圆没有端点/中点（象限点属于另一类捕捉）', () => {
  assert.deepEqual(collectSnapPoints(CIRCLE), [])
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
