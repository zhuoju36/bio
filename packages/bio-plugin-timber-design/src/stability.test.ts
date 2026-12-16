import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compressionCriticalSlenderness,
  compressionStabilityCoefficient,
  lateralCriticalSlenderness,
  lateralSlenderness,
  lateralStabilityCoefficient,
  lateralStabilityTakesUnity,
} from './stability.ts'

test('5.1.4 轴心受压稳定系数：临界长细比 75.03 / 91.36，λ=0 取 1，单调递减', () => {
  const lc17 = compressionCriticalSlenderness('TC17')
  const lc13 = compressionCriticalSlenderness('TC13')
  assert.ok(Math.abs(lc17 - 75.03) < 0.05, `λc(TC17)=${lc17}`)
  assert.ok(Math.abs(lc13 - 91.45) < 0.1, `λc(TC13)=${lc13}`)
  assert.equal(compressionStabilityCoefficient(0, 'TC17'), 1)
  // 临界点两侧公式应连续（允许 0.5% 误差；表列系数已四舍五入）。
  const below = compressionStabilityCoefficient(lc17 * 0.999, 'TC17')
  const above = compressionStabilityCoefficient(lc17 * 1.001, 'TC17')
  assert.ok(Math.abs(below - above) < 0.005, `φ 临界点不连续：${below} / ${above}`)
  // 与 2003 版常用值核对：TC17 λ=100 → ≈0.30；TC13 λ=100 → ≈0.28。
  assert.ok(Math.abs(compressionStabilityCoefficient(100, 'TC17') - 0.2996) < 0.01)
  assert.ok(Math.abs(compressionStabilityCoefficient(100, 'TC13') - 0.2813) < 0.01)
  assert.ok(compressionStabilityCoefficient(100, 'TC17') > compressionStabilityCoefficient(150, 'TC17'))
})

test('5.2.2 受弯侧向稳定：λB=√(le·h/b²)，λm=0.9√220≈13.35，φl≤1', () => {
  assert.ok(Math.abs(lateralCriticalSlenderness() - 13.348) < 0.01)
  assert.equal(lateralStabilityCoefficient(0), 1)
  assert.equal(lateralSlenderness(6, 0.4, 0.2), Math.sqrt((6 * 0.4) / 0.04))
  // λB ≤ λm：φl = 1/(1+λB²/(4.9·220))（无 π²）
  assert.ok(Math.abs(lateralStabilityCoefficient(10) - 1 / (1 + 100 / (4.9 * 220))) < 1e-12)
  // λB > λm：φl = 0.7·220/λB²（无 π²）
  assert.ok(Math.abs(lateralStabilityCoefficient(20) - (0.7 * 220) / 400) < 1e-12)
  assert.ok(lateralStabilityCoefficient(20) < lateralStabilityCoefficient(14))
})

test('5.2.3 的 φl=1 条件按 h/b 与侧向支承判断', () => {
  assert.equal(lateralStabilityTakesUnity(4, 'none'), true)
  assert.equal(lateralStabilityTakesUnity(4.5, 'none'), false)
  assert.equal(lateralStabilityTakesUnity(4.5, 'purlins'), true)
  assert.equal(lateralStabilityTakesUnity(5.5, 'purlins'), false)
  assert.equal(lateralStabilityTakesUnity(6, 'sheathing'), true)
  assert.equal(lateralStabilityTakesUnity(7, 'sheathing'), false)
  assert.equal(lateralStabilityTakesUnity(7.4, 'sheathing-diaphragm'), true)
  assert.equal(lateralStabilityTakesUnity(8, 'edges-fixed'), true)
  assert.equal(lateralStabilityTakesUnity(9.5, 'edges-fixed'), false)
})
