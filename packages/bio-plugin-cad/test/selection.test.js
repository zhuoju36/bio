import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  entityCrossesRect,
  entityRect,
  entityWithinRect,
  rectContainsPoint,
  rectContainsRect,
  rectFromPoints,
  selectInRect,
  segmentIntersectsRect,
  selectionMode,
} from '../client/selection.js'

const line = (id, x1, y1, x2, y2) => ({ id, kind: 'line', layer: '0', points: [x1, y1, x2, y2] })
const circle = (id, cx, cy, r) => ({ id, kind: 'circle', layer: '0', points: [cx, cy, r] })

test('框选：左往右是窗口，右往左是交叉', () => {
  assert.equal(selectionMode(0, 10), 'window')
  assert.equal(selectionMode(10, 0), 'crossing')
  assert.equal(selectionMode(5, 5), 'window', '同 x 视为窗口')
})

test('框选：矩形归一化与包含判定', () => {
  const rect = rectFromPoints(10, 10, 0, 0)
  assert.deepEqual(rect, { minX: 0, minY: 0, maxX: 10, maxY: 10 })
  assert.ok(rectContainsPoint(rect, 5, 5))
  assert.ok(rectContainsPoint(rect, 0, 0), '边界算在内')
  assert.ok(!rectContainsPoint(rect, 11, 5))
  assert.ok(rectContainsRect(rect, { minX: 1, minY: 1, maxX: 9, maxY: 9 }))
  assert.ok(!rectContainsRect(rect, { minX: 1, minY: 1, maxX: 11, maxY: 9 }))
})

test('框选：线段与矩形求交（穿过、完全在内、完全在外）', () => {
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  assert.ok(segmentIntersectsRect(-5, 5, 15, 5, rect), '横向穿过')
  assert.ok(segmentIntersectsRect(-5, -5, 15, 15, rect), '斜向穿过')
  assert.ok(segmentIntersectsRect(2, 2, 8, 8, rect), '完全在内')
  assert.ok(segmentIntersectsRect(0, 0, 10, 10, rect), '端点恰好在对角')
  assert.ok(!segmentIntersectsRect(20, 20, 30, 30, rect), '完全在外')
  assert.ok(!segmentIntersectsRect(-5, 20, 15, 30, rect), '从上方掠过但不进入')
})

test('窗口选择：只有完全落在框内才选中', () => {
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  assert.ok(entityWithinRect(line(1, 2, 2, 8, 8), rect), '完全在内')
  assert.ok(!entityWithinRect(line(2, 2, 2, 12, 8), rect), '一端出界')
  assert.ok(!entityWithinRect(line(3, -5, 5, 15, 5), rect), '穿过但两端在外')
})

test('交叉选择：碰到或穿过都选中', () => {
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  assert.ok(entityCrossesRect(line(1, 2, 2, 8, 8), rect), '完全在内也算碰到')
  assert.ok(entityCrossesRect(line(2, 2, 2, 12, 8), rect), '一端出界')
  assert.ok(entityCrossesRect(line(3, -5, 5, 15, 5), rect), '穿过')
  assert.ok(!entityCrossesRect(line(4, 20, 20, 30, 30), rect), '完全在外')
})

test('交叉选择：包围盒相交但图形其实没碰到（包围盒不足）', () => {
  // 斜线从左下到右上，框在左上角——包围盒相交，但线段不经过框
  const lineEntity = line(1, 0, 0, 10, 10)
  const rect = { minX: 0, minY: 8, maxX: 2, maxY: 10 }
  const box = entityRect(lineEntity)
  assert.ok(box.maxX >= rect.minX && box.maxY >= rect.minY, '包围盒确实相交')
  assert.equal(entityCrossesRect(lineEntity, rect), false, '但线段没进入框，不应选中')
})

test('窗口/交叉对圆的不同结果', () => {
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  assert.ok(entityWithinRect(circle(1, 5, 5, 3), rect), '小圆完全在内')
  assert.ok(!entityWithinRect(circle(2, 5, 5, 8), rect), '大圆越界')

  assert.ok(entityCrossesRect(circle(3, 5, 5, 3), rect), '小圆在框内也算碰到')
  assert.ok(!entityCrossesRect(circle(4, 100, 100, 3), rect), '远处的圆不选')
})

test('交叉选择：判定的是图形几何，不是包围盒', () => {
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }

  // 大圆（圆心 5,5，半径 8）把整个框包在里面：圆周既不在框内也不穿过框，
  // 按 AutoCAD 的语义不选中。用包围盒判定就会误选——这正是逐段求交的理由。
  assert.equal(entityCrossesRect(circle(1, 5, 5, 8), rect), false, '包住框的圆不选')

  // 圆心在框外、圆周穿过框 → 选中
  assert.ok(entityCrossesRect(circle(2, 14, 5, 6), rect), '圆心在外但圆周穿过框')
})

test('窗口/交叉对多段线的结果', () => {
  const polyline = {
    id: 1,
    kind: 'polyline',
    layer: '0',
    points: [0, 0, 5, 0, 5, 5],
  }
  const bigRect = { minX: -1, minY: -1, maxX: 6, maxY: 6 }
  const smallRect = { minX: -1, minY: -1, maxX: 3, maxY: 3 }

  assert.ok(entityWithinRect(polyline, bigRect))
  assert.ok(!entityWithinRect(polyline, smallRect), '多段线越出小框')
  assert.ok(entityCrossesRect(polyline, smallRect), '但穿过了小框')
})

test('selectInRect：按模式返回 id', () => {
  const entities = [line(1, 2, 2, 8, 8), line(2, -5, 5, 15, 5), line(3, 20, 20, 30, 30)]
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }

  assert.deepEqual(selectInRect(entities, rect, 'window'), [1], '窗口只选完全在内的')
  assert.deepEqual(selectInRect(entities, rect, 'crossing'), [1, 2], '交叉还包含穿过的')
})

test('点图元：落在框内即选中', () => {
  const point = { id: 9, kind: 'point', layer: '0', points: [5, 5] }
  const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  assert.ok(entityWithinRect(point, rect))
  assert.ok(entityCrossesRect(point, rect))
  const outside = { minX: 20, minY: 20, maxX: 30, maxY: 30 }
  assert.ok(!entityCrossesRect(point, outside))
})

test('实体包围盒：圆按半径扩展', () => {
  const box = entityRect(circle(1, 10, 10, 3))
  assert.ok(Math.abs(box.minX - 7) < 1e-6)
  assert.ok(Math.abs(box.maxX - 13) < 1e-6)
  assert.ok(Math.abs(box.minY - 7) < 1e-6)
  assert.ok(Math.abs(box.maxY - 13) < 1e-6)
})
