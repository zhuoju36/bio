/**
 * 几何纯函数层测试（Node，不加载 three / DOM）。
 *
 * 钉住四类**验收数字的来源**：
 *  - 文档 → 绘制数据：点位置、线端点、折线顶点、矩形面 4 角 + 2 三角形；
 *  - 长度/面积/包围盒：5 m 直线、3+4+5=12 m 折线、16 m² 矩形面；
 *  - 曲线族（P170/M2a）：圆/三点弧/椭圆/样条的采样段数与长度必须与
 *    `bio-geo` 的 `sampleCurve`/`curveLength` 数值一致（圆周 4π、
 *    半圆弧 π、椭圆 Ramanujan、样条过拟合点）；
 *  - 拾取优先级：点 > 线/曲线 > 面，同优先级看距离；
 *  - 屏幕投影与屏幕空间拾取：点叠在面上时选点、点在面上时选线/面。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GEO_CURVE_KINDS,
  GEO_KERNEL_CURVE_KINDS,
  GEO_KIND_LABELS,
  GEO_GROUPS,
  GEO_PICK_PRIORITY,
  baseCurveKind,
  buildDeleteLayerPayload,
  buildDrawData,
  closedCurveVertices,
  collectBounds,
  currentLayer,
  curveLengthObject,
  decodeBase64Bytes,
  decodeMeshGeometry,
  describeObject,
  effectiveGeoStyle,
  encodeBase64Bytes,
  encodeMeshGeometry,
  encodeMeshPolyGeometry,
  findLayer,
  findObject,
  formatAngleDegrees,
  formatArea,
  formatLength,
  formatNumber,
  formatVec3,
  formatVolume,
  groupObjects,
  groupObjectsByLayer,
  isArchDocument,
  isMeshObject,
  isObjectLocked,
  isObjectVisible,
  layerDeleteTargets,
  layerObjectCount,
  layerRows,
  layersOf,
  meshBoundsOf,
  meshDefinitionSignature,
  meshStatsOf,
  meshVolumeOf,
  objectCenter,
  objectCount,
  objectOutline,
  pickAllowedKinds,
  pickByPriority,
  pickInScreenSpace,
  polylineLength,
  projectPointToScreen,
  sampleCurveObject,
  selectionSummary,
  surfaceArea,
  surfaceDefinitionSignature,
  surfaceGeometryOf,
  surfaceProfileCount,
} from '../geo-model.js'

/**
 * 一份覆盖四类对象的文档：
 *  - pt-1 (0,0,0)、pt-2 (3,4,0)、pt-3 (4,0,0)、pt-4 (3,0,0)、pt-5 (0,4,0)；
 *  - cv-1 直线 pt-1→pt-2，长度 5；
 *  - cv-2 多段线 pt-1→pt-4→pt-2→pt-5，长度 3+4+5=12；
 *  - sf-1 矩形面 origin=pt-1、u=pt-3、v=pt-5，面积 4×4=16。
 */
function makeDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 5, curve: 2, surface: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 4, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-4', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-5', point: [0, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'polyline', id: 'cv-2', points: ['pt-1', 'pt-4', 'pt-2', 'pt-5'], closed: false },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-3', v: 'pt-5' },
    ]),
  }
}

/** 只包含一个矩形面的文档：用于验证"面本身的屏幕拾取"。 */function makeSurfaceOnlyDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 0, surface: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 4, 0] },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ]),
  }
}

const EMPTY_DOCUMENT = {
  format: 'bio-arch',
  version: 1,
  units: 'm',
  tolerance: 1e-6,
  counters: { point: 0, curve: 0, surface: 0 },
  objects: normalizeLegacyObjects([]),
}

/**
 * 曲线族文档（与 `packages/bio-geo/src/geo.test.ts` 的 curveDocument 同坐标）：
 *  - cv-1 圆：中心 pt-1、法向 [0,0,2]（非单位，读取时归一）、半径 2 → 周长 4π；
 *  - cv-2 三点弧：pt-2(1,0) → pt-3(0,1) → pt-4(-1,0)，半径 1、sweep π；
 *  - cv-3 椭圆：中心 pt-1、长短半轴 4/2、rotation 0 → Ramanujan 19.37689643226017；
 *  - cv-4 样条：拟合点 pt-5/6/7 共线 y=1 → 长度 2（过点且不过冲）。
 */
function makeCurveDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 7, curve: 4, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 1, 0] },
      { kind: 'point', id: 'pt-4', point: [-1, 0, 0] },
      { kind: 'point', id: 'pt-5', point: [2, 1, 0] },
      { kind: 'point', id: 'pt-6', point: [3, 1, 0] },
      { kind: 'point', id: 'pt-7', point: [4, 1, 0] },
      { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 2], radius: 2 },
      { kind: 'arc', id: 'cv-2', start: 'pt-2', through: 'pt-3', end: 'pt-4' },
      {
        kind: 'ellipse',
        id: 'cv-3',
        center: 'pt-1',
        normal: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 2,
        rotation: 0,
      },
      { kind: 'spline', id: 'cv-4', fitPoints: ['pt-5', 'pt-6', 'pt-7'], closed: false },
    ]),
  }
}

/** 圆 + 矩形面（两者在屏幕上重叠）：验证曲线拾取优先于面。 */
function makeCurveOverSurfaceDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 1, surface: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 4, 0] },
      { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ]),
  }
}

function closeTo(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

/** x/y 各缩放 0.1 的正交投影；z 轴不参与（w=1）。 */
const ORTHO = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1]
/** 屏幕 200×100 时的对应关系：世界 (0,0) → (100,50)，(3,0) → (130,50)。 */
const WIDTH = 200
const HEIGHT = 100

test('空文档：绘制数据全空、包围盒 null、对象数 0', () => {
  const data = buildDrawData(EMPTY_DOCUMENT)
  assert.deepEqual(data.points, [])
  assert.deepEqual(data.lines, [])
  assert.deepEqual(data.polylines, [])
  assert.deepEqual(data.curves, [])
  assert.deepEqual(data.annotations, [])
  assert.deepEqual(data.surfaces, [])
  assert.deepEqual(data.breps, [])
  assert.deepEqual(data.meshes, [])
  assert.deepEqual(data.blocks, [])
  assert.equal(collectBounds(EMPTY_DOCUMENT), null)
  assert.equal(objectCount(EMPTY_DOCUMENT), 0)
  assert.deepEqual(groupObjects(EMPTY_DOCUMENT), {
    points: [],
    curves: [],
    annotations: [],
    surfaces: [],
    breps: [],
    meshes: [],
  })
  // 非法输入不抛异常，按空文档处理。
  assert.deepEqual(buildDrawData(null), {
    points: [],
    lines: [],
    polylines: [],
    curves: [],
    annotations: [],
    surfaces: [],
    breps: [],
    meshes: [],
    blocks: [],
  })
  assert.equal(objectCount(undefined), 0)
  // 非法采样输入返回空，而不是 NaN 点。
  assert.deepEqual(sampleCurveObject(EMPTY_DOCUMENT, { kind: 'circle' }), {
    points: [],
    closed: false,
  })
  assert.deepEqual(sampleCurveObject(null, null), { points: [], closed: false })
})

