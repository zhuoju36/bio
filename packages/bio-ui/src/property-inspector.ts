/**
 * PropertyInspector（P319）——属性检查器：分组、行、只读/可编辑、单位、错误。
 *
 * ## 为什么是 `<table>`
 *
 * 属性面板读的是"这一页有哪些字段、每项值是多少"。语义 `<table>` 的表头与
 * 行列关系正好表达这个语义，读屏能按"属性 = 值"读出来；`<dl>` 一行一个
 * `FormRow` 表达不了"表"的列对齐，也丢掉了行归属。表头文案可由调用方覆盖
 * （业务翻译在插件里，不在 bio-ui）。分组渲染成独立 `<table>`，组标题是
 * `<caption>`——表格的标题语义，不是又一个视觉分区。
 *
 * ## 不持业务状态
 *
 * 可编辑行的控件只负责"把用户输入报上去"：
 *
 * ```ts
 * PropertyInspector({
 *   groups: [{ id: 'geometry', rows: [{ id: 'b', label: '宽度', value: 300, unit: 'mm',
 *     kind: 'number', onChange: (value, row) => save(row.id, value) }] }],
 * })
 * ```
 *
 * `error` 由调用方给（服务端校验结果），组件只负责 `aria-invalid` +
 * `role="alert"` 的呈现；`unit` 只做后缀显示，不做任何换算。
 *
 * ## 只读与可编辑混排
 *
 * 一页里常常大部分只读、少数可编辑。`kind` 缺省时按 `readonly` 推导：
 * `readonly`（或缺省）→ 文本；否则 `text`。`number` 的提交值是
 * `number | null`（空输入是 null，不是 0——把"没填"折成 0 会悄悄改数据）。
 */

import { t } from './i18n.ts'
import { createPatternRuntime } from './pattern-runtime.ts'
import type { PatternOptions } from './pattern-runtime.ts'
import {
  addExtraClasses,
  clearChildren,
  makeElement,
  nextId,
  setExtraClasses,
} from './pattern-runtime.ts'

/** 一行属性的编辑形态。 */
export type PropertyRowKind = 'readonly' | 'text' | 'number' | 'select' | 'checkbox'

/** `select` 行的选项。 */
export interface PropertySelectOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

/** 提交值：只读行不会产生；`number` 空输入是 `null`。 */
export type PropertyValue = string | number | boolean | null

/** 一行属性。 */
export interface PropertyRow {
  readonly id: string
  readonly label: string
  readonly value?: PropertyValue | undefined
  /** 只读行也显示单位（`mm` / `kN`）；组件不换算。 */
  readonly unit?: string
  /** 缺省：`readonly === true` → readonly，否则 text。 */
  readonly kind?: PropertyRowKind
  readonly readonly?: boolean
  readonly options?: readonly PropertySelectOption[]
  /** 错误文案（服务端/调用方校验结果）；非空时 `aria-invalid` + `role="alert"`。 */
  readonly error?: string
  readonly hint?: string
  readonly placeholder?: string
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly onChange?: (value: PropertyValue, row: PropertyRow) => void
}

/** 一组属性。 */
export interface PropertyGroup {
  readonly id: string
  readonly title?: string
  readonly description?: string
  readonly rows: readonly PropertyRow[]
}

/** {@link PropertyInspector} 的创建参数。 */
export interface PropertyInspectorProps {
  readonly groups: readonly PropertyGroup[]
  /** 根节点的无障碍名；缺省 `属性`。 */
  readonly ariaLabel?: string
  /** 表头第一列文案；缺省 `属性`。 */
  readonly fieldLabel?: string
  /** 表头第二列文案；缺省 `值`。 */
  readonly valueLabel?: string
  /** 追加到每张表上的类名（业务定位器，如 `bio-properties-table`）。 */
  readonly tableClassName?: string
  readonly className?: string
  /** 全局 onChange；行级 `onChange` 优先。 */
  readonly onChange?: (value: PropertyValue, row: PropertyRow) => void
}

/** {@link PropertyInspector.update} 的参数：只传入的字段生效。 */
export interface PropertyInspectorUpdate {
  readonly groups?: readonly PropertyGroup[] | undefined
  readonly ariaLabel?: string | undefined
  readonly fieldLabel?: string | undefined
  readonly valueLabel?: string | undefined
  readonly tableClassName?: string | undefined
  readonly className?: string | undefined
  readonly onChange?: ((value: PropertyValue, row: PropertyRow) => void) | null | undefined
}

/** PropertyInspector 句柄。 */
export interface PropertyInspectorHandle {
  readonly element: HTMLElement
  update(props: PropertyInspectorUpdate): void
  destroy(): void
}

