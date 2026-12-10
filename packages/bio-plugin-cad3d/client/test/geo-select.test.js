/**
 * 框选测试（M7）：窗口选择（完全包含）vs 交叉选择（相交），可见/锁定过滤。
 *
 * 用正交投影让屏幕坐标可以手算：世界 (x,y) → 屏幕 (100 + 10x, 50 - 10y)。
 */

import assert from 'node:assert/strict'
import { normalizeLegacyObjects } from './curve-fixtures.js'
import { test } from 'node:test'

import {
  firstExistingId,
  invertSelection,
  rectFromDrag,
  selectableObjectIds,
  selectInRect,
  selectInRectIndexed,
  selectMeshSubObjectsInRect,
  selectPolySurfaceSubObjectsInRect,
} from '../geo-select.js'
import { effectiveGeoStyle, encodeMeshGeometry, objectOutline } from '../geo-model.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }
const ORTHO = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1]
const WIDTH = 200
const HEIGHT = 100

function makeDocument(objects, layer = LAYER) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [layer],
    currentLayerId: 'ly-1',
    counters: { point: 10, curve: 10, surface: 10, mesh: 0, layer: 1 },
    objects: normalizeLegacyObjects(objects),
  }
}

function point(id, position, style) {
  return {
    kind: 'point',
    id,
    layerId: 'ly-1',
    point: position,
    ...(style === undefined ? {} : { style }),
  }
}

/**
 * 夹具：pt-1 (0,0) → 屏幕 (100,50)；pt-2 (3,0) → (130,50)；
 * 圆 cv-2 圆心 pt-3 (0,4) → (100,10)、半径 1（屏幕 x 90~110，y 20~40）。
 */
function fixture() {
  return makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [3, 0, 0]),
    point('pt-3', [0, 4, 0]),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    {
      kind: 'circle',
      id: 'cv-2',
      layerId: 'ly-1',
      center: 'pt-3',
      normal: [0, 0, 1],
      radius: 1,
    },
  ])
}

test('rectFromDrag：左→右窗口、右→左交叉、竖直拖拽按窗口、非法 null', () => {
  const window = rectFromDrag({ x: 10, y: 20 }, { x: 30, y: 40 })
  assert.equal(window.crossing, false)
  assert.deepEqual([window.left, window.top, window.right, window.bottom], [10, 20, 30, 40])
  const crossing = rectFromDrag({ x: 30, y: 40 }, { x: 10, y: 20 })
  assert.equal(crossing.crossing, true)
  assert.deepEqual([crossing.width, crossing.height], [20, 20])
  assert.equal(rectFromDrag({ x: 10, y: 20 }, { x: 10, y: 40 }).crossing, false)
  assert.equal(rectFromDrag(null, { x: 0, y: 0 }), null)
  assert.equal(rectFromDrag({ x: 0, y: 0 }, { x: Number.NaN, y: 0 }), null)
})

test('窗口选择：完全包含才选中（线与两个端点在内、圆不在）', () => {
  const document = fixture()
  const result = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 90, y: 45 },
    end: { x: 140, y: 55 },
  })
  assert.equal(result.mode, 'window')
  assert.deepEqual(result.ids, ['pt-1', 'pt-2', 'cv-1'])

  // 同一个矩形反方向拖 = 交叉选择；圆没碰到矩形，仍然不选。
  const crossing = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 140, y: 55 },
    end: { x: 90, y: 45 },
  })
  assert.equal(crossing.mode, 'crossing')
  assert.deepEqual(crossing.ids, ['pt-1', 'pt-2', 'cv-1'])
})

test('窗口 vs 交叉：擦边的线在交叉里选中、在窗口中不选中', () => {
  const document = fixture()
  // 矩形横跨线的中段（屏幕 x 110~120、y 45~55），线的端点都在矩形外。
  const window = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 110, y: 45 },
    end: { x: 120, y: 55 },
  })
  assert.deepEqual(window.ids, [], '窗口选择要求线完全在矩形内')
  const crossing = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 120, y: 55 },
    end: { x: 110, y: 45 },
  })
  assert.deepEqual(crossing.ids, ['cv-1'], '交叉选择选中被矩形穿过的线')
})

test('交叉选择：圆与矩形相交即选中；矩形在圆内部不选（只框住圆心点）', () => {
  const document = fixture()
  // 屏幕 x 80~112、y 0~41：穿过圆的上半部（圆 y 20~40），也框住 pt-3 (100,10)。
  const hit = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 112, y: 41 },
    end: { x: 80, y: 0 },
  })
  assert.equal(hit.mode, 'crossing')
  assert.ok(hit.ids.includes('cv-2'), JSON.stringify(hit.ids))
  assert.ok(hit.ids.includes('pt-3'))
  assert.ok(!hit.ids.includes('cv-1'), '线在 y=50，离矩形很远')

  // 只框住圆内部一小块：圆没被穿过，不选圆。
  const inside = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 98, y: 28 },
    end: { x: 102, y: 32 },
  })
  assert.ok(!inside.ids.includes('cv-2'), JSON.stringify(inside.ids))
})

