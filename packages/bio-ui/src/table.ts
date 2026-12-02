/**
 * Table / DataGrid（P319，P329 增列布局）——列定义、排序、对齐、数值/单位
 * 格式化、粘性表头、行选择、空态 / 加载态 / 错误态，以及可选的列宽拖拽/
 * 表头列菜单/列显隐/多级表头/按 `tableId` 持久化。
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
 *
 * ## 列布局（P329，全部可选）
 *
 * `resizableColumns: true` 才加列宽拖拽、表头列菜单与 `<colgroup>`：
 *
 *  - 列宽只经 CSS 变量 `--bio-table-col-width` / `<col>` 下发，**不写内联
 *    `width`**；拖拽开始先把未显式的列冻结成当前像素宽度，避免百分比与
 *    px 混排时浏览器把其余列压成 0。
 *  - `minWidth`/`maxWidth` 夹取拖拽与菜单调宽；双击分隔线按可见单元格内容
 *    自适应（虚拟窗口只量可见行，文档里写明）。
 *  - 表头菜单（键盘可达，复用 `Menu` 的 ↑/↓/Home/End/Enter/Esc 契约）提供
 *    调宽、自适应、重置、以及全部叶子列的显隐勾选；至少保留一列。
 *  - `hiddenColumns` 受控、`defaultHiddenColumns` 非受控；`setHiddenColumns`
 *    是 API 入口。分组列 key 会展开成它的叶子列。
 *  - 多级表头由 `column.children` 表达，分组列生成 `colspan`、浅层叶子生成
 *    `rowspan`；排序/虚拟窗口/焦点/选择都只针对叶子列。多级表头不做粘性
 *    （rowspan 与 sticky 叠加会互相遮挡），单级表头仍是粘性表头。
 *  - 给了 `tableId` 就按 `bio-ui.table.<tableId>` 持久化列宽与显隐；JSON 带
 *    `version`（{@link TABLE_LAYOUT_SCHEMA_VERSION}），版本不符/坏值整体忽略。
 */

import { t } from './i18n.ts'
import { createMenu } from './menu.ts'
import type { MenuHandle, MenuItem } from './menu.ts'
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
  /**
   * 子列：给多级表头用。有 `children` 的列是**分组列**（只画表头，
   * 不取值/不排序），叶子列才是真正的数据列。
   */
  readonly children?: readonly TableColumn<T>[]
  /** 从行取原始值（格式化前的值）；分组列忽略。 */
  readonly value?: (row: T) => unknown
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
  /**
   * 初始列宽（CSS 值，如 `120px` / `14%`）；缺省由布局决定。
   *
   * 用户拖拽/菜单调整后以像素值覆盖它；持久化里存的也是像素值。
   */
  readonly width?: string
  /** 允许拖拽/菜单调宽；缺省 true。 */
  readonly resizable?: boolean
  /** 允许被隐藏；缺省 true。 */
  readonly hideable?: boolean
  /** 拖拽/菜单允许的最小宽度（px），缺省 48。 */
  readonly minWidth?: number
  /** 拖拽/菜单允许的最大宽度（px），缺省 960。 */
  readonly maxWidth?: number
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
   * 启用列宽拖拽 + `<colgroup>` + 表头列菜单（可选能力；缺省关闭）。
   *
   * 打开后单元格仍保持单行（虚拟窗口的固定行高契约不能破）；列宽只经
   * CSS 变量写，不写内联 `width`。
   */
  readonly resizableColumns?: boolean
  /** 表头列菜单；缺省跟随 {@link TableProps.resizableColumns}。 */
  readonly columnMenu?: boolean
  /** 受控隐藏列（叶子列 key）；传了它就是受控，变更只走 `onHiddenColumnsChange`。 */
  readonly hiddenColumns?: readonly string[]
  /** 非受控初始隐藏列；持久化值优先于它。 */
  readonly defaultHiddenColumns?: readonly string[]
  readonly onHiddenColumnsChange?: (keys: readonly string[]) => void
  /**
   * 非受控初始列宽（px，按叶子列 key）。
   *
   * 优先级：持久化值 > `defaultColumnWidths` > `column.width`。
   */
  readonly defaultColumnWidths?: Readonly<Record<string, number>>
  /** 用户确认列宽后回调（拖拽结束/双击自适应/菜单调宽/API 设置）。 */
  readonly onColumnWidthsChange?: (widths: Readonly<Record<string, number>>) => void
  /** 持久化 id：按 `bio-ui.table.<tableId>` 存列宽/显隐。 */
  readonly tableId?: string
  /** 显式关闭持久化；缺省给了 `tableId` 就开启。 */
  readonly persistColumnLayout?: boolean
  /** 持久化存储替身；缺省 localStorage，不可用时退化为内存。 */
  readonly storage?: TableLayoutStore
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
  /** 受控隐藏列写回（传了就切到受控模式）。 */
  readonly hiddenColumns?: readonly string[] | undefined
  /** 直接覆盖当前显式列宽（px，按叶子列 key）。 */
  readonly columnWidths?: Readonly<Record<string, number>> | undefined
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
  /** 当前隐藏的叶子列 key（列顺序）。 */
  readonly hiddenColumns: readonly string[]
  /** 当前显式列宽（px，按叶子列 key）；没有显式宽度的列不出现。 */
  readonly columnWidths: Readonly<Record<string, number>>
  /** 设置隐藏列（API 入口；至少保留一列）。 */
  setHiddenColumns(keys: readonly string[]): void
  /** 设置某列宽度（px）；`null` 恢复 `column.width`/自动。 */
  setColumnWidth(key: string, width: number | null): void
  /** 恢复默认布局：清空列宽与隐藏（受控隐藏列不动）。 */
  resetColumnLayout(): void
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
  /* P333：粘性表头必须留在**表格自己的层叠上下文**里。
     否则 sticky th 的 z-index 会与对话框层（.bio-dialog-layer）里的
     后开窗口直接比较——在结果对话框上再打开"组覆盖项"时，底层表格的
     表头会压在新窗口内容上。isolation 让表头永远不可能画到表格外面。 */
  position: relative;
  isolation: isolate;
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

.bio-ui-table-el col {
  width: var(--bio-table-col-width, auto);
}

.bio-ui-table--columns .bio-ui-table-el {
  table-layout: fixed;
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

.bio-ui-table--columns:not(.bio-ui-table--sticky) .bio-ui-table-el thead th {
  position: relative;
}

.bio-ui-table-el thead th.bio-ui-table-group-head {
  text-align: center;
}

.bio-ui-table-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
}

.bio-ui-table-head .bio-ui-table-sort {
  flex: 1 1 auto;
  min-width: 0;
}

