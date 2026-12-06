/**
 * DXF 曲线交换的**纯转换测试**（P294，不加载 wasm）。
 *
 * 锁的是"文档 ↔ DraftEntity"这一层的决策点：
 *
 *  - 导出：line/polyline 保留逐点 Z；circle/arc 保留 elevation + 法向；
 *    spline/ellipse 等按折线近似并写 note；点/曲面/网格/注释/块进 skipped；
 *  - 导入：单位按 `$INSUNITS` 换算；circle/arc 的 OCS 圆心换回 WCS；折线去重；
 *    SPLINE 有控制点+节点时落成精确 NURBS、只有拟合点时落成文档样条；
 *  - 不支持的实体逐条 skipped（带原始类型与原因），单位未知直接失败（不猜）。
 *
 * 真实 wasm 的 round-trip 在 `geo-dxf-api.test.ts`（本文件用内存后端）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDocumentFromJson, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import {
  arcCurveShape,
  arcToNurbs,
  circleToNurbs,
  polylineCurveShape,
  lineCurveShape,
  ellipseCurveShape,
  ellipseToNurbs,
  emptyArchDocument,
  evaluateNurbsCurve,
  lineToNurbs,
  polylineToNurbs,
  splineToNurbs,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type { ArchDocument, GeoCurveShape, GeoObjectDef } from '@building-in-one/bio-geo'

import {
  GEO_DXF_INSUNITS,
  arcGeometryOf,
  documentToDxf,
  draftToImportInputs,
  knotsToMultiplicities,
  resolveDxfUnits,
  scanDxfEntities,
  toDraftWriteJson,
} from './geo-dxf.ts'

function assertVecClose(
  actual: readonly number[] | undefined,
  expected: readonly number[],
): void {
  assert.ok(actual !== undefined)
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(
      Math.abs((actual[index] ?? 0) - (expected[index] ?? 0)) < 1e-9,
      `分量 ${index}：期望 ${expected[index]}，实际 ${actual[index]}`,
    )
  }
}

function docWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return { ...emptyArchDocument(), objects: [...objects] }
}

/**
 * 曲线夹具：曲线统一后初等曲线以 `nurbs-curve` + `primitive` 存储，没有
 * line/polyline/circle/arc/ellipse/spline 六种 kind 了。构造器返回 undefined 说明
 * 夹具参数退化，测试直接失败（比造出一份不合法的文档更好定位）。
 */
function curveOf(id: string, shape: GeoCurveShape | undefined): GeoObjectDef {
  assert.ok(shape !== undefined, `夹具曲线 ${id} 构造失败（参数退化）`)
  return { ...shape, id, layerId: 'ly-1' }
}

function fakeDraft(
  entities: readonly DraftEntity[],
  insunits?: number,
): DraftDocument {
  const backend = createMemoryBackend({
    entities,
    ...(insunits === undefined ? {} : { insunits }),
  })
  // 直接走契约的 JSON → DraftDocument，避免把异步 open 带进纯函数测试。
  return createDocumentFromJson(backend.read(new Uint8Array([1]), 'dxf'))
}

/* ───────────────────────────── 导出 ───────────────────────────── */

