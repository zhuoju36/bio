/**
 * 「混凝土设计结果」对话框（P308 起不注册右栏面板，P333 改为**按需查询**）。
 *
 * 页签：控制项 / 结果表 / D/C 统计 / 体系·限制。D/C 云图页签已移除（入口只在
 * 「混凝土」Ribbon），运行验算成功后自动切三维云图。
 *
 * 打开对话框只拉 `/api/concrete/query?view=filters`（候选值 + 构件数，不含
 * 结果行）；用户选六维筛选并点「查询」后才按页取数（默认 200，上限 500）。
 *
 * 数据来自 `/api/concrete/*`（服务端权威）。运行验算只由用户点 Ribbon 触发。
 */

import { concreteApi } from './api.js'
import { switchToCloudView, waitForCloudReady } from './cloud-view.js'
import { renderDesignFlow } from '../bio-plugin-struct/design-flow.js'
import { createDataTable } from './data-table.js'
import { CONCRETE_DC_PROVIDER_ID } from './result-color.js'
import {
  dcTone,
  formatAreaM2,
  formatAsv,
  formatDc,
  formatNumber,
  noResultMemberTotalOf,
  skipReasonEntriesOf,
  statusLabel,
  summaryText,
  summaryTextOfSummary,
} from './logic.js'
import { designSourceLabel } from './messages.js'
import { createRunProgressDialog } from './progress-dialog.js'
import {
  CHART_LABELS,
  axisMaxOf,
  barRects,
  histogramBars,
  normalizeChartType,
  scatterPoints,
  statCards,
} from './stats.js'
import { addButton, el, ensureStyles, openDialog } from './ui.js'
import {
  forceFactor,
  forceUnit,
  forceValue,
  lengthUnit,
  lengthValue,
  momentFactor,
  momentUnit,
  momentValue,
  stressFactor,
  stressUnit,
  subscribeUnitSystem,
} from '../bio-plugin-struct/units.js'

/** 结果变化事件：运行验算结束后广播，任何打开着的结果对话框据此刷新。 */
export const CONCRETE_CHANGED_EVENT = 'bio:concrete-changed'

/** 页签白名单（P333 移除 cloud）。 */
export const CONCRETE_RESULT_TABS = Object.freeze(['governing', 'table', 'stats', 'system'])

