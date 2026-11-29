/**
 * NURBS 曲线**纯函数层**（阶段 B）：节点生成、de Boor 采样、长度与权重解析。
 *
 * 分工：
 *  - 文档层（`bio-geo`）保存极点引用 + 权 + 节点/重数，是唯一事实来源；
 *  - 这里只做**显示/近似**：把文档对象解析成极坐标后采样折线，供绘制、包围盒
 *    与面板长度使用；精确长度/投影/求交仍走内核 `/api/geo/curve`；
 *  - 不 import three、不碰 DOM、不发请求，Node 测试可直接断言数值。
 *
 * 节点口径与内核 `Geom_BSplineCurve` 一致：非周期
 * `sum(multiplicities) === poles + degree + 1`。本文件只支持**开放
 * clamped** 曲线的采样；周期曲线保留文档对象（可保存/可编辑权重），但显示
 * 暂不采样——OCCT 的周期节点是压缩表示，客户端要正确展开需要另一套算法，
 * 阶段 B 不为了“看起来能画”而猜一条错误曲线。
 *
 * 数值对齐：de Boor 与有理除法是 B 样条定义本身，1/4 圆弧反例（二次、权重
 * `[1, √2/2, 1]`）的采样点必须落在单位圆上、折线长度趋近 π/2。
 */

/** 控制点曲线 UI 允许的最大次数：高于三次的自由曲线在 CAD 里不常见，且与内核 1..25 留有空间。 */
export const NURBS_UI_MAX_DEGREE = 3

/** 新建 NURBS 曲线的默认次数（极点 ≥3 时）。 */
export const NURBS_DEFAULT_DEGREE = 2

/** 缺省采样段数：与圆/椭圆同一档，绘制/拾取够用，长度误差 < 1e-3 m。 */
export const NURBS_DEFAULT_SEGMENTS = 64

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 三次多项式？不，一次简单插值；alpha 已由调用方夹在 [0,1] 附近。 */
function lerp(a, b, alpha) {
  return a + (b - a) * alpha
}

/**
 * clamped uniform 节点：degree p、poles n。
 *
 * 不同节点值取 0..n-p（共 n-p+1 个），首尾重数 p+1、中间 1；此时
 * `sum(mults) = n + p + 1`，首末节点重数让曲线经过首末极点。这是 Rhino
 * “控制点曲线”与 OCCT `Geom_BSplineCurve` 共同接受的缺省节点。
 *
 * @param {number} degree
 * @param {number} poleCount
 * @returns {{knots:number[], multiplicities:number[]}|null} 参数非法时 null（不抛异常）
 */
export function clampedUniformKnots(degree, poleCount) {
  if (!Number.isInteger(degree) || degree < 1) return null
  if (!Number.isInteger(poleCount) || poleCount < degree + 1) return null
  const distinct = poleCount - degree
  if (distinct < 1) return null
  const knots = []
  for (let index = 0; index <= distinct; index += 1) knots.push(index)
  const last = knots.length - 1
  const multiplicities = knots.map((_knot, index) =>
    index === 0 || index === last ? degree + 1 : 1,
  )
  return { knots, multiplicities }
}

/**
 * 次数上限：`1..min(3, poles-1)`。极点为 2 时只能一次；更低/非整数返回 null。
 *
 * @param {number} poleCount
 * @returns {number} 上限；poles < 2 时 0（没有合法次数）
 */
export function nurbsDegreeLimit(poleCount) {
  if (!Number.isInteger(poleCount) || poleCount < 2) return 0
  return Math.min(NURBS_UI_MAX_DEGREE, poleCount - 1)
}

/**
 * 节点 + 重数 → 完整节点向量。
 *
 * de Boor 直接用展开后的数组；节点严格升序、重数为正整数由调用方先校验，
 * 这里遇到畸形输入返回 null（面板/视口不能因为一份坏文档抛异常）。
 *
 * @param {unknown} knots
 * @param {unknown} multiplicities
 * @returns {number[]|null}
 */
export function expandKnotVector(knots, multiplicities) {
  if (!Array.isArray(knots) || !Array.isArray(multiplicities)) return null
  if (knots.length < 2 || knots.length !== multiplicities.length) return null
  const vector = []
  for (let index = 0; index < knots.length; index += 1) {
    const knot = knots[index]
    const multiplicity = multiplicities[index]
    if (!isFiniteNumber(knot)) return null
    if (!Number.isInteger(multiplicity) || multiplicity < 1) return null
    if (index > 0 && !(knot > knots[index - 1])) return null
    for (let repeat = 0; repeat < multiplicity; repeat += 1) vector.push(knot)
  }
  return vector
}

