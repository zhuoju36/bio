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
import { emptyArchDocument } from '@building-in-one/bio-geo'
import type { ArchDocument, GeoObjectDef } from '@building-in-one/bio-geo'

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

function docWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return { ...emptyArchDocument(), objects: [...objects] }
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
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 2], end: [3, 0, 2] },
    {
      kind: 'polyline',
      id: 'cv-2',
      layerId: 'ly-1',
      points: [
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
      ],
      closed: true,
    },
    {
      kind: 'polyline',
      id: 'cv-3',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [1, 1, 2],
      ],
      closed: false,
    },
    {
      kind: 'circle',
      id: 'cv-4',
      layerId: 'ly-1',
      center: [2, 3, 4],
      normal: [0, 0, 1],
      radius: 1.5,
    },
    {
      kind: 'arc',
      id: 'cv-5',
      layerId: 'ly-1',
      start: [1, 0, 0],
      through: [0, 1, 0],
      end: [-1, 0, 0],
    },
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
  assert.deepEqual(polyline3d?.points3d, [0, 0, 0, 1, 1, 2])
  assert.equal(circle.kind, 'circle')
  assert.equal(circle.elevation, 4)
  assert.deepEqual(circle.normal, [0, 0, 1])
  assert.deepEqual(circle.points, [2, 3, 1.5])
  assert.equal(arc.kind, 'arc')
  // 半圆：从 +X 逆时针到 -X，扫掠 π。
  const points = arc.points
  assert.ok(Math.abs((points[2] ?? 0) - 1) < 1e-9)
  assert.ok(Math.abs((points[3] ?? 0) - 0) < 1e-9)
  assert.ok(Math.abs((points[4] ?? 0) - Math.PI) < 1e-9)
})

test('导出：斜平面圆走 OCS，圆心 elevation 保留三维位置', () => {
  const document = docWith([
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: [1, 2, 3],
      normal: [0, 0, -1],
      radius: 2,
    },
  ])
  const circle = documentToDxf(document).entities[0]
  assert.ok(circle !== undefined)
  assert.deepEqual(circle.normal, [0, 0, -1])
  // Ax = Wy × N = (-1,0,0)，Ay = N × Ax = (0,1,0)：OCS 圆心 = (-1, 2, -3)。
  assert.ok(Math.abs((circle.elevation ?? 0) + 3) < 1e-9)
  assert.ok(Math.abs((circle.points[0] ?? 0) + 1) < 1e-9)
  assert.ok(Math.abs((circle.points[1] ?? 0) - 2) < 1e-9)
})

test('导出：spline/ellipse 按折线近似并给出 note；点/曲面/块进 skipped', () => {
  const document = docWith([
    {
      kind: 'spline',
      id: 'cv-1',
      layerId: 'ly-1',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0.5],
        [2, 0, 0],
      ],
      closed: false,
    },
    {
      kind: 'ellipse',
      id: 'cv-2',
      layerId: 'ly-1',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 2,
      minorRadius: 1,
      rotation: 0,
    },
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
  const document = docWith([
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 1], end: [1, 0, 1] },
  ])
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
  const [line, polyline, circle, arc] = converted.objects
  assert.ok(line?.kind === 'line')
  assert.deepEqual(line.start, [0, 0, 0.5])
  assert.deepEqual(line.end, [1, 0, 0.5])
  assert.ok(polyline?.kind === 'polyline')
  assert.equal(polyline.closed, true)
  assert.deepEqual(polyline.points[0], [0, 0, 0.01])
  assert.ok(circle?.kind === 'circle')
  assert.deepEqual(circle.center, [2, 0, 0.02])
  assert.equal(circle.radius, 0.5)
  assert.ok(arc?.kind === 'arc')
  // 半圆弧：起点 (1,0,0) → 经过 (0,1,0) → 终点 (-1,0,0)，半径 1m。
  assert.ok(Math.abs(arc.start[0] - 1) < 1e-9 && Math.abs(arc.start[1]) < 1e-9)
  assert.ok(Math.abs(arc.through[0]) < 1e-9 && Math.abs(arc.through[1] - 1) < 1e-9)
  assert.ok(Math.abs(arc.end[0] + 1) < 1e-9 && Math.abs(arc.end[1]) < 1e-9)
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
  assert.ok(spline?.kind === 'spline')
  assert.deepEqual(spline.fitPoints, [
    [0, 0, 0],
    [1, 1, 2],
    [2, 0, 4],
  ])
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
  assert.ok(polyline?.kind === 'polyline')
  // 连续重复点被清理，只剩两个不同顶点。
  assert.equal(polyline.points.length, 2)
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
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 1.5], end: [2, 0, 1.5] },
    {
      kind: 'polyline',
      id: 'cv-2',
      layerId: 'ly-1',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ],
      closed: true,
    },
    {
      kind: 'circle',
      id: 'cv-3',
      layerId: 'ly-1',
      center: [3, 3, 2],
      normal: [0, 0, 1],
      radius: 1,
    },
  ])
  const exported = documentToDxf(source)
  const draft = fakeDraft([...exported.entities], exported.insunits)
  const imported = draftToImportInputs(draft)
  assert.equal(imported.ok, true)
  if (!imported.ok) return
  assert.equal(imported.objects.length, 3)
  const [line, polyline, circle] = imported.objects
  assert.ok(line?.kind === 'line')
  assert.deepEqual(line.start, [0, 0, 1.5])
  assert.deepEqual(line.end, [2, 0, 1.5])
  assert.ok(polyline?.kind === 'polyline')
  assert.equal(polyline.closed, true)
  assert.deepEqual(polyline.points, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
  assert.ok(circle?.kind === 'circle')
  assert.deepEqual(circle.center, [3, 3, 2])
  assert.equal(circle.radius, 1)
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
