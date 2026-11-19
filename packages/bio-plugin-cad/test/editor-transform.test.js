import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import {
  DRAWING,
  makeCornerEditor,
  makeEditor,
  makeTransformEditor,
  makeTrimEditor,
  near,
  nearPoints,
} from './helpers.js'

// ── 变换：复制 / 阵列 / 镜像 ───────────────────────────────────


test('复制：按位移生成副本，原对象保留，副本被选中', () => {
  const editor = makeTransformEditor()
  const original = editor.entities[0]
  editor.select(original.id)

  const ids = editor.copySelected(5, 5)
  assert.equal(ids.length, 1)
  assert.equal(editor.entities.length, 3)
  const copy = editor.entities.find((entity) => entity.id === ids[0])
  assert.ok(nearPoints(copy.points, [5, 5, 15, 5]))
  assert.ok(nearPoints(original.points, [0, 0, 10, 0]), '原对象不动')
  assert.deepEqual([...editor.selection], ids, '副本被选中，便于继续操作')
  assert.equal(editor.stack.size, 1)

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('复制：没有选中时不做任何事', () => {
  const editor = makeTransformEditor()
  const before = editor.stack.size
  assert.deepEqual(editor.copySelected(5, 5), [])
  assert.equal(editor.stack.size, before)
  assert.equal(editor.entities.length, 2)
})

test('阵列：行列间距生成副本，第一行第一列是原对象', () => {
  const editor = makeTransformEditor()
  const original = editor.entities[0]
  editor.select(original.id)

  const ids = editor.arraySelected(2, 3, 10, 20)
  assert.equal(ids.length, 5, '2×3 除去原对象 = 5 个副本')
  assert.equal(editor.entities.length, 7)

  const copies = editor.entities.filter((entity) => ids.includes(entity.id))
  // 精确断言各副本位置（第 1 行第 1 列是原对象，不重复生成）
  const positions = copies
    .map((entity) => [entity.points[0], entity.points[1]])
    .sort((left, right) => left[1] - right[1] || left[0] - right[0])
  assert.deepEqual(positions, [
    [10, 0],
    [20, 0],
    [0, 20],
    [10, 20],
    [20, 20],
  ])
  assert.equal(editor.stack.size, 1)
  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('阵列：行列都是 1 时不产生副本，也不压栈', () => {
  const editor = makeTransformEditor()
  editor.select(editor.entities[0].id)
  const before = editor.stack.size
  assert.deepEqual(editor.arraySelected(1, 1, 10, 10), [])
  assert.equal(editor.stack.size, before)
  assert.equal(editor.entities.length, 2)
})

test('镜像：以两点连线为轴生成副本，原对象保留', () => {
  const editor = makeTransformEditor()
  const original = editor.entities[0]
  editor.select(original.id)

  const ids = editor.mirrorSelected(0, -10, 0, 10)
  assert.equal(ids.length, 1)
  const mirrored = editor.entities.find((entity) => entity.id === ids[0])
  assert.ok(nearPoints(mirrored.points, [-0, 0, -10, 0]))
  assert.ok(nearPoints(original.points, [0, 0, 10, 0]))
  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('镜像：圆弧方向翻转，文字只镜像位置', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁', '标注'],
    entities: [
      { kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI / 2] },
      { kind: 'text', layer: '标注', points: [2, 3], text: 'B1' },
    ],
  })
  editor.setSelection(editor.entities.map((entity) => entity.id))

  const ids = editor.mirrorSelected(0, -10, 0, 10)
  assert.equal(ids.length, 2)

  const arc = editor.entities.find((entity) => entity.kind === 'arc' && ids.includes(entity.id))
  // y 轴镜像：圆弧起止角 φ=π/2 → 新 start = π - π/2 = π/2，new end = π - 0 = π
  assert.ok(near(arc.points[3], Math.PI / 2), '起点角 π/2')
  assert.ok(near(arc.points[4], Math.PI), '终点角 π')

  const text = editor.entities.find((entity) => entity.kind === 'text' && ids.includes(entity.id))
  assert.ok(nearPoints(text.points, [-2, 3]))
  assert.equal(text.text, 'B1', '文字内容不镜像')
})

test('镜像：退化轴（两点重合）不生成副本', () => {
  const editor = makeTransformEditor()
  editor.select(editor.entities[0].id)
  const before = editor.stack.size
  assert.deepEqual(editor.mirrorSelected(1, 1, 1, 1), [])
  assert.equal(editor.stack.size, before)
})
