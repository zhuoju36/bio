/**
 * 夹点（grips）：选中后拖端点/中点/圆心/象限点/顶点。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import { nearPoints } from './helpers.js'

function load(entities) {
  const editor = new DraftEditor()
  editor.load({ layers: ['梁'], entities })
  editor.setSelection(editor.entities.map((entity) => entity.id))
  return editor
}

test('夹点：线段有 3 个（两端点 + 中点）', () => {
  const editor = load([{ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }])
  const grips = editor.grips()
  assert.equal(grips.length, 3)
  assert.deepEqual(
    grips.map((grip) => grip.kind).sort(),
    ['endpoint', 'endpoint', 'midpoint'],
  )
  assert.ok(grips.find((grip) => grip.kind === 'midpoint').role === 'move')
})

test('夹点：拖端点只改这一条线，撤销回来', () => {
  const editor = load([{ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }])
  const grip = editor.grips().find((item) => item.kind === 'endpoint' && item.index === 1)
  assert.equal(editor.stretchGrip(grip, 12, 5), 1)
  assert.ok(nearPoints(editor.entities[0].points, [0, 0, 12, 5]))
  assert.equal(editor.undo(), true)
  assert.ok(nearPoints(editor.entities[0].points, [0, 0, 10, 0]))
})

test('夹点：拖中点移动整个选择集（多选一起走）', () => {
  const editor = load([
    { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
    { kind: 'circle', layer: '柱', points: [30, 30, 5] },
  ])
  const midpoint = editor.grips().find((grip) => grip.kind === 'midpoint')
  assert.equal(editor.stretchGrip(midpoint, 5, 5), 2, '两个图元一起移动')
  assert.ok(nearPoints(editor.entities[0].points, [0, 5, 10, 5]))
  // 圆心跟着走，半径不变
  assert.ok(nearPoints(editor.entities[1].points, [30, 35, 5]))
})

test('夹点：圆圆心的象限点拖半径，圆心不动', () => {
  const editor = load([{ kind: 'circle', layer: '柱', points: [0, 0, 10] }])
  const grips = editor.grips()
  assert.equal(grips.length, 5, '圆心 + 4 个象限点')
  const quadrant = grips.find((grip) => grip.kind === 'quadrant' && grip.x === 10)
  assert.equal(editor.stretchGrip(quadrant, 20, 0), 1)
  assert.ok(nearPoints(editor.entities[0].points, [0, 0, 20]))
})

test('夹点：圆弧端点改角度，圆心与半径不变', () => {
  const editor = load([{ kind: 'arc', layer: '梁', points: [0, 0, 10, 0, Math.PI / 2] }])
  const grip = editor.grips().find((item) => item.kind === 'endpoint' && item.index === 1)
  assert.equal(editor.stretchGrip(grip, 0, -10), 1, '拖到正下方')
  const p = editor.entities[0].points
  assert.ok(nearPoints(p.slice(0, 3), [0, 0, 10]))
  assert.ok(Math.abs(p[4] - (3 * Math.PI) / 2) < 1e-9)
})

test('夹点：多段线顶点拖动', () => {
  const editor = load([{ kind: 'polyline', layer: '梁', points: [0, 0, 5, 0, 10, 5] }])
  const vertex = editor.grips().find((grip) => grip.kind === 'vertex' && grip.index === 1)
  assert.equal(editor.stretchGrip(vertex, 5, 3), 1)
  assert.ok(nearPoints(editor.entities[0].points, [0, 0, 5, 3, 10, 5]))
})

test('夹点：几何退化（线长为 0、半径为 0）时不改动、不压栈', () => {
  const editor = load([{ kind: 'line', layer: '梁', points: [0, 0, 10, 0] }])
  const grip = editor.grips().find((item) => item.kind === 'endpoint' && item.index === 1)
  const before = editor.stack.size
  assert.equal(editor.stretchGrip(grip, 0, 0), 0, '两端重合，拒绝')
  assert.equal(editor.stack.size, before)
  assert.ok(nearPoints(editor.entities[0].points, [0, 0, 10, 0]))
})

test('移动/复制/阵列：圆与弧的半径、角度不被位移污染', () => {
  const editor = load([
    { kind: 'circle', layer: '柱', points: [10, 10, 5] },
    { kind: 'arc', layer: '梁', points: [20, 20, 8, 0, Math.PI / 2] },
  ])
  editor.moveSelected(3, 4)
  assert.ok(nearPoints(editor.entities[0].points, [13, 14, 5]))
  assert.ok(nearPoints(editor.entities[1].points, [23, 24, 8, 0, Math.PI / 2]))

  const ids = editor.copySelected(1, 1)
  assert.equal(ids.length, 2)
  const copies = editor.entities.filter((entity) => ids.includes(entity.id))
  assert.ok(nearPoints(copies[0].points, [14, 15, 5]))
  assert.ok(nearPoints(copies[1].points, [24, 25, 8, 0, Math.PI / 2]))
})
