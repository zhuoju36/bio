/**
 * 「导出 SAP2000 (.s2k)」对话框（P7.18，ADR-0055）——与 P7.17 的导入对称。
 *
 * ```
 * 单位   [m ▾]
 * 说明   导出为 SAP2000 可打开的 .s2k 文本……
 *        不导出：工况 / 组合、体块、Link / 刚性连接、变截面、只导荷面……
 *        [模型已锁定：导出是只读命令，仍可导出。]（仅锁定时显示）
 *                                        [取消] [导出 .s2k]
 * ```
 *
 * ## 只有"导出"一步，没有"预览"
 *
 * 导出只读：服务端直接返回文本，浏览器下载，不会改模型（锁定 / 求解中照常）。
 * 失败（空模型 / 截面算不出特性 / 后端的 422/409/503）时对话框**不关**并把
 * 服务端原文显示出来，用户可以改单位重试。
 *
 * ## 下载
 *
 * 服务端返回的是文本（不是 base64），这里用 `TextEncoder` 编成 UTF-8 字节，
 * 再交给宿主**同一个**下载函数（`<a download>`），MIME `text/plain;charset=utf-8`。
 * 先解除 busy 再关窗：宿主对话框的 `onBeforeClose` 是 `() => !busy`。
 *
 * 纯函数（`buildS2kExportPayload` / `s2kExportSummaryOf`）单独导出，
 * `node --test` 直接断言；DOM 只在 `openS2kExportDialog` 里。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t as defaultT } from './i18n.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const S2K_EXPORT_DIALOG_ID = 'struct-workbench.s2k-export'

/** 数值单位（与服务端 `S2K_EXPORT_UNITS` 一致）。 */
export const S2K_EXPORT_UNITS = Object.freeze(['m', 'mm'])

/** 默认表单：米（与文档 SI 一致，数值最直观）。 */
export function defaultS2kExportForm() {
  return { units: 'm' }
}

/**
 * 界面表单 → `POST /api/struct/export-s2k` 的请求体。
 *
 * 校验在客户端只是**提前反馈**：服务端才是权威（错误码与提示同一套口径）。
 *
 * @param {{ units?: string }} [input]
 * @returns {{ ok: true, payload: object } | { ok: false, field: string, message: string }}
 */
export function buildS2kExportPayload(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const units = typeof source.units === 'string' ? source.units : 'm'
  if (!S2K_EXPORT_UNITS.includes(units)) {
    return {
      ok: false,
      field: 'units',
      message: defaultT('workbench.s2kExport.units-invalid', { units: String(units) }),
    }
  }
  return { ok: true, payload: { units } }
}

/**
 * 服务端响应 → 提示里要用的数字（畸形字段按 0，不抛）。
 *
 * @param {unknown} response
 * @returns {{ name: string, bytes: number, members: number, frames: number, areas: number, skipped: number, warnings: number }}
 */
export function s2kExportSummaryOf(response) {
  const body = response !== null && typeof response === 'object' ? response : {}
  const stats = body.stats !== null && typeof body.stats === 'object' ? body.stats : {}
  const number = (value) => (Number.isFinite(value) ? value : 0)
  const skipped = Array.isArray(body.skipped)
    ? body.skipped.reduce((sum, group) => {
        const count = group !== null && typeof group === 'object' ? group.count : 0
        return sum + number(count)
      }, 0)
    : 0
  return {
    name: typeof body.filename === 'string' ? body.filename : '',
    bytes: number(body.bytes),
    members: number(stats.members),
    frames: number(stats.frames),
    areas: number(stats.areas),
    skipped,
    warnings: Array.isArray(body.warnings) ? body.warnings.length : 0,
  }
}

/* ───────────────────────────── 样式 ───────────────────────────── */

/**
 * 对话框样式：只使用 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入
 * （客户端插件不能 import bio-ui，也不能新增 .css 文件）。
 */
