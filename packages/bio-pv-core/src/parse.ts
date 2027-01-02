import {
  computeSurfaceBounds,
  holeInOutline,
  holesOverlap,
  isSimplePolygon2d,
  moduleRect2d,
  polygonArea2d,
  rectInSurface,
  rectsOverlapStrict,
  type PvRect2,
  type PvSurfaceBounds,
} from './geometry.ts'
import {
  PV_MAX_MODULE_COUNT,
  PV_PROJECT_FORMAT_VERSION,
  type PvArrayBlock,
  type PvIssue,
  type PvLocation,
  type PvModuleSpec,
  type PvParseResult,
  type PvPlane,
  type PvPoint2,
  type PvRoof,
  type PvRoofSurface,
  type PvVec3,
} from './types.ts'

/** 数量与规模上限，避免畸形大输入导致 CPU/内存 DoS。 */
export const PV_MAX_MODULE_SPECS = 200
export const PV_MAX_ROOFS = 200
export const PV_MAX_SURFACES_PER_ROOF = 200
export const PV_MAX_ARRAYS = 1000
export const PV_MAX_RING_VERTICES = 2000
export const PV_MAX_HOLES_PER_SURFACE = 200
export const PV_MAX_TOTAL_VERTICES = 20000

/** 物理数值上限，保证解析与派生阶段所有坐标、面积与容量保持有限。 */
export const PV_MAX_COORD_MM = 10_000_000
export const PV_MAX_MODULE_DIM_MM = 10_000
export const PV_MAX_GAP_MM = 100_000
export const PV_MAX_RATED_POWER_W = 100_000

type UnknownRecord = Record<string, unknown>

interface VertexBudget {
  count: number
  exceeded: boolean
}

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function issue(path: string, code: string, message: string): PvIssue {
  return { code, path, message }
}

function readNonEmptyString(
  record: UnknownRecord,
  key: string,
  path: string,
  issues: PvIssue[],
): string | undefined {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    issues.push(issue(path, 'pv-string-required', `${path} 必须是非空字符串。`))
    return undefined
  }
  return value
}

function readId(
  record: UnknownRecord,
  path: string,
  issues: PvIssue[],
  seen: Set<string>,
): string | undefined {
  const value = readNonEmptyString(record, 'id', `${path}.id`, issues)
  if (value === undefined) return undefined
  if (seen.has(value)) {
    issues.push(issue(`${path}.id`, 'pv-id-duplicate', `id 重复：${value}。实体 id 必须全项目唯一。`))
    return undefined
  }
  seen.add(value)
  return value
}

function readPositiveNumber(
  record: UnknownRecord,
  key: string,
  path: string,
  issues: PvIssue[],
  max?: number,
): number | undefined {
  const value = record[key]
  if (!isFiniteNumber(value) || value <= 0) {
    issues.push(issue(path, 'pv-positive-number', `${path} 必须是大于 0 的有限数。`))
    return undefined
  }
  if (max !== undefined && value > max) {
    issues.push(issue(path, 'pv-value-out-of-range', `${path} 不能超过上限 ${max}。`))
    return undefined
  }
  return value
}

function readNonNegativeNumber(
  record: UnknownRecord,
  key: string,
  path: string,
  issues: PvIssue[],
  max?: number,
): number | undefined {
  const value = record[key]
  if (!isFiniteNumber(value) || value < 0) {
    issues.push(issue(path, 'pv-non-negative-number', `${path} 必须是大于等于 0 的有限数。`))
    return undefined
  }
  if (max !== undefined && value > max) {
    issues.push(issue(path, 'pv-value-out-of-range', `${path} 不能超过上限 ${max}。`))
    return undefined
  }
  return value
}

function readPositiveInteger(
  record: UnknownRecord,
  key: string,
  path: string,
  issues: PvIssue[],
): number | undefined {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) {
    issues.push(
      issue(path, 'pv-positive-integer', `${path} 必须是 1–1000 的整数。`),
    )
    return undefined
  }
  return value
}

