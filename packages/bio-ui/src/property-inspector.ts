/**
 * PropertyInspector（P319 / P330）——属性检查器：分组、行、只读/可编辑、单位、错误。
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
 * ## P330：可编辑提交 / 取消 / 脏值 / 行级校验
 *
 * 行级 `validate(value, row)` 是**同步**校验：返回非空字符串即拒绝这次提交。
 * 拒绝时组件**不调用** `onChange`——写文档的入口在调用方，不调用就是零写入。
 * 校验失败保留用户输入（`is-dirty`）并把错误显示在行内（`aria-invalid` +
 * `role="alert"`）；用户改对后再提交，或按 Esc / `handle.cancel(rowId)` 撤回
 * 到上一次提交值。
 *
 * - `number` 空输入是 `null`（不是 0）；非数字 / 越界（`min`/`max`）是行内错误，
 *   不提交；`min`/`max`/`step` 同时写到原生 `<input>` 属性上；
 * - `text` / `number` 在 `change`（失焦）/ Enter 提交，输入过程中只标脏；
 * - `select` / `checkbox` 在 `change` 时立即提交，校验失败会把控件回滚到上次提交值；
 * - `dirty` 是**组件内**状态：`onDirtyChange` 通知聚合脏值，`handle.isDirty(id)` /
 *   `handle.dirtyRowIds()` / `handle.commit(id)` / `handle.cancel(id)` 供宿主驱动
 *   "保存 / 取消"按钮；宿主自己也可以只靠行内交互。
 *
 * ## 分组行（跨列）与行内动作
 *
 * 荷载表是"样式 → 工况 → 条目"的三层结构：同一张表里用跨列分组行分隔样式，
 * 工况说明是跨列备注行。`PropertyGroup.subgroups` 让调用方在**一张表**里表达
 * 这两层，而不是拆成多张表。`PropertyRow.action` 给行尾一个稳定的动作按钮
 * （例如荷载行的「编辑」），业务定位器用 `action.id` 写 `data-action`。
 *
 * ## 焦点 / 滚动 / 草稿跨 `update()`
 *
 * `update()` 会重建行，但**不丢**正在编辑的用户输入：
 *
 *  1. 重建前记录获得焦点的行与控件、选区、以及本组件与祖先容器的 `scrollTop`；
 *  2. 重建后把草稿（未提交的输入）写回同一个行；
 *  3. 恢复滚动位置与焦点/选区。
 *
 * 因此宿主每次状态变化都调 `update()` 也不会"打字打到一半焦点飞走"。
 * 大表（荷载表）的滚动位置同理不在重绘时跳回顶部。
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

/** 行尾动作（例如荷载行的「编辑」）。 */
export interface PropertyRowAction {
  /** 按钮文案。 */
  readonly label: string
  readonly onActivate: () => void
  readonly title?: string
  readonly disabled?: boolean
  /** 写到按钮 `data-action` 上，供业务/自动化定位。 */
  readonly id?: string
  /** 追加到按钮上的类名（`bio-ui-*` 结构类会被过滤）。 */
  readonly className?: string
}

/**
 * 行级同步校验：返回非空字符串即拒绝这次提交。
 *
 * 组件只做语法/上下限（number）与调用方给的行内规则；**不调用** `onChange`
 * 就是零写入。服务端错误仍走 `row.error`。
 */
export type PropertyRowValidate = (value: PropertyValue, row: PropertyRow) => string | undefined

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
  /** 行级同步校验；返回非空字符串时不提交（零写入）。 */
  readonly validate?: PropertyRowValidate
  /** 行尾动作按钮；只读行也可以有（例如「编辑」）。 */
  readonly action?: PropertyRowAction
  /** 追加到原生控件上的类名（业务定位器，如 `assign-orientation-beta`）。 */
  readonly controlClassName?: string
  readonly onChange?: (value: PropertyValue, row: PropertyRow) => void
}

/** 一张表里的一层跨列分组（如荷载样式）。 */
export interface PropertySubgroup {
  readonly id: string
  readonly title: string
  readonly description?: string
  /** 跨列备注行（如"被工况 恒载、活载 引用"）。 */
  readonly note?: string
  readonly rows: readonly PropertyRow[]
  /** 写到分组行上的 `data-*`（业务定位器，如 `{ role: 'load-group' }`）。 */
  readonly dataset?: Readonly<Record<string, string>>
}