test('导出：line/polyline 保留 Z，circle/arc 保留 elevation 与法向', () => {
  const document = docWith([
    curveOf('cv-1', lineToNurbs([0, 0, 2], [3, 0, 2])),
    curveOf(
      'cv-2',
      polylineToNurbs(
        [
          [0, 0, 1],
          [1, 0, 1],
          [1, 1, 1],
        ],
        true,
      ),
    ),
    // 开放折线：3 个顶点、Z 有变化 → 必须写 polyline3d（二维 LWPOLYLINE 只有
    // 一个 elevation，会把逐点 Z 压平）。2 点开放折线会被构造器规范化为直线。
    curveOf(
      'cv-3',
      polylineToNurbs(
        [
          [0, 0, 0],
          [1, 1, 2],
          [2, 2, 0],
        ],
        false,
      ),
    ),
    curveOf('cv-4', circleToNurbs([2, 3, 4], [0, 0, 1], 1.5)),
    // 半圆：圆心原点、半径 1、+X → -X 逆时针（startAngle 0、endAngle π）。
    curveOf('cv-5', arcToNurbs([0, 0, 0], [0, 0, 1], 1, 0, Math.PI)),
  ])
  const exported = documentToDxf(document)
  assert.equal(exported.insunits, GEO_DXF_INSUNITS)
  assert.equal(exported.entities.length, 5)
  const [line, polylineClosed, polyline3d, circle, arc] = exported.entities
  assert.ok(line !== undefined && circle !== undefined && arc !== undefined)
  assert.equal(line.kind, 'line')
  assert.deepEqual(line.points3d, [0, 0, 2, 3, 0, 2])
  assert.equal(polylineClosed?.kind, 'polyline')
  assert.equal(polylineClosed?.closed, true)
  assert.equal(polylineClosed?.elevation, 1)
  assert.equal(polyline3d?.kind, 'polyline3d')
  assert.deepEqual(polyline3d?.points3d, [0, 0, 0, 1, 1, 2, 2, 2, 0])
  assert.equal(circle.kind, 'circle')
  assert.equal(circle.elevation, 4)
  assertVecClose(circle.normal, [0, 0, 1])
  assertVecClose(circle.points, [2, 3, 1.5])
  assert.equal(arc.kind, 'arc')
  // 半圆：从 +X 逆时针到 -X，扫掠 π。
  const points = arc.points
  assert.ok(Math.abs((points[2] ?? 0) - 1) < 1e-9)
  assert.ok(Math.abs((points[3] ?? 0) - 0) < 1e-9)
  assert.ok(Math.abs((points[4] ?? 0) - Math.PI) < 1e-9)
})

test('导出：斜平面圆走 OCS，圆心 elevation 保留三维位置', () => {
  const document = docWith([curveOf('cv-1', circleToNurbs([1, 2, 3], [0, 0, -1], 2))])
  const circle = documentToDxf(document).entities[0]
  assert.ok(circle !== undefined)
  assertVecClose(circle.normal, [0, 0, -1])
  // Ax = Wy × N = (-1,0,0)，Ay = N × Ax = (0,1,0)：OCS 圆心 = (-1, 2, -3)。
  assert.ok(Math.abs((circle.elevation ?? 0) + 3) < 1e-9)
  assert.ok(Math.abs((circle.points[0] ?? 0) + 1) < 1e-9)
  assert.ok(Math.abs((circle.points[1] ?? 0) - 2) < 1e-9)
})

test('导出：spline/ellipse 按折线近似并给出 note；点/曲面/块进 skipped', () => {
  const document = docWith([
    curveOf(
      'cv-1',
      splineToNurbs(
        [
          [0, 0, 0],
          [1, 1, 0.5],
          [2, 0, 0],
        ],
        false,
      ),
    ),
    curveOf('cv-2', ellipseToNurbs([0, 0, 0], [0, 0, 1], 2, 1, 0)),
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    {
      kind: 'planar-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      boundaries: [],
    },
  ])
  const exported = documentToDxf(document)
  assert.equal(exported.entities.length, 2)
  for (const entity of exported.entities) {
    assert.equal(entity.kind, 'polyline3d')
    const points3d = entity.points3d ?? []
    assert.ok(points3d.length >= 6)
    assert.ok(points3d.length % 3 === 0)
  }
  assert.equal(exported.stats.sampled, 2)
  assert.ok(exported.notes.some((note) => note.includes('折线近似')))
  assert.deepEqual(
    exported.skipped.map((entry) => entry.id),
    ['pt-1', 'sf-1'],
  )
  assert.ok(exported.skipped.every((entry) => entry.reason.length > 0))
})

