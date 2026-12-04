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
 * ## 与 CAD 专业的关系
 *
 * 本模块是**全应用唯一**的功能区：CAD 的命令也注册到这里（tab 由插件通过
 * `shell.registerRibbonTab` 增加，命令通过 `registerRibbonCommand` 增加）。
 * 面板内不再画第二条 AutoCAD 风格 ribbon——用户能同时看到两套功能区就是缺陷。
 *
 * 选项卡默认**按命令存在性显示**：没有命令的选项卡不渲染。这样同一套外壳在
 * cad-only（没有结构插件）下只显示宿主「文件」「工具」与 CAD 自己的「开始」，
 * 不会出现结构专业的空页签。`keepEmpty` 是唯一的常驻例外（见
 * {@link RibbonTabSpec.keepEmpty}）。
 */

import { t } from './i18n.ts'
import { injectStylesOnce } from './inject-styles.ts'

import { normalizeNamespacedId } from './namespace.ts'
import { applySvgIcon, sanitizeSvgIcon } from './svg-icon.ts'

/** 按钮尺寸：大按钮（图标在上、文字在下）/ 小按钮（图标 + 文字横排）。 */
export type RibbonButtonSize = 'large' | 'small'

/**
 * 按钮的**状态色**（可选）。
 *
 * 为什么不是让插件把颜色写进 title：标题是纯文本，塞 HTML 会被当字符串；
 * 而"求解状态"这类按钮需要和状态栏/胶囊同一套颜色语义。外壳只认五个 tone，
 * 具体色值由主题变量给（深色主题的 ok/warn/error/accent/muted）。
 */
export type RibbonTone = 'ok' | 'warn' | 'error' | 'info' | 'muted'

/**
 * 选项卡标题：字符串（注册时快照）或函数（`refresh()` 时重新求值）。
 *
 * 平台自带的七个选项卡用函数——它们是界面文案，切语言要跟着变；
 * 插件注册的选项卡仍可只给字符串，一屏内不会变的东西不必强迫写成函数。
 */
export type RibbonTabTitle = string | (() => string)

/**
 * 选项卡的**空态**：没有命令时面板显示说明，而不是一排禁用假按钮。
 *
 * 为什么需要它：专业插件的页签是"功能路线图"的一部分——「注释」页现在没有
 * 标注命令，但用户应该知道"这里将来会有尺寸/文字/引线……"，并且能判断
 * 当前没有命令是**未接入**而不是**坏了**。禁用假按钮会占位、会误导，
 * 也会让验收脚本数出并不存在的命令。
 *
 * 声明 `empty` 的选项卡即使一条命令都没有也显示（与 `keepEmpty` 同效），
 * 因此不需要再传 `keepEmpty`。
 */
export interface RibbonEmptyState {
  /** 空态标题（短句，如「暂无标注命令」）。 */
  readonly title?: RibbonTabTitle
  /** 空态说明（如「标注功能待接入：尺寸 / 文字 / 引线 …」）。 */
  readonly hint?: RibbonTabTitle
}

/** 注册选项卡用的描述。 */
export interface RibbonTabSpec {
  readonly id: string
  readonly title: RibbonTabTitle
  /**
   * 显示顺序（小的在前，缺省 100）。
   *
   * 平台页签显式给值，插件页签用页签之间的空隙插入：文件 10 → 编辑 15 →
   * 模型 20 → … → 视图 80 → 曲线 85 → … → 工具 1000。`file` 另有"永远第一"
   * 的硬保证（见 `insertTab`）。
   */
  readonly order?: number
  /**
   * 即使一条命令都没有也显示这个选项卡。
   *
   * 普通选项卡没有命令就**隐藏**：平台按 profile 装配，cad-only 下没有结构
   * 插件，建模/定义/荷载……如果仍渲染就会变成 7 个空页签（实测截图里正是
   * 同时出现外壳空页签 + CAD 自己的第二条 ribbon）。
   *
   * 只给平台级"常驻入口"用：目前是「工具」——宿主工具的外层入口，具体命令
   * 由插件陆续补；保留它是为了 cad-only 与 struct 两个 profile 的选项卡条
   * 都有稳定的工具入口，而不是一个随命令数量忽隐忽现的页签。
   *
   * 专业插件要让"暂无命令"的页签可见时应声明 {@link RibbonTabSpec.empty}
   * （它同时表达"为什么没有按钮"），而不是只给 `keepEmpty` 留一个空白页。
   */
  readonly keepEmpty?: boolean
  /** 空态声明；见 {@link RibbonEmptyState}。 */
  readonly empty?: RibbonEmptyState
}

/**
 * 选项卡的**只读视图**（`Ribbon.tabs` 的条目）。
 *
 * 为什么要把 `enabled` 暴露成查询而不是让调用方读 DOM：宿主（结构工作台 /
 * 专业插件）需要判断"我是不是该把用户从这个页签挪走"，而 `aria-disabled`
 * 是渲染结果、不是契约。这里给出与真实可点击状态同源的布尔值。
 */
export interface RibbonTab {
  readonly id: string
  /** 最近一次求值后的标题（函数标题在 `refresh()` 后更新）。 */
  readonly title: string
  /** `false` = 页签被 `setTabEnabled()` 禁用：灰显、不可点击。 */
  readonly enabled: boolean
}

/**
 * 分组标题：字符串（注册时快照）或函数（`refresh()` 时重新求值）。
 *
 * 与 `group` 分开是必须的：`group` 是**分组键**，切语言后必须保持不变，
 * 否则同一组命令会因为标题变成另一个字符串而被拆成两组；标题才是随语言
 * 变化的显示文本。
 */
export type RibbonGroupLabel = string | (() => string)

/**
 * 平台默认的选项卡。
 *
 * 顺序即显示顺序：文件 → 建模 → 定义 → 节点 → 框架 → 面 → 体块 → 连接 →
 * 荷载 → 分析 → 结果 → 视图。
 * 这是国内结构软件（SAP2000 中文版 / MIDAS / YJK / PKPM）共同的阅读顺序：
 * 先"画"，再"定义"，再按对象指定，然后"加荷载"，最后"算"和"看"。
 *
 * P349：原「指定」（assign）页的按钮按对象拆到节点 / 框架 / 面 / 体块 / 连接
 * 五个页签。五个页签保留在平台默认表里，其它 profile 没有对应命令时由
 * `syncTabVisibility()` 判定为空并**不挂进 DOM**（空页签在界面上不存在），
 * 所以 cad / arch 等 profile 的页签条不会多出五格。
 * 旧 `assign` 页签仍留在表里（别的宿主仍可能注册 assign 命令）；struct
 * profile 不再注册任何 assign 命令，它同样按空页签规则自动消失。
 *
 * 每页的 `order` 是**固定槽位**（10/20/…/80），插件页签用槽位之间的空隙
 * 插入自己的页签——CAD 的「编辑」在 15、「曲线」在 85…「变换」在 90，
 * 于是 cad-only / arch-scheme 下的阅读顺序是文件 → 编辑 → 视图 → 曲线 → …
 * 对象页签取 31–35，正好落在「定义」30 与「荷载」50 之间；`assign` 的 40
 * 空槽位保留给仍注册 assign 命令的宿主。
 */
export const PLATFORM_RIBBON_TABS: readonly RibbonTabSpec[] = [
  /**
   * 「文件」在建模之前：打开 / 保存 / 另存为 / 导入 / 导出。
   *
   * 放第一位是 Office/SAP 的共同习惯——用户找"打开"时视线扫的是最左侧。
   * 它属于**宿主级**能力（文件选择、下载由宿主实现），所以命令由宿主或工作台
   * 插件注册，平台只提供这个选项卡。
   *
   * 标题是**函数**：切换语言后 `ribbon.refresh()` 重新求值，不需要重建功能区。
   * 注意 `analysis` 这个 **tab id** 对应的词条 key 是 `ribbon.tab.analyze`
   * （R1 已定的 key 用动词形式）。两处拼写不同是唯一的一处显式映射，就写在
   * 这里——不要在别处再拼一次 key，否则改了 key 忘了 id 会得到"空白选项卡"。
   */
  { id: 'file', title: () => t('ribbon.tab.file'), order: 10 },
  { id: 'model', title: () => t('ribbon.tab.model'), order: 20 },
  { id: 'define', title: () => t('ribbon.tab.define'), order: 30 },
  /**
   * 对象页签（P349）：按对象种类集中放置**定义 + 指定**命令，取代原来
   * 「定义」页的截面按钮与整个「指定」页。
   *
   * 顺序与 SAP2000 / MIDAS 的"按对象找命令"一致：节点 → 框架 → 面 → 体块 →
   * 连接。`order` 用 31–35 的连续槽位，保证它们严格落在「定义」30 与
   * 「荷载」50 之间；不占用 `assign` 的 40，是因为旧宿主/其它 profile 仍可能
   * 注册 assign 命令（空 assign 页签在 struct profile 下自动隐藏）。
   *
   * `id` 用复数（`frames` / `surfaces` / `solids` / `links`）避免与 CAD 插件的
   * `surface` / `solid` 页签 id 冲突：同一个 shell 可能同时装配结构工作台与
   * CAD3D 插件，重复页签 id 会让功能区直接抛错。
   */
  { id: 'nodes', title: () => t('ribbon.tab.nodes'), order: 31 },
  { id: 'frames', title: () => t('ribbon.tab.frames'), order: 32 },
  { id: 'surfaces', title: () => t('ribbon.tab.surfaces'), order: 33 },
  { id: 'solids', title: () => t('ribbon.tab.solids'), order: 34 },
  { id: 'links', title: () => t('ribbon.tab.links'), order: 35 },
  /**
   * 「指定」（Assign）：保留空页签给仍使用它的宿主/profile。
   *
   * P349 起 struct profile 的两组命令（定义页截面、指定页五组属性）都迁到
   * 上面的对象页签，这里不再注册任何命令；`bio-ui` 的可见性规则是"没有命令
   * 的页签不挂进 DOM"，所以用户看不到空「指定」页。
   * 不删这个槽位是刻意的：删掉平台页签会让**别的 profile** 注册的 assign
   * 命令落空（`registerCommand` 对未知 tab 会退回最后一个页签并告警）。
   */
  { id: 'assign', title: () => t('ribbon.tab.assign'), order: 40 },
  { id: 'load', title: () => t('ribbon.tab.load'), order: 50 },
  { id: 'analysis', title: () => t('ribbon.tab.analyze'), order: 60 },
  { id: 'result', title: () => t('ribbon.tab.result'), order: 70 },
  { id: 'view', title: () => t('ribbon.tab.view'), order: 80 },
]

/**
 * 一条功能区命令（普通按钮）。
 *
 * 下拉命令是它的子类型 {@link RibbonDropdownCommand}（`kind: 'dropdown'`），
 * 通过 `options()/selected()/select()` 表达"在一组互斥状态里选一个"；
 * 不写 `kind` 的命令行为与从前完全一致。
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
  /**
   * 勾选态（可选）。声明后按钮里**恒定**有一个勾选槽
   * `<span class="bio-ribbon-check" aria-hidden="true">`，槽宽固定 `1em`，
   * 位置在**图标之前**（DOM 顺序 `check → icon → title`）：
   * 勾选只切槽的 `is-on` class（CSS 画 6px 实心圆点），**不改按钮宽度**，
   * 整组按钮不会随点击位移。
   *
   * 为什么不再把 `✓ ` 写进标题：标题参与按钮尺寸计算，小按钮宽度自适应，
   * 加/去前缀会让按钮变宽变窄、整组按钮跟着移位（结果视图最明显）。勾选态是
   * 状态而不是文案，应该由独立的、占位恒定的槽表达。
   *
   * 圆点用 CSS 画而不是 `✓`/`●` 字形：字形大小随字体与回退字体变化，
   * 6px 圆在任何字体下都是 6px。
   *
   * 只对普通按钮生效：下拉命令的文字是"选中值"，勾选槽会与它冲突，声明了也
   * 忽略（注册时告警一次）。
   *
   * 求值失败（抛错/返回非布尔）**不拖垮功能区**：按未勾选渲染并告警一次，
   * 与 `enabled()` 的降级一致。`refresh()` 会重新求值。
   */
  readonly checked?: () => boolean
  /** 所属选项卡，例如 `model` | `define` | `load` | `analysis` | `result` | `view` | `tools`。 */
  readonly tab: string
  /**
   * 分组**稳定 id**，例如 `members`、`nodes-supports`。
   *
   * 这是分组键，不随界面语言变化：`orderedGroups()` 按它聚簇、排序，
   * 切语言时组数必须不变。用户看到的组名由 {@link RibbonCommand.groupLabel}
   * 决定；不写 `groupLabel` 时退回这个 id（老插件因此仍可只写中文组名，
   * 只是那样切语言不会变）。
   */
  readonly group: string
  /**
   * 分组显示文本。可以是**函数**：语言切换时 `refresh()` 重新求值。
   *
   * 与 `title` 同一套机制——字符串是注册时快照，函数在渲染/刷新时求值。
   * 插件接 i18n 的写法是 `groupLabel: () => t('struct.group.members')`：
   * 不在模块加载/注册时求值，否则字符串会在那一刻冻结成启动语言。
   */
  readonly groupLabel?: RibbonGroupLabel
  readonly order?: number
  readonly size?: RibbonButtonSize
  /**
   * 只注册、不在功能区渲染（P302）。
   *
   * 用途：命令本身仍要出现在命令行补全/别名表里（例如 CAD 的
   * `cad3d.geo.new` 与宿主「新建」重复），但功能区只保留一个入口。
   * 隐藏命令不参与分组/选项卡可见性计算，其余契约（id/run/enabled）不变。
   */
  readonly hidden?: boolean
  /** 图标：Inline SVG 字符串（24×24，`currentColor` 描边）。缺省用文字块占位。 */
  readonly icon?: string
  /**
   * 状态色（可选，普通按钮）；字符串是注册时快照，**函数**在
   * `refresh()` 时重新求值（求解状态按钮需要在 solving/done/failed 之间换色）。
   * 只影响按钮自身（左边 3px 色条 + 图标/文字颜色），不改分组或布局。
   */
  readonly tone?: RibbonTone | (() => RibbonTone | undefined)
  /** 快捷键提示（只显示，不绑定；绑定由命令自己处理）。 */
  readonly shortcut?: string
  /**
   * 一句话用法提示（可选，字符串即可）。
   *
   * 为什么要有它：CAD 的原生命令带 `hint`（"指定起点与终点"、"点镜像轴的两点"），
   * 迁到外壳功能区后如果只能显示标题，用户就丢掉了"这一步该点哪里"的说明。
   * tooltip 组装成 `标题（提示）（快捷键）`，不参与按钮尺寸。
   */
  readonly hint?: string
  /**
   * 点击行为。**缺省 = 占位按钮**（`planned` 未定义时也按占位处理）：
   * 渲染为禁用态，tooltip 写 `规划中：<note>`。
   */
  readonly run?: (context: RibbonContext) => void
  /**
   * 规划中的按钮：写明"将来做什么"。
   *
   * 与 `title` 一样允许函数：语言切换时 `refresh()` 重新求值 tooltip。
   * 字符串仍在注册时快照（老插件不用改）。
   */
  readonly planned?: RibbonGroupLabel
  /** 是否可用；返回 false 时禁用，`disabledReason` 写进 tooltip。 */
  readonly enabled?: (context: RibbonContext) => boolean
  readonly disabledReason?: (context: RibbonContext) => string
}

