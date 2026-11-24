/**
 * **荷载组合对话框**：名称 / 叠加方式 / 规范类别 / 工况分项。
 *
 * ## 为什么 `kind` 与 `category` 是两个字段
 *
 * ADR-0024 §4 把 `kind` 定成**数学**叠加方式（`linear-add` / `envelope` /
 * `absolute-add` / `srss`）；P3 新增的 `category` 是**规范**类别（基本 / 标准 /
 * 准永久 / 其它）。同一条 `envelope` 既可能是标准组合，也可能是准永久组合：
 * 叠加方式相同、规范口径不同。合成一个字段会丢掉其中一半信息，而"分项系数怎么
 * 取、计算书按哪一章出"正是靠规范类别决定的。
 *
 * ## `linear-add` 引用非线性 / 时程工况是 error（不是 warning）
 *
 * ADR-0024 §4：叠加在物理上无效，必须串联（`continuesFrom`）而不是相加。
 * 本对话框**就地**报错（不等保存后由服务端拒绝），同时服务端仍会把候选文档交给
 * `validateProjectDocument` 复核——界面漏判时服务端拦得住。
 *
 * ## 规范类别缺省是「未分类」，不是 `other`
 *
 * 不替用户猜规范口径：`category` 在文档层是可选字段，缺省 = 未分类（界面显示
 * 「未分类」）。用户选了具体类别才写进文档，且该字段进 `inputHash`
 * （改类别会让旧结果过期，ADR-0024 §4）。
 */

import { t } from './i18n.js'

import {
  button,
  el,
  fieldRow,
  messageOf,
  noteLine,
  numberInput,
  resolveSource,
  select,
  setInvalid,
  textInput,
} from './load-editor-dialog.js'
import { CASE_TYPE_LABELS } from './case-dialog.js'

/** 对话框稳定 id。 */
export const COMBINATION_DIALOG_ID = 'struct-workbench.combination'

const SMALL_BUTTON_STYLE =
  'height:20px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
  'background:#121922;color:#d8e2ec;font-size:11px;cursor:pointer'

/** 叠加方式（`CombinationKind`）。 */
export const COMBINATION_KIND_OPTIONS = Object.freeze([
  {
    value: 'linear-add',
    get label() { return t('workbench.combination.kind.linear-add') },
    get title() { return t('workbench.combination.kind.linear-add-hint') },
  },
  {
    value: 'envelope',
    get label() { return t('workbench.combination.kind.envelope') },
    get title() { return t('workbench.combination.kind.envelope-hint') },
  },
  {
    value: 'absolute-add',
    get label() { return t('workbench.combination.kind.absolute-add') },
    get title() { return t('workbench.combination.kind.absolute-add-hint') },
  },
  {
    value: 'srss',
    get label() { return t('workbench.combination.kind.srss') },
    get title() { return t('workbench.combination.kind.srss-hint') },
  },
])

/** 规范类别（`CombinationCategory`，P3 新增）。`''` = 未分类（不写字段）。 */
export const COMBINATION_CATEGORY_OPTIONS = Object.freeze([
  { value: '', get label() { return t('workbench.combination.category.uncategorized') } },
  { value: 'fundamental', get label() { return t('workbench.fundamental') } },
  { value: 'characteristic', get label() { return t('workbench.characteristic') } },
  { value: 'quasi-permanent', get label() { return t('workbench.quasi-permanent') } },
  { value: 'other', get label() { return t('workbench.combination.category.other') } },
])

/** 组合种类显示名（与 `loads.js` 的旧 v3 标签不是一回事：这里只认 v4 数学种类）。 */
export const COMBINATION_KIND_LABELS = Object.freeze({
  get 'linear-add'() { return t('workbench.combination.kind.linear-add') },
  get envelope() { return t('workbench.combination.kind.envelope') },
  get 'absolute-add'() { return t('workbench.combination.kind.absolute-add') },
  get srss() { return t('workbench.combination.kind.srss-label') },
})

/** 规范类别显示名。 */
export const COMBINATION_CATEGORY_LABELS = Object.freeze({
  get fundamental() { return t('workbench.fundamental') },
  get characteristic() { return t('workbench.characteristic') },
  get 'quasi-permanent'() { return t('workbench.quasi-permanent') },
  get other() { return t('workbench.combination.category.other') },
})

/** 一条空组合草稿。系数保留用户键入原文（字符串）。 */
export function blankCombinationDraft(overrides = {}) {
  return {
    name: '',
    kind: 'linear-add',
    /** `''` = 未分类（文档里不写 category）。 */
    category: '',
    /** `[{ caseName, factor }]`；factor 是字符串。 */
    factors: [],
    ...overrides,
  }
}

