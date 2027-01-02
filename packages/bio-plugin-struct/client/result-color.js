/**
 * 通用**构件结果云图**注册表：让别的插件（例如钢结构设计）向基础视口提供
 * 「构件 id → 数值」，由基础视口按位移/内力同一个色阶着色，而不让基础包
 * import 任何专业插件。
 *
 * ## 为什么要有这一层
 *
 * 用户要求"钢构件 D/C 在三维视图里像位移一样着色、带色条/图例/切换"。
 * 如果基础视口直接读 `/api/steel/*`，基础结构包就绑死了钢结构插件：
 * 禁用钢插件会 404，换 profile 会带进一个没人用的专业入口，基础包也无法
 * 在没有钢结构的工程里独立发布。所以这里是**反向依赖**：
 *
 *  - 钢插件在 `apply()` 里调用 {@link registerResultColorProvider}；禁用后
 *    客户端模块不加载，注册随之消失，基础视口回到普通构件色；
 *  - 基础视口只认这里的**通用契约**（`{min, max, values, legend, visible}`），
 *    不知道"D/C"是什么，也不 import 钢插件；
 *  - provider **只产数据**：不碰 three、不碰 DOM、不自己画色条。颜色映射
 *    （`colorScale`）、色条布局（`bio-viewport` 的 `legend.ts`）、顶点色与材质全部留在
 *    基础视口——否则每个专业插件都要自己实现一遍三维着色与图例。
 *
 * ## provider 契约
 *
 * ```js
 * {
 *   id: 'steel-utilization',      // 稳定 id（也用作功能区命令 id 后缀）
 *   label: '钢结构 D/C',           // 字符串或 () => string（i18n 现取）
 *   group: '钢结构',               // 可选：功能区/图例分组名
 *   unit: 'D/C',                  // 可选：量纲，只用于提示
 *   order: 40,                    // 可选：功能区排序（缺省按注册顺序）
 *   emptyHint: '…',               // 可选：没有结果时的可操作提示
 *   get(context) => payload|null, // 见下
 * }
 * ```
 *
 * `get(context)` 是**同步**读取（视口每帧重建时调用）：provider 自己缓存
 * 异步数据，数据到达时调用 {@link notifyResultColorProvidersChanged} 让视口
 * 重画。`context` 由基础侧给出（`{ documentGuid, inputHash, caseName }`），
 * provider 依据它判定结果是否**过期**——过期必须返回 `null`，绝不能返回
 * 上一份文档/上一次求解的旧值（"拿旧值着色"比不画危险得多）。
 *
 * payload：`{ min, max, values: Map<memberId, number>, legend, visible, details? }`
 *  - `values` 必须是**构件级**数值（首版不按站/单元）；面/体块不在其中，
 *    基础视口按"没有值"处理，不拿构件 D/C 冒充面板应力；
 *  - `min` / `max` 是色阶范围（缺省时按 values 自适应；`max <= min` 视为退化）；
 *  - `legend` 是 `{ title?, ticks?: string[], note? }`：文字由 provider 决定
 *    （它知道 D/C 要几位小数），基础视口只负责摆进色条；
 *  - `visible === false` 表示"这次不画"，基础视口清空云图但保留视图；
 *  - `details`（可选）是 `Map<memberId, object>`，供悬停/选中时显示控制组合、
 *    控制站等附加信息。基础视口只把对象里的字符串/有限数字拼成一行。
 *
 * ## 为什么注册表用模块级单例 + 窗口事件
 *
 * 基础视口与钢插件都以浏览器原生 ESM 从 `/plugins/<id>/…` 加载：
 * `./result-color.js` 与 `../bio-plugin-struct/result-color.js` 解析到**同一个
 * URL**，因此共享同一份模块实例（与 `units.js` 的跨插件约定一致）。窗口事件
 * `bio:struct-result-colors` 只是给"宿主把客户端再包一层"的部署留的兜底，
 * 不是主要通道。
 *
 * 本模块**不 import three / DOM**（只用 `globalThis` 派发事件，Node 下静默
 * 跳过），所以 provider 数据/范围/边界都能在 `node --test` 里直接钉住。
 */
import { t } from './i18n.js'
import { colorScale } from './geometry.js'

/** 功能区命令 id 里 provider 的命名空间（`struct.result.color.<id>`）。 */
export const RESULT_COLOR_COMMAND_PREFIX = 'struct.result.color.'

