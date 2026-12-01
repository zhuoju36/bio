/**
 * 「导入 DXF」对话框（P6.1 线 → 框架 / 连接；P6.2 区域 → 面，ADR-0031 / ADR-0038）：
 * **两步**声明 + 预览 + 确认导入。
 *
 * 布局与 SAP2000 的 DXF 导入同一范式（不照抄它的小部件）：
 *
 * ```
 * 文件      [选择 .dxf 文件…] plan.dxf
 * 图纸单位  [mm ▾]   吸附容差 [1] mm   整圆分段 [16]
 * ── 图层映射（DXF 图层名不区分大小写）──────────────────────────
 * 图层 | 图元 | 目标（忽略/框架/连接/面） | 标高偏移 m | 截面 | 材料 | 连接刚度
 * ──────────────────────────────────────────────────────────────
 * 预览结果：框架 26 · 连接 1 · 面 3（三角 1 / 四角 1 / 三角化 1） · 图元 8 · 跳过 2
 * 跳过明细 / 按层统计 / 说明
 *                                    [取消] [预览] [确认导入]
 * ```
 *
 * ## 为什么先"只读图层表"再预览
 *
 * 图层映射表必须有 DXF 里的图层名才能填。选文件后先发一次
 * `action:'preview'` + 空映射表：全部图层按"未映射"跳过，但响应里的
 * `report.layers` 带着**图纸真实图层与图元数**。界面据此生成表格，用户
 * 设置目标后再点「预览」得到真正的计数。服务端只多给一份统计，没有第二条
 * 代码路径。
 *
 * ## 为什么应用前一定要再预览
 *
 * 「确认导入」发送的是**同一份规则**（服务端会重新计算，不信任任何客户端
 * 计数）。界面强制"至少预览过一次才能确认"只是防手滑：参数改了之后没重算
 * 就点确认，用户看到的数字就不再是会被写入的那一份。
 *
 * ## 不猜属性：截面 / 材料下拉来自文档已有定义
 *
 * 图层映射里的截面 / 材料是可选的**引用 id**。下拉的候选取当前文档的
 * `sections` / `materials`（缺省"未指定"），不在界面里编名字或尺寸；连接
 * 刚度按 SI 输入（N/m、N·m/rad），与既有连接对话框同一口径。
 *
 * 状态机与格式化尽量做成纯函数（`buildDxfRules` / `reportLines` /
 * `parseStiffnessInput` / `base64FromBytes`），DOM 只在 `openDxfImportDialog`
 * 里；Node 测试用 `dom-stub.js` 驱动。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { toDisplayLength, toSILengthFromMillimetres } from './units.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const DXF_IMPORT_DIALOG_ID = 'struct-workbench.dxf-import'

/** 图纸单位（与转换层 `DxfUnit` 一致）。 */
export const DXF_UNITS = Object.freeze(['mm', 'cm', 'm', 'in', 'ft'])

/** 默认图纸单位：国内结构图纸惯例是毫米。 */
export const DEFAULT_DXF_UNIT = 'mm'

/** 默认吸附容差（mm）：SAP2000 Auto Merge Tolerance 默认 1 mm。 */
export const DEFAULT_DXF_SNAP_MM = 1

/** 默认整圆离散段数。 */
export const DEFAULT_DXF_ARC_SEGMENTS = 16

/** 段数上限（与转换层 `MAX_DXF_ARC_SEGMENTS` 同值；服务端才是权威）。 */
export const MAX_ARC_SEGMENTS = 1024

/**
 * DXF `$INSUNITS` → 本对话框的图纸单位（与转换层的映射同口径）。
 *
 * 只映射**恰好能无损表达**的五种：1 英寸 / 2 英尺 / 4 毫米 / 5 厘米 / 6 米。
 * 其余（0 无单位、英里、码、分米、美制测量英尺……）返回 `undefined`——
 * 不猜（猜错整张图差 1000 倍且不报错，见 ADR-0038）。
 */
export const INSUNITS_UNITS = Object.freeze({
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
})

/** 下拉里"未指定"的哨兵值（空串 = 不写 sectionId / materialId）。 */
export const NO_DEFINITION = ''

/**
 * 对话框样式：全部 `--bio-*` token，经宿主 `api.injectStylesOnce` 注入
 * （客户端插件不能 import bio-ui，也不能新增 .css 文件）。
 */
