import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcGeometry,
  circleCenter,
  curveLength,
  ellipseParams,
  effectiveGeoStyle,
  emptyArchDocument,
  findGeoObject,
  findLayer,
  isObjectLocked,
  isObjectVisible,
  lineEndpoints,
  parseArchDocument,
  sampleCurve,
  serializeArchDocument,
  splineFitPoints,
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
  assert.deepEqual(document.counters, { point: 4, curve: 2, surface: 1, layer: 1 })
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
  assert.deepEqual(store.document.counters, { point: 2, curve: 0, surface: 0, layer: 1 })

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
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }],
    // 计数器落后于实际对象：下一次生成的 id 会与已有 pt-1 重复。
    counters: { point: 0, curve: 0, surface: 0, layer: 1 },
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

  store.updatePolyline(polyline, { points: [p2, p3, p1], closed: true })
  def = findGeoObject(store.document, polyline)
  assert.ok(def)
  if (def.kind === 'polyline') {
    assert.equal(def.closed, true)
    assert.deepEqual(def.points, [p2, p3, p1])
  }
  store.undo()
  def = findGeoObject(store.document, polyline)
  assert.ok(def)
  if (def.kind === 'polyline') {
    assert.equal(def.closed, false)
    assert.deepEqual(def.points, [p1, p2])
  }
})

function closeTo(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

test('创建曲线族：共用 curve 计数器，法向按原值保存', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const fit1 = store.createPoint([2, 1, 0])
  const fit2 = store.createPoint([3, 1, 0])
  const fit3 = store.createPoint([4, 1, 0])

  const circle = store.createCircle(center, [0, 0, 2], 2, { name: '圆' })
  const arc = store.createArc(start, through, end)
  const ellipse = store.createEllipse(center, [0, 0, 1], 4, 2, 0)
  const spline = store.createSpline([fit1, fit2, fit3], false)
  assert.deepEqual([circle, arc, ellipse, spline], ['cv-1', 'cv-2', 'cv-3', 'cv-4'])
  assert.deepEqual(store.document.counters, { point: 7, curve: 4, surface: 0, layer: 1 })

  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef && circleDef.kind === 'circle')
  // 文档存原始法向，不在这里归一：读取几何时再归一，保存不会被悄悄改写。
  assert.deepEqual(circleDef.normal, [0, 0, 2])
  assert.deepEqual(circleDef.style, { name: '圆' })
  const ellipseDef = findGeoObject(store.document, ellipse)
  assert.ok(ellipseDef && ellipseDef.kind === 'ellipse')
  assert.equal(ellipseDef.rotation, 0)
  const splineDef = findGeoObject(store.document, spline)
  assert.ok(splineDef && splineDef.kind === 'spline')
  assert.deepEqual(splineDef.fitPoints, [fit1, fit2, fit3])
  assert.equal(store.history.undoLabel, '创建样条')
})

test('曲线长度与采样：圆周、弧长、椭圆近似、样条过点', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const fit1 = store.createPoint([2, 1, 0])
  const fit2 = store.createPoint([3, 1, 0])
  const fit3 = store.createPoint([4, 1, 0])
  const circle = store.createCircle(center, [0, 0, 1], 2)
  const arc = store.createArc(start, through, end)
  const ellipse = store.createEllipse(center, [0, 0, 1], 4, 2)
  const spline = store.createSpline([fit1, fit2, fit3])

  const document = store.document
  const circleDef = findGeoObject(document, circle)
  const arcDef = findGeoObject(document, arc)
  const ellipseDef = findGeoObject(document, ellipse)
  const splineDef = findGeoObject(document, spline)
  assert.ok(circleDef && arcDef && ellipseDef && splineDef)

  closeTo(curveLength(document, circleDef) ?? Number.NaN, 4 * Math.PI)
  closeTo(curveLength(document, arcDef) ?? Number.NaN, Math.PI)
  closeTo(curveLength(document, ellipseDef) ?? Number.NaN, 19.37689643226017, 1e-9)
  closeTo(curveLength(document, splineDef) ?? Number.NaN, 2)

  assert.equal(sampleCurve(document, circleDef).length, 65)
  assert.ok(sampleCurve(document, arcDef).length >= 9)
  assert.ok(sampleCurve(document, splineDef).length > 9)
  const geometry = arcGeometry(document, arcDef)
  assert.ok(geometry)
  closeTo(geometry.sweep, Math.PI)
})

