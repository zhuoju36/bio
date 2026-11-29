/**
 * 文档的构造、解析与克隆。解析只在**全量校验通过**后返回深拷贝：
 * 存储层和内核都依赖“拿到的文档一定合法”这个前提，因此这里不做静默修复。
 *
 * 版本迁移只发生在 `parseArchDocument`：
 *  - v1（无图层）读入时补一个默认图层，返回值一律是 v2；
 *  - P176 之前保存的 v2 文档没有 `counters.mesh`，打开时补 0（纯扩展字段，
 *    不升版本）；P216 之前保存的 v2 文档没有 `counters.annotation`，同样补 0；
 * 因此写出（`serializeArchDocument`）永远是完整的 v2。
 */

import type {
  ArchDocument,
  GeoArcDef,
  GeoCircleDef,
  GeoEllipseDef,
  GeoExtrudeSurfaceDef,
  GeoLineDef,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoLayerId,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoNurbsCurveDef,
  GeoObjectDef,
  GeoOffsetCurveDef,
  GeoPatchSurfaceDef,
  GeoPolylineDef,
  GeoRevolveSurfaceDef,
  GeoSplineDef,
  GeoStyle,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimmedCurveDef,
  LayerDef,
  Vec3,
} from './types.ts'
import { ARCH_DOCUMENT_VERSION, isAnnotationKind, isSurfaceKind } from './types.ts'
import { hasGeoErrors, validateArchDocument } from './validation.ts'
import type { GeoIssue } from './validation.ts'

/** 米制默认容差：1e-6 m = 1 μm，远小于建筑构件精度、又能躲开浮点噪声。 */
const DEFAULT_TOLERANCE = 1e-6

/** 默认图层的 id：v1 迁移与空文档共用，保证两条路径得到同一份“最小合法文档”。 */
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
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1 },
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

/**
 * v1 → v2：补默认图层、所有对象归入 `ly-1`、`counters.layer = 1`。
 *
 * 其余字段原样透传（包括缺失/畸形字段），交给校验器逐条报错——迁移只做
 * “补结构”，不做静默修复；v1 里本来就坏的对象不该因为迁移而看起来正常。
 * 保留原 point/curve/surface 计数，id 才能继续往后编。
 */
function migrateV1Document(value: Record<string, unknown>): unknown {
  const objectsValue = value['objects']
  const objects = Array.isArray(objectsValue)
    ? objectsValue.map((object) =>
        isRecord(object) ? { ...object, layerId: DEFAULT_LAYER_ID } : object,
      )
    : objectsValue
  const countersValue = value['counters']
  const counters = isRecord(countersValue)
    ? { ...countersValue, layer: 1, mesh: 0, annotation: 0 }
    : countersValue
  return {
    ...value,
    version: 2,
    layers: [defaultLayer()],
    currentLayerId: DEFAULT_LAYER_ID,
    counters,
    objects,
  }
}

/**
 * v2 文档的新增计数器兜底：`mesh`（P176）与 `annotation`（P216）。
 *
 * 老 v2 文档缺这两个扩展字段时打开补 0，不升版本、不改校验器：写闸门看到的
 * 仍是完整 `GeoCounters`，直接调用 `validateArchDocument` 对缺字段报
 * `geo-counters-invalid`——这样“能打开老文件”与“新代码不能漏写计数器”
 * 两个目标同时成立。两个字段都齐全时原样返回，不制造副本。
 */
function withNewCounterDefaults(value: unknown): unknown {
  if (!isRecord(value)) return value
  const counters = value['counters']
  if (!isRecord(counters)) return value
  const missingMesh = counters['mesh'] === undefined
  const missingAnnotation = counters['annotation'] === undefined
  if (!missingMesh && !missingAnnotation) return value
  return {
    ...value,
    counters: {
      ...counters,
      ...(missingMesh ? { mesh: 0 } : {}),
      ...(missingAnnotation ? { annotation: 0 } : {}),
    },
  }
}

function versionIssue(version: unknown): GeoIssue {
  return {
    code: 'geo-version-unsupported',
    message: `不支持的文档版本：${String(version)}（只支持 1 / 2 / 3；v1/v2 会迁移为 v3）`,
    severity: 'error',
    path: 'version',
  }
}

/** v1/v2 曲线里“点引用 → 坐标”的字段表；trimmed/offset 的 source 是曲线，不在此列。 */
const CURVE_POINT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  line: ['start', 'end'],
  polyline: ['points'],
  circle: ['center'],
  arc: ['start', 'through', 'end'],
  ellipse: ['center'],
  spline: ['fitPoints'],
  'nurbs-curve': ['controlPoints'],
}

