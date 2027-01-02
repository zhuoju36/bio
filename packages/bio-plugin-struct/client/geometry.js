/**
 * 视口的**纯几何构造**：不 import three，也不碰 DOM。
 *
 * 为什么单独一层：视口要画的东西（截面盒、板壳、支座、荷载箭头、内力旗）
 * 都是"先算点、再交给 three"。把"算点"抽出来，它就能用 `node --test`
 * 在无浏览器、无 WebGL 的环境里被钉住——真机视觉只能靠截图，而截图看不出
 * 一个箭头方向反了、一条内力曲线插值错了。
 *
 * 约定：
 *  - 向量一律是 `[x, y, z]` 普通数组（与 JSON 里的 `coords` 同形），
 *    由调用方负责转成 `THREE.Vector3`；本文件不做类型转换；
 *  - 所有函数**不修改入参**；
 *  - 面对退化输入（零长构件、共线宽度方向、NaN 坐标）返回 `null` 或一个
 *    可用的退化结果，**不抛异常**：视口不能因为一条坏构件整屏白掉。
 */
import { t } from './i18n.js'
import { nominalSectionSize } from './section-profile.js'
import { sectionThicknessOf } from './section-v8.js'
import { perpendicularUnit } from './support-symbols.js'
import { memberEndPointsOf } from './joints.js'

/** 浮点比较阈值：米制模型下 1e-9 远小于任何有工程意义的尺寸。 */
const EPS = 1e-9

/** 是否是三个有限数构成的向量（`coords` 这类 JSON 数组也可能更长）。 */
export function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

export function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function mul(a, scalar) {
  return [a[0] * scalar, a[1] * scalar, a[2] * scalar]
}

export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function norm(a) {
  return Math.hypot(a[0], a[1], a[2])
}

export function distance(a, b) {
  return norm(sub(a, b))
}

/** 单位化；零长向量退化为 `fallback`，不返回 NaN 向量。 */
export function normalize(a, fallback = [0, 0, 1]) {
  if (!isVec3(a)) return [...fallback]
  const length = norm(a)
  if (!(length > EPS)) return [...fallback]
  return [a[0] / length, a[1] / length, a[2] / length]
}

export function lerp(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/**
 * 与 `axis` 垂直的**确定性**单位向量。
 *
 * 宽度方向与杆轴共线时（用户给了 `bDir = 杆轴`，或斜杆的 `bDir` 退化）必须换一个
 * 方向，否则叉积为零、盒子塌成一条线。选"与轴最不平行的全局轴"再叉积，
 * 保证同一根构件每次重建得到**同一个**方向（否则每次刷新截面都翻一下）。
 */
export function perpendicular(axis) {
  const candidates = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  let best = candidates[0]
  let bestAbs = Infinity
  for (const candidate of candidates) {
    const projection = Math.abs(dot(axis, candidate))
    if (projection < bestAbs) {
      bestAbs = projection
      best = candidate
    }
  }
  return normalize(cross(axis, best), [0, 1, 0])
}

/**
 * SAP2000 规则的默认框架局部系（`u` 沿杆轴 `i→j`、`v` 沿截面高、`w` 沿截面宽，`u × v = w`）。
 *
 * 与 `bio-struct-analysis` 的 `frameAxes(p1, p2)` 及内核 `sap_frame_axes` 逐位同式：
 *  - 非竖直杆（未归一化水平长度 `Math.hypot(dx, dy) > 1e-12`）：
 *    `v` 在 `{u, +Z}` 竖直平面内指向上方，`w = u × v`（沿 `+X` 水平梁得 `w = -Y`、`v = +Z`）；
 *  - 竖直杆：`v = +X`（经过 `w = normalize(u × v0Raw)`, `v = w × u` 收口，沿 `+Z` 竖柱得 `v = +X`、`w = +Y`）。
 *
 * @param {number[]} from
 * @param {number[]} to
 * @returns {{axis:number[], height:number[], width:number[], length:number}}
 */
export function defaultSectionAxes(from, to) {
  const rawAxis = sub(to, from)
  const length = norm(rawAxis)
  if (!(length > EPS)) {
    return { axis: [1, 0, 0], height: [0, 0, 1], width: [0, -1, 0], length: 0 }
  }
  const u = [rawAxis[0] / length, rawAxis[1] / length, rawAxis[2] / length]
  const horizontal = Math.hypot(rawAxis[0], rawAxis[1])
  let v0Raw
  if (horizontal > 1e-12) {
    const xy2 = u[0] * u[0] + u[1] * u[1]
    const s = Math.sqrt(xy2)
    v0Raw = s > 0 ? [(-u[0] * u[2]) / s, (-u[1] * u[2]) / s, s] : [1, 0, 0]
  } else {
    v0Raw = [1, 0, 0]
  }
  const w0 = normalize(cross(u, v0Raw), [0, -1, 0])
  const v0 = cross(w0, u)
  return { axis: u, height: v0, width: w0, length }
}

/**
 * 默认截面宽向（SAP2000 第 3 轴 `w`：沿 `+X` 水平梁为 `-Y`，沿 `+Z` 竖柱为 `+Y`）。
 *
 * 判据与 `bio-struct-analysis` 的 `SAP_VERTICAL_RATIO_TOLERANCE`（`1e-12`）逐位一致。
 *
 * @param {number[]} from
 * @param {number[]} to
 * @returns {number[]} 单位向量
 */
export function defaultSectionWidth(from, to) {
  return defaultSectionAxes(from, to).width
}

/**
 * 默认截面高向（SAP2000 第 2 轴 `v`：沿 `+X` 水平梁为 `+Z`，沿 `+Z` 竖柱为 `+X`）。
 *
 * @param {number[]} from
 * @param {number[]} to
 * @returns {number[]} 单位向量
 */
export function defaultSectionHeight(from, to) {
  return defaultSectionAxes(from, to).height
}

/**
 * 绕单位轴 `axis` 按右手定则旋转 `vector`（Rodrigues 公式，不要求轴过原点）。
 *
 * 与 `bio-struct-model` 的 `defaultSectionFrame` 同一算法、同一符号：把截面
 * 基准 `u/v` 绕杆轴转 `beta`。视口只在**派生没给 bDir** 时才需要自己转一次
 * （正常 IR 的 bDir 已经含 beta，再转一次会变成 2β）。
 *
 * @param {number[]} vector
 * @param {number[]} axis 单位向量
 * @param {number} angle 弧度
 * @returns {number[]} 单位向量
 */
export function rotateAroundAxis(vector, axis, angle) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const axisCrossVector = cross(axis, vector)
  const axisDot = dot(axis, vector)
  const scale = axisDot * (1 - cos)
  return [
    vector[0] * cos + axisCrossVector[0] * sin + axis[0] * scale,
    vector[1] * cos + axisCrossVector[1] * sin + axis[1] * scale,
    vector[2] * cos + axisCrossVector[2] * sin + axis[2] * scale,
  ]
}

