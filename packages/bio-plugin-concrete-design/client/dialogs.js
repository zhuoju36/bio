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
} from './messages.js'
import { addButton, el, errorBox, field, numberInput, openDialog, selectInput } from './ui.js'

function boolField(api, label, checked) {
  const input = el('input', { type: 'checkbox', checked })
  return field(api, label, el('label', { class: 'bio-concrete-check' }, [input, el('span', { text: '打开' })]))
}

function readCheckbox(node) {
  return node.querySelector('input[type=checkbox]').checked === true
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
  const controls = {
    structuralSystem: selectInput(preferences.structuralSystem, STRUCTURAL_SYSTEMS.map((value) => ({ value, label: value }))),
    seismicCategory: selectInput(preferences.seismicCategory, SEISMIC_CATEGORIES.map((value) => ({ value, label: value }))),
    seismicGrade: selectInput(preferences.seismicGrade, SEISMIC_GRADES.map((value) => ({ value, label: value }))),
    concreteGrade: selectInput(preferences.concreteGrade, CONCRETE_GRADES.map((value) => ({ value, label: value }))),
    longitudinalGrade: selectInput(preferences.longitudinalGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    stirrupGrade: selectInput(preferences.stirrupGrade, REBAR_GRADES.map((value) => ({ value, label: value }))),
    coverMm: numberInput(api, preferences.coverMm, { min: 10, max: 100, step: 5, unit: 'mm', ariaLabel: '默认保护层' }),
    defaultAsMm: numberInput(api, preferences.defaultAsMm, { min: 10, max: 300, step: 5, unit: 'mm', ariaLabel: '默认 as' }),
    defaultLongitudinalRatio: numberInput(api, preferences.defaultLongitudinalRatio, {
      min: 0.2,
      max: 5,
      step: 0.05,
      precision: 2,
      unit: '%',
      ariaLabel: '默认纵筋配筋率',
    }),
    defaultStirrupRatio: numberInput(api, preferences.defaultStirrupRatio, {
      min: 0.02,
      max: 1.5,
      step: 0.01,
      precision: 2,
      unit: '%',
      ariaLabel: '默认箍筋配筋率',
    }),
    dcLimit: numberInput(api, preferences.dcLimit, { min: 0.5, max: 1, step: 0.01, precision: 2, ariaLabel: 'D/C 限值' }),
  }
  const considerSeismic = el('input', { type: 'checkbox', checked: preferences.considerSeismic })
  const highRise = el('input', { type: 'checkbox', checked: preferences.highRise })
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text:
        `规范固定 ${preferences.codeVersion}；另引用 GB 55008-2021、GB/T 50011-2010（2024年版）、JGJ 3-2010。` +
        '默认配筋率只作为 D/C 的假定实配，实际配筋以结果表所需 As/Asv-s 为准。',
    }),
    el('div', { class: 'bio-concrete-grid' }, [
      // P334：每个参数旁一个 `?`，hover / focus 显示来源条文、含义与对 D/C 的影响。
      field(api, '规范版本（固定）', el('span', { class: 'bio-concrete-note', text: preferences.codeVersion }), undefined, CONCRETE_HELP.codeVersion),
      field(api, '结构体系', controls.structuralSystem, undefined, CONCRETE_HELP.structuralSystem),
      field(api, '抗震设防类别', controls.seismicCategory, undefined, CONCRETE_HELP.seismicCategory),
      field(api, '抗震等级', controls.seismicGrade, undefined, CONCRETE_HELP.seismicGrade),
      field(api, '混凝土等级', controls.concreteGrade, undefined, CONCRETE_HELP.concreteGrade),
      field(api, '纵筋牌号', controls.longitudinalGrade, undefined, CONCRETE_HELP.longitudinalGrade),
      field(api, '箍筋牌号', controls.stirrupGrade, undefined, CONCRETE_HELP.stirrupGrade),
      field(api, '保护层', controls.coverMm, '默认 25mm；下限按一类环境梁柱 20mm 校核', CONCRETE_HELP.coverMm),
      field(api, '默认 as', controls.defaultAsMm, '受拉钢筋合力点至受拉边缘；默认 40mm', CONCRETE_HELP.defaultAsMm),
      field(api, '默认纵筋配筋率', controls.defaultLongitudinalRatio, '仅用于 D/C 的假定实配；受弯按 b·h0、受压按 b·h', CONCRETE_HELP.defaultLongitudinalRatio),
      field(api, '默认箍筋配筋率', controls.defaultStirrupRatio, 'ρsv=Asv/(b·s)，仅用于 D/C 的假定实配', CONCRETE_HELP.defaultStirrupRatio),
      field(api, 'D/C 限值', controls.dcLimit, '0.5–1.0；用户可比规范更严，不能更松', CONCRETE_HELP.dcLimit),
      field(api, '考虑抗震调整 γRE', el('label', { class: 'bio-concrete-check' }, [considerSeismic, el('span', { text: '地震组合乘 γRE（梁 0.75 / 柱 0.75–0.80 / 受剪 0.85）' })]), undefined, CONCRETE_HELP.considerSeismic),
      field(api, '高层（JGJ 3-2010）', el('label', { class: 'bio-concrete-check' }, [highRise, el('span', { text: '追加 JGJ 3 的柱构造限值，取两本规范较严者' })]), undefined, CONCRETE_HELP.highRise),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '混凝土设计首选项', content })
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
  const state = await concreteApi.state()
  const error = errorBox()
  const idInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: 'group-1' })
  const nameInput = el('input', { class: 'bio-concrete-input', type: 'text', placeholder: '例如：首层框架柱' })
  const selected = new Set()
  const memberList = el('div', { class: 'bio-concrete-section' })
  const groupList = el('div', { class: 'bio-concrete-section' })

  const renderMembers = () => {
    memberList.replaceChildren()
    memberList.append(el('h4', { text: '构件集合' }))
    if (state.members.length === 0) {
      memberList.append(el('div', { class: 'bio-concrete-note', text: '当前文档没有框架构件。' }))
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
    for (const member of state.members) {
      const checkbox = el('input', { type: 'checkbox', checked: selected.has(member.id) })
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(member.id)
        else selected.delete(member.id)
      })
      body.append(
        el('tr', {}, [
          el('td', {}, [checkbox]),
          el('td', { text: `${member.id} ${member.name}` }),
          el('td', { text: member.sectionName ?? '—' }),
          el('td', { text: member.materialName ?? '—' }),
          el('td', { class: 'num', text: member.length.toFixed(3) }),
          el('td', { text: member.groupName ?? '—' }),
        ]),
      )
    }
    table.append(body)
    memberList.append(table)
  }

  const renderGroups = () => {
    groupList.replaceChildren()
    groupList.append(el('h4', { text: '已有设计组' }))
    if (state.groups.length === 0) {
      groupList.append(el('div', { class: 'bio-concrete-note', text: '还没有设计组。一个构件只能属于一个组。' }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [el('th', { text: 'id' }), el('th', { text: '组名' }), el('th', { text: '构件' }), el('th', { text: '' })]),
      ]),
    ])
    const body = el('tbody', {})
    for (const group of state.groups) {
      const remove = el('button', { class: 'bio-concrete-btn danger', type: 'button', text: '删除' })
      remove.addEventListener('click', async () => {
        error.clear()
        try {
          await concreteApi.deleteGroup(group.id)
          groupList.replaceChildren()
          state.groups = state.groups.filter((candidate) => candidate.id !== group.id)
          renderGroups()
          window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
        } catch (failure) {
          error.show(failure instanceof Error ? failure.message : String(failure))
        }
      })
      body.append(
        el('tr', {}, [
          el('td', { text: group.id }),
          el('td', { text: group.name }),
          el('td', { text: group.memberIds.join('、') }),
          el('td', {}, [remove]),
        ]),
      )
    }
    table.append(body)
    groupList.append(table)
  }

  renderMembers()
  renderGroups()
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: '设计组 = 组名 + 构件集合。解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。',
    }),
    el('div', { class: 'bio-concrete-grid' }, [
      field(api, '设计组 id', idInput),
      field(api, '设计组名', nameInput),
    ]),
    memberList,
    groupList,
    error.node,
  ])
  const dialog = openDialog(api, { title: '混凝土设计组', content, wide: true })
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
      await concreteApi.saveGroup({ id, name, memberIds: [...selected], overrides: {} })
      api.notify?.(`设计组「${name}」已保存`, 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      dialog.close()
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/* ───────────────────────── 构件覆盖项 ───────────────────────── */

function formatValue(fieldName, value) {
  if (value === undefined) return '—'
  if (value === null) return '自动'
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3)
  return String(value)
}

