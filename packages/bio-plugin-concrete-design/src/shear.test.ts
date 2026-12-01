import assert from 'node:assert/strict'
import test from 'node:test'

import { designShear } from './shear.ts'
import { betaCOf, concreteStrength, rebarStrength } from './materials.ts'

const C30 = concreteStrength('C30')
const HRB400 = rebarStrength('HRB400')
if (C30 === undefined || HRB400 === undefined) throw new Error('夹具材料缺失')
const betaC = betaCOf(C30.fcuK)

test('梁抗剪：V=300 kN、b=300、h0=560 → Asv/s≈653.9 mm²/m', () => {
  const result = designShear({
    role: 'beam',
    V: 300e3,
    M: 0,
    N: 0,
    b: 0.3,
    h0: 0.56,
    A: 0.3 * 0.6,
    fc: C30.fc,
    ft: C30.ft,
    fyv: HRB400.fy,
    betaC,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  // 手算：Vc=0.7×1.43e6×0.3×0.56=168168 N；Asv/s=(300000−168168)/(360e6×0.56)=6.539e-4 m²/m。
  assert.ok(Math.abs(result.vc - 168168) < 1e-6, `Vc=${result.vc}`)
  assert.ok(Math.abs(result.asvPerS - 6.5392857e-4) < 1e-9, `Asv/s=${result.asvPerS}`)
  assert.equal(result.sectionInsufficient, false)
  assert.ok(Math.abs(result.vMax - 0.25 * C30.fc * 0.3 * 0.56) < 1e-6)
})

test('梁抗剪：V=100 kN < Vc → Asv/s=0（由最小配箍控制）', () => {
  const result = designShear({
    role: 'beam',
    V: 100e3,
    M: 0,
    N: 0,
    b: 0.3,
    h0: 0.56,
    A: 0.3 * 0.6,
    fc: C30.fc,
    ft: C30.ft,
    fyv: HRB400.fy,
    betaC,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.asvPerS, 0)
  assert.ok(result.vs < 0)
})

test('梁抗剪：V 超过受剪截面限制 → sectionInsufficient', () => {
  const vMax = 0.25 * betaC * C30.fc * 0.3 * 0.56
  const result = designShear({
    role: 'beam',
    V: vMax + 1,
    M: 0,
    N: 0,
    b: 0.3,
    h0: 0.56,
    A: 0.3 * 0.6,
    fc: C30.fc,
    ft: C30.ft,
    fyv: HRB400.fy,
    betaC,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.sectionInsufficient, true)
})

test('柱抗剪：6.3.12 含 0.07N 有利项，λ=M/(V·h0) 取 1–3', () => {
  const result = designShear({
    role: 'column',
    V: 500e3,
    M: 200e3,
    N: 1500e3,
    b: 0.5,
    h0: 0.46,
    A: 0.5 * 0.5,
    fc: C30.fc,
    ft: C30.ft,
    fyv: HRB400.fy,
    betaC,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const lambda = Math.min(3, Math.max(1, 200e3 / (500e3 * 0.46)))
  assert.ok(Math.abs((result.lambda ?? 0) - lambda) < 1e-12)
  const nCap = Math.min(1500e3, 0.3 * C30.fc * 0.25)
  const expectedVc = (1.75 / (lambda + 1)) * C30.ft * 0.5 * 0.46 + 0.07 * nCap
  assert.ok(Math.abs(result.vc - expectedVc) < 1e-6)
  assert.ok(Math.abs(result.asvPerS - Math.max(0, (500e3 - expectedVc) / (HRB400.fy * 0.46))) < 1e-9)
})
