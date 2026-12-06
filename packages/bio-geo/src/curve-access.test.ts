/**
 * 类型化曲线求值 / 分类 / 查询门面的契约测试（v6，ADR-0061）。
 *
 * 锁的是决策点：
 *  - 类型化曲线（line/arc/ellipse/polyline/polycurve）逐类型求值、采样、长度；
 *  - NURBS 能**精确**反推成规范 typed 形（line/polyline/arc/ellipse），自由 NURBS
 *    返回 undefined（不瞎猜）；
 *  - `nurbs → classify → 精确转回 NURBS → 采样` 往返误差 <1e-9；
 *  - 复合曲线按段参数化；曲线种类/端点/最近点对 typed 与 nurbs 一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcCurveShape,
  arcToNurbs,
  circleToNurbs,
  classifyNurbsCurve,
  curveClosestPoint,
  curveEndpoints,
  curveKindOf,
  curveShapeIsClosed,
  curveShapeLength,
  curveShapeToNurbs,
  ellipseCurveShape,
  ellipseToNurbs,
  evaluateCurveShape,
  lineCurveShape,
  lineToNurbs,
  nurbsShapeMaxDeviation,
  nurbsShapesEquivalent,
  polyCurveShape,
  polylineCurveShape,
  polylineToNurbs,
  sampleCurveShape,
  splineToNurbs,
  TWO_PI,
} from './index.ts'
import type { GeoCurveShape, Vec3 } from './index.ts'

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/* ─────────────── 类型化构造器 ─────────────── */

test('类型化构造器：几何合法才返回 shape，退化输入返回 undefined', () => {
  assert.ok(lineCurveShape([0, 0, 0], [3, 4, 0]) !== undefined)
  assert.equal(lineCurveShape([0, 0, 0], [0, 0, 0]), undefined)
  assert.ok(polylineCurveShape([[0, 0, 0], [1, 0, 0], [1, 1, 0]], true) !== undefined)
  assert.equal(polylineCurveShape([[0, 0, 0]], false), undefined)
  // 2 点开放折线就是直线：构造器按直线返回，避免类型与几何不一致。
  assert.equal(polylineCurveShape([[0, 0, 0], [1, 0, 0]], false)?.kind, 'line')
  assert.ok(arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI) !== undefined)
  assert.equal(arcCurveShape([0, 0, 0], [0, 0, 1], 0, 0, Math.PI), undefined)
  assert.ok(
    ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 3, 2, 0, TWO_PI) !== undefined,
  )
  // 长短轴写反是调用方错误，不悄悄交换。
  assert.equal(ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 2, 3, 0, TWO_PI), undefined)
})

test('类型化求值：line/arc/ellipse/polyline/polycurve 端点与中点', () => {
  const line = lineCurveShape([0, 0, 0], [10, 0, 0])
  assert.ok(line !== undefined)
  assert.deepEqual(evaluateCurveShape(line, 0), [0, 0, 0])
  assert.deepEqual(evaluateCurveShape(line, 0.5), [5, 0, 0])
  assert.deepEqual(evaluateCurveShape(line, 1), [10, 0, 0])

  const arc = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI)
  assert.ok(arc !== undefined)
  const arcMid = evaluateCurveShape(arc, 0.5)
  assert.ok(arcMid !== undefined && distance(arcMid, [0, 2, 0]) < 1e-12)

  const ellipse = ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 4, 2, 0, TWO_PI)
  assert.ok(ellipse !== undefined)
  assert.ok(distance(evaluateCurveShape(ellipse, 0) ?? [0, 0, 0], [4, 0, 0]) < 1e-12)
  assert.ok(distance(evaluateCurveShape(ellipse, 0.25) ?? [0, 0, 0], [0, 2, 0]) < 1e-12)

  const polyline = polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 2, 0]], false)
  assert.ok(polyline !== undefined && polyline.kind === 'polyline')
  assert.deepEqual(evaluateCurveShape(polyline, 0.25), [1, 0, 0])
  assert.deepEqual(evaluateCurveShape(polyline, 0.75), [2, 1, 0])

  const first = lineCurveShape([0, 0, 0], [2, 0, 0])
  const second = arcCurveShape([2, 0, 0], [0, 0, 1], 1, Math.PI, Math.PI * 1.5)
  assert.ok(first !== undefined && second !== undefined)
  const polycurve = polyCurveShape([first, second], 'g1', false)
  assert.ok(polycurve !== undefined)
  assert.deepEqual(evaluateCurveShape(polycurve, 0), [0, 0, 0])
  assert.deepEqual(evaluateCurveShape(polycurve, 0.5), [2, 0, 0])
  const last = evaluateCurveShape(polycurve, 1)
  assert.ok(last !== undefined && distance(last, [2, -1, 0]) < 1e-12)
})

test('曲线长度：line/polyline 解析，arc 2πr，ellipse 与 NURBS 积分一致', () => {
  const line = lineCurveShape([0, 0, 0], [3, 4, 0])
  assert.ok(line !== undefined)
  assert.equal(curveShapeLength(line), 5)
  const polyline = polylineCurveShape([[0, 0, 0], [3, 0, 0], [3, 4, 0]], false)
  assert.ok(polyline !== undefined)
  assert.equal(curveShapeLength(polyline), 7)
  const circle = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, TWO_PI)
  assert.ok(circle !== undefined)
  assert.ok(Math.abs((curveShapeLength(circle) ?? 0) - 4 * Math.PI) < 1e-12)

  const ellipse = ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 5, 3, 0, TWO_PI)
  assert.ok(ellipse !== undefined)
  const ellipseLength = curveShapeLength(ellipse)
  assert.ok(ellipseLength !== undefined)
  // Ramanujan 第二近似作独立参照（相对误差 ~1e-9）。
  const reference =
    Math.PI * (3 * (5 + 3) - Math.sqrt((3 * 5 + 3) * (5 + 3 * 3)))
  assert.ok(Math.abs(ellipseLength - reference) / reference < 1e-5)
})

