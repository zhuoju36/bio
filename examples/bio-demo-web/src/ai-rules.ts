/**
 * AI 规则包（Rule Pack）的**服务端加载器**：读 `docs/ai-rules/*.md`，
 * 解析 frontmatter、按 profile 选择、带 mtime + sha256 缓存与热更新。
 *
 * 为什么放在服务端而不是打包进客户端：
 *  - 规则是**配置**，不是代码。改一条规则不该要求重新构建客户端；
 *  - 服务端是唯一读文件的地方，浏览器只拿到“当前 profile 该用的包”，
 *    不必也不应该读仓库路径；
 *  - mtime + sha256 缓存让每个 turn 的刷新只做 `readdir + stat`，文件没变
 *    就不重读、不重解析。
 *
 * 失败口径：坏文件只影响它自己（进 `errors`，其他包照常可用）；目录读不到
 * 返回空规则 + 一条可读错误，**不让 AI 面板整体不可用**。
 *
 * 解析/选择逻辑在 `@building-in-one/bio-plugin-ai/client/rules.js`，浏览器与服务端
 * 共用同一份，避免“服务端选中 A、客户端又按另一套规则筛一遍”。
 */

import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { parseRulePack, selectRulePacks } from '@building-in-one/bio-plugin-ai/client/rules.js'

/** 一条规则包（服务端内部形状；下发时保留 body 供客户端拼 system）。 */
export interface AiRulePack {
  readonly id: string
  readonly profiles: readonly string[]
  readonly priority: number
  readonly version: string
  readonly updated: string
  readonly body: string
  readonly chars: number
  readonly sha256: string
  /** 文件名（排障用；不下发路径本身，避免泄露部署布局）。 */
  readonly source: string
  readonly mtimeMs: number
}

/** 坏文件 / 重复 id 的可读诊断。 */
export interface AiRuleError {
  readonly file: string
  readonly message: string
}

/** `/api/ai/rules` 的响应体。 */
export interface AiRulesSnapshot {
  readonly profile: string
  readonly generatedAt: string
  /** 选中包集合的聚合 sha256（`id:sha256` 按选择顺序拼接）。 */
  readonly sha: string
  readonly rules: readonly AiRulePack[]
  readonly errors: readonly AiRuleError[]
}

/** 缓存与刷新统计（测试/排障用；不隐藏“到底读了几次盘”）。 */
export interface AiRulesLoaderStats {
  readonly requests: number
  readonly hits: number
  readonly reads: number
  readonly reloads: number
}

export interface AiRulesLoader {
  /** 读当前 profile 适用的规则包；不抛异常（坏目录也返回可读快照）。 */
  get(profile: string): Promise<AiRulesSnapshot>
  /** 缓存统计快照。 */
  stats(): AiRulesLoaderStats
}

export interface AiRulesLoaderOptions {
  readonly dir: string
  readonly now?: () => Date
}

/** 解析结果的内部形状（与 JS 模块的 JSDoc 对齐）。 */
interface ParsedRulePack {
  readonly id: string
  readonly profiles: readonly string[]
  readonly priority: number
  readonly version: string
  readonly updated: string
  readonly body: string
  readonly chars: number
}

type ParseResult =
  | { readonly ok: true; readonly pack: ParsedRulePack }
  | { readonly ok: false; readonly error: { readonly file: string; readonly message: string } }

/** 单个文件的缓存条目：mtime/size 未变就不重读；sha 未变就复用解析结果。 */
interface CacheEntry {
  mtimeMs: number
  size: number
  sha256: string
  pack: ParsedRulePack | null
  error: string | null
}

/** `/api/ai/rules` 的 HTTP 结果（路由只负责写状态码与 JSON）。 */
export interface AiRulesHttpResult {
  readonly status: number
  readonly body: unknown
}

/** profile 查询参数的合法形状（与 `ai-sessions.ts` 的 `PROFILE_ID_PATTERN` 同口径）。 */
const PROFILE_QUERY_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * 处理一次 `GET /api/ai/rules`：校验 profile、读快照、兜底成可解析响应。
 *
 * 规则读取失败**不返回 5xx**：AI 面板依赖这个接口，但规则缺失时面板仍能
 * 用 base + 领域段工作；错误放进 `errors`，界面/排障可见，而不是让整轮对话
 * 因一个配置目录不可读而报“AI 不可用”。
 *
 * @param loader 规则加载器
 * @param rawProfile `?profile=` 原始值
 */
