/**
 * 「视图」选项卡的 **10 条真命令** 与「结果」选项卡的 **10 条真命令（9 视图 + 结果表）+ 1 个占位**。
 *
 * | 页 | 命令 | 行为 |
 * |---|---|---|
 * | 视图 | `struct.view.*` ×10 | 显示模式 / 4 个图层开关 / 3 个相机预设 / 缩放 / 工作平面 |
 * | 结果 | `struct.result.none|deformation|moment-my|moment-mz|shear-y|shear-z|axial|torsion|stress` | `store.setResultView(...)`，标题 `✓ 弯矩 M_z`；`none` = 只看原始模型 |
 * | 结果 | `struct.result.table` | 请求底栏切到「结果表」；宿主没入口就明确提示 |
 * | 结果 | `struct.result.report` | **占位**（`planned: '后续阶段'`） |
 *
 * ## 为什么单独一个模块
 *
 * 命令注册写在 `index.js` 的 `apply(api)` 里，但 `index.js` import 了
 * `viewport.js`——后者依赖 three.js 与 `/vendor/jsm/**`，Node 测试根本
 * import 不了。所以把"哪条命令、调哪个函数、显示什么标题"抽成**纯数据 + 注入
 * 回调**，`index.js` 只负责把 `api.registerRibbonCommand` 和真实的 store /
 * 视口注册表接进来，测试则用替身把 run 的行为钉住。
 *
 * ## 状态怎么显示
 *
 * 勾选态**不能用 `enabled`** 表达——`enabled: false` 在 bio-ui 里是"禁用"，
 * 按钮会灰掉、tooltip 变成"当前不可用"，用户会以为功能坏了。这里的做法是：
 *
 *  - `display-mode`：标题直接写当前状态 `显示模式：点线` / `显示模式：实体`；
 *  - 4 个图层开关：勾选时标题加 `✓ ` 前缀，例如 `✓ 显示荷载`；
 *  - 结果视图：当前视图标题加 `✓ ` 前缀，例如 `✓ 弯矩 M_z`（无结果也允许切换）；
 *  - `work-plane`：标题直接写当前平面 `工作平面：世界 XY（Z = 3.000）`
 *    （画布上方的工具条/下拉已删除，Ribbon 是唯一的状态出口）。
 *
 * 标题用**函数**时 `refresh()` 直接重新求值；用字符串时是注册时快照。注册器
 * 统一按"解析后的标题文本"比较，只有真的变了才注销重注册。
 *
 * ## 快捷键
 *
 * 只填 `shortcut` 供 bio-ui 放进 tooltip——真正的按键绑定在视口里（`M/W/F/1/2/3`），
 * 功能区不抢键盘。这是用户裁决："快捷键只作加速器、只进 tooltip"。
 * 求解的 F5 是例外：它是**全局命令**，绑定在宿主 `app.js`（见 workbench 的
 * `shortcuts.js`），不归视口。
 *
 * ## 和骨架占位的关系
 *
 * 视图页 10 条 id 曾与 `examples/bio-demo-web/public/ribbon-skeleton.js` 的占位
 * **故意同 id**；主分支已删掉那批占位（commit `9c7dd39`）。结果页的
 * `struct.result.moment` / `struct.result.shear` 也随本次拆分一并改为新的 8 条
 * 视图命令（2026-11-25 又补了「原始模型」`none`），**不保留旧 id**。
 *
 * `createRibbonCommandRegistrar` 仍用 try/catch 兜住重复注册：本分支不能改
 * `examples/**`，合并时若其它分支还留着同 id 占位，会以一条告警点名要删的
 * 文件（见该函数的注释），而不是让整个注册流程抛错。
 */
import { DISPLAY_MODE_LABELS } from './display.js'
import { t } from './i18n.js'
import { RESULT_FORCE_VIEWS } from './loads.js'

/** 视图命令都挂在 `view` 选项卡。 */
export const VIEW_TAB = 'view'

