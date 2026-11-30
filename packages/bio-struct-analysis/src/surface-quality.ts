/**
 * 面构件（三角面 / 四角面）几何质量的**唯一判定**。
 *
 * ## 为什么需要一层统一标准
 *
 * 平面度原先在四个地方各写一份：
 *
 * | 位置 | 旧判据 | 后果 |
 * |---|---|---|
 * | 编辑入口（`examples/bio-demo-web/src/struct-edit.ts`） | 离面距离 `max(1e-6, 1e-6·√(2A))` m | 1 m 板上放过 ~1e-6 m 的翘曲 |
 * | 文档校验（`validate-document.ts`） | 同一个离面距离 | 与派生 / 内核**不同量纲** |
 * | 派生（`derive.ts`） | `|e1·e3| ≤ 1e-9` | 同一块面"创建能过、求解才炸" |
 * | femrs 内核（`shell4.rs`） | `|e1·e3| ≤ 1e-9` | 求解时才报 `INCLINED_SURFACE_NOT_SUPPORTED` |
 *
 * 离面距离与方向余弦在**同一块面**上并不是同一个数：量纲不同、随板尺寸缩放，
 * 而且"1e-6 m"在小平板上比 1e-9 方向余弦宽松三四个数量级。于是建模层接受了
 * 一块面，派生 / 内核却拒绝——错误离用户操作太远。
 *
 * 本模块把判据收成一份：
 *
 *  - **平面度**取内核 / 派生的同一量：`|e1·e3|`（单位法向与 1→2 边的方向余弦），
 *    并给出可读的距离换算 `边长 × |e1·e3|`；
 *  - **建模阈值 5e-10 略严于求解 / 派生阈值 1e-9**：建模能通过的四边形一定
 *    能通过派生与内核（一方向不变式）；反过来只允许"既有导入的近似面"存在；
 *  - **病态几何**（重复点、零面积 / 共线、自交、极端内角 / 边长比）也只有
 *    这一份判定，各层只决定"哪些级别人命"（error 拦、warning 提示）。
 *
 * ## 各层的用法（同一份实现，不各写一份）
 *
 * | 层 | 调用 | 行为 |
 * |---|---|---|
 * | 编辑入口（create / update） | {@link inspectSurface} | 任何 `error` 病态 + 平面度超 **5e-10** → fail-closed |
 * | 文档校验 | {@link inspectSurface} | 病态按 error / warning 报；壳超 1e-9 warning；纯板膜超 1e-9 error、超 5e-10 warning |
 * | 派生 | {@link inspectSurface} | 病态 error → 派生失败；纯板膜超 **1e-9** → `surface-warped-unsupported` |
 * | IR 校验 / 内核 | {@link inspectSurface} | 与派生同一阈值 1e-9（内核 `AXIS_ALIGN_TOL`） |
 *
 * 完整壳（`shell4`）仍允许**投影**：内核按对角线叉积定法向、把结点投到自己的
 * 局部平面。所以壳的平面度在派生 / 内核不拦，只在文档校验里给 warning；
 * warning 阈值取 1e-9（与派生一致）——同一块几何若改成纯板 / 纯膜会被拒绝。
 *
 * ## 依赖方向
 *
 * 本文件放在 `bio-struct-analysis`（契约包，依赖最低）。`bio-struct-model` 已经
 * 依赖本包，`examples/bio-demo-web` 两者都依赖；反向放会导致契约包依赖实现包。
 * 实现只有这一份，`bio-struct-model/src/surface-quality.ts` 只是把同一组名字
 * 从模型包透出。
 */

import { NODE_SNAP_TOLERANCE, nodeKey } from './document.ts'

/** 三维点（米，全局坐标）。 */
export type SurfacePoint = readonly [number, number, number]

/**
 * **建模**平面度容差：`|e1·e3| ≤ 5e-10`。
 *
 * 略严于求解 / 派生的 1e-9（5 倍余量），保证"建模接受的四边形一定通过派生
 * 与内核"。点画 / AI 新建面本来就可以共面，把 CAD 尾差级别的翘曲挡在入口，
 * 比等求解报 `INCLINED_SURFACE_NOT_SUPPORTED` 更接近用户操作。
 */
