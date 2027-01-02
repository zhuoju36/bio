/**
 * 组件原语（P1a）——**纯 DOM 函数**，不依赖 React/Vue/Tailwind。
 *
 * 每个原语返回一个句柄：
 *
 * ```ts
 * const button = Button({ label: '保存', variant: 'primary', onClick: save })
 * parent.append(button.element)
 * button.update({ loading: true, disabled: true })
 * button.destroy()
 * ```
 *
 * 契约（P1b 迁移页面时直接复用，因此刻意稳定）：
 *
 *  1. `element` 是**可以插入任意容器**的根节点；除 `TextInput` / `Field` /
 *     `FormRow` 这些"组合容器"外，根节点就是原生控件（button/select/input）；
 *  2. `update(partial)` **只改传入的字段**，不重建根节点。节点身份稳定
 *     （`update` 前后 `element` 是同一个引用），父容器里已挂好的事件、焦点、
 *     滚动位置都不会丢；`TextInput.update` 连内部 `<input>` 也不换；
 *  3. `destroy()` 移除 DOM、解绑本原语挂在**文档级**的监听、释放样式引用；
 *     重复调用安全；
 *  4. 颜色/尺寸全部来自 `--bio-*` token（见 `primitives-styles.ts`），
 *     组件本身不写内联样式——调用方要微调尺寸请用 CSS 变量或 `className`；
 *  5. 可注入 `doc`（第二个参数）：Node 测试传替身文档，浏览器不传即用
 *     全局 `document`；没有 DOM 时抛可操作的错误，而不是静默半装配。
 *
 * 为什么不提供"声明式 diff"：原语数量少、状态简单（变体/禁用/勾选），
 * 显式 `update(partial)` 比引入一套 vdom 更小、更好测，也符合仓库
 * "先跑通最小实现"的约定（AGENTS.md §0）。
 */
import type { ColorPalette, ColorSwatch } from './color-swatch.ts'
import type { CommandDock } from './command-dock.ts'
import type { DialogListPane } from './dialog-list.ts'
import type { EmptyState } from './empty-state.ts'
import type { createMenu } from './menu.ts'
import type { createPopover } from './popover.ts'
import { attachTooltip } from './tooltip.ts'
import type { TooltipHandle } from './tooltip.ts'
import type { PropertyInspector } from './property-inspector.ts'
import type { Table } from './table.ts'
import type { Tree } from './tree.ts'
import { t } from './i18n.ts'
import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { PRIMITIVES_STYLES } from './primitives-styles.ts'

/** 所有原语共用的宿主选项。 */
export interface PrimitiveOptions {
  /** 元素所属文档；缺省用全局 `document`。测试传替身文档。 */
  readonly doc?: Document
}

/** 所有原语句柄的公共部分。 */
export interface PrimitiveHandle<E extends HTMLElement = HTMLElement> {
  readonly element: E
  /** 移除 DOM、解绑监听、释放样式引用；重复调用安全。 */
  destroy(): void
}

/**
 * 原语集合，供需要整体注入的宿主使用（设置分区上下文等）。
 *
 * 用 `typeof` 而不是再写一遍签名：原语增删字段时这里自动跟随，不会漂移。
 */
export interface UiPrimitives {
  readonly Button: typeof Button
  readonly IconButton: typeof IconButton
  readonly Field: typeof Field
  readonly TextInput: typeof TextInput
  readonly ColorInput: typeof ColorInput
  readonly Select: typeof Select
  readonly Checkbox: typeof Checkbox
  readonly Switch: typeof Switch
  readonly Card: typeof Card
  readonly Section: typeof Section
  readonly StatusChip: typeof StatusChip
  readonly FormRow: typeof FormRow
  /** 双列表单网格：`FormGrid({ columns, density, labelWidth, children })`。 */
  readonly FormGrid: typeof FormGrid
  readonly Toolbar: typeof Toolbar
  readonly Spacer: typeof Spacer
  readonly NumberInput: typeof NumberInput
  readonly SearchBox: typeof SearchBox
  readonly ColorSwatch: typeof ColorSwatch
  readonly ColorPalette: typeof ColorPalette
  readonly EmptyState: typeof EmptyState
  /** 挂工具提示：`Tooltip(anchor, { label })`。 */
  readonly Tooltip: typeof attachTooltip
  /** 建菜单：`Menu({ items, anchor })`。 */
  readonly Menu: typeof createMenu
  /** 建浮层：`Popover({ anchor, content })`。 */
  readonly Popover: typeof createPopover
  /** 树：展开/折叠、单选/多选、键盘、行内重命名。 */
  readonly Tree: typeof Tree
  /** 表格：列定义、排序、行选择、空/加载/错误态。 */
  readonly Table: typeof Table
  /** 命令坞壳：历史/提示/chips/补全。 */
  readonly CommandDock: typeof CommandDock
  /** 属性检查器：分组/行/只读/可编辑/单位/错误。 */
  readonly PropertyInspector: typeof PropertyInspector
  /** 对话框左列表：`DialogListPane({ title, actions, children, emptyText })`。 */
  readonly DialogListPane: typeof DialogListPane
}

/* ── 运行时与 DOM 小工具 ───────────────────────────────────── */

interface Runtime {
  readonly doc: Document
  readonly disposeStyles: StylesDisposer | undefined
}

/**
 * 解析文档并注入原语样式。
 *
 * 每次创建原语都走 `injectStylesOnce`：它按 id 幂等 + 引用计数，
 * 同文档里 100 个按钮也只插一份 `<style>`；每个句柄销毁时释放一次计数，
 * 最后一个销毁才真正移除样式。
 */
function createRuntime(options: PrimitiveOptions | undefined): Runtime {
  const doc = resolveDocument(options)
  return {
    doc,
    disposeStyles: injectStylesOnce('bio-ui.primitives', PRIMITIVES_STYLES, { doc }),
  }
}

function resolveDocument(options: PrimitiveOptions | undefined): Document {
  if (options?.doc !== undefined) return options.doc
  // 不从模块顶层读 document：SSR/Node 里它不存在，原语必须能"被 import 而不崩"。
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error(
    'bio-ui 原语需要 Document：浏览器里直接调用；Node/测试请传第二个参数 { doc }',
  )
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className = '',
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag)
  if (className !== '') element.className = className
  return element
}

function clearChildren(node: HTMLElement): void {
  for (const child of [...node.childNodes]) child.remove()
}

function toNodeList(
  value: HTMLElement | readonly HTMLElement[] | null | undefined,
): readonly HTMLElement[] {
  if (value === null || value === undefined) return []
  // Array.isArray 的类型守卫不认识 readonly 数组（收窄成 any[]）；
  // 两个分支的元素类型在调用处已经确定是 HTMLElement，断言安全。
  if (Array.isArray(value)) return value as readonly HTMLElement[]
  return [value as HTMLElement]
}

/**
 * 找控件里真正的**可关联元素**（`<input>` / `<select>` / `<textarea>`）。
 *
 * `Field` 的 `control` 可能是 `TextInput`/`Checkbox` 这类组合容器：label 的
 * `for` 与 `aria-describedby` 必须落到里面的原生控件上，指向外面那层 div
 * 既不会让点击聚焦，也不会被屏幕阅读器读出描述。这里用递归遍历而不是
 * `querySelector`：Node 测试的替身文档没有选择器，而且组件树很浅，手写
 * 遍历更符合"原语只依赖最小 DOM"的约定。
 */
function findLabelable(node: HTMLElement): HTMLElement | null {
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return node
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== 1) continue
    const hit = findLabelable(child as unknown as HTMLElement)
    if (hit !== null) return hit
  }
  return null
}

/** 替换容器全部子节点（不重建容器本身）。 */
function setNodes(
  container: HTMLElement,
  value: HTMLElement | readonly HTMLElement[] | null | undefined,
): void {
  clearChildren(container)
  for (const child of toNodeList(value)) container.append(child)
}

function splitClasses(value: string): string[] {
  return value.split(/\s+/).filter((token) => token !== '')
}

/**
 * `className` 只接收调用方自己的类名。
 *
 * 过滤掉 `bio-ui-*`：那些是原语的结构/变体类，若允许从 className 注入，
 * `update({ className: '' })` 会把结构类一起删掉。要改变体请用 `variant`。
 */
function extraClassTokens(value: string): string[] {
  return splitClasses(value).filter((token) => !token.startsWith('bio-ui-'))
}

function addExtraClasses(element: HTMLElement, value: string): void {
  const tokens = extraClassTokens(value)
  if (tokens.length > 0) element.classList.add(...tokens)
}

/**
 * 同步调用方自定义类名（`className` 可以带多个 token）。
 *
 * 只移除**上一次 className 贡献的 token**，不动原语自己的 `bio-ui-*` 类：
 * 否则调用方写一个 `bio-ui-btn` 就会把组件结构类删掉。
 */
function setExtraClasses(element: HTMLElement, previous: string, next: string): string {
  if (previous === next) return next
  const current = new Set(splitClasses(element.className))
  for (const token of extraClassTokens(previous)) {
    if (!current.has(token)) continue
    element.classList.remove(token)
  }
  addExtraClasses(element, next)
  return next
}

function swapModifier(
  element: HTMLElement,
  previous: string,
  next: string,
  className: (value: string) => string,
): void {
  if (previous === next) return
  element.classList.remove(className(previous))
  element.classList.add(className(next))
}

/** 文档内稳定的自增 id（Field 的 label/描述关联需要唯一 id）。 */
let idSequence = 0

function nextId(prefix: string): string {
  idSequence += 1
  return `${prefix}-${idSequence}`
}

/**
 * 有限正数才当作像素宽度；`0` / `NaN` / 负数视为"不设置"。
 *
 * 宽度来自调用方配置（对话框迁移时的字符数估算），坏值不应该写出
 * `width: NaNpx` 这种让整列布局失效的样式；退回"不设置"最安全。
 */
function positivePx(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.round(value)
}

/**
 * 「?」说明按钮 + tooltip 的共享实现（`Field` 与 `FormRow` 共用）。
 *
 * 为什么要抽出来：行内字段是 `Field`、设置页与定义类对话框的 `row:true`
 * 行是 `FormRow`，两者都需要"标签后一个可聚焦问号 + hover/聚焦 tooltip +
 * `aria-describedby` + Esc 关闭"。各写一份的话，无障碍行为迟早漂移；这里
 * 把按钮、tooltip 生命周期和点击开合集中在一处。
 *
 * 按钮常驻 DOM 并靠 `hidden` 收起：help 文案在 `update()` 里增删时不需要
 * 重建节点，标签行的顺序与焦点也不会跳。
 */
interface HelpControl {
  readonly button: HTMLButtonElement
  readonly tooltip: TooltipHandle | null
  setText(text: string | null): void
  destroy(): void
}

function createHelpControl(doc: Document, className: string): HelpControl {
  const button = makeElement(doc, 'button', className)
  button.type = 'button'
  button.textContent = '?'
  button.setAttribute('aria-label', t('bio-ui.field.help'))
  button.hidden = true

  let tooltip: TooltipHandle | null = null

  const handleClick = (): void => {
    if (tooltip === null) return
    // 点击同时服务触屏（没有 hover）与键盘 Space/Enter：第一次打开、
    // 再点关闭。hover/聚焦仍走 attachTooltip 自己的延迟显示。
    if (tooltip.visible) tooltip.hide()
    else tooltip.show()
  }
  button.addEventListener('click', handleClick)

  return {
    button,
    get tooltip(): TooltipHandle | null {
      return tooltip
    },
    setText(text: string | null): void {
      if (text === null || text === '') {
        if (tooltip !== null) {
          tooltip.destroy()
          tooltip = null
        }
        button.hidden = true
        return
      }
      button.hidden = false
      if (tooltip === null) {
        tooltip = attachTooltip(button, { doc, label: text, placement: 'top' })
      } else {
        // TooltipHandle 的文案在创建时固定；更新时直接改它的元素文本，
        // 不重建（重建会丢掉正在显示的浮层与 aria-describedby 关联）。
        tooltip.element.textContent = text
      }
    },
    destroy(): void {
      if (tooltip !== null) {
        tooltip.destroy()
        tooltip = null
      }
      button.removeEventListener('click', handleClick)
      button.remove()
    },
  }
}

/* ── Button / IconButton ──────────────────────────────────── */

/** 按钮视觉变体。 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

/** 按钮尺寸（三档控件高 token）。 */
export type ButtonSize = 'sm' | 'md' | 'lg'

/** {@link Button} 的创建参数。 */
export interface ButtonProps {
  readonly label: string
  readonly icon?: string
  readonly variant?: ButtonVariant
  readonly size?: ButtonSize
  readonly title?: string
  readonly disabled?: boolean
  readonly loading?: boolean
  readonly type?: 'button' | 'submit'
  readonly className?: string
  readonly onClick?: () => void
}

/**
 * {@link Button.update} 的参数。
 *
 * 字段全部 `| undefined`（显式传入 undefined 等于"不改"）：这是
 * `exactOptionalPropertyTypes` 下"部分更新"最诚实的表达——调用方可以
 * 直接展开一个可能缺字段的配置对象。
 */
