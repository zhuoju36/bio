/**
 * 多边形 → 三角形（**耳切法**，ear clipping）。
 *
 * ## 为什么自己写
 *
 * 需要的是"把一个共面简单多边形拆成不重叠三角形，并保证**面积和等于原面积**"。
 * 这是耳切法的教科书能力（O(n²)，n 是边界顶点数；导入场景的轮廓通常几十个点）。
 * 引入一个三维三角化依赖（earcut / poly2tri）要先把三维点投到平面上、再处理
 * 依赖的孔洞语义，而 P6.2 **明确不支持带洞区域**（第一环 + 拒绝 islands），
 * 依赖的能力一半用不上、一半不能用。所以这里用最小的成熟算法（耳切是 CAD
 * 领域最常用的一类），并对每一条几何前提显式校验——这些校验比三角化本身更重要，
 * 因为"三角化了一个自交多边形"不会报错，只会给出几块面积和不对的三角形。
 *
 * ## 几何前提（不满足就**拒绝**，不做近似）
 *
 *  1. **至少 3 个不同顶点**、相邻顶点不重合、零长度边不存在；
 *  2. **共面**（容差见 {@link COPLANAR_TOLERANCE}）：不共面的轮廓不是一块面，
 *     投影后的三角形面积和会与真实面积不符；
 *  3. **简单多边形**（边只在相邻处相接）：自交（"8"字形）的耳切结果会互相重叠，
 *     面积和大于原面积；
 *  4. 面积非零（共线 / 退化）。
 *
 * ## 报错口径
 *
 * 返回 `{ ok: false, reason }` 而不是抛异常：导入是"跳过这个图元、报告原因"的
 * 场景，一个坏轮廓不该中断整张图纸的导入。
 */

/** 三维点（米）。与 `bio-struct-analysis` 的 `Point3` 同形，这里不引入包依赖。 */
type Point3 = readonly [number, number, number]

/**
 * 共面容差（米）：到拟合平面的最大距离。
 *
 * 取绝对 1e-6 m（1 µm）而不是相对值：面导入的坐标已经换算到米，1 µm 是
 * CAD 尾差量级；真实有厚度的曲面（地形三角网）不会落在这个量级里。
 */
export const COPLANAR_TOLERANCE = 1e-6

/**
 * 面积退化容差（相对）：`|A| ≤ RELATIVE_AREA_TOLERANCE × 特征边长²` 视为零面积。
 *
 * 与导数 / 校验层同一口径（`member-corners-degenerate` 用 1e-12）：完全共线的
 * 浮点坐标算出的面积通常不是精确 0，而是 ~1e-17 量级的残差。
 */
export const RELATIVE_AREA_TOLERANCE = 1e-12

/** 三角化成功：`triangles` 是按原顺序切出的三角形（每个 3 个点），面积和 = 原多边形。 */
export interface TriangulationOk {
  readonly ok: true
  readonly triangles: readonly (readonly [Point3, Point3, Point3])[]
  /** 原多边形面积（m²，正数）。 */
  readonly area: number
}

/** 三角化失败：`code` 是稳定的机器可读码（导入报告的分类键），`reason` 可读。 */
export interface TriangulationFailure {
  readonly ok: false
  readonly code:
    | 'polygon-too-short'
    | 'polygon-degenerate'
    | 'polygon-non-planar'
    | 'polygon-not-simple'
    | 'polygon-triangulation-failed'
  readonly reason: string
}

export type TriangulationResult = TriangulationOk | TriangulationFailure

type Vec3 = readonly [number, number, number]

