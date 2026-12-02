/**
 * 命令注册表：注册/注销、别名、分组、可用性与禁用原因。
 *
 * 注册表是**纯数据结构**，不认识 DOM、执行器或领域状态：
 *  - id 大小写不敏感唯一；别名归一化为小写，且不能和任何命令 id 重名；
 *  - 重复 id、别名冲突、重复分组在注册时立即抛可操作的
 *    {@link CommandRegistrationError}，而不是让补全/执行阶段出现歧义；
 *  - 可用性支持静态布尔、对象、惰性函数；求值失败降级为“不可用 + 原因”，
 *    不把一次状态查询变成异常；
 *  - `list()` 返回带可用性快照的条目，顺序 = 分组顺序 → 命令顺序 → id，
 *    补全层再按匹配等级重排。
 *
 * 别名不跨插件共享：2D 的 `c` 和 3D 的 `c` 语义不同，各自建注册表即可；
 * 命令库不提供全局单例。
 */

import type {
  CommandAvailability,
  CommandAvailabilityInput,
  CommandDefinition,
} from './providers.ts'

/** 不可用但声明里没给原因时的兜底文案（必须可操作，不能是“出错了”）。 */
export const DEFAULT_DISABLED_REASON = '命令当前不可用。'

/** 分组声明；未声明的分组也能用，只是标签回退成 id、排在已声明分组之后。 */
export interface CommandGroup {
  readonly id: string
  readonly label: string
  readonly order?: number
}

/** 分组视图（声明 + 注册表里实际用到的分组）。 */
export interface CommandGroupView {
  readonly id: string
  readonly label: string
  /** 声明顺序；未声明为 null。 */
  readonly order: number | null
  /** 是否在注册表构造时显式声明。 */
  readonly declared: boolean
}

/** `list()` / `get()` / `resolve()` 返回的注册条目（可用性已求值）。 */
export interface CommandListEntry {
  readonly id: string
  readonly title: string
  readonly aliases: readonly string[]
  readonly group: string | null
  readonly groupLabel: string | null
  readonly order: number
  readonly description: string | null
  readonly keywords: readonly string[]
  readonly icon: string | null
  readonly available: boolean
  /** 可用时为 null；不可用时一定非空。 */
  readonly disabledReason: string | null
  readonly meta: Readonly<Record<string, unknown>>
  /** 注册顺序（补全稳定排序的最后一级）。 */
  readonly index: number
}

/** 一次 token 查找的结果。 */
export interface CommandLookup {
  readonly kind: 'found' | 'empty' | 'unknown'
  readonly command: CommandListEntry | null
  /** 是否通过别名命中（完整 id 命中为 false）。 */
  readonly viaAlias: boolean
}

export type CommandRegistrationErrorCode =
  | 'duplicate-id'
  | 'alias-conflict'
  | 'duplicate-group'
  | 'invalid-definition'

/** 注册冲突。`code` 用于测试与调用方分支，`message` 直接可展示。 */
export class CommandRegistrationError extends Error {
  readonly code: CommandRegistrationErrorCode
  /** 出问题的命令 id（分组错误时是分组 id）。 */
  readonly commandId: string
  /** 冲突方 id；无冲突方时为 null。 */
  readonly conflictId: string | null

  constructor(
    code: CommandRegistrationErrorCode,
    message: string,
    commandId: string,
    conflictId: string | null = null,
  ) {
    super(message)
    this.name = 'CommandRegistrationError'
    this.code = code
    this.commandId = commandId
    this.conflictId = conflictId
  }
}

/** {@link createCommandRegistry} 的参数。 */
export interface CommandRegistryOptions {
  readonly groups?: readonly CommandGroup[]
}

