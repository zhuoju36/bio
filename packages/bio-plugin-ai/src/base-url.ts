import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * AI 接口地址（`baseUrl`）的安全边界。
 *
 * 这段逻辑防的是 **SSRF + 服务端密钥外带**：`baseUrl` 是用户可写的配置，
 * 一旦允许它指向 `http://`、回环、私网、链路本地（含云元数据
 * `169.254.169.254`）或任意外部主机，服务端就会带着 `Bearer <apiKey>`
 * 去访问该地址，并把响应的前几百字节回显到设置页 / 对话里。
 *
 * 规则（默认 fail-closed；私网需要显式确认）：
 * 1. 公网主机只允许 `https:`；私网 / 回环主机可以使用 `https:` 或 `http:`，
 *    但保存时必须由用户确认风险（`inspectAiBaseUrl` → 设置页确认 → 带确认标记
 *    重试）。`BIO_AI_ALLOW_INSECURE_BASE_URL=1` 仍可放行回环 http（旧本地开发
 *    开关）。
 * 2. 始终拒绝链路本地 / 组播 / 保留地址、云元数据主机名与元数据 IP。
 * 3. 非 IP 字面量在**真正发请求前**做 DNS 解析；解析到链路本地 / 保留地址
 *    时拒绝。解析到私网 / 回环地址时，只有显式允许私网才放行（挡住常见
 *    DNS rebinding；设置页保存前用同一次解析判定风险）。
 * 4. `fetch` 一律 `redirect: 'manual'`：不跟随 3xx，避免"先通过校验、再被
 *    重定向到内网"的绕过；代理环境同理——校验的是最终请求 URL，不信任
 *    Location 头。
 *
 * 校验失败只回可操作原因，不回显密钥。
 */

/** 环境变量：显式允许本地开发使用的 `http://127.0.0.1` / `localhost`。 */
export const ALLOW_INSECURE_BASE_URL_ENV = 'BIO_AI_ALLOW_INSECURE_BASE_URL'

/** 环境变量：共享 / headless 部署中彻底禁止私网与回环 AI 接口地址。 */
export const FORBID_PRIVATE_NETWORK_ENV = 'BIO_AI_FORBID_PRIVATE_NETWORK'

/** 拒绝原因（可操作、不含密钥 / 不把用户输入整段拼回去）。 */
export class AiBaseUrlError extends Error {
  readonly code = 'ai-base-url-rejected'

  constructor(reason: string) {
    super(`接口地址不可用：${reason}`)
    this.name = 'AiBaseUrlError'
  }
}

/** 一次校验的结果。 */
export type BaseUrlCheck =
  | {
      readonly ok: true
      readonly url: URL
      /** 非 IP 主机名通过 DNS 校验后锁定的 IP 列表；未做 DNS 或本身是 IP 字面量时为 `undefined`。 */
      readonly resolvedAddresses?: readonly string[]
    }
  | { readonly ok: false; readonly reason: string }

/** `resolveAiRequestBaseUrl` 的返回：已校验 URL 与可选的 DNS 锁定 IP 列表。 */
export interface ValidatedAiBaseUrl {
  readonly url: URL
  readonly resolvedAddresses?: readonly string[]
}

/** 可注入的 DNS 解析（默认 `node:dns`；单测注入，避免真的联网）。 */
export type LookupLike = (hostname: string) => Promise<readonly string[]>

/** 校验选项。 */
export interface BaseUrlCheckOptions {
  /** 本地开发显式放行回环 + http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /**
   * 允许私网 / 回环地址（设置页确认后或已保存的配置）。
   *
   * 只放开 RFC1918 / ULA / 回环等私有网段；链路本地、云元数据、组播与保留
   * 地址始终拒绝。`http:` 仍不能指向公网主机。
   */
  readonly allowPrivateNetwork?: boolean
  /** 非 IP 主机名在发请求前的 DNS 解析。省略 = 不做 DNS（先做同步字面量校验）。 */
  readonly lookup?: LookupLike
}