function isFinitePoint(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

/**
 * v2 → v3：把曲线的点引用解析成坐标（P231）。
 *
 * 只做**数据搬运**：点对象一律保留（可能被曲面/注释引用；即使孤立也不删，
 * 否则撤销/外部引用会对不上 id）。解析不出来的点不让迁移“静默丢几何”——
 * 返回 `geo-migrate-missing-point`，带对象 id 与字段路径。
 *
 * 对已经是坐标的字段原样保留（幂等），这样同一份数据重复迁移不会出错，也允许
 * v2 头部 + v3 曲线字段的过渡文件被打开。
 */
function migrateCurvesToV3(value: Record<string, unknown>): {
  value: unknown
  issues: GeoIssue[]
} {
  const objectsValue = value['objects']
  if (!Array.isArray(objectsValue)) return { value, issues: [] }

  const pointById = new Map<string, Vec3>()
  const kindById = new Map<string, string>()
  for (const raw of objectsValue) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    const kind = raw['kind']
    if (typeof id !== 'string' || typeof kind !== 'string') continue
    if (!kindById.has(id)) kindById.set(id, kind)
    const point = raw['point']
    if (kind === 'point' && isFinitePoint(point) && !pointById.has(id)) {
      pointById.set(id, point)
    }
  }

  const issues: GeoIssue[] = []
  const objects = objectsValue.map((raw, objectIndex) => {
    if (!isRecord(raw)) return raw
    const kind = raw['kind']
    if (typeof kind !== 'string') return raw
    const fields = CURVE_POINT_FIELDS[kind]
    if (fields === undefined) return raw
    const objectId = typeof raw['id'] === 'string' ? raw['id'] : undefined
    const next: Record<string, unknown> = { ...raw }
    for (const field of fields) {
      const current = raw[field]
      const path = `objects[${objectIndex}].${field}`
      if (Array.isArray(current)) {
        // 已经是坐标数组（或坐标数组的数组，仅 points/fitPoints/controlPoints 一层）。
        if (isFinitePoint(current)) {
          next[field] = [current[0], current[1], current[2]]
          continue
        }
        const migrated = current.map((entry, entryIndex) => {
          if (isFinitePoint(entry)) return [entry[0], entry[1], entry[2]]
          if (typeof entry !== 'string') return entry
          const point = pointById.get(entry)
          if (point !== undefined) return point
          issues.push(migrateMissingPoint(objectId, entry, kindById.get(entry), `${path}[${entryIndex}]`))
          return entry
        })
        next[field] = migrated
        continue
      }
      if (typeof current !== 'string') continue
      const point = pointById.get(current)
      if (point !== undefined) {
        next[field] = point
        continue
      }
      issues.push(migrateMissingPoint(objectId, current, kindById.get(current), path))
    }
    return next
  })

  if (issues.length > 0) return { value, issues }
  return { value: { ...value, version: ARCH_DOCUMENT_VERSION, objects }, issues }
}

function migrateMissingPoint(
  objectId: string | undefined,
  ref: string,
  refKind: string | undefined,
  path: string,
): GeoIssue {
  const reason =
    refKind === undefined
      ? `引用的点 ${ref} 在文档中不存在`
      : `引用的 ${ref} 是 ${refKind}，不是 point`
  return {
    code: 'geo-migrate-missing-point',
    message:
      `v2 → v3 迁移失败：曲线 ${objectId ?? '(无 id)'} 的 ${path.split('.').slice(1).join('.')} ` +
      `${reason}；v3 曲线需要坐标，无法解析的引用不能静默丢弃`,
    severity: 'error',
    path,
    ...(objectId === undefined ? {} : { objectId }),
  }
}

