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

import {
  describeDraftFile,
  describeXrefMeta,
  draftFileFormat,
  openDialogHint,
  parseLayerList,
} from './draft-file.js'
import { filterBlockRows } from './block-manager.js'
import {
  DIM_STYLE_FIELDS,
  defaultDimColor,
  FONT_CHOICES,
  degrees,
  dimStyleSummary,
  radians,
  sortStyles,
  textStyleSummary,
} from './styles.js'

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
.bio-cad-style-pop {
  position: fixed;
  z-index: 40;
  display: flex;
  flex-direction: column;
  min-width: 220px;
  max-width: 320px;
  max-height: 60vh;
  overflow: auto;
  padding: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  box-shadow: var(--bio-shadow);
  font: var(--bio-font-ui) / 1.5 system-ui, sans-serif;
}
.bio-cad-style-pop-title {
  margin: var(--bio-space-1);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-style-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 0;
  border-radius: var(--bio-radius-md);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.bio-cad-style-option:hover {
  background: var(--bio-hover);
}
.bio-cad-style-option.is-current {
  background: var(--bio-sel);
}
.bio-cad-style-option-meta {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-style-pop-divider {
  height: 1px;
  margin: var(--bio-space-1) 0;
  background: var(--bio-line);
}
`

/** 平台窗口尺寸档；旧调用点的 `medium` 等历史值一律落回 standard。 */
const CAD_DIALOG_SIZES = new Set(['compact', 'standard', 'wide', 'xwide'])

/**
 * 打开平台对话框；宿主没有对话框能力时给出可读错误而不是静默失败。
 *
 * P318：优先 `api.openDialogShell`（统一标题/说明/正文/页脚/错误条/焦点），
 * 旧宿主退回 `api.openDialog`。两个句柄的 `body/footer/setError` 同形，
 * scaffold 不需要区分。
 */
function openCadDialog(api, options) {
  const canShell = api !== null && typeof api.openDialogShell === 'function'
  const canDialog = api !== null && typeof api.openDialog === 'function'
  if (!canShell && !canDialog) {
    api?.notify?.('当前宿主没有对话框能力（openDialog），无法打开该窗口。', 'error')
    return null
  }
  const size = CAD_DIALOG_SIZES.has(options.size) ? options.size : 'standard'
  const shared = {
    id: options.id,
    title: options.title,
    ...(options.description === undefined ? {} : { description: options.description }),
    size,
    ...(options.width === undefined ? {} : { width: options.width }),
    initialFocus: 'first-field',
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
  }
  try {
    const handle = canShell
      ? api.openDialogShell({ ...shared, className: 'bio-cad-dialog' })
      : api.openDialog(shared)
    handle.root.classList.add('bio-cad-dialog')
    return handle
  } catch (error) {
    api?.notify?.(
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
    const text = message === null || message === undefined ? '' : String(message)
    // 平台壳有自己的错误条（标题栏下方、正文不滚），统一走它；旧宿主仍用
    // 表单里的内联错误行。`[data-role="cad-dialog-error"]` 节点保留并同步
    // 文本（隐藏），既是旧宿主的 DOM 契约，也让按 data-role 定位的验收脚本
    // 读到同一句错误，而不是"统一后错误读不到了"。
    error.textContent = text
    if (typeof handle.setError === 'function') {
      handle.setError(text === '' ? null : text)
      error.hidden = true
    } else {
      error.hidden = text === ''
    }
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

/**
 * 字段行：单行文本/数字输入。
 *
 * P318：有 `api.ui.Field` 时用统一字段排版（label/控件/hint 的间距与字号
 * 只在一处定义，`label[for]`/`aria-describedby` 也由原语关联）；旧宿主退回
 * 本文件的 label 结构。
 */
function fieldRow(api, doc, label, input, hintText = undefined) {
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.Field === 'function') {
    const field = ui.Field({
      label,
      control: input,
      ...(hintText === undefined ? {} : { hint: hintText }),
    })
    field.element.classList.add('bio-cad-dialog-field')
    return field.element
  }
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
    return {
      ok: true,
      files: Array.isArray(payload.files) ? payload.files : [],
      // 桌面端随包 sidecar / 开发态 DRAFT_SIDECAR_BIN 的探测结果。
      dwgSidecar: payload.dwgSidecar ?? null,
    }
  } catch (failure) {
    return {
      ok: false,
      message: `读取文件列表失败：${failure instanceof Error ? failure.message : String(failure)}`,
    }
  }
}

/** 文件行：名字 + 元信息（格式/大小/只读）+ 点击填入名称输入。 */
function renderFileRows(doc, files, list, input, onPick = undefined) {
  list.textContent = ''
  if (files.length === 0) {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = '图纸目录里还没有 DXF/DWG 文件。可先用「另存为」保存一张 DXF。'
    list.append(empty)
    return
  }
  for (const file of files) {
    const row = doc.createElement('div')
    row.className = 'bio-cad-dialog-row'
    row.dataset.file = file.name
    row.dataset.format = file.format ?? draftFileFormat(file.name) ?? ''
    const name = doc.createElement('span')
    name.className = 'bio-cad-dialog-row-main'
    name.textContent = file.name
    name.title = file.path
    const meta = doc.createElement('span')
    meta.className = 'bio-cad-dialog-row-meta'
    meta.textContent = describeDraftFile(file)
    row.append(name, meta)
    row.addEventListener('click', () => {
      input.value = file.name
      input.focus()
      onPick?.(file)
    })
    list.append(row)
  }
}

/** sidecar 缺失时的静态提示（只影响 DWG，DXF 照常）。 */
function appendSidecarHint(doc, form, listState) {
  if (listState.ok !== true || listState.dwgSidecar?.available !== false) return
  const hint = doc.createElement('p')
  hint.className = 'bio-cad-dialog-hint'
  hint.dataset.role = 'cad-dialog-dwg-sidecar'
  hint.textContent =
    '本机未配置 DWG 原生 sidecar：DWG 打开会给出可操作错误（DXF 不受影响）。' +
    '桌面端随包携带，开发环境设置 DRAFT_SIDECAR_BIN。'
  form.append(hint)
}

/** 让主按钮在请求期间可见地"忙"（大图纸打开约 20–30 秒，不能像卡死）。 */
function setBusy(button, busy, busyText, idleText) {
  if (button === null || button === undefined) return
  button.disabled = busy
  button.textContent = busy ? busyText : idleText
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
    description: '从图纸目录选择一个 DXF 或 DWG 文件；打开会替换当前图纸（未保存的改动会丢失）。',
    hint: '图纸目录由服务端给出（BIO_DATA_DIR/drafts）。DWG 为只读；DWG 默认最多加载 20 万实体。',
    role: 'cad-file-open',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const input = textInput(doc, '', 'plan.dxf', 'cad-file-open-name')
  const layersInput = textInput(doc, '', 'Part,0', 'cad-file-open-layers')
  // 2D-B：块加载策略（auto = 服务端按文件大小：大 DWG 只顶层，小图全量）。
  const blocksMode = selectInput(
    doc,
    [
      { value: 'auto', label: '自动（大图纸只加载顶层）' },
      { value: 'all', label: '全部块（整份打开，较慢）' },
      { value: 'top-level', label: '仅顶层（块按需加载）' },
      { value: 'none', label: '不加载块定义' },
    ],
    'auto',
    'cad-file-open-blocks-mode',
  )
  const groupsLabel = doc.createElement('label')
  groupsLabel.className = 'bio-cad-dialog-field'
  const groupsInput = doc.createElement('input')
  groupsInput.type = 'checkbox'
  groupsInput.checked = true
  groupsInput.dataset.role = 'cad-file-open-groups'
  const groupsText = doc.createElement('span')
  groupsText.className = 'bio-cad-dialog-label'
  groupsText.textContent = '加载命名编组（DWG 组导入后可在编组管理器选择/解除）'
  groupsLabel.append(groupsInput, groupsText)
  form.append(
    fieldRow(api, doc, '文件名', input),
    fieldRow(
      api,
      doc,
      '图层（可选）',
      layersInput,
      '逗号分隔；DWG 可先只加载需要的图层（如 Part,0），留空 = 全部',
    ),
    fieldRow(
      api,
      doc,
      '块加载',
      blocksMode,
      '大图纸默认只加载顶层图元与块名清单；块在「块管理器 → 未加载的块」按需加载',
    ),
    groupsLabel,
  )
  const fileHint = doc.createElement('p')
  fileHint.className = 'bio-cad-dialog-hint'
  fileHint.dataset.role = 'cad-file-open-file-hint'
  fileHint.textContent = openDialogHint(null)
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-file-open-list'
  form.append(fileHint, list, shell.error)
  const fileIO = api?.fileIO
  let localSource = null
  let localDisplayName = ''
  const localButton =
    fileIO !== null &&
    typeof fileIO === 'object' &&
    typeof fileIO.pick === 'function'
      ? doc.createElement('button')
      : null
  if (localButton !== null) {
    localButton.type = 'button'
    localButton.className = 'bio-cad-dialog-btn'
    localButton.dataset.role = 'cad-file-open-local'
    localButton.textContent = '从本机选择…'
    localButton.addEventListener('click', () => {
      void (async () => {
        let picked
        try {
          picked = await fileIO.pick({
            accept: ['.dxf', '.dwg'],
            title: '从本机打开图纸',
            allowPath: true,
          })
        } catch (error) {
          showError(error instanceof Error ? error.message : String(error))
          return
        }
        if (picked === null || picked === undefined) return
        const wire =
          typeof fileIO.toSourcePayload === 'function' ? fileIO.toSourcePayload(picked) : null
        if (wire === null || wire === undefined) {
          showError('当前宿主无法把选择的图纸转换成文件来源。')
          return
        }
        localSource = wire
        localDisplayName =
          typeof picked.name === 'string' && picked.name.trim() !== ''
            ? picked.name.trim()
            : typeof picked.path === 'string' && picked.path.trim() !== ''
              ? (picked.path.trim().split(/[\\/]+/u).pop() ?? 'drawing.dxf')
              : 'drawing.dxf'
        input.value = localDisplayName
        fileHint.textContent = `本机文件：${picked.path ?? picked.name ?? localDisplayName}`
      })()
    })
    form.append(localButton)
  }
  const listState = await fetchDraftFiles()
  const fileOf = (name) =>
    listState.ok === true ? (listState.files.find((file) => file.name === name) ?? null) : null
  const updateHint = () => {
    if (localSource !== null) return
    fileHint.textContent = openDialogHint(fileOf(input.value.trim()))
  }
  if (listState.ok) renderFileRows(doc, listState.files, list, input, updateHint)
  else {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = listState.message
    list.append(empty)
  }
  appendSidecarHint(doc, form, listState)
  input.addEventListener('input', () => {
    if (localSource !== null) {
      localSource = null
      localDisplayName = ''
    }
    updateHint()
  })

  let busy = false
  const submit = async () => {
    if (busy) return
    const name = input.value.trim()
    if (name === '' && localSource === null) {
      showError('请选择或输入要打开的文件名')
      return
    }
    const layers = parseLayerList(layersInput.value)
    /** 只传用户显式选择的策略；auto / 勾选编组保持服务端默认。 */
    const options = {}
    if (layers.length > 0) options.layers = layers
    if (blocksMode.value !== 'auto') options.blocksMode = blocksMode.value
    if (groupsInput.checked !== true) options.groups = false
    busy = true
    setBusy(primary, true, '打开中…（大图纸约 20–30 秒）', '打开')
    try {
      // maxEntities/backgroundFullIndex 仍用服务端默认策略；需要全量索引时由
      // 脚本/后续入口传（协议已支持，见 /api/draft/open）。
      const openName = localSource === null ? name : localDisplayName || name
      const result = await viewport?.openFile?.(
        openName,
        localSource === null ? options : { ...options, source: localSource },
      )
      if (result?.ok !== true) {
        showError(result?.message ?? '打开失败')
        return
      }
      showError(null)
      handle.close()
      api?.notify?.(result.message ?? '已打开图纸')
    } finally {
      busy = false
      setBusy(primary, false, '', '打开')
    }
  }
  button('取消', false, () => handle.close())
  const primary = button('打开', true, submit)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submit()
  })
  handle.setOnSubmit?.(submit)
  return undefined
}

/**
 * M2：新宿主（有 `api.fileIO.save`）的「另存为」。
 *
 * 先让宿主问「保存到本机路径 / 下载」（与 M1 导出共用同一个对话框），再按
 * 目标写盘或下载；旧宿主没有这个能力 → 走图纸目录文件名对话框（原行为）。
 */
async function saveAsThroughTarget(api, viewport, fileIO) {
  const current = viewport?.commandState?.()?.fileName
  const suggested = `${String(current ?? 'drawing').replace(/\.dxf$/i, '')}-copy.dxf`
  let target
  try {
    target = await fileIO.save({ name: suggested, mime: 'application/dxf', allowPath: true })
  } catch (error) {
    api?.notify?.(
      `选择保存目标失败：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
    return
  }
  if (target === null || target === undefined) return
  const result = await viewport?.saveFileAsToTarget?.(target)
  if (result?.ok !== true) {
    api?.notify?.(result?.message ?? '另存失败', 'error')
    return
  }
  api?.notify?.(result.message ?? '已另存为')
}