/**
 * 构件局部基（SAP2000 `(u, v, w)` 右手正交基，`u × v = w`）：
 * `axis` = `u`（沿 i→j）、`height` = `v`（截面高 `hDir`）、`width` = `w`（截面宽 `bDir`）。
 *
 * `widthDir` 先对 `axis` 做 Gram–Schmidt：文档里的 `bDir` 与杆轴正交是派生层的
 * 承诺，但视口仍要能面对手工构造的坏数据（斜杆 + 近共线 bDir），否则盒子会扭。
 * 缺 `widthDir` 时用 {@link defaultSectionAxes}（与内核同一默认）。
 *
 * `heightDir` 可选：派生 IR 的 `hDir` 已经含 beta，直接用它可以把“宽向投影后
 * 叉积”的舍入误差也消掉。传入时仍做正交化与符号校正（右手基 `axis × height = width`），
 * 面对坏数据不让截面翻面。
 *
 * @param {number[]} from 起点（米）
 * @param {number[]} to 终点（米）
 * @param {number[]} [widthDir] 截面宽度方向 `w`（不必单位化）
 * @param {number[]} [heightDir] 截面高度方向 `v`（不必单位化；缺省由叉积得到）
 * @returns {{axis:number[], width:number[], height:number[], length:number}}
 */
export function memberBasis(from, to, widthDir, heightDir) {
  const defaults = defaultSectionAxes(from, to)
  const axis = defaults.axis
  const length = defaults.length

  if (!isVec3(widthDir) && isVec3(heightDir)) {
    const candidate = normalize(heightDir, defaults.height)
    const orthogonal = sub(candidate, mul(axis, dot(candidate, axis)))
    const height = norm(orthogonal) > 1e-6 ? normalize(orthogonal, defaults.height) : perpendicular(axis)
    const cleanHeight = normalize(sub(height, mul(axis, dot(height, axis))), perpendicular(axis))
    const width = normalize(cross(axis, cleanHeight), defaults.width)
    return { axis, width, height: cleanHeight, length }
  }

  let width = isVec3(widthDir) ? normalize(widthDir, defaults.width) : defaults.width
  // 去掉沿轴分量，再单位化；仍退化时换一个与轴垂直的确定方向。
  const projected = sub(width, mul(axis, dot(width, axis)))
  width = norm(projected) > 1e-6 ? normalize(projected, defaults.width) : perpendicular(axis)
  // 二次正交化：`perpendicular` 已经保证垂直，但 Gram–Schmidt 的舍入需要收口。
  width = normalize(sub(width, mul(axis, dot(width, axis))), perpendicular(axis))

  // 右手基 u × v = w ⇒ v = w × u
  let height = normalize(cross(width, axis), defaults.height)
  if (isVec3(heightDir)) {
    const candidate = normalize(heightDir, [0, 0, 0])
    const orthogonal = sub(candidate, mul(axis, dot(candidate, axis)))
    if (norm(orthogonal) > 1e-6) {
      const projectedHeight = normalize(orthogonal, height)
      // 右手基：hDir 与 width×axis 反号时翻回来（只可能来自手工坏数据）。
      height = dot(projectedHeight, height) < 0 ? mul(projectedHeight, -1) : projectedHeight
    }
  }
  return { axis, width, height, length }
}

/**
 * 构件在场景里的框架：端点、长度、中心、局部基。
 *
 * @param {{from:number[], to:number[], bDir?:number[]}} member
 * @returns {{from:number[], to:number[], length:number, center:number[],
 *            basis:{axis:number[],width:number[],height:number[]}}|null}
 */
export function memberFrame(member) {
  if (!member || !isVec3(member.from) || !isVec3(member.to)) return null
  const from = [member.from[0], member.from[1], member.from[2]]
  const to = [member.to[0], member.to[1], member.to[2]]
  const basis = memberBasis(from, to, member.bDir, member.hDir)
  return {
    from,
    to,
    length: basis.length,
    center: lerp(from, to, 0.5),
    basis,
  }
}

/** 零偏移常量：调用方不应修改返回值。 */
const ZERO_OFFSET = Object.freeze([0, 0, 0])

/** 读一个三维偏移向量；缺分量 / 非有限数一律视为“没有偏移”。 */
function offsetVector(value) {
  if (!isVec3(value)) return null
  return [value[0], value[1], value[2]]
}

/**
 * 构件两端的**全局端部偏移**（米）。
 *
 * 语义与 `DocumentMember.offsets` / 派生 `props.offI/offJ` 一致：端面位于
 * `节点坐标 + 偏移`，偏移是**全局坐标**，不随杆件方向旋转。来源优先级：
 *  1. 文档构件的 `offsets.i/j`（权威、可被 `inputHash` 追溯）；
 *  2. 派生 IR 的 `offI/offJ`（文档未载入时的兜底，例如只读几何快照）；
 *  3. 零偏移。
 *
 * 不把明文的 `[0,0,0]` 当成“给了偏移”：两者几何上等价，但只有前者需要
 * 视口知道“用户确实写了刚臂”，用于诊断。
 *
 * @param {{offI?:number[], offJ?:number[]}} [member] 派生构件行
 * @param {{offsets?:{i?:number[], j?:number[]}}} [documentMember] 文档构件
 * @returns {{i:number[], j:number[]}} 缺失端为零向量
 */
export function sectionEndOffsets(member, documentMember) {
  const documentOffsets = documentMember?.offsets
  const i =
    offsetVector(documentOffsets?.i) ?? offsetVector(member?.offI) ?? [ZERO_OFFSET[0], ZERO_OFFSET[1], ZERO_OFFSET[2]]
  const j =
    offsetVector(documentOffsets?.j) ?? offsetVector(member?.offJ) ?? [ZERO_OFFSET[0], ZERO_OFFSET[1], ZERO_OFFSET[2]]
  return { i, j }
}

/**
 * 派生单元哪一端落在**整根构件的端部**（变截面 / 多段构件按段派生）。
 *
 * 只有整根构件的 i/j 端才吃 `offsets.i/j`；中间段的端点不是“端面”，把
 * 整根构件的刚臂偏移套到每个中间段上会把杆件撕成一条错位的折线。
 *
 * 判据是派生单元端点与文档 `points[]` 首末点的距离 ≤ 1e-6 m（与派生结点
 * 合并容差同量级）。拿不到文档端点时视为“整根构件”，两端都吃偏移——这是
 * 只有派生快照、没有文档时的唯一安全选择。
 *
 * @param {{from:number[], to:number[]}} member
 * @param {{points?:number[][]}} [documentMember]
 * @returns {{i:boolean, j:boolean}}
 */
export function sectionEndFlags(member, documentMember, document) {
  const ends = memberEndPointsOf(document, documentMember)
  if (ends === undefined) return { i: true, j: true }
  const tolerance = 1e-6
  return {
    i: distance(member.from, ends.i) <= tolerance,
    j: distance(member.to, ends.j) <= tolerance,
  }
}

/**
 * 实体构件的**真实轴线框架**：应用 i/j 端部偏移后的端点 + 截面局部基。
 *
 * 与 {@link memberFrame} 的区别只在“端点从哪里来”：
 *  - `offsetI/offsetJ` 是**全局**偏移，先加到节点坐标上，再重新求轴向 / 长度 /
 *    中心。两个偏移不同时，杆轴方向会变——这是刚臂端面相对节点偏心的真实
 *    几何，不是整体平移；
 *  - 截面宽向优先用派生 `bDir`；缺 `bDir` 时用 {@link defaultSectionWidth}
 *    并按文档 `beta` 绕**偏移后的新轴**转一次。`bDir` 已含 beta，绝不能再转。
 *
 * @param {{from:number[], to:number[], bDir?:number[], hDir?:number[]}} member
 * @param {{
 *   offsetI?:number[], offsetJ?:number[], widthDir?:number[], heightDir?:number[],
 *   beta?:number
 * }} [options]
 * @returns {{
 *   from:number[], to:number[], length:number, center:number[],
 *   basis:{axis:number[],width:number[],height:number[]},
 *   offsetI:number[], offsetJ:number[]
 * }|null} 端点非法时 `null`（零长仍给退化基，由调用方跳过绘制）
 */
