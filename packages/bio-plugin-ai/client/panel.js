/**
 * AI 助手面板：右边第 5 个标签已经不要了，改成**底部常驻命令条 + 提案卡 + 会话抽屉**。
 *
 * 三段（都在自己的容器里）：
 *
 * 1. **输入条**（38px，外壳给高度）：**只有输入框**；`/` 打开命令下拉（P265）；
 * 2. **提案卡**（浮在输入条上方，仅在有提案时显示）：构件 / 字段旧值→新值 / 影响，
 *    按钮 `应用（Enter）` `取消（Esc）` `查看证据`；
 * 3. **会话抽屉**（展开时 340px，`position: fixed` 向上画在条上方）：对话 +
 *    工具调用记录 + 右侧"本轮上下文 / 可调用工具"。
 *
 * 为什么抽屉用 `fixed`：`ai` 槽位是 `overflow: hidden` 的 38px 条，普通子元素
 * 溢出会被裁剪（见 `packages/bio-ui/src/types.ts`）。也刻意**不做 modal**：
 * 没有遮罩、不抢焦点的焦点陷阱，用户仍然可以点画布。
 *
 * 决策逻辑全在 `agent.js`——这里不判断"该调哪个工具"，也不编造结果。
 * 没有工具时（例如工具插件未装配）如实说"没有可调用的工具"，
 * 不给假按钮、不假装能算。
 */

import { NO_TOOLS_TEXT } from './agent.js'
import { buildToolCatalog, profileContextOf, readContext, readToolStatus, resolveContextSource } from './context.js'
import { subscribeLocale, t } from './i18n.js'
import { IMPACT_LABELS, summarizeProposal } from './proposal.js'
import { ROLE_LABELS } from './roles.js'
import { createSessionRuntime } from './runtime.js'
import { createSessionClient } from './session-client.js'
import { postChatStream } from './stream.js'
import { ASSISTANT_STYLES } from './styles.js'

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
  { name: '/plan', label: '计划模式', description: '切换计划模式：先产出计划并审批' },
  { name: '/steer', label: '入队模式', description: '切换下一条入队指令的投递方式' },
  { name: '/stop', label: '停止', description: '停止当前 turn（已执行的写不回滚）' },
  { name: '/clear', label: '清空', description: '清空当前会话（对话与队列）' },
  { name: '/help', label: '帮助', description: '列出所有斜杠命令与键盘用法' },
])

/** 每个面板实例的下拉 id 不同：多面板同页时 aria-controls 不会指错元素。 */
let slashMenuSerial = 0

/** 调一次服务端代理；密钥留在服务端。 */
async function postChat(request, signal) {
  if (typeof fetch !== 'function') {
    throw new Error('当前环境没有 fetch，无法调用 AI 代理')
  }
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error ?? `AI 代理返回 ${response.status}`)
  return payload
}

