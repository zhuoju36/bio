/**
 * 钢结构设计对话框：首选项 / 设计组 / 构件覆盖项 / 导出。
 *
 * 全部走 `steelApi`（`/api/steel/*`），不直接读文档或 Results——服务端是唯一
 * 真相（sidecar + 结果缓存）。覆盖项表格按「默认 / 设计组 / 构件覆盖 / 生效 /
 * 来源」五列展示，每行可单独「恢复继承」，满足 SAP2000 式的可解释参数。
 */

import { steelApi } from './api.js'
import { dcColor, formatDc, pathOf, projectCloud } from './logic.js'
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
  selectInput,
} from './ui.js'

const LENGTH_HINT = '留空 = 取构件几何长度；单位 m'

function boolField(label, checked) {
  const input = el('input', { type: 'checkbox', checked })
  return field(label, el('label', { class: 'bio-steel-check' }, [input, el('span', { text: '打开' })]))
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
    defaultKx: numberInput(preferences.defaultKx, { min: 0.1, max: 10, step: 0.05 }),
    defaultKy: numberInput(preferences.defaultKy, { min: 0.1, max: 10, step: 0.05 }),
    defaultKz: numberInput(preferences.defaultKz, { min: 0.1, max: 10, step: 0.05 }),
    defaultLx: numberInput(preferences.defaultLx, { min: 0, step: 0.1 }),
    defaultLy: numberInput(preferences.defaultLy, { min: 0, step: 0.1 }),
    defaultLz: numberInput(preferences.defaultLz, { min: 0, step: 0.1 }),
    defaultCb: numberInput(preferences.defaultCb, { min: 0.1, max: 10, step: 0.05 }),
    defaultBetaMx: numberInput(preferences.defaultBetaMx, { min: 0.1, step: 0.05 }),
    defaultBetaMy: numberInput(preferences.defaultBetaMy, { min: 0.1, step: 0.05 }),
    defaultBetaT: numberInput(preferences.defaultBetaT, { min: 0.1, step: 0.05 }),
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
    dcLimit: numberInput(preferences.dcLimit, { min: 0.5, max: 1, step: 0.01 }),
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
      field('结构体系', controls.structuralSystem),
      field('抗震设防类别', controls.seismicCategory),
      field('抗震等级', controls.seismicGrade),
      field('默认 Kx（强轴）', controls.defaultKx),
      field('默认 Ky（弱轴）', controls.defaultKy),
      field('默认 Kz（扭转，首版仅记录）', controls.defaultKz),
      field('默认 Lx（m）', controls.defaultLx, LENGTH_HINT),
      field('默认 Ly（m）', controls.defaultLy, LENGTH_HINT),
      field('默认 Lz（m）', controls.defaultLz, LENGTH_HINT),
      field('默认 Cb', controls.defaultCb, '乘在 φb 上；默认 1.0'),
      field('默认 βmx', controls.defaultBetaMx, '留空 = 自动'),
      field('默认 βmy', controls.defaultBetaMy, '留空 = 自动'),
      field('默认 βt', controls.defaultBetaT, '留空 = 自动'),
      field('默认截面分类', controls.sectionClass),
      field('默认稳定曲线（强轴）', controls.stabilityCurveX),
      field('默认稳定曲线（弱轴）', controls.stabilityCurveY),
      field('D/C 限值', controls.dcLimit, '0.5–1.0；用户可比规范更严，不能更松'),
      field('考虑抗震调整 γRE', el('label', { class: 'bio-steel-check' }, [considerSeismic, el('span', { text: '地震组合乘 γRE（稳定 0.80 / 强度 0.75）' })])),
      field('高层（JGJ 99 限值）', el('label', { class: 'bio-steel-check' }, [highRise, el('span', { text: '追加柱长细比 7.3.9 与层间位移提示' })])),
    ]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '钢结构设计首选项', content })
  const collect = () => {
    const patch = {
      structuralSystem: controls.structuralSystem.value,
      seismicCategory: controls.seismicCategory.value,
      seismicGrade: controls.seismicGrade.value,
      defaultKx: Number(controls.defaultKx.value),
      defaultKy: Number(controls.defaultKy.value),
      defaultKz: Number(controls.defaultKz.value),
      defaultLx: controls.defaultLx.value === '' ? null : Number(controls.defaultLx.value),
      defaultLy: controls.defaultLy.value === '' ? null : Number(controls.defaultLy.value),
      defaultLz: controls.defaultLz.value === '' ? null : Number(controls.defaultLz.value),
      defaultCb: Number(controls.defaultCb.value),
      defaultBetaMx: controls.defaultBetaMx.value === '' ? null : Number(controls.defaultBetaMx.value),
      defaultBetaMy: controls.defaultBetaMy.value === '' ? null : Number(controls.defaultBetaMy.value),
      defaultBetaT: controls.defaultBetaT.value === '' ? null : Number(controls.defaultBetaT.value),
      sectionClass: controls.sectionClass.value,
      stabilityCurveX: controls.stabilityCurveX.value,
      stabilityCurveY: controls.stabilityCurveY.value,
      dcLimit: Number(controls.dcLimit.value),
      considerSeismic: considerSeismic.checked,
      highRise: highRise.checked,
    }
    return patch
  }
  addButton(dialog.footer, '取消', () => dialog.close())
  addButton(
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
  const state = await steelApi.state()
  const error = errorBox()
  const nameInput = el('input', { class: 'bio-steel-input', type: 'text', placeholder: '例如：首层框架柱' })
  const idInput = el('input', { class: 'bio-steel-input', type: 'text', placeholder: 'group-1' })
  const memberList = el('div', { class: 'bio-steel-section' }, [])
  const selected = new Set()
  const groupTable = el('div', {})

  const renderMembers = () => {
    memberList.replaceChildren()
    memberList.append(el('h4', { text: '构件集合' }))
    if (state.members.length === 0) {
      memberList.append(el('div', { class: 'bio-steel-note', text: '当前文档没有框架构件。' }))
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
    groupTable.replaceChildren()
    groupTable.append(el('h4', { text: '已有设计组' }))
    if (state.groups.length === 0) {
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
    for (const group of state.groups) {
      const edit = el('button', { class: 'bio-steel-btn', type: 'button', text: '载入编辑' })
      edit.addEventListener('click', () => {
        idInput.value = group.id
        nameInput.value = group.name
        selected.clear()
        for (const memberId of group.memberIds) selected.add(memberId)
        renderMembers()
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
          state.groups = state.groups.filter((candidate) => candidate.id !== group.id)
          renderGroups()
          api.notify?.(`设计组「${group.name}」已删除`, 'info')
          window.dispatchEvent(new CustomEvent('bio:steel-changed'))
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

  renderMembers()
  renderGroups()
  const content = el('div', {}, [
    el('p', {
      class: 'bio-steel-note',
      text:
        '设计组 = 组名 + 构件集合 + 组级覆盖项。解析优先级：构件覆盖 > 设计组 > 首选项（逐字段继承）。' +
        '一个构件只允许属于一个设计组；保存时会从其它组移除重复构件。',
    }),
    el('div', { class: 'bio-steel-grid' }, [
      field('设计组 id', idInput, '稳定标识；新建时自己起一个，例如 group-1'),
      field('设计组名', nameInput),
    ]),
    groupTable,
    memberList,
    error.node,
  ])
  const dialog = openDialog(api, { title: '钢结构设计组', content, wide: true })
  addButton(dialog.footer, '关闭', () => dialog.close())
  addButton(
    dialog.footer,
    '保存设计组',
    async () => {
      error.clear()
      const id = idInput.value.trim()
      const name = nameInput.value.trim()
      if (id === '') throw new Error('设计组 id 不能为空')
      if (name === '') throw new Error('设计组名不能为空')
      if (selected.size === 0) throw new Error('至少选择一个构件')
      const existing = state.groups.find((group) => group.id === id)
      const overrides = { ...(existing?.overrides ?? {}) }
      // 被移出组的构件，其组覆盖项一并移除（避免看不见的悬空覆盖）。
      for (const key of Object.keys(overrides)) {
        if (!selected.has(Number(key))) delete overrides[key]
      }
      const saved = await steelApi.saveGroup({
        id,
        name,
        memberIds: [...selected].sort((a, b) => a - b),
        overrides,
      })
      state.groups = saved.state.groups
      renderGroups()
      renderMembers()
      api.notify?.(`设计组「${name}」已保存`, 'info')
      window.dispatchEvent(new CustomEvent('bio:steel-changed'))
    },
    { primary: true, onError: (message) => error.show(message) },
  )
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
      input = numberInput(initial, { min: def.min, max: def.max })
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
  addButton(dialog.footer, '关闭', () => dialog.close())
  addButton(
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
  addButton(dialog.footer, '关闭', () => dialog.close())
  for (const [format, label] of [['markdown', 'Markdown'], ['csv', 'CSV'], ['html', 'HTML']]) {
    addButton(
      dialog.footer,
      `导出 ${label}`,
      async () => {
        error.clear()
        try {
          const report = await steelApi.report(format)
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
    el('div', { class: 'bio-steel-grid' }, [field('构件', select)]),
    error.node,
  ])
  const dialog = openDialog(api, { title: '构件设计覆盖项', content })
  addButton(dialog.footer, '取消', () => dialog.close())
  addButton(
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


/* ───────────────────────── D/C 云图（宽对话框） ───────────────────────── */

/**
 * D/C 云图对话框：右栏面板太窄时仍能看清。
 *
 * 投影是**自绘 SVG**（立面 XZ / 立面 YZ / 平面 XY），按构件控制 D/C 着色；
 * 不伪造三维视口，也不读浏览器 WebGL。没有结果时明确提示先运行验算。
 */
export async function openCloudDialog(api) {
  const state = await steelApi.state()
  if (state.result === null) {
    const content = el('div', { class: 'bio-steel-empty', text: state.resultStale ? '结果已过期，请重新运行验算。' : '还没有可用结果：请先求解，再点「运行验算」。' })
    const dialog = openDialog(api, { title: 'D/C 云图', content })
    addButton(dialog.footer, '关闭', () => dialog.close())
    return dialog
  }
  let view = 'elevation-x'
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'bio-steel-cloud')
  svg.setAttribute('viewBox', '0 0 1000 520')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', '按构件控制 D/C 着色的投影云图')
  const legend = el('div', { class: 'bio-steel-legend' }, [
    el('span', {}, [el('i', { style: `background:${dcColor(0.5)}` }), 'D/C ≤ 0.8']),
    el('span', {}, [el('i', { style: `background:${dcColor(0.9)}` }), '0.8 < D/C ≤ 1.0']),
    el('span', {}, [el('i', { style: `background:${dcColor(1.2)}` }), 'D/C > 1.0']),
    el('span', {}, [el('i', { style: `background:${dcColor(null)}` }), '无可用判据']),
  ])
  const render = () => {
    svg.replaceChildren()
    const projected = projectCloud(state.result, view)
    const padding = 60
    const width = 1000 - 2 * padding
    const height = 520 - 2 * padding
    for (const line of projected.lines) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute(
        'd',
        pathOf({
          u1: padding + line.u1 * width,
          v1: padding + height - line.v1 * height,
          u2: padding + line.u2 * width,
          v2: padding + height - line.v2 * height,
        }),
      )
      path.setAttribute('stroke', dcColor(line.dc))
      path.setAttribute('stroke-width', '5')
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('fill', 'none')
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent =
        `#${line.memberId} ${line.name}　D/C ${formatDc(line.dc)}` +
        (line.combination === null ? '' : `　组合 ${line.combination}`) +
        (line.checkId === null ? '' : `　${line.checkId}`)
      path.append(title)
      svg.append(path)
    }
  }
  const viewSelect = selectInput(view, [
    { value: 'elevation-x', label: '立面 XZ（沿 X 看）' },
    { value: 'elevation-y', label: '立面 YZ（沿 Y 看）' },
    { value: 'plan', label: '平面 XY' },
  ])
  viewSelect.addEventListener('change', () => {
    view = viewSelect.value
    render()
  })
  const content = el('div', {}, [
    el('div', { class: 'bio-steel-toolbar' }, [
      viewSelect,
      el('span', {
        class: 'bio-steel-note',
        text: `共 ${state.result.members.length} 根构件；按构件控制 D/C 着色。悬停线条看构件号、D/C、控制组合与判据。`,
      }),
    ]),
    legend,
    svg,
    el('div', {
      class: 'bio-steel-note',
      text: '这是二维投影云图（不是三维视口着色）：用于快速定位超限构件；三维视口仍显示结构分析的变形/内力结果。',
    }),
  ])
  const dialog = openDialog(api, { title: 'D/C 云图', content, wide: true })
  addButton(dialog.footer, '关闭', () => dialog.close())
  render()
  return dialog
}