export const SURFACE_MODELING_PLANARITY_TOLERANCE = 5e-10

/**
 * **派生 / 求解**平面度容差：`|e1·e3| ≤ 1e-9`。
 *
 * 与 femrs 内核 `crates/fem-core/src/element/shell4.rs` 的 `AXIS_ALIGN_TOL`
 * 同值、同式（`e1 = normalize(p2−p1)`，`e3 = normalize((p3−p1)×(p4−p2))`）。
 * 纯板 / 纯膜超限：派生报 `surface-warped-unsupported`，内核报
 * `INCLINED_SURFACE_NOT_SUPPORTED`。
 */
export const SURFACE_SOLVER_PLANARITY_TOLERANCE = 1e-9

/**
 * **壳**的文档 warning 阈值：与派生 / 求解一致（1e-9）。
 *
 * 完整壳不会被派生 / 内核拒绝（它把翘曲投影抹平），所以这里只是 warning；
 * 阈值与派生一致，用户看到的告警正好对应"同一块面若改成纯板 / 纯膜会失败"。
 */
export const SURFACE_SHELL_WARNING_PLANARITY_TOLERANCE = SURFACE_SOLVER_PLANARITY_TOLERANCE

/**
 * 面积退化的相对阈值：`2×面积 ≤ 1e-12 × 最长边²` 视为零面积 / 共线。
 *
 * 与 `derive.ts` 既有口径、`bio-struct-draft` 的 `RELATIVE_AREA_TOLERANCE`
 * 同值。1e-12 相对量级：几何上真正共线 / 重合的轮廓会被抓住，正常细长面板
 * （边长比 1e2~1e3）远在阈值之上，不会误伤。
 */
export const SURFACE_DEGENERATE_AREA_RELATIVE_TOLERANCE = 1e-12

/**
 * 极端内角的 **warning** 下限（度）：相邻边夹角小于 1° 时提示。
 *
 * 只做 warning、不拦：真实工程里的窄条 / 变宽面板可能确实有很小的角，拒绝
 * 会无故挡住合法模型；但 Q4 参数映射在尖角附近条件数很差，应当让用户看见。
 */
export const SURFACE_MIN_CORNER_ANGLE_DEGREES = 1

/** 极端内角的 **warning** 上限（度）：相邻边夹角大于 179°（近共线）时提示。 */
export const SURFACE_MAX_CORNER_ANGLE_DEGREES = 179

/**
 * 极端边长比的 **warning** 阈值：最长边 / 最短边 > 1e4 时提示。
 *
 * 1e4 远大于常见墙 / 板条（几米 × 0.2 m 约 15），不会误报正常构件；
 * 只提示"刚度矩阵条件数很差、建议拆块"，不阻断建模与求解。
 */
export const SURFACE_MAX_EDGE_LENGTH_RATIO = 1e4

/** 一条病态几何问题。`corners` 是 0 基角点下标（消息里按 1 基显示）。 */
export interface SurfacePathology {
  readonly code:
    | 'duplicate-corners'
    | 'degenerate-area'
    | 'self-intersecting'
    | 'extreme-corner-angle'
    | 'extreme-edge-ratio'
  readonly severity: 'error' | 'warning'
  readonly corners: readonly number[]
  /** 可直接拼到"构件 id（kind）的 "后面的完整句子（含数值与阈值）。 */
  readonly message: string
}

/** 面几何的度量（面积 / 边长 / 夹角）；退化时也尽量给出可解释的数值。 */
export interface SurfaceMeasure {
  /** 稳健平面法向（首个非共线的连续三点叉积，未归一化）；全共线时为零向量。 */
  readonly normal: SurfacePoint
  /** Newell 法向模长 = 2×面积（与文档层 `polygonNormal` 同式）。 */
  readonly doubleArea: number
  readonly edgeLengths: readonly number[]
  readonly maxEdgeLength: number
  readonly minEdgeLength: number
  /** 最长边 / 最短边；最短边为 0 时是 `Infinity`。 */
  readonly edgeLengthRatio: number
  /** 每个角点的相邻边夹角（弧度）；凹角取补角（相邻边夹角的无符号值）。 */
  readonly cornerAngles: readonly number[]
  readonly minCornerAngle: number
  readonly maxCornerAngle: number
}