function parsePoint2(raw: unknown, path: string, issues: PvIssue[]): PvPoint2 | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) {
    issues.push(issue(path, 'pv-point-required', `${path} 必须是 [x, y]。`))
    return undefined
  }
  const x = raw[0]
  const y = raw[1]
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
    issues.push(issue(path, 'pv-point-finite', `${path} 的两个坐标必须是有限数。`))
    return undefined
  }
  if (Math.abs(x) > PV_MAX_COORD_MM || Math.abs(y) > PV_MAX_COORD_MM) {
    issues.push(
      issue(
        path,
        'pv-coord-out-of-range',
        `${path} 的坐标绝对值不能超过 ${PV_MAX_COORD_MM} mm。`,
      ),
    )
    return undefined
  }
  return [x, y]
}

function parseVec3(
  raw: unknown,
  path: string,
  issues: PvIssue[],
  maxAbs?: number,
): PvVec3 | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) {
    issues.push(issue(path, 'pv-vec3-required', `${path} 必须是 [x, y, z]。`))
    return undefined
  }
  const x = raw[0]
  const y = raw[1]
  const z = raw[2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
    issues.push(issue(path, 'pv-vec3-finite', `${path} 的三个分量必须是有限数。`))
    return undefined
  }
  if (
    maxAbs !== undefined &&
    (Math.abs(x) > maxAbs || Math.abs(y) > maxAbs || Math.abs(z) > maxAbs)
  ) {
    issues.push(
      issue(
        path,
        'pv-coord-out-of-range',
        `${path} 的坐标绝对值不能超过 ${maxAbs} mm。`,
      ),
    )
    return undefined
  }
  return [x, y, z]
}

function parseRing(
  raw: unknown,
  path: string,
  issues: PvIssue[],
  vertexBudget: VertexBudget,
): readonly PvPoint2[] | undefined {
  if (!Array.isArray(raw)) {
    issues.push(issue(path, 'pv-ring-required', `${path} 必须是点数组。`))
    return undefined
  }
  if (raw.length < 3) {
    issues.push(issue(path, 'pv-ring-too-small', `${path} 至少需要 3 个点。`))
    return undefined
  }
  if (raw.length > PV_MAX_RING_VERTICES) {
    issues.push(
      issue(
        path,
        'pv-ring-vertex-limit',
        `${path} 的顶点数不能超过 ${PV_MAX_RING_VERTICES}。`,
      ),
    )
    return undefined
  }
  if (vertexBudget.count + raw.length > PV_MAX_TOTAL_VERTICES) {
    if (!vertexBudget.exceeded) {
      vertexBudget.exceeded = true
      issues.push(
        issue(
          path,
          'pv-total-vertex-limit',
          `项目多边形顶点总数不能超过 ${PV_MAX_TOTAL_VERTICES}。`,
        ),
      )
    }
    return undefined
  }
  vertexBudget.count += raw.length

  const points: PvPoint2[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const point = parsePoint2(raw[index], `${path}[${index}]`, issues)
    if (point !== undefined) points.push(point)
  }
  if (points.length !== raw.length) return undefined
  const area = polygonArea2d(points)
  if (!Number.isFinite(area) || area <= 1e-6) {
    issues.push(issue(path, 'pv-ring-degenerate', `${path} 面积必须是大于 0 的有限数（不能退化成点或线段）。`))
    return undefined
  }
  if (!isSimplePolygon2d(points)) {
    issues.push(issue(path, 'pv-ring-self-intersecting', `${path} 必须是无自相交的简单多边形。`))
    return undefined
  }
  return points
}

function parsePlane(raw: unknown, path: string, issues: PvIssue[]): PvPlane | undefined {
  if (!isRecord(raw)) {
    issues.push(issue(path, 'pv-plane-required', `${path} 必须是对象。`))
    return undefined
  }
  const origin = parseVec3(raw['origin'], `${path}.origin`, issues, PV_MAX_COORD_MM)
  const u = parseVec3(raw['u'], `${path}.u`, issues)
  const v = parseVec3(raw['v'], `${path}.v`, issues)
  if (origin === undefined || u === undefined || v === undefined) return undefined

  const lengthOf = (vector: PvVec3): number => Math.hypot(vector[0], vector[1], vector[2])
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  const uLength = lengthOf(u)
  const vLength = lengthOf(v)
  if (
    !Number.isFinite(uLength) ||
    !Number.isFinite(vLength) ||
    Math.abs(uLength - 1) > 1e-6 ||
    Math.abs(vLength - 1) > 1e-6
  ) {
    issues.push(issue(path, 'pv-plane-not-unit', `${path} 的 u / v 必须是单位向量。`))
    return undefined
  }
  if (!Number.isFinite(dot) || Math.abs(dot) > 1e-6) {
    issues.push(issue(path, 'pv-plane-not-orthogonal', `${path} 的 u / v 必须正交。`))
    return undefined
  }
  return { origin, u, v }
}

