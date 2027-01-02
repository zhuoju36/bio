/**
 * 浮层基础件（P318）——锚定定位 + 开合 + 键盘/外部点击关闭。
 *
 * 仓库里已有多种手写浮层：右键菜单（CAD）、颜色面板（结构编组）、图层
 * 颜色提示。它们各自算 `left/top`、各自加 `document` 监听、各自处理 Esc，
 * 于是"弹层贴着谁、什么时候关、焦点回到哪"每个插件都不一样。
 *
 * {@link createPopover} 只做机制，不管内容：内容节点由调用方给，位置按
 * `placement` 相对锚点计算并夹进视口，Esc / 外部点击关闭后焦点还给锚点。
 * `Menu` / `Tooltip` / 颜色面板都建立在这层之上。
 *
 * 定位用 CSS 变量（`--bio-popover-left` 等）+ 样式表里的 `position: fixed`：
 * 契约要求的"不写内联样式/裸色值"在浮层这里同样成立——`setProperty` 只传
 * 运行时坐标，不传颜色/字号。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

/** 浮层相对锚点的位置。 */
export type PopoverPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'bottom'
  | 'top-start'
  | 'top-end'
  | 'top'
  | 'right-start'
  | 'left-start'

/** 锚点矩形（与 `getBoundingClientRect()` 同形的最小子集）。 */
export interface PopoverRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** 浮层尺寸；不传时读 `panel.getBoundingClientRect()`，再缺省 0。 */
export interface PopoverSize {
  readonly width: number
  readonly height: number
}

/** {@link placeFloating} 的返回值：最终坐标与（可能翻转后的）位置。 */
export interface FloatingPlacement {
  readonly left: number
  readonly top: number
  readonly placement: PopoverPlacement
}

/** 视口尺寸。 */
export interface PopoverViewport {
  readonly width: number
  readonly height: number
}

/**
 * 纯函数：把浮层摆到锚点旁边，越界时翻转/夹取。
 *
 * 规则（可单测，不需要 DOM）：
 *  1. 先按 `placement` 算起点；`-end` 右/下对齐，`-start` 左/上对齐；
 *  2. 下方放不下且上方放得下 → 竖向翻到上；上方放不下且下方放得下 → 翻到下；
 *  3. 最后把 left/top 夹进视口（留 8px 边距），浮层永不整个跑到屏幕外。
 */
export function placeFloating(
  anchor: PopoverRect,
  size: PopoverSize,
  placement: PopoverPlacement,
  offset: number,
  viewport: PopoverViewport,
): FloatingPlacement {
  const gap = Number.isFinite(offset) ? offset : 4
  const vw = positive(viewport.width, 1280)
  const vh = positive(viewport.height, 800)
  const margin = 8
  const panelWidth = Math.max(0, size.width)
  const panelHeight = Math.max(0, size.height)

  let resolved = placement
  let left = 0
  let top = 0

  if (resolved.startsWith('bottom') || resolved.startsWith('top')) {
    if (resolved.startsWith('bottom')) {
      left = resolved.endsWith('end') ? anchor.left + anchor.width - panelWidth : anchor.left
      top = anchor.top + anchor.height + gap
      if (top + panelHeight > vh - margin && anchor.top - gap - panelHeight >= margin) {
        resolved = `top${resolved.slice('bottom'.length)}` as PopoverPlacement
        top = anchor.top - gap - panelHeight
      }
    } else {
      left = resolved.endsWith('end') ? anchor.left + anchor.width - panelWidth : anchor.left
      top = anchor.top - gap - panelHeight
      if (top < margin && anchor.top + anchor.height + gap + panelHeight <= vh - margin) {
        resolved = `bottom${resolved.slice('top'.length)}` as PopoverPlacement
        top = anchor.top + anchor.height + gap
      }
    }
  } else if (resolved === 'right-start') {
    left = anchor.left + anchor.width + gap
    top = anchor.top
  } else {
    left = anchor.left - gap - panelWidth
    top = anchor.top
  }

  return {
    left: clamp(left, margin, Math.max(margin, vw - panelWidth - margin)),
    top: clamp(top, margin, Math.max(margin, vh - panelHeight - margin)),
    placement: resolved,
  }
}

