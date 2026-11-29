import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcGeometry,
  arcPoints,
  circleCenter,
  cloneArchDocument,
  curveBounds,
  curveLength,
  documentBounds,
  documentStats,
  effectiveGeoStyle,
  ellipseParams,
  emptyArchDocument,
  findGeoObject,
  findLayer,
  hasGeoErrors,
  isArchDocument,
  isObjectLocked,
  isObjectVisible,
  isSurfaceKind,
  layerObjectCount,
  lineEndpoints,
  nextGeoObjectId,
  nextLayerId,
  objectLayer,
  parseArchDocument,
  polylineLength,
  polylineVertices,
  referrersOf,
  refsOf,
  resolveCurveChain,
  resolvePoint,
  resolveSurfaceGeometry,
  sampleCurve,
  serializeArchDocument,
  splineFitPoints,
  surfaceArea,
  surfaceCorners,
  surfaceNormal,
  surfaceProfilePoints,
  validateArchDocument,
  visibleDocumentBounds,
  withCounterBumped,
  withLayerCounterBumped,
} from './index.ts'
import type { ArchDocument, GeoIssueCode, LayerDef, Vec3 } from './index.ts'

/** 测试夹具的最小图层：所有夹具共用同一份定义，避免图层字段漂移。 */
const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

function validDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [3, 4, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [0, 0, 3] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [3, 4, 3] },
      { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [0, 4, 0] },
      // P231/v3：曲线自带坐标，不再引用上面的点对象（点保留给曲面/注释）。
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [3, 4, 0] },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [[0, 0, 0], [3, 4, 0], [3, 4, 3]],
        closed: false,
      },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-5', v: 'pt-6' },
    ],
    counters: { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1 },
  }
}

function withObjects(objects: readonly unknown[]): unknown {
  return { ...validDocument(), objects }
}

/**
 * 曲线族的独立夹具：圆/三点弧/椭圆/样条各一个，点坐标是精心选的整数，
 * 期望值（周长、弧长、包围盒）都能心算或解析式验证，不靠“跑出来是什么就断言什么”。
 * - 圆：圆心 (0,0,0)、半径 2 → 周长 4π；
 * - 弧：(-1,0,0)…(0,1,0)…(1,0,0) 的单位半圆 → 弧长 π；
 * - 椭圆：a=4、b=2 → Ramanujan 近似 19.37689643226017；
 * - 样条：三个拟合点，采样必须过点。
 */
function curveDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [0, 1, 0] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [-1, 0, 0] },
      { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [2, 1, 0] },
      { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [3, 1, 0] },
      { kind: 'point', id: 'pt-7', layerId: 'ly-1', point: [4, 1, 0] },
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 2], radius: 2 },
      {
        kind: 'arc',
        id: 'cv-2',
        layerId: 'ly-1',
        start: [1, 0, 0],
        through: [0, 1, 0],
        end: [-1, 0, 0],
      },
      {
        kind: 'ellipse',
        id: 'cv-3', layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 2,
        rotation: 0,
      },
      {
        kind: 'spline',
        id: 'cv-4',
        layerId: 'ly-1',
        fitPoints: [[2, 1, 0], [3, 1, 0], [4, 1, 0]],
        closed: false,
      },
    ],
    counters: { point: 7, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
}

function expectCode(value: unknown, code: GeoIssueCode): void {
  const codes = validateArchDocument(value).map((issue) => issue.code)
  assert.ok(codes.includes(code), `期望包含 ${code}，实际：${codes.join(', ') || '无问题'}`)
}

test('合法文档零错误', () => {
  const document = validDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.equal(isArchDocument(document), true)
  assert.equal(isArchDocument(null), false)
  assert.equal(hasGeoErrors([]), false)
})

test('畸形输入不抛异常且逐条报错', () => {
  const malformed: unknown[] = [null, undefined, 42, 'bio-arch', true, [], { format: 'bio-arch' }]
  for (const value of malformed) {
    assert.doesNotThrow(() => validateArchDocument(value))
    assert.equal(hasGeoErrors(validateArchDocument(value)), true)
  }

  const deepMalformed: unknown = {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [null, 42, { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [Number.NaN, 0, 0] }],
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  const issues = validateArchDocument(deepMalformed)
  assert.ok(issues.length >= 3)
  assert.equal(issues.filter((issue) => issue.code === 'geo-objects-invalid').length, 2)
  assert.ok(issues.some((issue) => issue.code === 'geo-point-invalid'))
})

test('文档级字段校验', () => {
  expectCode({ ...validDocument(), format: 'bio-arch2' }, 'geo-format-unsupported')
  // 校验器只认识 v2；v1 由 parseArchDocument 迁移（见迁移测试），直接校验要报版本。
  expectCode({ ...validDocument(), version: 1 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), version: 4 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), units: 'mm' }, 'geo-units-unsupported')
  expectCode({ ...validDocument(), tolerance: 0 }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.NaN }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.POSITIVE_INFINITY }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), objects: 'x' }, 'geo-objects-invalid')
  expectCode(
    { ...validDocument(), counters: { point: -1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 } },
    'geo-counters-invalid',
  )
  expectCode({ ...validDocument(), counters: { point: 1.5, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 } }, 'geo-counters-invalid')
  expectCode(
    { ...validDocument(), counters: { point: 1, curve: 0, surface: 0, mesh: 0, layer: -1 } },
    'geo-counters-invalid',
  )
  expectCode({ format: 'bio-arch', version: 4, units: 'm', tolerance: 1e-6 }, 'geo-version-unsupported')
})

test('对象类型、id、点与样式校验', () => {
  expectCode(withObjects([{ kind: 'torus', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }]), 'geo-object-kind-unknown')
  expectCode(withObjects([{ kind: 'circle', id: 'pt-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 }]), 'geo-id-invalid')
  expectCode(withObjects([{ kind: 'point', id: 'pt-0', layerId: 'ly-1', point: [0, 0, 0] }]), 'geo-id-invalid')
  expectCode(withObjects([{ kind: 'point', id: 'foo-1', point: [0, 0, 0] }]), 'geo-id-invalid')
  expectCode(
    withObjects([{ kind: 'line', id: 'pt-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-1' }]),
    'geo-id-invalid',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 0, 0] },
    ]),
    'geo-duplicate-id',
  )
  expectCode(withObjects([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, Number.NaN, 0] }]), 'geo-point-invalid')
  expectCode(withObjects([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0] }]), 'geo-point-invalid')
  expectCode(
    withObjects([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0], style: { color: 1 } }]),
    'geo-style-invalid',
  )
  expectCode(
    withObjects([{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0], style: { visible: 'yes' } }]),
    'geo-style-invalid',
  )
  expectCode(withObjects([null]), 'geo-objects-invalid')
  expectCode(
    withObjects([{ kind: 'polyline', id: 'cv-1', layerId: 'ly-1', points: ['pt-1', 'pt-1'], closed: 'no' }]),
    'geo-polyline-invalid',
  )
})

test('引用校验：曲线不再引用点；曲面/注释仍报缺失与类型不符', () => {
  // v3 曲线自带坐标：即使没有任何点对象也合法，删除点不会留下悬空引用。
  assert.deepEqual(
    validateArchDocument(
      docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] }]),
    ),
    [],
  )

  // 曲面的点引用仍然校验存在性与类型。
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-9', v: 'pt-1' },
    ]),
    'geo-ref-missing',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'cv-1', v: 'pt-1' },
    ]),
    'geo-ref-kind-invalid',
  )
})

test('退化几何：线、折线、面', () => {
  expectCode(
    docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [0, 0, 0] }]),
    'geo-line-degenerate',
  )
  expectCode(
    docOf([
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [0.0000005, 0, 0] },
    ]),
    'geo-line-degenerate',
  )
  expectCode(
    docOf([{ kind: 'polyline', id: 'cv-1', layerId: 'ly-1', points: [[0, 0, 0]], closed: false }]),
    'geo-polyline-too-short',
  )
  expectCode(
    docOf([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0], [0, 0, 0]],
        closed: true,
      },
    ]),
    'geo-polyline-duplicate-point',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-1', v: 'pt-2' },
    ]),
    'geo-surface-degenerate',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ]),
    'geo-surface-degenerate',
  )
})