test('绘制数据：点/线/折线/面的位置、长度、4 角与 2 三角形', () => {
  const document = makeDocument()
  const data = buildDrawData(document)

  assert.equal(data.points.length, 5)
  assert.deepEqual(data.points[0].position, [0, 0, 0])
  assert.equal(data.points[1].id, 'pt-2')
  assert.equal(objectCount(document), 8)

  // 曲线统一后不再有独立的 lines/polylines 显示桶：所有曲线都走 curves。
  assert.equal(data.lines.length, 0)
  assert.equal(data.polylines.length, 0)
  assert.equal(data.curves.length, 2)
  const lineCurve = data.curves.find((curve) => curve.id === 'cv-1')
  assert.equal(lineCurve.primitiveKind, 'line')
  assert.deepEqual(lineCurve.segments, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  assert.equal(lineCurve.length, 5)
  const polylineCurve = data.curves.find((curve) => curve.id === 'cv-2')
  assert.equal(polylineCurve.primitiveKind, 'polyline')
  assert.deepEqual(polylineCurve.segments, [
    [0, 0, 0],
    [3, 0, 0],
    [3, 4, 0],
    [0, 4, 0],
  ])
  assert.equal(polylineCurve.length, 10)
  assert.equal(polylineCurve.closed, false)

  assert.equal(data.surfaces.length, 1)
  const surface = data.surfaces[0]
  assert.deepEqual(surface.corners, [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ])
  assert.equal(surface.triangles.length, 2, '矩形面精确三角化为 2 个三角形')
  assert.deepEqual(surface.triangles[0], [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
  ])
  assert.deepEqual(surface.triangles[1], [
    [0, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ])
  assert.equal(surface.area, 16)
})

test('长度/面积辅助：闭合折线算回边，面积等于叉积长度', () => {
  // 3-4-5 直角三角形，闭合后 3+4+5=12。
  const triangle = [
    [0, 0, 0],
    [3, 0, 0],
    [3, 4, 0],
  ]
  assert.equal(polylineLength(triangle, false), 7)
  assert.equal(polylineLength(triangle, true), 12)
  assert.equal(polylineLength([[1, 1, 1]]), 0)
  assert.equal(surfaceArea([0, 0, 0], [4, 0, 0], [0, 4, 0]), 16)
  assert.equal(surfaceArea([0, 0, 0], [1, 0, 0], [0, 1, 0]), 1)
})

test('包围盒与对象中心', () => {
  const document = makeDocument()
  assert.deepEqual(collectBounds(document), { min: [0, 0, 0], max: [4, 4, 0] })
  assert.deepEqual(objectCenter(document, 'pt-2'), [3, 4, 0])
  assert.deepEqual(objectCenter(document, 'cv-1'), [1.5, 2, 0])
  assert.deepEqual(objectCenter(document, 'cv-2'), [1.5, 2, 0])
  assert.deepEqual(objectCenter(document, 'sf-1'), [2, 2, 0])
  assert.equal(objectCenter(document, 'missing'), null)
})

test('describeObject：属性面板需要的字段（坐标/长度/面积/名称/可见）', () => {
  const document = makeDocument()
  assert.equal(GEO_KIND_LABELS['planar-surface'], '矩形面')

  const point = describeObject(document, 'pt-2')
  assert.deepEqual(point.position, [3, 4, 0])
  assert.equal(point.kindLabel, '点')
  assert.equal(point.visible, true)
  assert.equal(point.name, '')

  const line = describeObject(document, 'cv-1')
  assert.equal(line.length, 5)
  assert.deepEqual(line.start, [0, 0, 0])
  assert.deepEqual(line.end, [3, 4, 0])

  const polyline = describeObject(document, 'cv-2')
  assert.equal(polyline.vertexCount, 4)
  assert.equal(polyline.length, 10)
  assert.equal(polyline.closed, false)

  const surface = describeObject(document, 'sf-1')
  assert.equal(surface.area, 16)
  assert.equal(surface.corners.length, 4)
  assert.deepEqual(surface.normal, [0, 0, 1])

  assert.equal(describeObject(document, 'missing'), null)
})

test('隐藏对象仍出现在绘制数据里，但 visible=false（视图层跳过）', () => {
  const document = makeDocument()
  document.objects[0] = { ...document.objects[0], style: { visible: false, name: '控制点' } }
  const data = buildDrawData(document)
  assert.equal(data.points[0].visible, false)
  assert.equal(data.points[0].name, '控制点')
  assert.equal(describeObject(document, 'pt-1').visible, false)
  assert.equal(describeObject(document, 'pt-1').name, '控制点')
})

test('拾取优先级：点 > 线 > 面，同优先级按距离', () => {
  const point = { id: 'pt-1', kind: 'point', distance: 100 }
  const line = { id: 'cv-1', kind: 'line', distance: 1 }
  const surface = { id: 'sf-1', kind: 'planar-surface', distance: 0 }
  assert.deepEqual(pickByPriority([surface, line, point]), point)
  assert.deepEqual(pickByPriority([surface, line]), line)
  assert.deepEqual(pickByPriority([surface]), surface)
  assert.equal(pickByPriority([]), null)
  assert.equal(pickByPriority(null), null)

  const nearLine = { id: 'cv-1', kind: 'line', distance: 1 }
  const farLine = { id: 'cv-2', kind: 'polyline', distance: 5 }
  assert.deepEqual(pickByPriority([farLine, nearLine]), nearLine)
  // 非法命中被跳过，不会把 id 变成 undefined。
  assert.deepEqual(pickByPriority([null, { kind: 'point' }, point]), point)
})

test('P310 穿透拾取：不允许的 kind 继续看下一个命中，允许集合内按距离', () => {
  // 射线顺序（由近到远）：offset-surface 在最前，多重曲面在它后面。
  const offset = { id: 'sf-9', kind: 'offset-surface', distance: 0.5 }
  const poly = { id: 'sf-1', kind: 'polysurface', distance: 1 }
  const mesh = { id: 'ms-1', kind: 'mesh', distance: 2 }
  // 无过滤：优先级语义（面比网格高，同级按距离）——offset 最近，赢。
  assert.deepEqual(pickAllowedKinds([offset, poly, mesh], null), {
    id: 'sf-9',
    kind: 'offset-surface',
    distance: 0.5,
  })
  // 面/边子对象命令只允许 polysurface：跳过遮挡者，命中后面的多重曲面。
  assert.deepEqual(pickAllowedKinds([offset, poly, mesh], ['polysurface']), {
    id: 'sf-1',
    kind: 'polysurface',
    distance: 1,
  })
  // 网格子对象命令只允许 mesh：同样穿透曲面族。
  assert.deepEqual(pickAllowedKinds([offset, poly, mesh], ['mesh']), {
    id: 'ms-1',
    kind: 'mesh',
    distance: 2,
  })
  // 多个允许对象按距离近者优先（不套用“面压网格”的优先级）：网格更近就选网格。
  const nearMesh = { id: 'ms-1', kind: 'mesh', distance: 1 }
  const farPoly = { id: 'sf-1', kind: 'polysurface', distance: 2 }
  assert.deepEqual(pickAllowedKinds([nearMesh, farPoly], ['polysurface', 'mesh']), {
    id: 'ms-1',
    kind: 'mesh',
    distance: 1,
  })
  // 一个允许对象都没有 = 空（与点空白同义，命令层清空候选）。
  assert.equal(pickAllowedKinds([offset, mesh], ['polysurface']), null)
  // 空 kinds / 非法 kinds 按“无过滤”处理，不改变对象级拾取。
  const point = { id: 'pt-1', kind: 'point', distance: 9 }
  assert.deepEqual(pickAllowedKinds([offset, point], []), point)
  assert.deepEqual(pickAllowedKinds([offset, point], ['', null]), point)
  assert.deepEqual(pickAllowedKinds([offset, point], 'polysurface'), point)
  assert.equal(pickAllowedKinds(null, ['polysurface']), null)
})

test('P310 穿透拾取：锁定对象先跳过，只有没有可选项时才给 locked 提示', () => {
  const lockedPoly = { id: 'sf-1', kind: 'polysurface', distance: 0.5, locked: true }
  const freePoly = { id: 'sf-2', kind: 'polysurface', distance: 1 }
  const offset = { id: 'sf-9', kind: 'offset-surface', distance: 0.2 }
  // 锁定的允许对象不挡住后面未锁定的同类对象。
  assert.deepEqual(pickAllowedKinds([offset, lockedPoly, freePoly], ['polysurface']), {
    id: 'sf-2',
    kind: 'polysurface',
    distance: 1,
  })
  // 底下再没有可选项：回退成带 locked:true 的命中，命令层能提示“图层已锁定”。
  assert.deepEqual(pickAllowedKinds([offset, lockedPoly], ['polysurface']), {
    id: 'sf-1',
    kind: 'polysurface',
    distance: 0.5,
    locked: true,
  })
  // 无过滤时锁定对象同样不能压过未锁定的点/线。
  const freePoint = { id: 'pt-1', kind: 'point', distance: 9 }
  assert.deepEqual(pickAllowedKinds([lockedPoly, freePoint], null), freePoint)
  assert.deepEqual(pickAllowedKinds([lockedPoly], null), {
    id: 'sf-1',
    kind: 'polysurface',
    distance: 0.5,
    locked: true,
  })
})

test('屏幕投影：列主序矩阵、屏幕中心与相机后方', () => {
  const center = projectPointToScreen([0, 0, 0], ORTHO, WIDTH, HEIGHT)
  assert.deepEqual(
    { x: center.x, y: center.y },
    { x: 100, y: 50 },
  )
  const corner = projectPointToScreen([3, 4, 0], ORTHO, WIDTH, HEIGHT)
  assert.equal(corner.x, 130)
  assert.equal(corner.y, 30, '世界 y 向上，屏幕 y 向下')
  // w <= 0 表示在相机后方，不返回假坐标。
  const behind = ORTHO.slice()
  behind[15] = -1
  assert.equal(projectPointToScreen([0, 0, 0], behind, WIDTH, HEIGHT), null)
  assert.equal(projectPointToScreen([0, 0, 0], [], WIDTH, HEIGHT), null)
  assert.equal(projectPointToScreen([0, 0, 0], ORTHO, 0, HEIGHT), null)
})

test('屏幕空间拾取：点压面、线压面、空白无命中', () => {
  const document = makeDocument()
  // pt-1 (0,0) 与矩形面左上角重合：点优先。
  assert.deepEqual(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 100, y: 50 }), {
    id: 'pt-1',
    kind: 'point',
    distance: 0,
  })
  // (115,50) 落在折线底边（y=50）且位于面内：线优先于面。
  const onPolyline = pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 115, y: 50 })
  assert.equal(onPolyline.id, 'cv-2')

  const empty = pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 180, y: 80 })
  assert.equal(empty, null)

  // 只有面的文档：内部点命中面；阈值外无命中。
  const surfaceOnly = makeSurfaceOnlyDocument()
  assert.deepEqual(
    pickInScreenSpace(surfaceOnly, ORTHO, WIDTH, HEIGHT, { x: 115, y: 40 }),
    { id: 'sf-1', kind: 'planar-surface', distance: 0 },
  )
  assert.equal(pickInScreenSpace(surfaceOnly, ORTHO, WIDTH, HEIGHT, { x: 160, y: 10 }), null)
})

test('groupObjects：点/曲线/面分组保持文档顺序', () => {
  const groups = groupObjects(makeDocument())
  assert.deepEqual(
    groups.points.map((object) => object.id),
    ['pt-1', 'pt-2', 'pt-3', 'pt-4', 'pt-5'],
  )
  assert.deepEqual(
    groups.curves.map((object) => object.id),
    ['cv-1', 'cv-2'],
  )
  assert.deepEqual(
    groups.surfaces.map((object) => object.id),
    ['sf-1'],
  )
})

test('显示格式：3 位小数、负零归零、单位后缀', () => {
  assert.equal(formatNumber(5), '5.000')
  assert.equal(formatNumber(5.123456), '5.123')
  assert.equal(formatNumber(-0.0000001), '0.000')
  assert.equal(formatNumber(Number.NaN), '—')
  assert.equal(formatLength(12), '12.000 m')
  assert.equal(formatArea(8), '8.000 m²')
  assert.equal(formatVec3([1.5, -2, 0]), '1.500, -2.000, 0.000')
  assert.equal(formatAngleDegrees(Math.PI), '180.000°')
  assert.equal(formatAngleDegrees(Number.NaN), '—')
})

/* ── P170/M2a 曲线族：采样、长度、摘要、拾取 ─────────────────── */

test('圆：64 段（65 点）、法向归一、周长 = 2πr = 12.566370614', () => {
  const document = makeCurveDocument()
  const circle = document.objects[7]
  const sampled = sampleCurveObject(document, circle)

  assert.equal(sampled.closed, true)
  assert.equal(sampled.points.length, 65, '64 段闭合曲线含重复首点 = 65 点')
  for (const point of sampled.points) closeTo(Math.hypot(point[0], point[1]), 2)
  // 法向 [0,0,2] 归一后仍是 +Z：0° 从 +X 开始，与 bio-geo 的正交基一致。
  assert.deepEqual(sampled.points[0], [2, 0, 0])
  closeTo(sampled.points[16][0], 0)
  closeTo(sampled.points[16][1], 2)

  assert.equal(curveLengthObject(document, circle), 4 * Math.PI)
  assert.equal(curveLengthObject(document, circle).toFixed(9), '12.566370614')

  // maxSegments 只影响段数，闭合与半径语义不变。
  const coarse = sampleCurveObject(document, circle, 8)
  assert.equal(coarse.points.length, 9)
  assert.deepEqual(coarse.points[0], [2, 0, 0])

  assert.deepEqual(closedCurveVertices(sampled.points, true), sampled.points)
  assert.deepEqual(closedCurveVertices([[0, 0, 0], [1, 0, 0]], true), [
    [0, 0, 0],
    [1, 0, 0],
    [0, 0, 0],
  ])
  assert.deepEqual(closedCurveVertices([], true), [])
})

test('三点弧：外心/半径/sweep，方向经过 through，弧长 = r·sweep = π', () => {
  const document = makeCurveDocument()
  const arc = document.objects[8]
  const sampled = sampleCurveObject(document, arc)

  assert.equal(sampled.closed, false)
  // 半圆弧 sceil(0.5 × 64) = 32 段，含首尾 33 点（≥ 8 段的契约下限）。
  assert.equal(sampled.points.length, 33)
  assert.deepEqual(sampled.points[0], [1, 0, 0])
  const end = sampled.points[sampled.points.length - 1]
  closeTo(end[0], -1)
  closeTo(end[1], 0)
  // through 在弧上：采样中间点应与 (0,1,0) 同向（y 最大处）。
  let highest = sampled.points[0]
  for (const point of sampled.points) if (point[1] > highest[1]) highest = point
  closeTo(highest[0], 0)
  closeTo(highest[1], 1)

  closeTo(curveLengthObject(document, arc), Math.PI)
  const summary = describeObject(document, 'cv-2')
  closeTo(summary.radius, 1)
  closeTo(summary.sweep, Math.PI)
  assert.deepEqual(summary.center.map((value) => Math.round(value)), [0, 0, 0])
  assert.deepEqual(summary.start, [1, 0, 0])
  closeTo(summary.through[0], 0)
  closeTo(summary.through[1], 1)
  closeTo(summary.end[0], -1)
  closeTo(summary.end[1], 0)
  closeTo(summary.length, Math.PI)
})

