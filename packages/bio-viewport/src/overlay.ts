/**
 * 视口浮层（overlay）的**通用宿主与生命周期**：HUD 槽位、顶部 toast 槽、
 * 右键菜单槽。不实现任何领域内容（菜单项、色条文字、加载文案都由调用方给）。
 *
 * Phase 4 从结构插件抽入内核的部分：
 *  - toast 时序（3600ms 保持 + 250ms 淡出）、tone 归一化与 `visible` 语义；
 *  - 顶部居中 `.bio-vtoast` 槽的定位/尺寸（颜色仍由 `bio-ui` 的
 *    `.bio-vtoast[data-tone]` 规则给，内核不写色值）；
 *  - 右键菜单 `.bio-vcontext-menu` 槽的定位/显隐与稳定 `data-role`；
 *  - HUD 槽的通用宿主（**默认不创建** —— 结构视口 P160 已删除左上角 HUD，
 *    需要 HUD 的专业显式传 `hud: true` 或单独调 {@link createHudSlot}）。
 *
 * 边界：本模块不 import `bio-ui`、任何插件或领域模型；主题色全部是 CSS
 * 变量（见 {@link OVERLAY_TOKEN_VARS}），缺省回落到通用 `--bio-*` token。
 */

/** 顶部 toast 的默认保持时长（ms）。用户反馈 1200ms 太短；契约下限 3200。 */
export const TOAST_HOLD_MS = 3600
/** 画布顶部短回声的单行上限（字符）；理由同 bio-ui toast：列表类回执不该糊满画布。 */
export const TOAST_MAX_CHARS = 120

/** 折成单行并截断；超长时补省略号。 */
export function clampToastText(message: string): string {
  const flat = message.replace(/\s*[\r\n]+\s*/g, ' ').replace(/ {2,}/g, ' ').trim()
  if (flat.length <= TOAST_MAX_CHARS) return flat
  return `${flat.slice(0, TOAST_MAX_CHARS - 1)}…`
}

/** 淡出等待（ms）：必须 ≥ `.bio-vtoast` 的 CSS opacity 过渡 250ms。 */
export const TOAST_FADE_MS = 250
/** 允许的严重程度；未知值一律回落到 info。 */
export const TOAST_TONES = Object.freeze(['info', 'warn', 'error'] as const)

/** 允许的 tone。 */
export type ToastTone = (typeof TOAST_TONES)[number]

/** 菜单主题色使用的 CSS 变量名（值由 bio-ui 的 dark/light token 给出）。 */
export const OVERLAY_TOKEN_VARS = Object.freeze({
  menuBg: '--bio-viewport-menu-bg',
  menuBorder: '--bio-viewport-menu-border',
  menuShadow: '--bio-viewport-menu-shadow',
  menuItem: '--bio-viewport-menu-item',
  menuItemDisabled: '--bio-viewport-menu-item-disabled',
  menuItemHover: '--bio-viewport-menu-item-hover',
})

/** 稳定类名（旧验收脚本继续按它们定位）。 */
export const OVERLAY_ROOT_CLASS = 'bio-viewport-overlays'
export const TOAST_CLASS = 'bio-vtoast'
export const MENU_CLASS = 'bio-vcontext-menu'
export const HUD_CLASS = 'bio-viewport-hud'

/** 定时器注入面（Node 单测用假 timer；浏览器缺省用全局）。 */
export interface ToastTimers {
  setTimeout?(callback: () => void, delay: number): unknown
  clearTimeout?(id: unknown): void
}

/** {@link createToast} 的选项。 */
export interface ToastOptions {
  readonly holdMs?: number
  readonly fadeMs?: number
  readonly timers?: ToastTimers
}

/** toast 控制器。 */
export interface ToastController {
  show(message: string, tone?: ToastTone | string): boolean
  hide(): void
  destroy(): void
  readonly visible: boolean
}

/** 把任意输入规范成合法 tone（不改写调用方数据，只用于显示）。 */
export function normalizeTone(tone: unknown): ToastTone {
  return tone === 'warn' || tone === 'error' ? tone : 'info'
}

/**
 * 创建一个 toast 实例。
 *
 * 时序契约：`show()` → 立刻可见（opacity 1）→ 保持 `holdMs` → 淡出
 * （opacity 0）→ 再等 `fadeMs` → `display:none`。连续 `show()` 重置计时并
 * 替换文本（不排队、不叠加）；空串/非字符串忽略且**不打断**旧消息。
 *
 * 只改 `textContent` / `display` / `opacity` / `dataset`，位置与配色由宿主
 * 槽位/样式类负责；用户可控文本永远走 `textContent`，不存在注入路径。
 */
