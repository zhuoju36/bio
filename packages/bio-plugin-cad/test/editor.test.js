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
  const near = editor.hitTest(3, 0.1, 0.3)
  assert.notEqual(near, null, '线段附近应命中')

  const far = editor.hitTest(3, 3, 0.3)
  assert.equal(far, null, '远离所有图元不应命中')
})

test('命中测试：圆的命中按到圆周的径向距离', () => {
  const editor = makeEditor()
  // 圆在 (0,4)，r=0.3；两条线分别在 y=0 与 x=6，都不经过这里
  const onCircle = editor.hitTest(0.3, 4, 0.05)
  assert.notEqual(onCircle, null, '圆周上应命中')
  const atCenter = editor.hitTest(0, 4, 0.05)
  assert.equal(atCenter, null, '圆心（距圆周 0.3）不在容差内')
})

test('选择：非累加选择会替换，累加选择会增删', () => {
  const editor = makeEditor()
  const [first, second] = editor.entities

  editor.select(first.id)
  assert.deepEqual([...editor.selection], [first.id])

  editor.select(second.id)
  assert.deepEqual([...editor.selection], [second.id], '非累加应替换')

  editor.select(first.id, true)
  assert.equal(editor.selection.size, 2, '累加应并集')

  editor.select(first.id, true)
  assert.deepEqual([...editor.selection], [second.id], '再次累加应移除')
})

test('删除：删除后撤销可完整恢复（含原顺序与选中态）', () => {
  const editor = makeEditor()
  const before = editor.entities.map((entity) => entity.id)
  const target = editor.entities[1]

  editor.select(target.id)
  assert.equal(editor.deleteSelected(), 1)
  assert.equal(editor.entities.length, 3)
  assert.ok(!editor.entities.some((entity) => entity.id === target.id))

  assert.equal(editor.undo(), true)
  assert.deepEqual(
    editor.entities.map((entity) => entity.id),
    before,
    '撤销后顺序应与删除前一致',
  )
  assert.deepEqual([...editor.selection], [target.id], '撤销应恢复选中态')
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
  assert.equal(added.layer, '梁')

  editor.undo()
  assert.equal(editor.entities.length, 4, '撤销后新线消失')

  editor.redo()
  assert.equal(editor.entities.length, 5, '重做后新线回来')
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
  assert.equal(editor.stack.canRedo, false, '新命令应丢弃重做栈')
})

test('撤销：图元被撤销删除后，选中的幽灵 id 会被清理', () => {
  const editor = makeEditor()
  editor.select(editor.entities[0].id)
  editor.deleteSelected()
  editor.undo()
  // 撤销删除后图元回来了，选中也应恢复
  assert.equal(editor.selection.size, 1)

  editor.addLine(0, 9, 1, 9)
  editor.undo()
  // 撤销新增后该图元不存在，若它曾被选中应被清理
  const ids = new Set(editor.entities.map((entity) => entity.id))
  for (const id of editor.selection) {
    assert.ok(ids.has(id), `选中项 ${id} 应仍然存在`)
  }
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
  const onCircle = editor.hitTest(0.3, 4, 0.05)
  assert.equal(onCircle, null, '隐藏的圆不应被选中')
})
