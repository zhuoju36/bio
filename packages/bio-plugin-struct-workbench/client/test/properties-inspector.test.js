/**
 * 属性面板的只读检查器（几何 / 物理 / 荷载）。
 *
 * 用户要求属性标签页只做**只读展示**：没有输入框 / 下拉框 / 复选框，也没有
 * “编辑 / 保存 / 取消”按钮；编辑统一在「指定」页的对话框完成。
 *
 * 这些用例锁的是：
 *  - 检查器行永远是只读行（即便宿主声明了 editable / validate 能力）；
 *  - β / 偏心 / 面行为 / 荷载条目仍然显示，信息不能因为“去编辑”而丢；
 *  - 原语路径渲染出的 DOM 里可编辑控件与按钮数量为 0；
 *  - 多选摘要与重绘（缓存 update）都不会把只读表变成可编辑表。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PropertyInspector } from '../../../bio-ui/src/property-inspector.ts'
import { StubDocument, allElements } from '../../../bio-ui/src/test-dom.ts'
import { t } from '../i18n.js'
import {
  buildLoadTab,
  buildInspectorGroups,
  buildLoadInspectorGroups,
  buildProperties,
  createPropertiesUi,
  renderProperties,
} from '../properties.js'
import { createStubDocument } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

/** 能跑真实检查器的原语宿主；其它原语在这些用例里不应被调用。 */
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

/** `root` 本身或其后代里满足条件的元素。 */
function collect(root, predicate) {
  return [root, ...allElements(root)].filter((element) => predicate(element))
}

/** 面板里所有“会写文档”的控件：输入框 / 下拉 / 文本域 / 按钮。 */
function editableControls(root) {
  return collect(root, (element) =>
    ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(element.tagName),
  )
}

function rowById(groups, id) {
  for (const group of groups) {
    const found = [
      ...(group.rows ?? []),
      ...(group.subgroups ?? []).flatMap((item) => item.rows),
    ].find((row) => row.id === id)
    if (found !== undefined) return found
  }
  return undefined
}

function loadTabFixture() {
  return {
    empty: false,
    total: 1,
    shown: 1,
    remaining: 0,
    groups: [
      {
        key: 'pattern:40',
        title: '恒载样式',
        cases: ['恒载', '恒载+风载'],
        patternId: 40,
        items: [
          {
            key: 'pattern:40:0',
            label: '节点荷载',
            value: 'FZ -60 kN · 起点 i',
            loadIndex: 0,
            load: { kind: 'nodal', member: 3, end: 'i', components: { fz: -60000 } },
          },
        ],
      },
    ],
  }
}

/* ─────────────────────── 数据层：永不可编辑 ─────────────────────── */

test('只读：几何行没有 kind / onChange / validate / 控件类名，β 与偏心仍是只读文本', () => {
  const document = sampleDocument()
  document.members[2] = { ...document.members[2], offsets: { i: [0, 0, -0.1] } }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  const groups = buildInspectorGroups('geometry', properties.tabs.geometry)

  assert.equal(groups.length, 1)
  assert.equal(groups[0].id, 'geometry')
  assert.equal(groups[0].subgroups, undefined, '不再有可编辑的偏心子分组')

  for (const row of groups[0].rows) {
    assert.equal(row.readonly, true, `行「${row.label}」必须只读`)
    assert.equal(row.kind, undefined, `行「${row.label}」不得声明控件类型`)
    assert.equal(row.onChange, undefined, `行「${row.label}」不得有提交回调`)
    assert.equal(row.validate, undefined, `行「${row.label}」不得有行级校验（没有输入就没有校验）`)
    assert.equal(row.controlClassName, undefined, `行「${row.label}」不得有输入控件定位器`)
    assert.equal(row.action, undefined, `行「${row.label}」不得有动作按钮`)
  }

  const beta = rowById(groups, 'beta')
  assert.equal(beta?.label, 'β')
  assert.equal(beta?.value, '0°')
  const offset = rowById(groups, 'offsets')
  assert.equal(offset?.label, t('workbench.offset'))
  assert.match(offset?.value ?? '', /i \(0, -100, 0\) mm/)

  // 面行为在物理块：仍显示当前值，不出现 select 选项。
  // 用一份新文档：`findDocumentById` 按文档对象身份缓存索引，原地替换
  // `document.members[2]` 后旧索引仍指向旧对象（生产里文档是整体替换的）。
  const surfaceDocument = sampleDocument()
  surfaceDocument.members[2] = {
    ...surfaceDocument.members[2],
    kind: 'surface',
    corners: [
      [0, 0, 4],
      [6, 0, 4],
      [6, 6, 4],
      [0, 6, 4],
    ],
  }
  const surface = buildProperties({
    document: surfaceDocument,
    selection: { kind: 'member', id: 3 },
  })
  const physical = buildInspectorGroups('physical', surface.tabs.physical)
  const behavior = rowById(physical, 'surface-behavior')
  assert.equal(behavior?.readonly, true)
  assert.equal(behavior?.kind, undefined)
  assert.equal(behavior?.options, undefined, '面行为不再有下拉选项')
  assert.equal(behavior?.value, t('workbench.surfaceBehavior.shell'))
})

