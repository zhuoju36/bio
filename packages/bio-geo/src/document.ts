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
  GeoExtrudeSurfaceDef,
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
  GeoRevolveSurfaceDef,
  GeoStyle,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimmedCurveDef,
  LayerDef,
  Vec3,
} from './types.ts'
import { isAnnotationKind, isSurfaceKind } from './types.ts'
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
    version: 2,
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
    message: `不支持的文档版本：${String(version)}（只支持 1 与 2；v1 会迁移为 v2）`,
    severity: 'error',
    path: 'version',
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
    if (version !== undefined && version !== 1 && version !== 2) {
      return { ok: false, issues: [versionIssue(version)] }
    }
  }
  const candidate = withNewCounterDefaults(
    isRecord(value) && value['version'] === 1 ? migrateV1Document(value) : value,
  )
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
    case 'line':
      return style === undefined
        ? { kind: 'line', id: object.id, layerId, start: object.start, end: object.end }
        : { kind: 'line', id: object.id, layerId, start: object.start, end: object.end, style }
    case 'polyline':
      return style === undefined
        ? {
            kind: 'polyline',
            id: object.id,
            layerId,
            points: [...object.points],
            closed: object.closed,
          }
        : {
            kind: 'polyline',
            id: object.id,
            layerId,
            points: [...object.points],
            closed: object.closed,
            style,
          }
    case 'circle': {
      const normal: Vec3 = [object.normal[0], object.normal[1], object.normal[2]]
      return style === undefined
        ? {
            kind: 'circle',
            id: object.id,
            layerId,
            center: object.center,
            normal,
            radius: object.radius,
          }
        : {
            kind: 'circle',
            id: object.id,
            layerId,
            center: object.center,
            normal,
            radius: object.radius,
            style,
          }
    }
    case 'arc':
      return style === undefined
        ? {
            kind: 'arc',
            id: object.id,
            layerId,
            start: object.start,
            through: object.through,
            end: object.end,
          }
        : {
            kind: 'arc',
            id: object.id,
            layerId,
            start: object.start,
            through: object.through,
            end: object.end,
            style,
          }
    case 'ellipse': {
      const normal: Vec3 = [object.normal[0], object.normal[1], object.normal[2]]
      return style === undefined
        ? {
            kind: 'ellipse',
            id: object.id,
            layerId,
            center: object.center,
            normal,
            majorRadius: object.majorRadius,
            minorRadius: object.minorRadius,
            rotation: object.rotation,
          }
        : {
            kind: 'ellipse',
            id: object.id,
            layerId,
            center: object.center,
            normal,
            majorRadius: object.majorRadius,
            minorRadius: object.minorRadius,
            rotation: object.rotation,
            style,
          }
    }
    case 'spline':
      return style === undefined
        ? {
            kind: 'spline',
            id: object.id,
            layerId,
            fitPoints: [...object.fitPoints],
            closed: object.closed,
          }
        : {
            kind: 'spline',
            id: object.id,
            layerId,
            fitPoints: [...object.fitPoints],
            closed: object.closed,
            style,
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
        controlPoints: cloneRefs(object.controlPoints),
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
