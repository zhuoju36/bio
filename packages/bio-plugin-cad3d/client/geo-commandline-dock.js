/**
 * 命令标签（P235）：底部共享 dock 里的命令历史 + 提示/选项行 + 输入。
 *
 * 与视口浮层命令行（M7/P199）的区别：
 *  - 历史**常驻**：命令回显、提示、错误、结果都进消息区（最近 100 条），
 *    不再执行成功就把回执清掉；
 *  - 当前提示/选项行可点击（chips），并给 P236 的交互命令预留
 *    `setPrompt({ text, options })` / `clearPrompt()`；
 *  - 键盘沿用 Rhino 习惯：↑/↓ 历史、Tab 补全、Enter 执行、空输入 Space
 *    重复、Esc 取消/清空、Ctrl+L 清屏、F2 展开；
 *  - 运行中/错误徽标上报给 dock，由 dock 汇总到状态栏。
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
.bio-cmd-dock-history[hidden] {
  display: none;
}
.bio-cmd-dock-history {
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
.bio-cmd-dock-input-row {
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
.bio-cmd-dock-input {
  flex: 1 1 auto;
  width: 100%;
  box-sizing: border-box;
  /* P285：与 AI 输入框同一档——11.5px / 1.6、28px 可见高度。
   * border-box 让量到的 rect 就是 28px（含 1px 边框）。 */
  height: var(--bio-control-ui);
  padding: 0 7px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  outline: none;
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cmd-dock-input:focus {
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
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
.bio-cmd-dock-completion {
  position: absolute;
  left: var(--bio-space-2);
  right: var(--bio-space-2);
  bottom: 52px;
  z-index: 8;
  max-height: 40vh;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  box-shadow: 0 4px 18px var(--bio-shadow);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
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

  const messages = createCommandMessages()
  const history = createCommandHistory({ limit: 100 })
  const repeat = createRepeatState()
  const completion = createCompletionState({ limit: COMMANDLINE_COMPLETION_LIMIT })
  /** 最近一次命令执行是否报错（徽标用）。 */
  let lastError = false
  let running = false
  let mounted = false
  let context = null
  let root = null
  let historyHost = null
  let sideHost = null
  let input = null
  let list = null
  let promptText = null
  let promptChips = null
  let badge = null
  let choicePending = false
  let composing = false
  let customPrompt = null
  let unsubscribeMessages = null
  let busyTimer = null
  let busyStarted = 0
  let sideWidth = 240

  const setBadge = (state) => {
    if (badge === null) return
    badge.textContent = state.text ?? ''
    badge.className = `bio-cmd-dock-badge is-${state.kind}`
    badge.hidden = state.kind === 'idle'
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

  const renderMessages = () => {
    if (historyHost === null) return
    historyHost.replaceChildren()
    for (const entry of messages.entries()) {
      const row = doc.createElement('div')
      const presentation = commandMessagePresentation(entry)
      row.className = `bio-cmd-dock-entry ${presentation.className}`
      row.setAttribute('data-role', 'command-message')
      row.setAttribute('data-kind', entry.kind)
      row.textContent = `${presentation.prefix}${entry.text}`
      historyHost.append(row)
    }
    historyHost.scrollTop = historyHost.scrollHeight ?? 0
  }

  const pushMessage = (kind, text) => {
    messages.push(kind, text)
    renderMessages()
    return text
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

  const chipsOf = () => {
    if (customPrompt !== null && Array.isArray(customPrompt.options)) return customPrompt.options
    return COMMAND_DOCK_DEFAULT_OPTIONS
  }

  const renderChips = (host) => {
    if (host === null) return
    host.replaceChildren()
    for (const chip of chipsOf()) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'bio-cmd-dock-chip'
      button.textContent = typeof chip.label === 'string' ? chip.label : String(chip.value ?? '')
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
    // 默认说明已经移到输入框下方；上方这行只在命令自定义提示（P236 选项）时
    // 显示，避免与下方说明重复。默认 chips 仍保留，方便点击常用选项。
    if (promptText !== null) {
      promptText.textContent = text
      promptText.hidden = !isCustomPrompt
    }
    if (prompt !== null) prompt.hidden = false
    if (promptChips !== null) {
      // 行内 chips：命令自己声明的选项优先（P236 交互命令），否则给最常用的
      // 几条默认选项——提示/选项行在空输入时也"点得动"，不是一段静态说明。
      promptChips.replaceChildren()
      const inline = customPrompt !== null && Array.isArray(customPrompt.options)
        ? customPrompt.options
        : COMMAND_DOCK_DEFAULT_OPTIONS.slice(0, 5)
      for (const chip of inline) {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'bio-cmd-dock-chip'
        button.textContent = typeof chip.label === 'string' ? chip.label : String(chip.value ?? '')
        button.title = typeof chip.title === 'string' ? chip.title : ''
        button.setAttribute('data-role', 'command-prompt-chip')
        button.setAttribute('aria-pressed', chip.active === true ? 'true' : 'false')
        button.addEventListener('mousedown', (event) => {
          event.preventDefault()
          if (typeof chip.run === 'function') chip.run()
          else insertText(typeof chip.value === 'string' ? chip.value : button.textContent ?? '')
        })
        promptChips.append(button)
      }
    }
    if (sideHost !== null) renderChips(sideHost)
  }

  const renderCompletion = () => {
    if (list === null) return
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

  const refreshCompletion = () => {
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

  const insertText = (text) => {
    if (input === null) return
    const value = typeof text === 'string' ? text : ''
    const needsSpace = input.value !== '' && !input.value.endsWith(' ')
    input.value = `${input.value}${needsSpace ? ' ' : ''}${value}`
    input.focus?.()
    refreshCompletion()
    renderPrompt()
  }

  const echo = (text) => pushMessage('echo', text)

  function executeRow(row) {
    // 鼠标点候选与键盘 Enter 走**同一条**提交路径：写事务闸门、运行中徽标、
    // 历史回显都不能因为入口不同而分叉。
    const text = typeof row.label === 'string' && row.label !== '' ? row.label : row.id
    if (input === null) return { ok: false, output: '', executed: false }
    input.value = text
    clearCompletion()
    choicePending = false
    return submit()
  }

  /** 执行收尾：写历史消息、更新重复状态、清输入。 */
  function finish(result, text) {
    const outcome = result ?? { ok: true, output: '', executed: true }
    lastError = outcome.ok === false
    if (outcome.ok === true && outcome.executed === true) repeat.mark(text)
    if (typeof outcome.output === 'string' && outcome.output.trim() !== '') {
      pushMessage(outcome.ok === false ? 'error' : 'result', outcome.output)
    }
    input.value = ''
    clearCompletion()
    renderPrompt()
    input.focus?.()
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

  /** 空输入重复上一命令；有输入按普通命令解析。 */
  function submit() {
    const raw = typeof input?.value === 'string' ? input.value : ''
    const value = raw.trim()
    if (completion.isActive() && choicePending) {
      return executeRow(completion.current())
    }
    // 交互命令（P236）优先接管：坐标输入、空 Enter 结束、C 闭合都由命令
    // 自己解释；返回 null 才继续走普通命令解析/重复上一命令。
    if (beforeSubmit !== null) {
      const intercepted = beforeSubmit(raw)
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
        return { ok: false, output: message, executed: false }
      }
      if (release === null && typeof context?.activity?.acquireWrite === 'function') {
        const message = '另一个写事务正在进行，暂不可执行命令。'
        lastError = true
        pushMessage('error', message)
        setBadge(commandBadgeState({ running: false, error: true }))
        return { ok: false, output: message, executed: false }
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

  function onInputKeyDown(event) {
    if (event.isComposing === true || composing) return
    const key = event.key
    if (key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      submit()
      return
    }
    if (key === ' ') {
      // Rhino 习惯：空输入按 Space = 重复上一命令；正文中的空格照常输入。
      if (typeof input?.value === 'string' && input.value === '') {
        event.preventDefault()
        event.stopPropagation()
        submit()
      }
      return
    }
    if (
      key === 'Backspace' &&
      onBackspace !== null &&
      (typeof input?.value !== 'string' || input.value === '')
    ) {
      // 交互绘制（P236）：空输入 Backspace = 撤上一点，不删命令历史。
      let handled = false
      try {
        handled = onBackspace() === true
      } catch {
        handled = false
      }
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
        clearCompletion()
        renderPrompt()
        return
      }
    }
    if (key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (completion.isActive()) {
        clearCompletion()
        return
      }
      if (beforeEscape !== null) {
        // 交互绘制（P236）：Esc 取消且零写入；是否真的取消了由命令层判断。
        let handled = false
        try {
          handled = beforeEscape() === true
        } catch {
          handled = false
        }
        if (handled) {
          input.value = ''
          lastError = false
          clearCompletion()
          renderPrompt()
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
      input.value = ''
      clearCompletion()
      renderPrompt()
      return
    }
    if (key === 'Tab') {
      event.preventDefault()
      if (!completion.isActive()) return
      event.stopPropagation()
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
        event.stopPropagation()
        completion.move(key === 'ArrowUp' ? -1 : 1)
        choicePending = true
        renderCompletion()
        renderPrompt()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const value = key === 'ArrowUp' ? history.previous() : history.next()
      input.value = value ?? ''
      clearCompletion()
      return
    }
    if (key === 'l' && (event.ctrlKey === true || event.metaKey === true)) {
      event.preventDefault()
      clearMessages()
      return
    }
    if (key === 'F2') {
      event.preventDefault()
      context?.toggleMaximized?.()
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

  function clearMessages() {
    messages.clear()
    renderMessages()
    pushMessage('hint', '命令历史已清空（Ctrl+L）。')
  }

  const handleBuiltinChip = (value) => {
    insertText(value)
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
      sideWidth = dockContext.tabWidth()
      root = doc.createElement('div')
      root.className = 'bio-cmd-dock'
      root.setAttribute('data-role', 'command-dock')

      const main = doc.createElement('div')
      main.className = 'bio-cmd-dock-main'
      historyHost = doc.createElement('div')
      historyHost.className = 'bio-cmd-dock-history'
      historyHost.setAttribute('data-role', 'command-history')
      historyHost.setAttribute('role', 'log')
      historyHost.setAttribute('aria-live', 'polite')

      const vsplit = doc.createElement('div')
      vsplit.className = 'bio-cmd-dock-vsplit'
      vsplit.setAttribute('data-role', 'command-vsplit')
      vsplit.title = '拖动调整命令提示栏宽度'

      sideHost = doc.createElement('aside')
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
      const onMove = (event) => {
        if (drag === null) return
        const mouse = event
        const x = typeof mouse.clientX === 'number' ? mouse.clientX : drag.x
        const next = Math.max(
          160,
          Math.min(460, drag.width - (x - drag.x)),
        )
        dockContext.setTabWidth(next)
        sideHost.style.setProperty('width', `${next}px`)
      }
      const onUp = () => {
        if (drag === null) return
        drag = null
        doc.removeEventListener('mousemove', onMove)
        doc.removeEventListener('mouseup', onUp)
      }
      vsplit.addEventListener('mousedown', (event) => {
        const mouse = event
        mouse.preventDefault?.()
        if (typeof mouse.clientX !== 'number') return
        drag = { x: mouse.clientX, width: dockContext.tabWidth() }
        doc.addEventListener('mousemove', onMove)
        doc.addEventListener('mouseup', onUp)
      })

      main.append(historyHost, vsplit, sideHost)

      const prompt = doc.createElement('div')
      prompt.className = 'bio-cmd-dock-prompt'
      prompt.setAttribute('data-role', 'command-prompt')
      promptText = doc.createElement('span')
      promptText.className = 'bio-cmd-dock-prompt-text'
      promptText.setAttribute('data-role', 'command-prompt-text')
      promptChips = doc.createElement('span')
      promptChips.className = 'bio-cmd-dock-prompt-chips'
      promptChips.setAttribute('data-role', 'command-prompt-chips')
      const historyToggle = doc.createElement('button')
      historyToggle.type = 'button'
      historyToggle.className = 'bio-cmd-dock-chip'
      historyToggle.setAttribute('data-role', 'command-history-toggle')
      historyToggle.textContent = '历史 ▾'
      historyToggle.title = '折叠/展开命令历史消息区'
      historyToggle.addEventListener('click', () => {
        const collapsed = !historyHost.hidden
        historyHost.hidden = collapsed
        historyToggle.textContent = collapsed ? '历史 ▸' : '历史 ▾'
        historyToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
      })
      // 历史折叠按钮随默认提示行一起隐藏；历史区本身仍可滚动。
      historyToggle.hidden = true
      prompt.append(promptText, promptChips, historyToggle)

      const inputRow = doc.createElement('div')
      inputRow.className = 'bio-cmd-dock-input-row'
      const sign = doc.createElement('span')
      sign.className = 'bio-cmd-dock-sign'
      sign.textContent = '>'
      input = doc.createElement('input')
      input.type = 'text'
      input.className = 'bio-cmd-dock-input bio-cad3d-commandline-input'
      input.setAttribute('data-role', 'cad3d-commandline')
      input.setAttribute('aria-label', '命令行')
      input.placeholder = ''
      input.autocomplete = 'off'
      input.spellcheck = false
      badge = doc.createElement('span')
      badge.className = 'bio-cmd-dock-badge is-idle'
      badge.setAttribute('data-role', 'command-badge')
      badge.hidden = true
      inputRow.append(sign, input, badge)
      const inputHint = doc.createElement('div')
      inputHint.className = 'bio-cmd-dock-hint'
      inputHint.setAttribute('data-role', 'command-input-hint')
      inputHint.textContent = '输入命令 / 别名 / 坐标；? 查看帮助，Space 重复上一命令'

      list = doc.createElement('div')
      list.className = 'bio-cmd-dock-completion bio-cad3d-commandline-completion'
      list.setAttribute('data-role', 'cad3d-commandline-completion')
      list.setAttribute('role', 'listbox')
      list.setAttribute('aria-label', '命令候选')
      list.hidden = true

      root.append(main, prompt, list, inputRow, inputHint)
      container.append(root)

      input.addEventListener('keydown', onInputKeyDown)
      input.addEventListener('input', onInput)
      input.addEventListener('compositionstart', onCompositionStart)
      input.addEventListener('compositionend', onCompositionEnd)

      unsubscribeMessages = dockContext.activity?.subscribeCommandMessages?.((message) => {
        pushMessage(message.kind, message.text)
      })

      renderMessages()
      renderPrompt()
      pushMessage('hint', '底部共享命令栏已就绪：输入 ? 查看命令；Enter 执行，空格重复，Ctrl+L 清屏，F2 展开。')

      return () => {
        input?.removeEventListener('keydown', onInputKeyDown)
        input?.removeEventListener('input', onInput)
        input?.removeEventListener('compositionstart', onCompositionStart)
        input?.removeEventListener('compositionend', onCompositionEnd)
        doc.removeEventListener('mousemove', onMove)
        doc.removeEventListener('mouseup', onUp)
        if (typeof unsubscribeMessages === 'function') unsubscribeMessages()
        unsubscribeMessages = null
        root?.remove()
        root = null
        input = null
        list = null
        historyHost = null
        sideHost = null
        promptText = null
        promptChips = null
        badge = null
        mounted = false
        context = null
      }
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

    typeText(text) {
      if (input === null) return
      if (typeof text !== 'string' || text === '') return
      insertText(text)
    },

    badge() {
      return commandBadgeState({ running, error: lastError })
    },

    /* ── 验收/命令层可用的控制面 ───────────────────────────── */

    open() {
      if (!mounted) return false
      context?.expand?.()
      context?.activate?.()
      input?.focus?.()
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

    submitText(text) {
      if (input === null) return { ok: false, output: '命令栏尚未挂载。', executed: false }
      input.value = typeof text === 'string' ? text : ''
      return submit()
    },

    insertText(value) {
      insertText(value)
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
      if (input === null) {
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
      input.value = last
      return submit()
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
      return completion.snapshot()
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
      return { custom: customPrompt, text: promptText?.textContent ?? '', options: chipsOf() }
    },

    dispose() {
      if (typeof unsubscribeMessages === 'function') unsubscribeMessages()
      if (busyTimer !== null) {
        clearTimeout(busyTimer)
        busyTimer = null
      }
    },
  }

  return tab
}