test('隐藏/锁定对象不参与框选；相机后方对象跳过', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0], { visible: false }),
    point('pt-3', [2, 0, 0], { locked: true }),
  ])
  const result = selectInRect(document, ORTHO, WIDTH, HEIGHT, {
    start: { x: 0, y: 0 },
    end: { x: 200, y: 100 },
  })
  assert.deepEqual(result.ids, ['pt-1'])
  const behind = ORTHO.slice()
  behind[15] = -1
  assert.deepEqual(
    selectInRect(document, behind, WIDTH, HEIGHT, {
      start: { x: 0, y: 0 },
      end: { x: 200, y: 100 },
    }).ids,
    [],
  )
  // 坏输入不抛异常。
  assert.deepEqual(selectInRect(null, ORTHO, WIDTH, HEIGHT, {}).ids, [])
  assert.deepEqual(selectInRect(document, ORTHO, 0, HEIGHT, {}).ids, [])
})

test('selectableObjectIds / invertSelection / firstExistingId', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0], { visible: false }),
    point('pt-3', [2, 0, 0], { locked: true }),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-3' },
  ])
  assert.deepEqual(selectableObjectIds(document), ['pt-1', 'cv-1'])
  assert.deepEqual(invertSelection(document, ['pt-1']), ['cv-1'])
  assert.deepEqual(invertSelection(document, ['cv-1']), ['pt-1'])
  assert.deepEqual(invertSelection(document, []), ['pt-1', 'cv-1'])
  assert.deepEqual(invertSelection(null, []), [])
  assert.equal(firstExistingId(document, ['pt-9', 'pt-1']), 'pt-1')
  assert.equal(firstExistingId(document, []), null)
})

/* ───────── P240：网格子对象框选 ───────── */

const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function meshObject(id, style) {
  const encoded = encodeMeshGeometry(
    Float32Array.from(CUBE_POSITIONS),
    Uint32Array.from(CUBE_INDICES),
  )
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    ...encoded,
    ...(style === undefined ? {} : { style }),
  }
}

const FULL = { start: { x: 0, y: 0 }, end: { x: WIDTH, y: HEIGHT } }

test('网格子对象框选：顶点/边中心/面重心，各自的计数与选择形状', () => {
  const document = makeDocument([meshObject('ms-1')])
  const vertices = selectMeshSubObjectsInRect(
    document,
    ORTHO,
    WIDTH,
    HEIGHT,
    FULL,
    'vertex',
  )
  assert.equal(vertices.selections.length, 8)
  assert.deepEqual(vertices.objectIds, ['ms-1'])
  assert.equal(vertices.mode, 'window')
  assert.ok(
    vertices.selections.every(
      (selection) =>
        selection.kind === 'mesh-vertex' &&
        Number.isInteger(selection.vertexIndex) &&
        selection.objectId === 'ms-1',
    ),
  )

  // 边按**边中心**选：18 条唯一边全部落在全屏矩形内。
  const edges = selectMeshSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, FULL, 'edge')
  assert.equal(edges.selections.length, 18)
  assert.ok(
    edges.selections.every(
      (selection) =>
        selection.kind === 'mesh-edge' &&
        Number.isInteger(selection.edgeIndex) &&
        Number.isInteger(selection.vertexA) &&
        Number.isInteger(selection.vertexB),
    ),
  )

  // 面按三角形重心选：单位立方体 12 个三角。
  const faces = selectMeshSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, FULL, 'face')
  assert.equal(faces.selections.length, 12)
  assert.ok(faces.selections.every((selection) => selection.kind === 'mesh-face'))
  assert.deepEqual(
    faces.selections.map((selection) => selection.triangleIndex),
    Array.from({ length: 12 }, (_, index) => index),
  )

  // 部分矩形：只含 x=1 的顶点（屏幕上 x 105~110）。
  const rightHalf = selectMeshSubObjectsInRect(
    document,
    ORTHO,
    WIDTH,
    HEIGHT,
    { start: { x: 105, y: 0 }, end: { x: WIDTH, y: HEIGHT } },
    'vertex',
  )
  assert.equal(rightHalf.selections.length, 4)
  assert.ok(
    rightHalf.selections.every((selection) => {
      const position = CUBE_POSITIONS[selection.vertexIndex * 3]
      return position === 1
    }),
  )
})

