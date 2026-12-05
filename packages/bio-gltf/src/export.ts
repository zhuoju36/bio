/**
 * ArchDocument v5 → glTF 二进制（GLB）。
 *
 * 设计取舍：
 *  - **不引入 `three` / `@gltf-transform/core`**：导出只需要“拼 JSON + 拼
 *    二进制 chunk”，手写反而能精确控制字节布局与对齐，也少一个运行期依赖；
 *  - 每个文档对象对应一个 glTF mesh + node（点/线也各占一个 primitive），
 *    node 的 `extras.bio` 记录 `layerId` / 对象 id / kind / 曲线派生提示
 *    `primitive`，导入时据此恢复图层归属并精确重建初等曲线；
 *  - 图层表写在 `scenes[].extras.bio.layers`，单位/容差写在
 *    `asset.extras.bio`，都是 glTF 允许携带任意 `extras` 的标准位置，不需要
 *    注册自定义扩展；
 *  - 曲线统一后文档只有 `nurbs-curve`，导出按 `curvePrimitive` 分派：
 *    line 写两个端点、polyline 写顶点（闭合补首点），二者精确；circle/ellipse
 *    64 段、arc 32 段、spline 与自由 NURBS 按节点区间采样——glTF 没有 NURBS/
 *    圆锥曲线的公共表示，采样折线是**有损**转换（尤其圆/弧/样条），README 写明；
 *  - 生成曲面、trimmed/offset 等未覆盖类型逐条写 warning，绝不伪造几何。
 */

import {
  curvePrimitive,
  decodeMeshDef,
  sampleCurve,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCurvePrimitive,
  GeoObjectDef,
  LayerDef,
  Vec3,
} from '@building-in-one/bio-geo'

import { hexToLinearRgba } from './color.ts'
import { BioGltfError } from './types.ts'
import type { ExportGltfResult } from './types.ts'

/** glTF 2.0 组件类型（只用到本包实际写入的两种）。 */
const COMPONENT_FLOAT = 5126
const COMPONENT_UNSIGNED_INT = 5125

/** glTF bufferView 的 target：顶点属性 / 索引。 */
const TARGET_ARRAY_BUFFER = 34962
const TARGET_ELEMENT_ARRAY_BUFFER = 34963

/** glTF primitive 模式：POINTS / LINES / TRIANGLES。 */
const MODE_POINTS = 0
const MODE_LINES = 1
const MODE_TRIANGLES = 4

/** 圆/椭圆采样段数；glTF 只能存折线，64 段在屏幕尺寸下已看不出棱角。 */
const CIRCLE_SEGMENTS = 64
/** 弧采样段数：半圆 32 段，整圆 64 段与圆保持一致。 */
const ARC_SEGMENTS = 32

interface GltfBioLayersExtras {
  layers: readonly LayerDef[]
  currentLayerId: string
}

interface GltfBioNodeExtras {
  layerId: string
  objectId: string
  kind: string
  /**
   * `nurbs-curve` 的派生提示（`GeoCurvePrimitive`）。
   *
   * glTF 本体只有采样折线，没有精确 NURBS/圆锥曲线；把提示同时写进 `extras`
   * 后，**Bio→Bio 往返**可以按构造器精确重建 circle/arc/ellipse/spline，而第三方
   * 读取者仍看到折线、可忽略这个字段。提示是派生数据：几何在外部被编辑后，
   * 编辑者应重算或删除它（与文档里 `primitive` 的契约一致）。
   */
  primitive?: GeoCurvePrimitive
}

interface GltfAccessorDef {
  bufferView: number
  componentType: number
  count: number
  type: 'VEC3' | 'SCALAR'
  min?: readonly number[]
  max?: readonly number[]
}

interface GltfBufferViewDef {
  buffer: 0
  byteOffset: number
  byteLength: number
  target?: number
}

interface GltfPrimitiveDef {
  attributes: { POSITION: number; NORMAL?: number }
  indices?: number
  mode: number
  material?: number
}

interface GltfMeshDef {
  name: string
  primitives: GltfPrimitiveDef[]
}

interface GltfNodeDef {
  name: string
  mesh: number
  extras: { bio: GltfBioNodeExtras }
}

interface GltfMaterialDef {
  name: string
  pbrMetallicRoughness: {
    baseColorFactor: readonly number[]
    metallicFactor: number
    roughnessFactor: number
  }
}

