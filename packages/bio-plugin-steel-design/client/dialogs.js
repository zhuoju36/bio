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
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  SECTION_CLASSES,
  STABILITY_CURVES,
  STRUCTURAL_SYSTEMS,
} from './messages.js'
import {
  addButton,
  el,
  errorBox,
  field,
  numberInput,
  openDialog,
  useDialogError,
  selectInput,
} from './ui.js'
import { forceUnit, formatNumber, lengthUnit } from '../bio-plugin-struct/units.js'

const LENGTH_HINT = '留空 = 取构件几何长度；单位 m'

function boolField(api, label, checked) {
  const input = el('input', { type: 'checkbox', checked })
  return field(api, label, el('label', { class: 'bio-steel-check' }, [input, el('span', { text: '打开' })]))
}

function readCheckbox(node) {
  return node.querySelector('input[type=checkbox]').checked === true
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

export async function openPreferencesDialog(api) {
  const state = await steelApi.state()
  const preferences = state.preferences
  const error = errorBox()
  const controls = {
    structuralSystem: selectInput(preferences.structuralSystem, STRUCTURAL_SYSTEMS.map((value) => ({ value, label: value }))),
    seismicCategory: selectInput(preferences.seismicCategory, SEISMIC_CATEGORIES.map((value) => ({ value, label: value }))),
    seismicGrade: selectInput(preferences.seismicGrade, SEISMIC_GRADES.map((value) => ({ value, label: value }))),
    defaultKx: numberInput(api, preferences.defaultKx, { min: 0.1, max: 10, step: 0.05, ariaLabel: '默认 Kx' }),
    defaultKy: numberInput(api, preferences.defaultKy, { min: 0.1, max: 10, step: 0.05, ariaLabel: '默认 Ky' }),
    defaultKz: numberInput(api, preferences.defaultKz, { min: 0.1, max: 10, step: 0.05, ariaLabel: '默认 Kz' }),
    defaultLx: numberInput(api, preferences.defaultLx, { min: 0, step: 0.1, unit: 'm', ariaLabel: '默认 Lx' }),
    defaultLy: numberInput(api, preferences.defaultLy, { min: 0, step: 0.1, unit: 'm', ariaLabel: '默认 Ly' }),
    defaultLz: numberInput(api, preferences.defaultLz, { min: 0, step: 0.1, unit: 'm', ariaLabel: '默认 Lz' }),
    defaultCb: numberInput(api, preferences.defaultCb, { min: 0.1, max: 10, step: 0.05, ariaLabel: '默认 Cb' }),
    defaultBetaMx: numberInput(api, preferences.defaultBetaMx, { min: 0.1, step: 0.05, ariaLabel: '默认 βmx' }),
    defaultBetaMy: numberInput(api, preferences.defaultBetaMy, { min: 0.1, step: 0.05, ariaLabel: '默认 βmy' }),
    defaultBetaT: numberInput(api, preferences.defaultBetaT, { min: 0.1, step: 0.05, ariaLabel: '默认 βt' }),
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
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, ariaLabel: 'D/C 限值' }),
  }
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const highRise = el('input', { type: 'checkbox', checked: preferences.highRise })
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text:
        '规范固定 GB 50017-2017（含 2019-07 勘误）。K = 计算长度系数，L = 计算长度（留空取几何长度）；' +
        'β 留空 = 按端弯矩自动（8.2.1-5 / -12）；截面分类 auto = 按表 3.5.1；稳定曲线 auto = 按截面形式给保守默认。',
    }),
    el('div', { class: 'bio-steel-grid' }, [
      // P334：每个参数旁一个 `?`，hover / focus 显示来源条文、含义与对 D/C 的影响。
      field(api, '规范版本（固定）', el('span', { class: 'bio-steel-note', text: 'GB 50017-2017' }), undefined, STEEL_HELP.codeVersion),
      field(api, '结构体系', controls.structuralSystem, undefined, STEEL_HELP.structuralSystem),
      field(api, '抗震设防类别', controls.seismicCategory, undefined, STEEL_HELP.seismicCategory),
      field(api, '抗震等级', controls.seismicGrade, undefined, STEEL_HELP.seismicGrade),
      field(api, '默认 Kx（强轴）', controls.defaultKx, undefined, STEEL_HELP.Kx),
      field(api, '默认 Ky（弱轴）', controls.defaultKy, undefined, STEEL_HELP.Ky),
      field(api, '默认 Kz（扭转，首版仅记录）', controls.defaultKz, undefined, STEEL_HELP.Kz),
      field(api, '默认 Lx', controls.defaultLx, LENGTH_HINT, STEEL_HELP.Lx),
      field(api, '默认 Ly', controls.defaultLy, LENGTH_HINT, STEEL_HELP.Ly),
      field(api, '默认 Lz', controls.defaultLz, LENGTH_HINT, STEEL_HELP.Lz),
      field(api, '默认 Cb', controls.defaultCb, '乘在 φb 上；默认 1.0', STEEL_HELP.Cb),
      field(api, '默认 βmx', controls.defaultBetaMx, '留空 = 自动', STEEL_HELP.betaMx),
      field(api, '默认 βmy', controls.defaultBetaMy, '留空 = 自动', STEEL_HELP.betaMy),
      field(api, '默认 βt', controls.defaultBetaT, '留空 = 自动', STEEL_HELP.betaT),
      field(api, '默认截面分类', controls.sectionClass, undefined, STEEL_HELP.sectionClass),
      field(api, '默认稳定曲线（强轴）', controls.stabilityCurveX, undefined, STEEL_HELP.stabilityCurveX),
      field(api, '默认稳定曲线（弱轴）', controls.stabilityCurveY, undefined, STEEL_HELP.stabilityCurveY),
      field(api, 'D/C 限值', controls.dcLimit, '0.5–1.0；用户可比规范更严，不能更松', STEEL_HELP.dcLimit),
      field(api, '考虑抗震调整 γRE', el('label', { class: 'bio-steel-check' }, [considerSeismic, el('span', { text: '地震组合乘 γRE（稳定 0.80 / 强度 0.75）' })]), undefined, STEEL_HELP.considerSeismic),
      field(api, '高层（JGJ 99 限值）', el('label', { class: 'bio-steel-check' }, [highRise, el('span', { text: '追加柱长细比 7.3.9 与层间位移提示' })]), undefined, STEEL_HELP.highRise),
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
    el('label', { class: 'bio-steel-field', style: 'flex:0 0 auto' }, [
      el('span', { class: 'bio-steel-label', text: label }),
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
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text:
        '设计组 = 组名 + 构件集合 + 组级覆盖项。解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。' +
        '一个构件只允许属于一个设计组；保存时会从其它组移除重复构件。',
    }),
    el('div', { class: 'bio-steel-grid' }, [
      field(api, '设计组 id', idInput, '稳定标识；新建时自己起一个，例如 group-1'),
      field(api, '设计组名', nameInput),
    ]),
    groupTable,
    memberList,
    error.node,
  ])
  const dialog = openDialog(api, { title: '钢结构设计组', content, wide: true })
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

