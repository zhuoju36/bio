/**
 * BIM 文件组的小对话框（新建/打开/保存/另存为/导入/卸载/重链）。
 *
 * ## 为什么不用原生 `prompt`/`confirm`
 *
 * 原生对话框在 WebView 里样式与主题完全脱节（深色界面弹一个白框），也没法
 * 排"路径 + 显示名 + 专业"这种两三个字段的表单。这里统一走宿主对话框能力：
 * 优先 `api.openDialogShell`（标题/说明/正文/页脚/错误条），旧宿主退回
 * `api.openDialog`；两者句柄同形（root/body/footer/setError/close）。
 *
 * ## 无对话框能力的宿主
 *
 * 极旧宿主没有 `openDialog*`：单字段路径输入退回 `api.ui.prompt`（BIM 之前
 * 就是这个入口），其余动作给出可读错误而不是静默失败。按钮/字段宽度按内容、
 * 颜色全部走 token（见 `styles.js` 的 `bio-bim-dialog-*`）。
 *
 * ## 测试
 *
 * 纯 DOM 构造 + Promise；`api.openDialog*` 可以用假 DOM 替身注入（见
 * `bim-dialogs.test.js`），不需要真实浏览器。
 */

import { createEl } from './dom.js'
import { disciplineIcon, disciplineLabel } from './logic.js'

/** 对话框尺寸档（平台只认这几档；默认 compact：文件路径不需要大窗）。 */
const DIALOG_SIZES = new Set(['compact', 'standard', 'wide', 'xwide'])

/**
 * 打开平台对话框；宿主没有能力时返回 null（调用方决定回退）。
 *
 * @returns {{root:any, body:any, footer:any, close?:Function, setError?:Function, setOnSubmit?:Function}|null}
 */
