import { Service } from '@zhuoju36/bio-sdk'
import type { Context } from '@zhuoju36/bio-sdk'
import { defineConfig } from '@zhuoju36/bio-core'

/**
 * AI 助手插件（服务端半边）。
 *
 * 按 [ADR-0016](../../../docs/adr/0016-llm-as-caller.md)，模型是**一等调用方**：
 * 它不持有状态、不做判定，只负责把人的意图翻译成一串工具调用。
 * 能力表由别的插件提供（`window.__draftTools`），这里只做一件事——
 * **把对话转发给模型，把密钥留在服务端**。
 *
 * 密钥不进浏览器是刻意的：浏览器能读到的东西，用户也能读到，
 * 而一个能花额度的 key 不该出现在页面里。
 */

/**
 * 插件配置。
 *
 * 走 `defineConfig` 之后设置页自动出现，不需要写界面代码（ADR-0013）。
 */
export const AI_CONFIG = defineConfig({
  label: 'AI 助手',
  description: '用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。',
  fields: {
    baseUrl: {
      kind: 'string',
      label: '接口地址',
      default: 'https://api.deepseek.com',
      description: 'OpenAI 兼容的服务根地址；路径会自动补 /chat/completions',
    },
    model: {
      kind: 'string',
      label: '模型',
      default: 'deepseek-chat',
      description: '要调用的模型名',
    },
    apiKey: {
      kind: 'string',
      label: 'API Key',
      default: '',
      description: '留空则读 BIO_AI_API_KEY（推荐，密钥不写进配置文件）',
    },
  },
})

/** 对话角色。 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** 模型发起的工具调用（OpenAI 形状）。 */
export interface ToolCall {
  readonly id: string
  readonly type: 'function'
  readonly function: { readonly name: string; readonly arguments: string }
}

/** 一条对话消息。`content` 在只有工具调用时可以是 `null`。 */
export interface ChatMessage {
  readonly role: ChatRole
  readonly content: string | null
  readonly tool_calls?: readonly ToolCall[]
  readonly tool_call_id?: string
}

/** 交给模型的工具声明（OpenAI 形状）。 */
export interface ToolSchema {
  readonly type: 'function'
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: unknown
  }
}

/** 一轮请求。 */
export interface ChatRequest {
  readonly messages: readonly ChatMessage[]
  /** 模型可调用的工具；省略表示纯对话。 */
  readonly tools?: readonly ToolSchema[]
}

/** 一轮回复。 */
export interface ChatReply {
  readonly message: ChatMessage
  /** 供应商的结束原因，原样带回（`stop` / `tool_calls` / `length`…）。 */
  readonly finishReason: string
  readonly usage?: {
    readonly promptTokens: number
    readonly completionTokens: number
  }
}

/** `ctx.ai` 的服务面。 */
export interface AiService {
  /** 实际使用的模型名。 */
  readonly model: string
  /** 是否配了可用的密钥。 */
  readonly configured: boolean
  /** 转发一轮对话。 */
  chat(request: ChatRequest): Promise<ChatReply>
}

declare module 'cordis' {
  interface Context {
    ai: AiService
  }
}

interface AiPluginConfig {
  readonly baseUrl?: string
  readonly model?: string
  readonly apiKey?: string
}

/** 供应商返回体的最小形状（只取用到的字段）。 */
interface ProviderResponse {
  readonly choices?: readonly {
    readonly message?: {
      readonly role?: string
      readonly content?: string | null
      readonly tool_calls?: readonly ToolCall[]
    }
    readonly finish_reason?: string
  }[]
  readonly usage?: {
    readonly prompt_tokens?: number
    readonly completion_tokens?: number
  }
}

/** 请求超时：模型偶尔会卡住，卡住时必须能报错而不是永远转圈。 */
const TIMEOUT_MS = 120_000

/**
 * `fetch` 的最小表面。
 *
 * 收窄成这个形状是为了能用假实现单测归一化逻辑——
 * 真正的 `fetch` 结构上满足它。
 */
export type FetchLike = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
) => Promise<{
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json(): Promise<unknown>
}>

/** 发一轮请求所需的全部输入。 */
export interface CompletionOptions {
  readonly baseUrl: string
  /** 未配置时为 `undefined`，函数会给出可操作的错误。 */
  readonly apiKey: string | undefined
  readonly model: string
  readonly request: ChatRequest
  /** 测试注入用；缺省用全局 `fetch`。 */
  readonly fetchImpl?: FetchLike
}

/**
 * 发一轮对话并归一化供应商的返回。
 *
 * 单独抽出来（而不是写在 Service 里）是为了能测：这一层最容易出错的
 * 不是网络，而是"content 为 null 但有 tool_calls"这类形状问题。
 */
export async function requestChatCompletion(options: CompletionOptions): Promise<ChatReply> {
  const { apiKey, model, request } = options
  if (apiKey === undefined) {
    throw new Error(
      '缺少模型 API Key：请在设置里填「API Key」，或设置 BIO_AI_API_KEY 环境变量。',
    )
  }
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike)
  const baseUrl = options.baseUrl.replace(/\/+$/, '')

  const body: Record<string, unknown> = { model, messages: request.messages }
  if (request.tools !== undefined && request.tools.length > 0) {
    body['tools'] = request.tools
    body['tool_choice'] = 'auto'
  }

  const response = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 400)
    throw new Error(`模型接口返回 ${response.status}：${detail}`)
  }

  const payload = (await response.json()) as ProviderResponse
  const choice = payload.choices?.[0]
  if (choice === undefined) {
    throw new Error('模型接口没有返回任何候选（choices 为空）')
  }

  return {
    message: {
      role: 'assistant',
      content: choice.message?.content ?? null,
      ...(choice.message?.tool_calls === undefined
        ? {}
        : { tool_calls: choice.message.tool_calls }),
    },
    finishReason: choice.finish_reason ?? 'stop',
    ...(payload.usage === undefined
      ? {}
      : {
          usage: {
            promptTokens: payload.usage.prompt_tokens ?? 0,
            completionTokens: payload.usage.completion_tokens ?? 0,
          },
        }),
  }
}

export default class AiPlugin extends Service implements AiService {
  static inject = ['bio']
  static Config = AI_CONFIG

  readonly model: string
  private readonly baseUrl: string
  private readonly apiKey: string | undefined

  constructor(ctx: Context, config: AiPluginConfig = {}) {
    super(ctx, 'ai')
    this.baseUrl = (config.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '')
    this.model = config.model || 'deepseek-chat'
    // 配置里的值优先；空串视为"未设置"，回退到环境变量（与 cad 的 wasm 路径同一套规则）
    this.apiKey = config.apiKey || process.env['BIO_AI_API_KEY'] || undefined
  }

  get configured(): boolean {
    return this.apiKey !== undefined
  }

  async chat(request: ChatRequest): Promise<ChatReply> {
    return requestChatCompletion({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: this.model,
      request,
    })
  }
}
