import type {
  U2fBatchResult,
  U2fDof,
  U2fEntry,
  U2fFaceLoadInput,
  U2fFaceResult,
  U2fFaceStats,
  U2fPoint3,
} from './types.ts'

/**
 * U2F 导荷纯计算实现（零运行时依赖、零外部类型依赖）。
 *
 * 误差码约定：
 * - `u2f-invalid-input`：调用参数结构/数值非法（点集长度、非有限坐标、零/非有限方向、
 *   非有限 q、dofs 非 3/6、cornerTargets 长度或元素非法、数值溢出）。
 * - `u2f-degenerate-face`：非正/退化面积、重合顶点、共线退化或自交（蝴蝶结）四边形。
 * - `u2f-no-anchor`：整面没有任何承载角点（cornerTargets 全为 null），无法传力。
 * - `u2f-moment-on-3dof`：目标只有 3 个平动自由度，但孤儿移轴产生了不可忽略的力偶。
 */
const CODE_INVALID_INPUT = 'u2f-invalid-input'
const CODE_DEGENERATE_FACE = 'u2f-degenerate-face'
const CODE_NO_ANCHOR = 'u2f-no-anchor'
const CODE_MOMENT_ON_3DOF = 'u2f-moment-on-3dof'

const DOFS: readonly U2fDof[] = [0, 1, 2, 3, 4, 5]

/** 单节点 6 自由度累加器；固定长度元组使 U2fDof 下标访问在 noUncheckedIndexedAccess 下仍是 number。 */
type DofAccumulator = [number, number, number, number, number, number]
type QuadTuple = [number, number, number, number]

type Points3 = readonly [U2fPoint3, U2fPoint3, U2fPoint3]
type Points4 = readonly [U2fPoint3, U2fPoint3, U2fPoint3, U2fPoint3]
type FacePoints = Points3 | Points4

interface CornerShare {
  readonly point: U2fPoint3
  readonly target: number | null
  readonly weight: number
}

interface Anchor {
  readonly index: number
  readonly node: number
}

function fail(code: string, message: string): U2fFaceResult {
  return { ok: false, code, message }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isPoint3(v: unknown): v is U2fPoint3 {
  if (!Array.isArray(v) || v.length !== 3) return false
  const [x, y, z] = v
  return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z)
}

function parsePoints(value: unknown): FacePoints | null {
  if (!Array.isArray(value)) return null
  if (value.length !== 3 && value.length !== 4) return null
  const p0: unknown = value[0]
  const p1: unknown = value[1]
  const p2: unknown = value[2]
  if (!isPoint3(p0) || !isPoint3(p1) || !isPoint3(p2)) return null
  if (value.length === 3) return [p0, p1, p2]
  const p3: unknown = value[3]
  if (!isPoint3(p3)) return null
  return [p0, p1, p2, p3]
}

function parseTargets(value: unknown, expectedLength: number): (number | null)[] | null {
  if (!Array.isArray(value) || value.length !== expectedLength) return null
  const out: (number | null)[] = []
  for (const item of value) {
    if (item === null) {
      out.push(null)
    } else if (isFiniteNumber(item)) {
      // node 是纯库视角下的不透明 key（派生层传 IR node id），只要求是有限数，支持负数/非连续编号。
      out.push(item)
    } else {
      return null
    }
  }
  return out
}

function sub3(a: U2fPoint3, b: U2fPoint3): U2fPoint3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross3(a: U2fPoint3, b: U2fPoint3): U2fPoint3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function norm3(a: U2fPoint3): number {
  // Math.hypot 内部做指数缩放，避免超大坐标平方溢出或极小坐标下溢为 0。
  return Math.hypot(a[0], a[1], a[2])
}

/** 空间三角形面积 A = 0.5·|(p1-p0)×(p2-p0)|（三维欧式模长，非投影面积）。 */
function triArea(a: U2fPoint3, b: U2fPoint3, c: U2fPoint3): number {
  return 0.5 * norm3(cross3(sub3(b, a), sub3(c, a)))
}

