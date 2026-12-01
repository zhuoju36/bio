/**
 * Table / DataGrid（P319）——列定义、排序、对齐、数值/单位格式化、粘性表头、
 * 行选择，以及空态 / 加载态 / 错误态。
 *
 * ## 不持业务数据
 *
 * 行数据由调用方传入；组件只做"列定义 → 单元格"的投影。格式化是钩子
 * （`column.format`），不是内置的工程单位换算——`bio-ui` 不知道 kN 是什么。
 *
 * ## 排序
 *
 * 受控（`sort` + `onSortChange`）与自管（`defaultSort`）都支持。默认比较器
 * 先按 `column.sortValue`（原始数值，最可靠），再退回单元格文本：数字前缀
 * 会被识别（`12.3 kN` → 12.3），`—` / 空串排最后。**不猜列语义**：
 * 不想让某列可排序就写 `sortable: false`。
 *
 * ## 行选择
 *
 * `single` 点行即选；`multiple` 用复选框（表头复选框全选当前行）。选中集合
 * 可受控。行有 `aria-selected`，复选框有可读名称；↑/↓ 在行间移动、Space
 * 切换选中、Enter 激活行。
 *
 * ## 无障碍
 *
 * 语义 `<table>`（不是 div 拼的假表格），`th scope="col"` + `aria-sort`，
 * 状态行 `role="status"`、错误 `role="alert"`。粘性表头是 CSS，不影响表格语义。
 */

import { t } from './i18n.ts'
import { createPatternRuntime } from './pattern-runtime.ts'
import type { PatternOptions } from './pattern-runtime.ts'
import {
  addExtraClasses,
  clearChildren,
  makeElement,
  setExtraClasses,
} from './pattern-runtime.ts'

/** 列对齐。 */
export type TableAlign = 'left' | 'center' | 'right'

/** 表格状态；`ready` 时按行数自动落到空态。 */
export type TableState = 'ready' | 'loading' | 'empty' | 'error'

/** 排序方向。 */
export type TableSortDirection = 'asc' | 'desc'

/** 当前排序。 */
export interface TableSort {
  readonly key: string
  readonly direction: TableSortDirection
}

/** 选中模式。 */
export type TableSelectionMode = 'none' | 'single' | 'multiple'

/** 一列的定义。 */
export interface TableColumn<T> {
  readonly key: string
  readonly label: string
  /** 从行取原始值（格式化前的值）。 */
  readonly value: (row: T) => unknown
  /** 单元格文本钩子；缺省 `String(value)`，`null`/`undefined` 显示空串。 */
  readonly format?: (value: unknown, row: T) => string
  /** 单位后缀；非空且文本不是占位符时拼成 `文本 单位`。 */
  readonly unit?: string
  readonly align?: TableAlign
  /** 数值列：右对齐 + tabular-nums（`align` 缺省时生效）。 */
  readonly numeric?: boolean
  /** `false` 关闭该列排序；缺省开启。 */
  readonly sortable?: boolean
  /** 排序用的原始值（数字/文本/null）；缺省用 `value`。 */
  readonly sortValue?: (row: T) => number | string | null
  /** 列宽（CSS 值，如 `8ch`）；缺省由内容决定。 */
  readonly width?: string
  readonly className?: string
  readonly title?: string
}

/** {@link Table} 的创建参数。 */
export interface TableProps<T> {
  readonly columns: readonly TableColumn<T>[]
  readonly rows: readonly T[]
  /** 行的稳定键（选中与复用都依赖它）。 */
  readonly rowKey: (row: T, index: number) => string
  readonly ariaLabel: string
  /** 显式状态；缺省按行数判定 ready/empty。 */
  readonly state?: TableState
  readonly emptyTitle?: string
  readonly emptyDescription?: string
  readonly loadingText?: string
  readonly errorTitle?: string
  readonly errorDescription?: string
  readonly onRetry?: () => void
  /** 受控排序；传 `undefined` 用内部状态。 */
  readonly sort?: TableSort | null
  readonly defaultSort?: TableSort | null
  readonly onSortChange?: (sort: TableSort | null) => void
  readonly selectionMode?: TableSelectionMode
  /** 受控选中（行键）；传 `undefined` 用内部状态。 */
  readonly selected?: readonly string[]
  readonly defaultSelected?: readonly string[]
  readonly onSelectionChange?: (keys: readonly string[]) => void
  readonly onRowActivate?: (row: T, index: number) => void
  readonly caption?: string
  readonly stickyHeader?: boolean
  readonly rowLabel?: (row: T, index: number) => string
  readonly className?: string
}

