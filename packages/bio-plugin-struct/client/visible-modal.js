/**
 * 视口键盘快捷键的“是否有模态遮挡”判断。
 *
 * 不能只用 `document.querySelector('[role="dialog"][aria-modal="true"], ...')`：
 * 设置面板等对话框常驻在 DOM 中，关闭时只是 `display:none`，但仍有
 * `role="dialog"` / `aria-modal="true"`。把它当成模态会让画布上的所有快捷键
 * （包括绘制轴线时的 Enter）一起失效。
 *
 * 这里只看真正显示出来的模态 / 遮罩；隐藏（`hidden`、`display:none`、
 * `visibility:hidden`、无布局盒）的节点不算。
 *
 * @param {Document|null|undefined} doc
 * @returns {boolean}
 */

/** 会拦截画布快捷键的模态 / 遮罩选择器。 */
export const VISIBLE_MODAL_SELECTOR =
  '[role="dialog"][aria-modal="true"], .bio-dialog-backdrop, .bio-concrete-mask, .bio-steel-mask'

/** 节点是否真的占据可见布局（没有 DOM/样式信息时保守视为可见）。 */
function nodeIsVisible(node, win) {
  if (node === null || typeof node !== 'object') return false
  if (node.hidden === true) return false

  if (win !== null && win !== undefined && typeof win.getComputedStyle === 'function') {
    try {
      const style = win.getComputedStyle(node)
      if (style !== null && style !== undefined) {
        if (style.display === 'none') return false
        if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
      }
    } catch {
      // 坏节点 / 测试替身：继续用布局盒判断。
    }
  }

  if (typeof node.getClientRects === 'function') {
    try {
      if (node.getClientRects().length === 0) return false
    } catch {
      // 没有布局信息时不要误判成可见模态。
    }
  } else if (typeof node.getBoundingClientRect === 'function') {
    try {
      const rect = node.getBoundingClientRect()
      if (rect === null || rect === undefined) return false
      if (!(rect.width > 0) || !(rect.height > 0)) return false
    } catch {
      // 同上。
    }
  }
  return true
}

/**
 * 文档中是否存在真正显示的模态 / 遮罩。
 *
 * @param {Document|null|undefined} doc
 * @returns {boolean}
 */
export function hasVisibleModal(doc) {
  if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') {
    return false
  }
  let nodes
  try {
    nodes = doc.querySelectorAll(VISIBLE_MODAL_SELECTOR)
  } catch {
    return false
  }
  if (nodes === null || nodes === undefined || typeof nodes.length !== 'number') return false
  const win = doc.defaultView
  for (let index = 0; index < nodes.length; index += 1) {
    if (nodeIsVisible(nodes[index], win)) return true
  }
  return false
}