test('导出：写出 JSON 带 insunits / layers / points3d（draft-rs 直接消费）', () => {
  const document = docWith([curveOf('cv-1', lineToNurbs([0, 0, 1], [1, 0, 1]))])
  const exported = documentToDxf(document)
  const json = JSON.parse(toDraftWriteJson(exported)) as {
    insunits: number
    layers: string[]
    entities: { points3d?: number[] }[]
  }
  assert.equal(json.insunits, 6)
  assert.ok(json.layers.includes('默认图层'))
  assert.deepEqual(json.entities[0]?.points3d, [0, 0, 1, 1, 0, 1])
})

/* ───────────────────────────── 单位 ───────────────────────────── */

test('单位：$INSUNITS 映射到米；0/缺省按米并提示；未知值失败', () => {
  assert.deepEqual(resolveDxfUnits(6), { ok: true, factor: 1, insunits: 6 })
  assert.deepEqual(resolveDxfUnits(4), { ok: true, factor: 0.001, insunits: 4 })
  const absent = resolveDxfUnits(undefined)
  assert.equal(absent.ok, true)
  if (absent.ok) assert.ok(absent.note?.includes('未声明'))
  const unsupported = resolveDxfUnits(3)
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) assert.equal(unsupported.code, 'geo-dxf-units-unsupported')
})

/* ───────────────────────────── 导入 ───────────────────────────── */

test('导入：LINE/LWPOLYLINE/CIRCLE/ARC，单位 mm 换算、Z 与 OCS 圆心正确', async () => {
  const draft = fakeDraft(
    [
      {
        kind: 'line',
        rawType: 'LINE',
        layer: 'WALL',
        points: [0, 0, 1000, 0],
        points3d: [0, 0, 500, 1000, 0, 500],
      },
      {
        kind: 'polyline',
        rawType: 'LWPOLYLINE',
        layer: 'WALL',
        points: [0, 0, 1000, 0, 1000, 1000],
        points3d: [0, 0, 10, 1000, 0, 10, 1000, 1000, 10],
        elevation: 10,
        closed: true,
      },
      {
        kind: 'circle',
        rawType: 'CIRCLE',
        layer: 'WALL',
        points: [2000, 0, 500],
        elevation: 20,
      },
      {
        kind: 'arc',
        rawType: 'ARC',
        layer: 'WALL',
        points: [0, 0, 1000, 0, Math.PI],
        elevation: 0,
      },
    ],
    4,
  )
  const converted = draftToImportInputs(draft)
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.unitFactor, 0.001)
  assert.equal(converted.objects.length, 4)
  // 曲线统一 Stage 2：导入输入统一是 nurbs-curve（初等参数在 primitive 提示里）。
  assert.ok(converted.objects.every((object) => object.kind === 'nurbs-curve'))
  const [line, polyline, circle, arc] = converted.objects
  assert.equal(line?.primitive?.kind, 'line')
  if (line?.primitive?.kind !== 'line') assert.fail('LINE 应带 line 提示')
  assert.deepEqual(line.primitive.start, [0, 0, 0.5])
  assert.deepEqual(line.primitive.end, [1, 0, 0.5])
  assert.equal(polyline?.primitive?.kind, 'polyline')
  if (polyline?.primitive?.kind !== 'polyline') assert.fail('LWPOLYLINE 应带 polyline 提示')
  assert.equal(polyline.primitive.closed, true)
  assert.deepEqual(polyline.primitive.vertices[0], [0, 0, 0.01])
  assert.equal(circle?.primitive?.kind, 'circle')
  if (circle?.primitive?.kind !== 'circle') assert.fail('CIRCLE 应带 circle 提示')
  assertVecClose(circle.primitive.center, [2, 0, 0.02])
  assert.equal(circle.primitive.radius, 0.5)
  assert.equal(arc?.primitive?.kind, 'arc')
  // 半圆弧：起点 (1,0,0) → 经过 (0,1,0) → 终点 (-1,0,0)，半径 1m。
  assert.ok(arc !== undefined)
  const arcStart = evaluateNurbsCurve(arc, 0)
  const arcEnd = evaluateNurbsCurve(arc, 1)
  assert.ok(arcStart !== undefined && arcEnd !== undefined)
  assert.ok(Math.abs(arcStart[0] - 1) < 1e-9 && Math.abs(arcStart[1]) < 1e-9)
  assert.ok(Math.abs(arcEnd[0] + 1) < 1e-9 && Math.abs(arcEnd[1]) < 1e-9)
  // 转成文档对象后能通过完整校验（提示与 NURBS 反推一致）。
  const document = docWith(
    converted.objects.map((object, index): GeoObjectDef => ({
      ...object,
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
    })),
  )
  assert.deepEqual(validateArchDocument(document), [])
  assert.ok(converted.notes.some((note) => note.includes('图层')))
})