test('椭圆：64 段、自动正交基 + rotation、Ramanujan 长度', () => {
  const document = makeCurveDocument()
  const ellipse = document.objects[9]
  const sampled = sampleCurveObject(document, ellipse)
  assert.equal(sampled.closed, true)
  assert.equal(sampled.points.length, 65)
  assert.deepEqual(sampled.points[0], [4, 0, 0])
  closeTo(sampled.points[16][0], 0)
  closeTo(sampled.points[16][1], 2)

  const bounds = collectBounds(document)
  closeTo(bounds.min[0], -4)
  closeTo(bounds.max[0], 4)
  closeTo(bounds.min[1], -2)
  closeTo(bounds.max[1], 2)

  closeTo(curveLengthObject(document, ellipse), 19.37689643226017)
  const summary = describeObject(document, 'cv-3')
  assert.equal(summary.majorRadius, 4)
  assert.equal(summary.minorRadius, 2)
  assert.equal(summary.rotation, 0)
  closeTo(summary.length, 19.37689643226017)

  // rotation 弧度：绕法向转 90° 后长轴沿 Y。
  const rotated = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-3'
        ? { ...object, primitive: { ...object.primitive, rotation: Math.PI / 2 } }
        : object,
    ),
  }
  const rotatedSample = sampleCurveObject(rotated, rotated.objects[9])
  closeTo(rotatedSample.points[0][0], 0)
  closeTo(rotatedSample.points[0][1], 4)
})

test('样条：centripetal Catmull-Rom 过拟合点，每段 8 细分，长度 = 折线长度', () => {
  const document = makeCurveDocument()
  const spline = document.objects[10]
  const sampled = sampleCurveObject(document, spline)

  assert.equal(sampled.closed, false)
  // 2 段 × 8 细分 + 首点 = 17 点。
  assert.equal(sampled.points.length, 17)
  assert.deepEqual(sampled.points[0], [2, 1, 0])
  assert.deepEqual(sampled.points[sampled.points.length - 1], [4, 1, 0])
  // 中间拟合点必须精确落在采样序列里（Catmull-Rom 的插值性质）。
  assert.ok(sampled.points.some((point) => point[0] === 3 && point[1] === 1))
  for (const point of sampled.points) closeTo(point[1], 1)
  closeTo(curveLengthObject(document, spline), 2)

  const summary = describeObject(document, 'cv-4')
  assert.equal(summary.fitPointCount, 3)
  assert.equal(summary.closed, false)
  assert.deepEqual(summary.fitPoints, [
    [2, 1, 0],
    [3, 1, 0],
    [4, 1, 0],
  ])
  closeTo(summary.length, 2)
})

test('闭合样条：首尾相接、闭合语义为 true，且至少 3 个拟合点', () => {
  const base = makeCurveDocument()
  const closedDocument = {
    ...base,
    objects: base.objects.map((object) =>
      object.id === 'cv-4'
        ? { ...object, primitive: { ...object.primitive, closed: true } }
        : object,
    ),
  }
  const sampled = sampleCurveObject(closedDocument, closedDocument.objects[10])
  assert.equal(sampled.closed, true)
  // 3 段 × 8 细分 + 首点 = 25 点，末点回到首点。
  assert.equal(sampled.points.length, 25)
  assert.deepEqual(sampled.points[sampled.points.length - 1], sampled.points[0])

  // 只有 2 个拟合点无法闭合：返回空，避免 UI 画一条退化曲线。
  const twoPointClosed = {
    ...base,
    objects: normalizeLegacyObjects([
      ...base.objects.filter((object) => object.id !== 'cv-4'),
      { kind: 'spline', id: 'cv-4', fitPoints: ['pt-5', 'pt-6'], closed: true },
    ]),
  }
  assert.deepEqual(sampleCurveObject(twoPointClosed, twoPointClosed.objects[10]), {
    points: [],
    closed: false,
  })
})

test('曲线引用缺失/退化：采样返回空，长度 undefined，不抛异常', () => {
  const document = makeDocument()
  // 缺少 center 的圆、缺少 fitPoints 的样条、非法 normal 的椭圆。
  const brokenCircle = { kind: 'circle', id: 'cv-9', center: 'pt-404', normal: [0, 0, 1], radius: 1 }
  const brokenSpline = { kind: 'spline', id: 'cv-8', fitPoints: ['pt-1'], closed: false }
  const brokenEllipse = {
    kind: 'ellipse',
    id: 'cv-7',
    center: 'pt-1',
    normal: [0, 0, 0],
    majorRadius: 2,
    minorRadius: 1,
    rotation: 0,
  }
  assert.deepEqual(sampleCurveObject(document, brokenCircle), { points: [], closed: false })
  assert.deepEqual(sampleCurveObject(document, brokenSpline), { points: [], closed: false })
  assert.deepEqual(sampleCurveObject(document, brokenEllipse), { points: [], closed: false })
  assert.equal(curveLengthObject(document, brokenCircle), undefined)
  assert.equal(curveLengthObject(document, brokenSpline), undefined)
  assert.equal(curveLengthObject(document, brokenEllipse), undefined)

  // 三点共线（pt-1/pt-4/pt-9 都在 X 轴上）定不出圆：弧按退化处理。
  const collinearArc = { kind: 'arc', id: 'cv-6', start: 'pt-1', through: 'pt-4', end: 'pt-9' }
  const collinearDocument = {
    ...document,
    objects: normalizeLegacyObjects([
      ...document.objects,
      { kind: 'point', id: 'pt-9', point: [6, 0, 0] },
      collinearArc,
    ]),
  }
  assert.deepEqual(sampleCurveObject(collinearDocument, collinearArc), {
    points: [],
    closed: false,
  })
  assert.equal(curveLengthObject(collinearDocument, collinearArc), undefined)
})

test('绘制数据：curves 输出 segments/closed/length，line/polyline 旧字段保留', () => {
  const document = makeCurveDocument()
  const data = buildDrawData(document)

  assert.deepEqual(
    data.curves.map((curve) => [curve.kind, curve.primitiveKind, curve.segments.length, curve.closed]),
    [
      ['nurbs-curve', 'circle', 65, true],
      ['nurbs-curve', 'arc', 33, false],
      ['nurbs-curve', 'ellipse', 65, true],
      ['nurbs-curve', 'spline', 17, false],
    ],
  )
  closeTo(data.curves[0].length, 4 * Math.PI)
  assert.deepEqual(data.curves[0].segments[0], [2, 0, 0])

  // 曲线统一后统一走 curves；初等种类由 primitiveKind 区分。
  const legacy = buildDrawData(makeDocument())
  assert.equal(legacy.lines.length, 0)
  assert.equal(legacy.polylines.length, 0)
  assert.equal(legacy.curves.length, 2)
  assert.equal(legacy.curves[0].primitiveKind, 'line')
  assert.equal(legacy.curves[0].segments.length, 2)
  assert.equal(legacy.curves[1].closed, false)
  assert.equal(legacy.curves[1].primitiveKind, 'polyline')

  // 隐藏曲线仍在 curves 里，但 visible=false。
  const hiddenDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-1' ? { ...object, style: { visible: false, name: '参考圆' } } : object,
    ),
  }
  const hidden = buildDrawData(hiddenDocument)
  assert.equal(hidden.curves[0].visible, false)
  assert.equal(hidden.curves[0].name, '参考圆')
})

test('曲线包围盒与对象中心：极值来自采样，中心用包围盒中心', () => {
  const document = makeCurveDocument()
  assert.deepEqual(collectBounds(document), { min: [-4, -2, 0], max: [4, 2, 0] })
  assert.deepEqual(objectCenter(document, 'cv-1'), [0, 0, 0])
  assert.deepEqual(objectCenter(document, 'cv-2'), [0, 0.5, 0])
  assert.deepEqual(objectCenter(document, 'cv-3'), [0, 0, 0])
  assert.deepEqual(objectCenter(document, 'cv-4'), [3, 1, 0])
  // 缺失引用 → null，调试钩子 project() 不会返回假坐标。
  assert.equal(objectCenter(document, 'cv-404'), null)
})

test('曲线属性摘要：圆/弧/椭圆/样条的中文类型与面板字段', () => {
  // 文档 kind 只有 nurbs-curve；中文类型由 primitive 提示给出（见下）。
  assert.equal(GEO_KIND_LABELS['nurbs-curve'], 'NURBS 曲线')

  const document = makeCurveDocument()
  const circle = describeObject(document, 'cv-1')
  assert.equal(circle.kindLabel, '圆')
  assert.deepEqual(circle.center, [0, 0, 0])
  assert.equal(circle.radius, 2)
  assert.deepEqual(circle.normal, [0, 0, 1])
  assert.equal(circle.length, 4 * Math.PI)

  const ellipse = describeObject(document, 'cv-3')
  assert.equal(ellipse.kindLabel, '椭圆')
  assert.deepEqual(ellipse.center, [0, 0, 0])
  assert.equal(ellipse.majorRadius, 4)
  assert.equal(ellipse.minorRadius, 2)

  const spline = describeObject(document, 'cv-4')
  assert.equal(spline.kindLabel, '样条')
  assert.equal(spline.fitPointCount, 3)
  assert.equal(spline.closed, false)

  // 两条退化曲线：仍能返回摘要（面板不至于空白），但缺几何字段。
  const brokenDocument = {
    ...document,
    objects: normalizeLegacyObjects([
      ...document.objects,
      { kind: 'circle', id: 'cv-9', center: 'pt-404', normal: [0, 0, 1], radius: 1 },
    ]),
  }
  const broken = describeObject(brokenDocument, 'cv-9')
  assert.equal(broken.center, undefined)
  assert.equal(broken.length, undefined)
})

test('屏幕拾取：曲线按折线参与线拾取，优先于面、低于点', () => {
  const document = makeCurveOverSurfaceDocument()
  // 世界 (2,0) → 屏幕 (120,50)：落在圆上、且在矩形面内 → 圆赢（曲线优先于面）。
  assert.deepEqual(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 120, y: 50 }), {
    id: 'cv-1',
    kind: 'nurbs-curve',
    distance: 0,
  })
  // 世界 (3,3) → 屏幕 (130,35)：在面内、离圆远 → 面。
  assert.deepEqual(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 130, y: 35 }), {
    id: 'sf-1',
    kind: 'planar-surface',
    distance: 0,
  })
  // 点叠在圆外接点以外的空白处：点仍然最高。世界 (0,0) → 屏幕 (100,50) = pt-1。
  assert.deepEqual(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 100, y: 50 }), {
    id: 'pt-1',
    kind: 'point',
    distance: 0,
  })
  // 空白：圆外、面外。
  assert.equal(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 190, y: 90 }), null)

  // 曲线与曲线同优先级时按距离近者赢：屏幕 (120,50) 同时靠近圆的 0° 点与
  // 圆弧采样点（若存在）；构造一条与圆同点的直线，距离相同则先入者保留。
  const withLine = {
    ...document,
    objects: normalizeLegacyObjects([
      ...document.objects,
      { kind: 'line', id: 'cv-2', start: 'pt-1', end: 'pt-2' },
    ]),
  }
  const onBoth = pickInScreenSpace(withLine, ORTHO, WIDTH, HEIGHT, { x: 120, y: 50 })
  assert.equal(onBoth.kind, 'nurbs-curve')
  assert.equal(onBoth.id, 'cv-1')
  assert.equal(onBoth.distance, 0)
})


