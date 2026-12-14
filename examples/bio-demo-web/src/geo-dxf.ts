/**
 * 三维 CAD 文档 ↔ DXF 的**纯转换层**（不碰 HTTP / 不加载 wasm）。
 *
 * ## 为什么单独一层
 *
 * DXF 的字节读写必须走 draft-rs 的 `draft_io`（`read_drawing` / `write_dxf`）。
 * 但"文档对象 ↔ DraftEntity"是纯粹的字段映射，放在这里就能在 Node 单测里
 * 逐条断言，不需要起服务、也不需要 wasm：
 *
 * ```text
 * ArchDocument ─ documentToDxf ─▶ {layers, entities, skipped, notes} ─▶ write_dxf ─▶ bytes
 * bytes ─ read_drawing ─▶ DraftDocument ─ draftToImportInputs ─▶ createObjects（一条 undo）
 * ```
 *
 * ## 支持的图元与**如实报告**的边界
 *
 * draft-rs 的写出只支持 line / circle / arc / polyline / polyline3d / point /
 * text / face3d / hatch，**没有 SPLINE / ELLIPSE**。因此：
 *
 *  - `nurbs-curve` 带 line / polyline / circle / arc 提示时写回对应原语（Z 通过
 *    `points3d` / `elevation` 保留）——曲线统一后初等曲线就是这个形态；
 *  - 椭圆 / 样条提示、自由 NURBS 与 trimmed / offset 采样成 `polyline3d` 写出，
 *    并在 `notes` 里说明是折线近似（不静默当成精确曲线）；
 *  - 点 / 曲面 / 网格 / 注释 / 块**不导出**，逐条进 `skipped` 并带原因。
 *
 * 导入侧额外扫描一次 DXF 的 ENTITIES 段补齐 SPLINE / ELLIPSE：有节点向量时
 * 落成 `nurbs-curve`（精确），只有拟合点时落成文档样条（过拟合点）。P326 起
 * draft-rs 已把两者读成 `spline` / `ellipse`（并给出控制网 / 中心长轴），两条
 * 路径都接受：新 kind 优先用队列里的原始扫描几何（与旧 wasm 输出行为一致），
 * `other` + 原始类型名的旧输出继续兜底。无法解析的 SPLINE、ELLIPSE、MTEXT、
 * DIMENSION、HATCH、INSERT 等都进 `skipped`。
 *
 * ## 单位
 *
 * 几何文档的单位固定是米（`ArchDocument.units === 'm'`）。导出写
 * `$INSUNITS = 6`（米）；导入按 `$INSUNITS` 换算，未知/缺省按米并给出 note，
 * **不猜**（猜错会让整张图缩放错误，比报错更难发现）。
 */

import {
  arcToNurbs,
  circleToNurbs,
  classifyNurbsCurve,
  ellipseToNurbs,
  lineToNurbs,
  planeBasis,
  polylineToNurbs,
  sampleCurve,
  splineToNurbs as fitPointsToNurbs,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCurvePrimitiveInput,
  GeoCurveShape,
  GeoNurbsCurveShape,
  GeoObjectDef,
  Vec3,
} from '@building-in-one/bio-geo'
import type { DraftEntity, DraftDocument } from '@building-in-one/bio-draft'

/* ───────────────────────────── 单位 ───────────────────────────── */

/** 导出写出的 `$INSUNITS`：6 = 米，与几何文档单位一致。 */
export const GEO_DXF_INSUNITS = 6

/** DXF `$INSUNITS` → 米。0 / 缺省按"无单位"处理，由调用方决定提示。 */
const INSUNITS_TO_METRES: Readonly<Record<number, number>> = Object.freeze({
  1: 0.0254, // 英寸
  2: 0.3048, // 英尺
  4: 0.001, // 毫米
  5: 0.01, // 厘米
  6: 1, // 米
  10: 0.9144, // 码
  14: 0.1, // 分米
  15: 10, // 十米
  16: 100, // 百米
  17: 1000, // 千米
})

/** 单位换算结果：`factor` 是"文件单位 → 米"的乘数。 */
export interface GeoDxfUnitScale {
  readonly ok: true
  readonly factor: number
  readonly insunits: number | null
  readonly note?: string
}

export interface GeoDxfUnitFailure {
  readonly ok: false
  readonly code: 'geo-dxf-units-unsupported'
  readonly message: string
}

export type GeoDxfUnitResolution = GeoDxfUnitScale | GeoDxfUnitFailure

/**
 * 解析 DXF 单位。
 *
 * - 声明了 `$INSUNITS` 且是已知值 → 返回原值 + 换算乘数；
 * - 缺省（0 = 无单位）→ 按米（几何文档单位），note 说明"文件未声明单位"；
 * - 未知枚举 → 失败（422），不猜。
 */
export function resolveDxfUnits(insunits: number | undefined): GeoDxfUnitResolution {
  if (insunits === undefined || insunits === 0 || insunits === null) {
    return {
      ok: true,
      factor: 1,
      insunits: null,
      note: 'DXF 未声明 $INSUNITS（0 = 无单位），按米导入；若图纸实际是毫米，请在原软件里设置单位后重新导出。',
    }
  }
  const factor = INSUNITS_TO_METRES[insunits]
  if (factor === undefined) {
    return {
      ok: false,
      code: 'geo-dxf-units-unsupported',
      message:
        `DXF 的 $INSUNITS=${insunits} 不在支持列表（1 英寸 / 2 英尺 / 4 毫米 / 5 厘米 / ` +
        '6 米 / 10 码 / 14 分米 / 15 十米 / 16 百米 / 17 千米）。' +
        '请先在原软件里把图纸单位改成支持的值，避免按错误比例导入。',
    }
  }
  return { ok: true, factor, insunits }
}

/* ───────────────────────────── 公共类型 ───────────────────────────── */

/** 一条没被转换的 DXF 实体（或没被导出的文档对象）。 */
export interface GeoDxfSkipped {
  /** 文档对象 id（导出侧）或 DXF 原始类型（导入侧，如 `SPLINE`）。 */
  readonly id?: string
  readonly kind: string
  readonly rawType?: string
  readonly layer?: string
  readonly reason: string
}

/** 导出统计（响应体展示 / 日志用）。 */
export interface GeoDxfExportStats {
  readonly objects: number
  readonly curves: number
  readonly exported: number
  readonly sampled: number
  readonly skipped: number
}

/** 导出转换结果：直接可交给 `draft_io.write_dxf` 的扁平 JSON。 */
export interface GeoDxfExport {
  readonly format: 'dxf'
  readonly filename: string
  readonly insunits: number
  readonly layers: readonly string[]
  readonly entities: readonly DraftEntity[]
  readonly stats: GeoDxfExportStats
  readonly skipped: readonly GeoDxfSkipped[]
  readonly notes: readonly string[]
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 } | null
}

/** 导入转换结果：`objects` 可以直接交给 `GeoStore.createObjects`。 */
export interface GeoDxfImport {
  readonly ok: true
  readonly objects: readonly GeoDxfCreateInput[]
  readonly layers: readonly string[]
  readonly skipped: readonly GeoDxfSkipped[]
  readonly notes: readonly string[]
  readonly insunits: number | null
  readonly unitFactor: number
  readonly stats: {
    readonly entities: number
    readonly imported: number
    readonly skipped: number
    readonly splines: number
    readonly blocks: number
  }
}

