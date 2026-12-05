/**
 * 曲面/三角网格的**合批绘制**（P4）。
 *
 * 背景：P295/P301 把曲线/点合批之后，大文档的帧成本主要落在曲面上——每个
 * 曲面/网格仍然是「一个 `BufferGeometry` + 一个 `Material` + 一个 `Mesh`」，
 * 1.73 GiB 文档里的 ~900 个 extrusion 曲面就是 ~900 次 draw call（每张面
 * 还各带一条边界 `LineSegments`，实际翻倍）。
 *
 * 这里把同一种**显示通道**的曲面/网格合并成少量 `BufferGeometry`：
 *
 *  - 显示通道（分组键）只取「材质语义」：`surface`（`MeshBasicMaterial`，
 *    半透明、`depthWrite:false`）与 `mesh`（`MeshStandardMaterial`，锁定态
 *    单独一组，因为它要从 `depthWrite:true` 变成半透明）；再加上 LOD 档
 *    （`full` / `proxy`）。
 *  - 颜色、透明度、选中/锁定全部写进**逐顶点色**（曲面用 RGBA 顶点色，
 *    透明度按 alpha 走，才能保持“半透明叠在其它几何上”的混合语义；网格用
 *    RGB + 组材质透明度）。因此选中高亮只改对应记录的顶点色，不重建几何。
 *  - 记录 id → `{chunk, vertexStart, indexStart, ...}` 映射由本模块维护；
 *    拾取代理是**每个对象一个**、共享对象自己的 `positions/indices` 数组的
 *    不可见 `Mesh`（不进场景、不产生 draw call），包围球取对象包围盒：
 *    一次拾取先做包围球宽相，只精测射线附近的几个对象，且**与 LOD 无关**
 *    ——远处用 bbox 渲染时，拾取仍用完整网格，点击语义不变。
 *  - P4 LOD：屏幕尺寸小于阈值时用包围盒占位（12 个三角形），近处用完整
 *    mesh；切换只让对应分组重建，不整场景 rebuild。
 *  - P2/P3 增量：`updateEntry` 原地重写顶点/索引/颜色并只上传受影响分块；
 *    顶点数/索引数变化才把该分组标脏重建，绝不回退全场景 rebuild。
 *
 * 无法合批的对象（块实例图元、注释、缺网格的内核曲面、坏网格）不在这里
 * “猜”几何：调用方显式回退逐对象路径，并在 `surfaceBatchInfo()` 的
 * `fallbacks` 里报告原因。
 */

import * as THREE from 'three'

/** 曲面（含平面面/多重曲面）的透明度：基色 / 选中 / 锁定。 */
export const SURFACE_BASE_ALPHA = 0.3
export const SURFACE_SELECTED_ALPHA = 0.55
export const SURFACE_LOCKED_ALPHA = 0.22
/** 网格的透明度：未锁定不透明，锁定态半透明（与旧 `addMesh` 同口径）。 */
export const MESH_BASE_ALPHA = 1
export const MESH_LOCKED_ALPHA = 0.4
/** 边界线的透明度：基色 / 选中 / 锁定。 */
const EDGE_BASE_ALPHA = 0.55
const EDGE_SELECTED_ALPHA = 0.95
const EDGE_LOCKED_ALPHA = 0.4

/** 拾取代理共享材质：只满足 three 的 Mesh 契约 + 双面射线测试。 */
const PICK_MESH_MATERIAL = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })

const _color = new THREE.Color()

/**
 * 只上传属性的一段（three 的 `updateRanges`）。
 *
 * 选中一个相距很远的记录时，整份分块颜色属性重新上传会是几十 MB 的 GPU
 * 传输（实测 206 MiB 文档选择 p95 144 ms）；这里按记录的顶点区间做
 * `bufferSubData`，三份选中记录只上传三小段。旧版 three 没有 updateRanges
 * 时退回整属性上传。
 */
function markAttributeUpdate(attribute, start, count) {
  if (attribute === null || attribute === undefined) return
  if (typeof attribute.addUpdateRange === 'function' && count > 0) {
    attribute.addUpdateRange(start, count)
    attribute.needsUpdate = true
    return
  }
  attribute.needsUpdate = true
}

function colorRange(record) {
  return {
    start: record.vertexStart * record.chunk.colorItemSize,
    count: record.vertexCount * record.chunk.colorItemSize,
  }
}

function edgeColorRange(record) {
  return { start: record.edgeStart * 4, count: record.edgeVertexCount * 4 }
}

function edgePositionRange(record) {
  return { start: record.edgeStart * 3, count: record.edgeVertexCount * 3 }
}

function colorOf(hex) {
  _color.setHex(Number.isInteger(hex) ? hex : 0xffffff)
  return [_color.r, _color.g, _color.b]
}

function clampChunks(count) {
  if (count <= 160) return 1
  if (count <= 500) return 2
  if (count <= 1400) return 4
  return 8
}

