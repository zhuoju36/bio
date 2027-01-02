/**
 * 混凝土客户端的对话框/表单**最小 UI kit**。
 *
 * 为什么不 import `bio-ui`：客户端插件是宿主原样下发的浏览器模块，唯一契约
 * 是 `ClientPluginApi`；`bio-ui` 原语由宿主通过 facade 注入，但混凝土插件的
 * 对话框很简单（表单 + 表格），自己建 DOM 更省一层依赖，也避免与宿主的
 * 对话框实现互相耦合。
 *
 * 样式只用 `--bio-*` token（UI 规范硬规则）：颜色、间距、字号、控件高、
 * 圆角、阴影全部走变量；不写死色值/魔法字号。
 */

import { t } from './i18n.js'
import { FORM_STYLES } from './form-kit.js'

const STYLE_ID = 'bio-concrete-design.styles'

export const CONCRETE_STYLES = `
.bio-concrete-mask{position:fixed;inset:0;background:var(--bio-overlay);z-index:40;display:flex;align-items:center;justify-content:center;padding:var(--bio-space-5)}
.bio-concrete-dialog{background:var(--bio-panel);color:var(--bio-text);border:1px solid var(--bio-line);border-radius:var(--bio-radius-lg);box-shadow:var(--bio-shadow-strong);width:520px;max-width:92vw;max-height:88vh;min-height:160px;height:auto;overflow:hidden;display:flex;flex-direction:column;font:var(--bio-font-sm)/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
/* 宽度四档（规范 §4.4）：compact 400 / standard 520 / wide 720 / xwide 900；
   不再按窗口写 760/1080/1320 的散点宽度。高度 auto，长内容在 body 内滚动。 */
.bio-concrete-dialog.is-compact{width:400px}
.bio-concrete-dialog.is-wide{width:720px}
.bio-concrete-dialog.is-xwide{width:900px}
.bio-concrete-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--bio-space-3);min-height:32px;padding:var(--bio-space-2) var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
.bio-concrete-title{font-size:var(--bio-font-md);font-weight:600}
.bio-concrete-close{border:0;background:transparent;color:var(--bio-muted);font-size:var(--bio-font-lg);cursor:pointer;line-height:1;padding:var(--bio-space-1) var(--bio-space-2);border-radius:var(--bio-radius-sm)}
.bio-concrete-close:hover{background:var(--bio-hover);color:var(--bio-text)}
/* 这个 body 是**无宿主时的自建壳**，所以 12px 内边距由它自己给；宿主壳的
   .bio-dialog-body 同样给 12px，插件内容不再叠加 padding，二者不会相加。 */
.bio-concrete-body{flex:1 1 auto;overflow:auto;padding:var(--bio-dialog-padding);min-height:0}
.bio-concrete-body > :only-child{min-width:0}
.bio-concrete-foot{flex:0 0 44px;box-sizing:border-box;display:flex;align-items:center;justify-content:flex-end;gap:var(--bio-space-2);padding:var(--bio-space-2) var(--bio-space-3);border-top:1px solid var(--bio-line)}
.bio-concrete-btn{height:var(--bio-control-md);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-concrete-btn:hover{background:var(--bio-hover);border-color:var(--bio-line-hover)}
.bio-concrete-btn.primary{background:var(--bio-accent);border-color:var(--bio-accent);color:var(--bio-on-accent);font-weight:600}
.bio-concrete-btn.primary:hover{background:var(--bio-accent-text-strong);color:var(--bio-on-accent)}
.bio-concrete-btn.danger{color:var(--bio-error-text);border-color:var(--bio-warn-border)}
.bio-concrete-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-concrete-input,.bio-concrete-select{height:var(--bio-control-md);padding:0 var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit;min-width:0}
.bio-concrete-input:focus,.bio-concrete-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-concrete-check{display:flex;align-items:center;gap:var(--bio-space-2);font-size:var(--bio-font-sm)}
/* 结果筛选栏的标签（label 置顶的短控件），不是表单行内字段；保留独立类，
   避免为了它恢复已经删除的纵向 .bio-concrete-field 布局。 */
.bio-concrete-filter{display:flex;flex-direction:column;gap:2px;flex:0 0 auto;min-width:0}
.bio-concrete-filter-label{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-concrete-table{width:100%;border-collapse:collapse;font-size:var(--bio-font-xs)}
.bio-concrete-table th,.bio-concrete-table td{border-bottom:1px solid var(--bio-table-line);padding:var(--bio-space-1) var(--bio-space-2);text-align:left;vertical-align:middle;white-space:nowrap}
.bio-concrete-table th{position:sticky;top:0;background:var(--bio-surface);background-color:var(--bio-surface);color:var(--bio-muted);font-weight:600;z-index:4;box-shadow:inset 0 -1px 0 var(--bio-line)}
.bio-concrete-table tr:hover td{background:var(--bio-row-hover)}
.bio-concrete-table tr.is-clickable{cursor:pointer}
.bio-concrete-table tr.is-clickable:focus-visible{outline:2px solid var(--bio-focus-ring-soft);outline-offset:-2px}
.bio-concrete-table td.num{text-align:right;font-variant-numeric:tabular-nums}
/* 胶囊例外：状态徽标是胶囊形标签，保留 999px。 */
.bio-concrete-chip{display:inline-block;padding:0 var(--bio-space-2);border-radius:999px;border:1px solid var(--bio-line);font-size:var(--bio-font-xs);color:var(--bio-muted)}
.bio-concrete-chip.ok{color:var(--bio-ok);border-color:var(--bio-ok)}
.bio-concrete-chip.warn{color:var(--bio-warn);border-color:var(--bio-warn)}
.bio-concrete-chip.error{color:var(--bio-error-text);border-color:var(--bio-error)}
.bio-concrete-chip.muted{color:var(--bio-muted)}
.bio-concrete-note{color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.55}
.bio-concrete-error{color:var(--bio-error-text);font-size:var(--bio-font-xs);margin-top:var(--bio-space-2);white-space:pre-wrap}
.bio-concrete-toolbar{display:flex;align-items:center;gap:var(--bio-space-2);flex-wrap:wrap;margin-bottom:var(--bio-space-3)}
.bio-concrete-section{margin-top:var(--bio-space-4)}
.bio-concrete-section > h4{margin:0 0 var(--bio-space-2);font-size:var(--bio-font-sm);color:var(--bio-text)}
.bio-concrete-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--bio-text);font:var(--bio-font-xs)/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.bio-concrete-panel-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--bio-space-2);padding:var(--bio-space-2) var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
.bio-concrete-panel-body{flex:1 1 auto;overflow:auto;min-height:0;padding:var(--bio-space-2) var(--bio-space-3);display:flex;flex-direction:column}
.bio-concrete-fill-table{flex:1 1 auto;min-height:0}
.bio-concrete-tabs{flex:none;padding:0 var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
/* 标签按钮的度量/激活态由 bio-ui 的共享 .bio-tab 给。 */
.bio-concrete-legend{display:flex;gap:var(--bio-space-3);align-items:center;color:var(--bio-muted);font-size:var(--bio-font-xs);margin-bottom:var(--bio-space-2)}
.bio-concrete-legend i{display:inline-block;width:18px;height:3px;border-radius:var(--bio-radius-md);margin-right:var(--bio-space-1);vertical-align:middle}
.bio-concrete-cloud{width:100%;height:auto;background:var(--bio-surface);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm)}
.bio-concrete-empty{color:var(--bio-muted);padding:var(--bio-space-4);text-align:center;line-height:1.7}
/* P333：运行验算进度（不确定进度 + 已用时间）。 */
.bio-concrete-progress{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:320px;padding:var(--bio-space-2) 0}
.bio-concrete-progress-title{font-size:var(--bio-font-sm);font-weight:600}
.bio-concrete-progress-stage,.bio-concrete-progress-elapsed{color:var(--bio-muted);font-size:var(--bio-font-xs)}
/* 胶囊例外：进度轨道是胶囊形，保留 999px。 */
.bio-concrete-progress-track{height:6px;border-radius:999px;background:var(--bio-surface);overflow:hidden}
/* 胶囊例外：进度条贴合胶囊轨道，保留 999px。 */
.bio-concrete-progress-bar{width:35%;height:100%;border-radius:999px;background:var(--bio-accent);animation:bio-concrete-progress-slide 1.2s ease-in-out infinite}
@keyframes bio-concrete-progress-slide{0%{transform:translateX(-120%)}100%{transform:translateX(320%)}}
@media (prefers-reduced-motion:reduce){.bio-concrete-progress-bar{animation:none;width:100%;opacity:.55}}
/* P333：D/C 统计图与详情对话框。 */
.bio-concrete-stats{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:0}
.bio-concrete-stat-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:var(--bio-space-2)}
.bio-concrete-stat-card{border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);padding:var(--bio-space-2);background:var(--bio-surface);min-width:0}
.bio-concrete-stat-card b{display:block;font-size:var(--bio-font-md);font-variant-numeric:tabular-nums}
.bio-concrete-stat-card span{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-concrete-chart{width:100%;height:auto;background:var(--bio-surface);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm)}
.bio-concrete-chart text{fill:var(--bio-muted);font-size:10px}
.bio-concrete-chart .bio-concrete-chart-axis{stroke:var(--bio-line)}
.bio-concrete-chart .bio-concrete-chart-limit{stroke:var(--bio-warn);stroke-dasharray:4 4}
.bio-concrete-chart .bio-concrete-chart-point{fill:var(--bio-ok)}
.bio-concrete-chart .bio-concrete-chart-point.is-warn{fill:var(--bio-warn)}
.bio-concrete-chart .bio-concrete-chart-point.is-error{fill:var(--bio-error)}
.bio-concrete-chart .bio-concrete-chart-bar{fill:var(--bio-accent)}
.bio-concrete-chart .bio-concrete-chart-point.is-ok{fill:var(--bio-ok)}
.bio-concrete-chart .bio-concrete-chart-point.is-muted{fill:var(--bio-muted)}
.bio-concrete-chart .bio-concrete-chart-bar.is-ok{fill:var(--bio-ok)}
.bio-concrete-chart .bio-concrete-chart-bar.is-warn{fill:var(--bio-warn)}
.bio-concrete-chart .bio-concrete-chart-bar.is-error{fill:var(--bio-error)}
.bio-concrete-chart .bio-concrete-chart-bar.is-muted{fill:var(--bio-muted)}
.bio-concrete-chart .bio-concrete-chart-bin.is-ok{fill:var(--bio-ok)}
.bio-concrete-chart .bio-concrete-chart-bin.is-warn{fill:var(--bio-warn)}
.bio-concrete-chart .bio-concrete-chart-bin.is-error{fill:var(--bio-error)}
.bio-concrete-chart .bio-concrete-chart-bin.is-muted{fill:var(--bio-muted)}
.bio-concrete-panel .is-dc.is-ok,.bio-concrete-detail .is-dc.is-ok{color:var(--bio-ok)}
.bio-concrete-panel .is-dc.is-warn,.bio-concrete-detail .is-dc.is-warn{color:var(--bio-warn)}
.bio-concrete-panel .is-dc.is-error,.bio-concrete-detail .is-dc.is-error{color:var(--bio-error);font-weight:600}
.bio-concrete-panel .is-dc.is-muted,.bio-concrete-detail .is-dc.is-muted{color:var(--bio-muted)}

.bio-concrete-detail{display:flex;flex-direction:column;height:100%;min-height:0}
.bio-concrete-detail-pane{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column}
.bio-concrete-detail-pane.is-table{overflow:hidden}
.bio-concrete-detail-pane > .bio-concrete-fill-table{flex:1 1 auto;min-height:0}
.bio-concrete-detail-pane.is-table > .bio-concrete-note{flex:none}
.bio-concrete-detail-input-table td:last-child{font-variant-numeric:tabular-nums}
.bio-concrete-detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--bio-space-2) var(--bio-space-4);margin-bottom:var(--bio-space-3)}
.bio-concrete-detail-kv{display:flex;justify-content:space-between;gap:var(--bio-space-2);border-bottom:1px dashed var(--bio-line);padding:2px 0;font-size:var(--bio-font-xs)}
.bio-concrete-detail-kv span:first-child{color:var(--bio-muted)}
.bio-concrete-detail-kv span:last-child{font-variant-numeric:tabular-nums;text-align:right}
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
.bio-concrete-detail h4{margin:var(--bio-space-3) 0 var(--bio-space-2);font-size:var(--bio-font-sm)}
.bio-concrete-segmented{display:inline-flex;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);overflow:hidden}
.bio-concrete-segmented button{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:0;background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-concrete-segmented button + button{border-left:1px solid var(--bio-line)}
.bio-concrete-segmented button.is-active{background:var(--bio-sel);font-weight:600}
.bio-concrete-pager{display:flex;align-items:center;gap:var(--bio-space-2);margin-top:var(--bio-space-2);color:var(--bio-muted);font-size:var(--bio-font-xs)}
` + FORM_STYLES

