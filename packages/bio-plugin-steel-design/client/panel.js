/**
 * 「钢结构设计结果」对话框（P308 起不注册右栏面板，P333 改为**按需查询**）。
 *
 * ## 页签
 *
 * | 页签 | 内容 |
 * |---|---|
 * | 控制项 | 每根构件一行：控制站/组合/判据/条文/D-C；点行看计算过程 |
 * | 结果表 | 逐站×组合：N/Mx/My/Vy/Vz/D-C/判据/条文/状态 |
 * | D/C 统计 | 散点 / 柱状 / 直方图可切换；均值/最大/超限数/分位数 |
 * | 体系/限制 | systemChecks、整根跳过的构件、报告限制 |
 *
 * ## 为什么不再打开即加载
 *
 * 旧实现打开对话框就 `GET /api/steel/state`，响应里带整份 result（每构件×
 * 每站×每组合×每条判据）。上万构件时一次几十 MB，对话框直接卡死。
 *
 * P333 起：
 *  - 打开时只拉 `/api/steel/query?view=filters`（候选值 + 构件数，**不含行**）；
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
 * 结果对话框**不再有** D/C 云图页签。云图入口只在「钢结构」Ribbon；运行验算
 * 成功后会自动切到三维 `resultColor` 视图，没有 provider/旧宿主时退回提示。
 *
 * 数据来自 `/api/steel/*`（服务端权威）。运行验算**只**由用户点 Ribbon 按钮
 * 触发；对话框不自动求解、不自动验算。
 */

import { steelApi } from './api.js'
import { switchToCloudView, waitForCloudReady } from './cloud-view.js'
import { createDataTable } from './data-table.js'
import {
  dcTone,
  formatDc,
  formatNumber,
  formatSummary,
  responseSummaryOf,
  statusLabel,
} from './logic.js'
import { createRunProgressDialog } from './progress-dialog.js'
import { STEEL_UTILIZATION_PROVIDER_ID } from './result-color.js'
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
export const STEEL_CHANGED_EVENT = 'bio:steel-changed'

/** 对话框页签白名单：Ribbon 命令与页签按钮同源（P333 移除 cloud）。 */
export const STEEL_RESULT_TABS = Object.freeze(['governing', 'table', 'stats', 'system'])

/** 每页行数（服务端上限 500；查询接口的默认值也是 200）。 */
const PAGE_SIZE = 200

const STATUS_LABELS = Object.freeze({ pass: '通过', fail: '失败', skipped: '跳过' })

function chip(text, tone = 'muted') {
  return el('span', { class: `bio-steel-chip ${tone}`, text })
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
  return formatSummary(meta.summary, meta.memberCount)
}

/**
 * 运行验算（用户动作）。任何失败都返回 `{ok:false,message}`，不抛给功能区。
 *
 * P333：先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数），完成后
 * 自动关闭并 toast 成功/失败；成功后自动尝试切到三维 D/C 云图。
 */