const PAGE_SIZE = 200
const STATUS_LABELS = Object.freeze({ pass: '通过', fail: '失败', skipped: '跳过' })

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-concrete-chip ${tone}`, text })
}

function toneOf(row) {
  if (row.status === 'skipped') return 'muted'
  if (row.status === 'fail') return 'error'
  return dcTone(row.dc)
}

function summaryLine(meta) {
  if (meta === null) return '读取中…'
  if (meta.resultReady !== true) {
    return meta.resultStale === true
      ? '上一次验算结果已过期（文档/求解/设计参数变了），请重新点 Ribbon「运行验算」。'
      : '尚未运行验算：请先在「分析」页完成求解，再点 Ribbon「运行验算」。'
  }
  const summary = meta.summary
  if (summary === null || typeof summary !== 'object') return `构件 ${meta.memberCount ?? '—'} 根`
  return summaryTextOfSummary(summary)
}

/** 运行验算：进度对话框 + 成功/失败 toast + 自动三维 D/C 云图。 */
export async function runConcreteDesign(api, options = {}) {
  const { memberCount = null, progress: withProgress = true, ...runOptions } = options
  const progress = withProgress === true ? createRunProgressDialog(api, { memberCount }) : null
  try {
    const response = await concreteApi.run(runOptions)
    const message = `混凝土验算完成：${summaryText(response.result)}`
    const summary = response.result?.summary
    const needsAttention =
      (typeof summary?.failCount === 'number' && summary.failCount > 0) ||
      (noResultMemberTotalOf(summary) ?? 0) > 0 ||
      skipReasonEntriesOf(summary).length > 0
    const tone = needsAttention ? 'warn' : 'info'
    window.dispatchEvent(new CustomEvent(CONCRETE_CHANGED_EVENT, { detail: { source: 'run' } }))
    // 无结果构件（如梁双向受力/柱双向受剪被跳过）也要走 warn，不能被"成功"
    // 的绿色提示盖成"全部通过"。
    if (progress !== null) progress.success(message, tone)
    else api.notify?.(message, tone)
    // 先等 provider 把新结果刷进缓存，否则切过去会闪一条"暂无结果"。
    await waitForCloudReady(api, CONCRETE_DC_PROVIDER_ID)
    const switched = switchToCloudView(api, CONCRETE_DC_PROVIDER_ID)
    if (!switched) {
      api.notify?.(
        '已完成验算，但当前宿主不支持三维 D/C 云图；可在结果对话框「D/C 统计」查看分布。',
        'warn',
      )
    }
    return { ok: true, result: response.result, cloud: switched }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const message = `混凝土验算失败：${detail}`
    if (progress !== null) progress.fail(message)
    else api.notify?.(message, 'error')
    return { ok: false, message }
  }
}

/** 创建结果视图（挂进对话框）。 */
export function createConcreteResultsView(api) {
  ensureStyles(api)
  let meta = null
  let tab = 'governing'
  let chartType = 'scatter'
  let draft = emptyFilters()
  let applied = emptyFilters()
  let queried = false
  let systemAttempted = false
  let loading = false
  let pendingQuery = null
  let lastView = null
  let lastQuery = null
  let systemQuery = null
  let error = ''
  let disposed = false
  let activeTable = null
  const root = el('div', { class: 'bio-concrete-panel' })
  const head = el('div', { class: 'bio-concrete-panel-head' })
  const tabs = el('div', { class: 'bio-tab-bar bio-concrete-tabs' })
  const body = el('div', { class: 'bio-concrete-panel-body' })
  root.append(head, tabs, body)

  const selectionMembers = () => {
    const selection = api?.structSelection
    if (selection === null || typeof selection !== 'object' || typeof selection.members !== 'function') return []
    try {
      return Array.isArray(selection.members()) ? selection.members() : []
    } catch {
      return []
    }
  }

  const currentView = () => {
    if (tab === 'table') return 'stations'
    if (tab === 'stats') return 'stats'
    if (tab === 'system') return 'system'
    return 'governing'
  }

  const requestOf = (filters) => ({
    view: currentView(),
    scope: filters.memberScope,
    memberIds: filters.memberScope === 'selected' ? selectionMembers() : [],
    ...(filters.material === '' ? {} : { material: filters.material }),
    ...(filters.section === '' ? {} : { section: filters.section }),
    ...(filters.group === '' ? {} : { group: filters.group }),
    ...(filters.status === '' ? {} : { status: filters.status }),
    ...(filters.combination === '' ? {} : { combination: filters.combination }),
    ...(filters.query === '' ? {} : { q: filters.query }),
  })

  const loadMeta = async () => {
    if (disposed) return
    try {
      const response = await concreteApi.filters()
      meta = response.query ?? null
      error = meta?.issues?.length ? `sidecar 校验问题：${meta.issues.join('；')}` : ''
    } catch (failure) {
      meta = null
      error = failure instanceof Error ? failure.message : String(failure)
    }
    render()
  }

  const runQuery = async (offset = 0) => {
    if (disposed) return
    if (loading) {
      pendingQuery = { offset }
      return
    }
    const targetView = currentView()
    if (targetView !== 'system' && lastView !== targetView) {
      lastQuery = null
      lastView = targetView
    }
    loading = true
    error = ''
    if (targetView === 'system') systemAttempted = true
    render()
    try {
      const requested = requestOf(applied)
      if (targetView === 'system') {
        const response = await concreteApi.query({ ...requested, offset: 0, limit: PAGE_SIZE })
        systemQuery = response.query ?? null
      } else {
        const response = await concreteApi.query({ ...requested, offset, limit: PAGE_SIZE })
        lastQuery = response.query ?? null
      }
    } catch (failure) {
      if (targetView === 'system') systemQuery = null
      else lastQuery = null
      error = failure instanceof Error ? failure.message : String(failure)
    } finally {
      loading = false
      const next = pendingQuery
      pendingQuery = null
      if (next !== null && !disposed) {
        void runQuery(next.offset)
      } else {
        render()
      }
    }
  }

  const renderHead = () => {
    head.replaceChildren(
      el('div', {}, [
        el('div', { style: 'font-weight:600', text: '混凝土设计（GB 50010-2010 / GB 55008-2021）' }),
        el('div', { class: 'bio-concrete-note', text: summaryLine(meta) }),
      ]),
    )
  }

  const renderTabs = () => {
    tabs.replaceChildren()
    for (const [id, label] of [
      ['governing', '控制项'],
      ['table', '结果表'],
      ['stats', 'D/C 统计'],
      ['system', '体系/限制'],
    ]) {
      const button = el('button', {
        class: `bio-tab bio-concrete-tab${tab === id ? ' is-active' : ''}`,
        type: 'button',
        text: label,
      })
      button.addEventListener('click', () => {
        if (tab === id) return
        tab = id
        if (tab === 'system') {
          if (systemQuery === null && !systemAttempted) {
            applied = { ...draft }
            void runQuery(0)
            return
          }
        } else if (queried) {
          void runQuery(0)
          return
        }
        render()
      })
      tabs.append(button)
    }
  }

  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [], statuses: [], combinations: [] }
    const toolbar = el('div', { class: 'bio-concrete-toolbar' })
    const scope = selectField('构件范围', [
      ['all', '全部构件'],
      ['selected', `当前选中构件（${selectionMembers().length}）`],
    ], draft.memberScope, (value) => {
      draft = { ...draft, memberScope: value }
    })
    const material = selectField('材料', optionsOf(facets.materials, '全部材料'), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField('截面', optionsOf(facets.sections, '全部截面'), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField('编组', optionsOf(facets.groups, '全部编组'), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    // 状态三态始终全部列出：候选值只反映"当前结果里出现过的状态"时，
    // 用户就永远无法用状态筛出 0 行（例如想确认有没有失败构件）。
    const status = selectField(
      '状态',
      [['', '全部状态'], ['pass', STATUS_LABELS.pass], ['fail', STATUS_LABELS.fail], ['skipped', STATUS_LABELS.skipped]],
      draft.status,
      (value) => {
        draft = { ...draft, status: value }
      },
    )
    const combination = selectField('组合', optionsOf(facets.combinations, '全部组合'), draft.combination, (value) => {
      draft = { ...draft, combination: value }
    })
    const query = el('input', {
      class: 'bio-concrete-input',
      type: 'search',
      placeholder: '搜构件/判据/条文',
      value: draft.query,
      'aria-label': '搜索构件、判据、条文',
    })
    query.addEventListener('input', () => {
      draft = { ...draft, query: query.value }
    })
    query.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      applyAndQuery()
    })
    const run = el('button', { class: 'bio-concrete-btn primary', type: 'button', text: loading ? '查询中…' : '查询' })
    if (loading) run.disabled = true
    run.addEventListener('click', () => applyAndQuery())
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: '清除筛选' })
    clear.addEventListener('click', () => {
      draft = emptyFilters()
      applied = emptyFilters()
      systemQuery = null
      systemAttempted = false
      if (queried) void runQuery(0)
      else render()
    })
    toolbar.append(
      labeled('构件范围', scope),
      labeled('材料', material),
      labeled('截面', section),
      labeled('编组', group),
      labeled('状态', status),
      labeled('组合', combination),
      labeled('搜索', query),
      run,
      clear,
    )
    if (draft.memberScope === 'selected' && selectionMembers().length === 0) {
      toolbar.append(
        el('div', { class: 'bio-concrete-note', style: 'flex-basis:100%', text: '当前没有选中构件：查询结果将为空。请先在三维视图中选择构件。' }),
      )
    }
    return toolbar
  }

  const applyAndQuery = () => {
    applied = { ...draft }
    queried = true
    void runQuery(0)
  }

  const pager = (response) => {
    if (response === null || typeof response !== 'object') return null
    const total = Number(response.total) || 0
    const offset = Number(response.offset) || 0
    const shown = Array.isArray(response.rows) ? response.rows.length : 0
    const pagerNode = el('div', { class: 'bio-concrete-pager' }, [
      el('span', { text: `共 ${total} 行 · 当前 ${shown === 0 ? 0 : offset + 1}–${offset + shown}` }),
    ])
    const previous = el('button', { class: 'bio-concrete-btn', type: 'button', text: '上一页' })
    previous.disabled = offset <= 0 || loading
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - PAGE_SIZE))
    })
    const next = el('button', { class: 'bio-concrete-btn', type: 'button', text: '下一页' })
    next.disabled = offset + shown >= total || loading
    next.addEventListener('click', () => {
      if (offset + shown >= total || loading) return
      void runQuery(offset + PAGE_SIZE)
    })
    pagerNode.append(previous, next)
    return pagerNode
  }

  const destroyActiveTable = () => {
    if (activeTable === null) return
    try {
      activeTable.destroy?.()
    } catch {
      // 句柄已释放/宿主差异：不能挡住重绘。
    }
    activeTable = null
  }

  const renderPrompt = (message) =>
    el('div', { class: 'bio-concrete-empty' }, [
      el('div', { text: message }),
      el('div', { class: 'bio-concrete-note', text: '结果对话框打开时不会加载构件/控制项/结果表；选择筛选项后点「查询」才取数（默认每页 200 行）。' }),
    ])

  const renderGoverning = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? '设置筛选项后点「查询」查看控制项。' : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: summaryLine(lastQuery) }),
          el('div', { class: 'bio-concrete-note', text: '没有可查询的验算结果；运行验算后重新查询。' }),
        ]),
      )
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '筛选条件下没有控制项。放宽条件或清除筛选后重试。' }))
      return
    }
    const columns = [
      { key: 'member', label: '构件', value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '13%' },
      { key: 'role', label: '类型', value: (row) => (row.role === 'beam' ? '梁' : '柱'), sortable: false, width: '5%' },
      { key: 'section', label: '截面', value: (row) => row.section, sortable: false, width: '11%' },
      { key: 'material', label: '混凝土', value: (row) => row.material, sortable: false, width: '7%' },
      { key: 'rebar', label: '纵筋/箍筋', value: (row) => `${row.longitudinalGrade} / ${row.stirrupGrade}`, sortable: false, width: '11%' },
      { key: 'group', label: '编组', value: (row) => row.group, sortable: false, width: '8%' },
      {
        key: 'station',
        label: `控制站(${lengthUnit()})`,
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => (typeof row.station === 'number' ? row.station : null),
        width: '7%',
      },
      { key: 'combination', label: '组合', value: (row) => row.combination ?? '—', sortable: false, width: '8%' },
      { key: 'check', label: '控制判据', value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '11%' },
      { key: 'provision', label: '条文', value: (row) => row.provision ?? '—', sortable: false, width: '8%' },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '6%',
      },
      { key: 'bars', label: '推荐纵筋', value: (row) => row.longitudinalNote ?? '—', sortable: false, width: '10%' },
      { key: 'stirrups', label: '推荐箍筋', value: (row) => row.stirrupNote ?? '—', sortable: false, width: '9%' },
      { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '5%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `governing-${row.memberId}`,
      ariaLabel: '混凝土控制项',
      tableId: 'concrete.governing',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-concrete-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderTable = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? '设置筛选项后点「查询」查看逐站结果表。' : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-concrete-empty', text: summaryLine(lastQuery) }))
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '筛选条件下没有逐站结果。' }))
      return
    }
    const columns = [
      { key: 'member', label: '构件', value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '10%' },
      {
        key: 'station',
        label: `站(${lengthUnit()})`,
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => row.station,
        width: '6%',
      },
      { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '8%' },
      {
        key: 'N',
        label: `N(${forceUnit()})`,
        value: (row) => formatNumber(forceValue(row.N), 1),
        numeric: true,
        sortValue: (row) => row.N,
        width: '8%',
      },
      {
        key: 'Mx',
        label: `Mx(${momentUnit()})`,
        value: (row) => formatNumber(momentValue(row.Mx), 1),
        numeric: true,
        sortValue: (row) => row.Mx,
        width: '8%',
      },
      {
        key: 'Vz',
        label: `Vz(${forceUnit()})`,
        value: (row) => formatNumber(forceValue(row.Vz), 1),
        numeric: true,
        sortValue: (row) => row.Vz,
        width: '7%',
      },
      { key: 'as', label: 'As(mm²)', value: (row) => formatAreaM2(row.asRequired), numeric: true, width: '7%' },
      { key: 'asTotal', label: 'As总(mm²)', value: (row) => formatAreaM2(row.asRequiredTotal), numeric: true, width: '8%' },
      { key: 'asv', label: 'Asv/s(mm²/m)', value: (row) => formatAsv(row.asvRequired), numeric: true, width: '8%' },
      { key: 'rho', label: 'ρ(%)', value: (row) => formatNumber(row.rho, 3), numeric: true, width: '6%' },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '6%',
      },
      { key: 'check', label: '控制判据', value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '11%' },
      { key: 'provision', label: '条文', value: (row) => row.provision ?? '—', sortable: false, width: '9%' },
      { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '5%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `station-${row.memberId}-${row.station}-${row.combination}`,
      ariaLabel: '混凝土逐站结果',
      tableId: 'concrete.station-results',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-concrete-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderStats = () => {
    if (!queried) {
      body.append(renderPrompt('设置筛选项后点「查询」查看 D/C 统计。'))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-concrete-empty', text: summaryLine(lastQuery) }))
      return
    }
    const stats = lastQuery.stats
    if (stats === null || stats === undefined) {
      body.append(el('div', { class: 'bio-concrete-empty', text: '当前查询没有统计数据。' }))
      return
    }
    if (stats.checkedCount === 0) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: '筛选结果里没有可统计的 D/C（可能全部未参与验算）。' }),
          el('div', { class: 'bio-concrete-note', text: `共 ${stats.count} 根构件，其中 0 根有有限 D/C。` }),
        ]),
      )
      return
    }
    const segmented = el('div', { class: 'bio-concrete-segmented', role: 'group', 'aria-label': 'D/C 统计图类型' })
    for (const type of ['scatter', 'bar', 'histogram']) {
      const button = el('button', {
        class: chartType === type ? 'is-active' : '',
        type: 'button',
        text: CHART_LABELS[type] ?? type,
        'aria-pressed': chartType === type ? 'true' : 'false',
      })
      button.addEventListener('click', () => {
        chartType = normalizeChartType(type)
        render()
      })
      segmented.append(button)
    }
    const cards = el('div', { class: 'bio-concrete-stat-cards' })
    for (const card of statCards(stats)) {
      cards.append(
        el('div', { class: 'bio-concrete-stat-card' }, [
          el('b', { text: card.value }),
          el('span', { text: card.label }),
        ]),
      )
    }
    body.append(
      el('div', { class: 'bio-concrete-stats' }, [
        segmented,
        cards,
        chartElement(stats, chartType),
        el('div', {
          class: 'bio-concrete-note',
          text:
            `统计口径：每根构件一个包络 D/C（与 D/C 云图一致）；超限按 D/C > 1 计。` +
            (stats.pointsTruncated === true ? '散点/柱状图只画前 2000 个点，统计数字覆盖全部。' : ''),
        }),
      ]),
    )
  }

  const renderSystem = () => {
    if (systemQuery === null) {
      const retry = el('button', { class: 'bio-concrete-btn', type: 'button', text: '重试' })
      retry.addEventListener('click', () => {
        applied = { ...draft }
        void runQuery(0)
      })
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: loading ? '读取中…' : error !== '' ? '体系/限制信息读取失败，请重试。' : '切换页签后载入体系/限制信息。' }),
          ...(loading ? [] : [retry]),
        ]),
      )
      return
    }
    const result = systemQuery
    if (result.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: summaryLine(result) }),
          el('div', { class: 'bio-concrete-note', text: '没有可用的验算结果，无法列出体系级检查。' }),
        ]),
      )
      return
    }
    // 无结果构件与"部分组合/判据被跳过"必须在"体系/限制"里也一眼可见：
    // 梁双向受力、柱双向受剪被跳过不是"全部通过"，不能只藏在下方的跳过清单里。
    const summary = result.summary
    const noResult = noResultMemberTotalOf(summary)
    const reasons = skipReasonEntriesOf(summary)
    if ((noResult !== null && noResult > 0) || reasons.length > 0) {
      body.append(el('h4', { text: '未得到验算结果 / 被跳过的组合与判据' }))
      if (noResult !== null && noResult > 0) {
        const skippedCount =
          typeof summary.skippedMemberCount === 'number' ? summary.skippedMemberCount : '—'
        const noResultCount =
          typeof summary.noResultMemberCount === 'number' ? summary.noResultMemberCount : '—'
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: `共 ${noResult} 根构件没有得到结果：整根跳过 ${skippedCount} 根，有结果但无可用判据 ${noResultCount} 根。`,
          }),
        )
      }
      if (reasons.length === 0) {
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: '没有可分类的原因；请查看下方跳过清单或用「控制项」页签按「跳过」筛选、逐构件看明细。',
          }),
        )
      }
      for (const item of reasons) {
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: `${item.label}：${item.memberCount} 根${item.reason ? `（${item.reason}）` : ''}`,
          }),
        )
      }
    }
    body.append(el('h4', { text: '体系级 / 超范围项（不参与构件 D/C）' }))
    for (const check of result.systemChecks ?? []) {
      body.append(
        el('div', { class: 'bio-concrete-note', style: 'margin-bottom:var(--bio-space-2)' }, [
          el('div', {}, [
            chip(statusLabel(check.status), check.status === 'fail' ? 'error' : check.status === 'skipped' ? 'muted' : 'ok'),
            ` ${check.label}（${check.provision}）`,
          ]),
          el('div', { text: check.reason ?? '' }),
        ]),
      )
    }
    if ((result.skippedMembers ?? []).length > 0) {
      body.append(el('h4', { text: '整根跳过的构件' }))
      for (const skipped of result.skippedMembers) {
        body.append(el('div', { class: 'bio-concrete-note', text: `#${skipped.memberId} ${skipped.name}：${skipped.reason}` }))
      }
    }
    body.append(el('h4', { text: '依据与限制' }))
    for (const note of result.notes ?? []) {
      body.append(el('div', { class: 'bio-concrete-note', text: `• ${note}` }))
    }
  }

  const render = () => {
    if (disposed) return
    renderHead()
    renderTabs()
    destroyActiveTable()
    body.replaceChildren()
    if (error !== '') body.append(el('div', { class: 'bio-concrete-error', text: error }))
    if (tab === 'system') {
      if (systemQuery === null && !loading && !systemAttempted) {
        applied = { ...draft }
        void runQuery(0)
      }
      renderSystem()
      return
    }
    body.append(renderToolbar())
    if (tab === 'governing') renderGoverning()
    else if (tab === 'table') renderTable()
    else renderStats()
  }

  const onChanged = () => {
    void loadMeta().then(() => {
      if (queried && tab !== 'system') void runQuery(0)
      if (tab === 'system' && systemQuery !== null) void runQuery(0)
    })
  }
  const offUnits = subscribeUnitSystem(() => {
    if (meta !== null) render()
  })
  window.addEventListener(CONCRETE_CHANGED_EVENT, onChanged)
  window.addEventListener('bio:struct-solved', onChanged)
  window.addEventListener('bio:struct-set-case', onChanged)
  window.addEventListener('bio:struct-results-cleared', onChanged)
  window.addEventListener('bio:document-replaced', onChanged)
  window.addEventListener('bio:document-opened', onChanged)
  window.addEventListener('bio:struct-workbench-opened', onChanged)
  render()
  void loadMeta()

  return {
    root,
    tab() {
      return tab
    },
    setTab(next) {
      if (!CONCRETE_RESULT_TABS.includes(next) || next === tab) return false
      tab = next
      if (tab === 'system' && systemQuery === null && !systemAttempted) {
        applied = { ...draft }
        void runQuery(0)
        return true
      }
      if (tab !== 'system' && queried) void runQuery(0)
      else render()
      return true
    },
    reload: loadMeta,
    dispose() {
      if (disposed) return
      disposed = true
      offUnits()
      destroyActiveTable()
      window.removeEventListener(CONCRETE_CHANGED_EVENT, onChanged)
      window.removeEventListener('bio:struct-solved', onChanged)
      window.removeEventListener('bio:struct-set-case', onChanged)
      window.removeEventListener('bio:struct-results-cleared', onChanged)
      window.removeEventListener('bio:document-replaced', onChanged)
      window.removeEventListener('bio:document-opened', onChanged)
      window.removeEventListener('bio:struct-workbench-opened', onChanged)
      root.remove()
    },
  }
}

