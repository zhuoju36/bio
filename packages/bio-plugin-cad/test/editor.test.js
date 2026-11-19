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
