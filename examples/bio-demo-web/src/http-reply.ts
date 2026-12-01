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
 */

/** 只依赖 ServerResponse 的这几个成员，单测可以用最小形状替代。 */
export interface JsonWritableResponse {
  readonly headersSent: boolean
  readonly writableEnded: boolean
  writeHead(statusCode: number, headers: Record<string, string>): unknown
  end(chunk?: string): unknown
}

/** 写 JSON；头已发送时安静收尾，绝不二次写状态行。 */
export function writeJsonResponse(
  response: JsonWritableResponse,
  status: number,
  payload: unknown,
): boolean {
  if (response.headersSent) {
    if (!response.writableEnded) response.end()
    return false
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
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
