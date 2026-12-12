/**
 * M0（ADR-0064）CAD3D **只读三角网格快照来源**的单元测试（Node，无 three / DOM）。
 *
 * 钉住的语义（日照插件 M1 直接依赖）：
 *  1. **隐藏对象不导出**：与 `pickables()` 同一可见性口径（`object.visible` /
 *     `mesh.visible`），两个体一个隐藏 → 快照只有 1 条；
 *  2. **世界坐标**：positions 真的经过 `matrixWorld`（用非单位矩阵验证），
 *     法向走法向矩阵（有才带、没有就省略，不现算）；
 *  3. `indices.length % 3 === 0`（含非索引几何的顺序三元组补全）；
 *  4. `subscribe` 在几何/可见性变化时收到 change（kinds 由前后摘要 diff 得出）；
 *  5. 交不出快照（`getEntries()` 抛错）时返回 `null`，不假装空快照。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  GEO_SCENE_MESH_LENGTH_UNIT,
  GEO_SCENE_MESH_NOTE,
  GEO_SCENE_MESH_SOURCE_ID,
  captureSceneMeshState,
  createGeoSceneMeshSource,
  diffSceneMeshState,
  sceneMeshBodyIdOf,
  sceneMeshEntryVisible,
} from '../geo-scene-mesh.js'

/** 单位矩阵（列主序）。 */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** 绕 Z 轴 90°（x → y）+ 沿 x 平移 10 + 等比缩放 2。 */
const ROTATE_SCALE_TRANSLATE = [
  0, 2, 0, 0,
  -2, 0, 0, 0,
  0, 0, 2, 0,
  10, 0, 0, 1,
]

/**
 * 造一个"已在渲染的网格"替身（鸭子类型：geometry.attributes / geometry.index /
 * matrixWorld / visible），形状与 `viewport.js` 的 entries 对齐。
 */
function fakeEntry(options) {
  const {
    bodyId,
    positions,
    normals = null,
    indices = null,
    visible = true,
    matrixWorld = IDENTITY,
  } = options
  const geometry = {
    attributes: {
      position: { itemSize: 3, array: positions },
      ...(normals === null ? {} : { normal: { itemSize: 3, array: normals } }),
    },
    ...(indices === null ? {} : { index: { array: indices } }),
  }
  const meshObject = {
    visible,
    geometry,
    matrixWorld: { elements: matrixWorld },
    userData: { bodyId },
  }
  return {
    object: { visible },
    meshObject,
    body: { bodyId, mesh: {} },
  }
}

/** 单位三角形（索引几何）。 */
function triangleEntry(bodyId, options = {}) {
  return fakeEntry({
    bodyId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    ...options,
  })
}

test('快照来源：两个体、一个隐藏 → 只导出可见的那条；indices 是 3 的倍数', () => {
  const visible = triangleEntry('body-1')
  const hidden = triangleEntry('body-2', { visible: false })
  const source = createGeoSceneMeshSource({ getEntries: () => [visible, hidden] })
  const snapshot = source.snapshot()
  assert.ok(snapshot !== null)
  assert.equal(snapshot.revision, 0)
  assert.equal(snapshot.lengthUnit, GEO_SCENE_MESH_LENGTH_UNIT)
  assert.match(snapshot.note, /仅导出可见实体/)
  assert.equal(snapshot.note, GEO_SCENE_MESH_NOTE)
  assert.deepEqual(snapshot.meshes.map((mesh) => mesh.bodyId), ['body-1'])
  for (const mesh of snapshot.meshes) {
    assert.ok(mesh.positions instanceof Float32Array)
    assert.ok(mesh.indices instanceof Uint32Array)
    assert.equal(mesh.indices.length % 3, 0)
    assert.ok(mesh.positions.length % 3 === 0)
    for (const index of mesh.indices) assert.ok(index < mesh.positions.length / 3)
  }
})

test('快照来源：外层组隐藏（object.visible=false）同样不导出（与拾取同一口径）', () => {
  const entry = triangleEntry('body-1')
  entry.object.visible = false
  const source = createGeoSceneMeshSource({ getEntries: () => [entry] })
  assert.deepEqual(source.snapshot().meshes, [])
  assert.equal(sceneMeshEntryVisible(entry), false)
})

