/**
 * BIM 场景 provider：把 `/api/ifc/geometry` 的 chunk 变成 three 网格。
 *
 * ## 只做"渲染表达"，不做业务
 *
 * - 每个 chunk = 一个 `BufferGeometry`（positions / 可选 normals / indices）；
 * - 颜色按构件**类型哈希**（M1 约定；M2 再按属性/规则着色）；
 * - 选中构件用暖色高亮（改材质颜色 + emissive，不改几何）；
 * - 楼层隐藏 / 单选 / 隔离只切 `mesh.visible`，视口不重建几何。
 *
 * ## 所有权
 *
 * provider 建的几何与材质都登记进宿主的 `ProviderOwnership`，宿主移除 provider
 * 或销毁视口时按倒序释放；provider 自己重建时先用 `ownership.release()` 释放
 * 旧资源（该 API 会顺带 dispose），避免显存只增不减。
 *
 * 几何坐标已经是世界坐标 + 米（bio-ifc 契约），所以 group 放在原点，不再乘
 * 任何矩阵；这也让"缩放到全部"直接取几何包围盒即可。
 */

import * as THREE from 'three'

import { colorForType, elementIsVisible } from './logic.js'

/** provider id：视口诊断/验收据此确认 BIM 内容确实注册进来了。 */
export const BIM_SCENE_PROVIDER_ID = 'bio-plugin-bim.model'

/** 选中高亮色（暖黄，与深色背景/类型色都区分得开）。 */
const HIGHLIGHT_COLOR = 0xffc857
const HIGHLIGHT_EMISSIVE = 0x5a3d00

/**
 * 创建 provider。
 *
 * @param {{ getView?: () => object }} options `getView` 返回当前过滤/隔离状态，
 *   用于"几何到达时按最新状态建可见性"（store 可能在 build 前就变了）。
 */
export function createBimSceneProvider(options = {}) {
  const getView = options.getView ?? (() => ({}))

  let scene = null
  let ownership = null
  let group = null
  /** elementId -> Mesh[]（一个构件可能多 chunk）。 */
  let meshesByElement = new Map()
  /** elementId -> { material, baseColor } */
  let materialByElement = new Map()
  let indexRef = null
  let selectedId = null

  function disposeResources() {
    for (const meshes of meshesByElement.values()) {
      for (const mesh of meshes) {
        if (mesh.geometry !== undefined && ownership !== null) ownership.release(mesh.geometry)
      }
    }
    for (const record of materialByElement.values()) {
      if (record.material !== undefined && ownership !== null) ownership.release(record.material)
    }
    meshesByElement = new Map()
    materialByElement = new Map()
    if (group !== null) group.clear()
  }

  function build(context) {
    scene = context.scene
    ownership = context.ownership
    group = new THREE.Group()
    group.name = 'BIM 模型'
    scene.add(group)
  }

  /**
   * 用完整 chunk 列表重建模型。
   *
   * M1 一次性重建；M2 的流式/实例化会替换本函数内部实现，但 provider 契约
   * （build/update/dispose + setModel/applyView/highlight/bounds）不变。
   */
  function setModel(chunks, index) {
    if (group === null) return
    indexRef = index ?? null
    disposeResources()
    const view = getView()
    const elements = indexRef?.elements
    const list = Array.isArray(chunks) ? chunks : []
    for (const chunk of list) {
      if (chunk === null || chunk === undefined) continue
      const elementId = String(chunk.elementId)
      const element = elements?.get(elementId)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3))
      if (chunk.normals !== undefined && chunk.normals !== null) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(chunk.normals, 3))
      } else {
        geometry.computeVertexNormals()
      }
      geometry.setIndex(new THREE.BufferAttribute(chunk.indices, 1))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      ownership?.add(geometry, `bim:${elementId}:geometry`)

      let record = materialByElement.get(elementId)
      if (record === undefined) {
        const baseColor = colorForType(element?.type ?? 'UNKNOWN')
        const material = new THREE.MeshStandardMaterial({
          color: new THREE.Color(baseColor[0], baseColor[1], baseColor[2]),
          roughness: 0.82,
          metalness: 0.04,
          side: THREE.DoubleSide,
        })
        ownership?.add(material, `bim:${elementId}:material`)
        record = { material, baseColor }
        materialByElement.set(elementId, record)
      }

      const mesh = new THREE.Mesh(geometry, record.material)
      mesh.name = `BIM 构件 #${elementId}`
      mesh.userData['elementId'] = elementId
      mesh.visible = elementIsVisible(element, view)
      group.add(mesh)
      const listForElement = meshesByElement.get(elementId) ?? []
      listForElement.push(mesh)
      meshesByElement.set(elementId, listForElement)
    }
    applyHighlight(selectedId)
  }

  /** 切换可见性（楼层隐藏/单选/隔离）。O(构件数)，不做几何重建。 */
  function applyView(view, index) {
    const elements = index?.elements ?? indexRef?.elements
    for (const [elementId, meshes] of meshesByElement) {
      const element = elements?.get(elementId)
      const visible = elementIsVisible(element, view)
      for (const mesh of meshes) mesh.visible = visible
    }
  }

  /** 选中高亮：只改被选中构件的材质，其它保持类型色。 */
  function applyHighlight(id) {
    selectedId = typeof id === 'string' ? id : null
    for (const [elementId, record] of materialByElement) {
      if (elementId === selectedId) {
        record.material.color.setHex(HIGHLIGHT_COLOR)
        record.material.emissive.setHex(HIGHLIGHT_EMISSIVE)
        record.material.emissiveIntensity = 0.9
      } else {
        record.material.color.setRGB(record.baseColor[0], record.baseColor[1], record.baseColor[2])
        record.material.emissive.setHex(0x000000)
        record.material.emissiveIntensity = 0
      }
    }
  }

  /**
   * 当前**可见**网格的包围盒；没有可见内容返回 null。
   *
   * 不用 `Box3.setFromObject(scene)`：那会把隐藏楼层也算进去，"缩放到全部"
   * 在楼层过滤后会框到看不见的东西。
   */
  function bounds() {
    if (group === null) return null
    const box = new THREE.Box3()
    let any = false
    for (const meshes of meshesByElement.values()) {
      for (const mesh of meshes) {
        if (!mesh.visible) continue
        mesh.updateMatrixWorld(true)
        box.expandByObject(mesh)
        any = true
      }
    }
    return any ? box : null
  }

  /** 当前网格/三角形计数（状态条与验收断言）。 */
  function stats() {
    let meshes = 0
    let triangles = 0
    for (const meshList of meshesByElement.values()) {
      for (const mesh of meshList) {
        meshes += 1
        const index = mesh.geometry?.getIndex?.()
        triangles += index === undefined || index === null ? 0 : index.count / 3
      }
    }
    return { meshes, triangles, elements: meshesByElement.size }
  }

  function dispose() {
    if (group !== null && scene !== null) scene.remove(group)
    // 资源由宿主 ownership 统一释放；这里只断开引用，避免 provider 被移除后
    // 仍能让迟到的 setModel 修改场景（group 已置空）。
    meshesByElement = new Map()
    materialByElement = new Map()
    group = null
    scene = null
    ownership = null
    indexRef = null
  }

  return {
    id: BIM_SCENE_PROVIDER_ID,
    build,
    setModel,
    applyView,
    applyHighlight,
    bounds,
    stats,
    dispose,
  }
}
