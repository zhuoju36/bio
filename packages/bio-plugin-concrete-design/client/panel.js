/**
 * 「混凝土设计结果」对话框（独立 Ribbon 页签，不注册右栏面板）。
 *
 * 四个页签：
 *  - **控制项**：每根构件一个控制站/组合/判据/条文/D-C；
 *  - **结果表**：构件/站/组合/N/M/V/As/Asv-s/ρ/D-C/控制/条文（可筛选）；
 *  - **D/C 云图**：按构件控制 D/C 着色的立面/平面投影（自绘 SVG）；
 *  - **体系/限制**：systemChecks、整根跳过的构件、报告限制。
 *
 * 数据来自 `GET /api/concrete/state`（服务端权威）。运行验算**只**在这里由
 * 用户点击按钮触发（Ribbon 同一动作）；对话框不自动求解、不自动验算。
 */

import { concreteApi } from './api.js'
import {
  combinationsOf,
  dcColor,
  flattenRows,
  filterRows,
  formatAreaM2,
  formatAsv,
  formatDc,
  formatNumber,
  memberGoverningRows,
  pathOf,
  projectCloud,
  statusLabel,
  summaryText,
} from './logic.js'
import { addButton, el, ensureStyles, openDialog } from './ui.js'

/** 结果变化事件：运行验算结束后广播，任何打开着的结果对话框据此刷新。 */
export const CONCRETE_CHANGED_EVENT = 'bio:concrete-changed'

