/**
 * Table（P319）单测。
 *
 * 钉住迁移会依赖的六件事：
 *  1. 语义 `<table>` + 列对齐/数值列/单位格式化；
 *  2. 表头点击排序（升 → 降 → 取消）与 `aria-sort`，受控排序回调；
 *  3. 空态 / 加载态 / 错误态（含重试）；
 *  4. 单选与多选（表头全选、复选框、Space）；
 *  5. `update()` 换数据不换根节点；`className` 只增减业务 token；
 *  6. `destroy()` 移除 DOM 并释放样式引用。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Table } from './table.ts'
import type { TableColumn } from './table.ts'
import { StubDocument, allElements, byClass, stub } from './test-dom.ts'

interface Row {
  readonly id: string
  readonly name: string
  readonly force: number
}

const ROWS: readonly Row[] = [
  { id: 'a', name: '构件 A', force: 12.5 },
  { id: 'b', name: '构件 B', force: -3 },
  { id: 'c', name: '构件 C', force: 100 },
]

function columns(): readonly TableColumn<Row>[] {
  return [
    { key: 'name', label: '名称', value: (row) => row.name },
    {
      key: 'force',
      label: '内力',
      value: (row) => row.force,
      numeric: true,
      unit: 'kN',
      format: (value) => String(value),
      sortValue: (row) => row.force,
    },
  ]
}

function options(doc: StubDocument): { doc: Document } {
  return { doc: doc as unknown as Document }
}

function mount(doc: StubDocument, view: { element: HTMLElement }): void {
  doc.body.append(stub(view.element))
}

function tableOf(root: HTMLElement): ReturnType<typeof stub> {
  const table = byClass(root, 'bio-ui-table-el')[0]
  assert.ok(table, '应有 table')
  return table
}

/** 数据行（跳过表头行）。 */
function dataRows(root: HTMLElement): string[][] {
  const table = tableOf(root)
  const rows = allElements(table).filter((element) => element.tagName === 'TR')
  return rows.slice(1).map((row) => byClass(row, 'bio-ui-table-state-cell').length > 0 ? ['<state>'] : row.childNodes.map((cell) => cell.textContent))
}

test('Table：语义表格、列对齐、数值列单位格式化、粘性表头', () => {
  const doc = new StubDocument()
  const view = Table(
    { columns: columns(), rows: ROWS, rowKey: (row) => row.id, ariaLabel: '结果表' },
    options(doc),
  )
  mount(doc, view)
  const table = tableOf(view.element)
  assert.equal(table.tagName, 'TABLE')
  assert.equal(table.getAttribute('aria-label'), '结果表')
  assert.ok(view.element.classList.contains('bio-ui-table--sticky'), '默认粘性表头')

  const heads = allElements(table).filter((element) => element.tagName === 'TH')
  assert.equal(heads.length, 2)
  assert.match(heads[0]?.textContent ?? '', /名称/)
  assert.match(heads[1]?.textContent ?? '', /内力/)
  assert.equal(heads[1]?.classList.contains('is-numeric'), true, '数值列右对齐')

  assert.deepEqual(dataRows(view.element)[0], ['构件 A', '12.5 kN'])
  view.destroy()
})

test('Table：点击表头排序（升 → 降 → 取消），aria-sort 同步', () => {
  const doc = new StubDocument()
  const sorts: Array<string | null> = []
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      onSortChange: (sort) => sorts.push(sort === null ? null : `${sort.key}:${sort.direction}`),
    },
    options(doc),
  )
  mount(doc, view)

  const sortButtons = byClass(view.element, 'bio-ui-table-sort')
  assert.equal(sortButtons.length, 2, '两列都可排序')
  const forceButton = sortButtons[1]
  assert.ok(forceButton)
  forceButton.dispatch('click')

  const head = () => allElements(tableOf(view.element)).filter((element) => element.tagName === 'TH')
  assert.equal(head()[1]?.getAttribute('aria-sort'), 'ascending')
  assert.deepEqual(
    dataRows(view.element).map((row) => row[0]),
    ['构件 B', '构件 A', '构件 C'],
    '升序：-3 < 12.5 < 100',
  )

  byClass(view.element, 'bio-ui-table-sort')[1]?.dispatch('click')
  assert.equal(head()[1]?.getAttribute('aria-sort'), 'descending')
  assert.deepEqual(dataRows(view.element).map((row) => row[0]), ['构件 C', '构件 A', '构件 B'])

  byClass(view.element, 'bio-ui-table-sort')[1]?.dispatch('click')
  assert.equal(head()[1]?.getAttribute('aria-sort'), 'none')
  assert.deepEqual(dataRows(view.element).map((row) => row[0]), ['构件 A', '构件 B', '构件 C'])
  assert.deepEqual(sorts, ['force:asc', 'force:desc', null])
  view.destroy()
})

