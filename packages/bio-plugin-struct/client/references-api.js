/**
 * 结构参照的**客户端 HTTP 纯逻辑**（不碰 DOM / three，可直接 Node 单测）。
 *
 * 与 `axes-import-dialog.js` 的请求层同一风格：函数只负责构造请求、解析响应、
 * 把服务端原文折成可读错误；不缓存、不猜数据。对话框与单测共用这一份。
 *
 * 端点（workspace 作用域，`?workspace=`）：
 *
 *  - `GET    /api/struct/references`           参照清单
 *  - `POST   /api/struct/references/scan`      扫描预览 `{ source: FileSource }`
 *  - `GET    /api/struct/references/geometry`  按图层线段 + 文字
 *  - `POST   /api/struct/references/import`    `{ source: FileSource, mode, options? }`
 *  - `PATCH  /api/struct/references/:id`       `{ visible?, name?, color?, layers?, unitScale?, origin?, rotation? }`
 *  - `POST   /api/struct/references/:id/reload` 重新读取 / 解析文件
 *  - `DELETE /api/struct/references/:id`
 */

import { t } from './i18n.js'
import { serverMessageOf, sourceErrorHint } from './axes-import-dialog.js'

export const REFERENCES_ENDPOINT = '/api/struct/references'
export const REFERENCES_GEOMETRY_ENDPOINT = '/api/struct/references/geometry'
export const REFERENCES_IMPORT_ENDPOINT = '/api/struct/references/import'
export const REFERENCES_SCAN_ENDPOINT = '/api/struct/references/scan'

/** base64 分块大小（避免 `String.fromCharCode(...chunk)` 参数过多）。 */
const BASE64_CHUNK_BYTES = 0x8000

function baseNameOfPath(path) {
  const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]
}

/** 字节 → 标准 base64（浏览器 `btoa`；Node 24 也有全局 btoa）。 */
function bytesToBase64(bytes) {
  if (bytes.length === 0) return ''
  const parts = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.length))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

/**
 * `api.fileIO.pick()` 返回的内存来源 → 统一 `FileSource` 线上载荷。
 *
 * 上传来源需要 base64（服务端 `readFileSource` 的唯一上传形状）；路径来源
 * 原样保留绝对路径，由服务端做允许根 / `..` / 真实路径校验。
 *
 * @param {unknown} source
 * @returns {{kind:'upload',name:string,bytesBase64:string}|{kind:'path',path:string,name?:string}|null}
 */
export function referenceSourcePayload(source) {
  if (source === null || typeof source !== 'object') return null
  if (source.kind === 'path') {
    if (typeof source.path !== 'string' || source.path.trim() === '') return null
    const payload = { kind: 'path', path: source.path.trim() }
    if (typeof source.name === 'string' && source.name.trim() !== '') {
      payload.name = source.name.trim()
    }
    return payload
  }
  if (source.kind === 'upload') {
    let bytesBase64 = null
    if (typeof source.bytesBase64 === 'string' && source.bytesBase64 !== '') {
      bytesBase64 = source.bytesBase64
    } else if (source.bytes instanceof Uint8Array) {
      bytesBase64 = bytesToBase64(source.bytes)
    } else if (source.bytes instanceof ArrayBuffer) {
      bytesBase64 = bytesToBase64(new Uint8Array(source.bytes))
    } else if (Array.isArray(source.bytes)) {
      bytesBase64 = bytesToBase64(Uint8Array.from(source.bytes))
    }
    if (typeof bytesBase64 !== 'string' || bytesBase64 === '') return null
    const name =
      typeof source.name === 'string' && source.name.trim() !== ''
        ? source.name.trim()
        : 'upload.dxf'
    return { kind: 'upload', name, bytesBase64 }
  }
  return null
}

/** 来源显示名（路径取最后一段；上传用 name）。 */
export function referenceSourceName(source) {
  if (source === null || typeof source !== 'object') return ''
  if (typeof source.name === 'string' && source.name.trim() !== '') return source.name.trim()
  if (typeof source.path === 'string' && source.path.trim() !== '') {
    return baseNameOfPath(source.path.trim())
  }
  return ''
}

