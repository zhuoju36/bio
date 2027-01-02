/**
 * 铝合金结构客户端的**本地**表单 kit（UI 规范 §4.2 / §4.6 / §2.3 迁移）。
 *
 * 为什么插件不 import `bio-ui`：客户端插件是宿主原样下发的浏览器模块，
 * 唯一契约是 `ClientPluginApi`；`bio-ui` 的原语对象虽然会经 `api.ui` 注入，
 * 但表单行内布局、`?` 说明与 NumberInput 宽度是三个插件共用的**语义**，
 * 一旦各自用宿主对象拼，行为会随宿主版本漂移。这里按 bio-ui 的
 * `Field(layout:'inline')` / `FormRow` / `help` / `NumberInput(width)` 语义
 * 做一份本地实现，与混凝土插件逐字段一致（两端文件内容相同）。
 *
 * 本文件只建 DOM + 纯逻辑，不注入样式；样式在各自的 `ui.js` 里与对话框
 * 壳一起经 `api.injectStylesOnce` 注入，避免出现第二个 `<style>` 注入器。
 */

import { t } from './i18n.js'
/* ───────────────────────── 纯逻辑（可单测） ───────────────────────── */

/** 行内表单的行结构：label 左、control 右，hint/error 另起一行、与控件列对齐。 */
export const FORM_ROW_PARTS = Object.freeze(['label', 'control', 'hint', 'error'])

/** 行内标签列的下限/上限（px）：规范建议 96–120，短标签不塌、长标签不挤。 */
export const FORM_LABEL_WIDTH_MIN = 96
export const FORM_LABEL_WIDTH_MAX = 120

/** 有限正数才当像素值；0 / 负数 / NaN 一律视为"不设置"。 */
export function positivePx(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null
}

/**
 * 估算一段标签的显示宽度（px）。
 *
 * 不测 DOM：`suggestLabelWidth` 要在建节点前给整列定宽，所以用字宽估算。
 * 全角（CJK/全角括号）按 12px、数字按 7px、其它半角按 6.5px（--bio-font-sm
 * 为 12px 时的经验值）。估算宁宽勿窄：标签被省略号截断比整列锯齿更难读。
 */
export function labelVisualWidth(label) {
  let width = 0
  for (const character of String(label)) {
    const code = character.codePointAt(0) ?? 0
    if (code > 0x2e80) width += 12
    else if (code >= 0x30 && code <= 0x39) width += 7
    else width += 6.5
  }
  return width
}

/**
 * 按同一列最长标签取整到 4px，并夹在 96–120px。
 *
 * `helpWidth` 预留给标签后的 16px「?」按钮和间距；不预留会让最长一行
 * 恰好把问号挤出标签列。
 */
export function suggestLabelWidth(labels, options = {}) {
  const min = positivePx(options.min) ?? FORM_LABEL_WIDTH_MIN
  const max = positivePx(options.max) ?? FORM_LABEL_WIDTH_MAX
  const helpWidth = positivePx(options.helpWidth) ?? 22
  let widest = 0
  for (const label of labels) {
    widest = Math.max(widest, labelVisualWidth(label))
  }
  const rounded = Math.ceil((widest + helpWidth) / 4) * 4
  return Math.min(Math.max(min, max), Math.max(min, rounded))
}

/**
 * 行内字段的属性规格（纯函数）。
 *
 * 返回值只描述 class/宽度变量，不碰 DOM；单测据此钉住"标签列固定、
 * 控件列按内容给宽、hint/error 在控件列下方"的结构。
 */
export function formRowSpec(label, options = {}) {
  const labelWidth = positivePx(options.labelWidth)
  const width = positivePx(options.width)
  return Object.freeze({
    label: String(label),
    inline: true,
    parts: FORM_ROW_PARTS,
    className: 'bio-form-row',
    labelClassName: 'bio-form-label',
    labelTextClassName: 'bio-form-label-text',
    controlClassName: 'bio-form-control',
    hintClassName: 'bio-form-hint',
    errorClassName: 'bio-form-error',
    labelWidth,
    width,
    rowStyle: labelWidth === null ? '' : `--bio-form-label-width:${labelWidth}px`,
    controlStyle: width === null ? '' : `--bio-form-width:${width}px`,
  })
}

