/**
 * 插件 HTTP 路由注册契约（ADR-0071 M2）：
 *
 * 与具体 HTTP 运行时（Node `http` / Fetch / Worker）解耦：
 * 专业插件在 `apply(ctx)` 时通过 `ctx.bio.http.register(...)` 声明框架无关的
 * 请求处理器，并在卸载或切换 profile 时随 `Disposable` 自动注销。
 */

import { createDisposable } from './disposable.ts'
import type { Disposable } from './disposable.ts'

export interface HttpRouteRequest {
  readonly method: string
  readonly pathname: string
  readonly search: URLSearchParams
  readonly body: unknown
  readonly workspaceRoot?: string
  /** 宿主允许该请求只读探测/访问的根目录白名单（ADR-0083 P0-4）。 */
  readonly allowedReadRoots?: readonly string[]
}

export type HttpRouteResponse =
  | {
      readonly status: number
      readonly json: unknown
      readonly headers?: Readonly<Record<string, string>>
    }
  | {
      readonly status: number
      readonly binary: Uint8Array
      readonly headers?: Readonly<Record<string, string>>
    }

export interface HttpInvalidJsonErrorSpec {
  readonly code: string
  readonly message: string
  readonly field?: string
}

export interface HttpRouteDescriptor {
  readonly prefixes: readonly string[]
  readonly maxBodyBytes?: number
  readonly invalidJsonError?: HttpInvalidJsonErrorSpec
  readonly handle: (req: HttpRouteRequest) => Promise<HttpRouteResponse> | HttpRouteResponse
}

export interface HttpRouteRegistry {
  register(descriptor: HttpRouteDescriptor): Disposable
  match(pathname: string): HttpRouteDescriptor | undefined
  list(): readonly HttpRouteDescriptor[]
}

function normalizePrefix(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) {
    throw new Error(`HTTP 路由前缀必须以 "/" 开头（实际：${JSON.stringify(raw)}）`)
  }
  if (trimmed.length > 1 && trimmed.endsWith('/')) {
    return trimmed.slice(0, -1)
  }
  return trimmed
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname === '/'
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export class HttpRouteRegistryImpl implements HttpRouteRegistry {
  readonly #byPrefix = new Map<string, HttpRouteDescriptor>()
  readonly #entries = new Set<HttpRouteDescriptor>()

  register(descriptor: HttpRouteDescriptor): Disposable {
    if (descriptor.prefixes.length === 0) {
      throw new Error('HTTP 路由注册必须至少声明一个 prefix')
    }
    const normalizedPrefixes = descriptor.prefixes.map(normalizePrefix)
    for (const prefix of normalizedPrefixes) {
      if (this.#byPrefix.has(prefix)) {
        throw new Error(`HTTP 路由前缀重复：${prefix}`)
      }
    }
    const normalized: HttpRouteDescriptor = {
      ...descriptor,
      prefixes: normalizedPrefixes,
    }
    for (const prefix of normalizedPrefixes) {
      this.#byPrefix.set(prefix, normalized)
    }
    this.#entries.add(normalized)

    return createDisposable(() => {
      for (const prefix of normalizedPrefixes) {
        if (this.#byPrefix.get(prefix) === normalized) {
          this.#byPrefix.delete(prefix)
        }
      }
      this.#entries.delete(normalized)
    })
  }

  match(pathname: string): HttpRouteDescriptor | undefined {
    let bestPrefix = ''
    let bestDescriptor: HttpRouteDescriptor | undefined
    for (const [prefix, descriptor] of this.#byPrefix.entries()) {
      if (!matchesPrefix(pathname, prefix)) continue
      if (bestDescriptor === undefined || prefix.length > bestPrefix.length) {
        bestPrefix = prefix
        bestDescriptor = descriptor
      }
    }
    return bestDescriptor
  }

  list(): readonly HttpRouteDescriptor[] {
    return [...this.#entries]
  }
}
