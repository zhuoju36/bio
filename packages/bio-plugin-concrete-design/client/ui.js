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

const STYLE_ID = 'bio-concrete-design.styles'

export const CONCRETE_STYLES = `
.bio-concrete-mask{position:fixed;inset:0;background:var(--bio-overlay);z-index:40;display:flex;align-items:center;justify-content:center;padding:var(--bio-space-5)}
.bio-concrete-dialog{background:var(--bio-panel);color:var(--bio-text);border:1px solid var(--bio-line);border-radius:var(--bio-radius-lg);box-shadow:var(--bio-shadow-strong);width:760px;max-width:96vw;max-height:88vh;display:flex;flex-direction:column;font:var(--bio-font-sm)/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.bio-concrete-dialog.is-wide{width:1080px}
.bio-concrete-dialog.is-xwide{width:1320px}
.bio-concrete-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--bio-space-3);padding:var(--bio-space-3) var(--bio-space-4);border-bottom:1px solid var(--bio-line)}
.bio-concrete-title{font-size:var(--bio-font-md);font-weight:600}
.bio-concrete-close{border:0;background:transparent;color:var(--bio-muted);font-size:var(--bio-font-lg);cursor:pointer;line-height:1;padding:var(--bio-space-1) var(--bio-space-2);border-radius:var(--bio-radius-sm)}
.bio-concrete-close:hover{background:var(--bio-hover);color:var(--bio-text)}
.bio-concrete-body{flex:1 1 auto;overflow:auto;padding:var(--bio-space-4);min-height:0}
.bio-concrete-foot{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:var(--bio-space-2);padding:var(--bio-space-3) var(--bio-space-4);border-top:1px solid var(--bio-line)}
.bio-concrete-btn{height:var(--bio-control-md);padding:0 var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-concrete-btn:hover{background:var(--bio-hover);border-color:var(--bio-line-hover)}
.bio-concrete-btn.primary{background:var(--bio-accent);border-color:var(--bio-accent);color:var(--bio-on-accent);font-weight:600}
.bio-concrete-btn.primary:hover{background:var(--bio-accent-text-strong);color:var(--bio-on-accent)}
.bio-concrete-btn.danger{color:var(--bio-error-text);border-color:var(--bio-warn-border)}
.bio-concrete-btn:disabled{opacity:.5;cursor:not-allowed}
.bio-concrete-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--bio-space-3) var(--bio-space-4)}
.bio-concrete-field{display:flex;flex-direction:column;gap:var(--bio-space-1)}
.bio-concrete-label{font-size:var(--bio-font-xs);color:var(--bio-muted)}
.bio-concrete-input-wide{min-width:260px}
.bio-concrete-input,.bio-concrete-select{height:var(--bio-control-md);padding:0 var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit;min-width:0}
.bio-concrete-input:focus,.bio-concrete-select:focus{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-concrete-check{display:flex;align-items:center;gap:var(--bio-space-2);font-size:var(--bio-font-sm)}
.bio-concrete-table{width:100%;border-collapse:collapse;font-size:var(--bio-font-xs)}
.bio-concrete-table th,.bio-concrete-table td{border-bottom:1px solid var(--bio-table-line);padding:var(--bio-space-1) var(--bio-space-2);text-align:left;vertical-align:middle;white-space:nowrap}
.bio-concrete-table th{position:sticky;top:0;background:var(--bio-surface);color:var(--bio-muted);font-weight:600;z-index:1}
.bio-concrete-table tr:hover td{background:var(--bio-row-hover)}
.bio-concrete-table tr.is-clickable{cursor:pointer}
.bio-concrete-table tr.is-clickable:focus-visible{outline:2px solid var(--bio-focus-ring-soft);outline-offset:-2px}
.bio-concrete-table td.num{text-align:right;font-variant-numeric:tabular-nums}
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
.bio-concrete-panel-body{flex:1 1 auto;overflow:auto;min-height:0;padding:var(--bio-space-2) var(--bio-space-3)}
.bio-concrete-tabs{flex:none;padding:0 var(--bio-space-3);border-bottom:1px solid var(--bio-line)}
/* 标签按钮的度量/激活态由 bio-ui 的共享 .bio-tab 给。 */
.bio-concrete-legend{display:flex;gap:var(--bio-space-3);align-items:center;color:var(--bio-muted);font-size:var(--bio-font-xs);margin-bottom:var(--bio-space-2)}
.bio-concrete-legend i{display:inline-block;width:18px;height:3px;border-radius:2px;margin-right:var(--bio-space-1);vertical-align:middle}
.bio-concrete-cloud{width:100%;height:auto;background:var(--bio-surface);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm)}
.bio-concrete-empty{color:var(--bio-muted);padding:var(--bio-space-4);text-align:center;line-height:1.7}
/* P333：运行验算进度（不确定进度 + 已用时间）。 */
.bio-concrete-progress{display:flex;flex-direction:column;gap:var(--bio-space-3);min-width:320px;padding:var(--bio-space-2) 0}
.bio-concrete-progress-title{font-size:var(--bio-font-sm);font-weight:600}
.bio-concrete-progress-stage,.bio-concrete-progress-elapsed{color:var(--bio-muted);font-size:var(--bio-font-xs)}
.bio-concrete-progress-track{height:6px;border-radius:999px;background:var(--bio-surface);overflow:hidden}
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
.bio-concrete-chart .bio-concrete-chart-bin{fill:var(--bio-accent)}
.bio-concrete-detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--bio-space-2) var(--bio-space-4);margin-bottom:var(--bio-space-3)}
.bio-concrete-detail-kv{display:flex;justify-content:space-between;gap:var(--bio-space-2);border-bottom:1px dashed var(--bio-line);padding:2px 0;font-size:var(--bio-font-xs)}
.bio-concrete-detail-kv span:first-child{color:var(--bio-muted)}
.bio-concrete-detail-kv span:last-child{font-variant-numeric:tabular-nums;text-align:right}
.bio-concrete-detail h4{margin:var(--bio-space-3) 0 var(--bio-space-2);font-size:var(--bio-font-sm)}
.bio-concrete-segmented{display:inline-flex;border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);overflow:hidden}
.bio-concrete-segmented button{height:var(--bio-control-sm);padding:0 var(--bio-space-3);border:0;background:var(--bio-control-bg);color:var(--bio-text);font:inherit;cursor:pointer}
.bio-concrete-segmented button + button{border-left:1px solid var(--bio-line)}
.bio-concrete-segmented button.is-active{background:var(--bio-sel);font-weight:600}
.bio-concrete-pager{display:flex;align-items:center;gap:var(--bio-space-2);margin-top:var(--bio-space-2);color:var(--bio-muted);font-size:var(--bio-font-xs)}
`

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

