/**
 * 命令服务（P342）——宿主侧的**命令运行时门面**。
 *
 * 定位：把 `@building-in-one/bio-command` 的注册表/解析/补全/历史/会话状态机
 * 组装成一个可被客户端插件共享的宿主服务。插件代码（`bio-plugin-command`
 * 与各专业 provider）不直接 import 命令库：它们只拿到这个服务，因此命令语义
 * 只有一份，浏览器也不需要每个插件各带一份库。
 *
 * 分工：
 *
 *  - **本服务**：provider 注册/注销、解析扩展、执行请求组装、补全、历史、
 *    会话快照与能力声明；
 *  - **provider**：领域命令表、坐标/文字等解析扩展、真正的执行入口（例如
 *    2D 的 `viewport.runCommandLine`）与取消；
 *  - **`bio-plugin-command`**：dock tab 的注册/注销与 `CommandDock` 呈现接线。
 *
 * 为什么执行不放进库：2D 视口与 3D 会话各自是状态源（路线图 §2.2）。服务只
 * 组装 `CommandExecutionRequest` 并调用 provider，**从不替 provider 解释几何**。
 *
 * 本文件不碰 DOM：`dock` 只保存 provider 声明的呈现元数据与订阅函数，真正的
 * 挂载由薄插件完成（它拿宿主的 `api.ui.CommandDock`）。这样命令服务可以在
 * Node 单测里完整跑通。
 */

import {
  completeCommandEntries,
  createCommandHistoryStore,
  createCommandRegistry,
  createCommandSession,
  formatCommandDetail,
  formatCommandHelp,
  formatCommandKeymap,
  parseCommandLine,
  resolveCommandEntry,
  searchCommandEntries,
} from '@building-in-one/bio-command'
import type {
  CommandCompletionItem,
  CommandDefinition,
  CommandHelpFormatOptions,
  CommandHistory,
  CommandHistoryStore,
  CommandHistoryStoreOptions,
  CommandListEntry,
  CommandProvider,
  CommandSession,
  CommandSessionSnapshot,
  ExecuteResult,
  ParseResult,
} from '@building-in-one/bio-command'

import type { DockTabContext } from './types.ts'

/** 一个 provider 声明的 dock tab 外观（缺省值由薄插件给）。 */
export interface CommandProviderDockTab {
  /** 稳定 id（约定 `<plugin-id>.<name>`）；缺省 `bio-plugin-command.command`。 */
  readonly id?: string
  /** 短期稳定 key（持久化/状态栏用）；缺省 `command`。 */
  readonly key?: string
  readonly title?: string
  readonly icon?: string
  /** 排序权重，小的在左；缺省 90。 */
  readonly order?: number
  /** 视口里敲普通字符时是否自动切到本标签；缺省 true。 */
  readonly focusOnTyping?: boolean
}

/** 提示行/侧栏上的一枚 chips（动态提示用）。 */
export interface CommandProviderDockChip {
  readonly label: string
  readonly title?: string
  /** 回调里用来区分动作；缺省 `label`。 */
  readonly action?: string
  /** 选中态（`aria-pressed`）。 */
  readonly pressed?: boolean
  /** 业务类名（`data-role` 之外的视觉类，如 `bio-cmd-dock-chip`）。 */
  readonly className?: string
  /**
   * 点击动作。由 provider 绑定：可以是「写入输入框」也可以是「立即执行」
   * （3D 选择阶段的「完成 Enter」）。
   *
   * 为什么允许回调而不是动作字符串：3D 的 chips 是**动态选项族**（顶点/边/面、
   * 完成、忽略无效项、重选、回退……），语义只有 provider 知道；薄插件只负责
   * 把按钮画出来并转发点击，不去解释领域动作。
   */
  readonly onClick?: (action: string | undefined) => void
}

/** 当前命令提示（`sink.setPrompt` 的对象形式）。 */
export interface CommandProviderDockPrompt {
  readonly text: string
  /** `false` 收起提示；缺省显示。 */
  readonly active?: boolean
  /** 提示上的 chips；缺省用 provider 声明的静态 `chips`。 */
  readonly chips?: readonly CommandProviderDockChip[]
}

