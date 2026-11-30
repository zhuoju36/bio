/**
 * 底部共享 dock（P235）：命令 / AI 两个标签共用一条底栏。
 *
 * 为什么不是"两个输入框各占一行"：Rhino 的用户习惯是**一条**命令行，
 * AI 助手是同一位置的另一种输入方式。分成两条底栏会各占一份高度，
 * 还让"命令运行中"与"AI 提案等待确认"之间无法互相让路。所以外框归平台：
 *
 *  - 标签条（命令 / AI）、高度拖拽、收起、F2 最大化；
 *  - 每标签高度/宽度持久化（`bio-ui.dock.v1`，与 `bio-ui.layout.v1` 分开：
 *    底栏尺寸是 dock 自己的状态，不污染左/右/底槽位布局）；
 *  - 共享活动状态：运行中、单一写事务、文档版本、命令历史追加；
 *  - 状态栏汇总（命令运行中 / AI 运行中 / 等待确认）。
 *
 * 标签内容由插件画：命令标签在 `bio-plugin-cad3d`，AI 标签在
 * `bio-plugin-ai`。外壳只给一个容器和上下文，不认识命令历史里的文本，
 * 也不认识 AI 会话里的消息。
 */

import type {
  DockActivity,
  DockActivityEvent,
  DockBadge,
  DockBadgeKind,
  DockCommandMessage,
  DockTab,
  DockTabContext,
} from './types.ts'

/** dock 持久化 key（与 shell 布局 key 分开版本管理）。 */
export const DOCK_STORAGE_KEY = 'bio-ui.dock.v1'

/** 展开时的最小高度：再矮就放不下历史 + 输入行。 */
export const DOCK_MIN_HEIGHT = 120

/** 收起后只留标签条的高度。 */
export const DOCK_COLLAPSED_HEIGHT = 34

/** 标签条高度（`isMaximized` 时仍保留）。 */
export const DOCK_HEAD_HEIGHT = 34

/** 每标签宽度（右侧栏）的范围。 */
export const DOCK_TAB_WIDTH_LIMITS = { min: 160, max: 460 } as const

/** 未登记标签的默认高度/宽度。 */
export const DOCK_DEFAULT_HEIGHT = 240
export const DOCK_DEFAULT_WIDTH = 260

/**
 * 已知标签的默认高度/宽度。
 *
 * 命令栏与 AI 共用同一高度（默认 230px）：切换标签时底栏不跳，输入框/
 * 提示区/历史区在视觉上保持同一基线。高度是 dock 级共享值，不再按标签
 * 分别记忆；宽度仍按标签各自记忆。
 */
const DOCK_TAB_DEFAULTS: Readonly<Record<string, { height: number; width: number }>> = {
  command: { height: 230, width: 220 },
  ai: { height: 230, width: 336 },
}

/** 某个标签的默认高度（未登记的 key 用通用值）。 */
export function defaultDockTabHeight(key: string): number {
  return DOCK_TAB_DEFAULTS[key]?.height ?? DOCK_DEFAULT_HEIGHT
}

/** 某个标签的默认宽度（未登记的 key 用通用值）。 */
export function defaultDockTabWidth(key: string): number {
  return DOCK_TAB_DEFAULTS[key]?.width ?? DOCK_DEFAULT_WIDTH
}

/** 持久化状态。 */
export interface DockPersistedState {
  readonly active: string
  readonly collapsed: boolean
  /** 标签 key → 展开高度（px）。 */
  readonly heights: Readonly<Record<string, number>>
  /** 标签 key → 右侧栏宽度（px）。 */
  readonly widths: Readonly<Record<string, number>>
}

/** 持久化替身：与 `layout.ts` 的 `ShellLayoutStore` 同形，可注入内存版测试。 */
export interface DockStore {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** 内存 store（无 localStorage 时兜底；测试也用它）。 */
export function createMemoryDockStore(): DockStore {
  const values = new Map<string, string>()
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value)
    },
  }
}

/** localStorage store；不可用时退化为内存（隐私模式仍能跑）。 */
export function createLocalStorageDockStore(): DockStore {
  try {
    const storage = globalThis.localStorage
    if (storage !== null && storage !== undefined && typeof storage.getItem === 'function') {
      return {
        get: (key) => {
          try {
            return storage.getItem(key)
          } catch {
            return null
          }
        },
        set: (key, value) => {
          try {
            storage.setItem(key, value)
          } catch {
            // 配额/隐私模式：dock 尺寸记不住不影响本次会话
          }
        },
      }
    }
  } catch {
    // 访问 localStorage 本身可能抛
  }
  return createMemoryDockStore()
}

