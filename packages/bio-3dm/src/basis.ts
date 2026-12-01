/**
 * 三维向量与平面基的纯函数工具。
 *
 * 这里刻意**不**从 `bio-geo` 复用内部实现（那些函数没有导出）：椭圆/圆的
 * `planeBasis` 必须与 `bio-geo` 的 `sampleEllipse` 完全同口径，否则导出的
 * `rotation` 再导入时会绕法向差一个角度。把规则复制到这里并注释来源，
 * 是把“跨包几何约定”变成可测试的显式常量，而不是导出 bio-geo 的内部函数。
 */

import type { Vec3 } from '@building-in-one/bio-geo'

export function addVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function subtractVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function scaleVec(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

export function dotVec(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function crossVec(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function lengthOf(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2])
}

export function normalizeVec(a: Vec3): Vec3 | undefined {
  const length = lengthOf(a)
  if (!Number.isFinite(length) || length <= 0) return undefined
  return [a[0] / length, a[1] / length, a[2] / length]
}

/** 把 rhino3dm 返回的 `number[]` 收窄成有限 `Vec3`；长度/数值不对返回 undefined。 */
export function toVec3(value: readonly number[] | undefined): Vec3 | undefined {
  if (value === undefined || value.length < 3) return undefined
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (x === undefined || y === undefined || z === undefined) return undefined
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

/**
 * 由法向构造自动正交基，**必须与 `bio-geo` 的 `planeBasis` 一致**（查询层
 * `sampleEllipse` 用同一规则把 `rotation` 落到长轴）。改动这里要同步改
 * `packages/bio-geo/src/query.ts`，否则 3dm 往返的长轴方向会漂移。
 */
export function planeBasis(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = normalizeVec(normal)
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalizeVec(crossVec(reference, n)) ?? [1, 0, 0]
  const v = crossVec(n, u)
  return { u, v }
}

const TWO_PI = Math.PI * 2

/** 角度归一化到 `[0, 2π)`；`rotation` 只在模 2π 意义下有几何含义。 */
export function normalizeAngle(angle: number): number {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/** 两点是否在容差内重合（只比较前三个分量）。 */
export function samePoint(a: readonly number[], b: readonly number[], tolerance: number): boolean {
  if (a.length < 3 || b.length < 3) return false
  const dx = (a[0] ?? 0) - (b[0] ?? 0)
  const dy = (a[1] ?? 0) - (b[1] ?? 0)
  const dz = (a[2] ?? 0) - (b[2] ?? 0)
  return Math.hypot(dx, dy, dz) <= tolerance
}

/** `#RRGGBB` → rhino3dm 的 `{ r, g, b, a }`（0–255）。 */
export function colorFromHex(hex: string): { r: number; g: number; b: number; a: number } | undefined {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (match === null) return undefined
  const digits = match[1]
  if (digits === undefined) return undefined
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
    a: 255,
  }
}

/** rhino3dm 的颜色对象 → `#RRGGBB`；分量不是 0–255 的整数时返回 undefined。 */
export function hexFromColor(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { r?: unknown; g?: unknown; b?: unknown }
  const channels: number[] = []
  for (const channel of [record.r, record.g, record.b]) {
    if (typeof channel !== 'number' || !Number.isFinite(channel)) return undefined
    const rounded = Math.round(channel)
    if (rounded < 0 || rounded > 255) return undefined
    channels.push(rounded)
  }
  const [r, g, b] = channels
  if (r === undefined || g === undefined || b === undefined) return undefined
  const toHex = (channel: number): string => channel.toString(16).padStart(2, '0').toUpperCase()
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}
