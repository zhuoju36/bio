/**
 * 「指标看板」右栏面板（ADR-0067 **M1 §3** + **M2 §3/§4**）。
 *
 * 面板是**只读展示面**：它不读文档、不发请求、不算公式——数值全部来自
 * `metrics-live`（内部调用 M0 引擎 `computeMetrics`）。这样"屏幕上的数"、
 * `window.__bioMetrics.lastResult` 与导出报告永远是**同一份**结果（导出拿的就是
 * `live.getState().result`，不重算）。
 *
 * ## 版面（六段 + 状态灯）
 *
 * ```text
 * [状态灯 ok/over/unbound]  [不可用原因（没有视口/没有网格/核算失败）]
 * ── 汇总 ─────── 总建面 / 计容 / 基底 / 建筑密度 / 容积率 / 最高高度 / 建筑数量
 * ── 分业态 ───── useType | 总建面 | 计容 | 占比
 * ── 约束与超限 ─ 净用地、限值（maxFar/maxDensity/maxHeight）、超限红色标记
 * ── 快照 ─────── 标签输入 + 保存快照 + 快照清单（点击与当前对比）
 * ── 导出 ─────── 格式下拉（MD/CSV/HTML）+ 导出指标表（Blob 下载）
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
 * | `metrics-save-snapshot` | 「保存快照」按钮 |
 * | `metrics-snapshot-label` | 快照标签输入框 |
 * | `metrics-snapshot-list` | 快照清单容器 |
 * | `metrics-snapshot-item` | 单个快照按钮（`data-snapshot-id`；点击=与当前对比） |
 * | `metrics-snapshot-remove` | 删除快照按钮（`data-snapshot-id`） |
 * | `metrics-snapshot-note` | 快照存储/保存结果提示（失败原因写这里，不静默） |
 * | `metrics-comparison` | 对比表（当前 vs 选中快照；没选中时 `hidden`） |
 * | `metrics-export-format` | 导出格式下拉（markdown / csv / html） |
 * | `metrics-export` | 「导出指标表」按钮 |
 * | `metrics-export-status` | 导出结果提示（无 DOM/Blob/无结果时写可读原因） |
 *
 * 另有 `metrics-gross` / `metrics-counted` / `metrics-base` / `metrics-max-height` /
 * `metrics-building-count` / `metrics-notice` / `metrics-limit-*` 便于验收脚本细读。
 *
 * ## 不显示 0 假值
 *
 * 面板只信 `state.result`：`null` 时每个数值格是 `—`（`MISSING_TEXT`），
 * 顶部给出可读原因（"视口未就绪" / "无网格" / 具体错误），**不**渲染一排
 * `0.0 m²`——那会被读成"指标确实是 0"。同理"未绑定用地红线"显示 `—` + 灰灯，
 * 不显示 `FAR 0.00`；快照/导出在没有结果时给可读提示而不是生成空文件。
 *
 * 不 import three、不 import 其它插件、不用 `innerHTML`（用户数据一律
 * `textContent`）。
 */

import { t } from './i18n.js'
import {
  MISSING_TEXT,
  formatArea,
  formatFar,
  formatHeight,
  formatPercent,
} from './metrics/index.js'
import { METRICS_STYLE_ID, METRICS_STYLES } from './metrics-styles.js'
import {
  METRICS_STATUS_ERROR,
  METRICS_STATUS_IDLE,
  METRICS_STATUS_NO_MESH,
  METRICS_STATUS_NO_VIEWPORT,
  METRICS_STATUS_READY,
} from './metrics-live.js'
import { createSnapshotStore, snapshotLabel } from './metrics-snapshots.js'
import {
  REPORT_FORMATS,
  REPORT_FORMAT_MARKDOWN,
  buildMetricsReport,
  compareMetrics,
  comparisonRows,
  formatDelta,
} from './metrics-report.js'
import { downloadReport } from './metrics-download.js'