/** 提示条回 idle 的延迟（ms）：命令结果只作短暂回声，不长期占着画布顶部。 */
export const VIEW_COMMAND_FEEDBACK_MS = 1500

/** 24×24 Inline SVG（与骨架同一套画法，`currentColor` 跟随按钮态）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

/**
 * 视图页图标。
 *
 * 与 `ribbon-skeleton.js` 的 10 个占位图标同形：占位删掉后按钮外观不跳变。
 * 这是**唯一**从骨架复制的部分（清单本身不 import examples，测试因此不依赖
 * 演示工程）。
 */
const ICONS = {
  display: svg('<path d="M12 5l8 7-8 7-8-7zM4 12h16"/>'),
  loads: svg('<path d="M4 18h16M6 4h12M9 6l3 3 3-3"/>'),
  labels: svg('<path d="M4 6h10l6 6-6 6H4z"/><circle cx="8" cy="12" r="1"/>'),
  supports: svg('<path d="M12 4v8M5 20l7-8 7 8M4 20h16"/>'),
  grid: svg('<path d="M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16"/>'),
  perspective: svg('<path d="M4 20h16L15 4H9zM8 20l2-16M16 20l-2-16"/>'),
  elevation: svg('<path d="M4 20V6h16v14M4 12h16"/>'),
  plan: svg('<path d="M4 4h16v16H4zM9 9h6v6H9z"/>'),
  zoom: svg('<circle cx="10" cy="10" r="5"/><path d="M14 14l6 6M8 10h4M10 8v4"/>'),
  plane: svg('<path d="M3 9l9-5 9 5-9 5zM3 9v6l9 5 9-5V9"/>'),
  // 「结果」页图标：沿用骨架占位的同形画法，删占位后按钮外观不跳变。
  deformation: svg('<path d="M3 17c4-10 14-10 18 0"/>'),
  // 弯矩/剪力各有两个分量按钮，但图标按"图的样子"取一份即可。
  bending: svg('<path d="M3 12c2-7 5-7 7 0s5 7 7 0 4 0 4 0"/>'),
  shearDiagram: svg('<path d="M4 8h16M4 16h16M12 8v8M9 11l3 3 3-3"/>'),
  torsion: svg('<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>'),
  axial: svg('<path d="M12 4v16M7 9l5-5 5 5M7 15l5 5 5-5"/>'),
  stress: svg(
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="1.6"/>' +
      '<circle cx="12" cy="12" r="1.6"/><circle cx="16" cy="18" r="1.6"/>',
  ),
  table: svg('<path d="M4 5h16v14H4zM4 10h16M4 15h16M10 5v14"/>'),
  report: svg('<path d="M6 3h9l3 3v15H6zM9 12h6M9 16h6M9 8h3"/>'),
}

/** 显示模式的界面名（与设置分区、视口菜单共用一份文案）。 */
export function displayModeLabel(mode) {
  // 未知值按 wire 处理（与 display.js 的 isDisplayMode 同一约定）。
  return t(mode === 'solid' ? 'struct.display.solid' : 'struct.display.wire')
}

/** 显示模式的按钮标题：直接写"当前是什么"，而不是"点了会怎样"。 */
export function displayModeTitle(mode) {
  // 词条是 `显示模式：{mode}`：英文下变成 `Display: Wireframe`，模式名本身
  // 也走 catalog，不会留下半句中文。
  return t('struct.display.title', { mode: displayModeLabel(mode) })
}

/** 勾选态标题：`✓ ` 前缀表示当前已开启（不是禁用）。 */
export function checkedTitle(label, checked) {
  return checked ? `✓ ${label}` : label
}

/**
 * 工作平面的按钮标题：**直接写当前平面**，例 `工作平面：世界 XY（Z = 3.000）`。
 *
 * 平面名由视口给（它掌握会话态与 mm→m 换算），这里只负责加前缀/挡坏值。
 * 视口还没挂载时用 `—`，不冒充一个假平面。
 *
 * @param {unknown} label 视口 `workplaneLabel()` 的返回值
 * @returns {string}
 */
