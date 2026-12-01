import assert from 'node:assert/strict'
import test from 'node:test'

import {
  axialCompressionLimit,
  beamMaxAreaByXiB,
  beamMaxLongitudinalRatio,
  beamMinLongitudinalRatio,
  beamMinStirrupRatio,
  beamStirrupLimits,
  beamXiLimit,
  columnMaxLongitudinalRatio,
  columnMinLongitudinalRatio,
  columnMinVolumeRatio,
  columnStirrupLimits,
  gammaREFor,
  shearSectionLimit,
} from './codes.ts'
import { alpha1Of, beta1Of, concreteStrength, epsilonCuOf, rebarStrength, xiBOf } from './materials.ts'

const C30 = concreteStrength('C30')
const HRB400 = rebarStrength('HRB400')
if (C30 === undefined || HRB400 === undefined) throw new Error('夹具材料缺失')
const xiB = xiBOf(HRB400.fy, HRB400.Es, epsilonCuOf(C30.fcuK), beta1Of(C30.fcuK))

test('α1/β1/εcu/ξb：C30 + HRB400 → 1.0 / 0.8 / 0.0033 / 0.517647', () => {
  assert.equal(alpha1Of(30), 1)
  assert.equal(beta1Of(30), 0.8)
  assert.equal(epsilonCuOf(30), 0.0033)
  assert.ok(Math.abs(xiB - 0.517647) < 1e-6, String(xiB))
})

test('C55/C60：α1/β1/βc/εcu 按 50–80 线性内插', () => {
  assert.ok(Math.abs(alpha1Of(55) - (1 - (5 / 30) * 0.06)) < 1e-12)
  assert.ok(Math.abs(beta1Of(55) - (0.8 - (5 / 30) * 0.06)) < 1e-12)
  assert.ok(Math.abs(epsilonCuOf(55) - 0.00325) < 1e-12)
  assert.ok(Math.abs(epsilonCuOf(60) - 0.0032) < 1e-12)
})

test('梁最小配筋率：非抗震 max(0.2, 45ft/fy)，抗震一级 max(0.4, 80ft/fy)', () => {
  assert.ok(Math.abs(beamMinLongitudinalRatio('非抗震', C30.ft, HRB400.fy) - 0.2) < 1e-12)
  const first = beamMinLongitudinalRatio('一级', C30.ft, HRB400.fy)
  assert.ok(Math.abs(first - Math.max(0.4, (0.8 * C30.ft) / HRB400.fy * 100)) < 1e-12)
})

test('梁最大配筋率：抗震 2.5%，非抗震由 ξb 控制（undefined）', () => {
  assert.equal(beamMaxLongitudinalRatio('一级'), 2.5)
  assert.equal(beamMaxLongitudinalRatio('非抗震'), undefined)
  const asMax = beamMaxAreaByXiB(1, C30.fc, 0.3, xiB, 0.56, HRB400.fy)
  assert.ok(asMax > 0)
  assert.ok(Math.abs(asMax - (C30.fc * 0.3 * xiB * 0.56) / HRB400.fy) < 1e-12)
})

test('梁抗震受压区高度比：一级 0.25、二三级 0.35、四级/非抗震 undefined', () => {
  assert.equal(beamXiLimit('一级'), 0.25)
  assert.equal(beamXiLimit('二级'), 0.35)
  assert.equal(beamXiLimit('三级'), 0.35)
  assert.equal(beamXiLimit('四级'), undefined)
  assert.equal(beamXiLimit('非抗震'), undefined)
})

test('柱最小配筋率：非抗震按钢筋强度 0.5/0.55/0.6；抗震纯框架一级 HRB400=1.05', () => {
  const base = {
    fyk: 400,
    concreteGradeNumber: 30,
    structuralSystem: '框架' as const,
    highRise: false,
    steelIsHrb400: true,
  }
  assert.ok(Math.abs(columnMinLongitudinalRatio({ ...base, grade: '非抗震', fyk: 500 }) - 0.5) < 1e-12)
  assert.ok(Math.abs(columnMinLongitudinalRatio({ ...base, grade: '非抗震' }) - 0.55) < 1e-12)
  assert.ok(Math.abs(columnMinLongitudinalRatio({ ...base, grade: '非抗震', fyk: 300 }) - 0.6) < 1e-12)
  // 纯框架一级 1.0 + HRB400 注 2 的 0.05 = 1.05。
  assert.ok(Math.abs(columnMinLongitudinalRatio({ ...base, grade: '一级' }) - 1.05) < 1e-12)
  // 高层取 GB 与 JGJ 较严：JGJ 一级 1.0−0.1=0.9，GB 1.05 → 1.05。
  assert.ok(Math.abs(columnMinLongitudinalRatio({ ...base, grade: '一级', highRise: true }) - 1.05) < 1e-12)
})

