/**
 * 钢结构设计对话框：首选项 / 设计组 / 构件覆盖项 / 导出。
 *
 * 全部走 `steelApi`（`/api/steel/*`），不直接读文档或 Results——服务端是唯一
 * 真相（sidecar + 结果缓存）。覆盖项表格按「默认 / 设计组 / 构件覆盖 / 生效 /
 * 来源」五列展示，每行可单独「恢复继承」，满足 SAP2000 式的可解释参数。
 */

import { steelApi } from './api.js'
import { STEEL_HELP } from './help.js'
import {
  MEMBER_ROLES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  SECTION_CLASSES,
  STABILITY_CURVES,
  STRUCTURAL_SYSTEMS,
} from './messages.js'
import { formRow, numberInput, selectInput, suggestLabelWidth, textInput } from './form-kit.js'
import { addButton, el, errorBox, openDialog, useDialogError } from './ui.js'
import { forceUnit, formatNumber, lengthUnit } from '../bio-plugin-struct/units.js'
import { openCombinationPicker } from '../bio-plugin-struct/run-combinations-dialog.js'

/** 选择本次要验算的组合；确认返回组合名数组，取消返回 undefined。 */
export function openRunCombinationsDialog(api, options = {}) {
  return openCombinationPicker({
    api,
    combinations: options.combinations,
    prefix: 'bio-steel',
    id: 'bio-steel.run-combinations',
    title: '选择验算组合',
    el,
    openDialog,
    addButton,
    useDialogError,
    errorBox,
  })
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

export async function openPreferencesDialog(api) {
  const state = await steelApi.state()
  const preferences = state.preferences
  const error = errorBox()
  // 行内表单：标签列按最长标签取整（96–120px），控件列按内容给宽。
  // 数值 80px（5 位数字 + 步进按钮），下拉 220px；单位由 NumberInput 的
  // 后缀渲染在同一行，不再写进标签或另起一行。
  const SELECT_WIDTH = 220
  const NUMBER_WIDTH = 80
  const labelWidth = suggestLabelWidth([
    '规范版本',
    '结构体系',
    '抗震设防类别',
    '抗震等级',
    'Kx（强轴）',
    'Ky（弱轴）',
    'Kz（扭转）',
    'Lx',
    'Ly',
    'Lz',
    'Cb',
    'βmx',
    'βmy',
    'βt',
    '截面分类',
    '稳定曲线（强轴）',
    '稳定曲线（弱轴）',
    'D/C 限值',
    '抗震调整 γRE',
    '高层（JGJ 99）',
  ])
  const controls = {
    structuralSystem: selectInput(preferences.structuralSystem, STRUCTURAL_SYSTEMS.map((value) => ({ value, label: value }))),
    seismicCategory: selectInput(preferences.seismicCategory, SEISMIC_CATEGORIES.map((value) => ({ value, label: value }))),
    seismicGrade: selectInput(preferences.seismicGrade, SEISMIC_GRADES.map((value) => ({ value, label: value }))),
    defaultKx: numberInput(api, preferences.defaultKx, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Kx' }),
    defaultKy: numberInput(api, preferences.defaultKy, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Ky' }),
    defaultKz: numberInput(api, preferences.defaultKz, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Kz' }),
    defaultLx: numberInput(api, preferences.defaultLx, { min: 0, step: 0.1, unit: 'm', width: NUMBER_WIDTH, ariaLabel: 'Lx' }),
    defaultLy: numberInput(api, preferences.defaultLy, { min: 0, step: 0.1, unit: 'm', width: NUMBER_WIDTH, ariaLabel: 'Ly' }),
    defaultLz: numberInput(api, preferences.defaultLz, { min: 0, step: 0.1, unit: 'm', width: NUMBER_WIDTH, ariaLabel: 'Lz' }),
    defaultCb: numberInput(api, preferences.defaultCb, { min: 0.1, max: 10, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'Cb' }),
    defaultBetaMx: numberInput(api, preferences.defaultBetaMx, { min: 0.1, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'βmx' }),
    defaultBetaMy: numberInput(api, preferences.defaultBetaMy, { min: 0.1, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'βmy' }),
    defaultBetaT: numberInput(api, preferences.defaultBetaT, { min: 0.1, step: 0.05, width: NUMBER_WIDTH, ariaLabel: 'βt' }),
    sectionClass: selectInput(preferences.sectionClass, [
      { value: 'auto', label: 'auto（按表 3.5.1 自动判定）' },
      ...SECTION_CLASSES.map((value) => ({ value, label: value })),
    ]),
    stabilityCurveX: selectInput(preferences.stabilityCurveX, [
      { value: 'auto', label: 'auto（按截面形式给保守默认）' },
      ...STABILITY_CURVES.map((value) => ({ value, label: `${value} 类` })),
    ]),
    stabilityCurveY: selectInput(preferences.stabilityCurveY, [
      { value: 'auto', label: 'auto（按截面形式给保守默认）' },
      ...STABILITY_CURVES.map((value) => ({ value, label: `${value} 类` })),
    ]),
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, width: NUMBER_WIDTH, ariaLabel: 'D/C 限值' }),
  }
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const highRise = el('input', { type: 'checkbox', checked: preferences.highRise })
  // P334 的说明按字段挂到「?」：来源条文/含义/影响不再以常驻段落占掉首选项
  // 的大半屏；必须常显的只有 D/C 取值范围（hint）和校验错误（就地）。
  const row = (label, control, options = {}) => formRow(api, label, control, { labelWidth, ...options })
  const content = el('div', {}, [
    el('div', { class: 'bio-form-grid' }, [
      row('规范版本', el('span', { class: 'bio-form-static', text: 'GB 50017-2017' }), { help: STEEL_HELP.codeVersion }),
      row('结构体系', controls.structuralSystem, { width: SELECT_WIDTH, help: STEEL_HELP.structuralSystem }),
      row('抗震设防类别', controls.seismicCategory, { width: SELECT_WIDTH, help: STEEL_HELP.seismicCategory }),
      row('抗震等级', controls.seismicGrade, { width: SELECT_WIDTH, help: STEEL_HELP.seismicGrade }),
      row('Kx（强轴）', controls.defaultKx, { help: STEEL_HELP.Kx }),
      row('Ky（弱轴）', controls.defaultKy, { help: STEEL_HELP.Ky }),
      row('Kz（扭转）', controls.defaultKz, { help: STEEL_HELP.Kz }),
      row('Lx', controls.defaultLx, { help: STEEL_HELP.Lx }),
      row('Ly', controls.defaultLy, { help: STEEL_HELP.Ly }),
      row('Lz', controls.defaultLz, { help: STEEL_HELP.Lz }),
      row('Cb', controls.defaultCb, { help: STEEL_HELP.Cb }),
      row('βmx', controls.defaultBetaMx, { help: STEEL_HELP.betaMx }),
      row('βmy', controls.defaultBetaMy, { help: STEEL_HELP.betaMy }),
      row('βt', controls.defaultBetaT, { help: STEEL_HELP.betaT }),
      row('截面分类', controls.sectionClass, { width: SELECT_WIDTH, help: STEEL_HELP.sectionClass }),
      row('稳定曲线（强轴）', controls.stabilityCurveX, { width: SELECT_WIDTH, help: STEEL_HELP.stabilityCurveX }),
      row('稳定曲线（弱轴）', controls.stabilityCurveY, { width: SELECT_WIDTH, help: STEEL_HELP.stabilityCurveY }),
      row('D/C 限值', controls.dcLimit, {
        hint: '0.5–1.0；可比规范更严，不能更松',
        help: STEEL_HELP.dcLimit,
      }),
      row(
        '抗震调整 γRE',
        el('label', { class: 'bio-steel-check' }, [
          considerSeismic,
          el('span', { text: '地震组合乘 γRE（稳定 0.80 / 强度 0.75）' }),
        ]),
        { help: STEEL_HELP.considerSeismic },
      ),
      row(
        '高层（JGJ 99）',
        el('label', { class: 'bio-steel-check' }, [
          highRise,
          el('span', { text: '追加柱长细比 7.3.9 与层间位移提示' }),
        ]),
        { help: STEEL_HELP.highRise },
      ),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '钢结构设计首选项', content })
  useDialogError(dialog, error)
  // 数值控件两种形态：原语句柄（`value` 是 number|null）与旧宿主的原生
  // input（`value` 是字符串，空串表示未填）。统一成一个判空口径。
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
  const collect = () => {
    const patch = {
      structuralSystem: controls.structuralSystem.value,
      seismicCategory: controls.seismicCategory.value,
      seismicGrade: controls.seismicGrade.value,
      defaultKx: numberOf(controls.defaultKx),
      defaultKy: numberOf(controls.defaultKy),
      defaultKz: numberOf(controls.defaultKz),
      defaultLx: numberOrNull(controls.defaultLx),
      defaultLy: numberOrNull(controls.defaultLy),
      defaultLz: numberOrNull(controls.defaultLz),
      defaultCb: numberOf(controls.defaultCb),
      defaultBetaMx: numberOrNull(controls.defaultBetaMx),
      defaultBetaMy: numberOrNull(controls.defaultBetaMy),
      defaultBetaT: numberOrNull(controls.defaultBetaT),
      sectionClass: controls.sectionClass.value,
      stabilityCurveX: controls.stabilityCurveX.value,
      stabilityCurveY: controls.stabilityCurveY.value,
      dcLimit: numberOf(controls.dcLimit),
      considerSeismic: considerSeismic.checked,
      highRise: highRise.checked,
    }
    return patch
  }
  addButton(api, dialog.footer, '取消', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '恢复默认',
    async () => {
      error.clear()
      await steelApi.resetPreferences()
      dialog.close()
      api.notify?.('首选项已恢复默认', 'info')
      window.dispatchEvent(new CustomEvent('bio:steel-changed'))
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
        await steelApi.updatePreferences(collect())
        dialog.close()
        api.notify?.('钢结构设计首选项已保存', 'info')
        window.dispatchEvent(new CustomEvent('bio:steel-changed'))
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
  const nameInput = el('input', { class: 'bio-steel-input', type: 'text', placeholder: '例如：首层框架柱' })
  const idInput = el('input', { class: 'bio-steel-input', type: 'text', placeholder: 'group-1' })
  const groupTable = el('div', {})
  const memberList = el('div', { class: 'bio-steel-section' })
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
    const response = await steelApi.members({ view: 'filters' })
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
      const response = await steelApi.members({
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
      const response = await steelApi.members({ view: 'rows', ids: memberIds, limit: 500 })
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
    groupTable.append(el('h4', { text: '已有设计组' }))
    if (groups.length === 0) {
      groupTable.append(el('div', { class: 'bio-steel-note', text: '还没有设计组。一个构件只能属于一个组；组内可设组级覆盖项。' }))
      return
    }
    const table = el('table', { class: 'bio-steel-table' }, [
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
      const edit = el('button', { class: 'bio-steel-btn', type: 'button', text: '载入编辑' })
      edit.addEventListener('click', () => {
        idInput.value = group.id
        nameInput.value = group.name
        void loadSelected(group.memberIds)
      })
      const overridesButton = el('button', { class: 'bio-steel-btn', type: 'button', text: '组覆盖…' })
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
      const remove = el('button', { class: 'bio-steel-btn danger', type: 'button', text: '删除' })
      remove.addEventListener('click', async () => {
        error.clear()
        try {
          await steelApi.deleteGroup(group.id)
          groups = groups.filter((candidate) => candidate.id !== group.id)
          api.notify?.(`设计组「${group.name}」已删除`, 'info')
          window.dispatchEvent(new CustomEvent('bio:steel-changed'))
          await loadMeta()
        } catch (failure) {
          error.show(failure instanceof Error ? failure.message : String(failure))
        }
      })
      body.append(
        el('tr', {}, [
          el('td', { text: group.id }),
          el('td', { text: group.name }),
          el('td', { text: group.memberIds.map((id) => `#${id}`).join('、') || '—' }),
          el('td', { text: Object.keys(group.overrides).length === 0 ? '—' : `${Object.keys(group.overrides).length} 根构件` }),
          el('td', {}, [edit, overridesButton, remove]),
        ]),
      )
    }
    table.append(body)
    groupTable.append(table)
  }

  const renderSelected = () => {
    const panel = el('div', { class: 'bio-steel-selected' })
    panel.append(el('h4', { text: `已选构件（${selectionCount()} 根，不随筛选/分页隐藏）` }))
    if (selectionCount() === 0) {
      panel.append(el('div', { class: 'bio-steel-note', text: '还没有选择构件：在下方筛选并查询后勾选。' }))
      return panel
    }
    const current = new Set(rows.map((row) => row.id))
    const hidden = [...selected.entries()].filter(([memberId]) => !current.has(memberId))
    if (hidden.length === 0) {
      panel.append(el('div', { class: 'bio-steel-note', text: '当前页已包含全部已选构件。' }))
      return panel
    }
    const table = el('table', { class: 'bio-steel-table' }, [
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
      const remove = el('button', { class: 'bio-steel-btn danger', type: 'button', text: '移出' })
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
    select.className = 'bio-steel-select'
    select.setAttribute('aria-label', label)
    select.addEventListener('change', () => onChange(select.value))
    return select
  }
  const labeled = (label, control) =>
    el('label', { class: 'bio-steel-filter' }, [
      el('span', { class: 'bio-steel-filter-label', text: label }),
      control,
    ])

  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [] }
    const toolbar = el('div', { class: 'bio-steel-toolbar' })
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
      class: 'bio-steel-input',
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
    const run = el('button', { class: 'bio-steel-btn primary', type: 'button', text: loading ? '查询中…' : '查询' })
    if (loading) run.disabled = true
    run.addEventListener('click', () => {
      applied = { ...draft }
      void runQuery(0)
    })
    const clear = el('button', { class: 'bio-steel-btn', type: 'button', text: '清除筛选' })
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
      labeled('材料', material),
      labeled('截面', section),
      labeled('编组', group),
      labeled('搜索', query),
      run,
      clear,
    )
    return toolbar
  }

  const pager = () => {
    if (!queried) return null
    const shown = rows.length
    const node = el('div', { class: 'bio-steel-pager' }, [
      el('span', { text: `共 ${total} 根 · 当前 ${shown === 0 ? 0 : offset + 1}–${offset + shown}` }),
    ])
    const previous = el('button', { class: 'bio-steel-btn', type: 'button', text: '上一页' })
    previous.disabled = loading || offset <= 0
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - 200))
    })
    const next = el('button', { class: 'bio-steel-btn', type: 'button', text: '下一页' })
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
      memberList.append(el('div', { class: 'bio-steel-note', text: loading ? '读取构件候选值…' : '构件候选值不可用。' }))
      return
    }
    if (meta.memberCount === 0) {
      memberList.append(el('div', { class: 'bio-steel-note', text: '当前文档没有框架构件。' }))
      return
    }
    memberList.append(
      el('div', {
        class: 'bio-steel-note',
        text: `文档共 ${meta.memberCount} 根构件；打开对话框只取候选值，选择筛选后点「查询」才按每页 200 根取数。`,
      }),
      renderToolbar(),
      renderSelected(),
    )
    if (!queried) {
      memberList.append(el('div', { class: 'bio-steel-empty', text: '设置材料/截面/编组/搜索后点「查询」加载构件。' }))
      return
    }
    if (loading && rows.length === 0) {
      memberList.append(el('div', { class: 'bio-steel-empty', text: '查询中…' }))
      return
    }
    if (rows.length === 0) {
      memberList.append(el('div', { class: 'bio-steel-empty', text: '筛选条件下没有构件。放宽条件或清除筛选后重试。' }))
      return
    }
    const table = el('table', { class: 'bio-steel-table' }, [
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
      class: 'bio-steel-note',
      // 只保留一句影响用户操作的规则；参数级解释交给各字段的「?」。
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
    groupTable,
    memberList,
    error.node,
  ])
  const onSteelChanged = () => {
    void loadMeta()
  }
  window.addEventListener('bio:steel-changed', onSteelChanged)
  const dialog = openDialog(api, {
    title: '钢结构设计组',
    content,
    wide: true,
    onClose: () => window.removeEventListener('bio:steel-changed', onSteelChanged),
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
      if (id === '') throw new Error('设计组 id 不能为空')
      if (name === '') throw new Error('设计组名不能为空')
      if (selected.size === 0) throw new Error('至少选择一个构件')
      const existing = groups.find((group) => group.id === id)
      const overrides = { ...(existing?.overrides ?? {}) }
      // 被移出组的构件，其组覆盖项一并移除（避免看不见的悬空覆盖）。
      for (const key of Object.keys(overrides)) {
        if (!selected.has(Number(key))) delete overrides[key]
      }
      await steelApi.saveGroup({
        id,
        name,
        memberIds: [...selected.keys()].sort((a, b) => a - b),
        overrides,
      })
      api.notify?.(`设计组「${name}」已保存`, 'info')
      window.dispatchEvent(new CustomEvent('bio:steel-changed'))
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
// 挪到 title，标签只留 Kx/Lx/Cb，表格才不会为说明文字留出一大截横向滚动。
const FIELD_DEFS = [
  { key: 'Kx', label: 'Kx', description: '强轴计算长度系数', kind: 'number', min: 0.1, max: 10 },
  { key: 'Ky', label: 'Ky', description: '弱轴计算长度系数', kind: 'number', min: 0.1, max: 10 },
  { key: 'Kz', label: 'Kz', description: '扭转计算长度系数（首版仅记录）', kind: 'number', min: 0.1, max: 10 },
  { key: 'Lx', label: 'Lx (m)', description: '强轴计算长度（m）', kind: 'number', min: 0 },
  { key: 'Ly', label: 'Ly (m)', description: '弱轴计算长度（m）', kind: 'number', min: 0 },
  { key: 'Lz', label: 'Lz (m)', description: '扭转计算长度（m）', kind: 'number', min: 0 },
  { key: 'Cb', label: 'Cb', description: 'φb 等效弯矩系数', kind: 'number', min: 0.1, max: 10 },
  { key: 'Cm', label: 'Cm', description: 'βm 备用值', kind: 'number', min: 0.1, max: 10 },
  { key: 'betaMx', label: 'βmx', kind: 'number', min: 0.1 },
  { key: 'betaMy', label: 'βmy', kind: 'number', min: 0.1 },
  { key: 'betaT', label: 'βt', kind: 'number', min: 0.1 },
  { key: 'sectionClass', label: '截面分类', kind: 'enum', options: ['auto', ...SECTION_CLASSES] },
  { key: 'stabilityCurveX', label: '稳定曲线（强轴）', kind: 'enum', options: ['auto', ...STABILITY_CURVES] },
  { key: 'stabilityCurveY', label: '稳定曲线（弱轴）', kind: 'enum', options: ['auto', ...STABILITY_CURVES] },
  { key: 'seismicGrade', label: '抗震等级', kind: 'enum', options: [...SEISMIC_GRADES] },
  {
    key: 'memberRole',
    label: '受力角色',
    description: '梁/柱/弦杆/支撑（auto = 按几何与轴力弯矩占比自动判定）',
    kind: 'enum',
    options: ['auto', ...MEMBER_ROLES],
  },
  { key: 'dcLimit', label: 'D/C 限值', kind: 'number', min: 0.5, max: 1 },
  { key: 'designSection', label: '设计截面', kind: 'json' },
]

const fieldDescription = (def) => def.description ?? def.label

function preferenceValue(preferences, key) {
  if (key === 'Cm' || key === 'betaMx' || key === 'betaMy' || key === 'betaT') return preferences[`default${key[0].toUpperCase()}${key.slice(1)}`] ?? null
  if (key === 'sectionClass') return preferences.sectionClass
  if (key === 'stabilityCurveX') return preferences.stabilityCurveX
  if (key === 'stabilityCurveY') return preferences.stabilityCurveY
  if (key === 'seismicGrade') return preferences.seismicGrade
  if (key === 'memberRole') return 'auto'
  if (key === 'dcLimit') return preferences.dcLimit
  if (key === 'Kx') return preferences.defaultKx
  if (key === 'Ky') return preferences.defaultKy
  if (key === 'Kz') return preferences.defaultKz
  if (key === 'Lx') return preferences.defaultLx
  if (key === 'Ly') return preferences.defaultLy
  if (key === 'Lz') return preferences.defaultLz
  if (key === 'Cb') return preferences.defaultCb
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
    if (!Number.isFinite(value)) throw new Error(`${fieldDescription(def)} 不是数值：${raw}`)
    return { present: true, value }
  }
  if (def.kind === 'enum') return { present: true, value: raw }
  if (def.kind === 'json') {
    try {
      const value = JSON.parse(raw)
      return { present: true, value }
    } catch {
      throw new Error(`${fieldDescription(def)} 不是合法 JSON：${raw}（示例：{"shape":"h","params":{"h":0.4,"b":0.3,"tw":0.01,"tf":0.016}}）`)
    }
  }
  return { present: true, value: raw }
}

export async function openMemberDesignDialog(api, options) {
  const state = await steelApi.state()
  const memberSummary = state.members.find((member) => member.id === options.memberId)
  if (memberSummary === undefined) throw new Error(`构件 ${options.memberId} 不存在`)
  const group = options.mode === 'group'
    ? state.groups.find((candidate) => candidate.id === options.groupId)
    : state.groups.find((candidate) => candidate.memberIds.includes(options.memberId))
  if (options.mode === 'group' && group === undefined) throw new Error(`设计组 ${options.groupId} 不存在`)
  const groupFields = (options.mode === 'group' ? group.overrides : group?.overrides)?.[String(options.memberId)] ?? {}
  const memberFields = state.memberOverrides[String(options.memberId)] ?? {}
  const error = errorBox()
  const rows = []
  const table = el('table', { class: 'bio-steel-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: '字段' }),
        el('th', { text: '默认' }),
        el('th', { text: '设计组' }),
        el('th', { text: '构件覆盖' }),
        el('th', { text: '生效' }),
        el('th', { text: '来源' }),
        el('th', { text: options.mode === 'group' ? '组覆盖值' : '覆盖值' }),
        el('th', { text: '恢复继承' }),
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
    const source = overrideValue !== undefined ? '构件覆盖' : groupValue !== undefined ? '设计组' : '首选项'
    const initial = options.mode === 'group' ? groupValue : overrideValue
    let input
    if (def.kind === 'enum') {
      input = selectInput(initial ?? '', [
        { value: '', label: '（继承）' },
        ...def.options.map((value) => ({ value, label: value })),
      ], { width: 128 })
    } else if (def.kind === 'json') {
      // 覆盖值是 JSON 快照：给 260px 让常见 H 型钢对象能一眼读完；更长的
      // 内容留在输入框内横向滚动，不撑破 8 列覆盖表。
      input = textInput(initial === undefined || initial === null ? '' : JSON.stringify(initial), {
        width: 240,
        placeholder: '留空继承；JSON：{"shape":"h","params":{...}}',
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
    const restore = el('button', { class: 'bio-steel-btn', type: 'button', text: '恢复' })
    restore.addEventListener('click', async () => {
      error.clear()
      try {
        if (options.mode === 'group') {
          const nextOverrides = { ...(group.overrides ?? {}) }
          const fields = { ...(nextOverrides[String(options.memberId)] ?? {}) }
          delete fields[def.key]
          if (Object.keys(fields).length === 0) delete nextOverrides[String(options.memberId)]
          else nextOverrides[String(options.memberId)] = fields
          await steelApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
        } else {
          await steelApi.clearMemberOverride(options.memberId, def.key)
        }
        api.notify?.(`${fieldDescription(def)} 已恢复继承`, 'info')
        window.dispatchEvent(new CustomEvent('bio:steel-changed'))
        dialog.close()
        await openMemberDesignDialog(api, options)
      } catch (failure) {
        error.show(failure instanceof Error ? failure.message : String(failure))
      }
    })
    rows.push({ def, input })
    body.append(
      el('tr', {}, [
        el('td', { text: def.label, title: def.description === undefined ? def.label : `${def.label}：${def.description}` }),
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
      class: 'bio-steel-note',
      text:
        `构件 #${options.memberId} ${memberSummary.name} · ${memberSummary.sectionName ?? '无截面'} · ` +
        `${options.mode === 'group' ? `组「${group.name}」组级覆盖` : '构件覆盖'}。` +
        '留空 = 继承；「恢复」只清该字段。数值 L 留空 = 几何长度；β 留空 = 按端弯矩自动。',
    }),
    table,
    error.node,
  ])
  const dialog = openDialog(api, { title: options.mode === 'group' ? '设计组覆盖项' : '构件设计覆盖项', content, wide: true })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '关闭', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '保存',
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
        await steelApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
      } else {
        if (Object.keys(parsed).length === 0 && toClear.length === 0) {
          throw new Error('没有要保存的覆盖项（输入留空 = 继承）')
        }
        for (const key of toClear) await steelApi.clearMemberOverride(options.memberId, key)
        if (Object.keys(parsed).length > 0) await steelApi.setMemberOverride(options.memberId, parsed)
      }
      dialog.close()
      api.notify?.('设计覆盖项已保存', 'info')
      window.dispatchEvent(new CustomEvent('bio:steel-changed'))
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  addButton(
    api,
    dialog.footer,
    options.mode === 'group' ? '清除该构件组覆盖' : '清除全部覆盖',
    async () => {
      error.clear()
      if (options.mode === 'group') {
        const nextOverrides = { ...(group.overrides ?? {}) }
        delete nextOverrides[String(options.memberId)]
        await steelApi.saveGroup({ id: group.id, name: group.name, memberIds: group.memberIds, overrides: nextOverrides })
      } else {
        await steelApi.clearMemberOverride(options.memberId)
      }
      dialog.close()
      api.notify?.('覆盖项已清除', 'info')
      window.dispatchEvent(new CustomEvent('bio:steel-changed'))
    },
    { danger: true, onError: (message) => error.show(message) },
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
  const state = await steelApi.state()
  const error = errorBox()
  const exportDisabled = state.result === null
  const noteText =
    state.result === null
      ? state.resultStale === true
        ? '上一次验算结果已过期：请重新点「运行验算」后再导出最新报告。报告含依据/限制/逐站表。'
        : '当前没有可用结果：请先点「运行验算」。报告不是截图，含依据/限制/逐站表，可直接进计算书附录。'
      : '导出当前用户已运行的验算结果。CSV 给 Excel，Markdown 给文档，HTML 可直接打印。'
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text: noteText,
    }),
    error.node,
  ])
  const dialog = openDialog(api, { title: '导出钢结构设计报告', content })
  useDialogError(dialog, error)
  addButton(api, dialog.footer, '关闭', () => dialog.close())
  for (const [format, label] of [['markdown', 'Markdown'], ['csv', 'CSV'], ['html', 'HTML']]) {
    addButton(
      api,
      dialog.footer,
      `导出 ${label}`,
      async () => {
        error.clear()
        try {
          // 报告按当前显示单位系统导出（力 + 长度；应力/弯矩派生）。
          const report = await steelApi.report(format, {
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


/* ───────────────────────── 构件选择（覆盖项入口） ───────────────────────── */

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const state = await steelApi.state()
  const members = Array.isArray(state.members) ? state.members : []
  const error = errorBox()
  const searchInput = el('input', {
    class: 'bio-steel-input',
    type: 'search',
    placeholder: '输入构件号 / 名称 / 截面 / 设计组筛选…',
    'aria-label': '筛选构件',
  })
  const select = el('select', { class: 'bio-steel-select' })
  const matchNote = el('p', { class: 'bio-steel-note', text: '' })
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
      class: 'bio-steel-note',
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
