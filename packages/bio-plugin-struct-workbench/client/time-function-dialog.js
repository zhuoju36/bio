/**
 * **时程函数对话框**：SAP2000 风格「时程函数」的新建 / 编辑 / 删除。
 *
 * 布局与材料 / 截面定义对话框同构：左列表 + 右表单 + footer（应用 / 确定 / 取消）。
 *
 * | 字段 | 说明 |
 * |---|---|
 * | 名称 | 工况按名字引用，必须唯一 |
 * | 类型 | 常数 / 线性 / 简谐 / 表格（与内核 `TimeSeries` 一一对应） |
 * | a / b / c | 闭式波形的参数；表格类型切换为时间-幅值点编辑器 |
 * | 备注 | 只做标注，不影响计算 |
 * | 曲线预览 | 简单 SVG，至少画出形状（不承诺工程精度） |
 *
 * ## 为什么表单项是"常驻行 + 按类型显隐"
 *
 * 切换类型时重建整个表单会丢掉用户刚输入的名字、也会让焦点跳走。这里把 a/b/c
 * 行一次性建好、只改标签与显隐；表格编辑器只在 `kind: 'table'` 时挂载，
 * 与工况对话框的表格编辑器是**同一个组件**（`createTableEditor`）。
 *
 * ## 校验分两层
 *
 * 客户端校验只做即时反馈（空名 / 重名 / 数值 / 表格点），服务端
 * （`POST /api/struct/definitions/time-function`）才是权威：它复用契约包的
 * `inspectTimeFunctionWaveform`，与文档校验、派生层同一份实现。
 * 服务端错误原样显示在 footer，**不关闭窗口**。
 */

import { canOpenDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'

import { TIME_SERIES_KIND_OPTIONS, createTableEditor } from './case-dialog.js'
import {
  createDialogFrame,
  setSubmitEnabled,
} from './definitions-dialog.js'
import {
  createDialogKit,
  ensureDialogFormStyles,
  messageOf,
} from './load-editor-dialog.js'
import { tablePointsFromRows, tableRowsFromPoints } from './time-series-table.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const TIME_FUNCTION_DIALOG_ID = 'struct-workbench.definitions.time-function'

const DIALOG_SIZE = { size: 'xwide' }

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** 与 `document.ts` 的 `TIME_SERIES_KINDS` 同值；界面只做显示。 */
const FUNCTION_KINDS = ['const', 'linear', 'trig', 'table']

/** 解析输入框文本为有限数；空串 / 非数返回 undefined。 */
function numberFromText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '') return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** 数值 → 输入框文本；非有限值退回空串（不编造 0）。 */
function textOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** 一条空草稿：默认简谐 1 Hz（周期 b=1 s），让预览立刻有形状。 */
export function blankTimeFunctionDraft() {
  return { name: '', kind: 'trig', a: '1', b: '1', c: '0', points: [], note: '' }
}

/** 新建时程函数：沿用合法的 1 Hz 简谐默认，并生成唯一名称。 */
export function newTimeFunctionDraft(options = {}) {
  const draft = blankTimeFunctionDraft()
  draft.name = uniqueDefinitionName(
    t('workbench.default-name.time-function'),
    options.existingNames,
  )
  return draft
}

/** 文档里的时程函数 → 编辑草稿。 */
export function timeFunctionDraftOf(timeFunction) {
  const draft = blankTimeFunctionDraft()
  if (timeFunction === null || typeof timeFunction !== 'object') return draft
  return {
    name: typeof timeFunction.name === 'string' ? timeFunction.name : '',
    kind: FUNCTION_KINDS.includes(timeFunction.kind) ? timeFunction.kind : 'trig',
    a: textOf(timeFunction.a),
    b: textOf(timeFunction.b),
    c: textOf(timeFunction.c),
    points: tableRowsFromPoints(timeFunction.points),
    note: typeof timeFunction.note === 'string' ? timeFunction.note : '',
  }
}

/** 复制草稿（「复制」按钮用）。 */
export function copyTimeFunctionDraft(draft) {
  return {
    ...draft,
    name: draft.name.trim() === '' ? '' : t('workbench.auto.11ed043c6f', { p0: draft.name }),
    points: Array.isArray(draft.points) ? draft.points.map((row) => ({ ...row })) : [],
  }
}

