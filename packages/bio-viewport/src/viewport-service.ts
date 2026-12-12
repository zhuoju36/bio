/**
 * **视口服务**：主三维视口与外部插件之间的唯一桥（M0，ADR-0064 §3）。
 *
 * 要解决的问题不是"再包一层注册表"，而是**生命周期错序**：
 *
 *  1. 插件 `apply()` 的先后顺序由装配层决定。日照插件（M1）可能在
 *     `bio-plugin-cad3d` **之前** apply，而真实视口宿主要等 CAD 的面板
 *     `mount()` 才存在。先注册的 provider 不能丢，也不能假装注册成功；
 *  2. 反过来，宿主可能比插件晚销毁、也可能换一个（面板换位置会重建宿主）。
 *     一个服务不能同时被两个宿主"拥有"，否则同一个 provider 会被两套
 *     ownership 作用域重复释放。
 *
 * 因此本服务的语义是**注册与附着解耦**：
 *
 * ```text
 * registerSceneProvider(p)   ─┐ 记进服务（顺序 = 注册顺序）
 * registerPickProvider(p)     ├─ 未附着：排队等 attachHost
 * registerOverlayProvider(p) ─┘
 *                              attachHost(port)
 *                                └─ 按注册顺序把**当前全部** provider 加给宿主
 *                                     （attach 之前退订的不会出现）
 * attach 之后 register         ── 立即 add（同一次调用里完成）
 * detach()                     ── 按注册倒序 remove；**不** dispose 调用方的对象
 *                                 （宿主 remove 自带它的既有 dispose 语义）
 * 再次 attachHost(newPort)     ── 已注册的 provider 重新 flush 给新宿主
 * ```
 *
 * 边界：
 *  - 本文件不 import `three`、不 import 任何 `bio-plugin-*`，只依赖
 *    `contracts.ts` 与 `scene-mesh.ts` 的类型；
 *  - 服务**不实现** renderer/camera/loop/provider：真正的所有者仍是
 *    `createViewportHost()`（`host/viewport-host.ts`），本服务只做转发与排队；
 *  - 服务不判断"该不该有视口"：宿主没有 `api.viewport` 时插件必须自己降级
 *    （facade 上的 `viewport` 是可选字段，见 `bio-ui/src/client-plugin.ts`）。
 */

import type {
  OverlayProvider,
  PickProvider,
  SceneProvider,
} from './contracts.ts'
import type {
  SceneMeshChange,
  SceneMeshSnapshot,
  SceneMeshSource,
} from './scene-mesh.ts'
import { createSceneMeshRegistry } from './scene-mesh.ts'

/**
 * 真实宿主暴露给服务的**最小端口**（结构上就是 `ViewportHost` 的子集）。
 *
 * 为什么用端口而不是直接收 `ViewportHost`：宿主类型里有 `dispose()` /
 * `dispatchSceneChange()` / `fit()` 等"所有者语义"的方法，服务一旦能调它们
 * 就等于替宿主做生命周期决策。端口只保留三种 provider 的增删。
 */
export interface ViewportHostPort {
  addSceneProvider(provider: SceneProvider): void
  removeSceneProvider(id: string): void
  addPickProvider(provider: PickProvider): void
  removePickProvider(id: string): void
  addOverlayProvider(provider: OverlayProvider): void
  removeOverlayProvider(id: string): void
}

/** provider 种类（与 `contracts.ts` 的 `ProviderKind` 同义，这里不 export 常量）。 */
type Kind = 'scene' | 'pick' | 'overlay'

interface ProviderRecord {
  readonly kind: Kind
  readonly id: string
  readonly provider: SceneProvider | PickProvider | OverlayProvider
}

/**
 * 视口服务：M0 的跨插件桥。
 *
 * 使用方式（插件侧）：
 *
 * ```js
 * // 在 apply(api) 里——此时 CAD 可能还没建宿主
 * const off = api.viewport?.registerOverlayProvider(myOverlay) ?? (() => {})
 * const meshes = api.viewport?.sceneMesh() ?? null
 * ```
 *
 * 使用方式（宿主侧 = `bio-plugin-cad3d`）：
 *
 * ```js
 * const detach = api.viewport?.attachHost({
 *   addSceneProvider: (p) => host.addSceneProvider(p),
 *   removeSceneProvider: (id) => host.removeSceneProvider(id),
 *   // …
 * })
 * // 面板卸载：
 * detach?.()
 * host.dispose()
 * ```
 */