function normalizeTrueNorth(deg: number): number {
  let value = ((deg + 180) % 360 + 360) % 360 - 180
  if (value === -180) value = 180
  return value === 0 ? 0 : value
}

function parseLocation(raw: unknown, issues: PvIssue[]): PvLocation | undefined {
  if (!isRecord(raw)) {
    issues.push(issue('location', 'pv-location-required', 'location 必须是对象。'))
    return undefined
  }
  const lat = raw['lat']
  const lng = raw['lng']
  const north = raw['trueNorthDeg']
  let valid = true
  if (!isFiniteNumber(lat) || lat < -90 || lat > 90) {
    issues.push(issue('location.lat', 'pv-latitude-invalid', 'location.lat 必须在 [-90, 90] 内。'))
    valid = false
  }
  if (!isFiniteNumber(lng) || lng < -180 || lng > 180) {
    issues.push(issue('location.lng', 'pv-longitude-invalid', 'location.lng 必须在 [-180, 180] 内。'))
    valid = false
  }
  if (!isFiniteNumber(north) || north < -360 || north > 360) {
    issues.push(
      issue('location.trueNorthDeg', 'pv-true-north-invalid', 'location.trueNorthDeg 必须在 [-360, 360] 内。'),
    )
    valid = false
  }
  if (!valid || !isFiniteNumber(lat) || !isFiniteNumber(lng) || !isFiniteNumber(north)) return undefined
  return { lat, lng, trueNorthDeg: normalizeTrueNorth(north) }
}

function parseModuleSpecs(
  raw: unknown,
  issues: PvIssue[],
  seen: Set<string>,
): PvModuleSpec[] {
  if (!Array.isArray(raw)) {
    issues.push(issue('moduleSpecs', 'pv-array-required', 'moduleSpecs 必须是数组。'))
    return []
  }
  if (raw.length > PV_MAX_MODULE_SPECS) {
    issues.push(
      issue(
        'moduleSpecs',
        'pv-module-specs-limit',
        `moduleSpecs 数量不能超过 ${PV_MAX_MODULE_SPECS}。`,
      ),
    )
    return []
  }
  const specs: PvModuleSpec[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const path = `moduleSpecs[${index}]`
    const record = raw[index]
    if (!isRecord(record)) {
      issues.push(issue(path, 'pv-object-required', `${path} 必须是对象。`))
      continue
    }
    const id = readId(record, path, issues, seen)
    const name = readNonEmptyString(record, 'name', `${path}.name`, issues)
    const widthMm = readPositiveNumber(record, 'widthMm', `${path}.widthMm`, issues, PV_MAX_MODULE_DIM_MM)
    const heightMm = readPositiveNumber(record, 'heightMm', `${path}.heightMm`, issues, PV_MAX_MODULE_DIM_MM)
    const ratedPowerW = readPositiveNumber(record, 'ratedPowerW', `${path}.ratedPowerW`, issues, PV_MAX_RATED_POWER_W)
    if (
      id !== undefined &&
      name !== undefined &&
      widthMm !== undefined &&
      heightMm !== undefined &&
      ratedPowerW !== undefined
    ) {
      specs.push({ id, name, widthMm, heightMm, ratedPowerW })
    }
  }
  return specs
}

