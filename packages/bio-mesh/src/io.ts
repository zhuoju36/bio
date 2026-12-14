/**
 * 三角网格 IO：OBJ / STL（ASCII + 二进制读）/ PLY（ASCII + 二进制读）。
 *
 * 设计取舍：
 *
 *  - **只做三角网格**。OBJ 的多边形按扇形三角化，STL 天生三角面，PLY 的
 *    face list 也按扇形三角化；四边/混合网格留给 M5b。
 *  - **解析器对损坏文件抛结构化错误**（`mesh-invalid-parameter` /
 *    `mesh-operation-failed`），不返回半个网格。校验器（`validateMeshData`）
 *    才遵守"报问题不抛"的约定。
 *  - **写出的数字用 9 位定点（STL）/ 最短往返十进制（OBJ、PLY）**：
 *    Float32 坐标往返后 bbox 误差远小于 1e-6 米。
 *  - STL 没有拓扑：读入后顶点按面展开，允许重复顶点；进布尔前必须
 *    `weldVertices` + `isManifold`。
 */

import { errorFromUnknown, meshError } from './errors.ts'
import {
  computeVertexNormals,
} from './geometry.ts'
import type { MeshData, MeshPolyTopology } from './types.ts'
import { validateMeshData } from './validate.ts'

/** ASCII 解码器（UTF-8；OBJ/PLY 头是 ASCII，非 ASCII 注释按替换字符处理）。 */
const TEXT_DECODER = new TextDecoder('utf-8')
const TEXT_ENCODER = new TextEncoder()

/** UTF-8 解码。 */
export function decodeText(bytes: Uint8Array): string {
  return TEXT_DECODER.decode(bytes)
}

/** UTF-8 编码。 */
export function encodeText(text: string): Uint8Array {
  return TEXT_ENCODER.encode(text)
}

/**
 * 由扁平坐标与三角索引构造 `MeshData`。
 *
 * 法线用面积加权顶点法线；`faceOfTriangle` 缺省全 0（网格没有 B-Rep 面）。
 * 索引越界抛 `mesh-invalid-parameter`——这是构造，不是校验器。
 */
export function buildMeshData(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  faceOfTriangle?: ArrayLike<number>,
  poly?: MeshPolyTopology,
): MeshData {
  if (positions.length % 3 !== 0) {
    throw meshError('mesh-invalid-parameter', `positions 长度 ${positions.length} 不是 3 的倍数`, 'positions')
  }
  if (indices.length % 3 !== 0) {
    throw meshError('mesh-invalid-parameter', `indices 长度 ${indices.length} 不是 3 的倍数`, 'indices')
  }
  const vertexCount = Math.floor(positions.length / 3)
  const indexArray = new Uint32Array(indices.length)
  for (let index = 0; index < indices.length; index += 1) {
    const value = indices[index]
    if (value === undefined || !Number.isInteger(value) || value < 0 || value >= vertexCount) {
      throw meshError(
        'mesh-invalid-parameter',
        `顶点下标 ${String(value)} 越界（顶点数 ${vertexCount}）`,
        `indices[${index}]`,
      )
    }
    indexArray[index] = value
  }
  const positionArray = new Float32Array(positions)
  for (let index = 0; index < positionArray.length; index += 1) {
    if (!Number.isFinite(positionArray[index])) {
      throw meshError('mesh-invalid-parameter', '坐标不是有限数', `positions[${index}]`)
    }
  }
  const triangleCount = Math.floor(indexArray.length / 3)
  const faces = new Uint32Array(triangleCount)
  if (faceOfTriangle !== undefined) {
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      faces[triangle] = faceOfTriangle[triangle] ?? 0
    }
  }
  const base: MeshData = {
    positions: positionArray,
    normals: computeVertexNormals(positionArray, indexArray),
    indices: indexArray,
    faceOfTriangle: faces,
    edges: [],
  }
  return poly === undefined ? base : { ...base, poly }
}

