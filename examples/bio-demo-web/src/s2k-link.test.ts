import assert from 'node:assert/strict'
import { test } from 'node:test'

import { linkPropertyTypeOfSap, normalizeLinkTypeName } from './s2k-link.ts'

test('LinkType 归一化：大小写 / 连字符 / 括号不影响识别', () => {
  assert.equal(normalizeLinkTypeName('Damper - Exponential'), 'damper exponential')
  assert.equal(normalizeLinkTypeName('MultiLinear  Plastic'), 'multilinear plastic')
  assert.equal(normalizeLinkTypeName('Plastic (Wen)'), 'plastic wen')
  assert.equal(normalizeLinkTypeName('T/C Friction Isolator'), 't c friction isolator')
})

test('LinkType → v10 LinkPropertyType：已识别类型逐项映射，未知 / 不支持的显式返回 undefined', () => {
  const expected: readonly (readonly [string, string])[] = [
    ['Linear', 'linear'],
    ['Damper - Exponential', 'damper'],
    ['Damper', 'damper'],
    ['MultiLinear Elastic', 'multi-linear-elastic'],
    ['MultiLinear Plastic', 'multi-linear-plastic'],
    ['Plastic (Kinematic)', 'multi-linear-plastic'],
    ['Gap', 'gap'],
    ['Hook', 'hook'],
    ['Plastic (Wen)', 'plastic-wen'],
    ['Rubber Isolator', 'rubber-isolator'],
    ['High-Damping Rubber Isolator', 'high-damping-rubber-isolator'],
    ['Friction Isolator', 'friction-isolator'],
    ['Sliding Isolator', 'friction-isolator'],
    ['T/C Friction Isolator', 'tc-friction-isolator'],
    ['TC Sliding Isolator', 'tc-friction-isolator'],
  ]
  for (const [sapType, v10Type] of expected) {
    assert.equal(linkPropertyTypeOfSap(sapType), v10Type, `${sapType} 应映射为 ${v10Type}`)
  }
  for (const unsupported of ['Damper - Bilinear', 'Coupled Linear', 'Mystery Link', '']) {
    assert.equal(
      linkPropertyTypeOfSap(unsupported),
      undefined,
      `${JSON.stringify(unsupported)} 不能被静默当成 linear / 其它类型`,
    )
  }
})
