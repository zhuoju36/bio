/**
 * 三维选择服务的**装配面**测试（`client/index.js`）。
 *
 * 这里读源码字符串而不是 import 插件：`client/index.js` 会经 `viewport.js`
 * import `three`，而 Node 测试进程（根 `pnpm test` 的批次）没有浏览器的
 * import map；真正加载 index 会把一个与装配契约无关的解析失败带进来。
 *
 * 钉住的装配事实：
 *  - `apply` 在 `api.services` 上 `provide('bio.selection.v1', service)`；
 *  - 两个会话（geo / solid）的 subscribe 都驱动同一个 `notifyChanged`；
 *  - 旧宿主没有 services 时 notify 一次可读降级，不发布空壳；
 *  - 卸载函数里退订两个会话、撤销发布并 `dispose()`。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { BIO_SELECTION_SERVICE_ID } from '../selection-service.js'

const SOURCE = readFileSync(new URL('../index.js', import.meta.url), 'utf8')

test('服务 id：常量是 bio.selection.v1（符合 PluginServices 命名规则）', () => {
  assert.equal(BIO_SELECTION_SERVICE_ID, 'bio.selection.v1')
  // 两段 `selection.v1` 会被 provide 直接抛错，源码里不能留下这个字面量。
  assert.equal(SOURCE.includes("'selection.v1'"), false)
  assert.match(SOURCE, /BIO_SELECTION_SERVICE_ID/)
})

test('装配：apply 引入并创建选择服务', () => {
  assert.match(SOURCE, /from '\.\/selection-service\.js'/)
  assert.match(SOURCE, /createSelectionService\(\{/)
  assert.match(SOURCE, /getGeoState: \(\) => geoSession\.getState\(\)/)
  assert.match(SOURCE, /getSolidState: \(\) => session\.getState\(\)/)
})

test("发布：有 api.services 时 provide('bio.selection.v1', service)", () => {
  assert.match(SOURCE, /const selectionServices = api\.services/)
  assert.match(SOURCE, /typeof selectionServices\.provide === 'function'/)
  assert.match(
    SOURCE,
    /selectionServices\.provide\(\s*BIO_SELECTION_SERVICE_ID,\s*selectionService,?\s*\)/,
  )
})

test('驱动：geoSession / solidSession 的 subscribe 都进 notifyChanged（服务内部合并）', () => {
  assert.match(SOURCE, /unsubscribeSelectionGeo = geoSession\.subscribe\(\(\) => selectionService\.notifyChanged\(\)\)/)
  assert.match(SOURCE, /unsubscribeSelectionSolid = session\.subscribe\(\(\) => selectionService\.notifyChanged\(\)\)/)
})

test('降级：没有 api.services 时 notify 一次可读原因，不发布空壳', () => {
  // 文案已进 cad3d catalog；这里只钉住“两段可读原因一起 notify”，不钉中文原文。
  assert.match(
    SOURCE,
    /t\('cad3d\.index\.the-host-has-no-api-services-legacy-host-the-3d'\) \+\s*t\('cad3d\.index\.modeling-selection-still-work-but-the-ai'\)/,
  )
  assert.match(SOURCE, /selectionService\.dispose\(\)\n\s*\}\n\s*\n\s*\/\*\*\n\s*\* 中性 Brep/)
  assert.match(SOURCE, /selectionService\.dispose\(\)/)
})

test('卸载：退订两个会话、撤销发布并 dispose', () => {
  assert.match(SOURCE, /unsubscribeSelectionGeo\(\)/)
  assert.match(SOURCE, /unsubscribeSelectionSolid\(\)/)
  assert.match(SOURCE, /if \(typeof revokeSelectionService === 'function'\) revokeSelectionService\(\)/)
  // unload 里必须显式 dispose（不是只靠 gc）。
  assert.match(SOURCE, /selectionService\.dispose\(\)\n\s+unsubscribe\(\)/)
})