.bio-ui-table-head-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ui-table-column-menu-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--bio-space-4);
  height: var(--bio-space-4);
  padding: 0;
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.bio-ui-table-column-menu-button::before {
  content: '\\22EE';
}

.bio-ui-table-column-menu-button:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}

.bio-ui-table-column-menu-button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-table-column-menu-button[aria-expanded='true'] {
  background: var(--bio-sel);
  color: var(--bio-text);
}

.bio-ui-table-resizer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  width: 6px;
  cursor: col-resize;
  touch-action: none;
}

.bio-ui-table-resizer::after {
  content: '';
  position: absolute;
  top: var(--bio-space-1);
  right: 2px;
  bottom: var(--bio-space-1);
  width: 1px;
  background: transparent;
}

.bio-ui-table-resizer:hover::after,
.bio-ui-table-resizer:focus-visible::after,
.bio-ui-table-resizer--active::after {
  background: var(--bio-accent);
}

.bio-ui-table-resizer:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-table--resizing,
.bio-ui-table--resizing * {
  cursor: col-resize !important;
  user-select: none;
}

/* 填充列：没有单元格，只负责把"列宽之和小于容器"的剩余宽度吸收掉。
   没有它时 Chromium 的 fixed layout 会按比例把所有列一起拉宽，拖拽像素
   就对不上；有了它，显式列宽始终是精确值，表宽 = max(100%, 列宽之和)。 */
.bio-ui-table-el .bio-ui-table-filler {
  padding: 0;
  border: 0;
  background: transparent;
}

