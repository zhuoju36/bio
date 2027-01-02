import { t } from './i18n.js'
/**
 * 变形图的纯几何（无 three、无 DOM）。
 *
 * 为什么单独一份：视口的 `mount()` 依赖 three.js 与浏览器 DOM，Node 测试
 * import 不了；而"位移数组与结点数对不上时不许崩"恰恰是必须被测试钉住的
 * 决策点（曾导致 `vec3(undefined)` 抛 TypeError，见 `rebuildDeformation`）。
 * 这里只算数，调用方负责把结果变成 `THREE.Vector3`。
 *
 * ## 位移数组的形状约定
 *
 * 按 `AnalysisModel.nodes` 的**顺序**扁平排列（`nodeIndex * dofs`）。v8 的
 * 结点 `id` 通常是 joint id（如 9000002），不能当作数组下标；服务端在
 * `/api/state` 的结点上给出 `index`，旧数据没有 `index` 时才回退 `id - 1`。
 * 每个结点 `dofs` 个分量，前 3 个是平动 `ux/uy/uz`，之后才是转动。
 * 这条约定来自求解器的 `AnalysisRun`（工作台结果面板里有一份同规则的说明）。
 *
 * ## 为什么不抛异常
 *
 * 变形图只是一个视图。数据坏了应该"这一点不画 + 在画布角落说清楚"，而不是
 * 让异常穿过 `store.emit` 的订阅链（那会让同一帧里后续的渲染器都不执行）。
 */

/** 每个结点前 3 个自由度是平动。 */
const TRANSLATION_DOFS = 3

/**
 * 结点在求解结果扁平数组里的序号。
 *
 * v8 的结点 id 可能等于 joint id（不是 1..N），而求解器按 `nodes` 顺序
 * 排自由度。服务端随 `/api/state` 下发 `node.index`；旧数据没有它时保留
 * `id - 1` 的兼容行为，避免既有夹具/旧宿主全部失效。
 */
export function nodeOrderIndex(node) {
  if (Number.isInteger(node?.index) && node.index >= 0) return node.index
  const nodeId = node?.id
  return Number.isInteger(nodeId) && nodeId >= 1 ? nodeId - 1 : -1
}

/**
 * 同一原因只往 `sink` 写一次。
 *
 * 变形图每次重建都会遇到同一份坏数据：每帧 `console.warn` 会把控制台里真正
 * 的新错误淹掉。去重键是**整条消息**，所以消息里不要拼结点 id（那会让每个
 * 坏结点各报一次）；可操作的细节放在画布角落的问题清单里。
 *
 * @param {(message: string) => void} sink
 * @returns {(message: string) => void}
 */
export function createWarnOnce(sink) {
  const seen = new Set()
  return (message) => {
    if (seen.has(message)) return
    seen.add(message)
    sink(message)
  }
}

/** 结点的 `coords` 是否是可用于画图的三维点。 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= TRANSLATION_DOFS &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

/**
 * 位移数组的总长度是否与结点总数对得上。
 *
 * 这是 `rebuildDeformation` 的**前置校验**：不匹配时整张变形图都不画。
 * 只跳过越界结点是不够的——长度不对说明 `/api/solve` 的位移与
 * `/api/state` 的结点不是同一份模型，按下标猜测会画出"别的模型"的变形。
 *
 * @param {unknown} displacements 求解响应里的 `cases[].displacements`
 * @param {number} nodeCount 结点总数（`store.geometry.nodes.length`）
 * @param {number} dofs 每结点自由度数（2/3/6）
 * @returns {string | null} 不匹配时返回**可操作**原因，匹配返回 `null`
 */
