/**
 * 工具提示（P318）——悬停/聚焦出现、Esc 关闭、`aria-describedby` 关联。
 *
 * 仓库里此前的"提示"有两种：原生的 `title`（延迟由浏览器决定、样式不可控、
 * 键盘用户看不到）和插件自己拼的浮层。这里统一成：
 *
 *  - **延迟出现**（缺省 400ms，可注入），离开/失焦立即消失；
 *  - `role="tooltip"` + 锚点 `aria-describedby`：屏幕阅读器与视觉用户拿到同一句；
 *  - Esc 关闭（键盘用户不必移开焦点）；
 *  - 位置按 token 样式 + `--bio-popover-*` 坐标，不写裸色值。
 *
 * 提示内容只走 `textContent`，用户可控文本没有注入路径。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { placeFloating } from './popover.ts'
import type { PopoverPlacement, PopoverRect, PopoverViewport } from './popover.ts'

/** {@link attachTooltip} 的选项。 */
export interface TooltipOptions {
  readonly doc?: Document
  /** 提示文案（纯文本）。 */
  readonly label: string
  readonly placement?: PopoverPlacement
  /** 出现延迟（ms）；缺省 400。 */
  readonly delayMs?: number
  readonly id?: string
  readonly className?: string
  /** 锚点矩形（测试/无布局环境用）。 */
  readonly anchorRect?: () => PopoverRect
  readonly viewport?: () => PopoverViewport
  readonly timers?: {
    readonly setTimeout?: (callback: () => void, delay: number) => unknown
    readonly clearTimeout?: (handle: unknown) => void
  }
}

/** 工具提示句柄。 */
export interface TooltipHandle {
  readonly element: HTMLElement
  readonly id: string
  show(): void
  hide(): void
  readonly visible: boolean
  destroy(): void
}

/** 工具提示样式。 */
export const TOOLTIP_STYLES = `
.bio-ui-tooltip {
  position: fixed;
  left: var(--bio-popover-left, 0px);
  top: var(--bio-popover-top, 0px);
  z-index: 70;
  max-width: min(280px, calc(100vw - var(--bio-space-4)));
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-surface);
  color: var(--bio-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  box-shadow: 0 6px 18px var(--bio-shadow);
  pointer-events: none;
  white-space: normal;
}

.bio-ui-tooltip[hidden] {
  display: none;
}
`

let tooltipSequence = 0

/**
 * 当前可见的 tooltip 数量。
 *
 * 对话框的 Esc 监听挂在 document 捕获阶段，会先于 tooltip 的关闭监听执行；
 * 没有这个计数，用户在字段「?」说明打开时按 Esc 会关掉整个对话框，而不是
 * 先收起说明。`dialog.ts` 在计数 > 0 时不处理 Esc，把这次按键留给 tooltip。
 */
let visibleTooltips = 0

/** 是否有 tooltip 正在显示（供对话框等更上层的 Esc 处理避让）。 */
export function hasVisibleTooltip(): boolean {
  return visibleTooltips > 0
}

