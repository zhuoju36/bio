/**
 * AI 助手面板：右边第 5 个标签已经不要了，改成**底部常驻命令条 + 提案卡 + 会话抽屉**。
 *
 * 三段（都在自己的容器里）：
 *
 * 1. **输入条**（38px，外壳给高度）：输入框 + 上下文 chip + `/` 提示；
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
 * 没有工具时（CAD 未装配 / struct 工具未接入）如实说"没有可调用的工具"，
 * 不给假按钮、不假装能算。
 */

import { NO_TOOLS_TEXT, createAgent } from './agent.js'
import { buildToolCatalog, readContext, readToolStatus, resolveContextSource } from './context.js'
import { subscribeLocale, t } from './i18n.js'
import { IMPACT_LABELS, summarizeProposal } from './proposal.js'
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
 * @param options.chat `(request, signal) => Promise<reply>`，缺省 POST `/api/ai/chat`
 * @param options.getTools `() => tools | null`，缺省读 `window.__draftTools`
 * @param options.resolveSource `() => 结构数据源 | undefined`
 * @param options.getWorkspace `() => WorkspaceInfo | null`，放进工作区 chip
 * @param options.getSelection `() => 当前选择`，放进"选中 N 构件"chip
 * @param options.readStatus `(signal) => Promise<{configured, provider, providerLabel, model} | null>`
 * @param options.storage localStorage 形状的存储（历史命令）
 * @param options.fetch `/api/struct/state` 兜底快照用的 fetch
 * @param options.historyLimit 命令历史条数上限
 * @param options.onWorkspaceChange `(handler) => dispose`，切换工作区时刷新 chip
 * @param options.events 事件源（默认 `globalThis`）；监听 `bio:settings-changed`，
 *   设置保存后**不刷新页面**重读 `/api/ai/status`
 * @param options.openSettings `(sectionId?) => void`，打开平台设置页（AI 分区 id
 *   `plugin.bio-plugin-ai`）。没有这个能力时「去设置」按钮不画，改成在错误文案里
 *   写清路径——不给假按钮。
 */
