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
import { t } from './i18n.js'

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
    api?.notify?.(t("cad.dialogs.the-current-host-does-not-have-the-dialog-box-ca"), 'error')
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
      t("cad.dialogs.unable-to-open-p0-p1", { p0: String(options.title), p1: String(error instanceof Error ? error.message : String(error)) }),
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
      return { ok: false, message: payload.error ?? t("cad.dialogs.failed-to-read-file-list-http-p0", { p0: String(response.status) }) }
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
      message: t("cad.dialogs.failed-to-read-file-list-p0", { p0: String(failure instanceof Error ? failure.message : String(failure)) }),
    }
  }
}

/** 文件行：名字 + 元信息（格式/大小/只读）+ 点击填入名称输入。 */
function renderFileRows(doc, files, list, input, onPick = undefined) {
  list.textContent = ''
  if (files.length === 0) {
    const empty = doc.createElement('p')
    empty.className = 'bio-cad-dialog-empty'
    empty.textContent = t("cad.dialogs.there-are-no-dxf-dwg-files-in-the-drawing-direct")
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
    t("cad.dialogs.dwg-native-sidecar-is-not-configured-natively-dw") +
    t("cad.dialogs.the-desktop-version-is-included-with-the-package")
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
    title: t("cad.dialogs.open-drawing"),
    description: t("cad.dialogs.select-a-dxf-or-dwg-file-from-the-drawing-catalo"),
    hint: t("cad.dialogs.the-drawing-directory-is-managed-by-the-server-d"),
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
      { value: 'auto', label: t("cad.dialogs.automatic-only-the-top-layer-is-loaded-for-large") },
      { value: 'all', label: t("cad.dialogs.all-blocks-open-in-full-slower") },
      { value: 'top-level', label: t("cad.dialogs.top-level-only-blocks-are-loaded-on-demand") },
      { value: 'none', label: t("cad.dialogs.do-not-load-block-definitions") },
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
  groupsText.textContent = t("cad.dialogs.load-named-groups-imported-dwg-groups-can-be-sel")
  groupsLabel.append(groupsInput, groupsText)
  form.append(
    fieldRow(api, doc, t("cad.dialogs.file-name"), input),
    fieldRow(
      api,
      doc,
      t("cad.dialogs.layers-optional"),
      layersInput,
      t("cad.dialogs.comma-separated-dwg-can-first-load-only-the-requ"),
    ),
    fieldRow(
      api,
      doc,
      t("cad.dialogs.block-loading"),
      blocksMode,
      t("cad.dialogs.large-drawings-only-load-the-top-level-entities"),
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
    localButton.textContent = t("cad.dialogs.choose-from-this-machine")
    localButton.addEventListener('click', () => {
      void (async () => {
        let picked
        try {
          picked = await fileIO.pick({
            accept: ['.dxf', '.dwg'],
            title: t("cad.dialogs.open-drawing-from-this-machine"),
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
          showError(t("cad.dialogs.the-current-host-cannot-convert-the-selected-dra"))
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
        fileHint.textContent = t("cad.dialogs.native-file-p0", { p0: String(picked.path ?? picked.name ?? localDisplayName) })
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
      showError(t("cad.dialogs.please-select-or-enter-the-file-name-to-open"))
      return
    }
    const layers = parseLayerList(layersInput.value)
    /** 只传用户显式选择的策略；auto / 勾选编组保持服务端默认。 */
    const options = {}
    if (layers.length > 0) options.layers = layers
    if (blocksMode.value !== 'auto') options.blocksMode = blocksMode.value
    if (groupsInput.checked !== true) options.groups = false
    busy = true
    setBusy(primary, true, t("cad.dialogs.opening-about-20-30-seconds-for-large-drawings"), t("cad.commands.open"))
    try {
      // maxEntities/backgroundFullIndex 仍用服务端默认策略；需要全量索引时由
      // 脚本/后续入口传（协议已支持，见 /api/draft/open）。
      const openName = localSource === null ? name : localDisplayName || name
      const result = await viewport?.openFile?.(
        openName,
        localSource === null ? options : { ...options, source: localSource },
      )
      if (result?.ok !== true) {
        showError(result?.message ?? t("cad.dialogs.open-failed"))
        return
      }
      showError(null)
      handle.close()
      api?.notify?.(result.message ?? t("cad.dialogs.drawing-opened"))
    } finally {
      busy = false
      setBusy(primary, false, '', t("cad.commands.open"))
    }
  }
  button(t("cad.session.cancel"), false, () => handle.close())
  const primary = button(t("cad.commands.open"), true, submit)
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
      t("cad.dialogs.failed-to-select-save-target-p0", { p0: String(error instanceof Error ? error.message : String(error)) }),
      'error',
    )
    return
  }
  if (target === null || target === undefined) return
  const result = await viewport?.saveFileAsToTarget?.(target)
  if (result?.ok !== true) {
    api?.notify?.(result?.message ?? t("cad.dialogs.save-failed"), 'error')
    return
  }
  api?.notify?.(result.message ?? t("cad.dialogs.saved-as"))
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
    title: t("cad.commands.save-as"),
    description: t("cad.dialogs.write-the-current-drawing-as-dxf-the-file-name-i"),
    hint: t("cad.dialogs.write-only-dxf-dwg-is-read-only-and-does-not-wri"),
    role: 'cad-file-save-as',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const current = viewport?.commandState?.()?.fileName
  const suggested = `${String(current ?? 'drawing').replace(/\.dxf$/i, '')}-copy.dxf`
  const input = textInput(doc, suggested, 'drawing.dxf', 'cad-save-as-name')
  form.append(fieldRow(api, doc, t("cad.dialogs.file-name"), input))
  form.append(shell.error)

  const submit = async () => {
    const name = input.value.trim()
    if (name === '') {
      showError(t("cad.dialogs.file-name-cannot-be-empty"))
      return
    }
    if (draftFileFormat(name) === 'dwg') {
      // 服务端也会拒绝；这里先给即时反馈，省一次往返。
      showError(t("cad.dialogs.dwg-is-a-read-only-format-and-cannot-be-written"))
      return
    }
    const result = await viewport?.saveFileAs?.(name)
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.dialogs.save-failed"))
      return
    }
    showError(null)
    handle.close()
    api?.notify?.(result.message ?? t("cad.dialogs.saved-as"))
  }
  button(t("cad.session.cancel"), false, () => handle.close())
  button(t("cad.commands.save-as"), true, submit)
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
    title: t("cad.dialogs.attach-xref"),
    description: t("cad.dialogs.select-a-dxf-or-dwg-to-read-into-the-current-dra"),
    hint: t("cad.dialogs.the-reference-is-read-as-a-real-file-dwg-uses-th"),
    role: 'cad-xref-attach',
  })
  if (shell === null) return
  const { doc, form, showError, button, handle } = shell
  const input = textInput(doc, '', 'xref.dxf', 'cad-xref-attach-name')
  const layersInput = textInput(doc, '', 'Part,0', 'cad-xref-attach-layers')
  form.append(
    fieldRow(api, doc, t("cad.dialogs.reference-file"), input),
    fieldRow(
      api,
      doc,
      t("cad.dialogs.layers-optional"),
      layersInput,
      t("cad.dialogs.comma-separated-only-load-some-layers-in-the-ref"),
    ),
  )
  const fileHint = doc.createElement('p')
  fileHint.className = 'bio-cad-dialog-hint'
  fileHint.dataset.role = 'cad-xref-attach-file-hint'
  fileHint.textContent = t("cad.dialogs.dwg-reference-is-read-only-large-drawings-are-tr")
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
        ? t("cad.dialogs.dwg-reference-is-read-only-large-drawings-are-tr")
        : t("cad.dialogs.p0-dwg-reference-is-read-only-with-a-maximum-of", { p0: String(describeDraftFile(file)) })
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
      showError(t("cad.dialogs.please-select-or-enter-a-reference-file-name"))
      return
    }
    const layers = parseLayerList(layersInput.value)
    busy = true
    setBusy(primary, true, t("cad.dialogs.loading-about-20-30-seconds-for-large-drawings"), t("cad.dialogs.attach"))
    try {
      const result = await viewport?.attachXref?.(
        name,
        layers.length === 0 ? {} : { layers },
      )
      if (result?.ok !== true) {
        showError(result?.message ?? t("cad.dialogs.attachment-failed"))
        return
      }
      showError(null)
      handle.close()
      api?.notify?.(result.message ?? t("cad.dialogs.external-reference-attached"))
    } finally {
      busy = false
      setBusy(primary, false, '', t("cad.dialogs.attach"))
    }
  }
  button(t("cad.session.cancel"), false, () => handle.close())
  const primary = button(t("cad.dialogs.attach"), true, submit)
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
    title: t("cad.dialogs.xref-manager"),
    description: t("cad.dialogs.external-references-are-read-only-real-file-refe"),
    hint: t("cad.dialogs.supports-dxf-dwg-reference-dwg-is-read-only-and"),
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
      empty.textContent = t("cad.dialogs.there-are-no-external-references-yet-click-attac")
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
      main.textContent = `${ref.name}${ref.missing ? t("cad.dialogs.missing") : ref.visible ? '' : t("cad.dialogs.unloaded")}`
      main.title = ref.path ?? ref.name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      // 格式 / 只读 / 实体数 / 是否截断，与打开对话框同一口径。
      meta.textContent = describeXrefMeta(ref)
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(doc, t("cad.dialogs.reload"), () => run('reload', ref)),
        actionButton(doc, ref.visible ? t("cad.dialogs.unload") : t("cad.dialogs.enable"), () => run('toggle', ref)),
        actionButton(doc, t("cad.dialogs.bind"), () => run('bind', ref)),
        actionButton(doc, t("cad.dialogs.remove"), () => run('detach', ref)),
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
      showError(result?.message ?? t("cad.tooltable.operation-failed"))
      return
    }
    showError(null)
    if (typeof result.message === 'string') api?.notify?.(result.message)
    render()
  }

  actions.append(
    actionButton(
      doc,
      t("cad.dialogs.attach-2"),
      () => {
        handle.close()
        void openXrefAttachDialog(api, viewport)
      },
      'cad-xref-attach',
    ),
    actionButton(
      doc,
      t("cad.dialogs.reload-all"),
      async () => {
        const refs = viewport?.xrefs?.() ?? []
        const failures = []
        for (const ref of refs) {
          const result = await viewport?.reloadXref?.(ref.name)
          if (result?.ok !== true) failures.push(t('cad.list.colon-pair', { left: ref.name, right: String(result?.message ?? t("cad.dialogs.reload-failed")) }))
        }
        if (failures.length > 0) showError(failures.join(t('cad.list.semicolon')))
        else {
          showError(null)
          api?.notify?.(t("cad.dialogs.p0-xrefs-have-been-reloaded", { p0: String(refs.length) }))
        }
        render()
      },
      'cad-xref-reload-all',
    ),
  )
  form.append(actions, list, shell.error)
  shell.button(t("cad.dialogs.close"), false, () => handle.close())
  render()
  return undefined
}