/** 按包围盒中心递归二分：块数不超过 `target`，块内尽量均衡。 */
function splitGroups(items, target) {
  const groups = [items]
  while (groups.length < target) {
    let largestIndex = 0
    for (let index = 1; index < groups.length; index += 1) {
      if (groups[index].length > groups[largestIndex].length) largestIndex = index
    }
    const group = groups[largestIndex]
    if (group.length < 2) break
    let min = [Infinity, Infinity, Infinity]
    let max = [-Infinity, -Infinity, -Infinity]
    for (const item of group) {
      for (let axis = 0; axis < 3; axis += 1) {
        if (item.center[axis] < min[axis]) min[axis] = item.center[axis]
        if (item.center[axis] > max[axis]) max[axis] = item.center[axis]
      }
    }
    let axis = 0
    let extent = max[0] - min[0]
    for (let candidate = 1; candidate < 3; candidate += 1) {
      const candidateExtent = max[candidate] - min[candidate]
      if (candidateExtent > extent) {
        axis = candidate
        extent = candidateExtent
      }
    }
    group.sort((a, b) => a.center[axis] - b.center[axis])
    const middle = group.length >> 1
    groups.splice(largestIndex, 1, group.slice(0, middle), group.slice(middle))
  }
  return groups.filter((group) => group.length > 0)
}

/** 分组键：材质语义 + LOD 档（选中不分组——选中只改顶点色）。 */
export function surfaceGroupKeyOf(entry) {
  if (entry.variant === 'mesh') {
    return `mesh|${entry.locked === true ? 'locked' : 'plain'}|${entry.lod === 'proxy' ? 'proxy' : 'full'}`
  }
  return `surface|${entry.lod === 'proxy' ? 'proxy' : 'full'}`
}

function asFloat32(value) {
  if (value instanceof Float32Array) return value
  if (Array.isArray(value)) return Float32Array.from(value)
  return null
}

function asUint32(value) {
  if (value instanceof Uint32Array) return value
  if (value instanceof Uint16Array || value instanceof Int32Array) return Uint32Array.from(value)
  if (Array.isArray(value)) return Uint32Array.from(value)
  return null
}

/** 顶点/索引数组的包围盒；返回 null 表示没有可画几何。 */
export function boundsOfSurfaceGeometry(positions, indices) {
  if (positions === null || indices === null) return null
  if (positions.length < 9 || indices.length < 3) return null
  let min = [Infinity, Infinity, Infinity]
  let max = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index + 2 < positions.length; index += 3) {
    const x = positions[index]
    const y = positions[index + 1]
    const z = positions[index + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x < min[0]) min[0] = x
    if (y < min[1]) min[1] = y
    if (z < min[2]) min[2] = z
    if (x > max[0]) max[0] = x
    if (y > max[1]) max[1] = y
    if (z > max[2]) max[2] = z
  }
  if (!Number.isFinite(min[0])) return null
  return { min, max }
}

/** 包围盒 → 中心/半径（LOD 屏幕尺寸与拾取代理包围球用）。 */
export function sphereOfBounds(bounds) {
  if (bounds === null || bounds === undefined) return { center: [0, 0, 0], radius: 0 }
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ]
  const radius =
    Math.hypot(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2],
    ) / 2
  return { center, radius: Number.isFinite(radius) ? radius : 0 }
}

/**
 * 包围盒占位几何（LOD 的低模）：24 顶点 / 12 三角形、逐面法向。
 *
 * 为什么不拿“简化网格”：曲面合批后没有稳定的简化算法可用，而 bbox 占位
 * 的形状误差只影响远处的小对象（屏幕上 <20 px），却能省掉整份网格的顶点
 * 处理与显存。拾取不走这份几何（见模块头注释）。
 */
export function proxyBoxGeometry(bounds) {
  const min = bounds?.min ?? [0, 0, 0]
  const max = bounds?.max ?? [0, 0, 0]
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const corners = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ]
  // 六个面：每面 4 顶点（独立法向）+ 2 三角形。
  const faces = [
    { corners: [4, 5, 6, 7], normal: [0, 0, 1] },
    { corners: [1, 0, 3, 2], normal: [0, 0, -1] },
    { corners: [5, 1, 2, 6], normal: [1, 0, 0] },
    { corners: [0, 4, 7, 3], normal: [-1, 0, 0] },
    { corners: [7, 6, 2, 3], normal: [0, 1, 0] },
    { corners: [0, 1, 5, 4], normal: [0, -1, 0] },
  ]
  const positions = new Float32Array(24 * 3)
  const normals = new Float32Array(24 * 3)
  const indices = new Uint32Array(36)
  let vertex = 0
  let cursor = 0
  for (const face of faces) {
    const base = vertex
    for (const corner of face.corners) {
      const point = corners[corner]
      positions[vertex * 3] = point[0]
      positions[vertex * 3 + 1] = point[1]
      positions[vertex * 3 + 2] = point[2]
      normals[vertex * 3] = face.normal[0]
      normals[vertex * 3 + 1] = face.normal[1]
      normals[vertex * 3 + 2] = face.normal[2]
      vertex += 1
    }
    indices[cursor] = base
    indices[cursor + 1] = base + 1
    indices[cursor + 2] = base + 2
    indices[cursor + 3] = base
    indices[cursor + 4] = base + 2
    indices[cursor + 5] = base + 3
    cursor += 6
  }
  return { positions, indices, normals }
}

