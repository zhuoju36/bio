/**
 * **导入轴网**对话框（DXF / DWG → 轴线）：文件 → 服务端扫描 → 图层/类型过滤 →
 * 预览 → 一次导入。
 *
 * 这是 ADR-0070「轴线是一等对象」之后的用户需求入口。它不解析 DXF/DWG 几何：
 * 解析、单位换算、过滤与写轴全部由服务端
 * `POST /api/struct/axes/import[/scan]` 完成（见
 * `examples/bio-demo-web/src/struct-axes-import.ts`）。前端只做三件事：
 *
 *  1. **选文件 + 上传原始字节**：`File.arrayBuffer()` 直接作为 body，
 *     文件名放 query。不引入 multipart 依赖，也不把文件转 base64。
 *  2. **展示扫描事实**：格式 / 图元数 / `$INSUNITS` 建议单位 / 按图层与类型的
 *     计数。图层默认全选；类型七个复选框（line/circle/arc/polyline/
 *     polyline3d/ellipse/spline），其它类型只显示"将跳过 N 个"。
 *  3. **预览与提交**：预览的 created/skipped 是**按服务端扫描计数**算的，提交时
 *     服务端会**重新解析、重新过滤**（不信客户端数字）；成功后刷新
 *     `/api/struct/state`（store.refreshDocument），轴线叠加层立即出现。
 *
 * ## 为什么确认时重新上传整份文件
 *
 * 扫描与导入是两个独立请求。把扫描结果（图元列表）存在浏览器里再回传会让
 * 请求体随图纸大小膨胀，而且客户端手里的计数可能已经过期。重新上传原始字节
 * 是最小、最不会漂移的契约：**服务端每次都用同一个解析器重新算**。
 *
 * ## 关闭 / 失败
 *
 * 导入失败**不关窗**：服务端原文（`error.message` + issues + hints）显示在
 * 正文错误行与错误条里，用户改选项后可直接重试。成功才关闭，并报告
 * `created / skipped`。
 */

import { t } from './i18n.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const AXES_IMPORT_DIALOG_ID = 'struct.axes-import'

/** 对话框里可勾选的七种几何类型（与服务端 `AXES_IMPORT_SELECTABLE_KINDS` 一致）。 */
export const AXES_IMPORT_KIND_ORDER = [
  'line',
  'circle',
  'arc',
  'polyline',
  'polyline3d',
  'ellipse',
  'spline',
]

/** 类型显示名（统计 / 预览用；键与服务端 kind 一致）。 */
export const AXES_IMPORT_KIND_LABELS = Object.freeze({
  get line() { return t('struct.auto.4f1248203f') },
  get circle() { return t('struct.auto.8f8baaa8ef') },
  get arc() { return t('struct.auto.35c99f0a07') },
  get polyline() { return t('struct.auto.5a63f3fcbf') },
  get polyline3d() { return t('struct.auto.c4480bd20c') },
  get ellipse() { return t('struct.auto.c63eb9a7b8') },
  get spline() { return t('struct.auto.de18dba6e5') },
  get point() { return t('struct.auto.82148de92d') },
  get text() { return t('struct.auto.bd0b2b4744') },
  get mtext() { return t('struct.auto.ddc21649b8') },
  get face3d() { return t('struct.auto.ca7d25a710') },
  get hatch() { return t('struct.auto.4c2f68b4bd') },
  get insert() { return t('struct.auto.24b897f6db') },
  get dimension() { return t('struct.auto.c988284c29') },
  get viewport() { return t('struct.auto.0011de89ea') },
  get other() { return t('struct.auto.5a1c8cacb0') },
})

/** 可以按类型统计的列（与服务端 `AXES_IMPORT_LAYER_KINDS` 一致）。 */
export const AXES_IMPORT_LAYER_KINDS = [
  'line',
  'circle',
  'arc',
  'polyline',
  'polyline3d',
  'ellipse',
  'spline',
  'other',
]

/** 跳过明细里"契约外 kind"的稳定顺序（其余再按字典序补）。 */
const AXES_IMPORT_OTHER_KIND_ORDER = [
  'point',
  'text',
  'mtext',
  'face3d',
  'hatch',
  'insert',
  'dimension',
  'viewport',
]

