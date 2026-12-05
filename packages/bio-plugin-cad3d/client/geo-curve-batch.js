/**
 * 曲线/点的**合批绘制**（P295）。
 *
 * 背景：`geo-viewport` 原来每条曲线建一个 `BufferGeometry` + `Material` +
 * `Line`/`LineSegments`，10 万条曲线就是 10 万次 draw call、10 万份 VAO 和
 * 10 万次 Raycaster 对象遍历。这里把**同一种显示样式**的曲线合并成少量
 * `LineSegments`（按空间分块，便于视锥剔除），颜色进顶点色，选中只改颜色。
 *
 * ## 数据布局
 *
 * 每个分块一份 `position` + `color`，每段固定 2 个顶点（共享顶点也复制一份，
 * 与 `LineSegments` 的取段口径一致）：第 i 段占顶点 2i、2i+1。因此
 * `Raycaster` 返回的顶点序号 `index` 满足 `segment = index >> 1`，可以 O(1)
 * 反查到对象 id；分块内维护 `segment → record` 的 `Uint32Array`。
 *
 * ## 拾取宽相
 *
 * 渲染分块（≤8 个）太大，单次 raycast 仍会逐段算距离。这里给每个分块再切
 * **拾取代理**：一个代理共享同一份顶点数组、只覆盖一段 `drawRange`，并手工
 * 设置该段的包围球；代理不进场景（不产生 draw call），只参与
 * `Raycaster.intersectObjects`。three 的 `Line.raycast` 会先测包围球，
 * 因此一次拾取只精测射线穿过的几段，而不是整份文档。
 *
 * ## 选中只改颜色
 *
 * `record` 记住基色/锁定/选中；`updateSelection` 只重写受影响记录的顶点色，
 * 不重建几何、不重建材质。锁定态的"降透明"在深色画布上按 `color*opacity +
 * background*(1-opacity)` 预混，避免为每顶点 alpha 写自定义 shader。
 */

import * as THREE from 'three'

const DEFAULT_BACKGROUND = 0x0b1015
const LINE_BASE_OPACITY = 0.9
const LINE_LOCKED_OPACITY = 0.45
const POINT_BASE_OPACITY = 0.95
const POINT_LOCKED_OPACITY = 0.5
const POINT_SELECTED_OPACITY = 1
const DEFAULT_PICK_BLOCK_SEGMENTS = 64

const _color = new THREE.Color()
const _background = new THREE.Color(DEFAULT_BACKGROUND)

/** 渲染对象与拾取代理共用的空材质：代理不进场景，材质只满足 three 的对象契约。 */
const PICK_LINE_MATERIAL = new THREE.LineBasicMaterial()
const PICK_POINT_MATERIAL = new THREE.PointsMaterial()

function clampChunks(count) {
  if (count <= 48) return 1
  if (count <= 400) return 2
  if (count <= 2000) return 4
  return 8
}

