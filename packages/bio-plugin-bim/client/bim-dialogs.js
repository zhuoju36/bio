/**
 * BIM 文件组的小对话框（新建/打开/保存/另存为/导入/卸载/重链/坐标对齐）。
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
 * `ribbon.test.js` 的对话框用例），不需要真实浏览器。
 */

import { createEl } from './dom.js'
import { disciplineIcon, disciplineLabel } from '@building-in-one/bio-bim-view'
import {
  SECTION_CUT_AXES,
  createSectionCut,
  formatSectionCut,
  normalizeSectionCut,
  sectionAxisLabel,
} from './section-cut.js'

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

/** 复选行（label + checkbox + 文案；label 包住控件，点击文字也能切换）。 */
function checkboxRow(doc, label, checked = false) {
  const row = createEl(doc, 'label', 'bio-bim-dialog-row bio-bim-dialog-check')
  const input = createEl(doc, 'input')
  input.type = 'checkbox'
  input.checked = checked === true
  row.append(input, createEl(doc, 'span', 'bio-bim-dialog-label', label))
  return { row, input }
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
 * 用统一文件 IO 选一个文件（M4）。
 *
 * 与结构套件的 `struct.file.open` 同一入口：桌面壳走系统原生对话框，Web
 * 部署走浏览器文件选择框（上传）。旧宿主没有 `api.fileIO.pick` 时返回
 * `undefined`，调用方回退到原来的手动路径输入。
 *
 * @returns {Promise<
 *   | { kind: 'path', path: string, name: string }
 *   | { kind: 'upload', source: object, name: string }
 *   | null
 *   | undefined
 * >} `null` = 用户取消；`undefined` = 宿主不支持文件选择
 */
export async function pickFileWithHost(api, options = {}) {
  const fileIO = api?.fileIO
  if (
    fileIO === null ||
    typeof fileIO !== 'object' ||
    typeof fileIO.pick !== 'function'
  ) {
    return undefined
  }
  let picked
  try {
    picked = await fileIO.pick({
      accept: typeof options.accept === 'string' ? options.accept : '',
      title: typeof options.title === 'string' && options.title !== '' ? options.title : '选择文件',
      allowPath: true,
    })
  } catch (error) {
    api?.notify?.(
      `选择文件失败：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
    return null
  }
  if (picked === null || picked === undefined) return null
  const pickedName =
    typeof picked.name === 'string' && picked.name !== '' ? picked.name : ''
  if (picked.kind === 'path') {
    if (typeof picked.path !== 'string' || picked.path.trim() === '') return null
    const path = picked.path.trim()
    return {
      kind: 'path',
      path,
      name: pickedName !== '' ? pickedName : (path.split(/[\\/]/u).pop() ?? path),
    }
  }
  if (picked.kind === 'upload') {
    let source
    try {
      source =
        typeof fileIO.toSourcePayload === 'function'
          ? fileIO.toSourcePayload(picked)
          : null
    } catch (error) {
      api?.notify?.(
        `读取所选文件失败：${error instanceof Error ? error.message : String(error)}`,
        'error',
      )
      return null
    }
    if (source === null || source === undefined) {
      api?.notify?.('选中的文件无法转换为可上传的来源。', 'error')
      return null
    }
    return {
      kind: 'upload',
      source,
      name: pickedName !== '' ? pickedName : (typeof source.name === 'string' ? source.name : 'upload.ifc'),
    }
  }
  return null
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

/**
 * 数值输入（坐标对齐：平移/旋转/缩放）。
 *
 * 用 `type=number` 让浏览器给出步进与移动端数字键盘；解析仍走 `Number()`
 * 且在提交时显式校验，因为空串/半截输入在 number 输入里也是合法状态。
 */
function numberInput(doc, value, step) {
  const input = textInput(doc, value)
  input.type = 'number'
  input.step = step ?? 'any'
  return input
}

/**
 * 每链接「坐标对齐」对话框（M2）。
 *
 * 字段与文档字段一一对应：平移 X/Y/Z（米）、绕 Z 旋转（度）、缩放（默认 1）。
 * 变换只进项目文档（`links[i].transform` + view 镜像），**不**改 IFC 文件；
 * 关闭对话框前不会应用任何修改（「应用」/「重置」才落盘）。
 *
 * 对话框本身只做输入与校验，返回纯数据；写 store 由调用方（功能区）执行，
 * 这样「应用」失败的提示可以留在对话框里，而不是先关窗再报错。
 *
 * @returns {Promise<{linkId:string, action:'apply', transform:{translate:number[],
 *   rotateZ:number, scale:number, unitScale:number}}|{linkId:string, action:'reset'}|null>}
 */
export async function linkTransformDialog(api, options = {}) {
  const links = Array.isArray(options.links) ? options.links : []
  if (links.length === 0) {
    api?.notify?.('当前项目没有 IFC 链接，无法设置坐标对齐。', 'warn')
    return null
  }
  const transformOf = typeof options.transformOf === 'function' ? options.transformOf : () => null
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-link-transform',
    title: options.title ?? '坐标对齐',
    description:
      options.description ??
      '把这条链接的模型平移/旋转/缩放到统一的项目坐标；变换只写入项目文档，不改 IFC 文件。',
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法设置坐标对齐。', 'error')
    return null
  }
  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  form.append(
    createEl(
      doc,
      'p',
      'bio-bim-dialog-hint',
      '平移单位：米；旋转绕 Z 轴，单位：度；缩放默认 1。缺省（0 / 0 / 1）就是不做任何变换。',
    ),
  )

  const initialId = links.some((link) => link.id === options.selectedId)
    ? options.selectedId
    : links[0].id
  const linkSelect = selectInput(
    doc,
    initialId,
    links.map((link) => ({
      value: link.id,
      label: `${link.displayName ?? link.id}（${disciplineLabel(link.discipline)}）`,
    })),
  )
  form.append(fieldRow(doc, '链接', linkSelect))

  const translateInputs = [
    numberInput(doc, '0'),
    numberInput(doc, '0'),
    numberInput(doc, '0'),
  ]
  const labels = ['平移 X（m）', '平移 Y（m）', '平移 Z（m）']
  for (let index = 0; index < translateInputs.length; index += 1) {
    form.append(fieldRow(doc, labels[index], translateInputs[index]))
  }
  const rotateInput = numberInput(doc, '0')
  form.append(fieldRow(doc, '绕 Z 旋转（°）', rotateInput))
  const scaleInput = numberInput(doc, '1', '0.001')
  form.append(fieldRow(doc, '缩放', scaleInput))

  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  form.append(errorEl)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const reset = button(doc, options.resetLabel ?? '重置', false)
  const confirm = button(doc, options.confirmLabel ?? '应用', true)
  footer.append(cancel, reset, confirm)

  /** 当前链接的 unitScale（对话框不暴露，但应用时不能悄悄改成 1）。 */
  let unitScale = 1
  const fillFields = (linkId) => {
    const transform = transformOf(linkId) ?? {
      translate: [0, 0, 0],
      rotateZ: 0,
      scale: 1,
      unitScale: 1,
    }
    unitScale = Number.isFinite(transform.unitScale) && transform.unitScale > 0
      ? transform.unitScale
      : 1
    for (let index = 0; index < 3; index += 1) {
      translateInputs[index].value = String(transform.translate?.[index] ?? 0)
    }
    rotateInput.value = String(transform.rotateZ ?? 0)
    scaleInput.value = String(transform.scale ?? 1)
    showError(handle, errorEl, '')
  }
  linkSelect.addEventListener('change', () => fillFields(linkSelect.value))
  fillFields(initialId)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    const readNumber = (input) => {
      const text = String(input.value ?? '').trim()
      if (text === '') return 0
      const value = Number(text)
      return Number.isFinite(value) ? value : null
    }
    const submit = () => {
      const translate = translateInputs.map(readNumber)
      const rotateZ = readNumber(rotateInput)
      const scaleText = String(scaleInput.value ?? '').trim()
      const scale = scaleText === '' ? 1 : Number(scaleText)
      if (translate.some((value) => value === null) || rotateZ === null) {
        showError(handle, errorEl, '平移与旋转必须是有限数（可以留空表示 0）。')
        return
      }
      if (!Number.isFinite(scale) || scale <= 0) {
        showError(handle, errorEl, '缩放必须是大于 0 的有限数。')
        return
      }
      finish({
        linkId: linkSelect.value,
        action: 'apply',
        transform: { translate, rotateZ, scale, unitScale },
      })
    }
    cancel.addEventListener('click', () => finish(null))
    reset.addEventListener('click', () => finish({ linkId: linkSelect.value, action: 'reset' }))
    confirm.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
  })
}

/**
 * 碰撞检查对话框（M3）：选两个链接 + clearance（mm/m）→ 运行。
 *
 * 「运行」在对话框里等宿主算完（几何 + 精筛可能几十秒，宿主默认 30 s 上限）：
 *  - 运行中禁用输入与「运行」，进度行显示已用秒数；
 *  - 失败留在对话框里显示原因（可改参数重试），成功关窗；
 *  - 取消只关窗，不取消服务端计算：结果仍会进项目 store/底部面板。
 *
 * `onRun(values)` 由调用方（功能区）提供，返回 `{ok:true}` 或
 * `{ok:false, message}`；`values.clearance` 已经换算成**米**。
 *
 * @returns {Promise<boolean|null>} 算完关窗返回 true；取消/失败返回 false/null
 */
export async function clashCheckDialog(api, options = {}) {
  const links = Array.isArray(options.links) ? options.links : []
  if (links.length < 2) {
    api?.notify?.('碰撞检查至少需要两个 IFC 链接；请先导入/打开第二个链接。', 'warn')
    return null
  }
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-clash',
    title: options.title ?? '碰撞检查',
    description:
      options.description ??
      '选择两个专业/链接，计算构件之间的硬碰撞与间隙。计算在宿主完成，结果进入底部栏「碰撞结果」标签页。',
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法打开碰撞检查。', 'error')
    return null
  }
  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  form.append(
    createEl(
      doc,
      'p',
      'bio-bim-dialog-hint',
      '坐标口径：按文件世界坐标计算，并应用链接当前的对齐变换；若两条链接还没有对齐，结果可能偏移。',
    ),
  )

  const linkOptions = links.map((link) => ({
    value: link.id,
    label: `${link.displayName ?? link.id}（${disciplineLabel(link.discipline)}）`,
  }))
  const initialA = links.some((link) => link.id === options.selectedId)
    ? options.selectedId
    : links[0].id
  const linkA = selectInput(doc, initialA, linkOptions)
  const fallbackB = links.find((link) => link.id !== initialA)?.id ?? links[0].id
  const linkB = selectInput(doc, fallbackB, linkOptions)
  // 同一条链接不能自己撞自己：选择变化时把另一侧挪到不同链接。
  linkA.addEventListener('change', () => {
    if (linkB.value === linkA.value) {
      const other = links.find((link) => link.id !== linkA.value)
      if (other !== undefined) linkB.value = other.id
    }
  })
  linkB.addEventListener('change', () => {
    if (linkA.value === linkB.value) {
      const other = links.find((link) => link.id !== linkB.value)
      if (other !== undefined) linkA.value = other.id
    }
  })
  form.append(fieldRow(doc, '链接 A', linkA))
  form.append(fieldRow(doc, '链接 B', linkB))

  const clearanceInput = numberInput(doc, '0')
  clearanceInput.min = '0'
  const unitSelect = selectInput(doc, 'mm', [
    { value: 'mm', label: 'mm' },
    { value: 'm', label: 'm' },
  ])
  const clearanceRow = createEl(doc, 'div', 'bio-bim-dialog-inline')
  clearanceRow.append(clearanceInput, unitSelect)
  form.append(fieldRow(doc, '间隙（clearance）', clearanceRow))

  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  const progressEl = createEl(doc, 'p', 'bio-bim-dialog-hint bio-bim-clash-progress')
  progressEl.hidden = true
  form.append(errorEl, progressEl)

  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const confirm = button(doc, options.confirmLabel ?? '运行', true)
  footer.append(cancel, confirm)

  return new Promise((resolve) => {
    let settled = false
    let working = false
    let timer = null
    let startedAt = 0
    const controls = [linkA, linkB, clearanceInput, unitSelect]
    const finish = (value) => {
      if (settled) return
      settled = true
      stopTimer()
      closeHandle(handle)
      resolve(value)
    }
    const stopTimer = () => {
      if (timer === null) return
      globalThis.clearInterval?.(timer)
      timer = null
    }
    const setWorking = (value) => {
      working = value
      for (const control of controls) control.disabled = value
      confirm.disabled = value
      cancel.disabled = false
      progressEl.hidden = !value
      if (value) {
        startedAt = Date.now()
        progressEl.textContent = '正在计算… 已用 0.0 s（宿主默认上限 30 s）'
        const interval = globalThis.setInterval?.(() => {
          // 用户可能用 Esc/关闭按钮绕过我们的按钮直接关窗（平台壳不回调
          // 插件的 finish）：发现壳已关闭就停表并兑现 Promise。
          if (handle.open === false) {
            stopTimer()
            finish(null)
            return
          }
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
          progressEl.textContent = `正在计算… 已用 ${elapsed} s（宿主默认上限 30 s）`
        }, 200) ?? null
        // Node 单测里不 unref 的话，对话框没关就会把测试进程挂住。
        interval?.unref?.()
        timer = interval
      }
    }
    const readClearance = () => {
      const text = String(clearanceInput.value ?? '').trim()
      if (text === '') return 0
      const value = Number(text)
      if (!Number.isFinite(value) || value < 0) return null
      return unitSelect.value === 'mm' ? value / 1000 : value
    }
    const submit = () => {
      if (working) return
      if (linkA.value === linkB.value) {
        showError(handle, errorEl, '请选择两个不同的链接。')
        return
      }
      const clearance = readClearance()
      if (clearance === null) {
        showError(handle, errorEl, '间隙必须是 ≥0 的有限数（可以留空表示 0）。')
        return
      }
      showError(handle, errorEl, '')
      setWorking(true)
      Promise.resolve(
        options.onRun?.({ linkA: linkA.value, linkB: linkB.value, clearance }),
      )
        .then((result) => {
          if (settled) return
          if (result?.ok === true) {
            finish(true)
            return
          }
          setWorking(false)
          showError(handle, errorEl, result?.message ?? '碰撞检查失败，请重试。')
        })
        .catch((error) => {
          if (settled) return
          setWorking(false)
          showError(
            handle,
            errorEl,
            `碰撞检查失败：${error instanceof Error ? error.message : String(error)}`,
          )
        })
    }
    cancel.addEventListener('click', () => finish(null))
    confirm.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
  })
}

/**
 * 剖切对话框（M2）：开关 + 方向（水平 Y / X / Z）+ 偏移（米）+ 翻转保留侧。
 *
 * 只做输入与校验，返回纯数据；写 store 由调用方（功能区）执行。关闭剖切
 * （「关闭剖切」按钮或取消勾选「启用」）时仍保留当前方向/偏移/翻转，避免
 * 再次开启要重新填。偏移是项目坐标下沿剖切轴的位置（米），与「对齐」平移
 * 同口径，不在对话框里做任何单位换算。
 *
 * @returns {Promise<{action:'apply'|'off', section:{enabled:boolean, axis:string,
 *   offset:number, flipped:boolean}}|null>} 取消返回 null
 */
export async function sectionDialog(api, options = {}) {
  const initial = normalizeSectionCut(options.state ?? createSectionCut())
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-section',
    title: options.title ?? '剖切',
    description:
      options.description ??
      '用水平/轴向剖切面裁剪当前项目的全部 IFC 链接；对之后加载的链接与几何页同样生效。',
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法打开剖切设置。', 'error')
    return null
  }
  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  form.append(
    createEl(
      doc,
      'p',
      'bio-bim-dialog-hint',
      '偏移单位：米（项目坐标下沿剖切轴的位置，与「对齐」平移一致）。' +
        'BIM 模型是 Y-up，默认「水平」即 Y 轴；关闭后偏移/方向/翻转仍保留。' +
        '剖切只裁模型材质，网格/辅助对象不参与。',
    ),
  )
  const current = createEl(
    doc,
    'p',
    'bio-bim-dialog-hint bio-bim-section-current',
    `当前：${formatSectionCut(initial)}`,
  )
  current.dataset.bimSectionCurrent = ''
  form.append(current)

  const enabled = checkboxRow(doc, '启用剖切', initial.enabled)
  enabled.input.dataset.bimSectionEnabled = ''
  form.append(enabled.row)

  const axis = selectInput(
    doc,
    initial.axis,
    SECTION_CUT_AXES.map((value) => ({ value, label: sectionAxisLabel(value) })),
  )
  axis.dataset.bimSectionAxis = ''
  form.append(fieldRow(doc, '剖切方向', axis))

  const offset = numberInput(doc, String(initial.offset), '0.1')
  offset.dataset.bimSectionOffset = ''
  form.append(fieldRow(doc, '偏移（m）', offset))

  const flipped = checkboxRow(doc, '翻转保留侧（移除另一侧）', initial.flipped)
  flipped.input.dataset.bimSectionFlipped = ''
  form.append(flipped.row)

  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  form.append(errorEl)
  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const off = button(doc, options.offLabel ?? '关闭剖切', false)
  const confirm = button(doc, options.confirmLabel ?? '应用', true)
  footer.append(cancel, off, confirm)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeHandle(handle)
      resolve(value)
    }
    const readOffset = () => {
      const text = String(offset.value ?? '').trim()
      if (text === '') return 0
      const value = Number(text)
      return Number.isFinite(value) ? value : null
    }
    const readFields = () => ({
      axis: axis.value,
      offset: readOffset(),
      flipped: flipped.input.checked === true,
    })
    const submit = () => {
      const fields = readFields()
      if (fields.offset === null) {
        showError(handle, errorEl, '偏移必须是有限数（单位：米；可以留空表示 0）。')
        offset.focus?.()
        return
      }
      showError(handle, errorEl, '')
      finish({
        action: 'apply',
        section: {
          enabled: enabled.input.checked === true,
          axis: fields.axis,
          offset: fields.offset,
          flipped: fields.flipped,
        },
      })
    }
    const turnOff = () => {
      const fields = readFields()
      finish({
        action: 'off',
        section: {
          enabled: false,
          axis: fields.axis,
          offset: fields.offset === null ? initial.offset : fields.offset,
          flipped: fields.flipped,
        },
      })
    }
    cancel.addEventListener('click', () => finish(null))
    off.addEventListener('click', turnOff)
    confirm.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
  })
}

/** 重新填充下拉选项（保留元素，重建 option；假 DOM/真 DOM 都适用）。 */
function replaceSelectOptions(doc, select, options) {
  const nodes = []
  for (const option of options) {
    const element = createEl(doc, 'option', '', option.label)
    element.value = option.value
    nodes.push(element)
  }
  select.replaceChildren(...nodes)
}

/**
 * 按属性着色对话框（M2）。
 *
 * 用户先选链接（多链接项目按链接隔离规则），再选属性集与属性名；目录由调用
 * 方异步提供（宿主 `/api/ifc/property-catalog`，不拉逐构件属性）。对话框显示
 * 当前链接正在使用的规则，并允许「恢复按类型着色」。
 *
 * 对话框只收集选择并返回纯数据；真正拉属性值/上色由调用方交给 store（同一份
 * 规则也供后续 M3 的 `bim.color_by_property` 工具调用）。
 *
 * @returns {Promise<{linkId:string, action:'apply', propertySet:string, propertyName:string}
 *   | {linkId:string, action:'clear'}|null>}
 */
export async function propertyColorDialog(api, options = {}) {
  const links = Array.isArray(options.links) ? options.links : []
  if (links.length === 0) {
    api?.notify?.('当前项目没有 IFC 链接，无法按属性着色。', 'warn')
    return null
  }
  const catalogOf = typeof options.catalogOf === 'function' ? options.catalogOf : null
  const ruleOf = typeof options.ruleOf === 'function' ? options.ruleOf : () => null
  const handle = openBimDialog(api, {
    id: options.id ?? 'bio-bim-color-by-property',
    title: options.title ?? '按属性着色',
    description:
      options.description ??
      '按「属性集 / 属性名」的取值给构件着色；同一取值跨会话同色，属性缺失/空值与值不唯一各有明确颜色。',
    size: 'compact',
  })
  if (handle === null) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法按属性着色。', 'error')
    return null
  }
  const doc = docOf(handle)
  const form = createEl(doc, 'form', 'bio-bim-dialog-form')
  form.setAttribute('novalidate', '')
  handle.body.append(form)
  form.append(
    createEl(
      doc,
      'p',
      'bio-bim-dialog-hint',
      '按该属性的取值确定性着色：同值同色；属性缺失或为空显示中性灰，值不唯一显示警示色并在结果中计数。' +
        '着色只影响视口显示，不修改 IFC 文件。',
    ),
  )
  const ruleEl = createEl(doc, 'p', 'bio-bim-dialog-hint bio-bim-dialog-rule')
  ruleEl.dataset.bimColorRule = ''
  form.append(ruleEl)

  const initialId = links.some((link) => link.id === options.selectedId)
    ? options.selectedId
    : links[0].id
  const linkSelect = selectInput(
    doc,
    initialId,
    links.map((link) => ({
      value: link.id,
      label: `${link.displayName ?? link.id}（${disciplineLabel(link.discipline)}）`,
    })),
  )
  form.append(fieldRow(doc, '链接', linkSelect))
  const setSelect = selectInput(doc, '', [])
  setSelect.disabled = true
  form.append(fieldRow(doc, '属性集', setSelect))
  const nameSelect = selectInput(doc, '', [])
  nameSelect.disabled = true
  form.append(fieldRow(doc, '属性名', nameSelect))
  const infoEl = createEl(doc, 'p', 'bio-bim-dialog-hint bio-bim-dialog-coverage')
  infoEl.dataset.bimColorCoverage = ''
  form.append(infoEl)
  const errorEl = createEl(doc, 'p', 'bio-bim-dialog-error')
  errorEl.hidden = true
  form.append(errorEl)

  const footer = createEl(doc, 'div', 'bio-bim-dialog-footer')
  handle.footer.append(footer)
  const cancel = button(doc, options.cancelLabel ?? '取消', false)
  const restore = button(doc, options.restoreLabel ?? '恢复按类型着色', false)
  const apply = button(doc, options.confirmLabel ?? '应用', true)
  footer.append(cancel, restore, apply)

  let catalog = null
  let loadToken = 0
  let settled = false

  const linkName = (linkId) => links.find((link) => link.id === linkId)?.displayName ?? linkId

  const renderCurrentRule = () => {
    const linkId = linkSelect.value
    const rule = ruleOf(linkId)
    const valid =
      rule !== null &&
      typeof rule === 'object' &&
      typeof rule.propertySet === 'string' &&
      rule.propertySet !== '' &&
      typeof rule.propertyName === 'string' &&
      rule.propertyName !== ''
    if (valid) {
      ruleEl.textContent = `当前规则：${linkName(linkId)} · ${rule.propertySet} / ${rule.propertyName}`
      ruleEl.dataset.bimColorRule = `${rule.propertySet} / ${rule.propertyName}`
    } else {
      ruleEl.textContent = `当前规则：${linkName(linkId)} · 按 IFC 类型着色`
      ruleEl.dataset.bimColorRule = 'type'
    }
    restore.disabled = !valid
  }

  const updateCoverage = () => {
    if (catalog === null) return
    const entry = catalog.entries.find(
      (item) =>
        item.propertySet === setSelect.value && item.propertyName === nameSelect.value,
    )
    if (entry === undefined) {
      infoEl.textContent = ''
      return
    }
    const total = Number.isFinite(catalog.totalElements) ? catalog.totalElements : 0
    const missing = Math.max(0, total - entry.elementCount)
    infoEl.textContent =
      `该属性覆盖 ${entry.elementCount} 个构件` +
      (missing > 0 ? `，${missing} 个构件缺失该属性` : '') +
      (total > 0 ? `（共 ${total} 个构件）` : '')
  }

  const populateNames = (preferredRule) => {
    const propertySet = setSelect.value
    const names = catalog.entries
      .filter((entry) => entry.propertySet === propertySet)
      .map((entry) => ({
        value: entry.propertyName,
        label: `${entry.propertyName}（${entry.elementCount} 个构件）`,
      }))
    replaceSelectOptions(doc, nameSelect, names)
    nameSelect.disabled = names.length === 0
    if (names.length === 0) {
      nameSelect.value = ''
    } else if (
      preferredRule !== null &&
      preferredRule.propertySet === propertySet &&
      names.some((item) => item.value === preferredRule.propertyName)
    ) {
      nameSelect.value = preferredRule.propertyName
    } else {
      nameSelect.value = names[0].value
    }
    updateCoverage()
  }

  const populateCatalog = (loaded, preferredRule) => {
    catalog = loaded
    const sets = []
    for (const entry of catalog.entries) {
      if (!sets.includes(entry.propertySet)) sets.push(entry.propertySet)
    }
    replaceSelectOptions(
      doc,
      setSelect,
      sets.map((propertySet) => ({ value: propertySet, label: propertySet })),
    )
    setSelect.disabled = sets.length === 0
    if (sets.length === 0) {
      setSelect.value = ''
      nameSelect.disabled = true
      replaceSelectOptions(doc, nameSelect, [])
      nameSelect.value = ''
      infoEl.textContent = '这个链接没有可供着色的属性集。'
      apply.disabled = true
      return
    }
    const preferredSet =
      preferredRule !== null &&
      typeof preferredRule.propertySet === 'string' &&
      sets.includes(preferredRule.propertySet)
        ? preferredRule.propertySet
        : sets[0]
    setSelect.value = preferredSet
    populateNames(preferredRule)
    apply.disabled = false
    showError(handle, errorEl, '')
  }

  const loadFor = async (linkId, preferredRule) => {
    const token = ++loadToken
    catalog = null
    setSelect.disabled = true
    nameSelect.disabled = true
    apply.disabled = true
    infoEl.textContent = '正在读取属性目录…'
    replaceSelectOptions(doc, setSelect, [])
    setSelect.value = ''
    replaceSelectOptions(doc, nameSelect, [])
    nameSelect.value = ''
    showError(handle, errorEl, '')
    if (catalogOf === null) {
      infoEl.textContent = ''
      showError(handle, errorEl, '当前宿主不支持读取属性目录，无法按属性着色。')
      return
    }
    try {
      const loaded = await catalogOf(linkId)
      if (settled || token !== loadToken) return
      const entries = Array.isArray(loaded?.entries)
        ? loaded.entries.filter(
            (entry) =>
              entry !== null &&
              typeof entry === 'object' &&
              typeof entry.propertySet === 'string' &&
              entry.propertySet !== '' &&
              typeof entry.propertyName === 'string' &&
              entry.propertyName !== '',
          )
        : []
      populateCatalog(
        {
          entries,
          totalElements: Number.isFinite(loaded?.totalElements)
            ? Math.max(0, Math.trunc(loaded.totalElements))
            : 0,
        },
        preferredRule,
      )
    } catch (error) {
      if (settled || token !== loadToken) return
      catalog = null
      infoEl.textContent = ''
      showError(
        handle,
        errorEl,
        `读取属性目录失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  linkSelect.addEventListener('change', () => {
    renderCurrentRule()
    void loadFor(linkSelect.value, ruleOf(linkSelect.value))
  })
  setSelect.addEventListener('change', () => {
    if (catalog === null) return
    populateNames(null)
  })
  nameSelect.addEventListener('change', () => updateCoverage())

  renderCurrentRule()
  void loadFor(initialId, ruleOf(initialId))

  return new Promise((resolve) => {
    const finish = (value) => {
      if (settled) return
      settled = true
      loadToken += 1
      closeHandle(handle)
      resolve(value)
    }
    const submit = () => {
      if (catalog === null) {
        showError(handle, errorEl, '属性目录尚未加载完成，请稍候。')
        return
      }
      const linkId = linkSelect.value
      const propertySet = setSelect.value
      const propertyName = nameSelect.value
      if (typeof linkId !== 'string' || linkId === '') {
        showError(handle, errorEl, '请选择链接。')
        return
      }
      if (typeof propertySet !== 'string' || propertySet === '' ||
          typeof propertyName !== 'string' || propertyName === '') {
        showError(handle, errorEl, '请选择属性集与属性名。')
        return
      }
      finish({ action: 'apply', linkId, propertySet, propertyName })
    }
    cancel.addEventListener('click', () => finish(null))
    restore.addEventListener('click', () => {
      const linkId = linkSelect.value
      if (typeof linkId !== 'string' || linkId === '') return
      finish({ action: 'clear', linkId })
    })
    apply.addEventListener('click', submit)
    if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(submit)
  })
}
