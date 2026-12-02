/**
 * **假宿主**：只实现契约、不碰 three/DOM 的内存版 `ViewportHost`。
 *
 * 用途：在没有浏览器、没有 renderer 的情况下钉住内核生命周期语义——
 *  - 注册 / 重复注册 / 移除；
 *  - 销毁时按后进先出释放 provider；
 *  - `dispose()` 幂等，销毁后注册抛错；
 *  - 交互模式取值校验与 `fit()` 调用计数。
 *
 * Phase 1 的真实 host 必须复用同一套契约测试：把
 * `createFakeViewportHost` 换成 `createViewportHost`，断言不改。
 *
 * 它**不是**降级实现，也不会被业务代码使用：只从
 * `@building-in-one/bio-viewport/testing` 导出。
 */

import {
  INTERACTION_MODES,
  ProviderRegistrationError,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from '../contracts.ts'
import type {
  OverlayProvider,
  PickProvider,
  ProviderKind,
  SceneProvider,
  ViewportHost,
  ViewportHostOptions,
  ViewportInteractionMode,
  ViewportSelectionItem,
} from '../contracts.ts'

/** 假宿主比契约多出来的观测面（测试断言用，真实 host 不要求提供）。 */
export interface FakeViewportHost extends ViewportHost {
  /** 是否已销毁。 */
  readonly disposed: boolean
  /** `dispose()` 真正执行释放的次数（幂等性断言用）。 */
  readonly disposeCount: number
  /** `fit()` 被调用的次数。 */
  readonly fitCount: number
  readonly sceneProviders: readonly SceneProvider[]
  readonly pickProviders: readonly PickProvider[]
  readonly overlayProviders: readonly OverlayProvider[]
  /** 按发生顺序记录的生命周期事件（`scene:add:...` / `scene:dispose:...`）。 */
  readonly lifecycle: readonly string[]
}

interface RegisteredProvider {
  readonly kind: ProviderKind
  readonly provider: SceneProvider | PickProvider | OverlayProvider
}

function assertInteractionMode(value: string): ViewportInteractionMode {
  for (const mode of INTERACTION_MODES) {
    if (mode === value) return mode
  }
  throw new ViewportInteractionModeError(
    `未知交互模式：${JSON.stringify(value)}；可用：${INTERACTION_MODES.join(' / ')}`,
  )
}

/**
 * 创建假宿主。
 *
 * 语义（与 README「契约语义」一致）：
 *  - 同一 kind 下重复 id → `ProviderRegistrationError`；跨 kind 同 id 允许；
 *  - 移除不存在的 id 是 no-op；移除已注册的 provider 会调用它的 `dispose()`；
 *  - 销毁按**全局注册顺序的倒序**逐个 `dispose()`，清空注册表；
 *  - 销毁后再注册 / 改模式 → `ViewportDisposedError`。
 */
export function createFakeViewportHost(
  options: ViewportHostOptions,
): FakeViewportHost {
  const sceneProviders: SceneProvider[] = []
  const pickProviders: PickProvider[] = []
  const overlayProviders: OverlayProvider[] = []
  const registrationOrder: RegisteredProvider[] = []
  const lifecycle: string[] = []

  let disposed = false
  let disposeCount = 0
  let fitCount = 0
  let interactionMode: ViewportInteractionMode = 'select'

  // 容器/单位/回调在假宿主里只做保留，不解释：它们的存在本身就是契约的一部分。
  void options

  function assertAlive(): void {
    if (disposed) {
      throw new ViewportDisposedError('视口宿主已销毁，不能再注册 provider 或修改状态。')
    }
  }

  function addProvider(
    kind: ProviderKind,
    provider: SceneProvider | PickProvider | OverlayProvider,
    existing: readonly (SceneProvider | PickProvider | OverlayProvider)[],
  ): void {
    assertAlive()
    if (existing.some((candidate) => candidate.id === provider.id)) {
      throw new ProviderRegistrationError(
        kind,
        provider.id,
        `${kind} provider 的 id 重复：${provider.id}；同一种 provider 的 id 必须唯一。`,
      )
    }
    switch (kind) {
      case 'scene':
        sceneProviders.push(provider as SceneProvider)
        break
      case 'pick':
        pickProviders.push(provider as PickProvider)
        break
      case 'overlay':
        overlayProviders.push(provider as OverlayProvider)
        break
    }
    registrationOrder.push({ kind, provider })
    lifecycle.push(`${kind}:add:${provider.id}`)
  }

  function removeProvider(
    kind: ProviderKind,
    id: string,
    list: (SceneProvider | PickProvider | OverlayProvider)[],
  ): void {
    assertAlive()
    const index = list.findIndex((candidate) => candidate.id === id)
    if (index === -1) return
    const [removed] = list.splice(index, 1)
    if (removed === undefined) return
    const orderIndex = registrationOrder.findIndex(
      (entry) => entry.provider === removed,
    )
    if (orderIndex !== -1) registrationOrder.splice(orderIndex, 1)
    // PickProvider 契约里没有 dispose（拾取不持有可释放资源）；只有场景/
    // 覆盖层 provider 需要在移除时释放。
    if ('dispose' in removed && typeof removed.dispose === 'function') {
      removed.dispose()
    }
    lifecycle.push(`${kind}:remove:${id}`)
  }

  const host: FakeViewportHost = {
    scene: Object.freeze({ kind: 'fake-scene' }),
    camera: Object.freeze({ kind: 'fake-camera' }),
    controls: Object.freeze({ kind: 'fake-controls' }),
    get interactionMode() {
      return interactionMode
    },
    get disposed() {
      return disposed
    },
    get disposeCount() {
      return disposeCount
    },
    get fitCount() {
      return fitCount
    },
    get sceneProviders() {
      return [...sceneProviders]
    },
    get pickProviders() {
      return [...pickProviders]
    },
    get overlayProviders() {
      return [...overlayProviders]
    },
    get lifecycle() {
      return [...lifecycle]
    },
    addSceneProvider(provider) {
      addProvider('scene', provider, sceneProviders)
    },
    removeSceneProvider(id) {
      removeProvider('scene', id, sceneProviders)
    },
    addPickProvider(provider) {
      addProvider('pick', provider, pickProviders)
    },
    removePickProvider(id) {
      removeProvider('pick', id, pickProviders)
    },
    addOverlayProvider(provider) {
      addProvider('overlay', provider, overlayProviders)
    },
    removeOverlayProvider(id) {
      removeProvider('overlay', id, overlayProviders)
    },
    setInteractionMode(mode) {
      assertAlive()
      interactionMode = assertInteractionMode(mode)
    },
    fit() {
      assertAlive()
      fitCount += 1
    },
    dispose() {
      if (disposed) return
      disposed = true
      disposeCount += 1
      // 后进先出：后注册的 provider 先释放（真实 host 也应保持这个顺序，
      // 避免领域 provider 依赖的共享资源先被拆掉）。
      for (let index = registrationOrder.length - 1; index >= 0; index -= 1) {
        const entry = registrationOrder[index]
        if (entry === undefined) continue
        if ('dispose' in entry.provider && typeof entry.provider.dispose === 'function') {
          entry.provider.dispose()
        }
        lifecycle.push(`${entry.kind}:dispose:${entry.provider.id}`)
      }
      registrationOrder.length = 0
      sceneProviders.length = 0
      pickProviders.length = 0
      overlayProviders.length = 0
    },
  }

  return host
}

/** 选择集常用的空值（测试/宿主默认值）。 */
export const EMPTY_SELECTION: readonly ViewportSelectionItem[] = Object.freeze([])