export interface ButtonUpdate {
  readonly label?: string | undefined
  readonly icon?: string | undefined
  readonly variant?: ButtonVariant | undefined
  readonly size?: ButtonSize | undefined
  readonly title?: string | undefined
  readonly disabled?: boolean | undefined
  readonly loading?: boolean | undefined
  readonly type?: 'button' | 'submit' | undefined
  readonly className?: string | undefined
  /** 传 `null` 清除点击回调。 */
  readonly onClick?: (() => void) | null | undefined
}

export interface ButtonHandle extends PrimitiveHandle<HTMLButtonElement> {
  update(props: ButtonUpdate): void
}

interface ButtonState {
  label: string
  icon: string | null
  variant: ButtonVariant
  size: ButtonSize
  title: string | null
  disabled: boolean
  loading: boolean
  type: 'button' | 'submit'
  className: string
  onClick: (() => void) | null
}

interface ButtonCore {
  readonly element: HTMLButtonElement
  update(props: ButtonUpdate): void
  destroy(): void
}

/**
 * Button 的实现核心；`IconButton` 复用同一套 DOM（图标按钮只是不渲染文字）。
 *
 * 加载态与禁用态共用原生 `disabled`：加载中的按钮**不可点**，同时给
 * `aria-busy`，屏幕阅读器与视觉用户看到的是同一件事。
 */
