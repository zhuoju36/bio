/**
 * BIM 场景 provider：把 `/api/ifc/geometry` 的分页变成 three 网格。
 *
 * ## v1 / v2 两条路径
 *
 * - **v1（BIFC1，旧服务端）**：一个 chunk = 一个 `BufferGeometry` + `Mesh`。
 *   32k chunk 会产生 32k 个 draw call（M2-A 实测 FPS 0.5），只作为兼容路径。
 * - **v2（BIFC2，`merge=1&normals=0`）**：一页最多 512 个 chunk **合并成
 *   一个** `BufferGeometry` + `Mesh`。构件类型色写进 vertex color；索引区间
 *   用来做"面 → 构件"映射与楼层过滤（见 `geometry-page.js`）。
 *
 * ## 分帧入场景
 *
 * fetch 到达一页就 `setPages` 入队；真正建几何在下一帧的 pump 里做，
 * 每帧最多约 8 ms（至少 1 页），避免一次把几百页全部塞进主线程造成长任务。
 * 进度仍由 store 的状态条显示（页/ chunk 计数在 fetch 时递增）。
 *
 * ## 拾取与高亮
 *
 * 合并后不再有"每构件一个 mesh"，选中用 `Box3Helper` 画包围盒；raycast 的
 * 三角形 `faceIndex` 经 `faceElement` 找回 elementId（v1 直接读 mesh 的
 * userData）。高亮与楼层过滤都不重建整页几何。
 *
 * ## 所有权
 *
 * provider 建的几何/材质/高亮资源都登记进宿主的 `ProviderOwnership`，宿主移除
 * provider 或销毁视口时按倒序释放；provider 自己重建时用 `ownership.release()`
 * 释放旧页几何，避免显存只增不减。共享材质只登记一次，重建模型不重复创建。
 *
 * 几何坐标已经是世界坐标 + 米（bio-ifc 契约），所以 group 放在原点，不再乘
 * 任何矩阵；这也让"缩放到全部"直接取几何包围盒即可。
 */

import * as THREE from 'three'

import { colorForType, elementIsVisible } from './logic.js'
import {
  buildMergedPage,
  buildVisibleFaceMap,
  buildVisibleIndex,
  chunkBounds,
  elementIdAtFace,
  selectVisibleChunks,
} from './geometry-page.js'

/** provider id：视口诊断/验收据此确认 BIM 内容确实注册进来了。 */
export const BIM_SCENE_PROVIDER_ID = 'bio-plugin-bim.model'

/** 选中高亮色（暖黄，与深色背景/类型色都区分得开）。 */
const HIGHLIGHT_COLOR = 0xffc857

/** 单帧建页预算（ms）；至少建 1 页，保证 8 ms 的页也不会永远排队。 */
export const PAGE_BUILD_FRAME_BUDGET_MS = 8

function defaultScheduleFrame(callback) {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(callback)
  }
  // Node/无 rAF 环境：退化为宏任务，语义仍是"让出当前调用栈再建页"。
  return globalThis.setTimeout?.(callback, 0) ?? 0
}

function defaultNow() {
  return globalThis.performance?.now?.() ?? Date.now()
}

/**
 * 创建 provider。
 *
 * @param {{
 *   getView?: () => object,
 *   scheduleFrame?: (callback: () => void) => number,
 *   now?: () => number,
 * }} options
 *   `getView` 返回当前过滤/隔离状态；`scheduleFrame` / `now` 是测试注入点。
 */
