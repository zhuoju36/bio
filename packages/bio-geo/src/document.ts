/**
 * 文档的构造、解析与克隆。解析只在**全量校验通过**后返回深拷贝：
 * 存储层和内核都依赖“拿到的文档一定合法”这个前提，因此这里不做静默修复。
 *
 * 版本策略（ADR-0061）：写出永远是 v6；`parseArchDocument` 打开 **v5** 时先做
 * 一次性迁移（`migrateArchDocumentV5ToV6`），v1–v4 仍不支持、直接报
 * `geo-version-unsupported`。迁移只做“旧 primitive 提示 → 类型化曲线”，不猜测：
 * 提示缺失/为 `spline`/与 NURBS 几何超差时保留 `nurbs-curve`。
 */

import { cloneBrep } from '@building-in-one/bio-geom'

import type {
  ArchDocument,
  GeoArcCurveShape,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoBrepDef,
  GeoCurveDef,
  GeoCurveShape,
  GeoExtrudeSurfaceDef,
  GeoJoinedSurfaceDef,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoLayerId,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoNurbsCurveShape,
  GeoNurbsSurfaceDef,
  GeoObjectDef,
  GeoOffsetCurveDef,
  GeoOffsetSurfaceDef,
  GeoParameterization,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPolyCurveShape,
  GeoPolySurfaceDef,
  GeoRevolveSurfaceDef,
  GeoSelectionSetDef,
  GeoShellSurfaceDef,
  GeoStyle,
  GeoSurfaceOptions,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimmedCurveDef,
  GeoTrimmedSurfaceDef,
  GeoUserDataEntry,
  GeoGroupDef,
  LayerDef,
  Vec3,
} from './types.ts'
import { ARCH_DOCUMENT_VERSION, isAnnotationKind, isBlockKind, isSurfaceKind } from './types.ts'
import { hasGeoErrors, validateArchDocument } from './validation.ts'
import type { GeoIssue } from './validation.ts'
import {
  arcCurveShape,
  curveShapeToNurbs,
  ellipseCurveShape,
  lineCurveShape,
  polylineCurveShape,
} from './curve-build.ts'
import {
  nurbsShapeMaxDeviation,
  nurbsShapesEquivalent,
} from './curve-access.ts'

/** 米制默认容差：1e-6 m = 1 μm，远小于建筑构件精度、又能躲开浮点噪声。 */
const DEFAULT_TOLERANCE = 1e-6

/** 默认图层的 id：空文档与“新建文档”共用，保证两条路径得到同一份最小合法文档。 */
const DEFAULT_LAYER_ID: GeoLayerId = 'ly-1'

function defaultLayer(): LayerDef {
  return { id: DEFAULT_LAYER_ID, name: '默认图层', visible: true, locked: false, order: 0 }
}

export function emptyArchDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: ARCH_DOCUMENT_VERSION,
    units: 'm',
    tolerance: DEFAULT_TOLERANCE,
    layers: [defaultLayer()],
    currentLayerId: DEFAULT_LAYER_ID,
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [],
  }
}

/**
 * 用校验器做类型守卫。校验器只看结构，因此“无 error”与 `ArchDocument`
 * 的字段约束等价；这样就不需要在解析路径里写 `as ArchDocument`。
 */
export function isArchDocument(value: unknown): value is ArchDocument {
  return !hasGeoErrors(validateArchDocument(value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function versionIssue(version: unknown): GeoIssue {
  return {
    code: 'geo-version-unsupported',
    message:
      `不支持的文档版本：${String(version)}（只支持 ${ARCH_DOCUMENT_VERSION}，` +
      '以及可一次性迁移到 v6 的 v5；v1–v4 请用旧版客户端重新导出）',
    severity: 'error',
    path: 'version',
  }
}

/** v5 文档里存 NURBS 五元组的最小结构（迁移用，字段缺失时由校验器兜底）。 */
function readNurbsShapeForMigration(
  object: Record<string, unknown>,
): GeoNurbsCurveShape | undefined {
  const degree = object['degree']
  if (typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1) return undefined
  if (!Array.isArray(object['controlPoints'])) return undefined
  const controlPoints: Vec3[] = []
  for (const raw of object['controlPoints']) {
    const point = readVec3(raw)
    if (point === undefined) return undefined
    controlPoints.push(point)
  }
  const knotsRaw = object['knots']
  const multiplicitiesRaw = object['multiplicities']
  if (!Array.isArray(knotsRaw) || !Array.isArray(multiplicitiesRaw)) return undefined
  if (knotsRaw.length !== multiplicitiesRaw.length || knotsRaw.length < 2) return undefined
  const knots: number[] = []
  for (const raw of knotsRaw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
    const previous = knots[knots.length - 1]
    if (previous !== undefined && !(raw > previous)) return undefined
    knots.push(raw)
  }
  const multiplicities: number[] = []
  for (const raw of multiplicitiesRaw) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return undefined
    multiplicities.push(raw)
  }
  const periodic = object['periodic']
  if (typeof periodic !== 'boolean') return undefined
  const weightsRaw = object['weights']
  const base: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree,
    controlPoints,
    knots,
    multiplicities,
    periodic,
  }
  if (weightsRaw === undefined) return base
  if (!Array.isArray(weightsRaw) || weightsRaw.length !== controlPoints.length) return undefined
  const weights: number[] = []
  for (const raw of weightsRaw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || !(raw > 0)) return undefined
    weights.push(raw)
  }
  return { ...base, weights }
}