export function openBimDialog(api, options = {}) {
  const size = DIALOG_SIZES.has(options.size) ? options.size : 'compact'
  const shared = {
    id: options.id ?? 'bio-bim-dialog',
    title: options.title ?? 'BIM',
    ...(options.description === undefined ? {} : { description: options.description }),
    size,
    initialFocus: 'first-field',
  }
  try {
    if (typeof api?.openDialogShell === 'function') {
      const handle = api.openDialogShell(shared)
      handle.root?.classList?.add?.('bio-bim-dialog')
      return handle
    }
    if (typeof api?.openDialog === 'function') {
      const handle = api.openDialog(shared)
      handle.root?.classList?.add?.('bio-bim-dialog')
      return handle
    }
  } catch (error) {
    api?.notify?.(
      `无法打开「${shared.title}」：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
    return null
  }
  return null
}

function docOf(handle) {
  return handle?.body?.ownerDocument ?? handle?.root?.ownerDocument ?? null
}

/** 字段行（label + 控件，行内排布；宽度按内容，长路径由控件自己伸缩）。 */
function fieldRow(doc, label, control) {
  const row = createEl(doc, 'label', 'bio-bim-dialog-row')
  row.append(createEl(doc, 'span', 'bio-bim-dialog-label', label))
  row.append(control)
  return row
}

function textInput(doc, value, placeholder) {
  const input = createEl(doc, 'input', 'bio-bim-dialog-input')
  input.type = 'text'
  input.value = value ?? ''
  if (placeholder !== undefined) input.placeholder = placeholder
  input.autocomplete = 'off'
  input.spellcheck = false
  return input
}

function selectInput(doc, value, options) {
  const select = createEl(doc, 'select', 'bio-bim-dialog-input')
  for (const option of options) {
    const element = createEl(doc, 'option', '', option.label)
    element.value = option.value
    select.append(element)
  }
  select.value = value ?? options[0]?.value ?? ''
  return select
}

function button(doc, label, primary = false) {
  const element = createEl(doc, 'button', `bio-bim-dialog-btn${primary ? ' is-primary' : ''}`, label)
  element.type = 'button'
  return element
}

function showError(handle, errorEl, message) {
  const text = message === null || message === undefined ? '' : String(message)
  if (errorEl !== null) {
    errorEl.textContent = text
    errorEl.hidden = text === ''
  }
  if (typeof handle.setError === 'function') handle.setError(text === '' ? null : text)
  else errorEl.hidden = text === ''
}

/** 关闭句柄（兼容 `close`/`destroy` 两种命名）。 */
function closeHandle(handle) {
  try {
    if (typeof handle.close === 'function') handle.close()
    else if (typeof handle.destroy === 'function') handle.destroy()
  } catch (error) {
    console.warn('[bio-plugin-bim] 关闭对话框失败', error)
  }
}

/**
 * 单字段路径输入（打开/保存/另存为/重链共用）。
 *
 * @returns {Promise<string|null>} 取消返回 null
 */
export async function promptPath(api, options = {}) {
  const fallback = api?.ui?.prompt
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-path',
    title: options.title ?? 'BIM',
    description: options.message,
    size: 'compact',
  })
  if (handle === null) {
    if (typeof fallback === 'function') {
      try {
        const value = await fallback({
          title: options.title,
          label: options.label ?? '文件路径',
          message: options.message,
          placeholder: options.placeholder,
          confirmLabel: options.confirmLabel ?? '确定',
          validate: options.validate,
        })
        if (value === null || value === undefined) return null
        const text = String(value).trim()
        return text === '' ? null : text
      } catch (error) {
        api?.notify?.(
          `输入路径失败：${error instanceof Error ? error.message : String(error)}`,
          'error',
        )
        return null
      }
    }
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法输入文件路径。', 'error')
    return null
  }

  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  if (options.hint !== undefined) {
    form.append(createEl(doc, 'p', 'bio-bim-dialog-hint', options.hint))
  }
  const input = textInput(doc, options.value, options.placeholder)
  form.append(fieldRow(doc, options.label ?? '文件路径', input))
  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  form.append(errorEl)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const confirm = button(doc, options.confirmLabel ?? '确定', true)
  footer.append(cancel, confirm)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    const submit = () => {
      const text = String(input.value ?? '').trim()
      if (text === '') {
        showError(handle, errorEl, '路径不能为空。')
        input.focus?.()
        return
      }
      if (typeof options.validate === 'function') {
        const message = options.validate(text)
        if (typeof message === 'string' && message !== '') {
          showError(handle, errorEl, message)
          return
        }
      }
      finish(text)
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
    input.addEventListener('keydown', (event) => {
      if (event?.key === 'Enter') submit()
    })
    input.focus?.()
  })
}

/**
 * 多字段输入（导入 IFC：路径 + 显示名 + 专业）。
 *
 * @param {{fields: Array<{key:string,label:string,value?:string,placeholder?:string,
 *   options?:Array<{value:string,label:string}>,required?:boolean}>}} options
 * @returns {Promise<Record<string,string>|null>}
 */
export async function promptFields(api, options = {}) {
  const fields = Array.isArray(options.fields) ? options.fields : []
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-fields',
    title: options.title ?? 'BIM',
    description: options.description,
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法完成这个操作。', 'error')
    return null
  }
  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  if (options.hint !== undefined) {
    form.append(createEl(doc, 'p', 'bio-bim-dialog-hint', options.hint))
  }
  const controls = new Map()
  for (const field of fields) {
    const control = Array.isArray(field.options)
      ? selectInput(doc, field.value, field.options)
      : textInput(doc, field.value, field.placeholder)
    controls.set(field.key, control)
    form.append(fieldRow(doc, field.label, control))
  }
  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  form.append(errorEl)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const confirm = button(doc, options.confirmLabel ?? '确定', true)
  footer.append(cancel, confirm)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    const submit = () => {
      const values = {}
      for (const field of fields) values[field.key] = String(controls.get(field.key).value ?? '').trim()
      for (const field of fields) {
        if (field.required === false) continue
        if (values[field.key] === '') {
          showError(handle, errorEl, `请填写${field.label}。`)
          controls.get(field.key).focus?.()
          return
        }
      }
      if (typeof options.validate === 'function') {
        const message = options.validate(values)
        if (typeof message === 'string' && message !== '') {
          showError(handle, errorEl, message)
          return
        }
      }
      finish(values)
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
  })
}

/** 确认对话框（新建会丢弃未保存改动时用）。 */
export async function confirmAction(api, options = {}) {
  const fallback = api?.ui?.confirm
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-confirm',
    title: options.title ?? 'BIM',
    description: options.message,
    size: 'compact',
  })
  if (handle === null) {
    if (typeof fallback === 'function') {
      try {
        return (await fallback({ title: options.title, message: options.message })) === true
      } catch {
        return false
      }
    }
    // 没有确认能力时不静默丢弃工作：让调用方自己决定（这里返回 false）。
    return false
  }
  const doc = docOf(handle)
  const body = createEl(doc, 'p', 'bio-bim-dialog-hint', options.message ?? '')
  handle.body.append(body)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const confirm = button(doc, options.confirmLabel ?? '确定', true)
  footer.append(cancel, confirm)
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    cancel.addEventListener('click', () => finish(false))
    confirm.addEventListener('click', () => finish(true))
  })
}

/**
 * 卸载 IFC：列出当前链接（显示名 / 专业 / 路径），选一个移除。
 *
 * `onRemove(id)` 可为异步：返回 `{ok:true}` 时关窗；返回 `{ok:false, message}`
 * 时**保留列表**并在错误条显示原因（任务要求：删除失败不能把列表清掉）。
 *
 * @returns {Promise<string|null>} 成功移除的链接 id；取消/失败返回 null
 */
export async function unloadLinkDialog(api, options = {}) {
  const list = Array.isArray(options.links) ? options.links : []
  if (list.length === 0) {
    api?.notify?.('当前项目没有链接可卸载。', 'warn')
    return null
  }
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-unload',
    title: options.title ?? '卸载 IFC',
    description: options.description ?? '选择要从项目里移除的链接。只移除链接与会话，不删除磁盘文件。',
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法打开卸载列表。', 'error')
    return null
  }
  const doc = docOf(handle)
  const rows = createEl(doc, 'div', 'bio-bim-dialog-links')
  handle.body.append(rows)
  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  handle.body.append(errorEl)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const confirm = button(doc, options.confirmLabel ?? '卸载', true)
  footer.append(cancel, confirm)

  /** 当前选中的链接 id；一开始没有选中，避免误删。 */
  let selectedId = null
  let working = false
  const rowButtons = []
  const sync = () => {
    for (const { id, element } of rowButtons) {
      element.className = `bio-bim-dialog-link${id === selectedId ? ' is-selected' : ''}`
    }
    confirm.disabled = selectedId === null || working
    cancel.disabled = working
  }
  for (const link of list) {
    const row = createEl(doc, 'div', 'bio-bim-dialog-link')
    row.append(createEl(doc, 'span', 'bio-bim-discipline', disciplineIcon(link.discipline)))
    row.append(createEl(doc, 'span', 'bio-bim-dialog-link-name', link.displayName ?? link.id))
    row.append(createEl(doc, 'span', 'bio-bim-dialog-link-discipline', disciplineLabel(link.discipline)))
    const path = createEl(doc, 'span', 'bio-bim-dialog-link-path', link.path ?? '')
    path.title = link.path ?? ''
    row.append(path)
    row.addEventListener('click', () => {
      if (working) return
      selectedId = link.id
      showError(handle, errorEl, '')
      sync()
    })
    rows.append(row)
    rowButtons.push({ id: link.id, element: row })
  }
  sync()

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', async () => {
      if (selectedId === null || working) return
      working = true
      const target = selectedId
      showError(handle, errorEl, '')
      sync()
      let result = true
      try {
        result = typeof options.onRemove === 'function' ? await options.onRemove(target) : true
      } catch (error) {
        result = { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
      working = false
      if (result === true || result?.ok === true) {
        finish(target)
        return
      }
      showError(handle, errorEl, result?.message ?? '卸载失败，请重试。')
      sync()
    })
    sync()
  })
}
