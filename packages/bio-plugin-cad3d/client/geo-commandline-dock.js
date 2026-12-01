/**
 * 命令标签（P235 / P328）：底部共享 dock 里的命令历史 + 提示/选项行 + 输入。
 *
 * 与视口浮层命令行（M7/P199）的区别：
 *  - 历史**常驻**：命令回显、提示、错误、结果都进消息区（最近 100 条），
 *    不再执行成功就把回执清掉；
 *  - 当前提示/选项行可点击（chips），并给 P236 的交互命令预留
 *    `setPrompt({ text, options })` / `clearPrompt()`；
 *  - 键盘沿用 Rhino 习惯：↑↓ 历史、Tab 补全、Enter 执行、空输入 Space
 *    重复、Esc 取消/清空、Ctrl+L 清屏；
 *  - 运行中/错误徽标上报给 dock，由 dock 汇总到状态栏。
 *
 * ## P328：命令坞壳迁移
 *
 * 历史 / 提示 / chips / 输入 / 补全由 `bio-ui` 的 `CommandDock` 壳负责，本文件
 * 只剩**命令语义**：执行（`run`）、取消（`cancel`）、交互会话拦截
 * （`beforeSubmit` / `beforeEscape` / `onBackspace` / `onInput`）、写事务闸门、
 * 运行中徽标、重复命令与右侧「提示/选项」栏。
 *
 * 保留的既有契约（P235/P289/P297/P298/P301）：
 *  - 定位器：`data-role="command-dock|command-history|command-message|
 *    command-chip|command-badge|command-input-hint|command-proposals|
 *    command-vsplit"`、`[data-role="cad3d-commandline"]`、候选行的
 *    `data-role="cad3d-commandline-choice"` + `data-command-id` / `data-alias`；
 *  - 类名：`.bio-cmd-dock*`、`.bio-cad3d-commandline-*`；
 *  - 键盘：Tab 回填、点击候选执行、边打边列时 Enter 提交当前文本
 *    （不是"选候选"）、Esc 先收下拉再取消命令、空输入 Backspace 交给会话、
 *    Ctrl+L 清屏；
 *  - P302：输入框**上方**不再有提示/选项行；提示文本写在输入框下方的
 *    `command-input-hint`，可点击选项在右侧栏。
 *
 * 富候选（P328）：候选来自 3D 命令别名 / 命令 id / 标题，交给壳渲染成
 * 「别名 + 命令 id + 标题」一行；选择写回的稳定值仍是别名（`label`），
 * 与旧实现 `executeRow(row.label)` 一致。
 *
 * 纯逻辑（消息环形缓冲、徽标映射）导出可单测；DOM 部分只依赖 dock 给的
 * 容器与上下文（不 import bio-ui）。
 */

import {
  COMMANDLINE_COMPLETION_LIMIT,
  COMMANDLINE_REPEAT_EMPTY_HINT,
  createCommandHistory,
  createCompletionState,
  createRepeatState,
} from './geo-commandline.js'

/** 命令历史消息保留条数（题目要求最近 100 条）。 */
export const COMMAND_DOCK_MESSAGE_LIMIT = 100

/** 命令执行中的最短徽标显示时间：避免同步命令一闪而过，也让用户看得见。 */
export const COMMAND_DOCK_MIN_BUSY_MS = 600

/** 默认可点击选项（P236 交互命令会通过 `setPrompt` 替换成命令专属选项）。 */
export const COMMAND_DOCK_DEFAULT_OPTIONS = Object.freeze([
  { label: '? 帮助', value: '?', title: '列出命令与选项' },
  { label: 'undo', value: 'u', title: '撤销（u / undo）' },
  { label: 'redo', value: 'r', title: '重做（r / redo）' },
  { label: 'zoom', value: 'ze', title: '适应窗口（ze / zoom）' },
  { label: 'cplane', value: 'cp', title: '工作平面状态（cp / cplane）' },
  { label: 'snap', value: 'snap on', title: '开启捕捉' },
  { label: 'display', value: 'display', title: '显示模式' },
  { label: 'section', value: 'section', title: '剖切' },
  { label: 'layer', value: 'layer list', title: '图层列表' },
  { label: 'alias', value: 'alias list', title: '自定义别名' },
])

/** 命令历史消息的环形缓冲（纯逻辑，可单测）。 */
export function createCommandMessages(limit = COMMAND_DOCK_MESSAGE_LIMIT) {
  const size = Number.isInteger(limit) && limit > 0 ? limit : COMMAND_DOCK_MESSAGE_LIMIT
  let entries = []
  return {
    push(kind, text) {
      const value = typeof text === 'string' ? text : ''
      if (value.trim() === '') return [...entries]
      entries.push({ kind, text: value, at: Date.now() })
      if (entries.length > size) entries = entries.slice(entries.length - size)
      return [...entries]
    },
    entries() {
      return [...entries]
    },
    clear() {
      entries = []
    },
    get size() {
      return entries.length
    },
  }
}

/** 徽标：运行中 > 错误 > 空闲。 */
export function commandBadgeState({ running, error }) {
  if (running === true) return { kind: 'running', text: '运行中' }
  if (error === true) return { kind: 'error', text: '错误' }
  return { kind: 'idle' }
}

/** 命令消息 → 显示前缀与样式类。 */
export function commandMessagePresentation(entry) {
  const kind = entry !== null && typeof entry === 'object' ? entry.kind : ''
  if (kind === 'echo') return { className: 'is-echo', prefix: '> ' }
  if (kind === 'error') return { className: 'is-error', prefix: '✕ ' }
  if (kind === 'hint') return { className: 'is-hint', prefix: '· ' }
  if (kind === 'info') return { className: 'is-info', prefix: '✦ ' }
  return { className: 'is-result', prefix: '' }
}

