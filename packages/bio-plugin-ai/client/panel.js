/**
 * AI 助手面板：底部常驻输入条 + 会话抽屉（P235 dock 模式）/ 旧 38px 输入条。
 *
 * 三段（都在自己的容器里）：
 *
 * 1. **输入条**（38px，外壳给高度）：输入框 + 发送/停止按钮；`/` 打开命令下拉（P265）；
 *    输入框下方脚注行行首放置当前项目权限入口（与斜杠命令说明同排）；
 * 2. **会话抽屉**（展开时 340px，`position: fixed` 向上画在条上方）：对话；
 * 3. **计划面板**（仅计划模式）：只读计划、审批、退回、恢复。
 *
 * P273 起**文档写不再有提案卡和确认弹层**：写工具由运行时自动应用（安全边界见
 * `document-policy.js`），界面不画逐个工具卡，只在轮末显示一句按对象类型
 * 统计的 diff 结果（`turn_summary`）。L2 项目操作仍按 ADR-0084 在对话里放
 * “等待审批”卡片，逐次由用户允许一次或拒绝。
 *
 * 决策逻辑全在 `agent.js`——这里不判断"该调哪个工具"，也不编造结果。
 * 没有工具时（例如工具插件未装配）如实说"没有可调用的工具"，
 * 不给假按钮、不假装能算。
 */

import { AI_PERMISSION_LEVELS } from '@building-in-one/bio-core'

import { formatContextUsage } from './context-budget.js'
import { buildToolCatalog, profileContextOf, readContext, readToolStatus, resolveContextSource } from './context.js'
import { formatDocumentBrief, readDocumentSnapshot } from './document.js'
import { subscribeLocale, t } from './i18n.js'
import {
  AI_IMAGE_ACCEPT,
  AI_IMAGE_DEFAULT_LIMITS,
  imageFilesFromTransfer,
  imageUrlOf,
  normalizeImageAttachments,
  transferHasImage,
  uploadImageFile,
  validateImageFile,
} from './images.js'
import { describeKernelStatus } from './kernel-capabilities.js'
import { renderMarkdownInto } from './markdown.js'
import { createModelSelector } from './model-selector.js'
import { isControlCommand } from './queue.js'
import { ROLE_LABELS } from './roles.js'
import { createRulesClient } from './rules-client.js'
import { createSessionRuntime } from './runtime.js'
import { clearLegacySessionPointers, createSessionClient } from './session-client.js'
import { describeChatError, postChatStream } from './stream.js'
import { ASSISTANT_STYLES } from './styles.js'
import { guardToolsByProject } from './tools.js'
import { createBrowserVoiceCapture, isVoiceCaptureSupported } from './voice-input.js'

/** 命令历史：只存用户发过的话，最多 50 条。 */
const HISTORY_KEY = 'bio-ai.command-history.v1'
const HISTORY_LIMIT = 50
/** 对话区最多保留的节点数，防止长时间会话把 DOM 涨爆。 */
const CHAT_NODE_LIMIT = 300
/** 「✓ 已完成」在抽屉展开时淡出的时间；折叠时保留为未读点，直到用户展开。 */
const DONE_BADGE_HIDE_MS = 2400
/**
 * 发送前探测 `/api/ai/status` 的等待上限。
 *
 * 探测只是为了避免"未配置还发一次注定 502 的请求"，**不能**成为发送的前置阻塞：
 * 状态接口慢/挂住时按"未知"处理，让模型请求自己去失败并把错误显示出来。
 */
const STATUS_PROBE_TIMEOUT_MS = 1500

/** 权限级别的触发按钮图标；菜单项也复用同一组符号（与 DSH 的图标位对齐）。 */
const PERMISSION_ICONS = { read: '○', edit: '✎', project: '⚙' }

/** 状态探测超时的哨兵值（与任何真实 status 对象都不相等）。 */
const STATUS_PROBE_TIMEOUT = Symbol('ai-status-probe-timeout')

/**
 * 斜杠命令（P265）：输入以 `/` 开头时打开下拉，命令本身**绝不**发给模型。
 *
 * 命令只放"切换/控制"类操作；自然语言指令仍走 Enter 发送。计划模式、入队
 * 模式、是否在跑这类状态在打开下拉时实时拼进描述，用户不用先执行一次才知道
 * 当前状态；执行后再往对话区写一行提示，代替原来的按钮状态灯。
 */
const SLASH_COMMANDS = Object.freeze([
  { name: '/plan', labelKey: 'ai.slash.plan.label', descriptionKey: 'ai.slash.plan.description' },
  { name: '/steer', labelKey: 'ai.slash.steer.label', descriptionKey: 'ai.slash.steer.description' },
  { name: '/stop', labelKey: 'ai.slash.stop.label', descriptionKey: 'ai.slash.stop.description' },
  { name: '/clear', labelKey: 'ai.slash.clear.label', descriptionKey: 'ai.slash.clear.description' },
  { name: '/compact', labelKey: 'ai.slash.compact.label', descriptionKey: 'ai.slash.compact.description' },
  { name: '/help', labelKey: 'ai.slash.help.label', descriptionKey: 'ai.slash.help.description' },
])

/** 每个面板实例的下拉 id 不同：多面板同页时 aria-controls 不会指错元素。 */
let slashMenuSerial = 0

/** 调一次服务端代理；密钥留在服务端。 */
async function postChat(request, signal) {
  if (typeof fetch !== 'function') {
    throw new Error(t('ai.stream.no-fetch'))
  }
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload.error ?? t('ai.stream.http-fallback', { status: response.status }))
  }
  return payload
}

/** 读取 AI 代理状态（是否配置了 Key、用的哪个模型）。 */
async function readStatusDefault(signal) {
  if (typeof fetch !== 'function') return null
  const response = await fetch('/api/ai/status', { signal })
  return response.ok ? response.json() : null
}

/** 把一段规范 WAV 交给服务端转写；密钥/引擎选择都不在浏览器。 */
async function transcribeDefault(audio, signal, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') {
    throw new Error(t('ai.panel.no-fetch-transcribe'))
  }
  const response = await fetchImpl('/api/ai/transcribe', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'audio/wav' },
    body: audio,
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message =
      typeof payload?.error === 'string'
        ? payload.error
        : typeof payload?.error?.message === 'string'
          ? payload.error.message
          : t('ai.panel.transcribe-http', { status: response.status })
    throw new Error(message)
  }
  if (typeof payload?.text !== 'string') {
    throw new Error(t('ai.panel.transcribe-empty'))
  }
  return { text: payload.text }
}

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 内存 storage：localStorage 不可用（隐私模式/测试）时的替身。 */
function createMemoryStorage() {
  const values = new Map()
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
  }
}

/** 默认 storage：优先 localStorage；不可用就退化为内存（每个面板一份）。 */
function defaultStorage() {
  try {
    const storage = globalThis.localStorage
    if (storage !== null && storage !== undefined && typeof storage.getItem === 'function') {
      return storage
    }
  } catch {
    // 访问 localStorage 本身可能抛（沙箱 / 隐私模式）
  }
  return null
}

/** 默认工具入口：CAD / struct 工具插件挂在全局桥上。 */
function defaultGetTools() {
  const global = globalThis
  return global.__draftTools ?? global.window?.__draftTools ?? null
}

/** 默认选择来源：宿主可以把当前选择挂到 `__structSelection`（见 context.js）。 */
function defaultGetSelection() {
  return globalThis.__structSelection
}

/**
 * 服务端/权限管理器返回的原因串目前只有中文；这些是用户会直接看到的
 * 图片、语音和项目权限禁用说明，显示前按当前语言重排。未知原因原样返回。
 */
const AI_REASON_KEYS = new Map([
  ['「图片输入」已在设置中关闭。', 'ai.reason.image-disabled'],
  ['配置模型 API Key 后才能上传图片。', 'ai.reason.image-key-required'],
  [
    '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 DEEPSEEK_API_KEY 环境变量。',
    'ai.reason.speech-key-deepseek',
  ],
  [
    '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 SPEECH_API_KEY 环境变量。',
    'ai.reason.speech-key-speech',
  ],
  [
    '没有打开磁盘项目；AI 保持默认 L1 安全编辑。项目权限只适用于磁盘项目。',
    'ai.reason.permission-no-disk',
  ],
  [
    '演示夹具不是磁盘项目，不支持项目级权限；AI 保持默认 L1 安全编辑。',
    'ai.reason.permission-fixture',
  ],
  ['没有打开磁盘项目；AI 保持默认 L1 安全编辑。', 'ai.reason.permission-no-project'],
])

function localizeAiReason(reason) {
  if (typeof reason !== 'string' || reason === '') return reason
  const key = AI_REASON_KEYS.get(reason)
  if (key !== undefined) return t(key)
  let match = reason.match(/^当前 profile（(.+)）没有装配语音识别插件。$/)
  if (match !== null) {
    return t('ai.reason.profile-missing-speech', { profile: match[1] })
  }
  match = reason.match(/^当前 profile（(.+)）没有装配 AI 插件。$/)
  if (match !== null) return t('ai.reason.profile-missing-ai', { profile: match[1] })
  match = reason.match(/^接口地址不可用：(.+)$/)
  if (match !== null) {
    return t('ai.reason.invalid-base-url', { reason: match[1] })
  }
  return reason
}

/**
 * 造一个 AI 助手面板。
 *
 * 无参调用就是生产面板；测试用参数注入假 `chat` / `getTools` / `storage` /
 * `readStatus`，因此 DOM 断言不需要网络、也不需要浏览器。
 *
 * @param options.chat 旧的非流式注入 `(request, signal) => Promise<reply>`（测试 / 旧宿主）；
 *   给了它时不走 `/api/ai/chat/stream`，流式特性（逐字、停止）退化为整段返回。
 * @param options.streamChat 流式注入 `(request, {signal, onDelta}) => Promise<reply>`
 * @param options.session 会话客户端注入（默认 `/api/ai/session` +
 *   `/api/ai/session-current`；当前指针由服务端保存在项目目录）
 * @param options.getTools `() => tools | null`，缺省读 `window.__draftTools`
 * @param options.resolveSource `() => 结构数据源 | undefined`
 * @param options.getWorkspace `() => WorkspaceInfo | null`，作为 AI 动态上下文的工作区
 *   （入口 chip 与右侧上下文列已移除，只供模型提示使用）
 * @param options.getSelection `() => 当前选择`，作为 AI 动态上下文的当前选择
 * @param options.getDocument `() => 文档源 | null`（cad3d 调试钩子 / 宿主门面）。
 *   只读、同步：轮末 diff 摘要与动态上下文里的文档摘要都从它来；没有时不编造。
 * @param options.readStatus `(signal) => Promise<{configured, provider, providerLabel, model} | null>`
 * @param options.storage localStorage 形状的存储（历史命令）
 * @param options.fetch `/api/struct/state` 兜底快照用的 fetch
 * @param options.historyLimit 命令历史条数上限
 * @param options.onWorkspaceChange `(handler) => dispose`，切换工作区时刷新上下文并
 *   切换会话/图片的 projectId；旧 turn 会停止，新项目从自己的当前指针恢复
 * @param options.events 事件源（默认 `globalThis`）；监听 `bio:settings-changed`，
 *   设置保存后**不刷新页面**重读 `/api/ai/status`
 * @param options.openSettings `(sectionId?) => void`，打开平台设置页（AI 分区 id
 *   `plugin.bio-plugin-ai`）。没有这个能力时「去设置」按钮不画，改成在错误文案里
 *   写清路径——不给假按钮。
 * @param options.permission 项目权限管理器（ADR-0084）：脚注行权限入口、设置分区
 *   与运行时共用；没有时不画脚注行入口。
 * @param options.createMenu 宿主共享菜单原语（`api.ui.Menu`）；与 `permission`
 *   一起才构成可用的输入栏权限选择器。
 * @param options.transcribe `(wav, signal) => Promise<{text}>` 语音转写注入；
 *   默认 POST `/api/ai/transcribe`（由独立 ASR 插件/服务端提供）。
 * @param options.createVoiceCapture 浏览器录音控制器工厂（测试/旧宿主注入）；
 *   默认使用 `voice-input.js` 的 MediaRecorder + WebAudio WAV 编码。
 * @param options.voiceSupported 覆盖浏览器录音能力探测（测试用；默认现场探测）。
 */