/** 补全状态快照（`sink.completionState`）：形状与 `bio-ui` 的壳一致。 */
export interface CommandProviderDockCompletionState {
  readonly open: boolean
  /** 活动项下标；列表收起时为 -1。 */
  readonly index: number
  readonly candidates: readonly {
    readonly value: string
    readonly label?: string
    readonly title?: string
    readonly aliases?: readonly string[]
    readonly id?: string
  }[]
}

/** 徽标状态（`sink.setBadge`）：kind 与 `bio-ui` 的 `DockBadgeKind` 一致。 */
export interface CommandProviderDockBadge {
  readonly kind: string
  readonly text?: string
  readonly title?: string
}

/**
 * provider 声明的 dock 呈现细节；只描述，不建 DOM。
 *
 * `layout` 决定薄插件搭哪种骨架：
 *  - `inline`（缺省）：`CommandDock` 壳直接铺满标签（2D）；
 *  - `split`：壳在左，右侧执行器/提示侧栏 + 竖分隔条 + 输入框下方说明行
 *    （3D）。侧栏宽度用宿主的 `setTabWidth` 持久化。
 */
export interface CommandProviderDock {
  readonly tab?: CommandProviderDockTab
  readonly layout?: 'inline' | 'split'
  readonly ariaLabel?: string
  readonly label?: string
  readonly hint?: string
  readonly placeholder?: string
  /** 历史容量（缺省 100）与 ↑/↓ 回看的类别。 */
  readonly historyLimit?: number
  readonly recallKinds?: readonly string[]
  /** 键入时自动列候选（3D 的边打边列；2D 不开）。 */
  readonly completionOnInput?: boolean
  /** 候选行的 `data-role`（保留既有定位器，如 `cad3d-commandline-choice`）。 */
  readonly optionDataRole?: string
  /** chips 的 `data-role`（如 `command-chip`）。 */
  readonly chipDataRole?: string
  /**
   * 鼠标/键盘确认候选后的语义：`fill`（缺省，只回填）或 `execute`
   * （3D 旧行为：点候选/↑↓选中后 Enter 立即执行）。
   */
  readonly pick?: 'fill' | 'execute'
  /** split 骨架的根节点业务类名（如 `bio-cmd-dock`）。 */
  readonly rootClassName?: string
  /** 根节点业务类名（inline 时落到 `CommandDock` 壳上，如 `bio-cad-cmd`）。 */
  readonly className?: string
  /** 历史行业务类名（如 `bio-cad-cmd-entry`）。 */
  readonly entryClassName?: string
  /**
   * 业务类名，保留既有 CSS 选择器。
   *
   * `shell/side/sideTitle/chips/split/hint/badge/completion/inputRow` 只对
   * `split` 骨架生效；`history/prompt/input` 两种骨架都生效。
   */
  readonly classNames?: {
    readonly shell?: string
    readonly history?: string
    readonly prompt?: string
    readonly input?: string
    readonly inputRow?: string
    readonly completion?: string
    readonly side?: string
    readonly sideTitle?: string
    readonly chips?: string
    readonly split?: string
    readonly hint?: string
    readonly badge?: string
  }
  /** `data-role` 定位器；缺省用通用 `command-*`。 */
  readonly roles?: {
    readonly dock?: string
    readonly history?: string
    readonly prompt?: string
    readonly input?: string
    readonly inputRow?: string
    readonly completion?: string
    readonly side?: string
    readonly split?: string
    readonly hint?: string
    readonly badge?: string
  }
  /** split 骨架右侧执行器侧栏的标题（缺省「提示 / 选项」）。 */
  readonly sidePanel?: { readonly title?: string }
  /** 是否在输入行显示运行中/错误徽标（`sink.setBadge`）。 */
  readonly showBadge?: boolean
  /** 提示激活时的「完成 / 取消」chips；缺省就是这两项。 */
  readonly chips?: readonly CommandProviderDockChip[]
  /**
   * 订阅 provider 自己的历史/提示/键入来源（如 2D 的 window 事件桥、3D 的
   * 共享 dock 活动消息）。
   *
   * 薄插件在 tab 挂载时调用一次，并带上宿主的 dock 上下文（写事务闸门、
   * 运行态、切标签、宽度持久化都要用它）；返回的函数在卸载时清理。命令服务
   * 本身不订阅任何领域事件。
   */
  readonly subscribe?: (
    sink: CommandProviderDockSink,
    context?: DockTabContext,
  ) => (() => void) | void
  /** 首屏补齐：tab 挂载时读一次当前提示（面板可能比命令晚挂）。 */
  readonly initialPrompt?: () => CommandProviderDockPrompt | null
  /** 键入逐字符回调（3D 的实时预览）；壳在 `setValue` 后也会调用。 */
  readonly onInput?: (text: string) => void
  /** 空输入按 Backspace；返回 true 表示 provider 接管（选择/绘制会话）。 */
  readonly onBackspace?: () => boolean
  /** Ctrl/⌘+L 清空历史后回调（provider 同步自己的消息缓冲）。 */
  readonly onClearHistory?: () => void
  /** 徽标求值；缺省按 `sink.setBadge` 推入的状态。 */
  readonly badgeState?: () => CommandProviderDockBadge
}

