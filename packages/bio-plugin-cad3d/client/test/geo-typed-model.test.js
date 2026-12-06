/**
 * R4：类型化曲线在客户端显示/拾取/属性层的接入。
 *
 * 锁：
 *  - v6 文档被识别为可绘制（R2 之后客户端曾只认 v5，导致整份文档“未加载”）；
 *  - buildDrawData 输出 line/arc/ellipse/polyline/polycurve 的折线、复合曲线
 *    分段、NURBS 控制点；
 *  - describeObject 按类型给属性（半径/扫角/长短轴/顶点数/段类型直方图/周长）；
 *  - 包围盒、框选轮廓、屏幕拾取、选择摘要、过滤器覆盖新 kind。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildDrawData,
  collectBounds,
  describeObject,
  groupObjects,
  objectOutline,
  pickInScreenSpace,
  selectionSummary,
} from '../geo-model.js'
import { filterTypeOfObject } from '../geo-filter.js'

const LAYERS = [{ id: 'ly-1', name: '曲线', visible: true, locked: false, order: 0 }]

function documentOf(objects) {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: LAYERS,
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: objects.length, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects,
  }
}

const LINE = { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [3, 4, 0] }
const ARC = {
  kind: 'arc',
  id: 'cv-2',
  layerId: 'ly-1',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI / 2,
}
const CIRCLE = {
  kind: 'arc',
  id: 'cv-3',
  layerId: 'ly-1',
  center: [10, 0, 0],
  normal: [0, 0, 1],
  radius: 1,
  startAngle: 0,
  endAngle: Math.PI * 2,
}
const ELLIPSE = {
  kind: 'ellipse',
  id: 'cv-4',
  layerId: 'ly-1',
  center: [0, 10, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  majorRadius: 4,
  minorRadius: 2,
  startAngle: 0,
  endAngle: Math.PI * 2,
}
const POLYLINE = {
  kind: 'polyline',
  id: 'cv-5',
  layerId: 'ly-1',
  vertices: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]],
  closed: true,
}
const POLYCURVE = {
  kind: 'polycurve',
  id: 'cv-6',
  layerId: 'ly-1',
  segments: [
    { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
    { kind: 'arc', center: [2, 1, 0], normal: [0, 0, 1], radius: 1, startAngle: -Math.PI / 2, endAngle: 0 },
  ],
  continuity: 'g0',
  closed: false,
}
const NURBS = {
  kind: 'nurbs-curve',
  id: 'cv-7',
  layerId: 'ly-1',
  degree: 2,
  controlPoints: [[0, 0, 0], [2, 2, 0], [4, 0, 0]],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

const DOCUMENT = documentOf([LINE, ARC, CIRCLE, ELLIPSE, POLYLINE, POLYCURVE, NURBS])

test('v6 文档可绘制：buildDrawData 覆盖六种曲线（分段/控制点字段）', () => {
  const data = buildDrawData(DOCUMENT)
  assert.equal(data.curves.length, 7)
  const byId = new Map(data.curves.map((curve) => [curve.id, curve]))
  assert.deepEqual(byId.get('cv-1').segments, [[0, 0, 0], [3, 4, 0]])
  assert.equal(byId.get('cv-1').length, 5)
  assert.equal(byId.get('cv-1').primitiveKind, 'line')
  assert.equal(byId.get('cv-2').primitiveKind, 'arc')
  assert.equal(byId.get('cv-3').closed, true)
  assert.equal(byId.get('cv-3').segments.length, 65)
  assert.equal(byId.get('cv-4').closed, true)
  assert.equal(byId.get('cv-5').primitiveKind, 'polyline')
  // 复合曲线分段显示：每段一个 {kind, segments, length}，并带段数与 continuity。
  assert.equal(byId.get('cv-6').partCount, 2)
  assert.deepEqual(byId.get('cv-6').parts.map((part) => part.kind), ['line', 'arc'])
  assert.equal(byId.get('cv-6').continuity, 'g0')
  // NURBS 控制点显示。
  assert.equal(byId.get('cv-7').controlPoints.length, 3)
  assert.equal(byId.get('cv-7').degree, 2)
})

test('属性摘要按类型：线/弧/椭圆/折线/复合曲线/NURBS 的专属字段', () => {
  const line = describeObject(DOCUMENT, 'cv-1')
  assert.equal(line.kindLabel, '直线')
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [3, 4, 0])
  assert.equal(line.length, 5)
  assert.ok(Math.abs(line.angle - Math.atan2(4, 3)) < 1e-12)

  const arc = describeObject(DOCUMENT, 'cv-2')
  assert.equal(arc.kindLabel, '圆弧')
  assert.equal(arc.radius, 2)
  assert.ok(Math.abs(arc.sweep - Math.PI / 2) < 1e-12)
  assert.equal(arc.fullCircle, false)
  assert.ok(Math.abs(arc.length - Math.PI) < 1e-12)
  assert.deepEqual(arc.normal, [0, 0, 1])

  const circle = describeObject(DOCUMENT, 'cv-3')
  assert.equal(circle.fullCircle, true)
  assert.ok(Math.abs(circle.length - Math.PI * 2) < 1e-12)

  const ellipse = describeObject(DOCUMENT, 'cv-4')
  assert.equal(ellipse.kindLabel, '椭圆')
  assert.equal(ellipse.majorRadius, 4)
  assert.equal(ellipse.minorRadius, 2)
  assert.equal(ellipse.fullEllipse, true)
  assert.ok(Math.abs(ellipse.circumference - 19.376896441095477) < 1e-6)

  const polyline = describeObject(DOCUMENT, 'cv-5')
  assert.equal(polyline.vertexCount, 4)
  assert.equal(polyline.closed, true)
  assert.equal(polyline.length, 6)

  const polycurve = describeObject(DOCUMENT, 'cv-6')
  assert.equal(polycurve.segmentCount, 2)
  assert.deepEqual(polycurve.segmentKinds, ['line', 'arc'])
  assert.equal(polycurve.continuity, 'g0')
  assert.equal(polycurve.segmentTypes.arc, 1)
  assert.ok(Math.abs(polycurve.length - (2 + Math.PI / 2)) < 1e-9)

  const nurbs = describeObject(DOCUMENT, 'cv-7')
  assert.equal(nurbs.poleCount, 3)
  assert.equal(nurbs.degree, 2)
  assert.equal(nurbs.rational, false)
  assert.equal(nurbs.length > 0, true)
})

test('包围盒/轮廓/拾取/摘要/过滤器：类型化曲线全部接入', () => {
  const bounds = collectBounds(DOCUMENT)
  assert.ok(bounds !== null)
  // 椭圆在 y=10，长半轴 4 → maxX 4；圆弧/整圆另有 x 范围。
  assert.ok(bounds.max[0] >= 4)
  assert.ok(bounds.min[1] <= 0)

  const outline = objectOutline(DOCUMENT, POLYLINE)
  assert.equal(outline.closed, true)
  assert.equal(outline.points.length, 4)

  // 正交投影：世界 XY 直接映射到屏幕（x 向右、y 向上），拾取线 cv-1 中点。
  const ORTHO = {
    elements: [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, -0.1, 0, 0, 0, 0, 1],
  }
  const width = 200
  const height = 100
  const hit = pickInScreenSpace(DOCUMENT, ORTHO, width, height, { x: 100, y: 50 }, {})
  assert.equal(hit?.id, 'cv-1')

  const summary = selectionSummary(DOCUMENT, ['cv-1', 'cv-2', 'cv-4', 'cv-6'])
  assert.equal(summary.count, 4)
  assert.match(summary.text, /直线/)
  assert.match(summary.text, /圆弧/)
  assert.match(summary.text, /椭圆/)
  assert.match(summary.text, /复合曲线/)

  const groups = groupObjects(DOCUMENT)
  assert.equal(groups.curves.length, 7)

  assert.equal(filterTypeOfObject(CIRCLE), 'circle')
  assert.equal(filterTypeOfObject(ARC), 'arc')
  assert.equal(filterTypeOfObject(LINE), 'line')
  assert.equal(filterTypeOfObject(ELLIPSE), 'ellipse')
  assert.equal(filterTypeOfObject(POLYLINE), 'polyline')
  assert.equal(filterTypeOfObject(POLYCURVE), 'polycurve')
  assert.equal(filterTypeOfObject(NURBS), 'nurbs-curve')
})
