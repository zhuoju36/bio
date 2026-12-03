/**
 * P165 / P338：属性面板的几何 / 物理 / 荷载分类。
 *
 * 这些用例锁的是**决策点**，不是“渲染成功”：
 *  - 每一行恰好属于一个分类（不允许同一字段同时出现在几何与物理）；
 *  - 荷载只按文档锚定展示：构件 / 结点 / 支座有目标，截面 / 材料 / 分组明确空态；
 *  - 多选取并集并按 `pattern + 下标` 去重，超过 20 条只报剩余数量；
 *  - 三个分类块**同时**纵向渲染（P338 删除标签页），某块为空也保留标题 + 空态；
 *  - 旧“更多属性…”折叠已移除，不再有 toggle-more 入口。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PropertyInspector } from '../../../bio-ui/src/property-inspector.ts'
import { StubDocument, allElements } from '../../../bio-ui/src/test-dom.ts'
import { t } from '../i18n.js'
import {
  PROPERTY_LOAD_LIMIT,
  PROPERTY_TABS,
  buildProperties,
  createPropertiesUi,
  propertyTabLabel,
  renderProperties,
} from '../properties.js'
import { jointIdAtPoint } from '../nodes.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

function labelsOf(rows) {
  return rows.map((row) => row.label)
}

function blocksOf(root) {
  return collectElements(
    root,
    (element) => element.tagName === 'SECTION' && element.dataset?.block !== undefined,
  )
}

function tablesOf(root) {
  return collectElements(
    root,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(/\s+/).includes('bio-properties-table'),
  )
}

/** v7：坐标按 `nodeKey` 容差映射到 joint id（与刚性连接对话框同一口径）。 */
function nodeIdAt(document, point) {
  const id = jointIdAtPoint(document, point)
  assert.ok(id !== undefined, `坐标 ${point.join(',')} 应有 joint`)
  return id
}

test('分类：顺序固定为 几何 / 物理 / 荷载；activeTab 只是兼容状态', () => {
  assert.deepEqual([...PROPERTY_TABS], ['geometry', 'physical', 'loads'])
  assert.equal(propertyTabLabel('geometry'), t('workbench.properties.tab.geometry'))
  assert.equal(propertyTabLabel('physical'), t('workbench.properties.tab.physical'))
  assert.equal(propertyTabLabel('loads'), t('workbench.properties.tab.loads'))
  const ui = createPropertiesUi(() => {})
  assert.equal(ui.activeTab, 'geometry')
  ui.setActiveTab('loads')
  assert.equal(ui.activeTab, 'loads')
  ui.setActiveTab('不存在')
  assert.equal(ui.activeTab, 'geometry')
})

test('分类：构件每一行恰好在一个标签；几何 / 物理集合符合语义', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  })
  const geometry = labelsOf(properties.tabs.geometry)
  const physical = labelsOf(properties.tabs.physical)
  assert.deepEqual(
    [...geometry, ...physical].sort(),
    labelsOf(properties.rows).sort(),
    '两标签并集必须等于字段清单',
  )
  for (const label of geometry) {
    assert.equal(physical.includes(label), false, `「${label}」不得同时出现在物理`)
  }
  assert.ok(geometry.includes(t('workbench.entity')))
  assert.ok(geometry.includes(t('workbench.section')))
  assert.ok(geometry.includes(t('workbench.dimensions')))
  assert.ok(geometry.includes('β'))
  assert.ok(geometry.includes(t('workbench.offset')))
  assert.ok(geometry.includes(t('workbench.properties.segments')))
  assert.ok(physical.includes(t('workbench.material')))
  assert.ok(physical.includes(t('workbench.elastic-modulus')))
  assert.ok(physical.includes(t('workbench.density')))
  assert.ok(physical.includes(t('workbench.properties.releases')))
  assert.equal(geometry.includes(t('workbench.elastic-modulus')), false)
})

test('分类：材料 / 截面 / 分组 / 连接 / 刚性连接的行也各只出现一次', () => {
  const document = sampleDocument({
    links: [{ id: 12, positions: [[0, 0, 4], [1, 0, 4]], stiffness: [0, 0, 1e6, 0, 0, 0] }],
    rigidLinks: [{ id: 13, positions: [[0, 0, 4], [1, 0, 4]] }],
  })
  for (const selection of [
    { kind: 'material', id: 20 },
    { kind: 'section', id: 10 },
    { kind: 'group', id: 30 },
    { kind: 'link', id: 12 },
    { kind: 'rigid-link', id: 13 },
  ]) {
    const properties = buildProperties({ document, selection })
    const all = [...properties.tabs.geometry, ...properties.tabs.physical].map((row) => row.label)
    assert.equal(new Set(all).size, all.length, `${selection.kind} 有跨标签重复行`)
    assert.equal(all.length, properties.rows.length)
  }
})

