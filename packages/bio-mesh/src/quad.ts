/**
 * 四边主导网格（quad-dominant）数据模型与纯函数（M4 / P252）。
 *
 * 为什么单独一个模块：`MeshData` 的契约是**纯三角**，文档层、渲染、选择、统计
 * 与 OBJ/STL/PLY IO 都按 `indices` 每 3 个一三角写死。四边网格不是“多一种面”，
 * 而是另一套拓扑；把两者混进一个类型会让所有下游都要按面大小分支。
 *
 * 本模块只做三件在**没有**四边重网格后端时也能验证的事：
 *
 *  1. 定义 {@link QuadMeshData}：`faceOffsets + faceVertices` 的多边形布局，
 *     支持 3–6 边面（四边主导网格在奇异点/边界会出现三角面与 n-gon）；
 *  2. 结构校验 / 质量统计 / 转回三角网格，供后端与文档层共用同一口径；
 *  3. 定义后端 SPI（{@link QuadRemeshBackend}）与目标规划，**不实现、不注册
 *     `mesh.quadremesh` 命令**。M4b 的质量门槛见 `docs/p252-quadremesh-decision.md`。
 *
 * 单位仍是 SI（米）；不 import three / wasm / DOM / Node 内置模块。
 */

import { meshError } from './errors.ts'
import { computeArea, computeBounds, computeVertexNormals } from './geometry.ts'
import type { MeshBounds, MeshData } from './types.ts'
import { validateMeshData } from './validate.ts'

/** 四边主导网格允许的最小面顶点数（三角面）。 */
export const QUAD_MESH_MIN_FACE_SIZE = 3

/**
 * 四边主导网格允许的最大面顶点数。
 *
 * 6 是 AutoRemesher / QuadriFlow 实际会吐出的上限（六边面在四边提取阶段被拆分或
 * 保留）；大于 6 的 n-gon 不属于 quad-dominant，遇到就报问题而不是偷偷扇形化。
 */
export const QUAD_MESH_MAX_FACE_SIZE = 6

/** 四边重网格的对称轴（Rhino 的 Symmetry X/Y/Z）。 */
export const QUAD_REMESH_SYMMETRY_AXES = ['x', 'y', 'z'] as const
export type QuadRemeshSymmetryAxis = (typeof QUAD_REMESH_SYMMETRY_AXES)[number]

/** 默认四边形预算：与 `remeshMesh` 的 2M 三角上限同量级，防止一次重网格吃光内存。 */
export const DEFAULT_QUAD_REMESH_MAX_QUADS = 2_000_000

/**
 * 四边主导网格。
 *
 * 列式多边形布局，和三角 `MeshData` 的区别只在“面”：
 * - `faceOffsets[f]` 是第 `f` 个面在 `faceVertices` 里的起点，长度 = 面数 + 1；
 * - `faceOffsets[f + 1] - faceOffsets[f]` 是该面的顶点数（3–6）；
 * - `faceVertices` 是面顶点的扁平下标，顺序即绕序（外向面按右手定则）。
 *
 * 不存 `normals`：法向由几何现算，避免后端返回的法向与绕序/坐标不一致时上层
 * 不知道该信谁；显示需要法向时走 {@link triangulateQuadMesh}。
 */
export interface QuadMeshData {
  readonly positions: Float32Array
  readonly faceOffsets: Uint32Array
  readonly faceVertices: Uint32Array
}

/** 四边网格结构问题码。 */
export const QUAD_MESH_ISSUE_CODES = [
  'quad-mesh-not-object',
  'quad-positions-type',
  'quad-positions-length',
  'quad-positions-non-finite',
  'quad-face-offsets-type',
  'quad-face-offsets-length',
  'quad-face-offsets-start',
  'quad-face-offsets-monotonic',
  'quad-face-offsets-end',
  'quad-face-vertices-type',
  'quad-face-vertices-range',
  'quad-face-size',
  'quad-face-degenerate',
] as const