/* ─────────────────────── P171 图层（文档 v2） ─────────────────────── */

/**
 * v2 文档：4 个图层覆盖可见/隐藏/锁定/层色，对象分属四层。
 * 对象顺序沿用 `makeDocument`：pt-1…pt-5、cv-1、cv-2、sf-1。
 */
function makeLayerDocument() {
  const base = makeDocument()
  const layerIds = ['ly-1', 'ly-2', 'ly-3', 'ly-4', 'ly-1', 'ly-1', 'ly-2', 'ly-1']
  return {
    ...base,
    version: 2,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '墙体', color: '#FF8800', visible: true, locked: false, order: 1 },
      { id: 'ly-3', name: '参考', color: '#00AAFF', visible: false, locked: false, order: 2 },
      { id: 'ly-4', name: '锁定层', visible: true, locked: true, order: 3 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 5, curve: 2, surface: 1, layer: 4 },
    objects: base.objects.map((object, index) => ({ ...object, layerId: layerIds[index] })),
  }
}

test('文档守卫：v2/v3 需要 layers/currentLayerId，v1 作为旧快照继续可读', () => {
  const document = makeLayerDocument()
  assert.equal(isArchDocument(document), true)
  assert.equal(isArchDocument(makeDocument()), true, 'v1 旧快照仍可只读打开')
  assert.equal(isArchDocument({ ...document, version: 3 }), true, 'v3 曲线自带坐标')
  assert.equal(isArchDocument({ ...document, layers: [] }), false, '至少一层')
  assert.equal(isArchDocument({ ...document, currentLayerId: '' }), false, '必须有当前层')
  assert.equal(isArchDocument({ ...document, version: 4 }), true, 'v4 曲面引用曲线')
  assert.equal(isArchDocument({ ...document, version: 5 }), true, 'v5 曲线统一文档')
  assert.equal(isArchDocument({ ...document, version: 6 }), true, 'v6 类型化曲线文档')
  assert.equal(isArchDocument({ ...document, version: 7 }), false, '未知版本拒绝')
})

test('图层查询：findLayer / currentLayer / layerObjectCount / layersOf', () => {
  const document = makeLayerDocument()
  assert.equal(layersOf(document).length, 4)
  assert.equal(findLayer(document, 'ly-2').name, '墙体')
  assert.equal(findLayer(document, 'ly-9'), undefined)
  assert.equal(currentLayer(document).name, '默认图层')
  assert.equal(layerObjectCount(document, 'ly-1'), 4)
  assert.equal(layerObjectCount(document, 'ly-2'), 2)
  assert.equal(layerObjectCount(document, 'ly-3'), 1)
  assert.equal(layerObjectCount(document, 'ly-9'), 0)
  // v1 没有图层：查询退化为空/未定义，不伪造图层。
  assert.deepEqual(layersOf(makeDocument()), [])
  assert.equal(currentLayer(makeDocument()), undefined)
})

test('layerRows：按 order 排序、带对象数与当前层标记、层色可选', () => {
  const rows = layerRows(makeLayerDocument())
  assert.deepEqual(
    rows.map((row) => row.id),
    ['ly-1', 'ly-2', 'ly-3', 'ly-4'],
  )
  assert.deepEqual(
    rows.map((row) => row.name),
    ['默认图层', '墙体', '参考', '锁定层'],
  )
  assert.deepEqual(
    rows.map((row) => row.count),
    [4, 2, 1, 1],
  )
  assert.deepEqual(
    rows.map((row) => row.current),
    [true, false, false, false],
  )
  assert.equal(rows[1].color, '#FF8800')
  assert.equal(rows[0].color, undefined, '无层色时不写键（继承主题）')
  assert.equal(rows[3].locked, true)
  assert.equal(rows[2].visible, false)
})

test('layerDeleteTargets：排除被删层自身、按 order 排序、只返回 id/name/count', () => {
  const rows = layerRows(makeLayerDocument())
  const targets = layerDeleteTargets(rows, 'ly-2')
  assert.deepEqual(
    targets.map((target) => target.id),
    ['ly-1', 'ly-3', 'ly-4'],
  )
  assert.deepEqual(
    targets.map((target) => target.name),
    ['默认图层', '参考', '锁定层'],
  )
  assert.deepEqual(
    targets.map((target) => target.count),
    [4, 1, 1],
  )
  assert.equal('order' in targets[0], false, '对话框只拿 id/name/count')
  // 乱序输入仍按 order 输出，而不是按数组顺序。
  assert.deepEqual(
    layerDeleteTargets(
      [
        { id: 'ly-b', name: 'B', count: 2, order: 2 },
        { id: 'ly-a', name: 'A', count: 1, order: 1 },
        { id: 'ly-x', name: 'X', count: 5, order: 0 },
      ],
      'ly-x',
    ).map((target) => target.id),
    ['ly-a', 'ly-b'],
  )
  assert.deepEqual(layerDeleteTargets([], 'ly-1'), [])
  // 畸形条目跳过而不是抛异常；缺 count 当作 0。
  assert.deepEqual(layerDeleteTargets([null, { id: '' }, { id: 'ly-x' }], 'ly-1'), [
    { id: 'ly-x', name: '', count: 0 },
  ])
})

test('buildDeleteLayerPayload：空层不带 moveTo，有对象必须给且不能指向自身', () => {
  assert.deepEqual(buildDeleteLayerPayload({ id: 'ly-2', count: 0 }, 'ly-1'), {
    ok: true,
    payload: { id: 'ly-2' },
  })
  assert.deepEqual(buildDeleteLayerPayload({ id: 'ly-2', count: 0 }), {
    ok: true,
    payload: { id: 'ly-2' },
  })
  // 空层即使传了 moveTo 也不带：服务端不需要这条语义。
  assert.deepEqual(buildDeleteLayerPayload({ id: 'ly-2', count: 0 }, 'ly-2'), {
    ok: true,
    payload: { id: 'ly-2' },
  })
  assert.deepEqual(buildDeleteLayerPayload({ id: 'ly-2', count: 3 }, 'ly-1'), {
    ok: true,
    payload: { id: 'ly-2', moveTo: 'ly-1' },
  })
  const missing = buildDeleteLayerPayload({ id: 'ly-2', count: 3 })
  assert.equal(missing.ok, false)
  assert.match(missing.message, /3 个对象/)
  const same = buildDeleteLayerPayload({ id: 'ly-2', count: 3 }, 'ly-2')
  assert.equal(same.ok, false)
  assert.match(same.message, /迁移目标/)
  assert.equal(buildDeleteLayerPayload({ id: 'ly-2', count: 3 }, '   ').ok, false)
  assert.equal(buildDeleteLayerPayload({ id: 'ly-2', count: 3 }, 42).ok, false)
  assert.equal(buildDeleteLayerPayload({ id: 'ly-2', count: Number.NaN }, 'ly-1').payload.moveTo, undefined)
  assert.equal(buildDeleteLayerPayload({ id: '' }, 'ly-1').ok, false)
  assert.equal(buildDeleteLayerPayload(null, 'ly-1').ok, false)
})

test('ByLayer：隐藏层对象 visible=false，锁定层对象 locked=true 但仍可见', () => {
  const document = makeLayerDocument()
  const pt1 = document.objects.find((object) => object.id === 'pt-1')
  const pt2 = document.objects.find((object) => object.id === 'pt-2')
  const pt3 = document.objects.find((object) => object.id === 'pt-3')
  const pt4 = document.objects.find((object) => object.id === 'pt-4')

  assert.equal(effectiveGeoStyle(document, pt3).visible, false)
  assert.equal(isObjectVisible(document, pt3), false)
  assert.equal(isObjectVisible(document, pt2), true)
  assert.equal(effectiveGeoStyle(document, pt4).locked, true)
  assert.equal(isObjectLocked(document, pt4), true)
  assert.equal(isObjectLocked(document, pt2), false)
  // 可见性/锁定都通过 draw data 暴露给视图层。
  const data = buildDrawData(document)
  const drawPt3 = data.points.find((point) => point.id === 'pt-3')
  const drawPt4 = data.points.find((point) => point.id === 'pt-4')
  assert.equal(drawPt3.visible, false)
  assert.equal(drawPt4.visible, true)
  assert.equal(drawPt4.locked, true)
  assert.equal(drawPt3.layerId, 'ly-3')
})

test('ByLayer 颜色：对象色 > 层色 > 主题；对象 visible:false 进一步隐藏', () => {
  const document = makeLayerDocument()
  const data = buildDrawData(document)
  const pt2 = data.points.find((point) => point.id === 'pt-2')
  assert.equal(pt2.color, '#FF8800', 'pt-2 在带色层上')
  const cv2 = data.curves.find((curve) => curve.id === 'cv-2')
  assert.equal(cv2.color, '#FF8800')
  assert.equal('color' in data.points.find((point) => point.id === 'pt-1'), false)

  document.objects = document.objects.map((object) =>
    object.id === 'pt-1' ? { ...object, style: { color: '#123456', visible: false } } : object,
  )
  const styled = buildDrawData(document)
  const pt1 = styled.points.find((point) => point.id === 'pt-1')
  assert.equal(pt1.color, '#123456', '对象色覆盖层色')
  assert.equal(pt1.visible, false)
  assert.equal(describeObject(document, 'pt-1').color, '#123456')

  const hiddenLayerObject = document.objects.find((object) => object.id === 'pt-3')
  const forcedVisible = { ...hiddenLayerObject, style: { visible: true } }
  assert.equal(
    effectiveGeoStyle(document, forcedVisible).visible,
    false,
    '图层隐藏不能被对象 visible:true 打开',
  )
})

test('describeObject：图层归属/层名/锁定状态进入属性摘要', () => {
  const document = makeLayerDocument()
  const pt2 = describeObject(document, 'pt-2')
  assert.equal(pt2.layerId, 'ly-2')
  assert.equal(pt2.layerName, '墙体')
  assert.equal(pt2.locked, false)
  assert.equal(pt2.color, '#FF8800')

  const pt3 = describeObject(document, 'pt-3')
  assert.equal(pt3.visible, false)
  assert.equal(pt3.layerName, '参考')
  const pt4 = describeObject(document, 'pt-4')
  assert.equal(pt4.locked, true)
  assert.equal(pt4.visible, true)
  // v1 没有图层：layerName 为空串，面板显示 ——
  assert.equal(describeObject(makeDocument(), 'pt-1').layerName, '')
})

