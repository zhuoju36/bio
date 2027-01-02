import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ChatMessage } from '@building-in-one/bio-plugin-ai'

import { parseImageAttachments } from './ai-images.ts'
import {
  validatePlan,
} from './ai-plan.ts'
import type {
  Plan,
  PlanIssue,
  PlanStatus,
  PlanToolInfo,
  TaskStatus,
} from './ai-plan.ts'

/**
 * AI 会话与**只追加事件日志**的服务端存储（ADR-0039）。
 *
 * 一条会话 = 消息快照 + 当前计划/任务状态 + 事件日志。事件是回放与排障的
 * 唯一事实来源：界面刷新后先读快照，再按 `after` 游标补齐事件；进程重启后
 * 从 `DATA_DIR/ai-sessions/<id>.json` 恢复（原子写：临时文件 + rename）。
 *
 * 容量上限：每个会话的事件序列化后最多 **2 MB**。超出时从**最旧**开始裁剪，
 * 并记录 `trimmedThrough`——回放方拿到 `truncated:true` 就知道"前面还有，
 * 但已经不在日志里了"，而不是把缺失当成"什么都没发生"。消息快照与当前计划
 * 不参与裁剪（它们才是恢复界面所需的最小状态）。
 *
 * 写入策略：内存先行、磁盘异步串行。路由拿到 `append` 的返回就能回 200，
 * 不需要为每次 delta 等一次 fsync；`flush()` 供测试与关停时等待落盘。
 */

/** 会话 id 的合法形状（同时用于文件名，必须排除路径分隔符与 `..`）。 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/

/**
 * profile id 的合法形状（写进会话 id 与文件内容）。
 *
 * 会话按专业隔离：id 里带 profile 段（`s-struct-<hex>`），并且落盘的
 * `profileId` 会在路由层与请求的 `?profileId=` 对账——两个专业不会因为
 * 本地存储被复制/手改而互相读到对方的会话。
 */
export const PROFILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** 是否是合法 profile id。 */
export function isValidProfileId(value: unknown): value is string {
  return typeof value === 'string' && PROFILE_ID_PATTERN.test(value)
}

/** 事件类型。前 13 个是规格要求，后 5 个用于队列 / 复核 / 规则记录 / 会话备注。 */
export const AI_EVENT_TYPES = [
  'turn_started',
  'step_started',
  'assistant_delta',
  'tool_called',
  'tool_result',
  'step_finished',
  'turn_finished',
  'turn_stopped',
  'plan_proposed',
  'plan_approved',
  'plan_returned',
  'task_changed',
  'subagent_message',
  'queue_changed',
  'steer_injected',
  'review_verdict',
  'rules_applied',
  'session_note',
] as const
export type AiEventType = (typeof AI_EVENT_TYPES)[number]

/** 一条事件。`seq` 由服务端单调分配，回放只看它。 */
export interface AiSessionEvent {
  readonly seq: number
  readonly at: string
  readonly type: string
  readonly role?: string
  readonly data?: unknown
}

/** 客户端追加事件时的输入（`seq`/`at` 由服务端补）。 */
export interface AiSessionEventInput {
  readonly type: string
  readonly role?: string
  readonly data?: unknown
}

/** 最近一次 turn 的登记（刷新后据此判断"上次被中断"）。 */
export interface LastTurnState {
  readonly id: string
  readonly role?: string
  readonly status: 'running' | 'finished' | 'stopped'
  readonly startedAt: string
  readonly finishedAt?: string
}

/** 一条实际注入的规则包记录（P291：按 turn 记录 `{id,version,sha256}`）。 */
export interface AiRuleRecord {
  readonly id: string
  readonly version: string
  readonly sha256: string
}

/**
 * 最近一次 turn 生效的规则包（快照里可读；事件 `rules_applied` 的投影）。
 *
 * `truncated` / `omitted` 是排障用的“为什么某条规则没完整进 system”：
 * 规则段有字符预算，超出会被截断或省略，不能静默。
 */
export interface AiRulesAppliedState {
  readonly turnId?: string
  readonly profile?: string
  readonly rules: readonly AiRuleRecord[]
  readonly truncated: readonly string[]
  readonly omitted: readonly string[]
  readonly chars?: number
  readonly at: string
}

/**
 * 会话级模型选择。`null`（快照里始终存在）表示“跟随设置页默认值”。
 *
 * `provider` 一并保存是为了在设置页切换服务商后识别旧覆盖已失效：模型 id
 * 可能在不同服务商间重名，不能只凭 model 判断。`reasoningEffort` 省略表示
 * 使用该模型的默认档位。
 */
