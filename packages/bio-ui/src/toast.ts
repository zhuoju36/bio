/**
 * 统一短提示宿主（P318）。
 *
 * 平台外壳从 P0 起就有一个 `.bio-toast` 提示队列，P160 调过停留时长、P312 把
 * 位置从"右下角"统一到"画布顶部中间"。但三段代码各自造自己的提示：
 *
 *  - 外壳 `shell.notify` 写 `.bio-toast`；
 *  - 结构视口自己造 `.bio-vtoast`（画布顶部短回声）；
 *  - 三维/其它插件退回 `api.notify`，位置与样式各随宿主。
 *
 * 本模块把那套行为收成一个**可复用宿主**：位置、队列上限、停留/淡出时长、
 * 语义色（info / success / warn / error）只在这里定义一次。外壳用它渲染
 * `notify`，插件通过 `api.ui.toast` 拿到同一个宿主——用户看到的短提示因此
 * 永远在同一个位置、同一套配色、同一个时长。
 *
 * ## 与旧实现的行为契约
 *
 *  1. **每条消息各自计时**，连续 `show()` 不重置前一条（P160 的 4200ms 保持、
 *     240ms 淡出逐字保留；外壳单测按这两个数字断言）；
 *  2. `is-leaving` 先加在元素上、`fadeMs` 后再移除，CSS 过渡才看得见；
 *  3. 空串 / 非字符串忽略，且不打断正在显示的旧提示；
 *  4. 超过 `maxVisible`（缺省 5）时移除**最旧**的一条，队列不会无限长；
 *  5. 未知 tone 一律按 `info`（旧宿主可能传旧值/拼错，不能落出没有 CSS 的类名）。
 *
 * ## 只写类名与文本，不写内联样式
 *
 * 位置/尺寸/配色全在 {@link TOAST_STYLES} 的 token 规则里；`styleTag` 治理
 * 要求样式走注入器，颜色只取 `--bio-*`。用户可控文本一律 `textContent`。
 *
 * ## 可注入 timers
 *
 * Node 单测用假 timer 断言 4200 → 240 的顺序与次数；浏览器缺省用全局
 * `setTimeout`（调用时读取，外壳单测会在建好外壳后替换 `globalThis.setTimeout`，
 * 因此不能在创建宿主时缓存函数引用）。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

/** 提示严重程度：普通回执 / 成功 / 降级警告 / 明确失败。 */
export type ToastTone = 'info' | 'success' | 'warn' | 'error'

/** 提示宿主位置；缺省顶部居中（P312 统一后的位置）。 */
export type ToastPosition = 'top-center' | 'top-right' | 'bottom-right' | 'bottom-center'

/** 缺省保持时长（ms）：P160 用户反馈 2600ms 太短，提到 4200ms。 */
export const TOAST_HOLD_MS = 4200

/** 缺省淡出等待（ms）：必须 ≥ `.bio-toast` 的 CSS opacity 过渡 240ms。 */
export const TOAST_FADE_MS = 240

/** 缺省同时可见条数；超出时移除最旧的一条。 */
export const TOAST_MAX_VISIBLE = 5

/** 合法位置集合（运行时校验用；非法值退回 top-center）。 */
export const TOAST_POSITIONS = Object.freeze([
  'top-center',
  'top-right',
  'bottom-right',
  'bottom-center',
] as const)

/** 合法严重程度集合。 */
export const TOAST_TONES = Object.freeze(['info', 'success', 'warn', 'error'] as const)

/**
 * 把任意输入规范成合法 tone。
 *
 * 未知值（旧宿主的 `'fatal'`、`undefined`）一律按 `info`：不能让元素带上一个
 * 没有 CSS 规则的类名，看起来像"没上色"。
 */
export function normalizeToastTone(tone: unknown): ToastTone {
  return tone === 'success' || tone === 'warn' || tone === 'error' ? tone : 'info'
}

/**
 * toast 单行上限（字符）。列表类回执（"不能验算的构件 #1、#2、…"）可能上百条，
 * 整段塞进 toast 会变成一堵墙；toast 只承担"一眼看到发生了什么"，完整清单在
 * 结果面板/对话框里。超长时截断并保留 `title` 供悬停查看。
 */
export const TOAST_MAX_CHARS = 120

/** 把任意长度的回执压成**单行**：换行折叠成空格，超长截断加省略号。 */
export function clampToastText(message: string): string {
  const flat = message.replace(/\s*[\r\n]+\s*/g, ' ').replace(/ {2,}/g, ' ').trim()
  if (flat.length <= TOAST_MAX_CHARS) return flat
  return `${flat.slice(0, TOAST_MAX_CHARS - 1)}…`
}

