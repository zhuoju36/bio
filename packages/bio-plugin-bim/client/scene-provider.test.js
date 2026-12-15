/**
 * 合并渲染 provider 单测（Node + three，不需要 WebGL）。
 *
 * 钉住 M2-A 的关键行为：
 *  - 一页只建 **一个** mesh（不管页里有多少 chunk）；
 *  - raycast faceIndex → elementId 映射正确；
 *  - 楼层过滤后索引与面号映射同步收缩，点选不错位；
 *  - 选中高亮用包围盒；
 *  - 建页按帧预算排队（分帧入场景）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import { PROPERTY_UNSET_COLOR, colorForPropertyValue, colorForType } from '@building-in-one/bio-bim-view'
import { createBimSceneProvider } from './scene-provider.js'

function makeOwnership() {
  const owned = new Set()
  return {
    get size() {
      return owned.size
    },
    get disposed() {
      return false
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

function sampleIndex() {
  return {
    elements: new Map([
      ['40', { id: '40', type: 'IFCWALL', storeyId: 'L1' }],
      ['41', { id: '41', type: 'IFCCOLUMN', storeyId: 'L2' }],
    ]),
  }
}

/** 一页两个 chunk、两个三角形（40 一个、41 一个）。 */
function samplePage(overrides = {}) {
  return {
    format: 'BIFC2',
    positions: new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      2, 0, 0, 3, 0, 0, 2, 1, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    chunks: [
      { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
      { elementId: '41', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3, color: null },
    ],
    ...overrides,
  }
}

function createProvider(options = {}) {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  let renders = 0
  const provider = createBimSceneProvider({
    getView: options.getView ?? (() => ({})),
    scheduleFrame: options.scheduleFrame ?? ((callback) => { callback(); return 0 }),
    now: options.now ?? (() => 0),
    // 测试用纯红：与任何类型哈希色都不同，断言顶点分量时不用记浮点值。
    highlightColor: options.highlightColor ?? 0xff0000,
    ...(options.id === undefined ? {} : { id: options.id }),
    ...(options.onUpdate === undefined ? {} : { onUpdate: options.onUpdate }),
    ...(options.triangleBudget === undefined ? {} : { triangleBudget: options.triangleBudget }),
  })
  provider.build({ scene, ownership, requestRender() { renders += 1 } })
  const modelGroup = () => scene.children.find((child) => child.name === 'BIM 模型')
  const modelMeshes = () => modelGroup().children.filter((child) => child.isMesh)
  return { scene, ownership, provider, modelGroup, modelMeshes, renderCount: () => renders }
}

/** 取某个顶点的颜色分量（Float32 存储，比较时留 1e-6 容差）。 */
function colorAt(mesh, vertex) {
  const attribute = mesh.geometry.getAttribute('color')
  const offset = vertex * 3
  return [attribute.array[offset], attribute.array[offset + 1], attribute.array[offset + 2]]
}

function assertColor(actual, expected, message) {
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) < 1e-6,
      `${message ?? '颜色'}：分量 ${index} 期望 ${expected[index]}，实际 ${actual[index]}`,
    )
  }
}

const HIGHLIGHT_RED = [1, 0, 0]

/** 单三角形 / 单 chunk 的页（测预算降级/恢复与页移除）。 */
function singlePage(elementId, x) {
  return {
    format: 'BIFC2',
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    chunks: [
      { elementId, vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
    ],
  }
}

test('v2：一页两个 chunk 只建一个 mesh；faceIndex → elementId', () => {
  const { provider, modelMeshes, ownership } = createProvider()
  provider.setPages([samplePage()], sampleIndex())

  assert.equal(provider.stats().meshes, 1, '整页合并成一个 mesh')
  assert.equal(provider.stats().triangles, 2)
  assert.equal(provider.stats().elements, 2)
  const [mesh] = modelMeshes()
  assert.equal(modelMeshes().length, 1)

  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '40' })
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 1 }), { kind: 'element', id: '41' })
  assert.equal(provider.resolve({ object: mesh, faceIndex: 2 }), null)
  assert.equal(provider.resolve({ object: mesh }), null, '没有 faceIndex 的命中不猜构件')
  assert.equal(provider.resolve({ object: new THREE.Object3D() }), null)

  provider.dispose()
  assert.equal(ownership.size > 0, true, '资源由宿主 ownership 释放，provider.dispose 不越权释放')
})

