/**
 * 首选项参数说明的**内容门槛**（P334）。
 *
 * 不测 DOM：`paramHint` 的交互在真机验收里点；这里钉住"每条说明都有
 * 来源条文 / 含义 / 影响、且不是占位文案"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONCRETE_HELP, concreteHelpOf } from './help.js'

test('每个混凝土首选项参数都有 来源/含义/影响 三段说明', () => {
  const entries = Object.entries(CONCRETE_HELP)
  assert.ok(entries.length >= 13, `参数说明条数应覆盖首选项，实际 ${entries.length}`)
  for (const [key, help] of entries) {
    for (const field of ['clause', 'meaning', 'impact']) {
      assert.equal(typeof help[field], 'string', `${key}.${field} 必须是字符串`)
      assert.ok(help[field].trim().length >= 6, `${key}.${field} 不能是占位文案`)
    }
    assert.doesNotMatch(
      `${help.clause}${help.meaning}${help.impact}`,
      /TODO|待补|TBD|暂无说明/,
      `${key} 不能留占位文案`,
    )
  }
})

test('混凝土参数说明引用真实规范条文，假定配筋率不冒充规范值', () => {
  assert.match(CONCRETE_HELP.concreteGrade.clause, /GB 50010-2010 表 4\.1\.4/)
  assert.match(CONCRETE_HELP.longitudinalGrade.clause, /表 4\.2\.3-1/)
  assert.match(CONCRETE_HELP.coverMm.clause, /GB 50010-2010 8\.2\.1/)
  assert.match(CONCRETE_HELP.defaultAsMm.clause, /6\.2\.10/)
  assert.match(CONCRETE_HELP.considerSeismic.clause, /表 5\.4\.2/)
  assert.match(CONCRETE_HELP.highRise.clause, /JGJ 3-2010 6\.4\.2/)
  assert.match(CONCRETE_HELP.structuralSystem.clause, /6\.3\.6/)
  assert.match(CONCRETE_HELP.defaultLongitudinalRatio.clause, /非规范值/)
  assert.match(CONCRETE_HELP.defaultStirrupRatio.clause, /非规范值/)
})

test('concreteHelpOf 只返回已知键', () => {
  assert.equal(concreteHelpOf('coverMm'), CONCRETE_HELP.coverMm)
  assert.equal(concreteHelpOf('unknown'), undefined)
  assert.equal(concreteHelpOf(null), undefined)
})
