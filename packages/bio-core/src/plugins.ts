import { createDisposable } from './disposable.ts'
import type { Disposable } from './disposable.ts'

/**
 * 插件可信级别。
 *
 * 开源平台的信任货币不是分成，而是**可验证性**：
 * 级别反映的是"这个插件的结果被信任到什么程度"，而不是"谁写的"。
 */
export type TrustLevel =
  /** 平台维护者维护，基准算例全通过。 */
  | 'official'
  /** 合作方维护，通过基准算例门禁。 */
  | 'partner'
  /** 社区维护，通过基准算例门禁但未做长期维护承诺。 */
  | 'community'
  /** 试验性，不保证任何正确性，不应进入正式计算书。 */
  | 'experimental'

/** 全部可信级别。 */
export const TRUST_LEVELS: readonly TrustLevel[] = [
  'official',
  'partner',
  'community',
  'experimental',
]

/**
 * 插件清单。
 *
 * 清单是插件的**声明面**：它声明自己是什么、从哪加载、兼容哪个契约版本、
 * 依赖谁。清单本身不含实现，因此可以被索引、被检查、被 UI 展示。
 */
export interface PluginManifest {
  /** 插件 id，全局唯一。 */
  readonly id: string
  /** 入口模块 specifier（包名或相对路径）。 */
  readonly entry: string
  /** 显示名。 */
  readonly name?: string
  /**
   * 兼容的平台契约版本范围。
   *
   * 格式为 semver 范围（支持 `^`、`~`、`>=`、`<`、`=`、`*` 与 `||`）。
   * 未声明时视为兼容当前契约版本。
   */
  readonly sdkRange?: string
  /** 可信级别。缺省为 `community`。 */
  readonly trustLevel?: TrustLevel
  /** 声明的能力标识，如 `struct.solver`、`arch.model`。给人看、可索引。 */
  readonly capabilities?: readonly string[]
  /**
   * 提供的服务槽位名，如 `ui.components.axis`、`ui.panel.struct`。
   *
   * 与 `capabilities` 用途不同：`capabilities` 是**能力标签**（面向人），
   * `provides` 是**服务槽位**（面向机器），供别的插件与 UI 发现并取用。
   */
  readonly provides?: readonly string[]
  /** 依赖的其他插件 id。 */
  readonly requires?: readonly string[]
  /** 传给插件的配置。 */
  readonly config?: Readonly<Record<string, unknown>>
  /** 是否禁用。 */
  readonly disabled?: boolean
}

/** 已加载插件的记录。 */
export interface LoadedPlugin {
  readonly id: string
  readonly name: string
  readonly entry: string
  readonly trustLevel: TrustLevel
  readonly capabilities: readonly string[]
  /** 提供的服务槽位名。 */
  readonly provides: readonly string[]
  readonly requires: readonly string[]
}

/** 插件注册表。 */
export interface PluginRegistry {
  /** 全部已加载插件。 */
  list(): readonly LoadedPlugin[]
  /** 按 id 查询。 */
  get(id: string): LoadedPlugin | undefined
  /** 按可信级别过滤。 */
  listByTrust(level: TrustLevel): readonly LoadedPlugin[]
  /** 登记一个插件。返回的句柄可撤销登记。 */
  register(plugin: LoadedPlugin): Disposable
}

/** 插件注册表的内存实现。 */
export class PluginRegistryImpl implements PluginRegistry {
  readonly #plugins = new Map<string, LoadedPlugin>()

  /** 登记一个插件。返回的句柄可撤销登记。 */
  register(plugin: LoadedPlugin): Disposable {
    this.#plugins.set(plugin.id, plugin)
    return createDisposable(() => {
      if (this.#plugins.get(plugin.id) === plugin) {
        this.#plugins.delete(plugin.id)
      }
    })
  }

  list(): readonly LoadedPlugin[] {
    return [...this.#plugins.values()]
  }

  get(id: string): LoadedPlugin | undefined {
    return this.#plugins.get(id)
  }

  listByTrust(level: TrustLevel): readonly LoadedPlugin[] {
    return this.list().filter((plugin) => plugin.trustLevel === level)
  }
}
