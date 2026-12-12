/**
 * 体块视口叠加层（`mass-overlay.js`，ADR-0066 M1）的测试。
 *
 * 用**真实 three**（只建对象/几何，不渲染 WebGL）+ 假 store / 假视口 / 注入的
 * 定时器，钉住：
 *
 *  1. 标高线数量 = 层数 × 2；轴网线条数 = X 值数量 + Y 值数量；
 *  2. 楼板线来自 M0 切片：立方体 + 2 层表 → 2 层环（`ringCount === 2`）；
 *  3. `sceneMesh` 变化 / 文档语义变化 → 节流重建（连续 5 次变化只重建 1 次）；
 *  4. 空网格 / 无语义 → 清空叠加层并给可读原因；
 *  5. 性能闸值（> 100 个已标注 body）→ 跳过逐层切片、只画标高/轴网；
 *  6. `dispose()` 后组离开场景、订阅退掉、ownership 归零，重复调用安全。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  MASS_FLOOR_GROUP_NAME,
  MASS_FLOOR_LINE_PREFIX,
  MASS_GRID_GROUP_NAME,
  MASS_GRID_X_LINE_NAME,
  MASS_GROUP_NAME,
  MASS_LEVEL_GROUP_NAME,
  MASS_LEVEL_LINE_PREFIX,
  MASS_SCENE_PROVIDER_ID,
  MAX_SLICE_BODY_COUNT,
  OVERLAY_THROTTLE_MS,
  createMassSceneProvider,
} from '../mass-overlay.js'
import { createMassState } from '../mass-state.js'
import { createFloorAreaCache } from '../mass-floor-cache.js'
import { boxMesh } from './mesh-fixtures.js'

/** 与宿主 `createProviderOwnership()` 同语义的最小替身（记录释放次数）。 */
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

