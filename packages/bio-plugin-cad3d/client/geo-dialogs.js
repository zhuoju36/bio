/**
 * 几何创建对话框（当前只有「点…」）。
 *
 * 使用宿主 facade 的 `api.openDialog`（平台非模态窗口：画布仍可旋转/拾取），
 * 表单用轻量 DOM（不 import bio-ui；宿主原语不经过客户端插件 facade 转发时
 * 也能工作）。颜色/间距全部是 `--bio-*` token，样式由 `index.js` 注入。
 *
 * 行为约束：
 *  - X/Y/Z 单位米、允许小数；空值/非数字**内联报错**，不发请求（零写入）；
 *  - 服务端失败原文显示在窗口错误条，**不关窗**，用户可以改坐标重试；
 *  - 成功由会话选中新点并关闭窗口，不伪造"已创建"提示。
 *
 * 矩形面不在对话框里创建：它是"点选 3 个已有点"的交互（见
 * `geo-commands.js` 的拾取控制器），本文件不提供假成功入口。
 */

/** 点对话框稳定 id（平台按 id 保证单实例）。 */
export const GEO_POINT_DIALOG_ID = 'bio-plugin-cad3d.geo.point'

/** 对话框样式；只使用 token。 */
export const GEO_DIALOG_STYLES = `
.bio-geo-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-1) 0;
}
.bio-geo-dialog-hint {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-geo-field {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-2);
}
.bio-geo-field-label {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
}
.bio-geo-input {
  width: 100%;
  min-width: 0;
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-variant-numeric: tabular-nums;
}
.bio-geo-input:focus {
  outline: none;
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}
.bio-geo-input[aria-invalid="true"] {
  border-color: var(--bio-error);
}
.bio-geo-inline-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-geo-inline-error[hidden] {
  display: none;
}
.bio-geo-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
}
.bio-geo-btn {
  min-width: 72px;
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}
.bio-geo-btn:hover {
  background: var(--bio-hover);
}
.bio-geo-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-geo-btn[disabled] {
  opacity: 0.55;
  cursor: default;
}
.bio-geo-btn-primary {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-weight: 600;
}
.bio-geo-btn-primary:hover {
  background: var(--bio-accent-text);
}
`

const AXES = Object.freeze([
  { key: 'x', label: 'X（m）', index: 0 },
  { key: 'y', label: 'Y（m）', index: 1 },
  { key: 'z', label: 'Z（m）', index: 2 },
])

/** 对话框当前是否打开（平台按 id 单实例；重复命令只提层，不重复挂表单）。 */
let pointDialogOpen = false

/** 解析一个坐标输入：空/非数字返回 undefined（不把空值当 0）。 */
export function parseCoordinate(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/**
 * 打开「创建点」对话框。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{ session: object }} options
 * @returns {{ok:boolean, message?:string, opened?:boolean, focused?:boolean}}
 */
export function openPointDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    const message = '当前宿主没有对话框能力（openDialog），无法创建点。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const session = options.session
  if (session === null || typeof session !== 'object' || typeof session.create !== 'function') {
    const message = '几何会话尚未就绪，无法创建点。'
    api.notify?.(message, 'error')
    return { ok: false, message }
  }

  // 平台按 id 保证单实例；重复命令只把已有窗口提到最前，不能再挂第二份表单。
  if (pointDialogOpen) {
    try {
      api.openDialog({ id: GEO_POINT_DIALOG_ID, title: '创建点' })
    } catch {
      // 已存在但被宿主拒绝提层：忽略，用户可直接点窗口。
    }
    return { ok: true, focused: true }
  }

  let handle
  try {
    handle = api.openDialog({
      id: GEO_POINT_DIALOG_ID,
      title: '创建点',
      description: '按 X / Y / Z 坐标创建点对象，单位米（m）。',
      size: 'compact',
      initialFocus: 'first-field',
      onClose: () => {
        pointDialogOpen = false
      },
    })
  } catch (error) {
    const message = `无法打开创建点对话框：${error instanceof Error ? error.message : String(error)}`
    api.notify?.(message, 'error')
    return { ok: false, message }
  }
  pointDialogOpen = true

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const form = doc.createElement('form')
  form.className = 'bio-geo-dialog-form'
  form.setAttribute('data-geo-dialog', 'point')
  form.setAttribute('novalidate', '')
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void submit()
  })

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-dialog-hint'
  hint.textContent = '允许小数；坐标会原样提交给服务端，非法输入不会产生对象。'
  form.append(hint)

  const inputs = new Map()
  for (const axis of AXES) {
    const field = doc.createElement('label')
    field.className = 'bio-geo-field'
    const label = doc.createElement('span')
    label.className = 'bio-geo-field-label'
    label.textContent = axis.label
    const input = doc.createElement('input')
    input.className = 'bio-geo-input'
    input.type = 'text'
    input.inputMode = 'decimal'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.value = '0'
    input.setAttribute('data-geo-axis', axis.key)
    input.setAttribute('aria-label', axis.label)
    input.addEventListener('input', () => {
      input.setAttribute('aria-invalid', 'false')
      error.hidden = true
    })
    inputs.set(axis.key, input)
    field.append(label, input)
    form.append(field)
  }

  const error = doc.createElement('p')
  error.className = 'bio-geo-inline-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  form.append(error)
  handle.body.append(form)

  const footer = doc.createElement('div')
  footer.className = 'bio-geo-dialog-footer'
  const cancel = doc.createElement('button')
  cancel.type = 'button'
  cancel.className = 'bio-geo-btn'
  cancel.textContent = '取消'
  cancel.setAttribute('data-action', 'cancel')
  cancel.addEventListener('click', () => handle.close())
  const submitButton = doc.createElement('button')
  submitButton.type = 'button'
  submitButton.className = 'bio-geo-btn bio-geo-btn-primary'
  submitButton.textContent = '创建'
  submitButton.setAttribute('data-action', 'submit')
  submitButton.addEventListener('click', () => {
    void submit()
  })
  footer.append(cancel, submitButton)
  handle.footer.append(footer)

  let submitting = false

  function showInlineError(message, invalidInput) {
    error.textContent = message
    error.hidden = false
    for (const input of inputs.values()) input.setAttribute('aria-invalid', 'true')
    ;(invalidInput ?? inputs.values().next().value)?.focus?.()
  }

  async function submit() {
    if (submitting) return
    const coordinates = []
    for (const axis of AXES) {
      const input = inputs.get(axis.key)
      const value = parseCoordinate(input?.value ?? '')
      if (value === undefined) {
        showInlineError(`${axis.label} 不是有效数字，请输入米制小数。`, input)
        return
      }
      if (input !== undefined) input.setAttribute('aria-invalid', 'false')
      coordinates[axis.index] = value
    }
    error.hidden = true
    submitting = true
    submitButton.disabled = true
    cancel.disabled = true
    submitButton.textContent = '创建中…'
    handle.setBusy?.(true, '正在创建点…')
    let result
    try {
      result = await session.create({ kind: 'point', point: coordinates })
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    } finally {
      submitting = false
    }
    if (result?.ok !== true) {
      submitting = false
      submitButton.disabled = false
      cancel.disabled = false
      submitButton.textContent = '创建'
      handle.setBusy?.(false)
      handle.setError?.(result?.message ?? '创建点失败。')
      return
    }
    handle.close()
    const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
    api.notify?.(`已创建点${created}。`, 'info')
  }

  handle.setOnSubmit?.(() => {
    void submit()
  })
  handle.focusInitial?.()
  return { ok: true, opened: true }
}