test('导入：不支持的实体逐条 skipped，不静默丢', () => {
  const draft = fakeDraft([
    { kind: 'other', rawType: 'MTEXT', layer: 'TEXT', points: [] },
    { kind: 'other', rawType: 'DIMENSION', layer: 'DIM', points: [] },
    {
      kind: 'hatch',
      rawType: 'HATCH',
      layer: 'HATCH',
      points: [],
      loops: [
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    },
  ])
  const converted = draftToImportInputs(draft)
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.objects.length, 0)
  assert.equal(converted.skipped.length, 3)
  assert.deepEqual(
    converted.skipped.map((entry) => entry.rawType),
    ['MTEXT', 'DIMENSION', 'HATCH'],
  )
  assert.ok(converted.skipped.every((entry) => entry.reason.length > 0))
})

test('导入：SPLINE 无控制点但有拟合点 → 文档样条（过拟合点）', () => {
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE',
    '70', '0',
    '71', '3',
    '11', '0', '21', '0', '31', '0',
    '11', '1', '21', '1', '31', '2',
    '11', '2', '21', '0', '31', '4',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const bytes = new TextEncoder().encode(dxf)
  const draft = fakeDraft(
    [{ kind: 'other', rawType: 'SPLINE', layer: 'CURVE', points: [] }],
    6,
  )
  const converted = draftToImportInputs(draft, { bytes })
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.objects.length, 1)
  const spline = converted.objects[0]
  assert.equal(spline?.primitive?.kind, 'spline')
  if (spline?.primitive?.kind !== 'spline') assert.fail('SPLINE 应带 spline 提示')
  assert.deepEqual(spline.primitive.fitPoints, [
    [0, 0, 0],
    [1, 1, 2],
    [2, 0, 4],
  ])
  assert.equal(spline.primitive.closed, false)
  assert.equal(converted.stats.splines, 1)
})

test('导入：SPLINE 控制点 + 节点向量 → 精确 NURBS（含 Z 与周期标志）', () => {
  // 3 次、4 个极点、节点 0,0,0,0,1,1,1,1 → 非周期。
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE',
    '70', '0',
    '71', '3',
    '40', '0', '40', '0', '40', '0', '40', '0',
    '40', '1', '40', '1', '40', '1', '40', '1',
    '10', '0', '20', '0', '30', '0',
    '10', '1', '20', '2', '30', '3',
    '10', '2', '20', '2', '30', '6',
    '10', '3', '20', '0', '30', '9',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const bytes = new TextEncoder().encode(dxf)
  const draft = fakeDraft(
    [{ kind: 'other', rawType: 'SPLINE', layer: 'CURVE', points: [] }],
    6,
  )
  const converted = draftToImportInputs(draft, { bytes })
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  const nurbs = converted.objects[0]
  assert.ok(nurbs?.kind === 'nurbs-curve')
  assert.equal(nurbs.degree, 3)
  assert.deepEqual(nurbs.controlPoints, [
    [0, 0, 0],
    [1, 2, 3],
    [2, 2, 6],
    [3, 0, 9],
  ])
  assert.deepEqual(nurbs.knots, [0, 1])
  assert.deepEqual(nurbs.multiplicities, [4, 4])
  assert.equal(nurbs.periodic, false)
  // 控制点 + 节点向量是精确 NURBS，但一般不是 Catmull-Rom，不能硬贴 spline 提示。
  assert.equal(nurbs.primitive, undefined)
})

