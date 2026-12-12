/**
 * 太阳轨迹采样（M1，ADR-0064 §2「太阳轨迹球」）。
 *
 * 纯函数：不碰 DOM、不 import three。给定日期/经纬度/真北偏角/时步，把**当地
 * 一整天**（00:00 → 24:00）的太阳位置采成一组**世界方向单位向量**，供场景
 * provider 直接连成 `LineSegments`。
 *
 * ## 世界坐标约定（与 cad3d 主视口一致）
 *
 * - Z 向上；
 * - 模型 +Y 是图纸北（`trueNorthDeg = 0` 时与真北重合）；
 * - 模型 +X 是图纸东。
 *
 * 于是"真方位 A（从真北顺时针）+ 高度 h"的方向：
 *
 * ```text
 * modelAzimuth = A + trueNorthDeg
 * x = cos h · sin(modelAzimuth)
 * y = cos h · cos(modelAzimuth)
 * z = sin h
 * ```
 *
 * 高度为负（夜间）时 z < 0，向量仍保持单位长度——轨迹弧线因此是一整圈
 * （地平线以下那半圈用暗色画，见 `scene-provider.js`），不做裁剪。
 *
 * ## 采样口径
 *
 * - 时间步 `stepMinutes` 必须整除 1440（24 h）：这样点数与步长严格对应，
 *   首尾都落在当地 00:00 / 24:00，测点数 = `1440 / stepMinutes + 1`；
 * - 不整除时**抛 `RangeError`**：静默取整会让"最后一段少几分钟"变成无法
 *   解释的空洞，也让测点数对不上；
 * - 每点都调用一次 `sunPositionAt`（瞬间级算法），不复算当日日出日落。
 */

import { normalizeDegrees, resolveInstant, sunPositionAt } from './solar-position.js'

const MINUTES_PER_DAY = 1440
const MS_PER_MINUTE = 60000

/**
 * 由高度角/模型方位角得到世界方向单位向量（`[x, y, z]`，Z 向上）。
 *
 * @param {number} altitude 高度角（度）
 * @param {number} modelAzimuth 模型方位角（度，从 +Y 顺时针）
 * @returns {[number, number, number]}
 */
export function directionFromAltAz(altitude, modelAzimuth) {
  const altitudeRad = (altitude * Math.PI) / 180
  const azimuthRad = (modelAzimuth * Math.PI) / 180
  const horizontal = Math.cos(altitudeRad)
  return [horizontal * Math.sin(azimuthRad), horizontal * Math.cos(azimuthRad), Math.sin(altitudeRad)]
}

/**
 * 生成一天的太阳轨迹采样点。
 *
 * @param {{
 *   latitude:number,
 *   longitude:number,
 *   date:number|Date|{year:number,month:number,day:number},
 *   trueNorthDeg?:number,
 *   timeZoneOffsetMinutes?:number,
 *   stepMinutes?:number,
 *   refraction?:boolean,
 * }} input
 * @returns {ReadonlyArray<{
 *   utcMs:number, altitude:number, azimuth:number, modelAzimuth:number,
 *   direction: readonly [number, number, number],
 * }>}
 */
export function sunPathSamples(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('sunPathSamples 需要一个对象参数。')
  }
  const stepMinutes = input.stepMinutes === undefined ? 10 : input.stepMinutes
  if (
    typeof stepMinutes !== 'number' ||
    !Number.isInteger(stepMinutes) ||
    stepMinutes < 1 ||
    stepMinutes > MINUTES_PER_DAY ||
    MINUTES_PER_DAY % stepMinutes !== 0
  ) {
    throw new RangeError(
      `stepMinutes 必须是 1…1440 之间、能整除 1440 的整数（收到 ${String(stepMinutes)}）。`,
    )
  }
  const timeZoneOffsetMinutes = input.timeZoneOffsetMinutes ?? 0
  const trueNorthDeg = input.trueNorthDeg ?? 0
  if (typeof trueNorthDeg !== 'number' || !Number.isFinite(trueNorthDeg)) {
    throw new TypeError('trueNorthDeg 必须是有限数。')
  }
  // 先解析一次起点（同时完成 latitude/longitude/date/offset 的校验），再按
  // 当地日界生成采样时刻；`resolveInstant` 已经把"对象形式 = 当地墙上时间"
  // 的口径统一好，这里不重复实现日历逻辑。
  const anchor = resolveInstant(input.date, timeZoneOffsetMinutes)
  const shifted = new Date(anchor + timeZoneOffsetMinutes * MS_PER_MINUTE)
  const dayStart =
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
    timeZoneOffsetMinutes * MS_PER_MINUTE
  const count = MINUTES_PER_DAY / stepMinutes
  const samples = []
  for (let index = 0; index <= count; index += 1) {
    const utcMs = dayStart + index * stepMinutes * MS_PER_MINUTE
    const position = sunPositionAt(utcMs, {
      latitude: input.latitude,
      longitude: input.longitude,
      refraction: input.refraction === true,
    })
    const modelAzimuth = normalizeDegrees(position.azimuth + trueNorthDeg)
    samples.push({
      utcMs,
      altitude: position.altitude,
      azimuth: position.azimuth,
      modelAzimuth,
      direction: directionFromAltAz(position.altitude, modelAzimuth),
    })
  }
  return samples
}
