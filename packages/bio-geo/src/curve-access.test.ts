/**
 * 曲线分类器 / 门面 / 提示一致性的契约测试（曲线统一 Stage 1）。
 *
 * 锁的是决策点：
 *  - 六类构造后能分类回同类型同参数（容差内），9 极点 clamped 圆这种外部常见
 *    形式也能识别；
 *  - 认不出的自由 NURBS 返回 undefined（或 spline），不瞎猜；
 *  - 提示与 NURBS 不一致时校验报 `geo-nurbs-primitive-mismatch`，`curvePrimitive`
 *    回落到分类结果、不抛错；
 *  - `nurbs → classify → 构造 → 采样` 往返误差 <1e-9；
 *  - clone/parse 保留提示（派生数据也是文档的一部分，重开不能丢）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcToNurbs,
  circleToNurbs,
  classifyNurbsCurve,
  cloneArchDocument,
  curveClosestPoint,
  curveEndpoints,
  curveKindOf,
  curvePrimitive,
  curvePrimitiveEquivalent,
  ellipseToNurbs,
  evaluateNurbsCurve,
  lineToNurbs,
  parseArchDocument,
  polylineToNurbs,
  serializeArchDocument,
  splineToNurbs,
  validateArchDocument,
} from './index.ts'
import type {
  ArchDocument,
  GeoCurvePrimitive,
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

function documentWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    objects,
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
  }
}

function curveDocument(shape: GeoNurbsCurveShape): ArchDocument {
  const curve: GeoNurbsCurveDef = { ...shape, id: 'cv-1', layerId: 'ly-1' }
  return documentWith([curve])
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** 按分类结果重建几何（round-trip 测试用）。 */
function rebuild(primitive: GeoCurvePrimitive): GeoNurbsCurveShape | undefined {
  switch (primitive.kind) {
    case 'line':
      return lineToNurbs(primitive.start, primitive.end)
    case 'polyline':
      return polylineToNurbs(primitive.vertices, primitive.closed)
    case 'circle':
      return circleToNurbs(primitive.center, primitive.normal, primitive.radius)
    case 'arc':
      return arcToNurbs(
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.startAngle,
        primitive.endAngle,
      )
    case 'ellipse':
      return ellipseToNurbs(
        primitive.center,
        primitive.normal,
        primitive.majorRadius,
        primitive.minorRadius,
        primitive.rotation,
      )
    case 'spline':
      return splineToNurbs(primitive.fitPoints, primitive.closed)
  }
}

interface NamedCurve {
  name: string
  shape: GeoNurbsCurveShape
  kind: GeoCurvePrimitive['kind']
}

function sampleCurves(): NamedCurve[] {
  const shapes: NamedCurve[] = []
  const line = lineToNurbs([0, 0, 0], [3, 4, 5])
  assert.ok(line !== undefined)
  shapes.push({ name: 'line', shape: line, kind: 'line' })
  const polyline = polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 1]], false)
  assert.ok(polyline !== undefined)
  shapes.push({ name: 'polyline', shape: polyline, kind: 'polyline' })
  const closedPolyline = polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0]], true)
  assert.ok(closedPolyline !== undefined)
  shapes.push({ name: 'polyline-closed', shape: closedPolyline, kind: 'polyline' })
  const circle = circleToNurbs([1, 2, 3], [0, 0, 1], 2.5)
  assert.ok(circle !== undefined)
  shapes.push({ name: 'circle', shape: circle, kind: 'circle' })
  const arc = arcToNurbs([1, 2, 3], [0, 0, 1], 2, 0.4, 0.4 + (200 * Math.PI) / 180)
  assert.ok(arc !== undefined)
  shapes.push({ name: 'arc', shape: arc, kind: 'arc' })
  const ellipse = ellipseToNurbs([-1, 4, 2], [0, 0, 1], 3.4, 1.1, -0.7)
  assert.ok(ellipse !== undefined)
  shapes.push({ name: 'ellipse', shape: ellipse, kind: 'ellipse' })
  const spline = splineToNurbs(
    [[0, 0, 0], [1, 1.5, 0], [2, -0.5, 0.3], [3, 1, 0.5], [4, 0, 0]],
    false,
  )
  assert.ok(spline !== undefined)
  shapes.push({ name: 'spline', shape: spline, kind: 'spline' })
  const closedSpline = splineToNurbs([[0, 0, 0], [2, 1, 0], [1, 3, 0], [-1, 1, 0]], true)
  assert.ok(closedSpline !== undefined)
  shapes.push({ name: 'spline-closed', shape: closedSpline, kind: 'spline' })
  return shapes
}