/**
 * 三维线段 ab 与线段 cd 的最短距离（Ericson 最近点参数法，处理平行与端点截断）。
 * 用于判定非相邻边是否相交/接触（自交蝴蝶结四边形）。
 */
function segmentDistance(a: U2fPoint3, b: U2fPoint3, c: U2fPoint3, d: U2fPoint3): number {
  const u = sub3(b, a)
  const v = sub3(d, c)
  const w = sub3(a, c)
  const uu = dotProduct(u, u)
  const vv = dotProduct(v, v)
  const uv = dotProduct(u, v)
  const uw = dotProduct(u, w)
  const vw = dotProduct(v, w)
  const denom = uu * vv - uv * uv

  let s = 0
  let t = 0
  if (uu <= 0 && vv <= 0) {
    s = 0
    t = 0
  } else if (uu <= 0) {
    s = 0
    t = Math.max(0, Math.min(1, vw / vv))
  } else if (vv <= 0) {
    t = 0
    s = Math.max(0, Math.min(1, -uw / uu))
  } else {
    s = denom > 0 ? Math.max(0, Math.min(1, (uv * vw - uw * vv) / denom)) : 0
    t = (uv * s + vw) / vv
    if (t < 0) {
      t = 0
      s = Math.max(0, Math.min(1, -uw / uu))
    } else if (t > 1) {
      t = 1
      s = Math.max(0, Math.min(1, (uv - uw) / uu))
    }
  }

  const pOnAb: U2fPoint3 = [a[0] + s * u[0], a[1] + s * u[1], a[2] + s * u[2]]
  const pOnCd: U2fPoint3 = [c[0] + t * v[0], c[1] + t * v[1], c[2] + t * v[2]]
  return norm3(sub3(pOnAb, pOnCd))
}

function dotProduct(a: U2fPoint3, b: U2fPoint3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * 计算面积权重 w（单位 m²，尚未乘 q）与面积 area = Σ w_i。
 *
 * 力学原理（双对角线三角剖分平均，严格遵守守恒律）：
 * 1) 对任一三角形 T_k，常值面压力在线性形函数下积分 ∫_{T_k} N_i dA = A_k/3，
 *    故把 A_k/3 分给该三角形 3 个顶点时，单三角形满足：
 *      Σ_{i∈T_k} (A_k/3) = A_k            （面积/合力精确守恒）
 *      Σ_{i∈T_k} (A_k/3)·r_i = A_k·r_ck  （一阶矩/形心精确守恒，r_ck 为该三角形形心）
 * 2) 四边形同时计算两条对角线的剖分权重 w^(02)（三角形 012 与 023）与 w^(13)（三角形 013 与 123），
 *    取算术平均 w_i = (w^(02)_i + w^(13)_i)/2：
 *    - 线性叠加使面积与一阶矩同时守恒：
 *        Σ w_i = (A^(02) + A^(13))/2 = area；
 *        Σ w_i·r_i = 0.5·(Σ_k A_k^(02)·r_ck^(02) + Σ_k A_k^(13)·r_ck^(13))。
 *      对平面四边形两种剖分覆盖同一平面区域，形心加总都等于精确区域积分 ∫_Q r dA，
 *      因此平面任意凸四边形（不限平行四边形）对任意参考点力矩都严格等于精确区域形心力矩。
 *    - 平行四边形（正方形、矩形、菱形）两条对角线各自平分面积，得
 *      w^(02) = [A/3, A/6, A/3, A/6]、w^(13) = [A/6, A/3, A/6, A/3]，平均恰为 [A/4, A/4, A/4, A/4]。
 *    - 全部 A_k ≥ 0 ⇒ w_i ≥ 0（不会出现负权重/反向力）；且对顶点循环移位完全对称，不偏向某条对角线。
 */