/**
 * 把 help（`{clause, meaning, impact}` 或一句话）拆成 tooltip 行。
 * 空文案返回空数组：调用方据此不建「?」按钮，避免出现只弹空框的入口。
 */
export function helpRows(help) {
  if (help !== null && typeof help === 'object') {
    const rows = []
    for (const [label, key] of [
      [t('aluminum.ui.source'), 'clause'],
      [t('aluminum.ui.meaning'), 'meaning'],
      [t('aluminum.ui.impact'), 'impact'],
    ]) {
      const text = help[key]
      if (typeof text === 'string' && text.trim() !== '') rows.push({ label, text })
    }
    return rows
  }
  if (typeof help === 'string' && help.trim() !== '') return [{ label: null, text: help }]
  return []
}

/** 「?」按钮的静态无障碍属性；展开态由 `helpAriaAttributes` 单独同步。 */
export function helpButtonAttributes(tooltipId, label) {
  const subject = typeof label === 'string' && label.trim() !== '' ? label : t('aluminum.ui.field')
  return {
    type: 'button',
    class: 'bio-form-help',
    'aria-label': t('aluminum.ui.subject-details', { subject: subject }),
    'aria-expanded': 'false',
  }
}

/**
 * tooltip 浮层属性。
 *
 * `aria-describedby` 只在**显示时**由按钮指向浮层（与 bio-ui Tooltip 一致）：
 * 常挂一个 `hidden` 节点的 id 会让读屏在收起状态仍读出说明，而用户并没有
 * 打开它；显示时挂、收起时摘才是"按需描述"。
 */
export function helpAttrs(tooltipId, expanded) {
  return {
    id: tooltipId,
    role: 'tooltip',
    class: 'bio-form-tip',
    ...(expanded === true ? {} : { hidden: 'hidden' }),
  }
}

/** 从 aria-describedby 字符串里增/删一个 id；保持其它关联（hint/error）不变。 */
export function helpDescribedBy(current, tooltipId, visible) {
  const ids = new Set(String(current ?? '').split(/\s+/).filter((id) => id !== ''))
  if (typeof tooltipId === 'string' && tooltipId !== '') {
    if (visible === true) ids.add(tooltipId)
    else ids.delete(tooltipId)
  }
  return [...ids].join(' ')
}

/**
 * tooltip 的 fixed 定位：优先在锚点下方，越界翻到上方，四边留 4px。
 *
 * 纯函数是为了单测在不同视口/锚点下都不会把提示放到屏幕外；真实定位
 * 只把结果写进两个 CSS 变量，不写内联颜色/尺寸。
 */
export function placeTooltip(anchorRect, size, viewport, gap = 6) {
  const margin = 4
  const anchor = anchorRect ?? { left: 0, top: 0, width: 0, height: 0 }
  const box = size ?? { width: 0, height: 0 }
  const view = viewport ?? { width: 1280, height: 800 }
  let top = anchor.top + anchor.height + gap
  if (top + box.height > view.height - margin) top = anchor.top - box.height - gap
  top = Math.min(Math.max(margin, top), Math.max(margin, view.height - box.height - margin))
  let left = anchor.left
  left = Math.min(Math.max(margin, left), Math.max(margin, view.width - box.width - margin))
  return { left: Math.round(left), top: Math.round(top) }
}

/** 定位结果的 CSS 变量串（fixed 定位只读变量，规则留在样式表里）。 */
export function tooltipStyle(position) {
  return `--bio-form-tip-left:${Math.round(position.left)}px;--bio-form-tip-top:${Math.round(position.top)}px`
}

/* ─────────────────────────── DOM 构造 ─────────────────────────── */

/** 文档内稳定的 id 序号：两个插件共用同一个全局计数，避免 id 撞车。 */
function nextId(kind) {
  const scope = typeof globalThis === 'object' && globalThis !== null ? globalThis : {}
  const next = (typeof scope.__bioFormKitSequence === 'number' ? scope.__bioFormKitSequence : 0) + 1
  scope.__bioFormKitSequence = next
  return `bio-form-${kind}-${next}`
}