export function workplaneTitle(label) {
  const text = typeof label === 'string' ? label.trim() : ''
  return t('struct.view.workplane', { label: text === '' ? '—' : text })
}

/**
 * 生成 10 条视图命令。
 *
 * @param {{
 *   store: object,
 *   viewport: {
 *     preset: (n: number) => boolean,
 *     fit: () => boolean,
 *     cycleWorkplane: () => string|null,
 *     workplaneLabel: () => string|null,
 *   },
 *   report?: (message: string) => void,
 * }} options
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组（顺序即注册顺序）
 */
export function createViewCommands({ store, viewport, report = () => {} } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createViewCommands 需要结构数据层 store')
  }
  if (viewport === null || typeof viewport !== 'object') {
    throw new Error('createViewCommands 需要视口命令（viewportCommands）')
  }

  /** 执行一条命令并把结果写进提示条；同时把文案返回给测试/宿主。 */
  const say = (message) => {
    report(message)
    return message
  }

  const displayMode = {
    id: 'struct.view.display-mode',
    // 函数标题：切语言后 `ribbon.refresh()` 会重新求值。
    title: () => displayModeTitle(store.displayMode),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    order: 10,
    size: 'small',
    icon: ICONS.display,
    shortcut: 'M',
    run() {
      store.toggleDisplayMode()
      return say(`已切换到${displayModeLabel(store.displayMode)}显示`)
    },
  }

  /**
   * 图层开关的公共壳子。
   *
   * 每次 `run` 都从 store 现读当前值再取反（不缓存注册时的快照），否则连点
   * 两次会得到同一个值——那正是"勾选态靠缓存"的经典 bug。
   */
  const toggle = ({ id, labelKey, noun, icon, order, read, write }) => ({
    id,
    title: () => checkedTitle(t(labelKey), read() === true),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    order,
    size: 'small',
    icon,
    run() {
      const next = !(read() === true)
      write(next)
      return say(next ? `已显示${noun}` : `已隐藏${noun}`)
    },
  })

  const loads = toggle({
    id: 'struct.view.loads',
    labelKey: 'struct.view.showLoads',
    noun: '荷载',
    icon: ICONS.loads,
    order: 11,
    read: () => store.showLoads,
    write: (value) => store.setShowLoads(value),
  })

  const labels = toggle({
    id: 'struct.view.labels',
    labelKey: 'struct.view.showLabels',
    noun: '标签',
    icon: ICONS.labels,
    order: 12,
    read: () => store.showLabels,
    write: (value) => store.setShowLabels(value),
  })

  const supports = toggle({
    id: 'struct.view.supports',
    labelKey: 'struct.view.showSupports',
    noun: '支座',
    icon: ICONS.supports,
    order: 13,
    read: () => store.showSupports,
    write: (value) => store.setShowSupports(value),
  })

  const grid = toggle({
    id: 'struct.view.grid',
    labelKey: 'struct.view.grid',
    noun: '网格',
    icon: ICONS.grid,
    order: 14,
    read: () => store.showGrid,
    write: (value) => store.setShowGrid(value),
  })

  /** 相机预设：与视口里 `1/2/3` 完全等价（透视 / 立面 / 平面）。 */
  const preset = (id, messageKey, order, index, icon, done) => ({
    id,
    title: () => t(messageKey),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order,
    size: 'small',
    icon,
    shortcut: String(index),
    run() {
      return say(viewport.preset(index) === true ? done : '没有可显示的模型')
    },
  })

  const perspective = preset(
    'struct.view.perspective',
    'struct.view.perspective',
    20,
    1,
    ICONS.perspective,
    '已切换到透视视图',
  )
  const elevation = preset(
    'struct.view.elevation',
    'struct.view.elevation',
    21,
    2,
    ICONS.elevation,
    '已切换到立面视图',
  )
  const plan = preset('struct.view.plan', 'struct.view.plan', 22, 3, ICONS.plan, '已切换到平面视图')

  const zoomFit = {
    id: 'struct.view.zoom-fit',
    title: () => t('struct.view.zoomFit'),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order: 23,
    size: 'small',
    icon: ICONS.zoom,
    shortcut: 'F',
    run() {
      return say(viewport.fit() === true ? '已缩放到全部' : '没有可缩放的模型')
    },
  }

  /**
   * 工作平面：等价 `W` 循环（世界 XY → XZ → YZ）。
   *
   * ## 状态显示在**标题**里（2026-11-23 调整）
   *
   * 画布上方的工具条与工作平面下拉已删除（用户裁决：视图/工作平面在 Ribbon
   * 设置即可，不在中间画布重复）。所以按钮标题就是唯一的状态显示：
   * `工作平面：世界 XY（Z = 3.000）` / `工作平面：世界 XZ（立面）`。每次
   * `createViewCommands` 都现读 `viewport.workplaneLabel()`，标题一变注册器
   * 就重注册；平面变化由 `index.js` 订阅 `viewportCommands.onWorkplaneChange`
   * 触发 sync。
   *
   * 不做 Ribbon 内嵌下拉：功能区是平台机制（`bio-ui`），插件拿不到"在按钮
   * 下方弹菜单"的能力；循环 + 标题/提示条回报当前平面，效果与 W 一致，也不
   * 引入新的跨包依赖。需要任意标高时后续由命令族补（当前只保留 W 循环）。
   */
  const workPlane = {
    id: 'struct.view.work-plane',
    title: () =>
      workplaneTitle(
        typeof viewport.workplaneLabel === 'function' ? viewport.workplaneLabel() : null,
      ),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order: 24,
    size: 'small',
    icon: ICONS.plane,
    shortcut: 'W',
    run() {
      const label = viewport.cycleWorkplane()
      return say(
        typeof label === 'string' && label !== ''
          ? `工作平面：${label}`
          : '工作平面未切换（视口尚未挂载）',
      )
    },
  }

  return [
    displayMode,
    loads,
    labels,
    supports,
    grid,
    perspective,
    elevation,
    plan,
    zoomFit,
    workPlane,
  ]
}

