/**
 * glTF 2.0 / GLB → ArchDocument v5。
 *
 * 支持范围（M6）：
 *  - 容器：GLB（magic `glTF`）与 glTF JSON + 内嵌 base64 `data:` buffer；
 *  - 几何：TRIANGLES primitive → `ms-N` 网格；POINTS → `pt-N` 点；
 *    LINES → `nurbs-curve`：导出时写进 `extras.bio.primitive` 的派生提示优先
 *    （Bio→Bio 往返按构造器精确重建线/折线/圆/弧/椭圆/样条）；没有提示的
 *    LINES（外部文件）才按顶点拓扑还原成 line/polyline——曲线统一后文档只有
 *    `nurbs-curve` 一种曲线；
 *  - 图层：导出时写在 `scenes[].extras.bio.layers` 的图层表原样恢复，
 *    没有则全部进默认图层 `ly-1`；
 *  - 单位：glTF 规范本身是米；`asset.extras.bio.units` 非米时显式告警，
 *    不静默缩放（ArchDocument 只允许米）。
 *
 * 拓扑判定（LINES）是这里唯一的启发式：按**端点坐标**把线段连成图，只有
 * “一条链”或“一个环”才还原成折线；分叉/重复边无法确定先后顺序时告警并退化成
 * 独立线段，绝不猜一个可能改变几何的连接顺序。还原后的曲线一律经
 * `lineToNurbs` / `polylineToNurbs` 写成精确 NURBS，不再造旧 line/polyline kind。
 */

import {
  ARCH_DOCUMENT_VERSION,
  curveShapeFromPrimitiveInput,
  lineCurveShape,
  polylineCurveShape,
  GEO_MESH_MAX_BYTES,
  arcToNurbs,
  circleToNurbs,
  ellipseToNurbs,
  encodeMesh,
  lineToNurbs,
  polylineToNurbs,
  splineToNurbs,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCounters,
  GeoCurvePrimitiveInput,
  GeoCurveShape,
  GeoLayerId,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoPointDef,
  GeoStyle,
  LayerDef,
  Vec3,
} from '@building-in-one/bio-geo'

import { decodeBase64 } from './base64.ts'
import { linearRgbaToHex } from './color.ts'
import { BioGltfError } from './types.ts'
import type { ImportGltfResult } from './types.ts'

/** 默认容差（米）：与 `emptyArchDocument` 一致。 */
const DEFAULT_TOLERANCE = 1e-6
const DEFAULT_LAYER_ID: GeoLayerId = 'ly-1'
const LAYER_NAME_MAX_LENGTH = 64
const LAYER_ID_PATTERN = /^ly-[1-9]\d*$/
/** 与 bio-geo 校验器一致：图层名不允许控制字符。 */
const LAYER_NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/

/** glTF primitive 模式。 */
const MODE_POINTS = 0
const MODE_LINES = 1
const MODE_TRIANGLES = 4

/** 组件类型：本包导入时接受的索引类型 + 位置/法向类型。 */
const COMPONENT_UNSIGNED_BYTE = 5121
const COMPONENT_UNSIGNED_SHORT = 5123
const COMPONENT_UNSIGNED_INT = 5125
const COMPONENT_FLOAT = 5126
const INDEX_COMPONENT_TYPES = [
  COMPONENT_UNSIGNED_BYTE,
  COMPONENT_UNSIGNED_SHORT,
  COMPONENT_UNSIGNED_INT,
] as const

/** 防止恶意/损坏文件让节点遍历爆栈或无限循环。 */
const MAX_NODE_DEPTH = 64

/*
 * 全局资源预算（P322）。
 *
 * glTF 允许同一个节点被多个父节点引用（合法的"实例"），但恶意文件可以把它
 * 做成菱形 DAG：每层 2 个 child、深度 64，展开次数是 2^64。递归本身有深度
 * 上限，却防不住宽度/重复实例的指数放大，所以再加四个**全局**预算：
 *
 *  - 节点展开次数：把实例展开的总量压到常数；
 *  - 累计顶点数：同一 accessor 可被任意多个节点复用，单对象 16 MB 上限
 *    并不能限制总量；
 *  - 对象总数 + 点对象数：MODE_POINTS 一条索引就能造一个对象，放大比约
 *    1 B : 1 个对象，是典型的"小输入大内存"。
 *
 * 命中后**告警并停止继续放大**，不抛异常（与其它坏 primitive 的处理一致），
 * 已导入的前缀仍然是完整、可校验的文档。
 */
const MAX_NODE_EXPANSIONS = 100_000
const MAX_TOTAL_VERTICES = 1_000_000
const MAX_TOTAL_OBJECTS = 50_000
const MAX_POINT_OBJECTS = 20_000

// ---------------------------------------------------------------------------
// 基础判断
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 非负整数且落在 `[0, length)`；否则 `undefined`。 */
function readIndex(value: unknown, length: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= length) {
    return undefined
  }
  return value
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readName(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

// ---------------------------------------------------------------------------
// 容器解析（GLB / JSON）
// ---------------------------------------------------------------------------

interface GltfContainer {
  readonly json: Record<string, unknown>
  readonly binary: Uint8Array | undefined
}

const GLB_MAGIC = 0x46546c67 // 'glTF'（小端）
const GLB_JSON_CHUNK = 0x4e4f534a // 'JSON'
const GLB_BIN_CHUNK = 0x004e4942 // 'BIN\0'

/** 字节 → GLB 或 glTF JSON；结构不合法抛 `bio-gltf-invalid`。 */
function parseContainer(bytes: Uint8Array): GltfContainer {
  if (bytes.length >= 4) {
    const magicView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (magicView.getUint32(0, true) === GLB_MAGIC) return parseGlb(bytes)
  }
  return parseJsonDocument(bytes)
}

function parseGlb(bytes: Uint8Array): GltfContainer {
  if (bytes.length < 12) {
    throw new BioGltfError('bio-gltf-invalid', 'GLB 头部不完整：至少需要 12 字节')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint32(4, true)
  if (version !== 2) {
    throw new BioGltfError('bio-gltf-invalid', `不支持的 GLB 版本 ${version}；bio-gltf 只支持 glTF 2.0`)
  }
  const declaredLength = view.getUint32(8, true)
  if (declaredLength < 12) {
    throw new BioGltfError('bio-gltf-invalid', `GLB 头部声明的总长度 ${declaredLength} 小于 12 字节`)
  }
  if (declaredLength > bytes.length) {
    throw new BioGltfError(
      'bio-gltf-invalid',
      `GLB 被截断：头部声明 ${declaredLength} 字节，实际只有 ${bytes.length} 字节`,
    )
  }

  let offset = 12
  let jsonBytes: Uint8Array | undefined
  let binary: Uint8Array | undefined
  while (offset + 8 <= declaredLength) {
    const chunkLength = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    if (dataStart + chunkLength > declaredLength) {
      throw new BioGltfError(
        'bio-gltf-invalid',
        `GLB chunk 越界：offset ${offset} 声明 ${chunkLength} 字节，超出文件总长 ${declaredLength}`,
      )
    }
    const data = bytes.subarray(dataStart, dataStart + chunkLength)
    if (chunkType === GLB_JSON_CHUNK) {
      if (jsonBytes !== undefined) {
        throw new BioGltfError('bio-gltf-invalid', 'GLB 里出现了多个 JSON chunk')
      }
      jsonBytes = data
    } else if (chunkType === GLB_BIN_CHUNK) {
      if (binary === undefined) binary = data
    }
    offset = dataStart + chunkLength
  }
  if (jsonBytes === undefined) {
    throw new BioGltfError('bio-gltf-invalid', 'GLB 缺少 JSON chunk（第一个 chunk 必须是 JSON）')
  }
  const json = parseJsonText(new TextDecoder().decode(jsonBytes))
  return { json, binary }
}

function parseJsonDocument(bytes: Uint8Array): GltfContainer {
  const text = new TextDecoder().decode(bytes).trim()
  if (text.length === 0) {
    throw new BioGltfError('bio-gltf-invalid', '输入为空：既不是 GLB，也不是 glTF JSON')
  }
  return { json: parseJsonText(text), binary: undefined }
}

/** JSON 文本 → 已校验的 glTF 2.0 根对象。 */
function parseJsonText(text: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new BioGltfError('bio-gltf-invalid', `字节不是 GLB（缺少 glTF magic），也不是合法 JSON：${detail}`)
  }
  return assertGltfJson(parsed)
}

function assertGltfJson(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new BioGltfError('bio-gltf-invalid', 'glTF 根节点必须是 JSON 对象')
  }
  const asset = value['asset']
  if (!isRecord(asset)) {
    throw new BioGltfError('bio-gltf-invalid', '不是 glTF 2.0：缺少 asset 字段')
  }
  const version = asset['version']
  if (typeof version !== 'string' || !version.startsWith('2')) {
    throw new BioGltfError(
      'bio-gltf-invalid',
      `不是 glTF 2.0：asset.version 是 ${JSON.stringify(version)}；只支持 2.x`,
    )
  }
  return value
}

