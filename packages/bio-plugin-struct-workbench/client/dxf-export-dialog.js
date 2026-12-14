/**
 * 「导出 DXF」对话框（P6.4，ADR-0037）——与 P6.1 的导入对称。
 *
 * ```
 * 范围   [全部模型 ▾]（可切「当前选中构件」）
 * 单位   [m ▾]        图层 [按构件类型 ▾]
 * 包含   [x] 连接   [ ] 支座   [ ] 结点
 * 提示   DXF 是二维图纸；面按闭合多段线、体块按线框……
 *                                        [取消] [导出 DXF]
 * ```
 *
 * ## 为什么只有"导出"一步，没有"预览"
 *
 * 导入需要预览是因为它会**写文档**（用户要按数字确认）。导出只读：服务端
 * 直接返回字节，浏览器下载，不会改模型。失败（空模型 / 无可表达几何 / 缺
 * 内核）时对话框**不关**、把服务端原文显示出来，用户可以改选项重试。
 *
 * ## 选择范围
 *
 * 参数里只有 `memberIds`（构件 id）：`scope:'selection'` 时从工作台 store 的
 * `selectionSet.members`（含单选 `selection`）取当前选中的构件。一个都没选
 * 时下拉里的"当前选中"禁用并说明——不传空数组让服务端去猜。
 *
 * ## 下载
 *
 * 服务端返回 base64（HTTP JSON 不能直接塞二进制）；这里解码成 `Uint8Array`
 * 交给宿主相同的下载函数（`<a download>`），MIME `application/dxf`。与 CSV
 * 导出共用同一个下载回落语义，不新增第二条落盘路径。
 *
 * 纯函数（`buildDxfExportPayload` / `selectedMemberIdsOf` /
 * `decodeBase64Bytes` / `exportSummaryOf`）单独导出，`node --test` 直接断言；
 * DOM 只在 `openDxfExportDialog` 里。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const DXF_EXPORT_DIALOG_ID = 'struct-workbench.dxf-export'

/** 坐标单位（与转换层 `DxfExportUnit` 一致）。 */
export const DXF_EXPORT_UNITS = Object.freeze(['m', 'mm'])

/** 图层模式（与转换层 `DxfExportLayerMode` 一致）。 */
export const DXF_EXPORT_LAYER_MODES = Object.freeze(['kind', 'section', 'group'])

/** 导出范围。 */
export const DXF_EXPORT_SCOPES = Object.freeze(['all', 'selection'])

/** 默认表单：米、按构件类型、包含连接；支座 / 结点默认不写（符号不是几何）。 */
export function defaultDxfExportForm() {
  return {
    scope: 'all',
    units: 'm',
    layerMode: 'kind',
    includeLinks: true,
    includeSupports: false,
    includeNodes: false,
  }
}

/**
 * 从工作台 store 读"当前选中的构件 id"（升序去重）。
 *
 * `selectionSet.members` 是多选集合；`selection` 是主选中（最后加入的那个）。
 * 两个都读、再并集：只读其中一个会让"框选 3 根"或"单选 1 根"其中一种场景
 * 拿到 0 根。畸形值直接忽略（界面不能因为一个坏 id 打不开对话框）。
 *
 * @param {object|undefined|null} store
 * @returns {number[]}
 */
export function selectedMemberIdsOf(store) {
  const state = store !== null && typeof store === 'object' ? store.state : undefined
  const ids = new Set()
  const set = state !== null && typeof state === 'object' ? state.selectionSet : undefined
  const members = set !== null && typeof set === 'object' ? set.members : undefined
  if (Array.isArray(members)) {
    for (const id of members) {
      if (Number.isInteger(id) && id > 0) ids.add(id)
    }
  }
  const selection = state !== null && typeof state === 'object' ? state.selection : undefined
  const primary =
    selection !== null && typeof selection === 'object' && selection.kind === 'member'
      ? selection.id
      : undefined
  if (Number.isInteger(primary) && primary > 0) ids.add(primary)
  return [...ids].sort((left, right) => left - right)
}