export function memberSolidFrame(member, options = {}) {
  if (!member || !isVec3(member.from) || !isVec3(member.to)) return null
  const offsetI = offsetVector(options.offsetI) ?? [0, 0, 0]
  const offsetJ = offsetVector(options.offsetJ) ?? [0, 0, 0]
  const from = add([member.from[0], member.from[1], member.from[2]], offsetI)
  const to = add([member.to[0], member.to[1], member.to[2]], offsetJ)
  const widthOption = offsetVector(options.widthDir)
  const widthDir = widthOption ?? (isVec3(member.bDir) ? member.bDir : undefined)
  const heightDir = offsetVector(options.heightDir) ?? (isVec3(member.hDir) ? member.hDir : undefined)
  const beta = typeof options.beta === 'number' && Number.isFinite(options.beta) ? options.beta : 0
  // 只有“派生没给 bDir/hDir”时才自行补默认方向并叠加 beta；派生 bDir/hDir 已含 beta。
  let resolvedWidth = widthDir
  let resolvedHeight = heightDir
  if (resolvedWidth === undefined && resolvedHeight === undefined) {
    const defaults = defaultSectionAxes(from, to)
    resolvedWidth = defaults.width
    resolvedHeight = defaults.height
    if (beta !== 0) {
      resolvedWidth = rotateAroundAxis(resolvedWidth, defaults.axis, beta)
      resolvedHeight = rotateAroundAxis(resolvedHeight, defaults.axis, beta)
    }
  }
  const basis = memberBasis(from, to, resolvedWidth, resolvedHeight)
  return {
    from,
    to,
    length: basis.length,
    center: lerp(from, to, 0.5),
    basis,
    offsetI,
    offsetJ,
  }
}

/**
 * 截面尺寸记号 → 米。
 *
 * 界面习惯是**毫米记号**（`300x600`），文档层是 SI（米）。这里只负责"看得懂
 * 名字"：`300x600` 与 `0.3x0.6` 都认。判据是"最大尺寸 > 20"——
 * 20 m 以上的矩形截面在建筑结构里不存在，而 20 mm 以下的截面也不存在，
 * 所以这条分界不会误判有工程意义的输入。
 *
 * 它不是几何真值来源：只要文档里有 `FrameSectionDef.params`，就优先用后者。
 *
 * @param {unknown} text
 * @returns {{b:number, h:number}|null}
 */
export function parseSectionNotation(text) {
  if (typeof text !== 'string') return null
  const match = /(\d+(?:\.\d+)?)\s*[x×X*]\s*(\d+(?:\.\d+)?)/.exec(text)
  if (match === null) return null
  let b = Number(match[1])
  let h = Number(match[2])
  if (!Number.isFinite(b) || !Number.isFinite(h) || b <= 0 || h <= 0) return null
  if (Math.max(b, h) > 20) {
    b /= 1000
    h /= 1000
  }
  return { b, h }
}

function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * 构件截面**名义宽 / 高**（米），按可信度从高到低：
 *  1. 派生 IR 直接给了 `b`/`h`（自定义派生规则可能写；缺省 IR 不写）；
 *  2. 文档 `frameSections` / `surfaceSections` 里该构件截面的**真实尺寸**：
 *     `rect` 取 b/h，`circle`/`ring` 取 d，`h` 取 max(b,bb)/h，`tee` 取 bf/h，
 *     `angle` 取 b/a，`zed` 取 2b−tw/h，`polygon` 取轮廓包围盒（见
 *     `section-profile.js` 的 `nominalSectionSize`）；
 *  3. 截面名里的毫米记号（演示文档的 `截面 300×600`）；
 *  4. 兜底 `0.3 × 0.5`（并标记来源，界面据此提示"按默认截面显示"）。
 *
 * `source` 不是装饰：`fallback` 意味着尺寸是猜的，视口必须在图例里说清楚，
 * 不能让人把"画出来的 300×500"当成模型真值。名义宽高只用于荷载箭头贴面与
 * 兜底盒子；**实体轮廓**走 `section-profile.js`，不用这里的矩形近似。
 *
 * @param {{b?:number, h?:number, section?:string, sectionId?:number}} member
 * @param {readonly {id:number, name?:string, params?:Record<string, unknown>}[]} [sections]
 * @returns {{b:number, h:number, source:'member'|'section'|'name'|'fallback'}}
 */
export function sectionSize(member, sections) {
  const ownB = positive(member?.b)
  const ownH = positive(member?.h)
  if (ownB !== undefined && ownH !== undefined) {
    return { b: ownB, h: ownH, source: 'member' }
  }

  const list = Array.isArray(sections) ? sections : []
  const section = member?.sectionId === undefined
    ? undefined
    : list.find((item) => item !== null && typeof item === 'object' && item.id === member.sectionId)
  const nominal = nominalSectionSize(section)
  if (nominal !== null) return { ...nominal, source: 'section' }

  const parsed = parseSectionNotation(
    typeof member?.section === 'string' ? member.section : section?.name,
  )
  if (parsed !== null) return { ...parsed, source: 'name' }

  return { b: 0.3, h: 0.5, source: 'fallback' }
}

/** 兜底板厚（米）：拿不到任何真实来源时视口按这个值画，并显式提示。 */
export const DEFAULT_PLATE_THICKNESS = 0.2

/**
 * 板 / 墙的壳厚（米），按可信度从高到低：
 *  1. **壳单元自己的 `props.thickness`**（`element.thickness` / `element.props.thickness`）：
 *     派生层从文档截面算出来的值，若 `/api/state` 的传输投影带上了它，它就是
 *     与求解器实际用的是同一个数；
 *  2. **文档面构件（`kind: 'surface'`）引用截面的 `params.thickness`**：
 *     当前 `/api/state` 的传输投影不带 `sectionId`，所以必须靠 `documentMember`
 *     把"这个单元属于哪块板"接回文档，再去 `sections` 里取权威 SI 值；
 *  3. 文档板构件自己的 `params.thickness`（若将来的文档把厚度直接挂在 `Slab` 上）；
 *  4. 兜底 {@link DEFAULT_PLATE_THICKNESS}，并标 `fallback` 让界面提示。
 *
 * 为什么必须认两条来源：只认单元 props 时，当前投影压根没带它，16 块板全退回
 * 0.2 m（真实 t=0.15）；只认文档时，将来文档与结果不同源（例如只读快照里没有
 * 截面）又会画错。两条都认、按"离单元更近的数值优先"，才不会静默画成默认厚度。
 *
 * 面对畸形输入不抛异常：`member` / `documentMember` 缺字段、`sections` 不是数组、
 * 厚度非正/NaN 时都继续往下找来源。
 *
 * @param {{sectionId?:number, thickness?:number, props?:{thickness?:number}}} member
 *   派生 IR 的构件行（`/api/state` 的 `members[]`）；可能带 `sectionId` / `thickness`。
 * @param {readonly {id:number, params?:Record<string, unknown>}[]} [sections]
 *   文档截面定义表。
 * @param {{sectionId?:number, params?:Record<string, unknown>}} [documentMember]
 *   对应的文档构件（`document.members` 里同 id 的那条），用来补 `sectionId`
 *   与构件的 `params`。
 * @returns {{thickness:number, source:'unit'|'section'|'fallback'}}
 */
