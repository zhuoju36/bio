/**
 * 太阳位置算法（`solar-position.js`）的语义测试。
 *
 * 这里不做"和实现算一遍再比一遍"的同义反复：每条断言都对着**独立来源**：
 *
 *  1. 二分二至的赤纬极值 ±23.44°、二分 ≈ 0°（天文定义）；
 *  2. 正午高度 = 90° − |纬度 − 赤纬|（球面三角恒等式，独立于本实现）；
 *  3. 北京 2024-12-21 12:00 CST 的**手算参考值**（见下方注释）；
 *  4. NREL SPA 官方算例（Reda & Andreas 论文里的 Golden, CO 基准点）；
 *  5. 极昼/极夜、NaN/非法日期、折射开关、均时差极值的边界行为。
 *
 * 所有角度单位是度，方位角从真北顺时针。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SUNRISE_ALTITUDE,
  normalizeDegrees,
  normalizeSignedDegrees,
  refractionArcMinutes,
  resolveInstant,
  solarPosition,
  sunPositionAt,
} from '@building-in-one/bio-solar'

const BEIJING = { latitude: 39.9, longitude: 116.4, timeZoneOffsetMinutes: 480 }
/** 北京 2024-12-21 12:00 CST = 2024-12-21T04:00Z。 */
const BEIJING_DEC21_NOON_CST = { year: 2024, month: 12, day: 21, hour: 12 }

test('二分二至：赤纬在 ±23.44° 与 0° 附近（|δ| ≤ 0.5°，至点误差 ≤ 0.01°）', () => {
  const equinoxMarch = solarPosition({
    latitude: 39.9,
    longitude: 116.4,
    date: Date.UTC(2024, 2, 20, 12),
  })
  const equinoxSeptember = solarPosition({
    latitude: 39.9,
    longitude: 116.4,
    date: Date.UTC(2024, 8, 22, 12),
  })
  const summer = solarPosition({
    latitude: 39.9,
    longitude: 116.4,
    date: Date.UTC(2024, 5, 21, 12),
  })
  const winter = solarPosition({
    latitude: 39.9,
    longitude: 116.4,
    date: Date.UTC(2024, 11, 21, 12),
  })

  assert.ok(Math.abs(equinoxMarch.declination) <= 0.5, `春分 δ=${equinoxMarch.declination}`)
  assert.ok(
    Math.abs(equinoxSeptember.declination) <= 0.5,
    `秋分 δ=${equinoxSeptember.declination}`,
  )
  // 2024 年夏至 6-21、冬至 12-21；黄赤交角 23.4365°，赤纬极值应落在 ±23.44° 内。
  assert.ok(Math.abs(summer.declination - 23.44) <= 0.01, `夏至 δ=${summer.declination}`)
  assert.ok(Math.abs(winter.declination + 23.44) <= 0.01, `冬至 δ=${winter.declination}`)
})

test('正午高度 = 90 − |纬度 − 赤纬|，正午方位：北半球约 180°、南半球约 0°', () => {
  const position = solarPosition({ ...BEIJING, date: BEIJING_DEC21_NOON_CST })
  const atNoon = sunPositionAt(position.solarNoon, { latitude: 39.9, longitude: 116.4 })
  const expectedAltitude = 90 - Math.abs(39.9 - atNoon.declination)
  assert.ok(
    Math.abs(atNoon.altitude - expectedAltitude) <= 0.5,
    `正午高度 ${atNoon.altitude} vs 公式 ${expectedAltitude}`,
  )
  assert.ok(Math.abs(atNoon.azimuth - 180) <= 0.5, `北纬中纬正午方位 ${atNoon.azimuth}`)

  // 南半球中纬：太阳在正午位于**北**侧，方位 ≈ 0°/360°。
  const south = solarPosition({
    latitude: -30,
    longitude: 116.4,
    date: { year: 2024, month: 12, day: 21, hour: 12 },
  })
  const southAtNoon = sunPositionAt(south.solarNoon, { latitude: -30, longitude: 116.4 })
  const southExpected = 90 - Math.abs(-30 - southAtNoon.declination)
  assert.ok(Math.abs(southAtNoon.altitude - southExpected) <= 0.5)
  const southAzimuthFromNorth = normalizeDegrees(southAtNoon.azimuth)
  assert.ok(
    Math.min(southAzimuthFromNorth, 360 - southAzimuthFromNorth) <= 0.5,
    `南纬 30° 正午方位应接近正北（0°/360°），实际 ${southAzimuthFromNorth}`,
  )
})