export function displacementMismatch(displacements, nodeCount, dofs) {
  if (!Array.isArray(displacements)) {
    return t('struct.auto.be9f724728')
  }
  if (!Number.isInteger(nodeCount) || nodeCount < 0) {
    return t('struct.auto.c06fcdf9ac', { p0: String(nodeCount) })
  }
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) {
    return (
      t('struct.auto.b9b39098c8', { p0: String(dofs) }) +
      t('struct.auto.c0205a974b', { p0: String(TRANSLATION_DOFS) })
    )
  }
  const expected = nodeCount * dofs
  if (displacements.length !== expected) {
    return (
      t('struct.auto.d661f36890', { p0: String(displacements.length), p1: String(nodeCount) }) +
      t('struct.auto.0626524779', { p0: String(dofs), p1: String(expected) })
    )
  }
  return null
}

/**
 * 结点位移后的位置。
 *
 * @param {{ id?: unknown, coords?: unknown }} node 派生 IR 里的结点
 * @param {unknown} displacements 扁平位移数组
 * @param {number} dofs 每结点自由度数
 * @param {number} factor 变形放大系数
 * @param {(message: string) => void} [warn] 无法计算时的告警回调（同一原因由调用方去重）
 * @returns {[number, number, number] | undefined} `[x, y, z]`（米，已乘放大系数）；
 *          结点不存在 / 位移长度不足 / 分量不是有限数时返回 `undefined`
 */
export function displacedPoint(node, displacements, dofs, factor, warn = () => {}) {
  if (!isVec3(node?.coords)) {
    warn(t('struct.auto.ffefc26278'))
    return undefined
  }
  const nodeIndex = nodeOrderIndex(node)
  if (nodeIndex < 0) {
    // 依次优先用服务端下发的顺序号；旧数据才回退 id - 1 且要求合法。
    warn(t('struct.auto.8dcf5d3460'))
    return undefined
  }
  if (!Array.isArray(displacements)) {
    warn(t('struct.auto.8d71317e8b'))
    return undefined
  }
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) {
    warn(t('struct.auto.8db81ee0ef', { p0: String(dofs) }))
    return undefined
  }
  const offset = nodeIndex * dofs
  if (offset + TRANSLATION_DOFS > displacements.length) {
    warn(t('struct.auto.91e7f6e3cb'))
    return undefined
  }
  const ux = displacements[offset]
  const uy = displacements[offset + 1]
  const uz = displacements[offset + 2]
  if (![ux, uy, uz].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    // NaN 会让 three.js 的包围盒/几何静默失效，表现为"变形图不见了"。
    warn(t('struct.auto.cfcd7051dd'))
    return undefined
  }
  const coords = node.coords
  const scale = typeof factor === 'number' && Number.isFinite(factor) ? factor : 0
  return [coords[0] + ux * scale, coords[1] + uy * scale, coords[2] + uz * scale]
}

/**
 * 由**未变形**端点坐标算杆轴单位向量与段长。
 *
 * 为什么不用变形后的端点：弦方向里混进了横向位移造成的转角。门式刚架跨中
 * 同一结点、同一转角，左右两段的弦斜率却相反（−0.35 / +0.35 mm/m），
 * 用它当 `e1` 会画出尖点。杆轴与段长都是**未变形构形**的几何量。
 *
 * @param {{ from?: unknown, to?: unknown } | undefined} base 未变形端点坐标
 * @returns {{ axis: [number,number,number], length: number } | null | undefined}
 *   `undefined` = 坐标缺失/坏数据（调用方回退并告警）；`null` = 有效坐标但零长度
 */
function undeformedSegment(base) {
  if (base === null || typeof base !== 'object') return undefined
  if (!isVec3(base.from) || !isVec3(base.to)) return undefined
  const length = Math.hypot(
    base.to[0] - base.from[0],
    base.to[1] - base.from[1],
    base.to[2] - base.from[2],
  )
  if (!(length > 1e-12)) return null
  return {
    axis: [
      (base.to[0] - base.from[0]) / length,
      (base.to[1] - base.from[1]) / length,
      (base.to[2] - base.from[2]) / length,
    ],
    length,
  }
}

