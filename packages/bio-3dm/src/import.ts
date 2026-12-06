/**
 * 3dm → ArchDocument v5（曲线统一为 nurbs-curve + primitive）。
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
  arcCurveShape,
  arcToNurbs,
  classifyNurbsCurve,
  curveShapeToNurbs,
  ellipseCurveShape,
  encodeMesh,
  evaluateNurbsCurve,
  hasGeoErrors,
  lineCurveShape,
  nextGeoObjectId,
  nurbsShapesEquivalent,
  polylineCurveShape,
  splineToNurbs,
  validateArchDocument,
  withCounterBumped,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoGroupDef,
  GeoCounters,
  GeoCurveShape,
  GeoLayerId,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoObjectId,
  GeoStyle,
  LayerDef,
  Vec3,
} from '@building-in-one/bio-geo'
import type {
  Arc,
  Circle,
  Curve,
  Extrusion,
  File3dm,
  File3dmLayerTable,
  GeometryBase,
  Group,
  InstanceDefinition,
  InstanceReference,
  Mesh,
  NurbsCurve,
  ObjectAttributes,
  Polyline,
  Transform,
} from 'rhino3dm'

import {
  dotVec,
  hexFromColor,
  normalizeVec,
  planeBasis,
  samePoint,
  subtractVec,
  toVec3,
} from './basis.ts'
import { readConicNurbs } from './conic.ts'
import { EmbindDisposer } from './dispose.ts'
import { readNurbsShape } from './nurbs.ts'
import { rhino } from './rhino.ts'
import { BIO_3DM_MAX_IMPORT_BYTES, Bio3dmError } from './types.ts'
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
  /** Extrusion 特有的聚合计数（封盖/内层洞/开放轮廓都在结尾统一告警）。 */
  readonly extrusionStats: ExtrusionStats
  /** R5：3dm 对象 guid → 文档对象 id（组映射用；块内局部对象不登记）。 */
  readonly objectIdByGuid: Map<string, GeoObjectId>
}

