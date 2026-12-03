/**
 * 派生 warning 的**传输投影**与**按文档缓存**（`/api/struct/state` 与
 * `POST /api/struct/links` 共用）。
 *
 * ## 为什么要单独一层
 *
 * `link-dangling-endpoint` 是派生期 warning（`derive.ts` 是唯一权威），而
 * `validateProjectDocument` 看不出来：悬空 Link 的文档是自洽的，只是求解会
 * `MATRIX_SINGULAR`。客户端（视口提示条 / 工作台属性面板）需要这份清单，
 * 但浏览器拿不到进程内的派生结果，只能由宿主把它序列化进快照与编辑响应。
 *
 * 之前客户端按同一规则**又算了一遍**，两份实现已经出现边界差异（变截面桩号
 * 处的中间结点看不到、端点恰落在桩号上会多报）。现在只有这一处序列化：
 * 客户端按 `code` + `linkId` 过滤，不再看文档几何。
 *
 * ## 字段形状：与 `issues` 对齐，另加定位字段
 *
 * `{ code, message, field, severity }` 与文档校验问题同形，前端可以复用同一套
 * 警示渲染；`linkId` / `end` 是**额外的结构化定位字段**，让属性面板能判断
 * "这条 warning 属于当前选中的 Link"，而不必解析 message。
 *
 * `derive.ts` 的 `DerivationWarning` 只带 `code` / `message` / `member?`，
 * Link 的 id 与端点序号只写在 message 里（`连接单元 #N（Link M）的端点 i`）。
 * 派生源码在本任务里是**只读**的（派生逻辑已定），所以这里在传输边界做一次
 * 有锚点的解析：正则只认 derive 的固定前缀，解析失败时**仍然下发 warning**
 * （只是没有 `linkId`，属性面板不会把它挂到某条连接上）——不静默丢诊断。
 *
 * ## 为什么必须缓存
 *
 * `/api/struct/state` 会被轮询/重复调用（首屏、文档事件、CSV 导出），而
 * 派生本身在 2250 构件上约 1 秒。快照本来就要派生一次拿
 * `memberToElements` / `fingerprint`，现在把 warning 一起缓存：文档不变时
 * 不重算。
 *
 * 键是**完整文档的规范化 JSON**（不是哈希）：比较字符串相等，宁可"内容相同
 * 但键序不同"多算一次，也不让一次 32 位哈希碰撞把旧 warning 冒充成新文档的。
 * 派生是纯函数，所以同一份文档的缓存命中与重算结果逐字相同。
 */

