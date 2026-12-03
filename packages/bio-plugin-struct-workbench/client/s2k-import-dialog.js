/**
 * 「导入 SAP2000 (.s2k)」对话框（P7.17，ADR-0053）。
 *
 * 与 DXF 导入对话框同一范式（`dxf-import-dialog.js`）：选文件 → 预览 → 确认。
 * **语义不同**：SAP2000 导入是**整份替换**当前模型（不合并、不 append），所以：
 *
 *  - 顶部常驻一条"将替换当前模型"的警告（不是选完文件才说）；
 *  - 服务端 apply 是整份替换，但路由层记**一步**替换历史（Ctrl+Z 回到导入前，
 *    v7 快照全量恢复 joints / nextJointId）；对话框提示里写明这一点；
 *  - 成功后命令层广播 `bio:document-replaced`（视口重开工作区拉新几何）与
 *    `bio:document-opened`（宿主清「未保存」标记）。
 *
 * ## 大文件的进度与禁用态
 *
 * 样例 35 MB（base64 后约 48 MB）。浏览器 `fetch` 没有上传进度事件，所以这里
 * 诚实地分三段报状态：读取文件 → 编码 base64 → 上传并解析；三段之间都禁用
 * 按钮，避免用户重复点出多个 48 MB 请求。`action.apply` 的等待时间可能到秒级
 * （服务端解析 + 映射 + 校验 + 派生前的文档构建），状态里写明"可能需要数秒"。
 *
 * ## 锁定态
 *
 * 锁定只拦写入：对话框照常打开、预览照常（与"查看类操作不受锁影响"一致），
 * 只有「确认导入」禁用并在状态区说明解锁路径。命令层不做 lock 检查（那是这里
 * 的责任），但求解中会先被命令层挡下。
 *
 * 纯函数（`formatBytes` / `readS2kFile` / `reportLines`）可被 Node 测试直接调用；
 * DOM 只在 `openS2kImportDialog` 里。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { base64FromBytes } from './dxf-import-dialog.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const S2K_IMPORT_DIALOG_ID = 'struct-workbench.s2k-import'

/**
 * 客户端预检的文件上限：64 MB（与 `examples/bio-demo-web/src/s2k-import.ts`
 * 的 `MAX_S2K_BYTES` 同值）。服务端才是权威；这里只用于给用户更早、更具体的
 * 提示，避免上传 48 MB 之后才被 413 拒绝。
 */
export const S2K_MAX_BYTES = 64 * 1024 * 1024

/** `.s2k` 对话框样式：全部 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入。 */
export const S2K_STYLES = `
.bio-s2k-dialog {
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

.bio-s2k-warning {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  background: var(--bio-control-bg);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-row {
  display: flex;
  align-items: flex-end;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}

.bio-s2k-file-name {
  margin: 0 0 4px 2px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-s2k-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-status {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-s2k-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-error);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  white-space: pre-wrap;
}

.bio-s2k-report {
  flex: 1 1 auto;
  min-height: 120px;
  overflow: auto;
  padding: 6px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
}

.bio-s2k-report-title {
  margin: 0 0 2px;
  font-weight: 600;
  color: var(--bio-text);
}

.bio-s2k-report-line {
  margin: 0;
  color: var(--bio-text-dim);
}

.bio-s2k-report-line.is-warn {
  color: var(--bio-warn);
}

.bio-s2k-details {
  margin: 4px 0 0;
}

.bio-s2k-details > summary {
  cursor: pointer;
  color: var(--bio-text);
}

.bio-s2k-details ul {
  margin: 2px 0 0;
  padding-left: 18px;
}

.bio-s2k-details li {
  color: var(--bio-text-dim);
}

.bio-s2k-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  flex: 0 0 auto;
}

.bio-s2k-actions button {
  height: var(--bio-control-sm);
  padding: 0 14px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}

.bio-s2k-actions button.is-primary {
  border-color: var(--bio-accent);
  background: var(--bio-accent-dim);
  color: var(--bio-on-accent);
}

.bio-s2k-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
`

/* ───────────────────────────── 纯函数 ───────────────────────────── */

