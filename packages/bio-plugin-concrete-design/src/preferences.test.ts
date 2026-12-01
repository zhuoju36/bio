import assert from 'node:assert/strict'
import test from 'node:test'

import {
  defaultPreferences,
  describe,
  resolveMemberDesign,
  validateDesignFields,
  validateGroup,
  validateMemberOverrides,
  validatePreferences,
} from './preferences.ts'

test('默认首选项：C30 / HRB400 / 保护层 25 / as 40 / 默认配筋率 1.0% / 非抗震', () => {
  const preferences = defaultPreferences()
  assert.equal(preferences.codeVersion, 'GB 50010-2010（2015年版）')
  assert.equal(preferences.concreteGrade, 'C30')
  assert.equal(preferences.longitudinalGrade, 'HRB400')
  assert.equal(preferences.stirrupGrade, 'HRB400')
  assert.equal(preferences.coverMm, 25)
  assert.equal(preferences.defaultAsMm, 40)
  assert.equal(preferences.defaultLongitudinalRatio, 1)
  assert.equal(preferences.defaultStirrupRatio, 0.3)
  assert.equal(preferences.dcLimit, 1)
  assert.equal(preferences.seismicGrade, '非抗震')
})

test('validatePreferences：坏字段逐个回退并报问题，不抛', () => {
  const result = validatePreferences({
    seismicGrade: '八级',
    concreteGrade: 'C100',
    coverMm: Number.NaN,
    defaultLongitudinalRatio: 99,
    dcLimit: 2,
    considerSeismic: 'yes',
  })
  assert.equal(result.repaired, true)
  assert.equal(result.value.seismicGrade, '非抗震')
  assert.equal(result.value.concreteGrade, 'C30')
  assert.equal(result.value.coverMm, 25)
  assert.equal(result.value.defaultLongitudinalRatio, 1)
  assert.equal(result.value.dcLimit, 1)
  assert.equal(result.value.considerSeismic, true)
  assert.ok(result.issues.length >= 6)
})

test('validatePreferences：null/数组/字符串不崩，返回默认值 + 问题', () => {
  for (const raw of [null, [], 'x', 42]) {
    const result = validatePreferences(raw)
    assert.equal(result.value.concreteGrade, 'C30')
    assert.ok(result.issues.length > 0)
  }
})

test('validateDesignFields：b/h/as/cover/等级/抗震/D-C；null 是显式自动', () => {
  const issues: string[] = []
  const result = validateDesignFields(
    {
      b: 0.4,
      h: 0.7,
      as: 45,
      coverMm: 30,
      concreteGrade: 'C35',
      longitudinalGrade: 'HRB500',
      stirrupGrade: 'HPB300',
      seismicGrade: '二级',
      dcLimit: 0.9,
    },
    '覆盖',
    issues,
  )
  assert.deepEqual(issues, [])
  assert.equal(result.fields.b, 0.4)
  assert.equal(result.fields.h, 0.7)
  assert.equal(result.fields.concreteGrade, 'C35')
  assert.equal(result.fields.dcLimit, 0.9)

  const cleared = validateDesignFields({ b: null, h: null, as: null }, '覆盖', [])
  assert.equal(cleared.fields.b, null)
  assert.equal(cleared.fields.h, null)
  assert.equal(cleared.fields.as, null)
})

test('validateDesignFields：非法值丢弃并报问题（不抛）', () => {
  const issues: string[] = []
  const result = validateDesignFields(
    { b: -1, h: 'x', as: 2, coverMm: 500, concreteGrade: 'C99', longitudinalGrade: 'Q355', dcLimit: 0.2 },
    '覆盖',
    issues,
  )
  assert.ok(issues.length >= 6)
  assert.equal(result.fields.b, undefined)
  assert.equal(result.fields.h, undefined)
  assert.equal(result.fields.dcLimit, undefined)
})

test('resolveMemberDesign：覆盖 > 组 > 首选项，逐字段继承', () => {
  const preferences = defaultPreferences()
  const groups = [
    {
      id: 'g1',
      name: '首层柱',
      memberIds: [1],
      overrides: { '1': { coverMm: 30, seismicGrade: '二级' as const } },
    },
  ]
  const overrides = { '1': { as: 45, dcLimit: 0.85 } }
  const resolved = resolveMemberDesign(1, preferences, groups, overrides, { shape: 'rect', b: 0.5, h: 0.5 })
  assert.equal(resolved.b, 0.5)
  assert.equal(resolved.h, 0.5)
  assert.equal(resolved.sources['b'], 'preference')
  assert.equal(resolved.coverMm, 30)
  assert.equal(resolved.sources['coverMm'], 'group')
  assert.equal(resolved.asMm, 45)
  assert.equal(resolved.sources['as'], 'override')
  assert.equal(resolved.seismicGrade, '二级')
  assert.equal(resolved.sources['seismicGrade'], 'group')
  assert.equal(resolved.dcLimit, 0.85)
  assert.equal(resolved.concreteGrade, 'C30')
  assert.equal(resolved.sources['concreteGrade'], 'preference')
  // 覆盖项 b/h 生效。
  const withBH = resolveMemberDesign(1, preferences, [], { '1': { b: 0.4, h: 0.7 } }, null)
  assert.equal(withBH.b, 0.4)
  assert.equal(withBH.h, 0.7)
  assert.equal(withBH.sources['b'], 'override')
})

test('validateGroup / validateMemberOverrides：非法 id 丢弃，成员去重', () => {
  const issues: string[] = []
  const group = validateGroup(
    { id: 'g', name: '组', memberIds: [1, 1, 2, -3, 'x'], overrides: { '1': { b: 0.4 }, bad: {} } },
    0,
    issues,
  )
  assert.ok(group !== null)
  assert.deepEqual(group?.memberIds, [1, 2])
  assert.equal(group?.overrides['1']?.b, 0.4)
  assert.ok(issues.length > 0)

  const overrides = validateMemberOverrides({ '1': { h: 0.6 }, bad: { b: 1 } })
  assert.ok(overrides.value['1'] !== undefined)
  assert.ok(overrides.issues.length > 0)
})

test('describe：不把 undefined 印成空，也不对循环引用抛错', () => {
  assert.equal(describe(undefined), 'undefined')
  assert.equal(describe(null), 'null')
  assert.equal(describe(Number.NaN), '非有限数 NaN')
  const cyclic: Record<string, unknown> = {}
  cyclic['self'] = cyclic
  assert.equal(describe(cyclic), '对象')
})