/** 默认状态：默认激活命令标签（见 `registerTab` 的"最低 order 自动激活"）。 */
export function defaultDockState(): DockPersistedState {
  return { active: '', collapsed: false, heights: {}, widths: {} }
}

/** 高度夹取（非有限值退回默认值，不抛错）。 */
export function clampDockHeight(value: unknown, viewportHeight = 900): number {
  const fallback = DOCK_DEFAULT_HEIGHT
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const max = Math.max(DOCK_MIN_HEIGHT, Math.round(Math.max(240, viewportHeight * 0.72)))
  return Math.min(max, Math.max(DOCK_MIN_HEIGHT, Math.round(value)))
}

/** 标签宽度夹取。 */
export function clampDockTabWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DOCK_DEFAULT_WIDTH
  return Math.min(
    DOCK_TAB_WIDTH_LIMITS.max,
    Math.max(DOCK_TAB_WIDTH_LIMITS.min, Math.round(value)),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 解析持久化值。
 *
 * 与布局解析同一口径：坏值逐项忽略并 `warn`，不让一整条 dock 因为一个
 * 坏高度而退回默认（用户会以为"清缓存才能用"）。
 */
export function parseDockState(
  raw: string | null,
  warn: (message: string) => void = (message) => console.warn(message),
  viewportHeight = 900,
): DockPersistedState {
  const fallback = defaultDockState()
  if (raw === null || raw === '') return fallback
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    warn('[bio-ui] dock 尺寸存储不是合法 JSON；本次按默认尺寸。')
    return fallback
  }
  if (!isRecord(parsed)) {
    warn('[bio-ui] dock 尺寸存储不是对象；本次按默认尺寸。')
    return fallback
  }
  const active = typeof parsed['active'] === 'string' ? parsed['active'] : ''
  const collapsed = parsed['collapsed'] === true
  const heights: Record<string, number> = {}
  if (isRecord(parsed['heights'])) {
    for (const [key, value] of Object.entries(parsed['heights'])) {
      if (key.trim() === '') continue
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        warn(`[bio-ui] dock 标签「${key}」的高度无效；使用默认值。`)
        continue
      }
      heights[key] = clampDockHeight(value, viewportHeight)
    }
  }
  const widths: Record<string, number> = {}
  if (isRecord(parsed['widths'])) {
    for (const [key, value] of Object.entries(parsed['widths'])) {
      if (key.trim() === '') continue
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        warn(`[bio-ui] dock 标签「${key}」的宽度无效；使用默认值。`)
        continue
      }
      widths[key] = clampDockTabWidth(value)
    }
  }
  return { active, collapsed, heights, widths }
}

/** 平台默认徽标文案；标签自己的 `badge.text` 优先。 */
export function dockBadgeText(kind: DockBadgeKind): string {
  switch (kind) {
    case 'running':
      return '运行中'
    case 'waiting':
      return '待确认'
    case 'unread':
      return '未读'
    case 'error':
      return '错误'
    default:
      return ''
  }
}

/** 普通字符判定（自动切命令标签用）：单字符、非空白、非控制键。 */
export function isTypingChar(key: unknown): key is string {
  return typeof key === 'string' && key.length === 1 && key !== ' ' && key !== '\u00a0'
}

/** 事件目标是否是输入控件/可编辑区。 */
export function isEditableTarget(target: unknown): boolean {
  if (target === null || typeof target !== 'object') return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  const tag =
    typeof element.tagName === 'string' ? element.tagName.toLowerCase() : ''
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return element.isContentEditable === true
}

/** 节点是否在 root 内；不依赖 Element.contains（测试替身不一定实现）。 */
function isInside(root: HTMLElement, node: unknown): boolean {
  let current = node as { parentNode?: unknown } | null
  while (current !== null && current !== undefined) {
    if (current === root) return true
    current = (current as { parentNode?: { parentNode?: unknown } | null }).parentNode ?? null
  }
  return false
}

