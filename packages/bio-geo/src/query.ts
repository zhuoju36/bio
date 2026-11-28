/**
 * 只读查询与纯几何派生。所有函数都容忍缺失引用（返回 undefined）：
 * 校验器保证合法文档里引用齐全，但查询常被用在“写之前先看看”的路径上，
 * 这里不应该为了不存在的引用抛错。
 *
 * 曲线采样是**显示与长度近似**：M2a 只做文档/HTTP 契约，真正的 B-rep 曲线
 * （OCCT `Geom_*`）在 M2b 接线；因此 `sampleCurve` 用折线逼近，长度也按逼近
 * 计算（圆/椭圆除外的解析公式单独给）。需要精确曲线时以 M2b 的内核结果为准。
 */

import type {
  ArchDocument,
  GeoCounters,
  GeoLayerId,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  LayerDef,
  Vec3,
} from './types.ts'
import { isSurfaceKind } from './types.ts'

const COUNTER_FIELD: Record<GeoObjectKind, keyof GeoCounters> = {
  point: 'point',
  line: 'curve',
  polyline: 'curve',
  circle: 'curve',
  arc: 'curve',
  ellipse: 'curve',
  spline: 'curve',
  'planar-surface': 'surface',
  'extrude-surface': 'surface',
  'revolve-surface': 'surface',
  'loft-surface': 'surface',
  'sweep-surface': 'surface',
  'patch-surface': 'surface',
}

const ID_PREFIX: Record<GeoObjectKind, 'pt' | 'cv' | 'sf'> = {
  point: 'pt',
  line: 'cv',
  polyline: 'cv',
  circle: 'cv',
  arc: 'cv',
  ellipse: 'cv',
  spline: 'cv',
  'planar-surface': 'sf',
  'extrude-surface': 'sf',
  'revolve-surface': 'sf',
  'loft-surface': 'sf',
  'sweep-surface': 'sf',
  'patch-surface': 'sf',
}

const TWO_PI = Math.PI * 2

/** 圆/椭圆的缺省采样段数：64 段在屏幕尺寸下已经看不出折线。 */
const DEFAULT_CURVE_SEGMENTS = 64

/** 三点弧至少 8 段：再少会在 UI 上看出尖角，也影响长度近似的可信度。 */
const MIN_ARC_SEGMENTS = 8

/** 样条每两个拟合点之间至少 8 段细分（9 个采样点，含两端）。 */
const SPLINE_SUBDIVISIONS = 8

export function findGeoObject(document: ArchDocument, id: GeoObjectId): GeoObjectDef | undefined {
  return document.objects.find((object) => object.id === id)
}

export function findLayer(document: ArchDocument, id: GeoLayerId): LayerDef | undefined {
  return document.layers.find((layer) => layer.id === id)
}

/**
 * 对象所属图层。合法文档里一定找得到；返回 `undefined` 而不是抛错，是因为查询
 * 也用在“打开坏文档先看看”的只读路径上（校验器负责把缺失引用报出来）。
 */
export function objectLayer(document: ArchDocument, object: GeoObjectDef): LayerDef | undefined {
  return findLayer(document, object.layerId)
}

/** ByLayer 的结果：图层是权威值，对象级样式只能在其之上收紧/覆盖颜色。 */
export interface EffectiveGeoStyle {
  visible: boolean
  locked: boolean
  /** 对象颜色优先；都没有时不写键，表示交给主题。 */
  color?: string
}

/**
 * ByLayer 求值：
 * - visible = 图层可见 **且** 对象没有显式 `visible: false`（图层隐藏不可被对象“打开”）；
 * - locked  = 图层锁定 **或** 对象显式 `locked: true`（对象可单独加锁）；
 * - color   = 对象颜色优先，其次图层颜色；都没有 = 主题色。
 *
 * 图层缺失（坏文档）时按“可见、未锁定、无颜色”处理，避免只读路径崩掉。
 */
export function effectiveGeoStyle(
  document: ArchDocument,
  object: GeoObjectDef,
): EffectiveGeoStyle {
  const layer = objectLayer(document, object)
  const style = object.style
  const result: EffectiveGeoStyle = {
    visible: (layer?.visible ?? true) && style?.visible !== false,
    locked: (layer?.locked ?? false) || style?.locked === true,
  }
  const color = style?.color ?? layer?.color
  if (color !== undefined) result.color = color
  return result
}

