/**
 * base64 边界：字节 ↔ 文本。
 *
 * 为什么单独成文件：import/export 是唯一跨"字节"的地方，两个坑必须只踩一次：
 *
 *  1. **大数组不能用 `String.fromCharCode(...bytes)`**：64 MB 的 STEP 会
 *     展开成 6400 万个参数，直接 RangeError。这里分块。
 *  2. **解码必须先校验**：浏览器 `atob` 对非法字符抛 `InvalidCharacterError`，
 *     Node 的 `Buffer.from(..., 'base64')` 则会**静默忽略**非法字符。契约要求
 *     坏输入得到结构化 400，而不是一段"看起来能打开"的坏文件。
 *
 * 运行环境：浏览器与 Node 都可（不依赖 DOM）。Node 有 `Buffer` 时走 Buffer
 * （64 MB 快一个数量级）；没有则用 `atob` / `btoa`。
 */

import { solidError } from './errors.ts'

/** 单个字符串块的字符数（2 的幂，便于定位）。 */
const CHUNK = 0x8000

interface NodeBufferInstance {
  toString(encoding: 'base64'): string
}

interface NodeBufferConstructor {
  from(bytes: Uint8Array): NodeBufferInstance
  from(text: string, encoding: 'base64'): Uint8Array
}

/** 只读探测，不 import 'node:buffer'：契约包要能进浏览器。 */
function nodeBuffer(): NodeBufferConstructor | undefined {
  const candidate = (globalThis as { Buffer?: unknown }).Buffer
  if (candidate === undefined || candidate === null) return undefined
  const record = candidate as Partial<NodeBufferConstructor>
  return typeof record.from === 'function' ? (candidate as NodeBufferConstructor) : undefined
}

/** 字节 → base64（无换行）。 */
export function encodeBase64(bytes: Uint8Array): string {
  const buffer = nodeBuffer()
  if (buffer !== undefined) return buffer.from(bytes).toString('base64')
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const slice = bytes.subarray(offset, offset + CHUNK)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/**
 * base64 → 字节；非法输入抛 `solid-invalid-parameter`（HTTP 400）。
 *
 * 接受尾部无 padding 的输入（不少客户端会裁掉 `=`）；长度按补 `=` 处理。
 * 拒绝空白与 URL-safe 变体（`-`/`_`）——静默接受会让"导入了一个别的格式的
 * base64"变成内核的解析错误，错误码就错了。
 */
export function decodeBase64(text: unknown, field = 'dataBase64'): Uint8Array {
  if (typeof text !== 'string' || text.length === 0) {
    throw solidError('solid-invalid-parameter', '缺少 base64 数据', field)
  }
  const trimmed = text.trim()
  if (trimmed.length !== text.length) {
    throw solidError('solid-invalid-parameter', 'base64 数据首尾不能有空白', field)
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) {
    throw solidError('solid-invalid-parameter', 'base64 含非法字符（只接受标准字母表）', field)
  }
  const withoutPadding = trimmed.replace(/=+$/, '')
  if (withoutPadding.length % 4 === 1) {
    throw solidError('solid-invalid-parameter', 'base64 长度非法', field)
  }
  const padded = withoutPadding.padEnd(Math.ceil(withoutPadding.length / 4) * 4, '=')
  const buffer = nodeBuffer()
  if (buffer !== undefined) {
    try {
      // 复制成普通 Uint8Array：Buffer 是 Uint8Array 子类，但跨包暴露 Buffer
      // 会让浏览器侧收到 Node 专有类型的假设。
      return Uint8Array.from(buffer.from(padded, 'base64'))
    } catch {
      throw solidError('solid-invalid-parameter', 'base64 解码失败', field)
    }
  }
  let binary: string
  try {
    binary = atob(padded)
  } catch {
    throw solidError('solid-invalid-parameter', 'base64 解码失败', field)
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/**
 * base64 文本对应的**原始字节上限**检查（不解码）。
 *
 * 用于 HTTP 层在读/解码 64 MB 之前就回 413：base64 膨胀 4/3，
 * 上限按 `ceil(maxBytes / 3) * 4` 计算，另留 4 KB 给 padding/空白差异。
 */
export function base64LengthWithin(bytes: number, maxBytes: number): boolean {
  const encoded = Math.ceil(maxBytes / 3) * 4
  return bytes <= encoded + 4096
}
