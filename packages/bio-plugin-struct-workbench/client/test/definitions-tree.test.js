/**
 * 模型树的「截面 / 材料」只读组 + 点击过滤 + 悬停提示。
 *
 * 这组用例钉的是**决策点**，不是行数：
 *  - 定义组的位置（紧随构件/板墙）与计数徽标来自定义数组，不是"被引用数"；
 *  - 副标题在 usage 未到达时写"未被引用"，到达后写"被 N 根引用"；
 *  - 点击行写入的选择集合来自文档引用关系（不是 usage 计数）；
 *  - 0 引用时**不清空**当前选择，只给提示；
 *  - title 最多列 5 个构件，超出写"等 N 根"；
 *  - 行只读：没有编辑/删除动作。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memberLabel, materialDefinitionLabel, sectionDefinitionLabel } from '../labels.js'
import { createModelTreePanel, buildModelTree, flattenModelTree } from '../model-tree.js'
import {
  VIEWPORT_SELECT_EVENT,
  createWorkbenchStore,
} from '../store.js'
import { buildMemberTable, createTablesPanel, definitionFilterOf } from '../tables.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { createFakeSource, sampleDocument } from './fixtures.js'

/** 与 `sampleDocument()` 一致：截面 10 被构件 1/2/3 引用，截面 11 被 4 引用，材料 20 被 4 根引用。 */
const USAGE = { frameSections: { 10: 3, 11: 1 }, surfaceSections: {}, materials: { 20: 4 } }

function groupOf(model, key) {
  return model.groups.find((group) => group.key === key)
}

function mountTree(store) {
  const stub = createStubDocument()
  const container = stub.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })
  // P7.7：默认全部折叠。本文件验的是定义行内容/点击语义，不是折叠态，
  // 统一先「全部展开」再找行。
  const expandAll = collectElements(
    container,
    (element) => element.dataset.action === 'expand-all',
  )[0]
  assert.ok(expandAll, '标题行应有「全部展开」按钮')
  expandAll.dispatch('click')
  return { container, unmount }
}