function createButtonCore(
  props: ButtonProps,
  options: PrimitiveOptions | undefined,
  iconOnly: boolean,
): ButtonCore {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: ButtonState = {
    label: props.label,
    icon: props.icon ?? null,
    variant: props.variant ?? 'secondary',
    size: props.size ?? 'md',
    title: props.title ?? null,
    disabled: props.disabled === true,
    loading: props.loading === true,
    type: props.type ?? 'button',
    className: props.className ?? '',
    onClick: props.onClick ?? null,
  }

  const element = makeElement(doc, 'button', 'bio-ui-btn')
  element.type = state.type
  element.classList.add(`bio-ui-btn--${state.variant}`, `bio-ui-btn--${state.size}`)
  if (iconOnly) element.classList.add('bio-ui-btn--icon')

  const iconElement = makeElement(doc, 'span', 'bio-ui-btn-icon')
  iconElement.setAttribute('aria-hidden', 'true')
  const labelElement = makeElement(doc, 'span', 'bio-ui-btn-label')
  labelElement.textContent = state.label
  const spinner = makeElement(doc, 'span', 'bio-ui-btn-spinner')
  spinner.setAttribute('aria-hidden', 'true')

  // DOM 顺序：图标、文字、spinner。spinner 常驻但平时 hidden——
  // 避免 loading 切换时重新创建节点（节点身份稳定，布局也不抖）。
  element.append(iconElement)
  if (!iconOnly) element.append(labelElement)
  element.append(spinner)

  const syncIcon = (): void => {
    const visible = state.icon !== null && state.icon !== ''
    iconElement.hidden = !visible
    if (visible) iconElement.textContent = state.icon
  }

  const syncDisabled = (): void => {
    element.disabled = state.disabled || state.loading
    spinner.hidden = !state.loading
    element.classList.toggle('is-loading', state.loading)
    if (state.loading) element.setAttribute('aria-busy', 'true')
    else element.removeAttribute('aria-busy')
  }

  const syncTitle = (): void => {
    if (state.title === null || state.title === '') element.removeAttribute('title')
    else element.setAttribute('title', state.title)
  }

  const handleClick = (): void => {
    // 禁用按钮在浏览器里不派发 click，但替身/程序 dispatch 可能绕过；
    // 这里再挡一次，保证"disabled/loading 时 onClick 一次都不执行"是组件契约。
    if (state.disabled || state.loading) return
    state.onClick?.()
  }
  element.addEventListener('click', handleClick)

  syncIcon()
  syncDisabled()
  syncTitle()
  addExtraClasses(element, state.className)

  let destroyed = false

  return {
    element,
    update(patch: ButtonUpdate): void {
      if (patch.variant !== undefined) {
        swapModifier(element, state.variant, patch.variant, (value) => `bio-ui-btn--${value}`)
        state.variant = patch.variant
      }
      if (patch.size !== undefined) {
        swapModifier(element, state.size, patch.size, (value) => `bio-ui-btn--${value}`)
        state.size = patch.size
      }
      if (patch.label !== undefined) {
        state.label = patch.label
        labelElement.textContent = patch.label
      }
      if (patch.icon !== undefined) {
        state.icon = patch.icon
        syncIcon()
      }
      if (patch.title !== undefined) {
        state.title = patch.title
        syncTitle()
      }
      if (patch.type !== undefined) {
        state.type = patch.type
        element.type = patch.type
      }
      if (patch.disabled !== undefined) state.disabled = patch.disabled
      if (patch.loading !== undefined) state.loading = patch.loading
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onClick !== undefined) state.onClick = patch.onClick
      syncDisabled()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('click', handleClick)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/** 文本按钮；`variant` 缺省 `secondary`（描边次按钮），`size` 缺省 `md`。 */
export function Button(props: ButtonProps, options?: PrimitiveOptions): ButtonHandle {
  return createButtonCore(props, options, false)
}

/** {@link IconButton} 的创建参数：`ariaLabel` 必填（没有可见文字）。 */
export interface IconButtonProps {
  readonly icon: string
  readonly ariaLabel: string
  readonly variant?: ButtonVariant
  readonly size?: ButtonSize
  readonly title?: string
  readonly disabled?: boolean
  readonly loading?: boolean
  readonly type?: 'button' | 'submit'
  readonly className?: string
  readonly onClick?: () => void
}

/** {@link IconButton.update} 的参数。 */
export interface IconButtonUpdate {
  readonly icon?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly variant?: ButtonVariant | undefined
  readonly size?: ButtonSize | undefined
  readonly title?: string | undefined
  readonly disabled?: boolean | undefined
  readonly loading?: boolean | undefined
  readonly type?: 'button' | 'submit' | undefined
  readonly className?: string | undefined
  readonly onClick?: (() => void) | null | undefined
}

export interface IconButtonHandle extends PrimitiveHandle<HTMLButtonElement> {
  update(props: IconButtonUpdate): void
}

/**
 * 纯图标按钮。
 *
 * `ariaLabel` 是**必填**：图标字形（`⚙`/`＋`）对屏幕阅读器不是名称，
 * 缺了它按钮在无障碍树里就只剩"按钮"两个字。空字符串同样拒绝——那和没填
 * 是一回事，属于编程错误，按仓库惯例直接抛 TypeError。
 */
export function IconButton(
  props: IconButtonProps,
  options?: PrimitiveOptions,
): IconButtonHandle {
  if (typeof props.ariaLabel !== 'string' || props.ariaLabel.trim() === '') {
    throw new TypeError('IconButton: ariaLabel 必填（无文字按钮需要可读名称）')
  }
  if (typeof props.icon !== 'string' || props.icon === '') {
    throw new TypeError('IconButton: icon 必填（图标按钮至少要有一个字形）')
  }

  const core = createButtonCore(
    {
      label: '',
      icon: props.icon,
      variant: props.variant ?? 'ghost',
      size: props.size ?? 'md',
      type: props.type ?? 'button',
      className: props.className ?? '',
      disabled: props.disabled === true,
      loading: props.loading === true,
      ...(props.title !== undefined ? { title: props.title } : {}),
      ...(props.onClick !== undefined ? { onClick: props.onClick } : {}),
    },
    options,
    true,
  )
  core.element.setAttribute('aria-label', props.ariaLabel)

  return {
    element: core.element,
    update(patch: IconButtonUpdate): void {
      // 先校验再应用：空 ariaLabel 是编程错误，不能留下"改了一半"的状态。
      if (patch.ariaLabel !== undefined && patch.ariaLabel.trim() === '') {
        throw new TypeError('IconButton: ariaLabel 不能为空（无文字按钮需要可读名称）')
      }
      core.update({
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.variant !== undefined ? { variant: patch.variant } : {}),
        ...(patch.size !== undefined ? { size: patch.size } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
        ...(patch.loading !== undefined ? { loading: patch.loading } : {}),
        ...(patch.className !== undefined ? { className: patch.className } : {}),
        ...(patch.onClick !== undefined ? { onClick: patch.onClick } : {}),
      })

      if (patch.ariaLabel !== undefined) {
        core.element.setAttribute('aria-label', patch.ariaLabel)
      }
    },
    destroy: core.destroy,
  }
}

/* ── Field ────────────────────────────────────────────────── */

/**
 * `Field` 的布局。
 *
 * `stack`（缺省）是 label 置顶、hint/error 在下的纵向表单；`inline` 用于
 * "定义 / 设置 / 指定"类对话框的一行参数：标签、控件、（NumberInput 自带的）
 * 单位后缀排在同一行并垂直居中。其它表单继续用 `stack`，不要为了"看起来
 * 紧凑"把设置页也改成行内——设置项的长说明需要整行宽度。
 */
export type FieldLayout = 'stack' | 'inline'

/** {@link Field} 的创建参数。 */
export interface FieldProps {
  readonly label: string
  readonly hint?: string
  readonly error?: string
  readonly required?: boolean
  /** 关联控件的 id；缺省时用 control 自己的 id（没有就自动生成）。 */
  readonly htmlFor?: string
  readonly control?: HTMLElement | null
  readonly children?: readonly HTMLElement[]
  /**
   * 标签行右侧的附加内容（状态 chip 等）。
   *
   * 设置页需要把「已配置 / 已覆盖」放在字段名旁边；如果这些内容只能放进
   * `hint`，就会与说明文字混在一起，也会丢掉 chip 的语义色。附加内容不参与
   * label[for] 关联，只是同一行的展示元素。
   */
  readonly labelExtra?: HTMLElement | readonly HTMLElement[] | null
  /** 布局；缺省 `stack`。见 {@link FieldLayout}。 */
  readonly layout?: FieldLayout
  /**
   * 字段说明，渲染为标签后的「?」按钮。
   *
   * 为什么不是把所有说明都塞进 hint：定义类对话框一行一个参数，常驻 hint
   * 会把行高撑成两倍，用户扫一眼看不到几行；但"必须常显"的约束（单位、
   * 取值范围、校验失败原因）不能藏进 tooltip，所以两者分工：`help` 放
   * "想了解再展开"的解释，`hint`/`error` 放必须一直看得见的说明与校验。
   *
   * 无障碍：按钮可聚焦、可点击（触屏），hover/键盘聚焦显示 tooltip，
   * Esc 关闭，tooltip 与按钮通过 `aria-describedby` 关联；它永远不是唯一
   * 操作入口。
   */
  readonly help?: string
  /**
   * 行内布局的标签列宽（px）。
   *
   * 同一列传同一个值，标签左对齐、控件左边缘才对得齐；不传时按各自标签
   * 内容宽度，短标签的长控件会形成锯齿。
   */
  readonly labelWidth?: number
  /**
   * 控件列宽（px）。
   *
   * 缺省行为不变：纵向时控件撑满所在列；行内时控件按内容宽。**行内布局
   * 必须按预期内容给宽**（如 5 位数字约 56px），不要默认填满整列；同一列
   * 取所需宽度的包络值，列与列之间才会对齐。
   */
  readonly width?: number
  readonly className?: string
}

/** {@link Field.update} 的参数；`hint`/`error`/`help` 传 `null` 清除。 */
export interface FieldUpdate {
  readonly label?: string | undefined
  readonly hint?: string | null | undefined
  readonly error?: string | null | undefined
  readonly required?: boolean | undefined
  readonly htmlFor?: string | undefined
  readonly control?: HTMLElement | null | undefined
  readonly children?: readonly HTMLElement[] | undefined
  readonly labelExtra?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly layout?: FieldLayout | undefined
  readonly help?: string | null | undefined
  readonly labelWidth?: number | null | undefined
  readonly width?: number | null | undefined
  readonly className?: string | undefined
}

export interface FieldHandle extends PrimitiveHandle {
  update(props: FieldUpdate): void
  /** 当前关联的控件（label/aria-describedby 已同步）；只读用途。 */
  readonly controlSlot: HTMLElement
  /** 当前「?」按钮；没有 `help` 时为 `null`。 */
  readonly helpButton: HTMLButtonElement | null
  /** 当前 help 的 tooltip 句柄；没有 `help` 时为 `null`（测试/迁移可直接 show）。 */
  readonly helpTooltip: TooltipHandle | null
}

interface FieldState {
  label: string
  hint: string | null
  error: string | null
  required: boolean
  htmlFor: string
  controls: readonly HTMLElement[]
  labelExtras: readonly HTMLElement[]
  layout: FieldLayout
  help: string | null
  labelWidth: number | null
  width: number | null
  className: string
}

/**
 * 表单字段容器。
 *
 * 无障碍关联是这一层的核心职责，而不是"包一层 div"：
 *
 *  - `<label for>` 指向控件（`htmlFor` 优先，其次控件自带的 id，最后自动生成）；
 *  - hint/error 各有稳定 id，可见时写入控件的 `aria-describedby`；
 *  - 控件被 `update()` 换掉时，旧控件的 `aria-describedby` 会被清掉，
 *    不留悬挂引用。
 *
 * 行内布局为什么用 flat DOM + CSS flex-wrap 而不是加一层 row 容器：
 * 业务侧（workbench 的 load-editor 等）已有 `.bio-form-field > .bio-ui-field-control`
 * 这类**直接子元素**选择器，插一层 wrapper 会静默失效；用 `flex-wrap` 让
 * hint/error `flex-basis: 100%` 换行，既保持直接子元素结构，又能做到
 * "标签 | 控件 | 单位后缀同一行"。这里的单位后缀由 NumberInput 自己的
 * `.bio-ui-number-unit` 渲染在控件格内，仍然与标签同一行。
 */
export function Field(props: FieldProps, options?: PrimitiveOptions): FieldHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: FieldState = {
    label: props.label,
    hint: props.hint ?? null,
    error: props.error ?? null,
    required: props.required === true,
    htmlFor: props.htmlFor ?? '',
    controls: toNodeList([...(props.control != null ? [props.control] : []), ...(props.children ?? [])]),
    labelExtras: toNodeList(props.labelExtra),
    layout: props.layout === 'inline' ? 'inline' : 'stack',
    help: props.help !== undefined && props.help !== '' ? props.help : null,
    labelWidth: positivePx(props.labelWidth),
    width: positivePx(props.width),
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'div', 'bio-ui-field')
  const labelElement = makeElement(doc, 'label', 'bio-ui-field-label')
  const labelText = makeElement(doc, 'span', 'bio-ui-field-label-text')
  labelText.textContent = state.label
  const requiredMark = makeElement(doc, 'span', 'bio-ui-field-required')
  requiredMark.setAttribute('aria-hidden', 'true')
  requiredMark.textContent = '*'

  const controlSlot = makeElement(doc, 'div', 'bio-ui-field-control')
  const hintElement = makeElement(doc, 'p', 'bio-ui-field-hint')
  hintElement.id = nextId('bio-ui-field-hint')
  const errorElement = makeElement(doc, 'p', 'bio-ui-field-error')
  errorElement.id = nextId('bio-ui-field-error')
  const errorIcon = makeElement(doc, 'span', 'bio-ui-field-error-icon')
  errorIcon.setAttribute('aria-hidden', 'true')
  errorIcon.textContent = '⚠'
  const errorText = makeElement(doc, 'span', 'bio-ui-field-error-text')
  errorElement.append(errorIcon, errorText)

  const help = createHelpControl(doc, 'bio-ui-field-help')

  /**
   * 重新按固定顺序排标签行：文字 → 必填星号 → 调用方的 chip → 「?」。
   *
   * 用 append 重排而不是清空重建：labelText/requiredMark/help.button 都可能在
   * update 中保留身份（焦点、tooltip 监听不丢），只是顺序需要跟着 labelExtra
   * 的替换重新收敛。
   */
  const renderLabel = (): void => {
    labelElement.append(labelText, requiredMark)
    for (const extra of state.labelExtras) labelElement.append(extra)
    labelElement.append(help.button)
  }

  const syncHelp = (): void => {
    help.setText(state.help)
  }

  const syncLayout = (): void => {
    element.classList.toggle('bio-ui-field--inline', state.layout === 'inline')
  }

  const setPxProperty = (property: string, value: number | null): void => {
    // 动态尺寸走 style.setProperty（不写内联颜色），与 §11.4 的约定一致；
    // CSS 侧只读 --bio-field-* 变量，组件不各自拼 width 规则。
    if (value === null) element.style.removeProperty(property)
    else element.style.setProperty(property, `${value}px`)
  }

  const syncSizing = (): void => {
    setPxProperty('--bio-field-label-width', state.labelWidth)
    setPxProperty('--bio-field-width', state.width)
  }

  element.append(labelElement, controlSlot, hintElement, errorElement)
  addExtraClasses(element, state.className)

  let described: readonly HTMLElement[] = []

  const syncMessages = (): void => {
    hintElement.hidden = state.hint === null || state.hint === ''
    hintElement.textContent = state.hint ?? ''
    const hasError = state.error !== null && state.error !== ''
    errorElement.hidden = !hasError
    errorText.textContent = state.error ?? ''
    requiredMark.hidden = !state.required
  }

  const syncAssociation = (): void => {
    // 描述与 label for 都落到控件内部的原生元素上（TextInput 的 input、
    // Checkbox 的 input）；组合容器本身只负责布局。
    const targets: HTMLElement[] = []
    for (const control of state.controls) {
      const target = findLabelable(control)
      if (target !== null && !targets.includes(target)) targets.push(target)
    }

    const first = targets[0] ?? null
    let forId = state.htmlFor
    if (forId === '' && first !== null) {
      if (first.id === '') first.id = nextId('bio-ui-field-control')
      forId = first.id
    }
    if (forId === '') labelElement.removeAttribute('for')
    else labelElement.setAttribute('for', forId)

    // 换控件时先清旧引用，避免 aria-describedby 指向本字段但控件已挪走。
    for (const control of described) control.removeAttribute('aria-describedby')
    described = targets

    const ids: string[] = []
    if (!hintElement.hidden) ids.push(hintElement.id)
    if (!errorElement.hidden) ids.push(errorElement.id)
    const value = ids.join(' ')
    for (const control of described) {
      if (value === '') control.removeAttribute('aria-describedby')
      else control.setAttribute('aria-describedby', value)
    }
  }

  const renderControls = (): void => {
    for (const control of described) control.removeAttribute('aria-describedby')
    described = []
    clearChildren(controlSlot)
    for (const control of state.controls) controlSlot.append(control)
  }

  renderLabel()
  renderControls()
  syncMessages()
  syncHelp()
  syncLayout()
  syncSizing()
  syncAssociation()

  let destroyed = false

  return {
    element,
    controlSlot,
    get helpButton(): HTMLButtonElement | null {
      return state.help === null ? null : help.button
    },
    get helpTooltip(): TooltipHandle | null {
      return state.help === null ? null : help.tooltip
    },
    update(patch: FieldUpdate): void {
      if (patch.label !== undefined) {
        state.label = patch.label
        labelText.textContent = patch.label
      }
      if (patch.hint !== undefined) state.hint = patch.hint
      if (patch.error !== undefined) state.error = patch.error
      if (patch.required !== undefined) state.required = patch.required
      if (patch.htmlFor !== undefined) state.htmlFor = patch.htmlFor
      if (patch.layout !== undefined) state.layout = patch.layout
      if (patch.help !== undefined) {
        state.help = patch.help === null || patch.help === '' ? null : patch.help
      }
      if (patch.labelWidth !== undefined) state.labelWidth = positivePx(patch.labelWidth)
      if (patch.width !== undefined) state.width = positivePx(patch.width)
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.control !== undefined || patch.children !== undefined) {
        const control = patch.control !== undefined ? patch.control : state.controls[0] ?? null
        const children = patch.children !== undefined ? patch.children : []
        state.controls = toNodeList([
          ...(control !== null ? [control] : []),
          ...children,
        ])
        renderControls()
      }
      if (patch.labelExtra !== undefined) {
        for (const extra of state.labelExtras) extra.remove()
        state.labelExtras = toNodeList(patch.labelExtra)
      }
      syncMessages()
      // help 变化可能增删「?」按钮：重排标签行保证它始终紧跟最后一项。
      syncHelp()
      renderLabel()
      syncLayout()
      syncSizing()
      syncAssociation()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      help.destroy()
      for (const control of described) control.removeAttribute('aria-describedby')
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── TextInput ────────────────────────────────────────────── */

/** 输入框类型；`password` 时可开可见切换。 */
export type TextInputType = 'text' | 'password' | 'number'

/** {@link TextInput} 的创建参数。 */
export interface TextInputProps {
  readonly type?: TextInputType
  readonly id?: string
  readonly name?: string
  readonly placeholder?: string
  readonly value?: string
  readonly invalid?: boolean
  readonly disabled?: boolean
  readonly readOnly?: boolean
  /** 仅 `password` 生效：右侧显示"显示/隐藏"切换。 */
  readonly reveal?: boolean
  /**
   * 显式宽度（px）。缺省保持 `width:100%`（撑满所在列/字段槽）。
   *
   * 行内布局或"按内容宽"的表单必须给这个值（如 5 位数字约 56px），
   * 否则浏览器会按默认字符数给出一个与内容无关的宽度。
   */
  readonly width?: number
  readonly autocomplete?: string
  readonly ariaLabel?: string
  readonly className?: string
  readonly onInput?: (value: string) => void
  readonly onChange?: (value: string) => void
}

/** {@link TextInput.update} 的参数；`value: null` 清空输入框。 */
export interface TextInputUpdate {
  readonly type?: TextInputType | undefined
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly placeholder?: string | null | undefined
  readonly value?: string | null | undefined
  readonly invalid?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly reveal?: boolean | undefined
  readonly width?: number | null | undefined
  readonly autocomplete?: string | null | undefined
  readonly ariaLabel?: string | null | undefined
  readonly className?: string | undefined
  readonly onInput?: ((value: string) => void) | null | undefined
  readonly onChange?: ((value: string) => void) | null | undefined
}

export interface TextInputHandle extends PrimitiveHandle {
  /** 真正的 `<input>`（`Field` 关联、聚焦、读取值都用它）。 */
  readonly input: HTMLInputElement
  update(props: TextInputUpdate): void
}

interface TextInputState {
  type: TextInputType
  invalid: boolean
  disabled: boolean
  readOnly: boolean
  reveal: boolean
  width: number | null
  className: string
  onInput: ((value: string) => void) | null
  onChange: ((value: string) => void) | null
}

/**
 * 文本/密码/数字输入。
 *
 * 根节点是 `.bio-ui-input` 容器而不是 `<input>` 本身：密码可见切换需要一个
 * 覆盖在输入框右侧的按钮，用容器定位比给 `<input>` 套 `position: relative`
 * 更稳。句柄上的 `input` 指向真正的输入元素，`Field`/`FormRow` 传它做关联。
 */
export function TextInput(
  props: TextInputProps,
  options?: PrimitiveOptions,
): TextInputHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: TextInputState = {
    type: props.type ?? 'text',
    invalid: props.invalid === true,
    disabled: props.disabled === true,
    readOnly: props.readOnly === true,
    reveal: props.reveal === true,
    width: positivePx(props.width),
    className: props.className ?? '',
    onInput: props.onInput ?? null,
    onChange: props.onChange ?? null,
  }

  const element = makeElement(doc, 'div', 'bio-ui-input')
  const input = makeElement(doc, 'input', 'bio-ui-input-control')
  input.type = state.type
  if (props.id !== undefined) input.id = props.id
  if (props.name !== undefined) input.name = props.name
  if (props.placeholder !== undefined) input.placeholder = props.placeholder
  if (props.value !== undefined) input.value = props.value
  if (props.autocomplete !== undefined) input.setAttribute('autocomplete', props.autocomplete)
  if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)
  input.readOnly = state.readOnly
  element.append(input)
  addExtraClasses(element, state.className)

  let revealButton: HTMLButtonElement | null = null
  let revealed = false

  const syncInvalid = (): void => {
    element.classList.toggle('is-invalid', state.invalid)
    if (state.invalid) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
  }

  const syncDisabled = (): void => {
    input.disabled = state.disabled
    // 输入框禁用时，显示/隐藏按钮也不能继续操作：否则用户能"查看"一个
    // 当前上下文不允许编辑的密钥。TextInput 只有这一个附属控件，直接同步。
    if (revealButton !== null) revealButton.disabled = state.disabled
  }

  /**
   * 显式宽度：写到根容器（`.bio-ui-input`）而不是内部 `<input>`。
   *
   * 密码可见按钮是根容器的绝对定位子元素，只有根容器有宽度时它才会停在
   * 输入框右边缘；写到 input 上会留出一条"按钮浮在空白里"的错位。缺省
   * 不设置，让 CSS 的 `width:100%` 继续生效（其它页面不受影响）。
   */
  const syncWidth = (): void => {
    const width = state.width
    if (width === null) element.style.removeProperty('width')
    else element.style.setProperty('width', `${width}px`)
  }

  const handleReveal = (): void => {
    revealed = !revealed
    input.type = revealed ? 'text' : 'password'
    if (revealButton !== null) {
      revealButton.textContent = revealed
        ? t('bio-ui.config-form.7')
        : t('bio-ui.config-form.6')
      revealButton.setAttribute(
        'aria-label',
        revealed ? t('bio-ui.config-form.9') : t('bio-ui.config-form.8'),
      )
    }
  }

  const syncReveal = (): void => {
    const wanted = state.reveal && state.type === 'password'
    if (wanted && revealButton === null) {
      const button = makeElement(doc, 'button', 'bio-ui-input-reveal')
      button.type = 'button'
      button.textContent = t('bio-ui.config-form.6')
      button.setAttribute('aria-label', t('bio-ui.config-form.8'))
      button.addEventListener('click', handleReveal)
      element.append(button)
      revealButton = button
    }
    if (wanted) element.classList.add('has-reveal')
    else element.classList.remove('has-reveal')
    if (!wanted && revealButton !== null) {
      revealButton.removeEventListener('click', handleReveal)
      revealButton.remove()
      revealButton = null
      if (revealed) {
        revealed = false
        input.type = state.type
      }
    }
  }

  const handleInput = (): void => {
    state.onInput?.(input.value)
  }
  const handleChange = (): void => {
    state.onChange?.(input.value)
  }
  input.addEventListener('input', handleInput)
  input.addEventListener('change', handleChange)

  syncInvalid()
  syncWidth()
  // 先建 reveal 按钮再同步 disabled：syncDisabled 会同时禁用那个按钮。
  syncReveal()
  syncDisabled()

  let destroyed = false

  return {
    element,
    input,
    update(patch: TextInputUpdate): void {
      if (patch.type !== undefined) {
        state.type = patch.type
        revealed = false
        input.type = patch.type
        syncReveal()
      }
      if (patch.id !== undefined) input.id = patch.id
      if (patch.name !== undefined) input.name = patch.name
      if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
      if (patch.value !== undefined) input.value = patch.value ?? ''
      if (patch.invalid !== undefined) {
        state.invalid = patch.invalid
        syncInvalid()
      }
      if (patch.disabled !== undefined) {
        state.disabled = patch.disabled
        syncDisabled()
      }
      if (patch.readOnly !== undefined) {
        state.readOnly = patch.readOnly
        input.readOnly = patch.readOnly
      }
      if (patch.reveal !== undefined) {
        state.reveal = patch.reveal
        syncReveal()
      }
      if (patch.width !== undefined) {
        state.width = positivePx(patch.width)
        syncWidth()
      }
      if (patch.autocomplete !== undefined) {
        if (patch.autocomplete === null) input.removeAttribute('autocomplete')
        else input.setAttribute('autocomplete', patch.autocomplete)
      }
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) input.removeAttribute('aria-label')
        else input.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onInput !== undefined) state.onInput = patch.onInput
      if (patch.onChange !== undefined) state.onChange = patch.onChange
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      input.removeEventListener('input', handleInput)
      input.removeEventListener('change', handleChange)
      if (revealButton !== null) revealButton.removeEventListener('click', handleReveal)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── ColorInput（取色器 + #RRGGBB 校验） ───────────────────── */

/** 十六进制颜色输入接受的格式：`#RRGGBB`；大小写都接受，回调统一为小写。 */
const COLOR_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/

/**
 * 把调用方/用户输入规范成存储格式（小写 `#rrggbb`）；不合法返回 `null`。
 *
 * 这里刻意不展开 `#RGB` 缩写：视口背景偏好的存储契约就是 6 位十六进制，
 * 原语若替调用方“猜”颜色，设置页显示的值与真正落库的值可能不是同一个。
 */
function normalizeColorInputValue(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!COLOR_HEX_PATTERN.test(trimmed)) return null
  return trimmed.toLowerCase()
}

/** {@link ColorInput} 的创建参数。 */
export interface ColorInputProps {
  /** 当前颜色（`#rrggbb`）；空串/null 表示未设色。 */
  readonly value?: string | null
  /**
   * 无障碍名称。取色器与十六进制输入没有单独名称时都用它；
   * 根节点用 `role="group"` 把它作为整组的名称。
   */
  readonly label: string
  /** 取色器的无障碍名称；缺省用 `label`。 */
  readonly pickerLabel?: string
  /** 十六进制输入框的无障碍名称；缺省用 `label`。 */
  readonly hexLabel?: string
  /** 十六进制输入框占位符；缺省 `#RRGGBB`。 */
  readonly placeholder?: string
  /** 非法 hex 的就地错误文案；缺省用 bio-ui 词条。 */
  readonly invalidMessage?: string
  readonly disabled?: boolean
  /** 十六进制输入框宽度（px）。 */
  readonly width?: number
  readonly className?: string
  /** 十六进制输入框的原始输入（包含非法草稿）。 */
  readonly onInput?: (raw: string) => void
  /** 只有合法 `#rrggbb` 才回调；值统一为小写。 */
  readonly onChange?: (value: string) => void
}

/** {@link ColorInput.update} 的参数；`value: null` 清空颜色。 */
export interface ColorInputUpdate {
  readonly value?: string | null | undefined
  readonly label?: string | undefined
  readonly pickerLabel?: string | null | undefined
  readonly hexLabel?: string | null | undefined
  readonly placeholder?: string | null | undefined
  readonly invalidMessage?: string | null | undefined
  readonly disabled?: boolean | undefined
  readonly width?: number | null | undefined
  readonly className?: string | undefined
  readonly onInput?: ((raw: string) => void) | null | undefined
  readonly onChange?: ((value: string) => void) | null | undefined
}

/** 颜色输入句柄。 */
export interface ColorInputHandle extends PrimitiveHandle {
  /** 真正的十六进制 `<input>`（`FormRow` 关联、聚焦、读取值都用它）。 */
  readonly input: HTMLInputElement
  /** 原生 `<input type="color">` 取色器。 */
  readonly picker: HTMLInputElement
  update(props: ColorInputUpdate): void
}

interface ColorInputState {
  label: string
  pickerLabel: string | null
  hexLabel: string | null
  placeholder: string
  invalidMessage: string | null
  disabled: boolean
  width: number | null
  className: string
  onInput: ((raw: string) => void) | null
  onChange: ((value: string) => void) | null
}

/**
 * 颜色输入：一个原生取色器 + 一个 `#RRGGBB` 文本框 + 就地错误。
 *
 * 与 `ColorSwatch`/`ColorPalette` 的分工：色块与色板只做“选一个业务色”，
 * 本原语负责**任意颜色**的录入（取色器自由选色、手输十六进制）。
 *
 * 契约：
 *  - 输入框里的值只有合法 `#rrggbb` 才通过 `onChange` 回调；非法草稿
 *    **不回调**（调用方因此不会把它写进偏好），同时在控件下方报错；
 *  - 取色器与文本框共用同一份当前颜色；`onInput` 只报文本框原始输入，
 *    调用方需要“边输边看”时用它，但落库应依赖 `onChange`；
 *  - `disabled` 同时禁用取色器与文本框；程序化派发事件也不会触发回调；
 *  - 颜色值通过原生控件属性/`--bio-*` token 呈现，原语不写内联颜色。
 */
export function ColorInput(
  props: ColorInputProps,
  options?: PrimitiveOptions,
): ColorInputHandle {
  if (typeof props.label !== 'string' || props.label.trim() === '') {
    throw new TypeError('ColorInput: label 必填（取色器与十六进制输入需要可读名称）')
  }
  const runtime = createRuntime(options)
  const { doc } = runtime

  /** 当前已确认的颜色（小写 hex）；`null` 表示未设色。 */
  let current = normalizeColorInputValue(props.value)
  /** 文本框当前是否处于非法草稿状态（错误条据此显隐）。 */
  let invalid = false

  const state: ColorInputState = {
    label: props.label,
    pickerLabel: props.pickerLabel ?? null,
    hexLabel: props.hexLabel ?? null,
    placeholder: props.placeholder ?? '#RRGGBB',
    invalidMessage: props.invalidMessage ?? null,
    disabled: props.disabled === true,
    width: positivePx(props.width),
    className: props.className ?? '',
    onInput: props.onInput ?? null,
    onChange: props.onChange ?? null,
  }

  const element = makeElement(doc, 'div', 'bio-ui-color-input')
  element.setAttribute('role', 'group')
  addExtraClasses(element, state.className)

  const picker = makeElement(doc, 'input', 'bio-ui-color-input-picker')
  picker.type = 'color'

  const hexInput = TextInput(
    {
      value: current ?? '',
      ariaLabel: state.hexLabel ?? state.label,
      placeholder: state.placeholder,
      ...(state.width !== null ? { width: state.width } : {}),
      onInput: (raw) => handleHexInput(raw),
      onChange: () => handleHexCommit(),
    },
    options,
  )

  const errorElement = makeElement(doc, 'p', 'bio-ui-color-input-error')
  errorElement.setAttribute('role', 'alert')
  const errorIcon = makeElement(doc, 'span', 'bio-ui-color-input-error-icon')
  errorIcon.setAttribute('aria-hidden', 'true')
  errorIcon.textContent = '⚠'
  const errorText = makeElement(doc, 'span', 'bio-ui-color-input-error-text')
  errorElement.append(errorIcon, errorText)
  element.append(picker, hexInput.element, errorElement)

  const errorMessage = (): string =>
    state.invalidMessage ?? t('bio-ui.color-input.invalid')

  /** 同步文本框的标签/占位/宽度/禁用/非法态（`update` 与输入校验共用）。 */
  const syncHexInput = (): void => {
    hexInput.update({
      ariaLabel: state.hexLabel ?? state.label,
      placeholder: state.placeholder,
      width: state.width,
      disabled: state.disabled,
      invalid,
    })
  }

  const syncError = (): void => {
    errorElement.hidden = !invalid
    errorText.textContent = invalid ? errorMessage() : ''
    syncHexInput()
  }

  const syncLabels = (): void => {
    element.setAttribute('aria-label', state.label)
    picker.setAttribute('aria-label', state.pickerLabel ?? state.label)
  }

  const syncPickerDisabled = (): void => {
    picker.disabled = state.disabled
  }

  const syncPickerColor = (): void => {
    // `input[type=color]` 只接受 `#rrggbb`；当前没有颜色时保留浏览器/上次的
    // 值，不猜测一个替换色（用户随后选色仍会触发 input/change）。
    if (current !== null) picker.value = current
  }

  /**
   * 只有草稿与当前颜色不同（忽略大小写与首尾空白）时才写输入框，
   * 避免“用户输入 → onChange → 订阅回写”把光标/大小写改掉。
   */
  const syncDraft = (next: string): void => {
    const typed = hexInput.input.value
    if (typed === next) return
    if (next !== '' && typed.trim().toLowerCase() === next) return
    hexInput.update({ value: next })
  }

  function handleHexInput(raw: string): void {
    if (state.disabled) return
    state.onInput?.(raw)
    const normalized = normalizeColorInputValue(raw)
    if (normalized === null) {
      invalid = true
      syncError()
      return
    }
    const previous = current
    invalid = false
    current = normalized
    syncPickerColor()
    syncError()
    if (normalized !== previous) state.onChange?.(normalized)
  }

  function handleHexCommit(): void {
    if (state.disabled) return
    const normalized = normalizeColorInputValue(hexInput.input.value)
    if (normalized === null) {
      invalid = true
      syncError()
      return
    }
    const previous = current
    invalid = false
    current = normalized
    syncPickerColor()
    // 失焦/回车时把输入框规范成小写，去掉首尾空白；失焦后改文本不会跳光标。
    hexInput.update({ value: normalized })
    syncError()
    if (normalized !== previous) state.onChange?.(normalized)
  }

  function handlePicker(): void {
    if (state.disabled) return
    const normalized = normalizeColorInputValue(picker.value)
    if (normalized === null) return
    const previous = current
    invalid = false
    current = normalized
    syncDraft(normalized)
    syncError()
    if (normalized !== previous) state.onChange?.(normalized)
  }

  picker.addEventListener('input', handlePicker)
  picker.addEventListener('change', handlePicker)

  syncLabels()
  syncPickerDisabled()
  syncPickerColor()
  syncError()

  let destroyed = false

  return {
    element,
    input: hexInput.input,
    picker,
    update(patch: ColorInputUpdate): void {
      if (patch.label !== undefined) {
        if (patch.label.trim() === '') {
          throw new TypeError('ColorInput: label 不能为空（取色器与十六进制输入需要可读名称）')
        }
        state.label = patch.label
      }
      if (patch.pickerLabel !== undefined) state.pickerLabel = patch.pickerLabel
      if (patch.hexLabel !== undefined) state.hexLabel = patch.hexLabel
      if (patch.placeholder !== undefined) state.placeholder = patch.placeholder ?? ''
      if (patch.invalidMessage !== undefined) state.invalidMessage = patch.invalidMessage
      if (patch.disabled !== undefined) state.disabled = patch.disabled
      if (patch.width !== undefined) state.width = positivePx(patch.width)
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onInput !== undefined) state.onInput = patch.onInput
      if (patch.onChange !== undefined) state.onChange = patch.onChange
      if (patch.value !== undefined) {
        // 显式传入的值是权威的：原先为非法草稿或被清空时强制覆写；合法态仅在
        // 语义变化时写回，避免“输入大写 Hex → onChange → 订阅回写”打断光标与大小写。
        const wasInvalid = invalid
        current = normalizeColorInputValue(patch.value)
        invalid = false
        if (wasInvalid || current === null) {
          hexInput.update({ value: current ?? '' })
        } else {
          syncDraft(current)
        }
        syncPickerColor()
      }
      syncLabels()
      syncPickerDisabled()
      syncError()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      picker.removeEventListener('input', handlePicker)
      picker.removeEventListener('change', handlePicker)
      hexInput.destroy()
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── NumberInput（步进 / 单位后缀 / 校验） ─────────────────── */

/** {@link NumberInput} 的创建参数。 */
export interface NumberInputProps {
  readonly id?: string
  readonly name?: string
  readonly value?: number | string | null
  readonly min?: number
  readonly max?: number
  /** 步进值（步进按钮与 ↑/↓ 键）；缺省 1。 */
  readonly step?: number
  /** 显示精度（提交/失焦时格式化的小数位）；缺省保留输入值。 */
  readonly precision?: number
  /** 单位后缀（`m` / `mm` / `%` / `kN·m`）；只显示，不参与解析。 */
  readonly unit?: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly readOnly?: boolean
  /** 外部校验态（业务提交失败时标记红框）；本地校验会自动设置。 */
  readonly invalid?: boolean
  readonly ariaLabel?: string
  /** 是否渲染步进按钮；缺省 true。 */
  readonly stepper?: boolean
  /**
   * 数字输入框（**不含**单位后缀与步进按钮）的显式宽度（px）。
   *
   * 为什么只设输入框：单位与步进按钮是输入框的附属信息，如果按整行设宽，
   * "5 位数字 ≈ 56px"会把单位/步进一起算进去，导致同样 5 位数字在不同
   * 单位下宽度不一致。行内布局里 Field 的 `width` 应该留给无附属控件的
   * 输入；带单位/步进的数字用这里的 `width`。
   */
  readonly width?: number
  readonly className?: string
  readonly onInput?: (value: number | null, text: string) => void
  readonly onChange?: (value: number | null, text: string) => void
  /** 提交（Enter / 失焦 / 步进）：只在**没有校验错误**时触发。 */
  readonly onCommit?: (value: number | null) => void
}

/** {@link NumberInput.update} 的参数；`value: null` 清空。 */
export interface NumberInputUpdate {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly value?: number | string | null | undefined
  readonly min?: number | null | undefined
  readonly max?: number | null | undefined
  readonly step?: number | undefined
  readonly precision?: number | null | undefined
  readonly unit?: string | null | undefined
  readonly placeholder?: string | null | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly ariaLabel?: string | null | undefined
  readonly stepper?: boolean | undefined
  readonly width?: number | null | undefined
  readonly className?: string | undefined
  readonly onInput?: ((value: number | null, text: string) => void) | null | undefined
  readonly onChange?: ((value: number | null, text: string) => void) | null | undefined
  readonly onCommit?: ((value: number | null) => void) | null | undefined
}

export interface NumberInputHandle extends PrimitiveHandle {
  /** 真正的 `<input type="number">`（`Field` 关联、聚焦、读取原生值都用它）。 */
  readonly input: HTMLInputElement
  /** 单位后缀元素；没有 `unit` 时隐藏。 */
  readonly unit: HTMLElement
  /** 校验错误行（`role="alert"`）；没有错误时隐藏。 */
  readonly error: HTMLElement
  /** 当前解析出的数值；空/非法为 null。 */
  readonly value: number | null
  /** 当前校验错误文案；通过为 null。 */
  readonly message: string | null
  /** 外部设置值（不会触发回调）。 */
  setValue(value: number | string | null): void
  /** 外部设置错误文案（业务提交失败时）；传 null 清除。 */
  setError(message: string | null): void
  /** 按当前 text 重新校验并更新红框。 */
  validate(): boolean
  update(props: NumberInputUpdate): void
}

interface NumberInputState {
  min: number | null
  max: number | null
  step: number
  precision: number | null
  unit: string | null
  disabled: boolean
  readOnly: boolean
  invalid: boolean
  stepper: boolean
  width: number | null
  className: string
  onInput: ((value: number | null, text: string) => void) | null
  onChange: ((value: number | null, text: string) => void) | null
  onCommit: ((value: number | null) => void) | null
}

/**
 * 数字输入：步进按钮 + 单位后缀 + 就地校验。
 *
 * 为什么需要它而不是 `TextInput({ type: 'number' })`：业务里大量出现"数值 +
 * 单位"（K/L 系数、跨度 m、比例 1:100、D/C 限值 %）。用纯文本输入时，单位
 * 只能写进标签（`默认 Lx（m）`），校验只能等提交；用原生 number 又完全没有
 * 步进与错误语义。这里把三件事收在一起，且**不吞掉用户的非法输入**：输入
 * `abc` 不静默变 0，而是就地标红并说明原因。
 *
 * 键盘：↑/↓ 按 `step` 增减（阻止页面滚动）、Enter 提交、Esc 回到上一次提交值。
 * 无障碍：`aria-invalid` + `aria-describedby` 指向错误行；步进按钮有可读名称。
 */
export function NumberInput(
  props: NumberInputProps,
  options?: PrimitiveOptions,
): NumberInputHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: NumberInputState = {
    min: finiteOrNull(props.min),
    max: finiteOrNull(props.max),
    step: typeof props.step === 'number' && Number.isFinite(props.step) && props.step > 0 ? props.step : 1,
    precision: typeof props.precision === 'number' && Number.isFinite(props.precision) && props.precision >= 0
      ? Math.floor(props.precision)
      : null,
    unit: props.unit !== undefined && props.unit !== '' ? props.unit : null,
    disabled: props.disabled === true,
    readOnly: props.readOnly === true,
    invalid: props.invalid === true,
    stepper: props.stepper !== false,
    width: positivePx(props.width),
    className: props.className ?? '',
    onInput: props.onInput ?? null,
    onChange: props.onChange ?? null,
    onCommit: props.onCommit ?? null,
  }

  const element = makeElement(doc, 'div', 'bio-ui-number')
  const row = makeElement(doc, 'div', 'bio-ui-number-row')
  const input = makeElement(doc, 'input', 'bio-ui-number-control')
  input.type = 'number'
  input.setAttribute('inputmode', 'decimal')
  input.autocomplete = 'off'
  if (props.id !== undefined) input.id = props.id
  if (props.name !== undefined) input.name = props.name
  if (props.placeholder !== undefined) input.placeholder = props.placeholder
  if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)

  const unitElement = makeElement(doc, 'span', 'bio-ui-number-unit')
  unitElement.setAttribute('aria-hidden', 'true')
  const errorElement = makeElement(doc, 'p', 'bio-ui-number-error')
  errorElement.id = nextId('bio-ui-number-error')
  errorElement.setAttribute('role', 'alert')
  errorElement.hidden = true

  const steppers = makeElement(doc, 'div', 'bio-ui-number-steppers')
  const downButton = makeElement(doc, 'button', 'bio-ui-number-step')
  downButton.type = 'button'
  downButton.textContent = '−'
  downButton.setAttribute('aria-label', t('bio-ui.number.2'))
  const upButton = makeElement(doc, 'button', 'bio-ui-number-step')
  upButton.type = 'button'
  upButton.textContent = '+'
  upButton.setAttribute('aria-label', t('bio-ui.number.1'))
  steppers.append(downButton, upButton)

  row.append(input)
  if (state.unit !== null) row.append(unitElement)
  if (state.stepper) row.append(steppers)
  element.append(row, errorElement)
  addExtraClasses(element, state.className)

  let message: string | null = null
  /** 业务/外部校验错误：与本地解析错误分开，合法输入不该悄悄清掉它。 */
  let externalError: string | null = null
  let lastCommitted: string | null = null
  let destroyed = false

  const activeMessage = (): string | null => message ?? externalError

  const parse = (text: string): { value: number | null; error: string | null } => {
    const trimmed = text.trim()
    if (trimmed === '') return { value: null, error: null }
    const value = Number(trimmed)
    if (!Number.isFinite(value)) return { value: null, error: t('bio-ui.number.3') }
    if (state.min !== null && value < state.min) {
      return { value, error: t('bio-ui.number.4', { p0: String(state.min) }) }
    }
    if (state.max !== null && value > state.max) {
      return { value, error: t('bio-ui.number.5', { p0: String(state.max) }) }
    }
    return { value, error: null }
  }

  const format = (value: number | null): string => {
    if (value === null) return ''
    if (state.precision !== null) return value.toFixed(state.precision)
    return String(Number(value.toPrecision(12)))
  }

  const syncError = (): void => {
    const displayed = activeMessage()
    const invalid = state.invalid || displayed !== null
    element.classList.toggle('is-invalid', invalid)
    if (invalid) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
    errorElement.hidden = displayed === null || displayed === ''
    errorElement.textContent = displayed ?? ''
    if (errorElement.hidden) input.removeAttribute('aria-describedby')
    else input.setAttribute('aria-describedby', errorElement.id)
  }

  const syncUnit = (): void => {
    unitElement.textContent = state.unit ?? ''
    unitElement.hidden = state.unit === null
  }

  /**
   * 显式宽度：只钉住输入框本身，单位与步进按钮留在它右侧。
   *
   * 变量挂在根节点、规则写在样式表（`--bio-number-width`），这样
   * `update()` 不用重建节点；class 只在有宽度时出现，避免无谓地改变
   * 现有调用方的 flex 行为（缺省仍是 `flex: 1 1 auto` 撑满）。
   */
  const syncWidth = (): void => {
    const width = state.width
    element.classList.toggle('bio-ui-number--fixed', width !== null)
    if (width !== null) element.style.setProperty('--bio-number-width', `${width}px`)
    else element.style.removeProperty('--bio-number-width')
  }

  const syncStepper = (): void => {
    const show = state.stepper
    steppers.hidden = !show
    if (!show) return
    const parsed = parse(input.value).value
    const minBlocked = state.disabled || state.readOnly || (state.min !== null && parsed !== null && parsed <= state.min)
    const maxBlocked = state.disabled || state.readOnly || (state.max !== null && parsed !== null && parsed >= state.max)
    downButton.disabled = minBlocked
    upButton.disabled = maxBlocked
  }

  const syncDisabled = (): void => {
    input.disabled = state.disabled
    input.readOnly = state.readOnly
    element.classList.toggle('is-disabled', state.disabled)
    syncStepper()
  }

  const emitInput = (): void => {
    const parsed = parse(input.value)
    message = parsed.error
    syncError()
    state.onInput?.(parsed.value, input.value)
    syncStepper()
  }

  const commit = (): void => {
    const parsed = parse(input.value)
    message = state.invalid ? message : parsed.error
    syncError()
    if (message !== null) return
    if (state.precision !== null) input.value = format(parsed.value)
    lastCommitted = input.value
    // 提交的是**格式化后**的值：precision 2 时用户输入 1.2345 应提交 1.23，
    // 否则界面显示与业务收到的是两个数。
    state.onCommit?.(parse(input.value).value)
  }

  const step = (direction: 1 | -1): void => {
    if (state.disabled || state.readOnly) return
    const parsed = parse(input.value)
    if (parsed.error !== null) return
    let next = (parsed.value ?? 0) + direction * state.step
    if (state.min !== null) next = Math.max(state.min, next)
    if (state.max !== null) next = Math.min(state.max, next)
    // 浮点步进的 0.30000000000000004 问题：按 step 的小数位收一下。
    next = Number(next.toPrecision(12))
    // 已经在上/下限时再按同方向不产生"没有变化的变化"：否则业务会收到
    // 一次多余 input/change（也会把表单标记成已修改）。
    if (next === parsed.value) return
    input.value = format(next)
    message = null
    syncError()
    state.onInput?.(next, input.value)
    state.onChange?.(next, input.value)
    lastCommitted = input.value
    syncStepper()
    state.onCommit?.(next)
  }

  const handleInput = (): void => emitInput()
  const handleChange = (): void => {
    const parsed = parse(input.value)
    state.onChange?.(parsed.value, input.value)
  }
  const handleBlur = (): void => commit()
  const handleKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key === 'ArrowUp') {
      keyboard.preventDefault?.()
      step(1)
      return
    }
    if (keyboard.key === 'ArrowDown') {
      keyboard.preventDefault?.()
      step(-1)
      return
    }
    if (keyboard.key === 'Enter') {
      keyboard.preventDefault?.()
      commit()
      return
    }
    if (keyboard.key === 'Escape' && lastCommitted !== null) {
      input.value = lastCommitted
      message = null
      syncError()
      syncStepper()
    }
  }
  const handleDown = (): void => step(-1)
  const handleUp = (): void => step(1)

  input.addEventListener('input', handleInput)
  input.addEventListener('change', handleChange)
  input.addEventListener('blur', handleBlur)
  input.addEventListener('keydown', handleKeyDown)
  downButton.addEventListener('click', handleDown)
  upButton.addEventListener('click', handleUp)

  input.value = props.value === undefined || props.value === null ? '' : format(parse(String(props.value)).value)
  lastCommitted = input.value

  syncUnit()
  syncWidth()
  syncDisabled()
  syncError()
  syncStepper()

  return {
    element,
    input,
    unit: unitElement,
    error: errorElement,
    get value(): number | null {
      return parse(input.value).value
    },
    get message(): string | null {
      return activeMessage()
    },
    setValue(next: number | string | null): void {
      input.value = next === null ? '' : format(parse(String(next)).value)
      message = null
      lastCommitted = input.value
      syncError()
      syncStepper()
    },
    setError(text: string | null): void {
      externalError = text === null || text === '' ? null : text
      syncError()
    },
    validate(): boolean {
      const parsed = parse(input.value)
      message = parsed.error
      syncError()
      syncStepper()
      return activeMessage() === null && !state.invalid
    },
    update(patch: NumberInputUpdate): void {
      if (patch.id !== undefined) input.id = patch.id
      if (patch.name !== undefined) input.name = patch.name
      if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) input.removeAttribute('aria-label')
        else input.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.min !== undefined) state.min = finiteOrNull(patch.min)
      if (patch.max !== undefined) state.max = finiteOrNull(patch.max)
      if (patch.step !== undefined && Number.isFinite(patch.step) && patch.step > 0) state.step = patch.step
      if (patch.precision !== undefined) {
        state.precision = typeof patch.precision === 'number' && Number.isFinite(patch.precision) && patch.precision >= 0
          ? Math.floor(patch.precision)
          : null
      }
      if (patch.unit !== undefined) state.unit = patch.unit === null || patch.unit === '' ? null : patch.unit
      if (patch.disabled !== undefined) state.disabled = patch.disabled
      if (patch.readOnly !== undefined) state.readOnly = patch.readOnly
      if (patch.invalid !== undefined) state.invalid = patch.invalid
      if (patch.stepper !== undefined) state.stepper = patch.stepper
      if (patch.width !== undefined) {
        state.width = positivePx(patch.width)
        syncWidth()
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onInput !== undefined) state.onInput = patch.onInput
      if (patch.onChange !== undefined) state.onChange = patch.onChange
      if (patch.onCommit !== undefined) state.onCommit = patch.onCommit
      if (patch.value !== undefined) {
        input.value = patch.value === null ? '' : format(parse(String(patch.value)).value)
        message = null
        lastCommitted = input.value
      }
      // 步进按钮常驻 DOM，只切 hidden：重建会丢焦点，也违背 update 的稳定契约。
      syncUnit()
      syncDisabled()
      syncError()
      syncStepper()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      input.removeEventListener('input', handleInput)
      input.removeEventListener('change', handleChange)
      input.removeEventListener('blur', handleBlur)
      input.removeEventListener('keydown', handleKeyDown)
      downButton.removeEventListener('click', handleDown)
      upButton.removeEventListener('click', handleUp)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/* ── SearchBox ────────────────────────────────────────────── */