/**
 * 薄插件交给 provider 的 dock 输出口。
 *
 * 它是**壳能力的窄接口**：provider 只描述「要显示什么」，DOM 由薄插件画。
 * 3D 需要控制面（打开/聚焦/写值/补全快照/清历史）来实现 `window.__cad3dGeo`
 * 的既有调试面与验收脚本，因此这里把 `CommandDock` 的公开句柄方法一对一映射，
 * 而不是让 provider 去拿 DOM 或壳句柄。
 */
export interface CommandProviderDockSink {
  /** 追加一条历史（`kind` 与命令库的五类一致）。 */
  append(kind: string, text: string): void
  /** 设置当前命令提示；`active=false` 收起。 */
  setPrompt(text: string, active: boolean): void
  /** 富提示：文本 + 激活态 + 动态 chips（3D 侧栏）。 */
  setPrompt(prompt: CommandProviderDockPrompt | null): void
  /** 切到本标签并展开 dock（提示开始时用）。 */
  activate(): void
  /** 切到本标签、展开并把字符写进输入框（视口键入时用）。 */
  activateText(text: string): void
  /** 运行中/错误徽标（输入行与标签徽标同步）。 */
  setBadge(state: CommandProviderDockBadge): void
  /** 写入输入框（不触发提交）。 */
  setValue(text: string): void
  /** 当前输入框内容。 */
  value(): string
  /** 按空格规则把一段文字追加到输入框（chips 点击用）。 */
  insertText(text: string): void
  /** 等同 Enter：提交当前文本（或传入文本）。 */
  submit(text?: string): void
  focus(): void
  /** 展开并切到本标签、聚焦输入框。 */
  open(): boolean
  /** 清空输入、收起候选并失焦。 */
  close(): boolean
  /** 本标签当前是否激活且未收起。 */
  isOpen(): boolean
  /** 清空展示历史（provider 的消息缓冲由 `onClearHistory` 自行同步）。 */
  clearHistory(): void
  /** 补全状态快照（3D `dropdown()` 调试面）。 */
  completionState(): CommandProviderDockCompletionState
}

/** `cancel` 拿到的上下文：与执行请求同源，但不要求已解析文本。 */
export interface CommandProviderCancelRequest {
  readonly providerId: string
  readonly session: CommandSessionSnapshot
}

/**
 * provider 的 `help` 钩子拿到的**注册表数据源**（P346）。
 *
 * 帮助内容只能来自注册表条目：provider 决定领域顺序（例如 3D 的选项族优先于
 * 同名命令），但 id / 标题 / 别名 / 分组 / 可用性都从 `entries` 读，格式化由
 * 命令库完成（4D 不再维护第二张命令表）。
 */
export interface CommandHelpContext {
  readonly providerId: string
  /** 本 provider 在注册表里的条目（顺序 = 注册表分组/顺序）。 */
  readonly entries: readonly CommandListEntry[]
  /** `?` 后面的查询词（已 trim；空串表示整表）。 */
  readonly query: string
  /** 公共键位说明文本（2D 说明行、3D 默认提示与帮助页脚共用）。 */
  readonly keymap: string
  readonly format: {
    /** 单条命令详情（标题 + id + 别名 + 不可用原因）。 */
    detail(entry: CommandListEntry): string
    /** 可搜索列表；`groups:false` 用于搜索结果（保持相关度排序）。 */
    list(
      entries: readonly CommandListEntry[],
      options?: CommandHelpFormatOptions,
    ): string
    /** 与补全同一套匹配等级的搜索。 */
    search(
      entries: readonly CommandListEntry[],
      query: string,
    ): readonly CommandListEntry[]
    /** 完整 id / 别名精确查找（大小写不敏感）。 */
    resolve(
      entries: readonly CommandListEntry[],
      token: string,
    ): CommandListEntry | null
  }
}