test('北京 2024-12-21 12:00 CST：与手算参考值偏差 ≤ 0.5°', () => {
  /*
   * 手算参考（本测试的独立来源，不用本实现）：
   *
   *  - 2024 年冬至时刻太阳视赤纬 δ = −23.4367°（黄赤交角 23.4367°；
   *    USNO / IMCCE 2024 年二分二至表，冬至 2024-12-21 09:20 UTC）；
   *  - 均时差 EoT ≈ +1.9 min（Meeus《Astronomical Algorithms》28.1 的一阶式
   *    EoT = 9.87 sin2B − 7.53 cosB − 1.5 sinB，B = 360°(N−81)/365，N=356
   *    → +0.91 min；同一天 NOAA 表值在 +1…+2 min 之间，取 +1.9 min）；
   *  - 北京 116.4°E、东八区：04:00 UTC 的平太阳时 = 4 + 116.4/15 = 11.76 h，
   *    真太阳时 = 11.76 + 1.9/60 = 11.7917 h → 时角 H = 15°(11.7917 − 12) = −3.125°；
   *  - sin h = sinφ sinδ + cosφ cosδ cosH（φ=39.9°）→ h = 26.596°；
   *  - A = atan2(−cosδ sinH, cosφ sinδ − sinφ cosδ cosH) → A = 176.793°。
   *
   * 所以参考值：altitude 26.596°、azimuth 176.793°（真北顺时针）。
   * 允许 0.5°：覆盖 EoT 取值的 ±1 min（≈0.25° 时角）与折射口径差异。
   */
  const position = solarPosition({ ...BEIJING, date: BEIJING_DEC21_NOON_CST })
  assert.ok(
    Math.abs(position.altitude - 26.596) <= 0.5,
    `altitude=${position.altitude}（参考 26.596°）`,
  )
  assert.ok(
    Math.abs(position.azimuth - 176.793) <= 0.5,
    `azimuth=${position.azimuth}（参考 176.793°）`,
  )
  // 同一时刻的赤纬/均时差也应在手算输入附近（证明用的是同一套天文量）。
  assert.ok(Math.abs(position.declination + 23.4367) <= 0.02, `δ=${position.declination}`)
  assert.ok(Math.abs(position.equationOfTimeMinutes - 1.9) <= 0.5, `EoT=${position.equationOfTimeMinutes}`)

  // 北京冬至日出/日落：公开值约 07:33 / 16:53 CST（timeanddate 北京 2024-12）。
  const sunriseLocalMinutes =
    ((position.sunrise + BEIJING.timeZoneOffsetMinutes * 60000) % 86400000) / 60000
  const sunsetLocalMinutes =
    ((position.sunset + BEIJING.timeZoneOffsetMinutes * 60000) % 86400000) / 60000
  assert.ok(Math.abs(sunriseLocalMinutes - (7 * 60 + 33)) <= 5, `日出 ${sunriseLocalMinutes}`)
  assert.ok(Math.abs(sunsetLocalMinutes - (16 * 60 + 53)) <= 5, `日落 ${sunsetLocalMinutes}`)

  // 日出/日落时刻反算高度应回到标准地平线 −0.833°（含 34′ 折射 + 16′ 半径）。
  const atSunrise = sunPositionAt(position.sunrise, { latitude: 39.9, longitude: 116.4 })
  const atSunset = sunPositionAt(position.sunset, { latitude: 39.9, longitude: 116.4 })
  assert.ok(Math.abs(atSunrise.altitude - SUNRISE_ALTITUDE) <= 0.2, `日出高度 ${atSunrise.altitude}`)
  assert.ok(Math.abs(atSunset.altitude - SUNRISE_ALTITUDE) <= 0.2, `日落高度 ${atSunset.altitude}`)
})