/** 「布局管理器」：布局与视口的增删查改 + 空间切换。 */
export function openLayoutManagerDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.layout-manager',
    title: t("cad.commands.layout-manager"),
    description:
      t("cad.dialogs.the-layout-and-viewport-are-written-to-the-layou"),
    hint: t("cad.dialogs.in-the-layout-page-you-can-drag-the-viewport-and"),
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
      showError(t("cad.dialogs.the-current-host-does-not-have-an-input-dialog-b"))
      return null
    }
    return api.ui.prompt({ title, label, value })
  }

  const render = () => {
    layoutList.textContent = ''
    viewportBox.textContent = ''
    const state = viewport?.layoutState?.()
    if (state === null || typeof state !== 'object') {
      showError(t("cad.tooltable.layout-status-is-unavailable"))
      return
    }
    const modelRow = doc.createElement('div')
    modelRow.className = `bio-cad-dialog-row${state.space === 'model' ? ' is-current' : ''}`
    modelRow.dataset.layout = 'model'
    const modelName = doc.createElement('span')
    modelName.className = 'bio-cad-dialog-row-main'
    modelName.textContent = t("cad.commands.model-space")
    modelRow.append(
      modelName,
      actionButton(doc, t("cad.dialogs.switch"), () => {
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
      meta.textContent = t("cad.dialogs.p0-viewports", { p0: String(layout.viewports.length) })
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(doc, t("cad.dialogs.switch"), () => {
          viewport?.setSpace?.(layout.id)
          render()
        }),
        actionButton(doc, t("cad.dialogs.rename"), async () => {
          const value = await promptName(t("cad.commands.rename-layout"), t("cad.commands.layout-name"), layout.name)
          if (value === null) return
          const result = viewport?.renameLayout?.(layout.id, value)
          if (result?.ok !== true) showError(result?.message ?? t("cad.commands.rename-failed"))
          else showError(null)
          render()
        }),
        actionButton(doc, t("cad.commands.delete"), () => {
          const result = viewport?.deleteLayout?.(layout.id)
          if (result?.ok !== true) showError(result?.message ?? t("cad.dialogs.delete-failed"))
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
      heading.textContent = t("cad.dialogs.viewport-of-p0-p1", { p0: String(activeLayout.name), p1: String(activeLayout.viewports.length) })
      viewportBox.append(heading)
      for (const item of activeLayout.viewports) {
        const row = doc.createElement('div')
        row.className = `bio-cad-dialog-row${state.selectedViewport?.id === item.id ? ' is-current' : ''}`
        row.dataset.viewport = String(item.id)
        const name = doc.createElement('span')
        name.className = 'bio-cad-dialog-row-main'
        name.textContent = t("cad.dialogs.viewport-p0-p1-p2", { p0: String(item.id), p1: String(Math.round(item.width)), p2: String(Math.round(item.height)) })
        const meta = doc.createElement('span')
        meta.className = 'bio-cad-dialog-row-meta'
        meta.textContent = t("cad.dialogs.proportion-p0", { p0: String(item.scaleLabel) })
        row.append(
          name,
          meta,
          actionButton(doc, t("cad.dialogs.select"), () => {
            viewport?.selectViewport?.(item.id)
            render()
          }),
          actionButton(doc, t("cad.commands.delete"), () => {
            const result = viewport?.deleteViewport?.(item.id)
            if (result?.ok !== true) showError(result?.message ?? t("cad.commands.failed-to-delete-viewport"))
            else showError(null)
            render()
          }),
        )
        viewportBox.append(row)
      }
      if (activeLayout.viewports.length === 0) {
        const empty = doc.createElement('p')
        empty.className = 'bio-cad-dialog-empty'
        empty.textContent = t("cad.dialogs.the-layout-doesn-t-have-a-viewport-yet-click-new")
        viewportBox.append(empty)
      }
    }
  }

  actions.append(
    actionButton(
      doc,
      t("cad.commands.new-layout"),
      async () => {
        const value = await promptName(t("cad.commands.new-layout"), t("cad.commands.layout-name"), undefined)
        if (value === null) return
        const result = viewport?.createLayout?.(value)
        if (result?.ok !== true) showError(result?.message ?? t("cad.commands.new-layout-failed"))
        else showError(null)
        render()
      },
      'cad-layout-new',
    ),
    actionButton(
      doc,
      t("cad.commands.new-viewport"),
      () => {
        const result = viewport?.createViewport?.()
        if (result?.ok !== true) showError(result?.message ?? t("cad.commands.failed-to-create-new-viewport"))
        else showError(null)
        render()
      },
      'cad-viewport-new',
    ),
    actionButton(
      doc,
      t("cad.dialogs.cut-to-p0-space", { p0: String(viewport?.layoutState?.()?.space === 'model' ? t("cad.commands.layout") : t("cad.dialogs.model")) }),
      () => {
        viewport?.toggleSpace?.()
        render()
      },
      'cad-space-toggle',
    ),
  )
  shell.button(t("cad.dialogs.close"), false, () => handle.close())
  render()
  return undefined
}

/** 「编组管理器」：编组是当前会话的选择集（不写 DXF）。 */
export function openGroupManagerDialog(api, viewport) {
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.group-manager',
    title: t("cad.commands.group-manager"),
    description: t("cad.dialogs.grouping-treats-several-entities-as-a-selection"),
    hint: t("cad.dialogs.groups-are-written-to-the-dxf-s-acad-group-dicti"),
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
      const parts = [t("cad.dialogs.p0-groups-in-the-file-import-p1", { p0: String(importInfo.total), p1: String(importInfo.imported) })]
      if (importInfo.duplicateNames.length > 0) {
        parts.push(t("cad.dialogs.duplicate-names-keep-the-first-one-p0", { p0: String(importInfo.duplicateNames.join(t('cad.list.separator'))) }))
      }
      if (importInfo.dangling > 0) {
        parts.push(t("cad.dialogs.p0-member-handles-are-dangling-members-have-been", { p0: String(importInfo.dangling) }))
      }
      if (importInfo.empty > 0) parts.push(t("cad.dialogs.p0-empty-groups", { p0: String(importInfo.empty) }))
      if (importInfo.unnamed > 0) parts.push(t("cad.dialogs.p0-unnamed-groups", { p0: String(importInfo.unnamed) }))
      importHint.hidden = false
      importHint.textContent = parts.join(t('cad.list.semicolon'))
    }
    const groups = viewport?.groups?.() ?? []
    if (groups.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-cad-dialog-empty'
      empty.textContent = t("cad.dialogs.not-grouped-yet-select-the-entity-first-then-cli")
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
      meta.textContent = t("cad.dialogs.p0-entities", { p0: String(group.count) })
      row.append(
        name,
        meta,
        actionButton(doc, t("cad.commands.select"), () => {
          const result = viewport?.selectGroup?.(group.name)
          if (result?.ok !== true) showError(result?.message ?? t("cad.commands.failed-to-select-group"))
          else showError(null)
        }),
        actionButton(doc, t("cad.dialogs.ungroup"), () => {
          const result = viewport?.ungroup?.(group.name)
          if (result?.ok !== true) showError(result?.message ?? t("cad.commands.failed-to-ungroup"))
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
      t("cad.dialogs.create-from-selection"),
      async () => {
        const state = viewport?.selectionInfo?.()
        if (state === null || state.count === 0) {
          showError(t("cad.dialogs.please-select-at-least-one-entity-first"))
          return
        }
        let name
        if (typeof api?.ui?.prompt === 'function') {
          name = await api.ui.prompt({
            title: t("cad.dialogs.new-group"),
            label: t("cad.commands.group-name"),
            value: t("cad.commands.groupp0", { p0: String((viewport?.groups?.() ?? []).length + 1) }),
          })
          if (name === null) return
        }
        const result = viewport?.createGroup?.(name)
        if (result?.ok !== true) showError(result?.message ?? t("cad.commands.failed-to-create-group"))
        else showError(null)
        render()
      },
      'cad-group-create',
    ),
  )
  shell.button(t("cad.dialogs.close"), false, () => handle.close())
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
    title: t("cad.commands.block-manager"),
    description:
      t("cad.dialogs.block-definition-and-insertion-instances-insert"),
    hint:
      t("cad.dialogs.only-unreferenced-including-nested-references-bl") +
      t("cad.dialogs.all-modifications-can-be-undone-at-one-time-the"),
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
        showError(result?.message ?? t("cad.dialogs.failed-to-load-block"))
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
  const search = textInput(doc, '', t("cad.dialogs.search-block-name-description"), 'cad-block-search')
  const sort = selectInput(
    doc,
    [
      { value: 'name', label: t("cad.dialogs.by-name") },
      { value: 'entityCount', label: t("cad.dialogs.by-entity-count") },
      { value: 'insertCount', label: t("cad.dialogs.by-insert-count") },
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
  anonymousText.textContent = t("cad.dialogs.show-anonymous-blocks")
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
    const parts = [t("cad.dialogs.p0-entities", { p0: String(row.entityCount) }), t("cad.dialogs.p0-inserts", { p0: String(row.insertCount) })]
    if (row.nestedCount > 0) parts.push(t("cad.dialogs.nested-reference-at-p0", { p0: String(row.nestedCount) }))
    parts.push(row.referenced ? t("cad.tooltable.referenced") : t("cad.tooltable.not-referenced"))
    return parts.join(' · ')
  }

  /** 执行一个管理器动作，把可读结果写进错误条或刷新列表。 */
  function run(operation) {
    const result = operation()
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.tooltable.operation-failed"))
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
      showError(t("cad.dialogs.the-current-host-does-not-have-an-input-dialog-b-2"))
      return
    }
    const value = await api.ui.prompt({ title: t("cad.dialogs.rename-block"), label: t("cad.commands.block-name"), value: name })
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
        empty.textContent = t("cad.dialogs.there-are-no-unloaded-blocks-the-block-definitio")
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
      t("cad.dialogs.unloaded-chunk-p0", { p0: String(rows.length) }) +
      (filtered.length === rows.length
        ? t("cad.dialogs.showing-first-p0", { p0: String(visible.length) })
        : t("cad.dialogs.matches-p0-showing-first-p1", { p0: String(filtered.length), p1: String(visible.length) })) +
      t("cad.dialogs.inserted-displays-bounding-boxes-and-picks-are-r")
    // "全部"在几万个块时不现实：一次请求服务端最多 64 个，每个批次还要
    // 重新解析整份文件。这里明确说明，并只提供"前 64 个"。
    const batch = filtered.slice(0, MAX_LOAD_PER_REQUEST)
    header.append(
      actionButton(
        doc,
        filtered.length > MAX_LOAD_PER_REQUEST
          ? t("cad.dialogs.loading-the-first-p0-items", { p0: String(MAX_LOAD_PER_REQUEST) })
          : t("cad.dialogs.load-all-p0-items", { p0: String(filtered.length) }),
        () => void loadMissingBlocks(batch.map((row) => row.name)),
        'cad-block-load-all',
      ),
    )
    if (filtered.length > MAX_LOAD_PER_REQUEST) {
      const note = doc.createElement('p')
      note.className = 'bio-cad-dialog-hint'
      note.dataset.role = 'cad-block-load-limit'
      note.textContent =
        t("cad.dialogs.load-at-most-p0-block-definitions-at-a-time", { p0: String(MAX_LOAD_PER_REQUEST) }) +
        t("cad.dialogs.for-the-rest-please-use-search-to-narrow-the-sco")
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
        typeof row.entityCount === 'number' ? t("cad.dialogs.p0-entities", { p0: String(row.entityCount) }) : t("cad.dialogs.the-number-of-entities-is-unknown")
      const nested = row.nestedCount > 0 ? t("cad.dialogs.nested-reference-at-p0-2", { p0: String(row.nestedCount) }) : ''
      meta.textContent = t("cad.dialogs.p0-p1-inserts-into-p2", { p0: String(count), p1: String(row.insertCount), p2: String(nested) })
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(
          doc,
          t("cad.dialogs.load"),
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
          ? t("cad.dialogs.there-are-no-loaded-block-definitions-in-the-doc", { p0: String(missingRows.length) })
          : t("cad.dialogs.there-is-no-block-definition-yet-first-select-th")
        : t("cad.dialogs.total-p0-block-definitions-showing-p1", { p0: String(allRows.length), p1: String(rows.length) }) +
          (hiddenAnonymous > 0 ? t("cad.dialogs.p0-anonymous-blocks-hidden", { p0: String(hiddenAnonymous) }) : '')

    if (rows.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-cad-dialog-empty'
      empty.textContent =
        allRows.length === 0
          ? missingRows.length > 0
            ? t("cad.dialogs.there-is-no-loaded-block-definition-the-unloaded")
            : t("cad.dialogs.there-are-no-block-definitions-for-this-drawing")
          : includeAnonymous
            ? t("cad.dialogs.no-matching-block-try-another-keyword")
            : t("cad.dialogs.there-is-no-matching-normal-block-you-can-check")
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
      main.textContent = row.anonymous ? t("cad.dialogs.p0-anonymous", { p0: String(name) }) : name
      main.title = name
      const meta = doc.createElement('span')
      meta.className = 'bio-cad-dialog-row-meta'
      meta.textContent = rowMeta(row)
      const rowActions = doc.createElement('span')
      rowActions.className = 'bio-cad-dialog-row-actions'
      rowActions.append(
        actionButton(
          doc,
          t("cad.dialogs.insert"),
          () => run(() => viewport?.insertBlockAtViewCenter?.(name)),
          'cad-block-insert',
        ),
        actionButton(
          doc,
          t("cad.dialogs.edit"),
          () => {
            const result = viewport?.enterBlockEdit?.(name)
            if (result?.ok !== true) {
              showError(result?.message ?? t("cad.commands.failed-to-enter-block-edit"))
              return
            }
            showError(null)
            handle.close()
            api?.notify?.(result.message)
          },
          'cad-block-edit',
        ),
        actionButton(doc, t("cad.dialogs.rename"), () => void rename(name), 'cad-block-rename'),
        actionButton(
          doc,
          t("cad.dialogs.rebuild"),
          () => run(() => viewport?.redefineBlock?.(name)),
          'cad-block-redefine',
        ),
        actionButton(
          doc,
          t("cad.commands.delete"),
          () => run(() => viewport?.deleteBlock?.(name)),
          'cad-block-delete',
        ),
        actionButton(
          doc,
          t("cad.dialogs.locate"),
          () => {
            const result = viewport?.selectBlockInserts?.(name)
            if (result?.ok !== true) {
              showError(result?.message ?? t("cad.dialogs.positioning-insert-failed"))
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
      t("cad.dialogs.purge-anonymous-blocks"),
      () => run(() => viewport?.purgeAnonymousBlocks?.()),
      'cad-block-purge',
    ),
  )
  search.addEventListener('input', render)
  sort.addEventListener('change', render)
  anonymous.addEventListener('change', render)
  shell.button(t("cad.dialogs.close"), false, () => handle.close())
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
    api?.notify?.(t("cad.dialogs.please-select-a-viewport-in-the-layout-space-fir"), 'error')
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
      api?.notify?.(t("cad.dialogs.the-current-host-does-not-have-an-input-dialog-b-3"), 'error')
      return
    }
    const value = await api.ui.prompt({
      title: t("cad.commands.viewport-scale"),
      label: t("cad.properties.scale"),
      message: t("cad.dialogs.enter-1-100-or-0-01-drawing-units-model-units"),
      value: state.scaleLabel,
    })
    if (value === null) return
    const result = viewport?.updateViewport?.(selected.id, { scaleText: value })
    if (result?.ok !== true) api?.notify?.(result?.message ?? t("cad.dialogs.failed-to-set-viewport-scale"), 'error')
    return
  }

  const initial = parseViewportScaleText(state.scaleLabel) ?? 0.01
  const handle = api.openDialogShell({
    id: 'bio-plugin-cad.viewport-scale',
    title: t("cad.commands.viewport-scale"),
    description: t("cad.dialogs.drawing-unit-model-unit-fill-in-0-01-for-1-100-a"),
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
    unit: t("cad.dialogs.drawings-models"),
    ariaLabel: t("cad.commands.viewport-scale"),
  })
  const field = ui.Field({
    label: t("cad.properties.scale"),
    control: control.element,
    hint: t("cad.dialogs.click-or-in-steps-of-0-01-when-entering-1-100-fi"),
  })
  form.append(field.element)
  handle.body.append(form)

  const submit = () => {
    const value = control.value
    if (value === null || !(value > 0)) {
      handle.setError(t("cad.dialogs.ratio-must-be-greater-than-0"))
      control.setError(t("cad.dialogs.ratio-must-be-greater-than-0"))
      return
    }
    const result = viewport?.updateViewport?.(selected.id, { scaleText: String(value) })
    if (result?.ok !== true) {
      handle.setError(result?.message ?? t("cad.dialogs.failed-to-set-viewport-scale"))
      return
    }
    handle.close()
  }
  handle.setActions([
    { label: t("cad.session.cancel"), closeOnClick: true },
    { label: t("cad.dialogs.apply"), variant: 'primary', onClick: submit },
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
  meta.textContent = `${current ? t("cad.dialogs.current") : ''}${summary}${usage > 0 ? t("cad.dialogs.quote-p0", { p0: String(usage) }) : ''}`
  const actions = doc.createElement('span')
  actions.className = 'bio-cad-dialog-row-actions'
  if (!current) {
    actions.append(actionButton(doc, t("cad.dialogs.set-current"), onCurrent, 'cad-style-current'))
  }
  actions.append(
    actionButton(doc, t("cad.dialogs.edit"), onEdit, 'cad-style-edit'),
    actionButton(doc, t("cad.dialogs.rename"), onRename, 'cad-style-rename'),
    actionButton(doc, t("cad.commands.delete"), onDelete, 'cad-style-delete'),
  )
  main.title = summary
  row.append(main, meta, actions)
  return row
}

/** 「新建（复制当前）」按钮：创建后直接打开参数编辑。 */
function styleCreateButton(doc, onCreate) {
  return actionButton(doc, t("cad.dialogs.new-copy-current"), onCreate, 'cad-style-create')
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
    api?.notify?.(t("cad.dialogs.the-drawing-viewport-is-not-ready-yet-please-ope"), 'error')
    return false
  }
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.dim-style-manager',
    title: t("cad.dialogs.dimension-style-manager"),
    description: t("cad.dialogs.create-rename-delete-dimension-styles-edit-param"),
    hint: t("cad.dialogs.the-current-style-determines-the-font-height-arr"),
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
  button(t("cad.dialogs.close"), false, () => handle.close())

  /** 正在编辑的样式名（null = 显示列表 + 空白）。 */
  let editing = null

  const create = () => {
    const result = viewport.createDimStyle()
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.dialogs.failed-to-create-new-dimension-style"))
      return
    }
    showError(null)
    editing = result.name ?? null
    render()
  }

  const setCurrent = (name) => {
    const result = viewport.setCurrentDimStyle(name)
    showError(result?.ok === true ? null : result?.message ?? t("cad.dialogs.set-to-current-failure"))
    render()
  }

  const remove = async (name) => {
    const confirmFn = api?.ui?.confirm
    if (typeof confirmFn === 'function') {
      const confirmed = await confirmFn({
        title: t("cad.dialogs.delete-dimension-style"),
        message: t("cad.dialogs.are-you-sure-you-want-to-delete-the-dimension-st", { p0: String(name) }),
        confirmLabel: t("cad.commands.delete"),
      })
      if (confirmed !== true) return
    }
    const result = viewport.deleteDimStyle(name)
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.dialogs.failed-to-delete-dimension-style"))
      return
    }
    showError(null)
    if (editing !== null && editing.toLowerCase() === name.toLowerCase()) editing = null
    render()
  }

  const rename = async (name) => {
    if (typeof api?.ui?.prompt !== 'function') {
      showError(t("cad.dialogs.the-current-host-does-not-have-an-input-dialog-b-4"))
      return
    }
    const nextName = await api.ui.prompt({
      title: t("cad.dialogs.rename-dimension-style"),
      label: t("cad.dialogs.new-name"),
      value: name,
      placeholder: name,
    })
    if (nextName === null || nextName === undefined) return
    const result = viewport.renameDimStyle(name, nextName)
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.commands.rename-failed"))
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
    title.textContent = t("cad.dialogs.parameters-p0", { p0: String(style.name) })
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
    colorLabel.textContent = t("cad.dialogs.color")
    const byLayerText = doc.createElement('span')
    byLayerText.className = 'bio-cad-dialog-row-meta'
    byLayerText.textContent = t("cad.dialogs.bylayer")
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
    detail.append(compactFieldRow(doc, t("cad.commands.text-style"), refSelect))

    const save = doc.createElement('button')
    save.type = 'button'
    save.className = 'bio-cad-dialog-btn is-primary'
    save.textContent = t("cad.dialogs.save-parameters")
    save.dataset.role = 'cad-style-save'
    save.addEventListener('click', () => {
      const patch = {}
      for (const field of DIM_STYLE_FIELDS) patch[field.key] = inputs[field.key].value
      patch.color = colorByLayer.checked ? null : colorInput.value
      patch.textStyle = refSelect.value
      const result = viewport.updateDimStyle(style.name, patch)
      if (result?.ok !== true) {
        showError(result?.message ?? t("cad.dialogs.failed-to-save-dimension-style"))
        return
      }
      showError(null)
      editing = null
      render()
    })
    const cancel = doc.createElement('button')
    cancel.type = 'button'
    cancel.className = 'bio-cad-dialog-btn'
    cancel.textContent = t("cad.dialogs.collapse")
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
    api?.notify?.(t("cad.dialogs.the-drawing-viewport-is-not-ready-yet-please-ope-2"), 'error')
    return false
  }
  const shell = scaffold(api, {
    id: 'bio-plugin-cad.text-style-manager',
    title: t("cad.dialogs.text-style-manager"),
    description: t("cad.dialogs.create-rename-delete-text-styles-edit-font-and-g"),
    hint:
      t("cad.dialogs.the-font-is-saved-according-to-the-dxf-font-file") +
      t("cad.dialogs.the-style-table-of-dxf-does-not-store-colors-and"),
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
  button(t("cad.dialogs.close"), false, () => handle.close())

  let editing = null

  const create = () => {
    const result = viewport.createTextStyle()
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.dialogs.failed-to-create-new-text-style"))
      return
    }
    showError(null)
    editing = result.name ?? null
    render()
  }

  const setCurrent = (name) => {
    const result = viewport.setCurrentTextStyle(name)
    showError(result?.ok === true ? null : result?.message ?? t("cad.dialogs.set-to-current-failure"))
    render()
  }

  const rename = async (name) => {
    if (typeof api?.ui?.prompt !== 'function') {
      showError(t("cad.dialogs.the-current-host-does-not-have-an-input-dialog-b-4"))
      return
    }
    const nextName = await api.ui.prompt({
      title: t("cad.dialogs.rename-text-style"),
      label: t("cad.dialogs.new-name"),
      value: name,
      placeholder: name,
    })
    if (nextName === null || nextName === undefined) return
    const result = viewport.renameTextStyle(name, nextName)
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.commands.rename-failed"))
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
        title: t("cad.dialogs.delete-text-style"),
        message: t("cad.dialogs.are-you-sure-you-want-to-delete-text-style-p0-st", { p0: String(name) }),
        confirmLabel: t("cad.commands.delete"),
      })
      if (confirmed !== true) return
    }
    const result = viewport.deleteTextStyle(name)
    if (result?.ok !== true) {
      showError(result?.message ?? t("cad.dialogs.failed-to-delete-text-style"))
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
    title.textContent = t("cad.dialogs.parameters-p0", { p0: String(style.name) })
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
    detail.append(compactFieldRow(doc, t("cad.dialogs.font-family"), fontSelect))

    const bigFontInput = textInput(doc, style.bigFont ?? '', 'bigfont.shx', 'cad-style-big-font')
    detail.append(compactFieldRow(doc, t("cad.dialogs.big-font"), bigFontInput, t("cad.dialogs.commonly-used-in-chinese-drawings-leave-blank-to")))

    const heightField = { key: 'height', label: t("cad.dialogs.fixed-height-0-variable"), step: 1, min: 0 }
    const heightRow = styleNumberRow(api, doc, heightField, style.height, 'cad-style-height')
    detail.append(heightRow.row)
    const widthField = { key: 'widthFactor', label: t("cad.properties.width-factor"), step: 0.1, min: 0.01 }
    const widthRow = styleNumberRow(api, doc, widthField, style.widthFactor, 'cad-style-width-factor')
    detail.append(widthRow.row)
    const obliqueField = { key: 'oblique', label: t("cad.dialogs.tilt-degrees"), step: 1 }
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
    fontHint.textContent = t("cad.dialogs.when-the-browser-lacks-this-font-it-will-be-rend")
    detail.append(fontHint)

    const save = doc.createElement('button')
    save.type = 'button'
    save.className = 'bio-cad-dialog-btn is-primary'
    save.textContent = t("cad.dialogs.save-parameters")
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
        showError(result?.message ?? t("cad.dialogs.failed-to-save-text-style"))
        return
      }
      showError(null)
      editing = null
      render()
    })
    const cancel = doc.createElement('button')
    cancel.type = 'button'
    cancel.className = 'bio-cad-dialog-btn'
    cancel.textContent = t("cad.dialogs.collapse")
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
    api?.notify?.(t("cad.dialogs.the-drawing-viewport-is-not-ready-yet-please-ope-3"), 'error')
    return false
  }
  const owner = globalThis.document
  if (!owner?.body) return false
  closeStylePicker()
  const state = isDim ? viewport.dimStyles() : viewport.textStyles()
  const label = isDim ? t("cad.commands.current-dimension-style") : t("cad.commands.current-text-style")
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
    primary.textContent = `${style.name}${style.name === state.current ? t("cad.dialogs.current-2") : ''}`
    const meta = owner.createElement('span')
    meta.className = 'bio-cad-style-option-meta'
    meta.textContent = isDim ? dimStyleSummary(style) : textStyleSummary(style)
    option.append(primary, meta)
    option.addEventListener('click', () => {
      const result = isDim
        ? viewport.setCurrentDimStyle(style.name)
        : viewport.setCurrentTextStyle(style.name)
      api?.notify?.(
        result?.message ?? t('cad.list.colon-pair', { left: String(label), right: String(style.name) }),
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
  manager.textContent = isDim ? t("cad.dialogs.dimension-style-manager-2") : t("cad.dialogs.text-style-manager-2")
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
