/**
 * `@building-in-one/bio-plugin-viewport` 的**客户端薄插件**（Phase 6）。
 *
 * 它不注册 Ribbon / 面板 / dock 标签，也不创建视口；做三件事：
 *
 *  1. 在 `globalThis.__bioViewport3d` 上暴露一份**运行时注册表**：
 *     capability、默认策略、`createHost` 工厂与 provider 注册入口；
 *  2. 注册「设置 → 界面 → 3D 视图」背景颜色分区（`settings.js`，用户级
 *     偏好，CAD3D / 结构 / BIM 共用）；宿主没有 `api.registerSettingsSection`
 *     或调用 `apply()` 时不带 api 则跳过（旧宿主 / 单测兼容）；
 *  3. 卸载时把注册表摘掉（替换回安装前的值）、注销设置分区，不留悬空引用。
 *
 * 为什么用全局桥而不是 `api` 新字段：客户端插件之间没有依赖注入图，
 * 宿主 facade 是唯一由应用保证存在的契约；Phase 6 不为了一个可选能力去改
 * `ClientPluginApi`。这也是 `window.__draftTools` / `window.__draftViewportApi`
 * 一路沿用的约定（见 `bio-plugin-cad/client/index.js`）。
 *
 * **回退**：专业插件不 import 本模块，也不要求它存在。它缺席时
 * struct / CAD3D 继续直接 import `@building-in-one/bio-viewport`，视口行为
 * 不变；本模块存在只是多一份可查询的能力/工厂，供宿主编排与后续迁移使用。
 */

import { createViewportHost } from '@building-in-one/bio-viewport'
import { viewportBackgroundSettings } from './settings.js'

/** 与 `src/types.ts` 一致的插件 id（客户端测试钉住两份常量）。 */
export const PLUGIN_ID = 'bio-plugin-viewport'

/** 与 `src/types.ts` 一致的 capability。 */
export const VIEWPORT3D_CAPABILITY = 'viewport3d'

/** 注册表在 `globalThis` 上的键。 */
export const VIEWPORT3D_GLOBAL_KEY = '__bioViewport3d'

/** 与 `src/policy.ts` 一致的缺省策略。 */
export const DEFAULT_VIEWPORT_POLICY = Object.freeze({
  maxPixelRatio: 2,
  autoStart: true,
  loop: 'on-demand',
})

/** 与 `src/policy.ts` 一致的 DPR 合法区间。 */
export const MIN_PIXEL_RATIO = 0.5
/** 与 `src/policy.ts` 一致的 DPR 合法区间上界。 */
export const MAX_PIXEL_RATIO = 4

/** 本插件声明的 capability 清单（只读）。 */
export const VIEWPORT_PLUGIN_CAPABILITIES = Object.freeze([VIEWPORT3D_CAPABILITY])

/**
 * 把设备 DPR 夹到策略上限（与 `src/policy.ts` 同语义，客户端模块不能 import dist）。
 */
export function clampDevicePixelRatio(devicePixelRatio, maxPixelRatio) {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) return 1
  const limit =
    Number.isFinite(maxPixelRatio) && maxPixelRatio > 0
      ? maxPixelRatio
      : DEFAULT_VIEWPORT_POLICY.maxPixelRatio
  return Math.min(devicePixelRatio, limit)
}

/** 读当前设备 DPR；SSR/测试里回退 1。 */
function devicePixelRatio() {
  const value = globalThis.devicePixelRatio
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * 构造注册表。
 *
 * `createHost` 可注入（测试/嵌入），缺省就是内核的 `createViewportHost`；
 * 工厂补齐策略字段后透传，不复制 renderer/camera/loop。
 */
export function createViewport3dRegistry(options = {}) {
  const policy = options.policy ?? DEFAULT_VIEWPORT_POLICY
  const factory = options.createHost ?? createViewportHost
  const dpr = options.devicePixelRatio ?? devicePixelRatio
  return Object.freeze({
    pluginId: PLUGIN_ID,
    capability: VIEWPORT3D_CAPABILITY,
    capabilities: VIEWPORT_PLUGIN_CAPABILITIES,
    policy,
    available: () => typeof factory === 'function',
    createHost(hostOptions) {
      const pixelRatio =
        hostOptions?.pixelRatio ?? clampDevicePixelRatio(dpr(), policy.maxPixelRatio)
      return factory({
        ...hostOptions,
        pixelRatio,
        autoStart: hostOptions?.autoStart ?? policy.autoStart,
      })
    },
    registerProvider(host, kind, provider) {
      switch (kind) {
        case 'scene':
          host.addSceneProvider(provider)
          return () => host.removeSceneProvider(provider.id)
        case 'pick':
          host.addPickProvider(provider)
          return () => host.removePickProvider(provider.id)
        case 'overlay':
          host.addOverlayProvider(provider)
          return () => host.removeOverlayProvider(provider.id)
        default:
          throw new Error(`viewport3d 注册表：未知 provider kind「${String(kind)}」。`)
      }
    },
  })
}

const plugin = {
  id: PLUGIN_ID,
  capabilities: VIEWPORT_PLUGIN_CAPABILITIES,
  apply(api) {
    // 没有 DOM 的环境（SSR / 测试）仍然可装载：什么都不挂，也不崩。
    if (typeof globalThis !== 'object' || globalThis === null) return () => {}
    const previous = globalThis[VIEWPORT3D_GLOBAL_KEY]
    const registry = createViewport3dRegistry()
    globalThis[VIEWPORT3D_GLOBAL_KEY] = registry

    // 设置分区（P：3D 视图背景颜色）是**可选界面能力**：旧宿主/单测可以
    // 不带 api 调用 apply()，此时行为与之前完全一致（只装全局注册表）；
    // api 存在但没有 registerSettingsSection 的宿主也静默跳过，不抛错。
    let disposeSettings = null
    if (
      api !== null &&
      typeof api === 'object' &&
      typeof api.registerSettingsSection === 'function'
    ) {
      const off = api.registerSettingsSection(viewportBackgroundSettings)
      if (typeof off === 'function') disposeSettings = off
    }

    return () => {
      if (typeof disposeSettings === 'function') {
        const off = disposeSettings
        disposeSettings = null
        off()
      }
      if (globalThis[VIEWPORT3D_GLOBAL_KEY] !== registry) return
      if (previous === undefined) delete globalThis[VIEWPORT3D_GLOBAL_KEY]
      else globalThis[VIEWPORT3D_GLOBAL_KEY] = previous
    }
  },
}

export default plugin
