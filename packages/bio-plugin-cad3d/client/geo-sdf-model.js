/**
 * SDF 客户端模型（P245）：F-Rep 树的构造、包围盒推导与显示文案。
 *
 * 为什么把"纯函数"单独放一层（而不是塞进会话/对话框）：
 *  - 会话要发 HTTP、对话框要建 DOM，两者都不该顺带定义"smoothUnion 的包围盒
 *    怎么外扩"这种几何口径；抽出来才能在 Node 里不加载 three/DOM 直接钉住；
 *  - **包围盒是 SDF 内核的必填参数**。内核只对"内容包围盒 + padding"求值，
 *    算小了会切掉表面，算大了浪费 cell。客户端必须能对任意树给出一致的
 *    AABB，不能靠用户手填；
 *  - 无限平面（`plane`）没有有限包围盒：这里返回 `null`，由会话退回"求解范围"，
 *    明确暴露"无界"这个事实，而不是伪造一个盒把用户骗过去。
 *
 * 与 `bio-sdf` 的契约保持一致：单位米、旋转弧度、`R = Rz·Ry·Rx`、盒尺寸是
 * 全尺寸。文档层不存 SDF 树（P245 只做客户端会话），所以这里也不 import
 * 内核的 TypeScript 类型；节点形状以 `packages/bio-sdf/src/types.ts` 为准。
 */

/** 分辨率范围与内核 `validateSdfMeshRequest` 同一口径（改这里要同步两边文档）。 */
export const SDF_RESOLUTION_MIN = 64
export const SDF_RESOLUTION_MAX = 256
/**
 * 交互预览的默认分辨率：64 与 README 的「交互预览 64」一致。
 *
 * 96 在球面上已经到 ~14 万三角，预览 + JSON 传输都偏重；需要更细的网格时用户
 * 在「分辨率…」里调高再转网格，而不是让每次预览都背这个成本。
 */
export const SDF_DEFAULT_RESOLUTION = 64

/** 无界树（单独平面等）的兜底求解范围（米）。 */
export const SDF_DEFAULT_BOUNDS = Object.freeze({
  min: Object.freeze([-5, -5, -5]),
  max: Object.freeze([5, 5, 5]),
})

/** 基元类型（顺序即 Ribbon 创建组顺序）。 */
export const SDF_PRIMITIVE_KINDS = Object.freeze([
  'sphere',
  'box',
  'cylinder',
  'cone',
  'torus',
  'plane',
])

/** 组合类型（顺序即 Ribbon 组合组顺序）。 */
export const SDF_COMBINE_OPS = Object.freeze([
  'union',
  'smoothUnion',
  'subtract',
  'intersect',
])

/** 变换类型（顺序即 Ribbon 变换组顺序）。 */
export const SDF_TRANSFORM_OPS = Object.freeze([
  'translate',
  'rotate',
  'scale',
  'offset',
])

/** 基元中文名。 */
export const SDF_PRIMITIVE_LABELS = Object.freeze({
  sphere: '球',
  box: '盒',
  cylinder: '圆柱',
  cone: '圆锥',
  torus: '圆环',
  plane: '平面',
})

/** 组合中文名。 */
export const SDF_COMBINE_LABELS = Object.freeze({
  union: '并集',
  smoothUnion: '平滑并集',
  subtract: '差集',
  intersect: '交集',
})

/** 变换中文名。 */
export const SDF_TRANSFORM_LABELS = Object.freeze({
  translate: '平移',
  rotate: '旋转',
  scale: '缩放',
  offset: '偏移',
})

/** 数值守卫：非有限数一律不进入节点（校验器会拒绝，客户端先给出人话）。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 正数守卫。 */
function isPositive(value) {
  return isFiniteNumber(value) && value > 0
}

/** 非负数守卫。 */
function isNonNegative(value) {
  return isFiniteNumber(value) && value >= 0
}

/** 三分量向量：返回浅拷贝或 `null`。 */
function vec3(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every((entry) => isFiniteNumber(entry))) return null
  return [value[0], value[1], value[2]]
}

function fail(message) {
  return { ok: false, message }
}

/**
 * 构造一个基元节点。
 *
 * @param {string} kind
 * @param {object} params 对话框给出的米制参数
 * @returns {{ok:true,node:object}|{ok:false,message:string}}
 */
