/**
 * 工程量统计 CSV 的浏览器下载（Blob + `<a download>`）。
 *
 * 与结构制图 / 工作台文件导出同一套：注入 DOM / URL / Blob，Node 测试可断言
 * "下载了什么文件名、什么字节"；不 import 其它插件客户端。
 */

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 去掉文件名里的非法字符；保留中文与常用符号。 */
export function sanitizeFileName(value, fallback = 'quantity-takeoff.csv') {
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
 * 下载原始字节（保留 UTF-8 BOM；不会走文本通道把 BOM 吃掉）。
 *
 * @param {{ bytes: Uint8Array, fileName: string, mime?: string,
 *   documentRef?: object | null, urlApi?: object | null, BlobCtor?: Function | null,
 *   setTimeoutFn?: Function | null }} options
 * @returns {{ok:true,fileName:string}|{ok:false,reason:string}}
 */
export function downloadBytes(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const bytes = settings.bytes
  const fileName = sanitizeFileName(settings.fileName, 'quantity-takeoff.csv')
  const mime = typeof settings.mime === 'string' && settings.mime !== '' ? settings.mime : 'text/csv'
  const documentRef =
    settings.documentRef === undefined ? globalThis.document : settings.documentRef
  const urlApi = settings.urlApi === undefined ? globalThis.URL : settings.urlApi
  const BlobCtor = settings.BlobCtor === undefined ? globalThis.Blob : settings.BlobCtor
  const setTimeoutFn =
    settings.setTimeoutFn === undefined ? globalThis.setTimeout : settings.setTimeoutFn

  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { ok: false, reason: '没有可下载的文件内容。' }
  }
  if (typeof BlobCtor !== 'function') {
    return { ok: false, reason: '当前宿主没有 Blob，无法触发下载。' }
  }
  if (
    documentRef === null ||
    typeof documentRef !== 'object' ||
    typeof documentRef.createElement !== 'function'
  ) {
    return { ok: false, reason: '当前宿主没有 DOM（document.createElement 不可用），无法触发下载。' }
  }
  if (
    urlApi === null ||
    (typeof urlApi !== 'object' && typeof urlApi !== 'function') ||
    typeof urlApi.createObjectURL !== 'function'
  ) {
    return { ok: false, reason: '当前宿主没有 URL.createObjectURL，无法触发下载。' }
  }

  let href = null
  try {
    const blob = new BlobCtor([bytes], { type: mime })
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
    return { ok: false, reason: `触发下载失败：${messageOf(error)}` }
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