test('荷载：选中构件按端点 joint 收该 joint 上的结点荷载（v7 锚点语义）', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 3 },
  })
  const loads = properties.tabs.loads
  assert.equal(loads.empty, false)
  // v7 的结点荷载锚在 joint 上：夹具里两条荷载都在 [0,0,4]（构件 1 j 端 /
  // 构件 3 i 端共用）。因此选中构件 3 会看到**两条**——joint 不再区分
  // "当初写的是哪根构件的端点"，这正是 v7 的锚点语义。
  assert.equal(loads.total, 2)
  assert.equal(loads.groups.length, 2)
  assert.deepEqual(
    loads.groups.map((group) => group.title),
    ['恒载样式', '风载样式'],
  )
  assert.deepEqual(loads.groups[0].cases, ['恒载', '恒载+风载'])
  assert.equal(loads.groups[0].items[0].label, t('workbench.load.type.nodal'))
  assert.match(loads.groups[0].items[0].value, /FZ -60 kN/)
  assert.match(loads.groups[0].items[0].value, /起点 i/)

  const wind = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  }).tabs.loads
  assert.equal(wind.total, 2)
  const windGroup = wind.groups.find((group) => group.title === '风载样式')
  assert.ok(windGroup, '风载样式必须出现在构件 1 的荷载里')
  assert.match(windGroup.items[0].value, /FX 30 kN/)
  assert.match(windGroup.items[0].value, /终点 j/)
})

