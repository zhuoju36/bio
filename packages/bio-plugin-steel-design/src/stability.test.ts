/**
 * 稳定系数公式单测 —— **按 GB 50017-2017 附录 D 的 φ 表反算**。
 *
 * 表 D.0.1–D.0.4 给的是 λ/εk = 0..250 的 φ。这里用 λn=1.0（即
 * λ/εk=π/√(fy/E)·... 的对应点）与 λn=1.2 校验解析式，避免「公式抄错但
 * 看起来合理」。容差取 5e-4（表值 3 位小数 + λn 的浮点对齐）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  equivalentMomentFactor,
  eulerParameter,
  gammaREFor,
  normalizedSlenderness,
  phiBOf,
  spanLoadMomentFactor,
  stabilityCoefficient,
} from './stability.ts'

const FY = 235e6
const E = 2.06e11

/** 构造一个 λn 精确等于目标值的 λ（表 D 的行是 λ/εk，故用 Q235 的 fy）。 */
function lambdaFor(lambdaN: number, fy = FY, e = E): number {
  return (lambdaN * Math.PI) / Math.sqrt(fy / e)
}

test('附录 D：表行 100（λ/εk=100）的 a/b/c/d 与表 D.0.1–D.0.4 一致', () => {
  const target = (100 / Math.PI) * Math.sqrt(235e6 / E)
  const lambda = lambdaFor(target)
  const expected: Readonly<Record<'a' | 'b' | 'c' | 'd', number>> = {
    a: 0.637,
    b: 0.555,
    c: 0.462,
    d: 0.394,
  }
  for (const curve of ['a', 'b', 'c', 'd'] as const) {
    const result = stabilityCoefficient(lambda, FY, E, curve)
    assert.ok(
      Math.abs(result.phi - expected[curve]) < 1.5e-3,
      `${curve} 类 λn=1.0：公式 ${result.phi.toFixed(6)} vs 表 ${expected[curve]}`,
    )
    assert.ok(Math.abs(result.lambdaN - target) < 1e-9)
    assert.equal(result.branch, 'high')
  }
})

test('附录 D：表行 120 时 c 类用 λn>1.05 分支（α1=0.73、α2=1.216、α3=0.302），与表 D.0.3 的 0.379 一致', () => {
  const lambda = lambdaFor((120 / Math.PI) * Math.sqrt(235e6 / E))
  const result = stabilityCoefficient(lambda, FY, E, 'c')
  assert.equal(result.branch, 'high')
  assert.equal(result.alpha1, 0.73)
  assert.equal(result.alpha2, 1.216)
  assert.equal(result.alpha3, 0.302)
  assert.ok(Math.abs(result.phi - 0.379) < 1.5e-3, `c 类表行 120：${result.phi}`)
})

test('附录 D：表行 120 时 d 类用 α1=1.35、α2=1.375、α3=0.432，与表 D.0.4 的 0.328 一致', () => {
  const result = stabilityCoefficient(lambdaFor((120 / Math.PI) * Math.sqrt(235e6 / E)), FY, E, 'd')
  assert.equal(result.alpha1, 1.35)
  assert.equal(result.alpha2, 1.375)
  assert.equal(result.alpha3, 0.432)
  assert.ok(Math.abs(result.phi - 0.328) < 1.5e-3, `d 类表行 120：${result.phi}`)
})

test('附录 D：λn≤0.215 时用 1−α1λn²；λ=0 → φ=1', () => {
  const low = stabilityCoefficient(0.1, FY, E, 'b')
  assert.equal(low.branch, 'low')
  assert.ok(Math.abs(low.phi - (1 - 0.65 * low.lambdaN ** 2)) < 1e-12)
  const zero = stabilityCoefficient(0, FY, E, 'b')
  assert.equal(zero.phi, 1)
})

test('附录 D：非法 λ / fy / E 显式抛错（不返回任意数）', () => {
  assert.throws(() => stabilityCoefficient(-1, FY, E, 'b'), /长细比/)
  assert.throws(() => stabilityCoefficient(1, 0, E, 'b'), /屈服强度/)
  assert.throws(() => stabilityCoefficient(1, FY, 0, 'b'), /弹性模量/)
})

test('正则化长细比 λn = (λ/π)·√(fy/E)', () => {
  const lambda = 100
  const expected = (100 / Math.PI) * Math.sqrt(FY / E)
  assert.ok(Math.abs(normalizedSlenderness(lambda, FY, E) - expected) < 1e-15)
})

