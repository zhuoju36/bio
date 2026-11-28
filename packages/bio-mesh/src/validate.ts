/**
 * 网格结构校验（纯函数）。
 *
 * 存在的理由与 `bio-solid/mesh.ts` 的 `validateMesh` 相同：wasm 边界上返回的
 * TypedArray 一旦布局漂移，浏览器会画出一团噪声而不是报错。这里把"能不能进
 * 内核"变成可断言的清单。
 *
 * 校验器面对**畸形输入**（缺字段 / null / 非 TypedArray / NaN / 索引越界）必须
 * **报问题并继续**，不能抛 TypeError（AGENTS §3.3）。
 */

/** 网格问题码。 */
export const MESH_ISSUE_CODES = [
  'mesh-not-object',
  'positions-type',
  'positions-length',
  'normals-type',
  'normals-length',
  'indices-type',
  'indices-length',
  'indices-range',
  'face-of-triangle-type',
  'face-of-triangle-length',
  'edge-type',
  'edge-length',
  'non-finite',
] as const

/** 网格问题码类型。 */
export type MeshIssueCode = (typeof MESH_ISSUE_CODES)[number]

/** 一条网格问题（字段 + 可读原因）。 */
export interface MeshIssue {
  readonly code: MeshIssueCode
  readonly field: string
  readonly message: string
}

/** 单类问题最多报几条（避免一个坏网格刷出百万条）。 */
const MAX_ISSUES_PER_KIND = 5

/**
 * 校验网格结构。
 *
 * 这是"能不能进内核"的判据，不是"几何好不好"：自交、法线方向、拓扑闭合都不在
 * 检查范围（拓扑由 `isManifold` 单独判断）。
 *
 * 任何输入都不抛异常；返回空数组表示通过。
 */
export function validateMeshData(mesh: unknown): MeshIssue[] {
  const issues: MeshIssue[] = []
  const counts = new Map<MeshIssueCode, number>()
  const add = (code: MeshIssueCode, field: string, message: string): void => {
    const count = counts.get(code) ?? 0
    if (count >= MAX_ISSUES_PER_KIND) return
    counts.set(code, count + 1)
    issues.push({ code, field, message })
  }

  if (mesh === null || typeof mesh !== 'object') {
    return [{ code: 'mesh-not-object', field: 'mesh', message: '网格不是对象' }]
  }
  const candidate = mesh as {
    positions?: unknown
    normals?: unknown
    indices?: unknown
    faceOfTriangle?: unknown
    edges?: unknown
  }

  const positions = candidate.positions
  if (!(positions instanceof Float32Array)) {
    add('positions-type', 'mesh.positions', 'positions 必须是 Float32Array')
  } else {
    if (positions.length % 3 !== 0) {
      add('positions-length', 'mesh.positions', `positions 长度 ${positions.length} 不是 3 的倍数`)
    }
    scanFinite(positions, 'mesh.positions', add)
  }

  const normals = candidate.normals
  if (!(normals instanceof Float32Array)) {
    add('normals-type', 'mesh.normals', 'normals 必须是 Float32Array')
  } else {
    if (positions instanceof Float32Array && normals.length !== positions.length) {
      add(
        'normals-length',
        'mesh.normals',
        `normals 长度 ${normals.length} ≠ positions 长度 ${positions.length}`,
      )
    }
    scanFinite(normals, 'mesh.normals', add)
  }

  const vertexCount = positions instanceof Float32Array ? Math.floor(positions.length / 3) : 0
  const indices = candidate.indices
  let triangleCount = 0
  if (!(indices instanceof Uint32Array)) {
    add('indices-type', 'mesh.indices', 'indices 必须是 Uint32Array')
  } else {
    if (indices.length % 3 !== 0) {
      add('indices-length', 'mesh.indices', `indices 长度 ${indices.length} 不是 3 的倍数`)
    }
    triangleCount = Math.floor(indices.length / 3)
    if (positions instanceof Float32Array) {
      for (let index = 0; index < indices.length; index += 1) {
        const value = indices[index]
        if (value === undefined) continue
        if (value >= vertexCount) {
          add(
            'indices-range',
            `mesh.indices[${index}]`,
            `顶点下标 ${value} 越界（顶点数 ${vertexCount}）`,
          )
          if ((counts.get('indices-range') ?? 0) >= MAX_ISSUES_PER_KIND) break
        }
      }
    }
  }

  const faceOfTriangle = candidate.faceOfTriangle
  if (!(faceOfTriangle instanceof Uint32Array)) {
    add('face-of-triangle-type', 'mesh.faceOfTriangle', 'faceOfTriangle 必须是 Uint32Array')
  } else if (faceOfTriangle.length !== triangleCount) {
    add(
      'face-of-triangle-length',
      'mesh.faceOfTriangle',
      `faceOfTriangle 长度 ${faceOfTriangle.length} ≠ 三角形数 ${triangleCount}`,
    )
  }

  const edges = candidate.edges
  if (!Array.isArray(edges)) {
    add('edge-type', 'mesh.edges', 'edges 必须是数组')
  } else {
    for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
      const edge: unknown = edges[edgeIndex]
      if (edge === null || typeof edge !== 'object') {
        add('edge-type', `mesh.edges[${edgeIndex}]`, '边不是对象')
        continue
      }
      const points = (edge as { points?: unknown }).points
      if (!(points instanceof Float32Array)) {
        add('edge-type', `mesh.edges[${edgeIndex}].points`, '边 points 必须是 Float32Array')
      } else {
        if (points.length % 3 !== 0) {
          add(
            'edge-length',
            `mesh.edges[${edgeIndex}].points`,
            `边 points 长度 ${points.length} 不是 3 的倍数`,
          )
        }
        scanFinite(points, `mesh.edges[${edgeIndex}].points`, add)
      }
    }
  }

  return issues
}

function scanFinite(
  values: Float32Array,
  field: string,
  add: (code: MeshIssueCode, field: string, message: string) => void,
): void {
  let found = 0
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value === undefined || Number.isFinite(value)) continue
    add('non-finite', `${field}[${index}]`, `数值不是有限数（${String(value)}）`)
    found += 1
    if (found >= MAX_ISSUES_PER_KIND) return
  }
}