/**
 * 对话框样式：全部 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入
 * （客户端插件不能 import bio-ui，也不能新增 .css 文件）。
 */
export const AXES_IMPORT_STYLES = `
.bio-axes-import {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-3);
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--bio-space-3) 14px;
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1.5 system-ui, sans-serif;
}
.bio-axes-import-file {
  display: flex;
  align-items: center;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}
.bio-axes-import-fallback-file {
  position: fixed;
  left: -9999px;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.bio-axes-import-pick {
  font: inherit;
}
.bio-axes-import-file-label {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-2);
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-axes-import-file input[type='file'] {
  height: var(--bio-control-sm);
  max-width: 340px;
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}
.bio-axes-import-info,
.bio-axes-import-status,
.bio-axes-import-warnings,
.bio-axes-import-preview,
.bio-axes-import-skip {
  margin: 0;
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}
.bio-axes-import-info { color: var(--bio-text-dim); }
.bio-axes-import-status[data-tone='error'] { color: var(--bio-error); }
.bio-axes-import-warnings { color: var(--bio-warn); white-space: pre-line; }
.bio-axes-import-preview { color: var(--bio-text); }
.bio-axes-import-skip { color: var(--bio-text-dim); white-space: pre-line; }
.bio-axes-import-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--bio-space-4);
  min-height: 0;
  flex: 1 1 auto;
  overflow: auto;
}
.bio-axes-import-fieldset {
  margin: 0;
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  min-width: 0;
}
.bio-axes-import-fieldset legend {
  padding: 0 4px;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-axes-import-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 260px;
  overflow: auto;
}
.bio-axes-import-item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}
.bio-axes-import-item small { color: var(--bio-text-dim); }
.bio-axes-import-unit {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-axes-import-unit input {
  width: 130px;
  height: var(--bio-control-sm);
  box-sizing: border-box;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}
.bio-axes-import [hidden] { display: none !important; }
`

