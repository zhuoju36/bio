/**
 * UI 外壳的契约。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * L5 分为三层，本文件定义的是**机制层**——它不知道"专业"是什么：
 * 它只知道有工作区、有槽位、有面板、有区域、有设置分区。
 *
 * 布局（设计稿 `docs/ui-mockups/01-main.html`）：
 *
 * ```
 * ┌───────────────────────────────────────────────────┐
 * │ top（功能区；选项卡 28px + 内容 104px，可折叠成 28px）│
 * ├──────────┬────────────────────────┬──────────────┤
 * │ left     │        main            │    right     │
 * │ 结构树    │        画布（3D）        │ 属性/分析/结果 │
 * │          ├────────────────────────┤              │
 * │ 通高      │ bottom（表格，默认展开）  │ 通高          │
 * │          ├────────────────────────┤              │
 * │          │ ai（38px 输入条，常驻）   │              │
 * ├──────────┴────────────────────────┴──────────────┤
 * │ status（26px，通宽）                                │
 * └───────────────────────────────────────────────────┘
 * ```
 *
 * 也就是三行：**通宽顶部槽位（功能区）/ 三栏工作行 / 通宽状态栏**。左/右栏在
 * 中间那一行里通高（从功能区下沿到状态栏上沿），画布/底栏/AI 条收在中间列。
 *
 * 槽位是**外壳与插件之间唯一的布局契约**；面板内部长什么样，外壳不管。
 * 面板之间也不直接互相引用：宿主面板声明区域（`regions`），别的插件用
 * {@link RegionContribution} 往里挂贡献，外壳负责时序与卸载。
 */

import type { ConfigDescribe } from '@building-in-one/bio-core'

import type { ConfigFormHandle, ConfigFormOptions } from './config-form.ts'
import type { LocaleStore } from './i18n.ts'
import type { UiPrimitives } from './primitives.ts'
import type { MessageDialogApi } from './message-dialogs.ts'
import type { ShellLayoutStore } from './layout.ts'
import type { Ribbon, RibbonCommand, RibbonTabSpec } from './ribbon.ts'
import type { ThemeService, ThemeStore } from './theme.ts'

/**
 * 面板可以放进哪个槽位。
 *
 * | 槽位     | 语义                          | 默认尺寸 | 可折叠 |
 * |----------|-------------------------------|----------|--------|
 * | `top`    | 平台功能区（Ribbon 的唯一宿主） | 由功能区自身决定（展开 132px / 折叠 28px） | 否（功能区自带折叠按钮） |
 * | `left`   | 项目浏览器/结构树（顶部还有工作区/设置） | 280px，可拖 240–360 | 是 |
 * | `main`   | 画布（3D 视口）                | 自适应    | 否     |
 * | `right`  | 属性 / 分析 / 结果（默认三段堆叠） | 312px，可拖 260–460 | 是 |
 * | `bottom` | 表格（构件/结果/校验/消息）      | 148px，可拖 90–360  | 是（默认展开） |
 * | `ai`     | 自然语言输入条                 | 38px    | 否（常驻） |
 *
 * 折叠快捷键：`[` 左栏、`]` 右栏、`F9` 左栏、`F11` 右栏、`F10` 底栏
 * （`F5` 留给"求解"，外壳不绑定）。`[`/`]` 在输入框/可编辑区里不抢键。
 *
 * 几条布局约定：
 *
 *  - `top` 是**平台功能区专用**槽位：外壳启动时内部登记唯一的面板
 *    `platform.ribbon`，把功能区挂进它的 body。插件**不能**向 `top` 注册面板
 *    （`registerPanel` 会明确报错）——功能区是全局命名的平台部件，必须始终
 *    可见，不能被某个插件切走。`top` 不画槽位头、不参与堆叠，也不参与
 *    F9/F10/F11 折叠与拖拽（功能区自己有折叠按钮）。
 *  - `left` 顶部只有一个平台顶行（工作区下拉、设置/收起按钮），下面是面板；
 *    品牌字标与副标题不在左栏：`ShellOptions.title` 画在功能区选项卡条最左，
 *    副标题只做它的 tooltip。多个 left 面板由活动栏（`icon` + 标题）切换，
 *    同一时刻只显示一个。
 *  - `left`/`right`/`bottom` 没有面板时自动隐藏，不留空条；
 *    `bottom` 默认展开（折叠状态持久化）。左/右栏折叠时整列宽度归零并
 *    `display: none`，中间列扩展到全宽。
 *  - `ai` 槽只有 38px 高、外壳不画标签栏（同一时刻只显示一个 AI 面板）；
 *    展开的会话抽屉/提案卡由 AI 面板用 `position: fixed` 画出来（槽位
 *    `overflow: hidden`，普通子元素溢出会被裁剪），外壳在**中列**里把它
 *    改锚为 `position: absolute`（`bottom` = AI 条高度），所以浮层只覆盖
 *    中间列，不压左/右栏。
 *  - `main` 常显；`main` 只有一个面板时不画标签栏。
 */