/** 从文档里的一条既有组合生成草稿。 */
export function draftFromCombination(combination) {
  const factors = combination?.factors
  const rows = []
  if (factors !== null && typeof factors === 'object' && !Array.isArray(factors)) {
    for (const [caseName, factor] of Object.entries(factors)) {
      rows.push({ caseName, factor: String(factor) })
    }
  }
  return blankCombinationDraft({
    name: typeof combination?.name === 'string' ? combination.name : '',
    kind: typeof combination?.kind === 'string' ? combination.kind : 'linear-add',
    category: typeof combination?.category === 'string' ? combination.category : '',
    factors: rows,
  })
}

/** 文档里的工况名 → 工况（畸形条目跳过）。 */
function casesByName(document) {
  const map = new Map()
  const list = Array.isArray(document?.loadCases) ? document.loadCases : []
  for (const loadCase of list) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    if (typeof loadCase.name === 'string' && loadCase.name !== '') map.set(loadCase.name, loadCase)
  }
  return map
}

/** 有限数解析（空串 / 非数 → `undefined`）。 */
function numberFromText(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/**
 * 草稿校验：返回 `{ field, message }[]`（空数组 = 可提交）。
 *
 * 关键判定只有一条是"物理"的：`linear-add` 引用非线性 / 时程工况 → error
 * （ADR-0024 §4）。其余是形状与引用完整性。
 */
export function combinationDraftErrors(draft, document, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const editingName =
    typeof options.editingName === 'string' && options.editingName !== ''
      ? options.editingName
      : undefined
  const known = casesByName(document)

  const name = String(draft?.name ?? '').trim()
  if (name === '') {
    push('name', t('workbench.combination.name-empty'))
  } else if (name !== editingName && known.has(name)) {
    push(
      'name',
      t('workbench.combination.name-taken', { name: JSON.stringify(name) }),
    )
  }

  const kind = draft?.kind
  if (!COMBINATION_KIND_OPTIONS.some((option) => option.value === kind)) {
    push('kind', t('workbench.combination.kind-unknown', { kind: JSON.stringify(kind) }))
  }
  const category = draft?.category
  if (category !== '' && category !== undefined && !Object.hasOwn(COMBINATION_CATEGORY_LABELS, category)) {
    push(
      'category',
      t('workbench.combination.category-unknown', { category: JSON.stringify(category) }),
    )
  }

  const rows = Array.isArray(draft?.factors) ? draft.factors : []
  if (rows.length === 0) {
    push('factors', t('workbench.combination.empty'))
  }
  const seen = new Set()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? {}
    const caseName = String(row.caseName ?? '').trim()
    if (caseName === '') {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.factor-no-case', { index: index + 1 }),
      )
    } else if (!known.has(caseName)) {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.factor-unknown-case', { case: JSON.stringify(caseName) }),
      )
    } else if (seen.has(caseName)) {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.factor-duplicate', { case: JSON.stringify(caseName) }),
      )
    }
    seen.add(caseName)
    const factor = numberFromText(row.factor)
    if (factor === undefined) {
      push(
        `factors[${index}].factor`,
        t('workbench.combination.factor-not-finite', { index: index + 1 }),
      )
    } else if (factor === 0) {
      push(
        `factors[${index}].factor`,
        t('workbench.combination.factor-zero', { index: index + 1 }),
      )
    }
    const referenced = known.get(caseName)
    if (referenced === undefined) continue
    // ADR-0024 §4：linear-add 引用非线性 / 时程 → error（叠加在物理上无效）。
    if (
      kind === 'linear-add' &&
      (referenced.type === 'nonlinear-static' || referenced.type === 'time-history')
    ) {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.linear-add-nonlinear', {
          type: CASE_TYPE_LABELS[referenced.type] ?? referenced.type,
          case: JSON.stringify(caseName),
        }),
      )
    }
    // srss 只对模态 / 反应谱结果有意义：对静力结果取平方和会得到没有物理意义的数。
    if (
      kind === 'srss' &&
      referenced.type !== 'modal' &&
      referenced.type !== 'response-spectrum'
    ) {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.srss-nonmodal', {
          case: JSON.stringify(caseName),
          type: CASE_TYPE_LABELS[referenced.type] ?? referenced.type,
        }),
      )
    }
  }
  return errors
}

/** 草稿 → `DocumentLoadCombination`（假定已通过校验）。 */
export function buildCombinationDefinition(draft) {
  const factors = {}
  for (const row of Array.isArray(draft.factors) ? draft.factors : []) {
    const factor = numberFromText(row?.factor)
    if (factor === undefined) {
      throw new Error('buildCombinationDefinition：系数非法，调用方必须先跑 combinationDraftErrors。')
    }
    factors[String(row.caseName ?? '').trim()] = factor
  }
  return {
    name: String(draft.name ?? '').trim(),
    kind: draft.kind,
    ...(draft.category === '' || draft.category === undefined ? {} : { category: draft.category }),
    factors,
  }
}

