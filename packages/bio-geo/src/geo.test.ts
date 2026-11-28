import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  documentBounds,
  documentStats,
  emptyArchDocument,
  findGeoObject,
  hasGeoErrors,
  isArchDocument,
  lineEndpoints,
  nextGeoObjectId,
  parseArchDocument,
  polylineLength,
  polylineVertices,
  referrersOf,
  refsOf,
  resolvePoint,
  serializeArchDocument,
  surfaceArea,
  surfaceCorners,
  surfaceNormal,
  validateArchDocument,
  withCounterBumped,
} from './index.ts'
import type { ArchDocument, GeoIssueCode } from './index.ts'

function validDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 4, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 0, 3] },
      { kind: 'point', id: 'pt-4', point: [3, 4, 3] },
      { kind: 'point', id: 'pt-5', point: [2, 0, 0] },
      { kind: 'point', id: 'pt-6', point: [0, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'polyline', id: 'cv-2', points: ['pt-1', 'pt-2', 'pt-4'], closed: false },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-5', v: 'pt-6' },
    ],
    counters: { point: 6, curve: 2, surface: 1 },
  }
}

function withObjects(objects: readonly unknown[]): unknown {
  return { ...validDocument(), objects }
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
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [null, 42, { kind: 'point', id: 'pt-1', point: [Number.NaN, 0, 0] }],
    counters: { point: 1, curve: 0, surface: 0 },
  }
  const issues = validateArchDocument(deepMalformed)
  assert.ok(issues.length >= 3)
  assert.equal(issues.filter((issue) => issue.code === 'geo-objects-invalid').length, 2)
  assert.ok(issues.some((issue) => issue.code === 'geo-point-invalid'))
})

test('文档级字段校验', () => {
  expectCode({ ...validDocument(), format: 'bio-arch2' }, 'geo-format-unsupported')
  expectCode({ ...validDocument(), version: 2 }, 'geo-version-unsupported')
  expectCode({ ...validDocument(), units: 'mm' }, 'geo-units-unsupported')
  expectCode({ ...validDocument(), tolerance: 0 }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.NaN }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), tolerance: Number.POSITIVE_INFINITY }, 'geo-tolerance-invalid')
  expectCode({ ...validDocument(), objects: 'x' }, 'geo-objects-invalid')
  expectCode(
    { ...validDocument(), counters: { point: -1, curve: 0, surface: 0 } },
    'geo-counters-invalid',
  )
  expectCode({ ...validDocument(), counters: { point: 1.5, curve: 0, surface: 0 } }, 'geo-counters-invalid')
  expectCode({ format: 'bio-arch', version: 1, units: 'm', tolerance: 1e-6 }, 'geo-document-invalid')
})

test('对象类型、id、点与样式校验', () => {
  expectCode(withObjects([{ kind: 'circle', id: 'pt-1', point: [0, 0, 0] }]), 'geo-object-kind-unknown')
  expectCode(withObjects([{ kind: 'point', id: 'pt-0', point: [0, 0, 0] }]), 'geo-id-invalid')
  expectCode(withObjects([{ kind: 'point', id: 'foo-1', point: [0, 0, 0] }]), 'geo-id-invalid')
  expectCode(
    withObjects([{ kind: 'line', id: 'pt-1', start: 'pt-1', end: 'pt-1' }]),
    'geo-id-invalid',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-1', point: [1, 0, 0] },
    ]),
    'geo-duplicate-id',
  )
  expectCode(withObjects([{ kind: 'point', id: 'pt-1', point: [0, Number.NaN, 0] }]), 'geo-point-invalid')
  expectCode(withObjects([{ kind: 'point', id: 'pt-1', point: [0, 0] }]), 'geo-point-invalid')
  expectCode(
    withObjects([{ kind: 'point', id: 'pt-1', point: [0, 0, 0], style: { color: 1 } }]),
    'geo-style-invalid',
  )
  expectCode(
    withObjects([{ kind: 'point', id: 'pt-1', point: [0, 0, 0], style: { visible: 'yes' } }]),
    'geo-style-invalid',
  )
  expectCode(withObjects([null]), 'geo-objects-invalid')
  expectCode(
    withObjects([{ kind: 'polyline', id: 'cv-1', points: ['pt-1', 'pt-1'], closed: 'no' }]),
    'geo-objects-invalid',
  )
})

