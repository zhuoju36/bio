/**
 * SDF 树的规范化序列化与缓存键。
 *
 * 为什么需要这一层：同一棵语义树可以有多种写法（对象字段顺序不同、`scale.by`
 * 写 `2` 还是 `[2,2,2]`、`plane.offset` 省略还是显式 `0`、`normal` 写成
 * `[0,2,0]`）。如果直接 `JSON.stringify` 当缓存键，会得到不同 key、重复求解，
 * 也会让"同样的输入为什么网格不一样"无法解释。
 *
 * 规则（对 `sdfKey` 的调用方是透明的）：
 *
 *  - 对象 key 递归排序，数组保持顺序；
 *  - 数字统一按 **9 位有效数字**（`toPrecision(9)`），`-0` 归一成 `0`；
 *  - 默认值归一：`plane.offset` 缺省 = 0；`scale.by` 数字广播成 `[s,s,s]`；
 *    `plane.normal` 归一成单位向量；
 *  - `undefined` 字段直接丢弃（不参与序列化）。
 *
 * 键的组成还包含 `kernelVersion` 与 mesher 名称：换 wasm 构建、换补丁集、
 * 换提网格算法都必须让缓存失效。这里用 SHA-256 而不是短哈希——缓存键会被
 * 写进 HTTP ETag / 磁盘文件名，碰撞代价比 16 位哈希高得多。
 */

import { createHash } from 'node:crypto'

import type { SdfBounds, SdfNode, Vec3 } from './types.ts'

/** 键格式版本；改变规范化规则时必须递增，让旧键自然失效。 */
export const SDF_KEY_VERSION = 'bio-sdf/1'

/** 把 SDF 树归一成纯 JSON 值（仍保留原始数字精度，输出时再量化）。 */
export function normalizeSdfNode(node: SdfNode): unknown {
  switch (node.op) {
    case 'sphere':
      return { op: 'sphere', r: node.r }
    case 'box':
      return { op: 'box', size: [...node.size] }
    case 'cylinder':
      return { op: 'cylinder', r: node.r, h: node.h }
    case 'cone':
      return { op: 'cone', r1: node.r1, r2: node.r2, h: node.h }
    case 'torus':
      return { op: 'torus', R: node.R, r: node.r }
    case 'plane':
      return {
        op: 'plane',
        normal: normalizeDirection(node.normal),
        offset: node.offset ?? 0,
      }
    case 'union':
      return { op: 'union', children: node.children.map(normalizeSdfNode) }
    case 'smoothUnion':
      return {
        op: 'smoothUnion',
        k: node.k,
        children: node.children.map(normalizeSdfNode),
      }
    case 'subtract':
      return {
        op: 'subtract',
        children: [normalizeSdfNode(node.children[0]), normalizeSdfNode(node.children[1])],
      }
    case 'intersect':
      return { op: 'intersect', children: node.children.map(normalizeSdfNode) }
    case 'translate':
      return { op: 'translate', by: [...node.by], child: normalizeSdfNode(node.child) }
    case 'rotate':
      return { op: 'rotate', euler: [...node.euler], child: normalizeSdfNode(node.child) }
    case 'scale':
      return {
        op: 'scale',
        // 数字与 [s,s,s] 是同一语义，广播后只生成一个 key。
        by: typeof node.by === 'number' ? [node.by, node.by, node.by] : [...node.by],
        child: normalizeSdfNode(node.child),
      }
    case 'offset':
      return { op: 'offset', amount: node.amount, child: normalizeSdfNode(node.child) }
    default:
      // 可扩展点：未来新增的 op 若尚未在这里登记，退化成通用 JSON 归一化，
      // 至少保证键稳定；校验器会先用 `sdf-invalid-tree` 拒绝它。
      return normalizeGeneric(node)
  }
}

/** 方向向量归一化；零向量/非有限值原样保留（交给校验器拒绝）。 */
export function normalizeDirection(vector: Vec3): readonly number[] {
  const [x, y, z] = vector
  const length = Math.hypot(x, y, z)
  if (!(length > 0) || !Number.isFinite(length)) return [x, y, z]
  return [x / length, y / length, z / length]
}

/** 通用 JSON 归一化：丢弃 `undefined`、递归数组/对象（不排序，交给 canonicalJson）。 */
function normalizeGeneric(value: unknown): unknown {
  if (value === null) return null
  if (Array.isArray(value)) return value.map(normalizeGeneric)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(record)) {
      if (child !== undefined) out[key] = normalizeGeneric(child)
    }
    return out
  }
  return value
}

/**
 * 规范化 JSON：递归键排序、数字 9 位有效、丢弃 `undefined`。
 *
 * 对畸形输入也不抛：`NaN` / `Infinity` / `bigint` / 函数都有确定的字符串或
 * `null` 表示。调用方应先跑 `validateSdfNode`，这里只负责序列化稳定性。
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value))
}

function canonicalValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value)
    if (value === 0) return 0
    return Number(value.toPrecision(9))
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const child = record[key]
      if (child === undefined) continue
      out[key] = canonicalValue(child)
    }
    return out
  }
  // function / symbol / bigint：SDF 文档里不应出现；给一个稳定可读表示。
  return String(value)
}

/** 把数字按 9 位有效数字格式化成键里的文本（`-0` → `0`）。 */
export function formatCanonicalNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  if (value === 0) return '0'
  return String(Number(value.toPrecision(9)))
}

/**
 * 稳定缓存键：`sha256(版本 | 规范化树 | padded bounds | resolution | padding | kernelVersion | mesher)`。
 *
 * 参数 `padding` 传**实际生效值**（内核已把"至少半 cell"算进去），而不是调用方
 * 的原始值——否则同一个求解可能因为省略 padding 与显式给默认值得到两个 key。
 */
export function sdfKey(
  node: SdfNode,
  bounds: SdfBounds,
  resolution: number,
  padding: number,
  kernelVersion: string,
): string {
  const payload = [
    SDF_KEY_VERSION,
    canonicalJson(normalizeSdfNode(node)),
    formatCanonicalNumber(bounds.min[0]),
    formatCanonicalNumber(bounds.min[1]),
    formatCanonicalNumber(bounds.min[2]),
    formatCanonicalNumber(bounds.max[0]),
    formatCanonicalNumber(bounds.max[1]),
    formatCanonicalNumber(bounds.max[2]),
    formatCanonicalNumber(resolution),
    formatCanonicalNumber(padding),
    kernelVersion,
    'mesher=dual-contouring',
  ].join('|')
  return createHash('sha256').update(payload).digest('hex')
}