/** 类型 → 中文名（与工况对话框同一套词条）。 */
export function kindLabelOf(kind) {
  const option = TIME_SERIES_KIND_OPTIONS.find((candidate) => candidate.value === kind)
  return option === undefined ? String(kind) : option.label
}

/**
 * 参数摘要（列表 / 模型树共用）：`简谐 a=1, b=1s` 这类一眼能认出的短文本。
 *
 * 文本只做导航提示，精确值在表单里；因此不追求覆盖全部字段。
 */
export function timeFunctionSummary(timeFunction) {
  if (timeFunction === null || typeof timeFunction !== 'object') return ''
  const kind = FUNCTION_KINDS.includes(timeFunction.kind) ? timeFunction.kind : '?'
  const a = numberFromText(timeFunction.a)
  const b = numberFromText(timeFunction.b)
  const c = numberFromText(timeFunction.c)
  if (kind === 'table') {
    const count = Array.isArray(timeFunction.points) ? timeFunction.points.length : 0
    return t('workbench.auto.27a203cc43', { p0: count })
  }
  if (kind === 'const') return `a=${a ?? '?'}`
  if (kind === 'linear') return `a=${a ?? '?'}, b=${b ?? '?'} /s`
  return `a=${a ?? '?'}, b=${b ?? '?'} s${c === undefined ? '' : `, c=${c}`}`
}

/** 名称 + 类型 + 参数的一行摘要（模型树行 / 列表项）。 */
export function timeFunctionRowLabel(timeFunction) {
  const name =
    typeof timeFunction?.name === 'string' && timeFunction.name !== ''
      ? timeFunction.name
      : t('workbench.tree.unnamed')
  return `${name} · ${kindLabelOf(timeFunction?.kind)} · ${timeFunctionSummary(timeFunction)}`
}

/**
 * 草稿校验（返回 `{ field, message }[]`，空数组 = 可提交）。
 *
 * 与契约包同一套规则，但错误落在**表单控件**上；面对畸形草稿不抛异常。
 */
export function timeFunctionDraftErrors(draft, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    push('name', t('workbench.time-function.name-empty'))
  } else {
    const functions = Array.isArray(options.functions) ? options.functions : []
    const selfId = options.selfId
    if (
      functions.some(
        (item) =>
          item !== null &&
          typeof item === 'object' &&
          item.id !== selfId &&
          typeof item.name === 'string' &&
          item.name.trim() === name,
      )
    ) {
      push('name', t('workbench.time-function.name-duplicate', { name: JSON.stringify(name) }))
    }
  }

  const kind = draft?.kind
  if (!FUNCTION_KINDS.includes(kind)) {
    push('kind', t('workbench.time-function.kind-invalid', { kind: JSON.stringify(kind) }))
    return errors
  }

  if (kind === 'table') {
    const parsed = tablePointsFromRows(draft?.points)
    if (parsed.error !== undefined) push('points', parsed.error.message)
  } else {
    const a = numberFromText(draft?.a)
    if (a === undefined) push('a', t('workbench.time-function.a-invalid'))
    const b = numberFromText(draft?.b)
    if (kind === 'linear' && b === undefined) push('b', t('workbench.time-function.b-invalid'))
    if (kind === 'trig' && (b === undefined || b <= 0)) push('b', t('workbench.time-function.period-invalid'))
    if (draft?.c !== undefined && String(draft.c).trim() !== '' && numberFromText(draft.c) === undefined) {
      push('c', t('workbench.time-function.c-invalid'))
    }
  }
  if (draft?.note !== undefined && typeof draft.note !== 'string') {
    push('note', t('workbench.time-function.note-invalid'))
  }
  return errors
}

/**
 * 草稿 → 请求体里的 `timeFunction`（假定已通过校验）。
 *
 * 只写该类型真正用到的字段：table 不写 a/b/c，const 不写 b/c——否则用户会
 * 以为它们生效了（内核根本不读）。
 */
