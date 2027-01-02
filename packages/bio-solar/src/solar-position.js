/**
 * 太阳位置天文算法（M1，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §2/§4）。
 *
 * ## 口径与公式来源
 *
 * 采用 **Meeus《Astronomical Algorithms》(2nd ed.) 第 25 章的低精度太阳位置
 * （即 PSA 的同源低精度算式）**，太阳黄经精度约 0.01°，赤纬/时角误差在
 * 0.01° 量级；再叠加标准球面三角。目标精度 **±0.1°**（远宽于算法本身的
 * 0.01°，留给输入/极区/折射口径）。
 *
 * | 量 | 公式 | 来源 |
 * |---|---|---|
 * | 儒略日 | `JD = utcMs / 86400000 + 2440587.5` | 定义 |
 * | 儒略世纪 | `T = (JD − 2451545.0) / 36525` | Meeus 25.1 |
 * | 太阳几何平黄经 | `L0 = 280.46646 + T(36000.76983 + 0.0003032T)` | Meeus 25.2 |
 * | 平近点角 | `M = 357.52911 + T(35999.05029 − 0.0001537T)` | Meeus 25.3 |
 * | 中心差 | `C = (1.914602 − 0.004817T)sinM + 0.019993 sin2M + 0.000289 sin3M` | Meeus 25.4 |
 * | 真/视黄经 | `☉ = L0 + C`；`λ = ☉ − 0.00569 − 0.00478 sinΩ` | Meeus 25.7/25.9 |
 * | 黄赤交角 | `ε0 = 23°26′21.448″ − …`；`ε = ε0 + 0.00256 cosΩ` | Meeus 22.2 / 25.10 |
 * | 赤纬 | `sinδ = sinε sinλ` | Meeus 25.11 |
 * | 赤经 | `α = atan2(cosε sinλ, cosλ)` | 球面三角 |
 * | 格林尼治平恒星时 | `θ = 280.46061837 + 360.98564736629 D + …`（D = JD − 2451545） | Meeus 12.4 |
 * | 时角 | `H = θ + λ_east − α` | 定义 |
 * | 高度角 | `sin h = sinφ sinδ + cosφ cosδ cosH` | 球面三角 |
 * | 方位角（从**真北顺时针**） | `A = atan2(−cosδ sinH, cosφ sinδ − sinφ cosδ cosH)` | 球面三角 |
 * | 均时差 | `EoT = 4 × (L0 − 0.0057183 − α)`（归一到 ±180°） | Meeus 28.1 |
 *
 * ### 时间尺度：全程 UT，不引入 ΔT
 *
 * 2024 年 ΔT ≈ 69 s。若"太阳位置用 TT、恒星时用 UT"，时角会差 0.29°；这里
 * 太阳赤经与地球自转**都用 UT**（与 NOAA Solar Calculator 同一口径），
 * 两者之间只剩"ΔT 期间赤经漂移"的 0.0008°，因此不需要 ΔT 也不会出现
 * 0.29° 的系统偏差。这个选择写在这里，是因为它恰好是低精度太阳算法最
 * 容易踩的坑。
 *
 * ### 大气折射
 *
 * 默认 **关**（真实几何位置）。打开时按 Bennett 公式（arcmin）：
 * `R = 1.02 / tan(h + 10.3/(h + 5.11))`，只对 `h > −1°` 生效（更低时
 * 太阳已在地平线下，近似公式失真，不做修正）。日出日落判定**不**随开关
 * 改变，仍用标准地平线 `h0 = −0.833°`（含 34′ 折射 + 16′ 太阳半径）。
 *
 * ### 输入边界与错误
 *
 * - `latitude`/`longitude`/`trueNorthDeg`/`timeZoneOffsetMinutes` 必须是有限数；
 *   `|latitude| > 90`、`|longitude| > 180`、`|offset| > 14h` 视为非法；
 * - `date` 可以是 UTC 毫秒数、`Date`、或 `{ year, month, day, hour?, minute?, second? }`。
 *   对象形式按 `timeZoneOffsetMinutes` 解释为**当地墙上时间**（缺省 UTC）；
 *   不存在的日期（2 月 30 日）抛错，而不是被 JS 静默进到 3 月；
 * - **NaN / 非法输入一律 `throw TypeError`**（不返回 null）——错的是调用方
 *   的数据，静默 null 会让滑块拖出一个"没有太阳"的假象；
 * - 极昼/极夜：`sunrise`/`sunset` 为 `null`（不抛错），`solarNoon` 仍然有值，
 *   另外给出 `polar: 'day' | 'night' | null` 供界面说明原因；
 * - `|latitude| > 66.5` 不需要特殊分支：判定就是 `|cosH0| > 1`。
 *
 * ## 单位
 *
 * 所有角度都是**度**；方位角从真北顺时针（0=北，90=东，180=南，270=西）。
 * 时间输出（`sunrise`/`sunset`/`solarNoon`）是 UTC 毫秒时间戳。
 */

