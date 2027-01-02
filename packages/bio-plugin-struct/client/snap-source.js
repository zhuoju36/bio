/**
 * 结构专业的**对象捕捉候选源**（纯逻辑，不 import three / DOM）。
 *
 * 为什么单独一层：`bio-viewport/src/snap.ts` 已经提供跨专业的捕捉内核
 * （候选契约、屏幕最近命中、类型优先级、半径 clamp、网格取整），但内核
 * 不知道"结构文档里的节点 / 构件 / 轴线是哪来的"。本模块只做专业层的两件事：
 *
 *  1. 把 `document.joints` / `document.members` / 派生 `geometry.nodes`，以及
 *     ADR-0070 M2 的轴线（`document.axes` + `axesGeometry` 采样折线）翻译成
 *     内核认识的 `SnapCandidate`（世界坐标 + 类型 + 稳定 id）；
 *  2. 复核命中的**来源**（`ref`）给视口用：点选要落到节点、连接对话框要显示
 *     "端点 1：节点 #12"，内核只回传 kind / point / label，反查来源属于专业层。
 *
 * ## 候选类型与优先级
 *
 *  - `node`：节点（joint / 派生 node），`id` 就是 joint id；
 *  - `endpoint`：构件 i / j 端，`label` 是**构件 id**（用户据此确认吸的是哪根
 *    构件），`id` 是端点所属 **joint id**（点选时据此落到节点）；
 *  - `midpoint`：框架构件中点（面构件的"中点"没有工程含义，不生成）；
 *  - `grid`：工作平面网格点，由 {@link gridSnapCandidate} 用内核
 *    `snapPointToGrid` 取整（XZ / YZ 平面在平面局部坐标里取整，见下）。
 * - `intersection`：**轴线交点**由 ADR-0070 M2 的 `axisSnapCandidates` 用采样
 *   折线逐段求交生成，标 `approximate`（label 带 ≈）；构件之间的交点仍**未实现**
 *   ——构件只拿到端点，没有通用的"世界线段求交 → 世界点"契约，先留 TODO，
 *   不生成假候选（用户裁决：不要伪造）。
 * - `center` / `quadrant`：轴线圆弧/椭圆的圆心与椭圆四分之一点（从文档曲线
 *   参数读，不靠采样猜）。
 *
 * ## 为什么端点优先于节点
 *
 * 内核 `SNAP_KIND_PRIORITY` 的优先级是"端点 > 交点 > 节点 > … > 中点 > 网格"。
 * 节点与构件端点通常重合，用户看到"端点"标记就会预期点选落到端点所属的节点；
 * 因此 `endpoint` 候选的 `id` 特意写成 joint id，`snapPointerAction()` 据此
 * 直接把选择落到节点——**既遵守内核优先级，又不改变"点节点选节点"的语义**。
 *
 * ## 投影为什么由调用方注入
 *
 * 内核的契约要求 `project(point)` 必须与视口拾取/渲染共用同一条换算。本模块
 * 接受两种 `view`：投影函数，或 world→clip 的 4×4 矩阵（`THREE.Matrix4` /
 * `{elements}` / 16 元数组）。矩阵路径不分配 Vector3，指针在 3000+ 候选的
 * 热路径上也不会产生垃圾。
 */

import { t } from './i18n.js'
import {
  createSnapSettings,
  isSnapKind,
  pickSnapCandidate,
  snapKindLabel,
  snapPointToGrid,
} from '@building-in-one/bio-viewport'

import { isAxisVisible } from './axes-overlay.js'
import { visibleReferences } from './references-overlay.js'

/**
 * 结构专业**会生成候选**的几何捕捉类型；顺序即内核 `SNAP_KIND_PRIORITY`
 * （端点 > 交点 > 节点 > 象限 > 中心 > 中点），设置页/状态栏按同一顺序展示。
 *
 * ADR-0070 M2：轴线开始提供 `center` / `quadrant` / `intersection`，因此这三个
 * 类型从"内核认识但结构源不生成"变为一等类型。`nearest` 仍不生成（它需要
 * "光标到曲线的最近点"契约，与轴线端点/中点/交点的语义不同，另开阶段）。
 */
export const SNAP_GEOMETRY_KINDS = Object.freeze([
  'endpoint',
  'intersection',
  'node',
  'quadrant',
  'center',
  'midpoint',
])

/**
 * 默认开启的几何类型（网格由独立开关控制，见 `snapSettingsFromPrefs`）。
 *
 * 全开：轴线捕捉的价值在"端点/中点/圆心/象限/交点都能吸"，默认少开一类
 * 就会出现"画到轴线上却吸不中"的困惑。交点虽然按采样折线近似（label 带
 * `≈`、候选带 `approximate`），但有 500 个候选的硬上限，噪声可控；用户随时
 * 可在设置页/状态栏单独关掉。
 */
export const SNAP_DEFAULT_KINDS = Object.freeze([...SNAP_GEOMETRY_KINDS])

/** 轴线**会生成候选**的捕捉类型（顺序同内核优先级；`SNAP_AXIS_KINDS`）。 */
export const SNAP_AXIS_KINDS = Object.freeze([
  'endpoint',
  'intersection',
  'quadrant',
  'center',
  'midpoint',
])

/**
 * 轴线候选的硬上限（ADR-0070 §5：超限截断并在诊断里报告，不静默丢）。
 *
 * `total` 是轴线候选总数；`intersections` 是交点候选上限；`pairs` / `segments`
 * 是求交计算量的安全闸（两条 256 点曲线逐段求交最多 6.5 万次线段检查，
 * 几百条轴线时不设闸会让 pointermove 卡住）。任一上限触发都在
 * `diagnostics.truncated` 里留下标志。
 */
export const SNAP_AXIS_LIMITS = Object.freeze({
  total: 2000,
  intersections: 500,
  pairs: 100000,
  segments: 2000000,
})

/**
 * 参照（DXF / DWG 只读显示层）候选的硬上限。
 *
 * 参照线框可能来自上千条线段；端点/中点候选保留更多，交点是两两求交的
 * 安全闸。任一上限触发都在 diagnostics.truncated 留标志，不静默丢。
 */
export const SNAP_REFERENCE_LIMITS = Object.freeze({
  total: 8000,
  intersections: 500,
  pairs: 100000,
  segmentChecks: 2000000,
  inputSegments: 20000,
})

/** 轴线求交容差（米）：采样折线逐段最近距离 ≤ 该值才算相交。 */
export const SNAP_AXIS_INTERSECTION_TOLERANCE = 1e-6

/** 网格间距候选（米）：建筑几何 0.1 m / 1 m 两档够用（与 CAD3D 同值）。 */
export const SNAP_GRID_SPACINGS = Object.freeze([0.1, 1])

/** 默认网格间距（米）。 */
export const SNAP_DEFAULT_GRID_SPACING = 1