/** 字节 → 人类可读（1 位小数；只用于对话框文件名后面的尺寸）。 */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 读一个 `.s2k` 文件为 base64。
 *
 * 只做**客户端预检**（扩展名 / 非空 / 64 MB），内容是否真是 s2k 由服务端判断：
 * 客户端猜格式只会得到第二套口径。
 *
 * @param {{ name?: string, arrayBuffer?: () => Promise<ArrayBuffer|Uint8Array> }} file
 * @returns {Promise<{ name: string, dataBase64: string, bytes: number }>}
 */
export async function readS2kFile(file) {
  if (file === null || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') {
    throw new Error(t('workbench.s2k.unreadable'))
  }
  const name =
    typeof file.name === 'string' && file.name.trim() !== '' ? file.name.trim() : 'model.s2k'
  if (!/\.s2k$/iu.test(name)) {
    throw new Error(t('workbench.s2k.not-s2k', { name }))
  }
  const buffer = await file.arrayBuffer()
  const bytes =
    buffer instanceof Uint8Array
      ? buffer
      : buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : null
  if (bytes === null || bytes.byteLength === 0) {
    throw new Error(t('workbench.s2k.empty-file', { name }))
  }
  if (bytes.byteLength > S2K_MAX_BYTES) {
    throw new Error(
      t('workbench.s2k.too-large', {
        size: formatBytes(bytes.byteLength),
        max: formatBytes(S2K_MAX_BYTES),
      }),
    )
  }
  return { name, dataBase64: base64FromBytes(bytes), bytes: bytes.byteLength }
}

/** 报告里的数字（畸形 / 缺失一律 0：报告是运行时数据，不让一个坏字段毁掉整页）。 */
function numberOrZero(value) {
  return Number.isFinite(value) ? value : 0
}

/**
 * 导入报告 → 可显示的行（纯函数，测试直接断言文案）。
 *
 * `warnings` / `skipped` 保留结构化条目，由对话框折成 `<details>`：几十条明细
 * 全铺开会把报告区撑爆，而用户真正要看的是"哪一类、多少个"。
 */
export function reportLines(report) {
  if (report === null || typeof report !== 'object') {
    return {
      summary: '',
      units: '',
      bbox: '',
      source: '',
      tables: '',
      warnings: [],
      skipped: [],
      notes: [],
    }
  }
  const counts = report.counts !== null && typeof report.counts === 'object' ? report.counts : {}
  const summary = t('workbench.s2k.report.counts', {
    joints: numberOrZero(counts.joints),
    frames: numberOrZero(counts.frames),
    areas: numberOrZero(counts.areas),
    materials: numberOrZero(counts.materials),
    frameSections: numberOrZero(counts.frameSections),
    surfaceSections: numberOrZero(counts.surfaceSections),
    supports: numberOrZero(counts.supports),
    patterns: numberOrZero(counts.patterns),
    loads: numberOrZero(counts.loads),
    groups: numberOrZero(counts.groups),
  })
  const units = t('workbench.s2k.report.units', {
    units: typeof report.units === 'string' && report.units !== '' ? report.units : '—',
  })
  const bboxValue = report.bbox !== null && typeof report.bbox === 'object' ? report.bbox : null
  const extent = (min, max) => {
    const values = [0, 1, 2].map((axis) => {
      const low = Array.isArray(min) ? min[axis] : undefined
      const high = Array.isArray(max) ? max[axis] : undefined
      if (!Number.isFinite(low) || !Number.isFinite(high)) return '—'
      return (high - low).toFixed(1)
    })
    return values.join(' × ')
  }
  const bbox =
    bboxValue === null
      ? ''
      : t('workbench.s2k.report.bbox', {
          size: extent(bboxValue.min, bboxValue.max),
        })
  const source = report.source !== null && typeof report.source === 'object' ? report.source : {}
  const sourceParts = []
  if (typeof source.program === 'string' && source.program !== '') {
    sourceParts.push(
      typeof source.version === 'string' && source.version !== ''
        ? `${source.program} ${source.version}`
        : source.program,
    )
  }
  if (typeof source.file === 'string' && source.file !== '') sourceParts.push(source.file)
  const sourceText =
    sourceParts.length === 0 ? '' : t('workbench.s2k.report.source', { source: sourceParts.join(' · ') })
  const tablesValue =
    report.tables !== null && typeof report.tables === 'object' ? report.tables : {}
  const missing = Array.isArray(tablesValue.missing) ? tablesValue.missing : []
  const tables = t('workbench.s2k.report.tables', {
    total: numberOrZero(tablesValue.total),
    used: Array.isArray(tablesValue.used) ? tablesValue.used.length : 0,
    missing: missing.length === 0 ? t('workbench.s2k.report.none') : missing.join('、'),
  })
  const warnings = Array.isArray(report.warnings)
    ? report.warnings
        .filter((item) => item !== null && typeof item === 'object')
        .map((item) => ({
          code: String(item.code ?? ''),
          message: String(item.message ?? ''),
        }))
        .filter((item) => item.code !== '' || item.message !== '')
    : []
  const skipped = Array.isArray(report.skipped)
    ? report.skipped
        .filter((item) => item !== null && typeof item === 'object')
        .map((item) => ({
          code: String(item.code ?? ''),
          count: numberOrZero(item.count),
          examples: Array.isArray(item.examples) ? item.examples.map((example) => String(example)) : [],
          reason: String(item.reason ?? ''),
        }))
        .filter((item) => item.code !== '' || item.count > 0)
    : []
  const notes = Array.isArray(report.notes) ? report.notes.map((note) => String(note)) : []
  return { summary, units, bbox, source: sourceText, tables, warnings, skipped, notes }
}

