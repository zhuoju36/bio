/**
 * `bio-3dm` 的集成测试：全部跑**真实 rhino3dm wasm**（没有内存替身）。
 *
 * 覆盖决策点而不是行数：
 *  - 图层树（父/子、颜色、可见、锁定）与单位换算；
 *  - 点/线/圆/椭圆/弧/折线/样条/网格的导入导出；
 *  - 往返后对象数/关键坐标/层数稳定（v3 曲线自带坐标，不再生成控制点）；
 *  - 无图层、空文档、坏字节、不支持类型（必须告警，不能静默）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blockInstanceBounds,
  circleToNurbs,
  decodeMeshDef,
  arcCurveShape,
  emptyArchDocument,
  ellipseCurveShape,
  encodeMesh,
  encodeMeshPoly,
  evaluateCurveShape,
  evaluateNurbsCurve,
  polylineCurveShape,
  findGeoObject,
  hasGeoErrors,
  lineCurveShape,
  lineToNurbs,
  meshVolume,
  splineToNurbs,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCounters,
  GeoCurveShape,
  GeoNurbsCurveShape,
  GeoObjectDef,
} from '@building-in-one/bio-geo'
import type { File3dm, GeometryBase, Layer, NurbsCurve, ObjectAttributes } from 'rhino3dm'

import { BIO_3DM_MAX_IMPORT_BYTES, Bio3dmError, export3dm, import3dm } from './index.ts'
import { rhino } from './rhino.ts'

/** 有理二次圆/椭圆的中间权重。 */
const CONIC_WEIGHT = Math.SQRT1_2
const HALF_PI = Math.PI / 2

type GeoObjectOfKind<K extends GeoObjectDef['kind']> = Extract<GeoObjectDef, { kind: K }>

function requireDefined<T>(value: T | undefined, label: string): T {
  assert.ok(value !== undefined, `${label} 应该存在`)
  return value
}

/** 取指定 kind 的对象；不存在时让测试失败并给出类型名。 */
function requireKind<K extends GeoObjectDef['kind']>(
  document: ArchDocument,
  kind: K,
): GeoObjectOfKind<K> {
  const found = document.objects.find(
    (object): object is GeoObjectOfKind<K> => object.kind === kind,
  )
  assert.ok(found !== undefined, `文档里应存在 ${kind} 对象`)
  return found
}

/** 按 kind 取对象（v6 类型化曲线直接按 kind 找）。 */
function requireCurve<K extends GeoObjectDef['kind']>(
  document: ArchDocument,
  kind: K,
): GeoObjectOfKind<K> {
  return requireKind(document, kind)
}

/** 圆弧扫角（整圆 2π）。 */
function sweepOf(arc: Extract<GeoObjectDef, { kind: 'arc' }>): number {
  const twoPi = Math.PI * 2
  const sweep = (arc.endAngle - arc.startAngle) % twoPi
  return sweep <= 0 ? sweep + twoPi : sweep
}

/** 把构造器产出的曲线形状补成文档对象；形状为 undefined 时让测试失败。 */
function nurbsObject(
  shape: GeoNurbsCurveShape | undefined,
  id: string,
  layerId = 'ly-1',
): Extract<GeoObjectDef, { kind: 'nurbs-curve' }> {
  assert.ok(shape !== undefined, `${id} 的曲线构造失败`)
  return { ...shape, id, layerId }
}

/** 3dm 往返的坐标会带 1e-15 量级浮点噪声：按 1e-9 比较。 */
function assertPointClose(actual: readonly number[], expected: readonly number[]): void {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < actual.length; index += 1) {
    const a = actual[index] ?? 0
    const b = expected[index] ?? 0
    assert.ok(Math.abs(a - b) < 1e-9, `坐标分量 ${index}：期望 ${b}，实际 ${a}`)
  }
}

function assertValidDocument(document: ArchDocument): void {
  const issues = validateArchDocument(document)
  assert.equal(hasGeoErrors(issues), false, `导入/导出的文档必须合法：${JSON.stringify(issues)}`)
}

function makeFile(unit: 'Meters' | 'Millimeters' = 'Meters'): File3dm {
  const file = new rhino.File3dm()
  file.settings().modelUnitSystem =
    unit === 'Meters' ? rhino.UnitSystem.Meters : rhino.UnitSystem.Millimeters
  return file
}

/** 加一层，返回它在 layer table 里的索引。 */
function addLayer(
  file: File3dm,
  name: string,
  options: {
    color?: { r: number; g: number; b: number }
    parentIndex?: number
    visible?: boolean
    locked?: boolean
  } = {},
): number {
  const layer: Layer = new rhino.Layer()
  layer.name = name
  if (options.color !== undefined) layer.color = { ...options.color, a: 255 }
  if (options.parentIndex !== undefined) {
    layer.parentLayerId = file.layers().get(options.parentIndex).id
  }
  if (options.visible !== undefined) layer.visible = options.visible
  if (options.locked !== undefined) layer.locked = options.locked
  return file.layers().add(layer)
}

function attributes(layerIndex: number): ObjectAttributes {
  const objectAttributes = new rhino.ObjectAttributes()
  objectAttributes.layerIndex = layerIndex
  return objectAttributes
}

/**
 * 用标准 OpenNURBS 形式（9 个有理二次控制点、权重 1/√2、节点 0..2π）构造
 * 整圆/整椭圆。测试里**独立写一遍**而不是复用 `buildConicNurbs`，这样导入
 * 解析器验的是“能否读懂标准 3dm 曲线”，不是“能否读懂自己写出的对象”。
 */
function conicCurve(
  center: readonly [number, number, number],
  majorAxis: readonly [number, number, number],
  minorAxis: readonly [number, number, number],
  majorRadius: number,
  minorRadius: number,
): NurbsCurve {
  const [cx, cy, cz] = center
  const point = (
    majorSign: number,
    minorSign: number,
    weight: number,
  ): [number, number, number, number] => [
    cx + majorAxis[0] * majorRadius * majorSign + minorAxis[0] * minorRadius * minorSign,
    cy + majorAxis[1] * majorRadius * majorSign + minorAxis[1] * minorRadius * minorSign,
    cz + majorAxis[2] * majorRadius * majorSign + minorAxis[2] * minorRadius * minorSign,
    weight,
  ]
  const controlPoints: [number, number, number, number][] = [
    point(1, 0, 1),
    point(1, 1, CONIC_WEIGHT),
    point(0, 1, 1),
    point(-1, 1, CONIC_WEIGHT),
    point(-1, 0, 1),
    point(-1, -1, CONIC_WEIGHT),
    point(0, -1, 1),
    point(1, -1, CONIC_WEIGHT),
    point(1, 0, 1),
  ]
  const curve = new rhino.NurbsCurve(3, true, 3, 9)
  const points = curve.points()
  controlPoints.forEach((controlPoint, index) => {
    points.set(index, controlPoint)
  })
  const knots = curve.knots()
  const knotValues = [
    0,
    0,
    HALF_PI,
    HALF_PI,
    Math.PI,
    Math.PI,
    3 * HALF_PI,
    3 * HALF_PI,
    2 * Math.PI,
    2 * Math.PI,
  ]
  knotValues.forEach((knot, index) => {
    knots.set(index, knot)
  })
  return curve
}

/** 世界 XY 平面的整圆/整椭圆（测试里不需要重复算一般平面的正交基）。 */
function xyConic(
  center: readonly [number, number, number],
  majorRadius: number,
  minorRadius: number,
  rotation = 0,
): NurbsCurve {
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  return conicCurve(center, [cos, sin, 0], [-sin, cos, 0], majorRadius, minorRadius)
}

