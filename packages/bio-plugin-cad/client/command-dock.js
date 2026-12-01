/**
 * 底部共享 dock 的「命令」标签（P314）。
 *
 * 复用 3D（`bio-plugin-cad3d/client/geo-commandline-dock.js`）已经验证过的
 * 交互模型，但**不复制它的实现**：2D 图纸的命令会话更小（点序 + 文字），
 * 这里只保留真正用得上的部分：
 *
 *  - 历史常驻（最近 100 条，回显/提示/错误/结果四色）；
 *  - 当前命令的**逐步提示**行：按点序显示"指定起点 / 指定下一点"，
 *    并带「完成 / 取消」chips（AutoCAD 的 Enter / Esc）；
 *  - 输入行：命令别名、坐标（`x,y`、`@dx,dy`）、文字内容；
 *  - 键盘：↑/↓ 历史、Tab 补全、Enter 执行、Esc 取消/清空、Ctrl+L 清屏；
 *  - 视口里敲普通字符 → 自动切到本标签并写入（与 3D 的 dock 一致）。
 *
 * 与视口的分工：视口是**唯一的状态源**（工具、点序、提示、消息都在它那里），
 * 本标签只负责显示与输入转发。两者用 window 事件解耦：
 *
 *  - `bio:draft-command-message`：追加一条历史；
 *  - `bio:draft-command-prompt`：当前命令提示（active=false 时收起）；
 *  - `bio:draft-typing`：视口收到普通字符，交给本标签。
 *
 * 这样换工作区重挂视口时，dock 标签不需要重新接线（事件在 window 上）。
 */

import { completionCandidates, createCommandHistory } from './command-line.js'

/** 命令标签的 id/key（`id` 走插件命名空间，`key` 是 dock 的稳定持久化键）。 */
export const CAD_COMMAND_DOCK_ID = 'bio-plugin-cad.command'
export const CAD_COMMAND_DOCK_KEY = 'command'

