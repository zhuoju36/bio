import { readFile } from 'node:fs/promises'

import type { ChatReply, ChatRequest, ProviderChatMessage, ToolCall } from './index.ts'

/**
 * 仅用于测试 / 演示的**脚本化假 provider**（`AI_PROVIDER=fake`）。
 *
 * 真模型不可复现：同一句话可能这轮调工具、下轮不调；"停止"测试还要求
 * "永远不结束"。所以验收要有一个**按请求顺序**返回预设 delta / tool_calls 的
 * 假实现，才能把流式、停止、队列、计划、复核这些状态机钉成确定性检查。
 *
 * 安全边界（生产配置不受影响）：
 * - 只有环境变量 `AI_PROVIDER=fake` 才会启用（配置里的 provider 只有
 *   deepseek / kimi，没有 fake 选项）；
 * - 脚本路径只从 `AI_FAKE_SCRIPT` 读，缺省用一个"已收到"的固定回复；
 * - 本模块不接触密钥、不发网络请求。
 *
 * ## 脚本格式
 *
 * ```json
 * {
 *   "delayMs": 10,
 *   "chunkChars": 4,
 *   "rules": [
 *     {
 *       "id": "stream",
 *       "role": "modeler",             // 可选：只匹配该角色
 *       "match": "逐字输出",           // 可选：匹配最后一条 user 消息的子串
 *       "steps": [
 *         { "content": "这是逐字输出。", "chunkChars": 2, "delayMs": 20 },
 *         { "toolCalls": [{ "name": "struct_get_document", "arguments": {} }] }
 *       ],
 *       "repeatLast": true             // 可选：步骤用完后重复最后一步（默认 true）
 *     }
 *   ],
 *   "default": { "content": "（fake）已收到。" }
 * }
 * ```
 *
 * `neverEnd: true` 的步骤会一直重复输出 `content`，直到调用方 abort——
 * 这就是"生成中停止"的测试夹具。
 */

/** 假工具调用声明（名字用**模型侧**的合法名：点号会变成下划线）。 */
export interface FakeToolCallSpec {
  readonly name: string
  readonly arguments?: unknown
}

/** 假回复的一步。 */
export interface FakeStep {
  readonly content?: string
  readonly toolCalls?: readonly FakeToolCallSpec[]
  /** 整步开始前的等待；也用于"生成得够慢，来得及排队"。 */
  readonly delayMs?: number
  /** 每次 delta 的字符数；越小越像逐字。 */
  readonly chunkChars?: number
  /** 永远不结束（只有 abort 才会停）。 */
  readonly neverEnd?: boolean
  /** 让 provider 抛错（模拟上游失败；用于"任务失败 → 暂停"的验收）。 */
  readonly error?: string
}

/** 一条匹配规则。 */
export interface FakeRule {
  readonly id?: string
  readonly role?: string
  readonly match?: string
  readonly steps: readonly FakeStep[]
  readonly repeatLast?: boolean
}

/** 脚本文件。 */
export interface FakeScript {
  readonly rules?: readonly FakeRule[]
  readonly default?: FakeStep | readonly FakeStep[]
  readonly delayMs?: number
  readonly chunkChars?: number
}

/** 调用方传进来的角色（与 HTTP 路由的 `role` 同值；普通对话缺省）。 */
export interface FakeCallOptions {
  readonly role?: string
  readonly signal?: AbortSignal
  readonly onDelta?: (text: string) => void
}

/** 假 provider 的服务面（与 `AiService` 的 chat / chatStream 同签名）。 */
export interface FakeProvider {
  chat(request: ChatRequest, options?: FakeCallOptions): Promise<ChatReply>
  chatStream(request: ChatRequest, options?: FakeCallOptions): Promise<ChatReply>
}

/** 默认脚本：不配置时也能回答，避免"fake 模式一启动就崩"。 */
const DEFAULT_STEP: FakeStep = {
  content: '（fake provider）这是脚本化回复；当前没有配置 AI_FAKE_SCRIPT。',
}

/** 中止错误（与 fetch 的 AbortError 同名）。 */
function abortError(): Error {
  const error = new Error('假 provider 的流被中止')
  error.name = 'AbortError'
  return error
}

/** 可中止的 sleep：abort 时立刻醒来并抛，而不是等定时器走完。 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted === true) return Promise.reject(abortError())
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = () => {
      cleanup()
      reject(abortError())
    }
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 最后一条 user 消息的正文（没有时返回空串）。 */
export function lastUserText(messages: readonly ProviderChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    if (typeof message.content === 'string') return message.content
    if (Array.isArray(message.content)) {
      // 多模态请求的 user content 是 content parts：假脚本仍按文字部分匹配规则。
      return message.content
        .filter((part) => part.type === 'text')
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('')
    }
    return ''
  }
  return ''
}

/** 一条消息是否匹配规则（role / match 两个可选条件都满足才算）。 */
export function ruleMatches(rule: FakeRule, userText: string, role?: string): boolean {
  if (rule.role !== undefined && rule.role !== role) return false
  if (rule.match !== undefined && rule.match !== '' && !userText.includes(rule.match)) return false
  return true
}

/** 把 tool_calls 声明变成 OpenAI 形状；id 稳定可复现（同一序号 + 同名）。 */
function toToolCalls(specs: readonly FakeToolCallSpec[], sequence: number): ToolCall[] {
  return specs.map((spec, index) => ({
    id: `fake_${sequence}_${index}`,
    type: 'function' as const,
    function: {
      name: spec.name,
      arguments:
        typeof spec.arguments === 'string' ? spec.arguments : JSON.stringify(spec.arguments ?? {}),
    },
  }))
}