/* ─────────────────────────── 「结果」页命令 ─────────────────────────── */

/** 结果命令都挂在 `result` 选项卡。 */
export const RESULT_TAB = 'result'

/**
 * 「结果」页的分组名（用户裁决：按**物理量**拆成三组，不再全塞「显示」）。
 *
 * 组顺序由 bio-ui 的 `orderedGroups` 决定：**组内最小 order** 即组序。所以
 * 下面的 order 段位就是可见顺序（变形与模态 10s → 内力 20s → 应力 30 →
 * 输出 40s；跨包的「工况」保持 90 排最后）。
 */
export const RESULT_GROUP_DEFORMATION = 'deformation'
export const RESULT_GROUP_FORCE = 'internal-force'
export const RESULT_GROUP_STRESS = 'stress'
export const RESULT_GROUP_OUTPUT = 'output'

/**
 * 内力视图的按钮标题 key。
 *
 * 标题只翻 Ribbon 按钮；视图表 `RESULT_FORCE_VIEWS.label` 仍给视口图例/
 * 设置下拉用（那一轮再统一接线）。单位符号（M_y/V_z/N/T）在两种语言里相同。
 */
const FORCE_VIEW_KEYS = Object.freeze({
  momentY: 'struct.result.momentY',
  momentZ: 'struct.result.momentZ',
  shearY: 'struct.result.shearY',
  shearZ: 'struct.result.shearZ',
  axial: 'struct.result.axial',
  torsion: 'struct.result.torsion',
})

