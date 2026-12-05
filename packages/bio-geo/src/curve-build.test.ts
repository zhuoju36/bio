/**
 * 初等曲线 → 精确 NURBS 构造器的契约测试（曲线统一 Stage 1）。
 *
 * 锁的是**数学正确性**而不是行覆盖率：
 *  - 极点/权/节点/重数的口径（极点数、`sum(mults)` 公式、周期首尾重数）；
 *  - 采样点与解析几何的误差（line/polyline 精确；circle/arc/ellipse/spline <1e-9）；
 *  - 构造出的曲线**能通过文档校验**（含"极点不重复"这条——这是闭曲线必须用
 *    周期形式的直接原因）；
 *  - 跨 0/2π、>180° 的弧分段，以及闭合样条/折线的周期表示；
 *  - 退化输入返回 undefined，不抛异常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcToNurbs,
  circleToNurbs,
  ellipseToNurbs,
  evaluateNurbsCurve,
  lineToNurbs,
  polylineToNurbs,
  sampleCurve,
  splineToNurbs,
  validateArchDocument,
} from './index.ts'
import type {
  ArchDocument,
  GeoNurbsCurveDef,
  GeoNurbsCurveShape,
  GeoObjectDef,
  LayerDef,
  Vec3,
} from './index.ts'

const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

/** 构造一条只含该曲线的合法文档（用于证明构造器产物能过校验）。 */
function documentWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    objects,
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
  }
}

function documentWithCurve(shape: GeoNurbsCurveShape): ArchDocument {
  const curve: GeoNurbsCurveDef = { ...shape, id: 'cv-1', layerId: 'ly-1' }
  return documentWith([curve])
}

function assertValid(shape: GeoNurbsCurveShape): void {
  const errors = validateArchDocument(documentWithCurve(shape)).filter(
    (issue) => issue.severity === 'error',
  )
  assert.deepEqual(
    errors,
    [],
    `构造函数产物应通过文档校验：\n${errors.map((issue) => `${issue.code}: ${issue.message}`).join('\n')}`,
  )
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** 与 `query.ts` / `curve-build.ts` 同口径的平面基（测试里独立实现一遍做交叉验证）。 */
function planeBasis(normal: Vec3): { u: Vec3; v: Vec3 } {
  const length = Math.hypot(normal[0], normal[1], normal[2])
  const n: Vec3 = [normal[0] / length, normal[1] / length, normal[2] / length]
  const reference: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const ux = reference[1] * n[2] - reference[2] * n[1]
  const uy = reference[2] * n[0] - reference[0] * n[2]
  const uz = reference[0] * n[1] - reference[1] * n[0]
  const uLength = Math.hypot(ux, uy, uz)
  const u: Vec3 = [ux / uLength, uy / uLength, uz / uLength]
  return {
    u,
    v: [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]],
  }
}

