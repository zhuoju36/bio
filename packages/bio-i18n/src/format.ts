/**
 * 占位符格式化：把 `{name}` / `{count}` 换成调用方给的值。
 *
 * ## 边界条件（每一条都对应一个测试）
 *
 *  - **未知占位符保留原样**：`{unknown}` 不消失。删掉它等于把句子变成
 *    "未保存的" 这种半截中文，调用方根本无从发现；保留至少能看出缺什么。
 *  - **不配对的花括号原样返回**：`{name` / `name}` 不抛异常。词条是数据，
 *    可能来自插件或人工翻译；一个拼错的词条不该让整个面板崩掉。
 *    不配对时**连已知占位符也不替换**——此时"哪个 `{` 与哪个 `}` 配对"
 *    已经无从判断，部分替换只会产出更难排查的半成品。
 *  - **参数缺失不静默变空串**：调用方传了 params 对象（哪怕 `{}`），
 *    词条里的占位符在 params 里找不到时保留 `{name}` 并回调
 *    `onMissingParam`，由 catalog 层记 missing-param。参数**完全没传**
 *    （`params === undefined`）时视为"调用方不打算填"，只保留原样、不记。
 *    两种情况文本都一样，区别只在是否报告——报告是给覆盖率脚本/测试用的。
 *
 * ## 明确不做的事
 *
 *  - **不做 HTML 转义**：词条与参数都由调用方负责转义，这一层只拼字符串。
 *    平台里既有 DOM（`textContent`）也有 innerHTML 拼接的调用方，
 *    在这里统一转义会让前者显示 `&lt;`。
 *  - **不做复数规则**：`en-US` 需要时再引入 ICU 或 `Intl.PluralRules`。
 *    当前收录的都是平台外壳的固定标签（文件/保存/确定），没有可数名词。
 *  - **不转义花括号**：`{{name}}` 会被当成"外层花括号 + 内层占位符"，
 *    结果是 `{值}`。占位符语法固定为单花括号，写成双花括号属于调用方写法错误，
 *    这里不猜它想要哪种语义。
 */

import type { Message } from './types.ts'

/**
 * 占位符名字允许的字符集。
 *
 * 收窄到"标识符样"的形态（`{name}` / `{user.name}` / `{max-count}`），
 * 而不是 `/\{([^{}]*)\}/`：后者会把 JSON 片段 `{"a":1}` 里的 `"a":1`
 * 当成占位符。名字不合法时留在原文里，正好对应"未知占位符保留原样"。
 */
const PLACEHOLDER = /\{([A-Za-z0-9_][A-Za-z0-9_.-]*)\}/g

/** `{` 与 `}` 是否成对（只检查配平；不校验嵌套是否合法）。 */
export function hasBalancedBraces(message: Message): boolean {
  let depth = 0
  for (const char of message) {
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0
}

/**
 * 替换占位符。
 *
 * @param message 词条原文（已按 locale 取到）。
 * @param params 调用方给的参数；`undefined` 表示调用方不填。
 * @param onMissingParam 占位符有名字但 params 里没有（或值不是 string/number）时回调。
 *   同一占位符出现多次会回调多次，去重由 catalog 层负责——本函数只描述"这里的文本缺了什么"。
 */
export function formatMessage(
  message: Message,
  params: Readonly<Record<string, string | number>> | undefined,
  onMissingParam: (param: string) => void,
): Message {
  // 花括号不配对：原样返回，不做部分替换（见文件头）。
  if (!hasBalancedBraces(message)) return message

  // `null` / 非对象是 JS 调用方的误用（类型层面不允许）；当作"没传参数"，
  // 保持"渲染不抛"的契约，而不是在这里 TypeError。
  const paramMap =
    typeof params === 'object' && params !== null ? params : undefined

  return message.replace(PLACEHOLDER, (match, rawName: string) => {
    if (paramMap !== undefined && Object.hasOwn(paramMap, rawName)) {
      const value = paramMap[rawName]
      // 值类型在运行时也要挡：`undefined` 渲染成字符串 "undefined" 比缺参数更难排查。
      if (typeof value === 'string') return value
      if (typeof value === 'number') return String(value)
      onMissingParam(rawName)
      return match
    }
    // params 没传 = 调用方不打算填（未知占位符）；传了 = 真的漏了参数。
    if (paramMap !== undefined) onMissingParam(rawName)
    return match
  })
}