/**
 * 下拉菜单里的一个候选项。
 *
 * `value` 是**稳定标识**（工况名 / 组合名 / 枚举值），`label` 是用户看到的文字。
 * 两者分开而不是只给一个字符串：标签可能带类型后缀（`恒载 · 工况`），
 * 而回写业务状态时必须用不带修饰的原始值。
 */
export interface RibbonChoice {
  readonly value: string
  readonly label: string
}

/**
 * 下拉命令（功能区里除按钮外的第二种命令形态）。
 *
 * 为什么需要它：功能区原来的「一个命令 = 一次点击」表达不了"在一组互斥
 * 状态里选一个"——结果页的工况/组合选择器如果做成 N 个按钮，按钮数量会随
 * 求解结果变化，既不可预测也占不下 104px 的内容区。
 *
 * 与按钮命令的约定差异：
 *
 *  - `options()` / `selected()` 是**读函数**，`refresh()` 时重新求值
 *    （工况列表会随求解变化，不能注册时拍快照）；
 *  - `options()` 抛错**不静默**：按钮保持可用，菜单里显示
 *    「选项加载失败：…」，让用户看得到是数据源坏了而不是"没有选项"；
 *  - 选项为空时按钮禁用，tooltip 优先用命令自己的 `disabledReason()`
 *    （例如「结果已过期，请重新求解」），没有时才退回「没有可选项」。
 */
export interface RibbonDropdownCommand extends RibbonCommand {
  readonly kind: 'dropdown'
  /** 候选项；每次 `refresh()` 重新求值（工况会随求解变化）。 */
  options(): readonly RibbonChoice[]
  /** 当前选中值（决定按钮文字）。 */
  selected(): string | undefined
  /** 选中回调。不负责刷新功能区——需要重画时调用方自己调 `ribbon.refresh()`。 */
  select(value: string): void
}

/**
 * 下拉按钮/菜单的浮层层级。
 *
 * 必须高于功能区内容区（功能区本身没有定位层级，内容区 `overflow:hidden`
 * 会裁掉绝对定位子元素，所以菜单挂到 `document.body`），但**低于**对话框
 * 的 40（`DIALOG_Z_INDEX`）：对话框打开时下拉菜单不该盖在遮罩上。
 */
const DROPDOWN_Z_INDEX = 30

/** 提示严重程度：info 绿 / warn 黄 / error 红（与外壳 `.bio-toast` 同一套）。 */
export type RibbonNotifyKind = 'info' | 'warn' | 'error'

/** 命令执行时拿到的上下文。 */
export interface RibbonContext {
  /** 当前选项卡 id。 */
  readonly activeTab: string
  /** 通知：命令已执行（用于状态栏/toast，可由宿主注入）。 */
  readonly notify: (message: string, kind?: RibbonNotifyKind) => void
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
  readonly tabs: readonly RibbonTabSpec[]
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
  readonly notify?: (message: string, kind?: RibbonNotifyKind) => void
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
  registerCommand(command: RibbonCommand | RibbonDropdownCommand): () => void
  /** 注册一个选项卡，返回注销函数（重复 id 抛错）。 */
  registerTab(tab: RibbonTabSpec): () => void
  /** 切换选项卡；未知 id 告警并忽略。 */
  setActiveTab(id: string): void
  /**
   * 调整选项卡顺序（专业 profile 可按需把「视图」提前）。
   * 只改这一个 tab 的 order，随后按 order/注册序重排；未知 id 返回 false。
   */
  setTabOrder(id: string, order: number): boolean
  /** 改写选项卡显示标题（专业 profile 可把「定义」改名为「编辑」）。 */
  setTabTitle(id: string, title: RibbonTabTitle): boolean
  /**
   * 启用 / 禁用选项卡头。返回是否命中该选项卡（未知 id 返回 `false`）。
   *
   * 禁用态：灰显、原生 `disabled`（点不动）、`aria-disabled="true"`。
   * 恢复时还原可点。**禁用当前激活页签会自动退到最近可用的页签**——否则
   * 用户停在一块已经不该看的面板上（结果过期时正是如此），功能区内容区
   * 会变成一页不该存在的按钮。
   */
  setTabEnabled(id: string, enabled: boolean): boolean
  /**
   * 订阅"选项卡集合发生变化"（注册 / 注销）。
   *
   * 为什么需要它：页签可能由**别的插件**在装配晚期才注册（钢结构 / 混凝土），
   * 而按"有没有结果"禁用页签的调用方在更早时就已同步过一次。没有这条通知，
   * 它只能靠定时重试猜注册时机——猜早了漏禁用，猜晚了白烧定时器。
   *
   * 返回取消订阅函数。销毁后订阅返回空操作。
   */
  onTabsChanged(listener: () => void): () => void
  /** 选项卡快照（按当前显示顺序）；`enabled` 与真实可点击状态同源。 */
  readonly tabs: readonly RibbonTab[]
  /** 折叠/展开内容区。 */
  setCollapsed(collapsed: boolean): void
  /** 当前选项卡 id（没有选项卡时为空串）。 */
  readonly activeTab: string
  /** 当前是否折叠。 */
  readonly collapsed: boolean
  /**
   * 重新计算所有命令的 enabled / disabledReason（选择变化、求解状态变化时调）。
   * 下拉命令还会重新求值 `options()` / `selected()` 并同步菜单内容。
   */
  refresh(): void
  /** 销毁：解绑 `Ctrl+F1` 与选项卡键盘监听，移除 DOM 与注入的样式。 */
  destroy(): void
}

/**
 * 下拉命令的 DOM 与缓存状态。
 *
 * `options` / `selected` / `optionsError` 是**最近一次 refresh() 求值**的结果：
 * 菜单打开期间不重复调用插件代码，避免鼠标移动/键盘导航时反复读数据源。
 */
interface DropdownControl {
  readonly wrapper: HTMLElement
  readonly button: HTMLButtonElement
  /** 按钮文字节点；与普通按钮一样由 `refresh()` 直接改。 */
  readonly label: HTMLElement
  readonly menu: HTMLElement
  /** 最近一次求值的候选项（已过滤掉畸形条目）。 */
  options: RibbonChoice[]
  selected: string | undefined
  /** `options()` 抛错时的一句话原因；`null` = 没出错。 */
  optionsError: string | null
  /** 已经告警过的 options() 错误：同一句错误只告警一次，不刷屏。 */
  optionsWarnedFor: string | null
  /** selected() 抛错的去重键。 */
  selectedWarnedFor: string | null
  open: boolean
  /** 键盘当前停留项（`↑/↓`），与鼠标 hover 无关。 */
  activeIndex: number
  items: HTMLButtonElement[]
  /** 关闭菜单时摘掉 document 级 pointerdown 监听。 */
  detachOutside: (() => void) | null
}

/** 注册到功能区里的一条命令（含解析后的归属与排序键）。 */
interface CommandEntry {
  readonly command: RibbonCommand
  /** 下拉命令的原始契约；普通按钮为 `null`。 */
  readonly dropdownSpec: RibbonDropdownCommand | null
  readonly id: string
  /** 按钮文字节点；`refresh()` 直接改它，不靠 querySelector。 */
  label: HTMLElement | null
  /**
   * 勾选槽节点；`null` = 命令没有声明 `checked`（或这是下拉命令）时**不渲染**。
   *
   * 槽与标签分开保存：`refresh()` 只改这两个节点的文字，绝不重建按钮。
   */
  check: HTMLElement | null
  /** 勾选态来源；`undefined` = 不渲染勾选槽。 */
  readonly checkedSource: (() => boolean) | undefined
  /** 勾选态求值失败是否已告警（同一个命令只告警一次，不随 refresh 刷屏）。 */
  checkedWarned: boolean
  /** 解析后的选项卡 id；选项卡被注销时会被改到最后一个选项卡。 */
  tab: string
  /** 分组稳定 id（分组键；不随语言变化）。 */
  readonly group: string
  /** 分组标题来源；`undefined` 表示退回 group id。 */
  readonly groupLabelSource: RibbonGroupLabel | undefined
  /** 占位说明来源；`undefined` 表示用兜底文案。 */
  readonly plannedSource: RibbonGroupLabel | undefined
  readonly order: number
  /** 只注册、不渲染（见 {@link RibbonCommand.hidden}）。 */
  readonly hidden: boolean
  /** 注册顺序：同 order 的稳定排序依据。 */
  readonly seq: number
  /** 当前渲染出来的按钮；命令所在选项卡还没激活过时为 `null`。 */
  button: HTMLButtonElement | null
  /** 当前渲染出来的下拉控件；普通按钮或尚未渲染时为 `null`。 */
  dropdown: DropdownControl | null
}

/** 一个选项卡的运行时状态。 */
interface TabEntry {
  readonly id: string
  /** 最近一次求值后的标题（`refresh()` 会刷新函数标题）。 */
  title: string
  /** 标题来源：函数在 `refresh()` 时重新求值；字符串保持不变。 */
  titleSource: RibbonTabTitle
  /** 可由 `setTabOrder()` 调整（仅当前 profile 的显示顺序）。 */
  order: number
  readonly seq: number
  /** 见 {@link RibbonTabSpec.keepEmpty}：命令清空后仍然显示。 */
  readonly keepEmpty: boolean
  /** 见 {@link RibbonTabSpec.empty}：无命令时的说明（同时让页签可见）。 */
  readonly empty: RibbonEmptyState | undefined
  readonly button: HTMLButtonElement
  readonly panel: HTMLElement
  /** 当前是否显示（有命令、keepEmpty 或 empty）；`syncTabVisibility()` 维护。 */
  visible: boolean
  /**
   * 是否可用（`setTabEnabled()` 维护）。
   *
   * 与 `visible` 分开：禁用页签仍然**存在**（用户要知道"这里有个结果页，
   * 但现在不能看"），只是不可点、灰显。空页签则是根本不存在。
   */
  enabled: boolean
}

/**
 * 一个已渲染分组的运行时状态。
 *
 * `renderAll()` 重建 DOM 后登记；`refresh()` 只改这两个节点的文字/aria，
 * 不重建分组——分组键是稳定 id，语言变化不影响成员归属。
 */
interface GroupEntry {
  /** 分组稳定 id（告警去重键）。 */
  readonly id: string
  /** 分组标题来源；`undefined` 时显示 id。 */
  readonly labelSource: RibbonGroupLabel | undefined
  /** 分组容器（`role="group"` 的 div），`aria-label` 要跟着标题一起变。 */
  readonly container: HTMLElement
  /** 底部的组标题节点。 */
  readonly label: HTMLElement
}

/**
 * 求值一个选项卡标题。
 *
 * 函数标题可能来自插件（JS，没有类型保证）。抛错或返回空时**回退到 id**：
 * 选项卡还在、还能点，工具里能看到是哪个 id 出了问题——比空白标签好定位。
 * 告警只在真的求值失败时打，不在每次 refresh 都打一遍（用 Set 去重）。
 */
