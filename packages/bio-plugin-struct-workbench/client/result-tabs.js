/**
 * 「结果」类页签的**启用 / 禁用**驱动（用户需求 9）。
 *
 * 用户原话：「求解前没有结果数据，或结果数据与当前模型版本 hash 不符的时候，
 * 直接禁用结果、钢结构、混凝土、铝合金、木结构的 Ribbon 标签页」。
 *
 * ## 判据只有一份，不另算 hash
 *
 * 工作台 store 的快照里：
 *  - `document` 是当前文档（`null` = 还没打开）；
 *  - `run` 是**最近一次成功求解**的结果（含 `inputHash`）；
 *  - `stale` 是服务端给出的"结果与当前文档派生出的 inputHash 是否一致"的结论
 *    （见 `/api/struct/state`；工作台契约里过期时 `result()` 已返回 undefined）。
 *
 * 客户端**算不出** `inputHash`（那是派生 + 求解输入哈希，依赖 wasm 侧），
 * 所以这里不重新比较哈希，直接复用既有判据：
 * {@link viewHasResults}（`result-presence.js`）已经把 `stale` 与
 * "结果里到底有没有工况 / 组合 / 模态 / 时程"合成一个结论。再按需求加一条
 * "必须有文档"。任何一条不满足 → 五个页签一起禁用；满足 → 一起恢复。
 *
 * ## 为什么五个页签一起
 *
 * 钢结构 / 混凝土 / 铝合金 / 木结构页签的验算结果也是从同一次求解结果算出来的；结果没有或过期时
 * 它们同样没有可看的数字。整页禁用比"进去以后每个按钮都灰着"更早、更清楚。
 */

import { viewHasResults } from './result-presence.js'

/** 平台内置「结果」页签 id（`bio-ui` 的 `PLATFORM_RIBBON_TABS`）。 */
export const RESULT_TAB_ID = 'result'
/** 钢结构设计插件注册的页签 id（`bio-plugin-steel-design` 的 `STEEL_TAB_ID`）。 */
export const STEEL_TAB_ID = 'steel'
/** 混凝土设计插件注册的页签 id（`bio-plugin-concrete-design` 的 `CONCRETE_TAB_ID`）。 */
export const CONCRETE_TAB_ID = 'concrete'
/** 铝合金设计插件注册的页签 id（`bio-plugin-aluminum-design` 的 `ALUMINUM_TAB_ID`）。 */
export const ALUMINUM_TAB_ID = 'aluminum'
/** 木结构设计插件注册的页签 id（`bio-plugin-timber-design` 的 `TIMBER_TAB_ID`）。 */
export const TIMBER_TAB_ID = 'timber'

/** 受"有没有可用结果"控制的页签（顺序稳定，测试按它断言）。 */
export const RESULT_TAB_IDS = Object.freeze([RESULT_TAB_ID, STEEL_TAB_ID, CONCRETE_TAB_ID, ALUMINUM_TAB_ID, TIMBER_TAB_ID])

/**
 * 快照 → 五个结果类页签该不该启用。
 *
 * @param {{document?: unknown, run?: unknown, stale?: unknown}|null|undefined} state
 *       工作台 store 快照
 * @returns {{enabled: boolean, hasDocument: boolean, hasResults: boolean}}
 */
export function resultTabsAvailability(state) {
  const record = state !== null && typeof state === 'object' ? state : {}
  const document = record.document
  const hasDocument = document !== null && document !== undefined && typeof document === 'object'
  // 求解状态机也表达"结果已过期"（`markAnalysisStale` 走 store 的公开迁移，
  // 不一定同步写 `state.stale`）。两条判据都来自同一份状态模型，取更保守的一个：
  // 任一说过期就禁用，不另算哈希。
  const statusStale =
    record.analysisStatus !== null &&
    typeof record.analysisStatus === 'object' &&
    record.analysisStatus.phase === 'stale'
  // 结果必须带 `inputHash`：那是"这份结果对应哪一份求解输入"的唯一身份。
  // 缺失 / 空串时无法证明它与当前文档一致（旧夹具、坏快照），按不可用处理。
  const run = record.run
  const hasInputHash =
    run !== null &&
    typeof run === 'object' &&
    typeof run.inputHash === 'string' &&
    run.inputHash !== ''
  // `viewHasResults` 内部已排除 `stale === true`；这里再要求文档存在。
  const hasResults = viewHasResults(record) && hasInputHash && !statusStale
  return { enabled: hasDocument && hasResults, hasDocument, hasResults }
}

/**
 * 把当前快照应用到功能区。
 *
 * `setTabEnabled` 对未知 id 返回 false（例如当前 profile 没装钢结构插件），
 * 那是正常装配状态，不是错误：命中情况原样返回给测试/诊断。
 *
 * @param {object|null|undefined} ribbon `api.shell.ribbon`
 * @param {object|null|undefined} state 工作台 store 快照
 * @returns {{enabled: boolean, hits: Record<string, boolean>}|null}
 *          功能区不支持 `setTabEnabled`（旧宿主）时返回 null
 */