test('只读：荷载条目只带值，没有「编辑」动作；样式 / 工况仍按跨列分组显示', () => {
  const groups = buildLoadInspectorGroups(loadTabFixture())
  assert.equal(groups.length, 1)
  assert.equal(groups[0].id, 'loads')
  const subgroup = groups[0].subgroups[0]
  assert.equal(subgroup.title, '恒载样式')
  assert.equal(subgroup.dataset.role, 'load-group', '保留既有 data-role="load-group" 定位器')
  assert.match(subgroup.note, /工况：恒载、恒载\+风载/)
  assert.equal(subgroup.rows.length, 1)
  const row = subgroup.rows[0]
  assert.equal(row.readonly, true)
  assert.equal(row.action, undefined, '属性面板不再有荷载「编辑」入口')
  assert.match(row.value, /FZ -60 kN/)
})

test('只读：面荷载条目显示导荷目标/分布，旧文档无 transfer 时显示派生默认', () => {
  const document = {
    members: [
      { id: 9, kind: 'surface', surface: { behavior: 'none' } },
      { id: 10, kind: 'surface' },
    ],
    patterns: [
      {
        id: 40,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'surface', member: 9, direction: 'gravity', q: -10_000 },
          {
            kind: 'surface',
            member: 10,
            direction: 'gravity',
            q: -10_000,
            transfer: { target: 'frames', distribution: 'one-way' },
          },
        ],
      },
    ],
    loadCases: [],
  }
  const tab = buildLoadTab({
    document,
    selection: { kind: 'member', id: 9 },
    selectionSet: { members: [9, 10], nodes: [] },
  })
  const values = tab.groups.flatMap((group) => group.items.map((item) => item.value))
  assert.equal(values.length, 2)
  assert.match(values[0] ?? '', /导荷 到框架 · 自动（旧文档兼容）/)
  assert.match(values[1] ?? '', /导荷 到框架 · 单向/)
})

/* ─────────────────────── 原语路径：DOM 里没有编辑控件 ─────────────────────── */