test('Table：空态 / 加载态 / 错误态与重试、aria-busy', () => {
  const doc = new StubDocument()
  const empty = Table(
    {
      columns: columns(),
      rows: [],
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      emptyTitle: '还没有结果',
      emptyDescription: '点「求解」后显示',
    },
    options(doc),
  )
  mount(doc, empty)
  assert.match(empty.element.textContent ?? '', /还没有结果/)
  assert.equal(byClass(empty.element, 'bio-ui-table-state')[0]?.getAttribute('role'), 'status')
  empty.destroy()

  const loading = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      state: 'loading',
      loadingText: '正在求解…',
    },
    options(doc),
  )
  mount(doc, loading)
  assert.equal(tableOf(loading.element).getAttribute('aria-busy'), 'true')
  assert.equal(byClass(loading.element, 'bio-ui-table-spinner').length, 1)
  assert.match(loading.element.textContent ?? '', /正在求解…/)
  loading.destroy()

  let retried = 0
  const failed = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      state: 'error',
      errorTitle: '结果读取失败',
      errorDescription: '服务端返回 500',
      onRetry: () => (retried += 1),
    },
    options(doc),
  )
  mount(doc, failed)
  const state = byClass(failed.element, 'bio-ui-table-state')[0]
  assert.equal(state?.getAttribute('role'), 'alert')
  assert.match(failed.element.textContent ?? '', /服务端返回 500/)
  byClass(failed.element, 'bio-ui-table-retry')[0]?.dispatch('click')
  assert.equal(retried, 1)
  failed.destroy()
})

test('Table：单选点行、多选复选框与全选、键盘 Space 切换', () => {
  const doc = new StubDocument()
  const singleChanges: Array<readonly string[]> = []
  const single = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      selectionMode: 'single',
      onSelectionChange: (keys) => singleChanges.push(keys),
    },
    options(doc),
  )
  mount(doc, single)
  const rowA = allElements(tableOf(single.element)).filter((element) => element.tagName === 'TR')[1]
  assert.ok(rowA)
  rowA.dispatch('click', { target: rowA })
  const selectedRow = allElements(tableOf(single.element))
    .filter((element) => element.tagName === 'TR')[1]
  assert.equal(selectedRow?.getAttribute('aria-selected'), 'true')
  assert.deepEqual(singleChanges.at(-1), ['a'])
  single.destroy()

  const multiChanges: Array<readonly string[]> = []
  const multi = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      selectionMode: 'multiple',
      onSelectionChange: (keys) => multiChanges.push(keys),
    },
    options(doc),
  )
  mount(doc, multi)
  const checkboxes = () => byClass(multi.element, 'bio-ui-table-checkbox')
  assert.equal(checkboxes().length, 4, '表头一个 + 三行')
  const rowCheckbox = checkboxes()[1]
  assert.ok(rowCheckbox)
  ;(stub(rowCheckbox) as unknown as HTMLInputElement).checked = true
  rowCheckbox.dispatch('change')
  assert.deepEqual(multiChanges.at(-1), ['a'])

  const headerCheckbox = byClass(multi.element, 'bio-ui-table-checkbox')[0]
  assert.ok(headerCheckbox)
  ;(stub(headerCheckbox) as unknown as HTMLInputElement).checked = true
  headerCheckbox.dispatch('change')
  assert.deepEqual([...(multiChanges.at(-1) ?? [])].sort(), ['a', 'b', 'c'])

  // 键盘：聚焦第一行后 Space 取消选中 a。
  const firstRow = allElements(tableOf(multi.element)).filter((element) => element.tagName === 'TR')[1]
  assert.ok(firstRow)
  firstRow.focus()
  firstRow.dispatch('keydown', { key: ' ' })
  assert.deepEqual([...(multiChanges.at(-1) ?? [])].sort(), ['b', 'c'])
  multi.destroy()
})

test('Table：update 换数据不换根节点、className 只增减业务 token、destroy 清理', () => {
  const doc = new StubDocument()
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      className: 'biz-a',
    },
    options(doc),
  )
  mount(doc, view)
  const root = view.element
  assert.ok(root.classList.contains('biz-a'))
  assert.ok(root.classList.contains('bio-ui-table'))

  view.update({ rows: [{ id: 'z', name: '只有一行', force: 1 }], className: 'biz-b' })
  assert.equal(view.element, root)
  assert.ok(!root.classList.contains('biz-a'))
  assert.ok(root.classList.contains('biz-b'))
  assert.ok(root.classList.contains('bio-ui-table'))
  assert.deepEqual(dataRows(root), [['只有一行', '1 kN']])

  assert.ok(doc.getElementById('bio-ui.table') !== null)
  view.destroy()
  assert.equal(doc.getElementById('bio-ui.table'), null)
  assert.equal(allElements(doc.body).includes(stub(root)), false)
})

test('Table：受控排序只回调不改自身顺序（由调用方写回）', () => {
  const doc = new StubDocument()
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      sort: null,
      onSortChange: () => {},
    },
    options(doc),
  )
  mount(doc, view)
  byClass(view.element, 'bio-ui-table-sort')[1]?.dispatch('click')
  assert.deepEqual(dataRows(view.element).map((row) => row[0]), ['构件 A', '构件 B', '构件 C'])
  view.update({ sort: { key: 'force', direction: 'desc' } })
  assert.deepEqual(dataRows(view.element).map((row) => row[0]), ['构件 C', '构件 A', '构件 B'])
  view.destroy()
})