/** 共享多边形列表 → CSR `poly` 面表 + 派生三角缓存 + `faceOfTriangle` 映射。 */
function buildPolyAndTriangles(
  faces: readonly (readonly number[])[],
): { poly: MeshPolyTopology; indices: number[]; faceOfTriangle: number[] } {
  const offsets = new Uint32Array(faces.length + 1)
  const flatVertices: number[] = []
  const indices: number[] = []
  const faceOfTriangle: number[] = []
  offsets[0] = 0
  for (let f = 0; f < faces.length; f += 1) {
    const face = faces[f] ?? []
    for (let i = 0; i < face.length; i += 1) {
      flatVertices.push(face[i] ?? 0)
    }
    offsets[f + 1] = flatVertices.length
    for (let v = 1; v + 1 < face.length; v += 1) {
      const a = face[0]
      const b = face[v]
      const c = face[v + 1]
      if (a === undefined || b === undefined || c === undefined) continue
      indices.push(a, b, c)
      faceOfTriangle.push(f)
    }
  }
  return {
    poly: { faceOffsets: offsets, faceVertices: Uint32Array.from(flatVertices) },
    indices,
    faceOfTriangle,
  }
}

/* ─────────────────────────────── OBJ ─────────────────────────────── */

/**
 * 解析 OBJ 文本（UTF-8 字节亦可）。
 *
 * 只消费 `v` 与 `f`；`vt` / `vn` / 材质 / 分组忽略。`f` 支持
 * `v`、`v/vt`、`v//vn`、`v/vt/vn` 与负数索引；多边形按扇形三角化。
 */
export function parseObj(source: string | Uint8Array): MeshData {
  const text = typeof source === 'string' ? source : decodeText(source)
  const positions: number[] = []
  const faces: number[][] = []
  const lines = text.split(/\r?\n/)

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const raw = lines[lineIndex]
    if (raw === undefined) continue
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const tokens = line.split(/\s+/)
    const keyword = tokens[0]
    if (keyword === 'v') {
      if (tokens.length < 4) {
        throw meshError('mesh-invalid-parameter', `第 ${lineIndex + 1} 行 v 少于 3 个坐标`, `obj.line[${lineIndex + 1}]`)
      }
      const x = Number(tokens[1])
      const y = Number(tokens[2])
      const z = Number(tokens[3])
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw meshError('mesh-invalid-parameter', `第 ${lineIndex + 1} 行 v 坐标不是有限数`, `obj.line[${lineIndex + 1}]`)
      }
      positions.push(x, y, z)
    } else if (keyword === 'f') {
      const vertexCount = positions.length / 3
      const face: number[] = []
      for (let tokenIndex = 1; tokenIndex < tokens.length; tokenIndex += 1) {
        const token = tokens[tokenIndex]
        if (token === undefined) continue
        const head = token.split('/')[0] ?? ''
        const parsed = Number(head)
        if (!Number.isInteger(parsed) || parsed === 0) {
          throw meshError(
            'mesh-invalid-parameter',
            `第 ${lineIndex + 1} 行面索引 ${token} 不是非零整数`,
            `obj.line[${lineIndex + 1}]`,
          )
        }
        const vertex = parsed > 0 ? parsed - 1 : vertexCount + parsed
        if (vertex < 0 || vertex >= vertexCount) {
          throw meshError(
            'mesh-invalid-parameter',
            `第 ${lineIndex + 1} 行面索引 ${token} 越界（当前顶点数 ${vertexCount}）`,
            `obj.line[${lineIndex + 1}]`,
          )
        }
        face.push(vertex)
      }
      if (face.length < 3) {
        throw meshError('mesh-invalid-parameter', `第 ${lineIndex + 1} 行面少于 3 个顶点`, `obj.line[${lineIndex + 1}]`)
      }
      faces.push(face)
    }
  }

  const { poly, indices, faceOfTriangle } = buildPolyAndTriangles(faces)
  return buildMeshData(positions, indices, faceOfTriangle, faces.length > 0 ? poly : undefined)
}