function pointOnConic(
  center: Vec3,
  basis: { u: Vec3; v: Vec3 },
  majorRadius: number,
  minorRadius: number,
  angle: number,
): Vec3 {
  const cos = Math.cos(angle) * majorRadius
  const sin = Math.sin(angle) * minorRadius
  return [
    center[0] + basis.u[0] * cos + basis.v[0] * sin,
    center[1] + basis.u[1] * cos + basis.v[1] * sin,
    center[2] + basis.u[2] * cos + basis.v[2] * sin,
  ]
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/** 采样一条曲线并断言每个点与期望点的距离。 */
function assertSamples(
  shape: GeoNurbsCurveShape,
  expected: (t: number) => Vec3,
  tolerance: number,
  samples = 64,
): void {
  for (let index = 0; index <= samples; index += 1) {
    const t = index / samples
    const actual = evaluateNurbsCurve(shape, t)
    assert.ok(actual !== undefined, `t=${t} 求值失败`)
    assert.ok(
      distance(actual, expected(t)) <= tolerance,
      `t=${t} 误差 ${distance(actual, expected(t))}`,
    )
  }
}

test('lineToNurbs：2 极点、degree 1、clamped 节点，采样与解析一致', () => {
  const start: Vec3 = [1, 2, 3]
  const end: Vec3 = [4, -1, 2]
  const curve = lineToNurbs(start, end)
  assert.ok(curve !== undefined)
  assert.equal(curve.degree, 1)
  assert.equal(curve.controlPoints.length, 2)
  assert.deepEqual(curve.knots, [0, 1])
  assert.deepEqual(curve.multiplicities, [2, 2])
  assert.equal(curve.periodic, false)
  assert.equal(curve.weights, undefined)
  assert.deepEqual(curve.primitive, { kind: 'line', start, end })
  // sum(mults) = poles + degree + 1
  assert.equal(curve.multiplicities.reduce((a, b) => a + b, 0), 4)
  assertSamples(curve, (t) => lerp(start, end, t), 1e-12, 8)
  assertValid(curve)
})

test('polylineToNurbs：开放折线按顶点分段、参数化精确', () => {
  const vertices: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [2, 2, 1],
  ]
  const curve = polylineToNurbs(vertices, false)
  assert.ok(curve !== undefined)
  assert.equal(curve.degree, 1)
  assert.equal(curve.controlPoints.length, 4)
  assert.deepEqual(curve.knots, [0, 1, 2, 3])
  assert.deepEqual(curve.multiplicities, [2, 1, 1, 2])
  assert.equal(curve.periodic, false)
  assert.deepEqual(curve.primitive, { kind: 'polyline', vertices, closed: false })
  for (let index = 0; index < vertices.length; index += 1) {
    const actual = evaluateNurbsCurve(curve, index / (vertices.length - 1))
    assert.ok(actual !== undefined)
    assert.ok(distance(actual, vertices[index] ?? [0, 0, 0]) <= 1e-12)
  }
  // 段中点应落在两顶点连线上。
  const expected = (t: number): Vec3 => {
    const scaled = t * (vertices.length - 1)
    const segment = Math.min(Math.floor(scaled), vertices.length - 2)
    const local = scaled - segment
    return lerp(
      vertices[segment] ?? [0, 0, 0],
      vertices[segment + 1] ?? [0, 0, 0],
      local,
    )
  }
  assertSamples(curve, expected, 1e-12, 32)
  assertValid(curve)
})

test('polylineToNurbs：闭合折线用周期一次表示（不复制首点）', () => {
  const vertices: Vec3[] = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ]
  const curve = polylineToNurbs(vertices, true)
  assert.ok(curve !== undefined)
  assert.equal(curve.periodic, true)
  assert.equal(curve.controlPoints.length, 4)
  assert.deepEqual(curve.knots, [0, 1, 2, 3, 4])
  assert.deepEqual(curve.multiplicities, [1, 1, 1, 1, 1])
  // 周期口径：sum - mults[0] = poles
  assert.equal(curve.multiplicities.reduce((a, b) => a + b, 0) - 1, 4)
  assert.deepEqual(curve.primitive, { kind: 'polyline', vertices, closed: true })
  for (let index = 0; index <= vertices.length; index += 1) {
    const actual = evaluateNurbsCurve(curve, index / vertices.length)
    assert.ok(actual !== undefined)
    const expected = vertices[index % vertices.length] ?? [0, 0, 0]
    assert.ok(distance(actual, expected) <= 1e-12)
  }
  assertValid(curve)
})

test('polylineToNurbs：2 个顶点的开放折线与直线几何相同，提示规范化为 line', () => {
  const curve = polylineToNurbs([[0, 0, 0], [1, 2, 0]], false)
  assert.ok(curve !== undefined)
  assert.equal(curve.primitive?.kind, 'line')
  assert.equal(curve.degree, 1)
  assert.equal(curve.controlPoints.length, 2)
  assertValid(curve)
})