interface GltfDocument {
  asset: {
    version: '2.0'
    generator: string
    extras: {
      bio: {
        units: 'm'
        tolerance: number
        /** 空文档没有 scene 可挂图层表时，退回 asset.extras 保存。 */
        layers?: readonly LayerDef[]
        currentLayerId?: string
      }
    }
  }
  // glTF 2.0 的数组字段都要求 minItems 1；没有内容时整个键必须省略。
  scene?: number
  scenes?: {
    nodes: number[]
    extras: { bio: GltfBioLayersExtras }
  }[]
  nodes?: GltfNodeDef[]
  meshes?: GltfMeshDef[]
  materials?: GltfMaterialDef[]
  accessors?: GltfAccessorDef[]
  bufferViews?: GltfBufferViewDef[]
  buffers?: { byteLength: number }[]
}

/** 按 4 字节对齐追加 bufferView 的二进制构建器（glTF 要求 accessor 对齐）。 */
class BinaryBuilder {
  private readonly parts: Uint8Array[] = []
  private length = 0

  push(bytes: Uint8Array): { byteOffset: number; byteLength: number } {
    const padding = (4 - (this.length % 4)) % 4
    if (padding > 0) {
      this.parts.push(new Uint8Array(padding))
      this.length += padding
    }
    const byteOffset = this.length
    this.parts.push(bytes)
    this.length += bytes.length
    return { byteOffset, byteLength: bytes.length }
  }

  get isEmpty(): boolean {
    return this.length === 0
  }

  toBytes(): Uint8Array {
    const bytes = new Uint8Array(this.length)
    let offset = 0
    for (const part of this.parts) {
      bytes.set(part, offset)
      offset += part.length
    }
    return bytes
  }
}

/** Float32Array → 小端字节（glTF 固定小端；不依赖宿主端序）。 */
function encodeFloat32LE(values: Float32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setFloat32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

/** Uint32Array → 小端字节。 */
function encodeUint32LE(values: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setUint32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

function toFloat32(points: readonly Vec3[]): Float32Array {
  const values = new Float32Array(points.length * 3)
  points.forEach((point, index) => {
    values[index * 3] = point[0]
    values[index * 3 + 1] = point[1]
    values[index * 3 + 2] = point[2]
  })
  return values
}

function appendAccessor(
  builder: BinaryBuilder,
  bufferViews: GltfBufferViewDef[],
  accessors: GltfAccessorDef[],
  data: Uint8Array,
  componentType: number,
  type: 'VEC3' | 'SCALAR',
  count: number,
  target: number,
  bounds?: { min: readonly number[]; max: readonly number[] },
): number {
  const view = builder.push(data)
  bufferViews.push({
    buffer: 0,
    byteOffset: view.byteOffset,
    byteLength: view.byteLength,
    target,
  })
  const accessor: GltfAccessorDef = {
    bufferView: bufferViews.length - 1,
    componentType,
    count,
    type,
  }
  if (bounds !== undefined) {
    accessor.min = bounds.min
    accessor.max = bounds.max
  }
  accessors.push(accessor)
  return accessors.length - 1
}

/** 顶点位置的 min/max（glTF 要求 POSITION accessor 必须带）。 */
function boundsOfFloat32(values: Float32Array): {
  min: [number, number, number]
  max: [number, number, number]
} {
  const min: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]
  const max: [number, number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]
  const count = Math.floor(values.length / 3)
  for (let index = 0; index < count; index += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = values[index * 3 + axis] ?? 0
      const currentMin = min[axis]
      const currentMax = max[axis]
      if (currentMin !== undefined && value < currentMin) min[axis] = value
      if (currentMax !== undefined && value > currentMax) max[axis] = value
    }
  }
  return { min, max }
}

/**
 * 曲线采样段数：圆/椭圆 64、弧 32（样条与自由 NURBS 沿用 bio-geo 的按节点区间
 * 细分）。line/polyline 直接写端点/顶点，不走采样。
 */
function sampleSegmentsFor(primitive: GeoCurvePrimitive | undefined): number | undefined {
  switch (primitive?.kind) {
    case 'circle':
    case 'ellipse':
      return CIRCLE_SEGMENTS
    case 'arc':
      return ARC_SEGMENTS
    default:
      return undefined
  }
}

/** 采样型曲线是否闭合：闭合时末点强制等于首点，外部导入才能按坐标接成环。 */
function isClosedSample(
  object: Extract<GeoObjectDef, { kind: 'nurbs-curve' }>,
  primitive: GeoCurvePrimitive | undefined,
): boolean {
  if (primitive !== undefined) {
    switch (primitive.kind) {
      case 'circle':
      case 'ellipse':
        return true
      case 'spline':
        return primitive.closed
      default:
        return false
    }
  }
  // 认不出初等类型的自由 NURBS：周期标志就是闭合语义。
  return object.periodic
}