/** 注册表变化事件名（跨插件兜底通道；模块内监听优先）。 */
export const RESULT_COLOR_EVENT = 'bio:struct-result-colors'

/** 已归一化 payload 的标记：provider 用 {@link createResultColorPayload} 建一次，
 * 之后每次 `get()` 返回同一个对象，注册表不再重复过滤/建 Map（10000 构件）。 */
const NORMALIZED = Symbol('bio.result-color.normalized')

/** 注册的 provider（id → provider）；**插入顺序**即缺省显示顺序。 */
const providers = new Map()

/** 监听者（基础视口 / 功能区注册器 / 测试替身）。 */
const listeners = new Set()

/** 每个 provider 的数据版本：`notify` 时 +1，视口据此决定是否重画。 */
const revisions = new Map()

/** 全局版本：注册/注销/通知都会 +1（测试与诊断用）。 */
let globalRevision = 0

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * provider 合法性：缺 id / label / get 的一律视为坏插件，**抛错**而不是
 * 静默注册一个永远不工作的空壳——装配错误必须在插件加载时就暴露。
 *
 * `label` 允许函数（i18n 现取），但注册时无法求值，所以这里只要求
 * "字符串或函数"。
 */
function assertProvider(provider) {
  if (provider === null || typeof provider !== 'object') {
    throw new TypeError('resultColorProvider 必须是对象')
  }
  if (typeof provider.id !== 'string' || provider.id === '') {
    throw new TypeError('resultColorProvider.id 必须是非空字符串')
  }
  if (typeof provider.label !== 'string' && typeof provider.label !== 'function') {
    throw new TypeError(`resultColorProvider(${provider.id}).label 必须是字符串或函数`)
  }
  if (typeof provider.get !== 'function') {
    throw new TypeError(`resultColorProvider(${provider.id}).get 必须是函数`)
  }
}

/** 数字 id：只认正整数（构件 id 的既有口径）。 */
function memberIdOf(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 任意可迭代输入 → Set（畸形输入给空集合，不抛异常）。 */
function listenerSetOf(value) {
  if (value instanceof Set) return value
  const set = new Set()
  if (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    Symbol.iterator in value
  ) {
    for (const item of value) set.add(item)
  }
  return set
}

/**
 * 注册一个结果云图 provider。
 *
 * @param {object} provider 见文件头的契约
 * @returns {() => void} 注销函数（幂等；只注销**自己**那次注册，重挂不会
 *   误删后注册的同 id provider）
 * @throws {TypeError} 契约不合法 / 同 id 已注册
 */
export function registerResultColorProvider(provider) {
  assertProvider(provider)
  const id = provider.id
  if (providers.has(id)) {
    throw new Error(`resultColorProvider(${id}) 已经注册；请先注销再重新注册`)
  }
  providers.set(id, provider)
  revisions.set(id, (revisions.get(id) ?? 0) + 1)
  globalRevision += 1
  emitChange(id)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    // 只注销自己：同 id 的 provider 若已被新实例替换，旧注销函数不能把它删掉。
    if (providers.get(id) !== provider) return
    providers.delete(id)
    revisions.set(id, (revisions.get(id) ?? 0) + 1)
    globalRevision += 1
    emitChange(id)
  }
}

/** 当前已注册的 provider（按 `order` 再按注册顺序；只读快照）。 */
export function listResultColorProviders() {
  const list = [...providers.values()]
  return list
    .map((provider, index) => ({ provider, index }))
    .sort((a, b) => {
      const orderA = isFiniteNumber(a.provider.order) ? a.provider.order : Number.POSITIVE_INFINITY
      const orderB = isFiniteNumber(b.provider.order) ? b.provider.order : Number.POSITIVE_INFINITY
      if (orderA !== orderB) return orderA - orderB
      return a.index - b.index
    })
    .map((entry) => entry.provider)
}

/** 按 id 取 provider；未注册 / 坏 id → `null`。 */
export function getResultColorProvider(id) {
  if (typeof id !== 'string' || id === '') return null
  const provider = providers.get(id)
  return provider === undefined ? null : provider
}

/**
 * 订阅注册表变化（注册 / 注销 / 数据通知）。
 *
 * @param {() => void} listener
 * @returns {() => void} 退订函数（对非函数返回空操作）
 */