function resolveTabTitle(
  source: RibbonTabTitle,
  id: string,
  warn: (message: string) => void,
  warned: Set<string>,
): string {
  if (typeof source === 'string') return source
  try {
    const text = source()
    if (typeof text === 'string' && text.trim() !== '') return text.trim()
  } catch (error) {
    if (!warned.has(id)) {
      warned.add(id)
      warn(t('bio-ui.ribbon.1', { p0: String(id), p1: String(describeError(error)) }))
    }
    return id
  }
  if (!warned.has(id)) {
    warned.add(id)
    warn(t('bio-ui.ribbon.2', { p0: String(id) }))
  }
  return id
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
    warn(t('bio-ui.ribbon.3', { p0: String(kind), p1: String(DEFAULT_ORDER) }))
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
    warn(t('bio-ui.ribbon.4', { p0: String(id) }))
  } catch (error) {
    warn(t('bio-ui.ribbon.5', { p0: String(id), p1: String(describeError(error)) }))
  }
  return id
}

/**
 * 求值一条命令的状态色（可选）。
 *
 * 与标题不同，tone 只影响配色：函数抛错/返回未知值一律按"无状态色"渲染，
 * 不让一个装饰性字段把按钮变成不可点。未知值不告警（它是插件侧的可选字段，
 * 不值得刷屏）；样式表只认五个已知值。
 */
function resolveTone(
  command: RibbonCommand,
  id: string,
  warn: (m: string) => void,
): RibbonTone | undefined {
  const source = command.tone
  if (source === undefined) return undefined
  const value: unknown = typeof source === 'function' ? source() : source
  if (value === 'ok' || value === 'warn' || value === 'error' || value === 'info' || value === 'muted') {
    return value
  }
  warn(t('bio-ui.ribbon.102', { p0: String(id) }))
  return undefined
}

/**
 * 求值一条命令的勾选态。
 *
 * 与 `resolveTitle` 的降级不同：**注册时不探**（标题函数抛错该拒注册，勾选态
 * 只是装饰，不能让一条命令因为状态函数坏了就整个注册失败）。求值时抛错或返回
 * 非布尔一律按"未勾选"渲染，并**只告警一次**——否则每次 refresh 都刷一条。
 */
function resolveChecked(entry: CommandEntry, warn: (message: string) => void): boolean {
  const source = entry.checkedSource
  if (source === undefined) return false
  try {
    const value: unknown = source()
    if (typeof value === 'boolean') return value
    if (!entry.checkedWarned) {
      entry.checkedWarned = true
      warn(t('bio-ui.ribbon.76', { p0: String(entry.id) }))
    }
    return false
  } catch (error) {
    if (!entry.checkedWarned) {
      entry.checkedWarned = true
      warn(
        t('bio-ui.ribbon.75', {
          p0: String(entry.id),
          p1: String(describeError(error)),
        }),
      )
    }
    return false
  }
}

/**
 * 求值一个分组标题。
 *
 * 与 `resolveTitle` 同一套降级：函数抛错/返回空时退回**分组 id**（界面里
 * 还能看到是哪一组）、告警按组 id 去重。返回空不能退回空串——分组标题
 * 位置会塌掉，用户会以为这一组没有命令。
 */
function resolveGroupLabel(
  source: RibbonGroupLabel | undefined,
  id: string,
  warn: (message: string) => void,
  warned: Set<string>,
): string {
  if (source === undefined) return id
  if (typeof source === 'string') return source
  try {
    const text = source()
    if (typeof text === 'string' && text.trim() !== '') return text.trim()
  } catch (error) {
    if (!warned.has(id)) {
      warned.add(id)
      warn(t('bio-ui.ribbon.66', { p0: String(id), p1: String(describeError(error)) }))
    }
    return id
  }
  if (!warned.has(id)) {
    warned.add(id)
    warn(t('bio-ui.ribbon.67', { p0: String(id) }))
  }
  return id
}

/** 取占位说明的当前文字；函数抛错/返回空时退回兜底文案。 */
function resolvePlanned(
  source: RibbonGroupLabel | undefined,
  warn: (message: string) => void,
  id: string,
): string {
  if (typeof source === 'string') return source
  if (source === undefined) return t('bio-ui.ribbon.27')
  try {
    const text = source()
    if (typeof text === 'string' && text.trim() !== '') return text.trim()
    warn(t('bio-ui.ribbon.73', { p0: String(id) }))
  } catch (error) {
    warn(t('bio-ui.ribbon.74', { p0: String(id), p1: String(describeError(error)) }))
  }
  return t('bio-ui.ribbon.27')
}

/**
 * `node` 是否在 `ancestor` 的子树里。
 *
 * 不用 `Node.contains`：测试替身没有它，而且这里只需要沿 `parentNode` 往上走
 * 的判定。`pointerdown` 的 target 可能是文本节点或 `null`（合成事件），
 * 所以两种形态都要接受并**返回 false** 而不是抛错。
 */
function isWithin(node: unknown, ancestor: unknown): boolean {
  let current: unknown = node
  // 防御循环：DOM 正常时 parentNode 链必然终止于 null；测试替身/手写节点
  // 若意外成环，不能让一次点击卡死界面。
  for (let depth = 0; depth < 10_000; depth += 1) {
    if (current === null || current === undefined || typeof current !== 'object') return false
    if (current === ancestor) return true
    // 断言说明：DOM 与测试替身都有 parentNode；这里按 unknown 读取，不存在时
    // 下一轮返回 false，不需要依赖具体节点类型。
    current = (current as { parentNode?: unknown }).parentNode
  }
  return false
}

/**
 * 校验并读出一条候选项；畸形条目**跳过并告警**，不让插件的一个坏条目
 * 把整个菜单变成空白。
 */
function readDropdownChoice(item: unknown, id: string, warn: (m: string) => void): RibbonChoice | null {
  if (item === null || typeof item !== 'object') {
    warn(t('bio-ui.ribbon.6', { p0: String(id) }))
    return null
  }
  // 断言说明：只读未知对象的两个字段，下面逐项做运行时类型检查。
  const value: unknown = (item as { value?: unknown }).value
  const label: unknown = (item as { label?: unknown }).label
  if (typeof value !== 'string' || value === '') {
    warn(t('bio-ui.ribbon.7', { p0: String(id) }))
    return null
  }
  if (typeof label !== 'string' || label.trim() === '') {
    warn(t('bio-ui.ribbon.8', { p0: String(id), p1: String(value) }))
    return null
  }
  return { value, label }
}

