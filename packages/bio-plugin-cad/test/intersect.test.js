/**
 * 求交与交点捕捉的单元测试。
 *
 * 三层各测各的：基元求交（geometry）→ 图元求交（这里）→ 捕捉候选筛选（这里）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entityIntersections, findIntersectionSnap, intersectionsAmong, primitivesOf } from '../client/intersect.js'
import { findSnap, resolvePoint } from '../client/snap.js'

const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance

const line = (id, points) => ({ id, kind: 'line', layer: '梁', points })
const circle = (id, points) => ({ id, kind: 'circle', layer: '柱', points })
const arc = (id, points) => ({ id, kind: 'arc', layer: '梁', points })

test('求交：图元拆成基元（多段线拆成多段）', () => {
  assert.deepEqual(primitivesOf(line(1, [0, 0, 10, 0])), [
    { type: 'segment', x1: 0, y1: 0, x2: 10, y2: 0 },
  ])
  assert.equal(primitivesOf({ id: 2, kind: 'polyline', points: [0, 0, 10, 0, 10, 10] }).length, 2)
  assert.equal(primitivesOf({ id: 3, kind: 'point', points: [0, 0] }).length, 0, '点没有可求交的几何')
  assert.equal(primitivesOf({ id: 4, kind: 'text', points: [0, 0] }).length, 0)
})

test('求交：线 × 线', () => {
  const points = entityIntersections(line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0]))
  assert.equal(points.length, 1)
  assert.ok(near(points[0].x, 5) && near(points[0].y, 5))
})

test('求交：线 × 多段线（每条边都参与）', () => {
  const polyline = { id: 2, kind: 'polyline', layer: '梁', points: [0, 0, 10, 0, 10, 10] }
  const points = entityIntersections(line(1, [5, -5, 5, 5]), polyline)
  assert.equal(points.length, 1, '只与底边相交')
  assert.ok(near(points[0].x, 5) && near(points[0].y, 0))

  // 斜穿过折点附近：底边与右边各一个交点
  const crossing = entityIntersections(line(1, [2, -2, 12, 2]), polyline)
  assert.equal(crossing.length, 2)
  assert.ok(crossing.some((point) => near(point.x, 7) && near(point.y, 0)))
  assert.ok(crossing.some((point) => near(point.x, 10) && near(point.y, 1.2)))
})

test('求交：线 × 圆（穿两点的都报）', () => {
  const points = entityIntersections(line(1, [-5, 0, 5, 0]), circle(2, [0, 0, 2]))
  assert.equal(points.length, 2)
  assert.deepEqual(
    points.map((point) => Math.round(point.x * 1e6) / 1e6),
    [-2, 2],
  )
})

test('求交：线 × 弧（角度区间外的交点要剔除）', () => {
  // 四分之一圆：r=2，只保留第一象限（0 → π/2）
  const quarter = arc(2, [0, 0, 2, 0, Math.PI / 2])

  // 整圆会被 x 轴交于 (±2,0)：只有 (2,0) 的角度 0 落在弧内
  const points = entityIntersections(line(1, [-5, 0, 5, 0]), quarter)
  assert.equal(points.length, 1, '圆的两个交点里只有 (2,0) 在弧上')
  assert.ok(near(points[0].x, 2) && near(points[0].y, 0))

  // 竖线 x=1 与圆交于 (1,±√3)：正角 60° 在弧内，负角 300° 不在
  const vertical = entityIntersections(line(3, [1, -5, 1, 5]), quarter)
  assert.equal(vertical.length, 1)
  assert.ok(near(vertical[0].x, 1) && near(vertical[0].y, Math.sqrt(3)), '只应留下上半支')
})

test('求交：圆 × 圆', () => {
  const points = entityIntersections(circle(1, [0, 0, 1]), circle(2, [1, 0, 1]))
  assert.equal(points.length, 2)
  for (const point of points) assert.ok(near(point.x, 0.5, 1e-9))
})

test('求交：共线相接只报端点，共线重叠不报虚假交点', () => {
  // 两条首尾相接的共线线段：共享端点 (10,0) 是**唯一**交点
  const touching = entityIntersections(line(1, [0, 0, 10, 0]), line(2, [10, 0, 20, 0]))
  assert.equal(touching.length, 1)
  assert.ok(near(touching[0].x, 10) && near(touching[0].y, 0))

  // 共线重叠：无穷多交点，不能瞎报一个"交点"
  assert.equal(entityIntersections(line(1, [0, 0, 10, 0]), line(2, [5, 0, 15, 0])).length, 0)
})

test('求交：一组图元两两求交并带上来源 id', () => {
  const entities = [line(1, [0, 0, 10, 0]), line(2, [5, -5, 5, 5]), line(3, [0, 10, 10, 10])]
  const points = intersectionsAmong(entities)
  assert.equal(points.length, 1, '只有 1 与 2 相交，3 是平行线')
  assert.deepEqual([points[0].a, points[0].b], [1, 2])
  assert.ok(near(points[0].x, 5) && near(points[0].y, 0))
})

test('交点捕捉：光标在交叉处时吸到精确交点', () => {
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]
  const snap = findIntersectionSnap(entities, 5.2, 4.8, 1)
  assert.ok(snap)
  assert.equal(snap.type, 'intersection')
  assert.ok(near(snap.x, 5) && near(snap.y, 5))
})

test('交点捕捉：超出容差不返回；只有一个图元时不求交', () => {
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]
  assert.equal(findIntersectionSnap(entities, 5.9, 4.1, 0.5), null, '距离交点 0.9 > 容差 0.5')
  assert.equal(findIntersectionSnap([line(1, [0, 0, 10, 10])], 5, 5, 1), null, '没有第二个图元')
})

test('交点捕捉：远端图元不参与求交（候选筛选）', () => {
  // 远处还有一条线穿过交点延长线，但它离光标很远，不该被算进来
  const entities = [
    line(1, [0, 0, 10, 10]),
    line(2, [0, 10, 10, 0]),
    line(3, [100, -100, 200, 0]),
  ]
  const snap = findIntersectionSnap(entities, 5, 5, 1)
  assert.ok(snap)
  assert.ok(near(snap.x, 5) && near(snap.y, 5))
})

test('交点捕捉：接入 findSnap / resolvePoint（端点/中点优先）', () => {
  const entities = [line(1, [0, 0, 10, 10]), line(2, [0, 10, 10, 0])]

  // 关掉端点/中点，只剩交点
  const intersectionOnly = { endpoint: false, midpoint: false, intersection: true }
  const resolved = resolvePoint(entities, 5.1, 4.9, 0.5, intersectionOnly)
  assert.ok(resolved.snap)
  assert.equal(resolved.snap.type, 'intersection')
  assert.ok(near(resolved.x, 5) && near(resolved.y, 5))

  // 全关时用原始坐标
  const raw = resolvePoint(entities, 5.1, 4.9, 0.5, { endpoint: false, midpoint: false, intersection: false })
  assert.equal(raw.snap, null)
  assert.equal(raw.x, 5.1)

  // 端点优先：光标贴着线段端点时不会被交点抢走
  const nearEndpoint = { endpoint: true, midpoint: false, intersection: true }
  const snap = findSnap(entities, 0.1, 0.1, 0.5, nearEndpoint)
  assert.equal(snap.type, 'endpoint')
})