/* ─────────────────────── 构件计算过程对话框 ─────────────────────── */

export async function openMemberDetailDialog(api, memberId) {
  let detail = null
  let failure = ''
  try {
    const response = await concreteApi.detail(memberId)
    detail = response.detail ?? null
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const content = el('div', { class: 'bio-concrete-detail' })
  if (detail === null) {
    content.append(el('div', { class: 'bio-concrete-error', text: `构件 #${memberId} 计算过程读取失败：${failure}` }))
    const dialog = openDialog(api, { title: `构件 #${memberId} 计算过程`, content, size: 'wide' })
    addButton(api, dialog.footer, '关闭', () => dialog.close(), { primary: true })
    return dialog
  }
  const design = detail.design
  const member = detail.member
  // 计算过程页签的清理句柄：对话框 onClose 在 block 外执行，必须先声明。
  let offDetailUnits = null
  let flowHandle = null
  let destroyDetailTable = () => {}

  content.append(el('div', { class: 'bio-concrete-note', text: `#${memberId} · ${detail.documentName}` }))

  const governingHost = el('div')
  const renderGoverningSummary = () => {
    governingHost.replaceChildren()
    if (governing === null) return
    governingHost.append(
      el('div', { class: 'bio-concrete-detail-grid' }, [
        kv('控制站', `${formatNumber(lengthValue(governing.station), 2)} ${lengthUnit()}（ratio ${formatNumber(governing.ratio, 3)}）`),
        kv('控制组合', governing.combination),
        kv('控制判据', governing.checkLabel),
        kv('条文', governing.provision),
        kv('D/C', formatDc(governing.dc)),
        kv('地震 / γRE', `${governing.seismic === true ? '是' : '否'} / ${formatNumber(governing.gammaRE, 2)}`),
        kv('需求 demand', displayValue(governing.demand)),
        kv('能力 capacity', displayValue(governing.capacity)),
      ]),
    )
  }
  const governing = member === null ? null : member.governing
  if (detail.resultReady !== true) {
    content.append(
      el('div', { class: 'bio-concrete-note', text: '还没有可用的验算结果：设计输入/截面材料长度仍可查看，但判据与 D/C 需要先运行验算。' }),
    )
  } else if (member === null) {
    content.append(
      el('div', { class: 'bio-concrete-note', text: detail.skipped === null ? '该构件没有验算结果。' : `未参与验算：${detail.skipped.reason}` }),
    )
  } else {
    content.append(el('h4', { text: '控制项' }))
    if (governing === null) {
      content.append(el('div', { class: 'bio-concrete-note', text: '该构件没有可用判据（数据不足），无法给出 D/C 与计算步骤。' }))
    } else {
      renderGoverningSummary()
      content.append(governingHost)
    }
  }

  content.append(el('h4', { text: '计算过程' }))
  const detailTabs = el('div', { class: 'bio-concrete-segmented bio-concrete-detail-tabs', role: 'tablist', 'aria-label': '计算过程视图' })
  const pane = el('div', { class: 'bio-concrete-detail-pane' })
  const flowSummary = el('div', { class: 'bio-concrete-note bio-concrete-flow-summary', text: '点击流程图节点查看条件、条文与状态。' })
  let detailTab = 'flow'
  let activeDetailTable = null
  destroyDetailTable = () => {
    if (activeDetailTable === null) return
    try {
      activeDetailTable.destroy?.()
    } catch {
      // 宿主表已释放：不能挡住页签切换。
    }
    activeDetailTable = null
  }
  content.append(detailTabs, pane)

  /** 设计输入：三层继承快照（默认 / 设计组 / 构件覆盖 / 生效 + 来源）。 */
  const renderDesignInput = () => {
    if (design === null || !Array.isArray(design.fields) || design.fields.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '设计参数不可用（sidecar 读取失败）。' }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table bio-concrete-detail-input-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '字段' }),
          el('th', { text: '来源' }),
          el('th', { text: '默认' }),
          el('th', { text: '设计组' }),
          el('th', { text: '构件覆盖' }),
          el('th', { text: '生效' }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const field of design.fields) {
      body.append(
        el('tr', {}, [
          el('td', { text: field.label }),
          el('td', { text: designSourceLabel(field.source) }),
          el('td', { text: displayValue(field.defaultValue) }),
          el('td', { text: field.groupValue === undefined ? '—' : displayValue(field.groupValue) }),
          el('td', { text: field.overrideValue === undefined ? '—' : displayValue(field.overrideValue) }),
          el('td', { class: 'num', text: displayValue(field.effectiveValue) }),
        ]),
      )
    }
    table.append(body)
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text: `三层继承（构件覆盖 > 设计组 > 首选项）后的生效参数；构件 #${memberId}${design.groupName === undefined ? '' : ` · 设计组「${design.groupName}」`}。`,
      }),
      table,
    )
  }

  /** 截面 / 材料 / 长度（混凝土含配筋）：有验算结果用结果构件，否则退回输入摘要。 */
  const renderSection = () => {
    if (member !== null) {
      const info = el('div', { class: 'bio-concrete-detail-grid' })
      const pairs = [
        ['类型', member.role === 'beam' ? '梁' : '柱'],
        ['截面', member.sectionLabel],
        ['b×h', `${formatNumber(member.b, 3)} × ${formatNumber(member.h, 3)} m`],
        ['h0', `${formatNumber(member.h0, 3)} m`],
        ['as / 保护层', `${formatNumber(member.asMm * 1000, 0)} mm / ${formatNumber(member.coverMm, 0)} mm`],
        ['混凝土', member.concreteGrade],
        ['fc / ft', `${formatNumber(member.fc * stressFactor(), 2)} / ${formatNumber(member.ft * stressFactor(), 2)} ${stressUnit()}`],
        ['纵筋', `${member.longitudinalGrade}（fy ${formatNumber(member.fy * stressFactor(), 0)} ${stressUnit()}）`],
        ['箍筋', `${member.stirrupGrade}（fyv ${formatNumber(member.fyv * stressFactor(), 0)} ${stressUnit()}）`],
        ['抗震等级', member.seismicGrade],
        ['ρmin / ρmax', `${formatNumber(member.rhoMin, 3)} / ${formatNumber(member.rhoMax, 3)} %`],
        ['推荐纵筋', member.longitudinalBars?.note ?? '—'],
        ['推荐箍筋', member.stirrups?.note ?? '—'],
        ['长度', `${formatNumber(lengthValue(detail.memberSummary?.length), 3)} ${lengthUnit()}`],
      ]
      for (const [label, value] of pairs) {
        info.append(el('div', { class: 'bio-concrete-detail-kv' }, [el('span', { text: label }), el('span', { text: String(value) })]))
      }
      pane.append(info)
      if (member.warnings.length > 0) {
        pane.append(el('div', { class: 'bio-concrete-note', text: `提示：${member.warnings.join('；')}` }))
      }
      return
    }
    const summary = detail.memberSummary ?? null
    if (summary === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '该构件不在当前文档里，无法给出截面/材料/长度。' }))
      return
    }
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text: '该构件尚未产生验算结果：以下为文档输入侧的截面/材料/长度与解析后的 b/h；fc/fy/配筋等验算量需先运行验算。',
      }),
      el('div', { class: 'bio-concrete-detail-grid' }, [
        kv('构件', `#${summary.id} ${summary.name}`),
        kv('类型', summary.kind),
        kv('文档截面', summary.sectionName ?? '—'),
        kv('材料', summary.materialName ?? '—'),
        kv('长度', `${formatNumber(lengthValue(summary.length), 3)} ${lengthUnit()}`),
        kv('b / h', `${formatNumber(design?.b, 3)} / ${formatNumber(design?.h, 3)} m`),
        kv('as / 保护层', `${formatNumber(design?.asMm, 0)} mm / ${formatNumber(design?.coverMm, 0)} mm`),
        kv('设计组', design?.groupName ?? '—'),
      ]),
    )
  }

  /** 验算采用的内力行（站×组合；控制站/控制组合行高亮）。 */
  const forceRows = () => {
    const rows = []
    if (member === null) return rows
    for (const station of member.stations ?? []) {
      for (const combination of station.combinations ?? []) {
        rows.push({
          station: station.station,
          combination: combination.combination,
          N: combination.N,
          Mx: combination.Mx,
          My: combination.My,
          Vy: combination.Vy,
          Vz: combination.Vz,
        })
      }
    }
    return rows
  }
  const isGoverningForce = (row) =>
    governing !== null &&
    Math.abs(row.station - governing.station) < 1e-6 &&
    row.combination === governing.combination
  const forceCellClass = (_value, row) => (isGoverningForce(row) ? 'is-governing' : '')

  const renderForceTable = () => {
    if (member === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '该构件没有验算结果，无法给出用于验算的站/组合内力（不伪造内力）。' }))
      return
    }
    const rows = forceRows()
    if (rows.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '验算结果里没有该构件的站/组合内力数据（不伪造内力）。' }))
      return
    }
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text:
          '下表为该构件各站×组合用于验算的内力（SI 换算到当前单位）；' +
          '高亮行是控制组合/控制站。',
      }),
    )
    const columns = [
      { key: 'station', label: `站(${lengthUnit()})`, value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '9%', cellClassName: forceCellClass },
      { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '15%', cellClassName: forceCellClass },
      { key: 'N', label: `N(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.N), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'Mx', label: `Mx(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.Mx), 3), numeric: true, width: '13%', cellClassName: forceCellClass },
      { key: 'My', label: `My(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.My), 3), numeric: true, width: '13%', cellClassName: forceCellClass },
      { key: 'Vy', label: `Vy(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vy), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'Vz', label: `Vz(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vz), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'role', label: '控制行', value: (row) => (isGoverningForce(row) ? '★ 控制' : ''), sortable: false, width: '11%', cellClassName: forceCellClass },
    ]
    activeDetailTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row, index) => `force-${index}`,
      ariaLabel: `构件 ${memberId} 验算采用的内力`,
      tableId: 'concrete.member-detail-forces',
      virtualize: true,
      rowHeight: 24,
      fallbackViewportHeight: 300,
      doc: content.ownerDocument,
    })
    activeDetailTable.element.classList.add('bio-concrete-fill-table')
    pane.append(activeDetailTable.element)
    if (rows.length > 800) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '内力记录较多：只展示前 800 行（单构件通常远小于此）。' }))
    }
  }

  /**
   * 判据需求/能力的显示单位：后端给 `mm²` / `m²/m` / `N` / `-`；
   * 力随 UI 单位系统换算；无量纲/未知单位显示 `—`，不猜。
   */
  const checkUnitText = (unit) => {
    if (unit === 'N') return forceUnit()
    if (unit === 'Pa') return stressUnit()
    if (unit === 'm²/m') return 'mm²/m'
    if (unit === 'mm²' || unit === '%') return unit
    if (unit === '1' || unit === '-' || unit === '' || unit === null || unit === undefined) return '—'
    return unit
  }
  const checkValueText = (value, unit) => {
    if (value === null || value === undefined) return '—'
    if (typeof value !== 'number' || !Number.isFinite(value)) return displayValue(value)
    if (unit === 'N') return formatNumber(value * forceFactor(), 3)
    if (unit === 'Pa') return formatNumber(value * stressFactor(), 4)
    if (unit === 'm²/m') return formatNumber(value * 1e6, 1)
    return formatNumber(value, 4)
  }

  const renderChecksTable = () => {
    if (member === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '该构件没有验算结果，无法列出判据明细（不伪造判据）。' }))
      return
    }
    const rows = flattenCheckRows(member)
    if (rows.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '验算结果里没有该构件的站/组合/判据数据。' }))
      return
    }
    const unitTexts = [...new Set(rows.map((row) => checkUnitText(row.unit)))]
    const knownUnits = unitTexts.filter((text) => text !== '—')
    const headerUnit = unitTexts.length === 1 && knownUnits.length === 1 ? knownUnits[0] : ''
    const demandLabel = headerUnit === '' ? '需求（单位见行）' : `需求 (${headerUnit})`
    const capacityLabel = headerUnit === '' ? '能力（单位见行）' : `能力 (${headerUnit})`
    const columns = [
      { key: 'station', label: `站(${lengthUnit()})`, value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '6%' },
      { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '8%' },
      { key: 'check', label: '判据', value: (row) => row.label, sortable: false, width: '16%' },
      { key: 'provision', label: '条文', value: (row) => row.provision, sortable: false, width: '12%' },
      { key: 'demand', label: demandLabel, value: (row) => checkValueText(row.demand, row.unit), numeric: true, width: '9%' },
      { key: 'capacity', label: capacityLabel, value: (row) => checkValueText(row.capacity, row.unit), numeric: true, width: '9%' },
      { key: 'unit', label: '单位', value: (row) => checkUnitText(row.unit), sortable: false, width: '6%' },
      { key: 'dc', label: 'D/C', value: (row) => formatDc(row.dc), numeric: true, width: '6%' },
      { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
      { key: 'inputs', label: '输入快照', value: (row) => compactJson(row.inputs), sortable: false, width: '22%' },
    ]
    activeDetailTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (_row, index) => `check-${index}`,
      ariaLabel: `构件 ${memberId} 各判据计算过程`,
      tableId: 'concrete.member-detail',
      virtualize: true,
      rowHeight: 24,
      fallbackViewportHeight: 300,
      doc: content.ownerDocument,
    })
    activeDetailTable.element.classList.add('bio-concrete-fill-table')
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text:
          '需求/能力按「单位」列换算：力随当前单位系统；无量纲比值/未知单位显示「—」。' +
          'D/C 只作比较，不代替规范条文。',
      }),
      activeDetailTable.element,
    )
    if (rows.length > 800) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '判据记录较多：只展示前 800 行（单构件通常远小于此）。' }))
    }
  }

  const renderFlow = () => {
    const flow = detail.flow
    if (flow === null || flow === undefined || !Array.isArray(flow.nodes) || flow.nodes.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '没有可用的验算流程图数据（结果里缺少判据/路径）；不伪造流程。' }))
      return
    }
    const flowBox = el('div', { class: 'bio-design-flow' })
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text:
          `完整验算流程：高亮 = 该构件控制组合/控制站实际路径，灰显 = 未走/跳过/不适用分支。` +
          ` 实际路径 ${flow.path?.length ?? 0} 个节点，全部 ${flow.nodes.length} 个节点。`,
      }),
      flowBox,
      flowSummary,
    )
    flowHandle = renderDesignFlow(flowBox, flow, {
      doc: content.ownerDocument,
      onNodeClick: (node) => showFlowNode(node),
    })
    if (flowHandle === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: '当前宿主无法绘制 SVG 流程图。' }))
    }
  }

  const showFlowNode = (node) => {
    const status = node.status === 'pass' ? '通过' : node.status === 'fail' ? '失败' : node.status === 'skipped' ? '跳过' : node.status === 'not-run' ? '未走' : node.status === 'not-applicable' ? '不适用' : '—'
    const lines = [`${node.label}（${status}）`]
    if (typeof node.condition === 'string' && node.condition !== '') lines.push(`条件：${node.condition}`)
    if (typeof node.provision === 'string' && node.provision !== '') lines.push(`条文：${node.provision}`)
    if (typeof node.dc === 'number') lines.push(`D/C：${formatDc(node.dc)}`)
    if (typeof node.reason === 'string' && node.reason !== '') lines.push(`原因：${node.reason}`)
    if (typeof node.summary === 'string' && node.summary !== '') lines.push(node.summary)
    flowSummary.textContent = lines.join(' · ')
  }

  const renderDetailTab = () => {
    renderGoverningSummary()
    if (flowHandle !== null) {
      flowHandle.destroy?.()
      flowHandle = null
    }
    destroyDetailTable()
    pane.replaceChildren()
    detailTabs.replaceChildren()
    pane.classList.toggle('is-table', detailTab === 'forces' || detailTab === 'checks')
    for (const [id, label] of [
      ['input', '设计输入'],
      ['section', '截面/材料/长度'],
      ['flow', '验算流程图'],
      ['forces', '验算内力'],
      ['checks', '判据明细'],
    ]) {
      const button = el('button', {
        class: detailTab === id ? 'is-active' : '',
        type: 'button',
        text: label,
        role: 'tab',
        'aria-selected': detailTab === id ? 'true' : 'false',
      })
      button.addEventListener('click', () => {
        if (detailTab === id) return
        detailTab = id
        renderDetailTab()
      })
      detailTabs.append(button)
    }
    if (detailTab === 'input') renderDesignInput()
    else if (detailTab === 'section') renderSection()
    else if (detailTab === 'flow') renderFlow()
    else if (detailTab === 'forces') renderForceTable()
    else renderChecksTable()
  }
  renderDetailTab()
  offDetailUnits = subscribeUnitSystem(() => renderDetailTab())
  if ((member?.stations ?? []).length === 0 && member !== null) {
    content.append(el('div', { class: 'bio-concrete-note', text: '该构件有控制项但没有站级明细（结果不完整）。' }))
  }
  // 计算过程是「宽表 + 长内容」：宽度用 wide(720)，表格在 body 内横向滚动；
  // 高度不写死，内容长时由 body 滚动（规范 §4.4 的 auto 高度口径）。
  const dialog = openDialog(api, {
    title: `构件 #${memberId} 计算过程`,
    content,
    size: 'wide',
    onClose: () => {
      if (typeof offDetailUnits === 'function') offDetailUnits()
      offDetailUnits = null
      if (flowHandle !== null) flowHandle.destroy?.()
      destroyDetailTable()
    },
  })
  addButton(api, dialog.footer, '关闭', () => dialog.close(), { primary: true })
  return dialog
}

