/**
 * 测试夹具（只在测试编译里使用，不进 dist）。
 *
 * 用**纯 JS 数组**构造立方体，避免测试依赖 wasm：bio-mesh 是零依赖包，
 * 它的测试不应该因为内核装载失败而失败。
 */

import assert from 'node:assert/strict'

import { buildMeshData, isMeshKernelError, computeVertexNormals } from './index.ts'
import type { MeshData, MeshKernelError, MeshErrorCode } from './index.ts'

/** 单位立方体（8 顶点 / 12 三角形，外向）。 */
export function weldedCube(): MeshData {
  const positions = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]
  const indices = [
    0, 2, 1, 0, 3, 2, // 底（-Z）
    4, 5, 6, 4, 6, 7, // 顶（+Z）
    0, 1, 5, 0, 5, 4, // 前（-Y）
    3, 7, 6, 3, 6, 2, // 后（+Y）
    0, 4, 7, 0, 7, 3, // 左（-X）
    1, 2, 6, 1, 6, 5, // 右（+X）
  ]
  return buildMeshData(positions, indices)
}

/** 按面展开的立方体（36 顶点 / 12 三角形），模拟 B-Rep 网格化与 STL 导入。 */
export function expandedCube(): MeshData {
  const cube = weldedCube()
  const positions: number[] = []
  const indices: number[] = []
  for (let triangle = 0; triangle < cube.indices.length / 3; triangle += 1) {
    const base = positions.length / 3
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = cube.indices[triangle * 3 + corner] ?? 0
      positions.push(
        cube.positions[vertex * 3] ?? 0,
        cube.positions[vertex * 3 + 1] ?? 0,
        cube.positions[vertex * 3 + 2] ?? 0,
      )
    }
    indices.push(base, base + 1, base + 2)
  }
  return {
    positions: new Float32Array(positions),
    normals: computeVertexNormals(new Float32Array(positions), new Uint32Array(indices)),
    indices: new Uint32Array(indices),
    faceOfTriangle: new Uint32Array(12),
    edges: [],
  }
}

/** 朝内的单位立方体（法线/体积为负）。 */
export function inwardCube(): MeshData {
  const cube = weldedCube()
  const indices = new Uint32Array(cube.indices)
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    const second = indices[triangle * 3 + 1]
    const third = indices[triangle * 3 + 2]
    if (second === undefined || third === undefined) continue
    indices[triangle * 3 + 1] = third
    indices[triangle * 3 + 2] = second
  }
  return {
    positions: cube.positions,
    normals: computeVertexNormals(cube.positions, indices),
    indices,
    faceOfTriangle: new Uint32Array(12),
    edges: [],
  }
}

/** 去掉一个三角形的立方体（有 3 条边界边）。 */
export function openCube(): MeshData {
  const cube = weldedCube()
  return {
    positions: cube.positions,
    normals: cube.normals,
    indices: cube.indices.slice(0, cube.indices.length - 3),
    faceOfTriangle: cube.faceOfTriangle.slice(0, cube.faceOfTriangle.length - 1),
    edges: [],
  }
}

/** 断言函数以指定的结构化网格错误失败。 */
export function expectMeshError(code: MeshErrorCode, run: () => unknown): MeshKernelError {
  try {
    run()
  } catch (error) {
    assert.ok(isMeshKernelError(error), `期望 MeshKernelError，实际 ${String(error)}`)
    assert.equal(error.code, code)
    return error
  }
  assert.fail(`期望抛出 ${code}，实际没有抛`)
}

/** 三角网格 → 二进制 STL（用于测试二进制读取路径）。 */
export function encodeBinaryStl(mesh: MeshData): Uint8Array {
  const triangleCount = mesh.indices.length / 3
  const bytes = new Uint8Array(84 + triangleCount * 50)
  const view = new DataView(bytes.buffer)
  view.setUint32(80, triangleCount, true)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = 84 + triangle * 50
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = mesh.indices[triangle * 3 + corner] ?? 0
      view.setFloat32(base + 12 + corner * 12, mesh.positions[vertex * 3] ?? 0, true)
      view.setFloat32(base + 12 + corner * 12 + 4, mesh.positions[vertex * 3 + 1] ?? 0, true)
      view.setFloat32(base + 12 + corner * 12 + 8, mesh.positions[vertex * 3 + 2] ?? 0, true)
    }
  }
  return bytes
}

