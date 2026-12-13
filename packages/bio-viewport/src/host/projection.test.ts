/**
 * 投影切换（透视 ⇄ 轴测 / 正交）的契约测试（Node，无 WebGL / 无 DOM）。
 *
 * 两层：
 *
 *  1. **纯换算**（`camera-projection.ts`）：fov 45°、distance 100 →
 *     height ≈ 82.8427；往返误差 < 1e-9；aspect 2 → left/right ±height、
 *     top/bottom ±height/2。数值口径写死在断言里，防止以后"顺手"改公式。
 *  2. **宿主集成**：沿用 `viewport-host.test.ts` 的假 renderer / 假 controls /
 *     手动帧调度，证明 `setProjection('orthographic')` 后
 *     `host.camera.isOrthographicCamera === true`、方向 / target / 距离保持；
 *     切回透视后类型、方向与回算距离都正确；重复设置幂等、非法值抛 TypeError。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  distanceForFrustumHeight,
  orthographicFrustum,
  projectionFrustumHeight,
} from '../camera-projection.ts'
import { createViewportHost } from './viewport-host.ts'
import type { ViewportHostInternals } from './viewport-host.ts'
import type { CreateViewportHostOptions } from './types.ts'

/* ───────────────────────── 纯换算 ───────────────────────── */

const FOV = 45

test('projectionFrustumHeight：fov=45、distance=100 → 2*100*tan(22.5°)', () => {
  const expected = 2 * 100 * Math.tan((22.5 * Math.PI) / 180)
  assert.ok(Math.abs(expected - 82.84271247461902) < 1e-12)
  assert.ok(Math.abs(projectionFrustumHeight(100, FOV) - expected) < 1e-12)
  // 与距离成正比：distance 翻倍，高度翻倍。
  assert.ok(
    Math.abs(projectionFrustumHeight(200, FOV) - 2 * projectionFrustumHeight(100, FOV)) <
      1e-9,
  )
  // 坏输入不产生 NaN。
  assert.equal(projectionFrustumHeight(0, FOV), 0)
  assert.equal(projectionFrustumHeight(Number.NaN, FOV), 0)
  assert.ok(Number.isFinite(projectionFrustumHeight(10, Number.NaN)))
})

test('projectionFrustumHeight ⇄ distanceForFrustumHeight：往返误差 < 1e-9', () => {
  for (const distance of [0.5, 3, 17.25, 100, 12345]) {
    for (const fov of [1, 30, 45, 75, 120, 179]) {
      const height = projectionFrustumHeight(distance, fov)
      const roundTrip = distanceForFrustumHeight(height, fov)
      assert.ok(
        Math.abs(roundTrip - distance) < 1e-9,
        `distance=${distance} fov=${fov} 往返=${roundTrip}`,
      )
    }
  }
  assert.equal(distanceForFrustumHeight(0, FOV), 0)
})

test('orthographicFrustum：height=100、aspect=2 → left/right ±100、top/bottom ±50', () => {
  const frustum = orthographicFrustum(100, 2)
  assert.deepEqual(frustum, {
    left: -100,
    right: 100,
    top: 50,
    bottom: -50,
  })
  // aspect=1：左右 ±50，上下 ±50（垂直高度 100）。
  assert.deepEqual(orthographicFrustum(100, 1), {
    left: -50,
    right: 50,
    top: 50,
    bottom: -50,
  })
  // 垂直高度就是 top - bottom，不随 aspect 变。
  for (const aspect of [0.5, 1, 1.3333, 2, 4]) {
    const next = orthographicFrustum(64, aspect)
    assert.ok(Math.abs(next.top - next.bottom - 64) < 1e-12)
    assert.ok(Math.abs(next.right - next.left - 64 * aspect) < 1e-9)
  }
  // 坏输入按 1 兜底，不把 NaN 写进相机。
  const fallback = orthographicFrustum(Number.NaN, Number.NaN)
  assert.deepEqual(fallback, { left: -0.5, right: 0.5, top: 0.5, bottom: -0.5 })
})

/* ───────────────────────── 宿主集成 ───────────────────────── */

interface FakeContainer {
  clientWidth: number
  clientHeight: number
  appendChild(element: unknown): void
}

interface FakeCanvas {
  tabIndex: number
  style: { cssText: string }
  remove(): void
}

