/**
 * 本地变更接口的请求来源守卫。
 *
 * 演示服务只监听 `127.0.0.1`，但"只绑回环"不等于"只有本机能改东西"：
 *
 * - **DNS rebinding**：攻击者域名解析到 127.0.0.1，浏览器就把请求发到本机；
 *   服务端看到的 `Host` 是攻击者域名。所以必须校验 `Host` 只能是回环字面量。
 * - **跨站 no-cors POST**：`http://evil.example` 可以直接向
 *   `http://127.0.0.1:PORT/api/...` 发 `text/plain` / 表单 POST，虽然读不到
 *   响应，但请求已经执行（重启服务、切配置、关插件、改设置）。所以：
 *   带 `Origin` 时必须是回环来源，`Sec-Fetch-Site` 只接受同源 / 用户直达，
 *   带 body 的变更请求还必须是 JSON 或二进制（浏览器跨站简单请求设不了）。
 * - **curl / 本机脚本**：通常不带 `Origin` 与 `Sec-Fetch-*`，必须继续可用；
 *   它们仍要过 `Host` 与 `Content-Type` 检查。
 *
 * 判定是纯函数，HTTP 层只负责把结果写帧。
 */

/** 守卫输入（只读视图，便于单测直接构造）。 */
export interface LocalRequestInput {
  readonly method: string | undefined
  readonly pathname: string
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
}

/** 守卫结果。 */
export type LocalRequestGuard =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
    }

/** 会改变服务端状态的 HTTP 方法。 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** 允许的 `Sec-Fetch-Site`：同源请求，或用户直接在地址栏 / 书签发起。 */
const SAFE_FETCH_SITES = new Set(['same-origin', 'none'])

/** 取 header 的字符串值（数组取第一个）。 */
function headerValue(
  headers: LocalRequestInput['headers'],
  name: string,
): string | undefined {
  const raw = headers[name] ?? headers[name.toLowerCase()]
  if (raw === undefined) return undefined
  return Array.isArray(raw) ? raw[0] : (raw as string)
}

/** 是否是变更类 `/api/*` 请求（守卫只对它们生效）。 */
export function isMutatingApiRequest(method: string | undefined, pathname: string): boolean {
  return MUTATING_METHODS.has((method ?? 'GET').toUpperCase()) && pathname.startsWith('/api/')
}

/** 去掉 IPv6 方括号与尾部的全部根点，统一小写。 */
export function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  const withoutBrackets = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  return withoutBrackets.replace(/\.+$/, '')
}

/** 是否回环主机名。 */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
}

/** 从 `Host` / `Origin` 的 authority 里取主机名；解析失败返回 undefined。 */
export function hostnameOfAuthority(authority: string): string | undefined {
  const text = authority.trim()
  if (text === '') return undefined
  // IPv6 字面量：[::1] 或 [::1]:5173。
  if (text.startsWith('[')) {
    const close = text.indexOf(']')
    if (close < 0) return undefined
    const hostname = text.slice(0, close + 1)
    const rest = text.slice(close + 1)
    if (rest !== '' && !/^:\d+$/.test(rest)) return undefined
    return normalizeHostname(hostname)
  }
  // 多个冒号但不是方括号 IPv6：非法 authority（IPv6 必须带方括号）。
  if (text.includes(':')) {
    const colon = text.lastIndexOf(':')
    const port = text.slice(colon + 1)
    const hostPart = text.slice(0, colon)
    if (!/^\d+$/.test(port) || hostPart.includes(':')) return undefined
    return normalizeHostname(hostPart)
  }
  return normalizeHostname(text)
}

/** 请求是否带 body（不信任 Content-Length 的数值是否真实，只看"声明的存在性"）。 */
function declaresBody(headers: LocalRequestInput['headers']): boolean {
  const contentLength = headerValue(headers, 'content-length')
  if (contentLength !== undefined) {
    const parsed = Number(contentLength)
    return Number.isFinite(parsed) && parsed > 0
  }
  const transferEncoding = headerValue(headers, 'transfer-encoding')
  return transferEncoding !== undefined && transferEncoding !== ''
}

/** 允许的请求体媒体类型：JSON、二进制与音频；表单 / text 是跨站简单请求可伪造的。 */
function isAllowedContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false
  const media = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  return (
    media === 'application/json' ||
    media === 'application/octet-stream' ||
    media === 'audio/wav'
  )
}

/** 拒绝工厂。 */
function deny(status: number, code: string, message: string): LocalRequestGuard {
  return { ok: false, status, code, message }
}

/**
 * 判定一个变更类 `/api/*` 请求是否来自本机同源。
 *
 * 非变更请求（GET / HEAD / OPTIONS）一律放行；非 `/api/*` 的静态资源不在
 * 本守卫范围内。
 */
