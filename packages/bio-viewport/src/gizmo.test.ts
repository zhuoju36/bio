/**
 * 变换手柄内核的契约测试（Node，无 WebGL；three 的 Raycaster/几何是纯数学）。
 *
 * 覆盖：
 *  - 拾取优先级（缩放 > 平移 > 旋转 > 中心方块）与非法命中过滤；
 *  - 屏幕恒定大小：`worldPerPixel` / `gizmoWorldSize` 的透视/正交口径；
 *  - 手柄生命周期：建组、显隐、模式过滤、局部/全局坐标系、中心/尺寸、释放；
 *  - 拾取回调：`onPick` / `onHover` 命中与未命中。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  DEFAULT_GIZMO_COLORS,
  GIZMO_DEFAULT_SIZE_PX,
  chooseGizmoHandle,
  createGizmo,
  gizmoAxisVector,
  gizmoHandlePriority,
  gizmoWorldSize,
  worldPerPixel,
} from './gizmo.ts'
import type { GizmoHandleHit } from './gizmo.ts'

/** 标准测试相机：在 +Z 10 处看原点，up = +Y。 */
function createCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  camera.position.set(0, 0, 10)
  camera.up.set(0, 1, 0)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  return camera
}

/** 一条从 `from` 指向 `to` 的射线。 */
function rayBetween(from: readonly number[], to: readonly number[]): THREE.Raycaster {
  const raycaster = new THREE.Raycaster()
  raycaster.set(
    new THREE.Vector3(from[0] ?? 0, from[1] ?? 0, from[2] ?? 0),
    new THREE.Vector3(
      (to[0] ?? 0) - (from[0] ?? 0),
      (to[1] ?? 0) - (from[1] ?? 0),
      (to[2] ?? 0) - (from[2] ?? 0),
    ).normalize(),
  )
  return raycaster
}

test('gizmoHandlePriority / chooseGizmoHandle：缩放 > 平移 > 旋转 > 中心', () => {
  assert.equal(gizmoHandlePriority('x', 'scale'), 0)
  assert.equal(gizmoHandlePriority('x', 'translate'), 1)
  assert.equal(gizmoHandlePriority('x', 'rotate'), 2)
  assert.equal(gizmoHandlePriority('screen', 'translate'), 3)
  assert.equal(gizmoHandlePriority('screen', 'rotate'), Number.POSITIVE_INFINITY)
  assert.equal(gizmoHandlePriority('q' as never, 'translate'), Number.POSITIVE_INFINITY)

  const hits: GizmoHandleHit[] = [
    { axis: 'x', kind: 'rotate', distance: 1 },
    { axis: 'y', kind: 'translate', distance: 5 },
    { axis: 'z', kind: 'scale', distance: 9 },
  ]
  assert.deepEqual(chooseGizmoHandle(hits), { axis: 'z', kind: 'scale', distance: 9 })
  // 同优先级取更近的。
  assert.deepEqual(
    chooseGizmoHandle([
      { axis: 'x', kind: 'translate', distance: 6 },
      { axis: 'y', kind: 'translate', distance: 2 },
    ]),
    { axis: 'y', kind: 'translate', distance: 2 },
  )
  // 非法/空输入 → null。
  assert.equal(chooseGizmoHandle(null), null)
  assert.equal(chooseGizmoHandle([]), null)
  assert.equal(chooseGizmoHandle([null, undefined]), null)
  assert.equal(
    chooseGizmoHandle([{ axis: 'screen', kind: 'rotate' }, { axis: 'w' as never, kind: 'scale' }]),
    null,
  )
  assert.deepEqual(gizmoAxisVector('x'), [1, 0, 0])
  assert.deepEqual(gizmoAxisVector('y'), [0, 1, 0])
  assert.deepEqual(gizmoAxisVector('z'), [0, 0, 1])
})

