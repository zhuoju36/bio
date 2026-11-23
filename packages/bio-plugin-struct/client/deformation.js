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
 * 按结点顺序扁平排列，结点 `id` 从 1 开始且等于它在数组里的序号（`id - 1`），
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
    return '求解响应没有位移数组（`cases[].displacements`），无法画变形图'
  }
  if (!Number.isInteger(nodeCount) || nodeCount < 0) {
    return `结点数不是非负整数（${String(nodeCount)}），无法核对位移数组`
  }
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) {
    return (
      `每结点自由度数不合法（${String(dofs)}），` +
      `至少需要 ${String(TRANSLATION_DOFS)} 个平动分量`
    )
  }
  const expected = nodeCount * dofs
  if (displacements.length !== expected) {
    return (
      `位移数组长度 ${String(displacements.length)} ≠ 结点数 ${String(nodeCount)} × ` +
      `自由度 ${String(dofs)} = ${String(expected)}：位移与结点不是同一份模型，不画变形图`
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
    warn('变形图：结点缺少有效坐标（coords），已跳过这些结点')
    return undefined
  }
  const nodeId = node?.id
  if (!Number.isInteger(nodeId) || nodeId < 1) {
    // 位移数组按 `(id - 1) * dofs` 定位；id 不是从 1 开始的整数就只能猜。
    warn('变形图：结点 id 不是从 1 开始的整数，无法定位位移分量，已跳过')
    return undefined
  }
  if (!Array.isArray(displacements)) {
    warn('变形图：位移数组缺失，已跳过变形点')
    return undefined
  }
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) {
    warn(`变形图：每结点自由度数不合法（${String(dofs)}），已跳过变形点`)
    return undefined
  }
  const offset = (nodeId - 1) * dofs
  if (offset + TRANSLATION_DOFS > displacements.length) {
    warn('变形图：位移数组长度不足（结点数多于位移分量），已跳过越界结点')
    return undefined
  }
  const ux = displacements[offset]
  const uy = displacements[offset + 1]
  const uz = displacements[offset + 2]
  if (![ux, uy, uz].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    // NaN 会让 three.js 的包围盒/几何静默失效，表现为"变形图不见了"。
    warn('变形图：位移分量不是有限数（NaN/Infinity），已跳过这些结点')
    return undefined
  }
  const coords = node.coords
  const scale = typeof factor === 'number' && Number.isFinite(factor) ? factor : 0
  return [coords[0] + ux * scale, coords[1] + uy * scale, coords[2] + uz * scale]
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
  const nodeId = node?.id
  if (!Number.isInteger(nodeId) || nodeId < 1) return zero
  if (!Array.isArray(displacements) || !Number.isInteger(dofs) || dofs < 6) return zero
  const offset = (nodeId - 1) * dofs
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