function readVec3(value: unknown): Vec3 | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof z !== 'number' || !Number.isFinite(z)
  ) {
    return undefined
  }
  return [x, y, z]
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 旧 v5 `primitive` 提示 → 类型化几何；spline/不支持/字段坏都返回 undefined。 */
function typedShapeFromLegacyPrimitive(
  primitive: Record<string, unknown>,
): GeoCurveShape | undefined {
  switch (primitive['kind']) {
    case 'line': {
      const start = readVec3(primitive['start'])
      const end = readVec3(primitive['end'])
      if (start === undefined || end === undefined) return undefined
      return lineCurveShape(start, end)
    }
    case 'polyline': {
      const raw = primitive['vertices']
      if (!Array.isArray(raw)) return undefined
      const vertices: Vec3[] = []
      for (const value of raw) {
        const point = readVec3(value)
        if (point === undefined) return undefined
        vertices.push(point)
      }
      const closed = primitive['closed']
      if (typeof closed !== 'boolean') return undefined
      return polylineCurveShape(vertices, closed)
    }
    case 'circle': {
      const center = readVec3(primitive['center'])
      const normal = readVec3(primitive['normal'])
      const radius = readNumber(primitive['radius'])
      if (center === undefined || normal === undefined || radius === undefined) return undefined
      // 整圆 = 扫角 2π 的 arc（union 没有独立 circle kind；ADR-0061）。
      return arcCurveShape(center, normal, radius, 0, Math.PI * 2)
    }
    case 'arc': {
      const center = readVec3(primitive['center'])
      const normal = readVec3(primitive['normal'])
      const radius = readNumber(primitive['radius'])
      const startAngle = readNumber(primitive['startAngle'])
      const endAngle = readNumber(primitive['endAngle'])
      if (
        center === undefined || normal === undefined || radius === undefined ||
        startAngle === undefined || endAngle === undefined
      ) {
        return undefined
      }
      return arcCurveShape(center, normal, radius, startAngle, endAngle)
    }
    case 'ellipse': {
      const center = readVec3(primitive['center'])
      const normal = readVec3(primitive['normal'])
      const majorRadius = readNumber(primitive['majorRadius'])
      const minorRadius = readNumber(primitive['minorRadius'])
      const rotation = readNumber(primitive['rotation'])
      if (
        center === undefined || normal === undefined || majorRadius === undefined ||
        minorRadius === undefined || rotation === undefined
      ) {
        return undefined
      }
      const unitNormal = normalizeVecForMigration(normal)
      if (unitNormal === undefined) return undefined
      const { u, v } = planeBasisForMigration(unitNormal)
      const xAxis = normalizeVecForMigration([
        u[0] * Math.cos(rotation) + v[0] * Math.sin(rotation),
        u[1] * Math.cos(rotation) + v[1] * Math.sin(rotation),
        u[2] * Math.cos(rotation) + v[2] * Math.sin(rotation),
      ])
      if (xAxis === undefined) return undefined
      return ellipseCurveShape(center, unitNormal, xAxis, majorRadius, minorRadius, 0, Math.PI * 2)
    }
    default:
      // `spline` 没有类型化对应物（自由 NURBS 就是 nurbs-curve）；未知 kind 也不猜。
      return undefined
  }
}

