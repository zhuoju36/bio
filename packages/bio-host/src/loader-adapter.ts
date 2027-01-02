import { pathToFileURL } from 'node:url'

import type { BioConfigSchema, BioProfile, PluginManifest } from '@building-in-one/bio-core'
import { composeProfile } from '@building-in-one/bio-core'
import Loader from '@cordisjs/plugin-loader'

import type { Host } from './host.ts'
import { orderManifests, validateManifest } from './manifest.ts'

/**
 * 运行时引擎适配层：把 profile 装配到 cordis loader 上。
 *
 * 选型见 [ADR-0014](../../../docs/adr/0014-loader-as-runtime-engine.md)：
 * **不是"改为" loader 的条目模型，而是"接上"它。**
 *
 * 分工：
 *
 * ```
 * BiO 的职责（loader 没有）           loader 的职责
 * ├── sdkRange 契约版本兼容           ├── 装载与卸载
 * ├── trustLevel 信任级别             ├── 热更新（entry.update → refresh）
 * ├── requires / recommends 条目依赖   ├── isolate / intercept
 * └── 结构化装载结果（含降级说明）      └── group 嵌套组
 * ```
 *
 * 为什么必须接 loader：设置页（ADR-0013）改完配置需要**不重启就生效**。
 * BiO 自己的 `loadPlugins` 是一次性的，没有热更新。
 */

/** 装配结果里的一条。 */
export interface AppliedEntry {
  /** 插件 id（与清单一致，同时是 loader 条目 id）。 */
  readonly pluginId: string
  /** loader 条目 id。 */
  readonly entryId: string
}

/** 装配报告。 */
export interface ApplyReport {
  /** 成功装配的条目。 */
  readonly applied: readonly AppliedEntry[]
  /** 因硬依赖缺失而未装配的清单（**不静默跳过**）。 */
  readonly failed: readonly { id: string; reason: string }[]
  /** 降级装配的条目（`recommends` 未满足）。 */
  readonly degraded: readonly { id: string; missing: readonly string[] }[]
  /** 被 profile 禁用而未装配的条目。 */
  readonly disabled: readonly { id: string; layerId: string }[]
}

/** 适配层选项。 */
export interface ProfileRuntimeOptions {
  /** 解析基准目录（应用根）；必须是 `installLoader` 用过的同一个。 */
  readonly root: string
}

/**
 * 在宿主上安装 cordis loader。
 *
 * **顺序是硬性的：必须先设 `ctx.baseUrl`，再挂 Loader。**
 *
 * 这是实测踩出来的坑：loader 的 `import()` 读的是 `ctx.baseUrl`
 * （Context 属性，**不是** `loader.config.baseUrl`），而且 Loader 构造时
 * 就拿它初始化了内部模块解析器。顺序反了的话，条目会以 "Invalid URL"
 * **静默不挂载**——只往 logger 里写一行，`create()` 照样返回成功。
 *
 * 把这个顺序封进函数，是为了让下一个人不必再踩一遍。
 */
export function installLoader(host: Host, options: ProfileRuntimeOptions): void {
  const baseUrl = pathToFileURL(options.root).href
  host.ctx.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  host.ctx.plugin(Loader, {})
}

