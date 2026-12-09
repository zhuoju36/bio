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

test('命中测试：点在线段上能选中，偏离则选不中', () => {
  const editor = makeEditor()
  assert.notEqual(editor.hitTest(3, 0.1, 0.3), null)
  assert.equal(editor.hitTest(3, 3, 0.3), null)
})

test('命中测试：圆的命中按到圆周的径向距离', () => {
  const editor = makeEditor()
  // 圆在 (0,4)，r=0.3；两条线分别在 y=0 与 x=6，都不经过这里
  assert.notEqual(editor.hitTest(0.3, 4, 0.05), null)
  assert.equal(editor.hitTest(0, 4, 0.05), null, '圆心（距圆周 0.3）不在容差内')
})

test('选择：非累加选择会替换，累加选择会增删', () => {
  const editor = makeEditor()
  const [first, second] = editor.entities
  editor.select(first.id)
  assert.deepEqual([...editor.selection], [first.id])
  editor.select(second.id)
  assert.deepEqual([...editor.selection], [second.id])
  editor.select(first.id, true)
  assert.equal(editor.selection.size, 2)
  editor.select(first.id, true)
  assert.deepEqual([...editor.selection], [second.id])
})

test('删除：删除后撤销可完整恢复（含原顺序与选中态）', () => {
  const editor = makeEditor()
  const before = editor.entities.map((entity) => entity.id)
  const target = editor.entities[1]
  editor.select(target.id)
  assert.equal(editor.deleteSelected(), 1)
  assert.equal(editor.entities.length, 3)
  assert.equal(editor.undo(), true)
  assert.deepEqual(
    editor.entities.map((entity) => entity.id),
    before,
  )
  assert.deepEqual([...editor.selection], [target.id])
})

test('删除：重做后又消失', () => {
  const editor = makeEditor()
  editor.select(editor.entities[0].id)
  editor.deleteSelected()
  editor.undo()
  editor.redo()
  assert.equal(editor.entities.length, 3)
})

test('画线：新增图元可撤销与重做', () => {
  const editor = makeEditor()
  const id = editor.addLine(0, 4, 6, 4, '梁')
  assert.equal(editor.entities.length, 5)
  const added = editor.entities.find((entity) => entity.id === id)
  assert.deepEqual(added.points, [0, 4, 6, 4])
  editor.undo()
  assert.equal(editor.entities.length, 4)
  editor.redo()
  assert.equal(editor.entities.length, 5)
})

test('批量新增：矩形四条边是一条命令，撤销一次全部消失', () => {
  const editor = makeEditor()
  const ids = editor.addEntities(
    [
      { kind: 'line', points: [0, 10, 5, 10] },
      { kind: 'line', points: [5, 10, 5, 15] },
      { kind: 'line', points: [5, 15, 0, 15] },
      { kind: 'line', points: [0, 15, 0, 10] },
    ],
    '矩形',
  )
  assert.equal(ids.length, 4)
  assert.equal(editor.entities.length, 8)

  editor.undo()
  assert.equal(editor.entities.length, 4, '一次撤销应全部回退')
  editor.redo()
  assert.equal(editor.entities.length, 8)
})

test('批量新增：一次加多种图元类型', () => {
  const editor = makeEditor()
  editor.addEntities([
    { kind: 'point', points: [1, 1] },
    { kind: 'circle', points: [2, 2, 1] },
    { kind: 'arc', points: [0, 0, 3, 0, Math.PI] },
    { kind: 'polyline', points: [0, 0, 1, 1, 2, 0] },
  ])
  const kinds = editor.entities.map((entity) => entity.kind)
  for (const kind of ['point', 'circle', 'arc', 'polyline']) {
    assert.ok(kinds.includes(kind), `应含 ${kind}`)
  }
})

test('炸开：多段线被替换成 N-1 条线段，撤销可还原', () => {
  const editor = new DraftEditor()
  editor.load({ layers: ['0'], entities: [] })
  const [id] = editor.addEntities([
    { kind: 'polyline', points: [0, 0, 5, 0, 5, 5] },
  ])
  assert.equal(editor.entities.length, 1)

  const created = editor.explode(id)
  assert.equal(created, 2, '三个顶点炸成两段')
  assert.equal(editor.entities.length, 2)
  assert.ok(editor.entities.every((entity) => entity.kind === 'line'))
  assert.deepEqual(editor.entities[0].points, [0, 0, 5, 0])
  assert.deepEqual(editor.entities[1].points, [5, 0, 5, 5])
  assert.ok(!editor.entities.some((entity) => entity.kind === 'polyline'))

  editor.undo()
  assert.equal(editor.entities.length, 1)
  assert.equal(editor.entities[0].kind, 'polyline')
  assert.equal(editor.entities[0].id, id, '撤销后 id 不变')
})