/**
 * 造一个按脚本回复的假 provider。
 *
 * 每个规则独立消费自己的步骤游标：同一段用户文本再次出现时会继续往后走，
 * 这样"模型先读后写"这类多步循环就可以写成一条规则里的 `steps`。
 */
export function createFakeProvider(
  script: FakeScript,
  options: { readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {},
): FakeProvider {
  const wait = options.sleep ?? sleep
  const ruleCursors = new Map<number, number>()
  const defaultCursor = { value: 0 }
  let sequence = 0

  const defaultSteps = (): readonly FakeStep[] => {
    const fallback = script.default
    if (fallback === undefined) return [DEFAULT_STEP]
    // `Array.isArray` 对 `readonly T[]` 不做收窄，这里显式分派
    if (Array.isArray(fallback)) return fallback as readonly FakeStep[]
    return [fallback as FakeStep]
  }

  /** 找出这一步该用什么。步骤耗尽时按 repeatLast（默认 true）重复最后一步。 */
  const pickStep = (
    request: ChatRequest,
    role?: string,
  ): { step: FakeStep; ruleIndex: number | undefined } => {
    const userText = lastUserText(request.messages)
    const rules = Array.isArray(script.rules) ? script.rules : []
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index]
      if (rule === undefined || !ruleMatches(rule, userText, role)) continue
      const declaredSteps: readonly FakeStep[] = Array.isArray(rule.steps) ? rule.steps : []
      const steps = declaredSteps.filter((step): step is FakeStep => step !== undefined)
      if (steps.length === 0) continue
      const cursor = ruleCursors.get(index) ?? 0
      if (cursor < steps.length) {
        ruleCursors.set(index, cursor + 1)
        return { step: steps[cursor] as FakeStep, ruleIndex: index }
      }
      // 用完即止的规则：让后面的规则 / default 接手，而不是硬塞一个内置回复
      if (rule.repeatLast === false) continue
      ruleCursors.set(index, cursor + 1)
      return { step: steps[steps.length - 1] as FakeStep, ruleIndex: index }
    }
    const steps = defaultSteps()
    const step = steps[Math.min(defaultCursor.value, steps.length - 1)] as FakeStep
    if (defaultCursor.value < steps.length) defaultCursor.value += 1
    return { step, ruleIndex: undefined }
  }

  const replyOf = (step: FakeStep): ChatReply => {
    sequence += 1
    const toolCalls = Array.isArray(step.toolCalls) ? toToolCalls(step.toolCalls, sequence) : []
    const content = typeof step.content === 'string' ? step.content : ''
    return {
      message: {
        role: 'assistant',
        content: content === '' ? null : content,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      },
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    }
  }

  const stepDelay = (step: FakeStep): number =>
    typeof step.delayMs === 'number' && step.delayMs >= 0
      ? step.delayMs
      : typeof script.delayMs === 'number' && script.delayMs >= 0
        ? script.delayMs
        : 5

  const chunkSize = (step: FakeStep): number => {
    if (typeof step.chunkChars === 'number' && step.chunkChars > 0) return Math.floor(step.chunkChars)
    if (typeof script.chunkChars === 'number' && script.chunkChars > 0) {
      return Math.floor(script.chunkChars)
    }
    return 6
  }

  return {
    async chat(request, callOptions = {}) {
      const { step } = pickStep(request, callOptions.role)
      await wait(stepDelay(step), callOptions.signal)
      if (typeof step.error === 'string' && step.error !== '') throw new Error(step.error)
      return replyOf(step)
    },

    async chatStream(request, callOptions = {}) {
      const { step } = pickStep(request, callOptions.role)
      const content = typeof step.content === 'string' ? step.content : ''
      const perChunk = chunkSize(step)
      const delay = stepDelay(step)
      let emitted = ''

      if (step.neverEnd === true) {
        // 永远不结束：每轮输出同样一段文本，直到 abort。验收据此断言
        // "停止后 1 秒内没有新 delta"——不是靠猜时间，而是真的还有没有输出。
        for (;;) {
          await wait(delay, callOptions.signal)
          if (content !== '') callOptions.onDelta?.(content)
          emitted += content
        }
      }

      if (typeof step.error === 'string' && step.error !== '') {
        await wait(delay, callOptions.signal)
        throw new Error(step.error)
      }

      if (content !== '') {
        for (let offset = 0; offset < content.length; offset += perChunk) {
          await wait(delay, callOptions.signal)
          const piece = content.slice(offset, offset + perChunk)
          callOptions.onDelta?.(piece)
          emitted += piece
        }
      } else {
        await wait(delay, callOptions.signal)
      }
      const reply = replyOf(step)
      // 流式下 message.content 用实际发出的文本（与 onDelta 对账）；
      // 工具调用的参数在最后一片才完整，因此与一次性调用同形返回。
      if (reply.message.content !== null) {
        return {
          ...reply,
          message: { ...reply.message, content: emitted },
        }
      }
      return reply
    },
  }
}

/**
 * 从 JSON 文件读脚本。
 *
 * 解析失败必须**说清路径与原因**：fake 模式是测试夹具，脚本写坏了却静默
 * 用默认回复，验收会以一种完全无关的方式失败。
 */
export async function loadFakeScriptFromFile(path: string | undefined): Promise<FakeScript> {
  if (path === undefined || path === '') return { default: DEFAULT_STEP }
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new Error(
      `AI_PROVIDER=fake 但读不到 AI_FAKE_SCRIPT 脚本 ${path}：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `AI_FAKE_SCRIPT 脚本不是合法 JSON（${path}）：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`AI_FAKE_SCRIPT 脚本必须是一个 JSON 对象（${path}）`)
  }
  return parsed as FakeScript
}
