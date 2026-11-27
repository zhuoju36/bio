/**
 * 三维几何纯函数：包围盒、三角形法线、射线求交。
 *
 * 这些函数**不依赖内核**，所以能在浏览器、单测、验收脚本里复用，也用来
 * 校验内核返回的网格（"内核说命中了这面"要能独立复核）。
 *
 * 数值约定：
 * - 坐标单位米；
 * - 射线 `direction` 内部归一化，返回的 `distance` 是米；
 * - 退化三角形 / 平行射线返回 `null`，不返回 `NaN`。
 */

import type { SolidBBox, SolidRay, Vec3 } from './types.ts'

/** 判断有限数（排除 NaN / ±Infinity）。 */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 判断三个有限数组成的向量。 */
export function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  )
}

/** 向量加法。 */
export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/** 向量减法。 */
export function subtractVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** 数乘。 */
export function scaleVec3(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

/** 点积。 */
export function dotVec3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 叉积。 */
export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 长度。 */
export function lengthVec3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2])
}

/** 归一化；零向量返回 `null`（调用方必须处理，不能得到 NaN 向量）。 */
export function normalizeVec3(a: Vec3): Vec3 | null {
  const length = lengthVec3(a)
  if (!Number.isFinite(length) || length <= 0) return null
  return [a[0] / length, a[1] / length, a[2] / length]
}

/** 两个包围盒的并集。 */
export function mergeBounds(a: SolidBBox, b: SolidBBox): SolidBBox {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  }
}

/**
 * 扁平坐标数组的包围盒。
 *
 * 空数组 / 长度不是 3 的倍数 / 含非有限数时返回 `null`——静默返回全 0 盒
 * 会让调用方把"没数据"当成"原点处一个点"。
 */
export function boundsOfPoints(points: ArrayLike<number>, stride = 3): SolidBBox | null {
  if (!Number.isInteger(stride) || stride < 3 || stride > 4) return null
  if (points.length === 0 || points.length % stride !== 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index < points.length; index += stride) {
    const x = points[index]
    const y = points[index + 1]
    const z = points[index + 2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** 包围盒体积；退化盒（含非有限数）返回 0。 */
export function volumeOfBounds(bounds: SolidBBox): number {
  const dx = bounds.max[0] - bounds.min[0]
  const dy = bounds.max[1] - bounds.min[1]
  const dz = bounds.max[2] - bounds.min[2]
  const volume = dx * dy * dz
  return Number.isFinite(volume) && volume > 0 ? volume : 0
}

/** 长方体体积（边长数组，至少 3 项）。 */
export function boxVolume(size: readonly number[]): number {
  const dx = size[0]
  const dy = size[1]
  const dz = size[2]
  if (!isFiniteNumber(dx) || !isFiniteNumber(dy) || !isFiniteNumber(dz)) return 0
  const volume = dx * dy * dz
  return volume > 0 ? volume : 0
}

/**
 * 三角形单位法线；退化（任一边为 0 或共线）返回 `null`。
 *
 * 用右手定则：`(b-a) × (c-a)` 指向三角形正面。调用方要按 B-Rep 面的
 * 朝向决定是否翻转。
 */
export function triangleNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 | null {
  return normalizeVec3(crossVec3(subtractVec3(b, a), subtractVec3(c, a)))
}

/** 射线与三角形求交结果。 */
export interface RayTriangleHit {
  /** 沿归一化射线的距离（米，≥ 0）。 */
  readonly distance: number
  /** 重心坐标 u / v（w = 1-u-v）。 */
  readonly u: number
  readonly v: number
  /** 世界坐标交点。 */
  readonly point: Vec3
  /** 三角形法线（单位向量）。 */
  readonly normal: Vec3
}

/**
 * Möller–Trumbore 射线-三角形求交（双面）。
 *
 * - `direction` 不必先归一化；内部归一化后 `distance` 就是米；
 * - 退化三角形、平行射线、交点在射线**背后**（distance < epsilon）→ `null`；
 * - `epsilon` 同时用于平行判定与"贴着起点"的过滤，缺省 1e-9。
 */
export function rayTriangleIntersection(
  ray: SolidRay,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  epsilon = 1e-9,
): RayTriangleHit | null {
  const direction = normalizeVec3(ray.direction)
  if (direction === null) return null
  if (!Number.isFinite(epsilon) || epsilon < 0) return null

  const edge1 = subtractVec3(b, a)
  const edge2 = subtractVec3(c, a)
  const pvec = crossVec3(direction, edge2)
  const determinant = dotVec3(edge1, pvec)
  if (!Number.isFinite(determinant) || Math.abs(determinant) < epsilon) return null

  const inverse = 1 / determinant
  const tvec = subtractVec3(ray.origin, a)
  const u = dotVec3(tvec, pvec) * inverse
  if (u < -epsilon || u > 1 + epsilon) return null

  const qvec = crossVec3(tvec, edge1)
  const v = dotVec3(direction, qvec) * inverse
  if (v < -epsilon || u + v > 1 + epsilon) return null

  const distance = dotVec3(edge2, qvec) * inverse
  if (!Number.isFinite(distance) || distance < epsilon) return null

  const normal = triangleNormal(a, b, c)
  if (normal === null) return null

  return {
    distance,
    u,
    v,
    point: [
      ray.origin[0] + direction[0] * distance,
      ray.origin[1] + direction[1] * distance,
      ray.origin[2] + direction[2] * distance,
    ],
    normal,
  }
}

/**
 * 射线与三角网格的最近命中。
 *
 * 返回命中的三角形下标与 faceId；没有命中返回 `null`。用于独立复核内核的
 * ray query，也用于浏览器端在没有内核时的降级拾取。
 */
export function raycastMesh(
  mesh: {
    readonly positions: ArrayLike<number>
    readonly indices: ArrayLike<number>
    readonly faceOfTriangle?: ArrayLike<number>
  },
  ray: SolidRay,
): { readonly triangle: number; readonly faceId: number; readonly hit: RayTriangleHit } | null {
  const triangleCount = Math.floor(mesh.indices.length / 3)
  let best: { triangle: number; faceId: number; hit: RayTriangleHit } | null = null
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const i0 = mesh.indices[triangle * 3]
    const i1 = mesh.indices[triangle * 3 + 1]
    const i2 = mesh.indices[triangle * 3 + 2]
    if (i0 === undefined || i1 === undefined || i2 === undefined) continue
    const a = readPoint(mesh.positions, i0)
    const b = readPoint(mesh.positions, i1)
    const c = readPoint(mesh.positions, i2)
    if (a === null || b === null || c === null) continue
    const hit = rayTriangleIntersection(ray, a, b, c)
    if (hit === null) continue
    if (best === null || hit.distance < best.hit.distance) {
      best = { triangle, faceId: mesh.faceOfTriangle?.[triangle] ?? 0, hit }
    }
  }
  return best
}

function readPoint(positions: ArrayLike<number>, index: number): Vec3 | null {
  const x = positions[index * 3]
  const y = positions[index * 3 + 1]
  const z = positions[index * 3 + 2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return [x, y, z]
}