/**
 * 平面度：内核 / 派生判据 `|e1·e3|` + 可读的距离换算。
 *
 *  - `cosine` 是无量纲方向余弦，也是**唯一的判定量**；
 *  - `offPlaneDistance = edgeLength × cosine` 是 1→2 边端点相对
 *    "过 p1、以 e3 为法向的平面"的离面距离（米），只用于文案，不参与判定。
 */
export interface SurfacePlanarity {
  /** 1→2 边单位向量（内核局部 e1）。 */
  readonly e1: SurfacePoint
  /** 面单位法向（内核局部 e3，由两条对角线叉积定向）。 */
  readonly e3: SurfacePoint
  /** `|e1·e3|`（无量纲）：0 = 严格平面，越大越翘。 */
  readonly cosine: number
  /** 1→2 边长（米）。 */
  readonly edgeLength: number
  /** 可读距离换算：`edgeLength × cosine`（米）。 */
  readonly offPlaneDistance: number
}

/** 一次面几何检查的完整结果。 */
export interface SurfaceQuality {
  readonly measure: SurfaceMeasure
  /** 角点退化（重复 / 共线 / 零面积）时为 `undefined`。 */
  readonly planarity: SurfacePlanarity | undefined
  readonly pathologies: readonly SurfacePathology[]
  /** 是否有 `error` 级病态（建模 / 派生 / IR 必须拒绝）。 */
  readonly fatal: boolean
}

/** {@link inspectSurface} 的参数。 */
export interface SurfaceQualityOptions {
  /** 结点合并容差（米）；缺省 = 文档契约的 `NODE_SNAP_TOLERANCE`（1e-6 m）。 */
  readonly nodeTolerance?: number
}

/* ─────────────────────────── 向量小工具 ─────────────────────────── */

