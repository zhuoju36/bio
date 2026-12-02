import {
  isSafePluginIdentifier,
  isValidNpmPackageSpec,
  validateRegistryUrl,
} from '@building-in-one/bio-updater'

export const DEFAULT_PLUGIN_CATALOG_URL =
  'https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/plugins.json'

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_CATALOG_BYTES = 512 * 1024

export type PluginCatalogStatus = 'available' | 'coming-soon'

export interface PluginCatalogEntry {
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

export interface PluginCatalogFetcherOptions {
  readonly defaultUrl?: string
  readonly cacheTtlMs?: number
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
}

interface CacheRecord {
  readonly fetchedAt: number
  readonly updatedAt?: string
  readonly plugins: readonly PluginCatalogEntry[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  const normalized = validateRegistryUrl(raw)
  return normalized ?? undefined
}

function parseEntry(raw: unknown): PluginCatalogEntry | undefined {
  if (!isRecord(raw)) return undefined
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : ''
  const packageName = typeof raw['packageName'] === 'string' ? raw['packageName'].trim() : ''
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

export function parsePluginCatalogPayload(payload: unknown): {
  readonly ok: true
  readonly updatedAt?: string
  readonly plugins: readonly PluginCatalogEntry[]
} | {
  readonly ok: false
  readonly message: string
} {
  if (!isRecord(payload)) {
    return { ok: false, message: '插件目录响应不是合法 JSON 对象。' }
  }
  if (payload['schemaVersion'] !== 1) {
    return {
      ok: false,
      message: `不支持的插件目录 schemaVersion：${String(payload['schemaVersion'] ?? '缺失')}。`,
    }
  }
  if (!Array.isArray(payload['plugins'])) {
    return { ok: false, message: '插件目录缺少 plugins 数组。' }
  }
  const seen = new Set<string>()
  const plugins: PluginCatalogEntry[] = []
  for (const item of payload['plugins']) {
    const entry = parseEntry(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    plugins.push(entry)
  }
  const updatedAt =
    typeof payload['updatedAt'] === 'string' && payload['updatedAt'].trim() !== ''
      ? payload['updatedAt'].trim()
      : undefined
  return {
    ok: true,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    plugins,
  }
}

export class PluginCatalogClient {
  readonly #defaultUrl: string
  readonly #cacheTtlMs: number
  readonly #timeoutMs: number
  readonly #fetchImpl: typeof fetch
  readonly #now: () => number
  readonly #cache = new Map<string, CacheRecord>()

  constructor(options: PluginCatalogFetcherOptions = {}) {
    this.#defaultUrl = options.defaultUrl ?? DEFAULT_PLUGIN_CATALOG_URL
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#fetchImpl = options.fetchImpl ?? fetch
    this.#now = options.now ?? (() => Date.now())
  }

  async fetchCatalog(options: {
    readonly url?: string
    readonly forceRefresh?: boolean
  } = {}): Promise<PluginCatalogResult> {
    const rawUrl = options.url !== undefined && options.url.trim() !== '' ? options.url : this.#defaultUrl
    const source = validateRegistryUrl(rawUrl)
    if (source === null) {
      return {
        ok: false,
        source: rawUrl,
        cached: false,
        stale: false,
        offline: false,
        plugins: [],
        message: '插件目录地址非法：仅允许 http:// 或 https:// 协议。',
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
        plugins: cached.plugins,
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
        throw new Error('插件目录体积超过 512 KiB 限制。')
      }
      const parsedJson: unknown = JSON.parse(text)
      const parsed = parsePluginCatalogPayload(parsedJson)
      if (!parsed.ok) {
        throw new Error(parsed.message)
      }
      this.#cache.set(source, {
        fetchedAt: now,
        ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
        plugins: parsed.plugins,
      })
      return {
        ok: true,
        source,
        ...(parsed.updatedAt !== undefined ? { updatedAt: parsed.updatedAt } : {}),
        cached: false,
        stale: false,
        offline: false,
        plugins: parsed.plugins,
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
          plugins: cached.plugins,
          message: `拉取最新插件目录失败（${reason}），当前展示缓存结果。`,
        }
      }
      return {
        ok: false,
        source,
        cached: false,
        stale: false,
        offline: true,
        plugins: [],
        message: `无法拉取插件目录（${reason}）；离线时仍可在上方直接输入 npm 包名安装。`,
      }
    }
  }
}
