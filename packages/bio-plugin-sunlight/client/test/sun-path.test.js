/**
 * 太阳轨迹采样（`sun-path.js`）的语义测试。
 *
 * 钉住四件事：
 *  - **点数与步长严格对应**（含首尾）：145 点（10 min）不是"大概 144 点"；
 *  - 每个方向都是**单位向量**，且 z 分量 = sin(高度角)（世界坐标 Z 向上）；
 *  - 日出前/日落后高度为负（轨迹是整圈，不做裁剪）；
 *  - 真北偏角只是绕 Z 旋转，不改变高度角。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { solarPosition } from '@building-in-one/bio-solar'
import { directionFromAltAz, sunPathSamples } from '@building-in-one/bio-solar'

const BEIJING = { latitude: 39.9, longitude: 116.4, timeZoneOffsetMinutes: 480 }
const DAY = { year: 2024, month: 12, day: 21 }

function unitLength(direction) {
  return Math.hypot(direction[0], direction[1], direction[2])
}

test('步长 10 min → 145 点，首尾落在当地 00:00 / 24:00；步长 60 min → 25 点', () => {
  const samples = sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 10 })
  assert.equal(samples.length, 145, '1440 / 10 + 1')
  assert.equal(
    samples[0].utcMs,
    Date.UTC(2024, 11, 20, 16),
    '北京当地 2024-12-21 00:00 = 2024-12-20T16:00Z',
  )
  assert.equal(samples.at(-1).utcMs - samples[0].utcMs, 86400000, '首尾正好相差 24 h')
  for (let index = 1; index < samples.length; index += 1) {
    assert.equal(samples[index].utcMs - samples[index - 1].utcMs, 10 * 60000)
  }

  const hourly = sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 60 })
  assert.equal(hourly.length, 25)
  assert.equal(hourly.at(-1).utcMs - hourly[0].utcMs, 86400000)
})

test('步长必须整除 1440；非法步长明确抛 RangeError', () => {
  assert.throws(
    () => sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 7 }),
    RangeError,
  )
  assert.throws(
    () => sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 0 }),
    RangeError,
  )
  assert.throws(
    () => sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 1441 }),
    RangeError,
  )
})

test('全部是单位向量，且 z = sin(高度角)、水平分量 = cos(高度角)', () => {
  const samples = sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 10 })
  for (const sample of samples) {
    assert.ok(Math.abs(unitLength(sample.direction) - 1) <= 1e-12, `非单位向量：${sample.direction}`)
    const altitudeRad = (sample.altitude * Math.PI) / 180
    assert.ok(Math.abs(sample.direction[2] - Math.sin(altitudeRad)) <= 1e-12)
    assert.ok(
      Math.abs(Math.hypot(sample.direction[0], sample.direction[1]) - Math.cos(altitudeRad)) <= 1e-12,
    )
  }
})

test('日出前（00:00–日出）与日落后（日落–24:00）高度为负', () => {
  const samples = sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 10 })
  const day = solarPosition({ ...BEIJING, date: DAY })
  assert.ok(day.sunrise !== null && day.sunset !== null, '北京冬至应有日出日落')

  const beforeSunrise = samples.filter((sample) => sample.utcMs < day.sunrise)
  const afterSunset = samples.filter((sample) => sample.utcMs > day.sunset)
  assert.ok(beforeSunrise.length > 0 && afterSunset.length > 0)
  for (const sample of beforeSunrise) {
    assert.ok(sample.altitude < 0, `日出前高度应 < 0：${new Date(sample.utcMs).toISOString()}`)
  }
  for (const sample of afterSunset) {
    assert.ok(sample.altitude < 0, `日落后高度应 < 0：${new Date(sample.utcMs).toISOString()}`)
  }

  // 正午前后一定有点在地平线以上（否则整条轨迹都在地下）。
  assert.ok(samples.some((sample) => sample.altitude > 0))
})

test('真北偏角：只绕 Z 旋转方向，不改变高度角', () => {
  const base = sunPathSamples({ ...BEIJING, ...DAY, date: DAY, stepMinutes: 60 })
  const rotated = sunPathSamples({
    ...BEIJING,
    ...DAY,
    date: DAY,
    stepMinutes: 60,
    trueNorthDeg: 90,
  })
  assert.equal(base.length, rotated.length)
  for (let index = 0; index < base.length; index += 1) {
    assert.equal(rotated[index].altitude, base[index].altitude)
    // 模型方位 = 真方位 + 90°。
    const expected = (base[index].azimuth + 90) % 360
    assert.ok(Math.abs(rotated[index].modelAzimuth - expected) <= 1e-9)
    // 绕 Z 轴 +90°（从 +Y 顺时针）把 (x, y) 变成 (y, −x)。
    const [x, y, z] = base[index].direction
    assert.ok(Math.abs(rotated[index].direction[0] - y) <= 1e-12, 'x′ = y')
    assert.ok(Math.abs(rotated[index].direction[1] + x) <= 1e-12, 'y′ = −x')
    assert.ok(Math.abs(rotated[index].direction[2] - z) <= 1e-12, 'z 不变')
  }
})

test('directionFromAltAz：0°/0° → +Y（北、地平线），90° 方位 → +X（东）', () => {
  const north = directionFromAltAz(0, 0)
  assert.ok(Math.abs(north[0]) < 1e-12 && Math.abs(north[1] - 1) < 1e-12 && Math.abs(north[2]) < 1e-12)
  const east = directionFromAltAz(0, 90)
  assert.ok(Math.abs(east[0] - 1) < 1e-12 && Math.abs(east[1]) < 1e-12)
  const up = directionFromAltAz(90, 0)
  assert.ok(Math.abs(up[0]) < 1e-12 && Math.abs(up[1]) < 1e-12 && Math.abs(up[2] - 1) < 1e-12)
})