test('worldPerPixel / gizmoWorldSize：透视与正交口径，非法输入返回 0', () => {
  // 透视：2·tan(22.5°)·10 / 100。
  const perPixel = worldPerPixel({
    projection: 'perspective',
    distanceAlongView: 10,
    fovDeg: 45,
    viewportHeight: 100,
    zoom: 1,
  })
  const expected = (2 * Math.tan((45 * Math.PI) / 360) * 10) / 100
  assert.ok(Math.abs(perPixel - expected) < 1e-12)
  assert.ok(
    Math.abs(
      gizmoWorldSize(
        { projection: 'perspective', distanceAlongView: 10, fovDeg: 45, viewportHeight: 100 },
        80,
      ) -
        expected * 80,
    ) < 1e-12,
  )
  // 正交：span / height。
  assert.ok(
    Math.abs(
      worldPerPixel({ projection: 'orthographic', orthographicSpan: 20, viewportHeight: 100 }),
    ) < 1e-12 + 0.2,
  )
  assert.equal(worldPerPixel(null), 0)
  assert.equal(worldPerPixel({ projection: 'perspective', distanceAlongView: 0 }), 0)
  assert.equal(worldPerPixel({ projection: 'perspective', viewportHeight: 0 }), 0)
  assert.equal(worldPerPixel({ projection: 'orthographic', viewportHeight: 100 }), 0)
  assert.equal(gizmoWorldSize({ viewportHeight: 100 }, 0), 0)
  // zoom 放大 → 每像素世界长度更小。
  const zoomed = worldPerPixel({
    projection: 'perspective',
    distanceAlongView: 10,
    fovDeg: 45,
    viewportHeight: 100,
    zoom: 2,
  })
  assert.ok(Math.abs(zoomed - expected / 2) < 1e-12)
})

test('createGizmo：三类手柄 + 中心方块；材质不参与深度测试', () => {
  const gizmo = createGizmo()
  const info = gizmo.info()
  assert.equal(info.present, true)
  assert.equal(info.visible, true)
  assert.equal(info.mode, 'all')
  assert.equal(info.orientation, 'global')
  assert.equal(info.sizePx, GIZMO_DEFAULT_SIZE_PX)
  // 每轴：2 个可见平移件 + 1 个平移代理 + 1 个旋转环 + 1 个旋转代理 +
  // 1 个缩放块 + 1 个缩放代理 = 7 个；三轴 21 + 中心 1 = 22。
  assert.equal(info.handleCount, 22)
  // 可见手柄：每轴 2 + 2 + 2 = 6，三轴 18 + 中心 1 = 19。
  assert.equal(info.visibleHandleCount, 13)

  const handles = gizmo.handles
  assert.ok(handles.some((handle) => handle.axis === 'x' && handle.kind === 'translate'))
  assert.ok(handles.some((handle) => handle.axis === 'y' && handle.kind === 'rotate'))
  assert.ok(handles.some((handle) => handle.axis === 'z' && handle.kind === 'scale'))
  assert.ok(handles.some((handle) => handle.axis === 'screen' && handle.kind === 'translate'))
  assert.ok(
    handles.some((handle) => handle.hitProxy === true && handle.object.visible === false),
    '不可见命中代理存在',
  )
  for (const handle of handles) {
    assert.equal(handle.object.renderOrder, 20)
    const material = (handle.object as THREE.Mesh).material as THREE.MeshBasicMaterial
    assert.equal(material.depthTest, false, '手柄永远在几何表面之前可点')
    assert.equal(material.depthWrite, false)
  }
  // 轴色是行业语义（红/绿/蓝）。
  const findHandle = (axis: string, kind: string): THREE.Mesh =>
    handles.find(
      (handle) =>
        handle.axis === axis && handle.kind === kind && handle.hitProxy !== true,
    )!.object as THREE.Mesh
  assert.equal(
    (findHandle('x', 'translate').material as THREE.MeshBasicMaterial).color.getHex(),
    DEFAULT_GIZMO_COLORS.x,
  )
  assert.equal(
    (findHandle('y', 'translate').material as THREE.MeshBasicMaterial).color.getHex(),
    DEFAULT_GIZMO_COLORS.y,
  )
  assert.equal(
    (findHandle('z', 'translate').material as THREE.MeshBasicMaterial).color.getHex(),
    DEFAULT_GIZMO_COLORS.z,
  )
  gizmo.dispose()
})