test('groupObjectsByLayer：按文档图层顺序分组，未归属对象不混入', () => {
  const groups = groupObjectsByLayer(makeLayerDocument())
  assert.deepEqual(
    groups.map((group) => [group.id, group.name, group.objects.length]),
    [
      ['ly-1', '默认图层', 4],
      ['ly-2', '墙体', 2],
      ['ly-3', '参考', 1],
      ['ly-4', '锁定层', 1],
    ],
  )
  assert.deepEqual(
    groups[0].objects.map((object) => object.id),
    ['pt-1', 'pt-5', 'cv-1', 'sf-1'],
  )
  assert.deepEqual(groupObjectsByLayer(null), [])
})

test('可见包围盒：排除隐藏层对象，锁定但可见的对象仍计入', () => {
  const document = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '可见', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '隐藏', visible: false, locked: false, order: 1 },
      { id: 'ly-3', name: '锁定', visible: true, locked: true, order: 2 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 0, surface: 0, layer: 3 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [10, 10, 10] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-3', point: [5, 5, 5] },
    ]),
  }
  assert.deepEqual(collectBounds(document), { min: [0, 0, 0], max: [5, 5, 5] })
  // 全部隐藏时没有可见内容，返回 null（视口不会缩放到一个假包围盒）。
  const allHidden = document.objects.map((object) => ({ ...object, layerId: 'ly-2' }))
  assert.equal(collectBounds({ ...document, objects: allHidden }), null)
})

test('屏幕空间拾取：隐藏层/锁定层对象都点不中', () => {
  const document = {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '可见', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '隐藏', visible: false, locked: false, order: 1 },
      { id: 'ly-3', name: '锁定', visible: true, locked: true, order: 2 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 0, surface: 0, layer: 3 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-2', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-3', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
    ]),
  }
  assert.equal(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 100, y: 50 }), null)
  assert.equal(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 110, y: 50 }), null)
  assert.deepEqual(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 120, y: 50 }), {
    id: 'pt-3',
    kind: 'point',
    distance: 0,
  })
})


/* ─────────────── P172：生成曲面的绘制/属性摘要 ─────────────── */

function makeSurfaceKindsDocument() {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '曲面层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '隐藏层', visible: false, locked: false, order: 1 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 4, curve: 0, surface: 2, layer: 2 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [4, 2, 0] },
      { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [0, 2, 0] },
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        vector: [0, 0, 2],
      },
      {
        kind: 'revolve-surface',
        id: 'sf-2',
        layerId: 'ly-2',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 1],
        angle: Math.PI,
      },
    ]),
  }
}

test('生成曲面：绘制数据带 kind/profileCount/图层，分组进入曲面族', () => {
  const document = makeSurfaceKindsDocument()
  const data = buildDrawData(document)

  assert.equal(data.points.length, 4)
  assert.equal(data.surfaces.length, 2)
  const extrude = data.surfaces.find((surface) => surface.id === 'sf-1')
  const revolve = data.surfaces.find((surface) => surface.id === 'sf-2')
  assert.equal(extrude.kind, 'extrude-surface')
  assert.equal(extrude.profileCount, 4)
  assert.equal(extrude.layerId, 'ly-1')
  assert.equal(extrude.visible, true)
  assert.equal(extrude.locked, false)
  assert.equal(revolve.kind, 'revolve-surface')
  assert.equal(revolve.profileCount, 3)
  assert.equal(revolve.visible, false, '隐藏层的曲面照常进入绘制数据，但 visible=false')
  assert.equal(extrude.triangles, undefined, '生成曲面的网格在内核，不在文档层伪造三角形')

  const groups = groupObjects(document)
  assert.equal(groups.surfaces.length, 2)
  assert.deepEqual(
    groups.surfaces.map((object) => object.kind),
    ['extrude-surface', 'revolve-surface'],
  )

  // 类型名进标签表，面板行/属性显示中文而不显示 raw kind。
  assert.equal(GEO_KIND_LABELS['extrude-surface'], '拉伸面')
  assert.equal(GEO_KIND_LABELS['revolve-surface'], '旋转面')
  assert.equal(GEO_KIND_LABELS['loft-surface'], '放样面')
  assert.equal(GEO_KIND_LABELS['sweep-surface'], '扫掠面')
  assert.equal(GEO_KIND_LABELS['patch-surface'], '补面')
})

test('生成曲面属性：轮廓点数、内核面积/包围盒、未就绪与错误原文', () => {
  const document = makeSurfaceKindsDocument()
  const bare = describeObject(document, 'sf-1')
  assert.equal(bare.profileCount, 4)
  assert.equal(bare.layerName, '曲面层')
  assert.equal(bare.area, undefined, '没有内核 info 时不伪造面积')
  assert.deepEqual(bare.bounds, { min: [0, 0, 0], max: [4, 2, 0] })

  const loading = describeObject(document, 'sf-1', {
    surface: { loading: true, surfaceId: null, area: null, error: null },
  })
  assert.equal(loading.surfaceStatus, 'loading')
  assert.equal(loading.area, undefined)

  const ready = describeObject(document, 'sf-1', {
    surface: {
      surfaceId: 'surface-7',
      area: 40.0004,
      loading: false,
      error: null,
      faceCount: 6,
      info: { bounds: { min: [0, 0, 0], max: [4, 2, 2] }, faceCount: 6 },
    },
  })
  assert.equal(ready.surfaceStatus, 'ready')
  assert.equal(ready.surfaceId, 'surface-7')
  assert.equal(ready.area, 40.0004)
  assert.equal(ready.areaSource, 'kernel')
  assert.equal(ready.faceCount, 6)
  assert.deepEqual(ready.kernelBounds, { min: [0, 0, 0], max: [4, 2, 2] })

  const failed = describeObject(document, 'sf-2', {
    surface: { loading: false, surfaceId: null, error: '曲面内核不可用：HTTP 503' },
  })
  assert.equal(failed.surfaceStatus, 'error')
  assert.equal(failed.surfaceError, '曲面内核不可用：HTTP 503')
  assert.equal(failed.area, undefined)
})

test('曲面定义签名：点移动/参数变化会变，改样式不变', () => {
  const document = makeSurfaceKindsDocument()
  const base = surfaceDefinitionSignature(document, document.objects[4])
  assert.equal(typeof base, 'string')
  assert.equal(surfaceDefinitionSignature(document, document.objects[4]), base)

  const moved = makeSurfaceKindsDocument()
  moved.objects[1] = { ...moved.objects[1], point: [5, 0, 0] }
  assert.notEqual(surfaceDefinitionSignature(moved, moved.objects[4]), base, '引用点移动必须重建')

  const changedVector = makeSurfaceKindsDocument()
  changedVector.objects[4] = { ...changedVector.objects[4], vector: [0, 0, 3] }
  assert.notEqual(surfaceDefinitionSignature(changedVector, changedVector.objects[4]), base)

  const restyled = makeSurfaceKindsDocument()
  restyled.objects[4] = { ...restyled.objects[4], style: { color: '#123456' } }
  assert.equal(surfaceDefinitionSignature(restyled, restyled.objects[4]), base, '颜色不进几何签名')

  // 引用缺失时签名是 'incomplete'，且不抛异常。
  const broken = makeSurfaceKindsDocument()
  broken.objects[4] = { ...broken.objects[4], profile: ['pt-1', 'pt-missing', 'pt-3'] }
  assert.equal(surfaceDefinitionSignature(broken, broken.objects[4]), 'incomplete')
  assert.equal(surfaceGeometryOf(broken, broken.objects[4]), null)
})

test('曲面对象中心：生成曲面用引用点平均（project 的落点）', () => {
  const document = makeSurfaceKindsDocument()
  assert.deepEqual(objectCenter(document, 'sf-1'), [2, 1, 0])
  assert.deepEqual(objectCenter(document, 'sf-2'), [8 / 3, 2 / 3, 0])
})

test('曲面轮廓点数：平面 3 / 拉伸 4 / 放样与 patch 按环求和', () => {
  assert.equal(
    surfaceProfileCount({ kind: 'planar-surface', origin: 'a', u: 'b', v: 'c' }),
    3,
  )
  assert.equal(
    surfaceProfileCount({ kind: 'extrude-surface', profile: ['a', 'b', 'c', 'd'], vector: [0, 0, 1] }),
    4,
  )
  assert.equal(
    surfaceProfileCount({
      kind: 'loft-surface',
      sections: [
        ['a', 'b', 'c'],
        ['d', 'e', 'f'],
      ],
    }),
    6,
  )
  assert.equal(
    surfaceProfileCount({
      kind: 'sweep-surface',
      profile: ['a', 'b', 'c'],
      path: ['d', 'e'],
    }),
    3,
  )
  assert.equal(
    surfaceProfileCount({
      kind: 'patch-surface',
      boundaries: [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
        ['g', 'h'],
      ],
    }),
    8,
  )
  assert.equal(surfaceProfileCount(null), 0)
})

test('隐藏/锁定图层：曲面可见性与锁定状态进入绘制数据与属性摘要', () => {
  const document = makeSurfaceKindsDocument()
  const data = buildDrawData(document)
  const hidden = data.surfaces.find((surface) => surface.id === 'sf-2')
  assert.equal(hidden.visible, false)
  assert.equal(describeObject(document, 'sf-2').visible, false)

  // 锁定层：可见但不可选；属性摘要要如实带 locked。
  document.layers[0] = { ...document.layers[0], locked: true }
  const locked = buildDrawData(document).surfaces.find((surface) => surface.id === 'sf-1')
  assert.equal(locked.visible, true)
  assert.equal(locked.locked, true)
  assert.equal(describeObject(document, 'sf-1').locked, true)
})

/** 坐标近似断言：采样插值会产生 1e-7 量级的浮点偏差，不能按 exact deepEqual 比较。 */
function assertPointClose(actual, expected, epsilon = 1e-3) {
  assert.ok(Array.isArray(actual), `期望坐标数组，实际 ${JSON.stringify(actual)}`)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) <= epsilon,
      `${JSON.stringify(actual)} ≈ ${JSON.stringify(expected)}（分量 ${index}）`,
    )
  }
}

/**
 * trimmed / offset 曲线（P174）的文档文档：
 *  - cv-1 圆 r=2（圆心 pt-1）；
 *  - cv-2 = trim(cv-1, 0, 0.5)（上半圆，开放）；
 *  - cv-3 = offset(cv-1, 0.5)（r=2.5，闭合）；
 *  - cv-4 = offset(cv-2, 0.25)（trim 链上的偏移，开放）。
 */
function makeCurveEditDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 1, curve: 4, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 1], radius: 2 },
      { kind: 'trimmed-curve', id: 'cv-2', source: 'cv-1', start: 0, end: 0.5 },
      { kind: 'offset-curve', id: 'cv-3', source: 'cv-1', distance: 0.5 },
      { kind: 'offset-curve', id: 'cv-4', source: 'cv-2', distance: 0.25 },
    ]),
  }
}

