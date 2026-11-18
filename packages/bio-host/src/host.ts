import { Context } from 'cordis'
import type { Component, Fiber } from 'cordis'

import { BioService } from './services.ts'
import type { BioOptions } from './services.ts'
import { loadPlugins } from './manifest.ts'
import type { PluginLoadOutcome } from './manifest.ts'
import './events.ts'

/** 宿主构造选项。 */
export interface HostOptions extends BioOptions {
  /**
   * **插件入口的解析基准目录**。
   *
   * 插件清单里的 `entry` 必须从**应用根目录**解析，而不是从宿主包自己的位置——
   * 否则 `@scope/some-plugin` 这类包名只有宿主恰好依赖它时才解析得到。
   * pnpm 的严格 node_modules 布局会立刻暴露这个问题；
   * npm 的扁平提升只是把它藏起来了。
   *
   * 缺省为 `process.cwd()`。
   */
  readonly pluginRoot?: string
}

/**
 * 宿主。
 *
 * 宿主是平台的**进程内入口**：它持有一个 Cordis 根上下文，
 * 挂载平台门面服务，并为插件提供挂载/卸载的入口。
 *
 * 插件的加载顺序由 `inject` 声明表达——插件可以先于平台服务被挂载，
 * Cordis 会让它等到依赖就绪后才执行。因此宿主**不**规定插件的挂载次序。
 */
export interface Host {
  /** 根上下文。插件通过它访问运行时能力。 */
  readonly ctx: Context
  /** 平台门面服务。 */
  readonly bio: BioService
  /** 插件入口的解析基准目录。 */
  readonly pluginRoot: string
  /** 挂载一个插件。参数与 `ctx.use` 完全一致。 */
  use: Context['use']
  /**
   * 按清单加载插件。
   *
   * 加载顺序由清单的 `requires` 拓扑序决定；契约版本不匹配的插件会被跳过，
   * 失败原因如实返回，不静默吞掉。
   */
  load(manifests: readonly unknown[]): Promise<PluginLoadOutcome[]>
  /** 等待宿主就绪（平台门面服务可用）。 */
  start(): Promise<void>
  /** 停止宿主：卸载全部插件与服务。 */
  stop(): Promise<void>
}

/**
 * 创建宿主。
 *
 * 平台门面服务在创建时即被挂载（不等待激活），
 * 因此紧随其后的插件挂载会通过 `inject` 自动获得正确的先后次序。
 */
export function createHost(options: HostOptions = {}): Host {
  const ctx = new Context()
  const platform = ctx.use(BioService, options)

  // Cordis 的服务是 **traceable proxy**：每次属性访问都会新建一个代理对象，
  // 因此 `ctx.x === ctx.x` 为 false。宿主侧缓存一份，使 `host.bio`
  // 在多次访问间保持同一引用（插件侧从 `ctx.bio` 取到的仍是代理，
  // 那是 Cordis 的既定语义，见 docs/ARCHITECTURE.md §5.2）。
  let cached: BioService | undefined

  const host: Host = {
    ctx,
    pluginRoot: options.pluginRoot ?? process.cwd(),
    get bio() {
      cached ??= ctx.bio
      return cached
    },
    use: (component, ...args) => ctx.use(component, ...args),
    load: (manifests) => loadPlugins(host, manifests),
    async start() {
      await platform
    },
    async stop() {
      await ctx.fiber.dispose()
    },
  }
  return host
}

/**
 * 挂载插件并等待其激活。
 *
 * 这是给插件作者与测试用的便捷封装：它同时解决了
 * "平台服务是否就绪"与"插件是否执行完毕"两个问题。
 */
export async function usePlugin(host: Host, component: Component, ...args: unknown[]): Promise<Fiber> {
  await host.start()
  const fiber = (host.use as (c: Component, ...a: unknown[]) => Fiber)(component, ...args)
  await fiber
  return fiber
}
