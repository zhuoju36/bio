/**
 * **进程级派生结果缓存**：按 `(工作区, 文档 revision)` 缓存完整 IR。
 *
 * ## 为什么需要它
 *
 * 一次用户编辑之后，同一个进程里至少有三条读路径要 IR：
 *
 * | 读路径 | 谁在调 |
 * |---|---|
 * | `resolveCurrentDocument()`（`/api/state`、`/api/solve`） | 画布几何、求解入参 |
 * | `buildStructSnapshot()`（`/api/struct/state`） | 模型树 / 属性面板 / 底栏 |
 * | `workbench.derivedModel()` | 框架应力、设计插件、结果持久化 |
 *
 * 每一条都各自 `StructModelStore.from(document).derive()` 一次，于是一次编辑
 * 要付 3–4 次派生（10 万构件全量派生 1.84 s，合计 5–7 s）。派生是**纯函数**
 * `(doc) => IR`（ADR-0017），同一份文档的重复派生结果逐字段相同，缓存不会
 * 改变任何语义。
 *
 * ## 为什么键是 `(工作区, revision)` 而不是整份文档的 JSON
 *
 * 旧实现（`derived-warnings.ts` 的 `DerivationCache`）用
 * `JSON.stringify(document)` 当键：10 万构件的文档 10.5 MB / 193 ms，**命中也要
 * 先付一次序列化**，根本省不下来。`revision` 是 `StructModelStore` 的单调
 * 文档版本（命令 / 撤销 / 重做 / 换文档都会换号，且跨仓库全局唯一），比较一个
 * 整数即可判定"是不是同一份文档状态"。
 *
 * 键里仍带 `workspaceId`：它让缓存条目在诊断上能说清"这是哪个工作区的几何"，
 * 也避免将来 revision 改成仓库内计数时出现跨工作区撞键（现在 revision 已全局
 * 唯一，二者等价，但缓存键的语义不依赖这个实现细节）。
 *
 * ## 文档与 IR 必须同源
 *
 * 条目的 value 里**同时**保存派生用的文档与 IR（任务要求）。命中时两者一起返回，
 * 调用方不能再拿"当前刚读到的文档"配"缓存里的 IR"——那正是"A 文档的 IR 配 B
 * 文档"的经典错法。`revision` 与文档的对应关系由 `StructModelStore` 保证：
 * 同一个 revision 下文档不会变。
 *
 * ## 上限与失效
 *
 * LRU 上限默认 3（同一份文档的编辑前后 + 另一个工作区）。失效不需要显式清理：
 * 任何编辑 / 撤销 / 重做 / 打开都会让 revision 换号，旧条目只是再也命中不到，
 * 由 LRU 自然淘汰。撤销回上一版会重新命中它自己的旧 revision（这是对的——
 * 派生是纯函数，同一份文档状态就该得到同一份 IR）。
 */

