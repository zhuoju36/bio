/**
 * **结构参照**的导入对话框与参照管理对话框。
 *
 * 与「导入轴网」同一套 façade：`api.openDialogShell` / `api.openDialog` 建窗，
 * 文件选择走 `api.fileIO.pick()`（上传 / 本机路径双模），没有 `api.fileIO`
 * 时回落成自己的隐藏 `<input type=file>`（仅上传，绑定模式可用）。
 *
 * 参照是**只读显示层**：这里看不到结构文档、也不写结构文档；导入成功后只
 * 调注入的 `refresh()` 重读参照清单 / 几何，视口叠加层下一帧跟着变。
 *
 * 纯函数（选项构造 / 数字解析 / 警告摘要）与 DOM 交互拆开：Node 单测直接
 * import 本文件，用 stub document 跑导入 / 显隐 / 删除的请求体。
 */

import { t } from './i18n.js'
import { DEFAULT_REFERENCE_COLOR } from './references-overlay.js'
import {
  referenceSourceName,
  referenceSourcePayload,
  requestReferenceDelete,
  requestReferenceImport,
  requestReferenceReload,
  requestReferenceScan,
  requestReferencesList,
  requestReferenceUpdate,
} from './references-api.js'

/** 导入参照对话框 id。 */
export const REFERENCE_IMPORT_DIALOG_ID = 'struct.references-import'

/** 参照管理对话框 id。 */
export const REFERENCE_MANAGE_DIALOG_ID = 'struct.references-manage'

/** 默认参照颜色（与服务端 / overlay 同值）。 */
export const REFERENCE_DEFAULT_COLOR = DEFAULT_REFERENCE_COLOR

/**
 * 对话框样式：全部 `--bio-*` token（与「导入轴网」同一注入方式）。
 */
export const REFERENCE_STYLES = `
.bio-references {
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
.bio-references [hidden] { display: none !important; }
.bio-references-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}
.bio-references-label {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-2);
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-references-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--bio-space-3);
}
.bio-references fieldset {
  margin: 0;
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-sm);
}
.bio-references input[type='text'],
.bio-references input[type='number'] {
  min-width: 0;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}
.bio-references-fallback-file {
  position: fixed;
  left: -9999px;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.bio-references-status,
.bio-references-error {
  margin: 0;
  white-space: pre-wrap;
}
.bio-references-status[data-tone='error'],
.bio-references-error {
  color: var(--bio-danger);
}
.bio-references-list {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-height: 0;
  overflow: auto;
}
.bio-references-preview {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-height: 0;
}
.bio-references-item {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
}
.bio-references-item-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
}
.bio-references-item-head .bio-references-item-meta {
  flex: 1 1 220px;
}
.bio-references-fields {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
}
.bio-references-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.bio-references-item-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-references-item-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-references-item-warning {
  color: var(--bio-warn);
}
.bio-references-banner {
  margin: 0;
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
`

/* ─────────────────────────── 纯函数 ─────────────────────────── */

/** 非空数字输入 → 有限数；空串 / 非数 → null。 */
export function parseReferenceNumberInput(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

/**
 * 原点输入 "x,y,z"（也接受空白分隔）→ `[x,y,z]`；空串 = 不设置。
 *
 * @returns {{ok:true, value: [number,number,number]|null} | {ok:false}}
 */
export function parseReferenceOriginInput(text) {
  if (typeof text !== 'string') return { ok: false }
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, value: null }
  const parts = trimmed.split(/[\s,，]+/u).filter((part) => part !== '')
  if (parts.length !== 3) return { ok: false }
  const values = parts.map((part) => Number(part))
  if (!values.every((value) => Number.isFinite(value))) return { ok: false }
  return { ok: true, value: [values[0], values[1], values[2]] }
}

/**
 * 构造 `POST /api/struct/references/import` 的 options。
 *
 * UI 旋转输入是**度**（逆时针，绕世界 Z 轴），服务端契约是弧度；换算只在
 * 这里发生一次。空字段不发送（服务端按缺省 / `$INSUNITS` 处理）。
 *
 * @param {{ name?: string, unitScaleText?: string, originText?: string,
 *   rotationText?: string, color?: string, colorMode?: 'layer'|'custom',
 *   visible?: boolean, layers?: string[] }} state
 * @returns {{ok:true, options:object} | {ok:false, message:string}}
 */
export function buildReferenceImportOptions(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const options = {}
  if (typeof source.name === 'string' && source.name.trim() !== '') {
    options.name = source.name.trim()
  }
  if (source.visible === false) options.visible = false
  if (Array.isArray(source.layers)) {
    const layers = []
    const seen = new Set()
    for (const item of source.layers) {
      if (typeof item !== 'string' || item.trim() === '') continue
      const name = item.trim()
      if (seen.has(name)) continue
      seen.add(name)
      layers.push(name)
    }
    if (layers.length === 0) {
      return { ok: false, message: t('struct.references.layersRequired') }
    }
    options.layers = layers
  }
  if (typeof source.unitScaleText === 'string' && source.unitScaleText.trim() !== '') {
    const unitScale = parseReferenceNumberInput(source.unitScaleText)
    if (unitScale === null || !(unitScale > 0)) {
      return { ok: false, message: t('struct.references.invalidUnit') }
    }
    options.unitScale = unitScale
  }
  const origin = parseReferenceOriginInput(source.originText ?? '')
  if (origin.ok !== true) {
    return { ok: false, message: t('struct.references.invalidOrigin') }
  }
  if (origin.value !== null) options.origin = origin.value
  if (typeof source.rotationText === 'string' && source.rotationText.trim() !== '') {
    const degrees = parseReferenceNumberInput(source.rotationText)
    if (degrees === null) {
      return { ok: false, message: t('struct.references.invalidRotation') }
    }
    options.rotation = (degrees * Math.PI) / 180
  }
  if (typeof source.color === 'string' && source.color.trim() !== '') {
    if (!/^#[0-9a-fA-F]{6}$/u.test(source.color.trim())) {
      return { ok: false, message: t('struct.references.invalidColor') }
    }
    options.color = source.color.trim()
  }
  if (typeof source.colorMode === 'string') {
    if (source.colorMode !== 'layer' && source.colorMode !== 'custom') {
      return { ok: false, message: t('struct.references.invalidColorMode') }
    }
    options.colorMode = source.colorMode
  }
  return { ok: true, options }
}

