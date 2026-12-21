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
 *
 * ## 先还原视图，再进结果视图（P360）
 *
 * 事件到达时新求解结果已经落地（宿主先派发 `bio:struct-solved`，求解命令返回
 * 后才派发本事件）。如果直接 `setResultView`，上一份结果的附加显示会原样带进
 * 新结果：旧变形倍率 / 旧云图 / 旧荷载箭头 / 旧隐藏集合，相机也停在旧位置。
 * 所以先走一次状态清理的 `resetViewExtras({fitCamera:true})`
 * （清附加显示、回原始结构；这里额外请求相机 fit all），再切到目标视图；连续两次求解
 * 时第二次从干净画面开始。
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
      // P360：求解完成先「还原视图」再进结果视图。上一次的变形 / 内力 / 云图 /
      // 振型 / 荷载 / 隐藏与相机位置不能带进新结果——否则连续两次求解时第二次
      // 会看到"新位移 + 旧变形倍率 / 旧云图色阶 / 旧相机"。`resetViewExtras`
      // 清附加显示的状态口径与「还原视图」一致；`fitCamera` 让视口补一次 fit all
      // （F4 手动还原不再 fit，只有结果视图切换这条路径仍取景）；
      // 它自己会 emit 一次，随后 `setResultView` 再 emit 一次，顺序即
      // "先原始结构、再变形视图"。
      if (typeof store.resetViewExtras === 'function') {
        store.resetViewExtras({ fitCamera: true })
      }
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