/**
 * 带标签的字段。
 *
 * P318：有 `api.ui.Field` 时用统一字段排版（label/hint/error 的间距与
 * `label[for]` / `aria-describedby` 关联只定义一次）；旧宿主退回本文件的
 * label 结构。原语句柄（NumberInput 等）可直接当 `control` 传入。
 */
export function field(api, label, control, hint) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.Field === 'function') {
    const handle = ui.Field({
      label,
      control: control?.element ?? control,
      ...(hint === undefined ? {} : { hint }),
    })
    handle.element.classList.add('bio-concrete-field')
    return handle.element
  }
  return el('label', { class: 'bio-concrete-field' }, [
    el('span', { class: 'bio-concrete-label', text: label }),
    control,
    hint === undefined ? null : el('span', { class: 'bio-concrete-note', text: hint }),
  ])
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
  const closeButton = el('button', { class: 'bio-concrete-close', type: 'button', 'aria-label': '关闭', text: '×' })
  const body = el('div', { class: 'bio-concrete-body' })
  const footer = el('div', { class: 'bio-concrete-foot' })
  const dialog = el(
    'div',
    {
      class: size === 'xwide' ? 'bio-concrete-dialog is-xwide' : size === 'wide' ? 'bio-concrete-dialog is-wide' : 'bio-concrete-dialog',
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

/**
 * 数值输入（可空；空值读出来是 null）。
 *
 * P318：宿主提供 `api.ui.NumberInput` 时返回原语句柄（步进按钮 + 单位后缀 +
 * min/max 就地校验）。句柄的 `.value` 读数是 number|null，与旧实现"空字符串"
 * 的语义对齐（调用点已改为 `null` 判空）。旧宿主退回原生 number input。
 */
export function numberInput(api, value, options = {}) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.NumberInput === 'function') {
    return ui.NumberInput({
      value: value === null || value === undefined ? null : value,
      ...(options.min === undefined ? {} : { min: options.min }),
      ...(options.max === undefined ? {} : { max: options.max }),
      ...(typeof options.step === 'number' ? { step: options.step } : {}),
      ...(typeof options.precision === 'number' ? { precision: options.precision } : {}),
      ...(options.unit === undefined ? {} : { unit: options.unit }),
      ...(options.ariaLabel === undefined ? {} : { ariaLabel: options.ariaLabel }),
    })
  }
  return el('input', {
    class: 'bio-concrete-input',
    type: 'number',
    step: options.step ?? 'any',
    min: options.min,
    max: options.max,
    value: value === null || value === undefined ? '' : String(value),
  })
}

/** 下拉。 */
export function selectInput(value, options) {
  const select = el('select', { class: 'bio-concrete-select' }, [])
  for (const option of options) {
    select.append(el('option', { value: option.value, text: option.label, selected: String(value) === option.value }))
  }
  return select
}
