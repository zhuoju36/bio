/**
 * Rhino 式鼠标分工的单测（不依赖 WebGL / 真实 OrbitControls）。
 *
 * 钉住的是"哪个键干什么"与"右键菜单被拦"这两条可受契约约束的事实；
 * 真实相机是否旋转由 Playwright 真机冒烟验证（读 host.camera 位置）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import { RHINO_MOUSE_BUTTONS, applyRhinoMouseControls } from './mouse-controls.js'

test('鼠标映射：左键不接管，中键平移，右键旋转（THREE.MOUSE 语义）', () => {
  assert.equal(RHINO_MOUSE_BUTTONS.LEFT, null, '左键 = 选择，不绑定相机动作')
  assert.equal(RHINO_MOUSE_BUTTONS.MIDDLE, THREE.MOUSE.PAN, '中键拖拽 = 平移')
  assert.equal(RHINO_MOUSE_BUTTONS.RIGHT, THREE.MOUSE.ROTATE, '右键拖拽 = 旋转')
  // 与 CAD3D 的既有先例对齐（同一组值）。
  assert.equal(THREE.MOUSE.PAN, 2)
  assert.equal(THREE.MOUSE.ROTATE, 0)
})

test('applyRhinoMouseControls：写入控制器并拦截画布 contextmenu，注销后移除', () => {
  const controls = { mouseButtons: { LEFT: THREE.MOUSE.ROTATE }, screenSpacePanning: false }
  const listeners = new Map()
  const domElement = {
    addEventListener(type, handler) {
      listeners.set(type, handler)
    },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) listeners.delete(type)
    },
  }
  const dispose = applyRhinoMouseControls(controls, domElement)
  assert.deepEqual(controls.mouseButtons, RHINO_MOUSE_BUTTONS)
  assert.equal(controls.screenSpacePanning, true)

  const handler = listeners.get('contextmenu')
  assert.equal(typeof handler, 'function', '必须挂 contextmenu 拦截')
  let prevented = 0
  handler({ preventDefault: () => { prevented += 1 } })
  assert.equal(prevented, 1, '右键旋转时不能弹浏览器菜单')

  dispose()
  assert.equal(listeners.has('contextmenu'), false, '卸载时移除监听')
})

test('applyRhinoMouseControls：空控制器 / 空画布也安全', () => {
  assert.equal(typeof applyRhinoMouseControls(null, null), 'function')
  const controls = {}
  applyRhinoMouseControls(controls, undefined)
  assert.deepEqual(controls.mouseButtons, RHINO_MOUSE_BUTTONS)
})
