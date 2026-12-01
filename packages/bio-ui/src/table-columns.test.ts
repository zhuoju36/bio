/**
 * Table 列布局（P329）单测：列宽拖拽/夹取/双击自适应、列显隐与至少保留一列、
 * 按 tableId 持久化（schema 版本）、多级表头，以及与虚拟窗口/排序/焦点的兼容。
 *
 * 这里用最小 DOM 替身（无布局）：列宽拖拽的起点来自 `column.width` 的 px 值，
 * 双击自适应走"按文本长度估算"的兜底分支；真实浏览器里的布局测量与双击
 * 贴合内容由 `docs/ui-mockups/real/p329-acceptance.mjs` 覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TABLE_LAYOUT_SCHEMA_VERSION,
  Table,
  createMemoryTableLayoutStore,
  parsePersistedTableLayout,
  tableLayoutStorageKey,
} from './table.ts'
import type { TableColumn } from './table.ts'
import { StubDocument, allElements, byClass, byClassOne, stub } from './test-dom.ts'

interface Row {
  readonly id: string
  readonly name: string
  readonly force: number
  readonly note: string
}

const ROWS: readonly Row[] = [
  { id: 'a', name: '构件 A', force: 12.5, note: '正常' },
  { id: 'b', name: '构件 B', force: -3, note: '需复核' },
  { id: 'c', name: '构件 C', force: 100, note: '超限' },
]

function columns(): readonly TableColumn<Row>[] {
  return [
    { key: 'name', label: '名称', value: (row) => row.name, width: '100px' },
    {
      key: 'force',
      label: '内力',
      value: (row) => row.force,
      numeric: true,
      unit: 'kN',
      width: '120px',
    },
    { key: 'note', label: '备注', value: (row) => row.note, width: '140px' },
  ]
}

function options(doc: StubDocument): { doc: Document } {
  return { doc: doc as unknown as Document }
}

function mount(doc: StubDocument, view: { element: HTMLElement }): void {
  doc.body.append(stub(view.element))
}

function heads(root: HTMLElement): ReturnType<typeof stub>[] {
  return allElements(root).filter(
    (element) => element.tagName === 'TH' && !element.classList.contains('bio-ui-table-filler'),
  )
}

/** 填充列：只吸收剩余宽度，不参与列数/读屏。 */
function fillerColumns(root: HTMLElement): ReturnType<typeof stub>[] {
  return allElements(root).filter(
    (element) => element.tagName === 'COL' && element.dataset['filler'] === 'true',
  )
}

/** 数据行（跳过表头与占位行）。 */
function dataRows(root: HTMLElement): ReturnType<typeof stub>[] {
  return allElements(root).filter(
    (element) => element.tagName === 'TR' && element.parentNode?.tagName === 'TBODY'
      && !element.classList.contains('bio-ui-table-spacer'),
  )
}

function resizerOf(root: HTMLElement, key: string): ReturnType<typeof stub> {
  const resizer = allElements(root).find(
    (element) =>
      element.classList.contains('bio-ui-table-resizer') &&
      element.parentNode?.dataset['columnKey'] === key,
  )
  assert.ok(resizer, `应有「${key}」列分隔线`)
  return resizer
}

function colVar(root: HTMLElement, key: string): string {
  const col = allElements(root).find(
    (element) => element.tagName === 'COL' && element.dataset['columnKey'] === key,
  )
  assert.ok(col, `应有「${key}」列 col`)
  return col.style.getPropertyValue('--bio-table-col-width')
}

function drag(
  doc: StubDocument,
  root: HTMLElement,
  key: string,
  from: number,
  to: number,
): void {
  const resizer = resizerOf(root, key)
  resizer.dispatch('pointerdown', { clientX: from, button: 0, pointerId: 1 })
  doc.dispatch('pointermove', { clientX: to })
  doc.dispatch('pointerup', { clientX: to })
}

