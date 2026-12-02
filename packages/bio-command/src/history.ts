/**
 * 命令历史：per-context、容量、可配去重策略、可注入持久化。
 *
 * 这一层不直接访问 `localStorage`/`sessionStorage`：浏览器存储受隐私模式、
 * 配额、跨窗口一致性影响，属于宿主决策。库只定义 `load`/`save` 接口，
 * 坏数据、抛错的存储实现都不会让历史功能失效（忽略坏数据，下一次覆盖）。
 *
 * 去重策略：
 *  - `consecutive`（默认）：只去连续重复，Rhino 口径；重复执行同一命令时
 *    ↑ 一次就能拿到，但不会把历史刷成同一行；
 *  - `none`：原样保留（审计/调试场景）；
 *  - `unique`：同一文本只留最近一次（移到末尾），适合“命令面板”式回看。
 */

/** 历史容量默认值，与 dock 展示的最近 100 条一致。 */
export const DEFAULT_HISTORY_LIMIT = 100

/** 未指定 context 时的默认键。 */
export const DEFAULT_HISTORY_CONTEXT = 'default'

export interface CommandHistoryEntry {
  readonly text: string
  readonly context: string
  /** 写入时间（毫秒）；从持久化恢复的条目为 0。 */
  readonly at: number
}

export type CommandHistoryDedupe = 'none' | 'consecutive' | 'unique'

/**
 * 持久化接口。
 *
 * `load` 可以返回 `null`/`undefined`/坏数据；实现抛错也会被吞掉。
 * `save` 收到的是从旧到新的完整文本快照（不是增量）。
 */
export interface CommandHistoryPersistence {
  load(context: string): readonly string[] | null | undefined
  save(context: string, texts: readonly string[]): void
}

export interface CommandHistoryOptions {
  /** 命名空间（如 `cad3d`、`cad`、`ai`）；缺省 `default`。 */
  readonly context?: string
  /** 容量；非法值回退 100。 */
  readonly limit?: number
  /** 去重策略；非法值回退 `consecutive`。 */
  readonly dedupe?: CommandHistoryDedupe
  /** 持久化实现；缺省不持久化。 */
  readonly persistence?: CommandHistoryPersistence | null
  /** 时钟注入（测试/固定时间）；缺省 `Date.now`。 */
  readonly now?: () => number
}

export interface CommandHistory {
  readonly context: string
  /** 记录一条；空白忽略。返回当前历史文本副本（旧→新）。 */
  push(text: string): readonly string[]
  /** 带 context/at 的完整条目副本。 */
  entries(): readonly CommandHistoryEntry[]
  /** 仅文本副本（旧→新）。 */
  texts(): readonly string[]
  /** ↑：上一条（最近一条先出来）；没有历史返回 null。 */
  previous(): string | null
  /** ↓：下一条；越过最后一条返回 null，游标停在末尾。 */
  next(): string | null
  /** 游标回到末尾（重新打开输入框/执行后调用）。 */
  reset(): void
  /** 清空并同步持久化。 */
  clear(): void
  readonly size: number
}

export interface CommandHistoryStoreOptions {
  readonly limit?: number
  readonly dedupe?: CommandHistoryDedupe
  readonly persistence?: CommandHistoryPersistence | null
  readonly now?: () => number
}

/** 按 context 惰性创建、共享容量/去重/持久化配置的历史集合。 */
export interface CommandHistoryStore {
  history(context?: string): CommandHistory
  /** 已创建的 context 列表（按首次访问顺序）。 */
  contexts(): readonly string[]
  /** 清空所有已创建历史；未加载过的 context 不主动写存储。 */
  clear(): void
}

interface StoredEntry {
  readonly text: string
  readonly at: number
}

function normaliseContext(value: unknown): string {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : DEFAULT_HISTORY_CONTEXT
}

function normaliseLimit(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_HISTORY_LIMIT
}

function normaliseDedupe(value: unknown): CommandHistoryDedupe {
  return value === 'none' || value === 'unique' || value === 'consecutive'
    ? value
    : 'consecutive'
}

function isPersistence(value: unknown): value is CommandHistoryPersistence {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as CommandHistoryPersistence).load === 'function' &&
    typeof (value as CommandHistoryPersistence).save === 'function'
  )
}

