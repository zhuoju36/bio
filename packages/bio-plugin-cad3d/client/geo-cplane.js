/**
 * 工作平面（CPlane）**纯函数层**：预设、三点构造、投影/反投影、射线求交、
 * 网格线段。
 *
 * 分工与边界：
 *  - 这里只做数学，不 import three、不碰 DOM；视口（`geo-viewport.js`）负责
 *    把结果变成几何/屏幕坐标，命令层负责切换与提示。
 *  - 所有函数都接受 `[x,y,z]` 或 `{x,y,z}`（THREE.Vector3 天然满足后者），
 *    这样视口的射线可以**直接**传进来，不用在模块里复制一份向量类型。
 *  - 对畸形输入（null/NaN/退化）返回 `null` 或 `{ok:false, message}`，不抛异常：
 *    这些函数会被鼠标移动高频调用，一次 NaN 不能把整条拾取链打断。
 *
 * 坐标系约定与 `viewport.js` 一致：Z 向上、右手系。CPlane 的 `normal` 始终
 * 等于 `xAxis × yAxis`（右手），不允许调用方传入一个与轴不一致的法向。
 */

/** 数值容差：长度/点积都按米制，1e-9 相对毫米级误差足够。 */
const EPS = 1e-9

/** -0 归一成 0，避免状态栏/断言里出现 `-0`。 */
function cleanNumber(value) {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

/**
 * 读一个三维向量；数组与 `{x,y,z}` 都接受，其它返回 null。
 *
 * @param {unknown} value
 * @returns {[number, number, number] | null}
 */
function readVec(value) {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const [x, y, z] = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  if (value !== null && typeof value === 'object') {
    const { x, y, z } = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  return null
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scaleVec(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function lengthOf(a) {
  return Math.hypot(a[0], a[1], a[2])
}

/** 归一化；零长度返回 null（调用方决定回退）。 */
function unit(a) {
  const length = lengthOf(a)
  if (!Number.isFinite(length) || length <= EPS) return null
  return [a[0] / length, a[1] / length, a[2] / length]
}

/**
 * 与 `xAxis` 垂直的缺省 Y 轴。
 *
 * 只用于 normalize 的兜底（调用方给的 yAxis 缺失/与 X 轴平行）。取世界 Y 或
 * 世界 Z 中与 X 轴夹角更大的那个，再做一次正交化，保证结果仍是单位、垂直。
 */
function fallbackYAxis(xAxis) {
  const candidate = Math.abs(dot(xAxis, [0, 1, 0])) < 0.9 ? [0, 1, 0] : [0, 0, 1]
  const orthogonal = subtract(candidate, scaleVec(xAxis, dot(xAxis, candidate)))
  return unit(orthogonal) ?? [0, 1, 0]
}

/** 深冻结预设：常量被命令层的 normalize 复制，冻结防止外部误改。 */
function freezePlane(name, origin, xAxis, yAxis, normal) {
  return Object.freeze({
    name,
    origin: Object.freeze(origin),
    xAxis: Object.freeze(xAxis),
    yAxis: Object.freeze(yAxis),
    normal: Object.freeze(normal),
  })
}

/**
 * 四个预设工作平面。
 *
 * Top 与 World XY 的几何完全一致（俯视世界 XY），保留两个名字是因为命令/状态栏
 * 要区分“用户点了 Top”与“回到默认 World XY”；`normalizeCPlane` 会保留名字。
 */
export const WORLD_CPLANE = freezePlane(
  'World XY',
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
)

export const TOP_CPLANE = freezePlane('Top', [0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1])

/** 前视：X 向右、世界 Z 向上；法向指向 −Y（从 −Y 侧看）。 */
export const FRONT_CPLANE = freezePlane(
  'Front',
  [0, 0, 0],
  [1, 0, 0],
  [0, 0, 1],
  [0, -1, 0],
)

/** 右视：世界 Y 向右、世界 Z 向上；法向指向 +X（从 +X 侧看）。 */
export const RIGHT_CPLANE = freezePlane(
  'Right',
  [0, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 0],
)

/** 名称 → 预设（命令层按名字取）。 */
export const CPLANE_PRESETS = Object.freeze({
  world: WORLD_CPLANE,
  top: TOP_CPLANE,
  front: FRONT_CPLANE,
  right: RIGHT_CPLANE,
})

/**
 * 规范化任意平面描述：补缺省、单位化、正交化，并按右手系重算法向。
 *
 * 对畸形输入不抛异常：缺轴回退到 World XY 对应轴，缺名字记「自定义」。这是视口
 * `setCPlane` 的入口，外部（调试钩子/命令）传来半成品不能把渲染循环弄崩。
 *
 * @param {unknown} plane
 * @returns {{name:string, origin:[number,number,number], xAxis:[number,number,number], yAxis:[number,number,number], normal:[number,number,number]}}
 */
export function normalizeCPlane(plane) {
  const source = plane !== null && typeof plane === 'object' ? plane : {}
  const origin = readVec(source.origin) ?? [0, 0, 0]
  const xAxis = unit(readVec(source.xAxis) ?? [1, 0, 0]) ?? [1, 0, 0]

  const rawY = readVec(source.yAxis)
  let yAxis = null
  if (rawY !== null) {
    // 去掉 Y 轴在 X 轴上的分量：外部传“大致垂直”的轴时，normal 不会歪。
    const orthogonal = subtract(rawY, scaleVec(xAxis, dot(xAxis, rawY)))
    yAxis = unit(orthogonal)
  }
  if (yAxis === null) yAxis = fallbackYAxis(xAxis)

  const normal = unit(cross(xAxis, yAxis)) ?? [0, 0, 1]
  const name =
    typeof source.name === 'string' && source.name.trim() !== ''
      ? source.name.trim()
      : '自定义'
  return {
    name,
    origin: origin.map(cleanNumber),
    xAxis: xAxis.map(cleanNumber),
    yAxis: yAxis.map(cleanNumber),
    normal: normal.map(cleanNumber),
  }
}

/**
 * 三点构造 CPlane：基点、X 方向点、Y 方向点。
 *
 * 退化（基点与方向点重合）或三点共线时返回 `{ok:false, message}`，由命令层
 * 原样提示——不能悄悄回退成 World，否则用户以为“三点生效了”。
 *
 * @param {unknown} origin 基点
 * @param {unknown} xPoint X 轴正方向上的点
 * @param {unknown} yPoint 决定 Y 轴正方向（且在平面内）的点
 * @returns {{ok:true, cplane:object} | {ok:false, message:string}}
 */
export function cplaneFromPoints(origin, xPoint, yPoint) {
  const base = readVec(origin)
  const onX = readVec(xPoint)
  const onY = readVec(yPoint)
  if (base === null || onX === null || onY === null) {
    return {
      ok: false,
      message: '三点工作平面需要三个有限坐标点（基点 / X 方向点 / Y 方向点）。',
    }
  }
  const xDelta = subtract(onX, base)
  const xLength = lengthOf(xDelta)
  if (xLength <= EPS) {
    return { ok: false, message: '基点与 X 方向点重合，无法确定工作平面的 X 轴。' }
  }
  const yDelta = subtract(onY, base)
  const yLength = lengthOf(yDelta)
  if (yLength <= EPS) {
    return { ok: false, message: '基点与 Y 方向点重合，无法确定工作平面的 Y 轴。' }
  }
  const xAxis = scaleVec(xDelta, 1 / xLength)
  const rawNormal = cross(xAxis, yDelta)
  const normalLength = lengthOf(rawNormal)
  // |xAxis × yDelta| = |yDelta|·sinθ；sinθ 足够小即三点共线。
  if (normalLength <= EPS * Math.max(1, yLength)) {
    return { ok: false, message: '三个点共线，无法确定工作平面。' }
  }
  const normal = scaleVec(rawNormal, 1 / normalLength)
  // 把 Y 方向点投影到平面内并保持右手系：cross(xAxis, yAxis) = normal。
  const yAxis = unit(cross(normal, xAxis))
  if (yAxis === null) {
    return { ok: false, message: '三个点共线，无法确定工作平面。' }
  }
  return {
    ok: true,
    cplane: {
      name: '自定义',
      origin: base.map(cleanNumber),
      xAxis: xAxis.map(cleanNumber),
      yAxis: yAxis.map(cleanNumber),
      normal: normal.map(cleanNumber),
    },
  }
}

/**
 * 世界点 → CPlane 坐标：`u/v` 是平面内坐标，`w` 是沿法向的高度。
 *
 * 同时返回投影点（世界坐标）：建点/轮廓落在平面上时用它，而不是把原始点
 * 直接当平面点用。
 *
 * @param {unknown} plane
 * @param {unknown} point
 * @returns {{u:number, v:number, w:number, point:[number,number,number]} | null}
 */
export function projectPointToCPlane(plane, point) {
  const cplane = normalizeCPlane(plane)
  const world = readVec(point)
  if (world === null) return null
  const delta = subtract(world, cplane.origin)
  const u = dot(delta, cplane.xAxis)
  const v = dot(delta, cplane.yAxis)
  const w = dot(delta, cplane.normal)
  const projected = add(
    add(cplane.origin, scaleVec(cplane.xAxis, u)),
    scaleVec(cplane.yAxis, v),
  )
  return {
    u: cleanNumber(u),
    v: cleanNumber(v),
    w: cleanNumber(w),
    point: projected.map(cleanNumber),
  }
}

/**
 * CPlane 坐标 (u,v) → 世界点。
 *
 * @param {unknown} plane
 * @param {unknown} u
 * @param {unknown} v
 * @returns {[number, number, number] | null}
 */
export function cplaneToWorld(plane, u, v) {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null
  const cplane = normalizeCPlane(plane)
  const world = add(
    add(cplane.origin, scaleVec(cplane.xAxis, u)),
    scaleVec(cplane.yAxis, v),
  )
  return world.map(cleanNumber)
}

/**
 * 屏幕射线与工作平面的交点（拾取/网格吸附的唯一入口）。
 *
 * 射线方向先单位化，`distance` 因此是米制的射线参数；平面在射线起点**背后**
 * （t<0）或射线与平面平行时返回 null——相机后方的平面不能吸出一个看不见的点。
 *
 * @param {unknown} plane
 * @param {{origin:unknown, direction:unknown}} ray `THREE.Ray` 可直接传入
 * @returns {{point:[number,number,number], u:number, v:number, distance:number} | null}
 */
export function pickRayToCPlane(plane, ray) {
  if (ray === null || typeof ray !== 'object') return null
  const cplane = normalizeCPlane(plane)
  const origin = readVec(ray.origin)
  const rawDirection = readVec(ray.direction)
  if (origin === null || rawDirection === null) return null
  const direction = unit(rawDirection)
  if (direction === null) return null

  const denominator = dot(direction, cplane.normal)
  if (Math.abs(denominator) < EPS) return null

  const distance = dot(subtract(cplane.origin, origin), cplane.normal) / denominator
  if (!Number.isFinite(distance) || distance < 0) return null

  const point = add(origin, scaleVec(direction, distance))
  const projected = projectPointToCPlane(cplane, point)
  if (projected === null) return null
  return {
    point: point.map(cleanNumber),
    u: projected.u,
    v: projected.v,
    distance: cleanNumber(distance),
  }
}

/**
 * 工作平面网格线段（CPlane 局部 u/v），不含平面本身——视口负责映射到世界。
 *
 * 口径与 three 的 `GridHelper(size, divisions)` 一致：`count` 是格数，返回
 * `count+1` 条每个方向的线；`spacing=1, count=20` 就是 20 m 见方、21×21 条线。
 * `center` 标出过原点的两条中线（视口用更亮的颜色，和原世界网格一致）。
 *
 * @param {unknown} spacing 格距（米）
 * @param {unknown} count 每边的格数（正整数）
 * @returns {Array<{a:[number,number], b:[number,number], center:boolean}>}
 */
export function cplaneGridSegments(spacing, count) {
  if (!Number.isFinite(spacing) || spacing <= 0) return []
  if (!Number.isInteger(count) || count < 1) return []
  const half = count / 2
  const extent = half * spacing
  const segments = []
  for (let index = 0; index <= count; index += 1) {
    const offset = cleanNumber((index - half) * spacing)
    const center = index === half
    segments.push({
      a: [offset, cleanNumber(-extent)],
      b: [offset, cleanNumber(extent)],
      center,
    })
    segments.push({
      a: [cleanNumber(-extent), offset],
      b: [cleanNumber(extent), offset],
      center,
    })
  }
  return segments
}

/** 轴/原点是否与预设一致（用于状态栏把方向认成预设名）。 */
function samePlane(a, b) {
  const close = (left, right) =>
    Math.abs(left[0] - right[0]) <= EPS &&
    Math.abs(left[1] - right[1]) <= EPS &&
    Math.abs(left[2] - right[2]) <= EPS
  return (
    close(a.origin, b.origin) &&
    close(a.xAxis, b.xAxis) &&
    close(a.yAxis, b.yAxis) &&
    close(a.normal, b.normal)
  )
}

/**
 * 平面描述是否具备三点构造所需的最小字段（origin / xAxis / yAxis 都是有限向量）。
 *
 * 存储层读 localStorage 时用：坏条目必须**跳过而不让整份列表读不出来**。
 * `normal` 不参与判断——它永远由右手系重算，存坏了也能修回来。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isCPlaneLike(value) {
  if (value === null || typeof value !== 'object') return false
  return (
    readVec(value.origin) !== null &&
    readVec(value.xAxis) !== null &&
    readVec(value.yAxis) !== null
  )
}

/**
 * 状态栏用的平面名：方向与某个预设一致就用预设名，否则「自定义」。
 *
 * 先比方向再比名字，避免外部把 Front 的轴配上 `name:'World XY'` 时状态栏
 * 撒谎；World XY 与 Top 同轴，只能靠名字区分。
 *
 * `savedName` 是「命名保存」的名字：只在平面**不是预设方向**时参与显示
 * （`自定义（斜屋面）`）。预设方向仍然显示 World/Top/Front/Right——用户
 * 从命名平面加载回来的如果就是预设，状态栏必须说预设，不能拿保存名冒充
 * 一个自定义平面。
 *
 * @param {unknown} plane
 * @param {unknown} [savedName]
 * @returns {string}
 */
export function cplaneLabel(plane, savedName) {
  const cplane = normalizeCPlane(plane)
  if (samePlane(cplane, FRONT_CPLANE)) return 'Front'
  if (samePlane(cplane, RIGHT_CPLANE)) return 'Right'
  if (samePlane(cplane, WORLD_CPLANE)) {
    return cplane.name === 'Top' ? 'Top' : 'World XY'
  }
  const name = typeof savedName === 'string' ? savedName.trim() : ''
  return name === '' ? '自定义' : `自定义（${name}）`
}

/** 状态栏文案：「工作平面：World XY」；命令/调试钩子/保存加载共用同一句。 */
export function cplaneStatusText(plane, savedName) {
  return `工作平面：${cplaneLabel(plane, savedName)}`
}

/** 数值格式化：最多 6 位小数，去掉 -0，供提示/对话框显示。 */
function formatPlaneNumber(value) {
  if (!Number.isFinite(value)) return '0'
  const rounded = Number(value.toFixed(6))
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/** 向量格式化为 `(x, y, z)`。 */
function formatPlaneVector(vector) {
  return `(${vector.map(formatPlaneNumber).join(', ')})`
}

/**
 * 工作平面的一句话详情：原点 / X / Y / 法向。
 *
 * 三点设置成功后 notify 与保存对话框共用这一句——两处各自拼字符串必然漂移，
 * 所以统一收在纯函数层。
 *
 * @param {unknown} plane
 * @returns {string}
 */
export function cplaneDetailText(plane) {
  const cplane = normalizeCPlane(plane)
  return (
    `原点 ${formatPlaneVector(cplane.origin)}；` +
    `X ${formatPlaneVector(cplane.xAxis)}；` +
    `Y ${formatPlaneVector(cplane.yAxis)}；` +
    `法向 ${formatPlaneVector(cplane.normal)}`
  )
}