/** 运行时识别下拉命令；注册参数来自插件（JS），不能只信 TypeScript 注解。 */
function readDropdownSpec(
  command: RibbonCommand | RibbonDropdownCommand,
  warn: (m: string) => void,
): RibbonDropdownCommand | null {
  // 断言说明：`kind` 不在 RibbonCommand 上；先读未知字段判断形态，再决定是否
  // 按下拉契约访问选项/选中函数。字段值必须逐项运行时检查。
  const rawKind: unknown = (command as { kind?: unknown }).kind
  if (rawKind === undefined) return null
  if (rawKind !== 'dropdown') {
    warn(t('bio-ui.ribbon.9', { p0: String(command.id), p1: String(JSON.stringify(rawKind)) }))
    return null
  }
  const spec = command as RibbonDropdownCommand
  if (typeof spec.options !== 'function') {
    throw new Error(t('bio-ui.ribbon.10', { p0: String(command.id) }))
  }
  if (typeof spec.selected !== 'function') {
    throw new Error(t('bio-ui.ribbon.11', { p0: String(command.id) }))
  }
  if (typeof spec.select !== 'function') {
    throw new Error(t('bio-ui.ribbon.12', { p0: String(command.id) }))
  }
  return spec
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
    options.notify ?? ((message: string) => console.info(t('bio-ui.ribbon.13', { p0: String(message) })))

  // ── 文档与样式 ──────────────────────────────────────────────
  //
  // 文档优先取宿主注入的（外壳有自己的 `doc`，测试用替身）；没有注入时退回
  // 全局 `document`。不用"先建元素再取 ownerDocument"，因为根节点正是本函数
  // 要创建的——没有现成元素可借。
  const globalDocument: Document | undefined = (
    globalThis as { document?: Document }
  ).document
  const requestedDocument: Document | undefined = options.doc ?? globalDocument
  if (requestedDocument === undefined) {
    throw new Error(
      t('bio-ui.ribbon.14'),
    )
  }
  // 重新声明成非可选：下面的下拉辅助函数是嵌套函数声明，TypeScript 不会把
  // 外层 `if (x === undefined) throw` 的窄化带进函数体，这里用一个已窄化的
  // 别名避免在每一处都加非空断言。
  const doc: Document = requestedDocument

  // 功能区样式按文档只注入一次：多个 Ribbon 实例共用一份样式表。
  const disposeStyles = injectStylesOnce('bio-ui.ribbon', RIBBON_STYLES, { doc })

  const root = doc.createElement('div')
  root.className = 'bio-shell-ribbon'
  root.setAttribute('data-ribbon', 'shell')

  // ── 选项卡条 ────────────────────────────────────────────────
  const tabBar = doc.createElement('div')
  tabBar.className = 'bio-tab-bar bio-shell-ribbon-tabs'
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
  // 132px 的总高度）。中间列被左右栏挤窄时（1600 屏约 1040px），7 个选项卡
  // 的按钮组放不下，于是整条内容区横滚，而不是把按钮折成两行。
  body.className = 'bio-shell-ribbon-body bio-scroll-x'

  root.append(tabBar, body)

  // ── 状态 ────────────────────────────────────────────────────
  const tabs: TabEntry[] = []
  const commands = new Map<string, CommandEntry>()
  /**
   * 当前渲染出来的分组（按选项卡 × 组 id）。
   *
   * `refresh()` 靠它就地更新组标题；不保存它就只能在语言变化时 `renderAll()`
   * 重建整个功能区，那会丢焦点、丢下拉菜单，也会让"切语言"变重。
   */
  const renderedGroups: GroupEntry[] = []
  /** 组标题函数的告警去重：同一个组只告警一次，不随每次 refresh 刷屏。 */
  const warnedGroupLabels = new Set<string>()
  /** 空态标题/说明函数的告警去重（key 形如 `<tab>.empty.title`）。 */
  const warnedEmptyTexts = new Set<string>()
  let seq = 0
  let activeTab = ''
  /**
   * 持久化/默认选项卡（`options.defaultTab`）。它可能暂时还没有命令，
   * 等对应插件注册命令、选项卡变为可见后再自动激活——不能因为"启动瞬间
   * 还没命令"就把用户的记忆丢掉。
   */
  let preferredTab: string | null = null
  /**
   * 用户是否在当前会话里亲手点过选项卡。
   *
   * 装配期间命令是陆续注册的（宿主文件命令 → 插件命令），如果每次有新的
   * 非空选项卡就抢焦点，用户点过的页签会被抢走。没有用户选择时（且没有
   * 持久化偏好）按"第一个非空选项卡"自动落位，CAD profile 因此会落在
   * CAD「开始」页，而不是空的结构页。
   */
  let userPinned = false
  /**
   * 上一个激活页签（不是当前页）。
   *
   * 只服务"当前页签被禁用"这一种情况：用户停在结果页而结果刚过期时，
   * 把他送回刚才待过的那一页，比跳回第一个页签更接近他的上下文。
   */
  let previousActiveTab = ''
  let collapsed = options.collapsed === true
  let destroyed = false

  const emitState = (): void => {
    options.onStateChange?.({ tab: activeTab, collapsed })
  }

  const context = (): RibbonContext => ({ activeTab, notify })

  // ── 选项卡 ──────────────────────────────────────────────────
  const insertTab = (entry: TabEntry): void => {
    // **「文件」永远是第一页签**（所有 profile 一致）：
    // 它是宿主级入口（打开/保存/切换专业），用户找文件时视线固定扫最左；
    // 不能被插件用更小的 order 挤到后面（CAD 的「开始」曾 order=10 插到它前面）。
    if (entry.id === 'file') {
      tabs.splice(0, 0, entry)
      return
    }
    // 其余页签：order 小的在前；同 order 保持注册顺序；但至少排在「文件」之后。
    const start = tabs[0]?.id === 'file' ? 1 : 0
    let index = tabs.length
    for (let i = start; i < tabs.length; i += 1) {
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
    // 只放**可见**选项卡：空选项卡在 DOM 里也不存在（不是 CSS 隐藏），
    // 这样"cad-only 下没有建模/定义/荷载…"在 DOM 上就是事实。
    tabBar.textContent = ''
    if (brandLabel !== '') tabBar.append(brandEl)
    for (const tab of tabs) if (tab.visible) tabBar.append(tab.button)
    tabBar.append(collapseButton)
  }

  const updateActiveTabUi = (): void => {
    for (const tab of tabs) {
      const active = tab.id === activeTab
      tab.button.classList.toggle('is-active', active)
      tab.button.setAttribute('aria-selected', String(active))
      // 禁用页签不参与 Tab 键序（原生 disabled 也已经点不到）。
      tab.button.setAttribute('tabindex', active && tab.enabled ? '0' : '-1')
      tab.panel.hidden = !active
    }
  }

  /** 记录"从哪一页切走"，供禁用当前页时回退（只记不同且非空的两页）。 */
  const rememberPreviousTab = (next: string): void => {
    if (activeTab !== '' && activeTab !== next) previousActiveTab = activeTab
  }

  const applyCollapsed = (): void => {
    root.classList.toggle('is-collapsed', collapsed)
    body.hidden = collapsed
    body.setAttribute('aria-hidden', String(collapsed))
    collapseButton.textContent = collapsed ? '⌄' : '⌃'
    collapseButton.title = collapsed ? t('ribbon.expand') : t('ribbon.collapse')
    collapseButton.setAttribute('aria-expanded', String(!collapsed))
  }

  /** 该选项卡当前有没有命令（与 `keepEmpty` 一起决定是否显示）。 */
  const hasCommands = (tabId: string): boolean => {
    for (const entry of commands.values()) {
      if (entry.tab === tabId && !entry.hidden) return true
    }
    return false
  }

  /**
   * 重算每个选项卡的可见性，并把 DOM 同步到位。
   *
   * **空选项卡在 DOM 里不存在**（按钮不挂进选项卡条、面板不挂进内容区），
   * 不是用 CSS/`hidden` 藏起来：用户能看到两个功能区就是问题，验收也会直接
   * 数 `.bio-shell-ribbon-tab` 的文本——藏起来的节点同样会被数到。
   */
  const syncTabVisibility = (): void => {
    let changed = false
    for (const tab of tabs) {
      // `empty` 与 `keepEmpty` 都会让页签在无命令时保留：前者还要在面板里
      // 画说明文字（见 renderAll），后者是平台的常驻工具入口。
      const visible = tab.keepEmpty || tab.empty !== undefined || hasCommands(tab.id)
      if (tab.visible === visible) continue
      tab.visible = visible
      changed = true
      if (visible) {
        body.append(tab.panel)
      } else {
        tab.panel.remove()
      }
    }
    if (changed) syncTabBar()
  }

  /**
   * 选出应该激活的选项卡。
   *
   * 优先级：用户当前点着的（仍可见）→ 持久化偏好（可见后）→ 第一个**非空**
   * 选项卡 → 第一个可见选项卡（可能只是常驻的「工具」）。
   *
   * 第三档是关键：命令是逐条注册的，启动瞬间只有「工具」可见；随着命令到位，
   * 自动落到第一个真正有内容的页签（cad-only 下会是 CAD「开始」）。
   */
  const chooseActiveTab = (): string => {
    if (userPinned) {
      const pinned = tabs.find((tab) => tab.id === activeTab)
      if (pinned?.visible === true && pinned.enabled) return pinned.id
    }
    if (preferredTab !== null) {
      const preferred = tabs.find((tab) => tab.id === preferredTab)
      if (preferred?.visible === true && preferred.enabled) return preferred.id
    }
    const firstWithCommands = tabs.find((tab) => tab.visible && tab.enabled && hasCommands(tab.id))
    const firstVisible = firstWithCommands ?? tabs.find((tab) => tab.visible && tab.enabled)
    return firstVisible?.id ?? ''
  }

  /** 禁用当前页时退回哪一页：最近可用页 → 第一个有命令的可用页 → 第一个可用页。 */
  const fallbackTabId = (): string => {
    if (previousActiveTab !== '' && previousActiveTab !== activeTab) {
      const previous = tabs.find((tab) => tab.id === previousActiveTab)
      if (previous !== undefined && previous.visible && previous.enabled) return previous.id
    }
    return chooseActiveTab()
  }

  /** 让激活页跟上可见性变化；`emit` 在初始化阶段关掉，避免写回临时状态。 */
  const syncActiveTab = (emit = true): void => {
    const next = chooseActiveTab()
    const changed = next !== activeTab
    if (changed) rememberPreviousTab(next)
    activeTab = next
    updateActiveTabUi()
    if (changed && emit) emitState()
  }

  const makeTab = (spec: {
    id: string
    title: RibbonTabTitle
    order: number
    keepEmpty: boolean
    empty: RibbonEmptyState | undefined
  }): TabEntry => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'bio-tab bio-shell-ribbon-tab'
    button.dataset['tab'] = spec.id
    const tabWarnings = new Set<string>()
    const initialTitle = resolveTabTitle(spec.title, spec.id, warn, tabWarnings)
    button.textContent = initialTitle
    button.setAttribute('role', 'tab')
    // 与 `setTabEnabled()` 写入的值同源：可点的页签也显式声明 aria-disabled=false，
    // 读屏/检查脚本不需要把"没有这个属性"再解释一次。
    button.setAttribute('aria-disabled', 'false')
    button.addEventListener('click', () => setActiveTab(spec.id))
    // 双击选项卡 = 折叠/展开（Office/SAP2000 的习惯）
    button.addEventListener('dblclick', () => setCollapsed(!collapsed))

    const panel = doc.createElement('div')
    panel.className = 'bio-shell-ribbon-panel'
    panel.dataset['tab'] = spec.id
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-label', initialTitle)

    seq += 1
    const entry: TabEntry = {
      id: spec.id,
      title: initialTitle,
      titleSource: spec.title,
      order: spec.order,
      seq,
      keepEmpty: spec.keepEmpty,
      empty: spec.empty,
      button,
      panel,
      // 初始一律按不可见登记：命令要等注册后才到，由 syncTabVisibility() 定案。
      visible: false,
      enabled: true,
    }
    return entry
  }

  // 初始选项卡：先做合法性检查，坏值告警后跳过（宿主写错不该让外壳起不来）
  const initialTabs = new Map<string, TabEntry>()
  for (const rawTab of options.tabs) {
    const id = typeof rawTab?.id === 'string' ? rawTab.id.trim() : ''
    const rawTitle: unknown = rawTab?.title
    if (id === '' || (typeof rawTitle !== 'string' && typeof rawTitle !== 'function')) {
      warn(t('bio-ui.ribbon.16'))
      continue
    }
    if (typeof rawTitle === 'string' && rawTitle.trim() === '') {
      warn(t('bio-ui.ribbon.16'))
      continue
    }
    if (initialTabs.has(id)) {
      warn(t('bio-ui.ribbon.17', { p0: String(id) }))
      continue
    }
    const entry = makeTab({
      id,
      title: rawTitle as RibbonTabTitle,
      // 平台页签的固定槽位（文件 10 … 工具 1000）必须在这里生效，
      // 否则插件页签（编辑 15、曲线 85…）无法插进平台页签之间。
      order: readOrder(rawTab.order, warn, t('bio-ui.ribbon.62')),
      keepEmpty: rawTab.keepEmpty === true,
      empty: rawTab.empty,
    })
    initialTabs.set(id, entry)
    tabs.push(entry)
  }

  const requestedTab = options.defaultTab
  const requestedEntry =
    requestedTab === undefined ? undefined : initialTabs.get(requestedTab)
  if (requestedTab !== undefined && requestedEntry === undefined) {
    warn(
      t('bio-ui.ribbon.18', { p0: String(requestedTab) }) +
        t('bio-ui.ribbon.19'),
    )
  }
  // 持久化偏好先记下，不直接激活：启动瞬间它可能还没命令（不可见），
  // 等命令注册后由 syncActiveTab() 恢复。
  if (requestedEntry !== undefined) preferredTab = requestedEntry.id

  syncTabVisibility()
  // 即使一个可见选项卡都没有，选项卡条也要有品牌与折叠按钮——它们是平台
  // 机制，不该因为当前 profile 还没注册命令就消失。
  syncTabBar()
  // 初始激活不发 onStateChange：那会把"刚启动、命令还没注册完"的临时落位
  // 写回布局，下次启动反而记住一个中间态。
  syncActiveTab(false)
  applyCollapsed()

  // ── 按钮渲染 ────────────────────────────────────────────────

  /**
   * 下拉命令的可用性 / tooltip。
   *
   * 三条规则（与任务契约一致）：
   *  - 选项为空 → 禁用，原因优先用命令自己的 `disabledReason()`；
   *  - `options()` 抛错 → **保持可用**，tooltip 说明加载失败——"数据源坏了"
   *    不能让用户连原因都看不到；
   *  - 正常 → tooltip 报当前选中文字（按钮本身已经显示选中值，tooltip 只补充
   *    "这条命令是干什么的"）。
   */
  function evaluateDropdownState(entry: CommandEntry): ButtonState {
    const command = entry.command
    const ctx = context()
    const control = entry.dropdown
    const title = resolveTitle(command, entry.id, warn)

    // `control === null` 只会出现在渲染前的瞬时状态：先按"没有选项"禁用，
    // 等 `syncDropdown()` 拿到真实数据后会重算。
    const hasOptions = control !== null && control.options.length > 0
    const optionsError = control === null ? null : control.optionsError
    let disabled = !hasOptions && optionsError === null
    let reason: string | undefined

    if (typeof command.enabled === 'function') {
      try {
        if (command.enabled(ctx) === false) disabled = true
      } catch (error) {
        disabled = true
        reason = t('bio-ui.ribbon.30', { p0: String(describeError(error)) })
        warn(t('bio-ui.ribbon.31', { p0: String(entry.id), p1: String(describeError(error)) }))
      }
    }

    if (disabled) {
      if (reason === undefined && typeof command.disabledReason === 'function') {
        try {
          const custom = command.disabledReason(ctx)
          if (typeof custom === 'string' && custom.trim() !== '') reason = custom
        } catch (error) {
          warn(
            t('bio-ui.ribbon.32', { p0: String(entry.id), p1: String(describeError(error)) }),
          )
        }
      }
      if (reason === undefined) {
        reason =
          optionsError === null
            ? '没有可选项'
            : t('bio-ui.ribbon.38', { p0: String(optionsError) })
      }
      return { disabled: true, tooltip: reason }
    }

    if (optionsError !== null) {
      return { disabled: false, tooltip: t('bio-ui.ribbon.24', { p0: String(title), p1: String(optionsError) }) }
    }

    const selected = control?.selected
    const selectedLabel =
      control?.options.find((choice) => choice.value === selected)?.label ??
      (selected !== undefined && selected !== '' ? selected : t('bio-ui.ribbon.25'))
    return { disabled: false, tooltip: t('bio-ui.ribbon.26', { p0: String(title), p1: String(selectedLabel) }) }
  }

  const evaluate = (entry: CommandEntry): ButtonState => {
    const command = entry.command
    const ctx = context()

    // 下拉命令和按钮的"能不能点"是两套判定：没有 run 并不代表占位。
    if (entry.dropdownSpec !== null) return evaluateDropdownState(entry)

    // 没有 run 一律按占位处理（planned 未定义也占位）：禁用但不隐藏
    if (typeof command.run !== 'function') {
      const note = resolvePlanned(entry.plannedSource, warn, entry.id)
      let tooltip = t('bio-ui.ribbon.28', { p0: String(note) })
      if (command.shortcut !== undefined && command.shortcut.trim() !== '') {
        tooltip += t('bio-ui.ribbon.29', { p0: String(command.shortcut) })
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
        reason = t('bio-ui.ribbon.30', { p0: String(describeError(error)) })
        warn(t('bio-ui.ribbon.31', { p0: String(entry.id), p1: String(describeError(error)) }))
      }
    }
    if (disabled && reason === undefined && typeof command.disabledReason === 'function') {
      try {
        const custom = command.disabledReason(ctx)
        if (typeof custom === 'string' && custom.trim() !== '') reason = custom
      } catch (error) {
        warn(
          t('bio-ui.ribbon.32', { p0: String(entry.id), p1: String(describeError(error)) }),
        )
      }
    }

    const shortcut =
      command.shortcut !== undefined && command.shortcut.trim() !== ''
        ? `（${command.shortcut}）`
        : ''
    // 用法提示插在标题与快捷键之间：CAD 命令的 hint 就是"这一步该点哪里"，
    // 丢了它按钮只能靠图标猜。字符串来自插件，非字符串按没有提示处理。
    const hint =
      typeof command.hint === 'string' && command.hint.trim() !== ''
        ? `（${command.hint.trim()}）`
        : ''
    const tooltip = disabled
      ? (reason ?? t('bio-ui.ribbon.33', { p0: String(resolveTitle(command, entry.id, warn)) }))
      : `${resolveTitle(command, entry.id, warn)}${hint}${shortcut}`
    return { disabled, tooltip }
  }

  const applyButtonState = (entry: CommandEntry, button: HTMLButtonElement): void => {
    const state = evaluate(entry)
    button.classList.toggle('is-disabled', state.disabled)
    button.setAttribute('aria-disabled', String(state.disabled))
    button.title = state.tooltip
    // 状态色：写在 dataset 上，CSS 用 `[data-tone=...]` 取主题变量。
    // 没有 tone 时删掉属性，避免命令从"有状态"退回普通按钮时留着旧颜色。
    const tone = resolveTone(entry.command, entry.id, warn)
    if (tone === undefined) delete button.dataset['tone']
    else button.dataset['tone'] = tone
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
      const message = t('bio-ui.ribbon.34', { p0: String(entry.command.title), p1: String(describeError(error)) })
      // 命令抛错是明确失败：红色，不要和普通"已执行"混成绿色。
      notify(message, 'error')
      console.error(`[bio-ui] ${message}`)
    }
    // onCommand 是"点击出口"：执行失败也算点击过（埋点/测试需要看到这一次）
    options.onCommand?.(entry.command)
  }

  // ── 下拉命令 ────────────────────────────────────────────────
  //
  // 菜单挂在 `document.body` 上而不是按钮旁边：功能区内容区是
  // `overflow: hidden`（.bio-shell-ribbon-body / .bio-shell-ribbon-items），
  // 绝对定位在按钮下方的子元素会被裁掉，菜单根本看不见。挂到 body 后按
  // `getBoundingClientRect()` 算页面坐标，并用 document 级 pointerdown 关闭。
  // 这与视口右键菜单的 window pointerdown 是同一套思路：只在自己打开时挂监听，
  // 关闭即摘，不与对话框/其它菜单抢事件。

  /** 菜单的挂载点：优先 body；测试替身没有 body 时退回功能区根节点。 */
  function dropdownHost(): HTMLElement {
    return doc.body ?? root
  }

  /** 重新向命令求值候选项与选中值；错误只告警一次。 */
  function syncDropdownOptions(entry: CommandEntry, control: DropdownControl): void {
    const spec = entry.dropdownSpec
    if (spec === null) return

    let raw: unknown
    let error: string | null = null
    try {
      raw = spec.options()
    } catch (caught) {
      error = describeError(caught)
    }

    const choices: RibbonChoice[] = []
    if (error === null && !Array.isArray(raw)) error = t('bio-ui.ribbon.35')
    if (error === null) {
      for (const item of raw as readonly unknown[]) {
        const choice = readDropdownChoice(item, entry.id, warn)
        if (choice !== null) choices.push(choice)
      }
    }

    if (error !== null) {
      if (control.optionsWarnedFor !== error) {
        warn(t('bio-ui.ribbon.36', { p0: String(entry.id), p1: String(error) }))
        control.optionsWarnedFor = error
      }
    } else {
      control.optionsWarnedFor = null
    }
    control.options = choices
    control.optionsError = error

    let selected: string | undefined
    try {
      const rawSelected: unknown = spec.selected()
      if (typeof rawSelected === 'string' && rawSelected !== '') selected = rawSelected
    } catch (caught) {
      const message = describeError(caught)
      if (control.selectedWarnedFor !== message) {
        warn(t('bio-ui.ribbon.37', { p0: String(entry.id), p1: String(message) }))
        control.selectedWarnedFor = message
      }
    }
    if (selected !== undefined) control.selectedWarnedFor = null
    control.selected = selected
  }

  /**
   * 按钮文字：优先显示选中项标签；选中值不在候选项里时显示原始值
   * （数据正在换代的瞬间，宁可显示旧工况名，也不要假装"未选择"）。
   */
  function dropdownText(entry: CommandEntry, control: DropdownControl): string {
    const selected = control.selected
    if (selected !== undefined) {
      const found = control.options.find((choice) => choice.value === selected)
      return found === undefined ? selected : found.label
    }
    return resolveTitle(entry.command, entry.id, warn)
  }

  /** refresh / 打开菜单前重算一次下拉状态（标签、可用性、已打开的菜单）。 */
  function syncDropdown(entry: CommandEntry): void {
    const control = entry.dropdown
    if (control === null || entry.dropdownSpec === null) return
    syncDropdownOptions(entry, control)

    const text = dropdownText(entry, control)
    if (control.label.textContent !== text) control.label.textContent = text

    if (control.open) {
      // 选项从"有"变成"没有"（例如结果过期）：菜单位置已经没意义，关掉，
      // 让 tooltip 的禁用原因承担解释。选项加载失败则保留菜单显示错误。
      if (control.options.length === 0 && control.optionsError === null) {
        closeDropdown(entry, false)
      } else {
        rebuildMenu(entry, false)
      }
    }
    applyButtonState(entry, control.button)
  }

  /** 菜单定位：绝对定位在按钮下方（页面坐标，随页面滚动仍贴着按钮）。 */
  function placeDropdown(entry: CommandEntry): void {
    const control = entry.dropdown
    if (control === null) return
    const menuStyle = control.menu.style
    menuStyle.position = 'absolute'
    menuStyle.zIndex = String(DROPDOWN_Z_INDEX)
    // 测试替身没有布局：拿不到 rect 时保留 CSS 默认定位（菜单仍可交互）。
    if (typeof control.button.getBoundingClientRect !== 'function') return
    const rect = control.button.getBoundingClientRect()
    // 测试替身没有 defaultView（运行时是 undefined，类型上是 Window | null）：
    // 两种空值都按滚动量 0 处理。
    const view = doc.defaultView
    const scrollX =
      view !== null && view !== undefined && Number.isFinite(view.scrollX) ? view.scrollX : 0
    const scrollY =
      view !== null && view !== undefined && Number.isFinite(view.scrollY) ? view.scrollY : 0
    menuStyle.left = `${Math.round(rect.left + scrollX)}px`
    menuStyle.top = `${Math.round(rect.bottom + scrollY)}px`
    if (rect.width > 0) menuStyle.minWidth = `${Math.round(rect.width)}px`
  }

  /** 键盘焦点项：只改 class 与 activeIndex，不依赖 document.activeElement。 */
  function setActiveItem(entry: CommandEntry, index: number): void {
    const control = entry.dropdown
    if (control === null) return
    control.activeIndex = index
    for (let position = 0; position < control.items.length; position += 1) {
      control.items[position]?.classList.toggle('is-active', position === index)
    }
  }

  /** `↑/↓`：在候选项之间循环；焦点跟着走（真 DOM 里键盘用户看得见）。 */
  function moveActiveItem(entry: CommandEntry, step: number): void {
    const control = entry.dropdown
    if (control === null || control.items.length === 0) return
    const total = control.items.length
    const current = control.activeIndex < 0 ? (step > 0 ? -1 : 0) : control.activeIndex
    const next = (current + step + total) % total
    setActiveItem(entry, next)
    const item = control.items[next]
    if (item !== undefined && typeof item.focus === 'function') item.focus()
  }

  /** 重建菜单内容：正常选项 / 空提示 / 加载失败三态。 */
  function rebuildMenu(entry: CommandEntry, focus: boolean): void {
    const control = entry.dropdown
    if (control === null) return
    control.menu.textContent = ''
    control.items = []

    if (control.optionsError !== null) {
      const error = doc.createElement('div')
      error.className = 'bio-shell-ribbon-menu-error'
      error.setAttribute('role', 'alert')
      error.textContent = t('bio-ui.ribbon.38', { p0: String(control.optionsError) })
      control.menu.append(error)
      setActiveItem(entry, -1)
      return
    }

    if (control.options.length === 0) {
      const empty = doc.createElement('div')
      empty.className = 'bio-shell-ribbon-menu-empty'
      empty.textContent = t('bio-ui.ribbon.39')
      control.menu.append(empty)
      setActiveItem(entry, -1)
      return
    }

    const selectedIndex = control.options.findIndex(
      (choice) => choice.value === control.selected,
    )
    control.options.forEach((choice, index) => {
      const item = doc.createElement('button')
      item.type = 'button'
      item.className = 'bio-shell-ribbon-menu-item'
      item.dataset['value'] = choice.value
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(index === selectedIndex))
      if (index === selectedIndex) item.classList.add('is-selected')
      item.textContent = choice.label
      item.addEventListener('click', (event) => {
        // 菜单项的 click 不该冒泡到功能区/文档的其它点击处理
        event.stopPropagation?.()
        chooseDropdown(entry, index)
      })
      control.menu.append(item)
      control.items.push(item)
    })

    const initial = selectedIndex >= 0 ? selectedIndex : 0
    setActiveItem(entry, initial)
    if (focus) {
      const item = control.items[initial]
      if (item !== undefined && typeof item.focus === 'function') item.focus()
    }
  }

  /** 关闭菜单并摘掉外面监听；`restoreFocus` 用于键盘关闭后焦点回到按钮。 */
  function closeDropdown(entry: CommandEntry, restoreFocus: boolean): void {
    const control = entry.dropdown
    if (control === null || !control.open) return
    control.open = false
    control.button.setAttribute('aria-expanded', 'false')
    control.wrapper.classList.remove('is-open')
    control.menu.remove()
    control.menu.hidden = true
    if (control.detachOutside !== null) {
      control.detachOutside()
      control.detachOutside = null
    }
    if (restoreFocus && typeof control.button.focus === 'function') control.button.focus()
  }

  function closeAllDropdowns(except: CommandEntry | null): void {
    for (const entry of commands.values()) {
      if (entry === except) continue
      if (entry.dropdown !== null) closeDropdown(entry, false)
    }
  }

  function openDropdown(entry: CommandEntry): void {
    const control = entry.dropdown
    if (control === null) return
    control.open = true
    control.button.setAttribute('aria-expanded', 'true')
    control.wrapper.classList.add('is-open')
    rebuildMenu(entry, true)
    control.menu.hidden = false
    control.menu.remove()
    dropdownHost().append(control.menu)
    placeDropdown(entry)

    // 菜单自身与按钮内部的 pointerdown 不关闭；其余任何地方按下都关闭。
    // 用捕获阶段：对话框/右键菜单若也监听 pointerdown，下拉先关闭即可，
    // 不调用 stopPropagation，冲突面最小。
    const onPointerDown = (event: Event): void => {
      if (isWithin(event.target, control.menu)) return
      if (isWithin(event.target, control.wrapper)) return
      closeDropdown(entry, false)
    }
    doc.addEventListener('pointerdown', onPointerDown, true)
    control.detachOutside = () => doc.removeEventListener('pointerdown', onPointerDown, true)
  }

  function chooseDropdown(entry: CommandEntry, index: number): void {
    const control = entry.dropdown
    const spec = entry.dropdownSpec
    if (control === null || spec === null) return
    const option = control.options[index]
    if (option === undefined) return
    // 先关菜单再回调：`select()` 很可能触发 refresh()（重画按钮），
    // 菜单留在 DOM 上会和新按钮的定位/状态打架。
    closeDropdown(entry, true)
    try {
      spec.select(option.value)
    } catch (error) {
      const message = t('bio-ui.ribbon.40', { p0: String(resolveTitle(entry.command, entry.id, warn)), p1: String(describeError(error)) })
      notify(message, 'error')
      console.error(`[bio-ui] ${message}`)
    }
    // 与按钮命令同一个"执行出口"：埋点/测试能看到这一次选择
    options.onCommand?.(entry.command)
  }

  function toggleDropdown(entry: CommandEntry): void {
    const control = entry.dropdown
    if (control === null) return
    if (control.open) {
      closeDropdown(entry, true)
      return
    }
    // 点击时再求值一次：宿主不一定在数据变化后调 refresh()，用户点开菜单
    // 看到的就是当下真实选项（与右键菜单同一取舍）。
    syncDropdown(entry)
    if (evaluate(entry).disabled) return
    closeAllDropdowns(entry)
    openDropdown(entry)
  }

  /** 创建下拉命令的 DOM（wrapper + button + 悬浮菜单）；状态由调用方接管。 */
  function createDropdown(entry: CommandEntry): DropdownControl {
    const command = entry.command
    const size: RibbonButtonSize = command.size === 'small' ? 'small' : 'large'

    const wrapper = doc.createElement('div')
    wrapper.className = 'bio-shell-ribbon-dropdown'

    const button = doc.createElement('button')
    button.type = 'button'
    button.className = `bio-shell-ribbon-button is-${size} is-dropdown`
    button.dataset['command'] = entry.id
    button.setAttribute('role', 'button')
    button.setAttribute('aria-haspopup', 'listbox')
    button.setAttribute('aria-expanded', 'false')

    const label = doc.createElement('span')
    label.className = 'bio-shell-ribbon-title bio-ribbon-label'

    const caret = doc.createElement('span')
    caret.className = 'bio-shell-ribbon-caret'
    caret.textContent = '▾'

    // 下拉按钮**不**做"首个字当图标"的回退：`工况 / 组合` 会渲染成 `工` +
    // 选中值，读起来像文字被截断（实测截图确认）。没有图标就只放文字 + ▾。
    if (command.icon !== undefined && command.icon.trim() !== '') {
      const icon = doc.createElement('span')
      icon.className = 'bio-shell-ribbon-icon'
      // 图标串由插件提供：白名单净化后才允许进 innerHTML（P324 A6）。
      const clean = sanitizeSvgIcon(command.icon)
      if (clean !== '') {
        icon.classList.add('bio-shell-ribbon-icon-svg')
        icon.innerHTML = clean
      } else {
        icon.setAttribute('aria-hidden', 'true')
      }
      button.append(icon)
    }
    caret.setAttribute('aria-hidden', 'true')

    button.append(label, caret)

    const menu = doc.createElement('div')
    menu.className = 'bio-shell-ribbon-menu'
    menu.setAttribute('role', 'listbox')
    menu.hidden = true

    const control: DropdownControl = {
      wrapper,
      button,
      label,
      menu,
      options: [],
      selected: undefined,
      optionsError: null,
      optionsWarnedFor: null,
      selectedWarnedFor: null,
      open: false,
      activeIndex: -1,
      items: [],
      detachOutside: null,
    }

    button.addEventListener('click', () => toggleDropdown(entry))
    button.addEventListener('keydown', (event) => {
      const key = event.key
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault()
        if (!control.open) toggleDropdown(entry)
        return
      }
      if (key === 'Escape' && control.open) {
        event.preventDefault()
        closeDropdown(entry, true)
      }
    })

    menu.addEventListener('keydown', (event) => {
      const key = event.key
      if (key === 'Escape') {
        event.preventDefault()
        closeDropdown(entry, true)
        return
      }
      if (key === 'Enter') {
        event.preventDefault()
        if (control.activeIndex >= 0) chooseDropdown(entry, control.activeIndex)
        return
      }
      if (key === 'ArrowDown') {
        event.preventDefault()
        moveActiveItem(entry, 1)
        return
      }
      if (key === 'ArrowUp') {
        event.preventDefault()
        moveActiveItem(entry, -1)
      }
    })

    wrapper.append(button)
    return control
  }

  /** 渲染一条命令：普通按钮或下拉 wrapper。 */
  const createCommandNode = (entry: CommandEntry): HTMLElement => {
    if (entry.dropdownSpec !== null) {
      const control = createDropdown(entry)
      entry.dropdown = control
      entry.button = control.button
      // 先接管 entry.dropdown 再求值，否则可用性判定会看到"没有控件"
      syncDropdown(entry)
      return control.wrapper
    }
    const button = createButton(entry)
    entry.button = button
    return button
  }

  /**
   * 求值勾选态并同步到槽：只切 `is-on` class（CSS 画圆点），不写文字。
   *
   * 槽本身仍是 `aria-hidden` 的纯装饰；开关语义交给按钮的 `aria-pressed`，
   * 读屏才能听到"已按下/未按下"。只在真的变化时写 DOM（refresh 很频繁）。
   */
  const syncCheck = (entry: CommandEntry, button: HTMLButtonElement, check: HTMLElement): void => {
    const on = resolveChecked(entry, warn)
    check.classList.toggle('is-on', on)
    const pressed = on ? 'true' : 'false'
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed)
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
      // 白名单重建而不是原样 innerHTML：script/on*/foreignObject 等一律拒绝，
      // 非法图标退化为首字（P324 A6）。
      applySvgIcon(icon, command.icon, firstChar(resolveTitle(command, entry.id, warn)))
    } else {
      icon.classList.add('bio-shell-ribbon-icon-text')
      icon.textContent = firstChar(resolveTitle(command, entry.id, warn))
      icon.setAttribute('aria-hidden', 'true')
    }

    const title = doc.createElement('span')
    // `bio-ribbon-label` 是勾选槽契约里的标签钩子；`bio-shell-ribbon-title`
    // 是既有样式/插件查询用的类名，两者都保留（改类名会打断 CSS 与插件）。
    title.className = 'bio-shell-ribbon-title bio-ribbon-label'
    title.textContent = resolveTitle(command, entry.id, warn)

    entry.label = title
    if (entry.checkedSource === undefined) {
      button.append(icon, title)
    } else {
      // 勾选槽：声明了 checked 才渲染。槽宽固定（见 RIBBON_STYLES），所以
      // 勾选态切换不会改变按钮宽度——这正是"点击不让整组按钮位移"的关键。
      // DOM 顺序是**槽 → 图标 → 文字**：圆点（CSS 画的 6px 实心点）出现在
      // 图标左侧/之前，而不是夹在图标与文字之间。
      const check = doc.createElement('span')
      check.className = 'bio-ribbon-check'
      check.setAttribute('aria-hidden', 'true')
      entry.check = check
      button.append(check, icon, title)
      syncCheck(entry, button, check)
    }
    button.addEventListener('click', () => handleClick(entry))
    applyButtonState(entry, button)
    return button
  }

  /**
   * 一个选项卡内按**稳定分组 id**聚簇；组顺序取组内最小 order，同 order 按 id。
   *
   * 用 id 而不是显示名做键：切语言后标题会变，若按标题聚簇，同一组会被拆成
   * 两组（新标题一组、还没刷新的旧标题一组）。按 id 聚簇时标题只是显示文本，
   * 组数在切换语言前后必然一致。
   */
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

  /**
   * 画一个空态页的内容：标题 + 说明，角色是 `note`。
   *
   * 标题/说明支持函数（切语言后可经 `renderAll()` 重新求值）；求值失败时
   * `resolveTabTitle` 回退到 key，至少能在 DOM 里定位是哪一页。
   */
  const createEmptyState = (tab: TabEntry): HTMLElement => {
    const empty = tab.empty
    const container = doc.createElement('div')
    container.className = 'bio-shell-ribbon-empty'
    container.dataset['tab'] = tab.id
    container.setAttribute('role', 'note')
    if (empty?.title !== undefined) {
      const title = doc.createElement('div')
      title.className = 'bio-shell-ribbon-empty-title'
      title.textContent = resolveTabTitle(
        empty.title,
        `${tab.id}.empty.title`,
        warn,
        warnedEmptyTexts,
      )
      container.append(title)
    }
    if (empty?.hint !== undefined) {
      const hint = doc.createElement('div')
      hint.className = 'bio-shell-ribbon-empty-hint'
      hint.textContent = resolveTabTitle(
        empty.hint,
        `${tab.id}.empty.hint`,
        warn,
        warnedEmptyTexts,
      )
      container.append(hint)
    }
    return container
  }

  const renderAll = (): void => {
    // 旧按钮/菜单全部作废：重建后 map 里只能指向当前 DOM。
    // 菜单先关闭（摘 document 监听、移出 body），否则重排后它会悬在旧按钮位置。
    for (const entry of commands.values()) {
      if (entry.dropdown !== null) closeDropdown(entry, false)
      entry.button = null
      entry.label = null
      entry.check = null
      entry.dropdown = null
    }
    // 分组节点也是重建的：旧登记一并作废，refresh() 不能再去改已摘掉的节点。
    renderedGroups.length = 0
    for (const tab of tabs) {
      const entries = [...commands.values()]
        .filter((entry) => entry.tab === tab.id && !entry.hidden)
        .sort((a, b) => a.order - b.order || a.seq - b.seq)
      tab.panel.textContent = ''
      for (const groupEntries of orderedGroups(entries)) {
        const first = groupEntries[0]
        if (first === undefined) continue
        const groupLabel = resolveGroupLabel(
          first.groupLabelSource,
          first.group,
          warn,
          warnedGroupLabels,
        )
        const group = doc.createElement('div')
        group.className = 'bio-shell-ribbon-group'
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', groupLabel)

        const items = doc.createElement('div')
        items.className = 'bio-shell-ribbon-items'
        for (const entry of groupEntries) {
          // 下拉命令有自己的 wrapper（按钮 + 悬浮菜单）；普通命令仍是裸按钮。
          items.append(createCommandNode(entry))
        }

        const label = doc.createElement('div')
        label.className = 'bio-shell-ribbon-group-label'
        label.textContent = groupLabel

        group.append(items, label)
        tab.panel.append(group)
        renderedGroups.push({
          id: first.group,
          labelSource: first.groupLabelSource,
          container: group,
          label,
        })
      }
      // 空态页：没有一条命令，但声明了 `empty`。这里放**说明文字**，
      // 不放禁用假按钮——假按钮会让用户以为"已经能点，只是权限不够"。
      if (entries.length === 0 && tab.empty !== undefined) {
        tab.panel.append(createEmptyState(tab))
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
    // 只在**可见且可用**的选项卡之间循环：空选项卡不渲染；禁用页签虽然还在
    // 选项卡条上，但键盘不能停在一个点不动的页上。
    const visibleTabs = tabs.filter((tab) => tab.visible && tab.enabled)
    if (visibleTabs.length === 0) return
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    const currentIndex = visibleTabs.findIndex((tab) => tab.id === activeTab)
    const step = keyboard.key === 'ArrowRight' ? 1 : -1
    const nextIndex = (Math.max(0, currentIndex) + step + visibleTabs.length) % visibleTabs.length
    const next = visibleTabs[nextIndex]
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
      warn(t('bio-ui.ribbon.41', { p0: String(id) }))
      return
    }
    if (!target.visible) {
      // 没有命令的选项卡在界面上不存在；API 切过去只会得到一页空白，
      // 明确告警并保持原页签。
      warn(t('bio-ui.ribbon.78', { p0: String(id) }))
      return
    }
    if (!target.enabled) {
      // 可见但被禁用（结果过期等）：页签还在，点它不该打开一页不该看的内容。
      warn(t('bio-ui.ribbon.79', { p0: String(id) }))
      return
    }
    userPinned = true
    preferredTab = null
    rememberPreviousTab(id)
    activeTab = id
    updateActiveTabUi()
    // 命令的 enabled()/disabledReason() 可能依赖当前选项卡（例如"显示荷载"
    // 只在结果/视图里可用），切换后立即重算，不等调用方 refresh()
    refresh()
    emitState()
  }

  const setTabOrder = (id: string, order: number): boolean => {
    if (destroyed || !Number.isFinite(order)) return false
    const target = tabs.find((tab) => tab.id === id)
    if (target === undefined) return false
    target.order = order
    tabs.sort((a, b) => a.order - b.order || a.seq - b.seq)
    syncTabBar()
    return true
  }

  const setTabTitle = (id: string, title: RibbonTabTitle): boolean => {
    if (destroyed) return false
    const target = tabs.find((tab) => tab.id === id)
    if (target === undefined) return false
    target.titleSource = title
    target.title = resolveTabTitle(title, id, warn, new Set<string>())
    target.button.textContent = target.title
    return true
  }

  const setTabEnabled = (id: string, enabled: boolean): boolean => {
    if (destroyed) return false
    const target = tabs.find((tab) => tab.id === id)
    if (target === undefined) return false
    const next = enabled === true
    if (target.enabled === next) return true
    target.enabled = next
    // 原生 disabled 同时负责"点不动"与 CSS 的灰显（`.bio-tab:disabled`）；
    // aria-disabled 给读屏，"命中"与"被禁用"从此可区分。
    target.button.disabled = !next
    target.button.classList.toggle('is-disabled', !next)
    target.button.setAttribute('aria-disabled', String(!next))
    if (!next) {
      if (activeTab === id) {
        // 当前页被禁用：内容区留在这一页等于展示一份不该看的按钮。退回最近
        // 可用页；没有则退回第一个可用页。`refresh()` 让新页的命令状态立即
        // 按当前上下文重算。
        activeTab = fallbackTabId()
        // 回退到的是"上一页/第一个可用页"，不是用户主动点选的新页；
        // 但留在这一页是明确结果，后续自动落位不应把用户再挪走。
        userPinned = activeTab !== ''
        preferredTab = null
        updateActiveTabUi()
        refresh()
        emitState()
      }
      return true
    }
    // 恢复：页签重新可点。若此刻没有任何激活页（所有页签都被禁用过），
    // 自动落位到第一个可用页，而不是停在空内容区。
    updateActiveTabUi()
    if (activeTab === '') syncActiveTab()
    return true
  }

  const setCollapsed = (next: boolean): void => {
    if (destroyed) return
    const value = next === true
    if (value === collapsed) return
    collapsed = value
    applyCollapsed()
    // 折叠会把内容区整块隐藏：下拉菜单挂在 body 上不会跟着消失，
    // 所以必须显式关闭，否则会留在画布上。
    if (collapsed) closeAllDropdowns(null)
    emitState()
  }

  const registerCommand = (command: RibbonCommand | RibbonDropdownCommand): () => void => {
    if (destroyed) throw new Error(t('bio-ui.ribbon.42'))

    // 参数来自插件（JS），逐个字段检查而不是信任 TypeScript 注解
    if (typeof command !== 'object' || command === null) {
      throw new Error(t('bio-ui.ribbon.43'))
    }
    const rawId: unknown = command.id
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      throw new Error(t('bio-ui.ribbon.44'))
    }
    const id = normalizeNamespacedId(rawId, { kind: t('bio-ui.ribbon.45'), warn })
    const rawTitle: unknown = command.title
    const titleIsFunction = typeof rawTitle === 'function'
    if (titleIsFunction) {
      // 先探一次：注册时就报错，而不是等用户看到空白按钮
      try {
        const probe = (rawTitle as () => unknown)()
        if (typeof probe !== 'string' || probe.trim() === '') {
          throw new Error(t('bio-ui.ribbon.46'))
        }
      } catch (error) {
        throw new Error(t('bio-ui.ribbon.47', { p0: String(id), p1: String(describeError(error)) }))
      }
    } else if (typeof rawTitle !== 'string' || rawTitle.trim() === '') {
      throw new Error(t('bio-ui.ribbon.48', { p0: String(id) }))
    }
    const group = typeof command.group === 'string' ? command.group.trim() : ''
    if (group === '') {
      throw new Error(t('bio-ui.ribbon.49', { p0: String(id) }))
    }
    // groupLabel 可选；给了就必须可用。函数在注册时**探一次**只为早报错，
    // 不保存求值结果——保存结果正是"模块加载时冻结语言"的老 bug。
    let groupLabelSource: RibbonGroupLabel | undefined
    const rawGroupLabel: unknown = command.groupLabel
    if (rawGroupLabel !== undefined) {
      if (typeof rawGroupLabel === 'string') {
        const trimmed = rawGroupLabel.trim()
        if (trimmed === '') throw new Error(t('bio-ui.ribbon.68', { p0: String(id) }))
        groupLabelSource = trimmed
      } else if (typeof rawGroupLabel === 'function') {
        try {
          const probe = (rawGroupLabel as () => unknown)()
          if (typeof probe !== 'string' || probe.trim() === '') {
            throw new Error(t('bio-ui.ribbon.69'))
          }
        } catch (error) {
          throw new Error(
            t('bio-ui.ribbon.70', { p0: String(id), p1: String(describeError(error)) }),
          )
        }
        groupLabelSource = rawGroupLabel as () => string
      } else {
        throw new Error(t('bio-ui.ribbon.68', { p0: String(id) }))
      }
    }
    let plannedSource: RibbonGroupLabel | undefined
    const rawPlanned: unknown = command.planned
    if (rawPlanned !== undefined) {
      if (typeof rawPlanned === 'string') {
        const trimmed = rawPlanned.trim()
        if (trimmed !== '') plannedSource = trimmed
      } else if (typeof rawPlanned === 'function') {
        try {
          const probe = (rawPlanned as () => unknown)()
          if (typeof probe !== 'string' || probe.trim() === '') {
            throw new Error(t('bio-ui.ribbon.69'))
          }
        } catch (error) {
          throw new Error(
            t('bio-ui.ribbon.71', { p0: String(id), p1: String(describeError(error)) }),
          )
        }
        plannedSource = rawPlanned as () => string
      } else {
        throw new Error(t('bio-ui.ribbon.72', { p0: String(id) }))
      }
    }
    if (commands.has(id)) {
      throw new Error(t('bio-ui.ribbon.50', { p0: String(id) }))
    }

    // 下拉命令的要求比按钮多（options/selected/select 三个函数），注册时就检查：
    // 等用户点开菜单才 TypeError 太晚，而且那时界面里已经有一个假按钮。
    const dropdownSpec = readDropdownSpec(command, warn)

    // 勾选态：**不探一次**（与 title/groupLabel 的 fail-fast 相反）。勾选只是
    // 状态装饰，函数坏了应该降级为"未勾选"并告警，而不是让整条 Ribbon 起不来。
    // 下拉命令不支持：它的文字是选中值，槽会与选中值抢位置。
    let checkedSource: (() => boolean) | undefined
    const rawChecked: unknown = command.checked
    if (rawChecked !== undefined) {
      if (typeof rawChecked !== 'function') {
        warn(t('bio-ui.ribbon.76', { p0: String(id) }))
      } else if (dropdownSpec !== null) {
        warn(t('bio-ui.ribbon.77', { p0: String(id) }))
      } else {
        checkedSource = rawChecked as () => boolean
      }
    }

    // 未知选项卡不静默丢弃：告警后放到最后一个选项卡，命令仍然可见可排查
    const requested = typeof command.tab === 'string' ? command.tab.trim() : ''
    let tabId: string | null = tabs.some((tab) => tab.id === requested) ? requested : null
    if (tabId === null) {
      const last = tabs[tabs.length - 1]
      if (last === undefined) {
        warn(
          t('bio-ui.ribbon.51', { p0: String(id) }) +
            t('bio-ui.ribbon.52'),
        )
        return () => {}
      }
      warn(
        t('bio-ui.ribbon.53', { p0: String(id), p1: String(JSON.stringify(requested)) }) +
          t('bio-ui.ribbon.54', { p0: String(last.title) }),
      )
      tabId = last.id
    }

    const rawSize: unknown = command.size
    let size: RibbonButtonSize = 'large'
    if (rawSize !== undefined) {
      if (rawSize === 'large' || rawSize === 'small') size = rawSize
      else warn(t('bio-ui.ribbon.55', { p0: String(id), p1: String(String(rawSize)) }))
    }

    seq += 1
    const normalized: RibbonCommand = {
      ...command,
      id,
      title: titleIsFunction ? (rawTitle as () => string) : (rawTitle as string).trim(),
      group,
      ...(groupLabelSource === undefined ? {} : { groupLabel: groupLabelSource }),
      ...(plannedSource === undefined
        ? {}
        : { planned: plannedSource }),
      ...(size === command.size ? {} : { size }),
    }
    const entry: CommandEntry = {
      command: normalized,
      dropdownSpec,
      id,
      label: null,
      check: null,
      checkedSource,
      checkedWarned: false,
      tab: tabId,
      group,
      groupLabelSource,
      plannedSource,
      order: readOrder(command.order, warn, t('bio-ui.ribbon.56', { p0: String(id) })),
      hidden: command.hidden === true,
      seq,
      button: null,
      dropdown: null,
    }
    commands.set(id, entry)
    renderAll()
    // 新命令可能让一个原本隐藏的选项卡出现；没有用户选择时自动落位到
    // "第一个有内容的选项卡"（CAD profile 的「开始」页就是这样出现的）。
    syncTabVisibility()
    syncActiveTab()

    return () => {
      if (commands.get(id) !== entry) return
      commands.delete(id)
      renderAll()
      syncTabVisibility()
      syncActiveTab()
    }
  }

  /** 选项卡集合变化的订阅者（见 `RibbonApi.onTabsChanged`）。 */
  const tabsChangedListeners = new Set<() => void>()
  const notifyTabsChanged = (): void => {
    for (const listener of [...tabsChangedListeners]) {
      try {
        listener()
      } catch (error) {
        // 订阅者自己的异常不能打断页签注册（注册方是无辜的）。
        warn(`ribbon.onTabsChanged 订阅者抛异常：${String(error)}`)
      }
    }
  }

  const registerTab = (tab: RibbonTabSpec): (() => void) => {
    if (destroyed) throw new Error(t('bio-ui.ribbon.57'))
    if (typeof tab !== 'object' || tab === null) {
      throw new Error(t('bio-ui.ribbon.58'))
    }
    const rawId: unknown = tab.id
    const rawTitle: unknown = tab.title
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      throw new Error(t('bio-ui.ribbon.59'))
    }
    if (
      (typeof rawTitle !== 'string' && typeof rawTitle !== 'function') ||
      (typeof rawTitle === 'string' && rawTitle.trim() === '')
    ) {
      throw new Error(t('bio-ui.ribbon.60', { p0: String(rawId) }))
    }
    const id = rawId.trim()
    const titleSource = rawTitle as RibbonTabTitle
    if (tabs.some((candidate) => candidate.id === id)) {
      throw new Error(t('bio-ui.ribbon.61', { p0: String(id) }))
    }
    const entry = makeTab({
      id,
      title: titleSource,
      order: readOrder(tab.order, warn, t('bio-ui.ribbon.62')),
      keepEmpty: tab.keepEmpty === true,
      empty: tab.empty,
    })
    insertTab(entry)
    // 面板不在这里直接挂：新选项卡通常还没有命令，等 syncTabVisibility()
    // 判定可见后再挂（keepEmpty 的选项卡会立刻挂上）。
    renderAll()
    syncTabVisibility()
    syncActiveTab()
    notifyTabsChanged()

    return () => {
      const index = tabs.indexOf(entry)
      if (index < 0) return
      tabs.splice(index, 1)
      entry.button.remove()
      entry.panel.remove()
      syncTabBar()
      notifyTabsChanged()

      // 选项卡没了，它的命令不能"静默消失"：改挂到最后一个选项卡并告警
      const fallback = tabs[tabs.length - 1]
      for (const command of commands.values()) {
        if (command.tab !== id) continue
        if (fallback === undefined) {
          warn(
            t('bio-ui.ribbon.63', { p0: String(id) }) +
              t('bio-ui.ribbon.64', { p0: String(command.id) }),
          )
          continue
        }
        command.tab = fallback.id
        warn(
          t('bio-ui.ribbon.65', { p0: String(id), p1: String(command.id), p2: String(fallback.title) }),
        )
      }
      renderAll()
      syncTabVisibility()
      syncActiveTab()
    }
  }

  const refresh = (): void => {
    if (destroyed) return
    // 任务要求"refresh() 时重算空选项卡"：命令可能在别处被注销/注册，
    // 这里兜底同步一次可见性与激活页（只在真的变化时改 DOM/发状态）。
    syncTabVisibility()
    syncActiveTab()
    // 选项卡标题也是界面文案（语言切换后要变）。只在真的求值出不同文字时
    // 才写 DOM——refresh 会被求解/选择变化频繁调用。
    for (const tab of tabs) {
      if (typeof tab.titleSource !== 'function') continue
      const next = resolveTabTitle(tab.titleSource, tab.id, warn, new Set<string>())
      if (tab.title === next) continue
      tab.title = next
      tab.button.textContent = next
      tab.panel.setAttribute('aria-label', next)
    }
    applyCollapsed()
    // 分组标题（函数）在这里重新求值：语言切换只改显示文本，**不重排分组**，
    // 组 id 没变、成员归属不变，组数也就不会变。只在文字真的变了才写 DOM。
    for (const rendered of renderedGroups) {
      const next = resolveGroupLabel(rendered.labelSource, rendered.id, warn, warnedGroupLabels)
      if (rendered.label.textContent === next) continue
      rendered.label.textContent = next
      rendered.container.setAttribute('aria-label', next)
    }
    for (const entry of commands.values()) {
      // 下拉命令：refresh 重新求值 options()/selected()（工况会随求解变化），
      // 标签与可用性都在 syncDropdown() 里一次算完。
      if (entry.dropdownSpec !== null) {
        if (entry.dropdown !== null) syncDropdown(entry)
        continue
      }
      const button = entry.button
      if (button === null) continue
      // 动态标题（"显示模式：点线"）与勾选槽都在这里生效：只在文字真的变了
      // 才写 DOM，避免每次 refresh 都触发布局。**不重建按钮**——勾选只切槽的
      // `is-on` class（圆点由 CSS 画），槽宽恒定，按钮宽度不变。
      const next = resolveTitle(entry.command, entry.id, warn)
      const label = entry.label
      if (label !== null && label.textContent !== next) label.textContent = next
      const check = entry.check
      if (check !== null) syncCheck(entry, button, check)
      applyButtonState(entry, button)
    }
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    // 菜单在 body 上：先关闭（摘 document pointerdown、移出 DOM）。
    closeAllDropdowns(null)
    doc.removeEventListener('keydown', onDocumentKeyDown)
    tabBar.removeEventListener('keydown', onTabBarKeyDown)
    commands.clear()
    tabs.length = 0
    root.remove()
    disposeStyles?.()
  }

  renderAll()

  return {
    root,
    registerCommand,
    registerTab,
    setActiveTab,
    setTabOrder,
    setTabTitle,
    setTabEnabled,
    onTabsChanged: (listener: () => void): (() => void) => {
      if (typeof listener !== 'function') {
        throw new Error('ribbon.onTabsChanged 需要函数订阅者。')
      }
      if (destroyed) return () => {}
      tabsChangedListeners.add(listener)
      return () => {
        tabsChangedListeners.delete(listener)
      }
    },
    setCollapsed,
    get tabs() {
      return tabs.map((tab) => ({
        id: tab.id,
        title: tab.title,
        enabled: tab.enabled,
      }))
    },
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
  /* 28（选项卡）+ **104**（内容）；折叠后 28。
   *
   * 内容区从 90 加到 94（P302 再为滚动条加到 104）的原因：组名文字原来**贴着面板下边缘**
   * （实测 label.bottom === panel.bottom，底部 padding = 0）。加 4px 底部
   * 留白，按钮尺寸与组名↔按钮的 4px 间隙都不变。 */
  height: 132px;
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
  padding: 0 8px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--bio-ribbon-line);
  background: var(--bio-ribbon-panel-bg);
  /* 窄屏（≤ ~560px）时 8–10 个选项卡放不下：**选项卡条自己横滚**，而不是
   * 把后面的页签裁掉。旧实现是 \`overflow: hidden\`，实测 560px 下「工具」
   * 被裁到视口外、无法点击（折叠按钮也被挤出屏幕）——"看不见 = 不存在"。
   * 与内容区的 \`.bio-scroll-x\` 同一套口径：细滚动条、只在真的溢出时出现。 */
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  overscroll-behavior-x: contain;
}

