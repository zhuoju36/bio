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
  arcToNurbs,
  blockInstanceBounds,
  circleToNurbs,
  decodeMeshDef,
  ellipseToNurbs,
  emptyArchDocument,
  encodeMesh,
  evaluateNurbsCurve,
  findGeoObject,
  hasGeoErrors,
  lineToNurbs,
  meshVolume,
  polylineToNurbs,
  splineToNurbs,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCounters,
  GeoCurvePrimitive,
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

/** 取指定 primitive 的 nurbs-curve 对象（曲线统一 Stage 2 后导入只产出这种对象）。 */
function requireNurbsPrimitive<K extends GeoCurvePrimitive['kind']>(
  document: ArchDocument,
  kind: K,
): Extract<GeoCurvePrimitive, { kind: K }> {
  const found = document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === kind,
  )
  assert.ok(found !== undefined, `文档里应存在 primitive.kind=${kind} 的 nurbs-curve`)
  return found.primitive as Extract<GeoCurvePrimitive, { kind: K }>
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
  assert.equal(document.version, 5)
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

  // 曲线统一 Stage 2 起全部落成 nurbs-curve，初等参数在派生提示里。
  assert.equal(document.objects.filter((object) => object.kind === 'nurbs-curve').length, 3)

  // 圆：半径/圆心/法向
  const circleObject = document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === 'circle',
  )
  assert.ok(circleObject !== undefined)
  const circle = requireNurbsPrimitive(document, 'circle')
  assert.equal(circle.radius, 5)
  assert.deepEqual(circle.center, [0, 0, 0])
  assert.deepEqual(circle.normal, [0, 0, 1])
  assert.equal(circleObject.layerId, 'ly-1')

  // 椭圆：长/短半轴、法向、rotation
  const ellipse = requireNurbsPrimitive(document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 2)
  assert.deepEqual(ellipse.center, [1, 2, 0])
  assert.deepEqual(ellipse.normal, [0, 0, 1])
  assert.ok(Math.abs(ellipse.rotation) < 1e-9, '椭圆的 rotation 应为 0')

  // 线：端点坐标 + style（颜色/锁定）
  const lineObject = document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === 'line',
  )
  assert.ok(lineObject !== undefined)
  const line = requireNurbsPrimitive(document, 'line')
  assert.equal(lineObject.layerId, 'ly-2')
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [1, 0, 0])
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
  assert.deepEqual(
    second.document.objects.map((object) =>
      object.kind === 'nurbs-curve' ? object.primitive?.kind ?? 'nurbs' : object.kind,
    ),
    first.document.objects.map((object) =>
      object.kind === 'nurbs-curve' ? object.primitive?.kind ?? 'nurbs' : object.kind,
    ),
  )

  // 关键坐标：独立点仍在
  const point = second.document.objects.find(
    (object) => object.kind === 'point' && object.point[0] === 1 && object.point[1] === 2,
  )
  assert.deepEqual(point?.kind === 'point' ? point.point : undefined, [1, 2, 3])

  // 圆/椭圆参数不丢（从派生提示读，几何真值仍是 NURBS）
  const circle = requireNurbsPrimitive(second.document, 'circle')
  assert.equal(circle.radius, 5)
  assert.deepEqual(circle.center, [0, 0, 0])
  const ellipse = requireNurbsPrimitive(second.document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 2)
  assert.deepEqual(ellipse.normal, [0, 0, 1])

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
  const line = requireNurbsPrimitive(imported.document, 'line')
  assert.deepEqual(line.end, [0, 2, 0])

  // 文档已是米；再导出/导入不应再出现单位换算告警
  const roundTripped = import3dm(export3dm(imported.document).bytes)
  assert.equal(roundTripped.document.units, 'm')
  assert.equal(
    roundTripped.warnings.some((warning) => warning.includes('换算')),
    false,
  )
})

