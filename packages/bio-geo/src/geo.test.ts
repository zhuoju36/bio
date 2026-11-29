import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcGeometry,
  arcPoints,
  circleCenter,
  cloneArchDocument,
  closedCurvePointCount,
  closedCurvePoints,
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
  resolveSurfaceChain,
  resolveSurfaceGeometry,
  sampleCurve,
  serializeArchDocument,
  splineFitPoints,
  surfaceArea,
  surfaceCorners,
  surfaceNormal,
  surfaceProfilePoints,
  surfaceSourceIds,
  validateArchDocument,
  visibleDocumentBounds,
  withCounterBumped,
  withLayerCounterBumped,
} from './index.ts'
import type { ArchDocument, GeoIssueCode, GeoObjectDef, LayerDef, Vec3 } from './index.ts'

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
    version: 4,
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
      {
        kind: 'polyline',
        id: 'cv-3',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 4, 0], [0, 4, 0]],
        closed: true,
      },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-3'] },
    ],
    counters: { point: 6, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
    version: 4,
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
    counters: { point: 7, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
    version: 4,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [null, 42, { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [Number.NaN, 0, 0] }],
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const issues = validateArchDocument(deepMalformed)
  assert.ok(issues.length >= 3)
  assert.equal(issues.filter((issue) => issue.code === 'geo-objects-invalid').length, 2)
  assert.ok(issues.some((issue) => issue.code === 'geo-point-invalid'))
})

test('文档级字段校验', () => {
  expectCode({ ...validDocument(), format: 'bio-arch2' }, 'geo-format-unsupported')
  // 校验器只认识 v4；v1/v2/v3 由 parseArchDocument 迁移（见迁移测试），直接校验要报版本。
  expectCode({ ...validDocument(), version: 1 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), version: 3 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), version: 5 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), units: 'mm' }, 'geo-units-unsupported')
  expectCode({ ...validDocument(), tolerance: 0 }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.NaN }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.POSITIVE_INFINITY }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), objects: 'x' }, 'geo-objects-invalid')
  expectCode(
    { ...validDocument(), counters: { point: -1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 } },
    'geo-counters-invalid',
  )
  expectCode({ ...validDocument(), counters: { point: 1.5, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 } }, 'geo-counters-invalid')
  expectCode(
    { ...validDocument(), counters: { point: 1, curve: 0, surface: 0, mesh: 0, layer: -1 } },
    'geo-counters-invalid',
  )
  expectCode({ format: 'bio-arch', version: 5, units: 'm', tolerance: 1e-6 }, 'geo-version-unsupported')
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

test('引用校验：曲线不再引用点；曲面引用曲线、注释仍引用点', () => {
  // v3 曲线自带坐标：即使没有任何点对象也合法，删除点不会留下悬空引用。
  assert.deepEqual(
    validateArchDocument(
      docOf([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] }]),
    ),
    [],
  )

  // v4 曲面引用曲线：缺失曲线报 geo-ref-missing，kind 不符用曲面专用码。
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-9'] },
    ]),
    'geo-ref-missing',
  )
  expectCode(
    withObjects([
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-1'] },
    ]),
    'geo-planar-surface-invalid',
  )
  // 注释仍引用点：缺失/类型不符走 geo-ref-*。
  expectCode(
    withObjects([
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
      { kind: 'text', id: 'an-1', layerId: 'ly-1', position: 'cv-1', text: 'A', height: 0.2 },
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
  // v4 平面面：边界折线共线（Newell 面积为 0）→ 退化。
  expectCode(
    withObjects([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
        closed: true,
      },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-1'] },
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
    referrersOf(document, 'cv-3').map((object) => object.id),
    ['sf-1'],
  )
  assert.deepEqual(referrersOf(document, 'pt-1'), [])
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
    version: 4,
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
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  const polyline = findGeoObject(document, 'cv-1')
  assert.ok(polyline)
  assert.equal(polylineLength(document, polyline), 4)
})

test('退化面的法向与面积', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 4,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
        closed: true,
      },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-1'] },
    ],
    counters: { point: 3, curve: 1, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const surface = findGeoObject(document, 'sf-1')
  assert.ok(surface)
  assert.equal(surfaceNormal(document, surface), undefined)
  assert.equal(surfaceArea(document, surface), 0)
  assert.equal(surfaceCorners(document, findGeoObject(document, 'pt-1') ?? surface), undefined)
})