test('荷载：节点选择按坐标锚点收结点荷载，显示构件与端部', () => {
  const document = sampleDocument()
  // v7：构件只存 joint 引用；结点 id 由 joint 坐标反查（与属性面板同一口径）。
  const member3 = document.members.find((member) => member.id === 3)
  const nodeId = member3.joints[0]
  const loads = buildProperties({ document, selection: { kind: 'node', id: nodeId } }).tabs.loads
  assert.equal(loads.empty, false)
  // 该结点同时是构件 3 的 i 端与构件 1 的 j 端：两条端部荷载都应收进来。
  assert.equal(loads.total, 2)
  const values = loads.groups.flatMap((group) => group.items.map((item) => item.value))
  // 两条荷载锚在同一个 joint；节点规范化取 member id 最小（构件 #1 j 端），
  // 所以显示的是同一个锚点，但荷载本身两条都在。
  assert.ok(values.some((value) => /FZ -60 kN/.test(value) && /构件 #1/.test(value) && /终点 j/.test(value)))
  assert.ok(values.some((value) => /FX 30 kN/.test(value) && /构件 #1/.test(value) && /终点 j/.test(value)))
})

test('荷载：支座按 support.target 收该构件该端的荷载', () => {
  const document = sampleDocument({
    supports: [
      { id: 8, target: { kind: 'member-end', member: 3, end: 'i' }, preset: 'fixed' },
    ],
  })
  const loads = buildProperties({ document, selection: { kind: 'support', id: 8 } }).tabs.loads
  assert.equal(loads.empty, false)
  // 支座锚 joint；显示端部按 member id 最小规范化（构件 #1 j 端）。
  assert.match(loads.groups[0].items[0].value, /FZ -60 kN/)
  assert.match(loads.groups[0].items[0].value, /构件 #1/)
  assert.match(loads.groups[0].items[0].value, /终点 j/)
})

test('荷载：截面 / 材料 / 分组没有目标，给明确空态而不是捏造行', () => {
  for (const selection of [
    { kind: 'section', id: 10 },
    { kind: 'material', id: 20 },
    { kind: 'group', id: 30 },
  ]) {
    const loads = buildProperties({ document: sampleDocument(), selection }).tabs.loads
    assert.equal(loads.empty, true, `${selection.kind} 应空态`)
    assert.equal(loads.groups.length, 0)
    assert.equal(loads.message, t('workbench.properties.loads.empty'))
    assert.equal(loads.hint, t('workbench.properties.loads.hint'))
    const text = vnodeText(renderProperties({ document: sampleDocument(), selection, ui: activeUi('loads') }))
    assert.match(text, /当前选择没有可显示的荷载/)
    assert.match(text, /荷载在「荷载」页编辑/)
  }
})

test('荷载：多选取并集并去重，行内带构件 id', () => {
  const document = sampleDocument()
  const view = {
    document,
    selection: { kind: 'member', id: 1 },
    // 重复的 1 只应产生一份；3 的荷载也合并进来。
    selectionSet: { members: [1, 1, 3], nodes: [] },
  }
  const loads = buildProperties(view).tabs.loads
  assert.equal(loads.total, 2)
  assert.equal(loads.shown, 2)
  const values = loads.groups.flatMap((group) => group.items.map((item) => item.value))
  assert.equal(values.length, 2)
  // 目标含多个构件时行内带构件 id；两条荷载都在 shared joint，第一个匹配目标
  // 是构件 #1（member id 最小）。
  assert.ok(values.some((value) => /FX 30 kN/.test(value) && /构件 #1/.test(value)))
  assert.ok(values.some((value) => /FZ -60 kN/.test(value) && /构件 #1/.test(value)))
})

test('荷载：超过上限只显示前 20 条并给出“还有 N 条”', () => {
  const loads = Array.from({ length: 25 }, () => ({
    kind: 'nodal',
    member: 3,
    end: 'i',
    components: { fz: -1000 },
  }))
  const document = sampleDocument({
    patterns: [{ id: 40, name: '恒载样式', kind: 'dead', loads }],
    loadCases: [],
  })
  const tab = buildProperties({ document, selection: { kind: 'member', id: 3 } }).tabs.loads
  assert.equal(tab.total, 25)
  assert.equal(tab.shown, PROPERTY_LOAD_LIMIT)
  assert.equal(tab.remaining, 5)
  const text = vnodeText(renderProperties({ document, selection: { kind: 'member', id: 3 }, ui: activeUi('loads') }))
  assert.match(text, /还有 5 条未显示/)
})

test('渲染（旧 DOM 路径）：几何 / 物理 / 荷载三块同时可见，无标签页', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    ui: createPropertiesUi(() => {}),
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(root.textContent.includes('更多属性'), false, '旧的更多属性折叠必须移除')
  assert.equal(collectElements(root, (element) => element.dataset?.action === 'toggle-more').length, 0)
  // P338：tablist / tab / tabpanel 机制整体删除。
  assert.equal(
    collectElements(
      root,
      (element) =>
        typeof element.className === 'string' &&
        element.className.split(/\s+/).includes('bio-properties-tab'),
    ).length,
    0,
    '不再有 .bio-properties-tab',
  )
  assert.equal(collectElements(root, (element) => element.getAttribute('role') === 'tablist').length, 0)
  assert.equal(collectElements(root, (element) => element.getAttribute('role') === 'tab').length, 0)
  assert.equal(collectElements(root, (element) => element.getAttribute('role') === 'tabpanel').length, 0)

  const blocks = blocksOf(root)
  assert.deepEqual(
    blocks.map((block) => block.dataset.block),
    ['geometry', 'physical', 'loads'],
    '三块从上到下固定为几何 / 物理 / 荷载',
  )
  for (const block of blocks) {
    assert.ok(
      collectElements(block, (element) => element.tagName === 'H4').length === 1,
      `${block.dataset.block} 块有小标题`,
    )
  }

  const tables = tablesOf(root)
  assert.equal(tables.length, 3, '同时出现三张属性表（几何 / 物理 / 荷载）')
  for (const table of tables) {
    assert.match(table.textContent, /属性/)
    assert.match(table.textContent, /值/)
  }
  const geometryText = blocks[0].textContent
  const physicalText = blocks[1].textContent
  const loadsText = blocks[2].textContent
  assert.match(geometryText, /KL-1 300×600 #10/)
  assert.match(geometryText, /β/)
  assert.doesNotMatch(geometryText, /C30 #20/, '物理行不混进几何块')
  assert.match(physicalText, /C30 #20/)
  assert.match(physicalText, /3e\+7 kPa/)
  assert.doesNotMatch(physicalText, /KL-1 300×600 #10/, '几何行不混进物理块')
  assert.match(loadsText, /风载样式/)
  assert.match(loadsText, /FX 30 kN/)
})

test('渲染（旧 DOM 路径）：空块也保留标题 + 空态，不隐藏整块', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'section', id: 10 },
    ui: createPropertiesUi(() => {}),
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  const blocks = blocksOf(root)
  assert.deepEqual(
    blocks.map((block) => block.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  const loadsBlock = blocks[2]
  assert.match(loadsBlock.textContent, /荷载/)
  assert.match(loadsBlock.textContent, /当前选择没有可显示的荷载/)
  assert.match(loadsBlock.textContent, /荷载在「荷载」页编辑/)
  assert.equal(
    collectElements(loadsBlock, (element) =>
      typeof element.className === 'string' && element.className.includes('bio-properties-loads-table'),
    ).length,
    0,
    '空荷载不渲染空表',
  )

  // 分组没有物理属性：物理块同样保留标题 + 空态。
  const groupRoot = renderDom(
    renderProperties({
      document: sampleDocument(),
      selection: { kind: 'group', id: 30 },
      ui: createPropertiesUi(() => {}),
    }),
    createStubDocument(),
  );
  const physicalBlock = blocksOf(groupRoot).find((block) => block.dataset.block === 'physical')
  assert.match(physicalBlock.textContent, /物理/)
  assert.match(physicalBlock.textContent, /没有可显示的物理属性/)
})

test('渲染（旧 DOM 路径）：setActiveTab 只更新兼容状态，不改变渲染', () => {
  const document = sampleDocument()
  const ui = createPropertiesUi(() => {})
  const view = { document, selection: { kind: 'member', id: 1 }, ui }
  const before = renderDom(renderProperties(view), createStubDocument())
  const beforeText = before.textContent
  ui.setActiveTab('loads')
  assert.equal(ui.activeTab, 'loads', '兼容状态仍可读写')
  const after = renderDom(renderProperties(view), createStubDocument())
  assert.equal(after.textContent, beforeText, '写 activeTab 不再切走几何 / 物理')
  assert.equal(
    collectElements(after, (element) => element.getAttribute('role') === 'tablist').length,
    0,
  )

  // 换选中仍是三块同时可见（不再有“当前标签”被保留的行为）。
  const materialView = { document, selection: { kind: 'material', id: 20 }, ui }
  const materialRoot = renderDom(renderProperties(materialView), createStubDocument())
  assert.deepEqual(
    blocksOf(materialRoot).map((block) => block.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  assert.match(materialRoot.textContent, /3e\+7 kPa/)
})

test('无障碍：三块标题 id 唯一，section 用 aria-labelledby 指向自己的标题', () => {
  const root = renderDom(
    renderProperties({
      document: sampleDocument(),
      selection: { kind: 'member', id: 1 },
      ui: createPropertiesUi(() => {}),
    }),
    createStubDocument(),
  )
  const ids = collectElements(root, (element) => element.id !== '' && element.id !== undefined).map(
    (element) => element.id,
  )
  assert.equal(new Set(ids).size, ids.length, `三块同时可见时不得出现重复 id：${ids.join(', ')}`)
  for (const block of blocksOf(root)) {
    const heading = collectElements(block, (element) => element.tagName === 'H4')[0]
    assert.ok(heading, `${block.dataset.block} 有小标题`)
    assert.equal(heading.getAttribute('id'), `bio-properties-block-${block.dataset.block}-heading`)
    assert.equal(block.getAttribute('aria-labelledby'), heading.getAttribute('id'))
    assert.match(heading.textContent, /几何|物理|荷载/)
  }
  assert.equal(collectElements(root, (element) => element.getAttribute('role') === 'tablist').length, 0)
})

/**
 * 真实 `bio-ui` 检查器（不是替身）：三块同时挂载后，几何块仍可编辑、行内错误
 * 与焦点在重绘后仍工作——标签页删除不能把 P330 的交互一起删掉。
 */
function primitiveUi() {
  const unexpected = () => {
    throw new Error('本用例只应使用 PropertyInspector')
  }
  return {
    PropertyInspector,
    Button: unexpected,
    Card: unexpected,
    Checkbox: unexpected,
    Field: unexpected,
    FormRow: unexpected,
    Section: unexpected,
    Select: unexpected,
    StatusChip: unexpected,
    TextInput: unexpected,
    Toolbar: unexpected,
  }
}

test('原语路径（真实检查器）：三块同时挂载，几何可编辑、错误与焦点仍工作', () => {
  const doc = new StubDocument()
  const ui = createPropertiesUi(() => {})
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    ui,
    api: { ui: primitiveUi() },
  }
  const root = renderDom(renderProperties(view), doc)
  doc.body.append(root)

  let elements = allElements(root)
  assert.deepEqual(
    elements.filter((element) => element.dataset.block !== undefined).map((element) => element.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  assert.equal(
    elements.filter((element) => element.classList.contains('bio-ui-inspector')).length,
    3,
    '三块各一个检查器（同时挂载，不需要切标签）',
  )
  const physical = elements.find((element) => element.dataset.block === 'physical')
  assert.equal(
    allElements(physical).filter((element) => element.tagName === 'INPUT').length,
    0,
    '物理块只读',
  )

  // 编辑：β 输入产生脏标记（不提交网络；提交语义由 properties-inspector 覆盖）。
  const beta = elements.find((element) => element.classList.contains('bio-properties-beta-input'))
  assert.ok(beta, '几何块有 β 输入')
  beta.value = '15'
  beta.dispatch('input')
  const betaRow = beta.parentNode?.parentNode
  assert.match(betaRow.className, /is-dirty/)
  beta.focus()
  assert.equal(doc.activeElement, beta)

  // 错误：行内错误经 view.ui.inspectorErrors 回填，重绘后仍显示并可读。
  ui.inspectorErrors.set('beta', '测试错误')
  const second = renderDom(renderProperties(view), doc)
  doc.body.append(second)
  elements = allElements(second)
  const betaAgain = elements.find((element) =>
    element.classList.contains('bio-properties-beta-input'),
  )
  assert.equal(betaAgain.value, '15', '重绘保留未提交草稿')
  assert.equal(doc.activeElement, betaAgain, '重绘后焦点仍在 β 行')
  const error = elements.find(
    (element) => element.classList.contains('bio-ui-inspector-error') && element.hidden === false,
  )
  assert.equal(error.textContent, '测试错误')
  assert.equal(error.getAttribute('role'), 'alert')
  assert.equal(betaAgain.getAttribute('aria-invalid'), 'true')
})

function activeUi(tab) {
  const ui = createPropertiesUi(() => {})
  ui.setActiveTab(tab)
  return ui
}

const SOLID_CUBE = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

function memberPlusSolidDocument() {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 3
      ? { id: 3, kind: 'solid', materialId: 20, vertices: SOLID_CUBE }
      : member,
  )
  return document
}

test('多选：2 个构件的交集，相同值给具体值，不同值写「多种」', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 2], nodes: [] },
  })
  const valueOf = (label) => properties.rows.find((row) => row.label === label)?.value
  assert.equal(valueOf(t('workbench.section')), 'KL-1 300×600 #10')
  assert.equal(valueOf(t('workbench.material')), 'C30 #20')
  assert.equal(valueOf(t('workbench.kind')), t('workbench.frame'))
  assert.equal(valueOf(t('workbench.name')), '多种')
})

test('多选：只存在于一个实体的属性整行隐藏（框架 + 体块）', () => {
  const document = memberPlusSolidDocument()
  const properties = buildProperties({
    document,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 3], nodes: [] },
  })
  const labels = properties.rows.map((row) => row.label)
  // 体块独有：单元类型 / 顶点坐标；框架独有：β / 偏心 / 细分段数 / 释放。
  for (const hidden of [
    t('workbench.properties.solid.element'),
    t('workbench.properties.solid.vertices'),
    t('workbench.properties.solid.vertex', { index: '1' }),
    'β',
    t('workbench.offset'),
    t('workbench.properties.segments'),
    t('workbench.properties.releases'),
  ]) {
    assert.equal(labels.includes(hidden), false, `「${hidden}」只存在于一个实体，应隐藏`)
  }
  // 共同属性仍在；值不同写「多种」。
  assert.ok(labels.includes(t('workbench.entity')))
  assert.ok(labels.includes(t('workbench.kind')))
  assert.ok(labels.includes(t('workbench.section')))
  assert.equal(
    properties.rows.find((row) => row.label === t('workbench.kind'))?.value,
    t('workbench.properties.multi-value'),
  )
  assert.equal(
    properties.rows.find((row) => row.label === t('workbench.material'))?.value,
    'C30 #20',
  )
})

test('多选：几何 / 物理表格严格按交集，表格里出现「多种」', () => {
  const document = memberPlusSolidDocument()
  const ui = createPropertiesUi(() => {})
  const view = {
    document,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 3], nodes: [] },
    ui,
  }
  let root = renderDom(renderProperties(view), createStubDocument())
  assert.match(root.textContent, /多种/)
  assert.doesNotMatch(root.textContent, /单元类型/, '体块独有属性不得出现在几何表')
  const geometryTable = collectElements(
    root,
    (element) => typeof element.className === 'string' && element.className.includes('bio-properties-table'),
  )[0]
  assert.ok(geometryTable)
  assert.match(geometryTable.textContent, /属性/)
  assert.match(geometryTable.textContent, /值/)

  ui.setActiveTab('physical')
  root = renderDom(renderProperties(view), createStubDocument())
  assert.match(root.textContent, /C30 #20/)
  assert.match(root.textContent, /3e\+7 kPa/)
})

test('单选：表格逐行给属性，不受多选交集规则影响', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  })
  const root = renderDom(
    renderProperties({
      document: sampleDocument(),
      selection: { kind: 'member', id: 1 },
      ui: createPropertiesUi(() => {}),
    }),
    createStubDocument(),
  )
  const table = collectElements(
    root,
    (element) => typeof element.className === 'string' && element.className.includes('bio-properties-table'),
  )[0]
  const bodyRows = collectElements(table, (element) => element.tagName === 'TR').slice(1)
  assert.equal(bodyRows.length, properties.tabs.geometry.length)
  assert.equal(table.textContent.includes('多种'), false)
})

test('变截面：几何页只读回显 i/j 截面 + 插值 + 份数；没有 taper 整行不出现', () => {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === 1
      ? {
          ...member,
          taper: {
            kind: 'linear',
            stations: [
              { at: 0, sectionId: 10 },
              { at: 1, sectionId: 11 },
            ],
          },
          taperSegments: 4,
        }
      : member,
  )
  const withTaper = buildProperties({
    document,
    selection: { kind: 'member', id: 1 },
  })
  const row = withTaper.tabs.geometry.find(
    (item) => item.label === t('workbench.properties.taper'),
  )
  assert.ok(row, '有 taper 时必须出现「变截面」行')
  assert.match(row.value, /i #10 /)
  assert.match(row.value, /j #11 /)
  assert.match(row.value, /线性插值/)
  assert.match(row.value, /4 段\/区间/)
  assert.equal(
    withTaper.tabs.physical.some((item) => item.label === t('workbench.properties.taper')),
    false,
    '变截面属于几何标签',
  )

  const withoutTaper = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  })
  assert.equal(
    withoutTaper.rows.some((item) => item.label === t('workbench.properties.taper')),
    false,
    '常截面构件不出现「变截面」行',
  )
})

test('变截面多选：相同值给具体值、不同值「多种」、一端没有 taper 则整行隐藏', () => {
  const tapered = (member, kind = 'linear') =>
    member.id === 1 || member.id === 2
      ? {
          ...member,
          taper: {
            kind,
            stations: [
              { at: 0, sectionId: 10 },
              { at: 1, sectionId: 11 },
            ],
          },
          taperSegments: 4,
        }
      : member
  const same = sampleDocument()
  same.members = same.members.map((member) => tapered(member))
  const sameProps = buildProperties({
    document: same,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 2], nodes: [] },
  })
  const sameValue = sameProps.rows.find(
    (item) => item.label === t('workbench.properties.taper'),
  )?.value
  assert.match(sameValue, /i #10 /)

  const mixed = sampleDocument()
  mixed.members = mixed.members.map((member) => tapered(member, member.id === 2 ? 'stepped' : 'linear'))
  const mixedProps = buildProperties({
    document: mixed,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 2], nodes: [] },
  })
  assert.equal(
    mixedProps.rows.find((item) => item.label === t('workbench.properties.taper'))?.value,
    t('workbench.properties.multi-value'),
  )

  const oneTapered = sampleDocument()
  oneTapered.members = oneTapered.members.map((member) => tapered(member))
  const hiddenProps = buildProperties({
    document: oneTapered,
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 3], nodes: [] },
  })
  assert.equal(
    hiddenProps.rows.some((item) => item.label === t('workbench.properties.taper')),
    false,
    '交集里只在一根构件上存在的属性整行隐藏',
  )
})
