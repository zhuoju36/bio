import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  arcToNurbs,
  circleToNurbs,
  curveLength,
  classifyNurbsCurve,
  decodeMeshDef,
  decodeMeshQuad,
  documentBounds,
  ellipseToNurbs,
  effectiveGeoStyle,
  emptyArchDocument,
  findGeoObject,
  findLayer,
  isObjectLocked,
  isObjectVisible,
  lineToNurbs,
  meshBounds,
  meshVolume,
  parseArchDocument,
  planeBasis,
  polylineToNurbs,
  refsOf,
  resolveCurveChain,
  resolveSurfaceChain,
  resolveSurfaceGeometry,
  sampleCurve,
  serializeArchDocument,
  splineToNurbs,
  TWO_PI,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCurvePrimitiveInput,
  GeoNurbsCurveDef,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoSurfaceOptions,
  Vec3,
} from '@building-in-one/bio-geo'

import { GeoStore, GeoStoreError } from './store.ts'
import type {
  CreateNurbsSurfaceInput,
  GeoPointInput,
  GeoStoreErrorCode,
} from './store.ts'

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

/* ─────────────────── 曲线旧 API 的测试替代 ───────────────────
 *
 * 曲线统一后 store 只保留 `createNurbsCurve` / `updateNurbsCurve`；旧
 * `createLine/createCircle/...` 参数形式已删除（无兼容）。测试用下面这些
 * 薄封装先调 `bio-geo` 的构造器拿到精确 NURBS，再走正规创建/更新入口，
 * 这样锁定的仍是产品路径（校验、计数器、undo），而不是测试自造的假对象。
 */

function pointValue(store: GeoStore, input: GeoPointInput): Vec3 {
  if (typeof input !== 'string') return input
  const object = findGeoObject(store.document, input)
  if (object === undefined || object.kind !== 'point') {
    throw new Error(`测试夹具：点 ${input} 不存在`)
  }
  return object.point
}

function nurbsDef(store: GeoStore, id: string): GeoNurbsCurveDef {
  const object = findGeoObject(store.document, id)
  assert.ok(object !== undefined && object.kind === 'nurbs-curve', `${id} 应是 nurbs-curve`)
  return object
}

function createShape(store: GeoStore, shape: GeoNurbsCurveShape, style?: GeoObjectDef['style']): string {
  return store.createNurbsCurve({
    degree: shape.degree,
    controlPoints: shape.controlPoints,
    ...(shape.weights === undefined ? {} : { weights: shape.weights }),
    knots: shape.knots,
    multiplicities: shape.multiplicities,
    periodic: shape.periodic,
    ...(style === undefined ? {} : { style }),
  })
}

function createLine(store: GeoStore, start: GeoPointInput, end: GeoPointInput, style?: GeoObjectDef['style']): string {
  const shape = lineToNurbs(pointValue(store, start), pointValue(store, end))
  assert.ok(shape !== undefined)
  return createShape(store, shape, style)
}

function createPolyline(
  store: GeoStore,
  points: readonly GeoPointInput[],
  closed = false,
  style?: GeoObjectDef['style'],
): string {
  const shape = polylineToNurbs(points.map((point) => pointValue(store, point)), closed)
  assert.ok(shape !== undefined)
  return createShape(store, shape, style)
}

function createCircle(
  store: GeoStore,
  center: GeoPointInput,
  normal: Vec3,
  radius: number,
  style?: GeoObjectDef['style'],
): string {
  const shape = circleToNurbs(pointValue(store, center), normal, radius)
  assert.ok(shape !== undefined)
  return createShape(store, shape, style)
}

function createEllipse(
  store: GeoStore,
  center: GeoPointInput,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation = 0,
  style?: GeoObjectDef['style'],
): string {
  const shape = ellipseToNurbs(pointValue(store, center), normal, majorRadius, minorRadius, rotation)
  assert.ok(shape !== undefined)
  return createShape(store, shape, style)
}

function createSpline(
  store: GeoStore,
  fitPoints: readonly GeoPointInput[],
  closed = false,
  style?: GeoObjectDef['style'],
): string {
  const shape = splineToNurbs(fitPoints.map((point) => pointValue(store, point)), closed)
  assert.ok(shape !== undefined)
  return createShape(store, shape, style)
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
function scale(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function wrapAngle(angle: number): number {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/** 三点 → 精确圆弧 NURBS（旧 createArc 的参数形式已删除，测试自算外心）。 */
function arcShape(start: Vec3, through: Vec3, end: Vec3): GeoNurbsCurveShape {
  const a = sub(through, start)
  const b = sub(end, start)
  const normal = cross(a, b)
  const normalLength = Math.hypot(normal[0], normal[1], normal[2])
  if (!(normalLength > 1e-12)) throw new Error('测试夹具：三点共线，无法构造圆弧')
  const unitNormal = scale(normal, 1 / normalLength)
  const a2 = dot(a, a)
  const b2 = dot(b, b)
  const center = add(
    start,
    scale(
      add(scale(cross(normal, a), b2), scale(cross(b, normal), a2)),
      1 / (2 * normalLength * normalLength),
    ),
  )
  const radius = Math.hypot(...sub(start, center))
  const { u, v } = planeBasis(unitNormal)
  const angleOf = (point: Vec3): number =>
    Math.atan2(dot(sub(point, center), v), dot(sub(point, center), u))
  const startAngle = angleOf(start)
  const endAngle = angleOf(end)
  const throughOffset = wrapAngle(angleOf(through) - startAngle)
  const sweep = wrapAngle(endAngle - startAngle)
  if (!(throughOffset > 0 && throughOffset < sweep)) {
    throw new Error('测试夹具：三点定弧的法向选择失败')
  }
  const shape = arcToNurbs(center, unitNormal, radius, startAngle, startAngle + sweep)
  assert.ok(shape !== undefined)
  return shape
}

function createArc(
  store: GeoStore,
  start: GeoPointInput,
  through: GeoPointInput,
  end: GeoPointInput,
  style?: GeoObjectDef['style'],
): string {
  return createShape(
    store,
    arcShape(pointValue(store, start), pointValue(store, through), pointValue(store, end)),
    style,
  )
}

function updateShape(
  store: GeoStore,
  id: string,
  shape: GeoNurbsCurveShape,
  style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style'],
): void {
  store.updateNurbsCurve(id, {
    degree: shape.degree,
    controlPoints: shape.controlPoints,
    ...(shape.weights === undefined ? {} : { weights: shape.weights }),
    knots: shape.knots,
    multiplicities: shape.multiplicities,
    periodic: shape.periodic,
    ...(style === undefined ? {} : { style }),
  })
}

/** 只把几何字段包成补丁（精确构造器的产物 → updateNurbsCurve 的入参）。 */
function nurbsGeometryPatch(shape: GeoNurbsCurveShape | undefined): {
  degree: number
  controlPoints: readonly Vec3[]
  weights?: readonly number[]
  knots: readonly number[]
  multiplicities: readonly number[]
  periodic: boolean
} {
  assert.ok(shape !== undefined)
  return {
    degree: shape.degree,
    controlPoints: shape.controlPoints,
    ...(shape.weights === undefined ? {} : { weights: shape.weights }),
    knots: shape.knots,
    multiplicities: shape.multiplicities,
    periodic: shape.periodic,
  }
}

function updateLine(
  store: GeoStore,
  id: string,
  patch: { start?: GeoPointInput; end?: GeoPointInput; style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style'] },
): void {
  const def = nurbsDef(store, id)
  const primitive = classifyNurbsCurve(def)
  const start =
    patch.start !== undefined
      ? pointValue(store, patch.start)
      : primitive?.kind === 'line'
        ? primitive.start
        : def.controlPoints[0]
  const end =
    patch.end !== undefined
      ? pointValue(store, patch.end)
      : primitive?.kind === 'line'
        ? primitive.end
        : def.controlPoints[def.controlPoints.length - 1]
  assert.ok(start !== undefined && end !== undefined)
  const shape = lineToNurbs(start, end)
  assert.ok(shape !== undefined)
  updateShape(store, id, shape, patch.style)
}

function updatePolyline(
  store: GeoStore,
  id: string,
  patch: {
    points?: readonly GeoPointInput[]
    closed?: boolean
    style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style']
  },
): void {
  const def = nurbsDef(store, id)
  const primitive = classifyNurbsCurve(def)
  const points =
    patch.points !== undefined
      ? patch.points.map((point) => pointValue(store, point))
      : primitive?.kind === 'polyline'
        ? primitive.vertices
        : def.controlPoints
  const closed = patch.closed ?? (primitive?.kind === 'polyline' ? primitive.closed : def.periodic)
  const shape = polylineToNurbs(points, closed)
  assert.ok(shape !== undefined)
  updateShape(store, id, shape, patch.style)
}

function updateCircle(
  store: GeoStore,
  id: string,
  patch: {
    center?: GeoPointInput
    normal?: Vec3
    radius?: number
    style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style']
  },
): void {
  const def = nurbsDef(store, id)
  const primitive = classifyNurbsCurve(def)
  assert.ok(primitive?.kind === 'arc')
  const shape = circleToNurbs(
    patch.center === undefined ? primitive.center : pointValue(store, patch.center),
    patch.normal ?? primitive.normal,
    patch.radius ?? primitive.radius,
  )
  assert.ok(shape !== undefined)
  updateShape(store, id, shape, patch.style)
}

function updateArc(
  store: GeoStore,
  id: string,
  patch: { start?: GeoPointInput; through?: GeoPointInput; end?: GeoPointInput; style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style'] },
): void {
  const def = nurbsDef(store, id)
  const primitive = classifyNurbsCurve(def)
  assert.ok(primitive?.kind === 'arc')
  const { u, v } = planeBasis(primitive.normal)
  const pointAt = (angle: number): Vec3 =>
    add(
      primitive.center,
      add(
        scale(u, primitive.radius * Math.cos(angle)),
        scale(v, primitive.radius * Math.sin(angle)),
      ),
    )
  const start = patch.start === undefined ? pointAt(primitive.startAngle) : pointValue(store, patch.start)
  const end = patch.end === undefined ? pointAt(primitive.endAngle) : pointValue(store, patch.end)
  const through = patch.through === undefined ? pointAt((primitive.startAngle + primitive.endAngle) / 2) : pointValue(store, patch.through)
  updateShape(store, id, arcShape(start, through, end), patch.style)
}

function updateEllipse(
  store: GeoStore,
  id: string,
  patch: {
    center?: GeoPointInput
    normal?: Vec3
    majorRadius?: number
    minorRadius?: number
    rotation?: number
    style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style']
  },
): void {
  const def = nurbsDef(store, id)
  const primitive = classifyNurbsCurve(def)
  assert.ok(primitive?.kind === 'ellipse')
  const { u, v } = planeBasis(primitive.normal)
  const rotation =
    patch.rotation ??
    Math.atan2(
      primitive.xAxis[0] * v[0] + primitive.xAxis[1] * v[1] + primitive.xAxis[2] * v[2],
      primitive.xAxis[0] * u[0] + primitive.xAxis[1] * u[1] + primitive.xAxis[2] * u[2],
    )
  const shape = ellipseToNurbs(
    patch.center === undefined ? primitive.center : pointValue(store, patch.center),
    patch.normal ?? primitive.normal,
    patch.majorRadius ?? primitive.majorRadius,
    patch.minorRadius ?? primitive.minorRadius,
    rotation,
  )
  assert.ok(shape !== undefined)
  updateShape(store, id, shape, patch.style)
}

function updateSpline(
  store: GeoStore,
  id: string,
  patch: { fitPoints?: readonly GeoPointInput[]; closed?: boolean; style?: Parameters<GeoStore['updateNurbsCurve']>[1]['style'] },
): void {
  const def = nurbsDef(store, id)
  // 样条没有类型化 kind（存储就是 nurbs-curve）：拟合点是每段 Bézier 端点，
  // 即每隔 degree(3) 个极点取一个。
  const fitPoints =
    patch.fitPoints === undefined
      ? def.controlPoints.filter((_, index) => index % 3 === 0)
      : patch.fitPoints.map((point) => pointValue(store, point))
  const shape = splineToNurbs(fitPoints, patch.closed ?? def.periodic)
  assert.ok(shape !== undefined)
  updateShape(store, id, shape, patch.style)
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

  const line = createLine(store, origin, end)
  assert.equal(line, 'cv-1')
  const polyline = createPolyline(store, [origin, end, u], false)
  assert.equal(polyline, 'cv-2')
  const surface = store.createPlanarSurface({ origin, u, v })
  assert.equal(surface, 'sf-1')

  const document = store.document
  assert.equal(document.format, 'bio-arch')
  assert.equal(document.units, 'm')
  // v4：旧三点定义的平面面在同一提交里追加一条 4 点闭合折线（曲面引用曲线）。
  assert.equal(document.objects.length, 8)
  assert.deepEqual(document.counters, { point: 4, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const planar = findGeoObject(document, surface)
  assert.ok(planar?.kind === 'planar-surface')
  const boundary = findGeoObject(document, planar.boundaries[0] ?? '')
  assert.ok(boundary?.kind === 'nurbs-curve')
  const boundaryShape = classifyNurbsCurve(boundary)
  assert.ok(boundaryShape?.kind === 'polyline')
  assert.equal(boundaryShape.closed, true)
  assert.deepEqual(boundaryShape.vertices, [
    [0, 0, 0],
    [2, 0, 0],
    [2, 4, 0],
    [0, 4, 0],
  ])
})

test('更新点不影响自带坐标的曲线（v3：曲线不再引用点）', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([3, 4, 0])
  const line = createLine(store, p1, p2)
  store.updatePoint(p1, { point: [0, 0, 5] })

  const def = findGeoObject(store.document, line)
  assert.ok(def)
  assert.equal(def.kind, 'nurbs-curve')
  // 线在创建时已经把点坐标快照进自身；移动点不会改线。
  const primitive = classifyNurbsCurve(def)
  assert.ok(primitive?.kind === 'line')
  assert.deepEqual(primitive.start, [0, 0, 0])
  assert.deepEqual(primitive.end, [3, 4, 0])
  assert.equal(store.history.depth, 4)
  assert.equal(store.history.undoLabel, '更新点')
})

test('一次写操作一条 undo，undo/redo 全量恢复', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const line = createLine(store, p1, p2)
  assert.equal(store.history.depth, 3)

  const afterLine = serializeArchDocument(store.document)
  store.undo()
  assert.equal(store.history.depth, 2)
  assert.equal(store.history.canUndo, true)
  assert.equal(store.history.canRedo, true)
  assert.equal(store.history.redoLabel, '创建 NURBS 曲线')
  assert.equal(findGeoObject(store.document, line), undefined)
  assert.deepEqual(store.document.counters, { point: 2, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })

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

test('删除点：曲线/曲面不再阻塞（曲面引用曲线）；注释与曲线引用仍保护', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([3, 4, 0])
  const p3 = store.createPoint([0, 4, 0])
  const line = createLine(store, p1, p2)
  const surface = store.createPlanarSurface({ origin: p1, u: p2, v: p3 })
  const dimension = store.createAnnotation({
    kind: 'linear-dimension',
    start: p1,
    end: p2,
    offset: [0, 0, 1],
  })
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  // 曲线自带坐标、曲面引用曲线：p1 只被尺寸引用。
  const error = expectStoreError(() => store.deleteObject(p1), 'geo-in-use')
  assert.deepEqual(
    new Set(error.referrers?.map((object) => object.id)),
    new Set([dimension]),
  )
  assert.match(error.message, /引用/)
  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)

  // force 级联只删真正引用它的注释；曲面与线保留。
  const result = store.deleteObject(p1, { force: true })
  assert.deepEqual(new Set(result.deleted), new Set([p1, dimension]))
  assert.equal(findGeoObject(store.document, p1), undefined)
  assert.equal(findGeoObject(store.document, line)?.kind, 'nurbs-curve')
  assert.equal(findGeoObject(store.document, surface)?.kind, 'planar-surface')
  assert.equal(findGeoObject(store.document, p2) !== undefined, true)
  assert.equal(store.history.depth, 7)

  store.undo()
  assert.ok(findGeoObject(store.document, p1))
  assert.ok(findGeoObject(store.document, line))
  assert.ok(findGeoObject(store.document, surface))
  assert.ok(findGeoObject(store.document, dimension))
  assert.equal(store.history.depth, 6)

  // 曲面的边界曲线仍受引用保护：删曲线必须先删曲面。
  const planar = findGeoObject(store.document, surface)
  assert.ok(planar?.kind === 'planar-surface')
  const boundary = planar.boundaries[0]
  assert.ok(boundary !== undefined)
  const curveError = expectStoreError(() => store.deleteObject(boundary), 'geo-in-use')
  assert.deepEqual(
    curveError.referrers?.map((referrer) => referrer.id),
    [surface],
  )
})

test('非法写入抛错且文档/历史不变', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const p3 = store.createPoint([2, 0, 0])
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  // 退化直线/折线在构造器层就返回 undefined（曲线统一后 store 不再接旧参数形式），
  // 测试只锁“能进入 store 的坏几何”仍被写闸门拒绝。
  const surfaceError = expectStoreError(
    () => store.createPlanarSurface({ origin: p1, u: p2, v: p3 }),
    'geo-invalid-document',
  )
  assert.ok(surfaceError.issues?.some((issue) => issue.code === 'geo-surface-degenerate'))
  expectStoreError(
    () => store.updatePoint(p1, { point: [Number.NaN, 0, 0] }),
    'geo-invalid-document',
  )
  expectStoreError(() => store.updatePoint('pt-99', { point: [0, 0, 0] }), 'geo-not-found')

  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
  assert.equal(store.history.depth, 3)
})

test('重复 id 的写入被拒绝且零写入', () => {
  const document: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] }],
    // 计数器落后于实际对象：下一次生成的 id 会与已有 pt-1 重复。
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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

test('replaceDocument：导入结果整体替换、清历史；非法文档零写入', () => {
  const store = new GeoStore()
  store.createPoint([0, 0, 0])
  assert.equal(store.history.depth, 1)

  // 一份“导入结果”：两层父子关系 + 一个对象，计数器与内容一致。
  const imported: ArchDocument = {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '结构', color: '#FF8000', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 1, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 2, block: 0 },
    objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-2', point: [1, 2, 3] }],
  }
  store.replaceDocument(imported)
  assert.equal(store.document.layers.length, 2)
  assert.equal(store.document.layers[1]?.parentId, 'ly-1')
  assert.equal(store.document.objects.length, 1)
  assert.equal(store.document.counters.layer, 2)
  assert.equal(store.history.depth, 0)
  assert.equal(store.history.canUndo, false)
  assert.equal(store.history.canRedo, false)

  // 替换不是一条可撤销的编辑：undo 不能把替换前的旧文档找回来。
  store.undo()
  assert.equal(store.document.objects.length, 1)
  assert.equal(store.document.layers.length, 2)

  const before = serializeArchDocument(store.document)
  const bad = { ...imported, layers: [] } as unknown as ArchDocument
  expectStoreError(() => store.replaceDocument(bad), 'geo-invalid-document')
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, 0)
})

