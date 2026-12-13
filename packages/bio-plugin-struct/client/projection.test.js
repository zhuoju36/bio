/**
 * 结构视口 **legacy 投影切换**（无宿主时自建的两台相机）纯逻辑测试。
 *
 * `viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试 import 不了；所以
 * 「切换后相机类型 / 方向保持 / 距离回算 / requestRender 被调用」这些契约
 * 由 `projection.js` 的纯函数钉住，`viewport.js` 只做 same-shape 的接线。
 *
 * 相机用结构化替身（`position/up/near/far/zoom/updateProjectionMatrix()`），
 * 不依赖真实 WebGL。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_PROJECTION,
  PROJECTION_MODES,
  applyProjection,
  isProjectionMode,
  nextProjection,
  normalizeProjection,
  orthographicCameraParameters,
  projectionLabelKey,
  projectionView,
  requireProjection,
} from './projection.js'

const FOV = 45

function directionOf(camera, target) {
  const dx = camera.position.x - target.x
  const dy = camera.position.y - target.y
  const dz = camera.position.z - target.z
  const length = Math.hypot(dx, dy, dz)
  return { x: dx / length, y: dy / length, z: dz / length }
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

function distanceOf(camera, target) {
  return Math.hypot(
    camera.position.x - target.x,
    camera.position.y - target.y,
    camera.position.z - target.z,
  )
}

function makePerspective(overrides = {}) {
  return {
    isPerspectiveCamera: true,
    position: { x: 13, y: -10, z: 9 },
    up: { x: 0, y: 0, z: 1 },
    near: 0.1,
    far: 500,
    zoom: 1,
    fov: FOV,
    updates: 0,
    updateProjectionMatrix() {
      this.updates += 1
    },
    ...overrides,
  }
}

function makeOrthographic(overrides = {}) {
  return {
    isOrthographicCamera: true,
    position: { x: 13, y: -10, z: 9 },
    up: { x: 0, y: 0, z: 1 },
    near: 0.1,
    far: 500,
    zoom: 1,
    left: -1,
    right: 1,
    top: 1,
    bottom: -1,
    updates: 0,
    updateProjectionMatrix() {
      this.updates += 1
    },
    ...overrides,
  }
}

const TARGET = { x: 3, y: 0, z: 2 }

test('投影模式：白名单 / 默认 / 坏值回落 / 循环切换', () => {
  assert.deepEqual([...PROJECTION_MODES], ['perspective', 'orthographic'])
  assert.equal(DEFAULT_PROJECTION, 'perspective')
  assert.equal(isProjectionMode('perspective'), true)
  assert.equal(isProjectionMode('orthographic'), true)
  for (const bad of ['axonometric', 'Orthographic', '', null, 1, {}]) {
    assert.equal(isProjectionMode(bad), false)
    assert.equal(normalizeProjection(bad), 'perspective')
  }
  assert.equal(nextProjection('perspective'), 'orthographic')
  assert.equal(nextProjection('orthographic'), 'perspective')
  assert.equal(nextProjection('bogus'), 'orthographic')
  assert.throws(() => requireProjection('bogus'), TypeError)
})

test('orthographicCameraParameters：由透视相机推导视锥 / near/far / up / zoom', () => {
  const perspective = makePerspective()
  const params = orthographicCameraParameters({
    perspectiveCamera: perspective,
    target: TARGET,
    aspect: 2,
  })
  // 距离 = |[13,-10,9] - [3,0,2]|，height = 2*d*tan(22.5°)。
  const distance = distanceOf(perspective, TARGET)
  const height = 2 * distance * Math.tan((FOV * Math.PI) / 360)
  assert.ok(Math.abs(params.top - params.bottom - height) < 1e-9)
  assert.ok(Math.abs(params.right - params.left - height * 2) < 1e-9)
  assert.equal(params.near, 0.1)
  assert.equal(params.far, 500)
  assert.equal(params.zoom, 1)
  assert.deepEqual(params.up, { x: 0, y: 0, z: 1 })
  assert.deepEqual(params.position, { x: 13, y: -10, z: 9 })
})

test('projectionView：persp→ortho 距离不变，ortho→persp 距离按高度回算', () => {
  const perspective = makePerspective()
  const ortho = makeOrthographic()

  const toOrtho = projectionView('orthographic', perspective, TARGET, perspective)
  assert.ok(Math.abs(toOrtho.distance - distanceOf(perspective, TARGET)) < 1e-12)
  assert.equal(toOrtho.frustumHeight, 2 * toOrtho.distance * Math.tan((FOV * Math.PI) / 360))
  assert.deepEqual(toOrtho.target, TARGET)
  assert.ok(dot(directionOf(perspective, TARGET), toOrtho.direction) > 0.9999999)

  // 正交可见高度 = (top - bottom) / zoom。
  ortho.top = 50
  ortho.bottom = -50
  ortho.zoom = 1
  const toPerspective = projectionView('perspective', ortho, TARGET, perspective)
  const expectedDistance = 100 / 2 / Math.tan((FOV * Math.PI) / 360)
  assert.ok(Math.abs(toPerspective.distance - expectedDistance) < 1e-9)
  assert.ok(
    Math.abs(toPerspective.position.x - (TARGET.x + toPerspective.direction.x * expectedDistance)) <
      1e-9,
  )
})

test('applyProjection（legacy）：切到轴测后类型/方向/target 保持，requestRender 被调用', () => {
  const perspective = makePerspective()
  const ortho = makeOrthographic()
  const target = { ...TARGET }
  const beforeDirection = directionOf(perspective, target)
  const beforeDistance = distanceOf(perspective, target)
  let renders = 0

  const result = applyProjection({
    mode: 'orthographic',
    camera: perspective,
    perspectiveCamera: perspective,
    orthographicCamera: ortho,
    target,
    aspect: 800 / 600,
    requestRender: () => {
      renders += 1
    },
  })

  assert.equal(result.changed, true)
  assert.equal(result.camera, ortho, '切换后应返回轴测相机')
  assert.ok(ortho.updates >= 1, '必须刷新投影矩阵')
  assert.equal(renders, 1, '切换后要请求一帧')
  assert.deepEqual(target, TARGET, 'target 不被改写')
  assert.ok(dot(beforeDirection, directionOf(ortho, target)) > 0.9999999, '方向保持')
  assert.ok(Math.abs(distanceOf(ortho, target) - beforeDistance) < 1e-9, 'persp→ortho 距离不变')
  // 视锥高度按透视口径推导。
  const height = 2 * beforeDistance * Math.tan((FOV * Math.PI) / 360)
  assert.ok(Math.abs(ortho.top - ortho.bottom - height) < 1e-9)
  assert.ok(Math.abs(ortho.right - ortho.left - height * (800 / 600)) < 1e-9)
  assert.equal(ortho.zoom, 1)

  // 再切回透视：距离按 (frustumHeight/2)/tan(fov/2) 回算。
  const visibleHeight = Math.abs(ortho.top - ortho.bottom)
  const back = applyProjection({
    mode: 'perspective',
    camera: ortho,
    perspectiveCamera: perspective,
    orthographicCamera: ortho,
    target,
    aspect: 800 / 600,
    requestRender: () => {
      renders += 1
    },
  })
  assert.equal(back.changed, true)
  assert.equal(back.camera, perspective)
  assert.equal(renders, 2)
  assert.ok(dot(beforeDirection, directionOf(perspective, target)) > 0.9999999, '切回方向保持')
  const expectedDistance = visibleHeight / 2 / Math.tan((FOV * Math.PI) / 360)
  assert.ok(Math.abs(distanceOf(perspective, target) - expectedDistance) < 1e-9)
  assert.equal(perspective.zoom, 1)
})

test('applyProjection：同模式幂等（不换相机、不改位置），但仍请求一帧', () => {
  const perspective = makePerspective()
  const position = { ...perspective.position }
  let renders = 0
  const result = applyProjection({
    mode: 'perspective',
    camera: perspective,
    perspectiveCamera: perspective,
    target: TARGET,
    requestRender: () => {
      renders += 1
    },
  })
  assert.equal(result.changed, false)
  assert.equal(result.camera, perspective)
  assert.deepEqual(perspective.position, position)
  assert.equal(renders, 1)
})

test('applyProjection：非法模式 / 缺少轴测相机都抛 TypeError', () => {
  const perspective = makePerspective()
  assert.throws(
    () =>
      applyProjection({
        mode: 'axonometric',
        camera: perspective,
        perspectiveCamera: perspective,
        target: TARGET,
      }),
    TypeError,
  )
  assert.throws(
    () =>
      applyProjection({
        mode: 'orthographic',
        camera: perspective,
        perspectiveCamera: perspective,
        orthographicCamera: null,
        target: TARGET,
      }),
    TypeError,
  )
})

test('projectionLabelKey：稳定词条 key（标题 / toast / 快捷键共用）', () => {
  assert.equal(projectionLabelKey('perspective'), 'struct.view.projection.perspective')
  assert.equal(projectionLabelKey('orthographic'), 'struct.view.projection.orthographic')
  assert.equal(projectionLabelKey(null), 'struct.view.projection.perspective')
})
