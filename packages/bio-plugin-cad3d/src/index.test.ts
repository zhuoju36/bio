/**
 * 服务端入口的**装配契约**。
 *
 * 这个包的测试重点在客户端纯函数（payload/网格/状态文案）与命令注册表；
 * 服务端半边只有一个约束值得钉住：它是**最小、无副作用**的 cordis 组件，
 * 不注册服务、不依赖内核——否则「内核未就绪也允许装配」这条就断了。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, { PLUGIN_ID } from './index.ts'

test('服务端入口：最小 cordis 组件，无副作用', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-cad3d')
  assert.equal(plugin.id, PLUGIN_ID)
  assert.equal(typeof plugin.apply, 'function')
  // `apply` 不读 ctx、不注册服务：内核 HTTP 是宿主（P8.0）的职责。
  assert.equal(plugin.apply(), undefined)
  assert.deepEqual(Object.keys(plugin).toSorted(), ['apply', 'id'])
})