/** 假 store：`get()` 返回当前语义，`set()` 通知订阅方。 */
function createFakeStore(initial) {
  let current = initial
  const listeners = new Set()
  return {
    get() {
      return current
    },
    set(next) {
      current = next
      for (const listener of [...listeners]) listener(current)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listenerCount() {
      return listeners.size
    },
  }
}

/** 假视口：快照可变，`setSnapshot` 触发一次变化通知。 */
function createFakeViewport(initialSnapshot) {
  let snapshot = initialSnapshot
  const listeners = new Set()
  return {
    get listenerCount() {
      return listeners.size
    },
    sceneMesh() {
      return snapshot
    },
    setSnapshot(next) {
      snapshot = next
      for (const listener of [...listeners]) listener({ kinds: ['geometry'] })
    },
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** 注入式定时器：手动 `advance()` 触发尾沿回调。 */
function createScheduler() {
  let pending = null
  let nextId = 0
  return {
    get pending() {
      return pending !== null
    },
    setTimeout(handler, ms) {
      nextId += 1
      pending = { handler, ms, id: nextId }
      return nextId
    },
    clearTimeout() {
      pending = null
    },
    advance() {
      const task = pending
      pending = null
      if (task !== null) task.handler()
    },
  }
}

/** 两层、每层 3000 的层表。 */
function twoLevels() {
  return {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
    ],
  }
}

function emptyGrids() {
  return { x: { values: [] }, y: { values: [] }, labels: {} }
}

function documentWith({ levels = twoLevels(), buildings = {}, grids = emptyGrids() } = {}) {
  return { version: 1, levels, buildings, grids }
}

/** 场景快照：[{bodyId, mesh}]（mm，Z-up）。 */
function snapshotOf(entries) {
  return {
    lengthUnit: 'mm',
    meshes: entries.map((entry) => ({
      bodyId: entry.bodyId,
      positions: entry.mesh.positions,
      indices: entry.mesh.indices,
    })),
  }
}

/** 立方体 10m × 10m × 6m。 */
function cubeSnapshot(bodyId = 'body-1') {
  return snapshotOf([{ bodyId, mesh: boxMesh() }])
}

/**
 * 建一个 provider harness。
 *
 * @param {{document?: object|null, snapshot?: object, state?: object}} [options]
 */
function createHarness({
  document = null,
  snapshot = cubeSnapshot(),
  state = createMassState(),
  floorAreas = null,
} = {}) {
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const store = createFakeStore(document)
  const viewport = createFakeViewport(snapshot)
  const scheduler = createScheduler()
  let renders = 0
  const provider = createMassSceneProvider({
    store,
    state,
    viewport,
    floorAreas,
    setTimeout: scheduler.setTimeout,
    clearTimeout: scheduler.clearTimeout,
  })
  provider.build({
    scene,
    units: { length: 'mm' },
    ownership,
    requestRender: () => {
      renders += 1
    },
  })
  return {
    scene,
    ownership,
    store,
    viewport,
    scheduler,
    state,
    provider,
    renderCount: () => renders,
  }
}

function namedObjects(scene, parentName) {
  const parent = scene.getObjectByName(parentName)
  return parent === undefined ? [] : parent.children
}

test('身份与构建：provider id、根组、标高线数量 = 层数 × 2', () => {
  const harness = createHarness({ document: documentWith({ levels: twoLevels() }) })
  try {
    assert.equal(MASS_SCENE_PROVIDER_ID, 'bio-plugin-arch-mass.scene')
    assert.equal(harness.provider.id, MASS_SCENE_PROVIDER_ID)
    const group = harness.scene.getObjectByName(MASS_GROUP_NAME)
    assert.ok(group !== undefined, '根组必须挂进场景')
    assert.ok(harness.scene.getObjectByName(MASS_LEVEL_GROUP_NAME) !== undefined)
    assert.ok(harness.scene.getObjectByName(MASS_GRID_GROUP_NAME) !== undefined)
    assert.ok(harness.scene.getObjectByName(MASS_FLOOR_GROUP_NAME) !== undefined)

    const levelObjects = namedObjects(harness.scene, MASS_LEVEL_GROUP_NAME)
    assert.equal(levelObjects.length, 2, '每层一个 LineSegments 对象')
    for (const line of levelObjects) {
      assert.match(line.name, new RegExp(`^${MASS_LEVEL_LINE_PREFIX}`))
      assert.equal(line.userData.segmentCount, 2, '每层底/顶各一条线')
      assert.equal(line.geometry.getAttribute('position').count, 4, '2 段 × 2 顶点')
    }
    assert.equal(harness.provider.stats().levels.segmentCount, 4, '2 层 × 2 = 4 条标高线')
    assert.ok(harness.renderCount() > 0, '构建后请求重绘')
    assert.ok(harness.ownership.size > 0, '几何/材质登记 ownership')
  } finally {
    harness.provider.dispose()
  }
})

test('轴网：线条数 = X 值数量 + Y 值数量，端点截断到场景 AABB', () => {
  const harness = createHarness({
    document: documentWith({
      grids: { x: { values: [0, 6000, 12000] }, y: { values: [0, 6000] }, labels: {} },
    }),
  })
  try {
    const stats = harness.provider.stats()
    assert.equal(stats.grids.lineCount, 5, 'X 3 + Y 2')
    assert.equal(stats.grids.xCount, 3)
    assert.equal(stats.grids.yCount, 2)

    const xLine = harness.scene.getObjectByName(MASS_GRID_X_LINE_NAME)
    assert.ok(xLine !== undefined)
    assert.equal(xLine.userData.segmentCount, 3)
    // 场景 AABB = 0..10000；X=12000 应被截断到 10000。
    assert.equal(stats.grids.clampedCount, 1, '越界轴线坐标钳到 AABB 边界')
    const positions = xLine.geometry.getAttribute('position')
    let maxX = -Infinity
    for (let index = 0; index < positions.count; index += 1) {
      maxX = Math.max(maxX, positions.getX(index))
    }
    assert.equal(maxX, 10000, '轴线不画到场景包围盒外面')
  } finally {
    harness.provider.dispose()
  }
})

test('楼板线来自 M0 切片：立方体 + 2 层表 → 2 层环', () => {
  const harness = createHarness({
    document: documentWith({
      buildings: { 'body-1': { version: 1, useType: '住宅', enableLevels: true } },
    }),
  })
  try {
    const floorObjects = namedObjects(harness.scene, MASS_FLOOR_GROUP_NAME)
    assert.equal(floorObjects.length, 2, '2 层 → 2 个楼板线对象')
    for (const line of floorObjects) {
      assert.match(line.name, new RegExp(`^${MASS_FLOOR_LINE_PREFIX}body-1:`))
      // 10m × 10m 方形环：立方体每侧面被三角化，环至少 4 段（实测 8 段）。
      assert.ok(line.userData.segmentCount >= 4)
      assert.equal(line.userData.segmentCount % 2, 0)
      assert.equal(line.userData.loopCount, 1)
      assert.equal(line.userData.areaM2, 100, '每层面积 100 m²（M0 切片口径）')
    }
    const stats = harness.provider.stats()
    assert.equal(stats.floors.ringCount, 2)
    assert.equal(stats.floors.slicedBodyCount, 1)
    assert.equal(stats.floors.skippedSlicing, false)
  } finally {
    harness.provider.dispose()
  }
})

test('enableLevels:false 的体块不切片', () => {
  const harness = createHarness({
    document: documentWith({
      buildings: { 'body-1': { version: 1, useType: '架空', enableLevels: false } },
    }),
  })
  try {
    assert.equal(harness.provider.stats().floors.ringCount, 0)
    assert.equal(namedObjects(harness.scene, MASS_FLOOR_GROUP_NAME).length, 0)
  } finally {
    harness.provider.dispose()
  }
})

test('节流：连续 5 次变化只重建一次（300 ms 尾沿，尾沿读取最新快照）', () => {
  const harness = createHarness({ document: documentWith({ levels: twoLevels() }) })
  try {
    assert.equal(harness.provider.counters().rebuildCount, 1, 'build 立即重建一次')
    assert.equal(harness.provider.stats().throttleMs, OVERLAY_THROTTLE_MS)

    const nextDocument = documentWith({
      levels: {
        version: 1,
        levels: [
          { id: 'L1', name: '1F', elevation: 0, height: 3000 },
          { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
          { id: 'L3', name: '3F', elevation: 6000, height: 3000 },
        ],
      },
    })
    // 连续变化：3 次场景 + 2 次文档，全在同一个 300 ms 窗口内。
    harness.viewport.setSnapshot(cubeSnapshot())
    harness.store.set(nextDocument)
    harness.viewport.setSnapshot(cubeSnapshot())
    harness.store.set(nextDocument)
    harness.viewport.setSnapshot(cubeSnapshot())

    const counters = harness.provider.counters()
    assert.equal(counters.requestCount, 5, '5 次变化都记了请求')
    assert.equal(counters.pending, true, '只排了一个尾沿定时器')
    assert.equal(counters.rebuildCount, 1, '窗口内不重建')

    harness.scheduler.advance()
    const after = harness.provider.counters()
    assert.equal(after.pending, false)
    assert.equal(after.rebuildCount, 2, '窗口结束只重建一次')
    assert.equal(harness.provider.stats().levels.segmentCount, 6, '读的是最新 3 层快照')
  } finally {
    harness.provider.dispose()
  }
})

test('空网格 / 文档无语义：清空叠加层并给出可读原因', () => {
  const emptyMesh = createHarness({
    document: documentWith(),
    snapshot: { lengthUnit: 'mm', meshes: [] },
  })
  try {
    assert.equal(namedObjects(emptyMesh.scene, MASS_LEVEL_GROUP_NAME).length, 0)
    assert.equal(emptyMesh.provider.stats().levels.segmentCount, 0)
    assert.match(emptyMesh.provider.stats().note, /场景没有体块/)
  } finally {
    emptyMesh.provider.dispose()
  }

  const noDocument = createHarness({ document: null, snapshot: cubeSnapshot() })
  try {
    assert.equal(namedObjects(noDocument.scene, MASS_LEVEL_GROUP_NAME).length, 0)
    assert.equal(namedObjects(noDocument.scene, MASS_GRID_GROUP_NAME).length, 0)
    assert.match(noDocument.provider.stats().note, /文档还没有体块语义/)
  } finally {
    noDocument.provider.dispose()
  }
})

test('性能闸值：已标注 body > 100 时只画标高/轴网，跳过逐层切片并提示', () => {
  const buildings = {}
  const meshes = []
  const triangle = {
    positions: new Float32Array([0, 0, 0, 1000, 0, 0, 0, 1000, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  for (let index = 1; index <= MAX_SLICE_BODY_COUNT + 1; index += 1) {
    const bodyId = `body-${index}`
    buildings[bodyId] = { version: 1, useType: '住宅' }
    meshes.push({ bodyId, positions: triangle.positions, indices: triangle.indices })
  }
  const harness = createHarness({
    document: documentWith({ buildings }),
    snapshot: { lengthUnit: 'mm', meshes },
  })
  try {
    const stats = harness.provider.stats()
    assert.equal(stats.floors.skippedSlicing, true)
    assert.equal(stats.floors.ringCount, 0)
    assert.equal(stats.levels.segmentCount, 4, '标高线仍然画')
    assert.match(stats.note, /超过逐层切片阈值/)
    assert.equal(namedObjects(harness.scene, MASS_FLOOR_GROUP_NAME).length, 0)
  } finally {
    harness.provider.dispose()
  }
})

test('dispose：组离开场景、订阅退掉、ownership 归零，重复调用安全', () => {
  const harness = createHarness({ document: documentWith() })
  assert.ok(harness.ownership.size > 0)
  assert.equal(harness.viewport.listenerCount, 1)
  assert.equal(harness.store.listenerCount(), 1)
  harness.provider.dispose()
  assert.equal(harness.scene.getObjectByName(MASS_GROUP_NAME), undefined, '根组必须离开场景')
  assert.equal(harness.ownership.size, 0, '所有几何/材质必须释放')
  assert.equal(harness.viewport.listenerCount, 0)
  assert.equal(harness.store.listenerCount(), 0)
  assert.equal(harness.provider.counters().pending, false)
  assert.equal(harness.provider.stats(), null)
  harness.provider.dispose()
  assert.equal(harness.ownership.size, 0)
})


test('逐层面积同步缓存：切片完成后写入（m²），空网格 / 超阈值 / dispose 清空', () => {
  const cache = createFloorAreaCache()
  const document = documentWith({
    buildings: { 'body-1': { version: 1, useType: '住宅', enableLevels: true } },
  })
  const harness = createHarness({ document, floorAreas: cache })
  try {
    const entries = cache.get()
    assert.ok(Array.isArray(entries), '叠加层切片后必须写入缓存')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].bodyId, 'body-1')
    assert.deepEqual(
      entries[0].levels.map((level) => ({ levelId: level.levelId, areaM2: level.areaM2, ok: level.ok })),
      [
        { levelId: 'L1', areaM2: 100, ok: true },
        { levelId: 'L2', areaM2: 100, ok: true },
      ],
    )

    // 空场景 → 清空缓存（消费方回退估算，不读旧面积）。
    harness.viewport.setSnapshot({ lengthUnit: 'mm', meshes: [] })
    harness.scheduler.advance()
    assert.equal(cache.get(), null)
  } finally {
    harness.provider.dispose()
    assert.equal(cache.get(), null, 'dispose 必须清空缓存')
  }
})

test('逐层面积同步缓存：没有已标注体块时不写缓存（返回 null）', () => {
  const cache = createFloorAreaCache()
  const harness = createHarness({ document: documentWith({ buildings: {} }), floorAreas: cache })
  try {
    assert.equal(cache.get(), null)
  } finally {
    harness.provider.dispose()
  }
})
