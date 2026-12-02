/**
 * provider 的**对象所有权作用域**（Phase 5）。
 *
 * 为什么需要它：一个领域的场景 provider 往往一次建几十/几百个 three 对象
 * （组、几何、材质、贴图、DOM 节点）。如果每个 provider 自己散着写
 * `dispose()`，会出现两类事故：
 *  1. 漏释放——重建/切换工作区后显存缓慢上涨；
 *  2. 双重释放——provider 与宿主各持一份引用，同一份几何被 dispose 两次。
 *
 * 这里提供一个**只关心 `dispose()`** 的通用登记表（不 import three，也不
 * 关心资源类型）：
 *  - `add(resource)`：登记一次（同一对象重复登记只算一次，天然防双释放）；
 *  - `release(resource)`：立即释放并从表里摘掉；返回是否在表里；
 *  - `dispose()`：按**登记的倒序**逐个释放（后建的对象先拆），幂等；
 *  - 销毁后再 `add()`：立刻释放该资源，绝不把"宿主已销毁"变成泄漏。
 *
 * 宿主为每个 provider 建一个独立 scope，`build` / `attach` 时传进去；provider
 * 移除或宿主销毁时，宿主先调 `provider.dispose()`（领域清理），再调
 * `scope.dispose()`（兜底释放 provider 登记过的资源）——顺序反过来会让
 * provider 的 `dispose()` 碰到已经释放的对象。
 */

/** 可释放资源的最小结构（three 的 geometry/material/texture/DOM 色的适配器都满足）。 */
export interface DisposableResource {
  dispose(): void
}

export interface ProviderOwnership {
  /** 仍登记在案的资源数量。 */
  readonly size: number
  /** 是否已释放；释放后登记的资源会立即被释放。 */
  readonly disposed: boolean
  /** 登记一个自有资源；重复登记同一对象只保留一次。 */
  add<T extends DisposableResource>(resource: T, label?: string): T
  /** 立即释放并摘掉；返回该资源是否原本登记在案。 */
  release(resource: DisposableResource): boolean
  /** 资源是否仍登记在案。 */
  has(resource: DisposableResource): boolean
  /** 按登记倒序释放全部资源；幂等。 */
  dispose(): void
}

interface OwnershipEntry {
  readonly resource: DisposableResource
  readonly label: string
}

/**
 * 创建所有权作用域。
 *
 * 释放顺序与 `dispose()` 的"后进先出"一致：后建的对象可能引用先建的材质/
 * 几何，先拆后建的才安全。
 */
export function createProviderOwnership(): ProviderOwnership {
  const entries: OwnershipEntry[] = []
  const seen = new Set<DisposableResource>()
  let disposed = false

  return {
    get size() {
      return entries.length
    },
    get disposed() {
      return disposed
    },
    add(resource, label) {
      if (disposed) {
        // 宿主已销毁：调用方仍可能在迟到的回调里登记资源。立即释放，
        // 把"忘了检查生命周期"变成一次无害的 no-op，而不是泄漏。
        disposeResource(resource)
        return resource
      }
      if (seen.has(resource)) return resource
      seen.add(resource)
      entries.push({ resource, label: label ?? 'resource' })
      return resource
    },
    release(resource) {
      if (!seen.has(resource)) return false
      seen.delete(resource)
      const index = entries.findIndex((entry) => entry.resource === resource)
      if (index !== -1) entries.splice(index, 1)
      disposeResource(resource)
      return true
    },
    has(resource) {
      return seen.has(resource)
    },
    dispose() {
      if (disposed) return
      disposed = true
      // 收集错误但**继续释放**：一个贴图 dispose 抛错不能留下其余显存。
      let firstError: unknown = null
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]
        if (entry === undefined) continue
        try {
          entry.resource.dispose()
        } catch (error) {
          if (firstError === null) firstError = error
        }
      }
      entries.length = 0
      seen.clear()
      if (firstError !== null) throw firstError
    },
  }
}

function disposeResource(resource: DisposableResource): void {
  try {
    resource.dispose()
  } catch {
    // 兜底释放不应把生命周期推进卡死：资源已经不可用，吞掉这一次错误。
  }
}
