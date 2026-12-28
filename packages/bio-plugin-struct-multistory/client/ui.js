/**
 * 多高层客户端的最小 DOM / 对话框适配层（不 import bio-ui、不 import 其它插件）。
 *
 * 颜色/间距/字号只用 `--bio-*` token；宿主 facade 的对话框 API 是可选契约。
 */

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
  if (typeof child === 'object' && child !== null) node.append(child)
}

/** 建元素：`el(document, 'td', { class, text, ...attrs, onclick }, [children])`。 */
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

/** 注入一次样式并返回清理句柄；宿主没有 `injectStylesOnce` 时退化为 `<style>`。 */
export function ensureStyles(api, styleId, styles, doc = globalThis.document) {
  if (doc === null || doc === undefined) return () => {}
  if (typeof api?.injectStylesOnce === 'function') {
    const dispose = api.injectStylesOnce(styleId, styles, { doc })
    return typeof dispose === 'function' ? dispose : () => {}
  }
  // 旧宿主没有 injectStylesOnce：不直接往页面塞 <style>（设计规范禁止裸
  // style 注入）；对话框仍可用，只是缺少本包的样式美化。
  return () => {}
}

/** 打开宿主对话框：优先统一壳，旧宿主退回 openDialog；都没有返回 null。 */
export function openHostDialog(api, options) {
  if (api !== null && typeof api === 'object' && typeof api.openDialogShell === 'function') {
    return api.openDialogShell(options)
  }
  if (api !== null && typeof api === 'object' && typeof api.openDialog === 'function') {
    return api.openDialog(options)
  }
  return null
}

/** 把错误写进平台错误条（若宿主提供）。 */
export function setDialogError(handle, message) {
  if (handle !== null && handle !== undefined && typeof handle.setError === 'function') {
    try {
      handle.setError(message ?? '')
      return true
    } catch {
      // 宿主错误条失败不影响正文错误块。
    }
  }
  return false
}

/** 通知宿主（失败不抛）。 */
export function notifyHost(api, message, kind = 'info') {
  try {
    if (typeof api?.notify === 'function') api.notify(message, kind)
  } catch {
    // 提示通道失败不能改变业务结果。
  }
}

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
