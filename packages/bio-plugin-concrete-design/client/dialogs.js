/**
 * 混凝土设计对话框：首选项 / 设计组 / 构件覆盖项。
 *
 * 全部走 `concreteApi`（`/api/concrete/*`），不直接读文档或 Results——服务端是
 * 唯一真相（sidecar + 结果缓存）。覆盖项表格按「默认 / 设计组 / 构件覆盖 /
 * 生效 / 来源」五列展示，每行可单独「恢复继承」，满足 SAP2000 式的可解释参数。
 */

import { t } from './i18n.js'
import { concreteApi } from './api.js'
import { CONCRETE_HELP } from './help.js'
import {
  CONCRETE_GRADES,
  REBAR_GRADES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  STRUCTURAL_SYSTEMS,
  concreteFieldLabel,
  designSourceLabel,
  seismicCategoryLabel,
  seismicGradeLabel,
  structuralSystemLabel,
} from './messages.js'
import { formRow, numberInput, selectInput, suggestLabelWidth } from './form-kit.js'
import { addButton, el, errorBox, focusOpenDialog, openDialog, useDialogError } from './ui.js'
import { canUseSharedTable, createDataTable } from './data-table.js'
import { formatNumber } from '../bio-plugin-struct/units.js'
import { openCombinationPicker } from '../bio-plugin-struct/run-combinations-dialog.js'

/**
 * 对话框稳定 id。
 *
 * 平台按 id 记忆位置/尺寸，也按 id 做单实例；用递增序号会让每次打开的
 * 对话框都被当成新窗口，layout store 里累积一次性记录，重复打开还会叠出
 * 多个窗口。这里写死语义 id，四个设计插件各用自己的前缀。
 */
const PREFERENCES_DIALOG_ID = 'bio-concrete.preferences'
const DESIGN_GROUPS_DIALOG_ID = 'bio-concrete.design-groups'
const MEMBER_PICKER_DIALOG_ID = 'bio-concrete.member-picker'
/** 覆盖项按模式+构件（组模式再加组 id）区分：不同入口不共享编辑状态。 */
const memberOverridesDialogId = (options) =>
  options.mode === 'group'
    ? `bio-concrete.member-overrides.group.${options.groupId}.member.${options.memberId}`
    : `bio-concrete.member-overrides.member.${options.memberId}`

/** 选择本次要验算的组合；确认返回组合名数组，取消返回 undefined。 */
export function openRunCombinationsDialog(api, options = {}) {
  return openCombinationPicker({
    api,
    combinations: options.combinations,
    prefix: 'bio-concrete',
    id: 'bio-concrete.run-combinations',
    title: t('concrete.ui.choose-check-combinations'),
    el,
    openDialog,
    addButton,
    useDialogError,
    errorBox,
  })
}

