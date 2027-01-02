/**
 * 「木结构设计结果」对话框（P308 起不注册右栏面板，P333 改为**按需查询**）。
 *
 * ## 页签
 *
 * | 页签 | 内容 |
 * |---|---|
 * | 控制项 | 每根构件一行：控制站/组合/判据/条文/D-C；点行看计算过程 |
 * | 结果表 | 逐站×组合：N/Mx/My/Vy/Vz/D-C/判据/条文/状态 |
 * | D/C 统计 | 散点 / 柱状 / 直方图可切换；均值/最大/超限数/分位数 |
 * | 体系/限制 | systemChecks、整根跳过的构件、报告限制 |
 * | 导出报告 | 按当前显示单位导出 Markdown / CSV / HTML；无可用结果时禁用 |
 *
 * ## 为什么不再打开即加载
 *
 * 旧实现打开对话框就 `GET /api/timber/state`，响应里带整份 result（每构件×
 * 每站×每组合×每条判据）。上万构件时一次几十 MB，对话框直接卡死。
 *
 * P333 起：
 *  - 打开时只拉 `/api/timber/query?view=filters`（候选值 + 构件数，**不含行**）；
 *  - 默认停在「控制项」，显示筛选栏与"点查询后才取数"的提示；
 *  - 用户选择六维筛选（构件范围/材料/截面/编组/状态/组合）并点「查询」后，
 *    才按当前页拉一页行（默认 200，上限 500）；
 *  - 搜索框覆盖构件/判据/条文/组合，回车或点查询生效。
 *
 * ## 为什么按钮不再放右上角
 *
 * 右上角的「刷新」「运行验算」已移除（用户裁决）：运行验算只在 Ribbon 触发，
 * 并有独立进度对话框；结果对话框只负责"看数据"，数据加载入口就是筛选栏的
 * 「查询」。
 *
 * ## D/C 云图
 *
 * 结果对话框**不再有** D/C 云图页签。云图入口只在「木结构」Ribbon；运行验算
 * 成功后会自动切到三维 `resultColor` 视图，没有 provider/旧宿主时退回提示。
 *
 * 数据来自 `/api/timber/*`（服务端权威）。运行验算**只**由用户点 Ribbon 按钮
 * 触发；对话框不自动求解、不自动验算。
 */

import { t } from './i18n.js'
import { timberApi } from './api.js'
import { switchToCloudView, waitForCloudReady } from './cloud-view.js'
import { createDataTable } from './data-table.js'
import {
  dcTone,
  formatDc,
  formatNumber,
  statusLabel,
} from './logic.js'
import { createRunProgressDialog } from './progress-dialog.js'
import { TIMBER_UTILIZATION_PROVIDER_ID } from './result-color.js'
import {
  CHART_LABELS,
  axisMaxOf,
  barRects,
  histogramBars,
  normalizeChartType,
  scatterPoints,
  statCards,
} from './stats.js'
import { renderDesignFlow } from '../bio-plugin-struct/design-flow.js'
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
export const TIMBER_CHANGED_EVENT = 'bio:timber-changed'

/** 对话框页签白名单：Ribbon 命令与页签按钮同源（P333 移除 cloud，导出并入此对话框）。 */
export const TIMBER_RESULT_TABS = Object.freeze(['governing', 'table', 'stats', 'system', 'export'])

/** 每页行数（服务端上限 500；查询接口的默认值也是 200）。 */
const PAGE_SIZE = 200

/** 稳定 id：结果窗口与计算过程窗口都按功能/构件记忆位置并做单实例。 */
const RESULTS_DIALOG_ID = 'bio-timber.results'
const memberDetailDialogId = (memberId) => `bio-timber.member-detail.${memberId}`