test('trimmed-curve 采样：按归一化参数切源折线，开放、长度与半圆一致', () => {
  const document = makeCurveEditDocument()
  const trimmed = document.objects.find((object) => object.id === 'cv-2')
  const sampled = sampleCurveObject(document, trimmed)
  assert.equal(sampled.closed, false, 'trim 段一律是开放曲线')
  assert.ok(sampled.points.length >= 30, `半圆采样点数量 ${sampled.points.length}`)
  assertPointClose(sampled.points[0], [2, 0, 0], 1e-9)
  assertPointClose(sampled.points[sampled.points.length - 1], [-2, 0, 0], 1e-9, '终点是圆的 0.5 参数点')
  // 采样折线长度略小于解析弧长 2π（弦高误差），显示近似以内核为准。
  assert.ok(Math.abs(curveLengthObject(document, trimmed) - 2 * Math.PI) < 0.01)
  // 半圆的 y 极值是半径 2（经过 (0,2)），不是端点。
  const maxY = Math.max(...sampled.points.map((point) => point[1]))
  assert.ok(Math.abs(maxY - 2) < 1e-9, String(maxY))
})

test('offset-curve 采样：正距离外扩（半径 2 → 2.5），闭合性继承源曲线', () => {
  const document = makeCurveEditDocument()
  const offset = document.objects.find((object) => object.id === 'cv-3')
  const sampled = sampleCurveObject(document, offset)
  assert.equal(sampled.closed, true, '圆偏移仍是闭合曲线')
  assertPointClose(sampled.points[0], [2.5, 0, 0], 1e-3)
  assert.ok(Math.abs(curveLengthObject(document, offset) - 2 * Math.PI * 2.5) < 0.02)
  // 每个采样点到圆心的距离都是 2.5（是真正的平移，不是缩放包围盒）。
  for (const point of sampled.points) {
    assert.ok(Math.abs(Math.hypot(point[0], point[1]) - 2.5) < 1e-6)
  }
})

test('链式 offset(trim(circle))：先切段再沿同一平面法向平移，保持开放', () => {
  const document = makeCurveEditDocument()
  const chained = document.objects.find((object) => object.id === 'cv-4')
  const sampled = sampleCurveObject(document, chained)
  assert.equal(sampled.closed, false, 'trim 的偏移仍是开放段')
  assertPointClose(sampled.points[0], [2.25, 0, 0], 1e-3)
  assertPointClose(sampled.points[sampled.points.length - 1], [-2.25, 0, 0], 1e-3)
  assert.ok(Math.abs(curveLengthObject(document, chained) - Math.PI * 2.25) < 0.03)
})

test('trimmed/offset 进入绘制数据、包围盒、对象中心与分组', () => {
  const document = makeCurveEditDocument()
  const data = buildDrawData(document)
  const kinds = data.curves.map((curve) => curve.kind)
  assert.ok(kinds.includes('trimmed-curve') && kinds.includes('offset-curve'), JSON.stringify(kinds))
  const offsetCurve = data.curves.find((curve) => curve.id === 'cv-3')
  assert.equal(offsetCurve.closed, true)
  assert.ok(Number.isFinite(offsetCurve.length))
  // 包围盒纳入偏移后的极值 2.5（不是源圆的 2）。
  const bounds = collectBounds(document)
  assert.ok(Math.abs(bounds.max[0] - 2.5) < 1e-6 && Math.abs(bounds.min[0] + 2.5) < 1e-9)
  // 半圆包围盒中心 (0,1,0)：x 极点 ±2、y 从 0 到 2。
  assert.deepEqual(objectCenter(document, 'cv-2'), [0, 1, 0])
  assert.equal(groupObjects(document).curves.length, 4)
})

test('trimmed/offset 属性摘要：中文类型、源 id、参数/距离与近似长度', () => {
  const document = makeCurveEditDocument()
  const trimmed = describeObject(document, 'cv-2')
  assert.equal(trimmed.kindLabel, '修剪曲线')
  assert.equal(GEO_KIND_LABELS['trimmed-curve'], '修剪曲线')
  assert.equal(trimmed.source, 'cv-1')
  assert.equal(trimmed.start, 0)
  assert.equal(trimmed.end, 0.5)
  assert.ok(Math.abs(trimmed.length - 2 * Math.PI) < 0.01)
  const offset = describeObject(document, 'cv-3')
  assert.equal(offset.kindLabel, '偏移曲线')
  assert.equal(GEO_KIND_LABELS['offset-curve'], '偏移曲线')
  assert.equal(offset.source, 'cv-1')
  assert.equal(offset.distance, 0.5)
  assert.ok(Math.abs(offset.length - 2 * Math.PI * 2.5) < 0.02)
})

test('曲线编辑 kind：折线拾取优先级、内核白名单与 base 回溯', () => {
  const document = makeCurveEditDocument()
  assert.equal(GEO_PICK_PRIORITY['trimmed-curve'], 1)
  assert.equal(GEO_PICK_PRIORITY['offset-curve'], 1)
  assert.ok(GEO_CURVE_KINDS.includes('trimmed-curve') && GEO_CURVE_KINDS.includes('offset-curve'))
  // R3/R4 起内核链直接消费六种类型化曲线（不再依赖 primitive 提示）+ trimmed/offset。
  assert.deepEqual([...GEO_KERNEL_CURVE_KINDS], [
    'line',
    'arc',
    'ellipse',
    'polyline',
    'polycurve',
    'nurbs-curve',
    'trimmed-curve',
    'offset-curve',
  ])
  const trimmed = document.objects.find((object) => object.id === 'cv-2')
  const chained = document.objects.find((object) => object.id === 'cv-4')
  assert.equal(baseCurveKind(document, trimmed), 'circle')
  assert.equal(baseCurveKind(document, chained), 'circle', '链式偏移回溯到最内层 base')
})


/* ─────────────────── 三角网格（P176/M5b） ─────────────────── */