function documentWith(
  objects: readonly GeoObjectDef[],
  counters: Partial<GeoCounters> = {},
): ArchDocument {
  const base = emptyArchDocument()
  return { ...base, objects, counters: { ...base.counters, ...counters } }
}

/**
 * 主夹具：2 层（父子）+ 点 + 线 + 圆 + 椭圆。
 *
 * 线挂子层，点/圆/椭圆挂父层；线带对象颜色与锁定，用来验证 style 的导入。
 */
function buildMainFixture(): File3dm {
  const file = makeFile('Meters')
  addLayer(file, '结构', { color: { r: 255, g: 128, b: 0 } })
  addLayer(file, '梁', { parentIndex: 0, visible: false, locked: true })

  file.objects().addPoint([1, 2, 3], attributes(0))

  const lineAttributes = attributes(1)
  lineAttributes.colorSource = rhino.ObjectColorSource.ColorFromObject
  lineAttributes.objectColor = { r: 10, g: 20, b: 30, a: 255 }
  lineAttributes.mode = rhino.ObjectMode.Locked
  file.objects().addCurve(new rhino.LineCurve([0, 0, 0], [1, 0, 0]), lineAttributes)

  file.objects().addCurve(xyConic([0, 0, 0], 5, 5), attributes(0))
  file.objects().addCurve(xyConic([1, 2, 0], 3, 2), attributes(0))
  return file
}

test('import3dm：图层树/颜色/可见/锁定、单位与对象类型', () => {
  const result = import3dm(buildMainFixture().toByteArray())
  const document = result.document
  assertValidDocument(document)

  // 文档版本/单位
  assert.equal(document.version, 6)
  assert.equal(document.units, 'm')
  assert.equal(document.currentLayerId, 'ly-1')

  // 图层：父子关系 + 属性
  assert.equal(document.layers.length, 2)
  const parent = requireDefined(document.layers[0], '父图层')
  const child = requireDefined(document.layers[1], '子图层')
  assert.equal(parent.id, 'ly-1')
  assert.equal(parent.name, '结构')
  assert.equal(parent.color, '#FF8000')
  assert.equal(parent.visible, true)
  assert.equal(parent.locked, false)
  assert.equal(parent.order, 0)
  assert.equal(parent.parentId, undefined)
  assert.equal(child.id, 'ly-2')
  assert.equal(child.name, '梁')
  assert.equal(child.parentId, 'ly-1')
  assert.equal(child.visible, false)
  assert.equal(child.locked, true)

  // 对象计数：v3 曲线自带坐标，只为文件里真实存在的点建 point。
  assert.equal(document.counters.point, 1)
  assert.equal(document.counters.curve, 3)
  assert.equal(document.counters.layer, 2)
  assert.equal(document.objects.filter((object) => object.kind === 'point').length, 1)
  assert.equal(document.objects.filter((object) => object.kind !== 'point').length, 3)

  // 点坐标
  const standalonePoint = requireDefined(
    document.objects.find((object) => object.kind === 'point' && object.point[0] === 1),
    '独立点',
  )
  assert.deepEqual(standalonePoint.kind === 'point' ? standalonePoint.point : undefined, [1, 2, 3])

  // v6：圆/椭圆/线直接落成 typed 曲线（3dm 源类型保真）。
  const curveKinds = document.objects
    .map((object) => object.kind)
    .filter((kind) => kind === 'arc' || kind === 'ellipse' || kind === 'line')
  assert.equal(curveKinds.length, 3)

  // 圆：整圆 = 扫角 2π 的 arc。
  const circleObject = requireCurve(document, 'arc')
  assert.equal(circleObject.layerId, 'ly-1')
  assert.equal(circleObject.radius, 5)
  assertPointClose(circleObject.center, [0, 0, 0])
  assert.ok(Math.abs(sweepOf(circleObject) - Math.PI * 2) < 1e-9)

  // 椭圆：长/短半轴、法向、xAxis（长轴方向）
  const ellipse = requireCurve(document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 2)
  assertPointClose(ellipse.center, [1, 2, 0])
  assertPointClose(ellipse.normal, [0, 0, 1])
  assertPointClose(ellipse.xAxis, [1, 0, 0])

  // 线：端点坐标 + style（颜色/锁定）
  const lineObject = requireCurve(document, 'line')
  assert.equal(lineObject.layerId, 'ly-2')
  assertPointClose(lineObject.start, [0, 0, 0])
  assertPointClose(lineObject.end, [1, 0, 0])
  assert.equal(lineObject.style?.color, '#0A141E')
  assert.equal(lineObject.style?.locked, true)

  // 没有可预料的告警（几何都能识别）
  assert.deepEqual(result.warnings, [])
  assert.equal(document.objects.length, 4)
})

test('export3dm(import3dm(x)) 再导入：层数/对象数/关键坐标/单位一致', () => {
  const first = import3dm(buildMainFixture().toByteArray())
  const exported = export3dm(first.document)
  assert.ok(exported.bytes instanceof Uint8Array)
  assert.ok(exported.bytes.byteLength > 0)
  assert.deepEqual(exported.warnings, [])

  const second = import3dm(exported.bytes)
  assertValidDocument(second.document)

  // 图层完全一致（id/名称/颜色/可见/锁定/父引用/顺序）
  assert.deepEqual(second.document.layers, first.document.layers)
  assert.equal(second.document.layers.length, 2)
  assert.equal(second.document.units, 'm')

  // 对象数稳定（点引用复用，不因每条曲线重新造点而膨胀）
  assert.equal(second.document.objects.length, first.document.objects.length)
  assert.deepEqual(
    second.document.objects.map((object) => object.kind).sort(),
    first.document.objects.map((object) => object.kind).sort(),
  )
  // 类型计数 round-trip：line/arc/ellipse 逐类型一致。
  assert.deepEqual(
    second.document.objects.map((object) => object.kind).sort(),
    first.document.objects.map((object) => object.kind).sort(),
  )

  // 关键坐标：独立点仍在
  const point = second.document.objects.find(
    (object) => object.kind === 'point' && object.point[0] === 1 && object.point[1] === 2,
  )
  assert.deepEqual(point?.kind === 'point' ? point.point : undefined, [1, 2, 3])

  // 圆/椭圆参数不丢（typed 往返）
  const circle = requireCurve(second.document, 'arc')
  assert.equal(circle.radius, 5)
  assertPointClose(circle.center, [0, 0, 0])
  const ellipse = requireCurve(second.document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 2)
  assertPointClose(ellipse.normal, [0, 0, 1])

  // 第三次导入也稳定（防止“只往返一次才对”）
  const third = import3dm(export3dm(second.document).bytes)
  assert.equal(third.document.objects.length, first.document.objects.length)
})

test('无图层/空文档：补默认图层；导出的空文档可再导入', () => {
  const emptyFile = makeFile('Meters')
  const importedEmpty = import3dm(emptyFile.toByteArray())
  assertValidDocument(importedEmpty.document)
  assert.equal(importedEmpty.document.layers.length, 1)
  // Rhino 保存“没有图层”的文件时会落一个名为 Default 的图层；导入如实保留它。
  // “图层表为 0 行时补默认图层”只有第三方写出空表才会触发，是防御分支。
  const defaultLayer = requireDefined(importedEmpty.document.layers[0], '默认图层')
  assert.equal(defaultLayer.name, 'Default')
  assert.equal(defaultLayer.visible, true)
  assert.equal(defaultLayer.locked, false)
  assert.equal(importedEmpty.document.objects.length, 0)
  assert.equal(importedEmpty.document.units, 'm')

  const exportedEmpty = export3dm(emptyArchDocument())
  assert.deepEqual(exportedEmpty.warnings, [])
  const reimported = import3dm(exportedEmpty.bytes)
  assert.equal(reimported.document.layers.length, 1)
  assert.equal(reimported.document.layers[0]?.name, '默认图层')
  assert.equal(reimported.document.objects.length, 0)
  assert.deepEqual(reimported.warnings, [])
})

