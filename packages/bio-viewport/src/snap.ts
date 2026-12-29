/**
 * 对象捕捉（osnap）的**文档无关内核**：候选 → 屏幕最近命中 → 网格吸附。
 *
 * 为什么单独抽一层：CAD3D 的 `geo-snap.js` 已经把 Rhino 式捕捉跑通（端点/交点/
 * 中心/中点/最近点/网格 + 0.5 px 同距带 + 5–30 px 半径），但候选生成绑在
 * `ArchDocument` 上；结构专业要做节点/构件端点/中点/交点，若直接复制就是上千行
 * 重复。这里只保留"任何专业都成立"的部分：
 *
 *  - 候选的**来源**由专业层实现（`SnapCandidateSource`），内核不知道文档；
 *  - 世界→屏幕的**投影**由调用方注入（`SnapProject`），与视口的拾取/渲染共用
 *    同一条换算，内核不引入第二套相机/矩阵；
 *  - 命中判定（距离优先 + 0.5 px 同距带内按类型优先级）、类型开关、半径
 *    clamp、网格取整都是纯函数。
 *
 * 不 import three、不碰 DOM：Node 单测可直接跑（见 `snap.test.ts`）。
 *
 * ## 专业层如何接入（契约）
 *
 * 1. **专业层**实现 `SnapCandidateSource`：`candidates(pointer)` 返回世界坐标
 *    候选。结构专业的映射：
 *      - `'node'`：结点（joint / 派生 node 的坐标）；
 *      - `'endpoint'`：构件 i / j 端；
 *      - `'midpoint'`：构件中点；
 *      - `'intersection'`：屏幕空间求交后映射回的世界点（用与视口同一条 `project`
 *        的相机口径）；若专业层只拿得到世界线段，也可以在世界空间求交——内核
 *        不关心怎么算，只关心候选点的世界坐标；
 *      - `'center'` / `'quadrant'`：圆/弧构件（有的话）。
 *    CAD3D 未来迁移时：`endpoint` / `intersection` / `center` / `midpoint` /
 *    `quadrant` / `nearest` / `grid` 同名直搬；`point` / `vertex` / `knot` 归并为
 *    `node`；`perpendicular` / `tangent` 不在公共集合里，专业层可自带候选类型并
 *    扩展 `SnapKind`。**本次不改 CAD3D**。
 *
 * 2. **视口层**在 `pointermove`：
 *      const candidates = source.candidates(pointer)
 *      const hit = pickSnapCandidate(candidates, project, pointer, settings)
 *    命中后画捕捉标记（标记渲染不在本模块；`hit.kind` / `hit.label` 足够渲染），
 *    单击时用 `hit.point` 作为构造点；需要网格时再调 `snapPointToGrid`。
 *    候选缓存/失效属于视口与专业层（几何/文档引用变了才重建），内核不做缓存。
 *
 * 3. **投影**：`project(point, size)` 必须就是视口"世界点 → 画布 CSS 像素"的那
 *    一份换算（通常是 camera + canvas rect）。`size` 从 `pointer.width/height`
 *    透传；闭包已经捕获画布尺寸时可以忽略它。返回 `null` / `undefined` 表示
 *    不可见（相机后方 / 被裁剪），该候选直接跳过。
 *
 * 4. **网格**：构造平面求交在视口里做，内核只把 X / Y 按 spacing 取整；Z 保持
 *    不变（点已经落在构造平面上，改 Z 反而会离开平面）。
 *
 * ## 类型集合为什么是这 8 个
 *
 * 公共集合只收"跨专业都成立"的几何语义；CAD3D 的 `point` / `vertex` / `knot`
 * 本质都是"文档里的一个节点"，合并为 `node`，避免内核跟着某个文档模型长。
 * 以后某专业要 `perpendicular` / `tangent`，应当扩展 `SnapKind`，而不是在专业层
 * 复制一遍命中逻辑。
 */

