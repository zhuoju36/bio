/**
 * 剖切内核的契约测试（Node，无 WebGL；three 的 Plane / 材质对象是纯数据）。
 *
 * 覆盖：
 *  - 状态数学：offset 沿未翻转法向、flip 只改法向、constant 与 three
 *    `THREE.Plane` 口径一致、畸形输入不抛异常；
 *  - `sectionOffsetLimits` 的半对角线口径；
 *  - `createSection` 生命周期的启用/方向/位置/翻转/关闭、材质挂载、
 *    示意面增删、释放幂等。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  DEFAULT_SECTION_COLORS,
  SECTION_OFFSET_LIMIT,
  createSection,
  createSectionState,
  normalizeSectionState,
  sectionOffsetLimits,
  sectionPlaneDescriptor,
  sectionPlaneFromDirection,
  sectionPlaneFromPlane,
  sectionPlanes,
} from './section.ts'

/** 一个正交工作平面：World XY（origin [0,0,2]，法向 +Z）。 */
const WORLD_XY = Object.freeze({
  origin: [0, 0, 2] as const,
  normal: [0, 0, 1] as const,
})

test('createSectionState：缺省关闭但保留 offset/flip 位置参数', () => {
  const state = createSectionState()
  assert.deepEqual(state, {
    enabled: false,
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    constant: 0,
    offset: 0,
    flipped: false,
  })
})

test('sectionPlaneFromPlane：offset 沿未翻转法向，flip 只改保留侧', () => {
  const base = sectionPlaneFromPlane(WORLD_XY, 0, false)
  assert.equal(base.enabled, true)
  assert.deepEqual(base.origin, [0, 0, 2], 'offset 0 时原点=平面原点')
  assert.deepEqual(base.normal, [0, 0, 1])
  assert.ok(Math.abs(base.constant - -2) < 1e-12, 'constant = -(normal·origin)')
  const plane = new THREE.Plane(new THREE.Vector3(...base.normal), base.constant)
  assert.ok(Math.abs(plane.distanceToPoint(new THREE.Vector3(0, 0, 5)) - 3) < 1e-12)

  const shifted = sectionPlaneFromPlane(WORLD_XY, 1.5, false)
  assert.deepEqual(shifted.origin, [0, 0, 3.5], 'offset 沿 +Z 平移')
  assert.equal(shifted.offset, 1.5)

  const flipped = sectionPlaneFromPlane(WORLD_XY, 1.5, true)
  assert.deepEqual(flipped.origin, [0, 0, 3.5], 'flip 不移动平面')
  assert.deepEqual(flipped.normal, [0, 0, -1], 'flip 只改法向')
  assert.ok(Math.abs(flipped.constant - 3.5) < 1e-12)
  assert.equal(flipped.flipped, true)
  assert.equal(flipped.offset, 1.5)

  // 倾斜工作平面（法向 [0,1,0]，原点 [1,0,0]）：offset 沿 +Y。
  const slope = sectionPlaneFromPlane({ origin: [1, 0, 0], normal: [0, 2, 0] }, 2, false)
  assert.deepEqual(slope.normal, [0, 1, 0], '法向先单位化')
  assert.deepEqual(slope.origin, [1, 2, 0])

  // 畸形输入回退 World XY，不抛异常。
  const broken = sectionPlaneFromPlane({ origin: [Number.NaN, 0, 0], normal: [0, 0, 0] }, Number.NaN, false)
  assert.deepEqual(broken.origin, [0, 0, 0])
  assert.deepEqual(broken.normal, [0, 0, 1])
  assert.equal(broken.offset, 0)
  assert.deepEqual(sectionPlaneFromPlane(null, 0, false).normal, [0, 0, 1])
})