export function createAssistantPanel(options = {}) {
  const chatImpl = typeof options.chat === 'function' ? options.chat : null
  const streamChatOption = typeof options.streamChat === 'function' ? options.streamChat : null
  const sessionOption = options.session ?? null
  const getTools = typeof options.getTools === 'function' ? options.getTools : defaultGetTools
  const resolveSource =
    typeof options.resolveSource === 'function'
      ? options.resolveSource
      : () => resolveContextSource(undefined)
  const getWorkspace = typeof options.getWorkspace === 'function' ? options.getWorkspace : () => null
  /**
   * 当前 profile 快照（宿主 facade 的 `api.profile`）。
   *
   * 只读；面板把它归一化成 `profile` / `profileCapabilities` 塞进动态上下文，
   * 运行时据此选择领域提示词。没有 profile（旧宿主 / 单测）时返回 null，
   * 运行时回退结构领域段，与改造前一致。
   */
  const getProfile = typeof options.getProfile === 'function' ? options.getProfile : () => null
  const getSelection =
    typeof options.getSelection === 'function' ? options.getSelection : defaultGetSelection
  /**
   * 文档快照源：只读、同步。P273 起轮末摘要与动态上下文都靠它；
   * 没有时 `getContext` 不写文档摘要，运行时摘要退化为“本轮未修改文档”。
   */
  const getDocument = typeof options.getDocument === 'function' ? options.getDocument : () => null
  const readStatus =
    typeof options.readStatus === 'function' ? options.readStatus : readStatusDefault
  const openSettings =
    typeof options.openSettings === 'function' ? options.openSettings : null
  /**
   * 项目权限管理器（ADR-0084）：脚注行权限入口、设置页分区与运行时共用。
   * `createMenu` 是宿主注入的共享菜单原语（`api.ui.Menu`）；旧宿主没有时不画
   * 脚注行入口，避免放一个点不开的假控件。
   */
  const permissionManager =
    options.permission !== null &&
    typeof options.permission === 'object' &&
    typeof options.permission.snapshot === 'function' &&
    typeof options.permission.subscribe === 'function'
      ? options.permission
      : null
  const createMenuOption = typeof options.createMenu === 'function' ? options.createMenu : null
  const getPermissionLevel =
    typeof options.getPermissionLevel === 'function'
      ? options.getPermissionLevel
      : permissionManager !== null && typeof permissionManager.getLevel === 'function'
        ? () => permissionManager.getLevel()
        : () => 'edit'
  /** 当前项目权限；未知值回退 L1（不是 L2）。 */
  const permissionLevelNow = () => {
    try {
      const level = getPermissionLevel()
      return level === 'read' || level === 'edit' || level === 'project' ? level : 'edit'
    } catch {
      return 'edit'
    }
  }
  /**
   * 对话内审批卡的呈现入口：由 mount() 在 DOM 就绪后注入。它在用户点击
   * “允许一次/拒绝”前一直返回 pending Promise；旧环境/未挂载时为 null，
   * 此时 fail-closed（不执行）。
   */
  let presentApproval = null
  const confirmProjectOperation = async (request) => {
    if (permissionLevelNow() !== 'project') return false
    if (typeof presentApproval !== 'function') return false
    let workspace = null
    try {
      workspace = getWorkspace()
    } catch {
      workspace = null
    }
    const project =
      workspace !== null &&
      typeof workspace === 'object' &&
      typeof workspace.name === 'string' &&
      workspace.name.trim() !== ''
        ? workspace.name
        : typeof workspace?.id === 'string' && workspace.id !== ''
          ? workspace.id
          : t('ai.permission.confirm-project-fallback')
    const rawDescription =
      typeof request?.description === 'string' ? request.description.trim() : ''
    const description =
      rawDescription.length > 800 ? `${rawDescription.slice(0, 800)}…` : rawDescription
    let argsPreview = ''
    try {
      const json = JSON.stringify(request?.arguments ?? {})
      if (typeof json === 'string') {
        argsPreview = json.length > 800 ? `${json.slice(0, 800)}…` : json
      }
    } catch {
      argsPreview = ''
    }
    return presentApproval({
      name: typeof request?.name === 'string' ? request.name : '',
      project,
      description,
      argsPreview: argsPreview === '{}' ? '' : argsPreview,
      impact: typeof request?.impact === 'string' ? request.impact : 'read',
    })
  }
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : undefined
  const transcribeOption = typeof options.transcribe === 'function' ? options.transcribe : null
  const uploadImageOption =
    typeof options.uploadImage === 'function' ? options.uploadImage : null
  const createVoiceCaptureOption =
    typeof options.createVoiceCapture === 'function' ? options.createVoiceCapture : null
  const voiceSupportedOption =
    typeof options.voiceSupported === 'boolean' ? options.voiceSupported : null
  const historyLimit =
    Number.isInteger(options.historyLimit) && options.historyLimit > 0
      ? options.historyLimit
      : HISTORY_LIMIT
  const storage = options.storage ?? defaultStorage()
  const subscribeWorkspace =
    typeof options.onWorkspaceChange === 'function' ? options.onWorkspaceChange : null
  /**
   * 设置变更事件源。
   *
   * 浏览器里就是 `window`（`globalThis`）；测试注入 `EventTarget`，
   * 这样"保存后面板即时变化"不需要真的起浏览器。没有事件 API 的环境为 null，
   * 面板退化为"挂载时读一次"（与改造前一致）。
   */
  const eventTarget =
    options.events !== undefined
      ? options.events
      : typeof globalThis.addEventListener === 'function'
        ? globalThis
        : null

  /** dock 模式下挂载后暴露给外壳的焦点/徽标（外壳只拿这两个能力）。 */
  const dockControls = { focus: null, badge: null }

  const panelDescriptor = {
    id: 'bio-plugin-ai.assistant',
    get title() {
      return t('ai.panel.title')
    },
    slot: 'ai',
    order: 40,
    icon: '✦',

    mount(container, dockContext = null) {
      const dockMode =
        options.dock === true && dockContext !== null && typeof dockContext === 'object'
      const doc = container.ownerDocument ?? document
      /**
       * 当前专业 id（P273）：会话、命令历史都按它隔离。
       *
       * 演示应用的“切换专业”是**整页重载**（见 profile-switch.ts）：新页面用
       * 新 profile 重新挂载本面板，旧内存状态随之丢弃。当前指针由服务端按
       * profile 写进项目目录（`.bio/ai-current/<profile>.json`）；命令历史仍
       * 按 profile 给 localStorage 键加后缀。
       */
      const mountedProfileId = (() => {
        try {
          const info = typeof getProfile === 'function' ? getProfile() : null
          return profileContextOf(info).profile ?? 'default'
        } catch {
          return 'default'
        }
      })()
      /** 命令历史也按专业隔离：跨专业召回别人的指令没有意义，还会误导。 */
      const historyKey = () => `${HISTORY_KEY}.${mountedProfileId}`
      const storageImpl = storage ?? createMemoryStorage()
      /**
       * 当前工作区 id（没有时 null）：会话、图片与当前指针都按它归属到项目。
       *
       * 宿主先换工作区再通知面板；工具守卫与项目切换处理器都以这里读到的
       * 实时 id 为准，而不是切换开始时捕获的旧值。
       */
      const projectIdNow = () => {
        try {
          const workspace = typeof getWorkspace === 'function' ? getWorkspace() : null
          const id = workspace !== null && typeof workspace === 'object' ? workspace.id : null
          return typeof id === 'string' && id !== '' ? id : null
        } catch {
          return null
        }
      }
      /**
       * 旧版会话 id 存在 localStorage；现在改存项目目录。旧会话不迁移，
       * 挂载时顺手清掉遗留键，避免以后误读。
       */
      clearLegacySessionPointers(storageImpl)
      /** 正在切换项目：期间禁止发送/工具调用，直到新项目的会话恢复完。 */
      let projectSwitching = false
      /** 项目切换代次：刷新令牌的异步恢复不能覆盖更新的切换。 */
      let projectSwitchToken = 0
      const abort = new AbortController()
      let disposed = false
      /** 有 turn 在跑（不是"输入框禁用"）：运行中输入走队列，按钮变"停止"。 */
      let busy = false
      /**
       * L2 项目操作的待审批请求（ADR-0084）。非 null 时输入框与权限选择器
       * 暂时锁定；审批卡的用户动作、停止/卸载/权限降级都会把它清空。
       */
      let pendingApproval = null
      /** 脚注行项目权限入口及其宿主菜单；旧宿主没有共享菜单能力时保持 null。 */
      let permissionButton = null
      let permissionIcon = null
      let permissionLabel = null
      let permissionChevron = null
      let permissionMenu = null
      let permissionUnsubscribe = null
      /** 语音输入状态：idle / requesting / recording / transcribing。 */
      let voiceState = 'idle'
      /** 语音会话代次：取消 / 重启后让旧的异步回调失效，避免状态被旧录音改写。 */
      let voiceSessionId = 0
      /** `/api/ai/status` 的 speech 快照；null = 尚未读到。 */
      let speechStatus = null
      /** `/api/ai/status` 的 images 快照；null = 旧服务端 / 尚未读到 → 禁用入口。 */
      let imagesStatus = null
      /** 待发送图片：`{key, file, name, size, previewUrl}`；发送时才上传。 */
      let pendingImages = []
      let pendingImageSeq = 0
      let voiceCapture = null
      let voiceAbort = null
      let voiceTimer = null
      let voiceError = ''
      const voiceSupported =
        voiceSupportedOption === null
          ? isVoiceCaptureSupported(globalThis)
          : voiceSupportedOption
      const createVoiceCaptureImpl = createVoiceCaptureOption ?? createBrowserVoiceCapture
      const transcribeImpl =
        transcribeOption ?? ((audio, signal) => transcribeDefault(audio, signal, fetchImpl))
      /** 图片上传实现：生产走 raw-bytes 端点；测试注入以避免网络。 */
      const uploadImageImpl =
        uploadImageOption ??
        ((file, uploadOptions = {}) => {
          const projectId = projectIdNow()
          return uploadImageFile(file, {
            ...(fetchImpl === undefined ? {} : { fetchImpl }),
            ...(projectId === null ? {} : { projectId }),
            ...(uploadOptions.signal === undefined ? {} : { signal: uploadOptions.signal }),
          })
        })
      let history = []
      let catalog = []
      let fallbackSnapshot = null
      let commands = loadCommands()
      /** 默认入队模式：followup（结束后发送）/ steer（下步注入）。 */
      let composeMode = 'followup'
      /** 发送序号：状态探测期间点「停止」会让这一次发送作废，不再起 turn。 */
      let sendToken = 0
      let activeSendAbort = null
      /** 正在流式输出的气泡；新 step 时清空，避免正文从一个工具断点继续拼。 */
      let streamRow = null
      let streamBubble = null
      let streamText = ''
      /** 计划面板的草稿（可编辑）与状态。 */
      let planDraft = null
      let planStatusValue = null
      let planReviewValue = null
      let planIssuesValue = []
      /** 结果复核历史（每轮 verdict/findings），计划面板里留一份可审计的摘要。 */
      let reviewLog = []
      let recallIndex = -1
      let recallDraft = ''
      /** 最近一次上下文快照：AI 动态上下文（getContext）直接读取，不再用于界面渲染。 */
      let lastContext = null
      /** 最近一次文档快照（P273）：动态上下文摘要与轮末 diff 都从这份事实来。 */
      let documentSnapshot = null
      /** 最近一次 `/api/ai/status` 结果；发送前探测也会刷新它。 */
      let statusSnapshot = null
      /** 当前选择模型从目录带出的上下文窗口；0 = 目录未知，沿用设置页值。 */
      let modelContextWindow = 0
      /** 折叠输入条的状态：`idle` / `busy` / `done` / `failed` / `waiting`。 */
      let barKind = 'idle'
      let barText = ''
      let barTitle = ''
      /** 抽屉收起期间到了新内容：折叠条显示未读点，展开后清除。 */
      let unread = false
      /** 本轮是否已经显示过模型正文；空正文要补「✓ 已完成」，不能"发送后没反应"。 */
      let assistantTextSeen = false
      /** 本轮 turn_summary 已显示的计数文本（turn_finished 时不重复补 marker）。 */
      let summaryText = null
      let doneTimer = null
      /**
       * P323：撤销按钮必须绑定它所属的 turnId。新 turn 一开始，旧按钮就禁用；
       * 点击时把 turnId 交给运行时校验，避免“点旧按钮撤销新的一轮”。
       */
      let activeUndoAction = null
      /** 计划批准/恢复在途：按钮连点只允许一个请求（运行时还有一层互斥）。 */
      let planActionInFlight = false
      /** AI 面板卸载函数（dock 激活订阅）。 */
      let disposeActive = () => {}
      /** 斜杠下拉：是否打开、当前高亮项、过滤结果、Esc 守卫与浮层定位清理。 */
      let slashOpen = false
      let slashActive = 0
      let slashMatches = []
      /** input 的 Esc 先交给下拉；用一次性守卫拦住 document 上的同一次事件。 */
      let slashEscGuard = false
      let disposeSlashPosition = () => {}

      /**
       * 标签徽标：运行中 > 未读 > 错误（P273 起没有“待确认”）。
       *
       * 外壳只读这个对象，不碰面板内部状态。
       */
      const dockBadgeNow = () => {
        if (busy) {
          return {
            kind: 'running',
            text: t('ai.badge.running.text'),
            title: t('ai.badge.running.title'),
          }
        }
        if (unread) {
          return {
            kind: 'unread',
            text: t('ai.badge.unread.text'),
            title: t('ai.badge.unread.title'),
          }
        }
        if (barKind === 'failed') {
          return { kind: 'error', text: t('ai.badge.error.text'), title: barTitle || barText }
        }
        return { kind: 'idle' }
      }
      const notifyBadge = () => {
        dockContext?.updateBadge?.()
      }

      const el = (tag, className, text) => {
        const node = doc.createElement(tag)
        if (className) node.className = className
        if (text !== undefined) node.textContent = text
        return node
      }

      /** 追加/移除 `is-hidden` 类（不依赖 classList，替身也能跑）。 */
      const setHidden = (node, hidden) => {
        const tokens = node.className.split(/\s+/).filter((token) => token && token !== 'is-hidden')
        if (hidden) tokens.push('is-hidden')
        node.className = tokens.join(' ')
      }
      const isHidden = (node) => node.className.split(/\s+/).includes('is-hidden')

      // 统一注入器（P0）：宿主通过 facade 提供时，样式挂到 document.head，
      // 同 id 只插一次；面板卸载只移除“自己插入的那一份”。宿主没有这个能力
      // （测试 / 旧宿主）时退回原来的 root 内联 <style>，行为不变。
      const root = el('div', 'bio-ai-assistant')
      if (dockMode) root.classList.add('is-dock')
      let disposeStyles = () => {}
      if (typeof options.injectStylesOnce === 'function') {
        const injected = options.injectStylesOnce(
          'bio-plugin-ai.assistant',
          ASSISTANT_STYLES,
          { doc },
        )
        if (typeof injected === 'function') disposeStyles = injected
      } else {
        const style = el('style')
        style.textContent = ASSISTANT_STYLES
        root.append(style)
      }

      /* ────────────────────── 1. 输入条 ────────────────────── */

      /*
       * P265 移除了计划模式/队列模式/状态等常驻控件；2026-12-15 用户裁决
       * 在输入行右侧恢复发送/停止切换按钮（空闲发送、运行中停止）。P311 起
       * 输入框左侧加与命令输入框 `>` 同款的 `✦` 前缀。当前模型
       * （`DeepSeek · deepseek-flash`）移到输入框下方脚注行、位于上下文
       * 占用右侧。下拉本身也是输入框的一部分（选择后即执行），不是右侧
       * 常驻控件。
       */
      const form = el('form', 'bio-ai-form')
      const inputSign = el('span', 'bio-ai-sign', '✦')
      inputSign.setAttribute('aria-hidden', 'true')
      inputSign.dataset['role'] = 'ai-input-sign'
      const input = el('input', 'bio-ai-input')
      input.type = 'text'
      input.placeholder = t('ai.input-placeholder')
      input.autocomplete = 'off'
      input.setAttribute('aria-label', t('ai.input-aria'))
      input.dataset['role'] = 'ai-input'
      input.dataset['planMode'] = 'off'
      input.dataset['queueMode'] = 'followup'

      /**
       * 图片入口：用隐藏 `<input type=file>` 选图，桌面壳与 Web 共用；
       * 选中的文件先留在面板里预览，真正发送时才上传（取消/清空不产生孤儿图）。
       * 文件 input 不放进 form，避免影响输入行固定控件顺序与表单语义。
       */
      const imageInput = el('input', 'bio-ai-image-input is-hidden')
      imageInput.type = 'file'
      imageInput.multiple = true
      imageInput.accept = AI_IMAGE_ACCEPT.join(',')
      imageInput.dataset['role'] = 'ai-image-input'
      imageInput.setAttribute('aria-hidden', 'true')
      imageInput.addEventListener('change', () => {
        void onImageFiles()
      })

      const imageButton = el('button', 'bio-ai-image-btn', t('ai.image.button'))
      imageButton.type = 'button'
      imageButton.disabled = true
      imageButton.dataset['role'] = 'ai-image'
      imageButton.setAttribute('aria-label', t('ai.image.add-aria'))
      imageButton.title = t('ai.image.checking')
      imageButton.addEventListener('click', () => {
        if (imageButton.disabled) return
        if (typeof imageInput.click === 'function') imageInput.click()
      })

      const slashMenu = el('div', 'bio-ai-slash-menu is-hidden')
      slashMenu.id = `bio-ai-slash-menu-${(slashMenuSerial += 1)}`
      slashMenu.dataset['role'] = 'slash-menu'
      slashMenu.setAttribute('role', 'listbox')
      slashMenu.setAttribute('aria-label', t('ai.slash.aria'))
      input.setAttribute('role', 'combobox')
      input.setAttribute('aria-autocomplete', 'list')
      input.setAttribute('aria-expanded', 'false')
      input.setAttribute('aria-controls', slashMenu.id)
      input.setAttribute('aria-activedescendant', '')

      /**
       * 语音输入按钮：放在发送按钮前面，和发送一样属于输入条常驻控件。
       * 录音 / 转写由面板状态机控制；渲染和失败原因都在本插件内部，不依赖
       * 具体 ASR 插件。不可用时的禁用原因写进 title/aria-label。
       */
      const voiceButton = el('button', 'bio-ai-voice-btn', t('ai.voice.button'))
      voiceButton.type = 'button'
      voiceButton.disabled = true
      voiceButton.dataset['role'] = 'ai-voice'
      voiceButton.dataset['state'] = 'idle'
      voiceButton.setAttribute('aria-label', t('ai.voice.start-aria'))
      voiceButton.setAttribute('aria-pressed', 'false')
      voiceButton.title = t('ai.voice.checking')
      voiceButton.addEventListener('click', () => {
        void onVoiceClick()
      })

      /**
       * 输入行最右的发送/停止切换按钮（2026-12-15 用户裁决）。
       *
       * 空闲点击走现有发送路径（等价 Enter），运行中点击走现有停止路径
       * （等价 Esc / `/stop`）。按钮常驻，不再按运行状态追加/摘除 DOM；
       * P265 移除的计划模式/队列模式/状态等其他控件仍不恢复。
       */
      const sendButton = el('button', 'bio-ai-send-btn', t('ai.send'))
      sendButton.type = 'button'
      sendButton.dataset['role'] = 'ai-send'
      sendButton.dataset['state'] = 'send'
      sendButton.setAttribute('aria-label', t('ai.send-aria'))
      sendButton.addEventListener('click', () => {
        if (voiceState !== 'idle') return
        if (busy) {
          void stopRun()
          return
        }
        void send()
      })
      form.append(inputSign, input, imageButton, voiceButton, sendButton, slashMenu)

      /* ────────────────────── 3. 会话抽屉 ────────────────────── */

      const drawer = el('div', 'bio-ai-drawer is-hidden')
      /*
       * P311：整个 drawer head 已移除（「会话」标题、自动应用说明、
       * 状态、模型、清空/收起按钮都不再占一条独立行）。
       *
       * 顶部状态行已整体移除：运行反馈只留在对话流内（思考中/角色行、错误
       * 气泡等）与 dock 徽标。模型信息在输入框下方脚注行；清空走 `/clear`，
       * 收起走 Esc / 外壳的 dock 收起。
       */
      // 队列条：running 中输入不阻塞，但用户必须能看到"排了几条、怎么发"。
      const queueBar = el('div', 'bio-ai-queue is-hidden')
      const queueSummary = el('div', 'bio-ai-queue-summary', '')
      const queueList = el('div', 'bio-ai-queue-list')
      queueBar.append(queueSummary, queueList)

      // 待发送图片托盘：在输入条上方，按发送顺序展示缩略图（发送时才上传）。
      const pendingTray = el('div', 'bio-ai-pending is-hidden')
      pendingTray.dataset['role'] = 'ai-pending-images'

      const drawerBody = el('div', 'bio-ai-drawer-body')
      /** 对话列：对话区占满剩余高度（文内滚动）。 */
      const chatColumn = el('div', 'bio-ai-chat-column')
      const chatLog = el('div', 'bio-ai-chat')
      chatColumn.append(chatLog)

      /**
       * 对话流内的「思考中…」提示行：与正常助手回复同一行结构（`bio-ai-msg` +
       * `bio-ai-av is-ai` 头像 + `bio-ai-bubble` 气泡），排在最新消息下方。
       *
       * 正文开始输出、工具卡出现、总结/结束/停止/报错/清空时立即移除，绝不
       * 残留过期的思考中行。
       */
      let thinkingRow = null
      let thinkingBubble = null
      function removeThinkingRow() {
        if (thinkingRow !== null) thinkingRow.remove()
        thinkingRow = null
        thinkingBubble = null
      }
      function showThinkingRow(label) {
        const text = typeof label === 'string' && label !== '' ? label : t('ai.state.thinking')
        if (thinkingRow !== null && thinkingRow.parentNode !== chatLog) {
          // 若对话区被整体 replaceChildren 清空过，丢弃旧引用重建。
          thinkingRow = null
          thinkingBubble = null
        }
        if (thinkingRow === null) {
          const row = el('div', 'bio-ai-msg is-thinking')
          row.dataset['thinking'] = 'true'
          const avatar = el('div', 'bio-ai-av is-ai', '✦')
          const bubble = el('div', 'bio-ai-bubble', text)
          bubble.setAttribute('role', 'status')
          bubble.setAttribute('aria-live', 'polite')
          row.append(avatar, bubble)
          thinkingRow = row
          thinkingBubble = bubble
        } else if (thinkingBubble !== null) {
          thinkingBubble.textContent = text
        }
        // 移动前必须先 remove（测试替身的 append 不会去重已有子节点）。
        thinkingRow.remove()
        appendChat(thinkingRow)
      }
      drawerBody.append(chatColumn)
      /*
       * 输入框下方提示行（P311）：行首是当前项目权限入口（有 manager 且宿主支持
       * 共享菜单时），随后是斜杠命令 + 合规说明；右端是上下文占用（`12.3k / 24k ·
       * 51%`），最右是当前模型。它紧贴输入框，是输入的脚注而不是抽屉头。
       */
      const foot = el('div', 'bio-ai-input-foot')
      const legalNote = el(
        'div',
        'bio-ai-legal-note',
        t('ai.legal-note'),
      )
      legalNote.dataset['role'] = 'ai-legal-note'
      legalNote.setAttribute('role', 'note')
      /** 上下文占用：字符口径（system + 保存中的历史），不是 tokenizer。 */
      const contextMeter = el('span', 'bio-ai-context-meter', '—')
      contextMeter.dataset['role'] = 'ai-context-meter'
      contextMeter.title = t('ai.context.meter-title')
      /**
       * 当前项目权限入口（ADR-0084 + DSH 体验）：图标 + 短标签 + 下拉，放在输入框
       * 下方脚注行行首，与斜杠命令说明同排。旧宿主不提供共享菜单原语时整块不画，
       * 保持原有脚注行 DOM。菜单本体在下面 appendNotice 之后创建。
       */
      if (permissionManager !== null && createMenuOption !== null) {
        permissionButton = el('button', 'bio-ai-permission-btn')
        permissionButton.type = 'button'
        permissionButton.disabled = true
        permissionButton.dataset['role'] = 'ai-permission'
        permissionButton.setAttribute('aria-haspopup', 'menu')
        permissionButton.setAttribute('aria-expanded', 'false')
        permissionIcon = el('span', 'bio-ai-permission-icon', PERMISSION_ICONS.edit)
        permissionIcon.setAttribute('aria-hidden', 'true')
        permissionLabel = el('span', 'bio-ai-permission-label', t('ai.permission.chip-edit'))
        permissionChevron = el('span', 'bio-ai-permission-chevron', '▾')
        permissionChevron.setAttribute('aria-hidden', 'true')
        permissionButton.append(permissionIcon, permissionLabel, permissionChevron)
        foot.append(permissionButton)
      }
      foot.append(legalNote, contextMeter)
      /**
       * 模型 / 思考强度选择器（DSH 对齐）：按钮在脚注最右，浮层挂 body。
       * 会话级选择由 `sessionClient.selectModel()` 落盘；保存前不先改标签，
       * 保存中/失败时的状态由选择器自己画在浮层里。
       */
      const modelSelector = createModelSelector({
        doc,
        container: foot,
        fetch: fetchImpl,
        onOpen: () => {
          if (slashOpen) closeSlashMenu()
        },
        saveSelection: async (selection) => {
          if (
            sessionClient === null ||
            typeof sessionClient?.ensure !== 'function' ||
            typeof sessionClient?.selectModel !== 'function'
          ) {
            return { ok: false, error: t('ai.model.session-unavailable') }
          }
          const ensured = await sessionClient.ensure()
          if (ensured === null || ensured === undefined) {
            return { ok: false, error: t('ai.model.session-unavailable') }
          }
          const result = await sessionClient.selectModel(selection)
          if (result?.ok === true && result.session !== null && result.session !== undefined) {
            return { ok: true, session: result.session }
          }
          return { ok: false, error: result?.error ?? t('ai.session.none') }
        },
        onEffectiveChange: (info) => {
          modelContextWindow =
            Number.isInteger(info?.contextWindow) && info.contextWindow > 0
              ? info.contextWindow
              : 0
          syncContextWindow(statusSnapshot)
        },
      })
      if (options.dock !== true) drawer.append(queueBar, drawerBody, pendingTray, foot)

      /* ────────────────────── 2.5 计划面板 ────────────────────── */
      //
      // 计划是"先审批后执行"的核心界面：任务/依赖/指派/工具白名单可编辑，
      // 批准、退回、恢复、退出都从这里发起。它画在抽屉上方（同样 fixed），
      // 不遮住输入条。
      const planCard = el('div', 'bio-ai-plan is-hidden')
      planCard.dataset['role'] = 'plan'
      planCard.setAttribute('role', 'dialog')
      planCard.setAttribute('aria-label', t('ai.plan.aria'))
      const planHead = el('div', 'bio-ai-plan-head')
      const planTitle = el('span', 'bio-ai-plan-title', t('ai.plan.title'))
      const planStatusChip = el('span', 'bio-ai-plan-status', t('ai.plan.status.proposed'))
      planHead.append(planTitle, planStatusChip)
      const planGoal = el('input', 'bio-ai-plan-goal')
      planGoal.type = 'text'
      planGoal.placeholder = t('ai.plan.goal-placeholder')
      planGoal.dataset['field'] = 'goal'
      const planReview = el('div', 'bio-ai-plan-review is-hidden', '')
      const planReviews = el('div', 'bio-ai-plan-reviews is-hidden', '')
      const planTasks = el('div', 'bio-ai-plan-tasks', '')
      const planIssues = el('div', 'bio-ai-plan-issues is-hidden', '')
      const planActs = el('div', 'bio-ai-plan-acts')
      const approvePlanButton = el('button', 'bio-ai-btn is-primary', t('ai.plan.approve'))
      approvePlanButton.type = 'button'
      approvePlanButton.dataset['act'] = 'plan-approve'
      const returnPlanButton = el('button', 'bio-ai-btn', t('ai.plan.return'))
      returnPlanButton.type = 'button'
      returnPlanButton.dataset['act'] = 'plan-return'
      const resumePlanButton = el('button', 'bio-ai-btn', t('ai.plan.resume'))
      resumePlanButton.type = 'button'
      resumePlanButton.dataset['act'] = 'plan-resume'
      const revisePlanButton = el('button', 'bio-ai-btn', t('ai.plan.revise'))
      revisePlanButton.type = 'button'
      revisePlanButton.dataset['act'] = 'plan-revise'
      const exitPlanButton = el('button', 'bio-ai-btn is-ghost', t('ai.plan.exit'))
      exitPlanButton.type = 'button'
      exitPlanButton.dataset['act'] = 'plan-exit'
      const returnReason = el('input', 'bio-ai-plan-reason')
      returnReason.type = 'text'
      returnReason.placeholder = t('ai.plan.return-reason-placeholder')
      returnReason.dataset['role'] = 'plan-return-reason'
      planActs.append(approvePlanButton, returnPlanButton, revisePlanButton, resumePlanButton, exitPlanButton)
      planCard.append(planHead, planGoal, planReview, planReviews, planTasks, planIssues, returnReason, planActs)

      // dock 模式：内容区（会话抽屉）在上、输入条在下；提案/计划卡绝对定位在
      // 标签内容里（不再画到中列上方）。旧宿主保持原来的"38px 条 + 浮层抽屉"。
      if (dockMode) {
        // dock 里会话区就是标签内容，始终显示；"收起"由外壳折叠整条 dock。
        setHidden(drawer, false)
        // 队列条 / 对话区 / 输入行 / 脚注都在抽屉内，保持同一滚动/高度链；
        // P311 起没有 drawer head，输入行紧贴在脚注上方。
        drawer.append(queueBar, drawerBody, pendingTray, form, foot)
        root.append(drawer, planCard)
      } else {
        root.append(form, drawer, planCard)
      }
      // 图片预览（点击气泡缩略图打开）：简单全屏查看，点「关闭」或 Esc 返回。
      const imagePreview = el('div', 'bio-ai-image-preview is-hidden')
      imagePreview.dataset['role'] = 'ai-image-preview'
      imagePreview.setAttribute('role', 'dialog')
      imagePreview.setAttribute('aria-modal', 'true')
      const imagePreviewImg = el('img', 'bio-ai-image-preview-img')
      imagePreviewImg.alt = ''
      const imagePreviewName = el('span', 'bio-ai-image-preview-name', '')
      const imagePreviewClose = el('button', 'bio-ai-image-preview-close', t('ai.image.preview-close'))
      imagePreviewClose.type = 'button'
      imagePreviewClose.addEventListener('click', () => closeImagePreview())
      imagePreview.append(imagePreviewClose, imagePreviewImg, imagePreviewName)
      root.append(imageInput, imagePreview)
      container.append(root)

      const imageLimitsNow = () => {
        const source =
          imagesStatus !== null && typeof imagesStatus === 'object' ? imagesStatus : {}
        const accept = Array.isArray(source.accept)
          ? source.accept.filter((item) => typeof item === 'string' && item !== '')
          : []
        return {
          enabled: source.enabled === true,
          reason: typeof source.reason === 'string' ? source.reason : '',
          maxBytes:
            Number.isFinite(source.maxBytes) && source.maxBytes > 0
              ? source.maxBytes
              : AI_IMAGE_DEFAULT_LIMITS.maxBytes,
          maxCount:
            Number.isInteger(source.maxCount) && source.maxCount > 0
              ? source.maxCount
              : AI_IMAGE_DEFAULT_LIMITS.maxCount,
          maxDimension:
            Number.isInteger(source.maxDimension) && source.maxDimension > 0
              ? source.maxDimension
              : AI_IMAGE_DEFAULT_LIMITS.maxDimension,
          accept: accept.length === 0 ? AI_IMAGE_ACCEPT : accept,
        }
      }

      function createPreviewUrl(file) {
        try {
          const api = globalThis.URL
          if (api !== undefined && typeof api.createObjectURL === 'function') {
            return api.createObjectURL(file)
          }
        } catch {
          // 测试/旧环境没有 object URL：托盘退化为文件名占位
        }
        return ''
      }

      function revokePreviewUrl(url) {
        if (typeof url !== 'string' || url === '') return
        try {
          const api = globalThis.URL
          if (api !== undefined && typeof api.revokeObjectURL === 'function') {
            api.revokeObjectURL(url)
          }
        } catch {
          // 释放失败不影响移除
        }
      }

      function refreshImageUi() {
        const limits = imageLimitsNow()
        let disabled = false
        let title = ''
        if (!limits.enabled) {
          disabled = true
          // 服务端/设置关闭时给出真实原因；旧服务端没下发 images 时只禁用。
          title =
            limits.reason !== ''
              ? localizeAiReason(limits.reason)
              : t('ai.image.unavailable')
        } else if (runtime.planMode === true) {
          disabled = true
          title = t('ai.image.plan-mode')
        } else if (pendingApproval !== null) {
          disabled = true
          title = t('ai.permission.approval-waiting')
        } else if (busy) {
          disabled = true
          title = t('ai.image.busy')
        } else if (voiceState !== 'idle') {
          disabled = true
          title = t('ai.image.voice-busy')
        } else if (pendingImages.length >= limits.maxCount) {
          disabled = true
          title = t('ai.image.max-count', { count: limits.maxCount })
        }
        imageButton.disabled = disabled
        imageButton.textContent = t('ai.image.button')
        imageButton.setAttribute('aria-label', t('ai.image.add-aria'))
        imageButton.title = title === '' ? t('ai.image.add-aria') : title
        imageButton.dataset['state'] = disabled ? 'disabled' : 'ready'
        imageInput.accept = limits.accept.join(',')
      }

      function renderPendingImages() {
        const limits = imageLimitsNow()
        pendingTray.replaceChildren()
        if (pendingImages.length === 0) {
          setHidden(pendingTray, true)
          return
        }
        setHidden(pendingTray, false)
        const head = el(
          'div',
          'bio-ai-pending-head',
          t('ai.image.pending-title', {
            count: pendingImages.length,
            max: limits.maxCount,
          }),
        )
        const list = el('div', 'bio-ai-pending-list')
        for (const item of pendingImages) {
          const row = el('div', 'bio-ai-pending-item')
          if (item.previewUrl !== '') {
            const thumb = el('img', 'bio-ai-pending-thumb')
            thumb.src = item.previewUrl
            thumb.alt = item.name
            row.append(thumb)
          } else {
            const placeholder = el(
              'span',
              'bio-ai-pending-thumb is-placeholder',
              t('ai.image.placeholder'),
            )
            placeholder.setAttribute('aria-hidden', 'true')
            row.append(placeholder)
          }
          const name = el('span', 'bio-ai-pending-name', item.name)
          name.title = item.name
          const remove = el('button', 'bio-ai-pending-remove', t('ai.image.remove'))
          remove.type = 'button'
          remove.disabled = busy
          remove.dataset['act'] = 'image-remove'
          remove.setAttribute(
            'aria-label',
            t('ai.image.remove-aria', { name: item.name }),
          )
          remove.addEventListener('click', () => removePendingImage(item.key))
          row.append(name, remove)
          list.append(row)
        }
        pendingTray.append(head, list)
      }

      function removePendingImage(key) {
        const target = pendingImages.find((item) => item.key === key)
        if (target === undefined) return
        pendingImages = pendingImages.filter((item) => item.key !== key)
        revokePreviewUrl(target.previewUrl)
        renderPendingImages()
        refreshImageUi()
        if (typeof input.focus === 'function') input.focus()
      }

      function clearPendingImages() {
        for (const item of pendingImages) revokePreviewUrl(item.previewUrl)
        pendingImages = []
        renderPendingImages()
        refreshImageUi()
      }

      function applyImageStatus(status) {
        imagesStatus =
          status !== null &&
          typeof status === 'object' &&
          status.images !== null &&
          typeof status.images === 'object'
            ? status.images
            : null
        refreshImageUi()
        renderPendingImages()
      }

      function openImagePreview(ref) {
        if (ref === null || typeof ref !== 'object') return
        imagePreviewImg.src = imageUrlOf(ref.id, { projectId: projectIdNow() })
        imagePreviewImg.alt = typeof ref.name === 'string' && ref.name !== '' ? ref.name : t('ai.image.alt')
        imagePreviewName.textContent =
          typeof ref.name === 'string' && ref.name !== '' ? ref.name : ''
        imagePreview.dataset['imageId'] = ref.id
        setHidden(imagePreview, false)
        if (typeof imagePreviewClose.focus === 'function') imagePreviewClose.focus()
      }

      function closeImagePreview() {
        setHidden(imagePreview, true)
        imagePreviewImg.src = ''
        imagePreviewImg.alt = ''
        imagePreviewName.textContent = ''
        imagePreview.dataset['imageId'] = ''
      }

      function appendAttachmentGrid(bubble, attachments) {
        const refs = normalizeImageAttachments(attachments)
        if (refs.length === 0) return
        const grid = el('div', 'bio-ai-images')
        for (const ref of refs) {
          const open = el('button', 'bio-ai-image-open')
          open.type = 'button'
          open.dataset['imageId'] = ref.id
          open.title = ref.name ?? t('ai.image.alt')
          open.setAttribute(
            'aria-label',
            t('ai.image.open-aria', { name: ref.name ?? t('ai.image.alt') }),
          )
          const img = el('img', 'bio-ai-image-thumb')
          img.src = imageUrlOf(ref.id, { projectId: projectIdNow() })
          img.alt = ref.name ?? t('ai.image.alt')
          img.loading = 'lazy'
          open.append(img)
          open.addEventListener('click', () => openImagePreview(ref))
          grid.append(open)
        }
        bubble.append(grid)
      }

      function addImageFiles(files) {
        if (!Array.isArray(files) || files.length === 0 || disposed) return
        if (busy) {
          appendNotice(t('ai.image.busy'), 'is-warn')
          return
        }
        if (voiceState !== 'idle') {
          appendNotice(t('ai.image.voice-busy'), 'is-warn')
          return
        }
        if (runtime.planMode === true) {
          appendNotice(t('ai.image.plan-mode'), 'is-warn')
          return
        }
        const limits = imageLimitsNow()
        if (!limits.enabled) {
          appendNotice(
            limits.reason === ''
              ? t('ai.image.unavailable')
              : localizeAiReason(limits.reason),
            'is-warn',
          )
          return
        }
        const errors = []
        let added = 0
        for (const file of files) {
          if (pendingImages.length >= limits.maxCount) {
            errors.push(t('ai.image.max-count', { count: limits.maxCount }))
            break
          }
          const checked = validateImageFile(file, limits)
          if (!checked.ok) {
            if (checked.code === 'unsupported-type') errors.push(t('ai.image.error.type'))
            else if (checked.code === 'empty') errors.push(t('ai.image.error.empty'))
            else if (checked.code === 'too-large') {
              errors.push(
                t('ai.image.error.too-large', {
                  mb: Math.round((limits.maxBytes / (1024 * 1024)) * 10) / 10,
                }),
              )
            } else errors.push(checked.message)
            continue
          }
          pendingImages.push({
            key: ++pendingImageSeq,
            file,
            name: checked.name,
            size: checked.size,
            previewUrl: createPreviewUrl(file),
          })
          added += 1
        }
        for (const message of new Set(errors)) appendNotice(message, 'is-warn')
        if (added > 0) {
          openDrawer()
          renderPendingImages()
          refreshImageUi()
          if (typeof input.focus === 'function') input.focus()
        }
      }

      async function onImageFiles() {
        const files = imageInput.files === undefined ? [] : Array.from(imageInput.files)
        imageInput.value = ''
        addImageFiles(files)
      }

      /**
       * 拖放图片：只在 AI 面板内部接管图片文件。
       *
       * 全局 `window` 的拖放监听在冒泡阶段负责“打开项目/文件”；这里对图片
       * `preventDefault + stopPropagation`，避免把图片当项目文件打开；非图片
       * 文件不拦截，仍走原有全局逻辑。
       */
      function onImageDragOver(event) {
        if (disposed) return
        const transfer = event?.dataTransfer
        if (!transferHasImage(transfer)) return
        event.preventDefault?.()
        event.stopPropagation?.()
        try {
          if (transfer !== null && typeof transfer === 'object') {
            transfer.dropEffect = 'copy'
          }
        } catch {
          // 某些环境 dropEffect 只读
        }
      }

      function onImageDrop(event) {
        if (disposed) return
        const transfer = event?.dataTransfer
        if (!transferHasImage(transfer)) return
        event.preventDefault?.()
        event.stopPropagation?.()
        const files = imageFilesFromTransfer(transfer)
        if (files.length === 0) {
          appendNotice(t('ai.image.drop-failed'), 'is-warn')
          return
        }
        addImageFiles(files)
      }

      function onImagePaste(event) {
        if (disposed) return
        const clipboard = event?.clipboardData
        const files = imageFilesFromTransfer(clipboard)
        if (files.length === 0) return
        // Excel / WPS / 富文本剪贴板同时含 text/plain 与 image/png 时保留原生文本粘贴，不误劫持文字（ADR-0083 P2-10）。
        const plainText =
          typeof clipboard?.getData === 'function' ? clipboard.getData('text/plain') : ''
        if (typeof plainText === 'string' && plainText.trim() !== '') return
        // 纯图片（截图/复制图片）粘贴由面板接管。
        event.preventDefault?.()
        event.stopPropagation?.()
        addImageFiles(files)
      }

      root.addEventListener('dragenter', onImageDragOver)
      root.addEventListener('dragover', onImageDragOver)
      root.addEventListener('drop', onImageDrop)
      input.addEventListener('paste', onImagePaste)

      const sessionClient =
        sessionOption ??
        createSessionClient({
          fetch: fetchImpl ?? null,
          // P273：会话按 profile + 工作区隔离；服务端把当前指针写进项目目录。
          profileId: mountedProfileId,
          projectId: projectIdNow(),
          onError: () => {
            // 会话是可选的持久化能力：失败不打断本地工作（不弹错误）
          },
        })

      /**
       * 运行时拿到的工具表绑定到本次 turn 启动时的工作区。
       *
       * 宿主先换文档、再通知面板停旧 turn；这道守卫填上两者之间的空隙，
       * 防止旧工作区的工具调用落到新工作区的文档上。
       */
      const getToolsForRuntime = () => {
        let tools = null
        try {
          tools = typeof getTools === 'function' ? getTools() : null
        } catch {
          return null
        }
        return guardToolsByProject(tools, {
          getProjectId: projectIdNow,
          isBlocked: () => projectSwitching,
        })
      }

      /** 流式对话：默认走 `/api/ai/chat/stream`；旧注入的 chat 退化为整段返回。 */
      const streamChatImpl = async (request, streamOptions = {}) => {
        if (streamChatOption !== null) return streamChatOption(request, streamOptions)
        if (chatImpl !== null) return chatImpl(request, abort.signal)
        const projectId = projectIdNow()
        const body = {
          messages: request.messages,
          ...(request.tools === undefined ? {} : { tools: request.tools }),
          ...(request.role === undefined ? {} : { role: request.role }),
          ...(sessionClient.id === null ? {} : { sessionId: sessionClient.id }),
          ...(projectId === null ? {} : { projectId }),
        }
        return postChatStream(body, {
          ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
          ...(streamOptions.signal === undefined ? {} : { signal: streamOptions.signal }),
          onEvent: (event) => {
            if (event.type === 'delta' && typeof event.text === 'string') {
              streamOptions.onDelta?.(event.text)
            }
          },
        })
      }

      /**
       * 规则包客户端（P291）：启动先读上次缓存 / 拉一次，发送前再刷新。
       *
       * 规则按 profile 缓存（`bio.ai.rules.<profile>`）；刷新失败保留旧快照，
       * 不让一次网络抖动把专业约束清空。
       */
      const rulesClient = createRulesClient({
        fetch: fetchImpl ?? null,
        storage: storageImpl,
        profileId: mountedProfileId,
        onError: () => {
          // 规则不可用不是用户错误：面板照常工作，退回 base + 领域段。
        },
      })
      void rulesClient.refresh({ signal: abort.signal })

      const runtime = createSessionRuntime({
        streamChat: streamChatImpl,
        getTools: getToolsForRuntime,
        getPermissionLevel: permissionLevelNow,
        confirmProjectOperation,
        // 规则包快照：运行时在 turn 开始时按 profile 拼 system 段并写 turn 记录。
        getRules: () => rulesClient.get(),
        // 只读文档快照：轮末 diff 与写 undo 对账（面板同步用于动态上下文摘要）。
        getDocument,
        session: sessionClient,
        onEvent: (event) => handleRuntimeEvent(event),
        // 动态上下文（提示词插槽）：只读快照 + 当前工具表；读不到就不编造。
        // 每次模型调用前现取，所以用户切换工作区 / 求解 / 锁定后下一轮立刻生效。
        getContext: () => {
          let tools = null
          try {
            tools = typeof getTools === 'function' ? getTools() : null
          } catch {
            tools = null
          }
          const snapshot =
            fallbackSnapshot !== null && typeof fallbackSnapshot === 'object' ? fallbackSnapshot : {}
          const document = snapshot.document !== null && typeof snapshot.document === 'object'
            ? snapshot.document
            : null
          const members = Array.isArray(document?.members) ? document.members.length : undefined
          // P273：三维 CAD / 二维图纸没有结构工作台的 document，这时用通用文档
          // 快照给一句摘要（对象数 + 类型分布 + 图层数），模型不必先 list_objects。
          const docBrief = formatDocumentBrief(documentSnapshot)
          return {
            ...(lastContext ?? {}),
            ...(kernelStatusText === '' ? {} : { kernel: kernelStatusText }),
            ...(docBrief === '' ? {} : { documentSummary: docBrief }),
            // profile 来自宿主 facade 的 `/api/profile` 快照；缺省时不放字段，
            // 运行时按“未知 profile”回退结构领域段（兼容旧宿主与单测）。
            ...profileContextOf(safeRead(getProfile, null)),
            ...(document === null
              ? {}
              : {
                  documentSummary: {
                    ...(typeof document.name === 'string' ? { name: document.name } : {}),
                    ...(members === undefined ? {} : { members }),
                  },
                }),
            ...(Array.isArray(snapshot.documentIssues) ? { issues: snapshot.documentIssues } : {}),
            ...(Array.isArray(snapshot.warnings) ? { warnings: snapshot.warnings } : {}),
            ...(typeof snapshot.stale === 'boolean' ? { resultStale: snapshot.stale } : {}),
            ...(typeof snapshot.analysisBlocked === 'boolean'
              ? { analysisBlocked: snapshot.analysisBlocked }
              : {}),
            ...(typeof snapshot.derivationFingerprint === 'string'
              ? { derivation: snapshot.derivationFingerprint }
              : {}),
            ...(typeof snapshot.run?.inputHash === 'string' ? { resultHash: snapshot.run.inputHash } : {}),
            // 手册篇数来自 `/api/ai/status`（服务端读 docs/ai-tools 后下发）；
            // 读不到就不显示这一行，不在客户端写死数字。
            ...(Number.isInteger(statusSnapshot?.manualTopics) && statusSnapshot.manualTopics > 0
              ? { manualTopics: statusSnapshot.manualTopics }
              : {}),
            tools: catalog.length > 0 ? catalog : buildToolCatalog(tools),
            toolStatus: readToolStatus(tools),
          }
        },
      })

      /* ────────────────────── 小工具 ────────────────────── */

      const scrollChat = () => {
        chatLog.scrollTop = chatLog.scrollHeight ?? 0
      }

      const appendChat = (node) => {
        chatLog.append(node)
        while (chatLog.childNodes.length > CHAT_NODE_LIMIT) {
          chatLog.childNodes[0]?.remove()
        }
        scrollChat()
      }

      /**
       * 助手气泡：轮末按 Markdown 渲染（P332）。
       *
       * 流式期间仍用纯文本（`appendDelta`），轮末在同一个气泡里重画成富文本；
       * 用户消息、错误、系统提示保持纯文本，避免把用户输入当语法执行。
       */
      const renderMarkdownBubble = (bubble, text) => {
        bubble.className = 'bio-ai-bubble is-md'
        renderMarkdownInto(bubble, text, doc)
      }

      const appendBubble = (role, text, options = {}) => {
        const row = el('div', 'bio-ai-msg')
        const avatar = el(
          'div',
          `bio-ai-av ${role === 'user' ? 'is-me' : 'is-ai'}`,
          role === 'user' ? t('ai.avatar.user') : '✦',
        )
        const bubble = el('div', 'bio-ai-bubble')
        const safeText = typeof text === 'string' ? text : ''
        const attachments = role === 'user' ? normalizeImageAttachments(options.attachments) : []
        if (options.markdown === true) {
          renderMarkdownBubble(bubble, safeText)
        } else if (attachments.length > 0) {
          if (safeText !== '') {
            const textNode = el('div', 'bio-ai-msg-text', safeText)
            bubble.append(textNode)
          }
          appendAttachmentGrid(bubble, attachments)
        } else {
          bubble.textContent = safeText
        }
        row.append(avatar, bubble)
        appendChat(row)
        return row
      }

      const appendUser = (text, attachments = []) =>
        appendBubble('user', text, { attachments })
      const appendAssistant = (text, options = {}) => {
        if (typeof text !== 'string' || text === '') return null
        // 助手最终回复走 Markdown；`marker` 的「✓ 已完成」也走同一条路径，
        // 纯文本没有语法时渲染结果就是一段普通文本。
        const row = appendBubble('assistant', text, { markdown: true })
        // 完成标记（模型只调工具、没写正文时的兜底）用绿色区分，不冒充模型原话
        if (options.marker === true) row.className = `${row.className} is-done`.trim()
        return row
      }
      /**
       * 轮末摘要行：唯一的“结果”呈现。
       *
       * 用独立 class（不是普通 assistant 气泡）——验收和用户都能一眼区分
       * “模型说的话”与“文档 diff 的计数”。摘要文本同样走 Markdown：模型/工具
       * 产出的结果里可能带列表或代码，不应该把 `**`、反引号原样倒给用户。
       */
      const appendSummary = (text) => {
        if (typeof text !== 'string' || text === '') return null
        const row = appendBubble('assistant', text, { markdown: true })
        row.className = `${row.className} is-summary`.trim()
        return row
      }

      const PYTHON_SANDBOX_TOOLS = new Set(['python.run_analysis', 'python.run_batch_ops'])

      const formatJsonPreview = (value) => {
        try {
          return JSON.stringify(value, null, 2)
        } catch {
          return String(value)
        }
      }

      const appendPyDetails = (container, role, summaryText, bodyText, asCode = false) => {
        const details = el('details', 'bio-ai-py-details')
        details.dataset.role = role
        const summary = el('summary', '', summaryText)
        const pre = el('pre', 'bio-ai-py-pre', asCode ? '' : bodyText)
        if (asCode) pre.append(el('code', '', bodyText))
        details.append(summary, pre)
        container.append(details)
      }

      const buildBatchOpsSummaryText = (val) => {
        if (!val) return ''
        const parts = []
        const totalOps = Array.isArray(val.ops)
          ? val.ops.length
          : typeof val.emittedCount === 'number' && Number.isFinite(val.emittedCount)
            ? val.emittedCount
            : null
        if (typeof val.appliedCount === 'number' && Number.isFinite(val.appliedCount)) {
          parts.push(
            totalOps !== null
              ? t('ai.python.applied-count', { applied: val.appliedCount, total: totalOps })
              : t('ai.python.applied-count-no-total', { applied: val.appliedCount }),
          )
        }
        const rejectedCount = Array.isArray(val.rejectedOps) ? val.rejectedOps.length : 0
        if (rejectedCount > 0) {
          parts.push(t('ai.python.rejected-count', { count: rejectedCount }))
        }
        if (val.rolledBack === true) parts.push(t('ai.python.rolled-back'))
        return parts.length > 0
          ? t('ai.python.batch-prefix', { summary: parts.join(' · ') })
          : ''
      }

      /**
       * Python 沙箱计算与批量建模可复核卡片（M2 / M3）：
       * 在 `python.run_analysis` 与 `python.run_batch_ops` 调用完成后共用渲染，
       * 展示耗时、批量写摘要（`appliedCount` / `rejectedOps`）、结构化结果 / stdout /
       * 错误 traceback，以及可折叠源码审查区与「复制脚本」按钮（不使用 `.bio-ai-tool`）。
       *
       * 整张卡片可折叠/展开（点击头部或 Enter/Space 切换）：
       * **成功默认收起为一行标题**（`▸` 箭头），**失败默认展开**（`▾` 箭头）让报错立即可见；
       * 内部「查看源码 / 查看异常堆栈 / 被拒绝操作」仍为默认收起的 `<details>`。
       */
      const appendPythonSandboxCard = (progress) => {
        const isBatch = progress?.name === 'python.run_batch_ops'
        const val =
          progress?.value && typeof progress.value === 'object' ? progress.value : null
        const ok = val ? val.ok === true : progress?.ok === true
        const durationMs =
          typeof val?.durationMs === 'number' && Number.isFinite(val.durationMs)
            ? Math.round(val.durationMs)
            : null
        const code =
          typeof progress?.arguments?.code === 'string' ? progress.arguments.code : ''
        const errCode = typeof val?.error?.code === 'string' ? val.error.code : null

        const card = el('div', `bio-ai-py-card${ok ? '' : ' is-error'}`)
        card.dataset.role = 'python-sandbox-card'

        const head = el('div', 'bio-ai-py-head')
        let titleText = ok
          ? isBatch
            ? t('ai.python.batch-title')
            : t('ai.python.calc-title')
          : errCode === 'runtime-unavailable'
            ? t('ai.python.sandbox-unavailable')
            : isBatch
              ? t('ai.python.batch-failed')
              : t('ai.python.calc-failed')
        if (durationMs !== null) titleText += ` · ${durationMs} ms`
        const titleEl = el('span', 'bio-ai-py-title', titleText)
        const chevron = el('span', 'bio-ai-py-chevron', ok ? '▸' : '▾')
        chevron.setAttribute('aria-hidden', 'true')
        const headLeft = el('div', 'bio-ai-py-head-left')
        headLeft.append(chevron, titleEl)

        const actions = el('div', 'bio-ai-py-actions')
        if (code.trim() !== '') {
          const copyBtn = el('button', 'bio-ai-py-copy', t('ai.python.copy'))
          copyBtn.type = 'button'
          copyBtn.dataset.role = 'py-copy-code'
          copyBtn.addEventListener('click', (event) => {
            event?.stopPropagation?.()
            const clip = globalThis.navigator?.clipboard
            if (clip && typeof clip.writeText === 'function') {
              void Promise.resolve(clip.writeText(code)).then(
                () => {
                  copyBtn.textContent = t('ai.python.copied')
                  setTimeout(() => {
                    copyBtn.textContent = t('ai.python.copy')
                  }, 1500)
                },
                () => {
                  copyBtn.textContent = t('ai.python.copy-failed')
                },
              )
            }
          })
          actions.append(copyBtn)
        }
        head.append(headLeft, actions)

        const body = el('div', 'bio-ai-py-body')
        let collapsed = ok
        const applyCollapsed = (next) => {
          collapsed = next === true
          card.className = `bio-ai-py-card${ok ? '' : ' is-error'}${collapsed ? ' is-collapsed' : ''}`
          body.hidden = collapsed
          head.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
          chevron.textContent = collapsed ? '▸' : '▾'
        }
        head.setAttribute('role', 'button')
        head.tabIndex = 0
        head.title = t('ai.python.details-title')
        head.addEventListener('click', () => applyCollapsed(!collapsed))
        head.addEventListener('keydown', (event) => {
          if (event?.target !== undefined && event.target !== head) return
          if (event?.key === 'Enter' || event?.key === ' ') {
            event.preventDefault?.()
            applyCollapsed(!collapsed)
          }
        })
        applyCollapsed(collapsed)

        card.append(head, body)

        const batchSummaryText = buildBatchOpsSummaryText(val)
        if (batchSummaryText !== '') {
          const batchEl = el('div', 'bio-ai-py-note', batchSummaryText)
          batchEl.dataset.role = 'py-batch-summary'
          body.append(batchEl)
        }

        if (!ok) {
          const errMsg =
            typeof val?.error?.message === 'string' && val.error.message !== ''
              ? val.error.message
              : typeof progress?.message === 'string'
                ? progress.message
                : t('ai.python.exec-failed')
          const errEl = el('div', 'bio-ai-py-err', errMsg)
          errEl.dataset.role = 'py-error'
          body.append(errEl)

          if (typeof val?.error?.traceback === 'string' && val.error.traceback.trim() !== '') {
            appendPyDetails(
              body,
              'py-traceback-details',
              t('ai.python.traceback'),
              val.error.traceback.trim(),
            )
          }
        } else if (val && val.result !== undefined) {
          const resPre = el('pre', 'bio-ai-py-pre', formatJsonPreview(val.result))
          resPre.dataset.role = 'py-result'
          body.append(resPre)
        }

        const rejectedOps = Array.isArray(val?.rejectedOps) ? val.rejectedOps : []
        if (rejectedOps.length > 0) {
          appendPyDetails(
            body,
            'py-rejected-ops',
            t('ai.python.rejected-ops', { count: rejectedOps.length }),
            formatJsonPreview(rejectedOps),
          )
        }

        const stdoutText = typeof val?.stdout === 'string' ? val.stdout.trim() : ''
        if (stdoutText !== '') {
          const outPre = el('pre', 'bio-ai-py-pre', stdoutText)
          outPre.dataset.role = 'py-stdout'
          body.append(outPre)
        }

        const stderrText = typeof val?.stderr === 'string' ? val.stderr.trim() : ''
        if (stderrText !== '') {
          const errPre = el('pre', 'bio-ai-py-pre', stderrText)
          errPre.dataset.role = 'py-stderr'
          body.append(errPre)
        }

        if (val?.truncated === true) {
          body.append(el('div', 'bio-ai-py-note', t('ai.python.truncated')))
        }

        if (code.trim() !== '') {
          appendPyDetails(body, 'py-source-details', t('ai.python.source'), code, true)
        }

        appendChat(card)
        return card
      }

      const appendError = (text, options = {}) => {
        // 错误保持纯文本：错误信息可能包含模型返回的任意字符，不做语法解释。
        const row = appendBubble('assistant', text)
        row.className = `${row.className} is-error`.trim()
        if (options.action !== undefined) {
          const action = el('button', 'bio-ai-btn is-ghost bio-ai-inline-btn', options.action.label)
          action.type = 'button'
          action.addEventListener('click', options.action.run)
          row.append(action)
        }
        // 失败必须在折叠条上一眼可见：红字 + 原文放进 title（悬停可读全）
        setBar('failed', t('ai.state.failed'), { title: text })
        removeThinkingRow()
        return row
      }

      /* ──────────────── 语音输入（录音 / 转写 / 插入） ──────────────── */

      function clearVoiceTimer() {
        if (voiceTimer === null) return
        try {
          clearTimeout(voiceTimer)
        } catch {
          // 计时器已失效不应阻断后续清理
        }
        voiceTimer = null
      }

      function showVoiceError(message) {
        voiceError = message
      }

      /** 语音错误清掉后恢复空闲态；错误提示由语音按钮的 title / aria 承担。 */
      function clearVoiceError() {
        voiceError = ''
      }

      /**
       * 语音按钮是输入条唯一新增的常驻控件：状态、禁用原因和 title 全都
       * 现算，不增行、不改输入框高度。录音 / 转写期间发送按钮同步禁用，
       * 避免把旧草稿误发出去。
       */
      function refreshVoiceUi() {
        if (disposed) return
        const transcriberAvailable =
          speechStatus !== null &&
          typeof speechStatus === 'object' &&
          speechStatus.available === true
        let disabled = false
        let label = t('ai.voice.button')
        let aria = t('ai.voice.start-aria')
        let title = t('ai.voice.hint')
        if (voiceState === 'requesting') {
          disabled = true
          aria = t('ai.voice.requesting')
          title = t('ai.voice.requesting')
        } else if (voiceState === 'recording') {
          label = t('ai.voice.stop')
          aria = t('ai.voice.stop-aria')
          title = t('ai.voice.recording-hint')
        } else if (voiceState === 'transcribing') {
          disabled = true
          label = t('ai.voice.transcribing-button')
          aria = t('ai.voice.transcribing')
          title = t('ai.voice.transcribing')
        } else if (!voiceSupported) {
          disabled = true
          title = t('ai.voice.unsupported')
        } else if (speechStatus === null) {
          disabled = true
          title = t('ai.voice.checking')
        } else if (!transcriberAvailable) {
          disabled = true
          title =
            typeof speechStatus?.reason === 'string' && speechStatus.reason !== ''
              ? localizeAiReason(speechStatus.reason)
              : t('ai.voice.unavailable')
        } else if (pendingApproval !== null) {
          disabled = true
          title = t('ai.permission.approval-waiting')
        } else if (busy) {
          disabled = true
          title = t('ai.voice.busy')
        } else if (voiceError !== '') {
          title = voiceError
        }
        voiceButton.disabled = disabled
        voiceButton.textContent = label
        voiceButton.title = title
        voiceButton.setAttribute('aria-label', aria)
        voiceButton.setAttribute('aria-pressed', voiceState === 'recording' ? 'true' : 'false')
        voiceButton.dataset['state'] = voiceState
        voiceButton.className =
          voiceState === 'recording'
            ? 'bio-ai-voice-btn is-recording'
            : voiceState === 'transcribing'
              ? 'bio-ai-voice-btn is-transcribing'
              : 'bio-ai-voice-btn'
        // AI 运行中发送按钮是「停止」，必须保持可用；只有语音占用输入条
        // （录音 / 转写 / 请求麦克风）或审批锁定且不在运行时才禁发。
        sendButton.disabled = voiceState !== 'idle' || (pendingApproval !== null && !busy)
        refreshImageUi()
      }

      function voiceErrorMessage(error) {
        const name = typeof error?.name === 'string' ? error.name : ''
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          return t('ai.voice.error.permission')
        }
        if (name === 'NotFoundError') return t('ai.voice.error.no-device')
        if (name === 'NotReadableError' || name === 'OverconstrainedError') {
          return t('ai.voice.error.busy')
        }
        if (name === 'AbortError') return t('ai.voice.cancelled')
        const message = error instanceof Error ? error.message : String(error)
        return message === ''
          ? t('ai.voice.error.failed')
          : t('ai.voice.error.failed', { message })
      }

      /**
       * 把转写结果插到光标处（与已有草稿拼接），不自动发送。
       * 使用原生 `setRangeText` / input 事件，保留浏览器对输入框的撤销栈
       * 语义；测试 DOM 没有这些 API 时退回直接赋值并调用同一个输入变化函数。
       */
      function insertVoiceText(text) {
        const value = input.value
        const start = Number.isInteger(input.selectionStart)
          ? Math.max(0, Math.min(input.selectionStart, value.length))
          : value.length
        const end = Number.isInteger(input.selectionEnd)
          ? Math.max(start, Math.min(input.selectionEnd, value.length))
          : start
        if (typeof input.setRangeText === 'function') {
          input.setRangeText(text, start, end, 'end')
        } else {
          input.value = value.slice(0, start) + text + value.slice(end)
          const caret = start + text.length
          if (typeof input.setSelectionRange === 'function') input.setSelectionRange(caret, caret)
        }
        input.focus?.()
        if (typeof input.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
          input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
        } else {
          onInputChanged()
        }
      }

      function cancelVoice() {
        clearVoiceTimer()
        // 先让当前 / 在途的语音异步链路失效，再释放 capture 与请求。
        voiceSessionId += 1
        const capture = voiceCapture
        voiceCapture = null
        if (capture !== null) {
          try {
            void Promise.resolve(capture.cancel?.()).catch(() => {})
          } catch {
            // 取消录音失败不应阻断后续 abort / 状态复位
          }
        }
        try {
          voiceAbort?.abort()
        } catch {
          // 已经结束的请求不需要再 abort
        }
        voiceAbort = null
        clearVoiceError()
        voiceState = 'idle'
        if (!disposed) refreshVoiceUi()
      }

      async function startVoice() {
        if (voiceState !== 'idle' || !voiceSupported || busy) return
        if (speechStatus === null || speechStatus.available !== true) {
          showVoiceError(
            typeof speechStatus?.reason === 'string' && speechStatus.reason !== ''
              ? localizeAiReason(speechStatus.reason)
              : t('ai.voice.unavailable'),
          )
          refreshVoiceUi()
          return
        }
        clearVoiceError()
        const maxDurationSeconds =
          Number.isFinite(speechStatus?.maxDurationSeconds) &&
          speechStatus.maxDurationSeconds > 0
            ? speechStatus.maxDurationSeconds
            : 120
        const session = ++voiceSessionId
        voiceState = 'requesting'
        refreshVoiceUi()
        let capture
        try {
          capture = createVoiceCaptureImpl({ scope: globalThis, maxDurationSeconds })
        } catch (error) {
          voiceState = 'idle'
          showVoiceError(voiceErrorMessage(error))
          refreshVoiceUi()
          return
        }
        voiceCapture = capture
        try {
          await capture.start()
          if (disposed || session !== voiceSessionId || voiceCapture !== capture) {
            // 启动期间被取消 / 新一轮录音接管：旧 capture 已由 cancelVoice 释放；
            // 这里只做兜底，绝不把新会话的状态改回 idle。
            if (session === voiceSessionId) {
              try {
                await capture.cancel?.()
              } catch {
                // 启动与取消交错时，释放失败不改变“已退出”的结果
              }
              if (voiceCapture === capture) voiceCapture = null
              voiceState = 'idle'
              if (!disposed) refreshVoiceUi()
            }
            return
          }
          voiceState = 'recording'
          voiceTimer = setTimeout(() => {
            voiceTimer = null
            if (session === voiceSessionId) void finishVoice()
          }, maxDurationSeconds * 1000)
          if (typeof voiceTimer?.unref === 'function') voiceTimer.unref()
          refreshVoiceUi()
        } catch (error) {
          // 已被取消 / 被新会话接管：状态由取消 / 新会话负责，旧失败不得覆盖。
          if (session !== voiceSessionId) return
          try {
            await capture.cancel?.()
          } catch {
            // 失败路径的清理异常不覆盖原始错误
          }
          if (voiceCapture === capture) voiceCapture = null
          voiceState = 'idle'
          if (!disposed) {
            showVoiceError(voiceErrorMessage(error))
            refreshVoiceUi()
          }
        }
      }

      async function finishVoice() {
        if (voiceState !== 'recording') return
        clearVoiceTimer()
        const session = voiceSessionId
        const capture = voiceCapture
        voiceCapture = null
        voiceState = 'transcribing'
        refreshVoiceUi()
        if (capture === null) {
          voiceState = 'idle'
          refreshVoiceUi()
          return
        }
        const abort = new AbortController()
        voiceAbort = abort
        try {
          const audio = await capture.finish()
          if (disposed || session !== voiceSessionId) return
          if (!(audio instanceof Uint8Array) || audio.byteLength === 0) {
            throw new Error(t('ai.voice.empty'))
          }
          const result = await transcribeImpl(audio, abort.signal)
          if (disposed || session !== voiceSessionId) return
          const text = typeof result?.text === 'string' ? result.text.trim() : ''
          if (text === '') {
            showVoiceError(t('ai.voice.empty'))
          } else {
            insertVoiceText(text)
            clearVoiceError()
          }
        } catch (error) {
          if (!disposed && session === voiceSessionId) {
            showVoiceError(
              abort.signal.aborted ? t('ai.voice.cancelled') : voiceErrorMessage(error),
            )
          }
        } finally {
          if (voiceAbort === abort) voiceAbort = null
          // 取消 / 重启后旧的 finish 不得改动新会话的状态。
          if (session === voiceSessionId) {
            voiceState = 'idle'
            if (!disposed) refreshVoiceUi()
          }
        }
      }

      async function onVoiceClick() {
        if (voiceState === 'recording') {
          await finishVoice()
          return
        }
        if (voiceState !== 'idle' || busy) return
        await startVoice()
      }

      function applySpeechStatus(status) {
        speechStatus =
          status !== null &&
          typeof status === 'object' &&
          status.speech !== null &&
          typeof status.speech === 'object'
            ? status.speech
            : null
        refreshVoiceUi()
      }

      /* ──────────────── 上下文占用（P311） ──────────────── */

      /**
       * 画输入框下方右端的上下文占用：`12.3k / 24k · 51%`。
       *
       * 数据来自 `runtime.contextUsage()`（system 提示 + 保存中的历史，字符口径）
       * 或 agent 每一步上报的 `context_usage`；不可用时显示
       * `—`，不拿 0 冒充“没有占用”。超 80% 琥珀色、超 100% 错误色。
       */
      const renderContextUsage = (usage) => {
        const available = usage !== null && typeof usage === 'object' && usage.available === true
        contextMeter.textContent = formatContextUsage(usage)
        const level = available ? usage.level : 'ok'
        contextMeter.className =
          level === 'warn'
            ? 'bio-ai-context-meter is-warn'
            : level === 'danger'
              ? 'bio-ai-context-meter is-danger'
              : 'bio-ai-context-meter'
        const measuredSuffix =
          available && typeof usage.measuredPromptTokens === 'number' && usage.measuredPromptTokens > 0
            ? t('ai.context.measured', { tokens: usage.measuredPromptTokens }) +
              (typeof usage.cacheHitTokens === 'number' && typeof usage.cacheHitPercent === 'number'
                ? t('ai.context.cache', {
                    tokens: usage.cacheHitTokens,
                    percent: usage.cacheHitPercent,
                  })
                : '') +
              (usage.recommendCompact === true ? t('ai.context.compact-hint') : '')
            : ''
        const budgetDetail =
          typeof usage.budgetTokens === 'number' && usage.budgetTokens > 0
            ? t('ai.context.budget-tokens', {
                budgetTokens: usage.budgetTokens,
                budgetChars: usage.budgetChars,
              })
            : t('ai.context.budget-chars', { budgetChars: usage.budgetChars })
        contextMeter.title = available
          ? t('ai.context.main', {
              chars: usage.chars,
              system: usage.systemChars,
              history: usage.historyChars,
              budget: budgetDetail,
              tokens: usage.tokens,
              measured: measuredSuffix,
            })
          : t('ai.context.unavailable')
      }

      /** 现取一次占用（挂载 / 轮末 / 压缩 / 清空后调用）；失败显示 `—`。 */
      const refreshContextMeter = () => {
        try {
          renderContextUsage(runtime.contextUsage())
        } catch {
          renderContextUsage(null)
        }
      }

      /* ────────────────── 折叠条状态（不展开也能看到） ────────────────── */

      /** 抽屉"展开"：dock 模式看标签是否激活，旧模式看抽屉是否可见。 */
      const drawerOpen = () => (dockMode ? dockContext.isActive() === true : !isHidden(drawer))

      const clearDoneTimer = () => {
        if (doneTimer === null) return
        try {
          clearTimeout(doneTimer)
        } catch {
          // 计时器实现异常不该影响后续状态切换
        }
        doneTimer = null
      }

      /**
       * 切换运行状态（只更新可访问性与 dock 徽标）。
       *
       * 输入框始终可用；运行中提交由 `send()` 走队列。停止入口是输入行
       * 常驻的发送/停止切换按钮（运行中也可用 Esc / `/stop`）。
       */
      const setBar = (kind, text, options = {}) => {
        barKind = kind
        barText = typeof text === 'string' ? text : ''
        barTitle = typeof options.title === 'string' ? options.title : ''
        clearDoneTimer()
        unread = (kind === 'done' || kind === 'failed') && !drawerOpen()
        notifyBadge()
        if (kind === 'done' && !unread) {
          doneTimer = setTimeout(() => {
            doneTimer = null
            if (barKind !== 'done' || unread) return
            barKind = 'idle'
            barText = ''
            barTitle = ''
            notifyBadge()
          }, DONE_BADGE_HIDE_MS)
          // Node 测试里不让一个 2.4 s 的展示计时把进程吊住；浏览器没有 unref
          if (typeof doneTimer?.unref === 'function') doneTimer.unref()
        }
      }

      const clearBar = () => {
        clearDoneTimer()
        barKind = 'idle'
        barText = ''
        barTitle = ''
        unread = false
        notifyBadge()
      }

      /** 新内容到达且抽屉被用户收起：点亮 dock 标签的未读徽标，不能静默。 */
      const markUnread = () => {
        if (drawerOpen() || unread) return
        unread = true
        notifyBadge()
      }

      const setInputBusy = (value) => {
        busy = value
        if (dockMode) dockContext.activity.setRunning('ai', value === true)
        notifyBadge()
        // 审批等待期间输入框锁定；运行本身不锁输入（运行中输入走队列）。
        input.disabled = pendingApproval !== null
        input.setAttribute('aria-busy', value ? 'true' : 'false')
        // 常驻按钮只切换文案/视觉/状态/aria，不再增删 DOM。
        sendButton.textContent = value ? t('ai.stop') : t('ai.send')
        sendButton.className = value ? 'bio-ai-send-btn is-stop' : 'bio-ai-send-btn'
        sendButton.dataset['state'] = value ? 'stop' : 'send'
        sendButton.setAttribute('aria-label', value ? t('ai.stop-aria') : t('ai.send-aria'))
        refreshVoiceUi()
        refreshImageUi()
        renderPendingImages()
      }

      /* ────────────────────── 排队 / 模式提示 ────────────────────── */

      /**
       * 把计划模式/入队模式写到 input 的 data-* 与 aria-description/title。
       *
       * 按钮拿掉后，这些状态仍要"看得见、读得出"：视觉用户看对话区里最近一次
       * `/plan`、`/steer` 的提示，读屏用户从 aria-description 听到当前模式；
       * 下拉打开时描述也会实时刷新。
       */
      const renderModeHints = () => {
        const planOn = runtime.planMode === true
        input.dataset['planMode'] = planOn ? 'on' : 'off'
        input.dataset['queueMode'] = composeMode
        const hint =
          t('ai.hint.input', {
            plan: planOn ? t('ai.hint.plan-on') : t('ai.hint.plan-off'),
            queue: composeMode === 'steer' ? t('ai.hint.queue-steer') : t('ai.hint.queue-followup'),
          })
        input.setAttribute('aria-description', hint)
        input.title = hint
        refreshImageUi()
        if (slashOpen) renderSlashMenu()
      }

      /**
       * 画队列条。每条可改内容、切模式、置顶、删除；摘要固定一句话说明
       * "排了几条、几条下步注入、几条结束后发送"。
       */
      const renderQueue = (items, summary) => {
        const list = Array.isArray(items) ? items : []
        renderModeHints()
        if (list.length === 0) {
          setHidden(queueBar, true)
          queueList.replaceChildren()
          return
        }
        setHidden(queueBar, false)
        const steer = summary?.steer ?? list.filter((item) => item.mode === 'steer').length
        const followup = summary?.followup ?? list.length - steer
        queueSummary.textContent = t('ai.queue.summary', {
          count: list.length,
          steer,
          followup,
        })
        queueList.replaceChildren()
        for (const item of list) {
          const row = el('div', 'bio-ai-queue-item')
          row.dataset['queueId'] = item.id
          const modeToggle = el(
            'button',
            item.mode === 'steer' ? 'bio-ai-queue-mode is-steer' : 'bio-ai-queue-mode',
            item.mode === 'steer' ? t('ai.queue.mode.steer') : t('ai.queue.mode.followup'),
          )
          modeToggle.type = 'button'
          modeToggle.dataset['act'] = 'queue-mode'
          modeToggle.addEventListener('click', () => {
            runtime.queue.setMode(item.id, item.mode === 'steer' ? 'followup' : 'steer')
          })
          const content = el('input', 'bio-ai-queue-text')
          content.type = 'text'
          content.value = item.content
          content.dataset['role'] = 'queue-content'
          content.addEventListener('change', () => {
            runtime.queue.update(item.id, { content: content.value })
          })
          const up = el('button', 'bio-ai-queue-act', t('ai.queue.move-top'))
          up.type = 'button'
          up.dataset['act'] = 'queue-up'
          up.addEventListener('click', () => runtime.queue.moveTop(item.id))
          const remove = el('button', 'bio-ai-queue-act is-warn', t('ai.queue.remove'))
          remove.type = 'button'
          remove.dataset['act'] = 'queue-del'
          remove.addEventListener('click', () => runtime.queue.remove(item.id))
          row.append(modeToggle, content, up, remove)
          queueList.append(row)
        }
      }

      /** 运行中把输入送进队列；空闲时真正开一轮。 */
      const enqueueOrSend = async (text) => {
        const mode = composeMode
        const result = await runtime.submit(text, mode)
        if (result.status === 'busy') {
          // 计划审批/执行期间不插普通对话：明确告诉用户，不静默吞掉这条消息。
          appendNotice(
            result.reason === 'plan-approval'
              ? t('ai.queue.busy-plan')
              : t('ai.queue.busy-generic'),
            'is-warn',
          )
          return
        }
        if (result.status === 'queued') {
          input.value = ''
          resetRecall()
          setBar('busy', t('ai.state.thinking'))
        }
      }

      /* ────────────────────── 上下文数据（只供 AI 动态上下文） ────────────────────── */

      const safeResolveSource = () => {
        try {
          return typeof resolveSource === 'function' ? resolveSource() : undefined
        } catch {
          return undefined
        }
      }
      const safeRead = (read, fallback) => {
        try {
          const value = typeof read === 'function' ? read() : undefined
          return value === undefined || value === null ? fallback : value
        } catch {
          return fallback
        }
      }

      const refreshContext = () => {
        if (disposed) return
        const source = safeResolveSource()
        const workspace = safeRead(getWorkspace, null)
        const selection = safeRead(getSelection, undefined)
        const tools = safeRead(getTools, null)
        catalog = buildToolCatalog(tools)
        documentSnapshot = readDocumentSnapshot(safeRead(getDocument, null))
        const context = readContext(source, {
          workspace,
          selection,
          ...(fallbackSnapshot === null ? {} : { snapshot: fallbackSnapshot }),
        })
        lastContext = context
      }

      /* ────────────────────── 抽屉 / 提案卡开关 ────────────────────── */

      /**
       * 展开抽屉并滚到最新。
       *
       * 展开即"用户看到了"：清除未读点；「✓ 已完成」这种一次性提示也一并收起。
       * 失败状态保留（红字仍在折叠条上），直到下一次发送。
       */
      const openDrawer = () => {
        if (dockMode) {
          // 切到 AI 标签（不动 dock 收起状态：用户从命令里触发提案时要能看见）
          dockContext.activate()
        } else {
          setHidden(drawer, false)
        }
        if (barKind === 'done') {
          clearBar()
        } else if (unread) {
          unread = false
          notifyBadge()
        }
        scrollChat()
        notifyBadge()
      }
      const closeDrawer = () => {
        if (dockMode) {
          // dock 的"收起"是收起整条底栏，不是隐藏会话（隐藏会让人以为内容丢了）
          dockContext.collapse()
          return
        }
        setHidden(drawer, true)
        // 收起时刚完成的「✓ 已完成」不再有意义；未读点只属于"收起之后到达的新内容"
        if (barKind === 'done') clearBar()
        notifyBadge()
      }

      /* ────────────────────── 历史命令 ────────────────────── */

      function loadCommands() {
        try {
          const raw = storageImpl.getItem(historyKey())
          if (typeof raw !== 'string') return []
          const parsed = JSON.parse(raw)
          if (!Array.isArray(parsed)) return []
          return parsed.filter((item) => typeof item === 'string' && item !== '').slice(-historyLimit)
        } catch {
          return []
        }
      }

      const saveCommands = () => {
        try {
          storageImpl.setItem(historyKey(), JSON.stringify(commands))
        } catch {
          // 配额满了 / storage 不可写：历史失效不影响对话
        }
      }

      const resetRecall = () => {
        recallIndex = -1
        recallDraft = ''
      }

      const pushCommand = (text) => {
        if (commands[commands.length - 1] !== text) commands.push(text)
        commands = commands.slice(-historyLimit)
        saveCommands()
        resetRecall()
      }

      /** ↑ = -1 往更早，↓ = +1 往更近；回到 -1 时恢复召回前的草稿。 */
      const recall = (step) => {
        if (commands.length === 0) return
        if (recallIndex === -1) {
          if (step > 0) return
          recallDraft = input.value
          recallIndex = commands.length - 1
        } else {
          const next = recallIndex + step
          if (next < 0) return
          if (next >= commands.length) {
            recallIndex = -1
            input.value = recallDraft
            return
          }
          recallIndex = next
        }
        input.value = commands[recallIndex] ?? ''
      }

      /* ────────────────────── 发送 / 停止 / 队列 / 计划 ────────────────────── */

      const PLAN_STATUS_KEYS = {
        proposed: 'ai.plan.status.proposed',
        returned: 'ai.plan.status.returned',
        approved: 'ai.plan.status.approved',
        running: 'ai.plan.status.running',
        paused: 'ai.plan.status.paused',
        halted: 'ai.plan.status.halted',
        escalated: 'ai.plan.status.escalated',
        done: 'ai.plan.status.done',
      }
      const planStatusText = (status) => {
        const key = PLAN_STATUS_KEYS[status]
        return key === undefined ? String(status ?? '') : t(key)
      }

      /** 运行/协作中的提示行（不冒充模型原话）。 */
      const appendNotice = (text, kind = '') => {
        if (typeof text !== 'string' || text === '') return null
        const row = el('div', `bio-ai-notice ${kind}`.trim(), text)
        appendChat(row)
        markUnread()
        return row
      }

      /* ────────────────────── 项目权限入口与 L2 审批卡 ────────────────────── */
      //
      // 交互形态参考 DSH：当前会话/项目的权限在输入栏选择；L2 的逐次确认
      // 不再弹宿主模态框，而是在对话里放一张“等待审批”卡片。授权语义仍是
      // BiO 自己的：没有“记住我的选择”，也没有默认 L2。

      /** 菜单/触发按钮里显示的当前项目名；没有名字时退回项目 id。 */
      const permissionProjectLabel = (state) => {
        let workspace = null
        try {
          workspace = getWorkspace()
        } catch {
          workspace = null
        }
        const id = typeof state.projectId === 'string' && state.projectId !== '' ? state.projectId : null
        if (
          id !== null &&
          workspace !== null &&
          typeof workspace === 'object' &&
          workspace.id === id &&
          typeof workspace.name === 'string' &&
          workspace.name.trim() !== ''
        ) {
          return workspace.name
        }
        return id ?? t('ai.permission.confirm-project-fallback')
      }

      /** 触发按钮的悬停/读屏说明：把不可设置的原因说清楚，不画假可点。 */
      const permissionTriggerTitle = (state) => {
        if (!state.loaded) {
          return typeof state.error === 'string' && state.error !== ''
            ? state.error
            : t('ai.permission.loading')
        }
        if (state.saving) return t('ai.permission.saving')
        if (!state.canSetLevel) {
          if (typeof state.error === 'string' && state.error !== '') return state.error
          return typeof state.reason === 'string' && state.reason !== ''
            ? localizeAiReason(state.reason)
            : t('ai.permission.project-only')
        }
        if (typeof state.error === 'string' && state.error !== '') return state.error
        return t('ai.permission.chip-title', {
          level: t(`ai.permission.level-${state.level}`),
          project: permissionProjectLabel(state),
        })
      }

      /** 宿主菜单项：项目标题 + L0/L1/L2，带每级说明与勾选。 */
      const permissionMenuItems = (state) => {
        const locked = !state.loaded || !state.canSetLevel || state.saving || pendingApproval !== null
        return [
          {
            type: 'header',
            label: t('ai.permission.project-current', {
              project: permissionProjectLabel(state),
            }),
          },
          ...AI_PERMISSION_LEVELS.map((level) => {
            const checked = state.level === level
            return {
              id: `ai-permission-${level}`,
              type: 'checkbox',
              icon: PERMISSION_ICONS[level] ?? '·',
              label: t(`ai.permission.level-${level}`),
              description: t(`ai.permission.level-${level}-hint`),
              checked,
              ...(checked ? { shortcut: '✓' } : {}),
              disabled: locked,
              onSelect: () => {
                void choosePermission(level)
              },
            }
          }),
        ]
      }

      /** 把 manager 的当前状态画到脚注行触发按钮与菜单上。 */
      const updatePermissionUi = (state) => {
        if (disposed || permissionButton === null) return
        if (permissionIcon !== null) {
          permissionIcon.textContent = state.loaded
            ? PERMISSION_ICONS[state.level] ?? '·'
            : '…'
        }
        if (permissionLabel !== null) {
          permissionLabel.textContent = state.loaded
            ? t(`ai.permission.chip-${state.level}`)
            : '…'
        }
        const disabled =
          !state.loaded || !state.canSetLevel || state.saving || pendingApproval !== null
        permissionButton.disabled = disabled
        permissionButton.dataset['level'] = state.loaded ? state.level : ''
        const title = permissionTriggerTitle(state)
        permissionButton.title = title
        permissionButton.setAttribute('aria-label', title)
        if (permissionMenu !== null) {
          if (disabled && permissionMenu.isOpen === true) permissionMenu.close()
          permissionMenu.setItems(permissionMenuItems(state))
          permissionButton.setAttribute(
            'aria-expanded',
            permissionMenu.isOpen === true ? 'true' : 'false',
          )
        }
      }

      const refreshPermissionUi = () => {
        if (permissionManager === null || permissionButton === null) return
        updatePermissionUi(permissionManager.snapshot())
        if (
          permissionMenu !== null &&
          typeof permissionMenu.element?.setAttribute === 'function'
        ) {
          permissionMenu.element.setAttribute('aria-label', t('ai.permission.menu-aria'))
        }
      }

      const choosePermission = async (level) => {
        if (permissionManager === null) return
        const state = permissionManager.snapshot()
        if (
          !state.loaded ||
          !state.canSetLevel ||
          state.saving ||
          pendingApproval !== null ||
          state.level === level
        ) {
          return
        }
        try {
          await permissionManager.setLevel(level)
        } catch (error) {
          if (disposed) return
          const message = error instanceof Error ? error.message : String(error)
          openDrawer()
          appendNotice(t('ai.permission.save-failed-detail', { error: message }), 'is-error')
        }
      }

      /** 审批锁定改变后同步输入框、语音/图片入口与权限按钮。 */
      const syncApprovalLock = () => {
        if (disposed) return
        input.disabled = pendingApproval !== null
        refreshPermissionUi()
        refreshVoiceUi()
      }

      /**
       * 结束当前待审批请求。`notice` 为 false 用于停止/卸载/权限降级等
       * 非用户选择路径，避免在不应说话的时候补一条“已允许/已拒绝”。
       */
      const resolvePendingApproval = (allow, options = {}) => {
        if (pendingApproval === null) return
        const current = pendingApproval
        pendingApproval = null
        current.allowButton.disabled = true
        current.denyButton.disabled = true
        current.card.remove()
        if (options.notice !== false) {
          appendNotice(
            t(allow ? 'ai.permission.decision-allow' : 'ai.permission.decision-deny', {
              tool: current.tool,
            }),
            allow ? 'is-plan' : 'is-warn',
          )
        }
        if (!disposed) {
          syncApprovalLock()
          if (options.focus === true) input.focus?.()
        }
        current.resolve(allow === true)
      }

      /**
       * 在对话里放一张等待审批卡片，并返回一个直到用户选择才 resolve 的
       * Promise。卡片等待期间输入框锁定；按键 Enter 允许一次、Esc 拒绝。
       */
      presentApproval = (view) =>
        new Promise((resolve) => {
          if (disposed) {
            resolve(false)
            return
          }
          if (pendingApproval !== null) {
            resolvePendingApproval(false, { notice: false, focus: false })
          }
          const tool =
            typeof view?.name === 'string' && view.name !== '' ? view.name : '—'
          const project =
            typeof view?.project === 'string' && view.project !== ''
              ? view.project
              : t('ai.permission.confirm-project-fallback')
          const card = el('div', 'bio-ai-approval')
          card.dataset['role'] = 'ai-approval'
          card.setAttribute('role', 'group')
          card.setAttribute('aria-label', t('ai.permission.approval-aria'))
          card.setAttribute('aria-live', 'polite')
          card.setAttribute('tabindex', '-1')
          const strip = el('div', 'bio-ai-approval-strip')
          const dot = el('span', 'bio-ai-approval-dot')
          dot.setAttribute('aria-hidden', 'true')
          strip.append(
            dot,
            el('span', 'bio-ai-approval-waiting', t('ai.permission.approval-waiting')),
          )
          card.append(
            strip,
            el('div', 'bio-ai-approval-title', t('ai.permission.confirm-title')),
            el(
              'div',
              'bio-ai-approval-message',
              t('ai.permission.confirm-message', { tool, project }),
            ),
          )
          const description = typeof view?.description === 'string' ? view.description.trim() : ''
          if (description !== '') {
            card.append(el('div', 'bio-ai-approval-description', description))
          }
          const argsPreview = typeof view?.argsPreview === 'string' ? view.argsPreview : ''
          if (argsPreview !== '') {
            card.append(
              el(
                'pre',
                'bio-ai-approval-args',
                t('ai.permission.confirm-args', { args: argsPreview }),
              ),
            )
          }
          if (view?.impact === 'irreversible') {
            card.append(
              el('div', 'bio-ai-approval-warning', t('ai.permission.approval-warning')),
            )
          }
          const actions = el('div', 'bio-ai-approval-actions')
          const denyButton = el('button', 'bio-ai-btn is-ghost', t('ai.permission.confirm-deny'))
          denyButton.type = 'button'
          denyButton.dataset['act'] = 'ai-permission-deny'
          const allowButton = el('button', 'bio-ai-btn is-primary', t('ai.permission.confirm-allow'))
          allowButton.type = 'button'
          allowButton.dataset['act'] = 'ai-permission-allow'
          actions.append(denyButton, allowButton)
          card.append(
            actions,
            el('div', 'bio-ai-approval-note', t('ai.permission.confirm-note')),
          )
          denyButton.addEventListener('click', () => {
            resolvePendingApproval(false, { focus: true })
          })
          allowButton.addEventListener('click', () => {
            resolvePendingApproval(true, { focus: true })
          })
          card.addEventListener('keydown', (event) => {
            if (event?.isComposing === true) return
            const key = event?.key
            if (key !== 'Escape' && key !== 'Enter') return
            const target = event?.target
            const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : ''
            const textControl =
              tag === 'INPUT' ||
              tag === 'TEXTAREA' ||
              tag === 'SELECT' ||
              target?.isContentEditable === true
            if (textControl) return
            // 焦点在按钮上时让回车走浏览器原生 click（拒绝按钮也保持自己的动作）。
            if (key === 'Enter' && tag === 'BUTTON') return
            event.preventDefault?.()
            event.stopPropagation?.()
            resolvePendingApproval(key === 'Enter', { focus: true })
          })
          appendChat(card)
          openDrawer()
          pendingApproval = { resolve, card, denyButton, allowButton, tool }
          syncApprovalLock()
          card.focus?.()
        })

      // 脚注行权限入口只有在“宿主共享菜单 + manager”都存在时才存在；审批卡
      // 本身不依赖菜单，旧宿主 / 单测注入 getPermissionLevel 时也能工作。
      if (permissionManager !== null && permissionButton !== null && createMenuOption !== null) {
        try {
          permissionMenu = createMenuOption({
            doc,
            anchor: permissionButton,
            placement: 'top',
            ariaLabel: t('ai.permission.menu-aria'),
            className: 'bio-ai-permission-menu',
            items: permissionMenuItems(permissionManager.snapshot()),
            onClose: () => {
              permissionButton?.setAttribute('aria-expanded', 'false')
            },
          })
        } catch {
          permissionMenu = null
        }
        if (permissionMenu === null) {
          // 不能放一个点不开的假控件：菜单造不出来就撤回按钮。
          permissionButton.remove()
          permissionButton = null
          permissionIcon = null
          permissionLabel = null
          permissionChevron = null
        } else {
          permissionButton.addEventListener('click', () => {
            if (permissionButton === null || permissionMenu === null) return
            if (permissionButton.disabled) return
            if (slashOpen) closeSlashMenu()
            permissionMenu.toggle()
            permissionButton.setAttribute(
              'aria-expanded',
              permissionMenu.isOpen === true ? 'true' : 'false',
            )
          })
        }
      }
      if (permissionManager !== null) {
        permissionUnsubscribe = permissionManager.subscribe((state) => {
          if (disposed) return
          if (permissionButton !== null) updatePermissionUi(state)
          // L2 只能在当前项目内使用：权限降级/切项目后，旧审批卡不能继续等待。
          if (pendingApproval !== null && state.level !== 'project') {
            resolvePendingApproval(false, { notice: false, focus: false })
          }
        })
        refreshPermissionUi()
      }

      const appendRoleLine = (role, taskId) => {
        const label = ROLE_LABELS[role] ?? role
        const text =
          taskId === undefined
            ? t('ai.role.start', { label, role })
            : t('ai.role.task', { label, role, taskId })
        const row = el('div', 'bio-ai-role-line', text)
        row.dataset['role'] = 'role-line'
        appendChat(row)
        markUnread()
      }

      const appendSteer = (text) => {
        const row = el('div', 'bio-ai-msg is-steer')
        row.append(el('div', 'bio-ai-av is-me', t('ai.avatar.user')))
        row.append(el('div', 'bio-ai-bubble', t('ai.steer.prefix', { text })))
        appendChat(row)
        markUnread()
      }

      const appendTaskLine = (progress) => {
        const task = (runtime.plan?.tasks ?? []).find((candidate) => candidate.id === progress.taskId)
        const label = task?.title ?? progress.taskId
        const row = el(
          'div',
          `bio-ai-task-line${progress.status === 'failed' ? ' is-warn' : progress.status === 'done' ? ' is-ok' : ''}`,
          t('ai.task.line', {
            taskId: progress.taskId,
            label,
            status: progress.status,
            note:
              progress.note === undefined ? '' : t('ai.task.note-suffix', { note: progress.note }),
          }),
        )
        appendChat(row)
        markUnread()
      }

      const appendReview = (progress) => {
        const verdict =
          progress.verdict ?? (progress.review?.verdict ?? t('ai.review.undetermined'))
        const round =
          progress.round === undefined ? '' : t('ai.review.round', { round: progress.round })
        const row = el(
          'div',
          `bio-ai-review${verdict === 'pass' ? ' is-ok' : verdict === 'reject' ? ' is-error' : ' is-warn'}`,
        )
        row.append(el('div', 'bio-ai-review-head', t('ai.review.head', { round, verdict })))
        const findings = progress.findings ?? progress.review?.findings ?? []
        for (const finding of findings) {
          row.append(
            el('div', 'bio-ai-review-finding', `[${finding.severity}] ${finding.problem} → ${finding.requiredFix}`),
          )
        }
        appendChat(row)
        markUnread()
      }

      const appendMailbox = (progress) => {
        const row = el(
          'div',
          'bio-ai-mail',
          t('ai.mailbox.line', {
            from: progress.from,
            to: progress.to,
            kind: progress.kind,
            summary: progress.summary ?? '',
          }),
        )
        appendChat(row)
      }

      /* ── 流式正文 ── */

      const resetStream = () => {
        streamRow = null
        streamBubble = null
        streamText = ''
        removeThinkingRow()
      }

      const ensureStreamBubble = (role) => {
        if (streamBubble !== null) return streamBubble
        const row = el('div', 'bio-ai-msg')
        const avatarText = role === 'planner' ? '◇' : role === 'reviewer' ? '✓' : role === 'modeler' ? '◆' : '✦'
        row.append(el('div', 'bio-ai-av is-ai', avatarText))
        const bubble = el('div', 'bio-ai-bubble')
        row.append(bubble)
        appendChat(row)
        streamRow = row
        streamBubble = bubble
        streamText = ''
        return bubble
      }

      const appendDelta = (text, role) => {
        if (typeof text !== 'string' || text === '') return
        removeThinkingRow()
        const bubble = ensureStreamBubble(role)
        streamText += text
        bubble.textContent = streamText
        assistantTextSeen = true
        markUnread()
        scrollChat()
      }

      const finalizeAssistant = (text, role) => {
        removeThinkingRow()
        if (typeof text !== 'string' || text === '') {
          resetStream()
          return
        }
        if (streamBubble !== null) {
          // 流式期间是纯文本（避免半截 Markdown 闪烁）；完成后在同一个气泡里
          // 一次性重画成富文本。即使 `streamText === text` 也要重画，否则
          // “只有一次 delta、没有分片”的回复永远停在纯文本。
          renderMarkdownBubble(streamBubble, text)
          if (streamRow !== null && role !== undefined) {
            streamRow.dataset['role'] = role
          }
        } else {
          const row = appendAssistant(text)
          if (row !== null && role !== undefined) {
            row.dataset['role'] = role
          }
        }
        assistantTextSeen = true
        resetStream()
        markUnread()
      }

      /* ── 计划面板 ── */

      const planEditable = () =>
        planStatusValue === 'proposed' ||
        planStatusValue === 'returned' ||
        planStatusValue === 'halted' ||
        planStatusValue === 'paused'

      const setPlanDraft = (plan, status) => {
        if (plan === null || plan === undefined) {
          planDraft = null
        } else {
          planDraft = structuredClone(plan)
        }
        if (status !== undefined) planStatusValue = status
        renderPlan()
      }

      const renderPlan = () => {
        if (planDraft === null) {
          setHidden(planCard, true)
          return
        }
        setHidden(planCard, false)
        planStatusChip.textContent = planStatusText(planStatusValue)
        planStatusChip.className = `bio-ai-plan-status is-${planStatusValue ?? 'unknown'}`
        planGoal.value = planDraft.goal ?? ''
        planGoal.disabled = !planEditable()

        if (planReviewValue !== null) {
          setHidden(planReview, false)
          if (planReviewValue.ok === false) {
            planReview.textContent = t('ai.plan.review.invalid', {
              error:
                planReviewValue.error ?? t('ai.plan.review.invalid-fallback'),
            })
          } else {
            const findings = Array.isArray(planReviewValue.findings) ? planReviewValue.findings : []
            planReview.textContent = t('ai.plan.review.head', {
              verdict: planReviewValue.verdict,
              findings:
                findings.length === 0
                  ? ''
                  : `${t('ai.list.semicolon')}${findings.map((item) => item.problem).join(t('ai.list.semicolon'))}`,
            })
          }
        } else {
          setHidden(planReview, true)
        }

        if (reviewLog.length === 0) {
          setHidden(planReviews, true)
          planReviews.replaceChildren()
        } else {
          setHidden(planReviews, false)
          planReviews.replaceChildren()
          for (const entry of reviewLog) {
            const line = el(
              'div',
              `bio-ai-plan-review-round is-${entry.verdict}`,
              t('ai.plan.review.round', {
                round: entry.round,
                verdict: entry.verdict,
                findings:
                  entry.findings.length === 0
                    ? ''
                    : `${t('ai.list.semicolon')}${entry.findings.map((finding) => finding.problem).join(t('ai.list.semicolon'))}`,
              }),
            )
            planReviews.append(line)
          }
        }

        planTasks.replaceChildren()
        for (const [index, task] of (planDraft.tasks ?? []).entries()) {
          const row = el('div', 'bio-ai-plan-task')
          row.dataset['taskId'] = task.id
          const title = el('input', 'bio-ai-plan-field is-title')
          title.type = 'text'
          title.value = task.title ?? ''
          title.dataset['field'] = 'title'
          title.disabled = !planEditable()
          title.addEventListener('input', () => {
            task.title = title.value
          })
          const assignee = el('select', 'bio-ai-plan-field is-role')
          assignee.dataset['field'] = 'assignee'
          for (const role of ['planner', 'modeler', 'reviewer']) {
            const option = el('option', '', ROLE_LABELS[role] ?? role)
            option.value = role
            if (task.assignee === role) option.selected = true
            assignee.append(option)
          }
          assignee.disabled = !planEditable()
          assignee.addEventListener('change', () => {
            task.assignee = assignee.value
            renderPlan()
          })
          const deps = el('input', 'bio-ai-plan-field is-deps')
          deps.type = 'text'
          deps.value = (task.dependsOn ?? []).join(', ')
          deps.placeholder = t('ai.plan.deps-placeholder')
          deps.dataset['field'] = 'dependsOn'
          deps.disabled = !planEditable()
          deps.addEventListener('input', () => {
            task.dependsOn = deps.value
              .split(/[,，;；]/)
              .map((part) => part.trim())
              .filter((part) => part !== '')
          })
          const writesLabel = el('label', 'bio-ai-plan-writes')
          const writes = el('input', '')
          writes.type = 'checkbox'
          writes.checked = task.writes === true
          writes.disabled = !planEditable()
          writes.addEventListener('change', () => {
            task.writes = writes.checked
          })
          writesLabel.append(writes, el('span', '', t('ai.plan.writes')))
          const tools = el('input', 'bio-ai-plan-field is-tools')
          tools.type = 'text'
          tools.value = (task.tools ?? []).join(', ')
          tools.placeholder = t('ai.plan.tools-placeholder')
          tools.dataset['field'] = 'tools'
          tools.disabled = !planEditable()
          tools.addEventListener('input', () => {
            task.tools = tools.value
              .split(/[,，;；]/)
              .map((part) => part.trim())
              .filter((part) => part !== '')
          })
          const acceptance = el('input', 'bio-ai-plan-field is-acceptance')
          acceptance.type = 'text'
          acceptance.value = (task.acceptance ?? []).join('；')
          acceptance.placeholder = t('ai.plan.acceptance-placeholder')
          acceptance.dataset['field'] = 'acceptance'
          acceptance.disabled = !planEditable()
          acceptance.addEventListener('input', () => {
            task.acceptance = acceptance.value
              .split(/[;；]/)
              .map((part) => part.trim())
              .filter((part) => part !== '')
          })
          const status = runtime.tasks[task.id] ?? 'pending'
          row.append(
            el('span', 'bio-ai-plan-index', `${index + 1}.`),
            title,
            assignee,
            deps,
            writesLabel,
            tools,
            acceptance,
            el('span', `bio-ai-plan-taskstatus is-${status}`, status),
          )
          planTasks.append(row)
        }

        const issues = Array.isArray(planIssuesValue) ? planIssuesValue : []
        if (issues.length === 0) {
          setHidden(planIssues, true)
          planIssues.replaceChildren()
        } else {
          setHidden(planIssues, false)
          planIssues.replaceChildren()
          for (const issue of issues) {
            planIssues.append(
              el(
                'div',
                'bio-ai-plan-issue',
                t('ai.plan.issue', {
                  field: issue.field ?? '',
                  message: issue.message ?? issue.code ?? t('ai.plan.issue-fallback'),
                }),
              ),
            )
          }
        }

        approvePlanButton.disabled = !planEditable()
        returnPlanButton.disabled = !planEditable()
        returnReason.disabled = !planEditable()
        // 只有"已退回"才有修订指令可执行；批准前没退回原因，点了也只会报错。
        revisePlanButton.disabled = !(planStatusValue === 'returned' && planDraft !== null)
        resumePlanButton.disabled = !(planStatusValue === 'halted' || planStatusValue === 'paused')
        if (planStatusValue === 'done') {
          approvePlanButton.disabled = true
          returnPlanButton.disabled = true
          revisePlanButton.disabled = true
          returnReason.disabled = true
        }
      }

      const approvePlanFromPanel = async () => {
        if (planDraft === null) return
        // P323：连点只发一次批准；运行时另有 planExecutionLock 兜底。
        if (planActionInFlight) return
        planActionInFlight = true
        setBar('busy', t('ai.state.executing'))
        setInputBusy(true)
        try {
          const result = await runtime.approvePlan(planDraft)
          if (result !== null && result !== undefined && result.ok === false && result.error !== undefined) {
            appendError(String(result.error))
          }
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          planActionInFlight = false
          // 批准后可能直接进入 DAG（running）：这时由运行时的 status 事件
          // 收尾，外层 finally 不能把 busy 误清。
          if (runtime.status !== 'running') setInputBusy(false)
          refreshContext()
        }
      }

      const returnPlanFromPanel = async () => {
        const reason = returnReason.value.trim()
        if (reason === '') {
          appendError(t('ai.plan.return-reason-required'))
          return
        }
        const result = await runtime.returnPlan(reason)
        if (result.ok !== true) appendError(result.error ?? t('ai.plan.return-failed'))
        returnReason.value = ''
        refreshContext()
      }

      const resumePlanFromPanel = async () => {
        if (planActionInFlight) return
        planActionInFlight = true
        setBar('busy', t('ai.state.executing'))
        setInputBusy(true)
        try {
          const result = await runtime.resumePlan()
          if (result.ok !== true) appendError(result.error ?? t('ai.plan.resume-failed'))
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          planActionInFlight = false
          if (runtime.status !== 'running') setInputBusy(false)
          refreshContext()
        }
      }

      /**
       * 按退回原因重生成计划。
       *
       * 退回的语义是"改哪一条"，重生成时必须把原因交给 planner；否则用户
       * 只能自己在输入框里重打一遍，等于退回白点了。
       */
      const revisePlanFromPanel = async () => {
        setBar('busy', t('ai.state.thinking'))
        try {
          const result = await runtime.revisePlan()
          if (result !== null && result !== undefined && result.ok === false && result.error !== undefined) {
            appendError(String(result.error))
          }
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          refreshContext()
        }
      }

      const exitPlanFromPanel = () => {
        runtime.dismissPlan()
        planDraft = null
        planStatusValue = null
        planReviewValue = null
        planIssuesValue = []
        renderPlan()
      }

      /* ── 恢复会话 ── */

      const renderRestored = (progress) => {
        chatLog.replaceChildren()
        resetStream()
        const messages = Array.isArray(progress.messages) ? progress.messages : []
        for (const message of messages) {
          const content = typeof message.content === 'string' ? message.content : ''
          const attachments =
            message.role === 'user' ? normalizeImageAttachments(message.attachments) : []
          // 图片-only 消息的 content 是空串，但有附件仍要恢复。
          if (content === '' && attachments.length === 0) continue
          // 恢复会话时用户消息仍是原文（纯文本），助手历史按 Markdown 重画。
          appendBubble(message.role === 'user' ? 'user' : 'assistant', content, {
            markdown: message.role !== 'user',
            ...(attachments.length === 0 ? {} : { attachments }),
          })
        }
        if (progress.plan !== undefined && progress.plan !== null) {
          planDraft = structuredClone(progress.plan)
          planStatusValue = progress.planStatus ?? null
          planReviewValue = null
          planIssuesValue = []
          reviewLog = []
          renderPlan()
        }
      }

      /* ── 运行时事件 → 界面 ── */

      /** 旧 turn 的撤销按钮随新轮次失效：禁用并标注过期，不静默消失。 */
      const retireUndoAction = () => {
        const action = activeUndoAction
        if (action === null) return
        activeUndoAction = null
        const button = action.button
        if (button === null || button === undefined || button.disabled) return
        button.disabled = true
        button.textContent = t('ai.undo.expired')
        button.title = t('ai.undo.expired-title')
      }

      /**
       * 画「撤销本轮」按钮，绑定 `turnId`。
       *
       * P323：按钮只对**产生它的那一轮**有效；运行时按 turnId 校验，过期返回
       * `stale-turn`。部分回滚失败时按 `remainingSteps` 更新按钮文案（还能再撤
       * 几步），不把失败说成成功。
       */
      const renderTurnUndoAction = (progress) => {
        if (progress?.canUndoTurn !== true) return
        if (!Number.isInteger(progress.undoSteps) || progress.undoSteps <= 0) return
        const turnId = typeof progress.turnId === 'string' ? progress.turnId : ''
        const actionRow = el('div', 'bio-ai-turn-actions')
        const label =
          progress.undoSteps > 1
            ? t('ai.undo.button-steps', { count: progress.undoSteps })
            : t('ai.undo.button')
        const undoBtn = el('button', 'bio-ai-btn is-ghost bio-ai-inline-btn', label)
        undoBtn.type = 'button'
        const action = { row: actionRow, button: undoBtn, turnId }
        activeUndoAction = action
        undoBtn.addEventListener('click', () => {
          if (undoBtn.disabled) return
          undoBtn.disabled = true
          void runtime.undoLastTurn(turnId).then((undoResult) => {
            if (disposed) return
            if (undoResult?.ok === true) {
              if (activeUndoAction === action) activeUndoAction = null
              actionRow.remove()
              appendNotice(t('ai.undo.done', { count: undoResult.undoneSteps }), 'is-done')
              refreshContext()
              return
            }
            if (undoResult?.code === 'stale-turn') {
              retireUndoAction()
              appendNotice(undoResult.message ?? t('ai.undo.stale-fallback'), 'is-warn')
              return
            }
            const remaining =
              typeof undoResult?.remainingSteps === 'number' ? undoResult.remainingSteps : null
            if (remaining === 0) {
              undoBtn.disabled = true
              undoBtn.textContent = t('ai.undo.reverted')
            } else if (remaining !== null && remaining > 0) {
              undoBtn.disabled = false
              undoBtn.textContent =
                remaining > 1
                  ? t('ai.undo.button-steps', { count: remaining })
                  : t('ai.undo.button')
            } else {
              undoBtn.disabled = false
            }
            appendNotice(undoResult?.message ?? t('ai.undo.failed-fallback'), 'is-warn')
          })
        })
        actionRow.append(undoBtn)
        appendChat(actionRow)
      }

      const handleRuntimeEvent = (progress) => {
        if (disposed || progress === null || typeof progress !== 'object') return
        switch (progress.type) {
          case 'status':
            setInputBusy(progress.status === 'running' || progress.status === 'stopped')
            break
          case 'turn_started':
            // 新轮次开始：上一轮的撤销按钮立即失效（turnId 已对不上）。
            retireUndoAction()
            if (progress.role === undefined || progress.role === 'planner') {
              const turnAttachments = normalizeImageAttachments(progress.attachments)
              const turnText = typeof progress.text === 'string' ? progress.text : ''
              if (turnText !== '' || turnAttachments.length > 0) {
                appendUser(turnText, turnAttachments)
              }
            }
            openDrawer()
            setInputBusy(true)
            resetStream()
            assistantTextSeen = false
            const turnLabel =
              progress.role === undefined
                ? t('ai.state.thinking')
                : `${ROLE_LABELS[progress.role] ?? progress.role}…`
            setBar('busy', t('ai.state.thinking'))
            showThinkingRow(turnLabel)
            break
          case 'role_started':
            removeThinkingRow()
            appendRoleLine(progress.role, progress.taskId)
            break
          case 'role_finished':
            break
          case 'step':
            setBar('busy', t('ai.state.thinking'))
            showThinkingRow(t('ai.state.thinking'))
            break
          case 'delta':
            // planner / reviewer 的输出是结构化 JSON（计划 / verdict），
            // 属于协议而非给用户读的话：计划与复核结论由面板呈现，
            // 不把原始 JSON 倒进对话区。
            if (progress.role === 'planner' || progress.role === 'reviewer') break
            appendDelta(progress.text, progress.role)
            break
          case 'steer':
            appendSteer(progress.text)
            break
          case 'tool_started':
            break
          case 'tool':
            // P273：不画逐个工具卡/工具事件，只保留“处理中”状态。
            // 模型内部仍然保留必要的 tool 消息（见 agent.js）。
            // M2 / M3 例外：Python 沙箱计算与批量建模需向工程师展示可复核源码与输出卡。
            resetStream()
            if (PYTHON_SANDBOX_TOOLS.has(progress.name) && progress.cancelled !== true) {
              appendPythonSandboxCard(progress)
            }
            setBar('busy', t('ai.state.processing'))
            refreshContext()
            break
          case 'write_undo_missing':
            // 写成功但文档 store 没多一条 undo：这是安全边界被绕过，必须显式报错。
            openDrawer()
            appendError(progress.message ?? t('ai.event.write-undo-missing'))
            break
          case 'turn_summary':
            // 轮末只显示 diff 计数；不贴工具 JSON、不贴坐标。
            if (typeof progress.text === 'string' && progress.text !== '') {
              removeThinkingRow()
              appendSummary(progress.text)
              summaryText = progress.text
              // 上一轮的按钮已经过期；有新轮次就禁用旧按钮、再画新的。
              retireUndoAction()
              renderTurnUndoAction(progress)
            }
            break
          case 'assistant':
            if (progress.role === 'planner' || progress.role === 'reviewer') {
              resetStream()
              break
            }
            finalizeAssistant(progress.text, progress.role)
            break
          case 'context_usage':
            // agent 每步 / 运行时轮末上报的**真实**字符数（system + 保存中的历史）：
            // 界面只显示，不自己估。计划角色 turn 有自己的历史，不能拿来冒充
            // "这段对话的上下文占用"，所以只采用队长（无 role）的数字。
            if (progress.role === undefined) renderContextUsage(progress)
            break
          case 'context_overflow_recovery':
            if (progress.role === undefined) {
              appendNotice(
                t('ai.event.context-overflow', {
                  before: progress.beforeChars,
                  after: progress.afterChars,
                }),
                'is-warn',
              )
            }
            break
          case 'turn_finished':
            removeThinkingRow()
            resolvePendingApproval(false, { notice: false, focus: false })
            setInputBusy(false)
            // 命令标签里的同一条摘要（P235 的契约：AI 改了什么、怎么撤销，
            // 在共享底栏里也能看到）。只写一句计数，不写工具流水。
            if (dockMode && (progress.writesApplied > 0 || (progress.changed ?? 0) > 0)) {
              dockContext.activity.appendCommandMessage({
                kind: 'info',
                text: t('ai.event.ai-done', {
                  summary: progress.summary ?? t('ai.event.not-modified'),
                }),
              })
            }
            if (progress.status === 'done' || progress.status === 'limit') {
              if (!assistantTextSeen && (summaryText === '' || summaryText === null)) {
                appendAssistant(t('ai.done.plain'), { marker: true })
              }
              setBar('done', t('ai.state.done'))
            }
            summaryText = null
            refreshContext()
            break
          case 'stopped':
            removeThinkingRow()
            resolvePendingApproval(false, { notice: false, focus: false })
            appendNotice(
              typeof progress.text === 'string' ? progress.text : t('ai.event.stopped'),
              'is-stopped',
            )
            setInputBusy(false)
            setBar('done', t('ai.event.stopped-bar'))
            if (progress.planStatus === 'halted') {
              appendNotice(t('ai.plan.stop-notice'), 'is-warn')
            }
            refreshContext()
            break
          case 'queue_changed':
            renderQueue(progress.items, progress.summary)
            break
          case 'plan_mode':
            renderModeHints()
            break
          case 'plan_proposed':
            planDraft = structuredClone(progress.plan)
            planStatusValue = 'proposed'
            planReviewValue = null
            planIssuesValue = []
            reviewLog = []
            renderPlan()
            renderModeHints()
            setBar('waiting', t('ai.plan.waiting-bar'))
            break
          case 'plan_review':
            planReviewValue = progress.review
            renderPlan()
            break
          case 'plan_invalid':
            planIssuesValue = Array.isArray(progress.issues) ? progress.issues : []
            renderPlan()
            appendError(progress.error ?? t('ai.plan.invalid'))
            break
          case 'plan_approved':
            planDraft = runtime.planCopy()
            planStatusValue = 'approved'
            appendNotice(t('ai.plan.approved-notice'), 'is-plan')
            renderPlan()
            break
          case 'plan_status':
            if (progress.status !== undefined) planStatusValue = progress.status
            if (planDraft === null && runtime.plan !== null) planDraft = runtime.planCopy()
            renderPlan()
            if (progress.status === 'halted' || progress.status === 'paused') {
              appendNotice(
                t('ai.plan.status-line', {
                  status: planStatusText(progress.status),
                  reason:
                    progress.reason === undefined
                      ? ''
                      : t('ai.plan.reason-suffix', { reason: progress.reason }),
                }),
                'is-warn',
              )
              setInputBusy(false)
              setBar('waiting', t('ai.plan.paused-bar'))
            }
            break
          case 'task_changed':
            if (progress.plan !== undefined && planDraft === null) planDraft = runtime.planCopy()
            renderPlan()
            break
          case 'review_verdict':
            if (progress.stage === 'plan') break
            reviewLog = [
              ...reviewLog,
              {
                round: progress.round ?? reviewLog.length + 1,
                verdict: progress.verdict ?? 'unknown',
                findings: Array.isArray(progress.findings) ? progress.findings : [],
              },
            ]
            appendReview(progress)
            renderPlan()
            break
          case 'repair_started':
            appendNotice(
              t('ai.plan.repair-notice', {
                round: progress.round,
                taskId: progress.taskId,
              }),
              'is-warn',
            )
            break
          case 'plan_paused':
            appendNotice(
              t('ai.plan.paused-notice', {
                reason: progress.reason ?? t('ai.runtime.plan.task-failed'),
              }),
              'is-warn',
            )
            setBar('failed', t('ai.plan.paused-bar'))
            break
          case 'plan_escalated':
            appendNotice(
              t('ai.plan.escalated-notice', { reason: progress.reason ?? '' }),
              'is-error',
            )
            setBar('failed', t('ai.plan.escalated-bar'))
            break
          case 'plan_done':
            appendNotice(progress.summary ?? t('ai.plan.done'), 'is-done')
            setBar('done', t('ai.state.done'))
            break
          case 'plan_returned':
            planStatusValue = 'returned'
            appendNotice(
              t('ai.plan.returned-notice', { reason: progress.reason ?? '' }),
              'is-warn',
            )
            renderPlan()
            break
          case 'plan_resumed':
            planStatusValue = 'approved'
            appendNotice(t('ai.plan.resumed-notice'), 'is-plan')
            renderPlan()
            break
          case 'plan_dismissed':
            planDraft = null
            planStatusValue = null
            planReviewValue = null
            renderPlan()
            break
          case 'restored':
            renderRestored(progress)
            break
          case 'conversation_cleared':
            // 运行时侧清空（不只是面板自己调）：占用显示归零。
            refreshContextMeter()
            break
          case 'interrupted':
            appendNotice(
              t('ai.event.interrupted'),
              'is-interrupted',
            )
            break
          case 'mailbox':
            appendMailbox(progress)
            break
          case 'session_error':
            // 会话落盘失败不打断对话；只在控制台留痕，界面不冒充"已保存"。
            if (typeof console !== 'undefined' && typeof console.debug === 'function') {
              console.debug('[bio-ai] 会话事件写入失败', progress.message)
            }
            break
          case 'control_noop':
            appendNotice(progress.message ?? t('ai.event.no-tasks'), 'is-warn')
            break
          case 'plan_error':
            appendError(progress.error ?? t('ai.plan.parse-failed'))
            break
          case 'error':
            resolvePendingApproval(false, { notice: false, focus: false })
            // P354：保留服务端/供应商原文，只在后面补一句可操作提示（超时/限流/鉴权）。
            appendError(describeChatError(progress.message ?? t('ai.event.error-fallback')))
            break
          case 'no-tools':
            appendError(t('ai.no-tools.agent'))
            break
          default:
            break
        }
      }

      /* ── 发送 / 停止 ── */

      /**
       * 发送前探测 AI 状态。
       *
       * 只在**明确读到** `configured:false` 时拦截发送；探测本身失败/超时按
       * "未知"处理（沿用最近一次快照，没有快照就放行）——状态接口坏了不该
       * 连带把 AI 也变成不可用。
       */
      const probeStatus = async () => {
        let timer = null
        try {
          const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve(STATUS_PROBE_TIMEOUT), STATUS_PROBE_TIMEOUT_MS)
            if (typeof timer?.unref === 'function') timer.unref()
          })
          const status = await Promise.race([readStatus(abort.signal), timeout])
          if (status === STATUS_PROBE_TIMEOUT || status === null || status === undefined) {
            return statusSnapshot
          }
          if (typeof status === 'object') {
            statusSnapshot = status
            modelSelector.setStatus(statusSnapshot)
            applySpeechStatus(statusSnapshot)
            applyImageStatus(statusSnapshot)
          }
          return statusSnapshot
        } catch {
          return statusSnapshot
        } finally {
          if (timer !== null) clearTimeout(timer)
        }
      }

      /** 未配置 / profile 没装配 AI：不发注定失败的请求，给出可操作的下一步。 */
      const showUnconfigured = (status) => {
        const reason =
          typeof status?.reason === 'string' && status.reason !== ''
            ? status.reason
            : t('ai.send.unconfigured')
        openDrawer()
        appendError(reason, {
          ...(openSettings === null
            ? {}
            : { action: { label: t('ai.send.open-settings'), run: () => openSettings('plugin.bio-plugin-ai') } }),
        })
        focusInput()
      }

      /* ───────────── 内核能力表（后端差异，注入动态上下文） ───────────── */

      /**
       * 一次 turn 最多读一次能力表；失败/缺宿主时静默——不让"读不到后端能力"
       * 变成 turn 失败。能力表来自 `GET /api/solid/status`（与 UI 同一份真值）。
       */
      let kernelStatusText = ''
      let kernelStatusLoaded = false
      let kernelStatusPending = null
      const readKernelStatus =
        typeof options.readKernelStatus === 'function' ? options.readKernelStatus : undefined
      const ensureKernelStatus = async () => {
        if (readKernelStatus === undefined || kernelStatusLoaded) return
        if (kernelStatusPending !== null) {
          await kernelStatusPending
          return
        }
        kernelStatusPending = (async () => {
          try {
            const payload = await readKernelStatus()
            let names = []
            try {
              const table = typeof getTools === 'function' ? getTools() : null
              if (table !== null && typeof table.list === 'function') {
                names = table.list().map((tool) => tool?.name).filter((name) => typeof name === 'string')
              }
            } catch {
              names = []
            }
            kernelStatusText = describeKernelStatus(payload, { toolNames: names })
            kernelStatusLoaded = true
          } catch {
            // 读不到就当作没有能力表；下一轮再试（不置 loaded）
          } finally {
            kernelStatusPending = null
          }
        })()
        await kernelStatusPending
      }

      const send = async () => {
        if (voiceState !== 'idle') return
        // 审批卡等待期间不允许发起新消息；用户只能拒绝/允许或停止当前 turn。
        if (pendingApproval !== null) return
        if (projectSwitching) {
          appendNotice(t('ai.project.switching'), 'is-warn')
          return
        }
        const text = input.value.trim()
        const hasPendingImages = pendingImages.length > 0
        if (text === '' && !hasPendingImages) return
        // 斜杠文本永远不发给模型：命令在本地执行，未知命令也只给提示。
        // `/clear` 会同时清掉待发送图片（见 clearConversation）。
        if (submitSlashCommand()) return
        openDrawer()

        // running：不阻塞输入，提交进队列（或识别控制命令直接停止）
        if (busy) {
          if (hasPendingImages) {
            appendNotice(t('ai.image.busy'), 'is-warn')
            return
          }
          await enqueueOrSend(text)
          return
        }
        if (hasPendingImages) {
          if (runtime.planMode === true) {
            appendNotice(t('ai.image.plan-mode'), 'is-warn')
            return
          }
          if (imagesStatus === null || imagesStatus.enabled !== true) {
            appendNotice(t('ai.image.unavailable'), 'is-warn')
            return
          }
          if (text !== '' && isControlCommand(text)) {
            appendNotice(t('ai.control.with-images'), 'is-warn')
            return
          }
        }

        setInputBusy(true)
        setBar('busy', t('ai.state.thinking'))
        const token = ++sendToken
        const projectToken = projectSwitchToken
        const sendAbort = new AbortController()
        const onPanelAbort = () => sendAbort.abort()
        abort.signal.addEventListener('abort', onPanelAbort, { once: true })
        activeSendAbort = sendAbort
        try {
          const status = await probeStatus()
          // 能力表只在需要时读一次；读不到不阻塞 turn。
          await ensureKernelStatus()
          // 探测期间用户点了「停止」：这次发送作废（不能再起 turn）
          if (token !== sendToken || !busy || sendAbort.signal.aborted) return
          if (status !== null && status.configured === false) {
            setInputBusy(false)
            showUnconfigured(status)
            return
          }

          // 图片在发送时才上传（MVP 只支持空闲普通对话）；全部成功后才清空
          // 输入与待发送托盘，任何一张失败都保留原输入，方便直接重试。
          const attachments = []
          if (pendingImages.length > 0) {
            setBar('busy', t('ai.image.uploading'))
            for (const item of [...pendingImages]) {
              if (token !== sendToken || !busy || sendAbort.signal.aborted) return
              const uploaded = await uploadImageImpl(item.file, { signal: sendAbort.signal })
              // 上传期间被停止/取消：立即丢弃迟到的结果或失败，不污染新发送（ADR-0083 P1-8）。
              if (token !== sendToken || !busy || sendAbort.signal.aborted) return
              if (uploaded === null || typeof uploaded !== 'object' || uploaded.ok !== true) {
                appendError(
                  t('ai.image.upload-failed', {
                    message:
                      uploaded !== null &&
                      typeof uploaded === 'object' &&
                      typeof uploaded.message === 'string'
                        ? uploaded.message
                        : t('ai.image.upload-failed-unknown'),
                  }),
                )
                setBar('failed', t('ai.state.failed'))
                return
              }
              attachments.push(uploaded.image)
            }
            // 上传期间用户切到计划模式或点了停止：图片仍留在待发送区。
            if (token !== sendToken || !busy || sendAbort.signal.aborted) return
            if (runtime.planMode === true) {
              appendNotice(t('ai.image.plan-mode'), 'is-warn')
              return
            }
          }

          // P291：规则包每 turn 刷新（服务端按 mtime+sha256 缓存）；失败保留旧快照。
          // 放在清空输入框与提交前刷新，并复查取消态避免停止后仍意外发轮次（ADR-0083 P1-8）。
          await rulesClient.refresh({ signal: sendAbort.signal })
          if (token !== sendToken || !busy || sendAbort.signal.aborted || projectSwitching) return

          // 会话在发送前才创建：打开面板或只看历史不会在项目里生成空的
          // 会话文件；/clear 之后下一次发送才会新建。
          if (sessionClient !== null && typeof sessionClient.ensure === 'function') {
            const ensured = await sessionClient.ensure(sendAbort.signal)
            if (
              token !== sendToken ||
              !busy ||
              sendAbort.signal.aborted ||
              projectSwitching
            ) {
              return
            }
            if (ensured !== null && ensured !== undefined) modelSelector.setSession(ensured)
          }

          const savedInputText = text
          if (text !== '') pushCommand(text)
          input.value = ''
          resetRecall()
          if (pendingImages.length > 0) clearPendingImages()
          assistantTextSeen = false
          summaryText = null
          resetStream()
          refreshContext()
          const submitted = await runtime.submit(
            savedInputText,
            'followup',
            attachments.length === 0 ? {} : { attachments },
          )
          if (
            submitted !== null &&
            typeof submitted === 'object' &&
            (submitted.status === 'busy' || submitted.status === 'unsupported')
          ) {
            if (input.value === '') input.value = savedInputText
            const reason =
              submitted.reason === 'plan-mode-images'
                ? t('ai.image.plan-mode')
                : submitted.reason === 'plan-approval'
                  ? t('ai.send.busy-plan-approval')
                  : submitted.reason === 'control-with-images'
                    ? t('ai.send.control-with-images')
                    : t('ai.image.busy')
            appendNotice(reason, 'is-warn')
            return
          }
        } catch (error) {
          if (projectToken !== projectSwitchToken) return
          if (
            sendAbort.signal.aborted ||
            token !== sendToken ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            return
          }
          appendError(messageOf(error))
        } finally {
          abort.signal.removeEventListener('abort', onPanelAbort)
          if (activeSendAbort === sendAbort) activeSendAbort = null
          // P323 & ADR-0083 P1-8：仅当前 token 仍是最新发送且运行时空闲时才释放 busy，
          // 防止前一次被取消的上传收尾把后续新发送的 busy 误翻成 false。
          if (
            projectToken === projectSwitchToken &&
            token === sendToken &&
            runtime.status !== 'running'
          ) {
            setInputBusy(false)
          }
          refreshContext()
        }
      }

      const stopRun = async () => {
        sendToken += 1
        try {
          activeSendAbort?.abort()
        } catch {
          // 已经 abort
        }
        activeSendAbort = null
        // busy 可能因上面的异步收尾短暂失准；以运行时状态兜底，保证 followup
        // 期间 `/stop` 仍然真的去 abort。
        if (!busy && runtime.status !== 'running') return
        try {
          await runtime.stop(t('ai.runtime.stop-reason.user'))
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          setInputBusy(false)
        }
      }

      /* ────────────────────── 斜杠命令（P265） ────────────────────── */

      /** 浮层在非 dock 宿主里用 fixed：ai 槽位 overflow:hidden 会裁掉普通子元素。 */
      const detachSlashPosition = () => {
        try {
          disposeSlashPosition()
        } catch {
          // 监听器已经被移除 / 环境没有 removeEventListener
        }
        disposeSlashPosition = () => {}
      }

      const positionSlashMenu = () => {
        if (dockMode) {
          slashMenu.className = 'bio-ai-slash-menu'
          return
        }
        const view = doc.defaultView
        if (view === null || view === undefined) return
        if (typeof input.getBoundingClientRect !== 'function') return
        const rect = input.getBoundingClientRect()
        if (rect === null || typeof rect !== 'object' || rect.width <= 0) return
        if (typeof slashMenu.style?.setProperty !== 'function') return
        slashMenu.className = 'bio-ai-slash-menu is-floating'
        slashMenu.style.setProperty('left', `${Math.round(rect.left)}px`)
        slashMenu.style.setProperty('width', `${Math.round(rect.width)}px`)
        slashMenu.style.setProperty('right', 'auto')
        slashMenu.style.setProperty('bottom', `${Math.max(8, Math.round(view.innerHeight - rect.top + 6))}px`)
      }

      const attachSlashPosition = () => {
        detachSlashPosition()
        const view = doc.defaultView
        const target = view !== null && view !== undefined && typeof view.addEventListener === 'function'
          ? view
          : doc
        if (typeof target?.addEventListener !== 'function') return
        const handler = () => positionSlashMenu()
        target.addEventListener('resize', handler)
        target.addEventListener('scroll', handler, true)
        disposeSlashPosition = () => {
          target.removeEventListener('resize', handler)
          target.removeEventListener('scroll', handler, true)
        }
      }

      const closeSlashMenu = () => {
        if (!slashOpen) return
        slashOpen = false
        setHidden(slashMenu, true)
        input.setAttribute('aria-expanded', 'false')
        input.setAttribute('aria-activedescendant', '')
        detachSlashPosition()
      }

      /** 下拉里每一行的描述：把当前模式拼进去，打开即看到状态。 */
      const slashDescriptionOf = (command) => {
        const description = t(command.descriptionKey)
        if (command.name === '/plan') {
          return (
            description +
            t('ai.slash.current', {
              value: runtime.planMode === true ? t('ai.hint.plan-on') : t('ai.hint.plan-off'),
            })
          )
        }
        if (command.name === '/steer') {
          return (
            description +
            t('ai.slash.current', {
              value:
                composeMode === 'steer'
                  ? t('ai.hint.queue-steer')
                  : t('ai.hint.queue-followup'),
            })
          )
        }
        if (command.name === '/stop') {
          return busy ? description : t('ai.slash.stop-idle')
        }
        if (command.name === '/compact') {
          // 打开下拉时就告诉用户"现在压不压得动"：占用不可用时只说命令用途。
          try {
            const usage = runtime.contextUsage()
            return usage.available === true
              ? description + t('ai.slash.current', { value: formatContextUsage(usage) })
              : description
          } catch {
            return description
          }
        }
        return description
      }

      function renderSlashMenu() {
        if (slashMatches.length === 0) {
          closeSlashMenu()
          return
        }
        if (slashActive >= slashMatches.length) slashActive = 0
        slashMenu.replaceChildren()
        for (const [index, command] of slashMatches.entries()) {
          const option = el(
            'div',
            index === slashActive ? 'bio-ai-slash-option is-active' : 'bio-ai-slash-option',
          )
          option.id = `${slashMenu.id}-option-${index}`
          option.dataset['command'] = command.name
          option.setAttribute('role', 'option')
          option.setAttribute('aria-selected', index === slashActive ? 'true' : 'false')
          option.append(
            el('span', 'bio-ai-slash-name', command.name),
            el('span', 'bio-ai-slash-desc', slashDescriptionOf(command)),
          )
          // mousedown 阻止默认行为，避免点击选项前 input 先失焦导致 click 丢失。
          option.addEventListener('mousedown', (event) => event.preventDefault?.())
          option.addEventListener('click', () => void executeSlashCommand(command.name))
          slashMenu.append(option)
        }
        const active = slashMatches[slashActive]
        input.setAttribute(
          'aria-activedescendant',
          active === undefined ? '' : `${slashMenu.id}-option-${slashActive}`,
        )
      }

      const slashQuery = () => {
        if (!input.value.startsWith('/')) return null
        const rest = input.value.slice(1)
        // 命令没有参数：出现空格后不再过滤，Enter 仍按第一个 token 精确匹配。
        if (rest.includes(' ')) return null
        return rest.toLowerCase()
      }

      const updateSlashMenu = () => {
        const query = slashQuery()
        if (query === null) {
          closeSlashMenu()
          return
        }
        const matches = SLASH_COMMANDS.filter((command) =>
          command.name.slice(1).toLowerCase().startsWith(query),
        )
        if (matches.length === 0) {
          closeSlashMenu()
          return
        }
        slashMatches = matches
        if (slashActive >= slashMatches.length) slashActive = 0
        if (!slashOpen) {
          slashOpen = true
          setHidden(slashMenu, false)
          input.setAttribute('aria-expanded', 'true')
          attachSlashPosition()
        }
        renderSlashMenu()
        positionSlashMenu()
      }

      const moveSlashActive = (step) => {
        if (slashMatches.length === 0) return
        slashActive = (slashActive + step + slashMatches.length) % slashMatches.length
        renderSlashMenu()
      }

      /**
       * 复位对话区的本地展示状态：消息、流式气泡、待发送图片、计划草稿、
       * 队列与折叠条。不读写服务端会话，供 `/clear` 与切换工作区复用。
       */
      const resetConversationView = () => {
        chatLog.replaceChildren()
        history = []
        resetStream()
        clearPendingImages()
        closeImagePreview()
        planDraft = null
        planStatusValue = null
        planReviewValue = null
        planIssuesValue = []
        reviewLog = []
        renderPlan()
        renderQueue([], null)
        clearBar()
        assistantTextSeen = false
        summaryText = null
        unread = false
        refreshContextMeter()
        notifyBadge()
      }

      /**
       * 清空当前会话：对话、队列、提案/计划草稿与本地会话 id 一起复位。
       *
       * 运行中拒绝清空（先 `/stop`）：把在途 turn 的后续 delta 写进刚清空的
       * 列表里，会得到"清空后又冒出一半回复"的怪状态。
       */
      const clearConversation = () => {
        if (busy || runtime.compacting === true) {
          appendNotice(
            runtime.compacting === true
              ? t('ai.clear.compacting')
              : t('ai.clear.running'),
            'is-warn',
          )
          return
        }
        runtime.clearConversation()
        resetConversationView()
        if (typeof sessionClient?.reset === 'function') sessionClient.reset()
        modelSelector.setSession(null)
        input.value = ''
        resetRecall()
        closeSlashMenu()
      }

      /** 快照里有没有值得恢复/展示的内容（空会话不触发一次“已恢复”）。 */
      const sessionSnapshotHasContent = (snapshot) =>
        snapshot !== null &&
        typeof snapshot === 'object' &&
        ((Array.isArray(snapshot.messages) && snapshot.messages.length > 0) ||
          snapshot.plan !== null ||
          snapshot.interrupted === true)

      /**
       * 从当前项目的指针恢复会话。生产客户端有 `restoreCurrent`；测试注入的
       * 旧会话替身只有 `ensure`，退回它保持兼容。
       */
      const restoreProjectSession = async (signal) => {
        if (typeof sessionClient?.restoreCurrent === 'function') {
          return sessionClient.restoreCurrent(signal)
        }
        if (typeof sessionClient?.ensure === 'function') return sessionClient.ensure(signal)
        return null
      }

      /**
       * 切换工作区：停旧 turn → 清运行态/界面 → 切换会话作用域 → 从新项目的
       * 当前指针恢复。
       *
       * 旧项目的会话保留在磁盘上，切回去仍能恢复；这里只清本地运行态。
       * 切换期间由 `projectSwitching` 禁止发送与新工具调用，旧 turn 的工具
       * 守卫也会按工作区 id 拒绝执行。
       */
      async function switchProjectSession(nextProjectId) {
        if (disposed) return
        const normalized =
          typeof nextProjectId === 'string' && nextProjectId !== '' ? nextProjectId : null
        const currentProject =
          sessionClient !== null &&
          typeof sessionClient === 'object' &&
          'projectId' in sessionClient
            ? typeof sessionClient.projectId === 'string'
              ? sessionClient.projectId
              : null
            : projectIdNow()
        if (normalized === currentProject) {
          refreshContext()
          return
        }
        if (sessionClient === null || typeof sessionClient.setProject !== 'function') {
          refreshContext()
          return
        }

        const token = ++projectSwitchToken
        projectSwitching = true
        // 让仍在状态探测/上传/规则刷新中的发送作废（宿主 open 之后的回调里
        // 才轮到我们，这一步不能只依赖文档切换先发生）。
        sendToken += 1
        try {
          activeSendAbort?.abort()
        } catch {
          // 已经 abort
        }
        activeSendAbort = null
        try {
          // 旧 turn 可能在压缩等待中被拉起：反复收尾直到 clearConversation
          // 能安全复位（最多几次，防止异常时死循环）。
          let cleared = false
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (runtime.status === 'running') {
              try {
                await runtime.stop(t('ai.runtime.stop-reason.switch-workspace'))
              } catch {
                // 停止失败也继续等它收尾；工具守卫会阻止旧工作区的调用
              }
            }
            if (typeof runtime.waitForIdle === 'function') await runtime.waitForIdle()
            if (disposed || token !== projectSwitchToken) return
            // 不把空消息同步回旧会话：切回旧项目时要保留原来的对话。
            cleared = runtime.clearConversation({ sync: false }) !== false
            if (cleared) break
          }
          if (!cleared) {
            appendNotice(t('ai.project.switch-busy'), 'is-warn')
            return
          }

          sessionClient.setProject(normalized)
          resetConversationView()
          modelSelector.setSession(null)
          setInputBusy(false)
          input.value = ''
          resetRecall()
          closeSlashMenu()

          const snapshot = await restoreProjectSession(abort.signal)
          if (disposed || token !== projectSwitchToken) return
          modelSelector.setSession(snapshot)
          if (sessionSnapshotHasContent(snapshot)) runtime.restore(snapshot)
          refreshContext()
        } catch (error) {
          if (!disposed && token === projectSwitchToken) appendError(messageOf(error))
        } finally {
          if (token === projectSwitchToken) projectSwitching = false
        }
      }

      /** 执行一个斜杠命令；输入框已清空，命令本身不会进入对话/模型上下文。 */
      async function executeSlashCommand(name) {
        closeSlashMenu()
        input.value = ''
        resetRecall()
        if (!SLASH_COMMANDS.some((command) => command.name === name)) {
          appendNotice(t('ai.notice.unknown-command', { name }), 'is-warn')
          return
        }
        if (name === '/plan') {
          const next = runtime.planMode !== true
          runtime.setPlanMode(next)
          renderModeHints()
          appendNotice(
            next
              ? t('ai.notice.plan-on')
              : t('ai.notice.plan-off'),
            'is-plan',
          )
          return
        }
        if (name === '/steer') {
          composeMode = composeMode === 'steer' ? 'followup' : 'steer'
          renderModeHints()
          appendNotice(
            composeMode === 'steer'
              ? t('ai.notice.steer-on')
              : t('ai.notice.steer-off'),
            'is-plan',
          )
          return
        }
        if (name === '/stop') {
          if (!busy && runtime.status !== 'running') {
            appendNotice(t('ai.notice.no-running'), 'is-warn')
            return
          }
          await stopRun()
          return
        }
        if (name === '/clear') {
          clearConversation()
          return
        }
        if (name === '/compact') {
          /*
           * P311 / DSH：用户主动压缩上下文。
           *
           * 优先通过当前模型通道为被折叠轮次生成语义摘要（保留对象 id、参数与错误），
           * 模型未配置/离线/超时或测试假通道失败时自动退回本地确定性摘要，保证压缩本身成功。
           */
          const summarize =
            statusSnapshot?.configured === false
              ? undefined
              : async ({ droppedMessages, droppedTurns, deterministicSummary }) => {
                  if (disposed || abort.signal.aborted) return ''
                  const snippets = (Array.isArray(droppedMessages) ? droppedMessages : [])
                    .map((message) => {
                      const role = typeof message?.role === 'string' ? message.role : 'unknown'
                      const content =
                        typeof message?.content === 'string' ? message.content.trim() : ''
                      const imgNames = Array.isArray(message?.attachments)
                        ? message.attachments
                            .map((att) => (typeof att?.name === 'string' ? att.name : att?.id))
                            .filter((n) => typeof n === 'string' && n !== '')
                        : []
                      const imgNote = imgNames.length > 0 ? `[图片: ${imgNames.join(', ')}]` : ''
                      const merged = [content, imgNote].filter((s) => s !== '').join(' ')
                      if (merged === '') return ''
                      return `[${role}] ${merged.slice(0, 400)}`
                    })
                    .filter((line) => line !== '')
                    .join('\n')
                    .slice(0, 4000)
                  if (snippets === '') return ''
                  const reply = await streamChatImpl(
                    {
                      messages: [
                        {
                          role: 'system',
                          content:
                            '你是工程对话上下文压缩助手。请将旧对话提炼为简洁要点，务必保留所有对象 id、构件编号、数值参数、坐标、图层名与错误原因。只输出纯文本摘要。',
                        },
                        {
                          role: 'user',
                          content:
                            `请把以下 ${droppedTurns} 轮旧对话压缩为 1-3 句中文摘要（不超过 500 字；可参考基础摘要：${deterministicSummary}）：\n\n${snippets}`,
                        },
                      ],
                    },
                    { signal: abort.signal },
                  )
                  const content = reply?.message?.content ?? reply?.text
                  return typeof content === 'string' ? content.trim() : ''
                }
          const result = await runtime.compactAsync(summarize === undefined ? {} : { summarize })
          if (result.status === 'busy') {
            appendNotice(
              result.reason === 'compacting'
                ? t('ai.compact.busy-compacting')
                : t('ai.compact.busy-running'),
              'is-warn',
            )
            return
          }
          if (result.status === 'empty') {
            appendNotice(t('ai.compact.empty'), 'is-warn')
            return
          }
          if (result.status === 'failed') {
            appendNotice(
              t('ai.compact.failed', { message: result.message ?? t('ai.model.unknown') }),
              'is-error',
            )
            return
          }
          if (result.status === 'noop') {
            appendNotice(
              t('ai.compact.noop', {
                chars: result.beforeChars,
                tokens: result.beforeTokens,
                budget: result.budgetChars,
                kept: result.keptTurns,
              }),
              'is-plan',
            )
            return
          }
          const toolNote =
            result.toolResultsTruncated > 0
              ? t('ai.compact.tool-note', { count: result.toolResultsTruncated })
              : ''
          const semanticNote =
            result.semanticSummary === true ? t('ai.compact.semantic-note') : ''
          appendNotice(
            t('ai.compact.success', {
              before: result.beforeChars,
              after: result.afterChars,
              beforeTokens: result.beforeTokens,
              afterTokens: result.afterTokens,
              kept: result.keptTurns,
              dropped: result.droppedTurns,
              beforeMessages: result.beforeMessages,
              afterMessages: result.afterMessages,
              toolNote,
              semanticNote,
            }),
            'is-done',
          )
          refreshContextMeter()
          return
        }
        if (name === '/help') {
          appendNotice(
            t('ai.help.commands', {
              commands: SLASH_COMMANDS.map(
                (command) => `${command.name} ${t(command.labelKey)}`,
              ).join(' · '),
            }) + t('ai.help.usage'),
            'is-plan',
          )
        }
      }

      /**
       * 把 `/...` 交给命令，返回 true 表示"已消费，不要发给模型"。
       *
       * 下拉打开时 Enter 执行当前高亮项；下拉关闭时按第一个 token 精确匹配
       * （为了 `Esc` 关掉下拉后仍能用 `/plan` 直接执行）。未知命令给出提示并
       * 吞掉输入，绝不把斜杠文本当消息发出去。
       */
      const submitSlashCommand = () => {
        if (slashOpen && slashMatches.length > 0) {
          const command = slashMatches[slashActive]
          if (command !== undefined) {
            void executeSlashCommand(command.name)
            return true
          }
        }
        const text = input.value.trim()
        if (!text.startsWith('/')) return false
        const name = text.split(/\s+/)[0] ?? ''
        const command = SLASH_COMMANDS.find(
          (candidate) => candidate.name === name.toLowerCase(),
        )
        if (command !== undefined) {
          void executeSlashCommand(command.name)
          return true
        }
        closeSlashMenu()
        input.value = ''
        resetRecall()
        appendNotice(t('ai.notice.unknown-command', { name }), 'is-warn')
        return true
      }

      /* ────────────────────── 键盘与焦点 ────────────────────── */

      const focusInput = () => {
        input.focus?.()
      }

      const onDocKeyDown = (event) => {
        if (disposed) return
        // 输入框里的 Esc 已经关掉下拉；同一次按键不要再冒泡成"收起抽屉"。
        if (slashEscGuard) {
          slashEscGuard = false
          return
        }
        // 权限菜单打开时 Esc 只关菜单，不能顺带停掉正在运行的 turn。
        if (event?.key === 'Escape' && permissionMenu?.isOpen === true) {
          event.preventDefault?.()
          event.stopPropagation?.()
          permissionMenu.close()
          permissionButton?.setAttribute('aria-expanded', 'false')
          return
        }
        if (event?.key === 'Escape' && !isHidden(imagePreview)) {
          event.preventDefault?.()
          event.stopPropagation?.()
          closeImagePreview()
          return
        }
        const key = event?.key
        const target = event?.target
        const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : ''
        const inField =
          tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
        const modifier = event?.ctrlKey === true || event?.metaKey === true || event?.altKey === true

        // `/` → 聚焦输入（焦点已经在输入框里时让 `/` 正常输入）。
        // dock 模式下只在 AI 标签激活时抢：命令标签的 Ctrl+L / 普通字符
        // 属于命令栏，AI 不能从另一个标签把焦点夺走。
        if (
          key === '/' &&
          !modifier &&
          !inField &&
          pendingApproval === null &&
          (!dockMode || dockContext.isActive())
        ) {
          event.preventDefault?.()
          focusInput()
          return
        }

        // Esc：下拉打开时只关下拉；否则**取消当前操作**（停止运行中的 turn），
        // 不收起底部栏（2026-12-05 用户裁决：Esc 用于取消操作/关闭对话框，
        // 不用来关闭底栏，避免误按丢失上下文）。
        if (key === 'Escape') {
          if (voiceState !== 'idle') {
            event.preventDefault?.()
            cancelVoice()
            return
          }
          if (slashOpen) {
            event.preventDefault?.()
            closeSlashMenu()
            return
          }
          if (busy || runtime.status === 'running') {
            event.preventDefault?.()
            void stopRun()
            return
          }
          if (target === input) input.blur?.()
          return
        }

        // Ctrl+L：展开抽屉并聚焦。dock 模式下 Ctrl+L 是命令栏的"清屏"，
        // 只有 AI 标签激活时才走 AI 的"展开/聚焦"。
        if (event?.ctrlKey === true && (key === 'l' || key === 'L')) {
          if (dockMode && !dockContext.isActive()) return
          event.preventDefault?.()
          openDrawer()
          focusInput()
          return
        }
      }

      const onInputKeyDown = (event) => {
        if (event?.isComposing === true) return
        const key = event?.key
        if (voiceState !== 'idle') {
          if (key === 'Enter') {
            event.preventDefault?.()
            if (voiceState === 'recording') void finishVoice()
            return
          }
          if (key === 'Escape') {
            event.preventDefault?.()
            event.stopPropagation?.()
            cancelVoice()
            return
          }
        }
        // 下拉打开时，↑↓ 只移动高亮，不再走历史召回。
        if (slashOpen && (key === 'ArrowUp' || key === 'ArrowDown')) {
          event.preventDefault?.()
          event.stopPropagation?.()
          moveSlashActive(key === 'ArrowDown' ? 1 : -1)
          return
        }
        // Esc 只关下拉：标记守卫，防止同一次按键继续冒泡去收起抽屉/取消提案。
        if (slashOpen && key === 'Escape') {
          event.preventDefault?.()
          event.stopPropagation?.()
          slashEscGuard = true
          const timer = setTimeout(() => {
            slashEscGuard = false
          }, 0)
          if (typeof timer?.unref === 'function') timer.unref()
          closeSlashMenu()
          return
        }
        if (key === 'Enter') {
          // 斜杠输入不触发表单提交；普通文本交给隐式 submit（Enter 发送）。
          if (submitSlashCommand()) event.preventDefault?.()
          return
        }
        if (key === 'ArrowUp' || key === 'ArrowDown') {
          // 只在"空输入框"或"当前内容还是召回出来的那条"时走历史：
          // 用户改过字之后，↑/↓ 属于正常的文本导航，不该被抢。
          const onRecalled =
            recallIndex >= 0 && input.value === commands[recallIndex]
          if (input.value !== '' && !onRecalled) return
          event.preventDefault?.()
          recall(key === 'ArrowUp' ? -1 : 1)
        }
      }

      /** 输入变化：更新历史召回状态与斜杠下拉（首字符 `/` 立即打开）。 */
      const onInputChanged = () => {
        resetRecall()
        if (input.value.startsWith('/')) updateSlashMenu()
        else closeSlashMenu()
      }

      doc.addEventListener('keydown', onDocKeyDown)
      input.addEventListener('keydown', onInputKeyDown)
      input.addEventListener('input', onInputChanged)

      form.addEventListener('submit', (event) => {
        event.preventDefault?.()
        if (submitSlashCommand()) return
        void send()
      })

      planGoal.addEventListener('input', () => {
        if (planDraft !== null) planDraft.goal = planGoal.value
      })
      approvePlanButton.addEventListener('click', () => void approvePlanFromPanel())
      returnPlanButton.addEventListener('click', () => void returnPlanFromPanel())
      resumePlanButton.addEventListener('click', () => void resumePlanFromPanel())
      revisePlanButton.addEventListener('click', () => void revisePlanFromPanel())
      exitPlanButton.addEventListener('click', () => exitPlanFromPanel())

      // P311：head 里的「清空 / 收起」按钮已移除；清空走 `/clear`，收起走 Esc
      // 或外壳的 dock 收起按钮（`closeDrawer` 仍被键盘路径使用）。

      /* ────────────────────── 订阅 / 首屏 ────────────────────── */

      let disposeSource = () => {}
      const subscribeSource = () => {
        disposeSource()
        disposeSource = () => {}
        const source = safeResolveSource()
        if (source === null || source === undefined || typeof source.on !== 'function') return
        const offs = []
        for (const event of [
          'struct/document-changed',
          'struct/result-changed',
          // P104：服务端锁变化（AI 工具 / HTTP 脚本 / 另一窗口）也刷新上下文。
          'struct/lock-changed',
        ]) {
          try {
            const off = source.on(event, refreshContext)
            if (typeof off === 'function') offs.push(off)
          } catch {
            // 源不支持事件订阅时退化为"只在挂载与每轮结束后刷新"
          }
        }
        disposeSource = () => {
          for (const off of offs) {
            try {
              off()
            } catch {
              // 取消订阅失败不该影响面板卸载
            }
          }
        }
      }

      let disposeWorkspace = () => {}
      if (subscribeWorkspace !== null) {
        try {
          const off = subscribeWorkspace((workspace) => {
            refreshContext()
            if (disposed) return
            const workspaceId =
              workspace !== null &&
              typeof workspace === 'object' &&
              typeof workspace.id === 'string' &&
              workspace.id !== ''
                ? workspace.id
                : projectIdNow()
            const currentActiveId = projectIdNow()
            // 宿主 open 是串行的：后一次选择可能已经改掉 activeWorkspace，但
            // 前一次 open 的处理器现在才被调用。旧通知只刷新上下文，不把会话
            // 切回已经离开的工作区；等最新那次通知再切。
            if (workspaceId !== null && currentActiveId !== null && workspaceId !== currentActiveId) {
              return
            }
            const nextProjectId = workspaceId ?? currentActiveId
            void switchProjectSession(nextProjectId)
          })
          if (typeof off === 'function') disposeWorkspace = off
        } catch {
          // 宿主没实现工作区订阅时上下文只在挂载/轮询点刷新
        }
      }

      /** 没有数据源时退一步读 `/api/struct/state`，只为了动态上下文里的派生/结果哈希。 */
      const loadFallbackSnapshot = async () => {
        if (safeResolveSource() !== undefined || fetchImpl === undefined) return
        try {
          const response = await fetchImpl('/api/struct/state', {
            headers: { accept: 'application/json' },
            signal: abort.signal,
          })
          if (response?.ok !== true) return
          const payload = await response.json()
          if (disposed || payload === null || typeof payload !== 'object') return
          fallbackSnapshot = payload
          refreshContext()
        } catch {
          // 读不到快照就不注入上下文数值——不编造工作区/派生
        }
      }

      /**
       * 把设置页的 `contextWindow` 同步到运行时：输入框下方的占用上限与
       * 设置页的「最大上下文」保持同一口径。状态接口没有该字段（旧服务端）
       * 时按 0 处理，退回 P273 默认的 24k 字符预算。
       */
      const syncContextWindow = (status) => {
        // 会话选择了一个上下文窗口不同的模型时，以目录里的模型元数据为准；
        // 目录未知（加载中 / 旧服务端）才退回设置页的全局 contextWindow。
        const fallback =
          status !== null && typeof status === 'object' && Number.isInteger(status.contextWindow)
            ? status.contextWindow
            : 0
        const tokens = modelContextWindow > 0 ? modelContextWindow : fallback
        runtime.setContextWindow(tokens)
        refreshContextMeter()
      }

      /**
       * 把 `/api/ai/status` 结果画到输入框下方脚注行的模型标签。
       *
       * 同时缓存成 `statusSnapshot`：发送前的 `probeStatus` 在探测失败/超时时
       * 沿用它，不会因为一次状态接口失败就把"未配置"误判掉。
       */
      const renderStatus = (status) => {
        applySpeechStatus(status ?? null)
        applyImageStatus(status ?? null)
        if (typeof status === 'object') {
          statusSnapshot = status
        }
        modelSelector.setStatus(
          status !== null && status !== undefined ? status : null,
          status !== null && status !== undefined
            ? undefined
            : t('ai.status.proxy-unavailable'),
        )
      }

      const loadStatus = async () => {
        try {
          const status = await readStatus(abort.signal)
          if (disposed) return
          renderStatus(status)
        } catch {
          if (!disposed) modelSelector.setStatus(null, t('ai.status.read-failed'))
        }
      }

      /**
       * 设置保存后**不刷新页面**重读状态。
       *
       * 设置页保存成功会派发 `bio:settings-changed`；AI 面板只关心
       * "服务端现在读到的 provider/model/key 是什么"，因此重新问
       * `/api/ai/status`——不缓存设置页的 detail（它可能没带 secrets）。
       */
      const onSettingsChanged = () => {
        if (disposed) return
        void loadStatus().then(() => {
          if (!disposed) modelSelector.refreshCatalog()
        })
      }
      if (eventTarget !== null && typeof eventTarget.addEventListener === 'function') {
        eventTarget.addEventListener('bio:settings-changed', onSettingsChanged)
      }

      /**
       * 订阅工具表变化：服务端清单是异步到的，客户端插件也可能晚于面板注册。
       * 不订阅的话工具清单会停在首屏那一刻，用户会以为"结构工具根本不存在"。
       */
      let disposeTools = () => {}
      const subscribeTools = () => {
        const toolsNow = safeRead(getTools, null)
        if (toolsNow === null || typeof toolsNow.subscribe !== 'function') return
        try {
          const off = toolsNow.subscribe(refreshContext)
          if (typeof off === 'function') disposeTools = off
        } catch {
          // 工具表不支持订阅时退化为挂载/每轮结束后刷新
        }
      }

      subscribeSource()
      subscribeTools()

      /**
       * dock 模式订阅：标签是否被激活。
       *
       * P273 起写操作自动落地，不再有“提案 vs 命令”的冲突闸门；这里只保留
       * 未读点与一次性完成提示的清除。命令历史仍然通过 `activity` 追加。
       */
      let disposeActivity = () => {}
      if (dockMode) {
        disposeActive = dockContext.subscribeActive((active) => {
          if (active !== true) return
          // 切回 AI 标签 = 用户看到了：清掉未读点与一次性的完成提示。
          if (barKind === 'done') clearBar()
          if (unread) {
            unread = false
            notifyBadge()
          }
          scrollChat()
          notifyBadge()
        })
      }

      // 挂载后把焦点/徽标入口交给外壳（dock 标签描述符在挂载前就拿不到它们）。
      dockControls.focus = () => {
        try {
          focusInput()
        } catch {
          // 输入框尚未创建/已卸载
        }
      }
      dockControls.badge = () => dockBadgeNow()
      if (dockMode) notifyBadge()

      refreshContext()
      renderModeHints()
      refreshVoiceUi()
      // P311：首屏先给出上下文占用（system 提示 + 空历史）；恢复会话后
      // runtime 会再 emit context_usage 覆盖成真实值。
      refreshContextMeter()
      void loadFallbackSnapshot()
      void loadStatus()

      /**
       * 首屏只从项目里的当前指针恢复，不自动创建空会话。
       *
       * 新会话（没有消息/计划/中断标记）不重画对话区——首屏不需要一次
       * "已恢复"提示。恢复失败（断网）时保持本地工作；发送前 ensure 会
       * 在仍没有会话时再按需创建。
       */
      const initSessionToken = projectSwitchToken
      const initSession = async () => {
        const snapshot = await restoreProjectSession(abort.signal)
        if (disposed || initSessionToken !== projectSwitchToken) return
        modelSelector.setSession(snapshot)
        if (sessionSnapshotHasContent(snapshot)) runtime.restore(snapshot)
      }
      void initSession()

      /**
       * 语言切换只重画**输入条**的文案：占位与 aria-label。
       *
       * 不重新读宿主状态、不重挂面板——切语言不该触发一次工作区/选中
       * 读取。抽屉里的长文案留给 AI 插件自己的 i18n 轮次（见 messages.js
       * 文件头）。
       */
      const unsubscribeLocale = subscribeLocale(() => {
        if (disposed) return
        input.placeholder = t('ai.input-placeholder')
        input.setAttribute('aria-label', t('ai.input-aria'))
        refreshPermissionUi()
        refreshVoiceUi()
        refreshImageUi()
        renderPendingImages()
        modelSelector.refreshLocale()
      })

      return () => {
        disposed = true
        cancelVoice()
        clearPendingImages()
        closeImagePreview()
        unsubscribeLocale()
        // 只中止本地的在途请求，**不调用服务端 stop**：刷新/关页面时服务端会因
        // 连接关闭 abort，而 turn 保持"未结束"——刷新后才能正确标注"上次被中断"。
        try {
          runtime.dispose()
        } catch {
          // 运行时可能还没初始化完
        }
        // 卸载时静默结束待审批：正在等待用户决定的 L2 调用不能留下悬空 Promise。
        if (pendingApproval !== null) {
          const current = pendingApproval
          pendingApproval = null
          current.card.remove()
          current.resolve(false)
        }
        presentApproval = null
        if (permissionUnsubscribe !== null) {
          try {
            permissionUnsubscribe()
          } catch {
            // 权限订阅注销失败不阻断面板卸载
          }
          permissionUnsubscribe = null
        }
        if (permissionMenu !== null) {
          try {
            permissionMenu.destroy()
          } catch {
            // 宿主的共享菜单可能已经随外壳销毁
          }
          permissionMenu = null
        }
        modelSelector.destroy()
        rulesClient.dispose()
        try {
          abort.abort()
        } catch {
          // 没有 AbortController 的环境：卸载后 async 回调会因 disposed 自行忽略
        }
        if (eventTarget !== null && typeof eventTarget.removeEventListener === 'function') {
          eventTarget.removeEventListener('bio:settings-changed', onSettingsChanged)
        }
        disposeSource()
        disposeActivity()
        disposeActive()
        dockControls.focus = null
        dockControls.badge = null
        try {
          disposeTools()
        } catch {
          // 取消工具表订阅失败不该阻断面板卸载
        }
        try {
          disposeWorkspace()
        } catch {
          // 宿主卸载函数抛错不该阻断面板自己的清理
        }
        detachSlashPosition()
        doc.removeEventListener('keydown', onDocKeyDown)
        input.removeEventListener('keydown', onInputKeyDown)
        input.removeEventListener('input', onInputChanged)
        // 注入器按引用计数管理：即使本次没有真正插入（已有同 id 样式），
        // 也会接管一个引用；卸载时减计数，不会误删别的面板仍在用的样式。
        disposeStyles()
        root.remove()
      }
    },
  }

  // dock 模式（P235）：同一份面板实现换一个外壳契约——外壳只拿 mount/focus/
  // badge，不再把它塞进 38px 的 `ai` 槽位。旧宿主（没有 registerDockTab）
  // 继续得到原来的 PanelDescriptor，行为与 P224 前一致。
  if (options.dock === true) {
    return {
      id: 'bio-plugin-ai.assistant',
      key: 'ai',
      title: 'AI',
      icon: '✦',
      // 所有 profile 的底部 dock 第一个标签都应是 AI 助手（命令标签 order 10）。
      order: 5,
      focusOnTyping: false,
      mount(container, dockContext) {
        return panelDescriptor.mount(container, dockContext)
      },
      focus() {
        dockControls.focus?.()
      },
      badge() {
        return dockControls.badge?.() ?? { kind: 'idle' }
      },
    }
  }

  return panelDescriptor
}

/** 生产面板：由 `index.js` 注册到外壳的 `ai` 槽位。 */
export const aiChatPanel = createAssistantPanel()
