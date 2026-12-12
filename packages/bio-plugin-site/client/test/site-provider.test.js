/**
 * 场地**场景 provider**（`scene-provider.js`）的语义测试（ADR-0065 M1）。
 *
 * 用**真实 three**（只建对象/几何，不渲染 WebGL）+ 自建假 scene 上下文，钉住：
 *
 *  1. `build()` 后场景里真的有控高包络 mesh：顶点数 = 12 三角形 × 3（正方形
 *     n=4：顶底盖 2×(n−2) + 侧壁 2n = 12），材质 `transparent`、
 *     `DoubleSide`、`depthWrite:false`；
 *  2. `sceneMesh` 变化（`onSceneMeshChange`）后超界列表与红色高亮框同步更新；
 *     正好等于控高不算超界；
 *  3. 退界线用不同颜色画成 `LineLoop`，删掉退界线后对象被摘掉；
 *  4. `dispose()` 清理：组离开场景、订阅退掉、`ownership.size` 归零，重复调用安全。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  ENVELOPE_OPACITY,
  OCCLUDER_OPACITY,
  SITE_ENVELOPE_MESH_NAME,
  SITE_GROUP_NAME,
  SITE_OCCLUDER_GROUP_NAME,
  SITE_OCCLUDER_PREFIX,
  SITE_SCENE_PROVIDER_ID,
  SITE_SETBACK_LINE_NAME,
  SITE_TERRAIN_MESH_NAME,
  SITE_VIOLATION_GROUP_NAME,
  SITE_VIOLATION_PREFIX,
  TERRAIN_OPACITY,
  createSiteSceneProvider,
} from '../scene-provider.js'
import { createSiteState } from '../site-state.js'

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

const SQUARE = [
  [0, 0],
  [10000, 0],
  [10000, 10000],
  [0, 10000],
]

/** 一个场地上文快照（provider 只读字段，不做 M0 校验）。 */
function createContext(maxHeight = 30000) {
  return {
    version: 1,
    location: { cityName: '上海市', lat: 31.23, lng: 121.47, trueNorthDeg: 10 },
    siteBoundary: { objectId: 'cv-1', netArea: 100_000_000, polygon2d: SQUARE },
    constraints: { maxHeight },
  }
}

/** 一条 body 的顶点快照（provider 只吃 positions）。 */
function meshEntry(bodyId, points) {
  const flat = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return { bodyId, positions: new Float32Array(flat), indices: new Uint32Array([0, 1, 0]) }
}

function createHarness({
  snapshot = null,
  maxHeight = 30000,
  envelopeVisible = true,
  context = null,
  occludersVisible = true,
} = {}) {
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const viewport = createFakeViewport(snapshot)
  const state = createSiteState({
    context: context ?? createContext(maxHeight),
    envelopeVisible,
    boundaryZ: 0,
    occludersVisible,
  })
  let renders = 0
  const provider = createSiteSceneProvider({ state, viewport })
  provider.build({
    scene,
    units: { length: 'mm' },
    ownership,
    requestRender: () => {
      renders += 1
    },
  })
  return { scene, ownership, viewport, state, provider, renderCount: () => renders }
}

test('provider 身份：id 与清单一致，build 后场景里有包络 mesh 与子组', () => {
  const harness = createHarness()
  try {
    assert.equal(SITE_SCENE_PROVIDER_ID, 'bio-plugin-site.scene')
    const group = harness.scene.getObjectByName(SITE_GROUP_NAME)
    assert.ok(group !== undefined, '根组必须挂进场景')
    const envelope = harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME)
    assert.ok(envelope !== undefined, '包络 mesh 必须存在')
    assert.equal(envelope.geometry.getAttribute('position').count, 36, 'n=4 → 12 三角形 × 3')
    assert.equal(envelope.material.transparent, true)
    assert.equal(envelope.material.side, THREE.DoubleSide)
    assert.equal(envelope.material.depthWrite, false, '半透明参考体不写深度')
    assert.ok(Math.abs(envelope.material.opacity - ENVELOPE_OPACITY) <= 1e-9)
    assert.equal(envelope.userData.maxHeight, 30000)
    assert.equal(envelope.userData.baseZ, 0)
    assert.equal(envelope.userData.topZ, 30000)
    assert.equal(envelope.userData.lengthUnit, 'mm')
    assert.ok(harness.scene.getObjectByName(SITE_VIOLATION_GROUP_NAME) !== undefined)
    assert.ok(harness.renderCount() > 0, '构建后要请求一次重绘')
    assert.ok(harness.ownership.size > 0, '几何/材质必须登记 ownership')
  } finally {
    harness.provider.dispose()
  }
})

