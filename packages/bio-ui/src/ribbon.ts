/**
 * 功能区（Ribbon）——平台外壳的**命令骨架**。
 *
 * 为什么要有它：结构工程师的肌肉记忆来自 SAP2000（2016 之后）/ MIDAS / Revit /
 * Office。建模、定义、荷载、分析、结果这些操作按钮在菜单栏里是"藏起来的"，
 * 在功能区里是"看得见的"——用户可以一边翻选项卡一边发现"原来还能定义荷载组合"。
 * 所以本模块只做**机制**：
 *
 *  - 选项卡 / 分组 / 按钮的布局与切换；
 *  - 命令注册与排序，可用性（`enabled`）的集中刷新；
 *  - **占位按钮**：只写 `planned` 不写 `run` 的命令照常显示（禁用 + tooltip
 *    说明将来做什么），让"以后会有"也能被用户看到；
 *  - 折叠（`Ctrl+F1` / 双击选项卡 / 右侧按钮）与状态回调。
 *
 * 它不知道"梁"和"板"是什么，也不知道命令背后是哪个插件：命令由宿主（`app.js`
 * 的 facade）或插件通过 `shell.registerRibbonCommand` 注册。真正的建模/定义/
 * 荷载逻辑在后续阶段由各插件实现，本模块不改一行。
 *
 * ## 与 `bio-plugin-cad` 里那个 ribbon 的关系
 *
 * CAD 插件的 `client/ribbon.js` 是**面板内**的 AutoCAD 风格 ribbon，类名是
 * `bio-ribbon-*`，由插件自己注入样式。本模块是**外壳级**的整宽功能区，类名
 * 统一用 `bio-shell-ribbon-*`：并行开发时两边都不改对方的包，类名不撞车，
 * 同一个文档里可以同时存在（CAD 工作区面板里的 ribbon + 外壳功能区）。
 */

import { normalizeNamespacedId } from './namespace.ts'

/** 按钮尺寸：大按钮（图标在上、文字在下）/ 小按钮（图标 + 文字横排）。 */
export type RibbonButtonSize = 'large' | 'small'

/**
 * 平台默认的七个选项卡。
 *
 * 顺序即显示顺序：建模 → 定义 → 荷载 → 分析 → 结果 → 视图 → 工具。
 * 这是国内结构软件（SAP2000 中文版 / MIDAS / YJK / PKPM）共同的阅读顺序：
 * 先"画"，再"定义"，再"加荷载"，然后"算"和"看"，工具类放最后。
 */
export const PLATFORM_RIBBON_TABS: readonly { id: string; title: string }[] = [
  /**
   * 「文件」在建模之前：打开 / 保存 / 另存为 / 导入 / 导出。
   *
   * 放第一位是 Office/SAP 的共同习惯——用户找"打开"时视线扫的是最左侧。
   * 它属于**宿主级**能力（文件选择、下载由宿主实现），所以命令由宿主或工作台
   * 插件注册，平台只提供这个选项卡。
   */
  { id: 'file', title: '文件' },
  { id: 'model', title: '建模' },
  { id: 'define', title: '定义' },
  { id: 'load', title: '荷载' },
  { id: 'analysis', title: '分析' },
  { id: 'result', title: '结果' },
  { id: 'view', title: '视图' },
  { id: 'tools', title: '工具' },
]

/**
 * 一条功能区命令。
 *
 * `planned` 与 `run` 的关系（占位机制的核心）：
 *
 *  - 只写 `planned`、不写 `run` → **占位按钮**：禁用、不隐藏，tooltip 是
 *    `规划中：<note>`，让用户看到"将来会有什么"；
 *  - 写了 `run` → 可执行；`enabled` 可再按当前选择/求解状态收窄。
 *
 * 之所以把占位做成一等公民而不是"注释掉按钮"：任务是"先把架子搭好、功能陆续
 * 补充"，如果占位按钮不渲染，用户看不到路线图，后续补功能时也没法对照清单。
 */
export interface RibbonCommand {
  /** 全局唯一，形如 `struct.model.member`（命名空间规则同面板 id）。 */
  readonly id: string
  /**
   * 按钮文字。可以是**函数**：勾选态/模式类命令（`✓ 显示荷载`、`显示模式：点线`）
   * 需要在状态变化后换文字，`refresh()` 会重新求值。
   *
   * 之前只允许字符串，`refresh()` 也只能重算 enabled/tooltip，于是插件只能
   * "注销 + 用新标题重注册"来换文字——那会在点击瞬间重建按钮、丢焦点。
   */
  readonly title: string | (() => string)
  /** 所属选项卡，例如 `model` | `define` | `load` | `analysis` | `result` | `view` | `tools`。 */
  readonly tab: string
  /** 分组名，例如 `构件与板`、`结点与支座`。 */
  readonly group: string
  readonly order?: number
  readonly size?: RibbonButtonSize
  /** 图标：Inline SVG 字符串（24×24，`currentColor` 描边）。缺省用文字块占位。 */
  readonly icon?: string
  /** 快捷键提示（只显示，不绑定；绑定由命令自己处理）。 */
  readonly shortcut?: string
  /**
   * 点击行为。**缺省 = 占位按钮**（`planned` 未定义时也按占位处理）：
   * 渲染为禁用态，tooltip 写 `规划中：<note>`。
   */
  readonly run?: (context: RibbonContext) => void
  /** 规划中的按钮：写明"将来做什么"。 */
  readonly planned?: string
  /** 是否可用；返回 false 时禁用，`disabledReason` 写进 tooltip。 */
  readonly enabled?: (context: RibbonContext) => boolean
  readonly disabledReason?: (context: RibbonContext) => string
}

