/**
 * 三维建模的 `CommandProvider`（P344，命令运行时 Phase 3）。
 *
 * 迁移边界：**执行/取消/选择会话仍由现有 3D 模块负责**（`submitCommandLine`、
 * `cancelActiveCommand`、`selectionController`/`drawController`/曲面/网格/曲线
 * 提示会话），provider 只把既有能力按 `bio-command` 的契约暴露给宿主命令服务：
 *
 *  - `commands()`：从既有命令表 + 别名表派生定义（补全/注册表/会话用）；
 *  - `parse()`：复用 `parseCommandInput`（选项族/别名/`?`），输出
 *    `extensions.cad3d`；**不执行**；
 *  - `execute()`：复刻旧 dock 的 `submitCore` 顺序——交互会话拦截 → 空输入
 *    重复上一命令 → `?` 帮助 → 写事务闸门 → 执行 → 徽标/回显/重复状态；
 *  - `cancel()`：旧 Esc 语义（先取消交互会话，再取消运行中命令）；
 *  - `completion()`：既有富候选（别名 + 命令 id + 标题，最多 8 条）；
 *  - `historyContext`: `cad3d`——↑/↓ 回看改走 `bio-command` History（与 2D 的
 *    `cad2d` 同一口径）；展示历史仍由本 provider 的 sink 写进命令坞；
 *  - `dock`：只声明 split 骨架（壳 + 右侧执行器栏 + 说明行 + 徽标）与事件，
 *    DOM 由 `bio-plugin-command` 建。
 *
 * 3D **不再自己注册** `bio-plugin-cad3d.commandline` dock 标签：注册权归薄插件，
 * 同一时刻只有一条 `key=command` 标签。
 *
 * 保留的既有契约（P235/P289/P297/P298/P301/P328）：
 *  - 定位器：`command-dock|history|input|proposals|vsplit|input-hint|badge`、
 *    `cad3d-commandline`、候选行 `cad3d-commandline-choice` + `data-command-id`/
 *    `data-alias`；
 *  - 类名：`.bio-cmd-dock*`、`.bio-cad3d-commandline-*`；
 *  - 键盘：Enter 提交、空输入 Space 重复、Esc 先收候选再取消、空 Backspace
 *    交给会话、Ctrl+L 清屏；
 *  - 写事务拒绝时 `restoreDraft` 把草稿还给输入框；运行中/错误徽标最短显示
 *    600ms。
 */

import {
  COMMANDLINE_COMPLETION_LIMIT,
  COMMANDLINE_REPEAT_EMPTY_HINT,
  createRepeatState,
} from './geo-commandline.js'
import {
  COMMAND_DOCK_DEFAULT_OPTIONS,
  COMMAND_DOCK_MESSAGE_LIMIT,
  COMMAND_DOCK_MIN_BUSY_MS,
  commandBadgeState,
  createCommandMessages,
} from './geo-commandline-dock.js'
import { parseCommandInput } from './geo-commandoptions.js'

/** provider 的稳定 id（命令服务的 provider 键）。 */
export const CAD3D_COMMAND_PROVIDER_ID = 'bio-plugin-cad3d'

/** 命令文本历史的 context（与 2D 的 `cad2d` 隔离）。 */
export const CAD3D_COMMAND_HISTORY_CONTEXT = 'cad3d'

/** 命令标签的稳定 id/key（注册权在 `bio-plugin-command`）。 */
export const CAD3D_COMMAND_DOCK_TAB_ID = 'bio-plugin-command.command'
export const CAD3D_COMMAND_DOCK_TAB_KEY = 'command'

function warn(message, error) {
  console.warn(`[bio-plugin-cad3d] ${message}`, error)
}

/** 交互会话的默认提示（旧 dock 原样保留）。 */
const DEFAULT_INPUT_HINT =
  '输入命令 / 别名 / 坐标；? 查看帮助，Space 重复上一命令'

function chipLabel(chip) {
  return typeof chip?.label === 'string' ? chip.label : String(chip?.value ?? '')
}