function parseSurface(
  raw: unknown,
  path: string,
  issues: PvIssue[],
  seen: Set<string>,
  vertexBudget: VertexBudget,
): PvRoofSurface | undefined {
  if (!isRecord(raw)) {
    issues.push(issue(path, 'pv-object-required', `${path} 必须是对象。`))
    return undefined
  }
  const id = readId(raw, path, issues, seen)
  const name = readNonEmptyString(raw, 'name', `${path}.name`, issues)
  const plane = parsePlane(raw['plane'], `${path}.plane`, issues)
  const outline = parseRing(raw['outline'], `${path}.outline`, issues, vertexBudget)

  const parsedHoles: { readonly index: number; readonly ring: PvPoint2[] }[] = []
  const rawHoles = raw['holes']
  if (rawHoles !== undefined) {
    if (!Array.isArray(rawHoles)) {
      issues.push(issue(`${path}.holes`, 'pv-array-required', `${path}.holes 必须是数组。`))
    } else if (rawHoles.length > PV_MAX_HOLES_PER_SURFACE) {
      issues.push(
        issue(
          `${path}.holes`,
          'pv-holes-limit',
          `${path}.holes 数量不能超过 ${PV_MAX_HOLES_PER_SURFACE}。`,
        ),
      )
    } else {
      for (let index = 0; index < rawHoles.length; index += 1) {
        const hole = parseRing(rawHoles[index], `${path}.holes[${index}]`, issues, vertexBudget)
        if (hole !== undefined) parsedHoles.push({ index, ring: [...hole] })
      }
    }
  }

  if (outline !== undefined && parsedHoles.length > 0) {
    for (let i = 0; i < parsedHoles.length; i += 1) {
      const current = parsedHoles[i]!
      if (!holeInOutline(current.ring, outline)) {
        issues.push(
          issue(
            `${path}.holes[${current.index}]`,
            'pv-hole-outside-outline',
            `${path}.holes[${current.index}] 必须完全位于屋面轮廓内部。`,
          ),
        )
      }
    }
    for (let i = 0; i < parsedHoles.length; i += 1) {
      const holeA = parsedHoles[i]!
      for (let j = i + 1; j < parsedHoles.length; j += 1) {
        const holeB = parsedHoles[j]!
        if (holesOverlap(holeA.ring, holeB.ring)) {
          issues.push(
            issue(
              `${path}.holes[${holeB.index}]`,
              'pv-holes-overlap',
              `${path}.holes[${holeB.index}] 与 ${path}.holes[${holeA.index}] 重叠或相交。`,
            ),
          )
        }
      }
    }
  }

  if (id === undefined || name === undefined || plane === undefined || outline === undefined) {
    return undefined
  }
  return { id, name, plane, outline, holes: parsedHoles.map((entry) => entry.ring) }
}

function parseRoofs(
  raw: unknown,
  issues: PvIssue[],
  seen: Set<string>,
  vertexBudget: VertexBudget,
): PvRoof[] {
  if (!Array.isArray(raw)) {
    issues.push(issue('roofs', 'pv-array-required', 'roofs 必须是数组。'))
    return []
  }
  if (raw.length > PV_MAX_ROOFS) {
    issues.push(issue('roofs', 'pv-roofs-limit', `roofs 数量不能超过 ${PV_MAX_ROOFS}。`))
    return []
  }
  const roofs: PvRoof[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const path = `roofs[${index}]`
    const record = raw[index]
    if (!isRecord(record)) {
      issues.push(issue(path, 'pv-object-required', `${path} 必须是对象。`))
      continue
    }
    const id = readId(record, path, issues, seen)
    const name = readNonEmptyString(record, 'name', `${path}.name`, issues)
    const rawSurfaces = record['surfaces']
    if (!Array.isArray(rawSurfaces) || rawSurfaces.length === 0) {
      issues.push(
        issue(`${path}.surfaces`, 'pv-roof-needs-surface', `${path}.surfaces 必须至少包含一个平面屋面。`),
      )
      continue
    }
    if (rawSurfaces.length > PV_MAX_SURFACES_PER_ROOF) {
      issues.push(
        issue(
          `${path}.surfaces`,
          'pv-surfaces-limit',
          `${path}.surfaces 数量不能超过 ${PV_MAX_SURFACES_PER_ROOF}。`,
        ),
      )
      continue
    }
    const surfaces: PvRoofSurface[] = []
    for (let surfaceIndex = 0; surfaceIndex < rawSurfaces.length; surfaceIndex += 1) {
      const surface = parseSurface(
        rawSurfaces[surfaceIndex],
        `${path}.surfaces[${surfaceIndex}]`,
        issues,
        seen,
        vertexBudget,
      )
      if (surface !== undefined) surfaces.push(surface)
    }
    if (id !== undefined && name !== undefined && surfaces.length === rawSurfaces.length) {
      roofs.push({ id, name, surfaces })
    }
  }
  return roofs
}

