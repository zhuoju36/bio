import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  beamCurve,
  beamStabilityFactor,
  columnCurve,
  columnStabilityCoefficient,
  equivalentMomentFactor,
  eta1Of,
  eulerParameter,
  perryFactor,
  plasticDevelopmentFactors,
  sectionInfluenceEta,
} from './stability.ts'

const E = 7e10
const F02 = 240e6

test('附录 B 柱子曲线：λ=100、f0.2=240 MPa、E=70 GPa 的 φ（查表 B-1/B-2）', () => {
  const weak = columnStabilityCoefficient(100, F02, E, 'weak')
  const strong = columnStabilityCoefficient(100, F02, E, 'strong')
  // 表 B-1（弱硬化）λ=100 → φ=0.254；表 B-2（强硬化）→ φ=0.234（取到 3 位）。
  assert.ok(Math.abs(weak.phi - 0.254) < 0.001, `weak φ=${weak.phi}`)
  assert.ok(Math.abs(strong.phi - 0.234) < 0.001, `strong φ=${strong.phi}`)
  assert.ok(Math.abs(weak.lambdaBar - (100 / Math.PI) * Math.sqrt(F02 / E)) < 1e-12)
  assert.equal(columnCurve('weak').alpha, 0.2)
  assert.equal(columnCurve('weak').lambda0, 0.15)
  assert.equal(columnCurve('strong').alpha, 0.35)
  assert.equal(columnCurve('strong').lambda0, 0.1)
})

test('稳定系数在 λ=0 时为 1；非法输入显式抛错', () => {
  assert.equal(columnStabilityCoefficient(0, F02, E, 'weak').phi, 1)
  assert.throws(() => columnStabilityCoefficient(-1, F02, E, 'weak'), /长细比/)
  assert.throws(() => columnStabilityCoefficient(10, 0, E, 'weak'), /f0\.2/)
  assert.throws(() => columnStabilityCoefficient(10, F02, 0, 'weak'), /弹性模量/)
})

test('附录 C 梁整体稳定：闭合截面 φb=1.0', () => {
  const s = beamStabilityFactor({
    closed: true,
    hardening: 'weak',
    wx: 0.00036,
    f: 200e6,
    iy: 6.7e-6,
    warpingConstant: 0,
    torsionConstant: 0,
    lateralLength: 4,
    torsionLength: 4,
    elasticModulus: E,
    shearModulus: 2.7e10,
    beta1: 1,
  })
  assert.equal(s.phiB, 1)
  assert.equal(s.formula, 'closed')
  assert.equal(beamCurve('weak').lambda0, 0.36)
  assert.equal(beamCurve('strong').lambda0, 0.3)
})

test('H 形梁 φb：按附录 C 的 Mcr 与 λ̄ 独立复算（β1=1、荷载作用于剪心）', () => {
  const Wx = 0.00036395946666666654
  const Iy = 6.764666666666666e-6
  const Iw = 5.964299999999999e-8
  const It = 2.314666666666667e-7
  const l = 4
  const f = 200e6
  const G = 2.7e10
  const mcr =
    ((Math.PI * Math.PI * E * Iy) / (l * l)) *
    Math.sqrt((Iw / Iy) * (1 + (G * It * l * l) / (Math.PI * Math.PI * E * Iw)))
  const lambdaBar = Math.sqrt((Wx * f) / mcr)
  // α=0.20、λ0=0.36（附录 C 弱硬化）
  const eta = 0.2 * (lambdaBar - 0.36)
  const a = 1 + eta + lambdaBar * lambdaBar
  const expected = (a - Math.sqrt(a * a - 4 * lambdaBar * lambdaBar)) / (2 * lambdaBar * lambdaBar)
  const result = beamStabilityFactor({
    closed: false,
    hardening: 'weak',
    wx: Wx,
    f,
    iy: Iy,
    warpingConstant: Iw,
    torsionConstant: It,
    lateralLength: l,
    torsionLength: l,
    elasticModulus: E,
    shearModulus: G,
    beta1: 1,
  })
  assert.ok(Math.abs(result.mcr - mcr) / mcr < 1e-12)
  assert.ok(Math.abs(result.lambdaBar - lambdaBar) < 1e-12)
  assert.ok(Math.abs(result.phiB - expected) < 1e-12)
  assert.ok(result.phiB > 0 && result.phiB <= 1)
})

test('等效弯矩系数 βm=0.65+0.35·M2/M1（8.2.1-2）', () => {
  assert.equal(equivalentMomentFactor(1, 1), 1)
  assert.ok(Math.abs(equivalentMomentFactor(1, 0) - 0.65) < 1e-12)
  assert.ok(Math.abs(equivalentMomentFactor(1, -1) - 0.3) < 1e-12)
  assert.equal(equivalentMomentFactor(0, 0), 1)
})

test('η1、截面影响系数 η、塑性发展系数 γ（表 6.1.1）', () => {
  assert.equal(eta1Of('weak'), 0.75)
  assert.equal(eta1Of('strong'), 0.9)
  assert.equal(sectionInfluenceEta(true), 0.7)
  assert.equal(sectionInfluenceEta(false), 1)
  assert.deepEqual(plasticDevelopmentFactors('h', 'weak'), { gammaX: 1.0, gammaY: 1.05 })
  assert.deepEqual(plasticDevelopmentFactors('h', 'strong'), { gammaX: 1.0, gammaY: 1.0 })
  assert.deepEqual(plasticDevelopmentFactors('box', 'weak'), { gammaX: 1.0, gammaY: 1.0 })
  assert.deepEqual(plasticDevelopmentFactors('ring', 'weak'), { gammaX: 1.0, gammaY: 1.0 })
})

test('欧拉参数 N\'E = π²EA/(1.2λ²)（8.2.1 条文说明）', () => {
  const lambda = 50
  const A = 0.00536
  assert.ok(Math.abs(eulerParameter(lambda, E, A) - (Math.PI * Math.PI * E * A) / (1.2 * lambda * lambda)) < 1e-9)
  assert.equal(eulerParameter(0, E, A), Number.POSITIVE_INFINITY)
})

test('Perry 曲线：λ=0 → 1；判别式不会为负', () => {
  assert.equal(perryFactor(0, { alpha: 0.2, lambda0: 0.15 }), 1)
  assert.throws(() => perryFactor(Number.NaN, { alpha: 0.2, lambda0: 0.15 }), /长细比/)
})