test('PickProvider.bounds：页级世界 AABB，隐藏页不返回', () => {
  const { provider, modelMeshes } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()

  const [bound] = provider.bounds()
  assert.equal(provider.bounds().length, 1, '一页一个 AABB（合并后最小 raycast 单位是页）')
  assert.equal(bound.object, mesh)
  assert.deepEqual(bound.min, [0, 0, 0])
  assert.deepEqual(bound.max, [3, 1, 0])
  // 与「缩放到全部」的合并包围盒区分：那是单个 Box3，不是 PickBound[]。
  assert.equal(provider.visibleBounds().min.toArray().join(','), '0,0,0')

  const view = { hiddenStoreys: new Set(['L1', 'L2']) }
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.bounds(), [], '整页隐藏后不参与粗筛')
})

test('M2 坐标对齐：setTransform 作用在 group；框选/拾取粗筛/缩放包围盒都取世界坐标', () => {
  const { provider, modelGroup, modelMeshes } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()

  assert.equal(
    provider.setTransform({ translate: [6, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 }),
    true,
  )
  const group = modelGroup()
  assert.deepEqual(group.position.toArray(), [6, 0, 0])
  assert.deepEqual(group.scale.toArray(), [1, 1, 1])
  // 顶点不烘焙：几何数组仍是文件世界坐标（x 从 0 开始）。
  assert.equal(mesh.geometry.getAttribute('position').array[0], 0)
  // group 的世界矩阵已刷新（拾取前不需要等下一次渲染）。
  const world = new THREE.Vector3()
  mesh.getWorldPosition(world)
  assert.deepEqual(world.toArray(), [6, 0, 0])

  const candidates = provider.boxCandidates()
  const wall = candidates.find((candidate) => candidate.elementId === '40')
  const column = candidates.find((candidate) => candidate.elementId === '41')
  assert.deepEqual(wall.min, [6, 0, 0])
  assert.deepEqual(wall.max, [7, 1, 0], 'chunk 40 的局部 AABB 经平移后取世界 AABB')
  assert.deepEqual(column.min, [8, 0, 0])
  assert.deepEqual(column.max, [9, 1, 0])

  const [bound] = provider.bounds()
  assert.deepEqual(bound.min, [6, 0, 0], '页级拾取 AABB 也必须是世界坐标')
  assert.deepEqual(bound.max, [9, 1, 0])
  assert.deepEqual(provider.visibleBounds().min.toArray(), [6, 0, 0])
  assert.deepEqual(provider.visibleBounds().max.toArray(), [9, 1, 0])
  assert.deepEqual(provider.elementBounds('41').min.toArray(), [8, 0, 0])
  assert.deepEqual(provider.elementBounds('41').max.toArray(), [9, 1, 0])

  // 矩阵入参走同一套世界包围盒；非法变换保持原样。
  assert.equal(provider.setTransform(new THREE.Matrix4().makeTranslation(2, 0, 0)), true)
  assert.deepEqual(group.position.toArray(), [2, 0, 0])
  assert.equal(provider.setTransform({ scale: 0 }), false)
  assert.deepEqual(group.position.toArray(), [2, 0, 0], '非法缩放不改变已有对齐')

  // null = 单位变换，回到局部坐标。
  assert.equal(provider.setTransform(null), true)
  assert.deepEqual(group.position.toArray(), [0, 0, 0])
  assert.deepEqual(provider.boxCandidates()[0].min, [0, 0, 0])
})

test('M2 坐标对齐：绕 Z 旋转后 AABB 按 8 角变换取包络（不是直接变换 min/max）', () => {
  const { provider } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  provider.setTransform({ translate: [0, 0, 0], rotateZ: 90, scale: 1 })
  const round = (numbers) => numbers.map((value) => Math.round(value * 1e6) / 1e6)
  const candidates = provider.boxCandidates()
  const wall = candidates.find((candidate) => candidate.elementId === '40')
  const column = candidates.find((candidate) => candidate.elementId === '41')
  // 局部 (x,y) → 世界 (-y,x)：墙 [0,0]-[1,1] → [-1,0]-[0,1]。
  assert.deepEqual(round(wall.min), [-1, 0, 0])
  assert.deepEqual(round(wall.max), [0, 1, 0])
  assert.deepEqual(round(column.min), [-1, 2, 0])
  assert.deepEqual(round(column.max), [0, 3, 0])
  const [bound] = provider.bounds()
  assert.deepEqual(round(bound.min), [-1, 0, 0])
  assert.deepEqual(round(bound.max), [0, 3, 0])
  assert.deepEqual(round(provider.elementBounds('41').min.toArray()), [-1, 2, 0])
})

test('M2 坐标对齐：Raycaster 用世界矩阵命中平移后的构件（不要求 picker 改局部坐标）', () => {
  const { provider, modelMeshes } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  provider.setTransform({ translate: [6, 0, 0], rotateZ: 0, scale: 1 })
  const [mesh] = modelMeshes()

  // 世界射线：从 +z 打向平移后的墙（局部 x 0.25 → 世界 6.25）。
  const ray = new THREE.Raycaster(
    new THREE.Vector3(6.25, 0.25, 5),
    new THREE.Vector3(0, 0, -1),
  )
  const hits = ray.intersectObject(mesh, false)
  assert.equal(hits.length, 1, 'group 的 matrixWorld 必须参与 raycast')
  const hit = hits[0]
  assert.deepEqual(hit.point.toArray(), [6.25, 0.25, 0], '命中点是世界坐标')
  assert.deepEqual(
    provider.resolve({ object: hit.object, faceIndex: hit.faceIndex }),
    { kind: 'element', id: '40' },
    '命中的仍是构件 id（元素身份不受变换影响）',
  )
  // 拾取内核会先用 provider.bounds() 做射线 × AABB 粗筛：世界 AABB 必须命中。
  const [bound] = provider.bounds()
  const box = new THREE.Box3(
    new THREE.Vector3(...bound.min),
    new THREE.Vector3(...bound.max),
  )
  assert.notEqual(ray.ray.intersectBox(box, new THREE.Vector3()), null)

  // 原位置的射线不该再命中：证明变换真的进入世界矩阵，而不是只改 AABB。
  const miss = new THREE.Raycaster(
    new THREE.Vector3(0.25, 0.25, 5),
    new THREE.Vector3(0, 0, -1),
  )
  assert.equal(miss.intersectObject(mesh, false).length, 0)
})

test('v2：楼层过滤只改 index，不重建 mesh；面号映射同步收缩', () => {
  const view = {}
  const { provider, modelMeshes } = createProvider({ getView: () => view })
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()
  assert.equal(mesh.geometry.getIndex().count, 6)

  view.hiddenStoreys = new Set(['L1'])
  provider.applyView(view, sampleIndex())
  assert.equal(mesh.geometry.getIndex().count, 3, '只保留 L2 的三角形')
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '41' })
  assert.equal(provider.resolve({ object: mesh, faceIndex: 1 }), null)
  assert.equal(provider.stats().meshes, 1, '过滤不重建 mesh')

  view.hiddenStoreys = new Set()
  view.soloStoreyId = 'L1'
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '40' })

  view.soloStoreyId = null
  view.isolatedId = '41'
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '41' })

  // 两层都隐藏：整页 mesh 不可见，拾取也不返回。
  view.isolatedId = null
  view.hiddenStoreys = new Set(['L1', 'L2'])
  provider.applyView(view, sampleIndex())
  assert.equal(mesh.visible, false)
  assert.equal(provider.resolve({ object: mesh, faceIndex: 0 }), null)
})

