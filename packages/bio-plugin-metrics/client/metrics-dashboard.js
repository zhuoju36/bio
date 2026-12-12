/**
 * 「指标看板」右栏面板（ADR-0067 **M1 §3**）。
 *
 * 面板是**只读展示面**：它不读文档、不发请求、不算公式——数值全部来自
 * `metrics-live`（内部调用 M0 引擎 `computeMetrics`）。这样"屏幕上的数"与
 * `window.__bioMetrics.lastResult` / 将来的导出报告（M2）永远是同一份结果。
 *
 * ## 版面（四段 + 状态灯）
 *
 * ```text
 * [状态灯 ok/over/unbound]  [不可用原因（没有视口/没有网格/核算失败）]
 * ── 汇总 ─────── 总建面 / 计容 / 基底 / 建筑密度 / 容积率 / 最高高度 / 建筑数量
 * ── 分业态 ───── useType | 总建面 | 计容 | 占比
 * ── 约束与超限 ─ 净用地、限值（maxFar/maxDensity/maxHeight）、超限红色标记
 * ── 脚注 ─────── 建筑轮廓取自包围盒（估算） / 数据来源 / methods.exact / 净用地来源 / 单位
 * ```
 *
 * ## 稳定钩子（`data-role`）
 *
 * | `data-role` | 含义 |
 * |---|---|
 * | `metrics-status` | 状态灯（`ok` 绿 / `over` 红 / `unbound` 灰） |
 * | `metrics-summary` | 汇总区容器 |
 * | `metrics-far` | 容积率 FAR |
 * | `metrics-density` | 建筑密度 |
 * | `metrics-by-use` | 分业态表 |
 * | `metrics-warnings` | 超限/口径 warning 列表（超限项 `.is-over` 红） |
 * | `metrics-source-note` | 口径脚注（数据来源 / 是否估算 / 净用地来源 / 单位） |
 *
 * 另有 `metrics-gross` / `metrics-counted` / `metrics-base` / `metrics-max-height` /
 * `metrics-building-count` / `metrics-notice` / `metrics-limit-*` 便于验收脚本细读。
 *
 * ## 不显示 0 假值
 *
 * 面板只信 `state.result`：`null` 时每个数值格是 `—`（`MISSING_TEXT`），
 * 顶部给出可读原因（"视口未就绪" / "无网格" / 具体错误），**不**渲染一排
 * `0.0 m²`——那会被读成"指标确实是 0"。同理"未绑定用地红线"显示 `—` + 灰灯，
 * 不显示 `FAR 0.00`。
 *
 * 不 import three、不 import 其它插件、不用 `innerHTML`（用户数据一律
 * `textContent`）。
 */

import { MISSING_TEXT, formatArea, formatFar, formatHeight, formatPercent } from './metrics/index.js'
import { METRICS_STYLE_ID, METRICS_STYLES } from './metrics-styles.js'
import {
  METRICS_STATUS_ERROR,
  METRICS_STATUS_IDLE,
  METRICS_STATUS_NO_MESH,
  METRICS_STATUS_NO_VIEWPORT,
  METRICS_STATUS_READY,
} from './metrics-live.js'

/** 面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const METRICS_PANEL_ID = 'bio-plugin-metrics.dashboard'

/** 面板标题（功能区命令与面板标签共用）。 */
export const METRICS_PANEL_TITLE = '指标看板'

/** `data-role` 稳定钩子（验收脚本/单测按它取元素）。 */
export const METRICS_ROLES = Object.freeze({
  panel: 'metrics-panel',
  status: 'metrics-status',
  notice: 'metrics-notice',
  summary: 'metrics-summary',
  gross: 'metrics-gross',
  counted: 'metrics-counted',
  base: 'metrics-base',
  density: 'metrics-density',
  far: 'metrics-far',
  maxHeight: 'metrics-max-height',
  buildingCount: 'metrics-building-count',
  byUse: 'metrics-by-use',
  warnings: 'metrics-warnings',
  sourceNote: 'metrics-source-note',
  netArea: 'metrics-net-area',
  limitFar: 'metrics-limit-far',
  limitDensity: 'metrics-limit-density',
  limitHeight: 'metrics-limit-height',
})