/** 一个地址 / 主机的网络类别。 */
export type AiBaseUrlAddressClass = 'public' | 'private' | 'loopback' | 'blocked' | 'invalid'

/** 保存前需要用户确认的风险等级。 */
export type AiBaseUrlRisk = 'public' | 'private' | 'loopback'

/** 设置页保存前的地址检查结果。 */
export type AiBaseUrlInspection =
  | { readonly ok: true; readonly url: URL; readonly risk: AiBaseUrlRisk }
  | { readonly ok: false; readonly reason: string }

/** 云元数据 / 特殊用途主机名：即使解析结果看似公网也直接拒绝。 */
const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.google',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
])

/** 去掉 IPv6 方括号与尾部的全部根点，统一小写。 */
export function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  const withoutBrackets = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  return withoutBrackets.replace(/\.+$/, '')
}

/**
 * 是否本地回环主机名。
 *
 * 回环字面量覆盖整个 127/8 与 `::1`；主机名覆盖 `localhost` 及其 `.localhost` 子域。
 */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
  const family = isIP(normalized)
  if (family === 4) return normalized.split('.')[0] === '127'
  if (family === 6) return parseIpv6(normalized) === 1n
  return false
}

/**
 * 按 RFC 4291 文本形式把 IPv6 解析成 128 位数值。
 *
 * 支持 8 组 16 位十六进制、`::` 压缩与末尾点分四段；任何非法形式返回
 * `undefined`，由调用方按拒绝处理（fail-closed）。
 */
function parseIpv6(address: string): bigint | undefined {
  const text = address.toLowerCase()
  if (text === '' || !/^[0-9a-f:.]+$/.test(text)) return undefined

  const parseSide = (side: string, allowDottedQuad: boolean): number[] | undefined => {
    if (side === '') return []
    const tokens = side.split(':')
    const groups: number[] = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!
      const isLast = index === tokens.length - 1
      if (token === '') return undefined
      if (token.includes('.')) {
        if (!allowDottedQuad || !isLast) return undefined
        const octets = token.split('.')
        if (octets.length !== 4) return undefined
        const parts: number[] = []
        for (const octet of octets) {
          if (!/^\d{1,3}$/.test(octet)) return undefined
          const value = Number(octet)
          if (value > 255) return undefined
          parts.push(value)
        }
        groups.push(parts[0]! * 256 + parts[1]!, parts[2]! * 256 + parts[3]!)
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined
      groups.push(Number.parseInt(token, 16))
    }
    return groups
  }

  const compressionIndex = text.indexOf('::')
  let groups: number[]
  if (compressionIndex === -1) {
    const parsed = parseSide(text, true)
    if (parsed === undefined || parsed.length !== 8) return undefined
    groups = parsed
  } else {
    if (text.indexOf('::', compressionIndex + 2) !== -1) return undefined
    const left = parseSide(text.slice(0, compressionIndex), false)
    const right = parseSide(text.slice(compressionIndex + 2), true)
    if (left === undefined || right === undefined) return undefined
    // `::` 至少代表一个被压缩的 16 位分组。
    if (left.length + right.length >= 8) return undefined
    groups = [
      ...left,
      ...new Array<number>(8 - left.length - right.length).fill(0),
      ...right,
    ]
  }
  let value = 0n
  for (const group of groups) value = (value << 16n) | BigInt(group)
  return value
}

/** 是否严格回环 IP 字面量（127/8 或 `::1`）。 */
function isLoopbackIpAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return address.split('.')[0] === '127'
  if (family === 6) return parseIpv6(address) === 1n
  return false
}

/** 是否是应当拒绝的 IP 字面量（与 {@link classifyIpAddress} 同源，非法 IP 也按拒绝处理）。 */
export function isPrivateAddress(address: string): boolean {
  return classifyIpAddress(address) !== 'public'
}