/** 内力视图命令的公共壳子：标题 key 取自视图表 → catalog 的映射。 */
function forceViewCommand(id, view, order, icon) {
  const spec = RESULT_FORCE_VIEWS[view]
  return {
    id,
    view,
    label: spec.label,
    titleKey: FORCE_VIEW_KEYS[view],
    group: RESULT_GROUP_FORCE,
    // 分组标题是函数：切语言后 refresh() 现算，不冻结在注册那一刻。
    groupLabel: () => t('struct.group.internal-force'),
    order,
    icon,
  }
}

/**
 * 结果视图命令清单（用户裁决：方案 C，按分量拆成独立视图）。
 *
 * `store.setResultView(view)` 是**纯视图状态**：无结果时也允许切——视口会显示
 * "暂无结果"，而模型/荷载仍然可看。禁用按钮反而会让用户以为"结果视图坏了"。
 *
 * 分组（用户 2026-11-24 裁决；2026-11-25 增「原始模型」于变形之前）：
 *
 * | 分组 | 命令 | order |
 * |---|---|---|
 * | 变形与模态 | 原始模型 / 变形 / 振型 / 阶次（后两条在 `mode-commands.js`） | 9–12 |
 * | 内力 | 弯矩 M_y / M_z、剪力 V_y / V_z、轴力 N、扭矩 T | 20–25 |
 * | 应力 | 应力 | 30 |
 * | 输出 | 结果表 / 报告… | 40–41 |
 * | 工况 | 工况 / 组合下拉（workbench） | 90 |
 *
 * `struct.result.none`（原始模型）是正式视图，不是"暂无结果"的别名：切过去
 * 只显示未变形的结构，用户主动选择不看结果。它与「变形」同组、排在前面，
 * 语义上先"看模型"再"看结果"。
 *
 * id 与旧骨架占位无关（旧 `struct.result.moment` / `.shear` 已被本组取代）。
 */
export const RESULT_VIEW_COMMANDS = [
  {
    id: 'struct.result.none',
    view: 'none',
    label: '原始模型',
    titleKey: 'struct.result.none',
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 9,
    // 现有 ICONS 没有"未变形模型"专用图标；取 grid（线框盒 = 未变形的结构
    // 模型本身），与「显示工作平面网格」共用同一形状。
    icon: ICONS.grid,
  },
  {
    id: 'struct.result.deformation',
    view: 'deformation',
    label: '变形',
    titleKey: 'struct.result.deformation',
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 10,
    icon: ICONS.deformation,
  },
  forceViewCommand('struct.result.moment-my', 'momentY', 20, ICONS.bending),
  forceViewCommand('struct.result.moment-mz', 'momentZ', 21, ICONS.bending),
  forceViewCommand('struct.result.shear-y', 'shearY', 22, ICONS.shearDiagram),
  forceViewCommand('struct.result.shear-z', 'shearZ', 23, ICONS.shearDiagram),
  forceViewCommand('struct.result.axial', 'axial', 24, ICONS.axial),
  forceViewCommand('struct.result.torsion', 'torsion', 25, ICONS.torsion),
  {
    id: 'struct.result.stress',
    view: 'stress',
    label: '应力',
    titleKey: 'struct.result.stress',
    group: RESULT_GROUP_STRESS,
    groupLabel: () => t('struct.group.stress'),
    order: 30,
    icon: ICONS.stress,
  },
]

/**
 * 「结果」页里跨包的那个标签 id 与事件名。
 *
 * 表在 `bio-plugin-struct-workbench`（底栏面板），命令在本包；两个客户端
 * 插件互不依赖，用窗口事件是仓库既有的跨包通道。契约与 workbench 的
 * `tables.js` 逐字一致：命令侧派发 `{ tab }`，对方**真的切了**才把
 * `detail.handled` 置 true。
 */
export const SHOW_TABLE_TAB_EVENT = 'bio:struct-show-table-tab'
export const RESULT_TABLE_TAB = 'results'

