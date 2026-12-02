/**
 * `viewport3d` 服务：宿主可用的**薄编排层**。
 *
 * 它只回答三件事，视口实现一律委托给 `@building-in-one/bio-viewport`：
 *
 *  1. 默认 DPR / 循环策略（{@link Viewport3dPolicy}）；
 *  2. 创建 host 的工厂（{@link Viewport3dService.createHost}）——
 *     默认直接调用内核 `createViewportHost`，不复制 renderer/camera/loop；
 *  3. provider 注册入口（{@link Viewport3dService.registerProvider}）——
 *     默认直接调用 host 的 `add/remove*Provider`，不重新实现所有权/广播。
 *
 * 专业插件**不要求**消费这个服务：`bio-plugin-struct` / `bio-plugin-cad3d`
 * 继续直接 import 内核库。薄插件缺席时它们照常工作（"库可用即可"的回退），
 * 只是 profile 不再声明 `viewport3d` 能力。这也是为什么服务端入口可以
 * 在没有 DOM/WebGL 的环境里安全装配：构造服务不会创建 renderer，只有真正
 * 调用 `createHost()` 才会。
 */

import {
  createViewportHost,
  type CreateViewportHostOptions,
  type OverlayProvider,
  type PickProvider,
  type ProviderKind,
  type RealViewportHost,
  type SceneProvider,
  type ViewportHost,
} from '@building-in-one/bio-viewport'

import {
  DEFAULT_VIEWPORT_POLICY,
  clampDevicePixelRatio,
  normalizeViewportPolicy,
  type Viewport3dPolicy,
} from './policy.ts'
import { PLUGIN_ID, VIEWPORT3D_CAPABILITY } from './types.ts'

/** 三类领域 provider 的联合；`kind` 决定注册到哪张表。 */
export type ViewportProvider = SceneProvider | PickProvider | OverlayProvider

/** 创建 host 的工厂签名（与内核 `createViewportHost` 一致）。 */
export type ViewportHostFactory = (options: CreateViewportHostOptions) => RealViewportHost

/** 读取设备 DPR 的注入点；Node/SSR 环境缺省为 1。 */
export type DevicePixelRatioReader = () => number

/** `Viewport3dService` 的构造选项。 */
export interface Viewport3dServiceOptions {
  /** 覆盖缺省策略的字段；非法值由 {@link normalizeViewportPolicy} 抛错。 */
  readonly policy?: Partial<Viewport3dPolicy>
  /** 测试/嵌入注入：缺省用内核 `createViewportHost`。 */
  readonly createHost?: ViewportHostFactory
  /** 测试/嵌入注入：缺省读 `globalThis.devicePixelRatio`。 */
  readonly devicePixelRatio?: DevicePixelRatioReader
}

function defaultDevicePixelRatio(): number {
  const value = (globalThis as { readonly devicePixelRatio?: unknown }).devicePixelRatio
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * `ctx.viewport3d` 的服务面。
 *
 * 不继承 cordis `Service`：插件组件用 `ctx.provide('viewport3d', service)`
 * 暴露它，清理挂在插件 fiber 上（与 `bio-plugin-struct-workbench` 的注册表
 * 同一写法）。这样服务本身可以在 Node 测试里直接 new，不依赖 cordis 生命周期。
 */
export class Viewport3dService {
  /** 与插件清单一致的稳定 id。 */
  readonly pluginId = PLUGIN_ID
  /** 本服务承诺的能力标签。 */
  readonly capability = VIEWPORT3D_CAPABILITY
  /** 已归一化的编排策略（只读）。 */
  readonly policy: Viewport3dPolicy

  readonly #createHost: ViewportHostFactory
  readonly #devicePixelRatio: DevicePixelRatioReader

  constructor(options: Viewport3dServiceOptions = {}) {
    this.policy = normalizeViewportPolicy(options.policy)
    this.#createHost = options.createHost ?? createViewportHost
    this.#devicePixelRatio = options.devicePixelRatio ?? defaultDevicePixelRatio
  }

  /**
   * 库/工厂是否可用。
   *
   * 恒为 true：默认工厂从内核静态导入，构造服务时已经过模块解析。保留这个方法
   * 是为了让宿主的诊断代码不必关心"工厂是不是注入的假实现"。
   */
  available(): boolean {
    return typeof this.#createHost === 'function'
  }

  /**
   * 按策略创建内核 host。
   *
   * 只补齐策略字段（DPR / autoStart），其余选项原样透传。显式传入的
   * `pixelRatio` / `autoStart` 优先于策略，便于嵌入方按容器覆盖。
   */
  createHost(options: CreateViewportHostOptions): RealViewportHost {
    const pixelRatio =
      options.pixelRatio ??
      clampDevicePixelRatio(this.#devicePixelRatio(), this.policy.maxPixelRatio)
    return this.#createHost({
      ...options,
      pixelRatio,
      autoStart: options.autoStart ?? this.policy.autoStart,
    })
  }

  /**
   * 把 provider 注册到 host，并返回注销函数。
   *
   * 注册/注销语义完全归内核：重复 id、已销毁、所有权释放都由
   * `ViewportHost` 负责；这里只按 `kind` 选表，不重新实现。
   */
  registerProvider(
    host: ViewportHost,
    kind: ProviderKind,
    provider: ViewportProvider,
  ): () => void {
    switch (kind) {
      case 'scene': {
        const scene = provider as SceneProvider
        host.addSceneProvider(scene)
        return () => host.removeSceneProvider(scene.id)
      }
      case 'pick': {
        const pick = provider as PickProvider
        host.addPickProvider(pick)
        return () => host.removePickProvider(pick.id)
      }
      case 'overlay': {
        const overlay = provider as OverlayProvider
        host.addOverlayProvider(overlay)
        return () => host.removeOverlayProvider(overlay.id)
      }
      default:
        throw new Error(`viewport3d：未知 provider kind「${String(kind)}」。`)
    }
  }
}

/** 缺省策略的再导出，方便宿主在装配期打印/对比。 */
export { DEFAULT_VIEWPORT_POLICY }