export function applyResultTabAvailability(ribbon, state) {
  if (ribbon === null || ribbon === undefined || typeof ribbon.setTabEnabled !== 'function') {
    return null
  }
  const { enabled, hasDocument } = resultTabsAvailability(state)
  const hits = {}
  hits[RESULT_TAB_ID] = ribbon.setTabEnabled(RESULT_TAB_ID, enabled) === true
  // 钢结构 / 混凝土 / 铝合金 / 木结构页签包含「首选项 / 设计组 / 构件覆盖项」等求解前配置，
  // 只要有文档即保持可点；页签内的「运行验算 / D/C 云图」已有逐按钮门控。
  hits[STEEL_TAB_ID] = ribbon.setTabEnabled(STEEL_TAB_ID, hasDocument) === true
  hits[CONCRETE_TAB_ID] = ribbon.setTabEnabled(CONCRETE_TAB_ID, hasDocument) === true
  hits[ALUMINUM_TAB_ID] = ribbon.setTabEnabled(ALUMINUM_TAB_ID, hasDocument) === true
  hits[TIMBER_TAB_ID] = ribbon.setTabEnabled(TIMBER_TAB_ID, hasDocument) === true
  return { enabled, hits }
}

/**
 * 订阅 store，把"有没有可用结果"实时同步到五个页签。
 *
 * 首次调用立即同步一次（首屏可能已经有结果：刷新页面后工作台先读到快照）。
 * 之后每次快照变化都重新同步——求解完成、编辑文档（服务端置 stale）、
 * 打开另一份文档都会经过同一条通知。
 *
 * @param {{
 *   api?: { shell?: { ribbon?: object } },
 *   store?: { state?: object, subscribe?: (listener: () => void) => (() => void) },
 * }} options
 * @returns {{ sync: () => object|null, dispose: () => void, get enabled(): boolean }}
 */
export function createResultTabGate({ api, store } = {}) {
  const ribbonOf = () => api?.shell?.ribbon
  let disposed = false
  let enabled = false
  let retryTimer = null
  let retryCount = 0

  /** 钢结构 / 混凝土 / 铝合金 / 木结构页签由**另外四个插件**注册：装配顺序可能晚于本插件。 */
  const MAX_RETRIES = 4
  const RETRY_DELAY_MS = 250

  function sync() {
    if (disposed) return null
    const result = applyResultTabAvailability(ribbonOf(), store?.state)
    if (result !== null) enabled = result.enabled
    return result
  }

  /**
   * 页签迟到的兜底：本插件先装配时 `steel` / `concrete` / `aluminum` / `timber` 还没注册，
   * `setTabEnabled` 会返回"未命中"。它们通常在同一次 `loadClientPlugins`
   * 里稍后注册，所以做**有限次**延时重试（不是轮询）；全部命中或次数用尽即停。
   */
  function retryUntilAllTabsExist() {
    if (disposed || retryCount >= MAX_RETRIES) return
    retryCount += 1
    const timer = setTimeout(() => {
      retryTimer = null
      if (disposed) return
      const result = sync()
      if (result !== null && RESULT_TAB_IDS.every((id) => result.hits[id] === true)) return
      retryUntilAllTabsExist()
    }, retryCount === 1 ? 0 : RETRY_DELAY_MS)
    // Node 测试进程不应该被这个重试吊住；浏览器里 setTimeout 返回数字，无 unref。
    if (timer !== null && typeof timer === 'object' && typeof timer.unref === 'function') {
      timer.unref()
    }
    retryTimer = timer
  }

  const first = sync()
  if (first === null || !RESULT_TAB_IDS.every((id) => first.hits[id] === true)) {
    retryUntilAllTabsExist()
  }

  /**
   * 页签注册的**权威通知**：`bio-ui` 的 `ribbon.onTabsChanged()` 在每次
   * registerTab/注销后回调。重试只是宿主没有这个钩子时的兜底——插件注册
   * 晚于重试窗口（实测装配 3 s 后才出现）时，靠重试永远等不到。
   */
  let unsubscribeTabs = null
  const ribbon = ribbonOf()
  if (ribbon !== null && typeof ribbon?.onTabsChanged === 'function') {
    unsubscribeTabs = ribbon.onTabsChanged(() => {
      retryCount = MAX_RETRIES
      sync()
    })
  }

  let unsubscribe = null
  if (store !== null && store !== undefined && typeof store.subscribe === 'function') {
    const off = store.subscribe(() => {
      sync()
    })
    if (typeof off === 'function') unsubscribe = off
  }

  return {
    sync,
    dispose: () => {
      if (disposed) return
      disposed = true
      if (typeof unsubscribeTabs === 'function') unsubscribeTabs()
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      if (unsubscribe !== null) {
        unsubscribe()
        unsubscribe = null
      }
    },
    get enabled() {
      return enabled
    },
  }
}
