/**
 * 控高包络与超界判定的**纯逻辑**（ADR-0065 M1）。
 *
 * 这一层不 import three、不碰 DOM、不发请求：场景 provider 只负责把这里算出的
 * 纯数据变成 `THREE.BufferGeometry`，面板只负责把 `violations` 列出来。
 * 因此"包络盒能不能建""哪个体块超界"都能在 Node 里直接测。
 *
 * ## 坐标与单位口径
 *
 * - Z 向上；长度单位取文档单位 **mm**（`SceneMeshSnapshot.lengthUnit` 常见值是
 *   `mm`），函数本身不换算，只在结果里原样带出 `lengthUnit`；
 * - 包络底面取红线多边形的 Z（`baseZ`，通常 0），顶面 = `baseZ + maxHeight`
 *   （`constraints.maxHeight`，mm）；
 * - 水平判定在 `[x, y]` 上做（忽略 Z）。
 *
 * ## 超界判定口径
 *
 * 逐 body（`SceneMeshSnapshot.meshes[]`）：
 *
 *  1. **高度**：body 顶面 `maxZ > maxHeight`（严格大于；正好等于不算超）。
 *  2. **水平**：body 的顶点 `[x, y]` 只要有一个落在**退界控制线多边形**之外就算
 *     超界。内外用射线法（ray casting）；**落在边界上的点算不超界**（`<=`
 *     容差内视为在边上），避免"建筑贴线"被误报成越界。
 *     - 顶点按 `maxSamples` 抽稀（默认 20000 点/场景），抽稀时结果里
 *       `truncated: true` 并写 `note`——分析插件不能假装"全量检查过"。
 *     - 只查顶点、不查边：两个都在内部的顶点之间的直线段理论上可能跨过凹口，
 *       对建筑体块（凸性较强、顶点密集）这是可接受的近似，口径写在这里。
 *  3. 空网格（`meshes: []`）是**合法的"没有超界"**，不抛错；没有快照
 *     （`snapshot === null`）返回 `{ok:false}`，调用方据此区分"没数据"和
 *     "检查过，没超"。
 */

import { t } from './i18n.js'
import {
  BOUNDARY_TOLERANCE,
  pointInPolygon2d,
  signedArea2d,
} from './offset-polygon.js'

/**
 * 边界归属容差（mm）与点在多边形内判定都在 `offset-polygon.js`（同一份几何
 * 内核，避免"包络算内外"和"退距判自交"各写一套）。
 */
export { BOUNDARY_TOLERANCE, pointInPolygon2d }

/** 高度比较容差（mm）：正好等于 maxHeight 不算超界。 */
export const HEIGHT_TOLERANCE = 1e-6

/** 默认每场景最多抽样的顶点数（见文件头"截断"口径）。 */
export const DEFAULT_MAX_SAMPLES = 20000

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPoint2d(value) {
  return Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1])
}

/**
 * 从顶点位置数组求世界坐标包围盒（只吃 `positions`，不需要拓扑）。
 *
 * 非有限三元组跳过（顶点数据坏了不该让整次判定崩）；没有任何有限顶点 → `null`。
 *
 * @param {ArrayLike<number> | null | undefined} positions
 * @returns {{min:[number,number,number], max:[number,number,number], vertexCount:number} | null}
 */
export function bodyBoundsOfPositions(positions) {
  if (positions === null || positions === undefined || typeof positions.length !== 'number') return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let vertexCount = 0
  for (let index = 0; index + 2 < positions.length; index += 3) {
    const x = positions[index]
    const y = positions[index + 1]
    const z = positions[index + 2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
    vertexCount += 1
  }
  if (vertexCount === 0) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], vertexCount }
}

/**
 * 判定体块是否超界。
 *
 * @param {{
 *   snapshot: {lengthUnit?: string, meshes?: readonly {bodyId?: string, positions?: ArrayLike<number>}[]} | null,
 *   polygon?: readonly (readonly number[])[] | null,
 *   maxHeight: number,
 *   maxSamples?: number,
 *   tolerance?: number,
 * }} options
 */