export interface AiSessionModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** 快照（GET /api/ai/session/:id）。 */
export interface AiSessionSnapshot {
  readonly id: string
  /** 创建该会话的 profile；旧会话（P273 之前）可能没有这个字段。 */
  readonly profileId?: string
  readonly createdAt: string
  readonly updatedAt: string
  /** `running` = 有在途 step；`stopped` = 最近一次 turn 被停止；否则 `idle`。 */
  readonly status: 'idle' | 'running' | 'stopped'
  /** 服务端没有在途流，但上次 turn 没结束（刷新 / 进程重启）→ true。 */
  readonly interrupted: boolean
  readonly messages: readonly ChatMessage[]
  readonly plan: Plan | null
  readonly planStatus: PlanStatus | null
  readonly planReason?: string
  readonly taskStatus: Readonly<Record<string, TaskStatus>>
  readonly lastTurn: LastTurnState | null
  /** 最近一次 turn 生效的规则包；旧会话（P291 之前）没有这个字段时为 null。 */
  readonly lastRules: AiRulesAppliedState | null
  /** 会话级模型选择；`null` = 跟随设置页的全局默认。旧会话文件缺字段时为 null。 */
  readonly modelSelection: AiSessionModelSelection | null
  readonly events: {
    readonly cursor: number
    readonly trimmedThrough: number
    readonly recent: readonly AiSessionEvent[]
  }
}

/** 事件回放结果。 */
export interface AiEventsPage {
  readonly events: readonly AiSessionEvent[]
  readonly cursor: number
  readonly trimmedThrough: number
  /** 请求的 after 早于已裁剪边界：前面的日志已经不在磁盘上。 */
  readonly truncated: boolean
}

/** 计划操作的结果。 */
export type PlanActionResult =
  | { readonly ok: true; readonly snapshot: AiSessionSnapshot }
  | {
      readonly ok: false
      readonly status: 400 | 404 | 409
      readonly code: string
      readonly error: string
      readonly issues?: readonly PlanIssue[]
    }

/** 存储错误（带稳定 code，HTTP 层据此映射状态码）。 */
export class AiSessionError extends Error {
  readonly code: 'invalid-id' | 'not-found' | 'bad-input'
  constructor(code: 'invalid-id' | 'not-found' | 'bad-input', message: string) {
    super(message)
    this.name = 'AiSessionError'
    this.code = code
  }
}

/** 可选依赖（测试注入时钟 / 告警）。 */
export interface AiSessionStoreOptions {
  readonly dir: string
  /** 每个会话的事件字节上限，默认 2 MB。 */
  readonly maxEventBytes?: number
  readonly now?: () => Date
  /** 快照里带多少条最近事件，默认 50。 */
  readonly recentEvents?: number
  readonly warn?: (message: string) => void
  /** 事件 data 的单条上限（超过时折叠成截断标记），默认 64 KB。 */
  readonly maxEventDataBytes?: number
}

const DEFAULT_MAX_EVENT_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_EVENT_DATA_BYTES = 64 * 1024
const DEFAULT_RECENT_EVENTS = 50
/** 消息快照上限：长会话不应把会话文件撑爆；界面只需要最近上下文。 */
const MESSAGE_LIMIT = 400

/** 内部记录：对外只给快照，避免路由/测试改到内部状态。 */
interface SessionRecord {
  id: string
  /** 创建时绑定的 profile id（P273：会话按专业隔离）。 */
  profileId?: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
  plan: Plan | null
  planStatus: PlanStatus | null
  planReason: string | undefined
  planIssues: PlanIssue[]
  taskStatus: Record<string, TaskStatus>
  lastTurn: LastTurnState | null
  lastRules: AiRulesAppliedState | null
  modelSelection: AiSessionModelSelection | null
  events: AiSessionEvent[]
  nextSeq: number
  trimmedThrough: number
  eventBytes: number
  runningSteps: number
  stopRequested: boolean
  /** 在途流的中止句柄（不落盘）。 */
  active: Set<AbortController>
}

/** 判断是否是合法会话 id。 */
export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}

/**
 * 生成一个会话 id：`s-<profile>-<16 位十六进制>`（无 profile 时为 `s-anon-…`）。
 *
 * 把 profile 写进 id 本身就是一层隔离：即使某处错误地复用了另一个专业的
 * localStorage id，服务端也能从 id / 记录里的 `profileId` 识别出不匹配。
 */
export function createSessionId(profileId?: string): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const segment = isValidProfileId(profileId) ? profileId.toLowerCase() : 'anon'
  return `s-${segment}-${hex}`
}

/** 事件类型是否已知（未知类型仍然保存——向前兼容，只是单测里可断言）。 */
export function isKnownEventType(value: unknown): value is AiEventType {
  return typeof value === 'string' && (AI_EVENT_TYPES as readonly string[]).includes(value)
}

