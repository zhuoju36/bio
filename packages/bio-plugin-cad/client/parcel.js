import { t } from './i18n.js'
/**
 * 列式二进制编码（parcel）：JSON 之外的第二条通道。
 *
 * 为什么需要：8,000 个图元的 JSON 是 0.64 MB，解析时间大部分花在
 * 十进制文本 → f64 的转换上。列式编码直接传 f64 字节，跨语言只付
 * 一次内存拷贝。格式定义见 draft-rs 的 `parcel.rs`（两侧必须逐字节一致）。
 *
 * 这里只实现浏览器需要的两个方向：
 *  - `encodeEntities`：图元 → 请求体
 *  - `decodeBreak`：响应体 → `{ splits, skipped, intersections }`
 */

/** 图元种类编码（与 Rust 侧 `kind_code` 对齐）。 */
const KIND_CODES = {
  line: 0,
  circle: 1,
  arc: 2,
  polyline: 3,
  point: 4,
  text: 5,
  other: 6,
}
const KIND_NAMES = ['line', 'circle', 'arc', 'polyline', 'point', 'text', 'other']

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * 编码一批图元。
 *
 * @param entities `{ id, kind, layer, points }[]`
 * @returns Uint8Array（"DGP1"）
 */
export function encodeEntities(entities) {
  const layerIndex = new Map()
  const layers = []
  for (const entity of entities) {
    if (!layerIndex.has(entity.layer)) {
      layerIndex.set(entity.layer, layers.length)
      layers.push(entity.layer)
    }
  }
  const encodedLayers = layers.map((layer) => encoder.encode(layer))
  let coordinateCount = 0
  for (const entity of entities) coordinateCount += entity.points.length

  const size =
    4 +
    4 +
    4 +
    entities.length * (4 + 1 + 4) +
    (entities.length + 1) * 4 +
    coordinateCount * 8 +
    encodedLayers.reduce((sum, bytes) => sum + 2 + bytes.length, 0)

  const buffer = new ArrayBuffer(size)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  let offset = 0

  bytes.set([0x44, 0x47, 0x50, 0x31], 0) // "DGP1"
  offset = 4
  const writeU32 = (value) => {
    view.setUint32(offset, value, true)
    offset += 4
  }
  const writeU16 = (value) => {
    view.setUint16(offset, value, true)
    offset += 2
  }

  writeU32(entities.length)
  writeU32(layers.length)

  for (const entity of entities) writeU32(entity.id)
  for (const entity of entities) bytes[offset++] = KIND_CODES[entity.kind] ?? 6
  for (const entity of entities) writeU32(layerIndex.get(entity.layer))

  let cumulative = 0
  writeU32(0)
  for (const entity of entities) {
    cumulative += entity.points.length
    writeU32(cumulative)
  }
  for (const entity of entities) {
    for (const value of entity.points) {
      view.setFloat64(offset, value, true)
      offset += 8
    }
  }
  for (const layer of encodedLayers) {
    writeU16(layer.length)
    bytes.set(layer, offset)
    offset += layer.length
  }
  return bytes
}

/**
 * 解码"求交 + 切分"的结果。
 *
 * @param buffer ArrayBuffer 或 Uint8Array
 * @returns `{ splits: [{ sourceId, pieces: [{ kind, layer, points }] }], skipped, intersections }`
 */
