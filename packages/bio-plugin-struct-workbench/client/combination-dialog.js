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
 *
 * ## 自动生成入口
 *
 * 原荷载页的「生成组合」Ribbon 按钮移入左侧列表头部（与「+ 新建」并列）；
 * 生成是文档写操作，按钮随锁定 / 求解禁用，成功后重读文档并刷新左侧列表。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'
import { bindLockedButton, dialogLockReason, dialogLocked } from './lock-rules.js'

import { CASE_TYPE_LABELS } from './case-dialog.js'
import { createCombinationGenerator } from './combination-generation.js'
import { resolveConfirm } from './dialog-confirm.js'
import {
  createDialogKit,
  messageOf,
  onDocumentChanged,
  resolveSource,
} from './load-editor-dialog.js'

/** 对话框稳定 id。 */
export const COMBINATION_DIALOG_ID = 'struct-workbench.combination'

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
  { value: 'frequent', get label() { return t('workbench.frequent') } },
  { value: 'quasi-permanent', get label() { return t('workbench.quasi-permanent') } },
  { value: 'other', get label() { return t('workbench.combination.category.other') } },
])

/** 组合级 RSA 合成规则（`DocumentLoadCombination.responseSpectrumRule`）。`''` = 未声明（缺省 L1）。 */
export const COMBINATION_RESPONSE_SPECTRUM_RULE_OPTIONS = Object.freeze([
  { value: '', get label() { return t('workbench.combination.rule.default') } },
  { value: 'linear-sum-abs', get label() { return t('workbench.combination.rule.linear-sum-abs') } },
  { value: 'srss', get label() { return t('workbench.combination.rule.srss') } },
  { value: 'srss-0.85', get label() { return t('workbench.combination.rule.srss-0.85') } },
])

/** 反应谱合成规则显示名（用于校验与列表）。 */
export const COMBINATION_RESPONSE_SPECTRUM_RULE_LABELS = Object.freeze({
  get 'linear-sum-abs'() { return t('workbench.combination.rule.linear-sum-abs') },
  get srss() { return t('workbench.combination.rule.srss') },
  get 'srss-0.85'() { return t('workbench.combination.rule.srss-0.85') },
})

/** 组合种类显示名（与已移除的右栏荷载面板的旧 v3 标签不是一回事：这里只认 v4 数学种类）。 */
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
  get frequent() { return t('workbench.frequent') },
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
    /** `''` = 未声明 responseSpectrumRule（文档里不写该字段 = 缺省 L1）。 */
    responseSpectrumRule: '',
    /** `[{ caseName, factor }]`；factor 是字符串。 */
    factors: [],
    ...overrides,
  }
}

/**
 * 新建组合的默认草稿：唯一名称，并在有工况时自动引用第一条兼容工况
 * （系数 1）。没有 compatible linear-add 工况时退到 envelope；因而不把
 * 非线性/时程工况硬塞进线性叠加。
 */