export function subscribeResultColorProviders(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** provider 数据版本；未注册返回 0。视口把它塞进云图签名，避免每次 sync 都重画。 */
export function resultColorRevision(id) {
  if (typeof id !== 'string' || id === '') return 0
  return revisions.get(id) ?? 0
}

/** 全局版本（注册表任何变化 +1；诊断/测试用）。 */
export function resultColorRegistryRevision() {
  return globalRevision
}

/**
 * 广播"provider 数据变了"（钢插件在异步取到 / 清空结果后调用）。
 *
 * 未注册的 id 不广播：一个已经注销的 provider 没有画布可刷新。
 *
 * @param {string} id
 */
export function notifyResultColorProvidersChanged(id) {
  if (typeof id !== 'string' || id === '' || !providers.has(id)) return
  revisions.set(id, (revisions.get(id) ?? 0) + 1)
  globalRevision += 1
  emitChange(id)
}

/** 通知模块内监听者 + 窗口事件；任何异常都不许打断注册/注销。 */
function emitChange(id) {
  for (const listener of [...listeners]) {
    try {
      listener(id)
    } catch (error) {
      console.warn('[bio-plugin-struct] 结果云图监听器失败', error)
    }
  }
  try {
    const target = globalThis
    if (typeof target?.dispatchEvent === 'function' && typeof target?.CustomEvent === 'function') {
      target.dispatchEvent(new target.CustomEvent(RESULT_COLOR_EVENT, { detail: { id } }))
    }
  } catch {
    // 事件通道是兜底增强：派发失败不影响注册表本身。
  }
}

/* ─────────────────── D/C 统一工程色阶（P337） ─────────────────── */

/**
 * 利用率（D/C）的**统一工程口径**：色阶固定 `[0, 1]`，绿 → 黄 → 红。
 *
 * 为什么不再让 provider 按数据自适应 `[0, max]`：D/C 的绝对位置（离 1.0
 * 多远）才是工程结论。若某次结果最大只有 0.35，自适应会把 0.35 画成红端，
 * 用户会误以为构件已经接近承载力；固定 0–1 后 0.35 永远在中低段。
 *
 * 超过 1 一律夹到红端（**只夹颜色**，数字仍显示真实 D/C，如 1.23）。
 */
export const UTILIZATION_PALETTE = 'utilization'

/** D/C 色阶的固定定义域（`>1` 由 {@link utilizationColor} 夹紧）。 */
export const UTILIZATION_DOMAIN = Object.freeze({ min: 0, max: 1 })

/**
 * 绿 → 黄 → 红的停靠点（线性 RGB，与 `geometry.js` 的 `COLOR_STOPS` 同一
 * 空间口径：视口顶点色直接使用，不另做 sRGB 转换）。
 *
 * 0 = 绿、0.5 = 黄、1 = 红；与工程习惯一致（低利用率安全、接近 1 危险）。
 */
export const UTILIZATION_COLOR_STOPS = Object.freeze([
  Object.freeze([0.16, 0.68, 0.30]),
  Object.freeze([0.95, 0.78, 0.15]),
  Object.freeze([0.86, 0.15, 0.12]),
])

/** D/C 的中性灰（NaN / 非有限值）：不冒充色阶端点。 */
export const UTILIZATION_NEUTRAL_COLOR = Object.freeze([0.55, 0.62, 0.7])

/**
 * 数值 → 线性 RGB（**D/C 专用**色阶：0 绿、0.5 黄、1 红、>1 红）。
 *
 * 只用于 `palette: 'utilization'` 的结果云图；位移/内力/应力仍走
 * `colorScale` 的蓝→绿→黄→红，两套色阶含义不同，不能互相替代。
 *
 * @param {number} value D/C（无量纲）
 * @returns {[number, number, number]}
 */
export function utilizationColor(value) {
  if (!isFiniteNumber(value)) {
    return [UTILIZATION_NEUTRAL_COLOR[0], UTILIZATION_NEUTRAL_COLOR[1], UTILIZATION_NEUTRAL_COLOR[2]]
  }
  const t = Math.min(1, Math.max(0, value))
  const position = t * (UTILIZATION_COLOR_STOPS.length - 1)
  const index = Math.min(UTILIZATION_COLOR_STOPS.length - 2, Math.floor(position))
  const local = position - index
  const start = UTILIZATION_COLOR_STOPS[index]
  const end = UTILIZATION_COLOR_STOPS[index + 1]
  return [
    start[0] + (end[0] - start[0]) * local,
    start[1] + (end[1] - start[1]) * local,
    start[2] + (end[2] - start[2]) * local,
  ]
}

/**
 * D/C → 语义三态（表格 / 散点 / 柱状图 / 状态 chip 共用）。
 *
 * 与云图同一工程口径：`>=1` 红、`>=0.8` 黄、其余绿；非有限值灰。
 * 云图是连续色阶，表格/图表无法逐像素插值，但**阈值与语义**必须与色条一致。
 *
 * @param {unknown} value
 * @returns {'ok'|'warn'|'error'|'muted'}
 */
export function utilizationTone(value) {
  if (!isFiniteNumber(value)) return 'muted'
  if (value >= 1) return 'error'
  if (value >= 0.8) return 'warn'
  return 'ok'
}

/** D/C 色条刻度（由小到大）：固定 0 / 0.5 / 1.0，与 0–1 色阶一一对应。 */
export function utilizationTicks() {
  return ['0.0000', '0.5000', '1.0000']
}

/** D/C 色条的固定脚注（说明 >1 只夹颜色、不改数值）。 */
export const UTILIZATION_COLOR_NOTE = t('struct.result.utilization-note')

/** provider 的显示名（函数则现求值；异常回落到 id）。 */
export function labelOfResultColorProvider(provider) {
  if (provider === null || typeof provider !== 'object') return ''
  try {
    const label = typeof provider.label === 'function' ? provider.label() : provider.label
    if (typeof label === 'string' && label !== '') return label
  } catch {
    // 落到 id
  }
  return typeof provider.id === 'string' ? provider.id : ''
}

/** values 归一化：接受 Map / 普通对象 / `{memberId,value}[]`。 */
function valuesMapOf(raw) {
  const map = new Map()
  if (raw instanceof Map) {
    for (const [key, value] of raw) {
      const id = memberIdOf(key)
      if (id === null || !isFiniteNumber(value)) continue
      map.set(id, value)
    }
    return map
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item === null || typeof item !== 'object') continue
      const id = memberIdOf(item.memberId)
      if (id === null || !isFiniteNumber(item.value)) continue
      map.set(id, item.value)
    }
    return map
  }
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      const id = memberIdOf(key)
      if (id === null || !isFiniteNumber(value)) continue
      map.set(id, value)
    }
  }
  return map
}

