/**
 * 视口相机控制参数的单元测试（node --test，无 DOM、无 three）。
 *
 * 盯住的是**用户裁决的决策点**："三维鼠标操作不要阻尼"。阻尼是 OrbitControls
 * 的行为开关，视口依赖 three 无法在 Node 里实例化，所以把参数做成纯函数，
 * 再用一条源码断言保证视口真的应用了它（防止有人又在视口里写死 `true`）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { VIEWPORT_ZOOM_SPEED, createViewportControlsOptions } from './controls.js'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

test('controls：无阻尼（松手即停），平移与缩放保持既有手感', () => {
  const options = createViewportControlsOptions()
  assert.equal(options.enableDamping, false, '用户要求三维鼠标操作不要有阻尼')
  assert.equal(options.screenSpacePanning, true, '平移沿屏幕平面是既有手感')
  assert.equal(options.zoomSpeed, VIEWPORT_ZOOM_SPEED, '缩放速度保持既有值')
  assert.equal(options.zoomSpeed, 0.9)
})

test('controls：每次返回新对象，调用方改它不污染下一次', () => {
  const first = createViewportControlsOptions()
  first.enableDamping = true
  first.zoomSpeed = 4
  const second = createViewportControlsOptions()
  assert.equal(second.enableDamping, false)
  assert.equal(second.zoomSpeed, VIEWPORT_ZOOM_SPEED)
})

test('controls：viewport.js 应用纯函数，且没有本地写死阻尼', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  assert.match(source, /controls\.enableDamping = controlsOptions\.enableDamping/)
  assert.doesNotMatch(source, /controls\.enableDamping\s*=\s*true/, '不得在视口里重新打开阻尼')
  // `dampingFactor` 只在阻尼启用时才有意义；关掉后不该残留一份误导的 0.08。
  assert.doesNotMatch(source, /dampingFactor/)
})