export function createBimSceneProvider(options = {}) {
  const getView = options.getView ?? (() => ({}))
  const scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame
  const now = options.now ?? defaultNow

  let scene = null
  let ownership = null
  let group = null
  let requestRender = null
  let disposed = false

  /** 共享材质：所有页共用一个，避免每页一份 material/一个 shader program。 */
  let material = null
  /** 当前空间索引（elementId → element，含 storeyId）。 */
  let indexRef = null
  /** v2 页记录。 */
  let pageRecords = []
  /** v1 chunk 记录（兼容旧服务端）。 */
  let chunkRecords = []
  /** mesh → { kind:'page'|'chunk', ... }，拾取时 O(1) 找到归属。 */
  let recordByMesh = new Map()

  /** 已 enqueue 的 pages 数量（store 每次给的是同一个前缀 + 新页）。 */
  let enqueuedPages = 0
  let enqueuedFirst = null
  /** 待建页队列：fetch 已完成、几何尚未入场景。 */
  let pendingPages = []
  let pumpScheduled = false

  /** 高亮包围盒（全局复用一个，避免每次选中新建对象）。 */
  let highlightHelper = null
  let highlightBox = null
  let selectedId = null

  // ── 模型生命周期 ─────────────────────────────────────────────

  function disposeModelResources() {
    for (const record of pageRecords) {
      if (ownership !== null) ownership.release(record.geometry)
      if (group !== null) group.remove(record.mesh)
    }
    for (const record of chunkRecords) {
      if (ownership !== null) ownership.release(record.geometry)
      if (group !== null) group.remove(record.mesh)
    }
    pageRecords = []
    chunkRecords = []
    recordByMesh = new Map()
    pendingPages = []
    enqueuedPages = 0
    enqueuedFirst = null
  }

  function resetModel() {
    disposeModelResources()
    if (highlightHelper !== null) highlightHelper.visible = false
    if (highlightBox !== null) highlightBox.makeEmpty()
  }

  function ensureMaterial() {
    if (material !== null) return material
    material = new THREE.MeshStandardMaterial({
      // 每个构件一个类型色 → 写 vertex color；一页一个材质 = 一个 draw call。
      vertexColors: true,
      // normals=0 时不做 computeVertexNormals：平直着色在片元里用屏幕导数，
      // 省掉整页顶点的法线计算（24k 构件量级下这是秒级开销）。
      flatShading: true,
      roughness: 0.82,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })
    ownership?.add(material, 'bim:model:material')
    return material
  }

  function ensureHighlightHelper() {
    if (highlightHelper !== null || group === null) return highlightHelper
    highlightBox = new THREE.Box3()
    highlightHelper = new THREE.Box3Helper(highlightBox, HIGHLIGHT_COLOR)
    highlightHelper.name = 'BIM 选中高亮'
    highlightHelper.visible = false
    group.add(highlightHelper)
    if (ownership !== null) {
      ownership.add(highlightHelper.geometry, 'bim:highlight:geometry')
      ownership.add(highlightHelper.material, 'bim:highlight:material')
    }
    return highlightHelper
  }

  // ── v1：每 chunk 一个 mesh（兼容路径） ───────────────────────

  /**
   * 用完整 chunk 列表重建模型（BIFC1 旧服务端）。
   *
   * v1 保持"一 chunk 一 mesh"的旧语义；M2-A 之后只作为 fallback，不再优化。
   */
  function setModel(chunks, index) {
    if (group === null || disposed) return
    resetModel()
    indexRef = index ?? null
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
      }
      geometry.setIndex(new THREE.BufferAttribute(chunk.indices, 1))
      // 类型色写 vertex color：与 v2 共用同一个材质，切模型不重建 shader。
      const vertexCount = chunk.positions.length / 3
      const colors = new Float32Array(vertexCount * 3)
      const color = chunk.color ?? colorForType(element?.type ?? 'UNKNOWN')
      for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const offset = vertex * 3
        colors[offset] = color[0]
        colors[offset + 1] = color[1]
        colors[offset + 2] = color[2]
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      ownership?.add(geometry, `bim:${elementId}:geometry`)

      const mesh = new THREE.Mesh(geometry, ensureMaterial())
      mesh.name = `BIM 构件 #${elementId}`
      mesh.userData['elementId'] = elementId
      mesh.visible = isElementVisibleById(elementId, view, indexRef)
      group.add(mesh)
      const record = {
        kind: 'chunk',
        mesh,
        geometry,
        elementId,
        box: chunkBounds(chunk.positions, 0, vertexCount),
      }
      chunkRecords.push(record)
      recordByMesh.set(mesh, record)
    }
    applyHighlight(selectedId)
    requestRender?.()
  }

  // ── v2：一页一 mesh ─────────────────────────────────────────

  /**
   * 用 store 的页数组增量更新模型。
   *
   * `pages` 每次都是「旧页前缀 + 新页」的新数组（store 不变式）；前缀身份
   * 或 index 变了才整体重建，否则只把新页入队，让 pump 分帧建几何。
   */
  function setPages(pages, index) {
    if (group === null || disposed) return
    const list = Array.isArray(pages) ? pages : []
    let reset = index !== indexRef
    if (!reset && enqueuedPages > 0) {
      reset = list.length < enqueuedPages || list[0] !== enqueuedFirst
    }
    if (reset) {
      resetModel()
      indexRef = index ?? null
    }
    for (let offset = enqueuedPages; offset < list.length; offset += 1) {
      pendingPages.push(list[offset])
    }
    enqueuedPages = list.length
    enqueuedFirst = list[0] ?? null
    applyView(getView(), indexRef)
    requestPump()
  }

  function requestPump() {
    if (pumpScheduled || disposed || pendingPages.length === 0) return
    pumpScheduled = true
    scheduleFrame(pump)
  }

  /**
   * 一帧的建页循环：到 8 ms 就让出主线程，剩下的页下一帧继续。
   */
  function pump() {
    pumpScheduled = false
    if (disposed || group === null) {
      pendingPages = []
      return
    }
    const started = now()
    do {
      const page = pendingPages.shift()
      try {
        buildPage(page)
      } catch (error) {
        // 单页坏数据不能拖垮整个模型：跳过并留日志，后续页继续。
        console.warn('[bio-plugin-bim] 合并几何页入场景失败', error)
      }
      if (now() - started >= PAGE_BUILD_FRAME_BUDGET_MS) break
    } while (pendingPages.length > 0)

    applyView(getView(), indexRef)
    applyHighlight(selectedId)
    requestRender?.()
    if (pendingPages.length > 0) requestPump()
  }

  function buildPage(page) {
    if (page === null || page === undefined) return
    const merged = buildMergedPage(page)
    const vertexCount = merged.positions.length / 3
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(merged.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(merged.indices, 1))

    // 类型色按 chunk 的顶点区间写入 vertex color；颜色缓存按类型复用，
    // 避免每个 chunk 都算一次 FNV 哈希。
    const colors = new Float32Array(vertexCount * 3)
    const colorCache = new Map()
    for (const range of merged.ranges) {
      const type = indexRef?.elements?.get(range.elementId)?.type ?? 'UNKNOWN'
      let color = range.color
      if (color === null) {
        color = colorCache.get(type)
        if (color === undefined) {
          color = colorForType(type)
          colorCache.set(type, color)
        }
      }
      const start = range.vertexStart * 3
      const end = Math.min(colors.length, (range.vertexStart + range.vertexCount) * 3)
      for (let offset = start; offset < end; offset += 3) {
        colors[offset] = color[0]
        colors[offset + 1] = color[1]
        colors[offset + 2] = color[2]
      }
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    ownership?.add(geometry, `bim:page:${pageRecords.length}:geometry`)

    const mesh = new THREE.Mesh(geometry, ensureMaterial())
    mesh.name = `BIM 页 #${pageRecords.length}`
    mesh.visible = true
    group.add(mesh)

    const record = {
      kind: 'page',
      mesh,
      geometry,
      merged,
      fullIndexAttribute: geometry.getIndex(),
      chunkBoxes: merged.ranges.map((range) =>
        chunkBounds(merged.positions, range.vertexStart, range.vertexCount),
      ),
      viewKey: null,
      indexMode: 'full',
      // 拾取用面号映射：整页模式直接引用 merged，过滤后替换为收缩版。
      pickTarget: merged,
    }
    pageRecords.push(record)
    recordByMesh.set(mesh, record)
  }

  // ── 可见性 / 高亮 / 拾取 ────────────────────────────────────

  /**
   * 构件是否可见。
   *
   * 索引里找不到（例如非空间构件）时按**可见**处理：宁可多显示，也不要让
   * 服务端多给的几何因为"树里没有"而整页消失。
   */
  function isElementVisibleById(elementId, view, index, storeyId) {
    const element = index?.elements?.get(elementId)
    if (element !== undefined && element !== null) return elementIsVisible(element, view)
    // 索引里没有这个构件时，退回合并页自带的 storeyId（任务契约：
    // "合并页带 storeyId 时按楼层切 visible"）；两者都没有才整体可见。
    if (typeof storeyId === 'string' && storeyId !== '') {
      return elementIsVisible({ id: elementId, storeyId }, view)
    }
    return true
  }

  function viewKeyOf(view) {
    const hidden = view?.hiddenStoreys instanceof Set
      ? [...view.hiddenStoreys].sort().join(',')
      : ''
    // 逐构件隐藏也参与 key：漏掉它会让「隐藏选中」只在第一次生效，
    // 因为 applyView 会按"状态没变"直接跳过整页重算。
    const hiddenElements = view?.hiddenElements instanceof Set
      ? [...view.hiddenElements].sort().join(',')
      : ''
    return `${view?.isolatedId ?? ''}|${view?.soloStoreyId ?? ''}|${hidden}|${hiddenElements}`
  }

  function applyViewToPage(record, view) {
    const { all, none, visible } = selectVisibleChunks(
      record.merged.ranges,
      (elementId, range) => isElementVisibleById(elementId, view, indexRef, range?.storeyId),
    )
    if (none) {
      record.mesh.visible = false
      return
    }
    record.mesh.visible = true
    if (all) {
      if (record.indexMode !== 'full') {
        record.geometry.setIndex(record.fullIndexAttribute)
        record.indexMode = 'full'
      }
      record.pickTarget = record.merged
      return
    }
    // 部分构件可见：只把可见 chunk 的索引拷进过滤 buffer，mesh 仍只有一个。
    // 面号映射必须同步收缩，否则过滤后 raycast 的 faceIndex 会错位。
    const filtered = buildVisibleIndex(record.merged.indices, visible)
    record.geometry.setIndex(new THREE.BufferAttribute(filtered, 1))
    record.pickTarget = {
      faceElement: buildVisibleFaceMap(record.merged.faceElement, visible),
      elementIds: record.merged.elementIds,
    }
    record.indexMode = 'filtered'
  }

  /**
   * 切换可见性（楼层隐藏/单选/隔离）。
   *
   * v2 按 chunk 精确过滤，不重建几何；用 `viewKey` 跳过"状态没变"的重复扫描。
   */
  function applyView(view, index) {
    if (group === null || disposed) return
    if (index !== undefined) indexRef = index ?? null
    const key = viewKeyOf(view)
    let dirty = false
    for (const record of pageRecords) {
      if (record.viewKey === key) continue
      record.viewKey = key
      applyViewToPage(record, view)
      dirty = true
    }
    for (const record of chunkRecords) {
      const visible = isElementVisibleById(record.elementId, view, indexRef)
      if (record.mesh.visible !== visible) {
        record.mesh.visible = visible
        dirty = true
      }
    }
    // 宿主是按需渲染（OrbitControls change / provider 请求才画一帧）：
    // 只改 mesh.visible/index 不请求重绘，用户会看到"状态条说隐藏了、
    // 画面还是旧帧"的假成功。这是隐藏选中/楼层过滤都必须显式 request 的原因。
    if (dirty) requestRender?.()
  }

  /**
   * 一个构件的世界坐标包围盒（高亮与「缩放到选择」共用）。
   *
   * 用建页时缓存的 chunk 包围盒：24k 构件量级下若每次都扫顶点，点一次
   * 「缩放到选择」就是 O(百万顶点)；这里只做 O(chunk)。
   */
  function elementBox(id) {
    const box = new THREE.Box3()
    if (typeof id !== 'string' || id === '') return box
    for (const record of pageRecords) {
      const ranges = record.merged.ranges
      for (let index = 0; index < ranges.length; index += 1) {
        if (ranges[index].elementId !== id) continue
        const chunkBox = record.chunkBoxes[index]
        if (chunkBox === null) continue
        box.expandByPoint(new THREE.Vector3(chunkBox.min[0], chunkBox.min[1], chunkBox.min[2]))
        box.expandByPoint(new THREE.Vector3(chunkBox.max[0], chunkBox.max[1], chunkBox.max[2]))
      }
    }
    for (const record of chunkRecords) {
      if (record.elementId !== id || record.box === null) continue
      box.expandByPoint(new THREE.Vector3(record.box.min[0], record.box.min[1], record.box.min[2]))
      box.expandByPoint(new THREE.Vector3(record.box.max[0], record.box.max[1], record.box.max[2]))
    }
    return box
  }

  /** 选中高亮：用一个 Box3Helper 画构件包围盒（合并后不再改材质色）。 */
  function applyHighlight(id) {
    selectedId = typeof id === 'string' ? id : null
    if (group === null) return
    const helper = ensureHighlightHelper()
    if (helper === null) return
    if (selectedId === null) {
      const wasVisible = helper.visible
      helper.visible = false
      if (wasVisible) requestRender?.()
      return
    }
    // 构件被隐藏（逐构件/楼层/隔离过滤）时，选中包围盒也必须一起消失：
    // 否则用户点了「隐藏选中」还看到一个黄色空盒子，会以为隐藏没生效。
    if (!isElementVisibleById(selectedId, getView(), indexRef)) {
      const wasVisible = helper.visible
      helper.visible = false
      if (wasVisible) requestRender?.()
      return
    }
    const box = elementBox(selectedId)
    if (box.isEmpty()) {
      helper.visible = false
      requestRender?.()
      return
    }
    highlightBox.copy(box)
    helper.visible = true
    helper.updateMatrixWorld(true)
    requestRender?.()
  }

  /** 「缩放到选择」用：构件包围盒；没有几何（或构件不在当前模型里）返回 null。 */
  function elementBounds(id) {
    if (group === null) return null
    const box = elementBox(id)
    return box.isEmpty() ? null : box
  }

  function pickables() {
    const meshes = []
    for (const record of pageRecords) meshes.push(record.mesh)
    for (const record of chunkRecords) meshes.push(record.mesh)
    return meshes
  }

  /**
   * 拾取 AABB 粗筛（`PickProvider.bounds`）：**页级**（v1 是 chunk 级）世界 AABB。
   *
   * 为什么是页级而不是逐构件：合并后一页就是一个 mesh，raycast 的最小单位
   * 是页；页 AABB 已经能把"射线根本没穿过的页"整页剔掉（242 万三角形 /
   * 63 页点选从全量求交降到只测 1~3 页）。页内再细分需要重建索引，超出本任务。
   *
   * 几何坐标已是世界坐标（group 在原点、无变换，见文件头），所以直接用
   * `geometry.boundingBox`；隐藏页不返回（与 `pickables` / `resolve` 同口径）。
   * 页部分构件隐藏时 mesh 仍可见，AABB 仍是整页——保守但正确（多测不会错选）。
   */
  function bounds() {
    const list = []
    for (const record of pageRecords) {
      if (record.mesh.visible === false) continue
      const box = record.geometry.boundingBox
      if (box === null || box === undefined) continue
      list.push({
        object: record.mesh,
        min: [box.min.x, box.min.y, box.min.z],
        max: [box.max.x, box.max.y, box.max.z],
      })
    }
    for (const record of chunkRecords) {
      if (record.mesh.visible === false) continue
      const box = record.geometry.boundingBox
      if (box === null || box === undefined) continue
      list.push({
        object: record.mesh,
        min: [box.min.x, box.min.y, box.min.z],
        max: [box.max.x, box.max.y, box.max.z],
      })
    }
    return list
  }

  /**
   * 拾取解析：raycast 命中 mesh + faceIndex → elementId。
   *
   * v2 用 `faceElement` 面号映射；v1 mesh 本身就是构件。隐藏构件不返回
   * （`filtered` 由调用方统计，这里直接返回 null 让内核继续看下一个命中）。
   */
  function resolve(hit) {
    const object = hit?.object
    if (object === undefined || object === null) return null
    const record = recordByMesh.get(object)
    if (record === undefined || record.mesh.visible === false) return null
    let elementId
    if (record.kind === 'page') {
      if (typeof hit.faceIndex !== 'number') return null
      elementId = elementIdAtFace(record.pickTarget, hit.faceIndex)
    } else {
      elementId = record.elementId
    }
    if (elementId === null || elementId === undefined) return null
    const targetRange = record.kind === 'page'
      ? record.merged.ranges.find((item) => item.elementId === elementId)
      : undefined
    if (!isElementVisibleById(elementId, getView(), indexRef, targetRange?.storeyId)) return null
    return { kind: 'element', id: elementId }
  }

  /**
   * 当前**可见**内容的包围盒（「缩放到全部」用）；没有可见内容返回 null。
   *
   * 注意与拾取粗筛的 `bounds()` 区分：那个返回 `PickBound[]`（每个页/构件
   * 一个 AABB），这个返回一个合并后的 `Box3`。同名会撞 `PickProvider` 契约
   * （宿主把同一个对象同时注册为 scene / pick provider），所以这里叫
   * `visibleBounds()`。
   *
   * 不用 `Box3.setFromObject(scene)`：那会把隐藏楼层也算进去。v2 用建页时
   * 缓存的 chunk 包围盒，按当前可见性合并，O(chunk 数) 而不是 O(顶点数)。
   */
  function visibleBounds() {
    if (group === null) return null
    const view = getView()
    const box = new THREE.Box3()
    for (const record of pageRecords) {
      if (!record.mesh.visible) continue
      const ranges = record.merged.ranges
      for (let index = 0; index < ranges.length; index += 1) {
        const chunkBox = record.chunkBoxes[index]
        if (chunkBox === null) continue
        if (!isElementVisibleById(ranges[index].elementId, view, indexRef, ranges[index].storeyId)) continue
        box.expandByPoint(new THREE.Vector3(chunkBox.min[0], chunkBox.min[1], chunkBox.min[2]))
        box.expandByPoint(new THREE.Vector3(chunkBox.max[0], chunkBox.max[1], chunkBox.max[2]))
      }
    }
    for (const record of chunkRecords) {
      if (!record.mesh.visible || record.box === null) continue
      box.expandByPoint(new THREE.Vector3(record.box.min[0], record.box.min[1], record.box.min[2]))
      box.expandByPoint(new THREE.Vector3(record.box.max[0], record.box.max[1], record.box.max[2]))
    }
    return box.isEmpty() ? null : box
  }

  /** 当前网格/三角形计数（状态条与验收断言）。 */
  function stats() {
    const elements = new Set()
    let meshes = 0
    let triangles = 0
    for (const record of pageRecords) {
      meshes += 1
      triangles += record.merged.indices.length / 3
      for (const range of record.merged.ranges) elements.add(range.elementId)
    }
    for (const record of chunkRecords) {
      meshes += 1
      const index = record.geometry?.getIndex?.()
      triangles += index === undefined || index === null ? 0 : index.count / 3
      elements.add(record.elementId)
    }
    return { meshes, triangles, elements: elements.size }
  }

  function build(context) {
    scene = context.scene
    ownership = context.ownership
    requestRender = typeof context.requestRender === 'function' ? context.requestRender : null
    group = new THREE.Group()
    group.name = 'BIM 模型'
    scene.add(group)
  }

  function dispose() {
    disposed = true
    pendingPages = []
    if (group !== null && scene !== null) scene.remove(group)
    // 资源由宿主 ownership 统一释放；这里只断开引用，避免 provider 被移除后
    // 仍能让迟到的 setPages 修改场景（group 已置空）。
    pageRecords = []
    chunkRecords = []
    recordByMesh = new Map()
    highlightHelper = null
    highlightBox = null
    group = null
    scene = null
    ownership = null
    requestRender = null
    indexRef = null
    material = null
  }

  return {
    id: BIM_SCENE_PROVIDER_ID,
    // SceneProvider
    build,
    dispose,
    // 模型更新（viewport 按几何格式选择 setModel / setPages）
    setModel,
    setPages,
    applyView,
    applyHighlight,
    // PickProvider（与 scene provider 同 id，宿主分开登记）
    pickables,
    resolve,
    // PickProvider 的 AABB 粗筛（页级世界 AABB；与上面的 visibleBounds 不是一回事）
    bounds,
    // 诊断
    visibleBounds,
    elementBounds,
    stats,
  }
}
