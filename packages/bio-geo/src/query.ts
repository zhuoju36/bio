/**
 * 只读查询与纯几何派生。所有函数都容忍缺失引用（返回 undefined）：
 * 校验器保证合法文档里引用齐全，但查询常被用在“写之前先看看”的路径上，
 * 这里不应该为了不存在的引用抛错。
 */

import type {
  ArchDocument,
  GeoCounters,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  Vec3,
} from './types.ts'

const COUNTER_FIELD: Record<GeoObjectKind, keyof GeoCounters> = {
  point: 'point',
  line: 'curve',
  polyline: 'curve',
  'planar-surface': 'surface',
}

const ID_PREFIX: Record<GeoObjectKind, 'pt' | 'cv' | 'sf'> = {
  point: 'pt',
  line: 'cv',
  polyline: 'cv',
  'planar-surface': 'sf',
}

export function findGeoObject(document: ArchDocument, id: GeoObjectId): GeoObjectDef | undefined {
  return document.objects.find((object) => object.id === id)
}

export function refsOf(object: GeoObjectDef): GeoObjectId[] {
  switch (object.kind) {
    case 'point':
      return []
    case 'line':
      return [object.start, object.end]
    case 'polyline':
      return [...object.points]
    case 'planar-surface':
      return [object.origin, object.u, object.v]
  }
}

export function referrersOf(document: ArchDocument, id: GeoObjectId): GeoObjectDef[] {
  return document.objects.filter((object) => refsOf(object).includes(id))
}

export function resolvePoint(document: ArchDocument, id: GeoObjectId): Vec3 | undefined {
  const object = findGeoObject(document, id)
  if (object === undefined || object.kind !== 'point') return undefined
  return object.point
}

export function lineEndpoints(
  document: ArchDocument,
  def: GeoObjectDef,
): { start: Vec3; end: Vec3 } | undefined {
  if (def.kind !== 'line') return undefined
  const start = resolvePoint(document, def.start)
  const end = resolvePoint(document, def.end)
  if (start === undefined || end === undefined) return undefined
  return { start, end }
}

export function polylineVertices(document: ArchDocument, def: GeoObjectDef): Vec3[] | undefined {
  if (def.kind !== 'polyline') return undefined
  const vertices: Vec3[] = []
  for (const ref of def.points) {
    const point = resolvePoint(document, ref)
    if (point === undefined) return undefined
    vertices.push(point)
  }
  return vertices
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function length(vector: Vec3): number {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function distance(a: Vec3, b: Vec3): number {
  return length(subtract(a, b))
}

export function surfaceCorners(
  document: ArchDocument,
  def: GeoObjectDef,
): readonly [Vec3, Vec3, Vec3, Vec3] | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const origin = resolvePoint(document, def.origin)
  const uPoint = resolvePoint(document, def.u)
  const vPoint = resolvePoint(document, def.v)
  if (origin === undefined || uPoint === undefined || vPoint === undefined) return undefined
  const diagonal = add(subtract(uPoint, origin), subtract(vPoint, origin))
  return [origin, uPoint, add(origin, diagonal), vPoint]
}

export function surfaceNormal(document: ArchDocument, def: GeoObjectDef): Vec3 | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const origin = resolvePoint(document, def.origin)
  const uPoint = resolvePoint(document, def.u)
  const vPoint = resolvePoint(document, def.v)
  if (origin === undefined || uPoint === undefined || vPoint === undefined) return undefined
  const normal = cross(subtract(uPoint, origin), subtract(vPoint, origin))
  const normalLength = length(normal)
  // 与文档容差一致：叉积长度不超过容差视为退化，避免返回被放大的浮点噪声方向。
  if (!(normalLength > document.tolerance)) return undefined
  return [normal[0] / normalLength, normal[1] / normalLength, normal[2] / normalLength]
}

export function polylineLength(document: ArchDocument, def: GeoObjectDef): number | undefined {
  if (def.kind !== 'polyline') return undefined
  const vertices = polylineVertices(document, def)
  if (vertices === undefined) return undefined
  let total = 0
  for (let index = 1; index < vertices.length; index += 1) {
    const previous = vertices[index - 1]
    const current = vertices[index]
    if (previous === undefined || current === undefined) return undefined
    total += distance(previous, current)
  }
  // closed 表示首尾自动闭合；周长必须把回边算进去，否则闭合折线会少一段。
  if (def.closed && vertices.length >= 2) {
    const first = vertices[0]
    const last = vertices[vertices.length - 1]
    if (first === undefined || last === undefined) return undefined
    total += distance(last, first)
  }
  return total
}

export function surfaceArea(document: ArchDocument, def: GeoObjectDef): number | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const origin = resolvePoint(document, def.origin)
  const uPoint = resolvePoint(document, def.u)
  const vPoint = resolvePoint(document, def.v)
  if (origin === undefined || uPoint === undefined || vPoint === undefined) return undefined
  return length(cross(subtract(uPoint, origin), subtract(vPoint, origin)))
}

export function documentBounds(
  document: ArchDocument,
): { min: Vec3; max: Vec3 } | undefined {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  for (const object of document.objects) {
    if (object.kind !== 'point') continue
    const [x, y, z] = object.point
    found = true
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!found) return undefined
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

export function nextGeoObjectId(kind: GeoObjectKind, counters: GeoCounters): GeoObjectId {
  const field = COUNTER_FIELD[kind]
  return `${ID_PREFIX[kind]}-${counters[field] + 1}`
}

export function withCounterBumped(counters: GeoCounters, kind: GeoObjectKind): GeoCounters {
  const field = COUNTER_FIELD[kind]
  const next: GeoCounters = {
    point: counters.point,
    curve: counters.curve,
    surface: counters.surface,
  }
  next[field] += 1
  return next
}
