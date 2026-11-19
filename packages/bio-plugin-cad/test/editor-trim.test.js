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

// ── 修剪（TRIM） ────────────────────────────────────────────────


test('修剪：点击边界右侧，删掉从边界到右端的一段', () => {
  const editor = makeTrimEditor()
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  const result = editor.trim(target.id, 8, 0, editor.entities)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 1)
  // 剩下的那段沿用原 id（R2 的 id 稳定）：不能靠"排除 target.id"来找
  const line = editor.entities.find((entity) => entity.points.join() === '0,0,5,0')
  assert.ok(line, '保留边界左侧那段')
  assert.equal(line.id, target.id, '第一段沿用原图元 id')
  assert.equal(
    editor.entities.some((entity) => entity.points.join() === '5,-5,5,5'),
    true,
    '边界图元本身不应被改动',
  )
})

test('修剪：点击边界左侧，删掉从左端到边界的一段', () => {
  const editor = makeTrimEditor()
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  const result = editor.trim(target.id, 2, 0, editor.entities)
  assert.equal(result.changed, true)
  const line = editor.entities.find((entity) => entity.points.join() === '5,0,10,0')
  assert.ok(line)
  assert.equal(line.id, target.id)
})

test('修剪：两条边界之间被删除，两端各留一段', () => {
  const editor = makeTrimEditor([
    { kind: 'line', layer: '梁', points: [7, -5, 7, 5] },
  ])
  const target = editor.entities[0]
  const result = editor.trim(target.id, 6, 0, editor.entities)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 2)
  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  assert.ok(lines.some((entity) => entity.points.join() === '0,0,5,0'), '保留左段')
  assert.ok(lines.some((entity) => entity.points.join() === '7,0,10,0'), '保留右段')
  assert.ok(!lines.some((entity) => entity.points.join() === '0,0,10,0'), '原图元被替换')
})

test('修剪：点在没有交点的地方时不做改动，也不压栈', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, 5, 10, 5] },
    ],
  })
  const target = editor.entities[0]
  const before = editor.stack.size
  const result = editor.trim(target.id, 5, 0, editor.entities)
  assert.equal(result.changed, false)
  assert.match(result.reason, /没有边界交点/)
  assert.equal(editor.stack.size, before)
  assert.equal(editor.entities.length, 2)
})

test('修剪：圆被切掉一段后变成弧', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['柱'],
    entities: [
      { kind: 'circle', layer: '柱', points: [0, 0, 2] },
      { kind: 'line', layer: '梁', points: [-5, 0, 5, 0] },
    ],
  })
  const target = editor.entities[0]
  const result = editor.trim(target.id, 0, 2, editor.entities)

  assert.equal(result.changed, true)
  assert.equal(result.pieces, 1)
  assert.equal(editor.entities.some((entity) => entity.kind === 'circle'), false)
  const arc = editor.entities.find((entity) => entity.kind === 'arc')
  assert.ok(arc, '剩下的应是弧')
  // 点在上半弧：应删掉 0 → π 那段，留下 π → 0
  assert.ok(Math.abs(arc.points[3] - Math.PI) < 1e-9)
  assert.ok(Math.abs(arc.points[4]) < 1e-9)
})

test('修剪：多段线只删点击所在的那一段', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'polyline', layer: '梁', points: [0, 0, 10, 0, 10, 10] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
    ],
  })
  const target = editor.entities[0]
  const result = editor.trim(target.id, 2, 0, editor.entities)

  assert.equal(result.changed, true)
  const polyline = editor.entities.find((entity) => entity.kind === 'polyline')
  assert.deepEqual(polyline.points, [5, 0, 10, 0, 10, 10], '从交点 5 到末端')
})

test('修剪：圆弧删掉靠近点击处的一段', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI] },
      { kind: 'line', layer: '梁', points: [0, -10, 0, 10] },
    ],
  })
  const target = editor.entities[0]
  const result = editor.trim(target.id, 4, 3, editor.entities)

  assert.equal(result.changed, true)
  const arc = editor.entities.find((entity) => entity.kind === 'arc')
  assert.ok(Math.abs(arc.points[3] - Math.PI / 2) < 1e-9, '从 90° 起')
  assert.ok(Math.abs(arc.points[4] - Math.PI) < 1e-9, '到 180° 止')
})

test('修剪：一条命令一次撤销', () => {
  const editor = makeTrimEditor()
  const target = editor.entities[0]
  const beforeIds = editor.entities.map((entity) => entity.id)
  editor.trim(target.id, 8, 0, editor.entities)
  assert.equal(editor.stack.size, 1)

  assert.equal(editor.undo(), true)
  assert.deepEqual(editor.entities.map((entity) => entity.id), beforeIds)
  assert.deepEqual(editor.entities[0].points, [0, 0, 10, 0])
})

test('修剪：交点正好在端点上时不切（否则会把整条线删光）', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [10, -5, 10, 5] },
    ],
  })
  const target = editor.entities[0]
  const result = editor.trim(target.id, 5, 0, editor.entities)
  assert.equal(result.changed, false)
  assert.match(result.reason, /没有边界交点/)
})

test('修剪：点与文字不支持', () => {
  const editor = makeEditor()
  const text = editor.entities.find((entity) => entity.kind === 'text')
  const result = editor.trim(text.id, 3, 2, editor.entities)
  assert.equal(result.changed, false)
  assert.match(result.reason, /不支持修剪/)
})