/** 面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const METRICS_PANEL_ID = 'bio-plugin-metrics.dashboard'

/** 面板标题（功能区命令与面板标签共用）。 */
export const METRICS_PANEL_TITLE = t('metrics.metrics-dashboard')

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
  snapshotLabelInput: 'metrics-snapshot-label',
  saveSnapshot: 'metrics-save-snapshot',
  snapshotList: 'metrics-snapshot-list',
  snapshotItem: 'metrics-snapshot-item',
  snapshotRemove: 'metrics-snapshot-remove',
  snapshotNote: 'metrics-snapshot-note',
  comparison: 'metrics-comparison',
  exportFormat: 'metrics-export-format',
  exportButton: 'metrics-export',
  exportStatus: 'metrics-export-status',
})

/** 状态灯三档文案（与引擎 `site.status` 同名）。 */
export const METRICS_STATUS_TEXT = Object.freeze({
  ok: t('metrics.compliant-ok'),
  over: t('metrics.over-limit-over'),
  unbound: t('metrics.no-site-boundary-bound-unbound'),
})

/** 非 `ready` 状态的短文案。 */
const UNAVAILABLE_TEXT = Object.freeze({
  [METRICS_STATUS_IDLE]: t('metrics.waiting-for-first-calculation'),
  [METRICS_STATUS_NO_VIEWPORT]: t('metrics.viewport-not-ready'),
  [METRICS_STATUS_NO_MESH]: t('metrics.no-mesh'),
  [METRICS_STATUS_ERROR]: t('metrics.calculation-failed'),
})

function createElement(doc, tagName, className, text) {
  const element = doc.createElement(tagName)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 快照区提示的固定类名（`is-warn` 由 setStatusText 追加）。 */
const SNAPSHOT_NOTE_CLASS = 'bio-metrics-note bio-metrics-snapshot-note'

/** 导出区状态的固定类名。 */
const EXPORT_STATUS_CLASS = 'bio-metrics-note bio-metrics-export-status'

/** 面板按钮（统一 `data-role` 与类型，验收脚本按 `data-role` 点击）。 */
function createButton(doc, text, role) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'bio-metrics-button'
  button.dataset.role = role
  button.textContent = text
  return button
}

/** 提示行：`warn` 走警告色，其余走次要色（不覆盖元素的基础类名）。 */
function setStatusText(element, baseClass, text, kind) {
  element.className = kind === 'warn' ? `${baseClass} is-warn` : baseClass
  element.textContent = text
}