export type SlotId = 'top' | 'left' | 'main' | 'right' | 'bottom' | 'ai'

/**
 * 槽位布局。
 *
 * - `tabs`（默认）：同一时刻只显示一个面板，槽位头是标签栏；
 * - `stack`：槽位里的**分组**各占一段、纵向堆叠、全部可见；段标题可折叠，
 *   组内多个面板时显示组内第一个，其余用段标题旁的下拉切换。
 *
 * 为什么右栏需要 `stack`：设计稿（`docs/ui-mockups/01-main.html`）里
 * "属性 / 分析 / 结果"是同屏三段的——"改参数 → F5 → 看结果"这条回路
 * 不能靠在标签之间来回切。`left`/`bottom` 没有这个需求，默认仍是 `tabs`。
 *
 * 面板**不感知**布局模式：它只管往容器里渲染，外壳决定容器放在标签页里
 * 还是叠在某个分区里。所以同一份面板实现两种模式都能用。
 */
export type SlotLayout = 'tabs' | 'stack'

/** 工作区：一个可打开的项目。 */
export interface WorkspaceInfo {
  readonly id: string
  readonly name: string
  /** 副标题，例如算例说明。 */
  readonly description?: string
}

/**
 * 区域贡献拿到的上下文。
 *
 * 每次挂载/重挂时生成一份快照；`data` 是宿主面板通过
 * {@link PanelContext.setData} 提供的数据（例如"当前结果"）。
 */
export interface RegionContext {
  /** 当前工作区 id；未选择时为 `null`。 */
  readonly workspaceId: string | null
  /** 宿主面板可选提供的数据（例如当前结果、当前选择）。 */
  readonly data: unknown
}

/**
 * 向一个已声明（或尚未声明）的区域挂一块界面。
 *
 * ## 契约
 *
 * - `id` 必须是 `<plugin-id>.<name>`（见 `namespace.ts`）；重复注册抛错。
 * - `to` 是**区域名**，由宿主面板在自己 `PanelDescriptor.regions` 里声明。
 *   谁先谁后都行：贡献先注册就排队，宿主声明区域时立刻挂载。
 * - `order` 小的在前，同 `order` 按 `id` 字典序（缺省 100）。
 * - `render` 在区域容器里渲染，**必须返回卸载函数**（释放事件订阅、RAF、
 *   WebGL 上下文……）。外壳在宿主面板卸载时统一调用它。
 * - 宿主调用 `context.setData()` 时，外壳会**卸载并重挂**该区域内的所有贡献，
 *   `render` 会以新 `data` 重新调用。因此贡献者**不要依赖跨 setData 存在的
 *   内部 DOM 状态**（需要保活的状态放到插件自己的 store 里）。
 */