export function sdfPrimitiveNode(kind, params = {}) {
  switch (kind) {
    case 'sphere': {
      const r = params.r
      if (!isPositive(r)) return fail('球半径 r 必须是大于 0 的有限数字（米）。')
      return { ok: true, node: { op: 'sphere', r } }
    }
    case 'box': {
      const size = vec3(params.size)
      if (size === null || !size.every((entry) => entry > 0)) {
        return fail('盒的全尺寸 X/Y/Z 都必须是大于 0 的有限数字（米）。')
      }
      return { ok: true, node: { op: 'box', size } }
    }
    case 'cylinder': {
      const { r, h } = params
      if (!isPositive(r)) return fail('圆柱半径 r 必须是大于 0 的有限数字（米）。')
      if (!isPositive(h)) return fail('圆柱高 h 必须是大于 0 的有限数字（米）。')
      return { ok: true, node: { op: 'cylinder', r, h } }
    }
    case 'cone': {
      const { r1, r2, h } = params
      if (!isNonNegative(r1)) return fail('圆锥底半径 r1 必须是 ≥ 0 的有限数字（米）。')
      if (!isNonNegative(r2)) return fail('圆锥顶半径 r2 必须是 ≥ 0 的有限数字（米）。')
      if (r1 === 0 && r2 === 0) return fail('圆锥的 r1 与 r2 不能同时为 0。')
      if (!isPositive(h)) return fail('圆锥高 h 必须是大于 0 的有限数字（米）。')
      return { ok: true, node: { op: 'cone', r1, r2, h } }
    }
    case 'torus': {
      const { R, r } = params
      if (!isPositive(R)) return fail('圆环大半径 R 必须是大于 0 的有限数字（米）。')
      if (!isPositive(r)) return fail('圆环管半径 r 必须是大于 0 的有限数字（米）。')
      return { ok: true, node: { op: 'torus', R, r } }
    }
    case 'plane': {
      const normal = vec3(params.normal)
      if (normal === null) return fail('平面法向必须是三个有限数字。')
      const length = Math.hypot(normal[0], normal[1], normal[2])
      if (!(length > 0)) return fail('平面法向不能是零向量。')
      const offset = params.offset === undefined ? 0 : params.offset
      if (!isFiniteNumber(offset)) return fail('平面偏移 offset 必须是有限数字（米）。')
      return { ok: true, node: { op: 'plane', normal, offset } }
    }
    default:
      return fail(`未知的 SDF 基元类型：${String(kind)}。`)
  }
}

/**
 * 构造组合节点。`subtract` 恰好两个子节点；其余 ≥ 1。
 *
 * 为什么是"新对象 + 保留源对象"：SDF 树在客户端会话里没有撤销栈，保留源树让
 * 用户改完还能再组合一次；转换只针对当前选中对象，不会偷偷替换掉别人的树。
 */
export function sdfCombineNode(op, first, second, params = {}) {
  if (first === null || typeof first !== 'object') return fail('组合需要第一个 SDF 节点。')
  if (second === null || typeof second !== 'object') return fail('组合需要第二个 SDF 节点。')
  switch (op) {
    case 'union':
      return { ok: true, node: { op: 'union', children: [first, second] } }
    case 'intersect':
      return { ok: true, node: { op: 'intersect', children: [first, second] } }
    case 'subtract':
      return { ok: true, node: { op: 'subtract', children: [first, second] } }
    case 'smoothUnion': {
      const k = params.k
      if (!isPositive(k)) return fail('平滑并集的过渡带宽 k 必须是大于 0 的有限数字（米）。')
      return { ok: true, node: { op: 'smoothUnion', k, children: [first, second] } }
    }
    default:
      return fail(`未知的 SDF 组合类型：${String(op)}。`)
  }
}

