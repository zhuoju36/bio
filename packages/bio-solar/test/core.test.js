import assert from 'node:assert/strict'
import { test } from 'node:test'

import { normalizeDegrees, solarPosition, sunPositionAt } from '@building-in-one/bio-solar'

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