test('circleToNurbs：周期有理二次 8 极点、权交替 √2/2、采样半径误差 <1e-9', () => {
  const center: Vec3 = [3, -2, 5]
  const normal: Vec3 = [0, 0.6, 0.8]
  const radius = 2.5
  const curve = circleToNurbs(center, normal, radius)
  assert.ok(curve !== undefined)
  assert.equal(curve.degree, 2)
  assert.equal(curve.controlPoints.length, 8)
  assert.equal(curve.periodic, true)
  assert.deepEqual(curve.multiplicities, [2, 2, 2, 2, 2])
  assert.deepEqual(curve.knots, [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2, 2 * Math.PI])
  assert.ok(curve.weights !== undefined)
  assert.deepEqual(
    curve.weights,
    [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1, Math.SQRT1_2, 1, Math.SQRT1_2],
  )
  const unitNormal: Vec3 = [0, 0.6, 0.8]
  assert.deepEqual(curve.primitive, { kind: 'circle', center, normal: unitNormal, radius })
  for (let index = 0; index <= 72; index += 1) {
    const t = index / 72
    const point = evaluateNurbsCurve(curve, t)
    assert.ok(point !== undefined)
    const radial = distance(point, center)
    assert.ok(Math.abs(radial - radius) <= 1e-9, `t=${t} 半径误差 ${Math.abs(radial - radius)}`)
    const plane = Math.abs(
      (point[0] - center[0]) * unitNormal[0] +
        (point[1] - center[1]) * unitNormal[1] +
        (point[2] - center[2]) * unitNormal[2],
    )
    assert.ok(plane <= 1e-9, `t=${t} 离开平面 ${plane}`)
  }
  // 非单位法向也能构造：提示里存单位法向。
  const scaled = circleToNurbs(center, [0, 3, 4], radius)
  assert.ok(scaled !== undefined)
  if (scaled.primitive?.kind !== 'circle') assert.fail('提示应为 circle')
  assert.deepEqual(scaled.primitive.normal, [0, 0.6, 0.8])
  assertValid(curve)
})

