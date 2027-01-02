/**
 * 多高层「楼层指标表」对话框（ADR-0085 §4 M1）。
 *
 * 数据来自 `GET /api/struct/multistory/metrics`（服务端结构化报告：按塔号、
 * 楼层、工况组织，含合向与 X/Y 分向位移、位移比、层间位移角与跳过原因）。
 * 一键导出 CSV 用同源的 `?format=csv` 文本（不在客户端另算一套口径）。
 * 不 import bio-ui、不 import 其它插件。
 */

import { t } from './i18n.js'
import { MULTISTORY_STYLES } from './styles.js'
import {
  el,
  ensureStyles,
  messageOf,
  notifyHost,
  openHostDialog,
  setDialogError,
} from './ui.js'

export const METRICS_DIALOG_ID = 'struct-multistory.metrics'

const STYLE_ID = 'bio-plugin-struct-multistory.styles'

function notify(api, message, kind = 'info') {
  notifyHost(api, message, kind)
}

/** 显示数值：有限数按位数截断；缺失显示 `—`。 */
export function formatMetricNumber(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

/** 取某个工况的逐层行（缺省第一工况；找不到返回空数组）。 */
export function metricsRowsForCase(report, caseName) {
  const cases = Array.isArray(report?.cases) ? report.cases : []
  if (cases.length === 0) return { entry: null, rows: [] }
  const wanted = typeof caseName === 'string' && caseName !== '' ? caseName : cases[0].name
  const entry = cases.find((candidate) => candidate.name === wanted) ?? cases[0]
  return { entry, rows: Array.isArray(entry?.rows) ? entry.rows : [] }
}

/** 生成导出文件名（含塔号/工况/日期）。 */
export function metricsCsvFileName(caseName, now = new Date()) {
  const date = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(
    date.getDate(),
  ).padStart(2, '0')}`
  const safe = String(caseName ?? 'all').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'all'
  return `${t('multistory.metrics.file-prefix')}${safe}-${stamp}.csv`
}

function defaultDownload(fileName, text, doc) {
  const BlobCtor = typeof Blob === 'function' ? Blob : null
  const location = doc?.defaultView ?? (typeof globalThis !== 'undefined' ? globalThis : null)
  const URLCtor = location?.URL ?? (typeof URL === 'function' ? URL : null)
  if (BlobCtor === null || URLCtor === null || doc === null || doc === undefined) {
    return { ok: false, reason: t('multistory.metrics.download-unavailable') }
  }
  try {
    const blob = new BlobCtor([text], { type: 'text/csv;charset=utf-8' })
    const url = URLCtor.createObjectURL(blob)
    const anchor = doc.createElement('a')
    anchor.href = url
    anchor.download = fileName
    anchor.hidden = true
    const parent = doc.body ?? doc.documentElement
    if (parent !== null && parent !== undefined && typeof parent.append === 'function') {
      parent.append(anchor)
    }
    if (typeof anchor.click === 'function') anchor.click()
    if (typeof anchor.remove === 'function') anchor.remove()
    if (typeof URLCtor.revokeObjectURL === 'function') URLCtor.revokeObjectURL(url)
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: messageOf(error) }
  }
}

async function requestJson(fetchImpl, url, init) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: t('multistory.metrics.fetch-missing') }
  }
  let response
  try {
    response = await fetchImpl(url, {
      headers: { 'content-type': 'application/json' },
      ...(init ?? {}),
    })
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  let body = null
  try {
    const text = await response.text()
    body = text === '' ? null : JSON.parse(text)
  } catch (error) {
    return { ok: false, error: t('multistory.metrics.invalid-json', { reason: messageOf(error) }) }
  }
  if (response.ok === true || (response.ok === undefined && response.status >= 200 && response.status < 300)) {
    return { ok: true, body }
  }
  const issues = Array.isArray(body?.issues)
    ? body.issues
        .map((issue) =>
          t('multistory.metrics.issue', {
            field: issue.field ?? t('multistory.metrics.issue-field-default'),
            message: issue.message ?? t('multistory.metrics.issue-message-default'),
          }),
        )
        .join('\n')
    : body?.error?.message ?? `HTTP ${String(response.status)}`
  return { ok: false, error: String(issues) }
}

/**
 * 打开「楼层指标表」对话框。
 *
 * @param {object} api 宿主 facade
 * @param {{fetch?: Function|null, download?: Function, now?: Date}} [options]
 */
export function openStoreyMetricsDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const fetchImpl =
    settings.fetch !== undefined
      ? settings.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null
  let closed = false
  let disposeStyles = null
  const handle = openHostDialog(api, {
    id: METRICS_DIALOG_ID,
    title: t('multistory.metrics.title'),
    size: 'xwide',
    modal: true,
    className: 'bio-multistory-dialog-shell',
    onClose: () => {
      closed = true
      if (typeof disposeStyles === 'function') disposeStyles()
    },
  })
  if (handle === null || handle === undefined) {
    notify(api, t('multistory.common.no-dialog'), 'error')
    return null
  }
  const doc = handle.root?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    notify(api, t('multistory.common.no-dialog'), 'error')
    return null
  }
  disposeStyles = ensureStyles(api, STYLE_ID, MULTISTORY_STYLES, doc)

  const errorNode = el(doc, 'div', {
    class: 'bio-multistory-error',
    hidden: true,
    'data-role': 'error',
  })
  const statusNode = el(doc, 'div', {
    class: 'bio-multistory-status',
    text: t('multistory.common.loading'),
    'data-role': 'status',
  })
  const staleNode = el(doc, 'div', {
    class: 'bio-multistory-hint',
    text: t('multistory.metrics.stale'),
    hidden: true,
    'data-role': 'stale',
  })
  const caseSelect = el(doc, 'select', {
    class: 'bio-multistory-select',
    'data-role': 'case',
    onchange: () => {
      render()
    },
  })
  const tableWrap = el(doc, 'div', {
    class: 'bio-multistory-table-wrap',
    'data-role': 'metrics-table',
  })
  const root = el(doc, 'div', { class: 'bio-multistory-dialog' }, [
    el(doc, 'p', { class: 'bio-multistory-hint', text: t('multistory.metrics.description') }),
    el(doc, 'div', { class: 'bio-multistory-toolbar' }, [
      el(doc, 'label', { class: 'bio-multistory-field' }, [
        el(doc, 'span', { text: t('multistory.metrics.case') }),
        caseSelect,
      ]),
    ]),
    staleNode,
    statusNode,
    errorNode,
    tableWrap,
  ])
  handle.body.append(root)

  let report = { storeys: [], cases: [], notes: [] }
  let stale = false

  const showError = (message) => {
    errorNode.textContent = message
    errorNode.hidden = false
    setDialogError(handle, message)
  }
  const clearError = () => {
    errorNode.textContent = ''
    errorNode.hidden = true
    setDialogError(handle, '')
  }

  const render = () => {
    const doc2 = tableWrap.ownerDocument ?? doc
    const caseName = caseSelect.value
    const { rows } = metricsRowsForCase(report, caseName)
    staleNode.hidden = !stale
    if (rows.length === 0) {
      const empty =
        report.cases.length === 0 && report.notes.length > 0
          ? report.notes.join('；')
          : t('multistory.metrics.empty')
      tableWrap.replaceChildren(el(doc2, 'p', { class: 'bio-multistory-hint', text: empty }))
      return
    }
    const table = el(doc2, 'table', { class: 'bio-multistory-table' })
    const head = el(doc2, 'thead', {}, [
      el(doc2, 'tr', {}, [
        t('multistory.metrics.col.floor'),
        t('multistory.metrics.col.members'),
        t('multistory.metrics.col.height'),
        t('multistory.metrics.col.max-disp'),
        t('multistory.metrics.col.avg-disp'),
        t('multistory.metrics.col.ratio'),
        t('multistory.metrics.col.direction'),
        t('multistory.metrics.col.drift'),
        t('multistory.metrics.col.angle'),
        t('multistory.metrics.col.skipped'),
      ].map((text) => el(doc2, 'th', { text }))),
    ])
    const body = el(doc2, 'tbody')
    for (const row of rows) {
      const floor = `${row.tower === null ? '' : `${row.tower} / `}${row.name}`
      const reasons = Array.isArray(row.skipped) ? row.skipped.join('；') : ''
      const directionText =
        row.displacement === null || row.displacement === undefined
          ? '—'
          : ['x', 'y']
              .map((axis) => {
                const detail = row.displacement[axis]
                if (detail === undefined || detail === null) return '—'
                return t('multistory.metrics.direction.stats', {
                  label: axis.toUpperCase(),
                  max: formatMetricNumber(detail.max),
                  avg: formatMetricNumber(detail.avg),
                  ratio: detail.ratio === null ? '—' : formatMetricNumber(detail.ratio, 3),
                })
              })
              .join('；')
      const directionDetails = el(doc2, 'details', { 'data-role': 'direction-details' }, [
        el(doc2, 'summary', { text: t('multistory.metrics.col.direction') }),
        el(doc2, 'div', {
          class: 'bio-multistory-hint',
          'data-role': 'direction-stats',
          text: directionText,
        }),
      ])
      body.append(
        el(doc2, 'tr', {}, [
          el(doc2, 'td', { text: floor }),
          el(doc2, 'td', { class: 'is-numeric', text: String(row.memberCount ?? 0) }),
          el(doc2, 'td', { class: 'is-numeric', text: formatMetricNumber(row.height, 3) }),
          el(doc2, 'td', { class: 'is-numeric', text: formatMetricNumber(row.displacement?.combined.max) }),
          el(doc2, 'td', { class: 'is-numeric', text: formatMetricNumber(row.displacement?.combined.avg) }),
          el(doc2, 'td', { class: 'is-numeric', text: formatMetricNumber(row.displacement?.combined.ratio, 3) }),
          el(doc2, 'td', {}, [directionDetails]),
          el(doc2, 'td', { class: 'is-numeric', text: formatMetricNumber(row.driftRatio, 6) }),
          el(doc2, 'td', {
            class: 'is-numeric',
            text: row.driftAngle === null ? '—' : `1/${formatMetricNumber(row.driftAngle, 0)}`,
          }),
          el(doc2, 'td', { class: 'is-wrap', text: reasons }),
        ]),
      )
    }
    table.append(head, body)
    tableWrap.replaceChildren(table)
  }

  const reload = async () => {
    clearError()
    statusNode.textContent = t('multistory.common.loading')
    const result = await requestJson(fetchImpl, '/api/struct/multistory/metrics', { method: 'GET' })
    if (closed) return
    if (!result.ok) {
      statusNode.textContent = ''
      showError(t('multistory.common.read-failed', { reason: result.error }))
      return
    }
    const body = result.body ?? {}
    if (body.ok !== true) {
      statusNode.textContent = ''
      showError(body?.error?.message ?? t('multistory.metrics.read-failed'))
      return
    }
    report = body.report ?? { storeys: [], cases: [], notes: [] }
    stale = body.stale === true
    statusNode.textContent = ''
    const caseEntries = Array.isArray(report.cases) ? report.cases : []
    caseSelect.replaceChildren(
      ...caseEntries.map((entry) => el(doc, 'option', { value: entry.name, text: entry.name })),
    )
    caseSelect.value = caseEntries[0]?.name ?? ''
    render()
  }

  const exportCsv = async () => {
    clearError()
    statusNode.textContent = t('multistory.metrics.loading-csv')
    const caseName = caseSelect.value
    const query = caseName === '' ? '?format=csv' : `?format=csv&caseName=${encodeURIComponent(caseName)}`
    const result = await requestJson(fetchImpl, `/api/struct/multistory/metrics${query}`, {
      method: 'GET',
    })
    if (closed) return
    if (!result.ok) {
      statusNode.textContent = ''
      showError(t('multistory.metrics.export-failed', { reason: result.error }))
      return
    }
    const body = result.body ?? {}
    const csv = typeof body.csv === 'string' ? body.csv : null
    if (csv === null) {
      statusNode.textContent = ''
      showError(t('multistory.metrics.export-failed', { reason: t('multistory.metrics.no-csv') }))
      return
    }
    const fileName = metricsCsvFileName(caseName === '' ? 'all' : caseName, settings.now)
    const outcome =
      typeof settings.download === 'function'
        ? settings.download(fileName, csv)
        : defaultDownload(fileName, csv, doc)
    if (outcome !== null && typeof outcome === 'object' && outcome.ok === false) {
      statusNode.textContent = ''
      showError(t('multistory.metrics.export-failed', { reason: outcome.reason ?? t('multistory.metrics.download-failed') }))
      return
    }
    statusNode.textContent = t('multistory.metrics.exported', { name: fileName })
    notify(api, t('multistory.metrics.exported', { name: fileName }), 'info')
  }

  const footer = handle.footer ?? handle.root
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.append(
      el(doc, 'div', { class: 'bio-multistory-footer' }, [
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.common.refresh'),
          'data-role': 'refresh',
          onclick: () => {
            void reload()
          },
        }),
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.metrics.export'),
          'data-role': 'export',
          onclick: () => {
            void exportCsv()
          },
        }),
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn is-primary',
          text: t('multistory.common.close'),
          'data-role': 'close',
          onclick: () => {
            if (typeof handle.close === 'function') handle.close()
          },
        }),
      ]),
    )
  }

  void reload()
  return handle
}