function flattenCheckRows(member) {
  const rows = []
  for (const station of member.stations ?? []) {
    for (const combination of station.combinations ?? []) {
      for (const check of combination.checks ?? []) {
        rows.push({
          station: station.station,
          combination: combination.combination,
          id: check.id,
          label: check.label,
          provision: check.provision,
          status: check.status,
          dc: check.dc,
          demand: check.demand,
          capacity: check.capacity,
          unit: check.unit,
          inputs: check.inputs,
          reason: check.reason,
        })
        if (rows.length >= 800) return rows
      }
    }
  }
  return rows
}

/* ───────────────────────────── 小工具 ───────────────────────────── */

function emptyFilters() {
  return { memberScope: 'all', material: '', section: '', group: '', status: '', combination: '', query: '' }
}

function optionsOf(values, label) {
  const list = Array.isArray(values) ? values : []
  return [['', label], ...list.map((value) => [value, value])]
}

function selectField(label, options, value, onChange) {
  const select = el(
    'select',
    { class: 'bio-concrete-select', 'aria-label': label },
    options.map(([optionValue, optionLabel]) =>
      el('option', { value: optionValue, text: optionLabel, selected: String(value) === optionValue }),
    ),
  )
  select.addEventListener('change', () => onChange(select.value))
  return select
}

