/**
 * 多网格合并（Join / Weld，M3/P250）纯函数。
 *
 * Rhino 的 Join 不是布尔：它只把多个网格的顶点/三角拼进一个对象，并合并**位置
 * 重合**的顶点，让共享边界真正连起来；重叠/相交的实体不会因此变成自交实体。
 * 因此这里：
 *
 *  - 不删除任何输入面（不做 union），也不做自交检查；
 *  - 按 `tolerance` 焊接重合顶点（缺省 0 = 只合并坐标完全相同的点）；
 *  - 输出经 `buildMeshData` 重算法向；输入网格不被修改。
 *
 * 水密检查如实报告：两个互不相交的闭合立方体 join 后仍然是水密（每条边恰好
 * 2 面），但它们的体积相加；两个共享一个面的立方体 join 会出现被 4 个三角形
 * 使用的边（共享面上的两对面 + 两侧），报告非流形而不是假装成功。
 */

import { meshError } from './errors.ts'
import { checkWatertight } from './geometry.ts'
import { buildMeshData } from './io.ts'
import { weldVertices } from './repair.ts'
import type { MeshData, MeshJoinOptions, MeshJoinStats } from './types.ts'

/** 合并结果（契约层的 `MeshJoinResult` 再补 meshId/info）。 */
export interface MeshJoinOutcome {
  readonly mesh: MeshData
  readonly stats: MeshJoinStats
}

function readTolerance(options?: MeshJoinOptions): number {
  const tolerance = options?.tolerance
  if (tolerance === undefined) return 0
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
    throw meshError(
      'mesh-invalid-parameter',
      'tolerance 必须是非负有限数（米，0 = 只合并完全重合点）',
      'tolerance',
    )
  }
  return tolerance
}

/**
 * 把多个网格拼成一个（顶点坐标相同/在容差内的焊成一个）。
 *
 * 至少需要 1 个网格；空数组报 `mesh-invalid-parameter`。`inputMeshes` 是数组
 * 长度，不是去重后的壳数——两个同 id 网格传两次会得到两份几何，由内核层
 * 拒绝重复 meshId（会话 id 重复没有意义）。
 */
export function joinMeshes(
  meshes: readonly MeshData[],
  options?: MeshJoinOptions,
): MeshJoinOutcome {
  if (!Array.isArray(meshes) || meshes.length === 0) {
    throw meshError('mesh-invalid-parameter', 'join 至少需要 1 个网格', 'meshIds')
  }
  const tolerance = readTolerance(options)
  const positions: number[] = []
  const indices: number[] = []
  let inputVertices = 0
  let inputTriangles = 0
  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const mesh = meshes[meshIndex]
    if (mesh === undefined) {
      throw meshError(
        'mesh-invalid-parameter',
        `meshIds[${meshIndex}] 没有对应网格`,
        `meshIds[${meshIndex}]`,
      )
    }
    if (
      !(mesh.positions instanceof Float32Array) ||
      !(mesh.indices instanceof Uint32Array)
    ) {
      throw meshError(
        'mesh-invalid-parameter',
        `第 ${meshIndex} 个网格不是 MeshData（positions/indices 类型不对）`,
        `meshIds[${meshIndex}]`,
      )
    }
    if (mesh.positions.length % 3 !== 0 || mesh.indices.length % 3 !== 0) {
      throw meshError(
        'mesh-invalid-parameter',
        `第 ${meshIndex} 个网格的 positions/indices 长度不是 3 的倍数`,
        `meshIds[${meshIndex}]`,
      )
    }
    const vertexCount = Math.floor(mesh.positions.length / 3)
    const base = inputVertices
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const x = mesh.positions[vertex * 3]
      const y = mesh.positions[vertex * 3 + 1]
      const z = mesh.positions[vertex * 3 + 2]
      if (
        x === undefined ||
        y === undefined ||
        z === undefined ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        throw meshError(
          'mesh-invalid-parameter',
          `第 ${meshIndex} 个网格的顶点 ${vertex} 坐标不是有限数`,
          `meshIds[${meshIndex}]`,
        )
      }
      positions.push(x, y, z)
    }
    for (let index = 0; index < mesh.indices.length; index += 1) {
      const vertex = mesh.indices[index]
      if (vertex === undefined || vertex >= vertexCount) {
        throw meshError(
          'mesh-invalid-parameter',
          `第 ${meshIndex} 个网格的三角下标 ${String(vertex)} 越界（顶点数 ${vertexCount}）`,
          `meshIds[${meshIndex}]`,
        )
      }
      indices.push(base + vertex)
    }
    inputVertices += vertexCount
    inputTriangles += Math.floor(mesh.indices.length / 3)
  }

  const concatenated = buildMeshData(
    new Float32Array(positions),
    new Uint32Array(indices),
  )
  const welded = weldVertices(concatenated, tolerance)
  const mesh = buildMeshData(welded.mesh.positions, welded.mesh.indices)
  return {
    mesh,
    stats: {
      inputMeshes: meshes.length,
      inputVertices,
      inputTriangles,
      outputVertices: Math.floor(mesh.positions.length / 3),
      outputTriangles: Math.floor(mesh.indices.length / 3),
      weldedVertices: welded.mergedVertices,
      watertight: checkWatertight(mesh),
    },
  }
}