test('网格子对象框选：隐藏/锁定网格跳过；坏参数返回空', () => {
  const hidden = selectMeshSubObjectsInRect(
    makeDocument([meshObject('ms-1', { visible: false })]),
    ORTHO,
    WIDTH,
    HEIGHT,
    FULL,
    'vertex',
  )
  assert.deepEqual(hidden.selections, [])
  assert.deepEqual(hidden.objectIds, [])

  const locked = selectMeshSubObjectsInRect(
    makeDocument([meshObject('ms-1', { locked: true })]),
    ORTHO,
    WIDTH,
    HEIGHT,
    FULL,
    'vertex',
  )
  assert.deepEqual(locked.selections, [])

  // 非网格对象不进入子对象框选。
  const withPoint = makeDocument([
    point('pt-1', [0, 0, 0]),
    meshObject('ms-1'),
  ])
  const result = selectMeshSubObjectsInRect(
    withPoint,
    ORTHO,
    WIDTH,
    HEIGHT,
    { start: { x: 99, y: 49 }, end: { x: 101, y: 51 } },
    'vertex',
  )
  assert.deepEqual(result.objectIds, ['ms-1'])
  // 正交投影下 z=0 与 z=1 的两个角点落在同一屏幕位置，都应被选中。
  assert.equal(result.selections.length, 2)

  // 非法 kind / 空文档 / 坏 drag 不抛异常。
  assert.deepEqual(
    selectMeshSubObjectsInRect(withPoint, ORTHO, WIDTH, HEIGHT, FULL, 'nope').selections,
    [],
  )
  assert.deepEqual(
    selectMeshSubObjectsInRect(null, ORTHO, WIDTH, HEIGHT, FULL, 'vertex').selections,
    [],
  )
  assert.deepEqual(
    selectMeshSubObjectsInRect(withPoint, ORTHO, WIDTH, HEIGHT, null, 'vertex').selections,
    [],
  )
})

test('多重曲面子对象框选（P261）：面重心 / 边折线中点，顶点明说不支持', () => {
  const encoded = encodeMeshGeometry(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
  )
  const object = {
    kind: 'polysurface',
    id: 'sf-1',
    layerId: 'ly-1',
    sources: [],
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: {
      solid: false,
      faces: [
        { area: 8, triangleCount: 1 },
        { area: 8, triangleCount: 1 },
      ],
      edges: [
        { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0, 1] },
        { points: [[0, 4, 0], [4, 4, 0]], faceIndices: [1] },
      ],
    },
    mesh: { ...encoded, triangleCount: 2, vertexCount: 4 },
    area: 16,
    bounds: { min: [0, 0, 0], max: [4, 4, 0] },
    valid: true,
  }
  const document = makeDocument([object])
  // 窗口选择：整幅屏幕 → 两个面 + 两条边。
  const faces = selectPolySurfaceSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, FULL, 'face')
  assert.deepEqual(faces.objectIds, ['sf-1'])
  assert.equal(faces.mode, 'window')
  assert.deepEqual(faces.selections, [
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 },
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 1 },
  ])
  const edges = selectPolySurfaceSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, FULL, 'edge')
  assert.deepEqual(edges.selections, [
    { objectId: 'sf-1', kind: 'poly-edge', edgeIndex: 0 },
    { objectId: 'sf-1', kind: 'poly-edge', edgeIndex: 1 },
  ])
  // 只框屏幕左上角 (x 0..110, y 0..40)：边 1（y=4 → 屏幕 y=10）折线穿过框，
  // 但中点在框外 → 只有交叉选择命中；窗口选择不命中。
  const tiny = { start: { x: 110, y: 0 }, end: { x: 0, y: 40 } } // 右→左 = 交叉
  const crossing = selectPolySurfaceSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, tiny, 'edge')
  assert.equal(crossing.mode, 'crossing')
  assert.deepEqual(crossing.selections, [{ objectId: 'sf-1', kind: 'poly-edge', edgeIndex: 1 }])
  const windowDrag = { start: { x: 0, y: 0 }, end: { x: 110, y: 40 } }
  assert.deepEqual(
    selectPolySurfaceSubObjectsInRect(document, ORTHO, WIDTH, HEIGHT, windowDrag, 'edge').selections,
    [],
  )
  // 顶点不在 P2 能力内：给原因、空选择，不抛。
  const vertices = selectPolySurfaceSubObjectsInRect(
    document,
    ORTHO,
    WIDTH,
    HEIGHT,
    FULL,
    'vertex',
  )
  assert.deepEqual(vertices.selections, [])
  assert.match(vertices.reason, /只支持面 \/ 边/)
})


