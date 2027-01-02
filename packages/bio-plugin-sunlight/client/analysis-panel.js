/**
 * 「累计日照」面板（M2 + M3，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §2）。
 *
 * 与 M1 的「日照参数」面板分工：
 *
 * | 面板 | 负责 |
 * |---|---|
 * | `bio-plugin-sunlight.settings`（M1） | 城市/经纬度/真北、计算日、时刻滑块、实时阴影 |
 * | `bio-plugin-sunlight.analysis`（本文件，M2/M3） | 时间窗/步长/采样上限、气候区/老年人标准、执行/取消、进度、结果摘要、规范判定、报告导出、云图 colorbar |
 *
 * 两个面板读同一份 `viewer-state`：计算日在本面板改，M1 面板/命令也跟着变；
 * 反过来也一样。**时间窗/步长/采样上限是分析面板自己的本地设置**（它们只
 * 影响累计日照，不影响实时阴影），所以不塞进 viewer-state；气候区划与
 * 老年人标准**进** viewer-state，因为 AI 工具（`sunlight.set_city` /
 * `sunlight.run_analysis`）也要读同一份判定条件。
 *
 * ## 一次执行的数据链（M3 起抽成 `analysis-session.js`）
 *
 * ```text
 * state（城市/日期/真北/气候区）+ 本地时间窗/步长/采样上限
 *   → session.run()  api.viewport.sceneMesh() → 采样 → 太阳方向 → runner
 *   → record（本次运行的全部数据：minutes/positions/stats/meshes/state…）
 *   → 本面板：摘要 + 规范判定 + 云图 + colorbar
 *   → 报告导出：buildSunlightReport({state: record.state, result: record.result, judgment})
 * ```
 *
 * **同源**：屏幕摘要与导出报告都读 `record.result` 与同一份 `judgment`，
 * 导出时不重算任何数值。
 *
 * ## 规范判定（M3）
 *
 * `standards.js` 的 `judgeSunlightCompliance`：阈值只由**气候区 + 标准日**
 * 决定（老年人标准是单独选项）；窗口与判定日不匹配、没有采样点、数据非有限
 * 都给 `insufficient-data`，**不静默按达标处理**。判定是纯计数，所以状态里
 * 改了气候区/老年人选项后会**重算判定并重绘**，不需要重跑分析（日照分钟数
 * 与区划无关）。
 *
 * ## 报告导出（M3）
 *
 * 「导出报告」按钮一次导出 `.md` + `.csv` 两个文件（`Blob` + `<a download>`）；
 * 文件名带城市与计算日。`options.download` 可注入（测试用，避免依赖真实
 * `URL.createObjectURL`）。导出内容里的免责声明与 CSV 列序由 `report.js` 定，
 * 本文件不另写一份。
 *
 * ## 降级
 *
 * - 没有 `api.viewport` / 没有 `sceneMesh()`：面板照常挂载，顶部常驻可读原因，
 *   「执行分析」与「导出报告」禁用；
 * - 场景没有模型、时间窗内没有地平线以上时刻、步长不整除窗口：都是可读的
 *   错误文案（按会话错误的 `code` 换 i18n），不抛到用户面前；
 * - Worker 不可用：`runner` 自动 inline，摘要的「模式」如实写
 *   `inline（主线程分块）`，并附 Worker 缺席原因。
 *
 * 本文件不 import three、不 import 其它插件；colorbar 走
 * `@building-in-one/bio-viewport` 的 `createColorbar`（import map 已映射）。
 */

import { createColorbar } from '@building-in-one/bio-viewport'

import { SOLAR_DAY_PRESETS, solarDayPresetIdOf } from './viewer-state.js'
import { formatClock } from './panel.js'
import { t } from './i18n.js'
import { SUNLIGHT_STYLES } from './styles.js'
import {
  SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES,
  SUNLIGHT_STEP_CHOICES,
  defaultWindowForDay,
  parseClockText,
  windowTimeCount,
} from '@building-in-one/bio-solar'
import { createSunlightRunner } from './analysis/runner.js'
import {
  formatSunlightHours,
  sunlightColorbarTicks,
  sunlightHeatGradientCss,
} from './analysis/color-scale.js'
import {
  SUNLIGHT_CLIMATE_ZONES,
  judgeSunlightCompliance,
  judgmentDateTypeOf,
  maxContinuousMinutes,
  sunlightVerdictText,
} from './standards.js'
import { buildSunlightReport } from './report.js'
import {
  SUNLIGHT_SESSION_ERRORS,
  createSunlightAnalysisSession,
} from './analysis-session.js'

export { parseClockText }

/** 分析面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const SUNLIGHT_ANALYSIS_PANEL_ID = 'bio-plugin-sunlight.analysis'

/** 默认时间步长（分钟）：ADR-0064 的解析对照与规范日口径都用 10 min。 */
export const DEFAULT_ANALYSIS_STEP_MINUTES = 10