/** 数值控件两种形态：原语句柄（`value` 是 number|null）与旧宿主的原生 input。 */
function numberOrNull(control) {
  if (typeof control.value === 'number') return control.value
  const text = String(control.value ?? '').trim()
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

function numberOf(control) {
  const value = numberOrNull(control)
  return value === null ? 0 : value
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

export async function openPreferencesDialog(api) {
  const existing = focusOpenDialog(PREFERENCES_DIALOG_ID)
  if (existing !== undefined) return existing
  const state = await concreteApi.state()
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(PREFERENCES_DIALOG_ID)
  if (stillOpen !== undefined) return stillOpen
  const preferences = state.preferences
  const error = errorBox()
  // 行内表单：标签列按最长标签取整（96–120px），控件列按内容给宽。
  // 数值 88px（保护层/as 这类 3 位数字 + 单位），下拉 200px；单位由
  // NumberInput 后缀渲染在同一行，不写进标签也不换行。
  const SELECT_WIDTH = 200
  const NUMBER_WIDTH = 88
  const labelWidth = suggestLabelWidth([
    t('concrete.ui.code-version'),
    t('concrete.ui.structural-system'),
    t('concrete.ui.seismic-fortification-category'),
    t('concrete.ui.seismic-grade'),
    t('concrete.ui.concrete-grade'),
    t('concrete.ui.longitudinal-bar-grade'),
    t('concrete.ui.stirrup-grade'),
    t('concrete.ui.cover'),
    'as',
    t('concrete.ui.longitudinal-reinforcement-ratio'),
    t('concrete.ui.stirrup-ratio'),
    t('concrete.ui.d-c-limit'),
    t('concrete.ui.seismic-adjustment-re'),
    t('concrete.ui.high-rise-jgj-3'),
  ])
  const controls = {
    structuralSystem: selectInput(preferences.structuralSystem, STRUCTURAL_SYSTEMS.map((value) => ({ value, label: structuralSystemLabel(value) }))),
    seismicCategory: selectInput(preferences.seismicCategory, SEISMIC_CATEGORIES.map((value) => ({ value, label: seismicCategoryLabel(value) }))),
    seismicGrade: selectInput(preferences.seismicGrade, SEISMIC_GRADES.map((value) => ({ value, label: seismicGradeLabel(value) }))),
    concreteGrade: selectInput(preferences.concreteGrade, CONCRETE_GRADES.map((value) => ({ value, label: value }))),
    longitudinalGrade: selectInput(preferences.longitudinalGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    stirrupGrade: selectInput(preferences.stirrupGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    coverMm: numberInput(api, preferences.coverMm, { min: 10, max: 100, step: 5, unit: 'mm', width: NUMBER_WIDTH, ariaLabel: t('concrete.ui.cover') }),
    defaultAsMm: numberInput(api, preferences.defaultAsMm, { min: 10, max: 300, step: 5, unit: 'mm', width: NUMBER_WIDTH, ariaLabel: 'as' }),
    defaultLongitudinalRatio: numberInput(api, preferences.defaultLongitudinalRatio, {
      min: 0.2,
      max: 5,
      step: 0.05,
      precision: 2,
      unit: '%',
      width: NUMBER_WIDTH,
      ariaLabel: t('concrete.ui.longitudinal-reinforcement-ratio'),
    }),
    defaultStirrupRatio: numberInput(api, preferences.defaultStirrupRatio, {
      min: 0.02,
      max: 1.5,
      step: 0.01,
      precision: 2,
      unit: '%',
      width: NUMBER_WIDTH,
      ariaLabel: t('concrete.ui.stirrup-ratio'),
    }),
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, width: 80, ariaLabel: t('concrete.ui.d-c-limit') }),
  }
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const highRise = el('input', { type: 'checkbox', checked: preferences.highRise })
  // 常驻说明只保留"必须一直看得见"的约束（取值范围/默认值含义），其余
  // 来源条文与影响挂到「?」，避免首选项一打开就是半屏说明文字。
  const row = (label, control, options = {}) => formRow(api, label, control, { labelWidth, ...options })
  const content = el('div', {}, [
    el('div', { class: 'bio-form-grid' }, [
      row(t('concrete.ui.code-version'), el('span', { class: 'bio-form-static', text: preferences.codeVersion }), { help: CONCRETE_HELP.codeVersion }),
      row(t('concrete.ui.structural-system'), controls.structuralSystem, { width: SELECT_WIDTH, help: CONCRETE_HELP.structuralSystem }),
      row(t('concrete.ui.seismic-fortification-category'), controls.seismicCategory, { width: SELECT_WIDTH, help: CONCRETE_HELP.seismicCategory }),
      row(t('concrete.ui.seismic-grade'), controls.seismicGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.seismicGrade }),
      row(t('concrete.ui.concrete-grade'), controls.concreteGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.concreteGrade }),
      row(t('concrete.ui.longitudinal-bar-grade'), controls.longitudinalGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.longitudinalGrade }),
      row(t('concrete.ui.stirrup-grade'), controls.stirrupGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.stirrupGrade }),
      row(t('concrete.ui.cover'), controls.coverMm, {
        hint: t('concrete.ui.default-25-mm-lower-bound-20-mm-for-exposure-class-i'),
        help: CONCRETE_HELP.coverMm,
      }),
      row('as', controls.defaultAsMm, { help: CONCRETE_HELP.defaultAsMm }),
      row(t('concrete.ui.longitudinal-reinforcement-ratio'), controls.defaultLongitudinalRatio, { help: CONCRETE_HELP.defaultLongitudinalRatio }),
      row(t('concrete.ui.stirrup-ratio'), controls.defaultStirrupRatio, { help: CONCRETE_HELP.defaultStirrupRatio }),
      row(t('concrete.ui.d-c-limit'), controls.dcLimit, {
        hint: t('concrete.ui.0-5-1-0-may-be-stricter-than-the-code-never-looser'),
        help: CONCRETE_HELP.dcLimit,
      }),
      row(
        t('concrete.ui.seismic-adjustment-re'),
        el('label', { class: 'bio-concrete-check' }, [
          considerSeismic,
          el('span', { text: t('concrete.ui.multiply-seismic-combinations-by-re-beams-0-75-columns-0-75-0-80') }),
        ]),
        { help: CONCRETE_HELP.considerSeismic },
      ),
      row(
        t('concrete.ui.high-rise-jgj-3'),
        el('label', { class: 'bio-concrete-check' }, [
          highRise,
          el('span', { text: t('concrete.ui.add-jgj-3-column-detailing-limits-using-the-stricter-of-the-two-codes') }),
        ]),
        { help: CONCRETE_HELP.highRise },
      ),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { id: PREFERENCES_DIALOG_ID, title: t('concrete.ui.concrete-design-preferences'), content })
  useDialogError(dialog, error)
  const collect = () => ({
    structuralSystem: controls.structuralSystem.value,
    seismicCategory: controls.seismicCategory.value,
    seismicGrade: controls.seismicGrade.value,
    concreteGrade: controls.concreteGrade.value,
    longitudinalGrade: controls.longitudinalGrade.value,
    stirrupGrade: controls.stirrupGrade.value,
    coverMm: numberOf(controls.coverMm),
    defaultAsMm: numberOf(controls.defaultAsMm),
    defaultLongitudinalRatio: numberOf(controls.defaultLongitudinalRatio),
    defaultStirrupRatio: numberOf(controls.defaultStirrupRatio),
    dcLimit: numberOf(controls.dcLimit),
    considerSeismic: considerSeismic.checked,
    highRise: highRise.checked,
  })
  addButton(api, dialog.footer, t('concrete.ui.cancel'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('concrete.ui.restore-defaults'),
    async () => {
      error.clear()
      await concreteApi.resetPreferences()
      dialog.close()
      api.notify?.(t('concrete.ui.preferences-restored-to-defaults'), 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    t('concrete.ui.save'),
    async () => {
      error.clear()
      try {
        await concreteApi.updatePreferences(collect())
        dialog.close()
        api.notify?.(t('concrete.ui.concrete-design-preferences-saved'), 'info')
        window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      } catch (failure) {
        error.show(failure instanceof Error ? failure.message : String(failure))
      }
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/* ───────────────────────────── 设计组 ───────────────────────────── */

export async function openGroupsDialog(api) {
  const existing = focusOpenDialog(DESIGN_GROUPS_DIALOG_ID)
  if (existing !== undefined) return existing
  const error = errorBox()
  const idInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: 'group-1' })
  const nameInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: t('concrete.ui.e-g-first-floor-frame-column') })
  const memberList = el('div', { class: 'bio-concrete-section' })
  const groupList = el('div', { class: 'bio-concrete-section' })
  /** 已选构件：id → 摘要（null = 摘要未载入，仍显示 #id）。 */
  const selected = new Map()
  let meta = null
  let groups = []
  let rows = []
  let total = 0
  let offset = 0
  let queried = false
  let loading = false
  let draft = { material: '', section: '', group: '', query: '' }
  let applied = { ...draft }

  const loadMeta = async () => {
    const response = await concreteApi.members({ view: 'filters' })
    meta = response.members ?? null
    groups = Array.isArray(meta?.groups) ? meta.groups : []
    render()
  }

  const runQuery = async (nextOffset = 0) => {
    if (loading || meta === null) return
    loading = true
    error.clear()
    render()
    try {
      const response = await concreteApi.members({
        view: 'rows',
        material: applied.material,
        section: applied.section,
        group: applied.group,
        q: applied.query,
        offset: nextOffset,
        limit: 200,
      })
      const page = response.members ?? null
      rows = Array.isArray(page?.rows) ? page.rows : []
      total = Number(page?.total) || 0
      offset = Number(page?.offset) || 0
      queried = true
      if (Array.isArray(page?.groups)) groups = page.groups
    } catch (failure) {
      rows = []
      total = 0
      offset = 0
      queried = true
      error.show(failure instanceof Error ? failure.message : String(failure))
    } finally {
      loading = false
      render()
    }
  }

  const loadSelected = async (memberIds) => {
    selected.clear()
    for (const memberId of memberIds) selected.set(memberId, null)
    render()
    if (memberIds.length === 0) return
    try {
      const response = await concreteApi.members({ view: 'rows', ids: memberIds, limit: 500 })
      const list = response.members?.rows
      if (Array.isArray(list)) {
        for (const row of list) selected.set(row.id, row)
      }
    } catch {
      // 摘要取不到不影响已选 id。
    }
    render()
  }

  const renderGroups = () => {
    groupList.replaceChildren()
    groupList.append(el('h4', { text: t('concrete.ui.existing-design-groups') }))
    if (groups.length === 0) {
      groupList.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-design-groups-yet-a-member-can-belong-to-one-group-only') }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'id' }),
          el('th', { text: t('concrete.ui.group-name') }),
          el('th', { text: t('concrete.ui.member') }),
          el('th', { text: t('concrete.ui.group-overrides') }),
          el('th', { text: t('concrete.ui.actions') }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const group of groups) {
      const edit = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.load-for-editing') })
      edit.addEventListener('click', () => {
        idInput.value = group.id
        nameInput.value = group.name
        void loadSelected(group.memberIds)
      })
      const overridesButton = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.group-override') })
      overridesButton.addEventListener('click', () => {
        const memberId = group.memberIds[0]
        if (memberId === undefined) {
          error.show(t('concrete.ui.this-group-has-no-members-so-group-overrides-cannot-be-set'))
          return
        }
        openMemberDesignDialog(api, { memberId, mode: 'group', groupId: group.id }).catch((failure) => {
          error.show(failure instanceof Error ? failure.message : String(failure))
        })
      })
      const remove = el('button', { class: 'bio-concrete-btn danger', type: 'button', text: t('concrete.ui.delete') })
      remove.addEventListener('click', async () => {
        error.clear()
        try {
          await concreteApi.deleteGroup(group.id)
          groups = groups.filter((candidate) => candidate.id !== group.id)
          api.notify?.(t('concrete.ui.design-group-name-deleted', { name: group.name }), 'info')
          window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
          await loadMeta()
        } catch (failure) {
          error.show(failure instanceof Error ? failure.message : String(failure))
        }
      })
      const overrideCount = Object.keys(group.overrides ?? {}).length
      body.append(
        el('tr', {}, [
          el('td', { text: group.id }),
          el('td', { text: group.name }),
          el('td', { text: group.memberIds.join(t('concrete.ui.enum-separator')) || '—' }),
          el('td', { text: overrideCount === 0 ? '—' : t('concrete.ui.count-members', { count: overrideCount }) }),
          el('td', {}, [edit, overridesButton, remove]),
        ]),
      )
    }
    table.append(body)
    groupList.append(table)
  }

  let selectedTable = null
  const destroySelectedTable = () => {
    selectedTable?.destroy()
    selectedTable = null
  }

  const renderSelected = () => {
    const panel = el('div', { class: 'bio-concrete-selected' })
    panel.append(el('h4', { text: t('concrete.ui.selected-members-count-filtering-or-paging-does-not-deselect-them', { count: selected.size }) }))
    if (selected.size === 0) {
      panel.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-members-selected-yet-filter-and-query-below-then-tick-the-members') }))
      return panel
    }
    const current = new Set(rows.map((row) => row.id))
    const hidden = [...selected.entries()].filter(([memberId]) => !current.has(memberId))
    if (hidden.length === 0) {
      panel.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-page-already-contains-all-selected-members') }))
      return panel
    }
    if (canUseSharedTable(api)) {
      // 已选成员可能远超 200 行（规范 §4.5 要求虚拟化）：宿主提供共享 Table
      // 时走 createDataTable 并开启虚拟窗口。共享 Table 单元格只渲染文本，
      // 放不下旧的每行「移出」按钮，因此改为勾选行 + 顶部「移出所选」。
      const entries = hidden.map(([memberId, info]) => ({ memberId, info }))
      let checked = new Set()
      const removeSelected = el('button', {
        class: 'bio-concrete-btn danger',
        type: 'button',
        text: t('concrete.ui.remove-selected-members', { count: 0 }),
        disabled: true,
      })
      removeSelected.addEventListener('click', () => {
        if (checked.size === 0) return
        for (const key of checked) selected.delete(Number(key))
        render()
      })
      const table = createDataTable(api, {
        columns: [
          {
            key: 'member',
            label: t('concrete.ui.member'),
            value: (entry) =>
              entry.info === null
                ? t('concrete.ui.memberid-summary-not-loaded', { memberId: entry.memberId })
                : `#${entry.info.id} ${entry.info.name}`,
          },
          { key: 'section', label: t('concrete.ui.section'), value: (entry) => entry.info?.section ?? '—' },
          { key: 'material', label: t('concrete.ui.material'), value: (entry) => entry.info?.material ?? '—' },
          { key: 'group', label: t('concrete.ui.current-design-group'), value: (entry) => entry.info?.group ?? '—' },
        ],
        rows: entries,
        rowKey: (entry) => String(entry.memberId),
        ariaLabel: t('concrete.ui.selected-members-count', { count: hidden.length }),
        virtualize: true,
        selectionMode: 'multiple',
        onSelectionChange: (keys) => {
          checked = new Set(keys)
          removeSelected.disabled = checked.size === 0
          removeSelected.textContent = t('concrete.ui.remove-selected-members', { count: checked.size })
        },
      })
      selectedTable = table
      panel.append(el('div', { class: 'bio-concrete-toolbar' }, [removeSelected]), table.element)
      return panel
    }
    // 旧宿主没有共享 Table：保留原来的原生表（每行一个「移出」按钮）。
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('concrete.ui.member') }),
          el('th', { text: t('concrete.ui.section') }),
          el('th', { text: t('concrete.ui.material') }),
          el('th', { text: t('concrete.ui.current-design-group') }),
          el('th', { text: '' }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const [memberId, info] of hidden) {
      const remove = el('button', { class: 'bio-concrete-btn danger', type: 'button', text: t('concrete.ui.remove') })
      remove.addEventListener('click', () => {
        selected.delete(memberId)
        render()
      })
      body.append(
        el('tr', {}, [
          el('td', { text: info === null ? t('concrete.ui.memberid-summary-not-loaded', { memberId: memberId }) : `#${info.id} ${info.name}` }),
          el('td', { text: info?.section ?? '—' }),
          el('td', { text: info?.material ?? '—' }),
          el('td', { text: info?.group ?? '—' }),
          el('td', {}, [remove]),
        ]),
      )
    }
    table.append(body)
    panel.append(table)
    return panel
  }

  const optionsOf = (values, label) => [['', label], ...(Array.isArray(values) ? values : []).map((value) => [value, value])]
  const selectField = (label, options, value, onChange) => {
    const select = selectInput(value, options.map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel })))
    select.className = 'bio-concrete-select'
    select.setAttribute('aria-label', label)
    select.addEventListener('change', () => onChange(select.value))
    return select
  }
  const labeled = (label, control) =>
    el('label', { class: 'bio-concrete-filter' }, [
      el('span', { class: 'bio-concrete-filter-label', text: label }),
      control,
    ])

  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [] }
    const toolbar = el('div', { class: 'bio-concrete-toolbar' })
    const material = selectField(t('concrete.ui.material'), optionsOf(facets.materials, t('concrete.ui.all-materials')), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField(t('concrete.ui.section'), optionsOf(facets.sections, t('concrete.ui.all-sections')), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField(t('concrete.ui.model-group'), optionsOf(facets.groups, t('concrete.ui.all-model-groups')), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    const query = el('input', {
      class: 'bio-concrete-input',
      type: 'search',
      placeholder: t('concrete.ui.search-member-id-name-section-material'),
      value: draft.query,
      'aria-label': t('concrete.ui.search-member-id-name-section-or-material'),
    })
    query.addEventListener('input', () => {
      draft = { ...draft, query: query.value }
    })
    query.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      applied = { ...draft }
      void runQuery(0)
    })
    const run = el('button', { class: 'bio-concrete-btn primary', type: 'button', text: loading ? t('concrete.ui.querying') : t('concrete.ui.query') })
    if (loading) run.disabled = true
    run.addEventListener('click', () => {
      applied = { ...draft }
      void runQuery(0)
    })
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.clear-filters') })
    clear.addEventListener('click', () => {
      draft = { material: '', section: '', group: '', query: '' }
      applied = { ...draft }
      queried = false
      rows = []
      total = 0
      offset = 0
      render()
    })
    toolbar.append(labeled(t('concrete.ui.material'), material), labeled(t('concrete.ui.section'), section), labeled(t('concrete.ui.model-group'), group), labeled(t('concrete.ui.search'), query), run, clear)
    return toolbar
  }

  const pager = () => {
    if (!queried) return null
    const shown = rows.length
    const node = el('div', { class: 'bio-concrete-pager' }, [
      el('span', { text: t('concrete.ui.total-total-showing-from-to', { total: total, from: shown === 0 ? 0 : offset + 1, to: offset + shown }) }),
    ])
    const previous = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.previous') })
    previous.disabled = loading || offset <= 0
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - 200))
    })
    const next = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.next') })
    next.disabled = loading || offset + shown >= total
    next.addEventListener('click', () => {
      if (offset + shown >= total || loading) return
      void runQuery(offset + 200)
    })
    node.append(previous, next)
    return node
  }

  const renderMembers = () => {
    destroySelectedTable()
    memberList.replaceChildren()
    memberList.append(el('h4', { text: t('concrete.ui.member-set-queried-on-demand-not-loaded-in-full') }))
    if (meta === null) {
      memberList.append(el('div', { class: 'bio-concrete-note', text: loading ? t('concrete.ui.loading-member-candidates') : t('concrete.ui.member-candidates-are-unavailable') }))
      return
    }
    if (meta.memberCount === 0) {
      memberList.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.the-current-document-has-no-frame-members') }))
      return
    }
    memberList.append(
      el('div', {
        class: 'bio-concrete-note',
        text: t('concrete.ui.the-document-has-count-members-opening-the-dialog-only-loads', { count: meta.memberCount }),
      }),
      renderToolbar(),
      renderSelected(),
    )
    if (!queried) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.set-material-section-group-search-filters-and-click-query-to-load') }))
      return
    }
    if (loading && rows.length === 0) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.querying') }))
      return
    }
    if (rows.length === 0) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.no-members-match-the-filters-broaden-the-filters-or-clear-them-and') }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('concrete.ui.select') }),
          el('th', { text: t('concrete.ui.member') }),
          el('th', { text: t('concrete.ui.section') }),
          el('th', { text: t('concrete.ui.material') }),
          el('th', { text: t('concrete.ui.length-m') }),
          el('th', { text: t('concrete.ui.current-design-group') }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const member of rows) {
      const checkbox = el('input', { type: 'checkbox', checked: selected.has(member.id) })
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.set(member.id, member)
        else selected.delete(member.id)
        render()
      })
      body.append(
        el('tr', {}, [
          el('td', {}, [checkbox]),
          el('td', { text: `${member.id} ${member.name}` }),
          el('td', { text: member.section }),
          el('td', { text: member.material }),
          el('td', { class: 'num', text: formatNumber(member.length, 3) }),
          el('td', { text: member.group }),
        ]),
      )
    }
    table.append(body)
    memberList.append(table)
    const pageNode = pager()
    if (pageNode !== null) memberList.append(pageNode)
  }

  const render = () => {
    renderGroups()
    renderMembers()
  }

  const groupLabelWidth = suggestLabelWidth([t('concrete.ui.design-group-id'), t('concrete.ui.design-group-name')])
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: t('concrete.ui.a-member-may-belong-to-only-one-design-group-saving-removes-it-from'),
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, t('concrete.ui.design-group-id'), idInput, {
        labelWidth: groupLabelWidth,
        width: 240,
        help: t('concrete.ui.stable-id-choose-your-own-when-creating-one-e-g-group-1'),
      }),
      formRow(api, t('concrete.ui.design-group-name'), nameInput, { labelWidth: groupLabelWidth, width: 240 }),
    ]),
    groupList,
    memberList,
    error.node,
  ])
  const onConcreteChanged = () => {
    void loadMeta()
  }
  window.addEventListener('bio:concrete-changed', onConcreteChanged)
  const dialog = openDialog(api, {
    id: DESIGN_GROUPS_DIALOG_ID,
    title: t('concrete.ui.concrete-design-group'),
    content,
    wide: true,
    onClose: () => {
      destroySelectedTable()
      window.removeEventListener('bio:concrete-changed', onConcreteChanged)
    },
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('concrete.ui.close'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('concrete.ui.save-design-group'),
    async () => {
      error.clear()
      const id = idInput.value.trim()
      const name = nameInput.value.trim()
      if (id === '' || name === '') throw new Error(t('concrete.ui.design-group-id-and-group-name-cannot-be-empty'))
      if (selected.size === 0) throw new Error(t('concrete.ui.select-at-least-one-member-2'))
      const existing = groups.find((candidate) => candidate.id === id)
      const overrides = { ...(existing?.overrides ?? {}) }
      for (const key of Object.keys(overrides)) {
        if (!selected.has(Number(key))) delete overrides[key]
      }
      await concreteApi.saveGroup({ id, name, memberIds: [...selected.keys()], overrides })
      api.notify?.(t('concrete.ui.design-group-name-saved', { name: name }), 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      await loadMeta()
      if (queried) await runQuery(offset)
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  loadMeta().catch((failure) => error.show(failure instanceof Error ? failure.message : String(failure)))
  return dialog
}

/* ───────────────────────── 构件覆盖项 ───────────────────────── */

function formatValue(fieldName, value) {
  if (value === undefined) return '—'
  if (value === null) return t('concrete.ui.auto')
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3)
  if (fieldName === 'seismicGrade' && typeof value === 'string') return seismicGradeLabel(value)
  return String(value)
}

function editorFor(fieldRow, initial) {
  const fieldName = fieldRow.field
  const effective = fieldRow.effectiveValue
  const enumValues =
    fieldName === 'concreteGrade'
      ? CONCRETE_GRADES
      : fieldName === 'longitudinalGrade' || fieldName === 'stirrupGrade'
        ? REBAR_GRADES
        : fieldName === 'seismicGrade'
          ? SEISMIC_GRADES
          : null
  if (enumValues !== null) {
    const initialValue = typeof initial === 'string' ? initial : ''
    const select = selectInput(
      initialValue,
      [{ value: '', label: t('concrete.ui.inherited') }, ...enumValues.map((value) => ({ value, label: fieldName === 'seismicGrade' ? seismicGradeLabel(value) : value }))],
      { width: 140 },
    )
    return {
      element: select,
      readValue: () => (select.value === '' ? undefined : select.value),
    }
  }
  // 覆盖表单元格里的数值输入：80px 只放 3–4 位数字，不再让整个 8 列表格
  // 被输入框的最小内容宽度顶出 720px。
  const initialValue = typeof initial === 'number' && Number.isFinite(initial) ? String(initial) : ''
  const input = el('input', {
    class: 'bio-concrete-input',
    type: 'number',
    step: fieldName === 'as' || fieldName === 'coverMm' ? '1' : '0.01',
    value: initialValue,
    placeholder: formatValue(fieldName, effective),
    style: 'width:80px',
  })
  return {
    element: input,
    readValue: () => {
      const text = input.value.trim()
      if (text === '') return undefined
      const parsed = Number(text)
      if (!Number.isFinite(parsed)) throw new Error(t('concrete.ui.field-is-not-a-valid-number-value', { field: concreteFieldLabel(fieldRow.field, fieldRow.label), value: text }))
      return parsed
    },
  }
}

/** 打开一个构件的覆盖项编辑对话框（支持 member 与 group 两种模式）。 */
export async function openMemberDesignDialog(api, options) {
  const dialogId = memberOverridesDialogId(options)
  const existing = focusOpenDialog(dialogId)
  if (existing !== undefined) return existing
  const isGroupMode = options.mode === 'group'
  const [response, state] = await Promise.all([
    concreteApi.member(options.memberId),
    isGroupMode ? concreteApi.state() : Promise.resolve(null),
  ])
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(dialogId)
  if (stillOpen !== undefined) return stillOpen
  const resolved = response.member
  const group = isGroupMode
    ? state.groups.find((candidate) => candidate.id === options.groupId)
    : undefined
  if (isGroupMode && group === undefined) throw new Error(t('concrete.ui.design-group-groupid-does-not-exist', { groupId: options.groupId }))
  const error = errorBox()
  const rows = []
  const table = el('table', { class: 'bio-concrete-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: t('concrete.ui.field') }),
        el('th', { text: t('concrete.ui.default') }),
        el('th', { text: t('concrete.ui.design-group') }),
        el('th', { text: t('concrete.ui.member-override') }),
        ...(isGroupMode ? [el('th', { text: t('concrete.ui.group-override-value') })] : []),
        el('th', { text: t('concrete.ui.effective') }),
        el('th', { text: t('concrete.ui.source') }),
        el('th', { text: '' }),
      ]),
    ]),
  ])
  const body = el('tbody')
  for (const fieldRow of resolved.fields) {
    const initial = isGroupMode ? fieldRow.groupValue : fieldRow.overrideValue
    const editor = editorFor(fieldRow, initial)
    rows.push({ fieldRow, initial, readValue: editor.readValue })
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.restore-inherited') })
    clear.addEventListener('click', async () => {
      error.clear()
      try {
        if (isGroupMode) {
          const nextOverrides = { ...(group.overrides ?? {}) }
          const fields = { ...(nextOverrides[String(options.memberId)] ?? {}) }
          delete fields[fieldRow.field]
          if (Object.keys(fields).length === 0) delete nextOverrides[String(options.memberId)]
          else nextOverrides[String(options.memberId)] = fields
          await concreteApi.saveGroup({
            id: group.id,
            name: group.name,
            memberIds: group.memberIds,
            overrides: nextOverrides,
          })
        } else {
          await concreteApi.clearMemberOverride(options.memberId, fieldRow.field)
        }
        window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
        dialog.close()
        await openMemberDesignDialog(api, options)
      } catch (failure) {
        error.show(failure instanceof Error ? failure.message : String(failure))
      }
    })
    body.append(
      el('tr', {}, [
        el('td', { text: concreteFieldLabel(fieldRow.field, fieldRow.label) }),
        el('td', { text: formatValue(fieldRow.field, fieldRow.defaultValue) }),
        el('td', { text: formatValue(fieldRow.field, fieldRow.groupValue) }),
        ...(isGroupMode
          ? [
              el('td', { text: formatValue(fieldRow.field, fieldRow.overrideValue) }),
              el('td', {}, [editor.element]),
            ]
          : [el('td', {}, [editor.element])]),
        el('td', { text: formatValue(fieldRow.field, fieldRow.effectiveValue) }),
        el('td', {}, [el('span', { class: 'bio-concrete-chip', text: designSourceLabel(fieldRow.source) })]),
        el('td', {}, [clear]),
      ]),
    )
  }
  table.append(body)
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: isGroupMode
        ? t('concrete.ui.design-group-group-member-memberid-group-overrides-member-override', { group: group.name, memberId: options.memberId }) +
          t('concrete.ui.blank-inputs-in-the-table-inherit-restore-inherited-clears-only-the')
        : t('concrete.ui.member-memberid-member-override-design-group-preferences-blank-inputs', { memberId: options.memberId }) +
          t('concrete.ui.restore-inherited-clears-only-the-current-field-saving-updates-the'),
    }),
    table,
    error.node,
  ])
  const dialog = openDialog(api, {
    id: dialogId,
    title: isGroupMode
      ? t('concrete.ui.design-group-group-overrides-member-memberid', { group: group.name, memberId: options.memberId })
      : t('concrete.ui.member-memberid-concrete-design-overrides', { memberId: options.memberId }),
    content,
    wide: true,
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('concrete.ui.cancel'), () => dialog.close())
  // 页脚顺序（规范 §4.4）：取消/关闭在左，危险操作在主操作左侧，主操作在最右。
  addButton(
    api,
    dialog.footer,
    isGroupMode ? t('concrete.ui.clear-this-member-s-group-override') : t('concrete.ui.clear-all-overrides'),
    async () => {
      error.clear()
      if (isGroupMode) {
        const nextOverrides = { ...(group.overrides ?? {}) }
        delete nextOverrides[String(options.memberId)]
        await concreteApi.saveGroup({
          id: group.id,
          name: group.name,
          memberIds: group.memberIds,
          overrides: nextOverrides,
        })
      } else {
        await concreteApi.clearMemberOverride(options.memberId)
      }
      dialog.close()
      api.notify?.(t('concrete.ui.overrides-cleared'), 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    t('concrete.ui.save'),
    async () => {
      error.clear()
      if (isGroupMode) {
        const nextFields = {}
        for (const row of rows) {
          const value = row.readValue()
          if (value !== undefined) nextFields[row.fieldRow.field] = value
        }
        const nextOverrides = { ...(group.overrides ?? {}) }
        if (Object.keys(nextFields).length === 0) delete nextOverrides[String(options.memberId)]
        else nextOverrides[String(options.memberId)] = nextFields
        await concreteApi.saveGroup({
          id: group.id,
          name: group.name,
          memberIds: group.memberIds,
          overrides: nextOverrides,
        })
        api.notify?.(t('concrete.ui.design-group-group-member-memberid-overrides-saved', { group: group.name, memberId: options.memberId }), 'info')
        window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
        dialog.close()
        return
      }
      const toSet = {}
      const toClear = []
      for (const row of rows) {
        const value = row.readValue()
        if (value === undefined) {
          if (row.initial !== undefined && row.initial !== null) toClear.push(row.fieldRow.field)
        } else if (value !== row.initial) {
          toSet[row.fieldRow.field] = value
        }
      }
      if (Object.keys(toSet).length === 0 && toClear.length === 0) {
        throw new Error(t('concrete.ui.no-overrides-to-save-blank-input-inherit'))
      }
      for (const field of toClear) {
        await concreteApi.clearMemberOverride(options.memberId, field)
      }
      if (Object.keys(toSet).length > 0) {
        await concreteApi.setMemberOverride(options.memberId, toSet)
      }
      api.notify?.(t('concrete.ui.member-memberid-overrides-saved', { memberId: options.memberId }), 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      dialog.close()
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const existing = focusOpenDialog(MEMBER_PICKER_DIALOG_ID)
  if (existing !== undefined) return existing
  const state = await concreteApi.state()
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(MEMBER_PICKER_DIALOG_ID)
  if (stillOpen !== undefined) return stillOpen
  const members = Array.isArray(state.members) ? state.members : []
  const error = errorBox()
  const searchInput = el('input', {
    class: 'bio-concrete-input',
    type: 'search',
    placeholder: t('concrete.ui.filter-by-member-id-name-section-design-group'),
    'aria-label': t('concrete.ui.filter-members'),
  })
  const select = el('select', { class: 'bio-concrete-select' })
  const matchNote = el('p', { class: 'bio-concrete-note', text: '' })
  const labelWidth = suggestLabelWidth([t('concrete.ui.filter'), t('concrete.ui.member')])

  const syncFilteredMembers = () => {
    const keyword = searchInput.value.trim().toLowerCase()
    const previousValue = select.value
    const filtered =
      keyword === ''
        ? members
        : members.filter((member) => {
            const haystack = `#${member.id} ${member.name ?? ''} ${member.sectionName ?? ''} ${member.groupName ?? ''}`.toLowerCase()
            return haystack.includes(keyword)
          })
    select.replaceChildren(
      ...filtered.map((member) =>
        el('option', {
          value: String(member.id),
          text: t('concrete.ui.member-option', {
            id: member.id,
            name: member.name,
            section: member.sectionName ?? t('concrete.ui.no-section'),
            groupSuffix: member.groupName === undefined ? '' : ` · ${member.groupName}`,
          }),
        }),
      ),
    )
    if (previousValue !== '' && filtered.some((member) => String(member.id) === previousValue)) {
      select.value = previousValue
    } else if (filtered.length > 0) {
      select.value = String(filtered[0].id)
    } else {
      select.value = ''
    }
    matchNote.textContent =
      members.length === 0
        ? t('concrete.ui.the-current-document-has-no-frame-members-0-0')
        : filtered.length === 0
          ? t('concrete.ui.no-matching-members-0-total-adjust-the-filters', { total: members.length })
          : t('concrete.ui.matched-total-members-matched', { matched: filtered.length, total: members.length })
  }

  searchInput.addEventListener('input', syncFilteredMembers)
  syncFilteredMembers()

  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: t('concrete.ui.member-overrides-take-precedence-over-design-groups-and-preferences'),
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, t('concrete.ui.filter'), searchInput, { labelWidth, width: 420 }),
      formRow(api, t('concrete.ui.member'), select, {
        labelWidth,
        width: 420,
        help: t('concrete.ui.to-edit-design-group-overrides-open-group-overrides-from-the-design'),
      }),
    ]),
    matchNote,
    error.node,
  ])
  const dialog = openDialog(api, { id: MEMBER_PICKER_DIALOG_ID, title: t('concrete.ui.member-design-overrides'), content })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('concrete.ui.cancel'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('concrete.ui.edit-override'),
    async () => {
      error.clear()
      if (members.length === 0) throw new Error(t('concrete.ui.the-current-document-has-no-frame-members'))
      if (select.value === '') throw new Error(t('concrete.ui.no-matching-members-adjust-the-filters'))
      const memberId = Number(select.value)
      dialog.close()
      await openMemberDesignDialog(api, { memberId, mode: 'member' })
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}
