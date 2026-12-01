/**
 * CommandDock（P319）——命令坞的**壳**：历史流、当前提示、chips、状态行、
 * 输入行与补全接口。
 *
 * ## 为什么要先"抽壳"
 *
 * 2D 图纸与 3D 建模各有一套命令 dock（一个 ~420 行、一个 ~1100 行），
 * 历史配色、提示行、chips、↑↓ 历史、Tab 补全的**交互规则**已经分叉。直接
 * 把整个 dock 换掉会同时动命令会话、执行器与视口事件桥，风险过大；这里的
 * 目标是先统一**呈现与输入**，把"命令怎么执行"留给调用方。
 *
 * 因此本组件**不执行业务命令**：Enter 只把文本交给 `onSubmit`，Esc 只调
 * `onCancel`；历史是调用方 `appendHistory` 喂进来的展示记录。
 *
 * ## 契约
 *
 * | 部分 | 行为 |
 * |---|---|
 * | 历史 | `role="log"` + `aria-live="polite"`，按 `kind` 上色；超出 `historyLimit` 移除最旧 |
 * | 提示 | `setPrompt({ text, active, chips })`；`active=false` 收起；chips 是按钮 |
 * | 状态 | `setStatus(text)` 一行说明（视口未就绪、正在执行…） |
 * | 输入 | Enter 提交、Esc 取消、↑/↓ 回看历史（默认只回看 `echo`）、Tab 补全、Ctrl/⌘+L 清屏 |
 * | 补全 | `completion(text)` 返回候选；唯一候选直接填入，多候选列成 `listbox` |
 *
 * 历史回看只取 `recallKinds`（默认 `['echo']`）：结果/错误行不该被 ↑ 重新
 * 提交——那会把一条报错原文当成命令再执行一次。
 */

import { t } from './i18n.ts'
import { createPatternRuntime } from './pattern-runtime.ts'
import type { PatternOptions } from './pattern-runtime.ts'
import {
  addExtraClasses,
  childElements,
  clearChildren,
  makeElement,
  nextId,
  setExtraClasses,
} from './pattern-runtime.ts'

/** 历史条目类别（决定前缀与颜色）。 */
export type CommandMessageKind = 'echo' | 'result' | 'hint' | 'info' | 'error'

/** 一条历史记录。 */
export interface CommandMessage {
  readonly kind?: CommandMessageKind
  readonly text: string
}

/** 提示行上的 chip。 */
export interface CommandChip {
  readonly label: string
  readonly title?: string
  /** 供调用方在回调里区分 chip（`finish` / `cancel` …）。 */
  readonly action?: string
  readonly onClick?: (action: string | undefined) => void
}

/** 当前命令提示。 */
export interface CommandPrompt {
  readonly text: string
  /** `false` 收起提示行（命令结束）；缺省显示。 */
  readonly active?: boolean
  readonly chips?: readonly CommandChip[]
}

/** {@link CommandDock} 的创建参数。 */
export interface CommandDockProps {
  /** 无障碍名（必填：命令坞可能没有可见标题）。 */
  readonly ariaLabel: string
  /** 输入行左侧的标签（`命令:`）。 */
  readonly label?: string
  /** 输入行右侧的键盘提示。 */
  readonly hint?: string
  readonly placeholder?: string
  readonly historyLimit?: number
  /** ↑/↓ 回看哪些类别；默认只回看 echo。 */
  readonly recallKinds?: readonly CommandMessageKind[]
  /** 空输入按空格等同 Enter（AutoCAD 习惯）。 */
  readonly submitOnSpace?: boolean
  /** 每条历史记录追加的业务类名（既有定位器，如 `bio-cad-cmd-entry`）。 */
  readonly entryClassName?: string
  /** Tab 补全候选。 */
  readonly completion?: (text: string) => readonly string[]
  readonly onSubmit?: (text: string) => void
  readonly onCancel?: () => void
  /** 每次键入（含程序写入）后回调，值已同步到输入框。 */
  readonly onInput?: (text: string) => void
  readonly className?: string
}

