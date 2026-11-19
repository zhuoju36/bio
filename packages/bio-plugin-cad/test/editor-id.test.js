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

// ── R2：替换后保留原 id（选择集不丢） ─────────────────────────

test('id 稳定：修剪后剩下的那段沿用原 id，选中集保留', () => {
  const editor = makeTrimEditor()
  const target = editor.entities[0]
  editor.select(target.id)
  editor.trim(target.id, 8, 0, editor.entities)

  assert.ok(editor.entities.some((entity) => entity.id === target.id), '原 id 仍在')
  assert.deepEqual([...editor.selection], [target.id], '选中不丢，可以接着变换')

  // 直接对选中做移动，不需要重新选
  const before = editor.entities.find((entity) => entity.id === target.id).points.join()
  editor.moveSelected(1, 1)
  const after = editor.entities.find((entity) => entity.id === target.id).points.join()
  assert.notEqual(before, after)
})

test('id 稳定：打断后第一段沿用原 id，其余新分配', () => {
  const editor = makeEditor()
  const target = editor.entities[0]
  editor.select(target.id)
  const result = editor.breakAt(target.id, 3, 0)
  assert.equal(result.pieces, 2)

  const pieces = editor.entities.filter(
    (entity) => entity.kind === 'line' && (entity.points.join() === '0,0,3,0' || entity.points.join() === '3,0,6,0'),
  )
  assert.equal(pieces.length, 2)
  const kept = pieces.find((entity) => entity.id === target.id)
  assert.ok(kept, '有一段沿用原 id')
  assert.ok(pieces.some((entity) => entity.id !== target.id), '另一段是新 id')
  assert.ok(editor.selection.has(target.id), '选中仍在')
})

test('id 稳定：圆角让两条线各自保留 id，弧是新 id', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  editor.setSelection([first.id, second.id])
  editor.fillet(first.id, second.id, 2)

  assert.ok(editor.entities.some((entity) => entity.id === first.id))
  assert.ok(editor.entities.some((entity) => entity.id === second.id))
  const arc = editor.entities.find((entity) => entity.kind === 'arc')
  assert.notEqual(arc.id, first.id)
  assert.notEqual(arc.id, second.id)
  assert.ok(editor.selection.has(first.id) && editor.selection.has(second.id), '两条线仍被选中')
})

test('id 稳定：炸开后第一段沿用多段线 id', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [{ kind: 'polyline', layer: '梁', points: [0, 0, 5, 0, 10, 5] }],
  })
  const polyline = editor.entities[0]
  editor.select(polyline.id)
  editor.explode(polyline.id)

  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  assert.equal(lines.length, 2)
  assert.ok(lines.some((entity) => entity.id === polyline.id))
  assert.ok(editor.selection.has(polyline.id))
})

test('id 稳定：批量替换没有给 id 时，第一段沿用原 id', () => {
  const editor = makeEditor()
  const target = editor.entities[0]
  editor.select(target.id)
  editor.applyReplacements([
    {
      sourceId: target.id,
      pieces: [
        { kind: 'line', layer: '梁', points: [0, 0, 2, 0] },
        { kind: 'line', layer: '梁', points: [2, 0, 6, 0] },
      ],
    },
  ])
  assert.ok(editor.entities.some((entity) => entity.id === target.id))
  assert.ok(editor.selection.has(target.id))
})