test('序列化 → parse → 新 store：id/计数器/引用稳定', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0], { name: 'A', color: '#ff8800' })
  const p2 = store.createPoint([2, 0, 0])
  const line = createLine(store, p1, p2)
  store.updatePoint(p2, { style: { locked: true } })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return

  const restored = new GeoStore(parsed.document)
  assert.deepEqual(restored.document, store.document)
  assert.equal(restored.document.counters.point, 2)
  assert.equal(restored.document.counters.curve, 1)
  assert.equal(restored.createPoint([4, 0, 0]), 'pt-3')
  assert.equal(createLine(restored, p1, p2), 'cv-2')
  assert.equal(findGeoObject(restored.document, line)?.kind, 'nurbs-curve')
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
  const line = createLine(store, p1, p2)
  const polyline = createPolyline(store, [p1, p2], false)

  updateLine(store, line, { end: p3 })
  let def = findGeoObject(store.document, line)
  assert.ok(def?.kind === 'nurbs-curve')
  const linePrimitive = classifyNurbsCurve(def)
  assert.ok(linePrimitive?.kind === 'line')
  assert.deepEqual(linePrimitive.start, [0, 0, 0])
  assert.deepEqual(linePrimitive.end, [0, 1, 0])

  // 旧格式点 id 仍可传入；store 解析成坐标后写入文档。
  updatePolyline(store, polyline, { points: [p2, p3, p1], closed: true })
  def = findGeoObject(store.document, polyline)
  assert.ok(def?.kind === 'nurbs-curve')
  // 更新走 updateNurbsCurve：primitive 被删除，分类器从新 NURBS 反推闭合折线。
  const updatedShape = classifyNurbsCurve(def)
  assert.ok(updatedShape?.kind === 'polyline')
  assert.equal(updatedShape.closed, true)
  assert.deepEqual(updatedShape.vertices, [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 0],
  ])
  store.undo()
  def = findGeoObject(store.document, polyline)
  assert.ok(def)
  assert.ok(def.kind === 'nurbs-curve')
  // 2 点的开放折线在构造时规范化为直线（分类器反推）。
  const lineShape = classifyNurbsCurve(def)
  assert.ok(lineShape?.kind === 'line')
  assert.deepEqual(lineShape.start, [0, 0, 0])
  assert.deepEqual(lineShape.end, [1, 0, 0])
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

  const circle = createCircle(store, center, [0, 0, 2], 2, { name: '圆' })
  const arc = createArc(store, start, through, end)
  const ellipse = createEllipse(store, center, [0, 0, 1], 4, 2, 0)
  const spline = createSpline(store, [fit1, fit2, fit3], false)
  assert.deepEqual([circle, arc, ellipse, spline], ['cv-1', 'cv-2', 'cv-3', 'cv-4'])
  assert.deepEqual(store.document.counters, { point: 7, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })

  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  assert.ok(Math.abs(circleShape.normal[2]) > 0.999)
  assert.deepEqual(circleDef.style, { name: '圆' })
  const ellipseDef = findGeoObject(store.document, ellipse)
  assert.ok(ellipseDef?.kind === 'nurbs-curve')
  const ellipseShape = classifyNurbsCurve(ellipseDef)
  assert.ok(ellipseShape?.kind === 'ellipse')
  assert.deepEqual(ellipseShape.xAxis, [1, 0, 0])
  const splineDef = findGeoObject(store.document, spline)
  assert.ok(splineDef?.kind === 'nurbs-curve')
  assert.equal(classifyNurbsCurve(splineDef), undefined)
  // 入参是点 id（旧格式），落盘是点坐标；拟合点 = 每段 Bézier 端点。
  assert.deepEqual(
    splineDef.controlPoints.filter((_, index) => index % 3 === 0),
    [
      [2, 1, 0],
      [3, 1, 0],
      [4, 1, 0],
    ],
  )
  assert.equal(store.history.undoLabel, '创建 NURBS 曲线')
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
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const arc = createArc(store, start, through, end)
  const ellipse = createEllipse(store, center, [0, 0, 1], 4, 2)
  const spline = createSpline(store, [fit1, fit2, fit3])

  const document = store.document
  const circleDef = findGeoObject(document, circle)
  const arcDef = findGeoObject(document, arc)
  const ellipseDef = findGeoObject(document, ellipse)
  const splineDef = findGeoObject(document, spline)
  assert.ok(circleDef && arcDef && ellipseDef && splineDef)

  closeTo(curveLength(document, circleDef) ?? Number.NaN, 4 * Math.PI)
  closeTo(curveLength(document, arcDef) ?? Number.NaN, Math.PI)
  closeTo(curveLength(document, ellipseDef) ?? Number.NaN, 19.37689643226017, 1e-7)
  closeTo(curveLength(document, splineDef) ?? Number.NaN, 2)

  assert.equal(sampleCurve(document, circleDef).length, 65)
  assert.ok(sampleCurve(document, arcDef).length >= 9)
  assert.ok(sampleCurve(document, splineDef).length > 9)
  assert.ok(arcDef.kind === 'nurbs-curve')
  const arcPrimitive = classifyNurbsCurve(arcDef)
  assert.ok(arcPrimitive?.kind === 'arc')
  closeTo(arcPrimitive.endAngle - arcPrimitive.startAngle, Math.PI)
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
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const arc = createArc(store, start, through, end)
  const ellipse = createEllipse(store, center, [0, 0, 1], 4, 2)
  const spline = createSpline(store, [fit1, fit2, fit3])
  const before = serializeArchDocument(store.document)

  updateCircle(store, circle, { center: moved, normal: [0, 0, 5], radius: 3 })
  updateArc(store, arc, { through: moved })
  updateEllipse(store, ellipse, { majorRadius: 5, rotation: 0.5 })
  updateSpline(store, spline, { fitPoints: [fit3, fit2, fit1] })

  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  closeTo(circleShape.center[0], 1, 1e-12)
  closeTo(circleShape.center[1], 1, 1e-12)
  closeTo(circleShape.center[2], 0, 1e-12)
  closeTo(circleShape.normal[0], 0, 1e-12)
  closeTo(circleShape.normal[1], 0, 1e-12)
  closeTo(circleShape.normal[2], 1, 1e-12)
  closeTo(circleShape.radius, 3)
  const ellipseDef = findGeoObject(store.document, ellipse)
  assert.ok(ellipseDef?.kind === 'nurbs-curve')
  const ellipseShape = classifyNurbsCurve(ellipseDef)
  assert.ok(ellipseShape?.kind === 'ellipse')
  closeTo(ellipseShape.majorRadius, 5)
  // xAxis 是长轴方向；rotation=0.5 时 = cos0.5·u + sin0.5·v。
  closeTo(ellipseShape.xAxis[0], Math.cos(0.5))
  closeTo(ellipseShape.xAxis[1], Math.sin(0.5))
  const splineDef = findGeoObject(store.document, spline)
  assert.ok(splineDef?.kind === 'nurbs-curve')
  assert.equal(classifyNurbsCurve(splineDef), undefined)
  assert.deepEqual(
    splineDef.controlPoints.filter((_, index) => index % 3 === 0),
    [
      [4, 1, 0],
      [3, 1, 0],
      [2, 1, 0],
    ],
  )

  // 四次更新 = 四条 undo；全部撤掉后回到创建前的快照。
  for (let index = 0; index < 4; index += 1) store.undo()
  assert.equal(serializeArchDocument(store.document), before)

})