/** 数字输入：空串 / 非数 / 非正数一律 `null`（不把 `''` 当 0）。 */
export function parseUnitScaleInput(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 把当前勾选折算成请求选项。
 *
 * 只发 `layers` / `kinds` / `unitScale`：`origin` / `rotation` 是服务端支持的
 * 进阶选项，本对话框第一版不暴露（默认 0），不在 UI 里伪造输入。
 *
 * @param {{ layers: Iterable<string>, kinds: Iterable<string>, unitScaleText: string }} state
 * @returns {{ ok: true, options: object } | { ok: false, message: string }}
 */
export function buildImportOptions(state) {
  const unitScale = parseUnitScaleInput(state?.unitScaleText)
  if (unitScale === null) return { ok: false, message: t('struct.axesImport.unitInvalid') }
  return {
    ok: true,
    options: {
      layers: [...(state?.layers ?? [])],
      kinds: [...(state?.kinds ?? [])],
      unitScale,
    },
  }
}

/**
 * 按扫描结果 + 当前勾选算预览。**只做算术**，不写文档、不发请求。
 *
 * 口径与服务端过滤一致：先按图层（选中图层），再按类型（五类之一被勾选）；
 * 其它类型（point/text/…/other）永远跳过。扫描里的 `layers[].counts` 是
 * 按六列分的，所以不需要图元明细。
 *
 * @param {object | null} scan 服务端 scan body
 * @param {Iterable<string>} selectedLayers
 * @param {Iterable<string>} selectedKinds
 * @returns {{created:number, skipped:number, importedByKind:Record<string,number>,
 *   skippedByKind:Record<string,number>, selectedLayerCount:number}}
 */
export function summarizeSelection(scan, selectedLayers, selectedKinds) {
  const layers = new Set(selectedLayers ?? [])
  const kinds = new Set(selectedKinds ?? [])
  const importedByKind = {}
  for (const kind of AXES_IMPORT_KIND_ORDER) importedByKind[kind] = 0
  let created = 0
  let total = 0
  const layerList = Array.isArray(scan?.layers) ? scan.layers : []
  for (const layer of layerList) {
    const counts = layer?.counts ?? {}
    const layerTotal = AXES_IMPORT_LAYER_KINDS.reduce(
      (sum, kind) => sum + (Number.isFinite(counts[kind]) ? counts[kind] : 0),
      0,
    )
    total += layerTotal
    if (!layers.has(layer?.name)) continue
    for (const kind of AXES_IMPORT_KIND_ORDER) {
      if (!kinds.has(kind)) continue
      const count = Number.isFinite(counts[kind]) ? counts[kind] : 0
      importedByKind[kind] += count
      created += count
    }
  }
  const fileCount = Number.isFinite(scan?.file?.entityCount) ? scan.file.entityCount : total
  const skipped = Math.max(0, fileCount - created)
  const skippedByKind = {}
  const kindCounts = scan?.kinds ?? {}
  for (const [kind, value] of Object.entries(kindCounts)) {
    const count = Number.isFinite(value) ? value : 0
    if (kind in importedByKind) {
      const left = Math.max(0, count - importedByKind[kind])
      if (left > 0) skippedByKind[kind] = left
    } else if (count > 0) {
      skippedByKind[kind] = count
    }
  }
  return { created, skipped, importedByKind, skippedByKind, selectedLayerCount: layers.size }
}

/** 预览里"跳过明细"的稳定顺序：五类几何 + 其它 + 契约外 kind（point/text…）。 */
export function formatSkippedDetail(skippedByKind) {
  const parts = []
  for (const kind of AXES_IMPORT_KIND_ORDER) {
    const count = skippedByKind?.[kind]
    if (Number.isFinite(count) && count > 0) {
      parts.push(`${AXES_IMPORT_KIND_LABELS[kind] ?? kind} ${count}`)
    }
  }
  const other = skippedByKind?.other
  if (Number.isFinite(other) && other > 0) {
    parts.push(`${AXES_IMPORT_KIND_LABELS.other} ${other}`)
  }
  const extraKinds = Object.keys(skippedByKind ?? {})
    .filter((kind) => kind !== 'other' && !AXES_IMPORT_KIND_ORDER.includes(kind))
    .sort((left, right) => {
      const leftIndex = AXES_IMPORT_OTHER_KIND_ORDER.indexOf(left)
      const rightIndex = AXES_IMPORT_OTHER_KIND_ORDER.indexOf(right)
      const leftRank = leftIndex === -1 ? AXES_IMPORT_OTHER_KIND_ORDER.length : leftIndex
      const rightRank = rightIndex === -1 ? AXES_IMPORT_OTHER_KIND_ORDER.length : rightIndex
      return leftRank - rightRank || left.localeCompare(right)
    })
  for (const kind of extraKinds) {
    const count = skippedByKind[kind]
    if (!Number.isFinite(count) || count <= 0) continue
    parts.push(`${AXES_IMPORT_KIND_LABELS[kind] ?? kind} ${count}`)
  }
  return parts.join('、')
}

/** 服务端错误原文：`error.message` 优先，其次 issues，最后 HTTP 文本。 */
export function serverMessageOf(body, text, status) {
  const issues = Array.isArray(body?.issues)
    ? body.issues
        .map((issue) => (issue !== null && typeof issue === 'object' ? issue.message : ''))
        .filter((message) => typeof message === 'string' && message.trim() !== '')
    : []
  const hints = Array.isArray(body?.hints)
    ? body.hints.filter((hint) => typeof hint === 'string' && hint.trim() !== '')
    : []
  const withHints = (message) =>
    hints.length === 0 ? message : t('struct.auto.321263550e', { p0: message, p1: hints.join('；') })
  if (typeof body?.error?.message === 'string' && body.error.message.trim() !== '') {
    return withHints(
      issues.length > 0 ? `${body.error.message}（${issues.join('；')}）` : body.error.message,
    )
  }
  if (typeof body?.message === 'string' && body.message.trim() !== '') return body.message
  if (typeof text === 'string' && text.trim() !== '') return text.trim()
  return `HTTP ${status}`
}

/** 解析响应包：坏 JSON 也给出可读错误，不抛。 */
async function readJsonResponse(response) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let body = null
  try {
    body = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { body, text }
}

/**
 * 统一文件 IO 稳定错误码 → 可操作提示（M0）。
 *
 * 服务端 `error.message` 已经是中文解释；这里补的是"下一步怎么做"，避免用户
 * 只看到一句路径错误。未知码返回空串（不添油加醋）。
 */
export function sourceErrorHint(code) {
  switch (code) {
    case 'local-files-unavailable':
      return t('struct.auto.4d7aebd548')
    case 'file-path-outside-roots':
      return t('struct.auto.70352d20f1')
    case 'file-not-found':
      return t('struct.auto.dfcf180583')
    case 'file-not-regular':
      return t('struct.auto.9cd9ffe0fb')
    case 'file-too-large':
      return t('struct.auto.5b347154f0')
    case 'file-source-invalid':
      return t('struct.auto.ec8d2dc4aa')
    default:
      return ''
  }
}

/** 失败消息 = 服务端原文 + 稳定码对应的下一步提示。 */
function failureMessageOf(body, text, status) {
  const message = serverMessageOf(body, text, status)
  const hint = sourceErrorHint(body?.error?.code)
  return hint === '' ? message : `${message}\n${hint}`
}

/** 路径最后一段（`/a/b.dxf` → `b.dxf`；`C:\\a\\b.dwg` → `b.dwg`）。 */
function baseNameOfPath(path) {
  const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]
}

