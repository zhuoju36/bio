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

// ── 旋转 / 缩放 / 等分 ─────────────────────────────────────────

test('旋转：绕基点就地旋转，一次撤销回到原位', () => {
  const editor = makeTransformEditor()
  const line = editor.entities[0]
  editor.select(line.id)

  const rotated = editor.rotateSelected(0, 0, Math.PI / 2)
  assert.equal(rotated, 1)
  assert.ok(nearPoints(line.points, [0, 0, 0, 10], 1e-9))
  assert.equal(editor.stack.size, 1)
  assert.deepEqual([...editor.selection], [line.id], '旋转后仍然选中')

  assert.equal(editor.undo(), true)
  assert.ok(nearPoints(line.points, [0, 0, 10, 0]))
})

test('旋转：角度为 0 或没有选中时不压栈', () => {
  const editor = makeTransformEditor()
  const line = editor.entities[0]
  editor.select(line.id)
  const before = editor.stack.size
  assert.equal(editor.rotateSelected(0, 0, 0), 0)
  assert.equal(editor.stack.size, before)

  editor.clearSelection()
  assert.equal(editor.rotateSelected(0, 0, Math.PI), 0)
  assert.equal(editor.stack.size, before)
})

test('缩放：比例为正且不等于 1 才生效，撤销可还原', () => {
  const editor = makeTransformEditor()
  const line = editor.entities[0]
  editor.select(line.id)

  const before = editor.stack.size
  assert.equal(editor.scaleSelected(0, 0, 0), 0, '比例 0 非法')
  assert.equal(editor.scaleSelected(0, 0, -2), 0, '负比例是镜像的语义')
  assert.equal(editor.scaleSelected(0, 0, 1), 0, '比例为 1 无变化')
  assert.equal(editor.stack.size, before)

  assert.equal(editor.scaleSelected(0, 0, 2), 1)
  assert.ok(nearPoints(line.points, [0, 0, 20, 0]))
  assert.equal(editor.undo(), true)
  assert.ok(nearPoints(line.points, [0, 0, 10, 0]))
})

test('定数等分：放置分点、原图元不动、可撤销', () => {
  const editor = makeTransformEditor()
  const line = editor.entities[0]
  const ids = editor.divideEntity(line.id, 4)

  assert.equal(ids.length, 3)
  const points = editor.entities.filter((entity) => ids.includes(entity.id))
  assert.deepEqual(
    points.map((entity) => entity.points[0]),
    [2.5, 5, 7.5],
  )
  assert.ok(points.every((entity) => entity.kind === 'point'))
  assert.ok(points.every((entity) => entity.layer === line.layer))
  assert.ok(nearPoints(line.points, [0, 0, 10, 0]), '原线不动')

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('定数等分：圆给 N 个点，文字没有可等分长度', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['柱', '标注'],
    entities: [
      { kind: 'circle', layer: '柱', points: [0, 0, 10] },
      { kind: 'text', layer: '标注', points: [0, 0], text: 'X' },
    ],
  })
  const [circle, text] = editor.entities
  assert.equal(editor.divideEntity(circle.id, 4).length, 4)
  assert.deepEqual(editor.divideEntity(text.id, 3), [])
})

test('定距等分：从起点每隔一段放一个点', () => {
  const editor = makeTransformEditor()
  const line = editor.entities[0]
  const ids = editor.measureEntity(line.id, 3)

  assert.equal(ids.length, 3)
  const points = editor.entities.filter((entity) => ids.includes(entity.id))
  assert.deepEqual(
    points.map((entity) => entity.points[0]),
    [3, 6, 9],
  )
  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
})

test('批量替换：采用结果里的 id（场景会话分配），并防止撞号', () => {
  const editor = makeEditor()
  const target = editor.entities[0]
  const existing = editor.entities[1].id

  // 正常采用服务端 id
  editor.applyReplacements([
    { sourceId: target.id, pieces: [{ id: 1000000001, kind: 'line', layer: '梁', points: [0, 0, 1, 0] }] },
  ])
  assert.ok(editor.entities.some((entity) => entity.id === 1000000001))

  // 撞上已有 id 时退回本地分配，不覆盖别的图元
  const next = editor.entities.find((entity) => entity.id === 1000000001)
  const before = editor.entities.length
  editor.applyReplacements([
    { sourceId: next.id, pieces: [{ id: existing, kind: 'line', layer: '梁', points: [1, 0, 2, 0] }] },
  ])
  const created = editor.entities.find((entity) => entity.points.join() === '1,0,2,0')
  assert.ok(created)
  assert.notEqual(created.id, existing, '不能复用别的图元 id')
  assert.equal(editor.entities.length, before)
})