/** 网格 → OBJ 文本（带 `poly` 面表时保留三/四/N-gon 原始多边形面；否则按三角面写出）。 */
export function writeObj(mesh: MeshData): string {
  assertWritable(mesh)
  const poly = mesh.poly
  const hasPoly = poly !== undefined && poly.faceOffsets.length >= 2
  const lines: string[] = [hasPoly ? '# bio-mesh OBJ (tri/quad/n-gon preserved)' : '# bio-mesh OBJ（三角网格）']
  for (let index = 0; index < mesh.positions.length; index += 3) {
    lines.push(
      `v ${formatNumber(mesh.positions[index] ?? 0)} ${formatNumber(mesh.positions[index + 1] ?? 0)} ${formatNumber(mesh.positions[index + 2] ?? 0)}`,
    )
  }
  if (hasPoly) {
    const faceCount = poly.faceOffsets.length - 1
    for (let f = 0; f < faceCount; f += 1) {
      const start = poly.faceOffsets[f] ?? 0
      const end = poly.faceOffsets[f + 1] ?? start
      const corners: number[] = []
      for (let c = start; c < end; c += 1) {
        corners.push((poly.faceVertices[c] ?? 0) + 1)
      }
      lines.push(`f ${corners.join(' ')}`)
    }
  } else {
    const triangleCount = Math.floor(mesh.indices.length / 3)
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const ia = (mesh.indices[triangle * 3] ?? 0) + 1
      const ib = (mesh.indices[triangle * 3 + 1] ?? 0) + 1
      const ic = (mesh.indices[triangle * 3 + 2] ?? 0) + 1
      lines.push(`f ${ia} ${ib} ${ic}`)
    }
  }
  return `${lines.join('\n')}\n`
}

/* ─────────────────────────────── STL ─────────────────────────────── */

/**
 * 解析 STL：自动识别 ASCII 与二进制（二进制头 80 字节 + uint32 三角数 + 50 字节/面）。
 *
 * STL 没有拓扑，返回的网格顶点按面展开（每个三角形 3 个顶点），三角数 =
 * 文件里的面数。重复顶点由调用方 `weldVertices` 处理。
 */
export function parseStl(bytes: Uint8Array): MeshData {
  if (!(bytes instanceof Uint8Array)) {
    throw meshError('mesh-invalid-parameter', 'STL 输入必须是 Uint8Array', 'bytes')
  }
  if (bytes.length === 0) {
    throw meshError('mesh-operation-failed', 'STL 文件为空', 'bytes')
  }
  if (bytes.length >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const triangleCount = view.getUint32(80, true)
    const expected = 84 + triangleCount * 50
    // 长度精确匹配优先：二进制文件头也可能以 "solid" 开头。
    if (expected === bytes.length) return parseBinaryStl(bytes, triangleCount)
    const head = decodeText(bytes.subarray(0, Math.min(84, bytes.length))).trimStart()
    if (!head.toLowerCase().startsWith('solid') && expected <= bytes.length) {
      return parseBinaryStl(bytes, triangleCount)
    }
  }
  const text = decodeText(bytes)
  const lower = text.toLowerCase()
  if (lower.trimStart().startsWith('solid') || lower.includes('facet')) {
    return parseAsciiStl(text)
  }
  if (bytes.length >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const triangleCount = view.getUint32(80, true)
    throw meshError(
      'mesh-operation-failed',
      `二进制 STL 长度不足：需要 ${84 + triangleCount * 50} 字节，实际 ${bytes.length}`,
      'bytes',
    )
  }
  throw meshError('mesh-operation-failed', '无法识别 STL 格式（既不是 ASCII 也不是二进制）', 'bytes')
}

