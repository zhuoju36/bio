/**
 * 相机预设内核的契约测试（Node，无 WebGL；three 的矩阵/包围盒是纯数学）。
 *
 * 覆盖：
 *  - 数字预设（1/2/3）与方向名的归一化；
 *  - 预设数据：方向/up 的语义（俯视必须换 up）、单位化、up 不平行；
 *  - `cameraPresetPose` / `fitCameraPose` 的纯数学（目标=球心、距离=fitDistance、
 *    near/far/距离限制）；
 *  - `applyCameraPreset` / `applyCameraFit` 的宿主适配（瞬移/过渡/重绘/空盒失败）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  CAMERA_PRESETS,
  CAMERA_PRESET_BY_INDEX,
  CAMERA_PRESET_DISTANCE_FACTOR,
  applyCameraFit,
  applyCameraPreset,
  cameraPresetDirection,
  cameraPresetPose,
  cameraPresetUp,
  fitCameraPose,
  fitDistance,
  normalizeCameraPreset,
} from './camera-presets.ts'
import type { CameraRig } from './camera-presets.ts'

/** 2×2×2 包围盒（中心原点，包围球半径 √3）。 */
function unitBox(): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
}

/** 60×40×30 的偏心盒（校准球心/半径不是原点/1）。 */
function offsetBox(): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(10, 20, 30), new THREE.Vector3(70, 60, 60))
}

interface RigOptions {
  fov?: number
  aspect?: number
  target?: THREE.Vector3
}

interface RigRecord {
  readonly rig: CameraRig
  readonly camera: THREE.PerspectiveCamera
  readonly target: THREE.Vector3
  readonly calls: {
    flyTo: Array<{ position: readonly number[]; target: readonly number[]; duration: number }>
    updateControls: number
    requestRender: number
  }
  readonly controls: { minDistance: number; maxDistance: number }
}

/** 真实透视相机 + 纯数据替身 target/flyTo/controls。 */
function createRig(options: RigOptions = {}): RigRecord {
  const camera = new THREE.PerspectiveCamera(options.fov ?? 45, options.aspect ?? 1, 0.1, 500)
  camera.position.set(0, 0, 10)
  camera.up.set(0, 1, 0)
  const target = options.target?.clone() ?? new THREE.Vector3(0, 0, 0)
  const calls = {
    flyTo: [] as RigRecord['calls']['flyTo'],
    updateControls: 0,
    requestRender: 0,
  }
  const controls = { minDistance: 0, maxDistance: 0 }
  const rig: CameraRig = {
    camera,
    target,
    controls,
    flyTo: (position, flightTarget, duration) => {
      calls.flyTo.push({ position: [...position], target: [...flightTarget], duration })
    },
    updateControls: () => {
      calls.updateControls += 1
    },
    requestRender: () => {
      calls.requestRender += 1
    },
  }
  return { rig, camera, target, calls, controls }
}

test('normalizeCameraPreset：数字 1/2/3 与方向名；未知值 null', () => {
  assert.equal(normalizeCameraPreset(1), 'perspective')
  assert.equal(normalizeCameraPreset(2), 'elevation')
  assert.equal(normalizeCameraPreset(3), 'plan')
  assert.equal(normalizeCameraPreset(0), null)
  assert.equal(normalizeCameraPreset(4), null)
  assert.equal(normalizeCameraPreset(1.5), null)
  assert.equal(normalizeCameraPreset(' plan '), 'plan')
  assert.equal(normalizeCameraPreset('ISO'), 'iso')
  assert.equal(normalizeCameraPreset('top'), 'top')
  assert.equal(normalizeCameraPreset('nope'), null)
  assert.equal(normalizeCameraPreset(null), null)
  assert.equal(normalizeCameraPreset(undefined), null)
  assert.deepEqual(CAMERA_PRESET_BY_INDEX, { 1: 'perspective', 2: 'elevation', 3: 'plan' })
})