function labeled(label, control) {
  return el('label', { class: 'bio-concrete-filter' }, [
    el('span', { class: 'bio-concrete-filter-label', text: label }),
    control,
  ])
}

function kv(label, value) {
  return el('div', { class: 'bio-concrete-detail-kv' }, [
    el('span', { text: label }),
    el('span', { text: String(value) }),
  ])
}

function displayValue(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return formatNumber(value, 4)
  if (typeof value === 'object') {
    const text = JSON.stringify(value)
    return text.length > 80 ? `${text.slice(0, 77)}…` : text
  }
  return String(value)
}

function compactJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') return '—'
  const entries = Object.entries(value)
  if (entries.length === 0) return '—'
  const text = entries
    .slice(0, 6)
    .map(([key, entry]) => `${key}=${typeof entry === 'number' ? formatNumber(entry, 4) : String(entry)}`)
    .join('，')
  return entries.length > 6 ? `${text}…` : text
}

function chartElement(stats, chartType) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'bio-concrete-chart')
  svg.setAttribute('viewBox', '0 0 720 280')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', `D/C ${CHART_LABELS[chartType] ?? chartType}`)
  const width = 720
  const height = 280
  const padding = 36
  const plotHeight = height - padding * 2
  const plotWidth = width - padding * 2
  const axisMax = axisMaxOf(stats)
  const add = (tag, attributes, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
    if (text !== undefined) node.textContent = text
    svg.append(node)
    return node
  }
  add('line', { class: 'bio-concrete-chart-axis', x1: padding, y1: padding, x2: padding, y2: padding + plotHeight })
  add('line', { class: 'bio-concrete-chart-axis', x1: padding, y1: padding + plotHeight, x2: padding + plotWidth, y2: padding + plotHeight })
  const ticks = [0, 0.25, 0.5, 0.75, 1, axisMax].filter((value, index, list) => value <= axisMax && list.indexOf(value) === index)
  for (const value of ticks) {
    const y = padding + plotHeight * (1 - value / axisMax)
    add('line', { class: 'bio-concrete-chart-axis', x1: padding, y1: y, x2: padding + plotWidth, y2: y, opacity: 0.25 })
    add('text', { x: 4, y: y + 3 }, value.toFixed(2))
  }
  if (axisMax >= 1) {
    const limitY = padding + plotHeight * (1 - 1 / axisMax)
    add('line', { class: 'bio-concrete-chart-limit', x1: padding, y1: limitY, x2: padding + plotWidth, y2: limitY })
    add('text', { x: padding + plotWidth - 52, y: limitY - 4 }, 'D/C = 1.0')
  }
  if (chartType === 'scatter') {
    const geometry = scatterPoints(stats.points, { width, height, padding })
    for (const point of geometry.points) {
      const tone = point.status === 'skipped' ? 'is-muted' : `is-${dcTone(point.dc)}`
      const circle = add('circle', { class: `bio-concrete-chart-point ${tone}`, cx: point.x, cy: point.y, r: 3 })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${point.memberId} ${point.name}　D/C ${formatDc(point.dc)}`
      circle.append(title)
    }
  } else if (chartType === 'bar') {
    const geometry = barRects(stats.points, { width, height, padding })
    for (const bar of geometry.bars) {
      const tone = bar.status === 'skipped' ? 'is-muted' : `is-${dcTone(bar.dc)}`
      const rect = add('rect', { class: `bio-concrete-chart-bar ${tone}`, x: bar.x, y: bar.y, width: bar.width, height: bar.height })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${bar.memberId} ${bar.name}　D/C ${formatDc(bar.dc)}`
      rect.append(title)
    }
  } else {
    const geometry = histogramBars(stats.histogram, { width, height, padding })
    for (const bin of geometry.bars) {
      // 直方图按桶的代表值（上界优先，最后一桶取起点+0.2）着色，
      // 让分布柱与 0–1 色条读法一致（不再用蓝色 accent）。
      const binValue = bin.to === null ? (bin.from ?? 0) + 0.2 : (bin.from + bin.to) / 2
      const rect = add('rect', { class: `bio-concrete-chart-bin is-${dcTone(binValue)}`, x: bin.x, y: bin.y, width: bin.width, height: bin.height })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `${bin.from}–${bin.to === null ? '∞' : bin.to}：${bin.count} 根`
      rect.append(title)
      if (bin.count > 0) {
        add('text', { x: bin.x + bin.width / 2 - 6, y: Math.max(padding + 10, bin.y - 3) }, String(bin.count))
      }
      add('text', { x: bin.x + bin.width / 2 - 12, y: padding + plotHeight + 12 }, bin.to === null ? '∞' : bin.to.toFixed(1))
    }
  }
  return svg
}

/** 打开「混凝土设计结果」对话框（默认控制项；点「查询」才取数）。 */
export function openConcreteResultsDialog(api, options = {}) {
  ensureStyles(api)
  const view = createConcreteResultsView(api)
  const dialog = openDialog(api, {
    title: '混凝土设计结果',
    content: view.root,
    size: 'xwide',
    // 宽度只取规范档位 xwide(900)，不再写死 1280 宽度：11 列结果表在
    // 900px 内由共享 Table 自适应/横向滚动，宽表不靠"默认更宽"解决。
    //
    // 高度按规范默认 **auto**：短页签（如控制项只有几行）窗口包住内容，
    // 不留下大片空白；长页签由宿主 max-height:88vh 夹住、body 内滚动。
    // 这是有意的取舍：切页签时窗口高度会变（已知限制），换来"短内容不
    // 半屏空白 + 不为结果对话框保留一个写死高度例外"。
    // 不再传 height；若将来确实必须定高，按规范 §4.4 在报告里登记例外。
    onClose: () => view.dispose(),
  })
  if (options.tab !== undefined) view.setTab(options.tab)
  addButton(api, dialog.footer, '关闭', () => dialog.close(), { primary: true })
  return dialog
}