export type QuadMeshIssueCode = (typeof QUAD_MESH_ISSUE_CODES)[number]

/** 一条四边网格结构问题（与 `MeshIssue` 同形，但码表独立）。 */
export interface QuadMeshIssue {
  readonly code: QuadMeshIssueCode
  readonly field: string
  readonly message: string
}

/** 单类问题最多报几条（避免一个坏网格刷出百万条）。 */
const MAX_ISSUES_PER_CODE = 5

/**
 * 校验四边网格结构。
 *
 * 这是“布局是否自洽”的判据，不判断几何质量：自交、非平面面、奇异点分布都不在
 * 这里（质量看 {@link quadMeshStats}）。面对缺字段 / null / 非 TypedArray /
 * NaN / 索引越界必须**报问题并继续**，不能抛 TypeError（AGENTS §3.3）。
 */
export function validateQuadMesh(mesh: unknown): QuadMeshIssue[] {
  const issues: QuadMeshIssue[] = []
  const counts = new Map<QuadMeshIssueCode, number>()
  const add = (code: QuadMeshIssueCode, field: string, message: string): void => {
    const count = counts.get(code) ?? 0
    if (count >= MAX_ISSUES_PER_CODE) return
    counts.set(code, count + 1)
    issues.push({ code, field, message })
  }

  if (mesh === null || typeof mesh !== 'object' || Array.isArray(mesh)) {
    return [{ code: 'quad-mesh-not-object', field: 'mesh', message: '四边网格不是对象' }]
  }

  const candidate = mesh as {
    positions?: unknown
    faceOffsets?: unknown
    faceVertices?: unknown
  }

  const positions = candidate.positions
  let vertexCount = 0
  if (!(positions instanceof Float32Array)) {
    add('quad-positions-type', 'mesh.positions', 'positions 必须是 Float32Array')
  } else {
    vertexCount = Math.floor(positions.length / 3)
    if (positions.length % 3 !== 0) {
      add(
        'quad-positions-length',
        'mesh.positions',
        `positions 长度 ${positions.length} 不是 3 的倍数`,
      )
    }
    for (let index = 0; index < positions.length; index += 1) {
      const value = positions[index]
      if (value !== undefined && !Number.isFinite(value)) {
        add(
          'quad-positions-non-finite',
          `mesh.positions[${index}]`,
          `坐标不是有限数：${String(value)}`,
        )
        if ((counts.get('quad-positions-non-finite') ?? 0) >= MAX_ISSUES_PER_CODE) break
      }
    }
  }

  const offsets = candidate.faceOffsets
  const faceVertices = candidate.faceVertices
  let faceCount = 0
  if (!(offsets instanceof Uint32Array)) {
    add('quad-face-offsets-type', 'mesh.faceOffsets', 'faceOffsets 必须是 Uint32Array')
  } else if (offsets.length < 1) {
    add(
      'quad-face-offsets-length',
      'mesh.faceOffsets',
      'faceOffsets 至少要有 1 项（0 个面时为 [0]）',
    )
  } else {
    faceCount = offsets.length - 1
    if (offsets[0] !== 0) {
      add('quad-face-offsets-start', 'mesh.faceOffsets[0]', `faceOffsets[0] 必须是 0，实际 ${String(offsets[0])}`)
    }
    if (faceVertices instanceof Uint32Array) {
      const last = offsets[offsets.length - 1]
      if (last !== faceVertices.length) {
        add(
          'quad-face-offsets-end',
          `mesh.faceOffsets[${offsets.length - 1}]`,
          `faceOffsets 末项 ${String(last)} ≠ faceVertices 长度 ${faceVertices.length}`,
        )
      }
    }
    for (let index = 1; index < offsets.length; index += 1) {
      const previous = offsets[index - 1] ?? 0
      const current = offsets[index] ?? 0
      if (current < previous) {
        add(
          'quad-face-offsets-monotonic',
          `mesh.faceOffsets[${index}]`,
          `faceOffsets 必须单调不减：${current} < ${previous}`,
        )
        if ((counts.get('quad-face-offsets-monotonic') ?? 0) >= MAX_ISSUES_PER_CODE) break
      }
    }
  }

  if (!(faceVertices instanceof Uint32Array)) {
    add('quad-face-vertices-type', 'mesh.faceVertices', 'faceVertices 必须是 Uint32Array')
  } else if (positions instanceof Float32Array) {
    for (let index = 0; index < faceVertices.length; index += 1) {
      const value = faceVertices[index]
      if (value === undefined) continue
      if (value >= vertexCount) {
        add(
          'quad-face-vertices-range',
          `mesh.faceVertices[${index}]`,
          `顶点下标 ${value} 越界（顶点数 ${vertexCount}）`,
        )
        if ((counts.get('quad-face-vertices-range') ?? 0) >= MAX_ISSUES_PER_CODE) break
      }
    }
  }

  if (offsets instanceof Uint32Array && faceVertices instanceof Uint32Array) {
    for (let face = 0; face < faceCount; face += 1) {
      const start = offsets[face]
      const end = offsets[face + 1]
      if (start === undefined || end === undefined || end < start) continue
      const size = end - start
      if (size < QUAD_MESH_MIN_FACE_SIZE || size > QUAD_MESH_MAX_FACE_SIZE) {
        add(
          'quad-face-size',
          `mesh.faceOffsets[${face + 1}]`,
          `第 ${face} 个面有 ${size} 个顶点，允许 ${QUAD_MESH_MIN_FACE_SIZE}–${QUAD_MESH_MAX_FACE_SIZE}`,
        )
        continue
      }
      let duplicate = false
      for (let i = 0; i < size && !duplicate; i += 1) {
        const a = faceVertices[start + i]
        if (a === undefined) continue
        for (let j = i + 1; j < size; j += 1) {
          const b = faceVertices[start + j]
          if (b !== undefined && a === b) {
            duplicate = true
            break
          }
        }
      }
      if (duplicate) {
        add(
          'quad-face-degenerate',
          `mesh.faceOffsets[${face}]`,
          `第 ${face} 个面的顶点下标重复（至少两个角是同一点）`,
        )
      }
    }
  }

  return issues
}