/** 与视口 buildBoxIndex 同口径：按文档顺序，曲线用扁平坐标、其余用轮廓。 */
function boxIndexFor(document) {
  const entries = []
  for (const object of document.objects) {
    const style = effectiveGeoStyle(document, object)
    if (!style.visible) continue
    const outline = objectOutline(document, object)
    if (outline === null) continue
    entries.push({
      id: object.id,
      locked: style.locked === true,
      points: outline.points,
      closed: outline.closed === true,
    })
  }
  return entries
}

test('selectInRectIndexed：与 selectInRect 同一窗口/交叉语义（轮廓索引）', () => {
  const document = fixture()
  const entries = boxIndexFor(document)
  for (const drag of [
    { start: { x: 0, y: 0 }, end: { x: 200, y: 100 } }, // 窗口：全选
    { start: { x: 200, y: 100 }, end: { x: 0, y: 0 } }, // 交叉：全选
    { start: { x: 95, y: 25 }, end: { x: 115, y: 45 } }, // 窗口：圆
    { start: { x: 115, y: 45 }, end: { x: 95, y: 25 } }, // 交叉：圆
    { start: { x: 125, y: 45 }, end: { x: 130, y: 55 } }, // 空白
  ]) {
    const expected = selectInRect(document, ORTHO, WIDTH, HEIGHT, drag)
    const actual = selectInRectIndexed(entries, ORTHO, WIDTH, HEIGHT, drag)
    assert.deepEqual(actual.ids, expected.ids, JSON.stringify(drag))
    assert.equal(actual.mode, expected.mode)
  }
})

test('selectInRectIndexed：扁平合批坐标与连续轮廓同结果；锁定/隐藏跳过', () => {
  // 两条线：A 在屏幕内 (100,50)-(130,50)；B 完全在屏幕外；C 锁定。
  const entries = [
    { id: 'a', flat: [0, 0, 0, 3, 0, 0] },
    { id: 'b', flat: [20, 0, 0, 23, 0, 0] },
    { id: 'c', flat: [0, 1, 0, 3, 1, 0], locked: true },
  ]
  const windowDrag = { start: { x: 95, y: 45 }, end: { x: 135, y: 55 } }
  assert.deepEqual(
    selectInRectIndexed(entries, ORTHO, WIDTH, HEIGHT, windowDrag).ids,
    ['a'],
  )
  const crossingDrag = { start: { x: 135, y: 55 }, end: { x: 95, y: 45 } }
  assert.deepEqual(
    selectInRectIndexed(entries, ORTHO, WIDTH, HEIGHT, crossingDrag).ids,
    ['a'],
  )
  // 闭合折线补最后一条边：三角形底边只有闭合后才与底部小框相交。
  const closedTriangle = [
    { id: 'tri', points: [[0, 0, 0], [2, 0, 0], [1, 1, 0]], closed: true },
  ]
  const beneath = { start: { x: 125, y: 58 }, end: { x: 95, y: 55 } }
  assert.deepEqual(selectInRectIndexed(closedTriangle, ORTHO, WIDTH, HEIGHT, beneath).ids, [])
  assert.deepEqual(
    selectInRectIndexed(closedTriangle, ORTHO, WIDTH, HEIGHT, {
      start: { x: 125, y: 52 },
      end: { x: 95, y: 48 },
    }).ids,
    ['tri'],
  )
})

test('selectInRectIndexed：相机后方点整条跳过；提前命中也不能把跨界对象选进来', () => {
  // 让世界 x=10 及以后落在相机后方（w = 1 - 0.1x）：x=0,5 在前，x=15 在后。
  const perspective = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 1]
  perspective[3] = -0.1 // 列主序：clipW = -0.1x + 1
  const document = makeDocument([
    { kind: 'polyline', id: 'behind', points: [[0, 0, 0], [15, 0, 0]] },
    { kind: 'polyline', id: 'front', points: [[0, 0, 0], [5, 0, 0]] },
  ])
  const entries = boxIndexFor(document)
  const drag = { start: { x: 200, y: 100 }, end: { x: 0, y: 0 } }
  const expected = selectInRect(document, perspective, WIDTH, HEIGHT, drag)
  const actual = selectInRectIndexed(entries, perspective, WIDTH, HEIGHT, drag)
  assert.deepEqual(actual.ids, expected.ids)
  assert.deepEqual(actual.ids, ['front'])

  // 第一个点在框内、后面一个点在相机后：旧实现整条跳过；索引的提前退出
  // 也必须做同样的“剩余点 w<=0”检查（否则会把这条看起来命中的对象选进来）。
  const earlyExit = [
    { id: 'crossing', flat: [0, 0, 0, 30, 0, 0] },
  ]
  const earlyDrag = { start: { x: 120, y: 60 }, end: { x: 80, y: 40 } }
  assert.deepEqual(
    selectInRectIndexed(earlyExit, perspective, WIDTH, HEIGHT, earlyDrag).ids,
    [],
  )
})