export async function runSteelDesign(api, options = {}) {
  const {
    memberCount = null,
    progress: withProgress = true,
    allowLargePrompt = true,
    ...runOptions
  } = options
  let allowLarge = runOptions.allowLarge === true
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const progress = withProgress === true ? createRunProgressDialog(api, { memberCount }) : null
    try {
      const response = await steelApi.run({
        ...runOptions,
        ...(allowLarge ? { allowLarge: true } : {}),
      })
      const summary = responseSummaryOf(response)
      const message = `钢结构验算完成：${summaryTextOf(summary)}`
      // 先广播：结果对话框/provider 都是这条事件的订阅者。
      window.dispatchEvent(new CustomEvent(STEEL_CHANGED_EVENT, { detail: { source: 'run' } }))
      if (progress !== null) progress.success(message)
      else
        api.notify?.(
          message,
          (summary?.failedMemberCount ?? summary?.failCount ?? 0) > 0 ? 'warn' : 'info',
        )
      // P333：验算成功自动触发 D/C 云图（三维 resultColor）。
      // 先等 provider 把新结果刷进缓存，否则切过去会闪一条"暂无结果"。
      await waitForCloudReady(api, STEEL_UTILIZATION_PROVIDER_ID)
      const switched = switchToCloudView(api, STEEL_UTILIZATION_PROVIDER_ID)
      if (!switched) {
        api.notify?.(
          '已完成验算，但当前宿主不支持三维 D/C 云图；可在结果对话框「D/C 统计」查看分布。',
          'warn',
        )
      }
      return { ok: true, summary, result: response.result, cloud: switched }
    } catch (error) {
      // B-13：默认范围超限时服务端给 413 + 可操作收窄方式；只有用户明确
      // 确认"仍要全量"才带 allowLarge 重试一次（不静默降级、不自动全量）。
      if (
        error?.code === 'steel-scope-too-large' &&
        !allowLarge &&
        allowLargePrompt === true &&
        attempt === 0
      ) {
        progress?.close()
        const confirm = confirmOf(api)
        if (confirm !== null) {
          let accepted = false
          try {
            accepted = await confirm(
              `${error.message}\n\n仍要显式全量运行吗？可能耗时数分钟并占用大量服务端内存。`,
            )
          } catch {
            accepted = false
          }
          if (accepted === true) {
            allowLarge = true
            continue
          }
        }
      }
      const detail = error instanceof Error ? error.message : String(error)
      const message = `钢结构验算失败：${detail}`
      if (progress !== null) progress.fail(message)
      else api.notify?.(message, 'error')
      return { ok: false, message }
    }
  }
  return { ok: false, message: '钢结构验算失败：范围确认后仍未完成。' }
}

/**
 * 宿主确认能力（P155 口径）：优先 `api.ui.confirm`（消息对话框，参数是
 * `{ id, title, message, confirmLabel, cancelLabel, tone }` 对象），其次保留
 * 旧宿主 `api.confirm(message)` 兜底；都没有则不提供。
 *
 * 不能把字符串直接传给 `api.ui.confirm`：生产宿主要求选项对象，传字符串会
 * 被当成无效参数，导致全量运行确认框永远不出现（B-13 审计修订）。
 */
function confirmOf(api) {
  if (api !== null && typeof api === 'object') {
    if (api.ui !== null && typeof api.ui === 'object' && typeof api.ui.confirm === 'function') {
      return (message) =>
        api.ui.confirm({
          id: 'bio-steel.run.allow-large',
          title: '全量运行确认',
          message,
          confirmLabel: '全量运行',
          cancelLabel: '取消',
          tone: 'danger',
        })
    }
    if (typeof api.confirm === 'function') return (message) => api.confirm(message)
  }
  return null
}

/** `runSteelDesign` 的摘要（B-14 构件级主指标）。 */
function summaryTextOf(summary) {
  if (summary === null || summary === undefined) return '无汇总'
  return formatSummary(summary)
}

/**
 * 创建结果视图（挂进对话框）。返回 `{root, tab, setTab, reload, dispose}`。
 *
 * 打开时只拉筛选元数据；`reload()` 只重拉元数据，不自动查询行。
 */