export function plateThickness(member, sections, documentMember) {
  const unitThickness = positive(member?.thickness) ?? positive(member?.props?.thickness)
  if (unitThickness !== undefined) return { thickness: unitThickness, source: 'unit' }

  const sectionId = documentMember?.sectionId ?? member?.sectionId
  const list = Array.isArray(sections) ? sections : []
  const section =
    sectionId === undefined
      ? undefined
      : list.find(
          (item) =>
            item !== null &&
            typeof item === 'object' &&
            (String(item.id) === String(sectionId) || item.id === sectionId),
        )
  // v8 的厚度是面截面顶层字段；v7 在 `params.thickness`。两种都认。
  const sectionThickness = sectionThicknessOf(section)
  if (sectionThickness !== undefined) {
    return { thickness: sectionThickness, source: 'section' }
  }

  const ownThickness = positive(documentMember?.params?.thickness)
  if (ownThickness !== undefined) return { thickness: ownThickness, source: 'section' }

  return { thickness: DEFAULT_PLATE_THICKNESS, source: 'fallback' }
}

/**
 * 板厚缺失时的图例文案（`count` 为 0 时返回空串）。
 *
 * 单独成函数是为了能测试"确实产生了一条 note"，且视口与测试共用同一份文案：
 * 提示必须说清**缺什么**（板厚，文档/壳单元都没有）与**按什么画的**（0.2 m），
 * 不能只写"缺少壳厚"——那是单元层的说法，用户对着文档找不到这个字段。
 *
 * @param {number} count 退回默认厚度的板/墙数量
 * @returns {string}
 */
export function fallbackThicknessNote(count) {
  const total = Number.isFinite(count) ? Math.trunc(count) : 0
  return total > 0
    ? t('struct.geometry.fallback-thickness-note', {
        count: total,
        thickness: DEFAULT_PLATE_THICKNESS,
      })
    : ''
}

/**
 * 板 / 墙的局部系（SAP2000 `(u, v, w)` 右手正交基，`u × v = w`）：
 *  - `w`（法向）按角点绕序 `1→2→3(→4)` 右手法则确定（对角线 / 两邻边叉积）；
 *  - `v`（非水平面，`hypot(wx, wy) > 1e-12`）：在 `{w, +Z}` 竖直平面内指向上方；水平面取 `+Y`；
 *  - `u = normalize(v × w)`（水平楼板得 `u = +X, v = +Y, w = ±Z`）；
 *  - 可选面内转角 `alpha`（弧度），绕 `+w` 右手旋转 `(u, v)`。
 *
 * @param {number[][]} corners 3 或 4 个角点
 * @param {number} [alpha=0] 面内旋转角（弧度）
 * @returns {{u:number[], v:number[], w:number[]}|null}
 */
export function plateAxes(corners, alpha = 0) {
  if (!Array.isArray(corners)) return null
  const count = corners.length
  // P339：三 / 四角面都支持（面实体模式与填充面都要能画三角面）。
  if (count !== 3 && count !== 4) return null
  for (let index = 0; index < count; index += 1) {
    if (!isVec3(corners[index])) return null
  }
  const first = sub(corners[1], corners[0])
  if (!(norm(first) > EPS)) return null
  // 四角：两条对角线叉积；三角：两条边叉积。
  const diagonal =
    count === 4
      ? cross(sub(corners[2], corners[0]), sub(corners[3], corners[1]))
      : cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]))
  if (!(norm(diagonal) > EPS)) return null
  const w = normalize(diagonal)
  const hw = Math.hypot(w[0], w[1])
  const v0Raw =
    hw > 1e-12
      ? [(-w[0] * w[2]) / hw, (-w[1] * w[2]) / hw, hw]
      : [0, 1, 0]
  const u0 = normalize(cross(v0Raw, w), [1, 0, 0])
  const v0 = cross(w, u0)
  if (!Number.isFinite(alpha) || alpha === 0) {
    return { u: u0, v: v0, w }
  }
  const c = Math.cos(alpha)
  const s = Math.sin(alpha)
  return {
    u: [c * u0[0] + s * v0[0], c * u0[1] + s * v0[1], c * u0[2] + s * v0[2]],
    v: [-s * u0[0] + c * v0[0], -s * u0[1] + c * v0[1], -s * u0[2] + c * v0[2]],
    w,
  }
}

/**
 * 有厚度的四边形板/墙（真三维薄片，不是平面）。
 *
 * 顶点排布：先 4 个底点、再 4 个顶点（底面 = 角点 − 法向 × 半厚）。
 * 12 个三角形（上下各 2 + 四个侧面各 2）构成一个封闭棱柱；双面材质在
 * 渲染侧设置，所以索引方向不需要为"背面剔除"再翻一遍。
 *
 * @param {number[][]} corners 四个角点（沿周边）
 * @param {number} thickness 厚度（米）；非法时兜底 0.2 m
 * @returns {{positions:Float32Array, indices:Uint32Array, normal:number[],
 *            axes:{u:number[],v:number[],w:number[]}, thickness:number, area:number}|null}
 */
export function plateSolid(corners, thickness) {
  const axes = plateAxes(corners)
  if (axes === null) return null
  const count = corners.length
  const t = positive(thickness) ?? 0.2
  const half = t / 2
  const bottom = []
  const top = []
  for (let index = 0; index < count; index += 1) {
    const corner = corners[index]
    bottom.push(sub(corner, mul(axes.w, half)))
    top.push(add(corner, mul(axes.w, half)))
  }
  const positions = new Float32Array(count * 2 * 3)
  for (let index = 0; index < count; index += 1) {
    positions.set(bottom[index], index * 3)
    positions.set(top[index], (index + count) * 3)
  }
  // 上下扇面各 count-2 个三角形 + 侧面 count 个四边形（每个 2 三角形）。
  const indices = new Uint32Array((count - 2) * 2 * 3 + count * 2 * 3)
  let cursor = 0
  const triangle = (a, b, c) => {
    indices[cursor] = a
    indices[cursor + 1] = b
    indices[cursor + 2] = c
    cursor += 3
  }
  // 顶面 / 底面（底面反向绕序）
  for (let index = 1; index < count - 1; index += 1) {
    triangle(count, count + index, count + index + 1)
    triangle(0, index + 1, index)
  }
  // 侧面（i → i+1）
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count
    triangle(index, next, count + next)
    triangle(index, count + next, count + index)
  }
  const area =
    count === 4
      ? 0.5 * norm(cross(sub(corners[2], corners[0]), sub(corners[3], corners[1])))
      : 0.5 * norm(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])))
  return { positions, indices, normal: axes.w, axes, thickness: t, area }
}

/**
 * 把 {@link plateSolid} 的共享顶点展开成**逐三角形独立法向**的平面着色几何。
 *
 * 为什么需要：plateSolid 为了省顶点把顶/底/侧面顶点共用了；直接调用
 * `computeVertexNormals()` 会把侧面法向平均进顶面角点，实体模式里每块板的
 * 角上就会出现一块"奇怪的三角阴影"。渲染用的 `buildPlateMesh` 改走本函数：
 * 每个三角形拥有独立 3 个顶点和同一个面法向，顶面与侧面都是干净的平面。
 *
 * 这是**显示几何**：`plateSolid` 本身仍返回索引化的 8 顶点棱柱（面积/拓扑
 * 单测和后续需要共享顶点的逻辑不受影响）。
 *
 * @param {ReturnType<typeof plateSolid>|null|undefined} solid
 * @returns {{positions:Float32Array, normals:Float32Array}|null}
 */