function normalizeVecForMigration(vector: Vec3): Vec3 | undefined {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 0) || !Number.isFinite(length)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/** 与 `curve-build.planeBasis` 同口径（document 不能反向 import，避免环）。 */
function planeBasisForMigration(normal: Vec3): { u: Vec3; v: Vec3 } {
  const reference: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const cross: Vec3 = [
    reference[1] * normal[2] - reference[2] * normal[1],
    reference[2] * normal[0] - reference[0] * normal[2],
    reference[0] * normal[1] - reference[1] * normal[0],
  ]
  const u = normalizeVecForMigration(cross) ?? [1, 0, 0]
  const v: Vec3 = [
    normal[1] * u[2] - normal[2] * u[1],
    normal[2] * u[0] - normal[0] * u[2],
    normal[0] * u[1] - normal[1] * u[0],
  ]
  return { u, v }
}

/** 单条曲线的迁移计数（`migrateArchDocumentV5ToV6` 汇总）。 */
export interface CurveMigrationReport {
  /** 成功用旧提示重建为类型化曲线的条数。 */
  migrated: number
  /** 缺少提示/提示为 spline/参数退化而保留 NURBS 的条数。 */
  keptNurbs: number
  /** 有提示但与 NURBS 几何超差、保留 NURBS 的条数。 */
  mismatch: number
  /** 逐条迁移警告（中文；超过 50 条后只保留前 50 条，避免大文件淹没）。 */
  warnings: readonly string[]
}

/** 单条 v5 曲线的迁移结果。 */
export interface CurveV5ToV6Migration {
  object: Record<string, unknown>
  status: 'migrated' | 'kept-nurbs' | 'mismatch'
  warning?: string
}

/**
 * 单条 v5 曲线迁移：旧 `primitive` 提示 → 类型化曲线，并用 NURBS 采样做几何
 * 一致性校验（偏差 ≤ 文档容差才接受提示）。
 *
 * 策略（任务口径）：
 * - 提示为 line/polyline/circle/arc/ellipse：按提示参数构造 typed，再用其精确
 *   NURBS 与旧 NURBS 比对（结构一致走快速路径，否则 129 点采样求最大偏差）；
 * - 提示为 spline 或没有提示：保留 `nurbs-curve`；
 * - 提示与几何不一致/构造退化：保留 `nurbs-curve` 并计入 `mismatch`。
 *
 * 无论哪条路径，输出对象都**不带 `primitive` 字段**（v6 不再有该字段）。
 */
export function migrateCurveV5ToV6(
  object: Record<string, unknown>,
  tolerance: number,
): CurveV5ToV6Migration {
  const stripped = { ...object }
  delete stripped['primitive']
  const shape = readNurbsShapeForMigration(object)
  if (shape === undefined) {
    return { object: stripped, status: 'kept-nurbs' }
  }
  const primitive = object['primitive']
  if (!isRecord(primitive)) {
    return { object: stripped, status: 'kept-nurbs' }
  }
  const typed = typedShapeFromLegacyPrimitive(primitive)
  if (typed === undefined) {
    // primitive 为 spline / 未知 kind / 字段退化：不是"不一致"，只是不可类型化。
    return { object: stripped, status: 'kept-nurbs' }
  }
  const candidate = curveShapeToNurbs(typed)
  if (candidate === undefined) {
    return {
      object: stripped,
      status: 'mismatch',
      warning: `曲线 ${String(object['id'])} 的 primitive 参数无法构造精确 NURBS，已保留 nurbs-curve`,
    }
  }
  if (
    nurbsShapesEquivalent(candidate, shape, tolerance) ||
    (nurbsShapeMaxDeviation(candidate, shape, 128) ?? Infinity) <= tolerance
  ) {
    const id = object['id']
    const layerId = object['layerId']
    if (typeof id !== 'string' || typeof layerId !== 'string') {
      return { object: stripped, status: 'kept-nurbs' }
    }
    const style = object['style']
    const def: GeoCurveDef = {
      ...typed,
      id,
      layerId,
      ...(isRecord(style) ? { style: style as GeoStyle } : {}),
    }
    return { object: def as unknown as Record<string, unknown>, status: 'migrated' }
  }
  return {
    object: stripped,
    status: 'mismatch',
    warning:
      `曲线 ${String(object['id'])} 的 primitive（${String(primitive['kind'])}）与 NURBS 几何` +
      `在容差 ${tolerance} m 内不一致，已保留 nurbs-curve（不按提示硬转）`,
  }
}

/**
 * v5 → v6 文档迁移：逐条曲线调用 {@link migrateCurveV5ToV6}，并把 `version` 改成 6。
 *
 * 非曲线对象原样透传；弯曲数据结构不做静默修复，交给随后的校验器报错。
 */