/**
 * 命令服务接受的 provider。
 *
 * 在命令库的 `CommandProvider` 之上只加三样**宿主接线**字段：
 * 取消入口、补全数据源、dock 呈现/订阅；命令库本身不感知它们。
 */
export interface CommandServiceProvider extends CommandProvider {
  /** 取消当前命令；2D 转发 `viewport.cancelCommand`。 */
  cancel?(
    request: CommandProviderCancelRequest,
  ): ExecuteResult | void | Promise<ExecuteResult | void>
  /**
   * 补全数据源；返回字符串或命令库的富候选。
   *
   * P346 起服务先把注册表候选算好作为第二个参数传入：provider 可以按领域
   * 习惯**过滤/收窄**（2D 只收别名前缀，保持迁移前行为），但不再自己维护
   * 一份打分/排序表。返回空数组表示“确实没有候选”，服务不会偷偷回填全表。
   */
  completion?(
    text: string,
    items?: readonly CommandCompletionItem[],
  ): readonly CommandCompletionItem[] | readonly string[]
  /**
   * 帮助格式化钩子（P346）。
   *
   * 没有它时服务直接按注册表条目渲染（2D）；3D 用它把**选项族**帮助放在
   * 注册表命令之前。返回空串/非字符串时回退到注册表默认列表。
   */
  help?(context: CommandHelpContext): string | null | undefined
  /** 历史 context（如 `cad2d`）；缺省用 provider id。 */
  readonly historyContext?: string
  /** dock 呈现/事件接线；没有它不注册 tab（不留空标签）。 */
  readonly dock?: CommandProviderDock
}

/** `createCommandService` 的参数。 */
export interface CommandServiceOptions {
  /** 命令分组（透传注册表）。 */
  readonly groups?: readonly {
    readonly id: string
    readonly label: string
    readonly order?: number
  }[]
  /** 历史存储配置（容量/去重/持久化）。 */
  readonly history?: CommandHistoryStoreOptions
  /** 补全候选上限；缺省由命令库决定（8）。 */
  readonly completionLimit?: number
}

/**
 * 宿主命令服务。
 *
 * 所有方法对坏 provider 都返回可诊断结果，而不是把 dock 打崩——命令坞是
 * 用户输入的唯一入口，一次 provider bug 不应让整条底栏失效。
 */
export interface CommandService {
  /** 声明本服务提供的能力（如 `bio.command.dock`）。 */
  declareCapability(capability: string): () => void
  capabilities(): readonly string[]
  /** 注册 provider；重复 id / 命令别名冲突立即抛错。返回注销函数。 */
  registerProvider(provider: CommandServiceProvider): () => void
  providers(): readonly CommandServiceProvider[]
  /** provider 增删订阅（薄插件用它决定 tab 的显隐）。 */
  subscribeProviders(listener: (providers: readonly CommandServiceProvider[]) => void): () => void
  /** 用 provider 的解析扩展解析一行（不执行）。 */
  parse(providerId: string, text: string): ParseResult
  /** 组装执行请求并交给 provider；同时维护历史与会话记录。 */
  execute(providerId: string, text: string): Promise<ExecuteResult>
  /** 取消 provider 当前命令；没有取消入口时返回说明。 */
  cancel(providerId: string): Promise<ExecuteResult>
  /** 补全：优先 provider 的数据源，否则用该 provider 在注册表里的命令。 */
  complete(providerId: string, text: string): readonly (CommandCompletionItem | string)[]
  /**
   * 帮助文本（`?` / `?命令`）：provider 有 `help` 钩子时由它决定领域顺序，
   * 否则按注册表条目渲染。内容永远来自注册表，不读 provider 的私有命令表。
   */
  help(providerId: string, query?: string): string
  /** 公共键位说明（2D/3D 文案一致；差异由 provider 追加）。 */
  keymap(): string
  /**
   * 重新读取 provider 的 `commands()` 并更新注册表。
   *
   * 3D 的自定义别名是运行期数据（`alias add`）；不刷新注册表，补全/帮助会
   * 停留在注册时的别名快照。失败时恢复旧条目并抛错（注册表不半更新）。
   */
  refreshProvider(providerId: string): boolean
  /** provider 的历史（`bio-command` 实现，per-context）。 */
  history(providerId: string): CommandHistory
  /** 最近一次执行的会话快照（二维交互状态源仍在视口，见类注释）。 */
  session(providerId: string): CommandSessionSnapshot
  /** 取消全部订阅与 provider 注册。 */
  dispose(): void
}