test('查询与几何数字', () => {
  const document = validDocument()
  assert.equal(findGeoObject(document, 'pt-2')?.kind, 'point')
  assert.equal(findGeoObject(document, 'pt-99'), undefined)
  assert.deepEqual(resolvePoint(document, 'pt-2'), [3, 4, 0])
  assert.equal(resolvePoint(document, 'cv-1'), undefined)

  const line = findGeoObject(document, 'cv-1')
  assert.ok(line)
  // v3：曲线自带坐标，没有任何对象引用。
  assert.deepEqual(refsOf(line), [])
  const endpoints = lineEndpoints(document, line)
  assert.ok(endpoints)
  assert.deepEqual(endpoints, { start: [0, 0, 0], end: [3, 4, 0] })
  assert.equal(
    Math.hypot(
      endpoints.end[0] - endpoints.start[0],
      endpoints.end[1] - endpoints.start[1],
      endpoints.end[2] - endpoints.start[2],
    ),
    5,
  )

  const polyline = findGeoObject(document, 'cv-2')
  assert.ok(polyline)
  assert.deepEqual(polylineVertices(document, polyline), [
    [0, 0, 0],
    [3, 4, 0],
    [3, 4, 3],
  ])
  assert.equal(polylineLength(document, polyline), 8)

  assert.deepEqual(
    referrersOf(document, 'pt-1').map((object) => object.id),
    ['sf-1'],
  )
  assert.deepEqual(
    referrersOf(document, 'pt-5').map((object) => object.id),
    ['sf-1'],
  )
  assert.deepEqual(referrersOf(document, 'pt-3'), [])

  const surface = findGeoObject(document, 'sf-1')
  assert.ok(surface)
  assert.deepEqual(surfaceCorners(document, surface), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 4, 0],
    [0, 4, 0],
  ])
  assert.equal(surfaceArea(document, surface), 8)
  const normal = surfaceNormal(document, surface)
  assert.ok(normal)
  assert.deepEqual(normal, [0, 0, 1])
  assert.equal(Math.hypot(normal[0], normal[1], normal[2]), 1)

  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [3, 4, 3] })
  assert.equal(documentBounds(emptyArchDocument()), undefined)
})

test('闭合折线周长包含回边', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
        closed: true,
      },
    ],
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  const polyline = findGeoObject(document, 'cv-1')
  assert.ok(polyline)
  assert.equal(polylineLength(document, polyline), 4)
})

test('退化面的法向与面积', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ],
    counters: { point: 3, curve: 0, surface: 1, mesh: 0, annotation: 0, layer: 1 },
  }
  const surface = findGeoObject(document, 'sf-1')
  assert.ok(surface)
  assert.equal(surfaceNormal(document, surface), undefined)
  assert.equal(surfaceArea(document, surface), 0)
  assert.equal(surfaceCorners(document, findGeoObject(document, 'pt-1') ?? surface), undefined)
})

test('id 生成与计数器', () => {
  const counters = { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1 }
  assert.equal(nextGeoObjectId('point', counters), 'pt-7')
  assert.equal(nextGeoObjectId('line', counters), 'cv-3')
  assert.equal(nextGeoObjectId('polyline', counters), 'cv-3')
  assert.equal(nextGeoObjectId('planar-surface', counters), 'sf-2')
  assert.deepEqual(withCounterBumped(counters, 'point'), { point: 7, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1 })
  assert.deepEqual(withCounterBumped(counters, 'polyline'), { point: 6, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1 })
  assert.deepEqual(withCounterBumped(counters, 'planar-surface'), { point: 6, curve: 2, surface: 2, mesh: 0, annotation: 0, layer: 1 })
  assert.equal(nextLayerId(counters), 'ly-2')
  assert.deepEqual(withLayerCounterBumped(counters), { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 2 })
  assert.deepEqual(counters, { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1 })
})

test('parse / serialize / clone 往返', () => {
  const document = validDocument()
  const text = serializeArchDocument(document)
  assert.ok(text.includes('\n  "format"'))
  assert.ok(text.includes('"tolerance": 0.000001'))

  const parsed = parseArchDocument(JSON.parse(text))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, document)
  assert.notEqual(parsed.document, document)
  assert.notEqual(parsed.document.objects, document.objects)
  assert.notEqual(parsed.document.layers, document.layers)
  assert.notEqual(parsed.document.counters, document.counters)
  assert.notEqual(parsed.document.layers[0], document.layers[0])

  const cloned = cloneArchDocument(document)
  assert.deepEqual(cloned, document)
  assert.notEqual(cloned, document)
  assert.notEqual(cloned.objects[0], document.objects[0])
  const plainPoint = cloned.objects[0]
  assert.ok(plainPoint !== undefined)
  assert.equal(Object.hasOwn(plainPoint, 'style'), false)

  const styled: ArchDocument = {
    ...document,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0], style: { name: 'A', visible: false } },
    ],
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  const parsedStyled = parseArchDocument(styled)
  assert.equal(parsedStyled.ok, true)
  if (!parsedStyled.ok) return
  assert.notEqual(parsedStyled.document.objects[0], styled.objects[0])
  assert.deepEqual(parsedStyled.document.objects[0], styled.objects[0])

  const badParsed = parseArchDocument({ ...document, tolerance: 0 })
  assert.equal(badParsed.ok, false)
  if (badParsed.ok) return
  assert.ok(badParsed.issues.length > 0)
  assert.ok(badParsed.issues.some((issue) => issue.code === 'geo-tolerance-invalid'))
})

test('文档统计与空文档', () => {
  assert.deepEqual(documentStats(validDocument()), {
    points: 6,
    curves: 2,
    surfaces: 1,
    meshes: 0,
    annotations: 0,
    objects: 9,
    layers: 1,
  })
  assert.deepEqual(documentStats(emptyArchDocument()), {
    points: 0,
    curves: 0,
    surfaces: 0,
    meshes: 0,
    annotations: 0,
    objects: 0,
    layers: 1,
  })
  const empty = emptyArchDocument()
  assert.equal(empty.version, 3)
  assert.equal(empty.tolerance, 1e-6)
  assert.deepEqual(empty.counters, { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 })
  assert.deepEqual(empty.objects, [])
  assert.deepEqual(empty.layers, [DEFAULT_LAYER])
  assert.equal(empty.currentLayerId, 'ly-1')
})

test('曲线族：合法文档零错误、引用与统计', () => {
  const document = curveDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), { points: 7, curves: 4, surfaces: 0, meshes: 0, annotations: 0, objects: 11, layers: 1 })

  const circle = findGeoObject(document, 'cv-1')
  const arc = findGeoObject(document, 'cv-2')
  const ellipse = findGeoObject(document, 'cv-3')
  const spline = findGeoObject(document, 'cv-4')
  assert.ok(circle && arc && ellipse && spline)
  // v3：四种曲线都自带坐标，refsOf 为空；点对象不再被曲线引用。
  assert.deepEqual(refsOf(circle), [])
  assert.deepEqual(refsOf(arc), [])
  assert.deepEqual(refsOf(ellipse), [])
  assert.deepEqual(refsOf(spline), [])
  assert.deepEqual(referrersOf(document, 'pt-1'), [])
  assert.deepEqual(referrersOf(document, 'pt-6'), [])
})