test('点与自带坐标曲线解耦：移动点不改曲线，删除点也不被曲线阻塞', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const fit = store.createPoint([2, 1, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const arc = createArc(store, start, through, end)
  const spline = createSpline(store, [center, fit, end])

  // 创建时快照坐标：移动点后圆/弧/样条都不再跟随。
  store.updatePoint(center, { point: [5, 5, 5] })
  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  assert.deepEqual(circleShape.center, [0, 0, 0])
  store.updatePoint(through, { point: [0, 2, 0] })
  const arcDef = findGeoObject(store.document, arc)
  assert.ok(arcDef?.kind === 'nurbs-curve')
  const arcShape = classifyNurbsCurve(arcDef)
  assert.ok(arcShape?.kind === 'arc')
  // 仍是原始三点 (1,0)、(0,1)、(−1,0) 的外接圆：圆心 (0,0)。
  closeTo(arcShape.center[0], 0)
  closeTo(arcShape.center[1], 0)

  // 曲线自身改坐标才改变几何（一次写 = 一条 undo）。
  updateArc(store, arc, { through: [0, 2, 0] })
  const updatedArc = findGeoObject(store.document, arc)
  assert.ok(updatedArc?.kind === 'nurbs-curve')
  const updatedShape = classifyNurbsCurve(updatedArc)
  assert.ok(updatedShape?.kind === 'arc')
  closeTo(updatedShape.center[1], 0.75)

  // 删除被曲线“用过”的点：曲线不是引用者，删除直接成立。
  const deleted = store.deleteObject(center)
  assert.deepEqual(deleted.deleted, [center])
  assert.equal(findGeoObject(store.document, circle)?.kind, 'nurbs-curve')
  assert.equal(findGeoObject(store.document, spline)?.kind, 'nurbs-curve')

  store.undo()
  assert.ok(findGeoObject(store.document, center))
})

test('NURBS 曲线非法写入零写入：重数和、极点重复、primitive 与几何不符', () => {
  const store = new GeoStore()
  store.createPoint([0, 0, 0])
  store.createPoint([1, 0, 0])
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const line = lineToNurbs([0, 0, 0], [1, 0, 0])
  assert.ok(line !== undefined)
  const badSum = expectStoreError(
    () => store.createNurbsCurve({ ...line, multiplicities: [2, 1] }),
    'geo-invalid-document',
  )
  assert.ok(badSum.issues?.some((issue) => issue.code === 'geo-nurbs-curve-invalid'))

  const repeatedPole = expectStoreError(
    () =>
      store.createNurbsCurve({
        ...line,
        controlPoints: [line.controlPoints[0] as Vec3, line.controlPoints[0] as Vec3],
      }),
    'geo-invalid-document',
  )
  assert.ok(repeatedPole.issues?.some((issue) => issue.code === 'geo-nurbs-curve-invalid'))

  // v6 不再存 primitive：提示与几何不一致时**不硬转**，退回自由 NURBS（不伪造类型）。
  const circleShape = circleToNurbs([0, 0, 0], [0, 0, 1], 1)
  assert.ok(circleShape !== undefined)
  const id = store.createNurbsCurve({
    ...circleShape,
    primitive: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
  })
  const created = findGeoObject(store.document, id)
  assert.ok(created?.kind === 'nurbs-curve')
  assert.equal(classifyNurbsCurve(created)?.kind, 'arc')
  store.undo()
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, historyBefore.depth)
})

test('一步构造（3c）：六种 primitive 一步建类型化曲线，可采样', () => {
  const store = new GeoStore()
  const cases: { primitive: GeoCurvePrimitiveInput; kind: string }[] = [
    { primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] }, kind: 'line' },
    {
      primitive: {
        kind: 'polyline',
        vertices: [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
        ],
        closed: false,
      },
      kind: 'polyline',
    },
    { primitive: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 1.5 }, kind: 'arc' },
    {
      primitive: {
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
      kind: 'arc',
    },
    {
      primitive: {
        kind: 'ellipse',
        center: [1, 1, 0],
        normal: [0, 0, 1],
        majorRadius: 3,
        minorRadius: 1,
        rotation: Math.PI / 6,
      },
      kind: 'ellipse',
    },
    {
      // 样条没有类型化对应物：保留 nurbs-curve（不伪造 spline kind）。
      primitive: {
        kind: 'spline',
        fitPoints: [
          [0, 0, 0],
          [1, 2, 0],
          [3, 0, 0],
        ],
        closed: false,
      },
      kind: 'nurbs-curve',
    },
  ]

  for (const entry of cases) {
    const id = store.createNurbsCurveFromPrimitive({ primitive: entry.primitive })
    const def = findGeoObject(store.document, id)
    assert.ok(def !== undefined)
    // v6 文档不落 primitive：旧一步构造入口仍写自由 NURBS，类型由分类器反推。
    assert.equal(def.kind, 'nurbs-curve')
    // 样条没有类型化对应物：分类器返回 undefined，几何仍是 nurbs-curve。
    assert.equal(
      classifyNurbsCurve(def)?.kind,
      entry.primitive.kind === 'spline' ? undefined : entry.kind,
    )
    assert.ok(sampleCurve(store.document, def).length >= 2, `${entry.primitive.kind} 应可采样`)
  }

  // 深拷贝：入参数组改掉不影响已写入文档。
  const vertices: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ]
  const polylineId = store.createNurbsCurveFromPrimitive({
    primitive: { kind: 'polyline', vertices, closed: false },
  })
  vertices[0] = [9, 9, 9]
  const polylineDef = findGeoObject(store.document, polylineId)
  assert.ok(polylineDef?.kind === 'nurbs-curve')
  const polylineShape = classifyNurbsCurve(polylineDef)
  assert.ok(polylineShape?.kind === 'polyline')
  assert.deepEqual(polylineShape.vertices, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
})

test('一步构造（3c）：退化 primitive 报 geo-nurbs-curve-invalid 且零写入', () => {
  const store = new GeoStore()
  const before = serializeArchDocument(store.document)
  const historyBefore = store.history

  const degenerate: GeoCurvePrimitiveInput[] = [
    { kind: 'line', start: [0, 0, 0], end: [0, 0, 0] },
    { kind: 'polyline', vertices: [[0, 0, 0]], closed: false },
    { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 0 },
    {
      kind: 'arc',
      center: [0, 0, 0],
      normal: [0, 0, 0],
      radius: 1,
      startAngle: 0,
      endAngle: 1,
    },
    {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 1,
      minorRadius: 2,
      rotation: 0,
    },
    {
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [0, 0, 0],
      ],
      closed: false,
    },
  ]

  for (const primitive of degenerate) {
    const error = expectStoreError(
      () => store.createNurbsCurveFromPrimitive({ primitive }),
      'geo-nurbs-curve-invalid',
    )
    assert.ok(error.issues?.some((issue) => issue.code === 'geo-nurbs-curve-invalid'))
  }

  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
})

test('NURBS 补丁：几何编辑保持 NURBS；类型化曲线只开放样式更新', () => {
  const store = new GeoStore()
  const shape = lineToNurbs([0, 0, 0], [2, 0, 0])
  assert.ok(shape !== undefined)
  const line = store.createNurbsCurve({ ...shape })

  // 只改样式：几何不变。
  store.updateNurbsCurve(line, { style: { color: '#FF0000' } })
  assert.deepEqual(classifyNurbsCurve(nurbsDef(store, line)), {
    kind: 'line',
    start: [0, 0, 0],
    end: [2, 0, 0],
  })

  // 几何编辑：直接写回 NURBS（v6 没有可过期的 primitive 提示）。
  store.updateNurbsCurve(line, {
    controlPoints: [
      [0, 0, 0],
      [4, 0, 0],
    ],
  })
  const edited = nurbsDef(store, line)
  assert.equal('primitive' in edited, false, 'v6 文档不得出现 primitive 字段')
  assert.deepEqual(classifyNurbsCurve(edited), {
    kind: 'line',
    start: [0, 0, 0],
    end: [4, 0, 0],
  })

  // 旧一步构造入口仍写自由 NURBS，可继续用 NURBS 补丁；类型化曲线的几何编辑
  // 在 R3 的 typed 编辑算子落地（R2 只开放 style）。
  const legacyLine = store.createNurbsCurveFromPrimitive({
    primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
  })
  assert.equal(findGeoObject(store.document, legacyLine)?.kind, 'nurbs-curve')
  store.updateNurbsCurve(legacyLine, { style: { color: '#00FF00' } })
  assert.equal(findGeoObject(store.document, legacyLine)?.style?.color, '#00FF00')
})

test('曲线保存/重开：id 稳定、计数器继续、引用不丢', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const start = store.createPoint([1, 0, 0])
  const through = store.createPoint([0, 1, 0])
  const end = store.createPoint([-1, 0, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const arc = createArc(store, start, through, end)
  const ellipse = createEllipse(store, center, [0, 0, 1], 4, 2, 0.25)
  const spline = createSpline(store, [start, through, end])

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(reopened.document, store.document)
  assert.equal(createCircle(reopened, center, [0, 0, 1], 1), 'cv-5')
  for (const id of [circle, arc, ellipse, spline]) {
    assert.equal(findGeoObject(reopened.document, id)?.kind, 'nurbs-curve')
  }

  // 更新后保存再打开，id 仍然稳定。
  updateCircle(reopened, circle, { radius: 3 })
  const parsedAgain = parseArchDocument(JSON.parse(serializeArchDocument(reopened.document)))
  assert.equal(parsedAgain.ok, true)
  if (!parsedAgain.ok) return
  const reopenedAgain = new GeoStore(parsedAgain.document)
  const circleDef = findGeoObject(reopenedAgain.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  closeTo(circleShape.radius, 3)
})

test('图层 CRUD：默认字段、id/计数器、更新与当前层，一次写一条 undo', () => {
  const store = new GeoStore()
  const initial = store.document
  assert.equal(initial.version, 6)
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
  const line = createLine(store, p1, p2)
  // 默认层：全部新对象进 ly-1。
  assert.ok(store.document.objects.every((object) => object.layerId === 'ly-1'))

  const wall = store.createLayer({ name: '墙体' })
  store.setCurrentLayer(wall)
  const p3 = store.createPoint([2, 0, 0])
  const circle = createCircle(store, p1, [0, 0, 1], 1)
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

test('图层保存/重开：版本原样往返、计数器继续；旧版本载入被拒绝', () => {
  const store = new GeoStore()
  store.createLayer({ name: '墙体', color: '#112233' })
  store.setCurrentLayer('ly-2')
  const p1 = store.createPoint([0, 0, 0])
  store.createLayer({ name: '楼板', parentId: 'ly-1' })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, store.document)
  assert.equal(parsed.document.version, 6)
  assert.equal(parsed.document.layers.length, 3)
  assert.equal(findGeoObject(parsed.document, p1)?.layerId, 'ly-2')

  const reopened = new GeoStore(parsed.document)
  assert.equal(reopened.createLayer({ name: '门窗' }), 'ly-4')

  // 曲线统一后不迁移旧版本：v1 文档载入直接拒绝，零写入。
  const v1 = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [{ kind: 'point', id: 'pt-1', point: [0, 0, 0] }],
    counters: { point: 1, curve: 0, surface: 0 },
  }
  const before = serializeArchDocument(store.document)
  expectStoreError(() => store.load(v1 as unknown as ArchDocument), 'geo-invalid-document')
  assert.equal(serializeArchDocument(store.document), before)
})

// ─────────────────────────── P172 生成曲面 ───────────────────────────

/** 写测试里按 id 取定义；不存在直接断言失败，避免后续 `as` 断言。 */
function surfaceDef(store: GeoStore, id: string): GeoObjectDef {
  const def = findGeoObject(store.document, id)
  assert.ok(def !== undefined, `文档应包含 ${id}`)
  return def
}

/** v4 曲面夹具：显式创建曲线（不依赖旧点数组兼容层），返回曲线 id。 */
function createSurfaceCurves(store: GeoStore): {
  extrudeProfile: string
  revolveProfile: string
  loftSections: [string, string]
  sweepProfile: string
  sweepRail: string
  patchBoundaries: [string, string, string, string]
  planarBoundary: string
} {
  const extrudeProfile = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    true,
  )
  const revolveProfile = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
    ],
    true,
  )
  const sectionA = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
    ],
    true,
  )
  const sectionB = createPolyline(store,
    [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
    ],
    true,
  )
  const sweepProfile = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
    ],
    true,
  )
  const sweepRail = createPolyline(store,
    [
      [3, 0, 0],
      [3, 0, 1],
      [3, 0, 2],
    ],
    false,
  )
  const patchBoundaries: [string, string, string, string] = [
    createPolyline(store,
      [
        [0, 0, 0],
        [1, 0, 0],
      ],
      false,
    ),
    createPolyline(store,
      [
        [1, 1, 0],
        [0, 1, 0],
      ],
      false,
    ),
    createPolyline(store,
      [
        [0, 0, 1],
        [1, 0, 1],
      ],
      false,
    ),
    createPolyline(store,
      [
        [1, 1, 1],
        [0, 1, 1],
      ],
      false,
    ),
  ]
  const planarBoundary = createPolyline(store,
    [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
    true,
  )
  return {
    extrudeProfile,
    revolveProfile,
    loftSections: [sectionA, sectionB],
    sweepProfile,
    sweepRail,
    patchBoundaries,
    planarBoundary,
  }
}

test('生成曲面（v4）：五种创建引用曲线、共享 surface 计数器、进入当前层', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)

  const extrude = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 3])
  const revolve = store.createRevolveSurface(
    curves.revolveProfile,
    [0, 0, 0],
    [0, 0, 1],
    Math.PI,
  )
  const loft = store.createLoftSurface(curves.loftSections)
  const sweep = store.createSweepSurface(curves.sweepProfile, curves.sweepRail)
  const patch = store.createPatchSurface(curves.patchBoundaries)
  const planar = store.createPlanarSurface(curves.planarBoundary)

  // 六种曲面共用 `counters.surface` 与 sf- 前缀，不各自开计数器。
  assert.deepEqual([extrude, revolve, loft, sweep, patch, planar], [
    'sf-1',
    'sf-2',
    'sf-3',
    'sf-4',
    'sf-5',
    'sf-6',
  ])
  assert.deepEqual(store.document.counters, {
    point: 0,
    curve: 11,
    surface: 6,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  // 曲面全部只引用曲线（v4），没有点引用。
  for (const id of [extrude, revolve, loft, sweep, patch, planar]) {
    const def = surfaceDef(store, id)
    assert.ok(def.kind.endsWith('-surface'))
    const refs = refsOf(def)
    assert.ok(refs.length > 0)
    for (const ref of refs) {
      assert.equal(findGeoObject(store.document, ref)?.kind === 'point', false)
    }
  }
  // 扫掠按 {rail, profile} 定义顺序引用。
  assert.deepEqual(refsOf(surfaceDef(store, sweep)), [curves.sweepRail, curves.sweepProfile])
  assert.deepEqual(refsOf(surfaceDef(store, planar)), [curves.planarBoundary])

  assert.equal(store.history.depth, 17)
  assert.equal(store.history.undoLabel, '创建面')

  // 新曲面进入 currentLayerId（与点/线/曲线同一个契约）。
  const wall = store.createLayer({ name: '墙体' })
  store.setCurrentLayer(wall)
  const inWall = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 1])
  assert.equal(inWall, 'sf-7')
  assert.equal(surfaceDef(store, inWall).layerId, wall)
  assert.equal(store.history.undoLabel, '创建拉伸曲面')
})

