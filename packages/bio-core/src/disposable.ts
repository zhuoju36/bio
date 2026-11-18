/**
 * 资源释放句柄。
 *
 * 刻意设计为**可调用对象**：既支持 `handle.dispose()`（VS Code 风格），
 * 又支持 `handle()`（Cordis / disposable-land 风格）。
 *
 * "可调用"这一点很重要——Cordis 的 `ctx.effect()` 要求执行函数返回一个
 * **函数**形式的释放器；若平台契约只提供对象形式，
 * 每个插件都得写一遍适配代码。
 *
 * 平台**不**依赖 `Symbol.dispose` / `lib.esnext.disposable`：
 * 契约包需要能在 Node 18、浏览器与旧构建链上被引用。
 */
export interface Disposable {
  /** 以函数形式释放（Cordis `ctx.effect` 的期望形态）。 */
  (): void
  /** 以方法形式释放。 */
  dispose(): void
}

/** 创建一个幂等的释放句柄。重复释放只会真正执行一次。 */
export function createDisposable(release: () => void): Disposable {
  let released = false
  const dispose = (): void => {
    if (released) return
    released = true
    release()
  }
  return Object.assign(() => dispose(), { dispose })
}