export function migrateArchDocumentV5ToV6(value: unknown): {
  document: unknown
  report: CurveMigrationReport
} {
  if (!isRecord(value) || value['version'] !== 5) {
    return {
      document: value,
      report: { migrated: 0, keptNurbs: 0, mismatch: 0, warnings: [] },
    }
  }
  const toleranceRaw = value['tolerance']
  const tolerance =
    typeof toleranceRaw === 'number' && Number.isFinite(toleranceRaw) && toleranceRaw > 0
      ? toleranceRaw
      : DEFAULT_TOLERANCE
  const report: {
    migrated: number
    keptNurbs: number
    mismatch: number
    warnings: string[]
  } = { migrated: 0, keptNurbs: 0, mismatch: 0, warnings: [] }
  const objects = value['objects']
  const migratedObjects = Array.isArray(objects)
    ? objects.map((object) => {
        if (!isRecord(object) || object['kind'] !== 'nurbs-curve') return object
        const result = migrateCurveV5ToV6(object, tolerance)
        if (result.status === 'migrated') report.migrated += 1
        else if (result.status === 'mismatch') report.mismatch += 1
        else report.keptNurbs += 1
        if (result.warning !== undefined && report.warnings.length < 50) {
          report.warnings.push(result.warning)
        }
        return result.object
      })
    : objects
  return {
    document: { ...value, version: ARCH_DOCUMENT_VERSION, objects: migratedObjects },
    report,
  }
}

export function parseArchDocument(
  value: unknown,
): { ok: true; document: ArchDocument } | { ok: false; issues: GeoIssue[] } {
  /*
   * 版本判断先于结构校验：v5 先做一次性曲线迁移（旧 primitive → 类型化），
   * v1–v4 直接报不支持；否则旧 kind/缺字段只会在校验器里变成噪声。
   */
  let candidate: unknown = value
  if (isRecord(value)) {
    const version = value['version']
    if (version === 5) {
      candidate = migrateArchDocumentV5ToV6(value).document
    } else if (version !== ARCH_DOCUMENT_VERSION) {
      return { ok: false, issues: [versionIssue(version)] }
    }
  }
  const issues = validateArchDocument(candidate)
  if (hasGeoErrors(issues)) return { ok: false, issues }
  if (!isArchDocument(candidate)) {
    // 理论上不可达；保留兜底是为了不在类型守卫失效时把坏数据放进来。
    return {
      ok: false,
      issues: [
        { code: 'geo-document-invalid', message: '文档结构不是 ArchDocument', severity: 'error' },
      ],
    }
  }
  return { ok: true, document: cloneArchDocument(candidate) }
}

function cloneStyle(style: GeoStyle): GeoStyle {
  const cloned: GeoStyle = {}
  // 逐字段复制：undefined 的可选字段不落键，避免空对象污染序列化结果。
  if (style.name !== undefined) cloned.name = style.name
  if (style.color !== undefined) cloned.color = style.color
  if (style.visible !== undefined) cloned.visible = style.visible
  if (style.locked !== undefined) cloned.locked = style.locked
  if (style.group !== undefined) cloned.group = style.group
  return cloned
}

function cloneVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

/** 点引用数组（一层）深拷贝：不能与文档共享同一个可变数组。 */
/** 曲面生成选项：值是标量，浅拷贝即可（缺省不落键，保持“有无”语义）。 */
function cloneOptions(options: GeoSurfaceOptions): GeoSurfaceOptions {
  return { ...options }
}

function cloneRefs(refs: readonly string[]): string[] {
  return [...refs]
}

/**
 * 类型化曲线几何的深拷贝（不含 id/layerId/style）。
 *
 * 数组/嵌套段必须深拷贝：撤销快照、块定义复制与保存都拿 `cloneGeoObject`
 * 的结果，共享可变数组会让"改一个顶点"污染上一版历史。
 */
