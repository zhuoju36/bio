import { t } from './i18n.js'
/**
 * 轴线曲线的**纯几何变换**（AXMOVE / AXROTATE / AXMIRROR 的计算内核）。
 *
 * 不 import three / DOM / store：命令 provider 在 Node 单测里可以逐条钉住
 * "一条曲线经过平移 / 旋转 / 镜像之后每个字段变成什么"，视口只负责提示与
 * 落点，HTTP 只负责把结果一次批量写回。
 *
 * ## 支持范围
 *
 * 与 ADR-0070 的曲线白名单逐项一致：`line` / `polyline` / `arc` / `ellipse` /
 * `nurbs-curve` / `polycurve`。`polycurve` **递归**变换各段并原样保留
 * `segmentDomains`、`continuity`、`closed`、`parameterization`；NURBS **只**
 * 变换控制点，权重 / 节点 / 重数 / degree / periodic 一律不动（否则曲线形状
 * 会被悄悄改掉）。
 *
 * ## 世界口径
 *
 * - 平移 / 旋转都在世界坐标（米、Z 向上）。旋转轴固定为**过基点的世界 Z 轴**，
 *   角度为正 = 绕 +Z 逆时针（右手系，与 `bio-geo` 的角度口径一致）。
 * - 镜像线是**世界 XY 平面内**由两点确定的直线；反射后 **Z 保持**（等价于对
 *   过该直线、法向水平的竖直平面做镜像）。这是轴网最常见的"沿 X / Y 轴镜像"
 *   语义，不会把模型翻到另一个标高。
 * - 反射是反手变换。为了保持曲线自身的右手帧（`normal × xAxis = 平面内 +角度
 *   方向`），conic 的 `normal` 取**镜像后再取反**、`xAxis` 取镜像向量，角度
 *   区间保持不变：这样 `center + cosθ·xAxis + sinθ·(normal×xAxis)` 恰好是原
 *   点的镜像，起止角不用重算。镜像两次 `normal` 与 `xAxis` 回到原值。
 *
 * ## 失败形状
 *
 * 输入非有限、未知曲线类型、零长度镜像轴 / 共点、polycurve 某一段失败时
 * 一律返回 `{error: string}`，**不抛异常**——命令层把它变成一条中文提示，
 * 不会写半条轴。
 */

/** 几何容差（米）：重叠点 / 零长度轴判定，与 `axis-draw.js` 同量级。 */
export const AXES_TRANSFORM_TOLERANCE = 1e-9