/** {@link SearchBox} 的创建参数。 */
export interface SearchBoxProps {
  readonly id?: string
  readonly name?: string
  readonly value?: string
  readonly placeholder?: string
  readonly ariaLabel?: string
  readonly disabled?: boolean
  readonly className?: string
  readonly onInput?: (value: string) => void
  /** Enter 或点右侧搜索图标时触发。 */
  readonly onSearch?: (value: string) => void
  /** 点清空按钮 / 按 Esc 清空时触发（在 `onInput('')` 之后）。 */
  readonly onClear?: () => void
}

/** {@link SearchBox.update} 的参数；`value: null` 清空。 */
export interface SearchBoxUpdate {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly value?: string | null | undefined
  readonly placeholder?: string | null | undefined
  readonly ariaLabel?: string | null | undefined
  readonly disabled?: boolean | undefined
  readonly className?: string | undefined
  readonly onInput?: ((value: string) => void) | null | undefined
  readonly onSearch?: ((value: string) => void) | null | undefined
  readonly onClear?: (() => void) | null | undefined
}

export interface SearchBoxHandle extends PrimitiveHandle {
  readonly input: HTMLInputElement
  readonly clearButton: HTMLButtonElement
  readonly value: string
  setValue(value: string | null): void
  update(props: SearchBoxUpdate): void
}