export async function aiRulesResponse(
  loader: AiRulesLoader,
  rawProfile: string,
): Promise<AiRulesHttpResult> {
  const profile = typeof rawProfile === 'string' ? rawProfile.trim() : ''
  if (profile !== '' && !PROFILE_QUERY_PATTERN.test(profile)) {
    return {
      status: 400,
      body: { error: 'profile 只能包含字母、数字、下划线与短横线（1–32 位）' },
    }
  }
  try {
    return { status: 200, body: await loader.get(profile) }
  } catch (error) {
    return {
      status: 200,
      body: {
        profile,
        generatedAt: new Date().toISOString(),
        sha: '',
        rules: [],
        errors: [{ file: 'docs/ai-rules', message: `读取规则失败：${messageOf(error)}` }],
      },
    }
  }
}

/** 异常 → 一行可读文本。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** sha256 十六进制。 */
function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** profile 归一：只接受字符串；空/畸形当“没有 profile”（只选 common）。 */
function normalizeProfile(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : ''
}

/**
 * 造一个规则加载器。
 *
 * @param options.dir 规则目录（仓库 `docs/ai-rules`）
 * @param options.now 时钟（测试注入；只影响 generatedAt）
 */
export function createAiRulesLoader(options: AiRulesLoaderOptions): AiRulesLoader {
  const dir = options.dir
  const now = typeof options.now === 'function' ? options.now : () => new Date()
  const cache = new Map<string, CacheEntry>()
  const counters = { requests: 0, hits: 0, reads: 0, reloads: 0 }

  /**
   * 读一个文件并更新缓存。
   *
   * mtime + size 相同 → 命中，不读盘；mtime 变了但 sha256 相同（touch / 换行
   * 重写）→ 也命中，只更新 mtime，不重新解析；sha256 变了才重解析。
   */
  const loadEntry = async (name: string): Promise<CacheEntry | null> => {
    const path = join(dir, name)
    let info
    try {
      info = await stat(path)
    } catch {
      return null
    }
    if (!info.isFile()) return null
    const cached = cache.get(name)
    if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      counters.hits += 1
      return cached
    }
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      // 读失败不写缓存：下一次请求重试；否则一个瞬时错误会被 mtime 命中
      // 永久钉住，规则改了也恢复不了。
      return {
        mtimeMs: info.mtimeMs,
        size: info.size,
        sha256: '',
        pack: null,
        error: `读取规则文件失败：${messageOf(error)}`,
      }
    }
    counters.reads += 1
    const sha256 = sha256Of(text)
    if (cached !== undefined && cached.sha256 === sha256) {
      counters.hits += 1
      const entry: CacheEntry = { ...cached, mtimeMs: info.mtimeMs, size: info.size }
      cache.set(name, entry)
      return entry
    }
    counters.reloads += 1
    const parsed = parseRulePack(text, { file: name }) as ParseResult
    const entry: CacheEntry = {
      mtimeMs: info.mtimeMs,
      size: info.size,
      sha256,
      pack: parsed.ok ? parsed.pack : null,
      error: parsed.ok ? null : parsed.error.message,
    }
    cache.set(name, entry)
    return entry
  }

  const get = async (profile: string): Promise<AiRulesSnapshot> => {
    counters.requests += 1
    const profileId = normalizeProfile(profile)
    let names: string[]
    try {
      const entries = await readdir(dir)
      names = entries.filter((name) => name.endsWith('.md') && !name.startsWith('.')).sort()
    } catch (error) {
      return {
        profile: profileId,
        generatedAt: now().toISOString(),
        sha: '',
        rules: [],
        errors: [{ file: dir, message: `读取规则目录失败：${messageOf(error)}` }],
      }
    }
    // 已删除的文件从缓存里清掉：不能因为进程常驻就继续下发旧规则。
    for (const cachedName of [...cache.keys()]) {
      if (!names.includes(cachedName)) cache.delete(cachedName)
    }
    const packs: AiRulePack[] = []
    const errors: AiRuleError[] = []
    const seen = new Set<string>()
    for (const name of names) {
      const entry = await loadEntry(name)
      if (entry === null) continue
      if (entry.pack === null) {
        errors.push({ file: name, message: entry.error ?? '规则解析失败' })
        continue
      }
      if (seen.has(entry.pack.id)) {
        errors.push({ file: name, message: `重复规则 id：${entry.pack.id}（已忽略该文件）` })
        continue
      }
      seen.add(entry.pack.id)
      packs.push({
        ...entry.pack,
        sha256: entry.sha256,
        source: name,
        mtimeMs: entry.mtimeMs,
      })
    }
    const selected = selectRulePacks(packs, profileId) as AiRulePack[]
    const sha = sha256Of(selected.map((pack) => `${pack.id}:${pack.sha256}`).join('\n'))
    return {
      profile: profileId,
      generatedAt: now().toISOString(),
      sha,
      rules: selected,
      errors,
    }
  }

  return {
    get,
    stats: () => ({ ...counters }),
  }
}
