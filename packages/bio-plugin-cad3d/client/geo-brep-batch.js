/**
 * 中性 B-Rep 的 **bbox 占位合批**（M3）。
 *
 * 背景：M1-B2/M2-B 里每个没有三角化网格的 Brep 都是「1 个 `LineSegments`
 * （bbox 12 条边）+ 1 个不可见拾取 `Mesh`」。206 MiB 的 3dm 有 30,552 个
 * Brep，于是 3 万 + 3 万对象；软件 GL 下单帧要画/测几十万次，分钟级。
 *
 * 这里把**静态 bbox 占位**合成少量对象：
 *  - 分组键 =「材质语义（锁定/普通）+ 空间单元格 + 分块序号」；同一格内每
 *    `recordsPerChunk` 个 Brep 一个分块。三万个 Brep 通常压到几个到几十个
 *    `LineSegments`，每个分块一个 draw call。
 *  - 每个 Brep 的 bbox 用 8 个共享顶点 + 24 条索引（12 条边）写进分块几何；
 *    颜色写**逐顶点色**（选中/锁定只改 8 个顶点的颜色，不重建几何）。
 *  - 拾取代理是**每个分块一个** `Mesh`（每个 bbox 12 个三角形、共 36 索引），
 *    不进场景、不产生 draw call；射线命中后用 `faceIndex / 12` 反查记录，
 *    语义与逐对象拾取一致（点 bbox 内部也能选中）。
 *  - 增量：`sync(entries)` 只重建变化的分块（新增/删除/隐藏/几何变化）；
 *    选中走 `updateSelection`，只改颜色属性的一段。
 *
 * 该模块只做几何/记录管理，不碰文档、不产生 undo；场景挂载与材质登记由
 * `geo-viewport.js` 完成。
 */

import * as THREE from 'three'

/** 每个绘制分块最多记录数（控制单次重建/上传的顶点量）。 */
export const BREP_BATCH_RECORDS_PER_CHUNK = 2048

/**
 * 空间单元格划分：整体包围盒每个轴切几段（2 → 最多 8 格）。
 *
 * 软件 GL 下 draw call 比顶点数更贵：2 段能把 3 万 bbox 压到 ~10–20 个分块，
 * 同时保留粗粒度视锥剔除；再细分会成倍增加 draw call，收益不抵成本。
 */
export const BREP_BATCH_CELL_DIVISIONS = 2

/** 拾取代理共享材质：只满足 three 的 Mesh 契约 + 双面射线测试。 */
const PICK_MATERIAL = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })

/** bbox 8 个角点的排序（与线框/拾取代理共用，保证 faceIndex 映射稳定）。 */
const CORNER_SIGNS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

/** bbox 12 条边的两端（索引指向 8 个角点）。 */
const EDGE_PAIRS = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]