/** 单位立方体：8 顶点 12 三角，朝向一致（离散体积 = 1）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  3, 7, 6, 3, 6, 2,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
]
const CUBE_NORMALS = Array.from({ length: 24 }, (_, index) => (index % 3 === 2 ? 1 : 0))

function cubeEncoded(offset = 0) {
  const positions = Float32Array.from(CUBE_POSITIONS, (value) => value + (value === 0 ? 0 : 0))
  if (offset !== 0) {
    for (let index = 0; index < positions.length; index += 3) positions[index] += offset
  }
  return encodeMeshGeometry(positions, Uint32Array.from(CUBE_INDICES))
}

function makeMeshDef(id = 'ms-1', offset = 0) {
  const encoded = cubeEncoded(offset)
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    ...encoded,
    style: { name: '立方体网格' },
  }
}

function makeMeshDocument(objects, layers) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: layers ?? [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: objects.length, layer: 1 },
    objects,
  }
}

test('base64 编解码：标准字母表、缺 padding、非法字符不抛异常', () => {
  const bytes = Uint8Array.from([0, 255, 1, 2, 3])
  const encoded = encodeBase64Bytes(bytes)
  assert.equal(encoded, 'AP8BAgM=')
  assert.deepEqual([...decodeBase64Bytes(encoded)], [...bytes])
  // 缺 padding 的短写与服务端解码器同口径（aGk → h i）。
  assert.deepEqual([...decodeBase64Bytes('aGk')], [104, 105])
  assert.equal(decodeBase64Bytes('!!!!'), undefined)
  assert.equal(decodeBase64Bytes('A'), undefined, '长度模 4 余 1 不可能由字节序列编码出')
  assert.equal(decodeBase64Bytes(42), undefined)
})

test('网格解码：小端 Float32/Uint32、normals 可选、坏 base64 返回 null', () => {
  const encoded = encodeMeshGeometry(
    Float32Array.from(CUBE_POSITIONS),
    Uint32Array.from(CUBE_INDICES),
    Float32Array.from(CUBE_NORMALS),
  )
  assert.equal(encoded.vertexCount, 8)
  assert.equal(encoded.triangleCount, 12)
  const decoded = decodeMeshGeometry({
    kind: 'mesh',
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
    normalsBase64: encoded.normalsBase64,
  })
  assert.deepEqual([...decoded.positions.slice(0, 3)], [0, 0, 0])
  assert.deepEqual([...decoded.positions.slice(3, 6)], [1, 0, 0])
  assert.equal(decoded.indices[0], 0)
  assert.equal(decoded.indices[2], 1)
  assert.equal(decoded.normals.length, 24)
  // 1.0 的 Float32 小端字节是 00 00 80 3f → 'AACAPw=='。
  const littleEndian = decodeMeshGeometry({
    positionsBase64: 'AACAPw==',
    indicesBase64: 'AAAAAA==',
  })
  assert.equal(littleEndian.positions[0], 1)
  assert.equal(
    decodeMeshGeometry({ positionsBase64: '***', indicesBase64: 'AAAAAA==' }),
    null,
  )
  assert.equal(
    encodeMeshGeometry(Float32Array.from([0, 0]), Uint32Array.from([0])),
    null,
    '长度不是 3 的倍数不静默截断',
  )
  assert.equal(
    encodeMeshGeometry(Float32Array.from([0, 0, 0]), Uint32Array.from([0])),
    null,
    '索引不是 3 的倍数不静默截断',
  )
})

test('网格几何：包围盒/体积（单位立方体 = 1）/签名随几何变化', () => {
  const def = makeMeshDef()
  const bounds = meshBoundsOf(def)
  assert.deepEqual(bounds.min, [0, 0, 0])
  assert.deepEqual(bounds.max, [1, 1, 1])
  assert.ok(Math.abs(meshVolumeOf(def) - 1) < 1e-6)
  const stats = meshStatsOf(def)
  assert.equal(stats.vertexCount, 8)
  assert.equal(stats.triangleCount, 12)
  assert.ok(Math.abs(stats.volume - 1) < 1e-6)
  const signature = meshDefinitionSignature(def)
  assert.equal(typeof signature, 'string')
  // 改 id/style 不影响缓存键；改几何必须变。
  assert.equal(meshDefinitionSignature({ ...def, id: 'ms-2', style: { color: '#ff0000' } }), signature)
  assert.notEqual(meshDefinitionSignature(makeMeshDef('ms-1', 0.5)), signature)
  assert.equal(formatVolume(1), '1.000 m³')
  assert.equal(isMeshObject(def), true)
  assert.equal(isMeshObject({ kind: 'point' }), false)
})

test('网格绘制/拾取：buildDrawData 输出几何，优先级低于面，隐藏不画', () => {
  const mesh = makeMeshDef()
  const document = makeMeshDocument([mesh])
  const data = buildDrawData(document)
  assert.equal(data.meshes.length, 1)
  assert.equal(data.meshes[0].kind, 'mesh')
  assert.equal(data.meshes[0].positions.length, 24)
  assert.equal(data.meshes[0].indices.length, 36)
  assert.equal(data.meshes[0].triangleCount, 12)
  assert.equal(GEO_PICK_PRIORITY.mesh, 3)
  assert.equal(
    pickByPriority([
      { id: 'ms-1', kind: 'mesh', distance: 0 },
      { id: 'sf-1', kind: 'planar-surface', distance: 5 },
    ]).id,
    'sf-1',
    '面(2) 压网格(3)',
  )
  assert.equal(
    pickByPriority([{ id: 'ms-1', kind: 'mesh', distance: 0 }]).kind,
    'mesh',
  )
  // 屏幕拾取：正交投影下 (0.5,0.5) 落在立方体投影内 → 命中网格。
  // 世界 (0.5,0.5) 经 ORTHO 0.1 缩放 → 屏幕 (105,45)。
  const pointer = { x: 105, y: 45 }
  assert.equal(pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, pointer)?.id, 'ms-1')

  // 隐藏层：不画、不拾取、不参与可见包围盒。
  const hidden = makeMeshDocument([makeMeshDef()], [
    { id: 'ly-1', name: '隐藏层', visible: false, locked: false, order: 0 },
  ])
  assert.equal(buildDrawData(hidden).meshes.length, 1, '数据仍列出，visible=false')
  assert.equal(buildDrawData(hidden).meshes[0].visible, false)
  assert.equal(pickInScreenSpace(hidden, ORTHO, WIDTH, HEIGHT, pointer), null)
  assert.equal(collectBounds(hidden), null)
})

test('网格属性摘要：顶点/三角/体积/包围盒 + 内核 measure 覆盖', () => {
  const document = makeMeshDocument([makeMeshDef()])
  const summary = describeObject(document, 'ms-1')
  assert.equal(summary.kindLabel, '网格')
  assert.equal(summary.vertexCount, 8)
  assert.equal(summary.triangleCount, 12)
  assert.ok(Math.abs(summary.volume - 1) < 1e-6)
  assert.deepEqual(summary.meshBounds.min, [0, 0, 0])
  assert.deepEqual(objectCenter(document, 'ms-1'), [0.5, 0.5, 0.5])
  assert.equal(groupObjects(document).meshes.length, 1)
  assert.ok(GEO_GROUPS.some((group) => group.key === 'meshes'))
  assert.equal(collectBounds(document).max[0], 1)

  const withKernel = describeObject(document, 'ms-1', {
    mesh: {
      objectId: 'ms-1',
      meshId: 'mesh-7',
      loading: false,
      error: null,
      measure: {
        volume: 1.25,
        area: 7.5,
        triangleCount: 12,
        manifold: false,
        bounds: { min: [0, 0, 0], max: [2, 1, 1] },
      },
    },
  })
  assert.equal(withKernel.volume, 1.25)
  assert.equal(withKernel.volumeSource, 'kernel')
  assert.equal(withKernel.kernelArea, 7.5)
  assert.equal(withKernel.manifold, false)
  assert.equal(withKernel.meshId, 'mesh-7')
  assert.equal(withKernel.meshStatus, 'ready')
  assert.deepEqual(withKernel.kernelBounds.max, [2, 1, 1])
  const errorSummary = describeObject(document, 'ms-1', {
    mesh: { objectId: 'ms-1', meshId: null, loading: false, error: '内核炸了', measure: null },
  })
  assert.equal(errorSummary.meshStatus, 'error')
  assert.equal(errorSummary.meshError, '内核炸了')
})

test('objectOutline：点/曲线/面/网格的折线轮廓（框选与捕捉共用）', () => {
  const document = makeDocument()
  const pointOutline = objectOutline(document, document.objects[0])
  assert.deepEqual(pointOutline, { points: [[0, 0, 0]], closed: false })
  const lineOutline = objectOutline(document, document.objects[5])
  assert.deepEqual(lineOutline.points, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  assert.equal(lineOutline.closed, false)
  const surfaceOutline = objectOutline(document, document.objects[7])
  assert.equal(surfaceOutline.closed, true)
  assert.equal(surfaceOutline.points.length, 4)
  assert.deepEqual(surfaceOutline.points[2], [4, 4, 0])
  // 坏引用返回 null（框选/捕捉跳过这个对象，不抛异常）。
  const broken = {
    ...document,
    objects: normalizeLegacyObjects([{ kind: 'line', id: 'cv-9', start: 'pt-1', end: 'pt-404' }]),
  }
  assert.equal(objectOutline(broken, broken.objects[0]), null)
  assert.equal(objectOutline(document, null), null)
})

test('selectionSummary：按分组顺序统计类型，缺失 id 跳过', () => {
  const document = makeDocument()
  assert.deepEqual(selectionSummary(document, []), { count: 0, parts: [], text: '' })
  const summary = selectionSummary(document, ['pt-1', 'cv-1', 'cv-2', 'pt-2', 'pt-1', 'pt-99'])
  assert.equal(summary.count, 4, '重复与缺失 id 不计入数量')
  assert.deepEqual(
    summary.parts.map((part) => [part.kind, part.count]),
    [
      ['point', 2],
      ['nurbs-curve', 2],
    ],
  )
  // 同一批选择总是“点在前、曲线在后”，不随点选顺序变化。
  assert.equal(summary.text, '2 点 · 2 NURBS 曲线')
  // 坏输入不抛异常。
  assert.equal(selectionSummary(null, ['pt-1']).count, 0)
  assert.equal(selectionSummary(document, null).count, 0)
})

test('v3 曲线自带坐标：绘制/采样/包围盒/长度直接读坐标，不依赖点对象', () => {
  const document = {
    format: 'bio-arch',
    version: 3,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 4, surface: 0, mesh: 0, layer: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [3, 4, 0] },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [3, 4, 0],
          [3, 4, 3],
        ],
        closed: false,
      },
      {
        kind: 'circle',
        id: 'cv-3',
        layerId: 'ly-1',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
      },
      {
        kind: 'arc',
        id: 'cv-4',
        layerId: 'ly-1',
        start: [1, 0, 0],
        through: [0, 1, 0],
        end: [-1, 0, 0],
      },
    ]),
  }
  assert.equal(isArchDocument(document), true)
  assert.equal(collectBounds(document).max[2], 3)
  const line = findObject(document, 'cv-1')
  assert.deepEqual(objectOutline(document, line).points, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  closeTo(curveLengthObject(document, line), 5)
  const circle = findObject(document, 'cv-3')
  closeTo(curveLengthObject(document, circle), 4 * Math.PI)
  const arc = findObject(document, 'cv-4')
  closeTo(curveLengthObject(document, arc), Math.PI)
  // 坏坐标只让这一个对象画不出来，不抛异常。
  const broken = { kind: 'line', id: 'cv-9', layerId: 'ly-1', start: [0, 0], end: [1, 0, 0] }
  assert.equal(curveLengthObject(document, broken), undefined)
})

test('v4 曲面：曲线引用解析、绘制数据、signature 随曲线变化、修剪/缝合来源链', () => {
  const document = {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 5, surface: 5, mesh: 0, annotation: 0, layer: 1 },
    objects: normalizeLegacyObjects([
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [[0, 0, 2], [4, 0, 2], [4, 2, 2], [0, 2, 2]],
        closed: true,
      },
      {
        kind: 'polyline',
        id: 'cv-3',
        layerId: 'ly-1',
        points: [[3, 0, 0], [3, 0, 1], [3, 0, 2]],
        closed: false,
      },
      {
        kind: 'polyline',
        id: 'cv-4',
        layerId: 'ly-1',
        points: [[1, 0.5, 0], [3, 0.5, 0], [3, 1.5, 0], [1, 1.5, 0]],
        closed: true,
      },
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 2] },
      {
        kind: 'loft-surface',
        id: 'sf-2',
        layerId: 'ly-1',
        sections: ['cv-1', 'cv-2'],
        options: { cap: false },
      },
      {
        kind: 'trimmed-surface',
        id: 'sf-3',
        layerId: 'ly-1',
        source: 'sf-1',
        cutters: ['cv-4'],
        keep: 'inside',
      },
      { kind: 'joined-surface', id: 'sf-4', layerId: 'ly-1', sources: ['sf-1', 'sf-2'] },
      { kind: 'planar-surface', id: 'sf-5', layerId: 'ly-1', boundaries: ['cv-1'] },
    ]),
  }
  assert.equal(isArchDocument(document), true)

  const draw = buildDrawData(document)
  const byId = new Map(draw.surfaces.map((surface) => [surface.id, surface]))
  // 平面面 v4：外边界多边形 → 4 角 + 2 三角形 + Newell 面积 8。
  assert.deepEqual(byId.get('sf-5').corners, [
    [0, 0, 0],
    [4, 0, 0],
    [4, 2, 0],
    [0, 2, 0],
  ])
  assert.equal(byId.get('sf-5').triangles.length, 2)
  assert.equal(byId.get('sf-5').area, 8)
  // 生成曲面：轮廓点数来自曲线；修剪面按 cutter 计数、缝合面按来源计数。
  assert.equal(byId.get('sf-1').profileCount, 4)
  assert.equal(byId.get('sf-2').profileCount, 8)
  assert.equal(byId.get('sf-3').profileCount, 4)
  assert.equal(byId.get('sf-4').profileCount, 2)

  const extrudeGeometry = surfaceGeometryOf(document, findObject(document, 'sf-1'))
  assert.deepEqual(extrudeGeometry, {
    kind: 'extrude-surface',
    profile: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 2, 0],
      [0, 2, 0],
    ],
    vector: [0, 0, 2],
  })
  const trimmedGeometry = surfaceGeometryOf(document, findObject(document, 'sf-3'))
  assert.equal(trimmedGeometry.kind, 'trimmed-surface')
  assert.equal(trimmedGeometry.keep, 'inside')
  assert.equal(trimmedGeometry.cutters.length, 1)

  // 改曲线坐标 → 定义签名变化（曲面会话据此重建内核面）。
  const before = surfaceDefinitionSignature(document, findObject(document, 'sf-1'))
  const changed = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-1'
        ? {
            ...object,
            controlPoints: [[0, 0, 1], [4, 0, 1], [4, 2, 1], [0, 2, 1]],
            primitive: {
              ...object.primitive,
              vertices: [[0, 0, 1], [4, 0, 1], [4, 2, 1], [0, 2, 1]],
            },
          }
        : object,
    ),
  }
  const after = surfaceDefinitionSignature(changed, findObject(changed, 'sf-1'))
  assert.notEqual(after, before)

  // 对象中心/轮廓：平面面用边界多边形，不依赖 v3 的 origin/u/v。
  const planar = findObject(document, 'sf-5')
  assert.deepEqual(objectCenter(document, 'sf-5'), [2, 1, 0])
  assert.deepEqual(objectOutline(document, planar).points.length, 4)
  // 属性摘要：profileCount 走曲线解析；没有内核 info 时不伪造面积。
  const summary = describeObject(document, 'sf-1')
  assert.equal(summary.profileCount, 4)
  assert.equal(summary.area, undefined)
  assert.deepEqual(summary.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
  assert.equal(describeObject(document, 'sf-3').profileCount, 4)
})

test('网格统计（P240）：边/边界边/非流形边/表面积进入面板摘要', () => {
  const unitCube = meshStatsOf(makeMeshDef())
  assert.equal(unitCube.edgeCount, 18)
  assert.equal(unitCube.boundaryEdgeCount, 0)
  assert.equal(unitCube.nonManifoldEdgeCount, 0)
  assert.ok(Math.abs(unitCube.area - 6) < 1e-6, '单位立方体表面积 6 m²')

  // 开口四边形：5 条边、4 条边界边；面积 = 单位正方形 1 m²。
  const quad = {
    kind: 'mesh',
    id: 'ms-2',
    layerId: 'ly-1',
    ...encodeMeshGeometry(
      Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      Uint32Array.from([0, 1, 2, 0, 2, 3]),
    ),
  }
  const quadStats = meshStatsOf(quad)
  assert.equal(quadStats.edgeCount, 5)
  assert.equal(quadStats.boundaryEdgeCount, 4)
  assert.equal(quadStats.nonManifoldEdgeCount, 0)
  assert.ok(Math.abs(quadStats.area - 1) < 1e-6)

  const summary = describeObject(makeMeshDocument([makeMeshDef()]), 'ms-1')
  assert.equal(summary.edgeCount, 18)
  assert.equal(summary.boundaryEdgeCount, 0)
  assert.equal(summary.nonManifoldEdgeCount, 0)
  assert.ok(Math.abs(summary.meshArea - 6) < 1e-6)
  assert.equal(summary.kindLabel, '网格')
})

test('多重曲面（P259）：文档自带网格直接绘制、包围盒/中心/属性不依赖内核', () => {
  const mesh = encodeMeshGeometry(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
    Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  )
  assert.ok(mesh !== null)
  const document = {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: normalizeLegacyObjects([
      {
        kind: 'polysurface',
        id: 'sf-1',
        layerId: 'ly-1',
        sources: [],
        brep: { codec: 'occt-brep@1', dataBase64: encodeBase64Bytes(new TextEncoder().encode('ISO-10303-21;')) },
        topology: {
          solid: false,
          faces: [{ area: 8 }],
          edges: [
            { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] },
            { points: [[4, 0, 0], [4, 2, 0]], faceIndices: [0] },
          ],
        },
        mesh: { ...mesh, normalsBase64: mesh.normalsBase64 },
        area: 8,
        bounds: { min: [0, 0, 0], max: [4, 2, 0] },
        valid: true,
        style: { name: '屋面' },
      },
    ]),
  }
  const data = buildDrawData(document)
  assert.equal(data.meshes.length, 0, '多重曲面不走 mesh 分支')
  const surface = data.surfaces.find((entry) => entry.id === 'sf-1')
  assert.ok(surface !== undefined)
  assert.equal(surface.kind, 'polysurface')
  assert.equal(surface.faceCount, 1)
  assert.equal(surface.area, 8)
  assert.deepEqual(surface.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
  assert.equal(surface.positions.length, 12)
  assert.equal(surface.indices.length, 6)
  assert.equal(surface.normals.length, 12)
  assert.equal(surface.edges.length, 2)
  assert.deepEqual(surface.edges[0].points, [0, 0, 0, 4, 0, 0])

  assert.deepEqual(collectBounds(document), { min: [0, 0, 0], max: [4, 2, 0] })
  assert.deepEqual(objectCenter(document, 'sf-1'), [2, 1, 0])
  assert.equal(objectOutline(document, findObject(document, 'sf-1')).points.length, 8)

  const summary = describeObject(document, 'sf-1')
  assert.equal(summary.kindLabel, '多重曲面')
  assert.equal(summary.area, 8)
  assert.equal(summary.faceCount, 1)
  assert.equal(summary.edgeCount, 2)
  assert.equal(summary.vertexCount, 4)
  assert.equal(summary.triangleCount, 2)
  assert.equal(summary.valid, true)
  assert.equal(summary.solid, false)
  assert.equal(summary.polySurface, true)
  assert.deepEqual(summary.bounds, { min: [0, 0, 0], max: [4, 2, 0] })

  const kernelGeometry = surfaceGeometryOf(document, findObject(document, 'sf-1'))
  assert.equal(kernelGeometry.kind, 'polysurface')
  assert.deepEqual(kernelGeometry.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
})

/* ── 中性 B-Rep（M1-B2）：bbox 线框占位 / 有 mesh 正常显示 / 属性 ── */

