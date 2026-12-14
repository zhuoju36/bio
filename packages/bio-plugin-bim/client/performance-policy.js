/**
 * 大模型性能策略的**纯常量与归一化**（不 import three / DOM，store 与
 * scene-provider 共用，避免两边各写一个默认值后不一致）。
 *
 * ADR-0058 §6 的「大模型策略」：
 *  - 按楼层惰性拉几何 → 这里定无楼层桶与查询值的约定；
 *  - 三角预算超限降级为包围盒 → 这里定默认预算与归一化；
 *  - 客户端 LRU 释放不可见楼层 → 这里定默认保留层数。
 */

/** 默认三角预算（源几何三角形；超限后整条链接降级为包围盒）。 */
export const DEFAULT_TRIANGLE_BUDGET = 2_000_000

/**
 * 不可见楼层的缓存上限（层）。可见楼层永远驻留；超过该上限的**不可见**
 * 楼层按 LRU 释放，重新显示时再按层拉取。
 */
export const DEFAULT_MAX_CACHED_STOREYS = 4

/** 没有楼层归属的构件在客户端内部的桶键（空字符串）。 */
export const UNASSIGNED_STOREY_KEY = ''

/** 服务端查询值：无楼层构件用 `none`，其余原样传 storeyId。 */
export const STOREY_NONE_QUERY = 'none'

/** 楼层桶键 → `/api/ifc/geometry?storey=` 的值。 */
export function storeyQueryValue(key) {
  return key === UNASSIGNED_STOREY_KEY ? STOREY_NONE_QUERY : key
}

/** 三角预算归一化：非有限或 <1 回退默认值。 */
export function normalizeTriangleBudget(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 1
    ? Math.floor(number)
    : DEFAULT_TRIANGLE_BUDGET
}

/** 不可见楼层缓存上限归一化：非负整数；非法回退默认值。 */
export function normalizeMaxCachedStoreys(value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0) return DEFAULT_MAX_CACHED_STOREYS
  return number
}
