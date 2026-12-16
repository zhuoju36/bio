import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SHORT_SIDE_STRENGTH_FACTOR,
  listTimberGrades,
  moistureModulusFactor,
  normalizeTimberGrade,
  serviceConditionFactors,
  timberAdjustmentFactors,
  timberStrength,
  workingLifeFactors,
} from './materials.ts'

test('表 4.3.1-3：TC17/TC15/TC13/TC11 A/B 组的设计值（N/mm² → Pa）', () => {
  const t17a = timberStrength('TC17', 'A')
  assert.ok(t17a !== undefined)
  assert.equal(t17a.fm, 17e6)
  assert.equal(t17a.fc0, 16e6)
  assert.equal(t17a.ft0, 10e6)
  assert.equal(t17a.fv, 1.7e6)
  assert.equal(t17a.E, 10000e6)

  const t17b = timberStrength('TC17', 'B')
  assert.ok(t17b !== undefined)
  assert.equal(t17b.fm, 17e6)
  assert.equal(t17b.fc0, 15e6)
  assert.equal(t17b.ft0, 9.5e6)
  assert.equal(t17b.fv, 1.6e6)

  const t15a = timberStrength('TC15', 'A')
  const t15b = timberStrength('TC15', 'B')
  assert.ok(t15a !== undefined && t15b !== undefined)
  assert.deepEqual([t15a.fm, t15a.fc0, t15a.ft0, t15a.fv], [15e6, 13e6, 9e6, 1.6e6])
  assert.deepEqual([t15b.fm, t15b.fc0, t15b.ft0, t15b.fv], [15e6, 12e6, 9e6, 1.5e6])

  const t13a = timberStrength('TC13', 'A')
  const t13b = timberStrength('TC13', 'B')
  assert.ok(t13a !== undefined && t13b !== undefined)
  assert.deepEqual([t13a.fm, t13a.fc0, t13a.ft0, t13a.fv], [13e6, 12e6, 8.5e6, 1.5e6])
  assert.deepEqual([t13b.fm, t13b.fc0, t13b.ft0, t13b.fv], [13e6, 10e6, 8e6, 1.4e6])
  assert.equal(t13a.E, 10000e6)
  assert.equal(t13b.E, 9000e6)

  const t11a = timberStrength('TC11', 'A')
  const t11b = timberStrength('TC11', 'B')
  assert.ok(t11a !== undefined && t11b !== undefined)
  assert.deepEqual([t11a.fm, t11a.fc0, t11a.ft0, t11a.fv], [11e6, 10e6, 7.5e6, 1.4e6])
  assert.deepEqual([t11b.fm, t11b.fc0, t11b.ft0, t11b.fv], [11e6, 10e6, 7e6, 1.2e6])
  assert.equal(t11a.E, 9000e6)
})

test('强度等级规范化：TC17 / tc17 / TC17B；未知不猜', () => {
  assert.equal(normalizeTimberGrade('TC17'), 'TC17')
  assert.equal(normalizeTimberGrade(' tc15 '), 'TC15')
  assert.equal(normalizeTimberGrade('TC13B'), 'TC13')
  assert.equal(normalizeTimberGrade('TC12'), undefined)
  assert.equal(normalizeTimberGrade('Q355'), undefined)
})

test('表 4.3.9-1 使用条件系数与表 4.3.9-2 设计使用年限系数', () => {
  assert.deepEqual(
    [serviceConditionFactors('indoor').strength, serviceConditionFactors('indoor').modulus],
    [1, 1],
  )
  assert.deepEqual(
    [serviceConditionFactors('outdoor').strength, serviceConditionFactors('outdoor').modulus],
    [0.9, 0.85],
  )
  assert.deepEqual(
    [
      serviceConditionFactors('permanent-load').strength,
      serviceConditionFactors('permanent-load').modulus,
    ],
    [0.8, 0.8],
  )
  assert.deepEqual(
    [
      serviceConditionFactors('construction-short-term').strength,
      serviceConditionFactors('construction-short-term').modulus,
    ],
    [1.2, 1.0],
  )
  assert.deepEqual(
    [workingLifeFactors('5').strength, workingLifeFactors('100').strength],
    [1.1, 0.9],
  )
  assert.equal(moistureModulusFactor('wet'), 0.9)
  assert.equal(moistureModulusFactor('air-dry'), 1)
})

test('4.3.2-2 短边 ≥150mm 的 10% 提高（可开关）与 4.3.2-3 湿材 E 折减', () => {
  const big = timberAdjustmentFactors({
    shortSideM: 0.2,
    applySizeAdjustment: true,
    serviceCondition: 'indoor',
    workingLife: '50',
    moisture: 'air-dry',
  })
  assert.equal(big.sizeFactor, SHORT_SIDE_STRENGTH_FACTOR)
  assert.equal(big.strengthFactor, 1.1)
  assert.equal(big.modulusFactor, 1)

  const small = timberAdjustmentFactors({
    shortSideM: 0.1,
    applySizeAdjustment: true,
    serviceCondition: 'indoor',
    workingLife: '50',
    moisture: 'air-dry',
  })
  assert.equal(small.sizeFactor, 1)
  assert.equal(small.strengthFactor, 1)

  const off = timberAdjustmentFactors({
    shortSideM: 0.2,
    applySizeAdjustment: false,
    serviceCondition: 'indoor',
    workingLife: '50',
    moisture: 'air-dry',
  })
  assert.equal(off.strengthFactor, 1)

  const wetOutdoor100 = timberAdjustmentFactors({
    shortSideM: 0.2,
    applySizeAdjustment: true,
    serviceCondition: 'outdoor',
    workingLife: '100',
    moisture: 'wet',
  })
  assert.equal(wetOutdoor100.strengthFactor, 1.1 * 0.9 * 0.9)
  assert.equal(wetOutdoor100.modulusFactor, 0.85 * 0.9 * 0.9)
})

test('等级列表与组别列表完整', () => {
  assert.deepEqual([...listTimberGrades()], ['TC17', 'TC15', 'TC13', 'TC11'])
})
