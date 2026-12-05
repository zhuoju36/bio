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
import { vnodeText } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

const document = sampleDocument()

function valueOf(properties, label) {
  return properties.rows.find((row) => row.label === label)?.value
}

test('属性：多选取交集，值相同给具体值；计数摘要不进属性行', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [1, 2, 3], nodes: [] },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.title, /已选 3 个/)
  assert.match(properties.message, /已选 3 个构件/)
  // 计数摘要放在表格上方（title/message），不再伪装成“构件 / 节点”属性行。
  assert.equal(valueOf(properties, '构件'), undefined)
  assert.equal(valueOf(properties, '节点'), undefined)
  // 三根同截面同材料：取交集中的具体值。
  assert.equal(valueOf(properties, '截面'), 'KL-1 300×600 #sec-10')
  assert.equal(valueOf(properties, '材料'), 'C30（混凝土）')
  assert.equal(valueOf(properties, '弹性模量 E'), 'C30 30 GPa')
  // 名称不同 → 「多种」。
  assert.equal(valueOf(properties, '名称'), '多种')
})

test('属性：多选值不同写「多种」；材料一致仍给具体值', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 4 },
    selectionSet: { members: [1, 4], nodes: [] },
  })
  assert.equal(valueOf(properties, '截面'), '多种')
  assert.equal(valueOf(properties, '尺寸'), '多种')
  assert.equal(valueOf(properties, '材料'), 'C30（混凝土）')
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
  assert.equal(valueOf(properties, '截面'), 'KL-1 300×600 #sec-10')
})

test('属性：多选里构件已被删除时只给计数摘要，不编造属性', () => {
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 999 },
    selectionSet: { members: [999, 1000], nodes: [] },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.message, /已选 2 个构件/)
  assert.equal(properties.rows.length, 0)
  assert.equal(properties.multiEmpty, true)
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