export function evaluateEnvelope(options) {
  const snapshot = options?.snapshot
  if (!isRecord(snapshot)) {
    return { ok: false, reason: t('site.scene-mesh-snapshot-missing-viewport-has-not') }
  }
  const maxHeight = options.maxHeight
  if (!isFiniteNumber(maxHeight) || !(maxHeight > 0)) {
    return { ok: false, reason: t('site.maxheight-must-be-a-finite-positive-number-mm') }
  }
  const maxSamples = Number.isInteger(options.maxSamples) && options.maxSamples > 0
    ? options.maxSamples
    : DEFAULT_MAX_SAMPLES
  const tolerance = isFiniteNumber(options.tolerance) ? options.tolerance : BOUNDARY_TOLERANCE
  const rawPolygon = options.polygon
  const polygon = Array.isArray(rawPolygon) && rawPolygon.length >= 3 && rawPolygon.every(isPoint2d)
    ? rawPolygon
    : null
  const horizontalChecked = polygon !== null

  const meshes = Array.isArray(snapshot.meshes) ? snapshot.meshes : []
  const violations = []
  let checkedBodyCount = 0
  let skippedBodyCount = 0
  let sampledVertexCount = 0
  let truncated = false

  for (let index = 0; index < meshes.length; index += 1) {
    const mesh = meshes[index]
    const bodyId =
      isRecord(mesh) && typeof mesh.bodyId === 'string' && mesh.bodyId !== ''
        ? mesh.bodyId
        : `mesh-${index + 1}`
    const positions = isRecord(mesh) ? mesh.positions : undefined
    const bounds = bodyBoundsOfPositions(positions)
    if (bounds === null) {
      skippedBodyCount += 1
      continue
    }
    checkedBodyCount += 1
    const reasons = []
    const heightExcess = bounds.max[2] - maxHeight
    if (bounds.max[2] > maxHeight + HEIGHT_TOLERANCE) reasons.push('height')

    let outsideVertex
    let outsideIndex
    let outsideCount = 0
    let sampled = 0
    if (horizontalChecked) {
      const vertexCount = Math.floor(positions.length / 3)
      const stride = Math.max(1, Math.ceil(vertexCount / maxSamples))
      if (stride > 1) truncated = true
      for (let vertex = 0; vertex < vertexCount; vertex += stride) {
        const offset = vertex * 3
        const x = positions[offset]
        const y = positions[offset + 1]
        if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue
        sampled += 1
        if (!pointInPolygon2d(x, y, polygon, tolerance)) {
          outsideCount += 1
          if (outsideVertex === undefined) {
            outsideVertex = [x, y]
            outsideIndex = vertex
          }
        }
      }
      sampledVertexCount += sampled
      if (outsideCount > 0) reasons.push('horizontal')
    }

    if (reasons.length > 0) {
      violations.push({
        bodyId,
        reasons,
        maxZ: bounds.max[2],
        minZ: bounds.min[2],
        heightExcess: reasons.includes('height') ? heightExcess : undefined,
        outsideVertex,
        outsideIndex,
        outsideCount,
        vertexCount: bounds.vertexCount,
        bounds: { min: [...bounds.min], max: [...bounds.max] },
      })
    }
  }

  const notes = []
  if (!horizontalChecked) notes.push(t('site.no-usable-setback-control-line-polygon-this'))
  if (skippedBodyCount > 0) notes.push(t('site.0-bodies-had-no-usable-vertices-and-were-skipped', { 0: skippedBodyCount }))
  if (truncated) notes.push(t('site.vertices-were-sampled-with-a-0-point-cap-not', { 0: maxSamples }))

  return {
    ok: true,
    maxHeight,
    lengthUnit: typeof snapshot.lengthUnit === 'string' ? snapshot.lengthUnit : 'unknown',
    horizontalChecked,
    polygonPointCount: polygon === null ? 0 : polygon.length,
    bodyCount: meshes.length,
    checkedBodyCount,
    skippedBodyCount,
    sampledVertexCount,
    truncated,
    violations,
    note: notes.length === 0 ? undefined : notes.join('；'),
  }
}

