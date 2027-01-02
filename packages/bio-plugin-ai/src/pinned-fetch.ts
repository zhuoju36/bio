import type { LookupAddress, LookupAllOptions, LookupOneOptions } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'

import { AiBaseUrlError, normalizeHostname } from './base-url.ts'

/**
 * 固定 DNS 解析结果的 HTTP/HTTPS 请求封装（防 DNS rebinding / TOCTOU SSRF）。
 *
 * 为什么不能在 `checkAiBaseUrl` 之后直接调用普通 `fetch(url)`：
 * `checkAiBaseUrl` 的 `dns.lookup` 与 `fetch` 内部连接时的 `getaddrinfo` 是两次
 * 独立解析。对 TTL=0 的攻击者域名，第一次可返回合法 IP、第二次就重绑定到云元数据
 * （`169.254.169.254` / `168.63.129.16` / `fd00:ec2::254`）或内网服务。
 *
 * 这里用 Node 内置 `node:http` / `node:https`（零外部依赖），通过自定义 `lookup`
 * 只返回刚刚通过安全校验的 IP 列表：
 * - 原始 URL 的主机名继续用于 HTTP `Host` 头与 TLS SNI（`servername`）证书校验；
 * - 每次请求使用独立短命 `Agent({ keepAlive: false })`，并在 `close()` 里销毁，
 *   不复用跨请求的旧连接；
 * - `node:http` / `node:https` 默认绝不跟随 3xx 重定向，与 `redirect: 'manual'` 同口径。
 */

export interface PinnedFetchInit {
  readonly method: string
  readonly headers: Record<string, string>
  readonly body?: string
  readonly signal?: AbortSignal
  readonly redirect?: 'manual' | 'follow' | 'error'
}

export interface PinnedFetchResponse {
  readonly ok: boolean
  readonly status: number
  readonly headers: { get(name: string): string | null }
  readonly body: ReadableStream<Uint8Array> | null
  text(): Promise<string>
  json(): Promise<unknown>
}

export interface PinnedFetchHandle {
  readonly fetch: (url: string, init: PinnedFetchInit) => Promise<PinnedFetchResponse>
  close(): void
}

interface PinnedEntry {
  readonly address: string
  readonly family: 4 | 6
}

function abortReasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === 'string' && reason !== '' ? reason : 'The operation was aborted')
  error.name = 'AbortError'
  return error
}

/**
 * 构造一个只允许连向已校验 IP 列表的短命 HTTP/HTTPS 客户端。
 * 调用方必须在 `finally` 中调用 `close()` 释放底层 Agent。
 */