test('包络开关：envelopeVisible=false 只是隐藏网格（资源仍在），再打开恢复', () => {
  const harness = createHarness()
  try {
    const envelope = () => harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME)
    assert.equal(envelope().visible, true)
    harness.state.set({ envelopeVisible: false })
    assert.equal(envelope().visible, false, '隐藏而不是重建')
    harness.state.set({ envelopeVisible: true })
    assert.equal(envelope().visible, true)
  } finally {
    harness.provider.dispose()
  }
})

test('控高变化：包络按新高度重建（topZ 跟着变）', () => {
  const harness = createHarness({ maxHeight: 30000 })
  try {
    const before = harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME)
    assert.equal(before.userData.topZ, 30000)
    harness.state.set({ context: createContext(45000) })
    const after = harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME)
    assert.equal(after.userData.topZ, 45000)
    assert.notEqual(after, before, '高度变了要重建几何')
  } finally {
    harness.provider.dispose()
  }
})

test('超界判定：sceneMesh 变化后列表更新，超界 body 有红色半透明框', () => {
  const harness = createHarness({ snapshot: { lengthUnit: 'mm', meshes: [] } })
  try {
    assert.deepEqual(harness.state.get().violations, [])

    harness.viewport.setSnapshot({
      revision: 2,
      lengthUnit: 'mm',
      meshes: [
        meshEntry('ok', [
          [1000, 1000, 0],
          [9000, 9000, 30000],
        ]),
        meshEntry('tall', [
          [1000, 1000, 0],
          [2000, 2000, 36000],
        ]),
        meshEntry('outside', [
          [12000, 1000, 0],
          [13000, 2000, 1000],
        ]),
      ],
    })
    const violations = harness.state.get().violations
    assert.deepEqual(
      violations.map((violation) => violation.bodyId),
      ['tall', 'outside'],
    )
    assert.deepEqual(violations[0].reasons, ['height'])
    assert.deepEqual(violations[1].reasons, ['horizontal'])
    assert.equal(harness.state.get().violationNote, null)

    const violationGroup = harness.scene.getObjectByName(SITE_VIOLATION_GROUP_NAME)
    const boxes = violationGroup.children
    assert.equal(boxes.length, 2, '每个超界 body 一个红框')
    assert.equal(boxes[0].name, `${SITE_VIOLATION_PREFIX}tall`)
    assert.equal(boxes[0].material.transparent, true)
    assert.equal(boxes[0].material.depthWrite, false)
    assert.equal(boxes[0].userData.bodyId, 'tall')
    assert.equal(harness.provider.stats().violationMeshCount, 2)

    // 场景变好（全部合规）→ 列表清空、红框摘掉。
    harness.viewport.setSnapshot({
      revision: 3,
      lengthUnit: 'mm',
      meshes: [
        meshEntry('ok', [
          [1000, 1000, 0],
          [9000, 9000, 30000],
        ]),
      ],
    })
    assert.deepEqual(harness.state.get().violations, [])
    assert.deepEqual(violationGroup.children, [])
  } finally {
    harness.provider.dispose()
  }
})

test('边界口径：贴着退界线/正好等于控高的体块不报超界', () => {
  const harness = createHarness({
    snapshot: { lengthUnit: 'mm', meshes: [] },
    maxHeight: 30000,
  })
  try {
    harness.viewport.setSnapshot({
      lengthUnit: 'mm',
      meshes: [
        meshEntry('flush', [
          [0, 0, 0],
          [10000, 10000, 30000],
          [0, 10000, 30000],
        ]),
      ],
    })
    assert.deepEqual(harness.state.get().violations, [], '边界上的点 + 正好等于控高都不算超界')
  } finally {
    harness.provider.dispose()
  }
})

test('退界线：不同颜色画成 LineLoop，删掉后对象被摘掉', () => {
  const harness = createHarness()
  try {
    assert.equal(harness.scene.getObjectByName(SITE_SETBACK_LINE_NAME), undefined)
    const setback = [
      [1000, 1000],
      [9000, 1000],
      [9000, 9000],
      [1000, 9000],
    ]
    harness.state.set({ setbackPolygon: setback })
    const line = harness.scene.getObjectByName(SITE_SETBACK_LINE_NAME)
    assert.ok(line !== undefined)
    assert.ok(line.isLineLoop, '退界线是闭合 LineLoop')
    assert.equal(line.geometry.getAttribute('position').count, 4)
    const color = line.material.color.getHex()
    assert.notEqual(color, 0xffffff, '退界线要用自己的颜色，不是默认白线')

    harness.state.set({ setbackPolygon: null })
    assert.equal(harness.scene.getObjectByName(SITE_SETBACK_LINE_NAME), undefined)
  } finally {
    harness.provider.dispose()
  }
})