function renderGeometryOf(entry) {
  if (entry.lod === 'proxy') {
    const proxy = proxyBoxGeometry(entry.bounds)
    return {
      positions: proxy.positions,
      indices: proxy.indices,
      normals: entry.variant === 'mesh' ? proxy.normals : null,
      baseColors: null,
      edges: null,
      proxy: true,
    }
  }
  return {
    positions: entry.positions,
    indices: entry.indices,
    normals: entry.normals ?? null,
    baseColors: entry.baseColors ?? null,
    edges: entry.edgePositions ?? null,
    proxy: false,
  }
}

export class SurfaceBatchBuilder {
  /**
   * @param {object} [options]
   * @param {number} [options.selected] 选中色
   * @param {number} [options.locked] 锁定色
   */
  constructor(options = {}) {
    this.selectedColor = colorOf(Number.isInteger(options.selected) ? options.selected : 0xffb454)
    this.lockedColor = colorOf(Number.isInteger(options.locked) ? options.locked : 0x8b929c)
    /** 显示模式的透明度缩放（半透明模式把材质 opacity 乘在顶点 alpha 之外）。 */
    this.alphaScale = 1
    /** @type {Map<string, object>} id → entry（当前真相） */
    this.entries = new Map()
    /** @type {Map<string, object>} 分组键 → group */
    this.groups = new Map()
    /** @type {Set<string>} 待重建分组 */
    this.dirty = new Set()
    /** @type {Array<object>} 活跃记录（含已 removed） */
    this.records = []
    /** @type {Map<string, object>} id → {record, chunk, groupKey} */
    this.ranges = new Map()
    /** @type {Array<THREE.Mesh>} 拾取代理（不进场景） */
    this.pickables = []
    this.faceMaterials = new Map()
    this.edgeMaterials = new Map()
  }

  /** 加入/替换一个条目。调用方在 `flush()` 前可批量加入。 */
  addEntry(entry) {
    if (entry === null || entry === undefined || typeof entry.id !== 'string') return
    const previous = this.entries.get(entry.id)
    if (previous !== undefined && previous !== entry) {
      this.dirty.add(surfaceGroupKeyOf(previous))
    }
    if (entry.center === undefined) {
      const sphere = sphereOfBounds(entry.bounds)
      entry.center = sphere.center
      entry.radius = sphere.radius
    }
    entry.removed = false
    this.entries.set(entry.id, entry)
    this.dirty.add(surfaceGroupKeyOf(entry))
  }

  /** 删除（P301 风格脏更新）：标记记录、压掉三角形与边界、摘掉拾取代理。 */
  removeEntries(ids) {
    let records = 0
    let triangles = 0
    let edges = 0
    const text = typeof ids === 'string' ? [ids] : ids
    for (const id of text ?? []) {
      const range = this.ranges.get(id)
      if (range === undefined) continue
      const record = range.record
      if (record.removed === true) continue
      record.removed = true
      const chunk = record.chunk
      // 三角形压成退化三角形（三个索引同点）：不产生像素，也不改分块包围球。
      for (let index = 0; index < record.indexCount; index += 1) {
        chunk.indices[record.indexStart + index] = record.vertexStart
      }
      if (record.variant === 'surface') {
        // 半透明：alpha 清零（退化三角形已经画不出，双保险）。
        for (let vertex = 0; vertex < record.vertexCount; vertex += 1) {
          const base = (record.vertexStart + vertex) * 4
          chunk.colors[base + 3] = 0
        }
      }
      if (record.edgeVertexCount > 0) {
        const edgeChunk = record.edgeChunk
        if (edgeChunk !== null && edgeChunk !== undefined) {
          const start = record.edgeStart * 3
          const x = edgeChunk.positions[start]
          const y = edgeChunk.positions[start + 1]
          const z = edgeChunk.positions[start + 2]
          for (let vertex = 0; vertex < record.edgeVertexCount; vertex += 1) {
            const base = (record.edgeStart + vertex) * 3
            edgeChunk.positions[base] = x
            edgeChunk.positions[base + 1] = y
            edgeChunk.positions[base + 2] = z
            edgeChunk.colors[(record.edgeStart + vertex) * 4 + 3] = 0
          }
          markAttributeUpdate(
            edgeChunk.geometry.attributes.position,
            edgePositionRange(record).start,
            edgePositionRange(record).count,
          )
          markAttributeUpdate(
            edgeChunk.geometry.attributes.color,
            edgeColorRange(record).start,
            edgeColorRange(record).count,
          )
        }
      }
      markAttributeUpdate(chunk.geometry.index, record.indexStart, record.indexCount)
      markAttributeUpdate(
        chunk.geometry.attributes.color,
        colorRange(record).start,
        colorRange(record).count,
      )
      chunk.geometry.boundingSphere = null
      chunk.geometry.boundingBox = null
      this.removePickProxy(record)
      const entry = this.entries.get(id)
      if (entry !== undefined) entry.removed = true
      triangles += record.triangleCount
      edges += record.edgeVertexCount
      records += 1
    }
    this.records = this.records.filter((record) => record.removed !== true)
    return { records, triangles, edges }
  }

  removePickProxy(record) {
    const proxy = record.pickProxy
    if (proxy === null || proxy === undefined) return
    const index = this.pickables.indexOf(proxy)
    if (index >= 0) this.pickables.splice(index, 1)
    proxy.geometry.dispose()
    record.pickProxy = null
  }

