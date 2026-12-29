/**
 * 混凝土设计对话框：首选项 / 设计组 / 构件覆盖项 / 导出。
 *
 * 全部走 `concreteApi`（`/api/concrete/*`），不直接读文档或 Results——服务端是
 * 唯一真相（sidecar + 结果缓存）。覆盖项表格按「默认 / 设计组 / 构件覆盖 /
 * 生效 / 来源」五列展示，每行可单独「恢复继承」，满足 SAP2000 式的可解释参数。
 */

import { concreteApi } from './api.js'
import { CONCRETE_HELP } from './help.js'
import {
  CONCRETE_GRADES,
  REBAR_GRADES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  STRUCTURAL_SYSTEMS,
  designSourceLabel,
} from './messages.js'
import { formRow, numberInput, selectInput, suggestLabelWidth } from './form-kit.js'
import { addButton, el, errorBox, openDialog, useDialogError } from './ui.js'
import { forceUnit, formatNumber, lengthUnit } from '../bio-plugin-struct/units.js'
import { openCombinationPicker } from '../bio-plugin-struct/run-combinations-dialog.js'

/** 选择本次要验算的组合；确认返回组合名数组，取消返回 undefined。 */
export function openRunCombinationsDialog(api, options = {}) {
  return openCombinationPicker({
    api,
    combinations: options.combinations,
    prefix: 'bio-concrete',
    id: 'bio-concrete.run-combinations',
    title: '选择验算组合',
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
  const state = await concreteApi.state()
  const preferences = state.preferences
  const error = errorBox()
  // 行内表单：标签列按最长标签取整（96–120px），控件列按内容给宽。
  // 数值 88px（保护层/as 这类 3 位数字 + 单位），下拉 200px；单位由
  // NumberInput 后缀渲染在同一行，不写进标签也不换行。
  const SELECT_WIDTH = 200
  const NUMBER_WIDTH = 88
  const labelWidth = suggestLabelWidth([
    '规范版本',
    '结构体系',
    '抗震设防类别',
    '抗震等级',
    '混凝土等级',
    '纵筋牌号',
    '箍筋牌号',
    '保护层',
    'as',
    '纵筋配筋率',
    '箍筋配筋率',
    'D/C 限值',
    '抗震调整 γRE',
    '高层（JGJ 3）',
  ])
  const controls = {
    structuralSystem: selectInput(preferences.structuralSystem, STRUCTURAL_SYSTEMS.map((value) => ({ value, label: value }))),
    seismicCategory: selectInput(preferences.seismicCategory, SEISMIC_CATEGORIES.map((value) => ({ value, label: value }))),
    seismicGrade: selectInput(preferences.seismicGrade, SEISMIC_GRADES.map((value) => ({ value, label: value }))),
    concreteGrade: selectInput(preferences.concreteGrade, CONCRETE_GRADES.map((value) => ({ value, label: value }))),
    longitudinalGrade: selectInput(preferences.longitudinalGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    stirrupGrade: selectInput(preferences.stirrupGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    coverMm: numberInput(api, preferences.coverMm, { min: 10, max: 100, step: 5, unit: 'mm', width: NUMBER_WIDTH, ariaLabel: '保护层' }),
    defaultAsMm: numberInput(api, preferences.defaultAsMm, { min: 10, max: 300, step: 5, unit: 'mm', width: NUMBER_WIDTH, ariaLabel: 'as' }),
    defaultLongitudinalRatio: numberInput(api, preferences.defaultLongitudinalRatio, {
      min: 0.2,
      max: 5,
      step: 0.05,
      precision: 2,
      unit: '%',
      width: NUMBER_WIDTH,
      ariaLabel: '纵筋配筋率',
    }),
    defaultStirrupRatio: numberInput(api, preferences.defaultStirrupRatio, {
      min: 0.02,
      max: 1.5,
      step: 0.01,
      precision: 2,
      unit: '%',
      width: NUMBER_WIDTH,
      ariaLabel: '箍筋配筋率',
    }),
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, width: 80, ariaLabel: 'D/C 限值' }),
  }
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const highRise = el('input', { type: 'checkbox', checked: preferences.highRise })
  // 常驻说明只保留"必须一直看得见"的约束（取值范围/默认值含义），其余
  // 来源条文与影响挂到「?」，避免首选项一打开就是半屏说明文字。
  const row = (label, control, options = {}) => formRow(api, label, control, { labelWidth, ...options })
  const content = el('div', {}, [
    el('div', { class: 'bio-form-grid' }, [
      row('规范版本', el('span', { class: 'bio-form-static', text: preferences.codeVersion }), { help: CONCRETE_HELP.codeVersion }),
      row('结构体系', controls.structuralSystem, { width: SELECT_WIDTH, help: CONCRETE_HELP.structuralSystem }),
      row('抗震设防类别', controls.seismicCategory, { width: SELECT_WIDTH, help: CONCRETE_HELP.seismicCategory }),
      row('抗震等级', controls.seismicGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.seismicGrade }),
      row('混凝土等级', controls.concreteGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.concreteGrade }),
      row('纵筋牌号', controls.longitudinalGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.longitudinalGrade }),
      row('箍筋牌号', controls.stirrupGrade, { width: SELECT_WIDTH, help: CONCRETE_HELP.stirrupGrade }),
      row('保护层', controls.coverMm, {
        hint: '默认 25 mm；下限按一类环境 20 mm',
        help: CONCRETE_HELP.coverMm,
      }),
      row('as', controls.defaultAsMm, { help: CONCRETE_HELP.defaultAsMm }),
      row('纵筋配筋率', controls.defaultLongitudinalRatio, { help: CONCRETE_HELP.defaultLongitudinalRatio }),
      row('箍筋配筋率', controls.defaultStirrupRatio, { help: CONCRETE_HELP.defaultStirrupRatio }),
      row('D/C 限值', controls.dcLimit, {
        hint: '0.5–1.0；可比规范更严，不能更松',
        help: CONCRETE_HELP.dcLimit,
      }),
      row(
        '抗震调整 γRE',
        el('label', { class: 'bio-concrete-check' }, [
          considerSeismic,
          el('span', { text: '地震组合乘 γRE（梁 0.75 / 柱 0.75–0.80 / 受剪 0.85）' }),
        ]),
        { help: CONCRETE_HELP.considerSeismic },
      ),
      row(
        '高层（JGJ 3）',
        el('label', { class: 'bio-concrete-check' }, [
          highRise,
          el('span', { text: '追加 JGJ 3 的柱构造限值，取两本规范较严者' }),
        ]),
        { help: CONCRETE_HELP.highRise },
      ),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '混凝土设计首选项', content })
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
  addButton(api, dialog.footer, '取消', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '恢复默认',
    async () => {
      error.clear()
      await concreteApi.resetPreferences()
      dialog.close()
      api.notify?.('首选项已恢复默认', 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    '保存',
    async () => {
      error.clear()
      try {
        await concreteApi.updatePreferences(collect())
        dialog.close()
        api.notify?.('混凝土设计首选项已保存', 'info')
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
  const error = errorBox()
  const idInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: 'group-1' })
  const nameInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: '例如：首层框架柱' })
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
    groupList.append(el('h4', { text: '已有设计组' }))
    if (groups.length === 0) {
      groupList.append(el('div', { class: 'bio-concrete-note', text: '还没有设计组。一个构件只能属于一个组。' }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'id' }),
          el('th', { text: '组名' }),
          el('th', { text: '构件' }),
          el('th', { text: '组覆盖项' }),
          el('th', { text: '操作' }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const group of groups) {
      const edit = el('button', { class: 'bio-concrete-btn', type: 'button', text: '载入编辑' })
      edit.addEventListener('click', () => {
        idInput.value = group.id
        nameInput.value = group.name
        void loadSelected(group.memberIds)
      })
      const overridesButton = el('button', { class: 'bio-concrete-btn', type: 'button', text: '组覆盖…' })
      overridesButton.addEventListener('click', () => {
        const memberId = group.memberIds[0]
        if (memberId === undefined) {
          error.show('该组没有构件，无法设置组覆盖项。')
          return
        }
        openMemberDesignDialog(api, { memberId, mode: 'group', groupId: group.id }).catch((failure) => {
          error.show(failure instanceof Error ? failure.message : String(failure))
        })
      })
      const remove = el('button', { class: 'bio-concrete-btn danger', type: 'button', text: '删除' })
      remove.addEventListener('click', async () => {
        error.clear()
        try {
          await concreteApi.deleteGroup(group.id)
          groups = groups.filter((candidate) => candidate.id !== group.id)
          api.notify?.(`设计组「${group.name}」已删除`, 'info')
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
          el('td', { text: group.memberIds.join('、') || '—' }),
          el('td', { text: overrideCount === 0 ? '—' : `${overrideCount} 根构件` }),
          el('td', {}, [edit, overridesButton, remove]),
        ]),
      )
    }
    table.append(body)
    groupList.append(table)
  }

  const renderSelected = () => {
    const panel = el('div', { class: 'bio-concrete-selected' })
    panel.append(el('h4', { text: `已选构件（${selected.size} 根，不随筛选/分页隐藏）` }))
    if (selected.size === 0) {
      panel.append(el('div', { class: 'bio-concrete-note', text: '还没有选择构件：在下方筛选并查询后勾选。' }))
      return panel
    }
    const current = new Set(rows.map((row) => row.id))
    const hidden = [...selected.entries()].filter(([memberId]) => !current.has(memberId))
    if (hidden.length === 0) {
      panel.append(el('div', { class: 'bio-concrete-note', text: '当前页已包含全部已选构件。' }))
      return panel
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '构件' }),
          el('th', { text: '截面' }),
          el('th', { text: '材料' }),
          el('th', { text: '当前设计组' }),
          el('th', { text: '' }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const [memberId, info] of hidden) {
      const remove = el('button', { class: 'bio-concrete-btn danger', type: 'button', text: '移出' })
      remove.addEventListener('click', () => {
        selected.delete(memberId)
        render()
      })
      body.append(
        el('tr', {}, [
          el('td', { text: info === null ? `#${memberId}（摘要未载入）` : `#${info.id} ${info.name}` }),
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
    const material = selectField('材料', optionsOf(facets.materials, '全部材料'), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField('截面', optionsOf(facets.sections, '全部截面'), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField('编组', optionsOf(facets.groups, '全部编组'), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    const query = el('input', {
      class: 'bio-concrete-input',
      type: 'search',
      placeholder: '搜构件号/名称/截面/材料',
      value: draft.query,
      'aria-label': '搜索构件号、名称、截面或材料',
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
    const run = el('button', { class: 'bio-concrete-btn primary', type: 'button', text: loading ? '查询中…' : '查询' })
    if (loading) run.disabled = true
    run.addEventListener('click', () => {
      applied = { ...draft }
      void runQuery(0)
    })
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: '清除筛选' })
    clear.addEventListener('click', () => {
      draft = { material: '', section: '', group: '', query: '' }
      applied = { ...draft }
      queried = false
      rows = []
      total = 0
      offset = 0
      render()
    })
    toolbar.append(labeled('材料', material), labeled('截面', section), labeled('编组', group), labeled('搜索', query), run, clear)
    return toolbar
  }

  const pager = () => {
    if (!queried) return null
    const shown = rows.length
    const node = el('div', { class: 'bio-concrete-pager' }, [
      el('span', { text: `共 ${total} 根 · 当前 ${shown === 0 ? 0 : offset + 1}–${offset + shown}` }),
    ])
    const previous = el('button', { class: 'bio-concrete-btn', type: 'button', text: '上一页' })
    previous.disabled = loading || offset <= 0
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - 200))
    })
    const next = el('button', { class: 'bio-concrete-btn', type: 'button', text: '下一页' })
    next.disabled = loading || offset + shown >= total
    next.addEventListener('click', () => {
      if (offset + shown >= total || loading) return
      void runQuery(offset + 200)
    })
    node.append(previous, next)
    return node
  }

  const renderMembers = () => {
    memberList.replaceChildren()
    memberList.append(el('h4', { text: '构件集合（按需查询，不加载全量）' }))
    if (meta === null) {
      memberList.append(el('div', { class: 'bio-concrete-note', text: loading ? '读取构件候选值…' : '构件候选值不可用。' }))
      return
    }
    if (meta.memberCount === 0) {
      memberList.append(el('div', { class: 'bio-concrete-note', text: '当前文档没有框架构件。' }))
      return
    }
    memberList.append(
      el('div', {
        class: 'bio-concrete-note',
        text: `文档共 ${meta.memberCount} 根构件；打开对话框只取候选值，选择筛选后点「查询」才按每页 200 根取数。`,
      }),
      renderToolbar(),
      renderSelected(),
    )
    if (!queried) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: '设置材料/截面/编组/搜索后点「查询」加载构件。' }))
      return
    }
    if (loading && rows.length === 0) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: '查询中…' }))
      return
    }
    if (rows.length === 0) {
      memberList.append(el('div', { class: 'bio-concrete-empty', text: '筛选条件下没有构件。放宽条件或清除筛选后重试。' }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '选' }),
          el('th', { text: '构件' }),
          el('th', { text: '截面' }),
          el('th', { text: '材料' }),
          el('th', { text: '长度(m)' }),
          el('th', { text: '当前设计组' }),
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

  const groupLabelWidth = suggestLabelWidth(['设计组 id', '设计组名'])
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: '一个构件只允许属于一个设计组；保存时会从其它组移除重复构件。',
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, '设计组 id', idInput, {
        labelWidth: groupLabelWidth,
        width: 240,
        help: '稳定标识；新建时自己起一个，例如 group-1。',
      }),
      formRow(api, '设计组名', nameInput, { labelWidth: groupLabelWidth, width: 240 }),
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
    title: '混凝土设计组',
    content,
    wide: true,
    onClose: () => window.removeEventListener('bio:concrete-changed', onConcreteChanged),
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '关闭', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '保存设计组',
    async () => {
      error.clear()
      const id = idInput.value.trim()
      const name = nameInput.value.trim()
      if (id === '' || name === '') throw new Error('设计组 id 与组名都不能为空')
      if (selected.size === 0) throw new Error('请至少勾选一个构件')
      const existing = groups.find((candidate) => candidate.id === id)
      const overrides = { ...(existing?.overrides ?? {}) }
      for (const key of Object.keys(overrides)) {
        if (!selected.has(Number(key))) delete overrides[key]
      }
      await concreteApi.saveGroup({ id, name, memberIds: [...selected.keys()], overrides })
      api.notify?.(`设计组「${name}」已保存`, 'info')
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
  if (value === null) return '自动'
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3)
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
      [{ value: '', label: '继承' }, ...enumValues.map((value) => ({ value, label: value }))],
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
      if (!Number.isFinite(parsed)) throw new Error(`${fieldRow.label} 不是有效数值：${text}`)
      return parsed
    },
  }
}