function parseAsciiStl(text: string): MeshData {
  const positions: number[] = []
  const indices: number[] = []
  let current: number[] = []
  const lines = text.split(/\r?\n/)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = (lines[lineIndex] ?? '').trim()
    if (!line.toLowerCase().startsWith('vertex')) continue
    const tokens = line.split(/\s+/)
    if (tokens.length < 4) {
      throw meshError('mesh-operation-failed', `第 ${lineIndex + 1} 行 vertex 少于 3 个坐标`, `stl.line[${lineIndex + 1}]`)
    }
    const x = Number(tokens[1])
    const y = Number(tokens[2])
    const z = Number(tokens[3])
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw meshError('mesh-operation-failed', `第 ${lineIndex + 1} 行 vertex 坐标不是有限数`, `stl.line[${lineIndex + 1}]`)
    }
    current.push(x, y, z)
    if (current.length === 9) {
      const base = positions.length / 3
      positions.push(...current)
      indices.push(base, base + 1, base + 2)
      current = []
    }
  }
  if (current.length !== 0) {
    throw meshError('mesh-operation-failed', 'ASCII STL 顶点数不是 3 的倍数（文件被截断）', 'bytes')
  }
  return buildMeshData(positions, indices)
}

function parseBinaryStl(bytes: Uint8Array, triangleCount: number): MeshData {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const required = 84 + triangleCount * 50
  if (required > bytes.length) {
    throw meshError(
      'mesh-operation-failed',
      `二进制 STL 长度不足：需要 ${required} 字节，实际 ${bytes.length}`,
      'bytes',
    )
  }
  const positions = new Float32Array(triangleCount * 9)
  const indices = new Uint32Array(triangleCount * 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const offset = 84 + triangle * 50
    // 12 字节法线之后是 3 个顶点（每个 12 字节），最后 2 字节属性忽略。
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const base = offset + 12 + vertex * 12
      positions[(triangle * 3 + vertex) * 3] = view.getFloat32(base, true)
      positions[(triangle * 3 + vertex) * 3 + 1] = view.getFloat32(base + 4, true)
      positions[(triangle * 3 + vertex) * 3 + 2] = view.getFloat32(base + 8, true)
      indices[triangle * 3 + vertex] = triangle * 3 + vertex
    }
  }
  return buildMeshData(positions, indices)
}

/**
 * 三角网格 → ASCII STL。
 *
 * 面法线由顶点叉积重算（STL 的 facet normal 只是提示）。数字用 9 位定点，
 * 避免 `1e-7` 这类有的解析器不认的写法。
 */
export function writeStlAscii(mesh: MeshData, name = 'bio-mesh'): string {
  assertWritable(mesh)
  const safeName = name.replace(/[\r\n]+/g, ' ').trim() || 'bio-mesh'
  const lines: string[] = [`solid ${safeName}`]
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = mesh.indices[triangle * 3] ?? 0
    const ib = mesh.indices[triangle * 3 + 1] ?? 0
    const ic = mesh.indices[triangle * 3 + 2] ?? 0
    const ax = mesh.positions[ia * 3] ?? 0
    const ay = mesh.positions[ia * 3 + 1] ?? 0
    const az = mesh.positions[ia * 3 + 2] ?? 0
    const bx = mesh.positions[ib * 3] ?? 0
    const by = mesh.positions[ib * 3 + 1] ?? 0
    const bz = mesh.positions[ib * 3 + 2] ?? 0
    const cx = mesh.positions[ic * 3] ?? 0
    const cy = mesh.positions[ic * 3 + 1] ?? 0
    const cz = mesh.positions[ic * 3 + 2] ?? 0
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz)
    const normal = length > 0 ? [nx / length, ny / length, nz / length] : [0, 0, 0]
    lines.push(
      `  facet normal ${fixed(normal[0] ?? 0)} ${fixed(normal[1] ?? 0)} ${fixed(normal[2] ?? 0)}`,
    )
    lines.push('    outer loop')
    lines.push(`      vertex ${fixed(ax)} ${fixed(ay)} ${fixed(az)}`)
    lines.push(`      vertex ${fixed(bx)} ${fixed(by)} ${fixed(bz)}`)
    lines.push(`      vertex ${fixed(cx)} ${fixed(cy)} ${fixed(cz)}`)
    lines.push('    endloop')
    lines.push('  endfacet')
  }
  lines.push(`endsolid ${safeName}`)
  return `${lines.join('\n')}\n`
}

