/**
 * v5 → v6 迁移金样（ADR-0061）。
 *
 * 锁的是**迁移策略**而不是实现细节：
 *  - 旧 `primitive` 提示与 NURBS 几何一致 → 用提示落成类型化曲线（line/arc/ellipse…），
 *    几何偏差 ≤ 文档容差；
 *  - 提示缺失 / 为 spline / 与几何超差 → 保留 `nurbs-curve`，并计入
 *    keptNurbs / mismatch；
 *  - 迁移报告计数与类型直方图；v6 文档不再出现 `primitive` 字段；
 *  - `parseArchDocument` 对 v5 做一次性迁移，对 v1–v4 仍报不支持。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ARCH_DOCUMENT_VERSION,
  arcToNurbs,
  circleToNurbs,
  curveShapeToNurbs,
  ellipseToNurbs,
  lineToNurbs,
  migrateArchDocumentV5ToV6,
  nurbsShapeMaxDeviation,
  parseArchDocument,
  polylineToNurbs,
  splineToNurbs,
  TWO_PI,
} from './index.ts'
import type { GeoCurveShape, GeoNurbsCurveShape, GeoObjectDef, LayerDef } from './index.ts'

const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

function v5Document(objects: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: objects.length, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects,
  }
}

function withIdentity(
  shape: GeoNurbsCurveShape,
  id: string,
): Record<string, unknown> {
  return { ...shape, id, layerId: 'ly-1' }
}

function kindsOf(objects: readonly GeoObjectDef[]): string[] {
  return objects.map((object) => object.kind)
}

test('v5 迁移：一致提示 → typed；计数/类型直方图正确，几何偏差 ≤ 容差', () => {
  const line = lineToNurbs([0, 0, 0], [3, 4, 0])
  const circle = circleToNurbs([1, 1, 0], [0, 0, 1], 2)
  const arc = arcToNurbs([0, 0, 0], [0, 0, 1], 2, 0, Math.PI)
  const ellipse = ellipseToNurbs([2, 0, 0], [0, 0, 1], 4, 2, 0)
  const polyline = polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0]], false)
  assert.ok(line && circle && arc && ellipse && polyline)

  const v5 = v5Document([
    {
      ...withIdentity(line, 'cv-1'),
      primitive: { kind: 'line', start: [0, 0, 0], end: [3, 4, 0] },
    },
    {
      ...withIdentity(circle, 'cv-2'),
      primitive: { kind: 'circle', center: [1, 1, 0], normal: [0, 0, 1], radius: 2 },
    },
    {
      ...withIdentity(arc, 'cv-3'),
      primitive: {
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
        startAngle: 0,
        endAngle: Math.PI,
      },
    },
    {
      ...withIdentity(ellipse, 'cv-4'),
      primitive: {
        kind: 'ellipse',
        center: [2, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 2,
        rotation: 0,
      },
    },
    {
      ...withIdentity(polyline, 'cv-5'),
      primitive: {
        kind: 'polyline',
        vertices: [[0, 0, 0], [2, 0, 0], [2, 2, 0]],
        closed: false,
      },
    },
  ])

  const { document, report } = migrateArchDocumentV5ToV6(v5)
  assert.deepEqual(report, { migrated: 5, keptNurbs: 0, mismatch: 0, warnings: [] })
  assert.equal((document as { version: unknown }).version, ARCH_DOCUMENT_VERSION)
  const parsed = parseArchDocument(v5)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 6)
  assert.deepEqual(kindsOf(parsed.document.objects).sort(), [
    'arc',
    'arc',
    'ellipse',
    'line',
    'polyline',
  ])
  for (const object of parsed.document.objects) {
    assert.equal('primitive' in object, false, `${object.kind} 不应再带 primitive`)
  }

  // 整圆存储为扫角 2π 的 arc；椭圆弧/整椭圆按 xAxis + 角度。
  const circleObject = parsed.document.objects.find((object) => object.id === 'cv-2')
  assert.ok(circleObject?.kind === 'arc')
  assert.equal(circleObject.startAngle, 0)
  assert.equal(circleObject.endAngle, TWO_PI)

  // 迁移后的 typed 曲线与旧 NURBS 采样偏差 ≤ 文档容差。
  const originalShapes: Record<string, GeoNurbsCurveShape> = {
    'cv-1': line,
    'cv-2': circle,
    'cv-3': arc,
    'cv-4': ellipse,
    'cv-5': polyline,
  }
  for (const object of parsed.document.objects) {
    const before = originalShapes[object.id]
    assert.ok(before !== undefined)
    const after = curveShapeToNurbs(object as GeoCurveShape)
    assert.ok(after !== undefined)
    const deviation = nurbsShapeMaxDeviation(after, before, 128)
    assert.ok(deviation !== undefined && deviation <= 1e-6, `${object.id} 偏差 ${deviation}`)
  }
})

test('v5 迁移：无提示/spline/超差提示都保留 nurbs-curve，并计数 mismatch', () => {
  const circle = circleToNurbs([0, 0, 0], [0, 0, 1], 1)
  const spline = splineToNurbs([[0, 0, 0], [1, 2, 0], [3, 0, 0]], false)
  assert.ok(circle && spline)
  const v5 = v5Document([
    // 无提示：保留 NURBS。
    withIdentity(spline, 'cv-1'),
    // spline 提示：没有类型化对应物，保留 NURBS。
    {
      ...withIdentity(spline, 'cv-2'),
      primitive: { kind: 'spline', fitPoints: [[0, 0, 0], [1, 2, 0], [3, 0, 0]], closed: false },
    },
    // 提示与几何不一致（圆 NURBS + 直线提示）：保留 NURBS 且计入 mismatch。
    {
      ...withIdentity(circle, 'cv-3'),
      primitive: { kind: 'line', start: [0, 0, 0], end: [5, 0, 0] },
    },
  ])

  const { report } = migrateArchDocumentV5ToV6(v5)
  assert.equal(report.migrated, 0)
  assert.equal(report.keptNurbs, 2)
  assert.equal(report.mismatch, 1)
  assert.equal(report.warnings.length, 1)
  assert.ok(report.warnings[0]?.includes('不一致'))

  const parsed = parseArchDocument(v5)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(kindsOf(parsed.document.objects), [
    'nurbs-curve',
    'nurbs-curve',
    'nurbs-curve',
  ])
  for (const object of parsed.document.objects) {
    assert.equal('primitive' in object, false)
  }
})

test('v1–v4 仍不支持；v5 缺省容差按 1e-6 处理', () => {
  for (const version of [1, 2, 3, 4]) {
    const parsed = parseArchDocument({ ...v5Document([]), version })
    assert.equal(parsed.ok, false)
    if (parsed.ok) continue
    assert.ok(parsed.issues.some((issue) => issue.code === 'geo-version-unsupported'))
  }
  // 缺 tolerance 的 v5：迁移按默认 1e-6 走，随后校验器报 tolerance 缺失（不抛异常）。
  const parsed = parseArchDocument({ ...v5Document([]), tolerance: undefined })
  assert.equal(parsed.ok, false)
})

test('迁移后的文档可再次 parse（幂等）', () => {
  const line = lineToNurbs([0, 0, 0], [1, 1, 0])
  assert.ok(line !== undefined)
  const v5 = v5Document([
    {
      ...withIdentity(line, 'cv-1'),
      primitive: { kind: 'line', start: [0, 0, 0], end: [1, 1, 0] },
    },
  ])
  const first = parseArchDocument(v5)
  assert.equal(first.ok, true)
  if (!first.ok) return
  const second = parseArchDocument(JSON.parse(JSON.stringify(first.document)))
  assert.equal(second.ok, true)
  if (!second.ok) return
  assert.deepEqual(second.document, first.document)
})

