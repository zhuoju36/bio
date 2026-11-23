import type {
  PanelDescriptor,
  PanelContext,
  RegionContribution,
  SettingsSection,
  Shell,
  ShellOptions,
  SlotId,
  WorkspaceInfo,
} from './types.ts'
import { LEGACY_PREFIX, normalizeNamespacedId } from './namespace.ts'
import { createLocalStorageLayoutStore, createShellLayout } from './layout.ts'
import type { ResizableSlotId, ShellLayout } from './layout.ts'
import { RegionRegistry } from './regions.ts'
import { SHELL_STYLES } from './styles.ts'

/**
 * UI 外壳：**只做四件事**——摆放槽位、管理标签、挂载/卸载面板、
 * 维护区域（region）的挂载时序。
 *
 * 它不知道面板里是什么：3D 视口、结果表、属性编辑器都只是"面板"；
 * 它也不知道区域里是什么：贡献由插件 `render`，外壳只保证"谁先谁后、
 * 谁卸载谁"。
 */

const SLOT_IDS = ['left', 'main', 'right', 'bottom', 'ai'] as const satisfies readonly SlotId[]

/** 可以折叠/拖拽的槽位。 */
const COLLAPSIBLE_SLOTS = ['left', 'right', 'bottom'] as const satisfies readonly ResizableSlotId[]

/** 折叠快捷键：F9 左、F10 底、F11 右（F5 留给"求解"，外壳不绑定）。 */
const SHORTCUTS: Readonly<Record<string, ResizableSlotId>> = {
  F9: 'left',
  F10: 'bottom',
  F11: 'right',
}

const SHORTCUT_LABELS: Readonly<Record<ResizableSlotId, string>> = {
  left: 'F9',
  right: 'F11',
  bottom: 'F10',
}

const SLOT_LABELS: Readonly<Record<ResizableSlotId, string>> = {
  left: '左栏',
  right: '右栏',
  bottom: '底栏',
}

/** 一个槽位的运行时状态。 */
interface SlotState {
  readonly id: SlotId
  readonly root: HTMLElement
  /** 槽位头（标签栏）；左栏是平台自己的标题区。 */
  readonly header: HTMLElement
  /** 标签容器；左栏是活动栏（图标+标题）。 */
  readonly tabs: HTMLElement
  readonly body: HTMLElement
  readonly panels: PanelDescriptor[]
  readonly tabButtons: Map<string, HTMLElement>
  activeId: string | null
  unmount: (() => void) | null
}

/**
 * 创建 UI 外壳。
 *
 * 布局与持久化的契约见 `types.ts`（`SlotId` / `PanelDescriptor` /
 * `RegionContribution`）——并行开发的其他插件按那份契约写即可。
 */