/** 命令执行时拿到的上下文。 */
export interface RibbonContext {
  /** 当前选项卡 id。 */
  readonly activeTab: string
  /** 通知：命令已执行（用于状态栏/toast，可由宿主注入）。 */
  readonly notify: (message: string) => void
}

/**
 * 功能区状态快照（供宿主持久化）。
 *
 * 与 `layout.ts` 的 `RibbonLayoutState` 结构相同：功能区不直接依赖布局模块，
 * 外壳在两者之间做一次显式映射（也避免 ribbon 被 `createShell` 之外直接使用
 * 时被迫引入持久化）。
 */
export interface RibbonState {
  readonly tab: string
  readonly collapsed: boolean
}

/** {@link createRibbon} 的选项。 */
export interface RibbonOptions {
  /** 选项卡（顺序即显示顺序）。 */
  readonly tabs: readonly { id: string; title: string }[]
  /** 默认选项卡 id；缺省用第一个。 */
  readonly defaultTab?: string
  /** 初始是否折叠；缺省展开。 */
  readonly collapsed?: boolean
  /**
   * 品牌字标：画在选项卡条最左侧（Office 那种"产品名 + 选项卡"排法）。
   *
   * 外壳把 `ShellOptions.title` 转成它；**缺省不画**——宿主没传标题时不留
   * 空白块。`title` 是可选 tooltip（外壳把副标题放这里，副标题因此不占版面）。
   */
  readonly brand?: { readonly label: string; readonly title?: string }
  /** 统一出口：点击非占位、可用的命令后触发一次（便于埋点/测试）。 */
  readonly onCommand?: (command: RibbonCommand) => void
  /**
   * 状态变化回调：切换选项卡、折叠/展开时触发。
   *
   * 宿主（`createShell`）用它把状态写进 `bio-ui.layout.v1`；功能区自己**不做**
   * 持久化——它不依赖 localStorage，也能在 Node 测试里跑。
   */
  readonly onStateChange?: (state: RibbonState) => void
  /**
   * `context.notify` 的落点；缺省写 `console.info`。
   *
   * 外壳会注入自己的 `notify`（toast），这样"命令执行了"的提示和状态栏/toast
   * 是同一套反馈，而不是各写各的 console。
   */
  readonly notify?: (message: string) => void
  /** 告警回调（默认 `console.warn`），用于未知选项卡、畸形 order/size 等。 */
  readonly warn?: (message: string) => void
  /**
   * 元素所属文档；缺省 `globalThis.document`。
   *
   * 外壳注入自己的 `doc`（测试替身或 iframe 文档），避免功能区去碰全局；
   * 直接 `createRibbon` 的宿主不传也能用。
   */
  readonly doc?: Document
}

/** 功能区句柄。 */
export interface Ribbon {
  /** 功能区根节点（整宽、含选项卡条与内容区）。 */
  readonly root: HTMLElement
  /** 注册一条命令，返回注销函数（重复 id 抛错）。 */
  registerCommand(command: RibbonCommand): () => void
  /** 注册一个选项卡，返回注销函数（重复 id 抛错）。 */
  registerTab(tab: { id: string; title: string; order?: number }): () => void
  /** 切换选项卡；未知 id 告警并忽略。 */
  setActiveTab(id: string): void
  /** 折叠/展开内容区。 */
  setCollapsed(collapsed: boolean): void
  /** 当前选项卡 id（没有选项卡时为空串）。 */
  readonly activeTab: string
  /** 当前是否折叠。 */
  readonly collapsed: boolean
  /** 重新计算所有命令的 enabled / disabledReason（选择变化、求解状态变化时调）。 */
  refresh(): void
  /** 销毁：解绑 `Ctrl+F1` 与选项卡键盘监听，移除 DOM 与注入的样式。 */
  destroy(): void
}

/** 注册到功能区里的一条命令（含解析后的归属与排序键）。 */
interface CommandEntry {
  readonly command: RibbonCommand
  readonly id: string
  /** 按钮文字节点；`refresh()` 直接改它，不靠 querySelector。 */
  label: HTMLElement | null
  /** 解析后的选项卡 id；选项卡被注销时会被改到最后一个选项卡。 */
  tab: string
  readonly group: string
  readonly order: number
  /** 注册顺序：同 order 的稳定排序依据。 */
  readonly seq: number
  /** 当前渲染出来的按钮；命令所在选项卡还没激活过时为 `null`。 */
  button: HTMLButtonElement | null
}

/** 一个选项卡的运行时状态。 */
interface TabEntry {
  readonly id: string
  readonly title: string
  readonly order: number
  readonly seq: number
  readonly button: HTMLButtonElement
  readonly panel: HTMLElement
}

/** 按钮的可用性评估结果。 */
interface ButtonState {
  readonly disabled: boolean
  readonly tooltip: string
}

/** 默认 order（与面板/设置分区一致：小的在前）。 */
const DEFAULT_ORDER = 100