export interface RegionContribution {
  /** 区域名，必须与某个宿主面板声明的 `regions` 一致（可以晚于本贡献声明）。 */
  readonly to: string
  /** 全局唯一，形如 `<plugin-id>.<name>`。 */
  readonly id: string
  /** 排序权重，小的在前；缺省 100。 */
  readonly order?: number
  render(container: HTMLElement, context: RegionContext): () => void
}

/**
 * 面板挂载时拿到的上下文。
 *
 * 生命周期：`panel.mount(container, context)` 期间同步可用；
 * `mount` 返回后，`region()` 不再接受调用（会抛错），`setData()` 允许被
 * 异步晚到地调用（会被忽略），因为"数据回来时面板已经被切走"很常见。
 */
export interface PanelContext {
  /** 当前工作区 id；未选择时为 `null`。 */
  readonly workspaceId: string | null
  /** 通知外壳：本面板需要短暂高亮（例如数据更新）。 */
  readonly flash: () => void
  /**
   * 拿到本面板声明的区域容器（宿主面板把它 append 到自己的 DOM 里）。
   *
   * - 必须在 `mount` 期间调用；
   * - `name` 必须出现在本面板的 `PanelDescriptor.regions` 里，否则抛错；
   * - 同一区域重复调用返回**同一个**容器（不会重复挂载贡献）；
   * - 返回时，此前排队的贡献已同步挂载完成。
   */
  region(name: string): HTMLElement
  /**
   * 通知区域内贡献者：宿主数据变了。
   *
   * 外壳会重挂该区域内的贡献（见 {@link RegionContribution} 的契约）。
   * 在面板已卸载后调用是安全的：直接忽略。
   */
  setData(data: unknown): void
}

/**
 * 一个面板。
 *
 * 面板是**插件贡献 UI 的唯一方式**——外壳只负责把它放进正确的槽位、
 * 加一个标签、在切换时挂载/卸载。
 */
export interface PanelDescriptor {
  /**
   * 全局唯一，形如 `<plugin-id>.<name>`（例如 `struct-workbench.model-tree`）。
   *
   * 兼容：不带点的老 id 由外壳自动加 `legacy.` 前缀并 `console.warn`，
   * 不阻断既有插件加载（见 `namespace.ts`）。
   */
  readonly id: string
  readonly title: string
  /**
   * 目标槽位。
   *
   * `top` 只供平台内置的功能区面板使用：插件调用 `registerPanel` 传 `top`
   * 会抛错（功能区必须始终可见，不能被插件切走）。插件面板请用
   * `left` / `right` / `bottom` / `main` / `ai`。
   */
  readonly slot: SlotId
  /** 排序权重，小的在前。 */
  readonly order?: number
  /** 左栏活动项 / 标签上的短标记（一到两个字符即可）。 */
  readonly icon?: string
  /**
   * 槽位内分组。
   *
   * 右栏的约定分组是 `'properties' | 'analysis' | 'results'`；底栏可以是
   * `'tables' | 'checks' | 'messages'`。
   *
   * 两种布局下 `group` 的含义一致、机制不同：
   *
   *  - `tabs`：外壳按组聚簇排标签，组的顺序取组内最小 `order`，
   *    组本身不改变"一次只显示一个面板"；
   *  - `stack`：每个组是**一段**（右栏三段：属性/分析/结果），段的顺序同样取
   *    组内最小 `order`，组内显示第一个面板，其余由段标题旁的下拉切换。
   *    未分组的堆叠面板各自成段，段标题用面板自己的 `title`。
   *
   * 段标题：已知分组用平台登记的中文标题（属性/分析/结果…），未登记的分组
   * 退回组内第一个面板的 `title`，所以插件自定义分组不需要额外契约。
   */
  readonly group?: string
  /**
   * 本面板**暴露**的区域名（例如 `['results.sections', 'results.columns']`）。
   *
   * 区域名由宿主面板自定，约定 `<面板短名>.<区域>`；它不参与插件 id 的
   * 命名空间强制（`RegionContribution.to` 直接写区域名）。未在这里声明的
   * 区域名，`context.region()` 会抛错。
   */
  readonly regions?: readonly string[]
  /**
   * 挂载到容器。
   *
   * @returns 卸载函数：切换标签或关闭面板时调用，必须释放自己创建的一切
   *          （DOM、动画帧、WebGL 上下文……）。
   */
  mount(container: HTMLElement, context: PanelContext): () => void
}