export function isObjectVisible(document: ArchDocument, object: GeoObjectDef): boolean {
  return effectiveGeoStyle(document, object).visible
}

export function isObjectLocked(document: ArchDocument, object: GeoObjectDef): boolean {
  return effectiveGeoStyle(document, object).locked
}

/** 图层上的对象数（删除图层前的“是否在用”判定用，与可见性无关）。 */
export function layerObjectCount(document: ArchDocument, layerId: GeoLayerId): number {
  return document.objects.filter((object) => object.layerId === layerId).length
}

export function refsOf(object: GeoObjectDef): GeoObjectId[] {
  switch (object.kind) {
    case 'point':
      return []
    case 'line':
      return [object.start, object.end]
    case 'polyline':
      return [...object.points]
    case 'circle':
      return [object.center]
    case 'arc':
      return [object.start, object.through, object.end]
    case 'ellipse':
      return [object.center]
    case 'spline':
      return [...object.fitPoints]
    case 'planar-surface':
      return [object.origin, object.u, object.v]
    case 'extrude-surface':
    case 'revolve-surface':
      return [...object.profile]
    case 'loft-surface':
      return object.sections.flatMap((section) => [...section])
    case 'sweep-surface':
      // 扫掠体由轮廓沿路径生成；路径点是生成参数的来源，仍属于“被引用点”，
      // 删除保护必须把它算进来，否则删掉路径点后曲面会留下悬空引用。
      return [...object.profile, ...object.path]
    case 'patch-surface':
      return object.boundaries.flatMap((boundary) => [...boundary])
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

export function circleCenter(document: ArchDocument, def: GeoObjectDef): Vec3 | undefined {
  if (def.kind !== 'circle') return undefined
  return resolvePoint(document, def.center)
}

/**
 * 三点弧的坐标，顺序固定 `[start, through, end]`。
 * 返回数组而不是对象是为了和 `polylineVertices` 一样直接喂给采样/绘制循环。
 */
export function arcPoints(
  document: ArchDocument,
  def: GeoObjectDef,
): readonly [Vec3, Vec3, Vec3] | undefined {
  if (def.kind !== 'arc') return undefined
  const start = resolvePoint(document, def.start)
  const through = resolvePoint(document, def.through)
  const end = resolvePoint(document, def.end)
  if (start === undefined || through === undefined || end === undefined) return undefined
  return [start, through, end]
}

export interface GeoEllipseParams {
  center: Vec3
  /** 单位法向（文档里的 normal 允许非单位长度）。 */
  normal: Vec3
  majorRadius: number
  minorRadius: number
  rotation: number
}

export function ellipseParams(
  document: ArchDocument,
  def: GeoObjectDef,
): GeoEllipseParams | undefined {
  if (def.kind !== 'ellipse') return undefined
  const center = resolvePoint(document, def.center)
  if (center === undefined) return undefined
  const normal = normalizeVec(def.normal)
  if (normal === undefined) return undefined
  return {
    center,
    normal,
    majorRadius: def.majorRadius,
    minorRadius: def.minorRadius,
    rotation: def.rotation,
  }
}

/** 样条拟合点坐标（按 `fitPoints` 顺序）；缺失引用时返回 undefined。 */
export function splineFitPoints(document: ArchDocument, def: GeoObjectDef): Vec3[] | undefined {
  if (def.kind !== 'spline') return undefined
  const points: Vec3[] = []
  for (const ref of def.fitPoints) {
    const point = resolvePoint(document, ref)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

export interface GeoArcGeometry {
  center: Vec3
  radius: number
  /** 单位法向；弧从 start 到 end 按绕该法向的逆时针方向前进。 */
  normal: Vec3
  startAngle: number
  /** 圆心角，严格落在 (0, 2π)，且方向经过 through。 */
  sweep: number
}

/**
 * 三点定圆 + 三点定弧。实现要点：
 * 1. 圆心 = 三角形外心（用叉积求，避免 2D 投影带来的平面假设）；
 * 2. 法向取 `(through−start)×(end−start)`：这个方向天然让 start→through→end
 *    成为绕法向的逆时针顺序，因此 `sweep = normalize(endAngle − startAngle)`；
 * 3. 仍显式检查 through 落在 (0, sweep) 内，浮点噪声下若不在就翻转法向重算——
 *    几何上翻转后一定成立，这比返回一条反弧安全。
 * 四点共线/重合等退化输入返回 undefined，由校验器负责报错。
 */
export function arcGeometry(
  document: ArchDocument,
  def: GeoObjectDef,
): GeoArcGeometry | undefined {
  if (def.kind !== 'arc') return undefined
  const points = arcPoints(document, def)
  if (points === undefined) return undefined
  const [start, through, end] = points

  const ab = subtract(through, start)
  const ac = subtract(end, start)
  const rawNormal = cross(ab, ac)
  const rawNormalLength = length(rawNormal)
  // 与校验器的退化阈值同源：叉积长度不超过容差时，圆心在数值上不可信。
  if (!(rawNormalLength > document.tolerance)) return undefined

  // 外心：解 d·ab = |ab|²/2、d·ac = |ac|²/2（d = center − start）。
  const abLengthSq = dot(ab, ab)
  const acLengthSq = dot(ac, ac)
  const denominator = 2 * rawNormalLength * rawNormalLength
  const offset = scale(
    add(scale(cross(rawNormal, ab), acLengthSq), scale(cross(ac, rawNormal), abLengthSq)),
    1 / denominator,
  )
  const center = add(start, offset)
  const radius = length(offset)
  if (!(radius > document.tolerance)) return undefined

  const unitNormal = scale(rawNormal, 1 / rawNormalLength)
  const startVector = subtract(start, center)
  const throughVector = subtract(through, center)
  const endVector = subtract(end, center)

  for (const candidate of [unitNormal, scale(unitNormal, -1)]) {
    const basis = planeBasis(candidate)
    const startAngle = Math.atan2(dot(startVector, basis.v), dot(startVector, basis.u))
    const throughAngle = Math.atan2(dot(throughVector, basis.v), dot(throughVector, basis.u))
    const endAngle = Math.atan2(dot(endVector, basis.v), dot(endVector, basis.u))
    const sweep = normalizeAngle(endAngle - startAngle)
    const throughOffset = normalizeAngle(throughAngle - startAngle)
    if (sweep > 0 && throughOffset > 0 && throughOffset < sweep) {
      return { center, radius, normal: candidate, startAngle, sweep }
    }
  }
  return undefined
}

/**
 * 曲线采样：返回折线顶点，供包围盒、长度近似与（M2b 之前的）显示使用。
 *
 * - line/polyline：直接返回端点/顶点（闭合语义由 `closed` 字段单独表达）；
 * - circle/ellipse：缺省 64 段，闭合曲线首尾重复第一个点；
 * - arc：按 sweep 分配段数，至少 8 段；
 * - spline：Catmull-Rom（centripetal 参数化）过拟合点，每段 8 段细分。
 *
 * `maxSegments` 只影响圆弧/椭圆/圆的段数（样条固定细分，避免长样条采样爆炸）。
 * 非曲线对象或引用缺失时返回空数组——调用方用 `length === 0` 判断不可用。
 *
 * 这是**显示/长度近似**：M2b 内核接入 OCCT 后，精确曲线来自 `Geom_*`，
 * 这里保留为客户端快速路径，不参与 B-rep 拓扑。
 */
export function sampleCurve(
  document: ArchDocument,
  def: GeoObjectDef,
  maxSegments?: number,
): Vec3[] {
  switch (def.kind) {
    case 'line': {
      const endpoints = lineEndpoints(document, def)
      return endpoints === undefined ? [] : [endpoints.start, endpoints.end]
    }
    case 'polyline':
      return polylineVertices(document, def) ?? []
    case 'circle': {
      const center = resolvePoint(document, def.center)
      const normal = normalizeVec(def.normal)
      if (center === undefined || normal === undefined || !(def.radius > 0)) return []
      return sampleEllipse(center, normal, def.radius, def.radius, 0, segmentCount(maxSegments, DEFAULT_CURVE_SEGMENTS))
    }
    case 'arc': {
      const geometry = arcGeometry(document, def)
      if (geometry === undefined) return []
      const defaultSegments = Math.max(
        MIN_ARC_SEGMENTS,
        Math.ceil((geometry.sweep / TWO_PI) * DEFAULT_CURVE_SEGMENTS),
      )
      const segments =
        maxSegments === undefined
          ? defaultSegments
          : Math.max(MIN_ARC_SEGMENTS, segmentCount(maxSegments, defaultSegments))
      const basis = planeBasis(geometry.normal)
      const points: Vec3[] = []
      for (let index = 0; index <= segments; index += 1) {
        const angle = geometry.startAngle + (geometry.sweep * index) / segments
        points.push(pointOnEllipse(geometry.center, basis, geometry.radius, geometry.radius, 0, angle))
      }
      return points
    }
    case 'ellipse': {
      const params = ellipseParams(document, def)
      if (params === undefined) return []
      if (!(params.majorRadius > 0) || !(params.minorRadius > 0)) return []
      return sampleEllipse(
        params.center,
        params.normal,
        params.majorRadius,
        params.minorRadius,
        params.rotation,
        segmentCount(maxSegments, DEFAULT_CURVE_SEGMENTS),
      )
    }
    case 'spline':
      return sampleSpline(document, def)
    case 'point':
    case 'planar-surface':
    case 'extrude-surface':
    case 'revolve-surface':
    case 'loft-surface':
    case 'sweep-surface':
    case 'patch-surface':
      // 曲面不是曲线：生成曲面的采样/网格化由内核（M3）负责，文档层不近似。
      return []
  }
}

/**
 * 曲线长度（m）。line/polyline 是精确折线长度；circle/arc 有解析式；
 * ellipse 用 Ramanujan 近似（误差 < 1e-6 相对量级，M2 验收可接受）；
 * spline 按 `sampleCurve` 的折线长度（显示近似，M2b 由内核替换）。
 */
export function curveLength(document: ArchDocument, def: GeoObjectDef): number | undefined {
  switch (def.kind) {
    case 'line': {
      const endpoints = lineEndpoints(document, def)
      if (endpoints === undefined) return undefined
      return distance(endpoints.start, endpoints.end)
    }
    case 'polyline':
      return polylineLength(document, def)
    case 'circle': {
      const center = circleCenter(document, def)
      if (center === undefined) return undefined
      return TWO_PI * def.radius
    }
    case 'arc': {
      const geometry = arcGeometry(document, def)
      if (geometry === undefined) return undefined
      return geometry.radius * geometry.sweep
    }
    case 'ellipse': {
      const params = ellipseParams(document, def)
      if (params === undefined) return undefined
      return ellipseLength(params.majorRadius, params.minorRadius)
    }
    case 'spline': {
      const points = sampleCurve(document, def)
      if (points.length < 2) return undefined
      let total = 0
      for (let index = 1; index < points.length; index += 1) {
        const previous = points[index - 1]
        const current = points[index]
        if (previous === undefined || current === undefined) return undefined
        total += distance(previous, current)
      }
      return total
    }
    case 'point':
    case 'planar-surface':
    case 'extrude-surface':
    case 'revolve-surface':
    case 'loft-surface':
    case 'sweep-surface':
    case 'patch-surface':
      return undefined
  }
}

export function curveBounds(
  document: ArchDocument,
  def: GeoObjectDef,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfPoints(sampleCurve(document, def))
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

/**
 * 曲面的**控制点坐标**（不是生成后的曲面采样）。
 *
 * 返回形状按 kind 区分：
 * - `planar-surface`：四角（origin、u、origin+u+v、v，与 `surfaceCorners` 同序）；
 * - `extrude-surface` / `revolve-surface` / `sweep-surface`：`profile` 坐标
 *   （扫掠**不含**路径点：路径是生成参数，不是轮廓）；
 * - `loft-surface`：各截面坐标（`Vec3[][]`）；
 * - `patch-surface`：各边界折线坐标（`Vec3[][]`）；
 * - 非曲面 / 引用缺失：`undefined`。
 *
 * 曲面是否需要中间段、网格与精确 B-rep 由内核（M3）决定，文档层只解析引用，
 * 因此这里不返回任何插值点。
 */
export function surfaceProfilePoints(
  document: ArchDocument,
  def: GeoObjectDef,
): Vec3[] | Vec3[][] | undefined {
  switch (def.kind) {
    case 'planar-surface': {
      const corners = surfaceCorners(document, def)
      return corners === undefined ? undefined : [...corners]
    }
    case 'extrude-surface':
    case 'revolve-surface':
    case 'sweep-surface':
      return resolveRefs(document, def.profile)
    case 'loft-surface':
      return resolveRefLists(document, def.sections)
    case 'patch-surface':
      return resolveRefLists(document, def.boundaries)
    case 'point':
    case 'line':
    case 'polyline':
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'spline':
      return undefined
  }
}

/** 与内核 `GeoSurfaceSpec` **结构相同**的纯对象（kernel kind 用 planar/extrude/…）。 */
export type ResolvedGeoSurfaceSpec =
  | { kind: 'planar'; points: readonly Vec3[] }
  | { kind: 'extrude'; profile: readonly Vec3[]; vector: Vec3 }
  | {
      kind: 'revolve'
      profile: readonly Vec3[]
      axisOrigin: Vec3
      axisDirection: Vec3
      angle: number
    }
  | { kind: 'loft'; sections: readonly (readonly Vec3[])[] }
  | { kind: 'sweep'; profile: readonly Vec3[]; path: readonly Vec3[] }
  | { kind: 'patch'; boundaries: readonly (readonly Vec3[])[] }

/**
 * 文档曲面 → 内核 `GeoSurfaceSpec` 形状的解析结果，供 HTTP 与 UI 直接映射。
 *
 * `bio-geo` 不能 import `bio-solid`（依赖方向是 solid → geo），所以这里定义一份
 * 结构等价类型而不是复用内核类型；两边字段一旦分叉，HTTP 映射测试会先报出来。
 * 返回的数组与元组直接引用文档里的只读数据，调用方需要可写副本时自行复制。
 */
export function resolveSurfaceGeometry(
  document: ArchDocument,
  def: GeoObjectDef,
): ResolvedGeoSurfaceSpec | undefined {
  switch (def.kind) {
    case 'planar-surface': {
      const corners = surfaceCorners(document, def)
      return corners === undefined ? undefined : { kind: 'planar', points: [...corners] }
    }
    case 'extrude-surface': {
      const profile = resolveRefs(document, def.profile)
      return profile === undefined ? undefined : { kind: 'extrude', profile, vector: def.vector }
    }
    case 'revolve-surface': {
      const profile = resolveRefs(document, def.profile)
      return profile === undefined
        ? undefined
        : {
            kind: 'revolve',
            profile,
            axisOrigin: def.axisOrigin,
            axisDirection: def.axisDirection,
            angle: def.angle,
          }
    }
    case 'loft-surface': {
      const sections = resolveRefLists(document, def.sections)
      return sections === undefined ? undefined : { kind: 'loft', sections }
    }
    case 'sweep-surface': {
      const profile = resolveRefs(document, def.profile)
      const path = resolveRefs(document, def.path)
      return profile === undefined || path === undefined
        ? undefined
        : { kind: 'sweep', profile, path }
    }
    case 'patch-surface': {
      const boundaries = resolveRefLists(document, def.boundaries)
      return boundaries === undefined ? undefined : { kind: 'patch', boundaries }
    }
    case 'point':
    case 'line':
    case 'polyline':
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'spline':
      return undefined
  }
}

/** 按引用顺序解析点坐标；任一引用缺失就整体返回 undefined（不返回半份几何）。 */
function resolveRefs(
  document: ArchDocument,
  refs: readonly GeoObjectId[],
): Vec3[] | undefined {
  const points: Vec3[] = []
  for (const ref of refs) {
    const point = resolvePoint(document, ref)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

function resolveRefLists(
  document: ArchDocument,
  lists: readonly (readonly GeoObjectId[])[],
): Vec3[][] | undefined {
  const resolved: Vec3[][] = []
  for (const list of lists) {
    const points = resolveRefs(document, list)
    if (points === undefined) return undefined
    resolved.push(points)
  }
  return resolved
}

function boundsOfObjects(
  document: ArchDocument,
  includeObject: (object: GeoObjectDef) => boolean,
): { min: Vec3; max: Vec3 } | undefined {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point: Vec3): void => {
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  for (const object of document.objects) {
    if (!includeObject(object)) continue
    if (object.kind === 'point') {
      include(object.point)
      continue
    }
    if (isSurfaceKind(object.kind)) {
      // 曲面只纳入引用点（控制点网）：拉伸终点、旋转/扫掠/放样生成的中间段都是
      // 内核几何，文档层不采样。这里是“取景范围”，不是精确 B-rep 包围盒——
      // 精确值来自 M3 内核返回的 bounds。
      for (const ref of refsOf(object)) {
        const point = resolvePoint(document, ref)
        if (point !== undefined) include(point)
      }
      continue
    }
    for (const point of sampleCurve(document, object)) include(point)
  }
  if (!found) return undefined
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/**
 * 文档包围盒：**全部对象**（含隐藏/锁定图层），点 + 全部曲线。
 * 曲线用 `sampleCurve` 的顶点（圆/弧/椭圆/样条的极值不在引用点上，只看点会漏）。
 * 曲面纳入其**引用点**（轮廓/截面/边界/路径），不含拉伸终点与生成曲面的中间段；
 * 精确曲面包围盒以 M3 内核的 `bounds` 为准。
 *
 * 保持“全部对象”的语义：保存、导出、缩放到全部内容都不能因为图层隐藏而漏掉
 * 数据；视口的“缩放到可见”用 `visibleDocumentBounds`。
 */
export function documentBounds(
  document: ArchDocument,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfObjects(document, () => true)
}

/** 只统计 ByLayer 可见对象（含对象级 `visible:false` 的排除），供视口缩放/取景用。 */
export function visibleDocumentBounds(
  document: ArchDocument,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfObjects(document, (object) => isObjectVisible(document, object))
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
    layer: counters.layer,
  }
  next[field] += 1
  return next
}

/** 新图层 id：与对象 id 同一套“计数器 + 1”，删除图层不回收编号。 */
export function nextLayerId(counters: GeoCounters): GeoLayerId {
  return `ly-${counters.layer + 1}`
}

export function withLayerCounterBumped(counters: GeoCounters): GeoCounters {
  return {
    point: counters.point,
    curve: counters.curve,
    surface: counters.surface,
    layer: counters.layer + 1,
  }
}

// ---------------------------------------------------------------------------
// 向量与采样辅助（不导出：契约只暴露几何结果，不暴露中间算法）
// ---------------------------------------------------------------------------

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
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

function normalizeVec(vector: Vec3): Vec3 | undefined {
  const vectorLength = length(vector)
  if (!(vectorLength > 0)) return undefined
  return [vector[0] / vectorLength, vector[1] / vectorLength, vector[2] / vectorLength]
}

/**
 * 由法向构造右手正交基 (u, v, n)：优先拿 +Y 当参考轴，法向接近 ±Y 时改用 +X。
 * 这样 +Z 平面得到 u=+X、v=+Y（最常见的“俯视”约定），其余方向也保持确定性——
 * 同一文档反复读取必须得到同一组采样点，否则客户端会闪。
 */
function planeBasis(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = normalizeVec(normal)
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalizeVec(cross(reference, n)) ?? [1, 0, 0]
  const v = cross(n, u)
  return { u, v }
}

function normalizeAngle(angle: number): number {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

function segmentCount(maxSegments: number | undefined, fallback: number): number {
  if (maxSegments === undefined || !Number.isFinite(maxSegments)) return fallback
  return Math.max(3, Math.floor(maxSegments))
}

function pointOnEllipse(
  center: Vec3,
  basis: { u: Vec3; v: Vec3 },
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  angle: number,
): Vec3 {
  const cosRotation = Math.cos(rotation)
  const sinRotation = Math.sin(rotation)
  // 绕法向旋转后长轴方向 u' = cosθ·u + sinθ·v；短轴 v' = n × u'。
  const majorAxis = add(scale(basis.u, cosRotation), scale(basis.v, sinRotation))
  const minorAxis = cross(cross(basis.u, basis.v), majorAxis)
  return add(
    center,
    add(scale(majorAxis, majorRadius * Math.cos(angle)), scale(minorAxis, minorRadius * Math.sin(angle))),
  )
}

function sampleEllipse(
  center: Vec3,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  segments: number,
): Vec3[] {
  const basis = planeBasis(normal)
  const points: Vec3[] = []
  // 闭合曲线：0..segments 含首尾，共 segments 段、segments+1 个点。
  for (let index = 0; index <= segments; index += 1) {
    const angle = (TWO_PI * index) / segments
    points.push(pointOnEllipse(center, basis, majorRadius, minorRadius, rotation, angle))
  }
  return points
}

function sampleSpline(document: ArchDocument, def: GeoObjectDef): Vec3[] {
  if (def.kind !== 'spline') return []
  const fits = splineFitPoints(document, def)
  if (fits === undefined || fits.length < 2) return []
  const count = fits.length
  if (def.closed && count < 3) return []

  const points: Vec3[] = []
  const first = fits[0]
  if (first === undefined) return []
  points.push(first)

  const reflect = (pivot: Vec3, other: Vec3): Vec3 => [
    2 * pivot[0] - other[0],
    2 * pivot[1] - other[1],
    2 * pivot[2] - other[2],
  ]

  const spans = def.closed ? count : count - 1
  for (let index = 0; index < spans; index += 1) {
    const p1 = fits[index]
    const p2 = fits[(index + 1) % count]
    if (p1 === undefined || p2 === undefined) return []
    let p0: Vec3
    let p3: Vec3
    if (def.closed) {
      p0 = fits[(index - 1 + count) % count] ?? p1
      p3 = fits[(index + 2) % count] ?? p2
    } else {
      p0 = index === 0 ? reflect(p1, p2) : (fits[index - 1] ?? p1)
      p3 = index + 2 < count ? (fits[index + 2] ?? p2) : reflect(p2, p1)
    }
    for (let step = 1; step <= SPLINE_SUBDIVISIONS; step += 1) {
      points.push(catmullRomPoint(p0, p1, p2, p3, step / SPLINE_SUBDIVISIONS))
    }
  }
  return points
}

/**
 * Centripetal Catmull-Rom：参数间隔取距离的平方根，避免弦长差异大时过冲/打结。
 * 端点用镜像虚拟点，首末段不退化；重合点（距离 0）会得到 0/0，此时退回
 * 均匀 Catmull-Rom——校验器不禁止坐标重合的拟合点，这里不能抛错。
 */
function catmullRomPoint(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const d01 = Math.sqrt(distance(p0, p1))
  const d12 = Math.sqrt(distance(p1, p2))
  const d23 = Math.sqrt(distance(p2, p3))
  if (!(d12 > 0)) return [p1[0], p1[1], p1[2]]
  if (!(d01 > 0) || !(d23 > 0)) return uniformCatmullRom(p0, p1, p2, p3, t)

  const t0 = 0
  const t1 = d01
  const t2 = t1 + d12
  const t3 = t2 + d23
  const time = t1 + (t2 - t1) * t

  const a1 = add(scale(p0, (t1 - time) / (t1 - t0)), scale(p1, (time - t0) / (t1 - t0)))
  const a2 = add(scale(p1, (t2 - time) / (t2 - t1)), scale(p2, (time - t1) / (t2 - t1)))
  const a3 = add(scale(p2, (t3 - time) / (t3 - t2)), scale(p3, (time - t2) / (t3 - t2)))
  const b1 = add(scale(a1, (t2 - time) / (t2 - t0)), scale(a2, (time - t0) / (t2 - t0)))
  const b2 = add(scale(a2, (t3 - time) / (t3 - t1)), scale(a3, (time - t1) / (t3 - t1)))
  return add(scale(b1, (t2 - time) / (t2 - t1)), scale(b2, (time - t1) / (t2 - t1)))
}

function uniformCatmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t
  const t3 = t2 * t
  const axis = (index: 0 | 1 | 2): number => {
    const a = p0[index]
    const b = p1[index]
    const c = p2[index]
    const d = p3[index]
    return (
      0.5 * (-a + 3 * b - 3 * c + d) * t3 +
      0.5 * (2 * a - 5 * b + 4 * c - d) * t2 +
      0.5 * (-a + c) * t +
      b
    )
  }
  return [axis(0), axis(1), axis(2)]
}

/** Ramanujan 第二近似：相对误差约 1e-10 量级，足够 M2 验收的 1e-6。 */
function ellipseLength(majorRadius: number, minorRadius: number): number {
  const a = majorRadius
  const b = minorRadius
  const h = ((a - b) * (a - b)) / ((a + b) * (a + b))
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)))
}

function boundsOfPoints(points: readonly Vec3[]): { min: Vec3; max: Vec3 } | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of points) {
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}