/**
 * 界面表单 → `POST /api/struct/export-dxf` 的请求体。
 *
 * 校验在客户端只是**提前反馈**：服务端才是权威（错误码与提示同一套口径）。
 * - `scope:'selection'` 必须至少选中一根构件（不传空数组让服务端猜）；
 * - `memberIds` 只给正整数、去重、升序（服务端也会校验，这里先给出可读错误）。
 *
 * @param {{
 *   scope?: string,
 *   selectedMemberIds?: readonly unknown[],
 *   units?: string,
 *   layerMode?: string,
 *   includeLinks?: boolean,
 *   includeSupports?: boolean,
 *   includeNodes?: boolean,
 * }} input
 * @returns {{ ok: true, payload: object } | { ok: false, field: string, message: string }}
 */
export function buildDxfExportPayload(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const scope = typeof source.scope === 'string' ? source.scope : 'all'
  if (!DXF_EXPORT_SCOPES.includes(scope)) {
    return {
      ok: false,
      field: 'scope',
      message: t('workbench.dxfExport.scope-invalid', { scope: String(scope) }),
    }
  }
  const units = typeof source.units === 'string' ? source.units : 'm'
  if (!DXF_EXPORT_UNITS.includes(units)) {
    return {
      ok: false,
      field: 'units',
      message: t('workbench.dxfExport.units-invalid', { units: String(units) }),
    }
  }
  const layerMode = typeof source.layerMode === 'string' ? source.layerMode : 'kind'
  if (!DXF_EXPORT_LAYER_MODES.includes(layerMode)) {
    return {
      ok: false,
      field: 'layerMode',
      message: t('workbench.dxfExport.layer-mode-invalid', { mode: String(layerMode) }),
    }
  }

  const payload = {
    scope,
    units,
    layerMode,
    includeLinks: source.includeLinks === true,
    includeSupports: source.includeSupports === true,
    includeNodes: source.includeNodes === true,
  }

  if (scope === 'selection') {
    const ids = new Set()
    const raw = Array.isArray(source.selectedMemberIds) ? source.selectedMemberIds : []
    for (const id of raw) {
      if (Number.isInteger(id) && id > 0) ids.add(id)
    }
    if (ids.size === 0) {
      return { ok: false, field: 'scope', message: t('workbench.dxfExport.selection-empty') }
    }
    payload.memberIds = [...ids].sort((left, right) => left - right)
  }

  return { ok: true, payload }
}

/**
 * base64 → `Uint8Array`；形状不对返回 `undefined`（调用方显示可读错误）。
 *
 * 分块解码：一次 `atob` 得到的长字符串再逐字符 `charCodeAt` 对几 MB 的 DXF
 * 也能接受，但这里仍按块构造，避免大字符串拼接的额外峰值。
 */
export function decodeBase64Bytes(text) {
  if (typeof text !== 'string' || text === '' || text.length % 4 !== 0) return undefined
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined
  const decoder = globalThis.atob
  if (typeof decoder !== 'function') return undefined
  try {
    const binary = decoder(text)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return undefined
  }
}

/**
 * 服务端响应 → 提示里要用的数字（畸形字段按 0，不抛）。
 *
 * @param {unknown} response
 * @returns {{ entities: number, layers: number, skipped: number, name: string }}
 */
export function exportSummaryOf(response) {
  const body = response !== null && typeof response === 'object' ? response : {}
  const stats = body.stats !== null && typeof body.stats === 'object' ? body.stats : {}
  const byLayer =
    stats.byLayer !== null && typeof stats.byLayer === 'object' ? stats.byLayer : undefined
  const number = (value) => (Number.isFinite(value) ? value : 0)
  return {
    entities: number(stats.entities),
    // 优先用 layers 数组；没有时退回 `stats.byLayer` 的键数（同一份统计的两种形状）。
    layers: Array.isArray(body.layers)
      ? body.layers.length
      : byLayer !== undefined
        ? Object.keys(byLayer).length
        : 0,
    skipped: number(stats.skipped),
    name: typeof body.filename === 'string' ? body.filename : '',
  }
}

/* ───────────────────────────── 样式 ───────────────────────────── */

/**
 * 对话框样式：只使用 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入
 * （客户端插件不能 import bio-ui，也不能新增 .css 文件）。
 */
