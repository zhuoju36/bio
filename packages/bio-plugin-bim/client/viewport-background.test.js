/**
 * 回归守卫：BIM 视口必须把**用户级背景偏好**接进真实视口。
 *
 * 不实例化 WebGL：直接读 `viewport-panel.js` 源码，钉住"读偏好 → 应用 →
 * 订阅 → 卸载时注销/释放"这条链，以及 default 仍跟随 `--bio-bg`。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('./viewport-panel.js', import.meta.url), 'utf8')

test('BIM 视口：接入共享背景 controller，default 跟随 --bio-bg，卸载时退订并释放', () => {
  assert.match(
    source,
    /createPicker,\s*\n\s*createViewportBackgroundController/,
    '从 @building-in-one/bio-viewport 导入共享 controller',
  )
  assert.match(
    source,
    /createSceneBackground: \(\) =>\s*\n\s*new THREE\.Color\(tokenColor\(root, '--bio-bg', BACKGROUND_FALLBACK\)\)/,
    'default 必须仍跟随界面主题 --bio-bg',
  )
  assert.match(source, /get clearColor\(\) \{/)
  assert.match(source, /get cssBackground\(\) \{/)
  assert.match(source, /get tone\(\) \{\s*\n\s*return viewportBackgroundTone\(/)
  assert.match(source, /backgroundController\.apply\(readViewportBackgroundPreference\(\)\)/)
  assert.match(source, /subscribeViewportBackgroundPreference\(\(preference\) => \{/)
  assert.match(source, /unsubscribeBackground\(\)/)
  assert.match(source, /backgroundController\?\.dispose\(\)/)
  assert.doesNotMatch(
    source,
    /host\.scene\.background = new THREE\.Color\(tokenColor/,
    '背景只能由共享 controller 设置，避免绕过偏好',
  )
})
