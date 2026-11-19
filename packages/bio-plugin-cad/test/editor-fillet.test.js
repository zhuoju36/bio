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

// ── 圆角 / 倒角 ───────────────────────────────────────────────



test('圆角：两条线收成切点并接上一段弧', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  const result = editor.fillet(first.id, second.id, 2)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 3, '两条线 + 一段弧')
  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  const arcs = editor.entities.filter((entity) => entity.kind === 'arc')
  assert.equal(lines.length, 2)
  assert.equal(arcs.length, 1)
  assert.ok(nearPoints(lines[0].points, [2, 0, 10, 0]), '水平线收到 x=2')
  assert.ok(nearPoints(lines[1].points, [0, 2, 0, 10]), '竖直线收到 y=2')
  assert.ok(nearPoints(arcs[0].points.slice(0, 3), [2, 2, 2]), '圆心 (2,2)、半径 2')
})

test('圆角：半径 0 只收角，不产生弧', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  const result = editor.fillet(first.id, second.id, 0)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 2)
  assert.equal(editor.entities.filter((entity) => entity.kind === 'arc').length, 0)
  assert.deepEqual(editor.entities[0].points, [0, 0, 10, 0])
  assert.deepEqual(editor.entities[1].points, [0, 0, 0, 10])
})

test('圆角：一条命令一次撤销', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  editor.fillet(first.id, second.id, 2)
  assert.equal(editor.stack.size, 1)
  assert.equal(editor.entities.length, 3)

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
  assert.deepEqual(editor.entities[0].points, [0, 0, 10, 0])
  assert.deepEqual(editor.entities[1].points, [0, 0, 0, 10])
})

test('圆角：平行线、半径过大、非直线、同一条线都明确拒绝', () => {
  const parallel = makeEditor()
  const [first, second] = parallel.entities
  // 夹具里两条线分别是 (0,0)-(6,0) 与 (6,0)-(6,4)：垂直，先验证正常
  assert.equal(parallel.fillet(first.id, second.id, 0.5).changed, true)

  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, 5, 10, 5] },
      { kind: 'circle', layer: '柱', points: [20, 20, 3] },
      { kind: 'text', layer: '标注', points: [30, 30], text: 'X' },
    ],
  })
  const [a, b, circle, text] = editor.entities
  assert.match(editor.fillet(a.id, b.id, 2).reason, /平行/)
  assert.match(editor.fillet(a.id, circle.id, 2).reason, /只支持两条直线/)
  assert.match(editor.fillet(text.id, a.id, 2).reason, /只支持两条直线/)
  assert.match(editor.fillet(a.id, a.id, 2).reason, /两条不同的线/)

  const tooBig = new DraftEditor()
  tooBig.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, 0, 0, 10] },
    ],
  })
  const [c, d] = tooBig.entities
  assert.match(tooBig.fillet(c.id, d.id, 100).reason, /半径超出/)
})

test('倒角：两条边各退一段并用直线相连', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  const result = editor.chamfer(first.id, second.id, 3, 4)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 3)
  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  assert.equal(lines.length, 3)
  assert.ok(nearPoints(lines[0].points, [3, 0, 10, 0]))
  assert.ok(nearPoints(lines[1].points, [0, 4, 0, 10]))
  assert.ok(nearPoints(lines[2].points, [3, 0, 0, 4]), '斜线连接两个切点')
  assert.equal(editor.entities.filter((entity) => entity.kind === 'arc').length, 0)
})

test('倒角：距离为 0 时等同于收角，不画斜线', () => {
  const editor = makeCornerEditor()
  const [first, second] = editor.entities
  const result = editor.chamfer(first.id, second.id, 0)
  assert.equal(result.changed, true)
  assert.equal(result.pieces, 2)
  assert.equal(editor.entities.filter((entity) => entity.kind === 'line').length, 2)
})
