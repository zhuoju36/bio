/**
 * 累计日照色阶（`client/analysis/color-scale.js`）的纯函数测试（M2）。
 *
 * 色阶是数据编码：0 → 蓝、满窗 → 红、中间单调（红分量不减、蓝分量不增），
 * 非法输入返回 null（调用方据此"不画这个点"）。colorbar 的刻度与渐变也从
 * 这一份色阶来，保证"图里颜色"和"图例颜色"不会出现两套口径。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SUNLIGHT_HEAT_STOPS,
  formatSunlightHours,
  sunlightColorbarTicks,
  sunlightHeatColor,
  sunlightHeatGradientCss,
  sunlightHeatRatio,
} from '../analysis/color-scale.js'

function almostEqual(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `期望 ${expected}（±${epsilon}），实际 ${actual}`,
  )
}

test('端点：0 → 蓝、满窗 → 红；越界夹紧', () => {
  assert.deepEqual(sunlightHeatColor(0, 480), [0, 0, 1])
  assert.deepEqual(sunlightHeatColor(480, 480), [1, 0, 0])
  // 越界：少于 0 当 0，多于窗口当满。
  assert.deepEqual(sunlightHeatColor(-30, 480), [0, 0, 1])
  assert.deepEqual(sunlightHeatColor(600, 480), [1, 0, 0])
  assert.equal(sunlightHeatRatio(240, 480), 0.5)
})

test('中间单调：红分量不减、蓝分量不增、绿分量在中间最高', () => {
  let previousRed = -Infinity
  let previousBlue = Infinity
  let greenPeak = 0
  for (let index = 0; index <= 100; index += 1) {
    const color = sunlightHeatColor((index / 100) * 480, 480)
    assert.ok(color !== null)
    const [red, green, blue] = color
    for (const channel of color) assert.ok(channel >= 0 && channel <= 1, '颜色分量应在 0…1')
    assert.ok(red >= previousRed - 1e-12, `红分量在 ${index}% 处回退了`)
    assert.ok(blue <= previousBlue + 1e-12, `蓝分量在 ${index}% 处回升了`)
    previousRed = red
    previousBlue = blue
    greenPeak = Math.max(greenPeak, green)
  }
  assert.ok(greenPeak > 0.8, `绿分量峰值 ${greenPeak} 应接近 0.85`)

  // 中点（半窗）应落在绿段：红低、绿高、蓝低。
  const middle = sunlightHeatColor(240, 480)
  assert.ok(middle[0] < 0.1, `中点的红分量 ${middle[0]} 应很小`)
  assert.ok(middle[1] > 0.8, `中点的绿分量 ${middle[1]} 应很高`)
  assert.ok(middle[2] < 0.3, `中点的蓝分量 ${middle[2]} 应很低`)
  // 五段色阶的停靠点顺序（蓝→青→绿→黄→红）。
  assert.deepEqual(
    SUNLIGHT_HEAT_STOPS.map((stop) => stop.t),
    [0, 0.25, 0.5, 0.75, 1],
  )
})

test('无数据：非有限分钟数 / 非正窗口 → null（调用方不画该点）', () => {
  assert.equal(sunlightHeatColor(Number.NaN, 480), null)
  assert.equal(sunlightHeatColor(10, Number.NaN), null)
  assert.equal(sunlightHeatColor(10, 0), null)
  assert.equal(sunlightHeatColor(10, -480), null)
  assert.equal(sunlightHeatRatio(Number.POSITIVE_INFINITY, 480), null)
})

test('colorbar 刻度：上 → 下（窗口时长 → 0），按小时保留 1 位小数', () => {
  assert.deepEqual(sunlightColorbarTicks(480), ['8.0', '6.0', '4.0', '2.0', '0.0'])
  assert.deepEqual(sunlightColorbarTicks(360), ['6.0', '4.5', '3.0', '1.5', '0.0'])
  assert.deepEqual(sunlightColorbarTicks(480, 3), ['8.0', '4.0', '0.0'])
  assert.deepEqual(sunlightColorbarTicks(0), [])
  assert.deepEqual(sunlightColorbarTicks(Number.NaN), [])
  assert.equal(formatSunlightHours(480), '8.0')
  assert.equal(formatSunlightHours(90), '1.5')
  assert.equal(formatSunlightHours(Number.NaN), '—')
})

test('colorbar 渐变：to top、蓝在下端（0%）、红在上端（100%）', () => {
  const gradient = sunlightHeatGradientCss()
  assert.match(gradient, /^linear-gradient\(to top, /)
  assert.match(gradient, /rgb\(0, 0, 255\) 0\.0%/)
  assert.match(gradient, /rgb\(255, 0, 0\) 100\.0%/)
  // 五个停靠点都在。
  assert.equal((gradient.match(/rgb\(/g) ?? []).length, 5)
  almostEqual(sunlightHeatColor(240, 480)[1], 0.851, 1e-3)
})