export const DXF_EXPORT_STYLES = `
.bio-dxf-export-dialog {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--bio-space-3) 14px;
  gap: var(--bio-space-3);
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1.45 system-ui, sans-serif;
}

.bio-dxf-export-row {
  display: flex;
  align-items: flex-end;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}

.bio-dxf-export-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-dxf-export-field select {
  height: var(--bio-control-sm);
  box-sizing: border-box;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}

.bio-dxf-export-checks {
  display: flex;
  align-items: center;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}

.bio-dxf-export-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}

.bio-dxf-export-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-dxf-export-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-danger, var(--bio-warn));
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  background: var(--bio-control-bg);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  white-space: pre-wrap;
}

.bio-dxf-export-status {
  margin: 0;
  min-height: 1em;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-dxf-export-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
}

.bio-dxf-export-actions button {
  height: var(--bio-control-sm);
  padding: 0 12px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}

.bio-dxf-export-actions button.is-primary {
  border-color: var(--bio-accent);
  background: var(--bio-accent-dim);
  color: var(--bio-on-accent);
}

.bio-dxf-export-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
`

/* ───────────────────────────── DOM ───────────────────────────── */

const styledDocuments = new WeakSet()

/** 懒注入样式；宿主没有注入器时只失去观感。 */
function ensureStyles(api, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.dxf-export', DXF_EXPORT_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] DXF 导出对话框样式注入失败', error)
  }
}

