/**
 * 标识体系 —— 跨专业共享的全局标识。
 *
 * 采用 IFC 兼容的 22 字符 GlobalId（buildingSMART 压缩格式），
 * 理由与取舍见 `docs/identity-and-spatial.md`：
 *
 *  - 与 IFC 双向**无损**转换，导出/导入不需要维护 GUID 映射表；
 *  - 定长 22 字符，适合做文件名、URL 片段、数据库主键；
 *  - 字符表为 `0-9 A-Z a-z _ $`，不含空格与易混淆符号，跨系统传递安全。
 *
 * 本模块不依赖任何 Node 内建模块，核心包可在浏览器中直接使用。
 */

/** IFC GlobalId 的 64 字符表。 */
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'

/** IFC GlobalId 的定长字符数。 */
export const IFC_GUID_LENGTH = 22

/**
 * 一个全局唯一标识。
 *
 * 品牌类型（branded type）保证 `Guid` 不会与普通 `string` 混用——
 * 这是刻意为之：把任意字符串当 GUID 传入是本平台最常见的低级错误来源。
 */
export type IfcGuid = string & { readonly __brand: 'IfcGuid' }

/** 全局唯一标识。平台内所有跨专业引用都用它。 */
export type Guid = IfcGuid

/** 把 `value` 按 `length` 位编码为 64 进制字符串（高位在前）。 */
function b64(value: number, length: number): string {
  let out = ''
  for (let i = length - 1; i >= 0; i--) {
    out += CHARS[Math.floor(value / 64 ** i) % 64]
  }
  return out
}

/** 把 64 进制字符串解码为整数。遇到非法字符立即抛错，不做静默跳过。 */
function b64d(text: string): number {
  let value = 0
  for (const ch of text) {
    const index = CHARS.indexOf(ch)
    if (index < 0) throw new Error(`非法的 IFC GUID 字符: ${JSON.stringify(ch)}`)
    value = value * 64 + index
  }
  return value
}

/**
 * 把标准 UUID（36 字符，带连字符或 32 位十六进制）压缩为 IFC GlobalId。
 *
 * 算法与 buildingSMART 参考实现一致：首字节编为 2 个字符，
 * 其后每 3 字节编为 4 个字符，共 2 + 20 = 22 字符（132 位承载 128 位）。
 *
 * @throws 当输入不是合法的 32 位十六进制 UUID 时抛出。
 */
export function encodeIfcGuid(uuid: string): IfcGuid {
  const hex = uuid.replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`非法的 UUID: ${JSON.stringify(uuid)}`)
  }
  const bytes: number[] = []
  for (let i = 0; i < 32; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16))
  }

  let out = b64(bytes[0]!, 2)
  for (let i = 1; i < 16; i += 3) {
    out += b64((bytes[i]! << 16) + (bytes[i + 1]! << 8) + bytes[i + 2]!, 4)
  }
  return out as IfcGuid
}

/**
 * 把 IFC GlobalId 还原为标准 UUID 字符串（`8-4-4-4-12`）。
 *
 * 该转换是**无损**的：版本位与变体位原样保留，
 * 因此 `decodeIfcGuid(encodeIfcGuid(u)) === u`（忽略大小写）。
 */
export function decodeIfcGuid(guid: IfcGuid): string {
  if (guid.length !== IFC_GUID_LENGTH) {
    throw new Error(`IFC GUID 长度应为 ${IFC_GUID_LENGTH}，实际 ${guid.length}`)
  }

  const bytes = new Array<number>(16).fill(0)
  bytes[0] = b64d(guid.slice(0, 2)) & 0xff
  for (let i = 1; i < 16; i += 3) {
    const offset = 2 + ((i - 1) / 3) * 4
    const value = b64d(guid.slice(offset, offset + 4))
    bytes[i] = (value >> 16) & 0xff
    bytes[i + 1] = (value >> 8) & 0xff
    bytes[i + 2] = value & 0xff
  }

  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
}

/** 类型守卫：判断任意值是否为合法的 IFC GlobalId。 */
export function isIfcGuid(value: unknown): value is IfcGuid {
  if (typeof value !== 'string' || value.length !== IFC_GUID_LENGTH) return false
  for (const ch of value) {
    if (CHARS.indexOf(ch) < 0) return false
  }
  return true
}

/**
 * 生成一个新的全局标识。
 *
 * 使用 Web Crypto 的 `randomUUID`，浏览器与 Node 18+ 均可用。
 */
export function newGuid(): IfcGuid {
  return encodeIfcGuid(globalThis.crypto.randomUUID())
}