/** 已知云元数据 / 平台保留地址：即使允许私网也不能访问。 */
const BLOCKED_IPV4_LITERALS = new Set([
  '100.100.100.200', // 阿里云元数据
  '168.63.129.16', // Azure 平台线缆 / DNS
  '169.254.169.254', // AWS / GCP / Azure 元数据
])

/** AWS IPv6 元数据地址 `fd00:ec2::254`。 */
const AWS_IPV6_METADATA = 0xfd000ec2000000000000000000000254n

function ipv4TextOf(value: number): string {
  return [
    Math.floor(value / 0x1000000) & 0xff,
    Math.floor(value / 0x10000) & 0xff,
    Math.floor(value / 0x100) & 0xff,
    value & 0xff,
  ].join('.')
}

function classifyIpv4Parts(a: number, b: number, c: number): AiBaseUrlAddressClass {
  if (a === 127) return 'loopback'
  if (
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  ) {
    return 'blocked'
  }
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return 'private'
  }
  return 'public'
}

function classifyIpv4Number(value: number): AiBaseUrlAddressClass {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return 'invalid'
  const text = ipv4TextOf(value)
  if (BLOCKED_IPV4_LITERALS.has(text)) return 'blocked'
  return classifyIpv4Parts(
    Math.floor(value / 0x1000000) & 0xff,
    Math.floor(value / 0x10000) & 0xff,
    Math.floor(value / 0x100) & 0xff,
  )
}

function classifyIpv4Text(address: string): AiBaseUrlAddressClass {
  const parts = address.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return 'invalid'
  }
  if (BLOCKED_IPV4_LITERALS.has(parts.join('.'))) return 'blocked'
  const [a = 0, b = 0, c = 0] = parts
  return classifyIpv4Parts(a, b, c)
}

function classifyIpv6Value(value: bigint): AiBaseUrlAddressClass {
  if (value === 0n) return 'blocked'
  if (value === 1n) return 'loopback'
  if (value === AWS_IPV6_METADATA) return 'blocked'
  const word = (index: number): number =>
    Number((value >> BigInt((7 - index) * 16)) & 0xffffn)
  const w0 = word(0)
  const w1 = word(1)
  const w2 = word(2)
  const w3 = word(3)
  const w4 = word(4)
  const w5 = word(5)
  const w6 = word(6)
  const w7 = word(7)
  // fc00::/7 唯一本地地址（私网）；fe80::/10、fec0::/10、ff00::/8、文档网段、
  // 本地 NAT64（64:ff9b:1::/48）、Teredo（2001:0000::/32）与丢弃前缀（100::/64）始终拒绝。
  if ((w0 & 0xfe00) === 0xfc00) return 'private'
  if (
    (w0 & 0xffc0) === 0xfe80 ||
    (w0 & 0xffc0) === 0xfec0 ||
    (w0 & 0xff00) === 0xff00 ||
    (w0 === 0x2001 && w1 === 0x0db8) ||
    (w0 === 0x2001 && w1 === 0x0000) ||
    (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) ||
    (w0 === 0x0100 && w1 === 0x0000 && w2 === 0x0000 && w3 === 0x0000)
  ) {
    return 'blocked'
  }
  const highLow = (high: number, low: number): number => high * 0x10000 + low
  let embedded: number | undefined
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    embedded = highLow(w6, w7)
  } else if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    embedded = highLow(w6, w7)
  } else if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    embedded = highLow(w6, w7)
  } else if (w0 === 0x0064 && w1 === 0xff9b) {
    embedded = highLow(w6, w7)
  } else if (w0 === 0x2002) {
    embedded = highLow(w1, w2)
  }
  return embedded === undefined ? 'public' : classifyIpv4Number(embedded)
}

/**
 * 地址分类：区分“可确认的私网 / 回环”与“始终禁止的链路本地 / 元数据 /
 * 组播 / 保留地址”。无确认的旧路径仍使用 {@link isPrivateAddress} 的布尔口径。
 */
