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

import { Table, TABLE_STYLES } from './table.ts'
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

/* ── P324：A1 正确性 + B1 虚拟窗口 ─────────────────────────── */

function rowsOf(root: HTMLElement): ReturnType<typeof stub>[] {
  const tbody = allElements(tableOf(root)).find((element) => element.tagName === 'TBODY')
  assert.ok(tbody, '应有 tbody')
  return allElements(tbody).filter(
    (element) => element.tagName === 'TR' && !element.classList.contains('bio-ui-table-spacer'),
  )
}

test('Table（A1）：初始 roving tabindex 有一行可 Tab 进入', () => {
  const doc = new StubDocument()
  const view = Table(
    { columns: columns(), rows: ROWS, rowKey: (row) => row.id, ariaLabel: '结果表' },
    options(doc),
  )
  mount(doc, view)
  const tabIndexes = rowsOf(view.element).map((row) => row.tabIndex)
  assert.deepEqual(tabIndexes, [0, -1, -1], '初始只有第一行是 Tab 停靠点')
  view.destroy()
})

test('Table（A1）：排序后 rowKey / 行下标仍指向原始数据', () => {
  const doc = new StubDocument()
  const activated: number[] = []
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row, index) => `${row.id}:${index}`,
      ariaLabel: '结果表',
      rowLabel: (_row, index) => `第 ${index + 1} 行`,
      onRowActivate: (_row, index) => activated.push(index),
    },
    options(doc),
  )
  mount(doc, view)
  byClass(view.element, 'bio-ui-table-sort')[1]?.dispatch('click')
  assert.deepEqual(
    rowsOf(view.element).map((row) => row.dataset.rowKey),
    ['b:1', 'a:0', 'c:2'],
    '降/升序只改变展示顺序，key 里的下标是原始位置',
  )
  const first = rowsOf(view.element)[0]
  assert.ok(first)
  first.dispatch('dblclick')
  assert.deepEqual(activated, [1], '激活回调拿到的也是原始下标 b=1')
  view.destroy()
})

test('Table（A1）：update 后焦点、滚动、选中保持', () => {
  const doc = new StubDocument()
  const view = Table(
    {
      columns: columns(),
      rows: ROWS,
      rowKey: (row) => row.id,
      ariaLabel: '结果表',
      selectionMode: 'single',
    },
    options(doc),
  )
  mount(doc, view)
  const scroll = byClass(view.element, 'bio-ui-table-scroll')[0]
  assert.ok(scroll)
  scroll.scrollTop = 37
  const rowB = rowsOf(view.element)[1]
  assert.ok(rowB)
  rowB.focus()
  rowB.dispatch('click', { target: rowB })

  view.update({ rows: [...ROWS] })
  assert.equal(scroll.scrollTop, 37, '滚动位置不回到顶部')
  const restored = rowsOf(view.element)[1]
  assert.equal(restored?.dataset.rowKey, 'b')
  assert.equal(stub(doc.activeElement).dataset.rowKey, 'b', '焦点仍在原来的行')
  assert.equal(restored?.getAttribute('aria-selected'), 'true', '选中保持')
  view.destroy()
})

test('Table（B1）：10k 行只渲染可见窗口，滚动与 focus(key) 定位正确', () => {
  const doc = new StubDocument()
  const many = Array.from({ length: 10_000 }, (_value, index) => ({
    id: `r${index}`,
    name: `构件 ${index}`,
    force: index,
  }))
  const view = Table(
    {
      columns: columns(),
      rows: many,
      rowKey: (row) => row.id,
      ariaLabel: '大结果表',
      virtualize: true,
      rowHeight: 20,
      overscan: 2,
      fallbackViewportHeight: 200,
    },
    options(doc),
  )
  mount(doc, view)
  const scroll = byClass(view.element, 'bio-ui-table-scroll')[0]
  assert.ok(scroll)
  assert.equal(tableOf(view.element).getAttribute('aria-rowcount'), '10001')

  const initial = rowsOf(view.element)
  assert.ok(initial.length > 0 && initial.length <= 16, `初始窗口行数 ${initial.length}`)
  assert.equal(initial[0]?.dataset.rowKey, 'r0')

  scroll.scrollTop = 9_999 * 20
  scroll.dispatch('scroll')
  const tail = rowsOf(view.element)
  assert.equal(tail.at(-1)?.dataset.rowKey, 'r9999', '滚到底时最后一行在 DOM 里')
  assert.ok(tail.length <= 16, `滚动后仍只保留窗口行，实际 ${tail.length}`)

  view.focus('r5000')
  assert.equal(scroll.scrollTop, 5000 * 20, 'focus 不在窗口内的行时先滚过去')
  assert.equal(stub(doc.activeElement).dataset.rowKey, 'r5000')
  assert.equal(
    rowsOf(view.element).filter((row) => row.tabIndex === 0).length,
    1,
    '虚拟窗口里也只有一个 roving tab stop',
  )
  assert.ok(allElements(view.element).length < 120, '10k 行的 DOM 仍保持常量级')

  const scrollListenerCount = stub(scroll).listenerCount('scroll')
  assert.equal(scrollListenerCount, 1)
  view.destroy()
  assert.equal(stub(scroll).listenerCount('scroll'), 0, 'destroy 解绑 scroll')
})