/** 世界坐标三元组（只读；内核不做任何单位换算）。 */
export type SnapPoint = readonly [number, number, number]

/**
 * 捕捉类型。
 *
 * 顺序即优先级：声明顺序与 {@link SNAP_KIND_PRIORITY} 一致，便于状态栏/设置
 * 对话框按同一顺序展示。`grid` 是"网格吸附"而不是几何对象，优先级最低。
 */
export type SnapKind =
  | 'endpoint'
  | 'intersection'
  | 'node'
  | 'quadrant'
  | 'center'
  | 'midpoint'
  | 'nearest'
  | 'grid'

/** 全部捕捉类型（顺序 = 展示顺序 = 优先级顺序）。 */
export const SNAP_KINDS: readonly SnapKind[] = Object.freeze([
  'endpoint',
  'intersection',
  'node',
  'quadrant',
  'center',
  'midpoint',
  'nearest',
  'grid',
])

/** 类型 → 中文名（状态栏、捕捉标记、命令提示共用）。 */
export const SNAP_KIND_LABELS: Readonly<Record<SnapKind, string>> = Object.freeze({
  endpoint: '端点',
  intersection: '交点',
  node: '节点',
  quadrant: '象限',
  center: '中心',
  midpoint: '中点',
  nearest: '最近点',
  grid: '网格',
})

/**
 * 类型优先级：数字小的先赢。
 *
 * 只有**同距带（0.5 px）内**才参与裁决，所以这里表达的是"同样近时谁更不可
 * 替代"：端点 > 交点 > 节点 > 象限 > 中心 > 中点 > 最近点 > 网格。
 * 迁移自 CAD3D（其 `point`/`vertex`/`knot` 三档在本内核里合并为 `node`）。
 * 改动顺序必须同步改 `snap.test.ts` 的期望值。
 */
export const SNAP_KIND_PRIORITY: Readonly<Record<SnapKind, number>> = Object.freeze({
  endpoint: 0,
  intersection: 1,
  node: 2,
  quadrant: 3,
  center: 4,
  midpoint: 5,
  nearest: 6,
  grid: 7,
})

/** `SNAP_KINDS` 的运行时集合（校验未知字符串用）。 */
const SNAP_KIND_SET: ReadonlySet<string> = new Set(SNAP_KINDS)

/** 捕捉半径下限（CSS px）。 */
export const SNAP_RADIUS_MIN = 5

/** 捕捉半径上限（CSS px）。 */
export const SNAP_RADIUS_MAX = 30

/** 捕捉半径默认值（CSS px）。 */
export const SNAP_RADIUS_DEFAULT = 10

/**
 * 同距带：屏幕距离差 ≤ 0.5 px 才算"一样近"，此时才让类型优先级说话。
 *
 * 为什么需要它：光标正下方 1 px 的最近点应该赢过 8 px 外的端点；但两个候选
 * 只差零点几像素时，端点比"曲线上最近点"更不可替代（Rhino 的 osnap 也是这个
 * 口径）。0.5 px 小到用户不会觉得"吸附到了旁边"，又足以吸收投影抖动。
 */
export const SNAP_DISTANCE_BAND_PX = 0.5

/** 浮点比较容差：与像素阈值同一量级，边界值算命中。 */
const SNAP_EPSILON = 1e-9

/** 一个捕捉候选（世界坐标 + 可选的稳定 id / 显示文字）。 */
export interface SnapCandidate {
  readonly kind: SnapKind
  readonly point: SnapPoint
  /** 稳定对象 id（结点/构件端点等），宿主可用来高亮或解析选择。 */
  readonly id?: string
  /** 显示文字覆盖（如 "节点 N12"）；缺省由 `snapKindLabel(kind)` 给出。 */
  readonly label?: string
}

/**
 * 专业层的候选来源（由视口层持有并调用；内核不直接调用它）。
 *
 * 为什么内核不消费这个接口：候选的生成与缓存绑在专业文档上（结构 store /
 * CAD3D `ArchDocument`），失效条件也只有专业层知道。内核只约定形状，
 * 让视口在 `pointermove` 时取一次候选再交给 `pickSnapCandidate`。
 */