/** 一条事件输入的基本校验（不抛：畸形输入变成 `bad-input`）。 */
function normalizeEventInput(input: unknown): AiSessionEventInput {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new AiSessionError('bad-input', '事件必须是 JSON 对象。')
  }
  const record = input as Record<string, unknown>
  const type = record['type']
  if (typeof type !== 'string' || type.trim() === '') {
    throw new AiSessionError('bad-input', '事件缺少 type。')
  }
  return {
    type,
    ...(typeof record['role'] === 'string' && record['role'] !== ''
      ? { role: record['role'] }
      : {}),
    ...(record['data'] === undefined ? {} : { data: record['data'] }),
  }
}

/** data 的 JSON 深拷贝 + 单条上限。坏数据（循环引用）退化成一条说明。 */
function normalizeEventData(value: unknown, maxBytes: number): unknown {
  if (value === undefined) return undefined
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    return { truncated: true, reason: '事件 data 不是可序列化的 JSON' }
  }
  if (text.length > maxBytes) {
    return { truncated: true, reason: `事件 data 超过 ${maxBytes} 字节，已折叠`, preview: text.slice(0, 400) }
  }
  return JSON.parse(text) as unknown
}

/** 消息快照的清洗：只保留协议认识的字段，畸形条目跳过。 */
function normalizeMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return []
  const out: ChatMessage[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const message = item as Record<string, unknown>
    const role = message['role']
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') continue
    const content = typeof message['content'] === 'string' ? message['content'] : null
    // 会话快照只保留附件引用，不存 base64；畸形附件忽略而不是丢掉整条消息。
    const parsedAttachments = parseImageAttachments(message['attachments'])
    const attachments =
      parsedAttachments.ok && role === 'user' ? parsedAttachments.attachments : []
    const toolCalls = Array.isArray(message['tool_calls']) ? message['tool_calls'] : undefined
    const toolCallId =
      typeof message['tool_call_id'] === 'string' ? message['tool_call_id'] : undefined
    out.push({
      role,
      content,
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(toolCalls === undefined ? {} : { tool_calls: toolCalls as never }),
      ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }),
    })
  }
  return out.slice(-MESSAGE_LIMIT)
}

/** 规则记录里单个字段的清洗：只接受非空字符串，长度截到 200。 */
function ruleText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : ''
}

/** `rules_applied` 事件 data → 快照可读的规则记录；畸形输入返回 null。 */
function rulesAppliedOf(value: unknown, at: string): AiRulesAppliedState | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const data = value as Record<string, unknown>
  const rawRules = Array.isArray(data['rules']) ? data['rules'] : []
  const rules: AiRuleRecord[] = []
  for (const raw of rawRules) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as Record<string, unknown>
    const id = ruleText(entry['id'])
    if (id === '') continue
    rules.push({
      id,
      version: ruleText(entry['version']),
      sha256: ruleText(entry['sha256']),
    })
    if (rules.length >= 64) break
  }
  const truncated = (Array.isArray(data['truncated']) ? data['truncated'] : [])
    .map(ruleText)
    .filter((id) => id !== '')
  const omitted = (Array.isArray(data['omitted']) ? data['omitted'] : [])
    .map(ruleText)
    .filter((id) => id !== '')
  const turnId = ruleText(data['turnId'])
  const profile = ruleText(data['profile'])
  const chars = Number.isInteger(data['chars']) ? (data['chars'] as number) : undefined
  // 事件回放给 `at`（服务端事件时间）；从磁盘恢复时 data 里有落盘的 at，优先它。
  const storedAt = ruleText(data['at']) !== '' ? ruleText(data['at']) : at
  return {
    ...(turnId === '' ? {} : { turnId }),
    ...(profile === '' ? {} : { profile }),
    rules,
    truncated,
    omitted,
    ...(chars === undefined ? {} : { chars }),
    at: storedAt,
  }
}

/** 快照里的规则记录按值拷贝，避免调用方改到内部状态。 */
function cloneRulesApplied(value: AiRulesAppliedState | null): AiRulesAppliedState | null {
  if (value === null) return null
  return {
    ...value,
    rules: value.rules.map((rule) => ({ ...rule })),
    truncated: [...value.truncated],
    omitted: [...value.omitted],
  }
}

/**
 * 归一化磁盘 / 请求里的模型选择；形状不完整时返回 `null`（旧会话默认值）。
 *
 * 这里只做形状归一化，不校验模型是否在目录里：目录读取依赖网络，而旧会话
 * 的合法选择不应因为服务商 `/models` 临时不可用而丢掉。语义校验在写入会话
 * 的 HTTP 路由完成。
 */