export function timeFunctionFromDraft(draft) {
  const name = String(draft?.name ?? '').trim()
  const kind = FUNCTION_KINDS.includes(draft?.kind) ? draft.kind : 'const'
  const note = typeof draft?.note === 'string' ? draft.note.trim() : ''
  if (kind === 'table') {
    const parsed = tablePointsFromRows(draft?.points)
    if (parsed.error !== undefined) throw new Error(parsed.error.message)
    return { name, kind, points: parsed.points, ...(note === '' ? {} : { note }) }
  }
  const a = numberFromText(draft?.a)
  if (a === undefined) throw new Error(t('workbench.auto.0fc91fce52'))
  if (kind === 'const') return { name, kind, a, ...(note === '' ? {} : { note }) }
  const b = numberFromText(draft?.b)
  if (b === undefined) throw new Error(t('workbench.auto.608dd90ebd'))
  const c = numberFromText(draft?.c)
  return {
    name,
    kind,
    a,
    b,
    ...(kind === 'trig' && c !== undefined ? { c } : {}),
    ...(note === '' ? {} : { note }),
  }
}

/**
 * 采样一段波形，供曲线预览（不用于计算）。
 *
 * - 表格：直接用采样点（点不足 / 非法时返回错误）；
 * - 简谐：画 3 个周期（b > 0 时），否则 1 s 示意；
 * - 常数 / 线性：画 0–1 s（线性波形的"形状"在任意等长窗口上一致）。
 *
 * @returns {{ points: {t:number,a:number}[], timeSpan: number, error?: string }}
 */
export function sampleTimeFunction(draft) {
  const kind = FUNCTION_KINDS.includes(draft?.kind) ? draft.kind : 'const'
  if (kind === 'table') {
    const parsed = tablePointsFromRows(draft?.points)
    if (parsed.error !== undefined) {
      return { points: [], timeSpan: 0, error: parsed.error.message }
    }
    return {
      points: parsed.points.map((point) => ({ t: point.t, a: point.a })),
      timeSpan: parsed.points.length > 0 ? parsed.points[parsed.points.length - 1].t : 0,
    }
  }
  const a = numberFromText(draft?.a)
  if (a === undefined) {
    return { points: [], timeSpan: 0, error: t('workbench.time-function.a-invalid') }
  }
  if (kind === 'const') {
    return { points: [{ t: 0, a }, { t: 1, a }], timeSpan: 1 }
  }
  const b = numberFromText(draft?.b)
  if (kind === 'linear') {
    if (b === undefined) {
      return { points: [], timeSpan: 0, error: t('workbench.time-function.b-invalid') }
    }
    return {
      points: [0, 1].map((time) => ({ t: time, a: a + b * time })),
      timeSpan: 1,
    }
  }
  // trig
  if (b === undefined || b <= 0) {
    return { points: [], timeSpan: 0, error: t('workbench.time-function.period-invalid') }
  }
  const c = numberFromText(draft?.c) ?? 0
  const timeSpan = b * 3
  const samples = 120
  const points = []
  for (let index = 0; index <= samples; index += 1) {
    const time = (timeSpan * index) / samples
    points.push({ t: time, a: a * Math.sin((2 * Math.PI * time) / b + c) })
  }
  return { points, timeSpan }
}

/** SVG 元素：真实 DOM 必须用命名空间创建。 */
function svgElement(doc, tag, attributes = {}) {
  const node =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NAMESPACE, tag)
      : doc.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