/** 极简文档：计数器故意与对象数不一致也没关系，校验只看对象自身。 */
function docOf(objects: readonly unknown[]): unknown {
  return {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 99, curve: 99, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
}

test('曲线坐标字段校验：line/polyline/circle/arc/ellipse/spline', () => {
  // v3 曲线字段必须是三个有限数字；字符串点 id 一律按“形状错误”拒绝。
  expectCode(
    docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: [1, 0, 0] }]),
    'geo-line-invalid',
  )
  expectCode(
    docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0], end: [1, 0, 0] }]),
    'geo-line-invalid',
  )
  expectCode(
    docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1' }]),
    'geo-line-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0]],
        closed: 'no',
      },
    ]),
    'geo-polyline-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], ['pt-2']],
        closed: false,
      },
    ]),
    'geo-polyline-invalid',
  )

  // 圆：坐标非法、零法向、非有限半径、半径不大于容差。
  expectCode(
    docOf([{ kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: [0, 0], normal: [0, 0, 1], radius: 1 }]),
    'geo-circle-invalid',
  )
  expectCode(
    docOf([
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 0], radius: 1 },
    ]),
    'geo-circle-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'circle',
        id: 'cv-1',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: Number.NaN,
      },
    ]),
    'geo-circle-invalid',
  )
  expectCode(
    docOf([
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 0 },
    ]),
    'geo-circle-invalid',
  )

  // 弧：三点重合 / 三点共线。
  expectCode(
    docOf([
      {
        kind: 'arc',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        through: [0, 0, 0],
        end: [0, 0, 0],
      },
    ]),
    'geo-arc-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'arc',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        through: [1, 0, 0],
        end: [2, 0, 0],
      },
    ]),
    'geo-arc-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'arc',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        through: [1, 0, 0],
        end: 'pt-3',
      },
    ]),
    'geo-arc-invalid',
  )

  // 椭圆：坐标非法 / 零法向 / 长短轴写反 / rotation 非有限。
  expectCode(
    docOf([
      {
        kind: 'ellipse',
        id: 'cv-1',
        layerId: 'ly-1',
        center: ['pt-1'],
        normal: [0, 0, 1],
        majorRadius: 2,
        minorRadius: 1,
        rotation: 0,
      },
    ]),
    'geo-ellipse-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'ellipse',
        id: 'cv-1',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 0],
        majorRadius: 2,
        minorRadius: 1,
        rotation: 0,
      },
    ]),
    'geo-ellipse-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'ellipse',
        id: 'cv-1',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 1,
        minorRadius: 2,
        rotation: 0,
      },
    ]),
    'geo-ellipse-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'ellipse',
        id: 'cv-1',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 2,
        minorRadius: 1,
        rotation: Number.NaN,
      },
    ]),
    'geo-ellipse-invalid',
  )

  // 样条：非数组 / 点数不足 / 闭合 2 点 / 拟合点坐标重复。
  expectCode(
    docOf([{ kind: 'spline', id: 'cv-1', layerId: 'ly-1', fitPoints: 'pt-1', closed: false }]),
    'geo-spline-invalid',
  )
  expectCode(
    docOf([{ kind: 'spline', id: 'cv-1', layerId: 'ly-1', fitPoints: [[0, 0, 0]], closed: false }]),
    'geo-spline-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'spline',
        id: 'cv-1',
        layerId: 'ly-1',
        fitPoints: [[0, 0, 0], [1, 0, 0]],
        closed: true,
      },
    ]),
    'geo-spline-invalid',
  )
  expectCode(
    docOf([
      {
        kind: 'spline',
        id: 'cv-1',
        layerId: 'ly-1',
        fitPoints: [[0, 0, 0], [1, 0, 0], [0, 0, 0]],
        closed: true,
      },
    ]),
    'geo-spline-invalid',
  )
})

test('闭合折线收紧为至少 3 点', () => {
  const closedTwo = docOf([
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [[0, 0, 0], [1, 0, 0]],
      closed: true,
    },
  ])
  const issues = validateArchDocument(closedTwo)
  assert.ok(issues.some((issue) => issue.code === 'geo-polyline-too-short'))
  assert.ok(
    issues.some((issue) => issue.code === 'geo-polyline-too-short' && issue.message.includes('闭合')),
    '闭合折线过短的文案必须说明是闭合规则',
  )

  // 开放 2 点仍合法；闭合 3 点合法。
  assert.deepEqual(
    validateArchDocument(
      docOf([
        {
          kind: 'polyline',
          id: 'cv-1',
          layerId: 'ly-1',
          points: [[0, 0, 0], [1, 0, 0]],
          closed: false,
        },
      ]),
    ),
    [],
  )
  assert.deepEqual(
    validateArchDocument(
      docOf([
        {
          kind: 'polyline',
          id: 'cv-1',
          layerId: 'ly-1',
          points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]],
          closed: true,
        },
      ]),
    ),
    [],
  )
})

function closeTo(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

test('曲线查询：圆心/三点弧/外接圆/椭圆参数/拟合点', () => {
  const document = curveDocument()
  const circle = findGeoObject(document, 'cv-1')
  const arc = findGeoObject(document, 'cv-2')
  const ellipse = findGeoObject(document, 'cv-3')
  const spline = findGeoObject(document, 'cv-4')
  assert.ok(circle && arc && ellipse && spline)

  assert.deepEqual(circleCenter(document, circle), [0, 0, 0])
  assert.deepEqual(arcPoints(document, arc), [
    [1, 0, 0],
    [0, 1, 0],
    [-1, 0, 0],
  ])
  const geometry = arcGeometry(document, arc)
  assert.ok(geometry)
  assert.deepEqual(geometry.center, [0, 0, 0])
  closeTo(geometry.radius, 1)
  assert.deepEqual(geometry.normal, [0, 0, 1])
  closeTo(geometry.startAngle, 0)
  closeTo(geometry.sweep, Math.PI)

  const params = ellipseParams(document, ellipse)
  assert.ok(params)
  assert.deepEqual(params.center, [0, 0, 0])
  assert.deepEqual(params.normal, [0, 0, 1])
  assert.equal(params.majorRadius, 4)
  assert.equal(params.minorRadius, 2)
  assert.equal(params.rotation, 0)

  assert.deepEqual(splineFitPoints(document, spline), [
    [2, 1, 0],
    [3, 1, 0],
    [4, 1, 0],
  ])

  // 非对应 kind 一律 undefined，而不是抛错。
  assert.equal(circleCenter(document, arc), undefined)
  assert.equal(arcGeometry(document, circle), undefined)
  assert.equal(ellipseParams(document, circle), undefined)
  assert.equal(splineFitPoints(document, circle), undefined)
})

test('曲线长度：解析式与近似', () => {
  const document = curveDocument()
  const circle = findGeoObject(document, 'cv-1')
  const arc = findGeoObject(document, 'cv-2')
  const ellipse = findGeoObject(document, 'cv-3')
  const spline = findGeoObject(document, 'cv-4')
  assert.ok(circle && arc && ellipse && spline)

  closeTo(curveLength(document, circle) ?? Number.NaN, 4 * Math.PI)
  closeTo(curveLength(document, arc) ?? Number.NaN, Math.PI)
  closeTo(curveLength(document, ellipse) ?? Number.NaN, 19.37689643226017, 1e-9)
  const splineLength = curveLength(document, spline)
  // 三个拟合点共线：样条也应是一条直线，长度 = 2（同时证明它过点、不过冲）。
  closeTo(splineLength ?? Number.NaN, 2)
})

test('曲线采样：段数、过点、闭合与包围盒', () => {
  const document = curveDocument()
  const circle = findGeoObject(document, 'cv-1')
  const arc = findGeoObject(document, 'cv-2')
  const ellipse = findGeoObject(document, 'cv-3')
  const spline = findGeoObject(document, 'cv-4')
  assert.ok(circle && arc && ellipse && spline)

  const circleSamples = sampleCurve(document, circle)
  assert.equal(circleSamples.length, 65)
  for (const point of circleSamples) closeTo(Math.hypot(point[0], point[1]), 2)

  const arcSamples = sampleCurve(document, arc)
  assert.ok(arcSamples.length >= 9)
  assert.deepEqual(arcSamples[0], [1, 0, 0])
  const arcEnd = arcSamples[arcSamples.length - 1]
  assert.ok(arcEnd)
  closeTo(arcEnd[0], -1)
  closeTo(arcEnd[1], 0)

  const ellipseSamples = sampleCurve(document, ellipse)
  assert.equal(ellipseSamples.length, 65)
  const ellipseBound = curveBounds(document, ellipse)
  assert.ok(ellipseBound)
  closeTo(ellipseBound.min[0], -4)
  closeTo(ellipseBound.max[0], 4)
  closeTo(ellipseBound.min[1], -2)
  closeTo(ellipseBound.max[1], 2)

  const splineSamples = sampleCurve(document, spline)
  assert.deepEqual(splineSamples[0], [2, 1, 0])
  assert.deepEqual(splineSamples[splineSamples.length - 1], [4, 1, 0])
  // Catmull-Rom 过拟合点：中间拟合点必须出现在采样序列里。
  assert.ok(splineSamples.some((point) => point[0] === 3 && point[1] === 1))

  // documentBounds 纳入曲线的极值（椭圆 y=±2、x=±4）。
  const bounds = documentBounds(document)
  assert.ok(bounds)
  closeTo(bounds.min[0], -4)
  closeTo(bounds.max[0], 4)
  closeTo(bounds.min[1], -2)
  closeTo(bounds.max[1], 2)
})

test('曲线的 id 生成共享 curve 计数器', () => {
  const counters = { point: 3, curve: 4, surface: 1, mesh: 0, annotation: 0, layer: 1 }
  assert.equal(nextGeoObjectId('circle', counters), 'cv-5')
  assert.equal(nextGeoObjectId('arc', counters), 'cv-5')
  assert.equal(nextGeoObjectId('ellipse', counters), 'cv-5')
  assert.equal(nextGeoObjectId('spline', counters), 'cv-5')
  assert.deepEqual(withCounterBumped(counters, 'circle'), { point: 3, curve: 5, surface: 1, mesh: 0, annotation: 0, layer: 1 })
  assert.deepEqual(withCounterBumped(counters, 'spline'), { point: 3, curve: 5, surface: 1, mesh: 0, annotation: 0, layer: 1 })
})

test('曲线序列化/克隆往返：法向与拟合点数组深拷贝', () => {
  const document = curveDocument()
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, document)

  const cloned = cloneArchDocument(document)
  assert.deepEqual(cloned, document)
  const clonedSpline = cloned.objects.find((object) => object.id === 'cv-4')
  const originalSpline = document.objects.find((object) => object.id === 'cv-4')
  assert.ok(clonedSpline && clonedSpline.kind === 'spline')
  assert.ok(originalSpline && originalSpline.kind === 'spline')
  assert.notEqual(clonedSpline.fitPoints, originalSpline.fitPoints)
})