// ---------------------------------------------------------------------------
// buffer / accessor
// ---------------------------------------------------------------------------

/** 解出所有 buffers；外部 `.bin` URI 无法在本包内读取，直接硬失败。 */
function resolveBuffers(json: Record<string, unknown>, binary: Uint8Array | undefined): Uint8Array[] {
  const rawBuffers = json['buffers']
  if (rawBuffers === undefined) return []
  if (!Array.isArray(rawBuffers)) {
    throw new BioGltfError('bio-gltf-invalid', 'glTF 的 buffers 必须是数组')
  }
  return rawBuffers.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new BioGltfError('bio-gltf-invalid', `buffers[${index}] 必须是对象`)
    }
    // P322：byteLength 必须是**非负整数**。负数会被 subarray(0, n) 当成
    // "从尾部倒数"，静默读错区间；小数则让长度校验失真。
    const rawByteLength = entry['byteLength']
    let byteLength: number | undefined
    if (rawByteLength !== undefined) {
      byteLength = readFiniteNumber(rawByteLength)
      if (byteLength === undefined) {
        throw new BioGltfError(
          'bio-gltf-invalid',
          `buffers[${index}].byteLength 必须是有限数值（收到 ${JSON.stringify(rawByteLength)}）`,
        )
      }
      if (!Number.isInteger(byteLength) || byteLength < 0) {
        throw new BioGltfError(
          'bio-gltf-invalid',
          `buffers[${index}].byteLength 必须是非负整数（收到 ${String(byteLength)}）`,
        )
      }
    }
    const uri = entry['uri']
    let bytes: Uint8Array
    if (typeof uri === 'string') {
      bytes = decodeDataUri(uri, index)
    } else if (uri !== undefined) {
      throw new BioGltfError('bio-gltf-invalid', `buffers[${index}].uri 必须是字符串`)
    } else {
      if (index !== 0 || binary === undefined) {
        throw new BioGltfError(
          'bio-gltf-invalid',
          `buffers[${index}] 没有 uri，但 GLB 里没有对应的 BIN chunk`,
        )
      }
      bytes = binary
    }
    if (byteLength !== undefined && byteLength > bytes.length) {
      throw new BioGltfError(
        'bio-gltf-invalid',
        `buffers[${index}] 声明 ${byteLength} 字节，实际只有 ${bytes.length} 字节`,
      )
    }
    return byteLength === undefined ? bytes : bytes.subarray(0, byteLength)
  })
}

function decodeDataUri(uri: string, bufferIndex: number): Uint8Array {
  if (!uri.startsWith('data:')) {
    throw new BioGltfError(
      'bio-gltf-invalid',
      `buffers[${bufferIndex}] 使用外部 URI（${uri.slice(0, 40)}…）；` +
        'bio-gltf 只支持 GLB BIN chunk 与内嵌 base64 data URI，请先把 .bin 内嵌进文件',
    )
  }
  const comma = uri.indexOf(',')
  if (comma < 0) {
    throw new BioGltfError('bio-gltf-invalid', `buffers[${bufferIndex}] 的 data URI 缺少逗号分隔符`)
  }
  const meta = uri.slice('data:'.length, comma)
  if (!meta.split(';').includes('base64')) {
    throw new BioGltfError(
      'bio-gltf-invalid',
      `buffers[${bufferIndex}] 的 data URI 不是 base64 编码；bio-gltf 不接受百分号转义的二进制`,
    )
  }
  const bytes = decodeBase64(uri.slice(comma + 1))
  if (bytes === undefined) {
    throw new BioGltfError('bio-gltf-invalid', `buffers[${bufferIndex}] 的 base64 无法解码`)
  }
  return bytes
}

interface AccessorRequest {
  readonly type: 'VEC3' | 'SCALAR'
  readonly componentTypes: readonly number[]
}

interface AccessorValues {
  readonly values: number[]
  readonly count: number
}

interface AccessorLayout {
  readonly byteOffset: number
  readonly viewOffset: number
  readonly viewLength: number
  readonly stride: number
  readonly componentSize: number
  readonly componentCount: number
  readonly count: number
  readonly buffer: Uint8Array
}

function componentSizeOf(componentType: number): number | undefined {
  switch (componentType) {
    case COMPONENT_UNSIGNED_BYTE:
      return 1
    case COMPONENT_UNSIGNED_SHORT:
      return 2
    case COMPONENT_UNSIGNED_INT:
    case COMPONENT_FLOAT:
      return 4
    default:
      return undefined
  }
}

function componentCountOf(type: string): number | undefined {
  if (type === 'SCALAR') return 1
  if (type === 'VEC3') return 3
  return undefined
}

/**
 * 读取一个 accessor 的逐分量数值。
 *
 * 返回 `undefined` 表示“不可读”（越界、sparse、组件类型/type 不符、bufferView
 * 缺失等）——调用方据此告警并跳过 primitive，而不是让坏文件中断整份导入。
 */
function readAccessor(
  json: Record<string, unknown>,
  buffers: readonly Uint8Array[],
  accessorIndex: unknown,
  request: AccessorRequest,
): AccessorValues | undefined {
  const accessors = arrayOf(json['accessors'])
  const index = readIndex(accessorIndex, accessors.length)
  if (index === undefined) return undefined
  const accessor = accessors[index]
  if (!isRecord(accessor)) return undefined
  if (accessor['sparse'] !== undefined) return undefined

  const componentType = accessor['componentType']
  if (typeof componentType !== 'number' || !request.componentTypes.includes(componentType)) {
    return undefined
  }
  const componentSize = componentSizeOf(componentType)
  if (componentSize === undefined) return undefined
  if (accessor['type'] !== request.type) return undefined
  const componentCount = componentCountOf(request.type)
  if (componentCount === undefined) return undefined

  const count = accessor['count']
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return undefined
  const accessorOffset = readFiniteNumber(accessor['byteOffset']) ?? 0
  if (!Number.isInteger(accessorOffset) || accessorOffset < 0) return undefined

  const bufferViews = arrayOf(json['bufferViews'])
  const bufferViewIndex = readIndex(accessor['bufferView'], bufferViews.length)
  if (bufferViewIndex === undefined) return undefined
  const bufferView = bufferViews[bufferViewIndex]
  if (!isRecord(bufferView)) return undefined
  const bufferIndex = readIndex(bufferView['buffer'], buffers.length)
  if (bufferIndex === undefined) return undefined
  const buffer = buffers[bufferIndex]
  if (buffer === undefined) return undefined
  const viewOffset = readFiniteNumber(bufferView['byteOffset']) ?? 0
  const viewLength = readFiniteNumber(bufferView['byteLength'])
  if (!Number.isInteger(viewOffset) || viewOffset < 0) return undefined
  if (viewLength === undefined || !Number.isInteger(viewLength) || viewLength < 0) return undefined

  const elementSize = componentSize * componentCount
  const byteStride = bufferView['byteStride']
  let stride = elementSize
  if (byteStride !== undefined) {
    if (typeof byteStride !== 'number' || !Number.isInteger(byteStride) || byteStride < elementSize) {
      return undefined
    }
    stride = byteStride
  }
  if (viewOffset + viewLength > buffer.length) return undefined

  if (count > 0) {
    const lastEnd = accessorOffset + (count - 1) * stride + elementSize
    if (lastEnd > viewLength) return undefined
  } else if (accessorOffset > viewLength) {
    return undefined
  }

  const layout: AccessorLayout = {
    byteOffset: accessorOffset,
    viewOffset,
    viewLength,
    stride,
    componentSize,
    componentCount,
    count,
    buffer,
  }
  return { values: readAccessorValues(layout, componentType), count }
}

function readAccessorValues(layout: AccessorLayout, componentType: number): number[] {
  const values: number[] = []
  const view = new DataView(layout.buffer.buffer, layout.buffer.byteOffset, layout.buffer.byteLength)
  for (let index = 0; index < layout.count; index += 1) {
    for (let component = 0; component < layout.componentCount; component += 1) {
      const offset =
        layout.viewOffset + layout.byteOffset + index * layout.stride + component * layout.componentSize
      values.push(readComponent(view, offset, componentType))
    }
  }
  return values
}

function readComponent(view: DataView, offset: number, componentType: number): number {
  switch (componentType) {
    case COMPONENT_UNSIGNED_BYTE:
      return view.getUint8(offset)
    case COMPONENT_UNSIGNED_SHORT:
      return view.getUint16(offset, true)
    case COMPONENT_UNSIGNED_INT:
      return view.getUint32(offset, true)
    case COMPONENT_FLOAT:
      return view.getFloat32(offset, true)
    default:
      return Number.NaN
  }
}