/** 注入一次样式；宿主没有 `injectStylesOnce` 时退化为 `<style>`（测试/旧宿主）。 */
export function ensureStyles(api, doc = globalThis.document) {
  if (doc === undefined) return
  // 唯一受支持的注入通道是宿主的 `api.injectStylesOnce`（由 bio-ui 统一管理
  // 去重与卸载）。旧宿主没有它时**不退回裸 <style>**：那会绕过设计 token
  // 检查（check:styles 对 styleTag 记违规），也会在多个插件间产生无法回收的
  // 样式节点；没有样式时对话框仍可用，只是外观退化为浏览器默认。
  if (typeof api?.injectStylesOnce === 'function') {
    api.injectStylesOnce(STYLE_ID, CONCRETE_STYLES, { doc })
  }
}

/** 建元素：`el('div', {class:'x', onclick:fn}, [child, 'text'])`。 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'html') node.innerHTML = value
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

/** 把 `errorBox()` 接到对话框的统一错误出口（与钢结构同一口径）。 */
export function useDialogError(dialog, error) {
  if (dialog === null || typeof dialog !== 'object' || typeof dialog.setError !== 'function') return error
  try {
    error.node?.remove?.()
  } catch {
    // 节点可能已不在 DOM（重复绑定）：不影响错误显示。
  }
  error.node.hidden = true
  const setError = (message) => {
    dialog.setError(typeof message === 'string' && message !== '' ? message : null)
  }
  error.show = (message) => setError(typeof message === 'string' ? message : String(message ?? ''))
  error.clear = () => setError(null)
  return error
}

