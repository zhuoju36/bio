/**
 * 结构插件侧的**信息回执通道**。
 *
 * ## 两条来源，一个出口
 *
 * 需要"顶部居中短回声"的非操作性信息来自两处：
 *
 *  - **本插件自己的显示开关**（`settings.js`）：`showLoads` / `showSupports` /
 *    `showLabels` / `showGrid` / 显示模式等只是视图偏好，改完不需要下一步；
 *  - **其它客户端插件**（工作台的手动锁/解锁、求解后自动锁）：它们没有视口
 *    引用，也不想 import 依赖 three 的视口模块，于是派发窗口事件
 *    `bio:struct-info`（`detail = { message, tone?, handled }`，见
 *    `bio-plugin-struct-workbench/client/announce.js`）。
 *
 * ## 严重程度（P160）
 *
 * `tone` 只接受 `info | warn | error`，缺省 / 非法值按 info；它沿同一条出口
 * 交给画布 toast，由 `dataset.tone` + CSS token 决定绿/黄/红。事件 detail
 * 是跨包边界，所以这里和消息一样要容忍畸形值，不能因为 `tone: 42` 抛错。
 *
 * 出口只有一个：`index.js` 在装配时注入 `toastResult`——有视口走顶部
 * `.bio-vtoast`，视口没挂载就退回 `api.notify`。本模块只做路由，不 import
 * 视口/DOM，Node 单测能用替身断言"事件 → toast"这条链。
 *
 * ## 为什么监听要在 dispose 时摘掉
 *
 * 插件重挂（换 profile / 重开工作区）会再 `apply()` 一次；旧监听不摘就会让
 * 同一个回执弹两次 toast。`index.js` 把 `removeEventListener` 放进 disposers。
 *
 * ## `handled` 必须等显示成功才置 true
 *
 * 派发方据此决定是否退回平台通知。注入的通道抛错（或没注入）时保持 false，
 * 让工作台自己补一条 `.bio-toast`——宁可多一条可见提示，也不要静默成功。
 */

/** 跨插件信息回执事件名（与工作台 `announce.js` 逐字一致）。 */
export const STRUCT_INFO_EVENT = 'bio:struct-info'

/**
 * 当前信息回执出口。`null` = 还没注入（插件尚未装配 / Node 测试）。
 *
 * 不默认成空函数：没出口时必须返回 false，派发方才好退回平台通知——
 * 静默吞掉一条"模型已锁定"比多弹一个右下角更糟。
 *
 * @type {((message: string) => void)|null}
 */
let infoNotice = null

/**
 * 注入信息回执出口（`index.js` 接顶部 toast；测试接记录函数）。
 *
 * @param {unknown} fn `(message: string) => void`；非函数重置为空出口（回执返回 false）
 * @returns {void}
 */
export function installInfoNotice(fn) {
  infoNotice = typeof fn === 'function' ? fn : null
}

/**
 * 显示一条信息回执。
 *
 * @param {unknown} message 空串 / 非字符串忽略（与 `bio-viewport` 的 `overlay.ts` 同一口径）
 * @param {unknown} [tone] 严重程度（info / warn / error；缺省或非法值按 info）
 * @returns {boolean} 出口是否接受了这条消息
 */
export function notifyInfo(message, tone = 'info') {
  if (typeof message !== 'string' || message.trim() === '') return false
  if (infoNotice === null) return false
  const resolved = tone === 'warn' || tone === 'error' ? tone : 'info'
  try {
    infoNotice(message, resolved)
    return true
  } catch (error) {
    // 通道坏了不能影响动作本身（显示开关/锁已经生效），但要留下可排查的痕迹。
    console.warn('[bio-plugin-struct] 顶部信息回执失败', error)
    return false
  }
}

/**
 * 处理一条来自窗口的 `bio:struct-info` 事件。
 *
 * `event.detail` 是跨包边界，可能来自旧版本或被手工构造：缺字段 / 非对象 /
 * 空消息一律当作没收到，不抛异常。真的显示了才置 `handled`。
 *
 * @param {{detail?: unknown}|null|undefined} event
 * @returns {boolean} 是否承接
 */
export function handleStructInfo(event) {
  const detail = event?.detail
  if (detail === null || typeof detail !== 'object') return false
  const message = typeof detail.message === 'string' ? detail.message : ''
  if (message.trim() === '') return false
  const tone = detail.tone === 'warn' || detail.tone === 'error' ? detail.tone : 'info'
  if (notifyInfo(message, tone) !== true) return false
  detail.handled = true
  return true
}

/**
 * 把 `bio:struct-info` 监听挂到窗口上，返回摘除函数。
 *
 * 没有可用窗口（Node 测试 / 嵌入式宿主）时什么都不做——返回空操作，调用方
 * 不必判断环境。
 *
 * @param {{addEventListener?: Function, removeEventListener?: Function}|null|undefined} targetWindow
 * @param {(event: unknown) => boolean} [handler] 缺省 {@link handleStructInfo}
 * @returns {() => void}
 */
export function listenStructInfo(targetWindow, handler = handleStructInfo) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.addEventListener !== 'function'
  ) {
    return () => {}
  }
  const listener = (event) => {
    try {
      handler(event)
    } catch (error) {
      // 回执失败不能冒泡成全局 error（跨包事件处理器里抛错会污染宿主控制台）。
      console.warn('[bio-plugin-struct] 处理信息回执事件失败', error)
    }
  }
  targetWindow.addEventListener(STRUCT_INFO_EVENT, listener)
  return () => targetWindow.removeEventListener?.(STRUCT_INFO_EVENT, listener)
}