function make(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'value') node.value = value
    else if (key === 'checked') node.checked = value === true
    else if (key === 'selected') node.selected = value === true
    else if (key === 'hidden') node.hidden = value === true
    else if (key === 'disabled') {
      // `disabled="false"` 在 HTML 里仍然禁用；false 必须**不写属性**。
      if (value === true) node.setAttribute('disabled', '')
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
    } else node.setAttribute(key, String(value))
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue
    node.append(child.element ?? child)
  }
  return node
}

/** 控件根节点里真正可 label 的原生元素（组合句柄 → 内层 input/select）。 */
function labelableOf(node) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (typeof node.matches === 'function' && node.matches('input, select, textarea')) return node
  if (typeof node.querySelector === 'function') {
    return node.querySelector('input, select, textarea')
  }
  return null
}

/* 当前展开的 tooltip：**一个** window 捕获监听统一处理 Esc/外点，避免每个
   字段挂一条。window 比 document 更早，能在宿主对话框的 document 捕获
   处理之前把 Esc 拦下——第一次 Esc 只收 tooltip，第二次才关窗。 */
const openTips = new Set()
let dismissAttached = false

function ensureDismissListeners(doc) {
  if (dismissAttached || doc === undefined) return
  dismissAttached = true
  doc.addEventListener('mousedown', (event) => {
    for (const tip of [...openTips]) {
      if (!tip.wrapper.contains(event.target)) tip.hide()
    }
  })
  const view = doc.defaultView
  view?.addEventListener?.(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || openTips.size === 0) return
      for (const tip of [...openTips]) tip.hide()
      // 先收 tooltip，本次按键不再传给对话框/其它 Esc 处理。
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    true,
  )
  // 滚动/缩放时提示会跟丢锚点：打开期间统一重新定位（只处理打开的）。
  doc.addEventListener(
    'scroll',
    () => {
      for (const tip of openTips) tip.reposition()
    },
    true,
  )
  view?.addEventListener?.('resize', () => {
    for (const tip of openTips) tip.reposition()
  })
}

/**
 * 「?」说明按钮 + tooltip。
 *
 * 交互与 bio-ui `Field.help` 对齐：hover / 键盘聚焦显示、点击（触屏）也
 * 能打开、Esc 收起、点页面别处收起；按钮常驻可聚焦，不是唯一入口
 * （hint/error 仍常显）。浮层挂到最近的对话框根节点，随窗口一起销毁，
 * 不会在关闭后留下一个悬空的 body 子节点。
 */
