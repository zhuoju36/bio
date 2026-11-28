/**
 * 几何创建/编辑对话框（点… / 圆… / 椭圆… / 移动点…）。
 *
 * 使用宿主 facade 的 `api.openDialog`（平台非模态窗口：画布仍可旋转/拾取），
 * 表单用轻量 DOM（不 import bio-ui；宿主原语不经过客户端插件 facade 转发时
 * 也能工作）。颜色/间距全部是 `--bio-*` token，样式由 `index.js` 注入。
 *
 * 行为约束：
 *  - 输入单位统一米（旋转角用度），允许小数；空值/非数字**内联报错**，
 *    不发请求（零写入）；
 *  - 服务端失败原文显示在窗口错误条，**不关窗**，用户可以改值重试；
 *  - 成功由会话选中新对象并关闭窗口，不伪造"已创建"提示；
 *  - 圆心/椭圆中心由命令层先拾取点，再打开对话框——对话框不负责拾取；
 *  - M2a 的圆/椭圆固定在 XY 平面（法向 `[0,0,1]`），对话框里没有法向输入；
 *    M2b 接入 CPlane 后再放开。
 *
 * 矩形面/弧/样条不在对话框里创建：它们是"点选已有点"的交互（见
 * `geo-commands.js` 的拾取控制器），本文件不提供假成功入口。
 */

/** 点对话框稳定 id（平台按 id 保证单实例）。 */
export const GEO_POINT_DIALOG_ID = 'bio-plugin-cad3d.geo.point'

/** 圆对话框稳定 id。 */
export const GEO_CIRCLE_DIALOG_ID = 'bio-plugin-cad3d.geo.circle'

/** 椭圆对话框稳定 id。 */
export const GEO_ELLIPSE_DIALOG_ID = 'bio-plugin-cad3d.geo.ellipse'

/** 移动点对话框稳定 id。 */
export const GEO_MOVE_POINT_DIALOG_ID = 'bio-plugin-cad3d.geo.move-point'

