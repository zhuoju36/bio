/**
 * 框选与选择集合的**纯函数层**（M7）。
 *
 * 规则（Rhino 式）：
 *  - 左 → 右拖出矩形 = **窗口选择**：对象完全落在矩形内才选中；
 *  - 右 → 左拖出矩形 = **交叉选择**：对象与矩形相交（或有点落在矩形内）即选中；
 *  - 只处理 ByLayer 可见、未锁定对象；
 *  - 对象几何用 `objectOutline`（点/曲线采样/面角点/网格包围盒）近似：
 *    曲线被采样成折线，窗口选择因此是“采样点全部包含”，与真实曲线的差异远小于
 *    一个像素；网格用包围盒而不是逐顶点投影，避免大网格每次框选都卡。
 *
 * 投影用 `projectPointToScreen`（与视口/验收同一份口径）；相机后方的点（w<=0）
 * 直接跳过该对象——不能证明“完全包含”的对象不该被窗口选中。
 *
 * 本文件不碰 DOM/three，窗口/交叉判定可在 Node 里直接断言。
 */

import {
  decodeMeshGeometry,
  effectiveGeoStyle,
  findObject,
  isArchDocument,
  objectOutline,
  projectPointToScreen,
} from './geo-model.js'
import {
  buildMeshTopology,
  meshEdgePositions,
  meshEdgeMidpoint,
  meshTriangleCentroid,
  meshTrianglePositions,
  meshVertexPosition,
} from './geo-mesh-topology.js'
import { meshFaceFromTriangle } from './geo-subobject.js'
import { polyTopologyFromMesh } from './geo-mesh-poly.js'
import {
  POLY_EDGE_KIND,
  POLY_FACE_KIND,
  polyEdgeMidpoint,
  polyFaceCentroid,
  polyFaceTriangleRange,
} from './geo-polysurface-subobject.js'

/** 屏幕坐标容差（px）：矩形边界上的点算命中，避免浮点把擦边对象漏掉。 */
const RECT_TOLERANCE_PX = 0.5

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFinitePoint(point) {
  return isRecord(point) && Number.isFinite(point.x) && Number.isFinite(point.y)
}

/**
 * 拖拽起止点 → 规范化矩形 + 选择模式。
 *
 * @param {{x:number,y:number}} start
 * @param {{x:number,y:number}} end
 * @returns {{left:number,right:number,top:number,bottom:number,crossing:boolean,width:number,height:number}|null}
 */
export function rectFromDrag(start, end) {
  if (!isFinitePoint(start) || !isFinitePoint(end)) return null
  const left = Math.min(start.x, end.x)
  const right = Math.max(start.x, end.x)
  const top = Math.min(start.y, end.y)
  const bottom = Math.max(start.y, end.y)
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    // 右 → 左拖拽 = 交叉选择；左 → 右（含竖直拖拽）= 窗口选择。
    crossing: end.x < start.x,
  }
}

function pointInRect(x, y, rect, tolerance) {
  return (
    x >= rect.left - tolerance &&
    x <= rect.right + tolerance &&
    y >= rect.top - tolerance &&
    y <= rect.bottom + tolerance
  )
}

function orientation(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** 线段相交（含共线重叠/端点接触）。 */
function segmentsIntersect(a, b, c, d) {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  if (o1 === 0 || o2 === 0 || o3 === 0 || o4 === 0) {
    // 共线时用包围盒重叠判断（退化线段也不漏）。
    const overlap = (p, q, r) =>
      Math.min(p.x, q.x) <= r.x + 1e-9 &&
      r.x <= Math.max(p.x, q.x) + 1e-9 &&
      Math.min(p.y, q.y) <= r.y + 1e-9 &&
      r.y <= Math.max(p.y, q.y) + 1e-9
    if (o1 === 0 && overlap(a, b, c)) return true
    if (o2 === 0 && overlap(a, b, d)) return true
    if (o3 === 0 && overlap(c, d, a)) return true
    if (o4 === 0 && overlap(c, d, b)) return true
    return false
  }
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0
}

/** 线段是否与矩形相交（端点在内、或穿过四条边之一）。 */
function segmentIntersectsRect(a, b, rect, tolerance) {
  if (pointInRect(a.x, a.y, rect, tolerance) || pointInRect(b.x, b.y, rect, tolerance)) {
    return true
  }
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ]
  for (let index = 0; index < corners.length; index += 1) {
    const from = corners[index]
    const to = corners[(index + 1) % corners.length]
    if (segmentsIntersect(a, b, from, to)) return true
  }
  return false
}

