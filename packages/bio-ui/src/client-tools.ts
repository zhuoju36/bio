/**
 * 客户端工具注册表：插件把"能对用户眼前这份状态做什么"声明给应用，
 * AI 助手与将来的命令面板从**同一张表**取，不再各自读全局变量。
 *
 * ## 为什么要有这张表
 *
 * 改造前工具只挂在 `window.__draftTools`：一个隐式全局、只能有一个写入者、
 * 没有重名保护，AI 面板与插件之间靠"谁先挂上"的时序约定工作。
 * 这张表把它变成一个**有生命周期**的注册面：
 *
 *  - 注册返回注销函数（插件卸载、面板重挂时能干净摘掉）；
 *  - 重名直接抛错（同一张表不允许两个实现，和 `bio-core` 的 `ToolRegistry` 同口径）；
 *  - `namespace` 显式声明归属（`cad` / 将来的 `struct`），调用方不必按名字猜来源。
 *
 * ## 与服务端工具表的关系
 *
 * 客户端插件**不 import `bio-core` 的 `ToolRegistryImpl`**：客户端模块由服务端
 * 原样下发，唯一契约是应用 facade。这张表用与 `ToolDescriptor` 相同的字段形状
 * （`parameters` 是 `ParamShape`），因此 `argsJsonSchema` 的投影规则可以直接复用；
 * AI 侧把客户端表与服务端 `/api/tools` 合成一张表，只是把两条来源拼起来。
 *
 * ## handler 的返回约定
 *
 * 三种都可以，按顺序判断：
 *
 *  1. 返回普通值（字符串 / 对象）→ 视为成功结果，文本由注册表 `JSON.stringify`；
 *  2. 返回 `{ ok: boolean, ... }` → 视为**完整结果**（CAD 的 `runTool` 就是这种），
 *     原样透传，因此参数校验、`requiresConfirmation` 等语义不会在注册层丢失；
 *  3. 抛错 → 变成 `{ ok: false, error }`，不把异常抛给模型循环。
 */

import { argsJsonSchema } from '@building-in-one/bio-core'

import { t } from './i18n.ts'
import type { ParamShape, ToolContent, ToolImpact } from '@building-in-one/bio-core'

/** 插件注册的一条客户端工具。 */
export interface ClientToolDescriptor {
  /** 工具名，点分层且以 `namespace.` 开头（例如 `cad.get_state`）。 */
  readonly name: string
  /** 归属命名空间（`cad` / `struct`）；调用方据此判断来源。 */
  readonly namespace: string
  /** 人读标题（面板与命令面板用）；模型侧看到的是 `description`。 */
  readonly title: string
  /** 给模型看的说明：什么时候该用我。 */
  readonly description: string
  /** 参数表，与 `bio-core` 的 `ToolDefinition.parameters` 同形。 */
  readonly parameters: ParamShape
  /** 影响面，决定是否需要用户确认。 */
  readonly impact: ToolImpact
  /** 执行体：拿参数、返回结果（约定见文件头）。 */
  readonly handler: (args: Readonly<Record<string, unknown>>) => unknown
}

/** 模型侧的 function schema（与 `bio-core` 的 `runTool` 投影一致）。 */
export interface ClientToolFunction {
  readonly name: string
  readonly description: string
  readonly parameters: ReturnType<typeof argsJsonSchema>
}

/** 一次客户端工具调用的成功结果。 */
export interface ClientToolSuccess {
  readonly ok: true
  readonly value: unknown
  readonly content: readonly ToolContent[]
}

/** 一次客户端工具调用的失败结果。 */
export interface ClientToolFailure {
  readonly ok: false
  readonly error: string
  readonly issues?: readonly string[]
  readonly requiresConfirmation?: true
  readonly impact?: ToolImpact
}

export type ClientToolOutcome = ClientToolSuccess | ClientToolFailure

/** 调用选项（与服务端/工具桥同口径：`confirmed` 由确认过用户的调用方给）。 */
export interface ClientToolCallOptions {
  readonly confirmed?: boolean
}

/**
 * 客户端工具注册表。
 *
 * 除 AI 循环需要的 `list()` / `functions()` / `call()` 外，还提供订阅：
 * AI 面板在工具表变化（插件晚挂载、工具注销）时重画工具清单，
 * 不需要轮询，也不会让"晚挂载的工具"永久不可见。
 */
export interface ClientToolRegistry {
  /** 注册一条工具，返回注销函数；重名/非法名字直接抛错。 */
  register(descriptor: ClientToolDescriptor): () => void
  /** 全部已登记工具，按登记顺序（顺序稳定，模型侧 KV 缓存才不会每轮失效）。 */
  list(): readonly ClientToolDescriptor[]
  /** 按名字查询。 */
  get(name: string): ClientToolDescriptor | undefined
  /** 模型侧 function schema。 */
  functions(): readonly ClientToolFunction[]
  /** 调用一条工具；**不抛错**，失败以 `{ ok: false }` 返回。 */
  call(name: string, args?: unknown, options?: ClientToolCallOptions): Promise<ClientToolOutcome>
  /** 订阅工具表变化（注册/注销），返回注销函数。 */
  subscribe(handler: () => void): () => void
  /** 注销全部工具（应用重建时用；插件自己的 disposer 仍然有效）。 */
  disposeAll(): void
}

