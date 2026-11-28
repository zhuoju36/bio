/**
 * 几何文档 → 绘制数据 / 拾取 / 投影的**纯函数层**。
 *
 * 刻意不 import three、不碰 DOM：
 *  - `geo-viewport.js` 只负责把这里算好的顶点塞进 BufferGeometry；
 *  - 面板只负责把这里算好的长度/面积/包围盒排成文字；
 *  - Node 单测可以直接断言"4 个角、2 个三角形、长度 12、面积 8"。
 *
 * 文档结构见 `packages/bio-geo/src/types.ts`：
 * 点坐标是米制右手系（Z 向上）；直线/多段线/矩形面都**按 id 引用点**，
 * 因此点的位置变化会自动反映到引用它的对象上——这里每次调用都重新解析，
 * 不做任何缓存。
 */

/** 对象类型 → 中文名（面板、错误信息、拾取提示共用）。 */
export const GEO_KIND_LABELS = Object.freeze({
  point: '点',
  line: '直线',
  polyline: '多段线',
  'planar-surface': '矩形面',
})

/** 拾取优先级：点 > 线 > 面（数字小的先赢）。 */
export const GEO_PICK_PRIORITY = Object.freeze({
  point: 0,
  line: 1,
  polyline: 1,
  'planar-surface': 2,
})