/**
 * 矩形框选：返回命中的对象 id（文档顺序）。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width 画布 CSS 宽
 * @param {number} height 画布 CSS 高
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag 画布内 CSS 坐标
 * @param {{tolerance?:number}} [options]
 * @returns {{ids:string[], mode:'window'|'crossing', rect:object|null}}
 */
export function selectInRect(document, viewProjection, width, height, drag, options = {}) {
  const rect = rectFromDrag(drag?.start, drag?.end)
  if (!isArchDocument(document) || rect === null) {
    return { ids: [], mode: 'window', rect }
  }
  const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : RECT_TOLERANCE_PX
  const ids = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const style = effectiveGeoStyle(document, object)
    if (!style.visible || style.locked) continue
    const outline = objectOutline(document, object)
    if (outline === null || outline.points.length === 0) continue
    const projected = []
    let behindCamera = false
    for (const point of outline.points) {
      const screen = projectPointToScreen(point, viewProjection, width, height)
      if (screen === null) {
        behindCamera = true
        break
      }
      projected.push(screen)
    }
    // 相机后方：无法判断“完全包含”，窗口选择跳过；交叉选择也没有可靠投影，一起跳过。
    if (behindCamera || projected.length === 0) continue
    if (rect.crossing) {
      let selected = projected.some((screen) => pointInRect(screen.x, screen.y, rect, tolerance))
      if (!selected) {
        const vertices = outline.closed === true ? [...projected, projected[0]] : projected
        for (let index = 1; index < vertices.length; index += 1) {
          if (segmentIntersectsRect(vertices[index - 1], vertices[index], rect, tolerance)) {
            selected = true
            break
          }
        }
      }
      if (selected) ids.push(object.id)
      continue
    }
    if (projected.every((screen) => pointInRect(screen.x, screen.y, rect, tolerance))) {
      ids.push(object.id)
    }
  }
  return { ids, mode: rect.crossing ? 'crossing' : 'window', rect }
}

/**
 * 批量框选（P301）：用视口预先建好的“对象轮廓索引”跑同一套窗口/交叉语义。
 *
 * 为什么不在每次框选时 `document.objects` 全量 + `objectOutline`：10 万曲线
 * 一次框选要重新采样/分配轮廓（实测 200–480 ms）。索引在文档重建时建一次，
 * 曲线直接引用合批计划里的扁平坐标（无采样、无复制），框选只做投影与矩形
 * 判定。
 *
 * 每条索引：
 *  - `{id, locked, flat}`：连续的 `[x,y,z]` 坐标；曲线/多段线/点都适用。
 *    段按相邻两点判定（合批布局里共享顶点会重复一次，不影响包含/相交）。
 *  - `{id, locked, points, closed}`：曲面/网格/块的轮廓点（与
 *    `objectOutline` 同口径），`closed` 时补最后一条回边。
 *
 * `locked` 的条目直接跳过（与 `selectInRect` 的“可见未锁定”一致）；隐藏对象
 * 根本不进索引。相机后方的点无法判断“完全包含”，整条跳过（同一口径）。
 *
 * @param {ReadonlyArray<object>} entries
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width
 * @param {number} height
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag
 * @param {{tolerance?:number}} [options]
 * @returns {{ids:string[], mode:'window'|'crossing', rect:object|null}}
 */
