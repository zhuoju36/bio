/**
 * 几何纯函数层测试（Node，不加载 three / DOM）。
 *
 * 钉住四类**验收数字的来源**：
 *  - 文档 → 绘制数据：点位置、线端点、折线顶点、矩形面 4 角 + 2 三角形；
 *  - 长度/面积/包围盒：5 m 直线、3+4+5=12 m 折线、16 m² 矩形面；
 *  - 拾取优先级：点 > 线 > 面，同优先级看距离；
 *  - 屏幕投影与屏幕空间拾取：点叠在面上时选点、点在面上时选线/面。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GEO_KIND_LABELS,
  buildDrawData,
  collectBounds,
  describeObject,
  formatArea,
  formatLength,
  formatNumber,
  formatVec3,
  groupObjects,
  objectCenter,
  objectCount,
  pickByPriority,
  pickInScreenSpace,
  polylineLength,
  projectPointToScreen,
  surfaceArea,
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
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 4, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-4', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-5', point: [0, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'polyline', id: 'cv-2', points: ['pt-1', 'pt-4', 'pt-2', 'pt-5'], closed: false },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-3', v: 'pt-5' },
    ],
  }
}

/** 只包含一个矩形面的文档：用于验证"面本身的屏幕拾取"。 */
function makeSurfaceOnlyDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 0, surface: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 4, 0] },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ],
  }
}

const EMPTY_DOCUMENT = {
  format: 'bio-arch',
  version: 1,
  units: 'm',
  tolerance: 1e-6,
  counters: { point: 0, curve: 0, surface: 0 },
  objects: [],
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
  assert.deepEqual(data.surfaces, [])
  assert.equal(collectBounds(EMPTY_DOCUMENT), null)
  assert.equal(objectCount(EMPTY_DOCUMENT), 0)
  assert.deepEqual(groupObjects(EMPTY_DOCUMENT), { points: [], curves: [], surfaces: [] })
  // 非法输入不抛异常，按空文档处理。
  assert.deepEqual(buildDrawData(null), { points: [], lines: [], polylines: [], surfaces: [] })
  assert.equal(objectCount(undefined), 0)
})

test('绘制数据：点/线/折线/面的位置、长度、4 角与 2 三角形', () => {
  const document = makeDocument()
  const data = buildDrawData(document)

  assert.equal(data.points.length, 5)
  assert.deepEqual(data.points[0].position, [0, 0, 0])
  assert.equal(data.points[1].id, 'pt-2')
  assert.equal(objectCount(document), 8)

  assert.equal(data.lines.length, 1)
  assert.deepEqual(data.lines[0].start, [0, 0, 0])
  assert.deepEqual(data.lines[0].end, [3, 4, 0])
  assert.equal(data.lines[0].length, 5)

  assert.equal(data.polylines.length, 1)
  assert.deepEqual(
    data.polylines[0].vertices,
    [
      [0, 0, 0],
      [3, 0, 0],
      [3, 4, 0],
      [0, 4, 0],
    ],
  )
  assert.equal(data.polylines[0].length, 10)
  assert.equal(data.polylines[0].closed, false)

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
})
