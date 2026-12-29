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

test('Picker.firstHitAlongSegment：最近命中、末端容差、且不改动指针射线', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0.5, 0.5)
  const pointerOrigin = picker.ray.origin.clone()
  const pointerDirection = picker.ray.direction.clone()

  const near = boxAt(0, 0, 6, 4)
  const far = boxAt(0, 0, 2, 4)
  // 相机在 z=10，沿 -Z 到原点：先命中 near（盒子前表面 z=8）。
  const hit = picker.firstHitAlongSegment([0, 0, 10], [0, 0, 0], [far, near])
  assert.equal(hit?.object, near, '最近命中优先，与对象传入顺序无关')
  assert.ok(Math.abs((hit?.distance ?? 0) - 2) < 1e-6, '距离是沿 from→to 线段的距离')
  assert.ok(Math.abs((hit?.point?.[2] ?? 0) - 8) < 1e-6, '命中点在盒子朝向相机的一面')

  // 末端容差：终点就在近表面时，落在容差内的命中不算遮挡。
  assert.ok(picker.firstHitAlongSegment([0, 0, 10], [0, 0, 8], [near]))
  assert.equal(
    picker.firstHitAlongSegment([0, 0, 10], [0, 0, 8], [near], { endTolerance: 0.5 }),
    null,
    '距终点 ≤ endTolerance 的命中被排除',
  )

  // 空对象 / 零长度线段 / 对象全部在终点之后都不命中。
  assert.equal(picker.firstHitAlongSegment([0, 0, 10], [0, 0, 0], []), null)
  assert.equal(picker.firstHitAlongSegment([0, 0, 5], [0, 0, 5], [near]), null)
  assert.equal(picker.firstHitAlongSegment([0, 0, 1], [0, 0, 0], [near]), null)

  // 遮挡探测使用独立射线，后续仍能复用同一条指针射线比较距离。
  assert.deepEqual(picker.ray.origin.toArray(), pointerOrigin.toArray())
  assert.deepEqual(picker.ray.direction.toArray(), pointerDirection.toArray())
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

/* ── P 拾取性能：provider AABB 粗筛 ─────────────────────────────── */

/**
 * 偷看内核 `Raycaster` 每次真正收到的对象列表。
 *
 * 不 mock `Picker.intersectObjects`：粗筛就发生在它之前，直接观察
 * `raycaster.intersectObjects` 的参数才能证明"少求交了哪些对象"。
 */
function spyIntersectObjects(picker: Picker): THREE.Object3D[][] {
  const raycaster = (picker as unknown as { raycaster: THREE.Raycaster }).raycaster
  const calls: THREE.Object3D[][] = []
  const original = raycaster.intersectObjects.bind(raycaster)
  raycaster.intersectObjects = (objects, recursive) => {
    calls.push([...objects])
    return original(objects, recursive ?? false)
  }
  return calls
}

/** 射线（相机 z=10 → 原点）正中的盒子。 */
function centeredBox(size = 2): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial())
  mesh.updateMatrixWorld(true)
  return mesh
}

/** 给定世界位置/尺寸的盒子（用 AABB 粗筛测试）。 */
function boxAt(
  x: number,
  y: number,
  z: number,
  size = 2,
): THREE.Mesh {
  const mesh = centeredBox(size)
  mesh.position.set(x, y, z)
  mesh.updateMatrixWorld(true)
  return mesh
}

/** 世界 AABB（与 provider 的 `bounds()` 同口径）。 */
function boundOf(
  mesh: THREE.Mesh,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
) {
  return { object: mesh, min, max }
}

test('pickProviders：有 bounds 时只对射线穿过的 AABB 对象求交', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  const hitMesh = boxAt(0, 0, 0)
  const aside = boxAt(10, 0, 0)
  const behindCamera = boxAt(0, 0, 20)
  const calls = spyIntersectObjects(picker)

  let pickablesCalls = 0
  const provider = {
    id: 'bounded',
    pickables: () => {
      pickablesCalls += 1
      return [hitMesh, aside, behindCamera]
    },
    bounds: () => [
      boundOf(hitMesh, [-1, -1, -1], [1, 1, 1]),
      boundOf(aside, [9, -1, -1], [11, 1, 1]),
      boundOf(behindCamera, [-1, -1, 19], [1, 1, 21]),
    ],
    resolve: () => ({ kind: 'member', id: 1 }),
  }

  const resolved = picker.pickProviders([provider])
  assert.equal(resolved?.providerId, 'bounded')
  assert.equal(pickablesCalls, 0, '有 bounds 时不再枚举 pickables（粗筛自己就带对象）')
  assert.equal(calls.length, 1, '只发起一次求交')
  assert.deepEqual(calls[0], [hitMesh], '只有射线穿过的对象进入 intersectObjects')
})