/** PropertyInspector 样式（全部 `--bio-*` token）。 */
export const PROPERTY_INSPECTOR_STYLES = `
.bio-ui-inspector {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
}

.bio-ui-inspector-group {
  min-width: 0;
}

.bio-ui-inspector-group-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
}

.bio-ui-inspector-group-description {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-inspector-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.bio-ui-inspector-table caption {
  padding-bottom: var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  text-align: left;
}

.bio-ui-inspector-table thead th {
  padding: var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  text-align: left;
}

.bio-ui-inspector-table tbody th,
.bio-ui-inspector-table tbody td {
  padding: 2px var(--bio-space-2);
  border-bottom: 1px solid var(--bio-table-line);
  vertical-align: top;
  line-height: 1.6;
}

.bio-ui-inspector-table tbody th {
  width: 45%;
  color: var(--bio-muted);
  font-weight: 400;
  overflow-wrap: anywhere;
}

.bio-ui-inspector-table tbody td {
  color: var(--bio-text);
  overflow-wrap: anywhere;
}

.bio-ui-inspector-text {
  white-space: pre-wrap;
}

.bio-ui-inspector-unit {
  margin-left: var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-ui-inspector-input,
.bio-ui-inspector-select {
  box-sizing: border-box;
  width: 100%;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
}

.bio-ui-inspector-input:focus-visible,
.bio-ui-inspector-select:focus-visible {
  outline: none;
  border-color: var(--bio-focus-ring);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ui-inspector-checkbox {
  margin: 2px 0 0;
  accent-color: var(--bio-accent);
}

.bio-ui-inspector-row.is-invalid .bio-ui-inspector-input,
.bio-ui-inspector-row.is-invalid .bio-ui-inspector-select {
  border-color: var(--bio-error);
}

.bio-ui-inspector-hint {
  margin: 2px 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-ui-inspector-error {
  margin: 2px 0 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}
`

function kindOf(row: PropertyRow): PropertyRowKind {
  if (row.kind !== undefined) return row.kind
  return row.readonly === true ? 'readonly' : 'text'
}

function textOf(value: PropertyValue | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? '✓' : ''
  return String(value)
}

