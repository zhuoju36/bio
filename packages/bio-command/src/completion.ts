/**
 * 补全：前缀/别名/id/标题/关键词匹配 + 稳定排序 + 富候选。
 *
 * 只读注册表，不执行、不碰 DOM。输出形状刻意对齐 `bio-ui` 的
 * `CommandCandidate`（`value/label/title/aliases/id/kind/detail/icon`），
 * 薄插件/3D 适配层可以直接把它交给 `CommandDock`，不需要再映射一遍。
 *
 * 排序等级与 3D 现状一致：精确（别名 < id < 标题）→ 前缀（别名 < id <
 * 标题 < 关键词）→ 包含。同级先看有没有别名，再按注册表的稳定顺序；这样
 * `cp` 不会因为注册表里恰好有更长的 id 被挤下去，结果也不会随 Map 顺序漂移。
 */

import type { CommandListEntry, CommandRegistry } from './registry.ts'

/** 自动补全默认上限：再多会把画布挡掉半屏。 */
export const COMMAND_COMPLETION_LIMIT = 8

/** `?` 帮助列表的上限；只是防极端注册表，不是产品限制。 */
export const COMMAND_COMPLETION_ALL_LIMIT = 500

/** 一条补全候选（富候选）。 */
export interface CommandCompletionItem {
  /** 选中后回填输入框的稳定值（最短匹配别名/命令 id）。 */
  readonly value: string
  /** 富候选主标签；与 `value` 相同，便于直接交给 CommandDock。 */
  readonly label: string
  readonly title: string
  readonly aliases: readonly string[]
  readonly id: string
  readonly group: string | null
  /** 默认 `command`；命令定义可用 `meta.kind` 覆盖。 */
  readonly kind: string
  readonly detail: string | null
  readonly icon: string | null
  /** 越小越靠前。 */
  readonly score: number
  readonly available: boolean
  readonly disabledReason: string | null
}

export interface CommandCompletionOptions {
  /** 空查询时返回全量（`?` 帮助用）；默认 false（空输入不弹下拉）。 */
  readonly all?: boolean
  /** 返回条数上限；缺省 8（`all` 时 500）。 */
  readonly limit?: number
  /** 只返回可用命令；默认 false（不可用命令带原因照常列出）。 */
  readonly availableOnly?: boolean
}

function normaliseQuery(query: unknown): string {
  return typeof query === 'string' ? query.trim().toLowerCase() : ''
}

function shortest(values: readonly string[]): string | null {
  let best: string | null = null
  for (const value of values) {
    if (best === null || value.length < best.length || (value.length === best.length && value < best)) {
      best = value
    }
  }
  return best
}

/**
 * 回填值：优先以输入开头的最短别名，其次以输入开头的命令 id，再最短别名，
 * 最后命令 id。
 *
 * 为什么不是永远用最短别名：用户明确在敲命令 id 时（`cad3d.geo.poi`），
 * 回填 `p` 会把已经输入的前缀吃掉；所以 id 命中时保留 id。
 */
export function completionValue(entry: CommandListEntry, query: unknown): string {
  const needle = normaliseQuery(query)
  const aliases = entry.aliases
  const matchingAliases = aliases.filter((alias) =>
    alias.toLowerCase().startsWith(needle),
  )
  const matching = shortest(matchingAliases)
  if (matching !== null) return matching
  if (needle !== '' && entry.id.toLowerCase().startsWith(needle)) return entry.id
  const fallback = shortest(aliases)
  return fallback ?? entry.id
}

/**
 * 单条命令的匹配等级；`Infinity` 表示不匹配。
 *
 * 等级是决策点（测试会钉住）：同样输入下越精确越靠前，别名优先于 id，
 * 标题/关键词只作为兜底，避免中文标题把短名顶掉。
 */