test('classifyNurbsCurve：六类构造后分类回同类型同参数', () => {
  for (const { name, shape, kind } of sampleCurves()) {
    const classified = classifyNurbsCurve(shape)
    assert.ok(classified !== undefined, `${name} 应能分类`)
    assert.equal(classified.kind, kind, `${name} 分类类型`)
    assert.ok(shape.primitive !== undefined)
    assert.ok(
      curvePrimitiveEquivalent(shape.primitive, classified, 1e-9),
      `${name} 分类参数应与构造时的提示一致`,
    )
  }
})

test('classifyNurbsCurve：9 极点 clamped 圆（Rhino/OCCT 常见形式）也识别为 circle', () => {
  const weight = Math.SQRT1_2
  const radius = 2
  const on = (degrees: number): Vec3 => [
    radius * Math.cos((degrees * Math.PI) / 180),
    radius * Math.sin((degrees * Math.PI) / 180),
    0,
  ]
  const clamped: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      on(0),
      [radius, radius, 0],
      on(90),
      [-radius, radius, 0],
      on(180),
      [-radius, -radius, 0],
      on(270),
      [radius, -radius, 0],
      on(360),
    ],
    weights: [1, weight, 1, weight, 1, weight, 1, weight, 1],
    knots: [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2, 2 * Math.PI],
    multiplicities: [3, 2, 2, 2, 3],
    periodic: false,
  }
  const classified = classifyNurbsCurve(clamped)
  assert.ok(classified !== undefined)
  assert.equal(classified.kind, 'circle')
  if (classified.kind === 'circle') {
    assert.ok(Math.abs(classified.radius - radius) <= 1e-12)
    assert.ok(distance(classified.center, [0, 0, 0]) <= 1e-12)
  }
})

test('classifyNurbsCurve：自由 NURBS 返回 undefined 或 spline，不瞎猜', () => {
  const freeform: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree: 3,
    controlPoints: [
      [0, 0, 0],
      [1, 2, 1],
      [2, -1, 0.5],
      [3, 1, -1],
      [4, 0, 2],
    ],
    knots: [0, 1, 2],
    multiplicities: [4, 2, 4],
    periodic: false,
  }
  const classified = classifyNurbsCurve(freeform)
  assert.ok(classified === undefined || classified.kind === 'spline')

  // 非有理二次曲线是抛物线族，本阶段没有对应提示。
  const parabola: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      [0, 0, 0],
      [1, 2, 0],
      [2, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }
  assert.equal(classifyNurbsCurve(parabola), undefined)
})

