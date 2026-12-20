import type { BioConfigSchema, ConfigDescribe } from '@building-in-one/bio-core'
import type { Json } from './json.ts'

/**
 * 设置服务的契约。
 *
 * 定位见 [ADR-0013](../../../docs/adr/0013-settings-from-config-schema.md)：
 * **设置页从插件声明的 `Config` schema 派生，插件不写界面代码。**
 *
 * 三层合并：
 *
 * ```
 * schema default  →  profile 前面层给的 config  →  用户层（持久化）
 * ```
 *
 * 写入只写**用户层**——这是关键：设置页拿到的是可能不完整的视图
 * （将来还会有脱敏的密钥），直接整节覆盖会静默吃掉看不到的字段。
 */

/** 一处路径编辑。 */
export type SettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: Json }
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** 一条设置页视图。 */
export interface SettingsEntryView {
  /** 命名空间（即插件 id）。 */
  readonly ns: string
  /** 设置页标题。 */
  readonly label: string
  readonly description?: string
  /** 表单描述（来自 `defineConfig().describe()`），JSON 安全，可直接发给浏览器。 */
  readonly schema: ConfigDescribe
  /** 三层合并并校验后的**有效值**。 */
  readonly value: Record<string, Json>
  /**
   * 敏感字段是否已配置（键 = 字段名，值 = 有效值是否非空）。
   *
   * 声明了 `secret: true` 的字段**不会**把明文放进 `value` / `base` / `user`：
   * 浏览器只拿得到"配没配"这个事实，拿不到真值。只有这里出现键名时才有意义。
   */
  readonly secrets?: Readonly<Record<string, boolean>>
  /** 组合基线（profile 前面层给的）。 */
  readonly base?: Record<string, Json>
  /**
   * 用户层覆盖。
   *
   * **键是否存在就是"被用户覆盖过"**——不需要额外存 diff 状态。
   */
  readonly user?: Record<string, Json>
  /**
   * 单调递增的修订号。写回时带上 `expectedRevision`，
   * 过期编辑器会被拒绝而不是静默覆盖别人的修改。
   */
  readonly revision: number
  /** 何时生效。`live` = 热改不重启。 */
  readonly applies: 'live'
}

/** 设置源的每一条。 */
export interface SettingsSourceEntry {
  readonly ns: string
  /** 插件类上的 `static Config`。没有 schema 的插件不出现在设置页。 */
  readonly schema?: BioConfigSchema
  /** profile 层给这个插件的 config。 */
  readonly base?: Readonly<Record<string, Json>>
  /** 设置页标题，缺省用插件 id。 */
  readonly label?: string
  readonly description?: string
}

/**
 * 设置来源。
 *
 * 由宿主提供（从已装配的插件与 profile 读），
 * 这样设置服务本身不依赖 cordis / loader——换运行时不用改这里。
 */
export interface SettingsSource {
  entries(): readonly SettingsSourceEntry[]
}

/** 用户层的持久化。 */
export interface SettingsStore {
  read(ns: string): Promise<Record<string, Json> | undefined>
  write(ns: string, value: Record<string, Json>): Promise<void>
  remove(ns: string): Promise<void>
}

/** 写入后如何让改动生效。 */
export type SettingsApply = (
  ns: string,
  config: Record<string, Json>,
) => Promise<void>

/** 写冲突：设置页读到之后别人改过了。 */
export class SettingsConflictError extends Error {
  readonly code = 'SETTINGS_CONFLICT'
  readonly ns: string
  readonly expected: number
  readonly actual: number

  constructor(ns: string, expected: number, actual: number) {
    super(
      `设置 "${ns}" 自读取后已变更（期望修订 ${expected}，实际 ${actual}）。` +
        `请刷新后重试，不要覆盖别人的修改。`,
    )
    this.name = 'SettingsConflictError'
    this.ns = ns
    this.expected = expected
    this.actual = actual
  }
}

/** 设置服务。 */
export interface SettingsService {
  /** 全部可配置命名空间的视图（按 label 排序）。 */
  describe(): Promise<readonly SettingsEntryView[]>
  /** 深合并补丁到用户层。 */
  update(
    ns: string,
    patch: Readonly<Record<string, Json>>,
    expectedRevision?: number,
  ): Promise<void>
  /** 按路径编辑用户层，不必复述整节。 */
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
  /** 清空用户层，回到 profile 基线 + 默认值。 */
  reset(ns: string): Promise<void>
  /**
   * 把已持久化的用户设置应用到运行时（服务启动时调用）。
   *
   * 与 `describe()` 的区别：这里传入的是**包含 secret 明文**的有效值；
   * 只处理存在用户层的命名空间，没有用户配置的命名空间保持基线 / 默认。
   */
  applyAll(): Promise<void>
}