/* ───────────────────────── 包络棱柱几何（纯数据） ───────────────────────── */

/** 去掉共线冗余顶点（保留首尾不同、至少 3 点）。 */
function removeCollinearVertices(points, tolerance) {
  let ring = points.map((point) => [point[0], point[1]])
  let changed = true
  while (changed && ring.length > 3) {
    changed = false
    const next = []
    for (let index = 0; index < ring.length; index += 1) {
      const previous = ring[(index - 1 + ring.length) % ring.length]
      const current = ring[index]
      const following = ring[(index + 1) % ring.length]
      const cross =
        (current[0] - previous[0]) * (following[1] - current[1]) -
        (current[1] - previous[1]) * (following[0] - current[0])
      const dot =
        (current[0] - previous[0]) * (following[0] - current[0]) +
        (current[1] - previous[1]) * (following[1] - current[1])
      if (Math.abs(cross) <= tolerance && dot >= 0) {
        changed = true
        continue
      }
      next.push(current)
    }
    ring = next
  }
  return ring
}

/** 点是否在三角形内（含边界）；用于 ear clipping 的空耳判定。 */
function pointInTriangle(point, a, b, c, tolerance) {
  const sign = (p, q, r) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const d1 = sign(a, b, point)
  const d2 = sign(b, c, point)
  const d3 = sign(c, a, point)
  const hasNegative = d1 < -tolerance || d2 < -tolerance || d3 < -tolerance
  const hasPositive = d1 > tolerance || d2 > tolerance || d3 > tolerance
  return !(hasNegative && hasPositive)
}

/**
 * 简单多边形三角化（ear clipping）。
 *
 * 只接受简单多边形（红线/退界线已经过 `offsetPolygon2d` 或 M0 的闭合对象
 * 抽取，已经是简单环）；自交/退化输入返回 `{ok:false, reason}`，不抛异常。
 * 返回的三角形索引都指向**传入数组**，绕向与输入环的方向一致。
 *
 * @param {readonly (readonly number[])[]} points
 * @param {number} [tolerance]
 * @returns {{ok:true, triangles:number[][]} | {ok:false, reason:string}}
 */