// ---------------------------------------------------------------------------
// 节点变换（glTF 的 TRS / matrix 统一烘焙到几何坐标）
// ---------------------------------------------------------------------------

type Mat4 = readonly number[]

const IDENTITY_MATRIX: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function mat4Multiply(left: Mat4, right: Mat4): Mat4 {
  const result = new Array<number>(16).fill(0)
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) {
        sum += (left[k * 4 + row] ?? 0) * (right[column * 4 + k] ?? 0)
      }
      result[column * 4 + row] = sum
    }
  }
  return result
}

function isIdentityMatrix(matrix: Mat4): boolean {
  for (let index = 0; index < 16; index += 1) {
    const expected = index % 5 === 0 ? 1 : 0
    if (Math.abs((matrix[index] ?? 0) - expected) > 1e-12) return false
  }
  return true
}

function readNumberArray(
  value: unknown,
  length: number,
  label: string,
  warnings: string[],
): number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length !== length) {
    warnings.push(`${label} 必须是 ${length} 个数字，已按默认值处理`)
    return undefined
  }
  const numbers: number[] = []
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      warnings.push(`${label} 含非有限数字，已按默认值处理`)
      return undefined
    }
    numbers.push(entry)
  }
  return numbers
}

/** 节点的局部矩阵：`matrix` 优先，其次 T·R·S；无效字段告警后退回单位阵。 */
function localMatrixOf(node: Record<string, unknown>, label: string, warnings: string[]): Mat4 {
  const matrix = readNumberArray(node['matrix'], 16, `${label} 的 matrix`, warnings)
  if (matrix !== undefined) {
    if (node['translation'] !== undefined || node['rotation'] !== undefined || node['scale'] !== undefined) {
      warnings.push(`${label} 同时写了 matrix 与 TRS；按 glTF 规范以 matrix 为准`)
    }
    return matrix
  }

  const translation = readNumberArray(node['translation'], 3, `${label} 的 translation`, warnings) ?? [0, 0, 0]
  const rotation = readNumberArray(node['rotation'], 4, `${label} 的 rotation`, warnings) ?? [0, 0, 0, 1]
  const scale = readNumberArray(node['scale'], 3, `${label} 的 scale`, warnings) ?? [1, 1, 1]

  const [tx = 0, ty = 0, tz = 0] = translation
  const [qx = 0, qy = 0, qz = 0, qw = 1] = rotation
  const [sx = 1, sy = 1, sz = 1] = scale

  // glTF 四元数是 (x,y,z,w)，矩阵列主序：m[col*4+row] = T·R·S。
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx,
    2 * (qx * qy + qz * qw) * sx,
    2 * (qx * qz - qy * qw) * sx,
    0,
    2 * (qx * qy - qz * qw) * sy,
    (1 - 2 * (qx * qx + qz * qz)) * sy,
    2 * (qy * qz + qx * qw) * sy,
    0,
    2 * (qx * qz + qy * qw) * sz,
    2 * (qy * qz - qx * qw) * sz,
    (1 - 2 * (qx * qx + qy * qy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ]
}

function transformPoint(matrix: Mat4, point: Vec3): Vec3 {
  const [x, y, z] = point
  return [
    (matrix[0] ?? 0) * x + (matrix[4] ?? 0) * y + (matrix[8] ?? 0) * z + (matrix[12] ?? 0),
    (matrix[1] ?? 0) * x + (matrix[5] ?? 0) * y + (matrix[9] ?? 0) * z + (matrix[13] ?? 0),
    (matrix[2] ?? 0) * x + (matrix[6] ?? 0) * y + (matrix[10] ?? 0) * z + (matrix[14] ?? 0),
  ]
}

/**
 * 法向变换：用 3×3 的**余子式矩阵**（= 逆转置 × det）再归一化。
 *
 * 只关心方向时不需要除以行列式；非均匀缩放下直接用矩阵乘会歪，必须用逆转置。
 */
function transformNormal(matrix: Mat4, normal: Vec3): Vec3 | undefined {
  const a00 = matrix[0] ?? 0
  const a01 = matrix[4] ?? 0
  const a02 = matrix[8] ?? 0
  const a10 = matrix[1] ?? 0
  const a11 = matrix[5] ?? 0
  const a12 = matrix[9] ?? 0
  const a20 = matrix[2] ?? 0
  const a21 = matrix[6] ?? 0
  const a22 = matrix[10] ?? 0

  const c00 = a11 * a22 - a12 * a21
  const c01 = -(a10 * a22 - a12 * a20)
  const c02 = a10 * a21 - a11 * a20
  const c10 = -(a01 * a22 - a02 * a21)
  const c11 = a00 * a22 - a02 * a20
  const c12 = -(a00 * a21 - a01 * a20)
  const c20 = a01 * a12 - a02 * a11
  const c21 = -(a00 * a12 - a02 * a10)
  const c22 = a00 * a11 - a01 * a10

  const [x, y, z] = normal
  const transformed: Vec3 = [
    c00 * x + c01 * y + c02 * z,
    c10 * x + c11 * y + c12 * z,
    c20 * x + c21 * y + c22 * z,
  ]
  const length = Math.hypot(...transformed)
  if (!Number.isFinite(length) || length <= 0) return undefined
  return [transformed[0] / length, transformed[1] / length, transformed[2] / length]
}

// ---------------------------------------------------------------------------
// 图层 extras
// ---------------------------------------------------------------------------

interface LayerSet {
  readonly layers: LayerDef[]
  readonly currentLayerId: GeoLayerId
  readonly ids: ReadonlySet<GeoLayerId>
}

function defaultLayers(): LayerSet {
  const layer: LayerDef = {
    id: DEFAULT_LAYER_ID,
    name: '默认图层',
    visible: true,
    locked: false,
    order: 0,
  }
  return { layers: [layer], currentLayerId: layer.id, ids: new Set([layer.id]) }
}

/** 取 `record.extras.bio`；没有则 `undefined`。 */
function bioOf(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  const extras = value['extras']
  if (!isRecord(extras)) return undefined
  const bio = extras['bio']
  return isRecord(bio) ? bio : undefined
}

/** 选中场景（`json.scene`，越界回退 0）。 */
function selectedScene(json: Record<string, unknown>): Record<string, unknown> | undefined {
  const scenes = arrayOf(json['scenes'])
  if (scenes.length === 0) return undefined
  const rawIndex = json['scene']
  const index =
    typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < scenes.length
      ? rawIndex
      : 0
  const scene = scenes[index]
  return isRecord(scene) ? scene : undefined
}

function findLayersBio(
  json: Record<string, unknown>,
  scene: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const candidates = [scene, arrayOf(json['scenes'])[0], json, json['asset']]
  for (const candidate of candidates) {
    const bio = bioOf(candidate)
    if (bio !== undefined && bio['layers'] !== undefined) return bio
  }
  return undefined
}

/** 图层 extras → 合法 LayerDef；坏字段逐条告警并就地清洗（不能污染整份文档）。 */
function restoreLayers(json: Record<string, unknown>, scene: Record<string, unknown> | undefined, warnings: string[]): LayerSet {
  const bio = findLayersBio(json, scene)
  const rawLayers = bio === undefined ? undefined : bio['layers']
  if (rawLayers === undefined) return defaultLayers()
  if (!Array.isArray(rawLayers)) {
    warnings.push('extras.bio.layers 不是数组，已全部放入默认图层')
    return defaultLayers()
  }
  if (rawLayers.length === 0) {
    warnings.push('extras.bio.layers 是空数组，已补默认图层 ly-1')
    return defaultLayers()
  }

  const usedIds = new Set<string>()
  const usedNames = new Set<string>()
  const pending: { layer: LayerDef; parentId?: unknown }[] = []

  const nextLayerId = (): string => {
    let number = 1
    while (usedIds.has(`ly-${number}`)) number += 1
    return `ly-${number}`
  }

  for (let index = 0; index < rawLayers.length; index += 1) {
    const entry = rawLayers[index]
    if (!isRecord(entry)) {
      warnings.push(`extras.bio.layers[${index}] 不是对象，已跳过该层`)
      continue
    }
    let id: string
    const rawId = entry['id']
    if (typeof rawId === 'string' && LAYER_ID_PATTERN.test(rawId) && !usedIds.has(rawId)) {
      id = rawId
    } else {
      id = nextLayerId()
      warnings.push(`extras.bio.layers[${index}] 的 id 无效或重复，已改用 ${id}`)
    }
    usedIds.add(id)

    const rawName = entry['name']
    let name =
      typeof rawName === 'string'
        ? rawName.replace(LAYER_NAME_CONTROL_PATTERN, '').trim()
        : ''
    if (name.length === 0) {
      name = `图层 ${id.slice('ly-'.length)}`
      warnings.push(`extras.bio.layers[${index}] 的名称为空，已改用「${name}」`)
    }
    if (name.length > LAYER_NAME_MAX_LENGTH) {
      name = name.slice(0, LAYER_NAME_MAX_LENGTH)
      warnings.push(`extras.bio.layers[${index}] 的名称超过 ${LAYER_NAME_MAX_LENGTH} 字符，已截断`)
    }
    // 不区分大小写唯一：冲突时加 " (2)" 后缀。
    if (usedNames.has(name.toLowerCase())) {
      const base = name
      let suffix = 2
      while (usedNames.has(`${base} (${suffix})`.toLowerCase())) suffix += 1
      const suffixText = ` (${suffix})`
      name = `${base.slice(0, LAYER_NAME_MAX_LENGTH - suffixText.length)}${suffixText}`
      warnings.push(`图层名称「${base}」重复，已改为「${name}」`)
    }
    usedNames.add(name.toLowerCase())

    let color: string | undefined
    const rawColor = entry['color']
    if (typeof rawColor === 'string' && HEX_COLOR_PATTERN.test(rawColor)) {
      color = rawColor
    } else if (rawColor !== undefined) {
      warnings.push(`图层「${name}」的颜色不是 #RRGGBB，已忽略`)
    }

    const order =
      typeof entry['order'] === 'number' && Number.isInteger(entry['order'])
        ? entry['order']
        : index

    const layer: LayerDef = {
      id,
      name,
      visible: entry['visible'] !== false,
      locked: entry['locked'] === true,
      order,
    }
    if (color !== undefined) layer.color = color
    pending.push({ layer, parentId: entry['parentId'] })
  }

  if (pending.length === 0) return defaultLayers()

  // 父引用第二遍处理：父必须存在、不能自指、不能成环；否则降为根图层。
  const byId = new Map(pending.map((item) => [item.layer.id, item.layer]))
  for (const item of pending) {
    const parentId = item.parentId
    if (typeof parentId !== 'string') continue
    if (parentId === item.layer.id || !byId.has(parentId)) {
      warnings.push(`图层「${item.layer.name}」的父图层 ${parentId} 不存在，已作为根图层`)
      continue
    }
    const seen = new Set<string>([item.layer.id])
    let cursor: string | undefined = parentId
    let cycle = false
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        cycle = true
        break
      }
      seen.add(cursor)
      cursor = byId.get(cursor)?.parentId
    }
    if (cycle) {
      warnings.push(`图层「${item.layer.name}」的父图层 ${parentId} 会形成环，已作为根图层`)
      continue
    }
    item.layer.parentId = parentId
  }

  const layers = pending.map((item) => item.layer)
  const rawCurrent = bio === undefined ? undefined : bio['currentLayerId']
  const currentLayerId =
    typeof rawCurrent === 'string' && layers.some((layer) => layer.id === rawCurrent)
      ? rawCurrent
      : (layers[0]?.id ?? DEFAULT_LAYER_ID)
  return {
    layers,
    currentLayerId,
    ids: new Set(layers.map((layer) => layer.id)),
  }
}