test('v2：索引里没有构件时退回合并页 storeyId 做楼层过滤', () => {
  const view = { hiddenStoreys: new Set(['L2']) }
  const { provider, modelMeshes } = createProvider({ getView: () => view })
  const page = samplePage()
  page.meta = { storeyId: 'L2', total: 2, pending: false }
  provider.setPages([page], { elements: new Map() })
  const [mesh] = modelMeshes()
  assert.equal(mesh.visible, false, '页 storeyId=L2 且 L2 隐藏 → 整页不可见')

  view.hiddenStoreys = new Set()
  provider.applyView(view, { elements: new Map() })
  assert.equal(mesh.visible, true)
  assert.equal(mesh.geometry.getIndex().count, 6, '恢复可见时回到完整索引')
})

test('v2：逐构件隐藏参与可见性过滤，恢复后索引与高亮颜色都回来', () => {
  const view = { hiddenElements: new Set() }
  const { provider, modelMeshes, renderCount } = createProvider({ getView: () => view })
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()
  assert.equal(mesh.geometry.getIndex().count, 6)
  const wallBase = colorForType('IFCWALL')

  // 先选中 40 并涂红；再隐藏它：顶点色必须恢复基础色（隐藏构件不留亮色）。
  provider.applyHighlight('40')
  assertColor(colorAt(mesh, 0), HIGHLIGHT_RED, '选中 40 应涂高亮色')
  view.hiddenElements = new Set(['40'])
  const rendersBefore = renderCount()
  provider.applyView(view, sampleIndex())
  assert.ok(renderCount() > rendersBefore, '可见性变化必须请求重绘（否则画面停在旧帧）')
  assert.equal(mesh.geometry.getIndex().count, 3)
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '41' })
  assert.equal(provider.resolve({ object: mesh, faceIndex: 1 }), null)
  assert.equal(mesh.visible, true, '只隐藏一个构件时整页仍可见')
  assertColor(colorAt(mesh, 0), wallBase, '隐藏的选中构件应恢复基础色')
  assert.deepEqual(provider.highlightStats().highlighted, [], '隐藏后不再算"已高亮"')

  // 取消隐藏：选择还在（store 没有清），高亮跟着回来。
  view.hiddenElements = new Set()
  provider.applyView(view, sampleIndex())
  assertColor(colorAt(mesh, 0), HIGHLIGHT_RED, '恢复显示后选中构件重新高亮')

  // 两个都隐藏：整页不可见（与楼层全隐藏同一路径）。
  view.hiddenElements = new Set(['40', '41'])
  provider.applyView(view, sampleIndex())
  assert.equal(mesh.visible, false)
  assert.equal(provider.visibleBounds(), null)
  assert.deepEqual(provider.bounds(), [], '隐藏页不参与拾取粗筛')

  view.hiddenElements = new Set()
  provider.applyView(view, sampleIndex())
  provider.applyHighlight(null)
  assert.equal(mesh.visible, true)
  assert.equal(mesh.geometry.getIndex().count, 6)
  assertColor(colorAt(mesh, 0), wallBase, '清除选择后恢复基础色')
})