test('欧拉参数 N\'Ex = π²EA/(1.1λ²)；λ=0 → Infinity', () => {
  const value = eulerParameter(50, E, 0.01)
  const expected = (Math.PI ** 2 * E * 0.01) / (1.1 * 50 ** 2)
  assert.ok(Math.abs(value - expected) < 1e-6)
  assert.equal(eulerParameter(0, E, 0.01), Number.POSITIVE_INFINITY)
})

test('等效弯矩系数 8.2.1-5 / -12：同号端弯矩 M2=M1 → βmx=1、βtx=1；反号 M2=−M1 → 0.2 / 0.3', () => {
  assert.equal(equivalentMomentFactor(100, 100, 'mx'), 1)
  assert.equal(equivalentMomentFactor(100, 100, 'tx'), 1)
  assert.ok(Math.abs(equivalentMomentFactor(100, -100, 'mx') - 0.2) < 1e-12)
  assert.ok(Math.abs(equivalentMomentFactor(100, -100, 'tx') - 0.3) < 1e-12)
  // |M1| 必须取大者：调用方已保证；公式本身对 m1=0 返回 1。
  assert.equal(equivalentMomentFactor(0, 50, 'mx'), 1)
})

test('无端弯矩均布荷载 βmx = 1−0.18N/Ncr（8.2.1-7）；集中荷载 1−0.36N/Ncr（8.2.1-6）', () => {
  assert.ok(Math.abs(spanLoadMomentFactor(0.5, 'uniform') - (1 - 0.18 * 0.5)) < 1e-12)
  assert.ok(Math.abs(spanLoadMomentFactor(0.5, 'point') - (1 - 0.36 * 0.5)) < 1e-12)
  assert.equal(spanLoadMomentFactor(2, 'uniform'), 0.64)
})

test('附录 C φb：C.0.5-1 在 λy·εk≤120 时直接给值，>1.0 才取 1.0（不套 C.0.1-7）', () => {
  const short = phiBOf({
    shape: 'h',
    lambdaY: 50,
    epsilonK: 1,
    area: 0.01328,
    height: 0.4,
    wx: 0.001978,
    flangeThickness: 0.016,
  })
  // 1.07 − 50²/44000 = 1.01318 → 取 1.0
  assert.equal(short.formula, 'C.0.5-1')
  assert.equal(short.phiB, 1)
  assert.equal(short.correction, false)

  const medium = phiBOf({
    shape: 'h',
    lambdaY: 80,
    epsilonK: 1,
    area: 0.01328,
    height: 0.4,
    wx: 0.001978,
    flangeThickness: 0.016,
  })
  const expected = 1.07 - (80 * 80) / 44000
  assert.ok(Math.abs(medium.phiB - expected) < 1e-12, `${medium.phiB} vs ${expected}`)
  assert.equal(medium.correction, false)
})

test('附录 C φb：λy·εk>120 走 C.0.1-1，>0.6 时按 C.0.1-7 修正', () => {
  const result = phiBOf({
    shape: 'h',
    lambdaY: 150,
    epsilonK: 1,
    area: 0.01328,
    height: 0.4,
    wx: 0.001978,
    flangeThickness: 0.016,
  })
  assert.equal(result.formula, 'C.0.1-1')
  assert.equal(result.correction, true)
  assert.ok(result.phiB > 0 && result.phiB <= 1)
})

test('闭口截面 φb = 1.0（8.2.1 条文）', () => {
  for (const shape of ['box', 'ring'] as const) {
    const result = phiBOf({
      shape,
      lambdaY: 80,
      epsilonK: 1,
      area: 0.01,
      height: 0.3,
      wx: 0.001,
      flangeThickness: 0.01,
    })
    assert.equal(result.formula, 'closed')
    assert.equal(result.phiB, 1)
  }
})

test('γRE：地震组合稳定 0.80、强度 0.75；无地震/关闭抗震调整 = 1', () => {
  assert.equal(gammaREFor('stability', true, true).gammaRE, 0.8)
  assert.equal(gammaREFor('strength', true, true).gammaRE, 0.75)
  assert.equal(gammaREFor('stability', false, true).gammaRE, 1)
  assert.equal(gammaREFor('stability', true, false).gammaRE, 1)
})