export function helpControl(help, options = {}) {
  const rows = helpRows(help)
  if (rows.length === 0) return null
  const doc = options.doc ?? globalThis.document
  const id = nextId('tip')
  const button = make('button', helpButtonAttributes(id, options.label))
  button.textContent = '?'
  const pop = make('div', helpAttrs(id, false))
  for (const row of rows) {
    pop.append(
      make('p', {}, [
        row.label === null ? null : make('b', { text: t('aluminum.ui.row-label', { label: row.label }) }),
        make('span', { text: row.text }),
      ]),
    )
  }
  const wrapper = make('span', { class: 'bio-form-help-wrap' }, [button])
  let host = null
  let open = false
  const sync = () => {
    options.onChange?.()
  }
  const reposition = () => {
    if (!open) return
    const rect = typeof button.getBoundingClientRect === 'function' ? button.getBoundingClientRect() : null
    const size = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null
    const view = doc.defaultView
    const viewport =
      view !== null && view !== undefined && typeof view.innerWidth === 'number'
        ? { width: view.innerWidth, height: view.innerHeight }
        : { width: 1280, height: 800 }
    const position = placeTooltip(
      rect === null ? { left: 0, top: 0, width: 0, height: 0 } : rect,
      size === null ? { width: 0, height: 0 } : size,
      viewport,
    )
    pop.setAttribute('style', tooltipStyle(position))
  }
  const show = () => {
    if (open) return
    open = true
    openTips.add(handle)
    ensureDismissListeners(doc)
    // 浮层挂到最近的对话框根节点：宿主壳是 .bio-dialog，旧宿主退回
    // .bio-aluminum-dialog / .bio-concrete-dialog；都找不到才挂 body。
    host =
      typeof wrapper.closest === 'function'
        ? wrapper.closest('.bio-dialog, .bio-aluminum-dialog, .bio-concrete-dialog') ?? doc.body
        : doc.body
    host.append(pop)
    pop.hidden = false
    button.setAttribute('aria-expanded', 'true')
    // 按钮自身也指向 tooltip：静态字段（没有内层 input/select）时控件列
    // 没有可挂 aria-describedby 的原生元素，读屏只能从按钮拿到说明。
    button.setAttribute('aria-describedby', id)
    reposition()
    sync()
  }
  const hide = () => {
    if (!open) return
    open = false
    openTips.delete(handle)
    pop.hidden = true
    button.setAttribute('aria-expanded', 'false')
    if (button.getAttribute('aria-describedby') === id) button.removeAttribute('aria-describedby')
    sync()
  }
  const handle = {
    element: wrapper,
    // 外点收起用 wrapper 判断"点是否在按钮上"；字段名与旧 paramHint 一致。
    wrapper,
    button,
    pop,
    id,
    show,
    hide,
    reposition,
    get visible() {
      return open
    },
    destroy() {
      hide()
      button.removeEventListener('mouseenter', show)
      button.removeEventListener('mouseleave', hide)
      button.removeEventListener('focus', onFocus)
      button.removeEventListener('blur', hide)
      button.removeEventListener('click', onClick)
      pop.remove()
    },
  }
  const onClick = (event) => {
    // 鼠标/触摸点「?」一律展开；收起交给 mouseleave / blur / Esc / 点别处。
    // 不做 toggle：focus 往往先于 click 触发，toggle 会把刚出现的提示关掉。
    event.preventDefault()
    show()
  }
  // 只在**键盘可见焦点**时展开：宿主打开对话框时会自动聚焦正文第一个
  // 可聚焦元素（这里是第一个「?」），programmatic focus 不应一上来就弹说明。
  const onFocus = () => {
    if (typeof button.matches === 'function' && !button.matches(':focus-visible')) return
    show()
  }
  button.addEventListener('mouseenter', show)
  button.addEventListener('mouseleave', hide)
  button.addEventListener('focus', onFocus)
  button.addEventListener('blur', hide)
  button.addEventListener('click', onClick)
  return handle
}

/**
 * 行内表单行：标签（+「?」）| 控件，hint/error 在控件列下方另起一行。
 *
 * 无障碍：label 的 `for` 指向控件内层原生元素；hint/error 显示时才进
 * `aria-describedby`；tooltip 显示时再叠加自己的 id（见 helpDescribedBy）。
 */
export function formRow(api, label, control, options = {}) {
  const spec = formRowSpec(label, options)
  const doc = options.doc ?? globalThis.document
  const row = make('div', { class: spec.className })
  if (spec.rowStyle !== '') row.setAttribute('style', spec.rowStyle)

  const labelBox = make('div', { class: spec.labelClassName })
  const labelText = make('label', { class: spec.labelTextClassName, text: spec.label })
  labelBox.append(labelText)

  const controlNode = control?.element ?? control
  if (controlNode === null || controlNode === undefined) throw new TypeError('formRow 需要控件节点')
  const target = labelableOf(controlNode)
  if (target !== null) {
    if (target.id === '') target.id = nextId('control')
    labelText.setAttribute('for', target.id)
  }

  const hint = make('p', { class: spec.hintClassName, id: nextId('hint'), hidden: true })
  const error = make('p', { class: spec.errorClassName, id: nextId('error'), role: 'alert', hidden: true })
  const describedIds = () => {
    // 复用同一套"增/删一个 id"的逻辑：hint/error/tooltip 谁可见谁进
    // aria-describedby，隐藏时只摘掉自己，不影响其它关联。
    let value = ''
    if (!hint.hidden) value = helpDescribedBy(value, hint.id, true)
    if (!error.hidden) value = helpDescribedBy(value, error.id, true)
    if (help !== null && help.visible) value = helpDescribedBy(value, help.id, true)
    return value
  }
  const syncDescribed = () => {
    if (target === null) return
    const value = describedIds()
    if (value === '') target.removeAttribute('aria-describedby')
    else target.setAttribute('aria-describedby', value)
  }

  const help = options.help === undefined ? null : helpControl(options.help, { doc, label, onChange: syncDescribed })
  if (help !== null) labelBox.append(help.element)

  const controlSlot = make('div', { class: spec.controlClassName })
  if (spec.controlStyle !== '') controlSlot.setAttribute('style', spec.controlStyle)
  controlSlot.append(controlNode)

  const setHint = (text) => {
    const value = typeof text === 'string' && text !== '' ? text : null
    hint.hidden = value === null
    hint.textContent = value ?? ''
    syncDescribed()
  }
  const setError = (text) => {
    const value = typeof text === 'string' && text !== '' ? text : null
    error.hidden = value === null
    error.textContent = value ?? ''
    if (target !== null) {
      if (value === null) target.removeAttribute('aria-invalid')
      else target.setAttribute('aria-invalid', 'true')
    }
    syncDescribed()
  }
  if (options.hint !== undefined) setHint(options.hint)
  if (options.error !== undefined) setError(options.error)

  row.append(labelBox, controlSlot, hint, error)
  return {
    element: row,
    controlSlot,
    help,
    setHint,
    setError,
    destroy() {
      help?.destroy()
    },
  }
}

