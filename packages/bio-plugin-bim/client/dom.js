/**
 * 面板 DOM 小工具（不 import bio-ui：客户端插件唯一的宿主契约是 facade）。
 *
 * 所有创建都从 `container.ownerDocument` 出发，而不是全局 `document`：
 * 这样假 DOM（Node 测试）与真实浏览器走同一份代码路径。
 */

import { BIM_STYLES } from './styles.js'

/** 创建元素并可选设置 class / 文本。 */
export function createEl(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== undefined && className !== '') element.className = className
  if (text !== undefined && text !== null) element.textContent = String(text)
  return element
}

/** 清空子节点；假 DOM 也实现了 `replaceChildren`。 */
export function clearNode(node) {
  if (node === null || node === undefined) return
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren()
    return
  }
  while (node.childNodes.length > 0) {
    node.removeChild(node.childNodes[0])
  }
}

/**
 * 注入面板样式（幂等）。
 *
 * 只走宿主 `api.injectStylesOnce`（P0 统一注入器）。**不再**在面板里
 * `createElement('style')` 兜底——那会被设计 token 门禁判为裸样式注入
 * （`styleTag`），而且会让"同一个组件有两套注入路径"重新扩散。宿主没有
 * 注入器时（极旧宿主/纯逻辑测试）就不注入样式，结构与交互仍然可用。
 */
export function injectPanelStyles(api) {
  if (typeof api?.injectStylesOnce === 'function') {
    try {
      return api.injectStylesOnce('bio-plugin-bim.styles', BIM_STYLES)
    } catch (error) {
      console.warn('[bio-plugin-bim] 注入面板样式失败', error)
    }
  }
  return () => {}
}