export function parseArchDocument(
  value: unknown,
): { ok: true; document: ArchDocument } | { ok: false; issues: GeoIssue[] } {
  /*
   * 版本判断必须先于校验：校验器只认识 v2，若把 v1 直接喂进去，用户拿到的会是
   * 一串 v2 结构错误，而真正该做的是迁移。除 1/2 以外的版本一律拒绝。
   */
  if (isRecord(value)) {
    const version = value['version']
    if (
      version !== undefined &&
      version !== 1 &&
      version !== 2 &&
      version !== ARCH_DOCUMENT_VERSION
    ) {
      return { ok: false, issues: [versionIssue(version)] }
    }
  }
  const layered = isRecord(value) && value['version'] === 1 ? migrateV1Document(value) : value
  const countersPatched = withNewCounterDefaults(layered)
  let candidate = countersPatched
  if (
    isRecord(countersPatched) &&
    (countersPatched['version'] === 1 || countersPatched['version'] === 2)
  ) {
    const migrated = migrateCurvesToV3(countersPatched)
    if (migrated.issues.length > 0) return { ok: false, issues: migrated.issues }
    candidate = migrated.value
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
function cloneRefs(refs: readonly string[]): string[] {
  return [...refs]
}

/**
 * 点引用数组的数组（放样截面 / patch 边界）深拷贝。
 *
 * 外层与每个内层都要新建：只 spread 外层会让内外数组共享引用，撤销快照与
 * 当前文档互相污染，undo 后改一个截面会连历史一起改。
 */
function cloneRefLists(lists: readonly (readonly string[])[]): string[][] {
  return lists.map((list) => [...list])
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
  return cloned
}

function cloneObject(object: GeoObjectDef): GeoObjectDef {
  const style = object.style === undefined ? undefined : cloneStyle(object.style)
  const layerId = object.layerId
  switch (object.kind) {
    case 'point': {
      const point: Vec3 = [object.point[0], object.point[1], object.point[2]]
      return style === undefined
        ? { kind: 'point', id: object.id, layerId, point }
        : { kind: 'point', id: object.id, layerId, point, style }
    }
    case 'line': {
      // P231/v3：曲线自带坐标，深拷贝必须把每个 Vec3 也复制成新数组。
      const base: GeoLineDef = {
        kind: 'line',
        id: object.id,
        layerId,
        start: cloneVec(object.start),
        end: cloneVec(object.end),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'polyline': {
      const base: GeoPolylineDef = {
        kind: 'polyline',
        id: object.id,
        layerId,
        points: object.points.map(cloneVec),
        closed: object.closed,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'circle': {
      const base: GeoCircleDef = {
        kind: 'circle',
        id: object.id,
        layerId,
        center: cloneVec(object.center),
        normal: cloneVec(object.normal),
        radius: object.radius,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'arc': {
      const base: GeoArcDef = {
        kind: 'arc',
        id: object.id,
        layerId,
        start: cloneVec(object.start),
        through: cloneVec(object.through),
        end: cloneVec(object.end),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'ellipse': {
      const base: GeoEllipseDef = {
        kind: 'ellipse',
        id: object.id,
        layerId,
        center: cloneVec(object.center),
        normal: cloneVec(object.normal),
        majorRadius: object.majorRadius,
        minorRadius: object.minorRadius,
        rotation: object.rotation,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'spline': {
      const base: GeoSplineDef = {
        kind: 'spline',
        id: object.id,
        layerId,
        fitPoints: object.fitPoints.map(cloneVec),
        closed: object.closed,
      }
      return style === undefined ? base : { ...base, style }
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
    case 'nurbs-curve': {
      const base: GeoNurbsCurveDef = {
        kind: 'nurbs-curve',
        id: object.id,
        layerId,
        degree: object.degree,
        controlPoints: object.controlPoints.map(cloneVec),
        knots: [...object.knots],
        multiplicities: [...object.multiplicities],
        periodic: object.periodic,
      }
      // weights 的“有无”是语义（缺省 = 非有理），不能补成空数组。
      if (object.weights !== undefined) base.weights = [...object.weights]
      return style === undefined ? base : { ...base, style }
    }
    case 'planar-surface':
      return style === undefined
        ? {
            kind: 'planar-surface',
            id: object.id,
            layerId,
            origin: object.origin,
            u: object.u,
            v: object.v,
          }
        : {
            kind: 'planar-surface',
            id: object.id,
            layerId,
            origin: object.origin,
            u: object.u,
            v: object.v,
            style,
          }
    case 'extrude-surface': {
      const base: GeoExtrudeSurfaceDef = {
        kind: 'extrude-surface',
        id: object.id,
        layerId,
        profile: cloneRefs(object.profile),
        vector: cloneVec(object.vector),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'revolve-surface': {
      const base: GeoRevolveSurfaceDef = {
        kind: 'revolve-surface',
        id: object.id,
        layerId,
        profile: cloneRefs(object.profile),
        axisOrigin: cloneVec(object.axisOrigin),
        axisDirection: cloneVec(object.axisDirection),
        angle: object.angle,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'loft-surface': {
      const base: GeoLoftSurfaceDef = {
        kind: 'loft-surface',
        id: object.id,
        layerId,
        sections: cloneRefLists(object.sections),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'sweep-surface': {
      const base: GeoSweepSurfaceDef = {
        kind: 'sweep-surface',
        id: object.id,
        layerId,
        profile: cloneRefs(object.profile),
        path: cloneRefs(object.path),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'patch-surface': {
      const base: GeoPatchSurfaceDef = {
        kind: 'patch-surface',
        id: object.id,
        layerId,
        boundaries: cloneRefLists(object.boundaries),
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
      // base64 是不可变字符串，直接复制引用即可；normals 的“有无”语义要保留。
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
      return style === undefined ? base : { ...base, style }
    }
  }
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
    objects: document.objects.map(cloneObject),
    counters: {
      point: document.counters.point,
      curve: document.counters.curve,
      surface: document.counters.surface,
      mesh: document.counters.mesh,
      annotation: document.counters.annotation ?? 0,
      layer: document.counters.layer,
    },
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
  objects: number
  layers: number
} {
  let points = 0
  let curves = 0
  let surfaces = 0
  let meshes = 0
  let annotations = 0
  for (const object of document.objects) {
    if (object.kind === 'point') points += 1
    else if (object.kind === 'mesh') meshes += 1
    else if (isAnnotationKind(object.kind)) annotations += 1
    else if (isSurfaceKind(object.kind)) surfaces += 1
    else curves += 1
  }
  return {
    points,
    curves,
    surfaces,
    meshes,
    annotations,
    objects: document.objects.length,
    layers: document.layers.length,
  }
}