test('列布局：resizableColumns 生成 colgroup，列宽只走 CSS 变量不下发内联 width', () => {
  const doc = new StubDocument()
  const view = Table(
    { columns: columns(), rows: ROWS, rowKey: (row) => row.id, ariaLabel: '结果表', resizableColumns: true },
    options(doc),
  )
  mount(doc, view)
  assert.ok(view.element.classList.contains('bio-ui-table--columns'))
  const cols = allElements(view.element).filter(
    (element) => element.tagName === 'COL' && element.dataset['filler'] !== 'true',
  )
  assert.equal(cols.length, 3)
  assert.equal(fillerColumns(view.element).length, 1, '恰好一个填充列吸收剩余宽度')
  for (const col of cols) {
    assert.equal(col.getAttribute('width'), null, 'col 不写 width 属性')
    assert.equal(col.style.getPropertyValue('width'), '', 'col 不写内联 width')
  }
  assert.equal(colVar(view.element, 'name'), '100px')
  assert.equal(colVar(view.element, 'force'), '120px')
  assert.equal(stub(tableOf(view.element)).style.getPropertyValue('--bio-table-row-height'), '')
  const resizer = resizerOf(view.element, 'force')
  assert.equal(resizer.getAttribute('role'), 'separator')
  assert.equal(resizer.getAttribute('aria-orientation'), 'vertical')
  assert.equal(resizer.getAttribute('aria-valuemin'), '48')
  assert.equal(resizer.getAttribute('aria-valuemax'), '960')
  view.destroy()
})

function tableOf(root: HTMLElement): HTMLElement {
  const table = byClassOne(root, 'bio-ui-table-el')
  assert.ok(table, '应有 table')
  return table as unknown as HTMLElement
}

test('列布局：pointer 拖拽改列宽、min/max 夹取、拖完持久化回调', () => {
  const doc = new StubDocument()
  const changes: Array<Readonly<Record<string, number>>> = []
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      onColumnWidthsChange: (widths) => changes.push(widths),
    },
    options(doc),
  )
  mount(doc, view)

  drag(doc, view.element, 'name', 100, 160)
  assert.equal(colVar(view.element, 'name'), '160px', '拖 60px → 100 + 60')
  assert.equal(changes.at(-1)?.['name'], 160)
  assert.equal(view.columnWidths['name'], 160)

  // 继续向左拖到负值：夹到下限 48。
  drag(doc, view.element, 'name', 160, -400)
  assert.equal(colVar(view.element, 'name'), '48px', '不窄于 minWidth=48')

  // 向右拖到很远：夹到上限 960。
  drag(doc, view.element, 'name', 48, 40_000)
  assert.equal(colVar(view.element, 'name'), '960px', '不宽于 maxWidth=960')

  // 自定义 min/max 也生效。
  const custom = Table(
    {
      columns: [
        { key: 'name', label: '名称', value: (row: Row) => row.name, width: '100px', minWidth: 80, maxWidth: 200 },
      ],
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '自定义范围',
      resizableColumns: true,
    },
    options(doc),
  )
  mount(doc, custom)
  drag(doc, custom.element, 'name', 100, -500)
  assert.equal(colVar(custom.element, 'name'), '80px')
  drag(doc, custom.element, 'name', 100, 2000)
  assert.equal(colVar(custom.element, 'name'), '200px')
  custom.destroy()
  view.destroy()
})

test('列布局：双击分隔线自适应、键盘可聚焦分隔线调宽', () => {
  const doc = new StubDocument()
  const view = Table(
    { columns: columns(), rows: ROWS, rowKey: (row) => row.id, ariaLabel: '结果表', resizableColumns: true },
    options(doc),
  )
  mount(doc, view)
  const before = Number.parseFloat(colVar(view.element, 'name'))
  resizerOf(view.element, 'name').dispatch('dblclick')
  const after = Number.parseFloat(colVar(view.element, 'name'))
  assert.ok(after > 0 && after < before, `双击后按内容变窄：${before} → ${after}`)
  assert.ok(after >= 48, '自适应也不低于 minWidth')

  // 分隔线本身可键盘调宽：→ +8 / ← -8 / Home 恢复列定义宽度。
  const resizer = resizerOf(view.element, 'force')
  resizer.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(colVar(view.element, 'force'), '128px', '→ 增加 8px')
  resizer.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true })
  assert.equal(colVar(view.element, 'force'), '96px', 'Shift+← 减少 32px')
  resizer.dispatch('keydown', { key: 'Home' })
  assert.equal(colVar(view.element, 'force'), '120px', 'Home 恢复 column.width')
  view.destroy()
})

