/**
 * 颜色块与色板（P318）——统一图层色块、编组颜色、色板弹层。
 *
 * 需求里点名"2D/3D 图层颜色"：两边各自手写 `span` + CSS 类：
 *
 *  - 二维用 `is-color-0…5` 固定映射到 token；
 *  - 三维用 `--bio-layer-color` 内联传业务色，空色再加 `is-theme`；
 *  - 编组对话框又第三种（`--bio-group-swatch`）。
 *
 * 结果同一个"色块"在三个面板尺寸/边框/空色表现都不同。这里统一成：
 *
 *  1. {@link ColorSwatch}：色块本身。颜色分两路——**业务色**（图层 hex，
 *     通过 CSS 变量传入，不当成设计色板）与**语义色**（`tone`，映射到
 *     `--bio-*` token）；空色显示为 `is-none`（斜线 + 描边），不再是透明方块。
 *  2. {@link ColorPalette}：色板网格，`role="radiogroup"` + 方向键移动，
 *     每格是可聚焦的 `role="radio"`。
 *  3. {@link createColorPopover}：色板 + 浮层的组合，锚点/越界/外部点击
 *     全部复用 `createPopover`，插件不再自己算坐标。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { createPopover } from './popover.ts'
import type { PopoverHandle, PopoverPlacement, PopoverRect, PopoverViewport } from './popover.ts'

/** 语义色（来自 `--bio-*` token，不写裸色值）。 */
export type ColorSwatchTone =
  | 'accent'
  | 'ok'
  | 'warn'
  | 'error'
  | 'muted'
  | 'text'
  | 'text-dim'

/** 色块尺寸（对应控件高 token 的三档）。 */
export type ColorSwatchSize = 'sm' | 'md' | 'lg'

/** {@link ColorSwatch} 的创建参数。 */
export interface ColorSwatchProps {
  /** 业务色（`#rrggbb` / `rgb()` / CSS 颜色）；空串或 null 表示"未设色"。 */
  readonly color?: string | null
  /** 语义色；与 `color` 二选一（`color` 优先）。 */
  readonly tone?: ColorSwatchTone
  /** 可读名称（必填：纯色块对屏幕阅读器没有语义）。 */
  readonly label: string
  readonly title?: string
  readonly size?: ColorSwatchSize
  /** 选中态（`aria-pressed` + 描边）。 */
  readonly selected?: boolean
  /** 可交互（按钮）；有 `onClick` 时自动为 true。 */
  readonly interactive?: boolean
  readonly onClick?: () => void
  readonly className?: string
}

/** {@link ColorSwatch.update} 的参数；`color: null` 清成"未设色"。 */
export interface ColorSwatchUpdate {
  readonly color?: string | null | undefined
  readonly tone?: ColorSwatchTone | null | undefined
  readonly label?: string | undefined
  readonly title?: string | null | undefined
  readonly size?: ColorSwatchSize | undefined
  readonly selected?: boolean | undefined
  readonly interactive?: boolean | undefined
  readonly onClick?: (() => void) | null | undefined
  readonly className?: string | undefined
}

/** 色块句柄。 */
export interface ColorSwatchHandle {
  readonly element: HTMLElement
  readonly selected: boolean
  setColor(color: string | null): void
  setSelected(selected: boolean): void
  update(props: ColorSwatchUpdate): void
  destroy(): void
}

/** 色板中的一个颜色。 */
export interface ColorOption {
  readonly color: string
  readonly label: string
}

/** {@link ColorPalette} 的创建参数。 */
export interface ColorPaletteProps {
  readonly colors: readonly ColorOption[]
  readonly value?: string | null
  /** 传了才显示"无颜色"格（清空业务色）。 */
  readonly noneLabel?: string
  /** 色板可读名称（必填）。 */
  readonly ariaLabel: string
  readonly columns?: number
  readonly onSelect?: (color: string) => void
  readonly className?: string
}

