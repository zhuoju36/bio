/**
 * CommandDock（P319 / P328）——命令坞的**壳**：历史流、当前提示、chips、状态行、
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
 * | 补全 | `completion(text)` 返回候选（字符串或富候选）；唯一候选直接填入，多候选列成 `listbox` |
 *
 * 历史回看只取 `recallKinds`（默认 `['echo']`）：结果/错误行不该被 ↑ 重新
 * 提交——那会把一条报错原文当成命令再执行一次。
 *
 * ## P328 扩展：富候选与宿主布局
 *
 * 3D 命令坞（`bio-plugin-cad3d`）的候选行要显示「别名 / 命令 id / 标题」，
 * 提示与 chips 又要落在右侧「提示/选项」栏而不是输入框上方（P302 的产品
 * 决定）。所以这一版加了四件事，默认值都保持 2D 行为不变：
 *
 *  1. **富候选**：`completion` 可以返回 `string` 或
 *     `{ value, label, title?, aliases?, id?, kind?, detail?, icon? }`；
 *     富行的稳定值仍是 `value`，Tab/点击/Enter 都写 `value`；
 *  2. **过滤**：`filterCommandCandidates(list, query)` 按 `value/label/aliases`
 *     做大小写不敏感的子串匹配（`title` 不参与，标题匹配交给调用方的排序）；
 *  3. **自动补全**：`completionOnInput` 打开"边打边列"（旧 3D 行为）；这种
 *     列表是**提示态**，Enter 仍提交当前文本，只有用 ↑/↓/Home/End 显式移动到
 *     某一行后 Enter 才选中该行；Tab 打开的列表是**选择态**，Enter 直接选中；
 *  4. **宿主布局**：`promptTarget` / `chipsHost` 把提示文本与 chips 渲染到调用方
 *     给的容器（右侧栏），壳内提示行不再插入 DOM；`optionDataRole` /
 *     `chipDataRole` 让业务定位器（`data-role`）继续有效。
 *
 * 选择回调 `onPick(candidate)` 用于"点击/Enter 选中后立即执行"的业务（3D 的
 * 候选点击即执行），Tab 只回填不触发它。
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

/**
 * 一条补全候选（富候选）。
 *
 * 字符串候选等价于 `{ value }`：渲染成一行纯文本，行为与 P319 完全一致。
 * 富候选按「图标 slot / 主标签 / 别名 / 命令 id / 标题 / 说明」渲染成一行；
 * 选中时写回输入框的永远是 `value`（稳定值），不是用户看到的任意一段文本。
 */
export interface CommandCandidate {
  /** 稳定值：选中后写回输入框、`onPick` 收到的都是它。 */
  readonly value: string
  /** 主标签（缺省显示 `value`）。 */
  readonly label?: string
  /** 命令标题。 */
  readonly title?: string
  /** 别名词条：显示为一段、参与过滤匹配。 */
  readonly aliases?: readonly string[]
  /** 稳定 id（命令 id）：写成 `data-command-id`。 */
  readonly id?: string
  /** 业务类别：写成 `data-kind`，并加 `is-<kind>` 类。 */
  readonly kind?: string
  /** 说明文字（最后一段，弱化显示）。 */
  readonly detail?: string
  /** 图标 slot 的文本（emoji / 单字符）；缺省时留一个空槽位。 */
  readonly icon?: string
}

/** 候选入参：字符串或富候选。 */
export type CommandCandidateInput = string | CommandCandidate

/** 提示行上的 chip。 */
export interface CommandChip {
  readonly label: string
  readonly title?: string
  /** 供调用方在回调里区分 chip（`finish` / `cancel` …）。 */
  readonly action?: string
  /** 选中态（设置 `aria-pressed`）。 */
  readonly pressed?: boolean
  /** 业务类名（`data-role` 之外的视觉类，如 `bio-cmd-dock-chip`）。 */
  readonly className?: string
  readonly onClick?: (action: string | undefined) => void
}

/** 当前命令提示。 */
export interface CommandPrompt {
  readonly text: string
  /** `false` 收起提示行（命令结束）；缺省显示。 */
  readonly active?: boolean
  readonly chips?: readonly CommandChip[]
}