/**
 * 变形曲线的 Hermite 切线（**世界坐标，已乘未变形段长与放大倍数**）。
 *
 * 几何事实：杆轴方向的位移梯度与转角的关系是 `du/ds = θ × e1`
 * （`e1` = **未变形**单位杆轴）。对 Z 向上、杆轴 +X 的梁：
 *
 *   `θ = (0, +θy, 0)` → `θ × e1 = (0, 0, −θy)`，即 `duz/dx = −θy`。
 *
 * 之前直接把转角三分量当成切线（`m = θ·L·scale`），符号是错的：
 * 两根结点的简支梁端点位移为 0、转角同号，Hermite 会画成**向上拱**——
 * 用户一眼就能看出"变形朝上"，而这是显示 bug，不是求解错误。
 *
 * 正确写法：`m = L0 · (e1 + scale · (θ × e1))`。
 * 第一项是**未变形杆轴**方向、`L0` 是**未变形段长**：端点已经含 `scale·u`，
 * 切线里保留 `e1` 才能让"零转角"退化为直线；第二项才是转角造成的斜率。
 * 若用变形后的端点算 `e1/L0`，弦的转角会混进杆轴——门式刚架跨中同一结点、
 * 同一转角，左右两段的弦斜率相反，于是跨中被画成尖点、半跨方向也反了。
 *
 * @param {readonly [number,number,number]} from 起点（已含变形）
 * @param {readonly [number,number,number]} to   终点（已含变形）
 * @param {readonly [number,number,number]} rotationFrom 起点转角（rad）
 * @param {readonly [number,number,number]} rotationTo   终点转角（rad）
 * @param {number} scale 变形放大倍数
 * @param {{ from?: unknown, to?: unknown } | undefined} [base] **未变形**端点坐标；
 *   缺失/坏数据时回退到变形弦（并经 `warn` 说明），零长度段返回 `undefined`
 * @param {(message: string) => void} [warn] 回退时的告警回调（同一原因由调用方去重）
 * @returns {{ m0: [number,number,number], m1: [number,number,number] } | undefined}
 */
export function hermiteTangents(
  from,
  to,
  rotationFrom,
  rotationTo,
  scale,
  base,
  warn = () => {},
) {
  const undeformed = undeformedSegment(base)
  // 有效未变形坐标但零长度：退化段，不画（与变形弦的退化判断一致）。
  if (undeformed === null) return undefined
  let axis
  let length
  if (undeformed === undefined) {
    // 兼容畸形/旧数据：变形弦也能画，但跨中尖点会回来，所以显式告警而不是静默。
    warn(t('struct.auto.b02b90d82f'))
    length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
    if (!(length > 1e-12)) return undefined
    axis = [(to[0] - from[0]) / length, (to[1] - from[1]) / length, (to[2] - from[2]) / length]
  } else {
    axis = undeformed.axis
    length = undeformed.length
  }
  const factor = Number.isFinite(scale) ? scale : 0
  const tangentOf = (rotation) => {
    const cross = [
      rotation[1] * axis[2] - rotation[2] * axis[1],
      rotation[2] * axis[0] - rotation[0] * axis[2],
      rotation[0] * axis[1] - rotation[1] * axis[0],
    ]
    return [
      length * (axis[0] + factor * cross[0]),
      length * (axis[1] + factor * cross[1]),
      length * (axis[2] + factor * cross[2]),
    ]
  }
  return { m0: tangentOf(rotationFrom), m1: tangentOf(rotationTo) }
}

/** 与 `geometry.ts` 的 `FRAME_AXIS_VERTICAL_TOLERANCE` 同值（米）。 */
const FRAME_AXIS_VERTICAL_TOLERANCE = 1e-12

