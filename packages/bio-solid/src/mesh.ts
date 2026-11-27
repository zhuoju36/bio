/**
 * 网格校验、网格导出（ASCII STL）与网格化参数解析。
 *
 * 这些是**纯函数**，与 OCCT 无关。存在的理由：
 *
 *  1. 内核/worker 在 wasm 边界上返回 TypedArray，一旦布局漂移（少一个法线、
 *     索引越界），浏览器会画出一团噪声而不是报错。`validateMesh` 把"能不能画"
 *     变成可断言的清单。
 *  2. 校验器面对**畸形输入**（缺字段 / null / 非 TypedArray / NaN）必须
 *     **报问题并继续**，不能抛 TypeError（AGENTS §3.3）。调用方是 bug 报告者，
 *     不是异常处理器。
 *  3. STL 导出不依赖 OCCT 的 `StlAPI_Writer`（该绑定在本期装载方式下不可用，
 *     见 docs/p8.0-occt-wasm-delivery.md），直接从三角网格序列化。
 */

import { boundsOfPoints, isFiniteNumber } from './geometry.ts'
import { solidError } from './errors.ts'
import type { SolidBBox, TessellationLod, TessellationOptions } from './types.ts'
import { TESSELLATION_LODS } from './types.ts'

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
  'face-id-range',
  'edge-type',
  'edge-length',
  'edge-face-ids',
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
 * 这是"能画吗"的判据，不是"画得好不好"：几何自交、法线方向、拓扑闭合
 * 都不在检查范围。
 *
 * `expectedFaceCount` 给定时还会检查 `faceOfTriangle` / `edge.faceIds`
 * 落在 `[0, faceCount)`。不给就只检查长度与类型。
 *
 * 任何输入都不抛异常；返回空数组表示通过。
 */