test('快照来源：positions 经过 matrixWorld（非单位矩阵：旋转 + 缩放 + 平移）', () => {
  const entry = fakeEntry({
    bodyId: 'body-rot',
    positions: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    matrixWorld: ROTATE_SCALE_TRANSLATE,
  })
  const source = createGeoSceneMeshSource({ getEntries: () => [entry] })
  const mesh = source.snapshot().meshes[0]
  assert.ok(mesh !== undefined)
  // 世界坐标：局部 (1,0,0) → 缩放 2 → 绕 Z 90° → (0,2,0) → 平移 10 → (10,2,0)
  const near = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) <= 1e-6, `期望 ${actual} ≈ ${expected}`)
  near(mesh.positions[0], 10)
  near(mesh.positions[1], 2)
  near(mesh.positions[2], 0)
  // 法向不受平移/缩放影响，仍然指向局部 +z。
  assert.ok(mesh.normals instanceof Float32Array)
  near(mesh.normals[0], 0)
  near(mesh.normals[1], 0)
  near(mesh.normals[2], 1)
  // 源数组不被改动（快照是只读的副本，不是就地变换）。
  assert.deepEqual([...entry.meshObject.geometry.attributes.position.array], [1, 0, 0, 0, 1, 0, 0, 0, 1])
})

test('快照来源：没有法向就省略 normals（不现算），非索引几何补顺序三元组', () => {
  const entry = fakeEntry({
    bodyId: 'body-flat',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 2, 2]),
  })
  const source = createGeoSceneMeshSource({ getEntries: () => [entry] })
  const mesh = source.snapshot().meshes[0]
  assert.ok(mesh !== undefined)
  assert.equal('normals' in mesh, false, '没有法向属性时省略 normals 字段')
  assert.deepEqual([...mesh.indices], [0, 1, 2], '尾部不足三个的顶点被丢掉，但仍是 3 的倍数')
  assert.equal(mesh.indices.length % 3, 0)
})

test('快照来源：矩阵缺失/几何为空/没有 bodyId 的条目被跳过（不伪造三角面）', () => {
  const noMatrix = triangleEntry('body-no-matrix')
  delete noMatrix.meshObject.matrixWorld
  const emptyGeometry = fakeEntry({ bodyId: 'body-empty', positions: new Float32Array(0) })
  const noId = triangleEntry('')
  const source = createGeoSceneMeshSource({ getEntries: () => [noMatrix, emptyGeometry, noId] })
  assert.deepEqual(source.snapshot().meshes, [])
})

test('快照来源：空场景是"真的空"（快照非 null、meshes 为空），不是"交不出"', () => {
  const source = createGeoSceneMeshSource({ getEntries: () => [] })
  const snapshot = source.snapshot()
  assert.ok(snapshot !== null)
  assert.deepEqual(snapshot.meshes, [])
})

test('快照来源：getEntries 抛错时返回 null（不把"读不到"说成"场景是空的"）', () => {
  const source = createGeoSceneMeshSource({
    getEntries: () => {
      throw new Error('session lost')
    },
  })
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args)
  try {
    assert.equal(source.snapshot(), null)
  } finally {
    console.error = original
  }
  assert.equal(errors.length, 1)
})

test('快照来源：subscribe 收到 geometry / visibility 变更（revision 单调递增）', () => {
  const source = createGeoSceneMeshSource({ getEntries: () => [] })
  const received = []
  const off = source.subscribe((change) => received.push(change))
  source.notifyChange(['geometry'])
  source.notifyChange(['visibility'])
  assert.deepEqual(received, [
    { revision: 1, kinds: ['geometry'] },
    { revision: 2, kinds: ['visibility'] },
  ])
  off()
  off()
  source.notifyChange(['added'])
  assert.equal(received.length, 2, '退订幂等，且不再收到变更')
  assert.equal(source.stats().notifyCount, 3)
})

test('快照来源：未知/空 kinds 归一为 geometry（消费方永远拿到可处理的 kinds）', () => {
  const source = createGeoSceneMeshSource({ getEntries: () => [] })
  const received = []
  source.subscribe((change) => received.push(change.kinds))
  source.notifyChange(['weird'])
  source.notifyChange([])
  assert.deepEqual(received, [['geometry'], ['geometry']])
})