/** 分块：按包围盒中心递归二分，目标块数不超过 `target`，块大小尽量均衡。 */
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
      const center = item.center
      for (let axis = 0; axis < 3; axis += 1) {
        if (center[axis] < min[axis]) min[axis] = center[axis]
        if (center[axis] > max[axis]) max[axis] = center[axis]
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

/** 顶点数组（每段 2 顶点）的包围球：拾取代理的宽相用它。 */
function boundsOf(positionArray, startVertex, vertexCount) {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let vertex = startVertex; vertex < startVertex + vertexCount; vertex += 1) {
    const base = vertex * 3
    const x = positionArray[base]
    const y = positionArray[base + 1]
    const z = positionArray[base + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2)
  const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2
  return new THREE.Sphere(center, Number.isFinite(radius) ? radius : 0)
}

/**
 * 合批构建器。
 *
 * 构造参数：
 *  - `background`：深色画布底色（锁定态按透明度预混用）；
 *  - `colors`：`{selected, locked}` 数字色（token 读不到时由调用方给缺省）；
 *  - `pickBlockSegments`：每个拾取代理覆盖的段数。
 */
export class CurveBatchBuilder {
  constructor(options = {}) {
    this.background = new THREE.Color(
      Number.isInteger(options.background) ? options.background : DEFAULT_BACKGROUND,
    )
    this.selectedColor = Number.isInteger(options.selected) ? options.selected : 0xffb454
    this.lockedColor = Number.isInteger(options.locked) ? options.locked : 0x8b929c
    this.pickBlockSegments = Number.isInteger(options.pickBlockSegments)
      ? Math.max(32, options.pickBlockSegments)
      : DEFAULT_PICK_BLOCK_SEGMENTS
    /** @type {Array<object>} */
    this.segmentEntries = []
    /** @type {Array<object>} */
    this.pointEntries = []
    this.built = null
    this.lineMaterial = null
    this.pointMaterial = null
  }

  /**
   * 加入一条曲线（每段 2 个顶点）。
   *
   * @param {{id:string, kind:string, locked:boolean, selected:boolean,
   *   base:number, flat:Float32Array, center:number[]}} entry
   */
  addSegments(entry) {
    this.segmentEntries.push(entry)
  }

  /** 加入一个点。 */
  addPoint(entry) {
    this.pointEntries.push(entry)
  }

  /** 记录当前显示态用的颜色（预混），返回 0..1 的三元组。 */
  resolveColor(baseColor, locked, selected) {
    _color.setHex(locked ? this.lockedColor : selected ? this.selectedColor : baseColor)
    const opacity = locked
      ? LINE_LOCKED_OPACITY
      : selected
        ? 1
        : LINE_BASE_OPACITY
    return [
      _color.r * opacity + this.background.r * (1 - opacity),
      _color.g * opacity + this.background.g * (1 - opacity),
      _color.b * opacity + this.background.b * (1 - opacity),
    ]
  }

  /** 点用另一套透明度（点材质自带 depthWrite=false）。 */
  resolvePointColor(baseColor, locked, selected) {
    _color.setHex(locked ? this.lockedColor : selected ? this.selectedColor : baseColor)
    const opacity = locked
      ? POINT_LOCKED_OPACITY
      : selected
        ? POINT_SELECTED_OPACITY
        : POINT_BASE_OPACITY
    return [
      _color.r * opacity + this.background.r * (1 - opacity),
      _color.g * opacity + this.background.g * (1 - opacity),
      _color.b * opacity + this.background.b * (1 - opacity),
    ]
  }

  /**
   * 构建分块几何、拾取代理与记录表。
   *
   * 返回的 `objects` 由调用方挂到场景里；`pickables` 只给 Raycaster 用，不进场景。
   * 重复调用会先释放上一份构建结果。
   */
  build() {
    this.dispose()
    const built = {
      objects: [],
      pickables: [],
      ranges: new Map(),
      pointRanges: new Map(),
      records: [],
      pointRecords: [],
      chunkColorAttributes: [],
      chunkPositionAttributes: [],
      segmentCount: 0,
      pointCount: 0,
      chunkCount: 0,
      pickProxyCount: 0,
    }
    this.built = built

    if (this.segmentEntries.length > 0) {
      this.buildSegments(built)
    }
    if (this.pointEntries.length > 0) {
      this.buildPoints(built)
    }
    return built
  }

  buildSegments(built) {
    const target = clampChunks(this.segmentEntries.length)
    const groups = splitGroups(this.segmentEntries, target)
    if (this.lineMaterial === null) {
      this.lineMaterial = new THREE.LineBasicMaterial({ vertexColors: true })
    }
    for (const group of groups) {
      // 分块内按坐标排序：拾取代理按连续段切，排序后每块的包围球更紧，
      // 射线宽相能跳过更多块（不改变绘制内容/拾取语义）。
      group.sort(
        (a, b) =>
          a.center[0] - b.center[0] ||
          a.center[1] - b.center[1] ||
          a.center[2] - b.center[2],
      )
      let vertexTotal = 0
      for (const entry of group) vertexTotal += entry.flat.length / 3
      const positions = new Float32Array(vertexTotal * 3)
      const colors = new Float32Array(vertexTotal * 3)
      const chunk = {
        index: built.chunkCount,
        geometry: null,
        object: null,
        positions,
        colors,
        recordIndex: new Uint32Array(vertexTotal / 2),
        segmentCount: vertexTotal / 2,
        /** 本分块的拾取代理：P2 增量更新按 drawRange 只重算覆盖被改段的代理。 */
        pickables: [],
      }
      built.chunkCount += 1
      let cursor = 0
      let segment = 0
      for (const entry of group) {
        const record = {
          id: entry.id,
          kind: entry.kind,
          base: entry.base,
          locked: entry.locked,
          selected: entry.selected,
          /** P301：删除只做脏更新——记录保留、标 removed，拾取与选中跳过。 */
          removed: false,
          chunk,
          vertexStart: cursor,
          vertexCount: entry.flat.length / 3,
          segmentStart: segment,
          segmentCount: entry.flat.length / 6,
          color: this.resolveColor(entry.base, entry.locked, entry.selected),
        }
        built.records.push(record)
        const recordIndex = built.records.length - 1
        built.ranges.set(entry.id, {
          chunk,
          record,
          base: entry.flat,
          vertexStart: cursor,
        })
        positions.set(entry.flat, cursor * 3)
        this.writeRecordColor(chunk, record)
        for (let index = 0; index < record.segmentCount; index += 1) {
          chunk.recordIndex[segment + index] = recordIndex
        }
        cursor += record.vertexCount
        segment += record.segmentCount
        built.segmentCount += record.segmentCount
      }

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      const object = new THREE.LineSegments(geometry, this.lineMaterial)
      object.renderOrder = 1
      object.userData.bioCurveBatch = true
      object.frustumCulled = true
      chunk.geometry = geometry
      chunk.object = object
      built.objects.push(object)
      built.chunkColorAttributes.push(geometry.attributes.color)
      built.chunkPositionAttributes.push(geometry.attributes.position)
      built.pickables.push(...this.buildLinePickProxies(chunk))
    }
    built.lineMaterial = this.lineMaterial
  }

  /** 每个分块再切拾取代理：共享顶点数组、独立 drawRange + 包围球。 */
  buildLinePickProxies(chunk) {
    const proxies = []
    const segments = chunk.segmentCount
    for (let start = 0; start < segments; start += this.pickBlockSegments) {
      const end = Math.min(segments, start + this.pickBlockSegments)
      const startVertex = start * 2
      const vertexCount = (end - start) * 2
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3))
      geometry.setDrawRange(startVertex, vertexCount)
      geometry.boundingSphere = boundsOf(chunk.positions, startVertex, vertexCount)
      const proxy = new THREE.LineSegments(geometry, PICK_LINE_MATERIAL)
      proxy.userData.bioCurvePick = { chunk }
      proxy.updateMatrixWorld(true)
      proxies.push(proxy)
      chunk.pickProxyCount = (chunk.pickProxyCount ?? 0) + 1
    }
    chunk.pickables = proxies
    return proxies
  }

  buildPoints(built) {
    const target = clampChunks(this.pointEntries.length)
    const groups = splitGroups(this.pointEntries, target)
    if (this.pointMaterial === null) {
      this.pointMaterial = new THREE.PointsMaterial({
        vertexColors: true,
        size: 7,
        sizeAttenuation: false,
        depthWrite: false,
      })
    }
    for (const group of groups) {
      const positions = new Float32Array(group.length * 3)
      const colors = new Float32Array(group.length * 3)
      const chunk = {
        index: built.chunkCount,
        geometry: null,
        object: null,
        positions,
        colors,
        recordIndex: new Uint32Array(group.length),
        pointCount: group.length,
        pickables: [],
      }
      built.chunkCount += 1
      for (let index = 0; index < group.length; index += 1) {
        const entry = group[index]
        positions.set(entry.position, index * 3)
        const record = {
          id: entry.id,
          kind: entry.kind,
          base: entry.base,
          locked: entry.locked,
          selected: entry.selected,
          removed: false,
          chunk,
          pointIndex: index,
          color: this.resolvePointColor(entry.base, entry.locked, entry.selected),
        }
        built.pointRecords.push(record)
        built.pointRanges.set(entry.id, { chunk, record, base: entry.position, pointIndex: index })
        chunk.recordIndex[index] = built.pointRecords.length - 1
        this.writePointColor(chunk, record)
        built.pointCount += 1
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      const object = new THREE.Points(geometry, this.pointMaterial)
      object.renderOrder = 2
      object.userData.bioPointBatch = true
      chunk.geometry = geometry
      chunk.object = object
      built.objects.push(object)
      built.chunkColorAttributes.push(geometry.attributes.color)
      built.chunkPositionAttributes.push(geometry.attributes.position)
      built.pickables.push(...this.buildPointPickProxies(chunk))
    }
    built.pointMaterial = this.pointMaterial
  }

  buildPointPickProxies(chunk) {
    const proxies = []
    const points = chunk.pointCount
    const block = Math.max(64, this.pickBlockSegments)
    for (let start = 0; start < points; start += block) {
      const end = Math.min(points, start + block)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3))
      geometry.setDrawRange(start, end - start)
      geometry.boundingSphere = boundsOf(chunk.positions, start, end - start)
      const proxy = new THREE.Points(geometry, PICK_POINT_MATERIAL)
      proxy.userData.bioPointPick = { chunk }
      proxy.updateMatrixWorld(true)
      proxies.push(proxy)
      chunk.pickProxyCount = (chunk.pickProxyCount ?? 0) + 1
    }
    chunk.pickables = proxies
    return proxies
  }

  writeRecordColor(chunk, record) {
    const [r, g, b] = record.color
    const colors = chunk.colors
    for (let vertex = record.vertexStart; vertex < record.vertexStart + record.vertexCount; vertex += 1) {
      const base = vertex * 3
      colors[base] = r
      colors[base + 1] = g
      colors[base + 2] = b
    }
  }

  writePointColor(chunk, record) {
    const [r, g, b] = record.color
    const base = record.pointIndex * 3
    chunk.colors[base] = r
    chunk.colors[base + 1] = g
    chunk.colors[base + 2] = b
  }

  /**
   * 选中变化：只改受影响记录的顶点色。
   *
   * @param {Set<string>} selectedSet
   * @param {Iterable<string>} changedIds
   * @returns {number} 实际更新的记录数
   */
  updateSelection(selectedSet, changedIds) {
    if (this.built === null) return 0
    let updated = 0
    const dirtyChunks = new Set()
    const apply = (ranges, write) => {
      for (const id of changedIds) {
        const range = ranges.get(id)
        if (range === undefined) continue
        const record = range.record
        if (record.removed === true) continue
        record.selected = selectedSet.has(id)
        record.color = write(record)
        dirtyChunks.add(range.chunk)
        updated += 1
      }
    }
    apply(this.built.ranges, (record) =>
      this.resolveColor(record.base, record.locked, record.selected),
    )
    apply(this.built.pointRanges, (record) =>
      this.resolvePointColor(record.base, record.locked, record.selected),
    )
    for (const chunk of dirtyChunks) {
      chunk.geometry.attributes.color.needsUpdate = true
    }
    return updated
  }

  /** 文档变化但几何未变（锁定/颜色/图层样式）：同步基色与锁定态后重刷颜色。 */
  syncStyles(segmentEntries, pointEntries, selectedSet) {
    if (this.built === null) return
    const segmentById = new Map(segmentEntries.map((entry) => [entry.id, entry]))
    const pointById = new Map(pointEntries.map((entry) => [entry.id, entry]))
    const dirtyChunks = new Set()
    for (const record of this.built.records) {
      if (record.removed === true) continue
      const entry = segmentById.get(record.id)
      if (entry === undefined) continue
      record.base = entry.base
      record.locked = entry.locked
      record.selected = selectedSet.has(record.id)
      record.color = this.resolveColor(record.base, record.locked, record.selected)
      this.writeRecordColor(record.chunk, record)
      dirtyChunks.add(record.chunk)
    }
    for (const record of this.built.pointRecords) {
      if (record.removed === true) continue
      const entry = pointById.get(record.id)
      if (entry === undefined) continue
      record.base = entry.base
      record.locked = entry.locked
      record.selected = selectedSet.has(record.id)
      record.color = this.resolvePointColor(record.base, record.locked, record.selected)
      this.writePointColor(record.chunk, record)
      dirtyChunks.add(record.chunk)
    }
    for (const chunk of dirtyChunks) {
      chunk.geometry.attributes.color.needsUpdate = true
    }
  }

  /**
   * P301：删除对象的**脏更新**。
   *
   * 服务端删除一个对象后，文档引用会整体变化；如果走通用 rebuild，就要重新
   * 采样/重算全部合批几何（10 万曲线约 1 s）。删除只是“少几条记录”，没必要
   * 动其它对象的顶点与分块：这里把记录标 `removed`，并把该记录的段写成
   * 零长度 + 背景色（视觉消失），只上传受影响的分块属性。拾取/选中通过
   * `record.removed` 跳过，因此不可见也不可选。
   *
   * @param {Iterable<string>} ids
   * @returns {{records:number, segments:number, points:number}} 实际移除量
   */
  removeEntries(ids) {
    if (this.built === null) return { records: 0, segments: 0, points: 0 }
    const removed = { records: 0, segments: 0, points: 0 }
    let builtSegmentCount = 0
    let builtPointCount = 0
    const dirtyChunks = new Set()
    const removeRange = (range, isPoint) => {
      const record = range.record
      if (record.removed === true) return
      record.removed = true
      const chunk = range.chunk
      if (isPoint) {
        // 点：涂背景色（点本身只有一个顶点，位置不动避免影响分块包围球）；
        // 拾取/选中按 record.removed 跳过。
        const base = record.pointIndex * 3
        chunk.colors[base] = this.background.r
        chunk.colors[base + 1] = this.background.g
        chunk.colors[base + 2] = this.background.b
        chunk.geometry.attributes.color.needsUpdate = true
        removed.points += 1
        builtPointCount += 1
      } else {
        const start = range.vertexStart * 3
        // 段变成零长度：两个顶点都写到第一个顶点，LineSegments 不会画出线。
        const x = chunk.positions[start]
        const y = chunk.positions[start + 1]
        const z = chunk.positions[start + 2]
        const vertexCount = record.vertexCount
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
          const base = start + vertex * 3
          chunk.positions[base] = x
          chunk.positions[base + 1] = y
          chunk.positions[base + 2] = z
        }
        for (let vertex = 0; vertex < vertexCount; vertex += 1) {
          const base = (range.vertexStart + vertex) * 3
          chunk.colors[base] = this.background.r
          chunk.colors[base + 1] = this.background.g
          chunk.colors[base + 2] = this.background.b
        }
        chunk.geometry.attributes.position.needsUpdate = true
        chunk.geometry.attributes.color.needsUpdate = true
        // 分块包围球仍是保守的（含已移除点），只影响宽相，不影响正确性。
        removed.segments += record.segmentCount
        builtSegmentCount += record.segmentCount
      }
      dirtyChunks.add(chunk)
      removed.records += 1
    }
    for (const id of ids) {
      const range = this.built.ranges.get(id)
      if (range !== undefined) {
        removeRange(range, false)
        continue
      }
      const pointRange = this.built.pointRanges.get(id)
      if (pointRange !== undefined) removeRange(pointRange, true)
    }
    // 调试/验收摘要同步减量（`info()` 的 segmentCount/pointCount）。
    this.built.segmentCount = Math.max(0, this.built.segmentCount - builtSegmentCount)
    this.built.pointCount = Math.max(0, this.built.pointCount - builtPointCount)
    return removed
  }

  /**
   * P2 场景增量：**原地**重写一条曲线记录的顶点与颜色。
   *
   * 调用方保证 `entry.flat.length` 与记录当前顶点数一致（拓扑没变）；顶点数变了
   * 说明采样段数/多段线点数变化，需要整份合批重排，调用方应回退全量重建。
   * 只上传该分块的 position/color，并只重算覆盖该记录的拾取代理包围球——
   * 其它分块/其它记录的顶点、VAO、拾取代理都不动。
   *
   * @param {string} id
   * @param {{kind:string, locked:boolean, selected:boolean, base:number,
   *   flat:Float32Array}} entry
   * @returns {boolean} 是否完成原地更新
   */
  updateSegments(id, entry) {
    const range = this.built?.ranges.get(id)
    if (range === undefined || range.record.removed === true) return false
    const record = range.record
    if (!(entry.flat instanceof Float32Array)) return false
    if (record.vertexCount !== entry.flat.length / 3) return false
    const chunk = range.chunk
    chunk.positions.set(entry.flat, range.vertexStart * 3)
    record.kind = entry.kind
    record.base = entry.base
    record.locked = entry.locked
    record.selected = entry.selected
    record.color = this.resolveColor(entry.base, entry.locked, entry.selected)
    range.base = entry.flat
    this.writeRecordColor(chunk, record)
    chunk.geometry.attributes.position.needsUpdate = true
    chunk.geometry.attributes.color.needsUpdate = true
    // 顶点动了：three 的视锥剔除/射线都会复用缓存包围球，必须让它按需重算。
    chunk.geometry.boundingSphere = null
    chunk.geometry.boundingBox = null
    this.refreshSegmentPickBounds(chunk, range)
    return true
  }

  /** P2：原地更新一个点（位置/样式/选中）；点永远只有一个顶点。 */
  updatePoint(id, entry) {
    const range = this.built?.pointRanges.get(id)
    if (range === undefined || range.record.removed === true) return false
    const position = entry.position
    if (!Array.isArray(position) && !(position instanceof Float32Array)) return false
    if (position.length !== 3) return false
    const chunk = range.chunk
    const record = range.record
    chunk.positions[range.pointIndex * 3] = position[0]
    chunk.positions[range.pointIndex * 3 + 1] = position[1]
    chunk.positions[range.pointIndex * 3 + 2] = position[2]
    record.kind = entry.kind
    record.base = entry.base
    record.locked = entry.locked
    record.selected = entry.selected
    record.color = this.resolvePointColor(entry.base, entry.locked, entry.selected)
    range.base = position
    this.writePointColor(chunk, record)
    chunk.geometry.attributes.position.needsUpdate = true
    chunk.geometry.attributes.color.needsUpdate = true
    chunk.geometry.boundingSphere = null
    chunk.geometry.boundingBox = null
    for (const proxy of chunk.pickables ?? []) {
      const drawRange = proxy.geometry.drawRange
      const start = drawRange.start ?? 0
      const count = drawRange.count ?? Infinity
      if (range.pointIndex < start || range.pointIndex >= start + count) continue
      proxy.geometry.boundingSphere = boundsOf(chunk.positions, start, Math.min(count, chunk.pointCount - start))
    }
    return true
  }

  /** 只重算覆盖被改记录的拾取代理包围球（每个分块几十个代理，O(代理数)）。 */
  refreshSegmentPickBounds(chunk, range) {
    const start = range.vertexStart
    const end = range.vertexStart + range.record.vertexCount
    for (const proxy of chunk.pickables ?? []) {
      const drawRange = proxy.geometry.drawRange
      const proxyStart = drawRange.start ?? 0
      const proxyEnd = proxyStart + (drawRange.count ?? 0)
      if (proxyEnd <= start || proxyStart >= end) continue
      proxy.geometry.boundingSphere = boundsOf(chunk.positions, proxyStart, proxyEnd - proxyStart)
    }
  }

  /** 变换预览：把对象段写到位置属性（Gumball 拖拽实时预览）。 */
  writePreview(id, matrix) {
    const range = this.built?.ranges.get(id)
    if (range === undefined || range.record.removed === true) return false
    const attribute = range.chunk.geometry.attributes.position
    const array = attribute.array
    const base = range.base
    const vertex = new THREE.Vector3()
    for (let index = 0; index < range.record.vertexCount; index += 1) {
      vertex.set(base[index * 3], base[index * 3 + 1], base[index * 3 + 2]).applyMatrix4(matrix)
      const offset = range.vertexStart + index
      array[offset * 3] = vertex.x
      array[offset * 3 + 1] = vertex.y
      array[offset * 3 + 2] = vertex.z
    }
    attribute.needsUpdate = true
    return true
  }

  /** 预览还原：把对象原始段写回。 */
  restorePreview(id) {
    const range = this.built?.ranges.get(id)
    if (range === undefined || range.record.removed === true) return false
    const attribute = range.chunk.geometry.attributes.position
    attribute.array.set(range.base, range.vertexStart * 3)
    attribute.needsUpdate = true
    return true
  }

  /** 对象是否进了合批（控制点/Gumball 预览要用）。 */
  hasRange(id) {
    const range = this.built?.ranges.get(id)
    if (range === undefined) return false
    return range.record.removed !== true
  }

  /** 调试/验收快照（不暴露内部数组引用）。 */
  info() {
    if (this.built === null) {
      return {
        chunks: 0,
        segmentCount: 0,
        pointCount: 0,
        pickProxies: 0,
        segmentObjects: 0,
        pointObjects: 0,
        removedCount: 0,
      }
    }
    return {
      chunks: this.built.chunkCount,
      segmentCount: this.built.segmentCount,
      pointCount: this.built.pointCount,
      pickProxies: this.built.pickables.length,
      segmentObjects: this.built.objects.filter((object) => object.isLineSegments === true).length,
      pointObjects: this.built.objects.filter((object) => object.isPoints === true).length,
      removedCount:
        this.built.records.filter((record) => record.removed === true).length +
        this.built.pointRecords.filter((record) => record.removed === true).length,
    }
  }

  dispose() {
    const built = this.built
    if (built === null) return
    for (const object of built.objects) {
      object.geometry.dispose()
    }
    for (const proxy of built.pickables) {
      proxy.geometry.dispose()
    }
    built.objects.length = 0
    built.pickables.length = 0
    built.ranges.clear()
    built.pointRanges.clear()
    this.lineMaterial?.dispose()
    this.pointMaterial?.dispose()
    this.lineMaterial = null
    this.pointMaterial = null
    this.built = null
  }
}