/** 命令标签的样式（只使用 token；所有类名带 bio- 前缀）。 */
export const COMMAND_DOCK_STYLES = `
.bio-cmd-dock {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.bio-cmd-dock-main {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}
/* P328：左半是 bio-ui CommandDock 壳（列布局），右半仍是执行器/提示栏。 */
.bio-cmd-dock-main > .bio-ui-command-dock {
  flex: 1 1 auto;
  min-width: 0;
}
.bio-cmd-dock-history[hidden] {
  display: none;
}
.bio-cmd-dock .bio-cmd-dock-history {
  flex: 1 1 auto;
  min-width: 0;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
  background: var(--bio-field);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cmd-dock-entry {
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--bio-text);
}
.bio-cmd-dock-entry.is-echo {
  color: var(--bio-muted);
}
.bio-cmd-dock-entry.is-result {
  color: var(--bio-text-dim);
}
.bio-cmd-dock-entry.is-hint {
  color: var(--bio-muted);
}
.bio-cmd-dock-entry.is-info {
  color: var(--bio-accent-text);
}
.bio-cmd-dock-entry.is-error {
  color: var(--bio-error-text);
}
.bio-cmd-dock-vsplit {
  flex: 0 0 3px;
  cursor: ew-resize;
  background: var(--bio-line);
}
.bio-cmd-dock-vsplit:hover {
  background: var(--bio-accent-border);
}
.bio-cmd-dock-side {
  flex: none;
  min-width: 0;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
  border-left: 1px solid var(--bio-line);
  background: var(--bio-panel);
  font: var(--bio-font-ui) / 1.5 ui-sans-serif, system-ui, sans-serif;
  color: var(--bio-muted);
}
.bio-cmd-dock-side-title {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-text-dim);
  font-weight: 600;
}
.bio-cmd-dock-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-0);
}
.bio-cmd-dock-chip {
  padding: 1px 7px;
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.bio-cmd-dock-chip:hover {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}
.bio-cmd-dock-chip[aria-pressed="true"] {
  border-color: var(--bio-accent);
  color: var(--bio-accent-text);
}
.bio-cmd-dock-prompt {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-height: 24px;
  padding: 0 var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font: var(--bio-font-ui) / 1.5 ui-sans-serif, system-ui, sans-serif;
  overflow: hidden;
}
.bio-cmd-dock-prompt-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bio-text-dim);
}
.bio-cmd-dock-prompt-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  overflow: hidden;
}
.bio-cmd-dock .bio-cmd-dock-input-row {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
.bio-cmd-dock-sign {
  color: var(--bio-accent-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
/* P328：输入行/输入框来自壳（.bio-ui-command-inputrow / -input），用业务类名
 * 把 P285 的 28px 口径与旧配色接管回来（--bio-control-sm 未定义，壳的默认
 * 高度在这里不成立）。 */
.bio-cmd-dock .bio-cmd-dock-input {
  flex: 1 1 auto;
  width: 100%;
  box-sizing: border-box;
  height: var(--bio-control-ui);
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  outline: none;
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cmd-dock .bio-cmd-dock-input:focus {
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}
.bio-cmd-dock .bio-ui-command-label {
  color: var(--bio-accent-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cmd-dock-hint {
  flex: 0 0 auto;
  padding: 0 var(--bio-space-2) var(--bio-space-1);
  color: var(--bio-muted);
  /* 与 AI 合规提示同一套排版（P285：11.5px / 1.5）。 */
  font: var(--bio-font-ui) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-cmd-dock-badge {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 10.5px;
  color: var(--bio-muted);
}
.bio-cmd-dock-badge.is-running {
  color: var(--bio-accent-text);
  border-color: var(--bio-accent-border);
}
.bio-cmd-dock-badge.is-error {
  color: var(--bio-error-text);
  border-color: var(--bio-error-text);
}
.bio-cmd-dock-badge[hidden] {
  display: none;
}
/* 候选列表：浮层，不挤占历史区。旧实现挂在坞根上；壳实现挂在壳里，
 * 因此右侧「提示/选项」栏不会被候选列表盖住（P328）。
 * 高度夹在容器内：8 条富候选不会顶到标签条上被拦截点击（真机验收抓到的）。 */
.bio-cmd-dock .bio-cmd-dock-completion {
  position: absolute;
  z-index: 8;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  box-shadow: 0 4px 18px var(--bio-shadow);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cmd-dock > .bio-cmd-dock-completion {
  left: var(--bio-space-2);
  right: var(--bio-space-2);
  /* 输入行 37px + 说明行 ~21px：底边贴住输入行上沿。 */
  bottom: 58px;
  max-height: calc(100% - 66px);
}
.bio-cmd-dock-main .bio-ui-command-dock {
  position: relative;
}
.bio-cmd-dock-main .bio-ui-command-dock .bio-cmd-dock-completion {
  left: var(--bio-space-2);
  right: var(--bio-space-2);
  /* 壳里没有说明行（说明行在壳外），底边贴在输入行上沿即可。 */
  bottom: 41px;
  max-height: calc(100% - 49px);
}
.bio-cmd-dock-completion[hidden] {
  display: none;
}
.bio-cad3d-commandline-choice {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  padding: var(--bio-space-0) var(--bio-space-2);
  cursor: pointer;
  white-space: nowrap;
}
.bio-cad3d-commandline-choice:hover {
  background: var(--bio-hover);
}
.bio-cad3d-commandline-choice[aria-selected="true"] {
  background: var(--bio-sel);
}
.bio-cad3d-commandline-choice-alias {
  color: var(--bio-accent-text);
}
.bio-cad3d-commandline-choice-id {
  color: var(--bio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-cad3d-commandline-choice-title {
  color: var(--bio-text);
  overflow: hidden;
  text-overflow: ellipsis;
}
`