/**
 * 把 `api.fileIO.pick()` 的内存来源折成请求形态（纯函数，可单测）。
 *
 * - `path` → `{ mode:'path', name, source:{kind:'path',path,name?} }`；
 * - `upload` → `{ mode:'upload', name, bytes }`（上传仍走原始字节，保持旧契约）。
 *
 * @returns {{mode:'upload',name:string,bytes:Uint8Array} | {mode:'path',name:string,source:object} | null}
 */
export function axesImportSourceOf(source) {
  if (source === null || typeof source !== 'object') return null
  if (source.kind === 'path') {
    if (typeof source.path !== 'string' || source.path.trim() === '') return null
    const path = source.path.trim()
    const name =
      typeof source.name === 'string' && source.name.trim() !== ''
        ? source.name.trim()
        : baseNameOfPath(path)
    const payload = { kind: 'path', path }
    if (name !== '') payload.name = name
    return { mode: 'path', name, source: payload }
  }
  const bytes = source.bytes
  if (source.kind === 'upload' && bytes instanceof Uint8Array) {
    const name =
      typeof source.name === 'string' && source.name.trim() !== ''
        ? source.name.trim()
        : 'upload.dxf'
    return { mode: 'upload', name, bytes }
  }
  return null
}

/**
 * 扫描：上传走旧「原始字节 + query name」，路径走 `{source}` JSON（M0）。
 *
 * `fetchImpl` 可注入（Node 单测 / 嵌入式宿主）。
 *
 * @returns {Promise<{ok:true, body:object} | {ok:false, message:string}>}
 */
export async function requestAxesImportScan({ name, bytes, source, fetchImpl }) {
  const impl = fetchImpl ?? globalThis.fetch
  if (typeof impl !== 'function') return { ok: false, message: t('struct.auto.981d1556a3') }
  let response
  try {
    if (source !== undefined && source !== null) {
      response = await impl('/api/struct/axes/import/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ source }),
      })
    } else {
      response = await impl(
        `/api/struct/axes/import/scan?name=${encodeURIComponent(name)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', accept: 'application/json' },
          body: bytes,
        },
      )
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: failureMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/**
 * 提交导入：上传走「原始字节 + 选项头」，路径走 `{source, options}` JSON。
 *
 * @returns {Promise<{ok:true, body:object} | {ok:false, message:string}>}
 */
export async function requestAxesImportApply({ name, bytes, source, options, fetchImpl }) {
  const impl = fetchImpl ?? globalThis.fetch
  if (typeof impl !== 'function') return { ok: false, message: t('struct.auto.981d1556a3') }
  let response
  try {
    if (source !== undefined && source !== null) {
      response = await impl('/api/struct/axes/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ source, options: options ?? {} }),
      })
    } else {
      response = await impl(`/api/struct/axes/import?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          accept: 'application/json',
          'x-struct-axes-import-options': JSON.stringify(options ?? {}),
        },
        body: bytes,
      })
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: failureMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/** 一个 DOM 元素的小快捷构造（只在 openAxesImportDialog 里用）。 */
function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** 图层一行：复选框 + 名称 + 计数摘要。 */
function layerItem(doc, layer) {
  const label = element(doc, 'label', 'bio-axes-import-item')
  const check = doc.createElement('input')
  check.type = 'checkbox'
  check.checked = true
  check.dataset.layer = String(layer.name)
  const name = element(doc, 'span', undefined, String(layer.name))
  const counts = layer?.counts ?? {}
  const detail = AXES_IMPORT_LAYER_KINDS.filter((kind) => (counts[kind] ?? 0) > 0)
    .map((kind) => `${AXES_IMPORT_KIND_LABELS[kind] ?? kind} ${counts[kind]}`)
    .join(' · ')
  const small = element(doc, 'small', undefined, `（${layer.total}${detail === '' ? '' : `：${detail}`}）`)
  label.append(check, name, small)
  return { label, check }
}