/**
 * 结果视图 → 结果表分量 的跨包通道。
 *
 * 结果视图命令在本包、结果表在 `bio-plugin-struct-workbench`（两个客户端插件
 * 互不依赖，用窗口事件，与 {@link SHOW_TABLE_TAB_EVENT} 同一套契约）：
 * 命令侧派发 `{ component }`，对方**真的切了**才把 `detail.handled` 置 true。
 *
 * `stress` / `mode` 没有对应的表格分量，不派发——表格保持用户当前选择。
 */
export const RESULT_VIEW_EVENT = 'bio:struct-result-view'

/** 结果视图 → 结果表分量（缺省 = 该视图不联动表格）。 */
export const RESULT_VIEW_COMPONENTS = Object.freeze({
  deformation: 'displacement',
  momentY: 'M_y',
  momentZ: 'M_z',
  shearY: 'V_y',
  shearZ: 'V_z',
  axial: 'N',
  torsion: 'T',
})

/**
 * 请求结果表切到某个分量。
 *
 * @param {string} component
 * @param {EventTarget|undefined|null} target 缺省 `globalThis`
 * @returns {boolean} 是否真的切了；没有监听器时为 false
 */
export function requestResultView(component, target = globalThis) {
  if (target === null || target === undefined || typeof target.dispatchEvent !== 'function') {
    return false
  }
  if (typeof CustomEvent !== 'function') return false
  const detail = { component, handled: false }
  try {
    target.dispatchEvent(new CustomEvent(RESULT_VIEW_EVENT, { detail }))
  } catch {
    return false
  }
  return detail.handled === true
}

/** 结果视图的勾选态标题：`✓ 弯矩 M_z`（`✓ ` 前缀 = 当前视图，不是禁用）。 */
export function resultViewTitle(label, view, currentView) {
  return view === currentView ? `✓ ${label}` : label
}

/**
 * 请求把底栏切到某个标签。
 *
 * @param {string} tab
 * @param {EventTarget|undefined|null} target 缺省 `globalThis`（浏览器里是 window）
 * @returns {boolean} 是否真的切了；没有监听器 / 没挂载时为 false
 */
export function requestTableTab(tab, target = globalThis) {
  if (target === null || target === undefined || typeof target.dispatchEvent !== 'function') {
    return false
  }
  if (typeof CustomEvent !== 'function') return false
  const detail = { tab, handled: false }
  try {
    target.dispatchEvent(new CustomEvent(SHOW_TABLE_TAB_EVENT, { detail }))
  } catch {
    return false
  }
  return detail.handled === true
}

/**
 * 生成「结果」页命令（9 条视图 + 结果表 + 报告占位）。
 *
 * @param {{
 *   store: object,
 *   report?: (message: string) => void,
 *   target?: EventTarget,
 * }} options
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组
 */