/** 读取 AI 代理状态（是否配置了 Key、用的哪个模型）。 */
async function readStatusDefault(signal) {
  if (typeof fetch !== 'function') return null
  const response = await fetch('/api/ai/status', { signal })
  return response.ok ? response.json() : null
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
 * 造一个 AI 助手面板。
 *
 * 无参调用就是生产面板；测试用参数注入假 `chat` / `getTools` / `storage` /
 * `readStatus`，因此 DOM 断言不需要网络、也不需要浏览器。
 *
 * @param options.chat 旧的非流式注入 `(request, signal) => Promise<reply>`（测试 / 旧宿主）；
 *   给了它时不走 `/api/ai/chat/stream`，流式特性（逐字、停止）退化为整段返回。
 * @param options.streamChat 流式注入 `(request, {signal, onDelta}) => Promise<reply>`
 * @param options.session 会话客户端注入（默认 `/api/ai/session` + localStorage）
 * @param options.getTools `() => tools | null`，缺省读 `window.__draftTools`
 * @param options.resolveSource `() => 结构数据源 | undefined`
 * @param options.getWorkspace `() => WorkspaceInfo | null`，放进上下文抽屉的「工作区」行
 *   （入口 chip 已在 P265 移除，工作区名只在下方「本轮上下文」行）
 * @param options.getSelection `() => 当前选择`，放进上下文抽屉的「当前选择」行
 * @param options.readStatus `(signal) => Promise<{configured, provider, providerLabel, model} | null>`
 * @param options.storage localStorage 形状的存储（历史命令）
 * @param options.fetch `/api/struct/state` 兜底快照用的 fetch
 * @param options.historyLimit 命令历史条数上限
 * @param options.onWorkspaceChange `(handler) => dispose`，切换工作区时刷新上下文
 * @param options.events 事件源（默认 `globalThis`）；监听 `bio:settings-changed`，
 *   设置保存后**不刷新页面**重读 `/api/ai/status`
 * @param options.openSettings `(sectionId?) => void`，打开平台设置页（AI 分区 id
 *   `plugin.bio-plugin-ai`）。没有这个能力时「去设置」按钮不画，改成在错误文案里
 *   写清路径——不给假按钮。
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
  const readStatus =
    typeof options.readStatus === 'function' ? options.readStatus : readStatusDefault
  const openSettings =
    typeof options.openSettings === 'function' ? options.openSettings : null
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : undefined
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
    title: 'AI 助手',
    slot: 'ai',
    order: 40,
    icon: '✦',

    mount(container, dockContext = null) {
      const dockMode =
        options.dock === true && dockContext !== null && typeof dockContext === 'object'
      const doc = container.ownerDocument ?? document
      const storageImpl = storage ?? createMemoryStorage()
      const abort = new AbortController()
      let disposed = false
      /** 有 turn 在跑（不是"输入框禁用"）：运行中输入走队列，按钮变"停止"。 */
      let busy = false
      let history = []
      let pendingProposal = null
      let catalog = []
      let fallbackSnapshot = null
      let commands = loadCommands()
      /** 默认入队模式：followup（结束后发送）/ steer（下步注入）。 */
      let composeMode = 'followup'
      /** 发送序号：状态探测期间点「停止」会让这一次发送作废，不再起 turn。 */
      let sendToken = 0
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
      /** 最近一次上下文快照：切语言时用它重画上下文栏（不重新读宿主状态）。 */
      let lastContext = null
      /** 最近一次 `/api/ai/status` 结果；发送前探测也会刷新它。 */
      let statusSnapshot = null
      /** 折叠输入条的状态：`idle` / `busy` / `done` / `failed` / `waiting`。 */
      let barKind = 'idle'
      let barText = ''
      let barTitle = ''
      /** 抽屉收起期间到了新内容：折叠条显示未读点，展开后清除。 */
      let unread = false
      /** 本轮已出现的工具调用数：模型只调工具、不写文本时用它生成完成标记。 */
      let toolCount = 0
      /** 本轮是否已经显示过模型正文；空正文要补「✓ 已完成」，不能"发送后没反应"。 */
      let assistantTextSeen = false
      let doneTimer = null
      /** 提案生成时的共享文档版本：应用前若变了就拒绝（命令改过文档）。 */
      let proposalRevision = null
      /** 本面板自己是否持有写事务（与"命令在写"区分）。 */
      let aiWriting = false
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
       * 标签徽标：待确认 > 运行中 > 未读 > 错误。
       *
       * 顺序有讲究：提案卡需要用户动手，优先级最高；运行中说明还在动；
       * 未读只在切走之后才有意义。外壳只读这个对象，不碰面板内部状态。
       */
      const dockBadgeNow = () => {
        if (pendingProposal !== null) {
          return { kind: 'waiting', text: '待确认', title: 'AI 提案等待确认' }
        }
        if (busy) return { kind: 'running', text: '运行中', title: 'AI 正在回复' }
        if (unread) return { kind: 'unread', text: '未读', title: 'AI 有新内容，点开查看' }
        if (barKind === 'failed') return { kind: 'error', text: '错误', title: barTitle || barText }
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
       * P265：输入条只留输入框。发送/停止/计划模式/队列模式/状态/上下文 chip
       * 全部移除——运行中仍直接 Enter 排队，模式切换与停止改走斜杠命令。
       * 下拉本身也是输入框的一部分（选择后即执行），不是右侧常驻控件。
       */
      const form = el('form', 'bio-ai-form')
      const input = el('input', 'bio-ai-input')
      input.type = 'text'
      input.placeholder = t('ai.input-placeholder')
      input.autocomplete = 'off'
      input.setAttribute('aria-label', t('ai.input-aria'))
      input.dataset['role'] = 'ai-input'
      input.dataset['planMode'] = 'off'
      input.dataset['queueMode'] = 'followup'

      const slashMenu = el('div', 'bio-ai-slash-menu is-hidden')
      slashMenu.id = `bio-ai-slash-menu-${(slashMenuSerial += 1)}`
      slashMenu.dataset['role'] = 'slash-menu'
      slashMenu.setAttribute('role', 'listbox')
      slashMenu.setAttribute('aria-label', '斜杠命令')
      input.setAttribute('role', 'combobox')
      input.setAttribute('aria-autocomplete', 'list')
      input.setAttribute('aria-expanded', 'false')
      input.setAttribute('aria-controls', slashMenu.id)
      input.setAttribute('aria-activedescendant', '')

      form.append(input, slashMenu)

      /* ────────────────────── 2. 提案卡 ────────────────────── */

      const proposalCard = el('div', 'bio-ai-proposal is-hidden')
      proposalCard.dataset['role'] = 'proposal'
      proposalCard.setAttribute('role', 'dialog')
      proposalCard.setAttribute('aria-label', '待确认变更')
      const proposalHead = el('div', 'bio-ai-proposal-head')
      const proposalTitle = el('span', '', '待确认变更')
      const proposalCount = el('span', 'bio-ai-proposal-count', '')
      proposalHead.append(proposalTitle, proposalCount)
      const proposalBody = el('div', 'bio-ai-proposal-body')
      const proposalWarn = el('div', 'bio-ai-proposal-warn is-hidden')
      /**
       * 与命令的冲突提示（P235）：命令运行中不禁止生成提案，但禁止应用。
       * 单独一行而不是覆盖 proposalWarn：原来的影响面警告（不可撤销等）仍然有效。
       */
      const proposalConflict = el('div', 'bio-ai-proposal-conflict is-hidden')
      proposalConflict.dataset['role'] = 'proposal-conflict'
      const proposalEvidence = el('div', 'bio-ai-proposal-evidence is-hidden')
      const evidenceJson = el('pre', '', '')
      proposalEvidence.append(evidenceJson)
      const proposalActs = el('div', 'bio-ai-proposal-acts')
      const applyButton = el('button', 'bio-ai-btn is-primary', '应用（Enter）')
      applyButton.type = 'button'
      applyButton.dataset['act'] = 'apply'
      const cancelButton = el('button', 'bio-ai-btn', '取消（Esc）')
      cancelButton.type = 'button'
      cancelButton.dataset['act'] = 'cancel'
      const evidenceButton = el('button', 'bio-ai-btn is-ghost', '查看证据')
      evidenceButton.type = 'button'
      evidenceButton.dataset['act'] = 'evidence'
      proposalActs.append(applyButton, cancelButton, evidenceButton)
      proposalCard.append(
        proposalHead,
        proposalBody,
        proposalWarn,
        proposalConflict,
        proposalEvidence,
        proposalActs,
      )

      /* ────────────────────── 3. 会话抽屉 ────────────────────── */

      const drawer = el('div', 'bio-ai-drawer is-hidden')
      const drawerHead = el('div', 'bio-ai-drawer-head')
      const drawerTitle = el('span', '', '会话')
      const legend = el('span', 'bio-ai-legend', '● 只读操作直接执行 · 变更需确认')
      const statusLabel = el('span', 'bio-ai-status', '')
      const spacer = el('span', 'bio-ai-spacer', '')
      const modelLabel = el('span', 'bio-ai-model', '')
      const clearButton = el('button', 'bio-ai-head-btn', '清空')
      clearButton.type = 'button'
      const closeButton = el('button', 'bio-ai-head-btn', '收起 ▾')
      closeButton.type = 'button'
      drawerHead.append(drawerTitle, legend, statusLabel, spacer, modelLabel, clearButton, closeButton)
      // 队列条：running 中输入不阻塞，但用户必须能看到"排了几条、怎么发"。
      const queueBar = el('div', 'bio-ai-queue is-hidden')
      const queueSummary = el('div', 'bio-ai-queue-summary', '')
      const queueList = el('div', 'bio-ai-queue-list')
      queueBar.append(queueSummary, queueList)

      const drawerBody = el('div', 'bio-ai-drawer-body')
      const chatLog = el('div', 'bio-ai-chat')
      const contextPane = el('aside', 'bio-ai-ctx')
      /**
       * dock 模式：上下文栏宽度按标签持久化（P235「每 tab 宽度」）。
       *
       * 旧模式是浮层抽屉的固定 336px；dock 里给一条 3px 竖分隔条，拖动改
       * AI 标签自己的宽度并写回外壳，刷新后恢复。
       */
      const ctxSplitter = el('div', 'bio-ai-ctx-splitter')
      ctxSplitter.setAttribute('data-role', 'ai-ctx-splitter')
      ctxSplitter.title = '拖动调整上下文栏宽度'
      if (options.dock === true) drawerBody.append(chatLog, ctxSplitter, contextPane)
      else drawerBody.append(chatLog, contextPane)
      /*
       * AI 合规提示（P224）：固定在抽屉底部，**不随每一轮对话追加**。
       *
       * 为什么不是逐条系统消息：那会把提示混进对话记录，用户会误以为
       * 是模型说的话，也会让"清空会话"之后提示消失。抽屉底部常驻一句，
       * 打开抽屉即可看到，且不改变发送/提案流程。
       */
      const legalNote = el(
        'div',
        'bio-ai-legal-note',
        'AI 输出可能错误，需人工复核；对话会发送给模型提供方。',
      )
      legalNote.dataset['role'] = 'ai-legal-note'
      legalNote.setAttribute('role', 'note')
      drawer.append(drawerHead, queueBar, drawerBody, legalNote)

      /* ────────────────────── 2.5 计划面板 ────────────────────── */
      //
      // 计划是"先审批后执行"的核心界面：任务/依赖/指派/工具白名单可编辑，
      // 批准、退回、恢复、退出都从这里发起。它画在抽屉上方（同样 fixed），
      // 不遮住输入条。
      const planCard = el('div', 'bio-ai-plan is-hidden')
      planCard.dataset['role'] = 'plan'
      planCard.setAttribute('role', 'dialog')
      planCard.setAttribute('aria-label', '计划待审批')
      const planHead = el('div', 'bio-ai-plan-head')
      const planTitle = el('span', 'bio-ai-plan-title', '计划')
      const planStatusChip = el('span', 'bio-ai-plan-status', '待审批')
      planHead.append(planTitle, planStatusChip)
      const planGoal = el('input', 'bio-ai-plan-goal')
      planGoal.type = 'text'
      planGoal.placeholder = '计划目标'
      planGoal.dataset['field'] = 'goal'
      const planReview = el('div', 'bio-ai-plan-review is-hidden', '')
      const planReviews = el('div', 'bio-ai-plan-reviews is-hidden', '')
      const planTasks = el('div', 'bio-ai-plan-tasks', '')
      const planIssues = el('div', 'bio-ai-plan-issues is-hidden', '')
      const planActs = el('div', 'bio-ai-plan-acts')
      const approvePlanButton = el('button', 'bio-ai-btn is-primary', '批准并执行')
      approvePlanButton.type = 'button'
      approvePlanButton.dataset['act'] = 'plan-approve'
      const returnPlanButton = el('button', 'bio-ai-btn', '退回')
      returnPlanButton.type = 'button'
      returnPlanButton.dataset['act'] = 'plan-return'
      const resumePlanButton = el('button', 'bio-ai-btn', '继续')
      resumePlanButton.type = 'button'
      resumePlanButton.dataset['act'] = 'plan-resume'
      const revisePlanButton = el('button', 'bio-ai-btn', '按退回原因重生成')
      revisePlanButton.type = 'button'
      revisePlanButton.dataset['act'] = 'plan-revise'
      const exitPlanButton = el('button', 'bio-ai-btn is-ghost', '退出协作')
      exitPlanButton.type = 'button'
      exitPlanButton.dataset['act'] = 'plan-exit'
      const returnReason = el('input', 'bio-ai-plan-reason')
      returnReason.type = 'text'
      returnReason.placeholder = '退回原因（必填：说明要改哪一条）'
      returnReason.dataset['role'] = 'plan-return-reason'
      planActs.append(approvePlanButton, returnPlanButton, revisePlanButton, resumePlanButton, exitPlanButton)
      planCard.append(planHead, planGoal, planReview, planReviews, planTasks, planIssues, returnReason, planActs)

      // dock 模式：内容区（会话抽屉）在上、输入条在下；提案/计划卡绝对定位在
      // 标签内容里（不再画到中列上方）。旧宿主保持原来的"38px 条 + 浮层抽屉"。
      let disposeCtxDrag = null
      if (dockMode) {
        // dock 里会话区就是标签内容，始终显示；"收起"由外壳折叠整条 dock。
        setHidden(drawer, false)
        contextPane.style.setProperty('flex', `0 0 ${dockContext.tabWidth()}px`)
        let ctxDrag = null
        const onCtxMove = (event) => {
          if (ctxDrag === null) return
          const x = typeof event.clientX === 'number' ? event.clientX : ctxDrag.x
          const next = Math.max(180, Math.min(460, ctxDrag.width - (x - ctxDrag.x)))
          dockContext.setTabWidth(next)
          contextPane.style.setProperty('flex', `0 0 ${next}px`)
        }
        const onCtxUp = () => {
          if (ctxDrag === null) return
          ctxDrag = null
          doc.removeEventListener('mousemove', onCtxMove)
          doc.removeEventListener('mouseup', onCtxUp)
        }
        ctxSplitter.addEventListener('mousedown', (event) => {
          event.preventDefault()
          if (typeof event.clientX !== 'number') return
          ctxDrag = { x: event.clientX, width: dockContext.tabWidth() }
          doc.addEventListener('mousemove', onCtxMove)
          doc.addEventListener('mouseup', onCtxUp)
        })
        disposeCtxDrag = () => {
          doc.removeEventListener('mousemove', onCtxMove)
          doc.removeEventListener('mouseup', onCtxUp)
        }
        root.append(drawer, proposalCard, form, planCard)
      } else {
        root.append(form, proposalCard, drawer, planCard)
      }
      container.append(root)

      const sessionClient =
        sessionOption ??
        createSessionClient({
          fetch: fetchImpl ?? null,
          storage: storageImpl,
          onError: () => {
            // 会话是可选的持久化能力：失败不打断本地工作（不弹错误）
          },
        })

      /** 流式对话：默认走 `/api/ai/chat/stream`；旧注入的 chat 退化为整段返回。 */
      const streamChatImpl = async (request, streamOptions = {}) => {
        if (streamChatOption !== null) return streamChatOption(request, streamOptions)
        if (chatImpl !== null) return chatImpl(request, abort.signal)
        const body = {
          messages: request.messages,
          ...(request.tools === undefined ? {} : { tools: request.tools }),
          ...(request.role === undefined ? {} : { role: request.role }),
          ...(sessionClient.id === null ? {} : { sessionId: sessionClient.id }),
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

      const runtime = createSessionRuntime({
        streamChat: streamChatImpl,
        getTools,
        session: sessionClient,
        onConfirm: askConfirm,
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
          return {
            ...(lastContext ?? {}),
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

      const appendBubble = (role, text) => {
        const row = el('div', 'bio-ai-msg')
        const avatar = el('div', `bio-ai-av ${role === 'user' ? 'is-me' : 'is-ai'}`, role === 'user' ? '我' : '✦')
        const bubble = el('div', 'bio-ai-bubble', text)
        row.append(avatar, bubble)
        appendChat(row)
        return row
      }

      const appendUser = (text) => appendBubble('user', text)
      const appendAssistant = (text, options = {}) => {
        if (typeof text !== 'string' || text === '') return null
        const row = appendBubble('assistant', text)
        // 完成标记（模型只调工具、没写正文时的兜底）用绿色区分，不冒充模型原话
        if (options.marker === true) row.className = `${row.className} is-done`.trim()
        return row
      }
      const appendError = (text, options = {}) => {
        const row = appendBubble('assistant', text)
        row.className = `${row.className} is-error`.trim()
        if (options.action !== undefined) {
          const action = el('button', 'bio-ai-btn is-ghost bio-ai-inline-btn', options.action.label)
          action.type = 'button'
          action.addEventListener('click', options.action.run)
          row.append(action)
        }
        setStatus(text)
        // 失败必须在折叠条上一眼可见：红字 + 原文放进 title（悬停可读全）
        setBar('failed', t('ai.state.failed'), { title: text })
        return row
      }

      const appendTool = (progress) => {
        const row = el('div', 'bio-ai-tool')
        row.append(el('span', 'bio-ai-tool-name', progress.name || '工具'))
        row.append(el('span', 'bio-ai-tool-msg', ` → ${progress.message ?? ''}`))
        if (progress.cancelled === true) {
          row.append(el('span', 'bio-ai-tool-tag is-warn', '已取消'))
        } else if (progress.ok !== true) {
          row.append(el('span', 'bio-ai-tool-tag is-warn', '失败'))
        } else if (progress.readOnly === true) {
          row.append(el('span', 'bio-ai-tool-tag is-ok', '只读，未修改模型'))
        } else {
          row.append(el('span', 'bio-ai-tool-tag is-ok', 'ok'))
        }
        appendChat(row)
      }

      const setStatus = (text) => {
        // 抽屉收起时 status 看不见也没关系：折叠条状态区承担"一眼可见"
        statusLabel.textContent = text
        statusLabel.title = text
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
       * 输入框始终可用；运行中提交由 `send()` 走队列。停止不再是常驻按钮，
       * 由 `/stop` 命令触发。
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
        input.disabled = false
        input.setAttribute('aria-busy', value ? 'true' : 'false')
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
          `Enter 发送；输入 / 打开命令` +
          `；计划模式${planOn ? '已开启' : '关闭'}` +
          `；入队模式${composeMode === 'steer' ? '下一步注入' : '结束后发送'}`
        input.setAttribute('aria-description', hint)
        input.title = hint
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
        queueSummary.textContent = `排队 ${list.length} 条（${steer} 条下步注入 / ${followup} 条结束后发送）`
        queueList.replaceChildren()
        for (const item of list) {
          const row = el('div', 'bio-ai-queue-item')
          row.dataset['queueId'] = item.id
          const modeToggle = el(
            'button',
            item.mode === 'steer' ? 'bio-ai-queue-mode is-steer' : 'bio-ai-queue-mode',
            item.mode === 'steer' ? '下步注入' : '结束后发送',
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
          const up = el('button', 'bio-ai-queue-act', '置顶')
          up.type = 'button'
          up.dataset['act'] = 'queue-up'
          up.addEventListener('click', () => runtime.queue.moveTop(item.id))
          const remove = el('button', 'bio-ai-queue-act is-warn', '删除')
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
        if (result.status === 'queued') {
          input.value = ''
          resetRecall()
          setStatus(
            mode === 'steer'
              ? '已排队：下一步注入（step 边界）'
              : '已排队：当前 turn 结束后发送',
          )
          setBar('busy', t('ai.state.thinking'))
        }
      }

      /* ────────────────────── 上下文 / 右栏 ────────────────────── */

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
        const context = readContext(source, {
          workspace,
          selection,
          ...(fallbackSnapshot === null ? {} : { snapshot: fallbackSnapshot }),
        })
        lastContext = context
        renderContextPane(context)
      }

      const renderContextPane = (context) => {
        contextPane.replaceChildren()
        contextPane.append(el('h5', '', '本轮上下文'))
        const row = (label, value) => {
          const line = el('div', 'bio-ai-kv')
          line.append(el('span', '', label), el('span', '', value))
          contextPane.append(line)
        }
        row('工作区', context.workspaceName ?? '—')
        row('当前选择', context.selectedCount > 0 ? `${context.selectedCount} 构件` : '无')
        row('单位', 'm · kN')
        row('派生', context.derivation ?? '—')
        row('最近结果', context.resultHash ?? '—')
        row(
          '分析禁令',
          context.analysisBlocked === true ? '有' : context.analysisBlocked === false ? '无' : '—',
        )
        // P104：模型锁是服务端会话态；AI 面板只显示（不控制），随
        // `struct/lock-changed` 与 `/api/struct/state.locked` 更新。
        row(
          t('ai.context.lock'),
          context.locked === true
            ? t('ai.context.locked')
            : context.locked === false
              ? t('ai.context.unlocked')
              : '—',
        )

        // 工具来源与数量：客户端（浏览器注册表）与服务端（/api/tools）分开数，
        // 不合成一个"共 N 个"——两类工具的权限/执行位置不同，合起来会误导。
        const toolsNow = safeRead(getTools, null)
        const toolStatus = readToolStatus(toolsNow)
        const toolHead =
          toolStatus === null
            ? t('ai.tools.head-plain')
            : t('ai.tools.head', { client: toolStatus.client, server: toolStatus.server })
        contextPane.append(el('h5', '', toolHead))
        if (toolStatus !== null && toolStatus.loading) {
          contextPane.append(el('p', 'bio-ai-ctx-hint', t('ai.tools.loading')))
        }
        for (const issue of toolStatus?.issues ?? []) {
          // 降级必须显式：结构工具为什么不在列表里，用户要能在这里看到原因
          contextPane.append(el('p', 'bio-ai-ctx-warn', issue.message))
        }
        if (catalog.length === 0) {
          contextPane.append(
            el('p', 'bio-ai-ctx-warn', '当前 profile 还没有可调用的工具。AI 只能对话，不会假装能建模或计算。'),
          )
        } else {
          const list = el('div', 'bio-ai-tools')
          for (const tool of catalog) {
            const chip = el(
              'span',
              `bio-ai-tool-chip${tool.impact === 'read' ? ' is-read' : tool.impact === 'irreversible' ? ' is-warn' : ''}`,
              tool.name,
            )
            const source =
              tool.source === 'server' ? t('ai.tools.source-server') : t('ai.tools.source-client')
            chip.title = `${source} · ${IMPACT_LABELS[tool.impact] ?? '影响面未知'}${tool.description === '' ? '' : ` · ${tool.description}`}`
            list.append(chip)
          }
          contextPane.append(list)
        }
        contextPane.append(
          el('p', 'bio-ai-ctx-hint', 'AI 与界面按钮走同一条路径：同一套校验、同一套派生、同一份结果与哈希。没有“AI 专用”的捷径。'),
        )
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

      /**
       * 现在能不能应用提案：命令执行中 / 另一个写事务占用时不能。
       *
       * 只检查共享活动状态，不改提案本身——命令结束后再点应用应该成功。
       */
      const proposalConflictReason = () => {
        if (!dockMode) return null
        if (dockContext.activity.isRunning('command')) return '命令运行中，暂不可应用'
        if (dockContext.activity.isWriting() && aiWriting !== true) {
          return '另一个写事务正在进行，暂不可应用'
        }
        return null
      }

      /** 把冲突状态画到提案卡上（按钮禁用 + 一行原因），并刷新标签徽标。 */
      const applyConflictState = () => {
        if (pendingProposal === null) {
          setHidden(proposalConflict, true)
          proposalConflict.textContent = ''
          applyButton.disabled = false
          applyButton.textContent =
            pendingProposal?.irreversible === true ? '应用（Enter，需二次确认）' : '应用（Enter）'
          return
        }
        proposalConflict.textContent = ''
        const reason = proposalConflictReason()
        if (reason === null) {
          setHidden(proposalConflict, true)
          applyButton.disabled = false
          applyButton.textContent =
            pendingProposal.irreversible === true ? '应用（Enter，需二次确认）' : '应用（Enter）'
        } else {
          proposalConflict.textContent = `⚠ ${reason}；命令结束后再应用，或在命令标签按 Esc 取消。`
          setHidden(proposalConflict, false)
          applyButton.disabled = true
          applyButton.textContent = '应用（命令运行中）'
        }
        notifyBadge()
      }

      const showProposal = (proposal) => {
        if (proposal === null || typeof proposal !== 'object') return
        pendingProposal = proposal
        // 记录提案生成时的共享文档版本：应用前若被命令改过，提案必须重新生成。
        proposalRevision = dockMode ? dockContext.activity.revision() : null
        const summary = summarizeProposal(proposal)
        proposalCount.textContent = `${summary.count} 项`

        proposalBody.replaceChildren()
        for (const row of summary.rows) {
          const line = el('div', 'bio-ai-proposal-line')
          line.append(el('span', 'bio-ai-proposal-label', row.label))
          line.append(el('span', 'bio-ai-proposal-value', row.value))
          proposalBody.append(line)
        }

        const warning =
          summary.warning ??
          (proposal.irreversible === true
            ? '该操作不可撤销（保存 / 打开 / 导出 / 删除类）：应用后还会再确认一次。'
            : null)
        if (warning === null) {
          setHidden(proposalWarn, true)
          proposalWarn.textContent = ''
        } else {
          proposalWarn.textContent = `⚠ ${warning}`
          setHidden(proposalWarn, false)
        }

        evidenceJson.textContent = JSON.stringify(proposal.evidence ?? proposal, null, 2)
        setHidden(proposalEvidence, true)
        applyButton.textContent = proposal.irreversible === true ? '应用（Enter，需二次确认）' : '应用（Enter）'
        setHidden(proposalCard, false)
        openDrawer()
        setStatus('等待确认：应用前模型与结果都不变')
        setBar('waiting', t('ai.state.waiting'))
        applyConflictState()
      }

      const clearProposalCard = () => {
        pendingProposal = null
        proposalRevision = null
        setHidden(proposalCard, true)
        setHidden(proposalEvidence, true)
        setHidden(proposalConflict, true)
        proposalConflict.textContent = ''
        applyButton.disabled = false
        notifyBadge()
      }

      /* ────────────────────── 确认（不可撤销操作） ────────────────────── */

      function askConfirm(request) {
        return new Promise((resolve) => {
          openDrawer()
          const row = el('div', 'bio-ai-confirm')
          const impact = IMPACT_LABELS[request?.impact] ?? '不可撤销'
          row.append(
            el(
              'div',
              'bio-ai-confirm-text',
              `${request?.message ?? '这个操作不可撤销，需要你确认'}（${request?.name ?? '工具'}；影响面：${impact}）`,
            ),
          )
          const acts = el('div', 'bio-ai-confirm-acts')
          const yes = el('button', 'bio-ai-btn is-primary', '确认执行')
          yes.type = 'button'
          const no = el('button', 'bio-ai-btn', '取消')
          no.type = 'button'
          acts.append(yes, no)
          row.append(acts)
          appendChat(row)

          let settled = false
          const finish = (allowed) => {
            if (settled) return
            settled = true
            try {
              abort.signal.removeEventListener('abort', onAbort)
            } catch {
              // 信号已中止时移除监听可能失败；确认结果已经定了，不用管
            }
            row.remove()
            resolve(allowed)
          }
          const onAbort = () => finish(false)
          try {
            abort.signal.addEventListener('abort', onAbort)
          } catch {
            // 没有 signal 实现的环境：确认仍然能通过按钮完成
          }
          yes.addEventListener('click', () => finish(true))
          no.addEventListener('click', () => finish(false))
        })
      }

      /* ────────────────────── 历史命令 ────────────────────── */

      function loadCommands() {
        try {
          const raw = storageImpl.getItem(HISTORY_KEY)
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
          storageImpl.setItem(HISTORY_KEY, JSON.stringify(commands))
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

      const PLAN_STATUS_TEXT = {
        proposed: '待审批',
        returned: '已退回',
        approved: '已批准',
        running: '执行中',
        paused: '已暂停',
        halted: '已停止',
        escalated: '需裁决',
        done: '已完成',
      }

      /** 运行/协作中的提示行（不冒充模型原话）。 */
      const appendNotice = (text, kind = '') => {
        if (typeof text !== 'string' || text === '') return null
        const row = el('div', `bio-ai-notice ${kind}`.trim(), text)
        appendChat(row)
        markUnread()
        return row
      }

      const appendRoleLine = (role, taskId) => {
        const label = ROLE_LABELS[role] ?? role
        const text = taskId === undefined ? `${label}（${role}）开始` : `${label}（${role}）· ${taskId}`
        const row = el('div', 'bio-ai-role-line', text)
        row.dataset['role'] = 'role-line'
        appendChat(row)
        markUnread()
      }

      const appendSteer = (text) => {
        const row = el('div', 'bio-ai-msg is-steer')
        row.append(el('div', 'bio-ai-av is-me', '我'))
        row.append(el('div', 'bio-ai-bubble', `（用户中途补充）${text}`))
        appendChat(row)
        markUnread()
      }

      const appendTaskLine = (progress) => {
        const task = (runtime.plan?.tasks ?? []).find((candidate) => candidate.id === progress.taskId)
        const label = task?.title ?? progress.taskId
        const row = el(
          'div',
          `bio-ai-task-line${progress.status === 'failed' ? ' is-warn' : progress.status === 'done' ? ' is-ok' : ''}`,
          `${progress.taskId} ${label}：${progress.status}${progress.note === undefined ? '' : `（${progress.note}）`}`,
        )
        appendChat(row)
        markUnread()
      }

      const appendReview = (progress) => {
        const verdict = progress.verdict ?? (progress.review?.verdict ?? '无法判定')
        const round = progress.round === undefined ? '' : `第 ${progress.round} 轮`
        const row = el(
          'div',
          `bio-ai-review${verdict === 'pass' ? ' is-ok' : verdict === 'reject' ? ' is-error' : ' is-warn'}`,
        )
        row.append(el('div', 'bio-ai-review-head', `复核 ${round}：${verdict}`))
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
          `邮箱 ${progress.from} → ${progress.to}（${progress.kind}）：${progress.summary ?? ''}`,
        )
        appendChat(row)
      }

      /* ── 流式正文 ── */

      const resetStream = () => {
        streamRow = null
        streamBubble = null
        streamText = ''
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
        const bubble = ensureStreamBubble(role)
        streamText += text
        bubble.textContent = streamText
        assistantTextSeen = true
        markUnread()
        scrollChat()
      }

      const finalizeAssistant = (text, role) => {
        if (typeof text !== 'string' || text === '') {
          resetStream()
          return
        }
        if (streamBubble !== null) {
          if (streamText !== text) streamBubble.textContent = text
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
        planStatusChip.textContent = PLAN_STATUS_TEXT[planStatusValue] ?? String(planStatusValue ?? '')
        planStatusChip.className = `bio-ai-plan-status is-${planStatusValue ?? 'unknown'}`
        planGoal.value = planDraft.goal ?? ''
        planGoal.disabled = !planEditable()

        if (planReviewValue !== null) {
          setHidden(planReview, false)
          if (planReviewValue.ok === false) {
            planReview.textContent = `reviewer 复核：无法判定（${planReviewValue.error ?? '输出不是 verdict JSON'}）`
          } else {
            const findings = Array.isArray(planReviewValue.findings) ? planReviewValue.findings : []
            planReview.textContent =
              `reviewer 复核：${planReviewValue.verdict}` +
              (findings.length === 0 ? '' : `；${findings.map((item) => item.problem).join('；')}`)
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
              `结果复核 第 ${entry.round} 轮：${entry.verdict}` +
                (entry.findings.length === 0
                  ? ''
                  : `；${entry.findings.map((finding) => finding.problem).join('；')}`),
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
          deps.placeholder = '依赖（逗号分隔）'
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
          writesLabel.append(writes, el('span', '', '写'))
          const tools = el('input', 'bio-ai-plan-field is-tools')
          tools.type = 'text'
          tools.value = (task.tools ?? []).join(', ')
          tools.placeholder = '工具（逗号分隔）'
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
          acceptance.placeholder = '验收（分号分隔）'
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
              el('div', 'bio-ai-plan-issue', `${issue.field ?? ''}：${issue.message ?? issue.code ?? '问题'}`),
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
        setStatus('执行计划…')
        setBar('busy', t('ai.state.executing'))
        try {
          const result = await runtime.approvePlan(planDraft)
          if (result !== null && result !== undefined && result.ok === false && result.error !== undefined) {
            appendError(String(result.error))
          }
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          refreshContext()
        }
      }

      const returnPlanFromPanel = async () => {
        const reason = returnReason.value.trim()
        if (reason === '') {
          appendError('退回计划必须写原因：说明要改哪一条、改成什么。')
          return
        }
        const result = await runtime.returnPlan(reason)
        if (result.ok !== true) appendError(result.error ?? '退回失败')
        returnReason.value = ''
        refreshContext()
      }

      const resumePlanFromPanel = async () => {
        setStatus('恢复计划…')
        setBar('busy', t('ai.state.executing'))
        const result = await runtime.resumePlan()
        if (result.ok !== true) appendError(result.error ?? '恢复失败')
        refreshContext()
      }

      /**
       * 按退回原因重生成计划。
       *
       * 退回的语义是"改哪一条"，重生成时必须把原因交给 planner；否则用户
       * 只能自己在输入框里重打一遍，等于退回白点了。
       */
      const revisePlanFromPanel = async () => {
        setStatus('重生成计划…')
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
        setStatus('已退出协作')
      }

      /* ── 恢复会话 ── */

      const renderRestored = (progress) => {
        chatLog.replaceChildren()
        resetStream()
        const messages = Array.isArray(progress.messages) ? progress.messages : []
        for (const message of messages) {
          if (typeof message.content !== 'string' || message.content === '') continue
          appendBubble(message.role === 'user' ? 'user' : 'assistant', message.content)
        }
        if (progress.plan !== undefined && progress.plan !== null) {
          planDraft = structuredClone(progress.plan)
          planStatusValue = progress.planStatus ?? null
          planReviewValue = null
          planIssuesValue = []
          reviewLog = []
          renderPlan()
        }
        setStatus('已恢复上次会话')
      }

      /* ── 运行时事件 → 界面 ── */

      const handleRuntimeEvent = (progress) => {
        if (disposed || progress === null || typeof progress !== 'object') return
        switch (progress.type) {
          case 'status':
            setInputBusy(progress.status === 'running' || progress.status === 'stopped')
            break
          case 'turn_started':
            if (progress.role === undefined || progress.role === 'planner') {
              if (typeof progress.text === 'string' && progress.text !== '') appendUser(progress.text)
            }
            openDrawer()
            setInputBusy(true)
            resetStream()
            toolCount = 0
            assistantTextSeen = false
            setStatus(progress.role === undefined ? '思考中…' : `${ROLE_LABELS[progress.role] ?? progress.role}…`)
            setBar('busy', t('ai.state.thinking'))
            break
          case 'role_started':
            appendRoleLine(progress.role, progress.taskId)
            setStatus(`${ROLE_LABELS[progress.role] ?? progress.role}工作中…`)
            break
          case 'role_finished':
            break
          case 'step':
            setStatus('思考中…')
            setBar('busy', t('ai.state.thinking'))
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
            resetStream()
            appendTool(progress)
            toolCount += 1
            setBar('busy', t('ai.state.tool'))
            refreshContext()
            break
          case 'proposal':
            if (progress.autoApplied === true) {
              appendNotice(
                `计划已批准，自动应用：${progress.proposal?.name ?? '变更'}（仍可在应用内撤销）`,
                'is-plan',
              )
            } else {
              showProposal(progress.proposal)
            }
            break
          case 'proposal_discarded':
            clearProposalCard()
            appendNotice('提案已丢弃：停止后没有执行这次变更。', 'is-stopped')
            break
          case 'confirm':
            openDrawer()
            break
          case 'assistant':
            if (progress.role === 'planner' || progress.role === 'reviewer') {
              resetStream()
              break
            }
            finalizeAssistant(progress.text, progress.role)
            break
          case 'turn_waiting':
            setStatus('等待确认：模型与结果都还没变')
            setBar('waiting', t('ai.state.waiting'))
            break
          case 'turn_finished':
            setInputBusy(false)
            // P235：AI 结果摘要写一条到命令历史（共享一条底栏，用户能在命令
            // 标签里看到 AI 刚改了什么，并知道可以用同一条 undo 撤销）。
            if (dockMode && progress.writesApplied > 0) {
              dockContext.activity.appendCommandMessage({
                kind: 'info',
                text: `AI 已完成 ${progress.writesApplied} 项修改；可用 undo 撤销。`,
              })
            }
            if (progress.status === 'done' || progress.status === 'limit') {
              if (!assistantTextSeen) {
                appendAssistant(
                  toolCount > 0 ? t('ai.done.tools', { count: toolCount }) : t('ai.done.plain'),
                  { marker: true },
                )
              }
              setStatus(progress.status === 'limit' ? '已达到单轮工具调用上限' : '就绪')
              setBar('done', t('ai.state.done'))
            }
            refreshContext()
            break
          case 'stopped':
            clearProposalCard()
            appendNotice(
              typeof progress.text === 'string' ? progress.text : '已停止。',
              'is-stopped',
            )
            setInputBusy(false)
            setStatus('已停止')
            setBar('done', '已停止')
            if (progress.planStatus === 'halted') {
              appendNotice('计划已停止（halted）。未启动任务保持 pending，可以「继续」或「退出协作」。', 'is-warn')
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
            setStatus('计划待审批：批准前不会执行任何写入')
            setBar('waiting', '计划待审批')
            break
          case 'plan_review':
            planReviewValue = progress.review
            renderPlan()
            break
          case 'plan_invalid':
            planIssuesValue = Array.isArray(progress.issues) ? progress.issues : []
            renderPlan()
            appendError(progress.error ?? '计划没有通过校验')
            break
          case 'plan_approved':
            planDraft = runtime.planCopy()
            planStatusValue = 'approved'
            appendNotice('计划已批准，开始执行（写任务串行，不可逆操作仍逐条确认）。', 'is-plan')
            renderPlan()
            break
          case 'plan_status':
            if (progress.status !== undefined) planStatusValue = progress.status
            if (planDraft === null && runtime.plan !== null) planDraft = runtime.planCopy()
            renderPlan()
            if (progress.status === 'halted' || progress.status === 'paused') {
              appendNotice(
                `计划${PLAN_STATUS_TEXT[progress.status] ?? progress.status}${progress.reason === undefined ? '' : `：${progress.reason}`}`,
                'is-warn',
              )
              setInputBusy(false)
              setBar('waiting', '计划已暂停')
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
              `复核第 ${progress.round} 轮未通过，已生成修复任务 ${progress.taskId} 交 modeler。`,
              'is-warn',
            )
            break
          case 'plan_paused':
            appendNotice(`计划已暂停：${progress.reason ?? '任务失败'}`, 'is-warn')
            setStatus('计划已暂停')
            setBar('failed', '计划已暂停')
            break
          case 'plan_escalated':
            appendNotice(`计划升级，需要你裁决：${progress.reason ?? ''}`, 'is-error')
            setStatus('计划需要裁决')
            setBar('failed', '计划需裁决')
            break
          case 'plan_done':
            appendNotice(progress.summary ?? '计划已完成。', 'is-done')
            setStatus('计划已完成')
            setBar('done', t('ai.state.done'))
            break
          case 'plan_returned':
            planStatusValue = 'returned'
            appendNotice(`计划已退回：${progress.reason ?? ''}`, 'is-warn')
            renderPlan()
            break
          case 'plan_resumed':
            planStatusValue = 'approved'
            appendNotice('计划已恢复，从未完成的任务继续。', 'is-plan')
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
          case 'interrupted':
            appendNotice(
              '上次 turn 被中断（刷新 / 关闭页面或进程重启）；消息与计划已从服务端恢复。',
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
            appendNotice(progress.message ?? '当前没有运行中的任务。', 'is-warn')
            break
          case 'plan_error':
            appendError(progress.error ?? '计划解析失败')
            break
          case 'error':
            appendError(progress.message ?? 'AI 出错')
            break
          case 'no-tools':
            appendError(NO_TOOLS_TEXT)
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
          if (typeof status === 'object') statusSnapshot = status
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
        const hint = t('ai.send.unconfigured-hint')
        appendError(reason, {
          ...(openSettings === null
            ? {}
            : { action: { label: t('ai.send.open-settings'), run: () => openSettings('plugin.bio-plugin-ai') } }),
        })
        setStatus(reason)
        statusLabel.title = `${reason}\n${hint}`
        focusInput()
      }

      const send = async () => {
        if (pendingProposal !== null) {
          await applyProposal()
          return
        }
        const text = input.value.trim()
        if (text === '') return
        // 斜杠文本永远不发给模型：命令在本地执行，未知命令也只给提示。
        if (submitSlashCommand()) return
        openDrawer()

        // running：不阻塞输入，提交进队列（或识别控制命令直接停止）
        if (busy) {
          await enqueueOrSend(text)
          return
        }

        setInputBusy(true)
        setBar('busy', t('ai.state.thinking'))
        const token = ++sendToken
        try {
          const status = await probeStatus()
          // 探测期间用户点了「停止」：这次发送作废（不能再起 turn）
          if (token !== sendToken || !busy) return
          if (status !== null && status.configured === false) {
            setInputBusy(false)
            showUnconfigured(status)
            return
          }
          pushCommand(text)
          input.value = ''
          resetRecall()
          toolCount = 0
          assistantTextSeen = false
          resetStream()
          setStatus('思考中…')
          refreshContext()
          await runtime.submit(text)
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          setInputBusy(false)
          refreshContext()
        }
      }

      const stopRun = async () => {
        sendToken += 1
        if (!busy) return
        try {
          await runtime.stop('用户停止')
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
        if (command.name === '/plan') {
          return `${command.description}（当前：${runtime.planMode === true ? '已开启' : '关闭'}）`
        }
        if (command.name === '/steer') {
          return `${command.description}（当前：${composeMode === 'steer' ? '下一步注入' : '结束后发送'}）`
        }
        if (command.name === '/stop') return busy ? command.description : '当前没有运行中的 turn'
        return command.description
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
       * 清空当前会话：对话、队列、提案/计划草稿与本地会话 id 一起复位。
       *
       * 运行中拒绝清空（先 `/stop`）：把在途 turn 的后续 delta 写进刚清空的
       * 列表里，会得到"清空后又冒出一半回复"的怪状态。
       */
      const clearConversation = () => {
        if (busy) {
          appendNotice('运行中不能清空会话；先输入 /stop。', 'is-warn')
          return
        }
        runtime.clearConversation()
        chatLog.replaceChildren()
        history = []
        resetStream()
        clearProposalCard()
        planDraft = null
        planStatusValue = null
        planReviewValue = null
        planIssuesValue = []
        reviewLog = []
        renderPlan()
        renderQueue([], null)
        if (typeof sessionClient?.reset === 'function') sessionClient.reset()
        clearBar()
        toolCount = 0
        assistantTextSeen = false
        setStatus('已清空会话')
        input.value = ''
        resetRecall()
        closeSlashMenu()
        notifyBadge()
      }

      /** 执行一个斜杠命令；输入框已清空，命令本身不会进入对话/模型上下文。 */
      async function executeSlashCommand(name) {
        closeSlashMenu()
        input.value = ''
        resetRecall()
        if (!SLASH_COMMANDS.some((command) => command.name === name)) {
          appendNotice(`未知命令：${name}。输入 /help 查看可用命令。`, 'is-warn')
          return
        }
        if (name === '/plan') {
          const next = runtime.planMode !== true
          runtime.setPlanMode(next)
          renderModeHints()
          appendNotice(
            next
              ? '计划模式已开启：下一条指令先产出计划并审批，批准前不执行写入。'
              : '计划模式已关闭：下一条指令直接执行。',
            'is-plan',
          )
          return
        }
        if (name === '/steer') {
          composeMode = composeMode === 'steer' ? 'followup' : 'steer'
          renderModeHints()
          appendNotice(
            composeMode === 'steer'
              ? '入队模式：下一步注入（运行中提交将在下一个 step 边界注入）。'
              : '入队模式：结束后发送（运行中提交将在当前 turn 结束后作为新 turn 发送）。',
            'is-plan',
          )
          return
        }
        if (name === '/stop') {
          if (!busy) {
            appendNotice('当前没有运行中的 turn。', 'is-warn')
            return
          }
          await stopRun()
          return
        }
        if (name === '/clear') {
          clearConversation()
          return
        }
        if (name === '/help') {
          appendNotice(
            `可用命令：${SLASH_COMMANDS.map((command) => `${command.name} ${command.label}`).join(' · ')}。` +
              '输入 / 打开下拉，↑↓ 选择，Enter 执行，Esc 只关下拉。',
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
        appendNotice(`未知命令：${name}。输入 /help 查看可用命令。`, 'is-warn')
        return true
      }

      const applyProposal = async () => {
        if (pendingProposal === null || busy) return
        // P235 冲突闸门：命令运行中/另一个写事务占用时不应用，提案卡保留。
        const conflict = proposalConflictReason()
        if (conflict !== null) {
          appendError(`${conflict}；等命令结束后再应用。`)
          applyConflictState()
          return
        }
        // 提案生成后文档被命令改过：旧参数可能作用在已变化的对象上，必须重生成。
        if (
          dockMode &&
          proposalRevision !== null &&
          dockContext.activity.revision() !== proposalRevision
        ) {
          clearProposalCard()
          setInputBusy(true)
          setStatus('提案已失效')
          try {
            await runtime.cancelProposal()
          } catch {
            // 取消失败不影响"请重新生成"的提示
          } finally {
            setInputBusy(false)
          }
          appendError('文档已被命令修改，提案已失效；请重新生成提案。')
          return
        }
        const release = dockMode ? dockContext.activity.acquireWrite('ai') : null
        if (dockMode && release === null) {
          appendError('另一个写事务正在进行，暂不可应用；请稍后重试。')
          applyConflictState()
          return
        }
        if (dockMode) aiWriting = true
        clearProposalCard()
        setInputBusy(true)
        setStatus('执行中…')
        setBar('busy', t('ai.state.executing'))
        try {
          await runtime.applyProposal()
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          aiWriting = false
          if (typeof release === 'function') release()
          setInputBusy(false)
          refreshContext()
        }
      }

      const cancelProposal = async () => {
        if (pendingProposal === null || busy) return
        clearProposalCard()
        setInputBusy(true)
        setStatus('已取消')
        setBar('busy', t('ai.state.executing'))
        try {
          await runtime.cancelProposal()
        } catch (error) {
          appendError(messageOf(error))
        } finally {
          setInputBusy(false)
          refreshContext()
        }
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
        const key = event?.key
        const target = event?.target
        const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : ''
        const inField =
          tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
        const modifier = event?.ctrlKey === true || event?.metaKey === true || event?.altKey === true

        // `/` → 聚焦输入（焦点已经在输入框里时让 `/` 正常输入）。
        // dock 模式下只在 AI 标签激活时抢：命令标签的 Ctrl+L / 普通字符
        // 属于命令栏，AI 不能从另一个标签把焦点夺走。
        if (key === '/' && !modifier && !inField && (!dockMode || dockContext.isActive())) {
          event.preventDefault?.()
          focusInput()
          return
        }

        // Esc：下拉打开时只关下拉（不取消 turn、不收起抽屉）；否则提案未决时
        // 取消；再否则收起抽屉；最后失焦输入。
        if (key === 'Escape') {
          if (slashOpen) {
            event.preventDefault?.()
            closeSlashMenu()
            return
          }
          if (pendingProposal !== null) {
            event.preventDefault?.()
            void cancelProposal()
            return
          }
          if (!isHidden(drawer)) {
            event.preventDefault?.()
            closeDrawer()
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

        // Enter：提案未决时 = 应用（输入框里的 Enter 由 onInputKeyDown 处理）
        if (key === 'Enter' && pendingProposal !== null && !inField && tag !== 'BUTTON') {
          event.preventDefault?.()
          void applyProposal()
        }
      }

      const onInputKeyDown = (event) => {
        if (event?.isComposing === true) return
        const key = event?.key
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
          if (pendingProposal !== null) {
            event.preventDefault?.()
            void applyProposal()
            return
          }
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
        if (pendingProposal !== null) {
          void applyProposal()
          return
        }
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

      applyButton.addEventListener('click', () => void applyProposal())
      cancelButton.addEventListener('click', () => void cancelProposal())
      evidenceButton.addEventListener('click', () => {
        setHidden(proposalEvidence, !isHidden(proposalEvidence))
      })
      closeButton.addEventListener('click', closeDrawer)
      clearButton.addEventListener('click', clearConversation)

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
          const off = subscribeWorkspace(refreshContext)
          if (typeof off === 'function') disposeWorkspace = off
        } catch {
          // 宿主没实现工作区订阅时上下文只在挂载/轮询点刷新
        }
      }

      /** 没有数据源时退一步读 `/api/struct/state`，只为了上下文栏里的派生/结果哈希。 */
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
          // 读不到快照就不显示上下文数值——不编造工作区/派生
        }
      }

      /**
       * 把 `/api/ai/status` 结果画到抽屉标题栏。
       *
       * 同时缓存成 `statusSnapshot`：发送前的 `probeStatus` 在探测失败/超时时
       * 沿用它，不会因为一次状态接口失败就把"未配置"误判掉。
       */
      const renderStatus = (status) => {
        if (status === null || status === undefined) {
          modelLabel.textContent = t('ai.status.proxy-unavailable')
          modelLabel.title = ''
          return
        }
        if (typeof status === 'object') statusSnapshot = status
        if (status.configured === true) {
          // 服务商由服务端解析后下发；旧服务端没有该字段时退回「模型：…」。
          const provider = status.providerLabel ?? status.provider
          const model = status.model ?? t('ai.model.unknown')
          modelLabel.textContent =
            typeof provider === 'string' && provider !== ''
              ? t('ai.model.label', { provider, model })
              : t('ai.model.fallback', { model })
          modelLabel.title = ''
        } else {
          // 未配置时给出**可操作**的下一步：用户不知道要去哪填、也不知道
          // 还能用环境变量。完整说明放 title，正文保持一个短句。
          modelLabel.textContent = t('ai.status.unconfigured')
          modelLabel.title = t('ai.status.unconfigured-hint')
        }
      }

      const loadStatus = async () => {
        try {
          const status = await readStatus(abort.signal)
          if (disposed) return
          renderStatus(status)
        } catch {
          if (!disposed) modelLabel.textContent = t('ai.status.read-failed')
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
        void loadStatus()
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
       * dock 模式订阅：命令是否在跑/写、文档版本变化、标签是否被激活。
       *
       * 这些只影响**呈现**（冲突提示/按钮禁用/未读点），不改 AI 的会话状态：
       * 命令运行中切到 AI 标签，命令继续跑；再切回来也能看到结果。
       */
      let disposeActivity = () => {}
      if (dockMode) {
        disposeActivity = dockContext.activity.subscribe((event) => {
          if (event.type === 'running' || event.type === 'write' || event.type === 'revision') {
            applyConflictState()
          }
        })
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
      void loadFallbackSnapshot()
      void loadStatus()

      /**
       * 会话恢复：有 localStorage id 就 GET 快照；404 自动新建。
       *
       * 新会话（没有消息/计划/中断标记）不重画对话区——首屏不需要一次
       * "已恢复"提示。恢复失败（断网）时保持本地工作，不覆盖已有 id。
       */
      const initSession = async () => {
        const snapshot = await sessionClient.ensure(abort.signal)
        if (disposed || snapshot === null) return
        const hasContent =
          (Array.isArray(snapshot.messages) && snapshot.messages.length > 0) ||
          snapshot.plan !== null ||
          snapshot.interrupted === true
        if (hasContent) runtime.restore(snapshot)
      }
      void initSession()

      /**
       * 语言切换只重画**输入条**的文案：占位与 aria-label。
       *
       * 不重新读宿主状态（`lastContext` 是最近一次快照）、不重挂面板——
       * 切语言不该触发一次工作区/选中读取。抽屉里的长文案留给 AI 插件
       * 自己的 i18n 轮次（见 messages.js 文件头）。
       */
      const unsubscribeLocale = subscribeLocale(() => {
        if (disposed) return
        input.placeholder = t('ai.input-placeholder')
        input.setAttribute('aria-label', t('ai.input-aria'))
        if (lastContext !== null) renderContextPane(lastContext)
      })

      return () => {
        disposed = true
        unsubscribeLocale()
        // 只中止本地的在途请求，**不调用服务端 stop**：刷新/关页面时服务端会因
        // 连接关闭 abort，而 turn 保持"未结束"——刷新后才能正确标注"上次被中断"。
        try {
          runtime.dispose()
        } catch {
          // 运行时可能还没初始化完
        }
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
        disposeCtxDrag?.()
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
      order: 20,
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