/**
 * 搜索框：放大镜前缀 + 一键清空 + Enter 提交。
 *
 * 与 `TextInput` 的差别不是外观，而是**语义**：`type="search"` 让移动端键盘
 * 出现"搜索"键，清空按钮只在有内容时出现，Esc 清空而不是关掉外层窗口。
 * 3D 浏览器此前用裸 `input[type=search]` 自己拼这段逻辑，迁移后行为一致。
 */
export function SearchBox(
  props: SearchBoxProps,
  options?: PrimitiveOptions,
): SearchBoxHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state = {
    disabled: props.disabled === true,
    className: props.className ?? '',
    onInput: props.onInput ?? null,
    onSearch: props.onSearch ?? null,
    onClear: props.onClear ?? null,
  }

  const element = makeElement(doc, 'div', 'bio-ui-search')
  const icon = makeElement(doc, 'span', 'bio-ui-search-icon')
  icon.setAttribute('aria-hidden', 'true')
  icon.textContent = '⌕'
  const input = makeElement(doc, 'input', 'bio-ui-search-input')
  input.type = 'search'
  input.autocomplete = 'off'
  input.spellcheck = false
  if (props.id !== undefined) input.id = props.id
  if (props.name !== undefined) input.name = props.name
  if (props.placeholder !== undefined) input.placeholder = props.placeholder
  input.setAttribute('aria-label', props.ariaLabel ?? t('bio-ui.search.1'))
  const clearButton = makeElement(doc, 'button', 'bio-ui-search-clear')
  clearButton.type = 'button'
  clearButton.setAttribute('aria-label', t('bio-ui.search.2'))
  clearButton.textContent = '✕'
  clearButton.hidden = true

  element.append(icon, input, clearButton)
  addExtraClasses(element, state.className)

  const sync = (): void => {
    const hasValue = input.value !== ''
    element.classList.toggle('has-value', hasValue)
    clearButton.hidden = !hasValue
    clearButton.disabled = state.disabled
    input.disabled = state.disabled
    element.classList.toggle('is-disabled', state.disabled)
  }

  const emit = (): void => {
    sync()
    state.onInput?.(input.value)
  }

  const search = (): void => {
    sync()
    state.onSearch?.(input.value)
  }

  const clear = (): void => {
    if (input.value === '') return
    input.value = ''
    sync()
    state.onInput?.('')
    input.focus()
    state.onClear?.()
  }

  const handleInput = (): void => emit()
  const handleKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key === 'Enter') {
      keyboard.preventDefault?.()
      search()
      return
    }
    if (keyboard.key === 'Escape') {
      keyboard.preventDefault?.()
      clear()
    }
  }
  const handleClear = (): void => clear()

  input.addEventListener('input', handleInput)
  input.addEventListener('keydown', handleKeyDown)
  clearButton.addEventListener('click', handleClear)

  input.value = props.value ?? ''
  sync()
  let destroyed = false

  return {
    element,
    input,
    clearButton,
    get value(): string {
      return input.value
    },
    setValue(value: string | null): void {
      input.value = value ?? ''
      sync()
    },
    update(patch: SearchBoxUpdate): void {
      if (patch.id !== undefined) input.id = patch.id
      if (patch.name !== undefined) input.name = patch.name
      if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
      if (patch.ariaLabel !== undefined) {
        input.setAttribute('aria-label', patch.ariaLabel ?? t('bio-ui.search.1'))
      }
      if (patch.disabled !== undefined) state.disabled = patch.disabled
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onInput !== undefined) state.onInput = patch.onInput
      if (patch.onSearch !== undefined) state.onSearch = patch.onSearch
      if (patch.onClear !== undefined) state.onClear = patch.onClear
      if (patch.value !== undefined) input.value = patch.value ?? ''
      sync()
    },
    destroy(): void {
      // 幂等：面板卸载与外壳销毁可能各调一次；重复 dispose 样式引用会让
      // `injectStylesOnce` 的计数变负，别的实例的样式被提前摘掉（P324 A7）。
      if (destroyed) return
      destroyed = true
      input.removeEventListener('input', handleInput)
      input.removeEventListener('keydown', handleKeyDown)
      clearButton.removeEventListener('click', handleClear)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── Select ───────────────────────────────────────────────── */

/** 下拉选项。 */
export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

/** {@link Select} 的创建参数。 */
export interface SelectProps {
  readonly options?: readonly SelectOption[]
  readonly value?: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly invalid?: boolean
  readonly id?: string
  readonly name?: string
  readonly ariaLabel?: string
  /**
   * 显式宽度（px）。缺省保持 `width:100%`（撑满所在列/字段槽）；
   * 行内布局与"按内容宽"的表单必须给值，否则下拉会占满整行。
   */
  readonly width?: number
  readonly className?: string
  readonly onChange?: (value: string) => void
}

/** {@link Select.update} 的参数。 */
export interface SelectUpdate {
  readonly options?: readonly SelectOption[] | undefined
  readonly value?: string | null | undefined
  readonly placeholder?: string | null | undefined
  readonly disabled?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly ariaLabel?: string | null | undefined
  readonly width?: number | null | undefined
  readonly className?: string | undefined
  readonly onChange?: ((value: string) => void) | null | undefined
}

export interface SelectHandle extends PrimitiveHandle<HTMLSelectElement> {
  update(props: SelectUpdate): void
}

interface SelectState {
  options: readonly SelectOption[]
  value: string | null
  placeholder: string | null
  disabled: boolean
  invalid: boolean
  width: number | null
  className: string
  onChange: ((value: string) => void) | null
}

/**
 * 原生 `<select>`（值是表单权威）。外壳安装 `ListboxSelect` 后，弹出层也走
 * 设计系统的自绘 listbox；这里不改变根节点类型，避免破坏调用方的原生 API。
 */
export function Select(props: SelectProps, options?: PrimitiveOptions): SelectHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: SelectState = {
    options: props.options ?? [],
    value: props.value ?? null,
    placeholder: props.placeholder ?? null,
    disabled: props.disabled === true,
    invalid: props.invalid === true,
    width: positivePx(props.width),
    className: props.className ?? '',
    onChange: props.onChange ?? null,
  }

  const element = makeElement(doc, 'select', 'bio-ui-select')
  if (props.id !== undefined) element.id = props.id
  if (props.name !== undefined) element.name = props.name
  if (props.ariaLabel !== undefined) element.setAttribute('aria-label', props.ariaLabel)
  element.disabled = state.disabled
  addExtraClasses(element, state.className)

  const applyValue = (): void => {
    if (state.value !== null) element.value = state.value
    else if (state.placeholder !== null) element.value = ''
  }

  const renderOptions = (): void => {
    clearChildren(element)
    if (state.placeholder !== null) {
      const placeholder = makeElement(doc, 'option')
      placeholder.value = ''
      placeholder.textContent = state.placeholder
      placeholder.disabled = true
      element.append(placeholder)
    }
    for (const item of state.options) {
      const option = makeElement(doc, 'option')
      option.value = item.value
      option.textContent = item.label
      if (item.disabled === true) option.disabled = true
      element.append(option)
    }
    applyValue()
  }

  const syncInvalid = (): void => {
    element.classList.toggle('is-invalid', state.invalid)
    if (state.invalid) element.setAttribute('aria-invalid', 'true')
    else element.removeAttribute('aria-invalid')
  }

  /** 显式宽度写在原生 select 上：它本身就是控件根节点，无需外层容器。 */
  const syncWidth = (): void => {
    const width = state.width
    if (width === null) element.style.removeProperty('width')
    else element.style.setProperty('width', `${width}px`)
  }

  const handleChange = (): void => {
    state.onChange?.(element.value)
  }
  element.addEventListener('change', handleChange)

  renderOptions()
  syncInvalid()
  syncWidth()

  let destroyed = false

  return {
    element,
    update(patch: SelectUpdate): void {
      if (patch.options !== undefined && patch.options !== state.options) {
        state.options = patch.options
        renderOptions()
      }
      if (patch.placeholder !== undefined && patch.placeholder !== state.placeholder) {
        state.placeholder = patch.placeholder
        renderOptions()
      }
      if (patch.value !== undefined) {
        state.value = patch.value
        applyValue()
      }
      if (patch.disabled !== undefined) {
        state.disabled = patch.disabled
        element.disabled = patch.disabled
      }
      if (patch.invalid !== undefined) {
        state.invalid = patch.invalid
        syncInvalid()
      }
      if (patch.id !== undefined) element.id = patch.id
      if (patch.name !== undefined) element.name = patch.name
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) element.removeAttribute('aria-label')
        else element.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.width !== undefined) {
        state.width = positivePx(patch.width)
        syncWidth()
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onChange !== undefined) state.onChange = patch.onChange
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('change', handleChange)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── Checkbox / Switch ────────────────────────────────────── */

/** {@link Checkbox} 的创建参数。 */
export interface CheckboxProps {
  readonly checked?: boolean
  readonly label?: string
  readonly id?: string
  readonly name?: string
  readonly disabled?: boolean
  readonly ariaLabel?: string
  readonly className?: string
  readonly onChange?: (checked: boolean) => void
}

/** {@link Checkbox.update} 的参数。 */
export interface CheckboxUpdate {
  readonly checked?: boolean | undefined
  readonly label?: string | undefined
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly disabled?: boolean | undefined
  readonly ariaLabel?: string | null | undefined
  readonly className?: string | undefined
  readonly onChange?: ((checked: boolean) => void) | null | undefined
}

export interface CheckboxHandle extends PrimitiveHandle<HTMLLabelElement> {
  /** 原生复选框（16×16，自定义外观由 CSS 完成）。 */
  readonly input: HTMLInputElement
  update(props: CheckboxUpdate): void
}

interface CheckboxState {
  checked: boolean
  label: string
  disabled: boolean
  className: string
  onChange: ((checked: boolean) => void) | null
}

/** 自定义 16×16 复选框；label 包住 input，点文字也能切换。 */
export function Checkbox(
  props: CheckboxProps,
  options?: PrimitiveOptions,
): CheckboxHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: CheckboxState = {
    checked: props.checked === true,
    label: props.label ?? '',
    disabled: props.disabled === true,
    className: props.className ?? '',
    onChange: props.onChange ?? null,
  }

  const element = makeElement(doc, 'label', 'bio-ui-checkbox')
  const input = makeElement(doc, 'input', 'bio-ui-checkbox-input')
  input.type = 'checkbox'
  input.checked = state.checked
  if (props.id !== undefined) input.id = props.id
  if (props.name !== undefined) input.name = props.name
  if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)
  const text = makeElement(doc, 'span', 'bio-ui-checkbox-text')
  text.textContent = state.label
  element.append(input, text)
  addExtraClasses(element, state.className)

  const syncDisabled = (): void => {
    input.disabled = state.disabled
    element.classList.toggle('is-disabled', state.disabled)
  }

  const syncLabel = (): void => {
    text.hidden = state.label === ''
    text.textContent = state.label
  }

  const handleChange = (): void => {
    state.checked = input.checked
    state.onChange?.(input.checked)
  }
  input.addEventListener('change', handleChange)

  syncDisabled()
  syncLabel()

  let destroyed = false

  return {
    element,
    input,
    update(patch: CheckboxUpdate): void {
      if (patch.checked !== undefined) {
        state.checked = patch.checked
        input.checked = patch.checked
      }
      if (patch.label !== undefined) {
        state.label = patch.label
        syncLabel()
      }
      if (patch.id !== undefined) input.id = patch.id
      if (patch.name !== undefined) input.name = patch.name
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) input.removeAttribute('aria-label')
        else input.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.disabled !== undefined) {
        state.disabled = patch.disabled
        syncDisabled()
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onChange !== undefined) state.onChange = patch.onChange
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      input.removeEventListener('change', handleChange)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/** {@link Switch} 的创建参数。 */
export interface SwitchProps {
  readonly checked?: boolean
  readonly label?: string
  readonly disabled?: boolean
  readonly ariaLabel?: string
  readonly className?: string
  readonly onChange?: (checked: boolean) => void
}