test('引用校验：缺失、类型不符', () => {
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-9' },
    ]),
    'geo-ref-missing',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'cv-2', start: 'pt-1', end: 'cv-1' },
    ]),
    'geo-ref-kind-invalid',
  )
  expectCode(withObjects([{ kind: 'line', id: 'cv-1' }]), 'geo-ref-missing')
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'cv-1', v: 'pt-2' },
    ]),
    'geo-ref-kind-invalid',
  )
})

test('退化几何：线、折线、面', () => {
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-1' },
    ]),
    'geo-line-degenerate',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
    ]),
    'geo-line-degenerate',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'polyline', id: 'cv-1', points: ['pt-1'], closed: false },
    ]),
    'geo-polyline-too-short',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'polyline', id: 'cv-1', points: ['pt-1', 'pt-2', 'pt-1'], closed: true },
    ]),
    'geo-polyline-duplicate-point',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-1', v: 'pt-2' },
    ]),
    'geo-surface-degenerate',
  )
  expectCode(
    withObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [2, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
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
  assert.deepEqual(refsOf(line), ['pt-1', 'pt-2'])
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
    ['cv-1', 'cv-2', 'sf-1'],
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
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [1, 1, 0] },
      { kind: 'point', id: 'pt-4', point: [0, 1, 0] },
      { kind: 'polyline', id: 'cv-1', points: ['pt-1', 'pt-2', 'pt-3', 'pt-4'], closed: true },
    ],
    counters: { point: 4, curve: 1, surface: 0 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  const polyline = findGeoObject(document, 'cv-1')
  assert.ok(polyline)
  assert.equal(polylineLength(document, polyline), 4)
})

test('退化面的法向与面积', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [2, 0, 0] },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ],
    counters: { point: 3, curve: 0, surface: 1 },
  }
  const surface = findGeoObject(document, 'sf-1')
  assert.ok(surface)
  assert.equal(surfaceNormal(document, surface), undefined)
  assert.equal(surfaceArea(document, surface), 0)
  assert.equal(surfaceCorners(document, findGeoObject(document, 'pt-1') ?? surface), undefined)
})

test('id 生成与计数器', () => {
  const counters = { point: 6, curve: 2, surface: 1 }
  assert.equal(nextGeoObjectId('point', counters), 'pt-7')
  assert.equal(nextGeoObjectId('line', counters), 'cv-3')
  assert.equal(nextGeoObjectId('polyline', counters), 'cv-3')
  assert.equal(nextGeoObjectId('planar-surface', counters), 'sf-2')
  assert.deepEqual(withCounterBumped(counters, 'point'), { point: 7, curve: 2, surface: 1 })
  assert.deepEqual(withCounterBumped(counters, 'polyline'), { point: 6, curve: 3, surface: 1 })
  assert.deepEqual(withCounterBumped(counters, 'planar-surface'), { point: 6, curve: 2, surface: 2 })
  assert.deepEqual(counters, { point: 6, curve: 2, surface: 1 })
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
  assert.notEqual(parsed.document.counters, document.counters)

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
      { kind: 'point', id: 'pt-1', point: [0, 0, 0], style: { name: 'A', visible: false } },
    ],
    counters: { point: 1, curve: 0, surface: 0 },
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
  assert.deepEqual(documentStats(validDocument()), { points: 6, curves: 2, surfaces: 1, objects: 9 })
  assert.deepEqual(documentStats(emptyArchDocument()), {
    points: 0,
    curves: 0,
    surfaces: 0,
    objects: 0,
  })
  assert.equal(emptyArchDocument().tolerance, 1e-6)
  assert.deepEqual(emptyArchDocument().counters, { point: 0, curve: 0, surface: 0 })
  assert.deepEqual(emptyArchDocument().objects, [])
})