/** 补全列表的当前状态（验收 / 旧调试钩子用）。 */
export interface CommandCompletionState {
  readonly open: boolean
  /** 活动项下标；列表收起时为 -1。 */
  readonly index: number
  readonly candidates: readonly CommandCandidate[]
}

/** P342：命令历史回看适配器（`@building-in-one/bio-command` 的 History 同形）。 */
export interface CommandRecallAdapter {
  /** ↑：上一条；没有历史返回 null。 */
  previous(): string | null
  /** ↓：下一条；越过最后一条返回 null。 */
  next(): string | null
  /** 游标回到末尾（提交/取消/程序写入后调用）。 */
  reset(): void
  /** 清空历史（Ctrl+L 时与展示历史一起清）。 */
  clear?(): void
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
  /**
   * 历史回看的**外部实现**（P342）。
   *
   * 给定时 ↑/↓ 不再从本组件的展示历史里取 `echo`，而是调用这个适配器——
   * 命令坞迁移到 `@building-in-one/bio-command` 的 History 后，回看的是
   * **用户提交过的命令文本**（去重/容量/持久化都由库负责），展示历史仍然
   * 是 `appendHistory` 喂进来的业务日志。不传时保持 P319/P328 的旧行为。
   */
  readonly recall?: CommandRecallAdapter
  /** 空输入按空格等同 Enter（AutoCAD 习惯）。 */
  readonly submitOnSpace?: boolean
  /** 每条历史记录追加的业务类名（既有定位器，如 `bio-cad-cmd-entry`）。 */
  readonly entryClassName?: string
  /** Tab 补全候选；返回字符串或富候选。 */
  readonly completion?: (text: string) => readonly CommandCandidateInput[]
  /** 键入时自动按 `completion` 刷新候选（旧 3D 命令坞行为）。 */
  readonly completionOnInput?: boolean
  /** 候选行的 `data-role`（保留业务定位器，如 `cad3d-commandline-choice`）。 */
  readonly optionDataRole?: string
  /** chips 的 `data-role`（保留业务定位器，如 `command-chip`）。 */
  readonly chipDataRole?: string
  /** 提示文本宿主：给定时壳内提示行不插入 DOM，文本写进该容器。 */
  readonly promptTarget?: HTMLElement
  /** chips 宿主：给定时 chips 渲染进该容器（如右侧「提示/选项」栏）。 */
  readonly chipsHost?: HTMLElement
  readonly onSubmit?: (text: string) => void
  readonly onCancel?: () => void
  /** 每次键入（含程序写入）后回调，值已同步到输入框。 */
  readonly onInput?: (text: string) => void
  /** Enter / 点击选中候选后回调（Tab 只回填，不触发）。 */
  readonly onPick?: (candidate: CommandCandidate) => void
  /** 空输入按 Backspace：返回 true 表示调用方接管（绘制会话撤上一点等）。 */
  readonly onBackspace?: () => boolean
  /** Ctrl/⌘+L 清空历史后回调（调用方要同步自己的历史缓冲）。 */
  readonly onClearHistory?: () => void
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
  readonly completion?: ((text: string) => readonly CommandCandidateInput[]) | null | undefined
  readonly completionOnInput?: boolean | undefined
  readonly optionDataRole?: string | undefined
  readonly chipDataRole?: string | undefined
  readonly onSubmit?: ((text: string) => void) | null | undefined
  readonly onCancel?: (() => void) | null | undefined
  readonly onInput?: ((text: string) => void) | null | undefined
  readonly onPick?: ((candidate: CommandCandidate) => void) | null | undefined
  readonly onBackspace?: (() => boolean) | null | undefined
  readonly onClearHistory?: (() => void) | null | undefined
  readonly className?: string | undefined
}