function sub(a: Point3, b: Point3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function normalOf(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  return cross(sub(b, a), sub(c, a))
}

function lengthOf(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

/** 点到过 `origin`、法向 `normal` 的平面的距离。 */
function planeDistance(point: Point3, origin: Point3, normal: Vec3, normalLength: number): number {
  return Math.abs(dot(sub(point, origin), normal)) / normalLength
}

/** Newell 法向（未归一化，`|N| = 2×面积`）。 */
function newellNormal(points: readonly Point3[]): Vec3 {
  const origin = points[0]
  if (origin === undefined) return [0, 0, 0]
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const corner = points[index]
    const next = points[(index + 1) % points.length]
    if (corner === undefined || next === undefined) continue
    const a = sub(corner, origin)
    const b = sub(next, origin)
    const c = cross(a, b)
    nx += c[0]
    ny += c[1]
    nz += c[2]
  }
  return [nx, ny, nz]
}

/** 二维叉积（`(b−a) × (c−a)` 的 z 分量）：> 0 逆时针。 */
interface Vec2 {
  readonly x: number
  readonly y: number
}

function cross2(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** 线段 `a1a2` 与 `b1b2` 是否**真相交**（含共线重叠，不含仅在端点相接）。 */
function segmentsProperlyIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
  const d1 = cross2(b1, b2, a1)
  const d2 = cross2(b1, b2, a2)
  const d3 = cross2(a1, a2, b1)
  const d4 = cross2(a1, a2, b2)
  // 严格异号 = 真相交；任何一端落在另一条线上都当作"相接"（简单多边形的
  // 顶点相接是合法的，这里只需识别"穿过去"的自交）。
  const opposite = (left: number, right: number): boolean =>
    (left > 0 && right < 0) || (left < 0 && right > 0)
  return opposite(d1, d2) && opposite(d3, d4)
}

/**
 * 把三维多边形投影到它自己的平面上，得到二维坐标。
 *
 * 用 Newell 法向构造正交基：`e1` 取任意与法向不平行的方向（取与法向最小分量的
 * 轴叉积，避免退化），`e2 = n × e1`。投影保持面积（基是单位正交的）。
 */
function projectToPlane(
  points: readonly Point3[],
  normal: Vec3,
): { readonly projected: readonly Vec2[]; readonly normal: Vec3 } {
  const normalLength = lengthOf(normal)
  const n: Vec3 = [normal[0] / normalLength, normal[1] / normalLength, normal[2] / normalLength]
  // 与法向最不平行的坐标轴（分量绝对值最小的那个）用来构造第一个基向量。
  const absolute: [number, number, number] = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])]
  let axis = 0
  if (absolute[1] < absolute[axis]!) axis = 1
  if (absolute[2] < absolute[axis]!) axis = 2
  const seed: Vec3 = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1]
  const e1Raw = cross(n, seed)
  const e1Length = lengthOf(e1Raw)
  const e1: Vec3 = [e1Raw[0] / e1Length, e1Raw[1] / e1Length, e1Raw[2] / e1Length]
  const e2 = cross(n, e1)
  const origin = points[0] ?? [0, 0, 0]
  const projected = points.map((point) => {
    const delta = sub(point, origin)
    return { x: dot(delta, e1), y: dot(delta, e2) }
  })
  return { projected, normal: n }
}

/** 简单多边形的有符号面积（二维，逆时针为正）。 */
function signedArea2(projected: readonly Vec2[]): number {
  let total = 0
  for (let index = 0; index < projected.length; index += 1) {
    const current = projected[index]!
    const next = projected[(index + 1) % projected.length]!
    total += current.x * next.y - next.x * current.y
  }
  return total / 2
}

/** 平面多边形校验成功：`area` 是原多边形面积（m²，正数）。 */
export interface PolygonOk {
  readonly ok: true
  readonly area: number
  /** 投影到自身平面后的二维坐标（耳切用；调用方通常不需要）。 */
  readonly projected: readonly Vec2[]
  /** 逆时针化后的顶点顺序是否与输入一致（`true` = 输入已经是逆时针）。 */
  readonly counterClockwise: boolean
}

export type PolygonCheckResult = PolygonOk | TriangulationFailure

/**
 * 校验"这是一块合法的平面简单多边形"（**不做三角化**）。
 *
 * 三条面来源（闭合多段线 / 3DFACE / HATCH 单环）里，3 / 4 个角点的轮廓**不经过**
 * 三角化，但它们同样必须是合法面：自交四边形（"8" 字形）、共线、不共面都得
 * 在同一处判掉。把前提收在 `triangulatePolygon` 与这里共用的一个函数里，
 * 避免"四角面没做自交检查、三角化面做了"这种按顶点数分叉的口径。
 */