/** 一个 profile 的运行时。 */
export interface ProfileRuntime {
  /** 装配整个 profile。 */
  apply(profile: BioProfile): Promise<ApplyReport>
  /**
   * 热改某个插件的配置。
   *
   * 插件会被**原地重挂**，不需要重建 host——这是接 loader 的核心收益。
   * 只有 `volatile` 字段适合走这条路；非 volatile 字段改了语义上要重算，
   * 由上层决定是否同时触发重算。
   */
  updateConfig(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void>
  /** 卸载全部已装配条目，恢复装配前的 loader 状态。 */
  dispose(): Promise<void>
  /**
   * 已装配条目的配置 schema。
   *
   * 设置页的来源就是这个——**只有装了的插件才有设置**，
   * 因此换 profile 就是换设置页的内容（ADR-0012 + ADR-0013）。
   */
  entries(): readonly AppliedEntryInfo[]
}

/** 一个已装配条目的信息（供设置页等消费）。 */
export interface AppliedEntryInfo {
  readonly pluginId: string
  readonly entryId: string
  /** profile 层给这个插件的 config（设置的三层合并里的"基线"）。 */
  readonly base?: Readonly<Record<string, unknown>>
  /** 插件类上的 `static Config`；没有 schema 的插件不出现在设置页。 */
  readonly schema?: BioConfigSchema
}

/** 已装配条目的记录。 */
interface Tracked {
  readonly manifest: PluginManifest
  readonly entryId: string
}

/**
 * 创建一个 profile 运行时。
 *
 * @param host 已启动的宿主
 * @param options 解析基准
 */
export function createProfileRuntime(
  host: Host,
  options: ProfileRuntimeOptions,
): ProfileRuntime {
  const expectedBaseUrl = pathToFileURL(options.root).href
  const actualBaseUrl = (host.ctx as unknown as { baseUrl?: string }).baseUrl
  if (actualBaseUrl === undefined) {
    throw new Error(
      'ctx.baseUrl 未设置：请先调用 installLoader(host, { root })。' +
        'loader 缺少解析基准时，条目会静默不挂载而不是报错。',
    )
  }
  if (!actualBaseUrl.startsWith(expectedBaseUrl.replace(/\/?$/, '/'))) {
    throw new Error(`解析基准不一致：loader 用 ${actualBaseUrl}，运行时给的是 ${expectedBaseUrl}`)
  }

  const tracked = new Map<string, Tracked>()

  const loader = () => {
    const service = (host.ctx as unknown as { loader?: { create: unknown } }).loader
    if (!service || typeof service.create !== 'function') {
      throw new Error(
        'ctx.loader 不存在：请先 host.ctx.plugin(Loader) 挂载 @cordisjs/plugin-loader',
      )
    }
    return host.ctx as unknown as {
      loader: {
        create(options: { id?: string; name: string; config?: unknown }): Promise<string>
        update(
          id: string,
          options: { name: string; config?: unknown },
        ): Promise<void>
        remove(id: string): void
        resolve(id: string): { fiber?: { state?: number } }
        await(): Promise<void>
      }
    }
  }

  return {
    async apply(profile) {
      const composition = composeProfile(profile)
      const applied: AppliedEntry[] = []
      const failed: { id: string; reason: string }[] = []
      const degraded: { id: string; missing: readonly string[] }[] = []

      // 1) 校验：BiO 的职责，loader 不做
      const valid: PluginManifest[] = []
      for (const manifest of composition.manifests) {
        const result = validateManifest(manifest)
        if (!result.ok) {
          failed.push({ id: manifest.id, reason: result.reason })
          continue
        }
        valid.push(result.manifest)
      }

      // 2) 硬依赖排序与检查：BiO 的职责，loader 不做
      const ordering = orderManifests(valid)
      if (ordering.error !== undefined) {
        return {
          applied: [],
          failed: [{ id: '<profile>', reason: ordering.error }],
          degraded: [],
          disabled: composition.disabled,
        }
      }

      const present = new Set(ordering.ordered.map((manifest) => manifest.id))
      const runtime = loader()

      // 3) 逐个交给 loader；软依赖缺失只记降级，不阻止装配
      for (const manifest of ordering.ordered) {
        const missing = (manifest.recommends ?? []).filter((id) => !present.has(id))
        if (missing.length > 0) degraded.push({ id: manifest.id, missing })

        try {
          const entryId = await runtime.loader.create({
            id: manifest.id,
            name: manifest.entry,
            ...(manifest.config !== undefined ? { config: manifest.config } : {}),
          })
          tracked.set(manifest.id, { manifest, entryId })
          applied.push({ pluginId: manifest.id, entryId })
        } catch (error) {
          failed.push({
            id: manifest.id,
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }

      await runtime.loader.await()

      // 插件构造抛错时 cordis 仍会建出 fiber，只是状态不是 ACTIVE。
      // 不算这一步就会把"根本没跑起来"报成已装配——正是最该避免的静默失败。
      const healthy: AppliedEntry[] = []
      for (const entry of applied) {
        const raw = runtime.loader.resolve(entry.entryId) as unknown as {
          fiber?: { state?: number }
        }
        // FiberState.ACTIVE === 2。
        // `fiber === undefined` **不能**当作健康：loader 解析失败/条目没挂上时
        // resolve() 仍可能返回一个没有 fiber 的壳（实测缺 workspace 链接时出现），
        // 那样会把"根本没加载"报成已装配——正是最该避免的静默失败。
        if (raw.fiber?.state === 2) {
          healthy.push(entry)
          continue
        }
        tracked.delete(entry.pluginId)
        try {
          await runtime.loader.remove(entry.entryId)
        } catch {
          // 清理失败不覆盖真实诊断信息
        }
        failed.push({
          id: entry.pluginId,
          reason: '插件已装载但构造失败（fiber 未进入 ACTIVE）。请查看 Host 日志。',
        })
      }

      return { applied: healthy, failed, degraded, disabled: composition.disabled }
    },

    async updateConfig(pluginId, config) {
      const record = tracked.get(pluginId)
      if (!record) throw new Error(`插件 ${pluginId} 未装配，无法热改配置`)
      const runtime = loader()
      await runtime.loader.update(record.entryId, {
        name: record.manifest.entry,
        config,
      })
      await runtime.loader.await()
    },

    entries() {
      const runtime = loader() as unknown as {
        loader: { resolve(id: string): { fiber?: { runtime?: { Config?: unknown } } } }
      }
      return [...tracked.values()].map((record) => {
        const entry = runtime.loader.resolve(record.entryId)
        const candidate = entry.fiber?.runtime?.Config
        // 只有实现了 StandardSchemaV1 的才算 Config schema
        const schema =
          candidate !== null &&
          typeof candidate === 'object' &&
          '~standard' in (candidate as object) &&
          'describe' in (candidate as object)
            ? (candidate as BioConfigSchema)
            : undefined
        return {
          pluginId: record.manifest.id,
          entryId: record.entryId,
          ...(record.manifest.config !== undefined
            ? { base: record.manifest.config as Readonly<Record<string, unknown>> }
            : {}),
          ...(schema !== undefined ? { schema } : {}),
        }
      })
    },

    async dispose() {
      const runtime = loader()
      for (const record of tracked.values()) {
        try {
          runtime.loader.remove(record.entryId)
        } catch {
          // 已经不在 loader 里：忽略，继续清理其余条目
        }
      }
      tracked.clear()
      await runtime.loader.await()
    },
  }
}