function mountTables(store) {
  const stub = createStubDocument()
  const container = stub.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

function findRow(container, kind, id) {
  return collectElements(
    container,
    (element) => element.dataset.itemKind === kind && element.dataset.itemId === String(id),
  )[0]
}

function withWindow(run) {
  const original = globalThis.window
  const target = new EventTarget()
  globalThis.window = target
  try {
    return run(target)
  } finally {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  }
}

/* ───────────────────────── 组位置 / 计数 / 副标题 ───────────────────────── */

test('模型树：材料/截面组放最前（材料先于截面），计数徽标是定义数量', () => {
  const model = buildModelTree({
    document: sampleDocument(),
    definitionsUsage: USAGE,
  })
  assert.deepEqual(
    model.groups.map((group) => group.key),
    [
      'materials',
      'frame-sections',
      'surface-sections',
      'groups',
      'time-functions',
      'mass-sources',
      'nodes',
      'members',
      'slabs',
      'solids',
      'supports',
      'constraints',
      'rigid-links',
      'prestress',
      'loads',
      'stages',
    ],
  )
  assert.equal(groupOf(model, 'frame-sections').count, 2, '两个框架截面定义')
  assert.equal(groupOf(model, 'surface-sections').count, 0, '没有面截面定义')
  assert.equal(groupOf(model, 'materials').count, 1, '一个材料定义')
  // 计数徽标来自定义数量，不是被引用数（后者写在副标题）。
  assert.equal(groupOf(model, 'frame-sections').countLabel, undefined)
  assert.equal(groupOf(model, 'materials').countLabel, undefined)
})

test('模型树：定义名复用 labels.js 的 sectionLabel / materialLabel', () => {
  const document = sampleDocument()
  const model = buildModelTree({ document, definitionsUsage: USAGE })
  const sections = groupOf(model, 'frame-sections').items
  assert.deepEqual(
    sections.map((item) => item.label),
    [sectionDefinitionLabel(document, 10, 'frame'), sectionDefinitionLabel(document, 11, 'frame')],
  )
  // 矩形截面给尺寸、非矩形给名称（沿用构件行截面徽标的写法）。
  assert.equal(sections[0].label, '300×600')
  assert.equal(sections[1].label, 'HW300×300')
  assert.equal(groupOf(model, 'materials').items[0].label, materialDefinitionLabel(document, 20))
  assert.equal(groupOf(model, 'materials').items[0].label, 'C30')
})

test('模型树：副标题写「被 N 根引用」，N=0 写「未被引用」', () => {
  const document = sampleDocument({
    frameSections: [
      ...sampleDocument().frameSections,
      { id: 12, name: 'KL-2 200×400', shape: 'rect', params: { b: 0.2, h: 0.4 } },
    ],
  })
  const model = buildModelTree({ document, definitionsUsage: USAGE })
  assert.deepEqual(
    groupOf(model, 'frame-sections').items.map((item) => item.detail),
    ['被 3 根引用', '被 1 根引用', '未被引用'],
  )
  assert.deepEqual(
    groupOf(model, 'materials').items.map((item) => item.detail),
    ['被 4 根引用'],
  )
})

test('模型树：usage 尚未到达时先写「未被引用」，到达后重画（组不消失）', async () => {
  const source = createFakeSource({ document: sampleDocument(), usage: USAGE })
  const store = createWorkbenchStore()
  store.connect(source)
  try {
    // 首帧：异步请求还没回来。
    assert.equal(store.state.definitionsUsage, undefined)
    const pending = groupOf(buildModelTree(store.state), 'frame-sections').items
    assert.deepEqual(pending.map((item) => item.detail), ['未被引用', '未被引用'])

    await store.refreshDefinitionUsage()
    assert.deepEqual(
      groupOf(buildModelTree(store.state), 'frame-sections').items.map((item) => item.detail),
      ['被 3 根引用', '被 1 根引用'],
    )
    // 组仍在，计数仍是定义数量。
    assert.equal(groupOf(buildModelTree(store.state), 'frame-sections').count, 2)
  } finally {
    store.disconnect()
  }
})

test('模型树：面截面组的空态指向「定义 → 面截面」入口（与框架组独立）', () => {
  const document = sampleDocument({ surfaceSections: [] })
  const model = buildModelTree({ document, api: { openDialog: () => undefined } })
  const surface = groupOf(model, 'surface-sections')
  assert.ok(surface, '面截面组必须始终存在（空组不是消失）')
  assert.equal(surface.count, 0)
  assert.match(surface.empty, /还没有面截面/)
  assert.match(surface.empty, /定义 → 面截面/)
  assert.equal(surface.emptyAction.definition, 'surface-section')
  // 框架组仍按自己的空态文案，不被面组的文案串掉。
  const frame = groupOf(model, 'frame-sections')
  assert.match(frame.empty, /还没有框架截面/)
})

test('模型树：没有定义时给空态 + 去「定义」新建的提示', () => {
  const document = sampleDocument({ frameSections: [], materials: [] })
  const model = buildModelTree({ document })
  assert.equal(groupOf(model, 'frame-sections').count, 0)
  assert.match(groupOf(model, 'frame-sections').empty, /还没有框架截面/)
  assert.match(groupOf(model, 'frame-sections').empty, /定义 → 框架截面/)
  assert.match(groupOf(model, 'materials').empty, /还没有定义材料/)
  assert.match(groupOf(model, 'materials').empty, /定义 → 材料/)
  // 空组也拍成一行说明（不是组消失）。
  const rows = flattenModelTree(model, {
    isCollapsed: (group) => !['frame-sections', 'surface-sections', 'materials'].includes(group.key),
  })
  const notes = rows.filter((row) => row.kind === 'note')
  assert.ok(notes.some((row) => /还没有框架截面/.test(row.text)))
  assert.ok(notes.some((row) => /还没有定义材料/.test(row.text)))
})

/* ───────────────────────── 点击：选择集合 + 过滤 ───────────────────────── */

test('模型树：点截面行 → selectionSet = 引用它的构件；画布请求带 members', () => {
  withWindow((target) => {
    const store = createWorkbenchStore()
    store.setDocument(sampleDocument())
    const requests = []
    target.addEventListener(VIEWPORT_SELECT_EVENT, (event) => requests.push(event.detail))
    const { container, unmount } = mountTree(store)
    try {
      findRow(container, 'section', 10).dispatch('click')
      assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3], nodes: [] })
      assert.deepEqual(store.state.selection, { kind: 'member', id: 3 })
      assert.deepEqual(store.state.definitionFilter, { kind: 'section', id: 10 })
      // 反向选择请求：members=全部引用构件，id=主选中。
      assert.deepEqual(requests, [{ kind: 'member', id: 3, members: [1, 2, 3] }])

      // 材料行同构：按 materialId 过滤（四根构件都引用 C30）。
      findRow(container, 'material', 20).dispatch('click')
      assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3, 4], nodes: [] })
      assert.deepEqual(store.state.definitionFilter, { kind: 'material', id: 20 })
      assert.deepEqual(requests[1], { kind: 'member', id: 4, members: [1, 2, 3, 4] })
    } finally {
      unmount()
    }
  })
})