test('预设数据：方向/ up 语义正确且不会让 lookAt 退化', () => {
  // 结构视口历史口径：透视 = 西南等轴、立面 = 沿 +Y 看 XZ、平面 = 正上方。
  assert.deepEqual(CAMERA_PRESETS.perspective.direction, [0.75, -0.85, 0.6])
  assert.deepEqual(CAMERA_PRESETS.elevation.direction, [0, -1, 0])
  assert.deepEqual(CAMERA_PRESETS.plan.direction, [0, 0, 1])
  // 俯视 up 必须是 +Y，否则 up 与视线平行，three 会给出任意横滚。
  assert.deepEqual(cameraPresetUp('plan'), [0, 1, 0])
  assert.deepEqual(cameraPresetUp('perspective'), [0, 0, 1])

  for (const preset of Object.values(CAMERA_PRESETS)) {
    const direction = new THREE.Vector3(...cameraPresetDirection(preset)).normalize()
    const up = new THREE.Vector3(...cameraPresetUp(preset)).normalize()
    assert.ok(
      Math.abs(direction.dot(up)) < 0.999,
      `${preset.name} 的视线与 up 不能平行（会退化）`,
    )
    const length = Math.hypot(...preset.direction)
    assert.ok(length > 0.5, `${preset.name} 的方向不能是零向量`)
    // 距离系数保持结构视口 1.25 的口径（不是 fit 的 1.2）。
    assert.equal(preset.distanceFactor, CAMERA_PRESET_DISTANCE_FACTOR)
  }
  // 六个方向两两相反。
  assert.deepEqual(CAMERA_PRESETS.front.direction, [0, -1, 0])
  assert.deepEqual(CAMERA_PRESETS.back.direction, [0, 1, 0])
  assert.deepEqual(CAMERA_PRESETS.left.direction, [-1, 0, 0])
  assert.deepEqual(CAMERA_PRESETS.right.direction, [1, 0, 0])
  assert.deepEqual(CAMERA_PRESETS.top.direction, [0, 0, 1])
  assert.deepEqual(CAMERA_PRESETS.bottom.direction, [0, 0, -1])
  // 非法入参不产生 NaN 方向。
  assert.deepEqual(cameraPresetDirection({ ...CAMERA_PRESETS.plan, direction: [0, 0, 0] }), [
    0.75, -0.85, 0.6,
  ])
})

test('cameraPresetPose：目标=球心，距离=fitDistance×1.25，near/far 与旧口径一致', () => {
  const box = unitBox()
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  const pose = cameraPresetPose(box, 'perspective', { fov: 45, aspect: 16 / 9 })
  assert.ok(pose !== null)
  if (pose === null) return
  assert.deepEqual(pose.target, [0, 0, 0], '目标必须是包围球心')
  const radius = Math.max(sphere.radius, 0.5)
  assert.ok(Math.abs(pose.radius - radius) < 1e-12)
  const expectedDistance = fitDistance(radius, 45, 16 / 9, 1.25)
  assert.ok(Math.abs(pose.distance - expectedDistance) < 1e-12)
  assert.ok(Math.abs(pose.near - Math.max(0.02, radius * 0.01)) < 1e-12)
  assert.ok(Math.abs(pose.far - Math.max(400, radius * 200)) < 1e-12)
  // 相机位置 = 球心 + 单位方向 × 距离。
  const direction = new THREE.Vector3(...CAMERA_PRESETS.perspective.direction).normalize()
  const expected = direction.multiplyScalar(expectedDistance)
  assert.ok(Math.abs(pose.position[0] - expected.x) < 1e-12)
  assert.ok(Math.abs(pose.position[1] - expected.y) < 1e-12)
  assert.ok(Math.abs(pose.position[2] - expected.z) < 1e-12)
  // 偏心盒：目标是盒中心而不是原点。
  const offset = cameraPresetPose(offsetBox(), 'plan', { fov: 45, aspect: 1 })
  assert.ok(offset !== null)
  if (offset !== null) {
    assert.deepEqual(offset.target, [40, 40, 45])
    assert.deepEqual(offset.up, [0, 1, 0])
  }
  // 空盒/非法盒返回 null。
  assert.equal(cameraPresetPose(new THREE.Box3(), 'plan', { fov: 45, aspect: 1 }), null)
  assert.equal(cameraPresetPose(null, 'plan', { fov: 45, aspect: 1 }), null)
})

test('fitCameraPose：1.2 外扩 / 控制器距离限制 / 方向覆盖与兜底', () => {
  const box = unitBox()
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  const radius = Math.max(sphere.radius, 0.5)
  const pose = fitCameraPose(box, { fov: 45, aspect: 1 })
  assert.ok(pose !== null)
  if (pose === null) return
  assert.deepEqual(pose.target, [0, 0, 0])
  assert.ok(Math.abs(pose.distance - fitDistance(radius, 45, 1, 1.2)) < 1e-12)
  assert.ok(Math.abs(pose.minDistance - radius * 0.15) < 1e-12)
  assert.ok(Math.abs(pose.maxDistance - radius * 40) < 1e-12)

  const fromDirection = fitCameraPose(box, { fov: 45, aspect: 1 }, { direction: [0, 0, 1] })
  assert.ok(fromDirection !== null)
  if (fromDirection !== null) {
    assert.ok(fromDirection.position[2] > 0, '显式方向决定相机在 +Z')
    assert.ok(Math.abs(fromDirection.position[0]) < 1e-12)
  }
  // currentDirection 兜底；零向量回退到透视方向（不产生 NaN）。
  const current = fitCameraPose(
    box,
    { fov: 45, aspect: 1 },
    { currentDirection: [1, 0, 0] },
  )
  assert.ok(current !== null && current.position[0] > 0)
  const zero = fitCameraPose(box, { fov: 45, aspect: 1 }, { currentDirection: [0, 0, 0] })
  assert.ok(zero !== null)
  if (zero !== null) {
    const fallback = new THREE.Vector3(0.75, -0.85, 0.6).normalize()
    assert.ok(Math.abs(zero.position[0] - fallback.x * zero.distance) < 1e-9)
  }
  assert.equal(fitCameraPose(new THREE.Box3(), { fov: 45, aspect: 1 }), null)
})

