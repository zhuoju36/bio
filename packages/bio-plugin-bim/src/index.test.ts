/**
 * `bio-plugin-bim` 宿主元数据测试。
 *
 * 钉住三个"两个模块各写一份"的常量：插件 id、面板 id、功能区页签 id。
 * 客户端 `client/index.js` 是浏览器模块，不能在 Node 里 import（会尝试加载
 * three），所以由这里的断言 + `client/*.test.js` 各自锁自己那一半。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  BIM_CLIENT_ENTRY,
  BIM_IFC_API_PREFIX,
  BIM_PANEL_IDS,
  BIM_PLUGIN_CAPABILITIES,
  BIM_PLUGIN_ID,
  BIM_PLUGIN_PROVIDES,
  BIM_RIBBON_TAB_ID,
  describeBimPlugin,
} from './index.ts'

test('宿主侧组件：id/provides/capabilities 与 profile 清单一致，apply 为空操作', () => {
  assert.equal(plugin.id, 'bio-plugin-bim')
  assert.equal(typeof plugin.apply, 'function')
  assert.doesNotThrow(() => plugin.apply())
  assert.equal(BIM_PLUGIN_ID, 'bio-plugin-bim')
  assert.deepEqual(BIM_PLUGIN_PROVIDES, ['bim'])
  assert.deepEqual(BIM_PLUGIN_CAPABILITIES, ['bim.view'])
  assert.equal(BIM_RIBBON_TAB_ID, 'bim')
  assert.equal(BIM_IFC_API_PREFIX, '/api/ifc')
  assert.equal(BIM_CLIENT_ENTRY, './client/index.js')
})

test('四个面板 id 都带插件命名空间（外壳要求 <plugin-id>.<name>）', () => {
  assert.equal(BIM_PANEL_IDS.tree, 'bio-plugin-bim.model-tree')
  assert.equal(BIM_PANEL_IDS.properties, 'bio-plugin-bim.properties')
  assert.equal(BIM_PANEL_IDS.viewport, 'bio-plugin-bim.viewport')
  assert.equal(BIM_PANEL_IDS.clash, 'bio-plugin-bim.clash')
  for (const id of Object.values(BIM_PANEL_IDS)) {
    assert.match(id, /^bio-plugin-bim\.[a-z-]+$/)
  }
})

test('describeBimPlugin 返回只读快照，不被调用方改坏常量', () => {
  const info = describeBimPlugin()
  assert.equal(info.id, BIM_PLUGIN_ID)
  assert.equal(info.client, BIM_CLIENT_ENTRY)
  assert.deepEqual(info.capabilities, ['bim.view'])
  assert.equal(Object.isFrozen(BIM_PANEL_IDS), true)
  assert.throws(() => {
    ;(BIM_PANEL_IDS as unknown as Record<string, string>)['tree'] = 'x'
  })
})
