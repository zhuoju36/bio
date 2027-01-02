import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  collectTriangles,
  greenwichMeanSiderealTime,
  julianDay,
  normalizeDegrees,
  solarPosition,
  sunPositionAt,
  sunVectorsForWindow,
} from '@building-in-one/bio-solar'

test('太阳位置：北京冬至正午高度与方位符合球面天文口径', () => {
  const position = solarPosition({
    latitude: 39.9,
    longitude: 116.4,
    date: { year: 2024, month: 12, day: 21, hour: 12 },
    timeZoneOffsetMinutes: 480,
  })
  assert.ok(position.declination < -23)
  const noon = sunPositionAt(position.solarNoon, { latitude: 39.9, longitude: 116.4 })
  assert.ok(Math.abs(noon.altitude - (90 - Math.abs(39.9 - noon.declination))) <= 0.5)
  assert.ok(Math.abs(noon.azimuth - 180) <= 1)
  assert.equal(normalizeDegrees(-90), 270)
})

test('太阳位置：非法纬度抛 RangeError，不返回假太阳', () => {
  assert.throws(
    () => solarPosition({ latitude: 91, longitude: 0, date: Date.UTC(2024, 0, 1) }),
    RangeError,
  )
})

test('B3-L8：格林尼治平恒星时符合 Meeus 12.4（T²/T³ 项系数）', () => {
  // Meeus《Astronomical Algorithms》Example 12.a：1987-04-10 00:00 UT → θ₀ ≈ 197.693195°
  const meeus12a = greenwichMeanSiderealTime(Date.UTC(1987, 3, 10, 0, 0, 0))
  assert.ok(
    Math.abs(meeus12a - 197.693195) < 1e-5,
    `期望接近 197.693195°，实际 ${meeus12a}`,
  )

  // T = 2 儒略世纪（d = 73050 天）处 T² 与 T 的差值显著，直接对照完整 Meeus 12.4 展开式
  const utcAtT2 = Date.UTC(2000, 0, 1, 12, 0, 0) + 73050 * 86400000
  const d = julianDay(utcAtT2) - 2451545.0
  const t = d / 36525
  const expected = normalizeDegrees(
    280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - (t * t * t) / 38710000,
  )
  // 2.637e7 量级单次 float64 舍入 ULP 为 2^-28 ≈ 3.7e-9，旧缺 t 因子公式误差约 7.7e-4°
  assert.ok(Math.abs(greenwichMeanSiderealTime(utcAtT2) - expected) < 1e-7)
})

test('B3-L8：sunVectorsForWindow 拒绝不存在的日期与越界时区偏移', () => {
  const base = {
    latitude: 39.9,
    longitude: 116.4,
    year: 2024,
    month: 1,
    day: 20,
    startMinutes: 8 * 60,
    endMinutes: 16 * 60,
    stepMinutes: 60,
  }
  assert.throws(() => sunVectorsForWindow({ ...base, month: 2, day: 30 }), RangeError)
  assert.throws(() => sunVectorsForWindow({ ...base, month: 13, day: 1 }), RangeError)
  assert.throws(() => sunVectorsForWindow({ ...base, timeZoneOffsetMinutes: 841 }), RangeError)
  assert.throws(() => sunVectorsForWindow({ ...base, timeZoneOffsetMinutes: -900 }), RangeError)
  assert.throws(
    () => sunVectorsForWindow({ ...base, timeZoneOffsetMinutes: Number.NaN }),
    TypeError,
  )
  assert.throws(() => sunVectorsForWindow({ ...base, day: 1.5 }), TypeError)
})

test('B3-L10：collectTriangles 拒绝负索引与非整数顶点索引', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  assert.throws(
    () => collectTriangles([{ bodyId: 'neg', positions, indices: [-1, 0, 1] }]),
    RangeError,
  )
  assert.throws(
    () => collectTriangles([{ bodyId: 'frac', positions, indices: [0.5, 1, 2] }]),
    RangeError,
  )
  assert.throws(
    () => collectTriangles([{ bodyId: 'nan', positions, indices: [Number.NaN, 1, 2] }]),
    RangeError,
  )
  assert.throws(
    () => collectTriangles([{ bodyId: 'oob', positions, indices: [0, 1, 3] }]),
    RangeError,
  )
})
