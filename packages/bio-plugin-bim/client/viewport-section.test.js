/**
 * 剖切与真实 scene-provider / 内核接线测试（Node + three，不需要 WebGL）。
 *
 * 覆盖：状态 → 裁剪平面 → 所有链接材质挂载；关闭清理；翻转/偏移更新同一
 * 材质上的平面；剖切开启后新链接/新页继承；dispose 幂等清理。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import { createBimSceneProvider } from './scene-provider.js'
import { createViewportSection } from './viewport-section.js'

function makeOwnership() {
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
      ['41', { id: '41', type: 'IFCCOLUMN', storeyId: 'L1' }],
    ]),
  }
}

function samplePage(offset = 0) {
  return {
    format: 'BIFC2',
    positions: new Float32Array([
      offset, 0, 0, offset + 1, 0, 0, offset, 1, 0,
      offset + 2, 0, 0, offset + 3, 0, 0, offset + 2, 1, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    chunks: [
      { elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
      { elementId: '41', vertexStart: 3, vertexCount: 3, indexStart: 3, indexCount: 3, color: null },
    ],
  }
}

function createProviderIn({ scene, ownership, providers, section, id }) {
  const provider = createBimSceneProvider({
    id,
    getView: () => ({}),
    scheduleFrame: (callback) => {
      callback()
      return 0
    },
    now: () => 0,
    onMaterial: (material) => section.attach(material),
  })
  provider.build({ scene, ownership, requestRender() {} })
  providers.set(id, provider)
  return provider
}

function sectionPlaneOf(material) {
  assert.ok(Array.isArray(material.clippingPlanes), '材质应挂裁剪平面数组')
  assert.equal(material.clippingPlanes.length, 1)
  return material.clippingPlanes[0]
}

function helperPresent(scene) {
  return scene.children.some((child) => child?.name === 'bio-section-plane')
}

test('启用剖切：全部已加载链接的模型材质都挂上同一裁剪平面，辅助示意面不裁', () => {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  const providers = new Map()
  const section = createViewportSection({ scene, providers, helper: true })
  const arch = createProviderIn({ scene, ownership, providers, section, id: 'arch' })
  const struct = createProviderIn({ scene, ownership, providers, section, id: 'struct' })
  const index = sampleIndex()
  arch.setPages([samplePage(0)], index)
  struct.setPages([samplePage(10)], index)

  const info = section.apply({ enabled: true, axis: 'y', offset: 3, flipped: false })
  assert.equal(info.enabled, true)
  assert.equal(info.planeCount, 1)
  assert.equal(info.clippedMaterialCount, 2, '两条链接的模型材质都应被裁')
  assert.equal(info.helperVisible, true)

  const archMaterial = arch.materials()[0]
  const structMaterial = struct.materials()[0]
  assert.notEqual(archMaterial, structMaterial, '每链接各有一份共享材质')
  for (const material of [archMaterial, structMaterial]) {
    const plane = sectionPlaneOf(material)
    assert.deepEqual(plane.normal.toArray(), [0, 1, 0], '水平剖切法向是 BIM 的向上轴 Y')
    assert.equal(plane.constant, -3)
  }

  const helper = scene.children.find((child) => child?.name === 'bio-section-plane')
  assert.ok(helper !== undefined, '应画剖切面示意')
  const helperMaterials = []
  helper.traverse((object) => {
    const material = object?.material
    if (Array.isArray(material)) helperMaterials.push(...material)
    else if (material !== undefined && material !== null) helperMaterials.push(material)
  })
  assert.ok(helperMaterials.length > 0)
  for (const material of helperMaterials) {
    assert.equal(material.clippingPlanes ?? null, null, '示意面/辅助物不参与裁剪')
  }

  arch.dispose()
  struct.dispose()
  section.dispose()
  ownership.dispose()
})

test('关闭剖切：材质裁剪面清成 null、示意面摘掉；再次开启保留偏移/翻转', () => {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  const providers = new Map()
  const section = createViewportSection({ scene, providers, helper: true })
  const provider = createProviderIn({ scene, ownership, providers, section, id: 'arch' })
  provider.setPages([samplePage()], sampleIndex())
  const material = provider.materials()[0]

  const state = { enabled: true, axis: 'y', offset: 4.5, flipped: true }
  section.apply(state)
  const opened = sectionPlaneOf(material)
  assert.deepEqual(opened.normal.toArray(), [0, -1, 0])
  assert.equal(helperPresent(scene), true)

  const closed = section.apply({ ...state, enabled: false })
  assert.equal(closed.enabled, false)
  assert.equal(closed.planeCount, 0)
  assert.equal(closed.clippedMaterialCount, 0)
  assert.equal(closed.helperVisible, false)
  assert.equal(material.clippingPlanes, null, '关闭后不能留下旧裁剪平面')
  assert.equal(helperPresent(scene), false, '关闭后摘掉示意面')

  // 再次开启仍是原来的位置/方向（offset/flip 在关闭期间保留）。
  const reopened = section.apply(state)
  assert.equal(reopened.planeCount, 1)
  const plane = sectionPlaneOf(material)
  assert.deepEqual(plane.normal.toArray(), [0, -1, 0])
  assert.equal(plane.constant, 4.5, '翻转后法向反号、constant = -(normal·origin)')

  provider.dispose()
  section.dispose()
  ownership.dispose()
})

test('调整偏移/方向/翻转：同一材质保持 1 个裁剪平面，平面随状态更新', () => {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  const providers = new Map()
  const section = createViewportSection({ scene, providers })
  const provider = createProviderIn({ scene, ownership, providers, section, id: 'arch' })
  provider.setPages([samplePage()], sampleIndex())
  const material = provider.materials()[0]

  section.apply({ enabled: true, axis: 'y', offset: 3, flipped: false })
  assert.equal(sectionPlaneOf(material).constant, -3)

  section.apply({ enabled: true, axis: 'y', offset: 8, flipped: false })
  const moved = sectionPlaneOf(material)
  assert.deepEqual(moved.normal.toArray(), [0, 1, 0])
  assert.equal(moved.constant, -8)

  section.apply({ enabled: true, axis: 'y', offset: 8, flipped: true })
  const flipped = sectionPlaneOf(material)
  assert.deepEqual(flipped.normal.toArray(), [0, -1, 0])
  assert.equal(flipped.constant, 8)

  section.apply({ enabled: true, axis: 'x', offset: 2, flipped: false })
  const directional = sectionPlaneOf(material)
  assert.deepEqual(directional.normal.toArray(), [1, 0, 0])
  assert.equal(directional.constant, -2)
  assert.equal(section.info().clippedMaterialCount, 1, '换向/移动不重复挂材质')

  provider.dispose()
  section.dispose()
  ownership.dispose()
})

test('继承：剖切开启后新建链接、新建几何页都自动带当前裁剪平面', () => {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  const providers = new Map()
  const section = createViewportSection({ scene, providers })
  const first = createProviderIn({ scene, ownership, providers, section, id: 'arch' })
  const index = sampleIndex()
  const page1 = samplePage(0)
  first.setPages([page1], index)
  section.apply({ enabled: true, axis: 'y', offset: 2, flipped: false })
  assert.equal(section.info().clippedMaterialCount, 1)

  // 同一链接追加一页：共用 provider 的共享材质，直接继承裁剪面。
  const page2 = samplePage(20)
  first.setPages([page1, page2], index)
  assert.equal(first.stats().meshes, 2)
  const firstMeshes = scene
    .children.find((child) => child?.name === 'BIM 模型')
    .children.filter((child) => child.isMesh)
  assert.equal(firstMeshes.length, 2)
  for (const mesh of firstMeshes) {
    assert.equal(mesh.material, first.materials()[0])
    assert.equal(sectionPlaneOf(mesh.material).constant, -2)
  }

  // 新链接（材质在剖切已开启后才创建）通过 onMaterial 继承。
  const second = createProviderIn({ scene, ownership, providers, section, id: 'struct' })
  second.setPages([samplePage(30)], index)
  const secondMaterial = second.materials()[0]
  assert.equal(sectionPlaneOf(secondMaterial).constant, -2, '新链接材质继承当前剖切')
  assert.equal(section.info().clippedMaterialCount, 2)

  first.dispose()
  second.dispose()
  section.dispose()
  ownership.dispose()
})

test('dispose：清掉裁剪面、摘示意面、幂等，且不释放模型材质', () => {
  const scene = new THREE.Scene()
  const ownership = makeOwnership()
  const providers = new Map()
  const section = createViewportSection({ scene, providers, helper: true })
  const provider = createProviderIn({ scene, ownership, providers, section, id: 'arch' })
  provider.setPages([samplePage()], sampleIndex())
  const material = provider.materials()[0]
  section.apply({ enabled: true, axis: 'y', offset: 1, flipped: false })
  assert.equal(helperPresent(scene), true)
  assert.equal(material.clippingPlanes.length, 1)

  section.dispose()
  assert.equal(material.clippingPlanes, null, 'dispose 清材质裁剪面')
  assert.equal(helperPresent(scene), false)
  assert.equal(section.info().disposed, true)
  assert.equal(section.info().planeCount, 0)
  assert.doesNotThrow(() => section.dispose(), '重复 dispose 幂等')
  assert.equal(provider.materials()[0], material, '材质归 provider/ownership 管理，内核不释放')

  provider.dispose()
  ownership.dispose()
})
