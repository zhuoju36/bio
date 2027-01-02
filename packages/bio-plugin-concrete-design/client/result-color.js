/**
 * 混凝土 D/C 结果的**通用云图 provider**（P331）。
 *
 * P326 在基础结构插件里落地了「构件结果云图」注册表 + 三维视口着色；本模块把
 * 「每根构件控制 D/C」注册进去，于是混凝土构件也能像位移结果一样按数值着色、
 * 带色条/图例/切换。
 *
 * ## 解耦方向（硬约束）
 *
 * - 本文件只 import 基础插件**公开的客户端模块** `result-color.js`（注册 API），
 *   与钢插件同一做法；基础包不 import 本插件。
 * - provider **只产数据**：不碰 three / DOM，不画色条、不建材质。
 * - 禁用本插件后客户端模块不加载，provider 随之消失，基础视口回到普通构件色。
 *
 * ## 数据来源与过期判定（"不拿旧值着色"）
 *
 * 只读 `GET /api/concrete/state?view=summary`（服务端权威摘要视图），
 * 不自行求解。摘要里的构件带控制项与端点（没有逐站明细），足够画控制
 * D/C 云图；逐站/逐判据明细仍走 `/api/concrete/detail`。结果自带
 * `documentGuid` 与绑定求解的 `inputHash`；基础侧每次取云图给出**当前**的
 * `{documentGuid, inputHash}`，逐项比对，任一不同返回 `null`：
 *
 *  - 换文档 → guid 不同；
 *  - 改模型/重新求解 → inputHash 不同；
 *  - 服务端已判过期（`resultStale === true` / `result === null`）→ null。
 *
 * ## 首版口径
 *
 * - **按构件**：`values` 是 `Map<构件 id, 控制 D/C>`；控制组合/控制站/判据/条文
 *   进 `details`，供悬停与选中显示。复用 `logic.js` 的 `memberGoverningRows`，
 *   不在 provider 里重写一套"哪个站/组合控制"的口径。
 * - 色阶固定 `[0, maxDc]`：D/C 非负，绝对位置（离 1.0 多远）比 min–max 拉伸更
 *   有工程意义。刻度 4 位小数，与结果对话框同一 `formatDc` 口径。
 * - 面/体块不在一维框架验算范围内：它们没有值，基础视口保留原色。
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

import { concreteApi } from './api.js'
import { formatDc, memberGoverningRows } from './logic.js'

/** provider 的稳定 id（也是功能区命令 `struct.result.color.concrete.dc` 的后缀）。 */
export const CONCRETE_DC_PROVIDER_ID = 'concrete.dc'

/** 功能区按钮 / 色条标题用的显示名（混凝土客户端的既有文案都是中文）。 */
export function concreteDcLabel() {
  return t('concrete.ui.concrete-d-c')
}

/** 量纲（只用于提示；D/C 无量纲）。 */
export const CONCRETE_DC_UNIT = 'D/C'

/** 没有可用结果时的可操作提示（由混凝土插件自己给，基础侧不知道"运行验算"）。 */
export function concreteDcEmptyHint() {
  return t('concrete.ui.concrete-d-c-cloud-map-no-result-available-click-run-design-check-on')
}

/** 是不是可用的有限数值。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * `GET /api/concrete/state` 载荷 → 通用云图 payload（纯函数，Node 测试直接钉住）。
 *
 * 每根构件取 `governing.dc`（结果里已经是包络控制项）。没有 `governing` / D/C
 * 非有限 / 负数的构件跳过，**不当 0**——把坏数据画成"利用率 0"是错误结论。
 *
 * @param {object|null|undefined} state `GET /api/concrete/state` 的载荷
 * @returns {ReturnType<typeof createResultColorPayload>}
 */