/** 平台对话框壳打开序号（同一次会话里给每次打开一个唯一 id）。 */
let concreteDialogSequence = 0

/**
 * 对话框：返回 `{root, close, body, footer}`。Esc / 遮罩点击关闭。
 *
 * P318：宿主提供 `api.openDialogShell` 时走平台统一壳（标题/说明/正文/页脚/
 * 错误条/尺寸档/焦点/单实例都由 bio-ui 负责）；旧宿主仍退回本文件的模态
 * 实现，行为（Esc、遮罩点击、焦点归还、`onClose` 只执行一次）保持一致。
 */
export function openDialog(api, options) {
  ensureStyles(api)
  const size = options.size ?? (options.wide === true ? 'wide' : 'standard')
  if (
    api !== null &&
    typeof api === 'object' &&
    typeof api.openDialogShell === 'function'
  ) {
    concreteDialogSequence += 1
    const shell = api.openDialogShell({
      id: options.id ?? `bio-concrete.dialog.${concreteDialogSequence}`,
      title: options.title,
      size,
      ...(typeof options.width === 'number' ? { width: options.width } : {}),
      ...(typeof options.height === 'number' ? { height: options.height } : {}),
      modal: true,
      ...(options.content === undefined ? {} : { content: options.content }),
      ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
      className: 'bio-concrete-dialog-shell',
    })
    // 给结果对话框一个稳定的语义类，便于宿主/E2E 选择（平台壳的类名是
    // `bio-concrete-dialog-shell`，不是本文件 fallback 的 `bio-concrete-dialog`）。
    shell.root.classList.add('bio-concrete-dialog')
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
  const titleId = `bio-concrete-dialog-title-${Date.now()}`
  const closeButton = el('button', { class: 'bio-concrete-close', type: 'button', 'aria-label': t('concrete.ui.close'), text: '×' })
  const body = el('div', { class: 'bio-concrete-body' })
  const footer = el('div', { class: 'bio-concrete-foot' })
  const sizeClass = ['compact', 'standard', 'wide', 'xwide'].includes(size) ? `is-${size}` : 'is-standard'
  const dialog = el(
    'div',
    {
      class: `bio-concrete-dialog ${sizeClass}`,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
    },
    [
      el('div', { class: 'bio-concrete-head' }, [
        el('div', { class: 'bio-concrete-title', id: titleId, text: options.title }),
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
  const mask = el('div', { class: 'bio-concrete-mask' }, [dialog])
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
 * P318：有 `api.ui.Button` 时用统一原语（变体/尺寸/焦点环/禁用态只有一套），
 * 旧宿主仍是本文件的 `.bio-concrete-btn`。返回原生按钮，旧调用点若需要
 * `disabled` 仍可直接改元素属性。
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
    class: `bio-concrete-btn${options.primary === true ? ' primary' : ''}${options.danger === true ? ' danger' : ''}`,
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
  const node = el('div', { class: 'bio-concrete-error', hidden: 'hidden' })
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
