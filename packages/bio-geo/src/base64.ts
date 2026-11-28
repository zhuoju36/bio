/**
 * base64 编解码（**内部工具**，不进入文档契约）。
 *
 * 为什么不用 `Buffer` / `atob`：
 *  - `bio-geo` 同时被 Node 服务端与浏览器客户端引用，不能假设其中任一全局存在；
 *  - 两个环境的解码行为必须一致（例如 Node 的 `Buffer.from(..., 'base64')` 会
 *    **静默忽略**非法字符），而文档校验要求“坏 base64”是一个可报告的 issue，
 *    不能悄悄解出一半字节。
 *
 * 因此这里用纯 JS 实现：解码遇到非法字符返回 `undefined`（由调用方翻译成
 * `geo-mesh-invalid`），绝不抛异常。编码结果始终带标准 padding。
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** ASCII 码 → 6 bit 值；255 表示非法字符（base64 只使用 ASCII 可见字符）。 */
const LOOKUP = new Uint8Array(128).fill(255)
for (let index = 0; index < ALPHABET.length; index += 1) {
  LOOKUP[ALPHABET.charCodeAt(index)] = index
}

/** 字节 → base64（标准字母表，带 `=` padding）。 */
export function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  let chunk: number[] = []
  const flush = (): void => {
    if (chunk.length === 0) return
    chunks.push(String.fromCharCode(...chunk))
    chunk = []
  }

  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]
    chunk.push(ALPHABET.charCodeAt(b0 >> 2))
    if (b1 === undefined) {
      chunk.push(ALPHABET.charCodeAt((b0 & 0x03) << 4))
      chunk.push(61, 61) // '=='
    } else {
      chunk.push(ALPHABET.charCodeAt(((b0 & 0x03) << 4) | (b1 >> 4)))
      if (b2 === undefined) {
        chunk.push(ALPHABET.charCodeAt((b1 & 0x0f) << 2))
        chunk.push(61) // '='
      } else {
        chunk.push(ALPHABET.charCodeAt(((b1 & 0x0f) << 2) | (b2 >> 6)))
        chunk.push(ALPHABET.charCodeAt(b2 & 0x3f))
      }
    }
    if (chunk.length >= 8192) flush()
  }
  flush()
  return chunks.join('')
}

/**
 * base64 → 字节；非法输入返回 `undefined`。
 *
 * 接受的形态：标准字母表、可选 `=` padding（`aGk` 与 `aGk=` 都合法）。
 * 拒绝：空白/换行、`=` 出现在中间、长度模 4 余 1（不可能由任何字节序列编码出）。
 */
export function decodeBase64(text: string): Uint8Array | undefined {
  if (text.length === 0) return new Uint8Array(0)

  let padding = 0
  if (text.endsWith('==')) padding = 2
  else if (text.endsWith('=')) padding = 1

  // 有 padding 时总长度必须是 4 的倍数（缺 padding 的短写允许，下面按实际字符数解）。
  if (padding > 0 && text.length % 4 !== 0) return undefined
  const cleanLength = text.length - padding
  if (cleanLength % 4 === 1) return undefined

  const remainder = cleanLength % 4
  const output = new Uint8Array(
    Math.floor(cleanLength / 4) * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0),
  )
  let buffer = 0
  let bits = 0
  let outputIndex = 0
  for (let index = 0; index < cleanLength; index += 1) {
    const code = text.charCodeAt(index)
    const value = code < LOOKUP.length ? (LOOKUP[code] ?? 255) : 255
    if (value === 255) return undefined
    // 每次只保留不超过 8 个未消费 bit：JS 位运算是 32 位，长串累积会溢出。
    buffer = ((buffer << 6) | value) & 0xffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      output[outputIndex] = (buffer >> bits) & 0xff
      outputIndex += 1
    }
  }
  return output
}