interface LineGeometry {
  positions: Float32Array
  /** 点对象是 POINTS，其余是 LINES。 */
  mode: number
}

/**
 * 点/线/曲线对象 → 采样顶点。
 *
 * 闭合曲线（圆、椭圆、闭合样条）的采样首尾同点，作为 LINES 顶点直接使用：
 * 相邻两顶点即成一段，最后一段自然回到起点，不需要额外索引。
 */
function sampleLineGeometry(
  document: ArchDocument,
  object: GeoObjectDef,
  warnings: string[],
): LineGeometry | undefined {
  switch (object.kind) {
    case 'point': {
      const point = object.point
      if (!point.every((value) => Number.isFinite(value))) {
        warnings.push(`点 ${object.id} 的坐标不是有限数，已跳过`)
        return undefined
      }
      return { positions: toFloat32([point]), mode: MODE_POINTS }
    }
    case 'nurbs-curve':
      return sampleNurbsCurveGeometry(document, object, warnings)
    default:
      // trimmed/offset 与全部曲面：M6 不覆盖，显式告警（与原逻辑一致，不伪造）。
      warnings.push(`对象 ${object.id}（${object.kind}）暂不支持导出为 glTF，已跳过`)
      return undefined
  }
}

/**
 * `nurbs-curve` → glTF LINES 顶点：精确的 line/polyline 直接写端点/顶点，
 * 其余按派生提示选采样段数后采样。
 *
 * 为什么不把采样点再“分类”回圆/弧：glTF 里丢的正是精确参数，从折点反推只会
 * 得到与原件有采样误差的另一条曲线。精确往返靠写进 node `extras.bio.primitive`
 * 的派生提示（Bio→Bio）；没有提示的外部文件才按折点还原成 line/polyline，
 * 这条路径是有损的，README 里显式写明。
 */
function sampleNurbsCurveGeometry(
  document: ArchDocument,
  object: Extract<GeoObjectDef, { kind: 'nurbs-curve' }>,
  warnings: string[],
): LineGeometry | undefined {
  const primitive = curvePrimitive(object)
  switch (primitive?.kind) {
    case 'line':
      return { positions: toFloat32([primitive.start, primitive.end]), mode: MODE_LINES }
    case 'polyline': {
      const points: Vec3[] = [...primitive.vertices]
      if (points.length < 2) {
        warnings.push(`折线 ${object.id} 的有效点不足 2 个，已跳过`)
        return undefined
      }
      const first = points[0]
      const last = points[points.length - 1]
      if (primitive.closed && first !== undefined && last !== undefined && !samePoint(first, last)) {
        points.push(first)
      }
      return { positions: toFloat32(points), mode: MODE_LINES }
    }
    default: {
      const points = sampleCurve(document, object, sampleSegmentsFor(primitive))
      if (points.length < 2) {
        warnings.push(`曲线 ${object.id}（${primitive?.kind ?? 'nurbs'}）采样点不足 2 个，已跳过`)
        return undefined
      }
      if (!points.every((point) => point.every((value) => Number.isFinite(value)))) {
        warnings.push(`曲线 ${object.id}（${primitive?.kind ?? 'nurbs'}）的采样点不是有限数，已跳过`)
        return undefined
      }
      // 采样在 2π 处用 cos/sin 重算，末点与首点只差浮点噪声（sin(2π) ≠ 0）。
      // 闭合曲线必须让末点严格等于首点，导入端才能按坐标把线段接成环。
      if (isClosedSample(object, primitive)) {
        const first = points[0]
        if (first !== undefined) points[points.length - 1] = first
      }
      return { positions: toFloat32(points), mode: MODE_LINES }
    }
  }
}

function samePoint(left: Vec3, right: Vec3): boolean {
  return left[0] === right[0] && left[1] === right[1] && left[2] === right[2]
}

/** 对象颜色：对象样式优先，其次图层颜色；非法颜色回退并告警。 */
function colorOf(
  object: GeoObjectDef,
  layer: LayerDef | undefined,
  warnings: string[],
): string | undefined {
  const styleColor = object.style?.color
  if (styleColor !== undefined) {
    if (hexToLinearRgba(styleColor) !== undefined) return styleColor
    warnings.push(`对象 ${object.id} 的样式颜色「${styleColor}」不是 #RRGGBB，已改用图层颜色`)
  }
  const layerColor = layer?.color
  if (layerColor !== undefined && hexToLinearRgba(layerColor) !== undefined) return layerColor
  return undefined
}