/* ─────────────────────────────── PLY ─────────────────────────────── */

type PlyScalarType =
  | 'char'
  | 'uchar'
  | 'short'
  | 'ushort'
  | 'int'
  | 'uint'
  | 'float'
  | 'double'
  | 'int8'
  | 'uint8'
  | 'int16'
  | 'uint16'
  | 'int32'
  | 'uint32'
  | 'float32'
  | 'float64'

interface PlyScalarProperty {
  readonly name: string
  readonly isList: false
  readonly type: PlyScalarType
}

interface PlyListProperty {
  readonly name: string
  readonly isList: true
  readonly countType: PlyScalarType
  readonly itemType: PlyScalarType
}

type PlyProperty = PlyScalarProperty | PlyListProperty

interface PlyElement {
  readonly name: string
  readonly count: number
  readonly properties: readonly PlyProperty[]
}

interface PlyHeader {
  readonly format: 'ascii' | 'binary_little_endian' | 'binary_big_endian'
  readonly elements: readonly PlyElement[]
  readonly dataOffset: number
}

/*
 * PLY 头可以声明任意大的 element count（`element custom 1000000000`），而
 * 数据区完全为空。若不设上限：
 *  - 0 属性的 element 每行不消费任何字节，循环会空转到十亿次（纯 CPU DoS）；
 *  - vertex/face 声明过大时，即使数据很快 EOF，先分配的数组也按声明值放大。
 * 这里给出显式的行数上限；0 属性 element 在数据区循环里直接跳过。
 */
const PLY_MAX_VERTICES = 5_000_000
const PLY_MAX_FACES = 5_000_000
const PLY_MAX_ELEMENT_ROWS = 20_000_000

const PLY_SCALAR_TYPES = new Set<string>([
  'char',
  'uchar',
  'short',
  'ushort',
  'int',
  'uint',
  'float',
  'double',
  'int8',
  'uint8',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'float32',
  'float64',
])

/**
 * 解析 PLY（ASCII / 二进制小端 / 二进制大端）。
 *
 * 只消费 `vertex` 的 x/y/z 与 `face` 的顶点索引列表；法线、颜色、UV 等属性
 * 读完即丢。非三角面按扇形三角化。
 */
