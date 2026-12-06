/**
 * R4：类型化曲线的 HTTP 契约（demo geo-api）。
 *
 * 锁的是 R4 新开放的写入面：
 *  - `POST /api/geo/objects` 可直建 line/arc/ellipse/polyline/polycurve；
 *  - `POST /api/geo/update` 接受整条 `shape`（同类型参数编辑 + 显式降级 NURBS）；
 *  - 字段形状错误 400、几何退化 422、失败零写入；
 *  - polycurve 不能嵌套 polycurve。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { ArchDocument } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

const tempDirs: string[] = []

function makeService(): { dir: string; service: GeoService } {
  const dir = mkdtempSync(join(tmpdir(), 'r4-typed-geo-api-'))
  tempDirs.push(dir)
  return { dir, service: createGeoService({ dataDir: dir }) }
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function documentOf(response: GeoApiResponse): ArchDocument {
  return (response.body as { document: ArchDocument }).document
}

function historyOf(response: GeoApiResponse): { depth: number } {
  return (response.body as { history: { depth: number } }).history
}

function errorCode(response: GeoApiResponse): string | undefined {
  return (response.body as { error?: { code?: string } }).error?.code
}

function errorField(response: GeoApiResponse): string | undefined {
  return (response.body as { error?: { field?: string } }).error?.field
}

const LINE = { kind: 'line', start: [0, 0, 0], end: [3, 4, 0] }
const ARC = {
  kind: 'arc',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI / 2,
}
const ELLIPSE = {
  kind: 'ellipse',
  center: [1, 2, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  majorRadius: 4,
  minorRadius: 2,
  startAngle: 0,
  endAngle: Math.PI * 2,
}
const POLYLINE = {
  kind: 'polyline',
  vertices: [[0, 0, 0], [2, 0, 0], [2, 1, 0]],
  closed: false,
}
const POLYCURVE = {
  kind: 'polycurve',
  segments: [LINE, ARC],
  continuity: 'g0',
  closed: false,
}

test('typed create：五种类型化曲线都能直建并落盘为对应 kind', () => {
  const { service } = makeService()
  const created = []
  for (const spec of [LINE, ARC, ELLIPSE, POLYLINE, POLYCURVE]) {
    const response = service.create(spec)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    created.push(response.body.id)
  }
  const document = documentOf(service.state())
  assert.deepEqual(
    document.objects.map((object) => object.kind),
    ['line', 'arc', 'ellipse', 'polyline', 'polycurve'],
  )
  assert.equal(document.version, 6)
  assert.equal(document.counters.curve, 5)
  assert.deepEqual(
    document.objects.map((object) => object.id),
    created,
  )
})

test('typed patch：整条 shape 更新同类型参数，一条 undo；undo/redo 保型', () => {
  const { service } = makeService()
  const lineId = service.create(LINE).body.id
  const depth = historyOf(service.state()).depth
  const updated = service.update({
    id: lineId,
    patch: { shape: { ...LINE, end: [6, 8, 0] } },
  })
  assert.equal(updated.status, 200)
  assert.equal(historyOf(service.state()).depth, depth + 1)
  let line = documentOf(service.state()).objects[0]
  assert.equal(line?.kind, 'line')
  assert.deepEqual((line as unknown as { end: readonly number[] }).end, [6, 8, 0])

  const undone = service.undo()
  assert.equal(undone.status, 200)
  line = documentOf(service.state()).objects[0]
  assert.deepEqual((line as unknown as { end: readonly number[] }).end, [3, 4, 0])
  const redone = service.redo()
  assert.equal(redone.status, 200)
  line = documentOf(service.state()).objects[0]
  assert.deepEqual((line as unknown as { end: readonly number[] }).end, [6, 8, 0])
})

test('typed patch：显式降级 arc→nurbs 保留 id 与 curve 计数器；后续仍可编辑', () => {
  const { service } = makeService()
  const arcId = service.create(ARC).body.id
  const nurbs = {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [[2, 0, 0], [2, 2, 0], [0, 2, 0]],
    weights: [1, Math.SQRT1_2, 1],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }
  const downgraded = service.update({ id: arcId, patch: { shape: nurbs } })
  assert.equal(downgraded.status, 200, JSON.stringify(downgraded.body))
  const document = documentOf(service.state())
  assert.equal(document.objects[0]?.kind, 'nurbs-curve')
  assert.equal(document.objects[0]?.id, arcId)
  assert.equal(document.counters.curve, 1)
})

test('typed patch 拒绝非曲线 shape / 未知字段 / 缺字段：400 且零写入', () => {
  const { service } = makeService()
  const lineId = service.create(LINE).body.id
  const depth = historyOf(service.state()).depth

  const nonCurve = service.update({
    id: lineId,
    patch: { shape: { kind: 'point', point: [0, 0, 0] } },
  })
  assert.equal(nonCurve.status, 400)
  assert.equal(errorField(nonCurve), 'patch.shape.kind')

  const unknown = service.update({
    id: lineId,
    patch: { shape: { ...LINE, through: [1, 1, 0] } },
  })
  assert.equal(unknown.status, 400)
  assert.equal(errorField(unknown), 'patch.shape.through')

  const missing = service.update({
    id: lineId,
    patch: { shape: { kind: 'line', start: [0, 0, 0] } },
  })
  assert.equal(missing.status, 400)
  assert.equal(errorField(missing), 'patch.shape.end')

  const degenerate = service.update({
    id: lineId,
    patch: { shape: { kind: 'line', start: [1, 1, 1], end: [1, 1, 1] } },
  })
  assert.equal(degenerate.status, 422)
  assert.match(errorCode(degenerate) ?? '', /geo-invalid-document/)

  assert.equal((documentOf(service.state()).objects[0] as unknown as { end: readonly number[] }).end[0], 3)
  assert.equal(historyOf(service.state()).depth, depth)
})

test('polycurve：段类型合法；嵌套 polycurve 被 400 拒绝', () => {
  const { service } = makeService()
  const nested = service.create({
    ...POLYCURVE,
    segments: [LINE, POLYCURVE],
  })
  assert.equal(nested.status, 400)
  assert.match(errorField(nested) ?? '', /segments\[1\]/)
  assert.equal(documentOf(service.state()).objects.length, 0)
})