test('列显隐：表头菜单可隐藏/显示、键盘可达、至少保留一列、受控回调', () => {
  const doc = new StubDocument()
  const visibleChanges: Array<readonly string[]> = []
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      onHiddenColumnsChange: (keys) => visibleChanges.push(keys),
    },
    options(doc),
  )
  mount(doc, view)
  assert.equal(heads(view.element).length, 3)

  const menuButton = allElements(view.element).find(
    (element) =>
      element.classList.contains('bio-ui-table-column-menu-button') &&
      element.dataset['columnKey'] === 'force',
  )
  assert.ok(menuButton)
  assert.equal(menuButton.getAttribute('aria-haspopup'), 'menu')
  assert.equal(menuButton.getAttribute('aria-expanded'), 'false')
  menuButton.dispatch('click')
  assert.equal(menuButton.getAttribute('aria-expanded'), 'true')
  const panel = byClassOne(doc.body, 'bio-ui-menu')
  assert.ok(panel, '应打开列菜单')
  assert.equal(panel.getAttribute('role'), 'menu')
  assert.equal(panel.getAttribute('aria-label'), '「内力」列菜单')

  // 菜单里第一项是标题，随后是调宽/自适应/重置；勾选项列出全部叶子列。
  const checkboxes = byClass(panel, 'bio-ui-menu-item').filter(
    (item) => item.getAttribute('role') === 'menuitemcheckbox',
  )
  assert.deepEqual(
    checkboxes.map((item) => item.getAttribute('aria-checked')),
    ['true', 'true', 'true'],
  )
  const forceItem = checkboxes[1]
  assert.ok(forceItem)
  assert.match(forceItem.textContent ?? '', /内力/)
  forceItem.dispatch('click')
  assert.equal(heads(view.element).length, 2, '隐藏后表头少一列')
  assert.deepEqual(view.hiddenColumns, ['force'])
  assert.deepEqual(visibleChanges.at(-1), ['force'])
  assert.equal(dataRows(view.element)[0]?.childNodes.length, 3, '数据行同步少一列（另有一个填充单元格）')
  // 菜单关闭后 aria-expanded 复位；重绘后按钮是新的。
  assert.equal(byClass(doc.body, 'bio-ui-menu').length, 0, '重绘释放菜单面板')

  // 只剩两列时仍可继续隐藏；最后一列不能被隐藏（菜单项 aria-disabled）。
  view.setHiddenColumns(['force', 'name'])
  assert.equal(view.hiddenColumns.length, 2)
  assert.equal(heads(view.element).length, 1)
  view.setHiddenColumns(['force', 'name', 'note'])
  assert.deepEqual(
    view.hiddenColumns,
    ['force', 'note'],
    'API 也至少保留一列（按列顺序保留第一列 name）',
  )
  assert.equal(heads(view.element).length, 1)

  const remainingMenu = byClassOne(view.element, 'bio-ui-table-column-menu-button')
  assert.ok(remainingMenu)
  remainingMenu.dispatch('click')
  const remainingPanel = byClassOne(doc.body, 'bio-ui-menu')
  assert.ok(remainingPanel)
  const lastCheckbox = byClass(remainingPanel, 'bio-ui-menu-item').find(
    (item) => item.getAttribute('role') === 'menuitemcheckbox',
  )
  assert.equal(lastCheckbox?.getAttribute('aria-disabled'), 'true', '最后一列不可再隐藏')
  // Esc 关闭菜单，焦点回到菜单按钮。
  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(byClass(doc.body, 'bio-ui-menu')[0]?.hidden, true)
  assert.equal(doc.activeElement, remainingMenu)
  view.destroy()
})

test('列显隐：菜单键盘 Enter 调宽、defaultHiddenColumns 与受控 update', () => {
  const doc = new StubDocument()
  const hiddenChanges: Array<readonly string[]> = []
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      defaultHiddenColumns: ['note'],
      onHiddenColumnsChange: (keys) => hiddenChanges.push(keys),
    },
    options(doc),
  )
  mount(doc, view)
  assert.deepEqual(view.hiddenColumns, ['note'])
  assert.equal(heads(view.element).length, 2)

  const menuButton = allElements(view.element).find(
    (element) =>
      element.classList.contains('bio-ui-table-column-menu-button') &&
      element.dataset['columnKey'] === 'name',
  )
  assert.ok(menuButton)
  menuButton.dispatch('click')
  const panel = byClassOne(doc.body, 'bio-ui-menu')
  assert.ok(panel)
  // 打开聚焦第一项（标题不可聚焦）→ 增加列宽；Enter 执行。
  const widthBefore = Number.parseFloat(colVar(view.element, 'name'))
  panel.dispatch('keydown', { key: 'Enter' })
  assert.equal(Number.parseFloat(colVar(view.element, 'name')), widthBefore + 16)
  assert.equal(menuButton.getAttribute('aria-expanded'), 'false', '选择后菜单关闭')

  // 受控 update：外部写回隐藏列。
  view.update({ hiddenColumns: ['name', 'force'] })
  assert.deepEqual(view.hiddenColumns, ['name', 'force'])
  assert.equal(heads(view.element).length, 1)
  // 受控模式菜单变更只回调，不自行改 DOM（父级负责写回）。
  const remainingMenu = byClassOne(view.element, 'bio-ui-table-column-menu-button')
  assert.ok(remainingMenu)
  remainingMenu.dispatch('click')
  const shownItem = byClass(byClassOne(doc.body, 'bio-ui-menu')!, 'bio-ui-menu-item').find(
    (item) => item.getAttribute('role') === 'menuitemcheckbox' &&
      (item.textContent ?? '').includes('名称'),
  )
  assert.ok(shownItem)
  shownItem.dispatch('click')
  assert.deepEqual(hiddenChanges.at(-1), ['force'], '受控模式只回调父级')
  assert.deepEqual(view.hiddenColumns, ['name', 'force'], '受控模式等父级写回')
  view.destroy()
})

