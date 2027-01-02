/**
 * 二维图纸的 `CommandProvider`（P342 / P346）。
 *
 * 迁移边界：**执行、取消、坐标/文字解析仍由视口负责**（视口是唯一状态源），
 * provider 只把既有能力按 `bio-command` 的契约暴露给宿主命令服务：
 *
 *  - `commands()`：从既有别名表派生命令定义（注册表/补全/`?` 帮助的唯一来源）；
 *  - `parse()`：复用 `resolveCommandInput`，输出 `extensions.cad2d`；
 *  - `execute()`：`?` 帮助交给宿主命令服务（注册表渲染），其余原样调用
 *    `viewport.runCommandLine(text)`（不改命令语义）；
 *  - `cancel()`：原样调用 `viewport.cancelCommand()`；
 *  - 补全：数据源是命令服务按注册表条目算好的候选；provider 只保留 2D 旧口径
 *    （别名前缀、返回短名），不再自带 `completionCandidates` 扫描别名表；
 *  - `historyContext`: `cad2d`——命令文本历史由命令服务的 `bio-command`
 *    History 持有（↑/↓ 回看），展示历史仍由视口事件流进 dock；
 *  - `dock`：只声明定位器/文案/事件桥，DOM 由 `bio-plugin-command` 建。
 *
 * 2D **不再自己注册 command dock tab**：注册权在薄插件，避免与 3D 的命令坞
 * 争同一个 dock key（`command`）。
 *
 * 保留的定位器（p314/p319/p328 回归依赖）：
 *  `[data-role="cad-command-dock|history|prompt|input"]`、
 *  `.bio-cad-cmd`、`.bio-cad-cmd-entry`、`.bio-cad-cmd-history|prompt|input`。
 */

import { COMMAND_ALIASES, resolveCommandInput } from './command-line.js'
import { COMMAND_INPUT_EVENT } from './dynamic-input.js'
import { t } from './i18n.js'

/** provider 的稳定 id（也是历史 context 的来源之一）。 */
export const CAD_COMMAND_PROVIDER_ID = 'bio-plugin-cad'

/** 命令文本历史的 context（与 3D 的 `cad3d` 隔离）。 */
export const CAD_COMMAND_HISTORY_CONTEXT = 'cad2d'

/** 命令标签的样式（只使用 token；根节点由 `CommandDock` 壳建）。 */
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

/** 中文别名优先作为标题，否则用最短别名/命令 id。 */
function titleOf(aliases) {
  const chinese = aliases.find((alias) => /[\u3400-\u9fff]/u.test(alias))
  if (chinese !== undefined) return chinese
  return [...aliases].sort((left, right) => left.length - right.length || left.localeCompare(right))[0]
}

/**
 * 从既有别名表派生命令定义。
 *
 * 只做**shape 适配**，不新增/改名命令：别名表仍是单一事实来源，派生结果
 * 按首次出现顺序稳定排序，供命令注册表与补全/`?` 帮助使用。分组标签放在
 * `meta.groupLabel`，由命令库渲染成帮助小标题（不新增领域命令表）。
 */
export function buildCadCommandDefinitions() {
  const groups = new Map()
  for (const [alias, commandId] of Object.entries(COMMAND_ALIASES)) {
    const entry = groups.get(commandId) ?? { commandId, aliases: [] }
    entry.aliases.push(alias)
    groups.set(commandId, entry)
  }
  return [...groups.values()].map((entry, index) => {
    const group = entry.commandId.startsWith('tool:')
      ? 'cad2d.tool'
      : entry.commandId.startsWith('snap:')
        ? 'cad2d.snap'
        : 'cad2d.command'
    const groupLabel =
      group === 'cad2d.tool' ? t("cad.provider.2d-tools") : group === 'cad2d.snap' ? t("cad.provider.2d-snap") : t("cad.provider.2d-commands")
    return {
      id: entry.commandId,
      title: titleOf(entry.aliases) ?? entry.commandId,
      aliases: entry.aliases,
      group,
      order: index,
      meta: { kind: 'cad2d', groupLabel },
    }
  })
}

const DEFINITIONS = Object.freeze(buildCadCommandDefinitions())

/**
 * 建立 2D 命令 provider。
 *
 * @param {object} options
 * @param {() => object | null} options.viewportOf 当前视口（换工作区会重挂）
 * @param {(message: string, kind?: string) => void} [options.notify] 视口不在时的出口
 * @param {(query: string) => string | null} [options.help] 宿主命令服务的帮助入口
 *   （内容来自 registry；旧宿主没有时退回视口的未知命令提示）
 * @param {string} [options.keymapText] 公共键位说明（命令服务统一提供）
 */