/** 捕捉半径预设（CSS px）：设置页"三档"，内核仍允许 5–30 的任意值。 */
export const SNAP_RADIUS_PRESETS = Object.freeze([5, 10, 20])

/** 投影矩阵的最小元素个数（4×4 列主序）。 */
const MATRIX_ELEMENTS = 16

/** 三维浮点容差：退化构件 / 零向量判定。 */
const EPSILON = 1e-9

const EMPTY_LIST = Object.freeze([])

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 正整数 id（joint / member 都是文档持久 id）；其余返回 null。 */
function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * 三维点归一化：只接受数组形态（`[x, y, z, …]`），非法返回 `null`。
 *
 * 为什么接受长度 > 3：文档/派生几何里偶有 4 元齐次写法；多出来的分量与
 * 捕捉无关，忽略比整条候选丢弃安全。
 */
function normalizePoint(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return [x, y, z]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function distanceSquared(a, b) {
  const dx = a[0] - b[0]
  const dy = a[1] - b[1]
  const dz = a[2] - b[2]
  return dx * dx + dy * dy + dz * dz
}

function midpointOf(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

/** 单位化；零长度返回 null（调用方据此放弃该几何分支）。 */
function normalizeVector(vector) {
  const length = lengthOf(vector)
  if (!(length > EPSILON)) return null
  return scale(vector, 1 / length)
}

/**
 * 合并"文档节点 + 派生结点"成一份 `{id, coords}` 列表（按 id 去重）。
 *
 * 为什么文档优先：构件端点是按 `member.joints` → `document.joints` 解析的，
 * 端点候选与节点候选用同一份坐标才能保证两者在屏幕上重合、优先级裁决有意
 * 义。派生结点只补文档里没有的 id（旧格式 / 刚建还没刷新文档的边界）。
 *
 * @param {{
 *   document?: object|null,
 *   nodes?: readonly unknown[]|null,
 * }} [source]
 * @returns {{id:number, coords:number[]}[]}
 */
export function collectSnapNodes({ document, nodes } = {}) {
  const collected = []
  const seen = new Set()
  const push = (entry) => {
    if (entry === null || typeof entry !== 'object') return
    const id = positiveId(entry.id)
    if (id === null || seen.has(id)) return
    const coords = normalizePoint(entry.coords)
    if (coords === null) return
    seen.add(id)
    collected.push({ id, coords })
  }
  const joints = Array.isArray(document?.joints) ? document.joints : EMPTY_LIST
  for (const joint of joints) push(joint)
  const derived = Array.isArray(nodes) ? nodes : EMPTY_LIST
  for (const node of derived) push(node)
  return collected
}

/** 平面基归一化：origin / u / v 都合法且 u、v 非零才可用。 */
function normalizePlane(plane) {
  if (plane === null || typeof plane !== 'object') return null
  const origin = normalizePoint(plane.origin)
  const u = normalizePoint(plane.u)
  const v = normalizePoint(plane.v)
  if (origin === null || u === null || v === null) return null
  if (!(lengthOf(u) > EPSILON) || !(lengthOf(v) > EPSILON)) return null
  return { origin, u, v }
}

/**
 * 构件端点解析：返回 i / j（面构件的 j 端按 v6 锚点口径取 `joints[2]`）。
 *
 * 与 `draw.js` 的 `collectSnapCandidates` 同一口径——两处若各写一套，绘制
 * 吸附与点选吸附会在"面构件第 3 个角点"这种边界上吸到不同的点。
 */
function memberEndsOf(member, byId) {
  const joints = Array.isArray(member?.joints) ? member.joints : EMPTY_LIST
  const ids = []
  for (const joint of joints) {
    const id = positiveId(joint)
    if (id !== null) ids.push(id)
  }
  if (ids.length < 2) return null
  const lastIndex = member.kind === 'surface' ? Math.min(2, ids.length - 1) : ids.length - 1
  return {
    i: { jointId: ids[0], point: byId.get(ids[0]) ?? null },
    j: { jointId: ids[lastIndex], point: byId.get(ids[lastIndex]) ?? null },
    lastIndex,
  }
}

/* ───────────────────── ADR-0070 M2：轴线候选 ───────────────────── */

/**
 * 一条轴线在当前三层显隐下是否参与捕捉（与 M1 拾取**同一份**判定）。
 *
 * 复用 `axes-overlay.js` 的 `isAxisVisible` 而不是在本模块重写：三层显隐
 * （文档逐轴 `visible`、全局 `showAxes`、视图 `hiddenAxisIds`）的口径只能
 * 有一份，否则会出现"画出来了但吸不到"或"没画却能吸"。
 *
 * @param {{id:number, visible?:boolean}|null|undefined} axis
 * @param {{showAxes?:boolean, hiddenAxisIds?:Iterable<number>}} [options]
 * @returns {boolean}
 */
export function isAxisSnapVisible(axis, options = {}) {
  return isAxisVisible(axis, options)
}

/** 轴线候选的显示文字：`轴线 <名称或 #id> · <类型>`。 */
function axisCandidateLabel(name, kindText) {
  return t('struct.auto.3b7a989c5b', { p0: name, p1: kindText })
}

/** 文档轴线 id → 轴线对象（同名 id 以第一条为准；坏 id 跳过）。 */
function axisByIdMap(axes) {
  const map = new Map()
  if (!Array.isArray(axes)) return map
  for (const axis of axes) {
    if (axis === null || typeof axis !== 'object') continue
    const id = positiveId(axis.id)
    if (id === null || map.has(id)) continue
    map.set(id, axis)
  }
  return map
}

/** 显示名：文档 `name` 去空白后非空则用名称，否则 `#<id>`（稳定、可截图断言）。 */
function axisDisplayName(axis, id) {
  const name = typeof axis?.name === 'string' ? axis.name.trim() : ''
  return name === '' ? `#${id}` : name
}

/** 捕捉采样点归一化（逐点过滤非法值，保留顺序）。 */
function normalizeAxisPoints(value) {
  if (!Array.isArray(value)) return []
  const points = []
  for (const point of value) {
    const normalized = normalizePoint(point)
    if (normalized !== null) points.push(normalized)
  }
  return points
}

/** 遍历轴线折线的线段（闭合曲线补"最后 → 首"一段；≤2 点时不补反转段）。 */
function forEachAxisSegment(points, closed, visit) {
  for (let index = 0; index + 1 < points.length; index += 1) {
    if (visit(points[index], points[index + 1], index) === false) return
  }
  if (closed === true && points.length > 2) {
    visit(points[points.length - 1], points[0], points.length - 1)
  }
}

/** 折线总长（闭合曲线含接缝段）；按 `axesGeometry` 给定采样点累计，不重采样。 */
function axisArcLength(points, closed) {
  let total = 0
  forEachAxisSegment(points, closed, (from, to) => {
    total += lengthOf(subtract(to, from))
  })
  return total
}

/** 按**弧长**取点：`target` 米处；目标超出总长时返回末点。 */
function pointAtArcLength(points, closed, target) {
  if (points.length === 0) return null
  if (points.length === 1) return points[0]
  let traveled = 0
  let result = null
  forEachAxisSegment(points, closed, (from, to) => {
    const delta = subtract(to, from)
    const segmentLength = lengthOf(delta)
    if (!(segmentLength > EPSILON)) return
    if (target <= traveled + segmentLength + EPSILON) {
      const ratio = Math.min(1, Math.max(0, (target - traveled) / segmentLength))
      result = add(from, scale(delta, ratio))
      return false
    }
    traveled += segmentLength
  })
  return result ?? points[points.length - 1]
}

/** 折线 AABB：`[minX,minY,minZ,maxX,maxY,maxZ]`，空点返回 null。 */
function axisBounds(points) {
  if (points.length === 0) return null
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
  return [minX, minY, minZ, maxX, maxY, maxZ]
}

/** 两个 AABB 在容差内是否重叠（任一维分离即可剪枝）。 */
function boundsOverlap(left, right, tolerance) {
  if (left === null || right === null) return false
  return (
    left[0] <= right[3] + tolerance &&
    right[0] <= left[3] + tolerance &&
    left[1] <= right[4] + tolerance &&
    right[1] <= left[4] + tolerance &&
    left[2] <= right[5] + tolerance &&
    right[2] <= left[5] + tolerance
  )
}

/** 两条线段的 AABB 在容差内是否重叠（比逐段求交便宜，先剪枝）。 */
function segmentBoundsOverlap(p1, p2, q1, q2, tolerance) {
  return (
    Math.min(p1[0], p2[0]) <= Math.max(q1[0], q2[0]) + tolerance &&
    Math.max(p1[0], p2[0]) >= Math.min(q1[0], q2[0]) - tolerance &&
    Math.min(p1[1], p2[1]) <= Math.max(q1[1], q2[1]) + tolerance &&
    Math.max(p1[1], p2[1]) >= Math.min(q1[1], q2[1]) - tolerance &&
    Math.min(p1[2], p2[2]) <= Math.max(q1[2], q2[2]) + tolerance &&
    Math.max(p1[2], p2[2]) >= Math.min(q1[2], q2[2]) - tolerance
  )
}

/**
 * 三维线段求交：最近点距离 ≤ `tolerance` 才算命中。
 *
 * **平行 / 同轴 / 重合一律返回 null**（含"共线但错开"）：这些情况没有唯一
 * 交点，生成一个候选会把"看起来相交"变成假精度。调用方据此保证同轴轴线
 * 不产生交点候选。
 */
function segmentIntersectionPoint(p1, p2, q1, q2, tolerance) {
  const d1 = subtract(p2, p1)
  const d2 = subtract(q2, q1)
  const a = dot(d1, d1)
  const c = dot(d2, d2)
  if (!(a > EPSILON) || !(c > EPSILON)) return null
  const b = dot(d1, d2)
  const denominator = a * c - b * b
  // 相对判据：两方向夹角的正弦足够小即视为平行（含共线/重合）。
  if (!(denominator > 1e-12 * a * c)) return null
  const r = subtract(p1, q1)
  const d = dot(d1, r)
  const e = dot(d2, r)
  const s = (b * e - c * d) / denominator
  const t = (a * e - b * d) / denominator
  const sSlack = tolerance / Math.sqrt(a)
  const tSlack = tolerance / Math.sqrt(c)
  if (s < -sSlack || s > 1 + sSlack || t < -tSlack || t > 1 + tSlack) return null
  const sClamped = Math.min(1, Math.max(0, s))
  const tClamped = Math.min(1, Math.max(0, t))
  const closestOnFirst = add(p1, scale(d1, sClamped))
  const closestOnSecond = add(q1, scale(d2, tClamped))
  if (distanceSquared(closestOnFirst, closestOnSecond) > tolerance * tolerance) return null
  return midpointOf(closestOnFirst, closestOnSecond)
}

/** 设置里开启的捕捉类型集合；`null` = 未提供（生成全部轴线类型）。 */
function enabledAxisKinds(settings) {
  const raw = settings?.kinds
  if (raw === undefined || raw === null) return null
  if (typeof raw?.has === 'function' && typeof raw[Symbol.iterator] === 'function') return raw
  if (typeof raw?.[Symbol.iterator] === 'function') {
    try {
      return new Set(raw)
    } catch {
      return null
    }
  }
  return null
}

/**
 * 从**文档曲线参数**读圆心 / 椭圆象限（不靠采样点猜）。
 *
 * - `arc`：圆心；
 * - `ellipse`：圆心 + 四个四分之一点（按 `normal` / `xAxis` 的 rotation 口径，
 *   长轴端点 `center ± majorRadius·xAxis`、短轴端点 `center ± minorRadius·v`，
 *   `v = normalize(normal × xAxis)`）；
 * - `polycurve`：递归各段（复合曲线里的圆弧/椭圆也提供圆心/象限）。
 *
 * 返回 `false` 表示候选总数已到上限、调用方应停止继续生成。
 */
function collectCurveCandidates(curve, context, depth = 0) {
  if (curve === null || typeof curve !== 'object' || depth > 8) return true
  const { pushCandidate, counts, wants, id, name } = context
  const center =
    curve.kind === 'arc' || curve.kind === 'ellipse' ? normalizePoint(curve.center) : null
  if (center !== null && wants('center')) {
    const label = axisCandidateLabel(name, t('struct.auto.75656e25a0'))
    const index = counts.center
    const accepted = pushCandidate(
      {
        kind: 'center',
        point: center,
        id: `axis:${id}:center:${index}`,
        label,
        fullLabel: true,
        ref: { kind: 'axis', axisId: id, part: 'center' },
      },
      'center',
    )
    if (!accepted) return false
  }
  if (curve.kind === 'ellipse' && wants('quadrant')) {
    const normal = normalizeVector(normalizePoint(curve.normal) ?? [0, 0, 0])
    const xAxis = normalizeVector(normalizePoint(curve.xAxis) ?? [0, 0, 0])
    const major = Number(curve.majorRadius)
    const minor = Number(curve.minorRadius)
    if (
      center !== null &&
      normal !== null &&
      xAxis !== null &&
      Number.isFinite(major) &&
      major > 0 &&
      Number.isFinite(minor) &&
      minor > 0
    ) {
      const yAxis = normalizeVector(cross(normal, xAxis))
      if (yAxis !== null) {
        const quadrants = [
          add(center, scale(xAxis, major)),
          add(center, scale(yAxis, minor)),
          add(center, scale(xAxis, -major)),
          add(center, scale(yAxis, -minor)),
        ]
        for (let index = 0; index < quadrants.length; index += 1) {
          const label = axisCandidateLabel(name, t('struct.auto.4e4d74f700'))
          const accepted = pushCandidate(
            {
              kind: 'quadrant',
              point: quadrants[index],
              id: `axis:${id}:quadrant:${counts.quadrant}`,
              label,
              fullLabel: true,
              ref: { kind: 'axis', axisId: id, quadrant: index },
            },
            'quadrant',
          )
          if (!accepted) return false
        }
      }
    }
  }
  if (curve.kind === 'polycurve' && Array.isArray(curve.segments)) {
    for (const segment of curve.segments) {
      if (!collectCurveCandidates(segment, context, depth + 1)) return false
    }
  }
  return true
}

/**
 * 生成轴线捕捉候选（ADR-0070 M2；纯逻辑，不 import three / DOM）。
 *
 * @param {{
 *   axes?: readonly object[]|null,          // 文档 `document.axes`（名称 + 曲线参数）
 *   axesGeometry?: readonly object[]|null,  // `/api/struct/state.axesGeometry`（采样点）
 *   settings?: object|null,                 // 内核 SnapSettings；关掉的类型不生成
 *   hiddenAxisIds?: Iterable<number>|null,
 *   showAxes?: boolean,
 * }} [input]
 * @returns {{candidates: object[], diagnostics: object}}
 *
 * 生成口径：
 *  - `endpoint`：开放曲线首/末点；闭合曲线只给接缝点（`points[0]`，去重）；
 *  - `midpoint`：按**弧长**中点（采样折线累计长度取半；闭合含接缝段）；
 *  - `center` / `quadrant`：从文档 `curve` 参数读（采样点只用于端点/中点/求交）；
 *  - `intersection`：两轴采样折线逐段求交（容差 1e-6 m），**标注 approximate**，
 *    同轴/平行/重合不产生候选；
 *  - 候选 `id` = `axis:<axisId>:<kind>:<index>`，`label` = `轴线 <名称或 #id> · <类型>`；
 *  - 三层显隐与 M1 拾取同一口径（`isAxisSnapVisible`）。
 */
export function axisSnapCandidates({
  axes,
  axesGeometry,
  settings,
  hiddenAxisIds,
  showAxes,
} = {}) {
  const counts = { endpoint: 0, midpoint: 0, center: 0, quadrant: 0, intersection: 0 }
  const truncated = { total: false, intersections: false, pairs: false, segments: false }
  const candidates = []
  const visible = []
  const axisDocuments = axisByIdMap(axes)
  const geometryList = Array.isArray(axesGeometry) ? axesGeometry : []
  const enabledKinds = enabledAxisKinds(settings)
  const wants = (kind) => enabledKinds === null || enabledKinds.has(kind)
  let hiddenAxisCount = 0

  for (const geometry of geometryList) {
    if (geometry === null || typeof geometry !== 'object') continue
    const id = positiveId(geometry.id)
    if (id === null) continue
    if (!isAxisSnapVisible(geometry, { showAxes, hiddenAxisIds })) {
      hiddenAxisCount += 1
      continue
    }
    const points = normalizeAxisPoints(geometry.points)
    if (points.length < 2) continue
    const documentAxis = axisDocuments.get(id) ?? null
    visible.push({
      id,
      name: axisDisplayName(documentAxis, id),
      curve: documentAxis?.curve ?? null,
      closed: geometry.closed === true,
      points,
      bounds: axisBounds(points),
    })
  }

  const pushCandidate = (candidate, kind) => {
    if (candidates.length >= SNAP_AXIS_LIMITS.total) {
      truncated.total = true
      return false
    }
    candidates.push(candidate)
    counts[kind] += 1
    return true
  }

  /** 单条轴线的端点 / 弧长中点 / 圆心 / 象限；返回 false = 容量已满。 */
  const pushAxisFeatureCandidates = (axis) => {
    const { id, name, points, closed } = axis
    if (wants('endpoint')) {
      const label = axisCandidateLabel(name, t('struct.auto.681829a781'))
      const pushEndpoint = (point, index, part) =>
        pushCandidate(
          {
            kind: 'endpoint',
            point,
            id: `axis:${id}:endpoint:${index}`,
            label,
            fullLabel: true,
            ref: { kind: 'axis', axisId: id, part },
          },
          'endpoint',
        )
      if (closed) {
        // 闭合曲线只有一个接缝点：首尾是同一个点，生成两个会在标记上重影。
        if (!pushEndpoint(points[0], 0, 'seam')) return false
      } else {
        if (!pushEndpoint(points[0], 0, 'start')) return false
        const last = points[points.length - 1]
        // 退化/"视觉闭合但未标 closed"的曲线也去重，避免同一点两个端点候选。
        if (distanceSquared(points[0], last) > EPSILON * EPSILON) {
          if (!pushEndpoint(last, 1, 'end')) return false
        }
      }
    }
    if (wants('midpoint')) {
      const totalLength = axisArcLength(points, closed)
      if (totalLength > EPSILON) {
        const midpoint = pointAtArcLength(points, closed, totalLength / 2)
        if (midpoint !== null) {
          const accepted = pushCandidate(
            {
              kind: 'midpoint',
              point: midpoint,
              id: `axis:${id}:midpoint:0`,
              label: axisCandidateLabel(name, t('struct.auto.427317adc4')),
              fullLabel: true,
              ref: { kind: 'axis', axisId: id, part: 'midpoint' },
            },
            'midpoint',
          )
          if (!accepted) return false
        }
      }
    }
    if ((wants('center') || wants('quadrant')) && axis.curve !== null) {
      return collectCurveCandidates(axis.curve, {
        id,
        name,
        counts,
        wants,
        pushCandidate,
      })
    }
    return true
  }

  for (const axis of visible) {
    if (!pushAxisFeatureCandidates(axis)) break
    if (truncated.total) break
  }

  // 交点：只在容量还有、类型开启时做两两求交。先按 AABB 剪枝，再逐段求交；
  // 求交是采样折线的**近似**，每个候选都带 `approximate: true`、label 带 ≈。
  let pairChecks = 0
  let segmentChecks = 0
  if (!truncated.total && wants('intersection') && visible.length > 1) {
    const intersectionIndexByAxis = new Map()
    outer: for (let left = 0; left < visible.length; left += 1) {
      const first = visible[left]
      for (let right = left + 1; right < visible.length; right += 1) {
        const second = visible[right]
        if (!boundsOverlap(first.bounds, second.bounds, SNAP_AXIS_INTERSECTION_TOLERANCE)) {
          continue
        }
        pairChecks += 1
        if (pairChecks > SNAP_AXIS_LIMITS.pairs) {
          truncated.pairs = true
          break outer
        }
        const found = []
        let stopped = false
        forEachAxisSegment(first.points, first.closed, (p1, p2) => {
          forEachAxisSegment(second.points, second.closed, (q1, q2) => {
            if (
              !segmentBoundsOverlap(
                p1,
                p2,
                q1,
                q2,
                SNAP_AXIS_INTERSECTION_TOLERANCE,
              )
            ) {
              return
            }
            segmentChecks += 1
            if (segmentChecks > SNAP_AXIS_LIMITS.segments) {
              truncated.segments = true
              stopped = true
              return false
            }
            const point = segmentIntersectionPoint(
              p1,
              p2,
              q1,
              q2,
              SNAP_AXIS_INTERSECTION_TOLERANCE,
            )
            if (point === null) return
            // 相邻采样段会在公共顶点处重复报同一个交点：同一条轴对去重。
            if (
              found.some(
                (existing) =>
                  distanceSquared(existing, point) <=
                  SNAP_AXIS_INTERSECTION_TOLERANCE ** 2,
              )
            ) {
              return
            }
            if (counts.intersection >= SNAP_AXIS_LIMITS.intersections) {
              truncated.intersections = true
              stopped = true
              return false
            }
            found.push(point)
            const index = intersectionIndexByAxis.get(first.id) ?? 0
            const accepted = pushCandidate(
              {
                kind: 'intersection',
                point,
                id: `axis:${first.id}:intersection:${index}`,
                label: axisCandidateLabel(first.name, t('struct.auto.2ffb88fa93')),
                fullLabel: true,
                approximate: true,
                ref: {
                  kind: 'axis',
                  axisId: first.id,
                  otherAxisId: second.id,
                },
              },
              'intersection',
            )
            if (!accepted) {
              stopped = true
              return false
            }
            intersectionIndexByAxis.set(first.id, index + 1)
            return
          })
          if (stopped) return false
        })
        if (stopped) break outer
      }
    }
  }

  return {
    candidates,
    diagnostics: {
      axisCount: geometryList.length,
      visibleAxisCount: visible.length,
      hiddenAxisCount,
      candidateCount: candidates.length,
      counts: { ...counts },
      visibleAxisIds: visible.map((axis) => axis.id),
      limits: { ...SNAP_AXIS_LIMITS },
      truncated: { ...truncated },
      pairChecks,
      segmentChecks,
    },
  }
}

/* ───────────────────── M2：参照（只读底图）捕捉候选 ───────────────────── */

function referenceSnapLabel(name, part) {
  return t('struct.auto.56e16d769b', { p0: name, p1: part })
}

/** 参照几何的线段清单（只读显示数据；不参与拾取，只用于捕捉候选）。 */
function referenceSnapSegments(references) {
  const segments = []
  let truncated = false
  outer: for (const reference of references) {
    const id = typeof reference?.id === 'string' ? reference.id : String(reference?.id ?? '')
    const rawName = typeof reference?.name === 'string' ? reference.name.trim() : ''
    const name = rawName === '' ? id : rawName
    const layers = Array.isArray(reference?.layers) ? reference.layers : EMPTY_LIST
    for (const layer of layers) {
      const positions = layer?.positions
      if (!Array.isArray(positions)) continue
      for (let offset = 0; offset + 5 < positions.length; offset += 6) {
        if (segments.length >= SNAP_REFERENCE_LIMITS.inputSegments) {
          truncated = true
          break outer
        }
        const from = normalizePoint([
          positions[offset],
          positions[offset + 1],
          positions[offset + 2],
        ])
        const to = normalizePoint([
          positions[offset + 3],
          positions[offset + 4],
          positions[offset + 5],
        ])
        if (from === null || to === null) continue
        segments.push({
          referenceId: id,
          referenceName: name,
          layer: typeof layer?.name === 'string' ? layer.name : '',
          from,
          to,
        })
      }
    }
  }
  return { segments, truncated }
}

function snapPointKey(referenceId, point) {
  const scale = 1e6
  return `${referenceId}:${Math.round(point[0] * scale)}:${Math.round(point[1] * scale)}:${Math.round(
    point[2] * scale,
  )}`
}

/**
 * 生成参照的端点 / 中点 / 交点捕捉候选（M2）。
 *
 * 参照仍是只读显示层：候选只用于吸附定位，点选命中参照端点不会落到节点
 * （`snapPointerAction` 只认 numerical joint id；参照候选的 id 带 `reference:`
 * 前缀）。显隐与显示层同一口径（`visibleReferences`：隐藏 / 解析失败的不生成）。
 *
 * @param {{
 *   referencesGeometry?: readonly object[]|null,
 *   showReferences?: boolean,
 *   settings?: object|null,
 * }} [input]
 * @returns {{candidates: object[], diagnostics: object}}
 */
export function referenceSnapCandidates({
  referencesGeometry,
  showReferences,
  settings,
} = {}) {
  const counts = { endpoint: 0, midpoint: 0, intersection: 0 }
  const truncated = {
    total: false,
    intersections: false,
    pairs: false,
    segmentChecks: false,
    inputSegments: false,
  }
  const candidates = []
  const references = visibleReferences(referencesGeometry, { showReferences })
  const { segments, truncated: inputTruncated } = referenceSnapSegments(references)
  if (inputTruncated) truncated.inputSegments = true
  const enabledKinds = enabledAxisKinds(settings)
  const wants = (kind) => enabledKinds === null || enabledKinds.has(kind)
  const limits = SNAP_REFERENCE_LIMITS

  const pushCandidate = (candidate, kind) => {
    if (candidates.length >= limits.total) {
      truncated.total = true
      return false
    }
    candidates.push(candidate)
    counts[kind] += 1
    return true
  }

  // 端点：同一参照内去重（相邻线段共享端点只出一个候选）。
  let endpointIndex = 0
  if (wants('endpoint')) {
    const seen = new Set()
    let stopped = false
    for (const segment of segments) {
      for (const point of [segment.from, segment.to]) {
        const key = snapPointKey(segment.referenceId, point)
        if (seen.has(key)) continue
        seen.add(key)
        const accepted = pushCandidate(
          {
            kind: 'endpoint',
            point,
            id: `reference:${segment.referenceId}:endpoint:${endpointIndex}`,
            label: referenceSnapLabel(segment.referenceName, t('struct.auto.681829a781')),
            fullLabel: true,
            ref: {
              kind: 'reference',
              referenceId: segment.referenceId,
              layer: segment.layer,
              part: 'endpoint',
            },
          },
          'endpoint',
        )
        endpointIndex += 1
        if (!accepted) {
          stopped = true
          break
        }
      }
      if (stopped) break
    }
  }

  // 中点：每条线段一个（零长度跳过）。
  let midpointIndex = 0
  if (wants('midpoint') && !truncated.total) {
    for (const segment of segments) {
      if (distanceSquared(segment.from, segment.to) <= EPSILON * EPSILON) continue
      const accepted = pushCandidate(
        {
          kind: 'midpoint',
          point: midpointOf(segment.from, segment.to),
          id: `reference:${segment.referenceId}:midpoint:${midpointIndex}`,
          label: referenceSnapLabel(segment.referenceName, t('struct.auto.427317adc4')),
          fullLabel: true,
          ref: {
            kind: 'reference',
            referenceId: segment.referenceId,
            layer: segment.layer,
            part: 'midpoint',
          },
        },
        'midpoint',
      )
      midpointIndex += 1
      if (!accepted) break
    }
  }

  // 交点：可见参照线段两两求交（AABB 剪枝）。交点是采样折线近似，带 ≈。
  let pairChecks = 0
  let segmentChecks = 0
  if (wants('intersection') && !truncated.total && segments.length > 1) {
    const seen = new Set()
    let intersectionIndex = 0
    outer: for (let left = 0; left < segments.length; left += 1) {
      const first = segments[left]
      for (let right = left + 1; right < segments.length; right += 1) {
        const second = segments[right]
        if (!segmentBoundsOverlap(first.from, first.to, second.from, second.to, SNAP_AXIS_INTERSECTION_TOLERANCE)) {
          continue
        }
        pairChecks += 1
        if (pairChecks > limits.pairs) {
          truncated.pairs = true
          break outer
        }
        segmentChecks += 1
        if (segmentChecks > limits.segmentChecks) {
          truncated.segmentChecks = true
          break outer
        }
        const point = segmentIntersectionPoint(
          first.from,
          first.to,
          second.from,
          second.to,
          SNAP_AXIS_INTERSECTION_TOLERANCE,
        )
        if (point === null) continue
        // 相邻线段共享的顶点 / 端点落点由 endpoint 候选负责；交点只报真交叉，
        // 避免每个折线拐点都多出一个「交点(≈)」候选。
        const toleranceSquared = SNAP_AXIS_INTERSECTION_TOLERANCE ** 2
        if (
          distanceSquared(point, first.from) <= toleranceSquared ||
          distanceSquared(point, first.to) <= toleranceSquared ||
          distanceSquared(point, second.from) <= toleranceSquared ||
          distanceSquared(point, second.to) <= toleranceSquared
        ) {
          continue
        }
        const key = snapPointKey('intersection', point)
        if (seen.has(key)) continue
        if (counts.intersection >= limits.intersections) {
          truncated.intersections = true
          break outer
        }
        seen.add(key)
        const accepted = pushCandidate(
          {
            kind: 'intersection',
            point,
            id: `reference:${first.referenceId}:intersection:${intersectionIndex}`,
            label: referenceSnapLabel(first.referenceName, t('struct.auto.2ffb88fa93')),
            fullLabel: true,
            approximate: true,
            ref: {
              kind: 'reference',
              referenceId: first.referenceId,
              otherReferenceId: second.referenceId,
              layers: [first.layer, second.layer],
              part: 'intersection',
            },
          },
          'intersection',
        )
        intersectionIndex += 1
        if (!accepted) break outer
      }
    }
  }

  return {
    candidates,
    diagnostics: {
      referenceCount: references.length,
      segmentCount: segments.length,
      candidateCount: candidates.length,
      counts: { ...counts },
      limits: { ...limits },
      truncated: { ...truncated },
      pairChecks,
      segmentChecks,
    },
  }
}

/**
 * 生成结构专业的几何捕捉候选（节点 / 构件端点 / 框架中点 + 轴线候选）。
 *
 * 入参就是需求给出的最小契约：`nodes: [{id, coords}]`（节点的坐标来源，
 * 通常由 {@link collectSnapNodes} 从文档 + 派生几何合并而来）、
 * `members: [{id, joints:[i,j]}]`（构件端点引用 joint id）。
 *
 * ADR-0070 M2：可选 `axes` / `axesGeometry` / `showAxes` / `hiddenAxisIds` /
 * `settings`；给齐时把 {@link axisSnapCandidates} 的候选追加在构件候选之后
 * （类型优先级仍由内核统一裁决，专业层不另写一套）。
 *
 * 输出元素是内核的 `SnapCandidate`，额外带 `ref`（来源描述）：
 *  - `{kind:'node', jointId}`；
 *  - `{kind:'endpoint', memberId, end, jointId}`；
 *  - `{kind:'midpoint', memberId}`；
 *  - `{kind:'axis', axisId, …}`（轴线候选，见 `axisSnapCandidates`）。
 *
 * 非法数据逐条跳过、不抛异常：pointermove 热路径上一条坏文档不应让视口崩。
 *
 * @param {{nodes?: readonly unknown[]|null, members?: readonly unknown[]|null,
 *          axes?: readonly object[]|null, axesGeometry?: readonly object[]|null,
 *          settings?: object|null, hiddenAxisIds?: Iterable<number>|null,
 *          showAxes?: boolean}} [input]
 * @returns {object[]} `SnapCandidate & {ref: object}` 列表
 */
export function buildSnapCandidates({
  nodes,
  members,
  axes,
  axesGeometry,
  referencesGeometry,
  showReferences,
  settings,
  hiddenAxisIds,
  showAxes,
} = {}) {

  const candidates = []
  const byId = new Map()
  const nodeList = Array.isArray(nodes) ? nodes : EMPTY_LIST

  for (const node of nodeList) {
    if (node === null || typeof node !== 'object') continue
    const id = positiveId(node.id)
    if (id === null || byId.has(id)) continue
    const point = normalizePoint(node.coords)
    if (point === null) continue
    byId.set(id, point)
    candidates.push({
      kind: 'node',
      point,
      id: String(id),
      ref: { kind: 'node', jointId: id },
    })
  }

  const memberList = Array.isArray(members) ? members : EMPTY_LIST
  for (const member of memberList) {
    if (member === null || typeof member !== 'object') continue
    const memberId = positiveId(member.id)
    if (memberId === null) continue
    const ends = memberEndsOf(member, byId)
    if (ends === null) continue

    if (ends.i.point !== null) {
      candidates.push({
        kind: 'endpoint',
        point: [ends.i.point[0], ends.i.point[1], ends.i.point[2]],
        // id = 端点所属 joint：点选命中端点时直接落到节点（见文件头）。
        id: String(ends.i.jointId),
        // label = 构件 id：标记文字显示「端点 12」，用户能确认吸的是哪根构件。
        label: String(memberId),
        ref: { kind: 'endpoint', memberId, end: 'i', jointId: ends.i.jointId },
      })
    }
    if (ends.j.point !== null && ends.lastIndex !== 0 && ends.j.jointId !== ends.i.jointId) {
      candidates.push({
        kind: 'endpoint',
        point: [ends.j.point[0], ends.j.point[1], ends.j.point[2]],
        id: String(ends.j.jointId),
        label: String(memberId),
        ref: { kind: 'endpoint', memberId, end: 'j', jointId: ends.j.jointId },
      })
    }

    // 中点只对框架构件生成：面构件的"中点"是角点平均，没有工程语义。
    if (member.kind !== 'surface' && ends.i.point !== null && ends.j.point !== null) {
      const delta = subtract(ends.j.point, ends.i.point)
      if (lengthOf(delta) > EPSILON) {
        candidates.push({
          kind: 'midpoint',
          point: [
            (ends.i.point[0] + ends.j.point[0]) / 2,
            (ends.i.point[1] + ends.j.point[1]) / 2,
            (ends.i.point[2] + ends.j.point[2]) / 2,
          ],
          id: String(memberId),
          ref: { kind: 'midpoint', memberId },
        })
      }
    }
    // TODO(构件交点)：构件之间还没有"世界线段求交 → 世界点"的通用契约；
    // 轴线交点由 `axisSnapCandidates` 生成（见 ADR-0070 M2），不伪造构件交点。
  }

  const axisResult = axisSnapCandidates({
    axes,
    axesGeometry,
    settings,
    hiddenAxisIds,
    showAxes,
  })
  for (const candidate of axisResult.candidates) candidates.push(candidate)

  // M2：参照（只读显示层）的端点 / 中点 / 交点进入同一份候选表；
  // 类型优先级仍由内核统一裁决。参照候选的 ref.kind = 'reference'，不能被
  // 当作节点或构件选中（snapPointerAction 只认节点 / 构件的数值 id）。
  const referenceResult = referenceSnapCandidates({
    referencesGeometry,
    showReferences,
    settings,
  })
  for (const candidate of referenceResult.candidates) candidates.push(candidate)

  return candidates
}

/**
 * 网格候选：把光标在工作平面上的落点按 `spacing` 取整。
 *
 * 为什么在**平面局部坐标**里取整：内核 `snapPointToGrid` 的契约是"只把 X / Y
 * 取整、Z 不变"，在 XY 平面上正好；但 XZ / YZ 立面需要沿平面 u/v 取整，
 * 直接把世界 X/Y 取整会得到平面外的点。这里用 `snapPointToGrid([a,b,0])`
 * 只借用内核的取整/浮点清洗，再映射回世界，保证三种工作平面同一口径。
 *
 * 没有 `plane` 时退回内核的世界 X/Y 取整（单测与旧调用点可用）。
 *
 * @param {{plane?: object|null, point?: readonly number[]|null, spacing?: number}} [input]
 * @returns {object|null} `SnapCandidate & {ref:{kind:'grid'}}`；非法输入 null
 */
export function gridSnapCandidate({ plane, point, spacing } = {}) {
  const world = normalizePoint(point)
  if (world === null) return null
  if (!isFiniteNumber(spacing) || spacing <= 0) return null
  const base = normalizePlane(plane)
  if (base === null) {
    const snapped = snapPointToGrid(world, spacing)
    return snapped === null
      ? null
      : { kind: 'grid', point: snapped, ref: { kind: 'grid' } }
  }
  const offset = subtract(world, base.origin)
  const a = dot(offset, base.u)
  const b = dot(offset, base.v)
  const local = snapPointToGrid([a, b, 0], spacing)
  if (local === null) return null
  const snapped = [
    base.origin[0] + local[0] * base.u[0] + local[1] * base.v[0],
    base.origin[1] + local[0] * base.u[1] + local[1] * base.v[1],
    base.origin[2] + local[0] * base.u[2] + local[1] * base.v[2],
  ]
  return { kind: 'grid', point: snapped, ref: { kind: 'grid' } }
}

/** 从 `view` 里取 16 元列主序矩阵；不是矩阵返回 null。 */
function matrixElementsOf(view) {
  if (Array.isArray(view) && view.length >= MATRIX_ELEMENTS) return view
  if (view !== null && typeof view === 'object') {
    const elements = view.elements
    if (Array.isArray(elements) && elements.length >= MATRIX_ELEMENTS) return elements
    if (ArrayBuffer.isView(elements) && elements.length >= MATRIX_ELEMENTS) return elements
  }
  return null
}

/**
 * 世界点 → 画布 CSS 像素的投影（与视口同一条换算）。
 *
 * @param {((point:number[], size?:object) => unknown)|object|null} view
 *   投影函数，或 world→clip 的 4×4 矩阵
 * @param {{width:number, height:number}|null} [fallbackSize]
 * @returns {((point:number[], size?:object) => number[]|null)|null}
 */
export function createSnapProjector(view, fallbackSize = null) {
  if (typeof view === 'function') {
    return (point, size) => {
      try {
        return view(point, size ?? fallbackSize ?? undefined) ?? null
      } catch {
        // 注入的投影函数抛错只意味着"这个点不可见"，不能让一次 pointermove 崩。
        return null
      }
    }
  }
  const elements = matrixElementsOf(view)
  if (elements === null) return null
  return (point, size) => {
    const width = size?.width ?? fallbackSize?.width
    const height = size?.height ?? fallbackSize?.height
    if (!isFiniteNumber(width) || !isFiniteNumber(height) || width <= 0 || height <= 0) {
      return null
    }
    if (!Array.isArray(point) || point.length < 3) return null
    const x = point[0]
    const y = point[1]
    const z = point[2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
    const w = elements[3] * x + elements[7] * y + elements[11] * z + elements[15]
    // w <= 0 是相机背后（透视除法会翻到屏幕另一侧），必须剔除。
    if (!(w > EPSILON)) return null
    const nx = (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) / w
    const ny = (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) / w
    if (!isFiniteNumber(nx) || !isFiniteNumber(ny)) return null
    return [((nx + 1) / 2) * width, ((1 - ny) / 2) * height]
  }
}

/** 指针归一化：坐标必须有限；宽高缺失时用 `size` 补。 */
function normalizePointer(pointer, size) {
  if (pointer === null || typeof pointer !== 'object') return null
  const x = pointer.x
  const y = pointer.y
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null
  const width = isFiniteNumber(pointer.width) && pointer.width > 0 ? pointer.width : size?.width
  const height = isFiniteNumber(pointer.height) && pointer.height > 0 ? pointer.height : size?.height
  const normalized = { x, y }
  if (isFiniteNumber(width) && isFiniteNumber(height) && width > 0 && height > 0) {
    normalized.width = width
    normalized.height = height
  }
  return normalized
}

/** 按 kind + id + label + 坐标反查命中候选（内核只回传投影后的副本）。 */
function findHitCandidate(candidates, hit) {
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (candidate.kind !== hit.kind) continue
    const id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : undefined
    if (id !== hit.id) continue
    const label =
      typeof candidate.label === 'string' && candidate.label.length > 0
        ? candidate.label
        : snapKindLabel(candidate.kind)
    if (label !== hit.label) continue
    const point = candidate.point
    if (!Array.isArray(point)) continue
    if (
      point[0] !== hit.point[0] ||
      point[1] !== hit.point[1] ||
      point[2] !== hit.point[2]
    ) {
      continue
    }
    return candidate
  }
  return null
}

/**
 * 组装一份完整的候选列表（几何候选 + 可选的网格候选）。
 *
 * 网格候选依赖光标落点，**不能**和几何候选一起缓存；调用方可以只传几何候选
 * 给 {@link pickStructSnap}，也可以在这里一次拼好（测试 / 单次查询用）。
 *
 * @param {{
 *   nodes?: readonly unknown[]|null,
 *   members?: readonly unknown[]|null,
 *   axes?: readonly object[]|null,
 *   axesGeometry?: readonly object[]|null,
 *   hiddenAxisIds?: Iterable<number>|null,
 *   showAxes?: boolean,
 *   settings?: object|null,
 *   grid?: {plane?: object|null, point?: readonly number[]|null, spacing?: number}|null,
 * }} [input]
 * @returns {object[]}
 */
export function snapCandidatesAt({
  nodes,
  members,
  axes,
  axesGeometry,
  referencesGeometry,
  showReferences,
  hiddenAxisIds,
  showAxes,
  settings,
  grid,
} = {}) {
  const candidates = buildSnapCandidates({
    nodes,
    members,
    axes,
    axesGeometry,
    referencesGeometry,
    showReferences,
    hiddenAxisIds,
    showAxes,
    settings,
  })
  const activeSettings = settings ?? createSnapSettings()
  if (activeSettings.enabled === false || grid === null || grid === undefined) return candidates
  const candidate = gridSnapCandidate(grid)
  // 类型过滤交给内核（它按 settings.kinds 过滤）；这里生成后再让它筛，避免
  // 两处各维护一份"哪些类型该出现"的规则。
  if (candidate !== null) candidates.push(candidate)
  return candidates
}

/**
 * 内核最近命中 + 专业层来源反查。
 *
 * @param {{
 *   candidates?: readonly object[]|null,   // 已缓存的候选；省略时用 nodes/members/axes 现建
 *   nodes?: readonly unknown[]|null,
 *   members?: readonly unknown[]|null,
 *   axes?: readonly object[]|null,
 *   axesGeometry?: readonly object[]|null,
 *   hiddenAxisIds?: Iterable<number>|null,
 *   showAxes?: boolean,
 *   view?: Function|object|null,           // 投影函数或 world→clip 矩阵
 *   pointer?: {x:number, y:number, width?:number, height?:number}|null,
 *   size?: {width:number, height:number}|null,
 *   settings?: object|null,
 *   filter?: (candidate: object) => boolean,  // 屏幕半径内的可选性/遮挡过滤
 * }} [input]
 * @returns {(object & {snapped:true, ref:object|null})|null}
 */
export function pickStructSnap({
  candidates,
  nodes,
  members,
  axes,
  axesGeometry,
  referencesGeometry,
  showReferences,
  hiddenAxisIds,
  showAxes,
  view,
  pointer,
  size,
  settings,
  filter,
} = {}) {
  const project = createSnapProjector(view, size)
  if (project === null) return null
  const normalizedPointer = normalizePointer(pointer, size)
  if (normalizedPointer === null) return null
  const list = Array.isArray(candidates)
    ? candidates
    : buildSnapCandidates({
        nodes,
        members,
        axes,
        axesGeometry,
        referencesGeometry,
        showReferences,
        hiddenAxisIds,
        showAxes,
        settings,
      })
  if (list.length === 0) return null
  const hit = pickSnapCandidate(
    list,
    project,
    normalizedPointer,
    settings,
    typeof filter === 'function' ? { filter } : undefined,
  )
  if (hit === null) return null
  const candidate = findHitCandidate(list, hit)
  return {
    ...hit,
    snapped: true,
    ref:
      candidate !== null && candidate.ref !== undefined && candidate.ref !== null
        ? candidate.ref
        : null,
    // 轴线候选的扩展字段：`fullLabel` 让标记文字不再二次拼类型（label 已是
    // 「轴线 A1 · 端点」）；`approximate` 让状态栏/验收能显示「≈」并不宣称解析精确。
    ...(candidate?.fullLabel === true ? { fullLabel: true } : {}),
    ...(candidate?.approximate === true ? { approximate: true } : {}),
  }
}

/**
 * 标记文字：「类型 构件 id」。候选没带 label 时只显示类型（如「节点」「中点」）。
 *
 * 轴线候选的 label 已经是完整文字（`轴线 A1 · 交点(≈)`），由
 * {@link pickStructSnap} 透传 `fullLabel:true`；此时**原样返回**，不再拼成
 * 「交点 轴线 A1 · 交点(≈)」。
 *
 * @param {{kind:string, label?:string, fullLabel?:boolean}|null|undefined} hit
 * @returns {string}
 */
export function snapLabelText(hit) {
  if (hit === null || hit === undefined || typeof hit !== 'object') return ''
  const label = typeof hit.label === 'string' ? hit.label.trim() : ''
  if (hit.fullLabel === true && label !== '') return label
  const kindLabel = snapKindLabel(hit.kind)
  return label === '' || label === kindLabel ? kindLabel : `${kindLabel} ${label}`
}

/**
 * 「捕捉命中时短路射线拾取」的**决策函数**（纯函数，单测可钉）。
 *
 * 只有命中节点 / 构件端点时才短路，且都要能解析出 joint id：
 *  - 节点：`id` 就是 joint id；
 *  - 端点：候选的 `id` / `ref.jointId` 都是端点所属 joint id（见文件头）。
 *
 * 中点 / 网格 / 工作平面落点返回 `{type:'pick'}`：中点落在构件上，原射线
 * 拾取本来就能选中构件，替用户改变选择语义没有收益。
 *
 * @param {object|null|undefined} hit
 * @returns {{type:'select-node', id:number}|{type:'pick'}}
 */
export function snapPointerAction(hit) {
  if (hit === null || hit === undefined || typeof hit !== 'object') return { type: 'pick' }
  // `snapped:false` 是视口的工作平面兜底点，不是捕捉命中。
  if (hit.snapped === false) return { type: 'pick' }
  if (hit.kind !== 'node' && hit.kind !== 'endpoint') return { type: 'pick' }
  const refJointId = positiveId(hit.ref?.jointId)
  const id = refJointId ?? positiveId(hit.id)
  if (id === null) return { type: 'pick' }
  return { type: 'select-node', id }
}

/**
 * 显示偏好 → 内核 `SnapSettings`（唯一一份换算）。
 *
 * `kinds` 是逐类型开关（空数组 = 几何类型全关，只剩网格）；`grid` 是独立
 * 开关，开启时加进内核类型集合。半径交给 `createSnapSettings` clamp（5–30，
 * 非法回默认 10），所以调用方可以放心把 localStorage 里的旧值直接传进来。
 *
 * @param {{
 *   enabled?: unknown, grid?: unknown, radiusPx?: unknown,
 *   kinds?: readonly unknown[]|null,
 * }} [prefs]
 * @returns {import('@building-in-one/bio-viewport').SnapSettings}
 */
export function snapSettingsFromPrefs(prefs = {}) {
  const source = prefs !== null && typeof prefs === 'object' ? prefs : {}
  const kinds = new Set()
  const list = Array.isArray(source.kinds) ? source.kinds : SNAP_DEFAULT_KINDS
  for (const kind of list) {
    if (isSnapKind(kind)) kinds.add(kind)
  }
  if (source.grid === true && !kinds.has('grid')) kinds.add('grid')
  return createSnapSettings({
    enabled: source.enabled !== false,
    kinds,
    radiusPx: source.radiusPx,
  })
}
