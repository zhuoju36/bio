import assert from 'node:assert/strict'
import test from 'node:test'

import {
  beamFlexureCapacity,
  designRectBeamFlexure,
  designRectColumnSym,
  verifyRectColumnBiaxial,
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

/* ─────────────────── 双向偏压 6.2.21（Nikitin 近似） ─────────────────── */

test('双向偏压 6.2.21：Nu0/Nux/Nuy/Nu 与手算一致（b=h=500、As=1%、e0x≈1.0125m、e0y≈0.5122m）', () => {
  const result = verifyRectColumnBiaxial({
    N: 200e3,
    Mx: 200e3 * 1.0124886877828054,
    My: 100e3 * 1.0244970414201184,
    asProvided: 0.0025,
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
  // 手算：Nu0=fcA+fyAs=14.3e6×0.25+360e6×0.0025=4.475e6 N。
  assert.ok(Math.abs(result.Nu0 - 4.475e6) < 1e-6)
  // 固定 e0 在 [0,Nu0] 二分 asTotal≤0.0025：
  assert.ok(Math.abs(result.Nux - 229790.39445476027) < 1e-3, `Nux=${result.Nux}`)
  assert.ok(Math.abs(result.Nuy - 584870.3425161247) < 1e-3, `Nuy=${result.Nuy}`)
  // Nu=1/(1/Nux+1/Nuy−1/Nu0)。
  const Nu = 1 / (1 / result.Nux + 1 / result.Nuy - 1 / result.Nu0)
  assert.ok(Math.abs(result.Nu - Nu) < 1e-6)
  assert.ok(Math.abs(result.Nu - 171288.34095406198) < 1e-3, `Nu=${result.Nu}`)
  assert.ok(Math.abs(result.e0x - 1.0124886877828054) < 1e-12)
  assert.ok(Math.abs(result.e0y - 0.5122485207100592) < 1e-12)
  assert.ok(Math.abs(result.eax - 0.02) < 1e-12)
  assert.ok(Math.abs(result.eay - 0.02) < 1e-12)
  assert.ok(Math.abs(result.eix - (result.e0x + 0.02)) < 1e-12)
  assert.ok(Math.abs(result.eiy - (result.e0y + 0.02)) < 1e-12)
})

test('双向偏压 6.2.21：N≤0 显式拒绝；M=0 可取轴压承载力；非有限输入不返回 NaN', () => {
  const tension = verifyRectColumnBiaxial({
    N: -1,
    Mx: 100e3,
    My: 50e3,
    asProvided: 0.0025,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(tension.ok, false)
  if (!tension.ok) assert.match(tension.reason, /N>0/)

  const axial = verifyRectColumnBiaxial({
    N: 200e3,
    Mx: 0,
    My: 0,
    asProvided: 0.0025,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(axial.ok, true)
  if (axial.ok) {
    assert.ok(Number.isFinite(axial.Nu) && axial.Nu > 0)
    assert.ok(Math.abs(axial.Nux - axial.Nuy) < 1e-6)
    assert.equal(axial.e0x, 0)
    assert.equal(axial.e0y, 0)
  }

  const invalid = verifyRectColumnBiaxial({
    N: Number.NaN,
    Mx: 100e3,
    My: 50e3,
    asProvided: 0.0025,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(invalid.ok, false)
})

test('ADR-0079 A-23：高强混凝土+HPB300 小偏压 denominatorXi≤0 仍走小偏压且满足全截面轴压平衡', () => {
  // C60 (fc=27.5MPa, alpha1=0.98, beta1=0.78) + HPB300 (fy=270MPa, xiB=0.576)：
  // 2*xiB - beta1 = 0.372 > 0，而对更极端高强/高轴压 N=7000kN（> alpha1*fc*b*h=6737.5kN）必须满足全截面轴压平衡。
  const highAxial = designRectColumnSym({
    N: 7000e3,
    M: 120e3,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: 27.5e6,
    fy: 270e6,
    alpha1: 0.98,
    beta1: 0.78,
    xiB: 0.576,
  })
  assert.equal(highAxial.ok, true)
  if (highAxial.ok) {
    assert.equal(highAxial.mode, 'small')
    const axialCapacity = 0.98 * 27.5e6 * 0.5 * 0.5 + 2 * 270e6 * highAxial.asEach
    assert.ok(axialCapacity >= 7000e3 - 1, `轴压承载力 ${axialCapacity} 不足 N=7000kN`)
  }
  // 极端小偏压下 xiB < beta1/2 时 denominatorXi < 0：严禁静默回退大偏压。
  const negDenom = designRectColumnSym({
    N: 3200e3,
    M: 80e3,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1: 1,
    beta1: 0.8,
    xiB: 0.35,
  })
  assert.equal(negDenom.ok, true)
  if (negDenom.ok) {
    assert.equal(negDenom.mode, 'small', 'denominatorXi<=0 时不得静默回退到 large 分支')
  }
})

test('ADR-0079 A-23：极小轴力近纯弯双向偏压 6.2.21 二分收紧上界仍收敛，不误报 skipped', () => {
  const result = verifyRectColumnBiaxial({
    N: 1e-3,
    Mx: 100e3,
    My: 50e3,
    asProvided: 0.0025,
    b: 0.5,
    h: 0.5,
    asMm: 40,
    fc: C30.fc,
    fy: HRB400.fy,
    alpha1,
    beta1,
    xiB,
  })
  assert.equal(result.ok, true, result.ok ? '' : result.reason)
  if (result.ok) {
    assert.ok(Number.isFinite(result.Nu) && result.Nu > 0)
  }
})
