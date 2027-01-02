/**
 * 铝合金结构客户端的对话框/表单**最小 UI kit**。
 *
 * 为什么不 import bio-ui：客户端插件是宿主原样下发的浏览器模块，唯一契约
 * 是 ClientPluginApi；bio-ui 原语由宿主通过 facade 注入，但铝合金结构插件的
 * 对话框很简单（表单 + 表格），自己建 DOM 更省一层依赖，也避免与宿主的
 * 对话框实现互相耦合。
 *
 * 样式只用 --bio-* token（UI 规范硬规则）：颜色、间距、字号、控件高、
 * 圆角、阴影全部走变量；不写死色值/魔法字号。
 */

import { t } from './i18n.js'
import { FORM_STYLES } from './form-kit.js'

const STYLE_ID = 'bio-aluminum-design.styles'

/**
 * 内联 SVG 白名单净化（P324 A6）。
 *
 * el(..., { html }) 原来直接写 innerHTML：插件给的字符串里若混入
 * <script> / on* / <foreignObject> 就能在宿主页面执行脚本。铝合金结构
 * 客户端不依赖 bio-ui（浏览器模块），所以这里保留一份**同样的**白名单
 * 解析（与 bio-ui/src/svg-icon.ts 同一套规则）：只放行有限的 SVG 元素与
 * 属性，未知标签/事件属性/协议一律拒绝，重新拼字符串而不是信任原文。
 *
 * @param {unknown} value
 * @returns {string} 可安全赋给 innerHTML 的 SVG 字符串；非法输入返回 ''
 */
const ALLOWED_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'title', 'desc',
])
const ALLOWED_SVG_ATTRS = new Set([
  'xmlns', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'x2', 'y1', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'transform', 'offset',
  'stop-color', 'stop-opacity', 'clip-path', 'mask', 'id', 'class', 'role',
  'aria-hidden', 'focusable', 'preserveaspectratio',
])