/** CommandDock 句柄。 */
export interface CommandDockHandle {
  readonly element: HTMLElement
  /** 输入框（迁移期给既有 `data-role`/`fill` 定位器用）。 */
  readonly input: HTMLInputElement
  /** 输入行容器（迁移期给既有 `.xx-input-row` 类名用）。 */
  readonly inputRow: HTMLElement
  /** 历史容器（`role="log"`）。 */
  readonly historyElement: HTMLElement
  /** 提示行容器（可能 `hidden`；给了 `promptTarget` 时不在 DOM 里）。 */
  readonly promptElement: HTMLElement
  /** 补全列表容器（`role="listbox"`）。 */
  readonly completionElement: HTMLElement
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
  /** 直接打开候选列表（点击补全按钮等场景）；这是**提示态**列表，Enter 仍提交文本。 */
  setCompletions(candidates: readonly CommandCandidateInput[]): void
  closeCompletions(): void
  /** 当前补全状态（旧调试钩子 `dropdown()` 用）。 */
  completionState(): CommandCompletionState
  /** 等同 Enter：提交当前文本（或传入的文本）。 */
  submit(text?: string): void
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

/* 富候选行（P328）：一行可含图标 slot / 主标签 / 别名 / 命令 id / 标题 / 说明。 */
.bio-ui-command-option.is-rich {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  white-space: nowrap;
}

.bio-ui-command-option-icon {
  flex: 0 0 auto;
  width: 1em;
  text-align: center;
  color: var(--bio-muted);
}

.bio-ui-command-option-label {
  flex: 0 0 auto;
  color: var(--bio-accent-text);
}

.bio-ui-command-option-aliases,
.bio-ui-command-option-id,
.bio-ui-command-option-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-ui-command-option-aliases,
.bio-ui-command-option-id {
  color: var(--bio-muted);
}

.bio-ui-command-option-title {
  flex: 1 1 auto;
  color: var(--bio-text);
}

.bio-ui-command-option-detail {
  flex: 0 1 auto;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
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

.bio-ui-command-label[hidden] {
  display: none;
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

/** 把候选入参归一成富候选；空值返回 `null`（调用方过滤掉）。 */
export function normaliseCommandCandidate(
  input: CommandCandidateInput | null | undefined,
): CommandCandidate | null {
  if (typeof input === 'string') return input === '' ? null : { value: input }
  if (input === null || typeof input !== 'object') return null
  const label =
    typeof input.label === 'string' && input.label !== '' ? input.label : undefined
  const value =
    typeof input.value === 'string' && input.value !== ''
      ? input.value
      : label
  if (value === undefined || value === '') return null
  const aliases = Array.isArray(input.aliases)
    ? input.aliases.filter((alias): alias is string => typeof alias === 'string' && alias !== '')
    : []
  return {
    value,
    ...(label === undefined ? {} : { label }),
    ...(typeof input.title === 'string' && input.title !== '' ? { title: input.title } : {}),
    ...(aliases.length === 0 ? {} : { aliases }),
    ...(typeof input.id === 'string' && input.id !== '' ? { id: input.id } : {}),
    ...(typeof input.kind === 'string' && input.kind !== '' ? { kind: input.kind } : {}),
    ...(typeof input.detail === 'string' && input.detail !== '' ? { detail: input.detail } : {}),
    ...(typeof input.icon === 'string' && input.icon !== '' ? { icon: input.icon } : {}),
  }
}

/** 归一化一批候选（空串/非法条目丢弃）。 */
export function normaliseCommandCandidates(
  candidates: readonly CommandCandidateInput[] | undefined | null,
): CommandCandidate[] {
  if (!Array.isArray(candidates)) return []
  const result: CommandCandidate[] = []
  for (const item of candidates) {
    const normalised = normaliseCommandCandidate(item)
    if (normalised !== null) result.push(normalised)
  }
  return result
}

/**
 * 按输入过滤候选：`value` / `label` / `aliases` 任一包含查询串即保留
 * （大小写不敏感，空白查询返回全部）。
 *
 * `title` 不参与：3D 的排序器已经按标题匹配并给出 `score`，壳再做一次
 * "只认 value/label/aliases"的过滤会把"只有标题命中"的行误删。
 */
export function filterCommandCandidates(
  candidates: readonly CommandCandidateInput[],
  query: string,
): CommandCandidate[] {
  const normalised = normaliseCommandCandidates(candidates)
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (needle === '') return normalised
  return normalised.filter((candidate) => {
    const fields = [candidate.value, candidate.label ?? '', ...(candidate.aliases ?? [])]
    return fields.some((field) => field.toLowerCase().includes(needle))
  })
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
  const recallAdapter = props.recall ?? null
  let submitOnSpace = props.submitOnSpace === true
  let entryClassName = props.entryClassName ?? ''
  let completion = props.completion
  let completionOnInput = props.completionOnInput === true
  let optionDataRole = props.optionDataRole ?? ''
  let chipDataRole = props.chipDataRole ?? ''
  let onSubmit = props.onSubmit
  let onCancel = props.onCancel
  let onInput = props.onInput
  let onPick = props.onPick
  let onBackspace = props.onBackspace
  let onClearHistory = props.onClearHistory
  let className = props.className ?? ''

  const historyEntries: CommandMessage[] = []
  let historyCursor = -1
  let draftInput = ''
  let completionActive = -1
  /** 列表怎么打开的：`request` = Tab/显式请求（Enter 选），`hint` = 边打边列（Enter 提交）。 */
  let completionMode: 'request' | 'hint' = 'request'
  /** 用户是否用 ↑/↓/Home/End 显式移动过活动项（移动过就是"要选它"）。 */
  let completionNavigated = false
  let candidates: CommandCandidate[] = []
  let composing = false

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

  /** 提示文本写到哪：给了宿主就写宿主（壳内提示行不入 DOM）。 */
  const promptTarget = props.promptTarget
  const promptTextTarget: HTMLElement = promptTarget ?? promptText
  const chipsHost = props.chipsHost
  const chipsTarget: HTMLElement = chipsHost ?? chips
  /** 去重：宿主容器里只清自己渲染过的 chip，不误删宿主自己的内容。 */
  const renderedChips = new Set<HTMLElement>()

  const statusRow = makeElement(doc, 'div', 'bio-ui-command-status')
  statusRow.hidden = true

  const completionList = makeElement(doc, 'div', 'bio-ui-command-completion')
  completionList.setAttribute('role', 'listbox')
  completionList.setAttribute('aria-label', t('bio-ui.command.5'))
  completionList.hidden = true

  const inputRow = makeElement(doc, 'div', 'bio-ui-command-inputrow')
  const labelElement = makeElement(doc, 'span', 'bio-ui-command-label', label)
  if (label === '') labelElement.hidden = true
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

  // 有提示宿主（右侧栏布局）时不渲染壳内提示行：P302 移除了输入框上方的
  // 提示/选项行，壳不能借着迁移又把它加回去。
  const showPromptRow = promptTarget === undefined && chipsHost === undefined
  if (showPromptRow) element.append(historyElement, promptRow, statusRow, completionList, inputRow)
  else element.append(historyElement, statusRow, completionList, inputRow)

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
    row.setAttribute('data-role', 'command-message')
    if (entry.kind !== undefined) row.setAttribute('data-kind', entry.kind)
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
    // 只清自己渲染过的按钮：chips 宿主可能是侧栏容器，里面还有标题等节点。
    for (const rendered of renderedChips) rendered.remove()
    renderedChips.clear()
    for (const chip of Array.isArray(list) ? list : []) {
      const button = makeElement(doc, 'button', 'bio-ui-command-chip')
      if (typeof chip.className === 'string') addExtraClasses(button, chip.className)
      button.type = 'button'
      button.textContent = chip.label
      if (chip.title !== undefined) button.title = chip.title
      if (chipDataRole !== '') button.setAttribute('data-role', chipDataRole)
      button.setAttribute('aria-pressed', chip.pressed === true ? 'true' : 'false')
      button.addEventListener('click', () => chip.onClick?.(chip.action))
      chipsTarget.append(button)
      renderedChips.add(button)
    }
  }

  const closeCompletions = (): void => {
    candidates = []
    completionActive = -1
    completionMode = 'request'
    completionNavigated = false
    completionList.hidden = true
    clearChildren(completionList)
    input.setAttribute('aria-expanded', 'false')
    // 组合框的"活动项"必须随列表一起消失，否则读屏会指向一个已不存在的 id。
    input.removeAttribute('aria-activedescendant')
  }

  const renderRichOption = (
    option: HTMLElement,
    candidate: CommandCandidate,
  ): void => {
    const isRich =
      candidate.label !== undefined ||
      candidate.title !== undefined ||
      candidate.id !== undefined ||
      candidate.detail !== undefined ||
      candidate.icon !== undefined ||
      (candidate.aliases !== undefined && candidate.aliases.length > 0)
    if (!isRich) {
      option.textContent = candidate.value
      return
    }
    option.classList.add('is-rich')
    const icon = makeElement(doc, 'span', 'bio-ui-command-option-icon')
    icon.setAttribute('aria-hidden', 'true')
    if (candidate.icon !== undefined) icon.textContent = candidate.icon
    option.append(icon)
    const primary = candidate.label ?? candidate.value
    option.append(makeElement(doc, 'span', 'bio-ui-command-option-label', primary))
    const aliasList = (candidate.aliases ?? []).filter((alias) => alias !== primary)
    if (aliasList.length > 0) {
      option.append(
        makeElement(doc, 'span', 'bio-ui-command-option-aliases', aliasList.join(' / ')),
      )
    }
    if (candidate.id !== undefined) {
      option.append(makeElement(doc, 'span', 'bio-ui-command-option-id', candidate.id))
    }
    if (candidate.title !== undefined) {
      option.append(makeElement(doc, 'span', 'bio-ui-command-option-title', candidate.title))
    }
    if (candidate.detail !== undefined) {
      option.append(makeElement(doc, 'span', 'bio-ui-command-option-detail', candidate.detail))
    }
    if (candidate.kind !== undefined) option.classList.add(`is-${candidate.kind}`)
  }

  const syncCompletions = (): void => {
    clearChildren(completionList)
    const optionElements: HTMLElement[] = []
    if (!completionList.hidden) {
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]
        if (candidate === undefined) continue
        const option = makeElement(doc, 'button', 'bio-ui-command-option')
        option.type = 'button'
        option.id = `${listId}-option-${index}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', index === completionActive ? 'true' : 'false')
        option.setAttribute('data-value', candidate.value)
        // 既有定位器（3D 的 data-command-id / data-alias）继续可查。
        if (candidate.id !== undefined) option.setAttribute('data-command-id', candidate.id)
        if (candidate.label !== undefined) option.setAttribute('data-alias', candidate.label)
        if (candidate.kind !== undefined) option.setAttribute('data-kind', candidate.kind)
        else option.removeAttribute('data-kind')
        if (optionDataRole !== '') option.setAttribute('data-role', optionDataRole)
        renderRichOption(option, candidate)
        option.addEventListener('click', () => chooseCompletion(index, true))
        completionList.append(option)
        optionElements.push(option)
      }
    }
    // `aria-activedescendant` 让焦点留在输入框里、活动项由组合框声明；
    // 只改 DOM 焦点（把焦点挪到 option）会让"继续打字"失效。
    const active = optionElements[completionActive]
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

  const openCompletions = (
    list: readonly CommandCandidate[],
    mode: 'request' | 'hint',
  ): void => {
    candidates = [...list]
    completionActive = list.length === 0 ? -1 : 0
    completionMode = mode
    completionNavigated = false
    completionList.hidden = list.length === 0
    input.setAttribute('aria-expanded', list.length === 0 ? 'false' : 'true')
    syncCompletions()
  }

  const chooseCompletion = (index: number, confirm: boolean): void => {
    const candidate = candidates[index]
    if (candidate === undefined) return
    syncValue(candidate.value)
    closeCompletions()
    input.focus()
    if (confirm) onPick?.(candidate)
  }

  const completionFrom = (text: string): CommandCandidate[] => {
    if (completion === undefined) return []
    try {
      return normaliseCommandCandidates(completion(text))
    } catch {
      return []
    }
  }

  const refreshTypedCompletions = (): void => {
    if (composing) return
    const list = completionFrom(input.value)
    if (list.length === 0) {
      closeCompletions()
      return
    }
    openCompletions(list, 'hint')
  }

  const requestCompletion = (): void => {
    const list = completionFrom(input.value)
    if (list.length === 0) {
      closeCompletions()
      return
    }
    if (list.length === 1) {
      const only = list[0]
      if (only !== undefined) syncValue(only.value)
      closeCompletions()
      return
    }
    openCompletions(list, 'request')
  }

  const recallEntries = (): readonly string[] =>
    historyEntries
      .filter((entry) => recallKinds.has(entry.kind ?? 'result'))
      .map((entry) => entry.text)

  const recall = (direction: 1 | -1): void => {
    // P342：外部历史优先。库的 History 回看的是用户提交过的命令文本；
    // 展示历史只作为回退（旧宿主没有命令服务时行为不变）。
    if (recallAdapter !== null) {
      const text = direction > 0 ? recallAdapter.previous() : recallAdapter.next()
      if (text === null) return
      input.value = text
      onInput?.(text)
      return
    }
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

  const submitCurrent = (text?: string): void => {
    if (typeof text === 'string') input.value = text
    const value = input.value
    input.value = ''
    historyCursor = -1
    recallAdapter?.reset()
    draftInput = ''
    closeCompletions()
    onInput?.('')
    onSubmit?.(value)
  }

  const cancel = (): void => {
    input.value = ''
    historyCursor = -1
    recallAdapter?.reset()
    draftInput = ''
    closeCompletions()
    onInput?.('')
    onCancel?.()
  }

  /**
   * 吃掉一次按键：shell 输入框里处理过的键不再冒泡。
   *
   * 上层还有窗口级监听（AI 面板的 Esc 收起抽屉、视口的 Esc 清空选择）。
   * 命令坞的 Esc 已经处理过下拉/取消，继续冒泡会把整条底栏收起来
   * （P240/P328 实测）；旧 3D 命令坞一直显式 stopPropagation。
   */
  const consume = (event: Event): void => {
    event.preventDefault()
    const stoppable = event as Event & { stopPropagation?: () => void }
    stoppable.stopPropagation?.()
  }

  input.addEventListener('keydown', (event) => {
    const keyboard = event as KeyboardEvent
    if (keyboard.isComposing === true || composing) return
    const key = keyboard.key
    if ((keyboard.ctrlKey || keyboard.metaKey) && key.toLowerCase() === 'l') {
      consume(event)
      clearHistory()
      onClearHistory?.()
      return
    }
    if (completionList.hidden !== true) {
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        consume(event)
        if (candidates.length === 0) return
        const delta = key === 'ArrowDown' ? 1 : -1
        completionActive = Math.max(0, Math.min(candidates.length - 1, completionActive + delta))
        completionNavigated = true
        syncCompletions()
        return
      }
      if (key === 'Home' || key === 'End') {
        consume(event)
        if (candidates.length === 0) return
        completionActive = key === 'Home' ? 0 : candidates.length - 1
        completionNavigated = true
        syncCompletions()
        return
      }
      if (key === 'Tab') {
        consume(event)
        chooseCompletion(completionActive, false)
        return
      }
      if (key === 'Enter') {
        consume(event)
        // 提示态（边打边列）且用户没移动过：Enter 提交当前文本，不抢执行；
        // 选择态（Tab 打开）或用户按过 ↑/↓/Home/End：Enter 选中活动项。
        if (completionMode === 'request' || completionNavigated) {
          chooseCompletion(completionActive, true)
          return
        }
        submitCurrent()
        return
      }
      if (key === 'Escape') {
        consume(event)
        closeCompletions()
        return
      }
    }
    if (key === 'Enter') {
      consume(event)
      submitCurrent()
      return
    }
    if (key === ' ' && submitOnSpace && input.value.trim() === '') {
      consume(event)
      submitCurrent('')
      return
    }
    if (key === 'Backspace' && input.value === '' && onBackspace !== undefined) {
      // 交互绘制/选择阶段（P242/P256）：空输入 Backspace 由调用方接管。
      let handled = false
      try {
        handled = onBackspace() === true
      } catch {
        handled = false
      }
      if (handled) {
        consume(event)
        closeCompletions()
        return
      }
    }
    if (key === 'Escape') {
      consume(event)
      cancel()
      return
    }
    if (key === 'ArrowUp') {
      consume(event)
      recall(1)
      return
    }
    if (key === 'ArrowDown') {
      consume(event)
      recall(-1)
      return
    }
    if (key === 'Tab') {
      consume(event)
      requestCompletion()
    }
  })
  input.addEventListener('input', () => {
    historyCursor = -1
    recallAdapter?.reset()
    // 用户继续打字后旧候选已过期：收起列表，Enter 回到"提交当前文本"。
    if (!completionList.hidden) closeCompletions()
    onInput?.(input.value)
    if (completionOnInput) refreshTypedCompletions()
  })
  input.addEventListener('compositionstart', () => {
    composing = true
    closeCompletions()
  })
  input.addEventListener('compositionend', () => {
    composing = false
    if (completionOnInput) refreshTypedCompletions()
  })

  function clearHistory(): void {
    historyEntries.length = 0
    clearChildren(historyElement)
    recallAdapter?.clear?.()
  }

  let destroyed = false

  return {
    element,
    input,
    inputRow,
    historyElement,
    promptElement: promptRow,
    completionElement: completionList,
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
        if (showPromptRow) promptRow.hidden = true
        promptTextTarget.textContent = ''
        renderChips([])
        return
      }
      const active = prompt.active !== false
      if (showPromptRow) promptRow.hidden = !active
      promptTextTarget.textContent = prompt.text
      renderChips(active ? prompt.chips : [])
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
      recallAdapter?.reset()
    },
    get value(): string {
      return input.value
    },
    focus(): void {
      input.focus()
    },
    setCompletions(list: readonly CommandCandidateInput[]): void {
      const normalised = normaliseCommandCandidates(list)
      if (normalised.length === 0) closeCompletions()
      else openCompletions(normalised, 'hint')
    },
    closeCompletions,
    completionState(): CommandCompletionState {
      return {
        open: completionList.hidden !== true,
        index: completionList.hidden === true ? -1 : completionActive,
        candidates: candidates.map((candidate) => ({
          ...candidate,
          ...(candidate.aliases === undefined ? {} : { aliases: [...candidate.aliases] }),
        })),
      }
    },
    submit(text?: string): void {
      submitCurrent(text)
    },
    update(patch: CommandDockUpdate): void {
      if (patch.ariaLabel !== undefined) {
        ariaLabel = patch.ariaLabel
        element.setAttribute('aria-label', ariaLabel)
        input.setAttribute('aria-label', ariaLabel)
      }
      if (patch.label !== undefined) {
        label = patch.label
        labelElement.textContent = label
        labelElement.hidden = label === ''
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
      if (patch.completionOnInput !== undefined) completionOnInput = patch.completionOnInput
      if (patch.optionDataRole !== undefined) optionDataRole = patch.optionDataRole
      if (patch.chipDataRole !== undefined) chipDataRole = patch.chipDataRole
      if (patch.completion !== undefined) {
        completion = patch.completion === null ? undefined : patch.completion
      }
      if (patch.onSubmit !== undefined) onSubmit = patch.onSubmit === null ? undefined : patch.onSubmit
      if (patch.onCancel !== undefined) onCancel = patch.onCancel === null ? undefined : patch.onCancel
      if (patch.onInput !== undefined) onInput = patch.onInput === null ? undefined : patch.onInput
      if (patch.onPick !== undefined) onPick = patch.onPick === null ? undefined : patch.onPick
      if (patch.onBackspace !== undefined) {
        onBackspace = patch.onBackspace === null ? undefined : patch.onBackspace
      }
      if (patch.onClearHistory !== undefined) {
        onClearHistory = patch.onClearHistory === null ? undefined : patch.onClearHistory
      }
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
