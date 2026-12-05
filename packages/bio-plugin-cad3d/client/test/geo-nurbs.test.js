/**
 * NURBS 曲线纯函数测试（阶段 B，不加载 three / DOM / 服务端）。
 *
 * 钉住三件会被显示/面板/验收数字直接消费的契约：
 *  - clamped uniform 节点生成：`sum(mults) = poles + degree + 1`，首末重数 p+1；
 *  - de Boor 有理求值：1/4 圆弧反例（二次、权重 [1, √2/2, 1]）采样点落在单位圆上、
 *    折线长度趋近 π/2，端点精确经过首末极点；
 *  - 控制点组与控制网：极点就是点引用，增删被明确拒绝且原因指向节点插入。
 *
 * 另覆盖文档层接入：`sampleCurveObject` / `curveLengthObject` / `buildDrawData` /
 * `describeObject` 对 `kind:'nurbs-curve'` 的输出，以及权重解析/编辑的边界值。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  clampedUniformKnots,
  evaluateNurbsPoint,
  expandKnotVector,
  formatNurbsCurveInfo,
  isRationalNurbs,
  nurbsDegreeLimit,
  nurbsPolylineLength,
  nurbsWeightsOf,
  parseNurbsWeight,
  sampleNurbsPoints,
  weightsWithEdit,
} from '../geo-nurbs.js'
import {
  GEO_CURVE_KINDS,
  GEO_KERNEL_CURVE_KINDS,
  buildDrawData,
  collectBounds,
  curveLengthObject,
  describeObject,
  sampleCurveObject,
} from '../geo-model.js'
import {
  controlNetSegments,
  controlPointGroups,
  deleteControlPointSpec,
  insertControlPointSpec,
} from '../geo-controlpoints.js'

function closeTo(actual, expected, tolerance = 1e-9, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

/** 单位圆的 1/4 圆弧：二次有理 NURBS（OCCT/Rhino 的标准反例）。 */
const QUARTER_CIRCLE = {
  degree: 2,
  poles: [
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ],
  weights: [1, Math.SQRT1_2, 1],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

function makeNurbsDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 1, surface: 0, mesh: 0, layer: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [2, 2, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [4, 0, 0] },
      {
        kind: 'nurbs-curve',
        id: 'cv-1',
        layerId: 'ly-1',
        degree: 2,
        controlPoints: ['pt-1', 'pt-2', 'pt-3'],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    ],
  }
}

test('clamped uniform：次数/极点数 → knots 与 mults（首末 p+1、中间 1）', () => {
  assert.deepEqual(clampedUniformKnots(2, 3), { knots: [0, 1], multiplicities: [3, 3] })
  assert.deepEqual(clampedUniformKnots(2, 5), {
    knots: [0, 1, 2, 3],
    multiplicities: [3, 1, 1, 3],
  })
  assert.deepEqual(clampedUniformKnots(3, 4), { knots: [0, 1], multiplicities: [4, 4] })
  assert.deepEqual(clampedUniformKnots(1, 2), { knots: [0, 1], multiplicities: [2, 2] })

  // 契约：sum(mults) = poles + degree + 1，且节点严格升序。
  for (const [degree, poles] of [
    [1, 2],
    [2, 3],
    [2, 5],
    [3, 4],
    [3, 8],
  ]) {
    const vector = clampedUniformKnots(degree, poles)
    assert.notEqual(vector, null)
    const total = vector.multiplicities.reduce((sum, value) => sum + value, 0)
    assert.equal(total, poles + degree + 1, `degree=${degree} poles=${poles}`)
    const expanded = expandKnotVector(vector.knots, vector.multiplicities)
    assert.notEqual(expanded, null)
    assert.equal(expanded.length, total)
  }

  // 非法输入不抛异常，返回 null。
  assert.equal(clampedUniformKnots(0, 3), null)
  assert.equal(clampedUniformKnots(2, 2), null)
  assert.equal(clampedUniformKnots(2.5, 4), null)
  assert.equal(clampedUniformKnots(2, 3.5), null)
})