  /** 构建全部脏分组。返回实际重建的分组键（视口据此重挂 three 对象）。 */
  flush() {
    const rebuilt = []
    for (const key of [...this.dirty]) {
      this.dirty.delete(key)
      this.rebuildGroup(key)
      rebuilt.push(key)
    }
    return rebuilt
  }

  /** 首次构建：等价于把所有分组标脏再 flush。 */
  build() {
    for (const entry of this.entries.values()) {
      if (entry.removed === true) continue
      this.dirty.add(surfaceGroupKeyOf(entry))
    }
    return this.flush()
  }

  rebuildGroup(key) {
    this.disposeGroup(key)
    const entries = []
    for (const entry of this.entries.values()) {
      if (entry.removed === true) continue
      if (surfaceGroupKeyOf(entry) === key) entries.push(entry)
    }
    if (entries.length === 0) return
    const group = {
      key,
      material: this.faceMaterial(key),
      edgeMaterial: this.edgeMaterial(),
      objects: [],
      edgeObjects: [],
      chunks: [],
      recordIds: new Set(),
    }
    this.groups.set(key, group)
    const variant = key.startsWith('mesh|') ? 'mesh' : 'surface'
    const chunkTarget = clampChunks(entries.length)
    const chunks = splitGroups(
      entries.map((entry) => ({ entry, center: entry.center ?? [0, 0, 0] })),
      chunkTarget,
    )
    for (const items of chunks) {
      this.buildChunk(group, items.map((item) => item.entry), variant)
    }
  }

  buildChunk(group, entries, variant) {
    let vertexTotal = 0
    let indexTotal = 0
    let edgeVertexTotal = 0
    const renderList = []
    for (const entry of entries) {
      const render = renderGeometryOf(entry)
      renderList.push(render)
      vertexTotal += render.positions.length / 3
      indexTotal += render.indices.length
      if (render.edges !== null) edgeVertexTotal += render.edges.length / 3
    }
    const positions = new Float32Array(vertexTotal * 3)
    const indices = new Uint32Array(indexTotal)
    const colorItemSize = variant === 'surface' ? 4 : 3
    const colors = new Float32Array(vertexTotal * colorItemSize)
    const normals = variant === 'mesh' ? new Float32Array(vertexTotal * 3) : null
    const chunk = {
      group,
      variant,
      positions,
      indices,
      colors,
      normals,
      colorItemSize,
      vertexCount: vertexTotal,
      triangleCount: indexTotal / 3,
      geometry: null,
      object: null,
      /** 边界线分块（没有边时为 null）。 */
      edgeChunk: null,
      recordIds: new Set(),
      /** 需要 three 自己算一次法向（有网格缺法向）。 */
      computeNormals: false,
    }
    let vertexCursor = 0
    let indexCursor = 0
    const chunkRecords = []
    for (let order = 0; order < entries.length; order += 1) {
      const entry = entries[order]
      const render = renderList[order]
      const record = {
        id: entry.id,
        kind: entry.kind,
        variant,
        groupKey: group.key,
        chunk,
        lod: entry.lod === 'proxy' ? 'proxy' : 'full',
        base: entry.base,
        locked: entry.locked === true,
        selected: entry.selected === true,
        removed: false,
        vertexStart: vertexCursor,
        vertexCount: render.positions.length / 3,
        triangleCount: render.indices.length / 3,
        indexStart: indexCursor,
        indexCount: render.indices.length,
        edgeChunk: null,
        edgeStart: 0,
        edgeVertexCount: render.edges === null ? 0 : render.edges.length / 3,
        baseColors: render.baseColors,
        /** 源顶点色（digest/objectVisual 用；LOD 代理渲染时仍是完整网格的面色）。 */
        sourceBaseColors: entry.baseColors ?? null,
        sourcePositions: entry.positions,
        sourceIndices: entry.indices,
        sourceNormals: entry.normals ?? null,
        sourceEdges: entry.edgePositions ?? null,
        renderPositions: render.positions,
        renderNormals: render.normals,
        renderEdges: render.edges,
        pickProxy: null,
        color: null,
        edgeColor: null,
      }
      positions.set(render.positions, vertexCursor * 3)
      for (let index = 0; index < render.indices.length; index += 1) {
        indices[indexCursor + index] = render.indices[index] + vertexCursor
      }
      if (normals !== null) {
        if (render.normals !== null && render.normals.length === render.positions.length) {
          normals.set(render.normals, vertexCursor * 3)
        } else {
          chunk.computeNormals = true
        }
      }
      this.records.push(record)
      chunkRecords.push(record)
      this.ranges.set(entry.id, { record, chunk, groupKey: group.key })
      group.recordIds.add(entry.id)
      chunk.recordIds.add(entry.id)
      this.writeRecordColor(record)
      vertexCursor += record.vertexCount
      indexCursor += record.indexCount
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    if (normals !== null) geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
    geometry.setIndex(new THREE.BufferAttribute(indices, 1))
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, colorItemSize))
    if (chunk.computeNormals) {
      geometry.computeVertexNormals()
      // 记录这份由 three 算出来的法向，Gumball 预览/还原与增量更新共用。
      chunk.normals = geometry.attributes.normal.array
    }
    const object = new THREE.Mesh(geometry, group.material)
    object.renderOrder = 0
    object.frustumCulled = true
    object.userData.bioSurfaceBatch = true
    chunk.geometry = geometry
    chunk.object = object
    group.objects.push(object)
    group.chunks.push(chunk)