export interface GeoDxfImportFailure {
  readonly ok: false
  readonly code: 'geo-dxf-units-unsupported'
  readonly message: string
}

/* ───────────────────────────── 文档对象 → DXF ───────────────────────────── */

/**
 * 曲线 kind（有几何可导出的对象）；点/曲面/网格/注释不在此列。
 *
 * 曲线统一后只剩三种曲线 kind：`nurbs-curve` 是几何真值，trimmed/offset 是它
 * 上面的历史包装。初等曲线（线/折线/圆/弧）不再是 kind，而是 nurbs-curve 的
 * `primitive` 提示——导出按提示分派回 DXF 原语。
 */
const EXPORT_CURVE_KINDS: ReadonlySet<string> = new Set([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

/**
 * 一定按折线近似的曲线 kind（draft-rs 写不出原生图元）。
 *
 * nurbs-curve 不在这里：它先按 primitive 分派（line/polyline/circle/arc 精确
 * 写出），只有自由 NURBS / 椭圆 / 样条提示才退回采样，由 `usedSampled` 记账。
 */
const SAMPLED_KINDS: ReadonlySet<string> = new Set([
  'ellipse',
  'polycurve',
  'trimmed-curve',
  'offset-curve',
])

const EPS = 1e-9

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => isFiniteNumber(component))
  )
}

function vec(x: number, y: number, z: number): Vec3 {
  return [x, y, z]
}

function subtract(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ]
}

function lengthOf(value: Vec3): number {
  return Math.hypot(value[0], value[1], value[2])
}

function normalize(value: Vec3): Vec3 | undefined {
  const length = lengthOf(value)
  if (!(length > EPS)) return undefined
  return [value[0] / length, value[1] / length, value[2] / length]
}

function samePoint(left: Vec3, right: Vec3, tolerance = EPS): boolean {
  return (
    Math.abs(left[0] - right[0]) <= tolerance &&
    Math.abs(left[1] - right[1]) <= tolerance &&
    Math.abs(left[2] - right[2]) <= tolerance
  )
}

/**
 * OCS（对象坐标系）基向量：AutoCAD 的 Arbitrary Axis Algorithm。
 *
 * CIRCLE / ARC 的圆心与 LWPOLYLINE 的顶点都存 OCS；只按法向是 +Z 处理会在
 * 斜面上把圆写错位置。这里同时给导出（WCS→OCS）与导入（OCS→WCS）用。
 */
function ocsBasis(normalInput: Vec3): { ax: Vec3; ay: Vec3; az: Vec3 } {
  const normal = normalize(normalInput) ?? vec(0, 0, 1)
  const worldZ = vec(0, 0, 1)
  const worldY = vec(0, 1, 0)
  const rawAx =
    Math.abs(normal[0]) < 1 / 64 && Math.abs(normal[1]) < 1 / 64
      ? cross(worldY, normal)
      : cross(worldZ, normal)
  const ax = normalize(rawAx) ?? vec(1, 0, 0)
  const ay = normalize(cross(normal, ax)) ?? vec(0, 1, 0)
  return { ax, ay, az: normal }
}

function wcsToOcs(point: Vec3, basis: { ax: Vec3; ay: Vec3; az: Vec3 }): Vec3 {
  return [dot(point, basis.ax), dot(point, basis.ay), dot(point, basis.az)]
}

function ocsToWcs(
  x: number,
  y: number,
  z: number,
  basis: { ax: Vec3; ay: Vec3; az: Vec3 },
): Vec3 {
  return [
    basis.ax[0] * x + basis.ay[0] * y + basis.az[0] * z,
    basis.ax[1] * x + basis.ay[1] * y + basis.az[1] * z,
    basis.ax[2] * x + basis.ay[2] * y + basis.az[2] * z,
  ]
}

/** 图层 id → DXF 图层名；找不到/空名回退 `0`（DXF 默认层）。 */
function layerNameOf(document: ArchDocument, layerId: string): string {
  const layer = document.layers.find((candidate) => candidate.id === layerId)
  const name = layer?.name
  if (typeof name !== 'string' || name.trim() === '') return '0'
  return name
}

function entityBase(kind: DraftEntity['kind'], layer: string): {
  kind: DraftEntity['kind']
  rawType: string
  layer: string
} {
  const rawType =
    kind === 'line'
      ? 'LINE'
      : kind === 'circle'
        ? 'CIRCLE'
        : kind === 'arc'
          ? 'ARC'
          : kind === 'polyline'
            ? 'LWPOLYLINE'
            : kind === 'polyline3d'
              ? 'POLYLINE'
              : 'UNKNOWN'
  return { kind, rawType, layer }
}

/** 闭合曲线首尾重复时去掉末点；返回去重后的点与是否闭合。 */
function stripClosedTail(points: readonly Vec3[]): { points: Vec3[]; closed: boolean } {
  if (points.length >= 3) {
    const first = points[0]
    const last = points[points.length - 1]
    if (first !== undefined && last !== undefined && samePoint(first, last)) {
      return { points: points.slice(0, -1), closed: true }
    }
  }
  return { points: [...points], closed: false }
}

function flatPoints3d(points: readonly Vec3[]): number[] {
  const values: number[] = []
  for (const point of points) values.push(point[0], point[1], point[2])
  return values
}

/**
 * 采样曲线 → `polyline3d`（保留逐点 Z）。
 *
 * 用 `polyline3d` 而不是二维 `polyline`：采样曲线可能在空间里（斜平面上的圆、
 * 三维样条），LWPOLYLINE 只有一个 elevation，会把 Z 压平。
 */
function sampledPolylineEntity(
  document: ArchDocument,
  def: GeoObjectDef,
  layer: string,
): DraftEntity | { reason: string } {
  const points = sampleCurve(document, def, 256)
  if (points.length < 2) return { reason: '曲线采样不足两个点，无法导出为折线' }
  const stripped = stripClosedTail(points)
  return {
    ...entityBase('polyline3d', layer),
    points: [],
    points3d: flatPoints3d(stripped.points),
    closed: stripped.closed,
  }
}

/** 直线导出：两端点 + `points3d`（保留 Z）。 */
function lineEntityFromPoints(
  start: Vec3,
  end: Vec3,
  layer: string,
): DraftEntity | { reason: string } {
  if (!isVec3(start) || !isVec3(end)) return { reason: '直线端点坐标不完整' }
  if (samePoint(start, end)) return { reason: '直线两端点重合（文档校验本应拒绝）' }
  return {
    ...entityBase('line', layer),
    points: [start[0], start[1], end[0], end[1]],
    points3d: [start[0], start[1], start[2], end[0], end[1], end[2]],
  }
}

/**
 * 折线导出。
 *
 * 所有顶点 Z 相同时写二维 `polyline`（LWPOLYLINE + elevation，和原软件一致）；
 * Z 有变化时写 `polyline3d`（逐点 Z 不能丢）。
 */