test('坏字节抛 bio-3dm-invalid，不静默返回空文档', () => {
  assert.throws(
    () => import3dm(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
    (error: unknown) =>
      error instanceof Bio3dmError &&
      error.code === 'bio-3dm-invalid' &&
      error.message.includes('3dm'),
  )
  assert.throws(
    () => import3dm(new Uint8Array(0)),
    (error: unknown) => error instanceof Bio3dmError && error.code === 'bio-3dm-invalid',
  )
  assert.throws(
    () => import3dm(new TextEncoder().encode('this is not a 3dm file')),
    (error: unknown) => error instanceof Bio3dmError && error.code === 'bio-3dm-invalid',
  )
})

test('mesh：单位立方体（12 三角）往返后仍是 8 顶点/12 面、体积 1', () => {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ])
  const encoded = encodeMesh(positions, indices)
  const document = documentWith(
    [{ kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encoded }],
    { mesh: 1 },
  )

  const exported = export3dm(document)
  assert.deepEqual(exported.warnings, [])
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  const mesh = requireKind(imported.document, 'mesh')
  assert.equal(mesh.kind, 'mesh')
  assert.equal(mesh.vertexCount, 8)
  assert.equal(mesh.triangleCount, 12)
  assert.ok(Math.abs(meshVolume(mesh) - 1) < 1e-6, '单位立方体体积应为 1')
  const decoded = decodeMeshDef(mesh)
  assert.equal(decoded.positions.length, 24)
  assert.equal(decoded.indices.length, 36)
  const corners = new Set<string>()
  for (let index = 0; index < decoded.positions.length; index += 3) {
    corners.add(
      `${decoded.positions[index]},${decoded.positions[index + 1]},${decoded.positions[index + 2]}`,
    )
  }
  assert.equal(corners.size, 8)
  assert.ok(corners.has('0,0,0'))
  assert.ok(corners.has('1,1,1'))
})

test('ADR-0069 M0a 3dm 四边形无损往返：6 四边面立方体导出再导入保持 6 面/6 四边/8 顶点/体积 1', () => {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const triIndices = new Uint32Array([
    0, 3, 2, 0, 2, 1,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ])
  const faceOffsets = Uint32Array.from([0, 4, 8, 12, 16, 20, 24])
  const faceVertices = Uint32Array.from([
    0, 3, 2, 1,
    4, 5, 6, 7,
    0, 1, 5, 4,
    1, 2, 6, 5,
    2, 3, 7, 6,
    3, 0, 4, 7,
  ])
  const encoded = encodeMesh(positions, triIndices)
  const poly = encodeMeshPoly(faceOffsets, faceVertices, triIndices)
  const document = documentWith(
    [{ kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encoded, poly }],
    { mesh: 1 },
  )

  const exported = export3dm(document)
  assert.deepEqual(exported.warnings, [])
  const imported = import3dm(exported.bytes)
  assert.deepEqual(imported.warnings, [])
  assertValidDocument(imported.document)
  const mesh = requireKind(imported.document, 'mesh')
  assert.equal(mesh.vertexCount, 8)
  assert.equal(mesh.triangleCount, 12)
  assert.ok(mesh.poly !== undefined)
  assert.equal(mesh.poly.faceCount, 6)
  assert.equal(mesh.poly.quadCount, 6)
  assert.equal(mesh.poly.nGonCount, 0)
  assert.ok(Math.abs(meshVolume(mesh) - 1) < 1e-6)

  // N-gon 导出在 rhino3dm 未暴露 MeshNgonList 前必须扇形三角化并给出显式告警（不静默丢面）。
  const pentPos = new Float32Array([
    0, 0, 0, 1, 0, 0, 1.5, 0.8, 0, 0.5, 1.4, 0, -0.2, 0.7, 0,
  ])
  const pentIdx = Uint32Array.from([0, 1, 2, 0, 2, 3, 0, 3, 4])
  const pentPoly = encodeMeshPoly(Uint32Array.from([0, 5]), Uint32Array.from([0, 1, 2, 3, 4]), pentIdx)
  const pentDoc = documentWith(
    [{ kind: 'mesh', id: 'ms-1', layerId: 'ly-1', ...encodeMesh(pentPos, pentIdx), poly: pentPoly }],
    { mesh: 1 },
  )
  const pentExport = export3dm(pentDoc)
  assert.ok(pentExport.warnings.some((w) => w.includes('ON_MeshNgonList')))
  const pentImport = import3dm(pentExport.bytes)
  assert.equal(requireKind(pentImport.document, 'mesh').triangleCount, 3)
})

test('单位换算：mm 的 3dm 导入为米并告警；导出再导入不重复换算', () => {
  const file = makeFile('Millimeters')
  file.objects().addPoint([1000, 0, 0], attributes(0))
  file.objects().addCurve(new rhino.LineCurve([0, 0, 0], [0, 2000, 0]), attributes(0))

  const imported = import3dm(file.toByteArray())
  assertValidDocument(imported.document)
  assert.equal(imported.document.units, 'm')
  assert.ok(
    imported.warnings.some((warning) => warning.includes('mm') && warning.includes('换算')),
    `应告警 mm → m 换算，实际：${imported.warnings.join(' / ')}`,
  )
  const point = requireKind(imported.document, 'point')
  assert.deepEqual(point.point, [1, 0, 0])
  const line = requireCurve(imported.document, 'line')
  assertPointClose(line.end, [0, 2, 0])

  // 文档已是米；再导出/导入不应再出现单位换算告警
  const roundTripped = import3dm(export3dm(imported.document).bytes)
  assert.equal(roundTripped.document.units, 'm')
  assert.equal(
    roundTripped.warnings.some((warning) => warning.includes('换算')),
    false,
  )
})

