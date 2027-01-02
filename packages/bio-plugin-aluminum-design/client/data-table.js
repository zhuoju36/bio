/**
 * 结果对话框的表格适配层（P333）。
 *
 * 有 `api.ui.Table` 时走**共享 Table 组件**（粘性表头/虚拟窗口/列宽持久化
 * 与平台其它表一致，P333 的表头遮挡修复也由它生效）；旧宿主退回本文件的
 * 原生 `<table>`——只是少了虚拟化/列布局，数据与行点击行为保持一致。
 *
 * 行点击回调只用于「控制项」：点一行打开该构件的计算过程。共享 Table 的
 * `onRowClick` 不会触发内置选中（P319 契约），原生表也照同一口径实现。
 */

import { el } from './ui.js'

/** 宿主是否提供共享 Table（有它才走虚拟化；旧宿主回退原生表）。 */
export function canUseSharedTable(api) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  return ui !== null && typeof ui === 'object' && typeof ui.Table === 'function'
}

/**
 * @param {object} api 宿主 facade
 * @param {{
 *   columns: ReadonlyArray<{
 *     key: string, label: string,
 *     value: (row: any) => unknown,
 *     format?: (value: unknown, row: any) => string,
 *     sortValue?: (row: any) => number|string|null,
 *     sortable?: boolean,
 *     numeric?: boolean,
 *     width?: string,
 *     cellClassName?: (value: unknown, row: any, index: number) => string,
 *     cellTitle?: (value: unknown, row: any, index: number) => string,
 *   }>,
 *   rows: ReadonlyArray<any>,
 *   rowKey?: (row: any, index: number) => string,
 *   ariaLabel: string,
 *   tableId?: string,
 *   virtualize?: boolean,
 *   rowHeight?: number,
 *   fallbackViewportHeight?: number,
 *   onRowClick?: (row: any, index: number) => void,
 *   selectionMode?: 'none' | 'single' | 'multiple',
 *   onSelectionChange?: (keys: readonly string[]) => void,
 *   doc?: Document,
 * }} options
 * @returns {{element: HTMLElement, update: (rows: ReadonlyArray<any>) => void, destroy: () => void}}
 */
export function createDataTable(api, options) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (canUseSharedTable(api)) {
    const handle = ui.Table(
      {
        columns: options.columns.map((column) => ({
          key: column.key,
          label: column.label,
          value: column.value,
          ...(column.format === undefined ? {} : { format: column.format }),
          ...(column.sortValue === undefined ? {} : { sortValue: column.sortValue }),
          ...(column.sortable === undefined ? {} : { sortable: column.sortable }),
          ...(column.numeric === true ? { numeric: true } : {}),
          ...(column.width === undefined ? {} : { width: column.width }),
          ...(column.cellClassName === undefined ? {} : { cellClassName: column.cellClassName }),
          ...(column.cellTitle === undefined ? {} : { cellTitle: column.cellTitle }),
        })),
        rows: options.rows,
        ...(options.rowKey === undefined ? {} : { rowKey: options.rowKey }),
        ariaLabel: options.ariaLabel,
        ...(options.tableId === undefined ? {} : { tableId: options.tableId }),
        ...(options.virtualize === true
          ? {
              virtualize: true,
              rowHeight: options.rowHeight ?? 26,
              overscan: 6,
              fallbackViewportHeight: options.fallbackViewportHeight ?? 320,
            }
          : {}),
        ...(options.onRowClick === undefined
          ? {}
          : { onRowClick: options.onRowClick, onRowActivate: options.onRowClick }),
        ...(options.selectionMode === undefined ? {} : { selectionMode: options.selectionMode }),
        ...(options.onSelectionChange === undefined ? {} : { onSelectionChange: options.onSelectionChange }),
      },
      options.doc === undefined ? undefined : { doc: options.doc },
    )
    return {
      element: handle.element,
      update: (rows) => handle.update({ rows }),
      destroy: () => handle.destroy?.(),
    }
  }

  const doc = options.doc ?? document
  const table = el('table', { class: 'bio-aluminum-table' })
  const thead = el('thead', {}, [
    el(
      'tr',
      {},
      options.columns.map((column) => el('th', { class: column.numeric === true ? 'num' : '', text: column.label })),
    ),
  ])
  const tbody = el('tbody')
  table.append(thead, tbody)
  let currentRows = options.rows
  const renderBody = () => {
    tbody.replaceChildren()
    currentRows.forEach((row, index) => {
      const tr = el('tr')
      tr.append(
        ...options.columns.map((column) => {
          const value = column.value(row)
          const text =
            column.format === undefined ? (value === null || value === undefined ? '' : String(value)) : column.format(value, row)
          const classes = [
            column.numeric === true ? 'num' : '',
            column.cellClassName === undefined ? '' : column.cellClassName(value, row, index),
          ]
            .filter((name) => name !== '')
            .join(' ')
          const cell = el('td', { class: classes, text })
          if (column.cellTitle !== undefined) {
            const title = column.cellTitle(value, row, index)
            if (title !== '') cell.setAttribute('title', title)
          }
          return cell
        }),
      )
      if (options.onRowClick !== undefined) {
        tr.classList.add('is-clickable')
        tr.tabIndex = 0
        tr.addEventListener('click', () => options.onRowClick(row, index))
        tr.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          options.onRowClick(row, index)
        })
      }
      if (options.rowKey !== undefined) tr.dataset.rowKey = options.rowKey(row, index)
      tbody.append(tr)
    })
  }
  renderBody()
  return {
    element: table,
    update(rows) {
      currentRows = rows
      renderBody()
    },
    destroy() {
      table.remove()
    },
  }
}