test('v2：elementBounds 给出单个构件的包围盒（缩放到选择用）', () => {
  const { provider } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  const box = provider.elementBounds('41')
  assert.ok(box !== null)
  assert.deepEqual(box.min.toArray(), [2, 0, 0])
  assert.deepEqual(box.max.toArray(), [3, 1, 0])
  assert.equal(provider.elementBounds('不存在'), null)
  assert.equal(provider.elementBounds(undefined), null)

  const v1 = createProvider()
  v1.provider.setModel([
    {
      elementId: '40',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: null,
      indices: new Uint32Array([0, 1, 2]),
      color: null,
    },
  ], sampleIndex())
  const v1Box = v1.provider.elementBounds('40')
  assert.deepEqual(v1Box.min.toArray(), [0, 0, 0])
  assert.deepEqual(v1Box.max.toArray(), [1, 1, 0])
})

test('v2：选中用顶点色高亮（不建 Box3Helper、不重建几何）', () => {
  const { provider, modelGroup, modelMeshes, renderCount } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()
  const wallBase = colorForType('IFCWALL')
  const columnBase = colorForType('IFCCOLUMN')
  const trianglesBefore = provider.stats().triangles
  const indexAttribute = mesh.geometry.getIndex()

  provider.applyHighlight('41')
  assertColor(colorAt(mesh, 0), wallBase, '未选中的 40 保持基础色')
  assertColor(colorAt(mesh, 3), HIGHLIGHT_RED, '选中的 41 涂高亮色')
  assert.deepEqual(provider.highlightStats().highlighted, ['41'])
  assert.equal(
    modelGroup().children.some((child) => String(child.type) === 'Box3Helper'),
    false,
    '不应再创建选中包围盒',
  )
  assert.equal(mesh.geometry.getIndex(), indexAttribute, '高亮不替换 index buffer')
  assert.equal(provider.stats().triangles, trianglesBefore, '高亮不重建几何')

  // 多选：两个构件同时高亮。
  provider.applyHighlight(['40', '41'])
  assertColor(colorAt(mesh, 0), HIGHLIGHT_RED, '40 也高亮')
  assertColor(colorAt(mesh, 3), HIGHLIGHT_RED, '41 仍高亮')
  assert.deepEqual(provider.highlightStats().highlighted.sort(), ['40', '41'])

  // 幂等：同一选择重复调用不重复写 attribute（不制造无意义重绘）。
  const version = mesh.geometry.getAttribute('color').version
  const renders = renderCount()
  provider.applyHighlight(['40', '41'])
  assert.equal(mesh.geometry.getAttribute('color').version, version, '同一选择不应重复改颜色')
  assert.equal(renderCount(), renders, '没有变化就不请求重绘')

  provider.applyHighlight(null)
  assertColor(colorAt(mesh, 0), wallBase, '清除后 40 恢复基础色')
  assertColor(colorAt(mesh, 3), columnBase, '清除后 41 恢复基础色')
  assert.deepEqual(provider.highlightStats().highlighted, [])
})