/** 快照时间：ISO 字符串截到分钟（不依赖本地时区/locale，验收可断言）。 */
function snapshotTimeText(takenAt) {
  if (typeof takenAt !== 'string' || takenAt === '') return MISSING_TEXT
  return takenAt.length >= 16 ? takenAt.slice(0, 16).replace('T', ' ') : takenAt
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
    throw new TypeError(t('metrics.createmetricsdashboardpanel-needs-a-metrics'))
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
        throw new TypeError(t('metrics.the-metrics-dashboard-needs-a-dom-container'))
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
      summarySection.append(createElement(doc, 'h3', 'bio-metrics-section-title', t('metrics.summary')))
      const summary = createElement(doc, 'div', 'bio-metrics-summary')
      summary.dataset.role = METRICS_ROLES.summary
      const gross = createRow(doc, t('metrics.total-floor-area'), METRICS_ROLES.gross)
      const counted = createRow(doc, t('metrics.counted-floor-area'), METRICS_ROLES.counted)
      const base = createRow(doc, t('metrics.building-footprint-area'), METRICS_ROLES.base)
      const density = createRow(doc, t('metrics.building-density'), METRICS_ROLES.density, { kpi: true })
      const far = createRow(doc, t('metrics.floor-area-ratio-far'), METRICS_ROLES.far, { kpi: true })
      const maxHeight = createRow(doc, t('metrics.tallest-building-height'), METRICS_ROLES.maxHeight)
      const buildingCount = createRow(doc, t('metrics.building-count'), METRICS_ROLES.buildingCount)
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
      byUseSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', t('metrics.by-use-type')))
      const byUseTable = createElement(doc, 'table', 'bio-metrics-table')
      byUseTable.dataset.role = METRICS_ROLES.byUse
      const head = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of [t('metrics.use-type'), t('metrics.total-floor-area-2'), t('metrics.counted'), t('metrics.share')]) {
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
      limitsSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', t('metrics.limits-and-overruns')))
      const netArea = createRow(doc, t('metrics.net-site-area'), METRICS_ROLES.netArea)
      const limitFar = createRow(doc, t('metrics.far-limit'), METRICS_ROLES.limitFar)
      const limitDensity = createRow(doc, t('metrics.density-limit'), METRICS_ROLES.limitDensity)
      const limitHeight = createRow(doc, t('metrics.height-limit'), METRICS_ROLES.limitHeight)
      limitsSection.append(netArea.row, limitFar.row, limitDensity.row, limitHeight.row)
      const warnings = createElement(doc, 'ul', 'bio-metrics-warnings')
      warnings.dataset.role = METRICS_ROLES.warnings
      limitsSection.append(warnings)
      root.append(limitsSection)

      /* ── 快照（M2 §3：多方案比选）────────────────────────────── */
      // 存储与下载都可注入：单测用内存 storage / 假下载断言"存了什么、导出了什么"。
      const snapshotStore = options.snapshots ?? createSnapshotStore()
      const download =
        typeof options.download === 'function' ? options.download : (report) => downloadReport(report)
      let selectedSnapshotId = null

      const snapshotSection = createElement(doc, 'section', 'bio-metrics-section')
      snapshotSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', t('metrics.snapshots')))
      const snapshotActions = createElement(doc, 'div', 'bio-metrics-actions')
      const snapshotLabelInput = doc.createElement('input')
      snapshotLabelInput.type = 'text'
      snapshotLabelInput.className = 'bio-metrics-input'
      snapshotLabelInput.placeholder = t('metrics.label-optional')
      snapshotLabelInput.dataset.role = METRICS_ROLES.snapshotLabelInput
      const saveSnapshotButton = createButton(doc, t('metrics.save-snapshot'), METRICS_ROLES.saveSnapshot)
      snapshotActions.append(snapshotLabelInput, saveSnapshotButton)
      snapshotSection.append(snapshotActions)
      const snapshotNote = createElement(doc, 'p', SNAPSHOT_NOTE_CLASS)
      snapshotNote.dataset.role = METRICS_ROLES.snapshotNote
      snapshotSection.append(snapshotNote)
      const snapshotList = createElement(doc, 'ul', 'bio-metrics-snapshot-list')
      snapshotList.dataset.role = METRICS_ROLES.snapshotList
      snapshotSection.append(snapshotList)
      const comparison = createElement(doc, 'div', 'bio-metrics-comparison')
      comparison.dataset.role = METRICS_ROLES.comparison
      comparison.hidden = true
      snapshotSection.append(comparison)
      root.append(snapshotSection)

      /* ── 导出（M2 §4：MD / CSV / HTML）───────────────────────── */
      const exportSection = createElement(doc, 'section', 'bio-metrics-section')
      exportSection.append(createElement(doc, 'h3', 'bio-metrics-section-title', t('metrics.export')))
      const exportActions = createElement(doc, 'div', 'bio-metrics-actions')
      const exportFormat = doc.createElement('select')
      exportFormat.className = 'bio-metrics-select'
      exportFormat.dataset.role = METRICS_ROLES.exportFormat
      for (const format of REPORT_FORMATS) {
        const option = doc.createElement('option')
        option.value = format.id
        option.textContent = format.label
        exportFormat.append(option)
      }
      exportFormat.value = REPORT_FORMAT_MARKDOWN
      const exportButton = createButton(doc, t('metrics.export-metrics-table'), METRICS_ROLES.exportButton)
      exportActions.append(exportFormat, exportButton)
      exportSection.append(exportActions)
      const exportStatus = createElement(doc, 'p', EXPORT_STATUS_CLASS)
      exportStatus.dataset.role = METRICS_ROLES.exportStatus
      exportSection.append(exportStatus)
      root.append(exportSection)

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
          : UNAVAILABLE_TEXT[state?.status ?? METRICS_STATUS_IDLE] ?? t('metrics.unavailable')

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
          renderComparison(state)
          return
        }

        /* 汇总：全部来自同一份引擎结果 */
        gross.value.textContent = formatArea(result.totals.grossArea)
        counted.value.textContent = formatArea(result.totals.countedArea)
        base.value.textContent = result.totals.baseAreaComplete
          ? formatArea(result.totals.baseArea)
          : t('metrics.0-footprint-incomplete', { 0: MISSING_TEXT })
        density.value.textContent = formatPercent(result.site.density)
        far.value.textContent = formatFar(result.site.far)
        maxHeight.value.textContent = formatHeight(result.totals.maxHeightM)
        buildingCount.value.textContent =
          result.totals.buildingCount === 0 ? MISSING_TEXT : t('metrics.0-buildings', { 0: result.totals.buildingCount })

        /* 分业态表 */
        byUseBody.replaceChildren()
        for (const group of result.byUseType) {
          const row = doc.createElement('tr')
          row.append(
            createElement(
              doc,
              'td',
              undefined,
              group.useType === '未分类' ? t('metrics.uncategorized') : group.useType,
            ),
          )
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
        renderComparison(state)
      }

      /** 限值行：没设限值 → `未设置`；超限 → 行与值都标红并写"超限"。 */
      function applyLimit(row, kpi, limit, formatter, over) {
        if (!Number.isFinite(limit)) {
          row.value.textContent = t('metrics.not-set')
          row.row.className = 'bio-metrics-row'
          kpi.row.className = 'bio-metrics-row'
          return
        }
        row.value.textContent = over === true ? t('metrics.0-over-limit', { 0: formatter(limit) }) : formatter(limit)
        row.row.className = over === true ? 'bio-metrics-row is-over' : 'bio-metrics-row'
        kpi.row.className = over === true ? 'bio-metrics-row is-over' : 'bio-metrics-row'
      }

      /* ── 快照清单 / 对比表 ────────────────────────────────────── */

      /** 一行快照摘要：标签 · 时间 · FAR · 密度 · 高度（口径与汇总区一致）。 */
      function snapshotSummaryText(snapshot) {
        const metrics = snapshot?.metrics ?? {}
        const site = metrics.site ?? {}
        const totals = metrics.totals ?? {}
        return [
          snapshotLabel(snapshot),
          snapshotTimeText(snapshot.takenAt),
          `FAR ${formatFar(site.far)}`,
          t('metrics.density-0', { 0: formatPercent(site.density) }),
          t('metrics.height-0', { 0: formatHeight(totals.maxHeightM) }),
        ].join(' · ')
      }

      /**
       * 重画快照清单。
       *
       * `hint:true`（面板挂载）时把存储状态写进提示行；保存/删除之后的调用
       * 保留操作结果，不被"存储正常"这句覆盖。
       */
      function renderSnapshots({ hint = false } = {}) {
        snapshotList.replaceChildren()
        const list = snapshotStore.list()
        if (list.length === 0) {
          snapshotList.append(
            createElement(doc, 'li', 'bio-metrics-empty', t('metrics.no-snapshots-yet-click-save-snapshot-to-capture')),
          )
        }
        for (const snapshot of list) {
          const item = doc.createElement('li')
          item.className = 'bio-metrics-snapshot-row'
          const button = createButton(doc, snapshotSummaryText(snapshot), METRICS_ROLES.snapshotItem)
          button.className =
            selectedSnapshotId === snapshot.id
              ? 'bio-metrics-snapshot-button is-selected'
              : 'bio-metrics-snapshot-button'
          button.dataset.snapshotId = snapshot.id
          button.addEventListener('click', () => {
            // 再点一次取消选中（对比表回到 hidden，不留下上一次的差值）。
            selectedSnapshotId = selectedSnapshotId === snapshot.id ? null : snapshot.id
            renderSnapshots()
            renderComparison(live.getState())
          })
          const remove = createButton(doc, t('metrics.delete'), METRICS_ROLES.snapshotRemove)
          remove.className = 'bio-metrics-remove'
          remove.dataset.snapshotId = snapshot.id
          remove.addEventListener('click', () => {
            const outcome = snapshotStore.remove(snapshot.id)
            if (outcome.ok !== true) {
              setStatusText(
                snapshotNote,
                SNAPSHOT_NOTE_CLASS,
                t('metrics.failed-to-delete-the-snapshot-0', { 0: outcome.reason }),
                'warn',
              )
              return
            }
            if (selectedSnapshotId === snapshot.id) selectedSnapshotId = null
            setStatusText(
              snapshotNote,
              SNAPSHOT_NOTE_CLASS,
              t('metrics.deleted-snapshot-0', { 0: snapshotLabel(snapshot) }),
              'info',
            )
            renderSnapshots()
            renderComparison(live.getState())
          })
          item.append(button, remove)
          snapshotList.append(item)
        }

        const status = snapshotStore.status()
        if (status.ok !== true) {
          setStatusText(snapshotNote, SNAPSHOT_NOTE_CLASS, t('metrics.snapshot-unavailable-0', { 0: status.reason }), 'warn')
        } else if (status.loadError !== null) {
          setStatusText(snapshotNote, SNAPSHOT_NOTE_CLASS, status.loadError, 'warn')
        } else if (hint) {
          setStatusText(
            snapshotNote,
            SNAPSHOT_NOTE_CLASS,
            t('metrics.snapshots-live-only-in-this-browser-0-up-to-1', { 0: status.key, 1: status.max }),
            'info',
          )
        }
      }

      /** 对比表：当前结果 vs 选中快照；没有选中/没有结果时整块隐藏。 */
      function renderComparison(state) {
        comparison.replaceChildren()
        const result = state?.result ?? null
        const snapshot =
          selectedSnapshotId === null ? null : snapshotStore.get(selectedSnapshotId)
        if (snapshot === null || result === null) {
          comparison.hidden = true
          if (selectedSnapshotId !== null && snapshot === null) selectedSnapshotId = null
          return
        }
        comparison.hidden = false
        comparison.append(
          createElement(
            doc,
            'p',
            'bio-metrics-note',
            t('metrics.compare-current-vs-0-1', { 0: snapshotLabel(snapshot), 1: snapshotTimeText(snapshot.takenAt) }),
          ),
        )
        const table = createElement(doc, 'table', 'bio-metrics-table')
        table.dataset.role = 'metrics-comparison-table'
        const thead = doc.createElement('thead')
        const headRow = doc.createElement('tr')
        for (const label of [t('metrics.metrics'), t('metrics.current'), t('metrics.snapshots'), t('metrics.difference')]) {
          headRow.append(createElement(doc, 'th', undefined, label))
        }
        thead.append(headRow)
        table.append(thead)
        const tbody = doc.createElement('tbody')
        for (const row of comparisonRows(compareMetrics(result, snapshot))) {
          const tr = doc.createElement('tr')
          tr.dataset.metric = row.key
          tr.append(createElement(doc, 'td', undefined, row.label))
          tr.append(createElement(doc, 'td', undefined, row.format(row.current)))
          tr.append(createElement(doc, 'td', undefined, row.format(row.previous)))
          tr.append(
            createElement(
              doc,
              'td',
              undefined,
              row.deltaFormat === 'none' ? MISSING_TEXT : formatDelta(row.delta, row.deltaFormat),
            ),
          )
          tbody.append(tr)
        }
        table.append(tbody)
        comparison.append(table)
      }

      /* ── 保存 / 导出 ─────────────────────────────────────────── */

      saveSnapshotButton.addEventListener('click', () => {
        const state = live.getState()
        const result = state?.result ?? null
        if (result === null) {
          setStatusText(
            snapshotNote,
            SNAPSHOT_NOTE_CLASS,
            t('metrics.no-metrics-result-to-save-empty-snapshots-are'),
            'warn',
          )
          return
        }
        const outcome = snapshotStore.save(result, snapshotLabelInput.value)
        if (outcome.ok !== true) {
          // 存储不可用/额度满：把原因写在面板上，不静默丢。
          setStatusText(snapshotNote, SNAPSHOT_NOTE_CLASS, t('metrics.failed-to-save-the-snapshot-0', { 0: outcome.reason }), 'warn')
          return
        }
        snapshotLabelInput.value = ''
        const evicted =
          outcome.evicted === null || outcome.evicted === undefined
            ? ''
            : t('metrics.dropped-1-oldest-snapshots-at-the-limit-of-0', { 0: snapshotStore.max, 1: outcome.evicted })
        setStatusText(
          snapshotNote,
          SNAPSHOT_NOTE_CLASS,
          t('metrics.saved-0-1-2', { 0: snapshotLabel(outcome.snapshot), 1: snapshotSummaryText(outcome.snapshot), 2: evicted }),
          'info',
        )
        renderSnapshots()
        renderComparison(live.getState())
      })

      exportButton.addEventListener('click', () => {
        const state = live.getState()
        const result = state?.result ?? null
        if (result === null) {
          setStatusText(
            exportStatus,
            EXPORT_STATUS_CLASS,
            t('metrics.no-metrics-result-to-export-0', { 0: state?.reason ?? t('metrics.metrics-have-not-been-calculated-yet') }),
            'warn',
          )
          return
        }
        const snapshot =
          selectedSnapshotId === null ? null : snapshotStore.get(selectedSnapshotId)
        // 导出内容与屏幕**同一份 result**（不重算）；选中快照时附带对比表。
        const built = buildMetricsReport(result, {
          format: exportFormat.value,
          snapshots: snapshotStore.list(),
          comparison: snapshot === null ? undefined : compareMetrics(result, snapshot),
          meta: { cityName: state?.site?.cityName ?? null },
        })
        if (built.ok !== true) {
          setStatusText(exportStatus, EXPORT_STATUS_CLASS, t('metrics.export-failed-0', { 0: built.reason }), 'warn')
          return
        }
        const outcome = download(built)
        if (outcome.ok !== true) {
          setStatusText(
            exportStatus,
            EXPORT_STATUS_CLASS,
            t('metrics.export-failed-0', { 0: outcome.reason }),
            'warn',
          )
          return
        }
        setStatusText(
          exportStatus,
          EXPORT_STATUS_CLASS,
          t('metrics.exported-0-1-2-bytes', { 0: built.fileName, 1: built.format, 2: built.bytes }),
          'info',
        )
      })

      const off = live.subscribe(render)
      live.activate()
      render(live.getState())
      renderSnapshots({ hint: true })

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
      ? t('metrics.not-calculated')
      : methods.exact === true
        ? t('metrics.storey-accurate-sliced')
        : methods.hasEstimated === true
          ? t('metrics.estimated-unsliced-storeys-height-reference')
          : t('metrics.partly-accurate-footprint-union-fell-back-to-an')
  const exactText =
    methods === null
      ? t('metrics.not-calculated-0', { 0: UNAVAILABLE_TEXT[state?.status ?? METRICS_STATUS_IDLE] ?? t('metrics.unavailable') })
      : t('metrics.0-footprint-union-method-1-includes-estimated', { 0: String(methods.exact), 1: methods.footprintUnion, 2: String(
          methods.hasEstimated,
        ) })
  const siteText = state?.site?.bound
    ? t('metrics.site-site-context-v1-siteboundary-netarea')
    : t('metrics.not-bound-no-siteboundary-netarea-from-site')
  // 面积来源（M2 联调）：arch-mass 逐层切片 / AABB 估算回退；回退原因原样给出。
  const floorAreaSource =
    methods?.floorAreaSource ?? state?.floorAreaSource ?? 'aabb-bbox'
  const massReason =
    typeof state?.massReason === 'string' && state.massReason !== ''
      ? t('metrics.fallback-reason-0', { 0: state.massReason })
      : ''
  const floorAreaText =
    floorAreaSource === 'arch-mass'
      ? t('metrics.arch-mass-storey-slicing-arch-mass-context-v1')
      : t('metrics.aabb-estimate-method-estimated-0', { 0: massReason })
  return [
    t('metrics.building-outlines-come-from-bounding-boxes'),
    t('metrics.area-basis-0', { 0: dataMethod }),
    t('metrics.floor-area-source-0', { 0: floorAreaText }),
    t('metrics.engine-methods-exact-0', { 0: exactText }),
    t('metrics.net-site-area-source-0', { 0: siteText }),
    t('metrics.units-input-mm-area-m-height-m-far-and-density'),
  ].join('\n')
}