export function plateSolidFlat(solid) {
  if (solid === null || typeof solid !== 'object') return null
  const positions = solid.positions
  const indices = solid.indices
  if (!(positions instanceof Float32Array) || !(indices instanceof Uint32Array)) return null
  if (indices.length === 0 || indices.length % 3 !== 0) return null
  const vertexCount = indices.length
  const flatPositions = new Float32Array(vertexCount * 3)
  const normals = new Float32Array(vertexCount * 3)
  const sourceCount = positions.length / 3
  for (let offset = 0; offset < indices.length; offset += 3) {
    const a = indices[offset]
    const b = indices[offset + 1]
    const c = indices[offset + 2]
    if (
      !(a >= 0 && b >= 0 && c >= 0 && a < sourceCount && b < sourceCount && c < sourceCount)
    ) {
      return null
    }
    const ax = positions[a * 3]
    const ay = positions[a * 3 + 1]
    const az = positions[a * 3 + 2]
    const bx = positions[b * 3]
    const by = positions[b * 3 + 1]
    const bz = positions[b * 3 + 2]
    const cx = positions[c * 3]
    const cy = positions[c * 3 + 1]
    const cz = positions[c * 3 + 2]
    // 顺序与 plateSolid 一致（底面反向、顶面正向、侧面外向），法向继承绕序。
    const normal = normalize(
      cross([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az]),
      solid.axes?.w ?? [0, 0, 1],
    )
    const corners = [a, b, c]
    for (let corner = 0; corner < 3; corner += 1) {
      const source = corners[corner] * 3
      const target = (offset + corner) * 3
      flatPositions[target] = positions[source]
      flatPositions[target + 1] = positions[source + 1]
      flatPositions[target + 2] = positions[source + 2]
      normals[target] = normal[0]
      normals[target + 1] = normal[1]
      normals[target + 2] = normal[2]
    }
  }
  return { positions: flatPositions, normals }
}

/**
 * 零厚度的板 / 墙平面（P339「填充」模式）。
 *
 * 与 {@link plateSolid} 同一角点/法向口径，但不挤出：positions 就是角点，
 * 三角化与 `surfaceMeshData` 一致（四角 2 三角形、三角 1 个）。
 *
 * @param {number[][]} corners 3 或 4 个角点（沿周边）
 * @returns {{positions:Float32Array, indices:Uint32Array, normal:number[],
 *            axes:{u:number[],v:number[],w:number[]}, thickness:number, area:number}|null}
 */
export function plateFlat(corners) {
  const axes = plateAxes(corners)
  if (axes === null) return null
  const count = corners.length
  const positions = new Float32Array(count * 3)
  const indices = new Uint32Array((count - 2) * 3)
  let cursor = 0
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = corners[index][0]
    positions[index * 3 + 1] = corners[index][1]
    positions[index * 3 + 2] = corners[index][2]
    if (index >= 2) {
      indices[cursor] = 0
      indices[cursor + 1] = index - 1
      indices[cursor + 2] = index
      cursor += 3
    }
  }
  const area =
    count === 4
      ? 0.5 * norm(cross(sub(corners[2], corners[0]), sub(corners[3], corners[1])))
      : 0.5 * norm(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])))
  return { positions, indices, normal: axes.w, axes, thickness: 0, area }
}

/**
 * **一排**沿构件轴向分布的三维箭头（梁上均布荷载）。
 *
 * 箭头**尖端**落在构件表面（`d` 方向的反侧），杆身沿 `-d` 伸出去——这是结构
 * 软件的习惯：箭头指向"力作用的方向"，尖端贴着被加载的面。`count` 个箭头
 * 均匀分布、**不落在端点上**（`(i + 0.5) / count`）：端点是节点/支座的地盘，
 * 箭头压上去会和支座符号打架。
 *
 * @param {{
 *   from:number[], to:number[], dir:number[], count?:number,
 *   length?:number, tipOffset?:number
 * }} options `dir` 为力的单位方向；`tipOffset` 把尖端从杆轴抬到截面表面。
 * @returns {{tip:number[], origin:number[], direction:number[], length:number}[]}
 */
export function arrowsAlong({
  from,
  to,
  dir,
  count = 6,
  length = 1,
  tipOffset = 0,
}) {
  if (!isVec3(from) || !isVec3(to) || !isVec3(dir)) return []
  // 先验原始方向：零向量 normalize 会退化成兜底轴，那不是"没有荷载方向"。
  if (!(norm(dir) > EPS)) return []
  const direction = normalize(dir)
  if (!Number.isFinite(length) || length <= 0) return []
  const safeCount = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 6
  const offset = Number.isFinite(tipOffset) ? tipOffset : 0
  const arrows = []
  for (let index = 0; index < safeCount; index += 1) {
    const t = (index + 0.5) / safeCount
    const axisPoint = lerp(from, to, t)
    // 尖端 = 杆轴上的点沿 -dir 外侧挪 `offset`，正好落在面向荷载的那层表面。
    const tip = sub(axisPoint, mul(direction, offset))
    const origin = sub(tip, mul(direction, length))
    arrows.push({ tip, origin, direction, length })
  }
  return arrows
}

/** 四边形双线性插值（角点顺序 1→2→3→4 沿周边）。 */
export function quadPoint(corners, u, v) {
  const first = lerp(corners[0], corners[1], u)
  const second = lerp(corners[3], corners[2], u)
  return lerp(first, second, v)
}

/**
 * 板面上的**网格状**三维箭头阵列（面荷载）。
 *
 * 与 {@link arrowsAlong} 同一"尖端贴面"的语义：尖端沿 `-dir` 退出
 * `|dir·n| × 半厚`，分布在板中面以上/以下的那层真实表面上，而不是浮在
 * 平面几何的零厚度位置。
 *
 * @param {{
 *   corners:number[][], dir:number[], rows?:number, cols?:number,
 *   length?:number, thickness?:number
 * }} options
 * @returns {{tip:number[], origin:number[], direction:number[], length:number}[]}
 */
export function arrowsOnQuad({
  corners,
  dir,
  rows = 3,
  cols = 3,
  length = 1,
  thickness = 0,
}) {
  if (!Array.isArray(corners) || corners.length < 4) return []
  for (let index = 0; index < 4; index += 1) {
    if (!isVec3(corners[index])) return []
  }
  if (!(norm(dir) > EPS)) return []
  const direction = normalize(dir)
  if (!Number.isFinite(length) || length <= 0) return []
  const axes = plateAxes(corners)
  if (axes === null) return []
  const safeRows = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 3
  const safeCols = Number.isFinite(cols) ? Math.max(1, Math.floor(cols)) : 3
  // 尖端抬到真实表面：只取方向在法向上的投影（面内荷载不该抬高）。
  const offset = Math.abs(dot(direction, axes.w)) * (positive(thickness) ?? 0) / 2
  const arrows = []
  for (let row = 0; row < safeRows; row += 1) {
    for (let col = 0; col < safeCols; col += 1) {
      const u = (col + 0.5) / safeCols
      const v = (row + 0.5) / safeRows
      const point = quadPoint(corners, u, v)
      const tip = sub(point, mul(direction, offset))
      arrows.push({
        tip,
        origin: sub(tip, mul(direction, length)),
        direction,
        length,
      })
    }
  }
  return arrows
}

/**
 * 单个三维箭头（集中力）。尖端落在节点上，杆身朝反方向伸出。
 *
 * @param {{point:number[], dir:number[], length:number}} options
 * @returns {{tip:number[], origin:number[], direction:number[], length:number}|null}
 */
