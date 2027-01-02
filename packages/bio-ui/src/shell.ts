import { subscribeLocale } from '@building-in-one/bio-i18n'

import type {
  PanelDescriptor,
  PanelContext,
  RegionContribution,
  SettingsSection,
  SettingsSectionContext,
  SettingsSectionGroup,
  Shell,
  ShellOptions,
  SlotId,
  SlotLayout,
  StatusItem,
  StatusItemHandle,
  StatusTone,
  WorkspaceInfo,
} from './types.ts'
import { LEGACY_PREFIX, normalizeNamespacedId } from './namespace.ts'
import {
  STACK_GROW_MIN_HEIGHT,
  STACK_SECTION_SIZE_LIMITS,
  clampStackSectionHeight,
  createLocalStorageLayoutStore,
  createShellLayout,
  defaultStackSectionHeight,
} from './layout.ts'
import type { ResizableSlotId, ShellLayout } from './layout.ts'
import { closeAllDialogs, configureDialogs } from './dialog.ts'
import { DOCK_STYLES, createDock, shouldDockTyping } from './dock.ts'
import { messageDialogApi } from './message-dialogs.ts'
import { RegionRegistry } from './regions.ts'
import { PLATFORM_RIBBON_TABS, createRibbon } from './ribbon.ts'
import type { RibbonCommand, RibbonTabSpec } from './ribbon.ts'
import { SHELL_STYLES } from './styles.ts'
import { TOAST_FADE_MS, TOAST_HOLD_MS, createToastHost } from './toast.ts'
import type { ToastHost, ToastTone } from './toast.ts'
import { injectStylesOnce } from './inject-styles.ts'
import { applyStoredLocale, createLanguageSettingsSection } from './i18n.ts'
import { createThemeService, createThemeSettingsSection } from './theme.ts'
import { renderConfigForm } from './config-form.ts'
import {
  Button,
  Card,
  Checkbox,
  ColorInput,
  Field,
  FormGrid,
  FormRow,
  IconButton,
  NumberInput,
  SearchBox,
  Section,
  Select,
  Spacer,
  StatusChip,
  Switch,
  TextInput,
  Toolbar,
} from './primitives.ts'
import { ColorPalette, ColorSwatch } from './color-swatch.ts'
import { DialogListPane } from './dialog-list.ts'
import { EmptyState } from './empty-state.ts'
import { createMenu } from './menu.ts'
import { attachTooltip, hasVisibleTooltip } from './tooltip.ts'
import { createPopover, hasOpenPopover } from './popover.ts'
import { installListboxSelects } from './listbox-select.ts'
import { Tree } from './tree.ts'
import { Table } from './table.ts'
import { CommandDock } from './command-dock.ts'
import { PropertyInspector } from './property-inspector.ts'

/**
 * UI 外壳：**只做四件事**——摆放槽位、管理标签、挂载/卸载面板、
 * 维护区域（region）的挂载时序。
 *
 * 它不知道面板里是什么：3D 视口、结果表、属性编辑器都只是"面板"；
 * 它也不知道区域里是什么：贡献由插件 `render`，外壳只保证"谁先谁后、
 * 谁卸载谁"。
 */

import { t } from './i18n.ts'

const SLOT_IDS = ['top', 'left', 'main', 'right', 'bottom', 'ai'] as const satisfies readonly SlotId[]

/** 可以折叠/拖拽的槽位。 */
const COLLAPSIBLE_SLOTS = ['left', 'bottom', 'right'] as const satisfies readonly ResizableSlotId[]

/**
 * 窄屏阈值（CSS px）：低于它左栏默认收起，把宽度让给画布。
 *
 * 收起是**本次会话的运行时状态**，不写 localStorage：用户下次在大屏打开
 * 仍按自己保存的展开状态显示；在窄屏点一下状态栏的左栏开关也能展开。
 */
const NARROW_LEFT_MAX_WIDTH = 1200

/**
 * 设置导航的语义分组（渲染顺序即数组顺序）。
 *
 * 分组只决定"这一项显示在哪个标题下"，分区自己的 `order` 仍在组内排序；
 * 没有声明 `group` 的分区一律归入「插件」——那是绝大多数（后端 schema
 * 派生的插件配置）。
 */
const SETTINGS_GROUPS: readonly {
  readonly id: SettingsSectionGroup
  readonly title: () => string
  readonly icon: string
}[] = [
  { id: 'interface', title: () => t('settings.group.interface'), icon: '◧' },
  { id: 'model', title: () => t('settings.group.model'), icon: '▦' },
  {
    id: 'plugin-management',
    title: () => t('settings.group.pluginManagement'),
    icon: '⚙',
  },
  { id: 'plugins', title: () => t('settings.group.plugins'), icon: '⬡' },
  { id: 'project', title: () => t('settings.group.project'), icon: '▤' },
]

/**
 * 槽位名（左栏/右栏/底栏）。
 *
 * 用函数而不是常量表：它是界面文案，切换语言后要重新求值。调用点都在
 * 构建/刷新 DOM 时，读一次即可，不做缓存。
 */
function slotLabel(slotId: ResizableSlotId): string {
  return slotId === 'left'
    ? t('panel.left')
    : slotId === 'right'
      ? t('panel.right')
      : t('panel.bottom')
}

/**
 * 各槽位的默认布局。
 *
 * 右栏是 `stack`：设计稿 `01-main.html` 里"属性 / 分析 / 结果"三段纵向堆叠、
 * 同屏可见——"改参数 → 求解 → 看结果"这条回路不能被标签切换打断。
 * 其余槽位没有这个需求，保持一次一个面板。
 */
const DEFAULT_SLOT_LAYOUT: Readonly<Record<SlotId, SlotLayout>> = {
  top: 'tabs',
  left: 'tabs',
  main: 'tabs',
  right: 'stack',
  bottom: 'tabs',
  ai: 'tabs',
}

/**
 * 能堆叠的槽位。
 *
 * `top`（平台功能区）、`main`（只有一个画布）与 `ai`（38px 输入条）没有
 * "多段"语义，显式请求 `stack` 也忽略：与其画一个没人想要的布局，不如退回
 * `tabs` 并告警。
 */
const STACKABLE_SLOTS: ReadonlySet<SlotId> = new Set<SlotId>(['left', 'right', 'bottom'])

/**
 * 已知分组的中文分区标题。
 *
 * 分组是平台约定（见 `types.ts` 的 `PanelDescriptor.group`），但段标题不该
 * 强迫插件多传一个字段：注册在这里的组直接用中文；没登记的组退回组内第一个
 * 面板的 `title`，自定义分组的插件不需要改任何东西。
 */
const GROUP_TITLE_KEYS: Readonly<Record<string, string>> = {
  properties: 'bio-ui.shell.1',
  analysis: 'bio-ui.shell.2',
  results: 'bio-ui.shell.3',
  tables: 'bio-ui.shell.4',
  checks: 'bio-ui.shell.5',
  messages: 'bio-ui.shell.6',
}

/**
 * 段标题**在渲染时**求值，不在模块加载时。
 *
 * 模块加载时求值会把语言冻结成启动那一刻（`const GROUP_TITLES = { properties: t(...) }`）：
 * 之后切语言，左右栏的段标题仍是旧语言，而面板内容已经换了——这种"半截图式"
 * 的混排比没做多语言更难解释。所以这里存 key，渲染时 `t(key)`。
 */
function groupTitleOf(group: string | undefined, fallback: string): string {
  if (group === undefined) return fallback
  const key = GROUP_TITLE_KEYS[group]
  return key === undefined ? fallback : t(key)
}

/** 一个槽位的运行时状态。 */
interface SlotState {
  readonly id: SlotId
  readonly layout: SlotLayout
  readonly root: HTMLElement
  /** 槽位头（标签栏）；左栏是平台自己的标题区。 */
  readonly header: HTMLElement
  /** 标签容器；左栏是活动栏（图标+标题）。 */
  readonly tabs: HTMLElement
  readonly body: HTMLElement
  readonly panels: PanelDescriptor[]
  readonly tabButtons: Map<string, HTMLElement>
  /** `stack` 模式下的分区，按视觉顺序；`tabs` 模式恒为空。 */
  sections: StackSection[]
  activeId: string | null
  unmount: (() => void) | null
}

/**
 * `stack` 模式里的一个分区（一段）。
 *
 * 一个分区对应一个 `group`（没有分组的面板各自成段）。分区**只挂载组内当前
 * 选中的那个面板**：组里两个结果面板不该同时渲染两份表格，其余用段标题旁的
 * 下拉切换。
 */
interface StackSection {
  /** 分区 key：分组名，或未分组面板的 id。也是折叠状态的持久化键。 */
  readonly key: string
  readonly group: string | null
  readonly root: HTMLElement
  /**
   * 段下方的横向分隔条（拖动调整**本段**高度）。
   *
   * 最后一段（`is-grow`）不挂分隔条：它吃剩余高度，没有可拖的上方段。
   * 元素随段一起创建、随段一起移除，渲染时只决定是否 append 到槽位 body。
   */
  readonly splitter: HTMLElement
  readonly head: HTMLElement
  readonly title: HTMLElement
  /** 标题右侧的状态位：外壳只留位置，内容由面板自己渲染。 */
  readonly meta: HTMLElement
  readonly arrow: HTMLElement
  /** 组内切换下拉的容器；组内只有一个面板时隐藏。 */
  readonly selectorWrap: HTMLElement
  readonly body: HTMLElement
  selector: HTMLSelectElement | null
  panels: PanelDescriptor[]
  activeId: string
  unmount: (() => void) | null
}

/** 由当前面板列表算出来的分区计划（渲染前的纯数据）。 */
interface SectionSpec {
  readonly key: string
  readonly group: string | null
  readonly title: string
  readonly panels: PanelDescriptor[]
}

/** 设置分区可用的原语与 schema 渲染器；按文档构造一次，所有分区共用。 */
const SETTINGS_CONTEXT: SettingsSectionContext = {
  ui: {
    Button,
    IconButton,
    Field,
    TextInput,
    ColorInput,
    Select,
    Checkbox,
    Switch,
    Card,
    Section,
    StatusChip,
    FormRow,
    FormGrid,
    DialogListPane,
    Toolbar,
    Spacer,
    NumberInput,
    SearchBox,
    ColorSwatch,
    ColorPalette,
    EmptyState,
    Tooltip: attachTooltip,
    Menu: createMenu,
    Popover: createPopover,
    Tree,
    Table,
    CommandDock,
    PropertyInspector,
    // P155：设置分区也用统一消息对话框（替代 settings-sections.js 里的原生 confirm）。
    confirm: messageDialogApi.confirm,
    prompt: messageDialogApi.prompt,
    alert: messageDialogApi.alert,
    renderConfigForm,
  },
}

/**
 * 创建 UI 外壳。
 *
 * 布局与持久化的契约见 `types.ts`（`SlotId` / `PanelDescriptor` /
 * `RegionContribution`）——并行开发的其他插件按那份契约写即可。
 */
/** 平台提示停留时长（ms）。契约下限 3800；用户要求再长一些，取 4200。 */
export const PLATFORM_TOAST_HOLD_MS = TOAST_HOLD_MS
/** 平台提示淡出/移除等待（ms）：与 `.bio-toast` 的 0.24s 过渡一致。 */
export const PLATFORM_TOAST_FADE_MS = TOAST_FADE_MS
/**
 * 平台提示的严重程度。
 *
 * 与 `toast.ts` 的 `ToastTone` 同一套：P318 起插件可以传 `success`（明确的
 * 成功回执），旧值 `info/warn/error` 的语义与配色不变。
 */
export type ToastKind = ToastTone

