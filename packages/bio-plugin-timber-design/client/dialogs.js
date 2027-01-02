/**
 * 木结构设计对话框：首选项 / 设计组 / 构件覆盖项。
 *
 * 全部走 `timberApi`（`/api/timber/*`），不直接读文档或 Results——服务端是唯一
 * 真相（sidecar + 结果缓存）。覆盖项表格按「默认 / 设计组 / 构件覆盖 / 生效 /
 * 来源」五列展示，每行可单独「恢复继承」，满足 SAP2000 式的可解释参数。
 */

import { t } from './i18n.js'
import { timberApi } from './api.js'
import { TIMBER_HELP } from './help.js'
import {
  DEFLECTION_CATEGORIES,
  LATERAL_BRACING,
  MEMBER_CATEGORIES,
  MOISTURE_CONDITIONS,
  SERVICE_CONDITIONS,
  TIMBER_GROUPS,
  WORKING_LIVES,
} from './messages.js'
import { formRow, numberInput, selectInput, suggestLabelWidth, textInput } from './form-kit.js'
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
const PREFERENCES_DIALOG_ID = 'bio-timber.preferences'
const DESIGN_GROUPS_DIALOG_ID = 'bio-timber.design-groups'
const MEMBER_PICKER_DIALOG_ID = 'bio-timber.member-picker'
/** 覆盖项按模式+构件（组模式再加组 id）区分：不同入口不共享编辑状态。 */
const memberOverridesDialogId = (options) =>
  options.mode === 'group'
    ? `bio-timber.member-overrides.group.${options.groupId}.member.${options.memberId}`
    : `bio-timber.member-overrides.member.${options.memberId}`

