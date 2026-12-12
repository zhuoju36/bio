/**
 * 「累计日照」面板（M2，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §2）。
 *
 * 与 M1 的「日照参数」面板分工：
 *
 * | 面板 | 负责 |
 * |---|---|
 * | `bio-plugin-sunlight.settings`（M1） | 城市/经纬度/真北、计算日、时刻滑块、实时阴影 |
 * | `bio-plugin-sunlight.analysis`（本文件，M2） | 时间窗/步长/采样上限、执行/取消、进度、结果摘要、云图 colorbar |
 *
 * 两个面板读同一份 `viewer-state`：计算日在本面板改，M1 面板/命令也跟着变；
 * 反过来也一样。**时间窗是分析面板自己的本地设置**（它只影响累计日照，
 * 不影响实时阴影），所以不塞进 viewer-state。
 *
 * ## 一次执行的数据链
 *
 * ```text
 * state（城市/日期/真北）
 *   + 本地时间窗/步长/采样上限
 *   + api.viewport.sceneMesh()        ← M0 只读快照
 *         ▼
 * vertexSamples()         采样点（世界坐标，去重 + 均匀跨步）
 * sunVectorsForWindow()   时间窗 → 单位太阳方向（主线程算，worker 不再算天文）
 *         ▼
 * runner.run()            worker / inline 分块
 *         ▼ 分钟数
 * heatmap.setResult()     自有 THREE.Points 云图
 * colorbar.render()       0h → 窗口时长（createColorbar）
 * 结果摘要                 N 点 / M 时刻 / 步长 K / 模式 worker|inline
 * ```
 *
 * ## 明确不做（M3）
 *
 * - 规范达标率：摘要里给 `—（规范判定将在 M3 提供）`，**不编造**阈值/百分比；
 * - CSV/HTML 报告导出、`sunlight.*` AI 工具。
 *
 * ## 降级
 *
 * - 没有 `api.viewport` / 没有 `sceneMesh()`：面板照常挂载，顶部常驻可读原因，
 *   「执行分析」禁用；点它也只显示同一原因，不假装开始；
 * - 场景没有模型、时间窗内没有地平线以上时刻、步长不整除窗口：都是可读的
 *   错误文案，不抛到用户面前；
 * - Worker 不可用：`runner` 自动 inline，摘要的「模式」如实写
 *   `inline（主线程分块）`，并附 Worker 缺席原因。
 *
 * 本文件不 import three、不 import 其它插件；colorbar 走
 * `@building-in-one/bio-viewport` 的 `createColorbar`（import map 已映射）。
 */

import { createColorbar } from '@building-in-one/bio-viewport'

import { SOLAR_DAY_PRESETS, solarDayPresetIdOf, stateSunlightInput } from './viewer-state.js'
import { formatClock } from './panel.js'
import { t } from './i18n.js'
import { SUNLIGHT_STYLES } from './styles.js'
import {
  SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES,
  SUNLIGHT_STEP_CHOICES,
  defaultWindowForDay,
  sunVectorsForWindow,
  windowTimeCount,
} from './analysis/sun-samples.js'
import { vertexSamples } from './analysis/sampling.js'
import { createSunlightRunner } from './analysis/runner.js'
import {
  formatSunlightHours,
  sunlightColorbarTicks,
  sunlightHeatGradientCss,
} from './analysis/color-scale.js'

/** 分析面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const SUNLIGHT_ANALYSIS_PANEL_ID = 'bio-plugin-sunlight.analysis'

/** 默认时间步长（分钟）：ADR-0064 的解析对照与规范日口径都用 10 min。 */
export const DEFAULT_ANALYSIS_STEP_MINUTES = 10

/** 分析面板自己的样式 id（与 M1 参数面板不同：两个面板都可能单独出现）。 */
export const SUNLIGHT_ANALYSIS_STYLE_ID = SUNLIGHT_ANALYSIS_PANEL_ID

/**
 * 解析 `HH:MM`（`type="time"` 的规范值）成当地分钟数；非法输入返回 null。
 *
 * 也接受 `H:MM` 与 `24:00`（当天结束的合法表达，与 M1 滑块的 1440 一致）。
 *
 * @param {unknown} text
 * @returns {number|null}
 */
export function parseClockText(text) {
  if (typeof text !== 'string') return null
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text)
  if (match === null) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null
  if (hours === 24 && minutes !== 0) return null
  return hours * 60 + minutes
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

