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
  formatDc,
  formatNumber,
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
import { addButton, el, ensureStyles, openDialog } from './ui.js'
import {
  forceUnit,
  forceValue,
  lengthUnit,
  lengthValue,
  momentUnit,
  momentValue,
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
  if (row.status === 'fail' || (typeof row.dc === 'number' && row.dc > 1)) return 'error'
  if (row.status === 'skipped') return 'muted'
  if (typeof row.dc === 'number' && row.dc > 0.8) return 'warn'
  return 'ok'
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
  return (
    `构件 ${summary.memberCount} · 站 ${summary.stationCount} · 组合 ${summary.combinationCount} · ` +
    `通过 ${summary.passCount} / 失败 ${summary.failCount} / 跳过 ${summary.skipCount} · ` +
    `最大 D/C ${formatDc(summary.maxDc)}`
  )
}

/**
 * 运行验算（用户动作）。任何失败都返回 `{ok:false,message}`，不抛给功能区。
 *
 * P333：先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数），完成后
 * 自动关闭并 toast 成功/失败；成功后自动尝试切到三维 D/C 云图。
 */
export async function runSteelDesign(api, options = {}) {
  const { memberCount = null, progress: withProgress = true, ...runOptions } = options
  const progress = withProgress === true ? createRunProgressDialog(api, { memberCount }) : null
  try {
    const response = await steelApi.run(runOptions)
    const message = `钢结构验算完成：${summaryTextOf(response.result)}`
    // 先广播：结果对话框/provider 都是这条事件的订阅者。
    window.dispatchEvent(new CustomEvent(STEEL_CHANGED_EVENT, { detail: { source: 'run' } }))
    if (progress !== null) progress.success(message)
    else api.notify?.(message, response.result.summary.failCount > 0 ? 'warn' : 'info')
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
    return { ok: true, result: response.result, cloud: switched }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const message = `钢结构验算失败：${detail}`
    if (progress !== null) progress.fail(message)
    else api.notify?.(message, 'error')
    return { ok: false, message }
  }
}

