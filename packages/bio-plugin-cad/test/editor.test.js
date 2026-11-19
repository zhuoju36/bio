/**
 * 图纸编辑模型的单元测试（随编辑器一起归 CAD 插件）。
 *
 * 直接在 Node 里跑：`@zhuoju36/bio-core` 是工作区包，按包名解析到同一份实现，
 * 因此测的就是浏览器里跑的那套 CommandStack——不是另写一个替身。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'

const DRAWING = {
  layers: ['0', '轴网', '梁'],
  entities: [
    { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
    { kind: 'line', rawType: 'LINE', layer: '梁', points: [6, 0, 6, 4] },
    { kind: 'circle', rawType: 'CIRCLE', layer: '轴网', points: [0, 4, 0.3] },
    { kind: 'text', rawType: 'TEXT', layer: '轴网', points: [3, 2], text: 'B1' },
  ],
}

function makeEditor() {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  return editor
}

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

// ── 修剪（TRIM） ────────────────────────────────────────────────

function makeTrimEditor(extra = []) {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
      ...extra,
    ],
  })
  return editor
}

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

// ── 圆角 / 倒角 ───────────────────────────────────────────────

/** 坐标比较：圆角/倒角涉及三角函数，不能用严格相等。 */
function nearPoints(actual, expected, tolerance = 1e-9) {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)
  )
}

function makeCornerEditor() {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, 0, 0, 10] },
    ],
  })
  return editor
}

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

// ── 变换：复制 / 阵列 / 镜像 ───────────────────────────────────

function makeTransformEditor() {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁', '标注'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'text', layer: '标注', points: [2, 3], text: 'B1' },
    ],
  })
  return editor
}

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

/** 角度近似比较。 */
function near(actual, expected, tolerance = 1e-9) {
  return Math.abs(actual - expected) <= tolerance
}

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
