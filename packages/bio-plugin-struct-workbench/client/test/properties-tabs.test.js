/**
 * P165：属性面板三标签（几何 / 物理 / 荷载）。
 *
 * 这些用例锁的是**决策点**，不是“渲染成功”：
 *  - 每一行恰好属于一个标签（不允许同一字段同时出现在几何与物理）；
 *  - 荷载只按文档锚定展示：构件 / 结点 / 支座有目标，截面 / 材料 / 分组明确空态；
 *  - 多选取并集并按 `pattern + 下标` 去重，超过 20 条只报剩余数量；
 *  - 标签是面板会话状态：切选中不回到几何，方向键可切换；
 *  - 旧“更多属性…”折叠已移除，不再有 toggle-more 入口。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  PROPERTY_LOAD_LIMIT,
  PROPERTY_TABS,
  buildProperties,
  createPropertiesUi,
  propertyTabLabel,
  renderProperties,
} from '../properties.js'
import { deriveNodes } from '../nodes.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

function labelsOf(rows) {
  return rows.map((row) => row.label)
}

function tabButton(root, tab) {
  return collectElements(
    root,
    (element) => element.tagName === 'BUTTON' && element.dataset?.tab === tab,
  )[0]
}

function tabOf(root, tab) {
  return collectElements(
    root,
    (element) => element.getAttribute('role') === 'tab' && element.dataset?.tab === tab,
  )[0]
}

/** 结点 id 是派生产物：用同一份 `deriveNodes` 找坐标对应的结点。 */
function nodeIdAt(document, point) {
  const node = deriveNodes(document).nodes.find((item) =>
    item.point.every((value, index) => Math.abs(value - point[index]) < 1e-6),
  )
  assert.ok(node, `坐标 ${point.join(',')} 应有派生结点`)
  return node.id
}

test('标签：顺序固定为 几何 / 物理 / 荷载，默认几何', () => {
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

test('荷载：选中构件显示真正作用在它身上的荷载，按样式分组并带端部', () => {
  const properties = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 3 },
  })
  const loads = properties.tabs.loads
  assert.equal(loads.empty, false)
  assert.equal(loads.total, 1)
  assert.equal(loads.groups.length, 1)
  assert.equal(loads.groups[0].title, '恒载样式')
  assert.deepEqual(loads.groups[0].cases, ['恒载', '恒载+风载'])
  assert.equal(loads.groups[0].items[0].label, t('workbench.load.type.nodal'))
  assert.match(loads.groups[0].items[0].value, /FZ -60 kN/)
  assert.match(loads.groups[0].items[0].value, /起点 i/)

  const wind = buildProperties({
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
  }).tabs.loads
  assert.equal(wind.groups[0].title, '风载样式')
  assert.match(wind.groups[0].items[0].value, /FX 30 kN/)
  assert.match(wind.groups[0].items[0].value, /终点 j/)
})

