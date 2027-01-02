import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import {
  classifyIpAddress,
  createPinnedFetch,
  isLoopbackHostname,
  normalizeHostname,
} from '@building-in-one/bio-plugin-ai'
import type { PinnedFetchHandle } from '@building-in-one/bio-plugin-ai'
import {
  isSafePluginIdentifier,
  isValidNpmPackageSpec,
  validateRegistryUrl,
} from '@building-in-one/bio-updater'

export const DEFAULT_PLUGIN_CATALOG_URL =
  'https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/plugins.json'

// TODO(bio-site)：外站仍以 suites.json / suites 字段和旧 bio-suite-* 包名发布同一份目录。
// 阻塞原因：bio-site 不在本仓，无法与其原子切换文件与字段名。
// 解除条件：bio-site 发布 bundles.json、字段改为 bundles 且包名改为 bio-bundle-* 后，
// 改 URL 并删除 parseBaseEntry / normalizeBundleCatalogPayload 的旧数据适配。
export const DEFAULT_BUNDLE_CATALOG_URL =
  'https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/suites.json'

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_CATALOG_BYTES = 512 * 1024

export type PluginCatalogStatus = 'available' | 'coming-soon'

export interface CatalogItemBase {
  readonly id: string
  readonly packageName: string
  readonly name: string
  readonly nameEn?: string
  readonly description: string
  readonly descriptionEn?: string
  readonly category: string
  readonly tags: readonly string[]
  readonly official: boolean
  readonly author?: string
  readonly homepage?: string
  readonly license?: string
  readonly status: PluginCatalogStatus
}

export type PluginCatalogEntry = CatalogItemBase

export interface BundleCatalogEntry extends CatalogItemBase {
  readonly kind: 'base' | 'addon'
  readonly extends?: string
}

export interface PluginCatalogResult {
  readonly ok: boolean
  readonly source: string
  readonly updatedAt?: string
  readonly cached: boolean
  readonly stale: boolean
  readonly offline: boolean
  readonly plugins: readonly PluginCatalogEntry[]
  readonly message?: string
}

export interface BundleCatalogResult {
  readonly ok: boolean
  readonly source: string
  readonly updatedAt?: string
  readonly cached: boolean
  readonly stale: boolean
  readonly offline: boolean
  readonly bundles: readonly BundleCatalogEntry[]
  readonly message?: string
}

export interface PluginCatalogFetcherOptions {
  readonly defaultUrl?: string
  readonly cacheTtlMs?: number
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  /** 自定义 DNS 解析器（单测注入；未传且使用真实 fetch 时默认调用系统 DNS）。 */
  readonly lookup?: (hostname: string) => Promise<readonly string[]>
  /** 本地测试夹具显式放行回环 `http://127.0.0.1` / `localhost`；生产默认 false。 */
  readonly allowLocalHttp?: boolean
}

const BLOCKED_CATALOG_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.google',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
])

type CatalogLookupLike = (hostname: string) => Promise<readonly string[]>

const defaultCatalogLookup: CatalogLookupLike = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true })
  return records.map((record) => record.address)
}

export type CatalogUrlValidationResult =
  | { readonly ok: true; readonly source: string; readonly url: URL }
  | { readonly ok: false; readonly message: string }

/**
 * 同步校验目录 URL：
 * - 仅允许 `https://`（仅在 `allowLocalHttp: true` 时允许回环 `http://127.0.0.1` / `localhost`）；
 * - 拒绝 userinfo、`#` 片段、云元数据主机名与私网 / 回环 / 链路本地 / 保留 IP 字面量。
 */