/* 标签的度量/激活态由 bio-ui styles.ts 的 .bio-tab 统一给；这里只保留
 * 功能区自己的横向排布（不参与压缩，窄屏由选项卡条横滚）。 */
.bio-shell-ribbon-tab {
  flex: none;
}

/* 品牌字标：选项卡条最左侧（Office 的"产品名 + 选项卡"）。
 * 只有宿主传了 title 才渲染这个元素；没传时选项卡条从 8px padding 开始，
 * 不留任何空白块。 */
.bio-shell-ribbon-brand {
  flex: none;
  align-self: flex-end;
  display: flex;
  align-items: center;
  /* 与 .bio-tab 同高：选项卡条内容盒 27px（含 1px 下边框），标签 28px
   * 贴着 flex-end 会向上溢出 1px；品牌字标必须用同一高度/同一基线，
   * 否则会像"字标往下掉了 3px"。 */
  height: 28px;
  box-sizing: border-box;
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
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-ribbon-muted);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  /* 选项卡条横滚时把折叠按钮**钉在右缘**：它是常驻控件，不能随着页签滚走。
   * 用 sticky 而不是绝对定位——绝对定位会脱离 flex 流、在窄屏盖住最后一个
   * 页签；sticky 仍占位，滚动时只做"贴边"。底色必须不透明，否则页签会从
   * 按钮底下透出来。 */
  position: sticky;
  right: 0;
  z-index: 1;
  background: var(--bio-ribbon-panel-bg);
}