    if (edgeVertexTotal > 0) {
      const edgePositions = new Float32Array(edgeVertexTotal * 3)
      // 边界线用 RGBA 顶点色（alpha = 透明度），与逐对象路径的
      // `LineBasicMaterial(opacity)` 同一种 alpha 混合，而不是预混到画布底色
      // （预混会把线后面的曲线/曲面“盖住”，像素对比能看到差异）。
      const edgeColors = new Float32Array(edgeVertexTotal * 4)
      const edgeChunk = {
        group,
        positions: edgePositions,
        colors: edgeColors,
        vertexCount: edgeVertexTotal,
        geometry: null,
        object: null,
      }
      let edgeCursor = 0
      for (const record of chunkRecords) {
        if (record.removed === true) continue
        if (record.renderEdges === null) continue
        record.edgeChunk = edgeChunk
        record.edgeStart = edgeCursor
        edgePositions.set(record.renderEdges, edgeCursor * 3)
        this.writeEdgeColor(record)
        edgeCursor += record.edgeVertexCount
      }
      const edgeGeometry = new THREE.BufferGeometry()
      edgeGeometry.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3))
      edgeGeometry.setAttribute('color', new THREE.BufferAttribute(edgeColors, 4))
      const edgeObject = new THREE.LineSegments(edgeGeometry, group.edgeMaterial)
      edgeObject.renderOrder = 1
      edgeObject.userData.bioSurfaceEdgeBatch = true
      edgeChunk.geometry = edgeGeometry
      edgeChunk.object = edgeObject
      chunk.edgeChunk = edgeChunk
      group.edgeObjects.push(edgeObject)
    }

    // 每个对象一个拾取代理：共享源数组、手工包围球，只参与 Raycaster。
    for (const record of chunkRecords) {
      if (record.removed === true) continue
      this.buildPickProxy(record)
    }
  }

  buildPickProxy(record) {
    const entry = this.entries.get(record.id)
    if (entry === undefined) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(record.sourcePositions, 3))
    geometry.setIndex(new THREE.BufferAttribute(record.sourceIndices, 1))
    const sphere = sphereOfBounds(entry.bounds)
    geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(sphere.center[0], sphere.center[1], sphere.center[2]),
      sphere.radius,
    )
    const proxy = new THREE.Mesh(geometry, PICK_MESH_MATERIAL)
    proxy.userData.geoId = record.id
    proxy.userData.geoKind = record.kind
    proxy.userData.bioSurfacePick = { record }
    proxy.updateMatrixWorld(true)
    record.pickProxy = proxy
    this.pickables.push(proxy)
  }

  /** 选中变化：只重写受影响记录的顶点色/边色，不重建几何。 */
  updateSelection(selectedSet, changedIds) {
    if (changedIds === null || changedIds === undefined) return 0
    let updated = 0
    for (const id of changedIds) {
      const range = this.ranges.get(id)
      if (range === undefined) continue
      const record = range.record
      if (record.removed === true) continue
      record.selected = selectedSet.has(id)
      this.writeRecordColor(record)
      this.writeEdgeColor(record)
      markAttributeUpdate(
        record.chunk.geometry.attributes.color,
        colorRange(record).start,
        colorRange(record).count,
      )
      if (record.edgeChunk !== null && record.edgeChunk !== undefined) {
        markAttributeUpdate(
          record.edgeChunk.geometry.attributes.color,
          edgeColorRange(record).start,
          edgeColorRange(record).count,
        )
      }
      updated += 1
    }
    return updated
  }

  /** 显示模式（半透明）的透明度缩放：只改顶点 alpha，不动几何。 */
  setAlphaScale(scale) {
    const next = Number.isFinite(scale) && scale > 0 ? scale : 1
    if (Math.abs(next - this.alphaScale) < 1e-6) return 0
    this.alphaScale = next
    let updated = 0
    for (const record of this.records) {
      if (record.removed === true || record.variant !== 'surface') continue
      this.writeRecordColor(record)
      markAttributeUpdate(
        record.chunk.geometry.attributes.color,
        colorRange(record).start,
        colorRange(record).count,
      )
      updated += 1
    }
    return updated
  }

  /**
   * P2/P3 增量：原地重写一个对象。
   *
   * @returns {'ok'|'added'|'missing'|'moved'|'resized'}
   *  - `ok`：同拓扑原地更新完成；
   *  - `added`：此前没有记录（新增对象），调用方 flush 后即可绘制；
   *  - `missing`：记录被删除过；
   *  - `moved`：LOD/锁定状态变化，分组变了；
   *  - `resized`：顶点/索引/边数量变了，需要重建该分组。
   */
  updateEntry(entry) {
    const range = this.ranges.get(entry.id)
    this.entries.set(entry.id, entry)
    if (range === undefined) {
      this.dirty.add(surfaceGroupKeyOf(entry))
      return 'added'
    }
    const record = range.record
    if (record.removed === true) {
      this.dirty.add(surfaceGroupKeyOf(entry))
      return 'missing'
    }
    const groupKey = surfaceGroupKeyOf(entry)
    if (groupKey !== record.groupKey) {
      this.dirty.add(record.groupKey)
      this.dirty.add(groupKey)
      return 'moved'
    }
    const render = renderGeometryOf(entry)
    if (
      render.positions.length !== record.vertexCount * 3 ||
      render.indices.length !== record.indexCount ||
      (render.edges === null ? 0 : render.edges.length) !== record.edgeVertexCount * 3
    ) {
      this.dirty.add(groupKey)
      return 'resized'
    }
    if (
      (render.normals === null) !== (record.renderNormals === null) ||
      (render.normals !== null && render.normals.length !== record.vertexCount * 3)
    ) {
      this.dirty.add(groupKey)
      return 'resized'
    }
    const chunk = record.chunk
    record.base = entry.base
    record.locked = entry.locked === true
    record.selected = entry.selected === true
    record.baseColors = render.baseColors
    record.sourceBaseColors = entry.baseColors ?? null
    record.sourcePositions = entry.positions
    record.sourceIndices = entry.indices
    record.sourceNormals = entry.normals ?? null
    record.sourceEdges = entry.edgePositions ?? null
    record.renderPositions = render.positions
    record.renderNormals = render.normals
    record.renderEdges = render.edges
    chunk.positions.set(render.positions, record.vertexStart * 3)
    for (let index = 0; index < render.indices.length; index += 1) {
      chunk.indices[record.indexStart + index] = render.indices[index] + record.vertexStart
    }
    if (chunk.normals !== null && render.normals !== null) {
      chunk.normals.set(render.normals, record.vertexStart * 3)
    }
    this.writeRecordColor(record)
    if (record.edgeChunk !== null && record.edgeChunk !== undefined && render.edges !== null) {
      record.edgeChunk.positions.set(render.edges, record.edgeStart * 3)
      this.writeEdgeColor(record)
      markAttributeUpdate(
        record.edgeChunk.geometry.attributes.position,
        edgePositionRange(record).start,
        edgePositionRange(record).count,
      )
      markAttributeUpdate(
        record.edgeChunk.geometry.attributes.color,
        edgeColorRange(record).start,
        edgeColorRange(record).count,
      )
    }
    markAttributeUpdate(chunk.geometry.attributes.position, record.vertexStart * 3, record.vertexCount * 3)
    markAttributeUpdate(
      chunk.geometry.attributes.color,
      colorRange(record).start,
      colorRange(record).count,
    )
    markAttributeUpdate(chunk.geometry.index, record.indexStart, record.indexCount)
    if (chunk.normals !== null) {
      markAttributeUpdate(chunk.geometry.attributes.normal, record.vertexStart * 3, record.vertexCount * 3)
    }
    chunk.geometry.boundingSphere = null
    chunk.geometry.boundingBox = null
    // 拾取代理共享源数组：引用变了就换 attribute，并重算包围球（对象可能被移动）。
    const proxy = record.pickProxy
    if (proxy !== null && proxy !== undefined) {
      const geometry = proxy.geometry
      geometry.setAttribute('position', new THREE.BufferAttribute(record.sourcePositions, 3))
      geometry.setIndex(new THREE.BufferAttribute(record.sourceIndices, 1))
      const sphere = sphereOfBounds(entry.bounds)
      geometry.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(sphere.center[0], sphere.center[1], sphere.center[2]),
        sphere.radius,
      )
      geometry.boundingBox = null
    }
    return 'ok'
  }

  /** 屏幕尺寸 LOD：切档只标脏分组（调用方随后 flush）。 */
  setLod(id, lod) {
    const entry = this.entries.get(id)
    if (entry === undefined) return false
    const next = lod === 'proxy' ? 'proxy' : 'full'
    if ((entry.lod === 'proxy' ? 'proxy' : 'full') === next) return false
    this.dirty.add(surfaceGroupKeyOf(entry))
    entry.lod = next
    this.dirty.add(surfaceGroupKeyOf(entry))
    return true
  }

  /** Gumball 拖拽预览：把记录顶点按矩阵写到分块（LOD 代理同样支持）。 */
  writePreview(id, matrix) {
    const range = this.ranges.get(id)
    if (range === undefined) return false
    const record = range.record
    if (record.removed === true) return false
    const chunk = record.chunk
    const base = record.renderPositions
    const vertex = new THREE.Vector3()
    for (let index = 0; index < record.vertexCount; index += 1) {
      vertex
        .set(base[index * 3], base[index * 3 + 1], base[index * 3 + 2])
        .applyMatrix4(matrix)
      const offset = (record.vertexStart + index) * 3
      chunk.positions[offset] = vertex.x
      chunk.positions[offset + 1] = vertex.y
      chunk.positions[offset + 2] = vertex.z
    }
    const normals = record.renderNormals
    if (normals !== null && chunk.normals !== null) {
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix)
      for (let index = 0; index < record.vertexCount; index += 1) {
        vertex.set(normals[index * 3], normals[index * 3 + 1], normals[index * 3 + 2])
        vertex.applyMatrix3(normalMatrix).normalize()
        const offset = (record.vertexStart + index) * 3
        chunk.normals[offset] = vertex.x
        chunk.normals[offset + 1] = vertex.y
        chunk.normals[offset + 2] = vertex.z
      }
      markAttributeUpdate(
        chunk.geometry.attributes.normal,
        record.vertexStart * 3,
        record.vertexCount * 3,
      )
    }
    if (
      record.renderEdges !== null &&
      record.edgeChunk !== null &&
      record.edgeChunk !== undefined
    ) {
      const edgeChunk = record.edgeChunk
      for (let index = 0; index < record.edgeVertexCount; index += 1) {
        vertex
          .set(
            record.renderEdges[index * 3],
            record.renderEdges[index * 3 + 1],
            record.renderEdges[index * 3 + 2],
          )
          .applyMatrix4(matrix)
        const offset = (record.edgeStart + index) * 3
        edgeChunk.positions[offset] = vertex.x
        edgeChunk.positions[offset + 1] = vertex.y
        edgeChunk.positions[offset + 2] = vertex.z
      }
      markAttributeUpdate(
        edgeChunk.geometry.attributes.position,
        edgePositionRange(record).start,
        edgePositionRange(record).count,
      )
    }
    markAttributeUpdate(chunk.geometry.attributes.position, record.vertexStart * 3, record.vertexCount * 3)
    chunk.geometry.boundingSphere = null
    chunk.geometry.boundingBox = null
    return true
  }

  /** 预览还原：把渲染基准顶点写回（矩阵预览不改源数组）。 */
  restorePreview(id) {
    const range = this.ranges.get(id)
    if (range === undefined) return false
    const record = range.record
    if (record.removed === true) return false
    const chunk = record.chunk
    chunk.positions.set(record.renderPositions, record.vertexStart * 3)
    if (record.renderNormals !== null && chunk.normals !== null) {
      chunk.normals.set(record.renderNormals, record.vertexStart * 3)
      markAttributeUpdate(
        chunk.geometry.attributes.normal,
        record.vertexStart * 3,
        record.vertexCount * 3,
      )
    }
    if (
      record.renderEdges !== null &&
      record.edgeChunk !== null &&
      record.edgeChunk !== undefined
    ) {
      record.edgeChunk.positions.set(record.renderEdges, record.edgeStart * 3)
      markAttributeUpdate(
        record.edgeChunk.geometry.attributes.position,
        edgePositionRange(record).start,
        edgePositionRange(record).count,
      )
    }
    markAttributeUpdate(chunk.geometry.attributes.position, record.vertexStart * 3, record.vertexCount * 3)
    chunk.geometry.boundingSphere = null
    chunk.geometry.boundingBox = null
    return true
  }

  hasRange(id) {
    const range = this.ranges.get(id)
    return range !== undefined && range.record.removed !== true
  }

  recordOf(id) {
    return this.ranges.get(id)?.record ?? null
  }

  /** 当前 entry 列表（视口做 LOD 决策/摘要用）。 */
  entryList() {
    return [...this.entries.values()].filter((entry) => entry.removed !== true)
  }

  /** 当前要挂进场景的 three 对象（分块 + 边界线）。 */
  objects() {
    const objects = []
    for (const group of this.groups.values()) {
      objects.push(...group.objects, ...group.edgeObjects)
    }
    return objects
  }

  /** 面材质（视口登记到 faceMaterials：剖切/斑马线/显示模式）。 */
  materials() {
    return [...this.faceMaterials.values()]
  }

  /** 边界线材质（视口登记到 lineMaterial 计数，不算面材质）。 */
  lineMaterials() {
    return [...this.edgeMaterials.values()]
  }

  pickProxyList() {
    return this.pickables
  }

  faceMaterial(key) {
    let material = this.faceMaterials.get(key)
    if (material !== undefined) return material
    if (key.startsWith('mesh|')) {
      const locked = key.includes('|locked|')
      material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        roughness: 0.72,
        metalness: 0.05,
        transparent: locked,
        opacity: locked ? MESH_LOCKED_ALPHA : 1,
        depthWrite: !locked,
      })
      material.userData.bioSurfaceVariant = 'mesh'
    } else {
      material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      })
      material.userData.bioSurfaceVariant = 'surface'
    }
    material.userData.bioSurfaceBatch = true
    this.faceMaterials.set(key, material)
    return material
  }

  edgeMaterial() {
    const key = 'edge'
    let material = this.edgeMaterials.get(key)
    if (material !== undefined) return material
    material = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true })
    material.userData.bioSurfaceEdgeBatch = true
    this.edgeMaterials.set(key, material)
    return material
  }

  /** 把一条记录的颜色（含逐面顶点色/选中/锁定/透明度缩放）写进分块。 */
  writeRecordColor(record) {
    const chunk = record.chunk
    const locked = record.locked === true
    const selected = record.selected === true
    const [lockR, lockG, lockB] = this.lockedColor
    const [selR, selG, selB] = this.selectedColor
    const [baseR, baseG, baseB] = colorOf(record.base)
    const baseColors = record.baseColors
    if (record.variant === 'surface') {
      const alpha = locked
        ? SURFACE_LOCKED_ALPHA
        : selected
          ? SURFACE_SELECTED_ALPHA
          : SURFACE_BASE_ALPHA
      const finalAlpha = Math.max(0, Math.min(1, alpha * this.alphaScale))
      for (let vertex = 0; vertex < record.vertexCount; vertex += 1) {
        const offset = (record.vertexStart + vertex) * 4
        if (locked) {
          chunk.colors[offset] = lockR
          chunk.colors[offset + 1] = lockG
          chunk.colors[offset + 2] = lockB
        } else if (selected) {
          chunk.colors[offset] = selR
          chunk.colors[offset + 1] = selG
          chunk.colors[offset + 2] = selB
        } else if (baseColors !== null) {
          chunk.colors[offset] = baseColors[vertex * 3]
          chunk.colors[offset + 1] = baseColors[vertex * 3 + 1]
          chunk.colors[offset + 2] = baseColors[vertex * 3 + 2]
        } else {
          chunk.colors[offset] = baseR
          chunk.colors[offset + 1] = baseG
          chunk.colors[offset + 2] = baseB
        }
        chunk.colors[offset + 3] = finalAlpha
      }
      record.color = [
        locked ? lockR : selected ? selR : baseR,
        locked ? lockG : selected ? selG : baseG,
        locked ? lockB : selected ? selB : baseB,
        finalAlpha,
      ]
      return
    }
    // 网格：RGB 顶点色 + 组材质透明度（锁定组 0.4，其余 1）。
    for (let vertex = 0; vertex < record.vertexCount; vertex += 1) {
      const offset = (record.vertexStart + vertex) * 3
      if (locked) {
        chunk.colors[offset] = lockR
        chunk.colors[offset + 1] = lockG
        chunk.colors[offset + 2] = lockB
      } else if (selected) {
        chunk.colors[offset] = selR
        chunk.colors[offset + 1] = selG
        chunk.colors[offset + 2] = selB
      } else {
        chunk.colors[offset] = baseR
        chunk.colors[offset + 1] = baseG
        chunk.colors[offset + 2] = baseB
      }
    }
    record.color = [
      locked ? lockR : selected ? selR : baseR,
      locked ? lockG : selected ? selG : baseG,
      locked ? lockB : selected ? selB : baseB,
      locked ? MESH_LOCKED_ALPHA : MESH_BASE_ALPHA,
    ]
  }

  /** 边界线颜色（RGBA 顶点色，alpha = 旧材质的 opacity）。 */
  writeEdgeColor(record) {
    if (record.edgeChunk === null || record.edgeChunk === undefined) return
    if (record.edgeVertexCount <= 0) return
    const locked = record.locked === true
    const selected = record.selected === true
    const color = locked ? this.lockedColor : selected ? this.selectedColor : colorOf(record.base)
    const alpha = locked ? EDGE_LOCKED_ALPHA : selected ? EDGE_SELECTED_ALPHA : EDGE_BASE_ALPHA
    record.edgeColor = [color[0], color[1], color[2], alpha]
    const chunk = record.edgeChunk
    for (let vertex = 0; vertex < record.edgeVertexCount; vertex += 1) {
      const offset = (record.edgeStart + vertex) * 4
      chunk.colors[offset] = color[0]
      chunk.colors[offset + 1] = color[1]
      chunk.colors[offset + 2] = color[2]
      chunk.colors[offset + 3] = alpha
    }
  }

  /** 调试/验收快照。 */
  info() {
    const records = this.records.filter((record) => record.removed !== true)
    let triangles = 0
    let vertices = 0
    let lodFull = 0
    let lodProxy = 0
    let edgeVertices = 0
    for (const record of records) {
      triangles += record.triangleCount
      vertices += record.vertexCount
      edgeVertices += record.edgeVertexCount
      if (record.lod === 'proxy') lodProxy += 1
      else lodFull += 1
    }
    let chunkCount = 0
    let objectCount = 0
    let edgeObjectCount = 0
    for (const group of this.groups.values()) {
      chunkCount += group.chunks.length
      objectCount += group.objects.length
      edgeObjectCount += group.edgeObjects.length
    }
    return {
      groups: this.groups.size,
      chunks: chunkCount,
      meshObjects: objectCount,
      edgeObjects: edgeObjectCount,
      drawObjects: objectCount + edgeObjectCount,
      pickProxies: this.pickables.length,
      records: records.length,
      triangles,
      vertices,
      edgeVertices,
      lodFull,
      lodProxy,
      materials: this.faceMaterials.size,
      edgeMaterials: this.edgeMaterials.size,
    }
  }

  disposeGroup(key) {
    const group = this.groups.get(key)
    if (group === undefined) return
    for (const chunk of group.chunks) {
      chunk.geometry?.dispose?.()
    }
    for (const object of group.edgeObjects) {
      object.geometry?.dispose?.()
    }
    for (const record of this.records) {
      if (record.groupKey !== key) continue
      this.removePickProxy(record)
      this.ranges.delete(record.id)
    }
    this.records = this.records.filter((record) => record.groupKey !== key)
    this.groups.delete(key)
  }

  /** 释放全部几何/材质（拾取代理材质是共享单例，不在此释放）。 */
  dispose() {
    for (const key of [...this.groups.keys()]) this.disposeGroup(key)
    for (const material of this.faceMaterials.values()) material.dispose?.()
    for (const material of this.edgeMaterials.values()) material.dispose?.()
    this.faceMaterials.clear()
    this.edgeMaterials.clear()
    this.entries.clear()
    this.records.length = 0
    this.ranges.clear()
    this.pickables.length = 0
    this.dirty.clear()
  }
}
