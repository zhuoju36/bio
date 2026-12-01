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
  /** 单元格附加类名（如数值/严重度色）；空串表示不加。 */
  readonly cellClassName?: (value: unknown, row: T, index: number) => string
  /** 单元格 `title` 提示（悬停说明），缺省无。 */
  readonly cellTitle?: (value: unknown, row: T, index: number) => string
  /**
   * 数据驱动的单元格样式（只经 `style.setProperty` 写入）。
   *
   * 仅给"运行时分类色"这类没有有限类名集合的值用；静态样式仍应走 CSS 类。
   */
  readonly cellStyle?: (value: unknown, row: T, index: number) => Readonly<Record<string, string>>
}

/**
 * 惰性行源：只为可见行构造行对象（10 万行不物化）。
 *
 * `rows` 仍必填（向后兼容），但给了 `lazy` 时以它为数据源；`rowKeyAt` 让
 * 行键不必构造行对象（虚拟窗口每次滚动都扫全表键时很关键）。
 */
export interface TableLazySource<T> {
  readonly rowCount: number
  rowAt(index: number): T | undefined
  rowKeyAt?: (index: number) => string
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
  /**
   * 虚拟窗口：只渲染可见行 + `overscan` 缓冲行，行高固定为 {@link rowHeight}。
   *
   * 大表（1 万行以上）必须开它——否则每个数据行都是一个 `<tr>`，DOM 数与
   * 数据量成正比。滚动、焦点、选择、排序语义与非虚拟模式一致；行高由
   * 调用方保证（单元格单行、不换行），组件不测量真实行高。
   */
  readonly virtualize?: boolean
  /** 虚拟模式的行高（px），缺省 26（与底栏表格一致）。 */
  readonly rowHeight?: number
  /** 虚拟模式上下各多渲染几行，缺省 6。 */
  readonly overscan?: number
  /** 虚拟模式拿不到布局高度时的兜底视口高度，缺省 320。 */
  readonly fallbackViewportHeight?: number
  /** 惰性行源；给了就忽略 `rows` 的内容（仍建议传 `[]`）。 */
  readonly lazy?: TableLazySource<T>
  /** 行附加类名（问题严重度等业务钩子）。 */
  readonly rowClassName?: (row: T, index: number) => string
  /** 行附加 `data-*`（既有脚本按行定位时保留）。 */
  readonly rowDataset?: (row: T, index: number) => Readonly<Record<string, string>>
  /**
   * 行点击的业务回调。给了它就不再做内置选中切换——点击语义由调用方
   * 决定（底栏"点问题行跳到构件"就是这种）。
   */
  readonly onRowClick?: (row: T, index: number) => void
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
  /** 当前滚动位置（px）；传值即设置（用于面板重挂后恢复位置）。 */
  scrollTop(value?: number): number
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

/* 虚拟窗口：行高固定（由 --bio-table-row-height 传入），占位行的 height 也
   从同一个变量换算，滚动条总高度才和数据量一致。 */
.bio-ui-table--virtual tbody tr {
  height: var(--bio-table-row-height, 26px);
}

.bio-ui-table--virtual tbody td {
  padding-top: 0;
  padding-bottom: 0;
  line-height: var(--bio-table-row-height, 26px);
}

.bio-ui-table-spacer td {
  padding: 0;
  border: 0;
  background: transparent;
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

function positiveNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const integer = Math.trunc(value)
  return integer >= 0 ? integer : fallback
}

/** 判断节点是否在 root 内（替身文档没有 `contains`）。 */
function isWithin(root: HTMLElement, node: unknown): boolean {
  let current: unknown = node
  for (let guard = 0; guard < 128; guard += 1) {
    if (current === null || current === undefined) return false
    if (current === (root as unknown)) return true
    current = (current as { parentNode?: unknown }).parentNode
  }
  return false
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
  const virtualize = props.virtualize === true
  const rowHeight = positiveNumber(props.rowHeight, 26)
  const overscan = nonNegativeInteger(props.overscan, 6)
  const fallbackViewportHeight = positiveNumber(props.fallbackViewportHeight, 320)

  /** 聚焦的行键；`focusedKey` 不在当前数据里时由第一行兜底 tabindex=0。 */
  let focusedKey: string | null = null
  /** 当前排序后的原始下标（不随排序变的是"这一行是第几条数据"）。 */
  let entries: number[] = []
  /** 行键 → 当前排序位置；滚动重绘不再重复调 `rowKey` 扫全表。 */
  let keyIndex = new Map<string, number>()
  let rowElements = new Map<string, HTMLTableRowElement>()
  /** 排序按钮的元素与列 key，重绘后按 key 恢复焦点。 */
  let sortButtons = new Map<string, HTMLButtonElement>()
  let focusedSortKey: string | null = null
  /** 虚拟窗口当前渲染区间（闭开区间），供键盘滚动定位。 */
  let rangeStart = 0
  let rangeEnd = 0

  const element = makeElement(doc, 'div', 'bio-ui-table')
  if (stickyHeader) element.classList.add('bio-ui-table--sticky')
  if (virtualize) element.classList.add('bio-ui-table--virtual')
  if (props.className !== undefined) addExtraClasses(element, className)

  const scroll = makeElement(doc, 'div', 'bio-ui-table-scroll')
  const table = makeElement(doc, 'table', 'bio-ui-table-el')
  table.setAttribute('aria-label', ariaLabel)
  if (virtualize) {
    table.style.setProperty('--bio-table-row-height', `${rowHeight}px`)
    table.style.setProperty('--bio-table-col-count', String(Math.max(1, columns.length)))
  }
  scroll.append(table)
  element.append(scroll)
  let tbody = makeElement(doc, 'tbody')

  const lazy = props.lazy
  const totalRows = (): number => (lazy !== undefined ? Math.max(0, lazy.rowCount) : rows.length)
  const rowAt = (index: number): T | undefined =>
    lazy !== undefined ? lazy.rowAt(index) : rows[index]

  const effectiveState = (): TableState => {
    if (state !== undefined) return state
    return totalRows() === 0 ? 'empty' : 'ready'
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

  /**
   * 排序后的**原始下标**列表。
   *
   * `rowKey(row, index)` / `rowLabel` / `onRowActivate` 的 index 必须是数据
   * 原始位置：调用方常拿 index 拼 key（`rowKey: (_, i) => 'r' + i`），若传
   * 排序后的下标，排序一次 key 就和行数据错位——选中、焦点、勾选框全部对
   * 不上。排序只改变展示顺序，不改变"这一行是第几条数据"。
   *
   * 惰性行源下这里只排下标，不物化行对象；比较时按需 `rowAt`（仅排序时）。
   */
  const sortedEntries = (): number[] => {
    const list = Array.from({ length: totalRows() }, (_value, index) => index)
    const currentSort = sort
    if (currentSort === null) return list
    const column = columns.find((entry) => entry.key === currentSort.key)
    if (column === undefined) return list
    const direction = currentSort.direction === 'desc' ? -1 : 1
    const sortValue = column.sortValue ?? column.value
    return list.sort((leftIndex, rightIndex) => {
      const leftRow = rowAt(leftIndex)
      const rightRow = rowAt(rightIndex)
      if (leftRow === undefined || rightRow === undefined) return leftIndex - rightIndex
      const a = comparable(sortValue(leftRow))
      const b = comparable(sortValue(rightRow))
      const bothMissing = a === null && b === null
      if (bothMissing) return leftIndex - rightIndex
      if (a === null) return 1
      if (b === null) return -1
      const result = compareScalars(a, b)
      return result === 0 ? leftIndex - rightIndex : result * direction
    })
  }

  const keyOf = (originalIndex: number): string => {
    if (lazy?.rowKeyAt !== undefined) return lazy.rowKeyAt(originalIndex)
    const row = rowAt(originalIndex)
    return row === undefined ? `#${originalIndex}` : props.rowKey(row, originalIndex)
  }

  const keyAt = (sortedIndex: number): string | undefined => {
    const original = entries[sortedIndex]
    return original === undefined ? undefined : keyOf(original)
  }

  const indexOfKey = (key: string): number => keyIndex.get(key) ?? -1

  const emitSelection = (next: Set<string>): void => {
    selected = next
    onSelectionChange?.([...next])
  }

  const toggleSelection = (key: string, next?: boolean): void => {
    if (selectionMode === 'none') return
    const wasFocused = focusedKey === key
    if (selectionMode === 'single') {
      emitSelection(next === false ? new Set() : new Set([key]))
    } else {
      const set = new Set(selected)
      const shouldSelect = next ?? !set.has(key)
      if (shouldSelect) set.add(key)
      else set.delete(key)
      emitSelection(set)
    }
    renderBody()
    // 点行会重建可见行；焦点原本在这一行时还给它。勾选框点击不算行焦点，
    // 不抢回车内焦点。
    if (wasFocused) focusKey(key)
  }

  const selectAll = (next: boolean): void => {
    if (selectionMode !== 'multiple') return
    const keys = Array.from({ length: totalRows() }, (_value, index) => keyOf(index))
    emitSelection(next ? new Set(keys) : new Set())
    // 只重画 tbody：表头的全选框不能换节点，否则点击后焦点掉到 body。
    renderBody()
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

  /** 聚焦某行；行不在当前虚拟窗口时先滚过去再渲染。 */
  const focusKey = (key: string): boolean => {
    focusedKey = key
    const index = indexOfKey(key)
    if (index < 0) return false
    ensureIndexVisible(index)
    const target = rowElements.get(key)
    if (target === undefined) return false
    target.focus()
    return true
  }

  const viewportHeight = (): number => positiveNumber(scroll.clientHeight, fallbackViewportHeight)

  const ensureIndexVisible = (index: number): void => {
    if (!virtualize) return
    const viewport = viewportHeight()
    const top = scroll.scrollTop
    const first = Math.floor(top / rowHeight)
    const visibleCount = Math.max(1, Math.ceil(viewport / rowHeight))
    let nextTop = top
    if (index < first) nextTop = index * rowHeight
    else if (index >= first + visibleCount) nextTop = (index - visibleCount + 1) * rowHeight
    if (nextTop !== top) scroll.scrollTop = nextTop
    if (nextTop !== top || index < rangeStart || index >= rangeEnd) renderBody()
  }

  const moveFocus = (delta: number): void => {
    if (entries.length === 0) return
    const current = focusedKey === null ? -1 : indexOfKey(focusedKey)
    const index = current < 0 ? (delta > 0 ? 0 : entries.length - 1) : current + delta
    const clamped = Math.max(0, Math.min(entries.length - 1, index))
    const key = keyAt(clamped)
    if (key === undefined) return
    focusedKey = key
    ensureIndexVisible(clamped)
    const target = rowElements.get(key)
    if (target !== undefined) target.focus()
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
    sortButtons = new Map()
    if (selectionMode === 'multiple') {
      const th = makeElement(doc, 'th', 'bio-ui-table-select')
      th.setAttribute('scope', 'col')
      const checkbox = makeElement(doc, 'input', 'bio-ui-table-checkbox')
      checkbox.type = 'checkbox'
      checkbox.setAttribute('aria-label', t('bio-ui.table.6'))
      const keys = Array.from({ length: totalRows() }, (_value, index) => keyOf(index))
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
        button.addEventListener('focus', () => {
          focusedSortKey = column.key
        })
        sortButtons.set(column.key, button)
        th.append(button)
      }
      tr.append(th)
    }
    thead.append(tr)
    return thead
  }

  const buildRow = (
    originalIndex: number,
    sortedIndex: number,
    hasTabStop: boolean,
  ): HTMLTableRowElement | null => {
    const row = rowAt(originalIndex)
    if (row === undefined) return null
    const key = keyOf(originalIndex)
    const tr = makeElement(doc, 'tr')
    tr.dataset.rowKey = key
    // roving tabindex：始终有一行是表格的 Tab 停靠点。初始 `focusedKey`
    // 为 null 时若全部 -1，整张表无法用 Tab 进入（P319 审计 A1）。
    tr.tabIndex = focusedKey === key || (!hasTabStop && sortedIndex === 0) ? 0 : -1
    if (virtualize) {
      // 虚拟窗口只挂可见行；aria-rowindex 让读屏知道"第几行"。
      tr.setAttribute('aria-rowindex', String(sortedIndex + 2))
    }
    if (selectionMode !== 'none') {
      tr.setAttribute('aria-selected', selected.has(key) ? 'true' : 'false')
    }
    if (props.rowClassName !== undefined) {
      const extra = props.rowClassName(row, originalIndex)
      if (extra !== '') addExtraClasses(tr, extra)
    }
    if (props.rowDataset !== undefined) {
      for (const [name, value] of Object.entries(props.rowDataset(row, originalIndex))) {
        tr.setAttribute(name.startsWith('data-') ? name : `data-${name}`, String(value))
      }
    }
    const label = rowLabel !== undefined ? rowLabel(row, originalIndex) : `#${originalIndex + 1}`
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
      const raw = column.value(row)
      if (column.cellClassName !== undefined) {
        const extra = column.cellClassName(raw, row, originalIndex)
        if (extra !== '') addExtraClasses(td, extra)
      }
      if (column.cellTitle !== undefined) {
        const hint = column.cellTitle(raw, row, originalIndex)
        if (hint !== '') td.title = hint
      }
      if (column.cellStyle !== undefined) {
        for (const [name, value] of Object.entries(column.cellStyle(raw, row, originalIndex))) {
          td.style.setProperty(name, String(value))
        }
      }
      td.textContent = cellText(column, row)
      tr.append(td)
    }
    tr.addEventListener('click', (event) => {
      const target = event.target as { tagName?: string } | null
      if (typeof target?.tagName === 'string' && target.tagName.toUpperCase() === 'INPUT') return
      focusedKey = key
      if (props.onRowClick !== undefined) {
        props.onRowClick(row, originalIndex)
        return
      }
      if (selectionMode !== 'none') toggleSelection(key)
    })
    tr.addEventListener('dblclick', () => onRowActivate?.(row, originalIndex))
    tr.addEventListener('keydown', (event) => handleKeyDown(event as KeyboardEvent, row, originalIndex))
    tr.addEventListener('focus', () => {
      focusedKey = key
      focusedSortKey = null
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

  function buildSpacer(count: number): HTMLTableRowElement {
    const tr = makeElement(doc, 'tr', 'bio-ui-table-spacer')
    tr.setAttribute('aria-hidden', 'true')
    const td = makeElement(doc, 'td')
    td.setAttribute('colspan', String(columnCount()))
    // 占位行只负责撑出滚动条：高度 = 行数 × 固定行高。
    td.style.setProperty('height', `${Math.max(0, count) * rowHeight}px`)
    tr.append(td)
    return tr
  }

  const columnCount = (): number =>
    Math.max(1, columns.length + (selectionMode === 'multiple' ? 1 : 0))

  function renderBody(): void {
    // 清空 tbody 会让滚动高度瞬间归零，浏览器可能把 scrollTop 夹回 0；
    // 重建占位行后必须把用户/键盘刚设的位置还原（P324 真机验收发现）。
    const preservedTop = scroll.scrollTop
    clearChildren(tbody)
    rowElements = new Map()
    const current = effectiveState()
    if (current !== 'ready') {
      rangeStart = 0
      rangeEnd = 0
      tbody.append(buildStateRow(columnCount()))
      return
    }
    const total = entries.length
    if (!virtualize) {
      const hasTabStop = focusedKey !== null && keyIndex.has(focusedKey)
      for (let index = 0; index < total; index += 1) {
        const original = entries[index]
        if (original === undefined) continue
        const rowElement = buildRow(original, index, hasTabStop)
        if (rowElement !== null) tbody.append(rowElement)
      }
      rangeStart = 0
      rangeEnd = total
      return
    }
    // 可见区间 = 滚动位置 / 固定行高，上下各加 overscan 缓冲行。
    const viewport = viewportHeight()
    const first = Math.floor(preservedTop / rowHeight)
    const visible = Math.max(1, Math.ceil(viewport / rowHeight))
    const start = Math.max(0, Math.min(total, first - overscan))
    const end = Math.max(start, Math.min(total, first + visible + overscan))
    rangeStart = start
    rangeEnd = end
    const hasTabStop = focusedKey !== null && keyIndex.has(focusedKey)
    if (start > 0) tbody.append(buildSpacer(start))
    for (let index = start; index < end; index += 1) {
      const original = entries[index]
      if (original === undefined) continue
      const rowElement = buildRow(original, index, hasTabStop)
      if (rowElement !== null) tbody.append(rowElement)
    }
    if (end < total) tbody.append(buildSpacer(total - end))
    if (scroll.scrollTop !== preservedTop) scroll.scrollTop = preservedTop
  }

  function render(): void {
    // 重绘前记下滚动与焦点：更新/排序后表格内容变了，但用户的位置不该被
    // 重置到顶部，焦点也不该掉到 body（P319 审计 A1）。
    const activeBefore = doc.activeElement
    const rowWasFocused =
      activeBefore !== null &&
      isWithin(element, activeBefore) &&
      typeof (activeBefore as HTMLElement).dataset?.rowKey === 'string'
    const sortWasFocused = focusedSortKey !== null && activeBefore !== null && isWithin(element, activeBefore)
    const scrollTop = scroll.scrollTop
    const scrollLeft = scroll.scrollLeft

    entries = effectiveState() === 'ready' ? sortedEntries() : []
    keyIndex = new Map()
    for (let index = 0; index < entries.length; index += 1) {
      const original = entries[index]
      if (original !== undefined) keyIndex.set(keyOf(original), index)
    }

    clearChildren(table)
    rowElements = new Map()
    if (caption !== undefined && caption !== '') {
      const captionElement = makeElement(doc, 'caption')
      captionElement.textContent = caption
      table.append(captionElement)
    }
    table.append(buildHead())
    tbody = makeElement(doc, 'tbody')
    table.append(tbody)
    table.setAttribute('aria-busy', effectiveState() === 'loading' ? 'true' : 'false')
    if (virtualize) table.setAttribute('aria-rowcount', String(entries.length + 1))
    renderBody()

    scroll.scrollTop = scrollTop
    scroll.scrollLeft = scrollLeft
    if (sortWasFocused && focusedSortKey !== null) {
      sortButtons.get(focusedSortKey)?.focus()
    } else if (rowWasFocused && focusedKey !== null) {
      // 行可能已不在新数据里；focusKey 找不到就不抢焦点。
      focusKey(focusedKey)
    }
  }

  const handleScroll = (): void => {
    if (virtualize) renderBody()
  }
  if (virtualize) scroll.addEventListener('scroll', handleScroll)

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
    scrollTop(value?: number): number {
      if (value !== undefined) {
        scroll.scrollTop = value
        if (virtualize) renderBody()
      }
      return scroll.scrollTop
    },
    focus(key?: string): void {
      if (key !== undefined) {
        focusKey(key)
        return
      }
      const first = keyAt(0)
      if (first !== undefined) focusKey(first)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      if (virtualize) scroll.removeEventListener('scroll', handleScroll)
      rowElements = new Map()
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