export function newCombinationDraft(document, options = {}) {
  const existingNames = (Array.isArray(document?.loadCombinations)
    ? document.loadCombinations
    : []
  )
    .map((item) => (item !== null && typeof item === 'object' ? item.name : undefined))
    .filter((name) => typeof name === 'string' && name !== '')
  const cases = [...casesByName(document).values()]
  const linearCase = cases.find(
    (loadCase) =>
      loadCase !== null &&
      typeof loadCase === 'object' &&
      loadCase.type !== 'nonlinear-static' &&
      loadCase.type !== 'time-history',
  )
  const fallback = linearCase ?? cases[0]
  const name =
    typeof options.name === 'string' && options.name.trim() !== ''
      ? options.name
      : uniqueDefinitionName(
          t('workbench.default-name.combination'),
          existingNames,
        )
  return blankCombinationDraft({
    name,
    ...(fallback === undefined
      ? {}
      : {
          kind:
            linearCase !== undefined
              ? 'linear-add'
              : fallback.type === 'response-spectrum'
                ? 'linear-add'
                : 'envelope',
          factors: [{ caseName: String(fallback.name), factor: '1' }],
        }),
  })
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
    responseSpectrumRule:
      typeof combination?.responseSpectrumRule === 'string' ? combination.responseSpectrumRule : '',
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

/** 文档层 RSA 工况的方向表：缺省 directions = 仅 X（与派生同口径）。 */
function caseDirections(loadCase) {
  const spec = loadCase?.spec
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return []
  if (!Object.hasOwn(spec, 'directions') || spec.directions === undefined) return [0]
  if (!Array.isArray(spec.directions)) return []
  const dirs = []
  for (const entry of spec.directions) {
    const dir = entry?.dir
    if (dir === 0 || dir === 1 || dir === 2) dirs.push(dir)
  }
  return dirs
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
  const responseSpectrumRule = draft?.responseSpectrumRule
  const ruleDeclared = responseSpectrumRule !== '' && responseSpectrumRule !== undefined
  const ruleValid =
    !ruleDeclared || Object.hasOwn(COMBINATION_RESPONSE_SPECTRUM_RULE_LABELS, responseSpectrumRule)
  if (ruleDeclared && !ruleValid) {
    push(
      'responseSpectrumRule',
      t('workbench.combination.rule-unknown', { rule: JSON.stringify(responseSpectrumRule) }),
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
    // ADR-0075：反应谱只能参与 linear-add；absolute-add / envelope / srss 引用
    // RSA 的语义尚未定义，界面与服务端文档校验一样显式拒绝。
    if (kind !== 'linear-add' && referenced.type === 'response-spectrum') {
      push(
        `factors[${index}].caseName`,
        t('workbench.combination.rsa-only-linear-add', {
          kind: String(kind ?? '?'),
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

  // 组合级 RSA 合成规则：只用于含 RSA 的 linear-add；srss 要求来源单方向，
  // srss-0.85 还要求恰好两个来源、一个 X 一个 Y。与文档校验同口径。
  if (ruleDeclared && ruleValid) {
    if (kind !== 'linear-add') {
      push(
        'responseSpectrumRule',
        t('workbench.combination.rule-not-linear-add', { rule: String(responseSpectrumRule) }),
      )
    }
    const rsaCases = []
    const seenRsa = new Set()
    for (const row of rows) {
      const caseName = String(row?.caseName ?? '').trim()
      if (seenRsa.has(caseName)) continue
      const referenced = known.get(caseName)
      if (referenced?.type === 'response-spectrum') {
        seenRsa.add(caseName)
        rsaCases.push({
          caseName,
          directions: caseDirections(referenced),
          factor: numberFromText(row?.factor),
        })
      }
    }
    if (rsaCases.length === 0) {
      push(
        'responseSpectrumRule',
        t('workbench.combination.rule-without-response-spectrum', {
          rule: String(responseSpectrumRule),
        }),
      )
    }
    if (kind === 'linear-add' && rsaCases.length > 0) {
      if (responseSpectrumRule === 'srss' || responseSpectrumRule === 'srss-0.85') {
        for (const rsaCase of rsaCases) {
          if (rsaCase.directions.length !== 1) {
            push(
              'responseSpectrumRule',
              t('workbench.combination.rule-direction-single', {
                rule: String(responseSpectrumRule),
                case: JSON.stringify(rsaCase.caseName),
              }),
            )
          }
        }
      }
      if (responseSpectrumRule === 'srss-0.85') {
        if (rsaCases.length !== 2) {
          push(
            'responseSpectrumRule',
            t('workbench.combination.rule-source-count', { count: String(rsaCases.length) }),
          )
        } else {
          const dirs = rsaCases.map((rsaCase) => rsaCase.directions)
          if (dirs.every((item) => item.length === 1)) {
            const pair = dirs.map((item) => item[0])
            if (!pair.every((dir) => dir === 0 || dir === 1) || pair[0] === pair[1]) {
              push(
                'responseSpectrumRule',
                t('workbench.combination.rule-direction-pair'),
              )
            }
          }
          // factors 是未折减基准系数：两个方向必须同一基准，不能先把 0.85 乘进
          // 其中一个方向（1.4 / 1.19 会被规则再乘一次 0.85）。
          const factorPair = rsaCases.map((rsaCase) => rsaCase.factor)
          if (
            factorPair.length === 2 &&
            factorPair.every((value) => typeof value === 'number' && Number.isFinite(value))
          ) {
            const [first, second] = factorPair
            if (
              Math.abs(Math.abs(first) - Math.abs(second)) >
              1e-12 * Math.max(1, Math.abs(first), Math.abs(second))
            ) {
              push(
                'responseSpectrumRule',
                t('workbench.combination.rule-factor-pair', {
                  first: String(Math.abs(first)),
                  second: String(Math.abs(second)),
                }),
              )
            }
          }
        }
      }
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
    ...(draft.responseSpectrumRule === '' || draft.responseSpectrumRule === undefined
      ? {}
      : { responseSpectrumRule: draft.responseSpectrumRule }),
    factors,
  }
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
  if (!canOpenDialog(api)) {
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
  // 不自动选中第一条：从功能区「组合…」进来默认是**新建**（与改造前的语义一致），
  // 左侧列表只是让用户能看见/切换已有组合；误点一下不该把编辑态带偏。
  let draft =
    existing === undefined || existing === null
      ? newCombinationDraft(currentDocument, {
          ...(typeof options.defaultName === 'string' ? { name: options.defaultName } : {}),
        })
      : draftFromCombination(existing)
  let editingName = typeof existing?.name === 'string' ? existing.name : undefined
  let saving = false
  let generating = false
  let dirty = false
  let closed = false
  let disposeDocumentChanged = () => {}
  let stopDeleteLock = () => {}
  let stopApplyLock = () => {}
  let stopOkLock = () => {}
  let stopGenerateLock = () => {}

  const handle = openWorkbenchDialog(api, {
    id: COMBINATION_DIALOG_ID,
    title:
      editingName === undefined
        ? t('workbench.combination.dialog.new-title')
        : t('workbench.combination.dialog.edit-title', { name: editingName }),
    size: 'wide',
    height: 640,
    onBeforeClose: () => {
      if (!dirty || closed) return true
      const confirm = resolveConfirm(api, options.confirm)
      if (confirm === undefined) return true
      return confirm(t('workbench.auto.3ce117d52b'))
    },
    onClose: () => {
      stopDeleteLock()
      stopApplyLock()
      stopOkLock()
      stopGenerateLock()
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)

  const root = kit.element('div', 'combination-dialog-root')

  // 左列表 + 右参数：组合也是成组定义，改一条、建一条、删一条应在同一个窗口里。
  const layout = kit.element('div', 'bio-dialog-split combination-dialog-layout')
  const listPane = kit.element('div', 'bio-dialog-list-pane combination-list-pane')
  const listHost = kit.element('div', 'combination-list')
  layout.append(listPane, root)
  handle.body.append(layout)

  // 左侧列表头部固定：新建与「生成组合」都是组合定义的入口，生成后列表原地刷新。
  const listHeader = kit.element('div', 'bio-form-toolbar combination-list-header')
  const listTitle = kit.element('div', 'bio-dialog-list-title combination-list-title', '')
  const newButton = kit.button({
    label: t('workbench.case.dialog.new'),
    className: 'combination-list-new',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void startNewCombination()
    },
  })
  const generateButton = kit.button({
    label: t('workbench.load.generate'),
    className: 'combination-generate',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void runGenerate()
    },
  })
  listHeader.append(listTitle, newButton.element, generateButton.element)
  listPane.append(listHeader, listHost)

  const nameInput = kit.text({ className: 'combination-name', value: draft.name })
  const kindSelect = kit.select({
    className: 'combination-kind',
    options: COMBINATION_KIND_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
    })),
    value: draft.kind,
  })
  const categorySelect = kit.select({
    className: 'combination-category',
    options: COMBINATION_CATEGORY_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
    })),
    value: draft.category,
  })
  const responseSpectrumRuleSelect = kit.select({
    className: 'combination-response-spectrum-rule',
    options: COMBINATION_RESPONSE_SPECTRUM_RULE_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
    })),
    value: draft.responseSpectrumRule,
  })
  root.append(
    kit.field({ label: t('workbench.name'), control: nameInput, row: true }).element,
    kit.field({
      label: t('workbench.combination.dialog.kind'),
      control: kindSelect,
      row: true,
    }).element,
    kit.field({
      label: t('workbench.combination.dialog.category'),
      control: categorySelect,
      row: true,
    }).element,
    kit.field({
      label: t('workbench.combination.dialog.rule'),
      hint: t('workbench.combination.rule.hint'),
      control: responseSpectrumRuleSelect,
      row: true,
    }).element,
  )

  const factorsHeader = kit.element('div', 'combination-factors-header')
  const factorsTitle = kit.element(
    'div',
    'combination-factors-title',
    t('workbench.combination.dialog.factors'),
  )
  const addFactorButton = kit.button({
    label: t('workbench.case.dialog.add'),
    className: 'combination-add',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      draft.factors = [...draft.factors, { caseName: '', factor: '1' }]
      dirty = true
      renderFactors()
      refresh()
    },
  })
  factorsHeader.append(factorsTitle, addFactorButton.element)
  root.append(factorsHeader)

  const factorsHost = kit.element('div', 'combination-factors')
  root.append(factorsHost)

  const errorLine = kit.note('combination-error', '')
  root.append(errorLine)
  handle.focusInitial?.()

  const footerError = kit.element('span', 'combination-footer-error')
  const deleteButton = kit.button({
    label: t('workbench.combination.dialog.delete'),
    className: 'combination-delete',
    size: 'sm',
    variant: 'danger',
    onClick: () => {
      void remove()
    },
  })
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'combination-cancel',
    size: 'sm',
    variant: 'secondary',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('dialog.apply'),
    className: 'combination-apply',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void save(false)
    },
  })
  const okButton = kit.button({
    label: t('dialog.ok'),
    className: 'combination-ok is-primary',
    size: 'sm',
    variant: 'primary',
    onClick: () => {
      void save(true)
    },
  })
  // 锁定 / 求解中只禁用写文档的按钮；列表与参数仍可查看。
  stopDeleteLock = bindLockedButton(deleteButton, options.store).stop
  stopApplyLock = bindLockedButton(applyButton, options.store).stop
  stopOkLock = bindLockedButton(okButton, options.store).stop
  stopGenerateLock = bindLockedButton(generateButton, options.store).stop
  handle.footer.append(
    footerError,
    deleteButton.element,
    cancelButton.element,
    applyButton.element,
    okButton.element,
  )

  /**
   * 字段 → 控件句柄（只用于标红）。
   *
   * 存句柄而不是元素：原语路径下 `setInvalid` 会同时更新 `is-invalid` 类与
   * `aria-invalid`；旧宿主退回原生控件时句柄形状相同。
   */
  const invalidTargets = new Map()
  const bindInvalid = (field, control) => {
    if (typeof field !== 'string') return control
    const list = invalidTargets.get(field) ?? []
    list.push(control)
    invalidTargets.set(field, list)
    return control
  }

  function syncDocument() {
    try {
      const next = source.document()
      if (next !== null && typeof next === 'object') currentDocument = next
    } catch {
      // 读不到保留上一份快照；列表与校验仍按已知的工况工作。
    }
  }

  async function reloadDocument() {
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 写已成功/外部事件已到；重读失败由下一份快照补偿。
      }
    }
    syncDocument()
  }

  function combinationsOfDocument() {
    return Array.isArray(currentDocument?.loadCombinations)
      ? currentDocument.loadCombinations.filter(
          (item) => item !== null && typeof item === 'object' && typeof item.name === 'string',
        )
      : []
  }

  /** 左列表：重建"文档里现有组合"。 */
  function renderList() {
    listHost.replaceChildren()
    const combinations = combinationsOfDocument()
    listTitle.textContent = t('workbench.combination.dialog.list-title', {
      count: combinations.length,
    })
    if (combinations.length === 0) {
      listHost.append(
        kit.note(
          'bio-dialog-list-empty combination-list-empty',
          t('workbench.combination.dialog.list-empty'),
        ),
      )
      return
    }
    for (const combination of combinations) {
      const name = String(combination.name)
      const row = kit.button({
        label: name,
        className: `bio-dialog-list-item combination-list-item${name === editingName ? ' is-active' : ''}`,
        variant: 'ghost',
        size: 'sm',
        onClick: () => selectCombination(name),
      })
      row.element.dataset.combinationName = name
      const kindLabel =
        COMBINATION_KIND_LABELS[combination.kind] ?? String(combination.kind ?? '?')
      row.element.append(
        kit.element('span', 'bio-dialog-list-item-type combination-list-item-type', kindLabel),
      )
      listHost.append(row.element)
    }
  }

  /** 新建：清空草稿，但不关窗（有未保存修改先确认）。 */
  async function startNewCombination() {
    if (dirty) {
      const confirm = resolveConfirm(api, options.confirm)
      if (confirm !== undefined && (await confirm(t('workbench.combination.dialog.discard'))) !== true) {
        return
      }
    }
    editingName = undefined
    draft = newCombinationDraft(currentDocument)
    dirty = false
    footerError.textContent = ''
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    categorySelect.setValue(draft.category)
    responseSpectrumRuleSelect.setValue(draft.responseSpectrumRule)
    renderFactors()
    renderList()
    refresh()
  }

  /** 点列表：载入该组合（有未保存草稿先确认）。 */
  async function selectCombination(name) {
    if (name === editingName) return
    const combination = combinationsOfDocument().find((item) => item.name === name)
    if (combination === undefined) return
    if (dirty) {
      const confirm = resolveConfirm(api, options.confirm)
      if (confirm !== undefined && (await confirm(t('workbench.combination.dialog.discard'))) !== true) {
        return
      }
    }
    editingName = name
    draft = draftFromCombination(combination)
    dirty = false
    footerError.textContent = ''
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    categorySelect.setValue(draft.category)
    responseSpectrumRuleSelect.setValue(draft.responseSpectrumRule)
    renderFactors()
    renderList()
    refresh()
  }

  function readDraft() {
    return {
      ...draft,
      name: nameInput.value,
      kind: kindSelect.value,
      category: categorySelect.value,
      responseSpectrumRule: responseSpectrumRuleSelect.value,
    }
  }

  /** 重建分项行。 */
  function renderFactors() {
    factorsHost.replaceChildren()
    const known = [...casesByName(currentDocument).values()]
    if (known.length === 0) {
      factorsHost.append(
        kit.note(
          'combination-factors-empty',
          t('workbench.combination.dialog.no-cases'),
        ),
      )
    }
    for (let index = 0; index < draft.factors.length; index += 1) {
      const row = draft.factors[index] ?? { caseName: '', factor: '1' }
      const rowNode = kit.element('div', `combination-factor-row combination-factor-row-${index}`)
      const choices = [
        { value: '', label: t('workbench.auto.389bb91670') },
        ...known.map((loadCase) => ({
          value: loadCase.name,
          label: `${loadCase.name}（${CASE_TYPE_LABELS[loadCase.type] ?? loadCase.type}）`,
        })),
      ]
      if (row.caseName !== '' && !choices.some((choice) => choice.value === row.caseName)) {
        choices.unshift({
          value: row.caseName,
          label: `${row.caseName}${t('workbench.not-in-document')}`,
        })
      }
      const caseSelect = kit.select({
        className: `combination-factor-case combination-factor-case-${index}`,
        options: choices,
        value: row.caseName,
      })
      bindInvalid(`factors[${index}].caseName`, caseSelect)
      const updateCase = () => {
        draft.factors[index] = { ...draft.factors[index], caseName: caseSelect.value }
        dirty = true
        refresh()
      }
      caseSelect.native.addEventListener('input', updateCase)
      caseSelect.native.addEventListener('change', updateCase)
      const factorInput = kit.number({
        className: `combination-factor-value combination-factor-value-${index}`,
        value: row.factor,
      })
      bindInvalid(`factors[${index}].factor`, factorInput)
      factorInput.native.addEventListener('input', () => {
        draft.factors[index] = { ...draft.factors[index], factor: factorInput.value }
        dirty = true
        refresh()
      })
      const removeButton = kit.iconButton({
        icon: '×',
        ariaLabel: t('workbench.combination.dialog.delete-factor', { index: index + 1 }),
        className: `combination-factor-remove combination-factor-remove-${index}`,
        variant: 'danger',
        onClick: () => {
          draft.factors = draft.factors.filter((_item, at) => at !== index)
          dirty = true
          renderFactors()
          refresh()
        },
      })
      rowNode.append(caseSelect.element, factorInput.element, removeButton.element)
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
    for (const controls of invalidTargets.values()) {
      for (const control of controls) control.setInvalid(false)
    }
    nameInput.setInvalid(messageOfField.has('name'))
    kindSelect.setInvalid(messageOfField.has('kind'))
    categorySelect.setInvalid(messageOfField.has('category'))
    responseSpectrumRuleSelect.setInvalid(messageOfField.has('responseSpectrumRule'))
    for (const [field, controls] of invalidTargets) {
      if (!messageOfField.has(field)) continue
      for (const control of controls) control.setInvalid(true)
    }
    const first = errors[0]
    errorLine.textContent = first === undefined ? '' : first.message
    errorLine.title = errors.map((error) => error.message).join('\n')
    applyButton.setDisabled(saving || generating || errors.length > 0)
    okButton.setDisabled(saving || generating || errors.length > 0)
    deleteButton.setDisabled(saving || generating || editingName === undefined)
    generateButton.setDisabled(saving || generating)
    newButton.setDisabled(saving || generating)
    applyButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    okButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    return errors
  }

  nameInput.native.addEventListener('input', () => {
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  kindSelect.native.addEventListener('change', () => {
    draft.kind = kindSelect.value
    dirty = true
    refresh()
  })
  categorySelect.native.addEventListener('change', () => {
    draft.category = categorySelect.value
    dirty = true
    refresh()
  })
  responseSpectrumRuleSelect.native.addEventListener('change', () => {
    draft.responseSpectrumRule = responseSpectrumRuleSelect.value
    dirty = true
    refresh()
  })

  /** 生成组合：入口在左侧列表头部，成功后就地刷新当前组合列表。 */
  async function runGenerate() {
    if (saving || generating) return false
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      return false
    }
    footerError.textContent = ''
    generating = true
    refresh()
    try {
      const controller = createCombinationGenerator({
        api,
        source,
        store: options.store,
        notify: (message, kind = 'info') => {
          if (kind === 'error') footerError.textContent = message
          try {
            api.notify?.(message, kind)
          } catch (error) {
            console.error('[bio-workbench-client] 提示条写入失败', error)
          }
        },
        onGenerated: () => {
          syncDocument()
          renderList()
          options.onSaved?.(undefined)
        },
      })
      return await controller.generate()
    } finally {
      generating = false
      refresh()
    }
  }

  /** 删除当前组合：仍被其他对象引用时服务端拒绝，窗口保持打开显示原因。 */
  async function remove() {
    if (editingName === undefined || saving) return
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      return
    }
    const confirm = resolveConfirm(api, options.confirm)
    if (
      confirm !== undefined &&
      (await confirm(
        t('workbench.combination.dialog.delete-confirm', { name: editingName }),
        {
          title: t('workbench.combination.dialog.delete-title'),
          tone: 'danger',
          confirmLabel: t('workbench.combination.dialog.delete'),
          detail: t('workbench.combination.dialog.delete-detail'),
        },
      )) !== true
    ) {
      return
    }
    saving = true
    footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.saveCombination({
        action: 'remove',
        combinationName: editingName,
      })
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
    await reloadDocument()
    options.onSaved?.(undefined)
    api.setStatus?.(t('workbench.combination.dialog.deleted', { name: editingName }))
    editingName = undefined
    draft = newCombinationDraft(currentDocument)
    dirty = false
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    categorySelect.setValue(draft.category)
    responseSpectrumRuleSelect.setValue(draft.responseSpectrumRule)
    renderFactors()
    renderList()
    refresh()
  }

  async function save(closeAfter) {
    if (saving) return
    if (dialogLocked(options.store)) {
      footerError.textContent = dialogLockReason(options.store)
      return
    }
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
    await reloadDocument()
    dirty = false
    renderList()
    renderFactors()
    options.onSaved?.(savedName)
    api.setStatus?.(t('workbench.combination.dialog.saved', { name: savedName }))
    try {
      handle.setTitleSuffix(
        kit.element(
          'span',
          'combination-saved-mark',
          closeAfter ? '' : t('workbench.case.dialog.saved-mark'),
        ),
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
  dirty = false
  renderFactors()
  renderList()
  refresh()

  // AI 工具 / 脚本写文档后刷新左列表；有未保存草稿时只换列表（不覆盖右侧）。
  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    void (async () => {
      await reloadDocument()
      if (closed) return
      renderList()
      if (!dirty) {
        const current =
          editingName === undefined
            ? undefined
            : combinationsOfDocument().find((item) => item.name === editingName)
        if (current !== undefined) {
          draft = draftFromCombination(current)
          nameInput.setValue(draft.name)
          kindSelect.setValue(draft.kind)
          categorySelect.setValue(draft.category)
          responseSpectrumRuleSelect.setValue(draft.responseSpectrumRule)
        } else if (editingName !== undefined) {
          // 当前组合被外部删掉了：退回新建状态，不把旧草稿说成仍存在。
          editingName = undefined
          draft = newCombinationDraft(currentDocument)
          nameInput.setValue(draft.name)
          kindSelect.setValue(draft.kind)
          categorySelect.setValue(draft.category)
          responseSpectrumRuleSelect.setValue(draft.responseSpectrumRule)
        }
      }
      renderFactors()
      refresh()
    })()
  })

  return handle
}
