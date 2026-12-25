import assert from 'node:assert/strict'
import test from 'node:test'

import { secondOrderAxisFactor, secondOrderForColumn } from './secondOrder.ts'
import type { SecondOrderAxisInput } from './secondOrder.ts'

const fc = 14.3e6
const A = 0.5 * 0.5
const h = 0.5
const h0 = 0.46
const lc = 3

function axis(overrides: Partial<SecondOrderAxisInput> = {}) {
  const outcome = secondOrderAxisFactor({
    N: 800e3,
    M1: 150e3,
    M2: 300e3,
    lc,
    dimension: h,
    h0,
    fc,
    A,
    ...overrides,
  })
  if (!outcome.ok) throw new Error(outcome.reason)
  return outcome.result
}

test('6.2.3 豁免：μ≤0.9、M1/M2=0.9≤0.9 且 lc/i=20.78≤23.2 → 系数 1（即使 Cm·ηns>1）', () => {
  const result = axis({ M1: 270e3 })
  assert.equal(result.exempt, true)
  assert.equal(result.factor, 1)
  assert.ok(Math.abs((result.ratio ?? 0) - 0.9) < 1e-12)
  assert.ok(Math.abs((result.mu ?? 0) - 800e3 / (fc * A)) < 1e-12)
  assert.ok(Math.abs((result.lambda ?? 0) - 20.784609690826525) < 1e-12)
  assert.equal(result.slendernessLimit, 23.2)
  assert.ok(Math.abs((result.Cm ?? 0) - 0.97) < 1e-12)
  // 即使 Cm·ηns>1，6.2.3 三条件满足时仍不放大。
  assert.ok(Math.abs((result.etaNs ?? 0) - 1.0322492697176242) < 1e-12)
  assert.ok((result.Cm ?? 0) * (result.etaNs ?? 0) > 1)
})

test('6.2.4 放大：M1/M2=1>0.9（λ≤22 也不豁免）→ Cm=1、ηns=1.032249、系数 1.032249', () => {
  const result = axis({ M1: 300e3, M2: 300e3 })
  assert.equal(result.exempt, false)
  assert.ok(Math.abs((result.ratio ?? 0) - 1) < 1e-12)
  assert.ok(Math.abs((result.Cm ?? 0) - 1) < 1e-12)
  assert.ok(Math.abs((result.etaNs ?? 0) - 1.0322492697176242) < 1e-12)
  assert.ok(Math.abs(result.factor - 1.0322492697176242) < 1e-12)
  assert.ok(Math.abs((result.e0 ?? 0) - 0.375) < 1e-12)
  assert.ok(Math.abs(result.ea - 0.02) < 1e-12)
  assert.ok(Math.abs((result.zetaC ?? 0) - 1) < 1e-12)
})

test('6.2.4 放大：lc=10m（lc/i=69.3>28），M1/M2=0.5 → 系数 1.154576', () => {
  const result = axis({ lc: 10 })
  assert.equal(result.exempt, false)
  assert.ok(Math.abs((result.lambda ?? 0) - 69.28203230275508) < 1e-12)
  assert.ok(Math.abs((result.etaNs ?? 0) - 1.3583252190847128) < 1e-12)
  assert.ok(Math.abs(result.factor - 1.154576436222006) < 1e-12)
})

test('6.2.4 放大：仅 μ>0.9（M1/M2=0.9、λ≤23.2）→ 系数 1.022588', () => {
  const result = axis({ N: 3.5e6, M1: 315e3, M2: 350e3 })
  assert.equal(result.exempt, false)
  assert.ok((result.mu ?? 0) > 0.9)
  assert.ok(Math.abs((result.ratio ?? 0) - 0.9) < 1e-12)
  assert.ok(Math.abs((result.lambda ?? 0) - 20.784609690826525) < 1e-12)
  assert.ok(Math.abs((result.slendernessLimit ?? 0) - 23.2) < 1e-12)
  assert.ok(Math.abs((result.Cm ?? 0) - 0.97) < 1e-12)
  assert.ok(Math.abs((result.etaNs ?? 0) - 1.0542142857142858) < 1e-12)
  assert.ok(Math.abs(result.factor - 1.0225878571428573) < 1e-12)
})

