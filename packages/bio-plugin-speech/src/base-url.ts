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
  readonly code = 'ai-base-url-rejected'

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

/** 本地回环主机名（含 IPv6 字面量的方括号形态）。 */
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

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

/** 是否本地回环主机名。 */
export function isLoopbackHostname(hostname: string): boolean {
  return LOCAL_HOSTNAMES.has(normalizeHostname(hostname))
}

/**
 * IPv4 是否私网 / 回环 / 链路本地 / 组播 / 保留。
 *
 * 覆盖 RFC1918、RFC6598（100.64/10，云厂商常用）、回环、169.254/16、
 * 0/8、文档与基准测试网段、组播与保留段。
 */
function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true
  }
  const [a = 0, b = 0, c = 0] = parts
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

/** 把 IPv4-mapped IPv6（`::ffff:127.0.0.1` / `::ffff:7f00:1`）还原成 IPv4。 */
function mappedIpv4(address: string): string | undefined {
  const lower = address.toLowerCase()
  const prefix = '::ffff:'
  if (!lower.startsWith(prefix)) return undefined
  const tail = lower.slice(prefix.length)
  if (isIP(tail) === 4) return tail
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail)
  if (hex === null) return undefined
  const high = Number.parseInt(hex[1]!, 16)
  const low = Number.parseInt(hex[2]!, 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

/** 从两个 16 位分组拼出 IPv4 点分地址。 */
function ipv4FromGroups(high: string, low: string): string | undefined {
  const left = Number.parseInt(high, 16)
  const right = Number.parseInt(low, 16)
  if (!Number.isFinite(left) || !Number.isFinite(right)) return undefined
  return `${left >> 8}.${left & 0xff}.${right >> 8}.${right & 0xff}`
}

/** IPv6 是否回环 / 未指定 / 唯一本地 / 链路本地 / 组播 / 文档网段 / 内嵌私网。 */
function isPrivateIpv6(address: string): boolean {
  const lower = address.toLowerCase()
  const mapped = mappedIpv4(lower)
  if (mapped !== undefined) return isPrivateIpv4(mapped)
  // NAT64 64:ff9b::/96 与 6to4 2002::/16 会把 IPv4 内嵌在后 32 位。
  const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (nat64 !== null) {
    const embedded = ipv4FromGroups(nat64[1]!, nat64[2]!)
    if (embedded !== undefined && isPrivateIpv4(embedded)) return true
  }
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(lower)
  if (sixToFour !== null) {
    const embedded = ipv4FromGroups(sixToFour[1]!, sixToFour[2]!)
    if (embedded !== undefined && isPrivateIpv4(embedded)) return true
  }
  if (lower === '::' || lower === '::1') return true
  // fc00::/7 唯一本地地址。
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true
  // fe80::/10 链路本地（含 fe80–febf）与已废弃的 fec0::/10 站点本地。
  if (/^fe[89abc][0-9a-f]:/.test(lower)) return true
  // ff00::/8 组播。
  if (lower.startsWith('ff')) return true
  // 2001:db8::/32 文档网段。
  if (lower.startsWith('2001:db8:')) return true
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