/** 价位分布的一个桶；`valence` 是入射边数，`count` 是顶点数。 */
export interface QuadMeshValenceBucket {
  readonly valence: number
  readonly count: number
}

/**
 * 四边网格质量统计。
 *
 * 四边重网格的验收不能只看“面数”：`quadRatio` 衡量四边覆盖率，奇异点（内部
 * 价数 ≠ 4）衡量拓扑质量，`boundaryEdges` / `watertight` 衡量有没有被挖出洞。
 * 这些数字都要能复核，不能靠“看起来像”（p248 §7 的解除条件）。
 *
 * 边按**无向**顶点对统计；两个面沿同一方向走一条边记为朝向不一致
 * （`inconsistentEdges`），这是“面绕序不统一”的判据，不是非流形。
 */
export interface QuadMeshStats {
  readonly vertexCount: number
  readonly faceCount: number
  /** 4 边面数。 */
  readonly quadCount: number
  /** 3 边面数。 */
  readonly triangleCount: number
  /** 5–6 边面数。 */
  readonly nGonCount: number
  /** `quadCount / faceCount`；空网格为 0（不是 NaN）。 */
  readonly quadRatio: number
  /** 只被 1 个面使用的边数。 */
  readonly boundaryEdges: number
  /** 被 3 个及以上面使用（或自环）的边数。 */
  readonly nonManifoldEdges: number
  /** 恰好 2 个面但绕序同向的边数。 */
  readonly inconsistentEdges: number
  /** 没有被任何面引用的顶点数。 */
  readonly isolatedVertices: number
  /** 非边界且被引用的顶点数。 */
  readonly interiorVertexCount: number
  /** 在边界上且恰好被 2/3 条边使用的顶点数。 */
  readonly boundaryVertexCount: number
  /** 内部顶点中价数 ≠ 4 的数量（奇异点）。 */
  readonly irregularInteriorVertices: number
  /** 边界顶点中价数不在 {2,3} 的数量。 */
  readonly irregularBoundaryVertices: number
  /** `nonManifoldEdges === 0 && inconsistentEdges === 0`。 */
  readonly manifold: boolean
  /** `manifold && boundaryEdges === 0`。 */
  readonly watertight: boolean
  /** `V - E + F`，只算被面引用的顶点（闭合可定向曲面上 = 2 - 2g）。 */
  readonly eulerCharacteristic: number
  readonly valenceHistogram: readonly QuadMeshValenceBucket[]
}

