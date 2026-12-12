/**
 * `geom-sidecar --model` 响应字段读取（协议 → 契约对象的共享翻译层）。
 *
 * sidecar 的响应是 `unknown`：会话层只确认"是 JSON 对象且带布尔 ok"，字段仍是
 * 逐 op 解析的。本模块把**响应**字段的读取集中起来——类型不对时抛
 * `solid-operation-failed`（协议异常，不是调用方参数错），并带精确 `field`。
 *
 * 与 `kernel.ts` 里读**请求**参数的校验区分开：请求参数错是
 * `solid-invalid-parameter`，响应缺字段是服务端协议错。两套错误码不能混。
 *
 * body / curve / surface / shape 四条路径共用这里，避免各自抄一份
 * "长度 3 的数值数组 / TypedArray 摊平 / edges 解析"。
 */

import { isFiniteNumber, solidError } from '@building-in-one/bio-solid'
import type { MeshData, MeshEdge, SolidBBox, Vec3 } from '@building-in-one/bio-solid'

import type { GeomModelResponse } from './session.ts'

/** 响应不符合协议：`solid-operation-failed` + 精确字段（不是调用方的参数错）。 */
export function protocolError(message: string, field?: string) {
  return solidError('solid-operation-failed', `geom-sidecar 响应异常：${message}`, field)
}

export function requireNumberField(response: GeomModelResponse, field: string): number {
  const value = response[field]
  if (!isFiniteNumber(value)) throw protocolError(`缺少有限数值字段 ${field}`, field)
  return value
}

/** 可选数值字段：缺省返回 `undefined`；给了但不是有限数 → 协议错误。 */
export function requireOptionalNumberField(
  response: GeomModelResponse,
  field: string,
): number | undefined {
  const value = response[field]
  if (value === undefined || value === null) return undefined
  if (!isFiniteNumber(value)) throw protocolError(`字段 ${field} 必须是有限数值`, field)
  return value
}

export function requireIntegerField(response: GeomModelResponse, field: string): number {
  const value = requireNumberField(response, field)
  if (!Number.isInteger(value) || value < 0) throw protocolError(`${field} 必须是非负整数`, field)
  return value
}

export function requireBooleanField(response: GeomModelResponse, field: string): boolean {
  const value = response[field]
  if (typeof value !== 'boolean') throw protocolError(`缺少布尔字段 ${field}`, field)
  return value
}

export function requireStringField(response: GeomModelResponse, field: string): string {
  const value = response[field]
  if (typeof value !== 'string' || value === '') {
    throw protocolError(`缺少非空字符串字段 ${field}`, field)
  }
  return value
}

/** `kind` 字段：必须是调用方给出的合法取值之一（大小写敏感，不做别名）。 */
export function requireKind<T extends string>(
  response: GeomModelResponse,
  allowed: readonly T[],
  field = 'kind',
): T {
  const value = response[field]
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw protocolError(
      `${field} 不是支持的取值：${String(value)}（可选 ${allowed.join(' / ')}）`,
      field,
    )
  }
  return value as T
}

export function requireNumberArray(response: GeomModelResponse, field: string): number[] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数值数组`, field)
  const numbers: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!isFiniteNumber(item)) {
      throw protocolError(`${field}[${index}] 必须是有限数值`, `${field}[${index}]`)
    }
    numbers.push(item)
  }
  return numbers
}

export function requireIntegerArray(response: GeomModelResponse, field: string): number[] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是整数数组`, field)
  const numbers: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!isFiniteNumber(item) || !Number.isInteger(item)) {
      throw protocolError(`${field}[${index}] 必须是整数`, `${field}[${index}]`)
    }
    numbers.push(item)
  }
  return numbers
}

export function requireNumberTriples(response: GeomModelResponse, field: string): Vec3[] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  const triples: Vec3[] = []
  for (let index = 0; index < value.length; index += 1) {
    triples.push(requireTriple(value[index], `${field}[${index}]`))
  }
  return triples
}

export function requireIndexTriples(response: GeomModelResponse, field: string): number[][] {
  const value = response[field]
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  const triples: number[][] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!Array.isArray(item) || item.length !== 3) {
      throw protocolError(`${field}[${index}] 必须是长度 3 的下标数组`, `${field}[${index}]`)
    }
    const triple: number[] = []
    for (let corner = 0; corner < 3; corner += 1) {
      const component: unknown = item[corner]
      if (!isFiniteNumber(component) || !Number.isInteger(component) || component < 0) {
        throw protocolError(
          `${field}[${index}][${corner}] 必须是非负整数`,
          `${field}[${index}]`,
        )
      }
      triple.push(component)
    }
    triples.push(triple)
  }
  return triples
}