/** {@link createPopover} 的选项。 */
export interface PopoverOptions {
  readonly doc?: Document
  /** 锚点；定位与关闭后焦点归还都用它。 */
  readonly anchor: HTMLElement | null
  /** 面板内容。 */
  readonly content?: HTMLElement | readonly HTMLElement[] | null
  readonly placement?: PopoverPlacement
  readonly offset?: number
  /** 面板尺寸（测试/无布局环境用）；缺省读面板的 `getBoundingClientRect`。 */
  readonly size?: PopoverSize | (() => PopoverSize)
  /** 视口尺寸；缺省读 `doc.defaultView`，再缺省 1280×800。 */
  readonly viewport?: () => PopoverViewport
  /** 锚点矩形；缺省读 `anchor.getBoundingClientRect()`。 */
  readonly anchorRect?: () => PopoverRect
  readonly ariaLabel?: string
  readonly className?: string
  /** 缺省 true：点面板外关闭。 */
  readonly closeOnOutsideClick?: boolean
  /** 缺省 true：Esc 关闭。 */
  readonly closeOnEscape?: boolean
  /** 打开时聚焦面板第一个可聚焦元素（缺省 true）。 */
  readonly focusFirst?: boolean
  readonly onClose?: () => void
  readonly onOpen?: () => void
}

/** 浮层面板句柄。 */
export interface PopoverHandle {
  /** 面板根节点（`.bio-ui-popover`）；插到任意容器都行。 */
  readonly panel: HTMLElement
  open(): void
  close(): void
  toggle(): void
  readonly isOpen: boolean
  readonly placement: PopoverPlacement
  setContent(content: HTMLElement | readonly HTMLElement[] | null): void
  setPlacement(placement: PopoverPlacement): void
  /** 重新定位（窗口 resize / 内容变化后调用）。 */
  reposition(): void
  destroy(): void
}

/** 浮层样式：位置、表面、阴影全部 token。 */
export const POPOVER_STYLES = `
.bio-ui-popover {
  position: fixed;
  left: var(--bio-popover-left, 0px);
  top: var(--bio-popover-top, 0px);
  z-index: 60;
  display: flex;
  flex-direction: column;
  min-width: 120px;
  max-width: min(360px, calc(100vw - var(--bio-space-4)));
  max-height: min(420px, calc(100vh - var(--bio-space-4)));
  overflow: auto;
  padding: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  box-shadow: 0 10px 28px var(--bio-shadow-strong);
}

.bio-ui-popover[hidden] {
  display: none;
}
`

interface OpenPopoverEntry {
  readonly doc: Document
  readonly closeOnEscape: boolean
}

/**
 * 当前打开的浮层集合（按打开顺序迭代）。
 *
 * 对话框的 Esc 监听挂在 document 捕获阶段、设置抽屉的 Esc 监听在 createShell
 * 时先于任何浮层注册；没有这份登记，在对话框或设置抽屉里打开下拉（ListboxSelect）/
 * 浮层（Popover/Menu/ColorPopover）后按 Esc 会误关外层窗口，或者在
 * `closeOnEscape: false` 的对话框里被提前吞掉导致下拉无法用 Esc 关闭。
 */
const openPopovers = new Set<OpenPopoverEntry>()

function isTopmostEscapePopover(doc: Document, target: OpenPopoverEntry): boolean {
  let last: OpenPopoverEntry | null = null
  for (const entry of openPopovers) {
    if (entry.doc === doc && entry.closeOnEscape) last = entry
  }
  return last === target
}