/** 状态灯三档文案（与引擎 `site.status` 同名）。 */
export const METRICS_STATUS_TEXT = Object.freeze({
  ok: '达标（ok）',
  over: '超限（over）',
  unbound: '未绑定用地红线（unbound）',
})

/** 非 `ready` 状态的短文案。 */
const UNAVAILABLE_TEXT = Object.freeze({
  [METRICS_STATUS_IDLE]: '等待首次核算',
  [METRICS_STATUS_NO_VIEWPORT]: '视口未就绪',
  [METRICS_STATUS_NO_MESH]: '无网格',
  [METRICS_STATUS_ERROR]: '核算失败',
})

function createElement(doc, tagName, className, text) {
  const element = doc.createElement(tagName)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 一行"标签 + 值"；`role` 落在**值**元素上（验收按它读数）。 */
function createRow(doc, label, role, { kpi = false } = {}) {
  const row = createElement(doc, 'div', 'bio-metrics-row')
  row.append(createElement(doc, 'span', 'bio-metrics-label', label))
  const value = createElement(doc, 'span', kpi ? 'bio-metrics-value is-kpi' : 'bio-metrics-value')
  value.dataset.role = role
  row.append(value)
  return { row, value }
}

/**
 * 创建「指标看板」面板描述符。
 *
 * @param {{
 *   live: ReturnType<typeof import('./metrics-live.js').createMetricsLive>,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 *   styles?: string,
 * }} options
 */
export function createMetricsDashboardPanel(options) {
  const live = options?.live
  if (live === null || typeof live !== 'object' || typeof live.subscribe !== 'function') {
    throw new TypeError('createMetricsDashboardPanel 需要 metrics-live 实例。')
  }

  return {
    id: METRICS_PANEL_ID,
    title: METRICS_PANEL_TITLE,
    slot: 'right',
    group: 'analysis',
    // 日照累计分析是 30/40；指标看板排在它们之后（右栏"分析"段的最后一块）。
    order: 45,
    mount(container, context) {
      void context
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError('指标看板需要 DOM 容器（container.ownerDocument）。')
      }
      if (typeof options.injectStylesOnce === 'function') {
        options.injectStylesOnce(METRICS_STYLE_ID, options.styles ?? METRICS_STYLES)
      }

      const root = createElement(doc, 'div', 'bio-metrics-panel')
      root.dataset.role = METRICS_ROLES.panel
      container.append(root)

      /* ── 状态灯 + 不可用原因 ─────────────────────────────────── */
      const header = createElement(doc, 'div', 'bio-metrics-header')
      const status = createElement(doc, 'span', 'bio-metrics-status is-unbound')
      status.dataset.role = METRICS_ROLES.status
      header.append(status)
      root.append(header)

      const notice = createElement(doc, 'p', 'bio-metrics-notice')
      notice.dataset.role = METRICS_ROLES.notice
      notice.hidden = true
      root.append(notice)

      /* ── 汇总 ─────────────────────────────────────────────────── */
      const summarySection = createElement(doc, 'section', 'bio-metrics-section')
      summarySection.append(createElement(doc, 'h3', 'bio-metrics-section-title', '汇总'))
      const summary = createElement(doc, 'div', 'bio-metrics-summary')
      summary.dataset.role = METRICS_ROLES.summary
      const gross = createRow(doc, '总建筑面积', METRICS_ROLES.gross)
      const counted = createRow(doc, '计容建筑面积', METRICS_ROLES.counted)
      const base = createRow(doc, '建筑基底面积', METRICS_ROLES.base)
      const density = createRow(doc, '建筑密度', METRICS_ROLES.density, { kpi: true })
      const far = createRow(doc, '容积率 FAR', METRICS_ROLES.far, { kpi: true })
      const maxHeight = createRow(doc, '最高建筑高度', METRICS_ROLES.maxHeight)
      const buildingCount = createRow(doc, '建筑数量', METRICS_ROLES.buildingCount)
      summary.append(
        gross.row,
        counted.row,
        base.row,
        density.row,
        far.row,
        maxHeight.row,
        buildingCount.row,
      )
      summarySection.append(summary)
      root.append(summarySection)

      /* ── 分业态 ──────────────────────────────────────────────── */
      const byUseSection = createElement(doc, 'section', 'bio-metrics-section')
      byUseSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', '分业态'))
      const byUseTable = createElement(doc, 'table', 'bio-metrics-table')
      byUseTable.dataset.role = METRICS_ROLES.byUse
      const head = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of ['业态', '总建面', '计容', '占比']) {
        headRow.append(createElement(doc, 'th', undefined, label))
      }
      head.append(headRow)
      byUseTable.append(head)
      const byUseBody = doc.createElement('tbody')
      byUseTable.append(byUseBody)
      byUseSection.append(byUseTable)
      root.append(byUseSection)

      /* ── 约束与超限 ──────────────────────────────────────────── */
      const limitsSection = createElement(doc, 'section', 'bio-metrics-section')
      limitsSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', '约束与超限'))
      const netArea = createRow(doc, '净用地面积', METRICS_ROLES.netArea)
      const limitFar = createRow(doc, '容积率上限', METRICS_ROLES.limitFar)
      const limitDensity = createRow(doc, '建筑密度上限', METRICS_ROLES.limitDensity)
      const limitHeight = createRow(doc, '建筑限高', METRICS_ROLES.limitHeight)
      limitsSection.append(netArea.row, limitFar.row, limitDensity.row, limitHeight.row)
      const warnings = createElement(doc, 'ul', 'bio-metrics-warnings')
      warnings.dataset.role = METRICS_ROLES.warnings
      limitsSection.append(warnings)
      root.append(limitsSection)

      /* ── 脚注 ────────────────────────────────────────────────── */
      const sourceNote = createElement(doc, 'p', 'bio-metrics-note')
      sourceNote.dataset.role = METRICS_ROLES.sourceNote
      root.append(sourceNote)

      /** 一组行在"无结果"时统一回到 `—`（不保留上一次的绿色/数字）。 */
      function setRowsUnavailable() {
        for (const entry of [
          gross,
          counted,
          base,
          density,
          far,
          maxHeight,
          buildingCount,
          netArea,
          limitFar,
          limitDensity,
          limitHeight,
        ]) {
          entry.value.textContent = MISSING_TEXT
          entry.row.className = 'bio-metrics-row'
        }
      }

      /** 渲染一次（面板打开、每次节流重算完成、手动重算都会进来）。 */
      function render(state) {
        const result = state?.result ?? null
        const ready = state?.status === METRICS_STATUS_READY && result !== null

        /* 状态灯 */
        const light = ready ? result.site.status : null
        const modifier = light === 'ok' ? 'is-ok' : light === 'over' ? 'is-over' : 'is-unbound'
        status.className = `bio-metrics-status ${modifier}`
        status.dataset.state = light ?? (state?.status ?? METRICS_STATUS_IDLE)
        status.textContent = ready
          ? METRICS_STATUS_TEXT[light] ?? METRICS_STATUS_TEXT.unbound
          : UNAVAILABLE_TEXT[state?.status ?? METRICS_STATUS_IDLE] ?? '不可用'

        /* 不可用原因（没有视口 / 没有网格 / 核算失败） */
        const reason = ready ? null : (state?.reason ?? null)
        notice.hidden = reason === null
        notice.textContent = reason ?? ''

        if (!ready) {
          setRowsUnavailable()
          byUseBody.replaceChildren()
          const emptyRow = doc.createElement('tr')
          const cell = createElement(doc, 'td', 'bio-metrics-empty', MISSING_TEXT)
          cell.setAttribute('colspan', '4')
          emptyRow.append(cell)
          byUseBody.append(emptyRow)
          renderWarnings(warnings, state?.warnings ?? [])
          sourceNote.textContent = buildSourceNote(state)
          return
        }

        /* 汇总：全部来自同一份引擎结果 */
        gross.value.textContent = formatArea(result.totals.grossArea)
        counted.value.textContent = formatArea(result.totals.countedArea)
        base.value.textContent = result.totals.baseAreaComplete
          ? formatArea(result.totals.baseArea)
          : `${MISSING_TEXT}（基底不完整）`
        density.value.textContent = formatPercent(result.site.density)
        far.value.textContent = formatFar(result.site.far)
        maxHeight.value.textContent = formatHeight(result.totals.maxHeightM)
        buildingCount.value.textContent =
          result.totals.buildingCount === 0 ? MISSING_TEXT : `${result.totals.buildingCount} 栋`

        /* 分业态表 */
        byUseBody.replaceChildren()
        for (const group of result.byUseType) {
          const row = doc.createElement('tr')
          row.append(createElement(doc, 'td', undefined, group.useType))
          row.append(createElement(doc, 'td', undefined, formatArea(group.grossArea)))
          row.append(createElement(doc, 'td', undefined, formatArea(group.countedArea)))
          row.append(createElement(doc, 'td', undefined, formatPercent(group.share)))
          byUseBody.append(row)
        }

        /* 约束：净用地 + 三个限值，超限项整行标红（文字来自同一份结果） */
        netArea.value.textContent = formatArea(result.site.netArea)
        applyLimit(limitFar, far, result.site.constraints.maxFar, formatFar, result.site.farOverLimit)
        applyLimit(
          limitDensity,
          density,
          result.site.constraints.maxDensity,
          formatPercent,
          result.site.densityOverLimit,
        )
        applyLimit(
          limitHeight,
          maxHeight,
          result.site.constraints.maxHeight,
          (value) => formatHeight(value / 1000),
          result.site.heightOverLimit,
        )

        renderWarnings(warnings, state?.warnings ?? [])
        sourceNote.textContent = buildSourceNote(state)
      }

      /** 限值行：没设限值 → `未设置`；超限 → 行与值都标红并写"超限"。 */
      function applyLimit(row, kpi, limit, formatter, over) {
        if (!Number.isFinite(limit)) {
          row.value.textContent = '未设置'
          row.row.className = 'bio-metrics-row'
          kpi.row.className = 'bio-metrics-row'
          return
        }
        row.value.textContent = over === true ? `${formatter(limit)}（超限）` : formatter(limit)
        row.row.className = over === true ? 'bio-metrics-row is-over' : 'bio-metrics-row'
        kpi.row.className = over === true ? 'bio-metrics-row is-over' : 'bio-metrics-row'
      }

      const off = live.subscribe(render)
      live.activate()
      render(live.getState())

      return () => {
        off()
        live.deactivate()
      }
    },
  }
}

