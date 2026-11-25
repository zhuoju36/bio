/**
 * 多选在**属性 / 模型树 / 构件表**三处的显示契约。
 *
 * 选择发生在结构视口，三个面板在另一个客户端插件里；跨包通道是
 * `bio:struct-selection-changed`（见 workbench store 的 `setViewportSelection`）。
 * 这里不测浏览器事件，只测"拿到 selectionSet 之后三个面板各自说什么"：
 * 用户能同时看到"总共选了 N 个"与"主选中是哪一根"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildModelTree, flattenModelTree, renderModelTree } from '../model-tree.js'
import { buildProperties } from '../properties.js'
import { buildMemberTable } from '../tables.js'
import { vnodeText } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

const document = sampleDocument()

function valueOf(properties, label) {
  return properties.rows.find((row) => row.label === label)?.value
}

test('属性：多选构件显示摘要与共同截面/材料', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [1, 2, 3], nodes: [] },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.title, /已选 3 个/)
  assert.match(properties.message, /已选 3 个构件/)
  assert.equal(valueOf(properties, '构件'), '3 个')
  assert.equal(valueOf(properties, '节点'), '0 个')
  assert.equal(valueOf(properties, '共同截面'), 'KL-1 300×600 #10')
  assert.equal(valueOf(properties, '共同材料'), 'C30 #20')
})

test('属性：多选里截面不同时写"不一致"，材料一致仍给出', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 4 },
    selectionSet: { members: [1, 4], nodes: [] },
  })
  assert.equal(valueOf(properties, '共同截面'), '不一致（多根构件引用不同截面）')
  assert.equal(valueOf(properties, '共同材料'), 'C30 #20')
})

test('属性：构件 + 结点混选时摘要两类计数', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1], nodes: [7] },
  })
  assert.match(properties.title, /2 个/)
  assert.match(properties.message, /已选 1 个构件（1 个节点）/)
})

test('属性：selectionSet 只有 1 项时仍显示单根详情（不因集合存在就变摘要）', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1], nodes: [] },
  })
  assert.match(properties.title, /C1/)
  assert.equal(valueOf(properties, '截面'), 'KL-1 300×600 #10')
})

test('属性：多选里构件已被删除时退化为计数摘要（不抛异常）', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 999 },
    selectionSet: { members: [999, 1000], nodes: [] },
  })
  assert.equal(properties.empty, false)
  assert.equal(valueOf(properties, '构件'), '2 个')
  assert.equal(valueOf(properties, '共同截面'), undefined, '找不到共同值时不编造')
})

test('模型树：不再显示多选摘要行，条目仍只高亮主选中', () => {
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [1, 2, 3], nodes: [5, 6] },
  }
  const tree = buildModelTree(view)
  assert.equal('summary' in tree, false, '摘要字段已随摘要行删除')
  // 摘要行是树头部标题下唯一说明"共 N 根 / 已选 N"的地方；删掉后渲染层不应再有。
  const text = vnodeText(renderModelTree(view))
  assert.doesNotMatch(text, /共 \d+ 根构件|已选/)
  const selected = flattenModelTree(tree)
    .filter((row) => row.kind === 'item')
    .map((row) => row.item)
    // 施工阶段行也有 selected 标记（"一次成型"是当前阶段），不是构件选中。
    .filter((item) => item?.kind === 'member' && item?.selected === true)
  assert.equal(selected.length, 1, '树只高亮主选中一行，不报错、不要求多行')
  assert.equal(selected[0].id, 3)
})

test('模型树：单选同样没有摘要行（选区数据仍保留）', () => {
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3], nodes: [] },
  }
  assert.equal('summary' in buildModelTree(view), false)
  assert.doesNotMatch(vnodeText(renderModelTree(view)), /已选|共 \d+ 根构件/)
})

test('构件表：note 说明多选规模，行仍只高亮主选中', () => {
  const table = buildMemberTable(
    {
      document,
      selection: { kind: 'member', id: 3 },
      selectionSet: { members: [1, 2, 3], nodes: [] },
    },
    { start: 0, end: 10 },
  )
  assert.match(table.note, /已选 3 根构件/)
  // `rows` 是惰性数组，元素就是行对象（不是下标）。
  const rows = table.rows.map((row) => row)
  const selected = rows.filter((row) => row?.selected === true)
  assert.equal(selected.length, 1, '只高亮主选中一行')
  assert.equal(selected[0].kind, 'member')
  assert.equal(selected[0].cells[0].text, '#3')
})