/** {@link CommandDock.update} 的参数：只传入的字段生效。 */
export interface CommandDockUpdate {
  readonly ariaLabel?: string | undefined
  readonly label?: string | undefined
  readonly hint?: string | undefined
  readonly placeholder?: string | undefined
  readonly submitOnSpace?: boolean | undefined
  readonly entryClassName?: string | undefined
  readonly completion?: ((text: string) => readonly string[]) | null | undefined
  readonly onSubmit?: ((text: string) => void) | null | undefined
  readonly onCancel?: (() => void) | null | undefined
  readonly onInput?: ((text: string) => void) | null | undefined
  readonly className?: string | undefined
}

/** CommandDock 句柄。 */
export interface CommandDockHandle {
  readonly element: HTMLElement
  /** 输入框（迁移期给既有 `data-role`/`fill` 定位器用）。 */
  readonly input: HTMLInputElement
  /** 历史容器（`role="log"`）。 */
  readonly historyElement: HTMLElement
  /** 提示行容器（可能 `hidden`）。 */
  readonly promptElement: HTMLElement
  /** 追加一条历史；空文本忽略。 */
  appendHistory(entry: CommandMessage): void
  history(): readonly CommandMessage[]
  clearHistory(): void
  /** 设置当前命令提示；`null` 收起。 */
  setPrompt(prompt: CommandPrompt | null): void
  /** 状态行；`null` 收起。 */
  setStatus(text: string | null): void
  /** 写入输入框（不触发 `onSubmit`）。 */
  setValue(text: string): void
  readonly value: string
  focus(): void
  /** 直接打开候选列表（点击补全按钮等场景）。 */
  setCompletions(candidates: readonly string[]): void
  closeCompletions(): void
  update(props: CommandDockUpdate): void
  destroy(): void
}