export function selectInRectIndexed(
  entries,
  viewProjection,
  width,
  height,
  drag,
  options = {},
) {
  const rect = rectFromDrag(drag?.start, drag?.end)
  const e = Array.isArray(viewProjection)
    ? viewProjection
    : viewProjection?.elements
  if (
    !Array.isArray(entries) ||
    rect === null ||
    !Array.isArray(e) ||
    e.length < 16 ||
    !(width > 0) ||
    !(height > 0)
  ) {
    return { ids: [], mode: 'window', rect }
  }
  const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : RECT_TOLERANCE_PX
  const left = rect.left - tolerance
  const right = rect.right + tolerance
  const top = rect.top - tolerance
  const bottom = rect.bottom + tolerance
  const ids = []
  // 复用屏幕坐标缓冲：10 万曲线 × 平均 2.8 段，逐点 new 对象会把 GC 拖成主成本。
  let screen = new Float64Array(512)
  let screenCount = 0
  const ensure = (points) => {
    const needed = points * 2
    if (needed <= screen.length) return
    let size = screen.length
    while (size < needed) size *= 2
    const next = new Float64Array(size)
    next.set(screen)
    screen = next
  }
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue
    if (entry.locked === true) continue
    const flat = entry.flat
    const points = entry.points
    const useFlat = Array.isArray(flat) || ArrayBuffer.isView(flat)
    if (!useFlat && !Array.isArray(points)) continue
    const total = useFlat ? Math.floor(flat.length / 3) : points.length
    if (total === 0) continue
    ensure(total)
    screenCount = 0
    let behind = false
    let insideCount = 0
    let firstInside = -1
    for (let index = 0; index < total; index += 1) {
      let x
      let y
      let z
      if (useFlat) {
        const base = index * 3
        x = flat[base]
        y = flat[base + 1]
        z = flat[base + 2]
      } else {
        const point = points[index]
        if (!Array.isArray(point)) {
          behind = true
          break
        }
        x = point[0]
        y = point[1]
        z = point[2]
      }
      const clipX = e[0] * x + e[4] * y + e[8] * z + e[12]
      const clipY = e[1] * x + e[5] * y + e[9] * z + e[13]
      const clipW = e[3] * x + e[7] * y + e[11] * z + e[15]
      // 与 `projectPointToScreen` 同口径：非有限/相机后方 → 整条跳过。
      if (
        !Number.isFinite(clipX) ||
        !Number.isFinite(clipY) ||
        !Number.isFinite(clipW) ||
        !(clipW > 0)
      ) {
        behind = true
        break
      }
      const sx = ((clipX / clipW) * 0.5 + 0.5) * width
      const sy = (0.5 - (clipY / clipW) * 0.5) * height
      screen[screenCount * 2] = sx
      screen[screenCount * 2 + 1] = sy
      screenCount += 1
      const inside = sx >= left && sx <= right && sy >= top && sy <= bottom
      if (inside) {
        insideCount += 1
        if (firstInside < 0) firstInside = index
      }
      if (rect.crossing && inside) {
        // 交叉选择已经命中：剩余点只需要确认没有“相机后方”的（与旧实现
        // 一致——旧实现遇到任何 clipW<=0 就跳过整条对象，不能因为提前退出
        // 把一条跨界曲线误选进来）。只算 w，不做完整投影。
        for (let rest = index + 1; rest < total; rest += 1) {
          let rx
          let ry
          let rz
          if (useFlat) {
            const base = rest * 3
            rx = flat[base]
            ry = flat[base + 1]
            rz = flat[base + 2]
          } else {
            const point = points[rest]
            if (!Array.isArray(point)) {
              behind = true
              break
            }
            rx = point[0]
            ry = point[1]
            rz = point[2]
          }
          const w = e[3] * rx + e[7] * ry + e[11] * rz + e[15]
          if (!Number.isFinite(w) || !(w > 0)) {
            behind = true
            break
          }
        }
        break
      }
    }
    if (behind || screenCount === 0) continue
    if (rect.crossing) {
      let selected = firstInside >= 0
      if (!selected) {
        const closed = useFlat ? false : entry.closed === true
        const count = screenCount
        const segmentCount = closed ? count : count - 1
        for (let index = 0; index < segmentCount; index += 1) {
          const next = (index + 1) % count
          if (
            segmentIntersectsRect(
              {
                x: screen[index * 2],
                y: screen[index * 2 + 1],
              },
              {
                x: screen[next * 2],
                y: screen[next * 2 + 1],
              },
              rect,
              tolerance,
            )
          ) {
            selected = true
            break
          }
        }
      }
      if (selected) ids.push(entry.id)
      continue
    }
    if (insideCount === screenCount) ids.push(entry.id)
  }
  return { ids, mode: rect.crossing ? 'crossing' : 'window', rect }
}