/** 类型一行：复选框 + 名称 + 全图计数。 */
function kindItem(doc, kind, count) {
  const label = element(doc, 'label', 'bio-axes-import-item')
  const check = doc.createElement('input')
  check.type = 'checkbox'
  check.checked = true
  check.dataset.kind = kind
  const name = element(doc, 'span', undefined, AXES_IMPORT_KIND_LABELS[kind] ?? kind)
  const small = element(doc, 'small', undefined, `（${count}）`)
  label.append(check, name, small)
  return { label, check }
}

/**
 * 打开「导入轴网」对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialogShell` / `openDialog` 必需）
 * @param {{
 *   store?: object | null,
 *   notify?: (message: string, tone?: string) => void,
 *   refresh?: (() => Promise<unknown> | unknown) | null,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {object | null} 对话框句柄；宿主没有对话框能力时 `null`
 */
export function openAxesImportDialog(api, options = {}) {
  const canOpenShell = typeof api?.openDialogShell === 'function'
  const canOpenLegacy = typeof api?.openDialog === 'function'
  if (!canOpenShell && !canOpenLegacy) return null
  const source = options !== null && typeof options === 'object' ? options : {}
  const notify =
    typeof source.notify === 'function' ? source.notify : (message, tone) => api?.notify?.(message, tone)
  const fetchImpl = typeof source.fetchImpl === 'function' ? source.fetchImpl : globalThis.fetch
  const refresh =
    typeof source.refresh === 'function'
      ? source.refresh
      : source.store !== null && typeof source.store === 'object' &&
          typeof source.store.refreshDocument === 'function'
        ? () => source.store.refreshDocument()
        : null

  const handle = canOpenShell
    ? api.openDialogShell({
        id: AXES_IMPORT_DIALOG_ID,
        title: t('struct.axesImport.title'),
        description: t('struct.axesImport.description'),
        size: 'large',
      })
    : api.openDialog({
        id: AXES_IMPORT_DIALOG_ID,
        title: t('struct.axesImport.title'),
        width: 760,
        height: 620,
      })
  const doc = handle?.body?.ownerDocument ?? handle?.root?.ownerDocument
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return handle

  const state = {
    scan: null,
    // 统一文件 IO（M0）的来源：`{mode:'upload',name,bytes}` 或
    // `{mode:'path',name,source}`。`source` 只在路径模式存在（上传走原始字节）。
    source: null,
    busy: false,
    applied: false,
  }
  // 页脚按钮在下面才创建；`updatePreview` 提前引用会踩 TDZ，所以先占位。
  let importButton = null
  let cancelButton = null

  const root = element(doc, 'div', 'bio-axes-import')
  const fileRow = element(doc, 'div', 'bio-axes-import-file')
  // 不再是 `<label>`：里面放的是按钮（label 内嵌按钮会引发双重激活）。
  const fileLabel = element(doc, 'span', 'bio-axes-import-file-label', t('struct.axesImport.file'))
  // 文件选择走宿主 `api.fileIO.pick()`（上传 / 本机路径双模）；旧宿主没有
  // fileIO 时按钮会回落成自己的隐藏 `<input type=file>`。
  const pickButton = element(doc, 'button', 'bio-axes-import-pick', t('struct.axesImport.choose'))
  pickButton.type = 'button'
  pickButton.dataset.role = 'pick'
  fileLabel.append(pickButton)
  const info = element(doc, 'p', 'bio-axes-import-info')
  info.dataset.role = 'file-info'
  fileRow.append(fileLabel, info)
  const status = element(doc, 'p', 'bio-axes-import-status')
  status.dataset.role = 'status'
  status.setAttribute('role', 'status')
  root.append(fileRow, status)

  const details = element(doc, 'div')
  details.dataset.role = 'details'
  details.hidden = true
  const columns = element(doc, 'div', 'bio-axes-import-columns')
  const layerSet = element(doc, 'fieldset', 'bio-axes-import-fieldset')
  const layerLegend = element(doc, 'legend', undefined, t('struct.axesImport.layers'))
  const layerList = element(doc, 'div', 'bio-axes-import-list')
  layerSet.append(layerLegend, layerList)
  const kindSet = element(doc, 'fieldset', 'bio-axes-import-fieldset')
  const kindLegend = element(doc, 'legend', undefined, t('struct.axesImport.kinds'))
  const kindList = element(doc, 'div', 'bio-axes-import-list')
  kindSet.append(kindLegend, kindList)
  columns.append(layerSet, kindSet)
  details.append(columns)

  const unitRow = element(doc, 'label', 'bio-axes-import-unit', t('struct.axesImport.unitScale'))
  const unitInput = doc.createElement('input')
  unitInput.type = 'number'
  unitInput.step = 'any'
  unitInput.min = '0'
  unitInput.dataset.role = 'unit-scale'
  const unitHint = element(doc, 'span', undefined, '')
  unitHint.dataset.role = 'unit-hint'
  unitRow.append(unitInput, unitHint)
  details.append(unitRow)

  const warnings = element(doc, 'p', 'bio-axes-import-warnings')
  warnings.dataset.role = 'warnings'
  const preview = element(doc, 'p', 'bio-axes-import-preview')
  preview.dataset.role = 'preview'
  const skip = element(doc, 'p', 'bio-axes-import-skip')
  skip.dataset.role = 'skip'
  details.append(warnings, preview, skip)
  root.append(details)
  handle.body.append(root)

  const setStatus = (message, tone) => {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }
  const setError = (message) => {
    if (typeof handle.setError === 'function') handle.setError(message)
  }

  /** 收集当前勾选的图层 / 类型。 */
  const selectedLayers = () =>
    [...layerList.querySelectorAll('input[type="checkbox"][data-layer]')]
      .filter((check) => check.checked)
      .map((check) => check.dataset.layer)
  const selectedKinds = () =>
    [...kindList.querySelectorAll('input[type="checkbox"][data-kind]')]
      .filter((check) => check.checked)
      .map((check) => check.dataset.kind)

  /** 刷新"将创建 N / 跳过 M"与服务端扫描 warnings。 */
  const updatePreview = () => {
    if (state.scan === null) {
      preview.textContent = ''
      skip.textContent = ''
      return
    }
    const summary = summarizeSelection(state.scan, selectedLayers(), selectedKinds())
    preview.textContent = t('struct.axesImport.preview', {
      created: summary.created,
      skipped: summary.skipped,
    })
    const detail = formatSkippedDetail(summary.skippedByKind)
    skip.textContent = detail === '' ? '' : t('struct.axesImport.previewDetail', { detail })
    if (importButton !== null) {
      importButton.disabled = state.busy || state.scan === null || summary.created === 0
    }
  }

  /** 扫描成功后渲染图层 / 类型 / 单位建议。 */
  const renderScan = (body) => {
    state.scan = body
    state.layers = new Set((body.layers ?? []).map((layer) => String(layer.name)))
    state.kinds = new Set(AXES_IMPORT_KIND_ORDER)
    layerList.replaceChildren()
    for (const layer of body.layers ?? []) {
      const item = layerItem(doc, layer)
      item.check.addEventListener('change', updatePreview)
      layerList.append(item.label)
    }
    kindList.replaceChildren()
    const kindCounts = body.kinds ?? {}
    for (const kind of AXES_IMPORT_KIND_ORDER) {
      const item = kindItem(doc, kind, kindCounts[kind] ?? 0)
      item.check.addEventListener('change', updatePreview)
      kindList.append(item.label)
    }
    // "其它类型只显示将跳过 N 个"：不列逐个 checkbox，只给一句可读汇总。
    const skippedOther = Object.entries(kindCounts)
      .filter(([kind]) => !AXES_IMPORT_KIND_ORDER.includes(kind))
      .reduce((sum, [, count]) => sum + (Number.isFinite(count) ? count : 0), 0)
    if (skippedOther > 0) {
      const note = element(doc, 'p', 'bio-axes-import-skip')
      note.dataset.role = 'skip-other'
      const detail = Object.entries(kindCounts)
        .filter(([kind]) => !AXES_IMPORT_KIND_ORDER.includes(kind))
        .map(([kind, count]) => `${AXES_IMPORT_KIND_LABELS[kind] ?? kind} ${count}`)
        .join('、')
      note.textContent = t('struct.axesImport.skipOther', { count: skippedOther, detail })
      kindList.append(note)
    }

    const file = body.file ?? {}
    info.textContent = t('struct.axesImport.fileInfo', {
      format: String(file.format ?? '').toUpperCase(),
      count: file.entityCount ?? 0,
      layers: (body.layers ?? []).length,
    })
    const suggestion = file.unitScaleSuggestion
    if (typeof suggestion === 'number' && Number.isFinite(suggestion) && suggestion > 0) {
      unitInput.value = String(suggestion)
      unitHint.textContent = t('struct.axesImport.unitSuggestion', {
        scale: suggestion,
      })
    } else {
      unitInput.value = '1'
      unitHint.textContent = t('struct.axesImport.unitMissing')
    }
    const warningsText = Array.isArray(body.warnings) ? body.warnings.join('\n') : ''
    warnings.textContent = warningsText
    warnings.hidden = warningsText === ''
    details.hidden = false
    setStatus('')
    setError(null)
    updatePreview()
  }

  /**
   * 旧宿主回落：自己的隐藏 `<input type=file>`（没有 `api.fileIO` 时）。
   * 返回值形状与 `api.fileIO.pick` 的上传来源一致。
   */
  const pickLegacyFile = () =>
    new Promise((resolve) => {
      const input = doc.createElement('input')
      input.type = 'file'
      input.accept = '.dxf,.dwg'
      input.dataset.role = 'file'
      input.className = 'bio-axes-import-fallback-file'
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        try {
          input.remove?.()
        } catch {
          // 摘不下来不影响结果。
        }
        resolve(value)
      }
      input.addEventListener('change', () => {
        const file = input.files?.[0] ?? null
        if (file === null) {
          finish(null)
          return
        }
        void (async () => {
          try {
            finish({
              kind: 'upload',
              name: file.name,
              bytes: new Uint8Array(await file.arrayBuffer()),
            })
          } catch {
            finish(null)
          }
        })()
      })
      input.addEventListener('cancel', () => finish(null))
      doc.body.append(input)
      input.click?.()
    })

  /** 选来源：新宿主走 `api.fileIO.pick`（上传 / 本机路径双模），旧宿主回落。 */
  const pickSource = async () => {
    const fileIO = api?.fileIO
    if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.pick === 'function') {
      try {
        return await fileIO.pick({
          accept: '.dxf,.dwg',
          title: t('struct.axesImport.title'),
          allowPath: true,
        })
      } catch (error) {
        setStatus(
          t('struct.axesImport.parseFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return undefined
      }
    }
    return pickLegacyFile()
  }

  /** 选好来源 → scan（上传走原始字节，本机路径走 `{source}` JSON）。 */
  const loadSource = async (picked) => {
    if (picked === null || picked === undefined) return
    const source = axesImportSourceOf(picked)
    if (source === null) {
      setStatus(t('struct.axesImport.noFile'), 'error')
      return
    }
    state.source = source
    state.scan = null
    details.hidden = true
    setError(null)
    info.textContent = source.name
    setStatus(t('struct.axesImport.parsing'))
    if (importButton !== null) importButton.disabled = true
    const result =
      source.mode === 'path'
        ? await requestAxesImportScan({ source: source.source, fetchImpl })
        : await requestAxesImportScan({ name: source.name, bytes: source.bytes, fetchImpl })
    if (!result.ok) {
      setStatus(t('struct.axesImport.parseFailed', { message: result.message }), 'error')
      setError(result.message)
      return
    }
    renderScan(result.body)
  }

  pickButton.addEventListener('click', () => {
    if (state.busy) return
    pickButton.disabled = true
    void (async () => {
      try {
        await loadSource(await pickSource())
      } finally {
        pickButton.disabled = false
      }
    })()
  })
  unitInput.addEventListener('input', () => {
    if (state.scan !== null) updatePreview()
  })

  // ── 页脚：取消 / 导入 ────────────────────────────────────────────
  cancelButton = element(doc, 'button', undefined, t('dialog.cancel') ?? t('struct.auto.d1374e017e'))
  cancelButton.type = 'button'
  cancelButton.dataset.action = 'cancel'
  cancelButton.addEventListener('click', () => handle.close())
  importButton = element(doc, 'button', 'is-primary', t('struct.axesImport.confirm'))
  importButton.type = 'button'
  importButton.dataset.action = 'import'
  importButton.disabled = true
  if (typeof handle.footer?.append === 'function') {
    handle.footer.append(cancelButton, importButton)
  } else if (typeof handle.body?.append === 'function') {
    // 旧宿主没有 footer 时退回正文底部（句柄契约里 footer 应恒在；防御而已）。
    handle.body.append(cancelButton, importButton)
  }

  /** 确认导入：重新提交来源，服务端重新解析/过滤。 */
  const applyImport = async () => {
    if (state.busy) return
    if (state.scan === null || state.source === null) {
      setStatus(t('struct.axesImport.noImport'), 'error')
      return
    }
    const built = buildImportOptions({
      layers: selectedLayers(),
      kinds: selectedKinds(),
      unitScaleText: typeof unitInput.value === 'string' ? unitInput.value : '',
    })
    if (!built.ok) {
      setStatus(built.message, 'error')
      setError(built.message)
      return
    }
    state.busy = true
    importButton.disabled = true
    cancelButton.disabled = true
    setStatus(t('struct.axesImport.importing'))
    if (typeof handle.setBusy === 'function') handle.setBusy(true, t('struct.axesImport.importing'))
    try {
      const result =
        state.source.mode === 'path'
          ? await requestAxesImportApply({
              source: state.source.source,
              options: built.options,
              fetchImpl,
            })
          : await requestAxesImportApply({
              name: state.source.name,
              bytes: state.source.bytes,
              options: built.options,
              fetchImpl,
            })
      if (!result.ok) {
        setStatus(t('struct.axesImport.failed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      state.applied = true
      const created = Number.isFinite(result.body.created) ? result.body.created : 0
      const skipped = Number.isFinite(result.body.skipped?.total) ? result.body.skipped.total : 0
      // 刷新 /api/struct/state：store 会把 axesGeometry 一起换掉，视口叠加层
      // 在下一帧就出现（不另造一条刷新通道）。
      let refreshFailed = null
      if (refresh !== null) {
        try {
          await refresh()
        } catch (error) {
          refreshFailed = error instanceof Error ? error.message : String(error)
        }
      }
      const message = t('struct.axesImport.done', { created, skipped })
      setStatus(message)
      notify(refreshFailed === null ? message : `${message}；${t('struct.axesImport.noStore')}`,
        refreshFailed === null ? 'info' : 'warn')
      handle.close()
    } finally {
      state.busy = false
      importButton.disabled = state.scan === null
      cancelButton.disabled = false
      if (typeof handle.setBusy === 'function') handle.setBusy(false)
    }
  }

  importButton.addEventListener('click', () => {
    void applyImport()
  })
  if (typeof handle.setOnSubmit === 'function') {
    handle.setOnSubmit(() => {
      void applyImport()
    })
  }
  if (typeof handle.focusInitial === 'function') handle.focusInitial()
  return handle
}