.bio-shell-ribbon-collapse:hover {
  color: var(--bio-ribbon-text);
  border-color: var(--bio-ribbon-line);
}

/* ── 内容区（104px） ───────────────────────────────────────── */

.bio-shell-ribbon-body {
  flex: 1 1 auto;
  height: 104px;
  display: flex;
  align-items: stretch;
  gap: 0;
  /* 垂直分配：3（上）+ 70（按钮）+ 4（间隙）+ 12（组名）+ 4（下留白）+ 1 = 94，
   * 再为横向滚动条留 10px（P302）：94 + 10 = 104。
   *
   * 底部 4px 不是装饰：实测组名 label.bottom === panel.bottom 时文字直接压在
   * 面板下边缘上。滚动条出现时会从内容区底部吃掉约 8px；若内容区仍是 94，
   * 第三个小按钮/组名会被裁掉。加高 10px 后滚动条只占留白，列仍保持 70px
   * 高、3 个 22px 小按钮一列。 */
  padding: 3px 8px 4px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--bio-ribbon-line);
  overflow: hidden;
}

/* 横向滚动（能力标记见 ribbon.ts 的 \`bio-scroll-x\`）。
 *
 * 功能区通宽，但窄窗口或命令很多时按钮组仍可能放不下。这里让**整条内容区
 * 横滚**，而不是把分组折到第二行——分组换行会把 104px 的内容区撑高，
 * 破坏 28 + 104 / 折叠 28 的高度契约。组内的小按钮换的是**列**（列优先
 * 布局），不改变高度，所以横滚与多列并不冲突：列数收窄了内容宽，仍放不下
 * 的极端情况继续横滚。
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
   * 允许压缩时 flex 会挤窄分组；列优先布局里列宽是跨轴，挤窄后会裁掉右侧
   * 的列（.bio-shell-ribbon-items 是 overflow: hidden）——那正是要避免的
   * "看不见 = 不存在"。 */
  flex: 0 0 auto;
}

