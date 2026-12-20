import type { BioConfigSchema, ConfigDescribe } from '@building-in-one/bio-core'

import type { Json } from './json.ts'
import type {
  SettingsApply,
  SettingsEntryView,
  SettingsPathOp,
  SettingsService,
  SettingsSource,
  SettingsSourceEntry,
  SettingsStore,
} from './types.ts'
import { SettingsConflictError } from './types.ts'

/** 是否普通对象。 */
function isPlainObject(value: unknown): value is Record<string, Json> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

/** 深合并：普通对象递归，其余（含数组）整体替换。 */
export function mergeLayers(under: unknown, over: unknown): unknown {
  if (!isPlainObject(under) || !isPlainObject(over)) return over
  const merged: Record<string, Json> = { ...under }
  for (const [key, value] of Object.entries(over)) {
    merged[key] = Object.hasOwn(merged, key) ? (mergeLayers(merged[key], value) as Json) : value
  }
  return merged
}

/** 只保留 JSON 能无损往返的值；遇到其它类型显式报错。 */
export function toJson(value: unknown, path = '$'): Json {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`设置 ${path} 是非有限数值`)
    return value
  }
  if (Array.isArray(value)) return value.map((entry, index) => toJson(entry, `${path}[${index}]`))
  if (isPlainObject(value)) {
    const out: Record<string, Json> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue
      out[key] = toJson(entry, `${path}.${key}`)
    }
    return out
  }
  const name = (value as { constructor?: { name?: string } }).constructor?.name ?? typeof value
  throw new TypeError(`设置 ${path} 含有 JSON 无法无损表示的值（${name}）`)
}

/** 应用一处路径编辑，返回新的节。 */
function applyPathOp(
  section: Record<string, Json>,
  op: SettingsPathOp,
): Record<string, Json> {
  const edit = (input: unknown, path: readonly string[]): Json | undefined => {
    const [head, ...rest] = path
    if (head === undefined) return op.op === 'set' ? op.value : undefined

    if (Array.isArray(input)) {
      const index = /^(0|[1-9][0-9]*)$/.test(head) ? Number(head) : -1
      if (index < 0 || index > input.length) {
        throw new TypeError(`数组下标 "${head}" 越界`)
      }
      const next = [...input]
      if (rest.length === 0 && op.op === 'set') next[index] = op.value
      else if (rest.length === 0) next.splice(index, 1)
      else next[index] = edit(input[index], rest) ?? null
      return next
    }

    const source = isPlainObject(input) ? input : {}
    const child = edit(Object.hasOwn(source, head) ? source[head] : undefined, rest)
    const next: Record<string, Json> = { ...source }
    if (child === undefined) delete next[head]
    else next[head] = child
    return next
  }

  const result = edit(section, op.path)
  if (!isPlainObject(result)) throw new TypeError('设置根必须是普通对象')
  return result
}

/** 由 schema、基线、用户层合成有效值。 */
function resolveValue(
  entry: SettingsSourceEntry,
  user: Record<string, Json> | undefined,
): {
  value: Record<string, Json>
  base?: Record<string, Json>
} {
  const schema = entry.schema as BioConfigSchema
  let merged: unknown = schema.defaults()
  if (entry.base !== undefined) merged = mergeLayers(merged, entry.base)
  if (user !== undefined) merged = mergeLayers(merged, user)

  const result = schema['~standard'].validate(merged)
  if (result.issues !== undefined) {
    const detail = result.issues.map((issue) => issue.message).join('；')
    throw new Error(`设置 ${entry.ns} 的取值不合法：${detail}`)
  }
  return {
    value: result.value as Record<string, Json>,
    ...(entry.base !== undefined ? { base: toJson(entry.base) as Record<string, Json> } : {}),
  }
}

