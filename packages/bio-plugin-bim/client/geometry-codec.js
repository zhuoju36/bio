/**
 * `/api/ifc/geometry` 二进制容器的**客户端解码**（v1 + v2）。
 *
 * 服务端编码在 `packages/bio-plugin-ifc/src/geometry.ts`：
 *
 * - **v1** `BIFC1\n`：每页若干 chunk，payload 里每个 chunk 依次是
 *   positions / (可选) normals / indices；
 * - **v2** `BIFC2\n`（M2-A 契约，`merge=1&normals=0`）：整页合并成一份
 *   `positions(f32)` + `indices(u32)`，chunk 只声明各自在页 buffer 里的
 *   `vertexStart/vertexCount/indexStart/indexCount`，用于"面 → 构件"映射。
 *
 * 头布局两者相同：6 字节魔数 + uint32 LE metaLength + uint32 LE payloadLength，
 * 随后是 JSON 元数据、4 字节对齐填充、payload。
 *
 * 为什么解码器单独成模块：它是"纯字节 → 纯数据"，不 import three、不碰 DOM，
 * 可以在 Node 里用同格式的手工 buffer 单测（见 `client/geometry-codec.test.js`）。
 * 视口只负责把 `Float32Array` / `Uint32Array` 塞进 `BufferGeometry`。
 *
 * ## 兼容策略
 *
 * 客户端**不假设**服务端已经升级：同一段代码按魔数分流，旧服务端返回
 * BIFC1 时仍走旧路径（每 chunk 一个 mesh），新服务端返回 BIFC2 时走合并路径。
 * 这样 M2-A 客户端可以先于服务端落地，联调时不需要"版本开关"。
 */

/** 与服务端 v1 `IFC_GEOMETRY_MAGIC` 一致。 */
export const GEOMETRY_MAGIC = 'BIFC1\n'

/** M2-A 合并分页魔数（契约见任务说明；服务端落地后由它返回）。 */
export const GEOMETRY_MAGIC_V2 = 'BIFC2\n'

/** 容器头字节数：6 字节魔数 + 4 + 4（两版一致）。 */
export const GEOMETRY_HEADER_BYTES = 14

/** 解码失败（格式/长度/JSON/索引越界）。 */
export class GeometryDecodeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GeometryDecodeError'
  }
}

/**
 * 解码一页几何（自动识别 BIFC1 / BIFC2）。
 *
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {{
 *   format: 'BIFC1',
 *   meta: object,
 *   chunks: Array<{ elementId: string, positions: Float32Array, normals: Float32Array | null, indices: Uint32Array, color: readonly [number, number, number] | null }>,
 * } | {
 *   format: 'BIFC2',
 *   meta: object,
 *   positions: Float32Array,
 *   normals: Float32Array | null,
 *   indices: Uint32Array,
 *   vertexCount: number,
 *   indexCount: number,
 *   chunks: Array<{ elementId: string, vertexStart: number, vertexCount: number, indexStart: number, indexCount: number, color: readonly [number, number, number] | null }>,
 * }}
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
  if (magic === GEOMETRY_MAGIC_V2) return decodeV2Page(buffer, base, length)
  if (magic === GEOMETRY_MAGIC) return decodeV1Page(buffer, base, length)

  throw new GeometryDecodeError(
    `不是 BiO IFC 几何容器：魔数是 ${JSON.stringify(magic)}，期望 ` +
      `${JSON.stringify(GEOMETRY_MAGIC)} 或 ${JSON.stringify(GEOMETRY_MAGIC_V2)}。` +
      '请确认服务端与客户端版本一致。',
  )
}

/** v1：每 chunk 独立 positions/normals/indices。 */
function decodeV1Page(buffer, base, length) {
  const { view, metaLength, payloadLength, metaStart, payloadStart } = readHeader(buffer, base, length)
  const meta = readMeta(buffer, base, length, metaLength, metaStart, payloadStart, payloadLength)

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
      color: readColor(chunkMeta.color),
    }
  })
  if (cursor - (base + payloadStart) !== payloadLength) {
    throw new GeometryDecodeError(
      `IFC 几何 payload 长度对不上：元数据合计 ${cursor - (base + payloadStart)} 字节，头声明 ${payloadLength} 字节。`,
    )
  }

  return { format: 'BIFC1', meta, chunks }
}

/**
 * v2：整页一份 positions + indices；chunk 元数据只给区间。
 *
 * `hasNormals` 目前契约要求 false（服务端用 normals=0，客户端平直着色）。
 * 若将来服务端开启法线，payload 按 positions → normals → indices 排列；
 * 这里按同一布局解码，避免格式升级时客户端只能报"长度对不上"。
 */
