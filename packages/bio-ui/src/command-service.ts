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
  completeCommands,
  createCommandHistoryStore,
  createCommandRegistry,
  createCommandSession,
  parseCommandLine,
} from '@building-in-one/bio-command'
import type {
  CommandCompletionItem,
  CommandDefinition,
  CommandHistory,
  CommandHistoryStore,
  CommandHistoryStoreOptions,
  CommandProvider,
  CommandSession,
  CommandSessionSnapshot,
  ExecuteResult,
  ParseResult,
} from '@building-in-one/bio-command'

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

/** provider 声明的 dock 呈现细节；只描述，不建 DOM。 */
export interface CommandProviderDock {
  readonly tab?: CommandProviderDockTab
  readonly ariaLabel?: string
  readonly label?: string
  readonly hint?: string
  /** 根节点业务类名（如 `bio-cad-cmd`），与 `bio-ui-command-dock` 并存。 */
  readonly className?: string
  /** 历史行业务类名（如 `bio-cad-cmd-entry`）。 */
  readonly entryClassName?: string
  /** 历史/提示/输入框的业务类名，保留既有 CSS 选择器。 */
  readonly classNames?: {
    readonly history?: string
    readonly prompt?: string
    readonly input?: string
  }
  /** `data-role` 定位器；缺省用通用 `command-*`。 */
  readonly roles?: {
    readonly dock?: string
    readonly history?: string
    readonly prompt?: string
    readonly input?: string
  }
  /** 提示激活时的「完成 / 取消」chips；缺省就是这两项。 */
  readonly chips?: readonly { readonly label: string; readonly action?: string }[]
  /**
   * 订阅 provider 自己的历史/提示/键入来源（如 2D 的 window 事件桥）。
   *
   * 薄插件在 tab 挂载时调用一次；返回的函数在卸载时清理。命令服务本身不
   * 订阅任何领域事件。
   */
  readonly subscribe?: (sink: CommandProviderDockSink) => (() => void) | void
  /** 首屏补齐：tab 挂载时读一次当前提示（面板可能比命令晚挂）。 */
  readonly initialPrompt?: () => { readonly text: string; readonly active: boolean } | null
}

/** 薄插件交给 provider 的 dock 输出口。 */
export interface CommandProviderDockSink {
  /** 追加一条历史（`kind` 与命令库的五类一致）。 */
  append(kind: string, text: string): void
  /** 设置当前命令提示；`active=false` 收起。 */
  setPrompt(text: string, active: boolean): void
  /** 切到本标签并展开 dock（提示开始时用）。 */
  activate(): void
  /** 切到本标签、展开并把字符写进输入框（视口键入时用）。 */
  activateText(text: string): void
}

/** `cancel` 拿到的上下文：与执行请求同源，但不要求已解析文本。 */
export interface CommandProviderCancelRequest {
  readonly providerId: string
  readonly session: CommandSessionSnapshot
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
  /** 补全数据源；返回字符串或命令库的富候选。 */
  completion?(text: string): readonly CommandCompletionItem[] | readonly string[]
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
  /** 补全：优先 provider 的数据源，否则用命令注册表。 */
  complete(providerId: string, text: string): readonly (CommandCompletionItem | string)[]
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
  const providerOffs = new Map<string, readonly (() => void)[]>()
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
    const offs = definitions.map((definition) => () => {
      registry.unregister(definition.id)
    })
    providers.set(id, provider)
    providerOffs.set(id, offs)
    notifyProviders()
    let active = true
    return () => {
      if (!active) return
      active = false
      for (const off of providerOffs.get(id) ?? []) off()
      providerOffs.delete(id)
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
    if (provider !== null && typeof provider.completion === 'function') {
      try {
        const list = provider.completion(raw)
        return Array.isArray(list) ? list : []
      } catch (error) {
        console.warn('[bio-ui] 命令 provider 补全失败', error)
        return []
      }
    }
    return completeCommands(registry, raw, {
      ...(completionLimit === undefined ? {} : { limit: completionLimit }),
    })
  }

  function history(providerId: string): CommandHistory {
    const provider = providerOf(providerId)
    return historyStore.history(provider?.historyContext ?? providerId)
  }

  function session(providerId: string): CommandSessionSnapshot {
    return sessionOf(providerId).snapshot()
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
    history,
    session,
    dispose() {
      if (disposed) return
      disposed = true
      providerListeners.clear()
      for (const offs of providerOffs.values()) for (const off of offs) off()
      providerOffs.clear()
      providers.clear()
      sessions.clear()
      capabilities.clear()
    },
  }
}

/** 薄插件的默认 tab id，导出给插件与测试共用。 */
export const COMMAND_SERVICE_DEFAULT_TAB_ID = DEFAULT_TAB_ID
