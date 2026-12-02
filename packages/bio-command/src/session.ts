/**
 * 命令会话状态机：`idle → prompt → select → execute → idle/cancel`。
 *
 * **纯状态转移**：这里不执行命令、不查询文档、不调用预览回调。执行归
 * `CommandProvider`，坐标/子对象合法性归 provider，预览归宿主；状态机只
 * 负责“现在处于哪一步、允许哪些下一步、非法转移怎么报错”。
 *
 * 为什么取消是独立状态而不是直接回 idle：取消后 UI 需要保留“被取消的是
 * 哪条命令”并显示原因，直到宿主 `dismiss()`；这样历史/徽标/侧栏可以各取
 * 所需，又不会让 `idle` 同时表示“从未开始”和“刚取消”。
 *
 * 预览回调只被保存与透传：状态机若在 `advance` 里调用它，就把“状态转移”
 * 和“渲染副作用”绑死了，纯测试也不再可能。
 */

import type {
  CommandInputKind,
  CommandPreview,
  CommandPromptOption,
  CommandSelectionRequest,
} from './providers.ts'

/** 状态集合常量（`enum` 被 `erasableSyntaxOnly` 禁止，用 const 数组）。 */
export const COMMAND_SESSION_STATES = [
  'idle',
  'prompt',
  'select',
  'execute',
  'cancel',
] as const

export type CommandSessionState = (typeof COMMAND_SESSION_STATES)[number]

const COMMAND_INPUT_KINDS: readonly CommandInputKind[] = [
  'text',
  'number',
  'point',
  'option',
  'selection',
]

/** 当前提示步骤（快照里的只读形态）。 */
export interface CommandSessionPromptStep {
  readonly text: string
  readonly expects: CommandInputKind
  /** 从 0 开始；`advance` 默认 +1。 */
  readonly step: number
  readonly options: readonly CommandPromptOption[]
  /** 领域预览回调；状态机只保存，不调用。 */
  readonly preview: CommandPreview | null
}

/** `start`/`advance` 的提示入参；缺省字段有安全回退。 */
export interface CommandSessionPromptInput {
  readonly text?: string
  readonly expects?: CommandInputKind
  readonly step?: number
  readonly options?: readonly CommandPromptOption[]
  readonly preview?: CommandPreview
}

/** 会话快照：不可变副本，可安全交给 UI/provider。 */
export interface CommandSessionSnapshot {
  readonly state: CommandSessionState
  readonly commandId: string | null
  readonly prompt: CommandSessionPromptStep | null
  readonly selection: CommandSelectionRequest | null
  /** 最近一次收尾/取消原因；`idle` 的正常收尾可能为 null。 */
  readonly message: string | null
  /** 每次成功转移 +1；用于 UI 判断是否需要重绘。 */
  readonly revision: number
}

export type CommandSessionTransition =
  | 'start'
  | 'advance'
  | 'beginSelection'
  | 'execute'
  | 'complete'
  | 'fail'
  | 'cancel'
  | 'dismiss'
  | 'reset'

const ALLOWED_STATES: Readonly<Record<CommandSessionTransition, readonly CommandSessionState[]>> = {
  start: ['idle', 'cancel'],
  advance: ['prompt', 'select'],
  beginSelection: ['prompt'],
  execute: ['prompt', 'select'],
  complete: ['execute'],
  fail: ['execute'],
  cancel: ['prompt', 'select', 'execute'],
  dismiss: ['cancel'],
  reset: [...COMMAND_SESSION_STATES],
}

/**
 * 非法转移。`from`/`transition`/`allowed` 是机器可读的决策点，`message`
 * 直接可展示（告诉用户“从哪来、能去哪”）。
 */
export class CommandSessionTransitionError extends Error {
  readonly from: CommandSessionState
  readonly transition: CommandSessionTransition
  readonly allowed: readonly CommandSessionState[]

  constructor(
    from: CommandSessionState,
    transition: CommandSessionTransition,
    allowed: readonly CommandSessionState[],
  ) {
    super(
      `命令会话状态「${from}」不能执行「${transition}」；` +
        `允许的状态：${allowed.length > 0 ? allowed.join('、') : '无'}。`,
    )
    this.name = 'CommandSessionTransitionError'
    this.from = from
    this.transition = transition
    this.allowed = [...allowed]
  }
}

export interface CommandSession {
  snapshot(): CommandSessionSnapshot
  /** 开始命令；`idle` 或 `cancel` 可调用，成功进入 `prompt`。 */
  start(commandId: string, step?: CommandSessionPromptInput): CommandSessionSnapshot
  /** 进入下一步提示；`prompt`/`select` 可调用，会清空选择态。 */
  advance(step: CommandSessionPromptInput): CommandSessionSnapshot
  /** 请求对象/子对象选择；仅 `prompt` 可调用，进入 `select`。 */
  beginSelection(request: CommandSelectionRequest): CommandSessionSnapshot
  /** 交给 provider 执行；`prompt`/`select` 可调用，进入 `execute`。 */
  execute(): CommandSessionSnapshot
  /** 成功收尾；仅 `execute` 可调用，回到 `idle`。 */
  complete(message?: string): CommandSessionSnapshot
  /** 失败收尾；仅 `execute` 可调用，原因必填（空串由默认文案兜底）。 */
  fail(message: string): CommandSessionSnapshot
  /** 取消；`prompt`/`select`/`execute` 可调用，进入 `cancel`。 */
  cancel(reason?: string): CommandSessionSnapshot
  /** 收起取消态；仅 `cancel` 可调用。 */
  dismiss(): CommandSessionSnapshot
  /** 显式恢复（宿主卸载/断线）；任意状态可调用，清空全部上下文。 */
  reset(): CommandSessionSnapshot
}