/** 面板分组：点 / 曲线（直线 + 多段线）/ 面。 */
export const GEO_GROUPS = Object.freeze([
  { key: 'points', title: '点', kinds: ['point'] },
  { key: 'curves', title: '曲线', kinds: ['line', 'polyline'] },
  { key: 'surfaces', title: '面', kinds: ['planar-surface'] },
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 是否是一份可绘制的几何文档（字段与 bio-geo 的 `ArchDocument` 一致）。 */
export function isArchDocument(value) {
  return (
    isRecord(value) &&
    value.format === 'bio-arch' &&
    value.version === 1 &&
    value.units === 'm' &&
    Array.isArray(value.objects)
  )
}

/** 文档里的对象总数；没有文档时按 0（状态栏显示 0 而不是 NaN）。 */
export function objectCount(document) {
  return isArchDocument(document) ? document.objects.length : 0
}

function vec(value) {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const [x, y, z] = value
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 向量长度（m）。 */
export function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

/** 两点距离（m）。 */
export function distance(a, b) {
  return lengthOf(subtract(a, b))
}

/** 折线长度；`closed` 时把回边也算上，与 bio-geo 的 `polylineLength` 口径一致。 */
export function polylineLength(vertices, closed = false) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0
  let total = 0
  for (let index = 1; index < vertices.length; index += 1) {
    const previous = vertices[index - 1]
    const current = vertices[index]
    if (previous === undefined || current === undefined) return 0
    total += distance(previous, current)
  }
  if (closed) total += distance(vertices[vertices.length - 1], vertices[0])
  return total
}

/** 三点平行四边形面积：|(u-origin) × (v-origin)|（m²）。 */
export function surfaceArea(origin, u, v) {
  return lengthOf(cross(subtract(u, origin), subtract(v, origin)))
}

function resolvePoint(document, id) {
  if (!isArchDocument(document)) return undefined
  const object = document.objects.find((candidate) => candidate?.id === id)
  if (object === undefined || object.kind !== 'point') return undefined
  return vec(object.point)
}

/** 按 id 取对象（含防御性判断；文档平时由服务端校验）。 */
export function findObject(document, id) {
  if (!isArchDocument(document)) return undefined
  return document.objects.find((object) => object?.id === id)
}

/**
 * 文档 → 绘制数据。
 *
 * 返回的每个条目都带 `visible`：视图层跳过隐藏对象，但对象列表仍然列出它们
 * （可见性是样式，不是删除）。引用缺失的对象直接跳过——服务端校验保证合法，
 * 但 UI 不应因为一份坏文档整片空白。
 *
 * @param {object} document
 * @returns {{
 *   points: Array<object>,
 *   lines: Array<object>,
 *   polylines: Array<object>,
 *   surfaces: Array<object>,
 * }}
 */
export function buildDrawData(document) {
  const data = { points: [], lines: [], polylines: [], surfaces: [] }
  if (!isArchDocument(document)) return data

  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const style = isRecord(object.style) ? object.style : {}
    const visible = style.visible !== false
    const name = typeof style.name === 'string' ? style.name : ''

    if (object.kind === 'point') {
      const position = vec(object.point)
      if (position === undefined) continue
      data.points.push({ id: object.id, kind: 'point', position, visible, name })
      continue
    }

    if (object.kind === 'line') {
      const start = resolvePoint(document, object.start)
      const end = resolvePoint(document, object.end)
      if (start === undefined || end === undefined) continue
      data.lines.push({
        id: object.id,
        kind: 'line',
        start,
        end,
        vertices: [start, end],
        length: distance(start, end),
        visible,
        name,
      })
      continue
    }

    if (object.kind === 'polyline') {
      if (!Array.isArray(object.points)) continue
      const vertices = []
      let broken = false
      for (const ref of object.points) {
        const point = resolvePoint(document, ref)
        if (point === undefined) {
          broken = true
          break
        }
        vertices.push(point)
      }
      if (broken || vertices.length === 0) continue
      const closed = object.closed === true
      data.polylines.push({
        id: object.id,
        kind: 'polyline',
        vertices,
        closed,
        length: polylineLength(vertices, closed),
        visible,
        name,
      })
      continue
    }

    if (object.kind === 'planar-surface') {
      const origin = resolvePoint(document, object.origin)
      const uPoint = resolvePoint(document, object.u)
      const vPoint = resolvePoint(document, object.v)
      if (origin === undefined || uPoint === undefined || vPoint === undefined) continue
      // 平行四边形四角：origin、origin+u、origin+u+v、origin+v。
      const diagonal = add(subtract(uPoint, origin), subtract(vPoint, origin))
      const corners = [origin, uPoint, add(origin, diagonal), vPoint]
      data.surfaces.push({
        id: object.id,
        kind: 'planar-surface',
        corners,
        // 精确三角化：两个三角形共用 0–2 对角线，与 M1b 的平面网格一致。
        triangles: [
          [corners[0], corners[1], corners[2]],
          [corners[0], corners[2], corners[3]],
        ],
        area: surfaceArea(origin, uPoint, vPoint),
        visible,
        name,
      })
    }
  }

  return data
}

/** 文档包围盒（只由点对象决定：其它对象都是点的派生）。 */
export function collectBounds(document) {
  if (!isArchDocument(document)) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  for (const object of document.objects) {
    if (object?.kind !== 'point') continue
    const point = vec(object.point)
    if (point === undefined) continue
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  if (!found) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** 对象中心（点：自身；直线：中点；折线/面：顶点平均），用于投影与 fit 提示。 */
export function objectCenter(document, id) {
  const object = findObject(document, id)
  if (object === undefined) return null
  if (object.kind === 'point') return vec(object.point) ?? null
  if (object.kind === 'line') {
    const start = resolvePoint(document, object.start)
    const end = resolvePoint(document, object.end)
    if (start === undefined || end === undefined) return null
    return [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2]
  }
  if (object.kind === 'polyline') {
    if (!Array.isArray(object.points)) return null
    const vertices = object.points.map((ref) => resolvePoint(document, ref))
    if (vertices.length === 0 || vertices.some((point) => point === undefined)) return null
    return averageOf(vertices)
  }
  if (object.kind === 'planar-surface') {
    const origin = resolvePoint(document, object.origin)
    const uPoint = resolvePoint(document, object.u)
    const vPoint = resolvePoint(document, object.v)
    if (origin === undefined || uPoint === undefined || vPoint === undefined) return null
    const diagonal = add(subtract(uPoint, origin), subtract(vPoint, origin))
    return averageOf([origin, uPoint, add(origin, diagonal), vPoint])
  }
  return null
}

function averageOf(points) {
  let x = 0
  let y = 0
  let z = 0
  for (const point of points) {
    x += point[0]
    y += point[1]
    z += point[2]
  }
  const count = points.length
  return [x / count, y / count, z / count]
}

/**
 * 单个对象的属性摘要（面板右半区）。
 *
 * @returns {null | {
 *   id: string, kind: string, kindLabel: string, name: string, visible: boolean,
 *   position?: number[], start?: number[], end?: number[], vertices?: number[],
 *   corners?: number[], normal?: number[]|null, length?: number, area?: number,
 *   closed?: boolean, vertexCount?: number,
 * }}
 */
export function describeObject(document, id) {
  const object = findObject(document, id)
  if (object === undefined) return null
  const style = isRecord(object.style) ? object.style : {}
  const summary = {
    id: object.id,
    kind: object.kind,
    kindLabel: GEO_KIND_LABELS[object.kind] ?? object.kind,
    name: typeof style.name === 'string' ? style.name : '',
    visible: style.visible !== false,
  }
  if (object.kind === 'point') {
    const position = vec(object.point)
    if (position !== undefined) summary.position = position
    return summary
  }
  if (object.kind === 'line') {
    const start = resolvePoint(document, object.start)
    const end = resolvePoint(document, object.end)
    if (start !== undefined && end !== undefined) {
      summary.start = start
      summary.end = end
      summary.length = distance(start, end)
    }
    return summary
  }
  if (object.kind === 'polyline') {
    if (Array.isArray(object.points)) {
      const vertices = object.points
        .map((ref) => resolvePoint(document, ref))
        .filter((point) => point !== undefined)
      summary.vertices = vertices
      summary.vertexCount = object.points.length
      summary.closed = object.closed === true
      summary.length = polylineLength(vertices, summary.closed)
    }
    return summary
  }
  if (object.kind === 'planar-surface') {
    const origin = resolvePoint(document, object.origin)
    const uPoint = resolvePoint(document, object.u)
    const vPoint = resolvePoint(document, object.v)
    if (origin !== undefined && uPoint !== undefined && vPoint !== undefined) {
      const diagonal = add(subtract(uPoint, origin), subtract(vPoint, origin))
      summary.corners = [origin, uPoint, add(origin, diagonal), vPoint]
      summary.normal = surfaceNormalFrom(origin, uPoint, vPoint)
      summary.area = surfaceArea(origin, uPoint, vPoint)
    }
  }
  return summary
}

function surfaceNormalFrom(origin, uPoint, vPoint) {
  const normal = cross(subtract(uPoint, origin), subtract(vPoint, origin))
  const length = lengthOf(normal)
  if (!(length > 0)) return null
  return [normal[0] / length, normal[1] / length, normal[2] / length]
}

/** 按点 / 曲线 / 面分组（对象列表用），保持文档内顺序。 */
export function groupObjects(document) {
  const groups = { points: [], curves: [], surfaces: [] }
  if (!isArchDocument(document)) return groups
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (object.kind === 'point') groups.points.push(object)
    else if (object.kind === 'line' || object.kind === 'polyline') groups.curves.push(object)
    else if (object.kind === 'planar-surface') groups.surfaces.push(object)
  }
  return groups
}

/* ── 屏幕投影与拾取（不依赖 three） ───────────────────────────── */

/**
 * 世界坐标 → 屏幕 CSS 像素。
 *
 * `viewProjection` 是 4×4 **列主序**矩阵（three.js `Matrix4.elements` 的口径），
 * 传数组或 `{elements}` 都可以。相机后方的点返回 null（`w <= 0`），
 * 这样调试钩子不会把"点在脑后"投影成一个假坐标。
 *
 * @param {readonly number[]} point
 * @param {readonly number[]|{elements:number[]}} viewProjection
 * @param {number} width
 * @param {number} height
 * @returns {{x:number, y:number, depth:number}|null}
 */
export function projectPointToScreen(point, viewProjection, width, height) {
  const e = Array.isArray(viewProjection) ? viewProjection : viewProjection?.elements
  if (!Array.isArray(e) || e.length < 16) return null
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const [x, y, z] = point
  const clipX = e[0] * x + e[4] * y + e[8] * z + e[12]
  const clipY = e[1] * x + e[5] * y + e[9] * z + e[13]
  const clipW = e[3] * x + e[7] * y + e[11] * z + e[15]
  if (!Number.isFinite(clipX) || !Number.isFinite(clipY) || !Number.isFinite(clipW)) return null
  if (!(clipW > 0)) return null
  const ndcX = clipX / clipW
  const ndcY = clipY / clipW
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depth: clipW,
  }
}

function distanceToSegment2D(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq
  if (t < 0) t = 0
  else if (t > 1) t = 1
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function pointInTriangle2D(px, py, a, b, c) {
  const sign = (p1, p2, p3) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = sign({ x: px, y: py }, a, b)
  const d2 = sign({ x: px, y: py }, b, c)
  const d3 = sign({ x: px, y: py }, c, a)
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNegative && hasPositive)
}

/**
 * 屏幕空间拾取（单测与无 three 环境用；真机视口用 Raycaster 后转成同样的
 * `{id, kind, distance}` 再交给 {@link pickByPriority}）。
 *
 * 面的命中用投影后的两个三角形判断，点/线按像素阈值。优先级固定为
 * 点 > 线 > 面：一个点叠在面上时永远选点。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection
 * @param {number} width 画布 CSS 宽度
 * @param {number} height 画布 CSS 高度
 * @param {{x:number, y:number}} pointer 画布内 CSS 坐标
 * @param {{pointTolerance?:number, lineTolerance?:number}} [options]
 * @returns {{id:string, kind:string, distance:number}|null}
 */
export function pickInScreenSpace(document, viewProjection, width, height, pointer, options = {}) {
  const pointTolerance = Number.isFinite(options.pointTolerance) ? options.pointTolerance : 8
  const lineTolerance = Number.isFinite(options.lineTolerance) ? options.lineTolerance : 6
  const data = buildDrawData(document)
  const hits = []
  const project = (position) => projectPointToScreen(position, viewProjection, width, height)

  for (const point of data.points) {
    if (!point.visible) continue
    const screen = project(point.position)
    if (screen === null) continue
    const d = Math.hypot(pointer.x - screen.x, pointer.y - screen.y)
    if (d <= pointTolerance) hits.push({ id: point.id, kind: 'point', distance: d })
  }

  const considerSegments = (id, kind, vertices) => {
    let best = Infinity
    for (let index = 1; index < vertices.length; index += 1) {
      const a = project(vertices[index - 1])
      const b = project(vertices[index])
      if (a === null || b === null) continue
      const d = distanceToSegment2D(pointer.x, pointer.y, a.x, a.y, b.x, b.y)
      if (d < best) best = d
    }
    if (best <= lineTolerance) hits.push({ id, kind, distance: best })
  }

  for (const line of data.lines) {
    if (!line.visible) continue
    considerSegments(line.id, 'line', line.vertices)
  }
  for (const polyline of data.polylines) {
    if (!polyline.visible) continue
    const vertices = polyline.closed
      ? [...polyline.vertices, polyline.vertices[0]]
      : polyline.vertices
    considerSegments(polyline.id, 'polyline', vertices)
  }
  for (const surface of data.surfaces) {
    if (!surface.visible) continue
    const projected = surface.corners.map(project)
    if (projected.some((corner) => corner === null)) continue
    const inside = surface.triangles.some((triangle) => {
      const a = project(triangle[0])
      const b = project(triangle[1])
      const c = project(triangle[2])
      if (a === null || b === null || c === null) return false
      return pointInTriangle2D(pointer.x, pointer.y, a, b, c)
    })
    if (inside) hits.push({ id: surface.id, kind: 'planar-surface', distance: 0 })
  }

  return pickByPriority(hits)
}

/**
 * 从候选命中里按优先级选一个：点(0) > 线/多段线(1) > 面(2)；
 * 同优先级按距离近的赢。视口把 Raycaster 结果整理成同样结构后调用它，
 * 这样"点压线、线压面"的规则只有一份。
 */
export function pickByPriority(hits) {
  if (!Array.isArray(hits) || hits.length === 0) return null
  let best = null
  for (const hit of hits) {
    if (!isRecord(hit) || typeof hit.id !== 'string' || hit.id === '') continue
    const priority =
      GEO_PICK_PRIORITY[hit.kind] === undefined ? Number.POSITIVE_INFINITY : GEO_PICK_PRIORITY[hit.kind]
    const distance = Number.isFinite(hit.distance) ? hit.distance : Number.POSITIVE_INFINITY
    if (best === null || priority < best.priority || (priority === best.priority && distance < best.distance)) {
      best = { priority, distance, hit: { id: hit.id, kind: hit.kind, distance } }
    }
  }
  return best === null ? null : best.hit
}

/* ── 显示格式 ───────────────────────────────────────────────── */

/** 固定小数位（默认 3 位，米制工程习惯），并消掉 `-0.000`。 */
export function formatNumber(value, digits = 3) {
  if (!Number.isFinite(value)) return '—'
  const text = value.toFixed(digits)
  return text === `-${(0).toFixed(digits)}` ? (0).toFixed(digits) : text
}

/** `1.000, 2.000, 0.000`（不带单位，调用方补 X/Y/Z 或 m）。 */
export function formatVec3(vector, digits = 3) {
  if (!Array.isArray(vector) || vector.length < 3) return '—'
  return `${formatNumber(vector[0], digits)}, ${formatNumber(vector[1], digits)}, ${formatNumber(vector[2], digits)}`
}

/** `5.000 m`。 */
export function formatLength(value, digits = 3) {
  return `${formatNumber(value, digits)} m`
}

/** `8.000 m²`。 */
export function formatArea(value, digits = 3) {
  return `${formatNumber(value, digits)} m²`
}
