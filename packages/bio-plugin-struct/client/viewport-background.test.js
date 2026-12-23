/**
 * 回归守卫：结构视口必须把**用户级背景偏好**接进真实视口。
 *
 * 不实例化 WebGL：直接读 `viewport.js` 源码，钉住"读偏好 → 应用 → 订阅 →
 * 卸载时注销/释放"这条链，以及 default 仍是原来的深色渐变纹理。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('./viewport.js', import.meta.url), 'utf8')

test('结构视口：接入共享背景 controller，default 保留深色渐变，卸载时退订并释放', () => {
  assert.match(
    source,
    /createOverlayHost,\s*\n\s*createViewportBackgroundController/,
    '从 @building-in-one/bio-viewport 导入共享 controller',
  )
  assert.match(
    source,
    /createSceneBackground: \(\) => gradientTexture\('#0d1218', '#0b1015'\)/,
    'default 必须重建结构视口原有的深色渐变',
  )
  assert.match(source, /backgroundController\.apply\(readViewportBackgroundPreference\(\)\)/)
  assert.match(source, /subscribeViewportBackgroundPreference\(\(preference\) => \{/)
  assert.match(source, /unsubscribeBackground\(\)/)
  assert.match(source, /backgroundController\.dispose\(\)/)
  assert.doesNotMatch(
    source,
    /const background = gradientTexture\('#0d1218', '#0b1015'\)/,
    '渐变背景只能由共享 controller 创建/释放',
  )
})