function polylineEntityFromVertices(
  vertices: readonly Vec3[],
  closedInput: boolean,
  layer: string,
): DraftEntity | { reason: string } {
  if (!Array.isArray(vertices) || vertices.length < 2) {
    return { reason: '折线点数不足两个' }
  }
  const points = vertices.filter((point): point is Vec3 => isVec3(point))
  if (points.length !== vertices.length) return { reason: '折线含非法坐标' }
  const closed = closedInput === true
  const z = points[0]?.[2] ?? 0
  const flat = points.every((point) => Math.abs(point[2] - z) <= EPS)
  if (flat) {
    return {
      ...entityBase('polyline', layer),
      points: points.flatMap((point) => [point[0], point[1]]),
      points3d: flatPoints3d(points),
      elevation: z,
      closed,
    }
  }
  return {
    ...entityBase('polyline3d', layer),
    points: [],
    points3d: flatPoints3d(points),
    closed,
  }
}

/** 圆导出：OCS 圆心 + elevation + 法向，Z 与平面朝向都不丢。 */
function circleEntityFromParams(
  centerPoint: Vec3,
  normalInput: Vec3,
  radius: number,
  layer: string,
): DraftEntity | { reason: string } {
  if (!isVec3(centerPoint) || !isVec3(normalInput)) return { reason: '圆心/法向不完整' }
  const normal = normalize(normalInput)
  if (normal === undefined) return { reason: '圆法向为零向量' }
  if (!(isFiniteNumber(radius) && radius > 0)) return { reason: '圆半径无效' }
  const basis = ocsBasis(normal)
  const center = wcsToOcs(centerPoint, basis)
  return {
    ...entityBase('circle', layer),
    points: [center[0], center[1], radius],
    elevation: center[2],
    normal,
  }
}

/** 三点弧 → DXF ARC（圆心/半径/OCS 起止角 + 法向）。 */
function arcEntityFromPoints(
  start: Vec3,
  through: Vec3,
  end: Vec3,
  layer: string,
): DraftEntity | { reason: string } {
  if (!isVec3(start) || !isVec3(through) || !isVec3(end)) {
    return { reason: '弧的三点坐标不完整' }
  }
  const geometry = arcGeometryOf(start, through, end)
  if (geometry === undefined) return { reason: '三点共线/重合，无法确定圆弧' }
  const basis = ocsBasis(geometry.normal)
  const centerOcs = wcsToOcs(geometry.center, basis)
  const startVector = subtract(start, geometry.center)
  const startAngle = Math.atan2(dot(startVector, basis.ay), dot(startVector, basis.ax))
  // DXF ARC 的角是 OCS 内绕法向逆时针；geometry.normal 已按 start→through→end
  // 的逆时针方向选过，所以 end = start + sweep。
  const endAngle = startAngle + geometry.sweep
  return {
    ...entityBase('arc', layer),
    points: [centerOcs[0], centerOcs[1], geometry.radius, startAngle, endAngle],
    elevation: centerOcs[2],
    normal: geometry.normal,
  }
}

/** 圆参数弧（圆心/法向/半径/起止角）→ 三点后再走 DXF ARC 的 OCS 角。 */
function arcEntityFromParams(
  center: Vec3,
  normal: Vec3,
  radius: number,
  startAngle: number,
  endAngle: number,
  layer: string,
): DraftEntity | { reason: string } {
  const unitNormal = normalize(normal)
  if (unitNormal === undefined) return { reason: '弧法向为零向量' }
  if (!(radius > 0)) return { reason: '弧半径无效' }
  const basis = planeBasis(unitNormal)
  const pointAt = (angle: number): Vec3 => [
    center[0] + basis.u[0] * radius * Math.cos(angle) + basis.v[0] * radius * Math.sin(angle),
    center[1] + basis.u[1] * radius * Math.cos(angle) + basis.v[1] * radius * Math.sin(angle),
    center[2] + basis.u[2] * radius * Math.cos(angle) + basis.v[2] * radius * Math.sin(angle),
  ]
  const rawSweep = (endAngle - startAngle) % (Math.PI * 2)
  const sweep = rawSweep <= 0 ? rawSweep + Math.PI * 2 : rawSweep
  return arcEntityFromPoints(pointAt(startAngle), pointAt(startAngle + sweep / 2), pointAt(startAngle + sweep), layer)
}

/**
 * 三点弧的圆心/半径/sweep/法向。
 *
 * 与 `bio-geo` 的 `arcGeometry` 同口径，但这里只需要纯几何（不依赖文档引用），
 * 便于导出层单独测试。
 */
export function arcGeometryOf(
  start: Vec3,
  through: Vec3,
  end: Vec3,
):
  | { center: Vec3; radius: number; normal: Vec3; sweep: number }
  | undefined {
  const u = subtract(through, start)
  const v = subtract(end, start)
  const normal = normalize(cross(u, v))
  if (normal === undefined) return undefined
  // 外接圆圆心：解 |p-start|^2 = |p-through|^2 = |p-end|^2，p 在三点平面内。
  const u2 = dot(u, u)
  const v2 = dot(v, v)
  const uv = dot(u, v)
  const denominator = 2 * (u2 * v2 - uv * uv)
  if (Math.abs(denominator) <= EPS) return undefined
  // 外接圆圆心的重心式：alpha / beta 是沿 start→through / start→end 的系数。
  const alpha = (v2 * (u2 - uv)) / denominator
  const beta = (u2 * (v2 - uv)) / denominator
  const center: Vec3 = [
    start[0] + alpha * u[0] + beta * v[0],
    start[1] + alpha * u[1] + beta * v[1],
    start[2] + alpha * u[2] + beta * v[2],
  ]
  const radius = lengthOf(subtract(start, center))
  if (!(radius > EPS)) return undefined
  const basis = ocsBasis(normal)
  const angleOf = (point: Vec3): number => {
    const vector = subtract(point, center)
    return Math.atan2(dot(vector, basis.ay), dot(vector, basis.ax))
  }
  const startAngle = angleOf(start)
  const throughAngle = angleOf(through)
  const endAngle = angleOf(end)
  const positive = (angle: number): number => {
    const wrapped = angle % (Math.PI * 2)
    return wrapped < 0 ? wrapped + Math.PI * 2 : wrapped
  }
  const sweep = positive(endAngle - startAngle)
  const throughOffset = positive(throughAngle - startAngle)
  if (sweep <= EPS) return undefined
  if (!(throughOffset > 0 && throughOffset < sweep)) {
    // 法向选反了（through 不在 start→end 的逆时针区间）：翻转法向重来。
    const flipped = normalize([-normal[0], -normal[1], -normal[2]])
    if (flipped === undefined) return undefined
    const flippedBasis = ocsBasis(flipped)
    const flippedAngle = (point: Vec3): number => {
      const vector = subtract(point, center)
      return Math.atan2(dot(vector, flippedBasis.ay), dot(vector, flippedBasis.ax))
    }
    const flippedStart = flippedAngle(start)
    const flippedEnd = flippedAngle(end)
    const flippedSweep = positive(flippedEnd - flippedStart)
    if (flippedSweep <= EPS) return undefined
    return { center, radius, normal: flipped, sweep: flippedSweep }
  }
  return { center, radius, normal, sweep }
}