/** 对话框页签白名单：Ribbon 命令（结果表/云图/限制）与页签按钮同源。 */
export const CONCRETE_RESULT_TABS = Object.freeze(['governing', 'table', 'cloud', 'system'])

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-concrete-chip ${tone}`, text })
}

function toneOf(row) {
  if (row.status === 'fail' || (typeof row.dc === 'number' && row.dc > 1)) return 'error'
  if (row.status === 'skipped') return 'muted'
  if (typeof row.dc === 'number' && row.dc > 0.8) return 'warn'
  return 'ok'
}

/** 运行验算（用户动作）。任何失败都返回 `{ok:false,message}`，不抛给功能区。 */
export async function runConcreteDesign(api, options = {}) {
  try {
    const response = await concreteApi.run(options)
    api.notify?.(
      `混凝土验算完成：${summaryText(response.result)}`,
      response.result.summary.failCount > 0 ? 'warn' : 'info',
    )
    window.dispatchEvent(new CustomEvent(CONCRETE_CHANGED_EVENT, { detail: { source: 'run' } }))
    return { ok: true, result: response.result }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    api.notify?.(`混凝土验算失败：${message}`, 'error')
    return { ok: false, message }
  }
}

/** 创建结果视图（挂进对话框）。返回 `{root, tab, setTab, reload, dispose}`。 */
export function createConcreteResultsView(api) {
  ensureStyles(api)
  let state = null
  let tab = 'governing'
  let cloudView = 'elevation-x'
  let filters = { memberId: '', status: '', combination: '', query: '' }
  let disposed = false
  const root = el('div', { class: 'bio-concrete-panel' })
  const head = el('div', { class: 'bio-concrete-panel-head' })
  const tabs = el('div', { class: 'bio-tab-bar bio-concrete-tabs' })
  const body = el('div', { class: 'bio-concrete-panel-body' })
  root.append(head, tabs, body)
  const error = el('div', { class: 'bio-concrete-error', hidden: 'hidden' })

  const setError = (message) => {
    if (message === '') {
      error.hidden = true
      error.textContent = ''
    } else {
      error.hidden = false
      error.textContent = message
    }
  }

  const reload = async () => {
    if (disposed) return
    try {
      state = await concreteApi.state()
      setError(state.issues.length === 0 ? '' : `sidecar 校验问题：${state.issues.join('；')}`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      state = null
    }
    render()
  }

  const renderHead = () => {
    head.replaceChildren()
    const title = el('div', {}, [
      el('div', { style: 'font-weight:600', text: '混凝土设计（GB 50010-2010 / GB 55008-2021）' }),
      el('div', { class: 'bio-concrete-note', text: state === null ? '读取中…' : summaryText(state.result) }),
    ])
    const refresh = el('button', { class: 'bio-concrete-btn', type: 'button', text: '刷新' })
    refresh.addEventListener('click', () => {
      reload().catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
    })
    const run = el('button', { class: 'bio-concrete-btn primary', type: 'button', text: '运行验算' })
    run.addEventListener('click', async () => {
      run.disabled = true
      run.textContent = '验算中…'
      setError('')
      const result = await runConcreteDesign(api)
      run.disabled = false
      run.textContent = '运行验算'
      if (result.ok !== true) setError(result.message ?? '验算失败')
      await reload()
    })
    head.append(title, el('div', { style: 'display:flex;gap:var(--bio-space-2)' }, [refresh, run]))
  }

  const renderTabs = () => {
    tabs.replaceChildren()
    for (const [id, label] of [
      ['governing', '控制项'],
      ['table', '结果表'],
      ['cloud', 'D/C 云图'],
      ['system', '体系/限制'],
    ]) {
      const button = el('button', {
        class: `bio-tab bio-concrete-tab${tab === id ? ' is-active' : ''}`,
        type: 'button',
        text: label,
      })
      button.addEventListener('click', () => {
        tab = id
        render()
      })
      tabs.append(button)
    }
  }

  const renderGoverning = () => {
    if (state?.result === null || state?.result === undefined) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: '还没有可用的验算结果。' }),
          el('div', {
            text:
              state?.resultStale === true
                ? '上一次结果已过期（文档/求解结果变了），请重新点「运行验算」。'
                : '请先在「分析」页完成求解，再点上方「运行验算」。AI 不会替你做这一步。',
          }),
        ]),
      )
      return
    }
    const rows = memberGoverningRows(state.result)
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '构件' }),
          el('th', { text: '类型' }),
          el('th', { text: '截面' }),
          el('th', { text: '混凝土/钢筋' }),
          el('th', { text: '控制站' }),
          el('th', { text: '组合' }),
          el('th', { text: '控制判据' }),
          el('th', { text: '条文' }),
          el('th', { text: 'D/C' }),
          el('th', { text: '推荐纵筋' }),
          el('th', { text: '推荐箍筋' }),
        ]),
      ]),
    ])
    const tbody = el('tbody', {})
    for (const row of rows) {
      tbody.append(
        el('tr', {}, [
          el('td', { text: `#${row.memberId} ${row.name}` }),
          el('td', { text: row.role === 'beam' ? '梁' : '柱' }),
          el('td', { text: row.section }),
          el('td', { text: `${row.concreteGrade} / ${row.longitudinalGrade}` }),
          el('td', { class: 'num', text: formatNumber(row.station, 2) }),
          el('td', { text: row.combination ?? '—' }),
          el('td', { text: row.checkLabel ?? '无可用判据' }),
          el('td', { text: row.provision ?? '—' }),
          el('td', {}, [chip(formatDc(row.dc), toneOf(row))]),
          el('td', { text: row.longitudinalBars?.note ?? '—' }),
          el('td', { text: row.stirrups?.note ?? '—' }),
        ]),
      )
    }
    table.append(tbody)
    body.append(table)
  }

  const renderFilters = () => {
    const members = state?.members ?? []
    const combos = combinationsOf(state?.result ?? null)
    const toolbar = el('div', { class: 'bio-concrete-toolbar' })
    const memberSelect = el('select', { class: 'bio-concrete-select' }, [
      el('option', { value: '', text: '全部构件' }),
      ...members.map((member) => el('option', { value: String(member.id), text: `#${member.id} ${member.name}` })),
    ])
    memberSelect.value = filters.memberId
    memberSelect.addEventListener('change', () => {
      filters = { ...filters, memberId: memberSelect.value }
      render()
    })
    const statusSelect = el('select', { class: 'bio-concrete-select' }, [
      el('option', { value: '', text: '全部状态' }),
      el('option', { value: 'pass', text: '通过' }),
      el('option', { value: 'fail', text: '失败' }),
      el('option', { value: 'skipped', text: '跳过' }),
    ])
    statusSelect.value = filters.status
    statusSelect.addEventListener('change', () => {
      filters = { ...filters, status: statusSelect.value }
      render()
    })
    const comboSelect = el('select', { class: 'bio-concrete-select' }, [
      el('option', { value: '', text: '全部组合' }),
      ...combos.map((name) => el('option', { value: name, text: name })),
    ])
    comboSelect.value = filters.combination
    comboSelect.addEventListener('change', () => {
      filters = { ...filters, combination: comboSelect.value }
      render()
    })
    const query = el('input', { class: 'bio-concrete-input', type: 'search', placeholder: '搜构件/判据/条文' })
    query.value = filters.query
    query.addEventListener('input', () => {
      filters = { ...filters, query: query.value }
      renderTableBodyOnly()
    })
    toolbar.append(memberSelect, statusSelect, comboSelect, query)
    return toolbar
  }

  let tableBody = null
  const renderTableBodyOnly = () => {
    if (tableBody === null || state?.result === null || state?.result === undefined) return
    const rows = filterRows(flattenRows(state.result), filters)
    tableBody.replaceChildren()
    for (const row of rows) {
      tableBody.append(
        el('tr', {}, [
          el('td', { text: `#${row.memberId} ${row.memberName}` }),
          el('td', { class: 'num', text: formatNumber(row.station, 2) }),
          el('td', { text: row.combination }),
          el('td', { class: 'num', text: formatNumber(row.N / 1000, 1) }),
          el('td', { class: 'num', text: formatNumber(row.Mx / 1000, 1) }),
          el('td', { class: 'num', text: formatNumber(row.Vz / 1000, 1) }),
          el('td', { class: 'num', text: formatAreaM2(row.asRequired) }),
          el('td', { class: 'num', text: formatAreaM2(row.asRequiredTotal) }),
          el('td', { class: 'num', text: formatAsv(row.asvRequired) }),
          el('td', { class: 'num', text: formatNumber(row.rho, 3) }),
          el('td', {}, [chip(formatDc(row.dc), toneOf(row))]),
          el('td', { text: row.checkId ?? '—' }),
          el('td', { text: row.provision ?? '—' }),
          el('td', { text: statusLabel(row.status) }),
        ]),
      )
    }
  }

  const renderTable = () => {
    if (state?.result === null || state?.result === undefined) {
      body.append(el('div', { class: 'bio-concrete-empty' }, [el('div', { text: '还没有可用的验算结果。' })]))
      return
    }
    body.append(renderFilters())
    const table = el('table', { class: 'bio-concrete-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '构件' }),
          el('th', { text: '站(m)' }),
          el('th', { text: '组合' }),
          el('th', { text: 'N(kN)' }),
          el('th', { text: 'Mx(kN·m)' }),
          el('th', { text: 'Vz(kN)' }),
          el('th', { text: 'As(mm²)' }),
          el('th', { text: 'As总(mm²)' }),
          el('th', { text: 'Asv/s(mm²/m)' }),
          el('th', { text: 'ρ(%)' }),
          el('th', { text: 'D/C' }),
          el('th', { text: '控制判据' }),
          el('th', { text: '条文' }),
          el('th', { text: '状态' }),
        ]),
      ]),
    ])
    tableBody = el('tbody')
    table.append(tableBody)
    body.append(table)
    renderTableBodyOnly()
  }

  const renderCloud = () => {
    if (state?.result === null || state?.result === undefined) {
      body.append(el('div', { class: 'bio-concrete-empty' }, [el('div', { text: '还没有可用的验算结果。' })]))
      return
    }
    const views = [
      ['elevation-x', '立面 XZ'],
      ['elevation-y', '立面 YZ'],
      ['plan', '平面 XY'],
    ]
    const toolbar = el('div', { class: 'bio-concrete-toolbar' })
    for (const [id, label] of views) {
      const button = el('button', {
        class: `bio-concrete-btn${cloudView === id ? ' primary' : ''}`,
        type: 'button',
        text: label,
      })
      button.addEventListener('click', () => {
        cloudView = id
        render()
      })
      toolbar.append(button)
    }
    const projection = projectCloud(state.result, cloudView)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 100 100')
    svg.setAttribute('class', 'bio-concrete-cloud')
    svg.setAttribute('role', 'img')
    for (const line of projection.lines) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', pathOf(line))
      path.setAttribute('stroke', dcColor(line.dc))
      path.setAttribute('stroke-width', '2')
      path.setAttribute('fill', 'none')
      path.setAttribute('vector-effect', 'non-scaling-stroke')
      path.setAttribute('data-member', String(line.memberId))
      svg.append(path)
    }
    const legend = el('div', { class: 'bio-concrete-legend' }, [
      el('span', {}, [el('i', { style: 'background:var(--bio-ok)' }), el('span', { text: 'D/C≤0.8' })]),
      el('span', {}, [el('i', { style: 'background:var(--bio-warn)' }), el('span', { text: '0.8–1.0' })]),
      el('span', {}, [el('i', { style: 'background:var(--bio-error)' }), el('span', { text: '>1.0' })]),
    ])
    const note = el('div', { class: 'bio-concrete-note', text: '按构件控制 D/C 着色；数值见控制项页。' })
    body.append(toolbar, legend, svg, note)
  }

  const renderSystem = () => {
    const result = state?.result ?? null
    const blocks = []
    if (result !== null) {
      blocks.push(el('h4', { text: '体系级/超范围项（不参与构件 D/C）' }))
      for (const check of result.systemChecks) {
        blocks.push(
          el('div', { class: 'bio-concrete-note' }, [
            el('span', { class: `bio-concrete-chip ${check.status === 'skipped' ? 'muted' : check.status === 'fail' ? 'error' : 'ok'}`, text: statusLabel(check.status) }),
            el('span', { text: ` ${check.label}（${check.provision}）` }),
            check.reason === undefined ? null : el('div', { text: check.reason }),
          ]),
        )
      }
      if (result.skippedMembers.length > 0) {
        blocks.push(el('h4', { text: '整根跳过的构件' }))
        for (const skipped of result.skippedMembers) {
          blocks.push(el('div', { class: 'bio-concrete-note', text: `#${skipped.memberId} ${skipped.name}：${skipped.reason}` }))
        }
      }
      blocks.push(el('h4', { text: '依据与限制' }))
      for (const note of result.notes) blocks.push(el('div', { class: 'bio-concrete-note', text: `• ${note}` }))
    } else {
      blocks.push(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: '还没有可用的验算结果。' }),
          el('div', { text: '首版只做矩形梁/柱的单向受弯/偏压与受剪；运行后这里列出超范围项。' }),
        ]),
      )
    }
    body.append(el('div', { class: 'bio-concrete-panel' }, blocks))
  }

  const render = () => {
    if (disposed) return
    renderHead()
    renderTabs()
    body.replaceChildren()
    if (tab === 'table') renderTable()
    else if (tab === 'cloud') renderCloud()
    else if (tab === 'system') renderSystem()
    else renderGoverning()
  }

  root.append(error)
  reload().catch(() => {})
  return {
    root,
    get tab() {
      return tab
    },
    setTab(next) {
      if (CONCRETE_RESULT_TABS.includes(next)) {
        tab = next
        render()
      }
    },
    reload,
    dispose() {
      disposed = true
    },
  }
}

/** 打开结果对话框（四个页签 + 运行/刷新）。 */
export function openConcreteResultsDialog(api, options = {}) {
  ensureStyles(api)
  let view = null
  const dialog = openDialog(api, {
    title: '混凝土设计结果',
    wide: true,
    content: el('div', { class: 'bio-concrete-loading', text: '读取中…' }),
    onClose: () => view?.dispose(),
  })
  dialog.body.replaceChildren()
  view = createConcreteResultsView(api)
  dialog.body.append(view.root)
  if (options.tab !== undefined) view.setTab(options.tab)
  addButton(api, dialog.footer, '关闭', () => dialog.close())
  return dialog
}
