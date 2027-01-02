/**
 * 「混凝土设计结果」对话框（P308 起不注册右栏面板，P333 改为**按需查询**）。
 *
 * 页签：控制项 / 结果表 / D/C 统计 / 体系·限制 / 导出报告。D/C 云图页签已移除
 * （入口只在「混凝土」Ribbon），运行验算成功后自动切三维云图。
 *
 * 打开对话框只拉 `/api/concrete/query?view=filters`（候选值 + 构件数，不含
 * 结果行）；用户选六维筛选并点「查询」后才按页取数（默认 200，上限 500）。
 *
 * 数据来自 `/api/concrete/*`（服务端权威）。运行验算只由用户点 Ribbon 触发。
 */

import { t } from './i18n.js'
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
import { concreteFieldLabel, designSourceLabel, seismicGradeLabel } from './messages.js'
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
import { addButton, el, ensureStyles, focusOpenDialog, openDialog } from './ui.js'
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

/** 页签白名单（P333 移除 cloud；导出报告并入此对话框）。 */
export const CONCRETE_RESULT_TABS = Object.freeze(['governing', 'table', 'stats', 'system', 'export'])

const PAGE_SIZE = 200

/** 稳定 id：结果窗口与计算过程窗口都按功能/构件记忆位置并做单实例。 */
const RESULTS_DIALOG_ID = 'bio-concrete.results'
const memberDetailDialogId = (memberId) => `bio-concrete.member-detail.${memberId}`
const STATUS_LABELS = Object.freeze({
  get pass() {
    return t('concrete.ui.pass')
  },
  get fail() {
    return t('concrete.ui.fail')
  },
  get skipped() {
    return t('concrete.ui.skipped')
  },
})

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-concrete-chip ${tone}`, text })
}

function toneOf(row) {
  if (row.status === 'skipped') return 'muted'
  if (row.status === 'fail') return 'error'
  return dcTone(row.dc)
}

function summaryLine(meta) {
  if (meta === null) return t('concrete.ui.loading')
  if (meta.resultReady !== true) {
    return meta.resultStale === true
      ? t('concrete.ui.the-previous-check-result-is-stale-document-analysis-or-design')
      : t('concrete.ui.not-checked-yet-solve-the-model-on-the-analysis-tab-first-then-click')
  }
  const summary = meta.summary
  if (summary === null || typeof summary !== 'object') return t('concrete.ui.count-members-2', { count: meta.memberCount ?? '—' })
  return summaryTextOfSummary(summary)
}

/** 运行验算：进度对话框 + 成功/失败 toast + 自动三维 D/C 云图。 */
export async function runConcreteDesign(api, options = {}) {
  const { memberCount = null, progress: withProgress = true, ...runOptions } = options
  const progress = withProgress === true ? createRunProgressDialog(api, { memberCount }) : null
  try {
    const response = await concreteApi.run(runOptions)
    const message = t('concrete.ui.concrete-design-check-finished-summary', { summary: summaryText(response.result) })
    const summary = response.result?.summary
    const needsAttention =
      (typeof summary?.failCount === 'number' && summary.failCount > 0) ||
      (noResultMemberTotalOf(summary) ?? 0) > 0 ||
      skipReasonEntriesOf(summary).length > 0
    const tone = needsAttention ? 'warn' : 'info'
    window.dispatchEvent(new CustomEvent(CONCRETE_CHANGED_EVENT, { detail: { source: 'run' } }))
    // 无结果构件（如梁双向受力被跳过）也要走 warn，不能被"成功"
    // 的绿色提示盖成"全部通过"。
    if (progress !== null) progress.success(message, tone)
    else api.notify?.(message, tone)
    // 先等 provider 把新结果刷进缓存，否则切过去会闪一条"暂无结果"。
    await waitForCloudReady(api, CONCRETE_DC_PROVIDER_ID)
    const switched = switchToCloudView(api, CONCRETE_DC_PROVIDER_ID)
    if (!switched) {
      api.notify?.(
        t('concrete.ui.the-check-finished-but-this-host-does-not-support-the-3d-d-c-cloud'),
        'warn',
      )
    }
    return { ok: true, result: response.result, cloud: switched }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const message = t('concrete.ui.concrete-design-check-failed-detail', { detail: detail })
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
  let exportError = ''
  /** 平台错误条上报器；为空时（旧宿主）错误仍显示在正文，保持回退行为。 */
  let reportError = null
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
      error = meta?.issues?.length ? t('concrete.ui.sidecar-validation-issues-issues', { issues: meta.issues.join(t('concrete.ui.list-separator')) }) : ''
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
        el('div', { style: 'font-weight:600', text: t('concrete.ui.concrete-design-gb-50010-2010-gb-55008-2021') }),
        el('div', { class: 'bio-concrete-note', text: summaryLine(meta) }),
      ]),
    )
  }

  const renderTabs = () => {
    tabs.replaceChildren()
    for (const [id, label] of [
      ['governing', t('concrete.ui.governing-items')],
      ['table', t('concrete.ui.result-table')],
      ['stats', t('concrete.ui.d-c-statistics')],
      ['system', t('concrete.ui.system-limits')],
      ['export', t('concrete.ui.export-report')],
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
        } else if (tab === 'export') {
          render()
          return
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
    const scope = selectField(t('concrete.ui.member-scope'), [
      ['all', t('concrete.ui.all-members')],
      ['selected', t('concrete.ui.selected-members-count', { count: selectionMembers().length })],
    ], draft.memberScope, (value) => {
      draft = { ...draft, memberScope: value }
    })
    const material = selectField(t('concrete.ui.material'), optionsOf(facets.materials, t('concrete.ui.all-materials')), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField(t('concrete.ui.section'), optionsOf(facets.sections, t('concrete.ui.all-sections')), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField(t('concrete.ui.model-group'), optionsOf(facets.groups, t('concrete.ui.all-model-groups')), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    // 状态三态始终全部列出：候选值只反映"当前结果里出现过的状态"时，
    // 用户就永远无法用状态筛出 0 行（例如想确认有没有失败构件）。
    const status = selectField(
      t('concrete.ui.status'),
      [['', t('concrete.ui.all-statuses')], ['pass', STATUS_LABELS.pass], ['fail', STATUS_LABELS.fail], ['skipped', STATUS_LABELS.skipped]],
      draft.status,
      (value) => {
        draft = { ...draft, status: value }
      },
    )
    const combination = selectField(t('concrete.ui.combination'), optionsOf(facets.combinations, t('concrete.ui.all-combinations')), draft.combination, (value) => {
      draft = { ...draft, combination: value }
    })
    const query = el('input', {
      class: 'bio-concrete-input',
      type: 'search',
      placeholder: t('concrete.ui.search-members-checks-provisions'),
      value: draft.query,
      'aria-label': t('concrete.ui.search-members-checks-provisions-2'),
    })
    query.addEventListener('input', () => {
      draft = { ...draft, query: query.value }
    })
    query.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      applyAndQuery()
    })
    const run = el('button', { class: 'bio-concrete-btn primary', type: 'button', text: loading ? t('concrete.ui.querying') : t('concrete.ui.query') })
    if (loading) run.disabled = true
    run.addEventListener('click', () => applyAndQuery())
    const clear = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.clear-filters') })
    clear.addEventListener('click', () => {
      draft = emptyFilters()
      applied = emptyFilters()
      systemQuery = null
      systemAttempted = false
      if (queried) void runQuery(0)
      else render()
    })
    toolbar.append(
      labeled(t('concrete.ui.member-scope'), scope),
      labeled(t('concrete.ui.material'), material),
      labeled(t('concrete.ui.section'), section),
      labeled(t('concrete.ui.model-group'), group),
      labeled(t('concrete.ui.status'), status),
      labeled(t('concrete.ui.combination'), combination),
      labeled(t('concrete.ui.search'), query),
      run,
      clear,
    )
    if (draft.memberScope === 'selected' && selectionMembers().length === 0) {
      toolbar.append(
        el('div', { class: 'bio-concrete-note', style: 'flex-basis:100%', text: t('concrete.ui.no-member-is-selected-the-query-will-return-nothing-select-members-in') }),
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
      el('span', { text: t('concrete.ui.total-rows-showing-from-to', { total: total, from: shown === 0 ? 0 : offset + 1, to: offset + shown }) }),
    ])
    const previous = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.previous') })
    previous.disabled = offset <= 0 || loading
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - PAGE_SIZE))
    })
    const next = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.next') })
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
      el('div', { class: 'bio-concrete-note', text: t('concrete.ui.opening-the-results-dialog-does-not-load-members-governing-items') }),
    ])

  const renderGoverning = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? t('concrete.ui.set-filters-and-click-query-to-see-governing-items') : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: summaryLine(lastQuery) }),
          el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-check-result-to-query-run-the-design-check-and-query-again') }),
        ]),
      )
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.no-governing-items-match-the-filters-broaden-the-filters-or-clear') }))
      return
    }
    const columns = [
      { key: 'member', label: t('concrete.ui.member'), value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '13%' },
      { key: 'role', label: t('concrete.ui.type'), value: (row) => (row.role === 'beam' ? t('concrete.ui.beam') : t('concrete.ui.column')), sortable: false, width: '5%' },
      { key: 'section', label: t('concrete.ui.section'), value: (row) => row.section, sortable: false, width: '11%' },
      { key: 'material', label: t('concrete.ui.concrete'), value: (row) => row.material, sortable: false, width: '7%' },
      { key: 'rebar', label: t('concrete.ui.longitudinal-stirrup-bars'), value: (row) => `${row.longitudinalGrade} / ${row.stirrupGrade}`, sortable: false, width: '11%' },
      { key: 'group', label: t('concrete.ui.model-group'), value: (row) => row.group, sortable: false, width: '8%' },
      {
        key: 'station',
        label: t('concrete.ui.governing-station-unit', { unit: lengthUnit() }),
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => (typeof row.station === 'number' ? row.station : null),
        width: '7%',
      },
      { key: 'combination', label: t('concrete.ui.combination'), value: (row) => row.combination ?? '—', sortable: false, width: '8%' },
      { key: 'check', label: t('concrete.ui.governing-check'), value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '11%' },
      { key: 'provision', label: t('concrete.ui.provision'), value: (row) => row.provision ?? '—', sortable: false, width: '8%' },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '6%',
      },
      { key: 'bars', label: t('concrete.ui.recommended-longitudinal-bars'), value: (row) => row.longitudinalNote ?? '—', sortable: false, width: '10%' },
      { key: 'stirrups', label: t('concrete.ui.recommended-stirrups'), value: (row) => row.stirrupNote ?? '—', sortable: false, width: '9%' },
      { key: 'status', label: t('concrete.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '5%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `governing-${row.memberId}`,
      ariaLabel: t('concrete.ui.concrete-governing-items'),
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
      body.append(renderPrompt(meta?.resultReady === true ? t('concrete.ui.set-filters-and-click-query-to-see-the-per-station-result-table') : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-concrete-empty', text: summaryLine(lastQuery) }))
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.no-per-station-results-match-the-filters') }))
      return
    }
    const columns = [
      { key: 'member', label: t('concrete.ui.member'), value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '10%' },
      {
        key: 'station',
        label: t('concrete.ui.station-unit', { unit: lengthUnit() }),
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => row.station,
        width: '6%',
      },
      { key: 'combination', label: t('concrete.ui.combination'), value: (row) => row.combination, sortable: false, width: '8%' },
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
      { key: 'asTotal', label: t('concrete.ui.as-total-mm'), value: (row) => formatAreaM2(row.asRequiredTotal), numeric: true, width: '8%' },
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
      { key: 'check', label: t('concrete.ui.governing-check'), value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '11%' },
      { key: 'provision', label: t('concrete.ui.provision'), value: (row) => row.provision ?? '—', sortable: false, width: '9%' },
      { key: 'status', label: t('concrete.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '5%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `station-${row.memberId}-${row.station}-${row.combination}`,
      ariaLabel: t('concrete.ui.concrete-per-station-results'),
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
      body.append(renderPrompt(t('concrete.ui.set-filters-and-click-query-to-see-d-c-statistics')))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-concrete-empty', text: summaryLine(lastQuery) }))
      return
    }
    const stats = lastQuery.stats
    if (stats === null || stats === undefined) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.the-current-query-returned-no-statistics') }))
      return
    }
    if (stats.checkedCount === 0) {
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: t('concrete.ui.no-d-c-values-to-summarize-in-the-filtered-result-members-may-all-be') }),
          el('div', { class: 'bio-concrete-note', text: t('concrete.ui.count-members-in-total-0-with-a-finite-d-c', { count: stats.count }) }),
        ]),
      )
      return
    }
    const segmented = el('div', { class: 'bio-concrete-segmented', role: 'group', 'aria-label': t('concrete.ui.d-c-chart-type') })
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
            t('concrete.ui.statistics-scope-one-envelope-d-c-per-member-same-as-the-d-c-cloud') +
            (stats.pointsTruncated === true ? t('concrete.ui.scatter-bar-charts-draw-only-the-first-2000-points-statistics-cover') : ''),
        }),
      ]),
    )
  }

  const renderSystem = () => {
    if (systemQuery === null) {
      const retry = el('button', { class: 'bio-concrete-btn', type: 'button', text: t('concrete.ui.retry') })
      retry.addEventListener('click', () => {
        applied = { ...draft }
        void runQuery(0)
      })
      body.append(
        el('div', { class: 'bio-concrete-empty' }, [
          el('div', { text: loading ? t('concrete.ui.loading') : error !== '' ? t('concrete.ui.could-not-load-system-limit-information-try-again') : t('concrete.ui.system-limit-information-loads-when-you-switch-tabs') }),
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
          el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-check-result-is-available-so-system-level-checks-cannot-be-listed') }),
        ]),
      )
      return
    }
    // 无结果构件与"部分组合/判据被跳过"必须在"体系/限制"里也一眼可见：
    // 梁双向受力被跳过不是"全部通过"，不能只藏在下方的跳过清单里。
    const summary = result.summary
    const noResult = noResultMemberTotalOf(summary)
    const reasons = skipReasonEntriesOf(summary)
    if ((noResult !== null && noResult > 0) || reasons.length > 0) {
      body.append(el('h4', { text: t('concrete.ui.combinations-and-checks-with-no-result-skipped') }))
      if (noResult !== null && noResult > 0) {
        const skippedCount =
          typeof summary.skippedMemberCount === 'number' ? summary.skippedMemberCount : '—'
        const noResultCount =
          typeof summary.noResultMemberCount === 'number' ? summary.noResultMemberCount : '—'
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: t('concrete.ui.noresult-members-have-no-result-skipped-fully-skipped-nochecks-with-a', { noResult: noResult, skipped: skippedCount, noChecks: noResultCount }),
          }),
        )
      }
      if (reasons.length === 0) {
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: t('concrete.ui.no-reasons-to-categorize-see-the-skipped-list-below-or-filter-by'),
          }),
        )
      }
      for (const item of reasons) {
        body.append(
          el('div', {
            class: 'bio-concrete-note',
            text: t('concrete.ui.reason-group-item', {
              label: item.label,
              count: item.memberCount,
              reasonSuffix: item.reason ? t('concrete.ui.reason-suffix', { reason: item.reason }) : '',
            }),
          }),
        )
      }
    }
    body.append(el('h4', { text: t('concrete.ui.system-level-out-of-scope-items-not-included-in-member-d-c') }))
    for (const check of result.systemChecks ?? []) {
      body.append(
        el('div', { class: 'bio-concrete-note', style: 'margin-bottom:var(--bio-space-2)' }, [
          el('div', {}, [
            chip(statusLabel(check.status), check.status === 'fail' ? 'error' : check.status === 'skipped' ? 'muted' : 'ok'),
            t('concrete.ui.check-label-provision', { label: check.label, provision: check.provision }),
          ]),
          el('div', { text: check.reason ?? '' }),
        ]),
      )
    }
    if ((result.skippedMembers ?? []).length > 0) {
      body.append(el('h4', { text: t('concrete.ui.fully-skipped-members') }))
      for (const skipped of result.skippedMembers) {
        body.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.skipped-member-line', { memberId: skipped.memberId, name: skipped.name, reason: skipped.reason }) }))
      }
    }
    body.append(el('h4', { text: t('concrete.ui.basis-limits') }))
    for (const note of result.notes ?? []) {
      body.append(el('div', { class: 'bio-concrete-note', text: `• ${note}` }))
    }
  }

  /**
   * 「导出报告」页签。
   *
   * 导出只读当前已完成的验算结果，不需要先点「查询」；因此该页签不渲染
   * 六维筛选栏，也不触发构件行查询。结果缺失或过期时沿用原导出对话框的
   * 说明，并禁用全部格式按钮，避免用户点了才看到错误。
   */
  const renderExport = () => {
    if (meta === null) {
      body.append(el('div', { class: 'bio-concrete-empty', text: t('concrete.ui.loading') }))
      return
    }
    const exportDisabled = meta.resultReady !== true
    const noteText = exportDisabled
      ? meta.resultStale === true
        ? t('concrete.ui.the-previous-check-result-is-stale-click-run-design-check-again')
        : t('concrete.ui.no-result-is-available-click-run-design-check-first-the-report')
      : t('concrete.ui.export-the-check-result-the-user-has-already-run-csv-for-excel')
    const exportErrorNode = el('div', { class: 'bio-concrete-error', text: exportError })
    exportErrorNode.hidden = exportError === ''
    const actions = el('div', { class: 'bio-concrete-toolbar' })
    for (const [format, label] of [['markdown', 'Markdown'], ['csv', 'CSV'], ['html', 'HTML']]) {
      const button = el('button', {
        class: `bio-concrete-btn${format === 'markdown' ? ' primary' : ''}`,
        type: 'button',
        text: t('concrete.ui.export-label', { label }),
        disabled: exportDisabled,
      })
      button.addEventListener('click', async () => {
        exportError = ''
        exportErrorNode.textContent = ''
        exportErrorNode.hidden = true
        try {
          // 报告按当前显示单位系统导出（力 + 长度；弯矩派生）。
          const report = await concreteApi.report(format, {
            force: forceUnit(),
            length: lengthUnit(),
          })
          download(report.filename, report.content, report.mime)
          api.notify?.(t('concrete.ui.exported-filename', { filename: report.filename }), 'info')
        } catch (failure) {
          exportError = failure instanceof Error ? failure.message : String(failure)
          exportErrorNode.textContent = exportError
          exportErrorNode.hidden = false
        }
      })
      actions.append(button)
    }
    body.append(el('p', { class: 'bio-concrete-note', text: noteText }), exportErrorNode, actions)
  }

  const render = () => {
    if (disposed) return
    renderHead()
    renderTabs()
    destroyActiveTable()
    body.replaceChildren()
    // 整体错误（元数据/查询失败）有平台错误条时只报一次到窗口顶部；
    // 旧宿主没有 setError 时退回正文。字段/操作级错误（导出失败）仍就地显示。
    if (reportError !== null) reportError(error === '' ? null : error)
    else if (error !== '') body.append(el('div', { class: 'bio-concrete-error', text: error }))
    if (tab === 'system') {
      if (systemQuery === null && !loading && !systemAttempted) {
        applied = { ...draft }
        void runQuery(0)
      }
      renderSystem()
      return
    }
    if (tab === 'export') {
      renderExport()
      return
    }
    body.append(renderToolbar())
    if (tab === 'governing') renderGoverning()
    else if (tab === 'table') renderTable()
    else renderStats()
  }

  const onChanged = () => {
    void loadMeta().then(() => {
      if (queried && tab !== 'system' && tab !== 'export') void runQuery(0)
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
    /**
     * 接入平台错误条（供 openConcreteResultsDialog 在窗口打开后调用）。
     * 旧宿主不调用它，整体错误继续走正文里的旧渲染。
     */
    setErrorReporter(reporter) {
      reportError = typeof reporter === 'function' ? reporter : null
      if (reportError !== null) reportError(error === '' ? null : error)
    },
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
      if (tab !== 'system' && tab !== 'export' && queried) void runQuery(0)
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
  const dialogId = memberDetailDialogId(memberId)
  const existing = focusOpenDialog(dialogId)
  if (existing !== undefined) return existing
  let detail = null
  let failure = ''
  try {
    const response = await concreteApi.detail(memberId)
    detail = response.detail ?? null
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const stillOpen = focusOpenDialog(dialogId)
  if (stillOpen !== undefined) return stillOpen
  const content = el('div', { class: 'bio-concrete-detail' })
  if (detail === null) {
    const message = t('concrete.ui.could-not-load-calculation-steps-for-member-memberid-failure', { memberId: memberId, failure: failure })
    const dialog = openDialog(api, { id: dialogId, title: t('concrete.ui.member-memberid-calculation-steps', { memberId: memberId }), content, size: 'wide' })
    // 整体加载失败：平台错误条只在顶部播报一次；旧宿主才写进正文。
    if (typeof dialog.setError === 'function') dialog.setError(message)
    else content.append(el('div', { class: 'bio-concrete-error', text: message }))
    addButton(api, dialog.footer, t('concrete.ui.close'), () => dialog.close(), { primary: true })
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
        kv(t('concrete.ui.governing-station'), t('concrete.ui.station-ratio', { station: `${formatNumber(lengthValue(governing.station), 2)} ${lengthUnit()}`, ratio: formatNumber(governing.ratio, 3) })),
        kv(t('concrete.ui.governing-combination'), governing.combination),
        kv(t('concrete.ui.governing-check'), governing.checkLabel),
        kv(t('concrete.ui.provision'), governing.provision),
        kv('D/C', formatDc(governing.dc)),
        kv(
          t('concrete.ui.seismic-re'),
          t('concrete.ui.seismic-gammare', {
            seismic: governing.seismic === true ? t('concrete.ui.yes') : t('concrete.ui.no'),
            gammaRE: formatNumber(governing.gammaRE, 2),
          }),
        ),
        kv(t('concrete.ui.demand'), displayValue(governing.demand)),
        kv(t('concrete.ui.capacity'), displayValue(governing.capacity)),
      ]),
    )
  }
  const governing = member === null ? null : member.governing
  if (detail.resultReady !== true) {
    content.append(
      el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-check-result-is-available-yet-design-input-section-material-and') }),
    )
  } else if (member === null) {
    content.append(
      el('div', { class: 'bio-concrete-note', text: detail.skipped === null ? t('concrete.ui.this-member-has-no-check-result') : t('concrete.ui.excluded-from-checking-reason', { reason: detail.skipped.reason }) }),
    )
  } else {
    content.append(el('h4', { text: t('concrete.ui.governing-items') }))
    if (governing === null) {
      content.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-member-has-no-usable-checks-insufficient-data-d-c-and') }))
    } else {
      renderGoverningSummary()
      content.append(governingHost)
    }
  }

  content.append(el('h4', { text: t('concrete.ui.calculation-steps') }))
  const detailTabs = el('div', { class: 'bio-concrete-segmented bio-concrete-detail-tabs', role: 'tablist', 'aria-label': t('concrete.ui.calculation-flow-view') })
  const pane = el('div', { class: 'bio-concrete-detail-pane' })
  const flowSummary = el('div', { class: 'bio-concrete-note bio-concrete-flow-summary', text: t('concrete.ui.click-a-flowchart-node-to-see-its-condition-provision-and-status') })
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
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.design-parameters-unavailable-failed-to-read-the-sidecar') }))
      return
    }
    const table = el('table', { class: 'bio-concrete-table bio-concrete-detail-input-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('concrete.ui.field') }),
          el('th', { text: t('concrete.ui.source') }),
          el('th', { text: t('concrete.ui.default') }),
          el('th', { text: t('concrete.ui.design-group') }),
          el('th', { text: t('concrete.ui.member-override') }),
          el('th', { text: t('concrete.ui.effective') }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const field of design.fields) {
      body.append(
        el('tr', {}, [
          el('td', { text: concreteFieldLabel(field.field, field.label) }),
          el('td', { text: designSourceLabel(field.source) }),
          el('td', { text: fieldDisplayText(field.field, field.defaultValue) }),
          el('td', { text: field.groupValue === undefined ? '—' : fieldDisplayText(field.field, field.groupValue) }),
          el('td', { text: field.overrideValue === undefined ? '—' : fieldDisplayText(field.field, field.overrideValue) }),
          el('td', { class: 'num', text: fieldDisplayText(field.field, field.effectiveValue) }),
        ]),
      )
    }
    table.append(body)
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text: t('concrete.ui.inheritance-snapshot', {
          memberId,
          groupSuffix:
            design.groupName === undefined ? '' : t('concrete.ui.snapshot-group-suffix', { group: design.groupName }),
        }),
      }),
      table,
    )
  }

  /** 截面 / 材料 / 长度（混凝土含配筋）：有验算结果用结果构件，否则退回输入摘要。 */
  const renderSection = () => {
    if (member !== null) {
      const info = el('div', { class: 'bio-concrete-detail-grid' })
      const pairs = [
        [t('concrete.ui.type'), member.role === 'beam' ? t('concrete.ui.beam') : t('concrete.ui.column')],
        [t('concrete.ui.section'), member.sectionLabel],
        ['b×h', `${formatNumber(member.b, 3)} × ${formatNumber(member.h, 3)} m`],
        ['h0', `${formatNumber(member.h0, 3)} m`],
        [t('concrete.ui.as-cover'), `${formatNumber(member.asMm * 1000, 0)} mm / ${formatNumber(member.coverMm, 0)} mm`],
        [t('concrete.ui.concrete'), member.concreteGrade],
        ['fc / ft', `${formatNumber(member.fc * stressFactor(), 2)} / ${formatNumber(member.ft * stressFactor(), 2)} ${stressUnit()}`],
        [t('concrete.ui.longitudinal-bars'), t('concrete.ui.rebar-with-fy', { grade: member.longitudinalGrade, fy: `${formatNumber(member.fy * stressFactor(), 0)} ${stressUnit()}` })],
        [t('concrete.ui.stirrups'), t('concrete.ui.rebar-with-fyv', { grade: member.stirrupGrade, fyv: `${formatNumber(member.fyv * stressFactor(), 0)} ${stressUnit()}` })],
        [t('concrete.ui.seismic-grade'), seismicGradeLabel(member.seismicGrade)],
        ['ρmin / ρmax', `${formatNumber(member.rhoMin, 3)} / ${formatNumber(member.rhoMax, 3)} %`],
        [t('concrete.ui.recommended-longitudinal-bars'), member.longitudinalBars?.note ?? '—'],
        [t('concrete.ui.recommended-stirrups'), member.stirrups?.note ?? '—'],
        [t('concrete.ui.length'), `${formatNumber(lengthValue(detail.memberSummary?.length), 3)} ${lengthUnit()}`],
      ]
      for (const [label, value] of pairs) {
        info.append(el('div', { class: 'bio-concrete-detail-kv' }, [el('span', { text: label }), el('span', { text: String(value) })]))
      }
      pane.append(info)
      if (member.warnings.length > 0) {
        pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.notes-warnings', { warnings: member.warnings.join(t('concrete.ui.list-separator')) }) }))
      }
      return
    }
    const summary = detail.memberSummary ?? null
    if (summary === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-member-is-not-in-the-current-document-its-section-material') }))
      return
    }
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text: t('concrete.ui.this-member-has-no-check-result-yet-below-are-the-document-s-section'),
      }),
      el('div', { class: 'bio-concrete-detail-grid' }, [
        kv(t('concrete.ui.member'), `#${summary.id} ${summary.name}`),
        kv(t('concrete.ui.type'), summary.kind),
        kv(t('concrete.ui.document-section'), summary.sectionName ?? '—'),
        kv(t('concrete.ui.material'), summary.materialName ?? '—'),
        kv(t('concrete.ui.length'), `${formatNumber(lengthValue(summary.length), 3)} ${lengthUnit()}`),
        kv('b / h', `${formatNumber(design?.b, 3)} / ${formatNumber(design?.h, 3)} m`),
        kv(t('concrete.ui.as-cover'), `${formatNumber(design?.asMm, 0)} mm / ${formatNumber(design?.coverMm, 0)} mm`),
        kv(t('concrete.ui.design-group'), design?.groupName ?? '—'),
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
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-member-has-no-check-result-so-station-combination-internal') }))
      return
    }
    const rows = forceRows()
    if (rows.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.the-check-result-has-no-station-combination-internal-force-data-for') }))
      return
    }
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text:
          t('concrete.ui.internal-forces-used-for-design-checks-at-each-station-combination') +
          t('concrete.ui.highlighted-rows-are-the-governing-combination-station'),
      }),
    )
    const columns = [
      { key: 'station', label: t('concrete.ui.station-unit', { unit: lengthUnit() }), value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '9%', cellClassName: forceCellClass },
      { key: 'combination', label: t('concrete.ui.combination'), value: (row) => row.combination, sortable: false, width: '15%', cellClassName: forceCellClass },
      { key: 'N', label: `N(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.N), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'Mx', label: `Mx(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.Mx), 3), numeric: true, width: '13%', cellClassName: forceCellClass },
      { key: 'My', label: `My(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.My), 3), numeric: true, width: '13%', cellClassName: forceCellClass },
      { key: 'Vy', label: `Vy(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vy), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'Vz', label: `Vz(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vz), 2), numeric: true, width: '12%', cellClassName: forceCellClass },
      { key: 'role', label: t('concrete.ui.governing-row'), value: (row) => (isGoverningForce(row) ? t('concrete.ui.governing') : ''), sortable: false, width: '11%', cellClassName: forceCellClass },
    ]
    activeDetailTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row, index) => `force-${index}`,
      ariaLabel: t('concrete.ui.internal-forces-used-for-member-memberid', { memberId: memberId }),
      tableId: 'concrete.member-detail-forces',
      virtualize: true,
      rowHeight: 24,
      fallbackViewportHeight: 300,
      doc: content.ownerDocument,
    })
    activeDetailTable.element.classList.add('bio-concrete-fill-table')
    pane.append(activeDetailTable.element)
    if (rows.length > 800) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.many-internal-force-records-showing-only-the-first-800-rows-a-single') }))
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
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-member-has-no-check-result-so-check-details-cannot-be-listed-no') }))
      return
    }
    const rows = flattenCheckRows(member)
    if (rows.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.the-check-result-has-no-station-combination-check-data-for-this-member') }))
      return
    }
    const unitTexts = [...new Set(rows.map((row) => checkUnitText(row.unit)))]
    const knownUnits = unitTexts.filter((text) => text !== '—')
    const headerUnit = unitTexts.length === 1 && knownUnits.length === 1 ? knownUnits[0] : ''
    const demandLabel = headerUnit === '' ? t('concrete.ui.demand-unit-in-row') : t('concrete.ui.demand-unit', { unit: headerUnit })
    const capacityLabel = headerUnit === '' ? t('concrete.ui.capacity-unit-in-row') : t('concrete.ui.capacity-unit', { unit: headerUnit })
    const columns = [
      { key: 'station', label: t('concrete.ui.station-unit', { unit: lengthUnit() }), value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '6%' },
      { key: 'combination', label: t('concrete.ui.combination'), value: (row) => row.combination, sortable: false, width: '8%' },
      { key: 'check', label: t('concrete.ui.check'), value: (row) => row.label, sortable: false, width: '16%' },
      { key: 'provision', label: t('concrete.ui.provision'), value: (row) => row.provision, sortable: false, width: '12%' },
      { key: 'demand', label: demandLabel, value: (row) => checkValueText(row.demand, row.unit), numeric: true, width: '9%' },
      { key: 'capacity', label: capacityLabel, value: (row) => checkValueText(row.capacity, row.unit), numeric: true, width: '9%' },
      { key: 'unit', label: t('concrete.ui.unit'), value: (row) => checkUnitText(row.unit), sortable: false, width: '6%' },
      { key: 'dc', label: 'D/C', value: (row) => formatDc(row.dc), numeric: true, width: '6%' },
      { key: 'status', label: t('concrete.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
      { key: 'inputs', label: t('concrete.ui.input-snapshot'), value: (row) => compactJson(row.inputs), sortable: false, width: '22%' },
    ]
    activeDetailTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (_row, index) => `check-${index}`,
      ariaLabel: t('concrete.ui.calculation-steps-for-each-check-of-member-memberid', { memberId: memberId }),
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
          t('concrete.ui.demand-capacity-are-converted-per-the-unit-column-forces-follow-the') +
          t('concrete.ui.d-c-is-for-comparison-only-and-does-not-replace-code-provisions'),
      }),
      activeDetailTable.element,
    )
    if (rows.length > 800) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.many-check-records-showing-only-the-first-800-rows-a-single-member') }))
    }
  }

  const renderFlow = () => {
    const flow = detail.flow
    if (flow === null || flow === undefined || !Array.isArray(flow.nodes) || flow.nodes.length === 0) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.no-flowchart-data-is-available-the-result-lacks-checks-paths-no-flow') }))
      return
    }
    const flowBox = el('div', { class: 'bio-design-flow' })
    pane.append(
      el('div', {
        class: 'bio-concrete-note',
        text:
          t('concrete.ui.full-design-check-flow-highlighted-actual-path-of-this-member-s') +
          t('concrete.ui.actual-path-taken-nodes-out-of-total-total', { taken: flow.path?.length ?? 0, total: flow.nodes.length }),
      }),
      flowBox,
      flowSummary,
    )
    flowHandle = renderDesignFlow(flowBox, flow, {
      doc: content.ownerDocument,
      onNodeClick: (node) => showFlowNode(node),
    })
    if (flowHandle === null) {
      pane.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-host-cannot-draw-the-svg-flowchart') }))
    }
  }

  const showFlowNode = (node) => {
    const status = node.status === 'pass' ? t('concrete.ui.pass') : node.status === 'fail' ? t('concrete.ui.fail') : node.status === 'skipped' ? t('concrete.ui.skipped') : node.status === 'not-run' ? t('concrete.ui.not-taken') : node.status === 'not-applicable' ? t('concrete.ui.n-a') : '—'
    const lines = [t('concrete.ui.node-label-status', { label: node.label, status })]
    if (typeof node.condition === 'string' && node.condition !== '') lines.push(t('concrete.ui.condition-condition', { condition: node.condition }))
    if (typeof node.provision === 'string' && node.provision !== '') lines.push(t('concrete.ui.provision-provision', { provision: node.provision }))
    if (typeof node.dc === 'number') lines.push(t('concrete.ui.dc-colon', { dc: formatDc(node.dc) }))
    if (typeof node.reason === 'string' && node.reason !== '') lines.push(t('concrete.ui.reason-reason', { reason: node.reason }))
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
      ['input', t('concrete.ui.design-input')],
      ['section', t('concrete.ui.section-material-length')],
      ['flow', t('concrete.ui.design-check-flowchart')],
      ['forces', t('concrete.ui.design-internal-forces')],
      ['checks', t('concrete.ui.check-details')],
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
    content.append(el('div', { class: 'bio-concrete-note', text: t('concrete.ui.this-member-has-governing-items-but-no-station-level-details') }))
  }
  // 计算过程是「宽表 + 长内容」：宽度用 wide(720)，表格在 body 内横向滚动；
  // 高度不写死，内容长时由 body 滚动（规范 §4.4 的 auto 高度口径）。
  const dialog = openDialog(api, {
    id: dialogId,
    title: t('concrete.ui.member-memberid-calculation-steps', { memberId: memberId }),
    content,
    size: 'wide',
    onClose: () => {
      if (typeof offDetailUnits === 'function') offDetailUnits()
      offDetailUnits = null
      if (flowHandle !== null) flowHandle.destroy?.()
      destroyDetailTable()
    },
  })
  addButton(api, dialog.footer, t('concrete.ui.close'), () => dialog.close(), { primary: true })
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

/** 把服务端生成的报告作为文件下载。 */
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

/** 设计输入快照的枚举值本地化；其余值沿用 displayValue。 */
function fieldDisplayText(fieldName, value) {
  if (fieldName === 'seismicGrade' && typeof value === 'string') return seismicGradeLabel(value)
  return displayValue(value)
}

function compactJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') return '—'
  const entries = Object.entries(value)
  if (entries.length === 0) return '—'
  const text = entries
    .slice(0, 6)
    .map(([key, entry]) => `${key}=${typeof entry === 'number' ? formatNumber(entry, 4) : String(entry)}`)
    .join(t('concrete.ui.comma-separator'))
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
      title.textContent = t('concrete.ui.from-to-count-members', { from: bin.from, to: bin.to === null ? '∞' : bin.to, count: bin.count })
      rect.append(title)
      if (bin.count > 0) {
        add('text', { x: bin.x + bin.width / 2 - 6, y: Math.max(padding + 10, bin.y - 3) }, String(bin.count))
      }
      add('text', { x: bin.x + bin.width / 2 - 12, y: padding + plotHeight + 12 }, bin.to === null ? '∞' : bin.to.toFixed(1))
    }
  }
  return svg
}

let activeResultsView = null

/** 打开「混凝土设计结果」对话框（默认控制项；点「查询」才取数）。 */
export function openConcreteResultsDialog(api, options = {}) {
  const existing = focusOpenDialog(RESULTS_DIALOG_ID)
  if (existing !== undefined) {
    if (options?.tab !== undefined) activeResultsView?.setTab(options.tab)
    return existing
  }
  ensureStyles(api)
  const view = createConcreteResultsView(api)
  activeResultsView = view
  const dialog = openDialog(api, {
    id: RESULTS_DIALOG_ID,
    title: t('concrete.ui.concrete-design-results'),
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
    onClose: () => {
      if (activeResultsView === view) activeResultsView = null
      view.dispose()
    },
  })
  // 结果视图的整体查询/元数据错误接到平台错误条（旧宿主没有 setError 时
  // 视图仍按原方式显示在正文）。
  if (typeof dialog.setError === 'function') {
    view.setErrorReporter((message) => dialog.setError(message))
  }
  if (options?.tab !== undefined) view.setTab(options.tab)
  addButton(api, dialog.footer, t('concrete.ui.close'), () => dialog.close(), { primary: true })
  return dialog
}