test('闭合折线/弧/倾斜平面的圆与旋转椭圆都能按类型往返', () => {
  // v6：夹具直接用**类型化曲线**，断言导出→导入后 kind 与参数仍保持。
  const polylineShape = polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true)
  const circleShape = arcCurveShape([0, 0, 0], [0, 1, 0], 2, 0, 2 * Math.PI)
  const ellipseShape = ellipseCurveShape(
    [0, 0, 0],
    [0, 0, 1],
    [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4), 0],
    3,
    1,
    0,
    2 * Math.PI,
  )
  // 三点弧 (0,0) → (2,2) → (2,0)：圆心 (1,1)、半径 √2，绕 -Z 逆时针扫 270°。
  const arcShape = arcCurveShape(
    [1, 1, 0],
    [0, 0, -1],
    Math.SQRT2,
    -Math.PI / 4,
    (5 * Math.PI) / 4,
  )
  for (const shape of [polylineShape, circleShape, ellipseShape, arcShape]) {
    assert.ok(shape !== undefined)
  }
  const document = documentWith(
    [
      { ...(polylineShape as NonNullable<typeof polylineShape>), id: 'cv-1', layerId: 'ly-1' },
      { ...(circleShape as NonNullable<typeof circleShape>), id: 'cv-2', layerId: 'ly-1' },
      { ...(ellipseShape as NonNullable<typeof ellipseShape>), id: 'cv-3', layerId: 'ly-1' },
      { ...(arcShape as NonNullable<typeof arcShape>), id: 'cv-4', layerId: 'ly-1' },
    ],
    { curve: 4 },
  )
  assertValidDocument(document)

  const exported = export3dm(document)
  // 折线/三点弧/整圆/整椭圆都有精确的 3dm 写法，不应告警。
  assert.deepEqual(exported.warnings, [])
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  assert.deepEqual(imported.warnings, [])

  const polyline = requireCurve(imported.document, 'polyline')
  assert.equal(polyline.closed, true)
  assert.equal(polyline.vertices.length, 4)

  const arcs = imported.document.objects.filter(
    (object): object is Extract<GeoObjectDef, { kind: 'arc' }> => object.kind === 'arc',
  )
  assert.equal(arcs.length, 2, '整圆 + 圆弧都应是 arc')
  const quarter = arcs.find((arc) => Math.abs(sweepOf(arc) - Math.PI * 2) > 1e-9)
  assert.ok(quarter !== undefined)
  const arcStart = evaluateCurveShape(quarter, 0)
  const arcEnd = evaluateCurveShape(quarter, 1)
  assert.ok(arcStart !== undefined && arcEnd !== undefined)
  assertPointClose(arcStart, [0, 0, 0])
  assertPointClose(arcEnd, [2, 0, 0])

  const circle = arcs.find((arc) => Math.abs(sweepOf(arc) - Math.PI * 2) < 1e-9)
  assert.ok(circle !== undefined)
  assert.equal(circle.radius, 2)
  assert.ok(Math.abs(circle.normal[0]) < 1e-9, '倾斜圆的法向 x 分量应为 0')
  assert.ok(
    Math.abs(Math.abs(circle.normal[1]) - 1) < 1e-9,
    '倾斜圆的法向应指向 ±Y',
  )

  const ellipse = requireCurve(imported.document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 1)
  // xAxis = 长轴方向 = (cos45°, sin45°, 0)。
  assertPointClose(ellipse.xAxis, [Math.SQRT1_2, Math.SQRT1_2, 0])

  assert.equal(imported.document.objects.length, document.objects.length)
})

test('不支持的类型：导入/导出都告警且不伪造对象', () => {
  // 导出：trimmed-curve 不在 M6 覆盖范围内
  const document = documentWith(
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      nurbsObject(circleToNurbs([0, 0, 0], [0, 0, 1], 1), 'cv-1'),
      { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0, end: 0.5 },
    ],
    { point: 1, curve: 2 },
  )
  const exported = export3dm(document)
  assert.ok(
    exported.warnings.some(
      (warning) => warning.includes('trimmed-curve') && warning.includes('不支持'),
    ),
    `导出应告警 trimmed-curve，实际：${exported.warnings.join(' / ')}`,
  )
  const imported = import3dm(exported.bytes)
  assert.equal(imported.document.objects.length, 2)
  assert.equal(
    imported.document.objects.some((object) => object.kind === 'trimmed-curve'),
    false,
  )

  // 导入：PointCloud 不是 ArchDocument 的几何类型
  const file = makeFile('Meters')
  file.objects().addPointCloud(new rhino.PointCloud(), attributes(0))
  const importedPointCloud = import3dm(file.toByteArray())
  assert.equal(importedPointCloud.document.objects.length, 0)
  assert.ok(
    importedPointCloud.warnings.some((warning) => warning.includes('PointCloud')),
    `导入应告警 PointCloud，实际：${importedPointCloud.warnings.join(' / ')}`,
  )
})

test('findGeoObject 能按 id 取回导入对象（公开查询面可用）', () => {
  const imported = import3dm(buildMainFixture().toByteArray())
  const line = requireCurve(imported.document, 'line')
  const found = findGeoObject(imported.document, line.id)
  assert.equal(found?.kind, 'line')
})

/* ─────────────────── 块定义/实例 ↔ 3dm 实例定义（P251/B3） ─────────────────── */

/**
 * `InstanceReference` 的 d.ts 把构造器省成零参；运行时是
 * `(parentIdefId, xform)`。测试独立构造一份 3dm（不复用导出器），
 * 验的是“能否读懂标准 3dm 实例语义”。
 */
function makeInstanceReference(
  parentIdefId: string,
  xform: import('rhino3dm').Transform,
): import('rhino3dm').InstanceReference {
  const Ctor = rhino.InstanceReference as unknown as new (
    parent: string,
    transform: import('rhino3dm').Transform,
  ) => import('rhino3dm').InstanceReference
  return new Ctor(parentIdefId, xform)
}

function instanceTransform(
  translation: readonly [number, number, number],
  options: { rotation?: number; scale?: readonly [number, number, number] } = {},
): import('rhino3dm').Transform {
  const rotation = options.rotation ?? 0
  const [sx, sy, sz] = options.scale ?? [1, 1, 1]
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const transform = rhino.Transform.identity()
  transform.m00 = sx * cos
  transform.m01 = -sy * sin
  transform.m10 = sx * sin
  transform.m11 = sy * cos
  transform.m22 = sz
  transform.m03 = translation[0]
  transform.m13 = translation[1]
  transform.m23 = translation[2]
  return transform
}

test('块对象导出：块定义 → InstanceDefinition、实例 → InstanceReference，往返不丢块', () => {
  const document = documentWith(
    [
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: '窗',
        objects: [nurbsObject(lineToNurbs([0, 0, 0], [2, 0, 0]), 'cv-1')],
      },
      {
        kind: 'block-instance',
        id: 'bin-2',
        layerId: 'ly-1',
        definitionId: 'blk-1',
        insert: [10, 0, 0],
        rotation: Math.PI / 2,
        scale: [2, 2, 2],
      },
    ],
    { block: 2 },
  )
  assertValidDocument(document)
  const exported = export3dm(document)
  // 映射成功也要在 warnings 里说明“块被当成什么写入”，而不是静默丢进 3dm。
  assert.ok(
    exported.warnings.some(
      (warning) => warning.includes('block-definition') && warning.includes('InstanceDefinition'),
    ),
    exported.warnings.join(' / '),
  )
  assert.ok(
    exported.warnings.some((warning) => warning.includes('block-instance')),
    exported.warnings.join(' / '),
  )

  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  const definition = requireKind(imported.document, 'block-definition')
  assert.equal(definition.name, '窗')
  assert.equal(definition.objects.length, 1)
  const inner = definition.objects[0]
  assert.ok(inner?.kind === 'line')
  assertPointClose(inner.start, [0, 0, 0])
  assertPointClose(inner.end, [2, 0, 0])

  const instance = requireKind(imported.document, 'block-instance')
  assert.equal(instance.definitionId, definition.id)
  assertPointClose(instance.insert, [10, 0, 0])
  assert.ok(Math.abs((instance.rotation ?? 0) - Math.PI / 2) < 1e-9)
  assertPointClose(instance.scale ?? [1, 1, 1], [2, 2, 2])
  // 往返后计数继续：blk-1 / bin-2 各占一个编号。
  assert.equal(imported.document.counters.block, 2)
  assert.deepEqual(imported.warnings.filter((warning) => warning.includes('跳过')), [])
})