/** Extrusion 导入时没有文档语义、只能告警的信息。 */
interface ExtrusionStats {
  /** 轮廓不闭合、整条跳过的数量（文档 extrude-surface 要求闭合轮廓）。 */
  open: number
  /** 带封盖的数量（文档 extrude-surface 不表达封盖）。 */
  capped: number
  /** 有内层轮廓（洞）的数量（只导入外层）。 */
  holes: number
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
  /** R5：图层用户字符串（3dm ON_Layer 的 ON_UserStringList）。 */
  readonly userStrings?: Readonly<Record<string, string>>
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

function readLayerRecords(
  table: File3dmLayerTable,
  disposer: EmbindDisposer,
): LayerRecord[] {
  const records: LayerRecord[] = []
  for (let index = 0; index < table.count; index += 1) {
    const layer = disposer.track(table.get(index))
    const color = hexFromColor(layer.color)
    const name = typeof layer.name === 'string' ? layer.name : ''
    const fullPath = typeof layer.fullPath === 'string' ? layer.fullPath : name
    const guid = typeof layer.id === 'string' ? layer.id : ''
    const parentGuid = typeof layer.parentLayerId === 'string' ? layer.parentLayerId : ''
    const userStrings = readAttributesUserStrings(
      layer as unknown as { getUserStrings?: () => unknown },
    )
    records.push({
      index,
      guid,
      name,
      fullPath,
      parentGuid,
      ...(color !== undefined ? { color } : {}),
      visible: layer.visible !== false,
      locked: layer.locked === true,
      ...(userStrings !== undefined ? { userStrings } : {}),
    })
  }
  return records
}

function importLayers(
  file: File3dm,
  warnings: string[],
  disposer: EmbindDisposer,
): ImportedLayers {
  const records = readLayerRecords(disposer.track(file.layers()), disposer)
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
      ...(record.userStrings !== undefined ? { userStrings: record.userStrings } : {}),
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

/**
 * R5：对象属性上的用户字符串。
 *
 * rhino3dm 的 d.ts 把 `getUserStrings()` 声明成 `string[]`，运行时实际是
 * `[key, value][]` 的成对数组；两种形状都接受，非字符串/空键跳过，绝不补值。
 */
function readAttributesUserStrings(
  attributes: { getUserStrings?: () => unknown },
): Readonly<Record<string, string>> | undefined {
  const raw = attributes.getUserStrings
  if (typeof raw !== 'function') return undefined
  let pairs: unknown
  try {
    pairs = raw.call(attributes)
  } catch {
    return undefined
  }
  if (!Array.isArray(pairs)) return undefined
  const strings: Record<string, string> = {}
  for (const item of pairs) {
    if (!Array.isArray(item) || item.length < 2) continue
    const key = item[0]
    const value = item[1]
    if (typeof key !== 'string' || key === '' || typeof value !== 'string') continue
    strings[key] = value
  }
  return Object.keys(strings).length === 0 ? undefined : strings
}

/**
 * 对象刚 push 之后挂用户字符串并登记 guid → 文档 id。
 *
 * 每个导入分支（点/曲线/曲面/块实例/...）都自己 push；用“push 前后长度”的
 * 方式统一挂元数据，避免新 kind 忘记带 userStrings。
 */
function attachObjectMeta(
  context: ImportContext,
  previousLength: number,
  attributes: ObjectAttributes,
): void {
  if (context.objects.length <= previousLength) return
  const userStrings = readAttributesUserStrings(attributes)
  if (userStrings !== undefined) {
    const last = context.objects.length - 1
    const object = context.objects[last]
    if (object !== undefined) context.objects[last] = { ...object, userStrings }
  }
  const guid = typeof attributes.id === 'string' ? attributes.id : ''
  if (guid !== '') {
    const last = context.objects[context.objects.length - 1]
    if (last !== undefined) context.objectIdByGuid.set(guid, last.id)
  }
}

/** R5：组名清洗（与块名/图层名同口径）。 */
function sanitizeGroupName(
  rawName: string,
  index: number,
  used: Set<string>,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `组 ${index + 1}`
    warnings.push(`组 ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > 64) {
    name = name.slice(0, 64)
    warnings.push(`组 ${index + 1} 名称超过 64 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, 64 - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`组 ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/**
 * R5：3dm 组 → 文档 groups。
 *
 * 成员用对象属性 id 映射；没导入成功的成员（不支持的几何/被跳过）从组里移除
 * 并聚合告警，不留下悬空引用。
 */
function importGroups(
  file: File3dm,
  context: ImportContext,
  warnings: string[],
  disposer: EmbindDisposer,
): readonly GeoGroupDef[] {
  let table: ReturnType<File3dm['groups']>
  try {
    table = disposer.track(file.groups())
  } catch (error) {
    warnings.push(`3dm 组表读取失败（${messageOf(error)}），已跳过全部组`)
    return []
  }
  const count = typeof table.count === 'number' ? table.count : 0
  if (!(count > 0)) return []
  const groups: GeoGroupDef[] = []
  const usedNames = new Set<string>()
  let dropped = 0
  for (let index = 0; index < count; index += 1) {
    let group: Group
    try {
      group = disposer.track(table.get(index))
    } catch (error) {
      warnings.push(`第 ${index + 1} 个组读取失败（${messageOf(error)}），已跳过`)
      continue
    }
    if (group === null || group === undefined) continue
    const rawName = typeof group.name === 'string' ? group.name : ''
    const name = sanitizeGroupName(rawName, index, usedNames, warnings)
    const objectIds: GeoObjectId[] = []
    const seen = new Set<GeoObjectId>()
    let members: readonly { attributes(): ObjectAttributes }[] = []
    try {
      const rawMembers = table.groupMembers(index)
      if (Array.isArray(rawMembers)) members = rawMembers
    } catch (error) {
      warnings.push(`组「${name}」的成员读取失败（${messageOf(error)}）`)
    }
    for (const member of members) {
      let attributes: ObjectAttributes
      try {
        attributes = disposer.track(member.attributes())
      } catch {
        dropped += 1
        continue
      }
      const guid = typeof attributes.id === 'string' ? attributes.id : ''
      const objectId = guid === '' ? undefined : context.objectIdByGuid.get(guid)
      if (objectId === undefined) {
        dropped += 1
        continue
      }
      if (seen.has(objectId)) continue
      seen.add(objectId)
      objectIds.push(objectId)
    }
    groups.push({ id: `grp-${index + 1}`, name, objectIds })
  }
  if (dropped > 0) {
    warnings.push(
      `组里有 ${dropped} 个成员没有成功导入（不支持的类型或已跳过），已从组中移除`,
    )
  }
  return groups
}

/** R5：3dm 文档字符串表（document user text）→ 文档级 userStrings。 */
function importDocumentUserStrings(
  file: File3dm,
  warnings: string[],
  disposer: EmbindDisposer,
): Readonly<Record<string, string>> | undefined {
  let table: ReturnType<File3dm['strings']>
  try {
    table = disposer.track(file.strings())
  } catch (error) {
    warnings.push(`3dm 文档字符串表读取失败（${messageOf(error)}），已跳过`)
    return undefined
  }
  const count = typeof table.count === 'number' ? table.count : 0
  if (!(count > 0)) return undefined
  const strings: Record<string, string> = {}
  for (let index = 0; index < count; index += 1) {
    try {
      const pair = table.get(index) as unknown
      if (!Array.isArray(pair) || pair.length < 2) continue
      const key = pair[0]
      const value = pair[1]
      if (typeof key !== 'string' || key === '' || typeof value !== 'string') continue
      strings[key] = value
    } catch {
      // 单条坏记录不影响整份文档；字符串表没有“第几条”契约，跳过即可。
      continue
    }
  }
  return Object.keys(strings).length === 0 ? undefined : strings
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

/**
 * 一条曲线几何 → 文档 `nurbs-curve` 对象。
 *
 * 曲线统一 Stage 2 起导入**只产出** `nurbs-curve`（初等参数写在派生提示里）；
 * 旧 kind 的字段不再写入文档（Stage 3 删除旧 kind）。
 */
function pushNurbsCurve(
  context: ImportContext,
  shape: GeoNurbsCurveShape | undefined,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  if (shape === undefined) {
    context.warnings.push(`${description} 的曲线参数退化（半径/法向/点数非法），已跳过`)
    return false
  }
  const id = nextObjectId(context, 'nurbs-curve')
  const base = {
    ...shape,
    kind: 'nurbs-curve' as const,
    id,
    layerId,
  }
  context.objects.push(style === undefined ? base : { ...base, style })
  return true
}

/** 类型化曲线 → 文档对象（v6 口径；id 共用 `cv-` 计数器）。 */
function pushTypedCurve(
  context: ImportContext,
  shape: GeoCurveShape | undefined,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  if (shape === undefined) {
    context.warnings.push(`${description} 的曲线参数退化（半径/法向/点数非法），已跳过`)
    return false
  }
  const id = nextObjectId(context, shape.kind)
  const base = { ...shape, id, layerId }
  context.objects.push(style === undefined ? base : { ...base, style })
  return true
}

/** 长轴方向（相对 planeBasis 的 rotation）→ ellipse.xAxis。 */
function xAxisFromRotation(normal: Vec3, rotation: number): Vec3 | undefined {
  const basis = planeBasis(normal)
  const xAxis: Vec3 = [
    basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
    basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
    basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
  ]
  return normalizeVec(xAxis)
}

/**
 * 曲线 NURBS 与候选 typed 形是否**精确等价**（容差内）。
 *
 * 3dm 的 `tryGetCircle`/`tryGetArc` 对非圆的有理 NURBS 也可能返回一个近似
 * 结果；不加这道校验会把椭圆弧静默改成“近似圆/弧”，几何误差肉眼可见。
 * 只在候选能重建出同一条 NURBS 时接受 typed 形，否则保留 NURBS 并告警。
 */
function typedShapeExactForCurve(
  context: ImportContext,
  curve: NurbsCurve,
  typed: GeoCurveShape,
  disposer: EmbindDisposer,
): boolean {
  const source = readNurbsShape(curve, context.metersPerUnit, context.tolerance, disposer)
  if (source === undefined) return false
  const candidate = curveShapeToNurbs(typed)
  if (candidate === undefined) return false
  return nurbsShapesEquivalent(candidate, source, context.tolerance)
}

/** 直线 → 一次 NURBS。 */
function pushLine(
  context: ImportContext,
  start: Vec3,
  end: Vec3,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  if (samePoint(start, end, context.tolerance)) {
    context.warnings.push(`${description} 的直线两端点重合，已跳过`)
    return false
  }
  return pushTypedCurve(context, lineCurveShape(start, end), layerId, style, description)
}

/**
 * 折线 → 一次 NURBS。
 *
 * 与旧 polyline 的清洗口径一致：连续重复点合并、首尾重合改成 closed、闭合
 * 折线至少 3 点（2 点闭合等于原路折返）。2 点开放折线构造器会返回 line 提示。
 */
function pushPolyline(
  context: ImportContext,
  coordinates: readonly Vec3[],
  closed: boolean,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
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
  if (isClosed && cleaned.length < 3) isClosed = false
  if (cleaned.length < 2) {
    context.warnings.push(`${description} 的有效点不足 2 个，已跳过`)
    return false
  }
  return pushTypedCurve(
    context,
    polylineCurveShape(cleaned, isClosed),
    layerId,
    style,
    description,
  )
}

/**
 * rhino3dm 的 `Arc` → 精确圆弧 NURBS。
 *
 * 起止角按 `planeBasis(normal)` 重新算（而不是直接用 arc 自己的平面基）：文档
 * 的 `arc` 提示就是用这套基解释角度的，重算保证导入导出口径一致。生成后校验
 * 首尾点确实落在弧的起点/终点上，坏弧不静默通过。
 */
function pushRhinoArc(
  context: ImportContext,
  arc: Arc,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  const center = scaledPoint(context, arc.center)
  const plane = arc.plane as unknown as { zAxis?: number[] }
  const rawNormal = toVec3(plane.zAxis)
  const start = scaledPoint(context, arc.startPoint)
  const end = scaledPoint(context, arc.endPoint)
  if (center === undefined || rawNormal === undefined || start === undefined || end === undefined) {
    context.warnings.push(`${description} 的弧参数不是有限数，已跳过`)
    return false
  }
  const normal = normalizeVec(rawNormal)
  if (normal === undefined) {
    context.warnings.push(`${description} 的弧法向为零向量，已跳过`)
    return false
  }
  const radius = arc.radius * context.metersPerUnit
  if (!(radius > context.tolerance)) {
    context.warnings.push(`${description} 的弧半径 ${radius} 不大于文档容差，已跳过`)
    return false
  }
  const basis = planeBasis(normal)
  const startVector = subtractVec(start, center)
  const endVector = subtractVec(end, center)
  const rawStart = Math.atan2(dotVec(startVector, basis.v), dotVec(startVector, basis.u))
  const rawEnd = Math.atan2(dotVec(endVector, basis.v), dotVec(endVector, basis.u))
  // 文档 arc 约定 end > start（跨 0 时 end 可 > 2π）：把 atan2 的 [-π,π] 归一成
  // 规范区间，扫角仍按逆时针。
  const startAngle = normalizeAngle(rawStart)
  const sweep = ((rawEnd - rawStart) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
  const endAngle = startAngle + (sweep === 0 ? Math.PI * 2 : sweep)
  const shape = arcToNurbs(center, normal, radius, startAngle, endAngle)
  if (shape === undefined) {
    context.warnings.push(`${description} 的弧起止角无法构造曲线，已跳过`)
    return false
  }
  const shapeStart = evaluateNurbsCurve(shape, 0)
  const shapeEnd = evaluateNurbsCurve(shape, 1)
  const slack = context.tolerance * 10
  if (
    shapeStart === undefined ||
    shapeEnd === undefined ||
    !samePoint(shapeStart, start, slack) ||
    !samePoint(shapeEnd, end, slack)
  ) {
    context.warnings.push(`${description} 的弧首尾点与参数不一致，已跳过`)
    return false
  }
  return pushTypedCurve(
    context,
    arcCurveShape(center, normal, radius, startAngle, endAngle),
    layerId,
    style,
    description,
  )
}

/**
 * 采样兜底：结构上无法在文档口径精确表示的 NURBS（例如 OpenNURBS 的某些
 * 周期节点窗口）按 256 点采样重构为向心 Catmull-Rom 样条。
 *
 * 会附加明确警告——这是近似，不是原曲线；但比整条曲线被丢掉可接受。
 */
function pushApproximateNurbs(
  context: ImportContext,
  curve: NurbsCurve,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
): boolean {
  const domain = Array.isArray(curve.domain) ? curve.domain : undefined
  const from = domain?.[0]
  const to = domain?.[1]
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === undefined || to === undefined) {
    context.warnings.push(`${description} 的 NURBS 参数域无法读取，已跳过`)
    return false
  }
  if (!(to > from)) {
    context.warnings.push(`${description} 的 NURBS 参数域为空，已跳过`)
    return false
  }
  const closed = curve.isClosed === true
  const samples = 256
  const points: Vec3[] = []
  const count = closed ? samples : samples + 1
  for (let index = 0; index < count; index += 1) {
    const parameter = from + ((to - from) * index) / samples
    const point = scaledPoint(context, curve.pointAt(parameter))
    if (point === undefined) {
      context.warnings.push(`${description} 的 NURBS 求值不是有限数，已跳过`)
      return false
    }
    points.push(point)
  }
  const shape = splineToNurbs(points, closed)
  if (shape === undefined) {
    context.warnings.push(`${description} 的 NURBS 采样重构失败，已跳过`)
    return false
  }
  const pushed = pushNurbsCurve(context, shape, layerId, style, description)
  if (pushed) {
    context.warnings.push(
      `${description}：NURBS 节点窗口/重复极点无法在文档口径精确表示，` +
        `已按 ${samples} 点采样重构为样条（近似，曲线形状与原 NURBS 有差异）`,
    )
  }
  return pushed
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

/** 读 rhino3dm 曲线的参数域；不可用时返回 undefined。 */
function readCurveDomain(curve: NurbsCurve): readonly [number, number] | undefined {
  const raw = Array.isArray(curve.domain) ? curve.domain : undefined
  const from = raw?.[0]
  const to = raw?.[1]
  if (
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    !(to > from)
  ) {
    return undefined
  }
  return [from, to]
}

/** 类型化形状在 3dm 里的自然参数域（与导出侧口径一致）。 */
function naturalShapeDomain3dm(shape: GeoCurveShape): readonly [number, number] | undefined {
  switch (shape.kind) {
    case 'line':
      return [0, 1]
    case 'polyline':
      return [0, shape.vertices.length - 1 + (shape.closed ? 1 : 0)]
    case 'arc':
    case 'ellipse':
      return [shape.startAngle, shape.endAngle]
    case 'nurbs-curve':
      return undefined
    case 'polycurve':
      return undefined
  }
}

function sameCurveDomain(
  first: readonly [number, number],
  second: readonly [number, number],
): boolean {
  const scale = Math.max(
    1,
    Math.abs(first[0]),
    Math.abs(first[1]),
    Math.abs(second[0]),
    Math.abs(second[1]),
  )
  return (
    Math.abs(first[0] - second[0]) <= 1e-9 * scale &&
    Math.abs(first[1] - second[1]) <= 1e-9 * scale
  )
}

/**
 * R7：源 NURBS 域与类型自然域不同时把域记进 `parameterization`（v6 加法）。
 *
 * 相同就不落键：普通 3dm 导入的文档字节不变。
 */
function withCurveDomain<T extends GeoCurveShape>(shape: T, curve: NurbsCurve): T {
  const domain = readCurveDomain(curve)
  if (domain === undefined) return shape
  const natural = naturalShapeDomain3dm(shape)
  if (natural === undefined || sameCurveDomain(domain, natural)) return shape
  return { ...shape, parameterization: { domain } }
}

/**
 * NURBS 曲线导入：六种初等曲线都还原成 Stage 1 构造器的**规范形式**
 * （line/polyline 一次、circle/ellipse 周期 8 极点、arc ≤90° 等分、spline 三次），
 * 其余自由 NURBS 原样保存以便精确读写。
 *
 * 识别顺序与旧实现同口径：先认 9 极点有理二次圆/椭圆（OpenNURBS 的标准
 * `GetNurbForm` 写法），再 `tryGetCircle` / `tryGetArc` / `tryGetPolyline`，
 * 最后才当自由 NURBS。前三条都是**精确**还原，不是拟合。
 */
function importNurbsCurve(
  context: ImportContext,
  curve: NurbsCurve,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  disposer: EmbindDisposer,
): void {
  // 1) 自己/OpenNURBS 的整圆/整椭圆：9 点有理二次，先认它（圆的 tryGetCircle
  //    对椭圆也会给一个“近似圆”，所以必须在 tryGetCircle 之前）。
  const conic = readConicNurbs(curve, disposer)
  if (conic !== undefined) {
    const shape = conic.isCircle
      ? arcCurveShape(conic.center, conic.normal, conic.majorRadius, 0, Math.PI * 2)
      : ellipseCurveShape(
          conic.center,
          conic.normal,
          xAxisFromRotation(conic.normal, conic.rotation) ?? conic.normal,
          conic.majorRadius,
          conic.minorRadius,
          0,
          Math.PI * 2,
        )
    const domainShape = shape === undefined ? undefined : withCurveDomain(shape, curve)
    if (pushTypedCurve(context, domainShape, layerId, style, description)) {
      return
    }
  }

  // 2) 精确圆/弧（外部 Rhino 曲线常见）。
  const circle = asCircle(disposer.track(curve.tryGetCircle()))
  if (circle !== undefined && circle.isValid) {
    const center = scaledPoint(context, circle.center)
    const normal = toVec3(circle.normal)
    const radius = circle.radius * context.metersPerUnit
    if (center !== undefined && normal !== undefined) {
      const shape = arcCurveShape(center, normal, radius, 0, Math.PI * 2)
      if (shape !== undefined && typedShapeExactForCurve(context, curve, shape, disposer)) {
        if (
          pushTypedCurve(
            context,
            withCurveDomain(shape, curve),
            layerId,
            style,
            description,
          )
        ) {
          return
        }
      }
    }
  }

  const arc = asArc(disposer.track(curve.tryGetArc()))
  if (arc !== undefined && arc.isValid) {
    const arcShape = arcShapeOf(context, arc)
    if (arcShape !== undefined && typedShapeExactForCurve(context, curve, arcShape, disposer)) {
      if (pushTypedCurve(context, arcShape, layerId, style, description)) return
    }
  }

  // 3) 能精确表示为折线的 NURBS（degree 1）按折线导入，几何不近似。
  const polyline = asPolyline(disposer.track(curve.tryGetPolyline()))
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
    const polylineShape = polylineCurveShape(
      coordinates,
      curve.isClosed === true,
    )
    if (
      polylineShape !== undefined &&
      pushTypedCurve(
        context,
        withCurveDomain(polylineShape, curve),
        layerId,
        style,
        description,
      )
    ) {
      return
    }
    pushPolyline(context, coordinates, curve.isClosed === true, layerId, style, description)
    return
  }

  // 3.5) rhino3dm 写出的 AddArc/AddCircle 在 JS 侧是 NurbsCurve，但底层
  //      ON_NurbsCurve 仍可精确还原成 Arc/Circle。优先用 rhino3dm 的
  //      tryGetArc（与 C++/Python 后端同一判据），避免把弧降级成 NURBS。
  const tryGetArc = (curve as unknown as { tryGetArc?: () => unknown }).tryGetArc
  if (typeof tryGetArc === 'function') {
    const arcTuple = tryGetArc.call(curve)
    if (Array.isArray(arcTuple) && arcTuple[0] === true && arcTuple[1] !== undefined) {
      const shape = arcShapeOf(context, arcTuple[1] as Arc)
      if (shape !== undefined && pushTypedCurve(context, shape, layerId, style, description)) {
        return
      }
    }
  }

  // 3.6) 几何兜底：rhino3dm.js tryGetArc 对部分文件失效时，用采样点验证圆弧。
  const sampledArc = arcShapeFromNurbsSamples(context, curve, description)
  if (sampledArc !== undefined && pushTypedCurve(context, sampledArc, layerId, style, description)) {
    return
  }

  // 4) 自由 NURBS：能在容差内被分类器精确识别成规范 typed 形的，落成类型化
  //    曲线（3dm 导入保型）；否则极点/权/节点原样保存为 nurbs-curve。
  const shape = readNurbsShape(curve, context.metersPerUnit, context.tolerance, disposer)
  if (shape !== undefined) {
    const typed = classifyNurbsCurve(shape, context.tolerance)
    if (typed !== undefined && typed.kind !== 'nurbs-curve') {
      const candidate = curveShapeToNurbs(typed)
      if (
        candidate !== undefined &&
        nurbsShapesEquivalent(candidate, shape, context.tolerance)
      ) {
        if (
          pushTypedCurve(
            context,
            withCurveDomain(typed, curve),
            layerId,
            style,
            description,
          )
        ) {
          return
        }
      }
    }
    if (pushNurbsCurve(context, shape, layerId, style, description)) return
  }

  // 5) 确实无法精确表示：采样兜底 + 明确告警（不静默丢对象）。
  pushApproximateNurbs(context, curve, layerId, style, description)
}

/**
 * 导入一条曲线并返回新对象 id；没落成 `nurbs-curve` 时返回 undefined。
 *
 * `importGeometry` 对曲线只 push 一个对象，这里用前后长度差取回它——避免把
 * `importNurbsCurve`/`pushNurbsCurve` 的返回值一路改成 id（现有调用方都只关心
 * “是否导入成功”）。新增对象若不是曲线，说明 profile 走了别的分支（不该发生），
 * 返回 undefined 让调用方跳过而不是伪造引用。
 */
function importCurveObject(
  context: ImportContext,
  geometry: GeometryBase,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  disposer: EmbindDisposer,
): GeoObjectId | undefined {
  const before = context.objects.length
  importGeometry(context, geometry, layerId, style, description, disposer)
  const created = context.objects[before]
  if (created === undefined) return undefined
  const kind = created.kind
  return (
    kind === 'line' ||
    kind === 'arc' ||
    kind === 'ellipse' ||
    kind === 'polyline' ||
    kind === 'polycurve' ||
    kind === 'nurbs-curve'
  )
    ? created.id
    : undefined
}

/**
 * 3dm `Extrusion` → 轮廓曲线对象 + 文档 `extrude-surface`。
 *
 * 映射口径（与 sidecar 路径一致）：
 *  - profile 取外层 index 0，转成 NURBS 后走**同一条曲线导入链**
 *    （`importNurbsCurve` 的圆/弧/折线/自由 NURBS 分类），不另写一套；
 *  - `vector = pathEnd - pathStart`，两端点先换算成米；
 *  - 轮廓不闭合：文档 `extrude-surface` 拒绝开放 profile，整条跳过并计数——
 *    不先落一条孤立轮廓曲线再丢掉；
 *  - 封盖（`isCappedAtTop/Bottom`）与内层洞没有文档语义：曲面照建，计数后
 *    在文件结尾聚合告警，不静默丢信息。
 */
function importExtrusion(
  context: ImportContext,
  extrusion: Extrusion,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  disposer: EmbindDisposer,
): void {
  const profileCount = extrusion.profileCount
  if (!Number.isInteger(profileCount) || profileCount < 1) {
    context.warnings.push(`${description} 是 Extrusion 但没有轮廓曲线，已跳过`)
    return
  }
  let rawProfile: Curve | null = null
  try {
    rawProfile = disposer.track(extrusion.profile3d(0, 0))
  } catch (error) {
    context.warnings.push(`${description} 的轮廓读取失败（${messageOf(error)}），已跳过`)
    return
  }
  if (rawProfile === null || rawProfile === undefined) {
    context.warnings.push(`${description} 的轮廓曲线为空，已跳过`)
    return
  }
  // isClosed 是 OpenNURBS 对闭合曲线的权威判据（首尾重合/周期都算）；
  // 不用“首尾点距离”猜——wasm 的容差口径与 OpenNURBS 不完全相同。
  if (rawProfile.isClosed !== true) {
    context.extrusionStats.open += 1
    return
  }

  let profileCurve: GeometryBase = rawProfile
  try {
    const nurbs = disposer.track(rawProfile.toNurbsCurve())
    if (nurbs !== null && nurbs !== undefined) profileCurve = nurbs
  } catch {
    // 转 NURBS 失败时退回原曲线：importGeometry 仍能处理 Polyline/Arc/Nurbs。
  }

  const start = scaledPoint(context, extrusion.pathStart)
  const end = scaledPoint(context, extrusion.pathEnd)
  if (start === undefined || end === undefined) {
    context.warnings.push(`${description} 的拉伸路径端点不是有限数，已跳过`)
    return
  }
  const vector = subtractVec(end, start)
  if (!(Math.hypot(vector[0], vector[1], vector[2]) > context.tolerance)) {
    context.warnings.push(`${description} 的拉伸向量长度不大于文档容差，已跳过`)
    return
  }

  const profileId = importCurveObject(
    context,
    profileCurve,
    layerId,
    undefined,
    `${description} 的轮廓曲线`,
    disposer,
  )
  if (profileId === undefined) return

  const id = nextObjectId(context, 'extrude-surface')
  const base = {
    kind: 'extrude-surface' as const,
    id,
    layerId,
    profile: profileId,
    vector,
  }
  context.objects.push(style === undefined ? base : { ...base, style })
  if (extrusion.isCappedAtTop === true || extrusion.isCappedAtBottom === true) {
    context.extrusionStats.capped += 1
  }
  if (profileCount > 1) context.extrusionStats.holes += 1
}

function readMeshNormals(
  mesh: Mesh,
  vertexCount: number,
  disposer: EmbindDisposer,
): Float32Array | undefined {
  const normals = disposer.track(mesh.normals())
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
  disposer: EmbindDisposer,
): void {
  const vertices = disposer.track(mesh.vertices())
  const faces = disposer.track(mesh.faces())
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
  const normals = readMeshNormals(mesh, vertexCount, disposer)
  const encoded = encodeMesh(positions, Uint32Array.from(indices), normals)
  const id = nextObjectId(context, 'mesh')
  context.objects.push(
    style === undefined
      ? { kind: 'mesh', id, layerId, ...encoded }
      : { kind: 'mesh', id, layerId, ...encoded, style },
  )
}

/** ArcCurve 的弧参数 → 文档 arc shape（中心/法向/半径/起止角）。 */
function arcShapeOf(context: ImportContext, arc: Arc): GeoCurveShape | undefined {
  const center = scaledPoint(context, arc.center)
  const plane = arc.plane as unknown as { zAxis?: number[] }
  const rawNormal = toVec3(plane.zAxis)
  const start = scaledPoint(context, arc.startPoint)
  const end = scaledPoint(context, arc.endPoint)
  if (center === undefined || rawNormal === undefined || start === undefined || end === undefined) {
    return undefined
  }
  const normal = normalizeVec(rawNormal)
  if (normal === undefined) return undefined
  const radius = arc.radius * context.metersPerUnit
  if (!(radius > context.tolerance)) return undefined
  const basis = planeBasis(normal)
  const startVector = subtractVec(start, center)
  const endVector = subtractVec(end, center)
  const rawStart = Math.atan2(dotVec(startVector, basis.v), dotVec(startVector, basis.u))
  const rawEnd = Math.atan2(dotVec(endVector, basis.v), dotVec(endVector, basis.u))
  const startAngle = normalizeAngle(rawStart)
  const sweep = ((rawEnd - rawStart) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
  const endAngle = startAngle + (sweep === 0 ? Math.PI * 2 : sweep)
  return arcCurveShape(center, normal, radius, startAngle, endAngle)
}

/**
 * NURBS 弧的几何兜底识别：rhino3dm.js 的 tryGetArc 对部分文件返回 false，
 * 但曲线本身仍是精确有理圆弧。取首/中/末三点求外接圆，再用采样点验证
 * （半径/平面/整周），全部在文档容差内才返回 arc，否则 undefined。
 *
 * 只用于导入识别，不改变任何几何；验证失败时调用方仍回退 NURBS。
 */
function arcShapeFromNurbsSamples(
  context: ImportContext,
  curve: Curve,
  description: string,
): GeoCurveShape | undefined {
  const pointAt = (curve as unknown as { pointAt?: (t: number) => unknown }).pointAt
  const domain = (curve as unknown as { domain?: [number, number] }).domain
  if (typeof pointAt !== 'function' || !Array.isArray(domain) || domain.length < 2) return undefined
  const [t0, t1] = domain
  if (!(t1 > t0)) return undefined
  const raw = (t: number) => {
    const value = pointAt.call(curve, t)
    return value === undefined ? undefined : scaledPoint(context, value as never)
  }
  const closed = (curve as unknown as { isClosed?: boolean }).isClosed === true
  const start = raw(t0)
  // 闭合圆的首末点重合，三点外接圆会退化；改用 1/4、1/2 两个内部点。
  const middle = closed ? raw(t0 + (t1 - t0) / 4) : raw((t0 + t1) / 2)
  const end = closed ? raw(t0 + (t1 - t0) / 2) : raw(t1)
  if (start === undefined || middle === undefined || end === undefined) return undefined
  const ab = subtractVec(middle, start)
  const ac = subtractVec(end, start)
  const normalRaw = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ] as Vec3
  const normalLength = Math.hypot(normalRaw[0], normalRaw[1], normalRaw[2])
  if (!(normalLength > context.tolerance)) return undefined
  const ab2 = dotVec(ab, ab)
  const ac2 = dotVec(ac, ac)
  // 外心：solve d·ab=|ab|²/2, d·ac=|ac|²/2（d=center−start）。
  const denominator = 2 * normalLength * normalLength
  const left: Vec3 = [
    normalRaw[1] * ab[2] - normalRaw[2] * ab[1],
    normalRaw[2] * ab[0] - normalRaw[0] * ab[2],
    normalRaw[0] * ab[1] - normalRaw[1] * ab[0],
  ]
  const right: Vec3 = [
    ac[1] * normalRaw[2] - ac[2] * normalRaw[1],
    ac[2] * normalRaw[0] - ac[0] * normalRaw[2],
    ac[0] * normalRaw[1] - ac[1] * normalRaw[0],
  ]
  const offset: Vec3 = [
    (left[0] * ac2 + right[0] * ab2) / denominator,
    (left[1] * ac2 + right[1] * ab2) / denominator,
    (left[2] * ac2 + right[2] * ab2) / denominator,
  ]
  const center: Vec3 = [start[0] + offset[0], start[1] + offset[1], start[2] + offset[2]]
  const radius = Math.hypot(offset[0], offset[1], offset[2])
  if (!(radius > context.tolerance)) return undefined
  const normal = normalizeVec(normalRaw)
  if (normal === undefined) return undefined
  // 采样验证：9 个点都必须落在同一圆上，且共面。
  const tolerance = Math.max(context.tolerance, radius * 1e-7)
  for (let step = 0; step <= 8; step += 1) {
    const point = raw(t0 + ((t1 - t0) * step) / 8)
    if (point === undefined) return undefined
    const radial = subtractVec(point, center)
    if (Math.abs(Math.hypot(radial[0], radial[1], radial[2]) - radius) > tolerance) return undefined
    if (Math.abs(dotVec(radial, normal)) > tolerance) return undefined
  }
  const basis = planeBasis(normal)
  const angleOf = (point: Vec3) => {
    const radial = subtractVec(point, center)
    return Math.atan2(dotVec(radial, basis.v), dotVec(radial, basis.u))
  }
  const startAngle = normalizeAngle(angleOf(start))
  const sweepRaw = ((angleOf(end) - angleOf(start)) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
  const sweep = closed ? Math.PI * 2 : sweepRaw === 0 ? Math.PI * 2 : sweepRaw
  return arcCurveShape(center, normal, radius, startAngle, startAngle + sweep)
}

/**
 * PolyCurve 的单段 → 文档 typed shape（不写对象）。
 *
 * 与 `importNurbsCurve` 同一套识别顺序，但不 push：PolyCurve 要先把所有段
 * 转成 shape，整条成功后才作为一条 `polycurve` 落盘（段保留各自类型）。
 */
function polycurveSegmentShape(
  context: ImportContext,
  curve: GeometryBase,
  description: string,
  disposer: EmbindDisposer,
): GeoCurveShape | undefined {
  if (curve instanceof rhino.LineCurve) {
    const start = scaledPoint(context, curve.line.from)
    const end = scaledPoint(context, curve.line.to)
    return start === undefined || end === undefined ? undefined : lineCurveShape(start, end)
  }
  if (curve instanceof rhino.PolylineCurve) {
    const coordinates: Vec3[] = []
    for (let index = 0; index < curve.pointCount; index += 1) {
      const point = scaledPoint(context, curve.point(index))
      if (point === undefined) return undefined
      coordinates.push(point)
    }
    return polylineCurveShape(coordinates, curve.isClosed === true)
  }
  if (curve instanceof rhino.ArcCurve) {
    const arc = disposer.track(curve.arc())
    if (!arc.isValid) return undefined
    if (curve.isCompleteCircle === true) {
      const center = scaledPoint(context, arc.center)
      const plane = arc.plane as unknown as { zAxis?: number[] }
      const normal = toVec3(plane.zAxis)
      const radius = arc.radius * context.metersPerUnit
      if (center === undefined || normal === undefined) return undefined
      return arcCurveShape(center, normal, radius, 0, Math.PI * 2)
    }
    return arcShapeOf(context, arc)
  }
  if (curve instanceof rhino.NurbsCurve) {
    const conic = readConicNurbs(curve, disposer)
    if (conic !== undefined) {
      return conic.isCircle
        ? arcCurveShape(conic.center, conic.normal, conic.majorRadius, 0, Math.PI * 2)
        : ellipseCurveShape(
            conic.center,
            conic.normal,
            xAxisFromRotation(conic.normal, conic.rotation) ?? conic.normal,
            conic.majorRadius,
            conic.minorRadius,
            0,
            Math.PI * 2,
          )
    }
    const circle = asCircle(disposer.track(curve.tryGetCircle()))
    if (circle !== undefined && circle.isValid) {
      const center = scaledPoint(context, circle.center)
      const normal = toVec3(circle.normal)
      const radius = circle.radius * context.metersPerUnit
      if (center !== undefined && normal !== undefined) {
        return arcCurveShape(center, normal, radius, 0, Math.PI * 2)
      }
    }
    const arc = asArc(disposer.track(curve.tryGetArc()))
    if (arc !== undefined && arc.isValid) {
      const shape = arcShapeOf(context, arc)
      if (shape !== undefined) return shape
    }
    const polyline = asPolyline(disposer.track(curve.tryGetPolyline()))
    if (polyline !== undefined && polyline.count >= 2) {
      const coordinates: Vec3[] = []
      for (let index = 0; index < polyline.count; index += 1) {
        const point = scaledPoint(context, polyline.get(index))
        if (point === undefined) return undefined
        coordinates.push(point)
      }
      return polylineCurveShape(coordinates, curve.isClosed === true)
    }
    const shape = readNurbsShape(curve, context.metersPerUnit, context.tolerance, disposer)
    if (shape !== undefined) {
      return classifyNurbsCurve(shape, context.tolerance) ?? shape
    }
  }
  return undefined
}

/** 3dm PolyCurve → 文档一条 `polycurve`（段保留 line/arc/ellipse/polyline/NURBS）。 */
function importPolyCurve(
  context: ImportContext,
  curve: Curve & { explode?: () => Curve[]; isClosed?: boolean },
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  disposer: EmbindDisposer,
): void {
  let explode = typeof curve.explode === 'function' ? curve.explode() : []
  if (explode.length === 0) {
    context.warnings.push(`${description} 是 PolyCurve 但没有段，已跳过`)
    return
  }
  // 嵌套 PolyCurve（3dm 允许）：先摊平，文档 polycurve 不允许嵌套。
  const flat: Curve[] = []
  for (const segment of explode) {
    if (segment instanceof rhino.PolyCurve && typeof segment.explode === 'function') {
      const nested = disposer.track(segment)
      const nestedSegments = nested === undefined ? [] : nested.explode()
      flat.push(...nestedSegments)
    } else {
      flat.push(segment)
    }
  }
  const segments: GeoCurveShape[] = []
  for (let index = 0; index < flat.length; index += 1) {
    const segment = flat[index]
    if (segment === undefined) continue
    const shape = polycurveSegmentShape(
      context,
      segment,
      `${description} 的第 ${index + 1} 段`,
      disposer,
    )
    if (shape === undefined || shape.kind === 'polycurve') {
      context.warnings.push(
        `${description} 的第 ${index + 1} 段无法精确导入，整条 polycurve 已跳过`,
      )
      return
    }
    segments.push(shape)
  }
  const closed = curve.isClosed === true
  const shape: GeoCurveShape = {
    kind: 'polycurve',
    segments,
    continuity: 'g0',
    closed,
  }
  pushTypedCurve(context, shape, layerId, style, description)
}

function importGeometry(
  context: ImportContext,
  geometry: GeometryBase,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  description: string,
  disposer: EmbindDisposer,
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
    pushLine(context, start, end, layerId, style, description)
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
    const arc = disposer.track(geometry.arc())
    if (!arc.isValid) {
      context.warnings.push(`${description} 的弧参数无效，已跳过`)
      return
    }
    if (geometry.isCompleteCircle === true) {
      const center = scaledPoint(context, arc.center)
      const plane = arc.plane as unknown as { zAxis?: number[] }
      const normal = toVec3(plane.zAxis)
      const radius = arc.radius * context.metersPerUnit
      if (center === undefined || normal === undefined) {
        context.warnings.push(`${description} 是整圆但中心/法向无法读取，已跳过`)
        return
      }
      pushTypedCurve(
        context,
        arcCurveShape(center, normal, radius, 0, Math.PI * 2),
        layerId,
        style,
        description,
      )
      return
    }
    pushRhinoArc(context, arc, layerId, style, description)
    return
  }
  if (geometry instanceof rhino.PolyCurve) {
    importPolyCurve(context, geometry, layerId, style, description, disposer)
    return
  }
  if (geometry instanceof rhino.NurbsCurve) {
    importNurbsCurve(context, geometry, layerId, style, description, disposer)
    return
  }
  if (geometry instanceof rhino.Mesh) {
    importMesh(context, geometry, layerId, style, description, disposer)
    return
  }
  if (geometry instanceof rhino.Extrusion) {
    importExtrusion(context, geometry, layerId, style, description, disposer)
    return
  }
  const typeName = geometry.constructor.name
  context.warnings.push(`${description} 的类型 ${typeName} 暂不支持导入 3dm，已跳过`)
}


/* ─────────────────── 块定义 / 块实例（P251/B3） ───────────────────
 *
 * 3dm 的 InstanceDefinition / InstanceReference 与 BiO 的
 * block-definition / block-instance 是同构的：定义里存局部几何，实例引用定义
 * 名 + 4×4 变换。映射规则：
 *
 *  - 3dm InstanceDefinition → BiO block-definition，局部几何逐个导入；定义内
 *    的嵌套 InstanceReference → BiO 定义内部的 block-instance（局部 id）；
 *  - 3dm 顶层 InstanceReference → BiO block-instance；
 *  - BiO 变换只表达“平移 + 绕世界 Z 旋转 + 三轴缩放”，3dm 矩阵若是剪切/绕
 *    任意轴旋转/镜像，**明确告警并跳过该实例**，不伪造近似变换；
 *  - 没有可导入几何、或引用了未成功导入定义的块定义整体跳过，并告警引用它的
 *    实例——不留下悬空 definitionId。
 */

/** 3dm 实例定义读取结果（导入过程中的中间态）。 */
interface ImportedDefinition {
  readonly index: number
  readonly guid: string
  definitionId: GeoObjectId
  name: string
  readonly objectIds: readonly string[]
  objects: GeoObjectDef[]
  layerId: GeoLayerId
  userStrings?: Readonly<Record<string, string>>
  failed: boolean
}

interface ImportedBlocks {
  readonly definitions: GeoBlockDefinitionDef[]
  /** 仅包含成功导入的定义：顶层实例只能引用这些。 */
  readonly definitionIdByGuid: ReadonlyMap<string, GeoObjectId>
  readonly failedDefinitionIds: ReadonlySet<GeoObjectId>
}

const BLOCK_NAME_MAX_LENGTH = 64

/** 变换分解容差：相对量，避免大坐标/大缩放下的浮点噪声误判为“不支持”。 */
const XFORM_EPSILON = 1e-6

/** 归一化角度到 (-π, π]，用于比较“两个旋转是否等价”。 */
function normalizeAngle(value: number): number {
  const twoPi = Math.PI * 2
  let angle = value % twoPi
  if (angle > Math.PI) angle -= twoPi
  if (angle <= -Math.PI) angle += twoPi
  return angle
}

/** 块名清洗：1–64 字符、无控制字符、文档内不区分大小写唯一（与 BiO 校验同口径）。 */
function sanitizeBlockName(
  rawName: string,
  index: number,
  used: Set<string>,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `块 ${index + 1}`
    warnings.push(`块定义 ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > BLOCK_NAME_MAX_LENGTH) {
    name = name.slice(0, BLOCK_NAME_MAX_LENGTH)
    warnings.push(`块定义 ${index + 1} 名称超过 ${BLOCK_NAME_MAX_LENGTH} 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, BLOCK_NAME_MAX_LENGTH - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`块定义 ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/**
 * 3dm 4×4 矩阵 → BiO 的 `{insert, rotation?, scale?}`；不是相似变换时返回
 * undefined（调用方负责写 warning）。
 *
 * BiO 的可表达矩阵（行优先）：
 * ```
 * sx·cosθ  -sy·sinθ  0  tx
 * sx·sinθ   sy·cosθ  0  ty
 *       0         0  sz  tz
 *       0         0   0   1
 * ```
 * 因此 m02/m12/m20/m21 必须为 0、底行为 [0,0,0,1]，两个旋转角必须一致。
 */
function decomposeInstanceTransform(
  xform: Transform,
  metersPerUnit: number,
): { insert: Vec3; rotation?: number; scale?: Vec3 } | undefined {
  const matrix = xform.toFloatArray(true)
  if (!Array.isArray(matrix) || matrix.length !== 16) return undefined
  if (!matrix.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return undefined
  }
  const [m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33] =
    matrix as [
      number, number, number, number,
      number, number, number, number,
      number, number, number, number,
      number, number, number, number,
    ]
  const maxEntry = Math.max(...matrix.map((value) => Math.abs(value)))
  const tolerance = Math.max(1, maxEntry) * XFORM_EPSILON
  const nearZero = (value: number): boolean => Math.abs(value) <= tolerance
  if (!nearZero(m30) || !nearZero(m31) || !nearZero(m32) || Math.abs(m33 - 1) > tolerance) {
    return undefined
  }
  if (!nearZero(m02) || !nearZero(m12) || !nearZero(m20) || !nearZero(m21)) {
    return undefined
  }
  const sx = Math.hypot(m00, m10)
  const sy = Math.hypot(m01, m11)
  const sz = m22
  if (!(sx > XFORM_EPSILON) || !(sy > XFORM_EPSILON) || !(sz > XFORM_EPSILON)) {
    return undefined
  }
  const rotationFromX = Math.atan2(m10, m00)
  const rotationFromY = Math.atan2(-m01, m11)
  if (Math.abs(normalizeAngle(rotationFromX - rotationFromY)) > XFORM_EPSILON) {
    return undefined
  }
  const cos = Math.cos(rotationFromX)
  const sin = Math.sin(rotationFromX)
  // 逐分量重建：剪切/镜像/绕 X/Y 轴旋转会在这里露馅。
  const expected = [
    sx * cos, -sy * sin, 0,
    sx * sin, sy * cos, 0,
    0, 0, sz,
  ] as const
  const actual = [m00, m01, m02, m10, m11, m12, m20, m21, m22] as const
  for (let index = 0; index < expected.length; index += 1) {
    if (Math.abs((expected[index] ?? 0) - (actual[index] ?? 0)) > tolerance) return undefined
  }
  const scale: Vec3 = [sx, sy, sz]
  const result: { insert: Vec3; rotation?: number; scale?: Vec3 } = {
    insert: [m03 * metersPerUnit, m13 * metersPerUnit, m23 * metersPerUnit],
  }
  const rotation = normalizeAngle(rotationFromX)
  if (Math.abs(rotation) > 1e-12) result.rotation = rotation
  const uniformScale = Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9 || Math.abs(sz - 1) > 1e-9
  if (uniformScale) result.scale = scale
  return result
}

/** 定义局部几何的导入上下文：警告/单位/图层共享，计数器与对象数组独立。 */
function childImportContext(parent: ImportContext): ImportContext {
  return {
    warnings: parent.warnings,
    metersPerUnit: parent.metersPerUnit,
    tolerance: parent.tolerance,
    layerIds: parent.layerIds,
    defaultLayerId: parent.defaultLayerId,
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: parent.counters.layer,
    },
    objects: [],
    // 块定义内的 Extrusion 与顶层共用一份统计：告警按整份文件汇总。
    extrusionStats: parent.extrusionStats,
    // 块内对象是局部 id，不参与文档级组映射。
    objectIdByGuid: new Map(),
  }
}

/**
 * 3dm InstanceReference → BiO block-instance（局部或顶层，取决于 context）。
 *
 * `definitionIdByGuid` 必须已包含目标定义；目标不存在/变换不可表达时告警跳过。
 */
function importInstanceReference(
  context: ImportContext,
  reference: InstanceReference,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  definitionIdByGuid: ReadonlyMap<string, GeoObjectId>,
  description: string,
  disposer: EmbindDisposer,
): void {
  const definitionId = definitionIdByGuid.get(reference.parentIdefId)
  if (definitionId === undefined) {
    context.warnings.push(
      `${description} 引用的实例定义 ${reference.parentIdefId} 不在本次导入中，已跳过该实例`,
    )
    return
  }
  const transform = decomposeInstanceTransform(
    disposer.track(reference.xform),
    context.metersPerUnit,
  )
  if (transform === undefined) {
    context.warnings.push(
      `${description} 的变换不是“平移 + 绕 Z 旋转 + 三轴缩放”（可能是剪切/绕任意轴旋转/镜像），` +
        'BiO 文档无法精确表达，已跳过该实例',
    )
    return
  }
  const id = nextObjectId(context, 'block-instance')
  const base: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id,
    layerId,
    definitionId,
    insert: transform.insert,
  }
  if (transform.rotation !== undefined) base.rotation = transform.rotation
  if (transform.scale !== undefined) base.scale = transform.scale
  context.objects.push(
    style === undefined ? base : { ...base, style },
  )
}

/** 读 3dm 实例定义表：返回原始记录（几何在第二阶段导入）。 */
function readDefinitionRecords(
  file: File3dm,
  warnings: string[],
  disposer: EmbindDisposer,
): ImportedDefinition[] {
  const table = disposer.track(file.instanceDefinitions())
  const records: ImportedDefinition[] = []
  const usedNames = new Set<string>()
  for (let index = 0; index < table.count; index += 1) {
    let definition: InstanceDefinition
    try {
      definition = disposer.track(table.get(index))
    } catch (error) {
      warnings.push(`第 ${index + 1} 个块定义读取失败（${messageOf(error)}），已跳过`)
      continue
    }
    const guid = typeof definition.id === 'string' ? definition.id : ''
    if (guid === '') {
      warnings.push(`第 ${index + 1} 个块定义没有 guid，已跳过`)
      continue
    }
    let objectIds: string[] = []
    try {
      const raw = definition.getObjectIds()
      if (Array.isArray(raw)) {
        objectIds = raw.filter((id): id is string => typeof id === 'string' && id !== '')
      }
    } catch (error) {
      warnings.push(`块定义「${definition.name}」的对象 id 读取失败（${messageOf(error)}）`)
    }
    const rawName = typeof definition.name === 'string' ? definition.name : ''
    const userStrings = readAttributesUserStrings(
      definition as unknown as { getUserStrings?: () => unknown },
    )
    records.push({
      index,
      guid,
      // 真实 id 在 importBlocks 里按共享 block 计数器分配（见下）。
      definitionId: '',
      name: sanitizeBlockName(rawName, index, usedNames, warnings),
      objectIds,
      objects: [],
      layerId: '',
      ...(userStrings !== undefined ? { userStrings } : {}),
      failed: false,
    })
  }
  return records
}

/**
 * 把读到的实例定义转换成 BiO 块定义。
 *
 * 不做“边导入边引用”：顶层实例只能引用最终成功的定义。失败定义先标记为
 * failed，再迭代标记“引用了失败定义”的定义（嵌套传递），保证文档里没有
 * 悬空 definitionId。
 */
function importBlocks(
  file: File3dm,
  context: ImportContext,
  warnings: string[],
  disposer: EmbindDisposer,
): ImportedBlocks {
  const records = readDefinitionRecords(file, warnings, disposer)
  const objectTable = disposer.track(file.objects())
  const definitionIdByGuid = new Map<string, GeoObjectId>()
  for (const record of records) {
    // 定义占用 block 计数器；成功与否都不回收编号（与删除不回收同口径）。
    record.definitionId = nextObjectId(context, 'block-definition')
    definitionIdByGuid.set(record.guid, record.definitionId)
  }

  for (const record of records) {
    const child = childImportContext(context)
    const description = `块定义「${record.name}」（${record.guid}）`
    for (const objectId of record.objectIds) {
      const found = disposer.track(objectTable.findId(objectId))
      if (found === undefined) {
        warnings.push(`${description} 引用的局部对象 ${objectId} 不在对象表中，已跳过`)
        continue
      }
      let geometry: GeometryBase | null = null
      let attributes: ObjectAttributes
      try {
        geometry = disposer.track(found.geometry())
        attributes = disposer.track(found.attributes())
      } catch (error) {
        warnings.push(`${description} 的局部对象 ${objectId} 读取失败（${messageOf(error)}），已跳过`)
        continue
      }
      if (geometry === null || geometry === undefined) {
        warnings.push(`${description} 的局部对象 ${objectId} 没有几何数据，已跳过`)
        continue
      }
      const layerId = layerFor(child, attributes.layerIndex)
      const style = readStyle(attributes)
      const previousLength = child.objects.length
      if (geometry instanceof rhino.InstanceReference) {
        importInstanceReference(
          child,
          geometry,
          layerId,
          style,
          definitionIdByGuid,
          `${description} 的嵌套实例 ${objectId}`,
          disposer,
        )
        attachObjectMeta(child, previousLength, attributes)
        continue
      }
      importGeometry(
        child,
        geometry,
        layerId,
        style,
        `${description} 的局部对象 ${objectId}`,
        disposer,
      )
      attachObjectMeta(child, previousLength, attributes)
    }
    record.objects = child.objects
    const firstLayer = child.objects[0]?.layerId
    record.layerId = firstLayer ?? context.defaultLayerId
    if (child.objects.length === 0) {
      record.failed = true
      warnings.push(`${description} 没有可导入的局部几何，已跳过该块定义`)
    }
  }

  // 引用了失败定义的嵌套定义也失败（迭代到不动点）；这时会连带跳过引用它的实例。
  let changed = true
  while (changed) {
    changed = false
    const validIds = new Set(
      records.filter((record) => !record.failed).map((record) => record.definitionId),
    )
    for (const record of records) {
      if (record.failed) continue
      const missing = record.objects.some(
        (inner) => inner.kind === 'block-instance' && !validIds.has(inner.definitionId),
      )
      if (missing) {
        record.failed = true
        changed = true
        warnings.push(
          `${`块定义「${record.name}」（${record.guid}）`} 引用了未能导入的嵌套定义，已跳过该块定义`,
        )
      }
    }
  }

  const definitions: GeoBlockDefinitionDef[] = []
  const validIdByGuid = new Map<string, GeoObjectId>()
  const failedDefinitionIds = new Set<GeoObjectId>()
  for (const record of records) {
    if (record.failed) {
      failedDefinitionIds.add(record.definitionId)
      continue
    }
    definitions.push({
      kind: 'block-definition',
      id: record.definitionId,
      layerId: record.layerId,
      name: record.name,
      objects: record.objects,
      ...(record.userStrings !== undefined ? { userStrings: record.userStrings } : {}),
    })
    validIdByGuid.set(record.guid, record.definitionId)
  }
  return { definitions, definitionIdByGuid: validIdByGuid, failedDefinitionIds }
}

/** 读取一个 3dm 字节串并转成 ArchDocument v2。 */
export function import3dm(bytes: Uint8Array): Import3dmResult {
  if (!(bytes instanceof Uint8Array)) {
    throw new Bio3dmError('bio-3dm-invalid', '3dm 输入不是 Uint8Array')
  }
  // P354：负/非整数 byteLength 只可能来自被伪造的 TypedArray（P322 在 glTF 已
  // 遇到同类问题：`subarray(0, -1)` 会从尾部倒数）。解析前拒绝，不交给 wasm。
  let byteLength: number
  try {
    byteLength = bytes.byteLength
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `无法读取 3dm 输入长度：${messageOf(error)}`)
  }
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new Bio3dmError(
      'bio-3dm-invalid',
      `3dm 输入的 byteLength 必须是非负整数，实际 ${String(byteLength)}`,
    )
  }
  if (byteLength === 0) {
    throw new Bio3dmError('bio-3dm-invalid', '3dm 输入为空')
  }
  if (byteLength > BIO_3DM_MAX_IMPORT_BYTES) {
    throw new Bio3dmError(
      'bio-3dm-invalid',
      `3dm 文件 ${byteLength} B 超过导入上限 ${BIO_3DM_MAX_IMPORT_BYTES} B（64 MiB）；` +
        '请先精简模型或分块导出/导入',
    )
  }
  const disposer = new EmbindDisposer()
  try {
    return importBytes(bytes, disposer)
  } finally {
    // 成功/失败/半途异常都要释放 wasm 堆上的句柄。
    disposer.dispose()
  }
}

function importBytes(bytes: Uint8Array, disposer: EmbindDisposer): Import3dmResult {
  let file: File3dm | null = null
  try {
    file = disposer.track(rhino.File3dm.fromByteArray(bytes))
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `解析 3dm 失败：${messageOf(error)}`)
  }
  if (file === null || file === undefined) {
    throw new Bio3dmError('bio-3dm-invalid', '不是有效的 3dm 文件（rhino3dm 无法解析这段字节）')
  }