/** 是否有可响应 Esc 的浮层正在打开（供对话框、设置抽屉等外层 Esc 处理避让）。 */
export function hasOpenPopover(doc?: Document): boolean {
  for (const entry of openPopovers) {
    if (!entry.closeOnEscape) continue
    if (doc === undefined || entry.doc === doc) return true
  }
  return false
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function toNodes(
  value: HTMLElement | readonly HTMLElement[] | null | undefined,
): readonly HTMLElement[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value as readonly HTMLElement[]
  return [value as HTMLElement]
}

function resolveDocument(options: PopoverOptions): Document {
  if (options.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error(
    'bio-ui 浮层需要 Document：浏览器里直接调用；Node/测试请传 { doc }',
  )
}

function readRect(anchor: HTMLElement | null, provider?: () => PopoverRect): PopoverRect {
  if (provider !== undefined) return provider()
  const rect =
    anchor !== null && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : null
  if (rect === null) return { left: 0, top: 0, width: 0, height: 0 }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function readViewport(doc: Document, provider?: () => PopoverViewport): PopoverViewport {
  if (provider !== undefined) return provider()
  const view = doc.defaultView
  if (view !== null && typeof view?.innerWidth === 'number') {
    return { width: view.innerWidth, height: view.innerHeight }
  }
  return { width: 1280, height: 800 }
}

function focusableWithin(root: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = []
  const visit = (node: HTMLElement): void => {
    const tag = String(node.tagName ?? '').toUpperCase()
    // 只有**显式**写了 tabindex 才算可聚焦：没有这个属性的 div 上
    // `Number(null)` 会得到 0，把整个面板误判成第一个可聚焦元素。
    const tabIndexAttribute = node.getAttribute?.('tabindex')
    const tabIndex =
      tabIndexAttribute === null || tabIndexAttribute === undefined
        ? Number.NaN
        : Number(tabIndexAttribute)
    const disabled = node.hasAttribute?.('disabled') === true
    if (
      !disabled &&
      (tag === 'BUTTON' ||
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        tag === 'A' ||
        (Number.isFinite(tabIndex) && tabIndex >= 0))
    ) {
      result.push(node)
    }
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) visit(child as unknown as HTMLElement)
    }
  }
  visit(root)
  return result
}

function contains(ancestor: HTMLElement, target: unknown): boolean {
  let node = target as { parentNode?: unknown } | null
  while (node !== null && node !== undefined) {
    if (node === ancestor) return true
    node = node.parentNode as { parentNode?: unknown } | null
  }
  return false
}

/**
 * 创建一个锚定浮层（默认关闭）。
 *
 * 面板**不自动挂到文档**：调用方决定挂到外壳根节点/body（`doc.body.append(panel)`）。
 * 这样外壳可以把浮层罩在自己的层叠上下文里，插件也不会把浮层挂到错误的文档。
 */
export function createPopover(options: PopoverOptions): PopoverHandle {
  const doc = resolveDocument(options)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.popover',
    POPOVER_STYLES,
    { doc },
  )

  let placement: PopoverPlacement = options.placement ?? 'bottom-start'
  let open = false
  const openEntry: OpenPopoverEntry = {
    doc,
    closeOnEscape: options.closeOnEscape !== false,
  }

  const panel = doc.createElement('div')
  panel.className = 'bio-ui-popover'
  if (options.ariaLabel !== undefined) panel.setAttribute('aria-label', options.ariaLabel)
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'false')
  panel.hidden = true
  if (options.className !== undefined && options.className !== '') {
    for (const token of options.className.split(/\s+/)) {
      if (token !== '') panel.classList.add(token)
    }
  }

  const renderContent = (content: HTMLElement | readonly HTMLElement[] | null): void => {
    for (const child of [...panel.childNodes]) child.remove()
    for (const node of toNodes(content)) panel.append(node)
  }
  renderContent(options.content ?? null)

  const reposition = (): void => {
    const anchor = options.anchor
    if (anchor === null) return
    const sizeOption = options.size
    const size =
      typeof sizeOption === 'function'
        ? sizeOption()
        : sizeOption ?? {
            width: panel.getBoundingClientRect?.().width ?? 0,
            height: panel.getBoundingClientRect?.().height ?? 0,
          }
    const result = placeFloating(
      readRect(anchor, options.anchorRect),
      size,
      placement,
      options.offset ?? 4,
      readViewport(doc, options.viewport),
    )
    placement = result.placement
    panel.style.setProperty('--bio-popover-left', `${result.left}px`)
    panel.style.setProperty('--bio-popover-top', `${result.top}px`)
  }

  const onDocMouseDown = (event: unknown): void => {
    const target = (event as { target?: unknown } | null)?.target
    if (target === undefined) return
    if (contains(panel, target)) return
    if (options.anchor !== null && contains(options.anchor, target)) return
    close()
  }

  const onDocKeyDown = (event: unknown): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Escape') return
    if (!isTopmostEscapePopover(doc, openEntry)) return
    keyboard.preventDefault?.()
    keyboard.stopPropagation?.()
    close()
  }

  const close = (): void => {
    if (!open) return
    open = false
    openPopovers.delete(openEntry)
    panel.hidden = true
    doc.removeEventListener('mousedown', onDocMouseDown as EventListener)
    doc.removeEventListener('keydown', onDocKeyDown as EventListener)
    options.onClose?.()
    const anchor = options.anchor
    if (anchor !== null && typeof anchor.focus === 'function') anchor.focus()
  }

  const openPanel = (): void => {
    if (open) return
    open = true
    openPopovers.add(openEntry)
    panel.hidden = false
    reposition()
    if (options.closeOnOutsideClick !== false) {
      doc.addEventListener('mousedown', onDocMouseDown as EventListener)
    }
    if (options.closeOnEscape !== false) {
      doc.addEventListener('keydown', onDocKeyDown as EventListener)
    }
    if (options.focusFirst !== false) {
      const first = focusableWithin(panel)[0]
      first?.focus()
      if (first === undefined) panel.focus()
    }
    options.onOpen?.()
  }

  let destroyed = false
  return {
    panel,
    open: openPanel,
    close,
    toggle(): void {
      if (open) close()
      else openPanel()
    },
    get isOpen(): boolean {
      return open
    },
    get placement(): PopoverPlacement {
      return placement
    },
    setContent(content): void {
      renderContent(content)
      if (open) reposition()
    },
    setPlacement(next): void {
      placement = next
      if (open) reposition()
    },
    reposition,
    destroy(): void {
      if (destroyed) return
      destroyed = true
      close()
      openPopovers.delete(openEntry)
      panel.remove()
      disposeStyles?.()
    },
  }
}