export function forceArrow({ point, dir, length }) {
  if (!isVec3(point) || !isVec3(dir)) return null
  if (!(norm(dir) > EPS)) return null
  const direction = normalize(dir)
  if (!Number.isFinite(length) || length <= 0) return null
  return { tip: [...point], origin: sub(point, mul(direction, length)), direction, length }
}

/**
 * 一个三维箭头 → **线段**（P313：荷载箭头不再用圆柱+圆锥实体几何）。
 *
 * 大规模模型的荷载箭头是 draw call 大户：每支实体箭头 = 2 个 Mesh，一条
 * 均布线荷载最多 14 支、一块面荷载最多 25 支；10 万构件时荷载层能压过
 * 模型层的成本。线段箭头只需一个 `LineSegments` 批次，颜色写顶点色，
 * 形状仍是可辨认的箭头（杆 + 四支倒刺）。
 *
 * 返回的是**世界坐标的点对列表**：`[[段起点, 段终点], ...]`。视口只负责
 * 把它们塞进一个 BufferGeometry，不在 three 里再算方向。
 *
 * @param {{tip?:number[], origin?:number[], direction:number[], length:number}} arrow
 * @returns {number[][][]} 线段对；坏输入返回空数组
 */
export function arrowLineSegments(arrow) {
  if (arrow === null || typeof arrow !== 'object') return []
  const origin = arrow.origin
  const direction = arrow.direction
  const length = arrow.length
  if (!isVec3(origin) || !isVec3(direction)) return []
  if (!(norm(direction) > EPS)) return []
  if (!Number.isFinite(length) || length <= 0) return []
  const dir = normalize(direction)
  const tip = isVec3(arrow.tip) ? arrow.tip : add(origin, mul(dir, length))
  // 头部占箭头的 42%（与旧的实体箭头同一比例），倒刺长度按箭头长度缩放。
  const headLength = Math.min(length * 0.42, length)
  const base = sub(tip, mul(dir, headLength))
  const radius = Math.max(length * 0.06, 0.02)
  const e1 = perpendicularUnit(dir)
  const e2 = cross(dir, e1)
  const segments = [[origin, base]]
  for (const axis of [e1, e2]) {
    for (const sign of [1, -1]) {
      segments.push([tip, add(base, mul(axis, radius * sign))])
    }
  }
  return segments
}

/** 色标停靠点：蓝 → 绿 → 黄 → 红（利用率/应力云图）。 */
export const COLOR_STOPS = [
  [0.12, 0.36, 0.86],
  [0.20, 0.80, 0.35],
  [0.96, 0.84, 0.20],
  [0.90, 0.22, 0.18],
]

/**
 * `value → 颜色`。超出 `[min, max]` 一律夹紧（云图画到色标之外没有意义，
 * 也不能返回 NaN 颜色把顶点染黑）；`min === max` 时给中间色。
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {[number, number, number]} 线性 0..1 的 RGB
 */
export function colorScale(value, min, max) {
  if (!Number.isFinite(value)) return [0.5, 0.5, 0.5]
  const low = Number.isFinite(min) ? min : 0
  const high = Number.isFinite(max) ? max : 1
  if (high <= low) {
    const middle = COLOR_STOPS[1]
    return [middle[0], middle[1], middle[2]]
  }
  const t = clamp((value - low) / (high - low), 0, 1)
  const position = t * (COLOR_STOPS.length - 1)
  const index = Math.min(COLOR_STOPS.length - 2, Math.floor(position))
  const local = position - index
  const start = COLOR_STOPS[index]
  const end = COLOR_STOPS[index + 1]
  return [
    start[0] + (end[0] - start[0]) * local,
    start[1] + (end[1] - start[1]) * local,
    start[2] + (end[2] - start[2]) * local,
  ]
}

/** 内力旗的正 / 负两色：正号暖色、负号冷色（与结果表的红蓝一致）。 */
export const FLAG_POSITIVE_COLOR = [0.96, 0.55, 0.32]
export const FLAG_NEGATIVE_COLOR = [0.30, 0.76, 1.0]

function flagColor(value) {
  return value >= 0 ? FLAG_POSITIVE_COLOR : FLAG_NEGATIVE_COLOR
}

/** 基线顶点压暗，让"旗帜"的填充边与构件轴分得开。 */
function dimColor(color) {
  return [color[0] * 0.45, color[1] * 0.45, color[2] * 0.45]
}

/**
 * 内力带状图（"旗帜"）的**三角带几何**。
 *
 * 以构件轴为基线：第 i 个桩号处放两个顶点——基线与偏移点，偏移量 =
 * `value / maxAbs × maxOffset`，方向由 `planeDir` 给定（局部 y 或 z）。
 * 相邻两桩号之间的 4 个顶点组成 2 个三角形；颜色按 `value` 的符号取
 * 正/负两色（基线一侧压暗）。
 *
 * 零内力是**正常结果**，不是异常：`maxAbs === 0` 时所有偏移为 0，
 * 顶点数、索引数不变、三角形退化（面积 0）。界面据此要么不画，要么画一条
 * 贴着轴的线；绝不能因为没有内力就返回 NaN 或空几何把整组图元搞坏。
 *
 * ## `colorSign`：零点两侧各自纯色
 *
 * 弯矩跨零时视口会把采样在精确零点切成两段（`loads.splitStationsAtZero`），
 * 每段传入 `colorSign: +1/-1`：**所有桩号**（包括 `value === 0` 的共享零点）
 * 都用该符号的颜色，不再按各自 `value` 的符号上色。这样两段相接处是一条
 * 干净的分界线，而不是一个"从暖色渐变到冷色"的四边形。不传时保持原来的
 * `flagColor(value)` 行为逐位不变。
 *
 * ## `maxAbs` 归一化
 *
 * 同一条内力图被切成多段时，各段必须用**同一个**最大绝对值归一化，否则每段
 * 都会各自顶到 `maxOffset`，两段振幅比例失真、图线在零点处"折"一下。
 * 视口把整根构件的 `maxAbs` 传进来；不传时退化为本段自己的最大值（旧行为）。
 *
 * @param {{
 *   from:number[], to:number[], planeDir:number[],
 *   stations: readonly {s:number, value:number}[],
 *   maxOffset:number,
 *   colorSign?: 1|-1,
 *   maxAbs?: number
 * }} options `s` 是 [0,1] 的轴向相对位置（不是米）。
 * @returns {{
 *   positions:Float32Array, colors:Float32Array,
 *   indices:Uint32Array, curve:Float32Array,
 *   maxAbs:number, zero:boolean
 * }|null}
 */
