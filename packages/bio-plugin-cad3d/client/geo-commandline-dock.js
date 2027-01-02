/**
 * 命令坞的**纯逻辑与呈现样式**（P235 / P328 / P344）。
 *
 * P344：3D 不再自己注册/渲染 `bio-plugin-cad3d.commandline` dock 标签——
 * 注册权归 `bio-plugin-command`，渲染拆成两层：
 *  - 本文件：消息环形缓冲、消息呈现、徽标映射、默认选项、样式（纯数据）；
 *  - `command-provider.js`：命令语义（执行/取消/会话拦截/写事务闸门/侧栏
 *    提示）与 `CommandProvider` 契约；
 *  - `bio-plugin-command`：把 provider 声明的 split 骨架画成 DOM（壳 + 右侧
 *    执行器栏 + 竖分隔条 + 说明行 + 徽标）。
 *
 * 因此本文件**不 import DOM、不建节点**，只导出 3D 命令坞需要的只读状态与
 * token-only 样式；旧 `createCommandDockTab` 已删除。
 */

import { t } from './i18n.js'

/** 命令历史消息保留条数（题目要求最近 100 条）。 */
export const COMMAND_DOCK_MESSAGE_LIMIT = 100

/** 命令执行中的最短徽标显示时间：避免同步命令一闪而过，也让用户看得见。 */
export const COMMAND_DOCK_MIN_BUSY_MS = 600

/** 默认可点击选项（P236 交互命令会通过 `setPrompt` 替换成命令专属选项）；函数以便语言切换后现算。 */
export function commandDockDefaultOptions() {
  return Object.freeze([
    { label: t('cad3d.commandline.help'), value: '?', title: t('cad3d.commandline.list-commands-and-options') },
    { label: 'undo', value: 'u', title: t('cad3d.commandline.undo-u-undo') },
    { label: 'redo', value: 'r', title: t('cad3d.commandline.redo-r-redo') },
    { label: 'zoom', value: 'ze', title: t('cad3d.commandline.zoom-extents-ze-zoom') },
    { label: 'cplane', value: 'cp', title: t('cad3d.commandline.cplane-status-cp-cplane') },
    { label: 'snap', value: 'snap on', title: t('cad3d.commandline.turn-snapping-on') },
    { label: 'display', value: 'display', title: t('cad3d.commandline.display-mode') },
    { label: 'section', value: 'section', title: t('cad3d.commandline.section') },
    { label: 'layer', value: 'layer list', title: t('cad3d.commandline.layer-list') },
    { label: 'alias', value: 'alias list', title: t('cad3d.commandline.custom-aliases') },
  ])
}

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
  if (running === true) return { kind: 'running', text: t('cad3d.commandline.running') }
  if (error === true) return { kind: 'error', text: t('cad3d.commandline.error') }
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