/**
 * 几何指纹：文档变化时判断"曲线几何是否真的变了"。只哈希 id/kind/顶点，
 * 不含颜色/锁定/可见（可见性会改变条目集合，天然进哈希；颜色/锁定只影响
 * `syncStyles`）。碰撞用 32 位 FNV + 条目数/顶点数兜底。
 */
export function geometryPlanHash(segmentEntries, pointEntries) {
  let hash = 2166136261 >>> 0
  const mix = (value) => {
    hash = (hash ^ (value >>> 0)) >>> 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  const mixString = (text) => {
    for (let index = 0; index < text.length; index += 1) mix(text.charCodeAt(index))
  }
  let vertices = 0
  for (const entry of segmentEntries) {
    mixString(entry.id)
    mixString(entry.kind)
    mix(entry.flat.length)
    vertices += entry.flat.length
    for (let index = 0; index < entry.flat.length; index += 1) {
      // 坐标量化到 1e-4 m：同一份文档在两次重建间应完全一致；量化只用于
      // 抵御浮点末位差异，不改变实际绘制的顶点。
      mix(Math.round(entry.flat[index] * 10000))
    }
  }
  for (const entry of pointEntries) {
    mixString(entry.id)
    mixString(entry.kind)
    mix(7)
    vertices += 3
    for (let index = 0; index < 3; index += 1) mix(Math.round(entry.position[index] * 10000))
  }
  mix(segmentEntries.length)
  mix(pointEntries.length)
  mix(vertices)
  return hash >>> 0
}

/**
 * 单条曲线/点条目的几何指纹（P2 场景增量）。
 *
 * 与 {@link geometryPlanHash} 的单项混合口径一致（id/kind/顶点量化），但只算
 * **一个对象**。计划指纹由 {@link combinePlanHash} 用缓存的单项指纹组合得到，
 * 一次编辑只需要重算被改对象的那一项，而不是把 7 万个顶点重新扫一遍。
 */
export function segmentEntryGeometryHash(entry) {
  let hash = 2166136261 >>> 0
  const mix = (value) => {
    hash = (hash ^ (value >>> 0)) >>> 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  const mixString = (text) => {
    for (let index = 0; index < text.length; index += 1) mix(text.charCodeAt(index))
  }
  mixString(entry.id)
  mixString(entry.kind)
  mix(entry.flat.length)
  for (let index = 0; index < entry.flat.length; index += 1) {
    mix(Math.round(entry.flat[index] * 10000))
  }
  return hash >>> 0
}

/** 单个点条目的几何指纹。 */
export function pointEntryGeometryHash(entry) {
  let hash = 2166136261 >>> 0
  const mix = (value) => {
    hash = (hash ^ (value >>> 0)) >>> 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  const mixString = (text) => {
    for (let index = 0; index < text.length; index += 1) mix(text.charCodeAt(index))
  }
  mixString(entry.id)
  mixString(entry.kind)
  mix(7)
  for (let index = 0; index < 3; index += 1) mix(Math.round(entry.position[index] * 10000))
  return hash >>> 0
}

/**
 * 用每条目的缓存指纹组合出计划指纹。
 *
 * `entry.geometryHash` 缺失时现场计算（兼容旧调用）；视口侧在创建条目时写入，
 * 因此一次编辑的组合成本是 O(对象数) 的整数混合，而不是 O(顶点数)。
 */
export function combinePlanHash(segmentEntries, pointEntries) {
  let hash = 2166136261 >>> 0
  const mix = (value) => {
    hash = (hash ^ (value >>> 0)) >>> 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  let vertices = 0
  for (const entry of segmentEntries) {
    mix(entry.geometryHash ?? segmentEntryGeometryHash(entry))
    mix(entry.flat.length)
    vertices += entry.flat.length
  }
  for (const entry of pointEntries) {
    mix(entry.geometryHash ?? pointEntryGeometryHash(entry))
    mix(7)
    vertices += 3
  }
  mix(segmentEntries.length)
  mix(pointEntries.length)
  mix(vertices)
  return hash >>> 0
}

/**
 * 连续顶点 → 每段 2 顶点的扁平数组（`LineSegments` 口径）。
 *
 * @param {Array<Array<number>>} vertices
 * @returns {Float32Array}
 */
export function flattenSegments(vertices) {
  const segments = Math.max(0, vertices.length - 1)
  const flat = new Float32Array(segments * 6)
  for (let index = 0; index < segments; index += 1) {
    const a = vertices[index]
    const b = vertices[index + 1]
    const base = index * 6
    flat[base] = a[0]
    flat[base + 1] = a[1]
    flat[base + 2] = a[2]
    flat[base + 3] = b[0]
    flat[base + 4] = b[1]
    flat[base + 5] = b[2]
  }
  return flat
}

/** 端点对数组（`segments[i]` 是点）→ 每段 2 顶点的扁平数组。 */
export function flattenSegmentPairs(pairs) {
  const count = Math.floor((pairs?.length ?? 0) / 2)
  const flat = new Float32Array(count * 6)
  for (let index = 0; index < count; index += 1) {
    const a = pairs[index * 2]
    const b = pairs[index * 2 + 1]
    const base = index * 6
    flat[base] = a[0]
    flat[base + 1] = a[1]
    flat[base + 2] = a[2]
    flat[base + 3] = b[0]
    flat[base + 4] = b[1]
    flat[base + 5] = b[2]
  }
  return flat
}

/** 扁平顶点数组的包围盒中心（分块用）。 */
export function centerOfFlat(flat) {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index + 2 < flat.length; index += 3) {
    const x = flat[index]
    const y = flat[index + 1]
    const z = flat[index + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) return [0, 0, 0]
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
}