/** 选择本次要验算的组合；确认返回组合名数组，取消返回 undefined。 */
export function openRunCombinationsDialog(api, options = {}) {
  return openCombinationPicker({
    api,
    combinations: options.combinations,
    prefix: 'bio-timber',
    id: 'bio-timber.run-combinations',
    title: t('timber.ui.choose-check-combinations'),
    el,
    openDialog,
    addButton,
    useDialogError,
    errorBox,
  })
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

const serviceLabels = () => ({
  indoor: t('timber.ui.normal-indoor-condition-1-0-1-0'),
  outdoor: t('timber.ui.exposed-environment-0-9-0-85'),
  'high-temperature': t('timber.ui.long-term-high-temperature-40-50-c-0-8-0-8'),
  'permanent-load': t('timber.ui.when-checking-under-permanent-load-0-8-0-8-sustained-load'),
  'timber-structure': t('timber.ui.for-timber-structures-0-9-1-0'),
  'construction-short-term': t('timber.ui.short-term-construction-maintenance-condition-1-2-1-0'),
})
const lifeLabels = () => ({ '5': t('timber.ui.5-years-1-10-1-10'), '25': t('timber.ui.25-years-1-05-1-05'), '50': t('timber.ui.50-years-1-00-1-00'), '100': t('timber.ui.100-years-or-more-0-90-0-90') })
const moistureLabels = () => ({ 'air-dry': t('timber.ui.air-dry-timber-no-reduction'), wet: t('timber.ui.wet-timber-moisture-25-e-0-90') })
const memberCategoryLabels = () => ({ main: t('timber.ui.primary-member-120'), general: t('timber.ui.secondary-member-150'), bracing: t('timber.ui.brace-200') })
const lateralBracingLabels = () => ({
  none: t('timber.ui.no-intermediate-lateral-support-h-b-4-allows-l-1'),
  purlins: t('timber.ui.purlin-and-similar-lateral-support-h-b-5'),
  sheathing: t('timber.ui.sheathing-joists-h-b-6-5'),
  'sheathing-diaphragm': t('timber.ui.sheathing-diaphragm-h-b-7-5'),
  'edges-fixed': t('timber.ui.continuous-restraint-at-top-and-bottom-edges-h-b-9'),
})
const deflectionLabels = () => ({
  purlin: t('timber.ui.purlin-l-200-or-l-250'),
  rafter: t('timber.ui.rafter-l-150'),
  'ceiling-beam': t('timber.ui.suspended-ceiling-bending-member-l-250'),
  'floor-joist': t('timber.ui.floor-beam-joist-l-250'),
  'wall-stud-rigid': t('timber.ui.wall-stud-rigid-sheathing-l-360'),
  'wall-stud-flexible': t('timber.ui.wall-stud-flexible-sheathing-l-250'),
  'roof-girder-industrial': t('timber.ui.roof-girder-industrial-l-120'),
  'roof-girder-civil-no-plaster': t('timber.ui.roof-girder-residential-no-plaster-ceiling-l-180'),
  'roof-girder-civil-plaster': t('timber.ui.roof-girder-residential-with-plaster-ceiling-l-240'),
})
const optionsOf = (values, labels) => values.map((value) => ({ value, label: labels[value] ?? value }))

export async function openPreferencesDialog(api) {
  const existing = focusOpenDialog(PREFERENCES_DIALOG_ID)
  if (existing !== undefined) return existing
  const state = await timberApi.state()
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(PREFERENCES_DIALOG_ID)
  if (stillOpen !== undefined) return stillOpen
  const preferences = state.preferences
  const error = errorBox()
  const SELECT_WIDTH = 230
  const NUMBER_WIDTH = 80
  const labelWidth = suggestLabelWidth([
    t('timber.ui.code-version'),
    t('timber.ui.grade-group'),
    t('timber.ui.service-condition'),
    t('timber.ui.design-working-life'),
    t('timber.ui.moisture-condition'),
    t('timber.ui.size-adjustment-4-3-2-2'),
    t('timber.ui.compression-member-category'),
    t('timber.ui.deflection-limit-category'),
    t('timber.ui.kx-strong-axis'),
    t('timber.ui.ky-weak-axis'),
    'Lx',
    'Ly',
    'le/ lu',
    t('timber.ui.lateral-support-condition'),
    'e0/h',
    t('timber.ui.d-c-limit'),
    t('timber.ui.seismic-adjustment-re'),
  ])
  const controls = {
    gradeGroup: selectInput(preferences.gradeGroup, optionsOf(TIMBER_GROUPS, { A: t('timber.ui.group-a'), B: t('timber.ui.group-b') })),
    serviceCondition: selectInput(preferences.serviceCondition, optionsOf(SERVICE_CONDITIONS, serviceLabels())),
    workingLife: selectInput(preferences.workingLife, optionsOf(WORKING_LIVES, lifeLabels())),
    moisture: selectInput(preferences.moisture, optionsOf(MOISTURE_CONDITIONS, moistureLabels())),
    memberCategory: selectInput(preferences.memberCategory, optionsOf(MEMBER_CATEGORIES, memberCategoryLabels())),
    deflectionCategory: selectInput(preferences.deflectionCategory, optionsOf(DEFLECTION_CATEGORIES, deflectionLabels())),
    defaultKx: numberInput(api, preferences.defaultKx, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Kx' }),
    defaultKy: numberInput(api, preferences.defaultKy, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Ky' }),
    defaultLx: numberInput(api, preferences.defaultLx, { min: 0, step: 0.1, unit: 'm', width: NUMBER_WIDTH, ariaLabel: 'Lx' }),
    defaultLy: numberInput(api, preferences.defaultLy, { min: 0, step: 0.1, unit: 'm', width: NUMBER_WIDTH, ariaLabel: 'Ly' }),
    defaultLeFactor: numberInput(api, preferences.defaultLeFactor, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'le/lu' }),
    defaultLateralBracing: selectInput(preferences.defaultLateralBracing, optionsOf(LATERAL_BRACING, lateralBracingLabels())),
    defaultInitialEccentricityRatio: numberInput(api, preferences.defaultInitialEccentricityRatio, { min: 0, max: 1, step: 0.01, width: NUMBER_WIDTH, ariaLabel: 'e0/h' }),
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, width: NUMBER_WIDTH, ariaLabel: t('timber.ui.d-c-limit') }),
  }
  const applySizeAdjustment = el('input', { type: 'checkbox', checked: preferences.applySizeAdjustment })
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const row = (label, control, options = {}) => formRow(api, label, control, { labelWidth, ...options })
  const content = el('div', {}, [
    el('div', { class: 'bio-form-grid' }, [
      row(t('timber.ui.code-version'), el('span', { class: 'bio-form-static', text: 'GB 50005-2017' }), { help: TIMBER_HELP.codeVersion }),
      row(t('timber.ui.grade-group'), controls.gradeGroup, { width: SELECT_WIDTH, help: TIMBER_HELP.gradeGroup }),
      row(t('timber.ui.service-condition'), controls.serviceCondition, { width: SELECT_WIDTH, help: TIMBER_HELP.serviceCondition }),
      row(t('timber.ui.design-working-life'), controls.workingLife, { width: SELECT_WIDTH, help: TIMBER_HELP.workingLife }),
      row(t('timber.ui.moisture-condition'), controls.moisture, { width: SELECT_WIDTH, help: TIMBER_HELP.moisture }),
      row(
        t('timber.ui.size-adjustment-4-3-2-2'),
        el('label', { class: 'bio-timber-check' }, [
          applySizeAdjustment,
          el('span', { text: t('timber.ui.strength-increased-by-10-when-the-shorter-side-is-150-mm') }),
        ]),
        { help: TIMBER_HELP.applySizeAdjustment },
      ),
      row(t('timber.ui.compression-member-category'), controls.memberCategory, { width: SELECT_WIDTH, help: TIMBER_HELP.memberCategory }),
      row(t('timber.ui.deflection-limit-category'), controls.deflectionCategory, { width: SELECT_WIDTH, help: TIMBER_HELP.deflectionCategory }),
      row(t('timber.ui.kx-strong-axis'), controls.defaultKx, { help: TIMBER_HELP.Kx }),
      row(t('timber.ui.ky-weak-axis'), controls.defaultKy, { help: TIMBER_HELP.Ky }),
      row('Lx', controls.defaultLx, { help: TIMBER_HELP.Lx }),
      row('Ly', controls.defaultLy, { help: TIMBER_HELP.Ly }),
      row('le/lu', controls.defaultLeFactor, { help: TIMBER_HELP.leFactor }),
      row(t('timber.ui.lateral-support-condition'), controls.defaultLateralBracing, { width: SELECT_WIDTH, help: TIMBER_HELP.lateralBracing }),
      row('e0/h', controls.defaultInitialEccentricityRatio, { help: TIMBER_HELP.initialEccentricityRatio }),
      row(t('timber.ui.d-c-limit'), controls.dcLimit, {
        hint: t('timber.ui.0-5-1-0-may-be-stricter-than-the-code-never-looser'),
        help: TIMBER_HELP.dcLimit,
      }),
      row(
        t('timber.ui.seismic-adjustment-re'),
        el('label', { class: 'bio-timber-check' }, [
          considerSeismic,
          el('span', { text: t('timber.ui.seismic-combinations-per-table-4-2-10-columns-beams-0-80-tension') }),
        ]),
        { help: TIMBER_HELP.considerSeismic },
      ),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { id: PREFERENCES_DIALOG_ID, title: t('timber.ui.timber-design-preferences'), content })
  useDialogError(dialog, error)
  const numberOrNull = (control) => {
    if (typeof control.value === 'number') return control.value
    const text = String(control.value ?? '').trim()
    if (text === '') return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  const numberOf = (control) => {
    const value = numberOrNull(control)
    return value === null ? 0 : value
  }
  const collect = () => ({
    gradeGroup: controls.gradeGroup.value,
    serviceCondition: controls.serviceCondition.value,
    workingLife: controls.workingLife.value,
    moisture: controls.moisture.value,
    applySizeAdjustment: applySizeAdjustment.checked,
    memberCategory: controls.memberCategory.value,
    deflectionCategory: controls.deflectionCategory.value,
    defaultKx: numberOf(controls.defaultKx),
    defaultKy: numberOf(controls.defaultKy),
    defaultLx: numberOrNull(controls.defaultLx),
    defaultLy: numberOrNull(controls.defaultLy),
    defaultLeFactor: numberOf(controls.defaultLeFactor),
    defaultLateralBracing: controls.defaultLateralBracing.value,
    defaultInitialEccentricityRatio: numberOf(controls.defaultInitialEccentricityRatio),
    dcLimit: numberOf(controls.dcLimit),
    considerSeismic: considerSeismic.checked,
  })
  addButton(api, dialog.footer, t('timber.ui.cancel'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('timber.ui.restore-defaults'),
    async () => {
      error.clear()
      await timberApi.resetPreferences()
      dialog.close()
      api.notify?.(t('timber.ui.preferences-restored-to-defaults'), 'info')
      window.dispatchEvent(new CustomEvent('bio:timber-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    t('timber.ui.save'),
    async () => {
      error.clear()
      try {
        await timberApi.updatePreferences(collect())
        dialog.close()
        api.notify?.(t('timber.ui.timber-design-preferences-saved'), 'info')
        window.dispatchEvent(new CustomEvent('bio:timber-changed'))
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
  const nameInput = el('input', { class: 'bio-timber-input', type: 'text', placeholder: t('timber.ui.e-g-first-floor-frame-column') })
  const idInput = el('input', { class: 'bio-timber-input', type: 'text', placeholder: 'group-1' })
  const groupTable = el('div', {})
  const memberList = el('div', { class: 'bio-timber-section' })
  /** 已选构件：id → 摘要（null = 还没有该行摘要，仍显示 #id）。 */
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

  const selectionCount = () => selected.size

  const loadMeta = async () => {
    const response = await timberApi.members({ view: 'filters' })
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
      const response = await timberApi.members({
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

  /** 载入已有组：先把 id 放进已选集合，再补摘要让名称/截面可见。 */
  const loadSelected = async (memberIds) => {
    selected.clear()
    for (const memberId of memberIds) selected.set(memberId, null)
    render()
    if (memberIds.length === 0) return
    try {
      const response = await timberApi.members({ view: 'rows', ids: memberIds, limit: 500 })
      const list = response.members?.rows
      if (Array.isArray(list)) {
        for (const row of list) selected.set(row.id, row)
      }
    } catch {
      // 摘要取不到不影响已选 id：界面仍显示 #id 并可保存。
    }
    render()
  }

  const renderGroups = () => {
    groupTable.replaceChildren()
    groupTable.append(el('h4', { text: t('timber.ui.existing-design-groups') }))
    if (groups.length === 0) {
      groupTable.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.no-design-groups-yet-a-member-can-belong-to-one-group-only-groups-can') }))
      return
    }
    const table = el('table', { class: 'bio-timber-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'id' }),
          el('th', { text: t('timber.ui.group-name') }),
          el('th', { text: t('timber.ui.member') }),
          el('th', { text: t('timber.ui.group-overrides') }),
          el('th', { text: t('timber.ui.actions') }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const group of groups) {
      const edit = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.load-for-editing') })
      edit.addEventListener('click', () => {
        idInput.value = group.id
        nameInput.value = group.name
        void loadSelected(group.memberIds)
      })
      const overridesButton = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.group-override') })
      overridesButton.addEventListener('click', () => {
        const memberId = group.memberIds[0]
        if (memberId === undefined) {
          error.show(t('timber.ui.this-group-has-no-members-so-group-overrides-cannot-be-set'))
          return
        }
        openMemberDesignDialog(api, { memberId, mode: 'group', groupId: group.id }).catch((failure) => {
          error.show(failure instanceof Error ? failure.message : String(failure))
        })
      })
      const remove = el('button', { class: 'bio-timber-btn danger', type: 'button', text: t('timber.ui.delete') })
      remove.addEventListener('click', async () => {
        error.clear()
        try {
          await timberApi.deleteGroup(group.id)
          groups = groups.filter((candidate) => candidate.id !== group.id)
          api.notify?.(t('timber.ui.design-group-name-deleted', { name: group.name }), 'info')
          window.dispatchEvent(new CustomEvent('bio:timber-changed'))
          await loadMeta()
        } catch (failure) {
          error.show(failure instanceof Error ? failure.message : String(failure))
        }
      })
      body.append(
        el('tr', {}, [
          el('td', { text: group.id }),
          el('td', { text: group.name }),
          el('td', { text: group.memberIds.map((id) => `#${id}`).join(t('timber.ui.enum-separator')) || '—' }),
          el('td', { text: Object.keys(group.overrides).length === 0 ? '—' : t('timber.ui.count-members', { count: Object.keys(group.overrides).length }) }),
          el('td', {}, [edit, overridesButton, remove]),
        ]),
      )
    }
    table.append(body)
    groupTable.append(table)
  }

  let selectedTable = null
  const destroySelectedTable = () => {
    selectedTable?.destroy()
    selectedTable = null
  }

  const renderSelected = () => {
    const panel = el('div', { class: 'bio-timber-selected' })
    panel.append(el('h4', { text: t('timber.ui.selected-members-count-filtering-or-paging-does-not-deselect-them', { count: selectionCount() }) }))
    if (selectionCount() === 0) {
      panel.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.no-members-selected-yet-filter-and-query-below-then-tick-the-members') }))
      return panel
    }
    const current = new Set(rows.map((row) => row.id))
    const hidden = [...selected.entries()].filter(([memberId]) => !current.has(memberId))
    if (hidden.length === 0) {
      panel.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-page-already-contains-all-selected-members') }))
      return panel
    }
    if (canUseSharedTable(api)) {
      // 已选成员可能远超 200 行（规范 §4.5 要求虚拟化）：宿主提供共享 Table
      // 时走 createDataTable 并开启虚拟窗口。共享 Table 单元格只渲染文本，
      // 放不下旧的每行「移出」按钮，因此改为勾选行 + 顶部「移出所选」。
      const entries = hidden.map(([memberId, info]) => ({ memberId, info }))
      let checked = new Set()
      const removeSelected = el('button', {
        class: 'bio-timber-btn danger',
        type: 'button',
        text: t('timber.ui.remove-selected-members', { count: 0 }),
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
            label: t('timber.ui.member'),
            value: (entry) =>
              entry.info === null
                ? t('timber.ui.memberid-summary-not-loaded', { memberId: entry.memberId })
                : `#${entry.info.id} ${entry.info.name}`,
          },
          { key: 'section', label: t('timber.ui.section'), value: (entry) => entry.info?.section ?? '—' },
          { key: 'material', label: t('timber.ui.material'), value: (entry) => entry.info?.material ?? '—' },
          { key: 'group', label: t('timber.ui.current-design-group'), value: (entry) => entry.info?.group ?? '—' },
        ],
        rows: entries,
        rowKey: (entry) => String(entry.memberId),
        ariaLabel: t('timber.ui.selected-members-count', { count: hidden.length }),
        virtualize: true,
        selectionMode: 'multiple',
        onSelectionChange: (keys) => {
          checked = new Set(keys)
          removeSelected.disabled = checked.size === 0
          removeSelected.textContent = t('timber.ui.remove-selected-members', { count: checked.size })
        },
      })
      selectedTable = table
      panel.append(el('div', { class: 'bio-timber-toolbar' }, [removeSelected]), table.element)
      return panel
    }
    // 旧宿主没有共享 Table：保留原来的原生表（每行一个「移出」按钮）。
    const table = el('table', { class: 'bio-timber-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('timber.ui.member') }),
          el('th', { text: t('timber.ui.section') }),
          el('th', { text: t('timber.ui.material') }),
          el('th', { text: t('timber.ui.current-design-group') }),
          el('th', { text: '' }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const [memberId, info] of hidden) {
      const remove = el('button', { class: 'bio-timber-btn danger', type: 'button', text: t('timber.ui.remove') })
      remove.addEventListener('click', () => {
        selected.delete(memberId)
        render()
      })
      body.append(
        el('tr', {}, [
          el('td', { text: info === null ? t('timber.ui.memberid-summary-not-loaded', { memberId: memberId }) : `#${info.id} ${info.name}` }),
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
    select.className = 'bio-timber-select'
    select.setAttribute('aria-label', label)
    select.addEventListener('change', () => onChange(select.value))
    return select
  }
  const labeled = (label, control) =>
    el('label', { class: 'bio-timber-filter' }, [
      el('span', { class: 'bio-timber-filter-label', text: label }),
      control,
    ])

  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [] }
    const toolbar = el('div', { class: 'bio-timber-toolbar' })
    const material = selectField(t('timber.ui.material'), optionsOf(facets.materials, t('timber.ui.all-materials')), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField(t('timber.ui.section'), optionsOf(facets.sections, t('timber.ui.all-sections')), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField(t('timber.ui.model-group'), optionsOf(facets.groups, t('timber.ui.all-model-groups')), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    const query = el('input', {
      class: 'bio-timber-input',
      type: 'search',
      placeholder: t('timber.ui.search-member-id-name-section-material'),
      value: draft.query,
      'aria-label': t('timber.ui.search-member-id-name-section-or-material'),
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
    const run = el('button', { class: 'bio-timber-btn primary', type: 'button', text: loading ? t('timber.ui.querying') : t('timber.ui.query') })
    if (loading) run.disabled = true
    run.addEventListener('click', () => {
      applied = { ...draft }
      void runQuery(0)
    })
    const clear = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.clear-filters') })
    clear.addEventListener('click', () => {
      draft = { material: '', section: '', group: '', query: '' }
      applied = { ...draft }
      queried = false
      rows = []
      total = 0
      offset = 0
      render()
    })
    toolbar.append(
      labeled(t('timber.ui.material'), material),
      labeled(t('timber.ui.section'), section),
      labeled(t('timber.ui.model-group'), group),
      labeled(t('timber.ui.search'), query),
      run,
      clear,
    )
    return toolbar
  }

  const pager = () => {
    if (!queried) return null
    const shown = rows.length
    const node = el('div', { class: 'bio-timber-pager' }, [
      el('span', { text: t('timber.ui.total-total-showing-from-to', { total: total, from: shown === 0 ? 0 : offset + 1, to: offset + shown }) }),
    ])
    const previous = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.previous') })
    previous.disabled = loading || offset <= 0
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - 200))
    })
    const next = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.next') })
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
    memberList.append(el('h4', { text: t('timber.ui.member-set-queried-on-demand-not-loaded-in-full') }))
    if (meta === null) {
      memberList.append(el('div', { class: 'bio-timber-note', text: loading ? t('timber.ui.loading-member-candidates') : t('timber.ui.member-candidates-are-unavailable') }))
      return
    }
    if (meta.memberCount === 0) {
      memberList.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.the-current-document-has-no-frame-members') }))
      return
    }
    memberList.append(
      el('div', {
        class: 'bio-timber-note',
        text: t('timber.ui.the-document-has-count-members-opening-the-dialog-only-loads', { count: meta.memberCount }),
      }),
      renderToolbar(),
      renderSelected(),
    )
    if (!queried) {
      memberList.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.set-material-section-group-search-filters-and-click-query-to-load') }))
      return
    }
    if (loading && rows.length === 0) {
      memberList.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.querying') }))
      return
    }
    if (rows.length === 0) {
      memberList.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.no-members-match-the-filters-broaden-the-filters-or-clear-them-and') }))
      return
    }
    const table = el('table', { class: 'bio-timber-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('timber.ui.select') }),
          el('th', { text: t('timber.ui.member') }),
          el('th', { text: t('timber.ui.section') }),
          el('th', { text: t('timber.ui.material') }),
          el('th', { text: t('timber.ui.length-m') }),
          el('th', { text: t('timber.ui.current-design-group') }),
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
  const groupLabelWidth = suggestLabelWidth([t('timber.ui.design-group-id'), t('timber.ui.design-group-name')])
  const content = el('div', {}, [
    el('p', {
      class: 'bio-timber-note',
      // 只保留一句影响用户操作的规则；参数级解释交给各字段的「?」。
      text: t('timber.ui.a-member-may-belong-to-only-one-design-group-saving-removes-it-from'),
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, t('timber.ui.design-group-id'), idInput, {
        labelWidth: groupLabelWidth,
        width: 240,
        help: t('timber.ui.stable-id-choose-your-own-when-creating-one-e-g-group-1'),
      }),
      formRow(api, t('timber.ui.design-group-name'), nameInput, { labelWidth: groupLabelWidth, width: 240 }),
    ]),
    groupTable,
    memberList,
    error.node,
  ])
  const onTimberChanged = () => {
    void loadMeta()
  }
  window.addEventListener('bio:timber-changed', onTimberChanged)
  const dialog = openDialog(api, {
    id: DESIGN_GROUPS_DIALOG_ID,
    title: t('timber.ui.timber-design-group'),
    content,
    wide: true,
    onClose: () => {
      destroySelectedTable()
      window.removeEventListener('bio:timber-changed', onTimberChanged)
    },
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('timber.ui.close'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('timber.ui.save-design-group'),
    async () => {
      error.clear()
      const id = idInput.value.trim()
      const name = nameInput.value.trim()
      if (id === '') throw new Error(t('timber.ui.design-group-id-cannot-be-empty'))
      if (name === '') throw new Error(t('timber.ui.design-group-name-cannot-be-empty'))
      if (selected.size === 0) throw new Error(t('timber.ui.select-at-least-one-member'))
      const existing = groups.find((group) => group.id === id)
      const overrides = { ...(existing?.overrides ?? {}) }
      // 被移出组的构件，其组覆盖项一并移除（避免看不见的悬空覆盖）。
      for (const key of Object.keys(overrides)) {
        if (!selected.has(Number(key))) delete overrides[key]
      }
      await timberApi.saveGroup({
        id,
        name,
        memberIds: [...selected.keys()].sort((a, b) => a - b),
        overrides,
      })
      api.notify?.(t('timber.ui.design-group-name-saved', { name: name }), 'info')
      window.dispatchEvent(new CustomEvent('bio:timber-changed'))
      await loadMeta()
      if (queried) await runQuery(offset)
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  loadMeta().catch((failure) => error.show(failure instanceof Error ? failure.message : String(failure)))
  return dialog
}

/* ───────────────────────── 构件 / 组覆盖项 ───────────────────────── */

// 覆盖表的字段短标签 + 完整说明（title / 错误文案共用）。
// 8 列覆盖表在 wide(720) 里本来就紧：把"强轴计算长度系数"这类解释从列宽
// 挪到 title，标签只留 Kx/Lx/le 等短标签，表格才不会为说明文字留出一大截横向滚动。
const FIELD_DEFS = [
  { key: 'Kx', label: 'Kx', get description() { return t('timber.ui.strong-axis-about-w-effective-length-factor') }, kind: 'number', min: 0.1, max: 10 },
  { key: 'Ky', label: 'Ky', get description() { return t('timber.ui.weak-axis-about-v-effective-length-factor') }, kind: 'number', min: 0.1, max: 10 },
  { key: 'Lx', label: 'Lx (m)', get description() { return t('timber.ui.strong-axis-effective-length-m') }, kind: 'number', min: 0 },
  { key: 'Ly', label: 'Ly (m)', get description() { return t('timber.ui.weak-axis-effective-length-m') }, kind: 'number', min: 0 },
  { key: 'leFactor', label: 'le/lu', get description() { return t('timber.ui.lateral-effective-length-factor-for-bending-members-table-5-2-2-2') }, kind: 'number', min: 0.1, max: 10 },
  { key: 'lateralBracing', get label() { return t('timber.ui.lateral-support') }, kind: 'enum', options: [...LATERAL_BRACING] },
  { key: 'gradeGroup', get label() { return t('timber.ui.group') }, kind: 'enum', options: [...TIMBER_GROUPS] },
  { key: 'memberCategory', get label() { return t('timber.ui.compression-category') }, kind: 'enum', options: [...MEMBER_CATEGORIES] },
  { key: 'deflectionCategory', get label() { return t('timber.ui.deflection-category') }, kind: 'enum', options: [...DEFLECTION_CATEGORIES] },
  { key: 'initialEccentricityRatio', label: 'e0/h', get description() { return t('timber.ui.beam-column-initial-eccentricity-factor-5-3-2') }, kind: 'number', min: 0, max: 1 },
  { key: 'dcLimit', get label() { return t('timber.ui.d-c-limit') }, kind: 'number', min: 0.5, max: 1 },
  { key: 'designSection', get label() { return t('timber.ui.design-section') }, kind: 'json' },
]

const fieldDescription = (def) => def.description ?? def.label

function preferenceValue(preferences, key) {
  if (key === 'dcLimit') return preferences.dcLimit
  if (key === 'Kx') return preferences.defaultKx
  if (key === 'Ky') return preferences.defaultKy
  if (key === 'Lx') return preferences.defaultLx
  if (key === 'Ly') return preferences.defaultLy
  if (key === 'leFactor') return preferences.defaultLeFactor
  if (key === 'lateralBracing') return preferences.defaultLateralBracing
  if (key === 'gradeGroup') return preferences.gradeGroup
  if (key === 'memberCategory') return preferences.memberCategory
  if (key === 'deflectionCategory') return preferences.deflectionCategory
  if (key === 'initialEccentricityRatio') return preferences.defaultInitialEccentricityRatio
  if (key === 'designSection') return null
  return null
}

function displayValue(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function parseInput(def, raw) {
  if (raw === '') return { present: false }
  if (def.kind === 'number') {
    const value = Number(raw)
    if (!Number.isFinite(value)) throw new Error(t('timber.ui.field-is-not-a-number-raw', { field: fieldDescription(def), raw: raw }))
    return { present: true, value }
  }
  if (def.kind === 'enum') return { present: true, value: raw }
  if (def.kind === 'json') {
    try {
      const value = JSON.parse(raw)
      return { present: true, value }
    } catch {
      throw new Error(t('timber.ui.field-is-not-valid-json-raw-example-shape-rect-params-b-0-2-h-0-4', { field: fieldDescription(def), raw: raw }))
    }
  }
  return { present: true, value: raw }
}

export async function openMemberDesignDialog(api, options) {
  const dialogId = memberOverridesDialogId(options)
  const existing = focusOpenDialog(dialogId)
  if (existing !== undefined) return existing
  const state = await timberApi.state()
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(dialogId)
  if (stillOpen !== undefined) return stillOpen
  const memberSummary = state.members.find((member) => member.id === options.memberId)
  if (memberSummary === undefined) throw new Error(t('timber.ui.member-memberid-does-not-exist', { memberId: options.memberId }))
  const group = options.mode === 'group'
    ? state.groups.find((candidate) => candidate.id === options.groupId)
    : state.groups.find((candidate) => candidate.memberIds.includes(options.memberId))
  if (options.mode === 'group' && group === undefined) throw new Error(t('timber.ui.design-group-groupid-does-not-exist', { groupId: options.groupId }))
  const groupFields = (options.mode === 'group' ? group.overrides : group?.overrides)?.[String(options.memberId)] ?? {}
  const memberFields = state.memberOverrides[String(options.memberId)] ?? {}
  const error = errorBox()
  const rows = []
  const table = el('table', { class: 'bio-timber-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: t('timber.ui.field') }),
        el('th', { text: t('timber.ui.default') }),
        el('th', { text: t('timber.ui.design-group') }),
        el('th', { text: t('timber.ui.member-override') }),
        el('th', { text: t('timber.ui.effective') }),
        el('th', { text: t('timber.ui.source') }),
        el('th', { text: options.mode === 'group' ? t('timber.ui.group-override-value') : t('timber.ui.override-value') }),
        el('th', { text: t('timber.ui.restore-inherited') }),
      ]),
    ]),
  ])
  const body = el('tbody', {})
  for (const def of FIELD_DEFS) {
    const defaultValue = preferenceValue(state.preferences, def.key)
    const groupValue = groupFields[def.key]
    const overrideValue = memberFields[def.key]
    const effective =
      overrideValue !== undefined ? overrideValue : groupValue !== undefined ? groupValue : defaultValue
    const source = overrideValue !== undefined ? t('timber.ui.member-override') : groupValue !== undefined ? t('timber.ui.design-group') : t('timber.ui.preferences')
    const initial = options.mode === 'group' ? groupValue : overrideValue
    let input
    if (def.kind === 'enum') {
      input = selectInput(initial ?? '', [
        { value: '', label: t('timber.ui.inherited-2') },
        ...def.options.map((value) => ({ value, label: value })),
      ], { width: 128 })
    } else if (def.kind === 'json') {
      // 覆盖值是 JSON 快照：给 260px 让常见矩形截面对象能一眼读完；更长的
      // 内容留在输入框内横向滚动，不撑破 8 列覆盖表。
      input = textInput(initial === undefined || initial === null ? '' : JSON.stringify(initial), {
        width: 240,
        placeholder: t('timber.ui.blank-to-inherit-json-shape-h-params'),
      })
    } else {
      input = numberInput(api, initial, {
        min: def.min,
        max: def.max,
        width: 72,
        // 覆盖表行高/列宽都很紧：不要步进按钮，输入框只留数字本身。
        stepper: false,
        ariaLabel: fieldDescription(def),
      })
    }
    const restore = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.restore') })
    restore.addEventListener('click', async () => {
      error.clear()
      try {
        if (options.mode === 'group') {
          const nextOverrides = { ...(group.overrides ?? {}) }
          const fields = { ...(nextOverrides[String(options.memberId)] ?? {}) }
          delete fields[def.key]
          if (Object.keys(fields).length === 0) delete nextOverrides[String(options.memberId)]
          else nextOverrides[String(options.memberId)] = fields
          await timberApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
        } else {
          await timberApi.clearMemberOverride(options.memberId, def.key)
        }
        api.notify?.(t('timber.ui.field-restored-to-inherited', { field: fieldDescription(def) }), 'info')
        window.dispatchEvent(new CustomEvent('bio:timber-changed'))
        dialog.close()
        await openMemberDesignDialog(api, options)
      } catch (failure) {
        error.show(failure instanceof Error ? failure.message : String(failure))
      }
    })
    rows.push({ def, input })
    body.append(
      el('tr', {}, [
        el('td', { text: def.label, title: def.description === undefined ? def.label : t('timber.ui.field-title', { label: def.label, description: def.description }) }),
        el('td', { text: displayValue(defaultValue) }),
        el('td', { text: displayValue(groupValue) }),
        el('td', { text: displayValue(overrideValue) }),
        el('td', { text: displayValue(effective) }),
        el('td', { text: source }),
        el('td', {}, [input]),
        el('td', {}, [restore]),
      ]),
    )
  }
  table.append(body)
  const content = el('div', {}, [
    el('p', {
      class: 'bio-timber-note',
      text:
        (options.mode === 'group'
          ? t('timber.ui.member-override-note-group', {
              memberId: options.memberId,
              name: memberSummary.name,
              section: memberSummary.sectionName ?? t('timber.ui.no-section'),
              group: group.name,
            })
          : t('timber.ui.member-override-note', {
              memberId: options.memberId,
              name: memberSummary.name,
              section: memberSummary.sectionName ?? t('timber.ui.no-section'),
            })) +
        t('timber.ui.blank-inherit-restore-clears-only-this-field-blank-l-geometric-length'),
    }),
    table,
    error.node,
  ])
  const dialog = openDialog(api, { id: dialogId, title: options.mode === 'group' ? t('timber.ui.design-group-overrides') : t('timber.ui.member-design-overrides'), content, wide: true })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('timber.ui.close'), () => dialog.close())
  // 页脚顺序（规范 §4.4）：取消/关闭在左，危险操作在主操作左侧，主操作在最右。
  addButton(
    api,
    dialog.footer,
    options.mode === 'group' ? t('timber.ui.clear-this-member-s-group-override') : t('timber.ui.clear-all-overrides'),
    async () => {
      error.clear()
      if (options.mode === 'group') {
        const nextOverrides = { ...(group.overrides ?? {}) }
        delete nextOverrides[String(options.memberId)]
        await timberApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
      } else {
        await timberApi.clearMemberOverride(options.memberId)
      }
      dialog.close()
      api.notify?.(t('timber.ui.overrides-cleared'), 'info')
      window.dispatchEvent(new CustomEvent('bio:timber-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    t('timber.ui.save'),
    async () => {
      error.clear()
      const parsed = {}
      const toClear = []
      for (const { def, input } of rows) {
        const result = parseInput(def, String(input.value ?? '').trim())
        if (result.present) parsed[def.key] = result.value
        else if (options.mode !== 'group' && Object.hasOwn(memberFields, def.key)) toClear.push(def.key)
      }
      if (options.mode === 'group') {
        const nextOverrides = { ...(group.overrides ?? {}) }
        const current = { ...(nextOverrides[String(options.memberId)] ?? {}) }
        for (const def of FIELD_DEFS) {
          if (!Object.hasOwn(parsed, def.key)) delete current[def.key]
        }
        Object.assign(current, parsed)
        if (Object.keys(current).length === 0) delete nextOverrides[String(options.memberId)]
        else nextOverrides[String(options.memberId)] = current
        await timberApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
      } else {
        if (Object.keys(parsed).length === 0 && toClear.length === 0) {
          throw new Error(t('timber.ui.no-overrides-to-save-blank-input-inherit'))
        }
        for (const key of toClear) await timberApi.clearMemberOverride(options.memberId, key)
        if (Object.keys(parsed).length > 0) await timberApi.setMemberOverride(options.memberId, parsed)
      }
      dialog.close()
      api.notify?.(t('timber.ui.design-overrides-saved'), 'info')
      window.dispatchEvent(new CustomEvent('bio:timber-changed'))
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/* ───────────────────────── 构件选择（覆盖项入口） ───────────────────────── */

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const existing = focusOpenDialog(MEMBER_PICKER_DIALOG_ID)
  if (existing !== undefined) return existing
  const state = await timberApi.state()
  // await 期间可能已有同 id 窗口打开：再预检一次，避免重复建控件与页脚。
  const stillOpen = focusOpenDialog(MEMBER_PICKER_DIALOG_ID)
  if (stillOpen !== undefined) return stillOpen
  const members = Array.isArray(state.members) ? state.members : []
  const error = errorBox()
  const searchInput = el('input', {
    class: 'bio-timber-input',
    type: 'search',
    placeholder: t('timber.ui.filter-by-member-id-name-section-design-group'),
    'aria-label': t('timber.ui.filter-members'),
  })
  const select = el('select', { class: 'bio-timber-select' })
  const matchNote = el('p', { class: 'bio-timber-note', text: '' })
  const labelWidth = suggestLabelWidth([t('timber.ui.filter'), t('timber.ui.member')])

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
          text: t('timber.ui.member-option', {
            id: member.id,
            name: member.name,
            section: member.sectionName ?? t('timber.ui.no-section'),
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
        ? t('timber.ui.the-current-document-has-no-frame-members-0-0')
        : filtered.length === 0
          ? t('timber.ui.no-matching-members-0-total-adjust-the-filters', { total: members.length })
          : t('timber.ui.matched-total-members-matched', { matched: filtered.length, total: members.length })
  }

  searchInput.addEventListener('input', syncFilteredMembers)
  syncFilteredMembers()

  const content = el('div', {}, [
    el('p', {
      class: 'bio-timber-note',
      text: t('timber.ui.member-overrides-take-precedence-over-design-groups-and-preferences'),
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, t('timber.ui.filter'), searchInput, { labelWidth, width: 420 }),
      formRow(api, t('timber.ui.member'), select, {
        labelWidth,
        width: 420,
        help: t('timber.ui.to-edit-design-group-overrides-open-group-overrides-from-the-design'),
      }),
    ]),
    matchNote,
    error.node,
  ])
  const dialog = openDialog(api, { id: MEMBER_PICKER_DIALOG_ID, title: t('timber.ui.member-design-overrides'), content })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, t('timber.ui.cancel'), () => dialog.close())
  addButton(
    api,
    dialog.footer,
    t('timber.ui.edit-override'),
    async () => {
      error.clear()
      if (members.length === 0) throw new Error(t('timber.ui.the-current-document-has-no-frame-members'))
      if (select.value === '') throw new Error(t('timber.ui.no-matching-members-adjust-the-filters'))
      const memberId = Number(select.value)
      dialog.close()
      await openMemberDesignDialog(api, { memberId, mode: 'member' })
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}
