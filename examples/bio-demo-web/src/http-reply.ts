import { gzipSync } from 'node:zlib'

import type { ServerResponse } from 'node:http'

/**
 * HTTP 响应的"最后一公里"安全写。
 *
 * 背景：流式接口（SSE / NDJSON）在写出 200 之后才可能抛错；此时全局 catch
 * 再 `writeHead(500)` 会抛 `ERR_HTTP_HEADERS_SENT`，把原错误盖成二次异常，
 * 进程日志里只剩"headers already sent"。这里统一判 `headersSent`：
 * - 头还没发：正常写 JSON；
 * - 头已发：不再写状态行 / JSON，只把响应体收尾并让调用方记日志。
 *
 * 返回 `true` 表示真的写出了 JSON，`false` 表示响应已经无法再改。
 *
 * ## 大 JSON 响应的 gzip
 *
 * `/api/state` 的响应里有完整构件表与整份文档（10 万构件约 10 MB 级），
 * 未压缩传输是首屏与刷新最贵的一段。这里在序列化之后判断：body 超过
 * {@link JSON_GZIP_THRESHOLD_BYTES} 且客户端 `accept-encoding` 接受 gzip 时，
 * 用 `zlib.gzipSync` 压缩并设 `content-encoding: gzip`。
 *
 * **不改变 JSON 内容**：压缩的是同一串字节，客户端（fetch / XHR）解压后得到
 * 的文本与未压缩时逐字节相同。SSE / 流式响应不经过本函数，因此不会被误编码；
 * 本函数也不对已经带 `content-encoding` 的响应做二次编码（它自己就是唯一写头处）。
 */

/** 只依赖 ServerResponse 的这几个成员，单测可以用最小形状替代。 */
export interface JsonWritableResponse {
  readonly headersSent: boolean
  readonly writableEnded: boolean
  writeHead(statusCode: number, headers: Record<string, string>): unknown
  end(chunk?: string | Uint8Array): unknown
}

/**
 * 超过这个字节数才 gzip。
 *
 * 1 MB 是"压缩开销（CPU + 头）明显小于传输收益"的量级；小响应压了只是白费
 * CPU，也会让调试时的 `curl` 输出变成二进制。10 万构件的 `/api/state` 远大于它。
 */
export const JSON_GZIP_THRESHOLD_BYTES = 1024 * 1024

/**
 * gzip 压缩级别。
 *
 * 默认级别 6 在 10 万构件 `/api/state`（37 MB JSON）上压到 3.19 MB，仍高于
 * 3 MB 的传输目标；级别 8 是"能到 2.98 MB"的最低档（级别 9 体积相同但更慢）。
 * 级别 8 压一次约 2 s，所以这里按**响应对象**缓存序列化结果与压缩字节
 * （{@link encodePayload}）：同一 revision 的重复请求既不重新 stringify，
 * 也不重新压缩。
 */
export const JSON_GZIP_LEVEL = 8

/**
 * `accept-encoding` 是否接受 gzip。
 *
 * 只做标准允许的最小解析：逗号分隔的 `token[;q=…]`；`q=0` 表示明确拒绝；
 * `*` 视为"没有点名 gzip 时也接受"。畸形值按"不接受"处理——宁可少压一次，
 * 也不能给一个不认 gzip 的客户端发压缩体。
 */
export function acceptsGzip(acceptEncoding: string | undefined): boolean {
  if (acceptEncoding === undefined) return false
  let wildcard = false
  for (const part of acceptEncoding.split(',')) {
    const [rawToken, ...params] = part.split(';')
    const token = rawToken?.trim().toLowerCase()
    if (token === undefined || token === '') continue
    let q = 1
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
      if (match === null) continue
      const parsed = Number(match[1])
      if (Number.isFinite(parsed)) q = parsed
    }
    if (q <= 0) continue
    if (token === 'gzip' || token === 'x-gzip') return true
    if (token === '*') wildcard = true
  }
  return wildcard
}