export function PropertyInspector(
  props: PropertyInspectorProps,
  options?: PatternOptions,
): PropertyInspectorHandle {
  const runtime = createPatternRuntime(
    options,
    'bio-ui.property-inspector',
    PROPERTY_INSPECTOR_STYLES,
  )
  const { doc } = runtime

  let groups = props.groups
  let ariaLabel = props.ariaLabel ?? t('bio-ui.inspector.1')
  let fieldLabel = props.fieldLabel ?? t('bio-ui.inspector.1')
  let valueLabel = props.valueLabel ?? t('bio-ui.inspector.2')
  let tableClassName = props.tableClassName ?? ''
  let className = props.className ?? ''
  let globalOnChange = props.onChange

  const element = makeElement(doc, 'div', 'bio-ui-inspector')
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', ariaLabel)
  addExtraClasses(element, className)

  const emit = (row: PropertyRow, value: PropertyValue): void => {
    if (row.onChange !== undefined) row.onChange(value, row)
    else globalOnChange?.(value, row)
  }

  const buildRow = (row: PropertyRow): HTMLTableRowElement => {
    const tr = makeElement(doc, 'tr', 'bio-ui-inspector-row')
    tr.dataset.rowId = row.id
    const kind = kindOf(row)
    const errorId = nextId('bio-ui-inspector-error')
    const hasError = row.error !== undefined && row.error !== ''

    const th = makeElement(doc, 'th')
    th.setAttribute('scope', 'row')
    th.textContent = row.label

    const td = makeElement(doc, 'td')

    const control = (): void => {
      if (kind === 'readonly') {
        const text = makeElement(doc, 'span', 'bio-ui-inspector-text', textOf(row.value))
        td.append(text)
        if (row.unit !== undefined && row.unit !== '') {
          td.append(makeElement(doc, 'span', 'bio-ui-inspector-unit', row.unit))
        }
        return
      }

      if (kind === 'checkbox') {
        const checkbox = makeElement(doc, 'input', 'bio-ui-inspector-checkbox')
        checkbox.type = 'checkbox'
        checkbox.checked = row.value === true
        checkbox.setAttribute('aria-label', row.label)
        if (hasError) checkbox.setAttribute('aria-invalid', 'true')
        if (row.error !== undefined && row.error !== '') {
          checkbox.setAttribute('aria-describedby', errorId)
        }
        checkbox.addEventListener('change', () => emit(row, checkbox.checked))
        td.append(checkbox)
        return
      }

      if (kind === 'select') {
        const select = makeElement(doc, 'select', 'bio-ui-inspector-select')
        select.setAttribute('aria-label', row.label)
        if (hasError) select.setAttribute('aria-invalid', 'true')
        if (row.error !== undefined && row.error !== '') {
          select.setAttribute('aria-describedby', errorId)
        }
        for (const option of row.options ?? []) {
          const optionElement = makeElement(doc, 'option')
          optionElement.value = option.value
          optionElement.textContent = option.label
          optionElement.disabled = option.disabled === true
          select.append(optionElement)
        }
        select.value = textOf(row.value)
        select.addEventListener('change', () => emit(row, select.value))
        td.append(select)
        return
      }

      const input = makeElement(doc, 'input', 'bio-ui-inspector-input')
      input.type = kind === 'number' ? 'number' : 'text'
      input.value = textOf(row.value)
      input.setAttribute('aria-label', row.label)
      if (hasError) input.setAttribute('aria-invalid', 'true')
      if (row.error !== undefined && row.error !== '') {
        input.setAttribute('aria-describedby', errorId)
      }
      if (row.placeholder !== undefined) input.placeholder = row.placeholder
      if (kind === 'number') {
        if (row.min !== undefined) input.min = String(row.min)
        if (row.max !== undefined) input.max = String(row.max)
        if (row.step !== undefined) input.step = String(row.step)
      }
      const commit = (): void => {
        if (kind !== 'number') {
          emit(row, input.value)
          return
        }
        const text = input.value.trim()
        if (text === '') {
          emit(row, null)
          return
        }
        const parsed = Number(text)
        emit(row, Number.isFinite(parsed) ? parsed : null)
      }
      input.addEventListener('change', commit)
      input.addEventListener('keydown', (event) => {
        if ((event as KeyboardEvent).key === 'Enter') {
          event.preventDefault()
          commit()
        }
      })
      td.append(input)
      if (row.unit !== undefined && row.unit !== '') {
        td.append(makeElement(doc, 'span', 'bio-ui-inspector-unit', row.unit))
      }
    }

    control()

    if (row.hint !== undefined && row.hint !== '') {
      td.append(makeElement(doc, 'p', 'bio-ui-inspector-hint', row.hint))
    }
    if (hasError && row.error !== undefined) {
      tr.classList.add('is-invalid')
      const error = makeElement(doc, 'p', 'bio-ui-inspector-error', row.error)
      error.id = errorId
      error.setAttribute('role', 'alert')
      td.append(error)
    }

    tr.append(th, td)
    return tr
  }

  const buildGroup = (group: PropertyGroup): HTMLElement => {
    const section = makeElement(doc, 'section', 'bio-ui-inspector-group')
    section.dataset.groupId = group.id
    if (group.title !== undefined && group.title !== '') {
      const title = makeElement(doc, 'h3', 'bio-ui-inspector-group-title', group.title)
      section.append(title)
    }
    if (group.description !== undefined && group.description !== '') {
      section.append(
        makeElement(doc, 'p', 'bio-ui-inspector-group-description', group.description),
      )
    }
    const table = makeElement(doc, 'table', 'bio-ui-inspector-table')
    if (tableClassName !== '') addExtraClasses(table, tableClassName)
    if (group.title !== undefined && group.title !== '') {
      table.append(makeElement(doc, 'caption', '', group.title))
    }
    const thead = makeElement(doc, 'thead')
    const headRow = makeElement(doc, 'tr')
    const headField = makeElement(doc, 'th')
    headField.setAttribute('scope', 'col')
    headField.textContent = fieldLabel
    const headValue = makeElement(doc, 'th')
    headValue.setAttribute('scope', 'col')
    headValue.textContent = valueLabel
    headRow.append(headField, headValue)
    thead.append(headRow)
    table.append(thead)
    const tbody = makeElement(doc, 'tbody')
    for (const row of group.rows) tbody.append(buildRow(row))
    table.append(tbody)
    section.append(table)
    return section
  }

  const render = (): void => {
    clearChildren(element)
    for (const group of groups) element.append(buildGroup(group))
  }

  render()

  let destroyed = false

  return {
    element,
    update(patch: PropertyInspectorUpdate): void {
      if (patch.groups !== undefined) groups = patch.groups
      if (patch.ariaLabel !== undefined) {
        ariaLabel = patch.ariaLabel
        element.setAttribute('aria-label', ariaLabel)
      }
      if (patch.fieldLabel !== undefined) fieldLabel = patch.fieldLabel
      if (patch.valueLabel !== undefined) valueLabel = patch.valueLabel
      if (patch.tableClassName !== undefined) tableClassName = patch.tableClassName
      if (patch.className !== undefined) {
        className = setExtraClasses(element, className, patch.className)
      }
      if (patch.onChange !== undefined) {
        globalOnChange = patch.onChange === null ? undefined : patch.onChange
      }
      render()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