test('v2：boxCandidates 逐 chunk 返回 AABB（同一构件的多个 chunk 都保留）', () => {
  const view = {}
  const { provider } = createProvider({ getView: () => view })
  const page = {
    format: 'BIFC2',
    // 三个三角形：40 两个 chunk（x∈[0,3]），41 一个（x∈[5,6]）。
    positions: new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      2, 0, 0, 3, 0, 0, 2, 1, 0,
      5, 0, 0, 6, 0, 0, 5, 1, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    chunks: [
      { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
      { elementId: '40', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3, color: null },
      { elementId: '41', vertexStart: 6, vertexCount: 3, indexStart: 6, indexCount: 3, color: null },
    ],
  }
  provider.setPages([page], sampleIndex())
  const candidates = provider.boxCandidates()
  assert.equal(candidates.length, 3, '三个 chunk 各一个候选（同一构件不合并）')
  assert.deepEqual(
    candidates.filter((candidate) => candidate.elementId === '40').map((candidate) => candidate.min[0]),
    [0, 2],
    '同一构件的两个 chunk 都保留各自的 AABB',
  )

  view.hiddenStoreys = new Set(['L1'])
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.boxCandidates().map((candidate) => candidate.elementId), ['41'])

  view.hiddenStoreys = new Set()
  view.isolatedId = '41'
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.boxCandidates().map((candidate) => candidate.elementId), ['41'])

  view.isolatedId = null
  view.hiddenElements = new Set(['40', '41'])
  provider.applyView(view, sampleIndex())
  assert.deepEqual(provider.boxCandidates(), [], '全部隐藏时没有候选')
})

test('v1：每个 chunk 的顶点色也支持高亮/恢复', () => {
  const { provider, modelMeshes } = createProvider()
  const makeChunk = (elementId) => ({
    elementId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: null,
    indices: new Uint32Array([0, 1, 2]),
    color: null,
  })
  provider.setModel([makeChunk('40'), makeChunk('41')], sampleIndex())
  const [first, second] = modelMeshes()
  provider.applyHighlight('40')
  assertColor(colorAt(first, 0), HIGHLIGHT_RED)
  assertColor(colorAt(second, 0), colorForType('IFCCOLUMN'))
  provider.applyHighlight(null)
  assertColor(colorAt(first, 0), colorForType('IFCWALL'))
})