function editorFor(api, fieldName, effective, onChange) {
  const enumValues =
    fieldName === 'concreteGrade'
      ? CONCRETE_GRADES
      : fieldName === 'longitudinalGrade' || fieldName === 'stirrupGrade'
        ? REBAR_GRADES
        : fieldName === 'seismicGrade'
          ? SEISMIC_GRADES
          : null
  if (enumValues !== null) {
    const select = selectInput('', [{ value: '', label: '继承' }, ...enumValues.map((value) => ({ value, label: value }))])
    select.addEventListener('change', () => onChange(select.value === '' ? undefined : select.value))
    return select
  }
  const input = el('input', {
    class: 'bio-concrete-input',
    type: 'number',
    step: fieldName === 'as' || fieldName === 'coverMm' ? '1' : '0.01',
    placeholder: formatValue(fieldName, effective),
  })
  input.addEventListener('input', () => {
    const text = input.value.trim()
    if (text === '') {
      onChange(undefined)
      return
    }
    const parsed = Number(text)
    onChange(Number.isFinite(parsed) ? parsed : undefined)
  })
  return input
}

/** 打开一个构件的覆盖项编辑对话框。 */
export async function openMemberDesignDialog(api, options) {
  const response = await concreteApi.member(options.memberId)
  const resolved = response.member
  const error = errorBox()
  const pending = new Map()
  const table = el('table', { class: 'bio-concrete-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: '字段' }),
        el('th', { text: '默认' }),
        el('th', { text: '设计组' }),
        el('th', { text: '构件覆盖' }),
        el('th', { text: '生效' }),
        el('th', { text: '来源' }),
        el('th', { text: '' }),
      ]),
    ]),
  ])
  const body = el('tbody')
  for (const fieldRow of resolved.fields) {
    const editor = editorFor(api, fieldRow.field, fieldRow.effectiveValue, (value) => {
      if (value === undefined) pending.delete(fieldRow.field)
      else pending.set(fieldRow.field, value)
    })
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: '恢复继承' })
    clear.addEventListener('click', async () => {
      error.clear()
      try {
        await concreteApi.clearMemberOverride(options.memberId, fieldRow.field)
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
        el('td', {}, [editor]),
        el('td', { text: formatValue(fieldRow.field, fieldRow.effectiveValue) }),
        el('td', {}, [el('span', { class: 'bio-concrete-chip', text: fieldRow.source })]),
        el('td', {}, [clear]),
      ]),
    )
  }
  table.append(body)
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text:
        `构件 #${options.memberId}：构件覆盖 > 设计组 > 首选项。表格里的输入留空 = 继承；` +
        '「恢复继承」只清当前字段。写盘会更新插件 sidecar，不改基础文档。',
    }),
    table,
    error.node,
  ])
  const dialog = openDialog(api, { title: `构件 #${options.memberId} 混凝土设计覆盖项`, content, wide: true })
  addButton(api, dialog.footer, '取消', () => dialog.close())
  addButton(
    api,
    dialog.footer,
    '保存',
    async () => {
      error.clear()
      if (pending.size === 0) throw new Error('没有要保存的覆盖项（输入留空 = 继承）')
      await concreteApi.setMemberOverride(options.memberId, Object.fromEntries(pending))
      api.notify?.(`构件 #${options.memberId} 覆盖项已保存`, 'info')
      window.dispatchEvent(new CustomEvent('bio:concrete-changed'))
      dialog.close()
    },
    { primary: true, onError: (message) => error.show(message) },
  )
  return dialog
}

/** 选一个构件，然后打开它的构件覆盖项对话框。 */
export async function openMemberPickerDialog(api) {
  const state = await concreteApi.state()
  const error = errorBox()
  const select = el(
    'select',
    { class: 'bio-concrete-select' },
    state.members.map((member) =>
      el('option', {
        value: String(member.id),
        text: `#${member.id} ${member.name}（${member.sectionName ?? '无截面'}${member.groupName === undefined ? '' : ` · ${member.groupName}`}）`,
      }),
    ),
  )
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text: '构件覆盖项优先于设计组与首选项。留空 = 继承；每行可单独恢复。',
    }),
    el('div', { class: 'bio-concrete-grid' }, [field(api, '构件', select)]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '构件设计覆盖项', content })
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
  const content = el('div', {}, [
    el('p', {
      class: 'bio-concrete-note',
      text:
        state.result === null
          ? '当前没有可用结果：请先点「运行验算」。报告含依据/限制/逐站表，可直接进计算书附录。'
          : '导出当前用户已运行的验算结果。CSV 给 Excel，Markdown 给文档，HTML 可直接打印。',
    }),
    error.node,
  ])
  const dialog = openDialog(api, { title: '导出混凝土设计报告', content })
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
          const report = await concreteApi.report(format)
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
