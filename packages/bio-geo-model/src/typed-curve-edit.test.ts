/**
 * R4：类型化曲线的文档层编辑（shape 整条替换）。
 *
 * 覆盖：typed create 落盘、参数/拆分/反转结果写回、显式降级（arc→nurbs）
 * 仍共用 curve 计数器与 id、undo/redo、保存/重开（serialize + parse）保型。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  emptyArchDocument,
  parseArchDocument,
  serializeArchDocument,
} from '@building-in-one/bio-geo'
import { GeoStore, GeoStoreError } from './store.ts'

const LINE = { kind: 'line' as const, start: [0, 0, 0] as const, end: [3, 4, 0] as const }
const ARC = {
  kind: 'arc' as const,
  center: [0, 0, 0] as const,
  normal: [0, 0, 1] as const,
  radius: 2,
  startAngle: 0,
  endAngle: Math.PI / 2,
}
const ELLIPSE = {
  kind: 'ellipse' as const,
  center: [1, 2, 0] as const,
  normal: [0, 0, 1] as const,
  xAxis: [1, 0, 0] as const,
  majorRadius: 4,
  minorRadius: 2,
  startAngle: 0,
  endAngle: Math.PI * 2,
}
const POLYLINE = {
  kind: 'polyline' as const,
  vertices: [
    [0, 0, 0] as const,
    [2, 0, 0] as const,
    [2, 1, 0] as const,
  ],
  closed: false,
}
const POLYCURVE = {
  kind: 'polycurve' as const,
  segments: [LINE, ARC],
  continuity: 'g0' as const,
  closed: false,
}
const NURBS = {
  kind: 'nurbs-curve' as const,
  degree: 2,
  controlPoints: [
    [0, 0, 0] as const,
    [1, 1, 0] as const,
    [2, 0, 0] as const,
  ],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

test('六种类型化曲线可创建：落盘 kind/几何字段正确，计数器共用 curve', () => {
  const store = new GeoStore()
  const ids = store.createObjects([LINE, ARC, ELLIPSE, POLYLINE, POLYCURVE, NURBS])
  assert.equal(ids.length, 6)
  assert.deepEqual(
    store.documentRef.objects.map((object) => object.kind),
    ['line', 'arc', 'ellipse', 'polyline', 'polycurve', 'nurbs-curve'],
  )
  assert.equal(store.documentRef.counters.curve, 6)
  assert.equal(store.documentRef.version, 6)
  for (const id of ids) assert.match(id, /^cv-\d+$/)
})

test('shape 补丁：同类型参数编辑一条 undo；显式降级可跨曲线 kind', () => {
  const store = new GeoStore()
  const [lineId] = store.createObjects([LINE])
  if (lineId === undefined) throw new Error('创建直线失败')
  const before = store.history
  store.updateObjects([{ id: lineId, patch: { shape: { ...LINE, end: [6, 8, 0] } } }])
  const after = store.documentRef.objects[0]
  if (after === undefined) throw new Error('更新后对象缺失')
  assert.equal(after.kind, 'line')
  assert.deepEqual((after as typeof LINE).end, [6, 8, 0])
  assert.equal(store.history.depth, before.depth + 1)
  store.undo()
  assert.deepEqual((store.documentRef.objects[0] as typeof LINE).end, [3, 4, 0])
  store.redo()
  assert.deepEqual((store.documentRef.objects[0] as typeof LINE).end, [6, 8, 0])

  // 跨 kind：line → arc（同一 cv- id、计数器不变）。
  store.updateObjects([{ id: lineId, patch: { shape: ARC } }])
  const arcDef = store.documentRef.objects[0] as unknown as { kind: string; id: string }
  assert.equal(arcDef.kind, 'arc')
  assert.equal(arcDef.id, lineId)
  assert.equal(store.documentRef.counters.curve, 1)

  // 显式降级 arc → nurbs-curve（非等比缩放的落点）。
  store.updateObjects([{ id: lineId, patch: { shape: NURBS } }])
  const nurbsDef = store.documentRef.objects[0] as unknown as { kind: string; id: string }
  assert.equal(nurbsDef.kind, 'nurbs-curve')
  assert.equal(nurbsDef.id, lineId)
  assert.equal(store.documentRef.counters.curve, 1)
})

test('shape 补丁拒绝非曲线 kind / 非法几何；失败零写入', () => {
  const store = new GeoStore()
  const id = store.createObjects([LINE])[0]
  if (id === undefined) throw new Error('创建直线失败')
  const depth = store.history.depth
  assert.throws(
    () =>
      store.updateObjects([
        { id, patch: { shape: { kind: 'point', point: [0, 0, 0] } as never } },
      ]),
    (error) => error instanceof GeoStoreError && error.code === 'geo-invalid-patch',
  )
  assert.throws(
    () =>
      store.updateObjects([
        {
          id,
          patch: {
            shape: {
              kind: 'arc',
              center: [0, 0, 0],
              normal: [0, 0, 1],
              radius: -1,
              startAngle: 0,
              endAngle: 1,
            },
          },
        },
      ]),
  )
  assert.equal(store.documentRef.objects[0]?.kind, 'line')
  assert.equal(store.history.depth, depth)
})

test('保存/重开（v6 serialize→parse）保型：六种 kind 与几何字段不漂移', () => {
  const store = new GeoStore()
  store.createObjects([LINE, ARC, ELLIPSE, POLYLINE, POLYCURVE, NURBS])
  const text = serializeArchDocument(store.documentRef)
  const parsed = parseArchDocument(JSON.parse(text))
  assert.equal(parsed.ok, true)
  if (parsed.ok !== true) return
  assert.equal(parsed.document.version, 6)
  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(
    reopened.documentRef.objects.map((object) => object.kind),
    ['line', 'arc', 'ellipse', 'polyline', 'polycurve', 'nurbs-curve'],
  )
  // 二次序列化幂等：类型与几何没有“重开一次变一次”。
  const again = parseArchDocument(JSON.parse(serializeArchDocument(reopened.documentRef)))
  assert.equal(again.ok, true)
  if (again.ok === true) assert.deepEqual(again.document.objects, parsed.document.objects)
})

test('空文档契约不变：v6、默认层、计数器归零', () => {
  const document = emptyArchDocument()
  assert.equal(document.version, 6)
  assert.equal(document.objects.length, 0)
  assert.deepEqual(document.counters, {
    point: 0,
    curve: 0,
    surface: 0,
    mesh: 0,
    annotation: 0,
    block: 0,
    layer: 1,
  })
})