function bboxOfEntities(entities: readonly DraftEntity[]): GeoDxfExport['bbox'] {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const include = (x: number, y: number, z: number): void => {
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return
    min[0] = Math.min(min[0], x)
    min[1] = Math.min(min[1], y)
    min[2] = Math.min(min[2], z)
    max[0] = Math.max(max[0], x)
    max[1] = Math.max(max[1], y)
    max[2] = Math.max(max[2], z)
  }
  for (const entity of entities) {
    const points3d = entity.points3d
    if (Array.isArray(points3d)) {
      for (let index = 0; index + 2 < points3d.length; index += 3) {
        include(points3d[index] ?? 0, points3d[index + 1] ?? 0, points3d[index + 2] ?? 0)
      }
    }
    const points = entity.points
    if (entity.kind === 'circle' || entity.kind === 'arc') {
      const cx = points[0] ?? 0
      const cy = points[1] ?? 0
      const r = points[2] ?? 0
      include(cx - r, cy - r, entity.elevation ?? 0)
      include(cx + r, cy + r, entity.elevation ?? 0)
    } else if (entity.kind === 'line' && points.length >= 4) {
      include(points[0] ?? 0, points[1] ?? 0, points3d?.[2] ?? 0)
      include(points[2] ?? 0, points[3] ?? 0, points3d?.[5] ?? 0)
    }
  }
  if (!(min[0] <= max[0])) return null
  return { min: vec(min[0], min[1], min[2]), max: vec(max[0], max[1], max[2]) }
}

/** 一块未能导出的对象 → 可读原因（不含"导出失败"这种无信息量的话）。 */
function skipReasonOf(def: GeoObjectDef): string {
  switch (def.kind) {
    case 'point':
      return '点对象不导出：DXF 导入侧也没有把 POINT 映射成文档点（避免 round-trip 假承诺）'
    case 'block-definition':
      return '块定义不导出：它只是局部坐标库，不在模型空间'
    case 'block-instance':
      return '块实例（INSERT）不导出：draft-rs 的 write_dxf 不支持 INSERT，请先炸开'
    case 'mesh':
      return '三角网格不导出：DXF 曲线交换不承载网格'
    case 'linear-dimension':
    case 'text':
    case 'leader':
    case 'level':
      return '注释对象不导出：draft-rs 只写 TEXT（尺寸/引线/标高没有对应图元）'
    default:
      return `曲面/其他对象（${def.kind}）不导出：DXF 交换只走曲线`
  }
}

/**
 * 类型化曲线 → DXF 原语。
 *
 * draft-rs 写得出的只有 LINE / LWPOLYLINE / CIRCLE / ARC：
 * - line/polyline/arc 直接映射；
 * - ellipse/polycurve/自由 NURBS / trimmed/offset 没有对应原生图元，退回采样
 *   折线（调用方记 note，不静默当成精确曲线）。
 */
function typedCurveEntity(
  shape: GeoCurveShape,
  layer: string,
): DraftEntity | { reason: string } {
  switch (shape.kind) {
    case 'line':
      return lineEntityFromPoints(shape.start, shape.end, layer)
    case 'polyline':
      return polylineEntityFromVertices(shape.vertices, shape.closed, layer)
    case 'arc': {
      const sweep = shape.endAngle - shape.startAngle
      if (sweep >= Math.PI * 2 - 1e-9) {
        return circleEntityFromParams(shape.center, shape.normal, shape.radius, layer)
      }
      return arcEntityFromParams(
        shape.center,
        shape.normal,
        shape.radius,
        shape.startAngle,
        shape.endAngle,
        layer,
      )
    }
    case 'ellipse':
      return { reason: 'draft-rs 的 write_dxf 没有 ELLIPSE，椭圆按折线近似导出' }
    case 'polycurve':
      return { reason: 'draft-rs 的 write_dxf 不能表达复合曲线，按折线近似导出' }
    case 'nurbs-curve':
      return { reason: '自由 NURBS 没有对应 DXF 原语（draft-rs 不写 SPLINE），按折线近似导出' }
  }
}

/**
 * 文档 → DXF 扁平图元（纯函数）。
 *
 * @param document 当前几何文档（不修改）
 * @param options.filename 下载文件名；缺省 `model.dxf`
 */
export function documentToDxf(
  document: ArchDocument,
  options: { filename?: string } = {},
): GeoDxfExport {
  const entities: DraftEntity[] = []
  const skipped: GeoDxfSkipped[] = []
  const notes: string[] = []
  let curves = 0
  let sampled = 0

  for (const def of document.objects) {
    const layer = layerNameOf(document, def.layerId)
    if (!EXPORT_CURVE_KINDS.has(def.kind)) {
      skipped.push({ id: def.id, kind: def.kind, layer, reason: skipReasonOf(def) })
      continue
    }
    curves += 1
    let converted: DraftEntity | { reason: string }
    let usedSampled = false
    if (
      def.kind === 'line' ||
      def.kind === 'arc' ||
      def.kind === 'ellipse' ||
      def.kind === 'polyline' ||
      def.kind === 'polycurve'
    ) {
      // 类型化曲线逐类型映射；椭圆/复合曲线退回采样折线。
      converted = typedCurveEntity(def, layer)
      if ('reason' in converted) {
        converted = sampledPolylineEntity(document, def, layer)
        usedSampled = true
      }
    } else if (def.kind === 'nurbs-curve') {
      // 兼容旧文档：自由 NURBS 在容差内能识别成规范 typed 形时按类型写出，
      // 认不出（样条/一般 NURBS）才退回采样折线。
      const typed = classifyNurbsCurve(def)
      converted =
        typed === undefined
          ? { reason: '自由 NURBS 没有对应 DXF 原语' }
          : typedCurveEntity(typed, layer)
      if ('reason' in converted) {
        converted = sampledPolylineEntity(document, def, layer)
        usedSampled = true
      }
    } else {
      // trimmed/offset 是内核历史包装：文档层不重建几何，只能按折线近似。
      converted = sampledPolylineEntity(document, def, layer)
      usedSampled = true
    }
    if ('reason' in converted) {
      skipped.push({ id: def.id, kind: def.kind, layer, reason: converted.reason })
      continue
    }
    if (usedSampled || SAMPLED_KINDS.has(def.kind)) {
      sampled += 1
    }
    entities.push(converted)
  }

  if (sampled > 0) {
    notes.push(
      `${sampled} 条椭圆/样条提示、自由 NURBS 或修剪/偏移曲线按折线近似导出：draft-rs 的 ` +
        'write_dxf 不支持 SPLINE / ELLIPSE 图元，写折线是当前内核能给出的最接近表示（不是精确曲线）。',
    )
  }
  const layers = Array.isArray(document.layers)
    ? document.layers
        .map((layer) => layer.name)
        .filter((name): name is string => typeof name === 'string' && name.trim() !== '')
    : []
  if (layers.length === 0) layers.push('0')

  return {
    format: 'dxf',
    filename:
      typeof options.filename === 'string' && options.filename.trim() !== ''
        ? options.filename.trim()
        : 'model.dxf',
    insunits: GEO_DXF_INSUNITS,
    layers,
    entities,
    stats: {
      objects: document.objects.length,
      curves,
      exported: entities.length,
      sampled,
      skipped: skipped.length,
    },
    skipped,
    notes,
    bbox: bboxOfEntities(entities),
  }
}

/** 导出结果 → `draft_io.write_dxf` 的输入 JSON。 */
export function toDraftWriteJson(exported: GeoDxfExport): string {
  return JSON.stringify({
    layers: exported.layers,
    entities: exported.entities,
    insunits: exported.insunits,
  })
}

/* ───────────────────────────── DXF → 文档对象 ───────────────────────────── */