/** {@link Table.update} 的参数：只传入的字段生效。 */
export interface TableUpdate<T> {
  readonly columns?: readonly TableColumn<T>[] | undefined
  readonly rows?: readonly T[] | undefined
  readonly ariaLabel?: string | undefined
  readonly state?: TableState | undefined
  readonly emptyTitle?: string | undefined
  readonly emptyDescription?: string | undefined
  readonly loadingText?: string | undefined
  readonly errorTitle?: string | undefined
  readonly errorDescription?: string | undefined
  readonly onRetry?: (() => void) | null | undefined
  readonly sort?: TableSort | null | undefined
  readonly selected?: readonly string[] | undefined
  readonly onSelectionChange?: ((keys: readonly string[]) => void) | null | undefined
  readonly onRowActivate?: ((row: T, index: number) => void) | null | undefined
  readonly rowLabel?: ((row: T, index: number) => string) | undefined
  readonly className?: string | undefined
}

/** Table 句柄。 */
export interface TableHandle<T> {
  readonly element: HTMLElement
  update(props: TableUpdate<T>): void
  readonly sortState: TableSort | null
  readonly selectedKeys: readonly string[]
  focus(key?: string): void
  destroy(): void
}

/** Table 样式（全部 `--bio-*` token）。 */
export const TABLE_STYLES = `
.bio-ui-table {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--bio-bg);
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
}

.bio-ui-table--fill {
  flex: 1 1 auto;
}

.bio-ui-table-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.bio-ui-table-el {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}

.bio-ui-table-el caption {
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-align: left;
}

.bio-ui-table-el thead th {
  width: var(--bio-table-col-width, auto);
  padding: var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.bio-ui-table--sticky thead th {
  position: sticky;
  top: 0;
  z-index: 1;
}

.bio-ui-table-el thead th.is-numeric {
  text-align: right;
}

.bio-ui-table-el thead th.is-center {
  text-align: center;
}

.bio-ui-table-sort {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-1);
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: inherit;
  cursor: pointer;
}

.bio-ui-table-sort:hover {
  color: var(--bio-text);
}

.bio-ui-table-sort:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
  border-radius: var(--bio-radius-sm);
}

.bio-ui-table-sort-icon {
  color: var(--bio-accent-text);
  font-size: var(--bio-font-xs);
}

.bio-ui-table-sort-icon[hidden] {
  display: none;
}

.bio-ui-table-el tbody td {
  padding: var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-table-line);
  color: var(--bio-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ui-table-el tbody tr:hover td {
  background: var(--bio-row-hover);
}

.bio-ui-table-el tbody tr[aria-selected="true"] td {
  background: var(--bio-sel);
}

.bio-ui-table-el tbody tr:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-table-el tbody td.is-numeric {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.bio-ui-table-el tbody td.is-center {
  text-align: center;
}

.bio-ui-table-select {
  width: 1%;
  white-space: nowrap;
}

.bio-ui-table-checkbox {
  margin: 0;
  accent-color: var(--bio-accent);
}

.bio-ui-table-state-cell {
  padding: var(--bio-space-6) var(--bio-space-4);
  text-align: center;
}

.bio-ui-table-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--bio-space-2);
  color: var(--bio-muted);
}

.bio-ui-table-state-title {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  font-weight: 600;
}

.bio-ui-table-state-description {
  margin: 0;
  max-width: 48ch;
  font-size: var(--bio-font-xs);
  line-height: 1.6;
}

.bio-ui-table-state.is-error .bio-ui-table-state-title {
  color: var(--bio-error-text);
}

.bio-ui-table-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--bio-line);
  border-top-color: var(--bio-accent);
  border-radius: 50%;
  animation: bio-ui-table-spin 800ms linear infinite;
}

.bio-ui-table-retry {
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-sm);
  cursor: pointer;
}

.bio-ui-table-retry:hover {
  border-color: var(--bio-line-hover);
  background: var(--bio-hover);
}

.bio-ui-table-retry:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

@keyframes bio-ui-table-spin {
  to {
    transform: rotate(360deg);
  }
}
`