/** 「另存为」对话框。 */
export function openSaveAsDialog(api, viewport) {
  const fileIO = api?.fileIO
  if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.save === 'function') {
    // 目标选择是异步的；命令入口不等它（与 M1 导出对话框同一交互）。
    void saveAsThroughTarget(api, viewport, fileIO)
    return
  }
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.file-save-as',
    title: '另存为',
    description: '把当前图纸写成 DXF；文件名相对图纸目录，保存后返回真实绝对路径。',
    hint: '只写 DXF（DWG 只读，不写回）；扩展名缺省补 .dxf；同名文件会被覆盖（原内容不可恢复）。',
    role: 'cad-file-save-as',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const current = viewport?.commandState?.()?.fileName
  const suggested = `${String(current ?? 'drawing').replace(/\.dxf$/i, '')}-copy.dxf`
  const input = textInput(doc, suggested, 'drawing.dxf', 'cad-save-as-name')
  form.append(fieldRow(api, doc, '文件名', input))
  form.append(shell.error)

  const submit = async () => {
    const name = input.value.trim()
    if (name === '') {
      showError('文件名不能为空')
      return
    }
    if (draftFileFormat(name) === 'dwg') {
      // 服务端也会拒绝；这里先给即时反馈，省一次往返。
      showError('DWG 是只读格式，不能写回；请另存为 .dxf')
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
    description: '选择一个 DXF 或 DWG 作为外部参照读入当前图纸（只读显示，可重载/卸载/绑定）。',
    hint: '参照按真实文件读取；DWG 走原生 sidecar，默认最多 20 万实体，截断状态在参照管理器可见。',
    role: 'cad-xref-attach',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const input = textInput(doc, '', 'xref.dxf', 'cad-xref-attach-name')
  const layersInput = textInput(doc, '', 'Part,0', 'cad-xref-attach-layers')
  form.append(
    fieldRow(api, doc, '参照文件', input),
    fieldRow(
      api,
      doc,
      '图层（可选）',
      layersInput,
      '逗号分隔；只加载参照里的部分图层，留空 = 全部',
    ),
  )
  const fileHint = doc.createElement('p')
  fileHint.className = 'bio-cad-dialog-hint'
  fileHint.dataset.role = 'cad-xref-attach-file-hint'
  fileHint.textContent = 'DWG 参照为只读；大图纸默认截断显示，不会把整份文件读进内存。'
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-xref-attach-list'
  form.append(fileHint, list, shell.error)
  const listState = await fetchDraftFiles()
  const fileOf = (name) =>
    listState.ok === true ? (listState.files.find((file) => file.name === name) ?? null) : null
  const updateHint = () => {
    const file = fileOf(input.value.trim())
    fileHint.textContent =
      file === null
        ? 'DWG 参照为只读；大图纸默认截断显示，不会把整份文件读进内存。'
        : `${describeDraftFile(file)}；DWG 参照只读，默认最多 20 万实体。`
  }
  if (listState.ok) renderFileRows(doc, listState.files, list, input, updateHint)
  else {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = listState.message
    list.append(empty)
  }
  appendSidecarHint(doc, form, listState)
  input.addEventListener('input', updateHint)

  let busy = false
  const submit = async () => {
    if (busy) return
    const name = input.value.trim()
    if (name === '') {
      showError('请选择或输入参照文件名')
      return
    }
    const layers = parseLayerList(layersInput.value)
    busy = true
    setBusy(primary, true, '读取中…（大图纸约 20–30 秒）', '附着')
    try {
      const result = await viewport?.attachXref?.(
        name,
        layers.length === 0 ? {} : { layers },
      )
      if (result?.ok !== true) {
        showError(result?.message ?? '附着失败')
        return
      }
      showError(null)
      handle.close()
      api?.notify?.(result.message ?? '已附着外部参照')
    } finally {
      busy = false
      setBusy(primary, false, '', '附着')
    }
  }
  button('取消', false, () => handle.close())
  const primary = button('附着', true, submit)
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
    hint: '支持 DXF/DWG 参照；DWG 为只读，截断状态显示在每行元信息里。参照表（路径/插入点/比例/旋转）随本图保存，几何不合并，需要时用「绑定」。',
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
      empty.textContent = '还没有外部参照。点下面的「附着…」选择一张 DXF/DWG。'
      list.append(empty)
      return
    }
    for (const ref of refs) {
      const row = doc.createElement('div')
      row.className = `bio-cad-dialog-row${ref.visible ? '' : ' is-current'}`
      row.dataset.xref = ref.name
      row.dataset.format = ref.format ?? draftFileFormat(ref.name) ?? ''
      const main = doc.createElement('span')
      main.className = 'bio-cad-dialog-row-main'
      main.textContent = `${ref.name}${ref.missing ? '（缺失）' : ref.visible ? '' : '（已卸载）'}`
      main.title = ref.path ?? ref.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      // 格式 / 只读 / 实体数 / 是否截断，与打开对话框同一口径。
      meta.textContent = describeXrefMeta(ref)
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
      '布局与视口写入 DXF 的 LAYOUT / VIEWPORT（纸张尺寸取自文件）；模型几何只画在视口里，不复制到图纸空间。',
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
    hint: '编组写入 DXF 的 ACAD_GROUP 字典（成员是图元下标）；几何本身照常保存。',
    role: 'cad-group-manager',
  })
  if (shell === null) return
  const { doc, form, showError, handle } = shell
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-group-list'
  const actions = doc.createElement('div')
  actions.className = 'bio-cad-dialog-inline'
  /*
   * 2D-B：DWG 组是按句柄导入的，可能碰到重名 / 悬空句柄 / 空组。这些不能
   * 静默——管理器顶部用一句话说清楚，组本身仍保留（可继续选择/解除）。
   */
  const importHint = doc.createElement('p')
  importHint.className = 'bio-cad-dialog-hint'
  importHint.dataset.role = 'cad-group-import'
  form.append(actions, importHint, list, shell.error)
  const render = () => {
    list.textContent = ''
    const importInfo = viewport?.groupImportInfo?.() ?? null
    if (importInfo === null) {
      importHint.hidden = true
    } else {
      const parts = [`文件里 ${importInfo.total} 个编组，导入 ${importInfo.imported} 个`]
      if (importInfo.duplicateNames.length > 0) {
        parts.push(`重名（保留第一个）：${importInfo.duplicateNames.join('、')}`)
      }
      if (importInfo.dangling > 0) {
        parts.push(`${importInfo.dangling} 个成员句柄悬空（已跳过成员）`)
      }
      if (importInfo.empty > 0) parts.push(`${importInfo.empty} 个空组`)
      if (importInfo.unnamed > 0) parts.push(`${importInfo.unnamed} 个未命名组`)
      importHint.hidden = false
      importHint.textContent = parts.join('；')
    }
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

/** 选中下拉（排序/筛选共用；`bio-cad-dialog-input` 的样式对 select 同样有效）。 */
function selectInput(doc, options, value, role) {
  const select = doc.createElement('select')
  select.className = 'bio-cad-dialog-input'
  if (role !== undefined) select.dataset.role = role
  for (const option of options) {
    const element = doc.createElement('option')
    element.value = option.value
    element.textContent = option.label
    if (option.value === value) element.selected = true
    select.append(element)
  }
  return select
}

/**
 * 「块管理器」：列出块定义、引用次数与匿名标记，并提供插入/编辑/重命名/
 * 删除/重建/定位/清理匿名块。
 *
 * 所有操作都走视口 API（`blockRows` / `renameBlock` / …），对话框只负责显示，
 * 与命令栏/AI 工具共用同一条执行路径；撤销与保存往返由视口保证。
 */
export function openBlockManagerDialog(api, viewport, focus = null) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.block-manager',
    title: '块管理器',
    description:
      '块定义与插入实例：插入、编辑、重命名、删除、从当前选择重建定义、清理匿名块。',
    hint:
      '删除只允许未被引用（含嵌套引用）的块；「清理匿名块」只删未引用的匿名块。' +
      '所有修改可一次撤销；编辑块会隔离显示该定义，保存后全部插入联动更新。',
    role: 'cad-block-manager',
    size: 'wide',
  })
  if (shell === null) return
  const { doc, form, showError, handle } = shell

  /*
   * 2D-B：未加载的块（top-level / none 打开后块定义不在文档里）。
   *
   * 这里只做展示与触发，真正的加载/合并/撤销在 viewport.loadBlocks()。
   * 每行给"图元数 · 插入次数"；图元数来自服务端块名清单，旧服务端显示
   * "图元数未知"而不是瞎猜。
   */
  const missingSection = doc.createElement('div')
  missingSection.dataset.role = 'cad-block-missing'
  missingSection.className = 'bio-cad-dialog-list'
  const missingTitle = doc.createElement('p')
  missingTitle.className = 'bio-cad-dialog-hint'
  missingTitle.dataset.role = 'cad-block-missing-summary'
  const missingList = doc.createElement('div')
  missingList.className = 'bio-cad-dialog-list'
  missingList.dataset.role = 'cad-block-missing-list'
  missingSection.append(missingTitle, missingList)

  let loadingBlocks = false
  async function loadMissingBlocks(names) {
    if (loadingBlocks) return
    loadingBlocks = true
    try {
      const result = await viewport?.loadBlocks?.(names)
      if (result?.ok !== true) {
        showError(result?.message ?? '加载块失败')
      } else {
        showError(null)
        api?.notify?.(result.message)
      }
    } finally {
      loadingBlocks = false
      render()
    }
  }

  const toolbar = doc.createElement('div')
  toolbar.className = 'bio-cad-dialog-inline'
  const search = textInput(doc, '', '搜索块名/说明', 'cad-block-search')
  const sort = selectInput(
    doc,
    [
      { value: 'name', label: '按名称' },
      { value: 'entityCount', label: '按图元数' },
      { value: 'insertCount', label: '按插入次数' },
    ],
    'name',
    'cad-block-sort',
  )
  const anonymousLabel = doc.createElement('label')
  anonymousLabel.className = 'bio-cad-dialog-field'
  const anonymous = doc.createElement('input')
  anonymous.type = 'checkbox'
  anonymous.dataset.role = 'cad-block-show-anonymous'
  const anonymousText = doc.createElement('span')
  anonymousText.className = 'bio-cad-dialog-label'
  anonymousText.textContent = '显示匿名块'
  anonymousLabel.append(anonymous, anonymousText)
  toolbar.append(search, sort, anonymousLabel)

  const summary = doc.createElement('p')
  summary.className = 'bio-cad-dialog-hint'
  summary.dataset.role = 'cad-block-summary'

  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-block-list'

  const actions = doc.createElement('div')
  actions.className = 'bio-cad-dialog-inline'

  form.append(toolbar, summary, missingSection, actions, list, shell.error)

  /** 行内元信息：图元数 · 顶层插入 · 嵌套引用 · 是否被引用。 */
  function rowMeta(row) {
    const parts = [`${row.entityCount} 个图元`, `${row.insertCount} 次插入`]
    if (row.nestedCount > 0) parts.push(`${row.nestedCount} 处嵌套引用`)
    parts.push(row.referenced ? '已引用' : '未引用')
    return parts.join(' · ')
  }

  /** 执行一个管理器动作，把可读结果写进错误条或刷新列表。 */
  function run(operation) {
    const result = operation()
    if (result?.ok !== true) {
      showError(result?.message ?? '操作失败')
      render()
      return
    }
    showError(null)
    if (typeof api?.notify === 'function') api.notify(result.message)
    render()
  }

  /** 重命名：平台输入框；没有输入能力时给出可读原因。 */
  async function rename(name) {
    if (typeof api?.ui?.prompt !== 'function') {
      showError('当前宿主没有输入对话框（api.ui.prompt），无法重命名块')
      return
    }
    const value = await api.ui.prompt({ title: '重命名块', label: '块名', value: name })
    if (value === null) return
    run(() => viewport?.renameBlock?.(name, value))
  }

  /** 大图可能有上万个未加载块：列表只渲染前 200 个，搜索可缩小范围。 */
  const MAX_MISSING_ROWS = 200
  /** 与 `/api/draft/blocks` 的 DRAFT_BLOCKS_MAX_NAMES 一致（服务端会拒绝更多）。 */
  const MAX_LOAD_PER_REQUEST = 64

  /** 未加载的块区域：没有缺失时整块隐藏（不占地方、不制造噪音）。 */
  const renderMissing = () => {
    missingSection.textContent = ''
    const rows = viewport?.missingBlocks?.() ?? []
    if (rows.length === 0) {
      missingSection.hidden = true
      // 命令 `cmd:loadBlocks` 直接打开管理器时，用户需要知道"已经全加载了"。
      if (focus === 'missing') {
        const empty = doc.createElement('p')
        empty.className = 'bio-cad-dialog-empty'
        empty.dataset.role = 'cad-block-missing-empty'
        empty.textContent = '没有未加载的块：当前图纸的块定义都在文档里。'
        missingSection.hidden = false
        missingSection.append(empty)
      }
      return
    }
    missingSection.hidden = false
    const query = search.value.trim().toLowerCase()
    const filtered =
      query === ''
        ? rows
        : rows.filter((row) => row.name.toLowerCase().includes(query))
    const visible = filtered.slice(0, MAX_MISSING_ROWS)
    const header = doc.createElement('div')
    header.className = 'bio-cad-dialog-inline'
    missingTitle.textContent =
      `未加载的块（${rows.length}）：` +
      (filtered.length === rows.length
        ? `显示前 ${visible.length} 个`
        : `匹配 ${filtered.length} 个，显示前 ${visible.length} 个`) +
      '；加载后插入的显示、包围盒与拾取立即恢复。'
    // "全部"在几万个块时不现实：一次请求服务端最多 64 个，每个批次还要
    // 重新解析整份文件。这里明确说明，并只提供"前 64 个"。
    const batch = filtered.slice(0, MAX_LOAD_PER_REQUEST)
    header.append(
      actionButton(
        doc,
        filtered.length > MAX_LOAD_PER_REQUEST
          ? `加载前 ${MAX_LOAD_PER_REQUEST} 个`
          : `全部加载（${filtered.length} 个）`,
        () => void loadMissingBlocks(batch.map((row) => row.name)),
        'cad-block-load-all',
      ),
    )
    if (filtered.length > MAX_LOAD_PER_REQUEST) {
      const note = doc.createElement('p')
      note.className = 'bio-cad-dialog-hint'
      note.dataset.role = 'cad-block-load-limit'
      note.textContent =
        `一次最多加载 ${MAX_LOAD_PER_REQUEST} 个块定义；` +
        '其余请用搜索缩小范围分批加载，或重新打开时选「全部块」。'
      missingSection.append(missingTitle, header, note)
    } else {
      missingSection.append(missingTitle, header)
    }
    missingSection.append(missingList)
    for (const row of visible) {
      const item = doc.createElement('div')
      item.className = 'bio-cad-dialog-row'
      item.dataset.missingBlock = row.name
      const main = doc.createElement('span')
      main.className = 'bio-cad-dialog-row-main'
      main.textContent = row.name
      main.title = row.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      const count =
        typeof row.entityCount === 'number' ? `${row.entityCount} 个图元` : '图元数未知'
      const nested = row.nestedCount > 0 ? ` · ${row.nestedCount} 处嵌套引用` : ''
      meta.textContent = `${count} · ${row.insertCount} 次插入${nested}`
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(
          doc,
          '加载',
          () => void loadMissingBlocks([row.name]),
          'cad-block-load-one',
        ),
      )
      item.append(main, meta, rowActions)
      missingList.append(item)
    }
  }

  const render = () => {
    list.textContent = ''
    renderMissing()
    const allRows = viewport?.blockRows?.() ?? []
    const missingRows = viewport?.missingBlocks?.() ?? []
    const includeAnonymous = anonymous.checked === true
    const sortKey = sort.value
    const rows = filterBlockRows(allRows, {
      query: search.value,
      includeAnonymous,
      sortKey,
      // 名称升序；数量/引用默认降序（先看"用得最多"的）。
      sortDir: sortKey === 'name' ? 'asc' : 'desc',
    })
    const hiddenAnonymous = allRows.filter(
      (row) => row.anonymous && !includeAnonymous,
    ).length
    summary.textContent =
      allRows.length === 0
        ? missingRows.length > 0
          ? `文档里还没有已加载的块定义；${missingRows.length} 个块未加载（见上方，可单个/批量加载）。`
          : '还没有块定义。先在画布上选中图元，用「创建块」定义第一个块。'
        : `共 ${allRows.length} 个块定义，显示 ${rows.length} 个` +
          (hiddenAnonymous > 0 ? `（${hiddenAnonymous} 个匿名块已隐藏）` : '')

    if (rows.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-cad-dialog-empty'
      empty.textContent =
        allRows.length === 0
          ? missingRows.length > 0
            ? '没有已加载的块定义；上方「未加载的块」可按需加载，或选中图元用「创建块」新建。'
            : '这张图纸还没有块定义。选中图元后点「创建块」即可。'
          : includeAnonymous
            ? '没有匹配的块：换个关键词试试。'
            : '没有匹配的普通块；可勾选「显示匿名块」查看匿名块。'
      list.append(empty)
      return
    }

    for (const row of rows) {
      const name = row.name
      const item = doc.createElement('div')
      item.className = 'bio-cad-dialog-row'
      item.dataset.block = name
      item.dataset.anonymous = row.anonymous ? 'true' : 'false'
      const main = doc.createElement('span')
      main.className = 'bio-cad-dialog-row-main'
      main.textContent = row.anonymous ? `${name}（匿名）` : name
      main.title = name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      meta.textContent = rowMeta(row)
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(
          doc,
          '插入',
          () => run(() => viewport?.insertBlockAtViewCenter?.(name)),
          'cad-block-insert',
        ),
        actionButton(
          doc,
          '编辑',
          () => {
            const result = viewport?.enterBlockEdit?.(name)
            if (result?.ok !== true) {
              showError(result?.message ?? '进入块编辑失败')
              return
            }
            showError(null)
            handle.close()
            api?.notify?.(result.message)
          },
          'cad-block-edit',
        ),
        actionButton(doc, '重命名', () => void rename(name), 'cad-block-rename'),
        actionButton(
          doc,
          '重建',
          () => run(() => viewport?.redefineBlock?.(name)),
          'cad-block-redefine',
        ),
        actionButton(
          doc,
          '删除',
          () => run(() => viewport?.deleteBlock?.(name)),
          'cad-block-delete',
        ),
        actionButton(
          doc,
          '定位',
          () => {
            const result = viewport?.selectBlockInserts?.(name)
            if (result?.ok !== true) {
              showError(result?.message ?? '定位插入失败')
              return
            }
            handle.close()
            api?.notify?.(result.message)
          },
          'cad-block-locate',
        ),
      )
      item.append(main, meta, rowActions)
      list.append(item)
    }
  }

  actions.append(
    actionButton(
      doc,
      '清理匿名块',
      () => run(() => viewport?.purgeAnonymousBlocks?.()),
      'cad-block-purge',
    ),
  )
  search.addEventListener('input', render)
  sort.addEventListener('change', render)
  anonymous.addEventListener('change', render)
  shell.button('关闭', false, () => handle.close())
  render()
  return undefined
}

