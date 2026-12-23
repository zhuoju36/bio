/**
 * 回归守卫：CAD3D 视口必须把**用户级背景偏好**接进真实视口。
 *
 * 不实例化 WebGL：直接读 `viewport.js` 源码，钉住"读偏好 → 应用 → 订阅 →
 * 卸载时注销/释放"这条链，以及 default 仍保留原来的 `#0b1015`。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../viewport.js', import.meta.url), 'utf8')

test('CAD3D 视口：接入共享背景 controller，default 保留 #0b1015，卸载时退订并释放', () => {
  assert.match(
    source,
    /createViewportBackgroundController,\s*\n\s*createViewportHost/,
    '从 @building-in-one/bio-viewport 导入共享 controller',
  )
  assert.match(
    source,
    /createViewportBackgroundController\(\{[\s\S]*?createSceneBackground: \(\) => new THREE\.Color\(0x0b1015\)/,
    'default 必须恢复 CAD 原有 #0b1015 背景',
  )
  assert.match(source, /backgroundController\.apply\(readViewportBackgroundPreference\(\)\)/)
  assert.match(source, /subscribeViewportBackgroundPreference\(\(preference\) => \{/)
  assert.match(source, /unsubscribeBackground\(\)/)
  assert.match(source, /backgroundController\.dispose\(\)/)
  assert.doesNotMatch(
    source,
    /scene\.background = new THREE\.Color\(0x0b1015\)/,
    '背景只能由共享 controller 设置，避免绕过偏好',
  )
})