/** bbox 12 个三角形的三个角点（每个 bbox 固定 12 个三角形，便于 faceIndex 反查）。 */
const BOX_TRIANGLES = [
  [0, 2, 1], [0, 3, 2],
  [4, 5, 6], [4, 6, 7],
  [0, 1, 5], [0, 5, 4],
  [1, 2, 6], [1, 6, 5],
  [2, 3, 7], [2, 7, 6],
  [3, 0, 4], [3, 4, 7],
]

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBounds(value) {
  return (
    isRecord(value) &&
    Array.isArray(value.min) &&
    Array.isArray(value.max) &&
    value.min.length >= 3 &&
    value.max.length >= 3 &&
    value.min.every((entry) => typeof entry === 'number' && Number.isFinite(entry)) &&
    value.max.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function signatureOf(entry) {
  const bounds = entry.bounds
  return (
    `${bounds.min[0]},${bounds.min[1]},${bounds.min[2]}|` +
    `${bounds.max[0]},${bounds.max[1]},${bounds.max[2]}|` +
    `${entry.locked === true ? 1 : 0}|${typeof entry.color === 'number' ? entry.color : ''}`
  )
}

/**
 * bbox 合批构建器。
 *
 * `entries` 是**当前文档里所有没有显示网格的可见 Brep**；调用方每次全量渲染
 * 调 `sync(entries)`，增量只重建变化的分块。
 */
export class BrepBatchBuilder {
  constructor(options = {}) {
    const settings = isRecord(options) ? options : {}
    this.recordsPerChunk =
      Number.isSafeInteger(settings.recordsPerChunk) && settings.recordsPerChunk > 0
        ? settings.recordsPerChunk
        : BREP_BATCH_RECORDS_PER_CHUNK
    this.cellDivisions =
      Number.isSafeInteger(settings.cellDivisions) && settings.cellDivisions >= 1
        ? settings.cellDivisions
        : BREP_BATCH_CELL_DIVISIONS
    this.baseColor =
      typeof settings.baseColor === 'number' ? settings.baseColor : 0x9fb4c8
    this.selectedColor =
      typeof settings.selectedColor === 'number' ? settings.selectedColor : 0xffb020
    this.lockedColor =
      typeof settings.lockedColor === 'number' ? settings.lockedColor : 0x777777
    /** 分块 key → { key, cellKey, locked, records, object, proxy, vertexCount } */
    this.groups = new Map()
    /** 单元格前缀 → 分块 key 列表（按创建顺序） */
    this.cellChunks = new Map()
    /** id → record */
    this.records = new Map()
    this.dirty = new Set()
    this.cellSize = 0
    this.rebuildCount = 0
    this.selectionUpdates = 0
    this.normalMaterial = new THREE.LineBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
    })
    this.lockedMaterial = new THREE.LineBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.45,
    })
    this._color = new THREE.Color()
  }

  /** 记录数。 */
  get size() {
    return this.records.size
  }

  /** 加入/更新一个条目；返回是否有变化。 */
  addEntry(entry) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id === '') return false
    if (!isBounds(entry.bounds)) return false
    const signature = signatureOf(entry)
    const existing = this.records.get(entry.id)
    if (existing !== undefined && existing.signature === signature) {
      const selected = entry.selected === true && entry.locked !== true
      if (existing.selected === selected) return false
      existing.selected = selected
      this.dirty.add(existing.groupKey)
      return true
    }
    if (existing !== undefined) this.removeEntry(entry.id)
    const record = {
      id: entry.id,
      bounds: {
        min: [entry.bounds.min[0], entry.bounds.min[1], entry.bounds.min[2]],
        max: [entry.bounds.max[0], entry.bounds.max[1], entry.bounds.max[2]],
      },
      color: typeof entry.color === 'number' ? entry.color : this.baseColor,
      locked: entry.locked === true,
      selected: entry.selected === true && entry.locked !== true,
      signature,
      groupKey: null,
      removed: false,
    }
    this.#assign(record)
    this.records.set(record.id, record)
    this.dirty.add(record.groupKey)
    return true
  }

  updateEntry(entry) {
    return this.addEntry(entry)
  }

  /** 删除一个条目；返回是否删除。 */
  removeEntry(id) {
    const record = this.records.get(id)
    if (record === undefined) return false
    record.removed = true
    const group = this.groups.get(record.groupKey)
    if (group !== undefined) {
      const index = group.records.indexOf(record)
      if (index >= 0) group.records.splice(index, 1)
      this.dirty.add(record.groupKey)
    }
    this.records.delete(id)
    return true
  }

  /**
   * 全量同步：`entries` 是本帧全部可见 bbox 占位。
   *
   * 先删除已不存在/不可见的记录，再按签名增量加入；只有变化的分块重建。
   * 返回是否有任何变化（调用方据此决定是否重挂场景/刷新拾取代理）。
   */
  sync(entries) {
    if (!Array.isArray(entries)) return false
    // 第一次 sync（没有 build）时先按当前条目算单元格尺寸，否则所有 Brep 都会
    // 落进一个 1e-3 的格子，等于没分块。
    if (this.cellSize <= 0 && entries.length > 0) {
      const records = []
      for (const entry of entries) {
        if (!isRecord(entry) || !isBounds(entry.bounds)) continue
        records.push({ bounds: entry.bounds })
      }
      this.cellSize = this.#computeCellSize(records)
    }
    let changed = false
    const present = new Set()
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.id !== 'string') continue
      present.add(entry.id)
      if (this.addEntry(entry)) changed = true
    }
    for (const id of [...this.records.keys()]) {
      if (present.has(id)) continue
      if (this.removeEntry(id)) changed = true
    }
    return changed
  }

  /** 全量重建（文档切换/单元格尺寸变化时）：重算单元格大小并按 id 稳定重排。 */
  build() {
    const records = [...this.records.values()].filter((record) => record.removed !== true)
    for (const key of [...this.groups.keys()]) this.disposeGroup(key)
    this.groups.clear()
    this.cellChunks.clear()
    this.dirty.clear()
    this.cellSize = this.#computeCellSize(records)
    records.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    for (const record of records) {
      record.groupKey = null
      this.#assign(record)
      this.dirty.add(record.groupKey)
    }
    this.flush()
    return this.objects()
  }

  /** 重建脏分块；返回实际重建的分块 key。 */
  flush() {
    const rebuilt = []
    for (const key of [...this.dirty]) {
      this.dirty.delete(key)
      const group = this.groups.get(key)
      if (group === undefined) continue
      if (group.records.length === 0) {
        this.disposeGroup(key)
        continue
      }
      this.#rebuildGroup(key)
      rebuilt.push(key)
    }
    return rebuilt
  }

  /** 当前世界包围盒（没有记录时返回 null）。 */
  bounds() {
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    for (const record of this.records.values()) {
      if (record.removed === true) continue
      for (let axis = 0; axis < 3; axis += 1) {
        const min = record.bounds.min[axis]
        const max = record.bounds.max[axis]
        if (axis === 0) {
          if (min < minX) minX = min
          if (max > maxX) maxX = max
        } else if (axis === 1) {
          if (min < minY) minY = min
          if (max > maxY) maxY = max
        } else {
          if (min < minZ) minZ = min
          if (max > maxZ) maxZ = max
        }
      }
    }
    if (!(maxX >= minX)) return null
    return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
  }

  /** 场景绘制对象（LineSegments；由视口负责挂到 root）。 */
  objects() {
    const list = []
    for (const group of this.groups.values()) {
      if (group.object !== null) list.push(group.object)
    }
    return list
  }

  /** 拾取代理（不进场景，只进 Raycaster 目标列表）。 */
  pickables() {
    const list = []
    for (const group of this.groups.values()) {
      if (group.proxy !== null) list.push(group.proxy)
    }
    return list
  }

  /** 线材质（视口登记剖切/显示模式用；只有普通/锁定两个）。 */
  lineMaterials() {
    return [this.normalMaterial, this.lockedMaterial]
  }

  recordOf(id) {
    return this.records.get(id) ?? null
  }

  entryIds() {
    return [...this.records.keys()]
  }

  /**
   * 射线命中反查：`faceIndex` 是分块拾取几何里的三角形序号，每个 bbox 固定
   * 12 个三角形 → 记录序号 = floor(faceIndex / 12)。
   */
  recordAtTriangle(groupKey, faceIndex) {
    if (!Number.isInteger(faceIndex) || faceIndex < 0) return null
    const group = this.groups.get(groupKey)
    if (group === undefined) return null
    const record = group.records[Math.floor(faceIndex / 12)]
    if (record === undefined || record.removed === true) return null
    return record
  }

  /** 选中变化：只重写受影响记录的 8 个顶点色，不重建几何。 */
  updateSelection(selectedSet, changedIds) {
    if (!(selectedSet instanceof Set) || !Array.isArray(changedIds)) return 0
    let updated = 0
    for (const id of changedIds) {
      const record = this.records.get(id)
      if (record === undefined || record.removed === true) continue
      const next = selectedSet.has(id) && record.locked !== true
      if (record.selected === next) continue
      record.selected = next
      const group = this.groups.get(record.groupKey)
      if (group === undefined || group.object === null) continue
      const colors = group.object.geometry?.attributes?.color
      if (colors === undefined || colors === null) continue
      const index = group.records.indexOf(record)
      if (index < 0) continue
      this.#writeRecordColor(record, colors.array, index * 8 * 3)
      if (typeof colors.addUpdateRange === 'function') {
        colors.addUpdateRange(index * 8 * 3, 8 * 3)
        colors.needsUpdate = true
      } else {
        colors.needsUpdate = true
      }
      updated += 1
    }
    this.selectionUpdates += updated
    return updated
  }

  /** 验收/调试摘要。 */
  info() {
    let vertices = 0
    let edgeSegments = 0
    let triangles = 0
    for (const group of this.groups.values()) {
      vertices += group.records.length * 8
      edgeSegments += group.records.length * 12
      triangles += group.records.length * 12
    }
    return {
      records: this.records.size,
      groups: this.groups.size,
      drawObjects: this.objects().length,
      pickProxies: this.pickables().length,
      vertices,
      edgeSegments,
      triangles,
      cellSize: this.cellSize,
      recordsPerChunk: this.recordsPerChunk,
      rebuildCount: this.rebuildCount,
      selectionUpdates: this.selectionUpdates ?? 0,
    }
  }

  /** 释放几何/材质/拾取代理（场景对象由视口先摘除）。 */
  dispose() {
    for (const key of [...this.groups.keys()]) this.disposeGroup(key)
    this.groups.clear()
    this.cellChunks.clear()
    this.records.clear()
    this.dirty.clear()
    this.normalMaterial.dispose()
    this.lockedMaterial.dispose()
  }

  disposeGroup(key) {
    const group = this.groups.get(key)
    if (group === undefined) return
    if (group.object !== null) {
      group.object.geometry?.dispose?.()
      group.object = null
    }
    if (group.proxy !== null) {
      group.proxy.geometry?.dispose?.()
      group.proxy = null
    }
    this.groups.delete(key)
    const chunks = this.cellChunks.get(group.cellKey)
    if (chunks !== undefined) {
      const index = chunks.indexOf(key)
      if (index >= 0) chunks.splice(index, 1)
      if (chunks.length === 0) this.cellChunks.delete(group.cellKey)
    }
  }

  /* ── 内部分组/几何构建 ───────────────────────────────────────── */

  #computeCellSize(records) {
    if (records.length === 0) return 0
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    for (const record of records) {
      if (record.bounds.min[0] < minX) minX = record.bounds.min[0]
      if (record.bounds.min[1] < minY) minY = record.bounds.min[1]
      if (record.bounds.min[2] < minZ) minZ = record.bounds.min[2]
      if (record.bounds.max[0] > maxX) maxX = record.bounds.max[0]
      if (record.bounds.max[1] > maxY) maxY = record.bounds.max[1]
      if (record.bounds.max[2] > maxZ) maxZ = record.bounds.max[2]
    }
    const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6)
    return extent / this.cellDivisions
  }

  #cellKeyOf(record) {
    const size = this.cellSize > 0 ? this.cellSize : 1e-3
    const cx = Math.floor((record.bounds.min[0] + record.bounds.max[0]) / 2 / size)
    const cy = Math.floor((record.bounds.min[1] + record.bounds.max[1]) / 2 / size)
    const cz = Math.floor((record.bounds.min[2] + record.bounds.max[2]) / 2 / size)
    return `${cx},${cy},${cz}|${record.locked ? 'L' : 'N'}`
  }

  #assign(record) {
    const cellKey = this.#cellKeyOf(record)
    let chunks = this.cellChunks.get(cellKey)
    if (chunks === undefined) {
      chunks = []
      this.cellChunks.set(cellKey, chunks)
    }
    // 最后一个分块还有空位就放进去；否则新开一个。
    let key = null
    for (let index = chunks.length - 1; index >= 0; index -= 1) {
      const candidate = chunks[index]
      const group = this.groups.get(candidate)
      if (group !== undefined && group.records.length < this.recordsPerChunk) {
        key = candidate
        break
      }
    }
    if (key === null) {
      const seq = chunks.length
      key = `${cellKey}|${seq}`
      this.groups.set(key, {
        key,
        cellKey,
        locked: record.locked,
        records: [],
        object: null,
        proxy: null,
      })
      chunks.push(key)
    }
    const group = this.groups.get(key)
    record.groupKey = key
    group.records.push(record)
    return key
  }

  #rebuildGroup(key) {
    const group = this.groups.get(key)
    if (group === undefined) return
    this.rebuildCount += 1
    const count = group.records.length
    const positions = new Float32Array(count * 8 * 3)
    const colors = new Float32Array(count * 8 * 3)
    const indices = new Uint32Array(count * 24)
    const proxyPositions = new Float32Array(count * 8 * 3)
    const proxyIndices = new Uint32Array(count * 36)
    for (let index = 0; index < count; index += 1) {
      const record = group.records[index]
      if (record === undefined) continue
      const vertexBase = index * 8 * 3
      this.#writeRecordCorners(record, positions, vertexBase)
      this.#writeRecordColor(record, colors, vertexBase)
      // 拾取代理复用同一份 8 角点坐标。
      proxyPositions.set(positions.subarray(vertexBase, vertexBase + 24), vertexBase)
      const lineBase = index * 24
      for (let edge = 0; edge < 12; edge += 1) {
        const pair = EDGE_PAIRS[edge]
        indices[lineBase + edge * 2] = index * 8 + pair[0]
        indices[lineBase + edge * 2 + 1] = index * 8 + pair[1]
      }
      const triangleBase = index * 36
      for (let triangle = 0; triangle < 12; triangle += 1) {
        const corners = BOX_TRIANGLES[triangle]
        proxyIndices[triangleBase + triangle * 3] = index * 8 + corners[0]
        proxyIndices[triangleBase + triangle * 3 + 1] = index * 8 + corners[1]
        proxyIndices[triangleBase + triangle * 3 + 2] = index * 8 + corners[2]
      }
    }

    if (group.object === null) {
      group.object = new THREE.LineSegments(new THREE.BufferGeometry(), this.normalMaterial)
      group.object.renderOrder = 1
      group.object.userData.bioBrepBatch = group.key
    }
    const geometry = group.object.geometry
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.setIndex(new THREE.BufferAttribute(indices, 1))
    geometry.computeBoundingSphere()
    group.object.material = group.locked ? this.lockedMaterial : this.normalMaterial

    if (group.proxy === null) {
      const proxy = new THREE.Mesh(new THREE.BufferGeometry(), PICK_MATERIAL)
      proxy.userData.bioBrepPick = { builder: this, groupKey: group.key }
      proxy.matrixAutoUpdate = false
      proxy.updateMatrixWorld(true)
      group.proxy = proxy
    }
    const proxyGeometry = group.proxy.geometry
    proxyGeometry.setAttribute('position', new THREE.BufferAttribute(proxyPositions, 3))
    proxyGeometry.setIndex(new THREE.BufferAttribute(proxyIndices, 1))
    proxyGeometry.computeBoundingSphere()
  }

  #writeRecordCorners(record, target, offset) {
    const { min, max } = record.bounds
    for (let corner = 0; corner < 8; corner += 1) {
      const signs = CORNER_SIGNS[corner]
      target[offset + corner * 3] = signs[0] === 0 ? min[0] : max[0]
      target[offset + corner * 3 + 1] = signs[1] === 0 ? min[1] : max[1]
      target[offset + corner * 3 + 2] = signs[2] === 0 ? min[2] : max[2]
    }
  }

  #writeRecordColor(record, target, offset) {
    const color = this._color
    if (record.locked === true) color.setHex(this.lockedColor)
    else if (record.selected === true) color.setHex(this.selectedColor)
    else color.setHex(record.color)
    for (let corner = 0; corner < 8; corner += 1) {
      target[offset + corner * 3] = color.r
      target[offset + corner * 3 + 1] = color.g
      target[offset + corner * 3 + 2] = color.b
    }
  }
}

/** 创建构建器（与 `new BrepBatchBuilder` 等价的工厂，便于调用方统一风格）。 */
export function createBrepBatchBuilder(options = {}) {
  return new BrepBatchBuilder(options)
}