test('没有 maxHeight / 没有红线：包络不出现，面板能读到原因（不抛错）', () => {
  const harness = createHarness({ maxHeight: 30000 })
  try {
    harness.state.set({ context: { ...createContext(30000), constraints: {} } })
    assert.equal(harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME).visible, false)
    harness.state.set({ context: { version: 1, location: { lat: 0, lng: 0, trueNorthDeg: 0 } } })
    assert.equal(harness.scene.getObjectByName(SITE_ENVELOPE_MESH_NAME).visible, false)
    assert.match(String(harness.state.get().violationNote), /控高/)
  } finally {
    harness.provider.dispose()
  }
})

test('dispose：摘组、退订、ownership 归零，重复调用安全', () => {
  const harness = createHarness({
    snapshot: {
      lengthUnit: 'mm',
      meshes: [
        meshEntry('tall', [
          [0, 0, 0],
          [1000, 1000, 40000],
        ]),
      ],
    },
  })
  const { provider, scene, ownership, viewport } = harness
  provider.dispose()
  assert.equal(provider.stats().built, false)
  assert.equal(scene.getObjectByName(SITE_GROUP_NAME), undefined, '根组必须离开场景')
  assert.equal(ownership.size, 0, '所有登记资源必须释放')
  assert.equal(viewport.listenerCount, 0, '场景网格订阅必须退掉')
  // 幂等：重复 dispose 不抛错、不再释放。
  provider.dispose()
  assert.equal(ownership.size, 0)
})

test('build 两次 / 非法上下文：明确报错，不静默半初始化', () => {
  const harness = createHarness()
  try {
    assert.throws(() => harness.provider.build({ scene: new THREE.Scene() }), /已经 build/)
    assert.throws(() => createSiteSceneProvider({ state: null }), /site-state/)
  } finally {
    harness.provider.dispose()
  }
  const state = createSiteState({ context: createContext() })
  const provider = createSiteSceneProvider({ state, viewport: null })
  assert.throws(() => provider.build(null), /SceneProviderContext/)
  assert.throws(() => provider.build({ scene: null }), /three 场景/)
  assert.throws(() => provider.build({}), /three 场景/)
})

/* ── M2：周边遮挡体线框 + 地形地面 ─────────────────────────────── */

/** 一个 body 的网格条目（与 M0 契约同形）。 */
function meshOf(bodyId, points, triangles = [0, 1, 2]) {
  const flat = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return {
    bodyId,
    positions: new Float32Array(flat),
    indices: new Uint32Array(triangles),
  }
}

function contextWithOccluders(bodyIds) {
  return { ...createContext(30000), contextOccluders: bodyIds }
}

