/**
 * 运行时形状守卫（共享）。
 *
 * 契约层读到的 JSON / IPC / 插件输入在运行时**不可信**：类型只在编译期成立，
 * 畸形文档、畸形清单都是合法输入，不能靠断言直接当对象用。
 *
 * `isRecord` 原先在多个包 / 多个文件里各写一份（`typeof === 'object' &&
 * !== null && !Array.isArray`）；各写一份时，边界条件（数组、null）迟早会被
 * 某一份漏掉。这里只放**与领域无关**的守卫，具体字段校验仍由各包自己做。
 */

/**
 * 值是否是普通对象（排除 `null` 与数组）。
 *
 * 返回 `Readonly<Record<string, unknown>>`：守卫只证明"可以按键读"，不承诺任何
 * 字段存在；需要写回调用方时先复制，不要把它当成可变对象。
 */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 值是否是去掉首尾空白后仍非空的字符串。 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}