export function createShell(options: ShellOptions): Shell {
  const root = options.root
  // 测试里 root 来自 DOM 替身；用 ownerDocument 而不是全局 document，
  // 这样外壳不需要"先污染 globalThis 再测"。
  const doc: Document = root.ownerDocument ?? document

  /** 极简元素构造器（只吃当前文档，避免依赖全局 document）。 */
  const h = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (text !== undefined) element.textContent = text
    return element
  }

  const style = h('style')
  style.textContent = SHELL_STYLES
  doc.head.appendChild(style)

  root.classList.add('bio-root')
  root.textContent = ''

  // ── 布局状态（尺寸/折叠/持久化） ──────────────────────────────
  const layout: ShellLayout = createShellLayout({
    store: options.layoutStore ?? createLocalStorageLayoutStore(),
    ...(options.layoutKey !== undefined ? { key: options.layoutKey } : {}),
  })

  const shellEl = h('div', 'bio-shell')

  // ── 左栏（平台所有：标题/工作区/设置 + 插件面板） ──────────────
  const leftRoot = h('aside', 'bio-slot bio-slot-left')
  leftRoot.dataset['slot'] = 'left'

  const railHeader = h('header', 'bio-rail-header')
  const railTitleRow = h('div', 'bio-rail-title-row')
  const titleEl = h('h1', 'bio-rail-title', options.title ?? 'bio')
  const railActions = h('div', 'bio-rail-actions')
  const settingsButton = h('button', 'bio-icon-button', '⚙')
  settingsButton.type = 'button'
  settingsButton.title = '设置'
  settingsButton.addEventListener('click', () => openSettings())
  const leftCollapseButton = h('button', 'bio-icon-button', '−')
  leftCollapseButton.type = 'button'
  leftCollapseButton.title = `收起左栏（${SHORTCUT_LABELS.left}）`
  leftCollapseButton.addEventListener('click', () => toggleCollapsed('left'))
  railActions.append(settingsButton, leftCollapseButton)
  railTitleRow.append(titleEl, railActions)
  const subtitleEl = h('p', 'bio-rail-subtitle', options.subtitle ?? '')
  railHeader.append(railTitleRow, subtitleEl)

  const workspaceRow = h('div', 'bio-rail-workspace')
  const workspaceSelect = h('select', 'bio-workspace-select')
  workspaceSelect.addEventListener('change', () => selectWorkspace(workspaceSelect.value))
  workspaceRow.append(workspaceSelect)

  const leftActivity = h('nav', 'bio-left-activity')
  const leftBody = h('div', 'bio-slot-body')
  leftRoot.append(railHeader, workspaceRow, leftActivity, leftBody)

  // ── 其它槽位 ────────────────────────────────────────────────
  const makeSlot = (id: SlotId): SlotState => {
    const slotRoot = h('section', `bio-slot bio-slot-${id}`)
    slotRoot.dataset['slot'] = id
    const header = h('div', 'bio-slot-head')
    const tabs = h('div', 'bio-slot-tabs')
    const actions = h('div', 'bio-slot-actions')
    header.append(tabs, actions)
    const body = h('div', 'bio-slot-body')
    slotRoot.append(header, body)

    if (id === 'right' || id === 'bottom') {
      const collapseButton = h('button', 'bio-icon-button', '−')
      collapseButton.type = 'button'
      const slotId: ResizableSlotId = id
      collapseButton.title = `收起${SLOT_LABELS[slotId]}（${SHORTCUT_LABELS[slotId]}）`
      collapseButton.addEventListener('click', () => toggleCollapsed(slotId))
      actions.append(collapseButton)
    }

    return {
      id,
      root: slotRoot,
      header,
      tabs,
      body,
      panels: [],
      tabButtons: new Map(),
      activeId: null,
      unmount: null,
    }
  }

  const leftSlot: SlotState = {
    id: 'left',
    root: leftRoot,
    header: railHeader,
    tabs: leftActivity,
    body: leftBody,
    panels: [],
    tabButtons: new Map(),
    activeId: null,
    unmount: null,
  }
  const slots: Record<SlotId, SlotState> = {
    left: leftSlot,
    main: makeSlot('main'),
    right: makeSlot('right'),
    bottom: makeSlot('bottom'),
    ai: makeSlot('ai'),
  }

  // ── 拖动分隔条 ──────────────────────────────────────────────
  const makeSplitter = (slotId: ResizableSlotId): HTMLElement => {
    const splitter = h('div', `bio-splitter bio-splitter-${slotId}`)
    splitter.title = slotId === 'bottom' ? '拖动调整底栏高度' : '拖动调整栏宽'
    splitter.addEventListener('mousedown', (event) => {
      const mouse = event as MouseEvent
      if (typeof mouse.clientX !== 'number') return
      if (typeof mouse.preventDefault === 'function') mouse.preventDefault()
      const startX = mouse.clientX
      const startY = typeof mouse.clientY === 'number' ? mouse.clientY : 0
      const startSize =
        slotId === 'left' ? layout.state.left : slotId === 'right' ? layout.state.right : layout.state.bottom

      const onMove = (moveEvent: Event): void => {
        const move = moveEvent as MouseEvent
        if (slotId === 'bottom') {
          const y = typeof move.clientY === 'number' ? move.clientY : startY
          layout.setSize('bottom', startSize - (y - startY))
        } else if (slotId === 'left') {
          layout.setSize('left', startSize + (move.clientX - startX))
        } else {
          layout.setSize('right', startSize - (move.clientX - startX))
        }
      }
      const onUp = (): void => {
        doc.removeEventListener('mousemove', onMove)
        doc.removeEventListener('mouseup', onUp)
      }
      doc.addEventListener('mousemove', onMove)
      doc.addEventListener('mouseup', onUp)
    })
    return splitter
  }

  const leftSplitter = makeSplitter('left')
  const rightSplitter = makeSplitter('right')
  const bottomSplitter = makeSplitter('bottom')

  const mainRow = h('div', 'bio-main-row')
  mainRow.append(leftRoot, leftSplitter, slots.main.root, rightSplitter, slots.right.root)

  // ── AI 条（外壳画 ✦ 和容器，输入框/上下文 chip 由 AI 插件渲染） ──
  const aiRoot = slots.ai.root
  aiRoot.classList.add('bio-ai')
  const aiStar = h('span', 'bio-ai-star', '✦')
  // 没有 AI 面板时给一句空态提示，避免只剩一个 ✦ 的 38px 空条；
  // 面板一挂上就隐藏（输入框的占位文案由 AI 面板自己决定）
  const aiPlaceholder = h('span', 'bio-ai-placeholder', '用自然语言操作…')
  aiRoot.insertBefore(aiStar, aiRoot.firstChild)
  aiRoot.insertBefore(aiPlaceholder, slots.ai.header)

  // ── 状态栏 ──────────────────────────────────────────────────
  const statusBar = h('footer', 'bio-status')
  const statusText = h('span', 'bio-status-text', '就绪')
  const statusToggles = h('div', 'bio-status-toggles')
  statusBar.append(statusText, statusToggles)

  shellEl.append(
    mainRow,
    bottomSplitter,
    slots.bottom.root,
    aiRoot,
    statusBar,
  )
  root.append(shellEl)

  // ── 提示浮层 ────────────────────────────────────────────────
  const toasts = h('div', 'bio-toasts')
  root.append(toasts)

  // ── 设置抽屉 ────────────────────────────────────────────────
  const settingsDrawer = h('div', 'bio-settings')
  const settingsPanel = h('div', 'bio-settings-panel')
  const settingsHeader = h('header', 'bio-settings-header')
  const settingsTitle = h('h2', '', '设置')
  const settingsClose = h('button', 'bio-settings-close', '✕')
  settingsClose.type = 'button'
  settingsClose.title = '关闭（Esc）'
  settingsClose.addEventListener('click', () => closeSettings())
  settingsHeader.append(settingsTitle, settingsClose)
  // 布局参照 DSH：左侧分区导航，右侧内容栏，一次只看一个分区
  const settingsNav = h('nav', 'bio-settings-nav')
  const settingsBody = h('div', 'bio-settings-body')
  settingsPanel.append(settingsHeader, settingsNav, settingsBody)
  settingsDrawer.append(settingsPanel)
  settingsDrawer.addEventListener('click', (event) => {
    if (event.target === settingsDrawer) closeSettings()
  })
  root.append(settingsDrawer)

  // ── 状态 ────────────────────────────────────────────────────
  let workspaces: WorkspaceInfo[] = [...(options.workspaces ?? [])]
  let activeWorkspace: WorkspaceInfo | null = null
  const panels = new Map<string, PanelDescriptor>()
  const settingsSections = new Map<string, SettingsSection>()
  let settingsUnmounts: (() => void)[] = []
  let settingsOpen = false
  /** 工作区切换的订阅者（插件用它拿到通知）。 */
  const workspaceHandlers = new Set<(workspace: WorkspaceInfo) => void>()
  /** 当前选中的设置分区。 */
  let activeSectionId: string | null = null
  /** 已挂载面板的 id（用于判定 `region()`/`setData()` 是否还合法）。 */
  const activeMounts = new Set<string>()
  /** `main`/`ai` 这类不可持久化槽位的临时隐藏。 */
  const hiddenSlots = new Set<SlotId>()
  const settingsNavItems = new Map<string, HTMLElement>()
  const statusToggleButtons = new Map<ResizableSlotId, HTMLButtonElement>()

  // ── 区域注册表（组合点） ─────────────────────────────────────
  const regions = new RegionRegistry({ createContainer: () => doc.createElement('div') })

  // ── 工作区 ──────────────────────────────────────────────────
  const renderWorkspaces = (): void => {
    workspaceSelect.textContent = ''
    if (workspaces.length === 0) {
      const option = h('option', '', '无工作区')
      option.value = ''
      workspaceSelect.append(option)
      workspaceSelect.disabled = true
      workspaceRow.style.display = 'none'
      return
    }
    workspaceRow.style.display = ''
    workspaceSelect.disabled = false
    for (const workspace of workspaces) {
      const option = h('option', '', workspace.name)
      option.value = workspace.id
      if (workspace.id === activeWorkspace?.id) option.selected = true
      workspaceSelect.append(option)
    }
    workspaceSelect.title = activeWorkspace?.description ?? ''
  }

  const selectWorkspace = (id: string): void => {
    const workspace = workspaces.find((candidate) => candidate.id === id)
    if (!workspace || workspace.id === activeWorkspace?.id) return
    activeWorkspace = workspace
    workspaceSelect.value = workspace.id
    workspaceSelect.title = workspace.description ?? ''
    for (const slot of Object.values(slots)) remountActive(slot)
    options.onWorkspaceChange?.(workspace)
    for (const handler of [...workspaceHandlers]) {
      try {
        handler(workspace)
      } catch (error) {
        console.error('[bio-ui] 工作区切换处理器失败', error)
      }
    }
  }

  // ── 可见性 / 布局 ───────────────────────────────────────────
  const slotHasPanels = (slotId: SlotId): boolean => slots[slotId].panels.length > 0

  /**
   * 槽位当前是否可见。
   *
   * 规则：
   *  - `main` 画布常显（没有视口面板时是"空画布"，不是布局坏掉）；
   *  - `ai` 常驻（38px），只有显式 `setSlotVisible('ai', false)` 才隐藏；
   *  - `left`/`right`/`bottom` 没面板时自动隐藏，不留空条（左栏尤其重要：
   *    没有结构树面板时不该留一条空白栏）。
   */
  const slotVisible = (slotId: SlotId): boolean => {
    if (hiddenSlots.has(slotId)) return false
    if (slotId === 'main' || slotId === 'ai') return true
    if (!slotHasPanels(slotId)) return false
    return !layout.state.collapsed[slotId]
  }

  const applyVisibility = (): void => {
    for (const slotId of SLOT_IDS) {
      slots[slotId].root.classList.toggle('is-hidden', !slotVisible(slotId))
    }
    leftSplitter.classList.toggle('is-hidden', !slotVisible('left'))
    rightSplitter.classList.toggle('is-hidden', !slotVisible('right'))
    bottomSplitter.classList.toggle('is-hidden', !slotVisible('bottom'))
    for (const [slotId, button] of statusToggleButtons) {
      button.classList.toggle('is-active', slotVisible(slotId))
      button.disabled = !slotHasPanels(slotId)
    }
    // 左栏只有一个面板时不画活动栏：设计稿左栏直接就是树
    leftActivity.style.display = leftSlot.panels.length > 1 ? '' : 'none'
    aiPlaceholder.style.display = slotHasPanels('ai') ? 'none' : ''
  }

  const applyLayout = (): void => {
    shellEl.style.setProperty('--bio-left-width', `${layout.state.left}px`)
    shellEl.style.setProperty('--bio-right-width', `${layout.state.right}px`)
    shellEl.style.setProperty('--bio-bottom-height', `${layout.state.bottom}px`)
    applyVisibility()
  }

  /** 折叠/展开一个可折叠槽位（没有面板时不动作，避免展开一条空栏）。 */
  const toggleCollapsed = (slotId: ResizableSlotId): void => {
    if (!slotHasPanels(slotId)) return
    const collapsed = layout.toggle(slotId)
    if (!collapsed) ensureActive(slots[slotId])
  }

  /** 确保槽位有活动面板（注册/展开之后调用）。 */
  const ensureActive = (slot: SlotState): void => {
    if (slot.activeId === null && slot.panels.length > 0) activate(slot, slot.panels[0]!.id)
  }

  /** 让槽位可见（打开面板时用）。 */
  const revealSlot = (slotId: SlotId): void => {
    hiddenSlots.delete(slotId)
    if (slotId === 'left' || slotId === 'right' || slotId === 'bottom') {
      layout.setCollapsed(slotId, false)
    }
    applyVisibility()
  }

  // ── 面板挂载 ────────────────────────────────────────────────
  const panelContext = (panel: PanelDescriptor): PanelContext => ({
    workspaceId: activeWorkspace?.id ?? null,
    flash: () => {
      const tab = slots[panel.slot].tabButtons.get(panel.id)
      if (tab === undefined) return
      tab.classList.add('is-flash')
      setTimeout(() => tab.classList.remove('is-flash'), 600)
    },
    region: (name) => {
      if (!activeMounts.has(panel.id)) {
        throw new Error(`面板 ${panel.id} 已不在挂载状态，region() 只能在 mount 期间调用`)
      }
      if (!(panel.regions ?? []).includes(name)) {
        throw new Error(
          `面板 ${panel.id} 未声明区域 ${name}（请写在 PanelDescriptor.regions 里）`,
        )
      }
      return regions.declare(name, panel.id, {
        workspaceId: activeWorkspace?.id ?? null,
        data: undefined,
      })
    },
    setData: (data) => {
      // 异步回填常发生在面板被切走之后：忽略即可，不要因为"晚到的数据"炸掉调用方
      if (!activeMounts.has(panel.id)) return
      regions.setData(panel.id, data)
    },
  })

  /** 卸载槽位当前挂载的面板与其区域贡献。 */
  const releaseActive = (slot: SlotState): void => {
    const panelId = slot.activeId
    try {
      if (slot.unmount !== null) {
        try {
          slot.unmount()
        } catch (error) {
          console.error('[bio-ui] 面板卸载失败', panelId, error)
        }
        slot.unmount = null
      }
    } finally {
      if (panelId !== null) {
        activeMounts.delete(panelId)
        regions.releaseOwner(panelId)
      }
    }
  }

  const activate = (slot: SlotState, panelId: string): void => {
    const panel = slot.panels.find((candidate) => candidate.id === panelId)
    if (panel === undefined) return
    releaseActive(slot)
    slot.activeId = panelId
    slot.body.textContent = ''
    for (const [id, tab] of slot.tabButtons) tab.classList.toggle('is-active', id === panelId)
    activeMounts.add(panelId)
    try {
      const unmount = panel.mount(slot.body, panelContext(panel))
      // 插件是 JS：漏写 return 不该让外壳在切换时 TypeError
      slot.unmount = typeof unmount === 'function' ? unmount : null
    } catch (error) {
      console.error('[bio-ui] 面板挂载失败', panel.id, error)
      slot.body.textContent = `面板 ${panel.id} 挂载失败：${String(error)}`
      activeMounts.delete(panel.id)
      regions.releaseOwner(panel.id)
      slot.unmount = null
    }
  }

  const remountActive = (slot: SlotState): void => {
    if (slot.activeId !== null) activate(slot, slot.activeId)
  }

  // ── 排序 ────────────────────────────────────────────────────
  /** 组的顺序取组内最小 order；未分组面板用自己的 order。 */
  const groupRank = (slot: SlotState, panel: PanelDescriptor): number => {
    if (panel.group === undefined) return panel.order ?? 100
    let rank = Number.POSITIVE_INFINITY
    for (const candidate of slot.panels) {
      if (candidate.group === panel.group) rank = Math.min(rank, candidate.order ?? 100)
    }
    return Number.isFinite(rank) ? rank : (panel.order ?? 100)
  }

  const sortSlotPanels = (slot: SlotState): void => {
    slot.panels.sort((a, b) => {
      const byGroup = groupRank(slot, a) - groupRank(slot, b)
      if (byGroup !== 0) return byGroup
      const byGroupName = (a.group ?? '').localeCompare(b.group ?? '')
      if (byGroupName !== 0) return byGroupName
      return (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title)
    })
  }

  // ── 标签 / 活动栏 ───────────────────────────────────────────
  const renderSlot = (slot: SlotState): void => {
    if (slot.id === 'left') {
      renderLeftActivity()
      return
    }
    // ai 槽只有 38px：外壳不画标签栏，输入框/上下文 chip 由 AI 面板自己渲染
    if (slot.id === 'ai') {
      slot.header.style.display = 'none'
      return
    }
    slot.tabs.textContent = ''
    slot.tabButtons.clear()
    for (const panel of slot.panels) {
      const tab = h('button', 'bio-tab', panel.title)
      tab.type = 'button'
      tab.dataset['panel'] = panel.id
      if (panel.group !== undefined) tab.dataset['group'] = panel.group
      if (panel.id === slot.activeId) tab.classList.add('is-active')
      tab.addEventListener('click', () => {
        revealSlot(slot.id)
        activate(slot, panel.id)
      })
      slot.tabButtons.set(panel.id, tab)
      slot.tabs.append(tab)
    }
    // main 只有一个面板时不画标签栏（画布要满）；right/bottom 即使只有一个
    // 面板也要保留头部，否则折叠按钮没地方放
    slot.header.style.display = slot.panels.length > (slot.id === 'main' ? 1 : 0) ? '' : 'none'
  }

  /** 左栏活动栏：图标 + 标题，点谁显示谁（同一时刻只显示一个）。 */
  const renderLeftActivity = (): void => {
    leftActivity.textContent = ''
    leftSlot.tabButtons.clear()
    for (const panel of leftSlot.panels) {
      const button = h('button', 'bio-left-tab')
      button.type = 'button'
      button.title = panel.title
      button.dataset['panel'] = panel.id
      const icon = h('span', 'bio-left-tab-icon', panel.icon ?? '▦')
      const label = h('span', 'bio-left-tab-title', panel.title)
      button.append(icon, label)
      if (panel.id === leftSlot.activeId) button.classList.add('is-active')
      button.addEventListener('click', () => {
        revealSlot('left')
        activate(leftSlot, panel.id)
      })
      leftSlot.tabButtons.set(panel.id, button)
      leftActivity.append(button)
    }
  }

  // ── 状态栏开关 ──────────────────────────────────────────────
  const renderStatusToggles = (): void => {
    for (const slotId of COLLAPSIBLE_SLOTS) {
      const button = h('button', 'bio-status-toggle', SLOT_LABELS[slotId])
      button.type = 'button'
      button.title = `${SLOT_LABELS[slotId]}（${SHORTCUT_LABELS[slotId]}）`
      button.addEventListener('click', () => toggleCollapsed(slotId))
      statusToggleButtons.set(slotId, button)
      statusToggles.append(button)
    }
  }

  // ── 面板注册 ────────────────────────────────────────────────
  /** 校验区域声明：空名/重复都是插件写错，越早报越好。 */
  const validateRegions = (panel: PanelDescriptor): void => {
    const seen = new Set<string>()
    for (const name of panel.regions ?? []) {
      if (typeof name !== 'string' || name.trim() === '') {
        throw new Error(`面板 ${panel.id} 的 regions 含空区域名`)
      }
      if (seen.has(name)) {
        throw new Error(`面板 ${panel.id} 重复声明区域 ${name}`)
      }
      seen.add(name)
    }
  }

  const unregisterPanel = (panel: PanelDescriptor): void => {
    if (!panels.has(panel.id)) return
    const slot = slots[panel.slot]
    const index = slot.panels.indexOf(panel)
    if (index >= 0) slot.panels.splice(index, 1)
    if (slot.activeId === panel.id) {
      releaseActive(slot)
      slot.activeId = null
    }
    regions.releaseOwner(panel.id)
    panels.delete(panel.id)
    renderSlot(slot)
    ensureActive(slot)
    applyVisibility()
  }

  // ── 未知面板查找（兼容 legacy. 前缀） ────────────────────────
  const findPanel = (id: string): PanelDescriptor | undefined =>
    panels.get(id) ?? panels.get(`${LEGACY_PREFIX}${id}`)

  // ── 设置 ────────────────────────────────────────────────────
  /** 卸载当前分区的内容。 */
  const unmountActiveSection = (): void => {
    for (const unmount of settingsUnmounts) {
      try {
        unmount()
      } catch (error) {
        console.error('[bio-ui] 设置分区卸载失败', error)
      }
    }
    settingsUnmounts = []
  }

  const orderedSections = (): SettingsSection[] =>
    [...settingsSections.values()].sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title),
    )

  /** 只渲染当前选中的分区。 */
  const renderSettingsContent = (): void => {
    unmountActiveSection()
    settingsBody.textContent = ''
    const ordered = orderedSections()
    if (ordered.length === 0) {
      settingsBody.append(h('p', 'bio-muted', '尚无设置项。'))
      return
    }
    const section =
      ordered.find((candidate) => candidate.id === activeSectionId) ?? ordered[0]!
    activeSectionId = section.id
    for (const [id, item] of settingsNavItems) {
      item.classList.toggle('is-active', id === section.id)
    }

    const wrapper = h('section', 'bio-settings-section')
    wrapper.append(h('h3', '', section.title))
    if (section.description !== undefined) {
      wrapper.append(h('p', '', section.description))
    }
    const content = h('div', 'bio-settings-content')
    wrapper.append(content)
    settingsBody.append(wrapper)

    try {
      settingsUnmounts.push(section.render(content) ?? (() => {}))
    } catch (error) {
      content.textContent = `设置分区渲染失败：${String(error)}`
    }
  }

  /** 重建导航 + 内容。 */
  const renderSettings = (): void => {
    unmountActiveSection()
    settingsNav.textContent = ''
    settingsNavItems.clear()
    const ordered = orderedSections()
    if (ordered.length === 0) {
      settingsBody.textContent = ''
      settingsBody.append(h('p', 'bio-muted', '尚无设置项。'))
      return
    }
    if (!ordered.some((section) => section.id === activeSectionId)) {
      activeSectionId = ordered[0]!.id
    }
    for (const section of ordered) {
      const item = h('button', 'bio-settings-nav-item', section.title)
      item.type = 'button'
      item.dataset['section'] = section.id
      if (section.id === activeSectionId) item.classList.add('is-active')
      item.addEventListener('click', () => {
        activeSectionId = section.id
        renderSettingsContent()
      })
      settingsNavItems.set(section.id, item)
      settingsNav.append(item)
    }
    renderSettingsContent()
  }

  const openSettings = (sectionId?: string): void => {
    if (sectionId !== undefined) activeSectionId = sectionId
    if (!settingsOpen) {
      settingsOpen = true
      settingsDrawer.classList.add('is-open')
    }
    renderSettings()
  }

  const closeSettings = (): void => {
    if (!settingsOpen) return
    settingsOpen = false
    settingsDrawer.classList.remove('is-open')
  }

  // ── 快捷键（F9/F10/F11；F5 留给"求解"，这里不碰） ─────────────
  const onKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.defaultPrevented) return
    if (keyboard.key === 'Escape') {
      if (settingsOpen) closeSettings()
      return
    }
    const slotId = SHORTCUTS[keyboard.key]
    if (slotId === undefined) return
    if (keyboard.ctrlKey || keyboard.metaKey || keyboard.altKey || keyboard.shiftKey) return
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    toggleCollapsed(slotId)
  }
  doc.addEventListener('keydown', onKeyDown)
  const unsubscribeLayout = layout.subscribe(applyLayout)

  // ── 对外接口 ────────────────────────────────────────────────
  const shell: Shell = {
    get activeWorkspace() {
      return activeWorkspace
    },

    setWorkspaces(next) {
      workspaces = [...next]
      if (!activeWorkspace || !workspaces.some((w) => w.id === activeWorkspace!.id)) {
        activeWorkspace = workspaces[0] ?? null
      }
      renderWorkspaces()
      if (activeWorkspace) {
        for (const slot of Object.values(slots)) remountActive(slot)
      }
    },

    selectWorkspace,

    onWorkspaceChange(handler) {
      workspaceHandlers.add(handler)
      return () => workspaceHandlers.delete(handler)
    },

    registerPanel(panel) {
      if (!SLOT_IDS.includes(panel.slot)) {
        throw new Error(
          `面板 ${panel.id} 的槽位未知：${String(panel.slot)}` +
            `（可选 ${SLOT_IDS.join(' / ')}）`,
        )
      }
      const id = normalizeNamespacedId(panel.id, { kind: '面板 id' })
      const normalized: PanelDescriptor = id === panel.id ? panel : { ...panel, id }
      if (panels.has(id)) {
        throw new Error(`面板 id 重复：${id}`)
      }
      if (normalized.regions !== undefined) validateRegions(normalized)

      panels.set(id, normalized)
      const slot = slots[normalized.slot]
      slot.panels.push(normalized)
      sortSlotPanels(slot)
      renderSlot(slot)
      ensureActive(slot)
      applyVisibility()

      return () => unregisterPanel(normalized)
    },

    registerRegionContribution(contribution: RegionContribution) {
      return regions.register(contribution)
    },

    registerSettingsSection(section) {
      if (settingsSections.has(section.id)) {
        throw new Error(`设置分区 id 重复：${section.id}`)
      }
      settingsSections.set(section.id, section)
      if (settingsOpen) renderSettings()
      return () => {
        settingsSections.delete(section.id)
        if (settingsOpen) renderSettings()
      }
    },

    openPanel(panelId) {
      const panel = findPanel(panelId)
      if (panel === undefined) throw new Error(`未知面板：${panelId}`)
      revealSlot(panel.slot)
      activate(slots[panel.slot], panel.id)
      applyVisibility()
    },

    setSlotVisible(slotId, visible) {
      if (slotId === 'left' || slotId === 'right' || slotId === 'bottom') {
        layout.setCollapsed(slotId, !visible)
        if (visible) ensureActive(slots[slotId])
      } else {
        if (visible) hiddenSlots.delete(slotId)
        else hiddenSlots.add(slotId)
        applyVisibility()
      }
    },

    openSettings,
    closeSettings,

    setStatus(text) {
      statusText.textContent = text
    },

    notify(message, kind = 'info') {
      const toast = h('div', `bio-toast bio-toast-${kind}`, message)
      toasts.append(toast)
      setTimeout(() => {
        toast.classList.add('is-leaving')
        setTimeout(() => toast.remove(), 240)
      }, 2600)
    },

    destroy() {
      doc.removeEventListener('keydown', onKeyDown)
      unsubscribeLayout()
      for (const slot of Object.values(slots)) releaseActive(slot)
      for (const unmount of settingsUnmounts) {
        try {
          unmount()
        } catch (error) {
          console.error('[bio-ui] 设置分区卸载失败', error)
        }
      }
      settingsUnmounts = []
      root.textContent = ''
      style.remove()
    },
  }

  // ── 初始渲染 ────────────────────────────────────────────────
  renderStatusToggles()
  renderWorkspaces()
  if (workspaces.length > 0) {
    activeWorkspace = workspaces[0]!
    workspaceSelect.value = activeWorkspace.id
  }
  for (const slot of Object.values(slots)) renderSlot(slot)
  applyLayout()

  return shell
}
