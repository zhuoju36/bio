/**
 * 结构制图的浏览器下载（Blob + `<a download>`）。
 *
 * 生成核心返回 SVG/DXF 字符串，PNG 由 canvas 生成 Blob；这里只负责把 Blob
 * 真正交给用户磁盘。纯逻辑 + 可注入 DOM/URL/Blob，Node 单测可以断言“下载了
 * 什么文件名、什么内容”。
 */

import { t } from './i18n.js'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 去掉文件名里的非法字符；保留中文与常用符号，超长截断时保留扩展名。 */
export function sanitizeFileName(value, fallback = 'drawing') {
  const raw = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    // eslint-disable-next-line no-useless-escape
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  if (cleaned === '') return fallback
  if (cleaned.length <= 160) return cleaned
  const match = cleaned.match(/(\.[A-Za-z0-9]{1,12})$/)
  if (match !== null && match.index !== undefined && match.index > 0) {
    const ext = match[1]
    const stem = cleaned.slice(0, Math.max(1, 160 - ext.length)).replace(/[\s.]+$/g, '')
    return `${stem || fallback}${ext}`
  }
  return cleaned.slice(0, 160)
}

/**
 * 触发一次浏览器下载。
 *
 * @param {{ blob: Blob, fileName: string,
 *   documentRef?: object | null, urlApi?: object | null,
 *   setTimeoutFn?: Function | null }} options
 * @returns {{ok:true,fileName:string}|{ok:false,reason:string}}
 */
export function downloadBlob(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const blob = settings.blob
  const fileName = sanitizeFileName(settings.fileName, 'drawing')
  const documentRef =
    settings.documentRef === undefined ? globalThis.document : settings.documentRef
  const urlApi = settings.urlApi === undefined ? globalThis.URL : settings.urlApi
  const setTimeoutFn =
    settings.setTimeoutFn === undefined ? globalThis.setTimeout : settings.setTimeoutFn

  if (blob === null || typeof blob !== 'object') {
    return { ok: false, reason: t('drawings.download.empty') }
  }
  if (
    documentRef === null ||
    typeof documentRef !== 'object' ||
    typeof documentRef.createElement !== 'function'
  ) {
    return { ok: false, reason: t('drawings.download.no-dom') }
  }
  if (
    urlApi === null ||
    (typeof urlApi !== 'object' && typeof urlApi !== 'function') ||
    typeof urlApi.createObjectURL !== 'function'
  ) {
    return { ok: false, reason: t('drawings.download.no-object-url') }
  }

  let href = null
  try {
    href = urlApi.createObjectURL(blob)
    const anchor = documentRef.createElement('a')
    anchor.href = href
    anchor.download = fileName
    anchor.hidden = true
    const parent = documentRef.body ?? documentRef.documentElement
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
    return { ok: false, reason: t('drawings.download.failed', { reason: messageOf(error) }) }
  } finally {
    if (href !== null) {
      const revoke = () => {
        try {
          urlApi.revokeObjectURL?.(href)
        } catch {
          // 只泄漏一个 blob URL，不影响已触发的下载。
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