export function createAssistantPanel(options = {}) {
  const chatImpl = typeof options.chat === 'function' ? options.chat : postChat
  const getTools = typeof options.getTools === 'function' ? options.getTools : defaultGetTools
  const resolveSource =
    typeof options.resolveSource === 'function'
      ? options.resolveSource
      : () => resolveContextSource(undefined)
  const getWorkspace = typeof options.getWorkspace === 'function' ? options.getWorkspace : () => null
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

  return {
    id: 'bio-plugin-ai.assistant',
    title: 'AI 助手',
    slot: 'ai',
    order: 40,
    icon: '✦',

    mount(container) {
      const doc = container.ownerDocument ?? document
      const storageImpl = storage ?? createMemoryStorage()
      const abort = new AbortController()
      let disposed = false
      let busy = false
      let history = []
      let pendingProposal = null
      let catalog = []
      let fallbackSnapshot = null
      let commands = loadCommands()
      let recallIndex = -1
      let recallDraft = ''
      /** 最近一次上下文快照：切语言时用它重画 chips（不重新读宿主状态）。 */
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

      const form = el('form', 'bio-ai-form')
      const input = el('input', 'bio-ai-input')
      input.type = 'text'
      input.placeholder = t('ai.input-placeholder')
      input.autocomplete = 'off'
      input.setAttribute('aria-label', t('ai.input-aria'))
      const chips = el('div', 'bio-ai-chips')
      const slashHint = el('span', 'bio-ai-slash', t('ai.slash-hint'))

      /*
       * 折叠条的状态区：不展开抽屉也能看到"在跑 / 完成 / 失败 / 未读"。
       *
       * 为什么是 `<button>`：失败与未读都需要"点一下展开"，按钮天生可聚焦、
       * 可键盘触发；`type=button` 避免它在 form 里被当成提交按钮。
       * 抽屉展开时状态区仍然显示——它就是"这条命令正在做什么"的常驻指示，
       * 与抽屉里的长对话互补，不是抽屉的替代品。
       */
      const stateButton = el('button', 'bio-ai-state is-hidden')
      stateButton.type = 'button'
      stateButton.dataset['role'] = 'assistant-state'
      stateButton.setAttribute('aria-live', 'polite')
      const stateSpinner = el('span', 'bio-ai-state-spinner is-hidden')
      const stateText = el('span', 'bio-ai-state-text')
      const unreadDot = el('span', 'bio-ai-state-unread is-hidden')
      stateButton.append(stateSpinner, stateText, unreadDot)

      form.append(input, chips, slashHint, stateButton)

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
      proposalCard.append(proposalHead, proposalBody, proposalWarn, proposalEvidence, proposalActs)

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
      const drawerBody = el('div', 'bio-ai-drawer-body')
      const chatLog = el('div', 'bio-ai-chat')
      const contextPane = el('aside', 'bio-ai-ctx')
      drawerBody.append(chatLog, contextPane)
      drawer.append(drawerHead, drawerBody)

      root.append(form, proposalCard, drawer)
      container.append(root)

      const agent = createAgent({
        chat: (request) => chatImpl(request, abort.signal),
        getTools,
        onConfirm: askConfirm,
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

      const drawerOpen = () => !isHidden(drawer)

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
       * 重画折叠条状态区。
       *
       * 状态区只在"有话说"时出现：空闲且无未读时整块隐藏，保持 38px 条干净。
       */
      const renderBarState = () => {
        const visible = barKind !== 'idle' || unread
        setHidden(stateButton, !visible)
        setHidden(stateSpinner, barKind !== 'busy')
        setHidden(unreadDot, !unread)
        setHidden(stateText, barText === '')
        let className = 'bio-ai-state'
        if (barKind !== 'idle') className += ` is-${barKind}`
        if (unread) className += ' is-unread'
        stateButton.className = visible ? className : `${className} is-hidden`
        stateText.textContent = barText
        stateButton.title = barTitle === '' ? barText : barTitle
        stateButton.setAttribute(
          'aria-label',
          unread ? t('ai.state.unread') : barTitle === '' ? barText : barTitle,
        )
      }

      /**
       * 切换折叠条状态。
       *
       * 完成/失败时若抽屉正被收起，就留一个未读点（用户展开后才清除）；
       * 展开时「✓ 已完成」短暂显示后淡出，避免常驻一行状态噪声。
       */
      const setBar = (kind, text, options = {}) => {
        barKind = kind
        barText = typeof text === 'string' ? text : ''
        barTitle = typeof options.title === 'string' ? options.title : ''
        clearDoneTimer()
        unread = (kind === 'done' || kind === 'failed') && !drawerOpen()
        renderBarState()
        if (kind === 'done' && !unread) {
          doneTimer = setTimeout(() => {
            doneTimer = null
            if (barKind !== 'done' || unread) return
            barKind = 'idle'
            barText = ''
            barTitle = ''
            renderBarState()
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
        renderBarState()
      }

      /** 新内容到达且抽屉被用户收起：至少点亮未读点，不能静默。 */
      const markUnread = () => {
        if (drawerOpen() || unread) return
        unread = true
        renderBarState()
      }

      /** busy 时禁用输入框：既是视觉反馈，也堵住重复发送。 */
      const setInputBusy = (value) => {
        busy = value
        input.disabled = value
        input.setAttribute('aria-busy', value ? 'true' : 'false')
      }

      /* ────────────────────── 上下文 chip / 右栏 ────────────────────── */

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
        renderChips(context)
        renderContextPane(context)
      }

      const renderChips = (context) => {
        chips.replaceChildren()
        const add = (text, className) => {
          const chip = el('span', `bio-chip bio-ai-chip ${className ?? ''}`.trim(), text)
          chips.append(chip)
        }
        if (context.workspaceName !== undefined) add(context.workspaceName)
        if (context.selectedCount > 0) {
          add(t('ai.selected-members', { count: context.selectedCount }), 'is-accent')
        }
        add(context.unit, 'is-num')
        // 不再复述派生指纹：状态栏（`派生 <指纹>`）已经一直显示它，
        // 底栏 chip 再抄一遍只是占位置（审计条目 ⑥）。指纹仍在
        // 下方「本轮上下文」里，排障时要看得到。
        //
        // 能力缺失仍是**必须说的**：没有工具时 AI 只能对话、不能动模型，
        // 这行短提示负责"别让用户以为它没反应"。
        if (catalog.length === 0) add(t('ai.no-tools'), 'is-warn')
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
            el('p', 'bio-ai-ctx-warn', '当前 profile 没有可调用的工具：CAD 未装配 / struct 工具尚未接入。AI 不会假装能算。'),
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
        setHidden(drawer, false)
        if (barKind === 'done') {
          clearBar()
        } else if (unread) {
          unread = false
          renderBarState()
        }
        scrollChat()
      }
      const closeDrawer = () => {
        setHidden(drawer, true)
        // 收起时刚完成的「✓ 已完成」不再有意义；未读点只属于"收起之后到达的新内容"
        if (barKind === 'done') clearBar()
      }

      const showProposal = (proposal) => {
        if (proposal === null || typeof proposal !== 'object') return
        pendingProposal = proposal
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
      }

      const clearProposalCard = () => {
        pendingProposal = null
        setHidden(proposalCard, true)
        setHidden(proposalEvidence, true)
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

      /* ────────────────────── 发送 / 应用 / 取消 ────────────────────── */

      const handleEvent = (progress) => {
        if (disposed || progress === null || typeof progress !== 'object') return
        switch (progress.type) {
          case 'step':
            setStatus('思考中…')
            setBar('busy', t('ai.state.thinking'))
            break
          case 'tool':
            appendTool(progress)
            toolCount += 1
            // 工具行本身就是反馈；折叠条同步成"执行工具…"，不展开也知道在干活
            setBar('busy', t('ai.state.tool'))
            break
          case 'assistant': {
            const text = typeof progress.text === 'string' ? progress.text : ''
            if (text !== '') assistantTextSeen = true
            appendAssistant(text)
            markUnread()
            break
          }
          case 'proposal':
            showProposal(progress.proposal)
            break
          case 'confirm':
            openDrawer()
            break
          case 'no-tools':
            appendError(NO_TOOLS_TEXT)
            break
          default:
            break
        }
      }

      const handleResult = (result) => {
        if (result === null || result === undefined) return
        if (result.status === 'proposal') {
          setStatus('等待确认：模型与结果都还没变')
          setBar('waiting', t('ai.state.waiting'))
          return
        }
        if (result.status === 'no-tools') {
          setStatus('没有可调用的工具')
          if (barKind !== 'failed') setBar('failed', t('ai.state.failed'))
          return
        }
        if (Array.isArray(result.messages) && result.messages.length > 0) {
          // 下一轮只带对话（去掉系统提示词与工具过程），避免上下文越滚越大
          history = result.messages
            .filter((message) => message.role === 'user' || message.role === 'assistant')
            .map(({ role, content }) => ({ role, content: content ?? '' }))
        }
        /*
         * 模型只调工具、正文为空时的兜底完成标记。
         *
         * 这就是"发送后没反应"最常见的形状：工具行有了，模型却没说话。
         * 不伪造回复，只明确告诉用户"这轮结束了、调了几次工具"。
         */
        if (result.status === 'done' && !assistantTextSeen) {
          appendAssistant(
            toolCount > 0 ? t('ai.done.tools', { count: toolCount }) : t('ai.done.plain'),
            { marker: true },
          )
        }
        setStatus(result.status === 'limit' ? '已达到单轮工具调用上限' : '就绪')
        setBar('done', t('ai.state.done'))
      }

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
        // appendError 会把 status 设成原文；再补上"去哪里填"的完整提示（悬停可读）
        setStatus(reason)
        statusLabel.title = `${reason}\n${hint}`
        // 输入框保留原文：用户去填好 Key 回来可以直接重发
        focusInput()
      }

      const send = async () => {
        if (busy) return
        if (pendingProposal !== null) {
          await applyProposal()
          return
        }
        const text = input.value.trim()
        if (text === '') return

        // 先展开抽屉：从底部输入条发送后，用户必须立刻看到"发生了什么"。
        // busy 在探测状态之前就置位：探测期间连按 Enter 不能再起一条链路。
        openDrawer()
        setInputBusy(true)
        setBar('busy', t('ai.state.thinking'))

        try {
          // 未配置时不发无效请求（服务端会 502，用户只看到一句网络错误）
          const status = await probeStatus()
          if (status !== null && status.configured === false) {
            setInputBusy(false)
            showUnconfigured(status)
            return
          }

          pushCommand(text)
          appendUser(text)
          input.value = ''
          resetRecall()
          toolCount = 0
          assistantTextSeen = false
          setStatus('思考中…')
          refreshContext()

          try {
            const result = await agent.run(text, { history, onEvent: handleEvent })
            handleResult(result)
          } catch (error) {
            appendError(messageOf(error))
          }
        } finally {
          setInputBusy(false)
          refreshContext()
        }
      }

      const applyProposal = async () => {
        if (pendingProposal === null || busy) return
        clearProposalCard()
        setInputBusy(true)
        setStatus('执行中…')
        setBar('busy', t('ai.state.executing'))
        try {
          const result = await agent.apply()
          handleResult(result)
        } catch (error) {
          appendError(messageOf(error))
        } finally {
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
          const result = await agent.cancel()
          handleResult(result)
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
        const key = event?.key
        const target = event?.target
        const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : ''
        const inField =
          tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
        const modifier = event?.ctrlKey === true || event?.metaKey === true || event?.altKey === true

        // `/` → 聚焦输入（焦点已经在输入框里时让 `/` 正常输入）
        if (key === '/' && !modifier && !inField) {
          event.preventDefault?.()
          focusInput()
          return
        }

        // Esc：提案未决时取消；否则收起抽屉；再否则失焦输入
        if (key === 'Escape') {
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

        // Ctrl+L：展开抽屉并聚焦
        if (event?.ctrlKey === true && (key === 'l' || key === 'L')) {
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
        const key = event?.key
        if (key === 'ArrowUp' || key === 'ArrowDown') {
          // 只在"空输入框"或"当前内容还是召回出来的那条"时走历史：
          // 用户改过字之后，↑/↓ 属于正常的文本导航，不该被抢。
          const onRecalled =
            recallIndex >= 0 && input.value === commands[recallIndex]
          if (input.value !== '' && !onRecalled) return
          event.preventDefault?.()
          recall(key === 'ArrowUp' ? -1 : 1)
          return
        }
        if (key === 'Enter' && pendingProposal !== null) {
          event.preventDefault?.()
          void applyProposal()
        }
      }

      doc.addEventListener('keydown', onDocKeyDown)
      input.addEventListener('keydown', onInputKeyDown)
      input.addEventListener('input', resetRecall)

      form.addEventListener('submit', (event) => {
        event.preventDefault?.()
        if (pendingProposal !== null) {
          void applyProposal()
          return
        }
        void send()
      })

      applyButton.addEventListener('click', () => void applyProposal())
      cancelButton.addEventListener('click', () => void cancelProposal())
      evidenceButton.addEventListener('click', () => {
        setHidden(proposalEvidence, !isHidden(proposalEvidence))
      })
      closeButton.addEventListener('click', closeDrawer)
      // 状态区永远可点开：失败/未读要能"点一下就展开看原文"
      stateButton.addEventListener('click', () => {
        openDrawer()
        focusInput()
      })
      clearButton.addEventListener('click', () => {
        chatLog.replaceChildren()
        history = []
        clearBar()
        setStatus('已清空对话')
      })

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
          // 宿主没实现工作区订阅时 chip 只在挂载/轮询点刷新
        }
      }

      /** 没有数据源时退一步读 `/api/struct/state`，只为了 chip 里的派生/结果哈希。 */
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
          // 读不到快照就不显示 chip——不编造工作区/派生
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
      refreshContext()
      void loadFallbackSnapshot()
      void loadStatus()

      /**
       * 语言切换只重画**输入条**的文案：占位、`/ 指令`、chips。
       *
       * 不重新读宿主状态（`lastContext` 是最近一次快照）、不重挂面板——
       * 切语言不该触发一次工作区/选中读取。抽屉里的长文案留给 AI 插件
       * 自己的 i18n 轮次（见 messages.js 文件头）。
       */
      const unsubscribeLocale = subscribeLocale(() => {
        if (disposed) return
        input.placeholder = t('ai.input-placeholder')
        input.setAttribute('aria-label', t('ai.input-aria'))
        slashHint.textContent = t('ai.slash-hint')
        if (lastContext !== null) renderChips(lastContext)
      })

      return () => {
        disposed = true
        unsubscribeLocale()
        try {
          abort.abort()
        } catch {
          // 没有 AbortController 的环境：卸载后 async 回调会因 disposed 自行忽略
        }
        if (eventTarget !== null && typeof eventTarget.removeEventListener === 'function') {
          eventTarget.removeEventListener('bio:settings-changed', onSettingsChanged)
        }
        disposeSource()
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
        doc.removeEventListener('keydown', onDocKeyDown)
        input.removeEventListener('keydown', onInputKeyDown)
        input.removeEventListener('input', resetRecall)
        // 注入器按引用计数管理：即使本次没有真正插入（已有同 id 样式），
        // 也会接管一个引用；卸载时减计数，不会误删别的面板仍在用的样式。
        disposeStyles()
        root.remove()
      }
    },
  }
}

/** 生产面板：由 `index.js` 注册到外壳的 `ai` 槽位。 */
export const aiChatPanel = createAssistantPanel()