test('炸开：非多段线或被忽略时返回 0 且不改动', () => {
  const editor = makeEditor()
  const lineId = editor.entities[0].id
  assert.equal(editor.explode(lineId), 0, '线段不能炸开')
  assert.equal(editor.explode(9999), 0, '不存在的 id')
  assert.equal(editor.entities.length, 4)
})

test('炸开：点数不足的多段线不炸', () => {
  const editor = new DraftEditor()
  editor.load({ layers: ['0'], entities: [] })
  // 手工塞一个退化多段线（只有一个点）
  editor.entities = [{ id: 1, kind: 'polyline', layer: '0', points: [0, 0] }]
  assert.equal(editor.explode(1), 0)
  assert.equal(editor.entities.length, 1)
})

test('selectedPolylines：只数选中的多段线', () => {
  const editor = new DraftEditor()
  editor.load({ layers: ['0'], entities: [] })
  const [polylineId] = editor.addEntities([{ kind: 'polyline', points: [0, 0, 1, 1] }])
  const [lineId] = editor.addEntities([{ kind: 'line', points: [0, 0, 2, 2] }])
  assert.equal(editor.selectedPolylines(), 0)
  editor.select(polylineId)
  assert.equal(editor.selectedPolylines(), 1)
  editor.select(lineId, true)
  assert.equal(editor.selectedPolylines(), 1, '线段不计入')
})

test('移动：平移选中图元，撤销恢复原位', () => {
  const editor = makeEditor()
  const line = editor.entities[0]
  editor.select(line.id)
  editor.moveSelected(1.5, -2)
  assert.deepEqual(
    editor.entities.find((entity) => entity.id === line.id).points,
    [1.5, -2, 7.5, -2],
  )
  editor.undo()
  assert.deepEqual(
    editor.entities.find((entity) => entity.id === line.id).points,
    [0, 0, 6, 0],
  )
})

test('移动：未选中任何图元时不做任何事', () => {
  const editor = makeEditor()
  const sizeBefore = editor.stack.size
  assert.equal(editor.moveSelected(1, 1), 0)
  assert.equal(editor.stack.size, sizeBefore, '不应产生空命令')
})

test('撤销栈：新命令清空重做栈（标准编辑器行为）', () => {
  const editor = makeEditor()
  editor.addLine(0, 4, 6, 4)
  editor.undo()
  assert.equal(editor.stack.canRedo, true)
  editor.addLine(0, 5, 6, 5)
  assert.equal(editor.stack.canRedo, false)
})

test('撤销：图元被撤销后，选中的幽灵 id 会被清理', () => {
  const editor = makeEditor()
  editor.select(editor.entities[0].id)
  editor.deleteSelected()
  editor.undo()
  assert.equal(editor.selection.size, 1)

  editor.addLine(0, 9, 1, 9)
  editor.undo()
  const ids = new Set(editor.entities.map((entity) => entity.id))
  for (const id of editor.selection) assert.ok(ids.has(id))
})

test('隐藏图层：visibleEntities 排除隐藏层', () => {
  const editor = makeEditor()
  assert.equal(editor.visibleEntities().length, 4)
  editor.hiddenLayers = new Set(['轴网'])
  assert.equal(editor.visibleEntities().length, 2, '轴网里有 1 圆 1 文字')
})

test('命中测试：忽略隐藏图层上的图元', () => {
  const editor = makeEditor()
  editor.hiddenLayers = new Set(['轴网'])
  assert.equal(editor.hitTest(0.3, 4, 0.05), null)
})

test('打断：线段在中间断开成两段，一次撤销可还原', () => {
  const editor = makeEditor()
  const line = editor.entities[0]
  assert.deepEqual(line.points, [0, 0, 6, 0])

  const result = editor.breakAt(line.id, 3, 0)
  assert.equal(result.changed, true)
  assert.equal(result.pieces, 2)

  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  assert.equal(lines.length, 3, '原来 2 条线，断开后 3 条')
  assert.ok(lines.some((entity) => entity.points.join() === '0,0,3,0'))
  assert.ok(lines.some((entity) => entity.points.join() === '3,0,6,0'))

  assert.equal(editor.undo(), true)
  const restored = editor.entities.filter((entity) => entity.kind === 'line')
  assert.equal(restored.length, 2)
  assert.ok(restored.some((entity) => entity.id === line.id))
  assert.equal(editor.entities.length, 4, '图元总数回到载入时的 4')
})