export function parsePly(bytes: Uint8Array): MeshData {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw meshError('mesh-invalid-parameter', 'PLY 输入必须是非空 Uint8Array', 'bytes')
  }
  let header: PlyHeader
  try {
    header = parsePlyHeader(bytes)
  } catch (error) {
    throw errorFromUnknown(error, 'mesh-operation-failed', 'PLY 头解析失败', 'bytes')
  }
  const reader = new PlyDataReader(bytes, header)
  const positions: number[] = []
  const faceIndices: number[][] = []
  const vertexElement = header.elements.find((element) => element.name === 'vertex')
  if (vertexElement === undefined) {
    throw meshError('mesh-operation-failed', 'PLY 缺少 vertex 元素', 'bytes')
  }

  for (const element of header.elements) {
    if (element.name === 'vertex') {
      const scalarProperties = element.properties.filter((property) => !property.isList)
      const xIndex = scalarProperties.findIndex((property) => property.name === 'x')
      const yIndex = scalarProperties.findIndex((property) => property.name === 'y')
      const zIndex = scalarProperties.findIndex((property) => property.name === 'z')
      if (xIndex < 0 || yIndex < 0 || zIndex < 0) {
        throw meshError('mesh-operation-failed', 'PLY vertex 元素缺少 x/y/z 属性', 'bytes')
      }
      for (let row = 0; row < element.count; row += 1) {
        const values = readPlyRow(reader, element)
        const x = values.scalars[xIndex]
        const y = values.scalars[yIndex]
        const z = values.scalars[zIndex]
        if (x === undefined || y === undefined || z === undefined) {
          throw meshError('mesh-operation-failed', `PLY vertex 第 ${row} 行缺坐标`, 'bytes')
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw meshError('mesh-operation-failed', `PLY vertex 第 ${row} 行坐标不是有限数`, 'bytes')
        }
        positions.push(x, y, z)
      }
    } else if (element.name === 'face') {
      const listProperties = element.properties.filter((property) => property.isList)
      const listIndex = listProperties.findIndex(
        (property) =>
          property.name === 'vertex_indices' || property.name === 'vertex_index',
      )
      if (listIndex < 0) {
        throw meshError('mesh-operation-failed', 'PLY face 元素缺少 vertex_indices 列表', 'bytes')
      }
      for (let row = 0; row < element.count; row += 1) {
        const values = readPlyRow(reader, element)
        const list = values.lists[listIndex]
        if (list === undefined || list.length < 3) {
          throw meshError('mesh-operation-failed', `PLY face 第 ${row} 行少于 3 个顶点`, 'bytes')
        }
        faceIndices.push(list.map((value) => Math.trunc(value)))
      }
    } else if (element.properties.length > 0) {
      for (let row = 0; row < element.count; row += 1) readPlyRow(reader, element)
    }
    // 0 属性 element 不消费数据区：跳过即可（不能按 count 空转）。
  }

  if (positions.length / 3 !== vertexElement.count) {
    throw meshError(
      'mesh-operation-failed',
      `PLY 顶点数不符：头声明 ${vertexElement.count}，实际 ${positions.length / 3}`,
      'bytes',
    )
  }
  const { poly, indices, faceOfTriangle } = buildPolyAndTriangles(faceIndices)
  return buildMeshData(positions, indices, faceOfTriangle, faceIndices.length > 0 ? poly : undefined)
}