export function validateMesh(mesh: unknown, expectedFaceCount?: number): MeshIssue[] {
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
    for (let index = 0; index < indices.length; index += 1) {
      const value = indices[index]
      if (value === undefined) continue
      if (positions instanceof Float32Array && value >= vertexCount) {
        add(
          'indices-range',
          `mesh.indices[${index}]`,
          `顶点下标 ${value} 越界（顶点数 ${vertexCount}）`,
        )
        if ((counts.get('indices-range') ?? 0) >= MAX_ISSUES_PER_KIND) break
      }
    }
  }

  const faceOfTriangle = candidate.faceOfTriangle
  if (!(faceOfTriangle instanceof Uint32Array)) {
    add('face-of-triangle-type', 'mesh.faceOfTriangle', 'faceOfTriangle 必须是 Uint32Array')
  } else {
    if (faceOfTriangle.length !== triangleCount) {
      add(
        'face-of-triangle-length',
        'mesh.faceOfTriangle',
        `faceOfTriangle 长度 ${faceOfTriangle.length} ≠ 三角形数 ${triangleCount}`,
      )
    }
    if (expectedFaceCount !== undefined && Number.isInteger(expectedFaceCount) && expectedFaceCount >= 0) {
      for (let index = 0; index < faceOfTriangle.length; index += 1) {
        const value = faceOfTriangle[index]
        if (value === undefined) continue
        if (value >= expectedFaceCount) {
          add(
            'face-id-range',
            `mesh.faceOfTriangle[${index}]`,
            `faceId ${value} 越界（面数 ${expectedFaceCount}）`,
          )
          if ((counts.get('face-id-range') ?? 0) >= MAX_ISSUES_PER_KIND) break
        }
      }
    }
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
      const faceIds = (edge as { faceIds?: unknown }).faceIds
      if (faceIds !== undefined) {
        if (!(faceIds instanceof Uint32Array)) {
          add('edge-face-ids', `mesh.edges[${edgeIndex}].faceIds`, 'faceIds 必须是 Uint32Array')
        } else if (expectedFaceCount !== undefined && expectedFaceCount >= 0) {
          for (let i = 0; i < faceIds.length; i += 1) {
            const value = faceIds[i]
            if (value !== undefined && value >= expectedFaceCount) {
              add(
                'face-id-range',
                `mesh.edges[${edgeIndex}].faceIds[${i}]`,
                `faceId ${value} 越界（面数 ${expectedFaceCount}）`,
              )
              break
            }
          }
        }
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

/** 三角形数（indices 长度 / 3，向下取整）。 */
export function meshTriangleCount(mesh: { readonly indices: ArrayLike<number> }): number {
  return Math.floor(mesh.indices.length / 3)
}

/** 网格包围盒；空网格 / 非有限坐标返回 `null`。 */
export function meshBounds(mesh: { readonly positions: ArrayLike<number> }): SolidBBox | null {
  return boundsOfPoints(mesh.positions)
}

/** 数字 → ASCII STL 文本（定点 9 位，避免 `1e-7` 这类有的解析器不认的写法）。 */
function stlNumber(value: number): string {
  if (!Number.isFinite(value)) return '0.000000000'
  return value.toFixed(9)
}

/**
 * 三角网格 → ASCII STL。
 *
 * **不做 B-Rep 重建**：STL 是无拓扑面片，导出只保证可视化与 3D 打印；
 * 往返 B-Rep 用 STEP/IGES/BREP。网格结构不自洽时抛
 * `solid-invalid-mesh`（这是导出，不是校验器，失败必须显式）。
 */
export function writeStlAscii(mesh: {
  readonly positions: ArrayLike<number>
  readonly indices: ArrayLike<number>
  readonly faceOfTriangle?: ArrayLike<number>
  readonly normals?: ArrayLike<number>
  readonly edges?: readonly unknown[]
}, solidName = 'bio-solid'): string {
  const issues = validateMesh(
    {
      positions: mesh.positions,
      normals: mesh.normals ?? new Float32Array(mesh.positions.length),
      indices: mesh.indices,
      faceOfTriangle: mesh.faceOfTriangle ?? new Uint32Array(Math.floor(mesh.indices.length / 3)),
      edges: mesh.edges ?? [],
    },
    undefined,
  )
  if (issues.length > 0) {
    const first = issues[0]
    throw solidError('solid-invalid-mesh', first?.message ?? '网格结构不自洽', first?.field)
  }
  const triangleCount = Math.floor(mesh.indices.length / 3)
  const lines: string[] = [`solid ${solidName}`]
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const i0 = mesh.indices[triangle * 3] as number
    const i1 = mesh.indices[triangle * 3 + 1] as number
    const i2 = mesh.indices[triangle * 3 + 2] as number
    const ax = mesh.positions[i0 * 3] as number
    const ay = mesh.positions[i0 * 3 + 1] as number
    const az = mesh.positions[i0 * 3 + 2] as number
    const bx = mesh.positions[i1 * 3] as number
    const by = mesh.positions[i1 * 3 + 1] as number
    const bz = mesh.positions[i1 * 3 + 2] as number
    const cx = mesh.positions[i2 * 3] as number
    const cy = mesh.positions[i2 * 3 + 1] as number
    const cz = mesh.positions[i2 * 3 + 2] as number
    // 面法线：STL 的 facet normal 只是提示，用未归一叉积的方向归一化。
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
    const unit = length > 0 ? [nx / length, ny / length, nz / length] : [0, 0, 0]
    lines.push(`  facet normal ${stlNumber(unit[0] as number)} ${stlNumber(unit[1] as number)} ${stlNumber(unit[2] as number)}`)
    lines.push('    outer loop')
    lines.push(`      vertex ${stlNumber(ax)} ${stlNumber(ay)} ${stlNumber(az)}`)
    lines.push(`      vertex ${stlNumber(bx)} ${stlNumber(by)} ${stlNumber(bz)}`)
    lines.push(`      vertex ${stlNumber(cx)} ${stlNumber(cy)} ${stlNumber(cz)}`)
    lines.push('    endloop')
    lines.push('  endfacet')
  }
  lines.push(`endsolid ${solidName}`)
  return `${lines.join('\n')}\n`
}

/** 各 LOD 的缺省容差（米 / 弧度）。 */
export const TESSELLATION_PRESETS: Readonly<Record<TessellationLod, { chord: number; angle: number }>> = {
  coarse: { chord: 0.02, angle: 0.8 },
  medium: { chord: 0.005, angle: 0.5 },
  fine: { chord: 0.001, angle: 0.25 },
}

/** 解析后的网格化参数。 */
export interface ResolvedTessellation {
  readonly chord: number
  readonly angle: number
}

/**
 * 解析网格化参数（不抛异常）。
 *
 * 显式 `chord` / `angle` 优先；`lod` 提供其余项的缺省。非法值返回
 * `{error}`，调用方转成 400，而不是让 NaN 进入 BRepMesh。
 */
export function resolveTessellationOptions(
  options: TessellationOptions | undefined,
): { readonly ok: true; readonly value: ResolvedTessellation } | { readonly ok: false; readonly error: ReturnType<typeof solidError> } {
  const lod = options?.lod
  if (lod !== undefined && !(TESSELLATION_LODS as readonly string[]).includes(lod)) {
    return {
      ok: false,
      error: solidError(
        'solid-invalid-parameter',
        `未知的 LOD：${String(lod)}；可选 ${TESSELLATION_LODS.join(' / ')}`,
        'lod',
      ),
    }
  }
  const preset = TESSELLATION_PRESETS[lod ?? 'medium']
  const chord = options?.chord ?? preset.chord
  const angle = options?.angle ?? preset.angle
  if (!isFiniteNumber(chord) || chord <= 0) {
    return {
      ok: false,
      error: solidError('solid-invalid-parameter', 'chord 必须是有限正数（米）', 'chord'),
    }
  }
  if (!isFiniteNumber(angle) || angle <= 0 || angle >= Math.PI) {
    return {
      ok: false,
      error: solidError('solid-invalid-parameter', 'angle 必须在 (0, π) 内（弧度）', 'angle'),
    }
  }
  return { ok: true, value: { chord, angle } }
}