/** 把采样结果画进 SVG（viewBox 320×120，留 24px 内边距）。 */
export function renderTimeFunctionPreview(doc, host, draft, kit) {
  const ui = kit ?? createDialogKit(null, doc)
  host.replaceChildren()
  const sampled = sampleTimeFunction(draft)
  if (sampled.error !== undefined) {
    host.append(ui.note('tf-preview-error', sampled.error, 'error'))
    return
  }
  const width = 320
  const height = 120
  const padding = 24
  let minA = Math.min(...sampled.points.map((point) => point.a))
  let maxA = Math.max(...sampled.points.map((point) => point.a))
  if (!Number.isFinite(minA) || !Number.isFinite(maxA)) return
  if (minA === maxA) {
    minA -= 1
    maxA += 1
  }
  const spanA = maxA - minA
  const spanT = sampled.timeSpan > 0 ? sampled.timeSpan : 1
  const toX = (time) => padding + (time / spanT) * (width - 2 * padding)
  const toY = (value) => height - padding - ((value - minA) / spanA) * (height - 2 * padding)

  const svg = svgElement(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'tf-preview-svg',
    role: 'img',
    'aria-label': t('workbench.auto.ed5b050cfb'),
  })

  // 零线（a=0）：让用户一眼看出波形是否过零。
  if (minA <= 0 && maxA >= 0) {
    const zeroLine = svgElement(doc, 'line', {
      x1: padding,
      y1: toY(0),
      x2: width - padding,
      y2: toY(0),
      stroke: 'currentColor',
      'stroke-width': 1,
      'stroke-dasharray': '3 3',
    })
    zeroLine.setAttribute('class', 'tf-preview-zero')
    svg.append(zeroLine)
  }
  const polyline = svgElement(doc, 'polyline', {
    points: sampled.points.map((point) => `${toX(point.t)},${toY(point.a)}`).join(' '),
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.6,
    'stroke-linejoin': 'round',
  })
  polyline.setAttribute('class', 'tf-preview-curve')
  svg.append(polyline)

  const axisText = (x, y, text, anchor) => {
    const node = svgElement(doc, 'text', {
      x,
      y,
      fill: 'currentColor',
      'font-size': 9,
      'font-family': 'system-ui,sans-serif',
      'text-anchor': anchor,
    })
    node.setAttribute('class', 'tf-preview-axis')
    node.textContent = text
    return node
  }
  svg.append(
    axisText(padding, height - 6, '0', 'start'),
    axisText(width - padding, height - 6, `${sampled.timeSpan.toFixed(3)} s`, 'end'),
    axisText(2, toY(maxA) + 4, maxA.toPrecision(3), 'start'),
    axisText(2, toY(minA) - 2, minA.toPrecision(3), 'start'),
  )
  host.append(svg)
  host.append(
    ui.note(
      'tf-preview-caption',
      t('workbench.time-function.preview-caption', { span: sampled.timeSpan.toPrecision(3) }),
      'muted',
    ),
  )
}

/**
 * 打开时程函数对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{source?: object, store?: object, timeFunction?: object,
 *   confirm?: (message: string) => boolean, onSaved?: () => void}} [options]
 *   `timeFunction` 给出时打开后直接选中该函数（模型树点击行用）。
 */
