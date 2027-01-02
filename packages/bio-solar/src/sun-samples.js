/**
 * 时间窗 → 太阳方向序列（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M2）。
 *
 * 纯计算：主线程按当前城市/经纬度/真北/计算日把**分析时间窗**拆成离散时刻，
 * 再算成"朝向太阳"的单位方向向量交给 `runner`（worker 与 inline 共用同一份
 * 输入，保证两种模式结果一致）。
 *
 * ## 口径
 *
 * - 时间窗是**当地分钟**：`[startMinutes, endMinutes)`，`0 ≤ start < end ≤ 1440`；
 * - 离散时刻 `t_i = start + i·step`，`i = 0 … count−1`，
 *   `count = (end − start) / step`。**必须整除**：不整除时抛 `RangeError`，
 *   而不是静默取整（"最后一段少几分钟"会变成无法解释的空洞，也让
 *   "窗口 480 分钟 × 10 分钟步长 = 480 分钟日照"的解析对照失效）；
 * - 每个时刻调用 `sunPositionAt`（瞬间级算法，与 M1 太阳光/轨迹**同一个**
 *   函数），方位角加 `trueNorthDeg` 得到模型方位角，再转世界方向向量
 *   （Z 向上、+Y 图纸北，见 `sun-path.js`）；
 * - 折射默认关（几何位置），与 M1 场景光照一致；地平线以下（高度 ≤ 0）
 *   的时刻照样保留在序列里（`direction[2] ≤ 0`），由 `accumulate.js` 记 0；
 * - 时间单位是分钟、角度是度、长度单位不做换算——与 `solar-position.js`、
 *   `sun-path.js` 完全一致。
 *
 * ## 规范日默认窗口（GB 50180 的典型日口径）
 *
 * | 计算日 | 默认时间窗 |
 * |---|---|
 * | 大寒日（1-20） | 8:00–16:00（8 h） |
 * | 冬至日（12-21） | 9:00–15:00（6 h） |
 * | 其它日期 | 8:00–16:00（沿用大寒日窗口） |
 *
 * 注意：窗口**不是**"当日日出到日落"。规范日窗口是固定的有效日照时段，
 * 8:00 前/16:00 后的太阳不算有效日照；窗口内的地平线以下时刻（高纬度
 * 冬季）由 `accumulate.js` 记 0。
 */

import { normalizeDegrees, resolveInstant, sunPositionAt } from './solar-position.js'
import { directionFromAltAz } from './sun-path.js'

const F32 = Float32Array
const F64 = Float64Array

/** 顶点模式默认采样上限（与 `sampling.js` 保持一致；面板默认值来自这里）。 */
export const SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES = 20000

/** 面板可选的步长（分钟）：1/5/10/15/30。 */
export const SUNLIGHT_STEP_CHOICES = Object.freeze([1, 5, 10, 15, 30])

/** 规范日默认时间窗（当地分钟，`[start, end)`）。 */
export const SUNLIGHT_REGULATION_WINDOWS = Object.freeze({
  dahan: Object.freeze({ startMinutes: 8 * 60, endMinutes: 16 * 60 }),
  winter: Object.freeze({ startMinutes: 9 * 60, endMinutes: 15 * 60 }),
})

/** 其它日期沿用的默认窗口（大寒日窗口）。 */
const FALLBACK_WINDOW = Object.freeze({ startMinutes: 8 * 60, endMinutes: 16 * 60 })

/**
 * 解析 `HH:MM`（`type="time"` 的规范值）成当地分钟数；非法输入返回 null。
 *
 * 也接受 `H:MM` 与 `24:00`（当天结束的合法表达，与 M1 滑块的 1440 一致）。
 * 面板输入框、AI 工具的参数解析共用这一份，避免两处对"24:01"给出不同判定。
 *
 * @param {unknown} text
 * @returns {number|null}
 */
export function parseClockText(text) {
  if (typeof text !== 'string') return null
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text)
  if (match === null) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null
  if (hours === 24 && minutes !== 0) return null
  return hours * 60 + minutes
}

/**
 * 分钟数 → `HH:MM`（与 `parseClockText` 互逆；1440 输出 `24:00`）。
 *
 * @param {number} minutes
 * @returns {string}
 */