export interface SnapCandidateSource {
  /** 当前指针（画布 CSS 像素）下的候选；`width/height` 可用时一并给出。 */
  candidates(pointer: SnapPointer): readonly SnapCandidate[]
}

/** 视口 CSS 尺寸（作为 `project` 的第二参数）。 */
export interface SnapViewportSize {
  readonly width: number
  readonly height: number
}

/** 画布内指针位置（CSS px），可带画布尺寸供投影换算使用。 */
export interface SnapPointer {
  readonly x: number
  readonly y: number
  /** 画布 CSS 宽；与 `height` 同时有效时作为 `project(point, size)` 的 size。 */
  readonly width?: number
  /** 画布 CSS 高。 */
  readonly height?: number
}

/** 投影结果：`{x, y}` 或 `[x, y]` / `[x, y, z]`（z 被忽略）。 */
export type SnapScreenPoint = readonly [number, number]

/**
 * 世界点 → 画布 CSS 像素的投影。
 *
 * 必须复用视口同一条换算（不要在这里重新建一套相机/矩阵）；返回 `null` /
 * `undefined` 表示该点不可见。`size` 可选：闭包已捕获画布尺寸时可忽略。
 */
export type SnapProject = (
  point: SnapPoint,
  size?: SnapViewportSize,
) => SnapScreenPoint | { readonly x: number; readonly y: number } | null | undefined

/**
 * 捕捉设置（不可变快照）。
 *
 * `kinds` 是"逐类型开关"的集合语义；改设置就 `createSnapSettings({ ... })`
 * 生成新对象，避免状态栏/命令/视口各自持有一份可变引用。默认**关闭**网格
 * 吸附：网格会把自由取点吸到整数格，必须显式开启（与 CAD3D 一致）。
 */
export interface SnapSettings {
  readonly enabled: boolean
  readonly kinds: ReadonlySet<SnapKind>
  readonly radiusPx: number
}

/** 一次捕捉命中的结果。 */
export interface SnapHit {
  readonly kind: SnapKind
  /** 命中的世界坐标（新数组，调用方可以安全保存）。 */
  readonly point: SnapPoint
  /** 投影后的画布 CSS 像素（与 `pointer` 同一坐标系）。 */
  readonly screen: SnapScreenPoint
  /** 光标到候选的屏幕距离（CSS px）。 */
  readonly distance: number
  /** 候选自带的稳定 id（原样透传）。 */
  readonly id?: string
  /** 显示文字：候选自带 label 优先，否则是 `snapKindLabel(kind)`。 */
  readonly label: string
}

/**
 * 候选过滤选项。
 *
 * 专业层可以在**屏幕半径内**对候选再做一次可见性判断（例如结构专业用不透明
 * 面板做遮挡）。过滤必须发生在"最近距离"统计之前：被挡住的近候选不能把
 * 真正可见的远候选挤掉。
 */
export interface SnapPickOptions {
  /**
   * 返回 `false` 表示该候选当前不可选（被遮挡 / 隐藏等），直接跳过。
   * 只在候选通过类型开关、投影和屏幕半径后调用，避免为屏幕外候选做昂贵判断。
   */
  readonly filter?: (candidate: SnapCandidate) => boolean
}

/** 是否为合法捕捉类型（用于外部字符串的运行时校验）。 */
export function isSnapKind(value: unknown): value is SnapKind {
  return typeof value === 'string' && SNAP_KIND_SET.has(value)
}

/** 类型 → 中文名；未知类型回退为字符串本身（JS 调用方防御）。 */
export function snapKindLabel(kind: SnapKind): string {
  const label = (SNAP_KIND_LABELS as Readonly<Record<string, string | undefined>>)[kind]
  return label ?? String(kind)
}