interface FakeRenderer {
  domElement: FakeCanvas
  readonly calls: { setSize: number; render: number; lastCamera: unknown }
  setPixelRatio(value: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  render(scene: unknown, camera: unknown): void
  dispose(): void
  forceContextLoss(): void
}

interface FakeControls {
  object: unknown
  target: THREE.Vector3
  enableDamping: boolean
  screenSpacePanning: boolean
  zoomSpeed: number
  rotateSpeed: number
  panSpeed: number
  minDistance: number
  maxDistance: number
  update(): boolean
  addEventListener(name: string, listener: () => void): void
  removeEventListener(name: string, listener: () => void): void
  dispose(): void
}

function makeRenderer(): FakeRenderer {
  const canvas: FakeCanvas = {
    tabIndex: -1,
    style: { cssText: '' },
    remove() {},
  }
  const calls: FakeRenderer['calls'] = { setSize: 0, render: 0, lastCamera: null }
  return {
    domElement: canvas,
    calls,
    setPixelRatio() {},
    setSize() {
      calls.setSize += 1
    },
    render(_scene, camera) {
      calls.render += 1
      calls.lastCamera = camera
    },
    dispose() {},
    forceContextLoss() {},
  }
}

function makeControls(camera: THREE.PerspectiveCamera): FakeControls {
  return {
    object: camera,
    target: new THREE.Vector3(),
    enableDamping: true,
    screenSpacePanning: false,
    zoomSpeed: 1,
    rotateSpeed: 1,
    panSpeed: 1,
    minDistance: 0,
    maxDistance: Infinity,
    update() {
      return false
    },
    addEventListener() {},
    removeEventListener() {},
    dispose() {},
  }
}

interface Harness {
  readonly host: ReturnType<typeof createViewportHost>
  readonly renderer: FakeRenderer
  readonly controls: FakeControls
  readonly container: FakeContainer
  readonly runFrame: () => boolean
}

function harness(overrides: Partial<CreateViewportHostOptions> = {}): Harness {
  const container: FakeContainer = {
    clientWidth: 800,
    clientHeight: 600,
    appendChild() {},
  }
  const renderer = makeRenderer()
  const controlsRef: { current: FakeControls | null } = { current: null }
  const frames = new Map<number, () => void>()
  let nextFrameId = 1

  const internals: ViewportHostInternals = {
    createRenderer: () => renderer,
    createControls: (camera) => {
      const controls = makeControls(camera)
      controlsRef.current = controls
      return controls
    },
    now: () => 0,
    requestFrame: (callback) => {
      const id = nextFrameId
      nextFrameId += 1
      frames.set(id, callback)
      return id
    },
    cancelFrame: (handle) => {
      frames.delete(handle)
    },
    devicePixelRatio: () => 2,
    observeResize: () => () => {},
  }

  const host = createViewportHost(
    {
      container,
      units: { length: 'm' },
      cameraOptions: { fov: 45, near: 0.1, far: 500, position: [13, -10, 9], up: [0, 0, 1] },
      controlsOptions: { target: [3, 0, 2], enableDamping: false },
      ...overrides,
    },
    internals,
  )
  const controls = controlsRef.current
  assert.ok(controls !== null, 'controls 应已创建')
  return {
    host,
    renderer,
    controls,
    container,
    runFrame: () => {
      const first = frames.entries().next()
      if (first.done === true) return false
      const [id, callback] = first.value
      frames.delete(id)
      callback()
      return true
    },
  }
}

function directionOf(camera: THREE.Camera, target: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3().subVectors(camera.position, target).normalize()
}

function assertSameDirection(
  before: THREE.Vector3,
  after: THREE.Vector3,
  label: string,
): void {
  const dot = before.dot(after)
  assert.ok(dot > 0.9999999, `${label}：方向点积 ${dot}`)
}

test('宿主：初始为透视，camera 指向透视相机', () => {
  const view = harness()
  assert.equal(view.host.projection, 'perspective')
  assert.ok(view.host.camera instanceof THREE.PerspectiveCamera)
  assert.equal(view.host.camera.fov, 45)
  assert.deepEqual(view.host.controls.target.toArray(), [3, 0, 2])
  assert.equal(view.controls.object, view.host.camera)
})

test('宿主：persp → ortho 保持方向 / target / 距离，controls.object 跟随', () => {
  const view = harness()
  const before = view.host.camera
  const target = view.host.controls.target.clone()
  const beforeDirection = directionOf(before, target)
  const beforeDistance = before.position.distanceTo(target)
  assert.ok(beforeDistance > 0)

  view.host.setProjection('orthographic')
  const after = view.host.camera
  assert.ok(after instanceof THREE.OrthographicCamera, '切换后应是正交相机')
  assert.equal(view.host.projection, 'orthographic')
  assert.equal(view.controls.object, after, 'controls.object 必须指向新相机')
  assert.deepEqual(view.host.controls.target.toArray(), target.toArray(), 'target 不变')
  assert.equal(after.position.distanceTo(target), beforeDistance, 'persp→ortho 距离不变')
  assertSameDirection(beforeDirection, directionOf(after, target), '方向保持')

  // 正交视锥：垂直高度 = 2*distance*tan(fov/2)，左右按 aspect。
  const expectedHeight = projectionFrustumHeight(beforeDistance, 45)
  assert.ok(Math.abs(after.top - after.bottom - expectedHeight) < 1e-9)
  const aspect = 800 / 600
  assert.ok(Math.abs(after.right - after.left - expectedHeight * aspect) < 1e-9)
  assert.equal(after.zoom, 1)
  assert.deepEqual(after.up.toArray(), [0, 0, 1])

  // 渲染读的是 activeCamera（不是旧的透视相机）。
  view.host.requestRender()
  assert.equal(view.runFrame(), true)
  assert.equal(view.renderer.calls.lastCamera, after)
})

test('宿主：ortho → persp 保持方向 / target，距离按 frustumHeight 回算', () => {
  const view = harness()
  const originalTarget = view.host.controls.target.clone()
  view.host.setProjection('orthographic')
  const ortho = view.host.camera
  assert.ok(ortho instanceof THREE.OrthographicCamera)
  const visibleHeight = Math.abs(ortho.top - ortho.bottom)
  const beforeDirection = directionOf(ortho, originalTarget)

  view.host.setProjection('perspective')
  const perspective = view.host.camera
  assert.ok(perspective instanceof THREE.PerspectiveCamera)
  assert.equal(view.host.projection, 'perspective')
  assert.equal(view.controls.object, perspective)
  assert.deepEqual(view.host.controls.target.toArray(), originalTarget.toArray())
  assertSameDirection(
    beforeDirection,
    directionOf(perspective, originalTarget),
    '切回透视方向保持',
  )
  const expectedDistance = distanceForFrustumHeight(visibleHeight, perspective.fov)
  assert.ok(
    Math.abs(perspective.position.distanceTo(originalTarget) - expectedDistance) < 1e-9,
    `距离回算：实际 ${perspective.position.distanceTo(originalTarget)}，期望 ${expectedDistance}`,
  )
  assert.equal(perspective.zoom, 1)
})

test('宿主：重复设置同模式幂等（相机对象与位置都不变）', () => {
  const view = harness()
  view.host.setProjection('orthographic')
  const ortho = view.host.camera
  assert.ok(ortho instanceof THREE.OrthographicCamera)
  const position = ortho.position.clone()
  const frustum = { left: ortho.left, right: ortho.right, top: ortho.top, bottom: ortho.bottom }

  view.host.setProjection('orthographic')
  assert.equal(view.host.camera, ortho, '同模式不换相机对象')
  assert.deepEqual(ortho.position.toArray(), position.toArray())
  assert.deepEqual(
    { left: ortho.left, right: ortho.right, top: ortho.top, bottom: ortho.bottom },
    frustum,
  )
})

test('宿主：toggleProjection 往返，非法 mode 抛 TypeError 且不改变状态', () => {
  const view = harness()
  assert.equal(view.host.toggleProjection(), 'orthographic')
  assert.ok(view.host.camera instanceof THREE.OrthographicCamera)
  assert.equal(view.host.toggleProjection(), 'perspective')
  assert.ok(view.host.camera instanceof THREE.PerspectiveCamera)

  assert.throws(
    () => view.host.setProjection('axonometric' as never),
    (error: unknown) => error instanceof TypeError,
  )
  assert.equal(view.host.projection, 'perspective', '非法值不改变投影模式')
})

test('宿主：切到正交后 resize 按新 aspect 更新视锥，垂直高度不变', () => {
  const view = harness()
  view.host.setProjection('orthographic')
  const ortho = view.host.camera
  assert.ok(ortho instanceof THREE.OrthographicCamera)
  const height = Math.abs(ortho.top - ortho.bottom)

  // 容器改成竖屏：aspect = 400/800 = 0.5；垂直高度不应被 resize 改掉。
  view.container.clientWidth = 400
  view.container.clientHeight = 800
  view.host.resize()
  assert.equal(Math.abs(ortho.top - ortho.bottom), height)
  assert.ok(Math.abs(ortho.right - ortho.left - height * 0.5) < 1e-9)
})