/** 分析面板自己的样式 id（与 M1 参数面板不同：两个面板都可能单独出现）。 */
export const SUNLIGHT_ANALYSIS_STYLE_ID = SUNLIGHT_ANALYSIS_PANEL_ID

/** 报告导出的 MIME（下载用）。 */
export const SUNLIGHT_REPORT_MIME = Object.freeze({
  markdown: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
})

/**
 * 默认下载实现：`Blob` + 隐藏 `<a download>`。
 *
 * 不用内联 `style.display='none'`（设计 token 门禁不允许面板写内联样式，
 * 而且 `hidden` 就够了）。`revokeObjectURL` 延后 1 s：部分浏览器在
 * `click()` 返回时还没真正开始读流。
 *
 * @param {Document} doc
 * @param {{filename:string, text:string, mime:string}} file
 */
export function downloadTextFile(doc, file) {
  if (typeof Blob !== 'function') throw new Error(t('sunlight.export.error.no-blob'))
  if (
    typeof URL === 'undefined' ||
    URL === null ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error(t('sunlight.export.error.no-object-url'))
  }
  const blob = new Blob([file.text], { type: file.mime })
  const url = URL.createObjectURL(blob)
  const anchor = doc.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  anchor.rel = 'noopener'
  anchor.hidden = true
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function createElement(doc, tagName, className, text) {
  const element = doc.createElement(tagName)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text
}

/** 分钟数 → "N 分钟"（面板统一口径）。 */
function minutesText(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return t('sunlight.readout.minutes', { count: Math.round(value) })
}

/** 阈值 → "2.0 h（120 分钟）"。 */
function thresholdLabel(thresholdMinutes) {
  if (typeof thresholdMinutes !== 'number' || !Number.isFinite(thresholdMinutes)) return '—'
  const hours = (thresholdMinutes / 60).toFixed(1)
  return t('sunlight.threshold.label', { hours, minutes: Math.round(thresholdMinutes) })
}

/**
 * 创建分析面板描述符。
 *
 * @param {{
 *   state: ReturnType<typeof import('./viewer-state.js').createViewerState>,
 *   viewport?: object | null,
 *   heatmap?: object | null,
 *   session?: object | null,
 *   runner?: object | null,
 *   workerFactory?: ((url: URL|string) => object | null) | null,
 *   download?: ((file: {filename:string, text:string, mime:string}) => void) | null,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 *   styles?: string,
 * }} options
 */
export function createSunlightAnalysisPanel(options) {
  const state = options?.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createSunlightAnalysisPanel 需要 viewer-state 实例。')
  }
  const viewport = options.viewport ?? null
  const heatmap = options.heatmap ?? null
  // M2 场地联动：读真北/高程/周边标记数（没有 site.context.v1 时为 null）。
  const siteLink = options.siteLink ?? null
  const styles = options.styles ?? SUNLIGHT_STYLES
  const injectedRunner = options.runner ?? null

  return {
    id: SUNLIGHT_ANALYSIS_PANEL_ID,
    title: t('sunlight.analysis.panel.title'),
    slot: 'right',
    group: 'analysis',
    order: 40,
    mount(container, context) {
      void context
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError('累计日照面板需要 DOM 容器（container.ownerDocument）。')
      }
      if (typeof options.injectStylesOnce === 'function') {
        options.injectStylesOnce(SUNLIGHT_ANALYSIS_STYLE_ID, styles)
      }

      const initial = state.get()
      const initialWindow = defaultWindowForDay(initial.month, initial.day)
      let startMinutes = initialWindow.startMinutes
      let endMinutes = initialWindow.endMinutes
      let stepMinutes = DEFAULT_ANALYSIS_STEP_MINUTES
      let maxSamples = SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES
      /** 用户改过时间窗后，切换计算日不再重置窗口（不覆盖用户输入）。 */
      let windowCustomized = false
      let running = false

      // 共享分析会话：注入则用注入的（与 AI 工具共用同一份结果），否则自建。
      // 注入会话时不自建 runner：一个会话只该有一个执行器。
      const ownsSession = options.session === undefined || options.session === null
      const runner = ownsSession
        ? injectedRunner ??
          createSunlightRunner({
            workerFactory: options.workerFactory,
          })
        : null
      const session = ownsSession
        ? createSunlightAnalysisSession({
            state,
            viewport,
            runner,
            heatmap,
            site: siteLink,
          })
        : options.session
      const ownsRunner = ownsSession && injectedRunner === null
      /** 最近一次运行记录（可能是本面板跑的，也可能是 AI 工具跑的）。 */
      let record = session.getLastRun()

      /* ── DOM ─────────────────────────────────────────────────── */
      const root = createElement(doc, 'div', 'bio-sunlight-panel bio-sunlight-analysis-panel')
      root.dataset.role = 'sunlight-analysis-panel'

      const warning = createElement(doc, 'p', 'bio-sunlight-warning')
      warning.dataset.role = 'sunlight-analysis-warning'
      warning.hidden = true
      root.append(warning)

      const staleNote = createElement(doc, 'p', 'bio-sunlight-note bio-sunlight-stale')
      staleNote.dataset.role = 'sunlight-analysis-stale'
      staleNote.hidden = true
      staleNote.textContent = t('sunlight.analysis.stale')
      root.append(staleNote)

      /* ── 分析参数 ────────────────────────────────────────────── */
      const params = createElement(doc, 'section', 'bio-sunlight-section')
      params.append(
        createElement(
          doc,
          'h3',
          'bio-sunlight-section-title',
          t('sunlight.analysis.group.params'),
        ),
      )

      // 计算日：复用 M1 的规范日预设；写回同一个 viewer-state。
      const dateRow = createElement(doc, 'div', 'bio-sunlight-row')
      dateRow.append(
        createElement(doc, 'label', 'bio-sunlight-label', t('sunlight.field.date')),
      )
      const dateSelect = createElement(doc, 'select', 'bio-sunlight-select')
      dateSelect.dataset.role = 'sunlight-analysis-date'
      dateSelect.setAttribute('aria-label', t('sunlight.field.date'))
      for (const preset of SOLAR_DAY_PRESETS) {
        const option = doc.createElement('option')
        option.value = preset.id
        option.textContent = t(`sunlight.day.${preset.id}`)
        dateSelect.append(option)
      }
      const customDateOption = doc.createElement('option')
      customDateOption.value = 'custom'
      customDateOption.textContent = t('sunlight.field.custom')
      dateSelect.append(customDateOption)
      dateRow.append(dateSelect)
      params.append(dateRow)

      function clockRow(labelKey, role) {
        const row = createElement(doc, 'div', 'bio-sunlight-row')
        row.append(createElement(doc, 'label', 'bio-sunlight-label', t(labelKey)))
        const input = createElement(doc, 'input', 'bio-sunlight-input')
        input.type = 'time'
        input.dataset.role = role
        input.setAttribute('aria-label', t(labelKey))
        input.setAttribute('step', '60')
        row.append(input)
        params.append(row)
        return input
      }
      const startInput = clockRow('sunlight.analysis.field.start', 'sunlight-analysis-start')
      const endInput = clockRow('sunlight.analysis.field.end', 'sunlight-analysis-end')

      const stepRow = createElement(doc, 'div', 'bio-sunlight-row')
      stepRow.append(
        createElement(doc, 'label', 'bio-sunlight-label', t('sunlight.analysis.field.step')),
      )
      const stepSelect = createElement(doc, 'select', 'bio-sunlight-select')
      stepSelect.dataset.role = 'sunlight-analysis-step'
      stepSelect.setAttribute('aria-label', t('sunlight.analysis.field.step'))
      for (const step of SUNLIGHT_STEP_CHOICES) {
        const option = doc.createElement('option')
        option.value = String(step)
        option.textContent = t('sunlight.readout.minutes', { count: step })
        stepSelect.append(option)
      }
      stepRow.append(stepSelect)
      params.append(stepRow)

      const maxRow = createElement(doc, 'div', 'bio-sunlight-row')
      maxRow.append(
        createElement(
          doc,
          'label',
          'bio-sunlight-label',
          t('sunlight.analysis.field.max-samples'),
        ),
      )
      const maxInput = createElement(doc, 'input', 'bio-sunlight-input')
      maxInput.type = 'number'
      maxInput.dataset.role = 'sunlight-analysis-max-samples'
      maxInput.setAttribute('aria-label', t('sunlight.analysis.field.max-samples'))
      maxInput.setAttribute('min', '1')
      maxInput.setAttribute('step', '1000')
      maxInput.title = t('sunlight.analysis.field.max-samples-hint')
      maxRow.append(maxInput)
      params.append(maxRow)

      // M3：气候区划（决定规范阈值）+ 老年人标准（单独选项）。
      const zoneRow = createElement(doc, 'div', 'bio-sunlight-row')
      zoneRow.append(
        createElement(
          doc,
          'label',
          'bio-sunlight-label',
          t('sunlight.analysis.field.climate-zone'),
        ),
      )
      const zoneSelect = createElement(doc, 'select', 'bio-sunlight-select')
      zoneSelect.dataset.role = 'sunlight-analysis-zone'
      zoneSelect.setAttribute('aria-label', t('sunlight.analysis.field.climate-zone'))
      zoneSelect.title = t('sunlight.analysis.field.climate-zone-hint')
      for (const zone of SUNLIGHT_CLIMATE_ZONES) {
        const option = doc.createElement('option')
        option.value = zone
        option.textContent = t('sunlight.climate-zone.option', { zone })
        zoneSelect.append(option)
      }
      zoneRow.append(zoneSelect)
      params.append(zoneRow)

      const elderlyRow = createElement(doc, 'div', 'bio-sunlight-row')
      const elderlyLabel = createElement(doc, 'label', 'bio-sunlight-label')
      elderlyLabel.textContent = t('sunlight.analysis.field.elderly')
      const elderlyInput = createElement(doc, 'input', 'bio-sunlight-checkbox')
      elderlyInput.type = 'checkbox'
      elderlyInput.dataset.role = 'sunlight-analysis-elderly'
      elderlyInput.setAttribute('aria-label', t('sunlight.analysis.field.elderly'))
      elderlyInput.title = t('sunlight.analysis.field.elderly-hint')
      elderlyLabel.append(elderlyInput)
      elderlyRow.append(elderlyLabel)
      params.append(elderlyRow)

      const actions = createElement(doc, 'div', 'bio-sunlight-actions')
      const runButton = createElement(
        doc,
        'button',
        'bio-sunlight-button',
        t('sunlight.analysis.button.run'),
      )
      runButton.type = 'button'
      runButton.dataset.role = 'sunlight-analysis-run'
      runButton.dataset.kind = 'primary'
      const cancelButton = createElement(
        doc,
        'button',
        'bio-sunlight-button',
        t('sunlight.analysis.button.cancel'),
      )
      cancelButton.type = 'button'
      cancelButton.dataset.role = 'sunlight-analysis-cancel'
      const exportButton = createElement(
        doc,
        'button',
        'bio-sunlight-button',
        t('sunlight.analysis.button.export'),
      )
      exportButton.type = 'button'
      exportButton.dataset.role = 'sunlight-analysis-export'
      exportButton.title = t('sunlight.analysis.button.export-hint')
      actions.append(runButton, cancelButton, exportButton)
      params.append(actions)

      // 用原生 <progress>：进度是"值/最大值"语义，浏览器自带进度条渲染与
      // 无障碍角色；也避免用内联 style 写宽度（设计 token 门禁不允许面板
      // 写内联样式，而进度宽度是纯数据，不该往主题样式里塞）。
      const progressBar = createElement(doc, 'progress', 'bio-sunlight-progress')
      progressBar.dataset.role = 'sunlight-analysis-progress'
      progressBar.max = 1
      progressBar.value = 0
      params.append(progressBar)

      const progressText = createElement(
        doc,
        'span',
        'bio-sunlight-value',
        t('sunlight.analysis.progress-idle'),
      )
      progressText.dataset.role = 'sunlight-analysis-progress-text'
      const status = createElement(
        doc,
        'p',
        'bio-sunlight-note bio-sunlight-status',
        t('sunlight.analysis.status.idle'),
      )
      status.dataset.role = 'sunlight-analysis-status'
      params.append(progressText, status)
      root.append(params)

      const error = createElement(doc, 'p', 'bio-sunlight-error')
      error.dataset.role = 'sunlight-analysis-error'
      error.hidden = true
      root.append(error)

      /* ── 结果摘要 ────────────────────────────────────────────── */
      const results = createElement(doc, 'section', 'bio-sunlight-section')
      results.append(
        createElement(
          doc,
          'h3',
          'bio-sunlight-section-title',
          t('sunlight.analysis.group.results'),
        ),
      )
      const summary = createElement(doc, 'dl', 'bio-sunlight-readout')
      summary.dataset.role = 'sunlight-analysis-summary'
      const READOUT_ROWS = [
        ['samples', 'sunlight.analysis.readout.samples'],
        ['instants', 'sunlight.analysis.readout.instants'],
        ['step', 'sunlight.analysis.readout.step'],
        ['mode', 'sunlight.analysis.readout.mode'],
        ['occluders', 'sunlight.analysis.readout.occluders'],
        ['site-terrain', 'sunlight.analysis.readout.site-terrain'],
        ['mean', 'sunlight.analysis.readout.mean'],
        ['min', 'sunlight.analysis.readout.min'],
        ['max', 'sunlight.analysis.readout.max'],
        ['window', 'sunlight.analysis.readout.window'],
        ['threshold', 'sunlight.analysis.readout.threshold'],
        ['compliance', 'sunlight.analysis.readout.compliance'],
        ['continuous', 'sunlight.analysis.readout.continuous'],
        ['verdict', 'sunlight.analysis.readout.verdict'],
      ]
      const readoutValues = new Map()
      for (const [role, labelKey] of READOUT_ROWS) {
        const dt = createElement(doc, 'dt', undefined, t(labelKey))
        const dd = createElement(doc, 'dd', undefined, '—')
        dd.dataset.role = `sunlight-analysis-${role}`
        readoutValues.set(role, dd)
        summary.append(dt, dd)
      }
      const explain = createElement(doc, 'p', 'bio-sunlight-note')
      explain.dataset.role = 'sunlight-analysis-explain'
      explain.hidden = true
      const judgmentNote = createElement(doc, 'p', 'bio-sunlight-note bio-sunlight-judgment')
      judgmentNote.dataset.role = 'sunlight-analysis-judgment-note'
      judgmentNote.hidden = true
      const siteNote = createElement(doc, 'p', 'bio-sunlight-note')
      siteNote.dataset.role = 'sunlight-analysis-site-basis'
      siteNote.hidden = true
      results.append(summary, explain, judgmentNote, siteNote)

      const colorbarHost = createElement(doc, 'div', 'bio-sunlight-colorbar-host')
      colorbarHost.dataset.role = 'sunlight-analysis-colorbar'
      colorbarHost.hidden = true
      results.append(colorbarHost)
      root.append(results)

      const exportNote = createElement(doc, 'p', 'bio-sunlight-note')
      exportNote.dataset.role = 'sunlight-analysis-export-note'
      exportNote.hidden = true
      root.append(exportNote)

      const footer = createElement(doc, 'p', 'bio-sunlight-footer', t('sunlight.footer'))
      root.append(footer)
      container.append(root)

      let colorbar = null
      try {
        colorbar = createColorbar({
          parent: colorbarHost,
          document: doc,
          id: `${SUNLIGHT_ANALYSIS_PANEL_ID}.colorbar`,
        })
        colorbar.hide()
      } catch (errorCaught) {
        // 色条建不出来（宿主 DOM 不完整）不该让整个面板失效：结果摘要仍可用。
        console.error('[bio-plugin-sunlight] 累计日照 colorbar 创建失败', errorCaught)
        colorbar = null
      }

      /* ── 状态同步 ────────────────────────────────────────────── */
      function viewportMissingReason() {
        if (viewport === null || typeof viewport !== 'object') {
          return t('sunlight.analysis.error.no-viewport')
        }
        if (typeof viewport.sceneMesh !== 'function') {
          return t('sunlight.analysis.error.no-viewport')
        }
        return null
      }

      function syncDate(snapshot) {
        dateSelect.value = solarDayPresetIdOf(snapshot)
      }

      function syncWindowInputs() {
        startInput.value = formatClock(startMinutes)
        endInput.value = formatClock(endMinutes)
      }

      function syncStepInput() {
        stepSelect.value = String(stepMinutes)
      }

      function syncMaxSamplesInput() {
        if (doc.activeElement !== maxInput) maxInput.value = String(maxSamples)
      }

      function syncJudgmentInputs(snapshot) {
        zoneSelect.value = snapshot.climateZone
        elderlyInput.checked = snapshot.elderly === true
      }

      function updateButtons() {
        const missing = viewportMissingReason()
        runButton.disabled = running || session.running || missing !== null
        cancelButton.disabled = !running && !session.running
        exportButton.disabled = record === null
      }

      function updateWarning() {
        const missing = viewportMissingReason()
        if (missing === null) {
          warning.hidden = true
          warning.textContent = ''
          return
        }
        warning.hidden = false
        warning.textContent = missing
      }

      function setStatus(kind, text) {
        root.dataset.status = kind
        setText(status, text)
      }

      function setProgress(done, total) {
        const ratio = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0
        const percent = Math.round(ratio * 100)
        progressBar.max = Math.max(1, Math.round(total))
        progressBar.value = Math.max(0, Math.round(done))
        progressBar.dataset.percent = String(percent)
        progressText.textContent =
          total > 0
            ? t('sunlight.analysis.progress', { done: Math.round(done), total: Math.round(total) })
            : t('sunlight.analysis.progress-idle')
      }

      function showError(message) {
        error.hidden = false
        error.textContent = message
        setStatus('error', t('sunlight.analysis.status.error'))
      }

      function clearError() {
        error.hidden = true
        error.textContent = ''
      }

      function markStale() {
        if (record === null) return
        staleNote.hidden = false
      }

      function applyDefaultWindow(snapshot) {
        const window = defaultWindowForDay(snapshot.month, snapshot.day)
        if (window.startMinutes === startMinutes && window.endMinutes === endMinutes) return
        startMinutes = window.startMinutes
        endMinutes = window.endMinutes
        syncWindowInputs()
      }

      function modeText(mode, fallbackReason) {
        const base =
          mode === 'worker'
            ? t('sunlight.analysis.mode.worker')
            : t('sunlight.analysis.mode.inline')
        if (mode === 'worker' || fallbackReason === null || fallbackReason === undefined) {
          return base
        }
        return base + t('sunlight.analysis.mode.reason', { reason: fallbackReason })
      }

      /**
       * 当前记录对应的规范判定。
       *
       * 判定日与窗口取**运行记录**（结果算的是那一天那个窗口），气候区/老年人
       * 选项取**当前状态**（用户可以在不重算的情况下修正判定条件——分钟数与
       * 区划无关）。两者不一致时 `judgeSunlightCompliance` 会给
       * `insufficient-data` 并说明原因。
       */
      function judgmentOf(current) {
        if (current === null) return null
        const snapshot = state.get()
        return judgeSunlightCompliance({
          minutesPerSample: current.result.minutes,
          windowMinutes: current.result.windowMinutes,
          dateType: judgmentDateTypeOf(current.state.month, current.state.day),
          climateZone: snapshot.climateZone,
          isElderly: snapshot.elderly === true,
          stepMinutes: current.result.stepMinutes,
          month: current.state.month,
          day: current.state.day,
        })
      }

      /** 最不利采样点的最长连续日照（需要逐时刻命中序列）。 */
      function continuousTextOf(current, judgment) {
        const hits = current?.result?.hits ?? null
        if (hits === null) return t('sunlight.analysis.continuous.unrecorded')
        if (judgment === null || judgment.worstMinutes === null) return '—'
        const minutes = current.result.minutes
        let worstIndex = -1
        for (let index = 0; index < minutes.length; index += 1) {
          if (minutes[index] === judgment.worstMinutes) {
            worstIndex = index
            break
          }
        }
        if (worstIndex < 0) return '—'
        const continuous = maxContinuousMinutes({
          hits,
          sunCount: current.result.sunDirectionCount,
          sampleIndex: worstIndex,
          stepMinutes: current.result.stepMinutes,
        })
        return minutesText(continuous)
      }

      function complianceTextOf(judgment) {
        if (judgment === null) return '—'
        if (judgment.verdict === 'insufficient-data') {
          return t('sunlight.analysis.compliance-insufficient')
        }
        const rate = (judgment.complianceRate * 100).toFixed(1)
        return t('sunlight.analysis.compliance', {
          rate,
          compliant: judgment.compliantCount,
          total: judgment.totalCount,
        })
      }

      function updateJudgment(current) {
        const judgment = judgmentOf(current)
        if (judgment === null) {
          readoutValues.get('threshold').textContent = '—'
          readoutValues.get('compliance').textContent = '—'
          readoutValues.get('continuous').textContent = '—'
          readoutValues.get('verdict').textContent = '—'
          judgmentNote.hidden = true
          judgmentNote.textContent = ''
          root.dataset.verdict = ''
          return
        }
        readoutValues.get('threshold').textContent =
          judgment.thresholdMinutes === null ? '—' : thresholdLabel(judgment.thresholdMinutes)
        readoutValues.get('compliance').textContent = complianceTextOf(judgment)
        readoutValues.get('continuous').textContent = continuousTextOf(current, judgment)
        readoutValues.get('verdict').textContent = sunlightVerdictText(judgment)
        root.dataset.verdict = judgment.verdict
        judgmentNote.hidden = false
        judgmentNote.textContent =
          judgment.verdict === 'insufficient-data'
            ? t('sunlight.analysis.judgment.insufficient', { reason: judgment.reason ?? '' })
            : t('sunlight.analysis.judgment.basis', {
                basis: judgment.basis,
                verdict: sunlightVerdictText(judgment),
              })
      }

      /** 周边遮挡体读数：总数 + 其中的场地标记数（M2 场地联动）。 */
      function occludersTextOf(current) {
        const total = current?.result?.occluderBodyCount
        const marked = current?.result?.contextOccluderCount
        if (!Number.isFinite(total)) return '—'
        return Number.isFinite(marked)
          ? t('sunlight.analysis.occluders', { total, marked })
          : t('sunlight.analysis.occluders-plain', { total })
      }

      function updateSummary(current) {
        if (current === null) return
        const stats = current.result.stats ?? {}
        readoutValues.get('samples').textContent = String(
          stats.sampleCount ?? current.result.minutes.length,
        )
        readoutValues.get('instants').textContent = String(
          stats.sunDirectionCount ?? current.result.sunDirectionCount,
        )
        readoutValues.get('step').textContent = minutesText(current.result.stepMinutes)
        readoutValues.get('mode').textContent = modeText(
          current.result.mode,
          current.fallbackReason,
        )
        readoutValues.get('occluders').textContent = occludersTextOf(current)
        const basis = current.result.siteBasis ?? null
        readoutValues.get('site-terrain').textContent =
          basis === null || typeof basis.terrainText !== 'string' ? '—' : basis.terrainText
        if (basis !== null && basis.linked === true) {
          siteNote.hidden = false
          siteNote.textContent = t('sunlight.analysis.site-basis', {
            north: Number(current.state?.trueNorthDeg ?? 0).toFixed(2),
            terrain: basis.terrainText,
            occluders: basis.contextOccluderCount ?? 0,
          })
        } else {
          siteNote.hidden = true
          siteNote.textContent = ''
        }
        readoutValues.get('mean').textContent = minutesText(stats.mean)
        readoutValues.get('min').textContent = minutesText(stats.min)
        readoutValues.get('max').textContent = minutesText(stats.max)
        readoutValues.get('window').textContent = minutesText(current.result.windowMinutes)
        explain.hidden = false
        explain.textContent = t('sunlight.analysis.explain', {
          samples: stats.sampleCount ?? current.result.minutes.length,
          instants: stats.sunDirectionCount ?? current.result.sunDirectionCount,
          step: Math.round(current.result.stepMinutes),
          mode: modeText(current.result.mode, current.fallbackReason),
        })
        updateJudgment(current)
      }

      function renderColorbar(windowMinutes) {
        if (colorbar === null) return
        colorbarHost.hidden = false
        const gradient = sunlightHeatGradientCss()
        colorbar.render(
          {
            title: t('sunlight.analysis.colorbar.title'),
            ticks: sunlightColorbarTicks(windowMinutes),
            gradient,
            note: t('sunlight.analysis.colorbar.note', {
              hours: formatSunlightHours(windowMinutes),
              minutes: Math.round(windowMinutes),
            }),
          },
          { width: 260, height: 280, windowWidth: 1600 },
        )
      }

      /** 渲染"最近一次运行记录"（本面板跑的、AI 跑的、重挂载前的都走这里）。 */
      function renderRecord(current) {
        record = current
        if (current === null) {
          readoutValues.get('samples').textContent = '—'
          readoutValues.get('instants').textContent = '—'
          readoutValues.get('step').textContent = '—'
          readoutValues.get('mode').textContent = '—'
          readoutValues.get('occluders').textContent = '—'
          readoutValues.get('site-terrain').textContent = '—'
          siteNote.hidden = true
          siteNote.textContent = ''
          readoutValues.get('mean').textContent = '—'
          readoutValues.get('min').textContent = '—'
          readoutValues.get('max').textContent = '—'
          readoutValues.get('window').textContent = '—'
          readoutValues.get('threshold').textContent = '—'
          readoutValues.get('compliance').textContent = '—'
          readoutValues.get('continuous').textContent = '—'
          readoutValues.get('verdict').textContent = '—'
          explain.hidden = true
          judgmentNote.hidden = true
          colorbarHost.hidden = true
          if (colorbar !== null) colorbar.hide()
          exportNote.hidden = true
          setProgress(0, 0)
          updateButtons()
          return
        }
        updateSummary(current)
        renderColorbar(current.result.windowMinutes)
        setProgress(current.result.minutes.length, current.result.minutes.length)
        setStatus('done', t('sunlight.analysis.status.done'))
        staleNote.hidden = true
        updateButtons()
      }

      function readWindow() {
        const start = parseClockText(startInput.value)
        if (start === null) throw new RangeError(t('sunlight.error.start-format'))
        const end = parseClockText(endInput.value)
        if (end === null) throw new RangeError(t('sunlight.error.end-format'))
        windowTimeCount(start, end, stepMinutes)
        return { startMinutes: start, endMinutes: end, stepMinutes }
      }

      /** 会话错误 code → 面板文案。 */
      function messageForSessionError(errorCaught) {
        const code = errorCaught?.code
        const reason =
          errorCaught instanceof Error ? errorCaught.message : String(errorCaught)
        switch (code) {
          case SUNLIGHT_SESSION_ERRORS.noViewport:
            return t('sunlight.analysis.error.no-viewport')
          case SUNLIGHT_SESSION_ERRORS.noModel:
            return t('sunlight.analysis.error.no-model')
          case SUNLIGHT_SESSION_ERRORS.noSamples:
            return t('sunlight.analysis.error.no-samples')
          case SUNLIGHT_SESSION_ERRORS.zeroSun:
            return t('sunlight.analysis.zero-samples')
          case SUNLIGHT_SESSION_ERRORS.badWindow:
            return t('sunlight.analysis.error.bad-window', { reason })
          case SUNLIGHT_SESSION_ERRORS.running:
            return t('sunlight.analysis.error.running')
          case SUNLIGHT_SESSION_ERRORS.disposed:
            return t('sunlight.analysis.error.disposed')
          default:
            return t('sunlight.analysis.error.run', { reason })
        }
      }

      /* ── 执行 / 取消 / 导出 ─────────────────────────────────── */
      function execute() {
        if (running || session.running) return
        clearError()
        const missing = viewportMissingReason()
        if (missing !== null) {
          showError(missing)
          return
        }
        let window
        try {
          window = readWindow()
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.error.bad-window', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }
        let handle
        try {
          handle = session.run({
            startMinutes: window.startMinutes,
            endMinutes: window.endMinutes,
            stepMinutes: window.stepMinutes,
            maxSamples,
          })
        } catch (errorCaught) {
          showError(messageForSessionError(errorCaught))
          return
        }

        running = true
        staleNote.hidden = true
        exportNote.hidden = true
        setProgress(0, 0)
        readoutValues.get('mode').textContent = modeText(handle.mode, handle.fallbackReason)
        setStatus('running', t('sunlight.analysis.status.running'))
        updateButtons()

        handle.promise.then(
          (value) => {
            running = false
            updateButtons()
            if (value === null || typeof value !== 'object' || value.cancelled === true) return
            renderRecord(value)
          },
          (errorCaught) => {
            running = false
            updateButtons()
            showError(messageForSessionError(errorCaught))
          },
        )
      }

      function cancelRun() {
        if (!running && !session.running) return
        try {
          session.cancel()
        } catch (errorCaught) {
          console.error('[bio-plugin-sunlight] 取消分析失败', errorCaught)
        }
        running = false
        updateButtons()
        setStatus('cancelled', t('sunlight.analysis.status.cancelled'))
      }

      function exportReport() {
        clearError()
        if (record === null) {
          showError(t('sunlight.analysis.export.no-result'))
          return
        }
        const judgment = judgmentOf(record)
        let report
        try {
          report = buildSunlightReport({
            state: record.state,
            result: record.result,
            judgment,
            generatedAt: new Date(),
          })
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.export.failed', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }
        const download =
          typeof options.download === 'function'
            ? options.download
            : (file) => downloadTextFile(doc, file)
        try {
          download({
            filename: report.filenames.markdown,
            text: report.markdown,
            mime: SUNLIGHT_REPORT_MIME.markdown,
          })
          download({
            filename: report.filenames.csv,
            text: report.csv,
            mime: SUNLIGHT_REPORT_MIME.csv,
          })
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.export.failed', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }
        exportNote.hidden = false
        exportNote.textContent = t('sunlight.analysis.export.done', {
          markdown: report.filenames.markdown,
          csv: report.filenames.csv,
        })
        setStatus('exported', t('sunlight.analysis.status.exported'))
      }

      /* ── 输入绑定 ────────────────────────────────────────────── */
      dateSelect.addEventListener('change', () => {
        if (dateSelect.value === 'custom') return
        const preset = SOLAR_DAY_PRESETS.find((candidate) => candidate.id === dateSelect.value)
        if (preset === undefined) return
        state.set({ month: preset.month, day: preset.day })
      })

      startInput.addEventListener('change', () => {
        const parsed = parseClockText(startInput.value)
        if (parsed === null) return
        startMinutes = parsed
        windowCustomized = true
        markStale()
      })
      endInput.addEventListener('change', () => {
        const parsed = parseClockText(endInput.value)
        if (parsed === null) return
        endMinutes = parsed
        windowCustomized = true
        markStale()
      })
      stepSelect.addEventListener('change', () => {
        const parsed = Number(stepSelect.value)
        if (!Number.isInteger(parsed) || parsed < 1) return
        stepMinutes = parsed
        markStale()
      })
      maxInput.addEventListener('input', () => {
        const parsed = Number(maxInput.value)
        if (!Number.isInteger(parsed) || parsed < 1) return
        maxSamples = parsed
        markStale()
      })
      zoneSelect.addEventListener('change', () => {
        const zone = zoneSelect.value
        try {
          state.set({ climateZone: zone })
        } catch (errorCaught) {
          console.error('[bio-plugin-sunlight] 设置建筑气候区划失败', errorCaught)
        }
      })
      elderlyInput.addEventListener('change', () => {
        state.set({ elderly: elderlyInput.checked === true })
      })
      runButton.addEventListener('click', () => execute())
      cancelButton.addEventListener('click', () => cancelRun())
      exportButton.addEventListener('click', () => exportReport())

      const offState = state.subscribe((snapshot) => {
        syncDate(snapshot)
        if (!windowCustomized) applyDefaultWindow(snapshot)
        syncJudgmentInputs(snapshot)
        // 气候区/老年人标准变了：判定是纯计数，不必重跑分析，直接重算重绘。
        if (record !== null) updateJudgment(record)
        markStale()
      })
      const offScene =
        viewport !== null && typeof viewport.onSceneMeshChange === 'function'
          ? viewport.onSceneMeshChange(() => markStale())
          : null
      // 共享会话：AI 工具跑完分析后面板同步显示同一份结果。
      const offSession =
        typeof session.subscribe === 'function'
          ? session.subscribe((next) => {
              if (next !== null && next !== record) renderRecord(next)
            })
          : null

      /* ── 首帧 ────────────────────────────────────────────────── */
      syncDate(initial)
      syncWindowInputs()
      syncStepInput()
      syncMaxSamplesInput()
      syncJudgmentInputs(initial)
      updateWarning()
      if (record !== null) renderRecord(record)
      else updateButtons()
      setProgress(0, 0)

      return () => {
        try {
          if (running || session.running) session.cancel()
        } catch {
          // 卸载时的取消失败不值得 blocking：session.dispose 还会再试一次。
        }
        if (ownsRunner) {
          try {
            session.dispose()
          } catch (errorCaught) {
            console.error('[bio-plugin-sunlight] 释放分析会话失败', errorCaught)
          }
          if (runner !== null && typeof runner.dispose === 'function') {
            try {
              runner.dispose()
            } catch {
              // 同上。
            }
          }
        }
        if (typeof offState === 'function') offState()
        if (typeof offScene === 'function') offScene()
        if (typeof offSession === 'function') offSession()
        if (colorbar !== null) colorbar.destroy()
        colorbar = null
        if (heatmap !== null && typeof heatmap.clear === 'function') {
          try {
            heatmap.clear()
          } catch (errorCaught) {
            console.error('[bio-plugin-sunlight] 清空云图失败', errorCaught)
          }
        }
        root.remove()
      }
    },
  }
}