export function validateCatalogUrlSync(
  rawUrl: string,
  options: { readonly allowLocalHttp?: boolean; readonly label?: string } = {},
): CatalogUrlValidationResult {
  const label = options.label ?? '目录'
  const source = validateRegistryUrl(rawUrl)
  if (source === null) {
    return { ok: false, message: `${label}地址非法：仅允许合法的 https:// 地址。` }
  }
  let url: URL
  try {
    url = new URL(source)
  } catch {
    return { ok: false, message: `${label}地址非法：不是合法 URL。` }
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, message: `${label}地址不允许包含用户名或密码。` }
  }
  if (url.hash !== '' || source.includes('#')) {
    return { ok: false, message: `${label}地址不允许包含 # 片段。` }
  }
  const hostname = normalizeHostname(url.hostname)
  if (hostname === '') {
    return { ok: false, message: `${label}地址缺少主机名。` }
  }
  if (BLOCKED_CATALOG_HOSTNAMES.has(hostname)) {
    return { ok: false, message: `${label}地址不允许指向云元数据主机（${hostname}）。` }
  }
  const allowLocalHttp = options.allowLocalHttp === true
  const loopback = isLoopbackHostname(hostname)
  if (url.protocol === 'http:') {
    if (!(allowLocalHttp && loopback)) {
      return { ok: false, message: `${label}地址仅允许使用 https:// 协议。` }
    }
  } else if (url.protocol !== 'https:') {
    return { ok: false, message: `${label}地址仅允许使用 https:// 协议。` }
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    if (!allowLocalHttp) {
      return { ok: false, message: `${label}地址不允许指向回环地址（${hostname}）。` }
    }
    return { ok: true, source, url }
  }
  const family = isIP(hostname)
  if (family !== 0) {
    const addressClass = classifyIpAddress(hostname)
    if (addressClass === 'loopback') {
      if (!allowLocalHttp) {
        return { ok: false, message: `${label}地址不允许指向回环地址（${hostname}）。` }
      }
      return { ok: true, source, url }
    }
    if (addressClass !== 'public') {
      return {
        ok: false,
        message: `${label}地址不允许指向私网、链路本地或元数据地址（${hostname}）。`,
      }
    }
  }
  return { ok: true, source, url }
}

type CatalogDnsResult =
  | { readonly ok: true; readonly resolvedAddresses?: readonly string[] }
  | { readonly ok: false; readonly policyRejected: boolean; readonly message: string }

async function resolveCatalogUrlDns(
  url: URL,
  options: {
    readonly allowLocalHttp: boolean
    readonly resolveDns: boolean
    readonly lookup?: CatalogLookupLike
    readonly label: string
  },
): Promise<CatalogDnsResult> {
  const hostname = normalizeHostname(url.hostname)
  if (isIP(hostname) !== 0 || (!options.resolveDns && options.lookup === undefined)) {
    return { ok: true }
  }
  let addresses: readonly string[]
  try {
    addresses = await (options.lookup ?? defaultCatalogLookup)(hostname)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      policyRejected: false,
      message: `无法解析${options.label}主机名 ${hostname}（${reason}）`,
    }
  }
  if (addresses.length === 0) {
    return {
      ok: false,
      policyRejected: false,
      message: `${options.label}主机名 ${hostname} 没有 DNS 解析结果`,
    }
  }
  const allowLoopback = options.allowLocalHttp && isLoopbackHostname(hostname)
  for (const address of addresses) {
    const addressClass = classifyIpAddress(address)
    if (allowLoopback) {
      if (addressClass !== 'loopback') {
        return {
          ok: false,
          policyRejected: true,
          message: `${options.label}主机名 ${hostname} 解析到非回环地址（${address}），已拒绝。`,
        }
      }
      continue
    }
    if (addressClass !== 'public') {
      return {
        ok: false,
        policyRejected: true,
        message: `${options.label}主机名 ${hostname} 解析到私网 / 回环 / 元数据地址（${address}），已拒绝。`,
      }
    }
  }
  return { ok: true, resolvedAddresses: [...addresses] }
}

interface CacheRecord<T> {
  readonly fetchedAt: number
  readonly updatedAt?: string
  readonly entries: readonly T[]
}

interface CatalogFetchResult<T> {
  readonly ok: boolean
  readonly source: string
  readonly updatedAt?: string
  readonly cached: boolean
  readonly stale: boolean
  readonly offline: boolean
  readonly entries: readonly T[]
  readonly message?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  const normalized = validateRegistryUrl(raw)
  return normalized ?? undefined
}