test('更新曲线：引用/半径/长短轴/拟合点，undo 全量恢复', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const moved = store.createPoint([1, 1, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const fit1 = store.createPoint([2, 1, 0])
  const fit2 = store.createPoint([3, 1, 0])
  const fit3 = store.createPoint([4, 1, 0])
  const circle = store.createCircle(center, [0, 0, 1], 2)
  const arc = store.createArc(start, through, end)
  const ellipse = store.createEllipse(center, [0, 0, 1], 4, 2)
  const spline = store.createSpline([fit1, fit2, fit3])
  const before = serializeArchDocument(store.document)

  store.updateCircle(circle, { center: moved, normal: [0, 0, 5], radius: 3 })
  store.updateArc(arc, { through: moved })
  store.updateEllipse(ellipse, { majorRadius: 5, rotation: 0.5 })
  store.updateSpline(spline, { fitPoints: [fit3, fit2, fit1] })

  let circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef && circleDef.kind === 'circle')
  assert.deepEqual(circleCenter(store.document, circleDef), [1, 1, 0])
  assert.deepEqual(circleDef.normal, [0, 0, 5])
  assert.equal(circleDef.radius, 3)
  let ellipseDef = findGeoObject(store.document, ellipse)
  assert.ok(ellipseDef && ellipseDef.kind === 'ellipse')
  assert.equal(ellipseDef.majorRadius, 5)
  closeTo(ellipseParams(store.document, ellipseDef)?.rotation ?? Number.NaN, 0.5)
  let splineDef = findGeoObject(store.document, spline)
  assert.ok(splineDef && splineDef.kind === 'spline')
  assert.deepEqual(splineFitPoints(store.document, splineDef), [
    [4, 1, 0],
    [3, 1, 0],
    [2, 1, 0],
  ])

  // 四次更新 = 四条 undo；全部撤掉后回到创建前的快照。
  for (let index = 0; index < 4; index += 1) store.undo()
  assert.equal(serializeArchDocument(store.document), before)

  // kind 不匹配仍报 geo-not-found，而不是“更新了别的对象”。
  const line = store.createLine(start, end)
  expectStoreError(() => store.updateCircle(line, { radius: 1 }), 'geo-not-found')
  expectStoreError(() => store.updateArc(circle, { through: end }), 'geo-not-found')
  expectStoreError(() => store.updateEllipse(circle, { majorRadius: 1 }), 'geo-not-found')
  expectStoreError(() => store.updateSpline(circle, { closed: true }), 'geo-not-found')
})

test('移动被曲线引用的点：圆/弧/椭圆/样条跟随；删除保护与 force 级联', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const fit = store.createPoint([2, 1, 0])
  const circle = store.createCircle(center, [0, 0, 1], 2)
  const arc = store.createArc(start, through, end)
  const spline = store.createSpline([center, fit, end])

  store.updatePoint(center, { point: [5, 5, 5] })
  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef)
  assert.deepEqual(circleCenter(store.document, circleDef), [5, 5, 5])
  store.updatePoint(through, { point: [0, 2, 0] })
  const arcDef = findGeoObject(store.document, arc)
  assert.ok(arcDef)
  const geometry = arcGeometry(store.document, arcDef)
  assert.ok(geometry)
  // start(1,0)、through(0,2)、end(-1,0) 的外心：1+y² = (2−y)² → y = 0.75。
  closeTo(geometry.center[0], 0)
  closeTo(geometry.center[1], 0.75)
  closeTo(geometry.center[2], 0)

  // 删除被圆/样条引用的点 → 409 语义（geo-in-use + referrers），零写入。
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history
  const error = expectStoreError(() => store.deleteObject(center), 'geo-in-use')
  assert.deepEqual(error.referrers?.map((object) => object.id), [circle, spline])
  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)

  const deleted = store.deleteObject(center, { force: true })
  assert.deepEqual(new Set(deleted.deleted), new Set([circle, spline, center]))
  assert.equal(findGeoObject(store.document, circle), undefined)
  assert.equal(findGeoObject(store.document, spline), undefined)
  assert.equal(findGeoObject(store.document, center), undefined)

  store.undo()
  assert.ok(findGeoObject(store.document, center))
  assert.ok(findGeoObject(store.document, circle))
  assert.ok(findGeoObject(store.document, spline))
})

