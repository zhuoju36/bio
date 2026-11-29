/**
 * 运行期类型守卫。
 *
 * 校验器面对的是 JSON/第三方对象，不能依赖类型断言；这几个小函数是
 * "把 unknown 收窄成可读值"的唯一入口，避免每个字段各写一遍同样的判断。
 */

/** 普通对象（排除 null、数组）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 去掉首尾空白后仍非空的字符串。 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}