/**
 * 网格子对象框选（P240）：顶点 / 边中心 / 面重心落在屏幕矩形内。
 *
 * 与对象框选共用同一套窗口/交叉语义与“可见未锁定”闸门：
 *  - 顶点：窗口 = 顶点在矩形内；交叉 = 顶点在矩形内；
 *  - 边：窗口 = **边中心**在矩形内（题目口径）；交叉 = 任一端点在矩形内或
 *    线段穿过矩形；
 *  - 面：窗口 = **面重心**在矩形内；交叉 = 重心或任一顶点在矩形内或任一边
 *    穿过矩形。
 *
 * 只处理网格对象；隐藏/锁定对象整份跳过。面在有 `faceOfTriangle` 映射时按
 * 面号去重（一个 B-Rep 面只产出一条选择），与单选口径一致。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width 画布 CSS 宽
 * @param {number} height 画布 CSS 高
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag 画布内 CSS 坐标
 * @param {'vertex'|'edge'|'face'} kind
 * @param {{tolerance?:number}} [options]
 * @returns {{selections:object[], objectIds:string[], mode:'window'|'crossing',
 *   rect:object|null}}
 */
export function selectMeshSubObjectsInRect(
  document,
  viewProjection,
  width,
  height,
  drag,
  kind,
  options = {},
) {
  const rect = rectFromDrag(drag?.start, drag?.end)
  const mode = kind === 'vertex' || kind === 'edge' || kind === 'face' ? kind : null
  if (!isArchDocument(document) || rect === null || mode === null) {
    return { selections: [], objectIds: [], mode: 'window', rect }
  }
  const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : RECT_TOLERANCE_PX
  const selections = []
  const objectIds = []

  const project = (point) => {
    if (!Array.isArray(point)) return null
    return projectPointToScreen(point, viewProjection, width, height)
  }
  const projectAll = (points) => {
    const result = []
    for (const point of points) {
      const screen = project(point)
      // 相机后方的点无法参与判断：整个候选跳过，不猜“应该在里面”。
      if (screen === null) return null
      result.push(screen)
    }
    return result
  }
  const pointHit = (screen) => screen !== null && pointInRect(screen.x, screen.y, rect, tolerance)
  const anyPointHit = (points) =>
    points.some((screen) => screen !== null && pointInRect(screen.x, screen.y, rect, tolerance))
  const anySegmentHit = (points) => {
    for (let index = 1; index < points.length; index += 1) {
      if (segmentIntersectsRect(points[index - 1], points[index], rect, tolerance)) return true
    }
    return false
  }

  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string' || object.kind !== 'mesh') continue
    const style = effectiveGeoStyle(document, object)
    if (!style.visible || style.locked) continue
    const geometry = decodeMeshGeometry(object)
    if (geometry === null) continue
    const { positions, indices } = geometry
    const topology = buildMeshTopology(positions, indices)
    if (topology === null) continue
    const polyTopology = polyTopologyFromMesh(object, positions, indices)
    const polyData = polyTopology?.polyData ?? null
    const faceOfTriangle = polyTopology?.faceOfTriangle ?? object.faceOfTriangle
    const objectId = object.id
    let hit = false

    if (mode === 'vertex') {
      for (let vertexIndex = 0; vertexIndex < topology.vertexCount; vertexIndex += 1) {
        const point = meshVertexPosition(positions, vertexIndex)
        if (point === null) continue
        const screen = project(point)
        if (!pointHit(screen)) continue
        selections.push({ objectId, kind: 'mesh-vertex', vertexIndex })
        hit = true
      }
    } else if (mode === 'edge') {
      const candidateEdges = polyData !== null ? polyData.polyEdges : topology.edges
      for (const edge of candidateEdges) {
        const midpoint = meshEdgeMidpoint(positions, edge)
        if (midpoint === null) continue
        const center = project(midpoint)
        if (center === null) continue
        let selected = pointHit(center)
        if (!selected && rect.crossing) {
          const ends = meshEdgePositions(positions, edge)
          const screens = ends === null ? null : projectAll([ends.a, ends.b])
          selected =
            screens !== null && (anyPointHit(screens) || anySegmentHit([screens[0], screens[1]]))
        }
        if (!selected) continue
        selections.push({
          objectId,
          kind: 'mesh-edge',
          edgeIndex: edge.index,
          vertexA: edge.a,
          vertexB: edge.b,
        })
        hit = true
      }
    } else {
      const seenFaces = new Set()
      for (let triangleIndex = 0; triangleIndex < topology.triangleCount; triangleIndex += 1) {
        const centroid = meshTriangleCentroid(positions, indices, triangleIndex)
        if (centroid === null) continue
        const center = project(centroid)
        if (center === null) continue
        let selected = pointHit(center)
        if (!selected && rect.crossing) {
          const vertices = meshTrianglePositions(positions, indices, triangleIndex)
          const screens = vertices === null ? null : projectAll(vertices)
          selected =
            screens !== null &&
            (anyPointHit(screens) || anySegmentHit([...screens, screens[0]]))
        }
        if (!selected) continue
        const mapped = meshFaceFromTriangle(faceOfTriangle, triangleIndex)
        const faceIndex = mapped === null ? triangleIndex : mapped.faceIndex
        // 有真多边形/B-Rep 面映射时按面号去重：一个四边/多边形面只选一次，高亮用整张多边形面。
        if (polyData !== null || mapped?.mapped === true) {
          if (seenFaces.has(faceIndex)) continue
          seenFaces.add(faceIndex)
        }
        selections.push({
          objectId,
          kind: 'mesh-face',
          faceIndex,
          triangleIndex,
        })
        hit = true
      }
    }
    if (hit) objectIds.push(objectId)
  }

  return {
    selections,
    objectIds,
    mode: rect.crossing ? 'crossing' : 'window',
    rect,
  }
}

