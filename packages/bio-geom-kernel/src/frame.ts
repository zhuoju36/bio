/**
 * `geom-sidecar --model --frame` 客户端二进制帧编解码（`BIOF` v1）。
 *
 * 与 Rust 端 `crates/geom-sidecar/src/frame.rs` 严格对齐：
 * ```text
 * [0..4]   magic = "BIOF"
 * [4]      version = 1
 * [5]      flags
 * [6..8]   reserved
 * [8..12]  meta_len (u32 LE)
 * [12..16] bin_len  (u32 LE)
 * [..]     meta (UTF-8 JSON) + pad (0..3B 对齐到 4 字节) + bin (LE f32/u32)
 * ```
 */

export const FRAME_MAGIC = 'BIOF'
export const FRAME_VERSION = 1
export const FRAME_HEADER_LEN = 16

const MAX_META_BYTES = 64 * 1024 * 1024
const MAX_BIN_BYTES = 512 * 1024 * 1024

export interface BinaryMeshHeader {
  readonly positionsFloats: number
  readonly normalsFloats: number
  readonly indicesInts: number
  readonly faceOfTriangleInts: number
  readonly edgePointFloats: number
}

export function align4Pad(length: number): number {
  return (4 - (length % 4)) % 4
}

/** 将一条 JSON 请求编码为 4 字节对齐的 `BIOF` 请求帧（binLen = 0）。 */
export function encodeRequestFrame(fields: Record<string, unknown>): Buffer {
  const metaText = JSON.stringify(fields)
  const metaLen = Buffer.byteLength(metaText, 'utf8')
  const pad = align4Pad(metaLen)
  const frame = Buffer.allocUnsafe(FRAME_HEADER_LEN + metaLen + pad)
  frame.write(FRAME_MAGIC, 0, 4, 'ascii')
  frame[4] = FRAME_VERSION
  frame[5] = 0
  frame.writeUInt16LE(0, 6)
  frame.writeUInt32LE(metaLen, 8)
  frame.writeUInt32LE(0, 12)
  frame.write(metaText, FRAME_HEADER_LEN, metaLen, 'utf8')
  if (pad > 0) frame.fill(0, FRAME_HEADER_LEN + metaLen, FRAME_HEADER_LEN + metaLen + pad)
  return frame
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null
  return value
}

/**
 * 将 `binaryMesh` 元数据 + 对齐后的二进制块还原为零复制 TypedArray 视图并挂载回响应对象。
 */
export function hydrateBinaryMeshResponse(meta: Record<string, unknown>, bin: Buffer): void {
  const rawDesc = meta['binaryMesh']
  if (rawDesc === null || typeof rawDesc !== 'object' || Array.isArray(rawDesc)) return
  const desc = rawDesc as Record<string, unknown>
  const positionsFloats = asNonNegativeInt(desc['positionsFloats'])
  const normalsFloats = asNonNegativeInt(desc['normalsFloats'])
  const indicesInts = asNonNegativeInt(desc['indicesInts'])
  const faceOfTriangleInts = asNonNegativeInt(desc['faceOfTriangleInts'])
  const edgePointFloats = asNonNegativeInt(desc['edgePointFloats'])
  if (
    positionsFloats === null ||
    normalsFloats === null ||
    indicesInts === null ||
    faceOfTriangleInts === null ||
    edgePointFloats === null
  ) {
    throw new Error('binaryMesh 元数据缺少合法数组长度字段')
  }
  const expectedBytes =
    (positionsFloats + normalsFloats + indicesInts + faceOfTriangleInts + edgePointFloats) * 4
  if (bin.byteLength !== expectedBytes) {
    throw new Error(`binaryMesh 字节长度不匹配：期望 ${expectedBytes}，实际 ${bin.byteLength}`)
  }

  // 从 Buffer 切片一份 4 字节对齐的独立 ArrayBuffer，再切 5 个 TypedArray 零拷贝视图。
  const alignedBuffer = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)
  let byteOffset = 0
  meta['positions'] = new Float32Array(alignedBuffer, byteOffset, positionsFloats)
  byteOffset += positionsFloats * 4
  meta['normals'] = new Float32Array(alignedBuffer, byteOffset, normalsFloats)
  byteOffset += normalsFloats * 4
  meta['indices'] = new Uint32Array(alignedBuffer, byteOffset, indicesInts)
  byteOffset += indicesInts * 4
  meta['faceOfTriangle'] = new Uint32Array(alignedBuffer, byteOffset, faceOfTriangleInts)
  byteOffset += faceOfTriangleInts * 4

  if (Array.isArray(meta['edges'])) {
    const rawEdges = meta['edges'] as unknown[]
    let edgeOffset = byteOffset
    const hydratedEdges: Record<string, unknown>[] = []
    for (let index = 0; index < rawEdges.length; index += 1) {
      const item = rawEdges[index]
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`edges[${index}] 必须是对象`)
      }
      const record = item as Record<string, unknown>
      const pointCount = asNonNegativeInt(record['pointCount'])
      if (pointCount === null) {
        throw new Error(`edges[${index}].pointCount 必须是非负整数`)
      }
      const floatCount = pointCount * 3
      const points = new Float32Array(alignedBuffer, edgeOffset, floatCount)
      edgeOffset += floatCount * 4
      hydratedEdges.push({
        points,
        ...(record['faceIds'] === undefined ? {} : { faceIds: record['faceIds'] }),
      })
    }
    if (edgeOffset !== alignedBuffer.byteLength) {
      throw new Error('edges 边点总数与 edgePointFloats 不匹配')
    }
    meta['edges'] = hydratedEdges
  }
}

