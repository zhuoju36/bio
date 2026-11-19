/**
 * 环形阵列：绕圆心生成副本。
 *
 * 约定与 AutoCAD 一致：整圆按份数等分（最后一份不叠回原处），
 * 非整圆按份数-1 等分（首末落在张角两端）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import { nearPoints } from './helpers.js'

function makePolarEditor() {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [{ kind: 'point', layer: '梁', points: [10, 0] }],
  })
  editor.select(editor.entities[0].id)
  return editor
}

test('环形阵列：整圆按份数等分，最后一份不叠回原处', () => {
  const editor = makePolarEditor()
  const ids = editor.arrayPolarSelected(0, 0, 4, 360)

  assert.equal(ids.length, 3, '4 个里除去原对象')
  const copies = editor.entities.filter((entity) => ids.includes(entity.id))
  const positions = copies.map((entity) => entity.points)
  const has = (point) => positions.some((candidate) => nearPoints(candidate, point, 1e-9))
  assert.ok(has([0, 10]), '90°')
  assert.ok(has([-10, 0]), '180°')
  assert.ok(has([0, -10]), '270°')
  assert.ok(editor.entities.some((entity) => nearPoints(entity.points, [10, 0])))
  assert.equal(editor.stack.size, 1, '一次命令')
})

test('环形阵列：非整圆按份数-1 等分，首末落在张角两端', () => {
  const editor = makePolarEditor()
  const ids = editor.arrayPolarSelected(0, 0, 3, 180)

  assert.equal(ids.length, 2)
  const copies = editor.entities.filter((entity) => ids.includes(entity.id))
  const positions = copies.map((entity) => entity.points)
  assert.ok(positions.some((point) => nearPoints(point, [0, 10], 1e-9)), '90°')
  assert.ok(positions.some((point) => nearPoints(point, [-10, 0], 1e-9)), '180°')
})

test('环形阵列：负张角按顺时针排', () => {
  const editor = makePolarEditor()
  const ids = editor.arrayPolarSelected(0, 0, 2, -90)
  assert.equal(ids.length, 1)
  const copy = editor.entities.find((entity) => ids.includes(entity.id))
  assert.ok(nearPoints(copy.points, [0, -10], 1e-9))
})

test('环形阵列：数量不足或张角为 0 时不产生副本、不压栈', () => {
  const editor = makePolarEditor()
  const before = editor.stack.size
  assert.deepEqual(editor.arrayPolarSelected(0, 0, 1, 360), [])
  assert.deepEqual(editor.arrayPolarSelected(0, 0, 4, 0), [])
  assert.equal(editor.stack.size, before)
  assert.equal(editor.entities.length, 1)
})

test('环形阵列：多图元一起绕同一圆心，撤销一次全回来', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'point', layer: '梁', points: [10, 0] },
      { kind: 'point', layer: '梁', points: [20, 0] },
    ],
  })
  editor.setSelection(editor.entities.map((entity) => entity.id))
  const ids = editor.arrayPolarSelected(0, 0, 3, 360)

  assert.equal(ids.length, 4, '2 个图元 × 2 份副本')
  assert.equal(editor.entities.length, 6)
  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('环形阵列：没有选中时不做任何事', () => {
  const editor = makePolarEditor()
  editor.clearSelection()
  assert.deepEqual(editor.arrayPolarSelected(0, 0, 4, 360), [])
})