test('NREL SPA 官方算例：Golden, CO 2003-10-17 12:30:30 MST（含折射）偏差 ≤ 0.1°', () => {
  /*
   * 来源：Reda, I. & Andreas, A., "Solar Position Algorithm for Solar Radiation
   * Applications", NREL/TP-560-34302（2008 修订版）的数值算例：
   *
   *   地点 Golden, CO：纬度 39.742476°、经度 −105.1786°、海拔 1830.14 m
   *   时间 2003-10-17 12:30:30（UTC−7）= 2003-10-17T19:30:30Z
   *   参考输出：天顶角 50.11162°、方位角 194.34024°
   *
   * 本实现的方位角约定与 SPA 相同（从真北顺时针）。天顶角 = 90° − 高度角。
   */
  const position = solarPosition({
    latitude: 39.742476,
    longitude: -105.1786,
    date: Date.UTC(2003, 9, 17, 19, 30, 30),
    refraction: true,
  })
  const zenith = 90 - position.altitude
  assert.ok(Math.abs(zenith - 50.11162) <= 0.1, `天顶角 ${zenith}（参考 50.11162°）`)
  assert.ok(
    Math.abs(position.azimuth - 194.34024) <= 0.1,
    `方位角 ${position.azimuth}（参考 194.34024°）`,
  )
})

test('极昼/极夜：|lat| = 70 的夏至/冬至 sunrise/sunset 为 null，太阳正午仍有值', () => {
  const cases = [
    { latitude: 70, label: '北极圈内夏至', date: Date.UTC(2024, 5, 21, 12), polar: 'day' },
    { latitude: 70, label: '北极圈内冬至', date: Date.UTC(2024, 11, 21, 12), polar: 'night' },
    { latitude: -70, label: '南极圈内夏至', date: Date.UTC(2024, 5, 21, 12), polar: 'night' },
    { latitude: -70, label: '南极圈内冬至', date: Date.UTC(2024, 11, 21, 12), polar: 'day' },
  ]
  for (const item of cases) {
    const position = solarPosition({
      latitude: item.latitude,
      longitude: 0,
      date: item.date,
    })
    assert.equal(position.sunrise, null, `${item.label} 不应有日出`)
    assert.equal(position.sunset, null, `${item.label} 不应有日落`)
    assert.equal(position.polar, item.polar, item.label)
    // 正午（当天太阳最高点）一定存在：极夜也有"正午"，只是在地平线以下。
    assert.ok(Number.isFinite(position.solarNoon), `${item.label} 应有正午时刻`)
  }

  // |lat| > 66.5 但不极昼/极夜的边角：纬度 67 的春分有正常日出日落。
  const spring = solarPosition({ latitude: 67, longitude: 0, date: Date.UTC(2024, 2, 20, 12) })
  assert.equal(spring.polar, null)
  assert.ok(Number.isFinite(spring.sunrise))
  assert.ok(Number.isFinite(spring.sunset))
})

test('NaN / 非法输入：明确抛 TypeError/RangeError（不静默返回 null）', () => {
  assert.throws(
    () => solarPosition({ latitude: Number.NaN, longitude: 116.4, date: Date.UTC(2024, 11, 21) }),
    TypeError,
  )
  assert.throws(
    () => solarPosition({ latitude: 39.9, longitude: Number.NaN, date: Date.UTC(2024, 11, 21) }),
    TypeError,
  )
  assert.throws(
    () => solarPosition({ latitude: 39.9, longitude: 116.4, date: Number.NaN }),
    TypeError,
  )
  assert.throws(() => solarPosition({ latitude: 39.9, longitude: 116.4 }), TypeError)
  assert.throws(
    () => solarPosition({ latitude: 91, longitude: 116.4, date: Date.UTC(2024, 11, 21) }),
    RangeError,
  )
  assert.throws(
    () => solarPosition({ latitude: 39.9, longitude: 181, date: Date.UTC(2024, 11, 21) }),
    RangeError,
  )
  assert.throws(
    () =>
      solarPosition({
        latitude: 39.9,
        longitude: 116.4,
        date: { year: 2024, month: 2, day: 30 },
        timeZoneOffsetMinutes: 480,
      }),
    RangeError,
  )
  assert.throws(
    () =>
      solarPosition({
        latitude: 39.9,
        longitude: 116.4,
        date: { year: 2024, month: 12, day: 21 },
        timeZoneOffsetMinutes: 15 * 60,
      }),
    RangeError,
  )
})