/**
 * 设置分区在导航里的语义分组。
 *
 * 只影响导航排版（分组标题 + 顺序），不改变分区的注册/排序契约。
 * 没声明分组的分区归入 `plugins`——插件配置是绝大多数。
 * `plugin-management` 单列插件市场、Bundle 与插件启停管理，
 * 和按插件 schema 派生的插件配置区分开。
 */
export type SettingsSectionGroup =
  | 'interface'
  | 'model'
  | 'plugins'
  | 'plugin-management'
  | 'project'

/**
 * 设置分区可用的界面 Bundle。
 *
 * 平台把 `bio-ui` 的原语与 schema 表单渲染器一起注入，而不是让分区自己
 * `import` 浏览器绝对路径：插件客户端模块是服务端原样下发的，Node 单测也
 * 直接 import 这些 JS（没有 `/vendor/...`）。注入后同一份代码在浏览器与
 * 单测里都能装配（单测传替身即可）。
 */
export interface SettingsUi extends UiPrimitives, MessageDialogApi {
  renderConfigForm(
    container: HTMLElement,
    schema: ConfigDescribe,
    options: ConfigFormOptions,
  ): ConfigFormHandle
}

/** 设置分区渲染上下文。 */
export interface SettingsSectionContext {
  readonly ui: SettingsUi
}

/** 设置页里的一块分区。 */
export interface SettingsSection {
  readonly id: string
  readonly title: string
  /** 分区标题下的一句说明。 */
  readonly description?: string
  readonly order?: number
  /** 导航分组；缺省 `plugins`。 */
  readonly group?: SettingsSectionGroup
  /** 导航项图标（一个字形）；缺省用分组图标。 */
  readonly icon?: string
  /** 渲染到容器；返回卸载函数。 */
  render(container: HTMLElement, context: SettingsSectionContext): () => void
}

/** 外壳选项。 */
export interface ShellOptions {
  /** 挂载点。 */
  readonly root: HTMLElement
  /**
   * 标题（品牌字标）：画在功能区选项卡条最左侧（Office 的"产品名 + 选项卡"）。
   * 不传时功能区左侧不显示占位块——左栏也不再画标题。
   */
  readonly title?: string
  /** 副标题：不占版面，只作为品牌字标的 tooltip（`title` 属性）。 */
  readonly subtitle?: string
  /** 初始工作区列表。 */
  readonly workspaces?: readonly WorkspaceInfo[]
  /** 切换工作区时回调（等价于 `shell.onWorkspaceChange`）。 */
  readonly onWorkspaceChange?: (workspace: WorkspaceInfo) => void
  /**
   * 布局持久化替身；缺省用 `localStorage`，不可用（或测试里）时退化为内存。
   */
  readonly layoutStore?: ShellLayoutStore
  /** 布局持久化 key 覆盖（默认 `bio-ui.layout.v1`）。 */
  readonly layoutKey?: string
  /**
   * 界面语言持久化替身；缺省用 `localStorage`，不可用（或测试里）时读不到
   * 就按默认中文启动。外壳在创建时调用 `applyStoredLocale()`，宿主不需要
   * 自己恢复语言。
   */
  readonly localeStore?: LocaleStore
  /**
   * 主题偏好持久化替身；缺省用 `localStorage`，不可用时每次启动回到深色。
   *
   * 外壳创建时通过 `createThemeService()` 读取并立即应用。演示页还会在
   * `<head>` 里提前写一次 `data-theme`，避免模块加载前的首屏闪烁；宿主
   * 不接那段脚本也不会错，只是深色偏好下可能闪一下浏览器默认底色。
   */
  readonly themeStore?: ThemeStore
  /**
   * 主题持久化 key 覆盖（默认 `bio-ui.theme.v1`）。
   *
   * 与 `layoutKey` 同一个用途：同一浏览器里跑多个互不干扰的演示/测试。
   */
  readonly themeKey?: string
  /**
   * 每个槽位的布局模式。
   *
   * 缺省：`right` 为 `stack`（属性/分析/结果三段常驻），其余为 `tabs`。
   * `top`/`main`/`ai` 是单面板槽位，显式写 `stack` 也会被忽略（告警后退回
   * `tabs`）；`left`/`right`/`bottom` 可以按需改成任意一种。
   *
   * `top` 实际只有一个平台内置面板（功能区），这个选项对它没有布局上的意义，
   * 只为让所有槽位共用同一套解析/告警规则而保留。
   *
   * 面板不感知这个选项——同一份面板实现两种模式都能用。
   */
  readonly slotLayout?: Partial<Record<SlotId, SlotLayout>>
}