const DEFAULT_TAB_ID = 'bio-plugin-command.command'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * 建立命令服务。
 *
 * 注意**不做全局单例**：应用可以在测试里建多个互不干扰的服务；生产宿主
 * 只在 `app.js` 建一个并挂到 `api.commands`。
 */
export function createCommandService(options: CommandServiceOptions = {}): CommandService {
  const registry = createCommandRegistry({
    ...(options.groups === undefined ? {} : { groups: options.groups }),
  })
  const historyStore: CommandHistoryStore = createCommandHistoryStore(options.history)
  const completionLimit = options.completionLimit
  const providers = new Map<string, CommandServiceProvider>()
  /** provider 最近一次 `commands()` 快照：注册表条目、补全/帮助的过滤依据。 */
  const providerDefinitions = new Map<string, readonly CommandDefinition[]>()
  const providerListeners = new Set<(list: readonly CommandServiceProvider[]) => void>()
  const sessions = new Map<string, CommandSession>()
  const capabilities = new Set<string>()
  let disposed = false

  const assertAlive = (): void => {
    if (disposed) throw new Error('命令服务已销毁；不能再注册 provider 或执行命令。')
  }

  const notifyProviders = (): void => {
    const list = [...providers.values()]
    for (const listener of [...providerListeners]) {
      try {
        listener(list)
      } catch (error) {
        console.warn('[bio-ui] 命令服务 provider 订阅者失败', error)
      }
    }
  }

  const providerOf = (providerId: string): CommandServiceProvider | null => {
    if (typeof providerId !== 'string' || providerId.trim() === '') return null
    return providers.get(providerId.trim()) ?? null
  }

  /**
   * 本 provider 在注册表里的条目（顺序沿用注册表）。
   *
   * 多 provider 共用一个注册表时，补全/帮助只能看到自己的命令；否则 2D 的
   * `l` 会补出 3D 的同名别名（命令库本身按 provider 隔离别名，宿主必须跟着）。
   */
  const entriesFor = (providerId: string): readonly CommandListEntry[] => {
    const definitions = providerDefinitions.get(providerId.trim())
    if (definitions === undefined || definitions.length === 0) return []
    const ids = new Set(definitions.map((definition) => definition.id.toLowerCase()))
    return registry.list().filter((entry) => ids.has(entry.id.toLowerCase()))
  }

  const helpFormat = {
    detail: formatCommandDetail,
    list: formatCommandHelp,
    search: searchCommandEntries,
    resolve: resolveCommandEntry,
  } as const

  /** 没有 provider `help` 钩子时的默认帮助（2D）：注册表条目 + 键位页脚。 */
  function defaultHelp(entries: readonly CommandListEntry[], query: string): string {
    const target = typeof query === 'string' ? query.trim() : ''
    const keymap = formatCommandKeymap()
    if (target === '') {
      return formatCommandHelp(entries, { footer: `键位：${keymap}` })
    }
    const exact = resolveCommandEntry(entries, target)
    if (exact !== null) return formatCommandDetail(exact)
    const matches = searchCommandEntries(entries, target)
    if (matches.length === 0) {
      return `没有匹配的命令「${target}」。输入 ? 查看全部命令与键位。`
    }
    return formatCommandHelp(matches, { groups: false })
  }

  function help(providerId: string, query = ''): string {
    const provider = providerOf(providerId)
    const entries = entriesFor(providerId)
    const raw = typeof query === 'string' ? query : ''
    if (provider !== null && typeof provider.help === 'function') {
      const context = {
        providerId: provider.id,
        entries,
        query: raw.trim(),
        keymap: formatCommandKeymap(),
        format: helpFormat,
      }
      try {
        const text = provider.help(context)
        if (typeof text === 'string' && text.trim() !== '') return text
      } catch (error) {
        console.warn('[bio-ui] 命令 provider 帮助失败', error)
      }
    }
    return defaultHelp(entries, raw)
  }

  function refreshProvider(providerId: string): boolean {
    assertAlive()
    const provider = providerOf(providerId)
    if (provider === null) return false
    const previous = providerDefinitions.get(provider.id) ?? []
    const next: readonly CommandDefinition[] = provider.commands()
    if (!Array.isArray(next)) {
      throw new Error(`命令 provider ${provider.id} 的 commands() 必须返回数组。`)
    }
    for (const definition of previous) registry.unregister(definition.id)
    try {
      registry.registerAll(next)
    } catch (error) {
      // 新定义冲突：恢复旧快照（旧定义刚刚成功注册过，恢复必成功）。
      for (const definition of next) registry.unregister(definition.id)
      registry.registerAll(previous)
      throw error
    }
    providerDefinitions.set(provider.id, next)
    return true
  }

  const sessionOf = (providerId: string): CommandSession => {
    const key = providerId.trim()
    const existing = sessions.get(key)
    if (existing !== undefined) return existing
    const created = createCommandSession()
    sessions.set(key, created)
    return created
  }

  const normaliseResult = (result: unknown): ExecuteResult => {
    if (!isObject(result)) {
      return result === undefined ? { ok: true } : { ok: true }
    }
    const ok = result['ok'] === true
    const output = typeof result['output'] === 'string' ? result['output'] : undefined
    const message = typeof result['message'] === 'string' ? result['message'] : undefined
    const pending = result['pending'] instanceof Promise ? result['pending'] : undefined
    const executed = result['executed'] === undefined ? undefined : result['executed'] === true
    const restoreDraft = result['restoreDraft'] === true
    return {
      ok,
      ...(output === undefined ? {} : { output }),
      ...(message === undefined ? {} : { message }),
      ...(pending === undefined ? {} : { pending }),
      ...(executed === undefined ? {} : { executed }),
      ...(restoreDraft ? { restoreDraft } : {}),
      ...(result['data'] === undefined ? {} : { data: result['data'] }),
    }
  }

  function declareCapability(capability: string): () => void {
    assertAlive()
    const value = typeof capability === 'string' ? capability.trim() : ''
    if (value === '') return () => {}
    capabilities.add(value)
    return () => {
      capabilities.delete(value)
    }
  }

  function registerProvider(provider: CommandServiceProvider): () => void {
    assertAlive()
    if (!isObject(provider)) throw new Error('命令 provider 必须是对象。')
    const id = typeof provider.id === 'string' ? provider.id.trim() : ''
    if (id === '') throw new Error('命令 provider 缺少非空 id。')
    if (providers.has(id)) throw new Error(`命令 provider 重复注册：${id}`)
    if (typeof provider.commands !== 'function') {
      throw new Error(`命令 provider ${id} 缺少 commands()。`)
    }
    const definitions: readonly CommandDefinition[] = provider.commands()
    if (!Array.isArray(definitions)) {
      throw new Error(`命令 provider ${id} 的 commands() 必须返回数组。`)
    }
    // registerAll 先整体校验再提交：冲突时注册表保持原状，provider 也不登记。
    registry.registerAll(definitions)
    providers.set(id, provider)
    providerDefinitions.set(id, definitions)
    notifyProviders()
    let active = true
    return () => {
      if (!active) return
      active = false
      // 读当前快照：`refreshProvider` 之后旧的定义数组已被替换。
      for (const definition of providerDefinitions.get(id) ?? []) {
        registry.unregister(definition.id)
      }
      providerDefinitions.delete(id)
      providers.delete(id)
      sessions.delete(id)
      notifyProviders()
    }
  }

  function subscribeProviders(
    listener: (providers: readonly CommandServiceProvider[]) => void,
  ): () => void {
    if (typeof listener !== 'function') return () => {}
    providerListeners.add(listener)
    return () => {
      providerListeners.delete(listener)
    }
  }

  function parse(providerId: string, text: string): ParseResult {
    const provider = providerOf(providerId)
    const raw = typeof text === 'string' ? text : ''
    if (provider === null) {
      return parseCommandLine(raw)
    }
    const extensions =
      typeof provider.parse === 'function'
        ? [
            {
              id: provider.id,
              parse: (context: Parameters<NonNullable<CommandProvider['parse']>>[0]) =>
                provider.parse?.(context),
            },
          ]
        : []
    return parseCommandLine(raw, { extensions })
  }

  async function execute(providerId: string, text: string): Promise<ExecuteResult> {
    const provider = providerOf(providerId)
    if (provider === null) {
      return { ok: false, message: `命令 provider 不存在：${providerId}` }
    }
    const raw = typeof text === 'string' ? text : ''
    if (typeof provider.execute !== 'function') {
      return { ok: false, message: `命令 provider ${provider.id} 没有执行入口。` }
    }
    const parsed = parse(provider.id, raw)
    const session = sessionOf(provider.id)
    const commandId = parsed.command?.value ?? 'repeat'
    // 每次都从 idle 重新开始：二维交互状态由视口持有，服务只记录一次执行。
    session.reset()
    session.start(commandId, {
      text: '',
      expects: 'text',
      step: 0,
    })
    session.execute()
    historyStore.history(provider.historyContext ?? provider.id).push(raw)
    const request = {
      commandId,
      text: raw,
      parse: parsed,
      session: session.snapshot(),
    }
    try {
      const result = normaliseResult(await provider.execute(request))
      if (result.ok) session.complete(result.message)
      else session.fail(result.message ?? '命令执行失败。')
      return result
    } catch (error) {
      const message = `命令执行失败：${messageOf(error)}`
      session.fail(message)
      return { ok: false, message }
    }
  }

  async function cancel(providerId: string): Promise<ExecuteResult> {
    const provider = providerOf(providerId)
    if (provider === null) {
      return { ok: false, message: `命令 provider 不存在：${providerId}` }
    }
    const session = sessionOf(provider.id)
    try {
      const result =
        typeof provider.cancel === 'function'
          ? normaliseResult(await provider.cancel({ providerId: provider.id, session: session.snapshot() }))
          : { ok: true }
      if (session.snapshot().state === 'prompt' || session.snapshot().state === 'select' || session.snapshot().state === 'execute') {
        session.cancel(result.message ?? '已取消')
        session.dismiss()
      }
      return result
    } catch (error) {
      const message = `取消命令失败：${messageOf(error)}`
      return { ok: false, message }
    }
  }

  function complete(providerId: string, text: string): readonly (CommandCompletionItem | string)[] {
    const provider = providerOf(providerId)
    const raw = typeof text === 'string' ? text : ''
    // 注册表候选是唯一数据源；provider 只能收窄/映射，不能另起一张表。
    const items = completeCommandEntries(entriesFor(providerId), raw, {
      ...(completionLimit === undefined ? {} : { limit: completionLimit }),
    })
    if (provider !== null && typeof provider.completion === 'function') {
      try {
        const list = provider.completion(raw, items)
        return Array.isArray(list) ? list : []
      } catch (error) {
        console.warn('[bio-ui] 命令 provider 补全失败', error)
        return []
      }
    }
    return items
  }

  function history(providerId: string): CommandHistory {
    const provider = providerOf(providerId)
    return historyStore.history(provider?.historyContext ?? providerId)
  }

  function session(providerId: string): CommandSessionSnapshot {
    return sessionOf(providerId).snapshot()
  }

  function keymap(): string {
    return formatCommandKeymap()
  }

  return {
    declareCapability,
    capabilities: () => [...capabilities],
    registerProvider,
    providers: () => [...providers.values()],
    subscribeProviders,
    parse,
    execute,
    cancel,
    complete,
    help,
    keymap,
    refreshProvider,
    history,
    session,
    dispose() {
      if (disposed) return
      disposed = true
      providerListeners.clear()
      for (const definitions of providerDefinitions.values()) {
        for (const definition of definitions) registry.unregister(definition.id)
      }
      providers.clear()
      providerDefinitions.clear()
      sessions.clear()
      capabilities.clear()
    },
  }
}

/** 薄插件的默认 tab id，导出给插件与测试共用。 */
export const COMMAND_SERVICE_DEFAULT_TAB_ID = DEFAULT_TAB_ID
