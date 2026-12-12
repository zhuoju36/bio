/**
 * 日照场景 provider（`scene-provider.js`）的语义测试。
 *
 * 用**真实 three**（不需要 WebGL：只建对象/几何，不渲染）+ 自建的假 scene 上下文，
 * 钉住 M1 的三条硬要求：
 *
 *  1. `build()` 后场景里真的有 `DirectionalLight` 且 `castShadow === true`、
 *     有太阳轨迹 `LineSegments` 与太阳位置 `Mesh`；
 *  2. 阴影相机由 **M0 快照的包围盒**决定（不是写死的默认值）——模型变化经
 *     `onSceneMeshChange` 后相机跟着变；
 *  3. 改时刻 → 光的位置/方向变化且 `requestRender()` 被调用；`dispose()` 摘干净
 *     所有对象与订阅，不泄漏几何/材质。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  SUN_PATH_GROUP_NAME,
  SUN_PATH_STEP_MINUTES,
  SUNLIGHT_GROUP_NAME,
  SUNLIGHT_LIGHT_NAME,
  SUNLIGHT_PATH_LINE_NAME,
  SUNLIGHT_SCENE_PROVIDER_ID,
  SUNLIGHT_SUN_MESH_NAME,
  SUNLIGHT_TARGET_NAME,
  createSunlightSceneProvider,
  fallbackRadiusForUnit,
  sceneMeshBounds,
} from '../scene-provider.js'
import { createViewerState } from '../viewer-state.js'

/** 与宿主 `createProviderOwnership()` 同语义的最小替身（记录释放次数）。 */
function createFakeOwnership() {
  const owned = new Set()
  let disposed = false
  return {
    get size() {
      return owned.size
    },
    get disposed() {
      return disposed
    },
    add(resource) {
      owned.add(resource)
      return resource
    },
    release(resource) {
      if (!owned.has(resource)) return false
      owned.delete(resource)
      resource?.dispose?.()
      return true
    },
    has(resource) {
      return owned.has(resource)
    },
    dispose() {
      disposed = true
      for (const resource of owned) resource?.dispose?.()
      owned.clear()
    },
  }
}

