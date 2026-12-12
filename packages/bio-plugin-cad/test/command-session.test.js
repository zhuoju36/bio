/**
 * ADR-0068 M2 引导式修改命令会话的纯状态机测试 + OFFSET 几何测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import { createModifySession, buildPromptChips } from '../client/command-session.js'
import { offsetEntityGeometry, offsetDistanceToPoint } from '../client/geometry/offset.js'
import { PARAM_DEFAULTS } from '../client/params.js'

function setupEditor() {
  const editor = new DraftEditor()
  const [l1, l2, c1, p1] = editor.addEntities([
    { kind: 'line', layer: '0', points: [0, 0, 100, 0] },
    { kind: 'line', layer: '0', points: [100, 0, 100, 100] },
    { kind: 'circle', layer: '0', points: [50, 50, 20] },
    { kind: 'polyline', layer: '0', points: [0, 200, 100, 200, 100, 300] },
  ])
  return { editor, params: { ...PARAM_DEFAULTS }, l1, l2, c1, p1 }
}

test('OFFSET 几何：直线、圆、闭合多段线偏移与通过点距离', () => {
  const line = { kind: 'line', layer: '0', points: [0, 0, 100, 0] }
  const offLine = offsetEntityGeometry(line, 25, { x: 50, y: 10 })
  assert.deepEqual(offLine?.points, [0, 25, 100, 25])
  assert.equal(offsetDistanceToPoint(line, { x: 50, y: 35 }), 35)

  const circle = { kind: 'circle', layer: '0', points: [0, 0, 50] }
  assert.deepEqual(offsetEntityGeometry(circle, 10, { x: 80, y: 0 })?.points, [0, 0, 60])
  assert.deepEqual(offsetEntityGeometry(circle, 10, { x: 10, y: 0 })?.points, [0, 0, 40])
  assert.equal(offsetEntityGeometry(circle, 60, { x: 10, y: 0 }), null, '内偏超出半径应退化返回 null')

  const box = { kind: 'polyline', layer: '0', points: [0, 0, 100, 0, 100, 100, 0, 100, 0, 0] }
  const bigBox = offsetEntityGeometry(box, 10, { x: 50, y: -20 })
  assert.ok(bigBox !== null && bigBox.points.length === 10)
  assert.ok(Math.abs(bigBox.points[0] - -10) < 1e-6 && Math.abs(bigBox.points[1] - -10) < 1e-6)
})

test('Verb-Noun：无预选启动 MOVE → 点选图元 → Enter → 基点/目标点移动', () => {
  const { editor, params, l1 } = setupEditor()
  assert.equal(editor.selection.size, 0)
  const session = createModifySession('move', { editor, params, hitTolerance: 5 })
  assert.equal(session.stage, 'select')
  assert.match(session.prompt().text, /选择对象/)

  const pickRes = session.clickPoint(50, 0)
  assert.equal(pickRes.done, false)
  assert.equal(editor.selection.has(l1), true)

  const confirm = session.finish()
  assert.equal(confirm.done, false)
  assert.equal(session.stage, 'basePoint')

  session.clickPoint(0, 0)
  assert.equal(session.stage, 'secondPoint')
  const done = session.clickPoint(30, 40)
  assert.equal(done.done, true)
  assert.equal(done.changed, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [30, 40, 130, 40])
})

test('ROTATE / SCALE：先选对象直接进入参数，支持 [C] 复制与纯数字角度/比例', () => {
  const { editor, params, l1 } = setupEditor()
  editor.select(l1)

  const ro = createModifySession('rotate', { editor, params })
  assert.equal(ro.stage, 'basePoint')
  ro.clickPoint(0, 0)
  assert.equal(ro.stage, 'angle')
  assert.deepEqual(ro.toolOptions(), ['c'])
  ro.setOption('c')
  assert.equal(ro.copyMode, true)
  const countBefore = editor.entities.length
  const roDone = ro.commitScalar(90)
  assert.equal(roDone.done, true)
  assert.equal(editor.entities.length, countBefore + 1, '开启 复制(C) 应保留原图元并生成副本')

  editor.select(l1, false)
  const sc = createModifySession('scale', { editor, params })
  sc.clickPoint(0, 0)
  assert.equal(sc.stage, 'factor')
  const scDone = sc.commitScalar(2)
  assert.equal(scDone.done, true)
  assert.deepEqual(editor.entities.find((e) => e.id === l1)?.points, [0, 0, 200, 0])
})

test('FILLET / CHAMFER 行内 [R]/[D] 改参数后再点两条线完成倒角/圆角', () => {
  const { editor, params } = setupEditor()
  const f = createModifySession('fillet', { editor, params, hitTolerance: 5 })
  assert.equal(f.stage, 'pickFirst')
  f.setOption('r')
  assert.equal(f.stage, 'awaitRadius')
  f.commitScalar(15)
  assert.equal(params.filletRadius, 15)
  assert.equal(f.stage, 'pickFirst')

  const cha = createModifySession('chamfer', { editor, params, hitTolerance: 5 })
  cha.setOption('d')
  assert.equal(cha.stage, 'awaitDistance')
  cha.commitScalar(20)
  assert.equal(params.chamferDistance, 20)
  cha.clickPoint(50, 0)
  assert.equal(cha.stage, 'pickSecond')
  const res = cha.clickPoint(100, 50)
  assert.equal(res.done, true)
  assert.equal(res.changed, true)
})

test('DIVIDE / MEASURE / OFFSET 引导步序与连续偏移', () => {
  const { editor, params, l1 } = setupEditor()
  const div = createModifySession('divide', { editor, params, hitTolerance: 5 })
  div.clickPoint(50, 0)
  assert.equal(div.stage, 'awaitSegments')
  const divDone = div.commitScalar(4)
  assert.equal(divDone.done, true)
  assert.equal(editor.entities.filter((e) => e.kind === 'point').length, 3)

  const off = createModifySession('offset', { editor, params, hitTolerance: 5 })
  assert.equal(off.stage, 'awaitDistance')
  off.commitScalar(25)
  assert.equal(off.stage, 'pickEntity')
  off.clickPoint(30, 0)
  assert.equal(off.stage, 'pickSide')
  const step = off.clickPoint(30, 20)
  assert.equal(step.done, false, 'OFFSET 完成一次偏移后保持循环等待下一个对象')
  assert.equal(step.changed, true)
  assert.equal(off.stage, 'pickEntity')
  assert.ok(editor.entities.some((e) => e.kind === 'line' && Math.abs(e.points[1] - 25) < 1e-6))

  const offEnd = off.finish()
  assert.equal(offEnd.done, true)

  const chips = buildPromptChips('polyline', ['c', 'u'], { active: true, canFinish: true })
  assert.deepEqual(
    chips.map((c) => c.label),
    ['闭合(C)', '放弃(U)', '完成', '取消'],
  )
})