import type { ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { DerivationResult } from '@building-in-one/bio-struct-model'

/** 缓存键：工作区 + 文档修订号。 */
export interface DerivationCacheKey {
  /** 工作区 id（`portal-frame` / `fs:…` / `<根 id>:<相对路径>`）。 */
  readonly workspaceId: string
  /**
   * `StructModelStore.revision`：单调、跨仓库全局唯一的文档版本号。
   *
   * 不只是"编辑次数"：打开 / 撤销 / 重做也会换号，缓存因此不会把上一份
   * 文档的 IR 当成新文档的答案。
   */
  readonly revision: number
}

/** 一条缓存条目：派生输入与输出成对保存（见文件头）。 */
export interface CachedDerivation {
  readonly key: DerivationCacheKey
  /** 派生出的完整 IR（`DerivationResult`，含 model / warnings / memberToElements）。 */
  readonly derived: DerivationResult
  /** 产生这份 IR 的文档（深副本；与 IR 同源，命中时一起返回）。 */
  readonly document: ProjectDocumentV7
  /** 写入缓存的时刻（`Date.now()`，诊断 / 命中时效用）。 */
  readonly builtAt: number
}

/** 命中 / 未命中 / 真正派生的次数（测试与性能报告据此证明"没有重算"）。 */
export interface DerivationResultCacheStats {
  /** 命中次数（`get()` 与 `getOrDerive()` 命中都算）。 */
  readonly hits: number
  /** 未命中次数（只有 `getOrDerive()` 会记：没命中就要派生）。 */
  readonly misses: number
  /** 真正执行派生函数的次数（含抛错的尝试；失败不入缓存）。 */
  readonly derivations: number
  /** 当前保留的条目数。 */
  readonly entries: number
}

/** 派生函数：未命中时调用它算一次（默认 `StructModelStore.from(document).derive()`）。 */
export type DerivationSource = () => DerivationResult

export interface DerivationResultCache {
  /** 只查不算：命中返回条目（并记为一次命中），未命中返回 `undefined`。 */
  get(key: DerivationCacheKey): CachedDerivation | undefined
  /**
   * 命中直接返回；未命中**派生一次**、写入缓存并返回。
   *
   * @param document 未命中时用来派生的文档（必须与 `key.revision` 对应）
   * @param derive 可选的派生实现；缺省用 `StructModelStore.from(document).derive()`。
   *   传入工作台的派生出口可以让"只读快照"与"工作台缓存"共用**同一次**派生。
   * @throws 派生失败时原样抛出（失败不入缓存：坏文档修好后必须能重新派生）。
   */
  getOrDerive(
    key: DerivationCacheKey,
    document: ProjectDocumentV7,
    derive?: DerivationSource,
  ): CachedDerivation
  /** 清空缓存（测试用；生产不需要）。 */
  clear(): void
  readonly stats: DerivationResultCacheStats
}

/**
 * 默认上限：当前版本 + 上一版（撤销/重做会换新 revision，上一版仍可命中）。
 *
 * 实测（`huge` 基准 102 480 构件，`--expose-gc`）：文档 36 MB、一份 IR 83 MB，
 * 因此上限 3 时最坏 ~360 MB 的常驻 IR；2 已覆盖"编辑 + 撤销"两条路径，
 * 再多只会和会话自己的文档一起白占内存。
 */
export const DEFAULT_DERIVATION_CACHE_ENTRIES = 2

/** 覆盖派生缓存上限的环境变量名（见 {@link resolveDerivationCacheEntries}）。 */
export const DERIVATION_CACHE_ENTRIES_ENV = 'BIO_DERIVATION_CACHE_ENTRIES'

/**
 * 解析派生缓存上限：只接受**十进制正整数**，其余（缺省 / 空 / 0 / 负数 /
 * 小数 / 带单位 / 非数字）一律回落到 {@link DEFAULT_DERIVATION_CACHE_ENTRIES}。
 *
 * 为什么不 `parseInt`：`parseInt('3x')` 得 3、`Number(' ')` 得 0，配置写错
 * 会被静默当成另一个值；正则整串匹配让"非法"与"合法"有唯一判据。
 * 上限本身只是内存旋钮，配错不该让服务起不来——回落实测过的默认值并继续，
 * 而不是抛异常把整个进程拖死。
 *
 * 默认参数在**调用时**读取 `process.env`（不是模块加载时定格），测试可以直接
 * 设置环境变量再断言解析结果。
 */
export function resolveDerivationCacheEntries(
  raw: string | undefined = process.env[DERIVATION_CACHE_ENTRIES_ENV],
): number {
  if (raw === undefined) return DEFAULT_DERIVATION_CACHE_ENTRIES
  const trimmed = raw.trim()
  if (!/^[1-9][0-9]*$/.test(trimmed)) return DEFAULT_DERIVATION_CACHE_ENTRIES
  const parsed = Number(trimmed)
  // 超过 `Number.MAX_SAFE_INTEGER` 的数字已经不能精确比较 / 计数；
  // 这种值只可能来自手写配置，按非法处理。
  if (!Number.isSafeInteger(parsed)) return DEFAULT_DERIVATION_CACHE_ENTRIES
  return parsed
}

/** 缓存键的字符串形式（`\u0000` 分隔，两个字段都不可能包含它）。 */
function cacheKeyOf(key: DerivationCacheKey): string {
  return `${key.workspaceId}\u0000${String(key.revision)}`
}

/** 默认派生：用独立仓库打开文档派生一次（旧行为，调用方没有共享派生出口时使用）。 */
function deriveFromDocument(document: ProjectDocumentV7): DerivationResult {
  return StructModelStore.from(document).derive()
}

/**
 * 建一个进程级派生缓存。
 *
 * @param maxEntries 最多保留几份文档的 IR（默认
 *   {@link DEFAULT_DERIVATION_CACHE_ENTRIES}；默认单例的上限由
 *   {@link resolveDerivationCacheEntries} 从环境变量解析）。
 */
export function createDerivationResultCache(
  maxEntries = DEFAULT_DERIVATION_CACHE_ENTRIES,
): DerivationResultCache {
  const capacity = Math.max(1, Math.floor(maxEntries))
  /** 插入序 = 旧 → 新；命中时移到末尾，淘汰从头删（LRU）。 */
  const entries: CachedDerivation[] = []
  let hits = 0
  let misses = 0
  let derivations = 0

  function entryOf(key: DerivationCacheKey): CachedDerivation | undefined {
    const wanted = cacheKeyOf(key)
    const index = entries.findIndex((entry) => cacheKeyOf(entry.key) === wanted)
    if (index === -1) return undefined
    const [entry] = entries.splice(index, 1)
    if (entry !== undefined) entries.push(entry)
    return entry
  }

  function remember(entry: CachedDerivation): void {
    entries.push(entry)
    while (entries.length > capacity) entries.shift()
  }

  return {
    get(key: DerivationCacheKey): CachedDerivation | undefined {
      const entry = entryOf(key)
      if (entry !== undefined) hits += 1
      return entry
    },
    getOrDerive(
      key: DerivationCacheKey,
      document: ProjectDocumentV7,
      derive: DerivationSource = deriveFromDocument.bind(undefined, document),
    ): CachedDerivation {
      const existing = entryOf(key)
      if (existing !== undefined) {
        hits += 1
        return existing
      }
      misses += 1
      // 先计数再派生：抛错的尝试也是"跑了一次派生"（与旧缓存的统计口径一致）。
      derivations += 1
      const derived = derive()
      const fresh: CachedDerivation = { key, derived, document, builtAt: Date.now() }
      remember(fresh)
      return fresh
    },
    clear(): void {
      entries.splice(0)
    },
    get stats(): DerivationResultCacheStats {
      return { hits, misses, derivations, entries: entries.length }
    },
  }
}

/**
 * 进程级默认缓存：`/api/state`、`/api/solve`、`/api/struct/state`、编辑响应
 * 与工作台只读出口共用这一份。
 *
 * 跨工作区共享是安全的：条目里存的是"工作区 + 文档版本 → 纯函数结果"，
 * 不同工作区 / 不同测试文档不会互相污染（revision 全局唯一，工作区也在键里）。
 *
 * 上限由环境变量 `BIO_DERIVATION_CACHE_ENTRIES` 配置（正整数；非法 / 缺省用
 * 默认 2）。模块加载时解析一次——进程级单例就该在启动时定型，测试要换上限请
 * 直接 `createDerivationResultCache(n)`。
 */
export const defaultDerivationResultCache = createDerivationResultCache(
  resolveDerivationCacheEntries(),
)