test('模型树：点 0 引用定义不清空选择、不改过滤，只提示', () => {
  const document = sampleDocument({
    frameSections: [
      ...sampleDocument().frameSections,
      { id: 12, name: 'KL-2 200×400', shape: 'rect', params: { b: 0.2, h: 0.4 } },
    ],
  })
  const store = createWorkbenchStore()
  const notices = []
  store.setApi({ notify: (message, kind) => notices.push({ message, kind }) })
  store.setDocument(document)
  store.selectDefinition('section', 10)
  const before = {
    selection: { ...store.state.selection },
    selectionSet: { ...store.state.selectionSet },
    filter: { ...store.state.definitionFilter },
  }
  const { container, unmount } = mountTree(store)
  try {
    findRow(container, 'section', 12).dispatch('click')
    assert.deepEqual(store.state.selection, before.selection, '选择不能被清空')
    assert.deepEqual(store.state.selectionSet, before.selectionSet)
    assert.deepEqual(store.state.definitionFilter, before.filter, '过滤态保持')
    assert.equal(notices.length, 1)
    assert.match(notices[0].message, /该截面没有被任何构件引用/)
  } finally {
    unmount()
  }
})

test('模型树：截面行只读——没有编辑/删除动作，但仍可点击选中', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  store.setDefinitionsUsage(USAGE)
  const { container, unmount } = mountTree(store)
  try {
    const row = findRow(container, 'section', 10)
    assert.ok(row)
    // 五个 span：箭头/标签/细节/徽标/动作；只读行的动作列必须为空。
    assert.equal(row.children[4].textContent, '')
    assert.equal(row.dataset.action, undefined)
    assert.equal(row.title.includes('被 3 根引用'), true)
  } finally {
    unmount()
  }
})

/* ───────────────────────── 悬停提示 ───────────────────────── */

test('模型树：title 列前 5 个引用构件，超出写「等 N 根」', () => {
  const base = sampleDocument()
  const members = Array.from({ length: 6 }, (_item, index) => ({
    id: index + 1,
    kind: 'frame',
    name: `B${index + 1}`,
    sectionId: 10,
    materialId: 20,
    points: [
      [0, index, 0],
      [4, index, 0],
    ],
  }))
  const document = sampleDocument({ members })
  const model = buildModelTree({
    document,
    definitionsUsage: { frameSections: { 10: 6 }, materials: { 20: 6 } },
  })
  const title = groupOf(model, 'frame-sections').items[0].title
  assert.match(title, /被 6 根引用/)
  for (const member of members.slice(0, 5)) {
    assert.ok(title.includes(memberLabel(member)), `title 应列出 ${memberLabel(member)}：${title}`)
  }
  assert.ok(!title.includes(memberLabel(members[5])), '第 6 个构件不应出现在前 5 个里')
  assert.match(title, /等 6 根/)
  assert.deepEqual(
    groupOf(model, 'frame-sections').items[0].detail,
    '被 6 根引用',
    '副标题仍是总数',
  )
})