/** 构造一元变换节点；旋转角用弧度（对话框负责从度换算）。 */
export function sdfTransformNode(op, child, params = {}) {
  if (child === null || typeof child !== 'object') return fail('变换需要 SDF 节点。')
  switch (op) {
    case 'translate': {
      const by = vec3(params.by)
      if (by === null) return fail('平移量必须是三个有限数字（米）。')
      return { ok: true, node: { op: 'translate', by, child } }
    }
    case 'rotate': {
      const euler = vec3(params.euler)
      if (euler === null) return fail('旋转角必须是三个有限数字（弧度）。')
      return { ok: true, node: { op: 'rotate', euler, child } }
    }
    case 'scale': {
      const by = params.by
      if (typeof by === 'number') {
        if (!isPositive(by)) return fail('均匀缩放系数必须是大于 0 的有限数字。')
        return { ok: true, node: { op: 'scale', by, child } }
      }
      const vector = vec3(by)
      if (vector === null || !vector.every((entry) => entry > 0)) {
        return fail('非均匀缩放的 X/Y/Z 系数都必须是大于 0 的有限数字。')
      }
      return { ok: true, node: { op: 'scale', by: vector, child } }
    }
    case 'offset': {
      const amount = params.amount
      if (!isFiniteNumber(amount)) return fail('偏移量必须是有限数字（米）。')
      return { ok: true, node: { op: 'offset', amount, child } }
    }
    default:
      return fail(`未知的 SDF 变换类型：${String(op)}。`)
  }
}

/** 基元的初始对话框值（米）。 */
export function sdfPrimitiveDefaults(kind) {
  switch (kind) {
    case 'sphere':
      return { r: 1 }
    case 'box':
      return { size: [2, 2, 2] }
    case 'cylinder':
      return { r: 0.5, h: 1 }
    case 'cone':
      return { r1: 0.5, r2: 0, h: 1 }
    case 'torus':
      return { R: 1, r: 0.25 }
    case 'plane':
      return { normal: [0, 0, 1], offset: 0 }
    default:
      return {}
  }
}

/** 变换的初始对话框值。 */
export function sdfTransformDefaults(op) {
  switch (op) {
    case 'translate':
      return { by: [0, 0, 0] }
    case 'rotate':
      return { euler: [0, 0, 0] }
    case 'scale':
      return { by: [1, 1, 1] }
    case 'offset':
      return { amount: 0.1 }
    default:
      return {}
  }
}

/** 三维 AABB 八叉角点。 */
function boundsCorners(bounds) {
  const corners = []
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) corners.push([x, y, z])
    }
  }
  return corners
}

/** 欧拉角（弧度）→ `R = Rz·Ry·Rx` 的 3×3 行主矩阵。 */
function eulerMatrix(euler) {
  const [rx, ry, rz] = euler
  const cx = Math.cos(rx)
  const sx = Math.sin(rx)
  const cy = Math.cos(ry)
  const sy = Math.sin(ry)
  const cz = Math.cos(rz)
  const sz = Math.sin(rz)
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ]
}

function applyMatrix(matrix, point) {
  return [
    matrix[0][0] * point[0] + matrix[0][1] * point[1] + matrix[0][2] * point[2],
    matrix[1][0] * point[0] + matrix[1][1] * point[1] + matrix[1][2] * point[2],
    matrix[2][0] * point[0] + matrix[2][1] * point[1] + matrix[2][2] * point[2],
  ]
}

function emptyBounds() {
  return {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  }
}

function includePoint(bounds, point) {
  for (let axis = 0; axis < 3; axis += 1) {
    if (point[axis] < bounds.min[axis]) bounds.min[axis] = point[axis]
    if (point[axis] > bounds.max[axis]) bounds.max[axis] = point[axis]
  }
}

function mergeBounds(first, second) {
  return {
    min: [
      Math.min(first.min[0], second.min[0]),
      Math.min(first.min[1], second.min[1]),
      Math.min(first.min[2], second.min[2]),
    ],
    max: [
      Math.max(first.max[0], second.max[0]),
      Math.max(first.max[1], second.max[1]),
      Math.max(first.max[2], second.max[2]),
    ],
  }
}

function intersectBounds(first, second) {
  const min = [
    Math.max(first.min[0], second.min[0]),
    Math.max(first.min[1], second.min[1]),
    Math.max(first.min[2], second.min[2]),
  ]
  const max = [
    Math.min(first.max[0], second.max[0]),
    Math.min(first.max[1], second.max[1]),
    Math.min(first.max[2], second.max[2]),
  ]
  // 没有公共体积：返回 null，让上层退回求解范围（真实结果会是空网格，
  // 让内核给出 sdf-mesh-empty，而不是客户端伪造一个非空包围盒）。
  if (!(max[0] > min[0] && max[1] > min[1] && max[2] > min[2])) return null
  return { min, max }
}

