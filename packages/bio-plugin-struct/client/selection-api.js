/**
 * 结构插件对**其它客户端插件**公开的「当前选择」只读 API（P333）。
 *
 * 专业插件（钢结构 / 混凝土）的筛选里有一维是「当前选中构件」。它们不能
 * import 基础结构插件的 store（跨包直接依赖会把基础包与专业插件绑死，也会
 * 破坏"禁用插件后基础照常"的约束），基础包也不能反过来 import 专业插件。
 * 因此基础插件在 `apply()` 里把本模块建的小对象挂到宿主 facade 的
 * `api.structSelection` 上：
 *
 * ```js
 * api.structSelection = { members() }
 * ```
 *
 * 专业插件按 `typeof api.structSelection?.members === 'function'` 探测；旧宿主
 * 没有这个键时退回「全部构件」（不能把"没有 API"当成"没有选中"而筛出空表）。
 *
 * ## 契约
 *
 * - `members()`：返回当前选中的构件 id 数组（新数组，按选择顺序）；没有
 *   选择时返回 `[]`。不返回结点/连接：本 API 只服务"按构件筛选"。
 * - 只读、同步、无副作用；不暴露 store / 视口 / 写入口。
 *
 * 本模块不 import three / DOM，store 以参数注入，因此可以在 `node --test`
 * 里直接钉住。
 */

/** facade 上公开的键名（专业插件只认这个字符串）。 */
export const STRUCT_SELECTION_API_KEY = 'structSelection'

/** 把任意 store 选择快照收敛成"正整数构件 id 数组"。 */
function normalizeMembers(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const members = []
  for (const entry of value) {
    const id = Number(entry)
    // 跨版本/坏数据不信任：非正整数、重复项都过滤，避免筛选条件里出现 NaN。
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    members.push(id)
  }
  return members
}

/**
 * 建一个选择只读 API。
 *
 * @param {{ store?: { selectedMembers?: unknown } }} [options]
 * @returns {{ members: () => number[] }}
 */
export function createStructSelectionApi({ store } = {}) {
  return {
    members() {
      try {
        return normalizeMembers(store?.selectedMembers)
      } catch {
        // 选择快照读取失败（极少见）：退回空集合，由调用方按"没有选中"处理。
        return []
      }
    },
  }
}

/**
 * 把 API 挂到宿主 facade 上，返回注销函数（只在键仍归自己时删除）。
 *
 * 与 `installStructResultViewApi` 同一做法：显式键 + `typeof` 探测，
 * 旧宿主没有这个键时专业插件走回退路径。
 *
 * @param {object} api 宿主 facade
 * @param {ReturnType<typeof createStructSelectionApi>} selectionApi
 * @returns {() => void}
 */
export function installStructSelectionApi(api, selectionApi) {
  if (api === null || typeof api !== 'object') return () => {}
  api[STRUCT_SELECTION_API_KEY] = selectionApi
  return () => {
    if (api[STRUCT_SELECTION_API_KEY] === selectionApi) {
      delete api[STRUCT_SELECTION_API_KEY]
    }
  }
}