function normalizeModelSelection(value: unknown): AiSessionModelSelection | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = value as Record<string, unknown>
  const provider = typeof raw['provider'] === 'string' ? raw['provider'].trim() : ''
  const model = typeof raw['model'] === 'string' ? raw['model'].trim() : ''
  if (provider === '' || model === '') return null
  const effort = typeof raw['reasoningEffort'] === 'string' ? raw['reasoningEffort'].trim() : ''
  return {
    provider,
    model,
    ...(effort === '' ? {} : { reasoningEffort: effort }),
  }
}

/** 从磁盘 JSON 还原记录；缺字段用默认值（旧文件 / 手工改坏也能起来）。 */
function recordFromDisk(raw: unknown, fallbackId: string): SessionRecord | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const parsed = raw as Record<string, unknown>
  const id = typeof parsed['id'] === 'string' && isValidSessionId(parsed['id']) ? parsed['id'] : fallbackId
  if (!isValidSessionId(id)) return null
  const events: AiSessionEvent[] = []
  if (Array.isArray(parsed['events'])) {
    for (const item of parsed['events']) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
      const event = item as Record<string, unknown>
      if (typeof event['type'] !== 'string' || typeof event['seq'] !== 'number') continue
      events.push({
        seq: event['seq'],
        at: typeof event['at'] === 'string' ? event['at'] : new Date(0).toISOString(),
        type: event['type'],
        ...(typeof event['role'] === 'string' ? { role: event['role'] } : {}),
        ...(event['data'] === undefined ? {} : { data: event['data'] }),
      })
    }
  }
  events.sort((left, right) => left.seq - right.seq)
  const record: SessionRecord = {
    id,
    ...(isValidProfileId(parsed['profileId']) ? { profileId: parsed['profileId'] } : {}),
    createdAt: typeof parsed['createdAt'] === 'string' ? parsed['createdAt'] : new Date(0).toISOString(),
    updatedAt: typeof parsed['updatedAt'] === 'string' ? parsed['updatedAt'] : new Date(0).toISOString(),
    messages: normalizeMessages(parsed['messages']),
    plan: (parsed['plan'] ?? null) as Plan | null,
    planStatus: (parsed['planStatus'] ?? null) as PlanStatus | null,
    planReason: typeof parsed['planReason'] === 'string' ? parsed['planReason'] : undefined,
    planIssues: [],
    taskStatus:
      parsed['taskStatus'] !== null && typeof parsed['taskStatus'] === 'object'
        ? ({ ...(parsed['taskStatus'] as Record<string, TaskStatus>) } as Record<string, TaskStatus>)
        : {},
    lastTurn: (parsed['lastTurn'] ?? null) as LastTurnState | null,
    lastRules:
      parsed['lastRules'] === null || parsed['lastRules'] === undefined
        ? null
        : rulesAppliedOf(parsed['lastRules'], new Date(0).toISOString()),
    modelSelection: normalizeModelSelection(parsed['modelSelection']),
    events,
    nextSeq: typeof parsed['nextSeq'] === 'number' ? parsed['nextSeq'] : (events.at(-1)?.seq ?? 0) + 1,
    trimmedThrough:
      typeof parsed['trimmedThrough'] === 'number' ? parsed['trimmedThrough'] : 0,
    eventBytes: 0,
    runningSteps: 0, // 重启后没有在途流；上次未结束的 turn 由 lastTurn 判定
    stopRequested: false,
    active: new Set(),
  }
  record.eventBytes = events.reduce((total, event) => total + JSON.stringify(event).length, 0)
  return record
}

/** 造一个会话存储。 */
export class AiSessionStore {
  private readonly dir: string
  private readonly maxEventBytes: number
  private readonly maxEventDataBytes: number
  private readonly recentEvents: number
  private readonly now: () => Date
  private readonly warn: (message: string) => void
  private readonly records = new Map<string, SessionRecord>()
  /** 全局串行写：同一进程内所有会话文件互不覆盖临时文件。 */
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(options: AiSessionStoreOptions) {
    this.dir = options.dir
    this.maxEventBytes = options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES
    this.maxEventDataBytes = options.maxEventDataBytes ?? DEFAULT_MAX_EVENT_DATA_BYTES
    this.recentEvents = options.recentEvents ?? DEFAULT_RECENT_EVENTS
    this.now = options.now ?? (() => new Date())
    this.warn = options.warn ?? ((message) => console.warn(`[bio-ai-session] ${message}`))
  }