/** 小按钮。 */
function smallButton(doc, className, text, onClick, title) {
  const node = el(doc, 'button', className, text)
  node.type = 'button'
  node.title = title ?? text
  node.style.cssText = SMALL_BUTTON_STYLE
  node.addEventListener('click', onClick)
  return node
}

/**
 * 打开「荷载组合」对话框。
 *
 * @param {object} api
 * @param {{
 *   source?: object,
 *   combination?: object,       // 编辑既有组合
 *   defaultName?: string,
 *   onSaved?: (name: string) => void,
 * }} [options]
 */
export function openCombinationDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    throw new Error(t('workbench.combination.dialog.no-facade'))
  }
  const source = resolveSource(api, options)
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.saveCombination !== 'function'
  ) {
    api.notify?.(
      t('workbench.combination.dialog.no-source'),
      'error',
    )
    return undefined
  }
  let currentDocument = source.document()
  const existing = options.combination
  let draft =
    existing === undefined || existing === null
      ? blankCombinationDraft({
          ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
        })
      : draftFromCombination(existing)
  let editingName = typeof existing?.name === 'string' ? existing.name : undefined
  let saving = false

  const handle = api.openDialog({
    id: COMBINATION_DIALOG_ID,
    title:
      editingName === undefined
        ? t('workbench.combination.dialog.new-title')
        : t('workbench.combination.dialog.edit-title', { name: editingName }),
    width: 620,
    height: 420,
    onClose: () => {},
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const root = el(doc, 'div', 'combination-dialog-root')
  root.style.cssText =
    'display:flex;flex-direction:column;gap:6px;padding:10px 12px;overflow:auto;max-height:100%'

  const nameInput = textInput(doc, 'combination-name', draft.name)
  const kindSelect = select(doc, 'combination-kind', COMBINATION_KIND_OPTIONS, draft.kind)
  const categorySelect = select(
    doc,
    'combination-category',
    COMBINATION_CATEGORY_OPTIONS,
    draft.category,
  )
  root.append(
    fieldRow(doc, t('workbench.name'), nameInput),
    fieldRow(doc, t('workbench.combination.dialog.kind'), kindSelect),
    fieldRow(doc, t('workbench.combination.dialog.category'), categorySelect),
  )

  const factorsHeader = el(doc, 'div', 'combination-factors-header')
  factorsHeader.style.cssText = 'display:flex;align-items:center;gap:8px'
  const factorsTitle = el(
    doc,
    'div',
    'combination-factors-title',
    t('workbench.combination.dialog.factors'),
  )
  factorsTitle.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
  const addFactorButton = smallButton(
    doc,
    'combination-add',
    t('workbench.case.dialog.add'),
    () => {
    draft.factors = [...draft.factors, { caseName: '', factor: '1' }]
    renderFactors()
    refresh()
  })
  factorsHeader.append(factorsTitle, addFactorButton)
  root.append(factorsHeader)

  const factorsHost = el(doc, 'div', 'combination-factors')
  factorsHost.style.cssText = 'display:flex;flex-direction:column;gap:2px'
  root.append(factorsHost)

  const errorLine = noteLine(doc, 'combination-error', '')
  errorLine.style.color = '#ff9d9d'
  root.append(errorLine)
  handle.body.append(root)

  const footerError = el(doc, 'span', 'combination-footer-error')
  footerError.style.cssText = 'flex:1 1 auto;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
  const cancelButton = button(doc, 'combination-cancel', t('dialog.cancel'), () => handle.close())
  const applyButton = button(doc, 'combination-apply is-primary', t('dialog.apply'), () => {
    void save(false)
  })
  const okButton = button(doc, 'combination-ok is-primary', t('dialog.ok'), () => {
    void save(true)
  })
  handle.footer.append(footerError, cancelButton, applyButton, okButton)

  const invalidTargets = new Map()
  const bindInvalid = (field, element) => {
    if (typeof field !== 'string') return element
    const list = invalidTargets.get(field) ?? []
    list.push(element)
    invalidTargets.set(field, list)
    return element
  }

  function readDraft() {
    return {
      ...draft,
      name: nameInput.value,
      kind: kindSelect.value,
      category: categorySelect.value,
    }
  }

  /** 重建分项行。 */
  function renderFactors() {
    factorsHost.replaceChildren()
    const known = [...casesByName(currentDocument).values()]
    if (known.length === 0) {
      factorsHost.append(
        noteLine(
          doc,
          'combination-factors-empty',
          t('workbench.combination.dialog.no-cases'),
        ),
      )
    }
    for (let index = 0; index < draft.factors.length; index += 1) {
      const row = draft.factors[index] ?? { caseName: '', factor: '1' }
      const rowNode = el(doc, 'div', `combination-factor-row combination-factor-row-${index}`)
      rowNode.style.cssText = 'display:flex;align-items:center;gap:6px'
      const choices = known.map((loadCase) => ({
        value: loadCase.name,
        label: `${loadCase.name}（${CASE_TYPE_LABELS[loadCase.type] ?? loadCase.type}）`,
      }))
      if (row.caseName !== '' && !choices.some((choice) => choice.value === row.caseName)) {
        choices.unshift({
          value: row.caseName,
          label: `${row.caseName}${t('workbench.not-in-document')}`,
        })
      }
      const caseSelect = select(
        doc,
        `combination-factor-case combination-factor-case-${index}`,
        choices,
        row.caseName,
      )
      caseSelect.style.minWidth = '200px'
      bindInvalid(`factors[${index}].caseName`, caseSelect)
      const updateCase = () => {
        draft.factors[index] = { ...draft.factors[index], caseName: caseSelect.value }
        refresh()
      }
      caseSelect.addEventListener('input', updateCase)
      caseSelect.addEventListener('change', updateCase)
      const factorInput = numberInput(
        doc,
        `combination-factor-value combination-factor-value-${index}`,
        row.factor,
      )
      factorInput.style.width = '80px'
      bindInvalid(`factors[${index}].factor`, factorInput)
      factorInput.addEventListener('input', () => {
        draft.factors[index] = { ...draft.factors[index], factor: factorInput.value }
        refresh()
      })
      const removeButton = smallButton(
        doc,
        `combination-factor-remove combination-factor-remove-${index}`,
        '×',
        () => {
          draft.factors = draft.factors.filter((_item, at) => at !== index)
          renderFactors()
          refresh()
        },
        t('workbench.combination.dialog.delete-factor', { index: index + 1 }),
      )
      removeButton.style.color = '#ff9d9d'
      rowNode.append(caseSelect, factorInput, removeButton)
      factorsHost.append(rowNode)
    }
  }

  function refresh() {
    draft = readDraft()
    const errors = combinationDraftErrors(draft, currentDocument, { editingName })
    const messageOfField = new Map()
    for (const error of errors) {
      if (!messageOfField.has(error.field)) messageOfField.set(error.field, error.message)
    }
    for (const elements of invalidTargets.values()) {
      for (const element of elements) setInvalid(element, false)
    }
    setInvalid(nameInput, messageOfField.has('name'))
    setInvalid(kindSelect, messageOfField.has('kind'))
    setInvalid(categorySelect, messageOfField.has('category'))
    for (const [field, elements] of invalidTargets) {
      if (!messageOfField.has(field)) continue
      for (const element of elements) setInvalid(element, true)
    }
    const first = errors[0]
    errorLine.textContent = first === undefined ? '' : first.message
    errorLine.title = errors.map((error) => error.message).join('\n')
    applyButton.disabled = saving || errors.length > 0
    okButton.disabled = saving || errors.length > 0
    applyButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.apply')
    okButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.ok')
    return errors
  }

  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
    refresh()
  })
  kindSelect.addEventListener('change', () => {
    draft.kind = kindSelect.value
    refresh()
  })
  categorySelect.addEventListener('change', () => {
    draft.category = categorySelect.value
    refresh()
  })

  async function save(closeAfter) {
    if (saving) return
    const errors = refresh()
    if (errors.length > 0) return
    saving = true
    footerError.textContent = ''
    refresh()
    let definition
    try {
      definition = buildCombinationDefinition(draft)
    } catch (error) {
      footerError.textContent = messageOf(error)
      saving = false
      refresh()
      return
    }
    const body =
      editingName === undefined
        ? { action: 'create', combination: definition }
        : { action: 'update', combinationName: editingName, combination: definition }
    let result
    try {
      result = await source.saveCombination(body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      footerError.textContent =
        result?.error?.message ?? t('workbench.case.dialog.save-failed')
      refresh()
      return
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 保存已成功；刷新失败由下一次事件补偿。
      }
    }
    const savedName = result.combinationName ?? definition.name
    editingName = savedName
    try {
      currentDocument = source.document()
    } catch {
      // 读不到不影响保存结果。
    }
    options.onSaved?.(savedName)
    api.setStatus?.(t('workbench.combination.dialog.saved', { name: savedName }))
    try {
      handle.setTitleSuffix(
        el(doc, 'span', 'combination-saved-mark', closeAfter ? '' : t('workbench.case.dialog.saved-mark')),
      )
    } catch (error) {
      console.warn('[bio-workbench-client] 组合窗口标题标记失败', error)
    }
    if (closeAfter) {
      handle.close()
      return
    }
    refresh()
  }

  draft = readDraft()
  renderFactors()
  refresh()
  return handle
}
