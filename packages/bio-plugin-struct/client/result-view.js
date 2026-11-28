/**
 * 「请切换到某个结果视图」的窗口事件监听（P7.15）。
 *
 * 求解成功且**无 warning/error** 时，工作台（`bio-plugin-struct-workbench`）
 * 会派发 `bio:struct-result-view`，`detail = { view: 'deformation' }`：用户
 * 已经不需要再看日志摘要，直接看变形图比停在"求解完成"的对话框更接近下一步。
 *
 * ## 为什么是事件而不是 import 对方的 store
 *
 * 两个客户端插件互不依赖（换 profile 可能只装一个），跨包只走窗口事件——
 * 与 `bio:struct-show-table-tab` / `bio:struct-lock-changed` 同一套约定。
 * P159 起本插件不再派发 `{ component }` 让底栏结果表跟随视图：底栏结果表
 * 只有概览，这个事件只保留"工作台 → 本包切视图"一个方向。
 *
 * ## 为什么必须校验 view
 *
 * `store.setResultView` 只接受白名单里的值（`loads.js` 的 `RESULT_VIEWS`），
 * 但事件来自别的包/版本，不能假设载荷可信：缺字段、非字符串、拼错的视图名
 * 一律忽略（不落到某个"默认视图"，那会让画布显示用户没要求的东西）。
 */

import { RESULT_VIEWS } from './loads.js'
import { RESULT_VIEW_EVENT } from './view-commands.js'

export { RESULT_VIEW_EVENT }

/**
 * 从事件载荷里取出**合法**的结果视图名。
 *
 * @param {unknown} detail `event.detail`
 * @returns {string|undefined} 未知/畸形载荷返回 `undefined`
 */
export function resultViewOf(detail) {
  if (detail === null || typeof detail !== 'object') return undefined
  const view = detail.view
  if (typeof view !== 'string' || view === '') return undefined
  return RESULT_VIEWS.includes(view) ? view : undefined
}

/**
 * 监听结果视图事件并同步到 store。
 *
 * @param {{store?: object, targetWindow?: EventTarget|null}} [options]
 * @returns {() => void} 注销函数（重复调用安全）
 */
export function listenResultView({ store, targetWindow } = {}) {
  const noop = () => {}
  const target = targetWindow
  if (
    target === null ||
    target === undefined ||
    typeof target.addEventListener !== 'function' ||
    typeof target.removeEventListener !== 'function'
  ) {
    return noop
  }
  if (store === null || typeof store !== 'object' || typeof store.setResultView !== 'function') {
    return noop
  }

  const onEvent = (event) => {
    const view = resultViewOf(event?.detail)
    if (view === undefined) return
    try {
      store.setResultView(view)
    } catch (error) {
      // 切视图失败（视口未挂载等）不该影响结果数据；事件通道是单向增强。
      console.warn('[bio-plugin-struct] 结果视图事件处理失败', error)
    }
  }

  target.addEventListener(RESULT_VIEW_EVENT, onEvent)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    target.removeEventListener(RESULT_VIEW_EVENT, onEvent)
  }
}