/**
 * 扫描预览 + 当前勾选 → 将导入的统计（与进度提示 / 禁用逻辑一致）。
 *
 * @param {object|null} scan 服务端 scan body
 * @param {Iterable<string>} [selectedLayers] 缺省 = 全部图层
 */
export function summarizeReferenceScan(scan, selectedLayers) {
  const layers = Array.isArray(scan?.layers) ? scan.layers : []
  const selected =
    selectedLayers === undefined || selectedLayers === null ? null : new Set(selectedLayers)
  let layerCount = 0
  let segmentCount = 0
  let textCount = 0
  let entityCount = 0
  for (const layer of layers) {
    if (selected !== null && !selected.has(layer?.name)) continue
    layerCount += 1
    if (Number.isFinite(layer.segmentCount)) segmentCount += layer.segmentCount
    if (Number.isFinite(layer.textCount)) textCount += layer.textCount
    if (Number.isFinite(layer.entityCount)) entityCount += layer.entityCount
  }
  return { layerCount, segmentCount, textCount, entityCount }
}

/**
 * 管理器「变换」表单 → PATCH 的 unitScale / origin / rotation（度→弧度）。
 */
export function buildReferenceTransformPatch(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const patch = {}
  if (typeof source.unitScaleText === 'string' && source.unitScaleText.trim() !== '') {
    const unitScale = parseReferenceNumberInput(source.unitScaleText)
    if (unitScale === null || !(unitScale > 0)) {
      return { ok: false, message: t('struct.references.invalidUnit') }
    }
    patch.unitScale = unitScale
  }
  const origin = parseReferenceOriginInput(source.originText ?? '')
  if (origin.ok !== true) {
    return { ok: false, message: t('struct.references.invalidOrigin') }
  }
  if (origin.value !== null) patch.origin = origin.value
  if (typeof source.rotationText === 'string' && source.rotationText.trim() !== '') {
    const degrees = parseReferenceNumberInput(source.rotationText)
    if (degrees === null) {
      return { ok: false, message: t('struct.references.invalidRotation') }
    }
    patch.rotation = (degrees * Math.PI) / 180
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, message: t('struct.references.transformEmpty') }
  }
  return { ok: true, patch }
}

/** 告警摘要：最多列前 3 条，其余用数量收尾（用于导入成功后的通知）。 */
export function summarizeReferenceWarnings(warnings, max = 3) {
  if (!Array.isArray(warnings) || warnings.length === 0) return ''
  const items = warnings.filter((warning) => typeof warning === 'string' && warning.trim() !== '')
  if (items.length === 0) return ''
  const limit = Number.isInteger(max) && max > 0 ? max : 3
  const shown = items.slice(0, limit).join('；')
  return items.length > limit ? t('struct.auto.4a1bd30f1a', { p0: shown, p1: items.length }) : shown
}

/* ─────────────────────────── DOM 小工具 ─────────────────────────── */

function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function createRoot(doc) {
  const root = element(doc, 'div', 'bio-references')
  return root
}

