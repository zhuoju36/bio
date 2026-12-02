/**
 * 结构插件对**其它客户端插件**公开的结果视图切换 API（P331）。
 *
 * ## 为什么需要这一层
 *
 * P326 之后，专业插件的 D/C 云图已经能注册成通用 provider，在三维视口里按数值
 * 着色。但专业插件自己的 Ribbon 按钮（`steel.cloud` / `concrete.cloud`）仍然只
 * 打开宽对话框：用户点了「D/C 云图」，看到的还是二维投影，而不是三维视口。
 *
 * 专业插件**不能 import** 基础插件的 store / 视口（跨包直接依赖会把基础包与
 * 专业插件绑死，也会破坏"禁用插件后基础照常"的约束）；基础包也**不能 import**
 * 专业插件。所以基础插件在自己的 `apply()` 里把本模块建的小对象挂到宿主
 * facade 的 `api.structResultView` 上：
 *
 * ```js
 * api.structResultView = { open(providerId), list() }
 * ```
 *
 * 专业插件按 `typeof api.structResultView?.open === 'function'` 探测，有就切
 * 三维视图、没有就退回原来的结果对话框——旧宿主无需升级。
 *
 * ## 契约
 *
 * - `open(providerId)`：provider 已注册时选中它并切到 `resultView = 'resultColor'`，
 *   返回 `true`；provider 不存在 / 参数坏 / store 不合作返回 `false`，**不改任何
 *   状态**（不能出现"视图切了但没有数据源"的中间态）。它**不**求解、不拉数据，
 *   过期/无结果由 provider 自己返回 `null`，视口显示可操作提示。
 * - `list()`：当前已注册 provider 的只读摘要（`{id, label, group, unit}`），
 *   按功能区的显示顺序（`order` + 注册顺序）。专业插件可以据此判断自己的
 *   provider 是否真的可用，而不是只看到 API 存在就切。
 * - `ready(providerId)`（P333）：provider 当前是否能对**当前求解上下文**给出
 *   非空数据。专业插件运行验算后可以等它变 true 再 `open`，避免"视图切过去
 *   但 provider 的 state 还没刷回来"时闪一条"暂无结果"提示。
 *
 * 本模块**不 import three / DOM**，store 以参数注入，因此可以在
 * `node --test` 里直接钉住；`index.js` 只负责把实例挂到 facade。
 */

import {
  getResultColorProvider,
  labelOfResultColorProvider,
  listResultColorProviders,
} from './result-color.js'

/** facade 上公开的键名（专业插件只认这个字符串）。 */
export const STRUCT_RESULT_VIEW_API_KEY = 'structResultView'

/**
 * 建一个结果视图切换 API。
 *
 * @param {{
 *   store: {
 *     setResultColorProvider?: (id: string) => boolean,
 *     setResultView?: (view: string) => void,
 *   },
 *   providers?: {
 *     get?: (id: string) => object|null,
 *     list?: () => object[],
 *   },
 * }} [options]
 * @returns {{
 *   open: (providerId: unknown) => boolean,
 *   list: () => Array<object>,
 *   ready: (providerId: unknown) => boolean,
 * }}
 */
export function createStructResultViewApi({ store, providers } = {}) {
  const getProvider =
    typeof providers?.get === 'function' ? providers.get : getResultColorProvider
  const listProviders =
    typeof providers?.list === 'function' ? providers.list : listResultColorProviders

  const list = () =>
    listProviders().map((provider) => ({
      id: typeof provider?.id === 'string' ? provider.id : '',
      label: labelOfResultColorProvider(provider),
      group: typeof provider?.group === 'string' ? provider.group : null,
      unit: typeof provider?.unit === 'string' ? provider.unit : null,
    }))

  const open = (providerId) => {
    if (typeof providerId !== 'string' || providerId === '') return false
    if (typeof store?.setResultColorProvider !== 'function') return false
    if (typeof store?.setResultView !== 'function') return false
    // 只认**已注册**的 provider：跨插件调用不信任输入，也不能落到一个
    // "看起来切了、其实没有数据源"的状态（与 store.setResultColorProvider 同口径）。
    if (getProvider(providerId) === null) return false
    try {
      // 先选 provider 再切视图：首帧着色与色条标题都用对提供者。
      store.setResultColorProvider(providerId)
      store.setResultView('resultColor')
      return true
    } catch (error) {
      // store 的异常（极少见：视图状态被外部改坏）不能让专业插件按钮炸掉；
      // 返回 false 让调用方退回旧结果对话框。
      console.warn('[bio-plugin-struct] 切换三维结果视图失败', error)
      return false
    }
  }

  /**
   * provider 当前是否给得出数据。
   *
   * 专业插件用它做"运行完成 → 等数据就绪 → 再切视图"的同步点：provider 的
   * 缓存刷新是异步的，太早切会闪一条"暂无结果"。读不到上下文/抛错一律 false
   * （宁可多等一帧，也不把空数据当成已就绪）。
   */
  const ready = (providerId) => {
    if (typeof providerId !== 'string' || providerId === '') return false
    const provider = getProvider(providerId)
    if (provider === null || typeof provider.get !== 'function') return false
    if (typeof store?.resultColorContext !== 'function') return false
    try {
      const payload = provider.get(store.resultColorContext())
      return payload !== null && payload !== undefined
    } catch {
      return false
    }
  }

  return { open, list, ready }
}

/**
 * 把 API 挂到宿主 facade 上，返回注销函数（只在键仍归自己时删除）。
 *
 * 用 `api` 对象上的显式键而不是扩充 `ClientPluginApi` 类型：这是基础结构插件
 * 对宿主的**单点扩展**，与 `structInitialGeometry` 同一做法；专业插件用
 * `typeof` 探测，旧宿主没有这个键时走回退路径。
 *
 * @param {object} api 宿主 facade
 * @param {ReturnType<typeof createStructResultViewApi>} resultViewApi
 * @returns {() => void}
 */
export function installStructResultViewApi(api, resultViewApi) {
  if (api === null || typeof api !== 'object') return () => {}
  api[STRUCT_RESULT_VIEW_API_KEY] = resultViewApi
  return () => {
    if (api[STRUCT_RESULT_VIEW_API_KEY] === resultViewApi) {
      delete api[STRUCT_RESULT_VIEW_API_KEY]
    }
  }
}