function materialFor(
  color: string | undefined,
  materials: GltfMaterialDef[],
  materialIndexByColor: Map<string, number>,
): number | undefined {
  if (color === undefined) return undefined
  const existing = materialIndexByColor.get(color)
  if (existing !== undefined) return existing
  const rgba = hexToLinearRgba(color)
  if (rgba === undefined) return undefined
  materials.push({
    name: `bio-${color}`,
    pbrMetallicRoughness: {
      baseColorFactor: rgba,
      metallicFactor: 0,
      roughnessFactor: 1,
    },
  })
  const index = materials.length - 1
  materialIndexByColor.set(color, index)
  return index
}

/** 导出 GLB。文档不合法时抛 `bio-gltf-invalid`，不输出半份文件。 */
export function exportGltf(document: ArchDocument): ExportGltfResult {
  // 延迟 import 校验器会让模块加载多一条依赖边；这里直接复用 bio-geo 的写闸门。
  const issues = validateForExport(document)
  if (issues !== undefined) {
    throw new BioGltfError('bio-gltf-invalid', `待导出的文档不合法：${issues}`)
  }

  const warnings: string[] = []
  const layerById = new Map(document.layers.map((layer) => [layer.id, layer]))

  const builder = new BinaryBuilder()
  const accessors: GltfAccessorDef[] = []
  const bufferViews: GltfBufferViewDef[] = []
  const materials: GltfMaterialDef[] = []
  const materialIndexByColor = new Map<string, number>()
  const meshes: GltfMeshDef[] = []
  const nodes: GltfNodeDef[] = []

  for (const object of document.objects) {
    const layer = layerById.get(object.layerId)
    const color = colorOf(object, layer, warnings)
    const material = materialFor(color, materials, materialIndexByColor)
    const nodeName = object.style?.name !== undefined && object.style.name.length > 0
      ? object.style.name
      : object.id

    if (object.kind === 'mesh') {
      const decoded = decodeMeshDef(object)
      const vertexCount = Math.floor(decoded.positions.length / 3)
      const triangleCount = Math.floor(decoded.indices.length / 3)
      if (vertexCount < 3 || triangleCount < 1) {
        warnings.push(`网格 ${object.id} 没有有效顶点/三角形，已跳过`)
        continue
      }
      // 网格顶点本身已经是米制局部坐标；单位在 asset.extras.bio.units 声明。
      const positionAccessor = appendAccessor(
        builder,
        bufferViews,
        accessors,
        encodeFloat32LE(decoded.positions),
        COMPONENT_FLOAT,
        'VEC3',
        vertexCount,
        TARGET_ARRAY_BUFFER,
        boundsOfFloat32(decoded.positions),
      )
      const primitive: GltfPrimitiveDef = {
        attributes: { POSITION: positionAccessor },
        indices: appendAccessor(
          builder,
          bufferViews,
          accessors,
          encodeUint32LE(decoded.indices),
          COMPONENT_UNSIGNED_INT,
          'SCALAR',
          triangleCount * 3,
          TARGET_ELEMENT_ARRAY_BUFFER,
        ),
        mode: MODE_TRIANGLES,
      }
      const normals = decoded.normals
      if (normals !== undefined && normals.length === vertexCount * 3) {
        primitive.attributes.NORMAL = appendAccessor(
          builder,
          bufferViews,
          accessors,
          encodeFloat32LE(normals),
          COMPONENT_FLOAT,
          'VEC3',
          vertexCount,
          TARGET_ARRAY_BUFFER,
        )
      }
      if (material !== undefined) primitive.material = material
      meshes.push({ name: object.id, primitives: [primitive] })
    } else {
      const geometry = sampleLineGeometry(document, object, warnings)
      if (geometry === undefined) continue
      const vertexCount = Math.floor(geometry.positions.length / 3)
      const primitive: GltfPrimitiveDef = {
        attributes: {
          POSITION: appendAccessor(
            builder,
            bufferViews,
            accessors,
            encodeFloat32LE(geometry.positions),
            COMPONENT_FLOAT,
            'VEC3',
            vertexCount,
            TARGET_ARRAY_BUFFER,
            boundsOfFloat32(geometry.positions),
          ),
        },
        mode: geometry.mode,
      }
      if (geometry.mode === MODE_LINES) {
        // glTF 的无索引 LINES 按“相邻两顶点一段”解释，奇数个顶点会丢掉最后一点；
        // 显式写入 (0,1),(1,2)… 的索引表，折线顶点数就不再有奇偶限制。
        const segmentIndices = new Uint32Array(Math.max(0, vertexCount - 1) * 2)
        for (let index = 0; index + 1 < vertexCount; index += 1) {
          segmentIndices[index * 2] = index
          segmentIndices[index * 2 + 1] = index + 1
        }
        primitive.indices = appendAccessor(
          builder,
          bufferViews,
          accessors,
          encodeUint32LE(segmentIndices),
          COMPONENT_UNSIGNED_INT,
          'SCALAR',
          segmentIndices.length,
          TARGET_ELEMENT_ARRAY_BUFFER,
        )
      }
      if (material !== undefined) primitive.material = material
      meshes.push({ name: object.id, primitives: [primitive] })
    }

    const nodeBio: GltfBioNodeExtras = {
      layerId: object.layerId,
      objectId: object.id,
      kind: object.kind,
    }
    if (object.kind === 'nurbs-curve') {
      // 只写**校验过**的提示（`curvePrimitive` 会丢弃与 NURBS 不一致的旧提示）。
      const primitive = curvePrimitive(object)
      if (primitive !== undefined) nodeBio.primitive = primitive
    }
    nodes.push({
      name: nodeName,
      mesh: meshes.length - 1,
      extras: { bio: nodeBio },
    })
  }

  const binary = builder.isEmpty ? undefined : builder.toBytes()
  const json: GltfDocument = {
    asset: {
      version: '2.0',
      generator: 'bio-gltf',
      extras: { bio: { units: 'm', tolerance: document.tolerance } },
    },
  }
  if (nodes.length > 0) {
    json.scene = 0
    json.scenes = [
      {
        nodes: nodes.map((_, index) => index),
        extras: {
          bio: { layers: document.layers, currentLayerId: document.currentLayerId },
        },
      },
    ]
    json.nodes = nodes
    json.meshes = meshes
    if (materials.length > 0) json.materials = materials
    if (accessors.length > 0) json.accessors = accessors
    if (bufferViews.length > 0) json.bufferViews = bufferViews
  } else {
    // 空文档没有 scene；图层表放到 asset.extras，导入端仍能恢复图层。
    json.asset.extras.bio.layers = document.layers
    json.asset.extras.bio.currentLayerId = document.currentLayerId
  }
  if (binary !== undefined) json.buffers = [{ byteLength: binary.length }]

  return { bytes: assembleGlb(json, binary), mimeType: 'model/gltf-binary', warnings }
}