/** 权重数组：缺省（非有理）或形状不合法时返回 undefined，不伪造 1。 */
export function nurbsWeightsOf(object, poleCount) {
  if (!isRecord(object) || !Array.isArray(object.weights)) return undefined
  const count = Number.isInteger(poleCount) ? poleCount : object.weights.length
  if (object.weights.length !== count || count === 0) return undefined
  for (const weight of object.weights) {
    if (!isFiniteNumber(weight) || !(weight > 0)) return undefined
  }
  return [...object.weights]
}

/**
 * 曲线是否是“有理”的（文档里有合法 weights）。
 *
 * 全 1 权重在 OCCT 里会退化成非有理，但文档是否带 weights 仍决定面板文案与
 * 权重编辑的初始值；精确 `IsRational()` 以内核读回为准。
 */
export function isRationalNurbs(object, poleCount) {
  return nurbsWeightsOf(object, poleCount) !== undefined
}

function findSpan(poleCount, degree, parameter, vector) {
  const lastPole = poleCount - 1
  if (parameter >= vector[poleCount]) return lastPole
  if (parameter <= vector[degree]) return degree
  let low = degree
  let high = poleCount
  let middle = Math.floor((low + high) / 2)
  // 标准二分：找到 U[middle] <= u < U[middle+1]；最多 log2(n) 次，n 是极点数。
  while (parameter < vector[middle] || parameter >= vector[middle + 1]) {
    if (parameter < vector[middle]) high = middle
    else low = middle
    middle = Math.floor((low + high) / 2)
  }
  return middle
}

/**
 * 单点求值（de Boor）：非周期、开放 clamped。
 *
 * 参数 u 落在节点域 `[U[degree], U[poles]]` 外时夹到端点（与绘制曲线的端点
 * 语义一致），不返回 null 制造“曲线缺一截”的假象。周期曲线或节点/极点不
 * 匹配时返回 null：宁可这段不画，也不画一条错误的曲线。
 *
 * @param {{degree:number, poles:number[][], weights?:number[], knots:number[],
 *   multiplicities:number[], periodic?:boolean}} definition
 * @param {number} parameter
 * @returns {number[]|null}
 */
export function evaluateNurbsPoint(definition, parameter) {
  if (!isRecord(definition)) return null
  if (definition.periodic === true) return null
  const { degree, poles } = definition
  if (!Number.isInteger(degree) || degree < 1) return null
  if (!Array.isArray(poles) || poles.length < degree + 1) return null
  const poleCount = poles.length
  for (const pole of poles) {
    if (!Array.isArray(pole) || pole.length < 3) return null
    if (!pole.slice(0, 3).every(isFiniteNumber)) return null
  }
  const vector = expandKnotVector(definition.knots, definition.multiplicities)
  if (vector === null) return null
  // sum(mults) = poles + degree + 1 是开放 clamped 的必要条件；差一个都算坏文档。
  if (vector.length !== poleCount + degree + 1) return null
  const weights = definition.weights
  let rational = false
  if (weights !== undefined) {
    if (!Array.isArray(weights) || weights.length !== poleCount) return null
    if (!weights.every((weight) => isFiniteNumber(weight) && weight > 0)) return null
    rational = true
  }
  const start = vector[degree]
  const end = vector[poleCount]
  if (!(end > start)) return null
  const u = isFiniteNumber(parameter) ? Math.min(end, Math.max(start, parameter)) : start
  const span = findSpan(poleCount, degree, u, vector)
  if (!Number.isInteger(span) || span < degree || span >= poleCount) return null

  const points = []
  for (let index = 0; index <= degree; index += 1) {
    const pole = poles[span - degree + index]
    if (pole === undefined) return null
    if (rational === true) {
      const weight = weights[span - degree + index]
      if (weight === undefined) return null
      points.push([pole[0] * weight, pole[1] * weight, pole[2] * weight, weight])
    } else {
      points.push([pole[0], pole[1], pole[2]])
    }
  }

  for (let round = 1; round <= degree; round += 1) {
    for (let index = degree; index >= round; index -= 1) {
      const left = vector[span - degree + index]
      const right = vector[span + 1 + index - round]
      if (left === undefined || right === undefined) return null
      const denominator = right - left
      // 重数导致的零长区间：alpha 取 0，等价于保留左侧点（标准 de Boor 的约定）。
      const alpha = denominator > 0 ? (u - left) / denominator : 0
      const previous = points[index - 1]
      const current = points[index]
      if (previous === undefined || current === undefined) return null
      const next = []
      for (let coordinate = 0; coordinate < current.length; coordinate += 1) {
        next.push(lerp(previous[coordinate], current[coordinate], alpha))
      }
      points[index] = next
    }
  }

  const result = points[degree]
  if (result === undefined) return null
  if (rational === true) {
    const weight = result[3]
    if (!isFiniteNumber(weight) || Math.abs(weight) < 1e-12) return null
    return [result[0] / weight, result[1] / weight, result[2] / weight]
  }
  return [result[0], result[1], result[2]]
}