export function createShell(options: ShellOptions): Shell {
  const root = options.root
  // 测试里 root 来自 DOM 替身；用 ownerDocument 而不是全局 document，
  // 这样外壳不需要"先污染 globalThis 再测"。
  const doc: Document = root.ownerDocument ?? document

  // 启动时先恢复持久化语言，再创建任何带文案的元素：功能区选项卡标题是在
  // `createRibbon` 里首次求值的，晚一步就会先闪一下中文再变英文。
  applyStoredLocale(options.localeStore)

  // 主题服务必须在**任何 DOM/样式之前**构造：它先把 `data-theme` 写到 `<html>`
  // 与外壳根上，随后注入的 `SHELL_STYLES` 一生效就是正确的深浅色，不会先画
  // 深色再切浅色。重复应用持久化偏好是幂等的，演示页的 `<head>` 预置脚本
  // 不会与这里冲突。
  const theme = createThemeService({
    ...(options.themeStore !== undefined ? { store: options.themeStore } : {}),
    ...(options.themeKey !== undefined ? { storageKey: options.themeKey } : {}),
    doc,
    root,
  })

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

  // 样式按文档幂等注入：同一页面创建第二个外壳时不重复插 `<style>`。
  // 返回值只在本次真正插入时存在；`destroy()` 只移除自己插的那份。
  const disposeStyles = injectStylesOnce('bio-ui.shell', SHELL_STYLES, { doc })
  const disposeDockStyles = injectStylesOnce('bio-ui.dock', DOCK_STYLES, { doc })
  // 对话框、左右边栏和插件直接创建的 select 都在同一文档里：在外壳层统一
  // 安装 ListboxSelect，避免每个插件各写一套下拉或漏掉原生弹层。
  const disposeListboxSelects = installListboxSelects(doc)

  root.classList.add('bio-root')
  root.textContent = ''

  // ── 布局状态（尺寸/折叠/持久化） ──────────────────────────────
  const layout: ShellLayout = createShellLayout({
    store: options.layoutStore ?? createLocalStorageLayoutStore(),
    ...(options.layoutKey !== undefined ? { key: options.layoutKey } : {}),
  })

  /**
   * 对话框宿主：挂在**外壳根节点**上。
   *
   * 两处都必须是外壳自己的：挂在外壳根上，弹窗里的控件才看得到 `--bio-*`
   * 主题变量；共用一个 layout 实例，对话框坐标才和槽位尺寸写进同一个
   * `bio-ui.layout.v1` 对象（两个实例会互相覆盖对方的字段）。
   */
  const disposeDialogHost = configureDialogs({ doc, container: root, layout })

  const shellEl = h('div', 'bio-shell')

  // ── 左栏（平台所有：工作区 + 插件面板） ──────────────────────
  //
  // 品牌字标（`options.title`）已移到功能区选项卡条的最左侧（Office 那种
  // "产品名 + 选项卡"排法），副标题也不再显示（只留作 tooltip）。左栏顶部
  // 因此只剩工作区选择器 + 收起按钮，省下的高度归结构树。
  //
  // 设置入口**不在这里**：它已经作为 Ribbon「文件」选项卡「系统」组的大按钮
  // 由宿主注册（`shell.openSettings()` 仍是公开方法）。左栏放不下第二个
  // 平台级动作，而 Office/SAP2000 的文件级设置也都在「文件」里。
  const leftRoot = h('aside', 'bio-slot bio-slot-left')
  leftRoot.dataset['slot'] = 'left'

  // P339 用户裁决：**项目（工作区）选择从左边栏移到右边栏「工作区」面板**
  // 顶部，左栏顶部不再占一行。选择器仍由外壳持有（选项/当前值/切换语义只有
  // 一份），面板通过 `mountWorkspaceSelect(container)` 把它挂到自己的头部；
  // 面板卸载时归还，不复制第二份 DOM（两份 select 必然漂移）。
  const railTop = h('div', 'bio-rail-top')
  const workspaceSelect = h('select', 'bio-workspace-select')
  workspaceSelect.addEventListener('change', () => selectWorkspace(workspaceSelect.value))

  const leftActivity = h('nav', 'bio-tab-bar bio-left-activity')
  const leftBody = h('div', 'bio-slot-body')
  leftRoot.append(leftActivity, leftBody)

  // ── 其它槽位 ────────────────────────────────────────────────
  /**
   * 解析槽位布局。
   *
   * 插件可能用 JS 传进任意值（不是 TypeScript 就没人拦）：未知模式告警并退回
   * 默认，而不是让 `undefined` 一路传到类名里。
   */
  const resolveSlotLayout = (slotId: SlotId): SlotLayout => {
    const requested = options.slotLayout?.[slotId]
    if (requested === undefined) return DEFAULT_SLOT_LAYOUT[slotId]
    if (requested !== 'tabs' && requested !== 'stack') {
      console.warn(
        t('bio-ui.shell.7', { p0: String(slotId), p1: String(String(requested)) }) +
          t('bio-ui.shell.8', { p0: String(DEFAULT_SLOT_LAYOUT[slotId]) }),
      )
      return DEFAULT_SLOT_LAYOUT[slotId]
    }
    if (requested === 'stack' && !STACKABLE_SLOTS.has(slotId)) {
      console.warn(t('bio-ui.shell.9', { p0: String(slotId) }))
      return 'tabs'
    }
    return requested
  }

  /** 每个槽位只解析一次：布局模式是创建时定的，运行中不切换。 */
  const slotLayouts: Readonly<Record<SlotId, SlotLayout>> = {
    top: resolveSlotLayout('top'),
    left: resolveSlotLayout('left'),
    main: resolveSlotLayout('main'),
    right: resolveSlotLayout('right'),
    bottom: resolveSlotLayout('bottom'),
    ai: resolveSlotLayout('ai'),
  }

  /** 可折叠槽位的折叠按钮（右栏在标题行里）；切语言时统一改 tooltip。 */
  const slotCollapseButtons = new Map<ResizableSlotId, HTMLButtonElement>()

  const makeSlot = (id: SlotId): SlotState => {
    const slotRoot = h('section', `bio-slot bio-slot-${id}`)
    slotRoot.dataset['slot'] = id
    slotRoot.dataset['layout'] = slotLayouts[id]
    if (slotLayouts[id] === 'stack') slotRoot.classList.add('is-stack')
    // 顶部是平台功能区槽位：保留 `.bio-ribbon-host` 这个历史类名，宿主与既有
    // 选择器（以及"功能区在通宽宿主里"的契约测试）不用跟着改。
    if (id === 'top') slotRoot.classList.add('bio-ribbon-host')
    const header = h('div', 'bio-slot-head')
    const tabs = h('div', 'bio-tab-bar bio-slot-tabs')
    const actions = h('div', 'bio-slot-actions')
    header.append(tabs, actions)
    const body = h('div', 'bio-slot-body')
    // 底栏不画外壳的标题行：底栏面板自己已经有「构件表/结果表/校验问题/消息」
    // 四个标签，再叠一层外壳标签就是两层标签。header 元素仍创建并保留在
    // SlotState 里（折叠/渲染逻辑不区分槽位），只是不挂进 DOM。
    // 底栏仍然可折叠：F10 与状态栏的「底栏」开关都不依赖这个标题行。
    //
    // 顶部同理不画槽位头：它只有一个平台面板（功能区），标签栏/折叠按钮都
    // 属于功能区自己（`ribbon.ts`），外壳再画一层就是重复。top 不参与折叠。
    if (id === 'bottom' || id === 'top') slotRoot.append(body)
    else slotRoot.append(header, body)

    // P312 用户要求：左/右/底栏都不再放「收起」按钮，收起/展开只由状态栏
    // 开关控制（按钮仍留在 `slotCollapseButtons` 里供文案刷新/测试读）。

    return {
      id,
      layout: slotLayouts[id],
      root: slotRoot,
      header,
      tabs,
      body,
      panels: [],
      tabButtons: new Map(),
      sections: [],
      activeId: null,
      unmount: null,
    }
  }

  leftRoot.dataset['layout'] = slotLayouts.left
  if (slotLayouts.left === 'stack') leftRoot.classList.add('is-stack')
  const leftSlot: SlotState = {
    id: 'left',
    layout: slotLayouts.left,
    root: leftRoot,
    header: railTop,
    tabs: leftActivity,
    body: leftBody,
    panels: [],
    tabButtons: new Map(),
    sections: [],
    activeId: null,
    unmount: null,
  }
  const slots: Record<SlotId, SlotState> = {
    top: makeSlot('top'),
    left: leftSlot,
    main: makeSlot('main'),
    right: makeSlot('right'),
    bottom: makeSlot('bottom'),
    ai: makeSlot('ai'),
  }

  // AI 条的面板自带 `.bio-ai-body` 样式（`styles.ts`）；外壳给的容器就是 body，
  // 把这个类补上，别让 `styles.ts` 里定义的类名悬空。
  slots.ai.body.classList.add('bio-ai-body')

  // ── 拖动分隔条 ──────────────────────────────────────────────
  const makeSplitter = (slotId: ResizableSlotId): HTMLElement => {
    const splitter = h('div', `bio-splitter bio-splitter-${slotId}`)
    splitter.title = slotId === 'bottom' ? t('panel.resizeBottom') : t('panel.resizeWidth')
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

  // ── 三列骨架（左列 / 中列 / 右列） ─────────────────────────────
  //
  // 左/右栏要**从功能区下沿通到状态栏上沿**，所以它们不能只是主槽位行里的
  // 兄弟节点：每列把"槽位 + 自己的分隔条"包成一个通高列，画布/底栏/AI 条
  // 收进中间列。左右列与中列同处一行（`.bio-work-row`），Ribbon 与状态栏
  // 仍是通宽的行——夹在中间的这一行才是三栏。
  //
  // 这样左/右栏折叠时整列消失（不留空条），中间列拿到全宽。
  //
  // 分隔条跟随所属列，而不是留在中间列的左右边缘：拖动的语义（写哪个槽位的
  // 尺寸）由 `makeSplitter` 的 slotId 决定，与它在 DOM 里挂在哪个列无关；
  // 放在列里，折叠时它会跟着列一起消失，不需要单独再藏一次。
  const leftColumn = h('div', 'bio-col is-left')
  const rightColumn = h('div', 'bio-col is-right')
  const centerColumn = h('div', 'bio-center')
  leftColumn.append(leftRoot, leftSplitter)
  rightColumn.append(rightSplitter, slots.right.root)

  // 主槽位行只剩画布：画布不再和左右栏共享一行，它的高度由中列 flex 分配。
  const mainRow = h('div', 'bio-main-row')
  mainRow.append(slots.main.root)

  // ── AI 条（外壳画 ✦ 和容器，输入框/上下文 chip 由 AI 插件渲染） ──
  const aiRoot = slots.ai.root
  aiRoot.classList.add('bio-ai')
  const aiStar = h('span', 'bio-ai-star', '✦')
  // 没有 AI 面板时给一句空态提示，避免只剩一个 ✦ 的 38px 空条；
  // 面板一挂上就隐藏（输入框的占位文案由 AI 面板自己决定）
  const aiPlaceholder = h('span', 'bio-ai-placeholder', t('ai.placeholder'))
  aiRoot.insertBefore(aiStar, aiRoot.firstChild)
  aiRoot.insertBefore(aiPlaceholder, slots.ai.header)

  // ── 状态栏 ──────────────────────────────────────────────────
  const statusBar = h('footer', 'bio-status')
  const statusText = h('span', 'bio-status-text', t('status.ready'))
  /**
   * 状态栏是否仍是占位文案（`就绪`）。
   *
   * 插件一旦 `setStatus`，状态栏归插件所有：切语言时不能把它覆盖回
   * "Ready"——那句话已经不代表当前状态了。
   */
  let statusIsPlaceholder = true
  // 顺序即契约：leading（状态即动作的入口）→ 一次性回执 → 常驻项 → 槽位开关。
  //
  // 为什么 leading 在状态文本之前：模型锁这类"状态本身就是按钮"的入口要
  // 先被看到、先被点到；把它放在一句可能很长的回执后面，用户会先读到
  // 「模型已锁定…」的说明再去找按钮。启用 leading 的插件因此不再另写一条
  // 锁状态文本——按钮就是状态。
  const statusLeadingHost = h('div', 'bio-status-leading')
  const statusItemHost = h('div', 'bio-status-items')
  const statusToggles = h('div', 'bio-status-toggles')
  statusBar.append(statusLeadingHost, statusText, statusItemHost, statusToggles)

  // ── 状态栏常驻状态项（P7.14：求解状态 / 模型锁） ──────────────
  //
  // 与功能区命令的区别：状态项描述"当前一直成立的状态"，点击才执行动作；
  // 文案/颜色都是函数，状态变化时由插件调 `update()` 就地刷新。
  //
  // 普通状态项为什么在 `statusText` 之后：状态文本是**一次性**动作回执
  // （检查摘要、平衡定位），状态项是**常驻**事实（还没求解）。两者放同一行
  // 时，常驻项靠右更稳定——回执变长变短不会让常驻项跳来跳去。`leading:true`
  // 的项是例外（见上）：它本身就是最需要被先看到的入口。
  const STATUS_ITEM_DEFAULT_ORDER = 100
  const STATUS_TONES: readonly StatusTone[] = ['ok', 'warn', 'error', 'info', 'muted']

  interface StatusItemEntry {
    readonly item: StatusItem
    readonly button: HTMLButtonElement
    /** 注册顺序：同 order 的稳定排序依据（与功能区 `seq` 同口径）。 */
    readonly seq: number
    /** 注册时按 `leading` 选定的容器：分区是静态契约，不随 update 迁移。 */
    readonly host: HTMLElement
  }

  const statusItemEntries = new Map<string, StatusItemEntry>()
  let statusItemSeq = 0

  const statusErrorText = (error: unknown): string =>
    error instanceof Error ? error.message : String(error)

  const statusOrderOf = (entry: StatusItemEntry): number => {
    const value = entry.item.order
    return typeof value === 'number' && Number.isFinite(value)
      ? value
      : STATUS_ITEM_DEFAULT_ORDER
  }

  /** 现读文案；函数坏了退回 id（按钮不能变成空块，否则用户不知道那是什么）。 */
  const resolveStatusText = (item: StatusItem): string => {
    try {
      const text = item.text()
      if (typeof text === 'string') return text
      console.warn(t('bio-ui.shell.30', { p0: String(item.id) }))
    } catch (error) {
      console.warn(
        t('bio-ui.shell.31', { p0: String(item.id), p1: statusErrorText(error) }),
      )
    }
    return item.id
  }

  /** tooltip：没给/抛错/空串就退回文案本身（按钮始终有一个可读的悬停说明）。 */
  const resolveStatusTitle = (item: StatusItem, fallback: string): string => {
    const source = item.title
    if (typeof source !== 'function') return fallback
    try {
      const title = source()
      if (typeof title === 'string' && title !== '') return title
    } catch (error) {
      console.warn(
        t('bio-ui.shell.31', { p0: String(item.id), p1: statusErrorText(error) }),
      )
    }
    return fallback
  }

  /**
   * 状态色：只认五个已知值；抛错/未知值按"无色"渲染。
   *
   * 与功能区 `resolveTone` 同一口径——tone 只影响配色，不能让一个装饰性
   * 字段把点击路径变成异常。
   */
  const resolveStatusTone = (item: StatusItem): StatusTone | undefined => {
    const source = item.tone
    if (typeof source !== 'function') return undefined
    try {
      const value: unknown = source()
      if (STATUS_TONES.includes(value as StatusTone)) return value as StatusTone
    } catch {
      // 静默：状态色是装饰，求值失败不该在每次 update 刷一条告警。
    }
    return undefined
  }

  /** 可用性：抛错按**禁用**处理（宁可点不了，也不要点击路径 TypeError）。 */
  const resolveStatusEnabled = (item: StatusItem): boolean => {
    if (typeof item.enabled !== 'function') return true
    try {
      return item.enabled() !== false
    } catch (error) {
      console.warn(
        t('bio-ui.shell.31', { p0: String(item.id), p1: statusErrorText(error) }),
      )
      return false
    }
  }

  /**
   * 把一个状态项的当前值刷到按钮上。
   *
   * 只改这一个按钮的文本/属性/类名，**不动整条状态栏**：其它状态项、状态
   * 文本与槽位开关的 DOM 都不重建（就地更新也保住了焦点与 hover）。
   */
  const applyStatusItem = (entry: StatusItemEntry): void => {
    const { item, button } = entry
    const text = resolveStatusText(item)
    button.textContent = text
    button.title = resolveStatusTitle(item, text)
    const tone = resolveStatusTone(item)
    for (const candidate of STATUS_TONES) {
      button.classList.toggle(`is-${candidate}`, candidate === tone)
    }
    // `commandId` 是给既有验收/快捷键选择器用的稳定钩子；没有就删掉属性，
    // 避免状态项从"带命令"退回普通项时留着旧值。
    if (typeof item.commandId === 'string' && item.commandId !== '') {
      button.dataset['command'] = item.commandId
    } else {
      delete button.dataset['command']
    }
    button.disabled = !resolveStatusEnabled(item)
  }

  /**
   * 按 order 升序、同 order 按注册顺序把按钮插到**本分区**的正确位置。
   *
   * 只在同一容器内比较：leading 项与普通项的 order 不互相影响（否则给锁项
   * `order:10` 会把它挤到普通项左侧，而 DOM 上它本来就在另一个容器里）。
   */
  const insertStatusButton = (entry: StatusItemEntry): void => {
    const ownOrder = statusOrderOf(entry)
    const siblings = [...statusItemEntries.values()]
      .filter((other) => other !== entry && other.host === entry.host)
      .sort((left, right) => {
        const byOrder = statusOrderOf(left) - statusOrderOf(right)
        return byOrder !== 0 ? byOrder : left.seq - right.seq
      })
    const reference = siblings.find((other) => {
      const order = statusOrderOf(other)
      return order > ownOrder || (order === ownOrder && other.seq > entry.seq)
    })
    entry.host.insertBefore(entry.button, reference?.button ?? null)
  }

  /** 切语言时统一刷新（文案/tooltip 都是函数，重新求值即可）。 */
  const refreshStatusItems = (): void => {
    for (const entry of statusItemEntries.values()) applyStatusItem(entry)
  }

  const addStatusItem = (item: StatusItem): StatusItemHandle => {
    if (item === null || typeof item !== 'object') {
      throw new Error(t('bio-ui.shell.32'))
    }
    if (typeof item.id !== 'string' || item.id === '') {
      throw new Error(t('bio-ui.shell.32'))
    }
    if (typeof item.text !== 'function') {
      throw new Error(t('bio-ui.shell.33', { p0: item.id }))
    }
    if (statusItemEntries.has(item.id)) {
      throw new Error(t('bio-ui.shell.34', { p0: item.id }))
    }

    const button = h('button', 'bio-status-item')
    button.type = 'button'
    statusItemSeq += 1
    const entry: StatusItemEntry = {
      item,
      button,
      seq: statusItemSeq,
      host: item.leading === true ? statusLeadingHost : statusItemHost,
    }
    applyStatusItem(entry)
    button.addEventListener('click', () => {
      // 程序化点击/脚本绕过 `disabled` 时仍要尊重 enabled：与功能区 `run()`
      // 前的兜底同口径。
      if (!resolveStatusEnabled(item)) return
      if (typeof item.onClick !== 'function') return
      try {
        item.onClick()
      } catch (error) {
        console.warn(
          t('bio-ui.shell.35', { p0: String(item.id), p1: statusErrorText(error) }),
        )
      }
    })
    statusItemEntries.set(item.id, entry)
    insertStatusButton(entry)

    return {
      update() {
        // 已注销的句柄不能把已经移除的按钮"复活"成注册表外的幽灵。
        if (statusItemEntries.get(item.id) !== entry) return
        applyStatusItem(entry)
      },
      dispose() {
        if (statusItemEntries.get(item.id) !== entry) return
        statusItemEntries.delete(item.id)
        button.remove()
      },
    }
  }

  // ── 提示浮层（外壳与功能区命令共用） ──────────────────────────
  //
  // P318：队列/位置/时长/语义色收进 `toast.ts` 的 `createToastHost`，外壳只
  // 负责把它挂到根节点上并把 `notify` 指过去。结构视口/插件走同一个宿主时，
  // 用户看到的提示位置与停留时长才真正一致（此前是各造一套）。
  const toastHost: ToastHost = createToastHost({
    doc,
    holdMs: PLATFORM_TOAST_HOLD_MS,
    fadeMs: PLATFORM_TOAST_FADE_MS,
    position: 'top-center',
  })
  root.append(toastHost.element)

  /**
   * 弹一条提示。
   *
   * 定义在功能区之前：`createRibbon` 的 `context.notify` 要指到这里，
   * 让"命令执行了"和状态栏/toast 是同一套反馈，而不是功能区自己写 console。
   *
   * `kind` 决定语义色（`bio-toast-info/success/warn/error`，CSS 用 `--bio-ok` /
   * `--bio-warn` / `--bio-error-text` token）：普通信息绿、成功绿、降级警告黄、
   * 失败红。P160 用户反馈停留太短看不清，hold 从 2600ms 提到 4200ms。
   */
  const notify = (message: string, kind: ToastKind = 'info'): void => {
    // 插件是 JS，可能传旧值 / 拼错的值；未知 kind 一律按 info，不能落出一个
    // 没有 CSS 规则的 `.bio-toast-fatal`（看起来像没上色）。归一化在宿主里做。
    toastHost.show(message, kind)
  }

  // ── 功能区（通宽，三栏之上） ──────────────────────────────────
  //
  // `.bio-shell` 是**纵向 flex**：`top` 槽位是第一个子项（功能区由自身 122 /
  // 折叠 28px 高度占位），三栏行 `flex: 1 1 auto`，状态栏是最后一行。三栏的
  // 高度因此自动是"功能区下沿到状态栏上沿"——不用绝对定位，也不会叠在画布上。
  //
  // 通宽后功能区通常不再溢出；窄屏时内容区仍横向滚动（`ribbon.ts` 的
  // `.bio-scroll-x`），不换行、不改高度。选项卡与折叠状态写进同一个布局
  // 持久化对象（bio-ui.layout.v1）。
  //
  // `options.title` 现在画在功能区选项卡条最左侧（品牌字标）；没传 title 的
  // 宿主不显示占位块。副标题不占版面，只作为字标的 tooltip 保留语义。
  const brandLabel = (options.title ?? '').trim()
  const brandSubtitle = (options.subtitle ?? '').trim()
  const ribbon = createRibbon({
    doc,
    tabs: PLATFORM_RIBBON_TABS,
    ...(layout.state.ribbon.tab !== '' ? { defaultTab: layout.state.ribbon.tab } : {}),
    collapsed: layout.state.ribbon.collapsed,
    ...(brandLabel !== ''
      ? { brand: { label: brandLabel, ...(brandSubtitle !== '' ? { title: brandSubtitle } : {}) } }
      : {}),
    notify: (message, kind) => notify(message, kind),
    onStateChange: (state) => layout.setRibbonState(state),
  })

  // 外壳的三行：通宽顶部槽位（功能区）→ 三栏工作行 → 通宽状态栏。
  //
  // 顶部不再是一个匿名 host div，而是**和别的槽位同构的 `top` 槽位**：功能区
  // 作为平台内置面板（`platform.ribbon`）挂在它的 body 里。这样"顶部也是槽位"
  // 的架构统一，但功能区本身仍由 `ribbon.ts` 完整拥有（标签/命令/折叠不变）。
  // ── 底部共享 dock（P235） ─────────────────────────────────
  //
  // 命令与 AI 共用一条底栏：标签条/高度拖拽/收起/快捷键/持久化归外壳，
  // 标签内容由插件注册（CAD 注册命令标签、AI 注册 AI 标签）。没有标签时
  // 整条 dock 不出现，旧宿主仍可用原来的 `ai` 38px 输入条。
  const dock = createDock({
    doc,
    onChange: () => {
      dockStatusHandle?.update()
    },
  })

  /**
   * 状态栏汇总项：命令运行中 / AI 运行中 / 等待确认。
   *
   * 空闲时文案为空，CSS 把空按钮隐藏（`.bio-status-item:empty`）——
   * 不占位置，也不冒充"就绪"（那是 `setStatus` 的一次性回执）。
   *
   * **懒注册**：没有任何 dock 标签的宿主（旧宿主/纯结构配置）不该多出
   * 一个永远空的状态项，也不该改变既有状态栏的注册顺序。
   */
  let dockStatusHandle: StatusItemHandle | null = null
  const ensureDockStatusItem = (): StatusItemHandle => {
    if (dockStatusHandle !== null) return dockStatusHandle
    dockStatusHandle = addStatusItem({
      id: 'platform.dock',
      commandId: 'platform.dock',
      order: 5,
      text: () => dock.status().text,
      tone: () => dock.status().tone,
      title: () => '命令 / AI 共用底栏（Ctrl+1 命令，Ctrl+2 AI，Ctrl+~ 聚焦）',
      onClick: () => dock.focusActive(),
    })
    return dockStatusHandle
  }

  const statusHost = h('div', 'bio-status-host')
  statusHost.append(statusBar)

  // 中列顺序即视觉顺序：画布 → 底栏分隔条 → 底栏 → AI 条（状态栏在列外）。
  // dock 的 DOM 在**第一个标签注册时**才挂进中列：没有 dock 标签的宿主
  //（旧宿主/纯结构配置）中列结构与 P232 之前完全一致，不多两个空节点。
  const attachDock = (): void => {
    if (dock.element.parentElement === centerColumn) return
    centerColumn.insertBefore(dock.splitter, aiRoot)
    centerColumn.insertBefore(dock.element, aiRoot)
  }
  centerColumn.append(mainRow, bottomSplitter, slots.bottom.root, aiRoot)

  const workRow = h('div', 'bio-work-row')
  workRow.append(leftColumn, centerColumn, rightColumn)
  shellEl.append(slots.top.root, workRow, statusHost)
  root.append(shellEl)

  // ── 设置抽屉 ────────────────────────────────────────────────
  //
  // 结构固定为 header / main（nav + body）/ footer 三行：header 与 footer
  // 不滚动，只有内容区滚。面板高度随内容收缩（min/max-height 夹住），
  // 内容少时不会在下方留一大片空白。
  const settingsDrawer = h('div', 'bio-settings')
  settingsDrawer.setAttribute('role', 'dialog')
  settingsDrawer.setAttribute('aria-modal', 'true')
  settingsDrawer.setAttribute('aria-label', t('settings.title'))
  const settingsPanel = h('div', 'bio-settings-panel')
  const settingsHeader = h('header', 'bio-settings-header')
  const settingsHeading = h('div', 'bio-settings-heading')
  const settingsTitle = h('h2', '', t('settings.title'))
  // 标题栏只保留主标题；「设置即时生效」已写在 footer，不再在标题下重复。
  settingsHeading.append(settingsTitle)
  const settingsClose = h('button', 'bio-settings-close', '✕')
  settingsClose.type = 'button'
  settingsClose.title = t('dialog.close')
  settingsClose.setAttribute('aria-label', t('dialog.close'))
  settingsClose.addEventListener('click', () => closeSettings())
  settingsHeader.append(settingsHeading, settingsClose)
  // 布局参照 DSH：左侧分区导航，右侧内容栏，一次只看一个分区
  const settingsNav = h('nav', 'bio-settings-nav')
  settingsNav.setAttribute('aria-label', t('settings.nav'))
  const settingsBody = h('div', 'bio-settings-body')
  const settingsMain = h('div', 'bio-settings-main')
  settingsMain.append(settingsNav, settingsBody)
  const settingsFooter = h('footer', 'bio-settings-footer')
  const settingsFooterNote = h('span', 'bio-settings-footer-note', t('settings.immediate'))
  const settingsDone = h('button', 'bio-settings-done', t('settings.done'))
  settingsDone.type = 'button'
  settingsDone.addEventListener('click', () => closeSettings())
  settingsFooter.append(settingsFooterNote, settingsDone)
  settingsPanel.append(settingsHeader, settingsMain, settingsFooter)
  settingsDrawer.append(settingsPanel)
  settingsDrawer.addEventListener('click', (event) => {
    if (event.target === settingsDrawer) closeSettings()
  })
  root.append(settingsDrawer)

  // ── 状态 ────────────────────────────────────────────────────
  let workspaces: WorkspaceInfo[] = [...(options.workspaces ?? [])]
  let activeWorkspace: WorkspaceInfo | null = null
  /**
   * 已通知给 onWorkspaceChange 订阅者的工作区 id。
   *
   * `setWorkspaces` 选中新活动工作区时，紧接着的 `selectWorkspace` 可能已经
   * 通知了最终目标（列表加载后直接选 URL 指定的工作区）。用一次微任务合并
   * 这段同步调用，既补上了“只有 setWorkspaces、没有 selectWorkspace”的首次
   * 工作区通知，又不会给同一 tick 里的两次操作重复通知/重复打开。
   */
  let lastNotifiedWorkspaceId: string | null = null
  let workspaceNotifyScheduled = false
  /** 窄屏下左栏的临时收起（不写持久化；见 `NARROW_LEFT_MAX_WIDTH`）。 */
  let narrowLeftCollapsed =
    typeof globalThis.innerWidth === 'number' && globalThis.innerWidth < NARROW_LEFT_MAX_WIDTH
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

  /**
   * 把平台自己画的所有文案重新求值一次（切语言时调用）。
   *
   * 插件注册的字符串标题不在其中：它们要么已经是函数标题（`ribbon.refresh()`
   * 统一处理），要么是注册时快照——那是插件自己的决定，外壳不替它猜。
   */
  const applyStaticTexts = (): void => {

    for (const [slotId, button] of slotCollapseButtons) {
      button.title = t('panel.collapse', { label: slotLabel(slotId) })
    }
    leftSplitter.title = t('panel.resizeWidth')
    rightSplitter.title = t('panel.resizeWidth')
    bottomSplitter.title = t('panel.resizeBottom')
    for (const [slotId, button] of statusToggleButtons) {
      button.setAttribute('aria-label', slotLabel(slotId))
      button.title = t('panel.toggleTitle', { label: slotLabel(slotId) })
    }
    aiPlaceholder.textContent = t('ai.placeholder')
    settingsTitle.textContent = t('settings.title')
    settingsFooterNote.textContent = t('settings.immediate')
    settingsDone.textContent = t('settings.done')
    settingsClose.title = t('dialog.close')
    settingsClose.setAttribute('aria-label', t('dialog.close'))
    settingsNav.setAttribute('aria-label', t('settings.nav'))
    settingsDrawer.setAttribute('aria-label', t('settings.title'))
    if (statusIsPlaceholder) statusText.textContent = t('status.ready')
    // 状态项的文案/颜色都是插件函数，切语言后统一重新求值。
    refreshStatusItems()
  }

  // 语言变化：平台文案 + 功能区（函数标题在这里重新求值）；
  // 设置抽屉开着时重画一次，让分区标题/下拉当前值跟上。
  const unsubscribeLocale = subscribeLocale(() => {
    applyStaticTexts()
    ribbon.refresh()
    // 槽位头也要重渲染：段标题来自 `groupTitleOf()`（渲染时取词条），
    // 面板下拉选项来自 `panel.title`（插件可用 getter 现算）。只改平台文案
    // 不重渲染槽位，右栏「属性/分析/结果」会停在启动语言——R3 的漏点。
    // `renderStack()` 会复用已挂载的分区/面板 DOM（不重挂），成本只有标题与
    // 下拉选项的文本更新。
    for (const slot of Object.values(slots)) renderSlot(slot)
    if (settingsOpen) renderSettings()
  })
  applyStaticTexts()

  // 主题变化：功能区里的「主题」下拉显示的是**当前选中值**，必须重算标签；
  // 主题分区自己订阅了服务回填下拉，所以设置页不重画（重画会在 select 的
  // change 回调里拆掉它自己，焦点丢失）。
  const unsubscribeTheme = theme.subscribe(() => {
    ribbon.refresh()
  })

  // 平台自己的设置分区：每个宿主都该有「界面语言」与「主题」，不要求应用
  // 重复注册。应用想换成自定义实现时用同一个 id 注册会得到"id 重复"错误
  // ——那是好事，两个语言/主题下拉同时存在会互相覆盖持久化值。
  settingsSections.set('bio.locale', createLanguageSettingsSection(options.localeStore))
  settingsSections.set('bio.theme', createThemeSettingsSection(theme))

  // ── 区域注册表（组合点） ─────────────────────────────────────
  const regions = new RegionRegistry({ createContainer: () => doc.createElement('div') })

  // ── 工作区 ──────────────────────────────────────────────────
  const renderWorkspaces = (): void => {
    workspaceSelect.textContent = ''
    if (workspaces.length === 0) {
      const option = h('option', '', t('workspace.none'))
      option.value = ''
      workspaceSelect.append(option)
      workspaceSelect.disabled = true
      // 没有工作区时选择器本身隐藏；它现在挂在右栏「工作区」面板顶部，
      // 面板行仍保留（文件区照常可看），不留空的下拉框。
      workspaceSelect.style.display = 'none'
      return
    }
    workspaceSelect.style.display = ''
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
    notifyWorkspace(workspace)
  }

  /** 通知工作区订阅者；同一活动工作区不重复通知。 */
  function notifyWorkspace(workspace: WorkspaceInfo): void {
    if (lastNotifiedWorkspaceId === workspace.id) return
    options.onWorkspaceChange?.(workspace)
    lastNotifiedWorkspaceId = workspace.id
    for (const handler of [...workspaceHandlers]) {
      try {
        handler(workspace)
      } catch (error) {
        console.error(t('bio-ui.shell.10'), error)
      }
    }
  }

  /**
   * 列表更新只改了 activeWorkspace 时，补一次工作区通知。
   *
   * 推迟到微任务：列表加载后通常立刻 `selectWorkspace(target)`；如果那次
   * 已经通知了最终目标（`notifyWorkspace` 更新了 lastNotified），这里就跳过。
   * 若 target 就是 setWorkspaces 选中的第一项、selectWorkspace 因“未变化”
   * 提前返回，则这里补发该工作区的通知。
   */
  const scheduleWorkspaceNotify = (): void => {
    if (workspaceNotifyScheduled) return
    workspaceNotifyScheduled = true
    queueMicrotask(() => {
      workspaceNotifyScheduled = false
      if (activeWorkspace === null) return
      notifyWorkspace(activeWorkspace)
    })
  }

  // ── 可见性 / 布局 ───────────────────────────────────────────
  const slotHasPanels = (slotId: SlotId): boolean => slots[slotId].panels.length > 0

  /**
   * 槽位当前是否可见。
   *
   * 规则：
   *  - `top` 是平台功能区：有面板就显示（正常恒有 `platform.ribbon`），
   *    不参与折叠/临时隐藏；
   *  - `main` 画布常显（没有视口面板时是"空画布"，不是布局坏掉）；
   *  - `ai` 常驻（38px），只有显式 `setSlotVisible('ai', false)` 才隐藏；
   *  - `left`/`right`/`bottom` 没面板时自动隐藏，不留空条（左栏尤其重要：
   *    没有结构树面板时不该留一条空白栏）。
   */
  const slotVisible = (slotId: SlotId): boolean => {
    if (hiddenSlots.has(slotId)) return false
    if (slotId === 'top') return slotHasPanels(slotId)
    if (slotId === 'main' || slotId === 'ai') return true
    if (!slotHasPanels(slotId)) return false
    // 窄屏默认收起左栏（会话内）；按 `[` 后 `narrowLeftCollapsed` 置 false。
    if (slotId === 'left' && narrowLeftCollapsed) return false
    return !layout.state.collapsed[slotId]
  }

  /**
   * 通高列的显隐。
   *
   * 同时写类与行内样式：类负责样式表存在时的显示规则；行内 `display:none`
   * 与 `width:0` 保证即使样式表没加载（或测试替身不做样式计算）也**不占位**。
   * "折叠后中间列拿到全宽"不能依赖某一条 CSS 恰好生效。
   *
   * 槽位自己的 `is-hidden` 仍然照旧维护——那是面板契约的一部分（插件与既有
   * 测试都按它判断槽位可见性），列只是个通高包装。
   */
  const setColumnVisible = (column: HTMLElement, visible: boolean): void => {
    column.classList.toggle('is-hidden', !visible)
    column.style.display = visible ? '' : 'none'
    column.style.width = visible ? '' : '0px'
  }

  const applyVisibility = (): void => {
    for (const slotId of SLOT_IDS) {
      // dock 有标签时，原来的 38px AI 条整条让位（不只是隐藏内容：
      // 保留 38px 空条会白占画布高度）。没有 dock 标签时行为不变。
      const replacedByDock = slotId === 'ai' && dock.hasTabs()
      slots[slotId].root.classList.toggle(
        'is-hidden',
        !slotVisible(slotId) || replacedByDock,
      )
    }
    setColumnVisible(leftColumn, slotVisible('left'))
    setColumnVisible(rightColumn, slotVisible('right'))
    leftSplitter.classList.toggle('is-hidden', !slotVisible('left'))
    rightSplitter.classList.toggle('is-hidden', !slotVisible('right'))
    bottomSplitter.classList.toggle('is-hidden', !slotVisible('bottom'))
    for (const [slotId, button] of statusToggleButtons) {
      // P312：底栏折叠状态由 dock 自己持有（命令/AI 标签的高度记忆）；状态栏
      // 开关是它的唯一入口，激活态看 dock，不看空的 bottom 槽位。
      if (slotId === 'bottom' && dock.hasTabs()) {
        button.classList.toggle('is-active', !dock.isCollapsed())
        button.disabled = false
        continue
      }
      button.classList.toggle('is-active', slotVisible(slotId))
      button.disabled = !slotHasPanels(slotId)
    }
    // 左栏只有一个面板时不画活动栏：设计稿左栏直接就是树；
    // stack 模式下由各段标题负责切换，活动栏也不需要
    leftActivity.style.display =
      leftSlot.layout === 'stack' || leftSlot.panels.length <= 1 ? 'none' : ''
    // 两个标签都没注册时（旧宿主/无插件）仍显示 AI 条与占位文案。
    aiPlaceholder.style.display = dock.hasTabs() || slotHasPanels('ai') ? 'none' : ''
  }

  const applyLayout = (): void => {
    // 功能区（ribbon）**不进** CSS 变量、也不靠绝对定位：它是 `.bio-shell` 的
    // 第一个纵向 flex 子项，由自身 118/28px 高度占位；三栏行 `flex: 1` 自动
    // 让出高度，状态栏吃掉最后 26px。所以这里只写栏宽/底栏高：
    //
    //  - `--bio-left-width` / `--bio-right-width` 是**槽位内容宽**（列宽 = 它 + 3px
    //    分隔条），语义与左右栏还在主槽位行里时一致；
    //  - `--bio-bottom-height` 仍由底栏槽位自己消费（它在中间列里）。
    //
    // 列的显隐走 `applyVisibility`（折叠时整列归零，不留空条）。
    shellEl.style.setProperty('--bio-left-width', `${layout.state.left}px`)
    shellEl.style.setProperty('--bio-right-width', `${layout.state.right}px`)
    shellEl.style.setProperty('--bio-bottom-height', `${layout.state.bottom}px`)
    // 分区高度也是布局状态：外部改 `stackHeights`（另一个外壳实例/测试）时，
    // 这里负责把状态重新映射到 CSS 变量，与栏宽同一个订阅口径。
    syncStackSectionHeights()
    applyVisibility()
  }

  /** 折叠/展开一个可折叠槽位（没有面板时不动作，避免展开一条空栏）。 */
  const toggleCollapsed = (slotId: ResizableSlotId): void => {
    // P312：底栏的命令/AI 标签在 dock 里；状态栏「底栏」开关必须先折 dock，
    // 不能只折一个空的 bottom 槽位（那样看起来“按钮没反应”）。
    if (slotId === 'bottom' && dock.hasTabs()) {
      dock.toggleCollapsed()
      dockStatusHandle?.update()
      applyVisibility()
      return
    }
    if (!slotHasPanels(slotId)) return
    // 窄屏默认收起时，第一次按 `[` / 状态栏开关是“展开”，而不是把已折叠的
    // 持久化状态再折一次（否则窄屏用户按一下没反应）。
    if (slotId === 'left' && narrowLeftCollapsed) {
      narrowLeftCollapsed = false
      layout.setCollapsed('left', false)
      ensureActive(slots.left)
      applyVisibility()
      return
    }
    const collapsed = layout.toggle(slotId)
    if (!collapsed) ensureActive(slots[slotId])
  }

  /** 确保槽位有活动面板（注册/展开之后调用）。stack 模式下"活动"在段里，不走这里。 */
  const ensureActive = (slot: SlotState): void => {
    if (slot.layout === 'stack') return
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
        throw new Error(t('bio-ui.shell.11', { p0: String(panel.id) }))
      }
      if (!(panel.regions ?? []).includes(name)) {
        throw new Error(
          t('bio-ui.shell.12', { p0: String(panel.id), p1: String(name) }),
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

  /**
   * 挂载一个面板到容器。
   *
   * 返回值是卸载函数（插件漏写 return 时兜底为 `null`）；挂载抛错被隔离成
   * 容器里的一条可见错误，不拖垮同一个槽位里的其它面板（stack 模式下一次
   * 会挂好几个面板，这条隔离比 tabs 模式更重要）。
   */
  const mountInto = (container: HTMLElement, panel: PanelDescriptor): (() => void) | null => {
    activeMounts.add(panel.id)
    try {
      const unmount = panel.mount(container, panelContext(panel))
      // 插件是 JS：漏写 return 不该让外壳在切换时 TypeError
      return typeof unmount === 'function' ? unmount : null
    } catch (error) {
      console.error(t('bio-ui.shell.13'), panel.id, error)
      container.textContent = t('bio-ui.shell.14', { p0: String(panel.id), p1: String(String(error)) })
      activeMounts.delete(panel.id)
      regions.releaseOwner(panel.id)
      return null
    }
  }

  /** 卸载一个已挂载的面板并释放它声明的区域。对"从没挂上"的面板是空操作。 */
  const unmountFrom = (panelId: string, unmount: (() => void) | null): void => {
    try {
      if (unmount !== null) {
        try {
          unmount()
        } catch (error) {
          console.error(t('bio-ui.shell.15'), panelId, error)
        }
      }
    } finally {
      activeMounts.delete(panelId)
      regions.releaseOwner(panelId)
    }
  }

  /** 卸载槽位当前挂载的面板与其区域贡献（`tabs` 模式）。 */
  const releaseActive = (slot: SlotState): void => {
    const panelId = slot.activeId
    const unmount = slot.unmount
    slot.unmount = null
    if (panelId === null) return
    unmountFrom(panelId, unmount)
  }

  /**
   * 标签页切换时的槽位滚动位置（`slotId:panelId` → scrollTop）。
   *
   * 切换标签会卸载并重挂面板（生命周期契约不变），`slot.body` 的滚动位置随之
   * 归零。用户只是从「属性」切到「结果」再切回来，不应该重新从顶部找一遍；
   * 这里只记**槽位正文**的滚动，面板内部的虚拟列表（模型树/表格）由各自的
   * `createUi` 跨挂载保留状态，不重复接管。
   */
  const tabScrollTops = new Map<string, number>()

  const activate = (slot: SlotState, panelId: string): void => {
    const panel = slot.panels.find((candidate) => candidate.id === panelId)
    if (panel === undefined) return
    if (slot.activeId !== null) {
      const previous = Number(slot.body.scrollTop)
      if (Number.isFinite(previous) && previous > 0) {
        tabScrollTops.set(`${slot.id}:${slot.activeId}`, previous)
      }
    }
    releaseActive(slot)
    slot.activeId = panelId
    slot.body.textContent = ''
    for (const [id, tab] of slot.tabButtons) tab.classList.toggle('is-active', id === panelId)
    slot.unmount = mountInto(slot.body, panel)
    const saved = tabScrollTops.get(`${slot.id}:${panelId}`)
    if (saved !== undefined && Number.isFinite(saved)) {
      // 同步挂载后内容已经就位；下一帧再写一次，兜住浏览器对"刚插入就滚动"
      // 的布局延迟（测试替身没有 rAF，直接写即可）。
      slot.body.scrollTop = saved
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          slot.body.scrollTop = saved
        })
      }
    }
  }

  const remountActive = (slot: SlotState): void => {
    if (slot.layout === 'stack') {
      for (const section of slot.sections) mountSection(slot, section, section.activeId)
      return
    }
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

  // ── 堆叠布局（stack） ───────────────────────────────────────
  //
  // 与 tabs 模式的区别只有一条：**组是"段"而不是"标签"**。段全部可见、
  // 各自可折叠；面板依旧不感知布局，外壳只是把它的容器从"槽位 body"
  // 换成"某个段的 body"。所以同一份插件面板两种模式都能用。

  /** 分区折叠状态（布局层持久化，刷新后读回）。 */
  const isSectionCollapsed = (key: string): boolean =>
    layout.state.collapsedSections[key] === true

  const applySectionCollapsed = (section: StackSection, collapsed: boolean): void => {
    // 用 hidden 而不是换 DOM：面板保持挂载，折叠/展开不丢面板内部状态
    section.body.hidden = collapsed
    section.root.classList.toggle('is-collapsed', collapsed)
    section.arrow.textContent = collapsed ? '▸' : '▾'
    section.head.setAttribute('aria-expanded', String(!collapsed))
  }

  const setSectionCollapsedState = (section: StackSection, collapsed: boolean): void => {
    layout.setSectionCollapsed(section.key, collapsed)
    applySectionCollapsed(section, collapsed)
  }

  const expandSection = (section: StackSection): void => {
    if (isSectionCollapsed(section.key)) setSectionCollapsedState(section, false)
  }

  /** 分隔条尺寸（px）：与 styles.ts 的 `.bio-stack-splitter` 保持一致。 */
  const STACK_SPLITTER_SIZE = 5

  /** 键盘方向键每次调整的步长（px）。 */
  const STACK_SPLITTER_STEP = 8

  /**
   * 折叠段只剩标题行时的兜底高度（px）：与 styles.ts 的
   * `.bio-stack-section-head { height: 28px }` 一致。
   *
   * 正常路径回读段根节点的实际渲染高度（折叠后即标题行 + 1px 边框，见
   * {@link collapsedSectionHeight}）；只有测试替身 / 尚未布局、量不到真实
   * 高度时才用这个常量。
   */
  const STACK_COLLAPSED_HEAD_HEIGHT = 28

  /** 分区的显式高度（px）：用户拖过的值优先，否则用默认值。 */
  const sectionHeightOf = (section: StackSection): number =>
    layout.state.stackHeights[section.key] ?? defaultStackSectionHeight(section.key)

  /**
   * 把高度写到段根节点的 CSS 变量上，并同步分隔条的 ARIA 值。
   *
   * 用 `style.setProperty('--bio-stack-section-h', …)` 而不是 `.style.height = …`：
   *
   *  1. 变量只表达“这一段多高”，折叠（`.is-collapsed { height:auto }`）与
   *     最后一段的 grow 规则仍能由类覆盖——内联 `height` 会压过它们；
   *  2. 设计 token 检查把 `.style.xxx =` 记为内联样式违规，变量写法不新增。
   */
  const paintSectionHeight = (section: StackSection, height: number): void => {
    section.root.classList.add('is-sized')
    section.root.style.setProperty('--bio-stack-section-h', `${height}px`)
    section.splitter.setAttribute('aria-valuenow', String(height))
    section.splitter.setAttribute('aria-valuetext', `${height}px`)
  }

  /**
   * 按布局状态刷新一段：非最后一段写显式高度，最后一段交回 flex 剩余空间。
   *
   * 折叠/展开、拖拽提交、外部布局变更都走这里——段高永远从**状态**推导，
   * 不从当前 DOM 高度回读。否则“内容多 → 量到更高 → 写回状态”就会跳。
   */
  const applySectionHeight = (section: StackSection, grow: boolean): void => {
    if (grow) {
      section.root.classList.remove('is-sized')
      section.root.style.removeProperty('--bio-stack-section-h')
      return
    }
    paintSectionHeight(section, sectionHeightOf(section))
  }

  /** 读 stack body 的可用高度；拿不到（尚未布局 / 测试替身）时返回 null。 */
  const stackAvailableHeight = (slot: SlotState): number | null => {
    const height = slot.body.clientHeight
    return typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : null
  }

  /** 量一个元素的实际渲染高度；替身 / 尚未布局时返回 null。 */
  const measuredHeight = (element: HTMLElement): number | null => {
    if (typeof element.getBoundingClientRect !== 'function') return null
    const height = element.getBoundingClientRect().height
    return typeof height === 'number' && Number.isFinite(height) && height > 0
      ? Math.round(height)
      : null
  }

  /**
   * 折叠段当前实际占用的高度：折叠后段根节点是 `height:auto`，只剩标题行
   * （CSS 28px）与段自身的 1px 下边框。
   *
   * 量**段根节点**而不是标题行：段根节点的 rect 才是它在 stack body 里真正
   * 占掉的高度（含边框）。只量标题行会漏掉那 1px，几段折叠后目标段就会
   * 超出可用高度几像素、右栏平白多出一条滚动条。
   *
   * 量不到（测试替身 / 尚未布局）才退回标题行常量——折叠状态由布局状态给出，
   * 标题行高度由 CSS 给出，两者都不该拿显式段高（260/220）顶替。
   */
  const collapsedSectionHeight = (section: StackSection): number =>
    measuredHeight(section.root) ?? STACK_COLLAPSED_HEAD_HEIGHT

  /** 一段当前实际占用的高度：展开段按显式高度（与 DOM 一致），折叠段按标题行（含边框）。 */
  const sectionActualHeight = (section: StackSection): number =>
    isSectionCollapsed(section.key) ? collapsedSectionHeight(section) : sectionHeightOf(section)

  /**
   * 拖动/键盘调整时的夹取：**上限只由其它段的当前实际高度 + 分隔条决定**。
   *
   *  - 其它非最后段：展开按显式高度（与 DOM 一致），折叠按实际标题行高度
   *    （约 28px）——折叠的面板不该再按 260/220 占位，否则“折叠了却仍算它
   *    占着高度”，目标段永远拉不高；
   *  - 最后一段（grow）：它靠 flex 吃剩余空间，没有“当前高度”可读。折叠时
   *    只给它留标题行，展开时留 {@link STACK_GROW_MIN_HEIGHT} 保底，避免
   *    结果段被压没；
   *  - 分隔条：只有非最后段挂分隔条，按实际数量 × 5。
   *
   * 不再用固定绝对上限提前夹住：其它段都折叠时，目标段应能拉到整条右栏的
   * 可用高度。绝对区间只在量不到 `available`（测试替身 / 首帧尚未布局）时
   * 兜底，且不会凭空扣 grow 保底。
   *
   * 窗口矮到上限低于绝对下限 80 时仍返回 80：固定段先保住，整体溢出交给
   * stack body 纵向滚动——不能因为窗口矮就把某段压成 0。
   */
  const clampSectionHeightForSlot = (
    slot: SlotState,
    section: StackSection,
    desired: number,
    available: number | null,
  ): number => {
    const absolute = clampStackSectionHeight(desired)
    if (available === null) return absolute
    const lastIndex = slot.sections.length - 1
    let otherHeight = 0
    let splitterCount = 0
    slot.sections.forEach((candidate, index) => {
      if (index === lastIndex) return
      splitterCount += 1
      if (candidate !== section) otherHeight += sectionActualHeight(candidate)
    })
    const grow = slot.sections[lastIndex]
    const growReserve =
      grow === undefined || grow === section
        ? 0
        : isSectionCollapsed(grow.key)
          ? collapsedSectionHeight(grow)
          : STACK_GROW_MIN_HEIGHT
    const rawMax = available - otherHeight - splitterCount * STACK_SPLITTER_SIZE - growReserve
    const max = Math.max(STACK_SECTION_SIZE_LIMITS.min, Math.round(rawMax))
    return Math.min(absolute, max)
  }

  /** 按布局状态刷新所有堆叠槽位的段高（订阅布局变更后调用）。 */
  const syncStackSectionHeights = (): void => {
    for (const slot of Object.values(slots)) {
      if (slot.layout !== 'stack') continue
      slot.sections.forEach((section, index) => {
        applySectionHeight(section, index === slot.sections.length - 1)
      })
    }
  }

  /** 组内多个面板时给一个下拉：显示第一个，其余从这里切。 */
  const syncSelector = (slot: SlotState, section: StackSection): void => {
    if (section.panels.length <= 1) {
      section.selector = null
      section.selectorWrap.textContent = ''
      section.selectorWrap.style.display = 'none'
      return
    }
    const selector = h('select', 'bio-stack-section-select')
    selector.title = t('bio-ui.shell.16')
    // 下拉在标题行里：点它只切面板，不该连带把分区折叠起来
    selector.addEventListener('click', (event) => {
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
    })
    selector.addEventListener('change', () => {
      mountSection(slot, section, selector.value)
    })
    for (const panel of section.panels) {
      const option = h('option', '', panel.title)
      option.value = panel.id
      option.selected = panel.id === section.activeId
      selector.append(option)
    }
    selector.value = section.activeId
    section.selectorWrap.textContent = ''
    section.selectorWrap.style.display = ''
    section.selectorWrap.append(selector)
    section.selector = selector
  }

  /** 把分区的当前面板挂到分区 body（会先卸掉上一个）。 */
  const mountSection = (slot: SlotState, section: StackSection, panelId: string): void => {
    const panel =
      section.panels.find((candidate) => candidate.id === panelId) ?? section.panels[0]
    if (panel === undefined) return
    if (section.unmount !== null || activeMounts.has(section.activeId)) {
      unmountFrom(section.activeId, section.unmount)
      section.unmount = null
    }
    section.activeId = panel.id
    section.body.textContent = ''
    if (section.selector !== null) section.selector.value = panel.id
    section.unmount = mountInto(section.body, panel)
  }

  const releaseSection = (section: StackSection): void => {
    if (section.unmount === null && !activeMounts.has(section.activeId)) return
    unmountFrom(section.activeId, section.unmount)
    section.unmount = null
  }

  /** 由排序后的面板列表算出分区计划：组是段，未分组面板各自成段。 */
  const buildSectionSpecs = (slot: SlotState): SectionSpec[] => {
    const specs: SectionSpec[] = []
    const byKey = new Map<string, SectionSpec>()
    for (const panel of slot.panels) {
      const key = panel.group ?? panel.id
      const existing = byKey.get(key)
      if (existing !== undefined) {
        existing.panels.push(panel)
        continue
      }
      const spec: SectionSpec = {
        key,
        group: panel.group ?? null,
        title:
          panel.group === undefined
            ? panel.title
            : groupTitleOf(panel.group, panel.title),
        panels: [panel],
      }
      byKey.set(key, spec)
      specs.push(spec)
    }
    return specs
  }

  const createSection = (slot: SlotState, spec: SectionSpec): StackSection => {
    const first = spec.panels[0]
    if (first === undefined) {
      // buildSectionSpecs 不会产出空分区；走到这里说明调用顺序被改坏了，早报
      throw new Error(t('bio-ui.shell.17', { p0: String(spec.key) }))
    }

    const root = h('section', 'bio-stack-section')
    root.dataset['section'] = spec.key
    if (spec.group !== null) root.dataset['group'] = spec.group

    const head = h('div', 'bio-stack-section-head')
    head.setAttribute('role', 'button')
    head.setAttribute('tabindex', '0')
    const title = h('span', 'bio-stack-section-title', spec.title)
    const side = h('span', 'bio-stack-section-side')
    const selectorWrap = h('span', 'bio-stack-section-selector')
    selectorWrap.style.display = 'none'
    const meta = h('span', 'bio-stack-section-meta')
    const arrow = h('span', 'bio-stack-section-arrow', '▾')
    side.append(selectorWrap, meta, arrow)
    head.append(title, side)

    const body = h('div', 'bio-stack-section-body')
    root.append(head, body)

    // 分隔条是段的**兄弟节点**（不是段的子节点）：段有固定高度，分隔条若在
    // 段内会被算进高度、吃掉 body 的滚动区。渲染时只有非最后一段才挂它。
    const splitter = h('div', 'bio-stack-splitter')
    splitter.dataset['section'] = spec.key
    splitter.title = t('panel.resizeSection')
    splitter.setAttribute('role', 'separator')
    splitter.setAttribute('aria-orientation', 'horizontal')
    splitter.setAttribute('tabindex', '0')
    splitter.setAttribute('aria-valuemin', String(STACK_SECTION_SIZE_LIMITS.min))
    splitter.setAttribute('aria-valuemax', String(STACK_SECTION_SIZE_LIMITS.max))
    splitter.setAttribute('aria-valuenow', String(defaultStackSectionHeight(spec.key)))

    const section: StackSection = {
      key: spec.key,
      group: spec.group,
      root,
      splitter,
      head,
      title,
      meta,
      arrow,
      selectorWrap,
      body,
      selector: null,
      panels: spec.panels,
      activeId: first.id,
      unmount: null,
    }

    const toggle = (): void => {
      setSectionCollapsedState(section, !isSectionCollapsed(section.key))
    }
    head.addEventListener('click', (event) => {
      // 点组内下拉时不要折叠分区（下拉自己处理 change）
      if (section.selector !== null && event.target === section.selector) return
      toggle()
    })
    head.addEventListener('keydown', (event) => {
      const keyboard = event as KeyboardEvent
      // 下拉里的回车/空格是选值，不是折叠
      if (section.selector !== null && keyboard.target === section.selector) return
      if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return
      if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
      toggle()
    })

    // ── 分隔条：拖动 / 键盘 / 双击恢复默认 ────────────────────
    //
    // 拖动过程中**只写 CSS 变量**，不碰 layout（不持久化、不通知订阅），
    // 避免每个 pointermove 都写一次 localStorage 并触发整屏布局订阅；
    // pointerup 才提交一次——这是“实时反馈”与“不重排风暴”的折中。
    let dragHeight: number | null = null
    splitter.addEventListener('pointerdown', (event) => {
      const pointer = event as PointerEvent
      if (typeof pointer.clientY !== 'number') return
      if (typeof pointer.preventDefault === 'function') pointer.preventDefault()
      const startY = pointer.clientY
      const startHeight = sectionHeightOf(section)
      // 可用高度只在按下时量一次：拖拽期间窗口不会变；每帧读 clientHeight
      // 会强制同步布局，正是需求里要避免的“重排风暴”。
      const available = stackAvailableHeight(slot)

      const onMove = (moveEvent: Event): void => {
        const move = moveEvent as PointerEvent
        if (typeof move.clientY !== 'number') return
        const next = clampSectionHeightForSlot(
          slot,
          section,
          startHeight + (move.clientY - startY),
          available,
        )
        dragHeight = next
        paintSectionHeight(section, next)
      }
      const onUp = (): void => {
        doc.removeEventListener('pointermove', onMove)
        doc.removeEventListener('pointerup', onUp)
        doc.removeEventListener('pointercancel', onUp)
        if (dragHeight !== null) {
          layout.setSectionHeight(section.key, dragHeight)
          dragHeight = null
        }
      }
      doc.addEventListener('pointermove', onMove)
      doc.addEventListener('pointerup', onUp)
      doc.addEventListener('pointercancel', onUp)
    })

    splitter.addEventListener('keydown', (event) => {
      const keyboard = event as KeyboardEvent
      if (
        keyboard.key !== 'ArrowUp' &&
        keyboard.key !== 'ArrowDown' &&
        keyboard.key !== 'Home'
      ) {
        return
      }
      if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
      const current = sectionHeightOf(section)
      const desired =
        keyboard.key === 'Home'
          ? defaultStackSectionHeight(section.key)
          : current + (keyboard.key === 'ArrowUp' ? -STACK_SPLITTER_STEP : STACK_SPLITTER_STEP)
      const next = clampSectionHeightForSlot(slot, section, desired, stackAvailableHeight(slot))
      paintSectionHeight(section, next)
      layout.setSectionHeight(section.key, next)
    })

    splitter.addEventListener('dblclick', () => {
      const next = clampSectionHeightForSlot(
        slot,
        section,
        defaultStackSectionHeight(section.key),
        stackAvailableHeight(slot),
      )
      paintSectionHeight(section, next)
      layout.setSectionHeight(section.key, next)
    })

    syncSelector(slot, section)
    applySectionCollapsed(section, isSectionCollapsed(section.key))
    mountSection(slot, section, first.id)
    return section
  }

  /** 已有分区的增量更新：不重挂没变的面板，只补新面板/换掉消失的面板。 */
  const reconcileSection = (
    slot: SlotState,
    section: StackSection,
    spec: SectionSpec,
  ): void => {
    section.panels = spec.panels
    section.title.textContent = spec.title
    if (!spec.panels.some((panel) => panel.id === section.activeId)) {
      const first = spec.panels[0]
      if (first !== undefined) mountSection(slot, section, first.id)
    }
    syncSelector(slot, section)
    applySectionCollapsed(section, isSectionCollapsed(section.key))
  }

  /**
   * 渲染堆叠槽位。
   *
   * 关键：**保留分区根节点**，只按新顺序重排、增删分区。面板挂载在分区 body 里，
   * 注册/注销别的面板时不会被重挂——否则每加一个右栏面板，已有的属性面板都要
   * 重绘一次，输入焦点全丢。
   */
  const renderStack = (slot: SlotState): void => {
    const specs = buildSectionSpecs(slot)
    const existing = new Map(slot.sections.map((section) => [section.key, section]))
    const next: StackSection[] = []
    for (const spec of specs) {
      const current = existing.get(spec.key)
      if (current === undefined) {
        next.push(createSection(slot, spec))
        continue
      }
      existing.delete(spec.key)
      reconcileSection(slot, current, spec)
      next.push(current)
    }
    for (const stale of existing.values()) {
      releaseSection(stale)
      stale.splitter.remove()
      stale.root.remove()
    }
    slot.sections = next

    // 清空再按顺序 append：分区根节点（连同里面已挂载的面板 DOM）都是复用对象
    slot.body.textContent = ''
    next.forEach((section, index) => {
      const grow = index === next.length - 1
      slot.body.append(section.root)
      // 最后一段吃掉剩余高度（右栏设计稿里是“结果”段），不挂分隔条；
      // 其余段高度由显式状态决定（默认 260/220，用户可拖）。
      section.root.classList.toggle('is-grow', grow)
      applySectionHeight(section, grow)
      if (grow) section.splitter.remove()
      else slot.body.append(section.splitter)
    })

    // 闪高亮复用 tabButtons：stack 模式下闪的是分区标题，不是标签
    slot.tabButtons.clear()
    for (const section of next) {
      for (const panel of section.panels) slot.tabButtons.set(panel.id, section.head)
    }
  }

  /** `openPanel` 的 stack 版本：切到组内目标面板，并展开它所在的分区。 */
  const activateInStack = (slot: SlotState, panelId: string): void => {
    const section = slot.sections.find((candidate) =>
      candidate.panels.some((panel) => panel.id === panelId),
    )
    if (section === undefined) return
    if (section.activeId !== panelId) mountSection(slot, section, panelId)
    expandSection(section)
  }

  // ── 标签 / 活动栏 ───────────────────────────────────────────
  const renderSlot = (slot: SlotState): void => {
    // stack：组是"段"，全部可见；槽位头（标签栏）让位给各段自己的可折叠标题
    if (slot.layout === 'stack') {
      renderStack(slot)
      // 左栏的 header 是平台标题区（工作区/设置），不能藏；活动栏由 applyVisibility 收起
      if (slot.id !== 'left') slot.header.style.display = 'none'
      return
    }
    if (slot.id === 'left') {
      renderLeftActivity()
      return
    }
    // ai 槽只有 38px：外壳不画标签栏，输入框/上下文 chip 由 AI 面板自己渲染
    if (slot.id === 'ai') {
      slot.header.style.display = 'none'
      return
    }
    // 顶部是平台功能区专用单面板槽位：不画槽位头/标签栏，body 直接挂
    // `platform.ribbon`。也不在这里重排 body——功能区是已挂载的活实例，
    // 语言切换只需 `ribbon.refresh()`，重画外壳标签反而会碰掉它的 DOM。
    if (slot.id === 'top') {
      slot.header.style.display = 'none'
      slot.tabs.textContent = ''
      slot.tabButtons.clear()
      return
    }
    // 底栏外壳标题行不挂进 DOM（面板自带四标签），所以也不为它建不可见的
    // 标签按钮；槽位仍可折叠（F10 / 状态栏开关），面板的 flash() 退化为无操作。
    if (slot.id === 'bottom') {
      slot.tabs.textContent = ''
      slot.tabButtons.clear()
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
      const button = h('button', 'bio-tab bio-left-tab')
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
      const button = h('button', 'bio-status-toggle')
      const icon = h('span', `bio-status-toggle-icon is-${slotId}`)
      icon.setAttribute('aria-hidden', 'true')
      button.append(icon)
      button.dataset['role'] = `status-toggle-${slotId}`
      button.type = 'button'
      button.setAttribute('aria-label', slotLabel(slotId))
      button.title = t('panel.toggleTitle', { label: slotLabel(slotId) })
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
        throw new Error(t('bio-ui.shell.18', { p0: String(panel.id) }))
      }
      if (seen.has(name)) {
        throw new Error(t('bio-ui.shell.19', { p0: String(panel.id), p1: String(name) }))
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

  /**
   * 内部登记平台面板（**不经过** `registerPanel` 的 `top` 拒绝）。
   *
   * 只有平台自己用它：目前仅 `platform.ribbon` 一项。它和插件面板走同一套
   * 槽位/挂载/区域时序，因此 `openPanel('platform.ribbon')`、工作区切换重挂
   * 等行为天然一致；区别只在"谁能登记"。
   */
  const registerPlatformPanel = (panel: PanelDescriptor): void => {
    panels.set(panel.id, panel)
    const slot = slots[panel.slot]
    slot.panels.push(panel)
    sortSlotPanels(slot)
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
        console.error(t('bio-ui.shell.28'), error)
      }
    }
    settingsUnmounts = []
  }

  const groupIndexOf = (section: SettingsSection): number => {
    const index = SETTINGS_GROUPS.findIndex(
      (group) => group.id === (section.group ?? 'plugins'),
    )
    return index < 0 ? SETTINGS_GROUPS.length : index
  }

  /** 分组顺序 + 组内 order/标题：默认选中项也就是第一组的第一个。 */
  const orderedSections = (): SettingsSection[] =>
    [...settingsSections.values()].sort(
      (a, b) =>
        groupIndexOf(a) - groupIndexOf(b) ||
        (a.order ?? 100) - (b.order ?? 100) ||
        a.title.localeCompare(b.title),
    )

  /** 只渲染当前选中的分区。 */
  const renderSettingsContent = (): void => {
    unmountActiveSection()
    settingsBody.textContent = ''
    // 切分区时回到顶部：上一个分区的滚动位置对下一个分区没有意义。
    settingsBody.scrollTop = 0
    const ordered = orderedSections()
    if (ordered.length === 0) {
      settingsBody.append(h('p', 'bio-muted', t('settings.empty')))
      return
    }
    const section =
      ordered.find((candidate) => candidate.id === activeSectionId) ?? ordered[0]!
    activeSectionId = section.id
    for (const [id, item] of settingsNavItems) {
      const active = id === section.id
      item.classList.toggle('is-active', active)
      item.setAttribute('aria-current', active ? 'page' : 'false')
    }

    const wrapper = h('section', 'bio-settings-section')
    const head = h('header', 'bio-settings-section-head')
    head.append(h('h3', '', section.title))
    if (section.description !== undefined) {
      head.append(h('p', 'bio-settings-section-desc', section.description))
    }
    const content = h('div', 'bio-settings-content')
    wrapper.append(head, content)
    settingsBody.append(wrapper)

    try {
      settingsUnmounts.push(section.render(content, SETTINGS_CONTEXT) ?? (() => {}))
    } catch (error) {
      content.textContent = t('bio-ui.shell.21', { p0: String(String(error)) })
    }
  }

  /** 重建导航（按语义分组）+ 内容。 */
  const renderSettings = (): void => {
    unmountActiveSection()
    settingsNav.textContent = ''
    settingsNavItems.clear()
    const ordered = orderedSections()
    if (ordered.length === 0) {
      settingsBody.textContent = ''
      settingsBody.append(h('p', 'bio-muted', t('settings.empty')))
      return
    }
    if (!ordered.some((section) => section.id === activeSectionId)) {
      activeSectionId = ordered[0]!.id
    }
    for (const group of SETTINGS_GROUPS) {
      const groupSections = ordered.filter(
        (section) => (section.group ?? 'plugins') === group.id,
      )
      if (groupSections.length === 0) continue
      const groupEl = h('div', 'bio-settings-nav-group')
      groupEl.append(h('div', 'bio-settings-nav-title', group.title()))
      for (const section of groupSections) {
        const item = h('button', 'bio-settings-nav-item')
        item.type = 'button'
        item.dataset['section'] = section.id
        item.append(
          h('span', 'bio-settings-nav-icon', section.icon ?? group.icon),
          h('span', 'bio-settings-nav-label', section.title),
        )
        const active = section.id === activeSectionId
        if (active) item.classList.add('is-active')
        item.setAttribute('aria-current', active ? 'page' : 'false')
        item.addEventListener('click', () => {
          activeSectionId = section.id
          renderSettingsContent()
        })
        settingsNavItems.set(section.id, item)
        groupEl.append(item)
      }
      settingsNav.append(groupEl)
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
    // 测试替身没有 focus()；浏览器里把焦点放到关闭按钮，键盘用户 Tab 从这里
    // 进入抽屉，而不是从页面底层开始乱跳。
    const closeButton = settingsClose as unknown as { focus?: () => void }
    closeButton.focus?.()
  }

  const closeSettings = (): void => {
    if (!settingsOpen) return
    settingsOpen = false
    settingsDrawer.classList.remove('is-open')
  }

  // ── 快捷键：只保留 dock/功能区自己的组合键；栏位折叠不绑键盘（P302） ──
  /** 焦点在输入控件/可编辑区时，普通字符属于文本输入，不能抢。 */


  const onKeyDown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.defaultPrevented) return
    const meta = keyboard.ctrlKey === true || keyboard.metaKey === true

    // ── 底部 dock 快捷键（P235）─────────────────────────────
    //
    // Ctrl+1 命令 / Ctrl+2 AI / Ctrl+~ 聚焦。Ctrl 组合不会和输入框里的正文
    // 冲突，所以不跳过可编辑目标；被栏位/对话框里输入框的普通字符仍然不抢。
    if (dock.hasTabs() && meta && keyboard.altKey !== true) {
      if (keyboard.key === '1' || keyboard.key === '2') {
        if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
        // Ctrl+1 命令 / Ctrl+2 AI 保持固定语义，不随标签顺序/持久化状态漂移。
        const targetKey = keyboard.key === '1' ? 'command' : 'ai'
        const target = dock.tabs().find((tab) => tab.key === targetKey)
        if (target !== undefined) dock.activate(target.id)
        else dock.activateNumber(keyboard.key === '1' ? 1 : 2)
        dockStatusHandle?.update()
        return
      }
      if (keyboard.key === '~' || keyboard.key === '`') {
        if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
        dock.focusActive()
        dockStatusHandle?.update()
        return
      }
    }

    if (keyboard.key === 'Escape') {
      if (hasVisibleTooltip() || hasOpenPopover(doc)) return
      if (settingsOpen) closeSettings()
      return
    }

    // P302：栏位折叠/展开**不绑键盘快捷键**（用户要求，避免与插件/输入法
    // 冲突）；折叠只走右栏按钮与状态栏按钮。`[`/`]` 恢复为普通文本字符，
    // 不再被外壳拦截。
    // 视口/空白处敲普通字符：自动切到命令标签并聚焦（输入框/对话框不抢）。
    if (
      dock.hasTabs() &&
      shouldDockTyping(keyboard, doc) &&
      dock.handleTyping(keyboard.key)
    ) {
      if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
      dockStatusHandle?.update()
    }
  }
  doc.addEventListener('keydown', onKeyDown)

  /**
   * 平台统一右键纪律：浏览器原生菜单默认关闭，避免和视口/画布的右键拖拽
   * 抢手势。需要原生菜单的个别控件显式标 `data-native-context-menu`。
   * 自定义菜单监听 contextmenu 即可，`preventDefault()` 不会阻止它。
   */
  const onContextMenu = (event: MouseEvent): void => {
    const target = event.target
    if (target instanceof Element && target.closest('[data-native-context-menu]') !== null) {
      return
    }
    event.preventDefault()
  }
  doc.addEventListener('contextmenu', onContextMenu)
  const unsubscribeLayout = layout.subscribe(applyLayout)

  // ── 对外接口 ────────────────────────────────────────────────
  const shell: Shell = {
    get activeWorkspace() {
      return activeWorkspace
    },

    get ribbon() {
      return ribbon
    },

    get theme() {
      return theme
    },

    setWorkspaces(next) {
      workspaces = [...next]
      const previousId = activeWorkspace?.id ?? null
      if (!activeWorkspace || !workspaces.some((w) => w.id === activeWorkspace!.id)) {
        activeWorkspace = workspaces[0] ?? null
      }
      renderWorkspaces()
      if (activeWorkspace) {
        for (const slot of Object.values(slots)) remountActive(slot)
      }
      // 列表更新主动换掉了活动工作区（首次加载 / 当前项目被移除）时，
      // 补发一次通知。同 tick 内若随后 selectWorkspace 了其它目标，微任务
      // 会被 lastNotifiedWorkspaceId 去重。
      if ((activeWorkspace?.id ?? null) !== previousId) scheduleWorkspaceNotify()
    },

    selectWorkspace,

    /**
     * 把工作区（项目）选择器挂到 `container`，返回归还函数。
     *
     * 同一个 `<select>` 在任意时刻只属于一个容器：右栏「工作区」面板 mount
     * 时调用它，卸载时调用返回的函数。外壳仍负责选项、当前值与 change 语义。
     */
    mountWorkspaceSelect(container) {
      if (container === null || typeof container !== 'object') {
        throw new Error(t('bio-ui.shell.36'))
      }
      container.append(workspaceSelect)
      return () => {
        workspaceSelect.remove()
      }
    },

    onWorkspaceChange(handler) {
      workspaceHandlers.add(handler)
      return () => workspaceHandlers.delete(handler)
    },

    registerPanel(panel) {
      if (!SLOT_IDS.includes(panel.slot)) {
        throw new Error(
          t('bio-ui.shell.22', { p0: String(panel.id), p1: String(String(panel.slot)) }) +
            t('bio-ui.shell.23', { p0: String(SLOT_IDS.join(' / ')) }),
        )
      }
      // 顶部槽位只留给平台功能区（`platform.ribbon`，外壳创建时内部登记）。
      // 功能区是全局命名的平台部件：必须始终可见，不能因为插件注册/切换面板
      // 被顶掉——所以这里明确拒绝，而不是"允许注册但抢不到显示"。
      if (panel.slot === 'top') {
        throw new Error(t('bio-ui.shell.29', { p0: String(panel.id) }))
      }
      const id = normalizeNamespacedId(panel.id, { kind: t('bio-ui.shell.24') })
      const normalized: PanelDescriptor = id === panel.id ? panel : { ...panel, id }
      if (panels.has(id)) {
        throw new Error(t('bio-ui.shell.25', { p0: String(id) }))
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

    registerRibbonCommand(command: RibbonCommand) {
      return ribbon.registerCommand(command)
    },

    registerRibbonTab(tab: RibbonTabSpec) {
      return ribbon.registerTab(tab)
    },

    registerRegionContribution(contribution: RegionContribution) {
      return regions.register(contribution)
    },

    registerSettingsSection(section) {
      if (settingsSections.has(section.id)) {
        throw new Error(t('bio-ui.shell.26', { p0: String(section.id) }))
      }
      settingsSections.set(section.id, section)
      if (settingsOpen) renderSettings()
      return () => {
        settingsSections.delete(section.id)
        if (settingsOpen) renderSettings()
      }
    },

    registerStatusItem(item) {
      return addStatusItem(item)
    },

    registerDockTab(tab) {
      attachDock()
      const dispose = dock.registerTab(tab)
      // 第一个标签注册/最后一个标签注销时，AI 条与状态项要跟着显隐。
      ensureDockStatusItem()
      applyVisibility()
      dockStatusHandle?.update()
      return () => {
        dispose()
        if (!dock.hasTabs()) {
          dock.element.remove()
          dock.splitter.remove()
        }
        applyVisibility()
        dockStatusHandle?.update()
      }
    },

    openDockTab(tabId) {
      if (dock.activate(tabId, { focus: true })) {
        dock.setCollapsed(false)
        dockStatusHandle?.update()
      }
    },

    openPanel(panelId) {
      // dock 标签优先：AI 面板不再占 `ai` 槽位，`openPanel('bio-plugin-ai.assistant')`
      // 这类既有入口（tab 查询参数/别名）必须切到 dock 的 AI 标签而不是报错。
      if (dock.hasTab(panelId)) {
        shell.openDockTab(panelId)
        return
      }
      const panel = findPanel(panelId)
      if (panel === undefined) throw new Error(t('bio-ui.shell.27', { p0: String(panelId) }))
      revealSlot(panel.slot)
      const slot = slots[panel.slot]
      if (slot.layout === 'stack') activateInStack(slot, panel.id)
      else activate(slot, panel.id)
      applyVisibility()
    },

    setSlotVisible(slotId, visible) {
      // 平台功能区恒常驻：它不参与折叠（没有折叠按钮/快捷键），也不接受
      // 临时隐藏——否则命令入口会凭空消失，用户无处可点。
      if (slotId === 'top') return
      if (slotId === 'left' || slotId === 'right' || slotId === 'bottom') {
        if (slotId === 'left') narrowLeftCollapsed = false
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
      statusIsPlaceholder = false
      statusText.textContent = text
    },

    notify,

    destroy() {
      // 对话框注册表是模块级的：外壳销毁时一并关掉，避免留下挂在已拆根节点上的窗口
      closeAllDialogs()
      disposeDialogHost()
      doc.removeEventListener('keydown', onKeyDown)
      // 功能区自己解绑 Ctrl+F1/选项卡键盘监听并移除注入的样式
      ribbon.destroy()
      dock.dispose()
      unsubscribeLayout()
      unsubscribeLocale()
      unsubscribeTheme()
      // 摘掉 matchMedia 监听：外壳销毁后系统主题变化不应再回调已拆除的 DOM。
      theme.dispose()
      for (const slot of Object.values(slots)) {
        if (slot.layout === 'stack') {
          for (const section of slot.sections) releaseSection(section)
          slot.sections = []
        } else {
          releaseActive(slot)
        }
      }
      for (const unmount of settingsUnmounts) {
        try {
          unmount()
        } catch (error) {
          console.error(t('bio-ui.shell.28'), error)
        }
      }
      settingsUnmounts = []
      // 状态项按钮挂在即将清空的根节点上：清掉注册表，注销句柄之后调用
      // 不会把一个已不存在的按钮当成"还在"。
      statusItemEntries.clear()
      // 提示宿主的计时器挂在模块级定时器上：先销毁，避免外壳拆掉后回调
      // 再碰已移除的节点（root.textContent = '' 不会清掉定时器）。
      doc.removeEventListener('contextmenu', onContextMenu)
      toastHost.destroy()
      root.textContent = ''
      disposeListboxSelects()
      disposeStyles?.()
      disposeDockStyles?.()
    },
  }

  // ── 初始渲染 ────────────────────────────────────────────────
  //
  // 平台功能区面板先于任何插件登记：外壳创建时 `top` 槽位就有唯一面板，
  // 功能区不会因为"插件还没注册"而闪一下空条。它是内部登记（`top` 对插件
  // 关闭），但和插件面板共用挂载/区域/可见性时序。
  registerPlatformPanel({
    id: 'platform.ribbon',
    title: t('panel.ribbon'),
    slot: 'top',
    order: 0,
    mount(container) {
      container.append(ribbon.root)
      return () => {
        ribbon.root.remove()
      }
    },
  })
  renderStatusToggles()
  renderWorkspaces()
  if (workspaces.length > 0) {
    activeWorkspace = workspaces[0]!
    workspaceSelect.value = activeWorkspace.id
  }
  for (const slot of Object.values(slots)) renderSlot(slot)
  applyLayout()
  lastNotifiedWorkspaceId = activeWorkspace?.id ?? null

  return shell
}