/** {@link Switch.update} 的参数。 */
export interface SwitchUpdate {
  readonly checked?: boolean | undefined
  readonly label?: string | undefined
  readonly disabled?: boolean | undefined
  readonly ariaLabel?: string | null | undefined
  readonly className?: string | undefined
  readonly onChange?: ((checked: boolean) => void) | null | undefined
}

export interface SwitchHandle extends PrimitiveHandle<HTMLButtonElement> {
  update(props: SwitchUpdate): void
}

interface SwitchState {
  checked: boolean
  label: string
  disabled: boolean
  className: string
  onChange: ((checked: boolean) => void) | null
}

/**
 * 开关（`role="switch"` + `aria-checked`）。
 *
 * 自己翻转状态再回调：不依赖调用方回写 `update()`，因此单独使用（例如
 * UI-kit 预览页）也能工作；受控用法下父组件回写同值 `checked` 是幂等的。
 */
export function Switch(props: SwitchProps, options?: PrimitiveOptions): SwitchHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: SwitchState = {
    checked: props.checked === true,
    label: props.label ?? '',
    disabled: props.disabled === true,
    className: props.className ?? '',
    onChange: props.onChange ?? null,
  }

  const element = makeElement(doc, 'button', 'bio-ui-switch')
  element.type = 'button'
  element.setAttribute('role', 'switch')
  if (props.ariaLabel !== undefined) element.setAttribute('aria-label', props.ariaLabel)
  const track = makeElement(doc, 'span', 'bio-ui-switch-track')
  track.setAttribute('aria-hidden', 'true')
  const thumb = makeElement(doc, 'span', 'bio-ui-switch-thumb')
  track.append(thumb)
  const text = makeElement(doc, 'span', 'bio-ui-switch-text')
  text.textContent = state.label
  element.append(track, text)
  addExtraClasses(element, state.className)

  const syncChecked = (): void => {
    element.setAttribute('aria-checked', state.checked ? 'true' : 'false')
  }

  const syncDisabled = (): void => {
    element.disabled = state.disabled
  }

  const syncLabel = (): void => {
    text.hidden = state.label === ''
    text.textContent = state.label
  }

  const handleClick = (): void => {
    if (state.disabled) return
    state.checked = !state.checked
    syncChecked()
    state.onChange?.(state.checked)
  }
  element.addEventListener('click', handleClick)

  syncChecked()
  syncDisabled()
  syncLabel()

  let destroyed = false

  return {
    element,
    update(patch: SwitchUpdate): void {
      if (patch.checked !== undefined) {
        state.checked = patch.checked
        syncChecked()
      }
      if (patch.label !== undefined) {
        state.label = patch.label
        syncLabel()
      }
      if (patch.disabled !== undefined) {
        state.disabled = patch.disabled
        syncDisabled()
      }
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) element.removeAttribute('aria-label')
        else element.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.onChange !== undefined) state.onChange = patch.onChange
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('click', handleClick)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── Card / Section ───────────────────────────────────────── */

