/**
 * 二维图纸的 `CommandProvider`（P342）。
 *
 * 迁移边界：**执行、取消、坐标/文字解析仍由视口负责**（视口是唯一状态源），
 * provider 只把既有能力按 `bio-command` 的契约暴露给宿主命令服务：
 *
 *  - `commands()`：从既有别名表派生命令定义（补全/会话/未来的 `?` 帮助用）；
 *  - `parse()`：复用 `resolveCommandInput`，输出 `extensions.cad2d`；
 *  - `execute()`：原样调用 `viewport.runCommandLine(text)`（不改命令语义）；
 *  - `cancel()`：原样调用 `viewport.cancelCommand()`；
 *  - `completion()`：既有 `completionCandidates`（别名前缀，行为不变）；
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

import { COMMAND_ALIASES, completionCandidates, resolveCommandInput } from './command-line.js'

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
 * 按首次出现顺序稳定排序，供命令注册表与补全兜底使用。
 */
export function buildCadCommandDefinitions() {
  const groups = new Map()
  for (const [alias, commandId] of Object.entries(COMMAND_ALIASES)) {
    const entry = groups.get(commandId) ?? { commandId, aliases: [] }
    entry.aliases.push(alias)
    groups.set(commandId, entry)
  }
  return [...groups.values()].map((entry, index) => ({
    id: entry.commandId,
    title: titleOf(entry.aliases) ?? entry.commandId,
    aliases: entry.aliases,
    group: entry.commandId.startsWith('tool:')
      ? 'cad2d.tool'
      : entry.commandId.startsWith('snap:')
        ? 'cad2d.snap'
        : 'cad2d.command',
    order: index,
    description: `二维命令：${entry.commandId}`,
    meta: { kind: 'cad2d' },
  }))
}

const DEFINITIONS = Object.freeze(buildCadCommandDefinitions())

/**
 * 建立 2D 命令 provider。
 *
 * @param {object} options
 * @param {() => object | null} options.viewportOf 当前视口（换工作区会重挂）
 * @param {(message: string, kind?: string) => void} [options.notify] 视口不在时的出口
 */
export function createCadCommandProvider({ viewportOf, notify = () => {} }) {
  const viewport = () => (typeof viewportOf === 'function' ? viewportOf() : null)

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

  return {
    id: CAD_COMMAND_PROVIDER_ID,
    label: '二维图纸',
    historyContext: CAD_COMMAND_HISTORY_CONTEXT,

    commands: () => DEFINITIONS,

    /** 只解析，不执行：坐标/文字/别名的既有语义全部复用。 */
    parse(context) {
      const prompt = promptOf()
      const resolved = resolveCommandInput(context.raw, {
        awaitingText: prompt?.step === 'text',
      })
      return { cad2d: resolved, awaitingText: prompt?.step === 'text' }
    },

    /** 执行仍走旧入口：视口是唯一状态源，provider 不解释几何。 */
    execute(request) {
      const target = viewport()
      const text = typeof request.text === 'string' ? request.text : ''
      if (target === null || typeof target.runCommandLine !== 'function') {
        const message = '图纸视口尚未就绪：请先打开一张图纸再输入命令'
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

    /** 补全数据源与旧实现完全一致（别名前缀、大小写不敏感）。 */
    completion(text) {
      return completionCandidates(text)
    },

    dock: {
      tab: {
        // 由薄插件持有注册权；这里只声明稳定 id/key/排序。
        id: 'bio-plugin-command.command',
        key: 'command',
        title: '命令',
        order: 90,
      },
      ariaLabel: '命令输入',
      label: '命令:',
      hint: 'Enter 执行 · Esc 取消 · ↑ 历史 · Tab 补全',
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
        { label: '完成', action: 'finish' },
        { label: '取消', action: 'cancel' },
      ],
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
          sink.setPrompt(String(detail.text ?? ''), detail.active === true)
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
        }
      },
    },
  }
}