/**
 * 数值输入：有宿主原语时用 `api.ui.NumberInput`（步进/单位/就地校验），
 * 旧宿主退回带单位后缀的本地 input。两边都接受 `width`，让行内数值列
 * 按"5 位数字 ≈ 72–96px"给宽，而不是被默认 100% 撑满。
 */
export function numberInput(api, value, options = {}) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  const width = positivePx(options.width)
  if (ui !== null && typeof ui === 'object' && typeof ui.NumberInput === 'function') {
    return ui.NumberInput({
      value: value === null || value === undefined ? null : value,
      ...(options.min === undefined ? {} : { min: options.min }),
      ...(options.max === undefined ? {} : { max: options.max }),
      ...(typeof options.step === 'number' ? { step: options.step } : {}),
      ...(typeof options.precision === 'number' ? { precision: options.precision } : {}),
      ...(options.unit === undefined ? {} : { unit: options.unit }),
      ...(options.ariaLabel === undefined ? {} : { ariaLabel: options.ariaLabel }),
      ...(options.stepper === false ? { stepper: false } : {}),
      ...(width === null ? {} : { width }),
    })
  }
  const wrap = make('div', { class: 'bio-form-number' })
  const input = make('input', {
    class: 'bio-form-number-input',
    type: 'number',
    inputmode: 'decimal',
    step: options.step ?? 'any',
    min: options.min,
    max: options.max,
    value: value === null || value === undefined ? '' : String(value),
  })
  if (width !== null) input.setAttribute('style', `width:${width}px`)
  if (options.ariaLabel !== undefined) input.setAttribute('aria-label', options.ariaLabel)
  wrap.append(input)
  if (options.unit !== undefined && options.unit !== '') wrap.append(make('span', { class: 'bio-form-unit', text: options.unit }))
  return {
    element: wrap,
    input,
    get value() {
      const text = input.value.trim()
      if (text === '') return null
      const parsed = Number(text)
      return Number.isFinite(parsed) ? parsed : null
    },
  }
}

/** 原生 `<select>`（规范要求原生控件）；`width` 用于表格/筛选等非行内位置。 */
export function selectInput(value, options, config = {}) {
  const select = make('select', { class: 'bio-form-select' })
  const width = positivePx(config.width)
  if (width !== null) select.setAttribute('style', `width:${width}px`)
  if (config.ariaLabel !== undefined) select.setAttribute('aria-label', config.ariaLabel)
  for (const option of options) {
    select.append(make('option', { value: option.value, text: option.label, selected: String(value) === String(option.value) }))
  }
  return select
}

/** 文本输入（设计组 id / JSON 覆盖值）；`width` 同样是控件自身宽度。 */
export function textInput(value, options = {}) {
  const input = make('input', {
    class: 'bio-form-input',
    type: 'text',
    value: value === null || value === undefined ? '' : String(value),
  })
  const width = positivePx(options.width)
  if (width !== null) input.setAttribute('style', `width:${width}px`)
  if (options.placeholder !== undefined) input.setAttribute('placeholder', options.placeholder)
  if (options.ariaLabel !== undefined) input.setAttribute('aria-label', options.ariaLabel)
  return input
}

/**
 * 本地表单 kit 的样式。
 *
 * 与 bio-ui `.bio-ui-form-row` 的语义一致（固定标签列、控件按内容宽），
 * 但结构更扁：hint/error 用 grid 的第二行与控件列对齐，不额外包一层
 * flex 容器。圆角只取 `--bio-radius-sm/md`；「?」是圆形指示按钮，
 * 按规范 §2.3 的圆形例外使用 50%（不是矩形控件）。
 */