import type { ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { DerivationResult, DerivationWarning } from '@building-in-one/bio-struct-model'

import { defaultDerivationResultCache } from './derivation-cache.ts'
import type {
  DerivationCacheKey,
  DerivationResultCache,
  DerivationSource,
} from './derivation-cache.ts'

/**
 * 一条派生 warning 的传输形状。
 *
 * 与 `DocumentIssue` / `StructEditIssue` 的四个字段同名同义，另加两个定位字段。
 * `severity` 固定 `'warning'`：派生 warning **不阻止保存/求解**（悬空端点会
 * 让求解失败，但那是求解器的报错，不是编辑禁令）。
 */
export interface DerivedWarning {
  /** 稳定问题码（例如 `link-dangling-endpoint`）；调用方按它分派。 */
  readonly code: string
  /** 可操作说明；**服务端原文**，客户端逐字显示，不改写。 */
  readonly message: string
  /** 问题定位路径（与 `StructEditIssue.field` 同风格），例如 `links[13].positions[1]`。 */
  readonly field: string
  readonly severity: 'warning'
  /** 文档层 Link id；只有 Link 相关的 warning 才有。 */
  readonly linkId?: number
  /** 悬空的是哪一端；只有 `link-dangling-endpoint` 才有。 */
  readonly end?: 'i' | 'j'
  /** 文档层刚性连接 id（P5.2；只有刚性连接相关的 warning 才有）。 */
  readonly rigidLinkId?: number
  /** 相关构件 id（派生自某根构件的 warning，例如变截面插值）。 */
  readonly member?: number
}

/**
 * Link 悬空 warning 的 message 前缀（`derive.ts` 生成）。
 *
 * 只锚定固定前缀，不解析整句：message 的其余部分是给人看的可操作说明，
 * 改措辞不该让定位字段失效。解析失败时 warning 照常下发（见文件头）。
 */
const LINK_DANGLING_PREFIX = /^连接单元 #\d+（Link (\d+)）的端点 ([ij]) /

/**
 * 刚性连接 warning 的 message 前缀（`derive.ts` 生成）。
 *
 * `deriveRigidLinks` 的文案以 `刚性连接 <id> 有一端落在体块…` 开头；这里只
 * 锚定"刚性连接 + 数字 + 空格"，改措辞不会让定位字段失效。
 */
const RIGID_LINK_PREFIX = /^刚性连接 (\d+) /

/** 一条 `DerivationWarning` → 传输形状（message 原样保留）。 */
export function serializeDerivationWarning(warning: DerivationWarning): DerivedWarning {
  const base = {
    code: warning.code,
    message: warning.message,
    severity: 'warning' as const,
  }
  if (warning.code === 'link-dangling-endpoint') {
    const match = LINK_DANGLING_PREFIX.exec(warning.message)
    const linkId = match === null ? undefined : Number(match[1])
    const end = match?.[2] === 'i' ? 'i' : match?.[2] === 'j' ? 'j' : undefined
    if (linkId !== undefined && Number.isInteger(linkId) && linkId > 0 && end !== undefined) {
      return {
        ...base,
        field: `links[${linkId}].positions[${end === 'i' ? 0 : 1}]`,
        linkId,
        end,
      }
    }
    return { ...base, field: 'document' }
  }
  if (warning.code === 'rigid-link-solid-rotation-not-transferred') {
    const match = RIGID_LINK_PREFIX.exec(warning.message)
    const rigidLinkId = match === null ? undefined : Number(match[1])
    if (rigidLinkId !== undefined && Number.isInteger(rigidLinkId) && rigidLinkId > 0) {
      return { ...base, field: `rigidLinks[${rigidLinkId}]`, rigidLinkId }
    }
    return { ...base, field: 'document' }
  }
  if (warning.member !== undefined) {
    return {
      ...base,
      field: `members[${warning.member}]`,
      member: warning.member,
    }
  }
  return { ...base, field: 'document' }
}

/** 派生结果里与"快照/编辑响应"相关的部分（不缓存整个 IR）。 */
export interface DerivedSummary {
  /** 派生规则指纹（`DerivationResult.fingerprint`）。 */
  readonly fingerprint: string
  /** 构件 id → 派生单元 id 列表（Map；JSON 化由调用方负责）。 */
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
  /** 派生 warning 的传输形状（message 为服务端原文）。 */
  readonly warnings: readonly DerivedWarning[]
}

/**
 * 完整 IR → 快照摘要（warning 序列化 + 映射表引用）。
 *
 * 快照与编辑响应只需要这三样；从已经缓存好的 IR 转一次很便宜（不复制
 * `model`，也不重新派生），所以 revision 命中时不需要第二份摘要缓存。
 */
export function summarizeDerivation(derived: DerivationResult): DerivedSummary {
  return {
    fingerprint: derived.fingerprint,
    memberToElements: derived.memberToElements,
    warnings: derived.warnings.map(serializeDerivationWarning),
  }
}

/** 缓存命中统计；测试与交付报告据此证明"文档不变不重算"。 */
export interface DerivationCacheStats {
  readonly hits: number
  readonly misses: number
  /** 真正跑了 `derive()` 的次数（= 派生失败的重试也算一次；失败不入缓存）。 */
  readonly derivations: number
}

export interface DerivationCache {
  /**
   * 取文档的派生摘要；派生失败（文档当前不可派生）返回 `undefined`，
   * **不抛异常**——快照/编辑端点把"派生失败"表达为"这份清单读不到"。
   *
   * @param key 可选的 `(工作区, revision)` 缓存键。**传了就走进程级共享的
   *   派生缓存**（`derivation-cache.ts`，与 `/api/state` 共用同一次派生）；
   *   不传则退回旧的"整份文档 JSON 当键"逻辑（兼容既有调用与测试）。
   * @param derive 可选的派生实现（例如工作台的只读派生出口）。只在未命中时使用。
   */
  summarize(
    document: unknown,
    key?: DerivationCacheKey,
    derive?: DerivationSource,
  ): DerivedSummary | undefined
  /**
   * 派生失败的原因（服务端原文）；`undefined` = 派生成功、读不到文档、或
   * 从未为这份文档尝试过派生。
   *
   * 与 {@link summarize} 共用同一次派生与同一份缓存：调用方（属性面板）要能
   * 说明"这个面行为为什么不能算"，而不是自己写一句硬编码的"未实现"。
   */
  errorOf(document: unknown, key?: DerivationCacheKey, derive?: DerivationSource): string | undefined
  readonly stats: DerivationCacheStats
  /** 清空缓存（测试用；生产不需要）。 */
  clear(): void
}

interface CacheEntry {
  readonly key: string
  /** 派生成功时的摘要；失败时 `undefined`（原因见 `error`）。 */
  readonly summary?: DerivedSummary
  /** 派生失败的原文；成功时 `undefined`。 */
  readonly error?: string
}

/** `(工作区, revision)` → 派生失败原文（失败不入 IR 缓存，但同一次读要能报原因）。 */
function failureKeyOf(key: DerivationCacheKey): string {
  return `${key.workspaceId}\u0000${String(key.revision)}`
}

/**
 * 建一个派生摘要缓存。
 *
 * 两种模式：
 *  - **revision 模式**（推荐，所有生产读路径）：`summarize(document, key)` 把
 *    工作委托给进程级 `DerivationResultCache`——键是 `(工作区, revision)`，
 *    与 `/api/state`、工作台只读出口共用同一次派生；
 *  - **旧模式**（不传 `key`）：以 `JSON.stringify(document)` 为键。只为不破坏
 *    既有调用方而保留；10 万构件上命中一次仍要 193 ms 序列化，**不要在新代码里用**。
 *
 * @param maxEntries 旧模式最多保留几份文档的摘要。默认 2。
 * @param revisionCache revision 模式使用的共享缓存；默认进程级单例。
 */
export function createDerivationCache(
  maxEntries = 2,
  revisionCache: DerivationResultCache = defaultDerivationResultCache,
): DerivationCache {
  const entries: CacheEntry[] = []
  let hits = 0
  let misses = 0
  let derivations = 0
  /** revision 模式的失败原因；修好文档后同 revision 不重算（与旧缓存口径一致）。 */
  const failures = new Map<string, string>()
  /** 有几次调用走了 revision 模式（决定 `stats` 报哪一套计数）。 */
  let revisionCalls = 0

  function remember(entry: CacheEntry): void {
    entries.push(entry)
    while (entries.length > Math.max(1, maxEntries)) entries.shift()
  }

  /** 同一份文档只派生一次：命中成功摘要或失败原因都直接返回。 */
  function entryOf(document: unknown): CacheEntry | undefined {
    if (document === null || document === undefined) return undefined
    let key: string
    try {
      key = JSON.stringify(document)
    } catch {
      return undefined
    }
    for (const entry of entries) {
      if (entry.key === key) {
        hits += 1
        return entry
      }
    }
    misses += 1
    derivations += 1
    try {
      const derived = StructModelStore.from(document).derive()
      const fresh: CacheEntry = { key, summary: summarizeDerivation(derived) }
      remember(fresh)
      return fresh
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const fresh: CacheEntry = { key, error: message }
      remember(fresh)
      return fresh
    }
  }

  /**
   * revision 模式的条目：命中共享缓存 → 成功摘要；派生失败 → 记原因并返回
   * `undefined`。失败原因按同一个键缓存，避免同一份坏文档在轮询里反复派生。
   */
  function revisionEntryOf(
    document: unknown,
    key: DerivationCacheKey,
    derive: DerivationSource | undefined,
  ): DerivedSummary | undefined {
    revisionCalls += 1
    if (document === null || typeof document !== 'object') return undefined
    const failed = failures.get(failureKeyOf(key))
    if (failed !== undefined) return undefined
    try {
      // 断言说明：调用方传的就是当前文档（`StructModelStore` 的派生入口本身
      // 接受 `unknown` 并自行校验）；缓存只保存与 IR 同源的那份引用，不改写它。
      const entry = revisionCache.getOrDerive(key, document as ProjectDocumentV7, derive)
      return summarizeDerivation(entry.derived)
    } catch (error) {
      failures.set(failureKeyOf(key), error instanceof Error ? error.message : String(error))
      return undefined
    }
  }

  function failureOf(key: DerivationCacheKey | undefined): string | undefined {
    if (key === undefined) return undefined
    return failures.get(failureKeyOf(key))
  }

  return {
    summarize(
      document: unknown,
      key?: DerivationCacheKey,
      derive?: DerivationSource,
    ): DerivedSummary | undefined {
      if (key !== undefined) return revisionEntryOf(document, key, derive)
      return entryOf(document)?.summary
    },
    errorOf(document: unknown, key?: DerivationCacheKey, derive?: DerivationSource): string | undefined {
      if (key !== undefined) {
        const failed = failureOf(key)
        if (failed !== undefined) return failed
        // 没标记失败时也查一次：调用方可能只问原因、没先要摘要（旧行为一致）。
        if (revisionEntryOf(document, key, derive) === undefined) return failureOf(key)
        return undefined
      }
      return entryOf(document)?.error
    },
    get stats() {
      if (revisionCalls > 0) return revisionCache.stats
      return { hits, misses, derivations }
    },
    clear() {
      entries.splice(0)
      failures.clear()
    },
  }
}

/**
 * 进程级默认缓存：`/api/struct/state`、编辑响应与 `/api/state` 共用。
 *
 * 跨服务实例共享是安全的：缓存只存**文档 → 纯函数结果**，不存任何工作台状态。
 * revision 模式以 `(工作区, revision)` 为键（revision 全局唯一），旧模式以
 * 完整文档为键，不同工作区/不同测试文档不会互相污染。
 */
export const defaultDerivationCache = createDerivationCache()
