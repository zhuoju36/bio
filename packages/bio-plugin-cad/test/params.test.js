import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PARAM_DEFAULTS } from '../client/params.js'

test('参数默认值：字段齐全且都是有限数字', () => {
  const expected = [
    'filletRadius',
    'chamferDistance',
    'arrayRows',
    'arrayCols',
    'arrayStepX',
    'arrayStepY',
    'polarCount',
    'polarAngle',
    'scaleFactor',
    'divideSegments',
    'measureDistance',
  ]
  assert.deepEqual(Object.keys(PARAM_DEFAULTS).sort(), [...expected].sort())
  for (const [key, value] of Object.entries(PARAM_DEFAULTS)) {
    assert.ok(Number.isFinite(value) && value > 0, `${key} 必须是正数，实际 ${value}`)
  }
  assert.ok(PARAM_DEFAULTS.arrayRows >= 1 && PARAM_DEFAULTS.arrayCols >= 1)
  assert.ok(PARAM_DEFAULTS.divideSegments >= 2, '至少分成两段')
})