/** 把任意输入规范成合法位置。 */
export function normalizeToastPosition(position: unknown): ToastPosition {
  return position === 'top-right' || position === 'bottom-right' || position === 'bottom-center'
    ? position
    : 'top-center'
}

/** `show()` 的单条选项。 */
export interface ToastOptions {
  /** 覆盖本条保持时长（ms）；缺省用宿主的 `holdMs`。 */
  readonly duration?: number
  /** 覆盖本条淡出等待（ms）；缺省用宿主的 `fadeMs`。 */
  readonly fadeMs?: number
}

/** 定时器替身（Node 单测用假 timer）。 */
export interface ToastTimers {
  readonly setTimeout?: (callback: () => void, delay: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
}

/** {@link createToastHost} 的选项。 */
export interface ToastHostOptions {
  /** 元素所属文档；缺省用全局 `document`。 */
  readonly doc?: Document
  /**
   * 复用宿主里已有的 `.bio-toasts` 容器（外壳把自己的根节点交给宿主）。
   * 不传时由宿主创建并挂到 `doc.body`（或 `container`）。
   */
  readonly host?: HTMLElement | null
  /** 自建容器时挂到哪里；缺省 `doc.body`。 */
  readonly container?: HTMLElement | null
  readonly position?: ToastPosition
  readonly holdMs?: number
  readonly fadeMs?: number
  readonly maxVisible?: number
  readonly timers?: ToastTimers
  /** 额外类名（外壳给容器加作用域类时用）。 */
  readonly className?: string
}

/** 单条提示的句柄。 */
export interface ToastItemHandle {
  readonly element: HTMLElement
  dismiss(): void
}

/** 提示宿主句柄。 */
export interface ToastHost {
  /** 宿主容器（`.bio-toasts`）；外壳可以把它挂进自己的根节点。 */
  readonly element: HTMLElement
  /** 弹一条提示；空消息返回 false 且不打断旧提示。 */
  show(message: string, tone?: ToastTone, options?: ToastOptions): boolean
  /** 清空全部提示（含计时器）。 */
  clear(): void
  /** 移除容器与全部计时器；重复调用安全。 */
  destroy(): void
  /** 当前可见的提示元素（由旧到新；验收/调试用）。 */
  readonly visible: readonly HTMLElement[]
}

/**
 * 提示样式：位置、队列、语义色都按 token 写。
 *
 * P312 的位置决策保留：顶部居中、功能区下方 10px，落在主画布上沿；
 * 其它位置是给"宿主没有外壳、提示要贴自己面板"的场景预留的。
 */
export const TOAST_STYLES = `
.bio-toasts {
  position: fixed;
  top: 142px;
  left: 50%;
  right: auto;
  bottom: auto;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--bio-space-2);
  max-width: min(560px, calc(100vw - 48px));
  z-index: 40;
  pointer-events: none;
}

.bio-toasts--bottom-right {
  top: auto;
  right: var(--bio-space-5);
  bottom: calc(var(--bio-space-8) + var(--bio-space-2));
  left: auto;
  transform: none;
  align-items: flex-end;
}

.bio-toasts--bottom-center {
  top: auto;
  bottom: calc(var(--bio-space-8) + var(--bio-space-2));
}

.bio-toasts--top-right {
  left: auto;
  right: var(--bio-space-5);
  transform: none;
  align-items: flex-end;
}

.bio-toast {
  padding: var(--bio-space-2) var(--bio-space-3);
  border-radius: var(--bio-radius-sm);
  border: 1px solid var(--bio-line);
  background: var(--bio-toast-bg);
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  box-shadow: 0 6px 20px var(--bio-shadow);
  /* toast 只占一行：列表类长回执由 clampToastText 截断，这里再兜一道
     CSS（直接写 textContent 的旧路径也不会把提示撑成多行墙）。 */
  max-width: min(560px, calc(100vw - 48px));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: opacity var(--bio-dur-base) ease, transform var(--bio-dur-base) ease;
}

.bio-toast-info {
  border-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-toast-success {
  border-color: var(--bio-ok);
  color: var(--bio-ok);
}

.bio-toast-warn {
  border-color: var(--bio-warn);
  color: var(--bio-warn);
}

.bio-toast-error {
  border-color: var(--bio-error);
  color: var(--bio-error-text);
}

.bio-toast.is-leaving {
  opacity: 0;
  transform: translateY(-4px);
}
`

interface ToastRecord {
  readonly element: HTMLElement
  holdTimer: unknown
  fadeTimer: unknown
}

function resolveDocument(options: ToastHostOptions): Document {
  if (options.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error(
    'createToastHost 需要 Document：浏览器里直接调用；Node/测试请传 { doc }',
  )
}

/**
 * 创建一个提示宿主。
 *
 * 外壳把已存在的 `.bio-toasts` 容器传进来（`host`），插件则可以直接
 * `createToastHost()` 让宿主自建容器。两条路径共用同一套行为与样式。
 */
export function createToastHost(options: ToastHostOptions = {}): ToastHost {
  const doc = resolveDocument(options)
  const position = normalizeToastPosition(options.position)
  const holdMs = positiveOr(options.holdMs, TOAST_HOLD_MS)
  const fadeMs = positiveOr(options.fadeMs, TOAST_FADE_MS)
  const maxVisible = Math.max(1, Math.round(positiveOr(options.maxVisible, TOAST_MAX_VISIBLE)))
  const timers = options.timers ?? {}

  const ownsHost = options.host === null || options.host === undefined
  const element = ownsHost ? doc.createElement('div') : (options.host as HTMLElement)
  if (ownsHost) {
    const classes = ['bio-toasts', `bio-toasts--${position}`]
    if (options.className !== undefined && options.className !== '') {
      classes.push(...options.className.split(/\s+/).filter((token) => token !== ''))
    }
    element.className = classes.join(' ')
    // 外壳会把 `host.element` 挂到自己的根节点上；没有 body 的测试替身
    // 也不该因为宿主自建容器而崩（`container` 缺省时保持未挂载）。
    const container = options.container ?? doc.body
    if (container !== null && container !== undefined) container.append(element)
  }

  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.toast',
    TOAST_STYLES,
    { doc },
  )

  const records: ToastRecord[] = []
  let destroyed = false

  const setTimer = (callback: () => void, delay: number): unknown => {
    if (typeof timers.setTimeout === 'function') return timers.setTimeout(callback, delay)
    // 每次调用都从 globalThis 读取：外壳单测会在建好外壳之后替换它。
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
    ;(globalThis as { clearTimeout: (id: unknown) => void }).clearTimeout(handle)
  }

  const removeRecord = (record: ToastRecord): void => {
    clearTimer(record.holdTimer)
    clearTimer(record.fadeTimer)
    record.holdTimer = null
    record.fadeTimer = null
    const index = records.indexOf(record)
    if (index >= 0) records.splice(index, 1)
    record.element.remove()
  }

  const syncPosition = (): void => {
    if (!ownsHost) return
    element.classList.remove(
      'bio-toasts--top-center',
      'bio-toasts--top-right',
      'bio-toasts--bottom-right',
      'bio-toasts--bottom-center',
    )
    element.classList.add(`bio-toasts--${position}`)
  }
  if (ownsHost) syncPosition()

  return {
    element,
    show(message: string, tone?: ToastTone, options?: ToastOptions): boolean {
      if (destroyed) return false
      if (typeof message !== 'string' || message.trim() === '') return false

      const resolvedTone = normalizeToastTone(tone)
      const toast = doc.createElement('div')
      toast.className = `bio-toast bio-toast-${resolvedTone}`
      toast.setAttribute('role', 'status')
      toast.setAttribute('aria-live', 'polite')
      // toast 只显示一句：长清单折行/截断，完整文本留在 title（悬停可看）。
      const text = clampToastText(message)
      toast.textContent = text
      if (text !== message) toast.title = message
      element.append(toast)
      // 队列上限：先移除最旧的一条（含它的计时器），新消息仍然可见。
      while (records.length >= maxVisible) removeRecord(records[0] as ToastRecord)

      const record: ToastRecord = { element: toast, holdTimer: null, fadeTimer: null }
      records.push(record)

      const hold = positiveOr(options?.duration, holdMs)
      const fade = positiveOr(options?.fadeMs, fadeMs)
      record.holdTimer = setTimer(() => {
        record.holdTimer = null
        if (destroyed) return
        toast.classList.add('is-leaving')
        record.fadeTimer = setTimer(() => {
          record.fadeTimer = null
          if (destroyed) return
          removeRecord(record)
        }, fade)
      }, hold)
      return true
    },
    clear(): void {
      for (const record of [...records]) removeRecord(record)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      for (const record of [...records]) removeRecord(record)
      if (ownsHost) element.remove()
      disposeStyles?.()
    },
    get visible(): readonly HTMLElement[] {
      return records.map((record) => record.element)
    },
  }
}

function positiveOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}