export const DXF_STYLES = `
.bio-dxf-dialog {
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

.bio-dxf-row {
  display: flex;
  align-items: flex-end;
  gap: var(--bio-space-3);
  flex-wrap: wrap;
}

.bio-dxf-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-dxf-field input,
.bio-dxf-field select,
.bio-dxf-layers input,
.bio-dxf-layers select {
  height: var(--bio-control-sm);
  box-sizing: border-box;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}

.bio-dxf-file-name {
  margin: 0 0 4px 2px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-dxf-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-dxf-warning {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-warn);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-text);
  background: var(--bio-control-bg);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-dxf-error {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--bio-error);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  white-space: pre-wrap;
}

.bio-dxf-status {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}

.bio-dxf-layers-wrap {
  flex: 1 1 auto;
  min-height: 96px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}

.bio-dxf-layers {
  width: 100%;
  border-collapse: collapse;
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-dxf-layers th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 6px;
  text-align: left;
  font-weight: 600;
  color: var(--bio-text-dim);
  background: var(--bio-surface);
  border-bottom: 1px solid var(--bio-line);
  white-space: nowrap;
}

.bio-dxf-layers td {
  padding: 2px 6px;
  border-bottom: 1px solid var(--bio-table-line);
  color: var(--bio-text);
  white-space: nowrap;
}

.bio-dxf-layers td.bio-dxf-layer-name {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-dxf-layers input.bio-dxf-stiffness {
  width: 168px;
}

.bio-dxf-report {
  flex: 0 1 auto;
  max-height: 172px;
  overflow: auto;
  padding: 6px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
}

.bio-dxf-report-title {
  margin: 0 0 2px;
  font-weight: 600;
  color: var(--bio-text);
}

.bio-dxf-report-line {
  margin: 0;
  color: var(--bio-text-dim);
}

.bio-dxf-report-line.is-warn {
  color: var(--bio-warn);
}

.bio-dxf-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  flex: 0 0 auto;
}

.bio-dxf-actions button {
  height: var(--bio-control-sm);
  padding: 0 14px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}

.bio-dxf-actions button.is-primary {
  border-color: var(--bio-accent);
  background: var(--bio-accent-dim);
  color: var(--bio-on-accent);
}

.bio-dxf-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
`

/* ───────────────────────────── 纯函数 ───────────────────────────── */

/** 记录一次预览 / 导入的计划参数（不含文件字节）。 */
export function defaultDxfForm() {
  return {
    units: DEFAULT_DXF_UNIT,
    snapMillimetres: String(DEFAULT_DXF_SNAP_MM),
    arcSegments: String(DEFAULT_DXF_ARC_SEGMENTS),
  }
}

/**
 * 刚度输入框文本 → 6 个分量。
 *
 * 输入是 SI：k1..k3 平动 N/m、k4..k6 转动 N·m/rad（与既有连接对话框一致，
 * UI 不做单位换算——这两个单位本身就是文档单位）。
 *
 * @param {unknown} text
 * @returns {{ ok: true, stiffness: number[] } | { ok: false, reason: string }}
 */
export function parseStiffnessInput(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: t('workbench.dxf.stiffness-missing') }
  }
  const parts = text
    .split(/[,\s，、]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  if (parts.length !== 6) {
    return { ok: false, reason: t('workbench.dxf.stiffness-count') }
  }
  const values = []
  for (const part of parts) {
    const value = Number(part)
    if (!Number.isFinite(value) || value < 0) {
      return { ok: false, reason: t('workbench.dxf.stiffness-invalid') }
    }
    values.push(value)
  }
  if (values.every((value) => value === 0)) {
    return { ok: false, reason: t('workbench.dxf.stiffness-all-zero') }
  }
  return { ok: true, stiffness: values }
}

/**
 * 界面表单 → `POST /api/struct/import-dxf` 的 `rules`。
 *
 * 校验在客户端只是**提前反馈**（服务端才是权威，错误码与这里同一套文案口
 * 径）。忽略的图层也显式写进 `layers`（带 `target:'ignore'`），这样服务端的
 * skipped 明细能区分"用户明确忽略"与"根本没出现在表里"。
 *
 * @param {{
 *   units?: string,
 *   snapMillimetres?: string,
 *   arcSegments?: string,
 *   layers: readonly { name: string, target: string, zOffset?: string, sectionId?: string, materialId?: string, stiffness?: string }[],
 * }} input
 * @returns {{ ok: true, rules: object } | { ok: false, field: string, message: string }}
 */
