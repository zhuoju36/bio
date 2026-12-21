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
import {
  MULTI_SELECTION_EXACT_LIMIT,
  buildProperties,
  renderProperties,
} from '../properties.js'
import { t } from '../i18n.js'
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

test('模型树：不再显示多选摘要行，选中的构件 / 结点行都高亮', () => {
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
  assert.deepEqual(
    selected.map((item) => item.id),
    [1, 2, 3],
    'selectionSet 里的构件行全部高亮（Ctrl 多选要能看见集合）',
  )
  const selectedNodes = flattenModelTree(tree)
    .filter((row) => row.kind === 'item')
    .map((row) => row.item)
    .filter((item) => item?.kind === 'node' && item?.selected === true)
    .map((item) => item.id)
  assert.deepEqual(selectedNodes, [5, 6], 'selectionSet 里的结点行同样高亮')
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

/* ─────────────── 大选集：阈值、摘要、重复 / 缺失 id ─────────────── */

/** 在示例文档上追加 `count` 根同截面框架（id 从 1000 起），用来跨过大选集阈值。 */
function largeDocument(count = 110) {
  const document = sampleDocument()
  const base = document.members[0]
  const extras = []
  for (let index = 0; index < count; index += 1) {
    extras.push({ ...base, id: 1000 + index, name: `M${index}` })
  }
  document.members = [...document.members, ...extras]
  return document
}

function largeMemberIds(document, count = MULTI_SELECTION_EXACT_LIMIT + 1) {
  return document.members
    .filter((member) => member.id >= 1000)
    .slice(0, count)
    .map((member) => member.id)
}

function summaryView(document, members, nodes = []) {
  return {
    document,
    selection: { kind: 'member', id: members[0] ?? nodes[0] },
    selectionSet: { members, nodes },
  }
}

test('属性：选中总数 ≤ 阈值仍走逐实体精确交集，超过阈值改走摘要', () => {
  const document = largeDocument(MULTI_SELECTION_EXACT_LIMIT + 5)
  const ids = largeMemberIds(document, MULTI_SELECTION_EXACT_LIMIT + 1)

  const atLimit = buildProperties(
    summaryView(document, ids.slice(0, MULTI_SELECTION_EXACT_LIMIT)),
  )
  assert.equal(atLimit.multiSummary, undefined, '阈值处仍是精确交集')
  assert.equal(atLimit.multiCounts.found, MULTI_SELECTION_EXACT_LIMIT)
  assert.ok(valueOf(atLimit, t('workbench.name')) !== undefined, '交集里有逐实体字段')
  assert.equal(
    valueOf(atLimit, t('workbench.properties.summary.selected')),
    undefined,
    '精确交集不出现摘要计数行',
  )

  const overLimit = buildProperties(
    summaryView(document, ids.slice(0, MULTI_SELECTION_EXACT_LIMIT + 1)),
  )
  assert.equal(overLimit.multiSummary, true, '超过阈值走摘要')
  assert.equal(overLimit.multiCounts.found, MULTI_SELECTION_EXACT_LIMIT + 1)
})

test('属性：大选集摘要给出总数 / 节点框架面体块计数 / 截面材料，并提示跳过逐实体交集', () => {
  const document = largeDocument(101)
  const ids = largeMemberIds(document, 101)
  const properties = buildProperties(summaryView(document, ids))

  assert.equal(properties.multiSummary, true)
  assert.equal(properties.multiSelection, true)
  assert.equal(properties.multiEmpty, undefined)
  assert.match(properties.message, /已选 101 个构件/)
  assert.match(properties.message, /跳过逐实体属性交集/)
  assert.match(properties.message, /精确交集上限/)
  assert.match(properties.message, /要看单根的全部字段/)
  assert.doesNotMatch(properties.message, /。。/, '提示句不能拼出双句号')

  assert.equal(
    valueOf(properties, t('workbench.properties.summary.selected')),
    t('workbench.properties.summary.selected-value', { count: 101, found: 101 }),
  )
  assert.equal(valueOf(properties, t('workbench.properties.summary.nodes')), '0')
  assert.equal(valueOf(properties, t('workbench.properties.summary.frames')), '101')
  assert.equal(valueOf(properties, t('workbench.properties.summary.surfaces')), '0')
  assert.equal(valueOf(properties, t('workbench.properties.summary.solids')), '0')
  assert.equal(valueOf(properties, t('workbench.section')), 'KL-1 300×600 #sec-10')
  assert.equal(valueOf(properties, t('workbench.material')), 'C30（混凝土）')
  assert.equal(properties.multiCounts.frames, 101)
  assert.equal(properties.multiCounts.found, 101)
  // 摘要行仍按既有规则分类：截面在几何、材料在物理。
  assert.ok(properties.tabs.geometry.some((row) => row.label === t('workbench.section')))
  assert.ok(properties.tabs.physical.some((row) => row.label === t('workbench.material')))
})

test('属性：大选集摘要的截面 / 材料分布按次数排序，只展开前 3 种', () => {
  const document = largeDocument(40)
  const other = document.members[3]
  const extras = []
  for (let index = 0; index < 30; index += 1) {
    extras.push({ ...other, id: 2000 + index, name: `B${index}` })
  }
  document.frameSections.push(
    { id: 'sec-90', name: 'S90', family: 'frame', parts: [{ materialId: 'mat-20' }] },
    { id: 'sec-91', name: 'S91', family: 'frame', parts: [{ materialId: 'mat-20' }] },
  )
  for (let index = 0; index < 20; index += 1) {
    extras.push({ ...other, id: 3000 + index, sectionId: 'sec-90', name: `S90-${index}` })
  }
  for (let index = 0; index < 11; index += 1) {
    extras.push({ ...other, id: 4000 + index, sectionId: 'sec-91', name: `S91-${index}` })
  }
  document.members = [...document.members, ...extras]
  const members = document.members
    .filter((member) => member.id >= 1000 && member.id < 5000)
    .map((member) => member.id)
  const properties = buildProperties(summaryView(document, members))

  assert.equal(properties.multiSummary, true)
  const section = valueOf(properties, t('workbench.section'))
  assert.match(section, /^多种（4 种）：/)
  assert.match(section, /#sec-10 ×40/)
  assert.match(section, /#sec-11 ×30/)
  assert.match(section, /#sec-90 ×20/)
  assert.doesNotMatch(section, /#sec-91/, '只展开前 3 种，第 4 种只体现在种类数里')
  assert.match(section, /、/, '分布项用顿号连接')
  assert.equal(valueOf(properties, t('workbench.material')), 'C30（混凝土）')
})

test('属性：大选集摘要对重复 id 按选中次数计数、缺失 id 只落在「文档中」差额里', () => {
  const document = largeDocument(60)
  const existing = largeMemberIds(document, 1)[0]
  const members = [
    ...Array.from({ length: 60 }, () => existing),
    ...Array.from({ length: 41 }, () => 999999),
  ]
  const properties = buildProperties(summaryView(document, members))
  assert.equal(properties.multiSummary, true)
  assert.equal(
    valueOf(properties, t('workbench.properties.summary.selected')),
    t('workbench.properties.summary.selected-value', { count: 101, found: 60 }),
  )
  assert.equal(valueOf(properties, t('workbench.properties.summary.frames')), '60')
  assert.equal(valueOf(properties, t('workbench.properties.summary.nodes')), '0')
  assert.equal(properties.multiCounts.found, 60)

  const noneFound = buildProperties(
    summaryView(document, Array.from({ length: 101 }, () => 888888)),
  )
  assert.equal(noneFound.multiSummary, true)
  assert.equal(
    noneFound.rows.find(
      (row) => row.label === t('workbench.properties.summary.selected'),
    )?.value,
    t('workbench.properties.summary.selected-value', { count: 101, found: 0 }),
  )
  assert.equal(valueOf(noneFound, t('workbench.properties.summary.frames')), '0')
  assert.equal(valueOf(noneFound, t('workbench.section')), undefined, '没有命中构件就不造截面行')
  assert.equal(noneFound.multiEmpty, undefined)
})

test('属性：小选集里的重复 / 缺失 id 仍按既有语义求交集', () => {
  const document = sampleDocument()
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 1, 999], nodes: [] },
  })
  assert.equal(properties.multiSummary, undefined)
  assert.equal(properties.multiCounts.found, 2, '重复的 1 命中两次，缺失的 999 不命中')
  assert.equal(valueOf(properties, t('workbench.name')), 'C1')
  assert.equal(valueOf(properties, t('workbench.section')), 'KL-1 300×600 #sec-10')
  assert.match(properties.message, /已选 3 个构件/)
})

test('属性：大选集只选节点时给出节点计数，不伪造截面 / 材料行', () => {
  const document = sampleDocument()
  for (let index = 0; index < 101; index += 1) {
    document.joints.push({ id: 5000 + index, coords: [index + 50, 0, 0] })
  }
  const nodes = document.joints.filter((joint) => joint.id >= 5000).map((joint) => joint.id)
  const properties = buildProperties({
    document,
    selection: { kind: 'node', id: nodes[0] },
    selectionSet: { members: [], nodes },
  })
  assert.equal(properties.multiSummary, true)
  assert.match(properties.message, /（101 个节点）/)
  assert.equal(valueOf(properties, t('workbench.properties.summary.nodes')), '101')
  assert.equal(valueOf(properties, t('workbench.properties.summary.frames')), '0')
  assert.equal(valueOf(properties, t('workbench.section')), undefined)
  assert.equal(valueOf(properties, t('workbench.material')), undefined)
})

test('属性：旧 vnode 路径渲染大选集摘要（提示 + 计数 + 截面）', () => {
  const document = largeDocument(101)
  const ids = largeMemberIds(document, 101)
  const text = vnodeText(renderProperties(summaryView(document, ids)))
  assert.match(text, /跳过逐实体属性交集/)
  assert.match(text, /共 101 个（文档中 101 个）/)
  assert.match(text, /框架/)
  assert.match(text, /KL-1 300×600 #sec-10/)
  assert.match(text, /C30（混凝土）/)
})