export function validatePlanarPolygon(points: readonly Point3[]): PolygonCheckResult {
  if (points.length < 3) {
    return {
      ok: false,
      code: 'polygon-too-short',
      reason: `轮廓只有 ${points.length} 个顶点：面至少需要 3 个角点。`,
    }
  }

  // ── 0. 逐点合法性 + 相邻重合 ────────────────────────────────
  let edgeScale = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!
    const next = points[(index + 1) % points.length]!
    if (
      !Number.isFinite(current[0]) ||
      !Number.isFinite(current[1]) ||
      !Number.isFinite(current[2])
    ) {
      return {
        ok: false,
        code: 'polygon-degenerate',
        reason: `轮廓第 ${index + 1} 个顶点不是有限数；无法建面。`,
      }
    }
    const length = lengthOf(sub(next, current))
    if (!Number.isFinite(length) || length <= 0) {
      return {
        ok: false,
        code: 'polygon-degenerate',
        reason:
          `轮廓第 ${index + 1} 与第 ${((index + 1) % points.length) + 1} 个顶点重合` +
          '（零长度边）：面单元会退化。请在图纸里删掉重复顶点。',
      }
    }
    if (length > edgeScale) edgeScale = length
  }

  // ── 1. 平面法向：取第一组不共线的连续三点 ─────────────────────
  // **不能**直接用 Newell 法向：自交多边形（"8" 字形 / 蝴蝶结）的 Newell 和
  // 恰好为零，会被误判成"共线退化"——用户看到的原因就不对了。用一组真实顶点
  // 定的平面先做共面 / 简单性检查，面积另外用 Newell 和算。
  const newell = newellNormal(points)
  const newellLength = lengthOf(newell)
  if (!Number.isFinite(newellLength)) {
    return {
      ok: false,
      code: 'polygon-degenerate',
      reason: '轮廓法向计算出非有限值；请检查坐标是否溢出。',
    }
  }
  let planeNormal: Vec3 | undefined
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!
    const b = points[(index + 1) % points.length]!
    const c = points[(index + 2) % points.length]!
    const candidate = normalOf(a, b, c)
    if (lengthOf(candidate) > RELATIVE_AREA_TOLERANCE * edgeScale * edgeScale) {
      planeNormal = candidate
      break
    }
  }
  if (planeNormal === undefined) {
    return {
      ok: false,
      code: 'polygon-degenerate',
      reason:
        `轮廓面积为零（2×面积 = ${newellLength}，最长边 ${edgeScale} m）：` +
        '所有顶点共线或重合，建不出一块面。',
    }
  }
  const planeNormalLength = lengthOf(planeNormal)
  for (const [index, point] of points.entries()) {
    const distance = planeDistance(point, points[0]!, planeNormal, planeNormalLength)
    if (distance > COPLANAR_TOLERANCE) {
      return {
        ok: false,
        code: 'polygon-non-planar',
        reason:
          `轮廓不共面：第 ${index + 1} 个顶点离拟合平面 ${distance} m` +
          `（容差 ${COPLANAR_TOLERANCE} m）。三角面 / 四角面要求平面几何；` +
          '曲面请先在 CAD 里剖分成平面片（P6.3 的网格编辑器也不改变这条前提）。',
      }
    }
  }

  const { projected } = projectToPlane(points, planeNormal)

  // ── 2. 简单多边形（自交 → 拒绝）───────────────────────────────
  const count = projected.length
  for (let i = 0; i < count; i += 1) {
    const a1 = projected[i]!
    const a2 = projected[(i + 1) % count]!
    for (let j = i + 1; j < count; j += 1) {
      // 相邻边共享顶点，是合法相接；间隔一条的边也不构成自交（首尾相邻同理）。
      if (j === i || (j + 1) % count === i || (i + 1) % count === j) continue
      const b1 = projected[j]!
      const b2 = projected[(j + 1) % count]!
      if (segmentsProperlyIntersect(a1, a2, b1, b2)) {
        return {
          ok: false,
          code: 'polygon-not-simple',
          reason:
            `轮廓自交（第 ${i + 1}–${((i + 1) % count) + 1} 段与第 ${j + 1}–${((j + 1) % count) + 1} 段相交）：` +
            '自交多边形的三角化结果会互相重叠，面积和大于原面积，不是一块合法的面。' +
            '请在 CAD 里把轮廓修成简单多边形（或拆成多块面）。',
        }
      }
    }
  }

  // ── 2.5 面积（Newell 和；简单多边形上一定非零）─────────────────
  const area2 = signedArea2(projected)
  if (!Number.isFinite(area2) || Math.abs(area2) < RELATIVE_AREA_TOLERANCE * edgeScale * edgeScale) {
    return {
      ok: false,
      code: 'polygon-degenerate',
      reason: '投影到自身平面后面积为零：顶点共线，无法三角化。',
    }
  }

  return { ok: true, area: Math.abs(area2), projected, counterClockwise: area2 > 0 }
}