export const FORM_STYLES = `
.bio-form-grid{display:flex;flex-direction:column;gap:var(--bio-space-1);min-width:0}
.bio-form-row{display:grid;grid-template-columns:var(--bio-form-label-width,108px) minmax(0,1fr);grid-template-areas:"label control" ". hint" ". error";align-items:center;column-gap:var(--bio-space-2);row-gap:2px;min-height:var(--bio-control-md);min-width:0}
.bio-form-label{grid-area:label;display:flex;align-items:center;gap:var(--bio-space-1);min-width:0;color:var(--bio-text);font-size:var(--bio-font-sm);line-height:1.4}
.bio-form-label-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bio-form-control{grid-area:control;display:flex;align-items:center;justify-self:start;gap:var(--bio-space-1);min-width:0;width:var(--bio-form-width,auto);max-width:100%}
.bio-form-hint{grid-area:hint;margin:0;color:var(--bio-muted);font-size:var(--bio-font-xs);line-height:1.5}
.bio-form-error{grid-area:error;margin:0;color:var(--bio-error-text);font-size:var(--bio-font-xs);line-height:1.5}
.bio-form-hint[hidden],.bio-form-error[hidden],.bio-form-tip[hidden]{display:none}
.bio-form-static{color:var(--bio-text);font-size:var(--bio-font-sm);font-variant-numeric:tabular-nums}
.bio-form-help-wrap{display:inline-flex;flex:none}
/* 圆形例外：字段说明「?」是圆形指示按钮（语义是"展开说明"），按规范
   §2.3 保留 50%；矩形输入/按钮仍只用 1–2px token 圆角。 */
.bio-form-help{position:relative;box-sizing:border-box;flex:none;width:16px;height:16px;padding:0;border:1px solid var(--bio-line);border-radius:50%;background:var(--bio-control-bg);color:var(--bio-muted);font:11px/14px system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center;cursor:help}
/* 指针命中区扩到 24×24（视觉仍是 16×16），满足指针目标下限。 */
.bio-form-help::after{content:"";position:absolute;inset:-4px}
.bio-form-help:hover,.bio-form-help:focus-visible{border-color:var(--bio-accent-border);color:var(--bio-accent-text);outline:2px solid var(--bio-focus-ring-soft);outline-offset:1px}
.bio-form-help[aria-expanded="true"]{border-color:var(--bio-accent-border);background:var(--bio-sel);color:var(--bio-accent-text)}
.bio-form-tip{position:fixed;left:var(--bio-form-tip-left,0);top:var(--bio-form-tip-top,0);z-index:70;width:min(340px,calc(100vw - var(--bio-space-5)));max-height:60vh;overflow:auto;padding:var(--bio-space-2) var(--bio-space-3);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-surface);color:var(--bio-text);box-shadow:0 6px 18px var(--bio-shadow);font-size:var(--bio-font-xs);line-height:1.55;pointer-events:none;white-space:normal}
.bio-form-tip p{margin:0 0 4px}
.bio-form-tip p:last-child{margin-bottom:0}
.bio-form-tip b{color:var(--bio-text);font-weight:600}
.bio-form-input,.bio-form-select,.bio-form-number-input{box-sizing:border-box;height:var(--bio-control-md);min-width:0;padding:0 var(--bio-space-2);border:1px solid var(--bio-line);border-radius:var(--bio-radius-sm);background:var(--bio-field);color:var(--bio-text);font:inherit;font-size:var(--bio-font-sm)}
.bio-form-input{width:100%}
.bio-form-select{width:100%}
.bio-form-input:focus-visible,.bio-form-select:focus-visible,.bio-form-number-input:focus-visible{outline:2px solid var(--bio-focus-ring-soft);border-color:var(--bio-accent-border)}
.bio-form-number{display:inline-flex;align-items:center;gap:var(--bio-space-1);min-width:0}
.bio-form-number-input{width:100%;font-variant-numeric:tabular-nums}
.bio-form-unit{flex:none;color:var(--bio-muted);font-size:var(--bio-font-xs);white-space:nowrap}
`