/** 单个 `[x,y,z]`：协议字段，非有限数按服务端响应异常处理。 */
export function requireTriple(value: unknown, field: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw protocolError(`${field} 必须是长度 3 的数值数组`, field)
  }
  const triple: number[] = []
  for (let axis = 0; axis < 3; axis += 1) {
    const component: unknown = value[axis]
    if (!isFiniteNumber(component)) {
      throw protocolError(`${field}[${axis}] 必须是有限数值`, field)
    }
    triple.push(component)
  }
  return [triple[0] as number, triple[1] as number, triple[2] as number]
}

export function requireBounds(response: GeomModelResponse): SolidBBox {
  const value = response['bounds']
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('缺少 bounds 对象', 'bounds')
  }
  const record = value as { min?: unknown; max?: unknown }
  return {
    min: requireTriple(record.min, 'bounds.min'),
    max: requireTriple(record.max, 'bounds.max'),
  }
}

/**
 * 射线命中（协议 §9 的 `hit` 字段，`body.raycast` / `shape.raycast` 共用）。
 *
 * 字段与 `bio-solid` 的 `RayHit` / `GeoShapeRayHit` 一一对应：`face` → `faceId`，
 * `point` / `distance` / `normal` 同名；`normal` 可省（协议当前总是给，归一化
 * 实现里按"给了才透出"处理，不伪造）。
 */
export interface RayHitPayload {
  faceId: number
  point: Vec3
  distance: number
  normal?: Vec3
}

/**
 * 读 `hit`：`null` = 无交（成功语义，不是错误）；对象 = 命中。
 *
 * `hit` 字段缺失是**协议异常**（sidecar 必须显式给 `null`），不是"没命中"；
 * `face` 必须是非负整数、`distance` 必须是非负有限数（米），否则 `field`
 * 指向 `hit.*`。
 */
export function readRayHit(response: GeomModelResponse): RayHitPayload | null {
  if (!('hit' in response)) throw protocolError('缺少 hit 字段（未命中用 null）', 'hit')
  const value = response['hit']
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw protocolError('hit 必须是对象或 null', 'hit')
  }
  const record = value as { face?: unknown; point?: unknown; distance?: unknown; normal?: unknown }
  const faceId = requireHitFaceId(record.face)
  const point = requireTriple(record.point, 'hit.point')
  const distance = requireHitDistance(record.distance)
  const normal = record.normal
  if (normal === undefined || normal === null) return { faceId, point, distance }
  return { faceId, point, distance, normal: requireTriple(normal, 'hit.normal') }
}

function requireHitFaceId(value: unknown): number {
  if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 0) {
    throw protocolError('hit.face 必须是非负整数', 'hit.face')
  }
  return value
}

function requireHitDistance(value: unknown): number {
  if (!isFiniteNumber(value) || value < 0) {
    throw protocolError('hit.distance 必须是非负有限数值', 'hit.distance')
  }
  return value
}

/** `faceOfTriangle`：每三角形一个非负整数面序号。 */
function requireTriangleFaceIds(response: GeomModelResponse): Uint32Array {
  const value = response['faceOfTriangle']
  if (value instanceof Uint32Array) return value
  if (!Array.isArray(value)) throw protocolError('缺少 faceOfTriangle 数组', 'faceOfTriangle')
  const faceOfTriangle = new Uint32Array(value.length)
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!isFiniteNumber(item) || !Number.isInteger(item) || item < 0) {
      throw protocolError(`faceOfTriangle[${index}] 必须是非负整数`, 'faceOfTriangle')
    }
    faceOfTriangle[index] = item
  }
  return faceOfTriangle
}

/**
 * 真实边折线（`MeshEdge[]`）。
 *
 * - 缺省（`edges` 不存在）按空数组：`/api/solid/tessellate` 的响应没有边；
 * - `faceIds` 可省（契约允许）；给了就必须是非负整数数组。
 */
function requireMeshEdges(value: unknown): MeshEdge[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw protocolError('edges 必须是数组', 'edges')
  const edges: MeshEdge[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw protocolError(`edges[${index}] 必须是对象`, `edges[${index}]`)
    }
    const record = item as { points?: unknown; faceIds?: unknown }
    const flat = readFloatFlatOrTriples(record.points, `edges[${index}].points`)
    if (record.faceIds === undefined) {
      edges.push({ points: flat })
      continue
    }
    if (record.faceIds instanceof Uint32Array) {
      edges.push({ points: flat, faceIds: record.faceIds })
      continue
    }
    if (!Array.isArray(record.faceIds)) {
      throw protocolError(`edges[${index}].faceIds 必须是数组`, `edges[${index}].faceIds`)
    }
    const faceIds = new Uint32Array(record.faceIds.length)
    for (let face = 0; face < record.faceIds.length; face += 1) {
      const component: unknown = record.faceIds[face]
      if (!isFiniteNumber(component) || !Number.isInteger(component) || component < 0) {
        throw protocolError(
          `edges[${index}].faceIds[${face}] 必须是非负整数`,
          `edges[${index}].faceIds`,
        )
      }
      faceIds[face] = component
    }
    edges.push({ points: flat, faceIds })
  }
  return edges
}