/** 可见的对话框（AI 提案卡/计划卡/平台对话框）里不抢普通字符。 */
function hasVisibleDialog(doc: Document): boolean {
  const candidates = doc.querySelectorAll?.('[role="dialog"]')
  if (candidates === null || candidates === undefined) return false
  for (const element of Array.from(candidates) as HTMLElement[]) {
    if (element.hidden === true) continue
    if (element.classList.contains('is-hidden')) continue
    let hiddenByAncestor = false
    let current: HTMLElement | null = element
    while (current !== null) {
      if (current.hidden === true || current.classList.contains('is-hidden')) {
        hiddenByAncestor = true
        break
      }
      current = current.parentElement
    }
    if (hiddenByAncestor) continue
    // 真实浏览器里用布局盒判断（设置抽屉是 display:none，但既没有 hidden
    // 也没有 is-hidden 类）。测试替身没有 getClientRects 时按可见处理。
    if (typeof element.getClientRects === 'function') {
      const rects = element.getClientRects()
      if (rects.length === 0) continue
    }
    return true
  }
  return false
}

/** `createDock` 的选项。 */
export interface CreateDockOptions {
  readonly doc: Document
  /** 持久化替身；缺省 localStorage。 */
  readonly store?: DockStore
  /** 持久化 key 覆盖（测试用）。 */
  readonly key?: string
  /** 告警回调。 */
  readonly warn?: (message: string) => void
  /** 视口高度测量（默认 `globalThis.innerHeight`，测试可注入）。 */
  readonly viewportHeight?: () => number
  /** dock 可见性/尺寸/徽标变化：外壳据此刷新状态栏与显隐。 */
  readonly onChange?: () => void
}

/** dock 句柄。 */
export interface DockHandle {
  /** 标签条 + 内容区。 */
  readonly element: HTMLElement
  /** 顶部拖动条（在 dock 上方）。 */
  readonly splitter: HTMLElement
  readonly activity: DockActivity
  registerTab(tab: DockTab): () => void
  hasTabs(): boolean
  hasTab(tabId: string): boolean
  activeTabId(): string | null
  activeTabKey(): string | null
  tabs(): Array<{ id: string; key: string; title: string }>
  activate(tabId: string, options?: { focus?: boolean }): boolean
  activateIndex(index: number, options?: { focus?: boolean }): boolean
  focusActive(): boolean
  /** 视口里敲了一个普通字符：切到消费输入的标签并送入该字符。 */
  handleTyping(char: string): boolean
  /** Ctrl+1 / Ctrl+2：返回第 n 个标签是否成功激活。 */
  activateNumber(n: number): boolean
  toggleCollapsed(): boolean
  setCollapsed(collapsed: boolean): void
  isCollapsed(): boolean
  toggleMaximized(): boolean
  isMaximized(): boolean
  isEmpty(): boolean
  /** 状态栏汇总：文字与 tone；空闲时文字为空（状态项 CSS 隐藏空按钮）。 */
  status(): { text: string; tone: 'warn' | 'muted' }
  /** 标签徽标变化后调用（标签自己调 context.updateBadge()）。 */
  updateBadges(): void
  /** 焦点是否在 dock 内。 */
  contains(node: unknown): boolean
  dispose(): void
}

/**
 * 创建 dock。
 *
 * DOM 结构：
 *
 * ```
 * [splitter]
 * .bio-dock
 *   .bio-dock-head
 *     .bio-dock-tabs  (命令 / AI)
 *     .bio-dock-state (运行中/待确认，短句)
 *     button 收起/展开
 *   .bio-dock-body
 *     .bio-dock-panel[data-dock-tab=command]
 *     .bio-dock-panel[data-dock-tab=ai]
 * ```
 *
 * 两个 panel **始终挂载**，切换只改 `hidden`：命令运行中切到 AI 不能取消
 * 命令，AI 的流式输出也不能因为切走就丢掉 DOM。这也是"两 tab 状态互不
 * 丢失"的实现方式（不重建、不 remount）。
 */