.bio-shell-ribbon-panel[hidden] {
  display: none;
}

/* 空态页（例如 CAD「注释」）：面板里只有说明，没有按钮。
 *
 * 高度与分组内容区一致（70 + 4 + 12），让空态页和普通页切换时功能区不跳；
 * 最大宽度限制在 720px，长说明在宽屏上也不会横贯整条功能区。 */
.bio-shell-ribbon-empty {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  box-sizing: border-box;
  min-height: 86px;
  max-width: 720px;
  padding: 0 18px;
  white-space: normal;
}

.bio-shell-ribbon-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bio-ribbon-text);
}

.bio-shell-ribbon-empty-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--bio-ribbon-muted);
}

.bio-shell-ribbon-group {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  justify-content: space-between;
  /* 4px 是组名与按钮之间的最小间隙（设计上 4–6px）；104px 内容区算得下，
   * 不会把功能区撑高。 */
  gap: 4px;
  /* 左右 10px：组名文字离组边界/分组分隔线至少 10px，不再贴线 */
  padding: 0 10px;
  border-right: 1px solid var(--bio-ribbon-line);
  min-width: 0;
  /* 组宽由**列数**决定：\`flex: 0 0 auto\` 让组按内容（各列的最大按钮宽之和）
   * 取宽——只有 1 个小按钮的组就只有按钮宽，不会留下"三行高的空列"；
   * 大按钮组仍是 56 + 留白，与改前一致。 */
}

