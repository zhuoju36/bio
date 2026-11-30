/**
 * 右栏「钢结构设计结果」面板。
 *
 * 四个页签：
 *
 *  - **控制项**：每根构件一个控制站/组合/判据/条文/D-C；
 *  - **结果表**：构件/站/组合/N/Mx/My/D-C/控制/条文（可筛选）；
 *  - **D/C 云图**：按构件控制 D/C 着色的立面/平面投影（自绘 SVG，不依赖三维视口）；
 *  - **体系/限制**：层间位移等 systemChecks、整根跳过的构件、报告限制。
 *
 * 数据来自 `GET /api/steel/state`（服务端权威）。运行验算**只**在这里由用户
 * 点击按钮触发（Ribbon 同一动作）；面板不自动求解、不自动验算。
 */

import { steelApi } from './api.js'
import {
  combinationsOf,
  dcColor,
  flattenRows,
  filterRows,
  formatDc,
  formatNumber,
  memberGoverningRows,
  pathOf,
  projectCloud,
  statusLabel,
  summaryText,
} from './logic.js'
import { el, ensureStyles } from './ui.js'

export const STEEL_PANEL_ID = 'bio-plugin-steel-design.results'
export const STEEL_CHANGED_EVENT = 'bio:steel-changed'

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-steel-chip ${tone}`, text })
}

function toneOf(row) {
  if (row.status === 'fail' || (typeof row.dc === 'number' && row.dc > 1)) return 'error'
  if (row.status === 'skipped') return 'muted'
  if (typeof row.dc === 'number' && row.dc > 0.8) return 'warn'
  return 'ok'
}

/**
 * 运行验算（用户动作）。任何失败都返回 `{ok:false,message}`，不抛给功能区。
 */
export async function runSteelDesign(api, options = {}) {
  try {
    const response = await steelApi.run(options)
    api.notify?.(
      `钢结构验算完成：${summaryText(response.result)}`,
      response.result.summary.failCount > 0 ? 'warn' : 'info',
    )
    window.dispatchEvent(new CustomEvent(STEEL_CHANGED_EVENT, { detail: { source: 'run' } }))
    return { ok: true, result: response.result }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    api.notify?.(`钢结构验算失败：${message}`, 'error')
    return { ok: false, message }
  }
}

/** 创建结果面板描述符。 */
export function createSteelPanel(api) {
  return {
    id: STEEL_PANEL_ID,
    title: '钢结构设计',
    slot: 'right',
    group: 'results',
    order: 60,
    mount(container) {
      ensureStyles(api)
      let state = null
      let tab = 'governing'
      let cloudView = 'elevation-x'
      let filters = { memberId: '', status: '', combination: '', query: '' }
      let disposed = false
      const root = el('div', { class: 'bio-steel-panel' })
      const head = el('div', { class: 'bio-steel-panel-head' })
      const tabs = el('div', { class: 'bio-steel-tabs' })
      const body = el('div', { class: 'bio-steel-panel-body' })
      root.append(head, tabs, body)
      container.append(root)
      const error = el('div', { class: 'bio-steel-error', hidden: 'hidden' })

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
          state = await steelApi.state()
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
          el('div', { style: 'font-weight:600', text: '钢结构设计（GB 50017-2017）' }),
          el('div', { class: 'bio-steel-note', text: state === null ? '读取中…' : summaryText(state.result) }),
        ])
        const refresh = el('button', { class: 'bio-steel-btn', type: 'button', text: '刷新' })
        refresh.addEventListener('click', () => {
          reload().catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
        })
        const run = el('button', { class: 'bio-steel-btn primary', type: 'button', text: '运行验算' })
        run.addEventListener('click', async () => {
          run.disabled = true
          run.textContent = '验算中…'
          setError('')
          const result = await runSteelDesign(api)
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
            class: `bio-steel-tab${tab === id ? ' is-active' : ''}`,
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
            el('div', { class: 'bio-steel-empty' }, [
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
        const table = el('table', { class: 'bio-steel-table' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { text: '构件' }),
              el('th', { text: '截面' }),
              el('th', { text: '牌号/分类' }),
              el('th', { text: 'λx/λy' }),
              el('th', { text: '控制站' }),
              el('th', { text: '组合' }),
              el('th', { text: '控制判据' }),
              el('th', { text: '条文' }),
              el('th', { text: 'D/C' }),
            ]),
          ]),
        ])
        const tbody = el('tbody', {})
        for (const row of rows) {
          tbody.append(
            el('tr', {}, [
              el('td', { text: `#${row.memberId} ${row.name}` }),
              el('td', { text: row.section }),
              el('td', { text: `${row.grade} / ${row.sectionClass}` }),
              el('td', { class: 'num', text: `${formatNumber(row.lambdaX, 1)} / ${formatNumber(row.lambdaY, 1)}` }),
              el('td', { class: 'num', text: formatNumber(row.station, 2) }),
              el('td', { text: row.combination ?? '—' }),
              el('td', { text: row.checkLabel ?? '无可用判据' }),
              el('td', { text: row.provision ?? '—' }),
              el('td', {}, [chip(formatDc(row.dc), toneOf(row))]),
            ]),
          )
        }
        table.append(tbody)
        body.append(table)
      }

      const renderFilters = () => {
        const members = state?.members ?? []
        const combos = combinationsOf(state?.result ?? null)
        const toolbar = el('div', { class: 'bio-steel-toolbar' })
        const memberSelect = el('select', { class: 'bio-steel-select' }, [
          el('option', { value: '', text: '全部构件' }),
          ...members.map((member) => el('option', { value: String(member.id), text: `#${member.id} ${member.name}` })),
        ])
        memberSelect.value = filters.memberId
        memberSelect.addEventListener('change', () => {
          filters = { ...filters, memberId: memberSelect.value }
          render()
        })
        const statusSelect = el('select', { class: 'bio-steel-select' }, [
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
        const comboSelect = el('select', { class: 'bio-steel-select' }, [
          el('option', { value: '', text: '全部组合' }),
          ...combos.map((name) => el('option', { value: name, text: name })),
        ])
        comboSelect.value = filters.combination
        comboSelect.addEventListener('change', () => {
          filters = { ...filters, combination: comboSelect.value }
          render()
        })
        const query = el('input', { class: 'bio-steel-input', type: 'search', placeholder: '搜构件/判据/条文' })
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
        const rows = filterRows(flattenRows(state.result), filters).slice(0, 2000)
        tableBody.replaceChildren()
        for (const row of rows) {
          tableBody.append(
            el('tr', {}, [
              el('td', { text: `#${row.memberId}` }),
              el('td', { class: 'num', text: formatNumber(row.station, 2) }),
              el('td', { text: row.combination }),
              el('td', { class: 'num', text: formatNumber(row.N / 1000, 2) }),
              el('td', { class: 'num', text: formatNumber(row.Mx / 1000, 3) }),
              el('td', { class: 'num', text: formatNumber(row.My / 1000, 3) }),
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
          body.append(el('div', { class: 'bio-steel-empty', text: '没有可用结果。请先求解并点「运行验算」。' }))
          return
        }
        body.append(renderFilters())
        const table = el('table', { class: 'bio-steel-table' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { text: '构件' }),
              el('th', { text: '站(m)' }),
              el('th', { text: '组合' }),
              el('th', { text: 'N(kN)' }),
              el('th', { text: 'Mx(kN·m)' }),
              el('th', { text: 'My(kN·m)' }),
              el('th', { text: 'D/C' }),
              el('th', { text: '控制判据' }),
              el('th', { text: '条文' }),
              el('th', { text: '状态' }),
            ]),
          ]),
        ])
        tableBody = el('tbody', {})
        table.append(tableBody)
        body.append(table)
        renderTableBodyOnly()
      }

      const renderCloud = () => {
        if (state?.result === null || state?.result === undefined) {
          body.append(el('div', { class: 'bio-steel-empty', text: '没有可用结果。请先求解并点「运行验算」。' }))
          return
        }
        const select = el('select', { class: 'bio-steel-select' }, [
          el('option', { value: 'elevation-x', text: '立面 XZ（沿 X 看）' }),
          el('option', { value: 'elevation-y', text: '立面 YZ（沿 Y 看）' }),
          el('option', { value: 'plan', text: '平面 XY' }),
        ])
        select.value = cloudView
        select.addEventListener('change', () => {
          cloudView = select.value
          render()
        })
        const projected = projectCloud(state.result, cloudView)
        const legend = el('div', { class: 'bio-steel-legend' }, [
          el('span', {}, [el('i', { style: `background:${dcColor(0.5)}` }), 'D/C ≤ 0.8']),
          el('span', {}, [el('i', { style: `background:${dcColor(0.9)}` }), '0.8 < D/C ≤ 1.0']),
          el('span', {}, [el('i', { style: `background:${dcColor(1.2)}` }), 'D/C > 1.0']),
          el('span', {}, [el('i', { style: `background:${dcColor(null)}` }), '无可用判据']),
        ])
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        svg.setAttribute('class', 'bio-steel-cloud')
        svg.setAttribute('viewBox', '0 0 1000 520')
        svg.setAttribute('role', 'img')
        svg.setAttribute('aria-label', '按构件控制 D/C 着色的投影云图')
        const padding = 60
        const width = 1000 - 2 * padding
        const height = 520 - 2 * padding
        for (const line of projected.lines) {
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
          const d = pathOf({
            u1: padding + line.u1 * width,
            v1: padding + height - line.v1 * height,
            u2: padding + line.u2 * width,
            v2: padding + height - line.v2 * height,
          })
          path.setAttribute('d', d)
          path.setAttribute('stroke', dcColor(line.dc))
          path.setAttribute('stroke-width', '4')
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
        body.append(
          el('div', { class: 'bio-steel-toolbar' }, [
            select,
            el('span', { class: 'bio-steel-note', text: '云图按构件**控制 D/C** 着色；不代替三维视口，只用于快速定位超限构件。' }),
          ]),
          legend,
          svg,
          el('div', { class: 'bio-steel-note', text: '悬停线条可看构件号、D/C、控制组合与判据。' }),
        )
      }

      const renderSystem = () => {
        if (state?.result === null || state?.result === undefined) {
          body.append(el('div', { class: 'bio-steel-empty', text: '没有可用结果。' }))
          return
        }
        const result = state.result
        body.append(el('h4', { text: '体系级 / 超范围项' }))
        for (const check of result.systemChecks) {
          body.append(
            el('div', { class: 'bio-steel-note', style: 'margin-bottom:var(--bio-space-2)' }, [
              el('div', {}, [chip(statusLabel(check.status), check.status === 'fail' ? 'error' : 'muted'), ` ${check.label}（${check.provision}）`]),
              el('div', { text: check.reason ?? '' }),
            ]),
          )
        }
        if (result.skippedMembers.length > 0) {
          body.append(el('h4', { text: '整根跳过的构件' }))
          const table = el('table', { class: 'bio-steel-table' }, [
            el('thead', {}, [el('tr', {}, [el('th', { text: '构件' }), el('th', { text: '原因' })])]),
          ])
          const tbody = el('tbody', {})
          for (const skipped of result.skippedMembers) {
            tbody.append(el('tr', {}, [el('td', { text: `#${skipped.memberId} ${skipped.name}` }), el('td', { text: skipped.reason })]))
          }
          table.append(tbody)
          body.append(table)
        }
        body.append(el('h4', { text: '依据与限制' }))
        const notes = el('ul', { class: 'bio-steel-note' })
        for (const note of result.notes) notes.append(el('li', { text: note }))
        body.append(notes)
      }

      const render = () => {
        if (disposed) return
        renderHead()
        renderTabs()
        body.replaceChildren()
        body.append(error)
        if (tab === 'governing') renderGoverning()
        else if (tab === 'table') renderTable()
        else if (tab === 'cloud') renderCloud()
        else renderSystem()
      }

      const onChanged = () => {
        reload().catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
      }
      const onShowTab = (event) => {
        const requested = event.detail?.tab
        if (requested === 'governing' || requested === 'table' || requested === 'cloud' || requested === 'system') {
          tab = requested
          render()
        }
      }
      window.addEventListener('bio:steel-show-tab', onShowTab)
      window.addEventListener(STEEL_CHANGED_EVENT, onChanged)
      window.addEventListener('bio:struct-solved', onChanged)
      window.addEventListener('bio:struct-set-case', onChanged)
      render()
      reload().catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
      return () => {
        disposed = true
        window.removeEventListener('bio:steel-show-tab', onShowTab)
        window.removeEventListener(STEEL_CHANGED_EVENT, onChanged)
        window.removeEventListener('bio:struct-solved', onChanged)
        window.removeEventListener('bio:struct-set-case', onChanged)
        root.remove()
      }
    },
  }
}