/** 数字转排序键：非有限值退回默认。 */
function readOrder(value: unknown, warn: (message: string) => void, kind: string): number {
  if (value === undefined) return DEFAULT_ORDER
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    warn(`[bio-ui] ${kind} 的 order 不是有限数字，已用默认值 ${DEFAULT_ORDER}`)
    return DEFAULT_ORDER
  }
  return value
}

/** 取标题的第一个字符，做"缺省图标"的文字块。 */
function firstChar(title: string): string {
  const chars = Array.from(title.trim())
  return chars[0] ?? '·'
}

/** 把异常转成一句可操作的话（命令抛错时进 toast）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 取按钮当前文字：字符串原样，函数则现算（抛错不拖垮界面）。 */
function resolveTitle(command: RibbonCommand, id: string, warn: (m: string) => void): string {
  const title = command.title
  if (typeof title === 'string') return title
  try {
    const text = title()
    if (typeof text === 'string' && text.trim() !== '') return text
    warn(`[bio-ui] 功能区命令 ${id} 的标题函数返回空值，已退回 id`)
  } catch (error) {
    warn(`[bio-ui] 功能区命令 ${id} 的标题函数抛错：${describeError(error)}`)
  }
  return id
}

/**
 * 创建功能区。
 *
 * 返回的 `root` 由调用方放进布局：外壳把它作为 `.bio-shell` 的第一行
 * （纵向 flex 的普通子项，**不是绝对定位**），因此主槽位/画布的高度
 * 会自动扣掉功能区本身的高度。
 */