test('列标记：受控隐藏列传分组 key 时展开成叶子列', () => {
  const doc = new StubDocument()
  const groupColumns: readonly TableColumn<Row>[] = [
    {
      key: 'displacement',
      label: '位移',
      children: [
        { key: 'dx', label: 'Ux', value: (row) => row.force, width: '90px' },
        { key: 'dy', label: 'Uy', value: (row) => row.force * 2, width: '90px' },
      ],
    },
    { key: 'name', label: '名称', value: (row) => row.name, width: '100px' },
  ]
  const view = Table(
    {
      columns: groupColumns,
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '多级表头',
      resizableColumns: true,
      hiddenColumns: ['displacement'],
    },
    options(doc),
  )
  mount(doc, view)
  assert.deepEqual(view.hiddenColumns, ['dx', 'dy'])
  assert.equal(heads(view.element).length, 1)
  view.destroy()
})

test('列显隐：hideable=false 的列不能被 API/菜单隐藏', () => {
  const doc = new StubDocument()
  const fixedColumns: readonly TableColumn<Row>[] = [
    { key: 'name', label: '名称', value: (row) => row.name, width: '100px', hideable: false },
    { key: 'force', label: '内力', value: (row) => row.force, numeric: true, width: '120px' },
  ]
  const view = Table(
    { columns: fixedColumns, rows: ROWS, rowKey: (row) => row.id, ariaLabel: '固定列', resizableColumns: true },
    options(doc),
  )
  mount(doc, view)
  view.setHiddenColumns(['name', 'force'])
  assert.deepEqual(view.hiddenColumns, ['force'], '不可隐藏列不进隐藏集合')
  assert.equal(heads(view.element).length, 1)

  view.setHiddenColumns([])
  const menuButton = allElements(view.element).find(
    (element) =>
      element.classList.contains('bio-ui-table-column-menu-button') &&
      element.dataset['columnKey'] === 'name',
  )
  assert.ok(menuButton)
  menuButton.dispatch('click')
  const panel = byClassOne(doc.body, 'bio-ui-menu')
  assert.ok(panel)
  const nameItem = byClass(panel, 'bio-ui-menu-item').find(
    (item) => item.getAttribute('role') === 'menuitemcheckbox' &&
      (item.textContent ?? '').includes('名称'),
  )
  assert.equal(nameItem?.getAttribute('aria-disabled'), 'true', '固定列的勾选项禁用')
  view.destroy()
})