test('模型树：零引用定义的 title 只写使用状态', () => {
  const document = sampleDocument({
    frameSections: [{ id: 12, name: 'KL-2 200×400', shape: 'rect', params: { b: 0.2, h: 0.4 } }],
  })
  const model = buildModelTree({ document })
  const title = groupOf(model, 'frame-sections').items[0].title
  assert.equal(title, '200×400 · 未被引用')
})

/* ───────────────────────── 构件表过滤条 ───────────────────────── */

test('构件表：定义过滤只留引用构件；过滤条出现→清除后恢复全部', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  store.selectDefinition('section', 10)
  assert.deepEqual(definitionFilterOf(store.state), { kind: 'section', id: 10 })

  const { container, unmount } = mountTables(store)
  try {
    const memberRows = () =>
      collectElements(container, (element) => element.dataset.rowKind === 'member')
    assert.equal(memberRows().length, 3, '构件表只剩引用截面 10 的三根')
    assert.deepEqual(
      memberRows().map((row) => row.dataset.rowId),
      ['1', '2', '3'],
    )
    assert.match(container.textContent, /过滤中：截面 300×600（3 根）/)

    // 「清除」只撤过滤、不动选择（画布仍高亮那三根）。
    collectElements(
      container,
      (element) => element.dataset.action === 'clear-definition-filter',
    )[0].dispatch('click')
    assert.equal(store.state.definitionFilter, null)
    assert.deepEqual(store.state.selectionSet, { members: [1, 2, 3], nodes: [] })
    assert.doesNotMatch(container.textContent, /过滤中：/)
    assert.equal(memberRows().length, 4, '清除后构件表恢复全部四根')

    // 非过滤态不出现过滤条（不白占底栏高度）。
    assert.equal(
      collectElements(container, (element) => element.className === 'bio-table-definition-filter')
        .length,
      0,
    )
  } finally {
    unmount()
  }
})

test('构件表：材料过滤按 materialId 走，标签是材料名', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  store.selectDefinition('material', 20)
  const { container, unmount } = mountTables(store)
  try {
    assert.match(container.textContent, /过滤中：材料 C30（4 根）/)
    const rows = collectElements(container, (element) => element.dataset.rowKind === 'member')
    assert.deepEqual(
      rows.map((row) => row.dataset.rowId),
      ['1', '2', '3', '4'],
    )
  } finally {
    unmount()
  }
})

test('构件表：定义过滤与阶段过滤取交集；表模型带过滤态', () => {
  const document = sampleDocument({
    documentStages: [{ id: 70, name: '柱施工', activates: [1, 2], loads: [] }],
  })
  const table = buildMemberTable({
    document,
    currentStageId: 70,
    definitionFilter: { kind: 'section', id: 10 },
  })
  assert.equal(table.rowCount, 2, '阶段 70 只激活柱 1/2，二者都引用截面 10')
  assert.deepEqual(table.definitionFilter, { kind: 'section', id: 10 })
  assert.equal(table.rows[0].cells[0].text, '#1')
})

test('定义过滤：畸形输入不抛异常、不写坏状态', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  // 未知 kind / 非法 id：拒绝并保持"不过滤"，不把 NaN 写进状态。
  assert.deepEqual(store.selectDefinition('frame', 1), { ok: false, count: 0 })
  assert.deepEqual(store.selectDefinition('section', -1), { ok: false, count: 0 })
  assert.deepEqual(store.selectDefinition('section', Number.NaN), { ok: false, count: 0 })
  assert.equal(store.state.definitionFilter, null)
  // 外部传入的畸形过滤态：构件表按"不过滤"处理（不是 0 行）。
  assert.equal(definitionFilterOf({ definitionFilter: { kind: 'frame', id: 1 } }), null)
  assert.equal(definitionFilterOf({ definitionFilter: { kind: 'section', id: Number.NaN } }), null)
  assert.equal(definitionFilterOf({ definitionFilter: null }), null)
  const table = buildMemberTable({
    document: sampleDocument(),
    definitionFilter: { kind: 'section', id: Number.NaN },
  })
  assert.equal(table.rowCount, 4)
  assert.equal(table.definitionFilter, null)
})
