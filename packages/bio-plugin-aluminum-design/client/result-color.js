/**
 * 铝合金结构 D/C 结果的**通用云图 provider**（P326）。
 *
 * 基础结构插件（`bio-plugin-struct`）在三维视口里提供通用的"构件结果云图"
 * 注册表；本模块把「设计结果里每根构件的包络最大 D/C」注册进去，于是铝合金构件
 * 能像位移结果一样按数值着色、带色条与图例、与其它结果视图互斥切换。
 *
 * ## 解耦方向（硬约束）
 *
 * - 本文件只 import 基础插件**公开的客户端模块** `result-color.js`（注册 API）
 *   与 `units.js`（单位换算）——与 `dialogs.js` 已有做法一致；
 * - 基础插件的 6 个包**不** import 本插件；禁用本插件后客户端模块不加载，
 *   provider 随之消失，基础视口回到普通构件色（任务书硬约束）；
 * - provider **只产数据**：不碰 three / DOM，不画色条、不建材质。颜色映射、
 *   色条布局、顶点色都在基础视口里做。
 *
 * ## 结果过期判定（"不拿旧值着色"）
 *
 * 设计结果自带两个身份字段：`documentGuid` 与 `inputHash`（绑定本次求解）。
 * 基础侧每次取云图都会给出**当前**的 `{documentGuid, inputHash}`；这里逐项
 * 比对，任一不同都返回 `null`：
 *
 *  - 换了文档（打开另一个工作区）→ guid 不同；
 *  - 改了模型/重新求解（输入哈希变）→ hash 不同；
 *  - 服务端已经把结果判为过期（`state.result === null` / `resultStale`）→ null。
 *
 * 宁可整张云图消失（画布给出"暂无结果"），也不把上一份 D/C 留在新模型上——
 * 那会让用户按一个**不存在的验算结论**看颜色。
 *
 * ## 首版口径
 *
 * - **按构件**：`values` 是 `Map<构件 id, 包络最大 D/C>`，不按站、不按单元。
 *   `details` 另带控制组合/控制站/条文，供悬停与选中显示；
 * - 面 / 体块不在 `result.members` 里（铝合金结构设计只验算一维框架构件）：
 *   它们没有值，基础视口保留原色并提示"面/体块不参与按构件的云图"；
 * - 数据只来自 `GET /api/aluminum/state`（服务端权威），本模块不自行求解。
 */

import { t } from './i18n.js'
import {
  createResultColorPayload,
  notifyResultColorProvidersChanged,
  registerResultColorProvider,
  UTILIZATION_COLOR_NOTE,
  UTILIZATION_PALETTE,
  utilizationTicks,
} from '../bio-plugin-struct/result-color.js'

import { aluminumApi } from './api.js'
import { formatDc } from './logic.js'

/** provider 的稳定 id（也是功能区命令 `struct.result.color.aluminum-utilization` 的后缀）。 */
export const ALUMINUM_UTILIZATION_PROVIDER_ID = 'aluminum-utilization'

/** 功能区按钮 / 色条标题用的显示名（铝合金结构客户端的既有文案都是中文）。 */
export function aluminumUtilizationLabel() {
  return t('aluminum.ui.aluminum-d-c-utilization')
}

/** 量纲（只用于提示；D/C 无量纲）。 */
export const ALUMINUM_UTILIZATION_UNIT = 'D/C'

/**
 * 没有可用结果时的可操作提示（功能区的 warn toast）。
 *
 * 它由**铝合金结构插件自己**给出而不是基础侧拼一句泛泛的"暂无结果"：基础包
 * 不知道"铝合金结构验算"这个动作，也就不可能指路到「铝合金结构」页的「运行验算」。
 */
export function aluminumUtilizationEmptyHint() {
  return t('aluminum.ui.aluminum-d-c-cloud-map-no-result-available-click-run-design-check-on')
}

/** 是不是可用的有限数值。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 设计结果 → 通用云图 payload（纯函数，Node 测试直接钉住）。
 *
 * 每根构件取 `governing.dc`（包络最大 D/C）。没有 `governing` / D/C 非有限 /
 * 负数（逻辑上不可能，但跨版本数据不信任）的构件跳过，**不当 0**——把坏数据
 * 画成"利用率 0"是错误结论。
 *
 * 色阶范围固定 `[0, max]`：D/C 是非负量，0 = 无应力，用顺序色阶（蓝→红）。
 * 即使最小值不是 0 也不缩到 `[min, max]`——否则"最低 D/C 的构件"会显示成
 * 深蓝，用户会误以为它接近 0；工程上 D/C 的绝对位置（离 1.0 多远）才是要看的。
 *
 * @param {object|null|undefined} state `GET /api/aluminum/state` 的载荷
 * @returns {ReturnType<typeof createResultColorPayload>}
 */
