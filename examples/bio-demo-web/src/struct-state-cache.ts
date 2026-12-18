/**
 * `GET /api/struct/state` 的响应对象缓存（单条目）。
 *
 * 为什么需要：打开一个工作区会在数秒内串行发出多次同一快照请求（首屏视图、
 * 宿主 reload、视口刷新）。即使派生、校验、输入哈希都已有 revision 级缓存，
 * 每次仍要深拷贝整份文档、拼 8 万行成员映射并序列化约 20 MB 响应。一次打开
 * 的后续请求拿到的是同一份状态，复用同一个响应对象就能跳过重复构建；HTTP
 * 层也按响应对象缓存 JSON / gzip 字节，因此第二次起连序列化都可复用。
 *
 * ## 只缓存"无验算规格"的状态
 *
 * `checkSpecs` / `runChecks` 是**活表**：规范插件可能在打开后才注册条文，而且
 * 条文的 `evaluate` 还可能读插件自己的状态。把 `checks` 结果缓存下来会把这些
 * 变化藏起来。没有验算规格时，快照中的 `checks` 恒为空、也不依赖指标注册表；
 * 只要键里的状态没变，缓存不会遮蔽任何活表变化。有规格时这里直接放弃缓存，
 * 保持 `buildStructSnapshot` 每次现读。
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
  result(): unknown
  stagedResult?(): unknown
  checkSpecs(): readonly unknown[]
}

/** 响应里会话级字段（历史 / 锁 / 文档身份）的最小形状。 */
export interface StructStateCacheSession {
  readonly active: { readonly workspaceId?: string | undefined } | undefined
  historyState(): unknown
  readonly locked: boolean
  documentIdentity(): unknown
}

/** 一次 `/api/struct/state` 响应对应的状态快照（用于比较，不是给客户端的数据）。 */
export interface StructStateCacheKey {
  readonly workspaceId: string | undefined
  readonly revision: number | undefined
  readonly analysisBlocked: boolean
  readonly result: unknown
  readonly stagedResult: unknown
  readonly history: string
  readonly locked: boolean
  readonly documentIdentity: string
  readonly checkSpecsCount: number
}

/**
 * 取当前状态键。
 *
 * `checkSpecs()` 读取失败时不计入缓存（`-1`）：读不到活表就不该假设"没有验算"。
 * 其余读取由调用方兜住异常；读状态失败时整条请求仍继续构建快照，只是不缓存。
 */
export function collectStructStateCacheKey(
  service: StructStateCacheSource,
  session: StructStateCacheSession,
): StructStateCacheKey {
  let checkSpecsCount = -1
  try {
    checkSpecsCount = service.checkSpecs().length
  } catch {
    checkSpecsCount = -1
  }
  return {
    workspaceId: session.active?.workspaceId,
    revision: service.revision?.(),
    analysisBlocked: service.analysisBlocked(),
    result: service.result(),
    stagedResult: service.stagedResult?.(),
    history: JSON.stringify(session.historyState()) ?? 'undefined',
    locked: session.locked,
    documentIdentity: JSON.stringify(session.documentIdentity()) ?? 'undefined',
    checkSpecsCount,
  }
}

/** 只有已打开文档、且没有任何验算规格时才允许缓存（理由见文件头）。 */
export function isStructStateCacheable(key: StructStateCacheKey): boolean {
  return key.revision !== undefined && key.checkSpecsCount === 0
}

/**
 * 比较两份状态键。结果 / 阶段结果是**对象身份**比较，其余是值比较。
 *
 * 键里**不放 service 对象身份**：`host.ctx.structAnalysis` 每次访问可能是
 * 新的 Cordis 代理（实测同一底层工作台每次请求的代理引用不同）。revision 是
 * 进程级唯一号，已足以区分文档版本；代理更换本身不改变响应。
 */
export function sameStructStateCacheKey(
  left: StructStateCacheKey,
  right: StructStateCacheKey,
): boolean {
  return (
    left.workspaceId === right.workspaceId &&
    left.revision === right.revision &&
    left.analysisBlocked === right.analysisBlocked &&
    left.result === right.result &&
    left.stagedResult === right.stagedResult &&
    left.history === right.history &&
    left.locked === right.locked &&
    left.documentIdentity === right.documentIdentity &&
    left.checkSpecsCount === right.checkSpecsCount
  )
}

export interface StructStateResponseCache<T> {
  /** 命中返回同一个响应对象；状态不可缓存或键不匹配时返回 undefined。 */
  get(key: StructStateCacheKey): T | undefined
  /** 只有可缓存键才存；不可缓存会清空旧条目，避免把旧响应记在不可验证的状态上。 */
  set(key: StructStateCacheKey, value: T): void
  clear(): void
}

export function createStructStateResponseCache<T>(): StructStateResponseCache<T> {
  let entry: { readonly key: StructStateCacheKey; readonly value: T } | undefined
  return {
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
