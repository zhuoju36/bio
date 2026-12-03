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

import {
  VIEWPORT_PAN_SPEED,
  VIEWPORT_ROTATE_SPEED,
  VIEWPORT_TOUCHES,
  VIEWPORT_ZOOM_SPEED,
  createViewportControlsOptions,
} from './controls.js'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

test('controls：无阻尼（松手即停），平移与缩放保持既有手感', () => {
  const options = createViewportControlsOptions()
  assert.equal(options.enableDamping, false, '用户要求三维鼠标操作不要有阻尼')
  assert.equal(options.screenSpacePanning, true, '平移沿屏幕平面是既有手感')
  assert.equal(options.zoomSpeed, VIEWPORT_ZOOM_SPEED, '缩放速度保持既有值')
  assert.equal(options.zoomSpeed, 0.9)
  assert.equal(options.rotateSpeed, VIEWPORT_ROTATE_SPEED)
  assert.equal(options.panSpeed, VIEWPORT_PAN_SPEED)
  assert.deepEqual(options.touches, { one: 'rotate', two: 'dolly-pan' })
  assert.deepEqual(options.touches, { ...VIEWPORT_TOUCHES })
})

test('controls：每次返回新对象，调用方改它不污染下一次', () => {
  const first = createViewportControlsOptions()
  first.enableDamping = true
  first.zoomSpeed = 4
  first.touches.one = 'pan'
  const second = createViewportControlsOptions()
  assert.equal(second.enableDamping, false)
  assert.equal(second.zoomSpeed, VIEWPORT_ZOOM_SPEED)
  assert.equal(second.touches.one, 'rotate', 'touches 不能与上一次共享同一对象')
  assert.equal(VIEWPORT_TOUCHES.one, 'rotate')
})

test('controls：viewport.js 应用纯函数，且没有本地写死阻尼', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  assert.match(source, /controls\.enableDamping = controlsOptions\.enableDamping/)
  assert.doesNotMatch(source, /controls\.enableDamping\s*=\s*true/, '不得在视口里重新打开阻尼')
  // `dampingFactor` 只在阻尼启用时才有意义；关掉后不该残留一份误导的 0.08。
  assert.doesNotMatch(source, /dampingFactor/)
  assert.match(source, /controls\.rotateSpeed = controlsOptions\.rotateSpeed/)
  assert.match(source, /controls\.panSpeed = controlsOptions\.panSpeed/)
  assert.match(source, /controls\.touches = \{/)
})

/**
 * 与 CAD3D 视口的**源码级对照**：结构视口的鼠标映射/阻尼/速度/触摸必须
 * 与 `bio-plugin-cad3d/client/viewport.js` 逐项一致。结构侧没有 three 运行时
 * （Node 里不能实例化 OrbitControls），所以直接读两边的源码断言常量值。
 *
 * 这里只钉"决策点"（哪个键做什么、开关值、速度、触摸），不冒充真机行为；
 * 真机行为由 p358 验收用 Playwright 覆盖。
 */
test('controls：鼠标/阻尼/速度/触摸与 CAD3D 视口逐项一致', () => {
  const structSource = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  const cad3dSource = readFileSync(
    join(CLIENTS, '../../bio-plugin-cad3d/client/viewport.js'),
    'utf8',
  )
  // CAD3D 的固定映射就是结构视口 `orbitMouseButtons()` 的默认值。
  assert.match(cad3dSource, /LEFT:\s*null/)
  assert.match(cad3dSource, /MIDDLE:\s*THREE\.MOUSE\.PAN/)
  assert.match(cad3dSource, /RIGHT:\s*THREE\.MOUSE\.ROTATE/)
  assert.match(structSource, /RIGHT: THREE\.MOUSE\.ROTATE/)
  // 阻尼、屏幕空间平移、缩放步长、旋转/平移速度：两边同值。
  assert.match(cad3dSource, /controls\.enableDamping = false/)
  assert.match(cad3dSource, /controls\.screenSpacePanning = true/)
  assert.match(cad3dSource, /controls\.zoomSpeed = 0\.9/)
  const options = createViewportControlsOptions()
  assert.equal(options.enableDamping, false)
  assert.equal(options.screenSpacePanning, true)
  assert.equal(options.zoomSpeed, 0.9)
  // CAD3D 没有显式设置 rotateSpeed/panSpeed/touches → 用 three 默认值；
  // 结构侧显式写出来，值必须等于默认值（1 / 单指旋转 / 双指缩放+平移）。
  assert.doesNotMatch(cad3dSource, /controls\.rotateSpeed/)
  assert.doesNotMatch(cad3dSource, /controls\.panSpeed/)
  assert.doesNotMatch(cad3dSource, /controls\.touches/)
  assert.equal(options.rotateSpeed, 1)
  assert.equal(options.panSpeed, 1)
  assert.deepEqual(options.touches, { one: 'rotate', two: 'dolly-pan' })
})