export interface CommandRegistry {
  /** 注册一条命令；重复 id / 别名冲突抛 `CommandRegistrationError`。 */
  register(definition: CommandDefinition): CommandListEntry
  /**
   * 批量注册。先整体校验再提交：任一条冲突时注册表保持调用前状态。
   * （单条 `register` 是立即生效的，分多次调用不保证回滚。）
   */
  registerAll(definitions: readonly CommandDefinition[]): readonly CommandListEntry[]
  /** 注销命令及其别名；返回是否真的删除了命令。 */
  unregister(id: string): boolean
  get(id: string): CommandListEntry | null
  /** 按完整 id 或别名查找（大小写不敏感、自动 trim）。 */
  resolve(token: string): CommandLookup
  /** 按分组/顺序排好序的全部命令，附带当前可用性。 */
  list(): readonly CommandListEntry[]
  /** 声明 + 实际使用的分组视图。 */
  groups(): readonly CommandGroupView[]
  /** 别名 → 命令 id（展示用原始 id）副本。 */
  aliasMap(): ReadonlyMap<string, string>
  readonly size: number
}

interface NormalisedGroup {
  readonly id: string
  readonly label: string
  readonly order: number | null
}

interface NormalisedCommand {
  readonly id: string
  readonly title: string
  readonly aliases: readonly string[]
  readonly group: string | null
  readonly order: number
  readonly description: string | null
  readonly keywords: readonly string[]
  readonly icon: string | null
  readonly availability: CommandAvailabilityInput | null
  readonly meta: Readonly<Record<string, unknown>>
}

interface RegisteredCommand {
  readonly definition: NormalisedCommand
  readonly index: number
}

function invalidDefinition(message: string, commandId = ''): CommandRegistrationError {
  return new CommandRegistrationError('invalid-definition', message, commandId)
}

function normaliseString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 把 `availability` 的各种合法/畸形形态归一成结果，永不抛出。 */
export function evaluateCommandAvailability(
  input: CommandAvailabilityInput | null | undefined,
): CommandAvailability {
  if (input === null || input === undefined) {
    return { available: true, reason: null }
  }
  if (typeof input === 'boolean') {
    return input
      ? { available: true, reason: null }
      : { available: false, reason: DEFAULT_DISABLED_REASON }
  }
  if (typeof input === 'function') {
    try {
      return normaliseAvailability(input())
    } catch (error) {
      const detail =
        error instanceof Error && error.message !== ''
          ? error.message
          : String(error)
      return {
        available: false,
        reason: `命令可用性检查失败：${detail}`,
      }
    }
  }
  return normaliseAvailability(input)
}

function normaliseAvailability(
  value: boolean | CommandAvailability,
): CommandAvailability {
  if (typeof value === 'boolean') {
    return value
      ? { available: true, reason: null }
      : { available: false, reason: DEFAULT_DISABLED_REASON }
  }
  if (value === null || typeof value !== 'object') {
    return {
      available: false,
      reason: '命令可用性声明无效：需要布尔值或 { available, reason }。',
    }
  }
  const reason = normaliseString(value.reason)
  if (value.available === true) return { available: true, reason: null }
  return {
    available: false,
    reason: reason === '' ? DEFAULT_DISABLED_REASON : reason,
  }
}