test('曲线非法写入零写入：闭合折线 <3、零法向、零半径、共线弧、长短轴写反、样条点数不足', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const p3 = store.createPoint([2, 0, 0])
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const polylineError = expectStoreError(
    () => store.createPolyline([p1, p2], true),
    'geo-invalid-document',
  )
  assert.ok(polylineError.issues?.some((issue) => issue.code === 'geo-polyline-too-short'))

  const circleError = expectStoreError(
    () => store.createCircle(p1, [0, 0, 0], 1),
    'geo-invalid-document',
  )
  assert.ok(circleError.issues?.some((issue) => issue.code === 'geo-circle-invalid'))
  expectStoreError(() => store.createCircle(p1, [0, 0, 1], 0), 'geo-invalid-document')

  const arcError = expectStoreError(() => store.createArc(p1, p2, p3), 'geo-invalid-document')
  assert.ok(arcError.issues?.some((issue) => issue.code === 'geo-arc-invalid'))
  expectStoreError(() => store.createArc(p1, p1, p2), 'geo-invalid-document')

  const ellipseError = expectStoreError(
    () => store.createEllipse(p1, [0, 0, 1], 1, 2),
    'geo-invalid-document',
  )
  assert.ok(ellipseError.issues?.some((issue) => issue.code === 'geo-ellipse-invalid'))

  const splineError = expectStoreError(
    () => store.createSpline([p1], false),
    'geo-invalid-document',
  )
  assert.ok(splineError.issues?.some((issue) => issue.code === 'geo-spline-invalid'))
  expectStoreError(() => store.createSpline([p1, p2], true), 'geo-invalid-document')

  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
})

test('曲线保存/重开：id 稳定、计数器继续、引用不丢', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const circle = store.createCircle(center, [0, 0, 1], 2)
  const arc = store.createArc(start, through, end)
  const ellipse = store.createEllipse(center, [0, 0, 1], 4, 2, 0.25)
  const spline = store.createSpline([start, through, end])

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(reopened.document, store.document)
  assert.equal(reopened.createCircle(center, [0, 0, 1], 1), 'cv-5')
  assert.deepEqual(findGeoObject(reopened.document, circle)?.kind, 'circle')
  assert.deepEqual(findGeoObject(reopened.document, arc)?.kind, 'arc')
  assert.deepEqual(findGeoObject(reopened.document, ellipse)?.kind, 'ellipse')
  assert.deepEqual(findGeoObject(reopened.document, spline)?.kind, 'spline')

  // 更新后保存再打开，id 仍然稳定。
  reopened.updateCircle(circle, { radius: 3 })
  const parsedAgain = parseArchDocument(JSON.parse(serializeArchDocument(reopened.document)))
  assert.equal(parsedAgain.ok, true)
  if (!parsedAgain.ok) return
  const reopenedAgain = new GeoStore(parsedAgain.document)
  const circleDef = findGeoObject(reopenedAgain.document, circle)
  assert.ok(circleDef && circleDef.kind === 'circle')
  assert.equal(circleDef.radius, 3)
})