test('arcToNurbs：≤90° 等分、跨 0/2π、>180° 的起止角与采样均精确', () => {
  const center: Vec3 = [1, 2, 3]
  const normal: Vec3 = [0, 0, 1]
  const radius = 2
  const basis = planeBasis(normal)
  const unitNormal: Vec3 = [0, 0, 1]

  /** 采样点都在解析圆上；段边界/段中点落在解析角度上。 */
  const expectOnCircle = (
    shape: GeoNurbsCurveShape,
    startAngle: number,
    sweep: number,
  ): void => {
    for (let index = 0; index <= 120; index += 1) {
      const t = index / 120
      const point = evaluateNurbsCurve(shape, t)
      assert.ok(point !== undefined)
      const radialError = Math.abs(distance(point, center) - radius)
      assert.ok(radialError <= 1e-9, `t=${t} 半径误差 ${radialError}`)
      const planeError = Math.abs(
        (point[0] - center[0]) * unitNormal[0] +
          (point[1] - center[1]) * unitNormal[1] +
          (point[2] - center[2]) * unitNormal[2],
      )
      assert.ok(planeError <= 1e-9, `t=${t} 离开平面 ${planeError}`)
    }
    const segments = shape.multiplicities.length - 1
    const delta = sweep / segments
    for (let segment = 0; segment <= segments; segment += 1) {
      const t = segment / segments
      const point = evaluateNurbsCurve(shape, t)
      assert.ok(point !== undefined)
      const angle = segment === segments ? startAngle + sweep : startAngle + segment * delta
      assert.ok(
        distance(point, pointOnConic(center, basis, radius, radius, angle)) <= 1e-12,
        `段边界 t=${t} 不在解析角度 ${angle} 上`,
      )
      if (segment < segments) {
        const mid = (segment + 0.5) / segments
        const midPoint = evaluateNurbsCurve(shape, mid)
        assert.ok(midPoint !== undefined)
        assert.ok(
          distance(midPoint, pointOnConic(center, basis, radius, radius, startAngle + (segment + 0.5) * delta)) <= 1e-12,
          `段中点 t=${mid} 不在半角上`,
        )
      }
    }
  }

  // 90°：单段 3 极点、重数 [3,3]。
  const quarter = arcToNurbs(center, normal, radius, 0, Math.PI / 2)
  assert.ok(quarter !== undefined)
  assert.equal(quarter.controlPoints.length, 3)
  assert.deepEqual(quarter.multiplicities, [3, 3])
  assert.equal(quarter.primitive?.kind, 'arc')
  expectOnCircle(quarter, 0, Math.PI / 2)
  assertValid(quarter)

  // 200°：ceil(200/90)=3 段，共 7 极点；不依赖采样近似。
  const startAngle = 0.3
  const sweep = (200 * Math.PI) / 180
  const wide = arcToNurbs(center, normal, radius, startAngle, startAngle + sweep)
  assert.ok(wide !== undefined)
  assert.equal(wide.controlPoints.length, 2 * 3 + 1)
  assert.deepEqual(wide.multiplicities, [3, 2, 2, 3])
  expectOnCircle(wide, startAngle, sweep)
  assertValid(wide)

  // 跨 0/2π：350° → 370°，是 20° 小弧。
  const crossStart = (350 * Math.PI) / 180
  const crossEnd = (370 * Math.PI) / 180
  const crossing = arcToNurbs(center, normal, radius, crossStart, crossEnd)
  assert.ok(crossing !== undefined)
  assert.equal(crossing.primitive?.kind, 'arc')
  expectOnCircle(crossing, crossStart, crossEnd - crossStart)
  assertValid(crossing)

  // 350° → 10°（endAngle < startAngle）：逆时针 20° 小弧。
  const wrapped = arcToNurbs(
    center,
    normal,
    radius,
    (350 * Math.PI) / 180,
    (10 * Math.PI) / 180,
  )
  assert.ok(wrapped !== undefined)
  expectOnCircle(wrapped, crossStart, (20 * Math.PI) / 180)

  // >180°：10° → 300° 是 290°，ceil(290/90)=4 段。
  const start290 = (10 * Math.PI) / 180
  const sweep290 = (290 * Math.PI) / 180
  const big = arcToNurbs(center, normal, radius, start290, start290 + sweep290)
  assert.ok(big !== undefined)
  assert.deepEqual(big.multiplicities, [3, 2, 2, 2, 3])
  expectOnCircle(big, start290, sweep290)
  assertValid(big)
})