test('嵌套块定义往返：内层先导出、外层定义里的嵌套实例仍引用内层', () => {
  const document = documentWith(
    [
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: '内层',
        objects: [{ kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 2, 0] }],
      },
      {
        kind: 'block-definition',
        id: 'blk-2',
        layerId: 'ly-1',
        name: '外层',
        objects: [
          {
            kind: 'block-instance',
            id: 'bin-1',
            layerId: 'ly-1',
            definitionId: 'blk-1',
            insert: [5, 0, 0],
          },
        ],
      },
      {
        kind: 'block-instance',
        id: 'bin-3',
        layerId: 'ly-1',
        definitionId: 'blk-2',
        insert: [10, 0, 0],
      },
    ],
    { block: 3 },
  )
  assertValidDocument(document)
  const exported = export3dm(document)
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  const definitions = imported.document.objects.filter(
    (object): object is Extract<GeoObjectDef, { kind: 'block-definition' }> =>
      object.kind === 'block-definition',
  )
  assert.deepEqual(definitions.map((definition) => definition.name).sort(), ['内层', '外层'])
  const outer = definitions.find((definition) => definition.name === '外层')
  assert.ok(outer !== undefined)
  const nested = outer.objects[0]
  assert.ok(nested?.kind === 'block-instance')
  const inner = definitions.find((definition) => definition.name === '内层')
  assert.equal(nested.definitionId, inner?.id)
  assertPointClose(nested.insert, [5, 0, 0])
  // 顶层实例 → 外层定义。
  const top = imported.document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'block-instance' }> =>
      object.kind === 'block-instance',
  )
  assert.equal(top?.definitionId, outer.id)
})

test('导入外部 3dm：毫米单位 + 实例定义/引用映射成块，变换按米与弧度还原', () => {
  const file = makeFile('Millimeters')
  addLayer(file, '块层')
  const line = new rhino.LineCurve([0, 0, 0], [1000, 0, 0])
  const index = file.instanceDefinitions().add('窗', '', '', '', [0, 0, 0], [line], [attributes(0)])
  const definition = file.instanceDefinitions().get(index)
  file.objects().addInstanceObject(
    makeInstanceReference(
      definition.id,
      instanceTransform([1000, 2000, 0], { rotation: Math.PI / 2, scale: [2, 2, 2] }),
    ),
    attributes(0),
  )
  const imported = import3dm(file.toByteArray())
  assertValidDocument(imported.document)
  const importedDefinition = requireKind(imported.document, 'block-definition')
  const inner = importedDefinition.objects[0]
  assert.ok(inner?.kind === 'line')
  // 1000 mm → 1 m（定义内几何是局部坐标，同样换算）。
  assertPointClose(inner.end, [1, 0, 0])
  const instance = requireKind(imported.document, 'block-instance')
  assert.equal(instance.definitionId, importedDefinition.id)
  assertPointClose(instance.insert, [1, 2, 0])
  assert.ok(Math.abs((instance.rotation ?? 0) - Math.PI / 2) < 1e-9)
  assertPointClose(instance.scale ?? [1, 1, 1], [2, 2, 2])
  // 变换口径与文档层一致：局部 [0,0]–[1,0] ×2 再转 90° → [0,0]–[0,2]，平移 (1,2)。
  const bounds = blockInstanceBounds(imported.document, instance)
  assert.ok(bounds !== undefined)
  assertPointClose(bounds.max, [1, 4, 0])
})

test('导入外部 3dm：不可表达的实例变换（绕 X 轴）明确告警并跳过实例，定义仍导入', () => {
  const file = makeFile('Meters')
  addLayer(file, '块层')
  const index = file.instanceDefinitions().add(
    '旋转体',
    '',
    '',
    '',
    [0, 0, 0],
    [new rhino.Point([1, 0, 0])],
    [attributes(0)],
  )
  const definition = file.instanceDefinitions().get(index)
  const xRotation = instanceTransform([0, 0, 0])
  // 绕 X 轴 90°：m11=0,m12=-1,m21=1,m22=0；BiO 只有绕 Z 旋转，必须拒绝而不是近似。
  xRotation.m11 = 0
  xRotation.m12 = -1
  xRotation.m21 = 1
  xRotation.m22 = 0
  file.objects().addInstanceObject(
    makeInstanceReference(definition.id, xRotation),
    attributes(0),
  )
  const imported = import3dm(file.toByteArray())
  assertValidDocument(imported.document)
  assert.equal(requireKind(imported.document, 'block-definition').name, '旋转体')
  assert.equal(
    imported.document.objects.some((object) => object.kind === 'block-instance'),
    false,
  )
  assert.ok(
    imported.warnings.some((warning) => warning.includes('变换') && warning.includes('跳过')),
    imported.warnings.join(' / '),
  )
})

test('导入外部 3dm：引用了不存在定义的实例告警跳过；无可用几何的定义整体跳过', () => {
  const file = makeFile('Meters')
  addLayer(file, '块层')
  // 定义里只有 PointCloud：BiO 没有对应几何，等价于“空定义”，必须整体跳过。
  const emptyIndex = file.instanceDefinitions().add(
    '空块',
    '',
    '',
    '',
    [0, 0, 0],
    [new rhino.PointCloud()],
    [attributes(0)],
  )
  const empty = file.instanceDefinitions().get(emptyIndex)
  file.objects().addInstanceObject(
    makeInstanceReference(empty.id, instanceTransform([0, 0, 0])),
    attributes(0),
  )
  // 一个引用不存在 guid 的实例。
  file.objects().addInstanceObject(
    makeInstanceReference('00000000-0000-0000-0000-000000000000', instanceTransform([0, 0, 0])),
    attributes(0),
  )
  const imported = import3dm(file.toByteArray())
  assertValidDocument(imported.document)
  assert.equal(imported.document.objects.length, 0)
  assert.ok(
    imported.warnings.some((warning) => warning.includes('没有可导入') && warning.includes('空块')),
    imported.warnings.join(' / '),
  )
  assert.ok(
    imported.warnings.some((warning) => warning.includes('不在本次导入中')),
    imported.warnings.join(' / '),
  )
})

test('多重曲面（P259）导出 3dm：落地为网格并如实告警（不伪装 Brep）', () => {
  const base = emptyArchDocument()
  const mesh = encodeMesh(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
    Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  )
  const document: ArchDocument = {
    ...base,
    counters: { ...base.counters, surface: 1 },
    objects: [
      {
        kind: 'polysurface',
        id: 'sf-1',
        layerId: 'ly-1',
        sources: [],
        brep: { codec: 'occt-brep@1', dataBase64: Buffer.from('ISO-10303-21;\nFAKE BREP\n').toString('base64') },
        topology: {
          solid: false,
          faces: [{ area: 8 }],
          edges: [
            { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] },
            { points: [[4, 0, 0], [4, 2, 0]], faceIndices: [0] },
          ],
        },
        mesh,
        area: 8,
        bounds: { min: [0, 0, 0], max: [4, 2, 0] },
        valid: true,
      },
    ],
  }
  assertValidDocument(document)
  const exported = export3dm(document)
  assert.ok(exported.bytes.length > 0)
  assert.ok(
    exported.warnings.some(
      (warning) =>
        warning.includes('多重曲面') &&
        warning.includes('三角网格') &&
        warning.includes('brep'),
    ),
    exported.warnings.join(' / '),
  )

  // 3dm 的 Mesh 回到 BiO 文档是 mesh；顶点/三角数与显示网格一致。
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  const meshObject = requireKind(imported.document, 'mesh')
  assert.equal(meshObject.triangleCount, 2)
  assert.equal(meshObject.vertexCount, 4)
  const decoded = decodeMeshDef(meshObject)
  assert.equal(decoded.positions.length, 12)
})

test('P322 导入大小上限：超过 64 MiB 在 rhino3dm 解析前拒绝', () => {
  assert.throws(
    () => import3dm(new Uint8Array(BIO_3DM_MAX_IMPORT_BYTES + 1)),
    (error: unknown) =>
      error instanceof Bio3dmError &&
      error.code === 'bio-3dm-invalid' &&
      error.message.includes('超过导入上限'),
  )
})