/**
 * 多重曲面子对象框选（P261）：面 / 边；顶点不在 P2 能力内（B-Rep 顶点不是
 * 显示网格顶点，硬凑会把"网格顶点"误报成"多重曲面顶点"）。
 *
 * 口径与网格框选一致：
 *  - 窗口选择（左→右）：边 = 折线中点落在框内；面 = 面的重心落在框内；
 *  - 交叉选择（右→左）：边 = 任一端点/线段穿过框；面 = 重心或任一条**该面的
 *    边界边**穿过框。
 *
 * 面重心用显示网格该面的顶点平均（`polyFaceCentroid`），窗口判断是"代表点"
 * 近似而不是"整面完全包含"——与 P240 网格面同一口径，注释里已写明。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width
 * @param {number} height
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag 画布内 CSS 坐标
 * @param {'vertex'|'edge'|'face'} kind
 * @param {{tolerance?:number}} [options]
 * @returns {{selections:object[], objectIds:string[], mode:'window'|'crossing',
 *   rect:object|null, reason?:string}}
 */
export function selectPolySurfaceSubObjectsInRect(
  document,
  viewProjection,
  width,
  height,
  drag,
  kind,
  options = {},
) {
  const rect = rectFromDrag(drag?.start, drag?.end)
  if (!isArchDocument(document) || rect === null) {
    return { selections: [], objectIds: [], mode: 'window', rect }
  }
  if (kind !== 'face' && kind !== 'edge') {
    return {
      selections: [],
      objectIds: [],
      mode: 'window',
      rect,
      reason: '多重曲面子对象只支持面 / 边（P261 未落地顶点选择）。',
    }
  }
  const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : RECT_TOLERANCE_PX
  const selections = []
  const objectIds = []

  const project = (point) => {
    if (!Array.isArray(point)) return null
    return projectPointToScreen(point, viewProjection, width, height)
  }
  const pointHit = (screen) => screen !== null && pointInRect(screen.x, screen.y, rect, tolerance)
  const segmentHit = (a, b) =>
    a !== null && b !== null && segmentIntersectsRect(a, b, rect, tolerance)

  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string' || object.kind !== 'polysurface') {
      continue
    }
    const style = effectiveGeoStyle(document, object)
    if (!style.visible || style.locked) continue
    const topology = isRecord(object.topology) ? object.topology : null
    if (topology === null) continue
    const objectId = object.id
    let hit = false

    if (kind === 'edge') {
      const edges = Array.isArray(topology.edges) ? topology.edges : []
      for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
        const edge = edges[edgeIndex]
        if (!isRecord(edge) || !Array.isArray(edge.points) || edge.points.length < 2) continue
        const midpoint = polyEdgeMidpoint(edge.points)
        const center = midpoint === null ? null : project(midpoint)
        let selected = pointHit(center)
        if (!selected && rect.crossing) {
          for (let index = 1; index < edge.points.length && !selected; index += 1) {
            selected = segmentHit(project(edge.points[index - 1]), project(edge.points[index]))
          }
        }
        if (!selected) continue
        selections.push({ objectId, kind: POLY_EDGE_KIND, edgeIndex })
        hit = true
      }
    } else {
      const geometry = decodeMeshGeometry(object.mesh)
      if (geometry === null) continue
      const { positions, indices } = geometry
      const faces = Array.isArray(topology.faces) ? topology.faces : []
      const edges = Array.isArray(topology.edges) ? topology.edges : []
      for (let faceIndex = 0; faceIndex < faces.length; faceIndex += 1) {
        const range = polyFaceTriangleRange(topology, faceIndex)
        const centroid = range === null ? null : polyFaceCentroid(positions, indices, range)
        const center = centroid === null ? null : project(centroid)
        let selected = pointHit(center)
        // 交叉模式：该面的任一条边界边穿过矩形也算命中（面可能很大，重心在框外）。
        if (!selected && rect.crossing) {
          for (const edge of edges) {
            if (!isRecord(edge) || !Array.isArray(edge.points)) continue
            if (!Array.isArray(edge.faceIndices) || !edge.faceIndices.includes(faceIndex)) continue
            for (let index = 1; index < edge.points.length && !selected; index += 1) {
              selected = segmentHit(project(edge.points[index - 1]), project(edge.points[index]))
            }
            if (selected) break
          }
        }
        if (!selected) continue
        selections.push({ objectId, kind: POLY_FACE_KIND, faceIndex })
        hit = true
      }
    }
    if (hit) objectIds.push(objectId)
  }

  return {
    selections,
    objectIds,
    mode: rect.crossing ? 'crossing' : 'window',
    rect,
  }
}

/**
 * 全选目标：ByLayer 可见且未锁定的对象 id（文档顺序）。
 *
 * @param {object} document
 * @returns {string[]}
 */
export function selectableObjectIds(document) {
  if (!isArchDocument(document)) return []
  const ids = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const style = effectiveGeoStyle(document, object)
    if (style.visible && !style.locked) ids.push(object.id)
  }
  return ids
}

/**
 * 反选：可见未锁定对象里、不在当前选择中的那些（文档顺序）。
 *
 * 只反选“可被选择”的对象：隐藏/锁定对象既不能选也不该出现在反选结果里。
 */
export function invertSelection(document, selectedIds) {
  const selected = new Set(
    Array.isArray(selectedIds)
      ? selectedIds.filter((id) => typeof id === 'string' && id !== '')
      : [],
  )
  return selectableObjectIds(document).filter((id) => !selected.has(id))
}

/** 选择里第一个仍存在于文档中的对象 id（主选择兜底，命令层用）。 */
export function firstExistingId(document, ids) {
  if (!isArchDocument(document) || !Array.isArray(ids)) return null
  for (const id of ids) {
    if (typeof id === 'string' && findObject(document, id) !== undefined) return id
  }
  return null
}
