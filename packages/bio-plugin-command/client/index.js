/**
 * `@building-in-one/bio-plugin-command` 的**客户端薄插件**（P342 / P344）。
 *
 * 职责只有三件事：
 *
 *  1. 声明 `bio.command.dock` 能力（宿主命令服务上的可查询契约）；
 *  2. 订阅命令服务的 provider 列表，**只有存在带 dock 声明的 provider 时**
 *     才注册底部「命令」标签；provider 注销后把标签一起撤掉（不留空 tab）；
 *  3. 把 provider 的呈现元数据接到宿主的 `api.ui.CommandDock` 壳上，并把
 *     输入转发给 `api.commands.execute/cancel/complete/history`。
 *
 * 它**不**执行任何业务命令，也不 import 领域包：2D/3D 的坐标、点序、写事务
 * 都在 provider 里（`bio-plugin-cad/client/command-provider.js`、
 * `bio-plugin-cad3d/client/command-provider.js`）。命令语义由宿主命令服务走
 * `@building-in-one/bio-command`，本插件只碰 DOM 适配。
 *
 * 为什么 tab 由这里而不是各专业注册：同一个 profile 里只能有一条「命令」标签，
 * 否则 dock 的 key 冲突直接抛错（`bio-ui/src/dock.ts`）。把注册权收归一个
 * 插件，专业只声明 provider，重复/遗漏都不会出现。
 *
 * P344 的两种骨架（都由 provider 声明，薄插件只照做）：
 *  - `layout: 'inline'`（2D，缺省）：`CommandDock` 壳直接铺满标签；
 *  - `layout: 'split'`（3D）：壳在左，右侧执行器/提示栏 + 竖分隔条 + 输入框
 *    下方说明行。侧栏宽度写回宿主的 `setTabWidth`，与 P328 的调宽持久化一致。
 */

import { t } from './i18n.js'

/** 插件 id，与 profile 清单、命令 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-command'

/** 命令坞能力：表示本插件能提供统一的命令 dock 适配层。 */
export const COMMAND_DOCK_CAPABILITY = 'bio.command.dock'

/** dock tab 的稳定 id；与 `bio-ui` 命令服务的默认值一致。 */
export const COMMAND_DOCK_TAB_ID = 'bio-plugin-command.command'

/** dock tab 的短期稳定 key（持久化/状态栏用）。 */
export const COMMAND_DOCK_TAB_KEY = 'command'