export function sanitizeSvgMarkup(value) {
  if (typeof value !== 'string') return ''
  const source = value.trim()
  if (source === '' || source.length > 20000) return ''
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g
  const stack = []
  let result = ''
  let lastIndex = 0
  let sawRoot = false
  let match = tagPattern.exec(source)
  while (match !== null) {
    const raw = match[0]
    const name = (match[1] ?? '').toLowerCase()
    const body = match[2] ?? ''
    const selfClosing = match[3] === '/'
    const closing = raw.startsWith('</')
    if (!ALLOWED_SVG_TAGS.has(name)) return ''
    if (source.slice(lastIndex, match.index).trim() !== '') return ''
    lastIndex = tagPattern.lastIndex
    if (closing) {
      if (stack.pop() !== name) return ''
      result += `</${name}>`
      match = tagPattern.exec(source)
      continue
    }
    if (stack.length === 0) {
      if (name !== 'svg' || sawRoot) return ''
      sawRoot = true
    }
    let rebuilt = `<${name}`
    const attrPattern = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    let attr = attrPattern.exec(body)
    while (attr !== null) {
      const attrName = (attr[1] ?? '').toLowerCase()
      const attrValue = attr[2] ?? attr[3] ?? ''
      if (!ALLOWED_SVG_ATTRS.has(attrName)) return ''
      if (!safeSvgAttributeValue(attrName, attrValue)) return ''
      rebuilt += ` ${attrName}="${attrValue}"`
      attr = attrPattern.exec(body)
    }
    const leftover = body.replace(/([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
    if (leftover.trim() !== '') return ''
    rebuilt += selfClosing ? ' />' : '>'
    if (!selfClosing) stack.push(name)
    result += rebuilt
    match = tagPattern.exec(source)
  }
  if (!sawRoot || stack.length !== 0) return ''
  if (source.slice(lastIndex).trim() !== '') return ''
  return result
}

function safeSvgAttributeValue(name, value) {
  if (value.length > 4096) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(value)) return false
  if (/[<>"'\u0060]/.test(value)) return false
  if (/(?:javascript|data|vbscript)\s*:/i.test(value)) return false
  if (/url\s*\(/i.test(value.replace(/url\(\s*#[A-Za-z0-9_:-]+\s*\)/gi, ''))) return false
  if (name === 'id' && !/^[A-Za-z0-9_:-]{1,128}$/.test(value)) return false
  if (name === 'class' && !/^[A-Za-z0-9 _:-]{0,256}$/.test(value)) return false
  return true
}


export const ALUMINUM_STYLES = `
.bio-aluminum-mask{position:fixed;inset:0;background:var(--bio-overlay);z-index:40;display:flex;align-items:center;justify-content:center;padding:var(--bio-space-5)}
.bio-aluminum-dialog{background:var(--bio-panel);color:var(--bio-text);border:1px solid var(--bio-line);border-radius:var(--bio-radius-lg);box-shadow:var(--bio-shadow-strong);width:520px;max-width:92vw;max-height:88vh;min-height:160px;height:auto;overflow:hidden;display:flex;flex-direction:column;font:var(--bio-font-sm)/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
/* 宽度四档（规范 §4.4）：compact 400 / standard 520 / wide 720 / xwide 900；
   不再按窗口写 760/1080/1320 的散点宽度。高度 auto，长内容在 body 内滚动。 */
.bio-aluminum-dialog.is-compact{width:400px}
.bio-aluminum-dialog.is-wide{width:720px}
.bio-aluminum-dialog.is-xwide{width:900px}
.bio-aluminum-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--bio-space-3);min-height:32px;padding:var(--bio-space-2) var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
.bio-aluminum-title{font-size:var(--bio-font-md);font-weight:600}
.bio-aluminum-close{border:0;background:transparent;color:var(--bio-muted);font-size:var(--bio-font-lg);cursor:pointer;line-height:1;padding:var(--bio-space-1) var(--bio-space-2);border-radius:var(--bio-radius-sm)}
.bio-aluminum-close:hover{background:var(--bio-hover);color:var(--bio-text)}
/* 这个 body 是**无宿主时的自建壳**，所以 12px 内边距由它自己给；宿主壳的
   .bio-dialog-body 同样给 12px，插件内容不再叠加 padding，二者不会相加。 */
.bio-aluminum-body{flex:1 1 auto;overflow:auto;padding:var(--bio-dialog-padding);min-height:0}
.bio-aluminum-body > :only-child{min-width:0}
.bio-aluminum-foot{flex:0 0 44px;box-sizing:border-box;display:flex;align-items:center;justify-content:flex-end;gap:var(--bio-space-2);padding:var(--bio-space-2) var(--bio-space-3);border-top:1px solid var(--bio-line)}
.bio-aluminum-btn{height:var(--bio-control-md);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-aluminum-btn:hover{background:var(--bio-hover);border-color:var(--bio-line-hover)}
.bio-aluminum-btn.primary{background:var(--bio-accent);border-color:var(--bio-accent);color:var(--bio-on-accent);font-weight:600}
.bio-aluminum-btn.primary:hover{background:var(--bio-accent-text-strong);color:var(--bio-on-accent)}
.bio-aluminum-btn.danger{color:var(--bio-error-text);border-color:var(--bio-warn-border)}
.bio-aluminum-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-aluminum-input,.bio-aluminum-select{height:var(--bio-control-md);padding:0 var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit;min-width:0}
.bio-aluminum-input:focus,.bio-aluminum-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-aluminum-check{display:flex;align-items:center;gap:var(--bio-space-2);font-size:var(--bio-font-sm)}
/* 结果筛选栏的标签（label 置顶的短控件），不是表单行内字段；保留独立类，
   避免为了它恢复已经删除的纵向 .bio-aluminum-field 布局。 */
.bio-aluminum-filter{display:flex;flex-direction:column;gap:2px;flex:0 0 auto;min-width:0}
.bio-aluminum-filter-label{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-aluminum-table{width:100%;border-collapse:collapse;font-size:var(--bio-font-xs)}
.bio-aluminum-table th,.bio-aluminum-table td{border-bottom:1px solid var(--bio-table-line);padding:var(--bio-space-1) var(--bio-space-2);text-align:left;vertical-align:middle;white-space:nowrap}
.bio-aluminum-table th{position:sticky;top:0;background:var(--bio-surface);background-color:var(--bio-surface);color:var(--bio-muted);font-weight:600;z-index:4;box-shadow:inset 0 -1px 0 var(--bio-line)}
.bio-aluminum-table tr:hover td{background:var(--bio-row-hover)}
.bio-aluminum-table tr.is-clickable{cursor:pointer}
.bio-aluminum-table tr.is-clickable:focus-visible{outline:2px solid var(--bio-focus-ring-soft);outline-offset:-2px}
.bio-aluminum-table td.num{text-align:right;font-variant-numeric:tabular-nums}
/* 胶囊例外：状态徽标是胶囊形标签，保留 999px。 */
.bio-aluminum-chip{display:inline-block;padding:0 var(--bio-space-2);border-radius:999px;border:1px solid var(--bio-line);font-size:var(--bio-font-xs);color:var(--bio-muted)}
.bio-aluminum-chip.ok{color:var(--bio-ok);border-color:var(--bio-ok)}
.bio-aluminum-chip.warn{color:var(--bio-warn);border-color:var(--bio-warn)}
.bio-aluminum-chip.error{color:var(--bio-error-text);border-color:var(--bio-error)}
.bio-aluminum-chip.muted{color:var(--bio-muted)}
.bio-aluminum-note{color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.55}
.bio-aluminum-error{color:var(--bio-error-text);font-size:var(--bio-font-xs);margin-top:var(--bio-space-2);white-space:pre-wrap}
.bio-aluminum-toolbar{display:flex;align-items:center;gap:var(--bio-space-2);flex-wrap:wrap;margin-bottom:var(--bio-space-3)}
.bio-aluminum-section{margin-top:var(--bio-space-4)}
.bio-aluminum-section > h4{margin:0 0 var(--bio-space-2);font-size:var(--bio-font-sm);color:var(--bio-text)}
.bio-aluminum-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--bio-text);font:var(--bio-font-xs)/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.bio-aluminum-panel-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--bio-space-2);padding:var(--bio-space-2) var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
.bio-aluminum-panel-body{flex:1 1 auto;overflow:auto;min-height:0;padding:var(--bio-space-2) var(--bio-space-3);display:flex;flex-direction:column}
.bio-aluminum-fill-table{flex:1 1 auto;min-height:0}
.bio-aluminum-tabs{flex:none;padding:0 var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
/* 标签按钮的度量/激活态由 bio-ui 的共享 .bio-tab 给。 */
.bio-aluminum-legend{display:flex;gap:var(--bio-space-3);align-items:center;color:var(--bio-muted);font-size:var(--bio-font-xs);margin-bottom:var(--bio-space-2)}
.bio-aluminum-legend i{display:inline-block;width:18px;height:3px;border-radius:var(--bio-radius-md);margin-right:var(--bio-space-1);vertical-align:middle}
.bio-aluminum-cloud{width:100%;height:auto;background:var(--bio-surface);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm)}
.bio-aluminum-empty{color:var(--bio-muted);padding:var(--bio-space-4);text-align:center;line-height:1.7}
/* P333：运行验算进度（不确定进度 + 已用时间）。 */
.bio-aluminum-progress{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:320px;padding:var(--bio-space-2) 0}
.bio-aluminum-progress-title{font-size:var(--bio-font-sm);font-weight:600}
.bio-aluminum-progress-stage,.bio-aluminum-progress-elapsed{color:var(--bio-muted);font-size:var(--bio-font-xs)}
/* 胶囊例外：进度轨道是胶囊形，保留 999px。 */
.bio-aluminum-progress-track{height:6px;border-radius:999px;background:var(--bio-surface);overflow:hidden}
/* 胶囊例外：进度条贴合胶囊轨道，保留 999px。 */
.bio-aluminum-progress-bar{width:35%;height:100%;border-radius:999px;background:var(--bio-accent);animation:bio-aluminum-progress-slide 1.2s ease-in-out infinite}
@keyframes bio-aluminum-progress-slide{0%{transform:translateX(-120%)}100%{transform:translateX(320%)}}
@media (prefers-reduced-motion:reduce){.bio-aluminum-progress-bar{animation:none;width:100%;opacity:.55}}
/* P333：D/C 统计图与详情对话框。 */
.bio-aluminum-stats{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:0}
.bio-aluminum-stat-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:var(--bio-space-2)}
.bio-aluminum-stat-card{border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);padding:var(--bio-space-2);background:var(--bio-surface);min-width:0}
.bio-aluminum-stat-card b{display:block;font-size:var(--bio-font-md);font-variant-numeric:tabular-nums}
.bio-aluminum-stat-card span{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-aluminum-chart{width:100%;height:auto;background:var(--bio-surface);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm)}
.bio-aluminum-chart text{fill:var(--bio-muted);font-size:10px}
.bio-aluminum-chart .bio-aluminum-chart-axis{stroke:var(--bio-line)}
.bio-aluminum-chart .bio-aluminum-chart-limit{stroke:var(--bio-warn);stroke-dasharray:4 4}
.bio-aluminum-chart .bio-aluminum-chart-point{fill:var(--bio-ok)}
.bio-aluminum-chart .bio-aluminum-chart-point.is-warn{fill:var(--bio-warn)}
.bio-aluminum-chart .bio-aluminum-chart-point.is-error{fill:var(--bio-error)}
.bio-aluminum-chart .bio-aluminum-chart-bar{fill:var(--bio-accent)}
.bio-aluminum-chart .bio-aluminum-chart-point.is-ok{fill:var(--bio-ok)}
.bio-aluminum-chart .bio-aluminum-chart-point.is-muted{fill:var(--bio-muted)}
.bio-aluminum-chart .bio-aluminum-chart-bar.is-ok{fill:var(--bio-ok)}
.bio-aluminum-chart .bio-aluminum-chart-bar.is-warn{fill:var(--bio-warn)}
.bio-aluminum-chart .bio-aluminum-chart-bar.is-error{fill:var(--bio-error)}
.bio-aluminum-chart .bio-aluminum-chart-bar.is-muted{fill:var(--bio-muted)}
.bio-aluminum-chart .bio-aluminum-chart-bin.is-ok{fill:var(--bio-ok)}
.bio-aluminum-chart .bio-aluminum-chart-bin.is-warn{fill:var(--bio-warn)}
.bio-aluminum-chart .bio-aluminum-chart-bin.is-error{fill:var(--bio-error)}
.bio-aluminum-chart .bio-aluminum-chart-bin.is-muted{fill:var(--bio-muted)}
.bio-aluminum-panel .is-dc.is-ok,.bio-aluminum-detail .is-dc.is-ok{color:var(--bio-ok)}
.bio-aluminum-panel .is-dc.is-warn,.bio-aluminum-detail .is-dc.is-warn{color:var(--bio-warn)}
.bio-aluminum-panel .is-dc.is-error,.bio-aluminum-detail .is-dc.is-error{color:var(--bio-error);font-weight:600}
.bio-aluminum-panel .is-dc.is-muted,.bio-aluminum-detail .is-dc.is-muted{color:var(--bio-muted)}

.bio-aluminum-detail{display:flex;flex-direction:column;height:100%;min-height:0}
.bio-aluminum-detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--bio-space-2) var(--bio-space-4);margin-bottom:var(--bio-space-3)}
.bio-aluminum-detail-kv{display:flex;justify-content:space-between;gap:var(--bio-space-2);border-bottom:1px dashed var(--bio-line);padding:2px 0;font-size:var(--bio-font-xs)}
.bio-aluminum-detail-kv span:first-child{color:var(--bio-muted)}
.bio-aluminum-detail-kv span:last-child{font-variant-numeric:tabular-nums;text-align:right}
/* P340：设计输入/截面/流程图/表格作为平行标签页；表格页签在弹窗可视高度内
   内部滚动（.is-table 不再让外层 pane 滚动），设计输入等长内容仍可滚动。 */
.bio-aluminum-detail-pane{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column}
.bio-aluminum-detail-pane.is-table{overflow:hidden}
.bio-aluminum-detail-pane > .bio-aluminum-fill-table{flex:1 1 auto;min-height:0}
.bio-aluminum-detail-pane.is-table > .bio-aluminum-note{flex:none}
.bio-aluminum-detail-input-table td:last-child{font-variant-numeric:tabular-nums}
.bio-design-flow{overflow-x:auto;overflow-y:hidden;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);padding:var(--bio-space-2);margin-bottom:var(--bio-space-2)}
.bio-design-flow-svg{display:block}
.bio-design-flow-edge{stroke:var(--bio-line);stroke-width:1.4;fill:none}
.bio-design-flow-edge.is-active{stroke:var(--bio-accent);stroke-width:2.2}
.bio-design-flow-node rect{fill:var(--bio-control-bg);stroke:var(--bio-line);stroke-width:1}
.bio-design-flow-node.is-active rect{stroke:var(--bio-accent);stroke-width:2}
.bio-design-flow-node.is-idle{opacity:.55}
.bio-design-flow-node.is-pass rect{stroke:var(--bio-ok)}
.bio-design-flow-node.is-fail rect{stroke:var(--bio-error);stroke-width:2.4;fill:var(--bio-error-bg,var(--bio-control-bg))}
.bio-design-flow-node.is-skipped rect{stroke:var(--bio-warn);stroke-dasharray:4 3}
.bio-design-flow-node:focus{outline:none}
.bio-design-flow-node:focus rect{stroke-width:2.4;stroke-dasharray:3 2}
.bio-design-flow-node{cursor:pointer}
.bio-design-flow-label{fill:var(--bio-text);font-size:11px;font-weight:600}
.bio-design-flow-condition{fill:var(--bio-text);font-size:10px}
.bio-design-flow-provision{fill:var(--bio-muted);font-size:9px}
.bio-design-flow-status{font-size:9px;font-weight:600;fill:var(--bio-muted)}
.bio-design-flow-status.is-pass{fill:var(--bio-ok)}
.bio-design-flow-status.is-fail{fill:var(--bio-error)}
.bio-design-flow-status.is-skipped{fill:var(--bio-warn)}
.bio-design-flow-summary{min-height:2.8em;line-height:1.6}
.is-dc.is-ok{color:var(--bio-ok)}
.is-dc.is-warn{color:var(--bio-warn)}
.is-dc.is-error{color:var(--bio-error);font-weight:600}
.is-dc.is-muted{color:var(--bio-muted)}
td.is-governing{background:var(--bio-sel);font-weight:600}
.bio-aluminum-detail h4{margin:var(--bio-space-3) 0 var(--bio-space-2);font-size:var(--bio-font-sm)}
.bio-aluminum-segmented{display:inline-flex;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);overflow:hidden}
.bio-aluminum-segmented button{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:0;background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-aluminum-segmented button + button{border-left:1px solid var(--bio-line)}
.bio-aluminum-segmented button.is-active{background:var(--bio-sel);font-weight:600}
.bio-aluminum-pager{display:flex;align-items:center;gap:var(--bio-space-2);margin-top:var(--bio-space-2);color:var(--bio-muted);font-size:var(--bio-font-xs)}
` + FORM_STYLES

/** 注入一次样式；宿主没有 injectStylesOnce 时退化为 <style>（测试/旧宿主）。 */
export function ensureStyles(api, doc = globalThis.document) {
  if (doc === undefined) return
  if (typeof api?.injectStylesOnce === 'function') {
    api.injectStylesOnce(STYLE_ID, ALUMINUM_STYLES, { doc })
    return
  }
  if (doc.getElementById(STYLE_ID) !== null) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = ALUMINUM_STYLES
  doc.head.appendChild(style)
}

/** 建元素：el('div', {class:'x', onclick:fn}, [child, 'text'])。 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'html') {
      // 只接受白名单 SVG；非法串不写 innerHTML（P324 A6）。
      const clean = sanitizeSvgMarkup(value)
      if (clean !== '') node.innerHTML = clean
    }
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (key === 'value') node.value = value
    else if (key === 'checked') node.checked = value === true
    else if (key === 'selected') node.selected = value === true
    else if (key === 'disabled') {
      // HTML 里 `disabled="false"` 仍然禁用按钮；false 必须**不写属性**。
      if (value === true) node.setAttribute('disabled', '')
    } else node.setAttribute(key, String(value))
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue
    // P318：原语句柄（NumberInput 等）也可以直接当子节点传——它们的根节点
    // 在 `.element` 上；裸 DOM 节点保持原样。
    if (typeof child === 'string') node.append(document.createTextNode(child))
    else node.append(child.element ?? child)
  }
  return node
}

/** 平台对话框壳打开序号（同一次会话里给每次打开一个唯一 id）。 */
let aluminumDialogSequence = 0

/**
 * 对话框：返回 {root, close, body, footer}。Esc / 遮罩点击关闭。
 *
 * P318：宿主提供 api.openDialogShell 时走平台统一壳（标题/说明/正文/页脚/
 * 错误条/尺寸档/焦点/单实例都由 bio-ui 负责）；旧宿主仍退回本文件的模态
 * 实现，行为（Esc、遮罩点击、焦点归还、onClose 只执行一次）保持一致。
 */
export function openDialog(api, options) {
  ensureStyles(api)
  const size = options.size ?? (options.wide === true ? 'wide' : 'standard')
  if (
    api !== null &&
    typeof api === 'object' &&
    typeof api.openDialogShell === 'function'
  ) {
    aluminumDialogSequence += 1
    const shell = api.openDialogShell({
      id: options.id ?? `bio-aluminum.dialog.${aluminumDialogSequence}`,
      title: options.title,
      size,
      ...(typeof options.width === 'number' ? { width: options.width } : {}),
      ...(typeof options.height === 'number' ? { height: options.height } : {}),
      modal: true,
      ...(options.content === undefined ? {} : { content: options.content }),
      ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
      className: 'bio-aluminum-dialog-shell',
    })
    // 兼容 P318 之前的验收/样式选择器：平台壳的类名是 `bio-aluminum-dialog-shell`，
    // 不是本文件 fallback 的 `bio-aluminum-dialog`/`bio-aluminum-foot`。补上语义类，
    // 让对话框在两种宿主下都能被 `.bio-aluminum-dialog` / `.bio-aluminum-foot` 选中。
    shell.root.classList.add('bio-aluminum-dialog')
    shell.footer.classList.add('bio-aluminum-foot')
    return {
      root: shell.root,
      body: shell.body,
      footer: shell.footer,
      close: () => shell.close(),
      setError: (message) => shell.setError(message),
      shell,
    }
  }

  const doc = document
  const titleId = `bio-aluminum-dialog-title-${Date.now()}`
  const closeButton = el('button', { class: 'bio-aluminum-close', type: 'button', 'aria-label': t('aluminum.ui.close'), text: '×' })
  const body = el('div', { class: 'bio-aluminum-body' })
  const footer = el('div', { class: 'bio-aluminum-foot' })
  const sizeClass = ['compact', 'standard', 'wide', 'xwide'].includes(size) ? `is-${size}` : 'is-standard'
  const dialog = el(
    'div',
    {
      class: `bio-aluminum-dialog ${sizeClass}`,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
    },
    [
      el('div', { class: 'bio-aluminum-head' }, [
        el('div', { class: 'bio-aluminum-title', id: titleId, text: options.title }),
        closeButton,
      ]),
      body,
      footer,
    ],
  )
  // 显式 width/height 只用于"必须定高"的窗口（结果对话框）；用 style 属性
  // 而不是 CSS 类，因为高度是调用方运行时给的（注释里说明理由）。宽度档位
  // 仍只走四档 class，避免业务再写散点宽度。
  const explicitStyle = [
    typeof options.width === 'number' && options.width > 0 ? `width:${Math.round(options.width)}px` : '',
    typeof options.height === 'number' && options.height > 0 ? `height:${Math.round(options.height)}px` : '',
  ]
    .filter((part) => part !== '')
    .join(';')
  if (explicitStyle !== '') dialog.setAttribute('style', explicitStyle)
  const mask = el('div', { class: 'bio-aluminum-mask' }, [dialog])
  const previousActive = doc.activeElement
  // 关闭要**幂等**：Esc、遮罩、页脚按钮可能同时触发；`onClose` 只应执行一次
  // （结果对话框用它释放事件订阅，重复调用不能抛）。
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    doc.removeEventListener('keydown', onKeyDown, true)
    mask.remove()
    if (previousActive instanceof HTMLElement) previousActive.focus()
    if (typeof options.onClose === 'function') options.onClose()
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
  }
  closeButton.addEventListener('click', close)
  mask.addEventListener('mousedown', (event) => {
    if (event.target === mask) close()
  })
  doc.addEventListener('keydown', onKeyDown, true)
  doc.body.appendChild(mask)
  if (options.content !== undefined) body.append(options.content)
  return { root: dialog, body, footer, close }
}

/**
 * 在 footer 里加按钮。
 *
 * P318：有 api.ui.Button 时用统一原语（变体/尺寸/焦点环/禁用态只有一套），
 * 旧宿主仍是本文件的 .bio-aluminum-btn。返回原生按钮，旧调用点若需要
 * disabled 仍可直接改元素属性。
 */
export function addButton(api, footer, label, onClick, options = {}) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.Button === 'function') {
    const variant = options.primary === true ? 'primary' : options.danger === true ? 'danger' : 'secondary'
    const handle = ui.Button({
      label,
      variant,
      size: 'sm',
      disabled: options.disabled === true,
      onClick: async () => {
        try {
          await onClick()
        } catch (error) {
          options.onError?.(error instanceof Error ? error.message : String(error))
        }
      },
    })
    footer.append(handle.element)
    return handle.element
  }
  const button = el('button', {
    class: `bio-aluminum-btn${options.primary === true ? ' primary' : ''}${options.danger === true ? ' danger' : ''}`,
    type: 'button',
    text: label,
    disabled: options.disabled === true,
  })
  button.addEventListener('click', async () => {
    if (button.disabled) return
    try {
      await onClick(button)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      options.onError?.(message)
    }
  })
  footer.append(button)
  return button
}

/** 错误条：返回一个可更新的节点。 */
export function errorBox() {
  const node = el('div', { class: 'bio-aluminum-error', hidden: 'hidden' })
  return {
    node,
    show(message) {
      node.hidden = false
      node.textContent = message
    },
    clear() {
      node.hidden = true
      node.textContent = ''
    },
  }
}

/**
 * 把 `errorBox()` 接到对话框的错误出口（P325）。
 *
 * 有平台壳时错误显示在窗口顶部统一的 `role="alert"` 条里（位置/读屏顺序与
 * 其它插件一致），正文里的 `.bio-aluminum-error` 节点被摘掉、不再占位；
 * 旧窗口没有 `setError`，保持原来的内联错误条。
 *
 * 为什么原地改写 `error` 而不要求调用点换变量：5 个对话框里有十几个
 * `error.show/clear` 调用，逐个改既容易漏，也把"错误显示在哪"这个壳层
 * 决策泄漏到业务回调里。
 */
export function useDialogError(dialog, error) {
  if (dialog === null || typeof dialog !== 'object' || typeof dialog.setError !== 'function') {
    return error
  }
  try {
    error.node?.remove?.()
  } catch {
    // 节点可能已经不在 DOM 里（重复绑定）：不影响错误显示。
  }
  error.node.hidden = true
  const setError = (message) => {
    dialog.setError(typeof message === 'string' && message !== '' ? message : null)
  }
  error.show = (message) => setError(typeof message === 'string' ? message : String(message ?? ''))
  error.clear = () => setError(null)
  return error
}