test('curvePrimitive / curveKindOf：无提示用分类；篡改提示回落到分类结果', () => {
  const circle = circleToNurbs([0, 0, 0], [0, 0, 1], 3)
  assert.ok(circle !== undefined)
  assert.equal(curveKindOf(circle), 'circle')
  if (circle.primitive?.kind !== 'circle') assert.fail('提示应为 circle')

  // 去掉提示：门面用分类结果补上。
  const withoutPrimitive: GeoNurbsCurveShape = { ...circle }
  delete withoutPrimitive.primitive
  const inferred = curvePrimitive(withoutPrimitive)
  assert.ok(inferred !== undefined)
  assert.equal(inferred.kind, 'circle')
  assert.equal(curveKindOf(withoutPrimitive), 'circle')

  // 篡改提示：门面不信任坏提示，返回正确的分类结果。
  const tampered: GeoNurbsCurveShape = {
    ...circle,
    primitive: { ...circle.primitive, radius: 9 },
  }
  const fallback = curvePrimitive(tampered)
  assert.ok(fallback !== undefined)
  assert.equal(fallback.kind, 'circle')
  if (fallback.kind === 'circle') assert.ok(Math.abs(fallback.radius - 3) <= 1e-12)

  // 自由 NURBS：没有初等提示。
  const freeform: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      [0, 0, 0],
      [1, 2, 0],
      [2, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }
  assert.equal(curvePrimitive(freeform), undefined)
  assert.equal(curveKindOf(freeform), 'nurbs')
})

test('校验：提示被篡改/形状非法时报 geo-nurbs-primitive-mismatch', () => {
  const circle = circleToNurbs([0, 0, 0], [0, 0, 1], 3)
  assert.ok(circle !== undefined)
  if (circle.primitive?.kind !== 'circle') assert.fail('提示应为 circle')
  const validIssues = validateArchDocument(curveDocument(circle))
  assert.equal(
    validIssues.filter((issue) => issue.code === 'geo-nurbs-primitive-mismatch').length,
    0,
  )

  // 半径被改：与分类结果不一致。
  const wrongRadius = validateArchDocument(
    curveDocument({ ...circle, primitive: { ...circle.primitive, radius: 3.5 } }),
  )
  assert.ok(
    wrongRadius.some(
      (issue) => issue.code === 'geo-nurbs-primitive-mismatch' && issue.severity === 'error',
    ),
  )

  // 类型被改成 line：形状合法但与 NURBS 不是同一种初等曲线。
  const wrongKind = validateArchDocument(
    curveDocument({
      ...circle,
      primitive: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
    }),
  )
  assert.ok(wrongKind.some((issue) => issue.code === 'geo-nurbs-primitive-mismatch'))

  // 形状非法（负半径）：即便曲线合法也要报提示非法。
  const badShape = validateArchDocument(
    curveDocument({ ...circle, primitive: { ...circle.primitive, radius: -1 } }),
  )
  assert.ok(badShape.some((issue) => issue.code === 'geo-nurbs-primitive-mismatch'))

  // 删除提示永远合法（提示是可选派生数据）。
  const noPrimitive: GeoNurbsCurveShape = { ...circle }
  delete noPrimitive.primitive
  assert.equal(
    validateArchDocument(curveDocument(noPrimitive)).filter(
      (issue) => issue.severity === 'error',
    ).length,
    0,
  )

  // 样条的拟合点被改：分类器从 NURBS 反推的拟合点与提示不同。
  const spline = splineToNurbs([[0, 0, 0], [2, 1, 0], [1, 3, 0], [3, 2, 0]], false)
  assert.ok(spline !== undefined)
  if (spline.primitive?.kind !== 'spline') assert.fail('提示应为 spline')
  const tamperedFits = spline.primitive.fitPoints.map((point) => point)
  tamperedFits[1] = [9, 9, 9]
  const badSpline = validateArchDocument(
    curveDocument({ ...spline, primitive: { ...spline.primitive, fitPoints: tamperedFits } }),
  )
  assert.ok(badSpline.some((issue) => issue.code === 'geo-nurbs-primitive-mismatch'))
})