test('生成曲面更新（v4）：曲线引用替换、一条写一条 undo、undo 全量恢复', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const extrude = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 3])
  const revolve = store.createRevolveSurface(curves.revolveProfile, [0, 0, 0], [0, 0, 1], Math.PI)
  const loft = store.createLoftSurface(curves.loftSections)
  const sweep = store.createSweepSurface(curves.sweepProfile, curves.sweepRail)
  const patch = store.createPatchSurface(curves.patchBoundaries)
  const depthBefore = store.history.depth

  store.updateExtrudeSurface(extrude, { vector: [0, 0, 5], style: { name: '拉伸体' } })
  assert.equal(store.history.undoLabel, '更新拉伸曲面')
  store.updateRevolveSurface(revolve, { angle: Math.PI / 2, axisDirection: [0, 0, 3] })
  assert.equal(store.history.undoLabel, '更新旋转曲面')
  // 截面顺序反转：引用替换，仍是一条 undo。
  store.updateLoftSurface(loft, {
    sections: [curves.loftSections[1], curves.loftSections[0]],
  })
  assert.equal(store.history.undoLabel, '更新放样曲面')
  // 旧字段名 path 与 rail 同义。
  store.updateSweepSurface(sweep, { path: curves.patchBoundaries[0] })
  assert.equal(store.history.undoLabel, '更新扫掠曲面')
  store.updatePatchSurface(patch, {
    boundaries: [
      curves.patchBoundaries[1],
      curves.patchBoundaries[0],
      curves.patchBoundaries[3],
      curves.patchBoundaries[2],
    ],
  })
  assert.equal(store.history.undoLabel, '更新 patch 曲面')
  assert.equal(store.history.depth, depthBefore + 5)

  const extrudeSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, extrude))
  assert.ok(extrudeSpec !== undefined && extrudeSpec.kind === 'extrude')
  assert.deepEqual(extrudeSpec.vector, [0, 0, 5])
  assert.deepEqual(surfaceDef(store, extrude).style, { name: '拉伸体' })

  const revolveSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, revolve))
  assert.ok(revolveSpec !== undefined && revolveSpec.kind === 'revolve')
  assert.equal(revolveSpec.angle, Math.PI / 2)
  assert.deepEqual(revolveSpec.axisDirection, [0, 0, 3])

  const loftSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, loft))
  assert.ok(loftSpec !== undefined && loftSpec.kind === 'loft')
  assert.deepEqual(loftSpec.sections[0], [
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
  ])

  const sweepSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, sweep))
  assert.ok(sweepSpec !== undefined && sweepSpec.kind === 'sweep')
  assert.deepEqual(sweepSpec.path, [
    [0, 0, 0],
    [1, 0, 0],
  ])

  const patchSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, patch))
  assert.ok(patchSpec !== undefined && patchSpec.kind === 'patch')
  assert.deepEqual(patchSpec.boundaries[0], [
    [1, 1, 0],
    [0, 1, 0],
  ])

  // 五次更新 = 五条历史，逐条撤销回到创建时的定义（不是“反向操作”猜的）。
  for (let index = 0; index < 5; index += 1) store.undo()
  const restoredExtrude = resolveSurfaceGeometry(store.document, surfaceDef(store, extrude))
  assert.ok(restoredExtrude !== undefined && restoredExtrude.kind === 'extrude')
  assert.deepEqual(restoredExtrude.vector, [0, 0, 3])
  const restoredRevolve = resolveSurfaceGeometry(store.document, surfaceDef(store, revolve))
  assert.ok(restoredRevolve !== undefined && restoredRevolve.kind === 'revolve')
  assert.equal(restoredRevolve.angle, Math.PI)
  assert.equal(surfaceDef(store, extrude).style, undefined)
})

test('生成曲面引用跟随：改曲线坐标 → 内核 spec 立即变化（不缓存 B-rep）', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const extrude = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 3])
  const sweep = store.createSweepSurface(curves.sweepProfile, curves.sweepRail)

  // 改轮廓曲线：曲面引用曲线 id，解析 spec 时现算坐标。
  updatePolyline(store, curves.extrudeProfile, {
    points: [
      [9, 9, 9],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
  })
  const extrudeSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, extrude))
  assert.ok(extrudeSpec !== undefined && extrudeSpec.kind === 'extrude')
  assert.deepEqual(extrudeSpec.profile[0], [9, 9, 9])

  // 扫掠路径曲线同样跟随。
  updatePolyline(store, curves.sweepRail, {
    points: [
      [3, 0, 9],
      [3, 0, 1],
      [3, 0, 2],
    ],
  })
  const sweepSpec = resolveSurfaceGeometry(store.document, surfaceDef(store, sweep))
  assert.ok(sweepSpec !== undefined && sweepSpec.kind === 'sweep')
  assert.deepEqual(sweepSpec.path[0], [3, 0, 9])

  // undo 两次改曲线 → 曲面坐标回到旧值，历史里没有额外的曲面写。
  store.undo()
  store.undo()
  const reverted = resolveSurfaceGeometry(store.document, surfaceDef(store, extrude))
  assert.ok(reverted !== undefined && reverted.kind === 'extrude')
  assert.deepEqual(reverted.profile[0], [0, 0, 0])
})

test('生成曲面删除保护：被引用曲线 409；force 级联一条撤销', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const extrude = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 3])
  store.createRevolveSurface(curves.revolveProfile, [0, 0, 0], [0, 0, 1], 1)
  store.createLoftSurface(curves.loftSections)
  store.createSweepSurface(curves.sweepProfile, curves.sweepRail)
  const patch = store.createPatchSurface(curves.patchBoundaries)
  const depthBefore = store.history.depth
  const documentBefore = serializeArchDocument(store.document)

  // 拉伸轮廓只被拉伸面引用。
  const error = expectStoreError(() => store.deleteObject(curves.extrudeProfile), 'geo-in-use')
  assert.deepEqual(
    error.referrers?.map((referrer) => referrer.id),
    [extrude],
  )
  assert.equal(serializeArchDocument(store.document), documentBefore)
  assert.equal(store.history.depth, depthBefore)

  // 共享曲线（patch 边界同时也是扫掠路径）被多个曲面引用，必须全部列出。
  const shared = expectStoreError(
    () => store.deleteObject(curves.patchBoundaries[0]),
    'geo-in-use',
  )
  assert.deepEqual(new Set(shared.referrers?.map((referrer) => referrer.id)), new Set([patch]))

  // force 级联：曲面先删、曲线最后删，仍然只有一条 undo。
  const cascaded = store.deleteObject(curves.extrudeProfile, { force: true })
  assert.deepEqual(new Set(cascaded.deleted), new Set([extrude, curves.extrudeProfile]))
  assert.equal(store.history.depth, depthBefore + 1)

  store.undo()
  assert.equal(surfaceDef(store, extrude).kind, 'extrude-surface')
  assert.equal(surfaceDef(store, patch).kind, 'patch-surface')
  assert.ok(findGeoObject(store.document, curves.extrudeProfile))
})

test('生成曲面保存/重开（v4）：id、计数器、曲线引用与 options 稳定', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 3], { name: '拉伸体' }, { cap: true })
  store.createRevolveSurface(curves.revolveProfile, [0, 0, 0], [0, 0, 2], Math.PI / 2)
  store.createLoftSurface(curves.loftSections)
  store.createSweepSurface(curves.sweepProfile, curves.sweepRail)
  const patch = store.createPatchSurface(curves.patchBoundaries)
  store.updatePatchSurface(patch, { style: { color: '#112233' } })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, store.document)

  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(reopened.document, store.document)
  assert.deepEqual(reopened.document.counters, {
    point: 0,
    curve: 11,
    surface: 5,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  // 计数器继续往后编：不会复用已保存的 cv/sf 编号。
  const extraProfile = createPolyline(reopened,
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
    true,
  )
  assert.equal(extraProfile, 'cv-12')
  assert.equal(reopened.createExtrudeSurface(extraProfile, [0, 0, 1]), 'sf-6')
  // options 随文档保存/重开。
  const reopenedExtrude = findGeoObject(reopened.document, 'sf-1')
  assert.ok(reopenedExtrude?.kind === 'extrude-surface')
  assert.deepEqual(reopenedExtrude.options, { cap: true })
  // 嵌套引用数组必须恢复成数组，而不是字符串/对象。
  const patchSpec = resolveSurfaceGeometry(reopened.document, surfaceDef(reopened, 'sf-5'))
  assert.ok(patchSpec !== undefined && patchSpec.kind === 'patch')
  assert.deepEqual(patchSpec.boundaries[0], [
    [0, 0, 0],
    [1, 0, 0],
  ])
})

test('生成曲面非法写入（v4）：引用用途/曲线/参数/options 零写入', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const extrude = store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 1])
  // 开放曲线用于验证“轮廓必须闭合”；先建好，避免它混进失败写的基线对比。
  const openCurve = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
    ],
    false,
  )
  const historyBefore = store.history
  const before = serializeArchDocument(store.document)

  // 旧点数组兼容层的引用错误仍是 geo-ref-*。
  const missingRef = expectStoreError(
    () => store.createExtrudeSurface(['pt-99', 'pt-98', 'pt-97'], [0, 0, 1]),
    'geo-invalid-document',
  )
  assert.ok(missingRef.issues?.some((issue) => issue.code === 'geo-ref-missing'))
  expectStoreError(
    () => store.createExtrudeSurface([curves.extrudeProfile, curves.loftSections[0], 'pt-1'], [0, 0, 1]),
    'geo-invalid-document',
  ).issues?.some((issue) => issue.code === 'geo-ref-kind-invalid')

  // 开放曲线不能当闭合轮廓。
  const openError = expectStoreError(
    () => store.createExtrudeSurface(openCurve, [0, 0, 1]),
    'geo-invalid-document',
  )
  assert.ok(openError.issues?.some((issue) => issue.code === 'geo-extrude-surface-invalid'))

  const invalids: (() => void)[] = [
    // 拉伸向量
    () => store.createExtrudeSurface(curves.extrudeProfile, [0, 0, 0]),
    () => store.createExtrudeSurface(curves.extrudeProfile, [0, 0, Number.NaN]),
    () => store.updateExtrudeSurface(extrude, { vector: [0, 0, 0] }),
    // 旋转轴/角度
    () => store.createRevolveSurface(curves.revolveProfile, [0, 0, 0], [0, 0, 0], 1),
    () => store.createRevolveSurface(curves.revolveProfile, [0, 0, 0], [0, 0, 1], 0),
    () =>
      store.createRevolveSurface(
        curves.revolveProfile,
        [0, 0, 0],
        [0, 0, 1],
        Math.PI * 2 + 1,
      ),
    // 放样截面：<2、重复、点数不一致
    () => store.createLoftSurface([curves.loftSections[0]]),
    () => store.createLoftSurface([curves.loftSections[0], curves.loftSections[0]]),
    // 3 点截面与 4 点截面：文档层能精确点数时报不等点数。
    () => store.createLoftSurface([curves.loftSections[0], curves.planarBoundary]),
    // 扫掠：轮廓不闭合（路径只要求可采样）
    () => store.createSweepSurface(openCurve, curves.sweepRail),
    // patch：5 条边界（2–4 之外）、边界重复
    () =>
      store.createPatchSurface([
        curves.patchBoundaries[0],
        curves.patchBoundaries[1],
        curves.patchBoundaries[2],
        curves.patchBoundaries[3],
        curves.sweepRail,
      ]),
    () =>
      store.createPatchSurface([
        curves.patchBoundaries[0],
        curves.patchBoundaries[0],
        curves.patchBoundaries[2],
        curves.patchBoundaries[3],
      ]),
    // 平面面：空边界
    () => store.createPlanarSurface([]),
    // options：嵌套结构
    () =>
      store.createExtrudeSurface(
        curves.extrudeProfile,
        [0, 0, 1],
        undefined,
        { nested: { a: 1 } } as unknown as GeoSurfaceOptions,
      ),
    // 修剪/缝合：来源不是曲面 / 不足 2 个来源
    () => store.createTrimmedSurface(curves.extrudeProfile, [curves.patchBoundaries[0]], 'inside'),
    () => store.createJoinedSurface([curves.extrudeProfile]),
    // 只改平面面的一个旧点：三项必须齐全
    () => store.createPlanarSurface([]),
  ]
  for (const action of invalids) {
    expectStoreError(action, 'geo-invalid-document')
  }
  // 失败的写既不动文档，也不占撤销栈。
  assert.equal(serializeArchDocument(store.document), before)
  assert.deepEqual(store.history, historyBefore)
})