function normaliseStep(
  input: CommandSessionPromptInput | undefined,
  fallbackStep: number,
): CommandSessionPromptStep {
  const source: CommandSessionPromptInput =
    input === null || typeof input !== 'object' ? {} : input
  const expects =
    source.expects !== undefined && COMMAND_INPUT_KINDS.includes(source.expects)
      ? source.expects
      : 'text'
  const step =
    typeof source.step === 'number' &&
    Number.isInteger(source.step) &&
    source.step >= 0
      ? source.step
      : fallbackStep
  return {
    text: typeof source.text === 'string' ? source.text : '',
    expects,
    step,
    options: Array.isArray(source.options) ? [...source.options] : [],
    preview: typeof source.preview === 'function' ? source.preview : null,
  }
}

function normaliseSelection(request: CommandSelectionRequest): CommandSelectionRequest {
  const source =
    request === null || typeof request !== 'object'
      ? ({ kind: 'object' } as CommandSelectionRequest)
      : request
  const min =
    typeof source.min === 'number' && Number.isInteger(source.min) && source.min > 0
      ? source.min
      : 1
  const max =
    typeof source.max === 'number' && Number.isInteger(source.max) && source.max >= min
      ? source.max
      : Number.POSITIVE_INFINITY
  const filter =
    typeof source.filter === 'string' && source.filter.trim() !== ''
      ? source.filter.trim()
      : null
  return {
    kind: source.kind === 'subobject' ? 'subobject' : 'object',
    min,
    max,
    filter,
    prompt: typeof source.prompt === 'string' ? source.prompt : '',
  }
}

/**
 * 建立命令会话状态机。
 *
 * 不使用全局状态：一个 dock/工作区一份即可；多个专业各自持有自己的实例。
 * 所有转移方法失败时抛 {@link CommandSessionTransitionError}，成功时返回
 * 新快照（不会把内部对象暴露给调用方）。
 */
export function createCommandSession(): CommandSession {
  let state: CommandSessionState = 'idle'
  let commandId: string | null = null
  let prompt: CommandSessionPromptStep | null = null
  let selection: CommandSelectionRequest | null = null
  let message: string | null = null
  let revision = 0

  function snapshot(): CommandSessionSnapshot {
    return {
      state,
      commandId,
      prompt:
        prompt === null
          ? null
          : {
              text: prompt.text,
              expects: prompt.expects,
              step: prompt.step,
              options: prompt.options.map((option) => ({ ...option })),
              preview: prompt.preview,
            },
      selection: selection === null ? null : { ...selection },
      message,
      revision,
    }
  }

  function assertAllowed(transition: CommandSessionTransition): void {
    const allowed = ALLOWED_STATES[transition]
    if (!allowed.some((candidate) => candidate === state)) {
      throw new CommandSessionTransitionError(state, transition, allowed)
    }
  }

  function done(): CommandSessionSnapshot {
    revision += 1
    return snapshot()
  }

  function clearResult(): void {
    commandId = null
    prompt = null
    selection = null
  }

  return {
    snapshot,
    start(rawCommandId: string, step?: CommandSessionPromptInput): CommandSessionSnapshot {
      assertAllowed('start')
      const id = typeof rawCommandId === 'string' ? rawCommandId.trim() : ''
      if (id === '') {
        throw new Error('start 需要非空的 commandId；请先解析/解析别名再启动会话。')
      }
      state = 'prompt'
      commandId = id
      prompt = normaliseStep(step, 0)
      selection = null
      message = null
      return done()
    },
    advance(input: CommandSessionPromptInput): CommandSessionSnapshot {
      assertAllowed('advance')
      const fallbackStep = (prompt?.step ?? 0) + 1
      prompt = normaliseStep(input, fallbackStep)
      selection = null
      state = 'prompt'
      message = null
      return done()
    },
    beginSelection(request: CommandSelectionRequest): CommandSessionSnapshot {
      assertAllowed('beginSelection')
      const normalised = normaliseSelection(request)
      selection = normalised
      state = 'select'
      prompt = {
        text: normalised.prompt !== '' ? normalised.prompt : (prompt?.text ?? ''),
        expects: 'selection',
        step: prompt?.step ?? 0,
        options: [],
        preview: null,
      }
      message = null
      return done()
    },
    execute(): CommandSessionSnapshot {
      assertAllowed('execute')
      state = 'execute'
      selection = null
      message = null
      return done()
    },
    complete(resultMessage?: string): CommandSessionSnapshot {
      assertAllowed('complete')
      state = 'idle'
      message =
        typeof resultMessage === 'string' && resultMessage.trim() !== ''
          ? resultMessage
          : null
      clearResult()
      return done()
    },
    fail(reason: string): CommandSessionSnapshot {
      assertAllowed('fail')
      state = 'idle'
      message =
        typeof reason === 'string' && reason.trim() !== ''
          ? reason.trim()
          : '命令执行失败。'
      clearResult()
      return done()
    },
    cancel(reason?: string): CommandSessionSnapshot {
      assertAllowed('cancel')
      state = 'cancel'
      message =
        typeof reason === 'string' && reason.trim() !== ''
          ? reason.trim()
          : '已取消当前命令。'
      prompt = null
      selection = null
      // 保留 commandId：取消态要能告诉用户“取消的是哪条命令”。
      return done()
    },
    dismiss(): CommandSessionSnapshot {
      assertAllowed('dismiss')
      state = 'idle'
      clearResult()
      // 保留 cancel 的原因，宿主仍可把它写进历史。
      return done()
    },
    reset(): CommandSessionSnapshot {
      state = 'idle'
      message = null
      clearResult()
      return done()
    },
  }
}