/**
 * 导入侧的创建输入：统一是 `nurbs-curve`（精确 NURBS）+ 可选旧 `primitive` 提示。
 *
 * v6 文档不落 `primitive`；转换层附上它只是为了兼容旧创建入参与可读性测试
 * （`GeoStore.createObjects` 只按几何落库）。类型由 `classifyNurbsCurve` 在需要
 * 时反推。
 */
export type GeoDxfCreateInput = {
  readonly kind: 'nurbs-curve'
  readonly degree: number
  readonly controlPoints: readonly Vec3[]
  readonly weights?: readonly number[]
  readonly knots: readonly number[]
  readonly multiplicities: readonly number[]
  readonly periodic: boolean
  /** 旧初等提示（创建入参）：store 会转成类型化曲线。 */
  readonly primitive?: GeoCurvePrimitiveInput
}

/** 原始 DXF 扫描到的 SPLINE（旧 wasm 只报 `other`；P326 起也用于新 kind 的统一转换）。 */
interface RawSpline {
  readonly fitPoints: readonly Vec3[]
  readonly controlPoints: readonly Vec3[]
  readonly degree: number
  readonly knots: readonly number[]
  readonly weights: readonly number[]
  readonly periodic: boolean
  readonly closed: boolean
}

/** 原始 DXF 扫描到的 ELLIPSE（旧 wasm 只报 `other`；P326 起也用于新 kind 的统一转换）。 */
interface RawEllipse {
  readonly center: Vec3
  readonly normal: Vec3
  /** 长轴端点相对圆心的向量（WCS，长度 = 长半轴）。 */
  readonly majorVector: Vec3
  /** 短轴 / 长轴（0,1)）。 */
  readonly ratio: number
  /** 参数域（0..2π 的整椭圆；子区间表示椭圆弧）。 */
  readonly startParam: number
  readonly endParam: number
}

interface RawDxfScan {
  readonly splines: readonly RawSpline[]
  readonly ellipses: readonly RawEllipse[]
  readonly inserts: readonly string[]
  readonly binary: boolean
}

function parseNumber(value: string): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parsePointGroups(
  codes: readonly (readonly [number, string])[],
  xCode: number,
  yCode: number,
  zCode: number,
): Vec3[] {
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  for (const [code, raw] of codes) {
    const value = parseNumber(raw)
    if (value === undefined) continue
    if (code === xCode) xs.push(value)
    else if (code === yCode) ys.push(value)
    else if (code === zCode) zs.push(value)
  }
  const count = Math.min(xs.length, ys.length, zs.length)
  const points: Vec3[] = []
  for (let index = 0; index < count; index += 1) {
    const x = xs[index]
    const y = ys[index]
    const z = zs[index]
    if (x === undefined || y === undefined || z === undefined) continue
    points.push([x, y, z])
  }
  return points
}

/**
 * 扫描 ASCII DXF 的 ENTITIES 段，补出 draft-rs 不解析的信息。
 *
 * 只做两件事：SPLINE 的控制点/拟合点/节点/权，以及 INSERT 的块名（用于
 * "文件里有多少块引用没导入"的如实报告）。其余实体仍以 draft-rs 的结果为准。
 * 二进制 DXF 直接返回空扫描（`binary: true`，由调用方写进 notes）。
 */
export function scanDxfEntities(bytes: Uint8Array): RawDxfScan {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  if (text.startsWith('AutoCAD Binary DXF')) {
    return { splines: [], ellipses: [], inserts: [], binary: true }
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  const pairs: [number, string][] = []
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number(lines[index]?.trim())
    if (!Number.isInteger(code)) continue
    pairs.push([code, lines[index + 1] ?? ''])
  }

  interface RawEntity {
    type: string
    codes: [number, string][]
  }
  const entities: RawEntity[] = []
  let section = ''
  let current: RawEntity | null = null
  for (let index = 0; index < pairs.length; index += 1) {
    const pair = pairs[index]
    if (pair === undefined) continue
    const [code, value] = pair
    if (code === 0 && value.trim() === 'SECTION') {
      const next = pairs[index + 1]
      if (next !== undefined && next[0] === 2) {
        section = next[1].trim()
        index += 1
      }
      current = null
      continue
    }
    if (code === 0 && value.trim() === 'ENDSEC') {
      section = ''
      current = null
      continue
    }
    if (code === 0) {
      if (section === 'ENTITIES') {
        current = { type: value.trim().toUpperCase(), codes: [] }
        entities.push(current)
      } else {
        current = null
      }
      continue
    }
    if (section === 'ENTITIES' && current !== null) current.codes.push(pair)
  }

  const splines: RawSpline[] = []
  const ellipses: RawEllipse[] = []
  const inserts: string[] = []
  for (const entity of entities) {
    if (entity.type === 'INSERT') {
      const name = entity.codes.find(([code]) => code === 2)?.[1]?.trim()
      inserts.push(name !== undefined && name !== '' ? name : '(未命名块)')
      continue
    }
    if (entity.type === 'ELLIPSE') {
      const ellipse = readRawEllipse(entity.codes)
      if (ellipse !== undefined) ellipses.push(ellipse)
      continue
    }
    if (entity.type !== 'SPLINE') continue
    const degreeCode = entity.codes.find(([code]) => code === 71)?.[1]
    const flagsCode = entity.codes.find(([code]) => code === 70)?.[1]
    const degree = degreeCode === undefined ? 3 : Number.parseInt(degreeCode, 10)
    const flags = flagsCode === undefined ? 0 : Number.parseInt(flagsCode, 10)
    const knots = entity.codes
      .filter(([code]) => code === 40)
      .map(([, raw]) => parseNumber(raw))
      .filter((value): value is number => value !== undefined)
    const weights = entity.codes
      .filter(([code]) => code === 41)
      .map(([, raw]) => parseNumber(raw))
      .filter((value): value is number => value !== undefined)
    const controlPoints = parsePointGroups(entity.codes, 10, 20, 30)
    const fitPoints = parsePointGroups(entity.codes, 11, 21, 31)
    splines.push({
      fitPoints,
      controlPoints,
      degree: Number.isFinite(degree) && degree >= 1 ? degree : 3,
      knots,
      weights,
      periodic: (flags & 2) !== 0,
      closed: (flags & 1) !== 0,
    })
  }
  return { splines, ellipses, inserts, binary: false }
}

/**
 * ELLIPSE 组码 → 原始几何：圆心 10/20/30、长轴端点 11/21/31、轴比 40、
 * 起止参数 41/42、法向 210/220/230。
 *
 * 与 CIRCLE/ARC 不同，ELLIPSE 的圆心/长轴按 DXF 规范就是 WCS，不用 OCS。
 */
function readRawEllipse(codes: readonly (readonly [number, string])[]): RawEllipse | undefined {
  const point = (xCode: number, yCode: number, zCode: number): Vec3 | undefined => {
    const x = codes.find(([code]) => code === xCode)
    const y = codes.find(([code]) => code === yCode)
    const z = codes.find(([code]) => code === zCode)
    if (x === undefined || y === undefined) return undefined
    const parsedX = parseNumber(x[1])
    const parsedY = parseNumber(y[1])
    const parsedZ = z === undefined ? 0 : parseNumber(z[1])
    if (parsedX === undefined || parsedY === undefined || parsedZ === undefined) return undefined
    return [parsedX, parsedY, parsedZ]
  }
  const center = point(10, 20, 30)
  const axis = point(11, 21, 31)
  if (center === undefined || axis === undefined) return undefined
  const ratioCode = codes.find(([code]) => code === 40)?.[1]
  const ratio = ratioCode === undefined ? 1 : parseNumber(ratioCode)
  if (ratio === undefined || !(ratio > 0 && ratio <= 1)) return undefined
  const startCode = codes.find(([code]) => code === 41)?.[1]
  const endCode = codes.find(([code]) => code === 42)?.[1]
  const startParam = startCode === undefined ? 0 : parseNumber(startCode)
  const endParam = endCode === undefined ? Math.PI * 2 : parseNumber(endCode)
  if (startParam === undefined || endParam === undefined) return undefined
  const normal = point(210, 220, 230) ?? vec(0, 0, 1)
  return {
    center,
    normal,
    majorVector: subtract(axis, center),
    ratio,
    startParam,
    endParam,
  }
}