export function triangulateSimplePolygon2d(points, tolerance = 1e-9) {
  if (!Array.isArray(points) || points.length < 3) {
    return { ok: false, reason: t('site.triangulation-needs-at-least-3-vertices') }
  }
  if (!points.every(isPoint2d)) return { ok: false, reason: t('site.triangulation-vertices-must-be-finite') }
  const area = signedArea2d(points)
  if (!(Math.abs(area) > 0)) return { ok: false, reason: t('site.the-polygon-has-zero-area-and-cannot-be') }

  // 统一成 CCW 索引序：ear clipping 的凸性/空耳判定按 CCW 推导。
  const order = [...points.keys()]
  const indices = area > 0 ? order : order.reverse()
  const remaining = [...indices]
  /** @type {number[][]} */
  const triangles = []
  let guard = 0
  const maxGuard = points.length * points.length + 16

  while (remaining.length > 3 && guard < maxGuard) {
    guard += 1
    let earFound = false
    for (let position = 0; position < remaining.length; position += 1) {
      const previous = remaining[(position - 1 + remaining.length) % remaining.length]
      const current = remaining[position]
      const following = remaining[(position + 1) % remaining.length]
      const a = points[previous]
      const b = points[current]
      const c = points[following]
      const cross =
        (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
      if (cross <= tolerance) continue // 凹点或共线：不是耳朵
      let contains = false
      for (const candidate of remaining) {
        if (candidate === previous || candidate === current || candidate === following) continue
        if (pointInTriangle(points[candidate], a, b, c, tolerance)) {
          contains = true
          break
        }
      }
      if (contains) continue
      triangles.push([previous, current, following])
      remaining.splice(position, 1)
      earFound = true
      break
    }
    if (!earFound) {
      return { ok: false, reason: t('site.the-polygon-has-untrimmable-sharp-corners-or') }
    }
  }
  triangles.push([remaining[0], remaining[1], remaining[2]])
  return { ok: true, triangles }
}

/**
 * 把水平多边形沿 Z **竖直挤出**成棱柱（底面 + 顶面 + 侧壁）的**非索引**三角网格。
 *
 * 返回的 `positions` 直接可以喂给 `THREE.BufferAttribute`（3 floats/顶点）。
 * 顶/底盖用 ear clipping；侧壁由每条边一个四边形（两个三角形）构成，绕向保证
 * 外法向朝外（双面材质下也不至于背面剔除错乱）。
 *
 * @param {readonly (readonly number[])[]} polygon
 * @param {{baseZ?: number, height: number, tolerance?: number}} options
 * @returns {{ok:true, positions:Float32Array, triangleCount:number, pointCount:number, baseZ:number, topZ:number, footprint:number} | {ok:false, reason:string}}
 */
export function buildEnvelopePrism(polygon, options) {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return { ok: false, reason: t('site.the-envelope-prism-needs-at-least-3-horizontal') }
  }
  if (!polygon.every(isPoint2d)) return { ok: false, reason: t('site.envelope-prism-horizontal-vertices-must-be') }
  const height = options?.height
  if (!isFiniteNumber(height) || !(height > 0)) {
    return { ok: false, reason: t('site.the-envelope-height-must-be-a-finite-positive') }
  }
  const baseZ = isFiniteNumber(options?.baseZ) ? options.baseZ : 0
  const tolerance = isFiniteNumber(options?.tolerance) ? options.tolerance : 1e-9

  let ring = removeCollinearVertices(polygon, tolerance)
  if (ring.length < 3) return { ok: false, reason: t('site.the-boundary-has-fewer-than-3-vertices-after') }
  const area = signedArea2d(ring)
  if (!(Math.abs(area) > 0)) return { ok: false, reason: t('site.the-boundary-has-zero-area-and-cannot-be') }
  // 统一成 CCW：侧壁绕向按"外法向朝外"推导，方向不同会让背面剔除/法向反掉。
  if (area < 0) ring = ring.reverse()

  const triangulated = triangulateSimplePolygon2d(ring, tolerance)
  if (!triangulated.ok) return triangulated

  const topZ = baseZ + height
  /** @type {number[]} */
  const positions = []
  const push = (point, z) => {
    positions.push(point[0], point[1], z)
  }

  // 顶面（CCW → 法向 +Z）。
  for (const triangle of triangulated.triangles) {
    push(ring[triangle[0]], topZ)
    push(ring[triangle[1]], topZ)
    push(ring[triangle[2]], topZ)
  }
  // 底面（反绕向 → 法向 -Z）。
  for (const triangle of triangulated.triangles) {
    push(ring[triangle[0]], baseZ)
    push(ring[triangle[2]], baseZ)
    push(ring[triangle[1]], baseZ)
  }
  // 侧壁：每条边一个四边形 = 两个三角形，外法向朝外。
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index]
    const b = ring[(index + 1) % ring.length]
    push(a, baseZ)
    push(b, baseZ)
    push(b, topZ)
    push(a, baseZ)
    push(b, topZ)
    push(a, topZ)
  }

  const triangleCount = positions.length / 9
  return {
    ok: true,
    positions: new Float32Array(positions),
    triangleCount,
    pointCount: positions.length / 3,
    baseZ,
    topZ,
    footprint: Math.abs(area),
  }
}
