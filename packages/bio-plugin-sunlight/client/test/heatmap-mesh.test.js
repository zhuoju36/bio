/**
 * 云图 mesh 模式（`analysis/heatmap-provider.js` 的顶点着色副本网格）测试（M3）。
 *
 * 用真实 three（不需要 WebGL）+ 假 ownership，钉住 M3 的验收点：
 *
 *  - 默认模式就是 `mesh`：8 顶点立方体建出 `THREE.Mesh`（顶点着色），不再是
 *    "8 个点看不出面"；
 *  - 顶点色 = 该顶点分钟数的色阶（0 → 蓝、窗口时长 → 红，端点可断言）；
 *  - 顶点数 / 三角形数 / 颜色范围进 `stats()`；
 *  - 克隆几何**不修改**快照数组（M0 只读契约）；
 *  - 采样不足（只有一个顶点有采样值）时按最近采样点填充，且 `stats().fillNote`
 *    如实写口径；
 *  - `dispose()` / `clear()` 后 ownership 归零、场景无残留；
 *  - 顶点超限自动退回 `points` 并写明原因。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  SUNLIGHT_HEATMAP_MESH_NAME,
  SUNLIGHT_HEATMAP_POINTS_NAME,
  createSunlightHeatmapProvider,
} from '../analysis/heatmap-provider.js'
import { SUNLIGHT_MESH_FILL_NOTE } from '../analysis/vertex-colors.js'

function createFakeOwnership() {
  const owned = new Set()
  return {
    get size() {
      return owned.size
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
      for (const resource of owned) resource?.dispose?.()
      owned.clear()
    },
  }
}

/** 8 顶点立方体（边长 2，原点角在 [-1,-1,-1]），12 个三角形。 */
function cubeMesh() {
  const positions = new Float32Array([
    -1, -1, -1,
    1, -1, -1,
    1, 1, -1,
    -1, 1, -1,
    -1, -1, 1,
    1, -1, 1,
    1, 1, 1,
    -1, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, // 底
    4, 6, 5, 4, 7, 6, // 顶
    0, 4, 5, 0, 5, 1, // 前
    1, 5, 6, 1, 6, 2, // 右
    2, 6, 7, 2, 7, 3, // 后
    3, 7, 4, 3, 4, 0, // 左
  ])
  return { bodyId: 'block-1', positions, indices }
}

function buildProvider(meshResult, options = {}) {
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const provider = createSunlightHeatmapProvider(options)
  provider.build({ scene, units: { length: 'm' }, ownership, requestRender: () => {} })
  provider.setResult(meshResult)
  return { scene, ownership, provider }
}

/** 8 个顶点都有采样值：第 0 个 0 分钟、第 1 个满窗口、其余居中。 */
function fullResult() {
  const mesh = cubeMesh()
  return {
    meshes: [mesh],
    positions: mesh.positions, // 采样点就是顶点（M2 vertexSamples 的最简情形）
    minutes: new Float32Array([0, 480, 240, 120, 360, 300, 60, 420]),
    windowMinutes: 480,
  }
}

test('mesh 模式：默认建顶点着色 THREE.Mesh，顶点/三角形/颜色范围可断言', () => {
  const { scene, provider } = buildProvider(fullResult())
  const stats = provider.stats()
  assert.equal(stats.mode, 'mesh')
  assert.equal(stats.requestedMode, 'mesh')
  assert.equal(stats.vertexCount, 8)
  assert.equal(stats.triangleCount, 12)
  assert.equal(stats.pointCount, 0)
  assert.equal(stats.fallbackReason, null)
  assert.equal(stats.ratioMin, 0)
  assert.equal(stats.ratioMax, 1)
  assert.equal(stats.fillNote, null, '全部顶点都有采样值时不需要填充说明')

  const object = scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME)
  assert.ok(object instanceof THREE.Mesh)
  assert.equal(object.isMesh, true)
  assert.equal(object.geometry.getAttribute('position').count, 8)
  assert.equal(object.geometry.getAttribute('color').count, 8)
  assert.equal(object.geometry.getIndex().count, 36)
  assert.equal(object.material.vertexColors, true)
  assert.equal(object.material.type, 'MeshBasicMaterial')
  assert.equal(object.material.side, THREE.DoubleSide)
  assert.equal(scene.getObjectByName(SUNLIGHT_HEATMAP_POINTS_NAME), undefined)

  // 颜色端点：0 分钟 → 纯蓝；窗口时长 480 分钟 → 纯红。
  const colors = object.geometry.getAttribute('color').array
  assert.deepEqual(Array.from(colors.slice(0, 3)), [0, 0, 1])
  assert.deepEqual(Array.from(colors.slice(3, 6)), [1, 0, 0])
  // 中间值不是端点色（240 min = 0.5 → 绿 rgb(0,217,51)）。
  assert.deepEqual(
    Array.from(colors.slice(6, 9)).map((value) => Math.round(value * 255)),
    [0, 217, 51],
  )
})

