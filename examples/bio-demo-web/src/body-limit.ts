import type { IncomingMessage } from 'node:http'

/**
 * 请求体读取的**唯一入口**：流式字节上限，不信任 `Content-Length`。
 *
 * 为什么不能只看 `Content-Length`：
 * - 分块传输（`Transfer-Encoding: chunked`）根本没有这个头；
 * - 客户端可以谎报一个小值，再继续发大 body；
 * - Node 的 `request` 默认会把整个 body 收进内存，恶意请求可直接打爆进程。
 *
 * 因此这里逐块累计字节，超过上限立刻停止读取并抛
 * {@link RequestBodyTooLargeError}；路由层把它映射成 413，而不是 500。
 *
 * 上限默认 32 MiB，可用 `BIO_MAX_BODY_BYTES` 覆盖；DXF / S2K / Solid 等
 * 本来就允许大载荷的路由再传入自己的上限（见 `server.ts` 的调用点）。
 */

/** 默认请求体上限：32 MiB。 */
export const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024

/** 从环境变量读正整数上限；非法值回退默认（部署方写错不该让服务起不来）。 */
export function bodyLimitFromEnv(value: string | undefined, fallback = DEFAULT_MAX_BODY_BYTES): number {
  if (value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback
  return parsed
}

/** 进程级默认上限（可在启动时用 `BIO_MAX_BODY_BYTES` 调大，供自建部署）。 */
export const MAX_BODY_BYTES = bodyLimitFromEnv(process.env['BIO_MAX_BODY_BYTES'])

/** 请求体超限：路由层映射 413，不当作内部错误。 */
export class RequestBodyTooLargeError extends Error {
  readonly code = 'request-body-too-large'
  readonly status = 413
  readonly limitBytes: number

  constructor(limitBytes: number) {
    super(
      `请求体超过上限 ${(limitBytes / 1024 / 1024).toFixed(1)} MB；` +
        '请拆分请求，或用 BIO_MAX_BODY_BYTES 调大服务端上限。',
    )
    this.name = 'RequestBodyTooLargeError'
    this.limitBytes = limitBytes
  }
}

/** 读请求体的选项。 */
export interface ReadBodyOptions {
  /** 字节上限；省略 = {@link MAX_BODY_BYTES}。 */
  readonly limit?: number
}

/**
 * 流式读取请求体，超过 `limit` 立即失败。
 *
 * 超限时用 `iterator({ destroyOnReturn: false })` 退出：**不销毁底层 socket**，
 * 这样外层还能把 413 写回客户端（普通 `for await` 提前 return 会 destroy
 * 连接，客户端只看到 ECONNRESET，反而拿不到可读原因）。
 */
export async function readRequestBody(
  request: IncomingMessage,
  options: ReadBodyOptions = {},
): Promise<Buffer> {
  const limit = options.limit ?? MAX_BODY_BYTES

  // 先看声明长度：明显超限时直接 413，不必等客户端把第一块发完。
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) {
    throw new RequestBodyTooLargeError(limit)
  }

  const iterator = request.iterator({ destroyOnReturn: false })
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const next = await iterator.next()
    if (next.done === true) break
    const chunk = next.value as Buffer
    total += chunk.length
    if (total > limit) {
      // 不再读后续数据；不销毁 socket，交给路由层回 413。
      await iterator.return?.()
      throw new RequestBodyTooLargeError(limit)
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

/** 请求体不是合法 JSON：路由层统一映射 400，而不是 500。 */
export class InvalidJsonBodyError extends Error {
  readonly code = 'invalid-json'
  readonly status = 400

  constructor() {
    super('请求体不是合法 JSON')
    this.name = 'InvalidJsonBodyError'
  }
}

/**
 * 读 JSON 请求体：空 body 视为 `{}`，坏 JSON 抛 {@link InvalidJsonBodyError}。
 *
 * 这是路由层解析请求体的统一入口；用 try/catch 逐个包 11 处调用既重复、又
 * 容易漏——漏掉的那一处会被全局 catch 折成 500，客户端拿不到"哪里错了"。
 */
export async function readJsonBody(
  request: IncomingMessage,
  options: ReadBodyOptions = {},
): Promise<unknown> {
  const text = (await readRequestBody(request, options)).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new InvalidJsonBodyError()
  }
}