test('旧点数组入参兼容：同一提交追加曲线；更新时替换孤儿折线', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const p3 = store.createPoint([1, 1, 0])
  const p4 = store.createPoint([0, 1, 0])
  const extrude = store.createExtrudeSurface([p1, p2, p3, p4], [0, 0, 1])

  // 点 4 个 + 曲线 1 条 + 曲面 1 个；只有一次 undo（曲线与曲面同生）。
  assert.deepEqual(store.document.counters, {
    point: 4,
    curve: 1,
    surface: 1,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  const def = surfaceDef(store, extrude)
  assert.ok(def.kind === 'extrude-surface')
  const profile = findGeoObject(store.document, def.profile)
  assert.ok(profile?.kind === 'nurbs-curve')
  const profileShape = classifyNurbsCurve(profile)
  assert.ok(profileShape?.kind === 'polyline')
  assert.equal(profileShape.closed, true)
  assert.deepEqual(profileShape.vertices, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ])

  // 更新仍接受旧点数组：新建 cv-2，旧轮廓只有在“仅被本曲面引用”时才被清掉。
  store.updateExtrudeSurface(extrude, { profile: [p1, p2, p3] })
  const updated = surfaceDef(store, extrude)
  assert.ok(updated.kind === 'extrude-surface')
  assert.equal(updated.profile, 'cv-2')
  assert.equal(findGeoObject(store.document, 'cv-1'), undefined)
  assert.deepEqual(store.document.counters, {
    point: 4,
    curve: 2,
    surface: 1,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  const updatedProfile = findGeoObject(store.document, updated.profile)
  assert.ok(updatedProfile?.kind === 'nurbs-curve')
  const updatedProfileShape = classifyNurbsCurve(updatedProfile)
  assert.ok(updatedProfileShape?.kind === 'polyline')
  assert.deepEqual(updatedProfileShape.vertices, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])

  // 平面面的旧三点更新：三项齐全才接受，旧边界曲线被替换为孤儿清理。
  const planar = store.createPlanarSurface({ origin: p1, u: p2, v: p4 })
  const planarDef = surfaceDef(store, planar)
  assert.ok(planarDef.kind === 'planar-surface')
  const oldBoundary = planarDef.boundaries[0]
  store.updatePlanarSurface(planar, { origin: p1, u: p3, v: p4 })
  const nextPlanar = surfaceDef(store, planar)
  assert.ok(nextPlanar.kind === 'planar-surface')
  assert.notEqual(nextPlanar.boundaries[0], oldBoundary)
  assert.equal(findGeoObject(store.document, oldBoundary ?? ''), undefined)
})

test('修剪/缝合历史曲面：引用保护、重建链、保存重开与撤销', () => {
  const store = new GeoStore()
  const profile = createPolyline(store,
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
    ],
    true,
  )
  const cutter = createPolyline(store,
    [
      [0.2, 0.2, 0],
      [0.8, 0.2, 0],
      [0.8, 0.8, 0],
    ],
    true,
  )
  const base1 = store.createExtrudeSurface(profile, [0, 0, 1])
  const base2 = store.createExtrudeSurface(profile, [0, 0, 2])
  const trimmed = store.createTrimmedSurface(base1, [cutter], 'inside')
  const joined = store.createJoinedSurface([base1, base2])

  // 历史由引用推导：sourceIds 与 refsOf 一致。
  assert.deepEqual(refsOf(surfaceDef(store, trimmed)), [base1, cutter])

  const chain = resolveSurfaceChain(store.document, trimmed)
  assert.equal(chain.ok, true)
  if (!chain.ok) return
  assert.equal(chain.steps[0]?.type, 'surface')
  assert.equal(chain.steps[1]?.type, 'trim')
  assert.deepEqual(chain.sourceIds, [base1, cutter])

  const joinedChain = resolveSurfaceChain(store.document, joined)
  assert.equal(joinedChain.ok, true)
  if (!joinedChain.ok) return
  assert.equal(joinedChain.steps[joinedChain.steps.length - 1]?.type, 'sew')

  // 引用保护：来源曲面被修剪/缝合引用，修剪边界被修剪面引用。
  assert.deepEqual(
    expectStoreError(() => store.deleteObject(base1), 'geo-in-use').referrers?.map(
      (referrer) => referrer.id,
    ),
    [trimmed, joined],
  )
  assert.deepEqual(
    expectStoreError(() => store.deleteObject(cutter), 'geo-in-use').referrers?.map(
      (referrer) => referrer.id,
    ),
    [trimmed],
  )

  // 更新保留侧与修剪边界：旧边界是孤儿折线，同一提交清掉。
  store.updateTrimmedSurface(trimmed, { keep: 'outside', cutters: [profile] })
  const updatedTrimmed = surfaceDef(store, trimmed)
  assert.ok(updatedTrimmed.kind === 'trimmed-surface')
  assert.equal(updatedTrimmed.keep, 'outside')
  assert.equal(updatedTrimmed.cutters[0], profile)
  // 显式改引用不删除用户曲线：cutter 仍在文档里，只是不再被修剪面引用。
  assert.ok(findGeoObject(store.document, cutter))

  // 保存/重开：历史链与 keep 保持。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = new GeoStore(parsed.document)
  const reopenedChain = resolveSurfaceChain(reopened.document, trimmed)
  assert.equal(reopenedChain.ok, true)
  if (!reopenedChain.ok) return
  const trimStep = reopenedChain.steps[1]
  assert.ok(trimStep?.type === 'trim')
  assert.equal(trimStep.keep, 'outside')
  assert.equal(trimStep.cutters.length, 1)
  assert.equal(trimStep.cutters[0]?.objectId, profile)
  assert.deepEqual(trimStep.cutters[0]?.points, [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
  // 切割曲线是 nurbs 折线：能给出 base 步骤（曲线统一后所有曲线都可内核化）。
  assert.equal(trimStep.cutters[0]?.steps?.[0]?.type, 'base')

  // undo 更新 → 回到 cutter 版本。
  store.undo()
  const reverted = surfaceDef(store, trimmed)
  assert.ok(reverted.kind === 'trimmed-surface')
  assert.deepEqual(reverted.cutters, [cutter])
})

test('修剪/偏移曲线：创建、更新、链式 spec、引用跟随与撤销', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const trimmed = store.createTrimmedCurve(circle, 0, 0.5)
  const offset = store.createOffsetCurve(trimmed, 0.5)

  // 与其他曲线共用 cv- 前缀与 counters.curve。
  assert.equal(circle, 'cv-1')
  assert.equal(trimmed, 'cv-2')
  assert.equal(offset, 'cv-3')
  assert.deepEqual(store.document.counters, { point: 1, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.equal(store.history.depth, 4)
  assert.equal(store.history.undoLabel, '创建偏移曲线')

  // 链式 spec：base 是 nurbs 坐标 → trim → offset（从内到外）。
  function assertChain(firstPole: Vec3): void {
    const resolution = resolveCurveChain(store.document, offset)
    assert.equal(resolution.ok, true)
    if (!resolution.ok) return
    assert.deepEqual(resolution.steps.slice(1), [
      { type: 'trim', start: 0.25, end: 0.75 },
      { type: 'offset', distance: 1 },
    ])
    const base = resolution.steps[0]
    assert.ok(base !== undefined && base.type === 'base')
    assert.equal(base.spec.kind, 'nurbs')
    assert.deepEqual(base.spec.poles[0], firstPole)
  }
  const initial = resolveCurveChain(store.document, offset)
  assert.ok(initial.ok)
  if (initial.ok) {
    assert.deepEqual(initial.steps.slice(1), [
      { type: 'trim', start: 0, end: 0.5 },
      { type: 'offset', distance: 0.5 },
    ])
    const base = initial.steps[0]
    assert.ok(base !== undefined && base.type === 'base')
    assert.equal(base.spec.kind, 'nurbs')
    // 圆半径 2 的第一个极点在 +X：center + [2,0,0]。
    assert.deepEqual(base.spec.poles[0], [2, 0, 0])
  }

  // 更新只改 start/end/distance/style；每次一条 undo。
  store.updateTrimmedCurve(trimmed, { start: 0.25, end: 0.75, style: { name: '上半段' } })
  assert.equal(store.history.undoLabel, '更新修剪曲线')
  store.updateOffsetCurve(offset, { distance: 1, style: { color: '#112233' } })
  assert.equal(store.history.undoLabel, '更新偏移曲线')

  assertChain([2, 0, 0])

  // 改 base 圆心坐标：链上的 base 坐标立即跟随（曲线自带坐标）。
  updateCircle(store, circle, { center: [3, 4, 0] })
  assertChain([5, 4, 0])

  // undo 改圆心 → 坐标回到旧值；redo 再跟随。
  store.undo()
  assertChain([2, 0, 0])
  store.redo()
  assertChain([5, 4, 0])
})

test('修剪/偏移曲线删除保护：被引用 409 带 referrers；force 级联一条撤销', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const trimmed = store.createTrimmedCurve(circle, 0, 0.5)
  const offset = store.createOffsetCurve(trimmed, 0.5)
  const depthBefore = store.history.depth
  const documentBefore = serializeArchDocument(store.document)

  // 删 trimmed：被 offset 引用 → 409 + referrers，零写入。
  const trimmedError = expectStoreError(() => store.deleteObject(trimmed), 'geo-in-use')
  assert.deepEqual(
    trimmedError.referrers?.map((referrer) => referrer.id),
    [offset],
  )
  // 删源圆：被 trimmed 引用 → 同样是 409。
  const circleError = expectStoreError(() => store.deleteObject(circle), 'geo-in-use')
  assert.deepEqual(
    circleError.referrers?.map((referrer) => referrer.id),
    [trimmed],
  )
  assert.equal(serializeArchDocument(store.document), documentBefore)
  assert.equal(store.history.depth, depthBefore)

  // force 级联：offset → trimmed → circle 一次删完，点保留，仍只有一条 undo。
  const cascaded = store.deleteObject(circle, { force: true })
  assert.deepEqual(new Set(cascaded.deleted), new Set([offset, trimmed, circle]))
  assert.equal(store.document.objects.length, 1)
  assert.equal(store.history.depth, depthBefore + 1)

  store.undo()
  assert.equal(store.document.objects.length, 4)
  assert.equal(store.history.depth, depthBefore)
  assert.equal(resolveCurveChain(store.document, offset).ok, true)
})

test('修剪/偏移曲线非法写入：line/polyline/缺失、自引用、参数与零写入', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 0, 0])
  const line = createLine(store, p1, p2)
  const polyline = createPolyline(store, [p1, p2], false)
  const center = store.createPoint([0, 0, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)

  // trim 接受任意 nurbs base（line/polyline 也是 nurbs）；offset 只接受圆/弧/椭圆。
  assert.ok(store.createTrimmedCurve(line, 0, 0.5) !== undefined)
  const polylineSource = expectStoreError(
    () => store.createOffsetCurve(polyline, 0.5),
    'geo-invalid-document',
  )
  assert.ok(
    polylineSource.issues?.some(
      (issue) =>
        issue.code === 'geo-offset-curve-invalid' && issue.message.includes('基础曲线是 line'),
    ),
  )
  // 引用缺失复用 geo-ref-missing。
  const missing = expectStoreError(
    () => store.createTrimmedCurve('cv-99', 0, 0.5),
    'geo-invalid-document',
  )
  assert.ok(missing.issues?.some((issue) => issue.code === 'geo-ref-missing'))

  const trimmed = store.createTrimmedCurve(circle, 0, 0.5)
  const offset = store.createOffsetCurve(trimmed, 0.5)
  const documentBefore = serializeArchDocument(store.document)
  const historyBefore = store.history

  const invalids: (() => void)[] = [
    // 归一化区间：start < end 且都在 [0,1]
    () => store.createTrimmedCurve(circle, 0.8, 0.2),
    () => store.createTrimmedCurve(circle, 0.5, 0.5),
    () => store.createTrimmedCurve(circle, -0.1, 0.5),
    () => store.createTrimmedCurve(circle, 0, 1.1),
    () => store.createTrimmedCurve(circle, Number.NaN, 0.5),
    () => store.updateTrimmedCurve(trimmed, { start: 0.9, end: 0.1 }),
    () => store.updateTrimmedCurve(trimmed, { end: Number.POSITIVE_INFINITY }),
    // 偏移距离：有限且非零
    () => store.createOffsetCurve(circle, 0),
    () => store.createOffsetCurve(circle, Number.NaN),
    () => store.createOffsetCurve(circle, Number.POSITIVE_INFINITY),
    () => store.updateOffsetCurve(offset, { distance: 0 }),
    () => store.updateOffsetCurve(offset, { distance: Number.NaN }),
  ]
  for (const action of invalids) {
    expectStoreError(action, 'geo-invalid-document')
  }
  assert.equal(serializeArchDocument(store.document), documentBefore)
  assert.deepEqual(store.history, historyBefore)

  // 自引用只能在手改/打开文档时出现：load 必须整体拒绝（零写入）。
  const selfDocument: ArchDocument = {
    ...emptyArchDocument(),
    objects: [
      { kind: 'trimmed-curve', id: 'cv-1', layerId: 'ly-1', source: 'cv-1', start: 0, end: 0.5 },
    ],
    counters: { point: 0, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  const loadError = expectStoreError(() => store.load(selfDocument), 'geo-invalid-document')
  assert.ok(
    loadError.issues?.some((issue) => issue.code === 'geo-trimmed-curve-invalid'),
  )
  assert.equal(serializeArchDocument(store.document), documentBefore)
})

test('修剪/偏移曲线保存/重开：id、计数器、链与样式稳定', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const circle = createCircle(store, center, [0, 0, 1], 2)
  const trimmed = store.createTrimmedCurve(circle, 0, 0.5)
  const offset = store.createOffsetCurve(trimmed, 0.5, { color: '#112233' })
  store.updateTrimmedCurve(trimmed, { start: 0.25 })

  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, store.document)

  const reopened = new GeoStore(parsed.document)
  assert.deepEqual(reopened.document, store.document)
  assert.deepEqual(reopened.document.counters, { point: 1, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  // 计数器继续往后编：重开不会复用已保存的 cv 编号。
  assert.equal(reopened.createOffsetCurve(offset, 0.25), 'cv-4')

  const reopenedOffset = findGeoObject(reopened.document, offset)
  assert.ok(reopenedOffset !== undefined && reopenedOffset.kind === 'offset-curve')
  assert.equal(reopenedOffset.source, trimmed)
  assert.equal(reopenedOffset.distance, 0.5)
  assert.deepEqual(reopenedOffset.style, { color: '#112233' })
  const reopenedTrimmed = findGeoObject(reopened.document, trimmed)
  assert.ok(reopenedTrimmed !== undefined && reopenedTrimmed.kind === 'trimmed-curve')
  assert.equal(reopenedTrimmed.start, 0.25)

  const chain = resolveCurveChain(reopened.document, offset)
  assert.equal(chain.ok, true)
  if (!chain.ok) return
  assert.deepEqual(chain.steps.slice(1), [{ type: 'trim', start: 0.25, end: 0.5 }, { type: 'offset', distance: 0.5 }])
  const base = chain.steps[0]
  assert.ok(base !== undefined && base.type === 'base')
  assert.equal(base.spec.kind, 'nurbs')
  assert.deepEqual(base.spec.poles[0], [2, 0, 0])
})

// ─────────────────────── 三角网格（P176/M5b） ───────────────────────

/** 单位立方体：8 顶点、12 三角，朝向一致（体积 = 1 m³）。 */
function cubeGeometry(): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ])
  return { positions, indices }
}