test('克隆几何不修改快照：positions/indices 原数组逐字节不变，且是不同 buffer', () => {
  const mesh = cubeMesh()
  const positionsBefore = Array.from(mesh.positions)
  const indicesBefore = Array.from(mesh.indices)
  const { scene } = buildProvider({
    meshes: [mesh],
    positions: new Float32Array(mesh.positions),
    minutes: new Float32Array([0, 1, 2, 3, 4, 5, 6, 7]),
    windowMinutes: 480,
  })
  const object = scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME)
  const positionAttribute = object.geometry.getAttribute('position')
  assert.notEqual(positionAttribute.array, mesh.positions, '必须是克隆出来的新数组')
  assert.deepEqual(Array.from(mesh.positions), positionsBefore)
  assert.deepEqual(Array.from(mesh.indices), indicesBefore)
  assert.deepEqual(Array.from(positionAttribute.array), positionsBefore)
})

test('采样不足：按最近采样点填充，stats 写明填充口径', () => {
  const mesh = cubeMesh()
  // 只给一个采样点（立方体一角，0 分钟）：其余 7 个顶点都靠最近邻填充。
  const { provider, scene } = buildProvider({
    meshes: [mesh],
    positions: new Float32Array([-1, -1, -1]),
    minutes: new Float32Array([0]),
    windowMinutes: 480,
  })
  const stats = provider.stats()
  assert.equal(stats.mode, 'mesh')
  assert.equal(stats.vertexCount, 8)
  assert.equal(stats.ratioMin, 0)
  assert.equal(stats.ratioMax, 0, '所有填充值都来自唯一的 0 分钟采样点')
  assert.equal(stats.fillNote, SUNLIGHT_MESH_FILL_NOTE)
  const object = scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME)
  const colors = object.geometry.getAttribute('color').array
  for (let index = 0; index < 8; index += 1) {
    assert.deepEqual(Array.from(colors.slice(index * 3, index * 3 + 3)), [0, 0, 1])
  }
})

test('顶点超限：自动退回 points 并写明 fallbackReason=vertex-limit', () => {
  const { provider, scene } = buildProvider(fullResult(), { maxVertices: 4 })
  const stats = provider.stats()
  assert.equal(stats.mode, 'points')
  assert.equal(stats.vertexCount, 0)
  assert.equal(stats.pointCount, 8, '点云仍画出 8 个采样点')
  assert.equal(stats.fallbackReason, 'vertex-limit')
  assert.ok(scene.getObjectByName(SUNLIGHT_HEATMAP_POINTS_NAME) instanceof THREE.Points)
  assert.equal(scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME), undefined)
})

test('没有网格快照：退回 points 并说明 no-mesh-snapshot；显式 points 模式同理', () => {
  const noSnapshot = buildProvider({
    positions: new Float32Array([0, 0, 0, 1, 0, 0]),
    minutes: new Float32Array([0, 240]),
    windowMinutes: 480,
  })
  assert.equal(noSnapshot.provider.stats().mode, 'points')
  assert.equal(noSnapshot.provider.stats().fallbackReason, 'no-mesh-snapshot')

  const explicit = buildProvider(fullResult(), { mode: 'points' })
  assert.equal(explicit.provider.stats().mode, 'points')
  assert.equal(explicit.provider.stats().fallbackReason, 'configured')
})

test('dispose/clear 释放几何与材质：ownership 归零、场景无残留', () => {
  const { provider, ownership, scene } = buildProvider(fullResult())
  assert.equal(ownership.size, 2, 'geometry + material 各登记一次')
  const geometry = scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME).geometry
  const material = scene.getObjectByName(SUNLIGHT_HEATMAP_MESH_NAME).material
  let geometryDisposed = false
  let materialDisposed = false
  geometry.addEventListener('dispose', () => {
    geometryDisposed = true
  })
  material.addEventListener('dispose', () => {
    materialDisposed = true
  })

  provider.clear()
  assert.equal(ownership.size, 0)
  assert.equal(provider.stats().mode, null)
  assert.equal(scene.children.length, 0)
  assert.equal(geometryDisposed, true)
  assert.equal(materialDisposed, true)

  // 再来一轮后 dispose，仍然干净（幂等）。
  provider.setResult(fullResult())
  assert.equal(ownership.size, 2)
  provider.dispose()
  assert.equal(ownership.size, 0)
  assert.equal(scene.children.length, 0)
  assert.equal(provider.stats().disposed, true)
})
