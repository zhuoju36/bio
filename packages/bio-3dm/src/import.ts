/**
 * 3dm → ArchDocument v3（P231 起曲线自带坐标）。
 *
 * 三条不变量（与 AGENTS“不静默降级”一致）：
 *
 *  1. **单位**：ArchDocument 只支持米（`units: 'm'`），3dm 里的 mm/cm/ft 等
 *     在导入时换算成米并写 warning；无法识别单位时按米处理并 warning。
 *  2. **图层**：3dm 的图层树（`parentLayerId` / `fullPath`）落成
 *     `ly-N` + `parentId`；颜色/可见/锁定原样带过来，名称按 ArchDocument
 *     的约束清洗（非空、≤64、不区分大小写唯一）并告警。
 *  3. **曲线坐标**：曲线直接写入端点/圆心/拟合点坐标，不再为控制点生成 `pt-N`；
 *     3dm 里真实存在的点对象仍然导入，但只作为独立 point，不被曲线引用。
 *
 * 不支持的几何类型不会静默消失：跳过时把“第几个对象、什么类型”写进 warnings。
 */

import {
  ARCH_DOCUMENT_VERSION,
  encodeMesh,
  hasGeoErrors,
  nextGeoObjectId,
  validateArchDocument,
  withCounterBumped,
} from '@zhuoju36/bio-geo'
import type {
  ArchDocument,
  GeoCounters,
  GeoLayerId,
  GeoObjectDef,
  GeoObjectId,
  GeoStyle,
  LayerDef,
  Vec3,
} from '@zhuoju36/bio-geo'
import type {
  Arc,
  Circle,
  File3dm,
  File3dmLayerTable,
  GeometryBase,
  Mesh,
  NurbsCurve,
  ObjectAttributes,
  Polyline,
} from 'rhino3dm'

import {
  hexFromColor,
  normalizeVec,
  samePoint,
  toVec3,
} from './basis.ts'
import { readConicNurbs } from './conic.ts'
import { rhino } from './rhino.ts'
import { Bio3dmError } from './types.ts'
import type { Import3dmResult } from './types.ts'
import { unitScaleOf } from './units.ts'

/** 文档容差（米）：与 `emptyArchDocument` 的默认值一致。 */
const DEFAULT_TOLERANCE = 1e-6

/** ArchDocument 图层名上限（见 bio-geo 校验器）。 */
const LAYER_NAME_MAX_LENGTH = 64

/** 空 GUID：3dm 用全零 GUID 表示“没有父图层”。 */
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000'

interface ImportContext {
  readonly warnings: string[]
  readonly metersPerUnit: number
  readonly tolerance: number
  readonly layerIds: readonly (GeoLayerId | undefined)[]
  readonly defaultLayerId: GeoLayerId
  counters: GeoCounters
  readonly objects: GeoObjectDef[]
}

interface LayerRecord {
  readonly index: number
  readonly guid: string
  readonly name: string
  readonly fullPath: string
  readonly parentGuid: string
  readonly color?: string
  readonly visible: boolean
  readonly locked: boolean
}

