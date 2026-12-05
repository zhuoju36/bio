/**
 * 文档的构造、解析与克隆。解析只在**全量校验通过**后返回深拷贝：
 * 存储层和内核都依赖“拿到的文档一定合法”这个前提，因此这里不做静默修复。
 *
 * 曲线统一（v5）后项目未上线，**不提供旧版本迁移**：`parseArchDocument` 只接受
 * 当前版本，v1–v4 文档直接报 `geo-version-unsupported`，需用旧版客户端重新导出。
 * 因此写出（`serializeArchDocument`）永远是完整的 v5。
 */

import { cloneBrep } from '@building-in-one/bio-geom'

import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoBrepDef,
  GeoCurvePrimitive,
  GeoExtrudeSurfaceDef,
  GeoJoinedSurfaceDef,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoLayerId,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoNurbsCurveDef,
  GeoNurbsSurfaceDef,
  GeoObjectDef,
  GeoOffsetCurveDef,
  GeoOffsetSurfaceDef,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPolySurfaceDef,
  GeoRevolveSurfaceDef,
  GeoShellSurfaceDef,
  GeoStyle,
  GeoSurfaceOptions,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimmedCurveDef,
  GeoTrimmedSurfaceDef,
  LayerDef,
  Vec3,
} from './types.ts'
import { ARCH_DOCUMENT_VERSION, isAnnotationKind, isBlockKind, isSurfaceKind } from './types.ts'
import { hasGeoErrors, validateArchDocument } from './validation.ts'
import type { GeoIssue } from './validation.ts'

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

/**
 * v1 → v2：补默认图层、所有对象归入 `ly-1`、`counters.layer = 1`。
 *
 * 其余字段原样透传（包括缺失/畸形字段），交给校验器逐条报错——迁移只做
 * “补结构”，不做静默修复；v1 里本来就坏的对象不该因为迁移而看起来正常。
 * 保留原 point/curve/surface 计数，id 才能继续往后编。
 */
function versionIssue(version: unknown): GeoIssue {
  return {
    code: 'geo-version-unsupported',
    message:
      `不支持的文档版本：${String(version)}（只支持 ${ARCH_DOCUMENT_VERSION}；` +
      '曲线统一后不提供旧版本迁移，请用旧版客户端重新导出）',
    severity: 'error',
    path: 'version',
  }
}

export function parseArchDocument(
  value: unknown,
): { ok: true; document: ArchDocument } | { ok: false; issues: GeoIssue[] } {
  /*
   * 版本判断先于结构校验：v1–v4 的曲线/曲面字段与 v5 不同，直接喂给校验器只会
   * 得到“旧 kind / 缺字段”的噪声；旧文档唯一可操作的改法是重新导出。
   */
  if (isRecord(value)) {
    const version = value['version']
    if (version !== ARCH_DOCUMENT_VERSION) {
      return { ok: false, issues: [versionIssue(version)] }
    }
  }
  const issues = validateArchDocument(value)
  if (hasGeoErrors(issues)) return { ok: false, issues }
  if (!isArchDocument(value)) {
    // 理论上不可达；保留兜底是为了不在类型守卫失效时把坏数据放进来。
    return {
      ok: false,
      issues: [
        { code: 'geo-document-invalid', message: '文档结构不是 ArchDocument', severity: 'error' },
      ],
    }
  }
  return { ok: true, document: cloneArchDocument(value) }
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
 * 初等曲线提示的深拷贝。
 *
 * 提示虽然是派生数据，但 `vertices`/`fitPoints` 是数组：撤销快照、块定义复制
 * 与保存都拿 `cloneGeoObject` 的结果，共享可变数组会让"改一个顶点"污染上一版
 * 历史（与极点数组同一条理由）。
 */
function cloneCurvePrimitive(primitive: GeoCurvePrimitive): GeoCurvePrimitive {
  switch (primitive.kind) {
    case 'line':
      return { kind: 'line', start: cloneVec(primitive.start), end: cloneVec(primitive.end) }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: primitive.vertices.map(cloneVec),
        closed: primitive.closed,
      }
    case 'circle':
      return {
        kind: 'circle',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        radius: primitive.radius,
      }
    case 'arc':
      return {
        kind: 'arc',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        radius: primitive.radius,
        startAngle: primitive.startAngle,
        endAngle: primitive.endAngle,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        majorRadius: primitive.majorRadius,
        minorRadius: primitive.minorRadius,
        rotation: primitive.rotation,
      }
    case 'spline':
      return {
        kind: 'spline',
        fitPoints: primitive.fitPoints.map(cloneVec),
        closed: primitive.closed,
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
  return cloned
}

/**
 * 单个对象定义的深拷贝。存储层造块定义、炸开块实例、复制几何都会用到；
 * 单独导出而不是让调用方走整份文档的 `cloneArchDocument`，避免“为了复制一条
 * 线先复制整份文档”的浪费。
 */
export function cloneGeoObject(object: GeoObjectDef): GeoObjectDef {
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
      // 初等曲线提示是派生数据，但克隆必须深拷贝：撤销快照/块定义复制不能与
      // 上一版共享同一个 vertices/fitPoints 数组。
      if (object.primitive !== undefined) base.primitive = cloneCurvePrimitive(object.primitive)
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
        brepBase64: object.brepBase64,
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
    else if (isSurfaceKind(object.kind)) surfaces += 1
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
