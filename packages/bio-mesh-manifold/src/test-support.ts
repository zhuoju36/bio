/**
 * 测试夹具：用纯 JS 数组造闭合网格，不依赖 wasm 造几何。
 *
 * 布尔/减面的**被测对象**是内核本身；输入几何越简单、越可解析，失败时越容易
 * 判断是"输入不对"还是"内核不对"。
 */

import { buildMeshData } from '@building-in-one/bio-mesh'
import type { MeshData } from '@building-in-one/bio-mesh'

/** 单位立方体 `[0,1]³`（8 顶点 / 12 三角形，外向）。 */
export function unitCube(offset: readonly [number, number, number] = [0, 0, 0]): MeshData {
  const [dx, dy, dz] = offset
  const positions = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ].map((value, index) => value + (index % 3 === 0 ? dx : index % 3 === 1 ? dy : dz))
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]
  return buildMeshData(positions, indices)
}

/**
 * 闭合圆柱（半径 0.5、高 1、64 边），体积 `π·0.25`。
 *
 * 用 256 个三角形给减面留出"减半"的空间；立方体只有 12 个三角形，减半后
 * 体积误差没有统计意义。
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
    // 侧面（外向）：切向 × Z = 径向。
    indices.push(index, next, segments + next)
    indices.push(index, segments + next, segments + index)
    // 底盖（-Z）与顶盖（+Z）。
    indices.push(bottomCenter, next, index)
    indices.push(topCenter, segments + index, segments + next)
  }
  return buildMeshData(positions, indices)
}

/** 按面展开的立方体（用于验证 repair 的焊接统计）。 */
export function expandedCube(): MeshData {
  const cube = unitCube()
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
  return buildMeshData(positions, indices)
}

/** 缺一个三角形的立方体（非流形/有边界，进布尔应被拒绝）。 */
export function openCube(): MeshData {
  const cube = unitCube()
  return buildMeshData(
    cube.positions,
    cube.indices.slice(0, cube.indices.length - 3),
  )
}

/** 三条三角形共用一条边的畸形网格：重网格必须拒绝（非流形）。 */
export function nonManifoldFan(): MeshData {
  return buildMeshData(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
    [0, 1, 2, 1, 0, 3, 0, 1, 4],
  )
}
