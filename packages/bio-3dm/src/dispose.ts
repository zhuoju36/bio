/**
 * rhino3dm（Embind/wasm）对象的显式释放。
 *
 * rhino3dm 的 `File3dm` / 几何 / 表 / 属性等对象在 wasm 堆上持有 C++ 指针。
 * 它们虽然挂了 `FinalizationRegistry`，但 GC 时机不可控：批量导入/导出时
 * 峰值内存会按"创建过多少对象"累积，而不是按"同时还在用多少对象"。
 *
 * 这里用一个**收集器**在 import/export 的作用域结束时逆序 `.delete()`：
 *
 *  - 先收集、最后统一释放：`file.objects().add(geometry, attributes)` 这类
 *    add 是否复制几何由 wasm 实现决定，提前释放有 use-after-free 风险；
 *  - 逆序释放：派生对象（对象/几何/列表）先于容器（table/file）释放；
 *  - 去重与容错：同一句柄被多处 track 只删一次；`delete()` 抛错不掩盖
 *    业务异常（正在抛出的原始错误优先）。
 *
 * `delete` 不在 rhino3dm 的 `.d.ts` 里（Embind 运行时才有），所以这里用
 * 结构类型探测，不去 `any` 整个模块。
 */

/** Embind 对象的最小表面：运行时存在 `delete()`，类型声明里没有。 */
export interface EmbindObject {
  delete?: () => void
}

/**
 * 对象释放收集器。
 *
 * 用法：
 * ```ts
 * const disposer = new EmbindDisposer()
 * const file = disposer.track(rhino.File3dm.fromByteArray(bytes))
 * try { ... } finally { disposer.dispose() }
 * ```
 */
export class EmbindDisposer {
  readonly #objects: EmbindObject[] = []
  readonly #seen = new Set<unknown>()

  /** 登记一个对象；没有 `delete()`（普通 JS 数组/数字）时原样返回。 */
  track<T>(value: T): T {
    if (value === null || value === undefined) return value
    if (typeof value !== 'object') return value
    const candidate = value as EmbindObject
    if (typeof candidate.delete !== 'function') return value
    if (this.#seen.has(value)) return value
    this.#seen.add(value)
    this.#objects.push(candidate)
    return value
  }

  /** 逆序释放全部登记对象；重复调用是空操作。 */
  dispose(): void {
    while (this.#objects.length > 0) {
      const object = this.#objects.pop()
      try {
        object?.delete?.()
      } catch {
        // 对象已被 wasm 释放 / 句柄失效：清理失败不能覆盖真正的业务错误。
      }
    }
    this.#seen.clear()
  }

  /** 当前登记数（测试/诊断用；不代表 wasm 实际存活对象数）。 */
  get size(): number {
    return this.#objects.length
  }
}