function cloneCurveShape(shape: GeoCurveShape): GeoCurveShape {
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: cloneVec(shape.start), end: cloneVec(shape.end) }
    case 'arc': {
      const base: GeoArcCurveShape = {
        kind: 'arc',
        center: cloneVec(shape.center),
        normal: cloneVec(shape.normal),
        radius: shape.radius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
      if (shape.xAxis !== undefined) base.xAxis = cloneVec(shape.xAxis)
      return base
    }
    case 'ellipse': {
      const base = {
        kind: 'ellipse' as const,
        center: cloneVec(shape.center),
        normal: cloneVec(shape.normal),
        xAxis: cloneVec(shape.xAxis),
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
      return base
    }
    case 'polyline':
      return { kind: 'polyline', vertices: shape.vertices.map(cloneVec), closed: shape.closed }
    case 'polycurve': {
      const base: GeoPolyCurveShape = {
        kind: 'polycurve',
        segments: shape.segments.map(cloneCurveShape),
        continuity: shape.continuity,
        closed: shape.closed,
      }
      if (shape.segmentDomains !== undefined) {
        base.segmentDomains = shape.segmentDomains.map(([from, to]) => [from, to])
      }
      return base
    }
    case 'nurbs-curve': {
      const base: GeoNurbsCurveShape = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: shape.controlPoints.map(cloneVec),
        knots: [...shape.knots],
        multiplicities: [...shape.multiplicities],
        periodic: shape.periodic,
      }
      if (shape.weights !== undefined) base.weights = [...shape.weights]
      return base
    }
  }
}

function cloneLayer(layer: LayerDef): LayerDef {
  const cloned: LayerDef = {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    order: layer.order,
  }
  if (layer.color !== undefined) cloned.color = layer.color
  if (layer.parentId !== undefined) cloned.parentId = layer.parentId
  if (layer.userStrings !== undefined) cloned.userStrings = { ...layer.userStrings }
  return cloned
}

/**
 * 单个对象定义的深拷贝。存储层造块定义、炸开块实例、复制几何都会用到；
 * 单独导出而不是让调用方走整份文档的 `cloneArchDocument`，避免“为了复制一条
 * 线先复制整份文档”的浪费。
 */
/** 参数化快照的深拷贝（数组不能与文档共享）。 */
function cloneParameterization(value: GeoParameterization): GeoParameterization {
  const cloned: GeoParameterization = {}
  if (value.domain !== undefined) cloned.domain = [value.domain[0], value.domain[1]]
  if (value.domainV !== undefined) cloned.domainV = [value.domainV[0], value.domainV[1]]
  if (value.periodic !== undefined) cloned.periodic = value.periodic
  if (value.periodicV !== undefined) cloned.periodicV = value.periodicV
  if (value.seam !== undefined) cloned.seam = value.seam
  if (value.seamV !== undefined) cloned.seamV = value.seamV
  return cloned
}

function cloneGeoObjectCore(object: GeoObjectDef): GeoObjectDef {
  const cloned = cloneGeoObjectCoreInner(object)
  // R7：parameterization 是加法字段，所有曲线/曲面 kind 共用；其余 kind 即使
  // 数据里带了也不落盘（校验器会把它当无关字段忽略），这里不复制。
  const parameterization = (
    object as { parameterization?: GeoParameterization }
  ).parameterization
  if (parameterization !== undefined) {
    (cloned as { parameterization?: GeoParameterization }).parameterization =
      cloneParameterization(parameterization)
  }
  return cloned
}