/** 命令标签的样式（只使用 token）。 */
export const CAD_COMMAND_DOCK_STYLES = `
.bio-cad-cmd {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-field);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cad-cmd-history {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
}
.bio-cad-cmd-entry {
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--bio-text);
}
.bio-cad-cmd-entry.is-echo {
  color: var(--bio-muted);
}
.bio-cad-cmd-entry.is-result {
  color: var(--bio-text-dim);
}
.bio-cad-cmd-entry.is-hint {
  color: var(--bio-muted);
}
.bio-cad-cmd-entry.is-info {
  color: var(--bio-accent-text);
}
.bio-cad-cmd-entry.is-error {
  color: var(--bio-error-text);
}
.bio-cad-cmd-prompt {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 2px var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-accent-text);
  white-space: nowrap;
  overflow: hidden;
}
.bio-cad-cmd-prompt[hidden] {
  display: none;
}
.bio-cad-cmd-prompt-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-cad-cmd-chip {
  flex: 0 0 auto;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}
.bio-cad-cmd-chip:hover {
  background: var(--bio-hover);
}
.bio-cad-cmd-chips {
  display: contents;
}
.bio-cad-cmd-inputrow {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 2px var(--bio-space-2) 4px;
  border-top: 1px solid var(--bio-line);
}
.bio-cad-cmd-label {
  flex: 0 0 auto;
  color: var(--bio-muted);
}
.bio-cad-cmd-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  outline: none;
}
.bio-cad-cmd-input:focus {
  border-color: var(--bio-focus-ring);
}
.bio-cad-cmd-hint {
  flex: 0 0 auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

/** 一条历史消息的前缀/样式（与 3D 的命令标签同一套语义）。 */
export function commandMessagePresentation(entry) {
  const kind = entry !== null && typeof entry === 'object' ? entry.kind : ''
  if (kind === 'echo') return { className: 'is-echo', prefix: '> ' }
  if (kind === 'error') return { className: 'is-error', prefix: '✕ ' }
  if (kind === 'hint') return { className: 'is-hint', prefix: '· ' }
  if (kind === 'info') return { className: 'is-info', prefix: '✦ ' }
  return { className: 'is-result', prefix: '' }
}

/**
 * 建立命令标签。
 *
 * @param {object} options
 * @param {() => object | null} options.viewportOf 当前视口（换工作区会重挂）
 * @param {(message: string, kind?: string) => void} [options.notify] 视口不在时的出口
 */
export function createCadCommandDock({ viewportOf, notify = () => {}, ui: platformUi = null }) {
  /** 挂载后的 UI 句柄（卸载时清空）。 */
  let ui = null

  const append = (kind, text) => {
    if (ui === null) return
    ui.append(kind, text)
  }

  const tab = {
    id: CAD_COMMAND_DOCK_ID,
    key: CAD_COMMAND_DOCK_KEY,
    title: '命令',
    icon: '>_',
    order: 90,
    focusOnTyping: true,

    mount(container, context) {
      // P319：宿主提供统一命令坞壳时先走壳（只统一呈现与输入，命令执行
      // 仍由视口负责）；旧宿主 / 单测替身仍走下面的原实现。
      if (typeof platformUi?.CommandDock === 'function') return mountShell(container, context)
      container.textContent = ''
      const root = document.createElement('div')
      root.className = 'bio-cad-cmd'
      root.dataset.role = 'cad-command-dock'
      const historyEl = document.createElement('div')
      historyEl.className = 'bio-cad-cmd-history'
      historyEl.dataset.role = 'cad-command-history'
      const promptRow = document.createElement('div')
      promptRow.className = 'bio-cad-cmd-prompt'
      promptRow.dataset.role = 'cad-command-prompt'
      promptRow.hidden = true
      const promptText = document.createElement('span')
      promptText.className = 'bio-cad-cmd-prompt-text'
      const chips = document.createElement('span')
      chips.className = 'bio-cad-cmd-chips'
      promptRow.append(promptText, chips)
      const inputRow = document.createElement('div')
      inputRow.className = 'bio-cad-cmd-inputrow'
      const label = document.createElement('span')
      label.className = 'bio-cad-cmd-label'
      label.textContent = '命令:'
      const input = document.createElement('input')
      input.className = 'bio-cad-cmd-input'
      input.dataset.role = 'cad-command-input'
      input.setAttribute('aria-label', '命令输入')
      input.spellcheck = false
      input.autocomplete = 'off'
      const hint = document.createElement('span')
      hint.className = 'bio-cad-cmd-hint'
      hint.textContent = 'Enter 执行 · Esc 取消 · ↑ 历史 · Tab 补全'
      inputRow.append(label, input, hint)
      root.append(historyEl, promptRow, inputRow)
      container.append(root)

      const history = createCommandHistory(100)
      const renderEntry = (entry) => {
        const presentation = commandMessagePresentation(entry)
        const row = document.createElement('div')
        row.className = `bio-cad-cmd-entry ${presentation.className}`
        row.textContent = `${presentation.prefix}${entry.text}`
        historyEl.append(row)
        // 只保留最近 100 条 DOM（与环形缓冲一致）
        while (historyEl.children.length > 100) {
          historyEl.children[0]?.remove()
        }
        historyEl.scrollTop = historyEl.scrollHeight
      }
      /** 历史指针：-1 = 不在回看；否则是最后一条的倒序偏移。 */
      let historyCursor = -1
      let draftInput = ''
      let promptActive = false

      const setPrompt = (text, active) => {
        promptActive = active === true
        promptRow.hidden = !promptActive
        promptText.textContent = text ?? ''
      }

      const clearChips = () => {
        while (chips.firstChild) chips.firstChild.remove()
      }
      const renderChips = () => {
        clearChips()
        if (promptActive !== true) return
        for (const option of [
          { label: '完成', action: 'finish' },
          { label: '取消', action: 'cancel' },
        ]) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'bio-cad-cmd-chip'
          button.textContent = option.label
          button.addEventListener('click', () => {
            if (option.action === 'finish') submit('')
            else cancel()
          })
          chips.append(button)
        }
      }

      const viewport = () => (typeof viewportOf === 'function' ? viewportOf() : null)
      const submit = (text) => {
        const value = typeof text === 'string' ? text : input.value
        input.value = ''
        historyCursor = -1
        draftInput = ''
        const target = viewport()
        if (target === null || typeof target.runCommandLine !== 'function') {
          notify('图纸视口尚未就绪：请先打开一张图纸再输入命令', 'error')
          append('error', '图纸视口尚未就绪：请先打开一张图纸再输入命令')
          return
        }
        const result = target.runCommandLine(value)
        if (result !== undefined && result !== null && typeof result.message === 'string') {
          if (result.ok !== true) append('error', result.message)
        }
      }
      const cancel = () => {
        const target = viewport()
        if (target !== null && typeof target.cancelCommand === 'function') target.cancelCommand()
        input.value = ''
        historyCursor = -1
      }

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submit(input.value)
          return
        }
        if (event.key === ' ') {
          // AutoCAD 习惯：空输入里按空格 = Enter（重复上一个命令 / 结束）
          if (input.value.trim() === '') {
            event.preventDefault()
            submit('')
          }
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          cancel()
          return
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault()
          const entries = history.entries().filter((entry) => entry.kind === 'echo')
          if (entries.length === 0) return
          if (event.key === 'ArrowUp') {
            if (historyCursor === -1) draftInput = input.value
            historyCursor = Math.min(historyCursor + 1, entries.length - 1)
          } else {
            historyCursor = Math.max(historyCursor - 1, -1)
          }
          const entry = entries[entries.length - 1 - historyCursor]
          input.value = historyCursor === -1 ? draftInput : (entry?.text ?? '')
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          const candidates = completionCandidates(input.value)
          if (candidates.length > 0) {
            const first = candidates[0]
            // 只有一个候选才直接补全；多个就打印候选，避免吞掉用户的下一次输入。
            if (candidates.length === 1) input.value = first
            else append('hint', `候选：${candidates.join('、')}`)
          }
          return
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
          event.preventDefault()
          history.clear()
          historyEl.textContent = ''
          return
        }
      })

      // 撤销/重做等命令结束后仍把焦点留在输入行：连续操作不用再点。
      const onMessage = (event) => {
        const detail = event.detail ?? {}
        const kind = typeof detail.kind === 'string' ? detail.kind : 'result'
        append(kind, String(detail.text ?? ''))
      }
      const onPrompt = (event) => {
        const detail = event.detail ?? {}
        setPrompt(String(detail.text ?? ''), detail.active === true)
        renderChips()
        if (detail.active === true) {
          // 绘图命令一启动就切到命令标签并展开：用户要看到"这一步点哪里"。
          try {
            context.expand?.()
            context.activate?.()
          } catch {
            // 旧宿主的 dock 上下文没有这两个方法：提示仍然显示在标签里
          }
        }
      }
      const onTyping = (event) => {
        const text = event.detail?.text
        if (typeof text !== 'string' || text === '') return
        context.expand?.()
        context.activate?.()
        input.value += text
        input.focus()
      }
      window.addEventListener('bio:draft-command-message', onMessage)
      window.addEventListener('bio:draft-command-prompt', onPrompt)
      window.addEventListener('bio:draft-typing', onTyping)

      ui = {
        container,
        context,
        input,
        append(kind, text) {
          const value = typeof text === 'string' ? text : ''
          if (value.trim() === '') return
          history.push(kind, value)
          renderEntry({ kind, text: value })
        },
        setPrompt(text, active) {
          setPrompt(text, active)
          renderChips()
        },
      }

      // 首次挂载就把当前命令状态补齐（面板可能比命令晚挂）。
      const target = viewport()
      if (target !== null && typeof target.commandPrompt === 'function') {
        const prompt = target.commandPrompt()
        if (prompt !== null && typeof prompt === 'object') {
          setPrompt(String(prompt.text ?? ''), prompt.active === true)
          renderChips()
        }
      }

      return () => {
        window.removeEventListener('bio:draft-command-message', onMessage)
        window.removeEventListener('bio:draft-command-prompt', onPrompt)
        window.removeEventListener('bio:draft-typing', onTyping)
        ui = null
        root.remove()
      }
    },

    focus() {
      if (ui === null) return
      ui.context.expand?.()
      ui.input.focus()
    },

    typeText(text) {
      if (ui === null) return
      ui.input.value += String(text ?? '')
      ui.input.focus()
    },

    /** 视口收到普通字符时调用：切到命令标签并写入字符。 */
    activateText(text) {
      if (ui === null) return
      try {
        ui.context.expand?.()
        ui.context.activate?.()
      } catch {
        // 同上：没有 dock 上下文时退化为只写输入框
      }
      this.typeText(text)
    },

    badge() {
      return { kind: 'idle' }
    },
  }


  /**
   * P319：用 `bio-ui` 的 CommandDock 壳。
   *
   * 迁移边界：历史/提示/状态/输入行/chips/↑↓ 历史/Tab 补全由壳负责；
   * 命令**执行**仍经 `viewport.runCommandLine`，取消仍调 `cancelCommand`。
   * 既有定位器（`data-role="cad-command-*"`、`.bio-cad-cmd-entry`）原样保留，
   * p314 的 `fill + press('Enter')` 与历史断言不需要改。
   *
   * 与旧实现的差异只有一处：多候选补全从"打印一行提示"变成可选列表；
   * 唯一候选仍是直接补全。
   */
  function mountShell(container, context) {
    container.textContent = ''
    const ownerDocument =
      container.ownerDocument ??
      (typeof globalThis.document === 'object' ? globalThis.document : undefined)
    if (ownerDocument === undefined) return () => {}

    const targetViewport = () => (typeof viewportOf === 'function' ? viewportOf() : null)
    let mounted = null

    const submit = (text) => {
      const target = targetViewport()
      if (target === null || typeof target.runCommandLine !== 'function') {
        const message = '图纸视口尚未就绪：请先打开一张图纸再输入命令'
        notify(message, 'error')
        mounted?.append('error', message)
        return
      }
      const result = target.runCommandLine(typeof text === 'string' ? text : '')
      if (result !== undefined && result !== null && typeof result.message === 'string' && result.ok !== true) {
        mounted?.append('error', result.message)
      }
    }
    const cancel = () => {
      const target = targetViewport()
      if (target !== null && typeof target.cancelCommand === 'function') target.cancelCommand()
    }

    const dock = platformUi.CommandDock(
      {
        ariaLabel: '命令输入',
        label: '命令:',
        hint: 'Enter 执行 · Esc 取消 · ↑ 历史 · Tab 补全',
        submitOnSpace: true,
        entryClassName: 'bio-cad-cmd-entry',
        completion: (text) => completionCandidates(text),
        onSubmit: (text) => submit(text),
        onCancel: () => cancel(),
        className: 'bio-cad-cmd',
      },
      { doc: ownerDocument },
    )
    dock.element.dataset.role = 'cad-command-dock'
    dock.historyElement.dataset.role = 'cad-command-history'
    dock.historyElement.classList.add('bio-cad-cmd-history')
    dock.promptElement.dataset.role = 'cad-command-prompt'
    dock.promptElement.classList.add('bio-cad-cmd-prompt')
    dock.input.dataset.role = 'cad-command-input'
    dock.input.classList.add('bio-cad-cmd-input')
    container.append(dock.element)

    const append = (kind, text) => {
      const value = typeof text === 'string' ? text : ''
      if (value.trim() === '') return
      dock.appendHistory({ kind, text: value })
    }
    const setPrompt = (text, active) => {
      const isActive = active === true
      dock.setPrompt({
        text: String(text ?? ''),
        active: isActive,
        chips: isActive
          ? [
              { label: '完成', action: 'finish', onClick: () => submit('') },
              { label: '取消', action: 'cancel', onClick: () => cancel() },
            ]
          : [],
      })
    }

    mounted = {
      append,
      setPrompt,
      destroy: () => dock.destroy(),
    }
    // 供 focus/typeText/activateText 走同一份句柄。
    ui = {
      container,
      context,
      input: dock.input,
      append,
      setPrompt,
    }

    const onMessage = (event) => {
      const detail = event.detail ?? {}
      append(typeof detail.kind === 'string' ? detail.kind : 'result', String(detail.text ?? ''))
    }
    const onPrompt = (event) => {
      const detail = event.detail ?? {}
      setPrompt(String(detail.text ?? ''), detail.active === true)
      if (detail.active === true) {
        try {
          context.expand?.()
          context.activate?.()
        } catch {
          // 旧宿主的 dock 上下文没有这两个方法：提示仍然显示在标签里。
        }
      }
    }
    const onTyping = (event) => {
      const text = event.detail?.text
      if (typeof text !== 'string' || text === '') return
      try {
        context.expand?.()
        context.activate?.()
      } catch {
        // 同上：退化为只写输入框。
      }
      dock.setValue(dock.value + text)
      dock.focus()
    }
    window.addEventListener('bio:draft-command-message', onMessage)
    window.addEventListener('bio:draft-command-prompt', onPrompt)
    window.addEventListener('bio:draft-typing', onTyping)

    // 首次挂载就把当前命令状态补齐（面板可能比命令晚挂）。
    const target = targetViewport()
    if (target !== null && typeof target.commandPrompt === 'function') {
      const prompt = target.commandPrompt()
      if (prompt !== null && typeof prompt === 'object') {
        setPrompt(String(prompt.text ?? ''), prompt.active === true)
      }
    }

    return () => {
      window.removeEventListener('bio:draft-command-message', onMessage)
      window.removeEventListener('bio:draft-command-prompt', onPrompt)
      window.removeEventListener('bio:draft-typing', onTyping)
      ui = null
      mounted?.destroy()
    }
  }

  return tab
}