/** 异常 → 一行可显示的文本。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 是否是普通对象（不含数组 / null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** handler 返回的 `{ ok, ... }` 是否是完整结果。 */
function isOutcome(value: unknown): value is ClientToolOutcome {
  return isRecord(value) && typeof value['ok'] === 'boolean'
}

/** 普通返回值 → 成功结果；文本统一成一条 `text` 内容。 */
function successOf(value: unknown): ClientToolSuccess {
  let text: string
  if (typeof value === 'string') text = value
  else {
    try {
      text = JSON.stringify(value) ?? String(value)
    } catch {
      text = String(value)
    }
  }
  return { ok: true, value, content: [{ type: 'text', text }] }
}

/** 参数必须是 JSON 对象；畸形参数变成可回给模型的错误。 */
function parseArgs(args: unknown): { readonly args: Record<string, unknown> } | { readonly error: string } {
  if (args === undefined) return { args: {} }
  if (!isRecord(args)) return { error: t('bio-ui.tools.15') }
  return { args }
}

/**
 * 造一张客户端工具注册表。
 *
 * @param options.warn 契约问题（例如注销一个已被替换的同名工具）的告警出口；
 *   缺省不打印——测试里不该因为契约告警污染输出。
 */
export function createClientToolRegistry(
  options: { readonly warn?: (message: string) => void } = {},
): ClientToolRegistry {
  const warn = options.warn ?? (() => {})
  /** 名字 → 描述符。Map 保证登记顺序即 `list()` 顺序。 */
  const tools = new Map<string, ClientToolDescriptor>()
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        // 一个订阅者坏了不该让其它订阅者（以及注册动作本身）失败
        warn(t('bio-ui.tools.12', { error: messageOf(error) }))
      }
    }
  }

  const requireDescriptor = (descriptor: ClientToolDescriptor): void => {
    if (!isRecord(descriptor)) throw new Error(t('bio-ui.tools.1'))
    if (typeof descriptor.name !== 'string' || descriptor.name === '') {
      throw new Error(t('bio-ui.tools.2'))
    }
    if (typeof descriptor.namespace !== 'string' || descriptor.namespace === '') {
      throw new Error(t('bio-ui.tools.3', { name: descriptor.name }))
    }
    if (!descriptor.name.startsWith(`${descriptor.namespace}.`)) {
      throw new Error(
        t('bio-ui.tools.4', { name: descriptor.name, namespace: descriptor.namespace }),
      )
    }
    if (typeof descriptor.title !== 'string' || descriptor.title === '') {
      throw new Error(t('bio-ui.tools.5', { name: descriptor.name }))
    }
    if (typeof descriptor.description !== 'string') {
      throw new Error(t('bio-ui.tools.6', { name: descriptor.name }))
    }
    if (!isRecord(descriptor.parameters)) {
      throw new Error(t('bio-ui.tools.7', { name: descriptor.name }))
    }
    if (
      descriptor.impact !== 'read' &&
      descriptor.impact !== 'reversible' &&
      descriptor.impact !== 'irreversible'
    ) {
      throw new Error(t('bio-ui.tools.8', { name: descriptor.name, impact: String(descriptor.impact) }))
    }
    if (typeof descriptor.handler !== 'function') {
      throw new Error(t('bio-ui.tools.9', { name: descriptor.name }))
    }
    if (tools.has(descriptor.name)) {
      throw new Error(t('bio-ui.tools.10', { name: descriptor.name }))
    }
  }

  const registry: ClientToolRegistry = {
    register(descriptor) {
      requireDescriptor(descriptor)
      tools.set(descriptor.name, descriptor)
      notify()
      let active = true
      return () => {
        // 幂等：重复注销不抛错，也不该误删后来登记的同名工具
        if (!active) return
        active = false
        if (tools.get(descriptor.name) !== descriptor) {
          warn(t('bio-ui.tools.11', { name: descriptor.name }))
          return
        }
        tools.delete(descriptor.name)
        notify()
      }
    },

    list() {
      return [...tools.values()]
    },

    get(name) {
      return tools.get(name)
    },

    functions() {
      return [...tools.values()].map((descriptor) => ({
        name: descriptor.name,
        description: descriptor.description,
        parameters: argsJsonSchema(descriptor.parameters),
      }))
    },

    async call(name, args, callOptions = {}) {
      const descriptor = tools.get(name)
      if (descriptor === undefined) {
        const available = [...tools.keys()].join('、')
        return {
          ok: false,
          error:
            available === ''
              ? t('bio-ui.tools.13', { name })
              : t('bio-ui.tools.14', { name, available }),
        }
      }

      const parsed = parseArgs(args)
      if ('error' in parsed) return { ok: false, error: parsed.error }

      // 与 `bio-core` 的 `runTool` 同一条闸门：只拦不可恢复操作；
      // 可逆操作由 AI 循环的"提案"负责，注册层不重复问。
      if (descriptor.impact === 'irreversible' && callOptions.confirmed !== true) {
        return {
          ok: false,
          error: t('bio-ui.tools.16', { name: descriptor.name }),
          requiresConfirmation: true,
          impact: descriptor.impact,
        }
      }

      let result: unknown
      try {
        result = await descriptor.handler(parsed.args)
      } catch (error) {
        return { ok: false, error: messageOf(error) }
      }
      return isOutcome(result) ? result : successOf(result)
    },

    subscribe(handler) {
      if (typeof handler !== 'function') return () => {}
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    },

    disposeAll() {
      if (tools.size === 0) return
      tools.clear()
      notify()
    },
  }

  return registry
}