/**
 * 采样折线：`segments + 1` 个点（含两端）。
 *
 * `maxSegments` 只影响段数，不做自适应细分——NURBS 的形状由节点决定，段数
 * 固定才能让“显示长度”在不同帧之间稳定。段数至少 4，避免一次/二次曲线被
 * 采成一条直线。
 *
 * @param {{degree:number, poles:number[][], weights?:number[], knots:number[],
 *   multiplicities:number[], periodic?:boolean}} definition
 * @param {number} [maxSegments]
 * @returns {{points:number[][], closed:boolean}}
 */
export function sampleNurbsPoints(definition, maxSegments) {
  const empty = { points: [], closed: false }
  if (!isRecord(definition)) return empty
  const vector = expandKnotVector(definition.knots, definition.multiplicities)
  if (vector === null || !Array.isArray(definition.poles)) return empty
  const start = vector[definition.degree]
  const end = vector[definition.poles.length]
  if (!isFiniteNumber(start) || !isFiniteNumber(end) || !(end > start)) return empty
  const segments = Number.isFinite(maxSegments)
    ? Math.max(4, Math.min(4096, Math.floor(maxSegments)))
    : NURBS_DEFAULT_SEGMENTS
  const points = []
  for (let index = 0; index <= segments; index += 1) {
    const parameter = start + ((end - start) * index) / segments
    const point = evaluateNurbsPoint(definition, parameter)
    if (point === null) return empty
    points.push(point)
  }
  return { points, closed: false }
}

/** 折线长度；少于 2 点或采样失败时 undefined（面板显示「—」）。 */
export function nurbsPolylineLength(points) {
  if (!Array.isArray(points) || points.length < 2) return undefined
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (!Array.isArray(a) || !Array.isArray(b)) return undefined
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  return total
}

/**
 * 解析权重输入：有限且 > 0；空/非数字/≤0 一律 undefined（对话框内联报错）。
 *
 * @param {unknown} text
 * @returns {number|undefined}
 */
export function parseNurbsWeight(text) {
  if (typeof text === 'string') {
    const trimmed = text.trim()
    if (trimmed === '') return undefined
    const value = Number(trimmed)
    return isFiniteNumber(value) && value > 0 ? value : undefined
  }
  return isFiniteNumber(text) && text > 0 ? text : undefined
}

/**
 * 权重编辑后的完整数组：非有理曲线先“转有理”（全 1），再改目标项。
 *
 * 不改动其它极点的当前权重；索引越界返回 null，让调用方在发请求前就报错。
 *
 * @param {object} object NURBS 对象
 * @param {number} pointIndex
 * @param {number} weight > 0
 * @returns {number[]|null}
 */
export function weightsWithEdit(object, pointIndex, weight) {
  if (!isRecord(object) || !Array.isArray(object.controlPoints)) return null
  const count = object.controlPoints.length
  if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= count) return null
  if (!isFiniteNumber(weight) || !(weight > 0)) return null
  const current = nurbsWeightsOf(object, count)
  const weights = current === undefined ? new Array(count).fill(1) : current
  weights[pointIndex] = weight
  return weights
}

/** 只读信息文案（`cad3d.geo.nurbs-info` 命令；不写文档）。 */
export function formatNurbsCurveInfo(object) {
  if (!isRecord(object) || object.kind !== 'nurbs-curve') return '不是 NURBS 曲线。'
  const poles = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  const weights = nurbsWeightsOf(object, poles)
  const knots = Array.isArray(object.knots) ? object.knots.join(',') : '—'
  const multiplicities = Array.isArray(object.multiplicities)
    ? object.multiplicities.join(',')
    : '—'
  return (
    `NURBS 曲线 ${String(object.id)}：次数 ${String(object.degree)}、极点 ${poles} 个、` +
    `knots [${knots}]、mults [${multiplicities}]、` +
    `${weights === undefined ? '非有理' : `有理（weights [${weights.join(',')}]）`}、` +
    `${object.periodic === true ? '周期' : '开放'}`
  )
}