/** details 归一化：Map / 普通对象 → `Map<number, object>`；无数据给 null。 */
function detailsMapOf(raw) {
  if (raw instanceof Map) {
    const map = new Map()
    for (const [key, value] of raw) {
      const id = memberIdOf(key)
      if (id === null || value === null || typeof value !== 'object') continue
      map.set(id, value)
    }
    return map.size === 0 ? null : map
  }
  if (raw !== null && raw !== undefined && typeof raw === 'object' && !Array.isArray(raw)) {
    const map = new Map()
    for (const [key, value] of Object.entries(raw)) {
      const id = memberIdOf(key)
      if (id === null || value === null || typeof value !== 'object') continue
      map.set(id, value)
    }
    return map.size === 0 ? null : map
  }
  return null
}

/** ticks 归一化：只保留非空字符串，去掉渲染会变成 `[object Object]` 的坏值。 */
function ticksOf(raw) {
  if (!Array.isArray(raw)) return null
  const ticks = raw
    .filter((item) => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item))
    .filter((item) => item !== '')
  return ticks.length === 0 ? null : ticks
}

/** legend 归一化；`fallbackTitle` 来自 provider.label。 */
function legendOf(raw, fallbackTitle) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const title =
    typeof source.title === 'string' && source.title !== '' ? source.title : fallbackTitle
  const note = typeof source.note === 'string' ? source.note : ''
  const ticks = ticksOf(source.ticks)
  return { title, ticks, note }
}

/**
 * 归一化 provider 返回的 payload。
 *
 * 规则（也是测试口径）：
 *  - 非对象 / `values` 空 → `null`（没有可着色的构件 = 不画，不糊一层中性色）；
 *  - 数值只保留有限数、构件 id 只保留正整数；坏条目跳过而不是当 0；
 *  - `min` / `max` 给了有限数就用（允许 `min > max` 时交换）；否则按 values
 *    自适应；`max <= min` → `degenerate: true`（视口画中性色 + 色条只留一档）；
 *  - `visible` 缺省 true；
 *  - `legend.title` 缺省用 provider.label。
 *
 * @param {unknown} raw
 * @param {object|null} [provider] 用于取 label 兜底
 * @returns {{
 *   min:number, max:number, degenerate:boolean,
 *   values:Map<number, number>, details:Map<number, object>|null,
 *   legend:{title:string, ticks:string[]|null, note:string}, visible:boolean,
 * }|null}
 */