/**
 * 状态栏常驻状态项的**状态色**。
 *
 * 与功能区命令的 `RibbonTone` 同一套语义与色板（ok / warn / error / info /
 * muted）：同一个"求解状态"在功能区与状态栏里必须是同一种颜色，否则用户
 * 会以为它们说的是两件事。色值由主题变量给，外壳只认这五个值。
 */
export type StatusTone = 'ok' | 'warn' | 'error' | 'info' | 'muted'

/**
 * 一条常驻在状态栏里的**状态控件**（P7.14：求解状态、模型锁）。
 *
 * 与功能区命令的区别：它没有图标/大小/分组，也不占一行高度；它描述的是
 * "当前一直成立的状态"，点一下才执行动作。文案/颜色都是**函数**：状态或
 * 语言变化后外壳重新求值，不需要插件注销重注册。
 *
 * 放在 `types.ts` 而不是 `shell.ts`：这是外壳契约（插件按它写），
 * `Shell.registerStatusItem` 的签名与实现分处两个文件与仓库既有分层一致。
 */
export interface StatusItem {
  /** 状态项唯一 id（重复注册抛错）。 */
  readonly id: string
  /**
   * 渲染成按钮的 `data-command`，让既有验收脚本/选择器继续命中
   * （`[data-command="struct.analysis.status"]`）。
   */
  readonly commandId?: string
  /** 当前文案（切语言/状态变化后由 `update()` 重新求值）。 */
  readonly text: () => string
  /** tooltip；缺省用当前文案。 */
  readonly title?: () => string
  /** 状态色；返回未知值/抛错按无色（普通色）处理。 */
  readonly tone?: () => StatusTone | undefined
  /** 是否可点；缺省可点。抛错按**禁用**处理（与功能区 `enabled` 一致）。 */
  readonly enabled?: () => boolean
  /** 排序键，小的在左；缺省 100。 */
  readonly order?: number
  /**
   * 是否放进状态栏**最左侧**的 leading 区（默认 false，进常驻项区）。
   *
   * 用途是「状态即动作」的入口（例如模型锁）：用户先看到、先点到它，而不是
   * 先读一条说明再去找按钮。leading 区在状态文本之前，常驻项区在后；两个区
   * 各自按 `order`/注册序排序，互不影响。
   *
   * 注册时决定分区：状态项是常驻控件，不预期在两种分区之间迁移。
   */
  readonly leading?: boolean
  /** 点击动作；没有时按钮仍显示，只是不做事。 */
  readonly onClick?: () => void
}

/** `registerStatusItem` 的返回值：就地刷新 / 注销。 */
export interface StatusItemHandle {
  /**
   * 重新求值文案、tooltip、颜色、可用性。
   *
   * **只重建这一个按钮**（不重建整条状态栏），所以别的状态项、槽位开关与
   * 状态文本都不受影响。
   */
  update(): void
  /** 注销：移除按钮与注册表项。重复调用安全。 */
  dispose(): void
}