/** 把 `1:100` 或 `0.01` 形式的比例解析成十进制倍数；非法返回 null。 */
export function parseViewportScaleText(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const colon = trimmed.indexOf(':')
  const value = colon >= 0 ? Number(trimmed.slice(colon + 1)) : Number(trimmed)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 视口比例输入（功能区「视口比例」用；与属性面板同一解析）。
 *
 * P318：从单行 `api.ui.prompt` 改成统一壳对话框 + `NumberInput`：
 * 步进按钮让 1:50 / 1:100 / 1:200 之间来回调不用重开窗口，非法值就地标红
 * （不再是一次性 prompt 的"输了才知道错"）。旧宿主仍退回 prompt。
 */
export async function promptViewportScale(api, viewport) {
  const state = viewport?.layoutState?.()
  const selected = state?.selectedViewport
  if (selected === null || selected === undefined) {
    api?.notify?.('请先在布局空间选中一个视口', 'error')
    return
  }
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (
    typeof api?.openDialogShell !== 'function' ||
    ui === null ||
    typeof ui !== 'object' ||
    typeof ui.NumberInput !== 'function'
  ) {
    if (typeof api?.ui?.prompt !== 'function') {
      api?.notify?.('当前宿主没有输入对话框，无法设置视口比例', 'error')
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
    return
  }

  const initial = parseViewportScaleText(state.scaleLabel) ?? 0.01
  const handle = api.openDialogShell({
    id: 'bio-plugin-cad.viewport-scale',
    title: '视口比例',
    description: '图纸单位 / 模型单位；1:100 填 0.01，1:50 填 0.02。',
    size: 'compact',
    className: 'bio-cad-dialog',
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const form = doc.createElement('div')
  form.className = 'bio-cad-dialog-form'
  const control = ui.NumberInput({
    value: initial,
    min: 0.001,
    step: 0.01,
    precision: 4,
    unit: '图纸/模型',
    ariaLabel: '视口比例',
  })
  const field = ui.Field({
    label: '比例',
    control: control.element,
    hint: '点「−」「＋」按 0.01 步进；输入 1:100 时填 0.01。',
  })
  form.append(field.element)
  handle.body.append(form)

  const submit = () => {
    const value = control.value
    if (value === null || !(value > 0)) {
      handle.setError('比例必须大于 0')
      control.setError('比例必须大于 0')
      return
    }
    const result = viewport?.updateViewport?.(selected.id, { scaleText: String(value) })
    if (result?.ok !== true) {
      handle.setError(result?.message ?? '设置视口比例失败')
      return
    }
    handle.close()
  }
  handle.setActions([
    { label: '取消', closeOnClick: true },
    { label: '应用', variant: 'primary', onClick: submit },
  ])
  handle.setOnSubmit(submit)
  handle.focusInitial()
}

/* ───────────────────── 标注 / 文字样式管理器 ───────────────────── */

/**
 * 管理器里的一行样式：名字 + 摘要 + 引用数 + 行内动作（当前/编辑/重命名/删除）。
 *
 * 列表每次都从视口快照重建（不保存本地副本）：样式被命令栏/属性面板改动后，
 * 对话框里再点一次就能看到最新状态，不会出现"窗口里一套、画布上一套"。
 */
function styleRow(api, doc, options) {
  const { name, summary, current, usage, onCurrent, onEdit, onRename, onDelete } = options
  const row = doc.createElement('div')
  row.className = `bio-cad-dialog-row${current ? ' is-current' : ''}`
  row.dataset.style = name
  const main = doc.createElement('span')
  main.className = 'bio-cad-dialog-row-main'
  main.textContent = name
  const meta = doc.createElement('span')
  meta.className = 'bio-cad-dialog-row-meta'
  meta.textContent = `${current ? '当前 · ' : ''}${summary}${usage > 0 ? ` · 引用 ${usage}` : ''}`
  const actions = doc.createElement('span')
  actions.className = 'bio-cad-dialog-row-actions'
  if (!current) {
    actions.append(actionButton(doc, '设为当前', onCurrent, 'cad-style-current'))
  }
  actions.append(
    actionButton(doc, '编辑', onEdit, 'cad-style-edit'),
    actionButton(doc, '重命名', onRename, 'cad-style-rename'),
    actionButton(doc, '删除', onDelete, 'cad-style-delete'),
  )
  main.title = summary
  row.append(main, meta, actions)
  return row
}

/** 「新建（复制当前）」按钮：创建后直接打开参数编辑。 */
function styleCreateButton(doc, onCreate) {
  return actionButton(doc, '新建（复制当前）', onCreate, 'cad-style-create')
}

/**
 * 管理器里的紧凑字段行：label 与控件**同一行**（左标签右控件）。
 *
 * 不用平台 `api.ui.Field`：那里是"标签在上、居中"的表单排版，参数一多
 * （7 个数值 + 颜色 + 引用）就把管理器撑成一列长条，和 CAD 样式对话框的
 * 紧凑列表习惯相反。
 */
function compactFieldRow(doc, label, input, hintText = undefined) {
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

/** 一条数值参数行（管理器编辑表单）。 */
function styleNumberRow(api, doc, field, value, role) {
  const input = doc.createElement('input')
  input.className = 'bio-cad-dialog-input'
  input.type = 'number'
  input.step = String(field.step)
  if (field.min !== undefined) input.min = String(field.min)
  if (field.max !== undefined) input.max = String(field.max)
  input.value = String(value)
  input.dataset.role = role ?? `cad-style-field-${field.key}`
  return { row: compactFieldRow(doc, field.label, input), input }
}

/**
 * 标注样式管理器：CRUD + 参数 + 文字样式引用 + 设为当前。
 *
 * 删除/重命名遵循 CAD 语义：Standard 不可删/不可改名；被图元引用时**可读拒绝**
 * （提示"先改这些标注"），绝不静默把实体改成别的样式。
 */
export function openDimStyleManager(api, viewport) {
  if (viewport === null || typeof viewport?.dimStyles !== 'function') {
    api?.notify?.('图纸视口尚未就绪：请先打开一张图纸再管理标注样式', 'error')
    return false
  }
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.dim-style-manager',
    title: '标注样式管理器',
    description: '新建/重命名/删除标注样式，编辑参数并设为当前；参数随 DXF 的 DIMSTYLE 表保存。',
    hint: '当前样式决定新标注的字高/箭头/精度等；改参数后已画的标注会按样式实时重绘。',
    role: 'cad-dim-style-manager',
    size: 'wide',
  })
  if (shell === null) return false
  const { doc, form, showError, button, handle } = shell
  const toolbar = doc.createElement('div')
  toolbar.className = 'bio-cad-dialog-inline'
  toolbar.append(styleCreateButton(doc, () => create()))
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-dim-style-list'
  const detail = doc.createElement('div')
  detail.className = 'bio-cad-dialog-section'
  form.append(toolbar, list, detail)
  button('关闭', false, () => handle.close())

  /** 正在编辑的样式名（null = 显示列表 + 空白）。 */
  let editing = null

  const create = () => {
    const result = viewport.createDimStyle()
    if (result?.ok !== true) {
      showError(result?.message ?? '新建标注样式失败')
      return
    }
    showError(null)
    editing = result.name ?? null
    render()
  }

  const setCurrent = (name) => {
    const result = viewport.setCurrentDimStyle(name)
    showError(result?.ok === true ? null : result?.message ?? '设为当前失败')
    render()
  }

  const remove = async (name) => {
    const confirmFn = api?.ui?.confirm
    if (typeof confirmFn === 'function') {
      const confirmed = await confirmFn({
        title: '删除标注样式',
        message: `确定删除标注样式「${name}」？被引用的样式会被拒绝删除。`,
        confirmLabel: '删除',
      })
      if (confirmed !== true) return
    }
    const result = viewport.deleteDimStyle(name)
    if (result?.ok !== true) {
      showError(result?.message ?? '删除标注样式失败')
      return
    }
    showError(null)
    if (editing !== null && editing.toLowerCase() === name.toLowerCase()) editing = null
    render()
  }

  const rename = async (name) => {
    if (typeof api?.ui?.prompt !== 'function') {
      showError('当前宿主没有输入对话框；请用「新建（复制当前）」再删除旧样式')
      return
    }
    const nextName = await api.ui.prompt({
      title: '重命名标注样式',
      label: '新名称',
      value: name,
      placeholder: name,
    })
    if (nextName === null || nextName === undefined) return
    const result = viewport.renameDimStyle(name, nextName)
    if (result?.ok !== true) {
      showError(result?.message ?? '重命名失败')
      return
    }
    showError(null)
    if (editing !== null && editing.toLowerCase() === name.toLowerCase()) {
      editing = result.name ?? nextName
    }
    render()
  }

  /** 参数表单：数值 + 颜色 + 文字样式引用。 */
  const renderEditor = (state, name) => {
    const style = state.styles.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    if (style === undefined) {
      editing = null
      return
    }
    detail.textContent = ''
    const title = doc.createElement('p')
    title.className = 'bio-cad-dialog-title'
    title.textContent = `参数：${style.name}`
    detail.append(title)
    const inputs = {}
    for (const field of DIM_STYLE_FIELDS) {
      const { row, input } = styleNumberRow(api, doc, field, style[field.key])
      inputs[field.key] = input
      detail.append(row)
    }
    // 颜色：留空 = 随图层（DIMCLRD=0）；DXF 只存索引色，写回取最接近的索引色。
    const colorInput = doc.createElement('input')
    colorInput.className = 'bio-cad-dialog-input'
    colorInput.type = 'color'
    colorInput.value = typeof style.color === 'string' ? style.color : defaultDimColor()
    colorInput.dataset.role = 'cad-style-color'
    const colorByLayer = doc.createElement('input')
    colorByLayer.type = 'checkbox'
    colorByLayer.checked = typeof style.color !== 'string'
    colorByLayer.dataset.role = 'cad-style-color-by-layer'
    colorInput.disabled = colorByLayer.checked
    colorByLayer.addEventListener('change', () => {
      colorInput.disabled = colorByLayer.checked
    })
    const colorField = doc.createElement('label')
    colorField.className = 'bio-cad-dialog-field'
    const colorLabel = doc.createElement('span')
    colorLabel.className = 'bio-cad-dialog-label'
    colorLabel.textContent = '颜色'
    const byLayerText = doc.createElement('span')
    byLayerText.className = 'bio-cad-dialog-row-meta'
    byLayerText.textContent = '随层'
    colorField.append(colorLabel, colorInput, colorByLayer, byLayerText)
    detail.append(colorField)
    // 文字样式引用（DIMTXSTY）
    const refSelect = doc.createElement('select')
    refSelect.className = 'bio-cad-dialog-input'
    refSelect.dataset.role = 'cad-style-text-style'
    for (const textStyle of sortStyles(state.textStyles ?? [])) {
      const option = doc.createElement('option')
      option.value = textStyle.name
      option.textContent = textStyle.name
      if (textStyle.name === style.textStyle) option.selected = true
      refSelect.append(option)
    }
    detail.append(compactFieldRow(doc, '文字样式', refSelect))

    const save = doc.createElement('button')
    save.type = 'button'
    save.className = 'bio-cad-dialog-btn is-primary'
    save.textContent = '保存参数'
    save.dataset.role = 'cad-style-save'
    save.addEventListener('click', () => {
      const patch = {}
      for (const field of DIM_STYLE_FIELDS) patch[field.key] = inputs[field.key].value
      patch.color = colorByLayer.checked ? null : colorInput.value
      patch.textStyle = refSelect.value
      const result = viewport.updateDimStyle(style.name, patch)
      if (result?.ok !== true) {
        showError(result?.message ?? '保存标注样式失败')
        return
      }
      showError(null)
      editing = null
      render()
    })
    const cancel = doc.createElement('button')
    cancel.type = 'button'
    cancel.className = 'bio-cad-dialog-btn'
    cancel.textContent = '收起'
    cancel.addEventListener('click', () => {
      editing = null
      render()
    })
    const actions = doc.createElement('div')
    actions.className = 'bio-cad-dialog-inline'
    actions.append(save, cancel)
    detail.append(actions)
    detail.dataset.role = 'cad-style-editor'
  }

  const render = () => {
    const state = viewport.dimStyles()
    const usage = viewport.styleUsage?.('dim') ?? {}
    list.textContent = ''
    for (const style of sortStyles(state.styles)) {
      list.append(
        styleRow(api, doc, {
          name: style.name,
          summary: dimStyleSummary(style),
          current: style.name === state.current,
          usage: usage[style.name] ?? 0,
          onCurrent: () => setCurrent(style.name),
          onEdit: () => {
            editing = style.name
            render()
          },
          onRename: () => {
            void rename(style.name)
          },
          onDelete: () => {
            void remove(style.name)
          },
        }),
      )
    }
    detail.textContent = ''
    if (editing !== null) renderEditor(state, editing)
  }

  render()
  return true
}

/**
 * 文字样式管理器：字体/大字体/高度/宽高比/倾斜 + CRUD + 设为当前。
 *
 * 字体族按 DXF STYLE 的主字体文件名存储（如 `simsun.ttf`）；浏览器缺字体时按
 * 系统 fallback 渲染——窗口里有一句明确提示，不假装字体已加载。
 */
export function openTextStyleManager(api, viewport) {
  if (viewport === null || typeof viewport?.textStyles !== 'function') {
    api?.notify?.('图纸视口尚未就绪：请先打开一张图纸再管理文字样式', 'error')
    return false
  }
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.text-style-manager',
    title: '文字样式管理器',
    description: '新建/重命名/删除文字样式，编辑字体与字形参数并设为当前；随 DXF 的 STYLE 表保存。',
    hint:
      '字体按 DXF 字体文件名保存（如 simsun.ttf）；浏览器没有该字体时按系统字体回退渲染。' +
      'DXF 的 STYLE 表不存颜色，文字颜色仍随图层。',
    role: 'cad-text-style-manager',
    size: 'wide',
  })
  if (shell === null) return false
  const { doc, form, showError, button, handle } = shell
  const toolbar = doc.createElement('div')
  toolbar.className = 'bio-cad-dialog-inline'
  toolbar.append(styleCreateButton(doc, () => create()))
  const list = doc.createElement('div')
  list.className = 'bio-cad-dialog-list'
  list.dataset.role = 'cad-text-style-list'
  const detail = doc.createElement('div')
  detail.className = 'bio-cad-dialog-section'
  form.append(toolbar, list, detail)
  button('关闭', false, () => handle.close())

  let editing = null

  const create = () => {
    const result = viewport.createTextStyle()
    if (result?.ok !== true) {
      showError(result?.message ?? '新建文字样式失败')
      return
    }
    showError(null)
    editing = result.name ?? null
    render()
  }

  const setCurrent = (name) => {
    const result = viewport.setCurrentTextStyle(name)
    showError(result?.ok === true ? null : result?.message ?? '设为当前失败')
    render()
  }

  const rename = async (name) => {
    if (typeof api?.ui?.prompt !== 'function') {
      showError('当前宿主没有输入对话框；请用「新建（复制当前）」再删除旧样式')
      return
    }
    const nextName = await api.ui.prompt({
      title: '重命名文字样式',
      label: '新名称',
      value: name,
      placeholder: name,
    })
    if (nextName === null || nextName === undefined) return
    const result = viewport.renameTextStyle(name, nextName)
    if (result?.ok !== true) {
      showError(result?.message ?? '重命名失败')
      return
    }
    showError(null)
    if (editing !== null && editing.toLowerCase() === name.toLowerCase()) {
      editing = result.name ?? nextName
    }
    render()
  }

  const remove = async (name) => {
    const confirmFn = api?.ui?.confirm
    if (typeof confirmFn === 'function') {
      const confirmed = await confirmFn({
        title: '删除文字样式',
        message: `确定删除文字样式「${name}」？被文字或标注样式引用的样式会被拒绝删除。`,
        confirmLabel: '删除',
      })
      if (confirmed !== true) return
    }
    const result = viewport.deleteTextStyle(name)
    if (result?.ok !== true) {
      showError(result?.message ?? '删除文字样式失败')
      return
    }
    showError(null)
    if (editing !== null && editing.toLowerCase() === name.toLowerCase()) editing = null
    render()
  }

  const renderEditor = (state, name) => {
    const style = state.styles.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    if (style === undefined) {
      editing = null
      return
    }
    detail.textContent = ''
    const title = doc.createElement('p')
    title.className = 'bio-cad-dialog-title'
    title.textContent = `参数：${style.name}`
    detail.append(title)

    // 字体族：常见字体给下拉；当前值不在清单里时补一项（不硬塞成别的字体）。
    const fontSelect = doc.createElement('select')
    fontSelect.className = 'bio-cad-dialog-input'
    fontSelect.dataset.role = 'cad-style-font'
    const known = FONT_CHOICES.some((choice) => choice.value === style.fontFamily)
    const choices = known
      ? FONT_CHOICES
      : [{ value: style.fontFamily, label: style.fontFamily }, ...FONT_CHOICES]
    for (const choice of choices) {
      const option = doc.createElement('option')
      option.value = choice.value
      option.textContent = choice.label
      if (choice.value === style.fontFamily) option.selected = true
      fontSelect.append(option)
    }
    detail.append(compactFieldRow(doc, '字体族', fontSelect))

    const bigFontInput = textInput(doc, style.bigFont ?? '', 'bigfont.shx', 'cad-style-big-font')
    detail.append(compactFieldRow(doc, '大字体', bigFontInput, '中文图纸常用；留空表示不设'))

    const heightField = { key: 'height', label: '固定高度（0 = 可变）', step: 1, min: 0 }
    const heightRow = styleNumberRow(api, doc, heightField, style.height, 'cad-style-height')
    detail.append(heightRow.row)
    const widthField = { key: 'widthFactor', label: '宽高比', step: 0.1, min: 0.01 }
    const widthRow = styleNumberRow(api, doc, widthField, style.widthFactor, 'cad-style-width-factor')
    detail.append(widthRow.row)
    const obliqueField = { key: 'oblique', label: '倾斜（度）', step: 1 }
    const obliqueRow = styleNumberRow(
      api,
      doc,
      obliqueField,
      degrees(style.oblique),
      'cad-style-oblique',
    )
    detail.append(obliqueRow.row)

    const fontHint = doc.createElement('p')
    fontHint.className = 'bio-cad-dialog-hint'
    fontHint.textContent = '浏览器缺少该字体时按系统 fallback 渲染（文字内容与版面数据不受影响）。'
    detail.append(fontHint)

    const save = doc.createElement('button')
    save.type = 'button'
    save.className = 'bio-cad-dialog-btn is-primary'
    save.textContent = '保存参数'
    save.dataset.role = 'cad-style-save'
    save.addEventListener('click', () => {
      const result = viewport.updateTextStyle(style.name, {
        fontFamily: fontSelect.value,
        bigFont: bigFontInput.value,
        height: heightRow.input.value,
        widthFactor: widthRow.input.value,
        oblique: radians(Number(obliqueRow.input.value)),
      })
      if (result?.ok !== true) {
        showError(result?.message ?? '保存文字样式失败')
        return
      }
      showError(null)
      editing = null
      render()
    })
    const cancel = doc.createElement('button')
    cancel.type = 'button'
    cancel.className = 'bio-cad-dialog-btn'
    cancel.textContent = '收起'
    cancel.addEventListener('click', () => {
      editing = null
      render()
    })
    const actions = doc.createElement('div')
    actions.className = 'bio-cad-dialog-inline'
    actions.append(save, cancel)
    detail.append(actions)
    detail.dataset.role = 'cad-style-editor'
  }

  const render = () => {
    const state = viewport.textStyles()
    const usage = viewport.styleUsage?.('text') ?? {}
    list.textContent = ''
    for (const style of sortStyles(state.styles)) {
      list.append(
        styleRow(api, doc, {
          name: style.name,
          summary: textStyleSummary(style),
          current: style.name === state.current,
          usage: usage[style.name] ?? 0,
          onCurrent: () => setCurrent(style.name),
          onEdit: () => {
            editing = style.name
            render()
          },
          onRename: () => {
            void rename(style.name)
          },
          onDelete: () => {
            void remove(style.name)
          },
        }),
      )
    }
    detail.textContent = ''
    if (editing !== null) renderEditor(state, editing)
  }

  render()
  return true
}

/* ───────────────────── 当前样式下拉（非阻塞） ───────────────────── */

/** 打开的当前样式弹层（同一时刻只留一个）。 */
let activeStylePicker = null

function closeStylePicker() {
  if (activeStylePicker === null) return
  activeStylePicker.cleanup()
  activeStylePicker = null
}

/**
 * 打开"当前样式"下拉：点一个样式立刻设为当前并关闭。
 *
 * 刻意**不用对话框**：切当前样式是高频动作，阻塞窗口会把画布挡住。
 * 弹层点外部/Esc 关闭，与状态栏的捕捉弹层同一套交互。
 *
 * @param {'dim'|'text'} kind
 * @returns {boolean} 是否真的打开了（宿主没有 DOM 时 false，命令据此给提示）
 */
function openStylePicker(api, viewport, kind) {
  const isDim = kind === 'dim'
  if (viewport === null || typeof viewport?.dimStyles !== 'function') {
    api?.notify?.('图纸视口尚未就绪：请先打开一张图纸再切换当前样式', 'error')
    return false
  }
  const owner = globalThis.document
  if (!owner?.body) return false
  closeStylePicker()
  const state = isDim ? viewport.dimStyles() : viewport.textStyles()
  const label = isDim ? '当前标注样式' : '当前文字样式'
  const pop = owner.createElement('div')
  pop.className = 'bio-cad-style-pop'
  pop.dataset.role = isDim ? 'cad-dim-style-popover' : 'cad-text-style-popover'
  const title = owner.createElement('p')
  title.className = 'bio-cad-style-pop-title'
  title.textContent = label
  pop.append(title)

  for (const style of sortStyles(state.styles)) {
    const option = owner.createElement('button')
    option.type = 'button'
    option.className = `bio-cad-style-option${style.name === state.current ? ' is-current' : ''}`
    option.dataset.style = style.name
    const primary = owner.createElement('span')
    primary.textContent = `${style.name}${style.name === state.current ? '（当前）' : ''}`
    const meta = owner.createElement('span')
    meta.className = 'bio-cad-style-option-meta'
    meta.textContent = isDim ? dimStyleSummary(style) : textStyleSummary(style)
    option.append(primary, meta)
    option.addEventListener('click', () => {
      const result = isDim
        ? viewport.setCurrentDimStyle(style.name)
        : viewport.setCurrentTextStyle(style.name)
      api?.notify?.(
        result?.message ?? `${label}：${style.name}`,
        result?.ok === true ? 'info' : 'error',
      )
      closeStylePicker()
    })
    pop.append(option)
  }

  const divider = owner.createElement('div')
  divider.className = 'bio-cad-style-pop-divider'
  const manager = owner.createElement('button')
  manager.type = 'button'
  manager.className = 'bio-cad-style-option'
  manager.dataset.role = 'cad-style-open-manager'
  manager.textContent = isDim ? '标注样式管理器…' : '文字样式管理器…'
  manager.addEventListener('click', () => {
    closeStylePicker()
    if (isDim) openDimStyleManager(api, viewport)
    else openTextStyleManager(api, viewport)
  })
  pop.append(divider, manager)

  // 位置：贴着画布左上（没有画布时退回屏幕中部上方）。
  const rect = owner.querySelector?.('canvas')?.getBoundingClientRect?.()
  const left = Math.max(8, Math.round(rect?.left ?? (globalThis.innerWidth ?? 0) / 2 - 130) + 12)
  const top = Math.max(8, Math.round(rect?.top ?? 80) + 12)
  pop.style.setProperty('left', `${left}px`)
  pop.style.setProperty('top', `${top}px`)
  owner.body.append(pop)

  const onPointerDown = (event) => {
    if (pop.contains?.(event.target) === true) return
    closeStylePicker()
  }
  const onKey = (event) => {
    if (event.key === 'Escape') closeStylePicker()
  }
  owner.addEventListener?.('pointerdown', onPointerDown, true)
  owner.addEventListener?.('keydown', onKey, true)
  activeStylePicker = {
    cleanup() {
      owner.removeEventListener?.('pointerdown', onPointerDown, true)
      owner.removeEventListener?.('keydown', onKey, true)
      pop.remove()
    },
  }
  return true
}

/** 「当前标注样式」下拉（命令 cmd:dimStyleCurrent）。 */
export function openDimStyleCurrent(api, viewport) {
  return openStylePicker(api, viewport, 'dim')
}

/** 「当前文字样式」下拉（命令 cmd:textStyleCurrent）。 */
export function openTextStyleCurrent(api, viewport) {
  return openStylePicker(api, viewport, 'text')
}
