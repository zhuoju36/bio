/**
 * CAD 文件 / 外部参照 / 布局 / 编组对话框（P314）。
 *
 * 为什么用平台对话框（`api.openDialog`）而不是原生 `prompt`/`confirm`：
 * 原生弹窗跟随不了主题、按钮顺序随系统变，验收也禁止（0 原生 dialog）。
 * 平台对话框是非模态的，打开时画布仍可看，失败原文留在窗口里可改重试。
 *
 * 所有对话框只调用视口 API（`window.__draftViewportApi`），**不直接发请求**——
 * 文件打开/另存为、外部参照的真实读写都在视口 + 服务端那一条路径上，
 * 对话框只是表单。这样 AI 工具与界面走的是同一套能力（AGENTS §0.1）。
 */

/** 对话框样式（只使用 token）。 */
export const CAD_DIALOG_STYLES = `
.bio-cad-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-height: 0;
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.5 system-ui, sans-serif;
}
.bio-cad-dialog-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-dialog-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-cad-dialog-error[hidden] {
  display: none;
}
.bio-cad-dialog-field {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}
.bio-cad-dialog-label {
  flex: 0 0 auto;
  color: var(--bio-muted);
}
.bio-cad-dialog-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 26px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
}
.bio-cad-dialog-input:focus {
  border-color: var(--bio-focus-ring);
}
.bio-cad-dialog-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 220px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  padding: var(--bio-space-1);
}
.bio-cad-dialog-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 3px var(--bio-space-1);
  border-radius: var(--bio-radius-md);
}
.bio-cad-dialog-row:hover {
  background: var(--bio-hover);
}
.bio-cad-dialog-row.is-current {
  background: var(--bio-sel);
}
.bio-cad-dialog-row-main {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-cad-dialog-row-meta {
  flex: 0 0 auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-dialog-row-actions {
  flex: 0 0 auto;
  display: flex;
  gap: var(--bio-space-1);
}
.bio-cad-dialog-btn {
  height: 24px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}
.bio-cad-dialog-btn:hover {
  background: var(--bio-hover);
}
.bio-cad-dialog-btn.is-primary {
  border-color: var(--bio-accent-border);
  color: var(--bio-on-accent);
  background: var(--bio-accent);
}
.bio-cad-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
}
.bio-cad-dialog-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}
.bio-cad-dialog-title {
  margin: var(--bio-space-1) 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-dialog-empty {
  margin: 0;
  padding: var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-dialog-inline {
  display: flex;
  gap: var(--bio-space-1);
}
`