test('applyCameraPreset：瞬移写相机/up/near/far，过渡走 flyTo，空盒失败不动相机', () => {
  const { rig, camera, target, calls } = createRig()
  const before = camera.position.clone()
  assert.equal(applyCameraPreset(rig, 'plan', new THREE.Box3(), { animate: false }), false)
  assert.deepEqual(camera.position.toArray(), before.toArray(), '空盒不能动相机')

  assert.equal(
    applyCameraPreset(rig, 'plan', unitBox(), { animate: false }),
    true,
  )
  assert.deepEqual(camera.up.toArray(), [0, 1, 0])
  assert.ok(camera.position.z > 0, '俯视相机在 +Z')
  assert.ok(Math.abs(target.z) < 1e-12, '目标回到盒心')
  const radius = unitBox().getBoundingSphere(new THREE.Sphere()).radius
  assert.ok(Math.abs(camera.near - Math.max(0.02, radius * 0.01)) < 1e-12)
  assert.ok(Math.abs(camera.far - Math.max(400, radius * 200)) < 1e-12)
  assert.equal(calls.updateControls, 1, '瞬移后同步控制器')
  assert.equal(calls.requestRender, 1, '瞬移后请求一帧')
  assert.equal(calls.flyTo.length, 0)

  // 过渡路径：把结果交给 flyTo，200ms 默认。
  const animated = createRig()
  assert.equal(applyCameraPreset(animated.rig, 2, unitBox()), true)
  assert.equal(animated.calls.flyTo.length, 1)
  assert.equal(animated.calls.flyTo[0]?.duration, 200)
  assert.deepEqual(animated.camera.up.toArray(), [0, 0, 1], '立面 up 是 +Z')
  assert.ok(animated.calls.flyTo[0]?.position[1]! < 0, '立面相机在 -Y')
})

test('applyCameraFit：写控制器距离限制；瞬移/过渡两条路径一致', () => {
  const { rig, target, calls, controls } = createRig({ target: new THREE.Vector3(5, 5, 5) })
  assert.equal(applyCameraFit(rig, new THREE.Box3(), { animate: false }), false)
  assert.equal(controls.minDistance, 0, '空盒不写限制')

  assert.equal(
    applyCameraFit(rig, unitBox(), {
      animate: false,
      minDistanceFactor: 0.15,
      maxDistanceFactor: 40,
    }),
    true,
  )
  const radius = Math.max(unitBox().getBoundingSphere(new THREE.Sphere()).radius, 0.5)
  assert.ok(Math.abs(controls.minDistance - radius * 0.15) < 1e-12)
  assert.ok(Math.abs(controls.maxDistance - radius * 40) < 1e-12)
  assert.ok(Math.abs(target.length()) < 1e-12, '目标移到盒心')
  assert.equal(calls.updateControls, 1)
  assert.equal(calls.flyTo.length, 0)

  const animated = createRig()
  assert.equal(applyCameraFit(animated.rig, unitBox(), { duration: 150 }), true)
  assert.equal(animated.calls.flyTo.length, 1)
  assert.equal(animated.calls.flyTo[0]?.duration, 150)
})

test('fitDistance：由水平/垂直半视场取更远距离；非法输入退化不返回 NaN', () => {
  const fov = (45 * Math.PI) / 180
  const aspect = 16 / 9
  const expected =
    Math.max(1 / Math.sin(fov / 2), 1 / Math.sin(Math.atan(Math.tan(fov / 2) * aspect))) * 1.15
  assert.ok(Math.abs(fitDistance(1, 45, aspect, 1.15) - expected) < 1e-12)
  assert.ok(Number.isFinite(fitDistance(Number.NaN, Number.NaN, Number.NaN)))
  // 垂直视场更紧时（窄画布）距离随 aspect 增大。
  assert.ok(fitDistance(1, 45, 0.5) > fitDistance(1, 45, 4))
})
