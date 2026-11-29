/**
 * 内核错误的构造、识别与 HTTP 映射。
 *
 * 错误是**值**（`{code,message,field?}`）而不是 `Error`：要跨 worker、HTTP、
 * 浏览器原样传输。这里集中两件容易写错的事：
 *
 *  1. **未知异常归一化**：OCCT 可能抛出字符串、数字、甚至裸指针值，`String()`
 *     对畸形对象本身也可能抛。`errorFromUnknown` 保证任何输入都得到一条
 *     可读错误，而不是二次崩溃。
 *  2. **状态码唯一出处**：HTTP 层不要自己按字符串猜，按 `code` 查
 *     {@link httpStatusOf}。
 */

import { SOLID_ERROR_CODES } from './types.ts'
import type { SolidErrorCode, SolidKernelError } from './types.ts'

/** 错误消息最大长度：异常文本可能是整段 wasm 栈，回给前端没有意义。 */
const MAX_MESSAGE = 2000

/**
 * 构造一条结构化错误。
 *
 * `field` 只在真的指向某个请求字段时给；不要用 `'request'` 之类空泛值，
 * 前端要靠它高亮具体输入（例如 `size[1]` 不是正数）。
 */
export function solidError(
  code: SolidErrorCode,
  message: string,
  field?: string,
): SolidKernelError {
  const text = message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message
  return field === undefined ? { code, message: text } : { code, message: text, field }
}

/** 判断一个值是否是本契约的错误对象（不抛异常）。 */
export function isSolidKernelError(value: unknown): value is SolidKernelError {
  if (value === null || typeof value !== 'object') return false
  const record = value as { code?: unknown; message?: unknown; field?: unknown }
  if (typeof record.message !== 'string' || record.message.length === 0) return false
  if (typeof record.code !== 'string') return false
  if (!(SOLID_ERROR_CODES as readonly string[]).includes(record.code)) return false
  return record.field === undefined || typeof record.field === 'string'
}

/** 任意异常 → 一行可读文本；对 `String()` 会抛的畸形对象也不二次崩溃。 */
export function messageOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return String(value)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 未知异常 → {@link SolidKernelError}。
 *
 * - 已经是契约错误：原样返回（保留 code/field）；
 * - `Error`：取 message；
 * - 其它（字符串 / 数字 / 畸形对象）：用 `messageOf`，失败再退回 `fallbackMessage`。
 *
 * 永远不抛。worker 的每个请求 catch 都走这里，保证"坏参数不杀 worker"。
 */
export function errorFromUnknown(
  value: unknown,
  fallbackCode: SolidErrorCode = 'solid-operation-failed',
  fallbackMessage = '内核操作失败',
  field?: string,
): SolidKernelError {
  if (isSolidKernelError(value)) {
    if (field === undefined || value.field !== undefined) return value
    return { ...value, field }
  }
  const message = messageOf(value).trim()
  return solidError(fallbackCode, message.length > 0 ? message : fallbackMessage, field)
}

/**
 * 错误码 → HTTP 状态码。
 *
 * 语义：
 * - **400**：请求本身不合法（参数 / 未知格式 / STL 导入）；
 * - **404**：body 不存在；
 * - **413**：导入字节超限（HTTP 层在解码前就能判定）；
 * - **422**：请求合法但内核做不了（布尔失败、文件损坏、网格不自洽）；
 * - **503**：能力缺失或 worker 不可用（缺 wasm、崩溃、超时、内存预算、
 *   请求了 native-only 能力、指定 native 但 sidecar 不可用）。
 */
export function httpStatusOf(code: SolidErrorCode): 400 | 404 | 413 | 422 | 503 {
  switch (code) {
    case 'solid-invalid-parameter':
    case 'solid-unsupported-format':
      return 400
    case 'solid-body-not-found':
      return 404
    case 'solid-too-large':
      return 413
    case 'solid-operation-failed':
    case 'solid-import-failed':
    case 'solid-export-failed':
    case 'solid-invalid-mesh':
      return 422
    case 'solid-kernel-unavailable':
    case 'solid-kernel-crashed':
    case 'solid-timeout':
    case 'solid-memory-limit':
    case 'solid-worker-busy':
    // 能力缺失也是 503：请求本身没错，是当前后端/部署不具备该能力。
    case 'geometry-native-required':
    case 'geometry-native-unavailable':
      return 503
  }
}
