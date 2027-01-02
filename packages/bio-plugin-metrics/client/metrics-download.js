/**
 * 指标报表的**浏览器下载**（ADR-0067 **M2 §4**：`metrics.export` / 面板「导出指标表」）。
 *
 * 报表正文由 `metrics-report.js` 的纯函数生成；本文件只负责把它变成用户磁盘上的
 * 一个文件（`Blob` + `URL.createObjectURL` + `<a download>`）。两者分开的原因：
 *
 * - 单测/CI 没有 DOM，但**报表内容**必须能测——纯函数部分不依赖浏览器；
 * - `metrics.export_report`（AI 工具）**不落盘**、只回文本，也复用同一份纯函数；
 * - 无 DOM / 无 `Blob` / 无 `URL.createObjectURL` 时返回可读原因，**不抛**，
 *   由调用方（命令/面板）用 `notify`/状态行告诉用户"为什么没有文件"。
 *
 * ## CSV 的 BOM
 *
 * 中文 CSV 不带 BOM 时，Excel 会按本地代码页解码成一堆乱码。所以 `.csv` 在
 * 写进 `Blob` 时**加一个** `\ufeff`；Markdown / HTML 不加（避免破坏首行/文档结构）。
 * BOM 只加在下载路径上，`buildMetricsCsv()` 的纯文本保持干净——AI 工具拿到的
 * 正文不该带 BOM。
 *
 * 纯逻辑 + 可注入的 `document` / `URL` / `Blob`：Node 单测用替身即可断言"下载了
 * 什么、文件名是什么"，不需要真的浏览器。
 */

import { t } from './i18n.js'
import { REPORT_FORMAT_CSV } from './metrics-report.js'

/** UTF-8 BOM（Excel 识别中文 CSV 用）。 */
export const UTF8_BOM = '\ufeff'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 触发一次浏览器下载。
 *
 * @param {{ fileName: string, text: string, mime?: string, format?: string }} report
 *   `metrics-report.js` 产出的报表（`buildMetricsReport()` 的 `ok:true` 分支）
 * @param {{
 *   documentRef?: object | null,
 *   urlApi?: object | null,
 *   BlobCtor?: Function | null,
 *   setTimeoutFn?: Function | null,
 * }} [options]
 * @returns {{ ok: true, fileName: string } | { ok: false, reason: string }}
 */
export function downloadReport(report, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  if (report === null || typeof report !== 'object') {
    return { ok: false, reason: t('metrics.no-report-to-download-pass-the-result-of') }
  }
  const fileName = typeof report.fileName === 'string' && report.fileName !== ''
    ? report.fileName
    : t('metrics.economic-technical-metrics-md')
  const text = typeof report.text === 'string' ? report.text : ''
  const mime =
    typeof report.mime === 'string' && report.mime !== ''
      ? report.mime
      : 'text/plain;charset=utf-8'

  const documentRef =
    settings.documentRef === undefined ? globalThis.document : settings.documentRef
  const urlApi = settings.urlApi === undefined ? globalThis.URL : settings.urlApi
  const BlobCtor = settings.BlobCtor === undefined ? globalThis.Blob : settings.BlobCtor
  const setTimeoutFn =
    settings.setTimeoutFn === undefined ? globalThis.setTimeout : settings.setTimeoutFn

  if (
    documentRef === null ||
    typeof documentRef !== 'object' ||
    typeof documentRef.createElement !== 'function'
  ) {
    return {
      ok: false,
      reason:
        t('metrics.this-host-has-no-dom-document-createelement') +
        t('metrics.the-metrics-table-text-is-still-available'),
    }
  }
  if (typeof BlobCtor !== 'function') {
    return { ok: false, reason: t('metrics.this-host-has-no-blob-constructor-cannot-create') }
  }
  // `URL` 在浏览器里是**函数**（构造函数），只判 typeof === 'object' 会误判为不可用。
  if (
    urlApi === null ||
    (typeof urlApi !== 'object' && typeof urlApi !== 'function') ||
    typeof urlApi.createObjectURL !== 'function'
  ) {
    return { ok: false, reason: t('metrics.this-host-has-no-url-createobjecturl-cannot') }
  }

  const payload = report.format === REPORT_FORMAT_CSV ? `${UTF8_BOM}${text}` : text
  let href = null
  try {
    const blob = new BlobCtor([payload], { type: mime })
    href = urlApi.createObjectURL(blob)
    const anchor = documentRef.createElement('a')
    anchor.href = href
    anchor.download = fileName
    // 用 `hidden` 属性而不是内联 `style.display`：内联样式过不了设计 token 检查，
    // 而 `hidden` 对程序化 click 触发的下载没有影响。
    anchor.hidden = true
    const parent = documentRef.body
    if (parent !== null && typeof parent === 'object' && typeof parent.append === 'function') {
      parent.append(anchor)
    }
    anchor.click()
    try {
      if (typeof anchor.remove === 'function') anchor.remove()
    } catch {
      // 摘不掉不影响下载：元素是 hidden 的。
    }
    return { ok: true, fileName }
  } catch (error) {
    return { ok: false, reason: t('metrics.failed-to-trigger-the-download-0', { 0: messageOf(error) }) }
  } finally {
    // 立刻 revoke 在部分浏览器里会取消尚未开始的下载，所以延后。
    if (href !== null) {
      const revoke = () => {
        try {
          urlApi.revokeObjectURL?.(href)
        } catch {
          // revoke 失败只泄漏一个 blob URL，不影响已触发的下载。
        }
      }
      if (typeof setTimeoutFn === 'function') {
        try {
          setTimeoutFn(revoke, 1000)
        } catch {
          revoke()
        }
      } else {
        revoke()
      }
    }
  }
}