export function createToast(host: HTMLElement, options: ToastOptions = {}): ToastController {
  if (
    host === null ||
    typeof host !== 'object' ||
    host.style === null ||
    typeof host.style !== 'object'
  ) {
    throw new Error('createToast requires a .bio-vtoast container (HTMLElement)')
  }

  const holdMs =
    typeof options.holdMs === 'number' && Number.isFinite(options.holdMs) && options.holdMs >= 0
      ? options.holdMs
      : TOAST_HOLD_MS
  const fadeMs =
    typeof options.fadeMs === 'number' && Number.isFinite(options.fadeMs) && options.fadeMs >= 0
      ? options.fadeMs
      : TOAST_FADE_MS
  const timerApi = options.timers !== null && typeof options.timers === 'object' ? options.timers : {}
  const setTimer =
    typeof timerApi.setTimeout === 'function'
      ? (callback: () => void, delay: number): unknown => timerApi.setTimeout?.(callback, delay)
      : (callback: () => void, delay: number): unknown => globalThis.setTimeout(callback, delay)
  const clearTimer =
    typeof timerApi.clearTimeout === 'function'
      ? (id: unknown): void => timerApi.clearTimeout?.(id)
      : (id: unknown): void => {
          globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>)
        }

  let destroyed = false
  /** 用户此时是否能在画面上看到它（淡出过程中仍算可见）。 */
  let shown = false
  let holdTimer: unknown = null
  let fadeTimer: unknown = null

  const setState = (state: 'idle' | 'shown' | 'fading'): void => {
    host.dataset.state = state
  }

  const setTone = (tone: ToastTone): void => {
    host.dataset.tone = tone
  }

  const clearTimers = (): void => {
    if (holdTimer !== null) {
      clearTimer(holdTimer)
      holdTimer = null
    }
    if (fadeTimer !== null) {
      clearTimer(fadeTimer)
      fadeTimer = null
    }
  }

  const hideNow = (): void => {
    shown = false
    host.style.display = 'none'
    host.style.opacity = '0'
    setState('idle')
  }

  const show = (message: string, tone: ToastTone | string = 'info'): boolean => {
    if (destroyed) return false
    // 空内容没有可读信息，也不能把正在显示的旧消息顶掉（忽略 ≠ 清空）。
    if (typeof message !== 'string' || message.trim() === '') return false

    // 连续 show：先撤掉上一轮的 hold/fade，再从这一条重新计时。
    clearTimers()
    // 单行截断：完整文本留在 title，长清单不会把画布顶部的回声撑成一面墙。
    const text = clampToastText(message)
    host.textContent = text
    if (text !== message) host.title = message
    shown = true
    setState('shown')
    setTone(normalizeTone(tone))

    // display:none → block 与 opacity 0 → 1 若在同一次样式重算里提交，
    // 浏览器会跳过过渡。先读一次布局宽度，把 opacity 0 的初始态落地。
    host.style.display = 'block'
    void host.offsetWidth
    host.style.opacity = '1'

    holdTimer = setTimer(() => {
      holdTimer = null
      if (destroyed) return
      host.style.opacity = '0'
      setState('fading')
      fadeTimer = setTimer(() => {
        fadeTimer = null
        if (destroyed) return
        hideNow()
      }, fadeMs)
    }, holdMs)
    return true
  }

  const hide = (): void => {
    if (destroyed) return
    clearTimers()
    hideNow()
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    clearTimers()
    host.textContent = ''
    hideNow()
  }

  // 创建即隐藏：视口刚挂载时画布顶部不应先闪一下空 pill。
  hideNow()

  return {
    show,
    hide,
    destroy,
    get visible() {
      return shown
    },
  }
}

/**
 * **非操作性信息回执**的反馈路由器：有视口 → 顶部 toast；没有视口 → 平台通知。
 *
 * `toast(message)` 返回 boolean：视口未挂载或消息被 toast 忽略时为 false，
 * 这时才退回 `notify`，避免同一条回声响两遍。
 */
