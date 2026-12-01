import assert from 'node:assert/strict'
import test from 'node:test'

import {
  beamFlexureCapacity,
  designRectBeamFlexure,
  designRectColumnSym,
} from './flexure.ts'
import { alpha1Of, beta1Of, epsilonCuOf, xiBOf, rebarStrength, concreteStrength } from './materials.ts'

const C30 = concreteStrength('C30')
const HRB400 = rebarStrength('HRB400')
if (C30 === undefined || HRB400 === undefined) throw new Error('夹具材料缺失')

const alpha1 = alpha1Of(C30.fcuK)
const beta1 = beta1Of(C30.fcuK)
const epsilonCu = epsilonCuOf(C30.fcuK)
const xiB = xiBOf(HRB400.fy, HRB400.Es, epsilonCu, beta1)

/* ───────────────────────────── 手算：梁 ───────────────────────────── */

test('矩形梁抗弯：b=300、h0=560、C30/HRB400、M=200 kN·m → As≈1079.4 mm²', () => {
  const result = designRectBeamFlexure({
    M: 200e3,
    b: 0.3,
    h0: 0.56,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    xiB,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  // 手算：αs=0.14866086、ξ=0.161740、γs=0.919130、As=1.07941e-3 m²。
  assert.ok(Math.abs(result.alphaS - 0.14866086) < 1e-8, `αs=${result.alphaS}`)
  assert.ok(Math.abs(result.xi - 0.1617403) < 1e-6, `ξ=${result.xi}`)
  assert.ok(Math.abs(result.gammaS - 0.9191298) < 1e-6, `γs=${result.gammaS}`)
  assert.ok(Math.abs(result.asRequired - 1.0793511e-3) < 1e-9, `As=${result.asRequired}`)
  // 与 As=M/(fy·γs·h0) 同一结果。
  const fromMoment = 200e3 / (HRB400.fy * result.gammaS * 0.56)
  assert.ok(Math.abs(fromMoment - result.asRequired) < 1e-12)
})

test('矩形梁抗弯：超筋 → ok:false，给出 αs 上限与最大单筋面积', () => {
  const result = designRectBeamFlexure({
    M: 800e3,
    b: 0.3,
    h0: 0.56,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    xiB,
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /超筋/)
  assert.ok(result.alphaS > result.alphaSMax)
  assert.ok(result.asMax > 0)
})

test('已有配筋的梁承载力复核：As=1200 mm² → Mu 可回算', () => {
  const capacity = beamFlexureCapacity({
    as: 1200e-6,
    b: 0.3,
    h0: 0.56,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    xiB,
  })
  assert.equal(capacity.ok, true)
  if (!capacity.ok) return
  const x = (HRB400.fy * 1200e-6) / (alpha1 * C30.fc * 0.3)
  assert.ok(Math.abs(capacity.x - x) < 1e-12)
  assert.ok(Math.abs(capacity.mu - alpha1 * C30.fc * 0.3 * x * (0.56 - x / 2)) < 1e-6)
})

/* ───────────────────────────── 手算：柱 ───────────────────────────── */

test('矩形柱对称配筋：b=h=500、N=800 kN、M=300 kN·m → 大偏心、每侧 As≈1063 mm²', () => {
  const result = designRectColumnSym({
    N: 800e3,
    M: 300e3,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.mode, 'large')
  // 手算：e0=0.375、ea=0.02、ei=0.395、e=0.605、x=0.111888、As=1.06319e-3 m²。
  assert.ok(Math.abs(result.e0 - 0.375) < 1e-12)
  assert.ok(Math.abs(result.ea - 0.02) < 1e-12)
  assert.ok(Math.abs(result.ei - 0.395) < 1e-12)
  assert.ok(Math.abs(result.e - 0.605) < 1e-12)
  assert.ok(Math.abs(result.x - 0.111888) < 1e-6, `x=${result.x}`)
  assert.ok(Math.abs(result.asEach - 1.06319e-3) < 1e-8, `As=${result.asEach}`)
  assert.ok(Math.abs(result.asTotal - 2 * result.asEach) < 1e-12)
})

test('矩形柱对称配筋：小偏心 → 6.2.17-7/-8 分支', () => {
  const result = designRectColumnSym({
    N: 3000e3,
    M: 100e3,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.mode, 'small')
  assert.ok(result.xi > xiB)
  assert.ok(Number.isFinite(result.asEach))
  // 手算：ξ 接近 β1（会被截到 0.8），As≈421 mm²。
  assert.ok(Math.abs(result.asEach - 4.207e-4) < 3e-5, `As=${result.asEach}`)
})

test('矩形柱：轴力为拉 → 显式拒绝（不做偏心受拉）', () => {
  const result = designRectColumnSym({
    N: -100e3,
    M: 100e3,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.reason, /受压|受拉/)
})