/* ─────────────────── P354：Embind 生命周期 / 异常输入 ─────────────────── */

test('异常输入：非 Uint8Array / 空 / 负 byteLength / 超大 byteLength 在解析前拒绝', () => {
  assert.throws(
    () => import3dm('not bytes' as unknown as Uint8Array),
    (error: unknown) =>
      error instanceof Bio3dmError && error.code === 'bio-3dm-invalid' && /不是 Uint8Array/u.test(error.message),
  )
  assert.throws(
    () => import3dm(new ArrayBuffer(8) as unknown as Uint8Array),
    (error: unknown) =>
      error instanceof Bio3dmError && error.code === 'bio-3dm-invalid' && /不是 Uint8Array/u.test(error.message),
  )
  assert.throws(
    () => import3dm(new Uint8Array(0)),
    (error: unknown) =>
      error instanceof Bio3dmError && error.code === 'bio-3dm-invalid' && /为空/u.test(error.message),
  )

  // 伪造 TypedArray：instanceof 为真，但 byteLength 是负数。P322 在 glTF 遇到过
  // 同类问题（`subarray(0, -1)` 会从尾部倒数）；这里必须在交给 wasm 前拒绝。
  const negative = Object.create(Uint8Array.prototype) as Uint8Array
  Object.defineProperty(negative, 'byteLength', { value: -1 })
  assert.throws(
    () => import3dm(negative),
    (error: unknown) =>
      error instanceof Bio3dmError &&
      error.code === 'bio-3dm-invalid' &&
      /byteLength/u.test(error.message) &&
      /-1/u.test(error.message),
  )

  const fractional = Object.create(Uint8Array.prototype) as Uint8Array
  Object.defineProperty(fractional, 'byteLength', { value: 1.5 })
  assert.throws(
    () => import3dm(fractional),
    (error: unknown) => error instanceof Bio3dmError && /byteLength/u.test(error.message),
  )

  const huge = new Uint8Array(1)
  Object.defineProperty(huge, 'byteLength', { value: BIO_3DM_MAX_IMPORT_BYTES + 1 })
  assert.throws(
    () => import3dm(huge),
    (error: unknown) =>
      error instanceof Bio3dmError &&
      error.code === 'bio-3dm-invalid' &&
      /超过导入上限/u.test(error.message),
  )

  const broken = Object.create(Uint8Array.prototype) as Uint8Array
  Object.defineProperty(broken, 'byteLength', {
    get() {
      throw new TypeError('detached buffer')
    },
  })
  assert.throws(
    () => import3dm(broken),
    (error: unknown) =>
      error instanceof Bio3dmError && /无法读取 3dm 输入长度/u.test(error.message),
  )
})

test('Embind 生命周期：导入/导出显式 delete 容器与几何，重复往返不累积句柄', () => {
  type DeleteHook = (this: unknown, ...args: never[]) => void
  const constructorNames = [
    'File3dm',
    'File3dmObject',
    'File3dmObjectTable',
    'File3dmLayerTable',
    'File3dmSettings',
    'Layer',
    'ObjectAttributes',
    'Point',
    'LineCurve',
    'NurbsCurve',
    'Mesh',
    'MeshVertexList',
    'MeshFaceList',
    'MeshNormalList',
    'InstanceDefinition',
    'InstanceReference',
  ] as const
  const rhinoAny = rhino as unknown as Record<
    string,
    { prototype?: { delete?: DeleteHook } } | undefined
  >
  const deleted = new Map<string, number>()
  const originals = new Map<unknown, DeleteHook>()
  for (const name of constructorNames) {
    const ctor = rhinoAny[name]
    const original = ctor?.prototype?.delete
    if (ctor?.prototype === undefined || original === undefined) continue
    originals.set(ctor.prototype, original)
    ctor.prototype.delete = function (this: unknown, ...args: never[]): void {
      deleted.set(name, (deleted.get(name) ?? 0) + 1)
      original.apply(this, args)
    }
  }

  try {
    const firstBytes = buildMainFixture().toByteArray()
    const imported = import3dm(firstBytes)
    const exported = export3dm(imported.document)
    // 再导入一次：覆盖从字节创建 File3dm 的路径；删除计数应继续增加。
    const reimported = import3dm(exported.bytes)
    assertValidDocument(reimported.document)

    // 至少 3 个 File3dm（import / export / reimport），说明不是只删某一侧。
    assert.ok((deleted.get('File3dm') ?? 0) >= 3, `File3dm delete 次数：${deleted.get('File3dm') ?? 0}`)
    assert.ok((deleted.get('File3dmObject') ?? 0) >= 8, '对象表项必须逐个释放')
    assert.ok((deleted.get('File3dmObjectTable') ?? 0) >= 3, '对象表包装必须释放')
    assert.ok((deleted.get('File3dmLayerTable') ?? 0) >= 2, '图层表包装必须释放')
    assert.ok((deleted.get('File3dmSettings') ?? 0) >= 2, 'settings 包装必须释放')
    assert.ok((deleted.get('Layer') ?? 0) >= 2, '图层对象必须释放')
    assert.ok((deleted.get('ObjectAttributes') ?? 0) >= 2, '属性对象必须释放')
    assert.ok((deleted.get('LineCurve') ?? 0) >= 2, 'LineCurve 必须释放')
    assert.ok((deleted.get('NurbsCurve') ?? 0) >= 4, '圆/椭圆 NURBS 必须释放')

    // 再跑 5 次：如果句柄泄漏，wasm 堆会持续增长；这里至少验证删除次数线性增加且不抛错。
    const before = deleted.get('File3dm') ?? 0
    for (let index = 0; index < 5; index += 1) {
      const roundTrip = import3dm(export3dm(reimported.document).bytes)
      assertValidDocument(roundTrip.document)
    }
    const after = deleted.get('File3dm') ?? 0
    assert.ok(after >= before + 10, `5 次往返至少释放 10 个 File3dm：${before} → ${after}`)
  } finally {
    for (const [prototype, original] of originals) {
      ;(prototype as { delete?: DeleteHook }).delete = original
    }
  }
})