/**
 * 建立 3D 命令 provider。
 *
 * @param {object} options
 * @param {() => Array<{id:string,title?:string}>} options.getCatalog 已注册命令表
 * @param {() => Record<string,string>} options.getAliases 内置 + 自定义别名
 * @param {(text:string) => Array<object>} options.complete 既有富补全
 * @param {(text:string) => object} options.run 既有 `submitCommandLine`
 * @param {() => boolean} options.cancel 既有 `cancelActiveCommand`
 * @param {(text:string) => object|null} options.beforeSubmit 交互会话拦截
 * @param {() => boolean} options.beforeEscape 交互会话取消
 * @param {() => boolean} options.onBackspace 空 Backspace 交给会话
 * @param {(text:string) => boolean} options.onInput 逐字符预览
 */
export function createCad3dCommandProvider(options = {}) {
  const getCatalog = typeof options.getCatalog === 'function' ? options.getCatalog : () => []
  const getAliases = typeof options.getAliases === 'function' ? options.getAliases : () => ({})
  const complete = typeof options.complete === 'function' ? options.complete : () => []
  const run = typeof options.run === 'function' ? options.run : () => ({ ok: true })
  const cancelActive = typeof options.cancel === 'function' ? options.cancel : () => false
  const beforeSubmit = typeof options.beforeSubmit === 'function' ? options.beforeSubmit : null
  const beforeEscape = typeof options.beforeEscape === 'function' ? options.beforeEscape : null
  const onBackspace = typeof options.onBackspace === 'function' ? options.onBackspace : null
  const onInput = typeof options.onInput === 'function' ? options.onInput : null

  const messages = createCommandMessages()
  const repeat = createRepeatState()

  /** 当前挂载的 dock 输出口；未挂载时命令仍可经调试面执行。 */
  let sink = null
  /** 宿主 dock 上下文（写事务闸门/运行态/切标签/宽度持久化）。 */
  let dockContext = null
  let customPrompt = null
  let running = false
  let lastError = false
  let busyStarted = 0
  let busyTimer = null

  const mounted = () => sink !== null

  function setBadge(state) {
    try {
      sink?.setBadge?.(state)
    } catch (error) {
      warn('命令坞徽标更新失败', error)
    }
    try {
      dockContext?.updateBadge?.()
    } catch (error) {
      warn('dock 徽标刷新失败', error)
    }
  }

  function updateRunning(next) {
    running = next
    try {
      dockContext?.activity?.setRunning?.('command', next)
    } catch (error) {
      warn('命令运行态上报失败', error)
    }
    setBadge(commandBadgeState({ running, error: lastError }))
  }

  function startBusy() {
    busyStarted = Date.now()
    if (busyTimer !== null) {
      clearTimeout(busyTimer)
      busyTimer = null
    }
    updateRunning(true)
  }

  function finishBusy() {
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
    if (typeof busyTimer?.unref === 'function') busyTimer.unref()
  }

  function pushMessage(kind, text) {
    const value = typeof text === 'string' ? text : ''
    messages.push(kind, value)
    if (mounted()) {
      try {
        sink.append(kind, value)
      } catch (error) {
        warn('命令历史追加失败', error)
      }
    }
    return value
  }

  function echo(text) {
    return pushMessage('echo', text)
  }

  function chipsOf() {
    if (customPrompt !== null && Array.isArray(customPrompt.options)) {
      return customPrompt.options
    }
    return COMMAND_DOCK_DEFAULT_OPTIONS
  }

  function inputValue() {
    try {
      return typeof sink?.value === 'function' ? sink.value() : ''
    } catch {
      return ''
    }
  }

  function completionState() {
    try {
      const state = sink?.completionState?.()
      return state !== null && typeof state === 'object' ? state : null
    } catch {
      return null
    }
  }

  function defaultPrompt() {
    const state = completionState()
    if (state?.open === true && Array.isArray(state.candidates) && state.candidates.length > 0) {
      const row = state.candidates[state.index]
      if (row !== undefined) {
        const alias = typeof row.label === 'string' && row.label !== '' ? row.label : row.value
        return `补全：${alias} — ${row.title ?? ''}（Tab 回填 / Enter 执行）`
      }
    }
    const value = inputValue().trim()
    if (value === '') return DEFAULT_INPUT_HINT
    return `当前输入：${value}（Enter 执行，Esc 清空）`
  }

  function promptText() {
    const isCustomPrompt = customPrompt !== null
    const text =
      isCustomPrompt && typeof customPrompt.text === 'string' && customPrompt.text !== ''
        ? customPrompt.text
        : defaultPrompt()
    const inline = isCustomPrompt ? chipsOf() : []
    const optionText =
      inline.length === 0 ? '' : `（选项：${inline.map((chip) => chipLabel(chip)).join(' · ')}）`
    return `${text}${optionText}`
  }

  function insertText(text) {
    const value = typeof text === 'string' ? text : ''
    if (value === '') return
    if (typeof sink?.insertText === 'function') {
      sink.insertText(value)
      return
    }
    const current = inputValue()
    const needsSpace = current !== '' && !current.endsWith(' ')
    sink?.setValue?.(`${current}${needsSpace ? ' ' : ''}${value}`)
    sink?.focus?.()
  }

  function renderPrompt() {
    if (!mounted()) return
    const chips = chipsOf().map((chip) => ({
      label: chipLabel(chip),
      title: typeof chip.title === 'string' ? chip.title : '',
      pressed: chip.active === true,
      className: 'bio-cmd-dock-chip',
      onClick: () => {
        if (typeof chip.run === 'function') {
          chip.run()
          return
        }
        insertText(typeof chip.value === 'string' ? chip.value : chipLabel(chip))
      },
    }))
    try {
      sink.setPrompt({ text: promptText(), active: true, chips })
    } catch (error) {
      warn('命令提示更新失败', error)
    }
  }

  function clearMessages() {
    messages.clear()
    try {
      sink?.clearHistory?.()
    } catch (error) {
      warn('命令历史清空失败', error)
    }
    pushMessage('hint', '命令历史已清空（Ctrl+L）。')
    renderPrompt()
  }

  /** 执行收尾：写历史消息、更新重复状态、清输入（壳自己清）、收/放徽标。 */
  function finish(result, text) {
    const outcome = result ?? { ok: true, output: '', executed: true }
    lastError = outcome.ok === false
    if (outcome.ok === true && outcome.executed === true) repeat.mark(text)
    if (typeof outcome.output === 'string' && outcome.output.trim() !== '') {
      pushMessage(outcome.ok === false ? 'error' : 'result', outcome.output)
    }
    const pending = outcome.pending
    if (pending !== null && typeof pending === 'object' && typeof pending.then === 'function') {
      pending
        .catch((error) => {
          lastError = true
          pushMessage('error', error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          finishBusy()
        })
    } else {
      finishBusy()
    }
    try {
      dockContext?.updateBadge?.()
    } catch {
      // 徽标刷新失败不影响命令结果。
    }
    return outcome
  }

  function runAndFinish(text) {
    startBusy()
    return finish(run(text), text)
  }

  /**
   * 命令提交的**唯一语义入口**：与 P328 的 `submitCore` 顺序一致。
   *
   * 服务已经先把原始文本记进 `bio-command` History；这里只负责展示回显、
   * 会话拦截、写事务闸门与执行。
   */
  function submitCore(raw) {
    const text = typeof raw === 'string' ? raw : ''
    const value = text.trim()
    // 交互命令优先接管：坐标输入、空 Enter 结束、C 闭合、选择阶段完成/取消。
    if (beforeSubmit !== null) {
      let intercepted = null
      try {
        intercepted = beforeSubmit(text)
      } catch (error) {
        warn('交互会话拦截失败', error)
      }
      if (intercepted !== null && intercepted !== undefined) {
        return finish(intercepted, text)
      }
    }
    if (value === '') {
      const last = repeat.resolve('')
      if (last === null) {
        pushMessage('hint', COMMANDLINE_REPEAT_EMPTY_HINT)
        renderPrompt()
        return { ok: false, output: COMMANDLINE_REPEAT_EMPTY_HINT, executed: false }
      }
      echo(last)
      return runAndFinish(last)
    }
    const isHelp = value.startsWith('?')
    if (!isHelp) {
      let release = null
      try {
        release = dockContext?.activity?.acquireWrite?.('command') ?? null
      } catch (error) {
        warn('写事务申请失败', error)
        release = null
      }
      const isWriting = dockContext?.activity?.isWriting?.() === true
      if (isWriting && release === null) {
        const message = 'AI 正在写入文档，暂不可执行命令。'
        lastError = true
        pushMessage('error', message)
        setBadge(commandBadgeState({ running: false, error: true }))
        return { ok: false, output: message, executed: false, restoreDraft: true }
      }
      if (release === null && typeof dockContext?.activity?.acquireWrite === 'function') {
        const message = '另一个写事务正在进行，暂不可执行命令。'
        lastError = true
        pushMessage('error', message)
        setBadge(commandBadgeState({ running: false, error: true }))
        return { ok: false, output: message, executed: false, restoreDraft: true }
      }
      startBusy()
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
    echo(value)
    return runAndFinish(value)
  }

  /**
   * Esc 的统一语义：先让交互会话取消（零写入），再取消运行中的命令。
   * 壳在候选列表打开时自己先收列表，不会走到这里；输入框清空也由壳负责。
   */
  function cancel() {
    if (beforeEscape !== null) {
      let handled = false
      try {
        handled = beforeEscape() === true
      } catch (error) {
        warn('交互会话取消失败', error)
      }
      if (handled) {
        lastError = false
        pushMessage('hint', '已取消当前命令。')
        renderPrompt()
        return { ok: true }
      }
    }
    if (running) {
      try {
        cancelActive()
      } catch (error) {
        warn('取消运行中命令失败', error)
      }
      updateRunning(false)
      lastError = false
      pushMessage('hint', '已取消当前命令。')
      return { ok: true }
    }
    return { ok: true }
  }

  /** 命令表：既有注册表 + 只读状态命令，别名按命令 id 归并。 */
  function commandDefinitions() {
    let catalog = []
    let aliases = {}
    try {
      catalog = getCatalog()
    } catch (error) {
      warn('读取命令表失败', error)
    }
    try {
      aliases = getAliases()
    } catch (error) {
      warn('读取命令别名失败', error)
    }
    const byId = new Map()
    for (const [alias, commandId] of Object.entries(
      aliases !== null && typeof aliases === 'object' ? aliases : {},
    )) {
      if (typeof alias !== 'string' || alias === '') continue
      if (typeof commandId !== 'string' || commandId === '') continue
      const list = byId.get(commandId) ?? []
      list.push(alias.toLowerCase())
      byId.set(commandId, list)
    }
    const definitions = []
    const seen = new Set()
    for (const entry of Array.isArray(catalog) ? catalog : []) {
      if (entry === null || typeof entry !== 'object') continue
      if (typeof entry.id !== 'string' || entry.id === '' || seen.has(entry.id)) continue
      seen.add(entry.id)
      const title =
        typeof entry.title === 'string' && entry.title !== '' ? entry.title : entry.id
      definitions.push({
        id: entry.id,
        title,
        aliases: byId.get(entry.id) ?? [],
        group: 'cad3d.command',
        order: definitions.length,
        description: `三维命令：${entry.id}`,
        meta: { kind: 'cad3d' },
      })
    }
    return definitions
  }

  const provider = {
    id: CAD3D_COMMAND_PROVIDER_ID,
    label: '三维建模',
    historyContext: CAD3D_COMMAND_HISTORY_CONTEXT,

    commands: () => commandDefinitions(),

    /** 只解析，不执行：选项族/别名/`?` 的既有语义全部复用。 */
    parse(context) {
      const raw = typeof context?.raw === 'string' ? context.raw : ''
      let parsed = null
      try {
        parsed = parseCommandInput(raw, { aliases: getAliases() })
      } catch (error) {
        warn('命令解析失败', error)
        parsed = { kind: 'invalid', message: '命令解析失败。', hint: '请检查输入后重试。' }
      }
      return { cad3d: parsed }
    },

    /** 执行仍走旧入口：provider 不解释几何，只负责旧 dock 的编排顺序。 */
    execute(request) {
      return submitCore(typeof request?.text === 'string' ? request.text : '')
    },

    cancel,

    /** 补全数据源与旧实现完全一致（别名/id/标题，最多 8 条）。 */
    completion(text) {
      let rows = []
      try {
        rows = complete(typeof text === 'string' ? text : '')
      } catch (error) {
        warn('命令补全失败', error)
        rows = []
      }
      return (Array.isArray(rows) ? rows : [])
        .slice(0, COMMANDLINE_COMPLETION_LIMIT)
        .map((row) => ({
          id: typeof row?.id === 'string' ? row.id : '',
          title: typeof row?.title === 'string' ? row.title : '',
          aliases: Array.isArray(row?.aliases) ? row.aliases : [],
          label: typeof row?.label === 'string' ? row.label : '',
          value:
            typeof row?.label === 'string' && row.label !== ''
              ? row.label
              : typeof row?.id === 'string'
                ? row.id
                : '',
          score: Number.isFinite(row?.score) ? row.score : 0,
          kind: 'command',
        }))
    },

    dock: {
      tab: {
        // 注册权在薄插件；这里只声明稳定 id/key/排序（命令在 AI 之前）。
        id: CAD3D_COMMAND_DOCK_TAB_ID,
        key: CAD3D_COMMAND_DOCK_TAB_KEY,
        title: '命令',
        icon: '>',
        order: 10,
        focusOnTyping: true,
      },
      layout: 'split',
      ariaLabel: '命令行',
      label: '>',
      // 键位提示由输入框下方说明行承担，输入行内不再重复一行。
      hint: '',
      placeholder: '',
      historyLimit: COMMAND_DOCK_MESSAGE_LIMIT,
      completionOnInput: true,
      pick: 'execute',
      optionDataRole: 'cad3d-commandline-choice',
      chipDataRole: 'command-chip',
      showBadge: true,
      rootClassName: 'bio-cmd-dock',
      className: '',
      entryClassName: 'bio-cmd-dock-entry',
      classNames: {
        shell: 'bio-cmd-dock-shell',
        history: 'bio-cmd-dock-history',
        input: 'bio-cmd-dock-input bio-cad3d-commandline-input',
        inputRow: 'bio-cmd-dock-input-row',
        completion: 'bio-cmd-dock-completion bio-cad3d-commandline-completion',
        side: 'bio-cmd-dock-side',
        sideTitle: 'bio-cmd-dock-side-title',
        chips: 'bio-cmd-dock-chips',
        split: 'bio-cmd-dock-vsplit',
        hint: 'bio-cmd-dock-hint',
        badge: 'bio-cmd-dock-badge',
      },
      roles: {
        dock: 'command-dock',
        history: 'command-history',
        input: 'cad3d-commandline',
        inputRow: 'command-input-row',
        completion: 'cad3d-commandline-completion',
        side: 'command-proposals',
        split: 'command-vsplit',
        hint: 'command-input-hint',
        badge: 'command-badge',
      },
      sidePanel: { title: '提示 / 选项' },

      /** 键入逐字符：复位错误徽标 + 预览钩子 + 刷新提示/候选。 */
      onInput(text) {
        lastError = false
        setBadge(commandBadgeState({ running, error: false }))
        if (onInput !== null) {
          try {
            onInput(typeof text === 'string' ? text : '')
          } catch (error) {
            warn('输入预览失败', error)
          }
        }
        renderPrompt()
      },

      /** 空输入 Backspace：交给选择/绘制会话；返回是否接管。 */
      onBackspace() {
        if (onBackspace === null) return false
        try {
          return onBackspace() === true
        } catch (error) {
          warn('Backspace 会话回退失败', error)
          return false
        }
      },

      /** Ctrl+L：壳已清展示历史、命令服务已清库历史；这里同步消息缓冲。 */
      onClearHistory() {
        messages.clear()
        pushMessage('hint', '命令历史已清空（Ctrl+L）。')
        renderPrompt()
      },

      /** 徽标求值（dock 标签重绘时读）。 */
      badgeState() {
        return commandBadgeState({ running, error: lastError })
      },

      /** 挂载：接 sink/context、回放缓存消息、订阅共享活动消息。 */
      subscribe(nextSink, context) {
        sink = nextSink
        dockContext = context ?? null
        for (const entry of messages.entries()) {
          try {
            sink.append(entry.kind, entry.text)
          } catch (error) {
            warn('命令历史回放失败', error)
          }
        }
        renderPrompt()
        let unsubscribe = null
        try {
          unsubscribe = context?.activity?.subscribeCommandMessages?.((message) => {
            if (message === null || typeof message !== 'object') return
            pushMessage(
              typeof message.kind === 'string' && message.kind !== '' ? message.kind : 'hint',
              typeof message.text === 'string' ? message.text : '',
            )
          })
        } catch (error) {
          warn('订阅共享命令消息失败', error)
        }
        pushMessage(
          'hint',
          '底部共享命令栏已就绪：输入 ? 查看命令；Enter 执行，空格重复，Ctrl+L 清屏。',
        )
        return () => {
          if (typeof unsubscribe === 'function') unsubscribe()
          if (sink === nextSink) {
            sink = null
            dockContext = null
          }
        }
      },

      /** 面板可能比命令晚挂：首屏补齐当前提示与默认选项。 */
      initialPrompt() {
        return { text: promptText(), active: true, chips: chipsOf().map((chip) => ({
          label: chipLabel(chip),
          title: typeof chip.title === 'string' ? chip.title : '',
          pressed: chip.active === true,
          className: 'bio-cmd-dock-chip',
          onClick: () => {
            if (typeof chip.run === 'function') {
              chip.run()
              return
            }
            insertText(typeof chip.value === 'string' ? chip.value : chipLabel(chip))
          },
        })) }
      },
    },
  }

  /**
   * 调试/验收控制面（与旧 `createCommandDockTab` 同名同形）。
   *
   * `index.js` 的 `window.__cad3dGeo.commandLine` 与各命令会话仍用这一层；
   * 渲染/输入委托给当前挂载的 sink，未挂载时退化为纯状态。
   */
  const controller = {
    focus() {
      try {
        sink?.focus?.()
      } catch (error) {
        warn('命令坞聚焦失败', error)
      }
    },

    badge() {
      return commandBadgeState({ running, error: lastError })
    },

    open() {
      try {
        return sink?.open?.() === true
      } catch (error) {
        warn('命令坞展开失败', error)
        return false
      }
    },

    close() {
      try {
        return sink?.close?.() === true
      } catch (error) {
        warn('命令坞收起失败', error)
        return true
      }
    },

    isOpen() {
      try {
        return sink?.isOpen?.() === true
      } catch {
        return false
      }
    },

    submitText(text) {
      return submitCore(text)
    },

    insertText(value) {
      insertText(value)
    },

    lastCommand() {
      return repeat.last()
    },

    markLastCommand(text) {
      return repeat.mark(typeof text === 'string' ? text : '')
    },

    repeatLastCommand() {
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
      return submitCore(last)
    },

    appendMessage(kind, text) {
      const value = typeof text === 'string' ? text.trim() : ''
      if (value === '') return false
      pushMessage(typeof kind === 'string' && kind !== '' ? kind : 'hint', value)
      renderPrompt()
      return true
    },

    dropdown() {
      const state = completionState()
      const rows =
        state !== null && Array.isArray(state.candidates)
          ? state.candidates.map((candidate) => ({
              id: typeof candidate?.id === 'string' ? candidate.id : candidate?.value ?? '',
              title: typeof candidate?.title === 'string' ? candidate.title : '',
              aliases: Array.isArray(candidate?.aliases) ? [...candidate.aliases] : [],
              label: typeof candidate?.label === 'string' ? candidate.label : candidate?.value ?? '',
              score: 0,
            }))
          : []
      return {
        active: state?.open === true,
        index: Number.isInteger(state?.index) ? state.index : 0,
        limit: 8,
        rows,
      }
    },

    messages() {
      return messages.entries()
    },

    clearMessages,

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

    prompt() {
      return {
        custom: customPrompt,
        text: promptText(),
        options: chipsOf(),
      }
    },

    noteDocumentChange() {
      try {
        dockContext?.activity?.noteDocumentChange?.()
      } catch (error) {
        warn('文档版本推进失败', error)
      }
    },

    dispose() {
      if (busyTimer !== null) {
        clearTimeout(busyTimer)
        busyTimer = null
      }
      sink = null
      dockContext = null
    },
  }

  return { provider, controller }
}