export function completionScore(entry: CommandListEntry, query: unknown): number {
  const needle = normaliseQuery(query)
  if (needle === '') return 0

  const lowerId = entry.id.toLowerCase()
  const lowerTitle = entry.title.toLowerCase()
  let best = Number.POSITIVE_INFINITY

  for (const alias of entry.aliases) {
    const lowerAlias = alias.toLowerCase()
    if (lowerAlias === needle) return 0
    if (lowerAlias.startsWith(needle)) best = Math.min(best, 3)
    else if (lowerAlias.includes(needle)) best = Math.min(best, 7)
  }

  if (lowerId === needle) best = Math.min(best, 1)
  else if (lowerId.startsWith(needle)) best = Math.min(best, 4)
  else if (lowerId.includes(needle)) best = Math.min(best, 8)

  if (lowerTitle === needle) best = Math.min(best, 2)
  else if (lowerTitle.startsWith(needle)) best = Math.min(best, 5)
  else if (lowerTitle.includes(needle)) best = Math.min(best, 9)

  for (const keyword of entry.keywords) {
    const lowerKeyword = keyword.toLowerCase()
    if (lowerKeyword === needle) best = Math.min(best, 2)
    else if (lowerKeyword.startsWith(needle)) best = Math.min(best, 6)
    else if (lowerKeyword.includes(needle)) best = Math.min(best, 10)
  }

  return best
}

function completionKind(entry: CommandListEntry): string {
  const kind = entry.meta['kind']
  return typeof kind === 'string' && kind.trim() !== '' ? kind : 'command'
}

function normaliseLimit(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  return fallback
}

interface RankedRow {
  readonly entry: CommandListEntry
  readonly score: number
  readonly value: string
  /** 在 `registry.list()` 中的位置：稳定排序的最后一级。 */
  readonly position: number
}

/**
 * 计算补全候选。
 *
 * 输入含空白时返回空数组（已经在写选项，不该再弹命令列表）；空输入默认
 * 返回空，`all: true` 才返回全量。不可用命令默认仍列出并带原因，由展示层
 * 决定置灰；`availableOnly` 可只在可执行时过滤。
 *
 * 宿主若有多个 provider 共用一个注册表（例如 2D/3D profile 组合），应先按
 * provider 筛出条目再调 {@link completeCommandEntries}，避免把别的 provider
 * 的命令补进当前命令坞。
 */
export function completeCommands(
  registry: CommandRegistry,
  query: string,
  options: CommandCompletionOptions = {},
): readonly CommandCompletionItem[] {
  return completeCommandEntries(registry.list(), query, options)
}

/**
 * 与 {@link completeCommands} 相同，但直接接收条目数组。
 *
 * 这是宿主的 per-provider 补全入口：条目通常来自 `registry.list()` 的过滤结果，
 * 排序/回填规则与全局补全完全一致（不会为某个 provider 复制一份打分逻辑）。
 */
export function completeCommandEntries(
  entries: readonly CommandListEntry[],
  query: string,
  options: CommandCompletionOptions = {},
): readonly CommandCompletionItem[] {
  const raw = typeof query === 'string' ? query : ''
  if (/\s/u.test(raw)) return []

  const needle = raw.trim().toLowerCase()
  const all = options.all === true
  if (needle === '' && !all) return []

  const limit = normaliseLimit(
    options.limit,
    all ? COMMAND_COMPLETION_ALL_LIMIT : COMMAND_COMPLETION_LIMIT,
  )
  const availableOnly = options.availableOnly === true
  const rows: RankedRow[] = []

  const catalog = Array.isArray(entries) ? entries : []
  for (let position = 0; position < catalog.length; position += 1) {
    const entry = catalog[position]
    if (entry === undefined) continue
    if (availableOnly && !entry.available) continue
    const score = needle === '' ? 0 : completionScore(entry, needle)
    if (!Number.isFinite(score)) continue
    rows.push({ entry, score, value: completionValue(entry, needle), position })
  }

  rows.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score
    // `?` 帮助（空 needle）保持 list() 的分组/顺序，方便与功能区命令表对照。
    if (needle === '') return left.position - right.position
    const leftAliasRank = left.entry.aliases.length > 0 ? 0 : 1
    const rightAliasRank = right.entry.aliases.length > 0 ? 0 : 1
    if (leftAliasRank !== rightAliasRank) return leftAliasRank - rightAliasRank
    if (left.position !== right.position) return left.position - right.position
    if (left.entry.id !== right.entry.id) {
      return left.entry.id < right.entry.id ? -1 : 1
    }
    return 0
  })

  return rows.slice(0, limit).map((row) => ({
    value: row.value,
    label: row.value,
    title: row.entry.title,
    aliases: row.entry.aliases,
    id: row.entry.id,
    group: row.entry.group,
    kind: completionKind(row.entry),
    detail: row.entry.description,
    icon: row.entry.icon,
    score: row.score,
    available: row.entry.available,
    disabledReason: row.entry.disabledReason,
  }))
}
