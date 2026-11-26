/**
 * **定义对话框**：材料 / 截面的编辑窗口（非模态，改完能立刻在画布上看到）。
 *
 * 两个窗口共用一套骨架：左列表 + 右表单 + footer（应用 / 确定 / 取消）。
 *
 * | 对话框 | 字段 | 校验 |
 * |---|---|---|
 * | 材料 | 名称 / 种类 / E(GPa) / ν / ρ / αT / 规范身份（灰显） / 从库导入 | E>0、ν∈(0,0.5)、ρ>0、αT>0、名称非空且不重名 |
 * | 截面 | 名称 / 形状 / 参数（由 schema 生成）/ 特性预览 / 从库导入 | 参数必填且为正、compute() 不抛错、名称非空且不重名 |
 *
 * ## 为什么是"左列表 + 右表单"
 *
 * 定义是**成组**出现的（十根梁可能共用三个截面）。没有左侧列表，用户每改一个
 * 截面都要关窗→选构件→开窗；有列表则"改完 C30 直接点 C40"只是两次点击。
 *
 * ## 参数行与预览从哪来
 *
 * 参数行**完全由 `SectionShapeSpec.params` 生成**、预览调同一个 `compute()`；
 * 本文件没有任何"矩形/工字形"分支（见 `definitions-model.js`）。形状元数据由
 * 宿主注入：浏览器里是 `loadSectionShapesFromVendor()`（动态 import 服务端下发
 * 的 `bio-struct-analysis` dist），测试里直接传替身。
 *
 * ## 错误分两层显示
 *
 *  - **校验错误**：输入框红框 + 表单内一行中文（footer 不放，避免和保存错误混）；
 *  - **服务端错误**（重名、被引用不能删、文档未打开…）：footer 里原样显示，
 *    **不关闭窗口**——用户改完可以直接重试（与轴网生成对话框同一约定）。
 *
 * ## 关闭守卫
 *
 * 有未应用的修改时，关闭前问一句（`options.confirm` 可注入；不引入依赖）。
 * 保存成功（应用/确定）后不再问。
 */

import { t } from './i18n.js'

