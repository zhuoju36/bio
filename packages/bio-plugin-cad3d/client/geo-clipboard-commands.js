/**
 * 剪贴板命令表 + 快捷键判定（P210）。
 *
 * 与 `geo-edit-commands.js` 的分工：
 *  - 那边是“变换/选择/视图”，每个命令都要求几何文档已加载；
 *  - 这里的复制/剪切/粘贴同样走功能区「编辑」组，但**不覆盖**既有
 *    `cad3d.edit.copy`（偏移复制对话框）——两者语义不同：一个建副本、一个
 *    只写剪贴板。命令 id 与标题都显式区分，避免用户/脚本混用。
 *
 * 本文件仍是**纯描述符 + 纯判定**：`enabled()/disabledReason()` 只看会话快照
 * 与一个 `hasClipboard()` 回调；真正的读写（localStorage、createBatch、
 * script delete）由 `index.js` 注入。快捷键只做“事件 → 动作”的翻译，不读
 * 浏览器剪贴板、不碰 DOM。
 */

import { selectedObjectIds } from './geo-commands.js'
import { editStateReason } from './geo-edit-commands.js'

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  'clipboard-copy':
    svg('<rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 12h6M9 16h6"/>'),
  'clipboard-cut':
    svg('<circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><path d="M8 7.5L20 19M8 16.5L20 5"/>'),
  'clipboard-paste':
    svg('<rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 4h6v3H9z"/><path d="M12 10v6M9 13l3 3 3-3"/>'),
  'clipboard-clear':
    svg('<rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 12l6 6M15 12l-6 6"/>'),
}

/** 命令 id：与既有 `cad3d.edit.copy`（偏移复制）区分，不复用同一个 id。 */
export const CLIPBOARD_COMMAND_IDS = Object.freeze({
  copy: 'cad3d.edit.copy-clipboard',
  cut: 'cad3d.edit.cut-clipboard',
  paste: 'cad3d.edit.paste-clipboard',
  clear: 'cad3d.edit.clipboard-clear',
})

/** 快捷键动作 → 命令 id；`index.js` 的 keydown 只认这张表。 */
export const CLIPBOARD_SHORTCUT_COMMAND_IDS = Object.freeze({
  copy: CLIPBOARD_COMMAND_IDS.copy,
  cut: CLIPBOARD_COMMAND_IDS.cut,
  paste: CLIPBOARD_COMMAND_IDS.paste,
})

/** 字母键 → 剪贴板动作（小写）。 */
const SHORTCUT_ACTIONS = Object.freeze({ c: 'copy', x: 'cut', v: 'paste' })

/**
 * 键盘事件 → 剪贴板动作；不匹配返回 null。
 *
 * 只认 Ctrl（Windows/Linux）或 ⌘（macOS）的 C/X/V，并且：
 *  - 带 Shift/Alt 时放行给浏览器（Ctrl+Shift+C 是 DevTools 等系统快捷键）；
 *  - 长按重复（`event.repeat`）不重复粘贴/剪切；
 *  - 不读 `clipboardData`：本功能是**应用内剪贴板**，与系统剪贴板互不干扰。
 *
 * @param {object} event 键盘事件（只需 key/ctrlKey/metaKey/shiftKey/altKey/repeat）
 * @returns {'copy'|'cut'|'paste'|null}
 */
export function clipboardShortcutAction(event) {
  if (event === null || typeof event !== 'object') return null
  if (event.defaultPrevented === true) return null
  if (event.altKey === true || event.shiftKey === true) return null
  if (event.ctrlKey !== true && event.metaKey !== true) return null
  if (event.repeat === true) return null
  const key = typeof event.key === 'string' ? event.key.toLowerCase() : ''
  return SHORTCUT_ACTIONS[key] ?? null
}

const BLOCKED_TAGS = new Set(['input', 'textarea', 'select'])