export function createPinnedFetch(
  expectedHostname: string,
  resolvedAddresses: readonly string[],
): PinnedFetchHandle {
  const expected = normalizeHostname(expectedHostname)
  const pinnedEntries: PinnedEntry[] = []
  for (const address of resolvedAddresses) {
    const family = isIP(address)
    if (family === 4 || family === 6) {
      pinnedEntries.push({ address, family })
    }
  }
  if (pinnedEntries.length === 0) {
    throw new AiBaseUrlError(`主机名 ${expected || expectedHostname} 没有可用的已校验 IP 地址`)
  }

  const agents = new Set<http.Agent>()

  const pinnedLookup = (
    hostname: string,
    options:
      | LookupOneOptions
      | LookupAllOptions
      | ((err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void,
  ): void => {
    const cb = typeof options === 'function' ? options : callback
    const opts = typeof options === 'function' ? {} : (options ?? {})
    if (cb === undefined) return
    if (normalizeHostname(hostname) !== expected) {
      const error = new Error(`禁止解析未通过校验的主机名：${hostname}`) as NodeJS.ErrnoException
      error.code = 'ERR_DNS_PIN_MISMATCH'
      cb(error)
      return
    }
    const requestedFamily = opts.family === 4 || opts.family === 6 ? opts.family : undefined
    const candidates =
      requestedFamily === undefined
        ? pinnedEntries
        : pinnedEntries.filter((entry) => entry.family === requestedFamily)
    if (candidates.length === 0) {
      const error = new Error(`主机名 ${hostname} 没有已校验的 IPv${requestedFamily} 地址`) as NodeJS.ErrnoException
      error.code = 'ENOTFOUND'
      cb(error)
      return
    }
    if (opts.all === true) {
      cb(
        null,
        candidates.map((entry) => ({ address: entry.address, family: entry.family })),
      )
      return
    }
    const first = candidates[0]!
    cb(null, first.address, first.family)
  }

  const pinnedFetch = (rawUrl: string, init: PinnedFetchInit): Promise<PinnedFetchResponse> => {
    let target: URL
    try {
      target = new URL(rawUrl)
    } catch {
      return Promise.reject(new AiBaseUrlError('不是合法的 URL'))
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return Promise.reject(new AiBaseUrlError(`不支持的协议：${target.protocol}`))
    }
    if (normalizeHostname(target.hostname) !== expected) {
      return Promise.reject(
        new AiBaseUrlError(`请求主机名 ${target.hostname} 与已校验主机名 ${expected} 不一致`),
      )
    }
    const signal = init.signal
    if (signal?.aborted === true) {
      return Promise.reject(abortReasonOf(signal))
    }

    const isHttps = target.protocol === 'https:'
    const agent = isHttps
      ? new https.Agent({ keepAlive: false })
      : new http.Agent({ keepAlive: false })
    agents.add(agent)

    const headers: Record<string, string> = { ...init.headers }
    if (init.body !== undefined) {
      const hasContentLength = Object.keys(headers).some(
        (name) => name.toLowerCase() === 'content-length',
      )
      if (!hasContentLength) {
        headers['content-length'] = String(Buffer.byteLength(init.body, 'utf8'))
      }
    }

    return new Promise<PinnedFetchResponse>((resolve, reject) => {
      let settled = false
      let incoming: http.IncomingMessage | undefined

      const cleanupAbort = (): void => {
        if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      }

      const fail = (error: unknown): void => {
        cleanupAbort()
        if (!settled) {
          settled = true
          reject(error)
        }
      }

      const onAbort = (): void => {
        const reason = signal !== undefined ? abortReasonOf(signal) : new Error('Aborted')
        req.destroy(reason)
        if (incoming !== undefined && !incoming.destroyed) {
          incoming.destroy(reason)
        }
        fail(reason)
      }

      if (signal !== undefined) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      const requestOptions: http.RequestOptions & https.RequestOptions = {
        method: init.method,
        headers,
        agent,
        lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
        ...(isHttps && isIP(expected) === 0 ? { servername: expected } : {}),
      }

      const onResponse = (res: http.IncomingMessage): void => {
        incoming = res
        res.once('end', cleanupAbort)
        res.once('close', cleanupAbort)
        res.once('error', cleanupAbort)

        const status = res.statusCode ?? 0
        const ok = status >= 200 && status < 300
        const webBody = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>

        const readAllText = async (): Promise<string> => {
          const reader = webBody.getReader()
          const decoder = new TextDecoder()
          let out = ''
          try {
            for (;;) {
              if (signal?.aborted === true) throw abortReasonOf(signal)
              const { done, value } = await reader.read()
              if (done) break
              if (value !== undefined) out += decoder.decode(value, { stream: true })
            }
            out += decoder.decode()
            return out
          } catch (error) {
            if (signal?.aborted === true) throw abortReasonOf(signal)
            throw error
          } finally {
            reader.releaseLock()
          }
        }

        const headerAccessor = {
          get(name: string): string | null {
            const raw = res.headers[name.toLowerCase()]
            if (raw === undefined) return null
            return Array.isArray(raw) ? raw.join(', ') : raw
          },
        }

        settled = true
        resolve({
          ok,
          status,
          headers: headerAccessor,
          body: webBody,
          text: readAllText,
          json: async () => JSON.parse(await readAllText()) as unknown,
        })
      }

      const req = isHttps
        ? https.request(target, requestOptions, onResponse)
        : http.request(target, requestOptions, onResponse)

      req.on('error', (error) => {
        if (signal?.aborted === true) {
          fail(abortReasonOf(signal))
          return
        }
        fail(error)
      })

      if (init.body !== undefined) {
        req.write(init.body)
      }
      req.end()
    })
  }

  return {
    fetch: pinnedFetch,
    close(): void {
      for (const agent of agents) {
        agent.destroy()
      }
      agents.clear()
    },
  }
}