export function createResultToast(options: {
  readonly toast: (message: string, tone?: ToastTone | string) => boolean
  readonly notify?: (message: string, tone?: ToastTone) => void
}): (message: string, tone?: ToastTone | string) => boolean {
  if (typeof options.toast !== 'function') {
    throw new Error('createResultToast requires viewportCommands.toast')
  }
  const fallback = typeof options.notify === 'function' ? options.notify : (): void => {}
  return (message: string, tone: ToastTone | string = 'info') => {
    const resolved = normalizeTone(tone)
    if (options.toast(message, resolved) === true) return true
    fallback(message, resolved)
    return false
  }
}

/** 取 document：显式注入优先，其次浏览器全局；两者都没有时给出可操作错误。 */
function resolveDocument(option: Document | undefined): Document {
  if (option !== undefined) return option
  const globalDocument = (globalThis as { document?: Document }).document
  if (globalDocument === undefined) {
    throw new Error('createOverlayHost requires a Document (browser global or options.document)')
  }
  return globalDocument
}

/** HUD 槽：只提供显隐与纯文本内容，不解释领域语义。 */
export interface HudSlot {
  readonly element: HTMLElement
  readonly visible: boolean
  show(): void
  hide(): void
  setContent(text: string): void
  destroy(): void
}

/** 右键菜单槽：只提供定位/显隐；菜单项由调用方建。 */
export interface MenuSlot {
  readonly element: HTMLElement
  readonly visible: boolean
  showAt(left: number, top: number): void
  hide(): void
  clear(): void
  destroy(): void
}

/** {@link createHudSlot} / {@link createMenuSlot} 的选项。 */
export interface OverlaySlotOptions {
  readonly parent: Element
  readonly document?: Document
  readonly className?: string
  readonly id?: string
}

/** HUD 基础排版（左上下角；颜色走通用 token）。 */
const HUD_STYLE =
  'position:absolute;left:12px;top:12px;display:none;pointer-events:none;z-index:15;' +
  'font:11px/1.5 ui-sans-serif,system-ui,sans-serif;' +
  'color:var(--bio-viewport-legend-tick,var(--bio-text,inherit));'

/** 建一个 HUD 槽（默认隐藏；结构视口不创建，P160 规则）。 */
export function createHudSlot(options: OverlaySlotOptions): HudSlot {
  const doc = resolveDocument(options.document)
  const element = doc.createElement('div')
  element.className = options.className ?? HUD_CLASS
  element.dataset.role = 'hud'
  if (options.id !== undefined) element.id = options.id
  element.style.cssText = HUD_STYLE
  options.parent.appendChild(element)

  let destroyed = false
  let visible = false

  return {
    element,
    get visible() {
      return visible
    },
    show(): void {
      if (destroyed) return
      element.style.display = 'block'
      visible = true
    },
    hide(): void {
      if (destroyed) return
      element.style.display = 'none'
      visible = false
    },
    setContent(text: string): void {
      if (destroyed) return
      element.textContent = typeof text === 'string' ? text : ''
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      element.textContent = ''
      visible = false
    },
  }
}

/** 菜单基础排版（颜色走主题变量；尺寸/定位由调用方与 `showAt` 给）。 */
const MENU_STYLE =
  'position:absolute;z-index:20;display:none;min-width:158px;padding:4px;' +
  `background:var(${OVERLAY_TOKEN_VARS.menuBg},var(--bio-toast-bg,var(--bio-panel)));` +
  `border:1px solid var(${OVERLAY_TOKEN_VARS.menuBorder},var(--bio-line));` +
  'border-radius:5px;' +
  `box-shadow:0 8px 24px var(${OVERLAY_TOKEN_VARS.menuShadow},var(--bio-shadow-strong));` +
  'font:12px ui-sans-serif,system-ui,sans-serif;pointer-events:auto;'

/** 建一个右键菜单槽（DOM 节点只建一次，菜单项每次打开由调用方重建）。 */
export function createMenuSlot(options: OverlaySlotOptions): MenuSlot {
  const doc = resolveDocument(options.document)
  const element = doc.createElement('div')
  element.className = options.className ?? MENU_CLASS
  element.dataset.role = 'context-menu'
  if (options.id !== undefined) element.id = options.id
  element.style.cssText = MENU_STYLE
  options.parent.appendChild(element)

  let destroyed = false
  let visible = false

  return {
    element,
    get visible() {
      return visible
    },
    showAt(left: number, top: number): void {
      if (destroyed) return
      const x = Number.isFinite(left) ? Math.max(0, Math.round(left)) : 0
      const y = Number.isFinite(top) ? Math.max(0, Math.round(top)) : 0
      element.style.left = `${x}px`
      element.style.top = `${y}px`
      element.style.display = 'block'
      visible = true
    },
    hide(): void {
      if (destroyed) return
      element.style.display = 'none'
      visible = false
    },
    clear(): void {
      if (destroyed) return
      element.replaceChildren()
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      element.replaceChildren()
      visible = false
    },
  }
}