test('三点弧方向：无论 through 在下半圆还是大弧，采样都经过 through', () => {
  function arcDocument(through: Vec3, end: Vec3): ArchDocument {
    return {
      format: 'bio-arch',
      version: 3,
      layers: [{ ...DEFAULT_LAYER }],
      currentLayerId: 'ly-1',
      units: 'm',
      tolerance: 1e-6,
      objects: [
        { kind: 'arc', id: 'cv-1', layerId: 'ly-1', start: [1, 0, 0], through, end },
      ],
      counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1 },
    }
  }

  // 下半圆：法向应翻到 −Z，sweep = π，中点经过 (0,−1,0)。
  const lower = arcDocument([0, -1, 0], [-1, 0, 0])
  assert.deepEqual(validateArchDocument(lower), [])
  const lowerArc = findGeoObject(lower, 'cv-1')
  assert.ok(lowerArc)
  const lowerGeometry = arcGeometry(lower, lowerArc)
  assert.ok(lowerGeometry)
  assert.deepEqual(lowerGeometry.normal, [-0, 0, -1])
  closeTo(lowerGeometry.sweep, Math.PI)
  const lowerSamples = sampleCurve(lower, lowerArc)
  const lowerMiddle = lowerSamples[Math.floor(lowerSamples.length / 2)]
  assert.ok(lowerMiddle)
  closeTo(lowerMiddle[0], 0)
  closeTo(lowerMiddle[1], -1)

  // 大弧（3/4 圆）：sweep = 3π/2，1/3 处的采样经过 (0,−1,0)。
  const major = arcDocument([0, -1, 0], [0, 1, 0])
  const majorArc = findGeoObject(major, 'cv-1')
  assert.ok(majorArc)
  const majorGeometry = arcGeometry(major, majorArc)
  assert.ok(majorGeometry)
  closeTo(majorGeometry.sweep, (3 * Math.PI) / 2)
  const majorSamples = sampleCurve(major, majorArc)
  const majorThrough = majorSamples[Math.round(majorSamples.length / 3)]
  assert.ok(majorThrough)
  closeTo(majorThrough[0], 0)
  closeTo(majorThrough[1], -1)
})

test('闭合样条：首尾相接且经过全部拟合点', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      {
        kind: 'spline',
        id: 'cv-1',
        layerId: 'ly-1',
        fitPoints: [[0, 0, 0], [1, 0, 0], [1, 1, 0]],
        closed: true,
      },
    ],
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  const spline = findGeoObject(document, 'cv-1')
  assert.ok(spline)
  const samples = sampleCurve(document, spline)
  assert.deepEqual(samples[0], samples[samples.length - 1])
  for (const fit of splineFitPoints(document, spline) ?? []) {
    assert.ok(
      samples.some(
        (point) =>
          Math.abs(point[0] - fit[0]) < 1e-9 &&
          Math.abs(point[1] - fit[1]) < 1e-9 &&
          Math.abs(point[2] - fit[2]) < 1e-9,
      ),
      `闭合样条采样必须经过拟合点 ${JSON.stringify(fit)}`,
    )
  }
  const length = curveLength(document, spline)
  assert.ok(length !== undefined && length > 2.5 && length < 4.5)
})

test('图层校验：空表、id、重名、颜色、布尔、order、父引用、环、当前层、对象归属', () => {
  // layers 必须是非空数组。
  expectCode({ ...validDocument(), layers: [] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: 'x' }, 'geo-layer-invalid')

  // id 形如 ly-N、文档内唯一。
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, id: 'layer-1' }] }, 'geo-layer-invalid')
  expectCode(
    { ...validDocument(), layers: [DEFAULT_LAYER, { ...DEFAULT_LAYER, name: '第二层' }] },
    'geo-layer-invalid',
  )

  // name：非空、≤64、无控制字符、去重（不区分大小写）。
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, name: '' }] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, name: 'x'.repeat(65) }] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, name: '第一\n层' }] }, 'geo-layer-invalid')
  expectCode(
    {
      ...validDocument(),
      layers: [DEFAULT_LAYER, { id: 'ly-2', name: '默认图层', visible: true, locked: false, order: 1 }],
    },
    'geo-layer-name-duplicate',
  )
  // 大小写不同视为重名（面板里两个 Wall / WALL 无法区分）。
  expectCode(
    {
      ...validDocument(),
      layers: [
        { id: 'ly-1', name: 'Wall', visible: true, locked: false, order: 0 },
        { id: 'ly-2', name: 'WALL', visible: true, locked: false, order: 1 },
      ],
    },
    'geo-layer-name-duplicate',
  )

  // color 只接受 #RRGGBB；visible/locked 布尔；order 有限整数。
  for (const color of ['#fff', '#GGGGGG', '112233', '#11223344', 123]) {
    expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, color }] }, 'geo-layer-invalid')
  }
  assert.deepEqual(
    validateArchDocument({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, color: '#A1b2C3' }] }),
    [],
  )
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, visible: 'yes' }] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, locked: 1 }] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, order: 1.5 }] }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, order: Number.POSITIVE_INFINITY }] }, 'geo-layer-invalid')

  // parentId：引用存在且无环（含自指与 A↔B）。
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, parentId: 'ly-9' }] }, 'geo-layer-ref-missing')
  expectCode({ ...validDocument(), layers: [{ ...DEFAULT_LAYER, parentId: 'ly-1' }] }, 'geo-layer-cycle')
  expectCode(
    {
      ...validDocument(),
      layers: [
        { ...DEFAULT_LAYER, parentId: 'ly-2' },
        { id: 'ly-2', name: '墙体', visible: true, locked: false, order: 1, parentId: 'ly-1' },
      ],
    },
    'geo-layer-cycle',
  )

  // currentLayerId 必须存在且形如图层 id。
  expectCode({ ...validDocument(), currentLayerId: 'ly-9' }, 'geo-layer-ref-missing')
  expectCode({ ...validDocument(), currentLayerId: 'nope' }, 'geo-layer-invalid')
  expectCode({ ...validDocument(), currentLayerId: undefined }, 'geo-layer-invalid')

  // 每个对象必须归属存在的图层。
  expectCode(withObjects([{ kind: 'point', id: 'pt-1', point: [0, 0, 0] }]), 'geo-layer-invalid')
  expectCode(
    withObjects([{ kind: 'point', id: 'pt-1', layerId: 'ly-9', point: [0, 0, 0] }]),
    'geo-layer-ref-missing',
  )

  // 多层 + 父引用 + 颜色：合法的完整文档零错误。
  assert.deepEqual(
    validateArchDocument({
      ...validDocument(),
      layers: [
        DEFAULT_LAYER,
        {
          id: 'ly-2',
          name: '墙体',
          color: '#112233',
          visible: false,
          locked: true,
          order: 2,
          parentId: 'ly-1',
        },
      ],
      currentLayerId: 'ly-2',
      counters: { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 2 },
    }),
    [],
  )
})

