import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  COMMAND_DOCK_CAPABILITY,
  COMMAND_DOCK_TAB_ID,
  COMMAND_PLUGIN_CAPABILITIES,
  PLUGIN_ID,
} from './index.ts'

test('插件骨架：id 与 capability 是稳定契约', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-command')
  assert.equal(COMMAND_DOCK_CAPABILITY, 'bio.command.dock')
  assert.equal(COMMAND_DOCK_TAB_ID, 'bio-plugin-command.command')
  assert.deepEqual([...COMMAND_PLUGIN_CAPABILITIES], ['bio.command.dock'])
  assert.equal(Object.isFrozen(COMMAND_PLUGIN_CAPABILITIES), true)
  assert.equal(plugin.id, PLUGIN_ID)
})

test('插件骨架：apply 本批无副作用（不注册、不改全局）', () => {
  const keysBefore = Object.keys(plugin)
  assert.equal(plugin.apply(), undefined)
  assert.deepEqual(Object.keys(plugin), keysBefore)
})