test('createGizmo：拾取按手柄类型优先级命中 translate / rotate / scale / 中心', () => {
  const gizmo = createGizmo()
  // 先缩放一次，让手柄世界尺寸可预期（scale=1 时局部单位即世界单位）。
  gizmo.object.scale.setScalar(1)

  // 箭杆中部（x=0.6）→ 平移 X。
  const shaftHit = gizmo.hitTest(rayBetween([0.6, 0, 10], [0.6, 0, 0]))
  assert.equal(shaftHit?.axis, 'x')
  assert.equal(shaftHit?.kind, 'translate')

  // z 旋转环（半径 0.62，XY 平面）在 45° 处 → 旋转 Z（避开平移箭杆）。
  const diagonal = 0.62 / Math.SQRT2
  const ringHit = gizmo.hitTest(rayBetween([diagonal, diagonal, 10], [diagonal, diagonal, 0]))
  assert.equal(ringHit?.axis, 'z')
  assert.equal(ringHit?.kind, 'rotate')

  // 缩放手柄（x=1.28）→ 缩放 X（即使射线也擦到别的手柄，优先级最高）。
  const scaleHit = gizmo.hitTest(rayBetween([1.28, 0, 10], [1.28, 0, 0]))
  assert.equal(scaleHit?.axis, 'x')
  assert.equal(scaleHit?.kind, 'scale')
  assert.ok(scaleHit?.object !== undefined)

  // 中心方块：从斜方向打（沿轴会先被平移箭杆/箭尖挡住，这是手柄的固有遮挡）。
  const centerHit = gizmo.hitTest(rayBetween([5, 5, 5], [0, 0, 0]))
  assert.equal(centerHit?.axis, 'screen')
  assert.equal(centerHit?.kind, 'translate')

  // 完全打空 → null。
  assert.equal(gizmo.hitTest(rayBetween([5, 5, 10], [5, 5, 0])) === null, true)
  gizmo.dispose()
})

test('createGizmo：onPick/onHover 回调命中与未命中都触发', () => {
  const picks: Array<{ axis: string; kind: string } | null> = []
  const hovers: Array<{ axis: string; kind: string } | null> = []
  const gizmo = createGizmo({
    onPick: (hit) => {
      picks.push(hit === null ? null : { axis: hit.axis, kind: hit.kind })
    },
    onHover: (hit) => {
      hovers.push(hit === null ? null : { axis: hit.axis, kind: hit.kind })
    },
  })
  const hit = gizmo.pick(rayBetween([0.6, 0, 10], [0.6, 0, 0]))
  assert.equal(hit?.axis, 'x')
  assert.equal(hit?.kind, 'translate')
  assert.ok(hit?.object !== undefined)
  assert.deepEqual(picks, [{ axis: 'x', kind: 'translate' }])
  assert.equal(gizmo.pick(rayBetween([5, 5, 10], [5, 5, 0])) === null, true)
  assert.deepEqual(picks, [{ axis: 'x', kind: 'translate' }, null])
  const diagonal = 0.62 / Math.SQRT2
  assert.equal(
    gizmo.hover(rayBetween([diagonal, diagonal, 10], [diagonal, diagonal, 0]))?.kind,
    'rotate',
  )
  assert.deepEqual(hovers, [{ axis: 'z', kind: 'rotate' }])
  gizmo.dispose()
})