interface QuadEdgeUse {
  readonly a: number
  readonly b: number
  count: number
  forward: number
  backward: number
}

/**
 * 统计四边网格质量。
 *
 * 结构不合法时抛 `mesh-invalid-parameter`（调用方应先用 {@link validateQuadMesh}
 * 拿到可读问题清单）；合法输入下不修改入参。
 */
export function quadMeshStats(mesh: QuadMeshData): QuadMeshStats {
  const issues = validateQuadMesh(mesh)
  const first = issues[0]
  if (first !== undefined) {
    throw meshError('mesh-invalid-parameter', `四边网格结构不合法：${first.message}`, first.field)
  }

  const vertexCount = Math.floor(mesh.positions.length / 3)
  const faceCount = mesh.faceOffsets.length - 1
  const edgeUses = new Map<string, QuadEdgeUse>()
  const valence = new Uint32Array(vertexCount)
  const referenced = new Uint8Array(vertexCount)

  let quadCount = 0
  let triangleCount = 0
  let nGonCount = 0

  for (let face = 0; face < faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    const size = end - start
    if (size === 4) quadCount += 1
    else if (size === 3) triangleCount += 1
    else nGonCount += 1

    for (let i = 0; i < size; i += 1) {
      const a = mesh.faceVertices[start + i]
      const b = mesh.faceVertices[start + ((i + 1) % size)]
      if (a === undefined || b === undefined) continue
      referenced[a] = 1
      const key = a < b ? `${a},${b}` : `${b},${a}`
      let use = edgeUses.get(key)
      if (use === undefined) {
        use = { a: a < b ? a : b, b: a < b ? b : a, count: 0, forward: 0, backward: 0 }
        edgeUses.set(key, use)
        valence[a] = (valence[a] ?? 0) + 1
        valence[b] = (valence[b] ?? 0) + 1
      }
      use.count += 1
      if (a < b) use.forward += 1
      else use.backward += 1
    }
  }

  const boundary = new Uint8Array(vertexCount)
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let inconsistentEdges = 0
  for (const use of edgeUses.values()) {
    if (use.count === 1) {
      boundaryEdges += 1
      boundary[use.a] = 1
      boundary[use.b] = 1
    } else if (use.count > 2) {
      nonManifoldEdges += 1
    } else if (use.forward !== 1 || use.backward !== 1) {
      inconsistentEdges += 1
    }
  }

  let isolatedVertices = 0
  let boundaryVertexCount = 0
  let interiorVertexCount = 0
  let irregularInteriorVertices = 0
  let irregularBoundaryVertices = 0
  const valenceCounts = new Map<number, number>()
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const isReferenced = referenced[vertex] === 1
    const value = valence[vertex] ?? 0
    if (!isReferenced) {
      isolatedVertices += 1
      continue
    }
    valenceCounts.set(value, (valenceCounts.get(value) ?? 0) + 1)
    if (boundary[vertex] === 1) {
      boundaryVertexCount += 1
      if (value !== 2 && value !== 3) irregularBoundaryVertices += 1
    } else {
      interiorVertexCount += 1
      if (value !== 4) irregularInteriorVertices += 1
    }
  }

  const valenceHistogram: QuadMeshValenceBucket[] = []
  for (const [value, count] of [...valenceCounts.entries()].sort((a, b) => a[0] - b[0])) {
    valenceHistogram.push({ valence: value, count })
  }

  const manifold = nonManifoldEdges === 0 && inconsistentEdges === 0
  return {
    vertexCount,
    faceCount,
    quadCount,
    triangleCount,
    nGonCount,
    quadRatio: faceCount === 0 ? 0 : quadCount / faceCount,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentEdges,
    isolatedVertices,
    interiorVertexCount,
    boundaryVertexCount,
    irregularInteriorVertices,
    irregularBoundaryVertices,
    manifold,
    watertight: manifold && boundaryEdges === 0,
    eulerCharacteristic: vertexCount - isolatedVertices - edgeUses.size + faceCount,
    valenceHistogram,
  }
}

