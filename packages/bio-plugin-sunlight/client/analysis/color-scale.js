/**
 * 累计日照热力色阶（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M2）。
 *
 * 纯函数：不碰 DOM、不 import three。云图顶点色与 colorbar 渐变**共用**
 * 这一份色阶，避免"图里是蓝→红、图例是青→红"这种两套口径。
 *
 * ## 色阶口径
 *
 * 输入是 `value / windowMinutes`（有效日照分钟 ÷ 时间窗分钟，0…1）：
 *
 * ```text
 * 0.00 蓝 rgb(0, 0, 255)
 * 0.25 青 rgb(0, 204, 255)
 * 0.50 绿 rgb(0, 217, 51)
 * 0.75 黄 rgb(255, 217, 0)
 * 1.00 红 rgb(255, 0, 0)
 * ```
 *
 * - 段内线性插值；超出 `[0,1]` 夹紧（理论上一分钟数不会超过窗口，但
 *   浮点/后续 M3 的"加成"可能给出越界值，夹紧比画出一个不存在颜色诚实）；
 * - 非有限输入（NaN/Infinity）或 `windowMinutes <= 0` 返回 **null**：
 *   调用方据此"不画这个点"，而不是用某个兜底色冒充有数据；
 * - 为什么是这五段：蓝→青→绿→黄→红是"冷→暖"的通用研判顺序，色相连续，
 *   色盲友好度虽不如 viridis，但用户要的是"蓝=差、红=好"的直觉映射
 *   （日照时长越长越暖），与既有结构云图的冷暖语义一致；
 * - 颜色是**数据编码**，不是主题色：因此这里出现 RGB 常量是刻意的；
 *   图例的标题/刻度/边框仍然走 `bio-viewport` 的 CSS 变量（见
 *   `colorbar.ts`），深浅色主题只影响图例外壳，不影响数据色。
 */

/** 色阶停靠点（`t` 从 0 到 1 递增）。 */
export const SUNLIGHT_HEAT_STOPS = Object.freeze([
  Object.freeze({ t: 0, rgb: Object.freeze([0, 0, 255]) }),
  Object.freeze({ t: 0.25, rgb: Object.freeze([0, 204, 255]) }),
  Object.freeze({ t: 0.5, rgb: Object.freeze([0, 217, 51]) }),
  Object.freeze({ t: 0.75, rgb: Object.freeze([255, 217, 0]) }),
  Object.freeze({ t: 1, rgb: Object.freeze([255, 0, 0]) }),
])

function clamp01(value) {
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * 分钟数 → 归一化色阶位置（0…1）；无数据返回 null。
 *
 * @param {number} minutes @param {number} windowMinutes
 * @returns {number|null}
 */
export function sunlightHeatRatio(minutes, windowMinutes) {
  if (!Number.isFinite(minutes) || !Number.isFinite(windowMinutes)) return null
  if (!(windowMinutes > 0)) return null
  return clamp01(minutes / windowMinutes)
}

/**
 * 分钟数 → `[r, g, b]`（0…1，three 顶点色可直接用）；无数据返回 null。
 *
 * @param {number} minutes @param {number} windowMinutes
 * @returns {[number, number, number]|null}
 */
export function sunlightHeatColor(minutes, windowMinutes) {
  const ratio = sunlightHeatRatio(minutes, windowMinutes)
  if (ratio === null) return null
  for (let index = 1; index < SUNLIGHT_HEAT_STOPS.length; index += 1) {
    const next = SUNLIGHT_HEAT_STOPS[index]
    if (ratio > next.t) continue
    const previous = SUNLIGHT_HEAT_STOPS[index - 1]
    const span = next.t - previous.t
    const local = span === 0 ? 0 : (ratio - previous.t) / span
    return [
      (previous.rgb[0] + (next.rgb[0] - previous.rgb[0]) * local) / 255,
      (previous.rgb[1] + (next.rgb[1] - previous.rgb[1]) * local) / 255,
      (previous.rgb[2] + (next.rgb[2] - previous.rgb[2]) * local) / 255,
    ]
  }
  const last = SUNLIGHT_HEAT_STOPS[SUNLIGHT_HEAT_STOPS.length - 1]
  return [last.rgb[0] / 255, last.rgb[1] / 255, last.rgb[2] / 255]
}

/**
 * 色条的 CSS 渐变（`linear-gradient(to top, …)`）。
 *
 * 与 `bio-viewport/legend.ts` 的方向约定一致：第一个停靠点在下端、`to top`
 * 让最大值落在**顶端**。所以这里从 `t=0`（蓝）写到 `t=1`（红），色条上端
 * 就是"窗口时长"。
 *
 * @returns {string}
 */
export function sunlightHeatGradientCss() {
  const stops = SUNLIGHT_HEAT_STOPS.map(
    (stop) =>
      `rgb(${stop.rgb[0]}, ${stop.rgb[1]}, ${stop.rgb[2]}) ${(stop.t * 100).toFixed(1)}%`,
  )
  return `linear-gradient(to top, ${stops.join(', ')})`
}

/**
 * 把分钟格式化成小时刻度（保留 1 位小数，整数小时也写 `.0`）。
 *
 * 为什么用小时而不是分钟：colorbar 标题写"累计日照（h）"，8 h 的窗口比
 * 480 min 更符合建筑专业读数习惯；分钟数仍然在结果摘要里给全精度。
 *
 * @param {number} minutes
 */
export function formatSunlightHours(minutes) {
  if (!Number.isFinite(minutes)) return '—'
  const hours = minutes / 60
  // 避免 `-0.0`：分钟数不会为负，但浮点误差可能给出 -0。
  return (Object.is(hours, -0) ? 0 : hours).toFixed(1)
}

/**
 * colorbar 刻度文字，**上 → 下**（顶端是窗口时长，底端是 0）。
 *
 * @param {number} windowMinutes
 * @param {number} [tickCount] 默认 5 档
 * @returns {string[]}
 */
export function sunlightColorbarTicks(windowMinutes, tickCount = 5) {
  if (!Number.isFinite(windowMinutes) || !(windowMinutes > 0)) return []
  const count = Number.isInteger(tickCount) ? Math.max(2, Math.min(9, tickCount)) : 5
  const ticks = []
  for (let index = 0; index < count; index += 1) {
    // index 0 = 顶端 = windowMinutes；index count−1 = 底端 = 0。
    const minutes = windowMinutes * (1 - index / (count - 1))
    ticks.push(formatSunlightHours(minutes))
  }
  return ticks
}
