/**
 * base64 解码（**内部工具**，只为 glTF JSON 的内嵌 `data:` buffer 服务）。
 *
 * 为什么不用 `Buffer` / `atob`：本包与 `bio-geo` 一样要能被 Node 与浏览器共同
 * 引用，而两边的解码行为并不一致（Node 的 `Buffer.from(..., 'base64')` 会静默
 * 忽略非法字符）。这里用纯 JS 实现：遇到非法字符返回 `undefined`，由导入层
 * 翻译成 `bio-gltf-invalid`，绝不解出一半字节还继续用。
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** ASCII 码 → 6 bit 值；255 表示非法字符（base64 只使用 ASCII 可见字符）。 */
const LOOKUP = new Uint8Array(128).fill(255)
for (let index = 0; index < ALPHABET.length; index += 1) {
  LOOKUP[ALPHABET.charCodeAt(index)] = index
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