function normaliseDefinition(definition: CommandDefinition): NormalisedCommand {
  if (definition === null || typeof definition !== 'object') {
    throw invalidDefinition('命令定义必须是对象。')
  }

  const id = normaliseString(definition.id)
  if (id === '') {
    throw invalidDefinition('命令 id 不能为空；请使用稳定、可输入的点分 id（如 cad3d.geo.line）。')
  }
  if (/\s/u.test(id)) {
    throw invalidDefinition(`命令 id「${id}」不能包含空白：命令行按空白切 token。`, id)
  }

  const title = normaliseString(definition.title)
  if (title === '') {
    throw invalidDefinition(`命令「${id}」缺少 title；补全/帮助需要可读标题。`, id)
  }

  const lowerId = id.toLowerCase()
  const aliasSet = new Set<string>()
  if (definition.aliases !== undefined) {
    if (!Array.isArray(definition.aliases)) {
      throw invalidDefinition(`命令「${id}」的 aliases 必须是字符串数组。`, id)
    }
    for (const rawAlias of definition.aliases) {
      if (typeof rawAlias !== 'string') {
        throw invalidDefinition(`命令「${id}」的 aliases 含非字符串项。`, id)
      }
      const alias = rawAlias.trim().toLowerCase()
      if (alias === '') continue
      if (/\s/u.test(alias)) {
        throw invalidDefinition(
          `命令「${id}」的别名「${alias}」不能包含空白：别名必须能作为一个 token 输入。`,
          id,
        )
      }
      // 别名等于自己的 id 是冗余而非冲突，直接忽略。
      if (alias === lowerId) continue
      aliasSet.add(alias)
    }
  }

  const group = normaliseString(definition.group)
  const order =
    typeof definition.order === 'number' && Number.isFinite(definition.order)
      ? definition.order
      : 0
  const description = normaliseString(definition.description)
  const icon = normaliseString(definition.icon)

  const keywordSet = new Set<string>()
  if (definition.keywords !== undefined) {
    if (!Array.isArray(definition.keywords)) {
      throw invalidDefinition(`命令「${id}」的 keywords 必须是字符串数组。`, id)
    }
    for (const rawKeyword of definition.keywords) {
      if (typeof rawKeyword !== 'string') continue
      const keyword = rawKeyword.trim()
      if (keyword !== '') keywordSet.add(keyword)
    }
  }

  const meta =
    definition.meta !== null &&
    typeof definition.meta === 'object' &&
    !Array.isArray(definition.meta)
      ? Object.freeze({ ...definition.meta })
      : Object.freeze({})

  return {
    id,
    title,
    aliases: Object.freeze([...aliasSet]),
    group: group === '' ? null : group,
    order,
    description: description === '' ? null : description,
    keywords: Object.freeze([...keywordSet]),
    icon: icon === '' ? null : icon,
    availability: definition.availability ?? null,
    meta,
  }
}

function normaliseGroup(group: CommandGroup): NormalisedGroup {
  if (group === null || typeof group !== 'object') {
    throw invalidDefinition('命令分组必须是对象。')
  }
  const id = normaliseString(group.id)
  if (id === '') throw invalidDefinition('命令分组 id 不能为空。')
  const label = normaliseString(group.label)
  const order =
    typeof group.order === 'number' && Number.isFinite(group.order)
      ? group.order
      : null
  return { id, label: label === '' ? id : label, order }
}

function groupSortValue(entry: CommandListEntry, groups: Map<string, NormalisedGroup>): {
  readonly rank: number
  readonly order: number
  readonly id: string
} {
  if (entry.group === null) return { rank: 1, order: 0, id: '' }
  const group = groups.get(entry.group)
  if (group === undefined) return { rank: 2, order: 0, id: entry.group }
  return { rank: 0, order: group.order ?? 1_000_000, id: group.id }
}

function compareEntries(
  left: CommandListEntry,
  right: CommandListEntry,
  groups: Map<string, NormalisedGroup>,
): number {
  const leftGroup = groupSortValue(left, groups)
  const rightGroup = groupSortValue(right, groups)
  if (leftGroup.rank !== rightGroup.rank) return leftGroup.rank - rightGroup.rank
  if (leftGroup.order !== rightGroup.order) return leftGroup.order - rightGroup.order
  if (leftGroup.id !== rightGroup.id) return leftGroup.id < rightGroup.id ? -1 : 1
  if (left.order !== right.order) return left.order - right.order
  if (left.id !== right.id) return left.id < right.id ? -1 : 1
  return left.index - right.index
}

function compareGroups(left: CommandGroupView, right: CommandGroupView): number {
  if (left.declared !== right.declared) return left.declared ? -1 : 1
  const leftOrder = left.order ?? Number.POSITIVE_INFINITY
  const rightOrder = right.order ?? Number.POSITIVE_INFINITY
  if (leftOrder !== rightOrder) return leftOrder - rightOrder
  if (left.id !== right.id) return left.id < right.id ? -1 : 1
  return 0
}

/**
 * 建立命令注册表。
 *
 * 分组声明只影响排序与标签，不限制命令必须属于某个分组；未声明的分组
 * 自动出现，`label` 回退为 id。注册表不持有全局状态，可因 provider/工作区
 * 不同而各建一份。
 */