test('v2：按属性着色改写顶点基础色；高亮/隐藏/隔离后恢复；切回类型完全还原', () => {
  const view = { hiddenElements: new Set(), isolatedId: null }
  const { provider, modelMeshes, renderCount } = createProvider({ getView: () => view })
  const propertyMode = {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
    colors: new Map([
      ['40', colorForPropertyValue('true')],
      ['41', colorForPropertyValue('false')],
    ]),
  }
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()

  // 先选中 41 再切模式：选中高亮保持；未选中构件立即换成属性色。
  provider.applyHighlight('41')
  assertColor(colorAt(mesh, 3), HIGHLIGHT_RED)
  assert.equal(provider.setPropertyColorMode(propertyMode), true)
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'))
  assertColor(colorAt(mesh, 3), HIGHLIGHT_RED, '切模式不能把选中高亮冲掉')
  assert.equal(provider.highlightStats().colorMode, 'property')
  assert.deepEqual(provider.highlightStats().colorRule, {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })

  // 清除选中恢复属性基础色。
  provider.applyHighlight(null)
  assertColor(colorAt(mesh, 3), colorForPropertyValue('false'))

  // 高亮 40 后隐藏：隐藏的选中构件必须回属性基础色；恢复显示后高亮回来。
  provider.applyHighlight('40')
  view.hiddenElements = new Set(['40'])
  provider.applyView(view, sampleIndex())
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'), '隐藏的选中构件不能留高亮')
  assert.equal(mesh.visible, true)

  // 隔离到未选中的 41：两者都显示各自属性基础色。
  view.hiddenElements = new Set()
  view.isolatedId = '41'
  provider.applyView(view, sampleIndex())
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'))
  assertColor(colorAt(mesh, 3), colorForPropertyValue('false'))
  view.isolatedId = null
  provider.applyView(view, sampleIndex())
  assertColor(colorAt(mesh, 0), HIGHLIGHT_RED, '取消隔离后选中的 40 重新高亮')
  provider.applyHighlight(null)
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'))

  // 切回类型着色：基础色完全还原，并触发重绘。
  const renders = renderCount()
  provider.setPropertyColorMode(null)
  assertColor(colorAt(mesh, 0), colorForType('IFCWALL'))
  assertColor(colorAt(mesh, 3), colorForType('IFCCOLUMN'))
  assert.ok(renderCount() > renders)
  assert.equal(provider.highlightStats().colorMode, 'type')
})

test('v2：属性模式下新到页直接按当前模式上色；映射缺失的构件用未着色中性色', () => {
  const { provider, modelMeshes } = createProvider()
  const colors = new Map([['40', colorForPropertyValue('true')]])
  provider.setPropertyColorMode({
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
    colors,
  })
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'))
  assertColor(colorAt(mesh, 3), PROPERTY_UNSET_COLOR, '颜色映射里没有 41 → 属性缺失中性色')

  // 第二页在模式已生效后入场景：buildPage 必须直接使用属性模式。
  provider.setPages([samplePage(), samplePage()], sampleIndex())
  const meshes = modelMeshes()
  assert.equal(meshes.length, 2)
  assertColor(colorAt(meshes[1], 0), colorForPropertyValue('true'))
  assertColor(colorAt(meshes[1], 3), PROPERTY_UNSET_COLOR)
})

test('v2：按属性模式覆盖 IFC 显式色，切回类型后恢复显式色', () => {
  const page = samplePage()
  page.chunks[0].color = [0.1, 0.2, 0.3]
  const { provider, modelMeshes } = createProvider()
  provider.setPages([page], sampleIndex())
  const [mesh] = modelMeshes()
  assertColor(colorAt(mesh, 0), [0.1, 0.2, 0.3], '类型模式保留 IFC 显式色')

  provider.setPropertyColorMode({
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
    colors: new Map([['40', colorForPropertyValue('true')]]),
  })
  assertColor(colorAt(mesh, 0), colorForPropertyValue('true'), '属性模式不被 IFC 原色混掉')
  assertColor(colorAt(mesh, 3), PROPERTY_UNSET_COLOR)

  provider.setPropertyColorMode(null)
  assertColor(colorAt(mesh, 0), [0.1, 0.2, 0.3], '切回类型恢复显式色')
  assertColor(colorAt(mesh, 3), colorForType('IFCCOLUMN'))
})