/**
 * 单元局部轴（`e1` 沿 i→j，`e2` 在全局 XY 面内，`e3 = e1 × e2`）。
 *
 * **为什么这里有一份而不是直接 import**：视口是服务端原样下发的浏览器 ESM，
 * 只 import 相对路径，import 不了 `@building-in-one/bio-struct-analysis` 的
 * `geometry.frameAxes`（TS 包）。这里是它的公式镜像，与内核
 * `frame3d.rs` 的 `transform` 逐位同式；`end-displacements.test.js` 直接拿
 * 服务端的 `frameAxes` 交叉比对，镜像一旦漂移那条测试先失败。
 *
 * 端部位移是**局部 12 元组**，要按这组轴变换回全局；不能用截面 bDir
 * （`memberBasis` 的 width/height 已叠加 β，和内核局部 v/w 不是同一个轴）。
 *
 * @param {unknown} from 未变形 i 端坐标
 * @param {unknown} to 未变形 j 端坐标
 * @returns {{u:[number,number,number], v:[number,number,number], w:[number,number,number]} | undefined}
 *   坐标坏 / 零长度 → `undefined`（视口跳过该单元，不抛）
 */
export function frameAxes(from, to) {
  if (!isVec3(from) || !isVec3(to)) return undefined
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const dz = to[2] - from[2]
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 0) return undefined
  const u = [dx / length, dy / length, dz / length]
  // h 必须用未归一化的 dx / dy：内核阈值是绝对长度（米），不是方向余弦。
  const h = Math.hypot(dx, dy)
  let v0Raw
  if (h > FRAME_AXIS_VERTICAL_TOLERANCE) {
    const xy2 = u[0] * u[0] + u[1] * u[1]
    const s = Math.sqrt(xy2)
    v0Raw = s > 0 ? [(-u[0] * u[2]) / s, (-u[1] * u[2]) / s, s] : [1, 0, 0]
  } else {
    v0Raw = [1, 0, 0]
  }
  const wLen = Math.hypot(
    u[1] * v0Raw[2] - u[2] * v0Raw[1],
    u[2] * v0Raw[0] - u[0] * v0Raw[2],
    u[0] * v0Raw[1] - u[1] * v0Raw[0],
  )
  const w = [
    (u[1] * v0Raw[2] - u[2] * v0Raw[1]) / wLen,
    (u[2] * v0Raw[0] - u[0] * v0Raw[2]) / wLen,
    (u[0] * v0Raw[1] - u[1] * v0Raw[0]) / wLen,
  ]
  const v = [
    w[1] * u[2] - w[2] * u[1],
    w[2] * u[0] - w[0] * u[2],
    w[0] * u[1] - w[1] * u[0],
  ]
  return { u, v, w }
}

/** 类数组（普通数组或 TypedArray）；跨 JSON 边界两种都要认。 */
function isIndexed(value) {
  return Array.isArray(value) || (typeof ArrayBuffer === 'function' && ArrayBuffer.isView(value))
}

function isIndexedLength(value) {
  return isIndexed(value) && Number.isInteger(value.length) && value.length >= 0
}

/**
 * CSR 表校验失败时的**唯一**诊断。
 *
 * 为什么只给一句而不逐分支拼原因：`createWarnOnce` 按整条消息去重，逐分支
 * 文案会在同一张坏表上连报十几条，把控制台里真正的新错误淹掉；而这里的每一种
 * 失败都是"求解器/绑定层给出的表不自洽"，用户侧的动作完全相同——回退结点位移。
 * 具体坏了哪一条不影响下一步，保留一句可诊断的话即可。
 */
function endTableInvalid() {
  return t('struct.deformation.end-table-invalid')
}

/**
 * `CaseResult.elementEndDisplacements` 的 CSR 表 → `Map<单元 id, 段>`。
 *
 * **只在模型有端部释放时求解器才下发这张表**；缺省（`undefined`/`null`）
 * 不是"端位移为零"，调用方必须回退到结点位移路径。表在时也做完整的前置校验：
 * 偏移长度 / 单调连续 / 末元素 / 单元 id 唯一性任何一条不成立就整张不用并给出
 * 可操作原因——按坏偏移切出来的段会读到别的单元的数据，画出的折角看似合理。
 *
 * @param {unknown} table
 * @returns {{ index: Map<number, {start:number, length:number, basis:string, type:string}>, error: null } |
 *           { index: null, error: string | null }}
 *   `error === null` 表示"没有这张表"（正常的无释放模型）；字符串 = 表坏了
 */