export function createCadCommandProvider({ viewportOf, notify = () => {}, help = null, keymapText = '' }) {
  const viewport = () => (typeof viewportOf === 'function' ? viewportOf() : null)
  const helpOf = typeof help === 'function' ? help : null

  /**
   * 帮助/提示走既有视口事件桥写进 dock 的展示历史：2D 的正常回显/结果都由
   * 视口 `emitMessage` 派发，帮助没有理由另开一条写历史的口子。
   */
  const emitMessage = (kind, text) => {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
    const detail = { kind, text: typeof text === 'string' ? text : '' }
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent('bio:draft-command-message', { detail })
          : { type: 'bio:draft-command-message', detail }
      window.dispatchEvent(event)
    } catch {
      // 老宿主/测试桩没有 CustomEvent：帮助文本仍会作为 execute 的 output 返回。
    }
  }

  const promptOf = () => {
    const target = viewport()
    if (target === null || typeof target.commandPrompt !== 'function') return null
    try {
      const prompt = target.commandPrompt()
      return prompt !== null && typeof prompt === 'object' ? prompt : null
    } catch {
      return null
    }
  }

  const buildRichChips = (chips) =>
    chips.map((chip) => ({
      label: String(chip.label ?? ''),
      ...(typeof chip.action === 'string' ? { action: chip.action } : {}),
      ...(typeof chip.title === 'string' ? { title: chip.title } : {}),
      pressed: chip.active === true,
      className: 'bio-cmd-dock-chip',
      onClick: () => {
        const target = viewport()
        if (target === null) return
        if (chip.action === 'cancel') target.cancelCommand?.()
        else if (chip.action === 'finish') target.runCommandLine?.('')
        else if (typeof chip.value === 'string') target.runCommandLine?.(chip.value)
      },
    }))

  return {
    id: CAD_COMMAND_PROVIDER_ID,
    label: t("cad.provider.2d-drawings"),
    historyContext: CAD_COMMAND_HISTORY_CONTEXT,

    commands: () => DEFINITIONS,

    /** 只解析，不执行：坐标/文字/别名的既有语义全部复用。 */
    parse(context) {
      const prompt = promptOf()
      const awaitingText = prompt?.step === 'text' || prompt?.awaitingText === true
      const scalarStep = prompt?.step === 'height' || prompt?.step === 'angle'
      const resolved = resolveCommandInput(context.raw, {
        awaitingText,
        sessionActive: prompt?.active === true,
        ...(Array.isArray(prompt?.toolOptions) ? { toolOptions: prompt.toolOptions } : {}),
        ...(prompt?.acceptsNumber === true || scalarStep ? { acceptsNumber: true } : {}),
      })
      return { cad2d: resolved, awaitingText }
    },

    /** 执行仍走旧入口：视口是唯一状态源，provider 不解释几何。 */
    execute(request) {
      const target = viewport()
      const text = typeof request.text === 'string' ? request.text : ''
      const trimmed = text.trim()
      // P346：`?` 帮助内容来自命令注册表（宿主命令服务渲染），不再往视口
      // 发一条“未知命令”；旧宿主没有帮助入口时保持原行为（交给视口）。
      if (trimmed.startsWith('?') && helpOf !== null) {
        let output = null
        try {
          output = helpOf(trimmed.slice(1).trim())
        } catch {
          output = null
        }
        if (typeof output === 'string' && output.trim() !== '') {
          emitMessage('info', output)
          return { ok: true, output, executed: false }
        }
      }
      if (target === null || typeof target.runCommandLine !== 'function') {
        const message = t("cad.provider.the-drawing-viewport-is-not-ready-yet-please-ope")
        notify(message, 'error')
        return { ok: false, message }
      }
      const result = target.runCommandLine(text)
      if (result !== null && typeof result === 'object') {
        return {
          ok: result.ok === true,
          ...(typeof result.message === 'string' ? { message: result.message } : {}),
          ...(result.ok === true ? { executed: true } : {}),
          data: result,
        }
      }
      return { ok: true, executed: true, data: result }
    },

    /** 取消仍走 `viewport.cancelCommand()`（含文字输入/点序/布局视口选择）。 */
    cancel() {
      const target = viewport()
      if (target !== null && typeof target.cancelCommand === 'function') {
        const result = target.cancelCommand()
        return {
          ok: true,
          ...(result !== null && typeof result === 'object' && typeof result.message === 'string'
            ? { message: result.message }
            : {}),
        }
      }
      return { ok: true }
    },

    /**
     * 补全：数据源是命令服务按注册表算好的候选（P346），provider 只保留
     * 2D 迁移前的**别名前缀**口径——Tab 补的是命令短名，不是 id/标题，也不
     * 把 id 包含匹配（`li` 不会冒出 `polyline`）当候选。
     */
    completion(text, items) {
      const prefix = typeof text === 'string' ? text.trim().toLowerCase() : ''
      if (prefix === '') return []
      return (Array.isArray(items) ? items : [])
        .filter((item) =>
          Array.isArray(item?.aliases)
            ? item.aliases.some(
                (alias) => typeof alias === 'string' && alias.toLowerCase().startsWith(prefix),
              )
            : false,
        )
        .map((item) => item.value)
    },

    dock: {
      tab: {
        // 由薄插件持有注册权；这里只声明稳定 id/key/排序。
        id: 'bio-plugin-command.command',
        key: 'command',
        title: t("cad.provider.command"),
        order: 90,
      },
      ariaLabel: t("cad.provider.command-input"),
      label: t("cad.provider.command-2"),
      // P346：公共键位由命令服务统一提供；2D 只补自己的差异（坐标输入）。
      hint:
        typeof keymapText === 'string' && keymapText !== ''
          ? t("cad.provider.p0-coordinates-x-y-dx-dy", { p0: String(keymapText) })
          : '',
      className: 'bio-cad-cmd',
      entryClassName: 'bio-cad-cmd-entry',
      classNames: {
        history: 'bio-cad-cmd-history',
        prompt: 'bio-cad-cmd-prompt',
        input: 'bio-cad-cmd-input',
      },
      roles: {
        dock: 'cad-command-dock',
        history: 'cad-command-history',
        prompt: 'cad-command-prompt',
        input: 'cad-command-input',
      },
      chips: [
        { label: t("cad.session.finish"), action: 'finish' },
        { label: t("cad.session.cancel"), action: 'cancel' },
      ],
      onBackspace() {
        return viewport()?.backspaceCommand?.() === true
      },
      /**
       * 命令坞输入变化：只派发 `bio:draft-command-input` 给视口的动态输入
       * HUD 做回显，不改变命令解析/提交链路（不要复用 `bio:draft-typing`，
       * 那条链路是"视口按键唤起命令栏"，双向接上会形成循环）。
       */
      onInput(text) {
        if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
          return
        }
        const detail = {
          providerId: CAD_COMMAND_PROVIDER_ID,
          text: typeof text === 'string' ? text : '',
        }
        try {
          const event =
            typeof CustomEvent === 'function'
              ? new CustomEvent(COMMAND_INPUT_EVENT, { detail })
              : { type: COMMAND_INPUT_EVENT, detail }
          window.dispatchEvent(event)
        } catch {
          // 老宿主/测试桩没有 CustomEvent：HUD 只是少一次回显，不影响输入。
        }
      },
      /** 视口事件桥：与旧 dock 完全相同的事件名与去抖语义。 */
      subscribe(sink) {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
          return () => {}
        }
        const onMessage = (event) => {
          const detail = event.detail ?? {}
          sink.append(typeof detail.kind === 'string' ? detail.kind : 'result', String(detail.text ?? ''))
        }
        const onPrompt = (event) => {
          const detail = event.detail ?? {}
          const text = String(detail.text ?? '')
          const active = detail.active === true
          if (Array.isArray(detail.chips) && detail.chips.length > 0) {
            sink.setPrompt({ text, active, chips: buildRichChips(detail.chips) }, active)
            return
          }
          sink.setPrompt(text, active)
        }
        const onTyping = (event) => {
          const text = event.detail?.text
          if (typeof text === 'string' && text !== '') sink.activateText(text)
        }
        window.addEventListener('bio:draft-command-message', onMessage)
        window.addEventListener('bio:draft-command-prompt', onPrompt)
        window.addEventListener('bio:draft-typing', onTyping)
        return () => {
          window.removeEventListener('bio:draft-command-message', onMessage)
          window.removeEventListener('bio:draft-command-prompt', onPrompt)
          window.removeEventListener('bio:draft-typing', onTyping)
        }
      },
      /** 面板可能比命令晚挂：首屏补齐当前提示。 */
      initialPrompt() {
        const prompt = promptOf()
        if (prompt === null) return null
        return {
          text: String(prompt.text ?? ''),
          active: prompt.active === true,
          ...(Array.isArray(prompt.chips) && prompt.chips.length > 0
            ? { chips: buildRichChips(prompt.chips) }
            : {}),
        }
      },
    },
  }
}