test('图层查询与 ByLayer：可见/锁定/颜色覆盖、对象计数、可见包围盒', () => {
  const document: ArchDocument = {
    ...validDocument(),
    layers: [
      DEFAULT_LAYER,
      { id: 'ly-2', name: '墙体', color: '#112233', visible: false, locked: true, order: 1 },
    ],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [100, 0, 0], style: { visible: false } },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [3, 0, 0], style: { locked: true, color: '#ff8800' } },
    ],
    counters: { point: 4, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 2 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  assert.equal(findLayer(document, 'ly-2')?.name, '墙体')
  assert.equal(findLayer(document, 'ly-9'), undefined)

  const p1 = findGeoObject(document, 'pt-1')
  const p2 = findGeoObject(document, 'pt-2')
  const p3 = findGeoObject(document, 'pt-3')
  const p4 = findGeoObject(document, 'pt-4')
  assert.ok(p1 && p2 && p3 && p4)
  assert.equal(objectLayer(document, p1)?.id, 'ly-1')
  assert.equal(objectLayer(document, p2)?.name, '墙体')

  // 无覆盖：跟随图层。
  assert.deepEqual(effectiveGeoStyle(document, p1), { visible: true, locked: false })
  assert.deepEqual(effectiveGeoStyle(document, p2), {
    visible: false,
    locked: true,
    color: '#112233',
  })
  // 图层可见时对象可单独隐藏；对象加锁不需要图层锁定。
  assert.deepEqual(effectiveGeoStyle(document, p3), { visible: false, locked: false })
  assert.deepEqual(effectiveGeoStyle(document, p4), {
    visible: true,
    locked: true,
    color: '#ff8800',
  })
  assert.equal(isObjectVisible(document, p2), false)
  assert.equal(isObjectLocked(document, p4), true)
  assert.equal(layerObjectCount(document, 'ly-1'), 3)
  assert.equal(layerObjectCount(document, 'ly-2'), 1)
  assert.equal(layerObjectCount(document, 'ly-9'), 0)

  // documentBounds 保持“全部对象”的旧语义；visibleDocumentBounds 排掉图层隐藏 + 对象隐藏。
  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [100, 0, 0] })
  assert.deepEqual(visibleDocumentBounds(document), { min: [0, 0, 0], max: [3, 0, 0] })
  assert.equal(visibleDocumentBounds(emptyArchDocument()), undefined)
})

test('v2 → v3 迁移：点+曲线解析成坐标，点对象保留', () => {
  const v2: unknown = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [DEFAULT_LAYER],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [3, 4, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: ['pt-1', 'pt-2', 'pt-3'],
        closed: false,
      },
      { kind: 'circle', id: 'cv-3', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
    ],
    counters: { point: 3, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  // 直接校验 v2 仍是版本错误（迁移只发生在 parseArchDocument）。
  assert.ok(
    validateArchDocument(v2).some((issue) => issue.code === 'geo-version-unsupported'),
  )

  const parsed = parseArchDocument(v2)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const document = parsed.document
  assert.equal(document.version, 3)
  const line = document.objects.find((object) => object.id === 'cv-1')
  assert.ok(line?.kind === 'line')
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [3, 4, 0])
  const polyline = document.objects.find((object) => object.id === 'cv-2')
  assert.ok(polyline?.kind === 'polyline')
  assert.deepEqual(polyline.points, [[0, 0, 0], [3, 4, 0], [1, 0, 0]])
  const circle = document.objects.find((object) => object.id === 'cv-3')
  assert.ok(circle?.kind === 'circle')
  assert.deepEqual(circle.center, [0, 0, 0])
  // 点对象保留（可能被曲面/注释引用，也不能破坏 undo/外部引用）。
  assert.deepEqual(
    document.objects.filter((object) => object.kind === 'point').map((object) => object.id),
    ['pt-1', 'pt-2', 'pt-3'],
  )
  // 迁移结果可直接保存为 v3。
  const written: unknown = JSON.parse(serializeArchDocument(document))
  assert.equal((written as { version: unknown }).version, 3)

  // 缺失点 → 迁移失败，错误码可读；不会静默丢几何。
  const missing = parseArchDocument({
    ...(v2 as Record<string, unknown>),
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-9' },
    ],
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    const issue = missing.issues.find((candidate) => candidate.code === 'geo-migrate-missing-point')
    assert.ok(issue, `期望 geo-migrate-missing-point，实际：${missing.issues.map((i) => i.code).join(', ')}`)
    assert.ok(issue.message.includes('pt-9'))
    assert.equal(issue.objectId, 'cv-1')
  }

  // 引用的是非 point（例如曲线 id）同样迁移失败。
  const wrongKind = parseArchDocument({
    ...(v2 as Record<string, unknown>),
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'circle', id: 'cv-2', layerId: 'ly-1', center: 'cv-1', normal: [0, 0, 1], radius: 1 },
    ],
  })
  assert.equal(wrongKind.ok, false)
  if (!wrongKind.ok) {
    assert.ok(wrongKind.issues.some((issue) => issue.code === 'geo-migrate-missing-point'))
  }
})

test('v1 → v3 迁移：默认图层、对象归属、曲线坐标化；写出只写 v3', () => {
  const v1: unknown = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
    ],
    counters: { point: 2, curve: 1, surface: 0 },
  }
  const parsed = parseArchDocument(v1)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const document = parsed.document
  assert.equal(document.version, 3)
  assert.deepEqual(document.layers, [DEFAULT_LAYER])
  assert.equal(document.currentLayerId, 'ly-1')
  // 保留原 point/curve/surface 计数，补 layer 与 mesh 计数器（P176 扩展）。
  assert.deepEqual(document.counters, { point: 2, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1 })
  assert.equal(document.objects.length, 3)
  assert.ok(document.objects.every((object) => object.layerId === 'ly-1'))
  // v1 曲线也迁移成坐标；点对象保留。
  const migratedLine = document.objects.find((object) => object.id === 'cv-1')
  assert.ok(migratedLine?.kind === 'line')
  assert.deepEqual(migratedLine.start, [0, 0, 0])
  assert.deepEqual(migratedLine.end, [3, 4, 0])
  assert.ok(document.objects.some((object) => object.kind === 'point'))

  // 写出（保存）永远是 v3：v1 的 version 1 不会回到磁盘。
  const written: unknown = JSON.parse(serializeArchDocument(document))
  assert.equal((written as { version: unknown }).version, 3)
  assert.deepEqual((written as { layers: unknown }).layers, [DEFAULT_LAYER])

  // 迁移后的文档能继续用：新对象进默认层，id 接着编。
  const storeReady = document.objects.map((object) => object.id)
  assert.deepEqual(storeReady, ['pt-1', 'pt-2', 'cv-1'])

  // 1/2 以外的版本直接拒绝，而不是误当 v2。
  const unsupported = parseArchDocument({ ...(v1 as Record<string, unknown>), version: 4 })
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) {
    assert.ok(unsupported.issues.some((issue) => issue.code === 'geo-version-unsupported'))
  }
  // v1 里本来就坏的几何在迁移后仍被发现（迁移只补结构，不静默修复）。
  const broken = parseArchDocument({
    ...(v1 as Record<string, unknown>),
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-1' },
    ],
  })
  assert.equal(broken.ok, false)
  if (!broken.ok) {
    assert.ok(broken.issues.some((issue) => issue.code === 'geo-line-degenerate'))
  }
})

/**
 * 曲面族夹具：11 个点 + 5 种生成曲面 + 1 个平面面。
 *
 * 坐标都是整数：包围盒 [0,0,0]–[3,2,3]、四角与截面坐标都能心算，不靠“跑出来
 * 是什么就断言什么”。五种曲面的引用点刻意重叠（都引用 pt-1…pt-3），用来验证
 * “跨对象共享点合法、同一对象内重复才报错”。
 */
function surfaceDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 3,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 2, 0] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [0, 2, 0] },
      { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [0, 0, 3] },
      { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [2, 0, 3] },
      { kind: 'point', id: 'pt-7', layerId: 'ly-1', point: [2, 2, 3] },
      { kind: 'point', id: 'pt-8', layerId: 'ly-1', point: [0, 2, 3] },
      { kind: 'point', id: 'pt-9', layerId: 'ly-1', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-10', layerId: 'ly-1', point: [3, 0, 1] },
      { kind: 'point', id: 'pt-11', layerId: 'ly-1', point: [3, 0, 2] },
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        vector: [0, 0, 3],
      },
      {
        kind: 'revolve-surface',
        id: 'sf-2',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 2],
        angle: Math.PI,
      },
      {
        kind: 'loft-surface',
        id: 'sf-3',
        layerId: 'ly-1',
        sections: [
          ['pt-1', 'pt-2', 'pt-3'],
          ['pt-5', 'pt-6', 'pt-7'],
        ],
      },
      {
        kind: 'sweep-surface',
        id: 'sf-4',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        path: ['pt-9', 'pt-10', 'pt-11'],
      },
      {
        kind: 'patch-surface',
        id: 'sf-5',
        layerId: 'ly-1',
        boundaries: [
          ['pt-1', 'pt-2'],
          ['pt-3', 'pt-4'],
          ['pt-5', 'pt-6'],
          ['pt-7', 'pt-8'],
        ],
      },
      {
        kind: 'planar-surface',
        id: 'sf-6',
        layerId: 'ly-1',
        origin: 'pt-1',
        u: 'pt-2',
        v: 'pt-4',
      },
    ],
    counters: { point: 11, curve: 0, surface: 6, mesh: 0, annotation: 0, layer: 1 },
  }
}

