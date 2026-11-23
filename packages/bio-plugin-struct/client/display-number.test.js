/**
 * 视口显示层「小数量级归零」的纯函数测试（`display-number.js`）。
 *
 * 与工作台 `units.js` 的 `displayNumber()` 是**同一条产品规则**的两个落点：
 * 两个客户端插件互不依赖，所以阈值各钉一次；这里只测视口真正用到的
 * `isNegligible` / `zeroText` / `formatReadout`。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DISPLAY_EPSILON, formatReadout, isNegligible, zeroText } from './display-number.js'

test('阈值 1e-9（SI）与归零文案 0.000', () => {
  assert.equal(DISPLAY_EPSILON, 1e-9)
  assert.equal(zeroText(), '0.000')
  assert.equal(isNegligible(2.9e-11), true)
  assert.equal(isNegligible(-1e-12), true)
  assert.equal(isNegligible(0), true)
  assert.equal(isNegligible(1e-9), false, '恰好等于阈值不算"小"')
  assert.equal(isNegligible(0.0001), false)
})

test('isNegligible：NaN / Infinity / 非数字都不算"小"（不能把坏数据显示成 0）', () => {
  assert.equal(isNegligible(Number.NaN), false)
  assert.equal(isNegligible(Number.POSITIVE_INFINITY), false)
  assert.equal(isNegligible(undefined), false)
  assert.equal(isNegligible(null), false)
  assert.equal(isNegligible('1e-12'), false)
})

test('formatReadout：小残差写 0.000，常规值按固定小数位；非有限值写破折号', () => {
  assert.equal(formatReadout(2.9e-11), '0.000')
  assert.equal(formatReadout(-1e-12), '0.000')
  assert.equal(formatReadout(0), '0.000')
  assert.equal(formatReadout(0.1234), '0.123')
  assert.equal(formatReadout(0.5, { digits: 2 }), '0.50')
  assert.equal(formatReadout(Number.NaN), '—')
  assert.equal(formatReadout(Number.POSITIVE_INFINITY), '—')
  // 显示单位的阈值可覆盖（例如 mm 读数按 mm 判定时）
  assert.equal(formatReadout(0.0001, { epsilon: 1e-3 }), '0.000')
})
