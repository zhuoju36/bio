/**
 * 曲线编辑纯几何 + 提示解析（曲线统一 Stage 3c）：输入一律是
 * `nurbs-curve + primitive`；输出创建 payload 也是 primitive。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  analyticDivision,
  analyticIntersections,
  extendPlan,
  isClosedCurveObject,
  piecesForIntervals,
  splitCurvePayloads,
  trimIntervals,
} from '../geo-curve-edit.js'
import {
  CURVE_PROMPT_KINDS,
  keepPiecesForIntervals,
  parseCurvePoint,
  parseDivideDistance,
  parseDivideSegments,
  parseSplitMode,
} from '../geo-curve-prompt.js'

function curve(id, primitive) {
  return {
    kind: 'nurbs-curve',
    id,
    layerId: 'ly-1',
    degree: 1,
    controlPoints: [],
    knots: [],
    multiplicities: [],
    periodic: false,
    primitive,
  }
}

function docOf(objects) {
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 10, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

const OPEN_LINE = curve('cv-1', { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] })
const POLYLINE = curve('cv-2', {
  kind: 'polyline',
  vertices: [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ],
  closed: false,
})
const CIRCLE = curve('cv-3', {
  kind: 'circle',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
})
const OPEN_ARC = curve('cv-4', {
  kind: 'arc',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI,
})

test('提示解析：段数/间距/分割方式/坐标点只接受合法值', () => {
  assert.deepEqual(parseDivideSegments('4'), { ok: true, value: 4 })
  assert.equal(parseDivideSegments('1').ok, false)
  assert.equal(parseDivideSegments('x').ok, false)
  assert.deepEqual(parseDivideDistance('2.5'), { ok: true, value: 2.5 })
  assert.equal(parseDivideDistance('0').ok, false)
  assert.equal(parseSplitMode('point'), 'point')
  assert.equal(parseSplitMode('intersection'), 'intersection')
  assert.equal(parseSplitMode('parameter'), 'parameter')
  assert.equal(parseSplitMode('bad'), undefined)
  assert.deepEqual(parseCurvePoint('1,2,3'), { ok: true, point: [1, 2, 3] })
  assert.equal(parseCurvePoint('a,b').ok, false)
  assert.ok(CURVE_PROMPT_KINDS.includes('divide'))
})

test('等分：直线按弧长均分，折线跨拐点累计弧长', () => {
  const lineDoc = docOf([OPEN_LINE])
  const division = analyticDivision(lineDoc, OPEN_LINE, { segments: 4 })
  assert.equal(division.ok, true)
  assert.deepEqual(
    division.division.points.map((entry) => entry.point[0]),
    [2.5, 5, 7.5],
  )

  const polyDoc = docOf([POLYLINE])
  const poly = analyticDivision(polyDoc, POLYLINE, { distance: 4 })
  assert.equal(poly.ok, true)
  assert.equal(poly.division.points.length, 2)
  assert.deepEqual(poly.division.points[0].point, [4, 0, 0])
  assert.deepEqual(poly.division.points[1].point, [5, 3, 0])
  assert.equal(poly.division.remainder, 2)
})

test('求交：两条直线的交点参数按整条曲线归一', () => {
  const cross = curve('cv-9', { kind: 'line', start: [5, -5, 0], end: [5, 5, 0] })
  const document = docOf([OPEN_LINE, cross])
  const result = analyticIntersections(document, OPEN_LINE, cross)
  assert.equal(result.ok, true)
  assert.equal(result.intersections.length, 1)
  assert.deepEqual(result.intersections[0].point, [5, 0, 0])
  assert.equal(result.intersections[0].parameterA, 0.5)
})

test('打断：直线生成两条 primitive line 段', () => {
  const document = docOf([OPEN_LINE])
  const result = splitCurvePayloads(document, OPEN_LINE, [0.3])
  assert.equal(result.ok, true)
  assert.equal(result.payloads.length, 2)
  assert.deepEqual(result.payloads[0], {
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [3, 0, 0] },
  })
  assert.deepEqual(result.payloads[1].primitive, {
    kind: 'line',
    start: [3, 0, 0],
    end: [10, 0, 0],
  })
})

test('修剪区间：点击段移除、其余保留', () => {
  const planned = trimIntervals([0.3, 0.6], [0.4])
  assert.equal(planned.ok, true)
  assert.deepEqual(planned.removed, [[0.3, 0.6]])
  assert.deepEqual(planned.kept, [
    [0, 0.3],
    [0.6, 1],
  ])
  const split = splitCurvePayloads(docOf([OPEN_LINE]), OPEN_LINE, [0.3, 0.6])
  const kept = keepPiecesForIntervals(split, planned.kept)
  assert.equal(kept.ok, true)
  assert.equal(kept.payloads.length, 2)
})

test('修剪圆弧：生成 primitive arc 段（不是三点弧字面量）', () => {
  const document = docOf([OPEN_ARC])
  const pieces = piecesForIntervals(document, OPEN_ARC, [[0, 0.5]])
  assert.equal(pieces.ok, true)
  assert.equal(pieces.payloads.length, 1)
  assert.equal(pieces.payloads[0].kind, 'nurbs-curve')
  assert.equal(pieces.payloads[0].primitive.kind, 'arc')
  assert.equal(pieces.payloads[0].primitive.radius, 2)
  assert.ok(Math.abs(pieces.payloads[0].primitive.endAngle - Math.PI / 2) < 1e-9)
})

test('延伸：直线端点延长到边界交点；闭合曲线拒绝', () => {
  const boundary = curve('cv-8', { kind: 'line', start: [12, -2, 0], end: [12, 2, 0] })
  const document = docOf([OPEN_LINE, boundary])
  const planned = extendPlan(document, OPEN_LINE, 'end', [boundary])
  assert.equal(planned.ok, true)
  assert.deepEqual(planned.point, [12, 0, 0])
  assert.deepEqual(planned.fields.controlPoints, [
    [0, 0, 0],
    [12, 0, 0],
  ])
  assert.equal(isClosedCurveObject(CIRCLE), true)
  assert.equal(extendPlan(docOf([CIRCLE]), CIRCLE, 'end', [boundary]).ok, false)
})