test('图层 CRUD：默认字段、id/计数器、更新与当前层，一次写一条 undo', () => {
  const store = new GeoStore()
  const initial = store.document
  assert.equal(initial.version, 2)
  assert.equal(initial.layers.length, 1)
  assert.deepEqual(initial.layers[0], {
    id: 'ly-1',
    name: '默认图层',
    visible: true,
    locked: false,
    order: 0,
  })
  assert.equal(initial.currentLayerId, 'ly-1')

  const wall = store.createLayer({ name: '墙体', color: '#112233' })
  assert.equal(wall, 'ly-2')
  assert.equal(store.document.counters.layer, 2)
  assert.deepEqual(findLayer(store.document, wall), {
    id: 'ly-2',
    name: '墙体',
    color: '#112233',
    visible: true,
    locked: false,
    order: 1,
  })

  store.updateLayer(wall, { name: '承重墙', color: '#AABBCC', visible: false, locked: true, order: 5 })
  assert.deepEqual(findLayer(store.document, wall), {
    id: 'ly-2',
    name: '承重墙',
    color: '#AABBCC',
    visible: false,
    locked: true,
    order: 5,
  })
  assert.equal(store.history.undoLabel, '更新图层')

  store.setCurrentLayer(wall)
  assert.equal(store.document.currentLayerId, wall)
  assert.equal(store.history.depth, 3)

  // 每次公开写 = 一条 undo；撤销后图层与当前层逐一还原。
  store.undo()
  assert.equal(store.document.currentLayerId, 'ly-1')
  store.undo()
  assert.deepEqual(findLayer(store.document, wall), {
    id: 'ly-2',
    name: '墙体',
    color: '#112233',
    visible: true,
    locked: false,
    order: 1,
  })
  store.undo()
  assert.equal(findLayer(store.document, wall), undefined)
  assert.equal(store.document.counters.layer, 1)

  store.redo()
  assert.equal(findLayer(store.document, 'ly-2')?.name, '墙体')
  assert.equal(store.document.counters.layer, 2)
})

test('图层非法写：重名（不区分大小写）/颜色/父环/未知层，零写入', () => {
  const store = new GeoStore()
  store.createLayer({ name: '墙体' })
  store.updateLayer('ly-2', { parentId: 'ly-1' })
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const duplicate = expectStoreError(
    () => store.createLayer({ name: '墙体' }),
    'geo-layer-name-duplicate',
  )
  assert.match(duplicate.message, /重复/)
  // 重名判定不区分大小写（默认层是中文名，另建英文层来锁大小写语义）。
  store.createLayer({ name: 'Wall' })
  expectStoreError(() => store.createLayer({ name: 'WALL' }), 'geo-layer-name-duplicate')

  const badName = expectStoreError(() => store.createLayer({ name: '' }), 'geo-layer-invalid')
  assert.match(badName.message, /name/)
  expectStoreError(() => store.createLayer({ name: 'x'.repeat(65) }), 'geo-layer-invalid')
  expectStoreError(
    () => store.createLayer({ name: 'DEFAULT', color: '#fff' }),
    'geo-layer-invalid',
  )
  expectStoreError(
    () => store.createLayer({ name: '墙体', color: '#112233' }),
    'geo-layer-name-duplicate',
  )
  // 父层不存在：直接 404 语义，而不是“文档坏了”。
  expectStoreError(
    () => store.createLayer({ name: '楼板', parentId: 'ly-9' }),
    'geo-layer-not-found',
  )
  // 自指 / 成环。
  expectStoreError(() => store.updateLayer('ly-2', { parentId: 'ly-2' }), 'geo-layer-cycle')
  expectStoreError(() => store.updateLayer('ly-1', { parentId: 'ly-2' }), 'geo-layer-cycle')
  expectStoreError(() => store.updateLayer('ly-9', { name: 'x' }), 'geo-layer-not-found')
  expectStoreError(() => store.setCurrentLayer('ly-9'), 'geo-layer-not-found')

  // 失败的写不落文档、不占历史；上面只成功了一条 createLayer('Wall')。
  assert.equal(findLayer(store.document, 'ly-2')?.parentId, 'ly-1')
  assert.equal(findLayer(store.document, 'ly-3')?.name, 'Wall')
  assert.equal(store.history.depth, historyBefore.depth + 1)
  // 失败的 createLayer 不会把 ly-3 写进去（编号也不回退，下次仍是 ly-4）。
  assert.equal(serializeArchDocument(store.document).includes('"ly-4"'), false)
  assert.ok(before.includes('"ly-2"'))
})