test('次数上限：1..min(3, poles-1)', () => {
  assert.equal(nurbsDegreeLimit(2), 1)
  assert.equal(nurbsDegreeLimit(3), 2)
  assert.equal(nurbsDegreeLimit(4), 3)
  assert.equal(nurbsDegreeLimit(10), 3)
  assert.equal(nurbsDegreeLimit(1), 0)
  assert.equal(nurbsDegreeLimit(0), 0)
  assert.equal(nurbsDegreeLimit(3.5), 0)
})

test('de Boor：一次曲线线性插值、端点经过首末极点', () => {
  const linear = {
    degree: 1,
    poles: [
      [0, 0, 0],
      [4, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [2, 2],
  }
  assert.deepEqual(evaluateNurbsPoint(linear, 0), [0, 0, 0])
  assert.deepEqual(evaluateNurbsPoint(linear, 0.25), [1, 0, 0])
  assert.deepEqual(evaluateNurbsPoint(linear, 1), [4, 0, 0])
  // 参数域外夹到端点，不返回 null 制造“曲线缺一截”。
  assert.deepEqual(evaluateNurbsPoint(linear, -5), [0, 0, 0])
  assert.deepEqual(evaluateNurbsPoint(linear, 5), [4, 0, 0])

  assert.deepEqual(evaluateNurbsPoint(QUARTER_CIRCLE, 0), [1, 0, 0])
  assert.deepEqual(evaluateNurbsPoint(QUARTER_CIRCLE, 1), [0, 1, 0])
})

test('1/4 圆反例：有理二次采样点落在单位圆上，折线长度趋近 π/2', () => {
  const middle = evaluateNurbsPoint(QUARTER_CIRCLE, 0.5)
  assert.notEqual(middle, null)
  closeTo(middle[0], Math.SQRT1_2, 1e-12, '中点 x ')
  closeTo(middle[1], Math.SQRT1_2, 1e-12, '中点 y ')
  closeTo(middle[2], 0, 1e-12, '中点 z ')
  closeTo(Math.hypot(middle[0], middle[1]), 1, 1e-12, '中点半径 ')

  const sampled = sampleNurbsPoints(QUARTER_CIRCLE)
  assert.equal(sampled.points.length, 65)
  assert.equal(sampled.closed, false)
  for (const point of sampled.points) {
    closeTo(Math.hypot(point[0], point[1]), 1, 1e-12, '采样点半径 ')
  }
  closeTo(nurbsPolylineLength(sampled.points), Math.PI / 2, 1e-3, '折线长度 ')

  // 高段数更接近 π/2。
  const dense = sampleNurbsPoints(QUARTER_CIRCLE, 512)
  closeTo(nurbsPolylineLength(dense.points), Math.PI / 2, 1e-5, '512 段长度 ')
})

test('采样：非法节点/极点数/周期曲线返回空，不抛异常', () => {
  assert.deepEqual(sampleNurbsPoints(null).points, [])
  assert.deepEqual(sampleNurbsPoints({ ...QUARTER_CIRCLE, degree: 4 }).points, [])
  assert.deepEqual(sampleNurbsPoints({ ...QUARTER_CIRCLE, knots: [0, 0] }).points, [])
  assert.deepEqual(
    sampleNurbsPoints({ ...QUARTER_CIRCLE, multiplicities: [3] }).points,
    [],
  )
  assert.deepEqual(
    sampleNurbsPoints({ ...QUARTER_CIRCLE, weights: [1, 1] }).points,
    [],
  )
  // 周期显示暂不支持：返回空而不是猜一条错误曲线。
  assert.deepEqual(sampleNurbsPoints({ ...QUARTER_CIRCLE, periodic: true }).points, [])
  assert.equal(evaluateNurbsPoint({ ...QUARTER_CIRCLE, periodic: true }, 0.5), null)
  assert.deepEqual(evaluateNurbsPoint(QUARTER_CIRCLE, Number.NaN), evaluateNurbsPoint(QUARTER_CIRCLE, 0))
})

test('权重解析：> 0 有限数；0/负数/空串/NaN 一律 undefined', () => {
  assert.equal(parseNurbsWeight('0.5'), 0.5)
  assert.equal(parseNurbsWeight(' 2 '), 2)
  assert.equal(parseNurbsWeight(3), 3)
  assert.equal(parseNurbsWeight('0'), undefined)
  assert.equal(parseNurbsWeight('-1'), undefined)
  assert.equal(parseNurbsWeight(''), undefined)
  assert.equal(parseNurbsWeight('abc'), undefined)
  assert.equal(parseNurbsWeight(Number.NaN), undefined)
  assert.equal(parseNurbsWeight(Number.POSITIVE_INFINITY), undefined)
})

test('权重编辑：非有理先补全 1、有理保留其它项；越界返回 null', () => {
  const nonRational = { controlPoints: ['pt-1', 'pt-2', 'pt-3'] }
  assert.deepEqual(weightsWithEdit(nonRational, 1, 0.5), [1, 0.5, 1])
  const rational = { ...nonRational, weights: [1, 2, 3] }
  assert.deepEqual(weightsWithEdit(rational, 2, 0.25), [1, 2, 0.25])
  assert.equal(weightsWithEdit(nonRational, 3, 0.5), null)
  assert.equal(weightsWithEdit(nonRational, -1, 0.5), null)
  assert.equal(weightsWithEdit(nonRational, 1, 0), null)
  assert.equal(weightsWithEdit(nonRational, 1, Number.NaN), null)
})

test('权重工具：合法数组才算有理；坏权重不伪造 1', () => {
  assert.deepEqual(nurbsWeightsOf({ weights: [1, 0.5, 1] }, 3), [1, 0.5, 1])
  assert.equal(nurbsWeightsOf({}, 3), undefined)
  assert.equal(nurbsWeightsOf({ weights: [1, 1] }, 3), undefined)
  assert.equal(nurbsWeightsOf({ weights: [1, 0, 1] }, 3), undefined)
  assert.equal(isRationalNurbs({ weights: [1, 0.5, 1] }, 3), true)
  assert.equal(isRationalNurbs({}, 3), false)
  assert.equal(formatNurbsCurveInfo(null), '不是 NURBS 曲线。')
  const info = formatNurbsCurveInfo({
    kind: 'nurbs-curve',
    id: 'cv-9',
    degree: 2,
    controlPoints: ['pt-1', 'pt-2', 'pt-3'],
    weights: [1, 0.5, 1],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  assert.match(info, /cv-9/)
  assert.match(info, /次数 2/)
  assert.match(info, /极点 3 个/)
  assert.match(info, /有理/)
  assert.match(info, /knots \[0,1\]/)
})

test('文档接入：采样/长度/绘制数据/属性摘要', () => {
  const document = makeNurbsDocument()
  const object = document.objects.find((candidate) => candidate.id === 'cv-1')
  assert.deepEqual(object, {
    kind: 'nurbs-curve',
    id: 'cv-1',
    layerId: 'ly-1',
    degree: 2,
    controlPoints: ['pt-1', 'pt-2', 'pt-3'],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  assert.ok(GEO_CURVE_KINDS.includes('nurbs-curve'))
  assert.ok(GEO_KERNEL_CURVE_KINDS.includes('nurbs-curve'))

  const sampled = sampleCurveObject(document, object)
  assert.equal(sampled.points.length, 65)
  assert.deepEqual(sampled.points[0], [0, 0, 0])
  assert.deepEqual(sampled.points[64], [4, 0, 0])
  // 二次 clamped 曲线经过首末极点；长度是采样折线的近似值。
  closeTo(curveLengthObject(document, object), nurbsPolylineLength(sampled.points), 1e-12)

  const draw = buildDrawData(document)
  assert.equal(draw.curves.length, 1)
  assert.equal(draw.curves[0].kind, 'nurbs-curve')
  assert.equal(draw.curves[0].id, 'cv-1')
  assert.equal(draw.curves[0].segments.length, 65)
  assert.equal(draw.curves[0].closed, false)
  assert.ok(buildDrawData(document).points.length === 3)

  const bounds = collectBounds(document)
  assert.deepEqual(bounds, { min: [0, 0, 0], max: [4, 2, 0] })

  const summary = describeObject(document, 'cv-1')
  assert.equal(summary.kindLabel, 'NURBS 曲线')
  assert.equal(summary.degree, 2)
  assert.equal(summary.poleCount, 3)
  assert.equal(summary.rational, false)
  assert.equal(summary.periodic, false)
  assert.equal(summary.weights, undefined)
  assert.deepEqual(summary.poles, [
    [0, 0, 0],
    [2, 2, 0],
    [4, 0, 0],
  ])
  assert.equal(summary.controlPointGroups[0].pointCount, 3)
  assert.ok(typeof summary.length === 'number' && summary.length > 0)

  // 带权重的手写对象：panel 字段随 weights 出现。
  const weighted = {
    ...document,
    objects: document.objects.map((candidate) =>
      candidate.id === 'cv-1' ? { ...candidate, weights: [1, 0.5, 1] } : candidate,
    ),
  }
  const weightedSummary = describeObject(weighted, 'cv-1')
  assert.equal(weightedSummary.rational, true)
  assert.deepEqual(weightedSummary.weights, [1, 0.5, 1])
  assert.ok(weightedSummary.length > 0)

  // 坏引用：只让这一条曲线不画，不抛异常。
  const broken = {
    ...document,
    objects: document.objects.map((candidate) =>
      candidate.id === 'cv-1' ? { ...candidate, controlPoints: ['pt-404'] } : candidate,
    ),
  }
  assert.deepEqual(sampleCurveObject(broken, broken.objects[3]).points, [])
  assert.equal(curveLengthObject(broken, broken.objects[3]), undefined)
  assert.equal(buildDrawData(broken).curves.length, 0)
})

test('控制点组/控制网：NURBS 极点是点引用组，增删被拒并指向节点插入', () => {
  const document = makeNurbsDocument()
  const info = controlPointGroups(document, 'cv-1')
  assert.equal(info.groups.length, 1)
  assert.equal(info.groups[0].label, '极点')
  assert.deepEqual(info.groups[0].pointIds, [])
  assert.equal(info.groups[0].virtual, true)
  assert.deepEqual(
    info.groups[0].points.map((point) => point.position),
    [
      [0, 0, 0],
      [2, 2, 0],
      [4, 0, 0],
    ],
  )
  assert.equal(info.groups[0].kind, 'curve')
  assert.equal(info.groups[0].connect, true)
  assert.equal(info.editable, false)
  assert.match(info.reason, /节点插入|knots\/mults/)

  const segments = controlNetSegments(document, 'cv-1')
  assert.equal(segments.length, 2)
  assert.deepEqual(segments[0], [
    [0, 0, 0],
    [2, 2, 0],
  ])
  assert.deepEqual(segments[1], [
    [2, 2, 0],
    [4, 0, 0],
  ])

  const insert = insertControlPointSpec(document, 'cv-1', 0, 0)
  assert.equal(insert.ok, false)
  assert.match(insert.reason, /节点插入|knots\/mults/)
  const remove = deleteControlPointSpec(document, 'cv-1', 0, 1)
  assert.equal(remove.ok, false)
  assert.match(remove.reason, /节点插入|knots\/mults/)
})
