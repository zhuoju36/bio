/**
 * `/api/ifc/geometry` 二进制容器的**客户端解码**。
 *
 * 服务端编码在 `packages/bio-plugin-ifc/src/geometry.ts`：魔数 `BIFC1\n`，
 * 头 14 字节（魔数 + JSON 长度 + payload 长度），随后是对齐到 4 字节的
 * JSON 元数据，最后是 payload（positions/normals/indices 依次排列）。
 *
 * 为什么解码器单独成模块：它是"纯字节 → 纯数据"，不 import three、不碰 DOM，
 * 可以在 Node 里用同格式的手工 buffer 单测（见 `client/geometry-codec.test.js`）。
 * 视口只负责把 `Float32Array` / `Uint32Array` 塞进 `BufferGeometry`。
 */

/** 与服务端 `IFC_GEOMETRY_MAGIC` 一致；不一致说明版本不兼容。 */
export const GEOMETRY_MAGIC = 'BIFC1\n'

/** 容器头字节数：6 字节魔数 + 4 + 4。 */
export const GEOMETRY_HEADER_BYTES = 14

/** 解码失败（格式/长度/JSON）。 */
export class GeometryDecodeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GeometryDecodeError'
  }
}

/**
 * 解码一页几何。
 *
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {{ meta: object, chunks: Array<{ elementId: string, positions: Float32Array, normals: Float32Array | null, indices: Uint32Array, color: readonly [number, number, number] | null }> }}
 */
export function decodeGeometryPage(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  // `Float32Array` 视图要求绝对 byteOffset 是 4 的倍数。fetch 的 ArrayBuffer
  // 永远从 0 开始；这里仍兜住"调用方传了一个 subarray"的情况。
  const buffer = bytes.byteOffset % 4 === 0 ? bytes.buffer : copyBuffer(bytes)
  const base = bytes.byteOffset % 4 === 0 ? bytes.byteOffset : 0
  const length = bytes.byteLength

  if (length < GEOMETRY_HEADER_BYTES) {
    throw new GeometryDecodeError(`IFC 几何容器太短（${length} 字节），至少需要 ${GEOMETRY_HEADER_BYTES} 字节。`)
  }
  const magic = new TextDecoder('latin1').decode(new Uint8Array(buffer, base, 6))
  if (magic !== GEOMETRY_MAGIC) {
    throw new GeometryDecodeError(
      `不是 BiO IFC 几何容器：魔数是 ${JSON.stringify(magic)}，期望 ${JSON.stringify(GEOMETRY_MAGIC)}。` +
        '请确认服务端与客户端版本一致。',
    )
  }

  const view = new DataView(buffer, base, length)
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  const metaStart = GEOMETRY_HEADER_BYTES
  const payloadStart = metaStart + metaLength + ((4 - ((metaStart + metaLength) % 4)) % 4)
  if (payloadStart + payloadLength > length) {
    throw new GeometryDecodeError(
      `IFC 几何容器长度不一致：头声明 payload ${payloadLength} 字节，实际只剩 ${length - payloadStart} 字节。`,
    )
  }

  let meta
  try {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer, base + metaStart, metaLength))
    meta = JSON.parse(text)
  } catch (error) {
    throw new GeometryDecodeError(`IFC 几何元数据不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (meta === null || typeof meta !== 'object' || !Array.isArray(meta.chunks)) {
    throw new GeometryDecodeError('IFC 几何元数据缺少 chunks 数组。')
  }

  let cursor = base + payloadStart
  const chunks = meta.chunks.map((chunkMeta, index) => {
    if (chunkMeta === null || typeof chunkMeta !== 'object') {
      throw new GeometryDecodeError(`第 ${index} 个 chunk 的元数据不是对象。`)
    }
    const positionCount = readCount(chunkMeta.positionCount, index, 'positionCount')
    const normalCount = readCount(chunkMeta.normalCount, index, 'normalCount')
    const indexCount = readCount(chunkMeta.indexCount, index, 'indexCount')
    const positions = new Float32Array(buffer, cursor, positionCount)
    cursor += positionCount * 4
    const normals = normalCount === 0 ? null : new Float32Array(buffer, cursor, normalCount)
    cursor += normalCount * 4
    const indices = new Uint32Array(buffer, cursor, indexCount)
    cursor += indexCount * 4
    return {
      elementId: String(chunkMeta.elementId),
      positions,
      normals,
      indices,
      color: Array.isArray(chunkMeta.color) && chunkMeta.color.length === 3
        ? [Number(chunkMeta.color[0]), Number(chunkMeta.color[1]), Number(chunkMeta.color[2])]
        : null,
    }
  })
  if (cursor - (base + payloadStart) !== payloadLength) {
    throw new GeometryDecodeError(
      `IFC 几何 payload 长度对不上：元数据合计 ${cursor - (base + payloadStart)} 字节，头声明 ${payloadLength} 字节。`,
    )
  }

  return { meta, chunks }
}

function readCount(value, index, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new GeometryDecodeError(`第 ${index} 个 chunk 的 ${field} 不是非负整数：${JSON.stringify(value)}`)
  }
  return value
}

function copyBuffer(bytes) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}