/** 命令坞的统一 split/inline 样式（只使用 `--bio-*` token，由薄插件幂等注入一次）。 */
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
/* 胶囊例外：命令坞标签是胶囊形，保留 999px。 */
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
.bio-cmd-dock .bio-cmd-dock-input-row {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  border-top: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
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
  font: var(--bio-font-ui) / 1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 胶囊例外：命令坞徽标是胶囊形，保留 999px。 */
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
.bio-cmd-dock-main .bio-ui-command-dock {
  position: relative;
}
.bio-cmd-dock-main .bio-ui-command-dock .bio-cmd-dock-completion {
  left: var(--bio-space-2);
  right: var(--bio-space-2);
  bottom: 41px;
  max-height: calc(100% - 49px);
}
.bio-cmd-dock-completion[hidden] {
  display: none;
}
`

const DEFAULT_CHIPS = Object.freeze([
  { labelKey: 'command.chip.finish', action: 'finish' },
  { labelKey: 'command.chip.cancel', action: 'cancel' },
])

const DEFAULT_ROLES = Object.freeze({
  dock: 'command-dock',
  history: 'command-history',
  prompt: 'command-prompt',
  input: 'command-input',
})

function readRole(roles, key, fallback) {
  const value = roles !== null && typeof roles === 'object' ? roles[key] : undefined
  return typeof value === 'string' && value !== '' ? value : fallback
}

function readClassName(classNames, key) {
  const value = classNames !== null && typeof classNames === 'object' ? classNames[key] : undefined
  return typeof value === 'string' && value !== '' ? value : ''
}

function addClass(element, className) {
  if (typeof className !== 'string' || className === '') return
  for (const token of className.split(/\s+/u)) {
    if (token !== '') element.classList.add(token)
  }
}

/**
 * 构造一个 provider 的命令标签。
 *
 * `service` 是宿主命令服务（`api.commands`）；`provider` 必须带 `dock`。
 */
function createCommandTab(service, provider, api) {
  const dock = provider.dock
  const tab = dock.tab ?? {}
  const split = dock.layout === 'split'
  let ui = null
  let lastBadge = { kind: 'idle' }

  const execute = async (text) => {
    const result = await service.execute(provider.id, text)
    if (ui === null || result === null || typeof result !== 'object') return result
    if (result.ok !== true && typeof result.message === 'string' && result.message !== '') {
      ui.append('error', result.message)
    }
    // 写事务拒绝时把草稿还给输入框（3D 旧行为）。
    if (result.restoreDraft === true) {
      ui.dock?.setValue?.(typeof text === 'string' ? text : '')
    }
    return result
  }

  const cancel = async () => {
    const result = await service.cancel(provider.id)
    if (ui !== null && result !== null && typeof result === 'object' && result.ok !== true) {
      if (typeof result.message === 'string' && result.message !== '') {
        ui.append('error', result.message)
      }
    }
    return result
  }

  return {
    id: typeof tab.id === 'string' && tab.id !== '' ? tab.id : COMMAND_DOCK_TAB_ID,
    key: typeof tab.key === 'string' && tab.key !== '' ? tab.key : COMMAND_DOCK_TAB_KEY,
    title: typeof tab.title === 'string' && tab.title !== '' ? tab.title : t('command.tab.title'),
    icon: typeof tab.icon === 'string' && tab.icon !== '' ? tab.icon : '>_',
    order: typeof tab.order === 'number' ? tab.order : 90,
    focusOnTyping: tab.focusOnTyping !== false,

    mount(container, context) {
      const CommandDock = api?.ui?.CommandDock
      if (typeof CommandDock !== 'function') {
        // 旧宿主没有统一命令坞壳：明确说明，不画一个不能用的输入框。
        container.textContent = t('command.host.no-shell')
        return () => {}
      }
      const ownerDocument =
        container.ownerDocument ??
        (typeof globalThis.document === 'object' ? globalThis.document : undefined)
      if (ownerDocument === undefined) return () => {}

      container.textContent = ''
      const roles = dock.roles ?? {}
      const classNames = dock.classNames ?? {}
      const chips =
        Array.isArray(dock.chips) && dock.chips.length > 0 ? dock.chips : DEFAULT_CHIPS

      /** 默认 chips（2D 的「完成 / 取消」）映射到服务动作。 */
      const defaultChipActions = () =>
        chips.map((chip) => ({
          label:
            typeof chip.label === 'string'
              ? chip.label
              : typeof chip.labelKey === 'string'
                ? t(chip.labelKey)
                : String(chip.action ?? ''),
          ...(typeof chip.action === 'string' ? { action: chip.action } : {}),
          onClick: (action) => {
            const value = typeof action === 'string' ? action : chip.action
            if (value === 'cancel') void cancel()
            else void execute('')
          },
        }))

      /* ── split 骨架（3D）：壳 + 右侧执行器栏 + 说明行 ───────────── */
      let rootElement = null
      let mainElement = null
      let sideElement = null
      let splitElement = null
      let hintElement = null
      let chipHost = null
      let badgeElement = null
      let cleanupSplit = () => {}

      if (split) {
        rootElement = ownerDocument.createElement('div')
        rootElement.className =
          typeof dock.rootClassName === 'string' && dock.rootClassName !== ''
            ? dock.rootClassName
            : 'bio-cmd-dock'
        rootElement.setAttribute('data-role', readRole(roles, 'dock', 'command-dock'))

        mainElement = ownerDocument.createElement('div')
        mainElement.className = 'bio-cmd-dock-main'

        splitElement = ownerDocument.createElement('div')
        splitElement.className = readClassName(classNames, 'split') || 'bio-cmd-dock-vsplit'
        splitElement.setAttribute('data-role', readRole(roles, 'split', 'command-vsplit'))
        splitElement.title = t('command.split.resize-title')

        sideElement = ownerDocument.createElement('aside')
        sideElement.className = readClassName(classNames, 'side') || 'bio-cmd-dock-side'
        sideElement.setAttribute('data-role', readRole(roles, 'side', 'command-proposals'))
        const sideTitle = ownerDocument.createElement('div')
        sideTitle.className = readClassName(classNames, 'sideTitle') || 'bio-cmd-dock-side-title'
        sideTitle.textContent =
          dock.sidePanel !== null && typeof dock.sidePanel === 'object' &&
          typeof dock.sidePanel.title === 'string' && dock.sidePanel.title !== ''
            ? dock.sidePanel.title
            : t('command.side.title')
        chipHost = ownerDocument.createElement('div')
        chipHost.className = readClassName(classNames, 'chips') || 'bio-cmd-dock-chips'
        sideElement.append(sideTitle, chipHost)

        hintElement = ownerDocument.createElement('div')
        hintElement.className = readClassName(classNames, 'hint') || 'bio-cmd-dock-hint'
        hintElement.setAttribute('data-role', readRole(roles, 'hint', 'command-input-hint'))

        let sideWidth =
          typeof context?.tabWidth === 'function' ? context.tabWidth() : 240
        sideElement.style.setProperty('width', `${sideWidth}px`)

        let drag = null
        const onSplitMove = (event) => {
          if (drag === null) return
          const x = typeof event.clientX === 'number' ? event.clientX : drag.x
          const next = Math.max(160, Math.min(460, drag.width - (x - drag.x)))
          context?.setTabWidth?.(next)
          sideElement.style.setProperty('width', `${next}px`)
        }
        const onSplitUp = () => {
          if (drag === null) return
          drag = null
          ownerDocument.removeEventListener('mousemove', onSplitMove)
          ownerDocument.removeEventListener('mouseup', onSplitUp)
        }
        splitElement.addEventListener('mousedown', (event) => {
          event.preventDefault?.()
          if (typeof event.clientX !== 'number') return
          drag = {
            x: event.clientX,
            width:
              typeof context?.tabWidth === 'function' ? context.tabWidth() : sideWidth,
          }
          ownerDocument.addEventListener('mousemove', onSplitMove)
          ownerDocument.addEventListener('mouseup', onSplitUp)
        })
        cleanupSplit = () => {
          ownerDocument.removeEventListener('mousemove', onSplitMove)
          ownerDocument.removeEventListener('mouseup', onSplitUp)
        }
        // main 在壳建好后再补齐（保持 壳在左、侧栏在右）。
        rootElement.append(mainElement, hintElement)
      }

      const props = {
        ariaLabel: typeof dock.ariaLabel === 'string' ? dock.ariaLabel : t('command.input.aria'),
        label: typeof dock.label === 'string' ? dock.label : t('command.input.label'),
        // P346：公共键位文案由命令服务统一提供（2D/3D 同一份），provider
        // 只在 dock.hint 里追加自己的差异；显式空串表示“输入行不显示说明”。
        hint:
          typeof dock.hint === 'string'
            ? dock.hint
            : typeof service.keymap === 'function'
              ? service.keymap()
              : t('command.input.hint'),
        placeholder: typeof dock.placeholder === 'string' ? dock.placeholder : '',
        submitOnSpace: true,
        className: typeof dock.className === 'string' ? dock.className : '',
        entryClassName: typeof dock.entryClassName === 'string' ? dock.entryClassName : '',
        completion: (text) => service.complete(provider.id, text),
        // P342：↑/↓ 用命令库的 History（per-context、去重、容量、持久化）。
        recall: service.history(provider.id),
        onSubmit: (text) => {
          void execute(text)
        },
        onCancel: () => {
          void cancel()
        },
        ...(typeof dock.historyLimit === 'number' ? { historyLimit: dock.historyLimit } : {}),
        ...(Array.isArray(dock.recallKinds) ? { recallKinds: dock.recallKinds } : {}),
        ...(dock.completionOnInput === true ? { completionOnInput: true } : {}),
        ...(typeof dock.optionDataRole === 'string' && dock.optionDataRole !== ''
          ? { optionDataRole: dock.optionDataRole }
          : {}),
        ...(typeof dock.chipDataRole === 'string' && dock.chipDataRole !== ''
          ? { chipDataRole: dock.chipDataRole }
          : {}),
        ...(split && hintElement !== null ? { promptTarget: hintElement } : {}),
        ...(split && chipHost !== null ? { chipsHost: chipHost } : {}),
        // 3D：键入逐字符预览 + 空 Backspace 交给选择/绘制会话 + Ctrl+L 同步消息缓冲。
        ...(typeof dock.onInput === 'function'
          ? {
              onInput: (text) => {
                try {
                  dock.onInput(text)
                } catch (error) {
                  console.warn(`[command] provider ${provider.id} 的键入回调失败`, error)
                }
              },
            }
          : {}),
        ...(typeof dock.onBackspace === 'function'
          ? {
              onBackspace: () => {
                try {
                  return dock.onBackspace() === true
                } catch (error) {
                  console.warn(`[command] provider ${provider.id} 的 Backspace 回调失败`, error)
                  return false
                }
              },
            }
          : {}),
        onClearHistory: () => {
          try {
            service.history(provider.id).clear?.()
          } catch (error) {
            console.warn(`[command] provider ${provider.id} 的历史清理失败`, error)
          }
          try {
            dock.onClearHistory?.()
          } catch (error) {
            console.warn(`[command] provider ${provider.id} 的清屏回调失败`, error)
          }
        },
        ...(dock.pick === 'execute'
          ? {
              onPick: (candidate) => {
                void execute(
                  candidate !== null && typeof candidate === 'object' &&
                    typeof candidate.value === 'string'
                    ? candidate.value
                    : '',
                )
              },
            }
          : {}),
      }

      const handle = CommandDock(props, { doc: ownerDocument })

      const applyBadge = (state) => {
        const next =
          state !== null && typeof state === 'object' && typeof state.kind === 'string'
            ? state
            : { kind: 'idle' }
        lastBadge = next
        if (badgeElement !== null) {
          badgeElement.textContent = typeof next.text === 'string' ? next.text : ''
          badgeElement.className = `${readClassName(classNames, 'badge') || 'bio-cmd-dock-badge'} is-${next.kind}`
          badgeElement.hidden = next.kind === 'idle'
        }
        try {
          context?.updateBadge?.()
        } catch (error) {
          console.warn(`[command] provider ${provider.id} 的徽标刷新失败`, error)
        }
      }

      const setPrompt = (prompt, active) => {
        if (typeof prompt === 'string') {
          const isActive = active === true
          handle.setPrompt({
            text: prompt,
            active: isActive,
            chips: isActive ? defaultChipActions() : [],
          })
          return
        }
        if (prompt === null || typeof prompt !== 'object') {
          handle.setPrompt(null)
          return
        }
        const isActive = prompt.active !== false
        const richChips = Array.isArray(prompt.chips)
          ? prompt.chips
          : isActive
            ? defaultChipActions()
            : []
        handle.setPrompt({
          text: typeof prompt.text === 'string' ? prompt.text : '',
          active: isActive,
          chips: richChips,
        })
      }

      const activate = () => {
        try {
          context.expand?.()
          context.activate?.()
        } catch {
          // 旧宿主的 dock 上下文没有这两个方法：标签仍在，只是不主动切换。
        }
      }

      // split：壳建好后再装进 main 左半，并补业务定位器/类名与徽标。
      if (split && rootElement !== null && mainElement !== null) {
        mainElement.append(handle.element)
        const shellClass = readClassName(classNames, 'shell')
        if (shellClass !== '') addClass(handle.element, shellClass)
        if (sideElement !== null && splitElement !== null) {
          mainElement.append(splitElement, sideElement)
        }
        addClass(handle.historyElement, readClassName(classNames, 'history'))
        addClass(handle.input, readClassName(classNames, 'input'))
        addClass(handle.inputRow, readClassName(classNames, 'inputRow'))
        addClass(handle.completionElement, readClassName(classNames, 'completion'))
        handle.historyElement.setAttribute('data-role', readRole(roles, 'history', 'command-history'))
        handle.input.setAttribute('data-role', readRole(roles, 'input', 'command-input'))
        handle.input.setAttribute('aria-label', props.ariaLabel)
        handle.inputRow.setAttribute(
          'data-role',
          readRole(roles, 'inputRow', 'command-input-row'),
        )
        handle.completionElement.setAttribute(
          'data-role',
          readRole(roles, 'completion', 'command-completion'),
        )
        handle.completionElement.setAttribute('aria-label', t('command.completion.aria'))
        if (dock.showBadge === true) {
          badgeElement = ownerDocument.createElement('span')
          badgeElement.className = `${readClassName(classNames, 'badge') || 'bio-cmd-dock-badge'} is-idle`
          badgeElement.setAttribute('data-role', readRole(roles, 'badge', 'command-badge'))
          badgeElement.hidden = true
          handle.inputRow.append(badgeElement)
        }
        container.append(rootElement)
        if (typeof dock.badgeState === 'function') {
          try {
            applyBadge(dock.badgeState())
          } catch (error) {
            console.warn(`[command] provider ${provider.id} 的初始徽标读取失败`, error)
          }
        }
      } else {
        handle.element.dataset.role = readRole(roles, 'dock', DEFAULT_ROLES.dock)
        handle.historyElement.dataset.role = readRole(roles, 'history', DEFAULT_ROLES.history)
        handle.promptElement.dataset.role = readRole(roles, 'prompt', DEFAULT_ROLES.prompt)
        handle.input.dataset.role = readRole(roles, 'input', DEFAULT_ROLES.input)
        addClass(handle.historyElement, classNames.history)
        addClass(handle.promptElement, classNames.prompt)
        addClass(handle.input, classNames.input)
        container.append(handle.element)
      }

      const append = (kind, text) => {
        const value = typeof text === 'string' ? text : ''
        if (value.trim() === '') return
        handle.appendHistory({ kind, text: value })
      }

      const sink = {
        append,
        setPrompt,
        setBadge: applyBadge,
        activate,
        activateText(text) {
          activate()
          const value = typeof text === 'string' ? text : ''
          if (value === '') return
          handle.setValue(handle.value + value)
          handle.focus()
        },
        setValue(text) {
          handle.setValue(typeof text === 'string' ? text : '')
        },
        value() {
          return handle.value
        },
        insertText(text) {
          const value = typeof text === 'string' ? text : ''
          if (value === '') return
          const needsSpace = handle.value !== '' && !handle.value.endsWith(' ')
          handle.setValue(`${handle.value}${needsSpace ? ' ' : ''}${value}`)
          handle.focus()
          if (dock.completionOnInput === true) {
            try {
              handle.setCompletions(service.complete(provider.id, handle.value))
            } catch (error) {
              console.warn(`[command] provider ${provider.id} 的 chips 补全刷新失败`, error)
            }
          }
        },
        submit(text) {
          handle.submit(typeof text === 'string' ? text : undefined)
        },
        focus() {
          handle.focus()
        },
        open() {
          activate()
          handle.focus()
          return true
        },
        close() {
          handle.setValue('')
          handle.closeCompletions?.()
          handle.input?.blur?.()
          return true
        },
        isOpen() {
          try {
            return context.isActive?.() === true && context.isCollapsed?.() !== true
          } catch {
            return false
          }
        },
        clearHistory() {
          handle.clearHistory()
        },
        completionState() {
          const state = handle.completionState?.()
          return state !== null && typeof state === 'object'
            ? state
            : { open: false, index: -1, candidates: [] }
        },
      }

      let unsubscribe = null
      if (typeof dock.subscribe === 'function') {
        try {
          const off = dock.subscribe(sink, context)
          if (typeof off === 'function') unsubscribe = off
        } catch (error) {
          console.warn(`[command] provider ${provider.id} 的 dock 订阅失败`, error)
        }
      }
      // 面板可能比命令晚挂：挂载时把当前提示补一次。
      if (typeof dock.initialPrompt === 'function') {
        try {
          const prompt = dock.initialPrompt()
          if (prompt !== null && typeof prompt === 'object') {
            if (typeof prompt.text === 'string') {
              setPrompt(prompt, prompt.active !== false)
            }
          }
        } catch (error) {
          console.warn(`[command] provider ${provider.id} 的首屏提示读取失败`, error)
        }
      }

      ui = {
        container,
        context,
        dock: handle,
        append,
        setPrompt,
        activate,
      }

      return () => {
        if (typeof unsubscribe === 'function') unsubscribe()
        cleanupSplit()
        ui = null
        handle.destroy()
        // split 骨架的根节点是薄插件建的（壳只删自己的节点），必须一起摘掉。
        rootElement?.remove?.()
      }
    },

    focus() {
      if (ui === null) return
      ui.activate()
      ui.dock.focus()
    },

    typeText(text) {
      if (ui === null) return
      ui.dock.setValue(ui.dock.value + String(text ?? ''))
      ui.dock.focus()
    },

    /** 视口里敲普通字符时调用：切到命令标签并写入字符。 */
    activateText(text) {
      if (ui === null) return
      ui.activate()
      this.typeText(text)
    },

    badge() {
      try {
        const state = dock.badgeState?.()
        if (state !== null && typeof state === 'object' && typeof state.kind === 'string') {
          return state
        }
      } catch (error) {
        console.warn(`[command] provider ${provider.id} 的徽标求值失败`, error)
      }
      return lastBadge
    },
  }
}

/**
 * 插件的客户端组件。
 *
 * `apply` 返回卸载函数：撤销能力声明、provider 订阅与 dock 标签。这样
 * profile 热改 / 插件禁用后不会留下指向已注销 provider 的空标签。
 */
const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    const service = api?.commands
    if (
      service === null ||
      typeof service !== 'object' ||
      typeof service.registerProvider !== 'function' ||
      typeof service.subscribeProviders !== 'function'
    ) {
      console.warn(
        '[command] 宿主没有 api.commands 命令服务：命令坞不注册（需要宿主提供 CommandService）。',
      )
      return () => {}
    }

    const disposers = []
    disposers.push(service.declareCapability?.(COMMAND_DOCK_CAPABILITY) ?? (() => {}))
    if (typeof api.injectStylesOnce === 'function') {
      const offDockStyles = api.injectStylesOnce('bio-plugin-command.dock', COMMAND_DOCK_STYLES)
      if (typeof offDockStyles === 'function') disposers.push(offDockStyles)
    }

    let tabDisposer = null
    let activeProviderId = null

    const removeTab = () => {
      if (typeof tabDisposer === 'function') tabDisposer()
      tabDisposer = null
      activeProviderId = null
    }

    const sync = () => {
      const candidate = service
        .providers()
        .find(
          (provider) =>
            provider !== null &&
            typeof provider === 'object' &&
            provider.dock !== null &&
            typeof provider.dock === 'object',
        )
      if (candidate === undefined) {
        removeTab()
        return
      }
      if (tabDisposer !== null && activeProviderId === candidate.id) return
      removeTab()
      const tab = createCommandTab(service, candidate, api)
      if (typeof api.registerDockTab !== 'function') {
        console.warn('[command] 当前宿主没有底部 dock API（registerDockTab），命令坞不可用')
        return
      }
      // 同一 dock 里已有同 key 标签（例如三维命令坞自己的 tab）时，
      // `registerDockTab` 会抛错；明确记录而不是留一条重复标签。
      try {
        tabDisposer = api.registerDockTab(tab)
        activeProviderId = candidate.id
      } catch (error) {
        tabDisposer = null
        activeProviderId = null
        console.warn(
          `[command] 注册「命令」标签失败（provider ${candidate.id}）：` +
            `${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    disposers.push(service.subscribeProviders(sync))
    sync()

    return () => {
      removeTab()
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // 卸载阶段单个失败不能阻止其余清理。
        }
      }
    }
  },
}

export default plugin
