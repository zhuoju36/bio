/**
 * 日照状态容器（`viewer-state.js`）的语义测试。
 *
 * 状态是面板与场景 provider 的唯一交点：钳制/换算错了会表现为"面板显示 12:00、
 * 视口阴影却在别处"。这里只钉纯逻辑，不碰 DOM/three：
 *
 *  - 默认值（北京、冬至、当地 12:00）；
 *  - `minutesOfDay` / 经纬度钳制，NaN 明确抛错；
 *  - 当地 00:00 与"绝对时刻"的换算（含时区偏移）；
 *  - `set()` 相等不发通知、订阅可退订；
 *  - 城市与计算日预设。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CITY_PRESETS,
  SOLAR_DAY_PRESETS,
  createViewerState,
  defaultViewerState,
  localCalendarOf,
  localDayStartUtcMs,
  solarDayPresetIdOf,
  stateDateInput,
  stateInstantUtcMs,
  stateSunlightInput,
} from '../viewer-state.js'

test('默认状态：北京、冬至日 2024-12-21、当地 12:00、阴影与轨迹开', () => {
  const state = createViewerState()
  assert.deepEqual(state.get(), defaultViewerState())
  assert.equal(state.get().cityId, 'beijing')
  assert.equal(state.get().latitude, 39.9)
  assert.equal(state.get().longitude, 116.4)
  assert.equal(state.get().timeZoneOffsetMinutes, 480)
  assert.equal(state.get().year, 2024)
  assert.equal(state.get().month, 12)
  assert.equal(state.get().day, 21)
  assert.equal(state.get().minutesOfDay, 12 * 60)
  assert.equal(state.get().shadowEnabled, true)
  assert.equal(state.get().pathVisible, true)
})

test('当地日界与绝对时刻：北京 2024-12-21 00:00 = 2024-12-20T16:00Z', () => {
  const state = createViewerState()
  assert.equal(localDayStartUtcMs(state.get()), Date.UTC(2024, 11, 20, 16))
  assert.equal(stateInstantUtcMs(state.get()), Date.UTC(2024, 11, 21, 4), '当地 12:00 = 04:00Z')
  assert.equal(stateInstantUtcMs({ ...state.get(), minutesOfDay: 0 }), Date.UTC(2024, 11, 20, 16))
  assert.equal(
    stateInstantUtcMs({ ...state.get(), minutesOfDay: 1440 }),
    Date.UTC(2024, 11, 21, 16),
    '24:00 = 次日当地 00:00',
  )
  assert.deepEqual(stateDateInput(state.get()), { year: 2024, month: 12, day: 21 })
  assert.deepEqual(stateSunlightInput(state.get()), {
    latitude: 39.9,
    longitude: 116.4,
    trueNorthDeg: 0,
    timeZoneOffsetMinutes: 480,
  })
})

test('set()：只接受已知字段，钳制区间，相等时返回 false 且不通知', () => {
  const state = createViewerState()
  const seen = []
  const off = state.subscribe((snapshot) => seen.push(snapshot))

  assert.equal(state.set({ minutesOfDay: 12 * 60 }), false, '没变化不通知')
  assert.deepEqual(seen, [])

  assert.equal(state.set({ minutesOfDay: 2000 }), true)
  assert.equal(state.get().minutesOfDay, 1440, '时刻钳到 24:00')
  assert.equal(state.set({ latitude: 200 }), true)
  assert.equal(state.get().latitude, 90)
  assert.equal(state.set({ longitude: -400 }), true)
  assert.equal(state.get().longitude, -180)
  assert.equal(state.set({ trueNorthDeg: -15 }), true)
  assert.equal(state.get().trueNorthDeg, 345, '真北偏角归一到 [0,360)')

  assert.equal(seen.length, 4)
  assert.equal(state.listenerCount, 1)
  off()
  off() // 幂等
  assert.equal(state.listenerCount, 0)
  assert.equal(state.set({ minutesOfDay: 60 }), true)
  assert.equal(seen.length, 4, '退订后不再收到')
})

test('set()：NaN / 非数字抛 TypeError，不静默吸收', () => {
  const state = createViewerState()
  assert.throws(() => state.set({ minutesOfDay: Number.NaN }), TypeError)
  assert.throws(() => state.set({ latitude: '39.9' }), TypeError)
  assert.throws(() => state.set(null), TypeError)
  // 抛错不能污染当前状态。
  assert.equal(state.get().minutesOfDay, 12 * 60)
})

test('城市与计算日预设：查表/日期匹配/自定义', () => {
  assert.ok(CITY_PRESETS.every((city) => Number.isFinite(city.latitude) && Number.isFinite(city.longitude)))
  assert.deepEqual(
    SOLAR_DAY_PRESETS.map((preset) => `${preset.month}-${preset.day}`),
    ['1-20', '12-21', '6-21', '3-20'],
  )
  const state = createViewerState()
  assert.equal(solarDayPresetIdOf(state.get()), 'winter')
  state.set({ month: 1, day: 20 })
  assert.equal(solarDayPresetIdOf(state.get()), 'dahan')
  state.set({ day: 15 })
  assert.equal(solarDayPresetIdOf(state.get()), 'custom')
})

test('localCalendarOf：按当地时区把绝对时刻拆成日历字段', () => {
  assert.deepEqual(localCalendarOf(Date.UTC(2024, 11, 20, 16), 480), {
    year: 2024,
    month: 12,
    day: 21,
    minutesOfDay: 0,
  })
  assert.deepEqual(localCalendarOf(Date.UTC(2024, 11, 21, 4), 480), {
    year: 2024,
    month: 12,
    day: 21,
    minutesOfDay: 12 * 60,
  })
  assert.deepEqual(localCalendarOf(Date.UTC(2024, 11, 21, 4), 0), {
    year: 2024,
    month: 12,
    day: 21,
    minutesOfDay: 4 * 60,
  })
})