/** 打开平台对话框；宿主没有 openDialog 时给出可读错误而不是静默失败。 */
function openCadDialog(api, options) {
  if (api === null || typeof api.openDialog !== 'function') {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法打开该窗口。', 'error')
    return null
  }
  try {
    const handle = api.openDialog({
      id: options.id,
      title: options.title,
      ...(options.description === undefined ? {} : { description: options.description }),
      size: options.size ?? 'compact',
      ...(options.width === undefined ? {} : { width: options.width }),
      initialFocus: 'first-field',
      onClose: options.onClose,
    })
    handle.root.classList.add('bio-cad-dialog')
    return handle
  } catch (error) {
    api.notify?.(
      `无法打开「${options.title}」：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
    return null
  }
}

/** 通用表单骨架：标题说明 + 字段容器 + 内联错误条 + 底部按钮。 */
function scaffold(api, options) {
  const handle = openCadDialog(api, options)
  if (handle === null) return null
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const form = doc.createElement('form')
  form.className = 'bio-cad-dialog-form'
  form.setAttribute('novalidate', '')
  form.dataset.role = options.role ?? 'cad-dialog'
  handle.body.append(form)
  if (options.hint !== undefined) {
    const hint = doc.createElement('p')
    hint.className = 'bio-cad-dialog-hint'
    hint.textContent = options.hint
    form.append(hint)
  }
  const error = doc.createElement('p')
  error.className = 'bio-cad-dialog-error'
  error.dataset.role = 'cad-dialog-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  const footer = doc.createElement('div')
  footer.className = 'bio-cad-dialog-footer'
  handle.footer.append(footer)
  const showError = (message) => {
    error.hidden = message === null || message === undefined
    error.textContent = message ?? ''
  }
  const button = (text, primary, onClick) => {
    const element = doc.createElement('button')
    element.type = 'button'
    element.className = `bio-cad-dialog-btn${primary ? ' is-primary' : ''}`
    element.textContent = text
    element.addEventListener('click', onClick)
    footer.append(element)
    return element
  }
  return { handle, doc, form, error, footer, showError, button, options }
}

/** 字段行：单行文本/数字输入。 */
function fieldRow(doc, label, input, hintText = undefined) {
  const row = doc.createElement('label')
  row.className = 'bio-cad-dialog-field'
  const text = doc.createElement('span')
  text.className = 'bio-cad-dialog-label'
  text.textContent = label
  row.append(text, input)
  if (hintText !== undefined) {
    const hint = doc.createElement('span')
    hint.className = 'bio-cad-dialog-row-meta'
    hint.textContent = hintText
    row.append(hint)
  }
  return row
}

/** 文本输入。 */
function textInput(doc, value, placeholder, role) {
  const input = doc.createElement('input')
  input.className = 'bio-cad-dialog-input'
  input.type = 'text'
  input.value = value ?? ''
  if (placeholder !== undefined) input.placeholder = placeholder
  if (role !== undefined) input.dataset.role = role
  input.autocomplete = 'off'
  input.spellcheck = false
  return input
}

/** 按钮（行内动作）。 */
function actionButton(doc, label, onClick, role = undefined) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'bio-cad-dialog-btn'
  button.textContent = label
  if (role !== undefined) button.dataset.role = role
  button.addEventListener('click', onClick)
  return button
}

/** 文件列表（`/api/draft/files`）；失败时把可操作原因显示出来。 */
async function fetchDraftFiles() {
  try {
    const response = await fetch('/api/draft/files')
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      return { ok: false, message: payload.error ?? `读取文件列表失败（HTTP ${response.status}）` }
    }
    return { ok: true, files: Array.isArray(payload.files) ? payload.files : [] }
  } catch (failure) {
    return {
      ok: false,
      message: `读取文件列表失败：${failure instanceof Error ? failure.message : String(failure)}`,
    }
  }
}

/** 文件行：名字 + 元信息 + 点击填入名称输入。 */
function renderFileRows(doc, files, list, input) {
  list.textContent = ''
  if (files.length === 0) {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = '图纸目录里还没有 DXF 文件。可先用「另存为」保存一张。'
    list.append(empty)
    return
  }
  for (const file of files) {
    const row = doc.createElement('div')
    row.className = 'bio-cad-dialog-row'
    row.dataset.file = file.name
    const name = doc.createElement('span')
    name.className = 'bio-cad-dialog-row-main'
    name.textContent = file.name
    name.title = file.path
    const meta = doc.createElement('span')
    meta.className = 'bio-cad-dialog-row-meta'
    meta.textContent = typeof file.bytes === 'number' ? `${Math.max(1, Math.round(file.bytes / 1024))} KB` : ''
    row.append(name, meta)
    row.addEventListener('click', () => {
      input.value = file.name
      input.focus()
    })
    list.append(row)
  }
}

/**
 * 「打开」对话框。
 *
 * @param {object} api
 * @param {object} viewport
 * @returns {Promise<void>}
 */
export async function openFileOpenDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.file-open',
    title: '打开图纸',
    description: '从图纸目录选择一个 DXF 文件；打开会替换当前图纸（未保存的改动会丢失）。',
    hint: '图纸目录由服务端给出（BIO_DATA_DIR/drafts）。也可以直接输入文件名。',
    role: 'cad-file-open',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const input = textInput(doc, '', 'plan.dxf', 'cad-file-open-name')
  form.append(fieldRow(doc, '文件名', input))
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-file-open-list'
  form.append(list)
  form.append(shell.error)
  const listState = await fetchDraftFiles()
  if (listState.ok) renderFileRows(doc, listState.files, list, input)
  else {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = listState.message
    list.append(empty)
  }

  const submit = async () => {
    const name = input.value.trim()
    if (name === '') {
      showError('请选择或输入要打开的文件名')
      return
    }
    const result = await viewport?.openFile?.(name)
    if (result?.ok !== true) {
      showError(result?.message ?? '打开失败')
      return
    }
    showError(null)
    handle.close()
    api?.notify?.(result.message ?? '已打开图纸')
  }
  button('取消', false, () => handle.close())
  button('打开', true, submit)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submit()
  })
  handle.setOnSubmit?.(submit)
  return undefined
}

/** 「另存为」对话框。 */
export function openSaveAsDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.file-save-as',
    title: '另存为',
    description: '把当前图纸写成 DXF；文件名相对图纸目录，保存后返回真实绝对路径。',
    hint: '扩展名缺省补 .dxf；同名文件会被覆盖（原内容不可恢复）。',
    role: 'cad-file-save-as',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const current = viewport?.commandState?.()?.fileName
  const suggested = `${String(current ?? 'drawing').replace(/\.dxf$/i, '')}-copy.dxf`
  const input = textInput(doc, suggested, 'drawing.dxf', 'cad-save-as-name')
  form.append(fieldRow(doc, '文件名', input))
  form.append(shell.error)

  const submit = async () => {
    const name = input.value.trim()
    if (name === '') {
      showError('文件名不能为空')
      return
    }
    const result = await viewport?.saveFileAs?.(name)
    if (result?.ok !== true) {
      showError(result?.message ?? '另存失败')
      return
    }
    showError(null)
    handle.close()
    api?.notify?.(result.message ?? '已另存为')
  }
  button('取消', false, () => handle.close())
  button('另存为', true, submit)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submit()
  })
  handle.setOnSubmit?.(submit)
  return undefined
}

/** 「外部参照：附着」对话框。 */
export async function openXrefAttachDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.xref-attach',
    title: '附着外部参照',
    description: '选择一个 DXF 作为外部参照读入当前图纸（只读显示，可重载/卸载/绑定）。',
    hint: '外部参照按真实文件读取；文件缺失时会在参照管理器里给出可操作提示。',
    role: 'cad-xref-attach',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const input = textInput(doc, '', 'xref.dxf', 'cad-xref-attach-name')
  form.append(fieldRow(doc, '参照文件', input))
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-xref-attach-list'
  form.append(list)
  form.append(shell.error)
  const listState = await fetchDraftFiles()
  if (listState.ok) renderFileRows(doc, listState.files, list, input)
  else {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = listState.message
    list.append(empty)
  }

  const submit = async () => {
    const name = input.value.trim()
    if (name === '') {
      showError('请选择或输入参照文件名')
      return
    }
    const result = await viewport?.attachXref?.(name)
    if (result?.ok !== true) {
      showError(result?.message ?? '附着失败')
      return
    }
    showError(null)
    handle.close()
    api?.notify?.(result.message ?? '已附着外部参照')
  }
  button('取消', false, () => handle.close())
  button('附着', true, submit)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submit()
  })
  handle.setOnSubmit?.(submit)
  return undefined
}

/** 「外部参照管理器」：列表 + 重载/卸载/启用/绑定/移除。 */
export function openXrefManagerDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.xref-manager',
    title: '外部参照管理器',
    description: '外部参照是只读的真实文件引用；重载会重新读取磁盘文件，卸载只隐藏不改文件。',
    hint: 'draft-rs 没有 XREF 表：参照不写入 DXF。需要把参照变成普通图元时用「绑定」。',
    role: 'cad-xref-manager',
    size: 'medium',
  })
  if (shell === null) return
  const { doc, form, showError, handle } = shell
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-xref-manager-list'
  const actions = doc.createElement('div')
  actions.className = 'bio-cad-dialog-inline'

  const render = () => {
    list.textContent = ''
    const refs = viewport?.xrefs?.() ?? []
    if (refs.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-cad-dialog-empty'
      empty.textContent = '还没有外部参照。点下面的「附着…」选择一张 DXF。'
      list.append(empty)
      return
    }
    for (const ref of refs) {
      const row = doc.createElement('div')
      row.className = `bio-cad-dialog-row${ref.visible ? '' : ' is-current'}`
      row.dataset.xref = ref.name
      const main = doc.createElement('span')
      main.className = 'bio-cad-dialog-row-main'
      main.textContent = `${ref.name}${ref.missing ? '（缺失）' : ref.visible ? '' : '（已卸载）'}`
      main.title = ref.path ?? ref.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      meta.textContent = ref.missing
        ? '文件缺失'
        : `${ref.entityCount ?? 0} 个图元`
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(doc, '重载', () => run('reload', ref)),
        actionButton(doc, ref.visible ? '卸载' : '启用', () => run('toggle', ref)),
        actionButton(doc, '绑定', () => run('bind', ref)),
        actionButton(doc, '移除', () => run('detach', ref)),
      )
      row.append(main, meta, rowActions)
      list.append(row)
    }
  }
  const run = async (action, ref) => {
    const result =
      action === 'reload'
        ? await viewport?.reloadXref?.(ref.name)
        : action === 'toggle'
          ? viewport?.setXrefVisible?.(ref.name, !ref.visible)
          : action === 'bind'
            ? viewport?.bindXref?.(ref.name)
            : viewport?.detachXref?.(ref.name)
    if (result?.ok !== true) {
      showError(result?.message ?? '操作失败')
      return
    }
    showError(null)
    if (typeof result.message === 'string') api?.notify?.(result.message)
    render()
  }

  actions.append(
    actionButton(
      doc,
      '附着…',
      () => {
        handle.close()
        void openXrefAttachDialog(api, viewport)
      },
      'cad-xref-attach',
    ),
    actionButton(
      doc,
      '全部重载',
      async () => {
        const refs = viewport?.xrefs?.() ?? []
        const failures = []
        for (const ref of refs) {
          const result = await viewport?.reloadXref?.(ref.name)
          if (result?.ok !== true) failures.push(`${ref.name}：${result?.message ?? '重载失败'}`)
        }
        if (failures.length > 0) showError(failures.join('；'))
        else {
          showError(null)
          api?.notify?.(`已重载 ${refs.length} 个外部参照`)
        }
        render()
      },
      'cad-xref-reload-all',
    ),
  )
  form.append(actions, list, shell.error)
  shell.button('关闭', false, () => handle.close())
  render()
  return undefined
}

/** 「布局管理器」：布局与视口的增删查改 + 空间切换。 */
export function openLayoutManagerDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.layout-manager',
    title: '布局管理器',
    description:
      '布局与视口只存在于当前会话：draft-rs 没有 DXF LAYOUT/VIEWPORT 表，保存只写模型空间（不伪造布局）。',
    hint: '布局页内可以拖拽视口、拖右下角改大小；比例支持 1:100 或 0.01。',
    role: 'cad-layout-manager',
    size: 'medium',
  })
  if (shell === null) return
  const { doc, form, showError, handle } = shell
  const layoutList = doc.createElement('div')
  layoutList.className = 'bio-cad-dialog-list'
  layoutList.dataset.role = 'cad-layout-list'
  const viewportBox = doc.createElement('div')
  viewportBox.className = 'bio-cad-dialog-section'
  viewportBox.dataset.role = 'cad-layout-viewports'
  const actions = doc.createElement('div')
  actions.className = 'bio-cad-dialog-inline'
  form.append(actions, layoutList, viewportBox, shell.error)

  const promptName = async (title, label, value) => {
    if (typeof api?.ui?.prompt !== 'function') {
      showError('当前宿主没有输入对话框（api.ui.prompt），无法重命名')
      return null
    }
    return api.ui.prompt({ title, label, value })
  }

  const render = () => {
    layoutList.textContent = ''
    viewportBox.textContent = ''
    const state = viewport?.layoutState?.()
    if (state === null || typeof state !== 'object') {
      showError('布局状态不可用')
      return
    }
    const modelRow = doc.createElement('div')
    modelRow.className = `bio-cad-dialog-row${state.space === 'model' ? ' is-current' : ''}`
    modelRow.dataset.layout = 'model'
    const modelName = doc.createElement('span')
    modelName.className = 'bio-cad-dialog-row-main'
    modelName.textContent = '模型空间'
    modelRow.append(
      modelName,
      actionButton(doc, '切换', () => {
        viewport?.setSpace?.('model')
        render()
      }),
    )
    layoutList.append(modelRow)

    for (const layout of state.layouts) {
      const row = doc.createElement('div')
      row.className = `bio-cad-dialog-row${state.space === layout.id ? ' is-current' : ''}`
      row.dataset.layout = layout.id
      const name = doc.createElement('span')
      name.className = 'bio-cad-dialog-row-main'
      name.textContent = layout.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      meta.textContent = `${layout.viewports.length} 个视口`
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(doc, '切换', () => {
          viewport?.setSpace?.(layout.id)
          render()
        }),
        actionButton(doc, '重命名', async () => {
          const value = await promptName('重命名布局', '布局名', layout.name)
          if (value === null) return
          const result = viewport?.renameLayout?.(layout.id, value)
          if (result?.ok !== true) showError(result?.message ?? '重命名失败')
          else showError(null)
          render()
        }),
        actionButton(doc, '删除', () => {
          const result = viewport?.deleteLayout?.(layout.id)
          if (result?.ok !== true) showError(result?.message ?? '删除失败')
          else showError(null)
          render()
        }),
      )
      row.append(name, meta, rowActions)
      layoutList.append(row)
    }

    const activeLayout = state.layout
    if (activeLayout !== null) {
      const heading = doc.createElement('p')
      heading.className = 'bio-cad-dialog-title'
      heading.textContent = `「${activeLayout.name}」的视口（${activeLayout.viewports.length}）`
      viewportBox.append(heading)
      for (const item of activeLayout.viewports) {
        const row = doc.createElement('div')
        row.className = `bio-cad-dialog-row${state.selectedViewport?.id === item.id ? ' is-current' : ''}`
        row.dataset.viewport = String(item.id)
        const name = doc.createElement('span')
        name.className = 'bio-cad-dialog-row-main'
        name.textContent = `视口 #${item.id}（${Math.round(item.width)}×${Math.round(item.height)}）`
        const meta = doc.createElement('span')
        meta.className = 'bio-cad-dialog-row-meta'
        meta.textContent = `比例 ${item.scaleLabel}`
        row.append(
          name,
          meta,
          actionButton(doc, '选中', () => {
            viewport?.selectViewport?.(item.id)
            render()
          }),
          actionButton(doc, '删除', () => {
            const result = viewport?.deleteViewport?.(item.id)
            if (result?.ok !== true) showError(result?.message ?? '删除视口失败')
            else showError(null)
            render()
          }),
        )
        viewportBox.append(row)
      }
      if (activeLayout.viewports.length === 0) {
        const empty = doc.createElement('p')
        empty.className = 'bio-cad-dialog-empty'
        empty.textContent = '该布局还没有视口。点「新建视口」创建一个（默认铺满纸面）。'
        viewportBox.append(empty)
      }
    }
  }

  actions.append(
    actionButton(
      doc,
      '新建布局',
      async () => {
        const value = await promptName('新建布局', '布局名', undefined)
        if (value === null) return
        const result = viewport?.createLayout?.(value)
        if (result?.ok !== true) showError(result?.message ?? '新建布局失败')
        else showError(null)
        render()
      },
      'cad-layout-new',
    ),
    actionButton(
      doc,
      '新建视口',
      () => {
        const result = viewport?.createViewport?.()
        if (result?.ok !== true) showError(result?.message ?? '新建视口失败')
        else showError(null)
        render()
      },
      'cad-viewport-new',
    ),
    actionButton(
      doc,
      `切到${viewport?.layoutState?.()?.space === 'model' ? '布局' : '模型'}空间`,
      () => {
        viewport?.toggleSpace?.()
        render()
      },
      'cad-space-toggle',
    ),
  )
  shell.button('关闭', false, () => handle.close())
  render()
  return undefined
}