export function createResultCommands({ store, report = () => {}, target = globalThis } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createResultCommands 需要结构数据层 store（读/写 resultView）')
  }

  const say = (message) => {
    report(message)
    return message
  }

  const viewCommands = RESULT_VIEW_COMMANDS.map(
    ({ id, view, label, titleKey, group, groupLabel, order, icon }) => ({
      id,
      // 小按钮（图标 + 文字横排，宽度自适应）：标题像 `✓ 弯矩 M_y` 有 7 个字符，
      // 大按钮固定 56px 宽 + 标题 max-width 52px 会截成 `✓ 弯矩…`。实测过。
      size: 'small',
      // 函数标题：`refresh()` 会在结果视图 / 语言变化后重新求值。
      title: () => resultViewTitle(t(titleKey), view, store.resultView),
      tab: RESULT_TAB,
      group,
      groupLabel,
      order,
      icon,
      // 切视图只动 ✓ 前缀：就地改 label，不重注册（否则每次切换整条 Ribbon 重建）。
      refreshInPlace: true,
      run() {
        // 无结果也允许切：视口显示"暂无结果"，模型与荷载仍可查看。
        store.setResultView(view)
        // 结果表跟随视图切分量。矩阵外的视图（none / stress / mode）不派发：
        // 「原始模型」尤其不能清空用户当前的分量——它只是"不看结果"，不是"换
        // 一个结果分量"。target 必须用注入的那个（否则单测/宿主都拿不到事件）。
        const component = RESULT_VIEW_COMPONENTS[view]
        if (component !== undefined) requestResultView(component, target)
        return say(`结果视图：${t(titleKey)}`)
      },
    }),
  )

  const table = {
    id: 'struct.result.table',
    title: () => t('struct.result.table'),
    size: 'small',
    tab: RESULT_TAB,
    group: RESULT_GROUP_OUTPUT,
    groupLabel: () => t('struct.group.output'),
    order: 40,
    icon: ICONS.table,
    run() {
      const switched = requestTableTab(RESULT_TABLE_TAB, target)
      return say(
        switched
          ? '已切到底栏「结果表」'
          : '请在底栏点「结果表」（当前宿主没有提供从命令切换底栏标签的入口）',
      )
    },
  }

  /**
   * 「报告…」：**本轮不实现**，但保留为显式占位而不是悄悄消失。
   *
   * 没有 `run` 的命令在功能区里是占位（禁用 + `planned` 进 tooltip）。
   */
  const reportCommand = {
    id: 'struct.result.report',
    title: () => t('struct.result.report'),
    size: 'small',
    tab: RESULT_TAB,
    group: RESULT_GROUP_OUTPUT,
    groupLabel: () => t('struct.group.output'),
    order: 41,
    icon: ICONS.report,
    planned: '后续阶段',
  }

  return [...viewCommands, table, reportCommand]
}

/**
 * 把 10 条视图命令注册进功能区，并在显示偏好变化时**重注册改过标题的那几条**。
 *
 * 为什么需要单独一个注册器：
 *
 *  - 标题是注册时快照的（见文件头），勾选态/显示模式变了必须重新注册；
 *  - 同 id 的骨架占位会抛错。本分支不能改 `examples/**`，所以这里 try/catch：
 *    注册失败的命令记进 `blocked`，**每个 id 只告警一次**，避免每次 store 变化
 *    都刷一条同样的错误；合并主分支删掉占位后自然恢复。
 *
 * 通用版本（`createRibbonCommandRegistrar`）也供「结果」页使用：两页共用
 * "标题变了才重注册 + 同 id 占位只告警一次"这套逻辑。
 *
 * @param {{
 *   api: {registerRibbonCommand: (command: object) => () => void},
 *   commands: () => object[],
 *   label?: string,
 *   warn?: (message: string) => void,
 * }} options
 * @returns {{sync: () => void, dispose: () => void}}
 */
/**
 * 标题变了但命令本身没变时，**直接改已注册按钮的文字**，不重注册。
 *
 * `bio-ui` 的 `registerCommand()` 会 `renderAll()` 整条功能区：结果页 9 条命令
 * 里每次切视图只有两条标题变化（旧视图去掉 ✓、新视图加上 ✓），却要重建
 * 全部按钮（实测 60–90 ms，831/2250 构件时与几何重建同一量级）。按钮上有
 * `data-command` 标记，可以直接定位到 label。
 *
 * 只在**真实 DOM** 存在时启用；Node 单测（假 api、无 document）仍走重注册，
 * 原有注册器语义与断言不变。`refreshInPlace` 是命令自己的选择，不是全局
 * 行为——需要重排/换图标/换可用性的命令不要打开它。
 *
 * @param {string} id 命令 id
 * @param {string} title 新的标题文本
 * @returns {boolean} 是否真的找到了按钮并写入
 */
function updateRegisteredTitle(id, title) {
  const doc = globalThis.document
  if (doc === null || doc === undefined || typeof doc.querySelector !== 'function') return false
  let button = null
  try {
    button = doc.querySelector(`button[data-command="${id}"]`)
  } catch {
    return false
  }
  if (button === null || typeof button.querySelector !== 'function') return false
  const label = button.querySelector('.bio-shell-ribbon-title')
  if (label !== null && label.textContent !== title) label.textContent = title
  // 无图标命令的图标位是首字符：标题变了首字符也可能变，一起更新。
  const iconText = button.querySelector('.bio-shell-ribbon-icon-text')
  if (iconText !== null && title !== '') iconText.textContent = title.slice(0, 1)
  return label !== null
}