export function formatClockText(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return ''
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

/**
 * 某个计算日的规范默认时间窗（见文件头表格）。
 *
 * @param {number} month 1–12
 * @param {number} day 1–31
 * @returns {{startMinutes:number, endMinutes:number, presetId:'dahan'|'winter'|null}}
 */
export function defaultWindowForDay(month, day) {
  if (month === 1 && day === 20) {
    return { ...SUNLIGHT_REGULATION_WINDOWS.dahan, presetId: 'dahan' }
  }
  if (month === 12 && day === 21) {
    return { ...SUNLIGHT_REGULATION_WINDOWS.winter, presetId: 'winter' }
  }
  return { ...FALLBACK_WINDOW, presetId: null }
}

/**
 * 时间窗 + 步长 → 离散时刻数（窗口分钟数 / 步长）。
 *
 * @param {number} startMinutes @param {number} endMinutes @param {number} stepMinutes
 * @returns {number}
 */
export function windowTimeCount(startMinutes, endMinutes, stepMinutes) {
  if (!Number.isInteger(startMinutes) || !Number.isInteger(endMinutes)) {
    throw new TypeError('时间窗必须用整数分钟表示。')
  }
  if (!Number.isInteger(stepMinutes)) {
    throw new TypeError(`stepMinutes 必须是整数（收到 ${String(stepMinutes)}）。`)
  }
  if (!(stepMinutes > 0)) throw new RangeError(`stepMinutes 必须 > 0（收到 ${stepMinutes}）。`)
  if (startMinutes < 0 || endMinutes > 1440 || endMinutes <= startMinutes) {
    throw new RangeError(
      `时间窗必须满足 0 ≤ start < end ≤ 1440（收到 ${startMinutes}–${endMinutes}）。`,
    )
  }
  const span = endMinutes - startMinutes
  if (span % stepMinutes !== 0) {
    throw new RangeError(
      `时间窗 ${startMinutes}–${endMinutes}（${span} 分钟）不是步长 ${stepMinutes} 的整数倍；` +
        '请调整起止或步长（不整除会让最后一段时长不可解释）。',
    )
  }
  return span / stepMinutes
}

/**
 * 时间窗内每个时刻的太阳方向（单位向量，世界坐标，Z 向上）。
 *
 * @param {{
 *   latitude:number, longitude:number, trueNorthDeg?:number,
 *   timeZoneOffsetMinutes?:number, year:number, month:number, day:number,
 *   startMinutes:number, endMinutes:number, stepMinutes:number,
 * }} input
 * @returns {{
 *   vectors: Float32Array,
 *   instants: Float64Array,
 *   count:number,
 *   stepMinutes:number,
 *   windowMinutes:number,
 *   startMinutes:number,
 *   endMinutes:number,
 *   aboveHorizonCount:number,
 * }}
 */
export function sunVectorsForWindow(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('sunVectorsForWindow 需要一个对象参数。')
  }
  const latitude = input.latitude
  const longitude = input.longitude
  const trueNorthDeg = input.trueNorthDeg === undefined ? 0 : input.trueNorthDeg
  const timeZoneOffsetMinutes =
    input.timeZoneOffsetMinutes === undefined ? 0 : input.timeZoneOffsetMinutes
  if (typeof trueNorthDeg !== 'number' || !Number.isFinite(trueNorthDeg)) {
    throw new TypeError('trueNorthDeg 必须是有限数。')
  }
  const count = windowTimeCount(input.startMinutes, input.endMinutes, input.stepMinutes)
  const windowMinutes = input.endMinutes - input.startMinutes

  // 当地日界 → 窗口起点。走 `resolveInstant` 统一口径：拒绝 2 月 30 日等不存在的日期
  // 与超出 ±14h 的时区偏移，与 `solarPosition` / `sunPathSamples` 保持一致。
  const dayStart = resolveInstant(
    { year: input.year, month: input.month, day: input.day },
    timeZoneOffsetMinutes,
  )
  const startUtcMs = dayStart + input.startMinutes * 60000

  const vectors = new F32(count * 3)
  const instants = new F64(count)
  let aboveHorizonCount = 0
  for (let index = 0; index < count; index += 1) {
    const utcMs = startUtcMs + index * input.stepMinutes * 60000
    const position = sunPositionAt(utcMs, { latitude, longitude })
    const modelAzimuth = normalizeDegrees(position.azimuth + trueNorthDeg)
    const direction = directionFromAltAz(position.altitude, modelAzimuth)
    const base = index * 3
    vectors[base] = direction[0]
    vectors[base + 1] = direction[1]
    vectors[base + 2] = direction[2]
    instants[index] = utcMs
    if (position.altitude > 0) aboveHorizonCount += 1
  }

  return {
    vectors,
    instants,
    count,
    stepMinutes: input.stepMinutes,
    windowMinutes,
    startMinutes: input.startMinutes,
    endMinutes: input.endMinutes,
    aboveHorizonCount,
  }
}
