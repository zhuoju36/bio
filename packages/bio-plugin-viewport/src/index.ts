/**
 * `@building-in-one/bio-plugin-viewport` —— 三维视口的**薄插件**（Phase 6）。
 *
 * ## 职责
 *
 *  - 在 profile 清单里声明 `viewport3d` 能力（`capabilities: ['viewport3d']`）；
 *  - 在服务端 `ctx.viewport3d` 上提供 {@link Viewport3dService}：默认
 *    DPR/循环策略、创建 host 的工厂、provider 注册入口；
 *  - **不**注册 Ribbon、面板、设置分区、工具或 HTTP 路由，也**不**复制
 *    任何视口实现——实现全部在 `@building-in-one/bio-viewport`。
 *
 * ## 为什么需要它
 *
 * Phase 1–5 之后，"三维视口内核"已经是可独立依赖的库；但 profile 清单里
 * 没有任何条目能声明"这个工作环境需要三维视口"。于是能力不可审计：
 * 宿主只能看 `bio-plugin-cad3d` / `bio-plugin-struct` 这两个领域插件，
 * 分不清"没有三维视口"和"领域插件恰好没装"。
 *
 * 薄插件把这件事变成一个显式、可禁用的装配项：
 *
 * ```text
 * profile（modeling / arch-scheme / struct）
 *   └── bio-plugin-viewport   capability viewport3d + ctx.viewport3d
 *         └── @building-in-one/bio-viewport（库，不是插件）
 * ```
 *
 * ## 可选依赖 / 回退
 *
 * 专业插件**不** `requires` 本插件：它们继续直接 import 内核库。
 * 所以禁用薄插件时：
 *  - struct / CAD3D 视口照常工作（库直连，行为不变）；
 *  - profile 的 `viewport3d` 能力变为 false（宿主/验收可读）；
 *  - 专业客户端模块会给出明确的降级提示，而不是崩溃。
 *
 * 如果未来某个专业插件把本插件改成硬依赖（`requires` / `inject`），
 * 装配报告会以可读诊断失败——那是那个插件的选择，不是本包的默认语义。
 */

import type { Context } from '@building-in-one/bio-sdk'

import { Viewport3dService } from './service.ts'
import type { Viewport3dServiceOptions } from './service.ts'
import { PLUGIN_ID, VIEWPORT_PLUGIN_CAPABILITIES } from './types.ts'

/** 插件配置：只覆盖策略字段（没有 UI 设置页，配置来自 profile 清单）。 */
export interface ViewportPluginConfig {
  /** DPR 上限；缺省 2。 */
  readonly maxPixelRatio?: number
  /** 创建后是否立即请求首帧；缺省 true。 */
  readonly autoStart?: boolean
}

/** 插件组件形状（loader 只要求 `apply`）。 */
export interface ViewportPluginComponent {
  readonly id: string
  readonly capabilities: readonly string[]
  apply(ctx: Context, config?: ViewportPluginConfig): void
}

declare module 'cordis' {
  interface Context {
    /** 三维视口薄插件提供的编排服务（由本插件负责生命周期）。 */
    viewport3d: Viewport3dService
  }
}

/**
 * 最小 cordis 组件。
 *
 * `apply` 只 provide 一个服务：没有 DOM 访问、没有全局变量、没有 UI 注册，
 * 因此在 Node 装配（profile 测试、`bio-host` closed-loop）里也是合法入口。
 */
const plugin: ViewportPluginComponent = {
  id: PLUGIN_ID,
  capabilities: VIEWPORT_PLUGIN_CAPABILITIES,
  apply(ctx: Context, config: ViewportPluginConfig = {}): void {
    const options: Viewport3dServiceOptions = {
      policy: {
        ...(config.maxPixelRatio === undefined ? {} : { maxPixelRatio: config.maxPixelRatio }),
        ...(config.autoStart === undefined ? {} : { autoStart: config.autoStart }),
      },
    }
    ctx.provide('viewport3d', new Viewport3dService(options))
  },
}

export default plugin

export { PLUGIN_ID, VIEWPORT3D_CAPABILITY, VIEWPORT_PLUGIN_CAPABILITIES } from './types.ts'
export {
  DEFAULT_VIEWPORT_POLICY,
  MAX_PIXEL_RATIO,
  MIN_PIXEL_RATIO,
  clampDevicePixelRatio,
  normalizeViewportPolicy,
} from './policy.ts'
export type { Viewport3dPolicy } from './policy.ts'
export { Viewport3dService } from './service.ts'
export type {
  DevicePixelRatioReader,
  Viewport3dServiceOptions,
  ViewportHostFactory,
  ViewportProvider,
} from './service.ts'