const DEG = Math.PI / 180
const MS_PER_DAY = 86400000
const UNIX_EPOCH_JULIAN_DAY = 2440587.5
const J2000_JULIAN_DAY = 2451545.0
const MS_PER_MINUTE = 60000

/** 标准日出/日落高度角（34′ 折射 + 16′ 太阳视半径 ≈ −0.833°）。 */
export const SUNRISE_ALTITUDE = -0.833

/** 合法的时区偏移上限（±14 h，现实中最东/最西的民用时区）。 */
const MAX_TIME_ZONE_OFFSET_MINUTES = 14 * 60

/** 输入/输出注释里反复出现的球面三角常量（避免每次调用重建）。 */
function sinDeg(degrees) {
  return Math.sin(degrees * DEG)
}

function cosDeg(degrees) {
  return Math.cos(degrees * DEG)
}

/** 归一到 `[0, 360)`。 */
export function normalizeDegrees(degrees) {
  const wrapped = degrees % 360
  return wrapped < 0 ? wrapped + 360 : wrapped
}

/** 归一到 `(-180, 180]`。 */
export function normalizeSignedDegrees(degrees) {
  const wrapped = normalizeDegrees(degrees)
  return wrapped > 180 ? wrapped - 360 : wrapped
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

/**
 * 把 `date` 解析成 **UTC 毫秒时间戳**（见文件头的输入边界）。
 *
 * @param {number | Date | {year:number, month:number, day:number, hour?:number, minute?:number, second?:number}} date
 * @param {number} timeZoneOffsetMinutes 仅对对象形式生效；正数表示东半球（如 +480 = 东八区）
 * @returns {number}
 */
export function resolveInstant(date, timeZoneOffsetMinutes = 0) {
  const offset = assertFiniteNumber(timeZoneOffsetMinutes, 'timeZoneOffsetMinutes')
  if (Math.abs(offset) > MAX_TIME_ZONE_OFFSET_MINUTES) {
    throw new RangeError(
      `timeZoneOffsetMinutes 超出 ±${MAX_TIME_ZONE_OFFSET_MINUTES} 分钟（收到 ${offset}）。`,
    )
  }
  if (typeof date === 'number') {
    return assertFiniteNumber(date, 'date')
  }
  if (date instanceof Date) {
    const time = date.getTime()
    if (!Number.isFinite(time)) throw new TypeError('date 不是合法的 Date（getTime 为 NaN）。')
    return time
  }
  if (date === null || typeof date !== 'object') {
    throw new TypeError('date 必须是 UTC 毫秒数、Date，或 { year, month, day, … }。')
  }
  const year = assertFiniteNumber(date.year, 'date.year')
  const month = assertFiniteNumber(date.month, 'date.month')
  const day = assertFiniteNumber(date.day, 'date.day')
  const hour = date.hour === undefined ? 0 : assertFiniteNumber(date.hour, 'date.hour')
  const minute = date.minute === undefined ? 0 : assertFiniteNumber(date.minute, 'date.minute')
  const second = date.second === undefined ? 0 : assertFiniteNumber(date.second, 'date.second')
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new TypeError('date 的 year/month/day 必须是整数。')
  }
  if (month < 1 || month > 12) {
    throw new RangeError(`date.month 必须在 1–12（收到 ${month}）。`)
  }
  if (day < 1 || day > 31) {
    throw new RangeError(`date.day 必须在 1–31（收到 ${day}）。`)
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new RangeError(`date 的时间字段越界（${hour}:${minute}:${second}）。`)
  }
  // JS 会把 2 月 30 日静默滚到 3 月 1 日；这里用 UTC 回读把"不存在的日期"判死。
  const civilUtcMs = Date.UTC(year, month - 1, day)
  const civil = new Date(civilUtcMs)
  if (
    civil.getUTCFullYear() !== year ||
    civil.getUTCMonth() !== month - 1 ||
    civil.getUTCDate() !== day
  ) {
    throw new RangeError(`date 不是真实存在的日期：${year}-${month}-${day}。`)
  }
  return civilUtcMs - offset * MS_PER_MINUTE + (hour * 3600 + minute * 60 + second) * 1000
}

/** 当地日历日（相对 `timeZoneOffsetMinutes`）的起点，UTC 毫秒。 */
function localDayStartUtcMs(utcMs, timeZoneOffsetMinutes) {
  const shifted = new Date(utcMs + timeZoneOffsetMinutes * MS_PER_MINUTE)
  return (
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
    timeZoneOffsetMinutes * MS_PER_MINUTE
  )
}

