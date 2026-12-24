/**
 * 结构制图的最小 DOM/对话框适配层。
 *
 * 不 import `bio-ui`、不 import 其它插件的客户端：浏览器模块只通过宿主
 * facade 拿对话框能力，DOM 节点自己建。颜色/间距只用 `--bio-*` token。
 */

const STYLE_ID = 'bio-plugin-struct-drawings.styles'

/** 需要直接写属性的键（其余走 setAttribute）。 */
const PROPERTY_KEYS = new Set([
  'checked',
  'disabled',
  'hidden',
  'selected',
  'readOnly',
  'multiple',
  'value',
  'type',
  'id',
  'name',
  'title',
  'placeholder',
  'min',
  'max',
  'step',
  'for',
  'accept',
  'href',
  'download',
])

function appendChild(node, child) {
  if (child === null || child === undefined) return
  if (Array.isArray(child)) {
    for (const item of child) appendChild(node, item)
    return
  }
  if (typeof child === 'string' || typeof child === 'number') {
    node.append(node.ownerDocument.createTextNode(String(child)))
    return
  }
  if (typeof child === 'object' && child !== null) {
    node.append(child.element ?? child)
  }
}

/**
 * 建元素：`el(document, 'div', { class, text, ...attrs, onclick }, [children])`。
 *
 * 不提供 `html` 入口：用户文档里的名称/标题一律作为文本节点进入 DOM，SVG 预览
 * 才用 `innerHTML`（生成好的 SVG 已转义）。
 */
export function el(doc, tag, props = {}, children = []) {
  const node = doc.createElement(tag)
  const attributes = props !== null && typeof props === 'object' ? props : {}
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue
    if (key === 'class' || key === 'className') {
      node.className = String(value)
      continue
    }
    if (key === 'text') {
      node.textContent = String(value)
      continue
    }
    if (key === 'dataset' && typeof value === 'object') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        node.setAttribute(`data-${dataKey}`, String(dataValue))
      }
      continue
    }
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
      continue
    }
    if (PROPERTY_KEYS.has(key)) {
      node[key] = value
      continue
    }
    node.setAttribute(key, String(value))
  }
  appendChild(node, children)
  return node
}

/** 注入一次样式并返回清理句柄；宿主没有 `injectStylesOnce` 时退化为 `<style>`（旧宿主/测试）。 */
export function ensureStyles(api, styles, doc = globalThis.document) {
  if (doc === null || doc === undefined) return () => {}
  if (typeof api?.injectStylesOnce === 'function') {
    const dispose = api.injectStylesOnce(STYLE_ID, styles, { doc })
    return typeof dispose === 'function' ? dispose : () => {}
  }
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID) !== null) {
    return () => {}
  }
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = styles
  const parent = doc.head ?? doc.body ?? doc.documentElement
  if (parent !== null && parent !== undefined && typeof parent.append === 'function') {
    parent.append(style)
  }
  return () => {}
}

/**
 * 打开宿主对话框，优先统一壳（`openDialogShell`），旧宿主退回 `openDialog`。
 * 两者都没有时返回 `null`，由调用方 notify。
 */
export function openHostDialog(api, options) {
  if (api !== null && typeof api === 'object' && typeof api.openDialogShell === 'function') {
    return api.openDialogShell(options)
  }
  if (api !== null && typeof api === 'object' && typeof api.openDialog === 'function') {
    return api.openDialog(options)
  }
  return null
}

/** 把错误写进对话框的平台错误条（若宿主提供）；同时返回是否支持。 */
export function setDialogError(handle, message) {
  if (handle !== null && handle !== undefined && typeof handle.setError === 'function') {
    try {
      handle.setError(message ?? '')
      return true
    } catch {
      // 宿主错误条失败不影响我们自己的正文错误块。
    }
  }
  return false
}