export function checkLocalMutationRequest(input: LocalRequestInput): LocalRequestGuard {
  const method = (input.method ?? 'GET').toUpperCase()
  if (!isMutatingApiRequest(method, input.pathname)) return { ok: true }

  // 1. Host 必须是回环字面量：挡 DNS rebinding（浏览器会把攻击者域名放进 Host）。
  const hostHeader = headerValue(input.headers, 'host')
  const hostname = hostHeader === undefined ? undefined : hostnameOfAuthority(hostHeader)
  if (hostname === undefined || !isLoopbackHostname(hostname)) {
    return deny(
      403,
      'invalid-host',
      '只接受来自本机回环地址的变更请求（Host 必须是 127.0.0.1 / localhost / [::1]）。',
    )
  }

  // 2. Origin：带就必须是回环；`null`（sandbox / file://）一律拒绝。
  const origin = headerValue(input.headers, 'origin')
  if (origin !== undefined) {
    if (origin.trim().toLowerCase() === 'null') {
      return deny(403, 'invalid-origin', '不接受 Origin: null 的变更请求。')
    }
    let originUrl: URL
    try {
      originUrl = new URL(origin)
    } catch {
      return deny(403, 'invalid-origin', 'Origin 不是合法 URL。')
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      return deny(403, 'invalid-origin', 'Origin 协议只接受 http / https。')
    }
    if (!isLoopbackHostname(originUrl.hostname)) {
      return deny(
        403,
        'cross-origin-blocked',
        `拒绝跨站变更请求（Origin: ${originUrl.origin}）；只允许本机同源。`,
      )
    }
  }

  // 3. Sec-Fetch-Site：浏览器标注的请求来源，cross-site / same-site 一律拒绝。
  const fetchSite = headerValue(input.headers, 'sec-fetch-site')
  if (fetchSite !== undefined && !SAFE_FETCH_SITES.has(fetchSite.toLowerCase())) {
    return deny(
      403,
      'cross-site-blocked',
      `拒绝跨站变更请求（Sec-Fetch-Site: ${fetchSite}）；只允许同源或本机直达。`,
    )
  }

  // 4. 带 body 的**浏览器请求**必须是 JSON / 二进制：跨站 no-cors 只能发
  // 简单类型（text/plain、表单），设不了 application/json。
  //
  // 只有 `Origin` / `Sec-Fetch-Site` 都没有时才跳过这条：那是 curl / 本机
  // 脚本，不属于 CSRF 面；浏览器跨站 POST 一定会带 Origin，已被上面拦住。
  const browserRequest = origin !== undefined || fetchSite !== undefined
  if (
    browserRequest &&
    declaresBody(input.headers) &&
    !isAllowedContentType(headerValue(input.headers, 'content-type'))
  ) {
    return deny(
      415,
      'invalid-content-type',
      '变更请求带 body 时 Content-Type 必须是 application/json、application/octet-stream 或 audio/wav。',
    )
  }

  return { ok: true }
}

/**
 * 保护带自定义 `?url=` 参数的 GET 目录拉取接口（`/api/plugins/catalog`、`/api/bundles/catalog`）。
 *
 * 普通浏览器页面可通过 `<img>` / `fetch(..., { mode: 'no-cors' })` 发起跨站 GET，
 * 若不检查 `Sec-Fetch-Site` / `Origin` / `Host`，攻击者页面就能借本机服务触发 SSRF。
 */
export function checkCatalogUrlRequest(input: {
  readonly headers: LocalRequestInput['headers']
  /** 本地回环服务校验 Host / Origin 必须是回环；非回环 headless 部署传 false。 */
  readonly enforceLoopbackHost?: boolean
}): LocalRequestGuard {
  const enforceLoopback = input.enforceLoopbackHost !== false

  const fetchSite = headerValue(input.headers, 'sec-fetch-site')
  if (fetchSite !== undefined && !SAFE_FETCH_SITES.has(fetchSite.toLowerCase())) {
    return deny(
      403,
      'cross-site-blocked',
      `拒绝跨站目录地址请求（Sec-Fetch-Site: ${fetchSite}）；只允许同源或本机直达。`,
    )
  }

  const origin = headerValue(input.headers, 'origin')
  if (origin !== undefined) {
    if (origin.trim().toLowerCase() === 'null') {
      return deny(403, 'invalid-origin', '不接受 Origin: null 的自定义目录地址请求。')
    }
    let originUrl: URL
    try {
      originUrl = new URL(origin)
    } catch {
      return deny(403, 'invalid-origin', 'Origin 不是合法 URL。')
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      return deny(403, 'invalid-origin', 'Origin 协议只接受 http / https。')
    }
    if (enforceLoopback && !isLoopbackHostname(originUrl.hostname)) {
      return deny(
        403,
        'cross-origin-blocked',
        `拒绝跨站目录地址请求（Origin: ${originUrl.origin}）；只允许本机同源。`,
      )
    }
  }

  if (enforceLoopback) {
    const hostHeader = headerValue(input.headers, 'host')
    const hostname = hostHeader === undefined ? undefined : hostnameOfAuthority(hostHeader)
    if (hostname === undefined || !isLoopbackHostname(hostname)) {
      return deny(
        403,
        'invalid-host',
        '只接受来自本机回环地址的自定义目录地址请求（Host 必须是 127.0.0.1 / localhost / [::1]）。',
      )
    }
  }

  return { ok: true }
}