test('曲面族：合法文档零错误、统计、引用、控制点与内核 spec 映射', () => {
  const document = surfaceDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), {
    points: 11,
    curves: 0,
    surfaces: 6,
    meshes: 0,
    annotations: 0,
    objects: 17,
    layers: 1,
  })

  // isSurfaceKind 覆盖全部曲面 kind，且不把点/曲线误判成曲面。
  for (const kind of [
    'planar-surface',
    'extrude-surface',
    'revolve-surface',
    'loft-surface',
    'sweep-surface',
    'patch-surface',
  ] as const) {
    assert.equal(isSurfaceKind(kind), true)
  }
  assert.equal(isSurfaceKind('point'), false)
  assert.equal(isSurfaceKind('spline'), false)

  const extrude = findGeoObject(document, 'sf-1')
  const revolve = findGeoObject(document, 'sf-2')
  const loft = findGeoObject(document, 'sf-3')
  const sweep = findGeoObject(document, 'sf-4')
  const patch = findGeoObject(document, 'sf-5')
  const planar = findGeoObject(document, 'sf-6')
  assert.ok(extrude && revolve && loft && sweep && patch && planar)

  // 引用顺序必须与定义一致：扫掠同时包含轮廓与路径，放样/patch 按占平后的顺序。
  assert.deepEqual(refsOf(extrude), ['pt-1', 'pt-2', 'pt-3', 'pt-4'])
  assert.deepEqual(refsOf(revolve), ['pt-1', 'pt-2', 'pt-3'])
  assert.deepEqual(refsOf(loft), ['pt-1', 'pt-2', 'pt-3', 'pt-5', 'pt-6', 'pt-7'])
  assert.deepEqual(refsOf(sweep), ['pt-1', 'pt-2', 'pt-3', 'pt-9', 'pt-10', 'pt-11'])
  assert.deepEqual(refsOf(patch), [
    'pt-1',
    'pt-2',
    'pt-3',
    'pt-4',
    'pt-5',
    'pt-6',
    'pt-7',
    'pt-8',
  ])
  assert.deepEqual(refsOf(planar), ['pt-1', 'pt-2', 'pt-4'])
  // 同一个点可以被多个曲面引用（跨对象共享合法）。
  assert.deepEqual(
    referrersOf(document, 'pt-1').map((object) => object.id),
    ['sf-1', 'sf-2', 'sf-3', 'sf-4', 'sf-5', 'sf-6'],
  )

  // 曲面的控制点：平面面给四角，单轮廓给 profile，多段给二维数组。
  assert.deepEqual(surfaceProfilePoints(document, extrude), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  assert.deepEqual(surfaceProfilePoints(document, loft), [
    [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
    [
      [0, 0, 3],
      [2, 0, 3],
      [2, 2, 3],
    ],
  ])
  assert.deepEqual(surfaceProfilePoints(document, patch), [
    [
      [0, 0, 0],
      [2, 0, 0],
    ],
    [
      [2, 2, 0],
      [0, 2, 0],
    ],
    [
      [0, 0, 3],
      [2, 0, 3],
    ],
    [
      [2, 2, 3],
      [0, 2, 3],
    ],
  ])
  // 扫掠只回轮廓，路径点是生成参数、不是轮廓。
  assert.deepEqual(surfaceProfilePoints(document, sweep), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
  ])
  assert.deepEqual(surfaceProfilePoints(document, planar), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  // 非曲面对象没有“曲面控制点”。
  const point = findGeoObject(document, 'pt-1')
  assert.ok(point)
  assert.equal(surfaceProfilePoints(document, point), undefined)
  assert.equal(resolveSurfaceGeometry(document, point), undefined)

  // 与内核 GeoSurfaceSpec 结构相同的纯对象（kind 用内核口径 planar/extrude/…）。
  assert.deepEqual(resolveSurfaceGeometry(document, extrude), {
    kind: 'extrude',
    profile: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
    vector: [0, 0, 3],
  })
  assert.deepEqual(resolveSurfaceGeometry(document, revolve), {
    kind: 'revolve',
    profile: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 2],
    angle: Math.PI,
  })
  assert.deepEqual(resolveSurfaceGeometry(document, loft), {
    kind: 'loft',
    sections: [
      [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
      ],
      [
        [0, 0, 3],
        [2, 0, 3],
        [2, 2, 3],
      ],
    ],
  })
  assert.deepEqual(resolveSurfaceGeometry(document, sweep), {
    kind: 'sweep',
    profile: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
    path: [
      [3, 0, 0],
      [3, 0, 1],
      [3, 0, 2],
    ],
  })
  assert.deepEqual(resolveSurfaceGeometry(document, planar), {
    kind: 'planar',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
  })

  // 曲面纳入包围盒的是引用点（不含拉伸终点等生成几何）：夹具所有点都在 [3,2,3] 内。
  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [3, 2, 3] })
  assert.deepEqual(visibleDocumentBounds(document), { min: [0, 0, 0], max: [3, 2, 3] })
})

test('曲面克隆/序列化：嵌套引用表与向量都深拷贝', () => {
  const document = surfaceDocument()
  const cloned = cloneArchDocument(document)
  assert.deepEqual(cloned, document)

  const clonedLoft = cloned.objects.find((object) => object.id === 'sf-3')
  const originalLoft = document.objects.find((object) => object.id === 'sf-3')
  assert.ok(clonedLoft?.kind === 'loft-surface' && originalLoft?.kind === 'loft-surface')
  // 外层与每个截面都必须新建：只 spread 外层会让撤销快照与当前文档共享内层数组。
  assert.notEqual(clonedLoft.sections, originalLoft.sections)
  assert.notEqual(clonedLoft.sections[0], originalLoft.sections[0])

  const clonedPatch = cloned.objects.find((object) => object.id === 'sf-5')
  const originalPatch = document.objects.find((object) => object.id === 'sf-5')
  assert.ok(clonedPatch?.kind === 'patch-surface' && originalPatch?.kind === 'patch-surface')
  assert.notEqual(clonedPatch.boundaries, originalPatch.boundaries)
  assert.notEqual(clonedPatch.boundaries[1], originalPatch.boundaries[1])

  const clonedExtrude = cloned.objects.find((object) => object.id === 'sf-1')
  const originalExtrude = document.objects.find((object) => object.id === 'sf-1')
  assert.ok(
    clonedExtrude?.kind === 'extrude-surface' && originalExtrude?.kind === 'extrude-surface',
  )
  assert.notEqual(clonedExtrude.vector, originalExtrude.vector)
  assert.notEqual(clonedExtrude.profile, originalExtrude.profile)

  // JSON 往返（保存/打开的路径）字段不丢、嵌套数组保持数组。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, document)
  const parsedLoft = parsed.document.objects.find((object) => object.id === 'sf-3')
  assert.ok(parsedLoft?.kind === 'loft-surface')
  assert.deepEqual(parsedLoft.sections[1], ['pt-5', 'pt-6', 'pt-7'])
})

test('曲面校验：引用缺失/非 point、点数不足、对象内点重复', () => {
  const points = [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
    { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 1, 0] },
    { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [0, 1, 0] },
    { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [0, 0, 1] },
    { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [1, 0, 1] },
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
  ]

  // 引用缺失与非 point 复用 geo-ref-*，错误码不新增一套“曲面专用引用码”。
  expectCode(
    docOf([
      ...points,
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-9'],
        vector: [0, 0, 1],
      },
    ]),
    'geo-ref-missing',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'cv-1'],
        vector: [0, 0, 1],
      },
    ]),
    'geo-ref-kind-invalid',
  )

  // 轮廓不足/重复（含扫掠路径、放样截面、patch 边界）。
  expectCode(
    docOf([
      ...points,
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: ['pt-1', 'pt-2'], vector: [0, 0, 1] },
    ]),
    'geo-extrude-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-1'],
        vector: [0, 0, 1],
      },
    ]),
    'geo-extrude-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'loft-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        sections: [['pt-1', 'pt-2', 'pt-3']],
      },
    ]),
    'geo-loft-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'loft-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        sections: [
          ['pt-1', 'pt-2', 'pt-3'],
          ['pt-4', 'pt-5'],
        ],
      },
    ]),
    'geo-loft-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'loft-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        sections: [
          ['pt-1', 'pt-2', 'pt-3'],
          ['pt-1', 'pt-5', 'pt-6'],
        ],
      },
    ]),
    'geo-loft-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'sweep-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        path: ['pt-4'],
      },
    ]),
    'geo-sweep-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'sweep-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        path: ['pt-4', 'pt-4'],
      },
    ]),
    'geo-sweep-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'patch-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        boundaries: [
          ['pt-1', 'pt-2'],
          ['pt-3', 'pt-4'],
          ['pt-5', 'pt-6'],
        ],
      },
    ]),
    'geo-patch-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'patch-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        boundaries: [
          ['pt-1'],
          ['pt-2', 'pt-3'],
          ['pt-4', 'pt-5'],
          ['pt-5', 'pt-6'],
        ],
      },
    ]),
    'geo-patch-surface-invalid',
  )
  expectCode(
    docOf([
      ...points,
      {
        kind: 'patch-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        boundaries: [
          ['pt-1', 'pt-2'],
          ['pt-2', 'pt-3'],
          ['pt-4', 'pt-5'],
          ['pt-5', 'pt-6'],
        ],
      },
    ]),
    'geo-patch-surface-invalid',
  )

  // 扫掠的轮廓与路径用两套去重集合：同一个点既在轮廓又在路径是允许的（各有语义）。
  assert.deepEqual(
    validateArchDocument(
      docOf([
        ...points,
        {
          kind: 'sweep-surface',
          id: 'sf-1',
          layerId: 'ly-1',
          profile: ['pt-1', 'pt-2', 'pt-3'],
          path: ['pt-1', 'pt-4'],
        },
      ]),
    ),
    [],
  )
})