/** 节点值列表 → {knots, multiplicities}（重复值合并）。 */
export function knotsToMultiplicities(
  rawKnots: readonly number[],
): { knots: number[]; multiplicities: number[] } | undefined {
  if (rawKnots.length < 2) return undefined
  const knots: number[] = []
  const multiplicities: number[] = []
  for (const knot of rawKnots) {
    if (!isFiniteNumber(knot)) return undefined
    const lastIndex = knots.length - 1
    if (lastIndex >= 0 && knots[lastIndex] === knot) {
      multiplicities[lastIndex] = (multiplicities[lastIndex] ?? 1) + 1
    } else {
      knots.push(knot)
      multiplicities.push(1)
    }
  }
  // 节点必须严格升序（重复值已在上面合并）。
  for (let index = 1; index < knots.length; index += 1) {
    if (!((knots[index] ?? 0) > (knots[index - 1] ?? 0))) return undefined
  }
  return { knots, multiplicities }
}

function scalePoint(point: Vec3, factor: number): [number, number, number] {
  return [point[0] * factor, point[1] * factor, point[2] * factor]
}

/** 一条曲线几何 → 导入创建输入（统一 nurbs-curve）；失败给可读原因。 */
function nurbsInput(
  shape: GeoNurbsCurveShape | undefined,
  reason: string,
  primitive?: GeoCurvePrimitiveInput,
): GeoDxfCreateInput | { reason: string } {
  if (shape === undefined) return { reason }
  // 旧创建入参带 primitive：能精确识别的规范 NURBS 顺手附上提示（store 会忽略它、
  // 只按几何落库；这里的提示用于转换层测试与旧客户端兼容）。
  const hint =
    primitive ??
    (() => {
      const typed = classifyNurbsCurve(shape)
      return typed === undefined ? undefined : primitiveInputOf(typed)
    })()
  return {
    kind: 'nurbs-curve',
    degree: shape.degree,
    controlPoints: [...shape.controlPoints],
    ...(shape.weights === undefined ? {} : { weights: [...shape.weights] }),
    knots: [...shape.knots],
    multiplicities: [...shape.multiplicities],
    periodic: shape.periodic,
    ...(hint === undefined ? {} : { primitive: hint }),
  }
}

/** 类型化曲线 → 旧创建入参（DXF 导入统一走 nurbs-curve + primitive）。 */
function primitiveInputOf(shape: GeoCurveShape): GeoCurvePrimitiveInput | undefined {
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: shape.start, end: shape.end }
    case 'polyline':
      return { kind: 'polyline', vertices: shape.vertices, closed: shape.closed }
    case 'arc': {
      const sweep = shape.endAngle - shape.startAngle
      if (sweep >= Math.PI * 2 - 1e-9) {
        return { kind: 'circle', center: shape.center, normal: shape.normal, radius: shape.radius }
      }
      return {
        kind: 'arc',
        center: shape.center,
        normal: shape.normal,
        radius: shape.radius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
    }
    case 'ellipse': {
      const basis = planeBasis(shape.normal)
      const rotation = Math.atan2(
        shape.xAxis[0] * basis.v[0] + shape.xAxis[1] * basis.v[1] + shape.xAxis[2] * basis.v[2],
        shape.xAxis[0] * basis.u[0] + shape.xAxis[1] * basis.u[1] + shape.xAxis[2] * basis.u[2],
      )
      return {
        kind: 'ellipse',
        center: shape.center,
        normal: shape.normal,
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        rotation,
      }
    }
    default:
      return undefined
  }
}

/**
 * 一个 SPLINE（有控制点 + 节点）→ 精确 `nurbs-curve`。
 *
 * 控制点/节点/权就是 DXF 里的几何真值，直接落文档；能分类出初等曲线时附
 * 派生提示（DXF SPLINE 一般不会恰好是 Catmull-Rom，所以多数没有提示）。
 */
function rawSplineToNurbs(
  spline: RawSpline,
  unitFactor: number,
): GeoDxfCreateInput | { reason: string } {
  const poles = spline.controlPoints
  if (poles.length < spline.degree + 1) {
    return { reason: 'SPLINE 控制点数少于 degree+1，无法构造 NURBS' }
  }
  const combined = knotsToMultiplicities(spline.knots)
  if (combined === undefined) {
    return { reason: 'SPLINE 节点向量缺失或不是严格升序，无法构造 NURBS' }
  }
  const { knots, multiplicities } = combined
  const total = multiplicities.reduce((sum, value) => sum + value, 0)
  const expected = spline.periodic
    ? poles.length + (multiplicities[0] ?? 0)
    : poles.length + spline.degree + 1
  if (total !== expected) {
    return {
      reason:
        `SPLINE 节点重数之和 ${total} 与控制点数 ${poles.length} / degree ${spline.degree} ` +
        `不匹配（应为 ${expected}），无法构造 NURBS`,
    }
  }
  const weights =
    spline.weights.length === poles.length && spline.weights.every((value) => value > 0)
      ? spline.weights
      : undefined
  const scaled = poles.map((point) => vec(...scalePoint(point, unitFactor)))
  // 文档校验器拒绝重复极点；先在这里判掉，避免整批导入被一条坏 SPLINE 拖垮。
  for (let index = 0; index < scaled.length; index += 1) {
    for (let other = index + 1; other < scaled.length; other += 1) {
      const left = scaled[index]
      const right = scaled[other]
      if (left !== undefined && right !== undefined && samePoint(left, right)) {
        return { reason: 'SPLINE 控制点重复（文档要求同一极点只出现一次）' }
      }
    }
  }
  const shape: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree: spline.degree,
    controlPoints: scaled,
    knots: [...knots],
    multiplicities: [...multiplicities],
    periodic: spline.periodic,
    ...(weights === undefined ? {} : { weights: [...weights] }),
  }
  const typed = classifyNurbsCurve(shape)
  const primitive = typed === undefined ? undefined : primitiveInputOf(typed)
  return nurbsInput(shape, 'SPLINE 无法构造 NURBS', primitive)
}