/**
 * 四边网格 → 三角网格（扇形三角化）。
 *
 * 用途仅限“让只认三角的现有下游先看到结果”（视口、选择、`writeObj`、结构网格
 * 输入）。**四边信息在这一步丢失**：不能把三角化结果当成 M4 的验收对象，也
 * 不能在文档层用三角网格冒充四边网格。
 *
 * 每个面固定从第 0 个角扇形展开（保留绕序）；非平面面/凹 n-gon 的三角化是
 * 近似，面积与形状以原面为准。法向按三角面积加权重算，不沿用后端法向。
 */
export function triangulateQuadMesh(mesh: QuadMeshData): MeshData {
  const issues = validateQuadMesh(mesh)
  const first = issues[0]
  if (first !== undefined) {
    throw meshError('mesh-invalid-parameter', `四边网格结构不合法：${first.message}`, first.field)
  }

  const faceCount = mesh.faceOffsets.length - 1
  const indices: number[] = []
  for (let face = 0; face < faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    const size = end - start
    const firstVertex = mesh.faceVertices[start]
    if (firstVertex === undefined) continue
    for (let i = 1; i < size - 1; i += 1) {
      const second = mesh.faceVertices[start + i]
      const third = mesh.faceVertices[start + i + 1]
      if (second === undefined || third === undefined) continue
      indices.push(firstVertex, second, third)
    }
  }

  const positions = new Float32Array(mesh.positions)
  const indexArray = Uint32Array.from(indices)
  return {
    positions,
    normals: computeVertexNormals(positions, indexArray),
    indices: indexArray,
    faceOfTriangle: new Uint32Array(indices.length / 3),
    edges: [],
  }
}

/** 四边重网格目标参数（对齐 Rhino QuadRemesh 的用户可见项）。 */
export interface QuadRemeshOptions {
  /**
   * 目标四边形数（近似值）。与 `targetEdgeLength` 互斥，必须给一个。
   *
   * Rhino 的 Target Quad Count 是“算法目标”不是合同；后端实际结果可能偏差
   * 20% 以上（尤其是粗目标 / 薄壁），调用方用 `QuadMeshStats.quadCount` 核对。
   */
  readonly targetQuadCount?: number
  /** 目标边长（米）。与 `targetQuadCount` 互斥。 */
  readonly targetEdgeLength?: number
  /** 自适应尺寸 0–100：越大在曲率/细节处越密；缺省 0（均匀）。 */
  readonly adaptiveSize?: number
  /** 是否按二面角识别硬边（Rhino 的 Detect Hard Edges，阈值 30°）。 */
  readonly detectHardEdges?: boolean
  /** 对称重网格的轴；空数组 = 不做对称约束。 */
  readonly symmetryAxes?: readonly QuadRemeshSymmetryAxis[]
  /** 是否保留输入边界（开放面片/裁剪面必须为 true 才可能不缩边）。 */
  readonly preserveBoundaries?: boolean
  /** 四边形预算上限；缺省 {@link DEFAULT_QUAD_REMESH_MAX_QUADS}。 */
  readonly maxQuads?: number
  /** 确定性种子；同一后端 + 输入 + 种子应可复现。 */
  readonly seed?: number
}