/** 打开一个构件的覆盖项编辑对话框（支持 member 与 group 两种模式）。 */
export async function openMemberDesignDialog(api, options) {
  const isGroupMode = options.mode === 'group'
  const [response, state] = await Promise.all([
    concreteApi.member(options.memberId),
    isGroupMode ? concreteApi.state() : Promise.resolve(null),
  ])
  const resolved = response.member
  const group = isGroupMode
    ? state.groups.find((candidate) => candidate.id === options.groupId)
    : undefined
  if (isGroupMode && group === undefined) throw new Error(`设计组 ${options.groupId} 不存在`)
  const error = errorBox()
  const rows = []
  const table = el('table', { class: 'bio-concrete-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: '字段' }),
        el('th', { text: '默认' }),
        el('th', { text: '设计组' }),
        el('th', { text: '构件覆盖' }),
        ...(isGroupMode ? [el('th', { text: '组覆盖值' })] : []),
        el('th', { text: '生效' }),
        el('th', { text: '来源' }),
        el('th', { text: '' }),
      ]),
    ]),
  ])
  const body = el('tbody')
  for (const fieldRow of resolved.fields) {
    const initial = isGroupMode ? fieldRow.groupValue : fieldRow.overrideValue
    const editor = editorFor(fieldRow, initial)
    rows.push({ fieldRow, initial, readValue: editor.readValue })
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: '恢复继承' })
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
        el('td', { text: fieldRow.label }),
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
        ? `设计组「${group.name}」构件 #${options.memberId} 组级覆盖：构件覆盖 > 设计组 > 首选项。` +
          '表格里的输入留空 = 继承；「恢复继承」只清当前字段。写盘会更新插件 sidecar，不改基础文档。'
        : `构件 #${options.memberId}：构件覆盖 > 设计组 > 首选项。表格里的输入留空 = 继承；` +
          '「恢复继承」只清当前字段。写盘会更新插件 sidecar，不改基础文档。',
    }),
    table,
    error.node,
  ])
  const dialog = openDialog(api, {
    title: isGroupMode
      ? `设计组「${group.name}」覆盖项（构件 #${options.memberId}）`
      : `构件 #${options.memberId} 混凝土设计覆盖项`,
    content,
    wide: true,
  })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '取消', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '保存',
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
        api.notify?.(`设计组「${group.name}」构件 #${options.memberId} 覆盖项已保存`, 'info')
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
        throw new Error('没有要保存的覆盖项（输入留空 = 继承）')
      }
      for (const field of toClear) {
        await concreteApi.clearMemberOverride(options.memberId, field)
      }
      if (Object.keys(toSet).length > 0) {
        await concreteApi.setMemberOverride(options.memberId, toSet)
      }
      api.notify?.(`构件 #${options.memberId} 覆盖项已保存`, 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      dialog.close()
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    isGroupMode ? '清除该构件组覆盖' : '清除全部覆盖',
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
      api.notify?.('覆盖项已清除', 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const state = await concreteApi.state()
  const members = Array.isArray(state.members) ? state.members : []
  const error = errorBox()
  const searchInput = el('input', {
    class: 'bio-concrete-input',
    type: 'search',
    placeholder: '输入构件号 / 名称 / 截面 / 设计组筛选…',
    'aria-label': '筛选构件',
  })
  const select = el('select', { class: 'bio-concrete-select' })
  const matchNote = el('p', { class: 'bio-concrete-note', text: '' })
  const labelWidth = suggestLabelWidth(['筛选', '构件'])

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
          text: `#${member.id} ${member.name}（${member.sectionName ?? '无截面'}${member.groupName === undefined ? '' : ` · ${member.groupName}`}）`,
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
        ? '当前文档没有框架构件（0 / 0）。'
        : filtered.length === 0
          ? `没有匹配的构件（0 / ${members.length}），请调整筛选条件。`
          : `已匹配 ${filtered.length} / ${members.length} 个构件`
  }

  searchInput.addEventListener('input', syncFilteredMembers)
  syncFilteredMembers()

  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: '构件覆盖项优先于设计组与首选项；留空 = 继承，每行可单独恢复。',
    }),
    el('div', { class: 'bio-form-grid' }, [
      formRow(api, '筛选', searchInput, { labelWidth, width: 420 }),
      formRow(api, '构件', select, {
        labelWidth,
        width: 420,
        help: '需要编辑设计组覆盖项时，请先从「设计组」对话框进入组覆盖。',
      }),
    ]),
    matchNote,
    error.node,
  ])
  const dialog = openDialog(api, { title: '构件设计覆盖项', content })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '取消', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '编辑覆盖…',
    async () => {
      error.clear()
      if (members.length === 0) throw new Error('当前文档没有框架构件。')
      if (select.value === '') throw new Error('没有匹配的构件，请调整筛选条件。')
      const memberId = Number(select.value)
      dialog.close()
      await openMemberDesignDialog(api, { memberId, mode: 'member' })
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/* ───────────────────────────── 导出 ───────────────────────────── */

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function openExportDialog(api) {
  const state = await concreteApi.state()
  const error = errorBox()
  const exportDisabled = state.result === null
  const noteText =
    state.result === null
      ? state.resultStale === true
        ? '上一次验算结果已过期：请重新点「运行验算」后再导出最新报告。报告含依据/限制/逐站表。'
        : '当前没有可用结果：请先点「运行验算」。报告含依据/限制/逐站表，可直接进计算书附录。'
      : '导出当前用户已运行的验算结果。CSV 给 Excel，Markdown 给文档，HTML 可直接打印。'
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: noteText,
    }),
    error.node,
  ])
  const dialog = openDialog(api, { title: '导出混凝土设计报告', content })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '关闭', () => dialog.close())
  for (const [format, label] of [
    ['markdown', 'Markdown'],
    ['csv', 'CSV'],
    ['html', 'HTML'],
  ]) {
    addButton(
      api,
      dialog.footer,
      `导出 ${label}`,
      async () => {
        error.clear()
        try {
          // 报告按当前显示单位系统导出（力 + 长度；弯矩派生）。
          const report = await concreteApi.report(format, {
            force: forceUnit(),
            length: lengthUnit(),
          })
          download(report.filename, report.content, report.mime)
          api.notify?.(`已导出 ${report.filename}`, 'info')
        } catch (failure) {
          error.show(failure instanceof Error ? failure.message : String(failure))
        }
      },
      { primary: format === 'markdown', disabled: exportDisabled, onError: (message) => error.show(message) },
    )
  }
  return dialog
}