export function internalForceFlag({ from, to, planeDir, stations, maxOffset, colorSign, maxAbs: normalization }) {
  if (!isVec3(from) || !isVec3(to) || !Array.isArray(stations)) return null
  const plane = normalize(planeDir, [0, 0, 1])
  if (!(norm(plane) > EPS)) return null
  const valid = []
  for (const station of stations) {
    if (station === null || typeof station !== 'object') continue
    const s = station.s
    const value = station.value
    if (!Number.isFinite(s) || !Number.isFinite(value)) continue
    valid.push({ s: clamp(s, 0, 1), value })
  }
  if (valid.length < 2) return null
  let maxAbs = 0
  for (const station of valid) maxAbs = Math.max(maxAbs, Math.abs(station.value))
  const amplitude = Number.isFinite(maxOffset) && maxOffset > 0 ? maxOffset : 0
  // 分段绘制时用整根构件的最大值；非法/缺省时退回本段最大值（旧行为）。
  const normalizer = Number.isFinite(normalization) && normalization > EPS ? normalization : maxAbs
  const scale = normalizer > EPS ? amplitude / normalizer : 0
  const forcedColor =
    colorSign === 1 ? FLAG_POSITIVE_COLOR : colorSign === -1 ? FLAG_NEGATIVE_COLOR : null

  const positions = new Float32Array(valid.length * 2 * 3)
  const colors = new Float32Array(valid.length * 2 * 3)
  const curve = new Float32Array(valid.length * 3)
  for (let index = 0; index < valid.length; index += 1) {
    const station = valid[index]
    const base = lerp(from, to, station.s)
    const color = forcedColor ?? flagColor(station.value)
    const faded = dimColor(color)
    positions.set(base, index * 6)
    colors.set(faded, index * 6)
    const offset = add(base, mul(plane, station.value * scale))
    positions.set(offset, index * 6 + 3)
    colors.set(color, index * 6 + 3)
    curve.set(offset, index * 3)
  }
  const indices = new Uint32Array((valid.length - 1) * 6)
  let cursor = 0
  for (let index = 0; index < valid.length - 1; index += 1) {
    const base = index * 2
    const nextBase = base + 2
    // (基线_i, 偏移_i, 基线_{i+1}) 与 (偏移_i, 偏移_{i+1}, 基线_{i+1})
    indices[cursor] = base
    indices[cursor + 1] = base + 1
    indices[cursor + 2] = nextBase
    indices[cursor + 3] = base + 1
    indices[cursor + 4] = nextBase + 1
    indices[cursor + 5] = nextBase
    cursor += 6
  }
  return { positions, colors, indices, curve, maxAbs: normalizer, zero: !(maxAbs > EPS) }
}

/**
 * 内力旗三角带 → **非索引**四边形顶点（每个四边形 = 2 个三角形 = 6 个顶点）。
 *
 * 点线模式把全部构件的旗面压进**一个** `Mesh`（见 `result-reuse.js` 的
 * `createMesh` 通道）。这里不在 `internalForceFlag` 里直接产出非索引数组，
 * 是因为实体模式仍按构件建索引 `Geometry`（每构件一个 Group，共享顶点更省），
 * 两条路径从同一份索引展开，颜色/绕向不可能漂移。
 *
 * 顶点量级：真实采样 `n = 11`，每构件 `6×(n−1) = 60` 个顶点；2250 构件
 * = 13.5 万顶点（position/color 各约 1.6 MB），一次 draw call。10 万构件
 * 则是 600 万顶点、每个属性约 72 MB——这已超出"切一次视图传一次"的舒适区，
 * 但本函数本身不引入索引缓冲，也不逐构件建对象；真要上 10 万构件，应先做
 * 桩号抽稀/LOD（不在本任务范围）。
 *
 * `zero === true` 时**不跳过**：偏移为 0，四边形面积退化但顶点数不变。
 * 批次里"少一根构件"会让后续构件的顶点下标整体错位，比画一条贴着轴的
 * 零线更糟；退化三角形在 GPU 上不产生像素，成本只有顶点上传。
 *
 * @param {{
 *   positions:Float32Array, colors:Float32Array,
 *   indices:Uint32Array|number[],
 * }} flag {@link internalForceFlag} 的返回值
 * @returns {{positions:Float32Array, colors:Float32Array}} 非法输入返回空数组
 */
export function forceFlagQuads(flag) {
  const positions = flag?.positions
  const colors = flag?.colors
  const indices = flag?.indices
  if (!(positions instanceof Float32Array) || !(colors instanceof Float32Array)) {
    return { positions: new Float32Array(0), colors: new Float32Array(0) }
  }
  // 颜色与位置必须一一对应：少一个颜色会让 three 用默认色补后半段，
  // 图上会出现"前一半正确、后一半白色"的假象。
  if (colors.length !== positions.length) {
    return { positions: new Float32Array(0), colors: new Float32Array(0) }
  }
  if (indices === null || indices === undefined || typeof indices.length !== 'number') {
    return { positions: new Float32Array(0), colors: new Float32Array(0) }
  }
  const vertexCount = positions.length / 3
  const count = indices.length
  if (!Number.isInteger(vertexCount) || count === 0 || count % 6 !== 0) {
    return { positions: new Float32Array(0), colors: new Float32Array(0) }
  }
  const quadPositions = new Float32Array(count * 3)
  const quadColors = new Float32Array(count * 3)
  for (let index = 0; index < count; index += 1) {
    const source = indices[index]
    // 越界的索引直接判整份无效：部分展开的批次无法用 drawRange 表达
    // "前 k 个顶点有效"，与其画错不如不画。
    if (!Number.isInteger(source) || source < 0 || source >= vertexCount) {
      return { positions: new Float32Array(0), colors: new Float32Array(0) }
    }
    const from = source * 3
    const to = index * 3
    quadPositions[to] = positions[from]
    quadPositions[to + 1] = positions[from + 1]
    quadPositions[to + 2] = positions[from + 2]
    quadColors[to] = colors[from]
    quadColors[to + 1] = colors[from + 1]
    quadColors[to + 2] = colors[from + 2]
  }
  return { positions: quadPositions, colors: quadColors }
}

/**
 * 三次 Hermite 插值（端位移 + 端转角 → 变形曲线）。
 *
 * 为什么不用折线：框架梁的两端有转角，折线会让"变形后"看起来像刚体折角，
 * 用户会以为刚度算错了。Hermite 是 Euler–Bernoulli 梁的精确挠曲线形函数。
 *
 * @param {number[]} from 变形后 i 端坐标
 * @param {number[]} to 变形后 j 端坐标
 * @param {number[]} m0 i 端切线向量（已乘长度与放大倍数）
 * @param {number[]} m1 j 端切线向量
 * @param {number} samples 分段数
 * @returns {number[][]} `samples + 1` 个点
 */
export function hermiteCurvePoints(from, to, m0, m1, samples = 20) {
  const count = Number.isFinite(samples) ? Math.max(1, Math.floor(samples)) : 20
  const points = []
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const t2 = t * t
    const t3 = t2 * t
    const h00 = 2 * t3 - 3 * t2 + 1
    const h10 = t3 - 2 * t2 + t
    const h01 = -2 * t3 + 3 * t2
    const h11 = t3 - t2
    points.push([
      h00 * from[0] + h10 * m0[0] + h01 * to[0] + h11 * m1[0],
      h00 * from[1] + h10 * m0[1] + h01 * to[1] + h11 * m1[1],
      h00 * from[2] + h10 * m0[2] + h01 * to[2] + h11 * m1[2],
    ])
  }
  return points
}

/** `1/2/5 × 10^k` 里**不小于** x 的最小数（网格尺寸取整用）。 */
function niceNumber(value) {
  if (!Number.isFinite(value) || value <= 0) return 1
  const exponent = Math.floor(Math.log10(value))
  const base = Math.pow(10, exponent)
  const fraction = value / base
  const step = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return step * base
}

/**
 * 随模型尺寸自适应的地面网格：边长 = 跨度 × `factor`，再取整到 1/2/5×10^k。
 *
 * 网格太密会变成"黑屏噪点"，太疏又看不出一层楼有多高；所以按"目标 20 格"
 * 推格子尺寸，再夹到 8–60 格。
 *
 * @param {number} extent 模型水平跨度（米）
 * @param {number} factor 相对跨度的放大系数（任务要求 1.5）
 * @returns {{size:number, divisions:number}}
 */
