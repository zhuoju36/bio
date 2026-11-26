/**
 * 统一的样式注入器（P0）。
 *
 * 背景：P0 之前每个包各自 `document.createElement('style')` + `append`：
 * `shell.ts`、`ribbon.ts`、`dialog.ts`、AI / files 面板、demo 的
 * `workspace-roots.js` 各写一份。带来的问题不是"多几行代码"，而是：
 *
 *  - **重复注入**：同一文档里创建两个外壳时，`<style>` 出现两次，样式表翻倍；
 *  - **卸载语义不一致**：有的在 `destroy()` 移除、有的随根节点被清掉、
 *    有的（AI 面板）干脆不移除；
 *  - **测试替身不统一**：每个测试各自实现 `createElement/append/remove`，
 *    迁移一个 API 就要改五份替身。
 *
 * 这里只做一件事：**按 id 幂等注入一段 CSS**。契约刻意很小：
 *
 *  - `id` 是文档内唯一 id；已存在同 id 的元素时**不重复插入、不覆盖内容**，
 *    返回 `undefined`（调用方不是这段样式的所有者，不应移除它）；
 *  - 首次注入返回 `dispose()`，调用方在销毁时执行它；重复调用 `dispose()` 安全；
 *  - 可以注入自定义 `document`（测试用），不依赖全局；
 *  - 没有 `document`（SSR / Node 纯函数调用）时返回 `undefined`，**不抛异常**。
 *
 * 为什么用 `document.getElementById` 而不是模块级 Map：同一份页面里可能同时
 * 有多个模块副本（浏览器里 bio-ui 与插件各自打包），模块级 Map 各存各的，
 * 起不到"全文档只注入一次"的作用；DOM 才是跨模块共享的真相。
 */

/** `injectStylesOnce` 返回的卸载函数。 */
export type StylesDisposer = () => void

/** `injectStylesOnce` 的选项。 */
export interface InjectStylesOptions {
  /** 注入目标文档；缺省用全局 `document`。测试传替身文档。 */
  readonly doc?: Document
}

/** 解析目标文档；没有 DOM 的环境返回 undefined。 */
function resolveDocument(explicit: Document | undefined): Document | undefined {
  if (explicit !== undefined) return explicit
  // 不直接写 `typeof document`：TypeScript 的 DOM lib 会把 document 当常量，
  // SSR 下它在运行时不存在的分支需要显式从 globalThis 取。
  return (globalThis as { document?: Document }).document
}

/**
 * 注入器写到元素上的引用计数。
 *
 * 为什么不是模块级 Map：同一文档里可能有多个模块副本（bio-ui 与插件各自
 * 打包），模块级计数各存各的。挂在 DOM 元素上才能跨副本共享；用字符串
 * 属性名而不是 Symbol，也是因为 Symbol 在跨副本时不是同一个。
 */
interface StyleElementWithRefs extends HTMLStyleElement {
  __bioStyleRefCount?: number
}

/**
 * 造一个卸载函数：计数减到 0 才真正移除。
 *
 * 这样"两个外壳共用一份样式"时，先销毁的那个不会把另一个正在用的样式删掉。
 */
function makeDisposer(style: HTMLStyleElement): StylesDisposer {
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    const counted = style as StyleElementWithRefs
    const refs = counted.__bioStyleRefCount ?? 0
    if (refs <= 1) {
      counted.__bioStyleRefCount = 0
      style.remove()
      return
    }
    counted.__bioStyleRefCount = refs - 1
  }
}

/**
 * 向文档注入一段样式，按 `id` 保证只注入一次。
 *
 * 引用计数语义：每次调用都返回一个 `dispose()`（同 id 的后续调用只增加计数，
 * 不重复插入）；计数归零才移除。**不是本注入器插入的同 id 元素**（没有
 * `__bioStyleRefCount` 标记）不会被接管，返回 `undefined`，不覆盖也不移除。
 *
 * @param id 文档内唯一的 style id（建议带命名空间，如 `bio-ui.shell`）。
 * @param css 样式文本。
 * @param options 自定义文档。
 * @returns 本次真正插入或接管引用时返回卸载函数；已有外部同 id 元素、
 *          或没有 DOM 时返回 `undefined`。
 */
export function injectStylesOnce(
  id: string,
  css: string,
  options?: InjectStylesOptions,
): StylesDisposer | undefined {
  if (typeof id !== 'string' || id.trim() === '') {
    throw new TypeError('injectStylesOnce: id must be a non-empty string')
  }
  if (typeof css !== 'string') {
    throw new TypeError('injectStylesOnce: css must be a string')
  }

  const doc = resolveDocument(options?.doc)
  if (doc === undefined) return undefined

  // 已存在同 id：若元素由本注入器插入（带引用计数），增加计数并返回
  // dispose；否则视为别人的样式——不覆盖、不移除。
  const existing = doc.getElementById(id)
  if (existing !== null) {
    const counted = existing as StyleElementWithRefs
    if (typeof counted.__bioStyleRefCount !== 'number') return undefined
    counted.__bioStyleRefCount += 1
    return makeDisposer(counted)
  }

  const style = doc.createElement('style')
  style.id = id
  style.textContent = css
  ;(style as StyleElementWithRefs).__bioStyleRefCount = 1

  // `head` 在合法 HTML 文档里一定存在；极端替身/残缺文档退到根元素。
  // 两者都没有时放弃注入（比抛异常更适合"组件在奇怪宿主里也能装配"）。
  const parent = doc.head ?? doc.documentElement
  if (parent === null || parent === undefined) return undefined
  parent.appendChild(style)

  return makeDisposer(style)
}