/** 解析响应包：坏 JSON 也给出可读错误，不抛。 */
async function readJsonResponse(response) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let body = null
  try {
    body = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { body, text }
}

function failureMessageOf(body, text, status) {
  const message = serverMessageOf(body, text, status)
  const hint = sourceErrorHint(body?.error?.code)
  return hint === '' ? message : `${message}\n${hint}`
}

function workspaceQuery(workspace) {
  return `workspace=${encodeURIComponent(String(workspace ?? ''))}`
}

async function requestJson(url, init, fetchImpl, fallbackMessage) {
  const impl = fetchImpl ?? globalThis.fetch
  if (typeof impl !== 'function') {
    return { ok: false, message: t('struct.references.no-fetch') }
  }
  let response
  try {
    response = await impl(url, init)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: failureMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/** `GET /api/struct/references`（清单 + 文件状态）。 */
export async function requestReferencesList({ workspace, fetchImpl }) {
  return requestJson(
    `${REFERENCES_ENDPOINT}?${workspaceQuery(workspace)}`,
    { method: 'GET', headers: { accept: 'application/json' } },
    fetchImpl,
  )
}

/** `GET /api/struct/references/geometry`（每个可见参照的按图层线段）。 */
export async function requestReferenceGeometry({ workspace, fetchImpl }) {
  return requestJson(
    `${REFERENCES_GEOMETRY_ENDPOINT}?${workspaceQuery(workspace)}`,
    { method: 'GET', headers: { accept: 'application/json' } },
    fetchImpl,
  )
}

/**
 * `POST /api/struct/references/scan`：选择文件后先解析预览（不持久化）。
 *
 * @param {{ source: object, fetchImpl?: typeof fetch }} input
 */
export async function requestReferenceScan({ source, fetchImpl }) {
  return requestJson(
    REFERENCES_SCAN_ENDPOINT,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ source }),
    },
    fetchImpl,
  )
}

/**
 * `POST /api/struct/references/import`。
 *
 * @param {{ workspace: string, mode: 'link'|'bind', source: object, options?: object, fetchImpl?: typeof fetch }} input
 */
export async function requestReferenceImport({ workspace, mode, source, options, fetchImpl }) {
  return requestJson(
    `${REFERENCES_IMPORT_ENDPOINT}?${workspaceQuery(workspace)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ source, mode, ...(options === undefined ? {} : { options }) }),
    },
    fetchImpl,
  )
}

/** `PATCH /api/struct/references/:id`（改显隐 / 名称 / 颜色）。 */
export async function requestReferenceUpdate({ workspace, id, patch, fetchImpl }) {
  return requestJson(
    `${REFERENCES_ENDPOINT}/${encodeURIComponent(String(id))}?${workspaceQuery(workspace)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(patch ?? {}),
    },
    fetchImpl,
  )
}

/** `DELETE /api/struct/references/:id`。 */
export async function requestReferenceDelete({ workspace, id, fetchImpl }) {
  return requestJson(
    `${REFERENCES_ENDPOINT}/${encodeURIComponent(String(id))}?${workspaceQuery(workspace)}`,
    { method: 'DELETE', headers: { accept: 'application/json' } },
    fetchImpl,
  )
}

/**
 * `POST /api/struct/references/:id/reload`：重新读取 / 解析文件（缺失恢复
 * 或外部文件更新后用）。返回 `{ reference, geometry }`；几何的 `status`
 * 仍可能是 `error`（文件缺失 / 解析失败），调用方要如实显示。
 */
export async function requestReferenceReload({ workspace, id, fetchImpl }) {
  return requestJson(
    `${REFERENCES_ENDPOINT}/${encodeURIComponent(String(id))}/reload?${workspaceQuery(workspace)}`,
    { method: 'POST', headers: { accept: 'application/json' } },
    fetchImpl,
  )
}