function sub(a: SurfacePoint, b: SurfacePoint): SurfacePoint {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross(a: SurfacePoint, b: SurfacePoint): SurfacePoint {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function dot(a: SurfacePoint, b: SurfacePoint): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function lengthOf(a: SurfacePoint): number {
  return Math.hypot(a[0], a[1], a[2])
}

function scale(a: SurfacePoint, factor: number): SurfacePoint {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

/** 数字的可读文本（6 位有效数字；与派生 `formatNumber` 同口径）。 */
function formatNumber(value: number): string {
  return String(Number(value.toPrecision(6)))
}

/** 单个坐标点文本。 */
function formatPoint(point: SurfacePoint): string {
  return `(${formatNumber(point[0])}, ${formatNumber(point[1])}, ${formatNumber(point[2])})`
}

/* ─────────────────────────── 度量 ─────────────────────────── */

/**
 * 计算面的面积、边长与相邻边夹角。
 *
 * 顺序即文档 / 派生的周边顺序；函数不做任何合法性假设（调用方已确认 3 / 4 个
 * 有限三维点），退化时返回零 / `Infinity` 而不是抛异常——判定由
 * {@link inspectSurface} 给出。
 */
export function surfaceMeasure(corners: readonly SurfacePoint[]): SurfaceMeasure {
  const count = corners.length
  const edgeLengths: number[] = []
  for (let index = 0; index < count; index += 1) {
    const current = corners[index]
    const next = corners[(index + 1) % count]
    if (current === undefined || next === undefined) continue
    edgeLengths.push(lengthOf(sub(next, current)))
  }
  let maxEdgeLength = 0
  let minEdgeLength = edgeLengths.length === 0 ? 0 : Number.POSITIVE_INFINITY
  for (const length of edgeLengths) {
    maxEdgeLength = Math.max(maxEdgeLength, length)
    minEdgeLength = Math.min(minEdgeLength, length)
  }
  if (!Number.isFinite(minEdgeLength)) minEdgeLength = 0
  const edgeLengthRatio =
    minEdgeLength > 0 ? maxEdgeLength / minEdgeLength : Number.POSITIVE_INFINITY

  const origin = corners[0] ?? ([0, 0, 0] as SurfacePoint)
  // Newell 法向（以首点为原点做差，避免大坐标相消）。|N| = 2×面积。
  let newell: SurfacePoint = [0, 0, 0]
  for (let index = 0; index < count; index += 1) {
    const current = corners[index]
    const next = corners[(index + 1) % count]
    if (current === undefined || next === undefined) continue
    const term = cross(sub(current, origin), sub(next, origin))
    newell = [newell[0] + term[0], newell[1] + term[1], newell[2] + term[2]]
  }
  const doubleArea = lengthOf(newell)

  // 稳健平面法向：自交多边形的 Newell 可能正好抵消为零，不能用它判共线 /
  // 做投影。取第一组非共线的连续三点（与 `bio-struct-from-draft` 同一策略）。
  const areaTolerance = SURFACE_DEGENERATE_AREA_RELATIVE_TOLERANCE * maxEdgeLength * maxEdgeLength
  let normal: SurfacePoint = [0, 0, 0]
  for (let index = 0; index < count; index += 1) {
    const a = corners[index]
    const b = corners[(index + 1) % count]
    const c = corners[(index + 2) % count]
    if (a === undefined || b === undefined || c === undefined) continue
    const candidate = cross(sub(b, a), sub(c, a))
    if (lengthOf(candidate) > areaTolerance) {
      normal = candidate
      break
    }
  }

  const cornerAngles: number[] = []
  for (let index = 0; index < count; index += 1) {
    const previous = corners[(index - 1 + count) % count]
    const current = corners[index]
    const next = corners[(index + 1) % count]
    if (previous === undefined || current === undefined || next === undefined) continue
    const a = sub(previous, current)
    const b = sub(next, current)
    const la = lengthOf(a)
    const lb = lengthOf(b)
    cornerAngles.push(la > 0 && lb > 0 ? Math.atan2(lengthOf(cross(a, b)), dot(a, b)) : 0)
  }
  let minCornerAngle = 0
  let maxCornerAngle = 0
  if (cornerAngles.length > 0) {
    minCornerAngle = Math.min(...cornerAngles)
    maxCornerAngle = Math.max(...cornerAngles)
  }

  return {
    normal,
    doubleArea,
    edgeLengths,
    maxEdgeLength,
    minEdgeLength,
    edgeLengthRatio,
    cornerAngles,
    minCornerAngle,
    maxCornerAngle,
  }
}

/**
 * 平面度（内核 / 派生同一公式）。
 *
 * 四边形：`e3 = normalize((p3−p1)×(p4−p2))`、`e1 = normalize(p2−p1)`，
 * `cosine = |e1·e3|`——逐位复刻 femrs `shell4.rs` 的 `local_frame` / `p4_geometry`。
 * 三角面三点恒共面：`cosine` 理论上为 0（浮点残差 ~1e-17），调用方不应把它当
 * 翘曲判据。
 *
 * 退化（法向或 1→2 边长为零）时返回 `undefined`；此时病态判定会给出
 * `degenerate-area`，不必再算一个无意义的余弦。
 */
export function surfacePlanarity(
  corners: readonly SurfacePoint[],
): SurfacePlanarity | undefined {
  const p1 = corners[0]
  const p2 = corners[1]
  const p3 = corners[2]
  const p4 = corners[3]
  if (p1 === undefined || p2 === undefined || p3 === undefined) return undefined
  const edge = sub(p2, p1)
  const edgeLength = lengthOf(edge)
  if (!Number.isFinite(edgeLength) || edgeLength <= 0) return undefined
  const e1 = scale(edge, 1 / edgeLength)
  const normalVector =
    p4 === undefined
      ? cross(edge, sub(p3, p1))
      : cross(sub(p3, p1), sub(p4, p2))
  const normalLength = lengthOf(normalVector)
  if (!Number.isFinite(normalLength) || normalLength <= 0) return undefined
  const e3 = scale(normalVector, 1 / normalLength)
  const cosine = Math.abs(dot(e1, e3))
  return { e1, e3, cosine, edgeLength, offPlaneDistance: cosine * edgeLength }
}

/** 是否超过**建模**容差（`cosine > 5e-10`；等于视为通过）。 */
export function surfacePlanarityExceedsModelingTolerance(planarity: SurfacePlanarity): boolean {
  return planarity.cosine > SURFACE_MODELING_PLANARITY_TOLERANCE
}

/** 是否超过**派生 / 求解**容差（`cosine > 1e-9`；等于视为通过，与内核 `>` 一致）。 */
export function surfacePlanarityExceedsSolverTolerance(planarity: SurfacePlanarity): boolean {
  return planarity.cosine > SURFACE_SOLVER_PLANARITY_TOLERANCE
}

/**
 * 平面度的可读文案：方向余弦 + 距离换算。
 *
 * 例：`|e1·e3| = 6e-10（方向余弦），1→2 边长 1 m 对应离面距离 6e-10 m`。
 */
export function describeSurfacePlanarity(planarity: SurfacePlanarity): string {
  return (
    `|e1·e3| = ${formatNumber(planarity.cosine)}（方向余弦），` +
    `1→2 边长 ${formatNumber(planarity.edgeLength)} m 对应离面距离 ` +
    `${formatNumber(planarity.offPlaneDistance)} m`
  )
}

/* ─────────────────────────── 病态几何 ─────────────────────────── */

/** 二维方向叉积（用于自交判定）。 */
function orientation2d(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/** `q` 是否落在线段 `a-b` 的包围盒内（仅用于共线 / 端点接触情形）。 */
function onSegment2d(
  a: readonly [number, number],
  b: readonly [number, number],
  q: readonly [number, number],
  epsilon: number,
): boolean {
  return (
    q[0] >= Math.min(a[0], b[0]) - epsilon &&
    q[0] <= Math.max(a[0], b[0]) + epsilon &&
    q[1] >= Math.min(a[1], b[1]) - epsilon &&
    q[1] <= Math.max(a[1], b[1]) + epsilon
  )
}

/** 两条线段是否相交（含共线重叠 / 端点接触）；相邻边由调用方排除。 */
function segmentsIntersect2d(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
  lengthEpsilon: number,
  crossEpsilon: number,
): boolean {
  const o1 = orientation2d(a, b, c)
  const o2 = orientation2d(a, b, d)
  const o3 = orientation2d(c, d, a)
  const o4 = orientation2d(c, d, b)
  if (o1 * o2 < 0 && o3 * o4 < 0) return true
  if (Math.abs(o1) <= crossEpsilon && onSegment2d(a, b, c, lengthEpsilon)) return true
  if (Math.abs(o2) <= crossEpsilon && onSegment2d(a, b, d, lengthEpsilon)) return true
  if (Math.abs(o3) <= crossEpsilon && onSegment2d(c, d, a, lengthEpsilon)) return true
  if (Math.abs(o4) <= crossEpsilon && onSegment2d(c, d, b, lengthEpsilon)) return true
  return false
}

/**
 * 四边形是否**自交**（"蝴蝶结"）：投影到法向主平面做二维线段相交。
 *
 * 只比较**非相邻**边。投影 = 去掉稳健法向绝对值最大的坐标轴——与内核
 * "投影到自己的局部平面"的近似一致，也能处理倾斜面（不用固定丢掉 z）。
 * 三角面的所有边两两相邻，不存在自交，直接返回 `false`。
 */
function selfIntersects(corners: readonly SurfacePoint[], measure: SurfaceMeasure): boolean {
  const count = corners.length
  if (count < 4) return false
  const normal = measure.normal
  if (lengthOf(normal) === 0) return false
  const abs = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])] as const
  const drop = abs[0] >= abs[1] && abs[0] >= abs[2] ? 0 : abs[1] >= abs[2] ? 1 : 2
  const axisA = drop === 0 ? 1 : 0
  const axisB = drop === 2 ? 1 : 2
  const projected = corners.map(
    (point): readonly [number, number] => [point[axisA], point[axisB]],
  )
  // 二维坐标是米：长度容差按最长边缩放，方向叉积容差按面积（长度²）缩放。
  const lengthEpsilon = 1e-12 * measure.maxEdgeLength
  const crossEpsilon = 1e-12 * measure.maxEdgeLength ** 2
  for (let i = 0; i < count; i += 1) {
    const a1 = projected[i]
    const a2 = projected[(i + 1) % count]
    if (a1 === undefined || a2 === undefined) continue
    for (let j = i + 1; j < count; j += 1) {
      // 相邻边共享顶点（含首尾相邻），是合法相接。
      if (j === i + 1 || (i === 0 && j === count - 1)) continue
      const b1 = projected[j]
      const b2 = projected[(j + 1) % count]
      if (b1 === undefined || b2 === undefined) continue
      if (segmentsIntersect2d(a1, a2, b1, b2, lengthEpsilon, crossEpsilon)) return true
    }
  }
  return false
}

/**
 * 面几何的**唯一检查入口**：病态几何 + 平面度。
 *
 * 病态（`error`）：
 *  - 任意两个角点落在结点容差内（`duplicate-corners`）；
 *  - 共线 / 零面积（`degenerate-area`，相对阈值 1e-12×最长边²）；
 *  - 四边形自交（`self-intersecting`）。
 *
 * 提示（`warning`，不阻断）：
 *  - 相邻边夹角 < 1° 或 > 179°（`extreme-corner-angle`）；
 *  - 最长边 / 最短边 > 1e4（`extreme-edge-ratio`）。
 *
 * `error` 一旦出现，warning 不再计算（避免在错误几何上叠加无意义的数值），
 * 调用方按 `fatal` fail-closed 即可。
 */
export function inspectSurface(
  corners: readonly SurfacePoint[],
  options: SurfaceQualityOptions = {},
): SurfaceQuality {
  const measure = surfaceMeasure(corners)
  const planarity = surfacePlanarity(corners)
  const tolerance = options.nodeTolerance ?? NODE_SNAP_TOLERANCE
  const pathologies: SurfacePathology[] = []

  // ── 重复点（任意两点，非相邻也算）──────────────────────────────
  const duplicatePairs: readonly (readonly [number, number])[] = (() => {
    const pairs: [number, number][] = []
    for (let left = 0; left < corners.length; left += 1) {
      for (let right = left + 1; right < corners.length; right += 1) {
        const a = corners[left]
        const b = corners[right]
        if (a === undefined || b === undefined) continue
        if (nodeKey(a, tolerance) === nodeKey(b, tolerance)) pairs.push([left, right])
      }
    }
    return pairs
  })()
  for (const [left, right] of duplicatePairs) {
    const a = corners[left]
    const b = corners[right]
    if (a === undefined || b === undefined) continue
    pathologies.push({
      code: 'duplicate-corners',
      severity: 'error',
      corners: [left, right],
      message:
        `corners 的第 ${String(left + 1)} 个与第 ${String(right + 1)} 个角点 ` +
        `${formatPoint(a)} / ${formatPoint(b)} 在结点容差（${formatNumber(tolerance)} m）内重合；` +
        '派生会把它们合并成同一结点、单元退化。请让每个角点落在不同位置。',
    })
  }
  if (pathologies.length > 0) {
    return { measure, planarity, pathologies, fatal: true }
  }

  const shape =
    corners.length === 3 ? '三角面的三个角点' : '四角面的四个角点'
  if (measure.maxEdgeLength <= 0 || lengthOf(measure.normal) === 0) {
    pathologies.push({
      code: 'degenerate-area',
      severity: 'error',
      corners: corners.map((_, index) => index),
      message:
        `${shape}共线或面积为零（含全部重合；2×面积 = ${formatNumber(measure.doubleArea)}，` +
        `最长边 ${formatNumber(measure.maxEdgeLength)} m）：面法向无法确定（内核报 ` +
        'DEGENERATE_ELEMENT），雅可比为零。请检查角点顺序与坐标。',
    })
    return { measure, planarity, pathologies, fatal: true }
  }
  if (selfIntersects(corners, measure)) {
    pathologies.push({
      code: 'self-intersecting',
      severity: 'error',
      corners: corners.map((_, index) => index),
      message:
        'corners 沿顺序连成了自交的"蝴蝶结"（非相邻边相交）；派生的面积与法向会互相抵消，' +
        '刚度不可解释。请按周边顺序重新给角点（不要交叉）。',
    })
    return { measure, planarity, pathologies, fatal: true }
  }
  const areaTolerance =
    SURFACE_DEGENERATE_AREA_RELATIVE_TOLERANCE *
    measure.maxEdgeLength *
    measure.maxEdgeLength
  if (
    !Number.isFinite(measure.doubleArea) ||
    !(measure.doubleArea > 0) ||
    measure.doubleArea <= areaTolerance
  ) {
    pathologies.push({
      code: 'degenerate-area',
      severity: 'error',
      corners: corners.map((_, index) => index),
      message:
        `${shape}共线或面积为零（2×面积 = ${formatNumber(measure.doubleArea)}，` +
        `最长边 ${formatNumber(measure.maxEdgeLength)} m，相对阈值 ` +
        `${SURFACE_DEGENERATE_AREA_RELATIVE_TOLERANCE.toExponential(0)}×最长边²）：` +
        '面单元的雅可比会为零，内核必然拒绝。请检查角点顺序与坐标。',
    })
    return { measure, planarity, pathologies, fatal: true }
  }

  // ── 提示级：极端内角 / 边长比（不阻断）──────────────────────────
  const minAngleDegrees = (measure.minCornerAngle * 180) / Math.PI
  if (minAngleDegrees < SURFACE_MIN_CORNER_ANGLE_DEGREES) {
    const index = measure.cornerAngles.indexOf(measure.minCornerAngle)
    pathologies.push({
      code: 'extreme-corner-angle',
      severity: 'warning',
      corners: [index],
      message:
        `相邻边夹角过小：第 ${String(index + 1)} 个角点处为 ${formatNumber(minAngleDegrees)}°` +
        `（< ${formatNumber(SURFACE_MIN_CORNER_ANGLE_DEGREES)}°）；Q4 参数映射在尖角附近` +
        '条件数很差，刚度与应力结果可信度低。请拉开角点，或改用三角面。',
    })
  }
  const maxAngleDegrees = (measure.maxCornerAngle * 180) / Math.PI
  if (maxAngleDegrees > SURFACE_MAX_CORNER_ANGLE_DEGREES) {
    const index = measure.cornerAngles.indexOf(measure.maxCornerAngle)
    pathologies.push({
      code: 'extreme-corner-angle',
      severity: 'warning',
      corners: [index],
      message:
        `相邻边夹角接近平角：第 ${String(index + 1)} 个角点处为 ${formatNumber(maxAngleDegrees)}°` +
        `（> ${formatNumber(SURFACE_MAX_CORNER_ANGLE_DEGREES)}°）；该角点几乎共线，` +
        'Q4 的雅可比在角点处退化。请让角点偏离共线位置。',
    })
  }
  if (measure.edgeLengthRatio > SURFACE_MAX_EDGE_LENGTH_RATIO) {
    pathologies.push({
      code: 'extreme-edge-ratio',
      severity: 'warning',
      corners: corners.map((_, index) => index),
      message:
        `最长边 / 最短边 = ${formatNumber(measure.edgeLengthRatio)}` +
        `（> ${formatNumber(SURFACE_MAX_EDGE_LENGTH_RATIO)}；最长 ` +
        `${formatNumber(measure.maxEdgeLength)} m / 最短 ${formatNumber(measure.minEdgeLength)} m）；` +
        '边长比过大时刚度矩阵条件数很差。建议把长条面拆成多块。',
    })
  }

  return {
    measure,
    planarity,
    pathologies,
    fatal: pathologies.some((pathology) => pathology.severity === 'error'),
  }
}