export function classifyIpAddress(address: string): AiBaseUrlAddressClass {
  const family = isIP(address)
  if (family === 4) return classifyIpv4Text(address)
  if (family === 6) {
    const parsed = parseIpv6(address)
    return parsed === undefined ? 'invalid' : classifyIpv6Value(parsed)
  }
  return 'invalid'
}

/** 从 URL 里取主机名（已去掉 IPv6 方括号、统一小写）。 */
export function hostnameOf(url: URL): string {
  return normalizeHostname(url.hostname)
}

/**
 * 同步校验：协议、userinfo、主机字面量。不做 DNS（DNS 需要异步，见
 * {@link checkAiBaseUrl}）。
 */
export function checkAiBaseUrlSync(raw: string, options: BaseUrlCheckOptions = {}): BaseUrlCheck {
  const text = raw.trim()
  if (text === '') return { ok: false, reason: '接口地址为空' }

  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, reason: '不是合法的 URL（需要 https://…）' }
  }

  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: '不允许在地址里写用户名或密码' }
  }
  if (url.hash !== '' || text.includes('#')) {
    return { ok: false, reason: '不允许带 # 片段' }
  }
  if (url.search !== '' || text.includes('?')) {
    return { ok: false, reason: '不允许带查询参数（?…）' }
  }

  const hostname = hostnameOf(url)
  if (hostname === '') return { ok: false, reason: '地址缺少主机名' }
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { ok: false, reason: '不允许访问云元数据 / 实例元数据地址' }
  }
  const allowPrivate = options.allowPrivateNetwork === true
  const allowLocalInsecure = options.allowLocalInsecure === true
  const loopback = isLoopbackHostname(hostname)
  const family = isIP(hostname)
  const addressClass = family === 0 ? undefined : classifyIpAddress(hostname)
  // 允许私网时，非 IP 主机名先按协议放行，真正的公网 / 私网判定交给 DNS。
  const privateHttpAllowed =
    allowPrivate &&
    (family === 0 || addressClass === 'private' || addressClass === 'loopback')
  const loopbackHttpAllowed = allowLocalInsecure && loopback

  if (url.protocol === 'http:') {
    if (!privateHttpAllowed && !loopbackHttpAllowed) {
      return {
        ok: false,
        reason:
          '只允许 https:// 接口地址；私网 / 本机地址需在设置页确认风险后使用；' +
          '本地开发如需 http://127.0.0.1，请由管理员启用本地地址访问。',
      }
    }
  } else if (url.protocol !== 'https:') {
    return { ok: false, reason: `只允许 https:// 接口地址（当前是 ${url.protocol}）` }
  }

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    if (!(allowPrivate || (allowLocalInsecure && loopback))) {
      return {
        ok: false,
        reason: `默认拒绝回环地址（${hostname}）；如需在本地开发中使用，请由管理员启用本地地址访问。`,
      }
    }
  } else if (family !== 0) {
    if (addressClass === 'blocked' || addressClass === 'invalid') {
      return {
        ok: false,
        reason: `不允许访问链路本地 / 保留 / 元数据地址（${hostname}）`,
      }
    }
    if (addressClass === 'loopback') {
      if (!(allowPrivate || allowLocalInsecure)) {
        return {
          ok: false,
          reason: `默认拒绝回环地址（${hostname}）；如需在本地开发中使用，请由管理员启用本地地址访问。`,
        }
      }
    } else if (addressClass === 'private') {
      if (!allowPrivate) {
        return {
          ok: false,
          reason: `不允许访问私网 / 链路本地 / 保留地址（${hostname}）`,
        }
      }
    } else if (addressClass === 'public' && url.protocol === 'http:') {
      // allowPrivate 只放开私网；公网 http 仍然拒绝。
      return {
        ok: false,
        reason: '公网地址只允许 https:// 接口地址；http 仅用于确认后的私网 / 本机地址。',
      }
    }
  }

  return { ok: true, url }
}