function cloneGeoObjectCoreInner(object: GeoObjectDef): GeoObjectDef {
  const style = object.style === undefined ? undefined : cloneStyle(object.style)
  const layerId = object.layerId
  switch (object.kind) {
    case 'point': {
      const point: Vec3 = [object.point[0], object.point[1], object.point[2]]
      return style === undefined
        ? { kind: 'point', id: object.id, layerId, point }
        : { kind: 'point', id: object.id, layerId, point, style }
    }
    case 'trimmed-curve': {
      const base: GeoTrimmedCurveDef = {
        kind: 'trimmed-curve',
        id: object.id,
        layerId,
        source: object.source,
        start: object.start,
        end: object.end,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'offset-curve': {
      const base: GeoOffsetCurveDef = {
        kind: 'offset-curve',
        id: object.id,
        layerId,
        source: object.source,
        distance: object.distance,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve': {
      // 类型化曲线的几何字段可能含数组/嵌套段：统一走 cloneCurveShape 深拷贝，
      // 再补回文档身份字段。weights 的“有无”是语义（缺省 = 非有理），不能补空数组。
      const geometry = cloneCurveShape(object)
      const base = { ...geometry, id: object.id, layerId } as GeoCurveDef
      return style === undefined ? base : { ...base, style }
    }
    case 'nurbs-surface': {
      // 极点/权是嵌套数组：必须逐行深拷贝，否则撤销快照、块定义复制与保存会
      // 共享同一份可变数组（拖一个极点会污染上一版历史）。
      const base: GeoNurbsSurfaceDef = {
        kind: 'nurbs-surface',
        id: object.id,
        layerId,
        degreeU: object.degreeU,
        degreeV: object.degreeV,
        poles: object.poles.map((row) => row.map(cloneVec)),
        knotsU: [...object.knotsU],
        multiplicitiesU: [...object.multiplicitiesU],
        knotsV: [...object.knotsV],
        multiplicitiesV: [...object.multiplicitiesV],
        closedU: object.closedU,
        closedV: object.closedV,
      }
      if (object.weights !== undefined) {
        base.weights = object.weights.map((row) => [...row])
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'planar-surface': {
      const base: GeoPlanarSurfaceDef = {
        kind: 'planar-surface',
        id: object.id,
        layerId,
        boundaries: cloneRefs(object.boundaries),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'extrude-surface': {
      const base: GeoExtrudeSurfaceDef = {
        kind: 'extrude-surface',
        id: object.id,
        layerId,
        profile: object.profile,
        vector: cloneVec(object.vector),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'revolve-surface': {
      const base: GeoRevolveSurfaceDef = {
        kind: 'revolve-surface',
        id: object.id,
        layerId,
        profile: object.profile,
        axisOrigin: cloneVec(object.axisOrigin),
        axisDirection: cloneVec(object.axisDirection),
        angle: object.angle,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'loft-surface': {
      const base: GeoLoftSurfaceDef = {
        kind: 'loft-surface',
        id: object.id,
        layerId,
        sections: cloneRefs(object.sections),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'sweep-surface': {
      const base: GeoSweepSurfaceDef = {
        kind: 'sweep-surface',
        id: object.id,
        layerId,
        rail: object.rail,
        profile: object.profile,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'patch-surface': {
      const base: GeoPatchSurfaceDef = {
        kind: 'patch-surface',
        id: object.id,
        layerId,
        boundaries: cloneRefs(object.boundaries),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'trimmed-surface': {
      const base: GeoTrimmedSurfaceDef = {
        kind: 'trimmed-surface',
        id: object.id,
        layerId,
        source: object.source,
        cutters: cloneRefs(object.cutters),
        keep: object.keep,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'joined-surface': {
      const base: GeoJoinedSurfaceDef = {
        kind: 'joined-surface',
        id: object.id,
        layerId,
        sources: cloneRefs(object.sources),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'offset-surface': {
      const base: GeoOffsetSurfaceDef = {
        kind: 'offset-surface',
        id: object.id,
        layerId,
        source: object.source,
        distance: object.distance,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'shell-surface': {
      const base: GeoShellSurfaceDef = {
        kind: 'shell-surface',
        id: object.id,
        layerId,
        source: object.source,
        thickness: object.thickness,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'polysurface': {
      // BRep/网格 base64 是不可变字符串；拓扑里的点/面索引要深拷贝，否则
      // 块定义复制/文档快照会共享同一份数组（后续原地修改会串味）。
      const topology: GeoPolySurfaceDef['topology'] = {
        solid: object.topology.solid,
        faces: object.topology.faces.map((face) => ({
          area: face.area,
          ...(face.triangleCount === undefined ? {} : { triangleCount: face.triangleCount }),
        })),
        edges: object.topology.edges.map((edge) => ({
          points: edge.points.map(cloneVec),
          faceIndices: [...edge.faceIndices],
        })),
      }
      const mesh: GeoPolySurfaceDef['mesh'] =
        object.mesh.normalsBase64 === undefined
          ? {
              positionsBase64: object.mesh.positionsBase64,
              indicesBase64: object.mesh.indicesBase64,
              triangleCount: object.mesh.triangleCount,
              vertexCount: object.mesh.vertexCount,
            }
          : {
              positionsBase64: object.mesh.positionsBase64,
              indicesBase64: object.mesh.indicesBase64,
              normalsBase64: object.mesh.normalsBase64,
              triangleCount: object.mesh.triangleCount,
              vertexCount: object.mesh.vertexCount,
            }
      const base: GeoPolySurfaceDef = {
        kind: 'polysurface',
        id: object.id,
        layerId,
        sources: [...object.sources],
        brep: {
          codec: object.brep.codec,
          dataBase64: object.brep.dataBase64,
        },
        topology,
        mesh,
        area: object.area,
        bounds: { min: cloneVec(object.bounds.min), max: cloneVec(object.bounds.max) },
        valid: object.valid,
        ...(object.faceColors === undefined
          ? {}
          : { faceColors: { ...object.faceColors } }),
        // P266 面级编辑溯源：每步的 faces 是数组，必须深拷贝（否则撤销栈/
        // 块定义复制会共享同一份可变数组）。
        ...(object.editHistory === undefined
          ? {}
          : {
              editHistory: object.editHistory.map((step) => ({
                op: step.op,
                sourceId: step.sourceId,
                ...(step.faces === undefined ? {} : { faces: [...step.faces] }),
              })),
            }),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'brep': {
      // 中性几何是嵌套结构：轮廓/曲面/循环的数组必须深拷贝，否则撤销快照与
      // 块定义复制共享同一份数组，后续原地修改会串味。
      const base: GeoBrepDef = {
        kind: 'brep',
        id: object.id,
        layerId,
        brep: cloneBrep(object.brep),
        bounds: { min: cloneVec(object.bounds.min), max: cloneVec(object.bounds.max) },
        topologyComplete: object.topologyComplete,
        ...(object.mesh === undefined
          ? {}
          : { mesh: { positions: [...object.mesh.positions], indices: [...object.mesh.indices] } }),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'linear-dimension': {
      const base: GeoLinearDimensionDef = {
        kind: 'linear-dimension',
        id: object.id,
        layerId,
        start: object.start,
        end: object.end,
        offset: cloneVec(object.offset),
      }
      // 可选字段的“有无”语义要保留：没有 textOverride 就不落键。
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return style === undefined ? base : { ...base, style }
    }
    case 'text': {
      const base: GeoTextDef = {
        kind: 'text',
        id: object.id,
        layerId,
        position: object.position,
        text: object.text,
        height: object.height,
      }
      if (object.rotation !== undefined) base.rotation = object.rotation
      return style === undefined ? base : { ...base, style }
    }
    case 'leader': {
      const base: GeoLeaderDef = {
        kind: 'leader',
        id: object.id,
        layerId,
        points: cloneRefs(object.points),
        text: object.text,
        height: object.height,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'level': {
      const base: GeoLevelDef = {
        kind: 'level',
        id: object.id,
        layerId,
        point: object.point,
      }
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return style === undefined ? base : { ...base, style }
    }
    case 'mesh': {
      // base64 是不可变字符串，直接复制引用即可；normals / quad 的“有无”语义要保留。
      const base: GeoMeshDef = {
        kind: 'mesh',
        id: object.id,
        layerId,
        positionsBase64: object.positionsBase64,
        indicesBase64: object.indicesBase64,
        triangleCount: object.triangleCount,
        vertexCount: object.vertexCount,
      }
      if (object.normalsBase64 !== undefined) base.normalsBase64 = object.normalsBase64
      if (object.poly !== undefined) {
        base.poly = {
          faceOffsetsBase64: object.poly.faceOffsetsBase64,
          faceVerticesBase64: object.poly.faceVerticesBase64,
          faceCount: object.poly.faceCount,
          quadCount: object.poly.quadCount,
          nGonCount: object.poly.nGonCount,
          ...(object.poly.triCacheHash === undefined ? {} : { triCacheHash: object.poly.triCacheHash }),
          ...(object.poly.cornerNormalsBase64 === undefined
            ? {}
            : { cornerNormalsBase64: object.poly.cornerNormalsBase64 }),
        }
      }
      if (object.quad !== undefined) {
        // 四边拓扑是标量 + 不可变字符串，浅拷贝即独立（不需要复制字节）。
        base.quad = {
          faceOffsetsBase64: object.quad.faceOffsetsBase64,
          faceVerticesBase64: object.quad.faceVerticesBase64,
          faceCount: object.quad.faceCount,
          quadCount: object.quad.quadCount,
        }
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'block-definition': {
      // 内嵌几何必须逐层深拷贝：文档对象不可变，历史快照之间不能共享可变数组。
      const base: GeoBlockDefinitionDef = {
        kind: 'block-definition',
        id: object.id,
        layerId,
        name: object.name,
        objects: object.objects.map(cloneGeoObject),
      }
      if (object.description !== undefined) base.description = object.description
      return style === undefined ? base : { ...base, style }
    }
    case 'block-instance': {
      const base: GeoBlockInstanceDef = {
        kind: 'block-instance',
        id: object.id,
        layerId,
        definitionId: object.definitionId,
        insert: cloneVec(object.insert),
      }
      // 可选字段的“有无”语义要保留：缺省 = 0 旋转 / 1 缩放，不能补成显式值。
      if (object.rotation !== undefined) base.rotation = object.rotation
      if (object.scale !== undefined) base.scale = cloneVec(object.scale)
      return style === undefined ? base : { ...base, style }
    }
  }
}

/**
 * 对象级用户字符串/用户数据的深拷贝。
 *
 * `undefined` 必须保持 `undefined`：旧文档没有这些键，保存时不应凭空写入空对象，
 * 否则“打开旧文件再存盘”会改变字节内容，也会让基于序列化的对拍失效。
 */
function cloneUserStrings(
  value: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...value }
}

function cloneUserData(value: readonly GeoUserDataEntry[]): GeoUserDataEntry[] {
  return value.map((entry) => {
    // 逐字段复制：可选字段的“有无”是契约的一部分（尤其 dataBase64：没有就是
    // “无法安全保留”，不能补成空串）。
    const cloned: {
      pluginId: string
      classId?: string
      className?: string
      dataBase64?: string
      archiveVersion?: number
    } = { pluginId: entry.pluginId }
    if (entry.classId !== undefined) cloned.classId = entry.classId
    if (entry.className !== undefined) cloned.className = entry.className
    if (entry.dataBase64 !== undefined) cloned.dataBase64 = entry.dataBase64
    if (entry.archiveVersion !== undefined) cloned.archiveVersion = entry.archiveVersion
    return cloned
  })
}

/** 文档对象 = 几何主体 + 用户字符串/用户数据；元数据必须在历史快照间独立。 */
export function cloneGeoObject(object: GeoObjectDef): GeoObjectDef {
  const base = cloneGeoObjectCore(object)
  const userStrings =
    object.userStrings === undefined ? undefined : cloneUserStrings(object.userStrings)
  const userData = object.userData === undefined ? undefined : cloneUserData(object.userData)
  if (userStrings === undefined && userData === undefined) return base
  return {
    ...base,
    ...(userStrings !== undefined ? { userStrings } : {}),
    ...(userData !== undefined ? { userData } : {}),
  }
}

function cloneGroups(groups: readonly GeoGroupDef[]): GeoGroupDef[] {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    objectIds: [...group.objectIds],
  }))
}

function cloneSelectionSets(sets: readonly GeoSelectionSetDef[]): GeoSelectionSetDef[] {
  return sets.map((set) => ({
    id: set.id,
    name: set.name,
    objectIds: [...set.objectIds],
  }))
}

/**
 * 深拷贝。存储层的历史快照也走这里：保留可选字段的“有无”语义，
 * 且不会像 JSON 往返那样把 `Infinity` / `NaN` 悄悄变成 `null`。
 */
export function cloneArchDocument(document: ArchDocument): ArchDocument {
  return {
    format: document.format,
    version: document.version,
    units: document.units,
    tolerance: document.tolerance,
    layers: document.layers.map(cloneLayer),
    currentLayerId: document.currentLayerId,
    objects: document.objects.map(cloneGeoObject),
    counters: {
      point: document.counters.point,
      curve: document.counters.curve,
      surface: document.counters.surface,
      mesh: document.counters.mesh,
      annotation: document.counters.annotation ?? 0,
      block: document.counters.block,
      layer: document.counters.layer,
    },
    // 加法字段：旧文档没有这些键时必须保持“没有”，而不是补空数组/空对象。
    ...(document.groups !== undefined ? { groups: cloneGroups(document.groups) } : {}),
    ...(document.selectionSets !== undefined
      ? { selectionSets: cloneSelectionSets(document.selectionSets) }
      : {}),
    ...(document.userStrings !== undefined
      ? { userStrings: cloneUserStrings(document.userStrings) }
      : {}),
    ...(document.userData !== undefined
      ? { userData: cloneUserData(document.userData) }
      : {}),
  }
}

export function serializeArchDocument(document: ArchDocument): string {
  return JSON.stringify(document, null, 2)
}

export function documentStats(document: ArchDocument): {
  points: number
  curves: number
  surfaces: number
  meshes: number
  /** 注释对象数（尺寸/文字/引线/标高合计，P216）。 */
  annotations: number
  /** 块定义 + 块实例数（P237/B1）。 */
  blocks: number
  objects: number
  layers: number
} {
  let points = 0
  let curves = 0
  let surfaces = 0
  let meshes = 0
  let annotations = 0
  let blocks = 0
  for (const object of document.objects) {
    if (object.kind === 'point') points += 1
    else if (object.kind === 'mesh') meshes += 1
    else if (isBlockKind(object.kind)) blocks += 1
    else if (isAnnotationKind(object.kind)) annotations += 1
    else if (object.kind === 'brep' || isSurfaceKind(object.kind)) surfaces += 1
    else curves += 1
  }
  return {
    points,
    curves,
    surfaces,
    meshes,
    annotations,
    blocks,
    objects: document.objects.length,
    layers: document.layers.length,
  }
}