test('当前层新建对象归属；assignLayer 批量改层且一条 undo', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const line = store.createLine(p1, p2)
  // 默认层：全部新对象进 ly-1。
  assert.ok(store.document.objects.every((object) => object.layerId === 'ly-1'))

  const wall = store.createLayer({ name: '墙体' })
  store.setCurrentLayer(wall)
  const p3 = store.createPoint([2, 0, 0])
  const circle = store.createCircle(p1, [0, 0, 1], 1)
  assert.equal(findGeoObject(store.document, p3)?.layerId, wall)
  assert.equal(findGeoObject(store.document, circle)?.layerId, wall)

  const depthBefore = store.history.depth
  // 重复 id 去重；返回按入参顺序。
  const assigned = store.assignLayer([p1, p2, p1, circle], wall)
  assert.deepEqual(assigned, [p1, p2, circle])
  assert.equal(findGeoObject(store.document, p1)?.layerId, wall)
  assert.equal(findGeoObject(store.document, p2)?.layerId, wall)
  assert.equal(findGeoObject(store.document, line)?.layerId, 'ly-1')
  assert.equal(store.history.depth, depthBefore + 1, '一次 assign 只占一条 undo')

  store.undo()
  assert.equal(findGeoObject(store.document, p1)?.layerId, 'ly-1')
  assert.equal(findGeoObject(store.document, circle)?.layerId, wall)

  // 空列表是幂等空操作：不写文档、不占历史。
  const depthNow = store.history.depth
  assert.deepEqual(store.assignLayer([], wall), [])
  assert.equal(store.history.depth, depthNow)

  expectStoreError(() => store.assignLayer([p1], 'ly-9'), 'geo-layer-not-found')
  expectStoreError(() => store.assignLayer(['pt-99'], wall), 'geo-not-found')
})

test('删除图层：last / current / in-use / moveTo；子层提升父级；一条 undo', () => {
  const store = new GeoStore()
  // 只有默认层时：last 优先于 current。
  expectStoreError(() => store.deleteLayer('ly-1'), 'geo-layer-last')
  expectStoreError(() => store.deleteLayer('ly-9'), 'geo-layer-not-found')

  const wall = store.createLayer({ name: '墙体' })
  // 墙体本身挂在默认层下：删墙体时，子层楼板应提升到默认层。
  store.updateLayer(wall, { parentId: 'ly-1' })
  const slab = store.createLayer({ name: '楼板', parentId: wall })
  // 当前仍是默认层；删默认层会同时满足 last? 不，有三层。
  expectStoreError(() => store.deleteLayer('ly-1'), 'geo-layer-current')

  // 在墙体上放对象；删层前把当前层切走，才会命中“层上还有对象”。
  store.setCurrentLayer(wall)
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  store.setCurrentLayer('ly-1')
  const inUse = expectStoreError(() => store.deleteLayer(wall), 'geo-layer-in-use')
  assert.equal(inUse.layerId, wall)
  assert.deepEqual(inUse.objectIds, [p1, p2])

  // moveTo 不能是被删层、不能不存在。
  expectStoreError(() => store.deleteLayer(wall, { moveTo: wall }), 'geo-layer-invalid')
  expectStoreError(() => store.deleteLayer(wall, { moveTo: 'ly-9' }), 'geo-layer-not-found')

  // 删墙体：对象迁到楼板，楼板（原 parentId=墙体）提升到墙体的父级（默认层）。
  const depthBefore = store.history.depth
  const result = store.deleteLayer(wall, { moveTo: slab })
  assert.equal(result.deleted, wall)
  assert.deepEqual(result.moved, [p1, p2])
  assert.equal(findLayer(store.document, wall), undefined)
  assert.equal(findGeoObject(store.document, p1)?.layerId, slab)
  assert.equal(findLayer(store.document, slab)?.parentId, 'ly-1')
  assert.equal(store.history.depth, depthBefore + 1)

  store.undo()
  assert.ok(findLayer(store.document, wall))
  assert.equal(findGeoObject(store.document, p1)?.layerId, wall)
  assert.equal(findLayer(store.document, slab)?.parentId, wall)

  // 删除没有对象的层：不需要 moveTo。
  store.setCurrentLayer('ly-1')
  const emptyDelete = store.deleteLayer(slab)
  assert.deepEqual(emptyDelete.moved, [])
  assert.equal(findLayer(store.document, slab), undefined)
  // 图层编号不回收：下一次仍从 ly-4 开始（已有 ly-1/ly-2/ly-3 用过）。
  assert.equal(store.createLayer({ name: '新层' }), 'ly-4')
})