test('曲面校验：向量/轴/角度/结构约束；畸形输入不抛异常', () => {
  const points = [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
    { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 1, 0] },
    { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [0, 0, 1] },
    { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [1, 0, 1] },
    { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [1, 1, 1] },
  ]
  const profile = ['pt-1', 'pt-2', 'pt-3']

  function extrude(body: Record<string, unknown>): unknown {
    return docOf([
      ...points,
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile, ...body },
    ])
  }
  function revolve(body: Record<string, unknown>): unknown {
    return docOf([
      ...points,
      {
        kind: 'revolve-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile,
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 1],
        angle: Math.PI,
        ...body,
      },
    ])
  }

  // 拉伸向量：零向量、NaN、长度不大于容差都拒。
  for (const vector of [[0, 0, 0], [0, 0, Number.NaN], [1e-7, 0, 0], [1e-6, 0, 0]]) {
    expectCode(extrude({ vector }), 'geo-extrude-surface-invalid')
  }
  expectCode(extrude({ vector: 'up' }), 'geo-extrude-surface-invalid')
  // 恰好大于容差可以（1e-6 容差 → 2e-6 有效）。
  assert.deepEqual(validateArchDocument(extrude({ vector: [2e-6, 0, 0] })), [])
  assert.deepEqual(validateArchDocument(extrude({ vector: [0, 3, 0] })), [])

  // 旋转轴方向/原点与角度。
  expectCode(revolve({ axisDirection: [0, 0, 0] }), 'geo-revolve-surface-invalid')
  expectCode(revolve({ axisDirection: [Number.POSITIVE_INFINITY, 0, 0] }), 'geo-revolve-surface-invalid')
  expectCode(revolve({ axisOrigin: [0, 0] }), 'geo-revolve-surface-invalid')
  for (const angle of [0, -1, Math.PI * 2 + 1e-9, Number.NaN, Number.POSITIVE_INFINITY]) {
    expectCode(revolve({ angle }), 'geo-revolve-surface-invalid')
  }
  expectCode(revolve({ angle: '1' }), 'geo-revolve-surface-invalid')
  // 整圈 2π 合法；极小但大于 0 的角度也合法（是否可建模交给内核）。
  assert.deepEqual(validateArchDocument(revolve({ angle: Math.PI * 2 })), [])
  assert.deepEqual(validateArchDocument(revolve({ angle: 1e-9 })), [])

  // 结构字段不是数组时只报问题、不抛 TypeError。
  const malformed: unknown[] = [
    docOf([
      ...points,
      { kind: 'loft-surface', id: 'sf-1', layerId: 'ly-1', sections: null },
    ]),
    docOf([
      ...points,
      { kind: 'patch-surface', id: 'sf-1', layerId: 'ly-1', boundaries: [null, 1, [], {}] },
    ]),
    docOf([
      ...points,
      { kind: 'sweep-surface', id: 'sf-1', layerId: 'ly-1', profile: {}, path: null },
    ]),
    docOf([
      ...points,
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: null, vector: null },
    ]),
    docOf([
      ...points,
      {
        kind: 'loft-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        sections: [['pt-1', 'pt-2', 'pt-3'], 'pt-4'],
      },
    ]),
  ]
  for (const value of malformed) {
    assert.doesNotThrow(() => validateArchDocument(value))
    assert.ok(validateArchDocument(value).length > 0)
  }
})

/**
 * 修剪/偏移链夹具：`offset(trim(circle))`。
 *
 * - cv-1：圆心 (0,0,0)、半径 2 的圆，法向 +Z（v3：圆心自带坐标）；
 * - cv-2：取圆的上半段 [0,0.5]（采样从 +X 轴按法向逆时针，故是 y ≥ 0 的半圆）；
 * - cv-3：在 cv-2 基础上离心偏移 0.5（半径变 2.5）。
 *
 * `center` 可换，用来验证“改 base 圆心坐标后链上的 base 坐标跟随”。
 */
function chainDocument(center: Vec3 = [0, 0, 0]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 3,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: center },
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center, normal: [0, 0, 1], radius: 2 },
      {
        kind: 'trimmed-curve',
        id: 'cv-2',
        layerId: 'ly-1',
        source: 'cv-1',
        start: 0,
        end: 0.5,
      },
      { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.5 },
    ],
    counters: { point: 1, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
}

