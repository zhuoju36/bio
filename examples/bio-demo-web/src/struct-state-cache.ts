/**
 * `GET /api/struct/state` 的响应对象缓存（单条目）。
 *
 * 为什么需要：打开一个工作区会在数秒内串行发出多次同一快照请求（首屏视图、
 * 宿主 reload、视口刷新）。即使派生、校验、输入哈希都已有 revision 级缓存，
 * 每次仍要深拷贝整份文档、拼 8 万行成员映射并序列化约 20 MB 响应。一次打开
 * 的后续请求拿到的是同一份状态，复用同一个响应对象就能跳过重复构建；HTTP
 * 层也按响应对象缓存 JSON / gzip 字节，因此第二次起连序列化都可复用。
 *
 * ## 验算规格是活表，所以把当前规格与判据写进键
 *
 * `checkSpecs` / `runChecks` 是**活表**：规范插件可能在打开后才注册条文，而且
 * 条文的 `evaluate` 还可能读插件自己的状态。调用方每次先现读一份
 * `checkSpecs` / `runChecks` 结果交给这里；`checksToken` 纳入键后，只有
 * “当前验算结果与上次完全相同”才命中缓存。这样既不隐藏活表变化，又能跳过
 * 约 90 MB 文档/结果快照的重复构建与序列化。
 *
 * ## 键覆盖所有会影响响应的便宜状态
 *
 * 工作台 revision、分析禁令、当前一次性/阶段结果的对象身份、历史/锁状态、
 * 文档身份与当前工作区。异步构建前后各取一次键：构建期间若状态变了（或验算
 * 规格期间被装上），就不把这份结果记入缓存。
 */

/** `/api/struct/state` 响应状态中，缓存需要观察的服务面最小形状。 */
export interface StructStateCacheSource {
  revision?(): number | undefined
  analysisBlocked(): boolean
  stale?: boolean
  result(): unknown
  stagedResult?(): unknown
}

/** 响应里会话级字段（历史 / 锁 / 文档身份）的最小形状。 */
export interface StructStateCacheSession {
  readonly active: { readonly workspaceId?: string | undefined } | undefined
  historyState(): unknown
  readonly locked: boolean
  documentIdentity(): unknown
}

/** 调用方在请求开始时现读的验算输入；缺省时按"不可缓存"处理。 */
export interface StructStateChecksSnapshot {
  /** 已序列化的规格元数据；纯元数据，可安全比较。 */
  readonly checkSpecs: readonly unknown[] | undefined
  /** 当前判据结果；`undefined` = 尚未执行（没有结果 / 过期 / 读取失败）。 */
  readonly checks: readonly unknown[] | undefined
  readonly checksError: string | null
}

/** 一次 `/api/struct/state` 响应对应的状态快照（用于比较，不是给客户端的数据）。 */
export interface StructStateCacheKey {
  readonly workspaceId: string | undefined
  readonly revision: number | undefined
  readonly analysisBlocked: boolean
  readonly stale: boolean
  readonly result: unknown
  readonly stagedResult: unknown
  readonly history: string
  readonly locked: boolean
  readonly documentIdentity: string
  /** 规格表签名；`undefined` = 本次没有现读，不能缓存。 */
  readonly checkSpecsToken: string | undefined
  /** 判据结果 + checksError 合并的签名；`undefined` = 本次没有现读，不能缓存。 */
  readonly checksToken: string | undefined
}

/**
 * 取当前状态键。
 *
 * `checks` 由调用方现读后传入；不传（旧调用 / 脚本）会让这个键不可缓存，
 * 避免在不观察活表的情况下复用旧响应。其余读取由调用方兜住异常；读状态
 * 失败时整条请求仍继续构建快照，只是不缓存。
 */
export function collectStructStateCacheKey(
  service: StructStateCacheSource,
  session: StructStateCacheSession,
  checks?: StructStateChecksSnapshot,
): StructStateCacheKey {
  return {
    workspaceId: session.active?.workspaceId,
    revision: service.revision?.(),
    analysisBlocked: service.analysisBlocked(),
    stale: service.stale === true,
    result: service.result(),
    stagedResult: service.stagedResult?.(),
    history: JSON.stringify(session.historyState()) ?? 'undefined',
    locked: session.locked,
    documentIdentity: JSON.stringify(session.documentIdentity()) ?? 'undefined',
    checkSpecsToken:
      checks === undefined ? undefined : JSON.stringify(checks.checkSpecs ?? null) ?? 'null',
    checksToken:
      checks === undefined
        ? undefined
        : JSON.stringify([checks.checks ?? null, checks.checksError ?? null]) ?? 'null',
  }
}

/** 只有已打开文档、且本次确实现读了验算结果时才允许缓存。 */
export function isStructStateCacheable(key: StructStateCacheKey): boolean {
  return (
    key.revision !== undefined &&
    key.checkSpecsToken !== undefined &&
    key.checksToken !== undefined
  )
}

/**
 * 比较两份状态键。结果 / 阶段结果是**对象身份**比较，其余是值比较。
 *
 * 键里**不放 service 对象身份**：`host.ctx.structAnalysis` 每次访问可能是
 * 新的 Cordis 代理（实测同一底层工作台每次请求的代理引用不同）。revision 是
 * 进程级唯一号，已足以区分文档版本；代理更换本身不改变响应。
 */
export function sameStructStateBaseKey(
  left: StructStateCacheKey,
  right: StructStateCacheKey,
): boolean {
  return (
    left.workspaceId === right.workspaceId &&
    left.revision === right.revision &&
    left.analysisBlocked === right.analysisBlocked &&
    left.stale === right.stale &&
    left.result === right.result &&
    left.stagedResult === right.stagedResult &&
    left.history === right.history &&
    left.locked === right.locked &&
    left.documentIdentity === right.documentIdentity
  )
}

export function sameStructStateCacheKey(
  left: StructStateCacheKey,
  right: StructStateCacheKey,
): boolean {
  return (
    sameStructStateBaseKey(left, right) &&
    left.checkSpecsToken === right.checkSpecsToken &&
    left.checksToken === right.checksToken
  )
}

export interface StructStateResponseCache<T> {
  /** 当前缓存条目的便宜状态键（不含验算活表）是否匹配；不匹配时无需先跑 runChecks。 */
  matchesBaseKey(key: StructStateCacheKey): boolean
  /** 命中返回同一个响应对象；状态不可缓存或键不匹配时返回 undefined。 */
  get(key: StructStateCacheKey): T | undefined
  /** 只有可缓存键才存；不可缓存会清空旧条目，避免把旧响应记在不可验证的状态上。 */
  set(key: StructStateCacheKey, value: T): void
  clear(): void
}

export function createStructStateResponseCache<T>(): StructStateResponseCache<T> {
  let entry: { readonly key: StructStateCacheKey; readonly value: T } | undefined
  return {
    matchesBaseKey(key) {
      return entry !== undefined && key.revision !== undefined && sameStructStateBaseKey(entry.key, key)
    },
    get(key) {
      if (!isStructStateCacheable(key)) {
        entry = undefined
        return undefined
      }
      if (entry === undefined || !sameStructStateCacheKey(entry.key, key)) {
        entry = undefined
        return undefined
      }
      return entry.value
    },
    set(key, value) {
      if (!isStructStateCacheable(key)) {
        entry = undefined
        return
      }
      entry = { key, value }
    },
    clear() {
      entry = undefined
    },
  }
}