test('M2 遮挡体：按 contextOccluders 从 sceneMesh 建自有线框（wireframe 半透明）', () => {
  const snapshot = {
    revision: 1,
    lengthUnit: 'mm',
    meshes: [
      meshOf('body-a', [
        [0, 0, 0],
        [1000, 0, 0],
        [0, 1000, 0],
        [0, 0, 5000],
      ]),
      meshOf('body-b', [
        [2000, 0, 0],
        [3000, 0, 0],
        [2000, 1000, 0],
      ]),
    ],
  }
  const harness = createHarness({
    snapshot,
    context: contextWithOccluders(['body-a', 'ghost-body']),
  })
  try {
    const group = harness.scene.getObjectByName(SITE_OCCLUDER_GROUP_NAME)
    assert.ok(group !== undefined, '遮挡体子组必须存在')
    assert.equal(group.visible, true)
    const wire = harness.scene.getObjectByName(`${SITE_OCCLUDER_PREFIX}body-a`)
    assert.ok(wire !== undefined, '只给标记的 body 画线框')
    assert.equal(harness.scene.getObjectByName(`${SITE_OCCLUDER_PREFIX}body-b`), undefined)
    assert.equal(wire.geometry.getAttribute('position').count, 4)
    assert.equal(wire.geometry.index.count, 3)
    assert.equal(wire.material.wireframe, true)
    assert.equal(wire.material.transparent, true)
    assert.equal(wire.material.depthWrite, false)
    assert.ok(Math.abs(wire.material.opacity - OCCLUDER_OPACITY) <= 1e-9)
    assert.equal(wire.userData.overlay, true)
    assert.equal(wire.userData.bodyId, 'body-a')

    // ghost-body 未加载：不画，但标记仍在 context（provider 不改 context）。
    assert.deepEqual(harness.state.get().context.contextOccluders, ['body-a', 'ghost-body'])
    const stats = harness.provider.stats()
    assert.equal(stats.occluders.marked, 2)
    assert.equal(stats.occluders.meshCount, 1)
    assert.deepEqual(stats.occluders.bodyIds, ['body-a'])
    assert.equal(stats.occluders.overlayOnly, true)

    // 显隐开关：只切叠加层，不碰 cad3d 本体（provider 里没有别的网格可切）。
    harness.state.set({ occludersVisible: false })
    assert.equal(group.visible, false)
    harness.state.set({ occludersVisible: true })
    assert.equal(group.visible, true)

    // 场景网格变化：body-a 消失 → 线框摘掉，标记不动（"未加载"由面板提示）。
    harness.viewport.setSnapshot({
      revision: 2,
      lengthUnit: 'mm',
      meshes: [
        meshOf('body-b', [
          [2000, 0, 0],
          [3000, 0, 0],
          [2000, 1000, 0],
        ]),
      ],
    })
    assert.equal(harness.scene.getObjectByName(`${SITE_OCCLUDER_PREFIX}body-a`), undefined)
    assert.equal(harness.provider.stats().occluders.meshCount, 0)
    assert.deepEqual(harness.state.get().context.contextOccluders, ['body-a', 'ghost-body'])
  } finally {
    harness.provider.dispose()
  }
})

test('M2 地形：基准高程画水平半透明网格；heightmap 画线框三角网；dispose 归零', () => {
  const elevationContext = {
    ...createContext(30000),
    terrain: { kind: 'elevation', elevation: 12000 },
  }
  const elevationHarness = createHarness({ context: elevationContext })
  try {
    const lines = elevationHarness.scene.getObjectByName(SITE_TERRAIN_MESH_NAME)
    assert.ok(lines !== undefined, '基准高程地面必须存在')
    assert.ok(lines.isLineSegments, '基准高程地面用网格线（LineSegments）')
    assert.ok(Math.abs(lines.material.opacity - TERRAIN_OPACITY) <= 1e-9)
    assert.equal(lines.userData.kind, 'elevation')
    assert.equal(lines.userData.elevation, 12000)
    assert.ok(lines.geometry.getAttribute('position').count > 0)
    assert.ok(elevationHarness.provider.stats().terrain !== null)

    elevationHarness.provider.dispose()
    assert.equal(elevationHarness.scene.getObjectByName(SITE_TERRAIN_MESH_NAME), undefined)
    assert.equal(elevationHarness.ownership.size, 0)
  } finally {
    elevationHarness.provider.dispose()
  }

  const heightmapContext = {
    ...createContext(30000),
    terrain: {
      kind: 'heightmap',
      origin: [0, 0],
      spacing: 1000,
      rows: 2,
      cols: 3,
      heights: [0, 1000, 2000, 3000, 4000, 5000],
    },
  }
  const heightmapHarness = createHarness({ context: heightmapContext })
  try {
    const mesh = heightmapHarness.scene.getObjectByName(SITE_TERRAIN_MESH_NAME)
    assert.ok(mesh !== undefined)
    assert.ok(mesh.isMesh, '高程网格用线框 Mesh')
    assert.equal(mesh.material.wireframe, true)
    assert.equal(mesh.geometry.getAttribute('position').count, 6, 'rows × cols 个节点')
    assert.equal(mesh.userData.rows, 2)
    assert.equal(mesh.userData.cols, 3)
    assert.equal(mesh.userData.triangleCount, 4, '(2−1)×(3−1)×2 个三角形')
  } finally {
    heightmapHarness.provider.dispose()
  }
})

test('M2 地形：没有红线时 elevation 只给原因（不抛）；heightmap 不需要红线', () => {
  const harness = createHarness({
    context: {
      version: 1,
      location: { lat: 0, lng: 0, trueNorthDeg: 0 },
      terrain: { kind: 'elevation', elevation: 500 },
    },
  })
  try {
    assert.equal(harness.scene.getObjectByName(SITE_TERRAIN_MESH_NAME), undefined)
    assert.match(String(harness.state.get().terrainNote), /红线/)
  } finally {
    harness.provider.dispose()
  }
})
