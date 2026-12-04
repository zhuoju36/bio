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
  })
  provider.build({ scene, ownership, requestRender() { renders += 1 } })
  const modelGroup = () => scene.children.find((child) => child.name === 'BIM 模型')
  const modelMeshes = () => modelGroup().children.filter((child) => child.isMesh)
  return { scene, ownership, provider, modelGroup, modelMeshes, renderCount: () => renders }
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

test('v2：逐构件隐藏参与可见性过滤，恢复后索引回到完整', () => {
  const view = { hiddenElements: new Set() }
  const { provider, modelMeshes, modelGroup, renderCount } = createProvider({ getView: () => view })
  provider.setPages([samplePage()], sampleIndex())
  const [mesh] = modelMeshes()
  assert.equal(mesh.geometry.getIndex().count, 6)

  // 隐藏 40：只保留 41 的三角形；拾取 40 也不返回。
  view.hiddenElements = new Set(['40'])
  const rendersBefore = renderCount()
  provider.applyView(view, sampleIndex())
  assert.ok(renderCount() > rendersBefore, '可见性变化必须请求重绘（否则画面停在旧帧）')
  provider.applyHighlight('40')
  assert.equal(mesh.geometry.getIndex().count, 3)
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), { kind: 'element', id: '41' })
  assert.equal(provider.resolve({ object: mesh, faceIndex: 1 }), null)
  assert.equal(mesh.visible, true, '只隐藏一个构件时整页仍可见')
  const helper = modelGroup().children.find((child) => String(child.type) === 'Box3Helper')
  assert.equal(helper.visible, false, '隐藏的构件不应再画选中包围盒')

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

test('v2：选中用包围盒高亮（不依赖独立 mesh 改材质）', () => {
  const { provider, modelGroup } = createProvider()
  provider.setPages([samplePage()], sampleIndex())
  provider.applyHighlight('41')
  const helper = modelGroup().children.find((child) => String(child.type) === 'Box3Helper')
  assert.ok(helper !== undefined, '高亮 helper 应挂在模型组下')
  assert.equal(helper.visible, true)
  assert.deepEqual(helper.box.min.toArray(), [2, 0, 0])
  assert.deepEqual(helper.box.max.toArray(), [3, 1, 0])

  provider.applyHighlight(null)
  assert.equal(helper.visible, false)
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