.bio-ui-table-el thead th.bio-ui-table-filler {
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

.bio-ui-table--sticky thead th {
  position: sticky;
  top: 0;
  /* 表头要在数据单元格之上；滚动容器已 isolation，这个 2 只与表内的
     列宽拖拽手柄（z-index: 2）/填充列比较，不会逃出表格。 */
  z-index: 2;
  /* 显式不透明背景：主题 token 本身是不透明色，但背景图/继承的
     background-image 可能让滚动内容透出来，这里一并清掉。 */
  background-color: var(--bio-panel);
  background-image: none;
  background-clip: padding-box;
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

/* ───────────────────── 列布局：类型 / 持久化 / 纯函数 ───────────────────── */

/** 列布局持久化 schema 版本；结构变更时升版本，旧值整体忽略。 */
export const TABLE_LAYOUT_SCHEMA_VERSION = 1

/** 列布局持久化 key 前缀（完整 key：`bio-ui.table.<tableId>`）。 */
export const TABLE_LAYOUT_STORAGE_PREFIX = 'bio-ui.table.'

/** 列宽下限（px）缺省值。 */
export const TABLE_COLUMN_WIDTH_MIN = 48

/** 列宽上限（px）缺省值。 */
export const TABLE_COLUMN_WIDTH_MAX = 960

/** 持久化存储的最小接口（`localStorage` 同形；测试可注入内存替身）。 */
export interface TableLayoutStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** 持久化到存储里的列布局；JSON 里还带 `version`。 */
export interface TablePersistedLayout {
  readonly widths: Readonly<Record<string, number>>
  readonly hidden: readonly string[]
}

/** `tableId` → 持久化 key。 */
export function tableLayoutStorageKey(tableId: string): string {
  return `${TABLE_LAYOUT_STORAGE_PREFIX}${tableId}`
}

/** 内存 store：无 localStorage 时的兜底，测试也用它。 */
export function createMemoryTableLayoutStore(): TableLayoutStore {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

/** 把列宽夹进 [min, max]；非有限值落到下限。 */
export function clampColumnWidth(
  width: number,
  min: number = TABLE_COLUMN_WIDTH_MIN,
  max: number = TABLE_COLUMN_WIDTH_MAX,
): number {
  const low = Number.isFinite(min) ? Math.max(16, min) : TABLE_COLUMN_WIDTH_MIN
  const high = Number.isFinite(max) ? Math.max(low + 1, max) : TABLE_COLUMN_WIDTH_MAX
  if (!Number.isFinite(width)) return low
  return Math.min(high, Math.max(low, width))
}

/**
 * 解析持久化 JSON。
 *
 * 坏 JSON、非对象、缺 `version`、版本不符都返回 `null`（按默认布局处理）：
 * 旧版本的数据可能把列宽解释成别的语义，宁可丢一次用户调整，也不要把
 * 表格画成不可用的窄条。
 */
export function parsePersistedTableLayout(raw: string | null): TablePersistedLayout | null {
  if (raw === null || raw === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (record.version !== TABLE_LAYOUT_SCHEMA_VERSION) return null
  const widths: Record<string, number> = {}
  const rawWidths = record.widths
  if (typeof rawWidths === 'object' && rawWidths !== null && !Array.isArray(rawWidths)) {
    for (const [key, value] of Object.entries(rawWidths)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        widths[key] = value
      }
    }
  }
  const hidden: string[] = []
  const rawHidden = record.hidden
  if (Array.isArray(rawHidden)) {
    for (const key of rawHidden) {
      if (typeof key === 'string' && key !== '' && !hidden.includes(key)) hidden.push(key)
    }
  }
  return { widths, hidden }
}

/**
 * 归一化隐藏列：只保留存在的叶子列，按列顺序输出，并保证至少留一列。
 *
 * 传分组列的 key 时展开成它的全部叶子列；未知 key 忽略。所有列都被隐藏时
 * 保留第一列（菜单/API 都不能把表变成"没有数据列"）。
 */
export function normalizeHiddenColumns<T>(
  hidden: readonly string[],
  columns: readonly TableColumn<T>[],
): readonly string[] {
  const leaves = leafColumns(columns)
  const hiddenSet = new Set(hidden)
  const result: string[] = []
  for (const leaf of leaves) {
    if (leaf.column.hideable === false) continue
    let matches = hiddenSet.has(leaf.key)
    if (!matches) {
      for (let index = 0; index < leaf.ancestors.length; index += 1) {
        if (hiddenSet.has(leaf.ancestors[index] ?? '')) {
          matches = true
          break
        }
      }
    }
    if (matches) result.push(leaf.key)
  }
  if (leaves.length > 0 && result.length >= leaves.length) {
    const first = leaves[0]?.key
    return first === undefined ? result : result.filter((key) => key !== first)
  }
  return result
}

/* ───────────────────── 列布局：内部类型与小工具 ───────────────────── */

interface LeafColumn<T> {
  readonly key: string
  readonly column: TableColumn<T>
  readonly depth: number
  /** 祖先分组列的 key（从外到内）；`hiddenColumns` 传分组 key 时用。 */
  readonly ancestors: readonly string[]
}

interface HeaderCell<T> {
  readonly column: TableColumn<T>
  readonly colspan: number
  readonly rowspan: number
  readonly isLeaf: boolean
}

interface PointerLike {
  readonly clientX?: number
  readonly clientY?: number
  readonly button?: number
  readonly pointerId?: number
  preventDefault?(): void
  stopPropagation?(): void
}

/** 叶子列（有 children 的列是分组列，递归展开）。 */
function leafColumns<T>(columns: readonly TableColumn<T>[]): LeafColumn<T>[] {
  const leaves: LeafColumn<T>[] = []
  const visit = (list: readonly TableColumn<T>[], depth: number, ancestors: readonly string[]): void => {
    for (const column of list) {
      const children = column.children ?? []
      if (children.length > 0) {
        visit(children, depth + 1, [...ancestors, column.key])
        continue
      }
      leaves.push({ key: column.key, column, depth, ancestors })
    }
  }
  visit(columns, 0, [])
  return leaves
}

/** 表头行数 = 最深叶子的深度 + 1；空列定义也保留一行（放全选框/空态）。 */
function maxHeaderRows<T>(columns: readonly TableColumn<T>[]): number {
  const depthOf = (column: TableColumn<T>): number => {
    const children = column.children ?? []
    if (children.length === 0) return 0
    let deepest = 0
    for (const child of children) deepest = Math.max(deepest, depthOf(child))
    return deepest + 1
  }
  let deepest = 0
  for (const column of columns) deepest = Math.max(deepest, depthOf(column))
  return deepest + 1
}

/** 表头单元格：分组列 colspan、浅层叶子 rowspan。 */
function buildHeaderRows<T>(
  columns: readonly TableColumn<T>[],
  hidden: ReadonlySet<string>,
): HeaderCell<T>[][] {
  const rowCount = maxHeaderRows(columns)
  const rows: HeaderCell<T>[][] = Array.from({ length: rowCount }, () => [])
  const countVisible = (column: TableColumn<T>): number => {
    const children = column.children ?? []
    if (children.length === 0) return hidden.has(column.key) ? 0 : 1
    let total = 0
    for (const child of children) total += countVisible(child)
    return total
  }
  const visit = (list: readonly TableColumn<T>[], depth: number): void => {
    for (const column of list) {
      const count = countVisible(column)
      if (count === 0) continue
      const children = column.children ?? []
      if (children.length > 0) {
        rows[depth]?.push({ column, colspan: count, rowspan: 1, isLeaf: false })
        visit(children, depth + 1)
      } else {
        rows[depth]?.push({
          column,
          colspan: 1,
          rowspan: Math.max(1, rowCount - depth),
          isLeaf: true,
        })
      }
    }
  }
  visit(columns, 0)
  return rows
}

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseCssPixels(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value.trim())
  if (match === null) return undefined
  const parsed = Number(match[1])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function columnMinWidth<T>(column: TableColumn<T>): number {
  return Math.max(16, finiteNumber(column.minWidth) ?? TABLE_COLUMN_WIDTH_MIN)
}

function columnMaxWidth<T>(column: TableColumn<T>): number {
  const max = finiteNumber(column.maxWidth) ?? TABLE_COLUMN_WIDTH_MAX
  return Math.max(columnMinWidth(column) + 1, max)
}

/** 估算文本宽度用的"显示单位"：CJK 记 2，其余记 1。 */
function displayUnits(text: string): number {
  let units = 0
  for (const character of text) {
    units += /[\u2e80-\u9fff\uff00-\uffef]/.test(character) ? 2 : 1
  }
  return units
}

function resolveLayoutStore(injected: TableLayoutStore | undefined): TableLayoutStore | null {
  if (injected !== undefined) return injected
  try {
    const storage = globalThis.localStorage
    if (
      storage !== null &&
      storage !== undefined &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function'
    ) {
      return storage
    }
  } catch {
    // 隐私模式/策略禁用：访问 localStorage 本身就可能抛。
  }
  return createMemoryTableLayoutStore()
}

function readLayoutStore(store: TableLayoutStore, key: string): string | null {
  try {
    return store.getItem(key)
  } catch {
    return null
  }
}

/* ────────────────────────────── Table ────────────────────────────── */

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
  const selectionMode: TableSelectionMode = props.selectionMode ?? 'none'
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
  const resizableColumns = props.resizableColumns === true
  const columnMenu = props.columnMenu ?? resizableColumns

  /* 列布局持久化：tableId 缺省不持久化；存储不可用时退化为内存。 */
  const persistColumnLayout =
    props.persistColumnLayout ?? (typeof props.tableId === 'string' && props.tableId !== '')
  const layoutStoreKey =
    persistColumnLayout && props.tableId !== undefined && props.tableId !== ''
      ? tableLayoutStorageKey(props.tableId)
      : null
  const layoutStorage = layoutStoreKey === null ? null : resolveLayoutStore(props.storage)
  const persistedLayout =
    layoutStorage === null || layoutStoreKey === null
      ? null
      : parsePersistedTableLayout(readLayoutStore(layoutStorage, layoutStoreKey))

  let hiddenControlled = props.hiddenColumns !== undefined
  let hidden = new Set<string>(
    props.hiddenColumns ?? persistedLayout?.hidden ?? props.defaultHiddenColumns ?? [],
  )
  const widths = new Map<string, number>()
  if (persistedLayout !== null) {
    for (const [key, value] of Object.entries(persistedLayout.widths)) widths.set(key, value)
  }
  if (props.defaultColumnWidths !== undefined) {
    for (const [key, value] of Object.entries(props.defaultColumnWidths)) {
      if (!widths.has(key)) widths.set(key, value)
    }
  }

  /** 聚焦的行键；`focusedKey` 不在当前数据里时由第一行兜底 tabindex=0。 */
  let focusedKey: string | null = null
  /** 当前排序后的原始下标（不随排序变的是"这一行是第几条数据"）。 */
  let entries: number[] = []
  /** 行键 → 当前排序位置；滚动重绘不再重复调 `rowKey` 扫全表。 */
  let keyIndex = new Map<string, number>()
  let rowElements = new Map<string, HTMLTableRowElement>()
  /** 排序按钮/表头菜单按钮/列宽分隔线，重绘后按 key 恢复焦点/状态。 */
  let sortButtons = new Map<string, HTMLButtonElement>()
  let menuButtons = new Map<string, HTMLButtonElement>()
  let resizers = new Map<string, HTMLElement>()
  let focusedSortKey: string | null = null
  let focusedHeaderKey: string | null = null
  /** 隐藏列后要落焦的表头菜单按钮 key（旧按钮随列一起消失）。 */
  let pendingHeaderFocusKey: string | null = null
  /** 虚拟窗口当前渲染区间（闭开区间），供键盘滚动定位。 */
  let rangeStart = 0
  let rangeEnd = 0

  /** 当前可见叶子列（隐藏列剔除后；至少一列）。 */
  let leaves: LeafColumn<T>[] = []
  let allLeaves: LeafColumn<T>[] = []
  let allLeavesByKey = new Map<string, LeafColumn<T>>()
  let headerRows: HeaderCell<T>[][] = []
  let headerCells = new Map<string, HTMLTableCellElement>()
  /** 每列当前窗口内的数据单元格（双击自适应按内容量宽用）。 */
  let columnCells = new Map<string, HTMLTableCellElement[]>()
  let colElements = new Map<string, HTMLTableColElement>()
  /** 打开中的列菜单；重绘/销毁前统一释放（菜单面板挂在 body 上）。 */
  let menus: MenuHandle[] = []
  let dragState: {
    readonly key: string
    readonly startX: number
    readonly startWidth: number
    currentWidth: number
  } | null = null
  /** 持久化失败只提示一次：隐私模式下每次拖拽都警告会刷屏。 */
  let layoutPersistWarned = false

  const element = makeElement(doc, 'div', 'bio-ui-table')
  if (virtualize) element.classList.add('bio-ui-table--virtual')
  if (resizableColumns) element.classList.add('bio-ui-table--columns')
  if (props.className !== undefined) addExtraClasses(element, className)

  const scroll = makeElement(doc, 'div', 'bio-ui-table-scroll')
  const table = makeElement(doc, 'table', 'bio-ui-table-el')
  table.setAttribute('aria-label', ariaLabel)
  if (resizableColumns || columnMenu) table.tabIndex = -1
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
    const read = column.value
    if (read === undefined) return ''
    const raw = read(row)
    const text =
      column.format !== undefined
        ? column.format(raw, row)
        : raw === null || raw === undefined
          ? ''
          : String(raw)
    if (text === '' || text === '—' || column.unit === undefined || column.unit === '') return text
    return `${text} ${column.unit}`
  }

  const alignClass = (column: TableColumn<T>): string => {
    const align = column.align ?? (column.numeric === true ? 'right' : 'left')
    if (align === 'right') return 'is-numeric'
    if (align === 'center') return 'is-center'
    return ''
  }

  const hasLayout = (): boolean => {
    const view = doc.defaultView
    return view !== null && view !== undefined
  }

  const readRectWidth = (target: HTMLElement | undefined): number | undefined => {
    if (target === undefined) return undefined
    const read = (target as { getBoundingClientRect?: unknown }).getBoundingClientRect
    if (typeof read !== 'function') return undefined
    const rect = (target as unknown as {
      getBoundingClientRect(): { width: number; height: number }
    }).getBoundingClientRect()
    return Number.isFinite(rect.width) && rect.width > 0 ? rect.width : undefined
  }

  const scrollWidthOf = (target: HTMLElement | undefined): number => {
    if (target === undefined) return 0
    const value = (target as { scrollWidth?: unknown }).scrollWidth
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }

  /* ── 列布局状态 ─────────────────────────────────────────── */

  function computeLayout(): void {
    allLeaves = leafColumns(columns)
    allLeavesByKey = new Map(allLeaves.map((leaf) => [leaf.key, leaf]))
    hidden = new Set(normalizeHiddenColumns([...hidden], columns))
    for (const key of [...widths.keys()]) {
      const leaf = allLeavesByKey.get(key)
      const value = widths.get(key)
      if (leaf === undefined || value === undefined) {
        widths.delete(key)
        continue
      }
      widths.set(key, clampColumnWidth(value, columnMinWidth(leaf.column), columnMaxWidth(leaf.column)))
    }
    leaves = allLeaves.filter((leaf) => !hidden.has(leaf.key))
    if (leaves.length === 0 && allLeaves.length > 0) {
      leaves = allLeaves.slice(0, 1)
      const first = leaves[0]
      if (first !== undefined) hidden.delete(first.key)
    }
    headerRows = buildHeaderRows(columns, hidden)
  }

  function snapshotWidths(): Readonly<Record<string, number>> {
    const snapshot: Record<string, number> = {}
    for (const leaf of allLeaves) {
      const width = widths.get(leaf.key)
      if (width !== undefined) snapshot[leaf.key] = Math.round(width)
    }
    return snapshot
  }

  function persistLayout(): void {
    if (layoutStorage === null || layoutStoreKey === null) return
    const persisted: Record<string, number> = {}
    for (const leaf of allLeaves) {
      const width = widths.get(leaf.key)
      if (width !== undefined && Number.isFinite(width)) persisted[leaf.key] = Math.round(width)
    }
    const payload = {
      version: TABLE_LAYOUT_SCHEMA_VERSION,
      widths: persisted,
      hidden: allLeaves.filter((leaf) => hidden.has(leaf.key)).map((leaf) => leaf.key),
    }
    try {
      layoutStorage.setItem(layoutStoreKey, JSON.stringify(payload))
    } catch {
      // 配额/隐私模式：布局记不住不影响本次会话，只提示一次。
      if (!layoutPersistWarned) {
        layoutPersistWarned = true
        console.warn(t('bio-ui.table.16'))
      }
    }
  }

  function notifyWidths(): void {
    props.onColumnWidthsChange?.(snapshotWidths())
  }

  function widthCss(leaf: LeafColumn<T>): string | undefined {
    const explicit = widths.get(leaf.key)
    if (explicit !== undefined) return `${explicit}px`
    return leaf.column.width
  }

  function currentWidthPx(key: string): number {
    const explicit = widths.get(key)
    if (explicit !== undefined) return explicit
    const measured = readRectWidth(headerCells.get(key))
    if (measured !== undefined) return measured
    const leaf = allLeavesByKey.get(key)
    const parsed = parseCssPixels(leaf?.column.width)
    if (parsed !== undefined) return parsed
    return 120
  }

  function updateResizerValue(key: string): void {
    const resizer = resizers.get(key)
    if (resizer === undefined) return
    resizer.setAttribute('aria-valuenow', String(Math.round(currentWidthPx(key))))
  }

  function applyColumnWidth(key: string, width: number): void {
    widths.set(key, width)
    const col = colElements.get(key)
    col?.style.setProperty('--bio-table-col-width', `${Math.round(width * 100) / 100}px`)
    updateResizerValue(key)
  }

  function syncColumnVar(key: string): void {
    const leaf = allLeavesByKey.get(key)
    const col = colElements.get(key)
    if (col === undefined) return
    const css = leaf === undefined ? undefined : widthCss(leaf)
    if (css === undefined || css === '') col.style.removeProperty('--bio-table-col-width')
    else col.style.setProperty('--bio-table-col-width', css)
    updateResizerValue(key)
  }

  /**
   * 拖拽/菜单调宽前把所有可见列冻结成当前像素宽度。
   *
   * 不冻结的话，百分比列与被拖的 px 列混排时，浏览器会在总宽超出容器时把
   * 其余列压成 0（Chromium 的 fixed layout 行为）；冻结后总宽 = 各列之和，
   * 超出容器就让滚动容器横向滚动。
   */
  function ensurePixelBaseline(): void {
    // 先量完所有列再写：逐列"量一列写一列"会改变 fixed layout 的剩余宽度，
    // 后续列量到的是被上一列挤过之后的宽度，基线会整体漂移。
    const measuredWidths: Array<{ leaf: LeafColumn<T>; width: number }> = []
    for (const leaf of leaves) {
      const measured = readRectWidth(headerCells.get(leaf.key))
      // 无布局环境（单测替身）没法量：保留已有显式宽度，再退回 column.width。
      const width = measured ?? widths.get(leaf.key) ?? parseCssPixels(leaf.column.width)
      if (width !== undefined) measuredWidths.push({ leaf, width })
    }
    for (const entry of measuredWidths) {
      const rounded = Math.round(entry.width)
      widths.set(entry.leaf.key, rounded)
      colElements.get(entry.leaf.key)?.style.setProperty('--bio-table-col-width', `${rounded}px`)
      updateResizerValue(entry.leaf.key)
    }
  }

  /** 双击自适应：把该列宽度调到能放下可见内容的宽度（夹进 min/max）。 */
  function autoFitColumn(key: string): void {
    const leaf = allLeavesByKey.get(key)
    if (leaf === undefined) return
    ensurePixelBaseline()
    const min = columnMinWidth(leaf.column)
    const max = columnMaxWidth(leaf.column)
    let measured = 0
    if (hasLayout()) {
      const col = colElements.get(key)
      col?.style.setProperty('--bio-table-col-width', '0px')
      // 读一次 offsetWidth 强制重排：列宽 0 时 scrollWidth 才是内容宽度。
      void table.offsetWidth
      measured = Math.max(measured, scrollWidthOf(headerCells.get(key)))
      for (const cell of columnCells.get(key) ?? []) {
        measured = Math.max(measured, scrollWidthOf(cell))
      }
    } else {
      // 无布局环境（Node 替身）：按文本长度估算，行为可预测。
      let units = Math.max(2, displayUnits(String(leaf.column.label)) + 2)
      const limit = Math.min(entries.length, 200)
      for (let index = 0; index < limit; index += 1) {
        const original = entries[index]
        const row = original === undefined ? undefined : rowAt(original)
        if (row !== undefined) units = Math.max(units, displayUnits(cellText(leaf.column, row)) + 2)
      }
      measured = units * 7 + 16
    }
    const width = clampColumnWidth(Math.ceil(measured + 2), min, max)
    applyColumnWidth(key, width)
    persistLayout()
    notifyWidths()
  }

  function adjustColumnWidth(key: string, delta: number): void {
    const leaf = allLeavesByKey.get(key)
    if (leaf === undefined) return
    ensurePixelBaseline()
    const width = clampColumnWidth(
      currentWidthPx(key) + delta,
      columnMinWidth(leaf.column),
      columnMaxWidth(leaf.column),
    )
    applyColumnWidth(key, Math.round(width))
    persistLayout()
    notifyWidths()
  }

  function resetColumnWidth(key: string): void {
    if (!widths.has(key)) return
    widths.delete(key)
    syncColumnVar(key)
    persistLayout()
    notifyWidths()
  }

  function setHiddenInternal(next: readonly string[], focusKey: string | null): void {
    const normalized = normalizeHiddenColumns(next, columns)
    if (hiddenControlled) {
      props.onHiddenColumnsChange?.([...normalized])
      persistLayout()
      return
    }
    hidden = new Set(normalized)
    persistLayout()
    props.onHiddenColumnsChange?.([...normalized])
    pendingHeaderFocusKey = focusKey
    render()
  }

  function toggleColumnVisibility(target: string, anchor: string): void {
    if (allLeavesByKey.get(target)?.column.hideable === false) return
    if (hidden.has(target)) {
      setHiddenInternal([...hidden].filter((key) => key !== target), anchor)
      return
    }
    if (leaves.length <= 1) return
    setHiddenInternal([...hidden, target], anchor)
  }

  /* ── 列菜单 ─────────────────────────────────────────────── */

  function destroyMenus(): void {
    const open = menus
    menus = []
    for (const menu of open) {
      try {
        menu.destroy()
      } catch {
        // 句柄已释放/宿主差异：不能挡住重绘。
      }
    }
  }

  function menuItemsFor(key: string): MenuItem[] {
    const leaf = allLeavesByKey.get(key)
    if (leaf === undefined) return []
    const items: MenuItem[] = [
      { type: 'header', label: t('bio-ui.table.7', { p0: leaf.column.label }) },
    ]
    if (resizableColumns) {
      items.push(
        {
          id: 'wider',
          label: t('bio-ui.table.8'),
          shortcut: '+',
          onSelect: () => adjustColumnWidth(key, 16),
        },
        {
          id: 'narrower',
          label: t('bio-ui.table.9'),
          shortcut: '−',
          onSelect: () => adjustColumnWidth(key, -16),
        },
        {
          id: 'fit',
          label: t('bio-ui.table.10'),
          onSelect: () => autoFitColumn(key),
        },
        {
          id: 'reset-width',
          label: t('bio-ui.table.11'),
          onSelect: () => resetColumnWidth(key),
        },
      )
    }
    items.push({ type: 'separator', label: '' }, { type: 'header', label: t('bio-ui.table.12') })
    for (const candidate of allLeaves) {
      const isVisible = !hidden.has(candidate.key)
      items.push({
        id: `show:${candidate.key}`,
        label: candidate.column.label,
        type: 'checkbox',
        checked: isVisible,
        disabled:
          candidate.column.hideable === false || (isVisible && leaves.length <= 1),
        onSelect: () => toggleColumnVisibility(candidate.key, key),
      })
    }
    return items
  }

  function openColumnMenu(key: string, anchor: HTMLElement): void {
    destroyMenus()
    const leaf = allLeavesByKey.get(key)
    if (leaf === undefined) return
    anchor.setAttribute('aria-expanded', 'true')
    const menu = createMenu({
      doc,
      anchor,
      placement: 'bottom-end',
      ariaLabel: t('bio-ui.table.14', { p0: leaf.column.label }),
      items: menuItemsFor(key),
      onClose: () => anchor.setAttribute('aria-expanded', 'false'),
    })
    menus.push(menu)
    menu.open()
  }

  /* ── 列宽拖拽 ───────────────────────────────────────────── */

  function onDragMove(event: Event): void {
    if (dragState === null) return
    const pointer = event as unknown as PointerLike
    if (pointer.clientX === undefined) return
    pointer.preventDefault?.()
    const column = allLeavesByKey.get(dragState.key)?.column
    if (column === undefined) return
    const delta = (finiteNumber(pointer.clientX) ?? 0) - dragState.startX
    const width = clampColumnWidth(
      dragState.startWidth + delta,
      columnMinWidth(column),
      columnMaxWidth(column),
    )
    dragState.currentWidth = width
    applyColumnWidth(dragState.key, width)
  }

  function stopDrag(): void {
    doc.removeEventListener('pointermove', onDragMove as EventListener)
    doc.removeEventListener('pointerup', onDragEnd as EventListener)
    doc.removeEventListener('pointercancel', onDragEnd as EventListener)
    const active = dragState
    dragState = null
    element.classList.remove('bio-ui-table--resizing')
    if (active === null) return
    resizers.get(active.key)?.classList.remove('bio-ui-table-resizer--active')
    const width = widths.get(active.key)
    if (width !== undefined) applyColumnWidth(active.key, Math.round(width))
    persistLayout()
    notifyWidths()
  }

  function onDragEnd(): void {
    stopDrag()
  }

  function beginDrag(event: PointerLike, key: string): void {
    const column = allLeavesByKey.get(key)?.column
    if (column === undefined) return
    if (event.button !== undefined && event.button !== 0) return
    event.preventDefault?.()
    event.stopPropagation?.()
    stopDrag()
    ensurePixelBaseline()
    const startWidth = currentWidthPx(key)
    dragState = {
      key,
      startX: finiteNumber(event.clientX) ?? 0,
      startWidth,
      currentWidth: startWidth,
    }
    element.classList.add('bio-ui-table--resizing')
    resizers.get(key)?.classList.add('bio-ui-table-resizer--active')
    doc.addEventListener('pointermove', onDragMove as EventListener)
    doc.addEventListener('pointerup', onDragEnd as EventListener)
    doc.addEventListener('pointercancel', onDragEnd as EventListener)
  }

  function handleResizerKey(event: Event, key: string): void {
    const keyboard = event as KeyboardEvent
    const step = keyboard.shiftKey === true ? 32 : 8
    switch (keyboard.key) {
      case 'ArrowLeft':
        keyboard.preventDefault?.()
        adjustColumnWidth(key, -step)
        return
      case 'ArrowRight':
        keyboard.preventDefault?.()
        adjustColumnWidth(key, step)
        return
      case 'Home':
        keyboard.preventDefault?.()
        resetColumnWidth(key)
        return
      default:
        return
    }
  }

  /* ── 数据/排序 ──────────────────────────────────────────── */

  /**
   * 排序后的**原始下标**列表。
   *
   * `rowKey(row, index)` / `rowLabel` / `onRowActivate` 的 index 必须是数据
   * 原始位置：调用方常拿 index 拼 key（`rowKey: (_, i) => 'r' + i`），若传
   * 排序后的下标，排序一次 key 就和行数据错位——选中、焦点、勾选框全部对
   * 不上。排序只改变展示顺序，不改变"这一行是第几条数据"。
   *
   * 惰性行源下这里只排下标，不物化行对象；比较时按需 `rowAt`（仅排序时）。
   * 排序 key 指向隐藏列也照常生效（用户看不到按钮时仍保留上次排序）。
   */
  const sortedEntries = (): number[] => {
    const list = Array.from({ length: totalRows() }, (_value, index) => index)
    const currentSort = sort
    if (currentSort === null) return list
    const leaf = allLeavesByKey.get(currentSort.key)
    const column = leaf?.column
    if (column === undefined) return list
    const read = column.sortValue ?? column.value
    if (read === undefined) return list
    const direction = currentSort.direction === 'desc' ? -1 : 1
    return list.sort((leftIndex, rightIndex) => {
      const leftRow = rowAt(leftIndex)
      const rightRow = rowAt(rightIndex)
      if (leftRow === undefined || rightRow === undefined) return leftIndex - rightIndex
      const a = comparable(read(leftRow))
      const b = comparable(read(rightRow))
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

  const columnCount = (): number =>
    Math.max(1, leaves.length + (selectionMode === 'multiple' ? 1 : 0))

  /** 网格实际列数：列布局开启时多一个填充列。 */
  const gridColumnCount = (): number => columnCount() + (resizableColumns ? 1 : 0)

  /* ── 滚动/焦点 ──────────────────────────────────────────── */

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

  function focusHeaderMenu(key: string | null): void {
    const direct = key === null ? undefined : menuButtons.get(key)
    if (direct !== undefined) {
      direct.focus()
      return
    }
    for (const leaf of leaves) {
      const button = menuButtons.get(leaf.key)
      if (button !== undefined) {
        button.focus()
        return
      }
    }
    table.focus()
  }

  /* ── 渲染：状态行 / 表头 / 列组 / 行 ────────────────────── */

  const buildStateRow = (count: number): HTMLTableRowElement => {
    const tr = makeElement(doc, 'tr', 'bio-ui-table-state-row')
    const td = makeElement(doc, 'td', 'bio-ui-table-state-cell')
    td.setAttribute('colspan', String(Math.max(1, count)))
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

  function buildColgroup(): HTMLTableColElement {
    const group = makeElement(doc, 'colgroup')
    colElements = new Map()
    if (selectionMode === 'multiple') {
      const selectCol = makeElement(doc, 'col')
      selectCol.style.setProperty('--bio-table-col-width', '1%')
      group.append(selectCol)
    }
    for (const leaf of leaves) {
      const col = makeElement(doc, 'col')
      col.dataset['columnKey'] = leaf.key
      const css = widthCss(leaf)
      if (css !== undefined && css !== '') col.style.setProperty('--bio-table-col-width', css)
      colElements.set(leaf.key, col)
      group.append(col)
    }
    // 填充列放在最后：吸收容器剩余宽度，让显式列宽保持精确像素值。
    const filler = makeElement(doc, 'col')
    filler.dataset['filler'] = 'true'
    group.append(filler)
    return group
  }

  function buildHead(): HTMLTableSectionElement {
    const thead = makeElement(doc, 'thead')
    sortButtons = new Map()
    menuButtons = new Map()
    resizers = new Map()
    headerCells = new Map()
    for (let rowIndex = 0; rowIndex < headerRows.length; rowIndex += 1) {
      const rowCells = headerRows[rowIndex] ?? []
      const tr = makeElement(doc, 'tr')
      if (rowIndex === 0 && selectionMode === 'multiple') {
        const th = makeElement(doc, 'th', 'bio-ui-table-select')
        th.setAttribute('scope', 'col')
        if (headerRows.length > 1) th.setAttribute('rowspan', String(headerRows.length))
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
      for (const cell of rowCells) {
        const th = makeElement(doc, 'th')
        th.dataset['columnKey'] = cell.column.key
        if (cell.isLeaf) {
          th.setAttribute('scope', 'col')
        } else {
          th.setAttribute('scope', 'colgroup')
          th.classList.add('bio-ui-table-group-head')
        }
        const align = alignClass(cell.column)
        if (align !== '') th.classList.add(align)
        if (cell.column.className !== undefined) addExtraClasses(th, cell.column.className)
        if (cell.colspan > 1) th.setAttribute('colspan', String(cell.colspan))
        if (cell.rowspan > 1) th.setAttribute('rowspan', String(cell.rowspan))
        if (cell.column.title !== undefined) th.title = cell.column.title
        if (!resizableColumns && cell.column.width !== undefined) {
          th.style.setProperty('--bio-table-col-width', cell.column.width)
        }

        if (!cell.isLeaf) {
          th.textContent = cell.column.label
          tr.append(th)
          continue
        }

        const currentSort = sort
        const sorted = currentSort !== null && currentSort.key === cell.column.key
        const sortDirection = currentSort === null ? 'asc' : currentSort.direction
        th.setAttribute(
          'aria-sort',
          sorted ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none',
        )
        headerCells.set(cell.column.key, th)

        const sortable = cell.column.sortable !== false
        if (!resizableColumns && !columnMenu && !sortable) {
          th.textContent = cell.column.label
        } else {
          const head = makeElement(doc, 'div', 'bio-ui-table-head')
          if (sortable) {
            const button = makeElement(doc, 'button', 'bio-ui-table-sort')
            button.type = 'button'
            button.dataset['columnKey'] = cell.column.key
            button.dataset['headerAction'] = 'sort'
            const label = makeElement(doc, 'span')
            label.textContent = cell.column.label
            const icon = makeElement(
              doc,
              'span',
              'bio-ui-table-sort-icon',
              sorted ? (sortDirection === 'asc' ? '▲' : '▼') : '↕',
            )
            icon.setAttribute('aria-hidden', 'true')
            icon.hidden = !sorted
            button.append(label, icon)
            button.addEventListener('click', () => toggleSort(cell.column))
            button.addEventListener('focus', () => {
              focusedSortKey = cell.column.key
            })
            sortButtons.set(cell.column.key, button)
            head.append(button)
          } else {
            const label = makeElement(doc, 'span', 'bio-ui-table-head-label', cell.column.label)
            head.append(label)
          }
          if (columnMenu) {
            const menuButton = makeElement(doc, 'button', 'bio-ui-table-column-menu-button')
            menuButton.type = 'button'
            menuButton.dataset['columnKey'] = cell.column.key
            menuButton.dataset['headerAction'] = 'menu'
            menuButton.setAttribute('aria-label', t('bio-ui.table.13', { p0: cell.column.label }))
            menuButton.setAttribute('aria-haspopup', 'menu')
            menuButton.setAttribute('aria-expanded', 'false')
            menuButton.addEventListener('click', () => openColumnMenu(cell.column.key, menuButton))
            menuButton.addEventListener('focus', () => {
              focusedHeaderKey = cell.column.key
            })
            menuButtons.set(cell.column.key, menuButton)
            head.append(menuButton)
          }
          th.append(head)
        }

        if (resizableColumns && cell.column.resizable !== false) {
          const resizer = makeElement(doc, 'span', 'bio-ui-table-resizer')
          resizer.setAttribute('role', 'separator')
          resizer.setAttribute('aria-orientation', 'vertical')
          resizer.setAttribute('aria-label', t('bio-ui.table.15', { p0: cell.column.label }))
          resizer.setAttribute('aria-valuemin', String(columnMinWidth(cell.column)))
          resizer.setAttribute('aria-valuemax', String(columnMaxWidth(cell.column)))
          resizer.setAttribute('aria-valuenow', String(Math.round(currentWidthPx(cell.column.key))))
          resizer.tabIndex = -1
          resizer.addEventListener('pointerdown', (event) => {
            const pointer = event as unknown as PointerEvent
            if (
              typeof resizer.setPointerCapture === 'function' &&
              typeof pointer.pointerId === 'number'
            ) {
              try {
                resizer.setPointerCapture(pointer.pointerId)
              } catch {
                // 替身/旧宿主没有指针捕获：仍靠 document 的 move/up 兜底。
              }
            }
            beginDrag(pointer, cell.column.key)
          })
          resizer.addEventListener('dblclick', (event) => {
            const mouse = event as unknown as {
              preventDefault?: () => void
              stopPropagation?: () => void
            }
            mouse.preventDefault?.()
            mouse.stopPropagation?.()
            autoFitColumn(cell.column.key)
          })
          resizer.addEventListener('keydown', (event) => handleResizerKey(event, cell.column.key))
          resizers.set(cell.column.key, resizer)
          th.append(resizer)
        }
        tr.append(th)
      }
      if (rowIndex === 0 && resizableColumns) {
        // 填充列表头：aria-hidden，不参与排序/菜单/读屏列数。
        const filler = makeElement(doc, 'th', 'bio-ui-table-filler')
        filler.setAttribute('aria-hidden', 'true')
        if (headerRows.length > 1) filler.setAttribute('rowspan', String(headerRows.length))
        tr.append(filler)
      }
      thead.append(tr)
    }
    return thead
  }

  function buildSpacer(count: number): HTMLTableRowElement {
    const tr = makeElement(doc, 'tr', 'bio-ui-table-spacer')
    tr.setAttribute('aria-hidden', 'true')
    const td = makeElement(doc, 'td')
    td.setAttribute('colspan', String(gridColumnCount()))
    // 占位行只负责撑出滚动条：高度 = 行数 × 固定行高。
    td.style.setProperty('height', `${Math.max(0, count) * rowHeight}px`)
    tr.append(td)
    return tr
  }

  function buildRow(
    originalIndex: number,
    sortedIndex: number,
    hasTabStop: boolean,
  ): HTMLTableRowElement | null {
    const row = rowAt(originalIndex)
    if (row === undefined) return null
    const key = keyOf(originalIndex)
    const tr = makeElement(doc, 'tr')
    tr.dataset['rowKey'] = key
    // roving tabindex：始终有一行是表格的 Tab 停靠点。初始 `focusedKey`
    // 为 null 时若全部 -1，整张表无法用 Tab 进入（P319 审计 A1）。
    tr.tabIndex = focusedKey === key || (!hasTabStop && sortedIndex === 0) ? 0 : -1
    if (virtualize) {
      // 虚拟窗口只挂可见行；aria-rowindex 让读屏知道"第几行"。
      tr.setAttribute('aria-rowindex', String(sortedIndex + 1 + headerRows.length))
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
    for (const leaf of leaves) {
      const column = leaf.column
      const td = makeElement(doc, 'td')
      const align = alignClass(column)
      if (align !== '') td.classList.add(align)
      if (column.className !== undefined) addExtraClasses(td, column.className)
      const read = column.value
      const raw = read === undefined ? undefined : read(row)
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
      let cells = columnCells.get(leaf.key)
      if (cells === undefined) {
        cells = []
        columnCells.set(leaf.key, cells)
      }
      cells.push(td)
      tr.append(td)
    }
    if (resizableColumns) {
      const filler = makeElement(doc, 'td', 'bio-ui-table-filler')
      filler.setAttribute('aria-hidden', 'true')
      tr.append(filler)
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
        toggleSelection(keyOf(index))
        return
      case 'Enter':
        event.preventDefault()
        onRowActivate?.(row, index)
        return
      default:
        return
    }
  }

  function renderBody(): void {
    // 滚动/选中触发的局部重绘也会换掉当前聚焦的行元素；浏览器会把焦点
    // 丢回 body。先记下"焦点原本在哪一行"，重画后还给它（滚动窗口里该行
    // 不可见时就不抢焦点）。
    const focusBefore = doc.activeElement
    const focusedRowBefore =
      focusBefore !== null &&
      isWithin(tbody, focusBefore) &&
      typeof (focusBefore as HTMLElement).dataset?.rowKey === 'string'
        ? ((focusBefore as HTMLElement).dataset['rowKey'] ?? null)
        : null
    // 清空 tbody 会让滚动高度瞬间归零，浏览器可能把 scrollTop 夹回 0；
    // 重建占位行后必须把用户/键盘刚设的位置还原（P324 真机验收发现）。
    const preservedTop = scroll.scrollTop
    clearChildren(tbody)
    rowElements = new Map()
    columnCells = new Map()
    const current = effectiveState()
    if (current !== 'ready') {
      rangeStart = 0
      rangeEnd = 0
      tbody.append(buildStateRow(gridColumnCount()))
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
    if (focusedRowBefore !== null) {
      rowElements.get(focusedRowBefore)?.focus()
    }
  }

  function render(): void {
    destroyMenus()
    computeLayout()
    // 多级表头的 rowspan 与 sticky 叠加会互相遮挡：只有单级表头保持粘性。
    if (stickyHeader && headerRows.length === 1) element.classList.add('bio-ui-table--sticky')
    else element.classList.remove('bio-ui-table--sticky')

    // 重绘前记下滚动与焦点：更新/排序后表格内容变了，但用户的位置不该被
    // 重置到顶部，焦点也不该掉到 body（P319 审计 A1）。
    const activeBefore = doc.activeElement
    const rowWasFocused =
      activeBefore !== null &&
      isWithin(element, activeBefore) &&
      typeof (activeBefore as HTMLElement).dataset?.rowKey === 'string'
    const sortWasFocused =
      focusedSortKey !== null && activeBefore !== null && isWithin(element, activeBefore)
    const menuWasFocused =
      activeBefore !== null &&
      isWithin(element, activeBefore) &&
      (activeBefore as HTMLElement).dataset?.headerAction === 'menu'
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
    columnCells = new Map()
    if (caption !== undefined && caption !== '') {
      const captionElement = makeElement(doc, 'caption')
      captionElement.textContent = caption
      table.append(captionElement)
    }
    if (resizableColumns) table.append(buildColgroup())
    table.append(buildHead())
    tbody = makeElement(doc, 'tbody')
    table.append(tbody)
    table.setAttribute('aria-busy', effectiveState() === 'loading' ? 'true' : 'false')
    if (virtualize) table.setAttribute('aria-rowcount', String(entries.length + headerRows.length))
    renderBody()

    scroll.scrollTop = scrollTop
    scroll.scrollLeft = scrollLeft
    if (sortWasFocused && focusedSortKey !== null) {
      sortButtons.get(focusedSortKey)?.focus()
    } else if (menuWasFocused && focusedHeaderKey !== null) {
      menuButtons.get(focusedHeaderKey)?.focus()
    } else if (rowWasFocused && focusedKey !== null) {
      // 行可能已不在新数据里；focusKey 找不到就不抢焦点。
      focusKey(focusedKey)
    }
    if (pendingHeaderFocusKey !== null) {
      const target = pendingHeaderFocusKey
      pendingHeaderFocusKey = null
      focusHeaderMenu(menuButtons.has(target) ? target : null)
    }
    // 重绘后表头宽度可能已由真实布局决定：同步分隔线的当前值。
    for (const leaf of leaves) updateResizerValue(leaf.key)
  }

  const handleScroll = (): void => {
    if (virtualize) renderBody()
  }
  if (virtualize) scroll.addEventListener('scroll', handleScroll)

  computeLayout()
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
    get hiddenColumns(): readonly string[] {
      return allLeaves.filter((leaf) => hidden.has(leaf.key)).map((leaf) => leaf.key)
    },
    get columnWidths(): Readonly<Record<string, number>> {
      return snapshotWidths()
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
      if (patch.columnWidths !== undefined) {
        widths.clear()
        for (const [key, value] of Object.entries(patch.columnWidths)) {
          if (Number.isFinite(value) && value > 0) widths.set(key, value)
        }
      }
      if (patch.hiddenColumns !== undefined) {
        hiddenControlled = true
        hidden = new Set(patch.hiddenColumns)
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
    setHiddenColumns(keys: readonly string[]): void {
      setHiddenInternal(keys, null)
    },
    setColumnWidth(key: string, width: number | null): void {
      if (width === null) {
        resetColumnWidth(key)
        return
      }
      const leaf = allLeavesByKey.get(key)
      if (leaf === undefined) return
      applyColumnWidth(key, Math.round(clampColumnWidth(width, columnMinWidth(leaf.column), columnMaxWidth(leaf.column))))
      persistLayout()
      notifyWidths()
    },
    resetColumnLayout(): void {
      widths.clear()
      if (!hiddenControlled) hidden.clear()
      render()
      persistLayout()
      notifyWidths()
      if (!hiddenControlled) props.onHiddenColumnsChange?.([])
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      destroyMenus()
      stopDrag()
      if (virtualize) scroll.removeEventListener('scroll', handleScroll)
      rowElements = new Map()
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
