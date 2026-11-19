import type {
  PanelDescriptor,
  PanelContext,
  SettingsSection,
  Shell,
  ShellOptions,
  SlotId,
  WorkspaceInfo,
} from './types.ts'
import { SHELL_STYLES } from './styles.ts'

/** 极简元素构造器。 */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 一个槽位的运行时状态。 */
interface SlotState {
  readonly root: HTMLElement
  readonly tabs: HTMLElement
  readonly body: HTMLElement
  readonly panels: PanelDescriptor[]
  activeId: string | null
  unmount: (() => void) | null
}

/**
 * 创建 UI 外壳。
 *
 * 外壳**只做三件事**：摆放槽位、管理标签、在切换时挂载/卸载面板。
 * 它不知道面板里是什么——3D 视口、结果表、属性编辑器都只是"面板"。
 */
export function createShell(options: ShellOptions): Shell {
  const style = document.createElement('style')
  style.textContent = SHELL_STYLES
  document.head.appendChild(style)

  const root = options.root
  root.classList.add('bio-root')
  root.textContent = ''

  const shellEl = h('div', 'bio-shell')

  // ── 左栏（平台所有） ────────────────────────────────────────
  const rail = h('aside', 'bio-rail')
  const header = h('header', 'bio-rail-header')
  const titleEl = h('h1', '', options.title ?? 'bio')
  const subtitleEl = h('p', 'bio-rail-subtitle', options.subtitle ?? '')
  header.append(titleEl, subtitleEl)

  const workspaceSection = h('section', 'bio-rail-section')
  const workspaceLabel = h('h2', '', '工作区')
  const workspaceSelect = h('select', 'bio-workspace-select')
  workspaceSelect.addEventListener('change', () => selectWorkspace(workspaceSelect.value))
  workspaceSection.append(workspaceLabel, workspaceSelect)

  const activitySection = h('section', 'bio-rail-section bio-rail-activity')
  activitySection.append(h('h2', '', '面板'))
  const activityList = h('ul', 'bio-activity')
  activitySection.append(activityList)

  const spacer = h('div', 'bio-rail-spacer')

  const footer = h('footer', 'bio-rail-footer')
  const settingsButton = h('button', 'bio-rail-action')
  settingsButton.type = 'button'
  settingsButton.innerHTML = '<span class="bio-rail-action-icon">⚙</span><span>设置</span>'
  settingsButton.addEventListener('click', () => openSettings())
  footer.append(settingsButton)

  rail.append(header, workspaceSection, activitySection, spacer, footer)

  // ── 槽位 ────────────────────────────────────────────────────
  const makeSlot = (id: SlotId): SlotState => {
    const slotRoot = h('section', `bio-slot bio-slot-${id}`)
    slotRoot.dataset['slot'] = id
    const tabs = h('div', 'bio-slot-tabs')
    const body = h('div', 'bio-slot-body')
    slotRoot.append(tabs, body)
    return { root: slotRoot, tabs, body, panels: [], activeId: null, unmount: null }
  }
  const slots: Record<SlotId, SlotState> = { main: makeSlot('main'), right: makeSlot('right') }

  // ── 状态栏 ──────────────────────────────────────────────────
  const statusBar = h('footer', 'bio-status')
  const statusText = h('span', 'bio-status-text', '就绪')
  statusBar.append(statusText)

  shellEl.append(rail, slots.main.root, slots.right.root, statusBar)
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

  // ── 工作区 ──────────────────────────────────────────────────
  const renderWorkspaces = (): void => {
    workspaceSelect.textContent = ''
    if (workspaces.length === 0) {
      const option = h('option', '', '无工作区')
      option.value = ''
      workspaceSelect.append(option)
      workspaceSelect.disabled = true
      workspaceSection.style.display = 'none'
      return
    }
    workspaceSection.style.display = ''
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
    const workspace = workspaces.find((w) => w.id === id)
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

  // ── 面板挂载 ────────────────────────────────────────────────
  const panelContext = (panel: PanelDescriptor): PanelContext => ({
    workspaceId: activeWorkspace?.id ?? null,
    flash: () => {
      const tab = slots[panel.slot].tabs.querySelector<HTMLElement>(
        `[data-panel="${panel.id}"]`,
      )
      tab?.classList.add('is-flash')
      setTimeout(() => tab?.classList.remove('is-flash'), 600)
    },
  })

  const activate = (slot: SlotState, panelId: string): void => {
    const panel = slot.panels.find((p) => p.id === panelId)
    if (!panel) return
    if (slot.unmount) {
      try {
        slot.unmount()
      } catch (error) {
        console.error('[bio-ui] 面板卸载失败', panel.id, error)
      }
      slot.unmount = null
    }
    slot.activeId = panelId
    slot.body.textContent = ''
    for (const tab of slot.tabs.querySelectorAll<HTMLElement>('[data-panel]')) {
      tab.classList.toggle('is-active', tab.dataset['panel'] === panelId)
    }
    try {
      slot.unmount = panel.mount(slot.body, panelContext(panel))
    } catch (error) {
      console.error('[bio-ui] 面板挂载失败', panel.id, error)
      slot.body.textContent = `面板 ${panel.id} 挂载失败：${String(error)}`
    }
  }

  const remountActive = (slot: SlotState): void => {
    if (slot.activeId) activate(slot, slot.activeId)
  }

  const renderTabs = (slot: SlotState): void => {
    slot.tabs.textContent = ''
    for (const panel of slot.panels) {
      const tab = h('button', 'bio-tab', panel.title)
      tab.type = 'button'
      tab.dataset['panel'] = panel.id
      if (panel.id === slot.activeId) tab.classList.add('is-active')
      tab.addEventListener('click', () => activate(slot, panel.id))
      slot.tabs.append(tab)
    }
    slot.tabs.style.display = slot.panels.length > 1 ? '' : 'none'
    slot.root.classList.toggle('is-empty', slot.panels.length === 0)
  }

  const renderActivity = (): void => {
    activityList.textContent = ''
    const ordered = [...panels.values()].sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title),
    )
    if (ordered.length === 0) {
      activityList.append(h('li', 'bio-activity-empty', '暂无面板'))
      return
    }
    for (const panel of ordered) {
      const item = h('li', 'bio-activity-item')
      const button = h('button', 'bio-activity-button')
      button.type = 'button'
      button.title = panel.title
      button.innerHTML = `<span class="bio-activity-icon">${panel.icon ?? '▦'}</span><span>${panel.title}</span>`
      const slot = slots[panel.slot]
      if (slot.activeId === panel.id && !slot.root.classList.contains('is-hidden')) {
        button.classList.add('is-active')
      }
      button.addEventListener('click', () => {
        const isHidden = slot.root.classList.contains('is-hidden')
        if (!isHidden && slot.activeId === panel.id) {
          // 再次点击当前面板 → 收起槽位
          slot.root.classList.add('is-hidden')
        } else {
          slot.root.classList.remove('is-hidden')
          activate(slot, panel.id)
        }
        renderActivity()
      })
      item.append(button)
      activityList.append(item)
    }
  }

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
    for (const item of settingsNav.querySelectorAll<HTMLElement>('[data-section]')) {
      item.classList.toggle('is-active', item.dataset['section'] === section.id)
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
      if (panels.has(panel.id)) {
        throw new Error(`面板 id 重复：${panel.id}`)
      }
      panels.set(panel.id, panel)
      const slot = slots[panel.slot]
      slot.panels.push(panel)
      slot.panels.sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title),
      )
      slot.root.classList.remove('is-hidden')
      renderTabs(slot)
      if (slot.activeId === null) activate(slot, panel.id)
      renderActivity()

      return () => {
        if (slot.activeId === panel.id) {
          if (slot.unmount) slot.unmount()
          slot.unmount = null
          slot.activeId = null
        }
        const index = slot.panels.indexOf(panel)
        if (index >= 0) slot.panels.splice(index, 1)
        panels.delete(panel.id)
        renderTabs(slot)
        if (slot.activeId === null && slot.panels.length > 0) {
          activate(slot, slot.panels[0]!.id)
        }
        renderActivity()
      }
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
      const panel = panels.get(panelId)
      if (!panel) throw new Error(`未知面板：${panelId}`)
      const slot = slots[panel.slot]
      slot.root.classList.remove('is-hidden')
      activate(slot, panelId)
      renderActivity()
    },

    setSlotVisible(slotId, visible) {
      slots[slotId].root.classList.toggle('is-hidden', !visible)
      renderActivity()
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
      for (const slot of Object.values(slots)) {
        if (slot.unmount) slot.unmount()
      }
      for (const unmount of settingsUnmounts) unmount()
      root.textContent = ''
      style.remove()
    },
  }

  settingsDrawer.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') closeSettings()
  })

  renderWorkspaces()
  if (workspaces.length > 0) {
    activeWorkspace = workspaces[0]!
    workspaceSelect.value = activeWorkspace.id
  }
  renderActivity()
  renderTabs(slots.main)
  renderTabs(slots.right)
  return shell
}