export function normalizeResultColorPayload(raw, provider = null) {
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  if (raw[NORMALIZED] === true) return raw
  const values = valuesMapOf(raw.values)
  if (values.size === 0) return null
  let dataMin = Number.POSITIVE_INFINITY
  let dataMax = Number.NEGATIVE_INFINITY
  for (const value of values.values()) {
    if (value < dataMin) dataMin = value
    if (value > dataMax) dataMax = value
  }
  let low = isFiniteNumber(raw.min) ? raw.min : dataMin
  let high = isFiniteNumber(raw.max) ? raw.max : dataMax
  if (low > high) [low, high] = [high, low]
  if (!isFiniteNumber(low)) low = dataMin
  if (!isFiniteNumber(high)) high = dataMax
  const degenerate = !(high > low)
  const payload = {
    min: low,
    max: high,
    degenerate,
    values,
    details: detailsMapOf(raw.details),
    // 色阶语义：`utilization` = D/C 固定 0–1 绿→黄→红；null = 通用顺序色阶
    // （位移/内力/应力同一套）。未知值不猜，回落通用色阶。
    palette: raw.palette === UTILIZATION_PALETTE ? UTILIZATION_PALETTE : null,
    legend: legendOf(raw.legend, labelOfResultColorProvider(provider)),
    visible: raw.visible !== false,
  }
  Object.defineProperty(payload, NORMALIZED, { value: true, enumerable: false })
  return payload
}

/**
 * provider + 基础上下文 → 归一化 payload（或 `null`）。
 *
 * provider 抛异常按"没有结果"处理：一个坏插件不能让整个视口停止重绘，
 * 更不能把旧云图留在画面上。
 *
 * @param {unknown} provider
 * @param {{documentGuid?:string|null, inputHash?:string|null, caseName?:string|null}} [context]
 * @returns {ReturnType<typeof normalizeResultColorPayload>}
 */
export function resolveResultColorPayload(provider, context = {}) {
  if (provider === null || typeof provider !== 'object' || typeof provider.get !== 'function') {
    return null
  }
  const safeContext = context !== null && typeof context === 'object' ? context : {}
  let raw
  try {
    raw = provider.get(safeContext)
  } catch (error) {
    console.warn(`[bio-plugin-struct] 结果云图 provider(${provider.id}) 读取失败`, error)
    return null
  }
  return normalizeResultColorPayload(raw, provider)
}

/**
 * provider 一次建好 payload 用（之后 `get()` 原样返回，注册表跳过重复归一化）。
 *
 * 10000 构件时每次 `sync` 重建一次 Map + 过滤会是可感知的浪费；provider 在
 * 异步数据到达时建一次，视口用 `resultColorRevision(id)` 判断要不要重画。
 *
 * @param {{
 *   min?: number, max?: number, values: Map<number, number>|object|Array,
 *   legend?: object, details?: Map<number, object>|object, visible?: boolean,
 * }} input
 * @returns {ReturnType<typeof normalizeResultColorPayload>}
 */
export function createResultColorPayload(input) {
  if (input === null || typeof input !== 'object') return null
  return normalizeResultColorPayload(input)
}

/**
 * 数值 → 线性 RGB（与位移/内力/框架应力**同一套顺序色阶**）。
 *
 * 基础视口在实体模式用它（线框模式由 `wire.js` 的云图分支走 `colorScale`，
 * 同一个函数）；测试也用它钉住边界与退化。
 *
 * @param {number} value
 * @param {{min?:number, max?:number, degenerate?:boolean}|null|undefined} payload
 * @returns {[number, number, number]}
 */
export function resultColorColor(value, payload) {
  if (!isFiniteNumber(value)) {
    return [UTILIZATION_NEUTRAL_COLOR[0], UTILIZATION_NEUTRAL_COLOR[1], UTILIZATION_NEUTRAL_COLOR[2]]
  }
  // D/C 固定 0–1 色阶：只夹颜色，不按本次数据的 min/max 拉伸。
  if (payload?.palette === UTILIZATION_PALETTE) return utilizationColor(value)
  const low = isFiniteNumber(payload?.min) ? payload.min : 0
  const high = isFiniteNumber(payload?.max) ? payload.max : 1
  if (payload?.degenerate === true || !(high > low)) {
    // 退化（全 0 / 只有一个值）给中性灰蓝：不冒充色阶中段，也不除零。
    return [0.55, 0.62, 0.7]
  }
  return colorScale(value, low, high)
}