/** 假视口服务：只实现 provider 用到的两个方法。 */
function createFakeViewport(initialSnapshot) {
  let snapshot = initialSnapshot
  const listeners = new Set()
  return {
    setSnapshot(next) {
      snapshot = next
      for (const listener of [...listeners]) listener({ revision: 1, kinds: ['geometry'] })
    },
    get listenerCount() {
      return listeners.size
    },
    sceneMesh() {
      return snapshot
    },
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** 一条轴对齐包围盒的"网格"（positions 只需要顶点坐标，provider 不做拓扑）。 */
function boxSnapshot(min, max, overrides = {}) {
  return {
    revision: 1,
    lengthUnit: 'mm',
    meshes: [
      {
        bodyId: 'box-1',
        positions: new Float32Array([min[0], min[1], min[2], max[0], max[1], max[2]]),
        indices: new Uint32Array([0, 1, 0]),
      },
    ],
    ...overrides,
  }
}

function buildProvider({ snapshot = null, state = createViewerState(), units = { length: 'mm' } } = {}) {
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const viewport = createFakeViewport(snapshot)
  let renders = 0
  const provider = createSunlightSceneProvider({ state, viewport })
  provider.build({ scene, units, ownership, requestRender: () => (renders += 1) })
  return {
    scene,
    ownership,
    viewport,
    state,
    provider,
    renderCount: () => renders,
    group: () => scene.getObjectByName(SUNLIGHT_GROUP_NAME),
    light: () => scene.getObjectByName(SUNLIGHT_LIGHT_NAME),
    target: () => scene.getObjectByName(SUNLIGHT_TARGET_NAME),
    pathGroup: () => scene.getObjectByName(SUN_PATH_GROUP_NAME),
    pathLine: () => scene.getObjectByName(SUNLIGHT_PATH_LINE_NAME),
    sunMesh: () => scene.getObjectByName(SUNLIGHT_SUN_MESH_NAME),
  }
}

test('build()：DirectionalLight 开阴影、太阳轨迹 LineSegments、太阳小球 Mesh 都在场景里', () => {
  const fixture = buildProvider({ snapshot: boxSnapshot([0, 0, 0], [2000, 4000, 3000]) })
  const group = fixture.group()
  assert.ok(group !== undefined && group.isGroup, '根组必须在场景里')
  assert.equal(group.name, SUNLIGHT_GROUP_NAME)

  const light = fixture.light()
  assert.ok(light !== undefined && light.isDirectionalLight, '必须有 DirectionalLight')
  assert.equal(light.castShadow, true)
  assert.equal(light.shadow.mapSize.x, 2048)
  // 方向光 target 必须在场景图里，否则 matrixWorld 不更新。
  assert.ok(fixture.target() !== undefined)

  const line = fixture.pathLine()
  assert.ok(line !== undefined && line.isLineSegments, '太阳轨迹必须是 LineSegments')
  assert.equal(line.userData.sampleCount, 1440 / SUN_PATH_STEP_MINUTES + 1)
  assert.equal(line.geometry.getAttribute('position').count, 144 * 2)
  assert.ok(line.geometry.getAttribute('color') !== undefined, '地平线上下用顶点色区分')
  assert.ok(fixture.pathGroup().children.includes(line))

  const sun = fixture.sunMesh()
  assert.ok(sun !== undefined && sun.isMesh, '必须有太阳位置小球')
  assert.ok(fixture.pathGroup().children.includes(sun))

  assert.ok(fixture.renderCount() >= 1, 'build 后应请求一帧')
  assert.equal(fixture.provider.stats().id, SUNLIGHT_SCENE_PROVIDER_ID)
})

test('阴影相机由 M0 快照包围盒决定：中心/半径/正交范围都对得上', () => {
  const bounds = boxSnapshot([0, 0, 0], [2000, 4000, 3000])
  const fixture = buildProvider({ snapshot: bounds })
  const stats = fixture.provider.stats()
  assert.ok(stats.bounds !== null)
  assert.deepEqual(stats.bounds.center, [1000, 2000, 1500])
  const radius = Math.hypot(2000, 4000, 3000) / 2
  assert.ok(Math.abs(stats.bounds.radius - radius) <= 1e-9)
  assert.equal(stats.bounds.lengthUnit, 'mm')
  assert.equal(stats.bounds.vertexCount, 2)

  // 光的目标在包围盒中心，光源在 center + dir·distance。
  const target = fixture.target()
  assert.deepEqual(target.position.toArray(), [1000, 2000, 1500])
  const light = fixture.light()
  const distance = radius * 2.2 + 1
  const offset = light.position.clone().sub(target.position).length()
  assert.ok(Math.abs(offset - distance) <= 1e-6, `光源距离 ${offset} vs ${distance}`)

  const camera = light.shadow.camera
  const extent = radius * 1.15
  assert.ok(Math.abs(camera.left + extent) <= 1e-9)
  assert.ok(Math.abs(camera.right - extent) <= 1e-9)
  assert.ok(Math.abs(camera.top - extent) <= 1e-9)
  assert.ok(Math.abs(camera.bottom + extent) <= 1e-9)
  assert.ok(camera.near > 0, '正交阴影的 near 必须 > 0')
  assert.ok(camera.far > camera.near)
  assert.ok(camera.near <= distance - radius && distance + radius <= camera.far,
    '近/远平面必须把包围球包住')
})

test('没有快照时用保守默认值（按 lengthUnit 取 50 m 等效半径），并注明来源', () => {
  const fixture = buildProvider({ snapshot: null })
  assert.equal(fixture.provider.stats().bounds, null, '没有快照必须如实为 null')
  assert.equal(fixture.provider.stats().radius, fallbackRadiusForUnit('mm'))
  assert.equal(fallbackRadiusForUnit('mm'), 50000)
  assert.equal(fallbackRadiusForUnit('m'), 50)
  assert.equal(fallbackRadiusForUnit('unknown-unit'), 50)
  const light = fixture.light()
  assert.ok(light.shadow.camera.near > 0)
  assert.ok(Number.isFinite(light.shadow.camera.far))
})

test('onSceneMeshChange：模型换成更大的包围盒后阴影相机/目标跟着更新', () => {
  const fixture = buildProvider({ snapshot: boxSnapshot([0, 0, 0], [2000, 4000, 3000]) })
  const before = fixture.light().shadow.camera.right
  const beforeCenter = fixture.target().position.toArray()

  fixture.viewport.setSnapshot(boxSnapshot([-10000, -10000, 10000], [10000, 10000, 20000]))

  const after = fixture.light().shadow.camera.right
  assert.ok(after > before, `阴影范围应变大：${before} → ${after}`)
  assert.notDeepEqual(fixture.target().position.toArray(), beforeCenter)
  assert.deepEqual(fixture.target().position.toArray(), [0, 0, 15000])
  assert.equal(fixture.provider.stats().bounds?.lengthUnit, 'mm')
})

test('改时刻：光的位置/方向变化，requestRender 被调用；夜间光不可见', () => {
  const fixture = buildProvider({ snapshot: boxSnapshot([0, 0, 0], [2000, 4000, 3000]) })
  const light = fixture.light()
  const noon = light.position.toArray()
  const rendersAtBuild = fixture.renderCount()

  fixture.state.set({ minutesOfDay: 9 * 60 })
  const morning = light.position.toArray()
  assert.notDeepEqual(morning, noon, '不同时刻太阳方向不同')
  assert.ok(fixture.renderCount() > rendersAtBuild, '每次状态变化都要 requestRender')

  const morningAltitude = fixture.provider.stats().lastSun.altitude
  assert.ok(morningAltitude > 0 && morningAltitude < 90)

  // 当地 01:00：太阳在地平线以下，方向光不应照亮/投影。
  fixture.state.set({ minutesOfDay: 60 })
  assert.equal(light.visible, false, '夜间方向光必须关闭')
  assert.equal(fixture.sunMesh().visible, false)
})

test('日期变化：太阳轨迹重建（采样点仍 145，方向变了），赤纬跟着变', () => {
  const fixture = buildProvider({ snapshot: null })
  const line = fixture.pathLine()
  const beforeFirst = line.geometry.getAttribute('position').getX(0)
  const beforeDeclination = fixture.provider.stats().lastSun.declination

  fixture.state.set({ month: 6, day: 21 })
  const lineAfter = fixture.pathLine()
  const afterFirst = lineAfter.geometry.getAttribute('position').getX(0)
  assert.notEqual(lineAfter, line, '日期变化应重建 LineSegments（几何换了）')
  assert.notEqual(afterFirst, beforeFirst)
  assert.equal(lineAfter.userData.sampleCount, 145)
  assert.notEqual(fixture.provider.stats().lastSun.declination, beforeDeclination)
  assert.ok(fixture.provider.stats().lastSun.declination > 20, '夏至赤纬应 ≈ +23.44°')
})

test('阴影/轨迹开关：castShadow 跟随状态；轨迹只在有模型时可见', () => {
  const fixture = buildProvider({ snapshot: null })
  const light = fixture.light()
  assert.equal(light.castShadow, true)

  fixture.state.set({ shadowEnabled: false })
  assert.equal(light.castShadow, false)
  fixture.state.set({ shadowEnabled: true })
  assert.equal(light.castShadow, true)

  // 无模型：fallback 半径的轨迹落在默认相机视野外，画出来也看不见——按设计
  // 不显示，并给出原因（真机验收截图里确认过：只有默认网格时看不到轨迹）。
  assert.equal(fixture.pathGroup().visible, false)
  assert.match(String(fixture.provider.stats().pathHiddenReason ?? ''), /还没有模型/)
  fixture.state.set({ pathVisible: true })
  assert.equal(fixture.pathGroup().visible, false, '没有模型时不因开关而显示')

  // 有模型（有包围盒）后，轨迹跟随开关。
  const withModel = buildProvider({ snapshot: boxSnapshot([0, 0, 0], [2000, 4000, 3000]) })
  assert.equal(withModel.pathGroup().visible, true)
  withModel.state.set({ pathVisible: false })
  assert.equal(withModel.pathGroup().visible, false)
  withModel.state.set({ pathVisible: true })
  assert.equal(withModel.pathGroup().visible, true)
})

test('dispose()：摘组、退订状态与快照、释放几何/材质，重复调用安全', () => {
  const fixture = buildProvider({ snapshot: boxSnapshot([0, 0, 0], [2000, 4000, 3000]) })
  assert.equal(fixture.state.listenerCount, 1)
  assert.equal(fixture.viewport.listenerCount, 1)
  assert.ok(fixture.ownership.size > 0, '资源应登记进宿主 ownership')

  const geometryDisposed = []
  const lineGeometry = fixture.pathLine().geometry
  lineGeometry.addEventListener('dispose', () => geometryDisposed.push('path'))
  const sunGeometry = fixture.sunMesh().geometry
  sunGeometry.addEventListener('dispose', () => geometryDisposed.push('sun'))

  fixture.provider.dispose()
  assert.deepEqual(fixture.scene.children, [], '场景里不能留下日照组')
  assert.equal(fixture.state.listenerCount, 0, '状态订阅必须退订')
  assert.equal(fixture.viewport.listenerCount, 0, '快照订阅必须退订')
  assert.equal(fixture.ownership.size, 0, 'provider 自己释放过的资源不能留给宿主再释放一次')
  assert.deepEqual(geometryDisposed.sort(), ['path', 'sun'])

  // 幂等：宿主 removeProvider 与 dispose 都可能再调一次。
  assert.doesNotThrow(() => fixture.provider.dispose())
})

test('sceneMeshBounds：空/非有限坐标返回 null，否则给中心与半径', () => {
  assert.equal(sceneMeshBounds(null), null)
  assert.equal(sceneMeshBounds({}), null)
  assert.equal(sceneMeshBounds({ meshes: [] }), null)
  assert.equal(sceneMeshBounds({ meshes: [{ positions: new Float32Array([]) }] }), null)
  assert.equal(
    sceneMeshBounds({
      meshes: [{ positions: new Float32Array([Number.NaN, 0, 0, 1, 2, 3]) }],
    }).vertexCount,
    1,
    '非有限坐标跳过，只统计有效顶点',
  )
  const bounds = sceneMeshBounds({
    lengthUnit: 'm',
    note: '测试快照',
    meshes: [
      { positions: new Float32Array([1, 2, 3, 3, 6, 9]) },
      { positions: new Float32Array([-1, 0, 0]) },
    ],
  })
  assert.deepEqual(bounds.center, [1, 3, 4.5])
  assert.deepEqual(bounds.size, [4, 6, 9])
  assert.ok(Math.abs(bounds.radius - Math.hypot(4, 6, 9) / 2) <= 1e-12)
  assert.equal(bounds.lengthUnit, 'm')
  assert.equal(bounds.note, '测试快照')
})