/**
 * 焦点是否在一个“不该抢快捷键”的位置：输入框/可编辑区域/对话框。
 *
 * 返回原因字符串（验收与调试可读）或 null。对话框按 `[data-geo-dialog]`
 * 识别（几何对话框都是 `<form data-geo-dialog="…">`），也兼容原生
 * `<dialog open>` 与 `role="dialog"`——焦点在对话框里的按钮上时，Ctrl+C
 * 不应该在背后的视口里建副本。
 *
 * @param {unknown} target 事件目标（Element 或 null）
 * @returns {string|null}
 */
export function shortcutBlockedReason(target) {
  if (target === null || typeof target !== 'object') return null
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  if (BLOCKED_TAGS.has(tag)) return '焦点在输入控件上'
  if (target.isContentEditable === true) return '焦点在可编辑区域上'
  if (typeof target.closest === 'function') {
    if (target.closest('[data-geo-dialog]') !== null) return '焦点在对话框里'
    if (target.closest('dialog[open]') !== null) return '焦点在对话框里'
    if (target.closest('[role="dialog"]') !== null) return '焦点在对话框里'
  }
  return null
}

/** 复制/剪切的启用条件；可用时返回 null。 */
export function clipboardCopyReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  return selectedObjectIds(state).length === 0
    ? '先选择要复制或剪切的几何对象。'
    : null
}

/** 粘贴的启用条件：文档就绪且剪贴板非空。 */
export function clipboardPasteReason(state, hasClipboard) {
  const base = editStateReason(state)
  if (base !== '') return base
  return hasClipboard === true
    ? null
    : '剪贴板为空：先复制或剪切对象（Ctrl+C / Ctrl+X）。'
}

/** 清空剪贴板：不依赖几何文档，只要求剪贴板里有内容。 */
export function clipboardClearReason(hasClipboard) {
  return hasClipboard === true ? null : '剪贴板已经是空的。'
}

/**
 * 构造剪贴板命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {() => boolean} options.hasClipboard 剪贴板是否有内容（命令表刷新用）
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   copy: () => Promise<object>|object,
 *   cut: () => Promise<object>|object,
 *   paste: () => Promise<object>|object,
 *   clear: () => object,
 * }} options.actions
 */
export function createGeoClipboardCommands({
  getState,
  hasClipboard,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const hasContent = typeof hasClipboard === 'function' ? hasClipboard : () => false

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '剪贴板操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command({ id, title, order, icon, reason, action, hint }) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-edit',
      groupLabel: '编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => reason() === null,
      disabledReason: () => reason() ?? '',
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  return [
    command({
      id: CLIPBOARD_COMMAND_IDS.copy,
      title: '复制到剪贴板',
      order: 561,
      icon: 'clipboard-copy',
      reason: () => clipboardCopyReason(getState()),
      action: () => actions.copy(),
      hint:
        '把选中对象及其依赖点/来源曲线写入应用内剪贴板（Ctrl+C）；不改文档、不进 undo，' +
        '跨文档可粘贴；与「复制…」的偏移复制是两件事',
    }),
    command({
      id: CLIPBOARD_COMMAND_IDS.cut,
      title: '剪切',
      order: 563,
      icon: 'clipboard-cut',
      reason: () => clipboardCopyReason(getState()),
      action: () => actions.cut(),
      hint: '复制选中对象到剪贴板后删除选区（一条 undo，Ctrl+X）；删除失败时剪贴板保留、文档不动',
    }),
    command({
      id: CLIPBOARD_COMMAND_IDS.paste,
      title: '粘贴',
      order: 565,
      icon: 'clipboard-paste',
      reason: () => clipboardPasteReason(getState(), hasContent()),
      action: () => actions.paste(),
      hint:
        '把剪贴板内容粘贴到当前文档：新 id、引用自包含、保持原坐标（Ctrl+V）；' +
        '一次批量创建 = 一条 undo；需要挪位置再用「移动…」',
    }),
    command({
      id: CLIPBOARD_COMMAND_IDS.clear,
      title: '清空剪贴板',
      order: 567,
      icon: 'clipboard-clear',
      reason: () => clipboardClearReason(hasContent()),
      action: () => actions.clear(),
      hint: '清空应用内剪贴板（只影响剪贴板，不改文档、不清选择）',
    }),
  ]
}