test('持久化：按 tableId 存 schema 版本、重建后恢复列宽/显隐、坏值降级', () => {
  const doc = new StubDocument()
  const store = createMemoryTableLayoutStore()
  const key = tableLayoutStorageKey('p329.test')
  const first = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      tableId: 'p329.test',
      storage: store,
    },
    options(doc),
  )
  mount(doc, first)
  drag(doc, first.element, 'force', 120, 220)
  first.setHiddenColumns(['note'])
  const raw = store.getItem(key)
  assert.ok(raw !== null)
  const parsed = JSON.parse(raw) as {
    version: number
    widths: Record<string, number>
    hidden: string[]
  }
  assert.equal(parsed.version, TABLE_LAYOUT_SCHEMA_VERSION)
  assert.equal(parsed.widths['force'], 220)
  assert.deepEqual(parsed.hidden, ['note'])
  first.destroy()

  const second = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      tableId: 'p329.test',
      storage: store,
    },
    options(doc),
  )
  mount(doc, second)
  assert.equal(colVar(second.element, 'force'), '220px', '重建后列宽恢复')
  assert.deepEqual(second.hiddenColumns, ['note'], '重建后隐藏列恢复')
  second.destroy()

  // 坏 JSON / 旧版本 / 非对象：整体忽略，回到 column.width。
  const badStore = createMemoryTableLayoutStore()
  badStore.setItem(key, '{not json')
  const bad = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      tableId: 'p329.test',
      storage: badStore,
    },
    options(doc),
  )
  mount(doc, bad)
  assert.equal(colVar(bad.element, 'name'), '100px')
  assert.deepEqual(bad.hiddenColumns, [])
  bad.destroy()

  assert.equal(parsePersistedTableLayout('{"version":1,"widths":{"a":120},"hidden":["b"]}')?.widths['a'], 120)
  assert.equal(parsePersistedTableLayout('{"version":1,"widths":{"a":0},"hidden":[]}')?.widths['a'], undefined)
  assert.equal(parsePersistedTableLayout('{"version":2,"widths":{"a":120},"hidden":[]}'), null)
  assert.equal(parsePersistedTableLayout(null), null)
})

test('多级表头：colspan/rowspan、排序、显隐与虚拟窗口兼容', () => {
  const doc = new StubDocument()
  const many = Array.from({ length: 500 }, (_value, index) => ({
    id: `r${index}`,
    name: `构件 ${index}`,
    force: 500 - index,
    note: `备注 ${index}`,
  }))
  const groupColumns: readonly TableColumn<(typeof many)[number]>[] = [
    {
      key: 'displacement',
      label: '位移',
      children: [
        { key: 'name', label: '名称', value: (row) => row.name, width: '120px' },
        { key: 'force', label: '内力', value: (row) => row.force, numeric: true, width: '120px' },
      ],
    },
    { key: 'note', label: '备注', value: (row) => row.note, width: '140px' },
  ]
  const view = Table(
    {
      columns: groupColumns,
      rows: many,
      rowKey: (row) => row.id,
      ariaLabel: '多级表头大表',
      resizableColumns: true,
      virtualize: true,
      rowHeight: 20,
      overscan: 2,
      fallbackViewportHeight: 200,
    },
    options(doc),
  )
  mount(doc, view)

  const ths = heads(view.element)
  const groupTh = ths.find((th) => th.dataset['columnKey'] === 'displacement')
  const noteTh = ths.find((th) => th.dataset['columnKey'] === 'note')
  const forceTh = ths.find((th) => th.dataset['columnKey'] === 'force')
  assert.equal(groupTh?.getAttribute('scope'), 'colgroup')
  assert.equal(groupTh?.getAttribute('colspan'), '2', '分组列 colspan=可见叶子数')
  assert.equal(groupTh?.getAttribute('rowspan'), null, '分组列只占第一表头行')
  assert.equal(noteTh?.getAttribute('rowspan'), '2', '顶层叶子跨两行')
  assert.equal(forceTh?.getAttribute('rowspan'), null)

  // 排序按钮只在叶子列；排序后行序变化，aria-sort 在叶子列上。
  const sortButtons = byClass(view.element, 'bio-ui-table-sort')
  assert.equal(sortButtons.length, 3, '三个叶子列可排序')
  const forceSort = sortButtons.find((button) => button.dataset['columnKey'] === 'force')
  assert.ok(forceSort)
  forceSort.dispatch('click')
  const forceHeadAfter = heads(view.element).find((th) => th.dataset['columnKey'] === 'force')
  assert.equal(forceHeadAfter?.getAttribute('aria-sort'), 'ascending')
  assert.equal(
    dataRows(view.element)[0]?.childNodes[1]?.textContent,
    '1',
    '升序第一行内力为 1（500 - 499）',
  )

  // 虚拟窗口仍然只挂可见行；数据行的单元格数 = 可见叶子列数。
  const visibleRows = dataRows(view.element)
  assert.ok(visibleRows.length > 0 && visibleRows.length <= 18, `窗口行数 ${visibleRows.length}`)
  assert.equal(visibleRows[0]?.childNodes.length, 4, '三个叶子列 + 一个填充单元格')

  // 隐藏分组下的一个叶子列：分组 colspan 变为 1，行少一列。
  view.setHiddenColumns(['force'])
  const groupAfter = heads(view.element).find((th) => th.dataset['columnKey'] === 'displacement')
  assert.equal(groupAfter?.getAttribute('colspan'), null, '只剩一个叶子列时 colspan 回到默认 1')
  assert.equal(dataRows(view.element)[0]?.childNodes.length, 3, '隐藏后两个叶子列 + 填充单元格')

  // 多级表头不启用粘性（rowspan + sticky 会互相遮挡）。
  assert.equal(view.element.classList.contains('bio-ui-table--sticky'), false)
  view.destroy()
})