export const S2K_EXPORT_STYLES = `
.bio-s2k-export-dialog {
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

.bio-s2k-export-row {
  display: flex;
  align-items: flex-end;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}

.bio-s2k-export-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-s2k-export-field select {
  height: var(--bio-control-sm);
  box-sizing: border-box;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}

.bio-s2k-export-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-export-locked {
  margin: 0;
  color: var(--bio-warn);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-export-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-danger, var(--bio-warn));
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  background: var(--bio-control-bg);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  white-space: pre-wrap;
}

.bio-s2k-export-status {
  margin: 0;
  min-height: 1em;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-export-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
}

.bio-s2k-export-actions button {
  height: var(--bio-control-sm);
  padding: 0 12px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}

.bio-s2k-export-actions button.is-primary {
  border-color: var(--bio-accent);
  background: var(--bio-accent-dim);
  color: var(--bio-on-accent);
}

.bio-s2k-export-actions button:disabled {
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
    inject('bio-workbench.s2k-export', S2K_EXPORT_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] SAP2000 导出对话框样式注入失败', error)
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
      handle.element.dataset.s2kExportAction = role
      return handle.element
    } catch (error) {
      console.warn('[bio-workbench-client] SAP2000 导出按钮原语创建失败，退回原生按钮', error)
    }
  }
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.className = primary ? 'bio-s2k-export-button is-primary' : 'bio-s2k-export-button'
  button.dataset.s2kExportAction = role
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return button
}

/**
 * 打开「导出 SAP2000 (.s2k)」对话框并等用户操作结束。
 *
 * @param {object} options
 * @param {object} options.api 客户端插件 facade（`openDialog` / `notify` / `ui` / `injectStylesOnce`）
 * @param {object} options.client 文件页 HTTP 适配（需要 `exportS2k(payload)`）
 * @param {object} [options.store] 工作台 store（只读 `state.locked`，用于显示说明——不禁用）
 * @param {(key: string, values?: object) => string} [options.t] 词条函数（缺省用插件 i18n）
 * @param {(message: string, kind?: string) => void} [options.notify] 宿主提示（成功时播报）
 * @param {(options: { fileName: string, bytes: Uint8Array, mime: string, blob?: Blob }) => void} [options.download]
 * @param {(issues: unknown) => string} [options.formatIssues] 问题清单格式化（由命令层注入）
 * @param {{kind:'path', path:string}} [options.sink] 导出目标（M1；缺省 = 下载）
 * @returns {Promise<{ exported: boolean, available: boolean, response?: object, cancelled?: boolean }>}
 */
export function openS2kExportDialog(options = {}) {
  const { api, client, store } = options
  const t = typeof options.t === 'function' ? options.t : defaultT
  const notify = typeof options.notify === 'function' ? options.notify : undefined
  const download = options.download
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
  if (client === null || typeof client !== 'object' || typeof client.exportS2k !== 'function') {
    return Promise.resolve({ exported: false, available: false })
  }

  const form = defaultS2kExportForm()
  const locked = store?.state?.locked === true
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
      id: S2K_EXPORT_DIALOG_ID,
      title: t('workbench.s2kExport.title'),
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

  const content = el(doc, 'div', 'bio-s2k-export-dialog')
  handle.body.append(content)

  /* ── 单位 ─────────────────────────────────────────────────── */
  const unitsField = el(doc, 'label', 'bio-s2k-export-field', t('workbench.s2kExport.units'))
  const unitsSelect = doc.createElement('select')
  unitsSelect.dataset.role = 's2k-export-units'
  for (const unit of S2K_EXPORT_UNITS) {
    const option = doc.createElement('option')
    option.value = unit
    option.textContent = unit
    unitsSelect.append(option)
  }
  unitsSelect.value = form.units
  unitsField.append(unitsSelect)

  const parameters = el(doc, 'div', 'bio-s2k-export-row')
  parameters.append(unitsField)

  /* ── 只读说明（不导出范围） ─────────────────────────────── */
  const hint = el(doc, 'p', 'bio-s2k-export-hint', t('workbench.s2kExport.hint'))
  const excluded = el(doc, 'p', 'bio-s2k-export-hint', t('workbench.s2kExport.excluded'))
  excluded.dataset.role = 's2k-export-excluded'

  const lockedNotice = el(doc, 'p', 'bio-s2k-export-locked', t('workbench.s2kExport.locked'))
  lockedNotice.dataset.role = 's2k-export-locked'
  lockedNotice.hidden = !locked

  const errorBox = el(doc, 'p', 'bio-s2k-export-error', '')
  errorBox.hidden = true
  errorBox.dataset.role = 's2k-export-error'
  const status = el(doc, 'p', 'bio-s2k-export-status', '')
  status.dataset.role = 's2k-export-status'

  const actions = el(doc, 'div', 'bio-s2k-export-actions')
  const cancelButton = makeButton(api, doc, t('dialog.cancel'), {
    role: 's2k-export-cancel',
    onClick: () => finish({ exported: false, available: true, cancelled: true }),
  })
  const exportButton = makeButton(api, doc, t('workbench.s2kExport.export'), {
    primary: true,
    role: 's2k-export-confirm',
    onClick: () => {
      void runExport()
    },
  })
  actions.append(cancelButton, exportButton)

  // P155：动作进平台页脚（sticky），错误条提到正文顶部。
  handle.footer.append(actions)
  content.append(errorBox, parameters, hint, excluded, lockedNotice, status)

  function showError(message) {
    errorBox.textContent = message
    errorBox.hidden = message === ''
    if (message !== '') status.textContent = ''
  }

  function setBusy(next) {
    busy = next
    exportButton.disabled = next
    cancelButton.disabled = next
    unitsSelect.disabled = next
    if (next) status.textContent = t('workbench.s2kExport.working')
  }

  const messageOf = (error) => (error instanceof Error ? error.message : String(error))

  async function runExport() {
    const built = buildS2kExportPayload({ units: unitsSelect.value })
    if (!built.ok) {
      showError(built.message)
      return
    }
    showError('')
    setBusy(true)
    try {
      // M1：`sink` 是"写本机路径"，服务端写盘后回 savedPath、不再由客户端下载。
      const payload = sink === undefined ? built.payload : { ...built.payload, sink }
      const response = await client.exportS2k(payload)
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        const message =
          response !== null && typeof response === 'object' && typeof response.message === 'string'
            ? response.message
            : t('workbench.s2kExport.failed-unknown')
        const issues = formatIssues(response?.issues ?? [])
        // skipped 是"哪些东西没导出"的原因清单（空模型 / 截面算不出特性时带回来）。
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
      const text = typeof response.text === 'string' ? response.text : ''
      if (text === '') {
        showError(t('workbench.s2kExport.bad-response'))
        return
      }
      const savedPath =
        typeof response.savedPath === 'string' && response.savedPath.trim() !== ''
          ? response.savedPath.trim()
          : ''
      if (savedPath === '') {
        const bytes = new TextEncoder().encode(text)
        const fileName =
          typeof response.filename === 'string' && response.filename.trim() !== ''
            ? response.filename.trim()
            : 'model.s2k'
        const mime = 'text/plain;charset=utf-8'
        try {
          if (typeof download !== 'function') {
            throw new Error(t('workbench.s2kExport.no-download'))
          }
          const blob =
            typeof globalThis.Blob === 'function' ? new globalThis.Blob([bytes], { type: mime }) : undefined
          download({ fileName, bytes, mime, ...(blob === undefined ? {} : { blob }) })
        } catch (error) {
          showError(t('workbench.s2kExport.download-failed', { message: messageOf(error) }))
          return
        }
      }
      const summary = s2kExportSummaryOf(response)
      const skipped =
        summary.skipped > 0
          ? t('workbench.s2kExport.success-skipped', { count: summary.skipped })
          : ''
      const warnings =
        summary.warnings > 0 ? t('workbench.s2kExport.warnings', { count: summary.warnings }) : ''
      // M1：写本机路径成功时，toast 明确报"已保存到 <path>"（与下载区分开）。
      notify?.(
        savedPath === ''
          ? t('workbench.s2kExport.success', {
              name: summary.name,
              members: summary.members,
              bytes: summary.bytes,
              skipped,
            }) + warnings
          : t('workbench.file.saved-to', { path: savedPath }),
        'info',
      )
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