function parsePlyHeader(bytes: Uint8Array): PlyHeader {
  let offset = 0
  const lines: string[] = []
  let ended = false
  while (offset < bytes.length) {
    let end = offset
    while (end < bytes.length && bytes[end] !== 0x0a) end += 1
    let line = ''
    for (let index = offset; index < end; index += 1) {
      line += String.fromCharCode(bytes[index] ?? 0)
    }
    if (line.endsWith('\r')) line = line.slice(0, -1)
    offset = end < bytes.length ? end + 1 : end
    lines.push(line)
    if (line.trim() === 'end_header') {
      ended = true
      break
    }
  }
  if (!ended) throw meshError('mesh-operation-failed', 'PLY 缺少 end_header', 'bytes')
  if ((lines[0] ?? '').trim() !== 'ply') {
    throw meshError('mesh-operation-failed', 'PLY 头第一行不是 "ply"', 'bytes')
  }
  let format: PlyHeader['format'] | null = null
  const elements: PlyElement[] = []
  let current: { name: string; count: number; properties: PlyProperty[] } | null = null
  for (const raw of lines.slice(1)) {
    const tokens = raw.trim().split(/\s+/)
    const keyword = tokens[0]
    if (keyword === 'comment' || keyword === 'obj_info' || keyword === '') continue
    if (keyword === 'format') {
      const value = tokens[1]
      if (value === 'ascii' || value === 'binary_little_endian' || value === 'binary_big_endian') {
        format = value
      } else {
        throw meshError('mesh-operation-failed', `未知 PLY format：${String(value)}`, 'bytes')
      }
      continue
    }
    if (keyword === 'element') {
      const name = tokens[1]
      const count = Number(tokens[2])
      if (name === undefined || !Number.isInteger(count) || count < 0) {
        throw meshError('mesh-operation-failed', `PLY element 行不合法：${raw}`, 'bytes')
      }
      const limit =
        name === 'vertex'
          ? PLY_MAX_VERTICES
          : name === 'face'
            ? PLY_MAX_FACES
            : PLY_MAX_ELEMENT_ROWS
      if (count > limit) {
        throw meshError(
          'mesh-operation-failed',
          `PLY element ${name} 声明 ${count} 行，超过上限 ${limit}；请先抽稀/分割网格`,
          'bytes',
        )
      }
      current = { name, count, properties: [] }
      elements.push(current)
      continue
    }
    if (keyword === 'property') {
      if (current === null) throw meshError('mesh-operation-failed', 'PLY property 出现在 element 之前', 'bytes')
      if (tokens[1] === 'list') {
        const countType = tokens[2]
        const itemType = tokens[3]
        const name = tokens[4]
        if (
          countType === undefined ||
          itemType === undefined ||
          name === undefined ||
          !PLY_SCALAR_TYPES.has(countType) ||
          !PLY_SCALAR_TYPES.has(itemType)
        ) {
          throw meshError('mesh-operation-failed', `PLY list property 不合法：${raw}`, 'bytes')
        }
        current.properties.push({
          name,
          isList: true,
          countType: countType as PlyScalarType,
          itemType: itemType as PlyScalarType,
        })
      } else {
        const type = tokens[1]
        const name = tokens[2]
        if (type === undefined || name === undefined || !PLY_SCALAR_TYPES.has(type)) {
          throw meshError('mesh-operation-failed', `PLY property 不合法：${raw}`, 'bytes')
        }
        current.properties.push({ name, isList: false, type: type as PlyScalarType })
      }
    }
  }
  if (format === null) throw meshError('mesh-operation-failed', 'PLY 缺少 format 行', 'bytes')
  return { format, elements, dataOffset: offset }
}

interface PlyRow {
  readonly scalars: readonly number[]
  readonly lists: readonly (readonly number[])[]
}

function readPlyRow(reader: PlyDataReader, element: PlyElement): PlyRow {
  const scalars: number[] = []
  const lists: number[][] = []
  for (const property of element.properties) {
    if (property.isList) {
      const count = reader.readScalar(property.countType)
      if (!Number.isInteger(count) || count < 0 || count > 1_000_000) {
        throw meshError('mesh-operation-failed', `PLY list 长度不合法：${String(count)}`, 'bytes')
      }
      const items: number[] = []
      for (let index = 0; index < count; index += 1) {
        items.push(reader.readScalar(property.itemType))
      }
      lists.push(items)
    } else {
      scalars.push(reader.readScalar(property.type))
    }
  }
  return { scalars, lists }
}

/** PLY 数据区读取器：ASCII 用 token 流，二进制用 DataView。 */
class PlyDataReader {
  private readonly textTokens: string[] | null
  private tokenIndex = 0
  private readonly view: DataView | null
  private offset: number
  private readonly littleEndian: boolean

  constructor(bytes: Uint8Array, header: PlyHeader) {
    this.offset = header.dataOffset
    if (header.format === 'ascii') {
      const dataText = decodeText(bytes.subarray(header.dataOffset)).trim()
      this.textTokens = dataText.length === 0 ? [] : dataText.split(/\s+/)
      this.view = null
      this.littleEndian = true
    } else {
      this.textTokens = null
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      this.littleEndian = header.format === 'binary_little_endian'
    }
  }