test('ellipseToNurbs：圆 NURBS 的仿射像，采样与解析误差 <1e-9', () => {
  const center: Vec3 = [-1, 4, 2]
  const normal: Vec3 = [0.3, 0, Math.sqrt(1 - 0.09)]
  const majorRadius = 3.4
  const minorRadius = 1.1
  const rotation = 0.7
  const curve = ellipseToNurbs(center, normal, majorRadius, minorRadius, rotation)
  assert.ok(curve !== undefined)
  assert.equal(curve.degree, 2)
  assert.equal(curve.periodic, true)
  assert.equal(curve.controlPoints.length, 8)
  assert.equal(curve.primitive?.kind, 'ellipse')
  if (curve.primitive?.kind === 'ellipse') {
    assert.ok(Math.abs(curve.primitive.majorRadius - majorRadius) <= 1e-12)
    assert.ok(Math.abs(curve.primitive.minorRadius - minorRadius) <= 1e-12)
    assert.ok(Math.abs(curve.primitive.rotation - rotation) <= 1e-12)
  }
  // 期望点：与 query.ts 的 pointOnEllipse 同口径（长轴 = cosθ·u + sinθ·v）。
  const { u, v } = planeBasis(normal)
  const majorAxis: Vec3 = [
    u[0] * Math.cos(rotation) + v[0] * Math.sin(rotation),
    u[1] * Math.cos(rotation) + v[1] * Math.sin(rotation),
    u[2] * Math.cos(rotation) + v[2] * Math.sin(rotation),
  ]
  const unitNormal: Vec3 = [0.3, 0, Math.sqrt(1 - 0.09)]
  const minorAxis: Vec3 = [
    unitNormal[1] * majorAxis[2] - unitNormal[2] * majorAxis[1],
    unitNormal[2] * majorAxis[0] - unitNormal[0] * majorAxis[2],
    unitNormal[0] * majorAxis[1] - unitNormal[1] * majorAxis[0],
  ]
  const ellipsePoint = (angle: number): Vec3 => {
    const a = majorRadius * Math.cos(angle)
    const b = minorRadius * Math.sin(angle)
    return [
      center[0] + majorAxis[0] * a + minorAxis[0] * b,
      center[1] + majorAxis[1] * a + minorAxis[1] * b,
      center[2] + majorAxis[2] * a + minorAxis[2] * b,
    ]
  }
  // 1) 所有采样点都满足椭圆方程（误差以长度量表达，<1e-9）。
  for (let index = 0; index <= 120; index += 1) {
    const t = index / 120
    const point = evaluateNurbsCurve(curve, t)
    assert.ok(point !== undefined)
    const delta: Vec3 = [point[0] - center[0], point[1] - center[1], point[2] - center[2]]
    const x =
      delta[0] * majorAxis[0] + delta[1] * majorAxis[1] + delta[2] * majorAxis[2]
    const y =
      delta[0] * minorAxis[0] + delta[1] * minorAxis[1] + delta[2] * minorAxis[2]
    const residual =
      Math.abs(Math.hypot(x / majorRadius, y / minorRadius) - 1) *
      Math.max(majorRadius, minorRadius)
    assert.ok(residual <= 1e-9, `t=${t} 椭圆残差 ${residual}`)
  }
  // 2) 每段边界（90° 的倍数）与段中点（半角）落在解析椭圆的对应参数点上。
  for (let segment = 0; segment <= 4; segment += 1) {
    const t = segment / 4
    const point = evaluateNurbsCurve(curve, t)
    assert.ok(point !== undefined)
    assert.ok(distance(point, ellipsePoint((segment * Math.PI) / 2)) <= 1e-12)
  }
  for (let segment = 0; segment < 4; segment += 1) {
    const t = (segment + 0.5) / 4
    const point = evaluateNurbsCurve(curve, t)
    assert.ok(point !== undefined)
    assert.ok(
      distance(point, ellipsePoint(((segment + 0.5) * Math.PI) / 2)) <= 1e-12,
      `段中点 t=${t} 不在解析椭圆上`,
    )
  }
  // 长短轴写反 / 相等时按圆规范化的口径。
  assert.equal(ellipseToNurbs(center, normal, 1, 2, 0), undefined)
  const nearCircle = ellipseToNurbs(center, normal, 2, 2, 0.4)
  assert.ok(nearCircle !== undefined)
  assert.equal(nearCircle.primitive?.kind, 'circle')
  assertValid(curve)
})