export function buildAluminumUtilizationPayload(state) {
  if (state === null || state === undefined || typeof state !== 'object') return null
  // 服务端把过期结果直接置 null 并置 resultStale；两个字段都认，避免任一版本
  // 只给其中一个时把旧值画出来。
  if (state.resultStale === true) return null
  const result = state.result
  if (result === null || result === undefined || typeof result !== 'object') return null
  if (!Array.isArray(result.members)) return null

  const values = new Map()
  const details = new Map()
  for (const member of result.members) {
    if (member === null || typeof member !== 'object') continue
    const memberId = Number(member.memberId)
    if (!Number.isInteger(memberId) || memberId <= 0) continue
    const governing = member.governing
    if (governing === null || governing === undefined || typeof governing !== 'object') continue
    const dc = governing.dc
    if (!isFiniteNumber(dc) || dc < 0) continue
    values.set(memberId, dc)
    details.set(memberId, {
      dc,
      combination: typeof governing.combination === 'string' ? governing.combination : null,
      station: isFiniteNumber(governing.station) ? governing.station : null,
      checkId: typeof governing.checkId === 'string' ? governing.checkId : null,
      checkLabel: typeof governing.checkLabel === 'string' ? governing.checkLabel : null,
      provision: typeof governing.provision === 'string' ? governing.provision : null,
    })
  }
  // 没有任何一根构件算出 D/C：返回 null（基础视口显示"暂无结果"），不注册一张
  // 只有标题、没有颜色的空云图。
  if (values.size === 0) return null

  let maxDc = 0
  for (const dc of values.values()) maxDc = Math.max(maxDc, dc)
  const skipped =
    Array.isArray(result.skippedMembers) && result.skippedMembers.length > 0
      ? result.skippedMembers.length
      : 0
  const notes = []
  if (skipped > 0) notes.push(t('aluminum.ui.count-members-excluded-not-applicable-or-incomplete-data', { count: skipped }))
  // "面/体块不参与"由基础侧按几何判断后再补一句；这里只说铝合金结构自己的口径。
  notes.push(t('aluminum.ui.uses-each-member-s-envelope-maximum-d-c-not-per-station-element'))

  // 最大 D/C 只进脚注（让用户知道真实最大值），**不再**决定色阶上限：
  // 色阶固定 0–1，D/C>1 夹到红端；数字仍显示真实值。
  notes.push(t('aluminum.ui.max-d-c-dc', { dc: formatDc(maxDc) }))
  notes.push(UTILIZATION_COLOR_NOTE)
  return createResultColorPayload({
    min: 0,
    max: 1,
    palette: UTILIZATION_PALETTE,
    values,
    details,
    // ticks 由**小到大**给（基础侧会翻成从上到下）；固定 0 / 0.5 / 1.0，
    // 与 0–1 色阶一一对应（不再按本次最大值取中点）。
    legend: {
      title: aluminumUtilizationLabel(),
      ticks: utilizationTicks(),
      note: notes.join(' · '),
    },
    visible: true,
  })
}

/**
 * 建一个"随数据刷新"的 provider 实例。
 *
 * `get(context)` 是同步的：基础视口每帧重建时调用。异步数据由这里自己缓存：
 *
 *  - 注册时 + 收到铝合金结构/求解变化事件时 `refresh()` 拉一次 `/api/aluminum/state`；
 *  - 拉到后调用 `notifyResultColorProvidersChanged(id)`，基础视口据此重画；
 *  - 拉取失败**清空**缓存（不保留上一份：网络错误时宁可显示"暂无结果"，
 *    也不把旧 D/C 继续画在改了模型的工程上）。
 *
 * @param {{api?: {state: () => Promise<object>}, targetWindow?: EventTarget|null}} [options]
 * @returns {{
 *   provider: object,
 *   refresh: () => Promise<void>,
 *   dispose: () => void,
 *   snapshot: () => object|null,
 * }}
 */