test('id 生成与计数器', () => {
  const counters = { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 }
  assert.equal(nextGeoObjectId('point', counters), 'pt-7')
  assert.equal(nextGeoObjectId('line', counters), 'cv-3')
  assert.equal(nextGeoObjectId('polyline', counters), 'cv-3')
  assert.equal(nextGeoObjectId('planar-surface', counters), 'sf-2')
  assert.deepEqual(withCounterBumped(counters, 'point'), { point: 7, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(withCounterBumped(counters, 'polyline'), { point: 6, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(withCounterBumped(counters, 'planar-surface'), { point: 6, curve: 2, surface: 2, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.equal(nextLayerId(counters), 'ly-2')
  assert.deepEqual(withLayerCounterBumped(counters), { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 2, block: 0 })
  assert.deepEqual(counters, { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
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
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
    curves: 3,
    surfaces: 1,
    meshes: 0,
    annotations: 0,
    objects: 10,
    layers: 1,
    blocks: 0,
  })
  assert.deepEqual(documentStats(emptyArchDocument()), {
    points: 0,
    curves: 0,
    surfaces: 0,
    meshes: 0,
    annotations: 0,
    objects: 0,
    layers: 1,
    blocks: 0,
  })
  const empty = emptyArchDocument()
  assert.equal(empty.version, 4)
  assert.equal(empty.tolerance, 1e-6)
  assert.deepEqual(empty.counters, { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(empty.objects, [])
  assert.deepEqual(empty.layers, [DEFAULT_LAYER])
  assert.equal(empty.currentLayerId, 'ly-1')
})

test('曲线族：合法文档零错误、引用与统计', () => {
  const document = curveDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), { points: 7, curves: 4, surfaces: 0, meshes: 0, annotations: 0, objects: 11, layers: 1, blocks: 0 })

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
    version: 4,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 99, curve: 99, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
  const counters = { point: 3, curve: 4, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 }
  assert.equal(nextGeoObjectId('circle', counters), 'cv-5')
  assert.equal(nextGeoObjectId('arc', counters), 'cv-5')
  assert.equal(nextGeoObjectId('ellipse', counters), 'cv-5')
  assert.equal(nextGeoObjectId('spline', counters), 'cv-5')
  assert.deepEqual(withCounterBumped(counters, 'circle'), { point: 3, curve: 5, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(withCounterBumped(counters, 'spline'), { point: 3, curve: 5, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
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
      version: 4,
      layers: [{ ...DEFAULT_LAYER }],
      currentLayerId: 'ly-1',
      units: 'm',
      tolerance: 1e-6,
      objects: [
        { kind: 'arc', id: 'cv-1', layerId: 'ly-1', start: [1, 0, 0], through, end },
      ],
      counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
    version: 4,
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
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
      counters: { point: 6, curve: 2, surface: 1, mesh: 0, annotation: 0, layer: 2, block: 0 },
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
    counters: { point: 4, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 2, block: 0 },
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

test('v2 → v4 迁移：点+曲线解析成坐标，点对象保留', () => {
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
    counters: { point: 3, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  // 直接校验 v2 仍是版本错误（迁移只发生在 parseArchDocument）。
  assert.ok(
    validateArchDocument(v2).some((issue) => issue.code === 'geo-version-unsupported'),
  )

  const parsed = parseArchDocument(v2)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const document = parsed.document
  assert.equal(document.version, 4)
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
  // 迁移结果可直接保存为 v4。
  const written: unknown = JSON.parse(serializeArchDocument(document))
  assert.equal((written as { version: unknown }).version, 4)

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

test('v1 → v4 迁移：默认图层、对象归属、曲线坐标化；写出只写 v4', () => {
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
  assert.equal(document.version, 4)
  assert.deepEqual(document.layers, [DEFAULT_LAYER])
  assert.equal(document.currentLayerId, 'ly-1')
  // 保留原 point/curve/surface 计数，补 layer 与 mesh 计数器（P176 扩展）。
  assert.deepEqual(document.counters, { point: 2, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.equal(document.objects.length, 3)
  assert.ok(document.objects.every((object) => object.layerId === 'ly-1'))
  // v1 曲线也迁移成坐标；点对象保留。
  const migratedLine = document.objects.find((object) => object.id === 'cv-1')
  assert.ok(migratedLine?.kind === 'line')
  assert.deepEqual(migratedLine.start, [0, 0, 0])
  assert.deepEqual(migratedLine.end, [3, 4, 0])
  assert.ok(document.objects.some((object) => object.kind === 'point'))

  // 写出（保存）永远是 v4：v1 的 version 1 不会回到磁盘。
  const written: unknown = JSON.parse(serializeArchDocument(document))
  assert.equal((written as { version: unknown }).version, 4)
  assert.deepEqual((written as { layers: unknown }).layers, [DEFAULT_LAYER])

  // 迁移后的文档能继续用：新对象进默认层，id 接着编。
  const storeReady = document.objects.map((object) => object.id)
  assert.deepEqual(storeReady, ['pt-1', 'pt-2', 'cv-1'])

  // 1/2/3/4 以外的版本直接拒绝，而不是误当已知版本。
  const unsupported = parseArchDocument({ ...(v1 as Record<string, unknown>), version: 5 })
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
    version: 4,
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
      // v4：曲面引用曲线。闭合轮廓用 closed:true 的 polyline（首尾自动闭合），
      // 扫掠路径用开放 polyline；点对象保留给注释/旧引用，不再被曲面引用。
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-3',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-4',
        layerId: 'ly-1',
        points: [[0, 0, 3], [2, 0, 3], [2, 2, 3]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-5',
        layerId: 'ly-1',
        points: [[3, 0, 0], [3, 0, 1], [3, 0, 2]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-6',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-7',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-8',
        layerId: 'ly-1',
        points: [[2, 2, 0], [0, 2, 0]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-9',
        layerId: 'ly-1',
        points: [[0, 0, 3], [2, 0, 3]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-10',
        layerId: 'ly-1',
        points: [[2, 2, 3], [0, 2, 3]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-11',
        layerId: 'ly-1',
        points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
        closed: true,
      },
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: 'cv-1',
        vector: [0, 0, 3],
        options: { cap: true },
      },
      {
        kind: 'revolve-surface',
        id: 'sf-2',
        layerId: 'ly-1',
        profile: 'cv-2',
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 2],
        angle: Math.PI,
      },
      {
        kind: 'loft-surface',
        id: 'sf-3',
        layerId: 'ly-1',
        sections: ['cv-3', 'cv-4'],
      },
      {
        kind: 'sweep-surface',
        id: 'sf-4',
        layerId: 'ly-1',
        rail: 'cv-5',
        profile: 'cv-6',
      },
      {
        kind: 'patch-surface',
        id: 'sf-5',
        layerId: 'ly-1',
        boundaries: ['cv-7', 'cv-8', 'cv-9', 'cv-10'],
      },
      {
        kind: 'planar-surface',
        id: 'sf-6',
        layerId: 'ly-1',
        boundaries: ['cv-11'],
      },
    ],
    counters: { point: 11, curve: 11, surface: 6, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
}

test('曲面族（v4）：曲线引用、控制点、内核 spec 与来源链', () => {
  const document = surfaceDocument()
  assert.deepEqual(validateArchDocument(document), [])
  assert.deepEqual(documentStats(document), {
    points: 11,
    curves: 11,
    surfaces: 6,
    meshes: 0,
    annotations: 0,
    objects: 28,
    layers: 1,
    blocks: 0,
  })

  // isSurfaceKind 覆盖全部曲面 kind（含 v4 新增的修剪/缝合历史），不误判曲线。
  for (const kind of [
    'planar-surface',
    'extrude-surface',
    'revolve-surface',
    'loft-surface',
    'sweep-surface',
    'patch-surface',
    'trimmed-surface',
    'joined-surface',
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

  // 引用只剩曲线 id：扫掠按 {rail, profile} 定义顺序返回。
  assert.deepEqual(refsOf(extrude), ['cv-1'])
  assert.deepEqual(refsOf(revolve), ['cv-2'])
  assert.deepEqual(refsOf(loft), ['cv-3', 'cv-4'])
  assert.deepEqual(refsOf(sweep), ['cv-5', 'cv-6'])
  assert.deepEqual(refsOf(patch), ['cv-7', 'cv-8', 'cv-9', 'cv-10'])
  assert.deepEqual(refsOf(planar), ['cv-11'])
  assert.deepEqual(surfaceSourceIds(planar), ['cv-11'])
  // 同一条曲线可以只被一个曲面引用；referrersOf 沿曲线引用走。
  assert.deepEqual(referrersOf(document, 'cv-1').map((object) => object.id), ['sf-1'])

  // 闭合曲线 → 内核多边形顶点（不重复首点）。
  const profileCurve = findGeoObject(document, 'cv-1')
  assert.ok(profileCurve)
  assert.deepEqual(closedCurvePoints(document, profileCurve), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  assert.equal(closedCurvePointCount(document, profileCurve), 4)
  const railCurve = findGeoObject(document, 'cv-5')
  assert.ok(railCurve)
  assert.equal(closedCurvePoints(document, railCurve), undefined)

  // 曲面的控制点：平面面给外边界，单轮廓给 profile，多段给二维数组。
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
  // 扫掠只回轮廓，路径是生成参数、不是轮廓。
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
  // 平面面恰好 4 顶点时仍给四角（客户端按它画精确三角形）。
  assert.deepEqual(surfaceCorners(document, planar), [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  assert.deepEqual(surfaceNormal(document, planar), [0, 0, 1])
  assert.equal(surfaceArea(document, planar), 4)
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

  // 完整重建链：基础曲面一步；来源 id 由引用推导；options 原样带回。
  const chain = resolveSurfaceChain(document, 'sf-1')
  assert.equal(chain.ok, true)
  if (!chain.ok) return
  assert.deepEqual(chain.steps, [
    {
      type: 'surface',
      spec: {
        kind: 'extrude',
        profile: [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
          [0, 2, 0],
        ],
        vector: [0, 0, 3],
      },
    },
  ])
  assert.deepEqual(chain.sourceIds, ['cv-1'])
  assert.deepEqual(chain.options, { cap: true })

  // changed curve → changed spec：查询现算坐标，不缓存 B-rep。
  const changed: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.kind === 'polyline' && object.id === 'cv-1'
        ? {
            ...object,
            points: [
              [10, 0, 0],
              [12, 0, 0],
              [12, 2, 0],
              [10, 2, 0],
            ],
          }
        : object,
    ),
  }
  const changedExtrude = findGeoObject(changed, 'sf-1')
  assert.ok(changedExtrude)
  assert.deepEqual(resolveSurfaceGeometry(changed, changedExtrude), {
    kind: 'extrude',
    profile: [
      [10, 0, 0],
      [12, 0, 0],
      [12, 2, 0],
      [10, 2, 0],
    ],
    vector: [0, 0, 3],
  })
  assert.deepEqual(documentBounds(changed), { min: [0, 0, 0], max: [12, 2, 3] })

  // 曲面纳入包围盒的是依赖曲线的采样点：夹具所有曲线都在 [3,2,3] 内。
  assert.deepEqual(documentBounds(document), { min: [0, 0, 0], max: [3, 2, 3] })
  assert.deepEqual(visibleDocumentBounds(document), { min: [0, 0, 0], max: [3, 2, 3] })
})

test('曲面克隆/序列化：引用数组、向量与 options 都深拷贝', () => {
  const document = surfaceDocument()
  const cloned = cloneArchDocument(document)
  assert.deepEqual(cloned, document)

  const clonedLoft = cloned.objects.find((object) => object.id === 'sf-3')
  const originalLoft = document.objects.find((object) => object.id === 'sf-3')
  assert.ok(clonedLoft?.kind === 'loft-surface' && originalLoft?.kind === 'loft-surface')
  // 引用数组必须新建：只 spread 外层会让撤销快照与当前文档共享数组。
  assert.notEqual(clonedLoft.sections, originalLoft.sections)

  const clonedPatch = cloned.objects.find((object) => object.id === 'sf-5')
  const originalPatch = document.objects.find((object) => object.id === 'sf-5')
  assert.ok(clonedPatch?.kind === 'patch-surface' && originalPatch?.kind === 'patch-surface')
  assert.notEqual(clonedPatch.boundaries, originalPatch.boundaries)

  const clonedExtrude = cloned.objects.find((object) => object.id === 'sf-1')
  const originalExtrude = document.objects.find((object) => object.id === 'sf-1')
  assert.ok(
    clonedExtrude?.kind === 'extrude-surface' && originalExtrude?.kind === 'extrude-surface',
  )
  assert.notEqual(clonedExtrude.vector, originalExtrude.vector)
  assert.notEqual(clonedExtrude.options, originalExtrude.options)

  const clonedPlanar = cloned.objects.find((object) => object.id === 'sf-6')
  const originalPlanar = document.objects.find((object) => object.id === 'sf-6')
  assert.ok(clonedPlanar?.kind === 'planar-surface' && originalPlanar?.kind === 'planar-surface')
  assert.notEqual(clonedPlanar.boundaries, originalPlanar.boundaries)

  // JSON 往返（保存/打开的路径）字段不丢、引用保持字符串。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, document)
  const parsedLoft = parsed.document.objects.find((object) => object.id === 'sf-3')
  assert.ok(parsedLoft?.kind === 'loft-surface')
  assert.deepEqual(parsedLoft.sections, ['cv-3', 'cv-4'])
})

/**
 * 曲面校验的 v4 夹具：闭合折线 ×2（不同点数）、开放折线、圆、曲面。
 *
 * 曲线坐标选成整数，期望错误码只看“用途是否匹配”，几何可行性交给内核。
 */
function surfaceValidationObjects(): unknown[] {
  return [
    {
      kind: 'polyline',
      id: 'cv-1',
      layerId: 'ly-1',
      points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]],
      closed: true,
    },
    {
      kind: 'polyline',
      id: 'cv-2',
      layerId: 'ly-1',
      points: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
      closed: true,
    },
    {
      kind: 'polyline',
      id: 'cv-3',
      layerId: 'ly-1',
      points: [[0, 0, 0], [1, 0, 0]],
      closed: false,
    },
    {
      kind: 'polyline',
      id: 'cv-4',
      layerId: 'ly-1',
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
      closed: true,
    },
    { kind: 'circle', id: 'cv-5', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 1 },
    {
      kind: 'extrude-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      profile: 'cv-1',
      vector: [0, 0, 1],
    },
  ]
}

test('曲面校验（v4）：曲线引用存在性/用途、放样等点数、options 与历史引用', () => {
  const base = surfaceValidationObjects()
  assert.deepEqual(validateArchDocument(docOf(base)), [])

  // 引用缺失与 kind 不符 → 曲面专用码，信息必须点明“要闭合曲线”。
  expectCode(docOf([...base, { kind: 'extrude-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-9', vector: [0, 0, 1] }]), 'geo-ref-missing')
  const openProfile = validateArchDocument(
    docOf([...base, { kind: 'extrude-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-3', vector: [0, 0, 1] }]),
  )
  assert.ok(
    openProfile.some(
      (issue) => issue.code === 'geo-extrude-surface-invalid' && issue.message.includes('开放 polyline'),
    ),
    openProfile.map((issue) => issue.message).join(' | '),
  )
  // 直线不能当闭合轮廓。
  expectCode(
    docOf([
      { kind: 'line', id: 'cv-9', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
      { kind: 'extrude-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-9', vector: [0, 0, 1] },
    ]),
    'geo-extrude-surface-invalid',
  )
  // 圆/椭圆可以直接当闭合轮廓（不需要 closed 标志）。
  assert.deepEqual(
    validateArchDocument(
      docOf([...base, { kind: 'revolve-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-5', axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1], angle: Math.PI }]),
    ),
    [],
  )
  // 平面面边界：缺失、空数组、非闭合、共线退化。
  expectCode(docOf([{ kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: [] }]), 'geo-planar-surface-invalid')
  expectCode(
    docOf([
      { kind: 'polyline', id: 'cv-9', layerId: 'ly-1', points: [[0, 0, 0], [1, 0, 0]], closed: false },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-9'] },
    ]),
    'geo-planar-surface-invalid',
  )
  expectCode(
    docOf([
      { kind: 'polyline', id: 'cv-9', layerId: 'ly-1', points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]], closed: true },
      { kind: 'planar-surface', id: 'sf-1', layerId: 'ly-1', boundaries: ['cv-9'] },
    ]),
    'geo-surface-degenerate',
  )
  // 放样：截面 <2、重复引用、可精确点数时不等点数。
  expectCode(docOf([...base, { kind: 'loft-surface', id: 'sf-2', layerId: 'ly-1', sections: ['cv-1'] }]), 'geo-loft-surface-invalid')
  expectCode(
    docOf([...base, { kind: 'loft-surface', id: 'sf-2', layerId: 'ly-1', sections: ['cv-1', 'cv-1'] }]),
    'geo-loft-surface-invalid',
  )
  expectCode(
    docOf([...base, { kind: 'loft-surface', id: 'sf-2', layerId: 'ly-1', sections: ['cv-1', 'cv-2'] }]),
    'geo-loft-surface-invalid',
  )
  assert.deepEqual(
    validateArchDocument(docOf([...base, { kind: 'loft-surface', id: 'sf-2', layerId: 'ly-1', sections: ['cv-1', 'cv-5'] }])),
    [],
    '圆与折线混用时点数由解析器/kernel 判，文档层不误报',
  )
  // 扫掠：profile 与 rail 用途不同。
  expectCode(
    docOf([...base, { kind: 'sweep-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-3', rail: 'cv-1' }]),
    'geo-sweep-surface-invalid',
  )
  assert.deepEqual(
    validateArchDocument(docOf([...base, { kind: 'sweep-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-1', rail: 'cv-3' }])),
    [],
  )
  expectCode(
    docOf([...base, { kind: 'sweep-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-1', rail: 'sf-2' }]),
    'geo-sweep-surface-invalid',
  )
  // patch：恰好 4 条边界，边界可以是开放折线。
  expectCode(
    docOf([...base, { kind: 'patch-surface', id: 'sf-2', layerId: 'ly-1', boundaries: ['cv-3', 'cv-3', 'cv-3', 'cv-3'] }]),
    'geo-patch-surface-invalid',
  )
  assert.deepEqual(
    validateArchDocument(
      docOf([...base, { kind: 'patch-surface', id: 'sf-2', layerId: 'ly-1', boundaries: ['cv-3', 'cv-1', 'cv-2', 'cv-5'] }]),
    ),
    [],
  )
  // options：扁平标量合法；数组/嵌套/NaN 拒绝，畸形输入不抛异常。
  assert.deepEqual(
    validateArchDocument(docOf([...base, { kind: 'extrude-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 1], options: { cap: true, tolerance: 1e-3, label: 'x' } }])),
    [],
  )
  for (const options of [
    { nested: { a: 1 } },
    { list: [1, 2] },
    { nan: Number.NaN },
    ['a'],
    null,
  ]) {
    expectCode(
      docOf([...base, { kind: 'extrude-surface', id: 'sf-2', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 1], options }]),
      'geo-surface-options-invalid',
    )
  }
})

test('修剪/缝合曲面校验：来源必须是曲面、无环；畸形输入不抛异常', () => {
  const trimmed: GeoObjectDef = {
    kind: 'trimmed-surface',
    id: 'sf-2',
    layerId: 'ly-1',
    source: 'sf-1',
    cutters: ['cv-1'],
    keep: 'inside',
  }
  const joined: GeoObjectDef = {
    kind: 'joined-surface',
    id: 'sf-3',
    layerId: 'ly-1',
    sources: ['sf-1', 'sf-2'],
  }
  const objects = [...surfaceValidationObjects(), trimmed, joined]
  assert.deepEqual(validateArchDocument(docOf(objects)), [])
  assert.deepEqual(refsOf(trimmed), ['sf-1', 'cv-1'])
  assert.deepEqual(refsOf(joined), ['sf-1', 'sf-2'])

  // 来源不是曲面。
  expectCode(
    docOf([
      ...surfaceValidationObjects(),
      { kind: 'trimmed-surface', id: 'sf-2', layerId: 'ly-1', source: 'cv-1', cutters: ['cv-1'], keep: 'inside' },
    ]),
    'geo-trimmed-surface-invalid',
  )
  // keep 非枚举。
  expectCode(
    docOf([
      ...surfaceValidationObjects(),
      { kind: 'trimmed-surface', id: 'sf-2', layerId: 'ly-1', source: 'sf-1', cutters: ['cv-1'], keep: 'middle' },
    ]),
    'geo-trimmed-surface-invalid',
  )
  // 自引用与成环（trimmed → trimmed），只报一次可读环。
  expectCode(
    docOf([
      ...surfaceValidationObjects(),
      { kind: 'trimmed-surface', id: 'sf-2', layerId: 'ly-1', source: 'sf-2', cutters: ['cv-1'], keep: 'inside' },
    ]),
    'geo-trimmed-surface-invalid',
  )
  const cycle = validateArchDocument(
    docOf([
      ...surfaceValidationObjects(),
      { kind: 'trimmed-surface', id: 'sf-2', layerId: 'ly-1', source: 'sf-3', cutters: ['cv-1'], keep: 'inside' },
      { kind: 'trimmed-surface', id: 'sf-3', layerId: 'ly-1', source: 'sf-2', cutters: ['cv-1'], keep: 'inside' },
    ]),
  )
  assert.ok(
    cycle.some((issue) => issue.code === 'geo-trimmed-surface-invalid' && issue.message.includes('成环')),
    cycle.map((issue) => issue.message).join(' | '),
  )
  // 缝合：不足 2 个、重复来源、自引用。
  expectCode(docOf([...surfaceValidationObjects(), { kind: 'joined-surface', id: 'sf-2', layerId: 'ly-1', sources: ['sf-1'] }]), 'geo-joined-surface-invalid')
  expectCode(docOf([...surfaceValidationObjects(), { kind: 'joined-surface', id: 'sf-2', layerId: 'ly-1', sources: ['sf-1', 'sf-1'] }]), 'geo-joined-surface-invalid')
  expectCode(docOf([...surfaceValidationObjects(), { kind: 'joined-surface', id: 'sf-2', layerId: 'ly-1', sources: ['sf-1', 'sf-2'] }]), 'geo-joined-surface-invalid')
  // 畸形输入不抛类型错误。
  for (const bad of [
    { kind: 'trimmed-surface', id: 'sf-2', layerId: 'ly-1', source: null, cutters: 'cv-1', keep: 1 },
    { kind: 'joined-surface', id: 'sf-2', layerId: 'ly-1', sources: [null, 1] },
  ]) {
    assert.doesNotThrow(() => validateArchDocument(docOf([...surfaceValidationObjects(), bad])))
    assert.ok(validateArchDocument(docOf([...surfaceValidationObjects(), bad])).length > 0)
  }
})

test('修剪/缝合曲面：resolveSurfaceChain 给出可从内到外重放的来源链', () => {
  const document: ArchDocument = {
    ...surfaceDocument(),
    objects: [
      ...surfaceDocument().objects,
      {
        kind: 'trimmed-surface',
        id: 'sf-7',
        layerId: 'ly-1',
        source: 'sf-1',
        cutters: ['cv-11'],
        keep: 'outside',
      },
      {
        kind: 'joined-surface',
        id: 'sf-8',
        layerId: 'ly-1',
        sources: ['sf-1', 'sf-2'],
      },
    ],
    counters: { point: 11, curve: 11, surface: 8, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  assert.deepEqual(validateArchDocument(document), [])

  const trimmedChain = resolveSurfaceChain(document, 'sf-7')
  assert.equal(trimmedChain.ok, true)
  if (!trimmedChain.ok) return
  assert.deepEqual(trimmedChain.sourceIds, ['sf-1', 'cv-11'])
  assert.equal(trimmedChain.steps.length, 2)
  assert.equal(trimmedChain.steps[0]?.type, 'surface')
  const trimStep = trimmedChain.steps[1]
  assert.ok(trimStep?.type === 'trim')
  assert.equal(trimStep.keep, 'outside')
  assert.equal(trimStep.cutters.length, 1)
  assert.equal(trimStep.cutters[0]?.objectId, 'cv-11')
  assert.equal(trimStep.cutters[0]?.points.length, 4)
  // 闭合 polyline 没有精确内核曲线，steps 省略；可内核化曲线（圆等）才给链。
  assert.equal(trimStep.cutters[0]?.steps, undefined)

  const joinedChain = resolveSurfaceChain(document, 'sf-8')
  assert.equal(joinedChain.ok, true)
  if (!joinedChain.ok) return
  assert.equal(joinedChain.steps.filter((step) => step.type === 'surface').length, 2)
  assert.equal(joinedChain.steps[joinedChain.steps.length - 1]?.type, 'sew')
  assert.deepEqual(joinedChain.sourceIds, ['sf-1', 'sf-2'])

  // 来源缺失 / 轮廓不可解析：返回可读 reason，不抛异常。
  const broken: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-1' ? { ...object, closed: false } : object,
    ),
  }
  const brokenChain = resolveSurfaceChain(broken, 'sf-1')
  assert.equal(brokenChain.ok, false)
  if (brokenChain.ok) return
  assert.match(brokenChain.reason, /cv-1|cv-1 是 polyline|闭合轮廓/)
})

test('v3 → v4 迁移：曲面点数组转曲线对象，保留点、增加 curve 计数、spec 等价', () => {
  const v3: unknown = {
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
      { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-7', layerId: 'ly-1', point: [3, 0, 1] },
      {
        kind: 'planar-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        origin: 'pt-1',
        u: 'pt-2',
        v: 'pt-4',
      },
      {
        kind: 'extrude-surface',
        id: 'sf-2',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        vector: [0, 0, 3],
      },
      {
        kind: 'loft-surface',
        id: 'sf-3',
        layerId: 'ly-1',
        sections: [
          ['pt-1', 'pt-2', 'pt-3'],
          ['pt-4', 'pt-5', 'pt-6'],
        ],
      },
      {
        kind: 'sweep-surface',
        id: 'sf-4',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        path: ['pt-6', 'pt-7'],
      },
      {
        kind: 'patch-surface',
        id: 'sf-5',
        layerId: 'ly-1',
        boundaries: [
          ['pt-1', 'pt-2'],
          ['pt-3', 'pt-4'],
          ['pt-5', 'pt-6'],
          ['pt-6', 'pt-7'],
        ],
      },
    ],
    counters: { point: 7, curve: 0, surface: 5, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const parsed = parseArchDocument(v3)
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.issues.map((issue) => issue.message).join(' | '))
  if (!parsed.ok) return
  const document = parsed.document
  assert.equal(document.version, 4)
  // 7 个点全部保留；曲面不再引用点。
  assert.equal(document.objects.filter((object) => object.kind === 'point').length, 7)
  // 平面 1 + 拉伸 1 + 放样 2 + 扫掠 2（profile+rail）+ patch 4 = 10 条新曲线。
  const curves = document.objects.filter((object) => object.kind === 'polyline')
  assert.equal(curves.length, 10)
  assert.equal(document.counters.curve, 10)
  // 曲面全部引用新曲线，且字段是 v4 形状。
  const planar = document.objects.find((object) => object.id === 'sf-1')
  assert.ok(planar?.kind === 'planar-surface')
  assert.equal(planar.boundaries.length, 1)
  const planarCurve = document.objects.find((object) => object.id === planar.boundaries[0])
  assert.ok(planarCurve?.kind === 'polyline')
  assert.equal(planarCurve.closed, true)
  assert.deepEqual(planarCurve.points, [
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  const extrude = document.objects.find((object) => object.id === 'sf-2')
  assert.ok(extrude?.kind === 'extrude-surface')
  assert.equal(typeof extrude.profile, 'string')
  const sweep = document.objects.find((object) => object.id === 'sf-4')
  assert.ok(sweep?.kind === 'sweep-surface')
  assert.equal(typeof sweep.rail, 'string')
  const rail = document.objects.find((object) => object.id === sweep.rail)
  assert.ok(rail?.kind === 'polyline')
  assert.equal(rail.closed, false)
  assert.deepEqual(rail.points, [
    [3, 0, 0],
    [3, 0, 1],
  ])
  // 迁移后的文档必须能通过 v4 校验，并且解析出的 spec 与 v3 语义一致。
  assert.deepEqual(validateArchDocument(document), [])
  const planarObject = findGeoObject(document, 'sf-1')
  assert.ok(planarObject)
  assert.deepEqual(resolveSurfaceGeometry(document, planarObject), {
    kind: 'planar',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
  })
  // 幂等：再次解析（v4）不新增曲线、不改计数器。
  const again = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.deepEqual(again.document, document)
})

test('v3 → v4 迁移：缺失点报可读错误，零写入', () => {
  const v3: unknown = {
    format: 'bio-arch',
    version: 3,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-404', 'pt-1'],
        vector: [0, 0, 1],
      },
    ],
    counters: { point: 1, curve: 0, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const parsed = parseArchDocument(v3)
  assert.equal(parsed.ok, false)
  if (parsed.ok) return
  const issue = parsed.issues.find((entry) => entry.code === 'geo-migrate-missing-point')
  assert.ok(issue, parsed.issues.map((entry) => entry.message).join(' | '))
  assert.match(issue.message, /pt-404/)
  assert.match(issue.message, /v3 → v4/)
  assert.equal(issue.objectId, 'sf-1')
})

test('v3 直调校验报版本错；parseArchDocument 才迁移', () => {
  const v3: unknown = {
    ...surfaceDocument(),
    version: 3,
    objects: [],
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const issues = validateArchDocument(v3)
  assert.ok(issues.some((issue) => issue.code === 'geo-version-unsupported'))
  const parsed = parseArchDocument(v3)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 4)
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
    version: 4,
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
    counters: { point: 1, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
    blocks: 0,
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

test('v2 → v4 迁移：圆/弧/椭圆/样条的点引用都解析成坐标', () => {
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
    counters: { point: 4, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const parsed = parseArchDocument(v2)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 4)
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