export function buildEndDisplacementIndex(table) {
  if (table === undefined || table === null) return { index: null, error: null }
  if (typeof table !== 'object') return { index: null, error: endTableInvalid() }
  const values = table.values
  const offsets = table.offsets
  const elementIds = table.elementIds
  const bases = table.bases
  const types = table.types
  if (
    !isIndexedLength(values) ||
    !isIndexedLength(offsets) ||
    !isIndexedLength(elementIds) ||
    !isIndexedLength(bases) ||
    !isIndexedLength(types)
  ) {
    return { index: null, error: endTableInvalid() }
  }
  const count = elementIds.length
  if (offsets.length !== count + 1) return { index: null, error: endTableInvalid() }
  if (offsets[0] !== 0) return { index: null, error: endTableInvalid() }
  const index = new Map()
  let cursor = 0
  for (let i = 0; i < count; i += 1) {
    const start = offsets[i]
    const end = offsets[i + 1]
    const elementId = elementIds[i]
    const type = types[i]
    const basis = bases[i]
    if (
      !Number.isInteger(elementId) ||
      elementId < 1 ||
      index.has(elementId) ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < 0 ||
      start !== cursor ||
      start > end ||
      end > values.length ||
      typeof type !== 'string' ||
      typeof basis !== 'string'
    ) {
      return { index: null, error: endTableInvalid() }
    }
    cursor = end
    index.set(elementId, { start, length: end - start, basis, type })
  }
  if (offsets[count] !== values.length) return { index: null, error: endTableInvalid() }
  return { index, error: null }
}

/**
 * 局部 12 元组端位移 → 全局端点平动 / 转角（**未乘放大倍数**）。
 *
 * `frame3d` 的局部基就是 {@link frameAxes} 的 `u/v/w`，所以
 * `全局 = du·u + dv·v + dw·w`（转角同理）。释放端的 `u_b` 回代值已经在这 12
 * 个分量里，正是"铰接端转角不是节点转角"的修复点。
 *
 * @param {unknown} tuple 局部 12 元组 `[du,dv,dw,ru,rv,rw] × 2`（或其所在的大数组）
 * @param {{u:number[],v:number[],w:number[]}} axes
 * @param {number} [start] 元组在 `tuple` 里的起点（CSR 表直接传整张 values 时用）
 * @returns {{translation:[number[],number[]], rotation:[number[],number[]]} | undefined}
 */
export function globalEndState(tuple, axes, start = 0) {
  if (!isIndexedLength(tuple) || !Number.isInteger(start) || start < 0) return undefined
  if (start + 12 > tuple.length) return undefined
  if (!axes || !isVec3(axes.u) || !isVec3(axes.v) || !isVec3(axes.w)) return undefined
  const components = []
  for (let i = 0; i < 12; i += 1) {
    const value = tuple[start + i]
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
    components.push(value)
  }
  const toGlobal = (local, offset) => [
    local[offset] * axes.u[0] + local[offset + 1] * axes.v[0] + local[offset + 2] * axes.w[0],
    local[offset] * axes.u[1] + local[offset + 1] * axes.v[1] + local[offset + 2] * axes.w[1],
    local[offset] * axes.u[2] + local[offset + 1] * axes.v[2] + local[offset + 2] * axes.w[2],
  ]
  return {
    translation: [toGlobal(components, 0), toGlobal(components, 6)],
    rotation: [toGlobal(components, 3), toGlobal(components, 9)],
  }
}