/**
 * 复用 `bio-geo` 的文档写闸门，但把“合法”做成 `undefined`、错误摘要做成字符串。
 *
 * 单独包一层是为了让 `exportGltf` 的主体保持线性；校验失败一律是硬错误，
 * 与“个别对象不支持”的 warning 分开。
 */
function validateForExport(document: ArchDocument): string | undefined {
  const issues = validateArchDocument(document)
  if (!issues.some((issue) => issue.severity === 'error')) return undefined
  return issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message)
    .join('；')
}

/** 打包 GLB：12 字节头 + JSON chunk + 可选 BIN chunk，chunk 按规范补齐到 4 字节。 */
function assembleGlb(json: GltfDocument, binary: Uint8Array | undefined): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4
  const jsonChunkLength = jsonBytes.length + jsonPadding
  const binPadding = binary === undefined ? 0 : (4 - (binary.length % 4)) % 4
  const binChunkLength = binary === undefined ? 0 : binary.length + binPadding
  const totalLength = 12 + 8 + jsonChunkLength + (binary === undefined ? 0 : 8 + binChunkLength)

  const bytes = new Uint8Array(totalLength)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, totalLength, true)

  let offset = 12
  view.setUint32(offset, jsonChunkLength, true)
  view.setUint32(offset + 4, 0x4e4f534a, true) // 'JSON'
  offset += 8
  bytes.set(jsonBytes, offset)
  bytes.fill(0x20, offset + jsonBytes.length, offset + jsonChunkLength) // JSON 用空格补齐
  offset += jsonChunkLength

  if (binary !== undefined) {
    view.setUint32(offset, binChunkLength, true)
    view.setUint32(offset + 4, 0x004e4942, true) // 'BIN\0'
    offset += 8
    bytes.set(binary, offset)
    // 新建的 Uint8Array 已经是 0，BIN 的补齐字节保持 0 即可。
  }
  return bytes
}