const STATUS_LABELS = Object.freeze({
  get pass() {
    return t('timber.ui.pass')
  },
  get fail() {
    return t('timber.ui.fail')
  },
  get skipped() {
    return t('timber.ui.skipped')
  },
})

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-timber-chip ${tone}`, text })
}

function toneOf(row) {
  if (row.status === 'skipped') return 'muted'
  if (row.status === 'fail') return 'error'
  return dcTone(row.dc)
}

function summaryLine(meta) {
  if (meta === null) return t('timber.ui.loading')
  if (meta.resultReady !== true) {
    return meta.resultStale === true
      ? t('timber.ui.the-previous-check-result-is-stale-document-analysis-or-design')
      : t('timber.ui.not-checked-yet-solve-the-model-on-the-analysis-tab-first-then-click')
  }
  const summary = meta.summary
  if (summary === null || typeof summary !== 'object') return t('timber.ui.count-members-2', { count: meta.memberCount ?? '—' })
  return (
    t('timber.ui.members-members-stations-stations-combinations-combinations', { members: summary.memberCount, stations: summary.stationCount, combinations: summary.combinationCount }) +
    t('timber.ui.pass-pass-fail-fail-skipped-skipped', { pass: summary.passCount, fail: summary.failCount, skipped: summary.skipCount }) +
    t('timber.ui.max-d-c-dc', { dc: formatDc(summary.maxDc) })
  )
}

/**
 * 运行验算（用户动作）。任何失败都返回 `{ok:false,message}`，不抛给功能区。
 *
 * P333：先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数），完成后
 * 自动关闭并 toast 成功/失败；成功后自动尝试切到三维 D/C 云图。
 */
export async function runTimberDesign(api, options = {}) {
  const { memberCount = null, progress: withProgress = true, ...runOptions } = options
  const progress = withProgress === true ? createRunProgressDialog(api, { memberCount }) : null
  try {
    const response = await timberApi.run(runOptions)
    const message = t('timber.ui.timber-design-check-finished-summary', { summary: summaryTextOf(response.result) })
    // 先广播：结果对话框/provider 都是这条事件的订阅者。
    window.dispatchEvent(new CustomEvent(TIMBER_CHANGED_EVENT, { detail: { source: 'run' } }))
    if (progress !== null) progress.success(message)
    else api.notify?.(message, response.result.summary.failCount > 0 ? 'warn' : 'info')
    // P333：验算成功自动触发 D/C 云图（三维 resultColor）。
    // 先等 provider 把新结果刷进缓存，否则切过去会闪一条"暂无结果"。
    await waitForCloudReady(api, TIMBER_UTILIZATION_PROVIDER_ID)
    const switched = switchToCloudView(api, TIMBER_UTILIZATION_PROVIDER_ID)
    if (!switched) {
      api.notify?.(
        t('timber.ui.the-check-finished-but-this-host-does-not-support-the-3d-d-c-cloud'),
        'warn',
      )
    }
    return { ok: true, result: response.result, cloud: switched }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const message = t('timber.ui.timber-design-check-failed-detail', { detail: detail })
    if (progress !== null) progress.fail(message)
    else api.notify?.(message, 'error')
    return { ok: false, message }
  }
}

/** `runTimberDesign` 的摘要：不依赖 logic.summaryText 的 result 形状猜测。 */
function summaryTextOf(result) {
  const summary = result?.summary
  if (summary === undefined) return t('timber.ui.no-summary')
  return (
    t('timber.ui.members-members-stations-stations-combinations-combinations', { members: summary.memberCount, stations: summary.stationCount, combinations: summary.combinationCount }) +
    t('timber.ui.pass-pass-fail-fail-skipped-skipped', { pass: summary.passCount, fail: summary.failCount, skipped: summary.skipCount }) +
    t('timber.ui.max-d-c-dc', { dc: formatDc(summary.maxDc) })
  )
}

/**
 * 创建结果视图（挂进对话框）。返回 `{root, tab, setTab, reload, dispose}`。
 *
 * 打开时只拉筛选元数据；`reload()` 只重拉元数据，不自动查询行。
 */
export function createTimberResultsView(api) {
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
  const root = el('div', { class: 'bio-timber-panel' })
  const head = el('div', { class: 'bio-timber-panel-head' })
  const tabs = el('div', { class: 'bio-tab-bar bio-timber-tabs' })
  const body = el('div', { class: 'bio-timber-panel-body' })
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
      const response = await timberApi.filters()
      meta = response.query ?? null
      error = meta?.issues?.length ? t('timber.ui.sidecar-validation-issues-issues', { issues: meta.issues.join(t('timber.ui.list-separator')) }) : ''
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
        const response = await timberApi.query({ ...requested, offset: 0, limit: PAGE_SIZE })
        systemQuery = response.query ?? null
      } else {
        const response = await timberApi.query({ ...requested, offset, limit: PAGE_SIZE })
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
        el('div', { style: 'font-weight:600', text: t('timber.ui.timber-design-gb-50005-2017') }),
        el('div', { class: 'bio-timber-note', text: summaryLine(meta) }),
      ]),
    )
  }

  const renderTabs = () => {
    tabs.replaceChildren()
    for (const [id, label] of [
      ['governing', t('timber.ui.governing-items')],
      ['table', t('timber.ui.result-table')],
      ['stats', t('timber.ui.d-c-statistics')],
      ['system', t('timber.ui.system-limits')],
      ['export', t('timber.ui.export-report')],
    ]) {
      const button = el('button', {
        class: `bio-tab bio-timber-tab${tab === id ? ' is-active' : ''}`,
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

  /** 六维筛选栏（构件范围/材料/截面/编组/状态/组合 + 搜索 + 查询）。 */
  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [], statuses: [], combinations: [] }
    const toolbar = el('div', { class: 'bio-timber-toolbar' })

    const scope = selectField(t('timber.ui.member-scope'), [
      ['all', t('timber.ui.all-members')],
      ['selected', t('timber.ui.selected-members-count', { count: selectionMembers().length })],
    ], draft.memberScope, (value) => {
      draft = { ...draft, memberScope: value }
    })
    const material = selectField(t('timber.ui.material'), optionsOf(facets.materials, t('timber.ui.all-materials')), draft.material, (value) => {
      draft = { ...draft, material: value }
    })
    const section = selectField(t('timber.ui.section'), optionsOf(facets.sections, t('timber.ui.all-sections')), draft.section, (value) => {
      draft = { ...draft, section: value }
    })
    const group = selectField(t('timber.ui.model-group'), optionsOf(facets.groups, t('timber.ui.all-model-groups')), draft.group, (value) => {
      draft = { ...draft, group: value }
    })
    // 状态三态始终全部列出：候选值只反映"当前结果里出现过的状态"时，
    // 用户就永远无法用状态筛出 0 行（例如想确认有没有失败构件）。
    const status = selectField(
      t('timber.ui.status'),
      [['', t('timber.ui.all-statuses')], ['pass', STATUS_LABELS.pass], ['fail', STATUS_LABELS.fail], ['skipped', STATUS_LABELS.skipped]],
      draft.status,
      (value) => {
        draft = { ...draft, status: value }
      },
    )
    const combination = selectField(
      t('timber.ui.combination'),
      optionsOf(facets.combinations, t('timber.ui.all-combinations')),
      draft.combination,
      (value) => {
        draft = { ...draft, combination: value }
      },
    )
    const query = el('input', {
      class: 'bio-timber-input',
      type: 'search',
      placeholder: t('timber.ui.search-members-checks-provisions'),
      value: draft.query,
      'aria-label': t('timber.ui.search-members-checks-provisions-2'),
    })
    query.addEventListener('input', () => {
      draft = { ...draft, query: query.value }
    })
    query.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      applyAndQuery()
    })
    const run = el('button', { class: 'bio-timber-btn primary', type: 'button', text: loading ? t('timber.ui.querying') : t('timber.ui.query') })
    if (loading) run.disabled = true
    run.addEventListener('click', () => applyAndQuery())
    const clear = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.clear-filters') })
    clear.addEventListener('click', () => {
      draft = emptyFilters()
      applied = emptyFilters()
      systemQuery = null
      systemAttempted = false
      if (queried) void runQuery(0)
      else render()
    })
    toolbar.append(
      labeled(t('timber.ui.member-scope'), scope),
      labeled(t('timber.ui.material'), material),
      labeled(t('timber.ui.section'), section),
      labeled(t('timber.ui.model-group'), group),
      labeled(t('timber.ui.status'), status),
      labeled(t('timber.ui.combination'), combination),
      labeled(t('timber.ui.search'), query),
      run,
      clear,
    )
    if (draft.memberScope === 'selected' && selectionMembers().length === 0) {
      toolbar.append(
        el('div', { class: 'bio-timber-note', style: 'flex-basis:100%', text: t('timber.ui.no-member-is-selected-the-query-will-return-nothing-select-members-in') }),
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
    const pagerNode = el('div', { class: 'bio-timber-pager' }, [
      el('span', { text: t('timber.ui.total-rows-showing-from-to', { total: total, from: shown === 0 ? 0 : offset + 1, to: offset + shown }) }),
    ])
    const previous = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.previous') })
    previous.disabled = offset <= 0 || loading
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - PAGE_SIZE))
    })
    const next = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.next') })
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
    el('div', { class: 'bio-timber-empty' }, [
      el('div', { text: message }),
      el('div', { class: 'bio-timber-note', text: t('timber.ui.opening-the-results-dialog-does-not-load-members-governing-items') }),
    ])

  const renderGoverning = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? t('timber.ui.set-filters-and-click-query-to-see-governing-items') : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-timber-empty' }, [
          el('div', { text: summaryLine(lastQuery) }),
          el('div', { class: 'bio-timber-note', text: t('timber.ui.no-check-result-to-query-run-the-design-check-and-query-again') }),
        ]),
      )
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.no-governing-items-match-the-filters-broaden-the-filters-or-clear') }))
      return
    }
    const columns = [
      { key: 'member', label: t('timber.ui.member'), value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '14%' },
      { key: 'section', label: t('timber.ui.section'), value: (row) => row.section, sortable: false, width: '12%' },
      { key: 'material', label: t('timber.ui.grade-group-3'), value: (row) => row.material, sortable: false, width: '8%' },
      { key: 'group', label: t('timber.ui.model-group'), value: (row) => row.group, sortable: false, width: '10%' },
      {
        key: 'lambda',
        label: 'λx/λy',
        value: (row) => `${formatNumber(row.lambdaX, 1)} / ${formatNumber(row.lambdaY, 1)}`,
        numeric: true,
        sortable: false,
        width: '9%',
      },
      {
        key: 'station',
        label: t('timber.ui.governing-station-unit', { unit: lengthUnit() }),
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => Number(lengthValue(row.station)),
        width: '9%',
      },
      { key: 'combination', label: t('timber.ui.combination'), value: (row) => row.combination ?? '—', sortable: false, width: '10%' },
      {
        key: 'check',
        label: t('timber.ui.governing-check'),
        value: (row) => row.checkLabel ?? row.checkId ?? '—',
        sortable: false,
        width: '14%',
      },
      { key: 'provision', label: t('timber.ui.provision'), value: (row) => row.provision ?? '—', sortable: false, width: '11%' },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '7%',
      },
      { key: 'status', label: t('timber.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `governing-${row.memberId}`,
      ariaLabel: t('timber.ui.timber-governing-items'),
      tableId: 'timber.governing',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-timber-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderTable = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? t('timber.ui.set-filters-and-click-query-to-see-the-per-station-result-table') : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-timber-empty', text: summaryLine(lastQuery) }))
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.no-per-station-results-match-the-filters') }))
      return
    }
    const columns = [
      { key: 'member', label: t('timber.ui.member'), value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '11%' },
      {
        key: 'station',
        label: t('timber.ui.station-unit', { unit: lengthUnit() }),
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => Number(lengthValue(row.station)),
        width: '7%',
      },
      { key: 'combination', label: t('timber.ui.combination'), value: (row) => row.combination, sortable: false, width: '10%' },
      {
        key: 'N',
        label: `N(${forceUnit()})`,
        value: (row) => formatNumber(forceValue(row.N), 2),
        numeric: true,
        sortValue: (row) => Number(forceValue(row.N)),
        width: '9%',
      },
      {
        key: 'Mx',
        label: `Mx(${momentUnit()})`,
        value: (row) => formatNumber(momentValue(row.Mx), 3),
        numeric: true,
        sortValue: (row) => Number(momentValue(row.Mx)),
        width: '9%',
      },
      {
        key: 'My',
        label: `My(${momentUnit()})`,
        value: (row) => formatNumber(momentValue(row.My), 3),
        numeric: true,
        sortValue: (row) => Number(momentValue(row.My)),
        width: '9%',
      },
      {
        key: 'Vy',
        label: `Vy(${forceUnit()})`,
        value: (row) => formatNumber(forceValue(row.Vy), 2),
        numeric: true,
        sortValue: (row) => Number(forceValue(row.Vy)),
        width: '8%',
      },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '7%',
      },
      { key: 'check', label: t('timber.ui.governing-check'), value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '13%' },
      { key: 'provision', label: t('timber.ui.provision'), value: (row) => row.provision ?? '—', sortable: false, width: '11%' },
      { key: 'status', label: t('timber.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `station-${row.memberId}-${row.station}-${row.combination}`,
      ariaLabel: t('timber.ui.timber-per-station-design-results'),
      tableId: 'timber.station-results',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-timber-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderStats = () => {
    if (!queried) {
      body.append(renderPrompt(t('timber.ui.set-filters-and-click-query-to-see-d-c-statistics')))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.querying') }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-timber-empty', text: summaryLine(lastQuery) }))
      return
    }
    const stats = lastQuery.stats
    if (stats === null || stats === undefined) {
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.the-current-query-returned-no-statistics') }))
      return
    }
    if (stats.checkedCount === 0) {
      body.append(
        el('div', { class: 'bio-timber-empty' }, [
          el('div', { text: t('timber.ui.no-d-c-values-to-summarize-in-the-filtered-result-members-may-all-be') }),
          el('div', { class: 'bio-timber-note', text: t('timber.ui.count-members-in-total-0-with-a-finite-d-c', { count: stats.count }) }),
        ]),
      )
      return
    }
    const segmented = el('div', { class: 'bio-timber-segmented', role: 'group', 'aria-label': t('timber.ui.d-c-chart-type') })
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
    const cards = el('div', { class: 'bio-timber-stat-cards' })
    for (const card of statCards(stats)) {
      cards.append(
        el('div', { class: 'bio-timber-stat-card' }, [
          el('b', { text: card.value }),
          el('span', { text: card.label }),
        ]),
      )
    }
    const chart = chartElement(stats, chartType)
    body.append(
      el('div', { class: 'bio-timber-stats' }, [
        segmented,
        cards,
        chart,
        el('div', {
          class: 'bio-timber-note',
          text:
            t('timber.ui.statistics-scope-one-envelope-d-c-per-member-same-as-the-d-c-cloud') +
            (stats.pointsTruncated === true ? t('timber.ui.scatter-bar-charts-draw-only-the-first-2000-points-statistics-cover') : ''),
        }),
      ]),
    )
  }

  const renderSystem = () => {
    if (systemQuery === null) {
      const retry = el('button', { class: 'bio-timber-btn', type: 'button', text: t('timber.ui.retry') })
      retry.addEventListener('click', () => {
        applied = { ...draft }
        void runQuery(0)
      })
      body.append(
        el('div', { class: 'bio-timber-empty' }, [
          el('div', { text: loading ? t('timber.ui.loading') : error !== '' ? t('timber.ui.could-not-load-system-limit-information-try-again') : t('timber.ui.click-query-to-load-system-limit-information') }),
          ...(loading ? [] : [retry]),
        ]),
      )
      return
    }
    const result = systemQuery
    if (result.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-timber-empty' }, [
          el('div', { text: summaryLine(result) }),
          el('div', { class: 'bio-timber-note', text: t('timber.ui.no-check-result-is-available-so-system-level-checks-cannot-be-listed') }),
        ]),
      )
      return
    }
    body.append(el('h4', { text: t('timber.ui.system-level-out-of-scope-items') }))
    for (const check of result.systemChecks ?? []) {
      body.append(
        el('div', { class: 'bio-timber-note', style: 'margin-bottom:var(--bio-space-2)' }, [
          el('div', {}, [
            chip(statusLabel(check.status), check.status === 'fail' ? 'error' : 'muted'),
            t('timber.ui.check-label-provision', { label: check.label, provision: check.provision }),
          ]),
          el('div', { text: check.reason ?? '' }),
        ]),
      )
    }
    if ((result.skippedMembers ?? []).length > 0) {
      body.append(el('h4', { text: t('timber.ui.fully-skipped-members') }))
      const table = el('table', { class: 'bio-timber-table' }, [
        el('thead', {}, [el('tr', {}, [el('th', { text: t('timber.ui.member') }), el('th', { text: t('timber.ui.reason') })])]),
      ])
      const tbody = el('tbody', {})
      for (const skipped of result.skippedMembers) {
        tbody.append(el('tr', {}, [el('td', { text: `#${skipped.memberId} ${skipped.name}` }), el('td', { text: skipped.reason })]))
      }
      table.append(tbody)
      body.append(table)
    }
    body.append(el('h4', { text: t('timber.ui.basis-limits') }))
    const notes = el('ul', { class: 'bio-timber-note' })
    for (const note of result.notes ?? []) notes.append(el('li', { text: note }))
    body.append(notes)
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
      body.append(el('div', { class: 'bio-timber-empty', text: t('timber.ui.loading') }))
      return
    }
    const exportDisabled = meta.resultReady !== true
    const noteText = exportDisabled
      ? meta.resultStale === true
        ? t('timber.ui.the-previous-check-result-is-stale-click-run-design-check-again')
        : t('timber.ui.no-result-is-available-click-run-design-check-first-the-report-is-not')
      : t('timber.ui.export-the-check-result-the-user-has-already-run-csv-for-excel')
    const exportErrorNode = el('div', { class: 'bio-timber-error', text: exportError })
    exportErrorNode.hidden = exportError === ''
    const actions = el('div', { class: 'bio-timber-toolbar' })
    for (const [format, label] of [['markdown', 'Markdown'], ['csv', 'CSV'], ['html', 'HTML']]) {
      const button = el('button', {
        class: `bio-timber-btn${format === 'markdown' ? ' primary' : ''}`,
        type: 'button',
        text: t('timber.ui.export-label', { label }),
        disabled: exportDisabled,
      })
      button.addEventListener('click', async () => {
        exportError = ''
        exportErrorNode.textContent = ''
        exportErrorNode.hidden = true
        try {
          // 报告按当前显示单位系统导出（力 + 长度；应力/弯矩派生）。
          const report = await timberApi.report(format, {
            force: forceUnit(),
            length: lengthUnit(),
          })
          download(report.filename, report.content, report.mime)
          api.notify?.(t('timber.ui.exported-filename', { filename: report.filename }), 'info')
        } catch (failure) {
          exportError = failure instanceof Error ? failure.message : String(failure)
          exportErrorNode.textContent = exportError
          exportErrorNode.hidden = false
        }
      })
      actions.append(button)
    }
    body.append(el('p', { class: 'bio-timber-note', text: noteText }), exportErrorNode, actions)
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
    else if (error !== '') body.append(el('div', { class: 'bio-timber-error', text: error }))
    if (tab === 'system') {
      if (systemQuery === null && !loading && !systemAttempted) {
        // 体系/限制是小的只读摘要：首次切页签时自动取一次，不改 queried。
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
    // 验算完成/结果过期：重拉元数据；若用户已经查过，按同一筛选自动刷新当前页。
    void loadMeta().then(() => {
      if (queried && tab !== 'system' && tab !== 'export') void runQuery(0)
      if (tab === 'system' && systemQuery !== null) void runQuery(0)
    })
  }
  const offUnits = subscribeUnitSystem(() => {
    if (meta !== null) render()
  })
  window.addEventListener(TIMBER_CHANGED_EVENT, onChanged)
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
     * 接入平台错误条（供 openTimberResultsDialog 在窗口打开后调用）。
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
      if (!TIMBER_RESULT_TABS.includes(next) || next === tab) return false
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
      window.removeEventListener(TIMBER_CHANGED_EVENT, onChanged)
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

/**
 * 点控制项一行 → 该构件的计算过程（输入/各判据/条文/控制组合/站）。
 *
 * 数据不足时明确说明（未运行验算 / 结果过期 / 整根跳过 / 无可用判据），
 * 不编造步骤。
 */
export async function openMemberDetailDialog(api, memberId) {
  const dialogId = memberDetailDialogId(memberId)
  const existing = focusOpenDialog(dialogId)
  if (existing !== undefined) return existing
  let detail = null
  let failure = ''
  try {
    const response = await timberApi.detail(memberId)
    detail = response.detail ?? null
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const stillOpen = focusOpenDialog(dialogId)
  if (stillOpen !== undefined) return stillOpen
  const content = el('div', { class: 'bio-timber-detail' })
  if (detail === null) {
    const message = t('timber.ui.could-not-load-calculation-steps-for-member-memberid-failure', { memberId: memberId, failure: failure })
    const dialog = openDialog(api, { id: dialogId, title: t('timber.ui.member-memberid-calculation-steps', { memberId: memberId }), content, size: 'wide' })
    // 整体加载失败：平台错误条只在顶部播报一次；旧宿主才写进正文。
    if (typeof dialog.setError === 'function') dialog.setError(message)
    else content.append(el('div', { class: 'bio-timber-error', text: message }))
    addButton(api, dialog.footer, t('timber.ui.close'), () => dialog.close(), { primary: true })
    return dialog
  }
  const design = detail.design
  const member = detail.member
  // 计算过程页签的清理句柄：对话框 onClose 在 block 外执行，必须先声明。
  let offDetailUnits = null
  let flowHandle = null
  let destroyDetailTable = () => {}

  content.append(el('div', { class: 'bio-timber-note', text: `#${memberId} · ${detail.documentName}` }))

  const governingHost = el('div')
  const renderGoverningSummary = () => {
    governingHost.replaceChildren()
    if (governing === null) return
    governingHost.append(
      el('div', { class: 'bio-timber-detail-grid' }, [
        kv(t('timber.ui.governing-station'), t('timber.ui.station-ratio', { station: `${formatNumber(lengthValue(governing.station), 2)} ${lengthUnit()}`, ratio: formatNumber(governing.ratio, 3) })),
        kv(t('timber.ui.governing-combination'), governing.combination),
        kv(t('timber.ui.governing-check'), governing.checkLabel),
        kv(t('timber.ui.provision'), governing.provision),
        kv('D/C', formatDc(governing.dc)),
        kv(
          t('timber.ui.seismic-re'),
          t('timber.ui.seismic-gammare', {
            seismic: governing.seismic === true ? t('timber.ui.yes') : t('timber.ui.no'),
            gammaRE: formatNumber(governing.gammaRE, 2),
          }),
        ),
        kv(t('timber.ui.demand'), displayValue(governing.demand)),
        kv(t('timber.ui.capacity'), displayValue(governing.capacity)),
      ]),
    )
  }
  const governing = member === null ? null : member.governing
  if (detail.resultReady !== true) {
    content.append(
      el('div', { class: 'bio-timber-note', text: t('timber.ui.no-check-result-is-available-yet-design-input-section-material-and') }),
    )
  } else if (member === null) {
    content.append(
      el('div', { class: 'bio-timber-note', text: detail.skipped === null ? t('timber.ui.this-member-has-no-check-result') : t('timber.ui.excluded-from-checking-reason', { reason: detail.skipped.reason }) }),
    )
  } else {
    content.append(el('h4', { text: t('timber.ui.governing-items') }))
    if (governing === null) {
      content.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-member-has-no-usable-checks-insufficient-data-d-c-and') }))
    } else {
      renderGoverningSummary()
      content.append(governingHost)
    }
  }

  content.append(el('h4', { text: t('timber.ui.calculation-steps') }))
  const detailTabs = el('div', { class: 'bio-timber-segmented bio-timber-detail-tabs', role: 'tablist', 'aria-label': t('timber.ui.calculation-flow-view') })
  const pane = el('div', { class: 'bio-timber-detail-pane' })
  const flowSummary = el('div', { class: 'bio-timber-note bio-timber-flow-summary', text: t('timber.ui.click-a-flowchart-node-to-see-its-condition-provision-and-status') })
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
      pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.design-parameters-unavailable-failed-to-read-the-sidecar') }))
      return
    }
    const table = el('table', { class: 'bio-timber-table bio-timber-detail-input-table' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: t('timber.ui.field') }),
          el('th', { text: t('timber.ui.source') }),
          el('th', { text: t('timber.ui.default') }),
          el('th', { text: t('timber.ui.design-group') }),
          el('th', { text: t('timber.ui.member-override') }),
          el('th', { text: t('timber.ui.effective') }),
        ]),
      ]),
    ])
    const body = el('tbody', {})
    for (const field of design.fields) {
      body.append(
        el('tr', {}, [
          el('td', { text: field.label }),
          el('td', { text: sourceLabel(field.source) }),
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
        class: 'bio-timber-note',
        text: t('timber.ui.inheritance-snapshot', {
          memberId,
          groupSuffix:
            design.groupName === undefined ? '' : t('timber.ui.snapshot-group-suffix', { group: design.groupName }),
        }),
      }),
      table,
    )
  }

  /** 截面 / 材料 / 长度：有验算结果用结果构件，否则退回文档输入摘要。 */
  const renderSection = () => {
    if (member !== null) {
      const info = el('div', { class: 'bio-timber-detail-grid' })
      const pairs = [
        [t('timber.ui.section'), t('timber.ui.timber-section-dimensions', { section: member.sectionLabel, b: formatNumber(member.b * 1000, 0), h: formatNumber(member.h * 1000, 0) })],
        [t('timber.ui.grade-group-2'), `${member.grade} / ${member.gradeGroup}`],
        ['ft0 / fc0', `${formatNumber(member.ft0 * stressFactor(), 2)} / ${formatNumber(member.fc0 * stressFactor(), 2)} ${stressUnit()}`],
        ['fm / fv', `${formatNumber(member.fm * stressFactor(), 2)} / ${formatNumber(member.fv * stressFactor(), 2)} ${stressUnit()}`],
        [t('timber.ui.strength-basis'), member.strengthBasis],
        [t('timber.ui.adjustment-factor'), t('timber.ui.strength-strength-e-modulus', { strength: formatNumber(member.adjustments.sizeFactor * member.adjustments.serviceStrengthFactor * member.adjustments.lifeStrengthFactor, 3), modulus: formatNumber(member.adjustments.serviceModulusFactor * member.adjustments.lifeModulusFactor * member.adjustments.moistureModulusFactor, 3) })],
        [t('timber.ui.e-analysis-design'), `${formatNumber(member.elasticModulus / 1e9, 2)} / ${formatNumber(member.designElasticModulus / 1e9, 2)} GPa`],
        ['A', `${formatNumber(member.A * 1e4, 2)} cm²`],
        ['Wx / Wy', `${formatNumber(member.Wx * 1e6, 1)} / ${formatNumber(member.Wy * 1e6, 1)} cm³`],
        ['ix / iy', `${formatNumber(member.ix * 100, 1)} / ${formatNumber(member.iy * 100, 1)} cm`],
        [t('timber.ui.length'), `${formatNumber(lengthValue(member.length), 3)} ${lengthUnit()}`],
        ['l0x / l0y', `${formatNumber(lengthValue(member.l0x), 3)} / ${formatNumber(lengthValue(member.l0y), 3)} ${lengthUnit()}`],
        ['λx / λy', `${formatNumber(member.lambdaX, 1)} / ${formatNumber(member.lambdaY, 1)}`],
        ['φx / φy', `${formatNumber(member.phiX, 3)} / ${formatNumber(member.phiY, 3)}`],
        ['le / λB / φl', `${formatNumber(lengthValue(member.le), 3)} ${lengthUnit()} / ${formatNumber(member.lambdaB, 1)} / ${formatNumber(member.phiL, 3)}`],
        [t('timber.ui.lateral-support'), member.lateralBracing],
      ]
      for (const [label, value] of pairs) {
        info.append(el('div', { class: 'bio-timber-detail-kv' }, [el('span', { text: label }), el('span', { text: String(value) })]))
      }
      pane.append(info)
      if (member.warnings.length > 0) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.notes-warnings', { warnings: member.warnings.join(t('timber.ui.list-separator')) }) }))
      }
      return
    }
    const summary = detail.memberSummary ?? null
    if (summary === null) {
      pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-member-is-not-in-the-current-document-its-section-material') }))
      return
    }
    // 没有验算结果时只展示**输入侧**字段；A/W/λ 等结果量必须等验算，不能编。
    pane.append(
      el('div', {
        class: 'bio-timber-note',
        text: t('timber.ui.this-member-has-no-check-result-yet-below-are-the-document-s-section-2'),
      }),
      el('div', { class: 'bio-timber-detail-grid' }, [
        kv(t('timber.ui.member'), `#${summary.id} ${summary.name}`),
        kv(t('timber.ui.type'), summary.kind),
        kv(t('timber.ui.document-section'), summary.sectionName ?? '—'),
        kv(t('timber.ui.material'), summary.materialName ?? '—'),
        kv(t('timber.ui.length'), `${formatNumber(lengthValue(summary.length), 3)} ${lengthUnit()}`),
        kv(t('timber.ui.design-section'), design?.designSection === null || design?.designSection === undefined ? '—' : JSON.stringify(design.designSection)),
        kv(t('timber.ui.design-group'), design?.groupName ?? '—'),
        kv(t('timber.ui.effective-lengths-lx-ly'), `${formatNumber(lengthValue(design?.Lx), 3)} / ${formatNumber(lengthValue(design?.Ly), 3)} ${lengthUnit()}`),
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
            T: combination.T,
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
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-member-has-no-check-result-so-station-combination-internal') }))
        return
      }
      const rows = forceRows()
      if (rows.length === 0) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.the-check-result-has-no-station-combination-internal-force-data-for') }))
        return
      }
      pane.append(
        el('div', {
          class: 'bio-timber-note',
          text:
            t('timber.ui.internal-forces-used-for-design-checks-at-each-station-combination') +
            t('timber.ui.highlighted-rows-are-the-governing-combination-station-the-d-c-column'),
        }),
      )
      const columns = [
        { key: 'station', label: t('timber.ui.station-unit', { unit: lengthUnit() }), value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '8%', cellClassName: forceCellClass },
        { key: 'combination', label: t('timber.ui.combination'), value: (row) => row.combination, sortable: false, width: '13%', cellClassName: forceCellClass },
        { key: 'N', label: `N(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.N), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'Mx', label: `Mx(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.Mx), 3), numeric: true, width: '11%', cellClassName: forceCellClass },
        { key: 'My', label: `My(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.My), 3), numeric: true, width: '11%', cellClassName: forceCellClass },
        { key: 'Vy', label: `Vy(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vy), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'Vz', label: `Vz(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vz), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'T', label: `T(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.T), 3), numeric: true, width: '9%', cellClassName: forceCellClass },
        { key: 'role', label: t('timber.ui.governing-row'), value: (row) => (isGoverningForce(row) ? t('timber.ui.governing') : ''), sortable: false, width: '8%', cellClassName: forceCellClass },
      ]
      activeDetailTable = createDataTable(api, {
        columns,
        rows,
        rowKey: (row, index) => `force-${index}`,
        ariaLabel: t('timber.ui.internal-forces-used-for-member-memberid', { memberId: memberId }),
        tableId: 'timber.member-detail-forces',
        virtualize: true,
        rowHeight: 24,
        fallbackViewportHeight: 300,
        doc: content.ownerDocument,
      })
      activeDetailTable.element.classList.add('bio-timber-fill-table')
      pane.append(activeDetailTable.element)
      if (rows.length > 800) {
        pageNote = el('div', { class: 'bio-timber-note', text: t('timber.ui.many-internal-force-records-showing-only-the-first-800-rows-a-single') })
        pane.append(pageNote)
      }
    }

    let pageNote = null

    /**
     * 判据需求/能力的显示单位：后端给规范化符号（Pa/1），这里映射到当前
     * UI 单位系统；未知单位必须显示 `—`，不拿别的判据的单位顶上。
     */
    const checkUnitText = (unit) => {
      if (unit === 'Pa') return stressUnit()
      if (unit === 'N') return forceUnit()
      if (unit === 'N·m') return momentUnit()
      if (unit === '1' || unit === '-' || unit === '' || unit === null || unit === undefined) return '—'
      return unit
    }
    /** 按单位把 SI 值换算成显示值；未知单位保留原值（单位列已给 `—`）。 */
    const checkValueText = (value, unit) => {
      if (value === null || value === undefined) return '—'
      if (typeof value !== 'number' || !Number.isFinite(value)) return displayValue(value)
      if (unit === 'Pa') return formatNumber(value * stressFactor(), 4)
      if (unit === 'N') return formatNumber(value * forceFactor(), 3)
      if (unit === 'N·m') return formatNumber(value * momentFactor(), 3)
      return formatNumber(value, 4)
    }

    const renderChecksTable = () => {
      if (member === null) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-member-has-no-check-result-so-check-details-cannot-be-listed-no') }))
        return
      }
      const rows = flattenCheckRows(member)
      if (rows.length === 0) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.the-check-result-has-no-station-combination-check-data-for-this-member') }))
        return
      }
      // 全部行单位一致时把单位写进表头（例如 `需求 (MPa)`）；混合单位时表头
      // 说明“单位见行”，由「单位」列逐行给出——不能把多数量纲合并成一个表头。
      const unitTexts = [...new Set(rows.map((row) => checkUnitText(row.unit)))]
      const knownUnits = unitTexts.filter((text) => text !== '—')
      const headerUnit = unitTexts.length === 1 && knownUnits.length === 1 ? knownUnits[0] : ''
      const demandLabel = headerUnit === '' ? t('timber.ui.demand-unit-in-row') : t('timber.ui.demand-unit', { unit: headerUnit })
      const capacityLabel = headerUnit === '' ? t('timber.ui.capacity-unit-in-row') : t('timber.ui.capacity-unit', { unit: headerUnit })
      const columns = [
        { key: 'station', label: t('timber.ui.station-unit', { unit: lengthUnit() }), value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '6%' },
        { key: 'combination', label: t('timber.ui.combination'), value: (row) => row.combination, sortable: false, width: '8%' },
        { key: 'check', label: t('timber.ui.check'), value: (row) => row.label, sortable: false, width: '16%' },
        { key: 'provision', label: t('timber.ui.provision'), value: (row) => row.provision, sortable: false, width: '12%' },
        { key: 'demand', label: demandLabel, value: (row) => checkValueText(row.demand, row.unit), numeric: true, width: '9%' },
        { key: 'capacity', label: capacityLabel, value: (row) => checkValueText(row.capacity, row.unit), numeric: true, width: '9%' },
        { key: 'unit', label: t('timber.ui.unit'), value: (row) => checkUnitText(row.unit), sortable: false, width: '6%' },
        { key: 'dc', label: 'D/C', value: (row) => formatDc(row.dc), numeric: true, width: '6%' },
        { key: 'status', label: t('timber.ui.status'), value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
        { key: 'inputs', label: t('timber.ui.input-snapshot'), value: (row) => compactJson(row.inputs), sortable: false, width: '22%' },
      ]
      activeDetailTable = createDataTable(api, {
        columns,
        rows,
        rowKey: (_row, index) => `check-${index}`,
        ariaLabel: t('timber.ui.calculation-steps-for-each-check-of-member-memberid', { memberId: memberId }),
        tableId: 'timber.member-detail',
        virtualize: true,
        rowHeight: 24,
        fallbackViewportHeight: 300,
        doc: content.ownerDocument,
      })
      activeDetailTable.element.classList.add('bio-timber-fill-table')
      pane.append(
        el('div', {
          class: 'bio-timber-note',
          text:
            t('timber.ui.demand-capacity-are-converted-per-the-unit-column-stresses-follow-the') +
            t('timber.ui.d-c-is-for-comparison-only-and-does-not-replace-code-provisions'),
        }),
        activeDetailTable.element,
      )
      if (rows.length > 800) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.many-check-records-showing-only-the-first-800-rows-a-single-member') }))
      }
    }

    const renderFlow = () => {
      const flow = detail.flow
      if (flow === null || flow === undefined || !Array.isArray(flow.nodes) || flow.nodes.length === 0) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.no-flowchart-data-is-available-the-result-lacks-checks-paths-no-flow') }))
        return
      }
      const flowBox = el('div', { class: 'bio-design-flow' })
      pane.append(
        el('div', {
          class: 'bio-timber-note',
          text:
            t('timber.ui.full-design-check-flow-highlighted-actual-path-of-this-member-s') +
            t('timber.ui.actual-path-taken-nodes-out-of-total-total', { taken: flow.path?.length ?? 0, total: flow.nodes.length }),
        }),
        flowBox,
        flowSummary,
      )
      flowHandle = renderDesignFlow(flowBox, flow, {
        doc: content.ownerDocument,
        onNodeClick: (node) => showFlowNode(node),
      })
      if (flowHandle === null) {
        pane.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-host-cannot-draw-the-svg-flowchart') }))
      }
    }

    const showFlowNode = (node) => {
      const status = node.status === 'pass' ? t('timber.ui.pass') : node.status === 'fail' ? t('timber.ui.fail') : node.status === 'skipped' ? t('timber.ui.skipped') : node.status === 'not-run' ? t('timber.ui.not-taken') : node.status === 'not-applicable' ? t('timber.ui.n-a') : '—'
      const lines = [t('timber.ui.node-label-status', { label: node.label, status })]
      if (typeof node.condition === 'string' && node.condition !== '') lines.push(t('timber.ui.condition-condition', { condition: node.condition }))
      if (typeof node.provision === 'string' && node.provision !== '') lines.push(t('timber.ui.provision-provision', { provision: node.provision }))
      if (typeof node.dc === 'number') lines.push(t('timber.ui.dc-colon', { dc: formatDc(node.dc) }))
      if (typeof node.reason === 'string' && node.reason !== '') lines.push(t('timber.ui.reason-reason', { reason: node.reason }))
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
        ['input', t('timber.ui.design-input')],
        ['section', t('timber.ui.section-material-length')],
        ['flow', t('timber.ui.design-check-flowchart')],
        ['forces', t('timber.ui.design-internal-forces')],
        ['checks', t('timber.ui.check-details')],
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
    if (member !== null && (member.stations ?? []).length === 0) {
      content.append(el('div', { class: 'bio-timber-note', text: t('timber.ui.this-member-has-governing-items-but-no-station-level-details') }))
    }
  // 计算过程是「宽表 + 长内容」：宽度用 wide(720)，表格在 body 内横向滚动；
  // 高度不写死，内容长时由 body 滚动（规范 §4.4 的 auto 高度口径）。
  const dialog = openDialog(api, {
    id: dialogId,
    title: t('timber.ui.member-memberid-calculation-steps', { memberId: memberId }),
    content,
    size: 'wide',
    onClose: () => {
      if (typeof offDetailUnits === 'function') offDetailUnits()
      offDetailUnits = null
      if (flowHandle !== null) flowHandle.destroy?.()
      destroyDetailTable()
    },
  })
  addButton(api, dialog.footer, t('timber.ui.close'), () => dialog.close(), { primary: true })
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
  for (const memberCheck of member.memberChecks ?? []) {
    for (const check of memberCheck.checks ?? []) {
      const at = check?.inputs?.maxAt
      rows.push({
        station: typeof at === 'number' && Number.isFinite(at) ? at : 0,
        combination: memberCheck.combination,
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
    { class: 'bio-timber-select', 'aria-label': label },
    options.map(([optionValue, optionLabel]) =>
      el('option', { value: optionValue, text: optionLabel, selected: String(value) === optionValue }),
    ),
  )
  select.addEventListener('change', () => onChange(select.value))
  return select
}

function labeled(label, control) {
  return el('label', { class: 'bio-timber-filter' }, [
    el('span', { class: 'bio-timber-filter-label', text: label }),
    control,
  ])
}

function kv(label, value) {
  return el('div', { class: 'bio-timber-detail-kv' }, [
    el('span', { text: label }),
    el('span', { text: String(value) }),
  ])
}

function sourceLabel(source) {
  if (source === 'override') return t('timber.ui.member-override')
  if (source === 'group') return t('timber.ui.design-group')
  return t('timber.ui.preferences')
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
    .join(t('timber.ui.comma-separator'))
  return entries.length > 6 ? `${text}…` : text
}

/** SVG 图表（散点 / 柱状 / 直方图）。 */
function chartElement(stats, chartType) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'bio-timber-chart')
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
  // 坐标轴
  add('line', { class: 'bio-timber-chart-axis', x1: padding, y1: padding, x2: padding, y2: padding + plotHeight })
  add('line', { class: 'bio-timber-chart-axis', x1: padding, y1: padding + plotHeight, x2: padding + plotWidth, y2: padding + plotHeight })
  // 纵轴刻度（含 1.0 限值）
  const ticks = [0, 0.25, 0.5, 0.75, 1, axisMax].filter((value, index, list) => value <= axisMax && list.indexOf(value) === index)
  for (const value of ticks) {
    const y = padding + plotHeight * (1 - value / axisMax)
    add('line', { class: 'bio-timber-chart-axis', x1: padding, y1: y, x2: padding + plotWidth, y2: y, opacity: 0.25 })
    add('text', { x: 4, y: y + 3 }, value.toFixed(2))
  }
  if (axisMax >= 1) {
    const limitY = padding + plotHeight * (1 - 1 / axisMax)
    add('line', { class: 'bio-timber-chart-limit', x1: padding, y1: limitY, x2: padding + plotWidth, y2: limitY })
    add('text', { x: padding + plotWidth - 52, y: limitY - 4 }, 'D/C = 1.0')
  }

  if (chartType === 'scatter') {
    const geometry = scatterPoints(stats.points, { width, height, padding })
    for (const point of geometry.points) {
      const tone = point.status === 'skipped' ? 'is-muted' : `is-${dcTone(point.dc)}`
      const circle = add('circle', { class: `bio-timber-chart-point ${tone}`, cx: point.x, cy: point.y, r: 3 })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${point.memberId} ${point.name}　D/C ${formatDc(point.dc)}`
      circle.append(title)
    }
  } else if (chartType === 'bar') {
    const geometry = barRects(stats.points, { width, height, padding })
    for (const bar of geometry.bars) {
      const tone = bar.status === 'skipped' ? 'is-muted' : `is-${dcTone(bar.dc)}`
      const rect = add('rect', { class: `bio-timber-chart-bar ${tone}`, x: bar.x, y: bar.y, width: bar.width, height: bar.height })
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
      const rect = add('rect', { class: `bio-timber-chart-bin is-${dcTone(binValue)}`, x: bin.x, y: bin.y, width: bin.width, height: bin.height })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = t('timber.ui.from-to-count-members', { from: bin.from, to: bin.to === null ? '∞' : bin.to, count: bin.count })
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

/**
 * 打开「木结构设计结果」对话框。
 *
 * P333：**不再**在右上角放「刷新」「运行验算」；数据入口是筛选栏的「查询」。
 *
 * @param {object} api 客户端 facade
 * @param {{tab?: 'governing'|'table'|'stats'|'system'|'export'}} [options]
 */
export function openTimberResultsDialog(api, options = {}) {
  const existing = focusOpenDialog(RESULTS_DIALOG_ID)
  if (existing !== undefined) {
    if (options?.tab !== undefined) activeResultsView?.setTab(options.tab)
    return existing
  }
  const view = createTimberResultsView(api)
  activeResultsView = view
  const dialog = openDialog(api, {
    id: RESULTS_DIALOG_ID,
    title: t('timber.ui.timber-design-results'),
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
  addButton(api, dialog.footer, t('timber.ui.close'), () => dialog.close(), { primary: true })
  return dialog
}