export function createRibbon(options: RibbonOptions): Ribbon {
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const notify =
    options.notify ?? ((message: string) => console.info(`[bio-ui] 功能区：${message}`))

  // ── 文档与样式 ──────────────────────────────────────────────
  //
  // 文档优先取宿主注入的（外壳有自己的 `doc`，测试用替身）；没有注入时退回
  // 全局 `document`。不用"先建元素再取 ownerDocument"，因为根节点正是本函数
  // 要创建的——没有现成元素可借。
  const globalDocument: Document | undefined = (
    globalThis as { document?: Document }
  ).document
  const doc: Document | undefined = options.doc ?? globalDocument
  if (doc === undefined) {
    throw new Error(
      'createRibbon 需要一个 Document：请在浏览器里运行，或通过 options.doc 注入',
    )
  }

  const style = doc.createElement('style')
  style.textContent = RIBBON_STYLES
  doc.head.append(style)

  const root = doc.createElement('div')
  root.className = 'bio-shell-ribbon'
  root.setAttribute('data-ribbon', 'shell')

  // ── 选项卡条 ────────────────────────────────────────────────
  const tabBar = doc.createElement('div')
  tabBar.className = 'bio-shell-ribbon-tabs'
  tabBar.setAttribute('role', 'tablist')
  tabBar.setAttribute('aria-orientation', 'horizontal')

  const collapseButton = doc.createElement('button')
  collapseButton.type = 'button'
  collapseButton.className = 'bio-shell-ribbon-collapse'
  collapseButton.addEventListener('click', () => setCollapsed(!collapsed))

  // 品牌字标：只在宿主给了非空 label 时才真的插进选项卡条（没传 title 的
  // 宿主不该看到一块空白）。`title` 是可选的 tooltip，外壳把"副标题"放这里，
  // 副标题因此不占版面高度。
  const brandLabel =
    typeof options.brand?.label === 'string' ? options.brand.label.trim() : ''
  const brandEl = doc.createElement('span')
  brandEl.className = 'bio-shell-ribbon-brand'
  if (brandLabel !== '') {
    brandEl.textContent = brandLabel
    const brandTitle =
      typeof options.brand?.title === 'string' ? options.brand.title.trim() : ''
    if (brandTitle !== '') brandEl.title = brandTitle
  }

  // ── 内容区 ──────────────────────────────────────────────────
  const body = doc.createElement('div')
  // `bio-scroll-x` 是**能力标记**：内容区横向滚动、绝不换行（换行会改变
  // 122px 的总高度）。中间列被左右栏挤窄时（1600 屏约 1040px），7 个选项卡
  // 的按钮组放不下，于是整条内容区横滚，而不是把按钮折成两行。
  body.className = 'bio-shell-ribbon-body bio-scroll-x'

  root.append(tabBar, body)

  // ── 状态 ────────────────────────────────────────────────────
  const tabs: TabEntry[] = []
  const commands = new Map<string, CommandEntry>()
  let seq = 0
  let activeTab = ''
  let collapsed = options.collapsed === true
  let destroyed = false

  const emitState = (): void => {
    options.onStateChange?.({ tab: activeTab, collapsed })
  }

  const context = (): RibbonContext => ({ activeTab, notify })

  // ── 选项卡 ──────────────────────────────────────────────────
  const insertTab = (entry: TabEntry): void => {
    // 顺序：order 小的在前；同 order 保持注册顺序（与 options.tabs 的书写顺序一致）
    let index = tabs.length
    for (let i = 0; i < tabs.length; i += 1) {
      const candidate = tabs[i]!
      if (candidate.order > entry.order) {
        index = i
        break
      }
    }
    tabs.splice(index, 0, entry)
  }

  const syncTabBar = (): void => {
    // 顺序固定：品牌字标 → 选项卡 → 折叠按钮（折叠按钮永远最右）。
    // 重建而不是追加：品牌块只能在最左，选项卡增删后也不能把它挤开。
    tabBar.textContent = ''
    if (brandLabel !== '') tabBar.append(brandEl)
    for (const tab of tabs) tabBar.append(tab.button)
    tabBar.append(collapseButton)
  }

  const updateActiveTabUi = (): void => {
    for (const tab of tabs) {
      const active = tab.id === activeTab
      tab.button.classList.toggle('is-active', active)
      tab.button.setAttribute('aria-selected', String(active))
      tab.button.setAttribute('tabindex', active ? '0' : '-1')
      tab.panel.hidden = !active
    }
  }

  const applyCollapsed = (): void => {
    root.classList.toggle('is-collapsed', collapsed)
    body.hidden = collapsed
    body.setAttribute('aria-hidden', String(collapsed))
    collapseButton.textContent = collapsed ? '⌄' : '⌃'
    collapseButton.title = collapsed ? '展开功能区（Ctrl+F1）' : '折叠功能区（Ctrl+F1）'
    collapseButton.setAttribute('aria-expanded', String(!collapsed))
  }

  const makeTab = (spec: { id: string; title: string; order: number }): TabEntry => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'bio-shell-ribbon-tab'
    button.dataset['tab'] = spec.id
    button.textContent = spec.title
    button.setAttribute('role', 'tab')
    button.addEventListener('click', () => setActiveTab(spec.id))
    // 双击选项卡 = 折叠/展开（Office/SAP2000 的习惯）
    button.addEventListener('dblclick', () => setCollapsed(!collapsed))

    const panel = doc.createElement('div')
    panel.className = 'bio-shell-ribbon-panel'
    panel.dataset['tab'] = spec.id
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-label', spec.title)

    seq += 1
    const entry: TabEntry = {
      id: spec.id,
      title: spec.title,
      order: spec.order,
      seq,
      button,
      panel,
    }
    return entry
  }

  // 初始选项卡：先做合法性检查，坏值告警后跳过（宿主写错不该让外壳起不来）
  const initialTabs = new Map<string, TabEntry>()
  for (const rawTab of options.tabs) {
    const id = typeof rawTab?.id === 'string' ? rawTab.id.trim() : ''
    const title = typeof rawTab?.title === 'string' ? rawTab.title.trim() : ''
    if (id === '' || title === '') {
      warn('[bio-ui] 功能区选项卡缺少 id 或标题，已跳过')
      continue
    }
    if (initialTabs.has(id)) {
      warn(`[bio-ui] 功能区选项卡 id 重复：${id}，已跳过后一个`)
      continue
    }
    const entry = makeTab({ id, title, order: DEFAULT_ORDER })
    initialTabs.set(id, entry)
    tabs.push(entry)
    body.append(entry.panel)
  }

  const requestedTab = options.defaultTab
  const requestedEntry =
    requestedTab === undefined ? undefined : initialTabs.get(requestedTab)
  if (requestedTab !== undefined && requestedEntry === undefined) {
    warn(
      `[bio-ui] 功能区默认选项卡 ${requestedTab} 不存在，已改用第一个选项卡` +
        '（可能是持久化值过期，或选项卡还没注册）',
    )
  }
  activeTab = requestedEntry?.id ?? tabs[0]?.id ?? ''

  syncTabBar()
  applyCollapsed()
  updateActiveTabUi()

  // ── 按钮渲染 ────────────────────────────────────────────────
  const evaluate = (entry: CommandEntry): ButtonState => {
    const command = entry.command
    const ctx = context()

    // 没有 run 一律按占位处理（planned 未定义也占位）：禁用但不隐藏
    if (typeof command.run !== 'function') {
      const note =
        typeof command.planned === 'string' && command.planned.trim() !== ''
          ? command.planned.trim()
          : '功能待接入'
      let tooltip = `规划中：${note}`
      if (command.shortcut !== undefined && command.shortcut.trim() !== '') {
        tooltip += `（快捷键 ${command.shortcut}）`
      }
      return { disabled: true, tooltip }
    }

    let disabled = false
    let reason: string | undefined
    if (typeof command.enabled === 'function') {
      try {
        disabled = command.enabled(ctx) === false
      } catch (error) {
        // 可用性判断是插件代码：它抛错时宁可禁用并报告，也不要让点击路径 TypeError
        disabled = true
        reason = `可用性检查失败：${describeError(error)}`
        warn(`[bio-ui] 功能区命令 ${entry.id} 的 enabled() 抛错：${describeError(error)}`)
      }
    }
    if (disabled && reason === undefined && typeof command.disabledReason === 'function') {
      try {
        const custom = command.disabledReason(ctx)
        if (typeof custom === 'string' && custom.trim() !== '') reason = custom
      } catch (error) {
        warn(
          `[bio-ui] 功能区命令 ${entry.id} 的 disabledReason() 抛错：${describeError(error)}`,
        )
      }
    }

    const shortcut =
      command.shortcut !== undefined && command.shortcut.trim() !== ''
        ? `（${command.shortcut}）`
        : ''
    const tooltip = disabled
      ? (reason ?? `${resolveTitle(command, entry.id, warn)}（当前不可用）`)
      : `${resolveTitle(command, entry.id, warn)}${shortcut}`
    return { disabled, tooltip }
  }

  const applyButtonState = (entry: CommandEntry, button: HTMLButtonElement): void => {
    const state = evaluate(entry)
    button.classList.toggle('is-disabled', state.disabled)
    button.setAttribute('aria-disabled', String(state.disabled))
    button.title = state.tooltip
  }

  const handleClick = (entry: CommandEntry): void => {
    // 命令可能刚好被注销（闭包里的按钮还在）：以注册表为准
    if (commands.get(entry.id) !== entry) return
    const state = evaluate(entry)
    if (state.disabled) return
    try {
      entry.command.run?.(context())
    } catch (error) {
      // 命令失败要如实报告；不能因为一个命令炸掉整个功能区
      const message = `命令「${entry.command.title}」执行失败：${describeError(error)}`
      notify(message)
      console.error(`[bio-ui] ${message}`)
    }
    // onCommand 是"点击出口"：执行失败也算点击过（埋点/测试需要看到这一次）
    options.onCommand?.(entry.command)
  }

  const createButton = (entry: CommandEntry): HTMLButtonElement => {
    const command = entry.command
    const size: RibbonButtonSize = command.size === 'small' ? 'small' : 'large'
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = `bio-shell-ribbon-button is-${size}`
    button.dataset['command'] = entry.id
    button.setAttribute('role', 'button')

    const icon = doc.createElement('span')
    icon.className = 'bio-shell-ribbon-icon'
    if (command.icon !== undefined && command.icon.trim() !== '') {
      icon.classList.add('bio-shell-ribbon-icon-svg')
      // 图标是宿主/插件给的 Inline SVG；功能区只负责摆位置，不解析内容
      icon.innerHTML = command.icon
    } else {
      icon.classList.add('bio-shell-ribbon-icon-text')
      icon.textContent = firstChar(resolveTitle(command, entry.id, warn))
      icon.setAttribute('aria-hidden', 'true')
    }

    const title = doc.createElement('span')
    title.className = 'bio-shell-ribbon-title'
    title.textContent = resolveTitle(command, entry.id, warn)

    entry.label = title
    button.append(icon, title)
    button.addEventListener('click', () => handleClick(entry))
    applyButtonState(entry, button)
    return button
  }

  /** 一个选项卡内按分组聚簇；组顺序取组内最小 order，同 order 按组名。 */
  const orderedGroups = (entries: readonly CommandEntry[]): CommandEntry[][] => {
    const groups = new Map<string, CommandEntry[]>()
    for (const entry of entries) {
      const list = groups.get(entry.group)
      if (list === undefined) groups.set(entry.group, [entry])
      else list.push(entry)
    }
    const groupRank = (group: string): number => {
      let rank = Number.POSITIVE_INFINITY
      for (const entry of groups.get(group) ?? []) rank = Math.min(rank, entry.order)
      return rank
    }
    return [...groups.keys()]
      .sort((a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b))
      .map((group) => groups.get(group) ?? [])
  }

  const renderAll = (): void => {
    // 旧按钮全部作废：重建后 map 里只能指向当前 DOM
    for (const entry of commands.values()) entry.button = null
    for (const tab of tabs) {
      const entries = [...commands.values()]
        .filter((entry) => entry.tab === tab.id)
        .sort((a, b) => a.order - b.order || a.seq - b.seq)
      tab.panel.textContent = ''
      for (const groupEntries of orderedGroups(entries)) {
        const first = groupEntries[0]
        if (first === undefined) continue
        const group = doc.createElement('div')
        group.className = 'bio-shell-ribbon-group'
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', first.group)

        const items = doc.createElement('div')
        items.className = 'bio-shell-ribbon-items'
        for (const entry of groupEntries) {
          const button = createButton(entry)
          entry.button = button
          items.append(button)
        }

        const label = doc.createElement('div')
        label.className = 'bio-shell-ribbon-group-label'
        label.textContent = first.group

        group.append(items, label)
        tab.panel.append(group)
      }
    }
    updateActiveTabUi()
  }

  // ── 键盘 ────────────────────────────────────────────────────
  /**
   * Ctrl+F1 折叠/展开（Office 习惯）。
   *
   * 绑在 document 上而不是 root 上：用户焦点在画布/表格里时也要能折叠。
   * 浏览器默认的 F1 帮助不冲突（这里 preventDefault），但只在按住 Ctrl 时拦截。
   */
  const onDocumentKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'F1') return
    if (!keyboard.ctrlKey && !keyboard.metaKey) return
    if (keyboard.altKey || keyboard.shiftKey) return
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    setCollapsed(!collapsed)
  }
  doc.addEventListener('keydown', onDocumentKeyDown)

  /** 焦点在选项卡条上时 ←/→ 循环切换（与 role=tablist 的键盘习惯一致）。 */
  const onTabBarKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'ArrowLeft' && keyboard.key !== 'ArrowRight') return
    if (tabs.length === 0) return
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    const currentIndex = tabs.findIndex((tab) => tab.id === activeTab)
    const step = keyboard.key === 'ArrowRight' ? 1 : -1
    const nextIndex = (Math.max(0, currentIndex) + step + tabs.length) % tabs.length
    const next = tabs[nextIndex]
    if (next === undefined) return
    setActiveTab(next.id)
    // 真 DOM 里焦点跟着走；测试替身没有 focus() 时跳过
    if (typeof next.button.focus === 'function') next.button.focus()
  }
  tabBar.addEventListener('keydown', onTabBarKeyDown)

  // ── 对外接口 ────────────────────────────────────────────────
  const setActiveTab = (id: string): void => {
    if (destroyed || id === activeTab) return
    const target = tabs.find((tab) => tab.id === id)
    if (target === undefined) {
      warn(`[bio-ui] 未知功能区选项卡：${id}（命令应注册到已存在的选项卡）`)
      return
    }
    activeTab = id
    updateActiveTabUi()
    // 命令的 enabled()/disabledReason() 可能依赖当前选项卡（例如"显示荷载"
    // 只在结果/视图里可用），切换后立即重算，不等调用方 refresh()
    refresh()
    emitState()
  }

  const setCollapsed = (next: boolean): void => {
    if (destroyed) return
    const value = next === true
    if (value === collapsed) return
    collapsed = value
    applyCollapsed()
    emitState()
  }

  const registerCommand = (command: RibbonCommand): () => void => {
    if (destroyed) throw new Error('功能区已销毁，不能再注册命令')

    // 参数来自插件（JS），逐个字段检查而不是信任 TypeScript 注解
    if (typeof command !== 'object' || command === null) {
      throw new Error('功能区命令必须是对象')
    }
    const rawId: unknown = command.id
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      throw new Error('功能区命令的 id 不能为空（形式：<plugin-id>.<name>）')
    }
    const id = normalizeNamespacedId(rawId, { kind: '功能区命令 id', warn })
    const rawTitle: unknown = command.title
    const titleIsFunction = typeof rawTitle === 'function'
    if (titleIsFunction) {
      // 先探一次：注册时就报错，而不是等用户看到空白按钮
      try {
        const probe = (rawTitle as () => unknown)()
        if (typeof probe !== 'string' || probe.trim() === '') {
          throw new Error('title() 返回空值')
        }
      } catch (error) {
        throw new Error(`功能区命令 ${id} 的标题函数不可用：${describeError(error)}`)
      }
    } else if (typeof rawTitle !== 'string' || rawTitle.trim() === '') {
      throw new Error(`功能区命令 ${id} 缺少标题`)
    }
    const group = typeof command.group === 'string' ? command.group.trim() : ''
    if (group === '') {
      throw new Error(`功能区命令 ${id} 缺少分组名（group）`)
    }
    if (commands.has(id)) {
      throw new Error(`功能区命令 id 重复：${id}`)
    }

    // 未知选项卡不静默丢弃：告警后放到最后一个选项卡，命令仍然可见可排查
    const requested = typeof command.tab === 'string' ? command.tab.trim() : ''
    let tabId: string | null = tabs.some((tab) => tab.id === requested) ? requested : null
    if (tabId === null) {
      const last = tabs[tabs.length - 1]
      if (last === undefined) {
        warn(
          `[bio-ui] 功能区还没有任何选项卡，命令 ${id} 暂时无法显示；` +
            '请先注册选项卡（或在外壳里使用默认的七个选项卡）',
        )
        return () => {}
      }
      warn(
        `[bio-ui] 功能区命令 ${id} 的选项卡 ${JSON.stringify(requested)} 不存在，` +
          `已放到最后一个选项卡「${last.title}」；请把命令注册到已存在的选项卡`,
      )
      tabId = last.id
    }

    const rawSize: unknown = command.size
    let size: RibbonButtonSize = 'large'
    if (rawSize !== undefined) {
      if (rawSize === 'large' || rawSize === 'small') size = rawSize
      else warn(`[bio-ui] 功能区命令 ${id} 的 size 未知（${String(rawSize)}），已用 large`)
    }

    seq += 1
    const normalized: RibbonCommand = {
      ...command,
      id,
      title: titleIsFunction ? (rawTitle as () => string) : (rawTitle as string).trim(),
      group,
      ...(size === command.size ? {} : { size }),
    }
    const entry: CommandEntry = {
      command: normalized,
      id,
      label: null,
      tab: tabId,
      group,
      order: readOrder(command.order, warn, `功能区命令 ${id}`),
      seq,
      button: null,
    }
    commands.set(id, entry)
    renderAll()

    return () => {
      if (commands.get(id) !== entry) return
      commands.delete(id)
      renderAll()
    }
  }

  const registerTab = (tab: { id: string; title: string; order?: number }): (() => void) => {
    if (destroyed) throw new Error('功能区已销毁，不能再注册选项卡')
    if (typeof tab !== 'object' || tab === null) {
      throw new Error('功能区选项卡必须是对象')
    }
    const rawId: unknown = tab.id
    const rawTitle: unknown = tab.title
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      throw new Error('功能区选项卡 id 不能为空')
    }
    if (typeof rawTitle !== 'string' || rawTitle.trim() === '') {
      throw new Error(`功能区选项卡 ${rawId} 缺少标题`)
    }
    const id = rawId.trim()
    const title = rawTitle.trim()
    if (tabs.some((candidate) => candidate.id === id)) {
      throw new Error(`功能区选项卡 id 重复：${id}`)
    }
    const entry = makeTab({ id, title, order: readOrder(tab.order, warn, '功能区选项卡') })
    insertTab(entry)
    body.append(entry.panel)
    syncTabBar()
    // 第一个选项卡：注册前功能区是空的，自动激活它，免得"有选项卡但没有内容"
    if (activeTab === '') {
      activeTab = id
      emitState()
    }
    updateActiveTabUi()
    renderAll()

    return () => {
      const index = tabs.indexOf(entry)
      if (index < 0) return
      tabs.splice(index, 1)
      entry.button.remove()
      entry.panel.remove()
      syncTabBar()

      // 选项卡没了，它的命令不能"静默消失"：改挂到最后一个选项卡并告警
      const fallback = tabs[tabs.length - 1]
      for (const command of commands.values()) {
        if (command.tab !== id) continue
        if (fallback === undefined) {
          warn(
            `[bio-ui] 功能区选项卡 ${id} 已注销且没有其它选项卡，` +
              `命令 ${command.id} 暂时无法显示`,
          )
          continue
        }
        command.tab = fallback.id
        warn(
          `[bio-ui] 功能区选项卡 ${id} 已注销，命令 ${command.id} 已移到「${fallback.title}」`,
        )
      }
      if (activeTab === id) {
        activeTab = tabs[0]?.id ?? ''
        emitState()
      }
      updateActiveTabUi()
      renderAll()
    }
  }

  const refresh = (): void => {
    if (destroyed) return
    for (const entry of commands.values()) {
      const button = entry.button
      if (button === null) continue
      // 动态标题（"✓ 显示荷载"、"显示模式：点线"）在这里生效：
      // 只在文字真的变了才写 DOM，避免每次 refresh 都触发布局。
      const label = entry.label
      const next = resolveTitle(entry.command, entry.id, warn)
      if (label !== null && label.textContent !== next) label.textContent = next
      applyButtonState(entry, button)
    }
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    doc.removeEventListener('keydown', onDocumentKeyDown)
    tabBar.removeEventListener('keydown', onTabBarKeyDown)
    commands.clear()
    tabs.length = 0
    root.remove()
    style.remove()
  }

  renderAll()

  return {
    root,
    registerCommand,
    registerTab,
    setActiveTab,
    setCollapsed,
    get activeTab() {
      return activeTab
    },
    get collapsed() {
      return collapsed
    },
    refresh,
    destroy,
  }
}

