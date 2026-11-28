/**
 * 框选测试（M7）：窗口选择（完全包含）vs 交叉选择（相交），可见/锁定过滤。
 *
 * 用正交投影让屏幕坐标可以手算：世界 (x,y) → 屏幕 (100 + 10x, 50 - 10y)。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  firstExistingId,
  invertSelection,
  rectFromDrag,
  selectableObjectIds,
  selectInRect,
} from '../geo-select.js'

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
    objects,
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