const FIELD_DEFS = [
  { key: 'Kx', label: 'Kx（强轴计算长度系数）', kind: 'number', min: 0.1, max: 10 },
  { key: 'Ky', label: 'Ky（弱轴计算长度系数）', kind: 'number', min: 0.1, max: 10 },
  { key: 'Kz', label: 'Kz（扭转，首版仅记录）', kind: 'number', min: 0.1, max: 10 },
  { key: 'Lx', label: 'Lx（强轴计算长度 m）', kind: 'number', min: 0 },
  { key: 'Ly', label: 'Ly（弱轴计算长度 m）', kind: 'number', min: 0 },
  { key: 'Lz', label: 'Lz（扭转计算长度 m）', kind: 'number', min: 0 },
  { key: 'Cb', label: 'Cb（φb 等效弯矩系数）', kind: 'number', min: 0.1, max: 10 },
  { key: 'Cm', label: 'Cm（βm 备用值）', kind: 'number', min: 0.1, max: 10 },
  { key: 'betaMx', label: 'βmx', kind: 'number', min: 0.1 },
  { key: 'betaMy', label: 'βmy', kind: 'number', min: 0.1 },
  { key: 'betaT', label: 'βt', kind: 'number', min: 0.1 },
  { key: 'sectionClass', label: '截面分类', kind: 'enum', options: ['auto', ...SECTION_CLASSES] },
  { key: 'stabilityCurveX', label: '稳定曲线（强轴）', kind: 'enum', options: ['auto', ...STABILITY_CURVES] },
  { key: 'stabilityCurveY', label: '稳定曲线（弱轴）', kind: 'enum', options: ['auto', ...STABILITY_CURVES] },
  { key: 'seismicGrade', label: '抗震等级', kind: 'enum', options: [...SEISMIC_GRADES] },
  { key: 'dcLimit', label: 'D/C 限值', kind: 'number', min: 0.5, max: 1 },
  { key: 'designSection', label: '设计截面', kind: 'json' },
]