test('闭合折线/弧/样条/倾斜平面的圆与旋转椭圆都能往返', () => {
  // 曲线统一后文档只存 nurbs-curve：夹具直接用 bio-geo 的构造器造**规范形**，
  // 断言的是“导出再导入后派生提示与参数仍能精确反推”。
  const document = documentWith(
    [
      nurbsObject(
        polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
        'cv-1',
      ),
      nurbsObject(circleToNurbs([0, 0, 0], [0, 1, 0], 2), 'cv-2'),
      nurbsObject(ellipseToNurbs([0, 0, 0], [0, 0, 1], 3, 1, Math.PI / 4), 'cv-3'),
      // 三点弧 (0,0) → (2,2) → (2,0)：圆心 (1,1)、半径 √2，绕 -Z 逆时针扫 270°。
      nurbsObject(
        arcToNurbs([1, 1, 0], [0, 0, -1], Math.SQRT2, -Math.PI / 4, (5 * Math.PI) / 4),
        'cv-4',
      ),
      nurbsObject(
        splineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
        'cv-5',
      ),
    ],
    { curve: 5 },
  )
  assertValidDocument(document)

  const exported = export3dm(document)
  // 五种提示都有精确的 3dm 写法（折线/三点弧/NURBS/9 极点圆锥），不应告警。
  assert.deepEqual(exported.warnings, [])
  const imported = import3dm(exported.bytes)
  assertValidDocument(imported.document)
  assert.deepEqual(imported.warnings, [])

  const polyline = requireNurbsPrimitive(imported.document, 'polyline')
  assert.equal(polyline.closed, true)
  assert.equal(polyline.vertices.length, 4)

  const arcObject = imported.document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === 'arc',
  )
  assert.ok(arcObject !== undefined)
  const arcStart = evaluateNurbsCurve(arcObject, 0)
  const arcEnd = evaluateNurbsCurve(arcObject, 1)
  assert.ok(arcStart !== undefined && arcEnd !== undefined)
  assertPointClose(arcStart, [0, 0, 0])
  assertPointClose(arcEnd, [2, 0, 0])

  const circle = requireNurbsPrimitive(imported.document, 'circle')
  assert.equal(circle.radius, 2)
  assert.ok(Math.abs(circle.normal[0]) < 1e-9, '倾斜圆的法向 x 分量应为 0')
  assert.ok(
    Math.abs(Math.abs(circle.normal[1]) - 1) < 1e-9,
    '倾斜圆的法向应指向 ±Y',
  )

  const ellipse = requireNurbsPrimitive(imported.document, 'ellipse')
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 1)
  assert.ok(
    Math.abs(ellipse.rotation - Math.PI / 4) < 1e-9,
    `旋转角应保持 π/4，实际 ${ellipse.rotation}`,
  )

  // 闭合样条直接按极点/权/节点写 3dm（周期三次），重新导入仍能精确反推
  // spline 提示——不再有“以拟合点为极点”的近似告警。
  const spline = requireNurbsPrimitive(imported.document, 'spline')
  assert.equal(spline.closed, true)
  assert.equal(spline.fitPoints.length, 4)
  const splineObject = imported.document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === 'spline',
  )
  assert.ok(splineObject !== undefined)
  assert.equal(splineObject.periodic, true)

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
  const line = imported.document.objects.find(
    (object): object is Extract<GeoObjectDef, { kind: 'nurbs-curve' }> =>
      object.kind === 'nurbs-curve' && object.primitive?.kind === 'line',
  )
  assert.ok(line !== undefined)
  const found = findGeoObject(imported.document, line.id)
  assert.equal(found?.kind, 'nurbs-curve')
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
  assert.ok(inner?.kind === 'nurbs-curve')
  assert.equal(inner.primitive?.kind, 'line')
  if (inner.primitive?.kind !== 'line') assert.fail('块内曲线应带 line 提示')
  assertPointClose(inner.primitive.start, [0, 0, 0])
  assertPointClose(inner.primitive.end, [2, 0, 0])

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
  assert.ok(inner?.kind === 'nurbs-curve')
  assert.equal(inner.primitive?.kind, 'line')
  if (inner.primitive?.kind !== 'line') assert.fail('块内曲线应带 line 提示')
  // 1000 mm → 1 m（定义内几何是局部坐标，同样换算）。
  assertPointClose(inner.primitive.end, [1, 0, 0])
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
        brepBase64: Buffer.from('ISO-10303-21;\nFAKE BREP\n').toString('base64'),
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
        warning.includes('brepBase64'),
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