/** 默认 DNS 解析：返回全部 A/AAAA 地址。 */
const defaultLookup: LookupLike = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true })
  return records.map((record) => record.address)
}

/**
 * 完整校验：同步字面量 + （可选）DNS 解析。
 *
 * 生产路径（真实 `fetch`）必须带 `lookup`；单测 / 注入式 transport 可以省略
 * DNS，但仍会过协议与字面量检查。DNS 解析失败按拒绝处理（fail-closed）。
 */
export async function checkAiBaseUrl(
  raw: string,
  options: BaseUrlCheckOptions = {},
): Promise<BaseUrlCheck> {
  const sync = checkAiBaseUrlSync(raw, options)
  if (!sync.ok) return sync

  const hostname = hostnameOf(sync.url)
  if (isIP(hostname) !== 0 || options.lookup === undefined) return sync
  const allowLoopbackLookup =
    options.allowLocalInsecure === true && isLoopbackHostname(hostname)
  const allowPrivate = options.allowPrivateNetwork === true

  let addresses: readonly string[]
  try {
    addresses = await (options.lookup ?? defaultLookup)(hostname)
  } catch {
    return { ok: false, reason: `无法解析主机名 ${hostname}：请检查网络或接口地址` }
  }
  if (addresses.length === 0) {
    return { ok: false, reason: `主机名 ${hostname} 没有解析结果` }
  }
  for (const address of addresses) {
    if (allowPrivate) {
      const addressClass = classifyIpAddress(address)
      if (addressClass === 'blocked' || addressClass === 'invalid') {
        return {
          ok: false,
          reason: `主机名 ${hostname} 解析到链路本地 / 保留 / 元数据地址（${address}），已拒绝`,
        }
      }
      if (sync.url.protocol === 'http:' && addressClass === 'public') {
        return {
          ok: false,
          reason: `主机名 ${hostname} 解析到公网地址（${address}），公网主机仍必须使用 https://`,
        }
      }
      continue
    }
    if (allowLoopbackLookup) {
      if (!isLoopbackIpAddress(address)) {
        return {
          ok: false,
          reason: `主机名 ${hostname} 解析到非回环地址（${address}），已拒绝`,
        }
      }
      continue
    }
    if (isPrivateAddress(address)) {
      return {
        ok: false,
        reason: `主机名 ${hostname} 解析到私网 / 回环 / 链路本地地址（${address}），已拒绝`,
      }
    }
  }
  return { ok: true, url: sync.url, resolvedAddresses: [...addresses] }
}

/** 生产路径用：校验失败抛 {@link AiBaseUrlError}。 */
export async function assertAiBaseUrl(
  raw: string,
  options: BaseUrlCheckOptions = {},
): Promise<URL> {
  const result = await checkAiBaseUrl(raw, options)
  if (!result.ok) throw new AiBaseUrlError(result.reason)
  return result.url
}

/**
 * 发请求前的统一校验入口：返回已校验的 URL 及（做过 DNS 解析时的）锁定 IP 列表。
 * `resolveDns` 为真时使用真实 DNS（生产请求），否则只做协议与字面量校验（注入式 transport / 单测）。
 */
export async function resolveAiRequestBaseUrl(
  raw: string,
  options: {
    readonly allowLocalInsecure?: boolean
    readonly allowPrivateNetwork?: boolean
    readonly lookup?: LookupLike
    readonly resolveDns: boolean
  },
): Promise<ValidatedAiBaseUrl> {
  const result = await checkAiBaseUrl(raw, {
    ...(options.allowLocalInsecure === undefined
      ? {}
      : { allowLocalInsecure: options.allowLocalInsecure }),
    ...(options.allowPrivateNetwork === undefined
      ? {}
      : { allowPrivateNetwork: options.allowPrivateNetwork }),
    ...(options.lookup !== undefined
      ? { lookup: options.lookup }
      : options.resolveDns
        ? { lookup: systemLookup }
        : {}),
  })
  if (!result.ok) throw new AiBaseUrlError(result.reason)
  return result.resolvedAddresses === undefined
    ? { url: result.url }
    : { url: result.url, resolvedAddresses: result.resolvedAddresses }
}