function preferenceValue(preferences, key) {
  if (key === 'Cm' || key === 'betaMx' || key === 'betaMy' || key === 'betaT') return preferences[`default${key[0].toUpperCase()}${key.slice(1)}`] ?? null
  if (key === 'sectionClass') return preferences.sectionClass
  if (key === 'stabilityCurveX') return preferences.stabilityCurveX
  if (key === 'stabilityCurveY') return preferences.stabilityCurveY
  if (key === 'seismicGrade') return preferences.seismicGrade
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
    if (!Number.isFinite(value)) throw new Error(`${def.label} 不是数值：${raw}`)
    return { present: true, value }
  }
  if (def.kind === 'enum') return { present: true, value: raw }
  if (def.kind === 'json') {
    try {
      const value = JSON.parse(raw)
      return { present: true, value }
    } catch {
      throw new Error(`${def.label} 不是合法 JSON：${raw}（示例：{"shape":"h","params":{"h":0.4,"b":0.3,"tw":0.01,"tf":0.016}}）`)
    }
  }
  return { present: true, value: raw }
}

export async function openMemberDesignDialog(api, options) {
  const state = await steelApi.state()
  const memberSummary = state.members.find((member) => member.id === options.memberId)
  if (memberSummary === undefined) throw new Error(`构件 ${options.memberId} 不存在`)
  const member = await steelApi.member(options.memberId)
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
      ])
    } else if (def.kind === 'json') {
      input = el('input', {
        class: 'bio-steel-input',
        type: 'text',
        placeholder: '留空继承；JSON：{"shape":"h","params":{...}}',
        value: initial === undefined || initial === null ? '' : JSON.stringify(initial),
      })
      input.classList.add('bio-steel-input-wide')
    } else {
      input = numberInput(api, initial, { min: def.min, max: def.max, ariaLabel: def.label })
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
        dialog.close()
        api.notify?.(`${def.label} 已恢复继承`, 'info')
        window.dispatchEvent(new CustomEvent('bio:steel-changed'))
      } catch (failure) {
        error.show(failure instanceof Error ? failure.message : String(failure))
      }
    })
    rows.push({ def, input })
    body.append(
      el('tr', {}, [
        el('td', { text: def.label }),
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
      for (const { def, input } of rows) {
        const result = parseInput(def, String(input.value ?? '').trim())
        if (result.present) parsed[def.key] = result.value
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
        await steelApi.setMemberOverride(options.memberId, parsed)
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
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text:
        state.result === null
          ? '当前没有可用结果：请先点「运行验算」。报告不是截图，含依据/限制/逐站表，可直接进计算书附录。'
          : '导出当前用户已运行的验算结果。CSV 给 Excel，Markdown 给文档，HTML 可直接打印。',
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
      { primary: format === 'markdown', onError: (message) => error.show(message) },
    )
  }
  return dialog
}


/* ───────────────────────── 构件选择（覆盖项入口） ───────────────────────── */

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const state = await steelApi.state()
  const error = errorBox()
  const select = el(
    'select',
    { class: 'bio-steel-select' },
    state.members.map((member) =>
      el('option', {
        value: String(member.id),
        text: `#${member.id} ${member.name}（${member.sectionName ?? '无截面'}${member.groupName === undefined ? '' : ` · ${member.groupName}`}）`,
      }),
    ),
  )
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text:
        '构件覆盖项优先于设计组与首选项。留空 = 继承；每行可单独恢复。' +
        '需要编辑设计组覆盖项时，请先从「设计组」对话框进入组覆盖。',
    }),
    el('div', { class: 'bio-steel-grid' }, [field(api, '构件', select)]),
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
      if (state.members.length === 0) throw new Error('当前文档没有框架构件。')
      const memberId = Number(select.value)
      dialog.close()
      await openMemberDesignDialog(api, { memberId, mode: 'member' })
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}