/** 四边重网格参数问题码。 */
export const QUAD_REMESH_OPTION_ISSUE_CODES = [
  'quad-remesh-options-not-object',
  'quad-remesh-target-missing',
  'quad-remesh-target-conflict',
  'quad-remesh-target-quad-count',
  'quad-remesh-target-edge-length',
  'quad-remesh-adaptive-size',
  'quad-remesh-hard-edges',
  'quad-remesh-symmetry-axes',
  'quad-remesh-preserve-boundaries',
  'quad-remesh-max-quads',
  'quad-remesh-seed',
] as const

export type QuadRemeshOptionIssueCode = (typeof QUAD_REMESH_OPTION_ISSUE_CODES)[number]

/** 一条四边重网格参数问题。 */
export interface QuadRemeshOptionIssue {
  readonly code: QuadRemeshOptionIssueCode
  readonly field: string
  readonly message: string
}

/** 校验四边重网格参数；任何输入都不抛异常，返回空数组表示通过。 */
export function validateQuadRemeshOptions(options: unknown): QuadRemeshOptionIssue[] {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return [
      {
        code: 'quad-remesh-options-not-object',
        field: 'options',
        message: '四边重网格参数不是对象',
      },
    ]
  }

  const candidate = options as {
    targetQuadCount?: unknown
    targetEdgeLength?: unknown
    adaptiveSize?: unknown
    detectHardEdges?: unknown
    symmetryAxes?: unknown
    preserveBoundaries?: unknown
    maxQuads?: unknown
    seed?: unknown
  }
  const issues: QuadRemeshOptionIssue[] = []
  const add = (
    code: QuadRemeshOptionIssueCode,
    field: string,
    message: string,
  ): void => {
    issues.push({ code, field, message })
  }

  const hasCount = candidate.targetQuadCount !== undefined
  const hasEdge = candidate.targetEdgeLength !== undefined

  if (hasCount) {
    const value = candidate.targetQuadCount
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      add(
        'quad-remesh-target-quad-count',
        'options.targetQuadCount',
        `targetQuadCount 必须是 ≥1 的整数，实际 ${String(value)}`,
      )
    }
  }
  if (hasEdge) {
    const value = candidate.targetEdgeLength
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      add(
        'quad-remesh-target-edge-length',
        'options.targetEdgeLength',
        `targetEdgeLength 必须是 >0 的有限数（米），实际 ${String(value)}`,
      )
    }
  }
  if (!hasCount && !hasEdge) {
    add(
      'quad-remesh-target-missing',
      'options',
      '必须给 targetQuadCount 或 targetEdgeLength 之一',
    )
  }
  if (hasCount && hasEdge) {
    add(
      'quad-remesh-target-conflict',
      'options',
      'targetQuadCount 与 targetEdgeLength 互斥，只能给一个',
    )
  }

  const adaptiveSize = candidate.adaptiveSize
  if (adaptiveSize !== undefined) {
    if (
      typeof adaptiveSize !== 'number' ||
      !Number.isFinite(adaptiveSize) ||
      adaptiveSize < 0 ||
      adaptiveSize > 100
    ) {
      add(
        'quad-remesh-adaptive-size',
        'options.adaptiveSize',
        `adaptiveSize 必须在 0–100 之间，实际 ${String(adaptiveSize)}`,
      )
    }
  }

  if (
    candidate.detectHardEdges !== undefined &&
    typeof candidate.detectHardEdges !== 'boolean'
  ) {
    add(
      'quad-remesh-hard-edges',
      'options.detectHardEdges',
      'detectHardEdges 必须是布尔值',
    )
  }

  if (candidate.preserveBoundaries !== undefined) {
    if (typeof candidate.preserveBoundaries !== 'boolean') {
      add(
        'quad-remesh-preserve-boundaries',
        'options.preserveBoundaries',
        'preserveBoundaries 必须是布尔值',
      )
    }
  }

  const symmetryAxes = candidate.symmetryAxes
  if (symmetryAxes !== undefined) {
    if (!Array.isArray(symmetryAxes)) {
      add(
        'quad-remesh-symmetry-axes',
        'options.symmetryAxes',
        'symmetryAxes 必须是 x/y/z 的数组',
      )
    } else {
      const seen = new Set<string>()
      for (let index = 0; index < symmetryAxes.length; index += 1) {
        const axis = symmetryAxes[index]
        if (
          typeof axis !== 'string' ||
          !(QUAD_REMESH_SYMMETRY_AXES as readonly string[]).includes(axis)
        ) {
          add(
            'quad-remesh-symmetry-axes',
            `options.symmetryAxes[${index}]`,
            `对称轴必须是 x / y / z，实际 ${String(axis)}`,
          )
        } else if (seen.has(axis)) {
          add(
            'quad-remesh-symmetry-axes',
            `options.symmetryAxes[${index}]`,
            `对称轴 ${axis} 重复`,
          )
        } else {
          seen.add(axis)
        }
      }
    }
  }

  const maxQuads = candidate.maxQuads
  if (maxQuads !== undefined) {
    if (
      typeof maxQuads !== 'number' ||
      !Number.isInteger(maxQuads) ||
      maxQuads < 1 ||
      maxQuads > 10_000_000
    ) {
      add(
        'quad-remesh-max-quads',
        'options.maxQuads',
        `maxQuads 必须是 1–10000000 的整数，实际 ${String(maxQuads)}`,
      )
    }
  }

  const seed = candidate.seed
  if (seed !== undefined) {
    if (
      typeof seed !== 'number' ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 2_147_483_647
    ) {
      add(
        'quad-remesh-seed',
        'options.seed',
        `seed 必须是 0–2147483647 的整数，实际 ${String(seed)}`,
      )
    }
  }

  return issues
}

