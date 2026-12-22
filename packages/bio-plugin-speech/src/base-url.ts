import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * 语音识别接口地址（`baseUrl`）的安全边界。
 *
 * 与 `bio-plugin-ai` 的地址守卫同源；独立复制以避免语音插件反向依赖 AI 插件。
 *
 * 这段逻辑防的是 **SSRF + 服务端密钥外带**：`baseUrl` 是用户可写的配置，
 * 一旦允许它指向 `http://`、回环、私网、链路本地（含云元数据
 * `169.254.169.254`）或任意外部主机，服务端就会带着 `Bearer <apiKey>`
 * 去访问该地址，并把响应的前几百字节回显到设置页 / 对话里。
 *
 * 规则（全部 fail-closed）：
 * 1. 只允许 `https:`。唯一例外是**显式**打开 `BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1`
 *    且主机是回环字面量（`127.0.0.1` / `localhost` / `[::1]`），供本地开发；
 *    默认连回环也拒绝。
 * 2. 拒绝私网 / 回环 / 链路本地 / 组播 / 保留地址 / 云元数据主机名。
 * 3. 非 IP 字面量在**真正发请求前**做 DNS 解析，任一解析结果落在上述范围
 *    就拒绝；这挡住 DNS rebinding 的常见形态（域名解析到 127/10/169.254）。
 * 4. `fetch` 一律 `redirect: 'manual'`：不跟随 3xx，避免"先通过校验、再被
 *    重定向到内网"的绕过；代理环境同理——校验的是最终请求 URL，不信任
 *    Location 头。
 *
 * 校验失败只回可操作原因，不回显密钥。
 */

/** 环境变量：显式允许本地开发使用的 `http://127.0.0.1` / `localhost`。 */
export const SPEECH_ALLOW_INSECURE_BASE_URL_ENV = 'BIO_SPEECH_ALLOW_INSECURE_BASE_URL'

/** 拒绝原因（可操作、不含密钥 / 不把用户输入整段拼回去）。 */
export class SpeechBaseUrlError extends Error {
  readonly code = 'speech-base-url-rejected'

  constructor(reason: string) {
    super(`接口地址不可用：${reason}`)
    this.name = 'SpeechBaseUrlError'
  }
}

/** 一次校验的结果。 */
export type BaseUrlCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string }

/** 可注入的 DNS 解析（默认 `node:dns`；单测注入，避免真的联网）。 */
export type LookupLike = (hostname: string) => Promise<readonly string[]>

/** 校验选项。 */
export interface BaseUrlCheckOptions {
  /** 本地开发显式放行回环 + http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /** 非 IP 主机名在发请求前的 DNS 解析。省略 = 不做 DNS（先做同步字面量校验）。 */
  readonly lookup?: LookupLike
}

/** 云元数据 / 特殊用途主机名：即使解析结果看似公网也直接拒绝。 */
const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.google',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
])

/** 去掉 IPv6 方括号与尾部的根点，统一小写。 */
export function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase()
  const withoutBrackets = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  return withoutBrackets.endsWith('.') ? withoutBrackets.slice(0, -1) : withoutBrackets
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
 * IPv4（按 a.b.c 前缀）是否私网 / 回环 / 链路本地 / 组播 / 保留。
 *
 * 覆盖 RFC1918、RFC6598（100.64/10，云厂商常用）、回环、169.254/16、
 * 0/8、文档与基准测试网段、组播与保留段。
 */
function isPrivateIpv4Prefix(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  // 组播 (224/4)、保留 (240/4) 与广播。
  if (a >= 224) return true
  return false
}

/** IPv4 点分地址是否私网；非法地址 fail-closed。 */
function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true
  }
  const [a = 0, b = 0, c = 0] = parts
  return isPrivateIpv4Prefix(a, b, c)
}

function isPrivateIpv4Number(value: number): boolean {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return true
  return isPrivateIpv4Prefix(
    Math.floor(value / 0x1000000) & 0xff,
    Math.floor(value / 0x10000) & 0xff,
    Math.floor(value / 0x100) & 0xff,
  )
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

/**
 * IPv6 是否回环 / 未指定 / 唯一本地 / 链路本地 / 组播 / 文档网段 / 内嵌私网。
 *
 * 内嵌 IPv4 覆盖 IPv4-mapped（`::ffff:a.b.c.d`）、IPv4-compatible
 * （`::a.b.c.d`）、IPv4-translated（`::ffff:0:a.b.c.d`）、NAT64
 * （`64:ff9b::/96` 与 `64:ff9b:1::/48`）与 6to4（`2002::/16`）。
 */
function isPrivateIpv6Value(value: bigint): boolean {
  if (value === 0n || value === 1n) return true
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
  // fc00::/7 唯一本地地址。
  if ((w0 & 0xfe00) === 0xfc00) return true
  // fe80::/10 链路本地与已废弃的 fec0::/10 站点本地。
  if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) return true
  // ff00::/8 组播。
  if ((w0 & 0xff00) === 0xff00) return true
  // 2001:db8::/32 文档网段。
  if (w0 === 0x2001 && w1 === 0x0db8) return true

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
  if (embedded !== undefined) return isPrivateIpv4Number(embedded)
  return false
}