test('网格：createMesh 生成 ms-N、一条 undo；undo/redo 恢复 base64 与计数器', () => {
  const store = new GeoStore()
  const cube = cubeGeometry()
  const mesh = store.createMesh(cube, { color: '#123456' })
  assert.equal(mesh, 'ms-1')
  assert.equal(store.history.undoLabel, '创建网格')
  assert.equal(store.history.depth, 1)
  assert.deepEqual(store.document.counters, { point: 0, curve: 0, surface: 0, mesh: 1, annotation: 0, layer: 1, block: 0 })

  const def = findGeoObject(store.document, mesh)
  assert.ok(def !== undefined && def.kind === 'mesh')
  assert.equal(def.vertexCount, 8)
  assert.equal(def.triangleCount, 12)
  assert.deepEqual(def.style, { color: '#123456' })
  assert.deepEqual(meshBounds(def), { min: [0, 0, 0], max: [1, 1, 1] })
  assert.equal(meshVolume(def), 1)
  assert.deepEqual([...decodeMeshDef(def).positions], [...cube.positions])

  store.undo()
  assert.equal(findGeoObject(store.document, mesh), undefined)
  assert.equal(store.document.counters.mesh, 0)
  store.redo()
  assert.equal(findGeoObject(store.document, mesh)?.kind, 'mesh')
  assert.equal(store.document.counters.mesh, 1)

  // 空网格也是合法对象（0 顶点/0 三角），便于“清空”语义。
  const empty = store.createMesh({ positions: new Float32Array(0), indices: new Uint32Array(0) })
  assert.equal(empty, 'ms-2')
  const emptyDef = findGeoObject(store.document, empty)
  assert.ok(emptyDef !== undefined && emptyDef.kind === 'mesh')
  assert.equal(meshBounds(emptyDef), undefined)
  assert.equal(meshVolume(emptyDef), 0)
})

test('网格：updateMesh 重新编码/校验，一条 undo；非法索引零写入', () => {
  const store = new GeoStore()
  const cube = cubeGeometry()
  const mesh = store.createMesh(cube)
  const depthBefore = store.history.depth

  const moved = new Float32Array(cube.positions)
  for (let index = 0; index < moved.length; index += 1) moved[index] = (moved[index] ?? 0) + 1
  const normals = new Float32Array(24).fill(0)
  store.updateMesh(mesh, { positions: moved, normals, style: { name: '立方体' } })
  assert.equal(store.history.depth, depthBefore + 1)
  assert.equal(store.history.undoLabel, '更新网格')

  const updated = findGeoObject(store.document, mesh)
  assert.ok(updated !== undefined && updated.kind === 'mesh')
  assert.deepEqual(meshBounds(updated), { min: [1, 1, 1], max: [2, 2, 2] })
  assert.equal(updated.vertexCount, 8)
  assert.ok(updated.normalsBase64 !== undefined)
  assert.deepEqual(updated.style, { name: '立方体' })

  // 非法索引：写闸门报 geo-invalid-document，issues 里是 geo-mesh-invalid；零写入。
  const badIndices = new Uint32Array(cube.indices)
  badIndices[0] = 99
  const before = serializeArchDocument(store.document)
  const error = expectStoreError(
    () => store.updateMesh(mesh, { indices: badIndices }),
    'geo-invalid-document',
  )
  assert.ok(error.issues?.some((issue) => issue.code === 'geo-mesh-invalid'))
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, depthBefore + 1)

  // 顶点数变化且未给法向：旧法向长度不匹配，自动丢弃而不是留下坏对象。
  const triangle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  store.updateMesh(mesh, { positions: triangle, indices: new Uint32Array([0, 1, 2]) })
  const smaller = findGeoObject(store.document, mesh)
  assert.ok(smaller !== undefined && smaller.kind === 'mesh')
  assert.equal(smaller.vertexCount, 3)
  assert.equal(smaller.normalsBase64, undefined)
})

test('网格：删除/图层/保存重开/批量创建与 v2 文档兼容', () => {
  const store = new GeoStore()
  const cube = cubeGeometry()
  const mesh = store.createMesh(cube)

  const layer = store.createLayer({ name: '网格层' })
  assert.deepEqual(store.assignLayer([mesh], layer), [mesh])
  assert.equal(findGeoObject(store.document, mesh)?.layerId, layer)

  // 批量创建同样走 encodeMesh，id 按 counters.mesh 递增。
  const batch = store.createObjects([
    { kind: 'mesh', positions: cube.positions, indices: cube.indices },
  ])
  assert.deepEqual(batch, ['ms-2'])
  assert.deepEqual(store.document.counters, { point: 0, curve: 0, surface: 0, mesh: 2, annotation: 0, layer: 2, block: 0 })

  // 保存/重开：网格字节、计数、图层归属都稳定。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.document, store.document)

  const reopened = new GeoStore(parsed.document)
  const reopenedMesh = findGeoObject(reopened.document, mesh)
  assert.ok(reopenedMesh !== undefined && reopenedMesh.kind === 'mesh')
  assert.deepEqual([...decodeMeshDef(reopenedMesh).indices], [...cube.indices])
  assert.equal(reopenedMesh.layerId, layer)
  assert.equal(reopened.createMesh(cube), 'ms-3')

  // 删除网格不涉及引用保护；一条 undo 恢复。
  const deleted = store.deleteObject(mesh)
  assert.deepEqual(deleted.deleted, [mesh])
  assert.equal(findGeoObject(store.document, mesh), undefined)
  store.undo()
  assert.equal(findGeoObject(store.document, mesh)?.kind, 'mesh')

  // 曲线统一后不迁移旧版本：v4 文档（即使只缺 counters.mesh）直接拒绝。
  const oldV4 = {
    ...parsed.document,
    version: 4,
    counters: { point: 0, curve: 0, surface: 0, layer: 1 },
  }
  const migrated = new GeoStore()
  expectStoreError(() => migrated.load(oldV4 as unknown as ArchDocument), 'geo-invalid-document')
})

test('批量更新：一次提交一条 undo，引用跟随，undo 全量还原', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([3, 4, 0])
  const p3 = store.createPoint([0, 2, 0])
  const line = createLine(store, p1, p2)
  const circle = createCircle(store, p3, [0, 0, 1], 2)
  const depthBefore = store.history.depth

  const updated = store.updateObjects([
    { id: p1, patch: { point: [1, 1, 0] } },
    { id: p2, patch: { point: [4, 5, 0] } },
    { id: p3, patch: { point: [1, 3, 0] } },
    // 曲线自带坐标：同一批里可以直接替换极点（nurbs 的唯一几何真值）。
    { id: line, patch: { controlPoints: [[1, 1, 0], [4, 5, 0]] } },
    { id: circle, patch: nurbsGeometryPatch(circleToNurbs([1, 3, 0], [0, 0, 1], 2.5)) },
  ])
  assert.deepEqual(updated, [p1, p2, p3, line, circle])
  // 是一批、不是四条历史。
  assert.equal(store.history.depth, depthBefore + 1)
  assert.equal(store.history.undoLabel, '批量更新几何对象')
  assert.equal(store.history.canRedo, false)

  // 坐标补丁落到文档；圆半径同样生效。
  const lineDef = findGeoObject(store.document, line)
  assert.ok(lineDef?.kind === 'nurbs-curve')
  const lineShape = classifyNurbsCurve(lineDef)
  assert.ok(lineShape?.kind === 'line')
  assert.deepEqual(lineShape.start, [1, 1, 0])
  assert.deepEqual(lineShape.end, [4, 5, 0])
  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  closeTo(circleShape.radius, 2.5)

  // 一条 undo 把整批还原（点、线、圆一起回到批前）。
  store.undo()
  assert.equal(store.history.depth, depthBefore)
  const restoredLine = findGeoObject(store.document, line)
  assert.ok(restoredLine?.kind === 'nurbs-curve')
  const restoredLineShape = classifyNurbsCurve(restoredLine)
  assert.ok(restoredLineShape?.kind === 'line')
  assert.deepEqual(restoredLineShape.start, [0, 0, 0])
  assert.deepEqual(restoredLineShape.end, [3, 4, 0])
  const restoredCircle = findGeoObject(store.document, circle)
  assert.ok(restoredCircle?.kind === 'nurbs-curve')
  const restoredCircleShape = classifyNurbsCurve(restoredCircle)
  assert.ok(restoredCircleShape?.kind === 'arc')
  closeTo(restoredCircleShape.radius, 2)
  // redo 恢复整批。
  store.redo()
  const redoneCircle = findGeoObject(store.document, circle)
  assert.ok(redoneCircle?.kind === 'nurbs-curve')
  const redoneCircleShape = classifyNurbsCurve(redoneCircle)
  assert.ok(redoneCircleShape?.kind === 'arc')
  closeTo(redoneCircleShape.radius, 2.5)
})

test('批量更新：空数组不产生历史；同一点重复出现只允许一次', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const depth = store.history.depth
  assert.deepEqual(store.updateObjects([]), [])
  assert.equal(store.history.depth, depth, '空批不开新历史')

  // 同一 id 两条补丁：不知道该以哪条为准，直接拒绝（避免“后写覆盖”的隐式规则）。
  const error = expectStoreError(
    () =>
      store.updateObjects([
        { id: p1, patch: { point: [1, 0, 0] } },
        { id: p1, patch: { point: [2, 0, 0] } },
      ]),
    'geo-invalid-patch',
  )
  assert.ok(error.message.includes(p1))
  assert.equal(store.history.depth, depth, '被拒绝的批量零写入（历史不变）')
  const def = findGeoObject(store.document, p1)
  assert.ok(def !== undefined && def.kind === 'point')
  assert.deepEqual(def.point, [0, 0, 0])
})

test('批量更新：未知 id / 字段与 kind 不符 / 几何非法都整批零写入', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([2, 0, 0])
  const p3 = store.createPoint([0, 2, 0])
  const line = createLine(store, p1, p2)
  const arc = createArc(store, p1, p3, p2)
  const depth = store.history.depth

  expectStoreError(
    () =>
      store.updateObjects([
        { id: p1, patch: { point: [9, 9, 9] } },
        { id: 'pt-99', patch: { point: [0, 0, 0] } },
      ]),
    'geo-not-found',
  )

  // 线的补丁里只有 point：该 kind 没有这个字段 → 报错，而不是静默忽略。
  expectStoreError(
    () => store.updateObjects([{ id: line, patch: { point: [1, 1, 1] } }]),
    'geo-invalid-patch',
  )

  // 字段形状合法但几何非法：把弧的极点写成重复点 → 写闸门的全量校验拒绝整批，
  // 前面合法的点移动也不许留下。
  expectStoreError(
    () =>
      store.updateObjects([
        { id: p1, patch: { point: [1, 0, 0] } },
        {
          id: arc,
          patch: {
            controlPoints: [[1, 0, 0], [1, 0, 0], [1, 0, 0]],
          },
        },
      ]),
    'geo-invalid-document',
  )

  assert.equal(store.history.depth, depth, '三次失败都没有新增历史')
  const def = findGeoObject(store.document, p1)
  assert.ok(def !== undefined && def.kind === 'point')
  assert.deepEqual(def.point, [0, 0, 0], '失败批次里的点移动没有落盘')
})

test('批量更新：混合 kind 的补丁按各自规则合并（曲线/曲面/网格）', () => {
  const store = new GeoStore()
  const center = store.createPoint([0, 0, 0])
  const through = store.createPoint([1, 1, 0])
  const end = store.createPoint([2, 0, 0])
  const spare = store.createPoint([0, 3, 0])
  const arc = createArc(store, center, through, end)
  const circle = createCircle(store, center, [0, 0, 1], 1)
  const surface = store.createPlanarSurface({ origin: center, u: through, v: end })
  const cube = cubeGeometry()
  const mesh = store.createMesh(cube)

  const shifted = new Float32Array(cube.positions)
  for (let index = 0; index < shifted.length; index += 3) {
    shifted[index] = (shifted[index] ?? 0) + 10
  }
  const sparePoint = pointValue(store, spare)
  const movedArc = arcShape(sparePoint, pointValue(store, through), pointValue(store, end))
  const flippedCircle = circleToNurbs(pointValue(store, center), [0, 0, -1], 1)
  assert.ok(flippedCircle !== undefined)
  store.updateObjects([
    { id: arc, patch: nurbsGeometryPatch(movedArc) },
    { id: circle, patch: nurbsGeometryPatch(flippedCircle) },
    { id: surface, patch: { origin: spare, u: through, v: end } },
    { id: mesh, patch: { positions: shifted } },
  ])
  const arcDef = findGeoObject(store.document, arc)
  assert.ok(arcDef?.kind === 'nurbs-curve')
  const arcStart = sampleCurve(store.document, arcDef)[0]
  assert.ok(arcStart !== undefined)
  closeTo(arcStart[0], 0, 1e-12)
  closeTo(arcStart[1], 3, 1e-12)
  const circleDef = findGeoObject(store.document, circle)
  assert.ok(circleDef?.kind === 'nurbs-curve')
  const circleShape = classifyNurbsCurve(circleDef)
  assert.ok(circleShape?.kind === 'arc')
  assert.deepEqual(circleShape.normal, [0, 0, -1])
  const surfaceDef = findGeoObject(store.document, surface)
  assert.ok(surfaceDef !== undefined && surfaceDef.kind === 'planar-surface')
  assert.equal(surfaceDef.boundaries.length, 1)
  const meshDef = findGeoObject(store.document, mesh)
  assert.ok(meshDef !== undefined && meshDef.kind === 'mesh')
  const positions = decodeMeshDef(meshDef).positions
  assert.equal(positions[0], 10, '网格顶点整体平移了 10')
})