test('双曲率：M1/M2=−0.5、限值 40 → 豁免，Cm 取 0.7、系数 1', () => {
  const result = axis({ M1: -150e3, M2: 300e3 })
  assert.equal(result.exempt, true)
  assert.equal(result.factor, 1)
  assert.ok(Math.abs((result.ratio ?? 0) + 0.5) < 1e-12)
  assert.equal(result.slendernessLimit, 40)
  assert.ok(Math.abs((result.Cm ?? 0) - 0.7) < 1e-12)
})

test('边界：M2=0 / N≤0 不产生 NaN，系数 1；非有限数显式失败', () => {
  const noMoment = axis({ M1: 0, M2: 0 })
  assert.equal(noMoment.factor, 1)
  assert.equal(noMoment.ratio, null)
  assert.equal(noMoment.e0, 0)
  assert.equal(noMoment.ea, 0.02)

  const zeroN = axis({ N: 0 })
  assert.equal(zeroN.factor, 1)
  assert.equal(zeroN.e0, null)
  assert.equal(zeroN.mu, null)
  assert.ok(Number.isFinite(zeroN.lambda ?? 0))

  const tension = axis({ N: -100e3 })
  assert.equal(tension.factor, 1)
  assert.equal(tension.exempt, true)

  const invalid = secondOrderAxisFactor({
    N: Number.NaN,
    M1: 150e3,
    M2: 300e3,
    lc,
    dimension: h,
    h0,
    fc,
    A,
  })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.match(invalid.reason, /非有限数/)
})

test('矩形柱两主轴分别计算：强轴/弱轴系数不同，并保留端弯矩', () => {
  const outcome = secondOrderForColumn({
    N: 200e3,
    strong: { M1: 200e3, M2: 200e3 },
    weak: { M1: 100e3, M2: 100e3 },
    b: 0.5,
    h: 0.5,
    as: 0.04,
    lc: 3,
    fc,
    basis: 'static',
  })
  assert.equal(outcome.ok, true)
  if (!outcome.ok) return
  const { application } = outcome
  assert.equal(application.basis, 'static')
  assert.ok(Math.abs(application.strong.factor - 1.0124886877828054) < 1e-12)
  assert.ok(Math.abs(application.weak.factor - 1.0244970414201184) < 1e-12)
  assert.equal(application.M1x, 200e3)
  assert.equal(application.M2x, 200e3)
  assert.equal(application.M1y, 100e3)
  assert.equal(application.M2y, 100e3)
  assert.match(application.note, /强轴/)
  assert.match(application.note, /弱轴/)

  const invalid = secondOrderForColumn({
    N: 200e3,
    strong: { M1: 200e3, M2: 200e3 },
    weak: { M1: 100e3, M2: 100e3 },
    b: 0.5,
    h: 0.5,
    as: 0.3,
    lc: 3,
    fc,
    basis: 'static',
  })
  assert.equal(invalid.ok, false)
})

test('ADR-0079 A-24：柱端弯矩为 0 但有跨间横向荷载时按 Cm=1 与跨中最大弯矩放大，细长纯压柱不静默豁免', () => {
  const withSpanLoad = secondOrderForColumn({
    N: 800e3,
    strong: { M1: 0, M2: 0, hasSpanLoad: true, maxSpanMoment: 200e3 },
    weak: { M1: 0, M2: 0 },
    b: 0.5,
    h: 0.5,
    as: 0.04,
    lc: 10,
    fc,
    basis: 'static',
  })
  assert.equal(withSpanLoad.ok, true)
  if (!withSpanLoad.ok) return
  assert.equal(withSpanLoad.application.strong.exempt, false)
  assert.equal(withSpanLoad.application.strong.Cm, 1)
  assert.ok(withSpanLoad.application.strong.factor > 1.1)
  assert.equal(withSpanLoad.application.weak.exempt, false, '细长纯压轴不得静默豁免')
  assert.ok((withSpanLoad.application.weak.etaNs ?? 0) > 1)
  assert.equal(withSpanLoad.application.weak.factor, 1)
  assert.match(withSpanLoad.application.note, /计算长度 lc=10\.000 m/)
})
