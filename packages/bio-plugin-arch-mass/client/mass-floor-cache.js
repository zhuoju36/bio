/**
 * 逐层面积**同步缓存**（ADR-0066 **M2**：`arch-mass.context.v1.getFloorAreas()`）。
 *
 * ## 为什么是缓存而不是"查询时现算"
 *
 * 逐层切片是 O(三角形数 × 层数)：指标插件在每次重算（拖动体块自动重算、面板
 * 打开）时都会问一次逐层面积，如果每次现算，同一次交互会切片两遍（叠加层一遍、
 * 指标一遍）。M1 的视口叠加层**已经**为了画楼板线跑过 `sliceMeshLevels`，这里
 * 只把它的结果**同步缓存**下来供跨插件只读服务直接取：当次调用零几何计算，
 * 没有缓存就明确返回 `null`（调用方回退 AABB 估算），**不阻塞、不异步猜**。
 *
 * ## 契约
 *
 * ```js
 * const cache = createFloorAreaCache()
 * cache.set([{ bodyId: 'b1', levels: [{ levelId: 'L1', areaM2: 100, ok: true }] }])
 * cache.get() // 同一数组；没算过 / 已清空 → null
 * ```
 *
 * - `set(entries)` 只接受数组或 `null`；值没变（逐字段比较序列化结果）不触发
 *   `onChange`，避免叠加层每次重建都通知指标插件重算；
 * - `onChange` 在下一次微任务里同步调用（就是同步调用，便于测试断言"通知了几次"）；
 * - `clear()` 等价于 `set(null)`；叠加层在空网格 / 无语义 / 超过性能阈值时调用，
 *   防止指标插件读到"上一次的旧面积"；
 * - 缓存条目里 `levels[].areaM2` 是 **m²**，`ok:false` 的层 `areaM2` 记 0 并带
 *   `reason`；指标插件只采纳 `ok !== false && areaM2 > 0` 的层。
 *
 * 纯 JS：不碰 DOM、不 import three、不发请求。
 */

/** 缓存条目里每层面积的默认单位（服务契约的一部分）。 */
export const FLOOR_AREA_UNIT = 'm2'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把缓存值压成可比较的签名（结构很小：body 数 × 层数）。 */
function signatureOf(entries) {
  if (entries === null) return 'null'
  if (!Array.isArray(entries)) return 'invalid'
  return JSON.stringify(
    entries.map((entry) => ({
      bodyId: entry?.bodyId ?? null,
      levels: Array.isArray(entry?.levels)
        ? entry.levels.map((level) => ({
            levelId: level?.levelId ?? null,
            areaM2: level?.areaM2 ?? null,
            ok: level?.ok !== false,
          }))
        : [],
    })),
  )
}

/**
 * 创建逐层面积缓存。
 *
 * @param {{onChange?: (entries: object[] | null) => void}} [options]
 */
export function createFloorAreaCache(options = {}) {
  const onChange = typeof options.onChange === 'function' ? options.onChange : null
  /** @type {object[] | null} */
  let value = null
  let signature = signatureOf(null)
  let version = 0

  return {
    /**
     * 写入缓存。非法输入（非数组且非 null）视为 `null`（清空），不抛。
     *
     * @param {object[] | null | undefined} entries
     * @returns {boolean} 是否真的发生变化
     */
    set(entries) {
      const next = Array.isArray(entries) ? entries : null
      const nextSignature = signatureOf(next)
      if (nextSignature === signature) return false
      value = next
      signature = nextSignature
      version += 1
      if (onChange !== null) {
        try {
          onChange(value)
        } catch (error) {
          console.error('[bio-plugin-arch-mass] 逐层面积缓存订阅方抛错：', error)
        }
      }
      return true
    },

    /** 当前缓存（`null` = 没算过 / 已清空；调用方回退估算）。 */
    get() {
      return value
    },

    /** 清空缓存（等价于 `set(null)`）。 */
    clear() {
      return this.set(null)
    },

    /** 只读计数（测试/验收用）：写入版本号。 */
    version() {
      return version
    },

    /** 是否有可用缓存。 */
    has() {
      return value !== null
    },

    /** 缓存条目数的只读摘要（诊断用，不暴露内部数组）。 */
    summary() {
      if (value === null) return null
      return {
        bodyCount: value.length,
        levelCount: value.reduce(
          (sum, entry) => sum + (Array.isArray(entry?.levels) ? entry.levels.length : 0),
          0,
        ),
        unit: FLOOR_AREA_UNIT,
      }
    },
  }
}

/** 校验一条缓存条目是不是"某 body 的逐层面积"（服务消费方可选调用）。 */
export function isFloorAreaEntry(entry) {
  return isRecord(entry) && typeof entry.bodyId === 'string' && Array.isArray(entry.levels)
}
