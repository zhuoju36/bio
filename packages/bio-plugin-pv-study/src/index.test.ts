import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, { PV_STUDY_PLUGIN_ID } from './index.ts'

test('pv-study 服务端插件可装载且不注册任何能力', () => {
  assert.equal(plugin.id, PV_STUDY_PLUGIN_ID)
  assert.doesNotThrow(() => plugin.apply())
})