export function buildDxfRules(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const units = typeof source.units === 'string' ? source.units : DEFAULT_DXF_UNIT
  if (!DXF_UNITS.includes(units)) {
    return {
      ok: false,
      field: 'units',
      message: t('workbench.dxf.units-invalid', { units: String(units) }),
    }
  }

  const tolerance = toSILengthFromMillimetres(
    source.snapMillimetres === undefined ? DEFAULT_DXF_SNAP_MM : source.snapMillimetres,
  )
  if (tolerance === undefined || tolerance < 0) {
    return {
      ok: false,
      field: 'snapTolerance',
      message: t('workbench.dxf.snap-invalid'),
    }
  }

  const rawSegments =
    source.arcSegments === undefined || source.arcSegments === ''
      ? DEFAULT_DXF_ARC_SEGMENTS
      : Number(source.arcSegments)
  if (
    !Number.isInteger(rawSegments) ||
    rawSegments < 1 ||
    rawSegments > MAX_ARC_SEGMENTS
  ) {
    return {
      ok: false,
      field: 'arcSegments',
      message: t('workbench.dxf.arc-invalid', { max: MAX_ARC_SEGMENTS }),
    }
  }

  const rows = Array.isArray(source.layers) ? source.layers : []
  const layers = {}
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (name === '') continue
    const target = row.target
    if (target !== 'ignore' && target !== 'frame' && target !== 'link' && target !== 'surface') {
      return {
        ok: false,
        field: `layers.${name}.target`,
        message: t('workbench.dxf.target-invalid', { layer: name }),
      }
    }
    // P6.2：`z` 改名为 `zOffset`（可选偏移，米，缺省 0）。空串 = 0。
    const zOffset = row.zOffset === undefined || row.zOffset === '' ? 0 : Number(row.zOffset)
    if (!Number.isFinite(zOffset)) {
      return {
        ok: false,
        field: `layers.${name}.zOffset`,
        message: t('workbench.dxf.z-invalid', { layer: name }),
      }
    }
    if (target === 'ignore') {
      layers[name] = { target, zOffset }
      continue
    }
    const rule = { target, zOffset }
    const sectionId = parseOptionalId(row.sectionId)
    const materialId = parseOptionalId(row.materialId)
    if (sectionId !== undefined) rule.sectionId = sectionId
    if (materialId !== undefined) rule.materialId = materialId
    if (target === 'link') {
      const stiffness = parseStiffnessInput(row.stiffness)
      if (!stiffness.ok) {
        return {
          ok: false,
          field: `layers.${name}.stiffness`,
          message: t('workbench.dxf.stiffness-layer', {
            layer: name,
            reason: stiffness.reason,
          }),
        }
      }
      rule.stiffness = stiffness.stiffness
    }
    layers[name] = rule
  }

  return { ok: true, rules: { units, snapTolerance: tolerance, arcSegments: rawSegments, layers } }
}

