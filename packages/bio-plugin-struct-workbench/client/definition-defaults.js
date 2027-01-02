/**
 * 定义类对话框共用的默认值辅助。
 *
 * 默认名称只负责“新建即可通过唯一性校验”：从 1 开始找第一个未被占用的
 * `<base> N`。它不修改已有定义，也不在语言切换时重命名已写入的名称。
 */

/** 从任意来源中提取非空名称（忽略大小写/前后空白不影响候选比较）。 */
function usedNamesOf(existingNames) {
  const used = new Set()
  for (const value of existingNames ?? []) {
    if (typeof value === 'string' && value.trim() !== '') used.add(value.trim())
  }
  return used
}

/**
 * 生成唯一默认名称。
 *
 * @param {string} base 已本地化的名称基（例如“矩形截面”）
 * @param {Iterable<string>} [existingNames] 当前文档/列表中已有名称
 * @returns {string}
 */
export function uniqueDefinitionName(base, existingNames) {
  const prefix = typeof base === 'string' && base.trim() !== '' ? base.trim() : '?'
  const used = usedNamesOf(existingNames)
  for (let index = 1; index < 100000; index += 1) {
    const candidate = `${prefix} ${String(index)}`
    if (!used.has(candidate)) return candidate
  }
  // 正常文档不可能有三个数字级别都占满的同名定义；仍给一个确定结果。
  return `${prefix} ${String(Date.now())}`
}