test('pickProviders：AABB 粗筛不改变"最近命中优先 / resolve null 继续"', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  // 近盒 z∈[1,3]，远盒 z∈[-5,-1]：射线先过近盒。
  const near = boxAt(0, 0, 2)
  const far = boxAt(0, 0, -3)
  const calls = spyIntersectObjects(picker)
  const resolved: string[] = []
  const provider = {
    id: 'layered',
    pickables: () => [near, far],
    bounds: () => [
      boundOf(near, [-1, -1, 1], [1, 1, 3]),
      boundOf(far, [-1, -1, -5], [1, 1, -1]),
    ],
    resolve: (hit: PickHit) => {
      // 近盒是"拾取代理"：不是可选项，继续看下一个命中。
      resolved.push(hit.object === near ? 'near' : 'far')
      return hit.object === near ? null : { kind: 'member', id: 2 }
    },
  }

  const hit = picker.pickProviders([provider])
  // BoxGeometry 是一圈三角形：射线会先后打到近盒的两个面，所以 'near' 出现两次；
  // 关键是顺序仍是沿射线由近到远，而非 provider 声明顺序。
  assert.deepEqual(resolved, ['near', 'near', 'far'], '命中顺序仍是沿射线由近到远')
  assert.deepEqual(hit?.selection, { kind: 'member', id: 2 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [near, far], '两个 AABB 都穿过射线时都进候选，顺序保持 provider 声明')
})

test('pickProviders：无 bounds 的 provider 走旧路径（全量 pickables 求交）', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  const aside = boxAt(10, 0, 0)
  const hitMesh = boxAt(0, 0, 0)
  const calls = spyIntersectObjects(picker)
  const provider = {
    id: 'legacy',
    pickables: () => [aside, hitMesh],
    resolve: () => ({ kind: 'member', id: 7 }),
  }

  assert.deepEqual(picker.pickProviders([provider])?.selection, { kind: 'member', id: 7 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [aside, hitMesh], '没有 bounds 时 pickables 全量、顺序不变')
})

test('pickProviders：bounds 返回空数组时跳过该 provider（不发起求交）', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  const mesh = boxAt(0, 0, 0)
  const calls = spyIntersectObjects(picker)
  const emptyProvider = {
    id: 'empty',
    pickables: () => [mesh],
    bounds: () => [],
    resolve: () => ({ kind: 'member', id: 1 }),
  }
  const hitProvider = {
    id: 'hit',
    pickables: () => [mesh],
    resolve: () => ({ kind: 'member', id: 2 }),
  }

  assert.deepEqual(picker.pickProviders([emptyProvider, hitProvider])?.selection, {
    kind: 'member',
    id: 2,
  })
  assert.equal(calls.length, 1, '空 bounds 不调用 intersectObjects，只有第二个 provider 求交')
  assert.deepEqual(calls[0], [mesh])
  assert.equal(picker.pickProviders([emptyProvider]), null, '只有空 provider 时没有选择')
})

test('pickProviders：provider 顺序优先于命中距离（与旧语义一致）', () => {
  const camera = createCamera()
  const picker = new Picker({ camera, domElement: fakeCanvas() })
  picker.setFromNdc(0, 0)

  const near = boxAt(0, 0, 2)
  const far = boxAt(0, 0, -3)
  const farProvider = {
    id: 'far-first',
    pickables: () => [far],
    bounds: () => [boundOf(far, [-1, -1, -5], [1, 1, -1])],
    resolve: () => ({ kind: 'member', id: 10 }),
  }
  const nearProvider = {
    id: 'near-second',
    pickables: () => [near],
    bounds: () => [boundOf(near, [-1, -1, 1], [1, 1, 3])],
    resolve: () => ({ kind: 'member', id: 11 }),
  }

  assert.equal(
    picker.pickProviders([farProvider, nearProvider])?.providerId,
    'far-first',
    '先注册的 provider 先回答（旧语义：不跨 provider 比距离）',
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