import {
  MATERIAL_KIND_OPTIONS,
  blankMaterialDraft,
  blankSectionDraft,
  copyMaterialDraft,
  copySectionDraft,
  definitionRowLabel,
  editableShapes,
  findShapeSpec,
  formatSectionValue,
  libraryChoices,
  materialDraftOf,
  paramRows,
  parseLibraryChoice,
  parseNumberText,
  reshapeDraftParams,
  sectionDraftOf,
  shapeChoices,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from './definitions-model.js'
import { sectionOutline } from './section-outline.js'
import { formatNumber } from './units.js'

/** 两个窗口的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const DEFINITIONS_DIALOG_IDS = {
  material: 'struct-workbench.definitions.material',
  section: 'struct-workbench.definitions.section',
}

/** 对话框尺寸（CSS px）：左列表 200 + 右表单，材料比截面窄一档。 */
const MATERIAL_DIALOG_SIZE = { width: 720, height: 520 }
// 截面窗口比材料高：参数行 + 形状预览 + 特性预览要同屏，预览区不遮参数行。
const SECTION_DIALOG_SIZE = { width: 820, height: 640 }

/* ─────────────────────── 截面形状预览（SVG） ─────────────────────── */

/** SVG 命名空间：`doc.createElement('svg')` 在 HTML 文档里不是 SVG，必须用 NS。 */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** 预览画布尺寸与内边距（px，viewBox 坐标）。 */
const OUTLINE_VIEW = { width: 340, height: 190, padding: 36 }

/** 创建 SVG 元素（真实 DOM 用 createElementNS；测试替身只实现 createElement）。 */
function svgElement(doc, tag, attributes = {}) {
  const node =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NAMESPACE, tag)
      : doc.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

/** 预览的尺寸标注符号与数值（米）。没有该类标注时返回 null。 */
function outlineDimensionSpecs(shape, params) {
  const positive = (key) =>
    typeof params[key] === 'number' && Number.isFinite(params[key]) && params[key] > 0
      ? params[key]
      : undefined
  const b = positive('b')
  const h = positive('h')
  switch (shape) {
    case 'circle':
    case 'ring': {
      const d = positive('d')
      if (d === undefined) return null
      return { width: { symbol: 'd', value: d }, height: { symbol: 'd', value: d } }
    }
    case 'rect':
    case 'box': {
      if (b === undefined || h === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'h', value: h } }
    }
    case 'h': {
      // 标上翼缘宽 b（不是包围盒宽：不等翼缘时下翼缘 bb 可能更宽）。
      if (b === undefined || h === undefined) return null
      return {
        width: { symbol: 'b', value: b, edge: 'top', from: -b / 2, to: b / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    case 'tee': {
      const bf = positive('bf')
      if (bf === undefined || h === undefined) return null
      return {
        width: { symbol: 'bf', value: bf, edge: 'top', from: -bf / 2, to: bf / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    case 'channel': {
      if (b === undefined || h === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'h', value: h } }
    }
    case 'angle': {
      const a = positive('a')
      if (a === undefined || b === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'a', value: a } }
    }
    case 'zed': {
      const tw = positive('tw')
      if (b === undefined || h === undefined || tw === undefined) return null
      // b 是"自腹板外表面量起"的翼缘宽：上翼缘从 −tw/2 伸到 b−tw/2。
      return {
        width: { symbol: 'b', value: b, edge: 'top', from: -tw / 2, to: b - tw / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    default:
      return null
  }
}

/** 通用元素构造：文本一律 `textContent`（用户数据不会被当 HTML 执行）。 */
function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** 文本输入框。 */
function textInput(doc, className, value, placeholder) {
  const input = el(doc, 'input', className)
  input.type = 'text'
  input.value = value === undefined || value === null ? '' : String(value)
  if (placeholder !== undefined) input.placeholder = placeholder
  return input
}

/** 数值输入框（保留用户键入的原文，校验时才转数）。 */
function numberInput(doc, className, value, step = 'any') {
  const input = el(doc, 'input', className)
  input.type = 'number'
  input.step = step
  input.value = value === undefined || value === null ? '' : String(value)
  return input
}

/** 下拉框：`choices` 是 `{ value, label }[]`。 */
function select(doc, className, choices, initial) {
  const control = el(doc, 'select', className)
  for (const choice of choices) {
    const option = el(doc, 'option', '', choice.label)
    option.value = choice.value
    if (choice.value === initial) option.selected = true
    control.append(option)
  }
  control.value = initial
  return control
}

/** 一行"标签 + 控件 + 单位（+ 说明）"。 */
function fieldRow(doc, labelText, control, unitText, description) {
  const row = el(doc, 'div', 'defs-field')
  row.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:24px'
  const label = el(doc, 'span', 'defs-label', labelText)
  label.style.cssText = 'flex:0 0 96px;color:#9fb3c6;font:12px system-ui,sans-serif'
  control.style.cssText = `${control.style.cssText ?? ''};width:120px`
  row.append(label, control)
  if (unitText !== undefined) {
    const unit = el(doc, 'span', 'defs-unit', unitText)
    unit.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
    row.append(unit)
  }
  if (description !== undefined && description !== '') {
    const hint = el(doc, 'span', 'defs-hint', description)
    hint.style.cssText =
      'flex:1 1 auto;color:#6f8093;font:11px system-ui,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
    hint.title = description
    row.append(hint)
  }
  return row
}

/** 分组小标题（上边一条分隔线）。 */
function sectionTitle(doc, text) {
  const title = el(doc, 'div', 'defs-section-title', text)
  title.style.cssText =
    'margin-top:8px;padding-top:6px;border-top:1px solid #22303d;color:#7c8b9a;' +
    'font:11px system-ui,sans-serif;letter-spacing:0.04em'
  return title
}

/** 一行说明文字。 */
function noteLine(doc, className, text) {
  const note = el(doc, 'div', className, text)
  note.style.cssText = 'color:#6f8093;font:11px/1.5 system-ui,sans-serif;min-height:16px'
  return note
}

/** 把异常折成一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 宿主没注入 confirm 时的缺省行为：问不了就当"允许"（与轴网对话框一致）。 */
function resolveConfirm(fn) {
  if (typeof fn === 'function') return fn
  if (typeof globalThis.confirm === 'function') return (message) => globalThis.confirm(message)
  return undefined
}

/**
 * 打开窗口骨架：标题栏 / 左列表 / 右表单 / footer 三按钮。
 *
 * 返回的 `handle` 是平台句柄；本文件不 import `bio-ui`（客户端插件只依赖
 * facade 的 `api.openDialog`），测试用同形的替身即可。
 */
export function createDialogFrame(api, options) {
  const confirmFn = resolveConfirm(options.confirm)
  const handle = api.openDialog({
    id: options.id,
    title: options.title,
    width: options.width,
    height: options.height,
    // 有未应用修改时问一句；保存成功后调用方把 dirty 置 false，自然不再问。
    onBeforeClose: () => {
      if (!options.isDirty()) return true
      if (confirmFn === undefined) return true
      return confirmFn('修改尚未应用，确定关闭？') === true
    },
    onClose: options.onClose,
  })

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const root = el(doc, 'div', 'defs-root')
  root.style.cssText =
    'display:flex;gap:12px;width:100%;min-height:0;padding:10px 12px;box-sizing:border-box'

  const listPane = el(doc, 'section', 'defs-list-pane')
  listPane.style.cssText =
    'flex:0 0 200px;width:200px;display:flex;flex-direction:column;gap:6px;min-height:0'
  const listTitle = el(doc, 'div', 'defs-list-title', options.listTitle)
  listTitle.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif;font-weight:600'

  const listNode = el(doc, 'div', 'defs-list')
  listNode.style.cssText =
    'flex:1 1 auto;min-height:0;overflow:auto;border:1px solid #26313d;border-radius:4px;background:#0f151c'

  const listActions = el(doc, 'div', 'defs-list-actions')
  listActions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px'

  /** 左列表下方的小按钮（新建 / 复制 / 删除）。 */
  const button = (className, text, onClick) => {
    const node = el(doc, 'button', className, text)
    node.type = 'button'
    node.style.cssText =
      'height:22px;padding:0 8px;border:1px solid #26313d;border-radius:4px;' +
      'background:#121922;color:#d8e2ec;font:inherit;font-size:11px;cursor:pointer'
    node.addEventListener('click', onClick)
    return node
  }

  const newButton = button('defs-new', options.newLabel, () => options.onNew())
  const copyButton = button('defs-copy', '复制', () => options.onCopy())
  const deleteButton = button('defs-delete', '删除', () => options.onDelete())
  deleteButton.style.color = '#ff9d9d'
  listActions.append(newButton, copyButton, deleteButton)

  listPane.append(listTitle, listNode, listActions)

  const formPane = el(doc, 'section', 'defs-form-pane')
  formPane.style.cssText =
    'flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px;overflow:auto;padding-right:2px'

  root.append(listPane, formPane)
  handle.body.append(root)

  const footerError = el(doc, 'span', 'defs-footer-error')
  footerError.style.cssText = 'flex:1 1 auto;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
  const cancelButton = el(doc, 'button', 'defs-cancel', t('dialog.cancel'))
  cancelButton.type = 'button'
  const applyButton = el(doc, 'button', 'defs-apply', t('dialog.apply'))
  applyButton.type = 'button'
  const confirmButton = el(doc, 'button', 'defs-confirm is-primary', t('dialog.ok'))
  confirmButton.type = 'button'
  handle.footer.append(footerError, cancelButton, applyButton, confirmButton)

  /** 标题旁的"未应用"标记；关掉时传 null。 */
  const dirtyMark = el(doc, 'span', 'defs-dirty', '未应用')

  return {
    handle,
    doc,
    root,
    listTitle,
    listNode,
    listActions,
    newButton,
    copyButton,
    deleteButton,
    formPane,
    footerError,
    cancelButton,
    applyButton,
    confirmButton,
    dirtyMark,
    confirm: confirmFn,
  }
}

/* ─────────────────────────── 通用绘制 ─────────────────────────── */

/** 清掉一组输入框的红框，再按错误清单标红。 */
export function paintFieldErrors(elements, errors) {
  for (const element of elements.values()) {
    if (element === undefined || element === null) continue
    element.className = String(element.className ?? '').replace(/\s*is-invalid/g, '')
    element.style.borderColor = ''
    element.style.outline = ''
  }
  for (const error of errors) {
    const element = elements.get(error.field)
    if (element === undefined) continue
    element.className = `${element.className} is-invalid`
    // 红框写在行内：平台没有通用表单校验样式，客户端插件也不该往宿主注入全局 CSS。
    element.style.borderColor = '#e05c5c'
    element.style.outline = '1px solid rgba(224, 92, 92, 0.35)'
  }
}

/** 更新"应用/确定"的可用性（非法参数时禁用提交）。 */
export function setSubmitEnabled(frame, enabled) {
  frame.applyButton.disabled = !enabled
  frame.confirmButton.disabled = !enabled
}

/** 列表项：`名称（引用数）`，当前项高亮。 */
function renderDefinitionList(frame, definitions, usage, kind, currentId, onSelect) {
  frame.listNode.replaceChildren()
  if (!Array.isArray(definitions) || definitions.length === 0) {
    const empty = noteLine(frame.doc, 'defs-list-empty', '还没有定义，点「新建」创建。')
    empty.style.padding = '6px 8px'
    frame.listNode.append(empty)
    return
  }
  for (const definition of definitions) {
    const row = el(frame.doc, 'button', 'defs-list-item')
    row.type = 'button'
    row.textContent = definitionRowLabel(definition, usage, kind)
    const active = definition?.id === currentId
    row.style.cssText =
      'display:block;width:100%;text-align:left;padding:5px 8px;border:0;' +
      `border-bottom:1px solid #1c2732;background:${active ? '#1d4a63' : 'transparent'};` +
      `color:${active ? '#bfe6ff' : '#d8e2ec'};font:12px system-ui,sans-serif;cursor:pointer`
    row.addEventListener('click', () => onSelect(definition?.id))
    frame.listNode.append(row)
  }
}

/* ─────────────────────────── 材料对话框 ─────────────────────────── */

/**
 * 打开材料定义对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`；`notify`/`setStatus` 可选）
 * @param {{source?: object, confirm?: (message: string) => boolean,
 *   openLibrary?: boolean}} [options] `openLibrary: true` 时打开后直接展开「从库导入」
 * @returns {object | undefined} 平台对话框句柄；宿主不支持编辑时返回 undefined
 */
export function openMaterialDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    throw new Error('openMaterialDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.definitions !== 'function' || typeof source.saveMaterial !== 'function') {
    api.notify?.(
      '材料定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveMaterial）。' +
        '请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。',
      'error',
    )
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = blankMaterialDraft()
  let dirty = false
  let saving = false
  let closed = false

  const frame = createDialogFrame(api, {
    id: DEFINITIONS_DIALOG_IDS.material,
    title: '定义材料',
    ...MATERIAL_DIALOG_SIZE,
    listTitle: '材料',
    newLabel: '+ 新建',
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: () => {
      if (!confirmDiscard()) return
      currentId = null
      draft = blankMaterialDraft()
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: () => {
      if (!confirmDiscard()) return
      currentId = null
      draft = copyMaterialDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const doc = frame.doc

  /* ── 字段 ─────────────────────────────────────────────── */

  const nameInput = textInput(doc, 'defs-name', '', '如 C30 / Q355')
  const kindSelect = select(doc, 'defs-kind', MATERIAL_KIND_OPTIONS, 'concrete')
  const eInput = numberInput(doc, 'defs-E', '', '0.1')
  const nuInput = numberInput(doc, 'defs-nu', '', '0.01')
  const densityInput = numberInput(doc, 'defs-density', '', '1')
  const alphaInput = numberInput(doc, 'defs-alphaT', '', 'any')

  const fields = new Map([
    ['name', nameInput],
    ['kind', kindSelect],
    ['E', eInput],
    ['nu', nuInput],
    ['density', densityInput],
    ['alphaT', alphaInput],
  ])

  const fieldsError = noteLine(doc, 'defs-fields-error', '')
  fieldsError.style.color = '#ff9d9d'

  const normSelect = select(
    doc,
    'defs-norm',
    [{ value: '', label: '未指定（装规范插件后可填）' }],
    '',
  )
  normSelect.disabled = true
  const normRow = fieldRow(doc, '牌号', normSelect)
  const normNote = noteLine(
    doc,
    'defs-norm-note',
    '当前 profile 未装配规范插件：牌号只做标注，不影响求解。',
  )

  const usageText = noteLine(doc, 'defs-usage', '')

  /**
   * 「从库导入」：与截面对话框同一个入口。
   *
   * 材料库条目同样来自 `GET /api/struct/libraries`（`kind === 'material'`）。
   * 没有这个按钮时，"材料库…"命令只能开一个空表单，用户还得按记忆把
   * C30 的 E / ν / ρ 抄进去——那正是库要消灭的重复劳动。
   */
  const importButton = el(doc, 'button', 'defs-import', '从库导入…')
  importButton.type = 'button'
  importButton.style.cssText =
    'height:22px;padding:0 10px;border:1px solid #26313d;border-radius:4px;' +
    'background:#121922;color:#d8e2ec;font:inherit;font-size:11px;cursor:pointer;align-self:flex-start'
  const importArea = el(doc, 'div', 'defs-import-area')
  importArea.style.cssText = 'display:flex;flex-direction:column;gap:4px'

  frame.formPane.append(
    fieldRow(doc, '名称', nameInput),
    fieldRow(doc, '种类', kindSelect),
    sectionTitle(doc, '物理属性（驱动分析）'),
    fieldRow(doc, '弹性模量 E', eInput, 'GPa'),
    fieldRow(doc, '泊松比 ν', nuInput, '—'),
    fieldRow(doc, '密度 ρ', densityInput, 'kg/m³'),
    fieldRow(doc, '线膨胀系数 αT', alphaInput, '1/K'),
    fieldsError,
    sectionTitle(doc, '规范身份（只做标注，不影响求解）'),
    normRow,
    normNote,
    importButton,
    importArea,
    usageText,
  )

  /* ── 交互 ─────────────────────────────────────────────── */

  function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return frame.confirm('修改尚未应用，确定丢弃？') === true
  }

  for (const [field, input] of fields) {
    input.addEventListener('input', () => {
      draft[field] = input.value
      dirty = true
      refresh()
    })
    input.addEventListener('change', () => {
      draft[field] = input.value
      dirty = true
      refresh()
    })
  }

  frame.cancelButton.addEventListener('click', () => {
    frame.handle.close()
  })
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })
  importButton.addEventListener('click', () => {
    void openLibraryPicker()
  })

  function currentValidation() {
    return validateMaterialDraft(draft, {
      ...(snapshot === null ? {} : { materials: snapshot.materials }),
      ...(currentId === null ? {} : { selfId: currentId }),
    })
  }

  function refresh() {
    const validation = currentValidation()
    paintFieldErrors(fields, validation.errors)
    fieldsError.textContent = validation.errors[0]?.message ?? ''
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.applyButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.apply')
    frame.confirmButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.ok')
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || currentId === null
    importButton.disabled = saving
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    updateUsage()
  }

  function updateUsage() {
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = draft.name.trim() === '' ? '' : '新定义：保存后才会被构件引用。'
      return
    }
    usageText.textContent = `被 ${usageCount(snapshot.usage, 'material', currentId)} 根构件引用。`
  }

  function renderForm() {
    nameInput.value = draft.name
    kindSelect.value = draft.kind
    eInput.value = draft.E
    nuInput.value = draft.nu
    densityInput.value = draft.density
    alphaInput.value = draft.alphaT
    refresh()
  }

  function renderList() {
    const materials = snapshot === null ? [] : snapshot.materials
    renderDefinitionList(frame, materials, snapshot?.usage, 'material', currentId, (id) => {
      if (id === currentId) return
      if (!confirmDiscard()) return
      selectMaterial(id)
    })
  }

  function selectMaterial(id) {
    const materials = snapshot === null ? [] : snapshot.materials
    const material = materials.find((item) => item?.id === id)
    if (material === undefined) return
    currentId = material.id
    draft = materialDraftOf(material)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        noteLine(doc, 'defs-list-error', `读取定义失败：${result?.error?.message ?? '未知原因'}`),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectMaterial(selectId)
      return
    }
    const materials = snapshot.materials ?? []
    if (currentId !== null && materials.some((item) => item?.id === currentId)) {
      selectMaterial(currentId)
    } else if (materials.length > 0) {
      selectMaterial(materials[0].id)
    } else {
      currentId = null
      draft = blankMaterialDraft()
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    paintFieldErrors(fields, validation.errors)
    if (validation.errors.length > 0) {
      fieldsError.textContent = validation.errors[0].message
      setSubmitEnabled(frame, false)
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      material: validation.values,
    }
    let result
    try {
      result = await source.saveMaterial(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'material' } }
    }
    saving = false
    if (!result?.ok) {
      // 服务端错误（重名 / 文档未打开 / 被引用…）：footer 原样显示，窗口不关。
      frame.footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(`已保存材料 ${draft.name || `#${result.id}`}（Ctrl+Z 撤销）`)
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (frame.confirm !== undefined && frame.confirm(`确定删除材料「${name}」？`) !== true) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.saveMaterial({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error), field: 'id' } }
    }
    saving = false
    if (!result?.ok) {
      // 被引用不能删：错误里带引用数；窗口保持打开，用户能先改引用。
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    await reload()
    api.setStatus?.(`已删除材料 ${name}（Ctrl+Z 撤销）`)
  }

  /**
   * `[从库导入…]`：先列材料库条目，选中后调 `source.importDefinition`
   * （服务端 importMaterial）。
   *
   * 为什么先读清单再导入、而不是直接 import：库条目有多个来源（国标混凝土、
   * 钢材…），用户必须先看到"要导入的是哪一条"；预选第一条只省一次点击，
   * 不替用户做决定。
   */
  async function openLibraryPicker() {
    if (saving) return
    importArea.replaceChildren()
    frame.footerError.textContent = ''
    if (typeof source.importDefinition !== 'function' || typeof source.libraries !== 'function') {
      frame.footerError.textContent =
        '当前宿主没有提供库接口（缺 libraries / importDefinition），无法从库导入。'
      return
    }
    const libraries = await source.libraries()
    if (!libraries?.ok) {
      frame.footerError.textContent = libraries?.error?.message ?? '读取库清单失败。'
      return
    }
    const choices = libraryChoices(libraries.libraries, 'material')
    if (choices.length === 0) {
      api.notify?.(
        '当前 profile 没有装配可用的材料库插件（如 @zhuoju36/bio-plugin-library-cn），' +
          '所以「从库导入」没有条目可选。',
        'info',
      )
      return
    }
    const picker = select(doc, 'defs-library-material', choices, choices[0].value)
    picker.style.width = '260px'
    const confirmImport = el(doc, 'button', 'defs-import-confirm-material', '导入')
    confirmImport.type = 'button'
    const cancelImport = el(doc, 'button', 'defs-import-cancel-material', t('dialog.cancel'))
    cancelImport.type = 'button'
    const row = el(doc, 'div', 'defs-import-row-material')
    row.style.cssText = 'display:flex;align-items:center;gap:6px'
    row.append(picker, confirmImport, cancelImport)
    importArea.append(row)
    cancelImport.addEventListener('click', () => importArea.replaceChildren())
    confirmImport.addEventListener('click', () => {
      void runImport(parseLibraryChoice(picker.value))
    })
  }

  async function runImport(choice) {
    if (choice === undefined || saving) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.importDefinition({ kind: 'material', ...choice })
    } catch (error) {
      result = { ok: false, error: { code: 'import-failed', message: messageOf(error), field: 'libraryId' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '导入失败，但服务端没有给出原因。'
      refresh()
      return
    }
    importArea.replaceChildren()
    await reload(result.id)
    api.setStatus?.(`已从库导入材料 #${result.id}（Ctrl+Z 撤销）`)
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  renderForm()
  frame.listNode.append(noteLine(doc, 'defs-list-loading', '正在读取定义…'))
  void (async () => {
    try {
      await reload()
      // 「材料库…」命令要求**直接落到**从库导入：先读定义清单（对话框骨架已经
      // 画出来），再自动展开库选择行。读失败时只留错误，不再叠一个空的导入区。
      if (options.openLibrary === true && !closed) await openLibraryPicker()
    } catch (error) {
      frame.footerError.textContent = `读取定义失败：${messageOf(error)}`
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 截面对话框 ─────────────────────────── */

/**
 * 截面形状的来源：**浏览器默认**从服务端下发的 `bio-struct-analysis` 构建产物里
 * 取内置注册表。
 *
 * 为什么不在前端重写公式：参数表与 `compute()` 是与派生层、库校验共用的唯一
 * 来源；复制一份就会漂移（预览 0.16、实际算 0.14，用户无从判断哪个是真的）。
 *
 * 该函数只返回 `list()` 的结果（纯数据 + 纯函数），并缓存 promise：同一页面
 * 打开两次对话框不会重复下载/求值。
 */
let browserShapesPromise = null
export function loadSectionShapesFromVendor(specifier = '/vendor/bio-struct-analysis/index.js') {
  if (browserShapesPromise === null) {
    browserShapesPromise = import(specifier)
      .then((module) => {
        if (typeof module.createBuiltinSectionShapeRegistry !== 'function') {
          throw new Error(
            '下发的 bio-struct-analysis 构建产物没有 createBuiltinSectionShapeRegistry：' +
              '请确认 pnpm run build 之后重启演示服务。',
          )
        }
        return module.createBuiltinSectionShapeRegistry().list()
      })
      .catch((error) => {
        // 失败不缓存：下次点「截面…」应该重试，而不是永远拿到同一个拒绝值。
        browserShapesPromise = null
        throw error
      })
  }
  return browserShapesPromise
}

/** 解析 `options.shapes`：数组 / 注册表 / 返回数组或 Promise 的函数。 */
async function resolveShapes(input) {
  let value = input
  if (typeof value === 'function') value = await value()
  return editableShapes(value)
}

/**
 * 打开截面定义对话框。
 *
 * @param {object} api 客户端插件 facade
 * @param {{
 *   source?: object,
 *   shapes?: object[] | { list(): object[] } | (() => object[] | Promise<object[]>),
 *   confirm?: (message: string) => boolean,
 *   openLibrary?: boolean,
 * }} [options] `openLibrary: true` 时打开后直接展开「从库导入」
 * @returns {object | undefined} 平台对话框句柄；宿主不支持编辑时返回 undefined
 */
export function openSectionDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    throw new Error('openSectionDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.definitions !== 'function' || typeof source.saveSection !== 'function') {
    api.notify?.(
      '截面定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveSection）。' +
        '请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。',
      'error',
    )
    return undefined
  }

  let snapshot = null
  let shapes = null
  let shapesError = null
  let currentId = null
  let draft = blankSectionDraft([])
  let dirty = false
  let saving = false
  let closed = false

  const frame = createDialogFrame(api, {
    id: DEFINITIONS_DIALOG_IDS.section,
    title: '定义截面',
    ...SECTION_DIALOG_SIZE,
    listTitle: '截面',
    newLabel: '+ 新建',
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: () => {
      if (!confirmDiscard()) return
      currentId = null
      draft = blankSectionDraft(shapes)
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: () => {
      if (!confirmDiscard()) return
      currentId = null
      draft = copySectionDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const doc = frame.doc

  /* ── 字段 ─────────────────────────────────────────────── */

  const nameInput = textInput(doc, 'defs-name', '', '如 400×400 / HW300×300')
  const shapeSelect = el(doc, 'select', 'defs-shape')
  const materialNote = noteLine(doc, 'defs-material', '材料由构件引用决定：本截面本身不绑定材料。')
  const paramsHost = el(doc, 'div', 'defs-params')
  paramsHost.style.cssText = 'display:flex;flex-direction:column;gap:4px'
  const paramsError = noteLine(doc, 'defs-params-error', '')
  paramsError.style.color = '#ff9d9d'

  // 形状预览：参数行的直接下游，跟着同一次 refresh() 刷新（不新增第二套订阅）。
  // 轮廓几何来自纯模块 `section-outline.js`，数值特性仍来自 compute()。
  const outlineBox = el(doc, 'div', 'defs-outline')
  outlineBox.style.cssText =
    'border:1px solid #26313d;border-radius:4px;background:#0b1117;padding:6px 8px;' +
    'height:216px;box-sizing:border-box;display:flex;flex-direction:column;gap:2px'
  const outlineTitle = el(doc, 'div', 'defs-outline-title', t('workbench.section.preview-title'))
  outlineTitle.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
  const outlineBody = el(doc, 'div', 'defs-outline-body')
  outlineBody.style.cssText = 'flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center'
  outlineBox.append(outlineTitle, outlineBody)

  const previewBox = el(doc, 'div', 'defs-preview')
  previewBox.style.cssText =
    'border:1px solid #26313d;border-radius:4px;background:#0f151c;padding:6px 8px;' +
    'min-height:56px;display:flex;flex-direction:column;gap:3px'
  const previewTitle = el(doc, 'div', 'defs-preview-title', '特性预览（compute() 实时计算）')
  previewTitle.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
  const previewBody = el(doc, 'div', 'defs-preview-body')
  previewBody.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px 14px;font:12px system-ui,sans-serif'
  const previewError = el(doc, 'div', 'defs-preview-error')
  previewError.style.cssText = 'color:#ff9d9d;font:11px/1.5 system-ui,sans-serif;display:none'
  previewBox.append(previewTitle, previewBody, previewError)

  const importButton = el(doc, 'button', 'defs-import', '从库导入…')
  importButton.type = 'button'
  importButton.style.cssText =
    'height:22px;padding:0 10px;border:1px solid #26313d;border-radius:4px;' +
    'background:#121922;color:#d8e2ec;font:inherit;font-size:11px;cursor:pointer;align-self:flex-start'
  const importArea = el(doc, 'div', 'defs-import-area')
  importArea.style.cssText = 'display:flex;flex-direction:column;gap:4px'
  const usageText = noteLine(doc, 'defs-usage', '')

  frame.formPane.append(
    fieldRow(doc, '名称', nameInput),
    fieldRow(doc, '形状', shapeSelect),
    materialNote,
    sectionTitle(doc, '参数（由 SectionShapeSpec.params 自动生成）'),
    paramsHost,
    paramsError,
    outlineBox,
    sectionTitle(doc, '特性'),
    previewBox,
    importButton,
    importArea,
    usageText,
  )

  /** 参数输入框：`key → element`（红框定位 & 读值）。 */
  let paramInputs = new Map()
  let paramSpec = null
  let unsupported = null

  /* ── 交互 ─────────────────────────────────────────────── */

  function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return frame.confirm('修改尚未应用，确定丢弃？') === true
  }

  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  shapeSelect.addEventListener('change', () => {
    draft.shape = shapeSelect.value
    paramSpec = findShapeSpec(shapes, draft.shape)
    draft.params = reshapeDraftParams(draft, paramSpec)
    dirty = true
    // 形状切换要重建参数行；保留同名参数值在 reshapeDraftParams 里完成。
    renderParams()
    refresh()
  })

  frame.cancelButton.addEventListener('click', () => {
    frame.handle.close()
  })
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })
  importButton.addEventListener('click', () => {
    void openLibraryPicker()
  })

  function currentValidation() {
    return validateSectionDraft(draft, {
      shapes: shapes ?? [],
      ...(snapshot === null ? {} : { sections: snapshot.sections }),
      ...(currentId === null ? {} : { selfId: currentId }),
    })
  }

  function refresh() {
    const validation = currentValidation()
    const elements = new Map([['name', nameInput], ['shape', shapeSelect]])
    for (const [key, input] of paramInputs) elements.set(`params.${key}`, input)
    paintFieldErrors(elements, validation.errors)
    paramsError.textContent =
      validation.errors.find((error) => String(error.field).startsWith('params'))?.message ?? ''
    setSubmitEnabled(frame, !saving && unsupported === null && validation.errors.length === 0)
    frame.applyButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.apply')
    frame.confirmButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.ok')
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || currentId === null
    importButton.disabled = saving || unsupported !== null
    shapeSelect.disabled = saving || unsupported !== null
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    renderPreview(validation.preview)
    updateUsage()
  }

  /**
   * 画形状轮廓预览。
   *
   * 与特性预览共用 `refresh()` → 本函数这条刷新路径（没有第二套 input 订阅）：
   * 参数行的每次 input 都触发 refresh()，所以轮廓随输入实时重画。
   *
   * 为什么坐标映射放在这里而不是纯模块：纯模块给的是**米**（形心在原点），
   * 预览要把它塞进固定像素 viewBox；缩放/翻转 y 是绘制细节，与几何无关。
   */
  function renderOutline() {
    outlineTitle.textContent = t('workbench.section.preview-title')
    outlineBody.replaceChildren()
    const placeholder = () => {
      const note = el(doc, 'div', 'defs-outline-placeholder', t('workbench.section.preview-placeholder'))
      note.style.cssText =
        'color:#6f8093;font:11px/1.5 system-ui,sans-serif;text-align:center;padding:0 8px'
      outlineBody.append(note)
    }
    // `findShapeSpec` 查不到返回 undefined（查询不是断言）；注册表不可用时
    // 也会走到这里，必须安静显示占位而不是 TypeError。
    if (unsupported !== null || paramSpec === null || paramSpec === undefined) {
      placeholder()
      return
    }
    // 参数行是字符串：空串 = 没填。必填缺参或填了非数 → 占位（校验区另有红框）。
    const numeric = {}
    for (const [key, meta] of Object.entries(paramSpec.params ?? {})) {
      const raw = typeof draft.params?.[key] === 'string' ? draft.params[key] : ''
      if (raw.trim() === '') {
        if (meta.required === true) {
          placeholder()
          return
        }
        continue
      }
      const value = parseNumberText(raw)
      if (!Number.isFinite(value)) {
        placeholder()
        return
      }
      numeric[key] = value
    }
    const outline = sectionOutline(paramSpec.kind, numeric)
    if (outline === null) {
      placeholder()
      return
    }

    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const contour of outline.contours) {
      for (const [x, y] of contour) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    const usableWidth = OUTLINE_VIEW.width - 2 * OUTLINE_VIEW.padding
    const usableHeight = OUTLINE_VIEW.height - 2 * OUTLINE_VIEW.padding
    const scale = Math.min(usableWidth / outline.width, usableHeight / outline.height)
    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2
    const toX = (x) => OUTLINE_VIEW.width / 2 + (x - centerX) * scale
    const toY = (y) => OUTLINE_VIEW.height / 2 - (y - centerY) * scale

    const svg = svgElement(doc, 'svg', {
      viewBox: `0 0 ${OUTLINE_VIEW.width} ${OUTLINE_VIEW.height}`,
      width: '100%',
      height: '100%',
      preserveAspectRatio: 'xMidYMid meet',
      'data-role': 'section-outline',
    })
    svg.setAttribute('style', 'display:block;width:100%;height:100%')

    // 轮廓：所有 contour 放进同一条 path，evenodd 让 ring/box 的内轮廓成为空腔。
    const pathData = outline.contours
      .map(
        (contour) =>
          contour
            .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${toX(x).toFixed(2)} ${toY(y).toFixed(2)}`)
            .join(' ') + ' Z',
      )
      .join(' ')
    const path = svgElement(doc, 'path', { d: pathData, 'data-role': 'outline-path' })
    path.setAttribute('fill', 'rgba(159, 179, 198, 0.22)')
    path.setAttribute('fill-rule', 'evenodd')
    path.setAttribute('stroke', '#9fb3c6')
    path.setAttribute('stroke-width', '1.3')
    path.setAttribute('stroke-linejoin', 'round')
    svg.append(path)

    // 形心轴 u/v（虚线）：轮廓已把形心平移到原点，所以两条线都过原点。
    const axisStyle = {
      stroke: '#5b6b7a',
      'stroke-width': '0.8',
      'stroke-dasharray': '4 4',
      'data-role': 'centroid-axis',
    }
    const uAxis = svgElement(doc, 'line', {
      x1: toX(minX),
      y1: toY(0),
      x2: toX(maxX),
      y2: toY(0),
      ...axisStyle,
    })
    const vAxis = svgElement(doc, 'line', {
      x1: toX(0),
      y1: toY(minY),
      x2: toX(0),
      y2: toY(maxY),
      ...axisStyle,
    })
    svg.append(uAxis, vAxis)
    const axisLabelStyle = {
      fill: '#6f8093',
      'font-size': '9',
      'font-family': 'system-ui,sans-serif',
      'data-role': 'axis-label',
    }
    const uLabel = svgElement(doc, 'text', { x: toX(maxX) + 2, y: toY(0) + 3, ...axisLabelStyle })
    uLabel.textContent = 'u'
    const vLabel = svgElement(doc, 'text', { x: toX(0) + 3, y: toY(maxY) - 2, ...axisLabelStyle })
    vLabel.textContent = 'v'
    svg.append(uLabel, vLabel)

    // 尺寸标注：细线 + 刻度 + 数字（mm）。单位符号 mm 不翻译；数值格式化复用 units.js。
    const dimensions = outlineDimensionSpecs(paramSpec.kind, numeric)
    if (dimensions !== null) {
      const lineStyle = {
        stroke: '#6f8093',
        'stroke-width': '0.8',
        'data-role': 'dimension-line',
      }
      const textStyle = {
        fill: '#7c8b9a',
        'font-size': '9',
        'font-family': 'system-ui,sans-serif',
        'data-role': 'dimension-label',
      }
      const widthSpec = dimensions.width
      const onTop = widthSpec.edge === 'top'
      const widthY = onTop ? toY(maxY) - 16 : toY(minY) + 16
      const widthX1 = toX(widthSpec.from ?? minX)
      const widthX2 = toX(widthSpec.to ?? maxX)
      const widthLine = svgElement(doc, 'line', {
        x1: widthX1,
        y1: widthY,
        x2: widthX2,
        y2: widthY,
        ...lineStyle,
      })
      const widthTick1 = svgElement(doc, 'line', {
        x1: widthX1,
        y1: widthY - 3,
        x2: widthX1,
        y2: widthY + 3,
        ...lineStyle,
      })
      const widthTick2 = svgElement(doc, 'line', {
        x1: widthX2,
        y1: widthY - 3,
        x2: widthX2,
        y2: widthY + 3,
        ...lineStyle,
      })
      const widthText = svgElement(doc, 'text', {
        x: (widthX1 + widthX2) / 2,
        y: onTop ? widthY - 4 : widthY + 11,
        'text-anchor': 'middle',
        ...textStyle,
      })
      widthText.textContent = `${widthSpec.symbol} = ${formatNumber(widthSpec.value * 1000)} mm`

      const heightSpec = dimensions.height
      const heightX = toX(minX) - 16
      const heightLine = svgElement(doc, 'line', {
        x1: heightX,
        y1: toY(minY),
        x2: heightX,
        y2: toY(maxY),
        ...lineStyle,
      })
      const heightTick1 = svgElement(doc, 'line', {
        x1: heightX - 3,
        y1: toY(minY),
        x2: heightX + 3,
        y2: toY(minY),
        ...lineStyle,
      })
      const heightTick2 = svgElement(doc, 'line', {
        x1: heightX - 3,
        y1: toY(maxY),
        x2: heightX + 3,
        y2: toY(maxY),
        ...lineStyle,
      })
      const heightText = svgElement(doc, 'text', {
        x: heightX - 4,
        y: (toY(minY) + toY(maxY)) / 2,
        'text-anchor': 'middle',
        ...textStyle,
      })
      heightText.setAttribute(
        'transform',
        `rotate(-90 ${heightX - 4} ${(toY(minY) + toY(maxY)) / 2})`,
      )
      heightText.textContent = `${heightSpec.symbol} = ${formatNumber(heightSpec.value * 1000)} mm`
      svg.append(
        widthLine,
        widthTick1,
        widthTick2,
        widthText,
        heightLine,
        heightTick1,
        heightTick2,
        heightText,
      )
    }

    outlineBody.append(svg)
  }

  function renderPreview(preview) {
    renderOutline()
    previewBody.replaceChildren()
    previewError.style.display = 'none'
    previewError.textContent = ''
    if (preview?.ok === true) {
      for (const row of preview.rows) {
        const item = el(doc, 'span', 'defs-preview-row')
        item.textContent = `${row.label} ${row.text} ${row.unit}`
        item.title = `${row.label}（${row.unit}）`
        item.dataset['key'] = row.key
        previewBody.append(item)
      }
      return
    }
    // 预览失败（参数非法 / compute 抛错）：红字写在预览区**内部**，
    // 不弹全局错误——用户正在填这一格，错误应该出现在他看的地方。
    previewError.style.display = 'block'
    previewError.textContent = preview?.message ?? '参数不完整，无法计算截面特性。'
  }

  function renderParams() {
    paramsHost.replaceChildren()
    paramInputs = new Map()
    if (unsupported !== null) {
      paramsHost.append(noteLine(doc, 'defs-params-unavailable', unsupported))
      return
    }
    if (paramSpec === null || paramSpec === undefined) return
    for (const row of paramRows(paramSpec, draft.params)) {
      const input = numberInput(doc, `defs-param defs-param-${row.key}`, row.value, 'any')
      input.dataset['param'] = row.key
      input.addEventListener('input', () => {
        draft.params[row.key] = input.value
        dirty = true
        refresh()
      })
      paramInputs.set(row.key, input)
      const label = `${row.label}${row.required ? '' : '（可选）'}`
      paramsHost.append(fieldRow(doc, label, input, row.unit, row.description))
    }
  }

  function updateUsage() {
    updateMaterialNote()
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = draft.name.trim() === '' ? '' : '新定义：保存后才会被构件引用。'
      return
    }
    usageText.textContent = `被 ${usageCount(snapshot.usage, 'section', currentId)} 根构件引用。`
  }

  /** 材料由构件引用决定；这里只**读**当前文档来展示，不改任何东西。 */
  function updateMaterialNote() {
    const base = '材料由构件引用决定：本截面本身不绑定材料。'
    if (currentId === null) {
      materialNote.textContent = base
      return
    }
    let document = null
    try {
      document = typeof source.document === 'function' ? source.document() : null
    } catch {
      document = null
    }
    const members = Array.isArray(document?.members) ? document.members : []
    const used = new Set()
    for (const member of members) {
      if (member?.sectionId !== currentId) continue
      const material = Array.isArray(document?.materials)
        ? document.materials.find((item) => item?.id === member?.materialId)
        : undefined
      used.add(typeof material?.name === 'string' ? material.name : `#${String(member?.materialId ?? '?')}`)
    }
    materialNote.textContent =
      used.size === 0 ? `${base}（暂无构件使用）` : `${base}（当前使用：${[...used].join('、')}）`
  }

  function renderShapeSelect() {
    shapeSelect.replaceChildren()
    const choices = shapeChoices(shapes)
    if (unsupported !== null) {
      // 已存在的形状不在可编辑列表（polygon / composite）：保留一个提示项，
      // 而不是让下拉显示成空、看起来像"没有形状"。
      const option = el(doc, 'option', '', `${draft.shape}（不能在此编辑）`)
      option.value = draft.shape
      option.selected = true
      shapeSelect.append(option)
      shapeSelect.disabled = true
      return
    }
    for (const choice of choices) {
      const option = el(doc, 'option', '', choice.label)
      option.value = choice.value
      if (choice.value === draft.shape) option.selected = true
      shapeSelect.append(option)
    }
    shapeSelect.value = draft.shape
    shapeSelect.disabled = saving
  }

  function detectUnsupported() {
    if (draft.shape === '') {
      unsupported = null
      return
    }
    const spec = findShapeSpec(shapes, draft.shape)
    if (spec === undefined) {
      unsupported =
        draft.shape === 'polygon' || draft.shape === 'composite'
          ? `截面形状「${draft.shape}」需要轮廓/分区数据，不能在本对话框里编辑；` +
            '请用文档层接口修改，或新建一个单材料形状的截面。'
          : `截面形状「${draft.shape}」没有可用的参数表。`
      return
    }
    // polygon / composite 的 spec 在完整注册表里存在，但 editableShapes 会过滤掉；
    // 已经存在的定义仍可能用它们，因此这里显式判断。
    unsupported = null
    if (shapeChoices(shapes).every((choice) => choice.value !== spec.kind)) {
      unsupported =
        spec.kind === 'polygon' || spec.kind === 'composite'
          ? `截面形状「${spec.label ?? spec.kind}」需要轮廓/分区数据，不能在本对话框里编辑。`
          : `截面形状「${spec.label ?? spec.kind}」不在可用形状列表里。`
    }
  }

  function renderForm() {
    nameInput.value = draft.name
    paramSpec = findShapeSpec(shapes, draft.shape)
    detectUnsupported()
    renderShapeSelect()
    renderParams()
    refresh()
  }

  function renderList() {
    const sections = snapshot === null ? [] : snapshot.sections
    renderDefinitionList(frame, sections, snapshot?.usage, 'section', currentId, (id) => {
      if (id === currentId) return
      if (!confirmDiscard()) return
      selectSection(id)
    })
  }

  function selectSection(id) {
    const sections = snapshot === null ? [] : snapshot.sections
    const section = sections.find((item) => item?.id === id)
    if (section === undefined) return
    currentId = section.id
    draft = sectionDraftOf(section)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        noteLine(doc, 'defs-list-error', `读取定义失败：${result?.error?.message ?? '未知原因'}`),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectSection(selectId)
      return
    }
    const sections = snapshot.sections ?? []
    if (currentId !== null && sections.some((item) => item?.id === currentId)) {
      selectSection(currentId)
    } else if (sections.length > 0) {
      selectSection(sections[0].id)
    } else {
      currentId = null
      draft = blankSectionDraft(shapes)
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving || unsupported !== null) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      section: validation.values,
    }
    let result
    try {
      result = await source.saveSection(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'section' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(`已保存截面 ${draft.name || `#${result.id}`}（Ctrl+Z 撤销）`)
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (frame.confirm !== undefined && frame.confirm(`确定删除截面「${name}」？`) !== true) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.saveSection({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error), field: 'id' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    await reload()
    api.setStatus?.(`已删除截面 ${name}（Ctrl+Z 撤销）`)
  }

  /** `[从库导入…]`：先列库条目，选中后调 `source.importDefinition`（服务端 importSection）。 */
  async function openLibraryPicker() {
    if (saving) return
    importArea.replaceChildren()
    frame.footerError.textContent = ''
    if (typeof source.importDefinition !== 'function' || typeof source.libraries !== 'function') {
      frame.footerError.textContent =
        '当前宿主没有提供库接口（缺 libraries / importDefinition），无法从库导入。'
      return
    }
    const libraries = await source.libraries()
    if (!libraries?.ok) {
      frame.footerError.textContent = libraries?.error?.message ?? '读取库清单失败。'
      return
    }
    const choices = libraryChoices(libraries.libraries, 'section')
    if (choices.length === 0) {
      api.notify?.(
        '当前 profile 没有装配可用的截面库插件（如 @zhuoju36/bio-plugin-library-cn），' +
          '所以「从库导入」没有条目可选。',
        'info',
      )
      return
    }
    const picker = select(doc, 'defs-library', choices, choices[0].value)
    picker.style.width = '260px'
    const confirmImport = el(doc, 'button', 'defs-import-confirm', '导入')
    confirmImport.type = 'button'
    const cancelImport = el(doc, 'button', 'defs-import-cancel', t('dialog.cancel'))
    cancelImport.type = 'button'
    const row = el(doc, 'div', 'defs-import-row')
    row.style.cssText = 'display:flex;align-items:center;gap:6px'
    row.append(picker, confirmImport, cancelImport)
    importArea.append(row)
    cancelImport.addEventListener('click', () => importArea.replaceChildren())
    confirmImport.addEventListener('click', () => {
      void runImport(parseLibraryChoice(picker.value))
    })
  }

  async function runImport(choice) {
    if (choice === undefined || saving) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.importDefinition({ kind: 'section', ...choice })
    } catch (error) {
      result = { ok: false, error: { code: 'import-failed', message: messageOf(error), field: 'libraryId' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '导入失败，但服务端没有给出原因。'
      refresh()
      return
    }
    importArea.replaceChildren()
    await reload(result.id)
    api.setStatus?.(`已从库导入截面 #${result.id}（Ctrl+Z 撤销）`)
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  nameInput.value = draft.name
  renderShapeSelect()
  renderParams()
  refresh()
  frame.listNode.append(noteLine(doc, 'defs-list-loading', '正在读取定义…'))

  // 形状注册表可能来自动态 import（浏览器）或注入（测试）：先画骨架，再填。
  void (async () => {
    try {
      shapes = await resolveShapes(options.shapes ?? loadSectionShapesFromVendor)
      shapesError = null
    } catch (error) {
      shapes = []
      shapesError = messageOf(error)
    }
    if (closed) return
    if (shapesError !== null) {
      frame.footerError.textContent =
        `截面形状注册表不可用：${shapesError}` +
        '（请确认 pnpm run build 之后重启演示服务，或由宿主注入 shapes）'
    }
    draft = blankSectionDraft(shapes)
    renderForm()
    try {
      await reload()
      // 「截面库…」命令要求打开后**直接落到**从库导入（形状注册表就绪、定义
      // 清单已读，导入完成后的刷新路径才是完整的）。
      if (options.openLibrary === true && !closed) await openLibraryPicker()
    } catch (error) {
      frame.footerError.textContent = `读取定义失败：${messageOf(error)}`
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 宿主数据源 ─────────────────────────── */

/**
 * 找到定义编辑用的数据源。
 *
 * 与工作台面板同一个约定：`api.structWorkbench`（宿主注入的只读快照 + 扩展命令）
 * 优先，其次 `api.structAnalysis`（同进程装配）。两者都缺时返回 undefined，
 * 由调用方给出"宿主未接线"的可操作提示，而不是假装能编辑。
 */
function resolveSource(api, options) {
  const candidates = [options.source, api.structWorkbench, api.structAnalysis]
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    if (typeof candidate === 'object' || typeof candidate === 'function') return candidate
  }
  return undefined
}