/** 支持的曲线类型（与 ADR-0070 §2 的白名单一致）。 */
export const AXES_TRANSFORM_KINDS = Object.freeze([
  'line',
  'polyline',
  'arc',
  'ellipse',
  'nurbs-curve',
  'polycurve',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 只接受 3 个有限数；畸形返回 undefined（不抛）。 */
export function finitePoint(value) {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  return value.every((component) => finiteNumber(component) !== undefined)
    ? [value[0], value[1], value[2]]
    : undefined
}

function pointOrError(value, label) {
  const point = finitePoint(value)
  return point === undefined ? { error: t('struct.auto.f7ef49f412', { p0: label }) } : { point }
}

function fail(error) {
  return { error }
}

/** 逐项变换点列；同一份代码给控制点 / 折线顶点 / 线段端点复用。 */
function mapPoints(points, transform) {
  if (!Array.isArray(points)) return fail(t('struct.auto.02022e2d6f'))
  const output = []
  for (const [index, point] of points.entries()) {
    const normalized = finitePoint(point)
    if (normalized === undefined) return fail(t('struct.auto.7f9c15c518', { p0: index + 1 }))
    output.push(transform(normalized))
  }
  return { points: output }
}

function kindOf(curve) {
  return isRecord(curve) && typeof curve.kind === 'string' ? curve.kind : undefined
}

function unsupported(curve) {
  const kind = kindOf(curve)
  return fail(
    t('struct.auto.7db89bc9a8', { p0: kind === undefined ? String(curve?.kind ?? '?') : kind }) +
      t('struct.auto.e4a9a28692', { p0: AXES_TRANSFORM_KINDS.join(' / ') }),
  )
}

/** 方向归一化（反射 / 旋转法向用）；零向量返回 undefined。 */
function unitVector(vector) {
  const point = finitePoint(vector)
  if (point === undefined) return undefined
  const length = Math.hypot(point[0], point[1], point[2])
  if (!(length > 0)) return undefined
  return [point[0] / length, point[1] / length, point[2] / length]
}

/**
 * `bio-geo` `planeBasis(normal).u` 的同一口径（缺省 xAxis 时角度 0 的参考轴）。
 *
 * 这里只用来在"曲线原本没写 xAxis"时把旋转 / 镜像后的参考轴**显式化**，
 * 保证变换结果仍与原几何逐点一致；不是另造一套曲线口径。
 */
export function defaultXAxis(normal) {
  const unit = unitVector(normal)
  if (unit === undefined) return undefined
  const reference = Math.abs(unit[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const cross = [
    reference[1] * unit[2] - reference[2] * unit[1],
    reference[2] * unit[0] - reference[0] * unit[2],
    reference[0] * unit[1] - reference[1] * unit[0],
  ]
  return unitVector(cross)
}

/* ─────────────────────────── 平移 ─────────────────────────── */

/** 平移一条曲线（Z 一起平移）；失败返回 `{error}`。 */
export function translateCurve(curve, delta) {
  const shift = pointOrError(delta, t('struct.auto.507e96a87e'))
  if (shift.error !== undefined) return shift
  const [dx, dy, dz] = shift.point
  const move = (point) => [point[0] + dx, point[1] + dy, point[2] + dz]
  switch (kindOf(curve)) {
    case 'line': {
      const start = finitePoint(curve.start)
      const end = finitePoint(curve.end)
      if (start === undefined || end === undefined) return fail(t('struct.auto.2f2a5abc83'))
      return { curve: { ...curve, start: move(start), end: move(end) } }
    }
    case 'polyline': {
      const mapped = mapPoints(curve.vertices, move)
      return mapped.error !== undefined ? mapped : { curve: { ...curve, vertices: mapped.points } }
    }
    case 'arc':
    case 'ellipse': {
      const center = finitePoint(curve.center)
      if (center === undefined) return fail(t('struct.auto.5a0ada01c1'))
      return { curve: { ...curve, center: move(center) } }
    }
    case 'nurbs-curve': {
      const mapped = mapPoints(curve.controlPoints, move)
      return mapped.error !== undefined
        ? mapped
        : { curve: { ...curve, controlPoints: mapped.points } }
    }
    case 'polycurve': {
      if (!Array.isArray(curve.segments)) return fail(t('struct.auto.c82301f9bb'))
      const segments = []
      for (const [index, segment] of curve.segments.entries()) {
        const result = translateCurve(segment, delta)
        if (result.error !== undefined) return fail(t('struct.auto.e64a68af3b', { p0: index + 1, p1: result.error }))
        segments.push(result.curve)
      }
      // segmentDomains / continuity / closed / parameterization 原样保留。
      return { curve: { ...curve, segments } }
    }
    default:
      return unsupported(curve)
  }
}

/* ─────────────────────────── 旋转 ─────────────────────────── */

/**
 * 绕**过 `center` 的世界 Z 轴**旋转 `angleRad`（正 = 逆时针，右手系）。
 * 失败返回 `{error}`。
 */
export function rotateCurve(curve, center, angleRad) {
  const pivot = pointOrError(center, t('struct.auto.82d3650032'))
  if (pivot.error !== undefined) return pivot
  const angle = finiteNumber(angleRad)
  if (angle === undefined) return fail(t('struct.auto.0a6ee4c269'))
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const [cx, cy] = pivot.point
  const rotatePoint = (point) => {
    const dx = point[0] - cx
    const dy = point[1] - cy
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos, point[2]]
  }
  const rotateVector = (vector) => {
    const unit = finitePoint(vector)
    if (unit === undefined) return undefined
    return [unit[0] * cos - unit[1] * sin, unit[0] * sin + unit[1] * cos, unit[2]]
  }
  /** conic 的帧：显式 xAxis 或原缺省参考轴；两者都随几何一起转。 */
  const rotatedAxis = (shape) => {
    const normal = rotateVector(shape.normal)
    if (normal === undefined) return fail(t('struct.auto.afe7887be4'))
    const base = shape.xAxis === undefined ? defaultXAxis(shape.normal) : finitePoint(shape.xAxis)
    if (base === undefined) return fail(t('struct.auto.0e7abd275b'))
    const xAxis = rotateVector(base)
    if (xAxis === undefined) return fail(t('struct.auto.b163ccd24a'))
    return { normal, xAxis }
  }
  switch (kindOf(curve)) {
    case 'line': {
      const start = finitePoint(curve.start)
      const end = finitePoint(curve.end)
      if (start === undefined || end === undefined) return fail(t('struct.auto.2f2a5abc83'))
      return { curve: { ...curve, start: rotatePoint(start), end: rotatePoint(end) } }
    }
    case 'polyline': {
      const mapped = mapPoints(curve.vertices, rotatePoint)
      return mapped.error !== undefined ? mapped : { curve: { ...curve, vertices: mapped.points } }
    }
    case 'arc':
    case 'ellipse': {
      const center = finitePoint(curve.center)
      if (center === undefined) return fail(t('struct.auto.5a0ada01c1'))
      const frame = rotatedAxis(curve)
      if (frame.error !== undefined) return frame
      // 几何整体刚性旋转：参考轴随之旋转，角度区间不变。
      return {
        curve: {
          ...curve,
          center: rotatePoint(center),
          normal: frame.normal,
          xAxis: frame.xAxis,
        },
      }
    }
    case 'nurbs-curve': {
      const mapped = mapPoints(curve.controlPoints, rotatePoint)
      return mapped.error !== undefined
        ? mapped
        : { curve: { ...curve, controlPoints: mapped.points } }
    }
    case 'polycurve': {
      if (!Array.isArray(curve.segments)) return fail(t('struct.auto.c82301f9bb'))
      const segments = []
      for (const [index, segment] of curve.segments.entries()) {
        const result = rotateCurve(segment, pivot.point, angle)
        if (result.error !== undefined) return fail(t('struct.auto.e64a68af3b', { p0: index + 1, p1: result.error }))
        segments.push(result.curve)
      }
      return { curve: { ...curve, segments } }
    }
    default:
      return unsupported(curve)
  }
}

/* ─────────────────────────── 镜像 ─────────────────────────── */

/**
 * 对**世界 XY 平面内过 `p1` / `p2` 的直线**做镜像；Z 保持。失败返回 `{error}`。
 *
 * 反射矩阵：`q' = q - 2 ((q - p1)·n) n`，`n` 是直线在 XY 内的单位法向。
 * 方向向量（normal / xAxis）用同一个反射（不平移）。
 */
export function mirrorCurve(curve, p1, p2) {
  const from = pointOrError(p1, t('struct.auto.5320457e50'))
  if (from.error !== undefined) return from
  const to = pointOrError(p2, t('struct.auto.2c3a268a32'))
  if (to.error !== undefined) return to
  const dx = to.point[0] - from.point[0]
  const dy = to.point[1] - from.point[1]
  const length = Math.hypot(dx, dy)
  if (!(length > AXES_TRANSFORM_TOLERANCE)) {
    return fail(t('struct.auto.fc6f545a28'))
  }
  const nx = -dy / length
  const ny = dx / length
  const reflectPoint = (point) => {
    const offsetX = point[0] - from.point[0]
    const offsetY = point[1] - from.point[1]
    const projection = offsetX * nx + offsetY * ny
    return [point[0] - 2 * projection * nx, point[1] - 2 * projection * ny, point[2]]
  }
  const reflectVector = (vector) => {
    const unit = finitePoint(vector)
    if (unit === undefined) return undefined
    const projection = unit[0] * nx + unit[1] * ny
    return [unit[0] - 2 * projection * nx, unit[1] - 2 * projection * ny, unit[2]]
  }
  /**
   * 反手变换后的 conic 帧：`normal' = -reflect(normal)`、`xAxis' = reflect(xAxis)`。
   * 这样 `normal' × xAxis' = reflect(normal × xAxis)`，原角度 θ 的镜像点仍在
   * θ 处，起止角不变。
   */
  const mirroredFrame = (shape) => {
    const normal = reflectVector(shape.normal)
    if (normal === undefined) return fail(t('struct.auto.afe7887be4'))
    const base = shape.xAxis === undefined ? defaultXAxis(shape.normal) : finitePoint(shape.xAxis)
    if (base === undefined) return fail(t('struct.auto.0e7abd275b'))
    const xAxis = reflectVector(base)
    if (xAxis === undefined) return fail(t('struct.auto.b163ccd24a'))
    return { normal: [-normal[0], -normal[1], -normal[2]], xAxis }
  }
  switch (kindOf(curve)) {
    case 'line': {
      const start = finitePoint(curve.start)
      const end = finitePoint(curve.end)
      if (start === undefined || end === undefined) return fail(t('struct.auto.2f2a5abc83'))
      return { curve: { ...curve, start: reflectPoint(start), end: reflectPoint(end) } }
    }
    case 'polyline': {
      const mapped = mapPoints(curve.vertices, reflectPoint)
      return mapped.error !== undefined ? mapped : { curve: { ...curve, vertices: mapped.points } }
    }
    case 'arc':
    case 'ellipse': {
      const center = finitePoint(curve.center)
      if (center === undefined) return fail(t('struct.auto.5a0ada01c1'))
      const frame = mirroredFrame(curve)
      if (frame.error !== undefined) return frame
      return {
        curve: {
          ...curve,
          center: reflectPoint(center),
          normal: frame.normal,
          xAxis: frame.xAxis,
        },
      }
    }
    case 'nurbs-curve': {
      const mapped = mapPoints(curve.controlPoints, reflectPoint)
      return mapped.error !== undefined
        ? mapped
        : { curve: { ...curve, controlPoints: mapped.points } }
    }
    case 'polycurve': {
      if (!Array.isArray(curve.segments)) return fail(t('struct.auto.c82301f9bb'))
      const segments = []
      for (const [index, segment] of curve.segments.entries()) {
        const result = mirrorCurve(segment, from.point, to.point)
        if (result.error !== undefined) return fail(t('struct.auto.e64a68af3b', { p0: index + 1, p1: result.error }))
        segments.push(result.curve)
      }
      return { curve: { ...curve, segments } }
    }
    default:
      return unsupported(curve)
  }
}