function computeWeightsAndArea(
  points: FacePoints,
  scaleLen: number,
): { readonly weights: number[]; readonly area: number; readonly nonConvex: boolean } | U2fFaceResult {
  // 面积量纲为 m²，交叉积量级为 L²；取 1e-14·L² 作为面整体非正/近共线退化阈值
  // （浮点面积舍入底噪约为机器精度 2.2e-16·L² 量级），不误伤正常狭长但非退化的面。
  const areaTol = 1e-14 * scaleLen * scaleLen

  if (points.length === 3) {
    const [p0, p1, p2] = points
    const area = triArea(p0, p1, p2)
    if (!Number.isFinite(area)) {
      return fail(CODE_INVALID_INPUT, '三角形面积计算溢出为非有限数')
    }
    if (!(area > areaTol)) {
      return fail(CODE_DEGENERATE_FACE, `三角形退化或面积非正（area=${String(area)} m²）`)
    }
    const w = area / 3
    return { weights: [w, w, w], area, nonConvex: false }
  }

  const [p0, p1, p2, p3] = points

  // 对角线 0-2 的两个三角形：012、023；对角线 1-3 的两个三角形：013、123。
  // 面积取三维叉积模长一半（绝对面积 A_k ≥ 0），因此对顶点排列顺序天然稳健。
  const a012 = triArea(p0, p1, p2)
  const a023 = triArea(p0, p2, p3)
  const a013 = triArea(p0, p1, p3)
  const a123 = triArea(p1, p2, p3)
  if (!Number.isFinite(a012) || !Number.isFinite(a023) || !Number.isFinite(a013) || !Number.isFinite(a123)) {
    return fail(CODE_INVALID_INPUT, '四边形分片面积计算溢出为非有限数')
  }

  // 每个三角形按原始 A_k/3 分给其三个顶点再在同一份剖分内累加：
  // 剖分 02 中顶点 0、2 是公共对角线端点（各得两份），顶点 1、3 各得所属三角形一份；
  // 剖分 13 中顶点 1、3 是公共对角线端点（各得两份），顶点 0、2 各得所属三角形一份。
  const u1 = a012 / 3
  const u2 = a023 / 3
  const w02: QuadTuple = [u1 + u2, u1, u1 + u2, u2]

  const v1 = a013 / 3
  const v2 = a123 / 3
  const w13: QuadTuple = [v1, v1 + v2, v2, v1 + v2]

  // 两份权重按数值直接算术平均（不各自按面积归一化，保持原始面积测度线性叠加）。
  const weights: QuadTuple = [
    (w02[0] + w13[0]) / 2,
    (w02[1] + w13[1]) / 2,
    (w02[2] + w13[2]) / 2,
    (w02[3] + w13[3]) / 2,
  ]
  const area = weights[0] + weights[1] + weights[2] + weights[3]
  if (!Number.isFinite(area)) {
    return fail(CODE_INVALID_INPUT, '四边形面积权重之和溢出为非有限数')
  }
  if (!(area > areaTol)) {
    return fail(CODE_DEGENERATE_FACE, `四边形面积退化或非正（area=${String(area)} m²）`)
  }

  // 非凸检测：投影到对角线叉积方向的主平面，检查 4 个连续转角的有向面积符号是否一致。
  // 自交四边形已在入口用非相邻边相交测试拒绝，因此此处符号混杂对应简单凹四边形。
  // 注：双对角线平均权重恒非负，凹四边形仍给出守恒的面积权重，仅以 nonConvexWarning 提示调用方。
  const diagCross = cross3(sub3(p2, p0), sub3(p3, p1))
  const ax = Math.abs(diagCross[0])
  const ay = Math.abs(diagCross[1])
  const az = Math.abs(diagCross[2])
  const proj = (p: U2fPoint3): readonly [number, number] =>
    ax >= ay && ax >= az ? [p[1], p[2]] : ay >= az ? [p[0], p[2]] : [p[0], p[1]]
  const q0 = proj(p0)
  const q1 = proj(p1)
  const q2 = proj(p2)
  const q3 = proj(p3)
  const cross2 = (a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number =>
    (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
  const turns = [cross2(q0, q1, q2), cross2(q1, q2, q3), cross2(q2, q3, q0), cross2(q3, q0, q1)]
  const turnTol = 0.5 * areaTol
  const nonConvex = turns.some((t) => t > turnTol) && turns.some((t) => t < -turnTol)

  return { weights, area, nonConvex }
}

function getAccumulator(map: Map<number, DofAccumulator>, node: number): DofAccumulator {
  const existing = map.get(node)
  if (existing !== undefined) return existing
  const created: DofAccumulator = [0, 0, 0, 0, 0, 0]
  map.set(node, created)
  return created
}

function entriesFromAccumulator(map: Map<number, DofAccumulator>, dofs: number): U2fEntry[] {
  const entries: U2fEntry[] = []
  for (const [node, acc] of map) {
    for (const dof of DOFS) {
      if (dof >= dofs) continue
      const value = acc[dof]
      // value !== 0 同时剔除 +0 与 -0（-0 !== 0 为 false），杜绝输出 0/-0 分量。
      if (value !== 0 && Number.isFinite(value)) {
        entries.push({ node, dof, value })
      }
    }
  }
  // 确定顺序：node 数值升序，再按 dof 升序（不能用字符串排序，否则 10 会排在 2 前面）。
  entries.sort((a, b) => (a.node - b.node) || (a.dof - b.dof))
  return entries
}

function sumTranslational(entries: readonly U2fEntry[]): U2fPoint3 {
  let fx = 0
  let fy = 0
  let fz = 0
  for (const e of entries) {
    if (e.dof === 0) fx += e.value
    else if (e.dof === 1) fy += e.value
    else if (e.dof === 2) fz += e.value
  }
  return [fx, fy, fz]
}

function forceMagScale(f: U2fPoint3, leverArm: number): number {
  // |f|·d 的量纲为 N·m，作为该孤儿力移轴力偶的物理尺度。
  return norm3(f) * leverArm
}

function computeFaceLoadImpl(input: U2fFaceLoadInput): U2fFaceResult {
  if (typeof input !== 'object' || input === null) {
    return fail(CODE_INVALID_INPUT, '输入必须是 U2fFaceLoadInput 对象')
  }
  if (!isFiniteNumber(input.memberId)) {
    return fail(CODE_INVALID_INPUT, 'memberId 必须是有限数')
  }

  const points = parsePoints(input.points)
  if (points === null) {
    return fail(CODE_INVALID_INPUT, 'points 必须是长度为 3 或 4、且坐标全为有限数的数组')
  }

  if (!isFiniteNumber(input.q)) {
    return fail(CODE_INVALID_INPUT, `q 必须是有限数（实际 ${String(input.q)}）`)
  }

  if (!isPoint3(input.direction)) {
    return fail(CODE_INVALID_INPUT, 'direction 必须是含 3 个有限数的向量')
  }
  const dirLen = norm3(input.direction)
  if (!(dirLen > 0) || !Number.isFinite(dirLen)) {
    return fail(CODE_INVALID_INPUT, 'direction 不能是零向量或长度非有限')
  }
  // 纯库统一归一化为单位向量 unit(direction)：方向承担力的方向，q 承担大小缩放。
  const dir: U2fPoint3 = [
    input.direction[0] / dirLen,
    input.direction[1] / dirLen,
    input.direction[2] / dirLen,
  ]

  const dofsRaw: unknown = input.dofs
  const dofs = dofsRaw === undefined ? 6 : dofsRaw
  if (dofs !== 3 && dofs !== 6) {
    return fail(CODE_INVALID_INPUT, `dofs 只能是 3 或 6（实际 ${String(dofsRaw)}）`)
  }

  const targets = parseTargets(input.cornerTargets, points.length)
  if (targets === null) {
    return fail(CODE_INVALID_INPUT, 'cornerTargets 长度必须等于 points.length，且元素只能是有限节点号或 null')
  }

  // 尺度与重合顶点检查：重复/近重合角点会让分片面积或移距失去意义。
  const nPts = points.length
  let scaleLen = 0
  for (let i = 0; i < nPts; i++) {
    const pi = points[i]
    if (pi === undefined) return fail(CODE_INVALID_INPUT, '角点坐标缺失')
    for (let j = i + 1; j < nPts; j++) {
      const pj = points[j]
      if (pj === undefined) return fail(CODE_INVALID_INPUT, '角点坐标缺失')
      const d = norm3(sub3(pi, pj))
      if (!Number.isFinite(d)) {
        return fail(CODE_INVALID_INPUT, '角点间距溢出为非有限数')
      }
      if (d > scaleLen) scaleLen = d
    }
  }
  if (!(scaleLen > 0)) {
    return fail(CODE_DEGENERATE_FACE, '所有角点重合，面退化')
  }

  const vertexMinTol = 1e-12 * scaleLen
  for (let i = 0; i < nPts; i++) {
    const pi = points[i]
    if (pi === undefined) continue
    for (let j = i + 1; j < nPts; j++) {
      const pj = points[j]
      if (pj === undefined) continue
      if (norm3(sub3(pi, pj)) < vertexMinTol) {
        return fail(CODE_DEGENERATE_FACE, `第 ${String(i)} 与第 ${String(j)} 号角点重合或距离过近，面退化`)
      }
    }
  }

  // 四边形自交（蝴蝶结）检查：非相邻边 (0,1)×(2,3) 或 (1,2)×(3,0) 在三维相交/接触即拒绝。
  // 注意凹四边形（简单多边形，非相邻边不相交）不在此拒绝，交由 nonConvexWarning 标注。
  if (points.length === 4) {
    const [p0, p1, p2, p3] = points
    const edgeTol = 1e-9 * scaleLen
    const dOpposite1 = segmentDistance(p0, p1, p2, p3)
    const dOpposite2 = segmentDistance(p1, p2, p3, p0)
    if (!Number.isFinite(dOpposite1) || !Number.isFinite(dOpposite2)) {
      return fail(CODE_INVALID_INPUT, '四边形边距离计算溢出为非有限数')
    }
    if (dOpposite1 < edgeTol || dOpposite2 < edgeTol) {
      return fail(CODE_DEGENERATE_FACE, '四边形非相邻边相交（自交蝴蝶结面），不属于简单非退化面')
    }
  }

  // 先收齐承载锚点：全孤儿（没有任何承载角点）直接报 u2f-no-anchor，绝不把力丢给悬空节点。
  const anchors: Anchor[] = []
  for (const [i, target] of targets.entries()) {
    if (target !== null) anchors.push({ index: i, node: target })
  }
  if (anchors.length === 0) {
    return fail(CODE_NO_ANCHOR, `面 ${String(input.memberId)} 的全部角点均为孤儿（cornerTargets 全为 null），无承载锚点`)
  }

  const weightResult = computeWeightsAndArea(points, scaleLen)
  if ('ok' in weightResult) return weightResult
  const { weights, area, nonConvex } = weightResult

  const items: CornerShare[] = points.map((point, i) => ({
    point,
    target: targets[i] ?? null,
    weight: weights[i] ?? 0,
  }))

  const nodeAcc = new Map<number, DofAccumulator>()
  let orphanCornerCount = 0
  let maxShiftDistance = 0

  for (const item of items) {
    // 面积权重 w_i 的单位是 m²，乘 q（N/m²）得力权重（N），再乘单位方向得节点力向量 f_i（N）。
    const forceScale = item.weight * input.q
    const f: U2fPoint3 = [forceScale * dir[0], forceScale * dir[1], forceScale * dir[2]]
    if (!Number.isFinite(f[0]) || !Number.isFinite(f[1]) || !Number.isFinite(f[2])) {
      return fail(CODE_INVALID_INPUT, '角点等效节点力溢出为非有限数（请检查 q 与坐标量级）')
    }

    if (item.target !== null) {
      // 承载角点：目标节点就在该角点处，力直接作用于该节点；
      // 该力关于参考点的矩由 r_node×F_node 自动体现，无需附加移轴力偶。
      const acc = getAccumulator(nodeAcc, item.target)
      acc[0] += f[0]
      acc[1] += f[1]
      acc[2] += f[2]
      continue
    }

    // 孤儿角点：找同面最近的承载角点 j（cornerTargets[j] !== null）。
    // 距离用三维欧氏距离 Math.hypot，严格按 < 更新、遍历索引升序，距离并列时保留索引小者 j。
    let bestAnchor: Anchor | null = null
    let bestDist = Number.POSITIVE_INFINITY
    for (const anchor of anchors) {
      const pj = points[anchor.index]
      if (pj === undefined) continue
      const dist = norm3(sub3(item.point, pj))
      if (bestAnchor === null || dist < bestDist) {
        bestAnchor = anchor
        bestDist = dist
      }
    }
    if (bestAnchor === null) {
      return fail(CODE_NO_ANCHOR, `角点孤儿找不到承载锚点（面 ${String(input.memberId)}）`)
    }

    const pj = points[bestAnchor.index]
    if (pj === undefined) {
      return fail(CODE_NO_ANCHOR, '承载锚点坐标缺失')
    }

    // 移轴力学恒等式（对任意参考点 O 总力矩严格守恒的原因）：
    // 把作用于 p_i 的力 f 搬到承载节点所在的角点 p_j，需附加自由力偶 m = (p_i - p_j) × f。
    // 关于任意点 O 的总矩变为 (p_j - O)×f + (p_i - p_j)×f = (p_i - O)×f，
    // 交叉积对向量加法的线性使参考点 O 完全抵消，因此任意参考点下力矩都严格守恒。
    // 直接算 (p_i - p_j)×f 而不算 p_i×f - p_j×f，可避免大坐标相减时的灾难性抵消。
    const rShift: U2fPoint3 = [item.point[0] - pj[0], item.point[1] - pj[1], item.point[2] - pj[2]]
    const m = cross3(rShift, f)
    const mNorm = norm3(m)
    if (!Number.isFinite(mNorm)) {
      return fail(CODE_INVALID_INPUT, '孤儿移轴力偶计算溢出为非有限数')
    }

    if (dofs === 3) {
      // 与力矩量纲（N·m）一致的「绝对 + 相对」容差：
      // - 相对项 1e-9·|f|·d（对应 ADR 的 1e-9×力尺度）：允许零力偶或严格平行移轴时的浮点残差（~1e-16·|f|·d）；
      // - 绝对下限 1e-9 N·m：避免极小力/极短移距时阈值下溢为 0，同时远小于工程力偶（N·m 级），不会吞掉真实力偶。
      const momentTol = Math.max(1e-9, 1e-9 * forceMagScale(f, bestDist))
      if (mNorm > momentTol) {
        return fail(
          CODE_MOMENT_ON_3DOF,
          `面 ${String(input.memberId)} 的孤儿角点移轴产生非零力偶 |m|=${String(mNorm)} N·m，目标模型 dofs=3 无法承受力矩`,
        )
      }
    }

    const acc = getAccumulator(nodeAcc, bestAnchor.node)
    acc[0] += f[0]
    acc[1] += f[1]
    acc[2] += f[2]
    if (dofs === 6) {
      // 约定 dof 3,4,5 依次对应绕全局 X/Y/Z 的力矩分量 Mx, My, Mz。
      acc[3] += m[0]
      acc[4] += m[1]
      acc[5] += m[2]
    }

    orphanCornerCount += 1
    if (bestDist > maxShiftDistance) maxShiftDistance = bestDist
  }

  const entries = entriesFromAccumulator(nodeAcc, dofs)
  const totalForce = sumTranslational(entries)
  const baseStats = {
    area,
    totalForce,
    orphanCornerCount,
    condensedEntries: entries.length,
    maxShiftDistance,
  }
  // exactOptionalPropertyTypes 下可选字段不能显式赋 undefined，故仅在非凸警示时带上该字段。
  const stats: U2fFaceStats = nonConvex ? { ...baseStats, nonConvexWarning: true } : baseStats

  return { ok: true, entries, stats }
}

export function computeU2fFaceLoad(input: U2fFaceLoadInput): U2fFaceResult {
  try {
    return computeFaceLoadImpl(input)
  } catch (error) {
    // 防御性兜底：即便调用方传入带恶意 getter/Proxy 的对象导致内部属性读取抛错，
    // 纯库契约仍保证返回结构化 ok:false，绝不向调用方抛原生异常。
    const detail = error instanceof Error ? error.message : String(error)
    return fail(CODE_INVALID_INPUT, `U2F 面导荷输入异常：${detail}`)
  }
}

function memberIdOf(face: unknown): number {
  if (typeof face === 'object' && face !== null && 'memberId' in face) {
    const m = face.memberId
    if (isFiniteNumber(m)) return m
  }
  return -1
}

export function computeU2fBatchLoad(faces: readonly U2fFaceLoadInput[]): U2fBatchResult {
  const entriesAcc = new Map<number, DofAccumulator>()
  const errors: { memberId: number; code: string; message: string }[] = []

  let okCount = 0
  let errorCount = 0
  let areaSum = 0
  let orphanFaceCount = 0
  let orphanCornerCount = 0
  let maxShiftDistance = 0

  if (!Array.isArray(faces)) {
    return {
      entries: [],
      summary: {
        faceCount: 0,
        okCount: 0,
        errorCount: 1,
        areaSum: 0,
        forceSum: [0, 0, 0],
        orphanFaceCount: 0,
        orphanCornerCount: 0,
        maxShiftDistance: 0,
      },
      errors: [{ memberId: -1, code: CODE_INVALID_INPUT, message: 'faces 必须是数组' }],
    }
  }

  for (const face of faces) {
    let result: U2fFaceResult
    try {
      result = computeU2fFaceLoad(face)
    } catch (error) {
      // computeU2fFaceLoad 自身已保证不抛异常；此处兜底确保批量入口任何情况下继续处理后续面。
      const detail = error instanceof Error ? error.message : String(error)
      result = fail(CODE_INVALID_INPUT, `批量处理面时捕获异常：${detail}`)
    }

    if (result.ok) {
      okCount += 1
      areaSum += result.stats.area
      for (const entry of result.entries) {
        const acc = getAccumulator(entriesAcc, entry.node)
        acc[entry.dof] += entry.value
      }
      if (result.stats.orphanCornerCount > 0) {
        orphanFaceCount += 1
        orphanCornerCount += result.stats.orphanCornerCount
      }
      if (result.stats.maxShiftDistance > maxShiftDistance) {
        maxShiftDistance = result.stats.maxShiftDistance
      }
    } else {
      // 失败面不并入 entries、不贡献 area/orphan 统计，只按输入顺序记入 errors。
      errorCount += 1
      errors.push({
        memberId: memberIdOf(face),
        code: result.code,
        message: result.message,
      })
    }
  }

  // 批量模型不强制所有面 dofs 相同：汇总所有成功面合并后的非零有限分量（dof 0..5），统一排序。
  const entries = entriesFromAccumulator(entriesAcc, 6)
  const forceSum = sumTranslational(entries)

  return {
    entries,
    summary: {
      faceCount: faces.length,
      okCount,
      errorCount,
      areaSum,
      forceSum,
      orphanFaceCount,
      orphanCornerCount,
      maxShiftDistance,
    },
    errors,
  }
}