/**
 * 发请求前的统一入口：`resolveDns` 为真时使用真实 DNS（生产 `fetch`），
 * 否则只做协议与字面量校验（注入式 transport / 单测）。
 */
export async function assertAiRequestBaseUrl(
  raw: string,
  options: {
    readonly allowLocalInsecure?: boolean
    readonly allowPrivateNetwork?: boolean
    readonly lookup?: LookupLike
    readonly resolveDns: boolean
  },
): Promise<URL> {
  const validated = await resolveAiRequestBaseUrl(raw, options)
  return validated.url
}

/**
 * 设置页保存前的地址检查：返回公网 / 私网 / 回环风险，不替用户做确认。
 *
 * 与运行时的完整校验使用同一套分类：链路本地 / 元数据 / 保留地址直接失败；
 * 公网 `http://` 直接失败；解析到私网 / 回环的域名返回对应风险，由调用方
 * 弹确认框。只做一次 DNS 解析，避免检查与风险判定之间被 rebinding 改口。
 */
export async function inspectAiBaseUrl(
  raw: string,
  options: { readonly lookup?: LookupLike } = {},
): Promise<AiBaseUrlInspection> {
  const sync = checkAiBaseUrlSync(raw, {
    allowPrivateNetwork: true,
    allowLocalInsecure: true,
  })
  if (!sync.ok) return { ok: false, reason: sync.reason }

  const hostname = hostnameOf(sync.url)
  let addresses: readonly string[]
  if (isIP(hostname) !== 0) {
    addresses = [hostname]
  } else {
    try {
      addresses = await (options.lookup ?? systemLookup)(hostname)
    } catch {
      return { ok: false, reason: `无法解析主机名 ${hostname}：请检查网络或接口地址` }
    }
    if (addresses.length === 0) {
      return { ok: false, reason: `主机名 ${hostname} 没有解析结果` }
    }
  }

  let risk: AiBaseUrlRisk = 'public'
  for (const address of addresses) {
    const addressClass = classifyIpAddress(address)
    if (addressClass === 'blocked' || addressClass === 'invalid') {
      return {
        ok: false,
        reason: `不允许访问链路本地 / 保留 / 元数据地址（${address}）`,
      }
    }
    if (sync.url.protocol === 'http:' && addressClass === 'public') {
      return { ok: false, reason: '公网地址只允许使用 https://' }
    }
    if (addressClass === 'private') risk = 'private'
    else if (addressClass === 'loopback' && risk === 'public') risk = 'loopback'
  }
  return { ok: true, url: sync.url, risk }
}

/** 环境变量是否显式允许本地 http 接口地址。 */
export function allowsInsecureBaseUrl(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[ALLOW_INSECURE_BASE_URL_ENV]
  return value === '1' || value === 'true'
}

/** 环境变量是否彻底禁止私网 / 回环 AI 接口地址（共享 / headless 部署策略）。 */
export function forbidsPrivateNetworkBaseUrl(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const value = env[FORBID_PRIVATE_NETWORK_ENV]
  return value === '1' || value === 'true'
}

/** 返回合法 http(s) URL 的归一化来源（`scheme://host[:port]`）；非法或非 http(s) 返回 `undefined`。 */
export function originOfBaseUrl(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.origin === 'null') return undefined
    return url.origin
  } catch {
    return undefined
  }
}

/** 从 DNS 解析器默认导出（供插件构造时选择）。 */
export const systemLookup: LookupLike = defaultLookup