test('多级表头 + 多选：表头全选框跨全部表头行', () => {
  const doc = new StubDocument()
  const groupColumns: readonly TableColumn<Row>[] = [
    {
      key: 'group',
      label: '组',
      children: [{ key: 'name', label: '名称', value: (row) => row.name }],
    },
    { key: 'force', label: '内力', value: (row) => row.force, numeric: true },
  ]
  const view = Table(
    {
      columns: groupColumns,
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '多级多选',
      selectionMode: 'multiple',
    },
    options(doc),
  )
  mount(doc, view)
  const selectTh = allElements(view.element).find(
    (element) => element.tagName === 'TH' && element.classList.contains('bio-ui-table-select'),
  )
  assert.equal(selectTh?.getAttribute('rowspan'), '2')
  view.destroy()
})

test('兼容：隐藏列/拖宽后虚拟窗口、焦点、选择、排序都保持', () => {
  const doc = new StubDocument()
  const many = Array.from({ length: 10_000 }, (_value, index) => ({
    id: `r${index}`,
    name: `构件 ${index}`,
    force: 10_000 - index,
    note: '正常',
  }))
  const view = Table(
    {
      columns: columns(),
      rows: many,
      rowKey: (row) => row.id,
      ariaLabel: '大结果表',
      resizableColumns: true,
      virtualize: true,
      rowHeight: 20,
      overscan: 2,
      fallbackViewportHeight: 200,
      selectionMode: 'single',
    },
    options(doc),
  )
  mount(doc, view)
  const scroll = byClassOne(view.element, 'bio-ui-table-scroll')
  assert.ok(scroll)
  view.focus('r5000')
  assert.ok(scroll.scrollTop > 0, 'focus 窗口外行时先滚动')
  assert.equal(stub(doc.activeElement).dataset['rowKey'], 'r5000')

  view.setHiddenColumns(['force'])
  assert.equal(stub(doc.activeElement).dataset['rowKey'], 'r5000', '隐藏列重绘后焦点仍在原行')
  assert.ok(dataRows(view.element).length <= 18, '隐藏列不破坏虚拟窗口')

  drag(doc, view.element, 'name', 100, 180)
  assert.equal(colVar(view.element, 'name'), '180px', '虚拟窗口中拖宽仍生效')
  assert.ok(allElements(view.element).length < 200, '拖宽后 DOM 仍保持常数级')

  // 行选择仍按原始 key 工作。
  const target = dataRows(view.element)[0]
  assert.ok(target)
  target.dispatch('click', { target })
  assert.deepEqual(view.selectedKeys, [stub(target).dataset['rowKey']])

  const nameSort = byClass(view.element, 'bio-ui-table-sort').find(
    (button) => button.dataset['columnKey'] === 'name',
  )
  assert.ok(nameSort)
  nameSort.dispatch('click')
  const nameHead = heads(view.element).find((th) => th.dataset['columnKey'] === 'name')
  assert.ok(nameHead)
  assert.equal(nameHead.getAttribute('aria-sort'), 'ascending')
  assert.ok(dataRows(view.element).length <= 18, '排序后仍是窗口行')
  view.destroy()
})

test('持久化关闭：没有 tableId / persistColumnLayout=false 时不写存储', () => {
  const doc = new StubDocument()
  const store = createMemoryTableLayoutStore()
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      resizableColumns: true,
      tableId: 'p329.off',
      persistColumnLayout: false,
      storage: store,
    },
    options(doc),
  )
  mount(doc, view)
  drag(doc, view.element, 'name', 100, 180)
  assert.equal(store.getItem(tableLayoutStorageKey('p329.off')), null)
  assert.equal(colVar(view.element, 'name'), '180px', '本次会话内仍生效')
  view.resetColumnLayout()
  assert.equal(colVar(view.element, 'name'), '100px', '重置回 column.width')
  view.destroy()
})