/* ───────────────────────────── 对话框 ───────────────────────────── */

const styledDocuments = new WeakSet()

/** 懒注入对话框样式；宿主没有注入器时只失去观感。 */
function ensureStyles(api, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.s2k-import', S2K_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] S2K 导入对话框样式注入失败', error)
  }
}

function el(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function clear(node) {
  if (node === null || node === undefined) return
  if (typeof node.replaceChildren === 'function') node.replaceChildren()
  else node.textContent = ''
}

/** 造一个按钮（优先宿主 `ui.Button` 原语，退回原生按钮）。 */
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
      handle.element.dataset.s2kAction = role
      return handle.element
    } catch (error) {
      console.warn('[bio-workbench-client] S2K 导入按钮原语创建失败，退回原生按钮', error)
    }
  }
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (primary) button.className = 'is-primary'
  button.dataset.s2kAction = role
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return button
}

/**
 * 打开「导入 SAP2000」对话框并等用户操作结束。
 *
 * @param {object} options
 * @param {object} options.api 客户端插件 facade（`openDialog` / `ui` / `injectStylesOnce`）
 * @param {object} options.client 文件页 HTTP 适配（需要 `importS2k(payload)`）
 * @param {object} [options.store] 工作台 store（读锁定态）
 * @param {(message: string, kind?: string) => void} [options.notify]
 * @param {(issues: unknown) => string} [options.formatIssues]
 * @returns {Promise<{ imported: boolean, available: boolean, report?: object, applied?: object, session?: object }>}
 */
