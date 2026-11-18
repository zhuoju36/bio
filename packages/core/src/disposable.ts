/**
 * 资源释放句柄。
 *
 * 平台刻意**不**依赖 `Symbol.dispose` / `lib.esnext.disposable`：
 * 契约包需要能在 Node 18、浏览器与旧构建链上被引用，
 * 因此这里定义一个等价的最小接口。
 */
export interface Disposable {
  dispose(): void
}

/** 创建一个幂等的释放句柄。重复调用 `dispose()` 只会真正释放一次。 */
export function createDisposable(release: () => void): Disposable {
  let released = false
  return {
    dispose() {
      if (released) return
      released = true
      release()
    },
  }
}