/** CommandDock 样式（全部 `--bio-*` token）。 */
export const COMMAND_DOCK_STYLES = `
.bio-ui-command-dock {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}

.bio-ui-command-history {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--bio-space-1) var(--bio-space-2);
}

.bio-ui-command-entry {
  white-space: pre-wrap;
  word-break: break-word;
}

.bio-ui-command-entry.is-echo {
  color: var(--bio-muted);
}

.bio-ui-command-entry.is-result {
  color: var(--bio-text-dim);
}

.bio-ui-command-entry.is-hint {
  color: var(--bio-muted);
}

.bio-ui-command-entry.is-info {
  color: var(--bio-accent-text);
}

.bio-ui-command-entry.is-error {
  color: var(--bio-error-text);
}

.bio-ui-command-prompt {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 2px var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-accent-text);
  white-space: nowrap;
  overflow: hidden;
}

.bio-ui-command-prompt[hidden] {
  display: none;
}

.bio-ui-command-prompt-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ui-command-chips {
  display: contents;
}

.bio-ui-command-chip {
  flex: 0 0 auto;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}

.bio-ui-command-chip:hover {
  background: var(--bio-hover);
}

.bio-ui-command-chip:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-command-status {
  flex: 0 0 auto;
  padding: 0 var(--bio-space-2) 2px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ui-command-status[hidden] {
  display: none;
}

.bio-ui-command-completion {
  flex: 0 0 auto;
  max-height: 140px;
  overflow: auto;
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
}

.bio-ui-command-completion[hidden] {
  display: none;
}

.bio-ui-command-option {
  display: block;
  width: 100%;
  padding: 1px var(--bio-space-2);
  border: 0;
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.bio-ui-command-option:hover,
.bio-ui-command-option[aria-selected="true"] {
  background: var(--bio-sel);
  color: var(--bio-accent-text);
}

.bio-ui-command-option:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-command-inputrow {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 2px var(--bio-space-2) 4px;
  border-top: 1px solid var(--bio-line);
}

.bio-ui-command-label {
  flex: 0 0 auto;
  color: var(--bio-muted);
}

.bio-ui-command-input {
  flex: 1 1 auto;
  min-width: 0;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  outline: none;
}

.bio-ui-command-input:focus {
  border-color: var(--bio-focus-ring);
  box-shadow: 0 0 0 2px var(--bio-focus-ring-soft);
}

.bio-ui-command-hint {
  flex: 0 0 auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

/** 历史条目的前缀与类名（与 2D/3D 既有 dock 同一套语义）。 */
export function commandMessagePresentation(entry: CommandMessage): {
  readonly className: string
  readonly prefix: string
} {
  switch (entry.kind) {
    case 'echo':
      return { className: 'is-echo', prefix: '> ' }
    case 'error':
      return { className: 'is-error', prefix: '✕ ' }
    case 'hint':
      return { className: 'is-hint', prefix: '· ' }
    case 'info':
      return { className: 'is-info', prefix: '✦ ' }
    default:
      return { className: 'is-result', prefix: '' }
  }
}

export function CommandDock(props: CommandDockProps, options?: PatternOptions): CommandDockHandle {
  const runtime = createPatternRuntime(options, 'bio-ui.command-dock', COMMAND_DOCK_STYLES)
  const { doc } = runtime

  let ariaLabel = props.ariaLabel
  let label = props.label ?? t('bio-ui.command.1')
  let hint = props.hint ?? ''
  let placeholder = props.placeholder ?? ''
  const historyLimit = props.historyLimit ?? 100
  const recallKinds = new Set<CommandMessageKind>(props.recallKinds ?? ['echo'])
  let submitOnSpace = props.submitOnSpace === true
  let entryClassName = props.entryClassName ?? ''
  let completion = props.completion
  let onSubmit = props.onSubmit
  let onCancel = props.onCancel
  let onInput = props.onInput
  let className = props.className ?? ''

  const historyEntries: CommandMessage[] = []
  let historyCursor = -1
  let draftInput = ''
  let completionActive = -1
  let candidates: readonly string[] = []

  const element = makeElement(doc, 'div', 'bio-ui-command-dock')
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', ariaLabel)
  addExtraClasses(element, className)

  const historyElement = makeElement(doc, 'div', 'bio-ui-command-history')
  historyElement.setAttribute('role', 'log')
  historyElement.setAttribute('aria-live', 'polite')
  historyElement.setAttribute('data-role', 'command-history')

  const promptRow = makeElement(doc, 'div', 'bio-ui-command-prompt')
  promptRow.setAttribute('data-role', 'command-prompt')
  promptRow.hidden = true
  const promptText = makeElement(doc, 'span', 'bio-ui-command-prompt-text')
  promptText.setAttribute('aria-live', 'polite')
  const chips = makeElement(doc, 'span', 'bio-ui-command-chips')
  promptRow.append(promptText, chips)

  const statusRow = makeElement(doc, 'div', 'bio-ui-command-status')
  statusRow.hidden = true

  const completionList = makeElement(doc, 'div', 'bio-ui-command-completion')
  completionList.setAttribute('role', 'listbox')
  completionList.setAttribute('aria-label', t('bio-ui.command.5'))
  completionList.hidden = true

  const inputRow = makeElement(doc, 'div', 'bio-ui-command-inputrow')
  const labelElement = makeElement(doc, 'span', 'bio-ui-command-label', label)
  const input = makeElement(doc, 'input', 'bio-ui-command-input')
  const listId = nextId('bio-ui-command-list')
  completionList.id = listId
  input.type = 'text'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-label', ariaLabel)
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-controls', listId)
  input.setAttribute('aria-expanded', 'false')
  input.setAttribute('aria-haspopup', 'listbox')
  if (placeholder !== '') input.placeholder = placeholder
  const hintElement = makeElement(doc, 'span', 'bio-ui-command-hint', hint)
  hintElement.hidden = hint === ''
  inputRow.append(labelElement, input, hintElement)

  element.append(historyElement, promptRow, statusRow, completionList, inputRow)

  const syncValue = (text: string): void => {
    input.value = text
    onInput?.(text)
  }

  const renderEntry = (entry: CommandMessage): void => {
    const presentation = commandMessagePresentation(entry)
    const row = makeElement(
      doc,
      'div',
      `bio-ui-command-entry ${presentation.className}${entryClassName === '' ? '' : ` ${entryClassName}`}`,
    )
    row.textContent = `${presentation.prefix}${entry.text}`
    historyElement.append(row)
    while (childElements(historyElement).length > historyLimit) {
      const first = childElements(historyElement)[0]
      if (first === undefined) break
      first.remove()
    }
    historyElement.scrollTop = historyElement.scrollHeight ?? 0
  }

  const renderChips = (list: readonly CommandChip[] | undefined): void => {
    clearChildren(chips)
    for (const chip of Array.isArray(list) ? list : []) {
      const button = makeElement(doc, 'button', 'bio-ui-command-chip')
      button.type = 'button'
      button.textContent = chip.label
      if (chip.title !== undefined) button.title = chip.title
      button.addEventListener('click', () => chip.onClick?.(chip.action))
      chips.append(button)
    }
  }

  const closeCompletions = (): void => {
    candidates = []
    completionActive = -1
    completionList.hidden = true
    clearChildren(completionList)
    input.setAttribute('aria-expanded', 'false')
    // 组合框的"活动项"必须随列表一起消失，否则读屏会指向一个已不存在的 id。
    input.removeAttribute('aria-activedescendant')
  }

  const syncCompletions = (): void => {
    clearChildren(completionList)
    const options: HTMLElement[] = []
    if (!completionList.hidden) {
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]
        if (candidate === undefined) continue
        const option = makeElement(doc, 'button', 'bio-ui-command-option')
        option.type = 'button'
        option.id = `${listId}-option-${index}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', index === completionActive ? 'true' : 'false')
        option.textContent = candidate
        option.addEventListener('click', () => chooseCompletion(index))
        completionList.append(option)
        options.push(option)
      }
    }
    // `aria-activedescendant` 让焦点留在输入框里、活动项由组合框声明；
    // 只改 DOM 焦点（把焦点挪到 option）会让"继续打字"失效。
    const active = options[completionActive]
    if (active === undefined) {
      input.removeAttribute('aria-activedescendant')
      return
    }
    input.setAttribute('aria-activedescendant', active.id)
    const scrollable = active as unknown as {
      scrollIntoView?: (options?: { block?: string }) => void
    }
    scrollable.scrollIntoView?.({ block: 'nearest' })
  }

  const openCompletions = (list: readonly string[]): void => {
    candidates = list
    completionActive = 0
    completionList.hidden = list.length === 0
    input.setAttribute('aria-expanded', list.length === 0 ? 'false' : 'true')
    syncCompletions()
  }

  const chooseCompletion = (index: number): void => {
    const candidate = candidates[index]
    if (candidate === undefined) return
    syncValue(candidate)
    closeCompletions()
    input.focus()
  }

  const requestCompletion = (): void => {
    if (completion === undefined) return
    const list = completion(input.value)
    if (list.length === 0) {
      closeCompletions()
      return
    }
    if (list.length === 1) {
      const only = list[0]
      if (only !== undefined) syncValue(only)
      closeCompletions()
      return
    }
    openCompletions(list)
  }

  const recallEntries = (): readonly string[] =>
    historyEntries
      .filter((entry) => recallKinds.has(entry.kind ?? 'result'))
      .map((entry) => entry.text)

  const recall = (direction: 1 | -1): void => {
    const entries = recallEntries()
    if (entries.length === 0) return
    if (direction > 0) {
      if (historyCursor === -1) draftInput = input.value
      historyCursor = Math.min(historyCursor + 1, entries.length - 1)
    } else {
      historyCursor = Math.max(historyCursor - 1, -1)
    }
    const text = historyCursor === -1 ? draftInput : (entries[entries.length - 1 - historyCursor] ?? '')
    input.value = text
    onInput?.(text)
  }

  const submit = (text = input.value): void => {
    input.value = ''
    historyCursor = -1
    draftInput = ''
    closeCompletions()
    onInput?.('')
    onSubmit?.(text)
  }

  const cancel = (): void => {
    input.value = ''
    historyCursor = -1
    draftInput = ''
    closeCompletions()
    onInput?.('')
    onCancel?.()
  }

  input.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key
    const modifiers = event as KeyboardEvent
    if ((modifiers.ctrlKey || modifiers.metaKey) && key.toLowerCase() === 'l') {
      event.preventDefault()
      clearHistory()
      return
    }
    if (completionList.hidden !== true) {
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault()
        if (candidates.length === 0) return
        const delta = key === 'ArrowDown' ? 1 : -1
        completionActive = Math.max(0, Math.min(candidates.length - 1, completionActive + delta))
        syncCompletions()
        return
      }
      if (key === 'Tab') {
        event.preventDefault()
        chooseCompletion(completionActive)
        return
      }
      if (key === 'Enter') {
        // 候选列表开着时 Enter 选候选，而不是把半截命令提交执行（P324 A3）。
        event.preventDefault()
        chooseCompletion(completionActive)
        return
      }
      if (key === 'Escape') {
        event.preventDefault()
        closeCompletions()
        return
      }
    }
    if (key === 'Enter') {
      event.preventDefault()
      submit()
      return
    }
    if (key === ' ' && submitOnSpace && input.value.trim() === '') {
      event.preventDefault()
      submit('')
      return
    }
    if (key === 'Escape') {
      event.preventDefault()
      cancel()
      return
    }
    if (key === 'ArrowUp') {
      event.preventDefault()
      recall(1)
      return
    }
    if (key === 'ArrowDown') {
      event.preventDefault()
      recall(-1)
      return
    }
    if (key === 'Tab') {
      event.preventDefault()
      requestCompletion()
    }
  })
  input.addEventListener('input', () => {
    historyCursor = -1
    // 用户继续打字后旧候选已过期：收起列表，Enter 回到"提交当前文本"。
    if (!completionList.hidden) closeCompletions()
    onInput?.(input.value)
  })

  function clearHistory(): void {
    historyEntries.length = 0
    clearChildren(historyElement)
  }

  let destroyed = false

  return {
    element,
    input,
    historyElement,
    promptElement: promptRow,
    appendHistory(entry: CommandMessage): void {
      const text = typeof entry.text === 'string' ? entry.text : ''
      if (text.trim() === '') return
      const normalised: CommandMessage = { ...(entry.kind === undefined ? {} : { kind: entry.kind }), text }
      historyEntries.push(normalised)
      while (historyEntries.length > historyLimit) historyEntries.shift()
      renderEntry(normalised)
    },
    history(): readonly CommandMessage[] {
      return [...historyEntries]
    },
    clearHistory,
    setPrompt(prompt: CommandPrompt | null): void {
      if (prompt === null) {
        promptRow.hidden = true
        promptText.textContent = ''
        renderChips([])
        return
      }
      const active = prompt.active !== false
      promptRow.hidden = !active
      promptText.textContent = prompt.text
      renderChips(prompt.chips)
    },
    setStatus(text: string | null): void {
      statusRow.hidden = text === null || text === ''
      statusRow.textContent = text ?? ''
    },
    setValue(text: string): void {
      // 程序写入新值会让旧候选过期（否则下一次 Enter 会误选旧候选而不是
      // 提交新文本——p319 验收抓到的回归）。
      closeCompletions()
      syncValue(text)
      historyCursor = -1
    },
    get value(): string {
      return input.value
    },
    focus(): void {
      input.focus()
    },
    setCompletions(list: readonly string[]): void {
      if (list.length === 0) closeCompletions()
      else openCompletions(list)
    },
    closeCompletions,
    update(patch: CommandDockUpdate): void {
      if (patch.ariaLabel !== undefined) {
        ariaLabel = patch.ariaLabel
        element.setAttribute('aria-label', ariaLabel)
        input.setAttribute('aria-label', ariaLabel)
      }
      if (patch.label !== undefined) {
        label = patch.label
        labelElement.textContent = label
      }
      if (patch.hint !== undefined) {
        hint = patch.hint
        hintElement.textContent = hint
        hintElement.hidden = hint === ''
      }
      if (patch.placeholder !== undefined) {
        placeholder = patch.placeholder
        input.placeholder = placeholder
      }
      if (patch.submitOnSpace !== undefined) submitOnSpace = patch.submitOnSpace
      if (patch.entryClassName !== undefined) entryClassName = patch.entryClassName
      if (patch.completion !== undefined) {
        completion = patch.completion === null ? undefined : patch.completion
      }
      if (patch.onSubmit !== undefined) onSubmit = patch.onSubmit === null ? undefined : patch.onSubmit
      if (patch.onCancel !== undefined) onCancel = patch.onCancel === null ? undefined : patch.onCancel
      if (patch.onInput !== undefined) onInput = patch.onInput === null ? undefined : patch.onInput
      if (patch.className !== undefined) {
        className = setExtraClasses(element, className, patch.className)
      }
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}