/**
 * 底部共享 dock 的标签徽标。
 *
 * dock 是**平台部件**：命令（CAD 插件）与 AI（AI 插件）共用同一条底栏，
 * 不再各自实现输入条。徽标由标签自己上报（`DockTab.badge`），外壳只负责
 * 画在标签上、并汇总成状态栏那一行「命令运行中 / AI 运行中 / 等待确认」。
 */
export type DockBadgeKind = 'idle' | 'running' | 'waiting' | 'unread' | 'error'

/** 一个 dock 标签当前要显示的徽标。 */
export interface DockBadge {
  readonly kind: DockBadgeKind
  /** 短文案（缺省按 kind 用平台文案）。 */
  readonly text?: string
  /** tooltip：展开写"为什么在跑/等什么"，标签上只放短词。 */
  readonly title?: string
}

/** 写进命令标签历史的一条消息（命令回显 / 提示 / 错误 / 结果 / AI 摘要）。 */
export interface DockCommandMessage {
  readonly kind: 'echo' | 'result' | 'error' | 'hint' | 'info'
  readonly text: string
  /** 毫秒时间戳；缺省由接收方补。 */
  readonly at?: number
}

/** dock 活动事件：两个标签共享的并发/写事务/文档版本信号。 */
export interface DockActivityEvent {
  readonly type: 'running' | 'write' | 'revision' | 'command-message'
  /** 发起者标签 key（`command` / `ai`）。 */
  readonly owner?: string
  readonly running?: boolean
  /** 当前是否有写事务占用者；空闲为 null。 */
  readonly writer?: string | null
  readonly revision?: number
  readonly message?: DockCommandMessage
}

/**
 * 两个标签共享的活动状态。
 *
 * 为什么由 dock 提供而不是两个插件互相引用：客户端插件之间没有依赖图，
 * facade 是唯一稳定的装配点。共享的只有四件事——谁在跑、谁在写、
 * 文档版本、给命令历史追加一条 AI 摘要。
 */
export interface DockActivity {
  /** 上报运行态（命令执行 / AI turn）。 */
  setRunning(owner: string, running: boolean): void
  /** 某个 owner 是否在跑；不传 owner = 任一标签在跑。 */
  isRunning(owner?: string): boolean
  /** 是否有写事务在进行（同一时刻只允许一个）。 */
  isWriting(): boolean
  /**
   * 申请一个独占写事务；已有占用者时返回 null（调用方给出可读提示，不排干）。
   * 释放函数幂等。
   */
  acquireWrite(owner: string): (() => void) | null
  /** 当前文档版本号：命令/AI 每次成功写后 +1，提案应用前用它做失效校验。 */
  revision(): number
  /** 记录一次文档变化（命令会话 / AI 写工具）。 */
  noteDocumentChange(): void
  /** 订阅活动事件，返回注销函数。 */
  subscribe(listener: (event: DockActivityEvent) => void): () => void
  /** 往命令标签的历史区追加一条消息（AI 结果摘要走这里）。 */
  appendCommandMessage(message: DockCommandMessage): void
  /** 订阅命令历史消息（命令标签挂载时订阅）。 */
  subscribeCommandMessages(listener: (message: DockCommandMessage) => void): () => void
}

/** dock 标签拿到的上下文。 */
export interface DockTabContext {
  readonly doc: Document
  /** 共享活动/写事务/文档版本。 */
  readonly activity: DockActivity
  /** 本标签当前是否激活（AI 用它决定"未读点"要不要点亮）。 */
  isActive(): boolean
  /**
   * 订阅本标签激活/失活（dock 切标签时通知）。
   *
   * AI 标签用它把"未读"在用户切回来时清掉；不订阅的话只能靠下一次
   * `render` 的徽标求值，未读点会一直亮着。返回注销函数。
   */
  subscribeActive(listener: (active: boolean) => void): () => void
  /** 请求外壳切到本标签。 */
  activate(): void
  /** 收起 dock（只留下标签条）。 */
  collapse(): void
  /** 展开 dock。 */
  expand(): void
  isCollapsed(): boolean
  /** 徽标/状态可能变了：外壳会重画标签徽标与状态栏。 */
  updateBadge(): void
  /** 本标签持久化的宽度（右侧栏宽度；无右侧栏的标签可忽略）。 */
  tabWidth(): number
  /** 写入本标签宽度（夹取后持久化）。 */
  setTabWidth(width: number): void
}