test('round-trip：nurbs → classify → 构造 → 采样 误差 <1e-9', () => {
  for (const { name, shape } of sampleCurves()) {
    const classified = classifyNurbsCurve(shape)
    assert.ok(classified !== undefined, `${name} 应能分类`)
    const rebuilt = rebuild(classified)
    assert.ok(rebuilt !== undefined, `${name} 应能从分类结果重建`)
    const periodic = shape.periodic
    for (let index = 0; index <= 32; index += 1) {
      const t = index / 32
      const original = evaluateNurbsCurve(shape, t)
      const other = evaluateNurbsCurve(rebuilt, t)
      assert.ok(original !== undefined && other !== undefined)
      let error = distance(original, other)
      if (periodic) {
        // 闭合曲线的参数起点/方向可能有半周/整周的规范差异（例如椭圆的
        // rotation 只在模 π 意义下唯一）；同时比较半周偏移。
        const shifted = evaluateNurbsCurve(rebuilt, (t + 0.5) % 1)
        assert.ok(shifted !== undefined)
        error = Math.min(error, distance(original, shifted))
      }
      assert.ok(error <= 1e-9, `${name} t=${t} 往返误差 ${error}`)
    }
  }
})

test('curveEndpoints / curveClosestPoint：端点与最近点', () => {
  const line = lineToNurbs([0, 0, 0], [3, 4, 0])
  assert.ok(line !== undefined)
  assert.deepEqual(curveEndpoints(line), { start: [0, 0, 0], end: [3, 4, 0] })

  const circle = circleToNurbs([1, 2, 0], [0, 0, 1], 2)
  assert.ok(circle !== undefined)
  const endpoints = curveEndpoints(circle)
  assert.ok(endpoints !== undefined)
  assert.ok(distance(endpoints.start, [3, 2, 0]) <= 1e-12)
  assert.ok(distance(endpoints.end, [3, 2, 0]) <= 1e-12)

  // 最近点：目标在圆心正 x 方向外侧。最小值在 t=0（弧端点），距离精确。
  const closest = curveClosestPoint(circle, [5, 2, 0])
  assert.ok(closest !== undefined)
  assert.ok(Math.abs(closest.distance - 2) <= 1e-9)
  assert.ok(Math.abs(distance(closest.point, [1, 2, 0]) - 2) <= 1e-9)
  const closestAngle = Math.atan2(closest.point[1] - 2, closest.point[0] - 1)
  assert.ok(Math.abs(closestAngle) <= 1e-6)

  // 方向 (9,8)（相对圆心）的最近点：采样 + 细化应落在该方向的圆上。
  const direction = Math.atan2(8, 9)
  const diagonal = curveClosestPoint(circle, [10, 10, 0])
  assert.ok(diagonal !== undefined)
  const diagonalAngle = Math.atan2(diagonal.point[1] - 2, diagonal.point[0] - 1)
  assert.ok(Math.abs(diagonalAngle - direction) <= 1e-6)
  assert.ok(Math.abs(diagonal.distance - Math.hypot(9, 8) + 2) <= 1e-6)
})

test('clone/parse 保留 primitive（深拷贝，不与原文档共享数组）', () => {
  const polyline = polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0]], true)
  assert.ok(polyline !== undefined)
  const document = curveDocument(polyline)

  const cloned = cloneArchDocument(document)
  const originalObject = document.objects[0]
  const clonedObject = cloned.objects[0]
  assert.ok(originalObject?.kind === 'nurbs-curve' && clonedObject?.kind === 'nurbs-curve')
  assert.deepEqual(clonedObject.primitive, originalObject.primitive)

  // 深拷贝：改克隆里的顶点不能污染原文档。
  if (clonedObject.primitive?.kind === 'polyline' && originalObject.primitive?.kind === 'polyline') {
    const clonedVertex = clonedObject.primitive.vertices[0]
    if (clonedVertex !== undefined) {
      ;(clonedObject.primitive.vertices as Vec3[])[0] = [99, 99, 99]
    }
    assert.notDeepEqual(originalObject.primitive.vertices[0], [99, 99, 99])
  } else {
    assert.fail('提示应为 polyline')
  }

  // 保存 → 重开：提示随文档往返。
  // `parseArchDocument` 接收 JSON.parse 后的对象（HTTP 层负责先 parse）。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = parsed.document.objects[0]
  assert.ok(reopened?.kind === 'nurbs-curve')
  assert.deepEqual(reopened.primitive, polyline.primitive)
})