/**
 * 用**单元端位移**算一段变形曲线的端点与 Hermite 切线。
 *
 * 这是"有释放时变形图"的唯一几何来源：
 *  - 端点 = 未变形端点 + `scale · 全局端平动`（释放端用回代值，不是节点值）；
 *  - 切线 = `hermiteTangents(..., 全局端转角, ...)`，杆轴仍取**未变形**端点；
 *  - 两个相邻单元在同一点**各自**取自己的端转角，所以铰接处两侧切线不同、
 *    出现折角——这是物理正确的，不要为了"看起来光滑"强行平均。
 *
 * @param {unknown} from 未变形 i 端坐标
 * @param {unknown} to 未变形 j 端坐标
 * @param {unknown} tuple 局部 12 元组
 * @param {number} scale 变形放大倍数
 * @param {(message: string) => void} [warn]
 * @param {number} [start] 元组在 `tuple` 里的起点
 * @returns {{p0:number[], p1:number[], m0:number[], m1:number} | undefined}
 */
export function elementEndCurve(from, to, tuple, scale, warn = () => {}, start = 0) {
  const axes = frameAxes(from, to)
  if (axes === undefined) {
    warn(t('struct.auto.72971b5ee6'))
    return undefined
  }
  const state = globalEndState(tuple, axes, start)
  if (state === undefined) {
    warn(t('struct.auto.72971b5ee6'))
    return undefined
  }
  const factor = Number.isFinite(scale) ? scale : 0
  const p0 = [
    from[0] + state.translation[0][0] * factor,
    from[1] + state.translation[0][1] * factor,
    from[2] + state.translation[0][2] * factor,
  ]
  const p1 = [
    to[0] + state.translation[1][0] * factor,
    to[1] + state.translation[1][1] * factor,
    to[2] + state.translation[1][2] * factor,
  ]
  const tangents = hermiteTangents(p0, p1, state.rotation[0], state.rotation[1], factor, {
    from,
    to,
  })
  if (tangents === undefined) return undefined
  return { p0, p1, m0: tangents.m0, m1: tangents.m1 }
}

/**
 * 结点转角（只有 6 自由度模型才有；否则按 0 处理，不能读相邻结点的分量）。
 *
 * @param {{ id?: unknown }} node
 * @param {unknown} displacements
 * @param {number} dofs
 * @returns {[number, number, number]}
 */
export function rotationAt(node, displacements, dofs) {
  const zero = [0, 0, 0]
  const nodeIndex = nodeOrderIndex(node)
  if (nodeIndex < 0) return zero
  if (!Array.isArray(displacements) || !Number.isInteger(dofs) || dofs < 6) return zero
  const offset = nodeIndex * dofs
  if (offset + 6 > displacements.length) return zero
  const values = [
    displacements[offset + 3],
    displacements[offset + 4],
    displacements[offset + 5],
  ]
  return values.every((value) => typeof value === 'number' && Number.isFinite(value))
    ? [values[0], values[1], values[2]]
    : zero
}

/**
 * 悬链线索真实索形的**显示坐标**（纯几何，无 three / DOM）。
 *
 * `sampled` 是内核 `sampleCatenaryPoints` 返回的全局、未放大、变形后的点
 * （含两端）。参考弦是 `from → to`（未变形两端坐标）；显示规则为
 * `p_display = chord + scale·(sampled − chord)`，因此：
 *  - `scale = 0` 显示参考直线；
 *  - `scale = 1` 显示内核真实悬链线索形；
 *  - 两端点与 `displacedPoint` 的放大位移一致；
 *  - 节点转角不参与（悬链线索没有假弯曲）。
 *
 * 坏数据返回空数组，让调用方回退到两端位移直线；不抛异常、不伪造垂度。
 */
export function catenaryCurvePoints(from, to, sampled, scale) {
  if (!isVec3(from) || !isVec3(to)) return []
  if (!Array.isArray(sampled) || sampled.length < 2) return []
  if (!sampled.every((point) => isVec3(point))) return []
  const factor = Number.isFinite(scale) ? scale : 0
  const points = []
  for (let index = 0; index < sampled.length; index += 1) {
    const t = index / (sampled.length - 1)
    const chord = [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t,
    ]
    const point = sampled[index]
    points.push([
      chord[0] + factor * (point[0] - chord[0]),
      chord[1] + factor * (point[1] - chord[1]),
      chord[2] + factor * (point[2] - chord[2]),
    ])
  }
  return points
}