function decodeV2Page(buffer, base, length) {
  const { metaLength, payloadLength, metaStart, payloadStart } = readHeader(buffer, base, length)
  const meta = readMeta(buffer, base, length, metaLength, metaStart, payloadStart, payloadLength)
  if (meta.format !== undefined && meta.format !== 'BIFC2') {
    throw new GeometryDecodeError(
      `BIFC2 容器的元数据 format 是 ${JSON.stringify(meta.format)}，期望 "BIFC2"。`,
    )
  }

  let vertexCount = 0
  let indexCount = 0
  const chunks = meta.chunks.map((chunkMeta, index) => {
    if (chunkMeta === null || typeof chunkMeta !== 'object') {
      throw new GeometryDecodeError(`第 ${index} 个 chunk 的元数据不是对象。`)
    }
    const vertexStart = readCount(chunkMeta.vertexStart, index, 'vertexStart')
    const chunkVertexCount = readCount(chunkMeta.vertexCount, index, 'vertexCount')
    const indexStart = readCount(chunkMeta.indexStart, index, 'indexStart')
    const chunkIndexCount = readCount(chunkMeta.indexCount, index, 'indexCount')
    vertexCount = Math.max(vertexCount, vertexStart + chunkVertexCount)
    indexCount = Math.max(indexCount, indexStart + chunkIndexCount)
    return {
      elementId: String(chunkMeta.elementId),
      vertexStart,
      vertexCount: chunkVertexCount,
      indexStart,
      indexCount: chunkIndexCount,
      // storeyId 不在当前 v2 契约的必填字段里，但服务端如果按楼层合并
      // （任务里的"合并页带 storeyId"），这里原样透传，楼层过滤可直接用。
      ...(typeof chunkMeta.storeyId === 'string' ? { storeyId: chunkMeta.storeyId } : {}),
      color: readColor(chunkMeta.color),
    }
  })

  const hasNormals = meta.hasNormals === true
  // 顶点数 × 3 分量 × 4 字节（法线再来一份）+ 索引数 × 4 字节。
  const expected = vertexCount * 3 * 4 * (hasNormals ? 2 : 1) + indexCount * 4
  if (payloadLength !== expected) {
    throw new GeometryDecodeError(
      `BIFC2 payload 长度对不上：头声明 ${payloadLength} 字节，按 ` +
        `${vertexCount} 顶点${hasNormals ? '（含法线）' : ''} + ${indexCount} 索引应为 ${expected} 字节。`,
    )
  }

  let cursor = base + payloadStart
  const positions = new Float32Array(buffer, cursor, vertexCount * 3)
  cursor += vertexCount * 3 * 4
  const normals = hasNormals ? new Float32Array(buffer, cursor, vertexCount * 3) : null
  if (hasNormals) cursor += vertexCount * 3 * 4
  const indices = new Uint32Array(buffer, cursor, indexCount)

  // 合并页的索引必须落在本页 positions 内；越界说明服务端按"全局顶点号"
  // 写了索引而客户端按"页内顶点号"渲染——这类版本错位越早报越好。
  let maxIndex = -1
  for (let index = 0; index < indexCount; index += 1) {
    const value = indices[index]
    if (value > maxIndex) maxIndex = value
  }
  if (maxIndex >= vertexCount) {
    throw new GeometryDecodeError(
      `BIFC2 索引越界：最大索引 ${maxIndex}，本页只有 ${vertexCount} 个顶点。` +
        '请确认服务端把每页索引重定位到页内顶点号。',
    )
  }

  return {
    format: 'BIFC2',
    meta,
    positions,
    normals,
    indices,
    vertexCount,
    indexCount,
    chunks,
  }
}

function readHeader(buffer, base, length) {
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
  return { view, metaLength, payloadLength, metaStart, payloadStart }
}

function readMeta(buffer, base, length, metaLength, metaStart, payloadStart, payloadLength) {
  if (payloadStart > length) {
    throw new GeometryDecodeError('IFC 几何元数据长度超过容器长度。')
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
  if (payloadLength < 0) throw new GeometryDecodeError('IFC 几何 payload 长度为负。')
  return meta
}

function readCount(value, index, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new GeometryDecodeError(`第 ${index} 个 chunk 的 ${field} 不是非负整数：${JSON.stringify(value)}`)
  }
  return value
}

function readColor(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  return [Number(value[0]), Number(value[1]), Number(value[2])]
}

function copyBuffer(bytes) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}