/**
 * 序列化 / 压缩结果按**响应对象**缓存（`WeakMap`，随对象 GC）。
 *
 * 响应对象被当作不可变数据（本项目所有 `json()` 载荷都是现构造的响应体，
 * 发送后不再修改）；命中时同一份字节被重复写出，`JSON.stringify` 与 gzip
 * 都只付一次。这不是 API 缓存——对象由调用方持有，缓存不延长它的生命周期。
 */
interface EncodedJson {
  readonly json: string
  /** 懒压缩结果；客户端第一次要 gzip 时生成，之后的响应复用。 */
  gzip?: Buffer
}

const encodedPayloads = new WeakMap<object, EncodedJson>()

/** 取载荷的 JSON 文本（对象载荷按对象缓存；原始值不缓存）。 */
function encodePayload(payload: unknown): EncodedJson {
  if (payload === null || typeof payload !== 'object') {
    const json = JSON.stringify(payload)
    return { json: json === undefined ? '' : json }
  }
  const cached = encodedPayloads.get(payload)
  if (cached !== undefined) return cached
  const encoded: EncodedJson = { json: JSON.stringify(payload) }
  encodedPayloads.set(payload, encoded)
  return encoded
}

/** 写 JSON；头已发送时安静收尾，绝不二次写状态行。 */
export interface JsonReplyOptions {
  /** 请求的 `accept-encoding`（来自 HTTP 头）；缺省不压缩。 */
  readonly acceptEncoding?: string | undefined
}

export function writeJsonResponse(
  response: JsonWritableResponse,
  status: number,
  payload: unknown,
  options: JsonReplyOptions = {},
): boolean {
  if (response.headersSent) {
    if (!response.writableEnded) response.end()
    return false
  }
  const encoded = encodePayload(payload)
  // 按 **UTF-8 字节**判断（JSON 里有中文时字符数会明显小于传输字节数）。
  const compress =
    Buffer.byteLength(encoded.json, 'utf8') > JSON_GZIP_THRESHOLD_BYTES &&
    acceptsGzip(options.acceptEncoding)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(compress
      ? {
          'content-encoding': 'gzip',
          // 同一 URL 的响应是否压缩取决于请求头，缓存必须按它分键。
          vary: 'accept-encoding',
        }
      : {}),
  })
  let body: string | Uint8Array = encoded.json
  if (compress) {
    if (encoded.gzip === undefined) {
      encoded.gzip = gzipSync(encoded.json, { level: JSON_GZIP_LEVEL })
    }
    body = encoded.gzip
  }
  response.end(body)
  return true
}

/** 头已发送 / 已结束时安静收尾（不再尝试写状态行）。 */
export function finishResponseQuietly(response: ServerResponse): void {
  if (response.writableEnded) return
  if (!response.headersSent) {
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('internal error')
    return
  }
  response.end()
}

/** 纯函数 API 服务的标准 HTTP 响应帧（`geo-*-api` / `mesh-api` / `sdf-api` / `native-surface-api` 共用）。 */
export interface ApiJsonFrame {
  readonly status: number
  readonly body: Record<string, unknown>
}

export function apiSuccess(extra: Record<string, unknown>): ApiJsonFrame {
  return { status: 200, body: { ok: true, ...extra } }
}

export function apiBadRequest(
  code: string,
  message: string,
  field?: string,
): ApiJsonFrame {
  const error: Record<string, unknown> = { code, message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/**
 * 把 worker/spec 校验器返回的 `spec.*` 字段路径重定基到 HTTP 请求体的实际前缀。
 */
export function rebaseSpecField(
  field: string | undefined,
  prefix: string | null = null,
): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return prefix ?? 'body'
  if (!field.startsWith('spec.')) return field
  const rest = field.slice('spec.'.length)
  return prefix === null ? rest : `${prefix}.${rest}`
}