export interface ViewportService {
  /**
   * 附着真实宿主，返回 **幂等** detach。
   *
   * 语义：
   *  - 把当前已注册的全部 provider 按注册顺序 flush 给宿主；
   *  - 已经在附着状态时抛错（同一服务不允许两个宿主）；
   *  - detach 时按注册倒序把 provider 从宿主移除，**不**自己调用 provider 的
   *    `dispose()`（宿主 `remove*` 自带既有释放语义；服务不重复动调用方对象）；
   *  - detach 之后注册的 provider 只排队，等下一次 attach 再 flush。
   */
  attachHost(port: ViewportHostPort): () => void
  /** 当前是否已附着到某个宿主。 */
  readonly attached: boolean
  /** 注册场景 provider，返回**幂等**退订函数。 */
  registerSceneProvider(provider: SceneProvider): () => void
  /** 注册拾取 provider，返回**幂等**退订函数。 */
  registerPickProvider(provider: PickProvider): () => void
  /** 注册覆盖层 provider，返回**幂等**退订函数。 */
  registerOverlayProvider(provider: OverlayProvider): () => void
  /** 注册只读网格来源，返回**幂等**退订函数。 */
  registerSceneMeshSource(source: SceneMeshSource): () => void
  /** 合并后的当前网格快照；没有来源时返回 `null`。 */
  sceneMesh(): SceneMeshSnapshot | null
  /** 订阅网格变更，返回**幂等**退订函数。 */
  onSceneMeshChange(listener: (change: SceneMeshChange) => void): () => void
}

function isFunction(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === 'function'
}

function assertPort(port: unknown): asserts port is ViewportHostPort {
  if (port === null || typeof port !== 'object') {
    throw new TypeError('ViewportHostPort 必须是对象（含三种 provider 的 add/remove）。')
  }
  const candidate = port as Partial<ViewportHostPort>
  for (const name of [
    'addSceneProvider',
    'removeSceneProvider',
    'addPickProvider',
    'removePickProvider',
    'addOverlayProvider',
    'removeOverlayProvider',
  ] as const) {
    if (!isFunction(candidate[name])) {
      throw new TypeError(`ViewportHostPort 缺少 ${name}()。`)
    }
  }
}

function assertProvider(provider: unknown, kind: Kind): asserts provider is { readonly id: string } {
  if (provider === null || typeof provider !== 'object') {
    throw new TypeError(`${kind} provider 必须是对象。`)
  }
  const id = (provider as { readonly id?: unknown }).id
  if (typeof id !== 'string' || id === '') {
    throw new TypeError(`${kind} provider 的 id 必须是非空字符串。`)
  }
}