/**
 * 捕捉半径归一化：clamp 到 5–30 px，非法值回到默认 10 px。
 *
 * 取整是刻意的：半径最终会显示在状态栏，也会用于像素阈值判断，半像素没有
 * 实际意义；四舍五入后再 clamp，语义与 CAD3D 一致。
 */
export function snapRadius(px: number): number {
  const numeric = Number(px)
  if (!Number.isFinite(numeric)) return SNAP_RADIUS_DEFAULT
  return Math.min(SNAP_RADIUS_MAX, Math.max(SNAP_RADIUS_MIN, Math.round(numeric)))
}

/** 默认类型集合：几何捕捉全开，网格显式关闭（见 `SnapSettings` 注释）。 */
function defaultSnapKinds(): Set<SnapKind> {
  const kinds = new Set<SnapKind>()
  for (const kind of SNAP_KINDS) {
    if (kind !== 'grid') kinds.add(kind)
  }
  return kinds
}

/** 只接受可迭代对象（Set / 数组）；字符串、数字等一律当"未提供"。 */
function iterableOf(value: unknown): Iterable<unknown> | null {
  if (value === null || typeof value !== 'object') return null
  const iterator = (value as { readonly [Symbol.iterator]?: unknown })[Symbol.iterator]
  return typeof iterator === 'function' ? (value as Iterable<unknown>) : null
}

/**
 * 类型集合归一化：过滤未知类型；空集合是合法配置（全部关闭）。
 *
 * 未知类型被丢弃而不是抛错：专业层可能把自己的枚举值传进来，内核只保留自己
 * 认识的类型，升级过程中不会因为多了一个 kind 就整条捕捉链路崩掉。
 */
function normalizeSnapKinds(value: unknown): ReadonlySet<SnapKind> {
  if (value === undefined || value === null) return defaultSnapKinds()
  const iterable = iterableOf(value)
  if (iterable === null) return defaultSnapKinds()
  const kinds = new Set<SnapKind>()
  try {
    for (const kind of iterable) {
      if (isSnapKind(kind)) kinds.add(kind)
    }
  } catch {
    // 自定义可迭代对象抛错时退回默认集合：设置坏掉不应该让 pointermove 崩。
    return defaultSnapKinds()
  }
  return kinds
}

/**
 * 生成捕捉设置快照。
 *
 * 只覆盖传入的字段；`radiusPx` 会 clamp，`kinds` 会过滤未知类型（空集合保留，
 * 表示"全部关闭"）。默认：开启、几何类型全开、网格关闭、半径 10 px。
 */
export function createSnapSettings(patch: Partial<SnapSettings> = {}): SnapSettings {
  const source: Partial<SnapSettings> = typeof patch === 'object' && patch !== null ? patch : {}
  return Object.freeze({
    enabled: source.enabled !== false,
    kinds: normalizeSnapKinds(source.kinds),
    radiusPx: snapRadius(source.radiusPx ?? SNAP_RADIUS_DEFAULT),
  })
}

/** 模块级默认设置（`pickSnapCandidate` 省略 settings 时复用，避免每次分配）。 */
const DEFAULT_SNAP_SETTINGS: SnapSettings = createSnapSettings()

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 校验并复制世界点；畸形值返回 `undefined`（该候选跳过）。 */
function normalizeWorldPoint(value: unknown): SnapPoint | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const x: unknown = value[0]
  const y: unknown = value[1]
  const z: unknown = value[2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return undefined
  return [x, y, z]
}

/** 投影结果归一化为 `[x, y]`；`{x, y}` 与数组两种形态都接受。 */
function normalizeProjected(value: unknown): SnapScreenPoint | undefined {
  if (Array.isArray(value)) {
    const x: unknown = value[0]
    const y: unknown = value[1]
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined
    return [x, y]
  }
  if (value !== null && typeof value === 'object') {
    const record = value as { readonly x?: unknown; readonly y?: unknown }
    const x: unknown = record.x
    const y: unknown = record.y
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined
    return [x, y]
  }
  return undefined
}