function parseArrays(
  raw: unknown,
  roofs: readonly PvRoof[],
  specs: readonly PvModuleSpec[],
  issues: PvIssue[],
  seen: Set<string>,
): PvArrayBlock[] {
  if (!Array.isArray(raw)) {
    issues.push(issue('arrays', 'pv-array-required', 'arrays 必须是数组。'))
    return []
  }
  if (raw.length > PV_MAX_ARRAYS) {
    issues.push(issue('arrays', 'pv-arrays-limit', `arrays 数量不能超过 ${PV_MAX_ARRAYS}。`))
    return []
  }
  const specById = new Map(specs.map((spec) => [spec.id, spec]))
  const surfaceOwners = new Map<string, { readonly roofId: string; readonly surface: PvRoofSurface }>()
  for (const roof of roofs) {
    for (const surface of roof.surfaces) surfaceOwners.set(surface.id, { roofId: roof.id, surface })
  }
  const roofIds = new Set(roofs.map((roof) => roof.id))
  const surfaceBoundsCache = new Map<string, PvSurfaceBounds>()
  const placedBySurface = new Map<
    string,
    { readonly id: string; readonly bounds: PvRect2; readonly rects: readonly PvRect2[] }[]
  >()

  const arrays: PvArrayBlock[] = []
  let moduleTotal = 0
  for (let index = 0; index < raw.length; index += 1) {
    const path = `arrays[${index}]`
    const record = raw[index]
    if (!isRecord(record)) {
      issues.push(issue(path, 'pv-object-required', `${path} 必须是对象。`))
      continue
    }
    const id = readId(record, path, issues, seen)
    const name = readNonEmptyString(record, 'name', `${path}.name`, issues)
    const roofId = readNonEmptyString(record, 'roofId', `${path}.roofId`, issues)
    const surfaceId = readNonEmptyString(record, 'surfaceId', `${path}.surfaceId`, issues)
    const moduleSpecId = readNonEmptyString(record, 'moduleSpecId', `${path}.moduleSpecId`, issues)
    const origin = parsePoint2(record['origin'], `${path}.origin`, issues)
    const columns = readPositiveInteger(record, 'columns', `${path}.columns`, issues)
    const rows = readPositiveInteger(record, 'rows', `${path}.rows`, issues)
    const orientation = record['orientation']
    if (orientation !== 'portrait' && orientation !== 'landscape') {
      issues.push(
        issue(`${path}.orientation`, 'pv-orientation-invalid', `${path}.orientation 只能是 portrait / landscape。`),
      )
    }
    const columnGapMm = readNonNegativeNumber(record, 'columnGapMm', `${path}.columnGapMm`, issues, PV_MAX_GAP_MM)
    const rowGapMm = readNonNegativeNumber(record, 'rowGapMm', `${path}.rowGapMm`, issues, PV_MAX_GAP_MM)

    if (
      id === undefined ||
      name === undefined ||
      roofId === undefined ||
      surfaceId === undefined ||
      moduleSpecId === undefined ||
      origin === undefined ||
      columns === undefined ||
      rows === undefined ||
      (orientation !== 'portrait' && orientation !== 'landscape') ||
      columnGapMm === undefined ||
      rowGapMm === undefined
    ) {
      continue
    }

    if (!roofIds.has(roofId)) {
      issues.push(issue(`${path}.roofId`, 'pv-reference-missing', `找不到屋面 ${roofId}。`))
      continue
    }
    const owner = surfaceOwners.get(surfaceId)
    if (owner === undefined || owner.roofId !== roofId) {
      issues.push(
        issue(
          `${path}.surfaceId`,
          'pv-reference-missing',
          `找不到属于屋面 ${roofId} 的平面 ${surfaceId}。`,
        ),
      )
      continue
    }
    const spec = specById.get(moduleSpecId)
    if (spec === undefined) {
      issues.push(issue(`${path}.moduleSpecId`, 'pv-reference-missing', `找不到组件规格 ${moduleSpecId}。`))
      continue
    }
    const moduleCount = columns * rows
    if (moduleTotal + moduleCount > PV_MAX_MODULE_COUNT) {
      issues.push(
        issue(
          path,
          'pv-module-limit',
          `组件实例总数不能超过 ${PV_MAX_MODULE_COUNT}；当前阵列会使其超出。`,
        ),
      )
      continue
    }
    moduleTotal += moduleCount

    const array: PvArrayBlock = {
      id,
      name,
      roofId,
      surfaceId,
      moduleSpecId,
      origin,
      columns,
      rows,
      orientation,
      columnGapMm,
      rowGapMm,
    }

    let bounds = surfaceBoundsCache.get(surfaceId)
    if (bounds === undefined) {
      bounds = computeSurfaceBounds(owner.surface.outline, owner.surface.holes)
      surfaceBoundsCache.set(surfaceId, bounds)
    }

    const rects: PvRect2[] = []
    let outside = false
    for (let row = 0; row < rows && !outside; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const rect = moduleRect2d(array, spec, row, column)
        if (!rectInSurface(rect, owner.surface.outline, owner.surface.holes, bounds)) {
          outside = true
          break
        }
        rects.push(rect)
      }
    }
    if (outside) {
      issues.push(
        issue(
          path,
          'pv-array-outside-roof',
          `${path} 的组件超出屋面 ${surfaceId} 的可用轮廓（或落入孔洞）。`,
        ),
      )
      continue
    }

    const firstRect = rects[0]!
    const lastRect = rects[rects.length - 1]!
    const blockBounds: PvRect2 = {
      x0: firstRect.x0,
      y0: firstRect.y0,
      x1: lastRect.x1,
      y1: lastRect.y1,
    }
    const placedOnSurface = placedBySurface.get(surfaceId) ?? []
    let overlappedWith: string | undefined
    for (let otherIndex = 0; otherIndex < placedOnSurface.length && overlappedWith === undefined; otherIndex += 1) {
      const other = placedOnSurface[otherIndex]!
      if (!rectsOverlapStrict(blockBounds, other.bounds)) continue
      for (let r = 0; r < rects.length && overlappedWith === undefined; r += 1) {
        const rect = rects[r]!
        if (!rectsOverlapStrict(rect, other.bounds)) continue
        for (let o = 0; o < other.rects.length; o += 1) {
          if (rectsOverlapStrict(rect, other.rects[o]!)) {
            overlappedWith = other.id
            break
          }
        }
      }
    }
    if (overlappedWith !== undefined) {
      issues.push(
        issue(
          path,
          'pv-array-overlap',
          `${path} 与同一屋面上的阵列 ${overlappedWith} 存在组件重叠。`,
        ),
      )
      continue
    }
    placedOnSurface.push({ id, bounds: blockBounds, rects })
    placedBySurface.set(surfaceId, placedOnSurface)

    arrays.push(array)
  }
  return arrays
}