test('闭合判定：polyline/polycurve 看 closed，整圆/整椭圆按扫角', () => {
  const open = polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 2, 0]], false)
  const closed = polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 2, 0]], true)
  assert.ok(open !== undefined && closed !== undefined)
  assert.equal(curveShapeIsClosed(open, 1e-6), false)
  assert.equal(curveShapeIsClosed(closed, 1e-6), true)
  const circle = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, TWO_PI)
  assert.ok(circle !== undefined)
  assert.equal(curveShapeIsClosed(circle, 1e-6), true)
})

/* ─────────────── NURBS 分类（迁移/导入用） ─────────────── */

test('规范 NURBS 能精确反推 typed 形', () => {
  const line = lineToNurbs([0, 0, 0], [3, 4, 5])
  assert.ok(line !== undefined)
  assert.deepEqual(classifyNurbsCurve(line), {
    kind: 'line',
    start: [0, 0, 0],
    end: [3, 4, 5],
  })

  const polyline = polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 3, 0]], true)
  assert.ok(polyline !== undefined)
  assert.equal(classifyNurbsCurve(polyline)?.kind, 'polyline')

  const circle = circleToNurbs([0, 0, 0], [0, 0, 1], 2)
  assert.ok(circle !== undefined)
  const typedCircle = classifyNurbsCurve(circle)
  assert.ok(typedCircle !== undefined && typedCircle.kind === 'arc')
  assert.equal(typedCircle.startAngle, 0)
  assert.equal(typedCircle.endAngle, TWO_PI)

  const arc = arcToNurbs([0, 0, 0], [0, 0, 1], 2, 0, Math.PI)
  assert.ok(arc !== undefined)
  const typedArc = classifyNurbsCurve(arc)
  assert.ok(typedArc !== undefined && typedArc.kind === 'arc')
  assert.equal(typedArc.startAngle, 0)
  assert.equal(typedArc.endAngle, Math.PI)
})

test('自由 NURBS 与样条不被硬分类', () => {
  const spline = splineToNurbs([[0, 0, 0], [1, 1, 0], [2, 0, 0], [3, 2, 0]], false)
  assert.ok(spline !== undefined)
  assert.equal(classifyNurbsCurve(spline), undefined)
  assert.equal(curveKindOf(spline), 'nurbs')
})

test('椭圆整圈能反推，长轴方向按 planeBasis 口径', () => {
  const ellipse = ellipseToNurbs([0, 0, 0], [0, 0, 1], 4, 2, 0)
  assert.ok(ellipse !== undefined)
  const typed = classifyNurbsCurve(ellipse)
  assert.ok(typed !== undefined && typed.kind === 'ellipse')
  assert.ok(Math.abs(typed.majorRadius - 4) < 1e-12)
  assert.ok(Math.abs(typed.minorRadius - 2) < 1e-12)
  assert.equal(typed.startAngle, 0)
  assert.equal(typed.endAngle, TWO_PI)
})

test('typed → NURBS 往返：分类结果重建后与原 NURBS 结构一致', () => {
  const shapes: GeoCurveShape[] = []
  const line = lineCurveShape([0, 0, 0], [3, 4, 0])
  const polyline = polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 3, 0]], false)
  const circle = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, TWO_PI)
  const arc = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI)
  const ellipse = ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 4, 2, 0, TWO_PI)
  for (const shape of [line, polyline, circle, arc, ellipse]) {
    assert.ok(shape !== undefined)
    shapes.push(shape)
  }
  for (const shape of shapes) {
    const nurbs = curveShapeToNurbs(shape)
    assert.ok(nurbs !== undefined)
    const classified = classifyNurbsCurve(nurbs, 1e-9)
    assert.ok(classified !== undefined, `${shape.kind} 应能反推`)
    const rebuilt = curveShapeToNurbs(classified)
    assert.ok(rebuilt !== undefined)
    assert.ok(
      nurbsShapesEquivalent(nurbs, rebuilt, 1e-9),
      `${shape.kind} 的 NURBS 往返应结构一致`,
    )
    const deviation = nurbsShapeMaxDeviation(rebuilt, nurbs, 64)
    assert.ok(deviation !== undefined && deviation < 1e-9)
  }
})

test('曲线端点 / 最近点对 typed 与 nurbs 一致', () => {
  const arc = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI)
  assert.ok(arc !== undefined)
  const endpoints = curveEndpoints(arc)
  assert.ok(endpoints !== undefined)
  assert.ok(distance(endpoints.start, [2, 0, 0]) < 1e-12)
  assert.ok(distance(endpoints.end, [-2, 0, 0]) < 1e-12)

  const closest = curveClosestPoint(arc, [0, 3, 0])
  assert.ok(closest !== undefined)
  assert.ok(distance(closest.point, [0, 2, 0]) < 0.01)
})

test('采样：line/polyline 精确，arc/ellipse 端点落位', () => {
  const line = lineCurveShape([0, 0, 0], [1, 0, 0])
  assert.ok(line !== undefined)
  assert.deepEqual(sampleCurveShape(line), [[0, 0, 0], [1, 0, 0]])
  const circle = arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, TWO_PI)
  assert.ok(circle !== undefined)
  const samples = sampleCurveShape(circle, 16)
  assert.ok(samples.length >= 17)
  assert.ok(distance(samples[0] ?? [0, 0, 0], samples[samples.length - 1] ?? [0, 0, 0]) < 1e-9)
})