test('splineToNurbs：经过拟合点，且与旧 spline 的 centripetal Catmull-Rom 采样同口径', () => {
  const fitPoints: Vec3[] = [
    [0, 0, 0],
    [1, 1.5, 0],
    [2, -0.5, 0.3],
    [3, 1, 0.5],
    [4, 0, 0],
  ]
  const open = splineToNurbs(fitPoints, false)
  assert.ok(open !== undefined)
  assert.equal(open.degree, 3)
  assert.equal(open.controlPoints.length, 3 * (fitPoints.length - 1) + 1)
  assert.deepEqual(open.knots, [0, 1, 2, 3, 4])
  assert.deepEqual(open.multiplicities, [4, 3, 3, 3, 4])
  assert.equal(open.periodic, false)
  assert.equal(open.primitive?.kind, 'spline')
  for (let index = 0; index < fitPoints.length; index += 1) {
    const actual = evaluateNurbsCurve(open, index / (fitPoints.length - 1))
    assert.ok(actual !== undefined)
    assert.ok(distance(actual, fitPoints[index] ?? [0, 0, 0]) <= 1e-12)
  }

  // 与旧 kind 的采样函数逐点比对（含每段 8 等分点）：同一插值口径的两个实现。
  const legacySpline: GeoObjectDef = {
    kind: 'spline',
    id: 'cv-1',
    layerId: 'ly-1',
    fitPoints,
    closed: false,
  }
  const legacy = sampleCurve(documentWith([legacySpline]), legacySpline)
  const spans = fitPoints.length - 1
  assert.equal(legacy.length, spans * 8 + 1)
  for (let index = 0; index < legacy.length; index += 1) {
    const t =
      index === 0
        ? 0
        : (Math.floor((index - 1) / 8) + (((index - 1) % 8) + 1) / 8) / spans
    const actual = evaluateNurbsCurve(open, t)
    assert.ok(actual !== undefined)
    assert.ok(
      distance(actual, legacy[index] ?? [0, 0, 0]) <= 1e-12,
      `spline 第 ${index} 个采样点与旧 sampleCurve 不一致`,
    )
  }
  assertValid(open)

  // 闭合样条：周期三次，每个拟合点都是段边界。
  const closedFits: Vec3[] = [
    [0, 0, 0],
    [2, 1, 0],
    [1, 3, 0],
    [-1, 1, 0],
  ]
  const closed = splineToNurbs(closedFits, true)
  assert.ok(closed !== undefined)
  assert.equal(closed.periodic, true)
  assert.equal(closed.controlPoints.length, 3 * closedFits.length)
  assert.deepEqual(closed.multiplicities, [3, 3, 3, 3, 3])
  assert.equal(closed.primitive?.kind, 'spline')
  for (let index = 0; index < closedFits.length; index += 1) {
    const actual = evaluateNurbsCurve(closed, index / closedFits.length)
    assert.ok(actual !== undefined)
    assert.ok(distance(actual, closedFits[index] ?? [0, 0, 0]) <= 1e-12)
  }
  assertValid(closed)
})

test('退化输入返回 undefined，不抛异常', () => {
  assert.equal(lineToNurbs([0, 0, 0], [0, 0, 0]), undefined)
  assert.equal(lineToNurbs([0, 0, Number.NaN], [1, 0, 0]), undefined)
  assert.equal(polylineToNurbs([[0, 0, 0]], false), undefined)
  assert.equal(polylineToNurbs([[0, 0, 0], [1, 0, 0]], true), undefined)
  assert.equal(polylineToNurbs([[0, 0, 0], [0, 0, 0], [1, 0, 0]], false), undefined)
  assert.equal(circleToNurbs([0, 0, 0], [0, 0, 1], 0), undefined)
  assert.equal(circleToNurbs([0, 0, 0], [0, 0, 1], -1), undefined)
  assert.equal(circleToNurbs([0, 0, 0], [0, 0, 0], 1), undefined)
  assert.equal(arcToNurbs([0, 0, 0], [0, 0, 1], 1, Number.NaN, 1), undefined)
  assert.equal(ellipseToNurbs([0, 0, 0], [0, 0, 1], 2, 1, Number.NaN), undefined)
  assert.equal(splineToNurbs([[0, 0, 0]], false), undefined)
  assert.equal(splineToNurbs([[0, 0, 0], [1, 0, 0]], true), undefined)
  // 相邻拟合点重合：Catmull-Rom 会 0/0，且重复极点无法通过校验。
  assert.equal(splineToNurbs([[0, 0, 0], [1, 0, 0], [1, 0, 0], [2, 0, 0]], false), undefined)
  assert.doesNotThrow(() => lineToNurbs([0, 0, 0], [0, 0, 0]))
})