test('sectionPlaneFromDirection / normalizeSectionState：方向+位置直接构造并重算 constant', () => {
  const state = sectionPlaneFromDirection([0, 0, 4], [0, 0, 1])
  assert.deepEqual(state.normal, [0, 0, 1])
  assert.deepEqual(state.origin, [0, 0, 1])
  assert.equal(state.enabled, true)
  assert.ok(Math.abs(state.constant - -1) < 1e-12)
  const disabled = sectionPlaneFromDirection([1, 0, 0], [5, 0, 0], { enabled: false })
  assert.equal(disabled.enabled, false)
  assert.deepEqual(disabled.normal, [1, 0, 0])

  // normalize 只信 origin/normal/offset/flipped；constant 一律重算。
  const normalized = normalizeSectionState({
    enabled: true,
    origin: [0, 0, 3],
    normal: [0, 0, 2],
    constant: 999,
    offset: 1,
    flipped: true,
  })
  assert.equal(normalized.constant, -3)
  assert.deepEqual(normalized.normal, [0, 0, 1])
  assert.equal(normalized.offset, 1)
  assert.equal(normalized.flipped, true)
  assert.deepEqual(normalizeSectionState(null), createSectionState())
  // -0 归一成 0。
  const zeros = sectionPlaneFromDirection([0, 0, 1], [-0, -0, -0])
  assert.ok(zeros.origin.every((value) => Object.is(value, 0)))
})

test('sectionPlanes：关闭/畸形返回空数组；开启返回一个 THREE.Plane', () => {
  assert.deepEqual(sectionPlanes(null), [])
  assert.deepEqual(sectionPlanes(createSectionState()), [])
  const planes = sectionPlanes(sectionPlaneFromPlane(WORLD_XY, 0, false))
  assert.equal(planes.length, 1)
  const descriptor = sectionPlaneDescriptor(planes[0]!)
  assert.deepEqual(descriptor.normal, [0, 0, 1])
  assert.equal(descriptor.constant, -2)
})

test('sectionOffsetLimits：半对角线 / 截到 ±50 / 空盒满量程', () => {
  const small = sectionOffsetLimits({ min: [-1, -1, -1], max: [1, 1, 1] })
  assert.ok(Math.abs(small.max - Math.min(SECTION_OFFSET_LIMIT, Math.sqrt(12) / 2)) < 1e-3)
  assert.equal(small.min, -small.max)
  const large = sectionOffsetLimits({ min: [-100, -100, -100], max: [100, 100, 100] })
  assert.deepEqual(large, { min: -SECTION_OFFSET_LIMIT, max: SECTION_OFFSET_LIMIT })
  const degenerate = sectionOffsetLimits({ min: [0, 0, 0], max: [0, 0, 0] })
  assert.deepEqual(degenerate, { min: -0.5, max: 0.5 }, '点模型仍有 0.5 m 可操作范围')
  assert.deepEqual(sectionOffsetLimits(null), {
    min: -SECTION_OFFSET_LIMIT,
    max: SECTION_OFFSET_LIMIT,
  })
  const box = new THREE.Box3(new THREE.Vector3(-1, -2, -3), new THREE.Vector3(1, 2, 3))
  assert.ok(sectionOffsetLimits(box).max > 0)
})

