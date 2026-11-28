import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcGeometry,
  circleCenter,
  curveLength,
  ellipseParams,
  emptyArchDocument,
  findGeoObject,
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
  assert.deepEqual(store.document.counters, { point: 7, curve: 4, surface: 0 })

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