/**
 * 读取扁平 `[x, y, z, ...]` 或嵌套 `[[x, y, z], ...]` 坐标列表为 Float32Array。
 */
function readFloatFlatOrTriples(value: unknown, field: string): Float32Array {
  if (value instanceof Float32Array) {
    if (value.length % 3 !== 0) {
      throw protocolError(`${field} 扁平数组长度必须是 3 的倍数`, field)
    }
    return value
  }
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  if (value.length === 0) return new Float32Array(0)
  if (typeof value[0] === 'number') {
    if (value.length % 3 !== 0) {
      throw protocolError(`${field} 扁平数组长度必须是 3 的倍数`, field)
    }
    const flat = new Float32Array(value.length)
    for (let index = 0; index < value.length; index += 1) {
      const item: unknown = value[index]
      if (!isFiniteNumber(item)) {
        throw protocolError(`${field}[${index}] 必须是有限数值`, field)
      }
      flat[index] = item
    }
    return flat
  }
  const flat = new Float32Array(value.length * 3)
  for (let index = 0; index < value.length; index += 1) {
    const triple = requireTriple(value[index], `${field}[${index}]`)
    flat[index * 3] = triple[0]
    flat[index * 3 + 1] = triple[1]
    flat[index * 3 + 2] = triple[2]
  }
  return flat
}

/**
 * 读取扁平 `[i0, i1, i2, ...]` 或嵌套 `[[i0, i1, i2], ...]` 下标列表为 Uint32Array。
 */
function readIndexFlatOrTriples(value: unknown, field: string): Uint32Array {
  if (value instanceof Uint32Array) {
    if (value.length % 3 !== 0) {
      throw protocolError(`${field} 扁平数组长度必须是 3 的倍数`, field)
    }
    return value
  }
  if (!Array.isArray(value)) throw protocolError(`${field} 必须是数组`, field)
  if (value.length === 0) return new Uint32Array(0)
  if (typeof value[0] === 'number') {
    if (value.length % 3 !== 0) {
      throw protocolError(`${field} 扁平数组长度必须是 3 的倍数`, field)
    }
    const flat = new Uint32Array(value.length)
    for (let index = 0; index < value.length; index += 1) {
      const item: unknown = value[index]
      if (!isFiniteNumber(item) || !Number.isInteger(item) || item < 0) {
        throw protocolError(`${field}[${index}] 必须是非负整数`, field)
      }
      flat[index] = item
    }
    return flat
  }
  const triples: number[][] = []
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index]
    if (!Array.isArray(item) || item.length !== 3) {
      throw protocolError(`${field}[${index}] 必须是长度 3 的下标数组`, `${field}[${index}]`)
    }
    const triple: number[] = []
    for (let corner = 0; corner < 3; corner += 1) {
      const component: unknown = item[corner]
      if (!isFiniteNumber(component) || !Number.isInteger(component) || component < 0) {
        throw protocolError(
          `${field}[${index}][${corner}] 必须是非负整数`,
          `${field}[${index}]`,
        )
      }
      triple.push(component)
    }
    triples.push(triple)
  }
  return flattenIndexTriples(triples)
}

/**
 * sidecar 网格响应 → 契约 {@link MeshData}。
 *
 * 列式布局与 wasm/native 相同；同时支持侧车 `flat: true` 扁平一维数组与旧版
 * 嵌套三元组。所有 TypedArray 在这里一次性建好，调用方不再逐字段做类型判断。
 */
export function readMesh(response: GeomModelResponse): MeshData {
  const positions = readFloatFlatOrTriples(response['positions'], 'positions')
  const normals = readFloatFlatOrTriples(response['normals'], 'normals')
  const indices = readIndexFlatOrTriples(response['indices'], 'indices')
  const faceOfTriangle = requireTriangleFaceIds(response)
  const edges = requireMeshEdges(response['edges'])
  return { positions, normals, indices, faceOfTriangle, edges }
}

export function flattenTriples(triples: readonly (readonly number[])[]): Float32Array {
  const flat = new Float32Array(triples.length * 3)
  for (let index = 0; index < triples.length; index += 1) {
    const triple = triples[index]
    if (triple === undefined) continue
    flat[index * 3] = triple[0] as number
    flat[index * 3 + 1] = triple[1] as number
    flat[index * 3 + 2] = triple[2] as number
  }
  return flat
}

export function flattenIndexTriples(triples: readonly (readonly number[])[]): Uint32Array {
  const flat = new Uint32Array(triples.length * 3)
  for (let index = 0; index < triples.length; index += 1) {
    const triple = triples[index]
    if (triple === undefined) continue
    flat[index * 3] = triple[0] as number
    flat[index * 3 + 1] = triple[1] as number
    flat[index * 3 + 2] = triple[2] as number
  }
  return flat
}