/**
 * 校验并归一化光伏项目。
 *
 * 该函数不抛异常：未知字段被丢弃、畸形字段逐项报告。只有没有诊断时
 * 才返回类型化且引用闭合的 `PvProject`。
 */
export function parsePvProject(value: unknown): PvParseResult {
  const issues: PvIssue[] = []
  if (!isRecord(value)) {
    return {
      ok: false,
      issues: [issue('', 'pv-project-required', '光伏项目必须是 JSON 对象。')],
    }
  }
  if (value['formatVersion'] !== PV_PROJECT_FORMAT_VERSION) {
    issues.push(
      issue(
        'formatVersion',
        'pv-version-unsupported',
        `formatVersion 必须是 ${PV_PROJECT_FORMAT_VERSION}；当前值不受支持。`,
      ),
    )
  }
  const id = readNonEmptyString(value, 'id', 'id', issues)
  const name = readNonEmptyString(value, 'name', 'name', issues)
  const location = parseLocation(value['location'], issues)

  const seen = new Set<string>()
  const vertexBudget: VertexBudget = { count: 0, exceeded: false }
  const moduleSpecs = parseModuleSpecs(value['moduleSpecs'], issues, seen)
  const roofs = parseRoofs(value['roofs'], issues, seen, vertexBudget)
  const arrays = parseArrays(value['arrays'], roofs, moduleSpecs, issues, seen)

  if (issues.length > 0 || id === undefined || name === undefined || location === undefined) {
    return { ok: false, issues }
  }
  return {
    ok: true,
    value: {
      formatVersion: PV_PROJECT_FORMAT_VERSION,
      id,
      name,
      location,
      moduleSpecs,
      roofs,
      arrays,
    },
    issues: [],
  }
}

/** 仅返回诊断清单；语义与 {@link parsePvProject} 相同。 */
export function validatePvProject(value: unknown): readonly PvIssue[] {
  return parsePvProject(value).issues
}