export function createAluminumUtilizationProvider({ api = aluminumApi, targetWindow = globalThis } = {}) {
  /** 最近一次成功读取的 state（服务端权威；`null` = 没有/读取失败）。 */
  let snapshot = null
  /** 归一化后的 payload（`state` 更新时建一次；`get` 原样返回）。 */
  let payload = null
  let disposed = false
  /** 在飞请求去重：多个事件同时到达只发一次。 */
  let inFlight = null

  const provider = {
    id: ALUMINUM_UTILIZATION_PROVIDER_ID,
    get label() {
      return aluminumUtilizationLabel()
    },
    get group() {
      return t('aluminum.ui.aluminum-alloy-structure')
    },
    unit: ALUMINUM_UTILIZATION_UNIT,
    order: 40,
    get emptyHint() {
      return aluminumUtilizationEmptyHint()
    },
    /**
     * 基础侧取数入口（同步）。
     *
     * 逐项比对**结果身份**后才返回 payload：
     *  - `context.documentGuid` 与状态里的文档不一致 → null；
     *  - `context.inputHash` 与设计结果绑定的求解哈希不一致 → null。
     *
     * 任一字段缺失（基础侧还没求解 / 还没打开文档）都按"无法判定"处理。
     */
    get(context) {
      if (disposed || snapshot === null || payload === null) return null
      if (context === null || context === undefined || typeof context !== 'object') return null
      const documentGuid = context.documentGuid
      const inputHash = context.inputHash
      if (typeof documentGuid !== 'string' || documentGuid === '') return null
      if (typeof inputHash !== 'string' || inputHash === '') return null
      if (snapshot.documentGuid !== documentGuid) return null
      const result = snapshot.result
      if (result === null || result === undefined || typeof result !== 'object') return null
      if (result.documentGuid !== documentGuid) return null
      if (result.inputHash !== inputHash) return null
      return payload
    },
    formatValue(value) {
      return formatDc(value)
    },
  }

  const refresh = () => {
    if (disposed) return Promise.resolve()
    if (inFlight !== null) return inFlight
    inFlight = Promise.resolve()
      .then(() => api.state())
      .then((state) => {
        if (disposed) return
        snapshot = state !== null && typeof state === 'object' ? state : null
        payload = snapshot === null ? null : buildAluminumUtilizationPayload(snapshot)
        notifyResultColorProvidersChanged(ALUMINUM_UTILIZATION_PROVIDER_ID)
      })
      .catch(() => {
        if (disposed) return
        // 读取失败 = 没有可用的云图数据：清空，绝不沿用上一份。
        snapshot = null
        payload = null
        notifyResultColorProvidersChanged(ALUMINUM_UTILIZATION_PROVIDER_ID)
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  // 结果/文档/求解变化都重拉一次：铝合金验算完成、重新求解（旧 D/C 过期）、
  // 切换工况、换文档都会改变"是否可用"。P360：解锁删结果后 D/C 结果同时
  // 失效，必须重拉——否则 provider 缓存里还留着上一份验算数据。
  const events = [
    'bio:aluminum-changed',
    'bio:struct-solved',
    'bio:struct-set-case',
    'bio:struct-results-cleared',
    'bio:document-replaced',
    'bio:document-opened',
    'bio:struct-workbench-opened',
  ]
  const onEvent = () => {
    void refresh()
  }
  const target = targetWindow
  const canListen =
    target !== null &&
    target !== undefined &&
    typeof target.addEventListener === 'function' &&
    typeof target.removeEventListener === 'function'
  if (canListen) {
    for (const name of events) target.addEventListener(name, onEvent)
  }

  return {
    provider,
    refresh,
    snapshot: () => snapshot,
    dispose() {
      if (disposed) return
      disposed = true
      if (canListen) {
        for (const name of events) target.removeEventListener(name, onEvent)
      }
      snapshot = null
      payload = null
    },
  }
}

/**
 * 注册 provider 并立即拉一次状态（插件 `apply` 里调用）。
 *
 * @param {Parameters<typeof createAluminumUtilizationProvider>[0]} [options]
 * @returns {() => void} 注销函数：先摘事件订阅，再从基础注册表移除 provider。
 */
export function registerAluminumUtilizationProvider(options = {}) {
  const handle = createAluminumUtilizationProvider(options)
  const unregister = registerResultColorProvider(handle.provider)
  void handle.refresh()
  return () => {
    unregister()
    handle.dispose()
  }
}
