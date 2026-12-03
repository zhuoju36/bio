/**
 * 拾取内核的**契约测试**（Node，无 WebGL；three 的射线/矩阵是纯数学）。
 *
 * 覆盖 Phase 2 要求的三条入口：
 *  - `point pick`：屏幕空间索引粗筛 + 射线世界距离判定；
 *  - `box pick`：窗口/交叉语义（纯几何在 `box-select.test.ts`）；
 *  - `hover`：与点选同一管线（provider 路径）。
 * 以及 `PickProvider` 契约（`pickables()` / `resolve()`）与 provider 返回
 * `null` 时继续看下一个命中的行为。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import type { PickHit } from './contracts.ts'
import {
  Picker,
  cameraProjectionKey,
  createScreenPointIndex,
  createScreenSegmentIndex,
  nearestScreenPoint,
  nearestScreenSegment,
  pickScreenBox,
} from './picker.ts'
import type { ScreenPickPoint, ScreenPickSegment } from './picker.ts'

/** 200×100 画布 + 45° 相机（aspect=2），看向原点。 */
function createCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 100)
  camera.position.set(0, 0, 10)
  camera.up.set(0, 1, 0)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  return camera
}

const WIDTH = 200
const HEIGHT = 100

/** 真实相机投影：世界点 → 画布 CSS 像素 + NDC z（与视口同一口径）。 */
function projector(camera: THREE.PerspectiveCamera) {
  return (point: readonly number[]): readonly number[] => {
    const projected = new THREE.Vector3(
      point[0] ?? 0,
      point[1] ?? 0,
      point[2] ?? 0,
    ).project(camera)
    return [(projected.x * 0.5 + 0.5) * WIDTH, (-projected.y * 0.5 + 0.5) * HEIGHT, projected.z]
  }
}

function fakeCanvas(width = WIDTH, height = HEIGHT): HTMLElement {
  return {
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  } as unknown as HTMLElement
}

test('cameraProjectionKey：相机/尺寸变了才变，舍入噪声被量化掉', () => {
  const camera = createCamera()
  const key = cameraProjectionKey(camera, WIDTH, HEIGHT)
  assert.equal(key, cameraProjectionKey(camera, WIDTH, HEIGHT), '同一状态稳定')
  assert.notEqual(key, cameraProjectionKey(camera, WIDTH + 1, HEIGHT), '画布尺寸是键的一部分')

  camera.position.set(0, 0, 10 + 1e-9)
  camera.updateMatrixWorld()
  assert.equal(
    cameraProjectionKey(camera, WIDTH, HEIGHT),
    key,
    '1e-9 量级的舍入噪声不触发重建',
  )

  camera.position.set(1, 0, 10)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  assert.notEqual(cameraProjectionKey(camera, WIDTH, HEIGHT), key, '相机真的动了必须变键')
})

test('Picker：NDC / CSS 像素 → 射线；画布非法返回 false', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)
  const ray = picker.ray
  assert.ok(Math.abs(ray.origin.z - 10) < 1e-9, '射线原点是相机位置')
  assert.ok(ray.direction.z < -0.999, '看向 -Z（原点）')

  // 画布中心 = NDC(0,0)。
  assert.equal(picker.setFromCssPoint(WIDTH / 2, HEIGHT / 2), true)
  assert.ok(picker.ray.direction.z < -0.999)
  // 画布左上角 = NDC(-1, 1)：射线朝左上。
  assert.equal(picker.setFromClient(0, 0), true)
  assert.ok(picker.ray.direction.x < 0 && picker.ray.direction.y > 0)

  const zero = new Picker({ camera, domElement: fakeCanvas(0, 0) })
  assert.equal(zero.setFromCssPoint(10, 10), false, '零尺寸画布不拾取')
  const bare = new Picker({ camera })
  assert.equal(bare.setFromCssPoint(10, 10), false, '没有画布元素时走不了像素入口')
})

test('Picker：点到射线 / 线段到射线的世界距离', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)
  assert.equal(picker.rayDistanceSqToPoint([0, 0, 0]), 0)
  assert.ok(Math.abs(picker.rayDistanceSqToPoint([0, 2, 0]) - 4) < 1e-9)
  assert.equal(picker.rayDistanceSqToSegment([-1, 0, 0], [1, 0, 0]), 0, '线段穿过射线')
  assert.ok(picker.rayDistanceSqToSegment([2, 0, 0], [3, 0, 0]) > 3.9, '线段在射线侧面')
  // 最近点输出：落在射线上 / 落在线段上。
  const onRay = new THREE.Vector3()
  const onSegment = new THREE.Vector3()
  picker.rayDistanceSqToSegment([-1, 1, 0], [1, 1, 0], onRay, onSegment)
  assert.ok(Math.abs(onRay.y) < 1e-9, '射线上的最近点在 y=0（射线本身）')
  assert.ok(Math.abs(onSegment.y - 1) < 1e-9, '线段上的最近点在 y=1（线段本身）')
  assert.ok(Math.abs(onRay.z) < 1e-9, '射线上的最近点在 z=0（与线段同一高度）')
})

