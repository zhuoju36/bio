import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  defaultPreferences,
  resolveMemberDesign,
  validateDesignFields,
  validateGroup,
  validateMemberOverrides,
  validatePreferences,
} from './preferences.ts'

test('默认首选项可解释：A 组 / 正常室内 / 50 年 / 气干 / 尺寸调整开 / D-C=1', () => {
  const p = defaultPreferences()
  assert.equal(p.codeVersion, 'GB 50005-2017')
  assert.equal(p.gradeGroup, 'A')
  assert.equal(p.serviceCondition, 'indoor')
  assert.equal(p.workingLife, '50')
  assert.equal(p.moisture, 'air-dry')
  assert.equal(p.applySizeAdjustment, true)
  assert.equal(p.memberCategory, 'main')
  assert.equal(p.deflectionCategory, 'floor-joist')
  assert.equal(p.defaultKx, 1)
  assert.equal(p.defaultKy, 1)
  assert.equal(p.defaultLx, null)
  assert.equal(p.defaultLeFactor, 1)
  assert.equal(p.defaultLateralBracing, 'none')
  assert.equal(p.defaultInitialEccentricityRatio, 0.05)
  assert.equal(p.dcLimit, 1)
  assert.equal(p.considerSeismic, true)
})

test('validatePreferences：坏输入报问题并回退（不抛）', () => {
  const bad = validatePreferences({ gradeGroup: 'C', dcLimit: 2, defaultKx: 'x', serviceCondition: 'moon' })
  assert.equal(bad.repaired, true)
  assert.ok(bad.issues.length >= 4)
  assert.equal(bad.value.gradeGroup, 'A')
  assert.equal(bad.value.dcLimit, 1)
  assert.equal(bad.value.defaultKx, 1)
  assert.equal(bad.value.serviceCondition, 'indoor')

  const notObject = validatePreferences(null)
  assert.equal(notObject.repaired, true)
  assert.equal(notObject.value.gradeGroup, 'A')
})

test('validateDesignFields：合法字段保留，非法字段丢弃并记问题', () => {
  const result = validateDesignFields(
    {
      Kx: 1.2,
      Ky: 99,
      Lx: null,
      leFactor: 1.2,
      lateralBracing: 'purlins',
      gradeGroup: 'B',
      memberCategory: 'general',
      deflectionCategory: 'purlin',
      initialEccentricityRatio: 0.1,
      designSection: { shape: 'rect', params: { b: 0.2, h: 0.45 } },
      dcLimit: 0.9,
      unknownKey: 1,
    },
    '覆盖项',
    [],
  )
  assert.equal(result.fields.Kx, 1.2)
  assert.equal(result.fields.Ky, undefined)
  assert.equal(result.fields.Lx, null)
  assert.equal(result.fields.leFactor, 1.2)
  assert.equal(result.fields.lateralBracing, 'purlins')
  assert.equal(result.fields.gradeGroup, 'B')
  assert.equal(result.fields.designSection?.shape, 'rect')
  assert.deepEqual(result.fields.designSection?.params, { b: 0.2, h: 0.45 })
  assert.equal(result.fields.dcLimit, 0.9)
  assert.equal(result.repaired, true)

  const issues: string[] = []
  const nonRect = validateDesignFields({ designSection: { shape: 'box', params: { b: 0.2, h: 0.4 } } }, 'x', issues)
  assert.equal(nonRect.fields.designSection, undefined)
  assert.ok(issues.some((issue) => issue.includes('rect')))
})

test('validateGroup / validateMemberOverrides：坏 id/字段被丢弃或整组忽略', () => {
  const issues: string[] = []
  const group = validateGroup(
    { id: 'g', name: '梁', memberIds: [1, 2, 2, -3, 'x'], overrides: { '2': { gradeGroup: 'B' }, oops: {} } },
    0,
    issues,
  )
  assert.ok(group !== null)
  assert.deepEqual(group?.memberIds, [1, 2])
  assert.equal(group?.overrides['2']?.gradeGroup, 'B')
  assert.ok(issues.some((issue) => issue.includes('oops')))

  assert.equal(validateGroup({ id: '', name: 'x', memberIds: [] }, 0, []), null)
  assert.equal(validateGroup({ id: 'g', name: 'x', memberIds: 'bad' }, 0, []), null)

  const overrides = validateMemberOverrides({ '2': { Kx: 0.9 }, 'x': { Kx: 1 } })
  assert.equal(overrides.value['2']?.Kx, 0.9)
  assert.equal(Object.hasOwn(overrides.value, 'x'), false)
  assert.ok(overrides.issues.length > 0)
})

test('resolveMemberDesign：构件覆盖 > 设计组 > 首选项，逐字段继承', () => {
  const preferences = defaultPreferences()
  const groups = [
    {
      id: 'g-1',
      name: '梁',
      memberIds: [2],
      overrides: { '2': { gradeGroup: 'B' as const, leFactor: 1.2 } },
    },
  ]
  const overrides = { '2': { gradeGroup: 'A' as const, dcLimit: 0.8 } }
  const resolved = resolveMemberDesign(2, preferences, groups, overrides)
  assert.equal(resolved.groupId, 'g-1')
  assert.equal(resolved.gradeGroup, 'A')
  assert.equal(resolved.sources['gradeGroup'], 'override')
  assert.equal(resolved.leFactor, 1.2)
  assert.equal(resolved.sources['leFactor'], 'group')
  assert.equal(resolved.dcLimit, 0.8)
  assert.equal(resolved.sources['dcLimit'], 'override')
  assert.equal(resolved.Kx, 1)
  assert.equal(resolved.sources['Kx'], 'preference')
  assert.equal(resolved.fields.length > 0, true)
})
