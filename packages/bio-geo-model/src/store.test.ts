import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  emptyArchDocument,
  findGeoObject,
  lineEndpoints,
  parseArchDocument,
  serializeArchDocument,
  validateArchDocument,
} from '@zhuoju36/bio-geo'
import type { ArchDocument } from '@zhuoju36/bio-geo'

import { GeoStore, GeoStoreError } from './store.ts'
import type { GeoStoreErrorCode } from './store.ts'

function expectStoreError(action: () => void, code: GeoStoreErrorCode): GeoStoreError {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof GeoStoreError, `期望抛出 GeoStoreError(${code})`)
  assert.equal(caught.code, code)
  return caught
}

test('创建点/线/折线/面：id 前缀与递增', () => {
  const store = new GeoStore()
  const origin = store.createPoint([0, 0, 0])
  const u = store.createPoint([2, 0, 0])
  const v = store.createPoint([0, 4, 0])
  const end = store.createPoint([3, 4, 0])
  assert.equal(origin, 'pt-1')
  assert.equal(u, 'pt-2')
  assert.equal(v, 'pt-3')
  assert.equal(end, 'pt-4')

  const line = store.createLine(origin, end)
  assert.equal(line, 'cv-1')
  const polyline = store.createPolyline([origin, end, u], false)
  assert.equal(polyline, 'cv-2')
  const surface = store.createPlanarSurface(origin, u, v)
  assert.equal(surface, 'sf-1')

  const document = store.document
  assert.equal(document.format, 'bio-arch')
  assert.equal(document.units, 'm')
  assert.equal(document.objects.length, 7)
  assert.deepEqual(document.counters, { point: 4, curve: 2, surface: 1 })
})

test('更新点后引用它的线端点跟着变', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([3, 4, 0])
  const line = store.createLine(p1, p2)
  store.updatePoint(p1, { point: [0, 0, 5] })

  const def = findGeoObject(store.document, line)
  assert.ok(def)
  assert.equal(def.kind, 'line')
  assert.deepEqual(lineEndpoints(store.document, def), {
    start: [0, 0, 5],
    end: [3, 4, 0],
  })
  assert.equal(store.history.depth, 4)
  assert.equal(store.history.undoLabel, '更新点')
})

test('一次写操作一条 undo，undo/redo 全量恢复', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const line = store.createLine(p1, p2)
  assert.equal(store.history.depth, 3)

  const afterLine = serializeArchDocument(store.document)
  store.undo()
  assert.equal(store.history.depth, 2)
  assert.equal(store.history.canUndo, true)
  assert.equal(store.history.canRedo, true)
  assert.equal(store.history.redoLabel, '创建线')
  assert.equal(findGeoObject(store.document, line), undefined)
  assert.deepEqual(store.document.counters, { point: 2, curve: 0, surface: 0 })

  store.redo()
  assert.equal(store.history.depth, 3)
  assert.equal(serializeArchDocument(store.document), afterLine)

  store.undo()
  store.undo()
  assert.deepEqual(
    store.document.objects.map((object) => object.id),
    [p1],
  )
})

test('删除被引用点：geo-in-use 零写入；force 级联删除可一次撤销', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([3, 4, 0])
  const line = store.createLine(p1, p2)
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const error = expectStoreError(() => store.deleteObject(p1), 'geo-in-use')
  assert.equal(error.referrers?.length, 1)
  assert.equal(error.referrers?.[0]?.id, line)
  assert.match(error.message, /引用/)
  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
  assert.equal(store.history.depth, 3)

  const result = store.deleteObject(p1, { force: true })
  assert.deepEqual(new Set(result.deleted), new Set([line, p1]))
  assert.equal(findGeoObject(store.document, p1), undefined)
  assert.equal(findGeoObject(store.document, line), undefined)
  assert.equal(findGeoObject(store.document, p2) !== undefined, true)
  assert.equal(store.history.depth, 4)

  store.undo()
  assert.ok(findGeoObject(store.document, p1))
  assert.ok(findGeoObject(store.document, line))
  assert.equal(store.history.depth, 3)
})

test('非法写入抛错且文档/历史不变', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const p3 = store.createPoint([2, 0, 0])
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const lineError = expectStoreError(() => store.createLine(p1, p1), 'geo-invalid-document')
  assert.ok(lineError.issues?.some((issue) => issue.code === 'geo-line-degenerate'))
  const surfaceError = expectStoreError(
    () => store.createPlanarSurface(p1, p2, p3),
    'geo-invalid-document',
  )
  assert.ok(surfaceError.issues?.some((issue) => issue.code === 'geo-surface-degenerate'))
  expectStoreError(
    () => store.updatePoint(p1, { point: [Number.NaN, 0, 0] }),
    'geo-invalid-document',
  )
  expectStoreError(() => store.createPolyline([p1, p1]), 'geo-invalid-document')
  expectStoreError(() => store.updatePoint('pt-99', { point: [0, 0, 0] }), 'geo-not-found')

  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
  assert.equal(store.history.depth, 3)
})