export function createRibbonCommandRegistrar({
  api,
  commands,
  label = '视图',
  warn = (message) => console.warn(message),
} = {}) {
  if (api === null || typeof api !== 'object' || typeof api.registerRibbonCommand !== 'function') {
    throw new Error('功能区命令注册器需要带 registerRibbonCommand 的宿主 api')
  }
  if (typeof commands !== 'function') {
    throw new Error('功能区命令注册器需要 commands()：它返回本次要注册的命令数组')
  }

  /** id → 注销函数（只在注册成功时存在）。 */
  const disposers = new Map()
  /** id → 注册时的**标题文本**；标题没变就不用重注册。 */
  const titles = new Map()
  /** 因同 id 占位而注册失败的 id；不再重试，避免无意义地反复抛错。 */
  const blocked = new Set()

  /** 取标题文本（函数标题要现算；抛错当作空串，交给 ribbon 自己兜底）。 */
  const titleOf = (command) => {
    const title = command.title
    if (typeof title === 'string') return title
    if (typeof title === 'function') {
      try {
        return String(title())
      } catch {
        return ''
      }
    }
    return ''
  }

  const sync = () => {
    const list = commands()
    const failed = []
    for (const command of list) {
      if (blocked.has(command.id)) continue
      const title = titleOf(command)
      if (disposers.has(command.id) && titles.get(command.id) === title) continue

      // 只有标题变化、且命令自己声明可以就地更新时，直接改已注册按钮的文字；
      // 这样不会触发 `renderAll()` 重建整条功能区（见 updateRegisteredTitle）。
      if (
        disposers.has(command.id) &&
        command.refreshInPlace === true &&
        updateRegisteredTitle(command.id, title)
      ) {
        titles.set(command.id, title)
        continue
      }

      // 标题变了：先注销旧命令，ribbon 里同名按钮会被新注册替换，文字才更新。
      disposers.get(command.id)?.()
      disposers.delete(command.id)

      try {
        disposers.set(command.id, api.registerRibbonCommand(command))
        titles.set(command.id, title)
      } catch (error) {
        blocked.add(command.id)
        titles.delete(command.id)
        failed.push({ id: command.id, error })
      }
    }

    if (failed.length > 0) {
      const first = failed[0]
      const reason = first.error instanceof Error ? first.error.message : String(first.error)
      warn(
        `[bio-plugin-struct] ${String(failed.length)} 条${label}命令未能注册（首个：${first.id}：${reason}）。` +
          '同 id 的骨架占位仍占着功能区；合并到主分支时必须删除 ' +
          'examples/bio-demo-web/public/ribbon-skeleton.js 里同 id 的占位' +
          '（或让骨架暴露 unregister），否则这些真命令在演示页里仍是禁用占位。',
      )
    }
  }

  const dispose = () => {
    for (const unregister of disposers.values()) unregister()
    disposers.clear()
    titles.clear()
    blocked.clear()
  }

  return { sync, dispose }
}

/**
 * 「视图」页的注册器（保持原调用形状，内部走通用注册器）。
 *
 * @param {{
 *   api: {registerRibbonCommand: (command: object) => () => void},
 *   store: object,
 *   viewport: object,
 *   report?: (message: string) => void,
 *   warn?: (message: string) => void,
 * }} options
 * @returns {{sync: () => void, dispose: () => void}}
 */
export function createViewCommandRegistrar({
  api,
  store,
  viewport,
  report = () => {},
  warn = (message) => console.warn(message),
} = {}) {
  return createRibbonCommandRegistrar({
    api,
    commands: () => createViewCommands({ store, viewport, report }),
    label: '「视图」',
    warn,
  })
}