export function openTimeFunctionDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(
      'openTimeFunctionDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。',
    )
  }
  const source =
    options.source ?? (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (
    source === undefined ||
    typeof source.definitions !== 'function' ||
    typeof source.saveTimeFunction !== 'function'
  ) {
    api.notify?.(t('workbench.time-function.no-source'), 'error')
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = newTimeFunctionDraft()
  let dirty = false
  let saving = false
  let closed = false
  let tableEditor = null

  const frame = createDialogFrame(api, {
    id: TIME_FUNCTION_DIALOG_ID,
    title: t('workbench.time-function.dialog-title'),
    ...DIALOG_SIZE,
    listTitle: t('workbench.time-function.list-title'),
    newLabel: t('workbench.time-function.new'),
    store: options.store,
    onLockChange: () => refresh(),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      const existingNames = Array.isArray(snapshot?.timeFunctions)
        ? snapshot.timeFunctions.map((item) => item?.name)
        : []
      currentId = null
      draft = newTimeFunctionDraft({ existingNames })
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copyTimeFunctionDraft(draft)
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

  const kit = createDialogKit(api, doc)
  ensureDialogFormStyles(api, doc)
  const nameInput = kit.text({
    className: 'tf-name',
    value: draft.name,
    placeholder: t('workbench.time-function.name-placeholder'),
  })
  const kindSelect = kit.select({
    className: 'tf-kind',
    options: TIME_SERIES_KIND_OPTIONS,
    value: draft.kind,
  })
  const aInput = kit.number({ className: 'tf-a', value: draft.a })
  const bInput = kit.number({ className: 'tf-b', value: draft.b })
  const cInput = kit.number({ className: 'tf-c', value: draft.c })
  const noteInput = kit.text({
    className: 'tf-note',
    value: draft.note,
    placeholder: t('workbench.time-function.note-placeholder'),
  })

  const nameField = kit.field({ label: t('workbench.time-function.name'), control: nameInput })
  const kindField = kit.field({ label: t('workbench.time-function.kind'), row: true, control: kindSelect })
  const aRow = kit.field({ label: t('workbench.time-function.a'), row: true, control: aInput, className: 'tf-a-row' })
  // b 在不同类型下是斜率或周期：标签写成两者兼顾的短句，避免切换类型时重建行。
  const bRow = kit.field({ label: t('workbench.time-function.b'), row: true, control: bInput, className: 'tf-b-row' })
  const cRow = kit.field({
    label: t('workbench.time-function.phase-c'),
    row: true,
    control: cInput,
    className: 'tf-c-row',
  })
  const tableHost = kit.element('div', 'tf-table-host')
  const previewHost = kit.element('div', 'bio-form-preview tf-preview-host')
  const fieldsError = kit.note('tf-fields-error', '', 'error')
  fieldsError.hidden = true
  const usageText = kit.note('tf-usage', '', 'muted')

  const kernelNote = kit.note('tf-kernel-note', t('workbench.time-function.kernel-note'), 'muted')
  const previewTitle = kit.element('div', 'tf-preview-title', t('workbench.time-function.preview'))
  previewTitle.className = 'tf-preview-title bio-form-inline-title'

  frame.formPane.append(
    nameField.element,
    kindField.element,
    kernelNote,
    aRow.element,
    bRow.element,
    cRow.element,
    tableHost,
    kit.field({ label: t('workbench.time-function.note'), control: noteInput }).element,
    fieldsError,
    usageText,
    previewTitle,
    previewHost,
  )

  const fields = new Map([
    ['name', { control: nameInput, field: nameField }],
    ['kind', { control: kindSelect, field: kindField }],
    ['a', { control: aInput, field: aRow }],
    ['b', { control: bInput, field: bRow }],
    ['c', { control: cInput, field: cRow }],
    ['note', { control: noteInput, field: null }],
  ])

  /* ── 交互 ─────────────────────────────────────────────── */

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (
      (await frame.confirm(t('workbench.time-function.discard'), {
        title: t('workbench.auto.136cebc3ef'),
        detail: t('workbench.auto.84996bcbfb'),
        confirmLabel: t('workbench.auto.8968277972'),
        tone: 'danger',
      })) === true
    )
  }

  for (const [field, entry] of fields) {
    if (entry.control === kindSelect) continue
    entry.control.native.addEventListener('input', () => {
      draft[field] = entry.control.value
      dirty = true
      refresh()
    })
    entry.control.native.addEventListener('change', () => {
      draft[field] = entry.control.value
      dirty = true
      refresh()
    })
  }
  kindSelect.native.addEventListener('change', () => {
    draft.kind = kindSelect.value
    dirty = true
    renderForm()
    renderList()
  })
  frame.cancelButton.addEventListener('click', () => frame.handle.close())
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  function currentValidation() {
    return {
      errors: timeFunctionDraftErrors(draft, {
        ...(snapshot === null ? {} : { functions: snapshot.timeFunctions }),
        ...(currentId === null ? {} : { selfId: currentId }),
      }),
    }
  }

  function updateUsage() {
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = t('workbench.time-function.new-note')
      return
    }
    const count = snapshot.usage?.functions?.[String(currentId)] ?? 0
    usageText.textContent = t('workbench.time-function.usage', { count })
  }

  function refresh() {
    const validation = currentValidation()
    const firstByField = new Map()
    for (const error of validation.errors) {
      if (!firstByField.has(error.field)) firstByField.set(error.field, error.message)
    }
    for (const [field, entry] of fields) {
      const invalid = firstByField.has(field)
      entry.control.setInvalid(invalid)
      entry.field?.setError(invalid ? firstByField.get(field) : '')
    }
    const firstUnfielded = validation.errors.find((error) => !fields.has(error.field))
    fieldsError.textContent = firstUnfielded?.message ?? ''
    fieldsError.hidden = firstUnfielded === undefined
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || frame.locked || currentId === null
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    updateUsage()
    renderTimeFunctionPreview(doc, previewHost, draft, kit)
  }

  /** 按类型显隐参数行 + 挂载 / 卸载表格编辑器。 */
  function renderForm() {
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    aInput.setValue(draft.a)
    bInput.setValue(draft.b)
    cInput.setValue(draft.c)
    noteInput.setValue(draft.note)
    const kind = draft.kind
    aRow.setVisible(kind !== 'table')
    bRow.setVisible(kind !== 'table' && kind !== 'const')
    cRow.setVisible(kind === 'trig')
    // 表格编辑器只在表格类型下挂载；切走时清掉，避免下一类型看到上一段数据。
    tableEditor = null
    tableHost.replaceChildren()
    if (kind === 'table') {
      if (!Array.isArray(draft.points)) draft.points = []
      tableEditor = createTableEditor(doc, {
        prefix: 'tf-table',
        rows: draft.points,
        dtText: () => '0.01',
        kit,
        onChange: (nextRows) => {
          draft.points = nextRows
          dirty = true
          // 增删行 / 粘贴 / 导入会改变行数：重建表格（单格编辑走 onEdit，不重建）。
          renderForm()
        },
        onEdit: () => {
          dirty = true
          refresh()
        },
      })
      tableHost.append(tableEditor.block)
    }
    refresh()
  }

  function renderList() {
    const functions = snapshot === null ? [] : (snapshot.timeFunctions ?? [])
    frame.setListCount(functions.length)
    frame.listNode.replaceChildren()
    if (functions.length === 0) {
      frame.listNode.append(
        kit.note('bio-dialog-list-empty tf-list-empty', t('workbench.time-function.empty')),
      )
      return
    }
    for (const timeFunction of functions) {
      const count = snapshot?.usage?.functions?.[String(timeFunction?.id)] ?? 0
      const row = kit.button({
        label: t('workbench.time-function.list-item', {
          label: timeFunctionRowLabel(timeFunction),
          count,
        }),
        className: 'tf-list-item bio-dialog-list-item',
        variant: 'ghost',
        onClick: () => {
          if (timeFunction?.id === currentId) return
          // P155：确认是异步消息对话框，回调改成 async。
          void (async () => {
            if (!(await confirmDiscard())) return
            selectFunction(timeFunction?.id)
          })()
        },
      })
      row.element.value = String(timeFunction?.id ?? '')
      if (timeFunction?.id === currentId) row.element.className += ' is-active'
      frame.listNode.append(row.element)
    }
  }

  function selectFunction(id) {
    const functions = snapshot === null ? [] : (snapshot.timeFunctions ?? [])
    const timeFunction = functions.find((item) => item?.id === id)
    if (timeFunction === undefined) return
    currentId = timeFunction.id
    draft = timeFunctionDraftOf(timeFunction)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        kit.note('tf-list-error', t('workbench.time-function.load-failed', {
          message: result?.error?.message ?? '?',
        }), 'error'),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectFunction(selectId)
      return
    }
    const functions = snapshot.timeFunctions ?? []
    if (currentId !== null && functions.some((item) => item?.id === currentId)) {
      selectFunction(currentId)
    } else if (functions.length > 0) {
      selectFunction(functions[0].id)
    } else {
      currentId = null
      draft = newTimeFunctionDraft()
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    let definition
    try {
      definition = timeFunctionFromDraft(draft)
    } catch (error) {
      frame.footerError.textContent = messageOf(error)
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      timeFunction: definition,
    }
    let result
    try {
      result = await source.saveTimeFunction(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? t('workbench.time-function.save-failed')
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(
      t('workbench.time-function.saved', { name: definition.name, id: result.id }),
    )
    options.onSaved?.()
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(t('workbench.time-function.delete-confirm', { name }), {
        title: t('workbench.auto.89dfaf8441'),
        detail: t('workbench.auto.c0717af248'),
        confirmLabel: t('workbench.auto.8b640daf84'),
        tone: 'danger',
      })) !== true
    ) {
      return
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.saveTimeFunction({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      // 被时程工况引用时服务端会点名工况：原样显示，窗口保持打开让用户去改引用。
      frame.footerError.textContent = result?.error?.message ?? t('workbench.time-function.delete-failed')
      refresh()
      return
    }
    dirty = false
    currentId = null
    draft = newTimeFunctionDraft()
    await reload(undefined)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.time-function.deleted', { name }))
  }

  void reload(options.timeFunction?.id)
  return frame.handle
}