test('修剪/偏移曲线：合法链零错误、source 白名单、自引用/环与参数校验', () => {
  const document = chainDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), {
    points: 1,
    curves: 3,
    surfaces: 0,
    meshes: 0,
    annotations: 0,
    objects: 4,
    layers: 1,
  })

  const pointsOf = [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
  ]

  // line/polyline 不是可内核化曲线：错误信息必须点明“内核没有精确直线/折线曲线”。
  const lineSource = validateArchDocument(
    withObjects([
      ...pointsOf,
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
      { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0, end: 0.5 },
    ]),
  )
  assert.ok(
    lineSource.some(
      (issue) => issue.code === 'geo-trimmed-curve-invalid' && issue.message.includes('内核没有精确直线曲线'),
    ),
    `期望可操作的 line source 错误，实际：${lineSource.map((issue) => issue.message).join(' | ')}`,
  )
  const polylineSource = validateArchDocument(
    withObjects([
      ...pointsOf,
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0]],
        closed: false,
      },
      { kind: 'offset-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', distance: 0.5 },
    ]),
  )
  assert.ok(
    polylineSource.some(
      (issue) => issue.code === 'geo-offset-curve-invalid' && issue.message.includes('折线'),
    ),
  )

  // 样条可以 trim，但 offset 内核不支持：文档层提前拒绝，避免“能保存、一调内核就失败”。
  const splineOffset = validateArchDocument(
    withObjects([
      ...pointsOf,
      {
        kind: 'spline',
        id: 'cv-1',
        layerId: 'ly-1',
        fitPoints: [[0, 0, 0], [1, 0, 0]],
        closed: false,
      },
      { kind: 'offset-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', distance: 0.5 },
    ]),
  )
  assert.ok(
    splineOffset.some(
      (issue) => issue.code === 'geo-offset-curve-invalid' && issue.message.includes('样条'),
    ),
    `期望样条 offset 被拒，实际：${splineOffset.map((issue) => issue.message).join(' | ')}`,
  )

  // 引用缺失复用 geo-ref-missing。
  expectCode(
    withObjects([
      { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-9', start: 0, end: 0.5 },
    ]),
    'geo-ref-missing',
  )

  // 自引用与两步环都由本层拦掉，而不是让查询/内核死循环。
  const selfReference = validateArchDocument(
    withObjects([
      { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-1', start: 0, end: 0.5 },
    ]),
  )
  assert.ok(
    selfReference.some(
      (issue) => issue.code === 'geo-trimmed-curve-invalid' && issue.message.includes('自引用'),
    ),
  )
  const cycle = validateArchDocument(
    withObjects([
      { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-2', start: 0, end: 0.5 },
      { kind: 'offset-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', distance: 0.5 },
    ]),
  )
  assert.ok(
    cycle.some(
      (issue) =>
        issue.message.includes('成环') &&
        (issue.code === 'geo-trimmed-curve-invalid' || issue.code === 'geo-offset-curve-invalid'),
    ),
    `期望来源链成环错误，实际：${cycle.map((issue) => issue.message).join(' | ')}`,
  )
  // 环只报一次，不会每个节点各报一条。
  assert.equal(cycle.filter((issue) => issue.message.includes('成环')).length, 1)

  // 归一化区间：start < end 且都落在 [0,1]。
  for (const range of [
    { start: 0.8, end: 0.2 },
    { start: 0.5, end: 0.5 },
    { start: -0.1, end: 0.5 },
    { start: 0, end: 1.2 },
    { start: Number.NaN, end: 0.5 },
    { start: 0, end: Number.POSITIVE_INFINITY },
  ]) {
    expectCode(
      withObjects([
        { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-1', ...range },
      ]),
      'geo-trimmed-curve-invalid',
    )
  }

  // 偏移距离：有限且非零。
  for (const distance of [0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    expectCode(
      withObjects([
        { kind: 'offset-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-1', distance },
      ]),
      'geo-offset-curve-invalid',
    )
  }

  // 畸形输入（缺字段/null）只报问题、不抛异常。
  const malformed: unknown[] = [
    withObjects([{ kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1' }]),
    withObjects([{ kind: 'offset-curve', id: 'cv-1', layerId: 'ly-1' }]),
    withObjects([{ kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: null }]),
  ]
  for (const value of malformed) {
    assert.doesNotThrow(() => validateArchDocument(value))
    assert.ok(validateArchDocument(value).length > 0)
  }
})

test('曲线链 spec：base 坐标 + 从内到外的 trim/offset，引用跟随', () => {
  const document = chainDocument()
  const resolution = resolveCurveChain(document, 'cv-3')
  assert.deepEqual(resolution, {
    ok: true,
    steps: [
      {
        type: 'base',
        spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 },
      },
      { type: 'trim', start: 0, end: 0.5 },
      { type: 'offset', distance: 0.5 },
    ],
  })

  // base 对象本身也能解：只有一步 base，UI 可直接 createGeoCurve。
  const baseOnly = resolveCurveChain(document, 'cv-1')
  assert.deepEqual(baseOnly, {
    ok: true,
    steps: [
      { type: 'base', spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 } },
    ],
  })

  // 改 base 圆心坐标：链上的 base 坐标立即跟随（曲线自带坐标，不是点引用）。
  const moved = resolveCurveChain(chainDocument([3, 4, 0]), 'cv-3')
  assert.ok(moved.ok)
  const movedBase = moved.steps[0]
  assert.ok(movedBase !== undefined && movedBase.type === 'base')
  assert.deepEqual(movedBase.spec, {
    kind: 'circle',
    center: [3, 4, 0],
    normal: [0, 0, 1],
    radius: 2,
  })

  // line 作为目标/链上节点：ok:false + 可操作的中文原因（不是空数组或抛错）。
  const lineDocument = validDocument()
  const lineResult = resolveCurveChain(lineDocument, 'cv-1')
  assert.equal(lineResult.ok, false)
  if (!lineResult.ok) assert.ok(lineResult.reason.includes('内核没有精确直线/折线曲线'))

  // 缺失引用与环同样返回 ok:false。
  const missing = resolveCurveChain(
    {
      ...document,
      objects: document.objects.filter((object) => object.id !== 'cv-1'),
    },
    'cv-3',
  )
  assert.equal(missing.ok, false)
  const cyclic: ArchDocument = {
    ...document,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-3', start: 0, end: 0.5 },
      { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.5 },
    ],
  }
  const cycleResult = resolveCurveChain(cyclic, 'cv-3')
  assert.equal(cycleResult.ok, false)
  if (!cycleResult.ok) assert.ok(cycleResult.reason.includes('成环'))
})

test('修剪/偏移采样：切段/外扩的长度、包围盒与链式取景范围', () => {
  const document = chainDocument()
  const trimmed = findGeoObject(document, 'cv-2')
  assert.ok(trimmed !== undefined)

  // 半径 2 的圆取上半段 → 弧长 2π；64 段折线略短（显示近似）。
  const trimmedLength = curveLength(document, trimmed)
  assert.ok(trimmedLength !== undefined)
  assert.ok(Math.abs(trimmedLength - 2 * Math.PI) < 0.01, `trimmed 长度 ${trimmedLength}`)
  const trimmedBounds = curveBounds(document, trimmed)
  assert.ok(trimmedBounds !== undefined)
  assert.ok(Math.abs(trimmedBounds.min[1] - 0) < 0.01)
  assert.ok(Math.abs(trimmedBounds.max[1] - 2) < 0.01)
  assert.ok(Math.abs(trimmedBounds.min[0] + 2) < 0.01)
  assert.ok(Math.abs(trimmedBounds.max[0] - 2) < 0.01)

  // 再外扩 0.5 → 半径 2.5 的上半圆；链式采样把外扩部分也算进包围盒。
  const offset = findGeoObject(document, 'cv-3')
  assert.ok(offset !== undefined)
  const offsetLength = curveLength(document, offset)
  assert.ok(offsetLength !== undefined)
  assert.ok(Math.abs(offsetLength - Math.PI * 2.5) < 0.02, `offset 长度 ${offsetLength}`)
  const offsetBounds = curveBounds(document, offset)
  assert.ok(offsetBounds !== undefined)
  assert.ok(Math.abs(offsetBounds.max[1] - 2.5) < 0.01)
  assert.ok(Math.abs(offsetBounds.max[0] - 2.5) < 0.01)
  const bounds = documentBounds(document)
  assert.ok(bounds !== undefined)
  assert.ok(Math.abs(bounds.max[1] - 2.5) < 0.01, `docBounds.maxY ${bounds.max[1]}`)

  // 内缩（负距离）：半径 1.5，包围盒相应变小。
  const inwardDocument: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-3'
        ? { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: -0.5 }
        : object,
    ),
  }
  const inwardCurve = findGeoObject(inwardDocument, 'cv-3')
  assert.ok(inwardCurve !== undefined)
  const inwardBounds = curveBounds(inwardDocument, inwardCurve)
  assert.ok(inwardBounds !== undefined)
  assert.ok(Math.abs(inwardBounds.max[1] - 1.5) < 0.01, `内缩 maxY ${inwardBounds.max[1]}`)
})

test('修剪/偏移曲线克隆与序列化往返：链、参数与样式保持', () => {
  const document = chainDocument()
  const styled: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-3' ? { ...object, style: { color: '#112233' } } : object,
    ),
  }
  assert.deepEqual(cloneArchDocument(styled), styled)

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(styled)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, styled)
  const resolution = resolveCurveChain(parsed.document, 'cv-3')
  assert.equal(resolution.ok, true)

  // 深拷贝：改克隆体上的 start 不影响原文档。
  const clone = cloneArchDocument(styled)
  const clonedTrim = findGeoObject(clone, 'cv-2')
  assert.ok(clonedTrim !== undefined && clonedTrim.kind === 'trimmed-curve')
  clonedTrim.start = 0.25
  const originalTrim = findGeoObject(styled, 'cv-2')
  assert.ok(originalTrim !== undefined && originalTrim.kind === 'trimmed-curve')
  assert.equal(originalTrim.start, 0)
})

test('v2 → v3 迁移：圆/弧/椭圆/样条的点引用都解析成坐标', () => {
  const v2: unknown = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [DEFAULT_LAYER],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [0, 1, 0] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [-1, 0, 0] },
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
      { kind: 'arc', id: 'cv-2', layerId: 'ly-1', start: 'pt-2', through: 'pt-3', end: 'pt-4' },
      {
        kind: 'ellipse',
        id: 'cv-3',
        layerId: 'ly-1',
        center: 'pt-1',
        normal: [0, 0, 1],
        majorRadius: 3,
        minorRadius: 1,
        rotation: 0,
      },
      {
        kind: 'spline',
        id: 'cv-4',
        layerId: 'ly-1',
        fitPoints: ['pt-2', 'pt-3'],
        closed: false,
      },
    ],
    counters: { point: 4, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
  const parsed = parseArchDocument(v2)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 3)
  const circle = parsed.document.objects.find((object) => object.id === 'cv-1')
  assert.ok(circle?.kind === 'circle')
  assert.deepEqual(circle.center, [0, 0, 0])
  const arc = parsed.document.objects.find((object) => object.id === 'cv-2')
  assert.ok(arc?.kind === 'arc')
  assert.deepEqual(arc.start, [1, 0, 0])
  assert.deepEqual(arc.through, [0, 1, 0])
  assert.deepEqual(arc.end, [-1, 0, 0])
  const ellipse = parsed.document.objects.find((object) => object.id === 'cv-3')
  assert.ok(ellipse?.kind === 'ellipse')
  assert.deepEqual(ellipse.center, [0, 0, 0])
  const spline = parsed.document.objects.find((object) => object.id === 'cv-4')
  assert.ok(spline?.kind === 'spline')
  assert.deepEqual(spline.fitPoints, [
    [1, 0, 0],
    [0, 1, 0],
  ])
})