test('荷载：节点选择按坐标锚点收结点荷载，显示构件与端部', () => {
  const document = sampleDocument()
  const member3 = document.members.find((member) => member.id === 3)
  const nodeId = nodeIdAt(document, member3.points[0])
  const loads = buildProperties({ document, selection: { kind: 'node', id: nodeId } }).tabs.loads
  assert.equal(loads.empty, false)
  // 该结点同时是构件 3 的 i 端与构件 1 的 j 端：两条端部荷载都应收进来。
  assert.equal(loads.total, 2)
  const values = loads.groups.flatMap((group) => group.items.map((item) => item.value))
  assert.ok(values.some((value) => /FZ -60 kN/.test(value) && /构件 #3/.test(value) && /起点 i/.test(value)))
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
  assert.match(loads.groups[0].items[0].value, /FZ -60 kN/)
  assert.match(loads.groups[0].items[0].value, /构件 #3/)
  assert.match(loads.groups[0].items[0].value, /起点 i/)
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
  assert.ok(values.some((value) => /FX 30 kN/.test(value) && /构件 #1/.test(value)))
  assert.ok(values.some((value) => /FZ -60 kN/.test(value) && /构件 #3/.test(value)))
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

test('渲染（旧 DOM 路径）：默认几何，点击物理 / 荷载切换；无“更多属性”', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    ui: createPropertiesUi(() => {}),
  }
  let root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(root.textContent.includes('更多属性'), false, '旧的更多属性折叠必须移除')
  assert.equal(collectElements(root, (element) => element.dataset?.action === 'toggle-more').length, 0)
  const strip = collectElements(root, (element) => element.getAttribute('role') === 'tablist')[0]
  assert.ok(strip, '应有 role=tablist')
  assert.equal(tabOf(root, 'geometry').getAttribute('aria-selected'), 'true')
  assert.equal(tabOf(root, 'physical').getAttribute('aria-selected'), 'false')
  assert.match(root.textContent, /KL-1 300×600 #10/)
  assert.doesNotMatch(root.textContent, /3e7 kN\/m²/)

  tabButton(root, 'physical').dispatch('click')
  assert.equal(view.ui.activeTab, 'physical')
  root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(tabOf(root, 'physical').getAttribute('aria-selected'), 'true')
  assert.match(root.textContent, /3e7 kN\/m²/)
  assert.doesNotMatch(root.textContent, /KL-1 300×600 #10/, '物理标签不重复几何行')

  tabButton(root, 'loads').dispatch('click')
  root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(tabOf(root, 'loads').getAttribute('aria-selected'), 'true')
  assert.match(root.textContent, /风载样式/)
  assert.match(root.textContent, /FX 30 kN/)
})

test('渲染（旧 DOM 路径）：切换选中保留当前标签；方向键循环', () => {
  const document = sampleDocument()
  const ui = createPropertiesUi(() => {})
  ui.setActiveTab('physical')
  const view = { document, selection: { kind: 'member', id: 1 }, ui }
  let root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(tabOf(root, 'physical').getAttribute('aria-selected'), 'true')

  const materialView = { document, selection: { kind: 'material', id: 20 }, ui }
  root = renderDom(renderProperties(materialView), createStubDocument())
  assert.equal(tabOf(root, 'physical').getAttribute('aria-selected'), 'true')
  assert.match(root.textContent, /3e7 kN\/m²/)

  tabButton(root, 'physical').dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ui.activeTab, 'loads')
  root = renderDom(renderProperties(materialView), createStubDocument())
  assert.equal(tabOf(root, 'loads').getAttribute('aria-selected'), 'true')
  tabButton(root, 'loads').dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ui.activeTab, 'geometry')
  tabButton(renderDom(renderProperties(materialView), createStubDocument()), 'geometry').dispatch(
    'keydown',
    { key: 'ArrowLeft' },
  )
  assert.equal(ui.activeTab, 'loads')
})

test('无障碍：标签有 role/aria-selected/roving tabindex，内容区是 tabpanel', () => {
  const root = renderDom(
    renderProperties({
      document: sampleDocument(),
      selection: { kind: 'member', id: 1 },
      ui: createPropertiesUi(() => {}),
    }),
    createStubDocument(),
  )
  const active = tabOf(root, 'geometry')
  const inactive = tabOf(root, 'physical')
  assert.equal(active.getAttribute('role'), 'tab')
  assert.equal(active.getAttribute('aria-selected'), 'true')
  assert.equal(active.getAttribute('tabindex'), '0')
  assert.equal(inactive.getAttribute('tabindex'), '-1')
  assert.equal(active.getAttribute('aria-controls'), 'bio-properties-panel-geometry')
  const panel = collectElements(root, (element) => element.getAttribute('role') === 'tabpanel')[0]
  assert.ok(panel)
  assert.equal(panel.getAttribute('tabindex'), '0', 'Tab 应能从标签条进入内容区')
  assert.equal(panel.getAttribute('id'), 'bio-properties-panel-geometry')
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
  assert.match(root.textContent, /3e7 kN\/m²/)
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