test('导入：坏单位/坏节点向量/重复点都给出明确失败或 skipped', () => {
  const unsupported = draftToImportInputs(fakeDraft([], 3))
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) assert.equal(unsupported.code, 'geo-dxf-units-unsupported')

  assert.equal(knotsToMultiplicities([1, 0]), undefined)
  assert.deepEqual(knotsToMultiplicities([0, 0, 0, 1, 2, 2]), {
    knots: [0, 1, 2],
    multiplicities: [3, 1, 2],
  })

  const duplicatePolyline = fakeDraft([
    {
      kind: 'polyline',
      rawType: 'LWPOLYLINE',
      layer: '0',
      points: [0, 0, 0, 0, 1, 0],
      points3d: [0, 0, 0, 0, 0, 0, 1, 0, 0],
      closed: false,
    },
  ])
  const converted = draftToImportInputs(duplicatePolyline)
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.objects.length, 1)
  const polyline = converted.objects[0]
  // 连续重复点被清理，只剩两个不同顶点；2 点开放折线几何上就是直线，Stage 1
  // 构造器规范化为 line 提示（与分类口径一致）。
  assert.equal(polyline?.primitive?.kind, 'line')
  if (polyline?.primitive?.kind !== 'line') assert.fail('两点折线应规范化为 line 提示')
})

test('导入：文件里的 INSERT 块引用与图层名如实报告', () => {
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '2', 'DOOR', '10', '0', '20', '0',
    '0', 'INSERT', '2', 'WINDOW', '10', '0', '20', '0',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const bytes = new TextEncoder().encode(dxf)
  const scan = scanDxfEntities(bytes)
  assert.deepEqual(scan.inserts, ['DOOR', 'WINDOW'])
  const converted = draftToImportInputs(
    fakeDraft(
      [
        {
          kind: 'line',
          rawType: 'LINE',
          layer: 'WALL',
          points: [0, 0, 1, 0],
          points3d: [0, 0, 0, 1, 0, 0],
        },
      ],
      6,
    ),
    { bytes },
  )
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.stats.blocks, 2)
  assert.ok(converted.notes.some((note) => note.includes('INSERT')))
})

test('纯 round-trip：导出实体 → 内存 DraftDocument → 导入，坐标/Z 一致', async () => {
  const source = docWith([
    curveOf('cv-1', lineToNurbs([0, 0, 1.5], [2, 0, 1.5])),
    curveOf(
      'cv-2',
      polylineToNurbs(
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
        ],
        true,
      ),
    ),
    curveOf('cv-3', circleToNurbs([3, 3, 2], [0, 0, 1], 1)),
  ])
  const exported = documentToDxf(source)
  const draft = fakeDraft([...exported.entities], exported.insunits)
  const imported = draftToImportInputs(draft)
  assert.equal(imported.ok, true)
  if (!imported.ok) return
  assert.equal(imported.objects.length, 3)
  const [line, polyline, circle] = imported.objects
  assert.equal(line?.primitive?.kind, 'line')
  if (line?.primitive?.kind !== 'line') assert.fail('LINE 应带 line 提示')
  assert.deepEqual(line.primitive.start, [0, 0, 1.5])
  assert.deepEqual(line.primitive.end, [2, 0, 1.5])
  assert.equal(polyline?.primitive?.kind, 'polyline')
  if (polyline?.primitive?.kind !== 'polyline') assert.fail('折线应带 polyline 提示')
  assert.equal(polyline.primitive.closed, true)
  assert.deepEqual(polyline.primitive.vertices, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
  assert.equal(circle?.primitive?.kind, 'circle')
  if (circle?.primitive?.kind !== 'circle') assert.fail('圆应带 circle 提示')
  assert.deepEqual(circle.primitive.center, [3, 3, 2])
  assert.equal(circle.primitive.radius, 1)
})