test('ByLayer：图层隐藏/锁定/颜色经 store 生效，对象级覆盖不能“打开”隐藏层', () => {
  const store = new GeoStore()
  const wall = store.createLayer({ name: '墙体', color: '#112233' })
  store.setCurrentLayer(wall)
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0], { color: '#ff8800', locked: true })
  let def1 = findGeoObject(store.document, p1)
  let def2 = findGeoObject(store.document, p2)
  assert.ok(def1 && def2)
  assert.deepEqual(effectiveGeoStyle(store.document, def1), { visible: true, locked: false, color: '#112233' })
  assert.deepEqual(effectiveGeoStyle(store.document, def2), {
    visible: true,
    locked: true,
    color: '#ff8800',
  })

  store.updateLayer(wall, { visible: false })
  def1 = findGeoObject(store.document, p1)
  def2 = findGeoObject(store.document, p2)
  assert.ok(def1 && def2)
  assert.equal(isObjectVisible(store.document, def1), false)
  assert.equal(isObjectVisible(store.document, def2), false)
  store.updatePoint(p1, { style: { visible: true } })
  def1 = findGeoObject(store.document, p1)
  assert.ok(def1)
  assert.equal(isObjectVisible(store.document, def1), false, '对象不能把隐藏图层“打开”')

  store.updateLayer(wall, { visible: true, locked: true, color: '#445566' })
  def1 = findGeoObject(store.document, p1)
  def2 = findGeoObject(store.document, p2)
  assert.ok(def1 && def2)
  assert.equal(isObjectLocked(store.document, def1), true)
  assert.deepEqual(effectiveGeoStyle(store.document, def1), {
    visible: true,
    locked: true,
    color: '#445566',
  })
  assert.equal(effectiveGeoStyle(store.document, def2).color, '#ff8800')
})

test('图层保存/重开：v2 原样往返、计数器继续、v1 载入迁移', () => {
  const store = new GeoStore()
  store.createLayer({ name: '墙体', color: '#112233' })
  store.setCurrentLayer('ly-2')
  const p1 = store.createPoint([0, 0, 0])
  store.createLayer({ name: '楼板', parentId: 'ly-1' })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, store.document)
  assert.equal(parsed.document.version, 2)
  assert.equal(parsed.document.layers.length, 3)
  assert.equal(findGeoObject(parsed.document, p1)?.layerId, 'ly-2')

  const reopened = new GeoStore(parsed.document)
  assert.equal(reopened.createLayer({ name: '门窗' }), 'ly-4')

  // v1 文档载入：store 内部走 parseArchDocument 迁移为 v2。
  const v1 = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [{ kind: 'point', id: 'pt-1', point: [0, 0, 0] }],
    counters: { point: 1, curve: 0, surface: 0 },
  }
  // v1 已不是 ArchDocument 类型；测试故意从旧文件形状载入，断言迁移结果。
  store.load(v1 as unknown as ArchDocument)
  assert.equal(store.document.version, 2)
  assert.equal(store.document.layers.length, 1)
  assert.equal(store.document.currentLayerId, 'ly-1')
  assert.deepEqual(store.document.counters, { point: 1, curve: 0, surface: 0, layer: 1 })
  assert.equal(findGeoObject(store.document, 'pt-1')?.layerId, 'ly-1')
  assert.equal(store.history.depth, 0)
})