/**
 * 安全投影：投影函数抛异常 / 返回畸形值都只意味着"这个点不可见"。
 *
 * 候选可能来自专业层的实时数据，一条坏数据不应让整次 pointermove 抛错。
 */
function projectPoint(
  project: SnapProject,
  point: SnapPoint,
  size: SnapViewportSize | undefined,
): SnapScreenPoint | undefined {
  let projected: unknown
  try {
    projected = project(point, size)
  } catch {
    return undefined
  }
  return normalizeProjected(projected)
}

/** 从指针里取画布尺寸；宽高缺失/非法时不传 size（让 project 用闭包里的值）。 */
function viewportSizeOf(pointer: SnapPointer): SnapViewportSize | undefined {
  const width = pointer.width
  const height = pointer.height
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || width <= 0 || height <= 0) {
    return undefined
  }
  return { width, height }
}

/** 内部评分记录（避免为每个候选分配公开命中对象）。 */
interface ScoredCandidate {
  readonly candidate: SnapCandidate
  readonly kind: SnapKind
  readonly point: SnapPoint
  readonly screen: SnapScreenPoint
  readonly distance: number
}

/**
 * 屏幕最近命中：**距离优先**；只有与最近候选相差 ≤ 0.5 px 的候选才有资格
 * 按类型优先级胜出。
 *
 * 判定分两步，而不是像 CAD3D 旧实现那样逐对比较：
 *
 *  1. 先求所有候选里的最小屏幕距离 `D`；
 *  2. 只保留 `distance ≤ D + 0.5` 的候选，在其中取优先级最小者（同优先级取
 *     更近的，全相同取先出现的）。
 *
 * 为什么改两步：逐对比较 `distance < best.distance - band` 的结果依赖候选顺序
 * ——A(端点, 10.0)、B(节点, 10.4)、C(交点, 10.8) 从 A 开始时 A 赢，从 C 开始时
 * C 赢（中间候选会挡住更优候选）。先取全局最近距离，再在带内比优先级，结果
 * 与顺序无关，语义也仍是"距离优先、0.5 px 内才让优先级说话"。
 *
 * 其他口径：
 *  - `settings.enabled === false` 直接返回 `null`（调用方不先判断也不会吸附）；
 *  - 半径按 `snapRadius` clamp，阈值含边界（距离恰等于半径算命中）；
 *  - 候选类型先过滤再投影，省掉关闭类型的投影成本；
 *  - 畸形候选（非对象、未知 kind、非法点、投影失败）逐条跳过，不抛异常。
 *
 * @param candidates 世界坐标候选（专业层生成）
 * @param project 世界点 → 画布 CSS 像素（与视口同一条换算）
 * @param pointer 画布内指针（CSS px，可带 width/height）
 * @param settings 捕捉设置（省略 = 默认设置）
 */
