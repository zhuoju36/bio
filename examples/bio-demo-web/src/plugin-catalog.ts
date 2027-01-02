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
    label: 'Bundle 目录',
    parseItem: parseBundleEntry,
  })
}

class CatalogFetcher<T extends { readonly id: string }> {
  readonly #defaultUrl: string
  readonly #cacheTtlMs: number
  readonly #timeoutMs: number
  readonly #fetchImpl: typeof fetch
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
    this.#fetchImpl = options.fetchImpl ?? fetch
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
    const source = validateRegistryUrl(rawUrl)
    if (source === null) {
      return {
        ok: false,
        source: rawUrl,
        cached: false,
        stale: false,
        offline: false,
        entries: [],
        message: `${this.#label}地址非法：仅允许 http:// 或 https:// 协议。`,
      }
    }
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

    try {
      const response = await this.#fetchImpl(source, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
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
      label: 'Bundle 目录',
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