test('打断：断点落在端点上不做改动，也不产生撤销记录', () => {
  const editor = makeEditor()
  const line = editor.entities[0]
  const before = editor.stack.size
  const result = editor.breakAt(line.id, 0, 0)
  assert.equal(result.changed, false)
  assert.match(result.reason, /端点/)
  assert.equal(editor.stack.size, before, '未改动就不该压栈')
  assert.equal(editor.entities.length, 4)
})

test('打断：两点之间被删掉，两端各留一段', () => {
  const editor = makeEditor()
  const line = editor.entities[0]
  const result = editor.breakBetween(line.id, 2, 0, 4, 0)
  assert.equal(result.changed, true)
  assert.equal(result.pieces, 2)

  const lines = editor.entities.filter((entity) => entity.kind === 'line')
  assert.ok(lines.some((entity) => entity.points.join() === '0,0,2,0'), '保留前段')
  assert.ok(lines.some((entity) => entity.points.join() === '4,0,6,0'), '保留后段')
  assert.ok(!lines.some((entity) => entity.points.join() === '0,0,6,0'), '原图元应被替换')
})

test('打断：两点覆盖整条图元时整条删除（AutoCAD 的 BREAK 语义）', () => {
  const editor = makeEditor()
  const line = editor.entities[0]
  const result = editor.breakBetween(line.id, 0, 0, 6, 0)
  assert.equal(result.changed, true)
  assert.equal(result.pieces, 0, '两端都不剩')
  assert.equal(editor.entities.length, 3)

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, 4, '撤销能把整条线还原')
  assert.ok(editor.entities.some((entity) => entity.id === line.id))
})

test('打断：多段线在顶点处断成两条', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [{ kind: 'polyline', layer: '梁', points: [0, 0, 5, 0, 10, 5] }],
  })
  const polyline = editor.entities[0]
  const result = editor.breakAt(polyline.id, 5, 0)
  assert.equal(result.pieces, 2)

  const pieces = editor.entities.filter((entity) => entity.kind === 'polyline')
  assert.equal(pieces.length, 2)
  assert.deepEqual(pieces[0].points, [0, 0, 5, 0])
  assert.deepEqual(pieces[1].points, [5, 0, 10, 5])
})

test('打断：多段线在段中间断开时补出插值顶点', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [{ kind: 'polyline', layer: '梁', points: [0, 0, 10, 0, 10, 10] }],
  })
  const polyline = editor.entities[0]
  editor.breakAt(polyline.id, 4, 0)

  const pieces = editor.entities.filter((entity) => entity.kind === 'polyline')
  assert.equal(pieces.length, 2)
  assert.deepEqual(pieces[0].points, [0, 0, 4, 0])
  assert.deepEqual(pieces[1].points, [4, 0, 10, 0, 10, 10])
})

test('打断：圆弧按角度断开成两段弧', () => {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [{ kind: 'arc', layer: '梁', points: [0, 0, 5, 0, Math.PI] }],
  })
  const arch = editor.entities[0]
  const result = editor.breakAt(arch.id, 0, 5)
  assert.equal(result.pieces, 2)

  const arcs = editor.entities.filter((entity) => entity.kind === 'arc')
  assert.equal(arcs.length, 2)
  // 上半圆在 90° 处断开
  const starts = arcs.map((entity) => entity.points[3]).sort((a, b) => a - b)
  const ends = arcs.map((entity) => entity.points[4]).sort((a, b) => a - b)
  assert.ok(Math.abs(starts[0]) < 1e-9, '前段从 0 起')
  assert.ok(Math.abs(ends[1] - Math.PI) < 1e-9, '后段到 π 止')
  assert.ok(starts.some((angle) => Math.abs(angle - Math.PI / 2) < 1e-9), '两段在 90° 处相接')
  assert.ok(ends.some((angle) => Math.abs(angle - Math.PI / 2) < 1e-9))
})

