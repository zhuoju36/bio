/**
 * 统一选择服务（`bio.selection.v1`）的**消费侧**读取器：纯逻辑，不碰 DOM / 网络。
 *
 * 存在的理由：二维制图 / 三维建模 / 结构设计各自发布"用户当前选择"，AI 助手
 * 要读同一份语义（领域快照），但**不能 import 任何专业插件的实现**——跨插件
 * 依赖会让 AI 插件把三个专业都拖进来，且专业插件缺失时整个面板装配失败。
 * 因此这里只认字符串 id 与一个鸭子类型的 `PluginServices`（`api.services`，
 * 见 `packages/bio-ui/src/plugin-services.ts`）。
 *
 * 读取口径（与契约 `docs/selection-service.md` 一致）：
 *
 *  1. 优先 `services.get('bio.selection.v1')` → `service.get()`。服务不存在、`get`
 *     抛错、返回值不是对象，都当作"没有服务"，继续往下退；
 *  2. 退回旧宿主的全局 `__structSelection`（改造前的唯一口径）；
 *  3. 两者都没有 → `null`。
 *
 * **不在这里改写快照形状**：快照原样交给上下文层，摘要/计数按需派生；
 * 这样生产者加了新字段（例如未来的 `faces` 细节）不需要改消费侧。
 */

/** 统一选择服务的 id（跨插件只读契约，字面量必须与生产者一致）。 */
export const SELECTION_SERVICE_ID = 'bio.selection.v1'

/** 摘要里最多列几个 `items[].label`：再多就把提示词变成一长串对象名。 */
const SUMMARY_LABEL_LIMIT = 5

/** 是否是"可以作为快照/服务"的对象（函数不算快照，但服务对象可以是函数）。 */
function isObjectLike(value) {
  return value !== null && typeof value === 'object'
}

/**
 * 从 `PluginServices` 里取服务对象；任何异常/畸形都返回 `undefined`。
 *
 * `services` 可能来自旧宿主（没有该字段）或测试注入的假对象，因此这里不假设
 * `get` 一定存在、也不假设它不抛错。
 */
function serviceOf(services) {
  try {
    if (services === null || services === undefined) return undefined
    if (typeof services.get !== 'function') return undefined
    const service = services.get(SELECTION_SERVICE_ID)
    if (service === null || service === undefined) return undefined
    return typeof service === 'object' || typeof service === 'function' ? service : undefined
  } catch {
    // 注册表自身坏掉不应该让 AI 面板崩：当作没有服务，退回旧口径
    return undefined
  }
}

/**
 * 调 `service.get()` 取快照；服务未实现 / 抛错 / 返回非对象都返回 `undefined`。
 *
 * 注意：返回的是生产者的**原对象**（不 clone、不改写）。快照里的数组/字段
 * 由生产者负责冻结或只读，消费侧只读不写。
 */
function snapshotOf(service) {
  try {
    const get = service.get
    if (typeof get !== 'function') return undefined
    const snapshot = get.call(service)
    return isObjectLike(snapshot) ? snapshot : undefined
  } catch {
    return undefined
  }
}

/** 读旧宿主的全局桥；getter 抛错或值为空都按"没有"处理。 */
function legacySelectionOf(globalObject) {
  try {
    if (globalObject === null || globalObject === undefined) return undefined
    const legacy = globalObject.__structSelection
    return legacy ?? undefined
  } catch {
    return undefined
  }
}

/**
 * 造一个"读当前选择"的函数（面板每次刷新时调用）。
 *
 * `globalObject` 缺省是 `globalThis`；显式传 `null` 表示**不使用**旧全局兜底
 * （测试里避免同进程的 `__structSelection` 污染用例）。
 *
 * @param {{services?: object|null, globalObject?: object|null}} [options]
 * @returns {() => object|null} 读取当前选择；没有时返回 `null`
 */
export function createSelectionReader({ services, globalObject } = {}) {
  const global = globalObject === undefined ? globalThis : globalObject
  return () => {
    const service = serviceOf(services)
    if (service !== undefined) {
      const snapshot = snapshotOf(service)
      if (snapshot !== undefined) return snapshot
    }
    const legacy = legacySelectionOf(global)
    if (legacy !== undefined) return legacy
    return null
  }
}

/**
 * `items[]` → 可读标签（最多 {@link SUMMARY_LABEL_LIMIT} 个）。
 *
 * 只认非空字符串 `label`；契约里 `items.label` 是"梁#2 / 矩形#3"这类一句话，
 * 没有 label 的条目（只有 id）无法给用户读，跳过而不是把 id 当名字。
 *
 * @param {unknown} snapshot
 * @returns {string[]}
 */
export function selectionLabels(snapshot) {
  if (!isObjectLike(snapshot) || !Array.isArray(snapshot.items)) return []
  const labels = []
  for (const item of snapshot.items) {
    if (labels.length >= SUMMARY_LABEL_LIMIT) break
    if (!isObjectLike(item)) continue
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (label !== '') labels.push(label)
  }
  return labels
}

/**
 * 选择快照 → 一行可读摘要（给动态上下文）。
 *
 * 口径：
 *
 *  - 快照不是对象 / `count` 不是有限正数 → `{count:0, summary:''}`，**不编造**；
 *  - `count > 0` 时 `count` 以快照的 `count` 为准（即使 `ids.length` 与之矛盾：
 *    契约规定 `count` 是权威计数，`ids` 可能被截断到 500 条，拿 `ids.length`
 *    当数量会在超大选择时低报）；
 *  - `summary` 优先用快照自己的（生产者最懂本专业叫"构件"还是"图元"）；
 *    没有就由 `items[].label` 拼 `已选中 N 个：a、b、c 等`；
 *  - `items` 缺失或都没有 label 时只给数量（`已选中 N 个`），不编造名字。
 *
 * @param {unknown} snapshot
 * @returns {{count:number, summary:string}}
 */
export function summarizeSelection(snapshot) {
  if (!isObjectLike(snapshot) || Array.isArray(snapshot)) return { count: 0, summary: '' }
  const rawCount = snapshot.count
  const count = typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0 ? rawCount : 0
  if (count === 0) return { count: 0, summary: '' }

  const own = typeof snapshot.summary === 'string' ? snapshot.summary.trim() : ''
  if (own !== '') return { count, summary: own }

  const labels = selectionLabels(snapshot)
  if (labels.length === 0) return { count, summary: `已选中 ${count} 个` }
  const more = labels.length < count ? ' 等' : ''
  return { count, summary: `已选中 ${count} 个：${labels.join('、')}${more}` }
}