test('变更摘要：added / removed / geometry / visibility 由前后 diff 得出', () => {
  const first = triangleEntry('body-1')
  const second = triangleEntry('body-2')
  const previous = captureSceneMeshState([first, second])
  assert.deepEqual([...previous.keys()].sort(), ['body-1', 'body-2'])

  // 同网格 + 可见性变化 → visibility
  const hiddenFirst = triangleEntry('body-1', { visible: false })
  hiddenFirst.meshObject = first.meshObject
  assert.deepEqual(diffSceneMeshState(previous, [hiddenFirst, second]), ['visibility'])

  // 换网格 → geometry（同一 bodyId，新 meshObject）
  const rebuilt = triangleEntry('body-1')
  assert.deepEqual(diffSceneMeshState(previous, [rebuilt, second]), ['geometry'])

  // 新增 + 删除
  assert.deepEqual(diffSceneMeshState(previous, [first, second, triangleEntry('body-3')]), ['added'])
  assert.deepEqual(diffSceneMeshState(previous, [first]), ['removed'])
  // 什么都没变 → 没有 kind（不产生空 kind 的噪声事件）
  assert.deepEqual(diffSceneMeshState(previous, [first, second]), [])
})

test('bodyId 解析：entry.bodyId > body.bodyId > userData.bodyId（空 id 返回空串）', () => {
  assert.equal(sceneMeshBodyIdOf({ bodyId: 'a', body: { bodyId: 'b' } }), 'a')
  assert.equal(sceneMeshBodyIdOf({ body: { bodyId: 7 } }), '7')
  assert.equal(sceneMeshBodyIdOf({ meshObject: { userData: { bodyId: 'c' } } }), 'c')
  assert.equal(sceneMeshBodyIdOf({}), '')
  assert.equal(sceneMeshBodyIdOf(null), '')
})

test('来源 id / 统计稳定（诊断与验收按它断言）', () => {
  const source = createGeoSceneMeshSource({ getEntries: () => [triangleEntry('body-1')] })
  assert.equal(source.id, GEO_SCENE_MESH_SOURCE_ID)
  assert.equal(GEO_SCENE_MESH_SOURCE_ID, 'cad3d-bodies')
  source.snapshot()
  assert.equal(source.stats().snapshotCalls, 1)
  assert.equal(source.stats().meshCount, 1)
  assert.equal(source.stats().lengthUnit, 'mm')
  assert.throws(() => createGeoSceneMeshSource({}), /需要 getEntries/)
})

/**
 * 接线回归（读源码，不跑 DOM）：M0 的三根线任何一根被误删，真机上只会表现为
 * "日照插件静默没有数据"，代价很高。这里把接线位置钉住：
 *  - 宿主创建成功后 `attachHost()`，面板销毁时**先 detach 再** dispose 宿主；
 *  - 快照来源注册给服务，销毁时退订；
 *  - CAD3D 从 facade 取服务（`api.viewport`），不 import 消费方插件。
 */
test('接线：视口在宿主就绪后 attach、面板销毁时 detach 并退订来源', () => {
  const viewportSource = readFileSync(new URL('../viewport.js', import.meta.url), 'utf8')
  assert.match(viewportSource, /viewportService\.attachHost\(\{/)
  assert.match(viewportSource, /viewportService\.registerSceneMeshSource\(sceneMeshSource\)/)
  assert.match(viewportSource, /const unregisterSceneMeshSource =/)
  assert.match(viewportSource, /detachViewportService\?\.\(\)/)
  assert.match(viewportSource, /unregisterSceneMeshSource\(\)/)
  assert.match(
    viewportSource,
    /sceneMeshSource\.notifyChange\(kinds\)/,
    'applySnapshot 必须把几何/可见性变化推给来源',
  )
  assert.match(viewportSource, /sceneMesh: \(\) => sceneMeshSource\?\.snapshot\(\) \?\? null/)
})

test('接线：CAD3D 只从 facade 拿视口服务（不 import 消费方插件的源码）', () => {
  const indexSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(indexSource, /viewportService: api\?\.viewport \?\? null/)
  for (const forbidden of ['bio-plugin-sunlight', 'bio-plugin-sunlight/client']) {
    assert.equal(
      indexSource.includes(`from '${forbidden}'`) ||
        indexSource.includes(`from '@building-in-one/${forbidden}'`),
      false,
      `bio-plugin-cad3d 不得 import ${forbidden}（跨插件只能走 bio-viewport 契约 + facade）`,
    )
  }
})