export function createSteelResultsView(api) {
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
  const root = el('div', { class: 'bio-steel-panel' })
  const head = el('div', { class: 'bio-steel-panel-head' })
  const tabs = el('div', { class: 'bio-tab-bar bio-steel-tabs' })
  const body = el('div', { class: 'bio-steel-panel-body' })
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
      const response = await steelApi.filters()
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
        const response = await steelApi.query({ ...requested, offset: 0, limit: PAGE_SIZE })
        systemQuery = response.query ?? null
      } else {
        const response = await steelApi.query({ ...requested, offset, limit: PAGE_SIZE })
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
        el('div', { style: 'font-weight:600', text: '钢结构设计（GB 50017-2017）' }),
        el('div', { class: 'bio-steel-note', text: summaryLine(meta) }),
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
        class: `bio-tab bio-steel-tab${tab === id ? ' is-active' : ''}`,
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

  /** 六维筛选栏（构件范围/材料/截面/编组/状态/组合 + 搜索 + 查询）。 */
  const renderToolbar = () => {
    const facets = meta?.facets ?? { materials: [], sections: [], groups: [], statuses: [], combinations: [] }
    const toolbar = el('div', { class: 'bio-steel-toolbar' })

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
    const combination = selectField(
      '组合',
      optionsOf(facets.combinations, '全部组合'),
      draft.combination,
      (value) => {
        draft = { ...draft, combination: value }
      },
    )
    const query = el('input', {
      class: 'bio-steel-input',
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
    const run = el('button', { class: 'bio-steel-btn primary', type: 'button', text: loading ? '查询中…' : '查询' })
    if (loading) run.disabled = true
    run.addEventListener('click', () => applyAndQuery())
    const clear = el('button', { class: 'bio-steel-btn', type: 'button', text: '清除筛选' })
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
        el('div', { class: 'bio-steel-note', style: 'flex-basis:100%', text: '当前没有选中构件：查询结果将为空。请先在三维视图中选择构件。' }),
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
    const pagerNode = el('div', { class: 'bio-steel-pager' }, [
      el('span', { text: `共 ${total} 行 · 当前 ${shown === 0 ? 0 : offset + 1}–${offset + shown}` }),
    ])
    const previous = el('button', { class: 'bio-steel-btn', type: 'button', text: '上一页' })
    previous.disabled = offset <= 0 || loading
    previous.addEventListener('click', () => {
      if (offset <= 0 || loading) return
      void runQuery(Math.max(0, offset - PAGE_SIZE))
    })
    const next = el('button', { class: 'bio-steel-btn', type: 'button', text: '下一页' })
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
    el('div', { class: 'bio-steel-empty' }, [
      el('div', { text: message }),
      el('div', { class: 'bio-steel-note', text: '结果对话框打开时不会加载构件/控制项/结果表；选择筛选项后点「查询」才取数（默认每页 200 行）。' }),
    ])

  const renderGoverning = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? '设置筛选项后点「查询」查看控制项。' : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-steel-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-steel-empty' }, [
          el('div', { text: summaryLine(lastQuery) }),
          el('div', { class: 'bio-steel-note', text: '没有可查询的验算结果；运行验算后重新查询。' }),
        ]),
      )
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-steel-empty', text: '筛选条件下没有控制项。放宽条件或清除筛选后重试。' }))
      return
    }
    const columns = [
      { key: 'member', label: '构件', value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '14%' },
      { key: 'section', label: '截面', value: (row) => row.section, sortable: false, width: '12%' },
      { key: 'material', label: '材料', value: (row) => row.material, sortable: false, width: '7%' },
      { key: 'group', label: '编组', value: (row) => row.group, sortable: false, width: '10%' },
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
        label: `控制站(${lengthUnit()})`,
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => Number(lengthValue(row.station)),
        width: '9%',
      },
      { key: 'combination', label: '组合', value: (row) => row.combination ?? '—', sortable: false, width: '10%' },
      {
        key: 'check',
        label: '控制判据',
        value: (row) => row.checkLabel ?? row.checkId ?? '—',
        sortable: false,
        width: '14%',
      },
      { key: 'provision', label: '条文', value: (row) => row.provision ?? '—', sortable: false, width: '11%' },
      {
        key: 'dc',
        label: 'D/C',
        value: (row) => formatDc(row.dc),
        numeric: true,
        sortValue: (row) => (typeof row.dc === 'number' ? row.dc : null),
        cellClassName: (_value, row) => `is-dc is-${toneOf(row)}`,
        width: '7%',
      },
      { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `governing-${row.memberId}`,
      ariaLabel: '钢结构控制项',
      tableId: 'steel.governing',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-steel-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderTable = () => {
    if (!queried) {
      body.append(renderPrompt(meta?.resultReady === true ? '设置筛选项后点「查询」查看逐站结果表。' : summaryLine(meta)))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-steel-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-steel-empty', text: summaryLine(lastQuery) }))
      return
    }
    const rows = Array.isArray(lastQuery.rows) ? lastQuery.rows : []
    if (rows.length === 0) {
      body.append(el('div', { class: 'bio-steel-empty', text: '筛选条件下没有逐站结果。' }))
      return
    }
    const columns = [
      { key: 'member', label: '构件', value: (row) => `#${row.memberId} ${row.name}`, sortable: false, width: '11%' },
      {
        key: 'station',
        label: `站(${lengthUnit()})`,
        value: (row) => formatNumber(lengthValue(row.station), 2),
        numeric: true,
        sortValue: (row) => Number(lengthValue(row.station)),
        width: '7%',
      },
      { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '10%' },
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
      { key: 'check', label: '控制判据', value: (row) => row.checkLabel ?? row.checkId ?? '—', sortable: false, width: '13%' },
      { key: 'provision', label: '条文', value: (row) => row.provision ?? '—', sortable: false, width: '11%' },
      { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
    ]
    activeTable = createDataTable(api, {
      columns,
      rows,
      rowKey: (row) => `station-${row.memberId}-${row.station}-${row.combination}`,
      ariaLabel: '钢结构设计逐站结果',
      tableId: 'steel.station-results',
      virtualize: true,
      rowHeight: 26,
      fallbackViewportHeight: 360,
      onRowClick: (row) => openMemberDetailDialog(api, row.memberId),
      doc: root.ownerDocument,
    })
    activeTable.element.classList.add('bio-steel-fill-table')
    body.append(activeTable.element, pager(lastQuery))
  }

  const renderStats = () => {
    if (!queried) {
      body.append(renderPrompt('设置筛选项后点「查询」查看 D/C 统计。'))
      return
    }
    if (loading && lastQuery === null) {
      body.append(el('div', { class: 'bio-steel-empty', text: '查询中…' }))
      return
    }
    if (lastQuery?.resultReady !== true) {
      body.append(el('div', { class: 'bio-steel-empty', text: summaryLine(lastQuery) }))
      return
    }
    const stats = lastQuery.stats
    if (stats === null || stats === undefined) {
      body.append(el('div', { class: 'bio-steel-empty', text: '当前查询没有统计数据。' }))
      return
    }
    if (stats.checkedCount === 0) {
      body.append(
        el('div', { class: 'bio-steel-empty' }, [
          el('div', { text: '筛选结果里没有可统计的 D/C（可能全部未参与验算）。' }),
          el('div', { class: 'bio-steel-note', text: `共 ${stats.count} 根构件，其中 0 根有有限 D/C。` }),
        ]),
      )
      return
    }
    const segmented = el('div', { class: 'bio-steel-segmented', role: 'group', 'aria-label': 'D/C 统计图类型' })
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
    const cards = el('div', { class: 'bio-steel-stat-cards' })
    for (const card of statCards(stats)) {
      cards.append(
        el('div', { class: 'bio-steel-stat-card' }, [
          el('b', { text: card.value }),
          el('span', { text: card.label }),
        ]),
      )
    }
    const chart = chartElement(stats, chartType)
    body.append(
      el('div', { class: 'bio-steel-stats' }, [
        segmented,
        cards,
        chart,
        el('div', {
          class: 'bio-steel-note',
          text:
            `统计口径：每根构件一个包络 D/C（与 D/C 云图一致）；超限按 D/C > 1 计。` +
            (stats.pointsTruncated === true ? '散点/柱状图只画前 2000 个点，统计数字覆盖全部。' : ''),
        }),
      ]),
    )
  }

  const renderSystem = () => {
    if (systemQuery === null) {
      const retry = el('button', { class: 'bio-steel-btn', type: 'button', text: '重试' })
      retry.addEventListener('click', () => {
        applied = { ...draft }
        void runQuery(0)
      })
      body.append(
        el('div', { class: 'bio-steel-empty' }, [
          el('div', { text: loading ? '读取中…' : error !== '' ? '体系/限制信息读取失败，请重试。' : '点「查询」载入体系/限制信息。' }),
          ...(loading ? [] : [retry]),
        ]),
      )
      return
    }
    const result = systemQuery
    if (result.resultReady !== true) {
      body.append(
        el('div', { class: 'bio-steel-empty' }, [
          el('div', { text: summaryLine(result) }),
          el('div', { class: 'bio-steel-note', text: '没有可用的验算结果，无法列出体系级检查。' }),
        ]),
      )
      return
    }
    body.append(el('h4', { text: '体系级 / 超范围项' }))
    for (const check of result.systemChecks ?? []) {
      body.append(
        el('div', { class: 'bio-steel-note', style: 'margin-bottom:var(--bio-space-2)' }, [
          el('div', {}, [
            chip(statusLabel(check.status), check.status === 'fail' ? 'error' : 'muted'),
            ` ${check.label}（${check.provision}）`,
          ]),
          el('div', { text: check.reason ?? '' }),
        ]),
      )
    }
    if ((result.skippedMembers ?? []).length > 0) {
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
    for (const note of result.notes ?? []) notes.append(el('li', { text: note }))
    body.append(notes)
  }

  const render = () => {
    if (disposed) return
    renderHead()
    renderTabs()
    destroyActiveTable()
    body.replaceChildren()
    if (error !== '') body.append(el('div', { class: 'bio-steel-error', text: error }))
    if (tab === 'system') {
      if (systemQuery === null && !loading && !systemAttempted) {
        // 体系/限制是小的只读摘要：首次切页签时自动取一次，不改 queried。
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
    // 验算完成/结果过期：重拉元数据；若用户已经查过，按同一筛选自动刷新当前页。
    void loadMeta().then(() => {
      if (queried && tab !== 'system') void runQuery(0)
      if (tab === 'system' && systemQuery !== null) void runQuery(0)
    })
  }
  const offUnits = subscribeUnitSystem(() => {
    if (meta !== null) render()
  })
  window.addEventListener(STEEL_CHANGED_EVENT, onChanged)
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
      if (!STEEL_RESULT_TABS.includes(next) || next === tab) return false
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
      window.removeEventListener(STEEL_CHANGED_EVENT, onChanged)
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
  let detail = null
  let failure = ''
  try {
    const response = await steelApi.detail(memberId)
    detail = response.detail ?? null
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const content = el('div', { class: 'bio-steel-detail' })
  if (detail === null) {
    content.append(el('div', { class: 'bio-steel-error', text: `构件 #${memberId} 计算过程读取失败：${failure}` }))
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

  content.append(el('div', { class: 'bio-steel-note', text: `#${memberId} · ${detail.documentName}` }))

  const governingHost = el('div')
  const renderGoverningSummary = () => {
    governingHost.replaceChildren()
    if (governing === null) return
    governingHost.append(
      el('div', { class: 'bio-steel-detail-grid' }, [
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
      el('div', { class: 'bio-steel-note', text: '还没有可用的验算结果：设计输入/截面材料长度仍可查看，但判据与 D/C 需要先运行验算。' }),
    )
  } else if (typeof detail.recomputeError === 'string' && detail.recomputeError !== '') {
    content.append(
      el('div', {
        class: 'bio-steel-error',
        text: `该构件的逐判据明细重算失败：${detail.recomputeError}。整体结果摘要仍有效；请检查当前求解/派生模型状态后重试。`,
      }),
    )
  } else if (member === null) {
    content.append(
      el('div', { class: 'bio-steel-note', text: detail.skipped === null ? '该构件没有验算结果。' : `未参与验算：${detail.skipped.reason}` }),
    )
  } else {
    content.append(el('h4', { text: '控制项' }))
    if (governing === null) {
      content.append(el('div', { class: 'bio-steel-note', text: '该构件没有可用判据（数据不足），无法给出 D/C 与计算步骤。' }))
    } else {
      renderGoverningSummary()
      content.append(governingHost)
    }
  }

  content.append(el('h4', { text: '计算过程' }))
  const detailTabs = el('div', { class: 'bio-steel-segmented bio-steel-detail-tabs', role: 'tablist', 'aria-label': '计算过程视图' })
  const pane = el('div', { class: 'bio-steel-detail-pane' })
  const flowSummary = el('div', { class: 'bio-steel-note bio-steel-flow-summary', text: '点击流程图节点查看条件、条文与状态。' })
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
      pane.append(el('div', { class: 'bio-steel-note', text: '设计参数不可用（sidecar 读取失败）。' }))
      return
    }
    const table = el('table', { class: 'bio-steel-table bio-steel-detail-input-table' }, [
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
        class: 'bio-steel-note',
        text: `三层继承（构件覆盖 > 设计组 > 首选项）后的生效参数；构件 #${memberId}${design.groupName === undefined ? '' : ` · 设计组「${design.groupName}」`}。`,
      }),
      table,
    )
  }

  /** 截面 / 材料 / 长度：有验算结果用结果构件，否则退回文档输入摘要。 */
  const renderSection = () => {
    if (member !== null) {
      const info = el('div', { class: 'bio-steel-detail-grid' })
      const pairs = [
        ['截面', member.sectionLabel],
        ['牌号', member.grade],
        ['截面分类', member.sectionClass],
        ['fy / f', `${formatNumber(member.fy * stressFactor(), 1)} / ${formatNumber(member.f * stressFactor(), 1)} ${stressUnit()}`],
        ['A', `${formatNumber(member.A * 1e4, 2)} cm²`],
        ['Wx / Wy', `${formatNumber(member.Wx * 1e6, 1)} / ${formatNumber(member.Wy * 1e6, 1)} cm³`],
        ['ix / iy', `${formatNumber(member.ix * 100, 1)} / ${formatNumber(member.iy * 100, 1)} cm`],
        ['长度', `${formatNumber(lengthValue(member.length), 3)} ${lengthUnit()}`],
        ['l0x / l0y', `${formatNumber(lengthValue(member.l0x), 3)} / ${formatNumber(lengthValue(member.l0y), 3)} ${lengthUnit()}`],
        ['λx / λy', `${formatNumber(member.lambdaX, 1)} / ${formatNumber(member.lambdaY, 1)}`],
        ['稳定曲线', `${member.curveX} / ${member.curveY}`],
        ['厚度', `${formatNumber(member.thicknessMm, 2)} mm`],
      ]
      for (const [label, value] of pairs) {
        info.append(el('div', { class: 'bio-steel-detail-kv' }, [el('span', { text: label }), el('span', { text: String(value) })]))
      }
      pane.append(info)
      if (member.warnings.length > 0) {
        pane.append(el('div', { class: 'bio-steel-note', text: `提示：${member.warnings.join('；')}` }))
      }
      return
    }
    const summary = detail.memberSummary ?? null
    if (summary === null) {
      pane.append(el('div', { class: 'bio-steel-note', text: '该构件不在当前文档里，无法给出截面/材料/长度。' }))
      return
    }
    // 没有验算结果时只展示**输入侧**字段；A/W/λ 等结果量必须等验算，不能编。
    pane.append(
      el('div', {
        class: 'bio-steel-note',
        text: '该构件尚未产生验算结果：以下为文档输入侧的截面/材料/长度；A/W/λ 等验算量需先运行验算。',
      }),
      el('div', { class: 'bio-steel-detail-grid' }, [
        kv('构件', `#${summary.id} ${summary.name}`),
        kv('类型', summary.kind),
        kv('文档截面', summary.sectionName ?? '—'),
        kv('材料', summary.materialName ?? '—'),
        kv('长度', `${formatNumber(lengthValue(summary.length), 3)} ${lengthUnit()}`),
        kv('设计截面', design?.designSection === null || design?.designSection === undefined ? '—' : JSON.stringify(design.designSection)),
        kv('设计组', design?.groupName ?? '—'),
        kv('计算长度 Lx / Ly', `${formatNumber(lengthValue(design?.Lx), 3)} / ${formatNumber(lengthValue(design?.Ly), 3)} ${lengthUnit()}`),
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
        pane.append(el('div', { class: 'bio-steel-note', text: '该构件没有验算结果，无法给出用于验算的站/组合内力（不伪造内力）。' }))
        return
      }
      const rows = forceRows()
      if (rows.length === 0) {
        pane.append(el('div', { class: 'bio-steel-note', text: '验算结果里没有该构件的站/组合内力数据（不伪造内力）。' }))
        return
      }
      pane.append(
        el('div', {
          class: 'bio-steel-note',
          text:
            '下表为该构件各站×组合用于验算的内力（SI 换算到当前单位）；' +
            '高亮行是控制组合/控制站。D/C 列只作定位，判据见「判据明细」。',
        }),
      )
      const columns = [
        { key: 'station', label: `站(${lengthUnit()})`, value: (row) => formatNumber(lengthValue(row.station), 2), numeric: true, width: '8%', cellClassName: forceCellClass },
        { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '13%', cellClassName: forceCellClass },
        { key: 'N', label: `N(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.N), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'Mx', label: `Mx(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.Mx), 3), numeric: true, width: '11%', cellClassName: forceCellClass },
        { key: 'My', label: `My(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.My), 3), numeric: true, width: '11%', cellClassName: forceCellClass },
        { key: 'Vy', label: `Vy(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vy), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'Vz', label: `Vz(${forceUnit()})`, value: (row) => formatNumber(forceValue(row.Vz), 2), numeric: true, width: '10%', cellClassName: forceCellClass },
        { key: 'T', label: `T(${momentUnit()})`, value: (row) => formatNumber(momentValue(row.T), 3), numeric: true, width: '9%', cellClassName: forceCellClass },
        { key: 'role', label: '控制行', value: (row) => (isGoverningForce(row) ? '★ 控制' : ''), sortable: false, width: '8%', cellClassName: forceCellClass },
      ]
      activeDetailTable = createDataTable(api, {
        columns,
        rows,
        rowKey: (row, index) => `force-${index}`,
        ariaLabel: `构件 ${memberId} 验算采用的内力`,
        tableId: 'steel.member-detail-forces',
        virtualize: true,
        rowHeight: 24,
        fallbackViewportHeight: 300,
        doc: content.ownerDocument,
      })
      activeDetailTable.element.classList.add('bio-steel-fill-table')
      pane.append(activeDetailTable.element)
      if (rows.length > 800) {
        pageNote = el('div', { class: 'bio-steel-note', text: '内力记录较多：只展示前 800 行（单构件通常远小于此）。' })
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
        pane.append(el('div', { class: 'bio-steel-note', text: '该构件没有验算结果，无法列出判据明细（不伪造判据）。' }))
        return
      }
      const rows = flattenCheckRows(member)
      if (rows.length === 0) {
        pane.append(el('div', { class: 'bio-steel-note', text: '验算结果里没有该构件的站/组合/判据数据。' }))
        return
      }
      // 全部行单位一致时把单位写进表头（例如 `需求 (MPa)`）；混合单位时表头
      // 说明“单位见行”，由「单位」列逐行给出——不能把多数量纲合并成一个表头。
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
        tableId: 'steel.member-detail',
        virtualize: true,
        rowHeight: 24,
        fallbackViewportHeight: 300,
        doc: content.ownerDocument,
      })
      activeDetailTable.element.classList.add('bio-steel-fill-table')
      pane.append(
        el('div', {
          class: 'bio-steel-note',
          text:
            '需求/能力按「单位」列换算：应力随当前单位系统；无量纲比值/未知单位显示「—」。' +
            'D/C 只作比较，不代替规范条文。',
        }),
        activeDetailTable.element,
      )
      if (rows.length > 800) {
        pane.append(el('div', { class: 'bio-steel-note', text: '判据记录较多：只展示前 800 行（单构件通常远小于此）。' }))
      }
    }

    const renderFlow = () => {
      const flow = detail.flow
      if (flow === null || flow === undefined || !Array.isArray(flow.nodes) || flow.nodes.length === 0) {
        pane.append(el('div', { class: 'bio-steel-note', text: '没有可用的验算流程图数据（结果里缺少判据/路径）；不伪造流程。' }))
        return
      }
      const flowBox = el('div', { class: 'bio-design-flow' })
      pane.append(
        el('div', {
          class: 'bio-steel-note',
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
        pane.append(el('div', { class: 'bio-steel-note', text: '当前宿主无法绘制 SVG 流程图。' }))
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
    if (member !== null && (member.stations ?? []).length === 0) {
      content.append(el('div', { class: 'bio-steel-note', text: '该构件有控制项但没有站级明细（结果不完整）。' }))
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
    { class: 'bio-steel-select', 'aria-label': label },
    options.map(([optionValue, optionLabel]) =>
      el('option', { value: optionValue, text: optionLabel, selected: String(value) === optionValue }),
    ),
  )
  select.addEventListener('change', () => onChange(select.value))
  return select
}

function labeled(label, control) {
  return el('label', { class: 'bio-steel-filter' }, [
    el('span', { class: 'bio-steel-filter-label', text: label }),
    control,
  ])
}

function kv(label, value) {
  return el('div', { class: 'bio-steel-detail-kv' }, [
    el('span', { text: label }),
    el('span', { text: String(value) }),
  ])
}

function sourceLabel(source) {
  if (source === 'override') return '构件覆盖'
  if (source === 'group') return '设计组'
  return '首选项'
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

/** SVG 图表（散点 / 柱状 / 直方图）。 */
function chartElement(stats, chartType) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'bio-steel-chart')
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
  add('line', { class: 'bio-steel-chart-axis', x1: padding, y1: padding, x2: padding, y2: padding + plotHeight })
  add('line', { class: 'bio-steel-chart-axis', x1: padding, y1: padding + plotHeight, x2: padding + plotWidth, y2: padding + plotHeight })
  // 纵轴刻度（含 1.0 限值）
  const ticks = [0, 0.25, 0.5, 0.75, 1, axisMax].filter((value, index, list) => value <= axisMax && list.indexOf(value) === index)
  for (const value of ticks) {
    const y = padding + plotHeight * (1 - value / axisMax)
    add('line', { class: 'bio-steel-chart-axis', x1: padding, y1: y, x2: padding + plotWidth, y2: y, opacity: 0.25 })
    add('text', { x: 4, y: y + 3 }, value.toFixed(2))
  }
  if (axisMax >= 1) {
    const limitY = padding + plotHeight * (1 - 1 / axisMax)
    add('line', { class: 'bio-steel-chart-limit', x1: padding, y1: limitY, x2: padding + plotWidth, y2: limitY })
    add('text', { x: padding + plotWidth - 52, y: limitY - 4 }, 'D/C = 1.0')
  }

  if (chartType === 'scatter') {
    const geometry = scatterPoints(stats.points, { width, height, padding })
    for (const point of geometry.points) {
      const tone = point.status === 'skipped' ? 'is-muted' : `is-${dcTone(point.dc)}`
      const circle = add('circle', { class: `bio-steel-chart-point ${tone}`, cx: point.x, cy: point.y, r: 3 })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${point.memberId} ${point.name}　D/C ${formatDc(point.dc)}`
      circle.append(title)
    }
  } else if (chartType === 'bar') {
    const geometry = barRects(stats.points, { width, height, padding })
    for (const bar of geometry.bars) {
      const tone = bar.status === 'skipped' ? 'is-muted' : `is-${dcTone(bar.dc)}`
      const rect = add('rect', { class: `bio-steel-chart-bar ${tone}`, x: bar.x, y: bar.y, width: bar.width, height: bar.height })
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
      const rect = add('rect', { class: `bio-steel-chart-bin is-${dcTone(binValue)}`, x: bin.x, y: bin.y, width: bin.width, height: bin.height })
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

/**
 * 打开「钢结构设计结果」对话框。
 *
 * P333：**不再**在右上角放「刷新」「运行验算」；数据入口是筛选栏的「查询」。
 *
 * @param {object} api 客户端 facade
 * @param {{tab?: 'governing'|'table'|'stats'|'system'}} [options]
 */
export function openSteelResultsDialog(api, options = {}) {
  const view = createSteelResultsView(api)
  const dialog = openDialog(api, {
    title: '钢结构设计结果',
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