/** {@link ColorPalette.update} 的参数。 */
export interface ColorPaletteUpdate {
  readonly colors?: readonly ColorOption[] | undefined
  readonly value?: string | null | undefined
  readonly noneLabel?: string | null | undefined
  readonly ariaLabel?: string | undefined
  readonly columns?: number | undefined
  readonly onSelect?: ((color: string) => void) | null | undefined
  readonly className?: string | undefined
}

/** 色板句柄。 */
export interface ColorPaletteHandle {
  readonly element: HTMLElement
  readonly value: string | null
  setValue(value: string | null): void
  update(props: ColorPaletteUpdate): void
  destroy(): void
}

/** 色块/色板样式。 */
export const COLOR_SWATCH_STYLES = `
.bio-ui-swatch {
  box-sizing: border-box;
  display: inline-block;
  flex: none;
  width: var(--bio-control-sm);
  height: var(--bio-control-sm);
  padding: 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-swatch-color, transparent);
  vertical-align: middle;
}

.bio-ui-swatch--sm {
  width: var(--bio-space-3);
  height: var(--bio-space-3);
}

.bio-ui-swatch--lg {
  width: var(--bio-control-md);
  height: var(--bio-control-md);
}

button.bio-ui-swatch {
  cursor: pointer;
}

button.bio-ui-swatch:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
}

button.bio-ui-swatch:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-swatch.is-selected,
.bio-ui-swatch[aria-pressed='true'],
.bio-ui-swatch[aria-checked='true'] {
  outline: 2px solid var(--bio-accent-border);
  outline-offset: 1px;
}

.bio-ui-swatch.is-none {
  background: transparent;
  background-image: linear-gradient(
    135deg,
    transparent 45%,
    var(--bio-line-hover) 45%,
    var(--bio-line-hover) 55%,
    transparent 55%
  );
}

.bio-ui-swatch--tone-accent { background: var(--bio-accent); }
.bio-ui-swatch--tone-ok { background: var(--bio-ok); }
.bio-ui-swatch--tone-warn { background: var(--bio-warn); }
.bio-ui-swatch--tone-error { background: var(--bio-error); }
.bio-ui-swatch--tone-muted { background: var(--bio-muted); }
.bio-ui-swatch--tone-text { background: var(--bio-text); }
.bio-ui-swatch--tone-text-dim { background: var(--bio-text-dim); }

.bio-ui-palette {
  display: grid;
  grid-template-columns: repeat(var(--bio-palette-columns, 6), var(--bio-control-md));
  gap: var(--bio-space-1);
  padding: var(--bio-space-1);
}

.bio-ui-palette .bio-ui-swatch {
  width: var(--bio-control-md);
  height: var(--bio-control-md);
}

.bio-ui-palette-label {
  grid-column: 1 / -1;
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

const TONES: readonly ColorSwatchTone[] = [
  'accent',
  'ok',
  'warn',
  'error',
  'muted',
  'text',
  'text-dim',
]

/** 解析文档（与其它原语同一顺序：注入 doc → 全局 document → 抛可操作错误）。 */
function resolveDocument(doc: Document | undefined): Document {
  if (doc !== undefined) return doc
  const global = (globalThis as { document?: Document }).document
  if (global !== undefined) return global
  throw new Error('bio-ui 颜色块需要 Document：浏览器里直接调用；Node/测试请传 { doc }')
}

function addClasses(element: HTMLElement, value: string): void {
  for (const token of value.split(/\s+/)) {
    if (token !== '' && !token.startsWith('bio-ui-')) element.classList.add(token)
  }
}

function removeClasses(element: HTMLElement, value: string): void {
  for (const token of value.split(/\s+/)) {
    if (token !== '') element.classList.remove(token)
  }
}

function normalizeColor(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function normalizeTone(value: ColorSwatchTone | null | undefined): ColorSwatchTone | null {
  return value !== null && value !== undefined && TONES.includes(value) ? value : null
}

/** 创建一个色块。 */
export function ColorSwatch(
  props: ColorSwatchProps,
  options?: { readonly doc?: Document },
): ColorSwatchHandle {
  const doc = resolveDocument(options?.doc)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.color-swatch',
    COLOR_SWATCH_STYLES,
    { doc },
  )

  const interactive = props.interactive === true || props.onClick !== undefined
  const element = doc.createElement(interactive ? 'button' : 'span') as HTMLElement
  if (interactive) {
    ;(element as HTMLButtonElement).type = 'button'
  } else {
    element.setAttribute('role', 'img')
  }
  element.className = 'bio-ui-swatch'

  let color = normalizeColor(props.color)
  let tone = normalizeTone(props.tone)
  let size: ColorSwatchSize = props.size ?? 'sm'
  let selected = props.selected === true
  let className = props.className ?? ''
  let onClick = props.onClick ?? null

  const clickHandler = (): void => onClick?.()
  if (interactive) element.addEventListener('click', clickHandler)

  const syncColor = (): void => {
    for (const value of TONES) element.classList.remove(`bio-ui-swatch--tone-${value}`)
    element.classList.remove('is-none')
    if (color !== null) {
      element.style.setProperty('--bio-swatch-color', color)
      element.setAttribute('aria-label', labelValue)
      return
    }
    element.style.removeProperty('--bio-swatch-color')
    if (tone !== null) {
      element.classList.add(`bio-ui-swatch--tone-${tone}`)
      element.setAttribute('aria-label', labelValue)
      return
    }
    element.classList.add('is-none')
    element.setAttribute('aria-label', labelValue)
  }

  const syncSize = (): void => {
    element.classList.remove('bio-ui-swatch--sm', 'bio-ui-swatch--md', 'bio-ui-swatch--lg')
    element.classList.add(`bio-ui-swatch--${size}`)
  }

  const syncSelected = (): void => {
    element.classList.toggle('is-selected', selected)
    if (interactive) element.setAttribute('aria-pressed', selected ? 'true' : 'false')
  }

  let labelValue = props.label
  const syncLabel = (): void => {
    element.setAttribute('aria-label', labelValue)
    if (props.title !== undefined && props.title !== '') element.title = props.title
  }

  syncColor()
  syncSize()
  syncSelected()
  syncLabel()

  let destroyed = false
  return {
    element,
    get selected(): boolean {
      return selected
    },
    setColor(next: string | null): void {
      color = normalizeColor(next)
      syncColor()
    },
    setSelected(next: boolean): void {
      selected = next
      syncSelected()
    },
    update(patch: ColorSwatchUpdate): void {
      if (patch.color !== undefined) color = normalizeColor(patch.color)
      if (patch.tone !== undefined) tone = normalizeTone(patch.tone)
      if (patch.label !== undefined) {
        labelValue = patch.label
        syncLabel()
      }
      if (patch.title !== undefined) element.title = patch.title ?? ''
      if (patch.size !== undefined) {
        size = patch.size
        syncSize()
      }
      if (patch.selected !== undefined) {
        selected = patch.selected
        syncSelected()
      }
      if (patch.interactive !== undefined) {
        // 可交互性影响元素语义，不在原地切换（span↔button 需要重建节点）；
        // 契约允许 update 只改属性，因此这里显式说明只更新点击回调可用性。
        if (patch.interactive && onClick === null) element.setAttribute('role', 'button')
      }
      if (patch.onClick !== undefined) onClick = patch.onClick
      if (patch.className !== undefined) {
        removeClasses(element, className)
        className = patch.className
        addClasses(element, className)
      }
      syncColor()
      syncLabel()
      syncSelected()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('click', clickHandler)
      element.remove()
      disposeStyles?.()
    },
  }
}

/**
 * 创建色板。
 *
 * `role="radiogroup"`：色板是一组**互斥选择**（同一时刻只有一个当前色），
 * 用 listbox/option 会暗示"可以多选"；每格 `role="radio"` + `aria-checked`。
 * 方向键按网格列数移动，Home/End 到首尾。
 */
export function ColorPalette(
  props: ColorPaletteProps,
  options?: { readonly doc?: Document },
): ColorPaletteHandle {
  const doc = resolveDocument(options?.doc)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.color-palette',
    COLOR_SWATCH_STYLES,
    { doc },
  )

  const element = doc.createElement('div')
  element.className = 'bio-ui-palette'
  element.setAttribute('role', 'radiogroup')
  element.setAttribute('aria-label', props.ariaLabel)

  let colors: readonly ColorOption[] = props.colors
  let value: string | null = normalizeColor(props.value)
  let noneLabel: string | null = props.noneLabel ?? null
  let columns = props.columns ?? 6
  let onSelect = props.onSelect ?? null
  let className = props.className ?? ''
  addClasses(element, className)

  const swatches: ColorSwatchHandle[] = []
  const optionsList: Array<{ option: ColorOption; swatch: ColorSwatchHandle }> = []

  const select = (option: ColorOption): void => {
    value = normalizeColor(option.color)
    sync()
    onSelect?.(option.color)
  }

  const sync = (): void => {
    for (const entry of optionsList) {
      const selected = entry.option.color === (value ?? '')
      entry.swatch.setSelected(selected)
      entry.swatch.element.setAttribute('role', 'radio')
      entry.swatch.element.setAttribute('aria-checked', selected ? 'true' : 'false')
    }
  }

  const rebuild = (): void => {
    while (swatches.length > 0) swatches.pop()?.destroy()
    optionsList.length = 0
    for (const child of [...element.childNodes]) child.remove()

    const list: ColorOption[] = []
    if (noneLabel !== null) list.push({ color: '', label: noneLabel })
    for (const option of colors) list.push(option)

    for (const option of list) {
      const swatch = ColorSwatch(
        {
          color: option.color === '' ? null : option.color,
          label: option.label,
          size: 'md',
          interactive: true,
          selected: (value ?? '') === option.color,
          onClick: () => select(option),
        },
        { doc },
      )
      swatch.element.setAttribute('role', 'radio')
      swatch.element.setAttribute('aria-checked', (value ?? '') === option.color ? 'true' : 'false')
      swatch.element.tabIndex = optionsList.length === 0 ? 0 : -1
      element.append(swatch.element)
      swatches.push(swatch)
      optionsList.push({ option, swatch })
    }
    element.style.setProperty('--bio-palette-columns', String(columns))
    sync()
  }

  const move = (delta: number): void => {
    if (optionsList.length === 0) return
    const currentIndex = optionsList.findIndex(
      (entry) => entry.swatch.element === (doc.activeElement as unknown),
    )
    const from = currentIndex < 0 ? 0 : currentIndex
    const next = (from + delta + optionsList.length) % optionsList.length
    focusIndex(next)
  }

  const focusIndex = (index: number): void => {
    optionsList.forEach((entry, position) => {
      entry.swatch.element.tabIndex = position === index ? 0 : -1
    })
    optionsList[index]?.swatch.element.focus()
  }

  const onKeyDown = (event: unknown): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key === 'ArrowRight' || keyboard.key === 'ArrowDown') {
      keyboard.preventDefault?.()
      move(1)
    } else if (keyboard.key === 'ArrowLeft' || keyboard.key === 'ArrowUp') {
      keyboard.preventDefault?.()
      move(-1)
    } else if (keyboard.key === 'Home') {
      keyboard.preventDefault?.()
      focusIndex(0)
    } else if (keyboard.key === 'End') {
      keyboard.preventDefault?.()
      focusIndex(optionsList.length - 1)
    }
  }

  element.addEventListener('keydown', onKeyDown as EventListener)
  rebuild()

  let destroyed = false
  return {
    element,
    get value(): string | null {
      return value
    },
    setValue(next: string | null): void {
      value = normalizeColor(next)
      sync()
    },
    update(patch: ColorPaletteUpdate): void {
      let rebuildNeeded = false
      if (patch.colors !== undefined) {
        colors = patch.colors
        rebuildNeeded = true
      }
      if (patch.noneLabel !== undefined) {
        noneLabel = patch.noneLabel
        rebuildNeeded = true
      }
      if (patch.columns !== undefined) {
        columns = patch.columns
        element.style.setProperty('--bio-palette-columns', String(columns))
      }
      if (patch.ariaLabel !== undefined) element.setAttribute('aria-label', patch.ariaLabel)
      if (patch.onSelect !== undefined) onSelect = patch.onSelect
      if (patch.className !== undefined) {
        removeClasses(element, className)
        className = patch.className
        addClasses(element, className)
      }
      if (patch.value !== undefined) {
        value = normalizeColor(patch.value)
        if (!rebuildNeeded) sync()
      }
      if (rebuildNeeded) rebuild()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('keydown', onKeyDown as EventListener)
      while (swatches.length > 0) swatches.pop()?.destroy()
      element.remove()
      disposeStyles?.()
    },
  }
}

/** {@link createColorPopover} 的选项。 */
export interface ColorPopoverOptions {
  readonly doc?: Document
  readonly anchor: HTMLElement | null
  readonly colors: readonly ColorOption[]
  readonly value?: string | null
  readonly ariaLabel: string
  readonly noneLabel?: string
  readonly columns?: number
  readonly placement?: PopoverPlacement
  readonly onSelect?: (color: string) => void
  readonly anchorRect?: () => PopoverRect
  readonly viewport?: () => PopoverViewport
}

/** 色板弹层句柄。 */
export interface ColorPopoverHandle {
  readonly popover: PopoverHandle
  readonly palette: ColorPaletteHandle
  open(): void
  close(): void
  toggle(): void
  readonly isOpen: boolean
  setValue(value: string | null): void
  destroy(): void
}

/**
 * 锚定色板弹层：点了色块弹出色板，选完自动收起。
 *
 * 这是"ColorSwatch + Popover"组合的标准入口：图层色块想支持改色时，
 * 用触发色块当 `anchor` 即可，不必自己算坐标或处理 Esc。
 */
export function createColorPopover(options: ColorPopoverOptions): ColorPopoverHandle {
  const doc = resolveDocument(options.doc)
  const palette = ColorPalette(
    {
      colors: options.colors,
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.noneLabel === undefined ? {} : { noneLabel: options.noneLabel }),
      ariaLabel: options.ariaLabel,
      ...(options.columns === undefined ? {} : { columns: options.columns }),
      onSelect: (color) => {
        options.onSelect?.(color)
        popover.close()
      },
    },
    { doc },
  )

  const popover = createPopover({
    doc,
    anchor: options.anchor,
    content: palette.element,
    ...(options.placement === undefined ? {} : { placement: options.placement }),
    ...(options.anchorRect === undefined ? {} : { anchorRect: options.anchorRect }),
    ...(options.viewport === undefined ? {} : { viewport: options.viewport }),
    ariaLabel: options.ariaLabel,
  })
  // 面板由调用方决定挂在哪：与 createPopover 一致，缺省挂到 body。
  if (popover.panel.parentNode === null) doc.body.append(popover.panel)

  return {
    popover,
    palette,
    open(): void {
      popover.open()
    },
    close(): void {
      popover.close()
    },
    toggle(): void {
      popover.toggle()
    },
    get isOpen(): boolean {
      return popover.isOpen
    },
    setValue(value: string | null): void {
      palette.setValue(value)
    },
    destroy(): void {
      palette.destroy()
      popover.destroy()
    },
  }
}