/** 三角网格 → 二进制小端 PLY（用于测试二进制读取路径）。 */
export function encodeBinaryPly(mesh: MeshData): Uint8Array {
  const triangleCount = mesh.indices.length / 3
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${mesh.positions.length / 3}`,
    'property float x',
    'property float y',
    'property float z',
    `element face ${triangleCount}`,
    'property list uchar int vertex_indices',
    'end_header',
    '',
  ].join('\n')
  const headerBytes = new TextEncoder().encode(header)
  const vertexBytes = (mesh.positions.length / 3) * 12
  const faceBytes = triangleCount * 13
  const bytes = new Uint8Array(headerBytes.length + vertexBytes + faceBytes)
  bytes.set(headerBytes, 0)
  const view = new DataView(bytes.buffer)
  let offset = headerBytes.length
  for (let index = 0; index < mesh.positions.length; index += 3) {
    view.setFloat32(offset, mesh.positions[index] ?? 0, true)
    view.setFloat32(offset + 4, mesh.positions[index + 1] ?? 0, true)
    view.setFloat32(offset + 8, mesh.positions[index + 2] ?? 0, true)
    offset += 12
  }
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    view.setUint8(offset, 3)
    offset += 1
    for (let corner = 0; corner < 3; corner += 1) {
      view.setInt32(offset, mesh.indices[triangle * 3 + corner] ?? 0, true)
      offset += 4
    }
  }
  return bytes
}

/**
 * z=0 平面上的规则网格（`columns × rows` 个方格，2× 三角形）。
 *
 * 用于验证重网格的边界处理：矩形边界有 4 个 90° 拐角（应被钉住）和若干
 * 直边上的点（只沿边界滑动），包围盒不能被松弛"抹圆"。
 */
export function gridPlane(columns = 4, rows = 2, spacing = 1): MeshData {
  const positions: number[] = []
  for (let row = 0; row <= rows; row += 1) {
    for (let column = 0; column <= columns; column += 1) {
      positions.push(column * spacing, row * spacing, 0)
    }
  }
  const indices: number[] = []
  const stride = columns + 1
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = row * stride + column
      const b = a + 1
      const d = a + stride
      const c = d + 1
      // 逆时针（法向 +Z）：(a,b,c) 与 (a,c,d)。
      indices.push(a, b, c, a, c, d)
    }
  }
  return buildMeshData(positions, indices)
}

/**
 * 闭合圆柱（半径 0.5、高 1、`segments` 边），体积 `π·0.25`。
 *
 * 与 `bio-mesh-manifold` 的夹具同源：64 边 = 256 个三角形。这里复制一份是为了
 * 让 `bio-mesh` 的测试不依赖 wasm 包（本包零运行时依赖的约定）。
 */
export function cylinderMesh(segments = 64): MeshData {
  const radius = 0.5
  const positions: number[] = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0)
  }
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 1)
  }
  const bottomCenter = positions.length / 3
  positions.push(0, 0, 0)
  const topCenter = positions.length / 3
  positions.push(0, 0, 1)

  const indices: number[] = []
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments
    indices.push(index, next, segments + next)
    indices.push(index, segments + next, segments + index)
    indices.push(bottomCenter, next, index)
    indices.push(topCenter, segments + index, segments + next)
  }
  return buildMeshData(positions, indices)
}

/** 三条三角形共用一条边（非流形边）的畸形网格：重网格必须显式拒绝。 */
export function nonManifoldFan(): MeshData {
  return buildMeshData(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
    [0, 1, 2, 1, 0, 3, 0, 1, 4],
  )
}