export function buildConcreteDcPayload(state) {
  if (state === null || state === undefined || typeof state !== 'object') return null
  // 服务端把过期结果直接置 null 并置 resultStale；两个字段都认。
  if (state.resultStale === true) return null
  const result = state.result
  if (result === null || result === undefined || typeof result !== 'object') return null
  if (!Array.isArray(result.members)) return null

  const values = new Map()
  const details = new Map()
  // 复用结果面板的"每构件控制项"口径：同一个函数决定哪一行是控制项。
  for (const row of memberGoverningRows(result)) {
    const memberId = Number(row.memberId)
    if (!Number.isInteger(memberId) || memberId <= 0) continue
    const dc = row.dc
    if (!isFiniteNumber(dc) || dc < 0) continue
    values.set(memberId, dc)
    details.set(memberId, {
      dc,
      combination: typeof row.combination === 'string' ? row.combination : null,
      station: isFiniteNumber(row.station) ? row.station : null,
      checkId: typeof row.checkId === 'string' ? row.checkId : null,
      checkLabel: typeof row.checkLabel === 'string' ? row.checkLabel : null,
      provision: typeof row.provision === 'string' ? row.provision : null,
    })
  }
  // 没有一根构件算出 D/C：返回 null（视口显示"暂无结果"），不注册空云图。
  if (values.size === 0) return null

  let maxDc = 0
  for (const dc of values.values()) maxDc = Math.max(maxDc, dc)
  const skipped =
    Array.isArray(result.skippedMembers) && result.skippedMembers.length > 0
      ? result.skippedMembers.length
      : 0
  const notes = []
  if (skipped > 0) notes.push(t('concrete.ui.count-members-excluded-not-applicable-or-incomplete-data', { count: skipped }))
  notes.push(t('concrete.ui.uses-each-member-s-governing-d-c-not-per-station-element'))

  // 最大 D/C 只进脚注（让用户知道真实最大值），**不再**决定色阶上限：
  // 色阶固定 0–1，D/C>1 夹到红端；数字仍显示真实值。
  notes.push(t('concrete.ui.max-d-c-dc', { dc: formatDc(maxDc) }))
  notes.push(UTILIZATION_COLOR_NOTE)
  return createResultColorPayload({
    min: 0,
    max: 1,
    palette: UTILIZATION_PALETTE,
    values,
    details,
    // ticks 由小到大（基础侧翻成从上到下）；固定 0 / 0.5 / 1.0。
    legend: {
      title: concreteDcLabel(),
      ticks: utilizationTicks(),
      note: notes.join(' · '),
    },
    visible: true,
  })
}

/**
 * 建一个"随数据刷新"的 provider 实例。
 *
 * `get(context)` 是同步的（视口每帧重建时调用）；异步数据由这里自己缓存：
 * 注册时与收到混凝土/求解/文档变化事件时 `refresh()` 拉一次
 * `/api/concrete/state`，拉到后通知注册表（视口据此重画）；拉取失败**清空**
 * 缓存，绝不保留上一份旧 D/C。
 *
 * @param {{
 *   api?: { state: () => Promise<object> },
 *   targetWindow?: EventTarget|null,
 * }} [options]
 * @returns {{
 *   provider: object,
 *   refresh: () => Promise<void>,
 *   dispose: () => void,
 *   snapshot: () => object|null,
 * }}
 */
export function createConcreteDcProvider({ api = concreteApi, targetWindow = globalThis } = {}) {
  /** 最近一次成功读取的 state（服务端权威；`null` = 没有/读取失败）。 */
  let snapshot = null
  /** 归一化后的 payload（`state` 更新时建一次；`get` 原样返回）。 */
  let payload = null
  let disposed = false
  /** 在飞请求去重：多个事件同时到达只发一次。 */
  let inFlight = null

  const provider = {
    id: CONCRETE_DC_PROVIDER_ID,
    get label() {
      return concreteDcLabel()
    },
    get group() {
      return t('concrete.ui.concrete')
    },
    unit: CONCRETE_DC_UNIT,
    order: 50,
    get emptyHint() {
      return concreteDcEmptyHint()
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
        payload = snapshot === null ? null : buildConcreteDcPayload(snapshot)
        notifyResultColorProvidersChanged(CONCRETE_DC_PROVIDER_ID)
      })
      .catch(() => {
        if (disposed) return
        // 读取失败 = 没有可用的云图数据：清空，绝不沿用上一份。
        snapshot = null
        payload = null
        notifyResultColorProvidersChanged(CONCRETE_DC_PROVIDER_ID)
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  // 混凝土验算完成、重新求解（旧 D/C 过期）、换文档都会改变"是否可用"。
  // 事件名与结果对话框 / P327 的数据刷新通道保持一致。P360：解锁删结果后
  // D/C 结果同时失效，必须重拉，provider 缓存不能留上一份验算数据。
  const events = [
    'bio:concrete-changed',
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
 * @param {Parameters<typeof createConcreteDcProvider>[0]} [options]
 * @returns {() => void} 注销函数：先摘事件订阅，再从基础注册表移除 provider。
 */
export function registerConcreteDcProvider(options = {}) {
  const handle = createConcreteDcProvider(options)
  const unregister = registerResultColorProvider(handle.provider)
  void handle.refresh()
  return () => {
    unregister()
    handle.dispose()
  }
}