/** 下拉值 → 正整数 id（空串 / 非数字 → undefined，不猜）。 */
function parseOptionalId(value) {
  if (value === undefined || value === null || value === '') return undefined
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/**
 * 字节 → base64（分块，避免 `String.fromCharCode(...bytes)` 在几 MB 文件上
 * 触发"参数过多"的调用栈溢出）。
 *
 * @param {Uint8Array|ArrayBuffer|number[]} input
 * @returns {string}
 */
export function base64FromBytes(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : Array.isArray(input)
          ? Uint8Array.from(input)
          : new Uint8Array(0)
  const chunk = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  const encoder = globalThis.btoa
  if (typeof encoder !== 'function') {
    throw new Error(t('workbench.dxf.no-base64'))
  }
  return encoder(binary)
}

/**
 * 读一个 `File` / `Blob` 为 base64。
 *
 * 只接受 `.dxf`（DWG 需要用户先另存为 DXF——P6.1 不做 DWG 直读；服务端
 * 内核其实能读 DWG，但"一步到位"会让单位问题更难查，且 UI 只承诺 DXF）。
 *
 * @param {{ name?: string, arrayBuffer?: () => Promise<ArrayBuffer|Uint8Array> }} file
 * @returns {Promise<{ name: string, dataBase64: string, bytes: number }>}
 */
export async function readDxfFile(file) {
  if (file === null || typeof file !== 'object' || typeof file.arrayBuffer !== 'function') {
    throw new Error(t('workbench.dxf.unreadable'))
  }
  const name =
    typeof file.name === 'string' && file.name.trim() !== '' ? file.name.trim() : 'import.dxf'
  if (!/\.dxf$/iu.test(name)) {
    throw new Error(t('workbench.dxf.not-dxf', { name }))
  }
  const buffer = await file.arrayBuffer()
  const bytes =
    buffer instanceof Uint8Array
      ? buffer
      : buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : null
  if (bytes === null || bytes.byteLength === 0) {
    throw new Error(t('workbench.dxf.empty-file', { name }))
  }
  return { name, dataBase64: base64FromBytes(bytes), bytes: bytes.byteLength }
}

/**
 * 报告 → 可显示的行（纯函数，测试直接断言文案）。
 *
 * `skipped` 是**按原因分类**的（`code × count`），不是一条条图元——几百条
 * 明细全部铺开会把对话框撑爆，而用户真正要的是"哪一类、多少个图层"。
 */
export function reportLines(report) {
  if (report === null || typeof report !== 'object') {
    return { summary: '', chord: '', layers: [], skipped: [], notes: [] }
  }
  const number = (value) => (Number.isFinite(value) ? value : 0)
  const summary = t('workbench.dxf.report.summary', {
    frames: number(report.frames),
    links: number(report.links),
    faces: number(report.faces),
    triangles: number(report.triangles),
    quads: number(report.quads),
    triangulated: number(report.triangulated),
    entities: number(report.entities),
    skipped: number(report.skippedTotal),
    snap: number(report.snapPairs),
    duplicates: number(report.duplicates),
  })
  const chord =
    number(report.maxChordHeight) > 0
      ? t('workbench.dxf.report.chord', { value: toDisplayLength(report.maxChordHeight) })
      : ''
  const layers = Array.isArray(report.layers)
    ? report.layers.map((layer) =>
        t('workbench.dxf.report.layer-row', {
          name: String(layer?.name ?? ''),
          frames: number(layer?.frames),
          links: number(layer?.links),
          faces: number(layer?.faces),
          triangles: number(layer?.triangles),
          quads: number(layer?.quads),
          triangulated: number(layer?.triangulated),
          skipped: number(layer?.skipped),
          duplicates: number(layer?.duplicates),
        }),
      )
    : []
  const skipped = Array.isArray(report.skipped)
    ? report.skipped.map((group) =>
        t('workbench.dxf.report.skip-row', {
          code: String(group?.code ?? ''),
          count: number(group?.count),
          layers: Array.isArray(group?.layers) ? group.layers.join('、') : '',
          reason: String(group?.reason ?? ''),
        }),
      )
    : []
  const notes = Array.isArray(report.notes) ? report.notes.map((note) => String(note)) : []
  return { summary, chord, layers, skipped, notes }
}

/**
 * 当前文档已有的截面 / 材料定义（图层映射下拉的候选）。
 *
 * 只读 `store.state.document` 的快照；形状不对时返回空数组（下拉只剩
 * "未指定"），**不猜**也不编造定义。
 */
export function definitionOptions(document) {
  const optionsOf = (list, category) =>
    Array.isArray(list)
      ? list
          .filter((section) => Number.isInteger(section?.id) && section.id > 0)
          .map((section) => ({
            id: section.id,
            category,
            label: `${String(section.name ?? '')}（#${section.id}）`,
          }))
      : []
  // 截面分两个集合（ADR-0045）：框架 / 面各自成表，图层目标决定下拉列哪一类。
  const frameSections = optionsOf(document?.frameSections, 'frame')
  const surfaceSections = optionsOf(document?.surfaceSections, 'surface')
  const sections = [...frameSections, ...surfaceSections]
  const materials = Array.isArray(document?.materials)
    ? document.materials
        .filter((material) => Number.isInteger(material?.id) && material.id > 0)
        .map((material) => ({ id: material.id, label: `${String(material.name ?? '')}（#${material.id}）` }))
    : []
  return { sections, frameSections, surfaceSections, materials }
}

/* ───────────────────────────── 对话框 ───────────────────────────── */

const styledDocuments = new WeakSet()

/** 懒注入对话框样式；宿主没有注入器时只失去观感。 */
function ensureDxfStyles(api, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.dxf-import', DXF_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] DXF 导入对话框样式注入失败', error)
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
  else node.childNodes = []
}

/** 造一个按钮（优先宿主 `ui.Button` 原语，退回带 `bio-dxf-` 类的原生按钮）。 */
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
      handle.element.dataset.dxfAction = role
      return handle.element
    } catch (error) {
      console.warn('[bio-workbench-client] DXF 导入按钮原语创建失败，退回原生按钮', error)
    }
  }
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (primary) button.className = 'bio-dxf-button is-primary'
  else button.className = 'bio-dxf-button'
  button.dataset.dxfAction = role
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return button
}