/** 「编组管理器」：编组是当前会话的选择集（不写 DXF）。 */
export function openGroupManagerDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.group-manager',
    title: '编组管理器',
    description: '编组把若干图元当成一个选择集：选中组内任一图元即选中整组。',
    hint: '编组只存在于当前会话（draft-rs 没有 DXF GROUP 字典），保存不写编组；几何本身照常保存。',
    role: 'cad-group-manager',
  })
  if (shell === null) return
  const { doc, form, showError, handle } = shell
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-group-list'
  const actions = doc.createElement('div')
  actions.className = 'bio-cad-dialog-inline'
  form.append(actions, list, shell.error)
  const render = () => {
    list.textContent = ''
    const groups = viewport?.groups?.() ?? []
    if (groups.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-cad-dialog-empty'
      empty.textContent = '还没有编组。先选中图元，再点「从选中创建」。'
      list.append(empty)
      return
    }
    for (const group of groups) {
      const row = doc.createElement('div')
      row.className = 'bio-cad-dialog-row'
      row.dataset.group = group.name
      const name = doc.createElement('span')
      name.className = 'bio-cad-dialog-row-main'
      name.textContent = group.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      meta.textContent = `${group.count} 个图元`
      row.append(
        name,
        meta,
        actionButton(doc, '选择', () => {
          const result = viewport?.selectGroup?.(group.name)
          if (result?.ok !== true) showError(result?.message ?? '选择编组失败')
          else showError(null)
        }),
        actionButton(doc, '解除', () => {
          const result = viewport?.ungroup?.(group.name)
          if (result?.ok !== true) showError(result?.message ?? '解除编组失败')
          else showError(null)
          render()
        }),
      )
      list.append(row)
    }
  }
  actions.append(
    actionButton(
      doc,
      '从选中创建',
      async () => {
        const state = viewport?.selectionInfo?.()
        if (state === null || state.count === 0) {
          showError('请先选中至少一个图元')
          return
        }
        let name
        if (typeof api?.ui?.prompt === 'function') {
          name = await api.ui.prompt({
            title: '新建编组',
            label: '编组名',
            value: `编组${(viewport?.groups?.() ?? []).length + 1}`,
          })
          if (name === null) return
        }
        const result = viewport?.createGroup?.(name)
        if (result?.ok !== true) showError(result?.message ?? '创建编组失败')
        else showError(null)
        render()
      },
      'cad-group-create',
    ),
  )
  shell.button('关闭', false, () => handle.close())
  render()
  return undefined
}

/** 视口比例输入（功能区「视口比例」用；与属性面板同一解析）。 */
export async function promptViewportScale(api, viewport) {
  if (typeof api?.ui?.prompt !== 'function') {
    api?.notify?.('当前宿主没有输入对话框，无法设置视口比例', 'error')
    return
  }
  const state = viewport?.layoutState?.()
  const selected = state?.selectedViewport
  if (selected === null || selected === undefined) {
    api?.notify?.('请先在布局空间选中一个视口', 'error')
    return
  }
  const value = await api.ui.prompt({
    title: '视口比例',
    label: '比例',
    message: '输入 1:100 或 0.01（图纸单位 / 模型单位）',
    value: state.scaleLabel,
  })
  if (value === null) return
  const result = viewport?.updateViewport?.(selected.id, { scaleText: value })
  if (result?.ok !== true) api?.notify?.(result?.message ?? '设置视口比例失败', 'error')
}