/** 一组属性。 */
export interface PropertyGroup {
  readonly id: string
  readonly title?: string
  readonly description?: string
  readonly rows?: readonly PropertyRow[]
  /** 跨列分组行；与 `rows` 可同时使用（先 rows 后 subgroups）。 */
  readonly subgroups?: readonly PropertySubgroup[]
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
  /** 聚合脏值变化（有任意一行未提交 = true）。 */
  readonly onDirtyChange?: (dirty: boolean) => void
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
  readonly onDirtyChange?: ((dirty: boolean) => void) | null | undefined
}

/** PropertyInspector 句柄。 */
export interface PropertyInspectorHandle {
  readonly element: HTMLElement
  update(props: PropertyInspectorUpdate): void
  destroy(): void
  /**
   * 提交一行（缺省全部可编辑行）。返回是否全部通过校验并已上报。
   *
   * 任一行校验失败时：该行保留草稿、显示错误、不调用 `onChange`；其它行各自
   * 独立提交（一行失败不吞掉另一行的合法提交）。
   */
  commit(rowId?: string): boolean
  /** 撤回一行（缺省全部）到上次提交值，并清掉行内校验错误。 */
  cancel(rowId?: string): void
  /** 是否有未提交的草稿（或给了 `rowId` 时该行是否脏）。 */
  isDirty(rowId?: string): boolean
  /** 当前脏行的 id（稳定顺序：按渲染顺序）。 */
  dirtyRowIds(): readonly string[]
  /** 把焦点放回某行的控件；行不存在返回 false。 */
  focusRow(rowId: string): boolean
  /** 本组件容器的 `scrollTop`（宿主测试/恢复用）。 */
  scrollTop(): number
}

/** {@link PropertyInspector} 的能力标记：旧宿主据此决定是否走可编辑/分组路径。 */
export interface PropertyInspectorCapabilities {
  /** 可编辑行（kind/onChange）。 */
  readonly editable: true
  /** 行级 `validate` + 零写入拒绝。 */
  readonly validate: true
  /** 脏值/提交/取消与 `onDirtyChange`。 */
  readonly dirty: true
  /** 跨列分组行（`PropertyGroup.subgroups`）。 */
  readonly subgroups: true
  /** 行尾动作按钮（`PropertyRow.action`）。 */
  readonly actions: true
  /** `update()` 跨重绘保留焦点/滚动/草稿。 */
  readonly preserveFocus: true
}

/** 能力单例（`PropertyInspector.capabilities` 指向它）。 */
export const PROPERTY_INSPECTOR_CAPABILITIES: PropertyInspectorCapabilities = Object.freeze({
  editable: true,
  validate: true,
  dirty: true,
  subgroups: true,
  actions: true,
  preserveFocus: true,
})

