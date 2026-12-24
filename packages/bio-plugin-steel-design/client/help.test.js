/**
 * 首选项参数说明的**内容门槛**（P334）。
 *
 * 不测 DOM：`paramHint` 的交互在真机验收里点；这里钉住"每条说明都有
 * 来源条文 / 含义 / 影响、且不是占位文案"，避免以后加参数时忘了写说明。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STEEL_HELP, steelHelpOf } from './help.js'

test('每个钢结构首选项参数都有 来源/含义/影响 三段说明', () => {
  const entries = Object.entries(STEEL_HELP)
  assert.ok(entries.length >= 17, `参数说明条数应覆盖首选项，实际 ${entries.length}`)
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

test('钢结构参数说明引用真实规范条文，Kz/Lz 如实标注仅记录', () => {
  assert.match(STEEL_HELP.seismicGrade.clause, /GB 50011-2010 8\.3\.2/)
  assert.match(STEEL_HELP.Kx.clause, /GB 50017-2017 8\.3\.1/)
  assert.match(STEEL_HELP.Ky.clause, /GB 50017-2017 8\.3\.5/)
  assert.match(STEEL_HELP.Cb.clause, /附录 C/)
  assert.match(STEEL_HELP.sectionClass.clause, /表 3\.5\.1/)
  assert.match(STEEL_HELP.stabilityCurveX.clause, /表 7\.2\.1/)
  assert.match(STEEL_HELP.considerSeismic.clause, /表 5\.4\.2/)
  assert.match(STEEL_HELP.highRise.clause, /JGJ 99-2015 7\.3\.9/)
  assert.match(STEEL_HELP.memberRole.meaning, /7\.1\.1|7\.2\.1/)
  assert.match(STEEL_HELP.memberRole.meaning, /7\.4\.6/)
  assert.match(STEEL_HELP.memberRole.impact, /8\.2\.5|8\.3\.2/)
  assert.match(STEEL_HELP.memberRole.impact, /7\.4\.6/)
  assert.match(STEEL_HELP.seismicGrade.impact, /含地震作用/)
  // 首版不验算的参数不能假装有验算条文。
  assert.match(STEEL_HELP.Kz.clause, /仅记录|无对应验算/)
  assert.match(STEEL_HELP.Lz.clause, /仅记录|无对应验算/)
  assert.match(STEEL_HELP.Kz.impact, /不参与/)
})

test('steelHelpOf 只返回已知键', () => {
  assert.equal(steelHelpOf('Kx'), STEEL_HELP.Kx)
  assert.equal(steelHelpOf('unknown'), undefined)
  assert.equal(steelHelpOf(null), undefined)
})