/**
 * 多边形 → 三角形（耳切）。输入按周边顺序、不重复首点。
 *
 * @returns `ok: true` 时 `triangles` 与 `area` 都可直接用于建面；
 *          `ok: false` 时 `code` 说明哪条几何前提不成立（导入报告据此分类）。
 */
export function triangulatePolygon(points: readonly Point3[]): TriangulationResult {
  const checked = validatePlanarPolygon(points)
  if (!checked.ok) return checked
  const { area, counterClockwise } = checked
  const projected = checked.projected
  const count = projected.length
  // ── 3. 耳切（逆时针化后逐个剪耳）───────────────────────────
  const polygon: Vec2[] = counterClockwise ? [...projected] : [...projected].reverse()
  // 顶点索引映射：三角化要回到**原始三维点**，所以二维数组按下标对齐。
  const indices = counterClockwise
    ? polygon.map((_, index) => index)
    : polygon.map((_, index) => count - 1 - index)
  const triangles: (readonly [Point3, Point3, Point3])[] = []
  let guard = 0
  const maxGuard = count * count + 16
  while (polygon.length > 3) {
    guard += 1
    if (guard > maxGuard) {
      return {
        ok: false,
        code: 'polygon-triangulation-failed',
        reason:
          `耳切在 ${String(maxGuard)} 步内没有收敛（剩余 ${polygon.length} 个顶点）：` +
          '轮廓里可能存在共线退化顶点。请在 CAD 里清理共线点后重试。',
      }
    }
    let clipped = false
    for (let index = 0; index < polygon.length; index += 1) {
      const previousIndex = (index + polygon.length - 1) % polygon.length
      const nextIndex = (index + 1) % polygon.length
      const a = polygon[previousIndex]!
      const b = polygon[index]!
      const c = polygon[nextIndex]!
      // 凸顶点（二维叉积 > 0）才可能是耳。
      if (cross2(a, b, c) <= 0) continue
      // 耳内不能包含其它顶点（否则剪掉会切到多边形外）。
      let contains = false
      for (let other = 0; other < polygon.length; other += 1) {
        if (other === previousIndex || other === index || other === nextIndex) continue
        const point = polygon[other]!
        if (
          cross2(a, b, point) >= 0 &&
          cross2(b, c, point) >= 0 &&
          cross2(c, a, point) >= 0
        ) {
          contains = true
          break
        }
      }
      if (contains) continue
      const originalA = points[indices[previousIndex]!]!
      const originalB = points[indices[index]!]!
      const originalC = points[indices[nextIndex]!]!
      triangles.push([originalA, originalB, originalC])
      polygon.splice(index, 1)
      indices.splice(index, 1)
      clipped = true
      break
    }
    if (!clipped) {
      return {
        ok: false,
        code: 'polygon-triangulation-failed',
        reason:
          '耳切找不到可剪的耳（所有剩余顶点都不构成凸耳）：' +
          '轮廓可能包含共线顶点或存在数值退化。请在 CAD 里清理后重试。',
      }
    }
  }
  triangles.push([points[indices[0]!]!, points[indices[1]!]!, points[indices[2]!]!])

  // ── 4. 自检：三角形面积和 == 原多边形面积 ─────────────────────
  // 耳切在简单多边形上是精确的；面积和对不上说明几何前提被破坏（或算法有缺陷）。
  // 这里必须真的检查，而不是"相信算法"——面积和错了就是错的模型。
  let sum = 0
  for (const triangle of triangles) {
    const [p, q, r] = triangle
    sum += lengthOf(normalOf(p, q, r)) / 2
  }
  const tolerance = Math.max(1e-12, Math.abs(area) * 1e-9)
  if (!Number.isFinite(sum) || Math.abs(sum - area) > tolerance) {
    return {
      ok: false,
      code: 'polygon-triangulation-failed',
      reason:
        `三角化的面积和 ${sum} m² 与原多边形面积 ${area} m² 不符（容差 ${tolerance}）：` +
        '这说明轮廓不满足三角化的几何前提（多半是自交或含孔洞）。已拒绝建面。',
    }
  }

  return { ok: true, triangles, area }
}