/**
 * 创建分析面板描述符。
 *
 * @param {{
 *   state: ReturnType<typeof import('./viewer-state.js').createViewerState>,
 *   viewport: object | null | undefined,
 *   heatmap: { setResult(result: object): unknown, clear(): unknown, setVisible(value: boolean): unknown } | null | undefined,
 *   runner?: object | null,
 *   workerFactory?: ((url: URL|string) => object | null) | null,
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
      let stale = false
      /** 最近一次成功结果（用于标记过期/给摘要）。 */
      let lastResult = null
      /** 本次运行的采样点（云图要位置 + 分钟数一起用）。 */
      let lastSamples = null
      let lastWindowMinutes = 0
      let lastSunCount = 0
      let lastStepMinutes = stepMinutes
      let lastMode = null
      let lastFallbackReason = null
      let currentFallbackReason = null

      const runner = injectedRunner ?? createSunlightRunner({
        workerFactory: options.workerFactory,
      })
      const ownsRunner = injectedRunner === null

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
        option.textContent = preset.name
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
      actions.append(runButton, cancelButton)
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
        ['mean', 'sunlight.analysis.readout.mean'],
        ['min', 'sunlight.analysis.readout.min'],
        ['max', 'sunlight.analysis.readout.max'],
        ['window', 'sunlight.analysis.readout.window'],
        ['compliance', 'sunlight.analysis.readout.compliance'],
      ]
      const readoutValues = new Map()
      for (const [role, labelKey] of READOUT_ROWS) {
        const dt = createElement(doc, 'dt', undefined, t(labelKey))
        const dd = createElement(doc, 'dd', undefined, '—')
        dd.dataset.role = `sunlight-analysis-${role}`
        readoutValues.set(role, dd)
        summary.append(dt, dd)
      }
      readoutValues.get('compliance').textContent = t(
        'sunlight.analysis.compliance-placeholder',
      )
      const explain = createElement(doc, 'p', 'bio-sunlight-note')
      explain.dataset.role = 'sunlight-analysis-explain'
      explain.hidden = true
      results.append(summary, explain)

      const colorbarHost = createElement(doc, 'div', 'bio-sunlight-colorbar-host')
      colorbarHost.dataset.role = 'sunlight-analysis-colorbar'
      colorbarHost.hidden = true
      results.append(colorbarHost)
      root.append(results)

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

      function updateButtons() {
        const missing = viewportMissingReason()
        runButton.disabled = running || missing !== null
        cancelButton.disabled = !running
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
        if (lastResult === null) return
        stale = true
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

      function updateSummary() {
        if (lastResult === null) return
        const stats = lastResult.stats
        const meanText = t('sunlight.readout.minutes', {
          count: Math.round(stats.mean ?? 0),
        })
        readoutValues.get('samples').textContent = String(stats.sampleCount ?? 0)
        readoutValues.get('instants').textContent = String(stats.sunDirectionCount ?? lastSunCount)
        readoutValues.get('step').textContent = t('sunlight.readout.minutes', {
          count: Math.round(lastStepMinutes),
        })
        readoutValues.get('mode').textContent = modeText(lastMode, lastFallbackReason)
        readoutValues.get('mean').textContent = meanText
        readoutValues.get('min').textContent = t('sunlight.readout.minutes', {
          count: Math.round(stats.min ?? 0),
        })
        readoutValues.get('max').textContent = t('sunlight.readout.minutes', {
          count: Math.round(stats.max ?? 0),
        })
        readoutValues.get('window').textContent = t('sunlight.readout.minutes', {
          count: Math.round(lastWindowMinutes),
        })
        explain.hidden = false
        explain.textContent = t('sunlight.analysis.explain', {
          samples: stats.sampleCount ?? 0,
          instants: stats.sunDirectionCount ?? lastSunCount,
          step: Math.round(lastStepMinutes),
          mode: modeText(lastMode, lastFallbackReason),
        })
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

      function readSnapshot() {
        if (viewport === null || typeof viewport.sceneMesh !== 'function') return null
        try {
          return viewport.sceneMesh()
        } catch (errorCaught) {
          console.error('[bio-plugin-sunlight] 读取场景网格快照失败', errorCaught)
          return null
        }
      }

      function readWindow() {
        const start = parseClockText(startInput.value)
        if (start === null) throw new RangeError('开始时刻必须是 HH:MM。')
        const end = parseClockText(endInput.value)
        if (end === null) throw new RangeError('结束时刻必须是 HH:MM。')
        windowTimeCount(start, end, stepMinutes)
        return { startMinutes: start, endMinutes: end, stepMinutes }
      }

      /* ── 执行 / 取消 ────────────────────────────────────────── */
      function execute() {
        if (running) return
        clearError()
        const missing = viewportMissingReason()
        if (missing !== null) {
          showError(missing)
          return
        }
        const stateSnapshot = state.get()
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
        const snapshot = readSnapshot()
        if (
          snapshot === null ||
          !Array.isArray(snapshot.meshes) ||
          snapshot.meshes.length === 0
        ) {
          showError(t('sunlight.analysis.error.no-model'))
          return
        }
        let samples
        try {
          samples = vertexSamples(snapshot.meshes, { maxSamples })
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.error.run', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }
        if (samples.count === 0) {
          showError(t('sunlight.analysis.error.no-samples'))
          return
        }
        let sun
        try {
          sun = sunVectorsForWindow({
            ...stateSunlightInput(stateSnapshot),
            year: stateSnapshot.year,
            month: stateSnapshot.month,
            day: stateSnapshot.day,
            startMinutes: window.startMinutes,
            endMinutes: window.endMinutes,
            stepMinutes: window.stepMinutes,
          })
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.error.bad-window', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }
        if (sun.aboveHorizonCount === 0) {
          showError(t('sunlight.analysis.zero-samples'))
          return
        }

        const request = {
          meshes: snapshot.meshes,
          samples: samples.positions,
          sunVectors: sun.vectors,
          stepMinutes: window.stepMinutes,
        }
        let handle
        try {
          handle = runner.run(request, {
            onProgress(progress) {
              setProgress(progress.done, progress.total)
            },
            onDone(result) {
              finishRun(result, samples, sun)
            },
            onError(errorCaught) {
              running = false
              updateButtons()
              showError(
                t('sunlight.analysis.error.run', {
                  reason:
                    errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
                }),
              )
            },
          })
        } catch (errorCaught) {
          showError(
            t('sunlight.analysis.error.run', {
              reason: errorCaught instanceof Error ? errorCaught.message : String(errorCaught),
            }),
          )
          return
        }

        running = true
        stale = false
        staleNote.hidden = true
        lastSamples = samples
        lastWindowMinutes = sun.windowMinutes
        lastSunCount = sun.count
        lastStepMinutes = window.stepMinutes
        lastMode = handle.mode
        currentFallbackReason = handle.fallbackReason ?? null
        lastFallbackReason = currentFallbackReason
        setProgress(0, samples.count)
        readoutValues.get('mode').textContent = modeText(lastMode, lastFallbackReason)
        setStatus('running', t('sunlight.analysis.status.running'))
        updateButtons()
      }

      function finishRun(result, samples, sun) {
        running = false
        updateButtons()
        if (result === null || typeof result !== 'object' || result.cancelled === true) return
        const minutes = result.minutes
        if (!(minutes instanceof Float32Array)) {
          showError(t('sunlight.analysis.error.run', { reason: 'worker 没有返回分钟数。' }))
          return
        }
        lastResult = {
          minutes,
          stats: result.stats ?? {
            sampleCount: samples.count,
            sunDirectionCount: sun.count,
          },
        }
        lastMode = result.mode
        lastFallbackReason = currentFallbackReason
        if (heatmap !== null && typeof heatmap.setResult === 'function') {
          heatmap.setResult({
            positions: samples.positions,
            minutes,
            windowMinutes: sun.windowMinutes,
          })
        }
        renderColorbar(sun.windowMinutes)
        updateSummary()
        setProgress(samples.count, samples.count)
        setStatus('done', t('sunlight.analysis.status.done'))
      }

      function cancelRun() {
        if (!running) return
        try {
          runner.cancel()
        } catch (errorCaught) {
          console.error('[bio-plugin-sunlight] 取消分析失败', errorCaught)
        }
        running = false
        updateButtons()
        setStatus('cancelled', t('sunlight.analysis.status.cancelled'))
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
      runButton.addEventListener('click', () => execute())
      cancelButton.addEventListener('click', () => cancelRun())

      const offState = state.subscribe((snapshot) => {
        syncDate(snapshot)
        if (!windowCustomized) applyDefaultWindow(snapshot)
        markStale()
      })
      const offScene =
        viewport !== null && typeof viewport.onSceneMeshChange === 'function'
          ? viewport.onSceneMeshChange(() => markStale())
          : null

      /* ── 首帧 ────────────────────────────────────────────────── */
      syncDate(initial)
      syncWindowInputs()
      syncStepInput()
      syncMaxSamplesInput()
      updateWarning()
      updateButtons()
      setProgress(0, 0)

      return () => {
        try {
          if (running) runner.cancel()
        } catch {
          // 卸载时的取消失败不值得 blocking：runner 的 dispose 还会再试一次。
        }
        if (ownsRunner && typeof runner.dispose === 'function') {
          try {
            runner.dispose()
          } catch {
            // 同上。
          }
        }
        if (typeof offState === 'function') offState()
        if (typeof offScene === 'function') offScene()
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