export function pickSnapCandidate(
  candidates: readonly SnapCandidate[] | null | undefined,
  project: SnapProject | null | undefined,
  pointer: SnapPointer | null | undefined,
  settings?: SnapSettings | null,
  options?: SnapPickOptions | null,
): SnapHit | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null
  if (typeof project !== 'function') return null
  if (pointer === null || pointer === undefined) return null
  if (!isFiniteNumber(pointer.x) || !isFiniteNumber(pointer.y)) return null

  const activeSettings = settings ?? DEFAULT_SNAP_SETTINGS
  if (activeSettings.enabled === false) return null
  // 已归一化的设置直接复用（pointermove 热路径不重新分配集合）；JS 调用方把
  // kinds 写成数组/缺省时，按 createSnapSettings 同一口径归一，而不是拒绝吸附。
  const rawKinds: unknown = activeSettings.kinds
  const kinds: ReadonlySet<SnapKind> =
    rawKinds !== null &&
    typeof rawKinds === 'object' &&
    typeof (rawKinds as { readonly has?: unknown }).has === 'function'
      ? (rawKinds as ReadonlySet<SnapKind>)
      : normalizeSnapKinds(rawKinds)

  const radiusPx = snapRadius(activeSettings.radiusPx)
  const size = viewportSizeOf(pointer)
  const cursorX = pointer.x
  const cursorY = pointer.y
  /** 半径边界含等号：与拾取阈值同一口径。 */
  const maxDistance = radiusPx + SNAP_EPSILON

  const scored: ScoredCandidate[] = []
  let nearestDistance = Infinity
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    const kind: unknown = candidate.kind
    if (!isSnapKind(kind) || !kinds.has(kind)) continue
    const point = normalizeWorldPoint(candidate.point)
    if (point === undefined) continue
    const screen = projectPoint(project, point, size)
    if (screen === undefined) continue
    const distance = Math.hypot(screen[0] - cursorX, screen[1] - cursorY)
    if (!(distance <= maxDistance)) continue
    if (typeof options?.filter === 'function' && !options.filter(candidate)) continue
    if (distance < nearestDistance) nearestDistance = distance
    scored.push({ candidate, kind, point, screen, distance })
  }
  if (scored.length === 0) return null

  // 同距带含等号：距离差恰为 0.5 px 时仍按优先级裁决。
  const bandLimit = nearestDistance + SNAP_DISTANCE_BAND_PX + SNAP_EPSILON
  let best: ScoredCandidate | undefined
  let bestPriority = Infinity
  for (const entry of scored) {
    if (entry.distance > bandLimit) continue
    const priority = SNAP_KIND_PRIORITY[entry.kind]
    if (
      best === undefined ||
      priority < bestPriority ||
      (priority === bestPriority && entry.distance < best.distance)
    ) {
      best = entry
      bestPriority = priority
    }
  }
  if (best === undefined) return null

  const id =
    typeof best.candidate.id === 'string' && best.candidate.id.length > 0
      ? best.candidate.id
      : undefined
  const label =
    typeof best.candidate.label === 'string' && best.candidate.label.length > 0
      ? best.candidate.label
      : snapKindLabel(best.kind)

  return {
    kind: best.kind,
    point: [best.point[0], best.point[1], best.point[2]],
    screen: [best.screen[0], best.screen[1]],
    distance: best.distance,
    label,
    ...(id === undefined ? {} : { id }),
  }
}

/** 按间距取整单个坐标；清洗浮点尾差并把 `-0` 归一成 `0`。 */
function roundToSpacing(value: number, spacing: number): number {
  const rounded = Math.round(value / spacing) * spacing
  // 0.1 这类间距在二进制里不精确（2.76 / 0.1 = 27.599999…），直接乘回去会得到
  // 2.8000000000000003；按 9 位小数清洗，既保留米制精度又让结果可读/可比较。
  const cleaned = Number(rounded.toFixed(9))
  return cleaned === 0 ? 0 : cleaned
}

/**
 * 网格吸附：只把 **X / Y** 按 `spacing` 取整，**Z 保持不变**。
 *
 * 为什么 Z 不动：调用方已经在构造平面上求出光标落点（例如 XY 工作平面 →
 * z 固定），这里再改动 Z 会让点离开那个平面。返回新数组，不修改入参。
 * 构造平面/间距怎么来属于视口与专业层，内核只做取整。
 *
 * @param point 世界点（至少 3 个有限数字）
 * @param spacing 网格间距（> 0；单位随调用方）
 * @returns 取整后的新三元组；点或间距非法时 `null`
 */
export function snapPointToGrid(
  point: readonly number[] | null | undefined,
  spacing: number,
): [number, number, number] | null {
  const normalized = normalizeWorldPoint(point)
  if (normalized === undefined) return null
  if (!isFiniteNumber(spacing) || spacing <= 0) return null
  return [
    roundToSpacing(normalized[0], spacing),
    roundToSpacing(normalized[1], spacing),
    normalized[2] === 0 ? 0 : normalized[2],
  ]
}