test('柱最大配筋率：抗震 5%、非抗震 6%', () => {
  assert.equal(columnMaxLongitudinalRatio('一级'), 5)
  assert.equal(columnMaxLongitudinalRatio('非抗震'), 6)
})

test('轴压比限值：GB 框架一级 0.65；高层取 GB/JGJ 较严仍 0.65；非抗震 undefined', () => {
  assert.equal(axialCompressionLimit({ grade: '一级', structuralSystem: '框架', highRise: false }), 0.65)
  assert.equal(axialCompressionLimit({ grade: '一级', structuralSystem: '框架', highRise: true }), 0.65)
  assert.equal(axialCompressionLimit({ grade: '三级', structuralSystem: '框架', highRise: false }), 0.85)
  assert.equal(axialCompressionLimit({ grade: '非抗震', structuralSystem: '框架', highRise: true }), undefined)
})

test('γRE：梁受弯 0.75、柱偏压 0.75/0.80、受剪 0.85', () => {
  assert.equal(gammaREFor({ role: 'beam', action: 'flexure', axialRatio: 0 }), 0.75)
  assert.equal(gammaREFor({ role: 'column', action: 'compression', axialRatio: 0.1 }), 0.75)
  assert.equal(gammaREFor({ role: 'column', action: 'compression', axialRatio: 0.2 }), 0.8)
  assert.equal(gammaREFor({ role: 'beam', action: 'shear', axialRatio: 0 }), 0.85)
  assert.equal(gammaREFor({ role: 'column', action: 'shear', axialRatio: 0.2 }), 0.85)
})

test('梁箍筋最小配筋率/直径/间距：抗震一级 ≥0.3%、≥10mm、≤min(hb/4,6d,100)', () => {
  const ratio = beamMinStirrupRatio('一级', C30.ft, HRB400.fy)
  assert.ok(Math.abs(ratio - Math.max((0.3 * C30.ft) / HRB400.fy * 100, 0.3)) < 1e-12)
  const limits = beamStirrupLimits({ grade: '一级', hMm: 600, longitudinalDiameterMm: 20, vExceedsConcrete: true })
  assert.equal(limits.minDiameterMm, 10)
  assert.equal(limits.maxSpacingMm, Math.min(600 / 4, 6 * 20, 100))
})

test('柱体积配箍率：一级轴压比 0.7 → λv=0.17，且不小于 0.8%', () => {
  const result = columnMinVolumeRatio({ grade: '一级', axialRatio: 0.7, fc: C30.fc, fyv: HRB400.fy })
  assert.ok(Math.abs(result.lambdaV - 0.17) < 1e-12)
  assert.ok(Math.abs(result.ratioPercent - Math.max(0.8, (0.17 * C30.fc) / HRB400.fy * 100)) < 1e-12)
})

test('柱箍筋构造：一级 min(6d,100)、≥10mm', () => {
  const limits = columnStirrupLimits({ grade: '一级', shortSideMm: 500, longitudinalDiameterMm: 20 })
  assert.equal(limits.minDiameterMm, 10)
  assert.equal(limits.maxSpacingMm, 100)
})

test('受剪截面限制：hw/b≤4 → 0.25；6 → 0.20；中间内插', () => {
  const low = shearSectionLimit({ betaC: 1, fc: C30.fc, b: 0.5, h0: 1.5 }) // hw/b=3
  assert.equal(low.coefficient, 0.25)
  const mid = shearSectionLimit({ betaC: 1, fc: C30.fc, b: 0.2, h0: 1.0 }) // hw/b=5
  assert.ok(Math.abs(mid.coefficient - 0.225) < 1e-12)
  const high = shearSectionLimit({ betaC: 1, fc: C30.fc, b: 0.2, h0: 1.3 }) // hw/b=6.5
  assert.equal(high.coefficient, 0.2)
})
