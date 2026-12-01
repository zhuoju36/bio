/**
 * `@building-in-one/bio-sdk` —— 插件唯一需要依赖的包。
 *
 * 插件作者应当**只**依赖本包，而不是 `cordis` 或 `@building-in-one/bio-host`：
 *
 *  - 平台契约（`@building-in-one/bio-core`）在此转出，插件无需了解其包名；
 *  - 运行时所需的最小 Cordis 表面（`Service`、`Context`…）在此转出；
 *  - 平台门面服务类型（`BioService`）在此转出。
 *
 * 这样做的意义在于 **ADR-0002**：Cordis 尚处 RC、上游明说 API 可能变动。
 * 当 Cordis 升级时，只需在本包与 `@building-in-one/bio-host` 内消化变更，
 * 插件代码不受影响——前提是插件没有直接依赖 `cordis`。
 */

/* ── 运行时最小表面 ─────────────────────────────────────────────── */

import type { Context } from 'cordis'

export { Service } from 'cordis'
export type { Component, Context, Fiber } from 'cordis'

/**
 * 插件上下文。
 *
 * 插件通过下面的方式扩展它，以获得自己注册的服务槽位类型——
 * 这样插件**不需要**直接 `declare module 'cordis'`，
 * 也就不会依赖 Cordis 的模块标识符（该标识符将来可能变）：
 *
 * ```ts
 * declare module '@building-in-one/bio-sdk' {
 *   interface PluginContext {
 *     hello?: HelloService
 *   }
 * }
 * ```
 */
export interface PluginContext extends Context {}

/**
 * 把运行时上下文收窄为插件上下文。
 *
 * 插件**自己**的代码里直接用 `PluginContext` 即可；
 * 但插件**外面**（宿主、应用、示例）拿到的仍是 Cordis 的 `Context`，
 * 需要经此函数才能看到插件扩展出来的槽位类型。
 *
 * 这是刻意的类型边界：它让"谁扩展了哪个槽位"在类型上是显式的，
 * 而不是靠全局增强悄悄发生。
 */
export function pluginContext(ctx: Context): PluginContext {
  return ctx as PluginContext
}

/* ── 平台契约 ───────────────────────────────────────────────────── */

export * from '@building-in-one/bio-core'

/* ── 平台门面 ───────────────────────────────────────────────────── */

export {
  BioService,
  CONTRACT_VERSION,
  HOST_VERSION,
  PLATFORM_CAPABILITIES,
} from '@building-in-one/bio-host'
export type { BioOptions, PlatformCapability } from '@building-in-one/bio-host'

/* ── 宿主装配（插件通常不需要；写示例或嵌入宿主时用） ─────────────── */

export { createHost, usePlugin } from '@building-in-one/bio-host'
export type { Host, HostOptions } from '@building-in-one/bio-host'