export function createDock(options: CreateDockOptions): DockHandle {
  const doc = options.doc
  const store = options.store ?? createLocalStorageDockStore()
  const key = options.key ?? DOCK_STORAGE_KEY
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const viewportHeight =
    options.viewportHeight ??
    (() => {
      const value = globalThis.innerHeight
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 900
    })

  const saved = parseDockState(store.get(key), warn, viewportHeight())
  let activeKey = saved.active
  let collapsed = saved.collapsed
  let maximized = false
  /** 用户是否手动切过标签：没切过时新注册的更靠前标签会自动成为默认。 */
  let userChose = false
  const heights = new Map<string, number>(Object.entries(saved.heights))
  const widths = new Map<string, number>(Object.entries(saved.widths))

  interface TabEntry {
    readonly tab: DockTab
    readonly key: string
    readonly order: number
    readonly button: HTMLButtonElement
    readonly badge: HTMLElement
    readonly panel: HTMLElement
    unmount: (() => void) | null
  }
  const entries: TabEntry[] = []
  let disposed = false
  /** 每个标签的激活态订阅（AI 用来清未读点）。 */
  const activeListeners = new Map<string, Set<(active: boolean) => void>>()
  const lastActive = new Map<string, boolean>()

  const notifyActive = (entry: TabEntry, active: boolean): void => {
    const previous = lastActive.get(entry.key)
    lastActive.set(entry.key, active)
    if (previous === active) return
    const listeners = activeListeners.get(entry.key)
    if (listeners === undefined) return
    for (const listener of [...listeners]) {
      try {
        listener(active)
      } catch (error) {
        console.warn('[bio-ui] dock 激活订阅者失败', error)
      }
    }
  }

  const h = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag)
    if (className !== undefined) element.className = className
    if (text !== undefined) element.textContent = text
    return element
  }

  const root = h('section', 'bio-dock')
  root.dataset['role'] = 'bottom-dock'
  root.hidden = true

  const head = h('div', 'bio-dock-head')
  const tabsHost = h('div', 'bio-dock-tabs')
  tabsHost.setAttribute('role', 'tablist')
  tabsHost.setAttribute('aria-label', '底部面板')
  const stateLabel = h('span', 'bio-dock-state')
  stateLabel.dataset['role'] = 'dock-status'
  const spacer = h('span', 'bio-dock-spacer')
  const collapseButton = h('button', 'bio-dock-action', '收起')
  collapseButton.type = 'button'
  collapseButton.dataset['role'] = 'dock-collapse'
  collapseButton.title = '收起底部面板（高度会记住）'
  head.append(tabsHost, stateLabel, spacer, collapseButton)

  const body = h('div', 'bio-dock-body')
  body.dataset['role'] = 'dock-content'
  root.append(head, body)

  const splitter = h('div', 'bio-dock-splitter')
  splitter.dataset['role'] = 'dock-splitter'
  splitter.title = '拖动调整底部面板高度'
  splitter.hidden = true

  /* ── 共享活动状态 ─────────────────────────────────────────── */

  const activityListeners = new Set<(event: DockActivityEvent) => void>()
  const commandListeners = new Set<(message: DockCommandMessage) => void>()
  const runningOwners = new Set<string>()
  let writer: string | null = null
  let revision = 0

  const emitActivity = (event: DockActivityEvent): void => {
    for (const listener of [...activityListeners]) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[bio-ui] dock 活动订阅者失败', error)
      }
    }
  }
  const notifyChange = (): void => {
    render()
    options.onChange?.()
  }

  const activity: DockActivity = {
    setRunning(owner, running) {
      if (typeof owner !== 'string' || owner === '') return
      const had = runningOwners.has(owner)
      if (running) runningOwners.add(owner)
      else runningOwners.delete(owner)
      if (had === running) return
      emitActivity({ type: 'running', owner, running })
      notifyChange()
    },
    isRunning(owner) {
      if (typeof owner === 'string' && owner !== '') return runningOwners.has(owner)
      return runningOwners.size > 0
    },
    isWriting() {
      return writer !== null
    },
    acquireWrite(owner) {
      if (typeof owner !== 'string' || owner === '') return null
      if (writer !== null) return null
      writer = owner
      emitActivity({ type: 'write', owner, writer })
      notifyChange()
      let released = false
      return () => {
        if (released) return
        released = true
        if (writer !== owner) return
        writer = null
        emitActivity({ type: 'write', owner, writer })
        notifyChange()
      }
    },
    revision() {
      return revision
    },
    noteDocumentChange() {
      revision += 1
      emitActivity({ type: 'revision', revision })
      notifyChange()
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      activityListeners.add(listener)
      return () => {
        activityListeners.delete(listener)
      }
    },
    appendCommandMessage(message) {
      if (message === null || typeof message !== 'object') return
      const text = typeof message.text === 'string' ? message.text : ''
      if (text === '') return
      const entry: DockCommandMessage = {
        kind: message.kind,
        text,
        at: typeof message.at === 'number' ? message.at : Date.now(),
      }
      for (const listener of [...commandListeners]) {
        try {
          listener(entry)
        } catch (error) {
          console.warn('[bio-ui] dock 命令历史订阅者失败', error)
        }
      }
      emitActivity({ type: 'command-message', message: entry })
    },
    subscribeCommandMessages(listener) {
      if (typeof listener !== 'function') return () => {}
      commandListeners.add(listener)
      return () => {
        commandListeners.delete(listener)
      }
    },
  }

  /* ── 尺寸 / 持久化 ───────────────────────────────────────── */

  const persist = (): void => {
    try {
      store.set(
        key,
        JSON.stringify({
          active: activeKey,
          collapsed,
          heights: Object.fromEntries(heights),
          widths: Object.fromEntries(widths),
        } satisfies DockPersistedState),
      )
    } catch (error) {
      warn(`[bio-ui] dock 尺寸保存失败：${String(error)}`)
    }
  }

  const heightOf = (_entryKey: string): number => {
    // 高度是共享值：优先命令标签（规范键），否则用当前标签/默认值。
    const value = heights.get('command') ?? heights.get(_entryKey)
    return clampDockHeight(
      value ?? defaultDockTabHeight('command'),
      viewportHeight(),
    )
  }

  const setAllHeights = (height: number): void => {
    for (const entry of entries) heights.set(entry.key, height)
  }

  const widthOf = (entryKey: string): number => {
    return clampDockTabWidth(widths.get(entryKey) ?? defaultDockTabWidth(entryKey))
  }

  const applyHeight = (): void => {
    const active = entries.find((entry) => entry.key === activeKey)
    if (root.hidden) return
    const height = collapsed
      ? DOCK_COLLAPSED_HEIGHT
      : active === undefined
        ? DOCK_DEFAULT_HEIGHT
        : heightOf(active.key)
    root.style.setProperty('height', `${height}px`)
    root.style.setProperty('flex', `0 0 ${height}px`)
    root.classList.toggle('is-collapsed', collapsed)
    splitter.hidden = collapsed || entries.length === 0
    collapseButton.textContent = collapsed ? '展开' : '收起'
    collapseButton.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
  }

  /* ── 渲染 ─────────────────────────────────────────────────── */

  const ordered = (): TabEntry[] =>
    [...entries].sort((left, right) => left.order - right.order || left.key.localeCompare(right.key))

  const resolveDefault = (): void => {
    if (userChose) return
    // 1) 持久化里有这个标签 → 恢复用户上次的选择（刷新后切回 AI 也成立）；
    // 2) 否则按 order 取最靠前的标签（命令 10 会覆盖先注册的 AI 20）。
    if (saved.active !== '' && entries.some((entry) => entry.key === saved.active)) {
      activeKey = saved.active
      return
    }
    const first = ordered()[0]
    activeKey = first?.key ?? ''
  }

  const render = (): void => {
    if (disposed) return
    const any = entries.length > 0
    root.hidden = !any
    splitter.hidden = !any || collapsed
    if (!any) {
      stateLabel.textContent = ''
      return
    }
    const wanted = entries.find((entry) => entry.key === activeKey)
    const active = wanted ?? ordered()[0]
    if (active !== undefined) activeKey = active.key
    for (const entry of entries) {
      const isActive = entry === active
      entry.button.classList.toggle('is-active', isActive)
      entry.button.setAttribute('aria-selected', isActive ? 'true' : 'false')
      entry.panel.hidden = !isActive
      entry.panel.classList.toggle('is-hidden', !isActive)
      notifyActive(entry, isActive)
      const badge = readBadge(entry)
      entry.badge.textContent = badge.text ?? dockBadgeText(badge.kind)
      entry.badge.className = `bio-dock-tab-badge is-${badge.kind}`
      entry.badge.hidden = badge.kind === 'idle' || (badge.text ?? dockBadgeText(badge.kind)) === ''
      entry.button.title = badge.title ?? entry.tab.title
    }
    const text = status().text
    stateLabel.textContent = text
    stateLabel.hidden = text === ''
    applyHeight()
  }

  function readBadge(entry: TabEntry): DockBadge {
    try {
      const badge = entry.tab.badge?.()
      if (badge !== null && typeof badge === 'object' && typeof badge.kind === 'string') {
        return badge
      }
    } catch (error) {
      console.warn('[bio-ui] dock 标签徽标求值失败', error)
    }
    return { kind: 'idle' }
  }

  function status(): { text: string; tone: 'warn' | 'muted' } {
    if (entries.length === 0) return { text: '', tone: 'muted' }
    const parts: string[] = []
    if (runningOwners.has('command') || writer === 'command') parts.push('命令运行中')
    if (runningOwners.has('ai') || writer === 'ai') parts.push('AI 运行中')
    const waiting = entries.some((entry) => {
      const badge = readBadge(entry)
      return badge.kind === 'waiting'
    })
    if (waiting) parts.push('等待确认')
    if (parts.length === 0) return { text: '', tone: 'muted' }
    return { text: parts.join(' · '), tone: 'warn' }
  }

  const makeContext = (entry: TabEntry): DockTabContext => ({
    doc,
    activity,
    isActive: () => entry.key === activeKey,
    subscribeActive: (listener) => {
      if (typeof listener !== 'function') return () => {}
      const set = activeListeners.get(entry.key) ?? new Set()
      set.add(listener)
      activeListeners.set(entry.key, set)
      return () => {
        set.delete(listener)
      }
    },
    activate: () => {
      activate(entry.tab.id)
    },
    collapse: () => setCollapsed(true),
    expand: () => setCollapsed(false),
    isCollapsed: () => collapsed,
    updateBadge: () => {
      updateBadges()
      options.onChange?.()
    },
    tabWidth: () => widthOf(entry.key),
    setTabWidth: (width) => {
      widths.set(entry.key, clampDockTabWidth(width))
      persist()
      options.onChange?.()
    },
    isMaximized: () => maximized,
    toggleMaximized: () => toggleMaximized(),
  })

  function updateBadges(): void {
    render()
  }

  /* ── 标签注册/激活 ────────────────────────────────────────── */

  function registerTab(tab: DockTab): () => void {
    if (disposed) return () => {}
    if (tab === null || typeof tab !== 'object') throw new Error('dock 标签必须是对象')
    if (typeof tab.id !== 'string' || tab.id === '') throw new Error('dock 标签缺少 id')
    if (typeof tab.key !== 'string' || tab.key === '') throw new Error('dock 标签缺少 key')
    if (typeof tab.mount !== 'function') throw new Error(`dock 标签 ${tab.id} 缺少 mount`)
    if (entries.some((entry) => entry.tab.id === tab.id)) {
      throw new Error(`dock 标签重复注册：${tab.id}`)
    }
    if (entries.some((entry) => entry.key === tab.key)) {
      throw new Error(`dock 标签 key 重复：${tab.key}`)
    }

    const button = h('button', 'bio-dock-tab')
    button.type = 'button'
    button.dataset['role'] = 'dock-tab'
    button.dataset['dockTab'] = tab.key
    button.dataset['dockId'] = tab.id
    button.setAttribute('role', 'tab')
    const icon = h('span', 'bio-dock-tab-icon', tab.icon ?? '')
    icon.hidden = tab.icon === undefined || tab.icon === ''
    const title = h('span', 'bio-dock-tab-title', tab.title)
    const badge = h('span', 'bio-dock-tab-badge')
    badge.dataset['role'] = 'dock-badge'
    badge.dataset['dockTab'] = tab.key
    badge.hidden = true
    button.append(icon, title, badge)
    button.addEventListener('click', () => {
      userChose = true
      activate(tab.id)
      tab.focus?.()
    })

    const panel = h('div', 'bio-dock-panel')
    panel.dataset['role'] = 'dock-panel'
    panel.dataset['dockTab'] = tab.key
    panel.dataset['dockId'] = tab.id
    panel.hidden = true

    const entry: TabEntry = {
      tab,
      key: tab.key,
      order:
        typeof tab.order === 'number' && Number.isFinite(tab.order) ? tab.order : 100,
      button,
      badge,
      panel,
      unmount: null,
    }
    entries.push(entry)
    tabsHost.append(button)
    body.append(panel)

    // 按 order 重排按钮（新注册的标签可能排在已注册的前面）。
    for (const orderedEntry of ordered()) tabsHost.append(orderedEntry.button)

    try {
      entry.unmount = tab.mount(panel, makeContext(entry))
    } catch (error) {
      warn(`[bio-ui] dock 标签 ${tab.id} 挂载失败：${String(error)}`)
      entry.unmount = null
    }

    resolveDefault()
    render()
    options.onChange?.()

    return () => {
      const index = entries.indexOf(entry)
      if (index < 0) return
      entries.splice(index, 1)
      try {
        entry.unmount?.()
      } catch (error) {
        warn(`[bio-ui] dock 标签 ${tab.id} 卸载失败：${String(error)}`)
      }
      button.remove()
      panel.remove()
      activeListeners.delete(tab.key)
      lastActive.delete(tab.key)
      if (activeKey === tab.key) {
        activeKey = ordered()[0]?.key ?? ''
        persist()
      }
      render()
      options.onChange?.()
    }
  }

  function activate(tabId: string, activateOptions: { focus?: boolean } = {}): boolean {
    const entry = entries.find((candidate) => candidate.tab.id === tabId)
    if (entry === undefined) return false
    activeKey = entry.key
    collapsed = false
    persist()
    render()
    options.onChange?.()
    if (activateOptions.focus === true) entry.tab.focus?.()
    return true
  }

  function activateIndex(index: number, activateOptions: { focus?: boolean } = {}): boolean {
    const list = ordered()
    const entry = list[index]
    if (entry === undefined) return false
    return activate(entry.tab.id, activateOptions)
  }

  function activateNumber(n: number): boolean {
    if (!Number.isInteger(n) || n < 1) return false
    return activateIndex(n - 1, { focus: false })
  }

  function focusActive(): boolean {
    const entry = entries.find((candidate) => candidate.key === activeKey) ?? ordered()[0]
    if (entry === undefined) return false
    collapsed = false
    persist()
    render()
    options.onChange?.()
    entry.tab.focus?.()
    return true
  }

  function setCollapsed(next: boolean): void {
    if (collapsed === next) return
    collapsed = next
    persist()
    render()
    options.onChange?.()
  }

  function toggleCollapsed(): boolean {
    setCollapsed(!collapsed)
    return collapsed
  }

  let preMaxHeight: number | null = null
  function toggleMaximized(): boolean {
    if (entries.length === 0) return false
    const entry = entries.find((candidate) => candidate.key === activeKey)
    if (!maximized) {
      preMaxHeight = heightOf(activeKey)
      const large = Math.max(320, Math.round(viewportHeight() * 0.55))
      setAllHeights(clampDockHeight(large, viewportHeight()))
      maximized = true
    } else {
      setAllHeights(preMaxHeight ?? defaultDockTabHeight('command'))
      preMaxHeight = null
      maximized = false
    }
    void entry
    collapsed = false
    persist()
    render()
    options.onChange?.()
    return maximized
  }

  function handleTyping(char: string): boolean {
    if (entries.length === 0) return false
    const target = ordered().find((entry) => entry.tab.focusOnTyping === true)
    if (target === undefined) return false
    activeKey = target.key
    collapsed = false
    userChose = true
    persist()
    render()
    options.onChange?.()
    try {
      if (typeof target.tab.typeText === 'function') target.tab.typeText(char)
      else target.tab.focus?.()
    } catch (error) {
      warn(`[bio-ui] dock 标签 ${target.tab.id} 输入失败：${String(error)}`)
    }
    return true
  }

  /* ── 拖动高度 ─────────────────────────────────────────────── */

  let dragStart: { y: number; height: number; key: string } | null = null

  const onSplitterMove = (event: Event): void => {
    if (dragStart === null) return
    const mouse = event as MouseEvent
    const y = typeof mouse.clientY === 'number' ? mouse.clientY : dragStart.y
    const next = clampDockHeight(dragStart.height - (y - dragStart.y), viewportHeight())
    setAllHeights(next)
    applyHeight()
  }
  const onSplitterUp = (): void => {
    if (dragStart === null) return
    dragStart = null
    persist()
    doc.removeEventListener('mousemove', onSplitterMove)
    doc.removeEventListener('mouseup', onSplitterUp)
    options.onChange?.()
  }
  splitter.addEventListener('mousedown', (event) => {
    const mouse = event as MouseEvent
    if (typeof mouse.preventDefault === 'function') mouse.preventDefault()
    const entry = entries.find((candidate) => candidate.key === activeKey)
    if (entry === undefined) return
    if (typeof mouse.clientY !== 'number') return
    dragStart = { y: mouse.clientY, height: heightOf(entry.key), key: entry.key }
    doc.addEventListener('mousemove', onSplitterMove)
    doc.addEventListener('mouseup', onSplitterUp)
  })

  collapseButton.addEventListener('click', () => toggleCollapsed())

  // 初始（没有标签时）也保持隐藏；第一个标签注册后才出现。
  render()

  return {
    element: root,
    splitter,
    activity,
    registerTab,
    hasTabs: () => entries.length > 0,
    hasTab: (tabId) => entries.some((entry) => entry.tab.id === tabId),
    activeTabId: () => entries.find((entry) => entry.key === activeKey)?.tab.id ?? null,
    activeTabKey: () => (entries.some((entry) => entry.key === activeKey) ? activeKey : null),
    tabs: () => ordered().map((entry) => ({ id: entry.tab.id, key: entry.key, title: entry.tab.title })),
    activate,
    activateIndex,
    focusActive,
    handleTyping,
    activateNumber,
    toggleCollapsed,
    setCollapsed,
    isCollapsed: () => collapsed,
    toggleMaximized,
    isMaximized: () => maximized,
    isEmpty: () => entries.length === 0,
    status,
    updateBadges,
    contains: (node) => isInside(root, node) || isInside(splitter, node),
    dispose() {
      if (disposed) return
      disposed = true
      doc.removeEventListener('mousemove', onSplitterMove)
      doc.removeEventListener('mouseup', onSplitterUp)
      for (const entry of [...entries]) {
        try {
          entry.unmount?.()
        } catch (error) {
          warn(`[bio-ui] dock 标签 ${entry.tab.id} 卸载失败：${String(error)}`)
        }
      }
      entries.length = 0
      activityListeners.clear()
      commandListeners.clear()
      activeListeners.clear()
      root.remove()
      splitter.remove()
    },
  }
}

