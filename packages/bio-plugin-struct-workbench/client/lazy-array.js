/**
 * 惰性数组视图：`length` 已知、元素按需计算。
 *
 * ## 为什么需要它
 *
 * 10 万构件的文档确实在内存里（`document.members` 就是一个 10 万项数组），
 * 但**界面一次只显示几十行**。如果构件表先把 10 万个 `cells` 数组都构造出来，
 * 卡死浏览器的就不只是 DOM——JSON 形状的对象分配同样要几百毫秒到数秒。
 *
 * 这个模块提供一个"看起来像数组"的代理：
 *
 * ```js
 * const rows = createLazyArray(100000, (index) => buildRow(index))
 * rows.length      // 100000（不构造任何行）
 * rows[42]         // 只构造第 42 行
 * rows.find(...)   // 调用方主动遍历时才逐行构造（内置方法走代理的 get/has）
 * ```
 *
 * ## 边界与陷阱（刻意写清楚）
 *
 * - **只用于"按 index 读"与数组迭代方法**（`map` / `find` / `filter` / `every` /
 *   `forEach` / `for…of`）。不要 `JSON.stringify(rows)` 或 `{...rows}`：那会
 *   把 10 万项一次性物化——这跟本文件要避免的事正好相反。
 * - `Object.keys(rows)` 是空数组：键不在代理对象自身上，元素是计算出来的。
 * - `Array.isArray(rows)` 为 `true`（代理目标是真数组），所以调用方不必特判。
 * - 每次读同一个 index 都会重新计算，不做缓存：缓存 10 万项等于把惰性作废；
 *   虚拟列表只在可见行上读，重复计算量可以忽略。
 *
 * @template T
 * @param {number} length 逻辑长度（非有限/负数按 0 处理）
 * @param {(index: number) => T} at 按 index 计算元素；只在真正读取时调用
 * @returns {T[]}
 */
export function createLazyArray(length, at) {
  if (typeof at !== 'function') {
    throw new TypeError('createLazyArray 需要一个 (index) => value 回调')
  }
  const size = Number.isFinite(length) && length > 0 ? Math.floor(length) : 0

  /** @type {T[]} */
  const target = []

  return new Proxy(target, {
    get(object, property, receiver) {
      if (property === 'length') return size
      if (typeof property === 'string') {
        const index = Number(property)
        // 只认规范的非负整数下标；`'01'`、`'1.5'` 之类走到原型上，避免误判。
        if (Number.isInteger(index) && index >= 0 && String(index) === property) {
          return index < size ? at(index) : undefined
        }
      }
      return Reflect.get(object, property, receiver)
    },
    has(object, property) {
      if (property === 'length') return true
      if (typeof property === 'string') {
        const index = Number(property)
        if (Number.isInteger(index) && index >= 0 && String(index) === property) {
          return index < size
        }
      }
      return Reflect.has(object, property)
    },
  })
}