test('nearestScreenPoint：粗筛 + 世界距离阈值 + 沿射线最近 + 可选性过滤', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)
  const project = projector(camera)
  const points: ScreenPickPoint<number>[] = [
    { id: 1, point: [0, 0, 0] },
    { id: 2, point: [1.6, 0, 0] },
    { id: 3, point: [0, 0, -5] },
  ]
  // 粗筛半径给足，最终判定交给世界阈值（0.5 m）。
  const index = createScreenPointIndex(points, project)
  const hit = nearestScreenPoint(index, [WIDTH / 2, HEIGHT / 2], {
    radiusPx: 400,
    ray: picker.ray,
    threshold: 0.5,
  })
  assert.equal(hit?.id, 1, '阈值内最近的是 id=1（id=2 偏 1.6 m 超阈值）')
  assert.equal(hit?.rayDistance, 10)

  // 阈值放宽后，id=2 也在阈值内，但仍按沿射线距离取近的：id=1。
  const wide = nearestScreenPoint(index, [WIDTH / 2, HEIGHT / 2], {
    radiusPx: 400,
    ray: picker.ray,
    threshold: 2,
  })
  assert.equal(wide?.id, 1)
  // 隐藏过滤：把 id=1 过滤掉后应当落到 id=2。
  const filtered = nearestScreenPoint(index, [WIDTH / 2, HEIGHT / 2], {
    radiusPx: 400,
    ray: picker.ray,
    threshold: 2,
    isSelectable: (id) => id !== 1,
  })
  assert.equal(filtered?.id, 2, '被过滤的候选不会命中')
  // 空索引 → null。
  assert.equal(
    nearestScreenPoint(null, [0, 0], { radiusPx: 10, ray: picker.ray, threshold: 1 }),
    null,
  )
})

test('nearestScreenSegment：线段命中、阈值、可选性过滤', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)
  const project = projector(camera)
  const segments: ScreenPickSegment<number>[] = [
    { id: 10, from: [-1, 0, 0], to: [1, 0, 0] },
    { id: 11, from: [-1, 3, 0], to: [1, 3, 0] },
  ]
  const index = createScreenSegmentIndex(segments, project)
  const hit = nearestScreenSegment(index, [WIDTH / 2, HEIGHT / 2], {
    radiusPx: 400,
    ray: picker.ray,
    threshold: 0.5,
  })
  assert.equal(hit?.id, 10)
  assert.ok(hit !== null && Math.abs(hit.rayDistance - 10) < 1e-9)
  const filtered = nearestScreenSegment(index, [WIDTH / 2, HEIGHT / 2], {
    radiusPx: 400,
    ray: picker.ray,
    threshold: 5,
    isSelectable: (id) => id !== 10,
  })
  assert.equal(filtered?.id, 11, '过滤掉遮住射线的线段后命中后面的线段')
  assert.equal(
    nearestScreenSegment(null, [0, 0], { radiusPx: 10, ray: picker.ray, threshold: 1 }),
    null,
  )
})

test('Picker.nearestObject / pickProviders：provider 提供 pickables 与 resolve', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshBasicMaterial(),
  )
  mesh.updateMatrixWorld(true)
  assert.equal(picker.nearestObject([mesh], false) !== null, true, '射线命中盒子')
  assert.equal(picker.nearestObject([], false), null)

  const hits: PickHit[] = []
  const provider = {
    id: 'struct',
    pickables: () => [mesh],
    resolve: (hit: PickHit) => {
      hits.push(hit)
      return { kind: 'member', id: 7 }
    },
  }
  const resolved = picker.pickProviders([provider])
  assert.equal(resolved?.providerId, 'struct')
  assert.deepEqual(resolved?.selection, { kind: 'member', id: 7 })
  assert.equal(hits.length, 1)
  assert.ok(Math.abs((hits[0]?.point?.[2] ?? 0) - 1) < 1e-6, '命中点在盒子近表面 z=1')
  assert.ok((hits[0]?.distance ?? 0) > 0)
  // Phase 2 扩展：Mesh 命中要把三角面索引带给 provider（CAD 面号解析用）。
  assert.equal(
    Number.isInteger(hits[0]?.faceIndex),
    true,
    'Mesh 命中带 faceIndex（CAD 子对象拾取）',
  )
  assert.ok((hits[0]?.faceIndex ?? -1) >= 0, 'faceIndex 非负')

  // provider 返回 null：这个命中不算，继续下一个 provider。
  const nullProvider = {
    id: 'proxy',
    pickables: () => [mesh],
    resolve: () => null,
  }
  assert.deepEqual(picker.pickProviders([nullProvider, provider])?.selection, {
    kind: 'member',
    id: 7,
  })
  assert.equal(picker.pickProviders([nullProvider]), null, '全部 resolve 为 null 时没有选择')
  // hover 与点选同一管线。
  assert.deepEqual(picker.hoverProviders([provider])?.selection, { kind: 'member', id: 7 })
})

test('pickScreenBox：窗口/交叉 + 统一过滤（拾取内核入口）', () => {
  const actors = {
    nodes: [
      { id: 1, point: [50, 50] },
      { id: 2, point: [150, 50] },
    ],
    segments: [
      { id: 10, a: [10, 10], b: [90, 90] },
      { id: 11, a: [50, 50], b: [150, 50] },
    ],
  }
  const box = { left: 0, top: 0, right: 100, bottom: 100 }
  assert.deepEqual(pickScreenBox(actors, box, 'window'), { points: [1], segments: [10] })
  assert.deepEqual(pickScreenBox(actors, box, 'crossing'), {
    points: [1],
    segments: [10, 11],
  })
  assert.deepEqual(
    pickScreenBox(actors, box, 'crossing', (id, role) =>
      role === 'segment' ? id !== 11 : id !== 1,
    ),
    { points: [], segments: [10] },
    '过滤回调按 role 区分结点/线段',
  )
})

test('Picker.dispose：释放画布引用后像素入口安全返回 false', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  assert.equal(picker.setFromCssPoint(10, 10), true)
  picker.dispose()
  assert.equal(picker.canvas, null)
  assert.equal(picker.setFromCssPoint(10, 10), false)
  picker.setCanvas(fakeCanvas())
  assert.equal(picker.setFromCssPoint(10, 10), true, '可以重新挂画布')
})