/**
 * 打开「导入 DXF」对话框并等用户操作结束。
 *
 * @param {object} options
 * @param {object} options.api 客户端插件 facade（`openDialog` / `notify` / `ui` / `injectStylesOnce`）
 * @param {object} options.client 文件页 HTTP 适配（需要 `importDxf(payload)`）
 * @param {object} [options.store] 工作台 store（读文档定义 / 锁状态）
 * @param {(message: string, kind?: string) => void} [options.notify]
 * @param {(issues: unknown) => string} [options.formatIssues] 问题清单格式化（由命令层注入）
 * @returns {Promise<{ imported: boolean, available: boolean, report?: object, applied?: object }>}
 */
export function openDxfImportDialog(options = {}) {
  const { api, client, store, notify } = options
  const formatIssues =
    typeof options.formatIssues === 'function'
      ? options.formatIssues
      : () => ''
  if (!canOpenDialog(api)) {
    return Promise.resolve({ imported: false, available: false })
  }
  if (client === null || typeof client !== 'object' || typeof client.importDxf !== 'function') {
    return Promise.resolve({ imported: false, available: false })
  }

  const form = defaultDxfForm()
  /** 用户是否手动改过单位：改过之后不再被 `$INSUNITS` 预填覆盖。 */
  let unitsTouched = false
  /** @type {{ name: string, dataBase64: string, bytes: number } | null} */
  let file = null
  /** 图层行（由服务端返回的 layers 统计生成）。 */
  let rows = []
  const definitions = definitionOptions(store?.state?.document)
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
      id: DXF_IMPORT_DIALOG_ID,
      title: t('workbench.dxf.title'),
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
  ensureDxfStyles(api, doc)

  const content = el(doc, 'div', 'bio-dxf-dialog')
  handle.body.append(content)

  /* ── 文件行 ─────────────────────────────────────────────── */
  const fileRow = el(doc, 'div', 'bio-dxf-row')
  const fileField = el(doc, 'div', 'bio-dxf-field')
  const fileInput = doc.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.dxf'
  fileInput.dataset.role = 'dxf-file'
  fileInput.hidden = true
  const chooseButton = makeButton(api, doc, t('workbench.dxf.choose'), {
    role: 'dxf-choose',
    onClick: () => {
      try {
        fileInput.click()
      } catch (error) {
        showError(messageOf(error))
      }
    },
  })
  const fileName = el(doc, 'p', 'bio-dxf-file-name', t('workbench.dxf.no-file'))
  fileName.dataset.role = 'dxf-file-name'
  fileField.append(chooseButton, fileInput, fileName)
  fileRow.append(fileField)

  /* ── 参数行 ─────────────────────────────────────────────── */
  const unitsField = el(doc, 'label', 'bio-dxf-field', t('workbench.dxf.units'))
  const unitsSelect = doc.createElement('select')
  unitsSelect.dataset.role = 'dxf-units'
  for (const unit of DXF_UNITS) {
    const option = doc.createElement('option')
    option.value = unit
    option.textContent = unit
    unitsSelect.append(option)
  }
  unitsSelect.value = form.units
  unitsField.append(unitsSelect)

  const snapField = el(doc, 'label', 'bio-dxf-field', t('workbench.dxf.snap'))
  const snapInput = doc.createElement('input')
  snapInput.type = 'number'
  snapInput.min = '0'
  snapInput.step = '0.1'
  snapInput.value = form.snapMillimetres
  snapInput.dataset.role = 'dxf-snap'
  snapField.append(snapInput)

  const arcField = el(doc, 'label', 'bio-dxf-field', t('workbench.dxf.arc-segments'))
  const arcInput = doc.createElement('input')
  arcInput.type = 'number'
  arcInput.min = '1'
  arcInput.max = String(MAX_ARC_SEGMENTS)
  arcInput.step = '1'
  arcInput.value = form.arcSegments
  arcInput.dataset.role = 'dxf-arc-segments'
  arcField.append(arcInput)

  const parameters = el(doc, 'div', 'bio-dxf-row')
  parameters.append(unitsField, snapField, arcField)

  const hint = el(
    doc,
    'p',
    'bio-dxf-hint',
    t('workbench.dxf.hint', {
      snap: toDisplayLength(DEFAULT_DXF_SNAP_MM / 1000),
    }),
  )

  /* ── 图层表 ─────────────────────────────────────────────── */
  const layersWrap = el(doc, 'div', 'bio-dxf-layers-wrap')
  layersWrap.dataset.role = 'dxf-layers-wrap'
  const layersTable = doc.createElement('table')
  layersTable.className = 'bio-dxf-layers'
  const layersHead = doc.createElement('thead')
  const headRow = doc.createElement('tr')
  for (const key of ['layer', 'entities', 'target', 'zOffset', 'section', 'material', 'stiffness']) {
    headRow.append(el(doc, 'th', undefined, t(`workbench.dxf.col.${key}`)))
  }
  layersHead.append(headRow)
  const layersBody = doc.createElement('tbody')
  layersTable.append(layersHead, layersBody)
  layersWrap.append(layersTable)
  const layersHint = el(doc, 'p', 'bio-dxf-hint', t('workbench.dxf.layers-hint'))
  layersHint.dataset.role = 'dxf-layers-hint'

  /* ── 报告区 ─────────────────────────────────────────────── */
  const reportBox = el(doc, 'div', 'bio-dxf-report')
  reportBox.dataset.role = 'dxf-report'
  const status = el(doc, 'p', 'bio-dxf-status', '')
  status.dataset.role = 'dxf-status'
  const errorBox = el(doc, 'p', 'bio-dxf-error', '')
  errorBox.hidden = true
  errorBox.dataset.role = 'dxf-error'

  /* ── 按钮 ───────────────────────────────────────────────── */
  const actions = el(doc, 'div', 'bio-dxf-actions')
  const cancelButton = makeButton(api, doc, t('dialog.cancel'), {
    role: 'dxf-cancel',
    onClick: () => finish({ imported: false, available: true, cancelled: true }),
  })
  const previewButton = makeButton(api, doc, t('workbench.dxf.preview'), {
    role: 'dxf-preview',
    onClick: () => {
      void runPreview()
    },
  })
  const confirmButton = makeButton(api, doc, t('workbench.dxf.confirm'), {
    primary: true,
    role: 'dxf-confirm',
    onClick: () => {
      void runApply()
    },
  })
  actions.append(cancelButton, previewButton, confirmButton)

  // P155：动作进平台页脚（sticky）；错误条从正文末尾提到**顶部**，
  // 这样长表格滚到中间时"为什么不能导入"仍然看得见。
  handle.footer.append(actions)
  content.append(
    errorBox,
    fileRow,
    parameters,
    hint,
    layersHint,
    layersWrap,
    reportBox,
    status,
  )

  /* ── 状态读写 ───────────────────────────────────────────── */
  const locked = store?.state?.locked === true
  if (locked) {
    errorBox.textContent = t('workbench.dxf.locked')
    errorBox.hidden = false
  }

  function setBusy(next) {
    busy = next
    previewButton.disabled = next
    confirmButton.disabled = next || locked
    cancelButton.disabled = next
    if (next) status.textContent = t('workbench.dxf.working')
  }

  function showError(message) {
    errorBox.textContent = message
    errorBox.hidden = message === ''
    if (message !== '') status.textContent = ''
  }

  function syncControls() {
    confirmButton.disabled = busy || locked || !previewed || file === null
    previewButton.disabled = busy || file === null
  }

  const messageOf = (error) => (error instanceof Error ? error.message : String(error))

  function renderLayers() {
    clear(layersBody)
    for (const row of rows) {
      const tr = doc.createElement('tr')
      tr.dataset.layer = row.name
      tr.append(el(doc, 'td', 'bio-dxf-layer-name', row.name))
      tr.append(el(doc, 'td', undefined, String(row.entities)))

      const targetCell = el(doc, 'td')
      const targetSelect = doc.createElement('select')
      targetSelect.dataset.role = 'dxf-target'
      for (const target of ['ignore', 'frame', 'link', 'surface']) {
        const option = doc.createElement('option')
        option.value = target
        option.textContent = t(`workbench.dxf.target.${target}`)
        targetSelect.append(option)
      }
      targetSelect.value = row.target
      targetSelect.addEventListener('change', () => {
        row.target = targetSelect.value
        markDirty()
        renderLayers()
      })
      targetCell.append(targetSelect)
      tr.append(targetCell)

      tr.append(inputCell(doc, row, 'zOffset', 'dxf-z', String(row.zOffset)))
      // 面目标列面截面、框架 / 连接目标列框架截面：两类不能互换，下拉就
      // 不该给出另一类（给了也只能换来一条 422）。
      tr.append(
        selectCell(
          doc,
          row,
          'sectionId',
          'dxf-section',
          row.target === 'surface' ? definitions.surfaceSections : definitions.frameSections,
        ),
      )
      tr.append(selectCell(doc, row, 'materialId', 'dxf-material', definitions.materials))

      const stiffnessCell = el(doc, 'td')
      const stiffness = doc.createElement('input')
      stiffness.type = 'text'
      stiffness.className = 'bio-dxf-stiffness'
      stiffness.dataset.role = 'dxf-stiffness'
      stiffness.placeholder = '0,0,1e6,0,0,0'
      stiffness.title = t('workbench.dxf.stiffness-title')
      stiffness.value = row.stiffness
      stiffness.disabled = row.target !== 'link'
      stiffness.addEventListener('input', () => {
        row.stiffness = stiffness.value
        markDirty()
      })
      stiffnessCell.append(stiffness)
      tr.append(stiffnessCell)

      layersBody.append(tr)
    }
  }

  function inputCell(doc, row, key, role, value) {
    const cell = el(doc, 'td')
    const input = doc.createElement('input')
    input.type = 'text'
    input.dataset.role = role
    input.value = value
    input.addEventListener('input', () => {
      row[key] = input.value
      markDirty()
    })
    cell.append(input)
    return cell
  }

  function selectCell(doc, row, key, role, options) {
    const cell = el(doc, 'td')
    const select = doc.createElement('select')
    select.dataset.role = role
    const none = doc.createElement('option')
    none.value = NO_DEFINITION
    none.textContent = t('workbench.dxf.none')
    select.append(none)
    for (const option of options) {
      const node = doc.createElement('option')
      node.value = String(option.id)
      node.textContent = option.label
      select.append(node)
    }
    select.value = row[key] === undefined ? NO_DEFINITION : String(row[key])
    select.addEventListener('change', () => {
      row[key] = select.value
      markDirty()
    })
    cell.append(select)
    return cell
  }

  function markDirty() {
    if (!previewed) return
    previewed = false
    status.textContent = t('workbench.dxf.changed')
    syncControls()
  }

  /**
   * 用当前表单 + 图层行发一次请求。
   *
   * @param {'preview'|'apply'} action
   * @returns {Promise<object|undefined>} 成功时的响应体（失败时已显示错误）
   */
  async function request(action) {
    if (file === null) {
      showError(t('workbench.dxf.need-file'))
      return undefined
    }
    const built = buildDxfRules({
      units: unitsSelect.value,
      snapMillimetres: snapInput.value,
      arcSegments: arcInput.value,
      layers: rows,
    })
    if (!built.ok) {
      showError(built.message)
      return undefined
    }
    showError('')
    setBusy(true)
    try {
      const response = await client.importDxf({
        action,
        file: { name: file.name, dataBase64: file.dataBase64 },
        rules: built.rules,
      })
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        const message =
          response !== null && typeof response === 'object' && typeof response.message === 'string'
            ? response.message
            : t('workbench.dxf.failed-unknown')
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

  function renderReport(report) {
    clear(reportBox)
    const lines = reportLines(report)
    reportBox.append(el(doc, 'p', 'bio-dxf-report-title', lines.summary))
    if (lines.chord !== '') {
      reportBox.append(el(doc, 'p', 'bio-dxf-report-line', lines.chord))
    }
    if (lines.layers.length > 0) {
      reportBox.append(el(doc, 'p', 'bio-dxf-report-title', t('workbench.dxf.report.layers-header')))
      for (const line of lines.layers) {
        reportBox.append(el(doc, 'p', 'bio-dxf-report-line', line))
      }
    }
    if (lines.skipped.length > 0) {
      reportBox.append(el(doc, 'p', 'bio-dxf-report-title', t('workbench.dxf.report.skipped-header')))
      for (const line of lines.skipped) {
        reportBox.append(el(doc, 'p', 'bio-dxf-report-line is-warn', line))
      }
    }
    if (lines.notes.length > 0) {
      reportBox.append(el(doc, 'p', 'bio-dxf-report-title', t('workbench.dxf.report.notes-header')))
      for (const line of lines.notes) {
        reportBox.append(el(doc, 'p', 'bio-dxf-report-line', line))
      }
    }
  }

  /**
   * 按图纸 `$INSUNITS` 预填单位（P6.2）。
   *
   * 只在用户**没有手动改过**单位时生效：`$INSUNITS` 是图纸的声明，属于"建议值"，
   * 用户选了别的单位（例如图纸忘了写单位、实际是 mm）就不该被覆盖回去。
   * 服务端报告里的 `units` 已经是"本次实际使用的单位"，`insunits` 才代表图纸声明。
   */
  function adoptUnits(report) {
    if (unitsTouched) return ''
    // 用**图纸声明**（`insunits`）而不是"本次用到的 units"：读图层表那一次请求
    // 总带着表单默认单位（mm），报告里的 `units` 只反映那个默认值，拿它预填
    // 永远等于当前值。`insunits` 才是图纸自己写的单位。
    const insunits = typeof report?.insunits === 'number' ? report.insunits : undefined
    const units = insunits === undefined ? undefined : INSUNITS_UNITS[insunits]
    if (units === undefined || !DXF_UNITS.includes(units)) return ''
    if (unitsSelect.value === units) return ''
    unitsSelect.value = units
    return t('workbench.dxf.units-prefilled', { unit: units })
  }

  /** 用服务端返回的图层统计重建表格（保留用户已填的映射）。 */
  function adoptLayers(report) {
    const previous = new Map(rows.map((row) => [row.name, row]))
    rows = (Array.isArray(report?.layers) ? report.layers : []).map((layer) => {
      const old = previous.get(layer.name)
      return {
        name: String(layer.name ?? ''),
        entities: Number.isFinite(layer.entities) ? layer.entities : 0,
        target: old?.target ?? 'ignore',
        zOffset: old?.zOffset ?? '0',
        sectionId: old?.sectionId,
        materialId: old?.materialId,
        stiffness: old?.stiffness ?? '',
      }
    })
    renderLayers()
  }

  async function runPreview() {
    const response = await request('preview')
    if (response === undefined) return
    adoptLayers(response.report)
    const prefilled = adoptUnits(response.report)
    previewed = true
    renderReport(response.report)
    status.textContent =
      prefilled === '' ? t('workbench.dxf.previewed') : `${prefilled} ${t('workbench.dxf.previewed')}`
    syncControls()
  }

  async function runApply() {
    if (!previewed) {
      showError(t('workbench.dxf.preview-first'))
      return
    }
    const response = await request('apply')
    if (response === undefined) return
    const applied = response.applied ?? {}
    finish({ imported: true, available: true, report: response.report, applied })
  }

  /* ── 事件接线 ───────────────────────────────────────────── */
  fileInput.addEventListener('change', () => {
    const picked = fileInput.files?.[0] ?? fileInput.files?.item?.(0) ?? null
    if (picked === null) return
    void (async () => {
      showError('')
      setBusy(true)
      try {
        file = await readDxfFile(picked)
        fileName.textContent = t('workbench.dxf.file-size', {
          name: file.name,
          size: `${(file.bytes / 1024).toFixed(0)} KB`,
        })
        previewed = false
        rows = []
        renderLayers()
        clear(reportBox)
        status.textContent = t('workbench.dxf.reading')
        // 先读图层表：空映射表 → 全部图层按"未映射"跳过，但每层图元数在报告里。
        const built = buildDxfRules({
          units: unitsSelect.value,
          snapMillimetres: snapInput.value,
          arcSegments: arcInput.value,
          layers: [],
        })
        if (!built.ok) {
          showError(built.message)
          syncControls()
          return
        }
        const response = await client.importDxf({
          action: 'preview',
          file: { name: file.name, dataBase64: file.dataBase64 },
          rules: built.rules,
        })
        if (response === null || typeof response !== 'object' || response.ok !== true) {
          const message =
            response !== null && typeof response === 'object' && typeof response.message === 'string'
              ? response.message
              : t('workbench.dxf.failed-unknown')
          const issues = formatIssues(response?.issues ?? [])
          showError(issues === '' ? message : `${message}；${issues}`)
          syncControls()
          return
        }
        adoptLayers(response.report)
        const prefilled = adoptUnits(response.report)
        const inventory = t('workbench.dxf.inventory', {
          layers: rows.length,
          entities: Number.isFinite(response.report?.entities) ? response.report.entities : 0,
        })
        status.textContent = prefilled === '' ? inventory : `${prefilled} ${inventory}`
      } catch (error) {
        showError(messageOf(error))
      } finally {
        setBusy(false)
        syncControls()
      }
    })()
  })

  unitsSelect.addEventListener('change', () => {
    unitsTouched = true
    markDirty()
  })
  snapInput.addEventListener('input', markDirty)
  arcInput.addEventListener('input', markDirty)

  renderLayers()
  syncControls()
  return done
}