// ---------------------------------------------------------------------------
// 导入上下文与对象构造
// ---------------------------------------------------------------------------

interface ImportContext {
  readonly json: Record<string, unknown>
  readonly buffers: readonly Uint8Array[]
  readonly warnings: string[]
  readonly layers: LayerSet
  readonly defaultLayerId: GeoLayerId
  readonly objects: GeoObjectDef[]
  readonly counters: GeoCounters
  readonly unknownLayerIds: Set<string>
  readonly nodes: readonly unknown[]
  readonly meshes: readonly unknown[]
  readonly materials: readonly unknown[]
  /** P322：全局展开/顶点/对象预算的当前用量。 */
  nodeExpansions: number
  totalVertices: number
  pointObjects: number
  /** 同一类预算只告警一次，避免恶意文件刷出上万条 warning。 */
  readonly budgetWarnings: Set<string>
}

/** 预算告警去重：只记第一次；返回 true 表示这是第一次（应当 push）。 */
function warnBudgetOnce(context: ImportContext, key: string, message: string): void {
  if (context.budgetWarnings.has(key)) return
  context.budgetWarnings.add(key)
  context.warnings.push(message)
}

function attachStyle<T extends object>(
  object: T,
  style: GeoStyle | undefined,
): T & { style?: GeoStyle } {
  // exactOptionalPropertyTypes 下不能把 style: undefined 写进对象；只在有值时添加。
  return style === undefined ? object : { ...object, style }
}

function styleWithColor(color: string | undefined): GeoStyle | undefined {
  return color === undefined ? undefined : { color }
}

function resolveLayerId(context: ImportContext, rawLayerId: unknown): GeoLayerId {
  if (typeof rawLayerId === 'string' && context.layers.ids.has(rawLayerId)) return rawLayerId
  if (typeof rawLayerId === 'string' && !context.unknownLayerIds.has(rawLayerId)) {
    context.unknownLayerIds.add(rawLayerId)
    context.warnings.push(`对象引用的图层 ${rawLayerId} 不在 extras.bio.layers 中，已放入默认图层`)
  }
  return context.defaultLayerId
}

/** 全局对象预算：返回 false 表示已满（调用方停止继续产出，不再逐条告警）。 */
function reserveObject(context: ImportContext, kind: 'point' | 'curve' | 'mesh'): boolean {
  if (context.objects.length >= MAX_TOTAL_OBJECTS) {
    warnBudgetOnce(
      context,
      'objects',
      `对象数达到全局上限 ${MAX_TOTAL_OBJECTS}，已停止继续导入（防止实例/点云放大）`,
    )
    return false
  }
  if (kind === 'point') {
    if (context.pointObjects >= MAX_POINT_OBJECTS) {
      warnBudgetOnce(
        context,
        'points',
        `点对象数达到全局上限 ${MAX_POINT_OBJECTS}，已停止继续导入点（MODE_POINTS 放大限制）`,
      )
      return false
    }
    context.pointObjects += 1
  }
  return true
}

/** 顶点预算：返回 false 表示加入后会超上限（调用方跳过该 primitive）。 */
function reserveVertices(context: ImportContext, vertexCount: number): boolean {
  if (context.totalVertices + vertexCount > MAX_TOTAL_VERTICES) {
    warnBudgetOnce(
      context,
      'vertices',
      `累计顶点数达到全局上限 ${MAX_TOTAL_VERTICES}，已跳过后续几何（同一 accessor 可被多个节点复用）`,
    )
    return false
  }
  context.totalVertices += vertexCount
  return true
}

function addPointObject(
  context: ImportContext,
  position: Vec3,
  layerId: GeoLayerId,
  style?: GeoStyle,
): boolean {
  if (!reserveObject(context, 'point')) return false
  context.counters.point += 1
  const id = `pt-${context.counters.point}`
  const point: GeoPointDef = { kind: 'point', id, layerId, point: position }
  context.objects.push(attachStyle(point, style))
  return true
}

function readVec3(value: unknown): Vec3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof z !== 'number' || !Number.isFinite(z)
  ) {
    return undefined
  }
  return [x, y, z]
}