  /** 从磁盘加载全部会话（启动时调用一次；目录不存在就建）。 */
  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch (error) {
      this.warn(`读取会话目录失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue
      const id = name.slice(0, -'.json'.length)
      if (!isValidSessionId(id)) continue
      try {
        const text = await readFile(join(this.dir, name), 'utf8')
        const record = recordFromDisk(JSON.parse(text) as unknown, id)
        if (record === null) {
          this.warn(`会话文件 ${name} 形状不认识，已跳过`)
          continue
        }
        this.records.set(record.id, record)
      } catch (error) {
        this.warn(`会话文件 ${name} 读取失败，已跳过：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** 创建（或按 id 恢复）一个会话。id 非法时抛 `invalid-id`。 */
  create(id?: string, profileId?: string): AiSessionSnapshot {
    if (id !== undefined) {
      if (!isValidSessionId(id)) {
        throw new AiSessionError('invalid-id', '会话 id 只能包含字母、数字、下划线与短横线，长度 6–64。')
      }
      const existing = this.records.get(id)
      if (existing !== undefined) {
        existing.updatedAt = this.now().toISOString()
        this.schedulePersist(existing)
        return this.snapshot(existing.id)
      }
    }
    const normalizedProfile = isValidProfileId(profileId) ? profileId : undefined
    const sessionId = id ?? createSessionId(normalizedProfile)
    const at = this.now().toISOString()
    const record: SessionRecord = {
      id: sessionId,
      ...(normalizedProfile === undefined ? {} : { profileId: normalizedProfile }),
      createdAt: at,
      updatedAt: at,
      messages: [],
      plan: null,
      planStatus: null,
      planReason: undefined,
      planIssues: [],
      taskStatus: {},
      lastTurn: null,
      lastRules: null,
      modelSelection: null,
      events: [],
      nextSeq: 1,
      trimmedThrough: 0,
      eventBytes: 0,
      runningSteps: 0,
      stopRequested: false,
      active: new Set(),
    }
    this.records.set(sessionId, record)
    this.schedulePersist(record)
    return this.snapshot(sessionId)
  }

  /** 是否存在。 */
  has(id: string): boolean {
    return this.records.has(id)
  }

  /** 读快照；没有时返回 `undefined`（HTTP 层转 404）。 */
  get(id: string): AiSessionSnapshot | undefined {
    return this.records.has(id) ? this.snapshot(id) : undefined
  }

  /** 同步消息快照（客户端每轮开始/结束时调）。 */
  setMessages(id: string, messages: unknown): AiSessionSnapshot {
    const record = this.require(id)
    record.messages = normalizeMessages(messages)
    this.touch(record)
    return this.snapshot(id)
  }

  /**
   * 设置或清除会话级模型选择。
   *
   * - `null` 表示“跟随设置页默认值”；
   * - 非空值要求 `{provider, model}` 都是非空字符串，`reasoningEffort` 可选；
   *   形状不对抛 `bad-input`，HTTP 层据此回 400，不能悄悄写成默认。
   */
  setModelSelection(id: string, selection: unknown): AiSessionSnapshot {
    const record = this.require(id)
    if (selection === null) {
      record.modelSelection = null
      this.touch(record)
      return this.snapshot(id)
    }
    const normalized = normalizeModelSelection(selection)
    if (normalized === null) {
      throw new AiSessionError(
        'bad-input',
        '模型选择必须包含非空的 provider 与 model（reasoningEffort 可选）。',
      )
    }
    record.modelSelection = normalized
    this.touch(record)
    return this.snapshot(id)
  }

  /** 追加一批客户端事件；返回分配了 seq 的事件。 */
  appendClientEvents(id: string, inputs: readonly unknown[]): AiSessionEvent[] {
    const record = this.require(id)
    if (!Array.isArray(inputs)) throw new AiSessionError('bad-input', 'events 必须是数组。')
    const accepted: AiSessionEvent[] = []
    for (const input of inputs) {
      accepted.push(this.appendOne(record, normalizeEventInput(input)))
    }
    if (accepted.length > 0) this.touch(record)
    return accepted
  }

  /** 回放：`seq > after` 的事件。 */
  events(id: string, after: number, limit = 500): AiEventsPage {
    const record = this.require(id)
    const from = Number.isFinite(after) ? Math.max(0, Math.floor(after)) : 0
    const page = record.events.filter((event) => event.seq > from).slice(0, Math.min(2000, Math.max(1, limit)))
    return {
      events: page,
      cursor: record.nextSeq - 1,
      trimmedThrough: record.trimmedThrough,
      truncated: from < record.trimmedThrough,
    }
  }

  /* ─────────────────────── 流生命周期 ─────────────────────── */

  /** 登记一条在途流（`POST stop` 与请求 close 都靠它 abort）。 */
  registerStream(id: string, controller: AbortController): void {
    const record = this.require(id)
    record.active.add(controller)
  }

  /** 注销在途流；正常/中断结束都要调。 */
  unregisterStream(id: string, controller: AbortController): void {
    this.records.get(id)?.active.delete(controller)
  }

  /** step 开始：记事件、把会话标记成 running。 */
  beginStep(id: string, role: string | undefined): AiSessionEvent {
    const record = this.require(id)
    record.runningSteps += 1
    if (record.planStatus === 'approved') record.planStatus = 'running'
    const event = this.appendOne(record, {
      type: 'step_started',
      ...(role === undefined ? {} : { role }),
    })
    this.touch(record)
    return event
  }

  /** step 结束（包括被 abort 的 step：必须记，否则会话永远 running）。 */
  finishStep(
    id: string,
    role: string | undefined,
    detail: { readonly finishReason?: string; readonly aborted?: boolean } = {},
  ): AiSessionEvent {
    const record = this.require(id)
    record.runningSteps = Math.max(0, record.runningSteps - 1)
    const event = this.appendOne(record, {
      type: 'step_finished',
      ...(role === undefined ? {} : { role }),
      data: {
        ...(detail.finishReason === undefined ? {} : { finishReason: detail.finishReason }),
        ...(detail.aborted === true ? { aborted: true } : {}),
      },
    })
    this.touch(record)
    return event
  }

  /** 一步的正文（按 step 合并，避免逐 token 把 2 MB 事件上限吃满）。 */
  recordAssistantText(id: string, role: string | undefined, text: string): AiSessionEvent | null {
    if (text === '') return null
    const record = this.require(id)
    const event = this.appendOne(record, {
      type: 'assistant_delta',
      ...(role === undefined ? {} : { role }),
      data: { text },
    })
    this.touch(record)
    return event
  }

  /* ─────────────────────── 计划审批 ─────────────────────── */

  /** 提交计划：校验 + 存 + 记 `plan_proposed`。不执行任何写入。 */
  proposePlan(id: string, input: unknown, availableTools: readonly PlanToolInfo[]): PlanActionResult {
    const record = this.require(id)
    if (record.runningSteps > 0) {
      return { ok: false, status: 409, code: 'session-busy', error: '当前仍有在途步骤：等它结束或先停止，再提交计划。' }
    }
    const validation = validatePlan(input, availableTools)
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code: 'plan-invalid',
        error: '计划没有通过校验，见 issues。',
        issues: validation.issues,
      }
    }
    record.plan = validation.plan
    record.planStatus = 'proposed'
    record.planReason = undefined
    record.planIssues = []
    record.taskStatus = {}
    this.appendOne(record, { type: 'plan_proposed', data: { plan: validation.plan } })
    this.touch(record)
    return { ok: true, snapshot: this.snapshot(id) }
  }