export function openS2kImportDialog(options = {}) {
  const { api, client, store } = options
  const formatIssues =
    typeof options.formatIssues === 'function' ? options.formatIssues : () => ''
  if (!canOpenDialog(api)) {
    return Promise.resolve({ imported: false, available: false })
  }
  if (client === null || typeof client !== 'object' || typeof client.importS2k !== 'function') {
    return Promise.resolve({ imported: false, available: false })
  }

  /** @type {{ name: string, dataBase64: string, bytes: number } | null} */
  let file = null
  let busy = false
  let previewed = false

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
      id: S2K_IMPORT_DIALOG_ID,
      title: t('workbench.s2k.title'),
      size: 'xwide',
      modal: false,
      onBeforeClose: () => !busy,
      onClose: () => finish({ imported: false, available: true }),
    })
  } catch (error) {
    return Promise.resolve({ imported: false, available: false, error })
  }
  if (handle === null || handle === undefined) {
    return Promise.resolve({ imported: false, available: false })
  }

  const doc = handle.body?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    finish({ imported: false, available: true })
    return done
  }
  ensureStyles(api, doc)

  const content = el(doc, 'div', 'bio-s2k-dialog')
  handle.body.append(content)

  const warning = el(doc, 'p', 'bio-s2k-warning', t('workbench.s2k.replace-warning'))
  warning.dataset.role = 's2k-replace-warning'

  const fileRow = el(doc, 'div', 'bio-s2k-row')
  const fileInput = doc.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.s2k'
  fileInput.dataset.role = 's2k-file'
  fileInput.hidden = true
  const chooseButton = makeButton(api, doc, t('workbench.s2k.choose'), {
    role: 's2k-choose',
    onClick: () => {
      try {
        fileInput.click()
      } catch (error) {
        showError(messageOf(error))
      }
    },
  })
  const fileName = el(doc, 'p', 'bio-s2k-file-name', t('workbench.s2k.no-file'))
  fileName.dataset.role = 's2k-file-name'
  fileRow.append(chooseButton, fileInput, fileName)

  const hint = el(doc, 'p', 'bio-s2k-hint', t('workbench.s2k.hint'))
  // 锁定提示单独一行：它是**持续状态**，不能被下一次 preview 的 showError('')
  // 清掉（否则预览之后用户看不到"为什么确认按钮禁用"）。
  const lockedNotice = el(doc, 'p', 'bio-s2k-warning', t('workbench.s2k.locked'))
  lockedNotice.dataset.role = 's2k-locked'
  lockedNotice.hidden = true
  const status = el(doc, 'p', 'bio-s2k-status', '')
  status.dataset.role = 's2k-status'
  const errorBox = el(doc, 'p', 'bio-s2k-error', '')
  errorBox.hidden = true
  errorBox.dataset.role = 's2k-error'

  const reportBox = el(doc, 'div', 'bio-s2k-report')
  reportBox.dataset.role = 's2k-report'

  const actions = el(doc, 'div', 'bio-s2k-actions')
  const cancelButton = makeButton(api, doc, t('dialog.cancel'), {
    role: 's2k-cancel',
    onClick: () => finish({ imported: false, available: true, cancelled: true }),
  })
  const previewButton = makeButton(api, doc, t('workbench.s2k.preview'), {
    role: 's2k-preview',
    onClick: () => {
      void runPreview()
    },
  })
  const confirmButton = makeButton(api, doc, t('workbench.s2k.confirm'), {
    primary: true,
    role: 's2k-confirm',
    onClick: () => {
      void runApply()
    },
  })
  actions.append(cancelButton, previewButton, confirmButton)

  // P155：动作进平台页脚（sticky）；错误条提到正文顶部。
  handle.footer.append(actions)
  content.append(errorBox, warning, fileRow, hint, lockedNotice, status, reportBox)

  const locked = store?.state?.locked === true
  lockedNotice.hidden = !locked

  function setBusy(next) {
    busy = next
    previewButton.disabled = next || file === null
    confirmButton.disabled = next || locked || !previewed || file === null
    cancelButton.disabled = next
  }

  function showError(message) {
    errorBox.textContent = message
    errorBox.hidden = message === ''
    if (message !== '') status.textContent = ''
  }

  function syncControls() {
    previewButton.disabled = busy || file === null
    confirmButton.disabled = busy || locked || !previewed || file === null
  }

  const messageOf = (error) => (error instanceof Error ? error.message : String(error))

  function renderReport(report) {
    clear(reportBox)
    const lines = reportLines(report)
    if (lines.summary !== '') {
      reportBox.append(el(doc, 'p', 'bio-s2k-report-title', lines.summary))
    }
    for (const line of [lines.units, lines.bbox, lines.source, lines.tables]) {
      if (line !== '') reportBox.append(el(doc, 'p', 'bio-s2k-report-line', line))
    }
    if (lines.warnings.length > 0) {
      const details = doc.createElement('details')
      details.className = 'bio-s2k-details'
      const summary = doc.createElement('summary')
      summary.textContent = t('workbench.s2k.report.warnings', { count: lines.warnings.length })
      details.append(summary)
      const list = doc.createElement('ul')
      for (const warning of lines.warnings) {
        list.append(el(doc, 'li', undefined, warning.message === '' ? warning.code : warning.message))
      }
      details.append(list)
      reportBox.append(details)
    }
    if (lines.skipped.length > 0) {
      const details = doc.createElement('details')
      details.className = 'bio-s2k-details'
      const summary = doc.createElement('summary')
      summary.textContent = t('workbench.s2k.report.skipped', { count: lines.skipped.length })
      details.append(summary)
      const list = doc.createElement('ul')
      for (const group of lines.skipped) {
        const examples =
          group.examples.length === 0 ? '' : t('workbench.s2k.report.examples', { examples: group.examples.join('、') })
        list.append(
          el(
            doc,
            'li',
            undefined,
            `${group.code} × ${group.count}：${group.reason}${examples}`,
          ),
        )
      }
      details.append(list)
      reportBox.append(details)
    }
    if (lines.notes.length > 0) {
      reportBox.append(el(doc, 'p', 'bio-s2k-report-title', t('workbench.s2k.report.notes')))
      for (const note of lines.notes) {
        reportBox.append(el(doc, 'p', 'bio-s2k-report-line', note))
      }
    }
  }

  /**
   * 用当前文件发一次请求。
   *
   * @param {'preview'|'apply'} action
   * @returns {Promise<object|undefined>} 成功时的响应体（失败时已显示错误）
   */
  async function request(action) {
    if (file === null) {
      showError(t('workbench.s2k.need-file'))
      return undefined
    }
    showError('')
    setBusy(true)
    status.textContent =
      action === 'apply' ? t('workbench.s2k.applying') : t('workbench.s2k.previewing')
    try {
      const response = await client.importS2k({
        action,
        file: { name: file.name, dataBase64: file.dataBase64 },
      })
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        const message =
          response !== null && typeof response === 'object' && typeof response.message === 'string'
            ? response.message
            : t('workbench.s2k.failed-unknown')
        const issues = formatIssues(response?.issues ?? [])
        showError(issues === '' ? message : `${message}；${issues}`)
        return undefined
      }
      return response
    } catch (error) {
      showError(messageOf(error))
      return undefined
    } finally {
      setBusy(false)
      syncControls()
    }
  }

  async function runPreview() {
    const response = await request('preview')
    if (response === undefined) return
    previewed = true
    renderReport(response.report)
    status.textContent = t('workbench.s2k.previewed')
    syncControls()
  }

  async function runApply() {
    if (!previewed) {
      showError(t('workbench.s2k.preview-first'))
      return
    }
    if (locked) {
      showError(t('workbench.s2k.locked'))
      return
    }
    const response = await request('apply')
    if (response === undefined) return
    const applied = response.applied ?? {}
    finish({
      imported: true,
      available: true,
      report: response.report,
      applied,
      ...(response.session === undefined ? {} : { session: response.session }),
    })
  }

  fileInput.addEventListener('change', () => {
    const picked = fileInput.files?.[0] ?? fileInput.files?.item?.(0) ?? null
    if (picked === null) return
    void (async () => {
      showError('')
      file = null
      previewed = false
      clear(reportBox)
      setBusy(true)
      try {
        const name =
          typeof picked.name === 'string' && picked.name.trim() !== '' ? picked.name.trim() : 'model.s2k'
        status.textContent = t('workbench.s2k.reading', { name })
        file = await readS2kFile(picked)
        fileName.textContent = t('workbench.s2k.file-size', {
          name: file.name,
          size: formatBytes(file.bytes),
        })
        status.textContent = t('workbench.s2k.uploading')
        // 让浏览器先画出上面的状态文字，再进入同步的 base64 编码 / 上传等待。
        await new Promise((resolve) => setTimeout(resolve, 0))
        setBusy(false)
        syncControls()
        // 选完文件自动预览一次：35 MB 的模型，多一次点击没有信息增量。
        await runPreview()
      } catch (error) {
        showError(messageOf(error))
        setBusy(false)
        syncControls()
      }
    })()
  })

  renderReport(undefined)
  status.textContent = t('workbench.s2k.idle')
  syncControls()
  return done
}