function readVec3List(value: unknown): Vec3[] | undefined {
  if (!Array.isArray(value)) return undefined
  // extras 不经过 POSITION 的顶点预算，这里用同一个全局上限兜底，避免恶意
  // extras 里的超长拟合点/折线数组再放大一次内存。
  if (value.length > MAX_TOTAL_VERTICES) return undefined
  const points: Vec3[] = []
  for (const entry of value) {
    const point = readVec3(entry)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/**
 * 读 `extras.bio.primitive`（导出端写入的派生提示）。
 *
 * 逐字段做形状校验：extras 是外部可改的 JSON，字段缺失/NaN/类型不对一律
 * 当作“没有提示”，退回按 LINES 顶点还原，绝不让坏 extras 抛断整份导入。
 */
function readCurvePrimitive(value: unknown): GeoCurvePrimitiveInput | undefined {
  if (!isRecord(value)) return undefined
  switch (value['kind']) {
    case 'line': {
      const start = readVec3(value['start'])
      const end = readVec3(value['end'])
      if (start === undefined || end === undefined) return undefined
      return { kind: 'line', start, end }
    }
    case 'polyline': {
      const vertices = readVec3List(value['vertices'])
      const closed = value['closed']
      if (vertices === undefined || typeof closed !== 'boolean') return undefined
      return { kind: 'polyline', vertices, closed }
    }
    case 'circle': {
      const center = readVec3(value['center'])
      const normal = readVec3(value['normal'])
      const radius = readFiniteNumber(value['radius'])
      if (center === undefined || normal === undefined || radius === undefined) return undefined
      return { kind: 'circle', center, normal, radius }
    }
    case 'arc': {
      const center = readVec3(value['center'])
      const normal = readVec3(value['normal'])
      const radius = readFiniteNumber(value['radius'])
      const startAngle = readFiniteNumber(value['startAngle'])
      const endAngle = readFiniteNumber(value['endAngle'])
      if (
        center === undefined || normal === undefined || radius === undefined ||
        startAngle === undefined || endAngle === undefined
      ) {
        return undefined
      }
      return { kind: 'arc', center, normal, radius, startAngle, endAngle }
    }
    case 'ellipse': {
      const center = readVec3(value['center'])
      const normal = readVec3(value['normal'])
      const majorRadius = readFiniteNumber(value['majorRadius'])
      const minorRadius = readFiniteNumber(value['minorRadius'])
      const rotation = readFiniteNumber(value['rotation'])
      if (
        center === undefined || normal === undefined || majorRadius === undefined ||
        minorRadius === undefined || rotation === undefined
      ) {
        return undefined
      }
      return { kind: 'ellipse', center, normal, majorRadius, minorRadius, rotation }
    }
    case 'spline': {
      const fitPoints = readVec3List(value['fitPoints'])
      const closed = value['closed']
      if (fitPoints === undefined || typeof closed !== 'boolean') return undefined
      return { kind: 'spline', fitPoints, closed }
    }
    default:
      return undefined
  }
}

/**
 * 读 `extras.bio.curve`（v6 导出的类型化曲线几何）。
 *
 * extras 是外部可改 JSON：逐字段校验，任何不合法都当“没有类型信息”退回折线，
 * 不让坏 extras 抛断整份导入。`polycurve` 递归读段（段里不允许再嵌套 polycurve）。
 */
function readTypedCurveShape(value: unknown): GeoCurveShape | undefined {
  if (!isRecord(value)) return undefined
  switch (value['kind']) {
    case 'line': {
      const start = readVec3(value['start'])
      const end = readVec3(value['end'])
      if (start === undefined || end === undefined) return undefined
      return { kind: 'line', start, end }
    }
    case 'polyline': {
      const vertices = readVec3List(value['vertices'])
      const closed = value['closed']
      if (vertices === undefined || typeof closed !== 'boolean') return undefined
      return { kind: 'polyline', vertices, closed }
    }
    case 'arc': {
      const center = readVec3(value['center'])
      const normal = readVec3(value['normal'])
      const radius = readFiniteNumber(value['radius'])
      const startAngle = readFiniteNumber(value['startAngle'])
      const endAngle = readFiniteNumber(value['endAngle'])
      if (
        center === undefined || normal === undefined || radius === undefined ||
        startAngle === undefined || endAngle === undefined
      ) {
        return undefined
      }
      const shape: GeoCurveShape & { kind: 'arc'; xAxis?: Vec3 } = {
        kind: 'arc',
        center,
        normal,
        radius,
        startAngle,
        endAngle,
      }
      const xAxis = readVec3(value['xAxis'])
      if (xAxis !== undefined) shape.xAxis = xAxis
      return shape
    }
    case 'ellipse': {
      const center = readVec3(value['center'])
      const normal = readVec3(value['normal'])
      const xAxis = readVec3(value['xAxis'])
      const majorRadius = readFiniteNumber(value['majorRadius'])
      const minorRadius = readFiniteNumber(value['minorRadius'])
      const startAngle = readFiniteNumber(value['startAngle'])
      const endAngle = readFiniteNumber(value['endAngle'])
      if (
        center === undefined || normal === undefined || xAxis === undefined ||
        majorRadius === undefined || minorRadius === undefined ||
        startAngle === undefined || endAngle === undefined
      ) {
        return undefined
      }
      return { kind: 'ellipse', center, normal, xAxis, majorRadius, minorRadius, startAngle, endAngle }
    }
    case 'polycurve': {
      const raw = value['segments']
      const continuity = value['continuity']
      const closed = value['closed']
      if (!Array.isArray(raw) || raw.length === 0) return undefined
      if (continuity !== 'g0' && continuity !== 'g1') return undefined
      if (typeof closed !== 'boolean') return undefined
      const segments: GeoCurveShape[] = []
      for (const entry of raw) {
        if (isRecord(entry) && entry['kind'] === 'polycurve') return undefined
        const segment = readTypedCurveShape(entry)
        if (segment === undefined) return undefined
        segments.push(segment)
      }
      const shape: GeoCurveShape = { kind: 'polycurve', segments, continuity, closed }
      const domainsRaw = value['segmentDomains']
      if (Array.isArray(domainsRaw)) {
        const domains: (readonly [number, number])[] = []
        for (const domain of domainsRaw) {
          if (!Array.isArray(domain) || domain.length !== 2) return undefined
          const from = readFiniteNumber(domain[0])
          const to = readFiniteNumber(domain[1])
          if (from === undefined || to === undefined) return undefined
          domains.push([from, to])
        }
        return { ...shape, segmentDomains: domains }
      }
      return shape
    }
    case 'nurbs-curve': {
      const degree = readFiniteNumber(value['degree'])
      const controlPoints = readVec3List(value['controlPoints'])
      const knotsRaw = value['knots']
      const multiplicitiesRaw = value['multiplicities']
      const periodic = value['periodic']
      if (
        degree === undefined || controlPoints === undefined ||
        !Array.isArray(knotsRaw) || !Array.isArray(multiplicitiesRaw) ||
        typeof periodic !== 'boolean'
      ) {
        return undefined
      }
      const knots: number[] = []
      for (const raw of knotsRaw) {
        const knot = readFiniteNumber(raw)
        if (knot === undefined) return undefined
        knots.push(knot)
      }
      const multiplicities: number[] = []
      for (const raw of multiplicitiesRaw) {
        const multiplicity = readFiniteNumber(raw)
        if (multiplicity === undefined || !Number.isInteger(multiplicity) || multiplicity < 1) {
          return undefined
        }
        multiplicities.push(multiplicity)
      }
      const base: GeoCurveShape = {
        kind: 'nurbs-curve',
        degree,
        controlPoints,
        knots,
        multiplicities,
        periodic,
      }
      const weightsRaw = value['weights']
      if (!Array.isArray(weightsRaw)) return base
      const weights: number[] = []
      for (const raw of weightsRaw) {
        const weight = readFiniteNumber(raw)
        if (weight === undefined || !(weight > 0)) return undefined
        weights.push(weight)
      }
      return { ...base, weights }
    }
    default:
      return undefined
  }
}

/**
 * 派生提示 → 精确 NURBS 形状（复用 bio-geo 的构造器）。
 *
 * 构造器负责规范形与退化判定；返回 undefined（半径非正、点数不足、相邻拟合点
 * 重合等）时调用方退回 LINES 顶点还原，并告警。
 */
function shapeFromPrimitive(primitive: GeoCurvePrimitiveInput): GeoNurbsCurveShape | undefined {
  switch (primitive.kind) {
    case 'line':
      return lineToNurbs(primitive.start, primitive.end)
    case 'polyline':
      return polylineToNurbs(primitive.vertices, primitive.closed)
    case 'circle':
      return circleToNurbs(primitive.center, primitive.normal, primitive.radius)
    case 'arc':
      return arcToNurbs(
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.startAngle,
        primitive.endAngle,
      )
    case 'ellipse':
      return ellipseToNurbs(
        primitive.center,
        primitive.normal,
        primitive.majorRadius,
        primitive.minorRadius,
        primitive.rotation,
      )
    case 'spline':
      return splineToNurbs(primitive.fitPoints, primitive.closed)
  }
}

/**
 * 曲线 → `nurbs-curve`（曲线统一后文档只存这一种曲线，初等参数是派生提示）。
 *
 * 形状由调用方决定：有 `extras.bio.primitive` 时按构造器精确重建；没有提示的
 * 外部 LINES 才按顶点拓扑还原成 line / polyline——从采样折点反推圆/弧会得到
 * 错误几何，所以那条路径不猜初等类型。
 */
function addNurbsCurveObject(
  context: ImportContext,
  shape: GeoNurbsCurveShape | undefined,
  label: string,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): void {
  if (shape === undefined) {
    context.warnings.push(`${label} 的顶点不足或相邻顶点重合，已跳过`)
    return
  }
  if (!reserveObject(context, 'curve')) return
  context.counters.curve += 1
  const id = `cv-${context.counters.curve}`
  context.objects.push(
    attachStyle({ ...shape, kind: 'nurbs-curve' as const, id, layerId }, style),
  )
}

/** 类型化曲线对象（v6 文档口径）。 */
function addTypedCurveObject(
  context: ImportContext,
  shape: GeoCurveShape,
  label: string,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
): void {
  if (!reserveObject(context, 'curve')) return
  context.counters.curve += 1
  const id = `cv-${context.counters.curve}`
  context.objects.push(attachStyle({ ...shape, id, layerId }, style))
}

// ---------------------------------------------------------------------------
// 几何导入
// ---------------------------------------------------------------------------

/** 由顶点坐标划分的点；LINES 的拓扑判定按坐标而不是顶点序号做（闭合点会重复）。 */
interface LineGraph {
  readonly adjacency: Map<string, Set<string>>
  readonly positionByKey: Map<string, Vec3>
}

function pointKeyOf(position: Vec3): string {
  const normalize = (value: number): number => (Object.is(value, -0) ? 0 : value)
  return `${normalize(position[0])},${normalize(position[1])},${normalize(position[2])}`
}

function positionKeyOf(positions: Float32Array, vertexIndex: number): string {
  return pointKeyOf([
    positions[vertexIndex * 3] ?? 0,
    positions[vertexIndex * 3 + 1] ?? 0,
    positions[vertexIndex * 3 + 2] ?? 0,
  ])
}

function addNeighbor(adjacency: Map<string, Set<string>>, from: string, to: string): void {
  const neighbors = adjacency.get(from)
  if (neighbors === undefined) adjacency.set(from, new Set([to]))
  else neighbors.add(to)
}

/**
 * 把 LINES primitive 还原成 line/polyline。
 *
 * 先按坐标建图；每个连通分量只有“简单链”或“简单环”才按顺序还原，分叉时告警
 * 并退化为逐段 line——顺序不确定时宁可多造对象，也不猜错拓扑。
 */
function importLines(
  context: ImportContext,
  positions: Float32Array,
  indices: readonly number[],
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  label: string,
): void {
  const graph: LineGraph = { adjacency: new Map(), positionByKey: new Map() }
  const keyByVertex = new Map<number, string>()
  const edgeKeys = new Set<string>()
  let invalid = 0
  let degenerate = 0
  let duplicates = 0

  const keyOf = (vertexIndex: number): string => {
    const cached = keyByVertex.get(vertexIndex)
    if (cached !== undefined) return cached
    const key = positionKeyOf(positions, vertexIndex)
    keyByVertex.set(vertexIndex, key)
    if (!graph.positionByKey.has(key)) {
      graph.positionByKey.set(key, [
        positions[vertexIndex * 3] ?? 0,
        positions[vertexIndex * 3 + 1] ?? 0,
        positions[vertexIndex * 3 + 2] ?? 0,
      ])
    }
    return key
  }

  const vertexCount = Math.floor(positions.length / 3)
  for (let index = 0; index + 1 < indices.length; index += 2) {
    const a = indices[index]
    const b = indices[index + 1]
    if (a === undefined || b === undefined) break
    if (a >= vertexCount || b >= vertexCount) {
      invalid += 1
      continue
    }
    const keyA = keyOf(a)
    const keyB = keyOf(b)
    if (keyA === keyB) {
      degenerate += 1
      continue
    }
    const edgeKey = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`
    if (edgeKeys.has(edgeKey)) {
      duplicates += 1
      continue
    }
    edgeKeys.add(edgeKey)
    addNeighbor(graph.adjacency, keyA, keyB)
    addNeighbor(graph.adjacency, keyB, keyA)
  }

  if (invalid > 0) context.warnings.push(`${label} 跳过 ${invalid} 个越界线段索引`)
  if (degenerate > 0) context.warnings.push(`${label} 跳过 ${degenerate} 条零长度线段`)
  if (duplicates > 0) context.warnings.push(`${label} 有 ${duplicates} 条重复线段，已去重`)
  if (edgeKeys.size === 0) {
    context.warnings.push(`${label} 没有有效线段，已跳过`)
    return
  }

  // v3：线/折线自带坐标，不再为顶点创建 point 对象。
  const positionOf = (key: string): Vec3 => graph.positionByKey.get(key) ?? [0, 0, 0]
  const addPolyline = (keys: readonly string[], closed: boolean): void => {
    if (keys.length < 2 || (closed && keys.length < 3)) {
      context.warnings.push(`${label} 的连续段不足，已跳过一条${closed ? '闭合' : ''}折线`)
      return
    }
    // 2 顶点开放折线在构造器里就是直线（返回 line），几何精确一致。
    const shape = polylineCurveShape(keys.map(positionOf), closed)
    if (shape === undefined) {
      context.warnings.push(`${label} 的一条折线顶点退化，已跳过`)
      return
    }
    addTypedCurveObject(
      context,
      shape,
      `${label} 的一条${closed ? '闭合' : ''}折线`,
      layerId,
      style,
    )
  }
  const addIsolatedLine = (keyA: string, keyB: string): void => {
    const shape = lineCurveShape(positionOf(keyA), positionOf(keyB))
    if (shape === undefined) {
      context.warnings.push(`${label} 的一条线段退化，已跳过`)
      return
    }
    addTypedCurveObject(context, shape, `${label} 的一条线段`, layerId, style)
  }

  const visited = new Set<string>()
  for (const start of graph.adjacency.keys()) {
    if (visited.has(start)) continue
    const component: string[] = []
    const queue: string[] = [start]
    visited.add(start)
    while (queue.length > 0) {
      const current = queue.pop()
      if (current === undefined) break
      component.push(current)
      for (const neighbor of graph.adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor)
          queue.push(neighbor)
        }
      }
    }

    const degrees = component.map((key) => graph.adjacency.get(key)?.size ?? 0)
    const edgeCount = degrees.reduce((sum, degree) => sum + degree, 0) / 2
    if (edgeCount === 1) {
      const [first, second] = component
      if (first !== undefined && second !== undefined) addIsolatedLine(first, second)
      continue
    }

    const closed = degrees.every((degree) => degree === 2)
    const endpoints = component.filter((key) => graph.adjacency.get(key)?.size === 1)
    const isOpenChain =
      !closed && endpoints.length === 2 && degrees.every((degree) => degree === 1 || degree === 2)

    if (closed || isOpenChain) {
      const order = walkChain(graph.adjacency, closed ? start : (endpoints[0] ?? start), closed)
      if (order !== undefined && order.length === component.length) {
        addPolyline(order, closed)
        continue
      }
    }

    context.warnings.push(
      `${label} 的线段在顶点处出现分叉或无法连成单链（${component.length} 个顶点 / ${edgeCount} 条线段），` +
        `已拆成 ${edgeCount} 条独立线段`,
    )
    const emitted = new Set<string>()
    for (const key of component) {
      for (const neighbor of graph.adjacency.get(key) ?? []) {
        const edgeKey = key < neighbor ? `${key}|${neighbor}` : `${neighbor}|${key}`
        if (emitted.has(edgeKey)) continue
        emitted.add(edgeKey)
        addIsolatedLine(key, neighbor)
      }
    }
  }
}

/**
 * 沿链走一圈/一条；返回顶点 key 顺序。
 *
 * `stopAtStart` 为 true 时用于环：走到起点即停，返回的数组不含重复起点
 * （折线的 `closed` 字段单独表达闭合，不要重复首点）。
 */
function walkChain(
  adjacency: ReadonlyMap<string, Set<string>>,
  start: string,
  stopAtStart: boolean,
): string[] | undefined {
  const order = [start]
  const seen = new Set([start])
  let previous: string | undefined
  let current = start
  let guard = 0
  while (guard <= adjacency.size + 1) {
    guard += 1
    const neighbors = adjacency.get(current)
    if (neighbors === undefined) return undefined
    let next: string | undefined
    for (const neighbor of neighbors) {
      if (neighbor === previous) continue
      if (stopAtStart && neighbor === start) continue
      next = neighbor
      break
    }
    if (next === undefined) {
      if (stopAtStart) return order.length >= 3 ? order : undefined
      return order
    }
    if (seen.has(next)) return undefined
    seen.add(next)
    order.push(next)
    previous = current
    current = next
  }
  return undefined
}

function primitiveDescription(nodeName: string, primitiveIndex: number): string {
  return `节点「${nodeName}」的 primitive ${primitiveIndex}`
}

/** 读 primitive 的索引表（缺省时按顶点顺序生成 0..n-1）。 */
function resolvePrimitiveIndices(
  context: ImportContext,
  primitive: Record<string, unknown>,
  vertexCount: number,
  label: string,
): number[] {
  const rawIndices = primitive['indices']
  if (rawIndices === undefined) {
    const sequential = new Array<number>(vertexCount)
    for (let index = 0; index < vertexCount; index += 1) sequential[index] = index
    return sequential
  }
  const values = readAccessor(context.json, context.buffers, rawIndices, {
    type: 'SCALAR',
    componentTypes: INDEX_COMPONENT_TYPES,
  })
  if (values === undefined) {
    context.warnings.push(`${label} 的 indices accessor 无法读取，已改为按顶点顺序`)
    const sequential = new Array<number>(vertexCount)
    for (let index = 0; index < vertexCount; index += 1) sequential[index] = index
    return sequential
  }
  return values.values
}

function importPrimitive(
  context: ImportContext,
  nodeName: string,
  primitiveIndex: number,
  primitive: Record<string, unknown>,
  matrix: Mat4,
  layerId: GeoLayerId,
  curveShapeHint: GeoCurveShape | undefined,
  curvePrimitiveHint: GeoCurvePrimitiveInput | undefined,
): void {
  const label = primitiveDescription(nodeName, primitiveIndex)
  const attributes = primitive['attributes']
  if (!isRecord(attributes)) {
    context.warnings.push(`${label} 缺少 attributes，已跳过`)
    return
  }
  const mode = primitive['mode'] === undefined ? MODE_TRIANGLES : primitive['mode']
  if (typeof mode !== 'number' || !Number.isInteger(mode)) {
    context.warnings.push(`${label} 的 mode 不是整数，已跳过`)
    return
  }
  if (mode !== MODE_POINTS && mode !== MODE_LINES && mode !== MODE_TRIANGLES) {
    context.warnings.push(`${label} 使用了不支持的 primitive 模式 ${mode}（只支持 POINTS/LINES/TRIANGLES），已跳过`)
    return
  }

  const positionValues = readAccessor(context.json, context.buffers, attributes['POSITION'], {
    type: 'VEC3',
    componentTypes: [COMPONENT_FLOAT],
  })
  if (positionValues === undefined) {
    context.warnings.push(
      `${label} 缺少可读的 POSITION（需要 Float32 VEC3、无 sparse、bufferView 不越界），已跳过`,
    )
    return
  }
  const vertexCount = Math.floor(positionValues.values.length / 3)
  if (vertexCount === 0) {
    context.warnings.push(`${label} 的 POSITION 为空，已跳过`)
    return
  }
  if (!reserveVertices(context, vertexCount)) return

  // 先把节点变换烘焙到顶点；NaN/Infinity 直接放弃整个 primitive（写进文档会破坏契约）。
  const positions = new Float32Array(vertexCount * 3)
  for (let index = 0; index < vertexCount; index += 1) {
    const point: Vec3 = [
      positionValues.values[index * 3] ?? 0,
      positionValues.values[index * 3 + 1] ?? 0,
      positionValues.values[index * 3 + 2] ?? 0,
    ]
    const transformed = transformPoint(matrix, point)
    if (!transformed.every((value) => Number.isFinite(value))) {
      context.warnings.push(`${label} 的顶点含非有限坐标，已跳过该 primitive`)
      return
    }
    positions[index * 3] = transformed[0]
    positions[index * 3 + 1] = transformed[1]
    positions[index * 3 + 2] = transformed[2]
  }

  const materialColor = materialColorOf(context, primitive['material'])
  const style = styleWithColor(materialColor)
  const indices = resolvePrimitiveIndices(context, primitive, vertexCount, label)

  if (mode === MODE_POINTS) {
    let invalid = 0
    let emitted = 0
    for (const index of indices) {
      if (index >= vertexCount) {
        invalid += 1
        continue
      }
      const position: Vec3 = [
        positions[index * 3] ?? 0,
        positions[index * 3 + 1] ?? 0,
        positions[index * 3 + 2] ?? 0,
      ]
      // 预算命中：后面的索引也不可能再落点，直接停（不空转剩余索引）。
      if (!addPointObject(context, position, layerId, style)) break
      emitted += 1
    }
    if (invalid > 0) context.warnings.push(`${label} 跳过 ${invalid} 个越界点索引`)
    if (emitted < indices.length - invalid) {
      context.warnings.push(
        `${label} 的点对象只导入了 ${emitted} 个（预算/上限），其余索引已跳过`,
      )
    }
    return
  }

  if (mode === MODE_LINES) {
    // Bio→Bio 往返：v6 导出写 extras.bio.curve（类型化几何）；旧文件兼容
    // extras.bio.primitive。glTF 本体只有采样折线，无法从折点反推这些参数。
    if (curveShapeHint !== undefined) {
      addTypedCurveObject(context, curveShapeHint, `${label}（extras.bio.curve=${curveShapeHint.kind}）`, layerId, style)
      return
    }
    if (curvePrimitiveHint !== undefined) {
      const typed = curveShapeFromPrimitiveInput(curvePrimitiveHint)
      if (typed !== undefined) {
        addTypedCurveObject(
          context,
          typed,
          `${label}（extras.bio.primitive=${curvePrimitiveHint.kind}）`,
          layerId,
          style,
        )
        return
      }
      const shape = shapeFromPrimitive(curvePrimitiveHint)
      if (shape !== undefined) {
        addNurbsCurveObject(
          context,
          shape,
          `${label}（extras.bio.primitive=${curvePrimitiveHint.kind}）`,
          layerId,
          style,
        )
        return
      }
      context.warnings.push(
        `${label} 的 extras.bio.primitive（${curvePrimitiveHint.kind}）参数退化，已退回按折线还原`,
      )
    }
    if (indices.length < 2) {
      context.warnings.push(`${label} 的 LINES 顶点不足 2 个，已跳过`)
      return
    }
    if (indices.length % 2 !== 0) {
      context.warnings.push(`${label} 的 LINES 索引/顶点数为奇数，已忽略最后一个顶点`)
    }
    importLines(context, positions, indices, layerId, style, label)
    return
  }

  importTriangles(context, primitive, positions, vertexCount, indices, matrix, layerId, style, label)
}

function materialColorOf(context: ImportContext, rawMaterial: unknown): string | undefined {
  const index = readIndex(rawMaterial, context.materials.length)
  if (index === undefined) return undefined
  const material = context.materials[index]
  if (!isRecord(material)) return undefined
  const pbr = material['pbrMetallicRoughness']
  if (!isRecord(pbr)) return undefined
  return linearRgbaToHex(pbr['baseColorFactor'])
}

function importTriangles(
  context: ImportContext,
  primitive: Record<string, unknown>,
  positions: Float32Array,
  vertexCount: number,
  indices: readonly number[],
  matrix: Mat4,
  layerId: GeoLayerId,
  style: GeoStyle | undefined,
  label: string,
): void {
  if (indices.length % 3 !== 0) {
    context.warnings.push(`${label} 的 TRIANGLES 索引数不是 3 的倍数，已忽略尾部 ${indices.length % 3} 个索引`)
  }
  const triangleIndices: number[] = []
  let invalid = 0
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index]
    const b = indices[index + 1]
    const c = indices[index + 2]
    if (a === undefined || b === undefined || c === undefined) break
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
      invalid += 1
      continue
    }
    triangleIndices.push(a, b, c)
  }
  if (invalid > 0) context.warnings.push(`${label} 跳过 ${invalid} 个越界三角形`)
  const triangleCount = Math.floor(triangleIndices.length / 3)
  if (triangleCount === 0) {
    context.warnings.push(`${label} 没有有效三角形，已跳过`)
    return
  }

  let normals: Float32Array | undefined
  const attributes = primitive['attributes']
  const rawNormal = isRecord(attributes) ? attributes['NORMAL'] : undefined
  if (rawNormal !== undefined) {
    const normalValues = readAccessor(context.json, context.buffers, rawNormal, {
      type: 'VEC3',
      componentTypes: [COMPONENT_FLOAT],
    })
    if (normalValues === undefined || Math.floor(normalValues.values.length / 3) !== vertexCount) {
      context.warnings.push(`${label} 的 NORMAL accessor 不可读或数量与顶点不匹配，已省略法向`)
    } else {
      const transformed = new Float32Array(vertexCount * 3)
      let usable = true
      for (let index = 0; index < vertexCount; index += 1) {
        const normal: Vec3 = [
          normalValues.values[index * 3] ?? 0,
          normalValues.values[index * 3 + 1] ?? 0,
          normalValues.values[index * 3 + 2] ?? 0,
        ]
        const result = transformNormal(matrix, normal)
        if (result === undefined) {
          usable = false
          break
        }
        transformed[index * 3] = result[0]
        transformed[index * 3 + 1] = result[1]
        transformed[index * 3 + 2] = result[2]
      }
      if (usable) normals = transformed
      else context.warnings.push(`${label} 的法向无法在节点变换下归一化，已省略法向`)
    }
  }

  const indexArray = new Uint32Array(triangleIndices)
  const size =
    positions.byteLength + indexArray.byteLength + (normals === undefined ? 0 : normals.byteLength)
  if (size > GEO_MESH_MAX_BYTES) {
    context.warnings.push(
      `${label} 的网格解码后 ${size} 字节超过 bio-geo 单对象上限 ${GEO_MESH_MAX_BYTES} 字节，已跳过`,
    )
    return
  }

  if (!reserveObject(context, 'mesh')) return
  const encoded = encodeMesh(positions, indexArray, normals)
  context.counters.mesh += 1
  const id = `ms-${context.counters.mesh}`
  context.objects.push(
    attachStyle(
      { kind: 'mesh', id, layerId, ...encoded } as const,
      style,
    ),
  )
}

// ---------------------------------------------------------------------------
// 节点遍历与出口
// ---------------------------------------------------------------------------

function nodeRoots(json: Record<string, unknown>): number[] {
  const nodes = arrayOf(json['nodes'])
  const scenes = arrayOf(json['scenes'])
  const roots: number[] = []
  if (scenes.length > 0) {
    const scene = selectedScene(json)
    if (scene === undefined) return roots
    for (const entry of arrayOf(scene['nodes'])) {
      const index = readIndex(entry, nodes.length)
      if (index !== undefined) roots.push(index)
    }
    return roots
  }
  const childIndices = new Set<number>()
  for (const node of nodes) {
    if (!isRecord(node)) continue
    for (const entry of arrayOf(node['children'])) {
      const index = readIndex(entry, nodes.length)
      if (index !== undefined) childIndices.add(index)
    }
  }
  nodes.forEach((_, index) => {
    if (!childIndices.has(index)) roots.push(index)
  })
  return roots
}

function importNode(
  context: ImportContext,
  nodeIndex: number,
  parentMatrix: Mat4,
  ancestors: ReadonlySet<number>,
  depth: number,
): void {
  if (depth > MAX_NODE_DEPTH) {
    context.warnings.push(`节点层级超过 ${MAX_NODE_DEPTH} 层，已停止继续展开（防止损坏文件导致无限递归）`)
    return
  }
  if (ancestors.has(nodeIndex)) {
    context.warnings.push(`节点 ${nodeIndex} 的 children 形成环，已跳过该分支`)
    return
  }
  // P322：菱形 DAG 的每个父节点都会重新展开一次子节点；深度上限挡不住
  // 宽度上的指数放大。预算按**全局展开次数**计，命中后整棵剩余子树停止。
  context.nodeExpansions += 1
  if (context.nodeExpansions > MAX_NODE_EXPANSIONS) {
    warnBudgetOnce(
      context,
      'expansions',
      `节点展开次数达到全局上限 ${MAX_NODE_EXPANSIONS}，已停止继续展开（防止菱形 DAG 指数放大）`,
    )
    return
  }
  const node = context.nodes[nodeIndex]
  if (!isRecord(node)) {
    context.warnings.push(`节点 ${nodeIndex} 不是对象，已跳过`)
    return
  }
  const nodeName = readName(node['name'], `节点 ${nodeIndex}`)
  const local = localMatrixOf(node, `节点「${nodeName}」`, context.warnings)
  if (!isIdentityMatrix(local)) {
    context.warnings.push(`节点「${nodeName}」带有非单位变换，已把 TRS/matrix 烘焙到几何坐标`)
  }
  const world = mat4Multiply(parentMatrix, local)
  const nodeBio = bioOf(node)
  const layerId = resolveLayerId(context, nodeBio?.['layerId'])
  // 只有 Bio 导出的 nurbs-curve 才可能带派生提示；其它 kind 的同名字段不认。
  // 提示按**局部坐标**保存，而 LINES 顶点会被烘焙到世界坐标：节点带非单位变换时
  // 提示与顶点口径不一致，此时忽略提示、走采样折线路径（Bio 自己的导出从不写
  // 节点变换，所以正常往返不受影响）。
  const curveShapeHint =
    isIdentityMatrix(world) && nodeBio?.['kind'] !== undefined
      ? readTypedCurveShape(nodeBio['curve'])
      : undefined
  const curvePrimitiveHint =
    curveShapeHint === undefined && isIdentityMatrix(world) && nodeBio?.['kind'] === 'nurbs-curve'
      ? readCurvePrimitive(nodeBio['primitive'])
      : undefined

  if (node['mesh'] !== undefined) {
    const meshIndex = readIndex(node['mesh'], context.meshes.length)
    if (meshIndex === undefined) {
      context.warnings.push(`节点「${nodeName}」的 mesh 索引越界，已跳过`)
    } else {
      const mesh = context.meshes[meshIndex]
      if (!isRecord(mesh)) {
        context.warnings.push(`节点「${nodeName}」引用的 mesh 不是对象，已跳过`)
      } else {
        const primitives = arrayOf(mesh['primitives'])
        if (primitives.length === 0) {
          context.warnings.push(`节点「${nodeName}」的 mesh 没有 primitive，已跳过`)
        }
        primitives.forEach((primitive, primitiveIndex) => {
          if (!isRecord(primitive)) {
            context.warnings.push(`${primitiveDescription(nodeName, primitiveIndex)} 不是对象，已跳过`)
            return
          }
          // 提示是节点级字段，只对“单 primitive 的曲线节点”生效；多 primitive 的
          // 外部 mesh 若照搬同一个提示会重复生成同一条曲线。
          const shapeHint = primitives.length === 1 ? curveShapeHint : undefined
          const hint = primitives.length === 1 ? curvePrimitiveHint : undefined
          importPrimitive(context, nodeName, primitiveIndex, primitive, world, layerId, shapeHint, hint)
        })
      }
    }
  }

  const childAncestors = new Set(ancestors)
  childAncestors.add(nodeIndex)
  for (const entry of arrayOf(node['children'])) {
    const childIndex = readIndex(entry, context.nodes.length)
    if (childIndex === undefined) {
      context.warnings.push(`节点「${nodeName}」的 children 含越界索引 ${JSON.stringify(entry)}，已跳过`)
      continue
    }
    importNode(context, childIndex, world, childAncestors, depth + 1)
  }
}

/** 单位/容差（`asset.extras.bio`）：非米单位只告警，不做隐式缩放。 */
function readAssetSettings(
  json: Record<string, unknown>,
  warnings: string[],
): { tolerance: number } {
  const bio = bioOf(json['asset'])
  const units = bio?.['units']
  if (typeof units === 'string' && units !== 'm') {
    warnings.push(
      `glTF 声明单位 ${units}；ArchDocument 只支持米，坐标按米读取（未做隐式缩放）`,
    )
  }
  const tolerance = readFiniteNumber(bio?.['tolerance'])
  if (tolerance !== undefined && tolerance > 0) return { tolerance }
  if (bio?.['tolerance'] !== undefined) {
    warnings.push('asset.extras.bio.tolerance 不是正数，已使用默认容差 1e-6 m')
  }
  return { tolerance: DEFAULT_TOLERANCE }
}

/** glTF/GLB 字节 → ArchDocument v2。坏文件抛 `BioGltfError('bio-gltf-invalid')`。 */
export function importGltf(bytes: Uint8Array): ImportGltfResult {
  const container = parseContainer(bytes)
  const json = container.json
  const warnings: string[] = []
  const buffers = resolveBuffers(json, container.binary)
  const { tolerance } = readAssetSettings(json, warnings)
  const scene = selectedScene(json)
  const layers = restoreLayers(json, scene, warnings)

  const counters: GeoCounters = {
    point: 0,
    curve: 0,
    surface: 0,
    mesh: 0,
    annotation: 0,
    // glTF 没有块对象：导入不产生块，计数器从 0 起（P237/B1）。
    block: 0,
    layer: 0,
  }
  // 图层计数器按“已用过的最大编号”推进，保证后续新建层不会与 extras 里的 id 撞车。
  let layerNumber = layers.layers.length
  for (const layer of layers.layers) {
    const numeric = Number(layer.id.slice('ly-'.length))
    if (Number.isInteger(numeric)) layerNumber = Math.max(layerNumber, numeric)
  }
  counters.layer = layerNumber

  const context: ImportContext = {
    json,
    buffers,
    warnings,
    layers,
    defaultLayerId: layers.layers[0]?.id ?? DEFAULT_LAYER_ID,
    objects: [],
    counters,
    unknownLayerIds: new Set(),
    nodes: arrayOf(json['nodes']),
    meshes: arrayOf(json['meshes']),
    materials: arrayOf(json['materials']),
    nodeExpansions: 0,
    totalVertices: 0,
    pointObjects: 0,
    budgetWarnings: new Set(),
  }

  for (const root of nodeRoots(json)) {
    importNode(context, root, IDENTITY_MATRIX, new Set(), 0)
  }
  if (context.objects.length === 0 && context.nodes.length > 0) {
    warnings.push('glTF 中没有可导入的几何对象（节点都没有可读的 mesh primitive）')
  }

  const document: ArchDocument = {
    format: 'bio-arch',
    version: ARCH_DOCUMENT_VERSION,
    units: 'm',
    tolerance,
    layers: layers.layers,
    currentLayerId: layers.currentLayerId,
    counters,
    objects: context.objects,
  }
  const errors = validateArchDocument(document).filter((issue) => issue.severity === 'error')
  if (errors.length > 0) {
    throw new BioGltfError(
      'bio-gltf-invalid',
      `导入结果无法通过 ArchDocument 校验：${errors.map((issue) => issue.message).join('；')}`,
    )
  }
  return { document, warnings }
}