test('nurbs-curve 往返：line/polyline/arc/circle/ellipse/spline 采样误差 <1e-9', () => {
  const shapes = [
    { name: 'line', shape: lineToNurbs([0, 0, 0], [3, 4, 0]), primitive: 'line' },
    {
      name: 'polyline',
      shape: polylineToNurbs([[0, 0, 0], [3, 0, 0], [3, 4, 0]], false),
      primitive: 'polyline',
    },
    { name: 'circle', shape: circleToNurbs([1, 2, 0], [0, 0, 1], 2), primitive: 'circle' },
    {
      name: 'ellipse',
      shape: ellipseToNurbs([0, 0, 0], [0, 0, 1], 3, 2, 0.3),
      primitive: 'ellipse',
    },
    { name: 'arc', shape: arcToNurbs([0, 0, 0], [0, 1, 0], 2, 0.2, 2.6), primitive: 'arc' },
    {
      name: 'spline',
      shape: splineToNurbs([[0, 0, 0], [1, 2, 0], [2, -1, 0], [3, 0, 0]], false),
      primitive: 'spline',
    },
    {
      name: 'closed-polyline',
      shape: polylineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
      primitive: 'polyline',
    },
    {
      name: 'closed-spline',
      shape: splineToNurbs([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], true),
      primitive: 'spline',
    },
    {
      // 自由 NURBS（无 primitive）：单段三次 Bézier，分类器认不出初等类型；
      // 导出必须直接写极点/节点，重新导入也不应凭空贴提示。
      name: 'free-nurbs',
      shape: {
        kind: 'nurbs-curve' as const,
        degree: 3,
        controlPoints: [[0, 0, 0], [1, 2, 0], [2, -2, 0], [3, 0, 0]] as const,
        knots: [0, 1] as const,
        multiplicities: [4, 4] as const,
        periodic: false,
      },
      primitive: undefined,
    },
  ] as const
  for (const entry of shapes) assert.ok(entry.shape !== undefined, `${entry.name} 构造失败`)

  const objects: GeoObjectDef[] = shapes.map((entry, index) => ({
    ...(entry.shape as NonNullable<typeof entry.shape>),
    id: `cv-${index + 1}`,
    layerId: 'ly-1',
  }))
  const document = documentWith(objects, { curve: objects.length })
  assertValidDocument(document)
  const exported = export3dm(document)
  assert.deepEqual(exported.warnings, [])
  const reimported = import3dm(exported.bytes)
  assertValidDocument(reimported.document)
  assert.deepEqual(reimported.warnings, [])
  assert.equal(reimported.document.objects.length, objects.length)

  for (let index = 0; index < objects.length; index += 1) {
    const before = objects[index]
    const after = reimported.document.objects[index]
    if (before?.kind !== 'nurbs-curve' || after?.kind !== 'nurbs-curve') {
      assert.fail('往返对象都应是 nurbs-curve')
    }
    assert.equal(after.kind, 'nurbs-curve')
    assert.equal(
      after.kind === 'nurbs-curve' ? after.primitive?.kind : undefined,
      shapes[index]?.primitive,
      `${shapes[index]?.name} 的派生提示应保持`,
    )
    // 每个表示都按 65 个归一化参数逐点比较：几何相同则误差只来自浮点搬运。
    let maxError = 0
    for (let step = 0; step <= 64; step += 1) {
      const parameter = step / 64
      const expected = evaluateNurbsCurve(before, parameter)
      const actual = evaluateNurbsCurve(after, parameter)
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
  assert.equal(profile.kind, 'nurbs-curve')
  if (profile.kind !== 'nurbs-curve') assert.fail('轮廓应为 nurbs-curve')
  assert.equal(profile.primitive?.kind, 'polyline')
  assert.equal(profile.primitive?.closed, true)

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
  assert.equal(profile.kind, 'nurbs-curve')
  if (profile.kind !== 'nurbs-curve') assert.fail('轮廓应为 nurbs-curve')
  assert.equal(profile.primitive?.kind, 'polyline')
  assert.equal(profile.primitive?.closed, true)
  assert.equal(profile.primitive?.vertices.length, 4)

  // 再导出/再导入稳定（第二次之后对象数不再变化）。
  const third = import3dm(export3dm(second.document).bytes)
  assert.equal(third.document.objects.length, second.document.objects.length)
  assert.equal(third.document.objects[0]?.kind, 'nurbs-curve')
})