/** 造一个命令 dock 标签（由 `index.js` 注册到外壳的 dock）。 */
export function createCommandDockTab(doc, options = {}) {
  const run = typeof options.run === 'function' ? options.run : () => ({ ok: true, output: '', executed: true })
  const complete = typeof options.complete === 'function' ? options.complete : () => []
  const cancel = typeof options.cancel === 'function' ? options.cancel : () => false
  /**
   * 交互命令（P236）的输入接管：绘制中按 Enter 不能走“重复上一命令”，
   * 空 Enter 是“结束多段线”，Backspace 是“撤上一点”，Esc 是“取消且零写入”。
   * dock 只转发，不解释命令语义。
   */
  const beforeSubmit = typeof options.beforeSubmit === 'function' ? options.beforeSubmit : null
  const beforeEscape = typeof options.beforeEscape === 'function' ? options.beforeEscape : null
  const onBackspace = typeof options.onBackspace === 'function' ? options.onBackspace : null
  /**
   * 输入框逐字符回调（P289）：命令会话可以拿它做**输入中的预览**（例如曲面
   * 命令键入「3」时立刻把拉伸预览改成 3 m），不改变 Enter 的提交语义。
   */
  const onInputText = typeof options.onInput === 'function' ? options.onInput : null
  /** P328：宿主提供的统一命令坞壳（`api.ui.CommandDock`）；缺失时走旧实现。 */
  const platformUi = options.ui ?? null

  const messages = createCommandMessages()
  const history = createCommandHistory({ limit: 100 })
  const repeat = createRepeatState()
  /** 最近一次命令执行是否报错（徽标用）。 */
  let lastError = false
  let running = false
  let mounted = false
  let context = null
  /** 当前挂载实现（壳 / 旧实现）。 */
  let binding = null
  let customPrompt = null
  let unsubscribeMessages = null
  let busyTimer = null
  let busyStarted = 0
  /** `submitText`/`onPick` 需要同步拿回 `submitCore` 的结果。 */
  let submitOutcome = null
  let sideWidth = 240

  const setBadge = (state) => {
    binding?.setBadge(state)
    context?.updateBadge?.()
  }

  const updateRunning = (next) => {
    running = next
    context?.activity?.setRunning('command', next)
    setBadge(commandBadgeState({ running, error: lastError }))
  }

  /** 进入运行态：至少保持 `COMMAND_DOCK_MIN_BUSY_MS`，避免同步命令闪一下。 */
  const startBusy = () => {
    busyStarted = Date.now()
    if (busyTimer !== null) {
      clearTimeout(busyTimer)
      busyTimer = null
    }
    updateRunning(true)
  }

  const finishBusy = () => {
    const elapsed = Date.now() - busyStarted
    const wait = Math.max(0, COMMAND_DOCK_MIN_BUSY_MS - elapsed)
    if (wait === 0) {
      updateRunning(false)
      return
    }
    busyTimer = setTimeout(() => {
      busyTimer = null
      updateRunning(false)
    }, wait)
    // Node 测试里计时器不吊住进程
    if (typeof busyTimer?.unref === 'function') busyTimer.unref()
  }

  /** 往历史追一条：缓冲（调试快照）与当前实现（DOM）各记一份。 */
  const pushMessage = (kind, text) => {
    messages.push(kind, text)
    binding?.appendHistory(kind, text)
    return text
  }

  const echo = (text) => pushMessage('echo', text)

  const chipsOf = () => {
    if (customPrompt !== null && Array.isArray(customPrompt.options)) return customPrompt.options
    return COMMAND_DOCK_DEFAULT_OPTIONS
  }

  const chipLabel = (chip) =>
    typeof chip?.label === 'string' ? chip.label : String(chip?.value ?? '')

  function clearMessages() {
    messages.clear()
    binding?.clearHistory()
    pushMessage('hint', '命令历史已清空（Ctrl+L）。')
    binding?.renderPrompt()
  }

  const renderPrompt = () => binding?.renderPrompt()

  /** 执行收尾：写历史消息、更新重复状态、清输入。 */
  function finish(result, text) {
    const outcome = result ?? { ok: true, output: '', executed: true }
    lastError = outcome.ok === false
    if (outcome.ok === true && outcome.executed === true) repeat.mark(text)
    if (typeof outcome.output === 'string' && outcome.output.trim() !== '') {
      pushMessage(outcome.ok === false ? 'error' : 'result', outcome.output)
    }
    binding?.afterSubmit()
    const pending = outcome.pending
    if (pending !== null && typeof pending === 'object' && typeof pending.then === 'function') {
      pending
        .catch((error) => {
          lastError = true
          pushMessage('error', error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          // `finishBusy` 在最短显示时间到点后调用 `updateRunning(false)`，
          // 那里才真正把徽标切到 错误/空闲；这里不能提前清掉「运行中」。
          finishBusy()
        })
    } else {
      finishBusy()
    }
    context?.updateBadge?.()
    return outcome
  }

  /**
   * 命令提交的**唯一语义入口**（壳与旧实现共用）。
   *
   * 顺序与 P235 实现一致：交互会话拦截（含空 Enter）→ 空输入重复 → 帮助 →
   * 写事务闸门 → 执行。壳只决定"什么时候把文本交进来"。
   */
  function submitCore(raw) {
    const value = typeof raw === 'string' ? raw.trim() : ''
    // 交互命令（P236）优先接管：坐标输入、空 Enter 结束、C 闭合都由命令
    // 自己解释；返回 null 才继续走普通命令解析/重复上一命令。
    if (beforeSubmit !== null) {
      const intercepted = beforeSubmit(typeof raw === 'string' ? raw : '')
      if (intercepted !== null && intercepted !== undefined) {
        return finish(intercepted, raw)
      }
    }
    if (value === '') {
      const last = repeat.resolve('')
      if (last === null) {
        pushMessage('hint', COMMANDLINE_REPEAT_EMPTY_HINT)
        renderPrompt()
        return { ok: false, output: COMMANDLINE_REPEAT_EMPTY_HINT, executed: false }
      }
      history.push(last)
      echo(last)
      return runAndFinish(last)
    }
    const isHelp = value.startsWith('?')
    if (!isHelp) {
      const release = context?.activity?.acquireWrite?.('command')
      if (typeof context?.activity?.isWriting === 'function' && context.activity.isWriting() && release === null) {
        const message = 'AI 正在写入文档，暂不可执行命令。'
        lastError = true
        pushMessage('error', message)
        setBadge(commandBadgeState({ running: false, error: true }))
        // 壳在把文本交进来之前已经清空输入；这里请求它把草稿还回去。
        return { ok: false, output: message, executed: false, restoreDraft: true }
      }
      if (release === null && typeof context?.activity?.acquireWrite === 'function') {
        const message = '另一个写事务正在进行，暂不可执行命令。'
        lastError = true
        pushMessage('error', message)
        setBadge(commandBadgeState({ running: false, error: true }))
        return { ok: false, output: message, executed: false, restoreDraft: true }
      }
      startBusy()
      history.push(value)
      echo(value)
      const result = run(value)
      if (typeof release === 'function') {
        const pending = result?.pending
        if (pending !== null && typeof pending === 'object' && typeof pending.then === 'function') {
          pending.finally(release)
        } else {
          release()
        }
      }
      return finish(result, value)
    }
    history.push(value)
    echo(value)
    return runAndFinish(value)
  }

  function runAndFinish(text) {
    startBusy()
    const result = run(text)
    return finish(result, text)
  }

  /**
   * Esc 的统一语义：先让交互会话取消（零写入），再取消运行中的命令，
   * 最后只是清空输入。壳在候选列表开着时自己先收列表，不会走到这里。
   */
  function handleCancel() {
    if (beforeEscape !== null) {
      let handled = false
      try {
        handled = beforeEscape() === true
      } catch {
        handled = false
      }
      if (handled) {
        lastError = false
        binding?.clearInputForCancel()
        pushMessage('hint', '已取消当前命令。')
        return
      }
    }
    if (running) {
      try {
        cancel()
      } catch {
        // 取消失败不阻塞输入框恢复
      }
      updateRunning(false)
      lastError = false
      pushMessage('hint', '已取消当前命令。')
      return
    }
    binding?.clearInputForCancel()
  }

  /** 空输入 Backspace：交给选择/绘制会话；返回是否接管。 */
  function handleBackspace() {
    if (onBackspace === null) return false
    let handled = false
    try {
      handled = onBackspace() === true
    } catch {
      handled = false
    }
    if (handled) binding?.renderPrompt()
    return handled
  }

  /* ───────────────────────── 旧实现（无 CommandDock 的宿主） ───────────────────────── */

  function mountLegacy(container) {
    const root = doc.createElement('div')
    root.className = 'bio-cmd-dock'
    root.setAttribute('data-role', 'command-dock')

    const main = doc.createElement('div')
    main.className = 'bio-cmd-dock-main'
    const historyHost = doc.createElement('div')
    historyHost.className = 'bio-cmd-dock-history'
    historyHost.setAttribute('data-role', 'command-history')
    historyHost.setAttribute('role', 'log')
    historyHost.setAttribute('aria-live', 'polite')

    const vsplit = doc.createElement('div')
    vsplit.className = 'bio-cmd-dock-vsplit'
    vsplit.setAttribute('data-role', 'command-vsplit')
    vsplit.title = '拖动调整命令提示栏宽度'

    const sideHost = doc.createElement('aside')
    sideHost.className = 'bio-cmd-dock-side'
    sideHost.setAttribute('data-role', 'command-proposals')
    const sideTitle = doc.createElement('div')
    sideTitle.className = 'bio-cmd-dock-side-title'
    sideTitle.textContent = '提示 / 选项'
    sideHost.append(sideTitle)
    const chipHost = doc.createElement('div')
    chipHost.className = 'bio-cmd-dock-chips'
    sideHost.append(chipHost)

    // sideHost 的宽度由状态决定（setProperty 避免把尺寸写进类名）。
    sideHost.style.setProperty('width', `${sideWidth}px`)

    let drag = null
    const onVsMove = (event) => {
      if (drag === null) return
      const mouse = event
      const x = typeof mouse.clientX === 'number' ? mouse.clientX : drag.x
      const next = Math.max(160, Math.min(460, drag.width - (x - drag.x)))
      context?.setTabWidth?.(next)
      sideHost.style.setProperty('width', `${next}px`)
    }
    const onVsUp = () => {
      if (drag === null) return
      drag = null
      doc.removeEventListener('mousemove', onVsMove)
      doc.removeEventListener('mouseup', onVsUp)
    }
    vsplit.addEventListener('mousedown', (event) => {
      const mouse = event
      mouse.preventDefault?.()
      if (typeof mouse.clientX !== 'number') return
      drag = { x: mouse.clientX, width: typeof context?.tabWidth === 'function' ? context.tabWidth() : sideWidth }
      doc.addEventListener('mousemove', onVsMove)
      doc.addEventListener('mouseup', onVsUp)
    })

    main.append(historyHost, vsplit, sideHost)

    const inputRow = doc.createElement('div')
    inputRow.className = 'bio-cmd-dock-input-row'
    const sign = doc.createElement('span')
    sign.className = 'bio-cmd-dock-sign'
    sign.textContent = '>'
    const input = doc.createElement('input')
    input.type = 'text'
    input.className = 'bio-cmd-dock-input bio-cad3d-commandline-input'
    input.setAttribute('data-role', 'cad3d-commandline')
    input.setAttribute('aria-label', '命令行')
    input.placeholder = ''
    input.autocomplete = 'off'
    input.spellcheck = false
    const badge = doc.createElement('span')
    badge.className = 'bio-cmd-dock-badge is-idle'
    badge.setAttribute('data-role', 'command-badge')
    badge.hidden = true
    inputRow.append(sign, input, badge)
    const inputHint = doc.createElement('div')
    inputHint.className = 'bio-cmd-dock-hint'
    inputHint.setAttribute('data-role', 'command-input-hint')
    inputHint.textContent = '输入命令 / 别名 / 坐标；? 查看帮助，Space 重复上一命令'

    const list = doc.createElement('div')
    list.className = 'bio-cmd-dock-completion bio-cad3d-commandline-completion'
    list.setAttribute('data-role', 'cad3d-commandline-completion')
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', '命令候选')
    list.hidden = true

    root.append(main, list, inputRow, inputHint)
    container.append(root)

    const completion = createCompletionState({ limit: COMMANDLINE_COMPLETION_LIMIT })
    let choicePending = false
    let composing = false

    const insertText = (text) => {
      if (input === null) return
      const value = typeof text === 'string' ? text : ''
      const needsSpace = input.value !== '' && !input.value.endsWith(' ')
      input.value = `${input.value}${needsSpace ? ' ' : ''}${value}`
      input.focus?.()
      refreshCompletion()
      renderPrompt()
    }

    const defaultPrompt = () => {
      if (completion.isActive()) {
        const row = completion.current()
        if (row !== null) return `补全：${row.label} — ${row.title}（Tab 回填 / Enter 执行）`
      }
      const value = typeof input?.value === 'string' ? input.value.trim() : ''
      if (value === '') return '输入命令 / 别名 / 坐标；? 查看帮助，Space 重复上一命令'
      return `当前输入：${value}（Enter 执行，Esc 清空）`
    }

    const renderChips = (host) => {
      if (host === null) return
      host.replaceChildren()
      for (const chip of chipsOf()) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'bio-cmd-dock-chip'
        button.textContent = chipLabel(chip)
        button.title = typeof chip.title === 'string' ? chip.title : ''
        button.setAttribute('data-role', 'command-chip')
        button.setAttribute('aria-pressed', chip.active === true ? 'true' : 'false')
        button.addEventListener('mousedown', (event) => {
          event.preventDefault()
          if (typeof chip.run === 'function') {
            chip.run()
            return
          }
          const value = typeof chip.value === 'string' ? chip.value : button.textContent ?? ''
          insertText(value)
        })
        host.append(button)
      }
    }

    const renderPrompt = () => {
      const text =
        customPrompt !== null && typeof customPrompt.text === 'string' && customPrompt.text !== ''
          ? customPrompt.text
          : defaultPrompt()
      const isCustomPrompt = customPrompt !== null
      const inline = isCustomPrompt ? chipsOf() : []
      const optionText =
        inline.length === 0 ? '' : `（选项：${inline.map((chip) => chipLabel(chip)).join(' · ')}）`
      inputHint.textContent = `${text}${optionText}`
      inputHint.setAttribute('data-role', 'command-input-hint')
      renderChips(chipHost)
    }

    const renderCompletion = () => {
      const snapshot = completion.snapshot()
      list.replaceChildren()
      if (!snapshot.active) {
        list.hidden = true
        list.dataset.count = '0'
        return
      }
      snapshot.rows.forEach((row, index) => {
        const choice = doc.createElement('div')
        choice.className = 'bio-cad3d-commandline-choice'
        choice.setAttribute('data-role', 'cad3d-commandline-choice')
        choice.setAttribute('data-command-id', row.id)
        choice.setAttribute('data-alias', row.label)
        choice.setAttribute('role', 'option')
        choice.setAttribute('aria-selected', index === snapshot.index ? 'true' : 'false')
        const alias = doc.createElement('span')
        alias.className = 'bio-cad3d-commandline-choice-alias'
        alias.textContent = row.aliases.length > 0 ? row.label : '—'
        const id = doc.createElement('span')
        id.className = 'bio-cad3d-commandline-choice-id'
        id.textContent = row.id
        const title = doc.createElement('span')
        title.className = 'bio-cad3d-commandline-choice-title'
        title.textContent = row.title
        choice.append(alias, id, title)
        choice.addEventListener('mousedown', (event) => {
          event.preventDefault()
          executeRow(row)
        })
        list.append(choice)
      })
      list.hidden = false
      list.dataset.count = String(snapshot.rows.length)
    }

    const clearCompletion = () => {
      completion.clear()
      choicePending = false
      renderCompletion()
      renderPrompt()
    }

    function refreshCompletion() {
      if (composing) return
      const value = typeof input?.value === 'string' ? input.value : ''
      const trimmed = value.trim()
      if (trimmed === '' || trimmed.startsWith('?')) {
        clearCompletion()
        return
      }
      let rows = []
      try {
        rows = complete(value)
      } catch {
        rows = []
      }
      completion.set(Array.isArray(rows) ? rows : [])
      choicePending = false
      renderCompletion()
      renderPrompt()
    }

    function executeRow(row) {
      // 鼠标点候选与键盘 Enter 走**同一条**提交路径：写事务闸门、运行中徽标、
      // 历史回显都不能因为入口不同而分叉。
      const text = typeof row?.label === 'string' && row.label !== '' ? row.label : row?.id ?? ''
      if (input === null) return { ok: false, output: '', executed: false }
      input.value = text
      clearCompletion()
      choicePending = false
      return submitLegacy()
    }

    function submitLegacy() {
      const raw = typeof input?.value === 'string' ? input.value : ''
      if (completion.isActive() && choicePending) return executeRow(completion.current())
      return submitCore(raw)
    }

    function onInputKeyDown(event) {
      if (event.isComposing === true || composing) return
      const key = event.key
      if (key === 'Enter') {
        event.preventDefault()
        event.stopPropagation?.()
        submitLegacy()
        return
      }
      if (key === ' ') {
        // Rhino 习惯：空输入按 Space = 重复上一命令；正文中的空格照常输入。
        if (typeof input?.value === 'string' && input.value === '') {
          event.preventDefault()
          event.stopPropagation?.()
          submitLegacy()
        }
        return
      }
      if (key === 'Backspace' && (typeof input?.value !== 'string' || input.value === '')) {
        if (handleBackspace()) {
          event.preventDefault()
          event.stopPropagation?.()
          clearCompletion()
          renderPrompt()
          return
        }
      }
      if (key === 'Escape') {
        event.preventDefault()
        event.stopPropagation?.()
        if (completion.isActive()) {
          clearCompletion()
          return
        }
        handleCancel()
        return
      }
      if (key === 'Tab') {
        event.preventDefault()
        if (!completion.isActive()) return
        event.stopPropagation?.()
        const row = completion.current()
        if (row === null) return
        input.value = row.label !== '' ? row.label : row.id
        refreshCompletion()
        choicePending = true
        try {
          input.setSelectionRange(input.value.length, input.value.length)
        } catch {
          // 某些环境不支持 setSelectionRange
        }
        return
      }
      if ((key === 'ArrowUp' || key === 'ArrowDown') && !event.ctrlKey && !event.metaKey) {
        if (completion.isActive()) {
          event.preventDefault()
          event.stopPropagation?.()
          completion.move(key === 'ArrowUp' ? -1 : 1)
          choicePending = true
          renderCompletion()
          renderPrompt()
          return
        }
        event.preventDefault()
        event.stopPropagation?.()
        const value = key === 'ArrowUp' ? history.previous() : history.next()
        input.value = value ?? ''
        clearCompletion()
        return
      }
      if (key === 'l' && (event.ctrlKey === true || event.metaKey === true)) {
        event.preventDefault()
        clearMessages()
      }
    }

    const onInput = () => {
      if (composing) return
      choicePending = false
      lastError = false
      setBadge(commandBadgeState({ running, error: false }))
      refreshCompletion()
      if (onInputText !== null) {
        // 输入预览只是反馈：会话抛错/未激活都不能影响命令栏本身的输入。
        try {
          onInputText(typeof input?.value === 'string' ? input.value : '')
        } catch {
          // 忽略：预览失败不阻塞输入。
        }
      }
      renderPrompt()
    }

    const onCompositionStart = () => {
      composing = true
      clearCompletion()
    }
    const onCompositionEnd = () => {
      composing = false
      refreshCompletion()
    }

    input.addEventListener('keydown', onInputKeyDown)
    input.addEventListener('input', onInput)
    input.addEventListener('compositionstart', onCompositionStart)
    input.addEventListener('compositionend', onCompositionEnd)

    const appendHistory = (kind, text) => {
      const presentation = commandMessagePresentation({ kind, text })
      const row = doc.createElement('div')
      row.className = `bio-cmd-dock-entry ${presentation.className}`
      row.setAttribute('data-role', 'command-message')
      row.setAttribute('data-kind', kind)
      row.textContent = `${presentation.prefix}${text}`
      historyHost.append(row)
      while (historyHost.children.length > COMMAND_DOCK_MESSAGE_LIMIT) {
        historyHost.children[0]?.remove()
      }
      historyHost.scrollTop = historyHost.scrollHeight ?? 0
    }

    return {
      appendHistory,
      clearHistory() {
        historyHost.replaceChildren()
      },
      renderPrompt,
      setBadge(state) {
        badge.textContent = state.text ?? ''
        badge.className = `bio-cmd-dock-badge is-${state.kind}`
        badge.hidden = state.kind === 'idle'
      },
      afterSubmit() {
        if (input === null) return
        input.value = ''
        clearCompletion()
        renderPrompt()
        input.focus?.()
      },
      clearInputForCancel() {
        if (input !== null) input.value = ''
        clearCompletion()
        renderPrompt()
      },
      insertText,
      setValue(text) {
        input.value = typeof text === 'string' ? text : ''
      },
      submit() {
        return submitLegacy()
      },
      focus() {
        if (input === null) return false
        try {
          input.focus({ preventScroll: true })
        } catch {
          input.focus()
        }
        return true
      },
      dropdown() {
        return completion.snapshot()
      },
      promptSnapshot() {
        const text =
          customPrompt !== null && typeof customPrompt.text === 'string' && customPrompt.text !== ''
            ? customPrompt.text
            : defaultPrompt()
        return { custom: customPrompt, text, options: chipsOf() }
      },
      open() {
        context?.expand?.()
        context?.activate?.()
        input.focus?.()
        return true
      },
      close() {
        if (input !== null) input.value = ''
        clearCompletion()
        input?.blur?.()
        return true
      },
      isOpen() {
        return mounted && context?.isActive?.() === true && context?.isCollapsed?.() !== true
      },
      destroy() {
        input?.removeEventListener('keydown', onInputKeyDown)
        input?.removeEventListener('input', onInput)
        input?.removeEventListener('compositionstart', onCompositionStart)
        input?.removeEventListener('compositionend', onCompositionEnd)
        doc.removeEventListener('mousemove', onVsMove)
        doc.removeEventListener('mouseup', onVsUp)
        root.remove()
      },
    }
  }

  /* ───────────────────────── P328：bio-ui CommandDock 壳 ───────────────────────── */

  /**
   * 壳只接管"呈现与输入"：历史/提示/chips/输入/补全的 DOM 与键盘都由
   * `bio-ui CommandDock` 负责。这里保留 3D 自己的执行器侧栏（提示/选项 +
   * 竖分隔条）以及全部命令语义。
   */
  function mountShell(container) {
    const ownerDocument =
      container.ownerDocument ?? (typeof globalThis.document === 'object' ? globalThis.document : doc)
    // 只在宿主真的提供了命令坞壳时走到这里；否则调用方走旧实现。
    const CommandDock = platformUi.CommandDock

    const root = doc.createElement('div')
    root.className = 'bio-cmd-dock'
    root.setAttribute('data-role', 'command-dock')
    const main = doc.createElement('div')
    main.className = 'bio-cmd-dock-main'
    const vsplit = doc.createElement('div')
    vsplit.className = 'bio-cmd-dock-vsplit'
    vsplit.setAttribute('data-role', 'command-vsplit')
    vsplit.title = '拖动调整命令提示栏宽度'
    const sideHost = doc.createElement('aside')
    sideHost.className = 'bio-cmd-dock-side'
    sideHost.setAttribute('data-role', 'command-proposals')
    const sideTitle = doc.createElement('div')
    sideTitle.className = 'bio-cmd-dock-side-title'
    sideTitle.textContent = '提示 / 选项'
    const chipHost = doc.createElement('div')
    chipHost.className = 'bio-cmd-dock-chips'
    sideHost.append(sideTitle, chipHost)
    sideHost.style.setProperty('width', `${sideWidth}px`)

    const hint = doc.createElement('div')
    hint.className = 'bio-cmd-dock-hint'
    hint.setAttribute('data-role', 'command-input-hint')

    let drag = null
    const onVsMove = (event) => {
      if (drag === null) return
      const x = typeof event.clientX === 'number' ? event.clientX : drag.x
      const next = Math.max(160, Math.min(460, drag.width - (x - drag.x)))
      context?.setTabWidth?.(next)
      sideHost.style.setProperty('width', `${next}px`)
    }
    const onVsUp = () => {
      if (drag === null) return
      drag = null
      doc.removeEventListener('mousemove', onVsMove)
      doc.removeEventListener('mouseup', onVsUp)
    }
    vsplit.addEventListener('mousedown', (event) => {
      event.preventDefault?.()
      if (typeof event.clientX !== 'number') return
      drag = {
        x: event.clientX,
        width: typeof context?.tabWidth === 'function' ? context.tabWidth() : sideWidth,
      }
      doc.addEventListener('mousemove', onVsMove)
      doc.addEventListener('mouseup', onVsUp)
    })

    const toCandidates = (text) => {
      let rows = []
      try {
        rows = complete(text)
      } catch {
        rows = []
      }
      return (Array.isArray(rows) ? rows : []).map((row) => ({
        value:
          typeof row?.label === 'string' && row.label !== ''
            ? row.label
            : typeof row?.id === 'string'
              ? row.id
              : '',
        ...(typeof row?.label === 'string' && row.label !== '' ? { label: row.label } : {}),
        ...(typeof row?.title === 'string' && row.title !== '' ? { title: row.title } : {}),
        ...(Array.isArray(row?.aliases) && row.aliases.length > 0 ? { aliases: row.aliases } : {}),
        ...(typeof row?.id === 'string' && row.id !== '' ? { id: row.id } : {}),
        kind: 'command',
      }))
    }

    const dock = CommandDock(
      {
        ariaLabel: '命令行',
        label: '>',
        // 键位提示由下方 `command-input-hint` 承担，输入行内不再重复一行。
        hint: '',
        placeholder: '',
        historyLimit: COMMAND_DOCK_MESSAGE_LIMIT,
        recallKinds: ['echo'],
        submitOnSpace: true,
        entryClassName: 'bio-cmd-dock-entry',
        completion: (text) => toCandidates(text),
        completionOnInput: true,
        optionDataRole: 'cad3d-commandline-choice',
        chipDataRole: 'command-chip',
        promptTarget: hint,
        chipsHost: chipHost,
        onSubmit: (text) => {
          const outcome = submitCore(text)
          submitOutcome = outcome
          if (outcome !== null && typeof outcome === 'object' && outcome.restoreDraft === true) {
            dock.setValue(text)
          }
        },
        onCancel: () => handleCancel(),
        onPick: (candidate) => {
          submitOutcome = submitCore(
            candidate !== null && typeof candidate === 'object' ? candidate.value : '',
          )
        },
        onBackspace: () => handleBackspace(),
        onClearHistory: () => clearMessages(),
      },
      { doc: ownerDocument },
    )

    // 既有定位器/类名（P235/P285/P289/P297/P298/P301）继续成立。
    dock.element.classList.add('bio-cmd-dock-shell')
    dock.historyElement.classList.add('bio-cmd-dock-history')
    dock.historyElement.setAttribute('data-role', 'command-history')
    dock.input.classList.add('bio-cmd-dock-input', 'bio-cad3d-commandline-input')
    dock.input.setAttribute('data-role', 'cad3d-commandline')
    dock.input.setAttribute('aria-label', '命令行')
    dock.inputRow.classList.add('bio-cmd-dock-input-row')
    dock.completionElement.classList.add(
      'bio-cmd-dock-completion',
      'bio-cad3d-commandline-completion',
    )
    dock.completionElement.setAttribute('data-role', 'cad3d-commandline-completion')
    dock.completionElement.setAttribute('aria-label', '命令候选')

    const badge = doc.createElement('span')
    badge.className = 'bio-cmd-dock-badge is-idle'
    badge.setAttribute('data-role', 'command-badge')
    badge.hidden = true
    dock.inputRow.append(badge)

    main.append(dock.element, vsplit, sideHost)
    root.append(main, hint)
    container.append(root)

    let composing = false
    const onPreview = () => {
      if (composing) return
      lastError = false
      setBadge(commandBadgeState({ running, error: false }))
      if (onInputText !== null) {
        try {
          onInputText(dock.value)
        } catch {
          // 忽略：预览失败不阻塞输入。
        }
      }
      renderPrompt()
    }
    const onCompositionStart = () => {
      composing = true
    }
    const onCompositionEnd = () => {
      composing = false
      renderShellCompletion()
      renderPrompt()
    }
    dock.input.addEventListener('input', onPreview)
    dock.input.addEventListener('compositionstart', onCompositionStart)
    dock.input.addEventListener('compositionend', onCompositionEnd)

    function defaultPrompt() {
      const state = dock.completionState()
      if (state.open && state.candidates.length > 0) {
        const row = state.candidates[state.index]
        if (row !== undefined) {
          const alias = typeof row.label === 'string' && row.label !== '' ? row.label : row.value
          return `补全：${alias} — ${row.title ?? ''}（Tab 回填 / Enter 执行）`
        }
      }
      const value = dock.value.trim()
      if (value === '') return '输入命令 / 别名 / 坐标；? 查看帮助，Space 重复上一命令'
      return `当前输入：${value}（Enter 执行，Esc 清空）`
    }

    function renderPrompt() {
      const isCustomPrompt = customPrompt !== null
      const text =
        isCustomPrompt && typeof customPrompt.text === 'string' && customPrompt.text !== ''
          ? customPrompt.text
          : defaultPrompt()
      const inline = isCustomPrompt ? chipsOf() : []
      const optionText =
        inline.length === 0 ? '' : `（选项：${inline.map((chip) => chipLabel(chip)).join(' · ')}）`
      dock.setPrompt({
        text: `${text}${optionText}`,
        active: true,
        chips: chipsOf().map((chip) => ({
          label: chipLabel(chip),
          title: typeof chip.title === 'string' ? chip.title : '',
          action: typeof chip.value === 'string' ? chip.value : chipLabel(chip),
          pressed: chip.active === true,
          className: 'bio-cmd-dock-chip',
          onClick: (action) => {
            if (typeof chip.run === 'function') {
              chip.run()
              return
            }
            insertShellText(action ?? chipLabel(chip))
          },
        })),
      })
    }

    function renderShellCompletion() {
      dock.setCompletions(toCandidates(dock.value))
    }

    function insertShellText(text) {
      const value = typeof text === 'string' ? text : ''
      const current = dock.value
      const needsSpace = current !== '' && !current.endsWith(' ')
      dock.setValue(`${current}${needsSpace ? ' ' : ''}${value}`)
      dock.focus()
      renderShellCompletion()
      renderPrompt()
    }

    return {
      appendHistory(kind, text) {
        dock.appendHistory({ kind, text })
      },
      clearHistory() {
        dock.clearHistory()
      },
      renderPrompt,
      setBadge(state) {
        badge.textContent = state.text ?? ''
        badge.className = `bio-cmd-dock-badge is-${state.kind}`
        badge.hidden = state.kind === 'idle'
      },
      afterSubmit() {
        dock.setValue('')
        renderPrompt()
        dock.focus()
      },
      clearInputForCancel() {
        dock.setValue('')
        renderPrompt()
      },
      insertText(text) {
        insertShellText(text)
      },
      setValue(text) {
        dock.setValue(typeof text === 'string' ? text : '')
      },
      submit() {
        dock.submit()
      },
      focus() {
        dock.focus()
        return true
      },
      dropdown() {
        const state = dock.completionState()
        return {
          active: state.open,
          index: state.index,
          limit: COMMANDLINE_COMPLETION_LIMIT,
          rows: state.candidates.map((candidate) => ({
            id: candidate.id ?? candidate.value,
            title: candidate.title ?? '',
            aliases: [...(candidate.aliases ?? [])],
            label: candidate.label ?? candidate.value,
            score: 0,
          })),
        }
      },
      promptSnapshot() {
        const text =
          customPrompt !== null && typeof customPrompt.text === 'string' && customPrompt.text !== ''
            ? customPrompt.text
            : defaultPrompt()
        return { custom: customPrompt, text, options: chipsOf() }
      },
      open() {
        context?.expand?.()
        context?.activate?.()
        dock.focus()
        return true
      },
      close() {
        dock.setValue('')
        dock.closeCompletions()
        dock.input.blur()
        return true
      },
      isOpen() {
        return mounted && context?.isActive?.() === true && context?.isCollapsed?.() !== true
      },
      destroy() {
        dock.input.removeEventListener('input', onPreview)
        dock.input.removeEventListener('compositionstart', onCompositionStart)
        dock.input.removeEventListener('compositionend', onCompositionEnd)
        doc.removeEventListener('mousemove', onVsMove)
        doc.removeEventListener('mouseup', onVsUp)
        dock.destroy()
      },
    }
  }

  const tab = {
    id: 'bio-plugin-cad3d.commandline',
    key: 'command',
    title: '命令',
    icon: '>',
    order: 10,
    focusOnTyping: true,

    mount(container, dockContext) {
      context = dockContext
      mounted = true
      sideWidth = typeof dockContext?.tabWidth === 'function' ? dockContext.tabWidth() : 240
      binding =
        typeof platformUi?.CommandDock === 'function'
          ? mountShell(container)
          : mountLegacy(container)
      // 挂载前可能有消息（面板比命令晚挂）：先补齐，再给一条就绪提示。
      for (const entry of messages.entries()) binding.appendHistory(entry.kind, entry.text)
      binding.renderPrompt()
      unsubscribeMessages = dockContext?.activity?.subscribeCommandMessages?.((message) => {
        pushMessage(message.kind, message.text)
      })
      pushMessage(
        'hint',
        '底部共享命令栏已就绪：输入 ? 查看命令；Enter 执行，空格重复，Ctrl+L 清屏。',
      )

      return () => {
        if (typeof unsubscribeMessages === 'function') unsubscribeMessages()
        unsubscribeMessages = null
        binding?.destroy()
        binding = null
        mounted = false
        context = null
      }
    },

    focus() {
      if (!mounted) return false
      return binding?.focus() ?? false
    },

    typeText(text) {
      if (!mounted) return
      if (typeof text !== 'string' || text === '') return
      binding?.insertText(text)
    },

    badge() {
      return commandBadgeState({ running, error: lastError })
    },

    /* ── 验收/命令层可用的控制面 ───────────────────────────── */

    open() {
      if (!mounted) return false
      return binding?.open() ?? false
    },

    close() {
      if (!mounted) return true
      return binding?.close() ?? true
    },

    isOpen() {
      return mounted && binding?.isOpen() === true
    },

    submitText(text) {
      if (!mounted || binding === null) {
        return { ok: false, output: '命令栏尚未挂载。', executed: false }
      }
      submitOutcome = null
      binding.setValue(typeof text === 'string' ? text : '')
      binding.submit()
      return submitOutcome ?? { ok: false, output: '命令栏尚未挂载。', executed: false }
    },

    insertText(value) {
      binding?.insertText(value)
    },

    history() {
      return history.entries()
    },

    lastCommand() {
      return repeat.last()
    },

    /**
     * 记录“上一命令”（C4）：功能区的按钮不经过命令栏的 submit，但 Rhino/AutoCAD
     * 的 Space/空 Enter 重复的是“上一条命令”，不分入口。index.js 在每个命令
     * run 前调用它，视口 Space 才有可重复的对象。
     */
    markLastCommand(text) {
      return repeat.mark(typeof text === 'string' ? text : '')
    },

    /** 重复上一命令（C4 视口 Space）：走同一条 submit 路径（写事务闸门/历史/徽标）。 */
    repeatLastCommand() {
      if (!mounted || binding === null) {
        return { ok: false, output: '命令栏尚未挂载。', close: false, executed: false }
      }
      const last = repeat.last()
      if (last === null || last === '') {
        pushMessage('hint', COMMANDLINE_REPEAT_EMPTY_HINT)
        renderPrompt()
        return {
          ok: false,
          output: COMMANDLINE_REPEAT_EMPTY_HINT,
          close: false,
          executed: false,
        }
      }
      return this.submitText(last)
    },

    /**
     * 往命令历史追加一条消息（C4：选择阶段进入/推进/忽略/重选/撤回/完成/取消）。
     * 与 AI 结果摘要共用同一份历史区，入口不同但记录一条不漏。
     */
    appendMessage(kind, text) {
      const value = typeof text === 'string' ? text.trim() : ''
      if (value === '') return false
      pushMessage(typeof kind === 'string' && kind !== '' ? kind : 'hint', value)
      renderPrompt()
      return true
    },

    dropdown() {
      return (
        binding?.dropdown() ?? {
          active: false,
          index: 0,
          limit: COMMANDLINE_COMPLETION_LIMIT,
          rows: [],
        }
      )
    },

    messages() {
      return messages.entries()
    },

    clearMessages,

    /** P236 预留：设置当前提示行与可点击选项。 */
    setPrompt(next) {
      if (next === null || typeof next !== 'object') {
        customPrompt = null
      } else {
        customPrompt = {
          text: typeof next.text === 'string' ? next.text : '',
          options: Array.isArray(next.options) ? next.options : [],
        }
      }
      renderPrompt()
    },

    clearPrompt() {
      customPrompt = null
      renderPrompt()
    },

    /** 文档引用变了：把共享版本 +1（AI 提案应用前做失效校验）。 */
    noteDocumentChange() {
      context?.activity?.noteDocumentChange?.()
    },

    /** 当前提示/选项数据（验收与 P236 调试）。 */
    prompt() {
      return (
        binding?.promptSnapshot() ?? {
          custom: customPrompt,
          text: '',
          options: chipsOf(),
        }
      )
    },

    dispose() {
      if (typeof unsubscribeMessages === 'function') unsubscribeMessages()
      unsubscribeMessages = null
      if (busyTimer !== null) {
        clearTimeout(busyTimer)
        busyTimer = null
      }
    },
  }

  return tab
}