interface ImportedLayers {
  readonly layers: LayerDef[]
  readonly byIndex: GeoLayerId[]
  readonly defaultLayerId: GeoLayerId
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 把一个 3dm 坐标乘上单位系数，并校验为有限 `Vec3`。 */
function scaledPoint(context: ImportContext, value: readonly number[]): Vec3 | undefined {
  const point = toVec3(value)
  if (point === undefined) return undefined
  const factor = context.metersPerUnit
  return [point[0] * factor, point[1] * factor, point[2] * factor]
}

/** 分配 curve/mesh 等对象的 id 并推进计数器。 */
function nextObjectId(context: ImportContext, kind: GeoObjectDef['kind']): GeoObjectId {
  const id = nextGeoObjectId(kind, context.counters)
  context.counters = withCounterBumped(context.counters, kind)
  return id
}

function sanitizeLayerName(
  rawName: string,
  index: number,
  used: Set<string>,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `图层 ${index + 1}`
    warnings.push(`图层 ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > LAYER_NAME_MAX_LENGTH) {
    name = name.slice(0, LAYER_NAME_MAX_LENGTH)
    warnings.push(`图层 ${index + 1} 名称超过 ${LAYER_NAME_MAX_LENGTH} 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, LAYER_NAME_MAX_LENGTH - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`图层 ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/** 取 fullPath 的父路径；Rhino 用 `::`，少数导出器用 `/`。 */
function parentPathOf(fullPath: string): string | undefined {
  const separator = fullPath.includes('::') ? '::' : fullPath.includes('/') ? '/' : undefined
  if (separator === undefined) return undefined
  const cut = fullPath.lastIndexOf(separator)
  if (cut <= 0) return undefined
  return fullPath.slice(0, cut)
}

function readLayerRecords(table: File3dmLayerTable): LayerRecord[] {
  const records: LayerRecord[] = []
  for (let index = 0; index < table.count; index += 1) {
    const layer = table.get(index)
    const color = hexFromColor(layer.color)
    const name = typeof layer.name === 'string' ? layer.name : ''
    const fullPath = typeof layer.fullPath === 'string' ? layer.fullPath : name
    const guid = typeof layer.id === 'string' ? layer.id : ''
    const parentGuid = typeof layer.parentLayerId === 'string' ? layer.parentLayerId : ''
    records.push({
      index,
      guid,
      name,
      fullPath,
      parentGuid,
      ...(color !== undefined ? { color } : {}),
      visible: layer.visible !== false,
      locked: layer.locked === true,
    })
  }
  return records
}

function importLayers(file: File3dm, warnings: string[]): ImportedLayers {
  const records = readLayerRecords(file.layers())
  if (records.length === 0) {
    // 3dm 允许没有图层表（空文件/某些导出器）：给默认层，让文档保持合法。
    const layer: LayerDef = {
      id: 'ly-1',
      name: '默认图层',
      visible: true,
      locked: false,
      order: 0,
    }
    return { layers: [layer], byIndex: [], defaultLayerId: layer.id }
  }

  const usedNames = new Set<string>()
  const idByGuid = new Map<string, GeoLayerId>()
  records.forEach((record) => {
    if (record.guid !== '' && record.guid !== EMPTY_GUID && !idByGuid.has(record.guid)) {
      idByGuid.set(record.guid, `ly-${record.index + 1}`)
    }
  })

  const layers: LayerDef[] = []
  const byIndex: GeoLayerId[] = []
  for (const record of records) {
    const id: GeoLayerId = `ly-${record.index + 1}`
    const name = sanitizeLayerName(record.name, record.index, usedNames, warnings)
    let parentId: GeoLayerId | undefined
    if (record.parentGuid !== '' && record.parentGuid !== EMPTY_GUID) {
      parentId = idByGuid.get(record.parentGuid)
      if (parentId === undefined) {
        warnings.push(`图层「${name}」的父图层（${record.parentGuid}）不在图层表中，已作为根图层`)
      }
    }
    if (parentId === undefined) {
      const parentPath = parentPathOf(record.fullPath)
      if (parentPath !== undefined) {
        const parent = records.find((candidate) => candidate.fullPath === parentPath)
        if (parent !== undefined) parentId = `ly-${parent.index + 1}`
      }
    }
    layers.push({
      id,
      name,
      ...(record.color !== undefined ? { color: record.color } : {}),
      visible: record.visible,
      locked: record.locked,
      order: record.index,
      ...(parentId !== undefined ? { parentId } : {}),
    })
    byIndex.push(id)
  }
  return { layers, byIndex, defaultLayerId: layers[0]?.id ?? 'ly-1' }
}

function readStyle(attributes: ObjectAttributes): GeoStyle | undefined {
  const style: GeoStyle = {}
  const name = attributes.name
  if (typeof name === 'string' && name.trim().length > 0) style.name = name
  if (attributes.colorSource === rhino.ObjectColorSource.ColorFromObject) {
    const color = hexFromColor(attributes.objectColor)
    if (color !== undefined) style.color = color
  }
  if (attributes.visible === false) style.visible = false
  if (attributes.mode === rhino.ObjectMode.Locked) style.locked = true
  return Object.keys(style).length === 0 ? undefined : style
}

function layerFor(context: ImportContext, layerIndex: number): GeoLayerId {
  const layerId = context.layerIds[layerIndex]
  if (layerId !== undefined) return layerId
  context.warnings.push(
    `对象引用了不存在的图层索引 ${layerIndex}，已归入默认图层（${context.defaultLayerId}）`,
  )
  return context.defaultLayerId
}

/** 连续重复点合并（折线闭合判定/退化段都依赖它）。 */
function dedupeConsecutive(points: readonly Vec3[], tolerance: number): Vec3[] {
  const result: Vec3[] = []
  for (const point of points) {
    const previous = result[result.length - 1]
    if (previous !== undefined && samePoint(previous, point, tolerance)) continue
    result.push(point)
  }
  return result
}

function pushPolyline(
  context: ImportContext,
  coordinates: readonly Vec3[],
  closed: boolean,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  const cleaned = dedupeConsecutive(coordinates, context.tolerance)
  let isClosed = closed
  const first = cleaned[0]
  const last = cleaned[cleaned.length - 1]
  if (first !== undefined && last !== undefined && cleaned.length >= 2) {
    if (samePoint(first, last, context.tolerance)) {
      cleaned.pop()
      isClosed = true
    }
  }
  // 闭合折线至少 3 点：2 点“闭合”等于原路折返，没有面积语义（见 bio-geo 契约）。
  if (isClosed && cleaned.length < 3) isClosed = false
  if (cleaned.length < 2) {
    context.warnings.push(`${description} 的有效点不足 2 个，已跳过`)
    return
  }
  const id = nextObjectId(context, 'polyline')
  context.objects.push(
    style === undefined
      ? { kind: 'polyline', id, layerId, points: cleaned, closed: isClosed }
      : { kind: 'polyline', id, layerId, points: cleaned, closed: isClosed, style },
  )
}

function pushCircle(
  context: ImportContext,
  center: Vec3,
  normal: Vec3,
  radius: number,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): void {
  const unitNormal = normalizeVec(normal)
  if (unitNormal === undefined) {
    context.warnings.push('圆的法向为零向量，已跳过该圆')
    return
  }
  if (!(radius > context.tolerance)) {
    context.warnings.push(`圆的半径 ${radius} 不大于文档容差，已跳过该圆`)
    return
  }
  const id = nextObjectId(context, 'circle')
  context.objects.push(
    style === undefined
      ? { kind: 'circle', id, layerId, center, normal: unitNormal, radius }
      : { kind: 'circle', id, layerId, center, normal: unitNormal, radius, style },
  )
}

function pushArc(
  context: ImportContext,
  start: Vec3,
  through: Vec3,
  end: Vec3,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): void {
  if (
    samePoint(start, through, context.tolerance) ||
    samePoint(through, end, context.tolerance) ||
    samePoint(start, end, context.tolerance)
  ) {
    context.warnings.push('弧的起点/经过点/终点有重合，已跳过该弧')
    return
  }
  const id = nextObjectId(context, 'arc')
  context.objects.push(
    style === undefined
      ? { kind: 'arc', id, layerId, start, through, end }
      : { kind: 'arc', id, layerId, start, through, end, style },
  )
}

function pushEllipse(
  context: ImportContext,
  center: Vec3,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): void {
  if (!(majorRadius > context.tolerance) || !(minorRadius > context.tolerance)) {
    context.warnings.push(
      `椭圆半径（${majorRadius}, ${minorRadius}）不大于文档容差，已跳过该椭圆`,
    )
    return
  }
  const id = nextObjectId(context, 'ellipse')
  context.objects.push(
    style === undefined
      ? { kind: 'ellipse', id, layerId, center, normal, majorRadius, minorRadius, rotation }
      : {
          kind: 'ellipse',
          id,
          layerId,
          center,
          normal,
          majorRadius,
          minorRadius,
          rotation,
          style,
        },
  )
}

/** 去掉任意位置重复的坐标（保留首次出现）；验证器不允许样条重复引用点。 */
function dedupeAll(
  points: readonly Vec3[],
  tolerance: number,
): { points: Vec3[]; removed: number } {
  const result: Vec3[] = []
  let removed = 0
  for (const point of points) {
    if (result.some((candidate) => samePoint(candidate, point, tolerance))) {
      removed += 1
      continue
    }
    result.push(point)
  }
  return { points: result, removed }
}

function pushSpline(
  context: ImportContext,
  coordinates: readonly Vec3[],
  closed: boolean,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  const deduped = dedupeAll(coordinates, context.tolerance)
  if (deduped.removed > 0) {
    context.warnings.push(
      `${description} 有 ${deduped.removed} 个重复控制点，已去重（ArchDocument 的拟合点不允许重复坐标）`,
    )
  }
  const cleaned = dedupeConsecutive(deduped.points, context.tolerance)
  let isClosed = closed
  const first = cleaned[0]
  const last = cleaned[cleaned.length - 1]
  if (first !== undefined && last !== undefined && cleaned.length >= 2) {
    if (samePoint(first, last, context.tolerance)) {
      cleaned.pop()
      isClosed = true
    }
  }
  if (isClosed && cleaned.length < 3) isClosed = false
  if (cleaned.length < 2) {
    context.warnings.push(`${description} 的有效控制点不足 2 个，已跳过`)
    return
  }
  const id = nextObjectId(context, 'spline')
  context.objects.push(
    style === undefined
      ? { kind: 'spline', id, layerId, fitPoints: cleaned, closed: isClosed }
      : { kind: 'spline', id, layerId, fitPoints: cleaned, closed: isClosed, style },
  )
}

function readArcPoints(context: ImportContext, arc: Arc): {
  start: Vec3
  through: Vec3
  end: Vec3
} | undefined {
  const start = scaledPoint(context, arc.startPoint)
  const through = scaledPoint(context, arc.midPoint)
  const end = scaledPoint(context, arc.endPoint)
  if (start === undefined || through === undefined || end === undefined) return undefined
  return { start, through, end }
}

function pushCircleFromArc(
  context: ImportContext,
  arc: Arc,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): boolean {
  const center = scaledPoint(context, arc.center)
  // rhino3dm 8.35 的 `Plane` 类型声明是空类（运行时是 {origin,xAxis,yAxis,zAxis}）。
  // 这里的断言只用于取 zAxis，随后 `toVec3` 会校验它确实是三个有限数。
  const plane = arc.plane as unknown as { zAxis?: number[] }
  const normal = toVec3(plane.zAxis)
  if (center === undefined || normal === undefined) return false
  pushCircle(context, center, normal, arc.radius * context.metersPerUnit, layerId, style)
  return true
}

function pushArcFromArc(
  context: ImportContext,
  arc: Arc,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  const points = readArcPoints(context, arc)
  if (points === undefined) {
    context.warnings.push(`${description} 的弧参数不是有限数，已跳过`)
    return false
  }
  // v3 曲线自带坐标：through 直接用弧的参数中点，不再去复用文件里的点对象。
  pushArc(context, points.start, points.through, points.end, layerId, style)
  return true
}

/** 读取 `try*` 系列返回的 Circle/Arc/Polyline。
 *
 * rhino3dm 8.35 的 d.ts 把这些返回标成 `object`（文档写 `[bool, value]`），
 * 实际运行时直接返回 value 或 null。这里做最小断言，随后逐字段校验，
 * 断言失效（真的返回元组）时 `isValid`/`count` 校验会把它挡掉。
 */
function asCircle(value: object | null): Circle | undefined {
  if (value === null) return undefined
  const candidate = value as Circle
  return typeof candidate.isValid === 'boolean' ? candidate : undefined
}

function asArc(value: object | null): Arc | undefined {
  if (value === null) return undefined
  const candidate = value as Arc
  return typeof candidate.isValid === 'boolean' ? candidate : undefined
}

function asPolyline(value: object | null): Polyline | undefined {
  if (value === null) return undefined
  const candidate = value as Polyline
  return typeof candidate.count === 'number' && typeof candidate.get === 'function'
    ? candidate
    : undefined
}

function importNurbsCurve(
  context: ImportContext,
  curve: NurbsCurve,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  // 1) 自己/OpenNURBS 的整圆/整椭圆：9 点有理二次，先认它（圆的 tryGetCircle
  //    对椭圆也会给一个“近似圆”，所以必须在 tryGetCircle 之前）。
  const conic = readConicNurbs(curve)
  if (conic !== undefined) {
    if (conic.isCircle) {
      pushCircle(context, conic.center, conic.normal, conic.majorRadius, layerId, style)
    } else {
      pushEllipse(
        context,
        conic.center,
        conic.normal,
        conic.majorRadius,
        conic.minorRadius,
        conic.rotation,
        layerId,
        style,
      )
    }
    return
  }

  // 2) 精确圆/弧（外部 Rhino 曲线常见）。
  const circle = asCircle(curve.tryGetCircle())
  if (circle !== undefined && circle.isValid) {
    const center = scaledPoint(context, circle.center)
    const normal = toVec3(circle.normal)
    const radius = circle.radius * context.metersPerUnit
    if (center !== undefined && normal !== undefined) {
      pushCircle(context, center, normal, radius, layerId, style)
      return
    }
  }

  const arc = asArc(curve.tryGetArc())
  if (arc !== undefined && arc.isValid) {
    if (pushArcFromArc(context, arc, layerId, style, description)) return
  }

  // 3) 能精确表示为折线的 NURBS（degree 1）按折线导入，几何不近似。
  const polyline = asPolyline(curve.tryGetPolyline())
  if (polyline !== undefined && polyline.count >= 2) {
    const coordinates: Vec3[] = []
    for (let index = 0; index < polyline.count; index += 1) {
      const point = scaledPoint(context, polyline.get(index))
      if (point === undefined) {
        context.warnings.push(`${description} 的折线顶点不是有限数，已跳过`)
        return
      }
      coordinates.push(point)
    }
    pushPolyline(context, coordinates, curve.isClosed === true, layerId, style, description)
    return
  }

  // 4) 其余 NURBS：控制点当 fitPoints 保存。这不是原曲线（经过控制点的样条
  //    与原 NURBS 形状不同），必须告警。
  const points = curve.points()
  const coordinates: Vec3[] = []
  for (let index = 0; index < points.count; index += 1) {
    const point = scaledPoint(context, points.get(index))
    if (point === undefined) {
      context.warnings.push(`${description} 的控制点不是有限数，已跳过`)
      return
    }
    coordinates.push(point)
  }
  pushSpline(context, coordinates, curve.isClosed === true, layerId, style, description)
  context.warnings.push(
    `${description}：NurbsCurve 以控制点近似导入为样条（fitPoints 保存控制点，曲线形状不是原 NURBS）`,
  )
}

function readMeshNormals(mesh: Mesh, vertexCount: number): Float32Array | undefined {
  const normals = mesh.normals()
  if (normals.count !== vertexCount) return undefined
  const result = new Float32Array(vertexCount * 3)
  for (let index = 0; index < vertexCount; index += 1) {
    const normal = normals.get(index)
    const x = normal[0]
    const y = normal[1]
    const z = normal[2]
    if (
      x === undefined ||
      y === undefined ||
      z === undefined ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return undefined
    }
    result[index * 3] = x
    result[index * 3 + 1] = y
    result[index * 3 + 2] = z
  }
  return result
}

function importMesh(
  context: ImportContext,
  mesh: Mesh,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  const vertices = mesh.vertices()
  const faces = mesh.faces()
  const vertexCount = vertices.count
  if (vertexCount < 3 || faces.count < 1) {
    context.warnings.push(`${description} 没有有效顶点/面，已跳过`)
    return
  }
  const positions = new Float32Array(vertexCount * 3)
  for (let index = 0; index < vertexCount; index += 1) {
    const point = scaledPoint(context, vertices.get(index))
    if (point === undefined) {
      context.warnings.push(`${description} 的顶点不是有限数，已跳过`)
      return
    }
    positions[index * 3] = point[0]
    positions[index * 3 + 1] = point[1]
    positions[index * 3 + 2] = point[2]
  }
  const indices: number[] = []
  let quadCount = 0
  let skippedFaces = 0
  for (let faceIndex = 0; faceIndex < faces.count; faceIndex += 1) {
    const face = faces.get(faceIndex)
    const a = face[0]
    const b = face[1]
    const c = face[2]
    const d = face[3]
    const valid = (value: number | undefined): value is number =>
      value !== undefined && Number.isInteger(value) && value >= 0 && value < vertexCount
    if (!valid(a) || !valid(b) || !valid(c)) {
      skippedFaces += 1
      continue
    }
    if (d !== undefined && d !== c) {
      if (!valid(d)) {
        skippedFaces += 1
        continue
      }
      // 四边形面 → 两个三角形：GeoMeshDef 只存三角网格。
      indices.push(a, b, c, a, c, d)
      quadCount += 1
    } else {
      indices.push(a, b, c)
    }
  }
  if (indices.length === 0) {
    context.warnings.push(`${description} 的面全部无效，已跳过`)
    return
  }
  if (skippedFaces > 0) {
    context.warnings.push(`${description} 有 ${skippedFaces} 个面引用了越界顶点，已跳过这些面`)
  }
  if (quadCount > 0) {
    context.warnings.push(`${description} 有 ${quadCount} 个四边形面，已按 (a,b,c)+(a,c,d) 三角化`)
  }
  const normals = readMeshNormals(mesh, vertexCount)
  const encoded = encodeMesh(positions, Uint32Array.from(indices), normals)
  const id = nextObjectId(context, 'mesh')
  context.objects.push(
    style === undefined
      ? { kind: 'mesh', id, layerId, ...encoded }
      : { kind: 'mesh', id, layerId, ...encoded, style },
  )
}

function importGeometry(
  context: ImportContext,
  geometry: GeometryBase,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): void {
  if (geometry instanceof rhino.Point) {
    const position = scaledPoint(context, geometry.location)
    if (position === undefined) {
      context.warnings.push(`${description} 的点坐标不是有限数，已跳过`)
      return
    }
    const id = nextObjectId(context, 'point')
    context.objects.push(
      style === undefined
        ? { kind: 'point', id, layerId, point: position }
        : { kind: 'point', id, layerId, point: position, style },
    )
    return
  }
  if (geometry instanceof rhino.LineCurve) {
    const start = scaledPoint(context, geometry.line.from)
    const end = scaledPoint(context, geometry.line.to)
    if (start === undefined || end === undefined) {
      context.warnings.push(`${description} 的直线端点不是有限数，已跳过`)
      return
    }
    if (samePoint(start, end, context.tolerance)) {
      context.warnings.push(`${description} 的直线两端点重合，已跳过`)
      return
    }
    const id = nextObjectId(context, 'line')
    context.objects.push(
      style === undefined
        ? { kind: 'line', id, layerId, start, end }
        : { kind: 'line', id, layerId, start, end, style },
    )
    return
  }
  if (geometry instanceof rhino.PolylineCurve) {
    const coordinates: Vec3[] = []
    for (let index = 0; index < geometry.pointCount; index += 1) {
      const point = scaledPoint(context, geometry.point(index))
      if (point === undefined) {
        context.warnings.push(`${description} 的折线顶点不是有限数，已跳过`)
        return
      }
      coordinates.push(point)
    }
    pushPolyline(context, coordinates, geometry.isClosed === true, layerId, style, description)
    return
  }
  if (geometry instanceof rhino.ArcCurve) {
    const arc = geometry.arc()
    if (!arc.isValid) {
      context.warnings.push(`${description} 的弧参数无效，已跳过`)
      return
    }
    if (geometry.isCompleteCircle === true) {
      if (pushCircleFromArc(context, arc, layerId, style)) return
      context.warnings.push(`${description} 是整圆但中心/法向无法读取，已跳过`)
      return
    }
    pushArcFromArc(context, arc, layerId, style, description)
    return
  }
  if (geometry instanceof rhino.NurbsCurve) {
    importNurbsCurve(context, geometry, layerId, style, description)
    return
  }
  if (geometry instanceof rhino.Mesh) {
    importMesh(context, geometry, layerId, style, description)
    return
  }
  const typeName = geometry.constructor.name
  context.warnings.push(`${description} 的类型 ${typeName} 暂不支持导入 3dm，已跳过`)
}

/** 读取一个 3dm 字节串并转成 ArchDocument v2。 */
export function import3dm(bytes: Uint8Array): Import3dmResult {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Bio3dmError('bio-3dm-invalid', '3dm 输入为空或不是 Uint8Array')
  }
  let file: File3dm | null = null
  try {
    file = rhino.File3dm.fromByteArray(bytes)
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `解析 3dm 失败：${messageOf(error)}`)
  }
  if (file === null || file === undefined) {
    throw new Bio3dmError('bio-3dm-invalid', '不是有效的 3dm 文件（rhino3dm 无法解析这段字节）')
  }

  const warnings: string[] = []
  const unit = unitScaleOf(rhino, file.settings().modelUnitSystem)
  if (!unit.recognized) {
    warnings.push('无法识别 3dm 模型单位，按米处理（坐标未换算）')
  } else if (!unit.isMeter) {
    warnings.push(`3dm 模型单位为 ${unit.label}，已把坐标换算为米（ArchDocument 只支持 m）`)
  }

  const importedLayers = importLayers(file, warnings)
  const context: ImportContext = {
    warnings,
    metersPerUnit: unit.metersPerUnit,
    tolerance: DEFAULT_TOLERANCE,
    layerIds: importedLayers.byIndex,
    defaultLayerId: importedLayers.defaultLayerId,
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      // 3dm 没有块对象：导入不产生块，计数器从 0 起（P237/B1）。
      block: 0,
      layer: importedLayers.layers.length,
    },
    objects: [],
  }

  const table = file.objects()
  interface ReadObject {
    readonly index: number
    readonly description: string
    readonly geometry: GeometryBase
    readonly attributes: ObjectAttributes
  }
  const readObjects: ReadObject[] = []
  for (let index = 0; index < table.count; index += 1) {
    const description = `第 ${index + 1} 个对象`
    const object = table.get(index)
    let geometry: GeometryBase | null = null
    let attributes: ObjectAttributes
    try {
      geometry = object.geometry()
      attributes = object.attributes()
    } catch (error) {
      warnings.push(`${description} 读取失败（${messageOf(error)}），已跳过`)
      continue
    }
    if (geometry === null || geometry === undefined) {
      warnings.push(`${description} 没有几何数据，已跳过`)
      continue
    }
    readObjects.push({ index, description, geometry, attributes })
  }

  /*
   * 两遍处理：先落 3dm 里真实存在的点对象，再导入曲线/曲面。曲线自带坐标，
   * 不会因为“每条曲线又造一遍点”而膨胀；点对象只作为独立几何保留。
   */
  for (const record of readObjects) {
    if (!(record.geometry instanceof rhino.Point)) continue
    const layerId = layerFor(context, record.attributes.layerIndex)
    const position = scaledPoint(context, record.geometry.location)
    if (position === undefined) {
      warnings.push(`${record.description} 的点坐标不是有限数，已跳过`)
      continue
    }
    const id = nextObjectId(context, 'point')
    const style = readStyle(record.attributes)
    context.objects.push(
      style === undefined
        ? { kind: 'point', id, layerId, point: position }
        : { kind: 'point', id, layerId, point: position, style },
    )
  }
  for (const record of readObjects) {
    if (record.geometry instanceof rhino.Point) continue
    const layerId = layerFor(context, record.attributes.layerIndex)
    importGeometry(
      context,
      record.geometry,
      layerId,
      readStyle(record.attributes),
      record.description,
    )
  }

  const document: ArchDocument = {
    format: 'bio-arch',
    version: ARCH_DOCUMENT_VERSION,
    units: 'm',
    tolerance: DEFAULT_TOLERANCE,
    layers: importedLayers.layers,
    currentLayerId: importedLayers.defaultLayerId,
    counters: context.counters,
    objects: context.objects,
  }
  const issues = validateArchDocument(document)
  if (hasGeoErrors(issues)) {
    const detail = issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.message)
      .join('；')
    throw new Bio3dmError('bio-3dm-invalid', `3dm 导入结果未通过文档校验：${detail}`)
  }
  return { document, warnings }
}
