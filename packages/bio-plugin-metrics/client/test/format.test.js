/**
 * `format.js` 的测试（ADR-0067 M0）。
 *
 * 钉住展示口径：面积 1 位 + ` m²`、容积率 2 位、百分比 1 位 + `%`、高度 1 位
 * + ` m`；`null` / `undefined` / 非有限数一律 `—`，**不写 0**——"未绑定用地
 * 红线"和"指标真的是 0"必须在报表里可区分。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MISSING_TEXT,
  formatArea,
  formatFar,
  formatHeight,
  formatPercent,
} from '../metrics/format.js'

test('formatArea：1 位小数 + m²；0 是真实值，null 才是占位符', () => {
  assert.equal(formatArea(12000), '12000.0 m²')
  assert.equal(formatArea(1234.56), '1234.6 m²')
  assert.equal(formatArea(0), '0.0 m²')
  assert.equal(formatArea(null), '—')
  assert.equal(formatArea(undefined), '—')
  assert.equal(formatArea(Number.NaN), '—')
  assert.equal(formatArea(Number.POSITIVE_INFINITY), '—')
  assert.equal(MISSING_TEXT, '—')
})

test('formatFar：2 位小数，无单位；null → —', () => {
  assert.equal(formatFar(2.6), '2.60')
  assert.equal(formatFar(0.5), '0.50')
  assert.equal(formatFar(0), '0.00')
  assert.equal(formatFar(null), '—')
  assert.equal(formatFar(Number.NaN), '—')
})

test('formatPercent：输入比值，1 位 %；null → —', () => {
  assert.equal(formatPercent(0.6), '60.0%')
  assert.equal(formatPercent(0.1234), '12.3%')
  assert.equal(formatPercent(0), '0.0%')
  assert.equal(formatPercent(null), '—')
  assert.equal(formatPercent(undefined), '—')
})

test('formatHeight：输入米，1 位小数 + m；null → —', () => {
  assert.equal(formatHeight(54), '54.0 m')
  assert.equal(formatHeight(3.25), '3.3 m')
  assert.equal(formatHeight(0), '0.0 m')
  assert.equal(formatHeight(null), '—')
  assert.equal(formatHeight(Number.NaN), '—')
})