/** 卡片内边距档位。 */
export type CardPadding = 'none' | 'sm' | 'md'

/** {@link Card} 的创建参数。 */
export interface CardProps {
  readonly title?: string
  readonly description?: string
  readonly actions?: HTMLElement | readonly HTMLElement[]
  readonly children?: HTMLElement | readonly HTMLElement[]
  readonly padding?: CardPadding
  readonly className?: string
}

/** {@link Card.update} 的参数；`title`/`description`/`actions` 传 `null` 清除。 */
export interface CardUpdate {
  readonly title?: string | null | undefined
  readonly description?: string | null | undefined
  readonly actions?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly children?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly padding?: CardPadding | undefined
  readonly className?: string | undefined
}

export interface CardHandle extends PrimitiveHandle {
  /** 正文容器（追加内容用；`update({ children })` 会整体替换）。 */
  readonly body: HTMLElement
  update(props: CardUpdate): void
}

interface CardState {
  title: string | null
  description: string | null
  actions: readonly HTMLElement[]
  children: readonly HTMLElement[]
  padding: CardPadding
  className: string
}

/** 卡片：标题/描述/操作区可缺省，正文由调用方填。 */
export function Card(props: CardProps, options?: PrimitiveOptions): CardHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: CardState = {
    title: props.title ?? null,
    description: props.description ?? null,
    actions: toNodeList(props.actions),
    children: toNodeList(props.children),
    padding: props.padding ?? 'md',
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'div', 'bio-ui-card')
  element.classList.add(`bio-ui-card--pad-${state.padding}`)
  addExtraClasses(element, state.className)

  const head = makeElement(doc, 'div', 'bio-ui-card-head')
  const heading = makeElement(doc, 'div', 'bio-ui-card-heading')
  const titleElement = makeElement(doc, 'h3', 'bio-ui-card-title')
  const descElement = makeElement(doc, 'p', 'bio-ui-card-desc')
  const actionsElement = makeElement(doc, 'div', 'bio-ui-card-actions')
  heading.append(titleElement, descElement)
  head.append(heading, actionsElement)
  const body = makeElement(doc, 'div', 'bio-ui-card-body')
  element.append(head, body)

  const syncHead = (): void => {
    titleElement.hidden = state.title === null || state.title === ''
    titleElement.textContent = state.title ?? ''
    descElement.hidden = state.description === null || state.description === ''
    descElement.textContent = state.description ?? ''
    head.hidden = titleElement.hidden && descElement.hidden && state.actions.length === 0
  }

  setNodes(actionsElement, state.actions)
  setNodes(body, state.children)
  syncHead()

  let destroyed = false

  return {
    element,
    body,
    update(patch: CardUpdate): void {
      if (patch.title !== undefined) state.title = patch.title
      if (patch.description !== undefined) state.description = patch.description
      if (patch.actions !== undefined) {
        state.actions = toNodeList(patch.actions)
        setNodes(actionsElement, state.actions)
      }
      if (patch.children !== undefined) {
        state.children = toNodeList(patch.children)
        setNodes(body, state.children)
      }
      if (patch.padding !== undefined) {
        swapModifier(element, state.padding, patch.padding, (value) => `bio-ui-card--pad-${value}`)
        state.padding = patch.padding
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      syncHead()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/** {@link Section} 的创建参数。 */
export interface SectionProps {
  readonly title: string
  readonly description?: string
  readonly children?: HTMLElement | readonly HTMLElement[]
  readonly className?: string
  readonly density?: SectionDensity
}

/** {@link Section.update} 的参数。 */
export interface SectionUpdate {
  readonly title?: string | undefined
  readonly description?: string | null | undefined
  readonly children?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly className?: string | undefined
  readonly density?: SectionDensity | undefined
}

/**
 * 分区的纵向密度。
 *
 * `compact` 只收紧标题到正文的间距（8px），不改变正文内部的行距；组与组
 * 之间仍由父容器控制。表单分组里组间距应大于标题到正文的间距，否则标题
 * 看起来会属于上一组。
 */
export type SectionDensity = 'default' | 'compact'

export interface SectionHandle extends PrimitiveHandle {
  readonly body: HTMLElement
  update(props: SectionUpdate): void
}

interface SectionState {
  title: string
  description: string | null
  children: readonly HTMLElement[]
  className: string
  density: SectionDensity
}

/** 分区：标题 + 描述 + 内容，用于设置页/面板分组。 */
export function Section(
  props: SectionProps,
  options?: PrimitiveOptions,
): SectionHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: SectionState = {
    title: props.title,
    description: props.description ?? null,
    children: toNodeList(props.children),
    className: props.className ?? '',
    density: props.density ?? 'default',
  }

  const element = makeElement(doc, 'section', 'bio-ui-section')
  addExtraClasses(element, state.className)
  element.classList.toggle('bio-ui-section--compact', state.density === 'compact')
  const head = makeElement(doc, 'div', 'bio-ui-section-head')
  const titleElement = makeElement(doc, 'h2', 'bio-ui-section-title')
  titleElement.textContent = state.title
  const descElement = makeElement(doc, 'p', 'bio-ui-section-desc')
  head.append(titleElement, descElement)
  const body = makeElement(doc, 'div', 'bio-ui-section-body')
  element.append(head, body)

  const syncDescription = (): void => {
    descElement.hidden = state.description === null || state.description === ''
    descElement.textContent = state.description ?? ''
  }

  setNodes(body, state.children)
  syncDescription()

  let destroyed = false

  return {
    element,
    body,
    update(patch: SectionUpdate): void {
      if (patch.title !== undefined) {
        state.title = patch.title
        titleElement.textContent = patch.title
      }
      if (patch.description !== undefined) {
        state.description = patch.description
        syncDescription()
      }
      if (patch.children !== undefined) {
        state.children = toNodeList(patch.children)
        setNodes(body, state.children)
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.density !== undefined) {
        state.density = patch.density
        element.classList.toggle('bio-ui-section--compact', state.density === 'compact')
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

/* ── StatusChip ───────────────────────────────────────────── */

/** 状态色调。 */
export type StatusTone = 'ok' | 'warn' | 'error' | 'info' | 'muted'

/** {@link StatusChip} 的创建参数。 */
export interface StatusChipProps {
  readonly text: string
  readonly tone?: StatusTone
  readonly icon?: string
  readonly title?: string
  readonly className?: string
}

/** {@link StatusChip.update} 的参数。 */
export interface StatusChipUpdate {
  readonly text?: string | undefined
  readonly tone?: StatusTone | undefined
  readonly icon?: string | null | undefined
  readonly title?: string | null | undefined
  readonly className?: string | undefined
}

export interface StatusChipHandle extends PrimitiveHandle {
  update(props: StatusChipUpdate): void
}

interface StatusChipState {
  text: string
  tone: StatusTone
  icon: string | null
  title: string | null
  className: string
}

/** 状态 chip（求解状态/配置状态）；色调只表达语义，不改结构。 */
export function StatusChip(
  props: StatusChipProps,
  options?: PrimitiveOptions,
): StatusChipHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: StatusChipState = {
    text: props.text,
    tone: props.tone ?? 'muted',
    icon: props.icon ?? null,
    title: props.title ?? null,
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'span', 'bio-ui-chip')
  element.classList.add(`bio-ui-chip--${state.tone}`)
  addExtraClasses(element, state.className)
  const iconElement = makeElement(doc, 'span', 'bio-ui-chip-icon')
  iconElement.setAttribute('aria-hidden', 'true')
  const textElement = makeElement(doc, 'span', 'bio-ui-chip-text')
  textElement.textContent = state.text
  element.append(iconElement, textElement)

  const syncIcon = (): void => {
    const visible = state.icon !== null && state.icon !== ''
    iconElement.hidden = !visible
    if (visible) iconElement.textContent = state.icon
  }

  const syncTitle = (): void => {
    if (state.title === null || state.title === '') element.removeAttribute('title')
    else element.setAttribute('title', state.title)
  }

  syncIcon()
  syncTitle()

  let destroyed = false

  return {
    element,
    update(patch: StatusChipUpdate): void {
      if (patch.text !== undefined) {
        state.text = patch.text
        textElement.textContent = patch.text
      }
      if (patch.tone !== undefined) {
        swapModifier(element, state.tone, patch.tone, (value) => `bio-ui-chip--${value}`)
        state.tone = patch.tone
      }
      if (patch.icon !== undefined) {
        state.icon = patch.icon
        syncIcon()
      }
      if (patch.title !== undefined) {
        state.title = patch.title
        syncTitle()
      }
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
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

/* ── FormRow ──────────────────────────────────────────────── */

/** {@link FormRow} 的创建参数：横向布局（设置页与"定义/设置"类对话框用）。 */
export interface FormRowProps {
  readonly label: string
  readonly hint?: string
  /** 字段说明（标签后的「?」按钮 + tooltip）；语义与 `Field.help` 相同。 */
  readonly help?: string
  readonly htmlFor?: string
  readonly control?: HTMLElement | null
  readonly children?: readonly HTMLElement[] | null
  readonly required?: boolean
  readonly disabled?: boolean
  /**
   * 标签列固定宽（px）。同一组行传同一个值，控件左边缘才对得齐；
   * 缺省按内容宽（短标签的长控件会形成锯齿）。
   */
  readonly labelWidth?: number
  /**
   * 控件列宽（px）。缺省 auto（由控件自身宽度决定）。
   *
   * 与 `Field.width` 同一口径：按预期内容给宽，不要默认填满；具体的
   * `TextInput`/`NumberInput`/`Select` 还各自有 `width`，两者任选一处即可
   * （同时给时控件自身的 width 优先，因为它在内层）。
   */
  readonly width?: number
  readonly className?: string
}

/** {@link FormRow.update} 的参数。 */
export interface FormRowUpdate {
  readonly label?: string | undefined
  readonly hint?: string | null | undefined
  readonly help?: string | null | undefined
  readonly htmlFor?: string | undefined
  readonly control?: HTMLElement | null | undefined
  readonly children?: readonly HTMLElement[] | null | undefined
  readonly required?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly labelWidth?: number | null | undefined
  readonly width?: number | null | undefined
  readonly className?: string | undefined
}

export interface FormRowHandle extends PrimitiveHandle {
  readonly controlSlot: HTMLElement
  /** 当前「?」按钮；没有 `help` 时为 `null`。 */
  readonly helpButton: HTMLButtonElement | null
  /** 当前 help 的 tooltip 句柄；没有 `help` 时为 `null`。 */
  readonly helpTooltip: TooltipHandle | null
  update(props: FormRowUpdate): void
}

interface FormRowState {
  label: string
  hint: string | null
  help: string | null
  htmlFor: string
  controls: readonly HTMLElement[]
  required: boolean
  disabled: boolean
  labelWidth: number | null
  width: number | null
  className: string
}

/**
 * 行式表单项：label（含 hint）在左、控件右对齐。
 *
 * 与 {@link Field} 的分工：Field 是**纵向**（label 置顶，用于表单列/对话框），
 * FormRow 是**横向两列**（用于设置页的"标签 + 右对齐控件"行）。
 */
export function FormRow(
  props: FormRowProps,
  options?: PrimitiveOptions,
): FormRowHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const controls = toNodeList([
    ...(props.control != null ? [props.control] : []),
    ...(props.children ?? []),
  ])
  const state: FormRowState = {
    label: props.label,
    hint: props.hint ?? null,
    help: props.help !== undefined && props.help !== '' ? props.help : null,
    htmlFor: props.htmlFor ?? '',
    controls,
    required: props.required === true,
    disabled: props.disabled === true,
    labelWidth: positivePx(props.labelWidth),
    width: positivePx(props.width),
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'div', 'bio-ui-form-row')
  addExtraClasses(element, state.className)
  const textBlock = makeElement(doc, 'div', 'bio-ui-form-row-text')
  const labelElement = makeElement(doc, 'label', 'bio-ui-form-row-label')
  const labelText = makeElement(doc, 'span')
  labelText.textContent = state.label
  const requiredMark = makeElement(doc, 'span', 'bio-ui-form-row-label-required')
  requiredMark.setAttribute('aria-hidden', 'true')
  requiredMark.textContent = '*'
  const help = createHelpControl(doc, 'bio-ui-form-row-help')
  labelElement.append(labelText, requiredMark, help.button)
  const hintElement = makeElement(doc, 'span', 'bio-ui-form-row-hint')
  hintElement.id = nextId('bio-ui-form-hint')
  textBlock.append(labelElement, hintElement)
  const controlSlot = makeElement(doc, 'div', 'bio-ui-form-row-control')
  element.append(textBlock, controlSlot)

  let described: HTMLElement | null = null

  const syncSizing = (): void => {
    const labelWidth = state.labelWidth
    element.classList.toggle('bio-ui-form-row--fixed-label', labelWidth !== null)
    if (labelWidth !== null) element.style.setProperty('--bio-form-label-width', `${labelWidth}px`)
    else element.style.removeProperty('--bio-form-label-width')
    const width = state.width
    if (width !== null) element.style.setProperty('--bio-form-width', `${width}px`)
    else element.style.removeProperty('--bio-form-width')
  }

  const sync = (): void => {
    labelText.textContent = state.label
    requiredMark.hidden = !state.required
    hintElement.hidden = state.hint === null || state.hint === ''
    hintElement.textContent = state.hint ?? ''
    help.setText(state.help)
    element.classList.toggle('is-disabled', state.disabled)

    const firstControl = state.controls[0] ?? null
    const first = firstControl === null ? null : findLabelable(firstControl)
    let forId = state.htmlFor
    if (forId === '' && first !== null) {
      if (first.id === '') first.id = nextId('bio-ui-form-control')
      forId = first.id
    }
    if (forId === '') labelElement.removeAttribute('for')
    else labelElement.setAttribute('for', forId)

    if (described !== null) described.removeAttribute('aria-describedby')
    described = null
    if (first !== null && !hintElement.hidden) {
      first.setAttribute('aria-describedby', hintElement.id)
      described = first
    }
  }

  const renderControls = (): void => {
    if (described !== null) described.removeAttribute('aria-describedby')
    described = null
    clearChildren(controlSlot)
    for (const control of state.controls) controlSlot.append(control)
  }

  renderControls()
  sync()
  syncSizing()

  let destroyed = false

  return {
    element,
    controlSlot,
    get helpButton(): HTMLButtonElement | null {
      return state.help === null ? null : help.button
    },
    get helpTooltip(): TooltipHandle | null {
      return state.help === null ? null : help.tooltip
    },
    update(patch: FormRowUpdate): void {
      if (patch.label !== undefined) state.label = patch.label
      if (patch.hint !== undefined) state.hint = patch.hint
      if (patch.help !== undefined) {
        state.help = patch.help === null || patch.help === '' ? null : patch.help
      }
      if (patch.htmlFor !== undefined) state.htmlFor = patch.htmlFor
      if (patch.required !== undefined) state.required = patch.required
      if (patch.disabled !== undefined) state.disabled = patch.disabled
      if (patch.labelWidth !== undefined) state.labelWidth = positivePx(patch.labelWidth)
      if (patch.width !== undefined) state.width = positivePx(patch.width)
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      if (patch.control !== undefined || patch.children !== undefined) {
        const control = patch.control !== undefined ? patch.control : state.controls[0] ?? null
        const children = patch.children ?? []
        state.controls = toNodeList([
          ...(control !== null ? [control] : []),
          ...children,
        ])
        renderControls()
      }
      sync()
      syncSizing()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      help.destroy()
      if (described !== null) described.removeAttribute('aria-describedby')
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── FormGrid ─────────────────────────────────────────────── */

/** 表单网格的密度。 */
export type FormGridDensity = 'default' | 'compact'

/** {@link FormGrid} 的创建参数。 */
export interface FormGridProps {
  readonly children?: HTMLElement | readonly HTMLElement[]
  /** 列数（1–4），缺省 2。 */
  readonly columns?: number
  /**
   * `compact`：标签列统一按 `labelWidth` 对齐，行高与控件高取
   * `--bio-control-sm`，用于「定义 / 设置」类对话框的密集参数区。
   */
  readonly density?: FormGridDensity
  /**
   * 标签列固定宽（px）。不传则按内容宽；同一网格传同一个值，列内控件
   * 左边缘才对得齐。不要在新组件里替调用方写死宽度，长标签/英文会截断。
   */
  readonly labelWidth?: number
  readonly className?: string
}

/** {@link FormGrid.update} 的参数。 */
export interface FormGridUpdate {
  readonly children?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly columns?: number | undefined
  readonly density?: FormGridDensity | undefined
  readonly labelWidth?: number | null | undefined
  readonly className?: string | undefined
}

export interface FormGridHandle extends PrimitiveHandle {
  update(props: FormGridUpdate): void
}

interface FormGridState {
  children: readonly HTMLElement[]
  columns: number
  density: FormGridDensity
  labelWidth: number | null
  className: string
}

function normalizeFormGridColumns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 2
  return Math.min(4, Math.max(1, Math.floor(value)))
}

/** 双列紧凑表单网格：子项通常是 FormRow，也可以是跨整行的卡片/说明块。 */
export function FormGrid(
  props: FormGridProps,
  options?: PrimitiveOptions,
): FormGridHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime
  const state: FormGridState = {
    children: toNodeList(props.children),
    columns: normalizeFormGridColumns(props.columns),
    density: props.density ?? 'default',
    labelWidth: positivePx(props.labelWidth),
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'div', 'bio-ui-form-grid')
  addExtraClasses(element, state.className)

  const syncLayout = (): void => {
    element.classList.toggle('bio-ui-form-grid--compact', state.density === 'compact')
    element.style.setProperty('--bio-form-grid-columns', String(state.columns))
    if (state.labelWidth === null) {
      element.style.removeProperty('--bio-form-grid-label-width')
    } else {
      element.style.setProperty('--bio-form-grid-label-width', `${state.labelWidth}px`)
    }
  }

  setNodes(element, state.children)
  syncLayout()

  let destroyed = false

  return {
    element,
    update(patch: FormGridUpdate): void {
      if (patch.children !== undefined) {
        state.children = toNodeList(patch.children)
        setNodes(element, state.children)
      }
      if (patch.columns !== undefined) state.columns = normalizeFormGridColumns(patch.columns)
      if (patch.density !== undefined) state.density = patch.density
      if (patch.labelWidth !== undefined) state.labelWidth = positivePx(patch.labelWidth)
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
      }
      syncLayout()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/* ── Toolbar / Spacer ─────────────────────────────────────── */

/** {@link Toolbar} 的创建参数。 */
export interface ToolbarProps {
  readonly ariaLabel?: string
  readonly align?: 'start' | 'end'
  readonly children?: HTMLElement | readonly HTMLElement[]
  readonly className?: string
}

/** {@link Toolbar.update} 的参数。 */
export interface ToolbarUpdate {
  readonly ariaLabel?: string | null | undefined
  readonly align?: 'start' | 'end' | undefined
  readonly children?: HTMLElement | readonly HTMLElement[] | null | undefined
  readonly className?: string | undefined
}

export interface ToolbarHandle extends PrimitiveHandle {
  update(props: ToolbarUpdate): void
}

interface ToolbarState {
  align: 'start' | 'end'
  className: string
}

/** 横向命令区（`role="toolbar"`）；`Spacer` 放中间把右侧命令推到尾。 */
export function Toolbar(
  props: ToolbarProps,
  options?: PrimitiveOptions,
): ToolbarHandle {
  const runtime = createRuntime(options)
  const { doc } = runtime

  const state: ToolbarState = {
    align: props.align ?? 'start',
    className: props.className ?? '',
  }

  const element = makeElement(doc, 'div', 'bio-ui-toolbar')
  element.setAttribute('role', 'toolbar')
  if (props.ariaLabel !== undefined) element.setAttribute('aria-label', props.ariaLabel)
  if (state.align === 'end') element.classList.add('bio-ui-toolbar--end')
  addExtraClasses(element, state.className)
  setNodes(element, props.children)

  let destroyed = false

  return {
    element,
    update(patch: ToolbarUpdate): void {
      if (patch.ariaLabel !== undefined) {
        if (patch.ariaLabel === null) element.removeAttribute('aria-label')
        else element.setAttribute('aria-label', patch.ariaLabel)
      }
      if (patch.align !== undefined) {
        state.align = patch.align
        element.classList.toggle('bio-ui-toolbar--end', patch.align === 'end')
      }
      if (patch.children !== undefined) setNodes(element, patch.children)
      if (patch.className !== undefined) {
        state.className = setExtraClasses(element, state.className, patch.className)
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

/** {@link Spacer} 的创建参数。 */
export interface SpacerProps {
  readonly className?: string
}

export interface SpacerHandle extends PrimitiveHandle {
  update(props: SpacerProps): void
}

/** 弹性占位：把 Toolbar 后面的命令推到右侧。 */
export function Spacer(props: SpacerProps = {}, options?: PrimitiveOptions): SpacerHandle {
  const runtime = createRuntime(options)
  const element = makeElement(runtime.doc, 'span', 'bio-ui-spacer')
  element.setAttribute('aria-hidden', 'true')
  addExtraClasses(element, props.className ?? '')

  let destroyed = false

  return {
    element,
    update(): void {
      // Spacer 没有可变的内容；保留 update 只是让所有原语签署同一份句柄契约。
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