/** 修订号：基线或用户层一变就变。 */
function revisionOf(entry: SettingsSourceEntry, user: Record<string, Json> | undefined): number {
  const raw = JSON.stringify({ base: entry.base ?? null, user: user ?? null })
  // FNV-1a，够区分不同的整节内容；不需要密码学强度
  let hash = 0x811c9dc5
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** schema 里声明为敏感（`secret: true`）的字符串字段名。 */
function secretKeysOf(described: ConfigDescribe): readonly string[] {
  return described.fields
    .filter(({ field }) => field.kind === 'string' && field.secret === true)
    .map(({ key }) => key)
}

/**
 * 抹掉一层里的敏感字段**值**，但保留"键是否存在"。
 *
 * 保留键是刻意的：设置页用 `user` 的键集合标"已被覆盖"。
 * 抹成空串而不是删键，既不让明文出服务端，也不丢失覆盖标记。
 * 空串语义与"未填"一致（插件按服务商回退到环境变量），不会改变行为。
 */
function maskSecretValues(
  layer: Record<string, Json>,
  keys: readonly string[],
): Record<string, Json> {
  if (keys.length === 0) return layer
  const masked: Record<string, Json> = { ...layer }
  for (const key of keys) {
    if (Object.hasOwn(masked, key)) masked[key] = ''
  }
  return masked
}

/** 创建设置服务的选项。 */
export interface CreateSettingsOptions {
  readonly source: SettingsSource
  readonly store: SettingsStore
  /** 写入后让改动生效（通常走 loader 热更新）。省略则只持久化。 */
  readonly apply?: SettingsApply
}

/**
 * 创建设置服务。
 *
 * 写入路径固定为：**只改用户层 → 持久化 → 通知生效**。
 * profile 基线与 schema 默认值永远不被写坏，
 * 因此"恢复默认"就是清空用户层，不需要保存任何快照。
 */
export function createSettingsService(options: CreateSettingsOptions): SettingsService {
  const { source, store, apply } = options

  /** 每个 ns 最近一次读到的修订号，用于拒绝过期写入。 */
  const revisions = new Map<string, number>()

  const findEntry = (ns: string): SettingsSourceEntry => {
    const entry = source.entries().find((candidate) => candidate.ns === ns)
    if (entry === undefined) throw new Error(`没有可配置的命名空间 "${ns}"`)
    if (entry.schema === undefined) throw new Error(`命名空间 "${ns}" 的插件没有声明 Config schema`)
    return entry
  }

  const view = async (entry: SettingsSourceEntry): Promise<SettingsEntryView> => {
    const user = await store.read(entry.ns)
    const { value, base } = resolveValue(entry, user)
    const revision = revisionOf(entry, user)
    revisions.set(entry.ns, revision)
    const described = (entry.schema as BioConfigSchema).describe()
    // 明文只留在服务端：回给浏览器之前先把 secret 字段抹掉，
    // 但保留"是否已配置"（secrets）与覆盖标记（user 的键集合）。
    const secretKeys = secretKeysOf(described)
    const secrets: Record<string, boolean> = {}
    for (const key of secretKeys) {
      const current = value[key]
      secrets[key] = typeof current === 'string' && current !== ''
    }
    return {
      ns: entry.ns,
      label: entry.label ?? described.label ?? entry.ns,
      ...(entry.description ?? described.description
        ? { description: entry.description ?? described.description }
        : {}),
      schema: described,
      value: maskSecretValues(value, secretKeys),
      ...(secretKeys.length > 0 ? { secrets } : {}),
      ...(base !== undefined ? { base: maskSecretValues(base, secretKeys) } : {}),
      ...(user !== undefined
        ? { user: maskSecretValues(toJson(user) as Record<string, Json>, secretKeys) }
        : {}),
      revision,
      applies: 'live',
    }
  }

  const locks = new Map<string, Promise<void>>()

  const withNamespaceLock = async <T>(ns: string, task: () => Promise<T>): Promise<T> => {
    const previous = locks.get(ns) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => current)
    locks.set(ns, chained)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (locks.get(ns) === chained) locks.delete(ns)
    }
  }

  const write = async (
    ns: string,
    change: (user: Record<string, Json>) => Record<string, Json>,
    expected?: number,
  ): Promise<void> =>
    withNamespaceLock(ns, async () => {
      const entry = findEntry(ns)
      const previousStored = await store.read(ns)
      const current = previousStored ?? {}
      const currentRevision = revisionOf(entry, previousStored)

      if (expected !== undefined && expected !== currentRevision) {
        throw new SettingsConflictError(ns, expected, currentRevision)
      }

      const next = toJson(change(current)) as Record<string, Json>

      // **先校验，再落盘。** 顺序反过来会让非法配置留在磁盘上，
      // 下次启动时插件带着坏配置起来——而用户以为那次修改被拒绝了。
      const { value } = resolveValue(entry, next)

      await store.write(ns, next)

      if (apply !== undefined) {
        try {
          await apply(ns, value)
        } catch (error) {
          // apply 失败时回滚磁盘，防止内存运行态与磁盘持久化分叉。
          if (previousStored === undefined) {
            await store.remove(ns).catch(() => {})
          } else {
            await store.write(ns, previousStored).catch(() => {})
          }
          throw error
        }
      }
    })

  return {
    /**
     * 启动时把磁盘上的用户层并回运行时。`describe()` 之后才会按需求值，
     * 但服务重启时插件先以 profile 基线构造；不跑这一步，设置页看到的
     * provider / API Key / contextWindow 不会真正进入插件，直到用户再保存一次。
     */
    async applyAll() {
      if (apply === undefined) return
      const failures: string[] = []
      for (const entry of source.entries()) {
        if (entry.schema === undefined) continue
        const user = await store.read(entry.ns)
        if (user === undefined || Object.keys(user).length === 0) continue
        try {
          const { value } = resolveValue(entry, user)
          await apply(entry.ns, value)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          failures.push(`${entry.ns}: ${message}`)
        }
      }
      if (failures.length > 0) {
        throw new Error(`应用已保存设置失败：${failures.join('；')}`)
      }
    },

    async describe() {
      const entries = source
        .entries()
        .filter((entry): entry is SettingsSourceEntry & { schema: BioConfigSchema } =>
          entry.schema !== undefined,
        )
      const views = await Promise.all(entries.map((entry) => view(entry)))
      return views.sort((a, b) => a.label.localeCompare(b.label))
    },

    async update(ns, patch, expectedRevision) {
      await write(
        ns,
        (current) => mergeLayers(current, patch) as Record<string, Json>,
        expectedRevision,
      )
    },

    async mutate(ns, ops, expectedRevision) {
      await write(
        ns,
        (current) => ops.reduce((section, op) => applyPathOp(section, op), current),
        expectedRevision,
      )
    },

    async reset(ns) {
      findEntry(ns)
      await store.remove(ns)
      revisions.delete(ns)
      if (apply !== undefined) {
        const entry = findEntry(ns)
        const { value } = resolveValue(entry, undefined)
        await apply(ns, value)
      }
    },
  }
}

/** 内存存储（测试与演示用）。 */
export function createMemoryStore(
  initial: Record<string, Record<string, Json>> = {},
): SettingsStore & { snapshot(): Record<string, Record<string, Json>> } {
  const data = new Map(Object.entries(initial).map(([ns, value]) => [ns, { ...value }]))
  return {
    async read(ns) {
      const value = data.get(ns)
      return value === undefined ? undefined : { ...value }
    },
    async write(ns, value) {
      data.set(ns, { ...value })
    },
    async remove(ns) {
      data.delete(ns)
    },
    snapshot() {
      return Object.fromEntries([...data].map(([ns, value]) => [ns, { ...value }]))
    },
  }
}