test('Table（B3）：惰性行源只构造可见行，onRowClick 不触发内置选中', () => {
  const doc = new StubDocument()
  const rowCount = 100_000
  let built = 0
  const lazy = {
    rowCount,
    rowAt(index: number): Row | undefined {
      if (index < 0 || index >= rowCount) return undefined
      built += 1
      return { id: `r${index}`, name: `行 ${index}`, force: index }
    },
    rowKeyAt(index: number): string {
      return `r${index}`
    },
  }
  const clicks: number[] = []
  const changes: Array<readonly string[]> = []
  const view = Table(
    {
      columns: columns(),
      rows: [],
      lazy,
      rowKey: (row) => row.id,
      ariaLabel: '惰性大表',
      virtualize: true,
      rowHeight: 20,
      overscan: 2,
      fallbackViewportHeight: 200,
      selectionMode: 'single',
      onSelectionChange: (keys) => changes.push(keys),
      onRowClick: (_row, index) => clicks.push(index),
    },
    options(doc),
  )
  mount(doc, view)
  assert.ok(built > 0 && built <= 20, `只构造可见行，实际 ${built}`)
  assert.equal(tableOf(view.element).getAttribute('aria-rowcount'), '100001')
  assert.equal(rowsOf(view.element)[0]?.dataset.rowKey, 'r0')

  rowsOf(view.element)[1]?.dispatch('click', { target: rowsOf(view.element)[1] })
  assert.deepEqual(clicks, [1], 'onRowClick 收到原始下标')
  assert.deepEqual(changes, [], '给了 onRowClick 就不做内置选中')

  view.scrollTop(1_999_800)
  assert.equal(rowsOf(view.element).at(-1)?.dataset.rowKey, 'r99999')
  assert.ok(built < 60, `滚动到底后仍只构造窗口行，实际 ${built}`)
  view.destroy()
})

/**
 * P333：粘性表头的层叠契约（真机上表现为"滚动时内容透出表头"与
 * "打开组覆盖对话框时表头压在新窗口上"）。
 *
 * 这两条都只能由 CSS 修：滚动容器必须 `isolation: isolate` 形成自己的
 * 层叠上下文，表头必须有不透明背景且 z-index 高于表体。测试直接钉住
 * `TABLE_STYLES` 的声明（StubDocument 不解析样式，跑不起真实像素）。
 */
test('Table（P333）：粘性表头隔离在滚动容器内，背景不透明、z-index 高于表体', () => {
  const scrollRule = TABLE_STYLES.match(/\.bio-ui-table-scroll\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(scrollRule, /overflow:\s*auto/, '滚动容器保留 overflow:auto')
  assert.match(scrollRule, /isolation:\s*isolate/, '滚动容器必须形成独立层叠上下文')
  assert.match(scrollRule, /position:\s*relative/, '相对定位给粘性表头提供包含块')

  const stickyRule = TABLE_STYLES.match(/\.bio-ui-table--sticky thead th\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(stickyRule, /position:\s*sticky/)
  assert.match(stickyRule, /background-color:\s*var\(--bio-panel\)/, '表头背景不透明（不依赖继承）')
  assert.match(stickyRule, /background-image:\s*none/, '清掉可能透视的背景图')
  const zIndex = Number(stickyRule.match(/z-index:\s*(\d+)/)?.[1] ?? '0')
  assert.ok(zIndex >= 2, `表头 z-index 必须高于表内其余定位元素，实际 ${zIndex}`)
})