export function decodeBreak(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes[0] !== 0x44 || bytes[1] !== 0x47 || bytes[2] !== 0x52 || bytes[3] !== 0x31) {
    throw new Error(t("cad.parcel.the-segmentation-result-is-not-in-dgr1-format"))
  }
  let offset = 4
  const readU32 = () => {
    const value = view.getUint32(offset, true)
    offset += 4
    return value
  }
  const readU16 = () => {
    const value = view.getUint16(offset, true)
    offset += 2
    return value
  }

  const intersections = readU32()
  const skipped = readU32()
  const splitCount = readU32()
  const layerCount = readU32()

  const headers = []
  let totalPieces = 0
  for (let index = 0; index < splitCount; index++) {
    const sourceId = readU32()
    const pieceCount = readU32()
    totalPieces += pieceCount
    headers.push({ sourceId, pieceCount })
  }

  const records = []
  let maxCoordinate = 0
  for (let index = 0; index < totalPieces; index++) {
    const kind = bytes[offset]
    offset += 1
    const layer = readU32()
    const start = readU32()
    const count = readU32()
    const id = readU32()
    maxCoordinate = Math.max(maxCoordinate, start + count)
    records.push({ kind, layer, start, count, id })
  }

  const coordinates = new Float64Array(maxCoordinate)
  for (let index = 0; index < maxCoordinate; index++) {
    coordinates[index] = view.getFloat64(offset, true)
    offset += 8
  }

  const layers = []
  for (let index = 0; index < layerCount; index++) {
    const length = readU16()
    layers.push(decoder.decode(bytes.subarray(offset, offset + length)))
    offset += length
  }

  const splits = []
  let cursor = 0
  for (const header of headers) {
    const pieces = []
    for (let index = 0; index < header.pieceCount; index++) {
      const record = records[cursor]
      cursor += 1
      pieces.push({
        kind: KIND_NAMES[record.kind] ?? 'other',
        layer: layers[record.layer] ?? '0',
        points: Array.from(coordinates.subarray(record.start, record.start + record.count)),
        ...(record.id === 0 ? {} : { id: record.id }),
      })
    }
    splits.push({ sourceId: header.sourceId, pieces })
  }

  return { splits, skipped, intersections }
}

/**
 * 解码"切分结果"（修剪 / 延伸的场景输出，DGS1）。
 *
 * @param buffer ArrayBuffer 或 Uint8Array
 * @returns `{ splits: [{ sourceId, pieces }], skipped }`
 */
export function decodeSplits(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes[0] !== 0x44 || bytes[1] !== 0x47 || bytes[2] !== 0x53 || bytes[3] !== 0x31) {
    throw new Error(t("cad.parcel.the-segmentation-result-is-not-in-dgs1-format"))
  }
  let offset = 4
  const readU32 = () => {
    const value = view.getUint32(offset, true)
    offset += 4
    return value
  }
  const readU16 = () => {
    const value = view.getUint16(offset, true)
    offset += 2
    return value
  }

  const skipped = readU32()
  const splitCount = readU32()
  const layerCount = readU32()

  const headers = []
  let totalPieces = 0
  for (let index = 0; index < splitCount; index++) {
    const sourceId = readU32()
    const pieceCount = readU32()
    totalPieces += pieceCount
    headers.push({ sourceId, pieceCount })
  }

  const records = []
  let maxCoordinate = 0
  for (let index = 0; index < totalPieces; index++) {
    const kind = bytes[offset]
    offset += 1
    const layer = readU32()
    const start = readU32()
    const count = readU32()
    const id = readU32()
    maxCoordinate = Math.max(maxCoordinate, start + count)
    records.push({ kind, layer, start, count, id })
  }

  const coordinates = new Float64Array(maxCoordinate)
  for (let index = 0; index < maxCoordinate; index++) {
    coordinates[index] = view.getFloat64(offset, true)
    offset += 8
  }

  const layers = []
  for (let index = 0; index < layerCount; index++) {
    const length = readU16()
    layers.push(decoder.decode(bytes.subarray(offset, offset + length)))
    offset += length
  }

  const splits = []
  let cursor = 0
  for (const header of headers) {
    const pieces = []
    for (let index = 0; index < header.pieceCount; index++) {
      const record = records[cursor]
      cursor += 1
      pieces.push({
        kind: KIND_NAMES[record.kind] ?? 'other',
        layer: layers[record.layer] ?? '0',
        points: Array.from(coordinates.subarray(record.start, record.start + record.count)),
        ...(record.id === 0 ? {} : { id: record.id }),
      })
    }
    splits.push({ sourceId: header.sourceId, pieces })
  }

  return { splits, skipped }
}