test('v1：按属性着色覆盖显式 IFC 色，切回类型后显式色与类型色都恢复', () => {
  const { provider, modelMeshes } = createProvider()
  const explicit = [0.1, 0.2, 0.3]
  const makeChunk = (elementId, color) => ({
    elementId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: null,
    indices: new Uint32Array([0, 1, 2]),
    color,
  })
  provider.setModel([makeChunk('40', explicit), makeChunk('41', null)], sampleIndex())
  const [first, second] = modelMeshes()
  assertColor(colorAt(first, 0), explicit)
  assertColor(colorAt(second, 0), colorForType('IFCCOLUMN'))

  provider.setPropertyColorMode({
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
    colors: new Map([
      ['40', colorForPropertyValue('true')],
      ['41', colorForPropertyValue('false')],
    ]),
  })
  assertColor(colorAt(first, 0), colorForPropertyValue('true'))
  assertColor(colorAt(second, 0), colorForPropertyValue('false'))

  provider.applyHighlight('40')
  assertColor(colorAt(first, 0), HIGHLIGHT_RED)
  provider.applyHighlight(null)
  assertColor(colorAt(first, 0), colorForPropertyValue('true'))

  provider.setPropertyColorMode(null)
  assertColor(colorAt(first, 0), explicit, '显式 IFC 色在类型模式下要恢复')
  assertColor(colorAt(second, 0), colorForType('IFCCOLUMN'))
})

test('v1：旧服务端 chunk 仍每 chunk 一个 mesh，faceIndex 缺省也能拾取', () => {
  const { provider, modelMeshes } = createProvider()
  const chunks = [
    {
      elementId: '40',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: null,
      indices: new Uint32Array([0, 1, 2]),
      color: null,
    },
    {
      elementId: '41',
      positions: new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]),
      normals: null,
      indices: new Uint32Array([0, 1, 2]),
      color: null,
    },
  ]
  provider.setModel(chunks, sampleIndex())
  assert.equal(provider.stats().meshes, 2)
  const [first, second] = modelMeshes()
  assert.deepEqual(provider.resolve({ object: first }), { kind: 'element', id: '40' })
  assert.deepEqual(provider.resolve({ object: second }), { kind: 'element', id: '41' })
})

test('分帧建页结束后回调 onUpdate（视口用它刷新状态条，不必等下一次 store commit）', () => {
  const updates = []
  const { provider } = createProvider({ onUpdate: () => updates.push('update') })
  provider.setPages([samplePage()], sampleIndex())
  assert.equal(updates.length, 1)
  assert.equal(provider.stats().meshes, 1)
  assert.equal(provider.stats().triangles, 2)
})

test('分帧：单帧预算用尽后剩余页排到下一帧，不一次阻塞主线程', () => {
  const frames = []
  let tick = 0
  const { provider, modelMeshes } = createProvider({
    scheduleFrame: (callback) => {
      frames.push(callback)
      return frames.length
    },
    now: () => {
      tick += 10
      return tick
    },
  })
  provider.setPages([samplePage(), samplePage()], sampleIndex())
  assert.equal(frames.length, 1, '入队后只调度一帧')
  assert.equal(provider.stats().meshes, 0, 'setPages 本身不建几何')

  frames.shift()()
  assert.equal(provider.stats().meshes, 1, '第一帧只建到预算上限')
  assert.equal(frames.length, 1, '剩余页应继续排队')
  assert.equal(modelMeshes().length, 1)

  frames.shift()()
  assert.equal(provider.stats().meshes, 2)
  assert.equal(frames.length, 0)
})

test('多链接：provider id 可指定，setVisible 控制 group/拾取/包围盒', () => {
  const { provider, modelGroup, scene } = createProvider({ id: 'bio-plugin-bim.model:lnk-2' })
  assert.equal(provider.id, 'bio-plugin-bim.model:lnk-2')
  provider.setPages([samplePage()], sampleIndex())
  assert.equal(provider.stats().meshes, 1)
  assert.equal(modelGroup().visible, true)
  assert.equal(provider.visibleBounds() !== null, true)
  assert.equal(provider.bounds().length, 1)
  assert.equal(provider.pickables().length, 1)
  assert.equal(provider.boxCandidates().length, 2)

  // 链接级隐藏：group 不可见，且拾取/框选/缩放都当"没有内容"。
  provider.setVisible(false)
  assert.equal(modelGroup().visible, false)
  assert.equal(provider.visibleBounds(), null)
  assert.deepEqual(provider.bounds(), [])
  assert.deepEqual(provider.pickables(), [])
  assert.deepEqual(provider.boxCandidates(), [])
  assert.equal(provider.highlightStats().visible, false)

  // 重新显示：页仍按原过滤状态可见（不重建几何）。
  provider.setVisible(true)
  assert.equal(modelGroup().visible, true)
  assert.equal(modelGroup().children.filter((child) => child.isMesh).length, 1)
  provider.dispose()
  assert.ok(scene !== null)
})