// ─────────────────────── 真 NURBS 曲线（P206/阶段 B） ───────────────────────

test('NURBS 创建：cv- 前缀/共用 curve 计数器，一次写一条 undo 且 redo 恢复', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 1, 0])
  const p3 = store.createPoint([2, 0, 0])
  const nurbs = store.createNurbsCurve({
    degree: 2,
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })

  assert.equal(nurbs, 'cv-1')
  assert.equal(store.document.counters.curve, 1)
  assert.equal(store.history.undoLabel, '创建 NURBS 曲线')
  const def = findGeoObject(store.document, nurbs)
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  assert.deepEqual(def.controlPoints, [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  assert.deepEqual(def.knots, [0, 1])
  assert.deepEqual(def.multiplicities, [3, 3])
  assert.equal(def.periodic, false)
  assert.equal('weights' in def, false, '缺省 weights 不落空数组')

  store.undo()
  assert.equal(findGeoObject(store.document, nurbs), undefined)
  assert.equal(store.document.counters.curve, 0)
  store.redo()
  assert.equal(findGeoObject(store.document, nurbs)?.kind, 'nurbs-curve')
})

test('NURBS 更新：权/节点/极点各一条 undo，移动极点后 curve-spec 跟随', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 1, 0])
  const p3 = store.createPoint([2, 0, 0])
  const nurbs = store.createNurbsCurve({
    degree: 2,
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  const before = serializeArchDocument(store.document)

  store.updateNurbsCurve(nurbs, { weights: [1, 0.5, 1] })
  assert.equal(store.history.undoLabel, '更新 NURBS 曲线')
  store.updateNurbsCurve(nurbs, { knots: [0, 2] })
  store.updateNurbsCurve(nurbs, { controlPoints: [p3, p2, p1] })
  assert.equal(store.history.depth, 7, '创建点×3 + 创建曲线，再加三次更新')

  // 改极点坐标：曲线自带坐标，spec 立即跟随（移动 point 不再影响曲线）。
  store.updateNurbsCurve(nurbs, {
    controlPoints: [
      [2, 0, 0],
      [5, 1, 0],
      [0, 0, 0],
    ],
  })
  const resolution = resolveCurveChain(store.document, nurbs)
  assert.equal(resolution.ok, true)
  if (!resolution.ok) return
  const base = resolution.steps[0]
  assert.ok(base !== undefined && base.type === 'base' && base.spec.kind === 'nurbs')
  assert.deepEqual(base.spec.weights, [1, 0.5, 1])
  assert.deepEqual(base.spec.knots, [0, 2])
  assert.deepEqual(base.spec.poles, [
    [2, 0, 0],
    [5, 1, 0],
    [0, 0, 0],
  ])

  // 4 次更新 = 4 条 undo；全部撤掉后回到创建后的快照。
  for (let index = 0; index < 4; index += 1) store.undo()
  assert.equal(serializeArchDocument(store.document), before)
})

test('NURBS 失败零写入：重数和/权重长度/重复极点都不落盘、不进历史', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 1, 0])
  const p3 = store.createPoint([2, 0, 0])
  const nurbs = store.createNurbsCurve({
    degree: 2,
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  const before = serializeArchDocument(store.document)
  const depth = store.history.depth

  expectStoreError(
    () => store.updateNurbsCurve(nurbs, { multiplicities: [3, 2] }),
    'geo-invalid-document',
  )
  expectStoreError(
    () => store.updateNurbsCurve(nurbs, { weights: [1, 0] }),
    'geo-invalid-document',
  )
  expectStoreError(
    () =>
      store.createNurbsCurve({
        degree: 2,
        controlPoints: [p1, p2, p1],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      }),
    'geo-invalid-document',
  )
  expectStoreError(
    () =>
      store.createNurbsCurve({
        degree: 2,
        controlPoints: [p1, p2, p3],
        weights: [1, 1],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      }),
    'geo-invalid-document',
  )
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, depth)
})

test('NURBS 与点解耦：删除极点不再被曲线阻塞；保存/打开恢复', () => {
  const store = new GeoStore()
  const p1 = store.createPoint([0, 0, 0])
  const p2 = store.createPoint([1, 1, 0])
  const p3 = store.createPoint([2, 0, 0])
  const nurbs = store.createNurbsCurve({
    degree: 2,
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })

  // v3：极点自带坐标，点对象只是“创建时的输入”，删除它不产生引用保护。
  const deleted = store.deleteObject(p1)
  assert.deepEqual(deleted.deleted, [p1])
  assert.equal(findGeoObject(store.document, nurbs)?.kind, 'nurbs-curve')

  // 保存 → 重新打开：nurbs 的极点数/重数/periodic 与 curve 计数器都恢复。
  const serialized = serializeArchDocument(store.document)
  const parsed = parseArchDocument(JSON.parse(serialized) as unknown)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopenedDocument = findGeoObject(parsed.document, nurbs)
  assert.ok(reopenedDocument !== undefined && reopenedDocument.kind === 'nurbs-curve')
  assert.deepEqual(reopenedDocument.controlPoints, [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  const reopened = new GeoStore(parsed.document)
  const reopenedNurbs = reopened.createNurbsCurve({
    degree: 1,
    controlPoints: [p2, p3],
    knots: [0, 1],
    multiplicities: [2, 2],
    periodic: false,
  })
  // 删除不回收编号：原 cv-1 仍在，新曲线是 cv-2。
  assert.equal(reopenedNurbs, 'cv-2')
  assert.deepEqual(reopened.document.counters, {
    point: 3,
    curve: 2,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
})

test('NURBS 批量创建/更新：同批前向引用合法，一条 undo 全量还原', () => {
  const store = new GeoStore()
  const ids = store.createObjects([
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'point', point: [1, 1, 0] },
    { kind: 'point', point: [2, 0, 0] },
    {
      kind: 'nurbs-curve',
      degree: 2,
      controlPoints: ['pt-1', 'pt-2', 'pt-3'],
      knots: [0, 1],
      multiplicities: [3, 3],
      periodic: false,
    },
  ])
  assert.deepEqual(ids, ['pt-1', 'pt-2', 'pt-3', 'cv-1'])
  assert.equal(store.history.depth, 1)

  store.updateObjects([{ id: 'cv-1', patch: { weights: [1, 0.5, 1] } }])
  const def = findGeoObject(store.document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  assert.deepEqual(def.weights, [1, 0.5, 1])

  store.undo()
  const reverted = findGeoObject(store.document, 'cv-1')
  assert.ok(reverted !== undefined && reverted.kind === 'nurbs-curve')
  assert.equal('weights' in reverted, false)
})

// ─────────────────────── S4 高级曲面编辑（offset/shell/flip） ───────────────────────

test('S4 偏移曲面：source + 非零距离、一条 undo、更新/翻转可逆', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const planar = store.createPlanarSurface([curves.planarBoundary])
  const depth = store.history.depth

  const offset = store.createOffsetSurface(planar, 0.5)
  assert.equal(offset, 'sf-2')
  const def = surfaceDef(store, offset)
  assert.equal(def.kind, 'offset-surface')
  assert.equal(def.id, offset)
  assert.equal(def.kind === 'offset-surface' ? def.source : null, planar)
  assert.equal(def.kind === 'offset-surface' ? def.distance : null, 0.5)
  assert.equal(store.history.depth, depth + 1)

  store.updateOffsetSurface(offset, { distance: -0.25 })
  const updated = surfaceDef(store, offset)
  assert.equal(updated.kind === 'offset-surface' ? updated.distance : null, -0.25)
  store.undo()
  const reverted = surfaceDef(store, offset)
  assert.equal(reverted.kind === 'offset-surface' ? reverted.distance : null, 0.5)

  // 方向翻转是 options.flipped：一条 update，链解析会在末尾加 flip。
  store.updateObjects([{ id: offset, patch: { options: { flipped: true } } }])
  const flipped = surfaceDef(store, offset)
  assert.equal(flipped.kind === 'offset-surface' ? flipped.options?.flipped : undefined, true)
  store.undo()
  const unflipped = surfaceDef(store, offset)
  assert.equal(unflipped.kind === 'offset-surface' ? unflipped.options?.flipped : undefined, undefined)
})

test('S4 壳曲面：正壁厚、创建/更新/undo；非法距离与壁厚零写入', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const planar = store.createPlanarSurface([curves.planarBoundary])
  const depth = store.history.depth
  const shell = store.createShellSurface(planar, 0.1)
  const def = surfaceDef(store, shell)
  assert.equal(def.kind, 'shell-surface')
  assert.equal(def.kind === 'shell-surface' ? def.thickness : null, 0.1)
  assert.equal(def.kind === 'shell-surface' ? def.source : null, planar)
  assert.equal(store.history.depth, depth + 1)
  store.updateShellSurface(shell, { thickness: 0.2 })
  const updated = surfaceDef(store, shell)
  assert.equal(updated.kind === 'shell-surface' ? updated.thickness : null, 0.2)
  store.undo()

  const before = serializeArchDocument(store.document)
  const historyBefore = store.history.depth
  for (const action of [
    () => store.createOffsetSurface(planar, 0),
    () => store.createShellSurface(planar, 0),
    () => store.createShellSurface(planar, -0.1),
    () => store.createOffsetSurface(curves.planarBoundary, 0.5),
  ]) {
    expectStoreError(action, 'geo-invalid-document')
  }
  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, historyBefore)
})

test('S4 链解析：offset/shell 追加步骤，flipped 追加 flip，来源保留', () => {
  const store = new GeoStore()
  const curves = createSurfaceCurves(store)
  const planar = store.createPlanarSurface([curves.planarBoundary])
  const offset = store.createOffsetSurface(planar, 0.5)
  const offsetChain = resolveSurfaceChain(store.document, offset)
  assert.equal(offsetChain.ok, true)
  if (offsetChain.ok) {
    assert.deepEqual(
      offsetChain.steps.map((step) => step.type),
      ['surface', 'offset'],
    )
    assert.equal(offsetChain.sourceIds[0], planar)
  }

  store.updateObjects([{ id: offset, patch: { options: { flipped: true } } }])
  const flippedChain = resolveSurfaceChain(store.document, offset)
  assert.equal(flippedChain.ok, true)
  if (flippedChain.ok) {
    assert.deepEqual(
      flippedChain.steps.map((step) => step.type),
      ['surface', 'offset', 'flip'],
    )
  }

  const shell = store.createShellSurface(offset, 0.1)
  const shellChain = resolveSurfaceChain(store.document, shell)
  assert.equal(shellChain.ok, true)
  if (shellChain.ok) {
    assert.deepEqual(
      shellChain.steps.map((step) => step.type),
      ['surface', 'offset', 'flip', 'shell'],
    )
  }

  // 保存/重开：新 kind、source/distance/thickness、options.flipped 全部保留。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = parsed.document
  assert.equal(reopened.objects.length, store.document.objects.length)
  const reopenedOffset = findGeoObject(reopened, offset)
  assert.ok(reopenedOffset !== undefined && reopenedOffset.kind === 'offset-surface')
  if (reopenedOffset.kind === 'offset-surface') {
    assert.equal(reopenedOffset.source, planar)
    assert.equal(reopenedOffset.distance, 0.5)
    assert.equal(reopenedOffset.options?.flipped, true)
  }
  const reopenedShell = findGeoObject(reopened, shell)
  assert.ok(reopenedShell !== undefined && reopenedShell.kind === 'shell-surface')
  if (reopenedShell.kind === 'shell-surface') {
    assert.equal(reopenedShell.source, offset)
    assert.equal(reopenedShell.thickness, 0.1)
  }
})

test('多重曲面（P259）：BRep/拓扑/网格落文档、一条 undo、保存/重开保留', () => {
  const store = new GeoStore()
  const boundary = createPolyline(store,
    [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
    true,
  )
  const base = store.createPlanarSurface(boundary)
  const before = store.document
  const brepBase64 = Buffer.from('ISO-10303-21;\nFAKE BREP\n').toString('base64')
  const brep = { codec: 'occt-brep@1' as const, dataBase64: brepBase64 }
  const id = store.createPolySurface({
    sources: [base],
    brep,
    topology: {
      solid: false,
      faces: [{ area: 16 }],
      edges: [
        { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] },
        { points: [[4, 0, 0], [4, 4, 0]], faceIndices: [0] },
      ],
    },
    mesh: {
      positions: Float32Array.from([0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    },
    area: 16,
    bounds: { min: [0, 0, 0], max: [4, 4, 0] },
    valid: true,
    style: { name: '组合屋面' },
  })
  assert.equal(id, 'sf-2')
  const document = store.document
  assert.equal(document.counters.surface, 2)
  const object = findGeoObject(document, id)
  assert.ok(object?.kind === 'polysurface')
  assert.deepEqual(object.sources, [base])
  assert.deepEqual(object.brep, brep)
  assert.equal(object.topology.faces.length, 1)
  assert.equal(object.topology.edges[1]?.points[1]?.[1], 4)
  assert.equal(object.mesh.triangleCount, 2)
  assert.equal(object.mesh.vertexCount, 4)
  assert.equal(object.mesh.normalsBase64 === undefined, false)
  assert.equal(object.area, 16)
  assert.deepEqual(object.bounds, { min: [0, 0, 0], max: [4, 4, 0] })
  assert.equal(object.valid, true)
  assert.equal(object.style?.name, '组合屋面')
  assert.deepEqual(refsOf(object), [base])
  assert.deepEqual(documentBounds(store.document), { min: [0, 0, 0], max: [4, 4, 0] })

  // 保存/重开：字节/拓扑/网格/样式/引用都保留。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = parsed.document
  assert.equal(validateArchDocument(reopened).filter((issue) => issue.severity === 'error').length, 0)
  assert.equal(reopened.objects.length, document.objects.length)
  const roundTrip = findGeoObject(reopened, id)
  assert.ok(roundTrip?.kind === 'polysurface')
  assert.deepEqual(roundTrip.brep, brep)
  assert.equal(roundTrip.mesh.triangleCount, 2)

  // 一条 undo 回到创建前（对象、计数器、面积都不残留）。
  store.undo()
  assert.equal(store.document.objects.length, before.objects.length)
  assert.equal(findGeoObject(store.document, id), undefined)
  assert.equal(store.document.counters.surface, 1)
  store.redo()
  assert.equal(findGeoObject(store.document, id)?.kind, 'polysurface')
})

test('多重曲面（P261）：逐面 triangleCount 与 faceColors patch / 保存重开', () => {
  const store = new GeoStore()
  const brepBase64 = Buffer.from('fake-brep-p261').toString('base64')
  const id = store.createPolySurface({
    brep: { codec: 'occt-brep@1', dataBase64: brepBase64 },
    topology: {
      solid: false,
      faces: [
        { area: 16, triangleCount: 1 },
        { area: 9, triangleCount: 1 },
      ],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    },
    area: 25,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  })
  const created = findGeoObject(store.document, id)
  assert.ok(created?.kind === 'polysurface')
  // 逐面三角形计数随文档保存（面/三角形映射的前提）。
  assert.equal(created.topology.faces[0]?.triangleCount, 1)
  assert.equal(created.topology.faces[1]?.triangleCount, 1)

  // faceColors patch：整表替换 + 一条 undo；空对象 = 清除全部覆盖。
  store.updatePolySurface(id, { faceColors: { '0': '#FF0000', '1': '#00FF00' } })
  const patched = findGeoObject(store.document, id)
  assert.ok(patched?.kind === 'polysurface')
  if (patched?.kind === 'polysurface') {
    assert.deepEqual(patched.faceColors, { 0: '#FF0000', 1: '#00FF00' })
  }
  store.undo()
  const undone = findGeoObject(store.document, id)
  assert.ok(undone?.kind === 'polysurface')
  if (undone?.kind === 'polysurface') assert.equal(undone.faceColors, undefined)

  store.updatePolySurface(id, { faceColors: { '0': '#FF0000' } })
  store.updatePolySurface(id, { faceColors: {} })
  const cleared = findGeoObject(store.document, id)
  assert.ok(cleared?.kind === 'polysurface')
  if (cleared?.kind === 'polysurface') assert.deepEqual(cleared.faceColors, {})

  // 保存/重开：triangleCount 与 faceColors 都保留。
  const parsed = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const reopened = findGeoObject(parsed.document, id)
  assert.ok(reopened?.kind === 'polysurface')
  assert.equal(reopened.topology.faces[1]?.triangleCount, 1)
  assert.deepEqual(reopened.faceColors, {})
})

test('多重曲面（P266）：重建快照一条 undo，保留样式/溯源并按新面数裁剪逐面颜色', () => {
  const store = new GeoStore()
  const brepBase64 = Buffer.from('fake-brep-p266').toString('base64')
  const brep = { codec: 'occt-brep@1' as const, dataBase64: brepBase64 }
  const meshOf = (withNormals: number | undefined) => ({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    ...(withNormals === undefined ? {} : { normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]) }),
  })
  const id = store.createPolySurface({
    brep,
    topology: {
      solid: false,
      faces: [
        { area: 16, triangleCount: 1 },
        { area: 9, triangleCount: 1 },
      ],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: meshOf(2),
    area: 25,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
    editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [0, 1] }],
    style: { name: '面块', color: '#112233' },
  })
  store.updatePolySurface(id, { faceColors: { '0': '#FF0000', '1': '#00FF00' } })
  const before = findGeoObject(store.document, id)
  assert.ok(before?.kind === 'polysurface')
  assert.equal(before.editHistory?.[0]?.op, 'split')
  const depthBefore = store.history.depth

  // 重建：面数从 2 → 1（内核重写了 B-Rep），面积一起变。
  store.recapturePolySurface(id, {
    brep: {
      codec: 'occt-brep@1',
      dataBase64: Buffer.from('fake-brep-p266-rebuilt').toString('base64'),
    },
    topology: {
      solid: false,
      faces: [{ area: 25, triangleCount: 2 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh: meshOf(1),
    area: 25,
    bounds: { min: [0, 0, 0], max: [2, 2, 0] },
    valid: true,
  })
  assert.equal(store.history.depth, depthBefore + 1)
  const rebuilt = findGeoObject(store.document, id)
  assert.ok(rebuilt?.kind === 'polysurface')
  if (rebuilt?.kind !== 'polysurface') return
  assert.equal(rebuilt.id, id)
  assert.equal(rebuilt.topology.faces.length, 1)
  assert.equal(rebuilt.mesh.triangleCount, 2)
  assert.equal(rebuilt.area, 25)
  assert.deepEqual(rebuilt.bounds.max, [2, 2, 0])
  // 样式/溯源/来源保留；越界的逐面颜色（面 1）被裁掉。
  assert.equal(rebuilt.style?.name, '面块')
  assert.equal(rebuilt.style?.color, '#112233')
  assert.deepEqual(rebuilt.editHistory, [{ op: 'split', sourceId: 'sf-9', faces: [0, 1] }])
  assert.deepEqual(rebuilt.faceColors, { 0: '#FF0000' })

  store.undo()
  const undone = findGeoObject(store.document, id)
  assert.ok(undone?.kind === 'polysurface')
  if (undone?.kind === 'polysurface') {
    assert.equal(undone.topology.faces.length, 2)
    assert.equal(undone.mesh.triangleCount, 2)
    assert.deepEqual(undone.faceColors, { 0: '#FF0000', 1: '#00FF00' })
  }

  // 非多重曲面：重建必须报 kind 不匹配，而不是静默改成别的 kind。
  const pointId = store.createPoint([0, 0, 0])
  assert.throws(() =>
    store.recapturePolySurface(pointId, {
      brep,
      topology: { solid: false, faces: [{ area: 1 }], edges: [] },
      mesh: meshOf(undefined),
      area: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      valid: true,
    }),
  )
})

test('网格：quad 元数据写闸门语义（P288）——显式给/几何不变保留/几何变丢弃', () => {
  const store = new GeoStore()
  const cube = cubeGeometry()
  const mesh = store.createMesh(cube)
  const quad = {
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    faceVertices: Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ]),
  }
  const def = () => {
    const object = findGeoObject(store.document, mesh)
    assert.ok(object !== undefined && object.kind === 'mesh')
    return object
  }

  store.updateMesh(mesh, { quad })
  assert.equal(def().quad?.faceCount, 6)
  assert.equal(def().quad?.quadCount, 6)
  const decoded = decodeMeshQuad(def())
  assert.ok(decoded !== undefined)
  assert.deepEqual([...decoded.faceOffsets], [...quad.faceOffsets])
  assert.deepEqual([...decoded.faceVertices], [...quad.faceVertices])

  // 只改样式、几何没变：quad 保留。
  store.updateMesh(mesh, { style: { name: '四边立方体' } })
  assert.ok(def().quad !== undefined)

  // 几何变了又没显式给 quad：旧拓扑丢弃（否则面顶点下标会指向错的顶点）。
  const moved = new Float32Array(cube.positions)
  moved[0] = (moved[0] ?? 0) + 1
  store.updateMesh(mesh, { positions: moved })
  assert.equal(def().quad, undefined)

  // 再次给 quad 后显式 undefined：删除。
  store.updateMesh(mesh, { quad })
  assert.ok(def().quad !== undefined)
  store.updateMesh(mesh, { quad: undefined })
  assert.equal(def().quad, undefined)

  // 坏拓扑（末项与 faceVertices 长度不一致）→ 写闸门拒绝、零写入。
  const before = serializeArchDocument(store.document)
  const error = expectStoreError(
    () =>
      store.updateMesh(mesh, {
        quad: { faceOffsets: Uint32Array.from([0, 4, 8]), faceVertices: quad.faceVertices },
      }),
    'geo-invalid-document',
  )
  assert.ok(error.issues?.some((issue) => issue.code === 'geo-mesh-invalid'))
  assert.equal(serializeArchDocument(store.document), before)
})

test('网格：createMesh 可带 quad 元数据（P288，复制/变换保留拓扑）', () => {
  const store = new GeoStore()
  const cube = cubeGeometry()
  const quad = {
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    faceVertices: Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ]),
  }
  const id = store.createMesh(cube, undefined, quad)
  const object = findGeoObject(store.document, id)
  assert.ok(object !== undefined && object.kind === 'mesh')
  assert.equal(object.quad?.faceCount, 6)
  assert.equal(object.quad?.quadCount, 6)
  // 保存重开：quad 跟着文档走。
  const reopened = parseArchDocument(
    JSON.parse(serializeArchDocument(store.document)),
  )
  assert.equal(reopened.ok, true)
  if (!reopened.ok) return
  const reopenedMesh = reopened.document.objects.find((entry) => entry.id === id)
  assert.ok(reopenedMesh !== undefined && reopenedMesh.kind === 'mesh')
  assert.deepEqual(reopenedMesh.quad, object.quad)
})

