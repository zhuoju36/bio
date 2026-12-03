/**
 * 全局数字格式化 `formatDisplayNumber` 的决策点。
 *
 * 用户需求：各处的 `toFixed` / `toPrecision` / 直接字符串化会让位数失控撑破
 * 布局。这里是**唯一**的显示格式化函数，钉住：
 *
 *  1. 默认 6 位有效数字，十进制优先、去无意义尾零；
 *  2. `|v| ≥ 1e6` 或 `0 < |v| < 1e-4` 才用科学计数法（`1.23457e+7`）；
 *  3. `0` / `-0` 写 `0`，`NaN` / `±Infinity` / 非数字写 `—`（坏数据不伪装成 0）；
 *  4. 单位只拼接、不换算；`epsilon` 可选（SI 残差归零由调用方决定）；
 *  5. `significantDigits` 可覆盖，非法值退回 6。
 *
 * 实现住在 `bio-plugin-struct/client/display-number.js`，工作台
 * `client/display-number.js` 只 re-export（与 `units.js` 同一条单向依赖）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DISPLAY_SCIENTIFIC_HIGH,
  DISPLAY_SCIENTIFIC_LOW,
  DISPLAY_SIGNIFICANT_DIGITS,
  formatDisplayNumber,
} from '../display-number.js'

test('常量：默认 6 位有效数字，科学计数法阈值 1e6 / 1e-4', () => {
  assert.equal(DISPLAY_SIGNIFICANT_DIGITS, 6)
  assert.equal(DISPLAY_SCIENTIFIC_HIGH, 1e6)
  assert.equal(DISPLAY_SCIENTIFIC_LOW, 1e-4)
})

test('0 / -0 / ±1：零统一写 0，负零不带负号', () => {
  assert.equal(formatDisplayNumber(0), '0')
  assert.equal(formatDisplayNumber(-0), '0')
  assert.equal(formatDisplayNumber(1), '1')
  assert.equal(formatDisplayNumber(-1), '-1')
  assert.equal(formatDisplayNumber(1.0), '1', '尾零去掉')
})

test('默认 6 位有效数字：7 位及以上的输入被压缩，尾零去掉', () => {
  assert.equal(formatDisplayNumber(1.2345678), '1.23457')
  assert.equal(formatDisplayNumber(-1.2345678), '-1.23457')
  assert.equal(formatDisplayNumber(0.1234567), '0.123457')
  assert.equal(formatDisplayNumber(123.456789), '123.457')
  assert.equal(formatDisplayNumber(1.23), '1.23')
})

test('科学计数法：|v| ≥ 1e6 或 0 < |v| < 1e-4；保留指数正负号', () => {
  assert.equal(formatDisplayNumber(1e-5), '1e-5')
  assert.equal(formatDisplayNumber(-1e-5), '-1e-5')
  assert.equal(formatDisplayNumber(1.2345678e7), '1.23457e+7')
  assert.equal(formatDisplayNumber(1e6), '1e+6')
  assert.equal(formatDisplayNumber(1e12), '1e+12')
  assert.equal(formatDisplayNumber(-1e12), '-1e+12')
  // 恰好 1e-4 仍走十进制（阈值是"小于"）。
  assert.equal(formatDisplayNumber(1e-4), '0.0001')
})

test('NaN / Infinity / 非数字 → 破折号（坏数据不能伪装成 0）', () => {
  assert.equal(formatDisplayNumber(Number.NaN), '—')
  assert.equal(formatDisplayNumber(Number.POSITIVE_INFINITY), '—')
  assert.equal(formatDisplayNumber(Number.NEGATIVE_INFINITY), '—')
  assert.equal(formatDisplayNumber(undefined), '—')
  assert.equal(formatDisplayNumber(null), '—')
  assert.equal(formatDisplayNumber('1.23'), '—')
})

test('单位拼接：只拼后缀；0 与非有限值也按同一约定', () => {
  assert.equal(formatDisplayNumber(1234.5, { unit: 'kN' }), '1234.5 kN')
  assert.equal(formatDisplayNumber(-0.25, { unit: 'kN·m' }), '-0.25 kN·m')
  assert.equal(formatDisplayNumber(0, { unit: 'mm' }), '0 mm')
  assert.equal(formatDisplayNumber(1.23457e7, { unit: 'Pa' }), '1.23457e+7 Pa')
  assert.equal(formatDisplayNumber(Number.NaN, { unit: 'kN' }), '—', '坏数据不拼单位')
})

test('options 覆盖：significantDigits / epsilon；非法值退回默认', () => {
  assert.equal(formatDisplayNumber(1.2345678, { significantDigits: 3 }), '1.23')
  assert.equal(formatDisplayNumber(0.0000123456, { significantDigits: 2 }), '1.2e-5')
  assert.equal(formatDisplayNumber(Number.NaN, { significantDigits: 3 }), '—')
  // 非法位数退回 6（不能让 0 位/非整数把 toExponential 打崩）。
  assert.equal(formatDisplayNumber(1.2345678, { significantDigits: 0 }), '1.23457')
  assert.equal(formatDisplayNumber(1.2345678, { significantDigits: 2.5 }), '1.23457')
  // epsilon 是可选的产品口径：SI 残差可归零，关闭后原样按科学计数法显示。
  assert.equal(formatDisplayNumber(2.9e-11, { epsilon: 1e-9 }), '0')
  assert.equal(formatDisplayNumber(2.9e-11, { epsilon: 1e-9, unit: 'N' }), '0 N')
  assert.equal(formatDisplayNumber(2.9e-11, { epsilon: 0 }), '2.9e-11')
  assert.equal(formatDisplayNumber(1e-5, { epsilon: 1e-4 }), '0')
  assert.equal(formatDisplayNumber(1e-5, { epsilon: Number.NaN }), '1e-5', '非法阈值不启用')
})