export function createCommandRegistry(
  options: CommandRegistryOptions = {},
): CommandRegistry {
  const byId = new Map<string, RegisteredCommand>()
  const byAlias = new Map<string, string>()
  const groups = new Map<string, NormalisedGroup>()
  let nextIndex = 0

  if (options.groups !== undefined) {
    if (!Array.isArray(options.groups)) {
      throw invalidDefinition('groups 必须是分组数组。')
    }
    for (const group of options.groups) {
      const normalised = normaliseGroup(group)
      if (groups.has(normalised.id)) {
        throw new CommandRegistrationError(
          'duplicate-group',
          `命令分组「${normalised.id}」重复声明；一个分组只能声明一次。`,
          normalised.id,
        )
      }
      groups.set(normalised.id, normalised)
    }
  }

  function toEntry(registered: RegisteredCommand): CommandListEntry {
    const definition = registered.definition
    const availability = evaluateCommandAvailability(definition.availability)
    const group = definition.group === null ? undefined : groups.get(definition.group)
    // 服务层可以用 `options.groups` 声明共享分组标签；provider 自己的分组
    // （通常按插件隔离）也可以在 `meta.groupLabel` 里给展示名。注册表只把它
    // 当作展示回退，不影响分组 id/排序/冲突规则。
    const metaGroupLabel = normaliseString(definition.meta['groupLabel'])
    return {
      id: definition.id,
      title: definition.title,
      aliases: definition.aliases,
      group: definition.group,
      groupLabel: group?.label ?? (metaGroupLabel === '' ? null : metaGroupLabel),
      order: definition.order,
      description: definition.description,
      keywords: definition.keywords,
      icon: definition.icon,
      available: availability.available,
      disabledReason: availability.reason,
      meta: definition.meta,
      index: registered.index,
    }
  }

  function assertCanRegister(
    definition: NormalisedCommand,
    stagedIds: ReadonlySet<string>,
    stagedAliases: ReadonlyMap<string, string>,
  ): void {
    const lowerId = definition.id.toLowerCase()
    const existingId = byId.get(lowerId)
    if (existingId !== undefined) {
      throw new CommandRegistrationError(
        'duplicate-id',
        `命令 id「${definition.id}」已被「${existingId.definition.id}」占用；请换一个 id 或先注销旧命令。`,
        definition.id,
        existingId.definition.id,
      )
    }
    if (stagedIds.has(lowerId)) {
      throw new CommandRegistrationError(
        'duplicate-id',
        `批量注册里命令 id「${definition.id}」出现了两次；id 必须唯一。`,
        definition.id,
        definition.id,
      )
    }

    const aliasOwner = byAlias.get(lowerId)
    if (aliasOwner !== undefined) {
      const owner = byId.get(aliasOwner)
      throw new CommandRegistrationError(
        'alias-conflict',
        `命令 id「${definition.id}」与「${owner?.definition.id ?? aliasOwner}」的别名重名；命令 id 不能和别名相同。`,
        definition.id,
        owner?.definition.id ?? aliasOwner,
      )
    }
    const stagedAliasOwner = stagedAliases.get(lowerId)
    if (stagedAliasOwner !== undefined) {
      throw new CommandRegistrationError(
        'alias-conflict',
        `命令 id「${definition.id}」与本批次另一条命令的别名重名。`,
        definition.id,
        stagedAliasOwner,
      )
    }

    for (const alias of definition.aliases) {
      const ownerId = byAlias.get(alias)
      if (ownerId !== undefined && ownerId !== lowerId) {
        const owner = byId.get(ownerId)
        throw new CommandRegistrationError(
          'alias-conflict',
          `别名「${alias}」已被「${owner?.definition.id ?? ownerId}」占用；别名必须全局唯一。`,
          definition.id,
          owner?.definition.id ?? ownerId,
        )
      }
      const idOwner = byId.get(alias)
      if (idOwner !== undefined && idOwner.definition.id.toLowerCase() !== lowerId) {
        throw new CommandRegistrationError(
          'alias-conflict',
          `别名「${alias}」与命令 id「${idOwner.definition.id}」重名；请换一个别名。`,
          definition.id,
          idOwner.definition.id,
        )
      }
      const stagedIdOwner = stagedIds.has(alias) ? definition.id : undefined
      if (stagedIdOwner !== undefined && alias !== lowerId) {
        throw new CommandRegistrationError(
          'alias-conflict',
          `别名「${alias}」与本批次另一条命令的 id 重名；请换一个别名。`,
          definition.id,
          alias,
        )
      }
      const stagedOwner = stagedAliases.get(alias)
      if (stagedOwner !== undefined) {
        throw new CommandRegistrationError(
          'alias-conflict',
          `别名「${alias}」与本批次另一条命令的别名重名；请换一个别名。`,
          definition.id,
          stagedOwner,
        )
      }
    }
  }

  function commit(definition: NormalisedCommand): RegisteredCommand {
    const lowerId = definition.id.toLowerCase()
    const registered: RegisteredCommand = {
      definition,
      index: nextIndex,
    }
    nextIndex += 1
    byId.set(lowerId, registered)
    for (const alias of definition.aliases) byAlias.set(alias, lowerId)
    return registered
  }

  function register(definition: CommandDefinition): CommandListEntry {
    const normalised = normaliseDefinition(definition)
    assertCanRegister(normalised, new Set(), new Map())
    return toEntry(commit(normalised))
  }

  function registerAll(
    definitions: readonly CommandDefinition[],
  ): readonly CommandListEntry[] {
    if (!Array.isArray(definitions)) {
      throw invalidDefinition('registerAll 需要命令数组。')
    }
    const normalised = definitions.map(normaliseDefinition)
    const stagedIds = new Set<string>()
    const stagedAliases = new Map<string, string>()
    for (const definition of normalised) {
      assertCanRegister(definition, stagedIds, stagedAliases)
      stagedIds.add(definition.id.toLowerCase())
      for (const alias of definition.aliases) {
        stagedAliases.set(alias, definition.id)
      }
    }
    return normalised.map((definition) => toEntry(commit(definition)))
  }

  function unregister(id: string): boolean {
    const lowerId = normaliseString(id).toLowerCase()
    if (lowerId === '') return false
    const registered = byId.get(lowerId)
    if (registered === undefined) return false
    byId.delete(lowerId)
    for (const alias of registered.definition.aliases) {
      if (byAlias.get(alias) === lowerId) byAlias.delete(alias)
    }
    return true
  }

  function get(id: string): CommandListEntry | null {
    const lowerId = normaliseString(id).toLowerCase()
    if (lowerId === '') return null
    const registered = byId.get(lowerId)
    return registered === undefined ? null : toEntry(registered)
  }

  function resolve(token: string): CommandLookup {
    const raw = normaliseString(token)
    if (raw === '') return { kind: 'empty', command: null, viaAlias: false }
    const lower = raw.toLowerCase()
    const registered = byId.get(lower)
    if (registered !== undefined) {
      return { kind: 'found', command: toEntry(registered), viaAlias: false }
    }
    const owner = byAlias.get(lower)
    if (owner !== undefined) {
      const aliased = byId.get(owner)
      if (aliased !== undefined) {
        return { kind: 'found', command: toEntry(aliased), viaAlias: true }
      }
    }
    return { kind: 'unknown', command: null, viaAlias: false }
  }

  function list(): readonly CommandListEntry[] {
    const entries = [...byId.values()].map(toEntry)
    entries.sort((left, right) => compareEntries(left, right, groups))
    return entries
  }

  function groupViews(): readonly CommandGroupView[] {
    const views = new Map<string, CommandGroupView>()
    for (const group of groups.values()) {
      views.set(group.id, {
        id: group.id,
        label: group.label,
        order: group.order,
        declared: true,
      })
    }
    for (const registered of byId.values()) {
      const group = registered.definition.group
      if (group === null || views.has(group)) continue
      views.set(group, {
        id: group,
        label: group,
        order: null,
        declared: false,
      })
    }
    return [...views.values()].sort(compareGroups)
  }

  function aliasMap(): ReadonlyMap<string, string> {
    const map = new Map<string, string>()
    for (const [alias, owner] of byAlias) {
      const registered = byId.get(owner)
      if (registered !== undefined) map.set(alias, registered.definition.id)
    }
    return map
  }

  return {
    register,
    registerAll,
    unregister,
    get,
    resolve,
    list,
    groups: groupViews,
    aliasMap,
    get size(): number {
      return byId.size
    },
  }
}