/** warning 列表：引擎超限文案标红，其余（采集跳过、口径说明）保持次要色。 */
function renderWarnings(list, entries) {
  list.replaceChildren()
  list.hidden = entries.length === 0
  for (const text of entries) {
    const item = createElement(list.ownerDocument, 'li', 'bio-metrics-warning', text)
    if (/超限|超过/.test(text)) item.className = 'bio-metrics-warning is-over'
    list.append(item)
  }
}

/**
 * 脚注：口径必须能被用户读懂，也必须**不抹掉**引擎的 `methods.exact`。
 *
 * 四件事分开写，因为它们是四个不同的问题：
 *  1. 基底几何来源（M1 恒为包围盒估算）；
 *  2. 面积口径（逐层精确 / 高度估算）；
 *  3. 引擎自述的 `methods.exact`（人工核对口径的入口）；
 *  4. 净用地来源（场地 / 未绑定）。
 */
function buildSourceNote(state) {
  const result = state?.result ?? null
  const methods = result?.methods ?? null
  const dataMethod =
    result === null
      ? '未计算'
      : methods.exact === true
        ? '逐层精确（sliced）'
        : methods.hasEstimated === true
          ? '估算（estimated：未切分楼层，按 height / 参考层高 × 基底面积）'
          : '部分精确（基底并集被降级估算）'
  const exactText =
    methods === null
      ? `未计算（${UNAVAILABLE_TEXT[state?.status ?? METRICS_STATUS_IDLE] ?? '不可用'}）`
      : `${String(methods.exact)}（基底并集 method: ${methods.footprintUnion}；含估算建筑: ${String(
          methods.hasEstimated,
        )}）`
  const siteText = state?.site?.bound
    ? '场地（site.context.v1 → siteBoundary.netArea）'
    : '未绑定（没有 site.context.v1 的 siteBoundary.netArea）'
  return [
    '建筑轮廓取自包围盒（估算）：每个 body 的 XY 轴对齐包围盒 → 4 点矩形，不做精确轮廓提取。',
    `面积口径：${dataMethod}。`,
    `引擎 methods.exact：${exactText}。`,
    `净用地来源：${siteText}。`,
    '单位：输入 mm；面积 m²；高度 m；容积率与密度为比值。',
  ].join('\n')
}