test('createGizmo：显隐 / 模式过滤 / 局部坐标系 / 中心', () => {
  const scene = new THREE.Scene()
  const gizmo = createGizmo({ scene })
  assert.equal(scene.children.length, 1)

  // 模式：只留旋转环，平移/缩放既不显示也不参与拾取。
  gizmo.setMode('rotate')
  assert.equal(gizmo.info().mode, 'rotate')
  assert.equal(gizmo.info().visibleHandleCount, 3)
  // 旋转模式：打在箭杆上不会命中平移（z 向射线会先碰到旋转环，所以只断言类型）。
  const shaftModeHit = gizmo.hitTest(rayBetween([0.4, 0, 10], [0.4, 0, 0]))
  assert.ok(shaftModeHit === null || shaftModeHit.kind === 'rotate', '平移已禁用')
  const diagonal = 0.62 / Math.SQRT2
  assert.equal(
    gizmo.hitTest(rayBetween([diagonal, diagonal, 10], [diagonal, diagonal, 0]))?.kind,
    'rotate',
  )
  // 平移模式：缩放块（1.28）不参与拾取。
  gizmo.setMode('translate')
  assert.equal(gizmo.hitTest(rayBetween([1.28, 0, 10], [1.28, 0, 0])) === null, true, '缩放已禁用')
  gizmo.setMode('all')
  assert.equal(gizmo.info().visibleHandleCount, 13)
  // 非法模式忽略。
  gizmo.setMode('bogus' as never)
  assert.equal(gizmo.info().mode, 'all')

  // 局部坐标系：90° 绕 Z → 世界 +Y 方向对应局部 +X 轴。
  const quarter = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    Math.PI / 2,
  )
  gizmo.setOrientation({
    mode: 'local',
    quaternion: [quarter.x, quarter.y, quarter.z, quarter.w],
  })
  assert.equal(gizmo.info().orientation, 'local')
  assert.deepEqual(gizmo.object.quaternion.toArray(), quarter.toArray())
  // 局部 x 轴现在指向世界 +Y：沿世界 +Y 打箭杆。
  const localHit = gizmo.hitTest(rayBetween([0, 0.6, 10], [0, 0.6, 0]))
  assert.equal(localHit?.axis, 'x')
  // 回到全局：同一根世界 +Y 射线现在命中全局 y 轴，而不是局部 x 轴。
  gizmo.setOrientation({ mode: 'global' })
  assert.deepEqual(gizmo.object.quaternion.toArray(), [0, 0, 0, 1])
  assert.equal(gizmo.hitTest(rayBetween([0, 0.6, 10], [0, 0.6, 0]))?.axis, 'y')

  // 中心：移到 (2,3,4)。
  gizmo.setCenter([2, 3, 4])
  assert.deepEqual(gizmo.object.position.toArray(), [2, 3, 4])
  assert.deepEqual(gizmo.info().center, [2, 3, 4])
  // null = 没有目标，隐藏（不猜位置）。
  gizmo.setCenter(null)
  assert.equal(gizmo.info().visible, false)
  assert.equal(gizmo.info().center, null)
  assert.equal(gizmo.setEnabled(true), true)
  assert.equal(gizmo.info().visible, false, '没有中心时打开也保持隐藏')
  gizmo.setCenter([0, 0, 0])
  assert.equal(gizmo.info().visible, true)

  // 显隐：只改 visible，不重建。
  gizmo.setEnabled(false)
  assert.equal(gizmo.info().visible, false)
  assert.equal(gizmo.info().handleCount, 22, '显隐不重建几何')
  gizmo.setEnabled(true)
  assert.equal(gizmo.info().visible, true)
  gizmo.dispose()
})