test('原语路径（真实检查器）：三块同时挂载，输入框 / 下拉 / 文本域 / 按钮数量为 0', () => {
  const doc = new StubDocument()
  const ui = createPropertiesUi()
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    ui,
    api: { ui: primitiveUi() },
  }
  const root = renderDom(renderProperties(view), doc)
  doc.body.append(root)

  const elements = allElements(root)
  assert.deepEqual(
    elements
      .filter((element) => element.dataset.block !== undefined)
      .map((element) => element.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  assert.equal(
    elements.filter((element) => element.classList.contains('bio-ui-inspector')).length,
    2,
    '几何 / 物理各一个检查器；荷载块空态用 note（节点荷载不属于构件）',
  )
  assert.equal(editableControls(root).length, 0, '面板 DOM 中不得有任何可编辑控件或按钮')
  assert.equal(elements.filter((element) => element.tagName === 'INPUT').length, 0)

  // 信息仍然完整：几何 / 物理 / 荷载的只读文本都在。
  const text = root.textContent
  assert.match(text, /KL-1 300×600 #sec-10/)
  assert.match(text, /β/)
  assert.match(text, /\d+°/)
  assert.match(text, /C30（混凝土）/)
  assert.match(text, /C30 30 GPa/)
  assert.match(text, /当前选择没有可显示的荷载/)
})

test('原语路径：重绘只更新只读表，不会重新长出输入框', () => {
  const doc = new StubDocument()
  const ui = createPropertiesUi()
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    ui,
    api: { ui: primitiveUi() },
  }
  const first = renderDom(renderProperties(view), doc)
  doc.body.append(first)
  const second = renderDom(renderProperties(view), doc)
  assert.equal(editableControls(second).length, 0)
  assert.equal(allElements(second).filter((el) => el.tagName === 'INPUT').length, 0)
  assert.match(second.textContent, /KL-1 300×600 #sec-10/)
})

test('原语路径：多选摘要仍正确（共同值给具体值、不同值「多种」），且全部只读', () => {
  const doc = new StubDocument()
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 2], nodes: [] },
    ui: createPropertiesUi(),
    api: { ui: primitiveUi() },
  }
  const root = renderDom(renderProperties(view), doc)
  doc.body.append(root)
  assert.match(root.textContent, /多种/)
  assert.match(root.textContent, /KL-1 300×600 #sec-10/)
  assert.equal(editableControls(root).length, 0)
})

test('原语路径：大选集摘要（计数 / 截面 / 跳过交集提示）仍正确且全部只读', () => {
  const document = sampleDocument()
  const base = document.members[0]
  const extras = []
  for (let index = 0; index < 101; index += 1) extras.push({ ...base, id: 1000 + index })
  document.members = [...document.members, ...extras]
  const members = document.members
    .filter((member) => member.id >= 1000)
    .slice(0, 101)
    .map((member) => member.id)
  const view = {
    document,
    selection: { kind: 'member', id: members[0] },
    selectionSet: { members, nodes: [] },
    ui: createPropertiesUi(),
    api: { ui: primitiveUi() },
  }
  const doc = new StubDocument()
  const root = renderDom(renderProperties(view), doc)
  doc.body.append(root)
  const text = root.textContent
  assert.match(text, /跳过逐实体属性交集/)
  assert.match(text, /共 101 个（文档中 101 个）/)
  assert.match(text, /KL-1 300×600 #sec-10/)
  assert.match(text, /C30（混凝土）/)
  assert.equal(editableControls(root).length, 0, '摘要页不得出现可编辑控件')

  const properties = buildProperties(view)
  const groups = buildInspectorGroups('geometry', properties.tabs.geometry)
  assert.equal(groups.length, 1)
  for (const row of groups[0].rows) {
    assert.equal(row.readonly, true, `摘要行「${row.label}」必须只读`)
    assert.equal(row.kind, undefined)
    assert.equal(row.onChange, undefined)
    assert.equal(row.action, undefined)
  }
})

test('原语路径：锁定 / 单选构件的检查器同样只读（锁定不再改变控件形态）', () => {
  const doc = new StubDocument()
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3], nodes: [] },
    locked: true,
    lockedReason: '模型已锁定',
    ui: createPropertiesUi(),
    api: { ui: primitiveUi() },
  }
  const root = renderDom(renderProperties(view), doc)
  assert.equal(editableControls(root).length, 0)
  assert.match(root.textContent, /β/)
})

/* ─────────────────────── 旧 DOM 路径 ─────────────────────── */

test('旧 DOM 路径：没有输入框 / 下拉 / 按钮，表行仍逐行显示', () => {
  const root = renderDom(
    renderProperties({ document: sampleDocument(), selection: { kind: 'member', id: 1 } }),
    createStubDocument(),
  )
  assert.equal(editableControls(root).length, 0)
  assert.match(root.textContent, /KL-1 300×600 #sec-10/)
  assert.match(root.textContent, /C30 30 GPa/)
  assert.match(root.textContent, /当前选择没有可显示的荷载/)
})