/** 只有拟合点的 SPLINE → 向心 Catmull-Rom NURBS（Stage 1 构造器，提示 spline）。 */
function fitSplineToNurbs(
  spline: RawSpline,
  unitFactor: number,
): GeoDxfCreateInput | { reason: string } {
  const fitPoints = spline.fitPoints.map((point) => vec(...scalePoint(point, unitFactor)))
  if (fitPoints.length < 2) return { reason: 'SPLINE 没有可用的拟合点' }
  const closed = spline.closed
  if (closed && fitPoints.length < 3) return { reason: '闭合 SPLINE 至少需要 3 个拟合点' }
  for (let index = 0; index < fitPoints.length; index += 1) {
    const point = fitPoints[index]
    if (point === undefined) continue
    for (let other = index + 1; other < fitPoints.length; other += 1) {
      const candidate = fitPoints[other]
      if (candidate !== undefined && samePoint(point, candidate)) {
        return { reason: 'SPLINE 拟合点重复（文档要求同一拟合点只出现一次）' }
      }
    }
  }
  return nurbsInput(
    fitPointsToNurbs(fitPoints, closed),
    'SPLINE 的拟合点无法构造向心样条（相邻点重合）',
    { kind: 'spline', fitPoints, closed },
  )
}

/** ELLIPSE（整椭圆）→ 周期有理二次 NURBS，`rotation` 按 planeBasis(normal) 解释。 */
function rawEllipseToNurbs(
  ellipse: RawEllipse,
  unitFactor: number,
): GeoDxfCreateInput | { reason: string } {
  const normal = normalize(ellipse.normal)
  if (normal === undefined) return { reason: 'ELLIPSE 法向为零向量' }
  const majorLength = lengthOf(ellipse.majorVector)
  const majorRadius = majorLength * unitFactor
  const minorRadius = majorRadius * ellipse.ratio
  if (!(majorRadius > EPS) || !(minorRadius > EPS)) return { reason: 'ELLIPSE 长/短半轴无效' }
  // 只有整椭圆能落成 ellipse 提示（ellipse 提示表示整条椭圆）；参数域子区间是
  // 椭圆弧，文档没有对应的初等提示，明确跳过而不是伪造。
  const sweep = ellipse.endParam - ellipse.startParam
  if (Math.abs(sweep - Math.PI * 2) > 1e-9) {
    return { reason: 'ELLIPSE 是椭圆弧（参数域不是整圈），当前只导入整椭圆' }
  }
  const basis = planeBasis(normal)
  const majorDirection = normalize(ellipse.majorVector)
  if (majorDirection === undefined) return { reason: 'ELLIPSE 长轴向量为零' }
  const rotation = Math.atan2(dot(majorDirection, basis.v), dot(majorDirection, basis.u))
  const center = vec(...scalePoint(ellipse.center, unitFactor))
  return nurbsInput(
    ellipseToNurbs(center, normal, majorRadius, minorRadius, rotation),
    'ELLIPSE 参数退化（长短轴/法向非法）',
  )
}

/** 去掉连续重复点（DXF 里常见），并给出闭合标志。 */
function dedupeConsecutive(points: readonly Vec3[]): Vec3[] {
  const result: Vec3[] = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (last !== undefined && samePoint(last, point)) continue
    result.push(point)
  }
  return result
}

/** 折线/多段线导入；重复点会先清理，清理后不满足约束就整条跳过。 */
function polylineImport(
  points: readonly Vec3[],
  closedInput: boolean,
  unitFactor: number,
): GeoDxfCreateInput | { reason: string } {
  let points3d = dedupeConsecutive(points)
  let closed = closedInput
  if (closed && points3d.length >= 2) {
    const first = points3d[0]
    const last = points3d[points3d.length - 1]
    if (first !== undefined && last !== undefined && samePoint(first, last)) {
      points3d = points3d.slice(0, -1)
    }
  }
  const scaled = points3d.map((point) => vec(...scalePoint(point, unitFactor)))
  if (scaled.length < 2) return { reason: '折线少于两个不同顶点' }
  if (closed && scaled.length < 3) {
    // 2 点闭合等于原路折返；转成开放折线并留给 note 说明，而不是伪造面积语义。
    closed = false
  }
  for (let index = 0; index < scaled.length; index += 1) {
    const point = scaled[index]
    if (point === undefined) continue
    for (let other = index + 1; other < scaled.length; other += 1) {
      const candidate = scaled[other]
      if (candidate !== undefined && samePoint(point, candidate)) {
        return { reason: '折线含非连续的重复顶点（文档校验不允许）' }
      }
    }
  }
  return nurbsInput(polylineToNurbs(scaled, closed), '折线顶点无法构造一次 NURBS')
}

function points3dOf(entity: DraftEntity): Vec3[] {
  const raw = entity.points3d
  if (Array.isArray(raw) && raw.length >= 6 && raw.length % 3 === 0) {
    const points: Vec3[] = []
    for (let index = 0; index + 2 < raw.length; index += 3) {
      const x = raw[index]
      const y = raw[index + 1]
      const z = raw[index + 2]
      if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return []
      points.push(vec(x, y, z))
    }
    return points
  }
  return []
}

/**
 * 导入：`DraftDocument` → 文档创建输入（一条批量创建 = 一条 undo）。
 *
 * `bytes` 是原始 DXF（可选）：给出时用 {@link scanDxfEntities} 补 SPLINE 与块
 * 引用计数；不给时 SPLINE 只能报告为 skipped（draft-rs 不给几何）。
 */