test('createSection：启用/方向/位置/翻转/关闭 与示意面生命周期', () => {
  const scene = new THREE.Scene()
  const materials = [
    new THREE.MeshBasicMaterial(),
    new THREE.MeshBasicMaterial(),
  ]
  const section = createSection({
    scene,
    materials: () => materials,
    helperSize: 10,
    colors: DEFAULT_SECTION_COLORS,
  })
  assert.equal(scene.children.length, 0, '关闭时不建示意面')
  assert.equal(materials[0]!.clippingPlanes, null)

  // 启用：一个平面、两个材质挂上、示意面出现。
  let info = section.apply(sectionPlaneFromPlane(WORLD_XY, 0, false))
  assert.equal(info.enabled, true)
  assert.equal(info.planeCount, 1)
  assert.equal(info.clippedMaterialCount, 2)
  assert.equal(info.helperVisible, true)
  assert.equal(scene.children.length, 1)
  assert.equal(scene.children[0]!.name, 'bio-section-plane')
  assert.equal((materials[0]!.clippingPlanes as THREE.Plane[] | null)?.length, 1)
  // 示意面本身不挂裁剪平面（否则会被自己裁掉）。
  const helperMaterial = (scene.children[0] as THREE.Group).children[0] as THREE.Mesh
  const helperMaterialValue = helperMaterial.material as THREE.MeshBasicMaterial
  assert.equal(helperMaterialValue.clippingPlanes ?? null, null)

  // 换方向：法向翻转的是状态，材质数量不变（不触发重编译也能工作）。
  info = section.setDirection([0, 1, 0])
  assert.deepEqual(info.normal, [0, 1, 0])
  assert.equal(info.planeCount, 1)
  assert.equal(info.clippedMaterialCount, 2)
  // 示意面朝向跟着法向走。
  const helper = scene.children[0] as THREE.Group
  const up = new THREE.Vector3(0, 0, 1).applyQuaternion(helper.quaternion)
  assert.ok(Math.abs(up.y - 1) < 1e-9)

  // 移位置 + 偏移：origin 沿法向移动。
  info = section.setPosition([0, 0, 5])
  assert.deepEqual(info.origin, [0, 0, 5])
  info = section.setOffset(2)
  assert.deepEqual(info.origin, [0, 2, 5], 'offset 沿未翻转法向（+Y）')
  assert.equal(info.offset, 2)

  // 翻转到另一侧：法向取反，constant 重算。
  info = section.flip(true)
  assert.deepEqual(info.normal, [0, -1, 0])
  assert.equal(info.flipped, true)
  info = section.setOffset(0)
  assert.deepEqual(info.origin, [0, 0, 5], '翻转后 offset 0 回到同一平面位置')

  // 关闭：清材质裁剪、移除示意面，planeCount 0。
  info = section.setEnabled(false)
  assert.equal(info.enabled, false)
  assert.equal(info.planeCount, 0)
  assert.equal(info.helperVisible, false)
  assert.equal(scene.children.length, 0)
  assert.equal(materials[0]!.clippingPlanes, null)
  assert.equal(info.clippedMaterialCount, 0)
  assert.equal(section.planes.length, 0)

  // 新材质创建时 attach：关闭状态下不挂。
  const fresh = new THREE.MeshBasicMaterial()
  section.attach(fresh)
  assert.equal(fresh.clippingPlanes, null)

  // 重新开启后再 attach 新材质会挂上。
  section.setEnabled(true)
  section.attach(fresh)
  assert.equal((fresh.clippingPlanes as THREE.Plane[] | null)?.length, 1)
})

test('createSection：释放清裁剪并摘示意面，幂等；材质本身不释放', () => {
  const scene = new THREE.Scene()
  const material = new THREE.MeshBasicMaterial()
  let materialDisposed = 0
  const disposeMaterial = material.dispose.bind(material)
  material.dispose = () => {
    materialDisposed += 1
    disposeMaterial()
  }
  const section = createSection({ scene, materials: () => [material] })
  section.apply(sectionPlaneFromPlane(WORLD_XY, 0, false))
  assert.equal(scene.children.length, 1)

  const helper = scene.children[0] as THREE.Group
  const helperMesh = helper.children[0] as THREE.Mesh
  let helperGeometryDisposed = 0
  const disposeGeometry = helperMesh.geometry.dispose.bind(helperMesh.geometry)
  helperMesh.geometry.dispose = () => {
    helperGeometryDisposed += 1
    disposeGeometry()
  }
  section.dispose()
  assert.equal(scene.children.length, 0)
  assert.equal(helperGeometryDisposed, 1)
  assert.equal(material.clippingPlanes, null, '释放后材质不再被裁')
  assert.equal(materialDisposed, 0, '领域层材质不被内核释放')
  assert.equal(section.info().disposed, true)
  section.dispose()
  assert.equal(helperGeometryDisposed, 1, '第二次 dispose 不重复释放')
})

test('createSection：helper:false 时只裁材质不画示意面', () => {
  const scene = new THREE.Scene()
  const material = new THREE.MeshBasicMaterial()
  const section = createSection({ scene, materials: () => [material], helper: false })
  const info = section.apply(sectionPlaneFromPlane(WORLD_XY, 0, false))
  assert.equal(info.enabled, true)
  assert.equal(info.planeCount, 1)
  assert.equal(info.helperVisible, false)
  assert.equal(scene.children.length, 0)
  assert.equal((material.clippingPlanes as THREE.Plane[] | null)?.length, 1)
  section.dispose()
})