export function niceGridSize(extent, factor = 1.5) {
  const span = Number.isFinite(extent) && extent > 0 ? extent : 1
  const ratio = Number.isFinite(factor) && factor > 0 ? factor : 1.5
  const size = niceNumber(Math.max(span * ratio, 2))
  const cell = niceNumber(size / 20)
  const divisions = clamp(Math.round(size / cell), 8, 60)
  return { size, divisions }
}

/**
 * 相机到包围球的距离：竖直角与水平角都要装得下。
 *
 * @param {number} radius 包围球半径
 * @param {number} fovDeg 竖直视场角（度）
 * @param {number} aspect 宽高比
 * @param {number} [margin] 余量
 * @returns {number}
 */
export function fitDistance(radius, fovDeg, aspect, margin = 1.15) {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 1
  const fov = clamp(Number.isFinite(fovDeg) ? fovDeg : 45, 1, 179) * (Math.PI / 180)
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const halfVertical = fov / 2
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * ratio)
  const vertical = r / Math.max(Math.sin(halfVertical), 1e-6)
  const horizontal = r / Math.max(Math.sin(halfHorizontal), 1e-6)
  return Math.max(vertical, horizontal) * (Number.isFinite(margin) ? margin : 1.15)
}

/**
 * 模型包围盒：**构件端点 + 板/墙角点**，再各向外扩半个截面。
 *
 * 任务专门点名"双击/F 的包围盒必须包含板/墙"：只按构件端点算，一块悬挑板
 * 会在"缩放到全体"后被切出画面，而用户看不出来是漏算了还是模型就那么大。
 * 支座/荷载不进包围盒（它们挂在模型上，向外扩半截面已经够）。
 *
 * @param {{
 *   members?: readonly {from?:number[], to?:number[], b?:number, h?:number}[],
 *   plates?: readonly {corners?:number[][], thickness?:number}[]
 * }} model
 * @returns {{
 *   min:number[], max:number[], center:number[], size:number[],
 *   extent:number, radius:number
 * }|null}
 */
export function modelBounds(model) {
  const points = []
  let maxHalf = 0
  for (const member of model?.members ?? []) {
    if (isVec3(member?.from)) points.push(member.from)
    if (isVec3(member?.to)) points.push(member.to)
    const b = positive(member?.b) ?? 0
    const h = positive(member?.h) ?? 0
    maxHalf = Math.max(maxHalf, b / 2, h / 2)
  }
  for (const plate of model?.plates ?? []) {
    const corners = plate?.corners
    if (!Array.isArray(corners)) continue
    for (const corner of corners) {
      if (isVec3(corner)) points.push(corner)
    }
    maxHalf = Math.max(maxHalf, (positive(plate?.thickness) ?? 0) / 2)
  }
  if (points.length === 0) return null

  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis])
      max[axis] = Math.max(max[axis], point[axis])
    }
  }
  for (let axis = 0; axis < 3; axis += 1) {
    min[axis] -= maxHalf
    max[axis] += maxHalf
  }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  const extent = Math.max(size[0], size[1], size[2], 1e-3)
  const radius = 0.5 * Math.hypot(size[0], size[1], size[2])
  return { min, max, center, size, extent, radius: Math.max(radius, extent * 0.5, 1e-3) }
}

/** 支座局部三轴的颜色（工程约定：x 红、y 绿、z 蓝），不随主题走。 */
export const SUPPORT_AXES_COLORS = Object.freeze({
  x: '#ff5a5a',
  y: '#4dd25a',
  z: '#5a9bff',
})

/** 与数据层 `SUPPORT_AXES_TOLERANCE` 同值：画之前必须确认是一个真轴基。 */
const SUPPORT_AXES_TOLERANCE = 1e-9

/** 三轴箭头默认长度（米）——约定约 0.25 m，不随模型尺度放大。 */
export const SUPPORT_AXES_LENGTH = 0.25

/**
 * 支座局部三轴的**纯几何**（不 import three，不碰 DOM）。
 *
 * 三支箭头从节点出发，沿 `axes.x/y/z` 各画 `length` 米：
 *  - 每支的 `to − from` 长度必须**逐支等于** `length`（斜轴不能按投影缩短）；
 *  - `dir` 直接取文档里的三行（不重新构造轴基）——视口只负责画，轴基的
 *    单位 / 正交 / 右手判定在数据层与校验器；
 *  - 坏轴 / 坏节点返回 `null`：一条坏支座不能让整屏白掉，也**不能**把左手基
 *    当合法方向画出去。
 *
 * @param {{x:number[],y:number[],z:number[]}} axes 单位正交右手基（三行）
 * @param {number[]} node 节点坐标（米）
 * @param {number} [length] 箭头长度（米）；非正 / 非有限时退回 0.25
 * @returns {{origin:number[], length:number, arrows: readonly {
 *   axis:'x'|'y'|'z', dir:number[], from:number[], to:number[], color:string
 * }[]} | null}
 */
export function supportAxesTriad(axes, node, length = SUPPORT_AXES_LENGTH) {
  if (!isVec3(node)) return null
  const rows = [axes?.x, axes?.y, axes?.z]
  if (!rows.every((row) => isVec3(row))) return null
  const basis = rows.map((row) => [row[0], row[1], row[2]])
  for (const row of basis) {
    if (Math.abs(norm(row) - 1) > SUPPORT_AXES_TOLERANCE) return null
  }
  for (const [a, b] of [
    [basis[0], basis[1]],
    [basis[1], basis[2]],
    [basis[2], basis[0]],
  ]) {
    if (Math.abs(dot(a, b)) > SUPPORT_AXES_TOLERANCE) return null
  }
  if (dot(basis[0], cross(basis[1], basis[2])) <= SUPPORT_AXES_TOLERANCE) return null

  const size = Number.isFinite(length) && length > 0 ? length : SUPPORT_AXES_LENGTH
  const origin = [node[0], node[1], node[2]]
  const arrows = basis.map((dir, index) => {
    const axis = ['x', 'y', 'z'][index]
    return {
      axis,
      dir,
      from: [...origin],
      to: add(origin, mul(dir, size)),
      color: SUPPORT_AXES_COLORS[axis],
    }
  })
  return { origin, length: size, arrows }
}

/**
 * 三维螺旋线（弹簧支座的 `TubeGeometry` 路径）。
 *
 * 从底板中心起、到节点止，两端各加一个"引出段"——纯螺旋线端点悬空会让
 * 弹簧看起来没接上模型或地面。
 *
 * @param {{
 *   center:number[], height:number, radius:number,
 *   coils?:number, segments?:number
 * }} options `center` 是弹簧**底端**（地面侧）中心
 * @returns {number[][]} 至少 5 个点；非法入参返回 []
 */
export function helixPoints({ center, height, radius, coils = 5, segments = 120 }) {
  if (!isVec3(center)) return []
  const h = Number.isFinite(height) && height > 1e-6 ? height : 1
  const r = Number.isFinite(radius) && radius > 1e-6 ? radius : 0.1
  const turns = Number.isFinite(coils) ? Math.max(1, Math.floor(coils)) : 5
  const count = Number.isFinite(segments) ? clamp(Math.floor(segments), 12, 720) : 120
  const points = [[center[0], center[1], center[2]]]
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const angle = Math.PI * 2 * turns * t
    points.push([
      center[0] + r * Math.cos(angle),
      center[1] + r * Math.sin(angle),
      center[2] + h * t,
    ])
  }
  points.push([center[0], center[1], center[2] + h])
  return points
}