function expandBounds(bounds, amount) {
  return {
    min: [bounds.min[0] - amount, bounds.min[1] - amount, bounds.min[2] - amount],
    max: [bounds.max[0] + amount, bounds.max[1] + amount, bounds.max[2] + amount],
  }
}

/**
 * 推导 SDF 树的**内容**包围盒（不含内核 padding）。
 *
 * 返回 `null` 表示"无界/无法给出有限盒"：无限平面，或与无限平面做并集。
 * 交集里只要有一个有限子节点就仍是有限的——`intersect(plane, box)` 正是
 * 把无限半空间截成盒子的用法。
 *
 * @param {object} node
 * @returns {{min:number[],max:number[]}|null}
 */
export function sdfNodeBounds(node) {
  return boundsWalk(node, new Set())
}

function boundsWalk(node, stack) {
  if (node === null || typeof node !== 'object') return null
  if (stack.has(node)) return null
  stack.add(node)
  try {
    switch (node.op) {
      case 'sphere': {
        if (!isPositive(node.r)) return null
        return { min: [-node.r, -node.r, -node.r], max: [node.r, node.r, node.r] }
      }
      case 'box': {
        const size = vec3(node.size)
        if (size === null || !size.every((entry) => entry > 0)) return null
        return {
          min: [-size[0] / 2, -size[1] / 2, -size[2] / 2],
          max: [size[0] / 2, size[1] / 2, size[2] / 2],
        }
      }
      case 'cylinder': {
        if (!isPositive(node.r) || !isPositive(node.h)) return null
        return {
          min: [-node.r, -node.r, -node.h / 2],
          max: [node.r, node.r, node.h / 2],
        }
      }
      case 'cone': {
        if (!isNonNegative(node.r1) || !isNonNegative(node.r2) || !isPositive(node.h)) {
          return null
        }
        const radius = Math.max(node.r1, node.r2)
        return {
          min: [-radius, -radius, -node.h / 2],
          max: [radius, radius, node.h / 2],
        }
      }
      case 'torus': {
        if (!isPositive(node.R) || !isPositive(node.r)) return null
        return {
          min: [-(node.R + node.r), -(node.R + node.r), -node.r],
          max: [node.R + node.r, node.R + node.r, node.r],
        }
      }
      case 'plane':
        // 无限半空间：没有有限 AABB。
        return null
      case 'union':
      case 'smoothUnion': {
        if (!Array.isArray(node.children) || node.children.length === 0) return null
        const merged = emptyBounds()
        for (const child of node.children) {
          const childBounds = boundsWalk(child, stack)
          if (childBounds === null) return null
          includePoint(merged, childBounds.min)
          includePoint(merged, childBounds.max)
        }
        const k = node.op === 'smoothUnion' ? node.k : 0
        if (!isFiniteNumber(k) || k < 0) return null
        // 平滑并集会在几何外侧鼓出过渡带，包围盒必须跟着外扩，否则鼓包会被切。
        return k > 0 ? expandBounds(merged, k) : merged
      }
      case 'subtract': {
        if (!Array.isArray(node.children) || node.children.length !== 2) return null
        // 差集不会超出被减对象 a 的包围盒。
        return boundsWalk(node.children[0], stack)
      }
      case 'intersect': {
        if (!Array.isArray(node.children) || node.children.length === 0) return null
        const finite = node.children
          .map((child) => boundsWalk(child, stack))
          .filter((bounds) => bounds !== null)
        if (finite.length === 0) return null
        let result = finite[0]
        for (let index = 1; index < finite.length; index += 1) {
          result = intersectBounds(result, finite[index])
          if (result === null) return null
        }
        return result
      }
      case 'translate': {
        const child = boundsWalk(node.child, stack)
        const by = vec3(node.by)
        if (child === null || by === null) return null
        return {
          min: [child.min[0] + by[0], child.min[1] + by[1], child.min[2] + by[2]],
          max: [child.max[0] + by[0], child.max[1] + by[1], child.max[2] + by[2]],
        }
      }
      case 'rotate': {
        const child = boundsWalk(node.child, stack)
        const euler = vec3(node.euler)
        if (child === null || euler === null) return null
        const matrix = eulerMatrix(euler)
        const rotated = emptyBounds()
        for (const corner of boundsCorners(child)) includePoint(rotated, applyMatrix(matrix, corner))
        return rotated
      }
      case 'scale': {
        const child = boundsWalk(node.child, stack)
        if (child === null) return null
        if (typeof node.by === 'number') {
          if (!isPositive(node.by)) return null
          return {
            min: [child.min[0] * node.by, child.min[1] * node.by, child.min[2] * node.by],
            max: [child.max[0] * node.by, child.max[1] * node.by, child.max[2] * node.by],
          }
        }
        const by = vec3(node.by)
        if (by === null || !by.every((entry) => entry > 0)) return null
        return {
          min: [child.min[0] * by[0], child.min[1] * by[1], child.min[2] * by[2]],
          max: [child.max[0] * by[0], child.max[1] * by[1], child.max[2] * by[2]],
        }
      }
      case 'offset': {
        const child = boundsWalk(node.child, stack)
        if (child === null || !isFiniteNumber(node.amount)) return null
        const grown = expandBounds(child, node.amount)
        if (!(grown.max[0] > grown.min[0] && grown.max[1] > grown.min[1] && grown.max[2] > grown.min[2])) {
          return null
        }
        return grown
      }
      default:
        return null
    }
  } finally {
    stack.delete(node)
  }
}