  /** 批准计划：再校验一遍（面板编辑不可信），然后置 approved。 */
  approvePlan(id: string, availableTools: readonly PlanToolInfo[]): PlanActionResult {
    const record = this.require(id)
    if (record.plan === null) {
      return { ok: false, status: 404, code: 'plan-missing', error: '还没有计划可以批准。' }
    }
    if (record.runningSteps > 0) {
      return { ok: false, status: 409, code: 'session-busy', error: '当前仍有在途步骤：等它结束或先停止，再批准计划。' }
    }
    const validation = validatePlan(record.plan, availableTools)
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code: 'plan-invalid',
        error: '计划没有通过校验，见 issues。',
        issues: validation.issues,
      }
    }
    record.plan = validation.plan
    record.planStatus = 'approved'
    record.planReason = undefined
    record.planIssues = []
    record.taskStatus = Object.fromEntries(validation.plan.tasks.map((task) => [task.id, 'pending' as TaskStatus]))
    this.appendOne(record, { type: 'plan_approved', data: { plan: validation.plan } })
    this.touch(record)
    return { ok: true, snapshot: this.snapshot(id) }
  }

  /** 退回计划：必须给原因（否则用户与模型都不知道要改什么）。 */
  returnPlan(id: string, reason: unknown): PlanActionResult {
    const record = this.require(id)
    if (record.plan === null) {
      return { ok: false, status: 404, code: 'plan-missing', error: '还没有计划可以退回。' }
    }
    const text = typeof reason === 'string' ? reason.trim() : ''
    if (text === '') {
      return { ok: false, status: 400, code: 'reason-missing', error: '退回计划必须写原因：说明要改哪一条、改成什么。' }
    }
    record.planStatus = 'returned'
    record.planReason = text
    this.appendOne(record, { type: 'plan_returned', data: { reason: text } })
    this.touch(record)
    return { ok: true, snapshot: this.snapshot(id) }
  }

  /** 停止排队的计划（halted → 可显式恢复）。 */
  haltPlan(id: string, reason?: string): void {
    const record = this.records.get(id)
    if (record === undefined || record.plan === null) return
    record.planStatus = 'halted'
    if (reason !== undefined && reason !== '') record.planReason = reason
    this.appendOne(record, {
      type: 'task_changed',
      data: { planStatus: 'halted', ...(reason === undefined ? {} : { reason }) },
    })
    this.touch(record)
  }

  /** 显式恢复一个 halted 的计划：未启动任务保持 pending，从 DAG 里继续。 */
  resumePlan(id: string): PlanActionResult {
    const record = this.require(id)
    if (record.plan === null) {
      return { ok: false, status: 404, code: 'plan-missing', error: '还没有计划可以恢复。' }
    }
    if (record.planStatus !== 'halted' && record.planStatus !== 'paused') {
      return { ok: false, status: 409, code: 'plan-not-resumable', error: `计划当前是 ${record.planStatus ?? '未提交'}，只有 halted / paused 才能恢复。` }
    }
    record.planStatus = 'approved'
    for (const [taskId, status] of Object.entries(record.taskStatus)) {
      if (status === 'running') record.taskStatus[taskId] = 'pending'
    }
    this.appendOne(record, { type: 'task_changed', data: { planStatus: 'approved', resumed: true } })
    this.touch(record)
    return { ok: true, snapshot: this.snapshot(id) }
  }

  /* ─────────────────────── 停止 ─────────────────────── */

  /**
   * 停止：abort 在途 provider / 下载流，并把当前 turn 标成 stopped。
   *
   * **不回滚已经执行的写操作**：它们已经进了文档历史（可撤销），这里只负责
   * "不再发起新 step"。调用方（界面）负责告诉用户"此前 N 项修改已生效"。
   */
  stop(id: string, reason = '用户停止'): AiSessionSnapshot {
    const record = this.require(id)
    record.stopRequested = true
    for (const controller of [...record.active]) {
      try {
        controller.abort()
      } catch {
        // 已 abort 或实现不支持：继续处理其它在途流
      }
    }
    if (record.lastTurn?.status === 'running' || record.runningSteps > 0) {
      record.lastTurn = record.lastTurn === null
        ? null
        : { ...record.lastTurn, status: 'stopped', finishedAt: this.now().toISOString() }
      this.appendOne(record, { type: 'turn_stopped', data: { reason } })
      if (record.planStatus === 'running' || record.planStatus === 'approved') {
        record.planStatus = 'halted'
        this.appendOne(record, { type: 'task_changed', data: { planStatus: 'halted', reason } })
      }
    }
    this.touch(record)
    return this.snapshot(id)
  }

  /* ─────────────────────── 持久化 ─────────────────────── */

  /** 等待所有排队的落盘完成（测试 / 关停）。 */
  async flush(): Promise<void> {
    await this.writeQueue
  }

  /** 磁盘文件路径（测试断言用）。 */
  filePath(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  /** 内部：取记录，没有时抛 not-found。 */
  private require(id: string): SessionRecord {
    const record = this.records.get(id)
    if (record === undefined) throw new AiSessionError('not-found', `会话 ${id} 不存在。`)
    return record
  }

  /** 内部：追加一条事件并维护裁剪边界。 */
  private appendOne(record: SessionRecord, input: AiSessionEventInput): AiSessionEvent {
    const data = normalizeEventData(input.data, this.maxEventDataBytes)
    const event: AiSessionEvent = {
      seq: record.nextSeq,
      at: this.now().toISOString(),
      type: input.type,
      ...(input.role === undefined ? {} : { role: input.role }),
      ...(data === undefined ? {} : { data }),
    }
    record.nextSeq += 1
    record.events.push(event)
    const bytes = JSON.stringify(event).length
    record.eventBytes += bytes
    this.applyEventState(record, event)
    while (record.eventBytes > this.maxEventBytes && record.events.length > 1) {
      const removed = record.events.shift()
      if (removed === undefined) break
      record.eventBytes -= JSON.stringify(removed).length
      record.trimmedThrough = removed.seq
    }
    record.updatedAt = event.at
    return event
  }

  /** 事件 → 会话状态（只处理快照需要的字段；其余留给回放）。 */
  private applyEventState(record: SessionRecord, event: AiSessionEvent): void {
    const data =
      event.data !== null && typeof event.data === 'object' && !Array.isArray(event.data)
        ? (event.data as Record<string, unknown>)
        : undefined
    switch (event.type) {
      case 'turn_started': {
        const turnId =
          typeof data?.['turnId'] === 'string' && data['turnId'] !== '' ? data['turnId'] : `turn-${event.seq}`
        record.lastTurn = {
          id: turnId,
          ...(event.role === undefined ? {} : { role: event.role }),
          status: 'running',
          startedAt: event.at,
        }
        record.stopRequested = false
        break
      }
      case 'turn_finished': {
        if (record.lastTurn !== null) {
          record.lastTurn = { ...record.lastTurn, status: 'finished', finishedAt: event.at }
        }
        break
      }
      case 'turn_stopped': {
        if (record.lastTurn !== null) {
          record.lastTurn = { ...record.lastTurn, status: 'stopped', finishedAt: event.at }
        }
        break
      }
      case 'rules_applied': {
        // 规则记录只影响快照里的“本轮用了哪些规则”，不改 turn 状态机。
        const applied = rulesAppliedOf(data, event.at)
        if (applied !== null) record.lastRules = applied
        break
      }
      case 'task_changed': {
        const taskId = typeof data?.['taskId'] === 'string' ? data['taskId'] : undefined
        const status = data?.['status']
        if (taskId !== undefined && typeof status === 'string') {
          record.taskStatus[taskId] = status as TaskStatus
        }
        const planStatus = data?.['planStatus']
        if (typeof planStatus === 'string') {
          record.planStatus = planStatus as PlanStatus
          const reason = data?.['reason']
          if (typeof reason === 'string' && reason !== '') record.planReason = reason
        }
        break
      }
      case 'plan_proposed':
        record.planStatus = 'proposed'
        break
      case 'plan_approved':
        record.planStatus = 'approved'
        break
      case 'plan_returned':
        record.planStatus = 'returned'
        if (data !== undefined && typeof data['reason'] === 'string') record.planReason = data['reason']
        break
      default:
        break
    }
  }

  /** 内部：更新时间并排队落盘。 */
  private touch(record: SessionRecord): void {
    record.updatedAt = this.now().toISOString()
    this.schedulePersist(record)
  }

  /** 内部：串行原子写（tmp → rename）。失败只告警：内存状态仍可用。 */
  private schedulePersist(record: SessionRecord): void {
    const payload = JSON.stringify({
      version: 1,
      id: record.id,
      profileId: record.profileId ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      messages: record.messages,
      plan: record.plan,
      planStatus: record.planStatus,
      planReason: record.planReason ?? null,
      taskStatus: record.taskStatus,
      lastTurn: record.lastTurn,
      lastRules: record.lastRules,
      modelSelection: record.modelSelection,
      events: record.events,
      nextSeq: record.nextSeq,
      trimmedThrough: record.trimmedThrough,
      runningSteps: record.runningSteps,
    })
    const target = join(this.dir, `${record.id}.json`)
    const temp = join(this.dir, `.${record.id}.${process.pid}.tmp`)
    this.writeQueue = this.writeQueue
      .then(async () => {
        await mkdir(this.dir, { recursive: true })
        await writeFile(temp, payload, 'utf8')
        await rename(temp, target)
      })
      .catch((error: unknown) => {
        this.warn(`写入会话 ${record.id} 失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  /** 内部：记录 → 对外快照。 */
  private snapshot(id: string): AiSessionSnapshot {
    const record = this.require(id)
    const lastTurn = record.lastTurn
    const interrupted =
      record.active.size === 0 &&
      (record.runningSteps > 0 || lastTurn?.status === 'running')
    const status: AiSessionSnapshot['status'] =
      record.runningSteps > 0
        ? 'running'
        : lastTurn?.status === 'stopped'
          ? 'stopped'
          : 'idle'
    return {
      id: record.id,
      ...(record.profileId === undefined ? {} : { profileId: record.profileId }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      status,
      interrupted,
      messages: structuredClone(record.messages),
      plan: record.plan === null ? null : structuredClone(record.plan),
      planStatus: record.planStatus,
      ...(record.planReason === undefined ? {} : { planReason: record.planReason }),
      taskStatus: { ...record.taskStatus },
      lastTurn: lastTurn === null ? null : { ...lastTurn },
      lastRules: cloneRulesApplied(record.lastRules),
      modelSelection:
        record.modelSelection === null
          ? null
          : {
              provider: record.modelSelection.provider,
              model: record.modelSelection.model,
              ...(record.modelSelection.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: record.modelSelection.reasoningEffort }),
            },
      events: {
        cursor: record.nextSeq - 1,
        trimmedThrough: record.trimmedThrough,
        recent: structuredClone(record.events.slice(-this.recentEvents)),
      },
    }
  }
}
