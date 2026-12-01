/**
 * wasm 原始三角形 → `bio-mesh` 的 `MeshData`。
 *
 * 为什么法线不直接 import `@building-in-one/bio-mesh` 的 `computeVertexNormals`：
 *
 *  - 本包的运行时代码只依赖 `bio-mesh` 的**类型**（`import type`），这样 worker
 *    启动时不需要把 `bio-mesh` 的整条 ESM 依赖图拉起来，启动路径更短；
 *  - 任务约定把提网格产物留在包内，避免以后 `bio-mesh` 反向依赖 SDF 时出现环。
 *
 * 算法与 `bio-mesh` 的同名函数一致（面积加权顶点法线、孤立顶点退回 `[0,0,1]`），
 * 测试里交叉校验过；数值精度是 float32，与 libfive 内部一致。
 */

import type { MeshData } from '@building-in-one/bio-mesh'

import { sdfError } from './types.ts'

/** 构建 `MeshData`：校验索引/坐标结构，补法线与 faceOfTriangle。 */
export function buildSdfMeshData(positions: Float32Array, indices: Uint32Array): MeshData {
  if (positions.length % 3 !== 0) {
    throw sdfError(
      'sdf-kernel-error',
      `libfive 返回的 positions 长度 ${positions.length} 不是 3 的倍数`,
      'mesh.positions',
    )
  }
  if (indices.length % 3 !== 0) {
    throw sdfError(
      'sdf-kernel-error',
      `libfive 返回的 indices 长度 ${indices.length} 不是 3 的倍数`,
      'mesh.indices',
    )
  }
  const vertexCount = Math.floor(positions.length / 3)
  for (let index = 0; index < positions.length; index += 1) {
    if (!Number.isFinite(positions[index])) {
      throw sdfError('sdf-kernel-error', 'libfive 返回了非有限坐标', `mesh.positions[${index}]`)
    }
  }
  for (let index = 0; index < indices.length; index += 1) {
    const vertex = indices[index]
    if (vertex === undefined || vertex < 0 || vertex >= vertexCount) {
      throw sdfError(
        'sdf-kernel-error',
        `libfive 返回的顶点下标 ${String(vertex)} 越界（顶点数 ${vertexCount}）`,
        `mesh.indices[${index}]`,
      )
    }
  }
  const triangleCount = Math.floor(indices.length / 3)
  return {
    positions,
    normals: computeSdfVertexNormals(positions, indices),
    indices,
    faceOfTriangle: new Uint32Array(triangleCount),
    edges: [],
  }
}

/** 面积加权顶点法线（单位向量）；孤立顶点退回 `[0,0,1]`。 */
export function computeSdfVertexNormals(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): Float32Array {
  const vertexCount = Math.floor(positions.length / 3)
  const normals = new Float32Array(vertexCount * 3)
  const triangleCount = Math.floor(indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3]
    const ib = indices[triangle * 3 + 1]
    const ic = indices[triangle * 3 + 2]
    if (ia === undefined || ib === undefined || ic === undefined) continue
    const a = readVertex(positions, ia)
    const b = readVertex(positions, ib)
    const c = readVertex(positions, ic)
    if (a === null || b === null || c === null) continue
    const [ax, ay, az] = a
    const [bx, by, bz] = b
    const [cx, cy, cz] = c
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    // 不归一化叉积：面积越大权重越高，曲面法线更稳定。
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const index of [ia, ib, ic]) {
      normals[index * 3] = (normals[index * 3] ?? 0) + nx
      normals[index * 3 + 1] = (normals[index * 3 + 1] ?? 0) + ny
      normals[index * 3 + 2] = (normals[index * 3 + 2] ?? 0) + nz
    }
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = normals[vertex * 3] ?? 0
    const y = normals[vertex * 3 + 1] ?? 0
    const z = normals[vertex * 3 + 2] ?? 0
    const length = Math.hypot(x, y, z)
    if (length > 0 && Number.isFinite(length)) {
      normals[vertex * 3] = x / length
      normals[vertex * 3 + 1] = y / length
      normals[vertex * 3 + 2] = z / length
    } else {
      normals[vertex * 3 + 2] = 1
    }
  }
  return normals
}

/** 读一个顶点；越界或非有限返回 null（不抛，调用方跳过该三角形）。 */
function readVertex(
  positions: ArrayLike<number>,
  index: number,
): readonly [number, number, number] | null {
  const x = positions[index * 3]
  const y = positions[index * 3 + 1]
  const z = positions[index * 3 + 2]
  if (x === undefined || y === undefined || z === undefined) return null
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return [x, y, z]
}