test('打断：圆只支持两点打断，断开后变成一段弧', () => {
  const editor = makeEditor()
  const circle = editor.entities.find((entity) => entity.kind === 'circle')
  assert.equal(circle.points[2], 0.3)

  const single = editor.breakAt(circle.id, 0.3, 4)
  assert.equal(single.changed, false)
  assert.match(single.reason, /圆请用两点打断/)

  // 逆时针去掉 0° → 90° 那一段，剩下 90° → 0° 的弧
  const result = editor.breakBetween(circle.id, 0.3, 4, 0, 4.3)
  assert.equal(result.changed, true)
  assert.equal(editor.entities.some((entity) => entity.kind === 'circle'), false)
  const arc = editor.entities.find((entity) => entity.kind === 'arc')
  assert.ok(arc)
  assert.ok(Math.abs(arc.points[3] - Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(arc.points[4]) < 1e-9)
})

test('打断：文字与点不可打断', () => {
  const editor = makeEditor()
  const text = editor.entities.find((entity) => entity.kind === 'text')
  const result = editor.breakAt(text.id, 3, 2)
  assert.equal(result.changed, false)
  assert.equal(result.pieces, 0)

  const missing = editor.breakAt(9999, 0, 0)
  assert.equal(missing.changed, false)
  assert.match(missing.reason, /不存在/)
})

test('批量替换：两条线各切成两段，一次撤销全部还原', () => {
  const editor = makeEditor()
  const [first, second] = editor.entities
  const before = editor.entities.length
  const beforeIds = editor.entities.map((entity) => entity.id)

  const replaced = editor.applyReplacements([
    {
      sourceId: first.id,
      pieces: [
        { kind: 'line', layer: '梁', points: [0, 0, 3, 0] },
        { kind: 'line', layer: '梁', points: [3, 0, 6, 0] },
      ],
    },
    {
      sourceId: second.id,
      pieces: [
        { kind: 'line', layer: '梁', points: [6, 0, 6, 2] },
        { kind: 'line', layer: '梁', points: [6, 2, 6, 4] },
      ],
    },
  ])
  assert.equal(replaced, 2)
  assert.equal(editor.entities.length, before + 2, '两条线变四条')
  assert.equal(editor.stack.size, 1, '批量替换只压一条命令')

  assert.equal(editor.undo(), true)
  assert.equal(editor.entities.length, before)
  assert.deepEqual(
    editor.entities.map((entity) => entity.id),
    beforeIds,
    '撤销后图元顺序与 id 都与原来一致',
  )
  assert.deepEqual(editor.entities[0].points, [0, 0, 6, 0])
})

test('批量替换：未命中或没有段落的条目被忽略，不压栈', () => {
  const editor = makeEditor()
  const before = editor.stack.size

  assert.equal(editor.applyReplacements([]), 0)
  assert.equal(
    editor.applyReplacements([{ sourceId: 9999, pieces: [{ kind: 'line', layer: '梁', points: [0, 0, 1, 1] }] }]),
    0,
  )
  assert.equal(
    editor.applyReplacements([{ sourceId: editor.entities[0].id, pieces: [] }]),
    0,
  )

  assert.equal(editor.stack.size, before, '没有任何改动就不该压栈')
  assert.equal(editor.entities.length, 4)
})

test('批量替换：新图元继承来源图元的图层，即使段落没带图层', () => {
  const editor = makeEditor()
  const target = editor.entities.find((entity) => entity.layer === '梁')
  editor.applyReplacements([
    { sourceId: target.id, pieces: [{ kind: 'line', layer: '', points: [0, 0, 1, 0] }] },
  ])
  const created = editor.entities.find((entity) => entity.points.join() === '0,0,1,0')
  assert.ok(created)
  assert.equal(created.layer, '梁')
})

test('选择：removeSelection 从选择集移除并触发重绘', () => {
  const editor = makeEditor()
  const [first, second] = editor.entities
  editor.setSelection([first.id, second.id])
  assert.equal(editor.removeSelection([first.id]), 1)
  assert.deepEqual([...editor.selection], [second.id])
  assert.equal(editor.removeSelection([first.id]), 0, '重复移除是空操作')
})

test('图纸单位：load 读入 insunits；setUnits 可撤销、相同值不写历史、不改几何', () => {
  const editor = new DraftEditor()
  editor.load({ ...DRAWING, insunits: 4 })
  assert.equal(editor.insunits, 4)

  const before = editor.entities.map((entity) => [...entity.points])
  assert.equal(editor.setUnits(6), true)
  assert.equal(editor.insunits, 6)
  assert.equal(editor.setUnits(6), false, '相同值不产生撤销步')

  editor.undo()
  assert.equal(editor.insunits, 4, 'undo 回到设置前的单位')
  assert.deepEqual(
    editor.entities.map((entity) => [...entity.points]),
    before,
    '改单位是解释语义，图元坐标逐位不变',
  )

  for (const bad of [99, -1, 3.5]) {
    assert.throws(
      () => editor.setUnits(bad),
      /0\.\.20 的整数/,
      `units=${bad} 应被拒绝`,
    )
  }
})