export function draftToImportInputs(
  draft: DraftDocument,
  options: { bytes?: Uint8Array } = {},
): GeoDxfImport | GeoDxfImportFailure {
  const units = resolveDxfUnits(draft.insunits)
  if (units.ok !== true) return units
  const unitFactor = units.factor
  const raw =
    options.bytes === undefined
      ? ({ splines: [], ellipses: [], inserts: [], binary: false } as RawDxfScan)
      : scanDxfEntities(options.bytes)
  const splineQueue = [...raw.splines]
  const ellipseQueue = [...raw.ellipses]
  const entities = draft.entities()

  const objects: GeoDxfCreateInput[] = []
  const skipped: GeoDxfSkipped[] = []
  const notes: string[] = []
  if (units.note !== undefined) notes.push(units.note)
  if (raw.binary) {
    notes.push('二进制 DXF：无法补充扫描 SPLINE/INSERT，未支持实体以 draft-rs 的报告为准。')
  }

  const layers = new Set<string>()
  let splines = 0
  for (const entity of entities) {
    const layer = typeof entity.layer === 'string' && entity.layer !== '' ? entity.layer : '0'
    layers.add(layer)
    const base = { kind: entity.kind, rawType: entity.rawType, layer }
    const skip = (reason: string): void => {
      skipped.push({ ...base, reason })
    }

    if (entity.kind === 'line') {
      const points3d = points3dOf(entity)
      const raw: Vec3[] =
        points3d.length >= 2
          ? points3d
          : [
              [entity.points[0] ?? 0, entity.points[1] ?? 0, 0],
              [entity.points[2] ?? 0, entity.points[3] ?? 0, 0],
            ]
      const start = raw[0]
      const end = raw[1]
      if (start === undefined || end === undefined) {
        skip('LINE 坐标不足')
        continue
      }
      const scaledStart = vec(...scalePoint(start, unitFactor))
      const scaledEnd = vec(...scalePoint(end, unitFactor))
      if (samePoint(scaledStart, scaledEnd)) {
        skip('LINE 两端点重合')
        continue
      }
      const line = nurbsInput(lineToNurbs(scaledStart, scaledEnd), 'LINE 端点无法构造一次 NURBS')
      if ('reason' in line) {
        skip(line.reason)
        continue
      }
      objects.push(line)
      continue
    }

    if (entity.kind === 'polyline' || entity.kind === 'polyline3d') {
      let source = points3dOf(entity)
      if (source.length === 0) {
        const flat = entity.points
        const converted: Vec3[] = []
        for (let index = 0; index + 1 < flat.length; index += 2) {
          const x = flat[index]
          const y = flat[index + 1]
          if (!isFiniteNumber(x) || !isFiniteNumber(y)) continue
          converted.push(vec(x, y, entity.elevation ?? 0))
        }
        source = converted
      }
      // LWPOLYLINE 顶点在 OCS 里（带挤出方向）；POLYLINE3D 的顶点本来就是 WCS。
      if (entity.kind === 'polyline' && isVec3(entity.normal)) {
        const normal = normalize(entity.normal)
        if (normal !== undefined) {
          const basis = ocsBasis(normal)
          source = source.map((point) => ocsToWcs(point[0], point[1], point[2], basis))
        }
      }
      if (source.length === 0) {
        skip(`${entity.rawType} 没有可用顶点`)
        continue
      }
      if (
        Array.isArray(entity.bulges) &&
        entity.bulges.some((bulge) => isFiniteNumber(bulge) && Math.abs(bulge) > EPS)
      ) {
        notes.push(
          `${entity.rawType} 图元含 bulge 弧段：CAD3D 折线只存直线段，已按顶点折线导入（弧段被拉直）。`,
        )
      }
      const converted = polylineImport(source, entity.closed === true, unitFactor)
      if ('reason' in converted) {
        skip(converted.reason)
        continue
      }
      objects.push(converted)
      continue
    }

    if (entity.kind === 'circle' || entity.kind === 'arc') {
      const normal = isVec3(entity.normal) ? normalize(entity.normal) : vec(0, 0, 1)
      if (normal === undefined) {
        skip(`${entity.rawType} 的挤出方向为零向量`)
        continue
      }
      const basis = ocsBasis(normal)
      const center = ocsToWcs(
        entity.points[0] ?? 0,
        entity.points[1] ?? 0,
        entity.elevation ?? 0,
        basis,
      )
      const radius = entity.points[2] ?? 0
      if (!(isFiniteNumber(radius) && radius > EPS)) {
        skip(`${entity.rawType} 半径无效`)
        continue
      }
      const scaledCenter = vec(...scalePoint(center, unitFactor))
      const scaledRadius = radius * unitFactor
      if (entity.kind === 'circle') {
        const circle = nurbsInput(
          circleToNurbs(scaledCenter, normal, scaledRadius),
          'CIRCLE 半径/法向无法构造周期有理二次 NURBS',
        )
        if ('reason' in circle) {
          skip(circle.reason)
          continue
        }
        objects.push(circle)
        continue
      }
      const startAngle = entity.points[3] ?? 0
      const endAngle = entity.points[4] ?? 0
      const rawSweep = endAngle - startAngle
      const sweep = ((rawSweep % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
      if (!(sweep > EPS)) {
        skip('ARC 起止角相同（零扫掠）')
        continue
      }
      const pointAt = (angle: number): Vec3 => {
        const offsetX = Math.cos(angle) * radius
        const offsetY = Math.sin(angle) * radius
        return [
          center[0] + basis.ax[0] * offsetX + basis.ay[0] * offsetY,
          center[1] + basis.ax[1] * offsetX + basis.ay[1] * offsetY,
          center[2] + basis.ax[2] * offsetX + basis.ay[2] * offsetY,
        ]
      }
      const arcNormal = planeBasis(normal)
      const startPoint = pointAt(startAngle)
      const endPoint = pointAt(startAngle + sweep)
      const startVector = subtract(startPoint, center)
      const endVector = subtract(endPoint, center)
      // DXF 的起止角相对 OCS 基；`arcToNurbs` 的角相对 `planeBasis(normal)`。
      const nurbsStartAngle = Math.atan2(dot(startVector, arcNormal.v), dot(startVector, arcNormal.u))
      const nurbsEndAngle = Math.atan2(dot(endVector, arcNormal.v), dot(endVector, arcNormal.u))
      const arc = nurbsInput(
        arcToNurbs(
          vec(...scalePoint(center, unitFactor)),
          normal,
          scaledRadius,
          nurbsStartAngle,
          nurbsEndAngle,
        ),
        'ARC 圆心/半径无法构造有理二次 NURBS',
      )
      if ('reason' in arc) {
        skip(arc.reason)
        continue
      }
      objects.push(arc)
      continue
    }

    if (entity.kind === 'spline' || (entity.kind === 'other' && entity.rawType === 'SPLINE')) {
      const rawSpline = splineQueue.shift()
      if (rawSpline === undefined) {
        skip('SPLINE 几何不可得：draft-rs 没有给出控制网，且原始扫描未找到对应实体')
        continue
      }
      const fit = fitSplineToNurbs(rawSpline, unitFactor)
      if (!('reason' in fit)) {
        objects.push(fit)
        splines += 1
        continue
      }
      const nurbs = rawSplineToNurbs(rawSpline, unitFactor)
      if ('reason' in nurbs) {
        skip(`${fit.reason}；${nurbs.reason}`)
        continue
      }
      objects.push(nurbs)
      splines += 1
      notes.push('SPLINE 无拟合点，已按控制点 + 节点向量落成精确 NURBS 曲线。')
      continue
    }

    if (entity.kind === 'ellipse' || (entity.kind === 'other' && entity.rawType === 'ELLIPSE')) {
      const rawEllipse = ellipseQueue.shift()
      if (rawEllipse === undefined) {
        skip('ELLIPSE 几何不可得：draft-rs 没有给出中心/长轴，且原始扫描未找到对应实体')
        continue
      }
      const converted = rawEllipseToNurbs(rawEllipse, unitFactor)
      if ('reason' in converted) {
        skip(converted.reason)
        continue
      }
      objects.push(converted)
      continue
    }

    if (entity.kind === 'other') {
      skip(
        `${entity.rawType} 未支持：draft-rs 只把它归为 other，没有可用的扁平几何；` +
          '需要该实体时请先在原 CAD 里炸开/转换为 LINE/LWPOLYLINE/CIRCLE/ARC。',
      )
      continue
    }

    skip(`${entity.rawType} 不导入：当前只转换曲线（LINE/LWPOLYLINE/POLYLINE/CIRCLE/ARC/SPLINE/ELLIPSE）。`)
  }

  if (raw.inserts.length > 0) {
    const names = [...new Set(raw.inserts)].slice(0, 8).join('、')
    notes.push(
      `文件含 ${raw.inserts.length} 个 INSERT 块引用（${names}${raw.inserts.length > 8 ? '…' : ''}）` +
        '，未导入：draft-rs 不解析块内几何，块实例也没有 DXF 曲线表示；请先在原 CAD 里炸开。',
    )
  }
  if (layers.size > 0) {
    const listed = [...layers].slice(0, 12).join('、')
    notes.push(
      `DXF 图层（${listed}${layers.size > 12 ? '…' : ''}）未映射成文档图层：` +
        '导入对象全部落在当前图层；需要分层请在导入后新建图层并分配。',
    )
  }

  return {
    ok: true,
    objects,
    layers: [...layers],
    skipped,
    notes: [...new Set(notes)],
    insunits: units.insunits,
    unitFactor,
    stats: {
      entities: entities.length,
      imported: objects.length,
      skipped: skipped.length,
      splines,
      blocks: raw.inserts.length,
    },
  }
}