/** 创建视口服务（每个宿主一个；由应用装配层创建并挂到 facade 上）。 */
export function createViewportService(): ViewportService {
  /** 已注册 provider（顺序 = 注册顺序；detach 时按倒序移除）。 */
  const records: ProviderRecord[] = []
  /** 已附着的宿主；`null` = 未附着。 */
  let attachedPort: ViewportHostPort | null = null
  /**
   * 正在把注册表 flush 给宿主。
   *
   * flush 期间 provider 的 `build()` 可能反过来注册新 provider：那条记录由
   * flush 的游标接着加（保证顺序），**不能**再走"attach 后立即 add"分支，
   * 否则会被加两次。
   */
  let flushing = false
  const registry = createSceneMeshRegistry()

  function addToPort(port: ViewportHostPort, record: ProviderRecord): void {
    switch (record.kind) {
      case 'scene':
        port.addSceneProvider(record.provider as SceneProvider)
        return
      case 'pick':
        port.addPickProvider(record.provider as PickProvider)
        return
      case 'overlay':
        port.addOverlayProvider(record.provider as OverlayProvider)
        return
    }
  }

  function removeFromPort(port: ViewportHostPort, record: ProviderRecord): void {
    switch (record.kind) {
      case 'scene':
        port.removeSceneProvider(record.id)
        return
      case 'pick':
        port.removePickProvider(record.id)
        return
      case 'overlay':
        port.removeOverlayProvider(record.id)
        return
    }
  }

  function registerProvider(kind: Kind, provider: unknown): () => void {
    assertProvider(provider, kind)
    const id = (provider as { readonly id: string }).id
    const duplicate = records.find((record) => record.kind === kind && record.id === id)
    if (duplicate !== undefined) {
      throw new Error(
        `视口服务已注册同种 ${kind} provider id：${id}。` +
          '同 kind 的 id 必须唯一（跨 kind 同 id 允许，见契约）。',
      )
    }
    const record: ProviderRecord = {
      kind,
      id,
      provider: provider as SceneProvider | PickProvider | OverlayProvider,
    }
    records.push(record)
    const port = attachedPort
    if (port !== null && !flushing) {
      try {
        addToPort(port, record)
      } catch (error) {
        // 立即生效失败：不能留下"服务认为已注册、宿主上没有"的半截状态。
        const index = records.indexOf(record)
        if (index !== -1) records.splice(index, 1)
        throw error
      }
    }
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = records.indexOf(record)
      if (index !== -1) records.splice(index, 1)
      const currentPort = attachedPort
      if (currentPort === null) return
      try {
        removeFromPort(currentPort, record)
      } catch (error) {
        // 宿主已销毁等迟到场景：记录已摘掉，这里只留诊断。
        console.error(`[bio-viewport] 移除 ${kind} provider ${id} 失败`, error)
      }
    }
  }

  function attachHost(port: ViewportHostPort): () => void {
    assertPort(port)
    if (attachedPort !== null) {
      throw new Error(
        'ViewportService 已经附着到一个视口宿主：同一服务不能同时持有两个宿主' +
          '（先调用上一次 attachHost 返回的 detach，再附着新宿主）。',
      )
    }
    attachedPort = port
    const added: ProviderRecord[] = []
    flushing = true
    try {
      // 用下标游标而不是快照副本：flush 期间新注册的 provider 排在后面，
      // 由同一次 flush 按注册顺序补给宿主。
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index]
        if (record === undefined) continue
        addToPort(port, record)
        added.push(record)
      }
    } catch (error) {
      // 原子失败：已加给宿主的按倒序摘掉，服务回到"未附着"，调用方可重试。
      for (let index = added.length - 1; index >= 0; index -= 1) {
        const record = added[index]
        if (record === undefined) continue
        try {
          removeFromPort(port, record)
        } catch {
          // 回滚尽力而为：宿主的 add 已经抛错，这里不再掩盖原始错误。
        }
      }
      attachedPort = null
      throw error
    } finally {
      flushing = false
    }
    let detached = false
    return () => {
      if (detached) return
      detached = true
      // 已被更晚的 attach 顶替（不可能同时附着两个宿主，但防御重入）。
      if (attachedPort !== port) return
      attachedPort = null
      for (let index = records.length - 1; index >= 0; index -= 1) {
        const record = records[index]
        if (record === undefined) continue
        try {
          removeFromPort(port, record)
        } catch (error) {
          console.error(
            `[bio-viewport] detach 移除 ${record.kind} provider ${record.id} 失败`,
            error,
          )
        }
      }
    }
  }

  return {
    attachHost,
    get attached() {
      return attachedPort !== null
    },
    registerSceneProvider(provider) {
      return registerProvider('scene', provider)
    },
    registerPickProvider(provider) {
      return registerProvider('pick', provider)
    },
    registerOverlayProvider(provider) {
      return registerProvider('overlay', provider)
    },
    registerSceneMeshSource(source) {
      return registry.register(source)
    },
    sceneMesh() {
      return registry.snapshot()
    },
    onSceneMeshChange(listener) {
      return registry.subscribe(listener)
    },
  }
}