/**
 * 底部 dock 的一个标签。
 *
 * 面板/命令区的 DOM 完全由标签自己画（外壳只给一个容器），因为命令历史与
 * AI 会话的结构差异很大；外壳统一的是**外框**：标签、高度拖拽、收起、
 * 持久化、快捷键、状态栏汇总。
 */
export interface DockTab {
  /** 全局唯一 id：`<plugin-id>.<name>`，与面板同一命名空间约定。 */
  readonly id: string
  /** 短期稳定 key（`command` / `ai`）：持久化、徽标选择器用，不随插件名变化。 */
  readonly key: string
  readonly title: string
  readonly icon?: string
  /** 排序权重，小的在左；缺省 100。 */
  readonly order?: number
  /** 视口里敲普通字符时是否自动切到本标签并聚焦（命令标签为 true）。 */
  readonly focusOnTyping?: boolean
  /** 挂载到 dock 给的内容容器；返回卸载函数。 */
  mount(container: HTMLElement, context: DockTabContext): () => void
  /** 聚焦本标签的输入位置（Ctrl+~ / 自动切标签）。 */
  focus?(): void
  /** 把视口里敲下的一个普通字符交给本标签（自动切标签时用）。 */
  typeText?(text: string): void
  /** 当前徽标；缺省 idle。 */
  badge?(): DockBadge
}

/** 外壳。 */
export interface Shell {
  /** 当前激活的工作区。 */
  readonly activeWorkspace: WorkspaceInfo | null
  /**
   * 设置工作区列表（保留当前选中，若仍存在）。
   *
   * 当前选中不存在、自动改选第一项时，会在微任务里补发一次
   * `onWorkspaceChange`；同一 tick 内紧接着的 `selectWorkspace` 若已通知最终
   * 目标，则不重复通知。
   */
  setWorkspaces(workspaces: readonly WorkspaceInfo[]): void
  /** 切换到指定工作区（活动面板会重挂，区域贡献随之重建）。 */
  selectWorkspace(id: string): void
  /**
   * 把工作区（项目）选择器挂到 `container`，返回归还函数。
   *
   * P339：选择器从左边栏移到右栏「工作区」面板顶部。外壳仍持有同一个
   * `<select>`（选项/当前值/切换语义只有一份），面板只提供挂载容器。
   */
  mountWorkspaceSelect(container: HTMLElement): () => void
  /**
   * 订阅工作区切换，返回注销函数。
   *
   * 插件用它拿到"用户换项目了"的通知，不必占用 `createShell` 的选项。
   * 除 `selectWorkspace` 外，`setWorkspaces` 因列表变化自动更换当前工作区时
   * 也会通知（同一 tick 内合并，只通知最终目标）。
   */
  onWorkspaceChange(handler: (workspace: WorkspaceInfo) => void): () => void