/** 把单元格值归一成可比较的标量。 */
function comparable(value: unknown): number | string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value ? 1 : 0
  const text = String(value).trim()
  if (text === '' || text === '—' || text === '-' || text === 'N/A') return null
  const numeric = Number(text)
  if (!Number.isNaN(numeric)) return numeric
  // 带单位的显示文本（`12.3 kN` / `1,234.5`）取数字前缀；识别不了就当文本。
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.replace(/,/g, ''))
  if (match !== null) {
    const parsed = Number(match[0])
    if (!Number.isNaN(parsed)) return parsed
  }
  return text
}

function compareScalars(a: number | string | null, b: number | string | null): number {
  // 缺值排最后（升序）；降序时调用方翻转整个结果，缺值就会跑前面——
  // 这里先给"缺值恒最后"的语义，再让方向只影响有值项。
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

export function Table<T>(props: TableProps<T>, options?: PatternOptions): TableHandle<T> {
  const runtime = createPatternRuntime(options, 'bio-ui.table', TABLE_STYLES)
  const { doc } = runtime

  let columns = props.columns
  let rows = props.rows
  let ariaLabel = props.ariaLabel
  let state = props.state
  let emptyTitle = props.emptyTitle
  let emptyDescription = props.emptyDescription
  let loadingText = props.loadingText
  let errorTitle = props.errorTitle
  let errorDescription = props.errorDescription
  let onRetry = props.onRetry
  let sort = props.sort ?? props.defaultSort ?? null
  let sortControlled = props.sort !== undefined
  let selectionMode: TableSelectionMode = props.selectionMode ?? 'none'
  let selected = new Set<string>(props.selected ?? props.defaultSelected ?? [])
  let onSelectionChange = props.onSelectionChange
  let onSortChange = props.onSortChange
  let onRowActivate = props.onRowActivate
  let rowLabel = props.rowLabel
  let className = props.className ?? ''
  const stickyHeader = props.stickyHeader !== false
  const caption = props.caption

  let focusedKey: string | null = null
  let rowElements = new Map<string, HTMLTableRowElement>()

  const element = makeElement(doc, 'div', 'bio-ui-table')
  if (stickyHeader) element.classList.add('bio-ui-table--sticky')
  if (props.className !== undefined) addExtraClasses(element, className)

  const scroll = makeElement(doc, 'div', 'bio-ui-table-scroll')
  const table = makeElement(doc, 'table', 'bio-ui-table-el')
  table.setAttribute('aria-label', ariaLabel)
  scroll.append(table)
  element.append(scroll)

  const effectiveState = (): TableState => {
    if (state !== undefined) return state
    return rows.length === 0 ? 'empty' : 'ready'
  }

  const cellText = (column: TableColumn<T>, row: T): string => {
    const raw = column.value(row)
    const text =
      column.format !== undefined ? column.format(raw, row) : raw === null || raw === undefined ? '' : String(raw)
    if (text === '' || text === '—' || column.unit === undefined || column.unit === '') return text
    return `${text} ${column.unit}`
  }

  const alignClass = (column: TableColumn<T>): string => {
    const align = column.align ?? (column.numeric === true ? 'right' : 'left')
    if (align === 'right') return 'is-numeric'
    if (align === 'center') return 'is-center'
    return ''
  }

  const sortedRows = (): T[] => {
    const list = [...rows]
    const currentSort = sort
    if (currentSort === null) return list
    const column = columns.find((entry) => entry.key === currentSort.key)
    if (column === undefined) return list
    const direction = currentSort.direction === 'desc' ? -1 : 1
    const sortValue = column.sortValue ?? column.value
    return list
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const a = comparable(sortValue(left.row))
        const b = comparable(sortValue(right.row))
        const bothMissing = a === null && b === null
        if (bothMissing) return left.index - right.index
        if (a === null) return 1
        if (b === null) return -1
        const result = compareScalars(a, b)
        return result === 0 ? left.index - right.index : result * direction
      })
      .map((entry) => entry.row)
  }

  const emitSelection = (next: Set<string>): void => {
    selected = next
    onSelectionChange?.([...next])
  }

  const toggleSelection = (key: string, next?: boolean): void => {
    if (selectionMode === 'none') return
    const wasFocused = focusedKey !== null
    if (selectionMode === 'single') {
      emitSelection(next === false ? new Set() : new Set([key]))
      render()
    } else {
      const set = new Set(selected)
      const shouldSelect = next ?? !set.has(key)
      if (shouldSelect) set.add(key)
      else set.delete(key)
      emitSelection(set)
      render()
    }
    if (wasFocused && focusedKey !== null) focusRow(focusedKey)
  }

  const selectAll = (next: boolean): void => {
    if (selectionMode !== 'multiple') return
    const keys = rows.map((row, index) => props.rowKey(row, index))
    emitSelection(next ? new Set(keys) : new Set())
    render()
  }

  const emitSort = (next: TableSort | null): void => {
    sort = next
    onSortChange?.(next)
    if (!sortControlled) render()
  }

  const toggleSort = (column: TableColumn<T>): void => {
    if (column.sortable === false) return
    const currentSort = sort
    if (currentSort !== null && currentSort.key === column.key) {
      emitSort(
        currentSort.direction === 'asc' ? { key: column.key, direction: 'desc' } : null,
      )
      return
    }
    emitSort({ key: column.key, direction: 'asc' })
  }

  const focusRow = (key: string): void => {
    const target = rowElements.get(key)
    if (target !== undefined) target.focus()
  }

  const moveFocus = (delta: number): void => {
    const keys = [...rowElements.keys()]
    if (keys.length === 0) return
    const current = focusedKey === null ? -1 : keys.indexOf(focusedKey)
    const index = current < 0 ? (delta > 0 ? 0 : keys.length - 1) : current + delta
    const clamped = Math.max(0, Math.min(keys.length - 1, index))
    const key = keys[clamped]
    if (key === undefined) return
    focusedKey = key
    focusRow(key)
  }

  const buildStateRow = (columnCount: number): HTMLTableRowElement => {
    const tr = makeElement(doc, 'tr', 'bio-ui-table-state-row')
    const td = makeElement(doc, 'td', 'bio-ui-table-state-cell')
    td.setAttribute('colspan', String(Math.max(1, columnCount)))
    const wrapper = makeElement(doc, 'div', 'bio-ui-table-state')
    const current = effectiveState()
    if (current === 'loading') {
      wrapper.setAttribute('role', 'status')
      wrapper.setAttribute('aria-live', 'polite')
      const spinner = makeElement(doc, 'span', 'bio-ui-table-spinner')
      spinner.setAttribute('aria-hidden', 'true')
      const text = makeElement(doc, 'p', 'bio-ui-table-state-title', loadingText ?? t('bio-ui.table.1'))
      wrapper.append(spinner, text)
    } else if (current === 'error') {
      wrapper.setAttribute('role', 'alert')
      wrapper.classList.add('is-error')
      const title = makeElement(doc, 'p', 'bio-ui-table-state-title', errorTitle ?? t('bio-ui.table.3'))
      wrapper.append(title)
      if (errorDescription !== undefined && errorDescription !== '') {
        wrapper.append(
          makeElement(doc, 'p', 'bio-ui-table-state-description', errorDescription),
        )
      }
      if (onRetry !== undefined) {
        const retry = makeElement(doc, 'button', 'bio-ui-table-retry', t('bio-ui.table.4'))
        retry.type = 'button'
        retry.addEventListener('click', () => onRetry?.())
        wrapper.append(retry)
      }
    } else {
      wrapper.setAttribute('role', 'status')
      const title = makeElement(
        doc,
        'p',
        'bio-ui-table-state-title',
        emptyTitle ?? t('bio-ui.table.2'),
      )
      wrapper.append(title)
      if (emptyDescription !== undefined && emptyDescription !== '') {
        wrapper.append(
          makeElement(doc, 'p', 'bio-ui-table-state-description', emptyDescription),
        )
      }
    }
    td.append(wrapper)
    tr.append(td)
    return tr
  }

  const buildHead = (): HTMLTableSectionElement => {
    const thead = makeElement(doc, 'thead')
    const tr = makeElement(doc, 'tr')
    if (selectionMode === 'multiple') {
      const th = makeElement(doc, 'th', 'bio-ui-table-select')
      th.setAttribute('scope', 'col')
      const checkbox = makeElement(doc, 'input', 'bio-ui-table-checkbox')
      checkbox.type = 'checkbox'
      checkbox.setAttribute('aria-label', t('bio-ui.table.6'))
      const keys = rows.map((row, index) => props.rowKey(row, index))
      const allSelected = keys.length > 0 && keys.every((key) => selected.has(key))
      checkbox.checked = allSelected
      checkbox.addEventListener('change', () => selectAll(checkbox.checked))
      th.append(checkbox)
      tr.append(th)
    }
    for (const column of columns) {
      const th = makeElement(doc, 'th')
      th.setAttribute('scope', 'col')
      const align = alignClass(column)
      if (align !== '') th.classList.add(align)
      if (column.className !== undefined) addExtraClasses(th, column.className)
      // 列宽经 CSS 变量传入：不写内联 `style.width`，样式治理脚本不新增违规。
      if (column.width !== undefined) th.style.setProperty('--bio-table-col-width', column.width)
      if (column.title !== undefined) th.title = column.title
      const currentSort = sort
      const sorted = currentSort !== null && currentSort.key === column.key
      const sortDirection = currentSort === null ? 'asc' : currentSort.direction
      th.setAttribute(
        'aria-sort',
        sorted ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none',
      )
      if (column.sortable === false) {
        th.textContent = column.label
      } else {
        const button = makeElement(doc, 'button', 'bio-ui-table-sort')
        button.type = 'button'
        const label = makeElement(doc, 'span')
        label.textContent = column.label
        const icon = makeElement(
          doc,
          'span',
          'bio-ui-table-sort-icon',
          sorted ? (sortDirection === 'asc' ? '▲' : '▼') : '↕',
        )
        icon.setAttribute('aria-hidden', 'true')
        icon.hidden = !sorted
        button.append(label, icon)
        button.addEventListener('click', () => toggleSort(column))
        th.append(button)
      }
      tr.append(th)
    }
    thead.append(tr)
    return thead
  }

  const buildRow = (row: T, index: number): HTMLTableRowElement => {
    const key = props.rowKey(row, index)
    const tr = makeElement(doc, 'tr')
    tr.dataset.rowKey = key
    tr.tabIndex = focusedKey === key ? 0 : -1
    if (selectionMode !== 'none') {
      tr.setAttribute('aria-selected', selected.has(key) ? 'true' : 'false')
    }
    const label = rowLabel !== undefined ? rowLabel(row, index) : `#${index + 1}`
    if (selectionMode === 'multiple') {
      const td = makeElement(doc, 'td', 'bio-ui-table-select')
      const checkbox = makeElement(doc, 'input', 'bio-ui-table-checkbox')
      checkbox.type = 'checkbox'
      checkbox.checked = selected.has(key)
      checkbox.setAttribute('aria-label', t('bio-ui.table.5', { p0: label }))
      checkbox.addEventListener('change', () => toggleSelection(key, checkbox.checked))
      td.append(checkbox)
      tr.append(td)
    }
    for (const column of columns) {
      const td = makeElement(doc, 'td')
      const align = alignClass(column)
      if (align !== '') td.classList.add(align)
      if (column.className !== undefined) addExtraClasses(td, column.className)
      td.textContent = cellText(column, row)
      tr.append(td)
    }
    tr.addEventListener('click', (event) => {
      const target = event.target as { tagName?: string } | null
      if (typeof target?.tagName === 'string' && target.tagName.toUpperCase() === 'INPUT') return
      focusedKey = key
      if (selectionMode !== 'none') toggleSelection(key)
    })
    tr.addEventListener('dblclick', () => onRowActivate?.(row, index))
    tr.addEventListener('keydown', (event) => handleKeyDown(event as KeyboardEvent, row, index))
    tr.addEventListener('focus', () => {
      focusedKey = key
    })
    rowElements.set(key, tr)
    return tr
  }

  function handleKeyDown(event: KeyboardEvent, row: T, index: number): void {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveFocus(1)
        return
      case 'ArrowUp':
        event.preventDefault()
        moveFocus(-1)
        return
      case ' ':
        if (selectionMode === 'none') return
        event.preventDefault()
        toggleSelection(props.rowKey(row, index))
        return
      case 'Enter':
        event.preventDefault()
        onRowActivate?.(row, index)
        return
      default:
        return
    }
  }

  function render(): void {
    clearChildren(table)
    rowElements = new Map()
    if (caption !== undefined && caption !== '') {
      const captionElement = makeElement(doc, 'caption')
      captionElement.textContent = caption
      table.append(captionElement)
    }
    table.append(buildHead())
    const tbody = makeElement(doc, 'tbody')
    const current = effectiveState()
    if (current !== 'ready') {
      tbody.append(buildStateRow(columns.length + (selectionMode === 'multiple' ? 1 : 0)))
    } else {
      const list = sortedRows()
      for (let index = 0; index < list.length; index += 1) {
        const row = list[index]
        if (row !== undefined) tbody.append(buildRow(row, index))
      }
    }
    table.append(tbody)
    table.setAttribute('aria-busy', current === 'loading' ? 'true' : 'false')
  }

  render()

  let destroyed = false

  return {
    element,
    get sortState(): TableSort | null {
      return sort
    },
    get selectedKeys(): readonly string[] {
      return [...selected]
    },
    update(patch: TableUpdate<T>): void {
      if (patch.columns !== undefined) columns = patch.columns
      if (patch.rows !== undefined) rows = patch.rows
      if (patch.ariaLabel !== undefined) {
        ariaLabel = patch.ariaLabel
        table.setAttribute('aria-label', ariaLabel)
      }
      if (patch.state !== undefined) state = patch.state
      if (patch.emptyTitle !== undefined) emptyTitle = patch.emptyTitle
      if (patch.emptyDescription !== undefined) emptyDescription = patch.emptyDescription
      if (patch.loadingText !== undefined) loadingText = patch.loadingText
      if (patch.errorTitle !== undefined) errorTitle = patch.errorTitle
      if (patch.errorDescription !== undefined) errorDescription = patch.errorDescription
      if (patch.onRetry !== undefined) onRetry = patch.onRetry === null ? undefined : patch.onRetry
      if (patch.sort !== undefined) {
        sort = patch.sort
        sortControlled = true
      }
      if (patch.selected !== undefined) selected = new Set(patch.selected)
      if (patch.onSelectionChange !== undefined) {
        onSelectionChange = patch.onSelectionChange === null ? undefined : patch.onSelectionChange
      }
      if (patch.onRowActivate !== undefined) {
        onRowActivate = patch.onRowActivate === null ? undefined : patch.onRowActivate
      }
      if (patch.rowLabel !== undefined) rowLabel = patch.rowLabel
      if (patch.className !== undefined) {
        className = setExtraClasses(element, className, patch.className)
      }
      render()
    },
    focus(key?: string): void {
      if (key !== undefined) {
        focusedKey = key
        focusRow(key)
        return
      }
      const first = [...rowElements.keys()][0]
      if (first !== undefined) {
        focusedKey = first
        focusRow(first)
      }
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