function el(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function makeButton(api, doc, label, { primary = false, role, onClick }) {
  const ui = api?.ui
  if (ui !== null && typeof ui === 'object' && typeof ui.Button === 'function') {
    try {
      const handle = ui.Button(
        {
          label,
          size: 'sm',
          variant: primary ? 'primary' : 'secondary',
          ...(typeof onClick === 'function' ? { onClick } : {}),
        },
        { doc },
      )
      handle.element.dataset.dxfExportAction = role
      return handle.element
    } catch (error) {
      console.warn('[bio-workbench-client] DXF 导出按钮原语创建失败，退回原生按钮', error)
    }
  }
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.className = primary ? 'bio-dxf-export-button is-primary' : 'bio-dxf-export-button'
  button.dataset.dxfExportAction = role
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return button
}

/**
 * 打开「导出 DXF」对话框并等用户操作结束。
 *
 * @param {object} options
 * @param {object} options.api 客户端插件 facade（`openDialog` / `notify` / `ui` / `injectStylesOnce`）
 * @param {object} options.client 文件页 HTTP 适配（需要 `exportDxf(payload)`）
 * @param {object} [options.store] 工作台 store（读当前选中构件）
 * @param {(options: object) => void} [options.downloadFile] 下载函数（缺省不行——命令层必须注入）
 * @param {(issues: unknown) => string} [options.formatIssues] 问题清单格式化（由命令层注入）
 * @param {{kind:'path', path:string}} [options.sink] 导出目标（M1；缺省 = 下载）
 * @returns {Promise<{ exported: boolean, available: boolean, response?: object, cancelled?: boolean }>}
 */
export function openDxfExportDialog(options = {}) {
  const { api, client, store } = options
  const downloadFile = options.downloadFile
  const sink =
    options.sink !== null &&
    typeof options.sink === 'object' &&
    options.sink.kind === 'path' &&
    typeof options.sink.path === 'string' &&
    options.sink.path.trim() !== ''
      ? { kind: 'path', path: options.sink.path.trim() }
      : undefined
  const formatIssues =
    typeof options.formatIssues === 'function' ? options.formatIssues : () => ''
  if (!canOpenDialog(api)) {
    return Promise.resolve({ exported: false, available: false })
  }
  if (client === null || typeof client !== 'object' || typeof client.exportDxf !== 'function') {
    return Promise.resolve({ exported: false, available: false })
  }

  const form = defaultDxfExportForm()
  const selected = selectedMemberIdsOf(store)
  const selectedCount = selected.length
  let busy = false

  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let settled = false
  let handle = null

  const finish = (result) => {
    if (settled) return
    settled = true
    try {
      handle?.close?.()
    } catch {
      // 关窗失败不影响结论。
    }
    resolveDone(result)
  }

  try {
    handle = openWorkbenchDialog(api, {
      id: DXF_EXPORT_DIALOG_ID,
      title: t('workbench.dxfExport.title'),
      size: 'standard',
      modal: false,
      onBeforeClose: () => !busy,
      onClose: () => finish({ exported: false, available: true }),
    })
  } catch (error) {
    return Promise.resolve({ exported: false, available: false, error })
  }
  if (handle === null || handle === undefined) {
    return Promise.resolve({ exported: false, available: false })
  }

  const doc = handle.body?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    finish({ exported: false, available: true })
    return done
  }
  ensureStyles(api, doc)

  const content = el(doc, 'div', 'bio-dxf-export-dialog')
  handle.body.append(content)

  /* ── 范围 / 单位 / 图层模式 ─────────────────────────────── */
  const scopeField = el(doc, 'label', 'bio-dxf-export-field', t('workbench.dxfExport.scope'))
  const scopeSelect = doc.createElement('select')
  scopeSelect.dataset.role = 'dxf-export-scope'
  const scopeAll = doc.createElement('option')
  scopeAll.value = 'all'
  scopeAll.textContent = t('workbench.dxfExport.scope.all')
  scopeSelect.append(scopeAll)
  const scopeSelection = doc.createElement('option')
  scopeSelection.value = 'selection'
  scopeSelection.textContent = t('workbench.dxfExport.scope.selection', { count: selectedCount })
  scopeSelection.disabled = selectedCount === 0
  scopeSelect.append(scopeSelection)
  scopeSelect.value = form.scope
  scopeField.append(scopeSelect)

  const unitsField = el(doc, 'label', 'bio-dxf-export-field', t('workbench.dxfExport.units'))
  const unitsSelect = doc.createElement('select')
  unitsSelect.dataset.role = 'dxf-export-units'
  for (const unit of DXF_EXPORT_UNITS) {
    const option = doc.createElement('option')
    option.value = unit
    option.textContent = unit
    unitsSelect.append(option)
  }
  unitsSelect.value = form.units
  unitsField.append(unitsSelect)

  const layerField = el(doc, 'label', 'bio-dxf-export-field', t('workbench.dxfExport.layerMode'))
  const layerSelect = doc.createElement('select')
  layerSelect.dataset.role = 'dxf-export-layer-mode'
  for (const mode of DXF_EXPORT_LAYER_MODES) {
    const option = doc.createElement('option')
    option.value = mode
    option.textContent = t(`workbench.dxfExport.layerMode.${mode}`)
    layerSelect.append(option)
  }
  layerSelect.value = form.layerMode
  layerField.append(layerSelect)

  const parameters = el(doc, 'div', 'bio-dxf-export-row')
  parameters.append(scopeField, unitsField, layerField)

  /* ── 包含开关 ───────────────────────────────────────────── */
  const checks = el(doc, 'div', 'bio-dxf-export-checks')
  const checkboxes = {}
  const INCLUDE_LABEL_KEYS = {
    includeLinks: 'links',
    includeSupports: 'supports',
    includeNodes: 'nodes',
  }
  for (const key of ['includeLinks', 'includeSupports', 'includeNodes']) {
    const label = doc.createElement('label')
    label.className = 'bio-dxf-export-check'
    const input = doc.createElement('input')
    input.type = 'checkbox'
    input.dataset.role = `dxf-export-${key}`
    input.checked = form[key] === true
    label.append(input, doc.createTextNode(t(`workbench.dxfExport.include.${INCLUDE_LABEL_KEYS[key]}`)))
    checks.append(label)
    checkboxes[key] = input
  }

  const hint = el(
    doc,
    'p',
    'bio-dxf-export-hint',
    t('workbench.dxfExport.hint', { unit: form.units }),
  )
  const selectionHint = el(
    doc,
    'p',
    'bio-dxf-export-hint',
    selectedCount === 0
      ? t('workbench.dxfExport.selection-none')
      : t('workbench.dxfExport.selected', { count: selectedCount }),
  )
  selectionHint.dataset.role = 'dxf-export-selection-hint'

  const errorBox = el(doc, 'p', 'bio-dxf-export-error', '')
  errorBox.hidden = true
  errorBox.dataset.role = 'dxf-export-error'
  const status = el(doc, 'p', 'bio-dxf-export-status', '')
  status.dataset.role = 'dxf-export-status'

  const actions = el(doc, 'div', 'bio-dxf-export-actions')
  const cancelButton = makeButton(api, doc, t('dialog.cancel'), {
    role: 'dxf-export-cancel',
    onClick: () => finish({ exported: false, available: true, cancelled: true }),
  })
  const exportButton = makeButton(api, doc, t('workbench.dxfExport.export'), {
    primary: true,
    role: 'dxf-export-confirm',
    onClick: () => {
      void runExport()
    },
  })
  actions.append(cancelButton, exportButton)

  // P155：动作按钮进**平台页脚**（flex 布局天然 sticky，正文滚动时按钮不动），
  // 错误条提到正文顶部——错误在视口外等于没报。
  handle.footer.append(actions)
  content.append(errorBox, parameters, checks, hint, selectionHint, status)

  function showError(message) {
    errorBox.textContent = message
    errorBox.hidden = message === ''
    if (message !== '') status.textContent = ''
  }

  function setBusy(next) {
    busy = next
    exportButton.disabled = next
    cancelButton.disabled = next
    scopeSelect.disabled = next
    unitsSelect.disabled = next
    layerSelect.disabled = next
    for (const input of Object.values(checkboxes)) input.disabled = next
    if (next) status.textContent = t('workbench.dxfExport.working')
  }

  const messageOf = (error) => (error instanceof Error ? error.message : String(error))

  function currentForm() {
    return {
      scope: scopeSelect.value,
      selectedMemberIds: selected,
      units: unitsSelect.value,
      layerMode: layerSelect.value,
      includeLinks: checkboxes.includeLinks.checked === true,
      includeSupports: checkboxes.includeSupports.checked === true,
      includeNodes: checkboxes.includeNodes.checked === true,
    }
  }

  async function runExport() {
    const built = buildDxfExportPayload(currentForm())
    if (!built.ok) {
      showError(built.message)
      return
    }
    showError('')
    setBusy(true)
    try {
      // M1：`sink` 是"写本机路径"，服务端写盘后回 savedPath、不再回可下载字节。
      const payload = sink === undefined ? built.payload : { ...built.payload, sink }
      const response = await client.exportDxf(payload)
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        const message =
          response !== null && typeof response === 'object' && typeof response.message === 'string'
            ? response.message
            : t('workbench.dxfExport.failed-unknown')
        const issues = formatIssues(response?.issues ?? [])
        // skipped 是"哪些几何写不了"的原因清单（服务端空模型 / 无几何时带回来）。
        // 只取前 3 条：对话框不是日志，完整明细在服务端响应与验收日志里。
        const reasons = Array.isArray(response?.skipped)
          ? response.skipped
              .map((entry) =>
                entry !== null && typeof entry === 'object' && typeof entry.reason === 'string'
                  ? entry.reason
                  : '',
              )
              .filter((reason) => reason !== '')
              .slice(0, 3)
          : []
        showError([message, issues, reasons.join('；')].filter((part) => part !== '').join('；'))
        return
      }
      const savedPath =
        typeof response.savedPath === 'string' && response.savedPath.trim() !== ''
          ? response.savedPath.trim()
          : ''
      if (savedPath === '') {
        const bytes = decodeBase64Bytes(response.bytesBase64)
        if (bytes === undefined || bytes.length === 0) {
          showError(t('workbench.dxfExport.bad-response'))
          return
        }
        const fileName =
          typeof response.filename === 'string' && response.filename.trim() !== ''
            ? response.filename.trim()
            : 'model.dxf'
        try {
          if (typeof downloadFile !== 'function') {
            throw new Error(t('workbench.dxfExport.no-download'))
          }
          downloadFile({ fileName, bytes, mime: 'application/dxf' })
        } catch (error) {
          showError(t('workbench.dxfExport.download-failed', { message: messageOf(error) }))
          return
        }
      }
      // 先解除 busy 再关窗：宿主对话框的 `onBeforeClose` 是 `() => !busy`，
      // busy 仍为 true 时 close() 会被拒绝，用户会看到"下载了但窗口没关"。
      setBusy(false)
      finish({ exported: true, available: true, response })
    } catch (error) {
      showError(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  return done
}