  const warnings: string[] = []
  const unit = unitScaleOf(rhino, disposer.track(file.settings()).modelUnitSystem)
  if (!unit.recognized) {
    warnings.push('无法识别 3dm 模型单位，按米处理（坐标未换算）')
  } else if (!unit.isMeter) {
    warnings.push(`3dm 模型单位为 ${unit.label}，已把坐标换算为米（ArchDocument 只支持 m）`)
  }

  const importedLayers = importLayers(file, warnings, disposer)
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
      // 块定义/顶层实例共用 block 计数器（P237/B1 口径）；导入时按遇到顺序分配。
      block: 0,
      layer: importedLayers.layers.length,
    },
    objects: [],
    extrusionStats: { open: 0, capped: 0, holes: 0 },
    objectIdByGuid: new Map(),
  }

  // 块定义先导入：顶层实例要引用它们，嵌套定义也要按 3dm 里的 guid 建映射。
  const blocks = importBlocks(file, context, warnings, disposer)

  const table = disposer.track(file.objects())
  interface ReadObject {
    readonly index: number
    readonly description: string
    readonly geometry: GeometryBase
    readonly attributes: ObjectAttributes
  }
  const readObjects: ReadObject[] = []
  for (let index = 0; index < table.count; index += 1) {
    const description = `第 ${index + 1} 个对象`
    const object = disposer.track(table.get(index))
    let geometry: GeometryBase | null = null
    let attributes: ObjectAttributes
    try {
      geometry = disposer.track(object.geometry())
      attributes = disposer.track(object.attributes())
    } catch (error) {
      warnings.push(`${description} 读取失败（${messageOf(error)}），已跳过`)
      continue
    }
    if (geometry === null || geometry === undefined) {
      warnings.push(`${description} 没有几何数据，已跳过`)
      continue
    }
    // 实例定义内部的几何已经由 importBlocks 处理：对象表里会同时列出它们
    // （isInstanceDefinitionObject = true），不能在顶层再导入一遍。
    if (attributes.isInstanceDefinitionObject === true) continue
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
    const before = context.objects.length
    context.objects.push(
      style === undefined
        ? { kind: 'point', id, layerId, point: position }
        : { kind: 'point', id, layerId, point: position, style },
    )
    attachObjectMeta(context, before, record.attributes)
  }
  for (const record of readObjects) {
    if (record.geometry instanceof rhino.Point) continue
    const layerId = layerFor(context, record.attributes.layerIndex)
    const style = readStyle(record.attributes)
    const before = context.objects.length
    if (record.geometry instanceof rhino.InstanceReference) {
      importInstanceReference(
        context,
        record.geometry,
        layerId,
        style,
        blocks.definitionIdByGuid,
        record.description,
        disposer,
      )
      attachObjectMeta(context, before, record.attributes)
      continue
    }
    importGeometry(context, record.geometry, layerId, style, record.description, disposer)
    attachObjectMeta(context, before, record.attributes)
  }

  // R5：组必须在顶层对象 id 映射完成后导入。
  const groups = importGroups(file, context, warnings, disposer)
  const documentUserStrings = importDocumentUserStrings(file, warnings, disposer)

  if (context.extrusionStats.open > 0) {
    warnings.push(
      `${context.extrusionStats.open} 个 Extrusion 的轮廓不闭合：文档 extrude-surface ` +
        '要求闭合轮廓，已跳过（不伪造拉伸面）',
    )
  }
  if (context.extrusionStats.capped > 0) {
    warnings.push(
      `${context.extrusionStats.capped} 个 Extrusion 的封盖未导入（文档 extrude-surface ` +
        '没有封盖语义；Brep 转换后支持）',
    )
  }
  if (context.extrusionStats.holes > 0) {
    warnings.push(
      `${context.extrusionStats.holes} 个 Extrusion 有内层轮廓（洞）：extrude-surface ` +
        '只有一个 profile，只导入了外层轮廓',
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
    // 定义先于模型空间对象：与 BiO 文档“定义只是库、实例才在模型空间”一致。
    objects: [...blocks.definitions, ...context.objects],
    ...(groups.length > 0 ? { groups } : {}),
    ...(documentUserStrings !== undefined ? { userStrings: documentUserStrings } : {}),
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