  readScalar(type: PlyScalarType): number {
    if (this.textTokens !== null) {
      const token = this.textTokens[this.tokenIndex]
      this.tokenIndex += 1
      if (token === undefined) throw meshError('mesh-operation-failed', 'PLY 数据提前结束', 'bytes')
      const value = Number(token)
      if (!Number.isFinite(value)) {
        throw meshError('mesh-operation-failed', `PLY ASCII 数值不合法：${token}`, 'bytes')
      }
      return value
    }
    const view = this.view
    if (view === null) throw meshError('mesh-operation-failed', 'PLY 读取器未初始化', 'bytes')
    const little = this.littleEndian
    const offset = this.offset
    let value: number
    let size: number
    try {
      switch (type) {
        case 'char':
        case 'int8':
          value = view.getInt8(offset)
          size = 1
          break
        case 'uchar':
        case 'uint8':
          value = view.getUint8(offset)
          size = 1
          break
        case 'short':
        case 'int16':
          value = view.getInt16(offset, little)
          size = 2
          break
        case 'ushort':
        case 'uint16':
          value = view.getUint16(offset, little)
          size = 2
          break
        case 'int':
        case 'int32':
          value = view.getInt32(offset, little)
          size = 4
          break
        case 'uint':
        case 'uint32':
          value = view.getUint32(offset, little)
          size = 4
          break
        case 'float':
        case 'float32':
          value = view.getFloat32(offset, little)
          size = 4
          break
        case 'double':
        case 'float64':
          value = view.getFloat64(offset, little)
          size = 8
          break
      }
    } catch (error) {
      throw errorFromUnknown(error, 'mesh-operation-failed', 'PLY 二进制数据提前结束', 'bytes')
    }
    this.offset = offset + size
    return value
  }
}

/** 网格 → ASCII PLY（带 `poly` 面表时保留三/四/N-gon 原始多边形面；否则按三角面写出）。 */
export function writePly(mesh: MeshData): string {
  assertWritable(mesh)
  const poly = mesh.poly
  const hasPoly = poly !== undefined && poly.faceOffsets.length >= 2
  const faceCount = hasPoly ? poly.faceOffsets.length - 1 : Math.floor(mesh.indices.length / 3)
  const lines: string[] = [
    'ply',
    'format ascii 1.0',
    hasPoly ? 'comment bio-mesh poly mesh (tri/quad/n-gon preserved)' : 'comment bio-mesh triangle mesh',
    `element vertex ${mesh.positions.length / 3}`,
    'property float x',
    'property float y',
    'property float z',
    `element face ${faceCount}`,
    'property list uchar int vertex_indices',
    'end_header',
  ]
  for (let index = 0; index < mesh.positions.length; index += 3) {
    lines.push(
      `${formatNumber(mesh.positions[index] ?? 0)} ${formatNumber(mesh.positions[index + 1] ?? 0)} ${formatNumber(mesh.positions[index + 2] ?? 0)}`,
    )
  }
  if (hasPoly) {
    for (let f = 0; f < faceCount; f += 1) {
      const start = poly.faceOffsets[f] ?? 0
      const end = poly.faceOffsets[f + 1] ?? start
      const corners: number[] = []
      for (let c = start; c < end; c += 1) {
        corners.push(poly.faceVertices[c] ?? 0)
      }
      lines.push(`${corners.length} ${corners.join(' ')}`)
    }
  } else {
    for (let triangle = 0; triangle < faceCount; triangle += 1) {
      const ia = mesh.indices[triangle * 3] ?? 0
      const ib = mesh.indices[triangle * 3 + 1] ?? 0
      const ic = mesh.indices[triangle * 3 + 2] ?? 0
      lines.push(`3 ${ia} ${ib} ${ic}`)
    }
  }
  return `${lines.join('\n')}\n`
}

/* ─────────────────────────────── 辅助 ─────────────────────────────── */

function assertWritable(mesh: MeshData): void {
  const issues = validateMeshData(mesh)
  const first = issues[0]
  if (first !== undefined) {
    throw meshError('mesh-invalid-parameter', first.message, first.field)
  }
}

/** 最短往返十进制：Float32 → double → 同一 Float32。 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return String(value)
}

/** STL 定点 9 位（外部解析器兼容性优先）。 */
function fixed(value: number): string {
  if (!Number.isFinite(value)) return '0.000000000'
  return value.toFixed(9)
}