function parseBaseEntry(raw: unknown): CatalogItemBase | undefined {
  if (!isRecord(raw)) return undefined
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : ''
  const rawPackageName = typeof raw['packageName'] === 'string' ? raw['packageName'].trim() : ''
  // 外站旧目录仍可能写 bio-suite-*（ADR-0107 前的官方 Base 包名）。
  // 这里只在读取外站数据时映射到新包名；本仓数据不允许再出现旧包名。
  const packageName = rawPackageName.startsWith('@building-in-one/bio-suite-')
    ? rawPackageName.replace('@building-in-one/bio-suite-', '@building-in-one/bio-bundle-')
    : rawPackageName
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : ''
  const description = typeof raw['description'] === 'string' ? raw['description'].trim() : ''
  if (!isSafePluginIdentifier(id)) return undefined
  if (!isValidNpmPackageSpec(packageName)) return undefined
  if (name === '' || description === '') return undefined

  const nameEn =
    typeof raw['nameEn'] === 'string' && raw['nameEn'].trim() !== ''
      ? raw['nameEn'].trim()
      : undefined
  const descriptionEn =
    typeof raw['descriptionEn'] === 'string' && raw['descriptionEn'].trim() !== ''
      ? raw['descriptionEn'].trim()
      : undefined
  const category =
    typeof raw['category'] === 'string' && raw['category'].trim() !== ''
      ? raw['category'].trim()
      : 'utility'
  const tags = Array.isArray(raw['tags'])
    ? raw['tags']
        .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
        .map((t) => t.trim())
        .slice(0, 12)
    : []
  const official = raw['official'] === true
  const author =
    typeof raw['author'] === 'string' && raw['author'].trim() !== ''
      ? raw['author'].trim()
      : undefined
  const homepage = normalizeHttpUrl(raw['homepage'])
  const license =
    typeof raw['license'] === 'string' && raw['license'].trim() !== ''
      ? raw['license'].trim()
      : undefined
  const status: PluginCatalogStatus =
    raw['status'] === 'coming-soon' ? 'coming-soon' : 'available'

  return {
    id,
    packageName,
    name,
    ...(nameEn !== undefined ? { nameEn } : {}),
    description,
    ...(descriptionEn !== undefined ? { descriptionEn } : {}),
    category,
    tags,
    official,
    ...(author !== undefined ? { author } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    ...(license !== undefined ? { license } : {}),
    status,
  }
}

function parseBundleEntry(raw: unknown): BundleCatalogEntry | undefined {
  const base = parseBaseEntry(raw)
  if (!base || !isRecord(raw)) return undefined
  const kind = raw['kind'] === 'addon' ? 'addon' : 'base'
  const extendsTarget =
    typeof raw['extends'] === 'string' && raw['extends'].trim() !== ''
      ? raw['extends'].trim()
      : undefined
  if (kind === 'addon' && extendsTarget === undefined) return undefined
  return {
    ...base,
    kind,
    ...(extendsTarget !== undefined ? { extends: extendsTarget } : {}),
  }
}

function parseCatalogArrayPayload<T extends { readonly id: string }>(
  payload: unknown,
  options: {
    readonly arrayField: string
    readonly label: string
    readonly parseItem: (raw: unknown) => T | undefined
  },
): {
  readonly ok: true
  readonly updatedAt?: string
  readonly entries: readonly T[]
} | {
  readonly ok: false
  readonly message: string
} {
  if (!isRecord(payload)) {
    return { ok: false, message: `${options.label}响应不是合法 JSON 对象。` }
  }
  if (payload['schemaVersion'] !== 1) {
    return {
      ok: false,
      message: `不支持的${options.label} schemaVersion：${String(payload['schemaVersion'] ?? '缺失')}。`,
    }
  }
  const items = payload[options.arrayField]
  if (!Array.isArray(items)) {
    return { ok: false, message: `${options.label}缺少 ${options.arrayField} 数组。` }
  }
  const seen = new Set<string>()
  const entries: T[] = []
  for (const item of items) {
    const entry = options.parseItem(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  const updatedAt =
    typeof payload['updatedAt'] === 'string' && payload['updatedAt'].trim() !== ''
      ? payload['updatedAt'].trim()
      : undefined
  return {
    ok: true,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    entries,
  }
}

export function parsePluginCatalogPayload(payload: unknown): {
  readonly ok: true
  readonly updatedAt?: string
  readonly plugins: readonly PluginCatalogEntry[]
} | {
  readonly ok: false
  readonly message: string
} {
  const parsed = parseCatalogArrayPayload(payload, {
    arrayField: 'plugins',
    label: '插件目录',
    parseItem: parseBaseEntry,
  })
  if (!parsed.ok) return parsed
  return {
    ok: true,
    ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
    plugins: parsed.entries,
  }
}

export function parseBundleCatalogPayload(payload: unknown): {
  readonly ok: true
  readonly updatedAt?: string
  readonly bundles: readonly BundleCatalogEntry[]
} | {
  readonly ok: false
  readonly message: string
} {
  const parsed = parseBundleCatalogEntries(payload)
  if (!parsed.ok) return parsed
  return {
    ok: true,
    ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
    bundles: parsed.entries,
  }
}

function normalizeBundleCatalogPayload(payload: unknown): unknown {
  if (!isRecord(payload) || payload['bundles'] !== undefined) return payload
  const legacy = payload['suites']
  return Array.isArray(legacy) ? { ...payload, bundles: legacy } : payload
}

function parseBundleCatalogEntries(payload: unknown) {
  return parseCatalogArrayPayload(normalizeBundleCatalogPayload(payload), {
    arrayField: 'bundles',
    label: '安装包目录',
    parseItem: parseBundleEntry,
  })
}

class CatalogFetcher<T extends { readonly id: string }> {
  readonly #defaultUrl: string
  readonly #cacheTtlMs: number
  readonly #timeoutMs: number
  readonly #fetchImpl: typeof fetch
  readonly #hasCustomFetch: boolean
  readonly #lookup?: CatalogLookupLike
  readonly #allowLocalHttp: boolean
  readonly #now: () => number
  readonly #label: string
  readonly #parsePayload: (payload: unknown) =>
    | { readonly ok: true; readonly updatedAt?: string; readonly entries: readonly T[] }
    | { readonly ok: false; readonly message: string }
  readonly #offlineHint: string
  readonly #cache = new Map<string, CacheRecord<T>>()

  constructor(
    options: PluginCatalogFetcherOptions & {
      readonly fallbackUrl: string
      readonly label: string
      readonly offlineHint: string
      readonly parsePayload: (payload: unknown) =>
        | { readonly ok: true; readonly updatedAt?: string; readonly entries: readonly T[] }
        | { readonly ok: false; readonly message: string }
    },
  ) {
    this.#defaultUrl = options.defaultUrl ?? options.fallbackUrl
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#hasCustomFetch = options.fetchImpl !== undefined
    this.#fetchImpl = options.fetchImpl ?? fetch
    if (options.lookup !== undefined) this.#lookup = options.lookup
    this.#allowLocalHttp = options.allowLocalHttp === true
    this.#now = options.now ?? (() => Date.now())
    this.#label = options.label
    this.#parsePayload = options.parsePayload
    this.#offlineHint = options.offlineHint
  }

  async fetch(options: {
    readonly url?: string
    readonly forceRefresh?: boolean
  } = {}): Promise<CatalogFetchResult<T>> {
    const rawUrl = options.url !== undefined && options.url.trim() !== '' ? options.url : this.#defaultUrl
    const sync = validateCatalogUrlSync(rawUrl, {
      allowLocalHttp: this.#allowLocalHttp,
      label: this.#label,
    })
    if (!sync.ok) {
      return {
        ok: false,
        source: rawUrl,
        cached: false,
        stale: false,
        offline: false,
        entries: [],
        message: sync.message,
      }
    }
    const { source, url } = sync
    const now = this.#now()
    const cached = this.#cache.get(source)
    if (!options.forceRefresh && cached && now - cached.fetchedAt < this.#cacheTtlMs) {
      return {
        ok: true,
        source,
        ...(cached.updatedAt !== undefined ? { updatedAt: cached.updatedAt } : {}),
        cached: true,
        stale: false,
        offline: false,
        entries: cached.entries,
      }
    }

    const dnsResult = await resolveCatalogUrlDns(url, {
      allowLocalHttp: this.#allowLocalHttp,
      resolveDns: !this.#hasCustomFetch,
      ...(this.#lookup === undefined ? {} : { lookup: this.#lookup }),
      label: this.#label,
    })
    if (!dnsResult.ok) {
      if (dnsResult.policyRejected) {
        return {
          ok: false,
          source,
          cached: false,
          stale: false,
          offline: false,
          entries: [],
          message: dnsResult.message,
        }
      }
      if (cached) {
        return {
          ok: true,
          source,
          ...(cached.updatedAt !== undefined ? { updatedAt: cached.updatedAt } : {}),
          cached: true,
          stale: true,
          offline: true,
          entries: cached.entries,
          message: `拉取最新${this.#label}失败（${dnsResult.message}），当前展示缓存结果。`,
        }
      }
      return {
        ok: false,
        source,
        cached: false,
        stale: false,
        offline: true,
        entries: [],
        message: `无法拉取${this.#label}（${dnsResult.message}）；${this.#offlineHint}`,
      }
    }

    let pinned: PinnedFetchHandle | undefined
    if (!this.#hasCustomFetch && dnsResult.resolvedAddresses !== undefined) {
      pinned = createPinnedFetch(normalizeHostname(url.hostname), dnsResult.resolvedAddresses)
    }

    try {
      const response = pinned
        ? await pinned.fetch(source, {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(this.#timeoutMs),
            redirect: 'manual',
          })
        : await this.#fetchImpl(source, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(this.#timeoutMs),
            redirect: 'manual',
          })
      if (response.status >= 300 && response.status < 400) {
        throw new Error(
          `${this.#label}返回重定向（HTTP ${response.status}）；为防止绕过地址安全校验，不会跟随重定向。`,
        )
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      const text = await response.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_CATALOG_BYTES) {
        throw new Error(`${this.#label}体积超过 512 KiB 限制。`)
      }
      const parsedJson: unknown = JSON.parse(text)
      const parsed = this.#parsePayload(parsedJson)
      if (!parsed.ok) {
        throw new Error(parsed.message)
      }
      this.#cache.set(source, {
        fetchedAt: now,
        ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
        entries: parsed.entries,
      })
      return {
        ok: true,
        source,
        ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
        cached: false,
        stale: false,
        offline: false,
        entries: parsed.entries,
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (cached) {
        return {
          ok: true,
          source,
          ...(cached.updatedAt !== undefined ? { updatedAt: cached.updatedAt } : {}),
          cached: true,
          stale: true,
          offline: true,
          entries: cached.entries,
          message: `拉取最新${this.#label}失败（${reason}），当前展示缓存结果。`,
        }
      }
      return {
        ok: false,
        source,
        cached: false,
        stale: false,
        offline: true,
        entries: [],
        message: `无法拉取${this.#label}（${reason}）；${this.#offlineHint}`,
      }
    } finally {
      pinned?.close()
    }
  }
}

export class PluginCatalogClient {
  readonly #fetcher: CatalogFetcher<PluginCatalogEntry>

  constructor(options: PluginCatalogFetcherOptions = {}) {
    this.#fetcher = new CatalogFetcher<PluginCatalogEntry>({
      ...options,
      fallbackUrl: DEFAULT_PLUGIN_CATALOG_URL,
      label: '插件目录',
      offlineHint: '离线时仍可在上方直接输入 npm 包名安装。',
      parsePayload: (payload) =>
        parseCatalogArrayPayload(payload, {
          arrayField: 'plugins',
          label: '插件目录',
          parseItem: parseBaseEntry,
        }),
    })
  }

  async fetchCatalog(options: {
    readonly url?: string
    readonly forceRefresh?: boolean
  } = {}): Promise<PluginCatalogResult> {
    const result = await this.#fetcher.fetch(options)
    return {
      ok: result.ok,
      source: result.source,
      ...(result.updatedAt !== undefined ? { updatedAt: result.updatedAt } : {}),
      cached: result.cached,
      stale: result.stale,
      offline: result.offline,
      plugins: result.entries,
      ...(result.message !== undefined ? { message: result.message } : {}),
    }
  }
}

export class BundleCatalogClient {
  readonly #fetcher: CatalogFetcher<BundleCatalogEntry>

  constructor(options: PluginCatalogFetcherOptions = {}) {
    this.#fetcher = new CatalogFetcher<BundleCatalogEntry>({
      ...options,
      fallbackUrl: DEFAULT_BUNDLE_CATALOG_URL,
      label: '安装包目录',
      offlineHint: '离线时仍可在下方输入 npm 包名或本地目录安装。',
      parsePayload: parseBundleCatalogEntries,
    })
  }

  async fetchCatalog(options: {
    readonly url?: string
    readonly forceRefresh?: boolean
  } = {}): Promise<BundleCatalogResult> {
    const result = await this.#fetcher.fetch(options)
    return {
      ok: result.ok,
      source: result.source,
      ...(result.updatedAt !== undefined ? { updatedAt: result.updatedAt } : {}),
      cached: result.cached,
      stale: result.stale,
      offline: result.offline,
      bundles: result.entries,
      ...(result.message !== undefined ? { message: result.message } : {}),
    }
  }
}