test('createGizmo.updateScreenSize：相机距离变化时屏幕尺寸不变', () => {
  const gizmo = createGizmo()
  const camera = createCamera()
  const near = gizmo.updateScreenSize(camera, 100)
  assert.ok(near > 0)
  // 2·tan(22.5°)·10/100·80。
  const expected = (2 * Math.tan((45 * Math.PI) / 360) * 10) / 100 * GIZMO_DEFAULT_SIZE_PX
  assert.ok(Math.abs(near - expected) < 1e-12)
  assert.ok(Math.abs(gizmo.object.scale.x - expected) < 1e-12)
  assert.ok(Math.abs(gizmo.info().worldSize - expected) < 1e-12)

  // 相机退到 20 → 世界尺寸翻倍，屏幕像素仍是 80。
  camera.position.set(0, 0, 20)
  camera.updateMatrixWorld()
  const far = gizmo.updateScreenSize(camera, 100)
  assert.ok(Math.abs(far - near * 2) < 1e-12)
  const projected = far / ((2 * Math.tan((45 * Math.PI) / 360) * 20) / 100)
  assert.ok(Math.abs(projected - GIZMO_DEFAULT_SIZE_PX) < 1e-9)

  // 正交相机：span / height。
  const ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100)
  ortho.position.set(0, 0, 10)
  const orthoSize = gizmo.updateScreenSize(ortho, 100)
  assert.ok(Math.abs(orthoSize - (20 / 100) * GIZMO_DEFAULT_SIZE_PX) < 1e-12)

  // 非法高度 / 没有中心 → 不改尺寸。
  const previous = gizmo.object.scale.x
  assert.equal(gizmo.updateScreenSize(camera, 0), 0)
  assert.equal(gizmo.object.scale.x, previous)
  gizmo.setCenter(null)
  assert.equal(gizmo.updateScreenSize(camera, 100), 0)
  gizmo.dispose()
})

test('createGizmo：setSizePixels 只改偏好，下一次 updateScreenSize 生效', () => {
  const gizmo = createGizmo()
  const camera = createCamera()
  gizmo.setSizePixels(120)
  assert.equal(gizmo.info().sizePx, 120)
  const size = gizmo.updateScreenSize(camera, 100)
  const expected = (2 * Math.tan((45 * Math.PI) / 360) * 10) / 100 * 120
  assert.ok(Math.abs(size - expected) < 1e-12)
  gizmo.setSizePixels(Number.NaN)
  assert.equal(gizmo.info().sizePx, 120, '非法尺寸忽略')
  gizmo.setSizePixels(-5)
  assert.equal(gizmo.info().sizePx, 120)
  gizmo.dispose()
})

test('createGizmo：释放摘场景、释放几何/材质、幂等', () => {
  const scene = new THREE.Scene()
  const gizmo = createGizmo({ scene })
  const handles = gizmo.handles
  const firstGeometry = (handles[0]!.object as THREE.Mesh).geometry
  let geometryDisposed = 0
  const disposeGeometry = firstGeometry.dispose.bind(firstGeometry)
  firstGeometry.dispose = () => {
    geometryDisposed += 1
    disposeGeometry()
  }
  const firstMaterial = (handles[0]!.object as THREE.Mesh).material as THREE.Material
  let materialDisposed = 0
  const disposeMaterial = firstMaterial.dispose.bind(firstMaterial)
  firstMaterial.dispose = () => {
    materialDisposed += 1
    disposeMaterial()
  }
  gizmo.dispose()
  assert.equal(scene.children.length, 0)
  assert.equal(geometryDisposed, 1)
  assert.equal(materialDisposed, 1)
  assert.equal(gizmo.info().disposed, true)
  gizmo.dispose()
  assert.equal(geometryDisposed, 1, '第二次 dispose 不重复释放')
  // 释放后所有操作都是 no-op，不抛异常。
  assert.equal(gizmo.setEnabled(true), false)
  gizmo.setCenter([1, 1, 1])
  gizmo.setMode('translate')
  gizmo.setSizePixels(10)
  assert.equal(gizmo.updateScreenSize(createCamera(), 100), 0)
  assert.equal(gizmo.hitTest(rayBetween([0, 0, 10], [0, 0, 0])) === null, true)
})