.bio-shell-ribbon-group:first-child {
  /* 首组左侧也画分隔线：否则内容区左沿是第一组的内容，视觉上功能区没有起点。
   * 高度由组的 stretch 高度决定，与组间 border-right 同高同色。 */
  border-left: 1px solid var(--bio-ribbon-line);
}

.bio-shell-ribbon-items {
  display: flex;
  /* 小按钮**列优先**排布（Office 风格）：纵向堆叠，一列放不下就向右换列。
   *
   * 70 = 22 × 3 + 2 × 2：小按钮高 22px、间距 2px，恰好 3 个一列；第 4 个
   * 落到下一列。大按钮高 70，自己占满一整列。这样结果页的视图按钮不再
   * 一行铺开，而是收成几列，整条内容区明显变窄。
   *
   * 只能用 \`flex-direction: column\` + \`flex-wrap: wrap\` 做"按列换行"：
   * 在 column 方向 \`align-content\` 是**水平**分布（分列），不能拿它做垂直
   * 对齐，否则按钮会被上下撕开。垂直堆叠由默认 \`justify-content: flex-start\`
   * 负责（从顶部开始）。
   *
   * 列数由内容自然决定、组宽随列数增长（.bio-shell-ribbon-group 是
   * \`flex: 0 0 auto\`），所以窄组不会被拉宽；放不下时仍由整条内容区横滚
   * （见 .bio-scroll-x），**不会**折到第二行。 */
  flex-direction: column;
  flex-wrap: wrap;
  /* 列在左侧依次排开，不把列宽拉伸；70px 是硬高度，列布局只发生在它内部 */
  align-content: flex-start;
  gap: 2px;
  height: 70px;
  overflow: hidden;
}

/* 分组标签贴在底部（11px）：AutoCAD/SAP2000 的显著记号。
 * 高度 12px（不是 14px）：把省下的 2px 给"按钮↔组名"的 4px 间隙，
 * 保证 70 + 4 + 12 + 3(上) + 4(下) + 1(分隔线) = 94px（内容区 104px，含 10px 滚动条余量）的契约不变。 */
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
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-ribbon-text);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
  /* 触屏 / 长按：按钮要能被"按住拖动 ≠ 双击放大"，同时不阻断横向滚动。
   * \`manipulation\` = 允许 pan/scroll、去掉双击缩放；\`callout: none\` 关掉
   * iOS 长按弹出的链接/文本菜单（功能区没有可选的文字，弹菜单只会打断操作）。 */
  touch-action: manipulation;
  -webkit-touch-callout: none;
  /* 22 / 70 是**含边框**的外沿高度，也是列布局的排版单位：content-box 会把
   * 小按钮变成 24、三个一列的 22 × 3 + 2 × 2 = 70 就不再成立。Chromium 的
   * 表单控件默认就是 border-box，这里写死是为了别的浏览器也一致。 */
  box-sizing: border-box;
}

/* 大按钮：56×70，图标 22px 在上、文字 12px 在下。
 *
 * 列优先布局里主轴是纵向，\`flex-basis\` 因此作用在**高度**上：必须写 70
 * 而不是 56——写 56 会把按钮压成 56 高、留下 12px 空列。56 是宽度（跨轴），
 * 用 width 显式声明，避免被拉伸或被 flex-basis 误当成高度。 */
.bio-shell-ribbon-button.is-large {
  flex: 0 0 70px;
  width: 56px;
  height: 70px;
  flex-direction: column;
  gap: 4px;
  padding: 2px;
  /* 大按钮的勾选槽绝对定位到图标左上角（见 .bio-ribbon-check）：56×70 的
   * 空间已经被"图标 22 + 间隙 + 文字"占满，再加一行会把标签挤出按钮。 */
  position: relative;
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

/* 小按钮：图标 + 文字横排，高 22px。
 *
 * 22 是为了列布局特意从 24 降下来的：22 × 3 + 2 × 2 = 70，三个一列正好填满
 * 70px 的列高。24 时 3 个要 76px，只能两个一列——省下的宽度有限，反而多出
 * 更多列。高度含边框（见 .bio-shell-ribbon-button 的 box-sizing），所以
 * 浏览器量到的 offsetHeight 就是 22。 */
.bio-shell-ribbon-button.is-small {
  flex: 0 0 auto;
  height: 22px;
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

/* 勾选槽：**恒定占位**，只切圆点可见性、不换宽度。
 *
 * 宽度必须是 1em（不是内容宽度、不是 0）：小按钮宽度自适应，槽宽一旦随
 * 勾选态变化，点击就会让本按钮甚至整组按钮位移——这正是 p60 修复要消灭的问题。
 * 槽在 DOM 里位于**图标之前**（check → icon → title），圆点因此出现在图标左侧。
 *
 * 圆点用 CSS 的 ::before 画（6px 圆、border-radius:50%），不用 ✓/● 字形：
 * 字形大小随字体与回退字体变化，CSS 圆在任何字体下都是 6px。未勾选时
 * opacity:0——槽仍占满同样的 1em，所以宽度不变。 */
.bio-ribbon-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1em;
  text-align: center;
  color: var(--bio-ribbon-accent);
}

.bio-ribbon-check::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--bio-ribbon-accent);
  opacity: 0;
}

.bio-ribbon-check.is-on::before {
  opacity: 1;
}

/* 大按钮（56×70）没有多余的高度：勾选槽改为绝对定位在**图标左上角**。
 * 绝对定位不参与 flex 排版，标签的 max-width: 52px 预算不会被压缩，
 * 因此不会出现“弯矩…”那种截断。6px 圆点在 1em 槽里居中，视觉上先于图标。 */
.bio-shell-ribbon-button.is-large .bio-ribbon-check {
  position: absolute;
  top: 2px;
  left: 8px;
  height: 1em;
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

/* 状态色按钮：左侧 3px 色条 + 图标/文字同色（只用于"求解状态"这类胶囊）。
 *
 * 用 inset box-shadow 而不是 border-left：小按钮高度固定 22px，改边框会改变
 * 盒模型宽度、让同组按钮位移。tone 由命令在 refresh() 时重新求值。 */
.bio-shell-ribbon-button[data-tone] {
  background: color-mix(in srgb, var(--bio-tone) 12%, transparent);
  box-shadow: inset 3px 0 0 var(--bio-tone);
  color: var(--bio-tone);
}

.bio-shell-ribbon-button[data-tone] .bio-shell-ribbon-icon {
  color: var(--bio-tone);
}

.bio-shell-ribbon-button[data-tone="ok"] { --bio-tone: var(--bio-ok, #5dd39e); }
.bio-shell-ribbon-button[data-tone="warn"] { --bio-tone: var(--bio-warn, #ffb454); }
.bio-shell-ribbon-button[data-tone="error"] { --bio-tone: var(--bio-error, #ff6b6b); }
.bio-shell-ribbon-button[data-tone="info"] { --bio-tone: var(--bio-accent, #4cc2ff); }
.bio-shell-ribbon-button[data-tone="muted"] { --bio-tone: var(--bio-muted, #7d8b9a); }

.bio-shell-ribbon-button[data-tone]:hover:not(.is-disabled) {
  background: color-mix(in srgb, var(--bio-tone) 22%, transparent);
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

/* ── 下拉命令（文字 + ▾） ─────────────────────────────────── */

.bio-shell-ribbon-dropdown {
  flex: 0 0 auto;
  display: flex;
  align-items: stretch;
  /* 高度**跟随内部按钮**：小按钮 22px → wrapper 也是 22px，在列布局里与裸
   * 小按钮完全一样参与"3 个一列"的堆叠。这里不写死 22px：将来若出现大按钮
   * 下拉（70px），写死会把按钮压扁；auto 高度两种尺寸都对。 */
}

.bio-shell-ribbon-button.is-dropdown.is-small {
  /* 选中值可能很长（"基本组合 · 组合"）：小按钮给一个上限，太长的文字省略，
   * 完整选中值在 tooltip 与菜单里。 */
  max-width: 180px;
}

.bio-shell-ribbon-button.is-dropdown .bio-shell-ribbon-title {
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-shell-ribbon-caret {
  flex: none;
  margin-left: 2px;
  font-size: 9px;
  line-height: 1;
  color: var(--bio-ribbon-muted);
}

.bio-shell-ribbon-dropdown.is-open .bio-shell-ribbon-caret {
  color: var(--bio-ribbon-accent);
}

/* 菜单挂在 document.body 上（功能区内容区 overflow:hidden 会裁掉它），
 * 所以这里只能用带兜底值的颜色变量：body 不是 .bio-shell-ribbon 的后代，
 * 拿不到功能区自己定义的那组 --bio-ribbon-*。 */
.bio-shell-ribbon-menu {
  position: absolute;
  /* 高于功能区内容区，低于对话框（DIALOG_Z_INDEX = 40）：对话框打开时
   * 下拉菜单不该盖在遮罩上。 */
  z-index: 30;
  min-width: 120px;
  max-width: 320px;
  /* 选项过多时菜单内部滚动（任务要求 ~320px） */
  max-height: 320px;
  overflow-y: auto;
  padding: 4px;
  box-sizing: border-box;
  background: var(--bio-panel, #161d26);
  border: 1px solid var(--bio-line, #26313d);
  border-radius: var(--bio-radius-md);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45);
  color: var(--bio-text, #d8e2ec);
  font: inherit;
}

.bio-shell-ribbon-menu[hidden] {
  display: none;
}

.bio-shell-ribbon-menu-item {
  display: block;
  width: 100%;
  padding: 5px 10px;
  border: none;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.bio-shell-ribbon-menu-item.is-active,
.bio-shell-ribbon-menu-item:hover {
  background: var(--bio-sel, #17384a);
}

.bio-shell-ribbon-menu-item.is-selected {
  color: var(--bio-accent, #4cc2ff);
}

.bio-shell-ribbon-menu-item:focus-visible {
  outline: 1px solid var(--bio-accent, #4cc2ff);
  outline-offset: -1px;
}

/* 选项加载失败 / 没有选项：菜单里说明原因，而不是弹一个空框 */
.bio-shell-ribbon-menu-error,
.bio-shell-ribbon-menu-empty {
  padding: 6px 10px;
  max-width: 280px;
  font-size: 12px;
  line-height: 1.45;
  white-space: normal;
}

.bio-shell-ribbon-menu-error {
  color: #e6c98f;
}

.bio-shell-ribbon-menu-empty {
  color: var(--bio-muted, #7d8b9a);
}
`