/**
 * 会话实际使用的求解包围盒：有限树用推导值，无界树退回用户设定的"求解范围"。
 *
 * 这里**不再加 padding**：内核会按 resolution 补 1.5 cell（README 有说明）。
 */
export function resolveSdfBounds(node, fallbackBounds) {
  const auto = sdfNodeBounds(node)
  if (auto !== null) return auto
  return fallbackBounds ?? SDF_DEFAULT_BOUNDS
}

/** 包围盒是否合法（有限、每轴 max > min）。 */
export function validateSdfBounds(bounds) {
  if (bounds === null || typeof bounds !== 'object') return '包围盒必须是 { min, max }。'
  const min = vec3(bounds.min)
  const max = vec3(bounds.max)
  if (min === null || max === null) return '包围盒 min/max 必须是三个有限数字。'
  for (let axis = 0; axis < 3; axis += 1) {
    if (!(max[axis] > min[axis])) return '包围盒每个轴的 max 必须大于 min。'
  }
  return null
}

/**
 * 解析分辨率输入：64–256 的整数（内核 octree 会向上取整到 2 的幂，但请求值
 * 仍必须是整数；这里与 `validateSdfMeshRequest` 同口径）。
 */
export function parseSdfResolution(text) {
  const trimmed = typeof text === 'string' ? text.trim() : String(text ?? '').trim()
  if (trimmed === '') return { ok: false, message: '分辨率不能为空（64–256 的整数）。' }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: '分辨率必须是整数（64–256）。' }
  }
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < SDF_RESOLUTION_MIN || value > SDF_RESOLUTION_MAX) {
    return {
      ok: false,
      message: `分辨率必须在 ${SDF_RESOLUTION_MIN}–${SDF_RESOLUTION_MAX} 之间（实际 ${trimmed}）。`,
    }
  }
  return { ok: true, value }
}

/** 树统计：节点数 / 深度 / 用到的 op（显示与测试用；坏树不抛异常）。 */
export function sdfNodeStats(node) {
  const ops = new Set()
  let nodes = 0
  let depth = 0
  const stack = new Set()
  function walk(current, level) {
    if (current === null || typeof current !== 'object') return
    if (stack.has(current)) return
    stack.add(current)
    nodes += 1
    depth = Math.max(depth, level)
    if (typeof current.op === 'string') ops.add(current.op)
    if (Array.isArray(current.children)) {
      for (const child of current.children) walk(child, level + 1)
    } else if (current.child !== undefined) {
      walk(current.child, level + 1)
    }
    stack.delete(current)
  }
  walk(node, 0)
  return { nodes, depth, ops: [...ops] }
}