/** 建立一份**单 context** 的命令历史。多 context 用 store。 */
export function createCommandHistory(
  options: CommandHistoryOptions = {},
): CommandHistory {
  const context = normaliseContext(options.context)
  const limit = normaliseLimit(options.limit)
  const dedupe = normaliseDedupe(options.dedupe)
  const persistence = isPersistence(options.persistence) ? options.persistence : null
  const customNow = typeof options.now === 'function' ? options.now : null

  let entries: StoredEntry[] = []
  let cursor = 0
  let loaded = false

  function currentTime(): number {
    if (customNow === null) return Date.now()
    try {
      const value = customNow()
      return Number.isFinite(value) ? value : Date.now()
    } catch {
      return Date.now()
    }
  }

  function trimToLimit(list: StoredEntry[]): StoredEntry[] {
    return list.length > limit ? list.slice(list.length - limit) : list
  }

  function normaliseLoaded(raw: unknown): StoredEntry[] {
    if (!Array.isArray(raw)) return []
    const restored: StoredEntry[] = []
    for (const item of raw) {
      if (typeof item !== 'string') continue
      const text = item.trim()
      if (text === '') continue
      if (dedupe === 'consecutive') {
        if (restored[restored.length - 1]?.text === text) continue
      } else if (dedupe === 'unique') {
        const index = restored.findIndex((entry) => entry.text === text)
        if (index >= 0) restored.splice(index, 1)
      }
      restored.push({ text, at: 0 })
    }
    return trimToLimit(restored)
  }

  function ensureLoaded(): void {
    if (loaded) return
    loaded = true
    if (persistence === null) return
    let raw: unknown = null
    try {
      raw = persistence.load(context)
    } catch {
      raw = null
    }
    entries = normaliseLoaded(raw)
    cursor = entries.length
  }

  function persist(): void {
    if (persistence === null) return
    try {
      persistence.save(
        context,
        entries.map((entry) => entry.text),
      )
    } catch {
      // 存储不可用（隐私模式/配额）不应影响当前会话的历史。
    }
  }

  function texts(): readonly string[] {
    ensureLoaded()
    return entries.map((entry) => entry.text)
  }

  function appendEntry(text: string): void {
    entries.push({ text, at: currentTime() })
    entries = trimToLimit(entries)
  }

  return {
    context,
    push(input: string): readonly string[] {
      ensureLoaded()
      const text = typeof input === 'string' ? input.trim() : ''
      let changed = false
      if (text !== '') {
        if (dedupe === 'consecutive') {
          if (entries[entries.length - 1]?.text !== text) {
            appendEntry(text)
            changed = true
          }
        } else if (dedupe === 'unique') {
          entries = entries.filter((entry) => entry.text !== text)
          appendEntry(text)
          changed = true
        } else {
          appendEntry(text)
          changed = true
        }
      }
      cursor = entries.length
      if (changed) persist()
      return entries.map((entry) => entry.text)
    },
    entries(): readonly CommandHistoryEntry[] {
      ensureLoaded()
      return entries.map((entry) => ({ text: entry.text, context, at: entry.at }))
    },
    texts,
    previous(): string | null {
      ensureLoaded()
      if (entries.length === 0) return null
      cursor = Math.max(0, cursor - 1)
      return entries[cursor]?.text ?? null
    },
    next(): string | null {
      ensureLoaded()
      if (entries.length === 0) return null
      if (cursor >= entries.length - 1) {
        cursor = entries.length
        return null
      }
      cursor += 1
      return entries[cursor]?.text ?? null
    },
    reset(): void {
      ensureLoaded()
      cursor = entries.length
    },
    clear(): void {
      ensureLoaded()
      entries = []
      cursor = 0
      persist()
    },
    get size(): number {
      ensureLoaded()
      return entries.length
    },
  }
}

/** 建立按 context 隔离的历史集合；2D/3D/AI 各用一个 context。 */
export function createCommandHistoryStore(
  options: CommandHistoryStoreOptions = {},
): CommandHistoryStore {
  const histories = new Map<string, CommandHistory>()

  function history(context?: string): CommandHistory {
    const key = normaliseContext(context)
    const existing = histories.get(key)
    if (existing !== undefined) return existing
    const created = createCommandHistory({
      context: key,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.dedupe === undefined ? {} : { dedupe: options.dedupe }),
      ...(options.persistence === undefined ? {} : { persistence: options.persistence }),
      ...(options.now === undefined ? {} : { now: options.now }),
    })
    histories.set(key, created)
    return created
  }

  return {
    history,
    contexts(): readonly string[] {
      return [...histories.keys()]
    },
    clear(): void {
      for (const item of histories.values()) item.clear()
    },
  }
}