/** toast 槽的定位/尺寸（颜色由 `.bio-vtoast[data-tone]` 的 token 规则给）。 */
const TOAST_HOST_STYLE =
  'position:absolute;top:10px;left:50%;transform:translateX(-50%);' +
  'max-width:min(360px,40%);padding:4px 12px;border-radius:999px;' +
  'font:11px/1.5 ui-sans-serif,system-ui,sans-serif;white-space:nowrap;' +
  'overflow:hidden;text-overflow:ellipsis;pointer-events:none;opacity:0;' +
  'display:none;transition:opacity 250ms ease;box-sizing:border-box;z-index:16;'

/** toast 槽：元素 + 时序控制器。 */
export interface ToastSlot {
  readonly element: HTMLElement
  readonly controller: ToastController
}

/** 建一个顶部居中 toast 槽并返回其控制器。 */
export function createToastSlot(
  options: OverlaySlotOptions & ToastOptions,
): ToastSlot {
  const doc = resolveDocument(options.document)
  const element = doc.createElement('div')
  element.className = options.className ?? TOAST_CLASS
  element.dataset.role = 'toast'
  if (options.id !== undefined) element.id = options.id
  element.style.cssText = TOAST_HOST_STYLE
  options.parent.appendChild(element)
  const controller = createToast(element, {
    ...(options.holdMs === undefined ? {} : { holdMs: options.holdMs }),
    ...(options.fadeMs === undefined ? {} : { fadeMs: options.fadeMs }),
    ...(options.timers === undefined ? {} : { timers: options.timers }),
  })
  return { element, controller }
}

/** {@link createOverlayHost} 的选项。 */
export interface OverlayHostOptions {
  readonly parent: Element
  readonly document?: Document
  readonly className?: string
  /** 是否建顶部 toast 槽（默认 true）。 */
  readonly toast?: boolean
  /** 是否建右键菜单槽（默认 true）。 */
  readonly menu?: boolean
  /** 是否建 HUD 槽（默认 **false**：结构视口 P160 已删除左上角 HUD）。 */
  readonly hud?: boolean
}

/** 通用浮层宿主：root + 可选 toast / menu / hud 槽。 */
export interface OverlayHost {
  readonly root: HTMLElement
  readonly toast: ToastSlot | null
  readonly menu: MenuSlot | null
  readonly hud: HudSlot | null
  destroy(): void
}

/** root 基础排版：铺满画布壳、不拦截指针（菜单槽自己打开 pointer-events）。 */
const ROOT_STYLE =
  'position:absolute;inset:0;pointer-events:none;z-index:20;'

/**
 * 建一个视口浮层宿主。
 *
 * 调用方按需要取 `toast` / `menu` / `hud` 槽；`destroy()` 幂等，移除 root 并
 * 清掉 toast 定时器。结构视口用 `{ hud: false }`，保留 P160"画布上不再有
 * 左上角 HUD 图例"的裁决。
 */
export function createOverlayHost(options: OverlayHostOptions): OverlayHost {
  const doc = resolveDocument(options.document)
  const root = doc.createElement('div')
  root.className = options.className ?? OVERLAY_ROOT_CLASS
  root.dataset.role = 'overlay'
  root.style.cssText = ROOT_STYLE
  options.parent.appendChild(root)

  const toastSlot = options.toast === false ? null : createToastSlot({ parent: root, document: doc })
  const menuSlot = options.menu === false ? null : createMenuSlot({ parent: root, document: doc })
  const hudSlot = options.hud === true ? createHudSlot({ parent: root, document: doc }) : null

  let destroyed = false
  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    toastSlot?.controller.destroy()
    menuSlot?.destroy()
    hudSlot?.destroy()
    root.remove()
    root.replaceChildren()
  }

  return {
    root,
    toast: toastSlot,
    menu: menuSlot,
    hud: hudSlot,
    destroy,
  }
}
