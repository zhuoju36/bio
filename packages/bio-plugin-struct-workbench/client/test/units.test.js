import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  formatNumber,
  parseDisplayNumber,
  toDisplayDensity,
  toDisplayElevation,
  toDisplayForce,
  toDisplayLength,
  toDisplayLineLoad,
  toDisplayMeasure,
  toDisplayModulus,
  toDisplayMoment,
  toDisplayRotation,
  toDisplaySurfaceLoad,
  toSIForce,
  toSILineLoad,
  toSIMoment,
  toSISurfaceLoad,
} from '../units.js'

test('长度：0.3 m 显示为 300 mm（界面层唯一换算点）', () => {
  assert.equal(toDisplayLength(0.3), '300 mm')
})

test('长度：4 m 显示为 4000 mm，不是 4 mm', () => {
  assert.equal(toDisplayLength(4), '4000 mm')
})

test('长度：位移 7.5e-5 m 显示为 0.075 mm', () => {
  assert.equal(toDisplayLength(7.5e-5), '0.075 mm')
})

test('长度：非有限值显示破折号，不显示 NaN/Infinity', () => {
  assert.equal(toDisplayLength(Number.NaN), '—')
  assert.equal(toDisplayLength(Number.POSITIVE_INFINITY), '—')
  assert.equal(toDisplayLength(undefined), '—')
  assert.equal(toDisplayLength(null), '—')
})

test('转角：7.6e-4 rad 用科学计数法，避免抄错零', () => {
  assert.equal(toDisplayRotation(7.6e-4), '7.6e-4 rad')
  assert.equal(toDisplayRotation(0.0012), '1.2e-3 rad')
  assert.equal(toDisplayRotation(0), '0 rad')
  assert.equal(toDisplayRotation(undefined), '—')
})

test('力与力矩：N → kN、N·m → kN·m', () => {
  assert.equal(toDisplayForce(60000), '60 kN')
  assert.equal(toDisplayForce(90000), '90 kN')
  assert.equal(toDisplayMoment(12000), '12 kN·m')
  assert.equal(toDisplayMoment(undefined), '—')
})

test('弹性模量：Pa → kN/m²', () => {
  assert.equal(toDisplayModulus(3e10), '3e7 kN/m²')
  assert.equal(toDisplayModulus(2.06e11), '2.06e8 kN/m²')
  assert.equal(toDisplayModulus(Number.NaN), '—')
})

test('密度保持 kg/m³，不做单位换算', () => {
  assert.equal(toDisplayDensity(2500), '2500 kg/m³')
  assert.equal(toDisplayDensity(0), '0 kg/m³')
})

test('线荷载与面荷载：N/m → kN/m、N/m² → kN/m²', () => {
  assert.equal(toDisplayLineLoad(5000), '5 kN/m')
  assert.equal(toDisplaySurfaceLoad(2000), '2 kN/m²')
})

test('楼层标高按米显示（不是 mm）', () => {
  assert.equal(toDisplayElevation(3.6), '3.6 m')
  assert.equal(toDisplayElevation(0), '0 m')
})

test('toDisplayMeasure 按结果自带单位选择换算，不假定一定是长度', () => {
  assert.equal(toDisplayMeasure(0.0008, 'rad'), '8e-4 rad')
  assert.equal(toDisplayMeasure(0.3, 'm'), '300 mm')
  assert.equal(toDisplayMeasure(60000, 'N'), '60 kN')
  assert.equal(toDisplayMeasure(12000, 'N·m'), '12 kN·m')
  assert.equal(toDisplayMeasure(1.5, undefined), '1.5')
  assert.equal(toDisplayMeasure(1.5, 'kN'), '1.5 kN')
  assert.equal(toDisplayMeasure(Number.NaN, 'rad'), '—')
})

test('formatNumber：大数/小数用指数、常规区间的整数不带小数尾巴', () => {
  assert.equal(formatNumber(300), '300')
  assert.equal(formatNumber(0.075), '0.075')
  assert.equal(formatNumber(1234567), '1.23457e6')
  assert.equal(formatNumber(0.0001234567), '1.23457e-4')
  assert.equal(formatNumber(0), '0')
})

/* ─────────────────── 反向换算：界面输入 → 文档 SI ─────────────────── */

test('toSIForce / toSILineLoad / toSISurfaceLoad / toSIMoment：kN 系列 → N 系列', () => {
  assert.equal(toSIForce('-10'), -10_000)
  assert.equal(toSILineLoad('-10'), -10_000)
  assert.equal(toSISurfaceLoad('2.5'), 2_500)
  assert.equal(toSIMoment('30'), 30_000)
  // 数值本身（已转过）也接受：对话框读 input.value 是字符串，测试/桥接可能给数字。
  assert.equal(toSIForce(10), 10_000)
})

test('反向换算：空串 / NaN / Infinity / 非数一律 undefined，不折成 0', () => {
  for (const bad of ['', '   ', 'abc', 'NaN', 'Infinity', '-Infinity', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(parseDisplayNumber(bad), undefined, `${String(bad)} 不是可提交的数值`)
    assert.equal(toSIForce(bad), undefined)
  }
  assert.equal(parseDisplayNumber('0'), 0)
  assert.equal(toSIForce('0'), 0)
})

test('反向换算与显示换算互逆（同一份口径，不各写一套）', () => {
  assert.equal(toSIForce(toDisplayForce(12_000).replace(' kN', '')), 12_000)
  assert.equal(toSILineLoad(toDisplayLineLoad(-30_000).replace(' kN/m', '')), -30_000)
  assert.equal(toSISurfaceLoad(toDisplaySurfaceLoad(2_000).replace(' kN/m²', '')), 2_000)
})