test('DXF 类型计数 round-trip：line/arc/circle/polyline 直方图一致；ellipse 显式近似', () => {
  const typed = [
    lineCurveShape([0, 0, 0], [2, 0, 0]),
    arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI),
    arcCurveShape([5, 0, 0], [0, 0, 1], 1, 0, Math.PI * 2),
    polylineCurveShape([[0, 0, 2], [2, 0, 2], [2, 2, 2]], false),
  ]
  for (const shape of typed) assert.ok(shape !== undefined)
  const source = docWith(
    typed.map((shape, index) => curveOf(`cv-${index + 1}`, shape as NonNullable<typeof shape>)),
  )
  const exported = documentToDxf(source)
  assert.equal(exported.skipped.length, 0)
  const draft = fakeDraft([...exported.entities], exported.insunits)
  const imported = draftToImportInputs(draft)
  assert.equal(imported.ok, true)
  if (!imported.ok) return
  const kinds = imported.objects.map((object) => {
    const primitive = object.primitive
    if (primitive === undefined) return 'nurbs'
    if (primitive.kind === 'ellipse') return 'ellipse'
    if (primitive.kind === 'polyline') return 'polyline'
    if (primitive.kind === 'line') return 'line'
    if (primitive.kind === 'circle') return 'circle'
    return 'arc'
  })
  assert.deepEqual(kinds.sort(), ['arc', 'circle', 'line', 'polyline'])

  // 椭圆在 DXF 端没有 ELLIPSE 图元：必须按折线近似，并在 notes 里显式说明。
  const ellipseDocument = docWith([
    curveOf(
      'cv-1',
      ellipseCurveShape([0, 0, 0], [0, 0, 1], [1, 0, 0], 3, 2, 0, Math.PI * 2) as NonNullable<
        ReturnType<typeof ellipseCurveShape>
      >,
    ),
  ])
  const ellipseExport = documentToDxf(ellipseDocument)
  assert.equal(ellipseExport.entities.length, 1)
  assert.ok(
    ellipseExport.notes.some((note) => note.includes('折线近似')),
    ellipseExport.notes.join(' / '),
  )
})

test('三点弧几何：逆时针半圆与斜平面弧都能求出圆心/扫掠', () => {
  const half = arcGeometryOf([1, 0, 0], [0, 1, 0], [-1, 0, 0])
  assert.ok(half !== undefined)
  assert.deepEqual(half.center.map((value) => Math.round(value * 1e9) / 1e9), [0, 0, 0])
  assert.ok(Math.abs(half.radius - 1) < 1e-9)
  assert.ok(Math.abs(half.sweep - Math.PI) < 1e-9)
  assert.deepEqual(half.normal, [0, 0, 1])
  const plane = arcGeometryOf([2, 0, 5], [1, 1, 5], [0, 0, 5])
  assert.ok(plane !== undefined)
  assert.ok(Math.abs(plane.normal[2]) === 1)
})


/* ─────────────── 曲线统一 Stage 2：nurbs-curve ↔ DXF ─────────────── */

test('导出：nurbs-curve 按 primitive 写回 LINE/LWPOLYLINE/CIRCLE/ARC', () => {
  const shapes = [
    lineToNurbs([0, 0, 1.5], [2, 0, 1.5]),
    polylineToNurbs([[0, 0, 0], [1, 0, 0], [1, 1, 0]], true),
    circleToNurbs([3, 3, 2], [0, 0, 1], 1),
    arcToNurbs([4, 0, 0.5], [0, 0, 1], 1, 0, Math.PI),
  ]
  for (const shape of shapes) assert.ok(shape !== undefined)
  const document = docWith(
    shapes.map((shape, index): GeoObjectDef => ({
      ...(shape as NonNullable<typeof shape>),
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
    })),
  )
  assert.deepEqual(validateArchDocument(document), [])
  const exported = documentToDxf(document)
  assert.equal(exported.entities.length, 4)
  assert.equal(exported.stats.sampled, 0)
  const [line, polyline, circle, arc] = exported.entities
  assert.equal(line?.kind, 'line')
  assert.deepEqual(line?.points3d, [0, 0, 1.5, 2, 0, 1.5])
  assert.equal(polyline?.kind, 'polyline')
  assert.equal(polyline?.closed, true)
  assert.equal(circle?.kind, 'circle')
  assert.deepEqual(circle?.points, [3, 3, 1])
  assert.equal(arc?.kind, 'arc')
  assert.ok(Math.abs((arc?.points[2] ?? 0) - 1) < 1e-9)
})