/**
 * 普通字符自动切命令标签的门槛（外壳键盘监听用）。
 *
 * 只判"可打印单字符 + 无修饰键 + 不在输入/对话框里 + 事件未处理"，
 * 具体切哪个标签由 dock 决定（`focusOnTyping`）。
 */
export function shouldDockTyping(event: {
  readonly key?: unknown
  readonly ctrlKey?: unknown
  readonly metaKey?: unknown
  readonly altKey?: unknown
  readonly isComposing?: unknown
  readonly defaultPrevented?: unknown
  readonly target?: unknown
}, doc: Document): boolean {
  if (event.defaultPrevented === true) return false
  if (event.ctrlKey === true || event.metaKey === true || event.altKey === true) return false
  if (event.isComposing === true) return false
  if (!isTypingChar(event.key)) return false
  if (isEditableTarget(event.target)) return false
  return !hasVisibleDialog(doc)
}

/**
 * dock 的样式（P235）。
 *
 * 只使用 token；几何值（高度/宽度）由 `style.setProperty` 在运行时写入，
 * 因此这里不写死尺寸。两个 panel 始终在 DOM 里，靠 `hidden` 切换：
 * 命令运行中切走不打断命令，AI 的流式气泡也不会被清掉。
 */
export const DOCK_STYLES = `
.bio-dock-splitter {
  flex: 0 0 4px;
  height: 4px;
  cursor: ns-resize;
  background: transparent;
  border-top: 1px solid var(--bio-line);
}
.bio-dock-splitter:hover {
  background: var(--bio-hover);
}
.bio-dock-splitter[hidden] {
  display: none;
}
.bio-dock {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-panel);
  border-top: 1px solid var(--bio-accent-border);
}
.bio-dock[hidden] {
  display: none;
}
.bio-dock.is-collapsed .bio-dock-body {
  display: none;
}
.bio-dock-head {
  flex: 0 0 34px;
  height: 34px;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 0 var(--bio-space-2);
  background: var(--bio-bar);
  border-bottom: 1px solid var(--bio-line);
  min-width: 0;
}
.bio-dock-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  min-width: 0;
  height: 100%;
}
.bio-dock-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  max-width: 260px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.bio-dock-tab:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}
.bio-dock-tab.is-active {
  color: var(--bio-text);
  border-bottom-color: var(--bio-accent);
  background: var(--bio-panel);
}
.bio-dock-tab-icon {
  color: var(--bio-accent-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-dock-tab-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 16px;
  border: 1px solid var(--bio-line);
  color: var(--bio-muted);
  background: var(--bio-chip-bg);
}
.bio-dock-tab-badge[hidden] {
  display: none;
}
.bio-dock-tab-badge.is-running {
  color: var(--bio-accent-text);
  border-color: var(--bio-accent-border);
}
.bio-dock-tab-badge.is-waiting {
  color: var(--bio-warn);
  border-color: var(--bio-accent-border);
}
.bio-dock-tab-badge.is-unread {
  color: var(--bio-ok);
  border-color: var(--bio-ok);
}
.bio-dock-tab-badge.is-error {
  color: var(--bio-error-text);
  border-color: var(--bio-error-text);
}
.bio-dock-state {
  color: var(--bio-accent-text);
  font-size: 11.5px;
  white-space: nowrap;
}
.bio-dock-state[hidden] {
  display: none;
}
.bio-dock-spacer {
  flex: 1 1 auto;
}
.bio-dock-action {
  flex: none;
  height: 22px;
  padding: 0 9px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.bio-dock-action:hover {
  background: var(--bio-hover);
  color: var(--bio-text);
}
.bio-dock-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.bio-dock-panel {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.bio-dock-panel[hidden] {
  display: none;
}
/* 状态栏汇总项：空闲时文案为空，整颗按钮隐藏（不占位）。 */
.bio-status-item:empty {
  display: none;
}
`