function makeBrepDocument(withMesh = false) {
  const corners = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ]
  const curves = corners.map((start, index) => ({
    kind: 'line',
    start,
    end: corners[(index + 1) % corners.length],
  }))
  const trims = corners.map((start, index) => ({
    curve3d: index,
    reversed: false,
    tolerance: 1e-6,
    start,
    end: corners[(index + 1) % corners.length],
  }))
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [
      {
        kind: 'brep',
        id: 'sf-1',
        layerId: 'ly-1',
        brep: {
          surfaces: [{ kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }],
          curves,
          trims,
          loops: [{ kind: 'outer', trims: [0, 1, 2, 3] }],
          faces: [{ surface: 0, loops: [0], reversed: false }],
          edges: [],
          vertices: [],
          shells: [],
          tolerance: 1e-6,
          flags: { solid: false, closed: false, topologyComplete: false },
        },
        bounds: { min: [0, 0, 0], max: [1, 1, 0] },
        topologyComplete: false,
        ...(withMesh
          ? { mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } }
          : {}),
        style: { name: 'BRep 占位' },
      },
    ],
  }
}

test('中性 B-Rep：无 mesh 时进 breps 桶（bbox 线框），有 mesh 时按网格显示', () => {
  const wireframe = buildDrawData(makeBrepDocument(false))
  assert.equal(wireframe.breps.length, 1)
  assert.equal(wireframe.meshes.length, 0)
  const brep = wireframe.breps[0]
  assert.deepEqual(brep.bounds, { min: [0, 0, 0], max: [1, 1, 0] })
  assert.equal(brep.edges.length, 24, '12 条 bbox 边 = 24 个端点')
  assert.equal(brep.topologyComplete, false)

  const meshed = buildDrawData(makeBrepDocument(true))
  assert.equal(meshed.breps.length, 0)
  assert.equal(meshed.meshes.length, 1)
  assert.equal(meshed.meshes[0].kind, 'brep')
  assert.equal(meshed.meshes[0].indices.length, 3)
})

test('中性 B-Rep：包围盒/中心/轮廓/属性摘要', () => {
  const document = makeBrepDocument(false)
  assert.deepEqual(collectBounds(document), { min: [0, 0, 0], max: [1, 1, 0] })
  assert.deepEqual(objectCenter(document, 'sf-1'), [0.5, 0.5, 0])
  const outline = objectOutline(document, document.objects[0])
  assert.equal(outline.points.length, 8)
  const summary = describeObject(document, 'sf-1')
  assert.equal(summary.kind, 'brep')
  assert.equal(summary.kindLabel, '中性 B-Rep')
  assert.equal(summary.faceCount, 1)
  assert.equal(summary.trimCount, 4)
  assert.equal(summary.curveCount, 4)
  assert.equal(summary.topologyComplete, false)
  assert.equal(summary.brepDisplay, 'bbox-wireframe')
  assert.equal(summary.meshLoaded, false)
})

test('中性 B-Rep（M2-B）：显示三角化缓存到达后从 bbox 占位切到网格', () => {
  const document = makeBrepDocument(false)
  const cached = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    triangleCount: 1,
  }
  // 缓存在文档里没有 mesh 字段：仍应画真实网格（显示缓存，不是文档真值）。
  const data = buildDrawData(document, { brepMesh: new Map([['sf-1', cached]]) })
  assert.equal(data.breps.length, 0)
  assert.equal(data.meshes.length, 1)
  const mesh = data.meshes[0]
  assert.equal(mesh.kind, 'brep')
  assert.equal(mesh.triangleCount, 1)
  assert.equal(mesh.vertexCount, 3)
  assert.equal(mesh.indices.length, 3)
  assert.equal(mesh.normals.length, 9)
  // 几何没变时文档仍没有 mesh（不写回）。
  assert.equal(document.objects[0].mesh, undefined)

  // resolver 函数（能校验指纹）同样可用；坏网格回退 bbox 占位。
  const resolved = buildDrawData(document, { brepMesh: () => cached })
  assert.equal(resolved.meshes.length, 1)
  const broken = buildDrawData(document, {
    brepMesh: () => ({ positions: [0, 0, 0], indices: [0, 1, 2] }),
  })
  assert.equal(broken.meshes.length, 0)
  assert.equal(broken.breps.length, 1)
})

test('中性 B-Rep（M2-B）：属性摘要显示排队/三角化中/三角形数/失败原因', () => {
  const document = makeBrepDocument(false)
  const queued = describeObject(document, 'sf-1', { brep: { status: 'queued' } })
  assert.equal(queued.brepTessellationStatus, 'queued')
  assert.equal(queued.brepDisplay, 'tessellating')

  const running = describeObject(document, 'sf-1', { brep: { status: 'running' } })
  assert.equal(running.brepDisplay, 'tessellating')

  const done = describeObject(document, 'sf-1', {
    brep: { status: 'done', triangleCount: 1234, vertexCount: 620 },
  })
  assert.equal(done.brepDisplay, 'mesh')
  assert.equal(done.meshLoaded, true)
  assert.equal(done.triangleCount, 1234)
  assert.equal(done.meshVertexCount, 620)

  const failed = describeObject(document, 'sf-1', {
    brep: {
      status: 'error',
      error: { code: 'geo-geom-tessellate-failed', message: '几何校验失败' },
    },
  })
  assert.equal(failed.brepDisplay, 'bbox-wireframe')
  assert.equal(failed.meshLoaded, false)
  assert.equal(failed.brepTessellationError, '几何校验失败')
  assert.equal(failed.brepTessellationErrorCode, 'geo-geom-tessellate-failed')
})

test('中性 B-Rep：屏幕空间拾取命中 bbox 线框', () => {
  const document = makeBrepDocument(false)
  const hit = pickInScreenSpace(document, ORTHO, WIDTH, HEIGHT, { x: 100, y: 50 })
  assert.notEqual(hit, null)
  assert.equal(hit.id, 'sf-1')
  assert.equal(hit.kind, 'brep')
})

test('ADR-0069 M4 多边形网格属性统计与描述摘要：区分四边/n-gon/三角面及折痕法向', () => {
  const quadStrip = {
    kind: 'mesh',
    id: 'ms-poly-stats',
    layerId: 'ly-1',
    ...encodeMeshGeometry(
      Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0]),
      Uint32Array.from([0, 1, 2, 0, 2, 3, 1, 4, 2]),
    ),
    poly: encodeMeshPolyGeometry(
      Uint32Array.from([0, 4, 7]),
      Uint32Array.from([0, 1, 2, 3, 1, 4, 2]),
      Uint32Array.from([0, 1, 2, 0, 2, 3, 1, 4, 2]),
      Float32Array.from(new Array(21).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0))),
    ),
  }
  const stats = meshStatsOf(quadStrip)
  assert.ok(stats.poly !== undefined)
  assert.equal(stats.poly.faceCount, 2)
  assert.equal(stats.poly.quadCount, 1)
  assert.equal(stats.poly.triangleFaceCount, 1)
  assert.equal(stats.poly.nGonCount, 0)
  assert.equal(stats.poly.polyEdgeCount, 6)
  assert.equal(stats.poly.hasCornerNormals, true)
  assert.equal(typeof stats.poly.triCacheHash, 'string')

  const summary = describeObject(makeMeshDocument([quadStrip]), 'ms-poly-stats')
  assert.deepEqual(summary.poly, stats.poly)
  // 纯三角旧文档不伪造 poly 字段
  const triSummary = describeObject(makeMeshDocument([makeMeshDef()]), 'ms-1')
  assert.equal(triSummary.poly, undefined)
})