test('导入：ELLIPSE → 周期有理二次 NURBS + ellipse 提示', () => {
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'ELLIPSE', '8', 'CURVE',
    '10', '1', '20', '2', '30', '0',
    '11', '3', '21', '2', '31', '0',
    '40', '0.5',
    '41', '0', '42', String(Math.PI * 2),
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')
  const bytes = new TextEncoder().encode(dxf)
  const draft = fakeDraft(
    [{ kind: 'other', rawType: 'ELLIPSE', layer: 'CURVE', points: [] }],
    6,
  )
  const converted = draftToImportInputs(draft, { bytes })
  assert.equal(converted.ok, true)
  if (!converted.ok) return
  assert.equal(converted.objects.length, 1)
  const ellipse = converted.objects[0]
  assert.equal(ellipse?.primitive?.kind, 'ellipse')
  if (ellipse?.primitive?.kind !== 'ellipse') assert.fail('ELLIPSE 应带 ellipse 提示')
  assertVecClose(ellipse.primitive.center, [1, 2, 0])
  assert.deepEqual(ellipse.primitive.normal, [0, 0, 1])
  assert.ok(Math.abs(ellipse.primitive.majorRadius - 2) < 1e-9)
  assert.ok(Math.abs(ellipse.primitive.minorRadius - 1) < 1e-9)
  assert.ok(Math.abs(ellipse.primitive.rotation) < 1e-9)
})

test('DXF 往返：line/polyline/circle/arc 的 NURBS 采样误差 <1e-9', () => {
  const shapes = [
    lineToNurbs([0.5, 0, 1.5], [2.5, 1, 1.5]),
    polylineToNurbs([[0, 0, 0], [1, 0, 0], [1, 1, 0.5]], true),
    circleToNurbs([3, 3, 2], [0, 0, 1], 1),
    arcToNurbs([4, 0, 0.5], [0, 0, 1], 1, 0.3, 2.4),
  ]
  const source = docWith(
    shapes.map((shape, index): GeoObjectDef => ({
      ...(shape as NonNullable<typeof shape>),
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
    })),
  )
  assert.deepEqual(validateArchDocument(source), [])
  const exported = documentToDxf(source)
  const draft = fakeDraft([...exported.entities], exported.insunits)
  const imported = draftToImportInputs(draft)
  assert.equal(imported.ok, true)
  if (!imported.ok) return
  const roundTripped = docWith(
    imported.objects.map((object, index): GeoObjectDef => ({
      ...object,
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
    })),
  )
  assert.deepEqual(validateArchDocument(roundTripped), [])
  for (let index = 0; index < source.objects.length; index += 1) {
    const before = source.objects[index]
    const after = roundTripped.objects[index]
    if (before?.kind !== 'nurbs-curve' || after?.kind !== 'nurbs-curve') {
      assert.fail('往返对象都应是 nurbs-curve')
    }
    let maxError = 0
    for (let step = 0; step <= 32; step += 1) {
      const expected = evaluateNurbsCurve(before, step / 32)
      const actual = evaluateNurbsCurve(after, step / 32)
      assert.ok(expected !== undefined && actual !== undefined)
      maxError = Math.max(
        maxError,
        Math.hypot(expected[0] - actual[0], expected[1] - actual[1], expected[2] - actual[2]),
      )
    }
    assert.ok(maxError < 1e-9, `第 ${index + 1} 条曲线往返误差 ${maxError} 应 < 1e-9`)
  }
})