// ─────────────────────── 文档级 NURBS 曲面（P293） ───────────────────────

/** 3×3 平面控制网 + clamped 均匀节点（双 2 度）。 */
function nurbsSurfaceInput(): CreateNurbsSurfaceInput {
  return {
    degreeU: 2,
    degreeV: 2,
    poles: [
      [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
      [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
      [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
    ],
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  }
}

test('P293 NURBS 曲面创建：sf- 前缀/共用 surface 计数器，一条 undo，保存重开一致', () => {
  const store = new GeoStore()
  const id = store.createNurbsSurface(nurbsSurfaceInput())
  assert.equal(id, 'sf-1')
  assert.equal(store.document.counters.surface, 1)
  assert.equal(store.history.undoLabel, '创建 NURBS 曲面')
  const def = findGeoObject(store.document, id)
  assert.ok(def !== undefined && def.kind === 'nurbs-surface')
  assert.deepEqual(def.poles, nurbsSurfaceInput().poles)
  assert.deepEqual(def.knotsU, [0, 1])
  assert.deepEqual(def.multiplicitiesV, [3, 3])
  assert.equal(def.closedU, false)
  assert.equal('weights' in def, false, '缺省 weights 不落空网格')

  // 一条 undo / redo
  store.undo()
  assert.equal(findGeoObject(store.document, id), undefined)
  assert.equal(store.document.counters.surface, 0)
  store.redo()
  assert.equal(findGeoObject(store.document, id)?.kind, 'nurbs-surface')

  // 保存/重开：控制网随文档走（重开后极点坐标一致）。
  const reopened = parseArchDocument(JSON.parse(serializeArchDocument(store.document)))
  assert.equal(reopened.ok, true)
  if (!reopened.ok) return
  const reopenedDef = reopened.document.objects.find((entry) => entry.id === id)
  assert.ok(reopenedDef !== undefined && reopenedDef.kind === 'nurbs-surface')
  assert.deepEqual(reopenedDef.poles, nurbsSurfaceInput().poles)
  assert.equal(reopenedDef.degreeU, 2)
  assert.equal(reopenedDef.degreeV, 2)
})

test('P293 NURBS 曲面极点移动：一条 undo，撤销恢复旧坐标，非法网格零写入', () => {
  const store = new GeoStore()
  const id = store.createNurbsSurface(nurbsSurfaceInput())
  const before = store.document
  const poles = nurbsSurfaceInput().poles.map((row) =>
    row.map((point): [number, number, number] => [point[0], point[1], point[2]]),
  )
  const movedRow = poles[1]
  assert.ok(movedRow !== undefined)
  movedRow[1] = [1, 1, 3]
  store.updateNurbsSurface(id, { poles })
  assert.equal(store.history.undoLabel, '更新 NURBS 曲面')
  const moved = findGeoObject(store.document, id)
  assert.ok(moved !== undefined && moved.kind === 'nurbs-surface')
  assert.deepEqual(moved.poles[1]?.[1], [1, 1, 3])
  // 表面签名/包围盒跟随新极点（文档层不缓存几何）。
  const bounds = documentBounds(store.document)
  assert.deepEqual(bounds?.max, [2, 2, 3])

  store.undo()
  assert.deepEqual(findGeoObject(store.document, id)?.kind, 'nurbs-surface')
  const restored = findGeoObject(store.document, id)
  assert.ok(restored !== undefined && restored.kind === 'nurbs-surface')
  assert.deepEqual(restored.poles[1]?.[1], [1, 1, 0])

  // 非法（重数之和对不上）零写入：文档与历史都不变。
  const snapshot = serializeArchDocument(store.document)
  const depth = store.history.depth
  assert.throws(() =>
    store.updateNurbsSurface(id, { multiplicitiesU: [2, 2] }),
  )
  assert.equal(serializeArchDocument(store.document), snapshot)
  assert.equal(store.history.depth, depth)
  void before
})

test('P293 NURBS 曲面校验：非 clamped 节点/权形状错误拒绝且零写入', () => {
  const store = new GeoStore()
  assert.throws(() =>
    store.createNurbsSurface({
      ...nurbsSurfaceInput(),
      knotsU: [0, 0.5, 1],
      multiplicitiesU: [2, 1, 2],
      degreeU: 1,
    }),
  )
  assert.equal(store.document.objects.length, 0)
  assert.equal(store.history.depth, 0)
  assert.throws(() =>
    store.createNurbsSurface({
      ...nurbsSurfaceInput(),
      weights: [[1, 1, 1], [1, 1, 1]],
    }),
  )
  assert.equal(store.document.objects.length, 0)
})