/** `runSteelDesign` 的摘要：不依赖 logic.summaryText 的 result 形状猜测。 */
function summaryTextOf(result) {
  const summary = result?.summary
  if (summary === undefined) return '无汇总'
  return (
    `构件 ${summary.memberCount} · 站 ${summary.stationCount} · 组合 ${summary.combinationCount} · ` +
    `通过 ${summary.passCount} / 失败 ${summary.failCount} / 跳过 ${summary.skipCount} · ` +
    `最大 D/C ${formatDc(summary.maxDc)}`
  )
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
  let loading = false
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
    if (disposed || loading) return
    loading = true
    error = ''
    render()
    try {
      const requested = requestOf(applied)
      if (currentView() === 'system') {
        const response = await steelApi.query({ ...requested, offset: 0, limit: PAGE_SIZE })
        systemQuery = response.query ?? null
      } else {
        const response = await steelApi.query({ ...requested, offset, limit: PAGE_SIZE })
        lastQuery = response.query ?? null
      }
    } catch (failure) {
      lastQuery = null
      error = failure instanceof Error ? failure.message : String(failure)
    } finally {
      loading = false
      render()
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
          if (systemQuery === null) {
            applied = { ...draft }
            queried = true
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
      render()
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
      queried = false
      lastQuery = null
      systemQuery = null
      render()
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
      doc: root.ownerDocument,
    })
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
      body.append(
        el('div', { class: 'bio-steel-empty' }, [
          el('div', { text: loading ? '读取中…' : '点「查询」载入体系/限制信息。' }),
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
      if (systemQuery === null && !loading && !queried) {
        // 体系/限制是小的只读摘要：切页签时自动取一次，不涉及构件/结果表行。
        queried = true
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
      if (tab === 'system' && systemQuery === null) {
        queried = true
        applied = { ...draft }
        void runQuery(0)
        return true
      }
      if (queried) void runQuery(0)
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

  content.append(
    el('div', { class: 'bio-steel-note', text: `#${memberId} · ${detail.documentName}` }),
    el('h4', { text: '设计输入（三层继承后生效）' }),
  )
  if (design !== null && Array.isArray(design.fields)) {
    const grid = el('div', { class: 'bio-steel-detail-grid' })
    for (const field of design.fields) {
      grid.append(
        el('div', { class: 'bio-steel-detail-kv' }, [
          el('span', { text: `${field.label}（${sourceLabel(field.source)}）` }),
          el('span', { text: displayValue(field.effectiveValue) }),
        ]),
      )
    }
    content.append(grid)
  } else {
    content.append(el('div', { class: 'bio-steel-note', text: '设计参数不可用（sidecar 读取失败）。' }))
  }

  content.append(el('h4', { text: '截面 / 材料 / 长度' }))
  if (member !== null) {
    const info = el('div', { class: 'bio-steel-detail-grid' })
    const pairs = [
      ['截面', member.sectionLabel],
      ['牌号', member.grade],
      ['截面分类', member.sectionClass],
      ['fy / f', `${formatNumber(member.fy / 1e6, 1)} / ${formatNumber(member.f / 1e6, 1)} MPa`],
      ['A', `${formatNumber(member.A * 1e4, 2)} cm²`],
      ['Wx / Wy', `${formatNumber(member.Wx * 1e6, 1)} / ${formatNumber(member.Wy * 1e6, 1)} cm³`],
      ['ix / iy', `${formatNumber(member.ix * 100, 1)} / ${formatNumber(member.iy * 100, 1)} cm`],
      ['长度', `${formatNumber(member.length, 3)} m`],
      ['l0x / l0y', `${formatNumber(member.l0x, 3)} / ${formatNumber(member.l0y, 3)} m`],
      ['λx / λy', `${formatNumber(member.lambdaX, 1)} / ${formatNumber(member.lambdaY, 1)}`],
      ['稳定曲线', `${member.curveX} / ${member.curveY}`],
    ]
    for (const [label, value] of pairs) {
      info.append(el('div', { class: 'bio-steel-detail-kv' }, [el('span', { text: label }), el('span', { text: String(value) })]))
    }
    content.append(info)
    if (member.warnings.length > 0) {
      content.append(el('div', { class: 'bio-steel-note', text: `提示：${member.warnings.join('；')}` }))
    }
  } else {
    content.append(
      el('div', { class: 'bio-steel-note', text: '该构件不在本次验算结果里（可能整根跳过或结果已过期）。' }),
    )
  }

  if (detail.resultReady !== true) {
    content.append(
      el('div', { class: 'bio-steel-note', text: '还没有可用的验算结果：无法展示判据与 D/C。请先在「钢结构」页点「运行验算」。' }),
    )
  } else if (member === null) {
    content.append(
      el('div', { class: 'bio-steel-note', text: detail.skipped === null ? '该构件没有验算结果。' : `未参与验算：${detail.skipped.reason}` }),
    )
  } else {
    const governing = member.governing
    content.append(el('h4', { text: '控制项' }))
    if (governing === null) {
      content.append(el('div', { class: 'bio-steel-note', text: '该构件没有可用判据（数据不足），无法给出 D/C 与计算步骤。' }))
    } else {
      content.append(
        el('div', { class: 'bio-steel-detail-grid' }, [
          kv('控制站', `${formatNumber(governing.station, 2)} m（ratio ${formatNumber(governing.ratio, 3)}）`),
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

    content.append(el('h4', { text: '各站 / 组合 / 判据（计算过程）' }))
    const rows = flattenCheckRows(member)
    if (rows.length === 0) {
      content.append(el('div', { class: 'bio-steel-note', text: '验算结果里没有该构件的站/组合/判据数据。' }))
    } else {
      const columns = [
        { key: 'station', label: '站(m)', value: (row) => formatNumber(row.station, 2), numeric: true, width: '7%' },
        { key: 'combination', label: '组合', value: (row) => row.combination, sortable: false, width: '9%' },
        { key: 'check', label: '判据', value: (row) => row.label, sortable: false, width: '18%' },
        { key: 'provision', label: '条文', value: (row) => row.provision, sortable: false, width: '14%' },
        { key: 'demand', label: '需求', value: (row) => displayValue(row.demand), numeric: true, width: '10%' },
        { key: 'capacity', label: '能力', value: (row) => displayValue(row.capacity), numeric: true, width: '10%' },
        { key: 'dc', label: 'D/C', value: (row) => formatDc(row.dc), numeric: true, width: '7%' },
        { key: 'status', label: '状态', value: (row) => statusLabel(row.status), sortable: false, width: '6%' },
        { key: 'inputs', label: '输入快照', value: (row) => compactJson(row.inputs), sortable: false, width: '19%' },
      ]
      const table = createDataTable(api, {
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
      content.append(table.element)
      if (rows.length > 800) {
        content.append(el('div', { class: 'bio-steel-note', text: '判据记录较多：只展示前 800 行（单构件通常远小于此）。' }))
      }
    }
    if (member.stations.length === 0) {
      content.append(el('div', { class: 'bio-steel-note', text: '该构件有控制项但没有站级明细（结果不完整）。' }))
    }
  }

  const dialog = openDialog(api, { title: `构件 #${memberId} 计算过程`, content, size: 'xwide' })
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
  return el('label', { class: 'bio-steel-field', style: 'flex:0 0 auto' }, [
    el('span', { class: 'bio-steel-label', text: label }),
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
      const tone = point.status === 'fail' || point.dc > 1 ? 'is-error' : point.dc > 0.8 ? 'is-warn' : ''
      const circle = add('circle', { class: `bio-steel-chart-point ${tone}`, cx: point.x, cy: point.y, r: 3 })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${point.memberId} ${point.name}　D/C ${formatDc(point.dc)}`
      circle.append(title)
    }
  } else if (chartType === 'bar') {
    const geometry = barRects(stats.points, { width, height, padding })
    for (const bar of geometry.bars) {
      const tone = bar.status === 'fail' || bar.dc > 1 ? 'is-error' : bar.dc > 0.8 ? 'is-warn' : ''
      const rect = add('rect', { class: `bio-steel-chart-bar ${tone}`, x: bar.x, y: bar.y, width: bar.width, height: bar.height })
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
      title.textContent = `#${bar.memberId} ${bar.name}　D/C ${formatDc(bar.dc)}`
      rect.append(title)
    }
  } else {
    const geometry = histogramBars(stats.histogram, { width, height, padding })
    for (const bin of geometry.bars) {
      const rect = add('rect', { class: 'bio-steel-chart-bin', x: bin.x, y: bin.y, width: bin.width, height: bin.height })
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
    width: 1280,
    height: 820,
    onClose: () => view.dispose(),
  })
  if (options.tab !== undefined) view.setTab(options.tab)
  addButton(api, dialog.footer, '关闭', () => dialog.close(), { primary: true })
  return dialog
}