/** M2a 的圆/椭圆平面固定为 XY（法向 +Z）。 */
const FIXED_NORMAL = Object.freeze([0, 0, 1])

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
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-2);
}
.bio-geo-field-label {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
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

/**
 * 当前打开的对话框 id。平台按 id 保证单实例；这里的状态只为"重复命令
 * 只把已有窗口提到最前，不再挂第二份表单"服务。
 */
const openDialogIds = new Set()

/** 解析一个数字输入：空/非数字返回 undefined（不把空值当 0）。 */
export function parseCoordinate(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 解析一个必须 > 0 的长度（半径/半轴）；空、非数字、≤ 0 一律 undefined。 */
export function parsePositiveLength(text) {
  const value = parseCoordinate(text)
  if (value === undefined) return undefined
  return value > 0 ? value : undefined
}

function isSessionReady(session, method) {
  return session !== null && typeof session === 'object' && typeof session[method] === 'function'
}

function formatPlainNumber(value) {
  return Number.isFinite(value) ? String(value) : '0'
}

/**
 * 打开一个几何对话框的外壳：单实例检查、标题/描述、正文/页脚容器。
 *
 * @returns {{failure:object}|{focused:object}|{
 *   handle:object, doc:Document, form:HTMLFormElement,
 *   error:HTMLElement, footer:HTMLElement, submitButton:HTMLElement,
 *   cancelButton:HTMLElement, inputs:HTMLElement[],
 * }}
 */
function openDialogShell(api, config) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    const message = `当前宿主没有对话框能力（openDialog），无法${config.actionText}。`
    api?.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  if (!isSessionReady(config.session, config.requireMethod)) {
    const message = `几何会话尚未就绪，无法${config.actionText}。`
    api.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  if (openDialogIds.has(config.id)) {
    try {
      api.openDialog({ id: config.id, title: config.title })
    } catch {
      // 已存在但被宿主拒绝提层：忽略，用户可直接点窗口。
    }
    return { focused: { ok: true, focused: true } }
  }

  let handle
  try {
    handle = api.openDialog({
      id: config.id,
      title: config.title,
      description: config.description,
      size: 'compact',
      initialFocus: 'first-field',
      onClose: () => {
        openDialogIds.delete(config.id)
      },
    })
  } catch (error) {
    const message = `无法打开${config.actionText}对话框：${error instanceof Error ? error.message : String(error)}`
    api.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  openDialogIds.add(config.id)

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const form = doc.createElement('form')
  form.className = 'bio-geo-dialog-form'
  form.setAttribute('data-geo-dialog', config.dialogKind)
  form.setAttribute('novalidate', '')
  handle.body.append(form)

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-dialog-hint'
  hint.textContent = config.hintText
  form.append(hint)

  const inputs = []
  for (const field of config.fields) {
    const wrapper = doc.createElement('label')
    wrapper.className = 'bio-geo-field'
    const label = doc.createElement('span')
    label.className = 'bio-geo-field-label'
    label.textContent = field.label
    const input = doc.createElement('input')
    input.className = 'bio-geo-input'
    input.type = 'text'
    input.inputMode = 'decimal'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.value = field.value
    if (field.param !== undefined) input.setAttribute('data-geo-param', field.param)
    if (field.axis !== undefined) input.setAttribute('data-geo-axis', field.axis)
    input.setAttribute('aria-label', field.label)
    input.addEventListener('input', () => {
      input.setAttribute('aria-invalid', 'false')
      error.hidden = true
    })
    inputs.push(input)
    wrapper.append(label, input)
    form.append(wrapper)
  }

  const error = doc.createElement('p')
  error.className = 'bio-geo-inline-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  form.append(error)

  const footer = doc.createElement('div')
  footer.className = 'bio-geo-dialog-footer'
  const cancelButton = doc.createElement('button')
  cancelButton.type = 'button'
  cancelButton.className = 'bio-geo-btn'
  cancelButton.textContent = '取消'
  cancelButton.setAttribute('data-action', 'cancel')
  cancelButton.addEventListener('click', () => handle.close())
  const submitButton = doc.createElement('button')
  submitButton.type = 'button'
  submitButton.className = 'bio-geo-btn bio-geo-btn-primary'
  submitButton.textContent = config.submitText
  submitButton.setAttribute('data-action', 'submit')
  footer.append(cancelButton, submitButton)
  handle.footer.append(footer)

  return {
    handle,
    doc,
    form,
    error,
    footer,
    submitButton,
    cancelButton,
    inputs,
  }
}

/**
 * 表单通用提交流程：解析输入 → 业务校验 → 发请求 → 成功关窗/失败留窗。
 *
 * @param {object} api
 * @param {object} shell openDialogShell 的返回值
 * @param {object} config
 * @param {Array<{key:string, label:string, parse?:(text:string)=>number|undefined}>} config.fields
 * @param {(values:object)=>string|null} [config.validate] 返回错误文案（null 表示通过）
 * @param {(values:object)=>Promise<object>} config.perform
 */
function wireForm(api, shell, config) {
  const { handle, error, submitButton, cancelButton, inputs } = shell
  const values = {}
  let submitting = false

  function showInlineError(message, invalidIndex) {
    error.textContent = message
    error.hidden = false
    for (const input of inputs) input.setAttribute('aria-invalid', 'true')
    const target = invalidIndex === undefined ? inputs[0] : inputs[invalidIndex]
    target?.focus?.()
  }

  async function submit() {
    if (submitting) return
    for (let index = 0; index < config.fields.length; index += 1) {
      const field = config.fields[index]
      const input = inputs[index]
      const parse = field.parse ?? parseCoordinate
      const value = parse(input?.value ?? '')
      if (value === undefined) {
        showInlineError(`${field.label} 不是有效数字，请输入${field.hint ?? '米制小数'}。`, index)
        return
      }
      if (input !== undefined) input.setAttribute('aria-invalid', 'false')
      values[field.key] = value
    }
    const customError = config.validate?.(values) ?? null
    if (customError !== null) {
      showInlineError(customError.message, customError.index)
      return
    }
    error.hidden = true
    submitting = true
    submitButton.disabled = true
    cancelButton.disabled = true
    submitButton.textContent = config.busyText
    handle.setBusy?.(true, config.busyText)
    let result
    try {
      result = await config.perform(values)
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    } finally {
      submitting = false
    }
    if (result?.ok !== true) {
      submitButton.disabled = false
      cancelButton.disabled = false
      submitButton.textContent = config.submitText
      handle.setBusy?.(false)
      handle.setError?.(result?.message ?? `${config.actionText}失败。`)
      return
    }
    handle.close()
    config.onSuccess?.(result)
  }

  submitButton.addEventListener('click', () => {
    void submit()
  })
  shell.form.addEventListener('submit', (event) => {
    event.preventDefault()
    void submit()
  })
  handle.setOnSubmit?.(() => {
    void submit()
  })
  handle.focusInitial?.()
  return { submit }
}

/**
 * 打开「创建点」对话框。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{ session: object }} options
 * @returns {{ok:boolean, message?:string, opened?:boolean, focused?:boolean}}
 */
export function openPointDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: GEO_POINT_DIALOG_ID,
    title: '创建点',
    description: '按 X / Y / Z 坐标创建点对象，单位米（m）。',
    dialogKind: 'point',
    actionText: '创建点',
    hintText: '允许小数；坐标会原样提交给服务端，非法输入不会产生对象。',
    fields: AXES.map((axis) => ({
      key: axis.key,
      label: axis.label,
      axis: axis.key,
      value: '0',
    })),
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: AXES.map((axis) => ({ key: axis.key, label: axis.label })),
    perform: (values) =>
      options.session.create({
        kind: 'point',
        point: [values.x, values.y, values.z],
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(`已创建点${created}。`, 'info')
    },
    actionText: '创建点',
    submitText: '创建',
    busyText: '创建中…',
  })
  // 点对话框的错误文案沿用 P169 的说法（带轴名），由通用流程给出。
  return { ok: true, opened: true }
}

/**
 * 打开「创建圆」对话框（圆心已在命令层拾取）。
 *
 * 圆固定在 XY 平面（法向 `[0,0,1]`），半径单位米。
 *
 * @param {object} api
 * @param {{ session: object, centerId: string }} options
 */
export function openCircleDialog(api, options = {}) {
  const centerId = typeof options.centerId === 'string' ? options.centerId : ''
  if (centerId === '') {
    const message = '创建圆需要先拾取一个点作为圆心。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_CIRCLE_DIALOG_ID,
    title: '创建圆',
    description: `圆心 ${centerId}，半径单位米（m）。`,
    dialogKind: 'circle',
    actionText: '创建圆',
    hintText: `圆心：${centerId}；单位 m。M2a 的圆固定在 XY 平面（法向 [0,0,1]）。`,
    fields: [{ key: 'radius', label: '半径（m）', param: 'radius', value: '1' }],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [{ key: 'radius', label: '半径（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' }],
    perform: (values) =>
      options.session.create({
        kind: 'circle',
        center: centerId,
        normal: [...FIXED_NORMAL],
        radius: values.radius,
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(`已创建圆${created}。`, 'info')
    },
    actionText: '创建圆',
    submitText: '创建',
    busyText: '创建中…',
  })
  return { ok: true, opened: true }
}

/**
 * 打开「创建椭圆」对话框（中心已在命令层拾取）。
 *
 * 长短半轴单位米，旋转角用度（文档里存弧度）；圆/椭圆在 M2a 都固定在
 * XY 平面，normal 恒为 `[0,0,1]`。
 *
 * @param {object} api
 * @param {{ session: object, centerId: string }} options
 */
export function openEllipseDialog(api, options = {}) {
  const centerId = typeof options.centerId === 'string' ? options.centerId : ''
  if (centerId === '') {
    const message = '创建椭圆需要先拾取一个点作为中心。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_ELLIPSE_DIALOG_ID,
    title: '创建椭圆',
    description: `中心 ${centerId}，长短半轴单位米（m），旋转角单位度（°）。`,
    dialogKind: 'ellipse',
    actionText: '创建椭圆',
    hintText: `中心：${centerId}；单位 m。旋转角以度输入，M2a 的椭圆固定在 XY 平面（法向 [0,0,1]）。`,
    fields: [
      { key: 'major', label: '长半轴（m）', param: 'major', value: '2' },
      { key: 'minor', label: '短半轴（m）', param: 'minor', value: '1' },
      { key: 'rotation', label: '旋转角（°）', param: 'rotation', value: '0' },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'major', label: '长半轴（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
      { key: 'minor', label: '短半轴（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
      { key: 'rotation', label: '旋转角（°）' },
    ],
    // 服务端契约要求 majorRadius ≥ minorRadius，写反了在客户端先拦下，
    // 避免一次注定 400 的请求；文案直接说怎么改。
    validate: (values) =>
      values.major < values.minor
        ? { message: '长半轴必须大于等于短半轴（长短轴写反了）。', index: 0 }
        : null,
    perform: (values) =>
      options.session.create({
        kind: 'ellipse',
        center: centerId,
        normal: [...FIXED_NORMAL],
        majorRadius: values.major,
        minorRadius: values.minor,
        rotation: (values.rotation * Math.PI) / 180,
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(`已创建椭圆${created}。`, 'info')
    },
    actionText: '创建椭圆',
    submitText: '创建',
    busyText: '创建中…',
  })
  return { ok: true, opened: true }
}

/**
 * 打开「移动点」对话框：输入 X/Y/Z **绝对坐标**（m），提交
 * `POST /api/geo/update {id, patch:{point}}`。
 *
 * 坐标与当前值完全相同时关闭窗口且**不发请求**（零写入）。
 *
 * @param {object} api
 * @param {{ session: object, id: string }} options
 */
export function openMovePointDialog(api, options = {}) {
  const session = options.session
  const id = typeof options.id === 'string' ? options.id : ''
  if (id === '') {
    const message = '移动点需要先选中一个点对象。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = session?.getState?.()?.document
  const target = document?.objects?.find?.((object) => object?.id === id)
  if (target === undefined || target.kind !== 'point') {
    const message = `对象 ${id} 不是点，无法移动。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const current = Array.isArray(target.point) ? target.point : [0, 0, 0]

  const shell = openDialogShell(api, {
    id: GEO_MOVE_POINT_DIALOG_ID,
    title: '移动点',
    description: `对象 ${id}：输入移动后的绝对坐标，单位米（m）。`,
    dialogKind: 'move-point',
    actionText: '移动点',
    hintText: `对象 ${id}；输入绝对坐标（m），引用该点的线/曲线会自动跟随。坐标未变时不会发请求。`,
    fields: AXES.map((axis, index) => ({
      key: axis.key,
      label: axis.label,
      axis: axis.key,
      value: formatPlainNumber(current[index]),
    })),
    submitText: '移动',
    busyText: '移动中…',
    session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: AXES.map((axis) => ({ key: axis.key, label: axis.label })),
    perform: async (values) => {
      const next = [values.x, values.y, values.z]
      const unchanged =
        current[0] === next[0] && current[1] === next[1] && current[2] === next[2]
      if (unchanged) return { ok: true, unchanged: true, id }
      return session.update(id, { point: next })
    },
    onSuccess: (result) => {
      if (result.unchanged === true) {
        api.notify?.('坐标未变化，未发送请求。', 'info')
        return
      }
      const moved = typeof result.id === 'string' && result.id !== '' ? result.id : id
      api.notify?.(`已移动点 ${moved}。`, 'info')
    },
    actionText: '移动点',
    submitText: '移动',
    busyText: '移动中…',
  })
  return { ok: true, opened: true }
}