/** 一次四边重网格的规划结果（还没跑后端）。 */
export interface QuadRemeshPlan {
  /** 请求/换算后的目标四边形数。 */
  readonly targetQuadCount: number
  /** 请求/换算后的目标边长（米）。 */
  readonly targetEdgeLength: number
  /** 输入三角网格表面积（平方米）。 */
  readonly surfaceArea: number
  /** 输入包围盒；空网格为 null（但空网格在 plan 里已被拒绝）。 */
  readonly bounds: MeshBounds | null
  /** 生效的四边形预算。 */
  readonly maxQuads: number
  /** 非致命提示（目标面数超预算、目标边长过大等）。 */
  readonly warnings: readonly string[]
}

/**
 * 把用户目标（面数或边长）换算成一致的 `{面数, 边长}`，并做预算检查。
 *
 * 纯数学：四边面积近似 `L²`，所以 `N ≈ 面积 / L²`、`L ≈ √(面积 / N)`。这里
 * **不**猜后端会产出多少面——后端的中位目标偏差必须由 spike 实测（见文档）。
 * 提前拒绝：网格结构不合法、参数不合法、表面积 ≤ 0。
 */
export function planQuadRemesh(input: MeshData, options: QuadRemeshOptions): QuadRemeshPlan {
  const meshIssues = validateMeshData(input)
  const firstMeshIssue = meshIssues[0]
  if (firstMeshIssue !== undefined) {
    throw meshError(
      'mesh-invalid-parameter',
      `网格结构不合法：${firstMeshIssue.message}`,
      firstMeshIssue.field,
    )
  }

  const optionIssues = validateQuadRemeshOptions(options)
  const firstOptionIssue = optionIssues[0]
  if (firstOptionIssue !== undefined) {
    throw meshError(
      'mesh-invalid-parameter',
      firstOptionIssue.message,
      firstOptionIssue.field,
    )
  }

  const surfaceArea = computeArea(input)
  if (!(surfaceArea > 0) || !Number.isFinite(surfaceArea)) {
    throw meshError(
      'mesh-invalid-parameter',
      '网格表面积必须大于 0，无法换算目标面数/边长',
      'mesh.indices',
    )
  }

  const maxQuads = options.maxQuads ?? DEFAULT_QUAD_REMESH_MAX_QUADS
  const warnings: string[] = []
  const requestedCount = options.targetQuadCount
  const requestedEdge = options.targetEdgeLength

  let targetQuadCount: number
  let targetEdgeLength: number
  if (requestedCount !== undefined) {
    targetQuadCount = requestedCount
    targetEdgeLength = Math.sqrt(surfaceArea / requestedCount)
  } else if (requestedEdge !== undefined) {
    targetEdgeLength = requestedEdge
    // 圆整到 ≥1：极粗的目标边长会让估算值 <1，此时按 1 个面规划并显式提示。
    targetQuadCount = Math.max(
      1,
      Math.round(surfaceArea / (requestedEdge * requestedEdge)),
    )
    if (targetQuadCount === 1 && surfaceArea / (requestedEdge * requestedEdge) < 0.5) {
      warnings.push('目标边长相对模型过大，估算不足 1 个四边形，按 1 个规划')
    }
  } else {
    // validateQuadRemeshOptions 已经拒绝“两个都不给”，这里只是类型收窄。
    throw meshError(
      'mesh-invalid-parameter',
      '必须给 targetQuadCount 或 targetEdgeLength 之一',
      'options',
    )
  }

  if (targetQuadCount > maxQuads) {
    warnings.push(
      `目标四边形数 ${targetQuadCount} 超过预算 ${maxQuads}，后端应在开跑前拒绝`,
    )
  }

  const bounds = computeBounds(input)
  if (bounds !== null) {
    const diagonal = Math.hypot(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2],
    )
    if (targetEdgeLength > diagonal) {
      warnings.push(
        `目标边长 ${targetEdgeLength.toFixed(3)} m 大于包围盒对角线 ${diagonal.toFixed(3)} m，输出可能退化`,
      )
    }
  }

  return { targetQuadCount, targetEdgeLength, surfaceArea, bounds, maxQuads, warnings }
}