/**
 * 树的单行摘要（对象列表/对话框/状态栏共用）。
 *
 * 只写当前节点和直接子节点数，不递归展开整棵树——对象列表里一行放不下，
 * 完整树形留给调试钩子。
 */
export function sdfNodeSummary(node) {
  if (node === null || typeof node !== 'object') return '（空树）'
  const op = node.op
  switch (op) {
    case 'sphere':
      return `球 r=${formatSdfNumber(node.r)}`
    case 'box': {
      const size = vec3(node.size) ?? [0, 0, 0]
      return `盒 ${size.map(formatSdfNumber).join('×')}`
    }
    case 'cylinder':
      return `圆柱 r=${formatSdfNumber(node.r)} h=${formatSdfNumber(node.h)}`
    case 'cone':
      return `圆锥 r1=${formatSdfNumber(node.r1)} r2=${formatSdfNumber(node.r2)} h=${formatSdfNumber(node.h)}`
    case 'torus':
      return `圆环 R=${formatSdfNumber(node.R)} r=${formatSdfNumber(node.r)}`
    case 'plane': {
      const normal = vec3(node.normal) ?? [0, 0, 1]
      return `平面 n=(${normal.map(formatSdfNumber).join(',')}) offset=${formatSdfNumber(node.offset ?? 0)}`
    }
    case 'union':
    case 'intersect':
    case 'subtract':
      return `${SDF_COMBINE_LABELS[op] ?? op}（${Array.isArray(node.children) ? node.children.length : 0} 子节点）`
    case 'smoothUnion':
      return `平滑并集 k=${formatSdfNumber(node.k)}（${Array.isArray(node.children) ? node.children.length : 0} 子节点）`
    case 'translate': {
      const by = vec3(node.by) ?? [0, 0, 0]
      return `平移 (${by.map(formatSdfNumber).join(',')})`
    }
    case 'rotate': {
      const euler = vec3(node.euler) ?? [0, 0, 0]
      const degrees = euler.map((value) => formatSdfNumber((value * 180) / Math.PI))
      return `旋转 (${degrees.join(',')})°`
    }
    case 'scale': {
      const by = node.by
      return `缩放 ${typeof by === 'number' ? formatSdfNumber(by) : (vec3(by) ?? []).map(formatSdfNumber).join('×')}`
    }
    case 'offset':
      return `偏移 ${formatSdfNumber(node.amount)}`
    default:
      return `未知节点（${String(op)}）`
  }
}

/** 数字显示：最多 3 位小数，去掉尾随 0；非有限数显示 `?`。 */
export function formatSdfNumber(value) {
  if (!isFiniteNumber(value)) return '?'
  const rounded = Math.round(value * 1000) / 1000
  return String(rounded)
}

/** 预览溯源摘要：三角/顶点/cells/耗时/分辨率。 */
export function formatSdfPreviewInfo(info) {
  if (info === null || typeof info !== 'object') return '无预览'
  const triangleCount = Number.isFinite(info.triangleCount) ? info.triangleCount : 0
  const vertexCount = Number.isFinite(info.vertexCount) ? info.vertexCount : 0
  const parts = [`${triangleCount} 三角`, `${vertexCount} 顶点`]
  if (Number.isFinite(info.cells)) parts.push(`${info.cells} cells`)
  if (Number.isFinite(info.meshMs)) parts.push(`${Math.round(info.meshMs)} ms`)
  if (Number.isFinite(info.resolution)) parts.push(`res ${info.resolution}`)
  if (info.cached === true) parts.push('缓存')
  return parts.join(' · ')
}

/**
 * 稳定序列化：预览缓存键用。键顺序不影响语义（同一棵树以不同字段顺序构造
 * 不应让预览失效），所以对象键排序后再拼。
 */
export function stableSdfStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableSdfStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  const entries = []
  for (const key of keys) {
    const entry = value[key]
    if (entry === undefined) continue
    entries.push(`${JSON.stringify(key)}:${stableSdfStringify(entry)}`)
  }
  return `{${entries.join(',')}}`
}

/** 预览缓存键：树 + 实际求解包围盒 + 分辨率任何一项变化都失效。 */
export function sdfPreviewKey(node, bounds, resolution) {
  return stableSdfStringify({ node, bounds, resolution })
}