/** IPv6 是否应拒绝；非法 IPv6 文本 fail-closed。 */
function isPrivateIpv6(address: string): boolean {
  const parsed = parseIpv6(address)
  if (parsed === undefined) return true
  return isPrivateIpv6Value(parsed)
}

/** 是否严格回环 IP 字面量（127/8 或 `::1`）。 */
function isLoopbackIpAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return address.split('.')[0] === '127'
  if (family === 6) return parseIpv6(address) === 1n
  return false
}

/** 是否是应当拒绝的 IP 字面量（非法 IP 也按拒绝处理）。 */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isPrivateIpv4(address)
  if (family === 6) return isPrivateIpv6(address)
  return true
}

/** 从 URL 里取主机名（已去掉 IPv6 方括号、统一小写）。 */
export function hostnameOf(url: URL): string {
  return normalizeHostname(url.hostname)
}

/**
 * 同步校验：协议、userinfo、主机字面量。不做 DNS（DNS 需要异步，见
 * {@link checkSpeechBaseUrl}）。
 */
export function checkSpeechBaseUrlSync(raw: string, options: BaseUrlCheckOptions = {}): BaseUrlCheck {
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
  if (url.hash !== '') {
    return { ok: false, reason: '不允许带 # 片段' }
  }

  if (url.search !== '') {
    return { ok: false, reason: '不允许带查询参数' }
  }

  const insecure = options.allowLocalInsecure === true
  const loopback = isLoopbackHostname(url.hostname)
  if (url.protocol === 'http:') {
    // 只有显式打开本地开发开关、且主机是回环字面量时才允许 http。
    if (!insecure || !loopback) {
      return {
        ok: false,
        reason:
          '只允许 https:// 接口地址；如需在本地开发中使用 http://127.0.0.1，' +
          '请由管理员启用本地地址访问。',
      }
    }
  } else if (url.protocol !== 'https:') {
    return { ok: false, reason: `只允许 https:// 接口地址（当前是 ${url.protocol}）` }
  }

  const hostname = hostnameOf(url)
  if (hostname === '') return { ok: false, reason: '地址缺少主机名' }
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { ok: false, reason: '不允许访问云元数据 / 实例元数据地址' }
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    if (!(insecure && loopback)) {
      return {
        ok: false,
        reason: `默认拒绝回环地址（${hostname}）；如需在本地开发中使用，请由管理员启用本地地址访问。`,
      }
    }
  } else if (isIP(hostname) !== 0) {
    if (isLoopbackHostname(hostname)) {
      if (!insecure) {
        return {
          ok: false,
          reason: `默认拒绝回环地址（${hostname}）；如需在本地开发中使用，请由管理员启用本地地址访问。`,
        }
      }
    } else if (isPrivateAddress(hostname)) {
      return {
        ok: false,
        reason: `不允许访问私网 / 链路本地 / 保留地址（${hostname}）`,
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
export async function checkSpeechBaseUrl(
  raw: string,
  options: BaseUrlCheckOptions = {},
): Promise<BaseUrlCheck> {
  const sync = checkSpeechBaseUrlSync(raw, options)
  if (!sync.ok) return sync

  const hostname = hostnameOf(sync.url)
  if (isIP(hostname) !== 0 || options.lookup === undefined) return sync
  const allowLoopbackLookup =
    options.allowLocalInsecure === true && isLoopbackHostname(hostname)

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
  return sync
}

/** 生产路径用：校验失败抛 {@link SpeechBaseUrlError}。 */
export async function assertSpeechBaseUrl(
  raw: string,
  options: BaseUrlCheckOptions = {},
): Promise<URL> {
  const result = await checkSpeechBaseUrl(raw, options)
  if (!result.ok) throw new SpeechBaseUrlError(result.reason)
  return result.url
}

/**
 * 发请求前的统一入口：`resolveDns` 为真时使用真实 DNS（生产 `fetch`），
 * 否则只做协议与字面量校验（注入式 transport / 单测）。
 */
export async function assertSpeechRequestBaseUrl(
  raw: string,
  options: {
    readonly allowLocalInsecure?: boolean
    readonly lookup?: LookupLike
    readonly resolveDns: boolean
  },
): Promise<URL> {
  return assertSpeechBaseUrl(raw, {
    ...(options.allowLocalInsecure === undefined
      ? {}
      : { allowLocalInsecure: options.allowLocalInsecure }),
    ...(options.lookup !== undefined
      ? { lookup: options.lookup }
      : options.resolveDns
        ? { lookup: systemLookup }
        : {}),
  })
}

/** 环境变量是否显式允许本地 http 接口地址。 */
export function allowsInsecureSpeechBaseUrl(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[SPEECH_ALLOW_INSECURE_BASE_URL_ENV]
  return value === '1' || value === 'true'
}

/** 从 DNS 解析器默认导出（供插件构造时选择）。 */
export const systemLookup: LookupLike = defaultLookup