  /** 注册一个面板，返回注销函数（重复 id 抛错）。 */
  registerPanel(panel: PanelDescriptor): () => void
  /**
   * 功能区实例（平台外壳顶部那一行）。
   *
   * 外壳负责摆放与持久化；插件**不需要**直接拿它——注册命令用
   * {@link Shell.registerRibbonCommand} 即可。暴露出来是给应用宿主做
   * 选项卡级切换/刷新（例如求解开始/结束时 `ribbon.refresh()`）。
   */
  readonly ribbon: Ribbon
  /**
   * 主题服务（深色 / 浅色 / 跟随系统）。
   *
   * 外壳创建时已经按持久化偏好应用过一次；暴露它是给宿主注册命令入口
   * （例如功能区「主题」下拉调用 `shell.theme.set()` / `shell.theme.cycle()`），
   * 设置分区由外壳自己注册，不需要宿主重复接。
   */
  readonly theme: ThemeService
  /**
   * 注册一条功能区命令，返回注销函数（重复 id 抛错）。
   *
   * 命令的 `id` 约定 `<plugin-id>.<name>`；`tab` 要落在已存在的选项卡上
   * （默认七个：model/define/load/analysis/result/view/tools），未知选项卡会
   * 告警并放到最后一个选项卡，而不是静默丢弃。
   *
   * 客户端插件**不直接 import `bio-ui`**：它们在 `app.js` 的 facade 上拿到
   * 这个同名转发方法（与 `openDialog` 同样的口径）。
   */
  registerRibbonCommand(command: RibbonCommand): () => void
  /**
   * 注册一个功能区选项卡，返回注销函数（重复 id 抛错）。
   *
   * 平台只预置 file/model/define/load/analysis/result/view/tools 八个选项卡；
   * 专业插件可以增加自己的选项卡（例如 CAD 的「开始」）。没有命令的选项卡
   * **不显示**，所以插件应当先注册选项卡、再注册命令（顺序反了也没关系：
   * 命令注册时同步重算可见性）。
   */
  registerRibbonTab(tab: RibbonTabSpec): () => void
  /**
   * 注册一块区域贡献，返回注销函数。
   *
   * 宿主面板还没声明目标区域时先排队；声明时立刻挂载。注销会从已挂载的
   * 区域里卸载对应贡献。
   */
  registerRegionContribution(contribution: RegionContribution): () => void
  /** 注册一块设置分区，返回注销函数。 */
  registerSettingsSection(section: SettingsSection): () => void
  /**
   * 注册一条状态栏常驻状态项，返回 `{ update, dispose }`（重复 id 抛错）。
   *
   * 位置固定：`.bio-status` 内、状态文本之后、槽位开关之前；按 `order`
   * 升序排列（同 order 按注册顺序）。`data-command` 让既有验收脚本的
   * `[data-command=...]` 选择器继续命中。
   *
   * 文案/颜色是函数，**状态变化由插件调 `update()`**（外壳不轮询、不订阅
   * 插件状态）；切语言时外壳会统一刷新一次。`update()` 只重建该按钮。
   */
  registerStatusItem(item: StatusItem): StatusItemHandle

  /**
   * 注册一个底部 dock 标签，返回注销函数（重复 id/key 抛错）。
   *
   * 外壳不预置标签：命令标签由 CAD 插件注册、AI 标签由 AI 插件注册，
   * 没有插件的宿主不会出现一条空 dock。默认激活顺序最小的标签（命令）。
   */
  registerDockTab(tab: DockTab): () => void
  /** 切到某个 dock 标签（标签未注册时忽略；会展开被收起的 dock）。 */
  openDockTab(tabId: string): void
  /** 打开某个槽位里的指定面板（会切换标签、展开被折叠/隐藏的槽位）。 */
  openPanel(panelId: string): void
  /**
   * 显示/隐藏某个槽位。
   *
   * - `left`/`right`/`bottom`：等价于折叠/展开，并写入布局持久化；
   * - `main`/`ai`：仅本次会话有效（`ai` 是常驻条，不提供折叠按钮）；
   * - `top`：平台功能区，恒常驻，调用无效果。
   *
   * 槽位里没有面板时不会凭空显示（不画空条）。
   */
  setSlotVisible(slot: SlotId, visible: boolean): void

  /** 打开设置页。 */
  openSettings(): void
  /** 关闭设置页。 */
  closeSettings(): void

  /** 设置状态栏文本（平台所有）。 */
  setStatus(text: string): void
  /** 弹一条提示。 */
  notify(message: string, kind?: 'info' | 'warn' | 'error'): void

  /** 销毁外壳：卸载所有面板、区域贡献与设置分区，移除 DOM 与键盘监听。 */
  destroy(): void
}
