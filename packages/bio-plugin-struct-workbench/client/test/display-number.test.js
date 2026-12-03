/**
 * 显示层「小数量级归零」的纯函数测试。
 *
 * 用户裁决（2026-11-23）：`2.9e-11` 这类求解器残差在前端显示成 0 即可。
 * 阈值 1e-9 **以 SI（N / N·m / m / rad）计**——换算到 kN/mm 后阈值会变
 * （1e-9 N = 1e-12 kN），拿显示值比较会让同一条规则在不同量纲下不一致。
 *
 * 钉住的决策点：
 *
 *  1. 小于阈值 → `0.000`（含负残差与 -0）；
 *  2. 0.0001 这类**真实小量**不归零（4 位小数不能显示成 0.000）；
 *  3. NaN / ±Infinity **原样标注**，绝不归零（数据坏了 ≠ 很小）；
 *  4. 只影响显示：单位换算函数在 SI 阈值上归零，非零值仍走原格式化；
 *  5. CSV 导出不在本模块——它读的是数据原值，这里不改数据。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DISPLAY_EPSILON,
  displayNumber,
  isNegligible,
  toDisplayForce,
  toDisplayLength,
  toDisplayMeasure,
  toDisplayMoment,
  toDisplayRotation,
} from '../units.js'

test('阈值：1e-9（SI，N / N·m / m / rad）', () => {
  assert.equal(DISPLAY_EPSILON, 1e-9)
  assert.equal(isNegligible(2.9e-11), true)
  assert.equal(isNegligible(-1e-12), true)
  assert.equal(isNegligible(0), true)
  assert.equal(isNegligible(1e-9), false, '恰好等于阈值不算"小"')
  assert.equal(isNegligible(1e-8), false)
  assert.equal(isNegligible(Number.NaN), false)
  assert.equal(isNegligible(Number.POSITIVE_INFINITY), false)
  assert.equal(isNegligible('1e-12'), false)
})

test('displayNumber：小残差归零为 0.000（含负残差）', () => {
  assert.equal(displayNumber(2.9e-11), '0.000')
  assert.equal(displayNumber(-1e-12), '0.000')
  assert.equal(displayNumber(0), '0.000')
  assert.equal(displayNumber(-0), '0.000')
})

test('displayNumber：0.0001 不归零——真实小量要读得出来', () => {
  assert.equal(displayNumber(0.0001), '0.0001')
  assert.equal(displayNumber(-0.0001), '-0.0001')
  assert.equal(displayNumber(0.000123456), '0.000123')
})

test('displayNumber：按 digits 位有效数字压缩常规值', () => {
  assert.equal(displayNumber(1.23456), '1.23')
  assert.equal(displayNumber(-12.3456), '-12.3')
  assert.equal(displayNumber(123456), '123000')
  assert.equal(displayNumber(1.23456, { digits: 5 }), '1.2346')
  assert.equal(displayNumber(0, { digits: 2 }), '0.00')
})

test('displayNumber：NaN / ±Infinity 原样标注，不归零', () => {
  assert.equal(displayNumber(Number.NaN), 'NaN')
  assert.equal(displayNumber(Number.POSITIVE_INFINITY), 'Infinity')
  assert.equal(displayNumber(Number.NEGATIVE_INFINITY), '-Infinity')
  // 非数字与 units.js 其它出口一致：破折号
  assert.equal(displayNumber(undefined), '—')
  assert.equal(displayNumber(null), '—')
  assert.equal(displayNumber('0.1'), '—')
})

test('displayNumber：epsilon 可按调用方覆盖（阈值仍以传入单位计）', () => {
  assert.equal(displayNumber(1e-5, { epsilon: 1e-4 }), '0.000')
  assert.equal(displayNumber(5e-5, { epsilon: 1e-4 }), '0.000')
  assert.equal(displayNumber(1e-9, { epsilon: 0 }), '1e-9', '非法阈值退回默认 1e-9')
})

test('单位换算在 SI 阈值上归零，零值统一带单位写成 0.000 <unit>', () => {
  // 2.9e-11 N 的水平反力残差：显示为 0.000 kN，而不是 2.9e-14 kN
  assert.equal(toDisplayForce(2.9e-11), '0.000 kN')
  assert.equal(toDisplayMoment(-1e-12), '0.000 kN·m')
  assert.equal(toDisplayLength(2.9e-11), '0.000 m')
  assert.equal(toDisplayRotation(-1e-12), '0.000 rad')
  assert.equal(toDisplayMeasure(2.9e-11, 'N'), '0.000 kN')
  // 真实小量不归零：0.0001 m 在缺省 m 口径下仍是 0.0001 m
  assert.equal(toDisplayLength(0.0001), '0.0001 m')
  // 非有限值仍显示破折号（不伪装成 0）
  assert.equal(toDisplayForce(Number.NaN), '—')
  assert.equal(toDisplayMoment(Number.POSITIVE_INFINITY), '—')
})