/** 功能区的样式（内联注入，理由同 `styles.ts`：机制层不强迫使用者引入 CSS 管线）。 */
export const RIBBON_STYLES = `
.bio-shell-ribbon {
  --bio-ribbon-bg: var(--bio-bar, #0f1620);
  --bio-ribbon-panel-bg: var(--bio-panel, #161d26);
  --bio-ribbon-line: var(--bio-line, #26313d);
  --bio-ribbon-text: var(--bio-text, #d8e2ec);
  --bio-ribbon-muted: var(--bio-muted, #7d8b9a);
  --bio-ribbon-accent: var(--bio-accent, #4cc2ff);

  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  /* 28（选项卡）+ **94**（内容）；折叠后 28。
   *
   * 内容区从 90 加到 94 的唯一原因：组名文字原来**贴着面板下边缘**
   * （实测 label.bottom === panel.bottom，底部 padding = 0）。加 4px 底部
   * 留白，按钮尺寸与组名↔按钮的 4px 间隙都不变。 */
  height: 122px;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-ribbon-bg);
  color: var(--bio-ribbon-text);
  user-select: none;
}

.bio-shell-ribbon.is-collapsed {
  height: 28px;
}

/* ── 选项卡条（28px） ─────────────────────────────────────── */

.bio-shell-ribbon-tabs {
  flex: 0 0 28px;
  height: 28px;
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 0 8px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--bio-ribbon-line);
  background: var(--bio-ribbon-panel-bg);
  overflow: hidden;
}

.bio-shell-ribbon-tab {
  height: 28px;
  padding: 0 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--bio-ribbon-muted);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}

.bio-shell-ribbon-tab:hover {
  color: var(--bio-ribbon-text);
}

.bio-shell-ribbon-tab.is-active {
  color: var(--bio-ribbon-accent);
  border-bottom-color: var(--bio-ribbon-accent);
}

.bio-shell-ribbon-tab:focus-visible {
  outline: 1px solid var(--bio-ribbon-accent);
  outline-offset: -2px;
}

/* 品牌字标：选项卡条最左侧（Office 的"产品名 + 选项卡"）。
 * 只有宿主传了 title 才渲染这个元素；没传时选项卡条从 8px padding 开始，
 * 不留任何空白块。 */
.bio-shell-ribbon-brand {
  flex: none;
  display: flex;
  align-items: center;
  padding: 0 10px;
  margin-right: 6px;
  border-right: 1px solid var(--bio-ribbon-line);
  color: var(--bio-ribbon-accent);
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.04em;
  white-space: nowrap;
}

/* 折叠按钮固定在右侧：选项卡条用 margin-left:auto 把它推到最右 */
.bio-shell-ribbon-collapse {
  margin-left: auto;
  flex: none;
  width: 26px;
  height: 24px;
  align-self: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--bio-ribbon-muted);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.bio-shell-ribbon-collapse:hover {
  color: var(--bio-ribbon-text);
  border-color: var(--bio-ribbon-line);
}

/* ── 内容区（94px） ───────────────────────────────────────── */

.bio-shell-ribbon-body {
  flex: 1 1 auto;
  height: 94px;
  display: flex;
  align-items: stretch;
  gap: 0;
  /* 垂直分配：3（上）+ 70（按钮）+ 4（间隙）+ 12（组名）+ **4（下留白）** + 1 = 94。
   *
   * 底部这 4px 不是装饰：实测组名 label.bottom === panel.bottom，文字直接压在
   * 面板下边缘上，看起来"没有 padding"。 */
  padding: 3px 8px 4px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--bio-ribbon-line);
  overflow: hidden;
}

/* 横向滚动（能力标记见 ribbon.ts 的 \`bio-scroll-x\`）。
 *
 * 功能区通宽，但窄窗口或命令很多时按钮组仍可能放不下。这里让**整条内容区
 * 横滚**，而不是把太宽的分组折到第二行——折行会把 90px 的内容区撑高，
 * 破坏 28 + 90 / 折叠 28 的高度契约。
 *
 * \`scrollbar-width: thin\`：只有真的溢出时才出现，且只占几个像素；不溢出时
 * 不显示（也不预留）滚动条。\`overscroll-behavior-x: contain\` 防止滚到尽头
 * 时把滚动传给页面。
 */
.bio-shell-ribbon-body.bio-scroll-x {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  overscroll-behavior-x: contain;
}

/* 折叠时内容区必须真的消失：作者样式 display:flex 会覆盖 UA 的 [hidden]，
 * 所以这里显式按属性再关一次（否则折叠后 90px 的内容会从 28px 的根里溢出）。 */
.bio-shell-ribbon-body[hidden] {
  display: none;
}

.bio-shell-ribbon-panel {
  display: flex;
  align-items: stretch;
  /* 选项卡内容**不压缩**：内容多宽就多宽，多出来的交给内容区横向滚动。
   * 允许压缩时 flex 会挤窄分组、把按钮折行藏进 70px 里——那正是要避免的
   * "看不见 = 不存在"，而且容易误以为功能区变高了。 */
  flex: 0 0 auto;
}

.bio-shell-ribbon-panel[hidden] {
  display: none;
}

.bio-shell-ribbon-group {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  justify-content: space-between;
  /* 4px 是组名与按钮之间的最小间隙（设计上 4–6px）；94px 内容区算得下，
   * 不会把功能区撑高。 */
  gap: 4px;
  /* 左右 10px：组名文字离组边界/分组分隔线至少 10px，不再贴线 */
  padding: 0 10px;
  border-right: 1px solid var(--bio-ribbon-line);
  min-width: 0;
}

.bio-shell-ribbon-group:last-child {
  border-right: none;
}

.bio-shell-ribbon-items {
  display: flex;
  /* 按钮**不折行**：功能区高度是 122 = 28 + 94 的硬契约，折行会改变组内
   * 排布；放不下时整条内容区横滚（见 .bio-scroll-x）。 */
  flex-wrap: nowrap;
  align-content: flex-start;
  gap: 2px;
  height: 70px;
  overflow: hidden;
}

/* 分组标签贴在底部（11px）：AutoCAD/SAP2000 的显著记号。
 * 高度 12px（不是 14px）：把省下的 2px 给"按钮↔组名"的 4px 间隙，
 * 保证 70 + 4 + 12 + 3(上) + 4(下) + 1(分隔线) = 94px 的契约不变。 */
.bio-shell-ribbon-group-label {
  flex: 0 0 12px;
  text-align: center;
  font-size: 11px;
  line-height: 12px;
  color: var(--bio-ribbon-muted);
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* ── 按钮 ─────────────────────────────────────────────────── */

.bio-shell-ribbon-button {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--bio-ribbon-text);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}

/* 大按钮：56×70，图标 22px 在上、文字 12px 在下 */
.bio-shell-ribbon-button.is-large {
  flex: 0 0 56px;
  width: 56px;
  height: 70px;
  flex-direction: column;
  gap: 4px;
  padding: 2px;
}

.bio-shell-ribbon-button.is-large .bio-shell-ribbon-icon {
  width: 22px;
  height: 22px;
}

.bio-shell-ribbon-button.is-large .bio-shell-ribbon-title {
  font-size: 12px;
  line-height: 1.2;
  max-width: 52px;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 小按钮：图标 + 文字横排，高 24px */
.bio-shell-ribbon-button.is-small {
  flex: 0 0 auto;
  height: 24px;
  gap: 4px;
  padding: 0 6px;
  justify-content: flex-start;
}

.bio-shell-ribbon-button.is-small .bio-shell-ribbon-icon {
  width: 16px;
  height: 16px;
}

.bio-shell-ribbon-button.is-small .bio-shell-ribbon-title {
  font-size: 12px;
  line-height: 1;
}

.bio-shell-ribbon-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--bio-ribbon-text);
}

.bio-shell-ribbon-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}

/* 缺省图标：文字块占位，比一个空白方块更容易认出是哪条命令 */
.bio-shell-ribbon-icon-text {
  border: 1px dashed var(--bio-ribbon-line);
  border-radius: 2px;
  color: var(--bio-ribbon-muted);
  font-size: 13px;
  line-height: 1;
}

.bio-shell-ribbon-button:hover:not(.is-disabled) {
  background: var(--bio-sel, #17384a);
  border-color: var(--bio-accent-dim, #1d4a63);
}

.bio-shell-ribbon-button:focus-visible {
  outline: 1px solid var(--bio-ribbon-accent);
  outline-offset: -1px;
}

/* 占位/不可用：禁用但**保留在界面与 Tab 序列里**，tooltip 说明原因 */
.bio-shell-ribbon-button.is-disabled {
  opacity: 0.45;
  cursor: default;
}
`