export interface DecodedFrame {
  readonly meta: Record<string, unknown>
  readonly bin: Buffer
}

/** 增量流式 `BIOF` 帧解码器（处理分包与粘包）。 */
export class FrameStreamDecoder {
  #chunks: Buffer[] = []
  #totalBytes = 0
  readonly #maxFrameBytes: number

  constructor(maxFrameBytes = MAX_META_BYTES + MAX_BIN_BYTES) {
    this.#maxFrameBytes = maxFrameBytes
  }

  reset(): void {
    this.#chunks = []
    this.#totalBytes = 0
  }

  push(chunk: Buffer): DecodedFrame[] {
    if (chunk.byteLength === 0) return []
    this.#chunks.push(chunk)
    this.#totalBytes += chunk.byteLength
    if (this.#totalBytes > this.#maxFrameBytes) {
      throw new Error(`geom-sidecar 帧缓冲超过 ${this.#maxFrameBytes} 字节上限`)
    }

    const decoded: DecodedFrame[] = []
    while (this.#totalBytes >= FRAME_HEADER_LEN) {
      const merged = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks)
      if (this.#chunks.length > 1) this.#chunks = [merged]

      if (merged.toString('ascii', 0, 4) !== FRAME_MAGIC) {
        throw new Error(`geom-sidecar 帧头 magic 非法：${merged.toString('hex', 0, 4)}`)
      }
      if (merged[4] !== FRAME_VERSION) {
        throw new Error(`不支持的 geom-sidecar 帧版本：${String(merged[4])}`)
      }
      const metaLen = merged.readUInt32LE(8)
      const binLen = merged.readUInt32LE(12)
      if (metaLen === 0 || metaLen > MAX_META_BYTES) {
        throw new Error(`geom-sidecar 帧 metaLen=${metaLen} 越界`)
      }
      if (binLen > MAX_BIN_BYTES) {
        throw new Error(`geom-sidecar 帧 binLen=${binLen} 越界`)
      }
      const pad = align4Pad(metaLen)
      const frameBytes = FRAME_HEADER_LEN + metaLen + pad + binLen
      if (merged.byteLength < frameBytes) break

      const metaText = merged.toString('utf8', FRAME_HEADER_LEN, FRAME_HEADER_LEN + metaLen)
      const rawMeta: unknown = JSON.parse(metaText)
      if (rawMeta === null || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
        throw new Error('geom-sidecar 帧元数据必须是 JSON 对象')
      }
      const meta = rawMeta as Record<string, unknown>
      const binStart = FRAME_HEADER_LEN + metaLen + pad
      const bin = merged.subarray(binStart, binStart + binLen)
      if (binLen > 0 || meta['binaryMesh'] !== undefined) {
        hydrateBinaryMeshResponse(meta, bin)
      }

      const rest = merged.subarray(frameBytes)
      this.#chunks = rest.byteLength > 0 ? [rest] : []
      this.#totalBytes = rest.byteLength
      decoded.push({ meta, bin })
    }
    return decoded
  }
}
