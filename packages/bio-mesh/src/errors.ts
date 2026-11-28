/**
 * 网格错误的构造、识别与 HTTP 映射。
 *
 * 与 `bio-solid/errors.ts` 同一定位：错误是**值**（`{code,message,field?}`），
 * 不是 `Error` 子类。这里集中两件容易写错的事：
 *
 *  1. **未知异常归一化**：wasm 可能抛出字符串、数字或畸形对象，`String()` 本身
 *     也可能二次抛；`errorFromUnknown` 保证任何输入都得到一条可读错误。
 *  2. **状态码唯一出处**：HTTP 层按 `code` 查 `httpStatusOf`，不要自己猜。
 */

import { MESH_ERROR_CODES } from './types.ts'
import type { MeshErrorCode, MeshKernelError } from './types.ts'

/** 错误消息最大长度：wasm 异常可能带整段栈，回给前端没有意义。 */
const MAX_MESSAGE = 2000

/**
 * 构造一条结构化网格错误。
 *
 * `field` 只在真的指向某个请求字段时给（`mesh.indices[3]`、`format`），
 * 前端靠它高亮具体输入。
 */
export function meshError(
  code: MeshErrorCode,
  message: string,
  field?: string,
): MeshKernelError {
  const text = message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message
  return field === undefined ? { code, message: text } : { code, message: text, field }
}

/** 判断一个值是否是本契约的错误对象（不抛异常）。 */
export function isMeshKernelError(value: unknown): value is MeshKernelError {
  if (value === null || typeof value !== 'object') return false
  const record = value as { code?: unknown; message?: unknown; field?: unknown }
  if (typeof record.message !== 'string' || record.message.length === 0) return false
  if (typeof record.code !== 'string') return false
  if (!(MESH_ERROR_CODES as readonly string[]).includes(record.code)) return false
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
 * 未知异常 → {@link MeshKernelError}。
 *
 * 已经是契约错误时原样返回（保留 code / field）；其余取 message，失败再退回
 * `fallbackMessage`。永远不抛。
 */
export function errorFromUnknown(
  value: unknown,
  fallbackCode: MeshErrorCode = 'mesh-operation-failed',
  fallbackMessage = '网格内核操作失败',
  field?: string,
): MeshKernelError {
  if (isMeshKernelError(value)) {
    if (field === undefined || value.field !== undefined) return value
    return { ...value, field }
  }
  const message = messageOf(value).trim()
  return meshError(fallbackCode, message.length > 0 ? message : fallbackMessage, field)
}

/**
 * 错误码 → HTTP 状态码。
 *
 * - **400**：请求本身不合法（参数 / 未知格式）；
 * - **404**：网格不存在；
 * - **422**：请求合法但内核做不了（非流形、布尔失败、文件损坏）。
 */
export function httpStatusOf(code: MeshErrorCode): 400 | 404 | 422 {
  switch (code) {
    case 'mesh-invalid-parameter':
    case 'mesh-unsupported-format':
      return 400
    case 'mesh-not-found':
      return 404
    case 'mesh-not-manifold':
    case 'mesh-operation-failed':
      return 422
  }
}