test('LRU/资源释放：setPages 身份对账删页，释放 geometry 并减少 mesh/draw call', () => {
  const { provider, ownership, modelGroup } = createProvider()
  const index = sampleIndex()
  const first = singlePage('40', 0)
  const second = singlePage('41', 2)
  provider.setPages([first, second], index)
  assert.equal(provider.stats().meshes, 2)
  assert.equal(provider.stats().drawCalls, 2, '合并页架构一页一个 draw call')
  const before = ownership.size

  // 模拟 store 的 LRU：移除第二页，只保留第一页。
  provider.setPages([first], index)
  assert.equal(provider.stats().meshes, 1)
  assert.equal(provider.stats().pages, 1)
  assert.equal(provider.stats().drawCalls, 1)
  assert.equal(modelGroup().children.filter((child) => child.isMesh).length, 1)
  assert.ok(ownership.size < before, '被移除页的 geometry 已从 ownership 释放')
  assert.deepEqual(provider.boxCandidates().map((item) => item.elementId), ['40'])
})

test('三角预算：超限降级为包围盒并如实报告；调高预算或删页后恢复完整几何', () => {
  const { provider } = createProvider({ triangleBudget: 100 })
  const index = sampleIndex()
  provider.setPages([samplePage()], index)
  assert.equal(provider.stats().sourceTriangles, 2)
  assert.equal(provider.stats().degraded, false, '预算内不降级')

  // 用更小预算验证降级：一页两个 chunk，每个 chunk 一个包围盒。
  assert.equal(provider.setTriangleBudget(1), true)
  const budgeted = provider.stats()
  assert.equal(budgeted.degraded, true)
  assert.equal(budgeted.budget, 1)
  assert.equal(budgeted.sourceTriangles, 2)
  assert.equal(budgeted.triangles, 24, '2 个 chunk × 12 三角形包围盒')
  assert.equal(budgeted.meshes, 1, '降级不拆 mesh，仍是一页一个 draw call')
  // 拾取仍按面号映射回构件；每个盒子 12 个面。
  const [firstMesh] = provider.pickables()
  assert.deepEqual(provider.resolve({ object: firstMesh, faceIndex: 0 }), { kind: 'element', id: '40' })
  assert.deepEqual(provider.resolve({ object: firstMesh, faceIndex: 12 }), { kind: 'element', id: '41' })
  // 包围盒 AABB 与源 chunk 一致（缩放到选择仍正确）。
  assert.deepEqual(provider.elementBounds('41').min.toArray(), [2, 0, 0])
  assert.deepEqual(provider.elementBounds('41').max.toArray(), [3, 1, 0])

  // 调高预算：恢复完整三角形，且不伪造"仍然降级"。
  assert.equal(provider.setTriangleBudget(100), true)
  const recovered = provider.stats()
  assert.equal(recovered.degraded, false)
  assert.equal(recovered.triangles, 2)
  assert.equal(recovered.sourceTriangles, 2)

  // 两页合计 4 个三角形、预算 3 → 降级；删除一页后回到预算内自动恢复。
  provider.setTriangleBudget(3)
  const first = samplePage()
  const second = samplePage()
  provider.setPages([first, second], index)
  assert.equal(provider.stats().degraded, true)
  assert.equal(provider.stats().sourceTriangles, 4)
  provider.setPages([first], index)
  const afterRemoval = provider.stats()
  assert.equal(afterRemoval.degraded, false, '删页后预算重新满足应恢复完整几何')
  assert.equal(afterRemoval.triangles, 2)
  assert.equal(afterRemoval.sourceTriangles, 2)
  assert.equal(afterRemoval.meshes, 1)
})