/**
 * 一次四边重网格的结果。
 *
 * `targetQuadCount` / `targetEdgeLength` 是**后端实际采用**的目标（可能是用户给
 * 的，也可能是由另一个量换算的）；实际面数以 `stats.quadCount` 为准。
 */
export interface QuadRemeshResult {
  readonly quadMesh: QuadMeshData
  readonly stats: QuadMeshStats
  /** 后端标识，例如 `autoremesher-wasm@4a49f82`。 */
  readonly backend: string
  readonly targetQuadCount: number | null
  readonly targetEdgeLength: number | null
  /** 非致命提示（目标偏差、n-gon 被保留/丢弃、边界缩边等）。 */
  readonly warnings: readonly string[]
}

/**
 * 四边重网格后端 SPI（M4b 才实现）。
 *
 * 契约：
 * - 输入是**三角** `MeshData`，输出是完整多边形 `QuadMeshData`；后端不得丢面
 *   （非四边形也要留在 `faceVertices` 里），否则闭合输入会被挖洞；
 * - 失败抛 `MeshKernelError`（`mesh-operation-failed` / `mesh-not-manifold` /
 *   `mesh-invalid-parameter`），跨 worker/HTTP 由现有错误层归一化；
 * - 不注册命令、不写文档：是否接 `mesh.quadremesh` 由 M4c 的质量门槛决定。
 */
export interface QuadRemeshBackend {
  readonly id: string
  remesh(input: MeshData, options: QuadRemeshOptions): Promise<QuadRemeshResult>
}