/** 儒略日（UT）。 */
export function julianDay(utcMs) {
  return utcMs / MS_PER_DAY + UNIX_EPOCH_JULIAN_DAY
}

/**
 * 太阳赤纬 / 赤经 / 均时差（不涉及时区与观测者位置）。
 *
 * @param {number} utcMs
 * @returns {{ declination:number, rightAscension:number, meanLongitude:number, equationOfTimeMinutes:number }}
 */
export function sunEquatorial(utcMs) {
  const jd = julianDay(utcMs)
  const t = (jd - J2000_JULIAN_DAY) / 36525
  const meanLongitude = normalizeDegrees(280.46646 + t * (36000.76983 + t * 0.0003032))
  const meanAnomaly = normalizeDegrees(357.52911 + t * (35999.05029 - 0.0001537 * t))
  const center =
    sinDeg(meanAnomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    sinDeg(2 * meanAnomaly) * (0.019993 - 0.000101 * t) +
    sinDeg(3 * meanAnomaly) * 0.000289
  const trueLongitude = meanLongitude + center
  const node = 125.04 - 1934.136 * t
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * sinDeg(node)
  const meanObliquity =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
  const obliquity = meanObliquity + 0.00256 * cosDeg(node)

  const declination = Math.asin(sinDeg(obliquity) * sinDeg(apparentLongitude)) / DEG
  const rightAscension = normalizeDegrees(
    Math.atan2(cosDeg(obliquity) * sinDeg(apparentLongitude), cosDeg(apparentLongitude)) / DEG,
  )
  const equationOfTimeMinutes =
    4 * normalizeSignedDegrees(meanLongitude - 0.0057183 - rightAscension)

  return { declination, rightAscension, meanLongitude, equationOfTimeMinutes }
}

/** 格林尼治平恒星时（度）。 */
export function greenwichMeanSiderealTime(utcMs) {
  const d = julianDay(utcMs) - J2000_JULIAN_DAY
  const t = d / 36525
  return normalizeDegrees(
    280.46061837 + 360.98564736629 * d + t * t * (0.000387933 - t / 38710000),
  )
}

/**
 * 某一瞬间的太阳位置（**不含**日出/日落/正午，供轨迹采样与内部迭代复用）。
 *
 * @param {number} utcMs
 * @param {{ latitude:number, longitude:number, refraction?:boolean }} options
 */
export function sunPositionAt(utcMs, options) {
  const time = assertFiniteNumber(utcMs, 'utcMs')
  const latitude = assertFiniteNumber(options?.latitude, 'latitude')
  const longitude = assertFiniteNumber(options?.longitude, 'longitude')
  if (latitude < -90 || latitude > 90) {
    throw new RangeError(`latitude 必须在 −90…90（收到 ${latitude}）。`)
  }
  if (longitude < -180 || longitude > 180) {
    throw new RangeError(`longitude 必须在 −180…180（收到 ${longitude}）。`)
  }
  const refraction = options?.refraction === true
  const equatorial = sunEquatorial(time)
  const hourAngle = normalizeSignedDegrees(
    greenwichMeanSiderealTime(time) + longitude - equatorial.rightAscension,
  )
  const sinAltitude =
    sinDeg(latitude) * sinDeg(equatorial.declination) +
    cosDeg(latitude) * cosDeg(equatorial.declination) * cosDeg(hourAngle)
  const altitude = Math.asin(Math.max(-1, Math.min(1, sinAltitude))) / DEG
  const azimuth = normalizeDegrees(
    Math.atan2(
      -cosDeg(equatorial.declination) * sinDeg(hourAngle),
      cosDeg(latitude) * sinDeg(equatorial.declination) -
        sinDeg(latitude) * cosDeg(equatorial.declination) * cosDeg(hourAngle),
    ) / DEG,
  )
  return {
    altitude: refraction ? applyRefraction(altitude) : altitude,
    azimuth,
    hourAngle,
    declination: equatorial.declination,
    rightAscension: equatorial.rightAscension,
    equationOfTimeMinutes: equatorial.equationOfTimeMinutes,
    refractionApplied: refraction,
  }
}

/**
 * Bennett 大气折射（arcmin），只对 `h > −1°` 生效。
 *
 * 为什么不做低空插值/分段：折射在 −1° 以下对"太阳在不在视线上"没有意义，
 * 分析插件用的是几何位置；给出一个近似值反而会让人以为精度可到地平线以下。
 */
export function refractionArcMinutes(altitude) {
  if (!(altitude > -1)) return 0
  const denominator = Math.tan((altitude + 10.3 / (altitude + 5.11)) * DEG)
  if (!Number.isFinite(denominator) || denominator === 0) return 0
  const arcMinutes = 1.02 / denominator
  return arcMinutes > 0 ? arcMinutes : 0
}

function applyRefraction(altitude) {
  return altitude + refractionArcMinutes(altitude) / 60
}

/**
 * 完整的太阳位置（ADR-0064 M1 的公开入口）。
 *
 * @param {{
 *   latitude:number,
 *   longitude:number,
 *   date:number|Date|{year:number,month:number,day:number,hour?:number,minute?:number,second?:number},
 *   trueNorthDeg?:number,
 *   timeZoneOffsetMinutes?:number,
 *   refraction?:boolean,
 * }} input
 * @param {{ refraction?:boolean }} [options] `refraction` 也可放在第二参数（两种写法都支持）
 * @returns {{
 *   altitude:number, azimuth:number, declination:number, hourAngle:number,
 *   equationOfTimeMinutes:number, sunrise:number|null, sunset:number|null,
 *   solarNoon:number, polar:'day'|'night'|null, modelAzimuth:number,
 *   trueNorthDeg:number, refractionApplied:boolean,
 * }}
 */
export function solarPosition(input, options = {}) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('solarPosition 需要一个对象参数。')
  }
  const latitude = assertFiniteNumber(input.latitude, 'latitude')
  const longitude = assertFiniteNumber(input.longitude, 'longitude')
  if (latitude < -90 || latitude > 90) {
    throw new RangeError(`latitude 必须在 −90…90（收到 ${latitude}）。`)
  }
  if (longitude < -180 || longitude > 180) {
    throw new RangeError(`longitude 必须在 −180…180（收到 ${longitude}）。`)
  }
  const timeZoneOffsetMinutes =
    input.timeZoneOffsetMinutes === undefined ? 0 : assertFiniteNumber(input.timeZoneOffsetMinutes, 'timeZoneOffsetMinutes')
  const trueNorthDeg =
    input.trueNorthDeg === undefined ? 0 : assertFiniteNumber(input.trueNorthDeg, 'trueNorthDeg')
  const refraction = input.refraction ?? options.refraction ?? false
  if (typeof refraction !== 'boolean') {
    throw new TypeError('refraction 必须是布尔值。')
  }

  const instant = resolveInstant(input.date, timeZoneOffsetMinutes)
  const position = sunPositionAt(instant, { latitude, longitude, refraction })

  // ── 当地一天的日出/日落/正午 ─────────────────────────────────
  const dayStart = localDayStartUtcMs(instant, timeZoneOffsetMinutes)
  let solarNoon = dayStart + 12 * 3600 * 1000
  // 时角每天转 360°：`H/360` 天就是"离正午还有多久"。赤纬/均时差在一天内
  // 变化极慢，迭代 3 次已收敛到秒级。
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const noonPosition = sunPositionAt(solarNoon, { latitude, longitude, refraction: false })
    solarNoon += (-noonPosition.hourAngle / 360) * MS_PER_DAY
  }
  const noon = sunPositionAt(solarNoon, { latitude, longitude, refraction: false })
  const cosHourAngle =
    (sinDeg(SUNRISE_ALTITUDE) - sinDeg(latitude) * sinDeg(noon.declination)) /
    (cosDeg(latitude) * cosDeg(noon.declination))

  let sunrise = null
  let sunset = null
  let polar = null
  if (!Number.isFinite(cosHourAngle)) {
    // |latitude| = 90°：分母为 0，没有"升/落"可言。
    polar = noon.altitude > SUNRISE_ALTITUDE ? 'day' : 'night'
  } else if (cosHourAngle < -1) {
    polar = 'day'
  } else if (cosHourAngle > 1) {
    polar = 'night'
  } else {
    const hourAngleAtSunrise = Math.acos(cosHourAngle) / DEG
    const halfDay = (hourAngleAtSunrise / 360) * MS_PER_DAY
    sunrise = solarNoon - halfDay
    sunset = solarNoon + halfDay
  }

  return {
    altitude: position.altitude,
    azimuth: position.azimuth,
    declination: position.declination,
    hourAngle: position.hourAngle,
    equationOfTimeMinutes: position.equationOfTimeMinutes,
    sunrise,
    sunset,
    solarNoon,
    polar,
    // 模型方位角：从模型 +Y（图纸北）顺时针。`trueNorthDeg` = 真北在模型坐标
    // 里的方位角，所以"位于真方位 A 的方向"在模型里是 A + trueNorthDeg。
    modelAzimuth: normalizeDegrees(position.azimuth + trueNorthDeg),
    trueNorthDeg: normalizeDegrees(trueNorthDeg),
    refractionApplied: position.refractionApplied,
  }
}