test('date 入参三种形态等价；对象形式按 timeZoneOffsetMinutes 解释为当地墙上时间', () => {
  const utc = Date.UTC(2024, 11, 21, 4)
  assert.equal(resolveInstant(utc, 480), utc)
  assert.equal(resolveInstant(new Date(utc), 480), utc)
  assert.equal(resolveInstant({ year: 2024, month: 12, day: 21, hour: 12 }, 480), utc)
  assert.equal(
    resolveInstant({ year: 2024, month: 12, day: 21, hour: 12 }, 0),
    Date.UTC(2024, 11, 21, 12),
    '不给 offset 时对象形式按 UTC',
  )
  const a = solarPosition({ ...BEIJING, date: BEIJING_DEC21_NOON_CST })
  const b = solarPosition({ ...BEIJING, date: utc })
  assert.equal(a.altitude, b.altitude)
  assert.equal(a.azimuth, b.azimuth)
})

test('均时差：11 月初约 +16.4 min、2 月中约 −14.2 min（极值处 ±0.6 min）', () => {
  const november = solarPosition({ latitude: 0, longitude: 0, date: Date.UTC(2024, 10, 3, 12) })
  const february = solarPosition({ latitude: 0, longitude: 0, date: Date.UTC(2024, 1, 11, 12) })
  assert.ok(Math.abs(november.equationOfTimeMinutes - 16.4) <= 0.6, `${november.equationOfTimeMinutes}`)
  assert.ok(Math.abs(february.equationOfTimeMinutes + 14.2) <= 0.6, `${february.equationOfTimeMinutes}`)
})

test('大气折射：默认关闭；打开后低空太阳高度升高，地平线处约 29′', () => {
  const geometric = solarPosition({ ...BEIJING, date: { ...BEIJING_DEC21_NOON_CST, hour: 15 } })
  const refracted = solarPosition({
    ...BEIJING,
    date: { ...BEIJING_DEC21_NOON_CST, hour: 15 },
    refraction: true,
  })
  assert.equal(geometric.refractionApplied, false)
  assert.equal(refracted.refractionApplied, true)
  assert.ok(refracted.altitude > geometric.altitude, '折射只会把太阳抬高')
  assert.equal(refracted.azimuth, geometric.azimuth, '折射不改变方位角')

  // Bennett 公式在 h=5° 给出约 9.67′；h=0° 约 29′（低于标准 34′，属该公式口径）。
  assert.ok(Math.abs(refractionArcMinutes(5) - 9.67) <= 0.05, `${refractionArcMinutes(5)}`)
  assert.ok(Math.abs(refractionArcMinutes(0) - 29) <= 1, `${refractionArcMinutes(0)}`)
  assert.equal(refractionArcMinutes(-5), 0, '地平线以下不做折射修正')
})

test('方位角约定：从真北顺时针（0=北、90=东、180=南、270=西），并归一到 [0,360)', () => {
  assert.equal(normalizeDegrees(-10), 350)
  assert.equal(normalizeDegrees(370), 10)
  assert.equal(normalizeSignedDegrees(190), -170)
  assert.equal(normalizeSignedDegrees(-190), 170)

  // 冬至上午（北京 09:00 CST）：太阳在东南，方位应在 (90, 180)；
  // 下午（15:00 CST）：太阳在西南，方位应在 (180, 270)。
  const morning = solarPosition({ ...BEIJING, date: { ...BEIJING_DEC21_NOON_CST, hour: 9 } })
  const afternoon = solarPosition({ ...BEIJING, date: { ...BEIJING_DEC21_NOON_CST, hour: 15 } })
  assert.ok(morning.azimuth > 90 && morning.azimuth < 180, `上午方位 ${morning.azimuth}`)
  assert.ok(afternoon.azimuth > 180 && afternoon.azimuth < 270, `下午方位 ${afternoon.azimuth}`)
  assert.ok(morning.altitude > 0 && afternoon.altitude > 0)
})

test('trueNorthDeg：模型方位 = 真方位 + 真北偏角（真北在模型里的方位角）', () => {
  const base = solarPosition({ ...BEIJING, date: BEIJING_DEC21_NOON_CST })
  const rotated = solarPosition({ ...BEIJING, date: BEIJING_DEC21_NOON_CST, trueNorthDeg: 15 })
  assert.equal(rotated.azimuth, base.azimuth, '真方位不随模型旋转改变')
  assert.ok(Math.abs(normalizeDegrees(base.modelAzimuth + 15) - rotated.modelAzimuth) < 1e-9)
  assert.equal(rotated.trueNorthDeg, 15)
})
