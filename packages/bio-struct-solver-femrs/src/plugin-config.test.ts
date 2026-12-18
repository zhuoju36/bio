import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FEMRS_CONFIG } from './plugin.ts'

test('femrs 求解器配置项只包含求解参数', () => {
  const keys = FEMRS_CONFIG.describe().fields.map((field) => field.key)
  assert.deepEqual(keys, ['femrsModule', 'femrsSidecarBin', 'femrsBackendPolicy', 'gravity'])
})