/** 带静态能力标记的 {@link PropertyInspector} 工厂类型。 */
export interface PropertyInspectorFactory {
  (props: PropertyInspectorProps, options?: PatternOptions): PropertyInspectorHandle
  readonly capabilities: PropertyInspectorCapabilities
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

/* 未提交的草稿：只在行标签上加一道强调，不改变控件本身的可读性。 */
.bio-ui-inspector-row.is-dirty th {
  color: var(--bio-accent-text);
}

.bio-ui-inspector-row.is-dirty th::after {
  content: "●";
  margin-left: var(--bio-space-1);
  color: var(--bio-accent-text);
  font-size: var(--bio-font-xs);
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

.bio-ui-inspector-subgroup th {
  padding-top: var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  font-weight: 600;
  text-align: left;
}

.bio-ui-inspector-subgroup-description {
  display: block;
  margin-top: 2px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-weight: 400;
  line-height: 1.5;
}

.bio-ui-inspector-note td {
  padding-top: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-align: left;
}

.bio-ui-inspector-action {
  height: var(--bio-control-sm);
  margin-left: var(--bio-space-2);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-sel);
  color: var(--bio-accent-text);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}

.bio-ui-inspector-action:hover:not(:disabled) {
  border-color: var(--bio-accent);
}

.bio-ui-inspector-action:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.bio-ui-inspector-action:focus-visible {
  outline: none;
  border-color: var(--bio-focus-ring);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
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

/** 一行在本次渲染中的控件引用（提交/取消/焦点恢复都靠它）。 */
interface RowBinding {
  readonly row: PropertyRow
  readonly tr: HTMLTableRowElement
  readonly control: HTMLInputElement | HTMLSelectElement | null
  readonly controlKind: 'input' | 'select' | 'checkbox' | 'readonly'
  readonly errorElement: HTMLElement
}

interface FocusSnapshot {
  readonly rowId: string
  readonly selectionStart: number | null
  readonly selectionEnd: number | null
}

interface ScrollSnapshot {
  readonly element: HTMLElement
  readonly top: number
  readonly left: number
}

/** 数字输入解析；与 NumberInput 同一套错误消息（空 = null）。 */
function parseNumberInput(
  text: string,
  row: PropertyRow,
): { value: number | null; error: string | undefined } {
  const trimmed = text.trim()
  if (trimmed === '') return { value: null, error: undefined }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { value: null, error: t('bio-ui.number.3') }
  if (row.min !== undefined && value < row.min) {
    return { value, error: t('bio-ui.number.4', { p0: String(row.min) }) }
  }
  if (row.max !== undefined && value > row.max) {
    return { value, error: t('bio-ui.number.5', { p0: String(row.max) }) }
  }
  return { value, error: undefined }
}

/**
 * 创建属性检查器。
 *
 * @param props 分组/行定义（受控：`value` 是"已提交值"，草稿在组件内）
 * @param options 文档替身（Node 测试用）
 */
function createPropertyInspector(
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
  let globalOnDirtyChange = props.onDirtyChange

  const element = makeElement(doc, 'div', 'bio-ui-inspector')
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', ariaLabel)
  addExtraClasses(element, className)

  /** rowId → 本次渲染的控件引用。 */
  let bindings = new Map<string, RowBinding>()
  /** rowId → 未提交的文本草稿（text/number）。 */
  const drafts = new Map<string, string>()
  /** rowId → 组件内校验错误（服务端错误走 row.error，两者分开）。 */
  const internalErrors = new Map<string, string>()
  /** rowId → 上次成功提交/渲染时的值（取消与脏判断的基线）。 */
  const committed = new Map<string, PropertyValue>()
  /** 上一次通知出去的聚合脏值。 */
  let lastDirty = false
  /** rowId → 上一次渲染看到的 props 值：用来区分"外部刷新"与"本地刚提交"。 */
  const lastProps = new Map<string, PropertyValue>()

  const emitDirty = (): void => {
    const dirty = drafts.size > 0
    if (dirty === lastDirty) return
    lastDirty = dirty
    globalOnDirtyChange?.(dirty)
  }

  const emit = (row: PropertyRow, value: PropertyValue): void => {
    if (row.onChange !== undefined) row.onChange(value, row)
    else globalOnChange?.(value, row)
  }

  const displayedError = (row: PropertyRow): string | undefined => {
    const internal = internalErrors.get(row.id)
    if (internal !== undefined && internal !== '') return internal
    return row.error !== undefined && row.error !== '' ? row.error : undefined
  }

  const syncRowState = (binding: RowBinding): void => {
    const { row, tr, control, errorElement } = binding
    const error = displayedError(row)
    const invalid = error !== undefined
    tr.classList.toggle('is-invalid', invalid)
    tr.classList.toggle('is-dirty', drafts.has(row.id))
    if (control !== null) {
      if (invalid) control.setAttribute('aria-invalid', 'true')
      else control.removeAttribute('aria-invalid')
      if (invalid) control.setAttribute('aria-describedby', errorElement.id)
      else control.removeAttribute('aria-describedby')
    }
    if (invalid) {
      errorElement.textContent = error ?? ''
      errorElement.hidden = false
    } else {
      errorElement.textContent = ''
      errorElement.hidden = true
    }
  }

  /** 把一行控件上的文本写回草稿（只对 text/number 有持久草稿）。 */
  const captureDraft = (binding: RowBinding, raw: string): void => {
    const { row, tr } = binding
    const baseline = committed.get(row.id)
    if (raw === textOf(baseline)) {
      drafts.delete(row.id)
      internalErrors.delete(row.id)
    } else {
      drafts.set(row.id, raw)
    }
    tr.classList.toggle('is-dirty', drafts.has(row.id))
    syncRowState(binding)
    emitDirty()
  }

  /** 提交失败时把文本输入留在草稿里（脏值 + 重绘不丢），供用户改对后再提交。 */
  const keepFailedDraft = (row: PropertyRow, raw: string | undefined): void => {
    if (raw === undefined) return
    if (raw === textOf(committed.get(row.id))) drafts.delete(row.id)
    else drafts.set(row.id, raw)
  }

  const commitBinding = (binding: RowBinding): boolean => {
    const { row, control, controlKind } = binding
    const kind = kindOf(row)
    if (kind === 'readonly') return true

    let value: PropertyValue
    /** 文本输入的原样草稿；select/checkbox 没有（它们是立即提交并回滚的）。 */
    let rawDraft: string | undefined
    if (controlKind === 'select') {
      const select = control as HTMLSelectElement | null
      value = select === null ? null : select.value
    } else if (controlKind === 'checkbox') {
      const checkbox = control as HTMLInputElement | null
      value = checkbox !== null && checkbox.checked
    } else {
      const input = control as HTMLInputElement | null
      // 控件里的当前值才是真实输入（浏览器自动填充/程序化赋值不一定触发 input）。
      const raw = input !== null ? input.value : drafts.get(row.id) ?? ''
      rawDraft = raw
      if (kind === 'number') {
        const parsed = parseNumberInput(raw, row)
        if (parsed.error !== undefined) {
          internalErrors.set(row.id, parsed.error)
          keepFailedDraft(row, raw)
          syncRowState(binding)
          emitDirty()
          return false
        }
        value = parsed.value
      } else {
        value = raw
      }
    }

    const validated = row.validate?.(value, row)
    if (validated !== undefined && validated !== '') {
      internalErrors.set(row.id, validated)
      // select/checkbox 是立即提交的控件：校验失败要回滚到上次提交值，
      // 否则界面会停在一个"看起来已经改了"的非法值上。
      if (binding.controlKind === 'select' && binding.control !== null) {
        ;(binding.control as HTMLSelectElement).value = textOf(committed.get(row.id))
      } else if (binding.controlKind === 'checkbox' && binding.control !== null) {
        ;(binding.control as HTMLInputElement).checked = committed.get(row.id) === true
      } else {
        keepFailedDraft(row, rawDraft)
      }
      syncRowState(binding)
      emitDirty()
      return false
    }

    // 浏览器在 number 输入里按 Enter 会再派发一次 change：同一次编辑不能
    // 变成两次提交（否则一条用户操作要按两次撤销）。值没变且没有草稿 → no-op。
    if (
      !drafts.has(row.id) &&
      !internalErrors.has(row.id) &&
      committed.has(row.id) &&
      committed.get(row.id) === value
    ) {
      syncRowState(binding)
      return true
    }

    internalErrors.delete(row.id)
    drafts.delete(row.id)
    committed.set(row.id, value)
    if (controlKind === 'input' && binding.control !== null) {
      binding.control.value = textOf(value)
    }
    syncRowState(binding)
    emitDirty()
    emit(row, value)
    return true
  }

  const cancelBinding = (binding: RowBinding): void => {
    internalErrors.delete(binding.row.id)
    drafts.delete(binding.row.id)
    if (binding.controlKind === 'input' && binding.control !== null) {
      binding.control.value = textOf(committed.get(binding.row.id))
    } else if (binding.controlKind === 'select' && binding.control !== null) {
      ;(binding.control as HTMLSelectElement).value = textOf(committed.get(binding.row.id))
    } else if (binding.controlKind === 'checkbox' && binding.control !== null) {
      ;(binding.control as HTMLInputElement).checked = committed.get(binding.row.id) === true
    }
    syncRowState(binding)
    emitDirty()
  }

  const buildAction = (row: PropertyRow): HTMLElement | undefined => {
    const action = row.action
    if (action === undefined) return undefined
    const button = makeElement(doc, 'button', 'bio-ui-inspector-action', action.label)
    button.type = 'button'
    if (action.id !== undefined && action.id !== '') button.dataset.action = action.id
    if (action.title !== undefined && action.title !== '') button.title = action.title
    button.disabled = action.disabled === true
    if (action.className !== undefined) addExtraClasses(button, action.className)
    button.addEventListener('click', () => {
      if (action.disabled === true) return
      action.onActivate()
    })
    return button
  }

  const buildRow = (row: PropertyRow): HTMLTableRowElement => {
    const tr = makeElement(doc, 'tr', 'bio-ui-inspector-row')
    tr.dataset.rowId = row.id
    const kind = kindOf(row)
    const errorId = nextId('bio-ui-inspector-error')
    let errorElement: HTMLElement | undefined

    const th = makeElement(doc, 'th')
    th.setAttribute('scope', 'row')
    th.textContent = row.label

    const td = makeElement(doc, 'td')
    let control: HTMLInputElement | HTMLSelectElement | null = null
    let controlKind: RowBinding['controlKind'] = 'readonly'
    /**
     * 本行的绑定。控件监听器在 `render()` 返回后才可能触发；用这个引用而不是
     * 闭包捕获 `bindings` 的某一版，重绘后旧闭包也不会写到一个已移除的节点。
     */
    let binding: RowBinding | null = null

    const currentBinding = (): RowBinding | null => binding

    const error = (): HTMLElement => {
      if (errorElement === undefined) {
        errorElement = makeElement(doc, 'p', 'bio-ui-inspector-error')
        errorElement.id = errorId
        errorElement.hidden = true
        errorElement.setAttribute('role', 'alert')
      }
      return errorElement
    }

    const appendAction = (): void => {
      const button = buildAction(row)
      if (button !== undefined) td.append(button)
    }

    if (kind === 'readonly') {
      const text = makeElement(doc, 'span', 'bio-ui-inspector-text', textOf(row.value))
      td.append(text)
      if (row.unit !== undefined && row.unit !== '') {
        td.append(makeElement(doc, 'span', 'bio-ui-inspector-unit', row.unit))
      }
      appendAction()
    } else if (kind === 'checkbox') {
      const checkbox = makeElement(doc, 'input', 'bio-ui-inspector-checkbox')
      checkbox.type = 'checkbox'
      checkbox.checked = row.value === true
      checkbox.setAttribute('aria-label', row.label)
      if (row.controlClassName !== undefined) addExtraClasses(checkbox, row.controlClassName)
      checkbox.addEventListener('change', () => {
        const active = currentBinding()
        if (active !== null) commitBinding(active)
      })
      td.append(checkbox)
      control = checkbox
      controlKind = 'checkbox'
      appendAction()
    } else if (kind === 'select') {
      const select = makeElement(doc, 'select', 'bio-ui-inspector-select')
      select.setAttribute('aria-label', row.label)
      if (row.controlClassName !== undefined) addExtraClasses(select, row.controlClassName)
      for (const option of row.options ?? []) {
        const optionElement = makeElement(doc, 'option')
        optionElement.value = option.value
        optionElement.textContent = option.label
        optionElement.disabled = option.disabled === true
        select.append(optionElement)
      }
      select.value = drafts.get(row.id) ?? textOf(committed.get(row.id) ?? row.value)
      select.addEventListener('change', () => {
        const active = currentBinding()
        if (active !== null) commitBinding(active)
      })
      td.append(select)
      control = select
      controlKind = 'select'
      appendAction()
    } else {
      const input = makeElement(doc, 'input', 'bio-ui-inspector-input')
      input.type = kind === 'number' ? 'number' : 'text'
      input.value = drafts.get(row.id) ?? textOf(committed.get(row.id) ?? row.value)
      input.setAttribute('aria-label', row.label)
      if (row.controlClassName !== undefined) addExtraClasses(input, row.controlClassName)
      if (row.placeholder !== undefined) input.placeholder = row.placeholder
      if (kind === 'number') {
        if (row.min !== undefined) input.min = String(row.min)
        if (row.max !== undefined) input.max = String(row.max)
        if (row.step !== undefined) input.step = String(row.step)
      }
      input.addEventListener('input', () => {
        const active = currentBinding()
        if (active !== null) captureDraft(active, input.value)
      })
      input.addEventListener('change', () => {
        const active = currentBinding()
        if (active !== null) commitBinding(active)
      })
      input.addEventListener('keydown', (event) => {
        const keyboard = event as KeyboardEvent
        const active = currentBinding()
        if (active === null) return
        if (keyboard.key === 'Enter') {
          event.preventDefault()
          commitBinding(active)
          return
        }
        if (keyboard.key === 'Escape') {
          event.preventDefault()
          cancelBinding(active)
        }
      })
      td.append(input)
      control = input
      controlKind = 'input'
      if (row.unit !== undefined && row.unit !== '') {
        td.append(makeElement(doc, 'span', 'bio-ui-inspector-unit', row.unit))
      }
      appendAction()
    }

    if (row.hint !== undefined && row.hint !== '') {
      td.append(makeElement(doc, 'p', 'bio-ui-inspector-hint', row.hint))
    }
    const errorNode = error()
    td.append(errorNode)

    tr.append(th, td)

    binding = { row, tr, control, controlKind, errorElement: errorNode }
    bindings.set(row.id, binding)
    return tr
  }

  const buildSubgroup = (tbody: HTMLElement, subgroup: PropertySubgroup): void => {
    const header = makeElement(doc, 'tr', 'bio-ui-inspector-subgroup')
    header.dataset.subgroupId = subgroup.id
    for (const [key, value] of Object.entries(subgroup.dataset ?? {})) {
      if (key === '' || value === '') continue
      header.dataset[key] = value
    }
    const th = makeElement(doc, 'th')
    th.setAttribute('scope', 'colgroup')
    th.setAttribute('colspan', '2')
    th.textContent = subgroup.title
    if (subgroup.description !== undefined && subgroup.description !== '') {
      th.append(
        makeElement(doc, 'span', 'bio-ui-inspector-subgroup-description', subgroup.description),
      )
    }
    header.append(th)
    tbody.append(header)
    if (subgroup.note !== undefined && subgroup.note !== '') {
      const note = makeElement(doc, 'tr', 'bio-ui-inspector-note')
      note.dataset.subgroupId = subgroup.id
      const cell = makeElement(doc, 'td')
      cell.setAttribute('colspan', '2')
      cell.textContent = subgroup.note
      note.append(cell)
      tbody.append(note)
    }
    for (const row of subgroup.rows) tbody.append(buildRow(row))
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
    for (const row of group.rows ?? []) tbody.append(buildRow(row))
    for (const subgroup of group.subgroups ?? []) buildSubgroup(tbody, subgroup)
    table.append(tbody)
    section.append(table)
    return section
  }

  const captureFocus = (): FocusSnapshot | undefined => {
    const active = doc.activeElement
    if (active === null || active === undefined || active.nodeType !== 1) return undefined
    let node: Node | null = active
    let rowId: string | undefined
    while (node !== null) {
      if (node === element) break
      const candidate = node as HTMLElement
      const candidateRow = candidate.dataset?.rowId
      if (rowId === undefined && candidateRow !== undefined && candidateRow !== '') {
        rowId = candidateRow
      }
      node = node.parentNode
    }
    if (node !== element || rowId === undefined) return undefined
    const start = Number((active as HTMLInputElement).selectionStart)
    const end = Number((active as HTMLInputElement).selectionEnd)
    return {
      rowId,
      selectionStart: Number.isFinite(start) ? start : null,
      selectionEnd: Number.isFinite(end) ? end : null,
    }
  }

  const captureScroll = (): ScrollSnapshot[] => {
    const snapshots: ScrollSnapshot[] = []
    let node: HTMLElement | null = element
    for (let depth = 0; node !== null && depth < 6; depth += 1) {
      if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
        snapshots.push({ element: node, top: node.scrollTop, left: node.scrollLeft })
      }
      const parent: Node | null = node.parentNode
      node =
        parent !== null && parent.nodeType === 1 ? (parent as HTMLElement) : null
    }
    return snapshots
  }

  const restoreScroll = (snapshots: readonly ScrollSnapshot[]): void => {
    for (const snapshot of snapshots) {
      snapshot.element.scrollTop = snapshot.top
      snapshot.element.scrollLeft = snapshot.left
    }
  }

  const restoreFocus = (snapshot: FocusSnapshot | undefined): void => {
    if (snapshot === undefined) return
    const binding = bindings.get(snapshot.rowId)
    if (binding === undefined || binding.control === null) return
    const control = binding.control
    if (typeof control.focus === 'function') {
      // 隐式还焦点不应该把用户滚走的视口拽回这一行：滚动位置是用户状态。
      try {
        control.focus({ preventScroll: true })
      } catch {
        control.focus()
      }
    }
    if (snapshot.selectionStart !== null && typeof (control as HTMLInputElement).setSelectionRange === 'function') {
      try {
        ;(control as HTMLInputElement).setSelectionRange(
          snapshot.selectionStart,
          snapshot.selectionEnd ?? snapshot.selectionStart,
        )
      } catch {
        // number 输入在部分浏览器不允许 setSelectionRange：焦点已恢复即可。
      }
    }
  }

  const collectRowIds = (): string[] => {
    const ids: string[] = []
    for (const group of groups) {
      for (const row of group.rows ?? []) ids.push(row.id)
      for (const subgroup of group.subgroups ?? []) {
        for (const row of subgroup.rows) ids.push(row.id)
      }
    }
    return ids
  }

  const render = (): void => {
    const focus = captureFocus()
    const scroll = captureScroll()
    bindings = new Map()
    clearChildren(element)
    // 换掉的行不再保留草稿（避免同名 id 复活一条过期输入）。
    const live = new Set(collectRowIds())
    for (const id of [...drafts.keys()]) if (!live.has(id)) drafts.delete(id)
    for (const id of [...internalErrors.keys()]) if (!live.has(id)) internalErrors.delete(id)
    for (const group of groups) element.append(buildGroup(group))
    // 提交基线：props 的 value 变化（服务端/外部刷新）才更新基线；本地刚提交、
    // 父级还没把新值送回来的那一帧不能被旧 props 覆盖，否则界面会"改完又跳回"。
    for (const [id, binding] of bindings) {
      if (drafts.has(id)) continue
      if (!lastProps.has(id) || lastProps.get(id) !== (binding.row.value ?? null)) {
        committed.set(id, binding.row.value ?? null)
      }
      lastProps.set(id, binding.row.value ?? null)
    }
    for (const id of [...lastProps.keys()]) if (!live.has(id)) lastProps.delete(id)
    for (const binding of bindings.values()) syncRowState(binding)
    restoreScroll(scroll)
    restoreFocus(focus)
    scheduleFocusRestore(focus)
    emitDirty()
  }

  /**
   * 面板挂载是"先画新树、再 replaceChildren"：`update()` 里 focus 到的新控件
   * 此刻还在游离容器里，浏览器不会让它获得焦点。等当前任务结束后再还一次
   * 焦点；只有焦点确实落回 body / 被移除的元素时才接管（不抢用户的其它点击）。
   */
  const scheduleFocusRestore = (snapshot: FocusSnapshot | undefined): void => {
    if (snapshot === undefined || typeof queueMicrotask !== 'function') return
    queueMicrotask(() => {
      if (destroyed) return
      const active = doc.activeElement
      const detached =
        active === null ||
        active === undefined ||
        active === doc.body ||
        (active as Node).parentNode === null
      if (!detached) return
      restoreFocus(snapshot)
    })
  }

  let destroyed = false

  render()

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
      if (patch.onDirtyChange !== undefined) {
        globalOnDirtyChange = patch.onDirtyChange === null ? undefined : patch.onDirtyChange
      }
      render()
    },
    commit(rowId?: string): boolean {
      if (rowId !== undefined) {
        const binding = bindings.get(rowId)
        if (binding === undefined) return false
        return commitBinding(binding)
      }
      let ok = true
      for (const binding of bindings.values()) {
        if (!commitBinding(binding)) ok = false
      }
      return ok
    },
    cancel(rowId?: string): void {
      if (rowId !== undefined) {
        const binding = bindings.get(rowId)
        if (binding !== undefined) cancelBinding(binding)
        return
      }
      for (const binding of bindings.values()) cancelBinding(binding)
    },
    isDirty(rowId?: string): boolean {
      if (rowId !== undefined) return drafts.has(rowId)
      return drafts.size > 0
    },
    dirtyRowIds(): readonly string[] {
      return collectRowIds().filter((id) => drafts.has(id))
    },
    focusRow(rowId: string): boolean {
      const binding = bindings.get(rowId)
      if (binding === undefined || binding.control === null) return false
      binding.control.focus()
      return true
    },
    scrollTop(): number {
      return element.scrollTop
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/** 属性检查器：分组/跨列分组行/只读/可编辑/单位/校验/脏值/动作。 */
export const PropertyInspector: PropertyInspectorFactory = Object.assign(
  createPropertyInspector,
  { capabilities: PROPERTY_INSPECTOR_CAPABILITIES },
)
