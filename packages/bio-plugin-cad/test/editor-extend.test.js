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

// ── 延伸（EXTEND） ─────────────────────────────────────────────

test('延伸：边界在目标内部时没有可延伸的方向', () => {
  const editor = makeTrimEditor()
  const target = editor.entities[0]
  const before = editor.stack.size
  // 边界在 x=5，目标 [0,10]：终点往外没有边界，不能把线缩回去
  const result = editor.extend(target.id, 4, 0, editor.entities)

  assert.equal(result.changed, false)
  assert.match(result.reason, /没有边界/)
  assert.equal(editor.stack.size, before)
})

test('延伸：终点延长到更远的边界，起点不动', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 5, 0] },
      { kind: 'line', layer: '梁', points: [10, -5, 10, 5] },
    ],
  })
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  const result = editor.extend(target.id, 4, 0, editor.entities)
  assert.equal(result.changed, true)
  const line = editor.entities.find((entity) => entity.id !== boundary.id)
  assert.deepEqual(line.points, [0, 0, 10, 0])
})

test('延伸：点靠近起点，把起点延长到边界', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [5, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, -5, 0, 5] },
    ],
  })
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  const result = editor.extend(target.id, 6, 0, editor.entities)
  assert.equal(result.changed, true)
  const line = editor.entities.find((entity) => entity.id !== boundary.id)
  assert.deepEqual(line.points, [0, 0, 10, 0])
})

test('延伸：取延伸方向上最近的那个边界', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 5, 0] },
      { kind: 'line', layer: '梁', points: [12, -5, 12, 5] },
      { kind: 'line', layer: '梁', points: [8, -5, 8, 5] },
    ],
  })
  const target = editor.entities[0]
  editor.extend(target.id, 4, 0, editor.entities)
  const line = editor.entities.find(
    (entity) => entity.points[0] === 0 && entity.points[1] === 0,
  )
  assert.deepEqual(line.points, [0, 0, 8, 0], '近的边界先接上')
})

test('延伸：方向上没有边界时不做改动，也不压栈', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [5, 0, 10, 0] },
      // 边界在端点的"反方向"，不能把线往回接
      { kind: 'line', layer: '梁', points: [2, -5, 2, 5] },
    ],
  })
  const target = editor.entities[0]
  const before = editor.stack.size
  const result = editor.extend(target.id, 9, 0, editor.entities)
  assert.equal(result.changed, false)
  assert.match(result.reason, /没有边界/)
  assert.equal(editor.stack.size, before)
  assert.deepEqual(editor.entities[0].points, [5, 0, 10, 0])
})

test('延伸：多段线沿末段方向延长端点', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'polyline', layer: '梁', points: [0, 0, 5, 0] },
      { kind: 'line', layer: '梁', points: [10, -5, 10, 5] },
    ],
  })
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  const result = editor.extend(target.id, 4, 0, editor.entities)
  assert.equal(result.changed, true)
  const polyline = editor.entities.find((entity) => entity.kind === 'polyline')
  assert.equal(polyline.id === boundary.id, false)
  assert.deepEqual(polyline.points, [0, 0, 10, 0])
})

test('延伸：圆弧沿同一个圆延长到边界', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI / 2] },
      { kind: 'line', layer: '梁', points: [0, -10, 0, 10] },
    ],
  })
  const target = editor.entities[0]
  // 点靠近终点 (0,5)：沿圆继续逆时针，先碰到 (0,-5)（3π/2）
  const result = editor.extend(target.id, 0.2, 4.9, editor.entities)
  assert.equal(result.changed, true)
  const arc = editor.entities.find((entity) => entity.kind === 'arc')
  assert.ok(Math.abs(arc.points[3]) < 1e-9, '起点不变')
  assert.ok(Math.abs(arc.points[4] - (3 * Math.PI) / 2) < 1e-9, '终点延长到 270°')
})

test('延伸：圆是闭合图元，不能延伸', () => {
  const editor = makeEditor()
  const circle = editor.entities.find((entity) => entity.kind === 'circle')
  const result = editor.extend(circle.id, 0.3, 4, editor.entities)
  assert.equal(result.changed, false)
  assert.match(result.reason, /闭合图元/)
})

test('延伸：一条命令一次撤销，边界图元不被改动', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 5, 0] },
      { kind: 'line', layer: '梁', points: [10, -5, 10, 5] },
    ],
  })
  const target = editor.entities[0]
  const boundary = editor.entities[1]
  editor.extend(target.id, 4, 0, editor.entities)
  assert.equal(editor.stack.size, 1)
  assert.deepEqual(
    editor.entities.find((entity) => entity.id === boundary.id).points,
    [10, -5, 10, 5],
    '边界如原样',
  )

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 2)
  assert.deepEqual(
    editor.entities.find((entity) => entity.id === target.id).points,
    [0, 0, 5, 0],
  )
})
