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
    label: '线性叠加',
    title: '按系数线性相加；不能引用非线性 / 时程工况（ADR-0024 §4）。',
  },
  {
    value: 'envelope',
    label: '包络',
    title: '取各工况的逐分量最大 / 最小值（包络）；可跨任意工况类型。',
  },
  {
    value: 'absolute-add',
    label: '绝对值叠加',
    title: '按系数绝对值相加；可跨任意工况类型。',
  },
  {
    value: 'srss',
    label: '平方和开方（SRSS）',
    title: '只对模态 / 反应谱结果有意义：静力结果取平方和没有物理意义。',
  },
])

/** 规范类别（`CombinationCategory`，P3 新增）。`''` = 未分类（不写字段）。 */
export const COMBINATION_CATEGORY_OPTIONS = Object.freeze([
  { value: '', label: '（未分类）' },
  { value: 'fundamental', label: '基本组合' },
  { value: 'characteristic', label: '标准组合' },
  { value: 'quasi-permanent', label: '准永久组合' },
  { value: 'other', label: '其它' },
])

/** 组合种类显示名（与 `loads.js` 的旧 v3 标签不是一回事：这里只认 v4 数学种类）。 */
export const COMBINATION_KIND_LABELS = Object.freeze({
  'linear-add': '线性叠加',
  envelope: '包络',
  'absolute-add': '绝对值叠加',
  srss: '平方和开方',
})

/** 规范类别显示名。 */
export const COMBINATION_CATEGORY_LABELS = Object.freeze({
  fundamental: '基本组合',
  characteristic: '标准组合',
  'quasi-permanent': '准永久组合',
  other: '其它',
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
    push('name', '组合名称不能为空：结果按名字索引。')
  } else if (name !== editingName && known.has(name)) {
    push(
      'name',
      `工况 / 组合 ${JSON.stringify(name)} 已被占用：组合名在结果里与工况名共用一个索引，必须唯一。`,
    )
  }

  const kind = draft?.kind
  if (!COMBINATION_KIND_OPTIONS.some((option) => option.value === kind)) {
    push('kind', `叠加方式 ${JSON.stringify(kind)} 不被本程序识别。`)
  }
  const category = draft?.category
  if (category !== '' && category !== undefined && !Object.hasOwn(COMBINATION_CATEGORY_LABELS, category)) {
    push('category', `规范类别 ${JSON.stringify(category)} 不被本程序识别。`)
  }

  const rows = Array.isArray(draft?.factors) ? draft.factors : []
  if (rows.length === 0) {
    push('factors', '组合至少需要一个工况分项：空组合会在结果里静默消失。')
  }
  const seen = new Set()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? {}
    const caseName = String(row.caseName ?? '').trim()
    if (caseName === '') {
      push(`factors[${index}].caseName`, `第 ${index + 1} 个分项还没选工况。`)
    } else if (!known.has(caseName)) {
      push(
        `factors[${index}].caseName`,
        `工况 ${JSON.stringify(caseName)} 不在当前文档中；请重新选择。`,
      )
    } else if (seen.has(caseName)) {
      push(
        `factors[${index}].caseName`,
        `工况 ${JSON.stringify(caseName)} 被重复引用：组合的 factors 是"工况名 → 系数"的对象，` +
          '同名只能有一项。',
      )
    }
    seen.add(caseName)
    const factor = numberFromText(row.factor)
    if (factor === undefined) {
      push(`factors[${index}].factor`, `第 ${index + 1} 个分项的系数必须是有限数。`)
    } else if (factor === 0) {
      push(
        `factors[${index}].factor`,
        `第 ${index + 1} 个分项的系数是 0：等于不参与组合，会在结果里静默消失。`,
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
        `linear-add（线性叠加）不能引用${CASE_TYPE_LABELS[referenced.type] ?? referenced.type}工况 ` +
          `${JSON.stringify(caseName)}：非线性 / 时程结果不能按系数叠加，叠加在物理上无效` +
          '（ADR-0024 §4 定为 error，不是 warning）。请改用 envelope / absolute-add 取包络，' +
          '或把两条工况改写成串联（continuesFrom）。',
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
        `srss（平方和开方）只能引用模态 / 反应谱工况，` +
          `${JSON.stringify(caseName)} 是${CASE_TYPE_LABELS[referenced.type] ?? referenced.type}工况；` +
          '静力结果取平方和没有物理意义。请改用 linear-add / envelope，或改引用模态 / 反应谱工况。',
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
    throw new Error(
      'openCombinationDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。',
    )
  }
  const source = resolveSource(api, options)
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.saveCombination !== 'function'
  ) {
    api.notify?.(
      '荷载组合：数据源没有组合编辑接口（缺 saveCombination），' +
        '请确认宿主已升级 /api/struct/load-combinations。',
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
    title: editingName === undefined ? '新建荷载组合' : `编辑荷载组合 · ${editingName}`,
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
    fieldRow(doc, '名称', nameInput),
    fieldRow(doc, '叠加方式', kindSelect),
    fieldRow(doc, '规范类别', categorySelect),
  )

  const factorsHeader = el(doc, 'div', 'combination-factors-header')
  factorsHeader.style.cssText = 'display:flex;align-items:center;gap:8px'
  const factorsTitle = el(doc, 'div', 'combination-factors-title', '工况分项（系数）')
  factorsTitle.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'
  const addFactorButton = smallButton(doc, 'combination-add', '+ 添加', () => {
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
          '文档里还没有荷载工况：先到「定义 → 工况…」建一条，再回来组组合。',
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
        choices.unshift({ value: row.caseName, label: `${row.caseName}（不在文档中）` })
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
        `删除第 ${index + 1} 个分项`,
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
      footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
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
    api.setStatus?.(`已保存荷载组合「${savedName}」（Ctrl+Z 撤销）`)
    try {
      handle.setTitleSuffix(el(doc, 'span', 'combination-saved-mark', closeAfter ? '' : '已保存（未关闭）'))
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