test('类型化曲线往返：line/polyline/arc/整圆/ellipse 类型与采样误差 <1e-9', () => {
  const shapes: { name: string; shape: GeoCurveShape; kind: GeoObjectDef['kind'] }[] = []
  const push = (name: string, shape: GeoCurveShape | undefined, kind: GeoObjectDef['kind']): void => {
    assert.ok(shape !== undefined, `${name} 构造失败`)
    shapes.push({ name, shape, kind })
  }
  push('line', lineCurveShape([0, 0, 0], [3, 4, 0]), 'line')
  push('polyline', polylineCurveShape([[0, 0, 0], [3, 0, 0], [3, 4, 0]], false), 'polyline')
  push('circle', arcCurveShape([1, 2, 0], [0, 0, 1], 2, 0, 2 * Math.PI), 'arc')
  push(
    'ellipse',
    ellipseCurveShape(
      [0, 0, 0],
      [0, 0, 1],
      [Math.cos(0.3), Math.sin(0.3), 0],
      3,
      2,
      0,
      2 * Math.PI,
    ),
    'ellipse',
  )
  push('arc', arcCurveShape([0, 0, 0], [0, 1, 0], 2, 0.2, 2.6), 'arc')
  // 样条/自由 NURBS：没有 typed 形，保持 nurbs-curve。
  push(
    'spline',
    splineToNurbs([[0, 0, 0], [1, 2, 0], [2, -1, 0], [3, 0, 0]], false),
    'nurbs-curve',
  )
  push(
    'closed-polyline',
    polylineCurveShape([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
    'polyline',
  )
  push(
    'closed-spline',
    splineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
    'nurbs-curve',
  )
  push(
    'free-nurbs',
    {
      kind: 'nurbs-curve',
      degree: 3,
      controlPoints: [[0, 0, 0], [1, 2, 0], [2, -2, 0], [3, 0, 0]],
      knots: [0, 1],
      multiplicities: [4, 4],
      periodic: false,
    },
    'nurbs-curve',
  )

  const objects: GeoObjectDef[] = shapes.map((entry, index) => ({
    ...entry.shape,
    id: `cv-${index + 1}`,
    layerId: 'ly-1',
  }))
  const document = documentWith(objects, { curve: objects.length })
  assertValidDocument(document)
  const exported = export3dm(document)
  assert.deepEqual(exported.warnings, [])
  const reimported = import3dm(exported.bytes)
  assertValidDocument(reimported.document)
  // 椭圆弧在 3dm 端没有 ON_Ellipse 角度区间——本组全是整椭圆/圆弧，不应有降级告警。
  assert.deepEqual(reimported.warnings, [])
  assert.equal(reimported.document.objects.length, objects.length)

  const pointAt = (object: GeoObjectDef, parameter: number) => {
    switch (object.kind) {
      case 'line':
      case 'arc':
      case 'ellipse':
      case 'polyline':
      case 'polycurve':
        return evaluateCurveShape(object, parameter)
      case 'nurbs-curve':
        return evaluateNurbsCurve(object, parameter)
      default:
        return undefined
    }
  }

  for (let index = 0; index < objects.length; index += 1) {
    const before = objects[index]
    const after = reimported.document.objects[index]
    assert.ok(before !== undefined && after !== undefined)
    const expectedKind = shapes[index]?.kind
    assert.equal(after.kind, expectedKind, `${shapes[index]?.name} 的 kind 应保持`)
    // 每个表示都按 65 个归一化参数逐点比较：几何相同则误差只来自浮点搬运。
    let maxError = 0
    for (let step = 0; step <= 64; step += 1) {
      const parameter = step / 64
      const expected = pointAt(before, parameter)
      const actual = pointAt(after, parameter)
      assert.ok(expected !== undefined && actual !== undefined)
      maxError = Math.max(
        maxError,
        Math.hypot(
          expected[0] - actual[0],
          expected[1] - actual[1],
          expected[2] - actual[2],
        ),
      )
    }
    assert.ok(maxError < 1e-9, `${shapes[index]?.name} 往返误差 ${maxError} 应 < 1e-9`)
  }
})

test('类型计数 round-trip：line/arc/circle/ellipse/polyline/nurbs 直方图一致', () => {
  const typeHistogram = (document: ArchDocument): Record<string, number> => {
    const counts: Record<string, number> = {
      line: 0,
      arc: 0,
      circle: 0,
      ellipse: 0,
      polyline: 0,
      nurbs: 0,
    }
    for (const object of document.objects) {
      if (object.kind === 'line') counts['line'] = (counts['line'] ?? 0) + 1
      else if (object.kind === 'polyline') counts['polyline'] = (counts['polyline'] ?? 0) + 1
      else if (object.kind === 'ellipse') counts['ellipse'] = (counts['ellipse'] ?? 0) + 1
      else if (object.kind === 'arc') {
        const sweep = Math.abs(object.endAngle - object.startAngle)
        const key = sweep >= Math.PI * 2 - 1e-9 ? 'circle' : 'arc'
        counts[key] = (counts[key] ?? 0) + 1
      } else if (object.kind === 'nurbs-curve') {
        counts['nurbs'] = (counts['nurbs'] ?? 0) + 1
      }
    }
    return counts
  }

  const shapes = [
    lineCurveShape([0, 0, 0], [2, 0, 0]),
    arcCurveShape([0, 0, 0], [0, 0, 1], 2, 0, Math.PI),
    arcCurveShape([5, 0, 0], [0, 0, 1], 1, 0, Math.PI * 2),
    ellipseCurveShape([0, 3, 0], [0, 0, 1], [1, 0, 0], 3, 1, 0, Math.PI * 2),
    polylineCurveShape([[0, 0, 2], [2, 0, 2], [2, 2, 2]], false),
    splineToNurbs([[0, 0, 3], [1, 1, 3], [2, 0, 3], [3, 1, 3]], false),
  ]
  for (const shape of shapes) assert.ok(shape !== undefined)
  const document = documentWith(
    shapes.map((shape, index) => ({
      ...(shape as NonNullable<typeof shape>),
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
    })),
    { curve: shapes.length },
  )
  assertValidDocument(document)
  const before = typeHistogram(document)
  assert.deepEqual(before, { line: 1, arc: 1, circle: 1, ellipse: 1, polyline: 1, nurbs: 1 })

  const exported = export3dm(document)
  assert.deepEqual(exported.warnings, [])
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  assert.deepEqual(typeHistogram(imported.document), before)

  // 再往返一次仍稳定（≥99% 类型一致的最直观证据：两次直方图完全相同）。
  const again = import3dm(export3dm(imported.document).bytes)
  assert.deepEqual(typeHistogram(again.document), before)
})

test('Extrusion：闭合轮廓 → extrude-surface（封盖告警），开放轮廓跳过', () => {
  const file = makeFile('Meters')
  addLayer(file, '挤出')
  // 闭合矩形轮廓（首点重复）；cap=true 时 OpenNURBS 记录顶/底封盖。
  const closedProfile = new rhino.PolylineCurve([
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
    [0, 1, 0],
    [0, 0, 0],
  ])
  const closedExtrusion = rhino.Extrusion.create(closedProfile, 3, true)
  assert.ok(closedExtrusion !== null)
  // 开放折线轮廓：文档 extrude-surface 拒绝开放 profile，必须整条跳过。
  const openProfile = new rhino.PolylineCurve([
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
  ])
  const openExtrusion = rhino.Extrusion.create(openProfile, 3, false)
  assert.ok(openExtrusion !== null)
  file.objects().add(closedExtrusion, attributes(0))
  file.objects().add(openExtrusion, attributes(0))

  const result = import3dm(file.toByteArray())
  assertValidDocument(result.document)

  // 闭合轮廓：先落轮廓曲线，再落 extrude-surface（与 sidecar 路径同一口径）。
  assert.equal(result.document.objects.length, 2)
  const profile = requireDefined(result.document.objects[0], '轮廓曲线')
  assert.equal(profile.kind, 'polyline')
  if (profile.kind !== 'polyline') assert.fail('轮廓应为 polyline')
  assert.equal(profile.closed, true)

  const surface = requireDefined(result.document.objects[1], '拉伸曲面')
  assert.equal(surface.kind, 'extrude-surface')
  if (surface.kind !== 'extrude-surface') assert.fail('应为 extrude-surface')
  assert.equal(surface.profile, profile.id)
  assertPointClose(surface.vector, [0, 0, 3])
  assert.equal(surface.layerId, 'ly-1')

  assert.deepEqual(result.document.counters, {
    point: 0,
    curve: 1,
    surface: 1,
    mesh: 0,
    annotation: 0,
    block: 0,
    layer: 1,
  })

  // 封盖不静默丢：明确告警“未导入”；开放轮廓单独计数。
  assert.ok(
    result.warnings.some(
      (warning) => warning.includes('1 个 Extrusion 的封盖未导入') && warning.includes('Brep'),
    ),
    `应告警封盖未导入，实际：${result.warnings.join(' / ')}`,
  )
  assert.ok(
    result.warnings.some((warning) => warning.includes('1 个 Extrusion 的轮廓不闭合')),
    `应告警开放轮廓，实际：${result.warnings.join(' / ')}`,
  )
})

test('Extrusion 场景往返：轮廓曲线导出再导入数量/几何稳定，曲面按原逻辑告警', () => {
  // 与上一个用例同一份 3dm：1 个闭合轮廓 Extrusion + 1 个开放轮廓 Extrusion。
  const file = makeFile('Meters')
  addLayer(file, '挤出')
  const closedProfile = new rhino.PolylineCurve([
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
    [0, 1, 0],
    [0, 0, 0],
  ])
  file.objects().add(rhino.Extrusion.create(closedProfile, 3, true) as GeometryBase, attributes(0))

  const first = import3dm(file.toByteArray())
  assertValidDocument(first.document)
  // 一个 Extrusion → 2 个文档对象（轮廓 nurbs-curve + extrude-surface）。
  assert.equal(first.document.objects.length, 2)
  assert.equal(first.document.counters.curve, 1)
  assert.equal(first.document.counters.surface, 1)

  const exported = export3dm(first.document)
  // extrude-surface 仍按原逻辑“不伪造几何”告警；轮廓曲线照常写成 3dm 折线。
  assert.ok(
    exported.warnings.some(
      (warning) => warning.includes('extrude-surface') && warning.includes('不支持'),
    ),
    `导出应告警 extrude-surface，实际：${exported.warnings.join(' / ')}`,
  )
  const second = import3dm(exported.bytes)
  assertValidDocument(second.document)
  // 曲面不可导出（原有契约）：再导入只剩轮廓曲线，曲线数量与第一次一致。
  assert.equal(second.document.objects.length, 1)
  assert.equal(second.document.counters.curve, first.document.counters.curve)
  const profile = requireDefined(second.document.objects[0], '轮廓曲线')
  assert.equal(profile.kind, 'polyline')
  if (profile.kind !== 'polyline') assert.fail('轮廓应为 polyline')
  assert.equal(profile.closed, true)
  assert.equal(profile.vertices.length, 4)

  // 再导出/再导入稳定（第二次之后对象数不再变化）。
  const third = import3dm(export3dm(second.document).bytes)
  assert.equal(third.document.objects.length, second.document.objects.length)
  assert.equal(third.document.objects[0]?.kind, 'polyline')
})

test('R4：PolyCurve 导出→导入还原为 polycurve（段保留类型）', () => {
  const baseDocument = emptyArchDocument()
  const definition = {
    kind: 'polycurve' as const,
    id: 'cv-1',
    layerId: baseDocument.currentLayerId,
    segments: [
      { kind: 'line' as const, start: [0, 0, 0] as const, end: [2, 0, 0] as const },
      {
        kind: 'arc' as const,
        center: [2, 1, 0] as const,
        normal: [0, 0, 1] as const,
        radius: 1,
        startAngle: -Math.PI / 2,
        endAngle: 0,
      },
    ],
    continuity: 'g0' as const,
    closed: false,
  }
  const document = {
    ...baseDocument,
    objects: [...baseDocument.objects, definition],
    counters: { ...baseDocument.counters, curve: 1 },
  }
  const exported = export3dm(document)
  const imported = import3dm(exported.bytes)
  const curve = imported.document.objects.find((object) => object.kind === 'polycurve')
  assert.ok(curve !== undefined, `导入结果里应有 polycurve：${imported.warnings.join('；')}`)
  if (curve.kind !== 'polycurve') return
  assert.equal(curve.segments.length, 2)
  assert.deepEqual(curve.segments.map((segment) => segment.kind), ['line', 'arc'])
  assert.equal(curve.continuity, 'g0')
})

test('R4：椭圆弧导出为 NURBS 后重导入仍是 NURBS，不悄悄变成近似圆弧', () => {
  const baseDocument = emptyArchDocument()
  const definition = {
    kind: 'ellipse' as const,
    id: 'cv-1',
    layerId: baseDocument.currentLayerId,
    center: [0, 0, 0] as const,
    normal: [0, 0, 1] as const,
    xAxis: [1, 0, 0] as const,
    majorRadius: 2,
    minorRadius: 1,
    startAngle: 0.2,
    endAngle: 1.4,
  }
  const document = {
    ...baseDocument,
    objects: [...baseDocument.objects, definition],
    counters: { ...baseDocument.counters, curve: 1 },
  }
  const exported = export3dm(document)
  assert.ok(exported.warnings.some((warning) => warning.includes('椭圆弧')), '导出必须显式告警类型降级')
  const imported = import3dm(exported.bytes)
  assert.equal(imported.document.objects.length, 1, '不能整条曲线丢失')
  assert.equal(imported.document.objects[0]?.kind, 'nurbs-curve')
})

test('R7：line 源域 = 自然域时仍写类型化曲线（不无谓降级）', () => {
  const document = documentWith(
    [
      {
        kind: 'line',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        end: [1, 0, 0],
      },
    ],
    { curve: 1 },
  )
  const exported = export3dm(document)
  const imported = import3dm(exported.bytes)
  assert.equal(imported.document.objects[0]?.kind, 'line')
})

test('R7：line 源域 [2,5] 导出时精确转 NURBS 并保留域', () => {
  const document = documentWith(
    [
      {
        kind: 'line',
        id: 'cv-1',
        layerId: 'ly-1',
        start: [0, 0, 0],
        end: [1, 0, 0],
        parameterization: { domain: [2, 5] },
      },
    ],
    { curve: 1 },
  )
  const exported = export3dm(document)
  assert.ok(
    exported.warnings.some((warning) => warning.includes('源参数域')),
    '源域与自然域不同必须 warning（类型降级）',
  )
  const imported = import3dm(exported.bytes)
  const curve = imported.document.objects[0]
  // 导出的是一次 NURBS（域 [2,5]）；3dm 侧仍能识别回 line，并把源域作为
  // sourceDomain 带回，导入落成 `parameterization`——类型与域都保住。
  assert.equal(curve?.kind, 'line')
  if (curve === undefined || curve.kind !== 'line') return
  const domain = curve.parameterization?.domain
  assert.ok(domain !== undefined, 'line 必须记录源参数域')
  assert.ok(Math.abs(domain[0]! - 2) < 1e-9, `域起点应为 2，实际 ${domain[0]}`)
  assert.ok(Math.abs(domain[1]! - 5) < 1e-9, `域终点应为 5，实际 ${domain[1]}`)
  assert.deepEqual(curve.start, [0, 0, 0])
  assert.deepEqual(curve.end, [1, 0, 0])
})

test('R7：polyline 源域与 3dm 自然域不同时保留域', () => {
  const document = documentWith(
    [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
        closed: false,
        // 3dm 自然域是 [0,3]（3 段）；这里显式给 [0,2]。
        parameterization: { domain: [0, 2] },
      },
    ],
    { curve: 1 },
  )
  const exported = export3dm(document)
  assert.ok(
    exported.warnings.some((warning) => warning.includes('源参数域')),
    '源域与自然域不同必须 warning',
  )
  const imported = import3dm(exported.bytes)
  const curve = imported.document.objects[0]
  // 导出按域写成一次 NURBS；3dm 侧仍能识别回 polyline，导入时把源域记进
  // parameterization（类型与域都在，旧文档不受影响）。
  assert.equal(curve?.kind, 'polyline')
  if (curve === undefined || curve.kind !== 'polyline') return
  const domain = curve.parameterization?.domain
  assert.ok(domain !== undefined, 'polyline 必须记录源参数域')
  assert.ok(Math.abs(domain[0]! - 0) < 1e-9)
  assert.ok(Math.abs(domain[1]! - 2) < 1e-9)
})
