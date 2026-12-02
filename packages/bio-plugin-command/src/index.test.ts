import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  COMMAND_DOCK_CAPABILITY,
  COMMAND_DOCK_TAB_ID,
  COMMAND_DOCK_TAB_KEY,
  COMMAND_PLUGIN_CAPABILITIES,
  PLUGIN_ID,
} from './index.ts'

test('薄插件：id 与 capability 是稳定契约', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-command')
  assert.equal(COMMAND_DOCK_CAPABILITY, 'bio.command.dock')
  assert.equal(COMMAND_DOCK_TAB_ID, 'bio-plugin-command.command')
  assert.equal(COMMAND_DOCK_TAB_KEY, 'command')
  assert.deepEqual([...COMMAND_PLUGIN_CAPABILITIES], ['bio.command.dock'])
  assert.equal(Object.isFrozen(COMMAND_PLUGIN_CAPABILITIES), true)
  assert.equal(plugin.id, PLUGIN_ID)
})

test('薄插件：服务端 apply 无副作用（命令运行时在客户端）', () => {
  const keysBefore = Object.keys(plugin)
  assert.equal(plugin.apply(), undefined)
  assert.deepEqual(Object.keys(plugin), keysBefore)
})