function resolveDocument(options: TooltipOptions): Document {
  if (options.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error('attachTooltip 需要 Document：浏览器里直接调用；Node/测试请传 { doc }')
}

/**
 * 给锚点挂一个工具提示。
 *
 * 返回的句柄由调用方持有：锚点销毁前 `destroy()`（移除监听、提示元素、
 * `aria-describedby` 关联）。
 */
export function attachTooltip(anchor: HTMLElement, options: TooltipOptions): TooltipHandle {
  const doc = resolveDocument(options)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.tooltip',
    TOOLTIP_STYLES,
    { doc },
  )
  const id = options.id ?? `bio-ui-tooltip-${(tooltipSequence += 1)}`
  const timers = options.timers ?? {}

  const element = doc.createElement('div')
  element.className = 'bio-ui-tooltip'
  if (options.className !== undefined && options.className !== '') {
    for (const token of options.className.split(/\s+/)) {
      if (token !== '') element.classList.add(token)
    }
  }
  element.id = id
  element.setAttribute('role', 'tooltip')
  element.hidden = true
  element.textContent = options.label

  let open = false
  let timer: unknown = null
  const setTimer = (callback: () => void, delay: number): unknown => {
    if (typeof timers.setTimeout === 'function') return timers.setTimeout(callback, delay)
    return (globalThis as { setTimeout: (fn: () => void, ms: number) => unknown }).setTimeout(
      callback,
      delay,
    )
  }
  const clearTimer = (handle: unknown): void => {
    if (handle === null || handle === undefined) return
    if (typeof timers.clearTimeout === 'function') {
      timers.clearTimeout(handle)
      return
    }
    ;(globalThis as { clearTimeout: (value: unknown) => void }).clearTimeout(handle)
  }

  const reposition = (): void => {
    const rect =
      options.anchorRect !== undefined
        ? options.anchorRect()
        : (() => {
            const measured =
              typeof anchor.getBoundingClientRect === 'function'
                ? anchor.getBoundingClientRect()
                : null
            return measured === null
              ? { left: 0, top: 0, width: 0, height: 0 }
              : { left: measured.left, top: measured.top, width: measured.width, height: measured.height }
          })()
    const size =
      typeof element.getBoundingClientRect === 'function'
        ? element.getBoundingClientRect()
        : { width: 0, height: 0 }
    const viewport =
      options.viewport !== undefined
        ? options.viewport()
        : (() => {
            const view = doc.defaultView
            return view !== null && typeof view?.innerWidth === 'number'
              ? { width: view.innerWidth, height: view.innerHeight }
              : { width: 1280, height: 800 }
          })()
    const result = placeFloating(
      rect,
      { width: size.width, height: size.height },
      options.placement ?? 'top',
      6,
      viewport,
    )
    element.style.setProperty('--bio-popover-left', `${result.left}px`)
    element.style.setProperty('--bio-popover-top', `${result.top}px`)
  }

  const onDocKeyDown = (event: unknown): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Escape') return
    hide()
  }

  const show = (): void => {
    if (open) return
    open = true
    visibleTooltips += 1
    if (element.parentNode === null) doc.body.append(element)
    element.hidden = false
    reposition()
    if (typeof anchor.setAttribute === 'function') anchor.setAttribute('aria-describedby', id)
    doc.addEventListener('keydown', onDocKeyDown as EventListener)
  }

  const hide = (): void => {
    clearTimer(timer)
    timer = null
    if (!open) return
    open = false
    visibleTooltips = Math.max(0, visibleTooltips - 1)
    element.hidden = true
    if (typeof anchor.getAttribute === 'function' && anchor.getAttribute('aria-describedby') === id) {
      anchor.removeAttribute('aria-describedby')
    }
    doc.removeEventListener('keydown', onDocKeyDown as EventListener)
  }

  const scheduleShow = (): void => {
    clearTimer(timer)
    const delay = typeof options.delayMs === 'number' && options.delayMs >= 0 ? options.delayMs : 400
    timer = setTimer(() => {
      timer = null
      show()
    }, delay)
  }
  const onEnter = (): void => scheduleShow()
  const onFocus = (): void => scheduleShow()
  const onLeave = (): void => hide()
  const onBlur = (): void => hide()

  anchor.addEventListener('mouseenter', onEnter)
  anchor.addEventListener('mouseleave', onLeave)
  anchor.addEventListener('focus', onFocus)
  anchor.addEventListener('blur', onBlur)

  let destroyed = false
  return {
    element,
    id,
    show,
    hide,
    get visible(): boolean {
      return open
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      // destroy 可能在提示仍显示时被调用（字段被移除/help 文案清空）：
      // 先把可见计数还回去，否则对话框会永远认为"还有 tooltip 开着"而吞掉 Esc。
      if (open) {
        open = false
        visibleTooltips = Math.max(0, visibleTooltips - 1)
      }
      clearTimer(timer)
      timer = null
      anchor.removeEventListener('mouseenter', onEnter)
      anchor.removeEventListener('mouseleave', onLeave)
      anchor.removeEventListener('focus', onFocus)
      anchor.removeEventListener('blur', onBlur)
      doc.removeEventListener('keydown', onDocKeyDown as EventListener)
      if (typeof anchor.getAttribute === 'function' && anchor.getAttribute('aria-describedby') === id) {
        anchor.removeAttribute('aria-describedby')
      }
      element.remove()
      disposeStyles?.()
    },
  }
}