/** 文件选择：新宿主 `api.fileIO.pick`；旧宿主隐藏 input（仅上传）。 */
async function pickReferenceSource(api, doc, options) {
  const fileIO = api?.fileIO
  if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.pick === 'function') {
    return fileIO.pick({
      accept: '.dxf,.dwg',
      title: options.title,
      allowPath: true,
    })
  }
  return new Promise((resolve) => {
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = '.dxf,.dwg'
    input.className = 'bio-references-fallback-file'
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
}

/* ─────────────────────────── 导入对话框 ─────────────────────────── */

/**
 * 打开「导入参照」对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialogShell` / `openDialog` 必需）
 * @param {{
 *   store?: object | null,
 *   notify?: (message: string, tone?: string) => void,
 *   refresh?: (() => Promise<unknown> | unknown) | null,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {object | null} 对话框句柄；宿主没有对话框能力时 null
 */
export function openReferenceImportDialog(api, options = {}) {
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
      : source.store !== null &&
          typeof source.store === 'object' &&
          typeof source.store.refreshReferences === 'function'
        ? () => source.store.refreshReferences()
        : null
  const workspaceOf = () => {
    const store = source.store
    return store !== null && typeof store === 'object' && typeof store.workspaceId === 'string'
      ? store.workspaceId
      : ''
  }

  const handle = canOpenShell
    ? api.openDialogShell({
        id: REFERENCE_IMPORT_DIALOG_ID,
        title: t('struct.references.importTitle'),
        description: t('struct.references.importDescription'),
        size: 'large',
      })
    : api.openDialog({
        id: REFERENCE_IMPORT_DIALOG_ID,
        title: t('struct.references.importTitle'),
        width: 720,
        height: 540,
      })
  const doc = handle?.body?.ownerDocument ?? handle?.root?.ownerDocument
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return handle

  const state = {
    mode: 'link',
    source: null,
    scan: null,
    selectedLayers: new Set(),
    busy: false,
    scanning: false,
    applied: false,
  }
  let importButton = null
  let cancelButton = null
  let pickButton = null
  let modeLinkInput = null
  let modeBindInput = null

  const root = createRoot(doc)
  const status = element(doc, 'p', 'bio-references-status')
  status.dataset.role = 'status'
  status.setAttribute('role', 'status')

  /* 来源模式 */
  const modeRow = element(doc, 'div', 'bio-references-row')
  const modeLabel = element(doc, 'span', 'bio-references-label', t('struct.references.mode'))
  const modeFieldset = element(doc, 'fieldset')
  const modeLegend = element(doc, 'legend', undefined, t('struct.references.mode'))
  const linkLabel = element(doc, 'label', 'bio-references-label')
  modeLinkInput = doc.createElement('input')
  modeLinkInput.type = 'radio'
  modeLinkInput.name = 'struct-reference-mode'
  modeLinkInput.value = 'link'
  modeLinkInput.checked = true
  modeLinkInput.dataset.role = 'mode-link'
  linkLabel.append(modeLinkInput, element(doc, 'span', undefined, t('struct.references.modeLink')))
  const bindLabel = element(doc, 'label', 'bio-references-label')
  modeBindInput = doc.createElement('input')
  modeBindInput.type = 'radio'
  modeBindInput.name = 'struct-reference-mode'
  modeBindInput.value = 'bind'
  modeBindInput.dataset.role = 'mode-bind'
  bindLabel.append(modeBindInput, element(doc, 'span', undefined, t('struct.references.modeBind')))
  modeFieldset.append(modeLegend, linkLabel, bindLabel)
  modeRow.append(modeLabel, modeFieldset)

  /* 文件选择 */
  const fileRow = element(doc, 'div', 'bio-references-row')
  const fileLabel = element(doc, 'span', 'bio-references-label', t('struct.references.file'))
  pickButton = element(doc, 'button', undefined, t('struct.references.choose'))
  pickButton.type = 'button'
  pickButton.dataset.role = 'pick'
  fileLabel.append(pickButton)
  const fileInfo = element(doc, 'span', 'bio-references-label')
  fileInfo.dataset.role = 'file-info'
  fileRow.append(fileLabel, fileInfo)

  /* 选项 */
  const grid = element(doc, 'div', 'bio-references-grid')
  const nameLabel = element(doc, 'label', 'bio-references-label', t('struct.references.name'))
  const nameInput = doc.createElement('input')
  nameInput.type = 'text'
  nameInput.dataset.role = 'name'
  nameLabel.append(nameInput)
  const unitLabel = element(doc, 'label', 'bio-references-label', t('struct.references.unitScale'))
  const unitInput = doc.createElement('input')
  unitInput.type = 'number'
  unitInput.step = 'any'
  unitInput.min = '0'
  unitInput.placeholder = t('struct.references.unitScalePlaceholder')
  unitInput.dataset.role = 'unit-scale'
  unitLabel.append(unitInput)
  const originLabel = element(doc, 'label', 'bio-references-label', t('struct.references.origin'))
  const originInput = doc.createElement('input')
  originInput.type = 'text'
  originInput.value = '0,0,0'
  originInput.placeholder = '0,0,0'
  originInput.dataset.role = 'origin'
  originLabel.append(originInput)
  const rotationLabel = element(doc, 'label', 'bio-references-label', t('struct.references.rotation'))
  const rotationInput = doc.createElement('input')
  rotationInput.type = 'number'
  rotationInput.step = 'any'
  rotationInput.value = '0'
  rotationInput.dataset.role = 'rotation'
  rotationLabel.append(rotationInput)
  const colorLabel = element(doc, 'label', 'bio-references-label', t('struct.references.color'))
  const colorInput = doc.createElement('input')
  colorInput.type = 'color'
  colorInput.value = REFERENCE_DEFAULT_COLOR
  colorInput.dataset.role = 'color'
  colorLabel.append(colorInput)
  const colorModeLabel = element(doc, 'label', 'bio-references-label')
  const colorModeInput = doc.createElement('input')
  colorModeInput.type = 'checkbox'
  colorModeInput.checked = true
  colorModeInput.dataset.role = 'color-mode'
  colorModeLabel.append(
    colorModeInput,
    element(doc, 'span', undefined, t('struct.references.layerColorMode')),
  )
  // 用户主动选颜色时自动切到自定义色；否则「按图层颜色」会让选色看起来无效。
  colorInput.addEventListener('change', () => {
    colorModeInput.checked = false
  })
  const visibleLabel = element(doc, 'label', 'bio-references-label')
  const visibleInput = doc.createElement('input')
  visibleInput.type = 'checkbox'
  visibleInput.checked = true
  visibleInput.dataset.role = 'visible'
  visibleLabel.append(visibleInput, element(doc, 'span', undefined, t('struct.references.visible')))
  grid.append(
    nameLabel,
    unitLabel,
    originLabel,
    rotationLabel,
    colorLabel,
    colorModeLabel,
    visibleLabel,
  )

  /* 扫描预览（选择文件后先解析；确认导入前必须成功） */
  const preview = element(doc, 'div', 'bio-references-preview')
  preview.dataset.role = 'preview'
  preview.hidden = true
  const scanInfo = element(doc, 'p', 'bio-references-label')
  scanInfo.dataset.role = 'scan-info'
  const scanUnit = element(doc, 'p', 'bio-references-label')
  scanUnit.dataset.role = 'scan-unit'
  const scanKinds = element(doc, 'p', 'bio-references-label')
  scanKinds.dataset.role = 'scan-kinds'
  const layerSet = element(doc, 'fieldset')
  const layerLegend = element(doc, 'legend', undefined, t('struct.references.layers'))
  const layerList = element(doc, 'div', 'bio-references-list')
  layerList.dataset.role = 'layer-list'
  layerSet.append(layerLegend, layerList)
  const scanWarnings = element(doc, 'p', 'bio-references-item-warning')
  scanWarnings.dataset.role = 'scan-warnings'
  const scanSummary = element(doc, 'p', 'bio-references-status')
  scanSummary.dataset.role = 'scan-summary'
  preview.append(scanInfo, scanUnit, scanKinds, layerSet, scanWarnings, scanSummary)

  root.append(modeRow, fileRow, grid, preview, status)
  if (typeof handle.body?.append === 'function') handle.body.append(root)

  const setStatus = (message, tone) => {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }
  const setError = (message) => {
    if (typeof handle.setError === 'function') handle.setError(message)
  }

  const updateButtons = () => {
    if (importButton !== null) {
      const selectedSummary =
        state.scan === null ? null : summarizeReferenceScan(state.scan, state.selectedLayers)
      const hasGeometry =
        selectedSummary !== null &&
        selectedSummary.segmentCount + selectedSummary.textCount > 0
      importButton.disabled =
        state.busy ||
        state.scanning ||
        state.source === null ||
        state.scan === null ||
        state.selectedLayers.size === 0 ||
        !hasGeometry
    }
    if (cancelButton !== null) cancelButton.disabled = state.busy
    if (pickButton !== null) pickButton.disabled = state.busy || state.scanning
  }

  const applyMode = () => {
    state.mode = modeBindInput !== null && modeBindInput.checked === true ? 'bind' : 'link'
    state.source = null
    state.scan = null
    state.selectedLayers = new Set()
    if (fileInfo !== null) fileInfo.textContent = ''
    if (preview !== null) preview.hidden = true
    if (layerList !== null) layerList.replaceChildren()
    setError(null)
    setStatus(
      state.mode === 'link' ? t('struct.references.modeLinkHint') : t('struct.references.modeBindHint'),
      'info',
    )
    updateButtons()
  }
  modeLinkInput.addEventListener('change', applyMode)
  modeBindInput.addEventListener('change', applyMode)

  const refreshScanSummary = () => {
    if (state.scan === null) {
      scanSummary.textContent = ''
      return
    }
    const summary = summarizeReferenceScan(state.scan, state.selectedLayers)
    scanSummary.textContent = t('struct.references.scanSummary', {
      layers: summary.layerCount,
      segments: summary.segmentCount,
      texts: summary.textCount,
    })
    updateButtons()
  }

  const renderScan = (body) => {
    state.scan = body
    const layers = Array.isArray(body?.layers) ? body.layers : []
    state.selectedLayers = new Set(layers.map((layer) => String(layer.name)))
    const file = body?.file ?? {}
    scanInfo.textContent = t('struct.references.scanInfo', {
      format: String(file.format ?? '').toUpperCase(),
      entities: Number.isFinite(file.entityCount) ? file.entityCount : 0,
      segments: Number.isFinite(body?.segmentCount) ? body.segmentCount : 0,
      texts: Number.isFinite(body?.textCount) ? body.textCount : 0,
    })
    const suggestion = file.unitScaleSuggestion
    scanUnit.textContent =
      typeof suggestion === 'number' && Number.isFinite(suggestion) && suggestion > 0
        ? t('struct.references.scanUnit', {
            scale: suggestion,
          })
        : t('struct.references.scanUnitMissing')
    const kinds = body?.kinds ?? {}
    const kindDetail = Object.entries(kinds)
      .filter(([, count]) => Number.isFinite(count) && count > 0)
      .map(([kind, count]) => `${kind} ${count}`)
      .join('、')
    scanKinds.textContent =
      kindDetail === '' ? '' : t('struct.references.scanKinds', { detail: kindDetail })
    scanKinds.hidden = kindDetail === ''

    layerList.replaceChildren()
    for (const layer of layers) {
      const label = element(doc, 'label', 'bio-references-label')
      const check = doc.createElement('input')
      check.type = 'checkbox'
      check.checked = true
      check.dataset.layer = String(layer.name)
      check.dataset.role = 'layer-toggle'
      const name = element(doc, 'span', undefined, String(layer.name))
      const detail = element(
        doc,
        'small',
        undefined,
        t('struct.references.layerSummary', {
          entities: Number.isFinite(layer.entityCount) ? layer.entityCount : 0,
          segments: Number.isFinite(layer.segmentCount) ? layer.segmentCount : 0,
          texts: Number.isFinite(layer.textCount) ? layer.textCount : 0,
        }),
      )
      label.append(check, name, detail)
      check.addEventListener('change', () => {
        if (check.checked) state.selectedLayers.add(String(layer.name))
        else state.selectedLayers.delete(String(layer.name))
        refreshScanSummary()
      })
      layerList.append(label)
    }
    const warnings = Array.isArray(body?.warnings) ? body.warnings : []
    scanWarnings.textContent = warnings.join('\n')
    scanWarnings.hidden = warnings.length === 0
    preview.hidden = false
    refreshScanSummary()
  }

  const loadPickedSource = async (picked) => {
    if (picked === null || picked === undefined) return
    const payload = referenceSourcePayload(picked)
    if (payload === null) {
      setStatus(t('struct.references.noFile'), 'error')
      return
    }
    if (state.mode === 'link' && payload.kind !== 'path') {
      state.source = null
      fileInfo.textContent = ''
      setStatus(t('struct.references.linkNeedsPath'), 'error')
      setError(t('struct.references.linkNeedsPath'))
      updateButtons()
      return
    }
    state.source = payload
    state.scan = null
    state.selectedLayers = new Set()
    fileInfo.textContent = referenceSourceName(picked)
    preview.hidden = true
    layerList.replaceChildren()
    setError(null)
    setStatus(t('struct.references.scanning'))
    state.scanning = true
    updateButtons()
    try {
      const result = await requestReferenceScan({ source: payload, fetchImpl })
      // 扫描期间切了模式 / 重新选了文件：旧结果不能覆盖新状态。
      if (state.source !== payload) return
      if (!result.ok) {
        state.scan = null
        setStatus(t('struct.references.scanFailed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      renderScan(result.body)
      setStatus('')
    } finally {
      state.scanning = false
      updateButtons()
    }
  }

  pickButton.addEventListener('click', () => {
    if (state.busy) return
    pickButton.disabled = true
    void (async () => {
      try {
        const picked = await pickReferenceSource(api, doc, {
          title: t('struct.references.importTitle'),
        })
        await loadPickedSource(picked)
      } catch (error) {
        setStatus(
          t('struct.references.pickFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
      } finally {
        if (pickButton !== null) pickButton.disabled = state.busy || state.scanning
      }
    })()
  })
  applyMode()

  /* 页脚 */
  cancelButton = element(doc, 'button', undefined, t('dialog.cancel') ?? t('struct.auto.d1374e017e'))
  cancelButton.type = 'button'
  cancelButton.dataset.action = 'cancel'
  cancelButton.addEventListener('click', () => handle.close())
  importButton = element(doc, 'button', 'is-primary', t('struct.references.confirm'))
  importButton.type = 'button'
  importButton.dataset.action = 'import'
  importButton.disabled = true
  if (typeof handle.footer?.append === 'function') {
    handle.footer.append(cancelButton, importButton)
  } else if (typeof handle.body?.append === 'function') {
    handle.body.append(cancelButton, importButton)
  }

  const applyImport = async () => {
    if (state.busy) return
    if (state.source === null) {
      setStatus(t('struct.references.noSource'), 'error')
      return
    }
    if (state.scan === null) {
      setStatus(t('struct.references.noScan'), 'error')
      return
    }
    const workspace = workspaceOf()
    if (workspace === '') {
      setStatus(t('struct.references.disabled.noWorkspace'), 'error')
      setError(t('struct.references.disabled.noWorkspace'))
      return
    }
    const built = buildReferenceImportOptions({
      name: typeof nameInput.value === 'string' ? nameInput.value : '',
      unitScaleText: typeof unitInput.value === 'string' ? unitInput.value : '',
      originText: typeof originInput.value === 'string' ? originInput.value : '',
      rotationText: typeof rotationInput.value === 'string' ? rotationInput.value : '',
      color: typeof colorInput.value === 'string' ? colorInput.value : '',
      colorMode: colorModeInput.checked !== false ? 'layer' : 'custom',
      layers: [...state.selectedLayers],
      visible: visibleInput.checked !== false,
    })
    if (!built.ok) {
      setStatus(built.message, 'error')
      setError(built.message)
      return
    }
    state.busy = true
    updateButtons()
    setStatus(t('struct.references.importing'))
    if (typeof handle.setBusy === 'function') {
      handle.setBusy(true, t('struct.references.importing'))
    }
    try {
      const result = await requestReferenceImport({
        workspace,
        mode: state.mode,
        source: state.source,
        options: built.options,
        fetchImpl,
      })
      if (!result.ok) {
        setStatus(t('struct.references.failed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      state.applied = true
      const body = result.body ?? {}
      let refreshFailed = null
      if (refresh !== null) {
        try {
          await refresh()
        } catch (error) {
          refreshFailed = error instanceof Error ? error.message : String(error)
        }
      }
      const successText = t('struct.references.imported', {
        name: String(body.reference?.name ?? ''),
        segments: Number.isFinite(body.segmentCount) ? body.segmentCount : 0,
      })
      setStatus(successText)
      notify(successText, 'info')
      const warnings = Array.isArray(body.warnings) ? body.warnings : []
      if (warnings.length > 0) {
        notify(
          t('struct.references.importWarnings', {
            count: warnings.length,
            detail: summarizeReferenceWarnings(warnings),
          }),
          'warn',
        )
      }
      if (refreshFailed !== null) {
        notify(t('struct.references.refreshFailed', { message: refreshFailed }), 'warn')
      }
      handle.close()
    } finally {
      state.busy = false
      updateButtons()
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

/* ─────────────────────────── 参照管理对话框 ─────────────────────────── */

/**
 * 打开「参照管理」对话框（列表 / 显隐 / 颜色 / 删除 / 缺失状态）。
 *
 * @param {object} api 客户端插件 facade
 * @param {{
 *   store?: object | null,
 *   notify?: (message: string, tone?: string) => void,
 *   refresh?: (() => Promise<unknown> | unknown) | null,
 *   confirm?: ((options: object) => Promise<boolean> | boolean) | null,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {object | null}
 */
export function openReferenceManagerDialog(api, options = {}) {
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
      : source.store !== null &&
          typeof source.store === 'object' &&
          typeof source.store.refreshReferences === 'function'
        ? () => source.store.refreshReferences()
        : null
  const confirm =
    typeof source.confirm === 'function'
      ? source.confirm
      : typeof api?.ui?.confirm === 'function'
        ? (dialogOptions) => api.ui.confirm(dialogOptions)
        : typeof api?.confirm === 'function'
          ? (dialogOptions) =>
              api.confirm(
                typeof dialogOptions === 'string' ? dialogOptions : dialogOptions.message,
              )
          : null
  const workspaceOf = () => {
    const store = source.store
    return store !== null && typeof store === 'object' && typeof store.workspaceId === 'string'
      ? store.workspaceId
      : ''
  }

  const handle = canOpenShell
    ? api.openDialogShell({
        id: REFERENCE_MANAGE_DIALOG_ID,
        title: t('struct.references.manageTitle'),
        description: t('struct.references.manageDescription'),
        size: 'large',
      })
    : api.openDialog({
        id: REFERENCE_MANAGE_DIALOG_ID,
        title: t('struct.references.manageTitle'),
        width: 820,
        height: 600,
      })
  const doc = handle?.body?.ownerDocument ?? handle?.root?.ownerDocument
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return handle

  const state = {
    references: [],
    persistent: true,
    busy: false,
  }
  const root = createRoot(doc)
  const banner = element(doc, 'p', 'bio-references-banner')
  banner.dataset.role = 'persistent'
  banner.hidden = true
  const status = element(doc, 'p', 'bio-references-status')
  status.dataset.role = 'status'
  status.setAttribute('role', 'status')
  const error = element(doc, 'p', 'bio-references-error')
  error.dataset.role = 'error'
  error.hidden = true
  const list = element(doc, 'div', 'bio-references-list')
  list.dataset.role = 'list'
  root.append(banner, status, error, list)
  if (typeof handle.body?.append === 'function') handle.body.append(root)

  let reloadButton = null
  let closeButton = null
  const updateButtons = () => {
    if (reloadButton !== null) reloadButton.disabled = state.busy
    if (closeButton !== null) closeButton.disabled = state.busy
  }
  const setStatus = (message, tone) => {
    status.textContent = message
    status.dataset.tone = tone ?? ''
  }
  const setError = (message) => {
    error.textContent = message ?? ''
    error.hidden = message === null || message === undefined || message === ''
    if (typeof handle.setError === 'function') handle.setError(message ?? null)
  }

  const geometryById = () => {
    const map = new Map()
    const geometries = source.store?.referencesGeometry
    if (!Array.isArray(geometries)) return map
    for (const geometry of geometries) {
      if (geometry !== null && typeof geometry === 'object' && typeof geometry.id === 'string') {
        map.set(geometry.id, geometry)
      }
    }
    return map
  }

  const callRefresh = async () => {
    if (refresh === null) return null
    try {
      await refresh()
      return null
    } catch (caught) {
      return caught instanceof Error ? caught.message : String(caught)
    }
  }

  const colorModeOf = (item) => {
    if (item.colorMode === 'custom') return 'custom'
    if (item.colorMode === 'layer') return 'layer'
    return String(item.color ?? '').toLowerCase() === REFERENCE_DEFAULT_COLOR.toLowerCase()
      ? 'layer'
      : 'custom'
  }

  /**
   * 图层候选项：sidecar 的 availableLayers 优先；旧记录没存时用几何结果里
   * 的最新可用图层；再退到已选图层 / 已渲染图层。
   */
  const availableLayersOf = (item, geometry) => {
    const candidates = []
    if (Array.isArray(item.availableLayers) && item.availableLayers.length > 0) {
      candidates.push(...item.availableLayers)
    } else if (
      geometry !== null &&
      geometry !== undefined &&
      Array.isArray(geometry.availableLayers) &&
      geometry.availableLayers.length > 0
    ) {
      candidates.push(...geometry.availableLayers)
    } else if (Array.isArray(item.layers)) {
      candidates.push(...item.layers)
    } else if (geometry !== null && geometry !== undefined && Array.isArray(geometry.layers)) {
      candidates.push(...geometry.layers.map((layer) => layer?.name))
    }
    const names = []
    const seen = new Set()
    for (const name of candidates) {
      if (typeof name !== 'string' || name === '' || seen.has(name)) continue
      seen.add(name)
      names.push(name)
    }
    return names
  }

  const render = () => {
    list.replaceChildren()
    banner.hidden = state.persistent !== false
    banner.textContent = state.persistent === false ? t('struct.references.sessionOnlyBanner') : ''
    if (state.references.length === 0) {
      list.append(element(doc, 'p', 'bio-references-label', t('struct.references.empty')))
      return
    }
    const geometryMap = geometryById()
    for (const item of state.references) {
      const row = element(doc, 'div', 'bio-references-item')
      row.dataset.referenceId = String(item.id)
      const head = element(doc, 'div', 'bio-references-item-head')

      const visibleLabel = element(doc, 'label', 'bio-references-label')
      const visibleInput = doc.createElement('input')
      visibleInput.type = 'checkbox'
      visibleInput.checked = item.visible !== false
      visibleInput.dataset.role = 'visible'
      visibleLabel.append(visibleInput)
      visibleLabel.title = t('struct.references.visible')

      const meta = element(doc, 'div', 'bio-references-item-meta')
      meta.append(element(doc, 'span', 'bio-references-item-name', String(item.name ?? item.id)))
      const modeText =
        item.source?.mode === 'bind'
          ? t('struct.references.modeBind')
          : t('struct.references.modeLink')
      meta.append(
        element(
          doc,
          'span',
          undefined,
          `${String(item.format ?? '').toUpperCase()} · ${modeText} · ${item.source?.path ?? ''}`,
        ),
      )
      if (item.exists === false) {
        const missing = element(
          doc,
          'span',
          'bio-references-item-warning',
          `${t('struct.references.missing')}：${item.missingReason ?? ''}`,
        )
        missing.dataset.role = 'missing'
        meta.append(missing)
      }
      if (item.persisted === false) {
        meta.append(
          element(
            doc,
            'span',
            'bio-references-item-warning',
            t('struct.references.sessionOnly'),
          ),
        )
      }
      const geometry = geometryMap.get(item.id)
      if (geometry !== null && geometry !== undefined) {
        if (geometry.status === 'error') {
          const warning = element(
            doc,
            'span',
            'bio-references-item-warning',
            `${t('struct.references.geometryError')}：${geometry.message ?? geometry.code ?? ''}`,
          )
          warning.dataset.role = 'geometry-error'
          meta.append(warning)
        } else if (Array.isArray(geometry.warnings) && geometry.warnings.length > 0) {
          const warning = element(
            doc,
            'span',
            'bio-references-item-warning',
            `${t('struct.references.warnings')}：${summarizeReferenceWarnings(geometry.warnings)}`,
          )
          warning.dataset.role = 'geometry-warnings'
          meta.append(warning)
        }
      }

      const colorMode = colorModeOf(item)
      const colorModeLabel = element(doc, 'label', 'bio-references-label')
      const colorModeInput = doc.createElement('input')
      colorModeInput.type = 'checkbox'
      colorModeInput.checked = colorMode !== 'custom'
      colorModeInput.dataset.role = 'color-mode'
      colorModeInput.title = t('struct.references.layerColorMode')
      colorModeLabel.append(
        colorModeInput,
        element(doc, 'span', undefined, t('struct.references.layerColorMode')),
      )

      const colorInput = doc.createElement('input')
      colorInput.type = 'color'
      colorInput.value = /^#[0-9a-fA-F]{6}$/u.test(String(item.color ?? ''))
        ? String(item.color)
        : REFERENCE_DEFAULT_COLOR
      colorInput.dataset.role = 'color'
      colorInput.title = t('struct.references.color')
      colorInput.addEventListener('change', () => {
        void mutate(item, { color: String(colorInput.value), colorMode: 'custom' }).catch(() => {
          render()
        })
      })
      colorModeInput.addEventListener('change', () => {
        const nextMode = colorModeInput.checked === true ? 'layer' : 'custom'
        const patch =
          nextMode === 'custom'
            ? { colorMode: 'custom', color: String(item.color ?? colorInput.value) }
            : { colorMode: 'layer' }
        void mutate(item, patch).catch(() => {
          colorModeInput.checked = colorMode !== 'custom'
        })
      })

      const reloadItemButton = element(doc, 'button', undefined, t('struct.references.reloadItem'))
      reloadItemButton.type = 'button'
      reloadItemButton.dataset.action = 'reload-item'
      reloadItemButton.addEventListener('click', () => {
        void reloadItem(item)
      })

      const deleteButton = element(doc, 'button', undefined, t('struct.references.delete'))
      deleteButton.type = 'button'
      deleteButton.dataset.action = 'delete'
      deleteButton.addEventListener('click', () => {
        void remove(item)
      })

      head.append(
        visibleLabel,
        meta,
        colorModeLabel,
        colorInput,
        reloadItemButton,
        deleteButton,
      )
      row.append(head)

      visibleInput.addEventListener('change', () => {
        const next = visibleInput.checked === true
        void mutate(item, { visible: next }).catch(() => {
          visibleInput.checked = item.visible !== false
        })
      })

      /* 图层开关（M1）：选中图层持久化到 sidecar；几何只包含所选图层。 */
      const availableLayers = availableLayersOf(item, geometry)
      if (availableLayers.length > 0) {
        const layerFields = element(doc, 'div', 'bio-references-fields')
        layerFields.append(element(doc, 'span', 'bio-references-label', t('struct.references.layers')))
        const selected =
          item.layers === undefined ? new Set(availableLayers) : new Set(item.layers)
        const checks = []
        for (const layerName of availableLayers) {
          const label = element(doc, 'label', 'bio-references-label')
          const check = doc.createElement('input')
          check.type = 'checkbox'
          check.checked = selected.has(layerName)
          check.dataset.role = 'layer-toggle'
          check.dataset.layer = layerName
          label.append(check, element(doc, 'span', undefined, layerName))
          check.addEventListener('change', () => {
            const next = checks
              .filter((entry) => entry.check.checked === true)
              .map((entry) => entry.name)
            if (next.length === 0) {
              check.checked = true
              const message = t('struct.references.layersRequired')
              setStatus(message, 'error')
              setError(message)
              return
            }
            void mutate(item, { layers: next }).catch(() => {
              check.checked = !check.checked
            })
          })
          checks.push({ name: layerName, check })
          layerFields.append(label)
        }
        row.append(layerFields)
      }

      /* 变换编辑（M1）：单位 / 原点 / 旋转；PATCH 后刷新几何即时生效。 */
      const transform = item.transform ?? {}
      const unitScale =
        Number.isFinite(transform.unitScale) && transform.unitScale > 0
          ? transform.unitScale
          : 1
      const origin =
        Array.isArray(transform.origin) && transform.origin.length >= 3
          ? transform.origin.slice(0, 3).join(',')
          : '0,0,0'
      const rotationDeg = Number(
        (((Number.isFinite(transform.rotation) ? transform.rotation : 0) * 180) / Math.PI).toFixed(6),
      )
      const transformFields = element(doc, 'div', 'bio-references-fields')
      const unitLabel = element(doc, 'label', 'bio-references-label', t('struct.references.unitScaleShort'))
      const unitInput = doc.createElement('input')
      unitInput.type = 'number'
      unitInput.step = 'any'
      unitInput.min = '0'
      unitInput.value = String(unitScale)
      unitInput.dataset.role = 'unit-scale'
      unitLabel.append(unitInput)
      const originLabel = element(doc, 'label', 'bio-references-label', t('struct.references.originShort'))
      const originInput = doc.createElement('input')
      originInput.type = 'text'
      originInput.value = origin
      originInput.dataset.role = 'origin'
      originLabel.append(originInput)
      const rotationLabel = element(doc, 'label', 'bio-references-label', t('struct.references.rotationShort'))
      const rotationInput = doc.createElement('input')
      rotationInput.type = 'number'
      rotationInput.step = 'any'
      rotationInput.value = String(rotationDeg)
      rotationInput.dataset.role = 'rotation'
      rotationLabel.append(rotationInput)
      const applyTransformButton = element(
        doc,
        'button',
        undefined,
        t('struct.references.applyTransform'),
      )
      applyTransformButton.type = 'button'
      applyTransformButton.dataset.action = 'apply-transform'
      applyTransformButton.addEventListener('click', () => {
        const built = buildReferenceTransformPatch({
          unitScaleText: unitInput.value,
          originText: originInput.value,
          rotationText: rotationInput.value,
        })
        if (!built.ok) {
          setStatus(built.message, 'error')
          setError(built.message)
          return
        }
        void mutate(item, built.patch).catch(() => {
          render()
        })
      })
      transformFields.append(
        unitLabel,
        originLabel,
        rotationLabel,
        applyTransformButton,
      )
      row.append(transformFields)
      list.append(row)
    }
  }

  const load = async () => {
    const workspace = workspaceOf()
    if (workspace === '') {
      setStatus(t('struct.references.disabled.noWorkspace'), 'error')
      setError(t('struct.references.disabled.noWorkspace'))
      return
    }
    setStatus(t('struct.references.loading'))
    setError(null)
    const result = await requestReferencesList({ workspace, fetchImpl })
    if (!result.ok) {
      state.references = []
      state.persistent = true
      render()
      setStatus(t('struct.references.loadFailed', { message: result.message }), 'error')
      setError(result.message)
      return
    }
    state.references = Array.isArray(result.body.references) ? result.body.references : []
    state.persistent = result.body.persistent !== false
    setStatus('')
    render()
    updateButtons()
  }

  const mutate = async (item, patch) => {
    if (state.busy) throw new Error(t('struct.references.busy'))
    const workspace = workspaceOf()
    if (workspace === '') {
      setStatus(t('struct.references.disabled.noWorkspace'), 'error')
      throw new Error(t('struct.references.disabled.noWorkspace'))
    }
    state.busy = true
    updateButtons()
    setError(null)
    try {
      const result = await requestReferenceUpdate({
        workspace,
        id: item.id,
        patch,
        fetchImpl,
      })
      if (!result.ok) {
        setStatus(t('struct.references.updateFailed', { message: result.message }), 'error')
        setError(result.message)
        throw new Error(result.message)
      }
      const refreshError = await callRefresh()
      await load()
      if (refreshError !== null) {
        setStatus(t('struct.references.refreshFailed', { message: refreshError }), 'warn')
      } else {
        setStatus(t('struct.references.updated'))
      }
      return result.body
    } finally {
      state.busy = false
      updateButtons()
    }
  }

  /**
   * 重新解析单个参照（M1：外部文件更新 / 缺失后恢复）。
   *
   * 文件缺失或解析失败时服务端在 `geometry.status:'error'` 里明确返回；
   * 这里把原因显示到状态栏并通知，不伪装成加载成功。
   */
  const reloadItem = async (item) => {
    if (state.busy) return
    const workspace = workspaceOf()
    if (workspace === '') {
      setStatus(t('struct.references.disabled.noWorkspace'), 'error')
      return
    }
    state.busy = true
    updateButtons()
    setError(null)
    setStatus(t('struct.references.reloading'))
    try {
      const result = await requestReferenceReload({
        workspace,
        id: item.id,
        fetchImpl,
      })
      if (!result.ok) {
        setStatus(t('struct.references.reloadFailed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      const geometry = result.body?.geometry
      const refreshError = await callRefresh()
      await load()
      const ok = geometry?.status === 'ok'
      const message = ok
        ? t('struct.references.reloaded', {
            name: String(item.name ?? item.id),
            segments: Number.isFinite(geometry?.segmentCount) ? geometry.segmentCount : 0,
          })
        : t('struct.references.reloadFailed', {
            message: String(geometry?.message ?? geometry?.code ?? ''),
          })
      setStatus(message, ok ? undefined : 'warn')
      notify(message, ok ? 'info' : 'warn')
      if (refreshError !== null) {
        setStatus(t('struct.references.refreshFailed', { message: refreshError }), 'warn')
      }
    } finally {
      state.busy = false
      updateButtons()
    }
  }

  const remove = async (item) => {
    if (state.busy) return
    if (confirm !== null) {
      try {
        const approved = await confirm({
          title: t('struct.references.deleteTitle'),
          message: t('struct.references.deleteMessage', { name: String(item.name ?? item.id) }),
          detail: t('struct.references.deleteDetail'),
          confirmLabel: t('struct.references.delete'),
          cancelLabel: t('dialog.cancel') ?? t('struct.auto.d1374e017e'),
          tone: 'danger',
          id: 'struct.references.delete.confirm',
        })
        if (approved !== true) return
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught)
        setStatus(message, 'error')
        setError(message)
        return
      }
    } else {
      const message = t('struct.references.deleteUnavailable')
      setStatus(message, 'error')
      setError(message)
      return
    }
    const workspace = workspaceOf()
    if (workspace === '') {
      setStatus(t('struct.references.disabled.noWorkspace'), 'error')
      return
    }
    state.busy = true
    updateButtons()
    setError(null)
    try {
      const result = await requestReferenceDelete({ workspace, id: item.id, fetchImpl })
      if (!result.ok) {
        setStatus(t('struct.references.deleteFailed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      const refreshError = await callRefresh()
      const message = t('struct.references.deleted', { name: String(item.name ?? item.id) })
      notify(
        refreshError === null
          ? message
          : `${message}；${t('struct.references.refreshFailed', { message: refreshError })}`,
        refreshError === null ? 'info' : 'warn',
      )
      await load()
    } finally {
      state.busy = false
      updateButtons()
    }
  }

  closeButton = element(doc, 'button', undefined, t('dialog.close') ?? t('struct.auto.35e31de203'))
  closeButton.type = 'button'
  closeButton.dataset.action = 'close'
  closeButton.addEventListener('click', () => handle.close())
  reloadButton = element(doc, 'button', undefined, t('struct.references.reload'))
  reloadButton.type = 'button'
  reloadButton.dataset.action = 'reload'
  reloadButton.addEventListener('click', () => {
    if (state.busy) return
    void (async () => {
      state.busy = true
      updateButtons()
      try {
        const refreshError = await callRefresh()
        if (refreshError !== null) {
          setStatus(t('struct.references.refreshFailed', { message: refreshError }), 'warn')
        }
        await load()
      } finally {
        state.busy = false
        updateButtons()
      }
    })()
  })
  if (typeof handle.footer?.append === 'function') {
    handle.footer.append(reloadButton, closeButton)
  } else if (typeof handle.body?.append === 'function') {
    handle.body.append(reloadButton, closeButton)
  }

  void (async () => {
    await load()
  })()
  if (typeof handle.focusInitial === 'function') handle.focusInitial()
  return handle
}