test('重复 id 的写入被拒绝且零写入', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [{ kind: 'point', id: 'pt-1', point: [0, 0, 0] }],
    // 计数器落后于实际对象：下一次生成的 id 会与已有 pt-1 重复。
    counters: { point: 0, curve: 0, surface: 0 },
  }
  assert.deepEqual(validateArchDocument(document), [])
  const store = new GeoStore(document)
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const error = expectStoreError(() => store.createPoint([1, 1, 1]), 'geo-invalid-document')
  assert.ok(error.issues?.some((issue) => issue.code === 'geo-duplicate-id'))
  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
  assert.equal(store.history.depth, 0)
})

test('load 校验、替换与清空历史', () => {
  const store = new GeoStore()
  store.createPoint([0, 0, 0])
  assert.equal(store.history.depth, 1)

  store.load(emptyArchDocument())
  assert.equal(store.history.depth, 0)
  assert.equal(store.history.canUndo, false)
  assert.equal(store.document.objects.length, 0)

  store.createPoint([1, 0, 0])
  const bad = { ...emptyArchDocument(), format: 'wrong' } as unknown as ArchDocument
  const before = serializeArchDocument(store.document)
  expectStoreError(() => store.load(bad), 'geo-invalid-document')
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, 1)
  assert.equal(store.document.objects.length, 1)
})

test('序列化 → parse → 新 store：id/计数器/引用稳定', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0], { name: 'A', color: '#ff8800' })
  const p2 = store.createPoint([2, 0, 0])
  const line = store.createLine(p1, p2)
  store.updatePoint(p2, { style: { locked: true } })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return

  const restored = new GeoStore(parsed.document)
  assert.deepEqual(restored.document, store.document)
  assert.equal(restored.document.counters.point, 2)
  assert.equal(restored.document.counters.curve, 1)
  assert.equal(restored.createPoint([4, 0, 0]), 'pt-3')
  assert.equal(restored.createLine(p1, p2), 'cv-2')
  assert.equal(findGeoObject(restored.document, line)?.kind, 'line')
  assert.deepEqual(findGeoObject(restored.document, p1)?.style, {
    name: 'A',
    color: '#ff8800',
  })
  assert.deepEqual(findGeoObject(restored.document, p2)?.style, { locked: true })
})

test('历史深度上限 100', () => {
  const store = new GeoStore()
  for (let index = 0; index < 101; index += 1) store.createPoint([index, 0, 0])
  assert.equal(store.history.depth, 100)
  assert.equal(store.document.objects.length, 101)

  for (let index = 0; index < 100; index += 1) store.undo()
  assert.equal(store.history.depth, 0)
  assert.equal(store.history.canUndo, false)
  assert.equal(store.document.objects.length, 1)
})

test('undo 后再写操作清空 redo', () => {
  const store = new GeoStore()
  store.createPoint([0, 0, 0])
  store.createPoint([1, 0, 0])
  store.undo()
  assert.equal(store.history.canRedo, true)
  assert.equal(store.history.redoLabel, '创建点')

  const p3 = store.createPoint([2, 0, 0])
  assert.equal(store.history.canRedo, false)
  assert.equal(store.history.redoLabel, undefined)
  assert.equal(p3, 'pt-2')
})

test('样式补丁合并、document 深拷贝、空样式不落键', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([1, 2, 3], { name: 'A', color: '#fff' })
  store.updatePoint(p1, { style: { visible: false } })
  assert.deepEqual(findGeoObject(store.document, p1)?.style, {
    name: 'A',
    color: '#fff',
    visible: false,
  })

  const snapshot = store.document
  const first = snapshot.objects[0]
  assert.ok(first !== undefined)
  if (first.kind === 'point') {
    first.point = [9, 9, 9]
    first.style = { name: '被外部修改' }
  }
  const reread = store.document.objects[0]
  assert.ok(reread !== undefined)
  if (reread.kind === 'point') {
    assert.deepEqual(reread.point, [1, 2, 3])
    assert.equal(reread.style?.name, 'A')
  }
  assert.notEqual(store.toJSON(), store.document)

  const plainStore = new GeoStore()
  const plain = plainStore.createPoint([0, 0, 0], {})
  assert.equal(findGeoObject(plainStore.document, plain)?.style, undefined)
})

test('更新引用与闭合标记，undo 恢复', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const p3 = store.createPoint([0, 1, 0])
  const line = store.createLine(p1, p2)
  const polyline = store.createPolyline([p1, p2], false)

  store.updateLine(line, { end: p3 })
  let def = findGeoObject(store.document, line)
  assert.ok(def)
  assert.deepEqual(lineEndpoints(store.document, def), {
    start: [0, 0, 0],
    end: [0, 1, 0],
  })

  store.updatePolyline(polyline, { points: [p2, p3], closed: true })
  def = findGeoObject(store.document, polyline)
  assert.ok(def)
  if (def.kind === 'polyline') {
    assert.equal(def.closed, true)
    assert.deepEqual(def.points, [p2, p3])
  }
  store.undo()
  def = findGeoObject(store.document, polyline)
  assert.ok(def)
  if (def.kind === 'polyline') assert.equal(def.closed, false)
})
