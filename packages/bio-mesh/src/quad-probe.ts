/**
 * QuadRemesh M4b 质量探针的**纯函数部分**（P260）。
 *
 * 背景：P252 决定“先做质量探针，通过门槛再谈产品化”。探针需要三类在
 * **没有** wasm 后端时也能验证的东西：
 *
 *  1. **建筑构件夹具**：带窗洞墙板、L 形墙、薄壁箱体（均闭合，可量体积），
 *     外加 2×2 开口平面（量边界）与单位立方体（回归）——全部用纯 TS 生成，
 *     不读文件、不依赖内核；
 *  2. **质量指标**：把 `QuadMeshData` 变成四边覆盖率、奇异点比例、边界长度、
 *     面积/体积偏差、目标面数/边长偏差。统计口径与 `quadMeshStats` 一致，
 *     但补上它没有的“边长 / 边界长度 / 相对偏差”；
 *  3. **验收门槛**：把 `docs/p252-quadremesh-decision.md` §11 的阈值写成
 *     可复核的检查项，供探针脚本（`probe/run.mjs`）和验收脚本共用。
 *
 * 本模块**不知道** wasm 后端存在：真实重网格数据由 `probe/run.mjs` 调
 * AutoRemesher wasm binding 注入。这样纯函数可以在 `pnpm test` 里跑，不需要
 * 下载/编译 731 KB 的 wasm，也不会把 Spike 依赖带进产品运行时。
 *
 * 单位：SI（米、平方米、立方米）。不 import Node / DOM / wasm。
 */

import { meshError } from './errors.ts'
import { computeArea, computeBounds, computeVolume } from './geometry.ts'
import { buildMeshData } from './io.ts'
import {
  QUAD_MESH_MAX_FACE_SIZE,
  quadMeshStats,
  triangulateQuadMesh,
  validateQuadMesh,
} from './quad.ts'
import type { QuadMeshData, QuadMeshIssue, QuadMeshStats } from './quad.ts'
import { orientTriangles } from './repair.ts'
import type { MeshData } from './types.ts'

/**
 * M4b 验收门槛（与 p252 §11 一一对应）。
 *
 * 阈值写死在这里而不是脚本里：脚本可以换夹具、换目标面数，但“什么算通过”
 * 必须只有一处定义，否则报告与验收会漂移。
 */
export const QUAD_PROBE_GATE_THRESHOLDS = {
  /** 四边覆盖率下限。 */
  minQuadRatio: 0.9,
  /** 内部奇异点（价数 ≠ 4）占内部顶点比例上限。 */
  maxIrregularInteriorRatio: 0.05,
  /** 实际面数相对请求面数的偏差上限。 */
  maxTargetDeviation: 0.25,
  /** 平均边长相对目标边长偏差上限。 */
  maxEdgeLengthDeviation: 0.2,
  /** 闭合输入体积误差上限（生产密度）。 */
  maxClosedVolumeError: 0.02,
  /** 开放输入面积误差上限。 */
  maxOpenAreaError: 0.02,
  /** 开放输入边界总长偏差上限，相对包围盒对角线。 */
  maxOpenBoundaryDeviation: 0.01,
  /** 100k 四边形的单 worker 时间上限（毫秒）；本探针只在有实测时评估。 */
  maxPer100kQuadsMs: 20_000,
  /** Node 进程 RSS 上限（字节）。 */
  maxRssBytes: 512 * 1024 * 1024,
} as const

/** 夹具 id。 */
export const QUAD_PROBE_FIXTURE_IDS = [
  'wall-with-opening',
  'l-wall',
  'thin-wall-box',
  'open-plane',
  'unit-cube',
] as const

export type QuadProbeFixtureId = (typeof QUAD_PROBE_FIXTURE_IDS)[number]

/** 重网格模式（与 AutoRemesher 的 modelType 对应）。 */
export type QuadProbeModelType = 'organic' | 'hard-surface'

/** 一个探针夹具：输入三角网格 + 期望口径。 */
export interface QuadProbeFixture {
  readonly id: QuadProbeFixtureId
  readonly label: string
  readonly kind: 'closed' | 'open'
  /** 请求的四边形数（近似值）。 */
  readonly targetQuadCount: number
  readonly modelType: QuadProbeModelType
  readonly mesh: MeshData
}

type QuadCorners = readonly [number, number, number, number]

interface MeshBuilder {
  readonly vertex: (x: number, y: number, z: number) => number
  readonly quad: (corners: QuadCorners) => void
  readonly build: () => MeshData
}

function createMeshBuilder(): MeshBuilder {
  const positions: number[] = []
  const quads: QuadCorners[] = []
  return {
    vertex(x: number, y: number, z: number): number {
      positions.push(x, y, z)
      return positions.length / 3 - 1
    },
    quad(corners: QuadCorners): void {
      quads.push(corners)
    },
    build(): MeshData {
      const indices: number[] = []
      for (const [a, b, c, d] of quads) {
        // 凸四边形从 0 角扇形三角化。本文件的夹具都是凸面；开口平面是单四边形。
        indices.push(a, b, c, a, c, d)
      }
      return buildMeshData(positions, indices)
    },
  }
}

/**
 * 把闭合壳的绕序统一为外向。
 *
 * `orientTriangles` 对每个闭合连通分量按有向体积定向到外侧；薄壁箱体的内腔面
 * 必须之后再整体翻回去（内腔是材料的反面），所以这个函数只用于单壳。
 */
function orientClosedShell(mesh: MeshData): MeshData {
  const result = orientTriangles(mesh)
  if (!result.consistent) {
    throw meshError('mesh-invalid-parameter', '夹具存在非流形边，无法统一朝向', 'fixture')
  }
  return result.mesh
}

/** 合并两个顶点集互不重叠的网格（薄壁箱体用）。 */
function mergeMeshes(first: MeshData, second: MeshData): MeshData {
  const positions = new Float32Array(first.positions.length + second.positions.length)
  positions.set(first.positions)
  positions.set(second.positions, first.positions.length)
  const indices = new Uint32Array(first.indices.length + second.indices.length)
  indices.set(first.indices)
  const offset = first.positions.length / 3
  for (let index = 0; index < second.indices.length; index += 1) {
    indices[first.indices.length + index] = (second.indices[index] ?? 0) + offset
  }
  return buildMeshData(positions, indices)
}

/** 翻转全部三角形的绕序（薄壁箱体内腔面用）。 */
function flipMeshOrientation(mesh: MeshData): MeshData {
  const indices = new Uint32Array(mesh.indices)
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    const second = indices[triangle * 3 + 1]
    const third = indices[triangle * 3 + 2]
    if (second === undefined || third === undefined) continue
    indices[triangle * 3 + 1] = third
    indices[triangle * 3 + 2] = second
  }
  return buildMeshData(mesh.positions, indices)
}

function buildBox(min: readonly [number, number, number], max: readonly [number, number, number]): MeshData {
  const builder = createMeshBuilder()
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const v000 = builder.vertex(x0, y0, z0)
  const v100 = builder.vertex(x1, y0, z0)
  const v110 = builder.vertex(x1, y1, z0)
  const v010 = builder.vertex(x0, y1, z0)
  const v001 = builder.vertex(x0, y0, z1)
  const v101 = builder.vertex(x1, y0, z1)
  const v111 = builder.vertex(x1, y1, z1)
  const v011 = builder.vertex(x0, y1, z1)
  builder.quad([v000, v100, v110, v010]) // -Z 面
  builder.quad([v001, v011, v111, v101]) // +Z 面
  builder.quad([v000, v001, v101, v100]) // -Y 面
  builder.quad([v010, v110, v111, v011]) // +Y 面
  builder.quad([v000, v010, v011, v001]) // -X 面
  builder.quad([v100, v101, v111, v110]) // +X 面
  return builder.build()
}

/**
 * 带窗洞墙板：4 m × 3 m × 0.2 m，居中 1.6 m × 1.4 m 通洞。
 *
 * 网格由前/后两个 4×4 顶点网格 + 洞口侧面 + 外轮廓组成；所有共享边用同一组
 * 顶点下标，因此是严格水密的闭合实体（不是“看起来闭合”）。
 */
function buildWallWithOpening(): MeshData {
  const xs = [0, 1.2, 2.8, 4] as const
  const ys = [0, 0.8, 2.2, 3] as const
  const builder = createMeshBuilder()
  const makeGrid = (z: number): number[][] =>
    xs.map((x) => ys.map((y) => builder.vertex(x, y, z)))
  const front = makeGrid(0)
  const back = makeGrid(0.2)
  const at = (grid: number[][], xi: number, yi: number): number => {
    const value = grid[xi]?.[yi]
    if (value === undefined) {
      throw meshError('mesh-invalid-parameter', `夹具顶点网格越界：${xi},${yi}`, 'fixture')
    }
    return value
  }

  for (let xi = 0; xi < xs.length - 1; xi += 1) {
    for (let yi = 0; yi < ys.length - 1; yi += 1) {
      // 中央格子是窗洞，不铺面。
      if (xi === 1 && yi === 1) continue
      builder.quad([
        at(front, xi, yi),
        at(front, xi + 1, yi),
        at(front, xi + 1, yi + 1),
        at(front, xi, yi + 1),
      ])
      builder.quad([
        at(back, xi, yi),
        at(back, xi + 1, yi),
        at(back, xi + 1, yi + 1),
        at(back, xi, yi + 1),
      ])
    }
  }

  // 洞口四个侧面（窗洞的“窗套”）。
  builder.quad([at(front, 1, 1), at(front, 2, 1), at(back, 2, 1), at(back, 1, 1)])
  builder.quad([at(front, 1, 2), at(back, 1, 2), at(back, 2, 2), at(front, 2, 2)])
  builder.quad([at(front, 1, 1), at(back, 1, 1), at(back, 1, 2), at(front, 1, 2)])
  builder.quad([at(front, 2, 1), at(front, 2, 2), at(back, 2, 2), at(back, 2, 1)])

  // 外轮廓四个面（沿 x=0 / x=4 / y=0 / y=3）。
  for (const xi of [0, 3]) {
    for (let yi = 0; yi < ys.length - 1; yi += 1) {
      builder.quad([at(front, xi, yi), at(back, xi, yi), at(back, xi, yi + 1), at(front, xi, yi + 1)])
    }
  }
  for (const yi of [0, 3]) {
    for (let xi = 0; xi < xs.length - 1; xi += 1) {
      builder.quad([at(front, xi, yi), at(back, xi, yi), at(back, xi + 1, yi), at(front, xi + 1, yi)])
    }
  }

  return orientClosedShell(builder.build())
}

/**
 * L 形墙：两条 4 m 长、0.2 m 厚的墙肢在角部相接，高 3 m。
 *
 * 底面是一个 L 形凹多边形，直接拆成两个相邻矩形（共享一条边），避免用
 * “两个闭合盒子布尔并”产生内部重复面。
 */
function buildLWall(): MeshData {
  // 按多边形边界顺序排列：A → H → B → C → D（凹角）→ E → F → G → A。
  const footprint: readonly (readonly [number, number])[] = [
    [0, 0], // A
    [0.2, 0], // H（AB 上的分点）
    [4, 0], // B
    [4, 0.2], // C
    [0.2, 0.2], // D（凹角）
    [0.2, 4], // E
    [0, 4], // F
    [0, 0.2], // G（FA 上的分点）
  ]
  const builder = createMeshBuilder()
  const bottom = footprint.map(([x, y]) => builder.vertex(x, y, 0))
  const top = footprint.map(([x, y]) => builder.vertex(x, y, 3))
  const indexOf = (values: readonly number[], index: number): number => {
    const value = values[index]
    if (value === undefined) {
      throw meshError('mesh-invalid-parameter', `夹具顶点下标越界：${index}`, 'fixture')
    }
    return value
  }

  // 底面 / 顶面：L 形拆成两个矩形（A-H-D-G 与 H-B-C-D），再加大矩形 G-D-E-F；
  // H/G 是两条外边上的分点，保证底面的边与侧墙的边逐段匹配（不留 T 形接点）。
  for (const [p, q, r, s] of [
    [0, 1, 4, 7],
    [1, 2, 3, 4],
    [7, 4, 5, 6],
  ] as const) {
    builder.quad([
      indexOf(bottom, p),
      indexOf(bottom, q),
      indexOf(bottom, r),
      indexOf(bottom, s),
    ])
    builder.quad([
      indexOf(top, p),
      indexOf(top, q),
      indexOf(top, r),
      indexOf(top, s),
    ])
  }

  // 侧墙：L 形轮廓的 8 条边各一个四边形。
  for (let edge = 0; edge < footprint.length; edge += 1) {
    const next = (edge + 1) % footprint.length
    builder.quad([
      indexOf(bottom, edge),
      indexOf(bottom, next),
      indexOf(top, next),
      indexOf(top, edge),
    ])
  }

  return orientClosedShell(builder.build())
}

/**
 * 薄壁箱体：1 m 立方体外壳，壁厚 0.05 m（内腔 0.9 m）。
 *
 * 外表面外向、内腔表面内向（材料在两面之间）；两壳顶点不共享，因此每条边
 * 仍恰好 2 个面、边界边为 0，但整体是一个带空腔的闭合实体。
 */
function buildThinWallBox(): MeshData {
  const outer = orientClosedShell(buildBox([0, 0, 0], [1, 1, 1]))
  const inner = flipMeshOrientation(orientClosedShell(buildBox([0.05, 0.05, 0.05], [0.95, 0.95, 0.95])))
  return mergeMeshes(outer, inner)
}

/** 2×2 m 开口平面（1 个四边形 / 2 个三角），用于量边界改写。 */
function buildOpenPlane(): MeshData {
  const builder = createMeshBuilder()
  const corner0 = builder.vertex(-1, -1, 0)
  const corner1 = builder.vertex(1, -1, 0)
  const corner2 = builder.vertex(1, 1, 0)
  const corner3 = builder.vertex(-1, 1, 0)
  builder.quad([corner0, corner1, corner2, corner3])
  return builder.build()
}

const FIXTURE_DEFINITIONS: readonly (Omit<QuadProbeFixture, 'mesh'> & {
  readonly build: () => MeshData
})[] = [
  {
    id: 'wall-with-opening',
    label: '带窗洞墙板（4×3×0.2 m，闭合）',
    kind: 'closed',
    targetQuadCount: 4000,
    modelType: 'hard-surface',
    build: buildWallWithOpening,
  },
  {
    id: 'l-wall',
    label: 'L 形墙（两肢 4 m、厚 0.2 m、高 3 m，闭合）',
    kind: 'closed',
    targetQuadCount: 3000,
    modelType: 'hard-surface',
    build: buildLWall,
  },
  {
    id: 'thin-wall-box',
    label: '薄壁箱体（1 m 立方、壁厚 0.05 m，闭合）',
    kind: 'closed',
    targetQuadCount: 4000,
    modelType: 'hard-surface',
    build: buildThinWallBox,
  },
  {
    id: 'open-plane',
    label: '2×2 m 开口平面（边界回归）',
    kind: 'open',
    targetQuadCount: 1000,
    modelType: 'organic',
    build: buildOpenPlane,
  },
  {
    id: 'unit-cube',
    label: '单位立方体（闭合回归）',
    kind: 'closed',
    targetQuadCount: 500,
    modelType: 'hard-surface',
    build: () => orientClosedShell(buildBox([0, 0, 0], [1, 1, 1])),
  },
]

/** 创建一个夹具（每次调用重新生成，调用方可以安全修改返回的网格）。 */
export function createQuadProbeFixture(id: QuadProbeFixtureId): QuadProbeFixture {
  const definition = FIXTURE_DEFINITIONS.find((candidate) => candidate.id === id)
  if (definition === undefined) {
    throw meshError('mesh-invalid-parameter', `未知的探针夹具：${id}`, 'id')
  }
  return {
    id: definition.id,
    label: definition.label,
    kind: definition.kind,
    targetQuadCount: definition.targetQuadCount,
    modelType: definition.modelType,
    mesh: definition.build(),
  }
}

/** 创建全部夹具（顺序稳定，便于报告逐行对照）。 */
export function createQuadProbeFixtures(): QuadProbeFixture[] {
  return QUAD_PROBE_FIXTURE_IDS.map((id) => createQuadProbeFixture(id))
}

/* ───────────────────────────── 质量指标 ───────────────────────────── */

/** 边长 / 边界长度统计用的一条无向边。 */
interface QuadEdgeRecord {
  count: number
  length: number
}

function collectQuadEdges(mesh: QuadMeshData): Map<string, QuadEdgeRecord> {
  const edges = new Map<string, QuadEdgeRecord>()
  const faceCount = mesh.faceOffsets.length - 1
  for (let face = 0; face < faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    const size = end - start
    for (let i = 0; i < size; i += 1) {
      const a = mesh.faceVertices[start + i]
      const b = mesh.faceVertices[start + ((i + 1) % size)]
      if (a === undefined || b === undefined) continue
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      const length = Math.hypot(
        (mesh.positions[a * 3] ?? 0) - (mesh.positions[b * 3] ?? 0),
        (mesh.positions[a * 3 + 1] ?? 0) - (mesh.positions[b * 3 + 1] ?? 0),
        (mesh.positions[a * 3 + 2] ?? 0) - (mesh.positions[b * 3 + 2] ?? 0),
      )
      const existing = edges.get(key)
      if (existing === undefined) {
        edges.set(key, { count: 1, length })
      } else {
        existing.count += 1
      }
    }
  }
  return edges
}

/** 三角网格的边界边总长（开放输入用）。 */
function meshBoundaryLength(mesh: MeshData): number {
  const edges = new Map<string, { count: number; length: number }>()
  const triangleCount = Math.floor(mesh.indices.length / 3)
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const corners = [0, 1, 2].map((corner) => mesh.indices[triangle * 3 + corner] ?? 0)
    for (let i = 0; i < 3; i += 1) {
      const a = corners[i] ?? 0
      const b = corners[(i + 1) % 3] ?? 0
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      const length = Math.hypot(
        (mesh.positions[a * 3] ?? 0) - (mesh.positions[b * 3] ?? 0),
        (mesh.positions[a * 3 + 1] ?? 0) - (mesh.positions[b * 3 + 1] ?? 0),
        (mesh.positions[a * 3 + 2] ?? 0) - (mesh.positions[b * 3 + 2] ?? 0),
      )
      const existing = edges.get(key)
      if (existing === undefined) edges.set(key, { count: 1, length })
      else existing.count += 1
    }
  }
  let total = 0
  for (const edge of edges.values()) {
    if (edge.count === 1) total += edge.length
  }
  return total
}

/** 面大小分布（3–6 以及越界值都列出，越界值会同时进结构问题）。 */
export interface QuadProbeFaceSizeBucket {
  readonly size: number
  readonly count: number
}

/**
 * 一次“输入 → 四边网格”的探针测量结果。
 *
 * `stats` 为 `null` 表示结构校验已失败（例如面 >6 边或索引越界），此时其余
 * 由拓扑推导的字段不可用；探针必须如实报告失败，而不是用三角化结果冒充。
 */
export interface QuadProbeMetrics {
  readonly backend: string
  readonly requestedQuadCount: number
  readonly targetTriangleCount: number
  readonly targetEdgeLength: number
  readonly elapsedMs: number
  readonly rawFaceCount: number | null
  readonly rawNonQuadFaceCount: number | null
  readonly validationIssues: readonly QuadMeshIssue[]
  readonly faceSizeHistogram: readonly QuadProbeFaceSizeBucket[]
  readonly stats: QuadMeshStats | null
  readonly quadRatio: number
  readonly irregularInteriorRatio: number
  readonly targetDeviation: number
  readonly meanEdgeLength: number
  readonly edgeLengthDeviation: number
  readonly area: number
  readonly inputArea: number
  readonly areaError: number
  readonly volume: number
  readonly inputVolume: number
  readonly volumeError: number
  readonly boundaryEdgeLength: number
  readonly inputBoundaryEdgeLength: number
  /** 边界总长偏差 / 输入包围盒对角线。 */
  readonly boundaryDeviation: number
  /** `stats.faceCount - rawFaceCount`；非 0 表示后端丢面。 */
  readonly faceLoss: number
}

/** 测量参数。 */
export interface QuadProbeMeasureInput {
  readonly input: MeshData
  readonly output: QuadMeshData
  readonly backend: string
  readonly requestedQuadCount: number
  readonly targetTriangleCount: number
  readonly targetEdgeLength: number
  readonly elapsedMs: number
  /** 后端自报的面数（binding 的原始多边形数）；缺省时无法检查丢面。 */
  readonly rawFaceCount?: number
  /** 后端自报的非四边形面数；用于证明“非四边面被保留”。 */
  readonly rawNonQuadFaceCount?: number
}

function safeRatio(numerator: number, denominator: number): number {
  if (!(denominator > 0) || !Number.isFinite(denominator)) return 0
  return numerator / denominator
}

/**
 * 统计探针指标。
 *
 * 对畸形输出不抛：结构问题先落在 `validationIssues`；只有在布局合法时才计算
 * 拓扑指标与几何指标。四边网格到三角网格的扇形三角化只用于**面积/体积**，
 * 探针报告里的四边覆盖率/奇异点始终来自 `quadMeshStats`。
 */
export function measureQuadProbe(input: QuadProbeMeasureInput): QuadProbeMetrics {
  const validationIssues = validateQuadMesh(input.output)
  const faceCount = input.output.faceOffsets.length - 1
  const sizeCounts = new Map<number, number>()
  for (let face = 0; face < faceCount; face += 1) {
    const start = input.output.faceOffsets[face] ?? 0
    const end = input.output.faceOffsets[face + 1] ?? start
    const size = end - start
    sizeCounts.set(size, (sizeCounts.get(size) ?? 0) + 1)
  }
  const faceSizeHistogram = [...sizeCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([size, count]) => ({ size, count }))

  const inputArea = computeArea(input.input)
  const inputVolume = computeVolume(input.input)
  const inputBounds = computeBounds(input.input)
  const diagonal =
    inputBounds === null
      ? 0
      : Math.hypot(
          inputBounds.max[0] - inputBounds.min[0],
          inputBounds.max[1] - inputBounds.min[1],
          inputBounds.max[2] - inputBounds.min[2],
        )
  const inputBoundaryEdgeLength = meshBoundaryLength(input.input)

  let stats: QuadMeshStats | null = null
  let area = 0
  let volume = 0
  let meanEdgeLength = 0
  let boundaryEdgeLength = 0
  let interiorRatio = 0
  if (validationIssues.length === 0) {
    stats = quadMeshStats(input.output)
    const triangleView = triangulateQuadMesh(input.output)
    area = computeArea(triangleView)
    volume = computeVolume(triangleView)
    const edges = collectQuadEdges(input.output)
    let edgeLengthSum = 0
    for (const edge of edges.values()) {
      edgeLengthSum += edge.length
      if (edge.count === 1) boundaryEdgeLength += edge.length
    }
    meanEdgeLength = safeRatio(edgeLengthSum, edges.size)
    interiorRatio = safeRatio(stats.irregularInteriorVertices, stats.interiorVertexCount)
  }

  const actualQuadCount = stats?.quadCount ?? 0
  const targetDeviation = safeRatio(
    Math.abs(actualQuadCount - input.requestedQuadCount),
    input.requestedQuadCount,
  )
  const edgeLengthDeviation = safeRatio(
    Math.abs(meanEdgeLength - input.targetEdgeLength),
    input.targetEdgeLength,
  )
  const areaError = safeRatio(Math.abs(area - inputArea), inputArea)
  const volumeError = safeRatio(Math.abs(volume - inputVolume), Math.abs(inputVolume))
  const boundaryDeviation =
    diagonal === 0
      ? Number.POSITIVE_INFINITY
      : Math.abs(boundaryEdgeLength - inputBoundaryEdgeLength) / diagonal
  const rawFaceCount = input.rawFaceCount ?? null
  const faceLoss = rawFaceCount === null ? 0 : (stats?.faceCount ?? 0) - rawFaceCount

  return {
    backend: input.backend,
    requestedQuadCount: input.requestedQuadCount,
    targetTriangleCount: input.targetTriangleCount,
    targetEdgeLength: input.targetEdgeLength,
    elapsedMs: input.elapsedMs,
    rawFaceCount,
    rawNonQuadFaceCount: input.rawNonQuadFaceCount ?? null,
    validationIssues,
    faceSizeHistogram,
    stats,
    quadRatio: stats?.quadRatio ?? 0,
    irregularInteriorRatio: interiorRatio,
    targetDeviation,
    meanEdgeLength,
    edgeLengthDeviation,
    area,
    inputArea,
    areaError,
    volume,
    inputVolume,
    volumeError,
    boundaryEdgeLength,
    inputBoundaryEdgeLength,
    boundaryDeviation,
    faceLoss,
  }
}

/* ───────────────────────────── 验收门槛 ───────────────────────────── */

/** 一条门槛检查。 */
export interface QuadProbeGateCheck {
  readonly id: string
  readonly label: string
  readonly pass: boolean
  readonly actual: string
  readonly limit: string
}

/** 门槛评估结果。 */
export interface QuadProbeGateResult {
  readonly pass: boolean
  readonly checks: readonly QuadProbeGateCheck[]
}

function check(
  id: string,
  label: string,
  pass: boolean,
  actual: string,
  limit: string,
): QuadProbeGateCheck {
  return { id, label, pass, actual, limit }
}

function formatPercent(value: number): string {
  return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : 'n/a'
}

/**
 * 按 p252 §11 评估一次探针结果。
 *
 * `kind` 来自夹具：闭合输入必须 `boundaryEdges=0`；开放输入改为“边界总长
 * 偏差 ≤ 1% 包围盒对角线”。结构不合法时所有依赖拓扑的检查都判失败（不跳过），
 * 避免“输出坏了但报告一片绿”。
 */
export function evaluateQuadProbeGate(
  metrics: QuadProbeMetrics,
  kind: 'closed' | 'open',
): QuadProbeGateResult {
  const thresholds = QUAD_PROBE_GATE_THRESHOLDS
  const stats = metrics.stats
  const checks: QuadProbeGateCheck[] = []

  checks.push(
    check(
      'structure',
      '结构校验（validateQuadMesh）',
      metrics.validationIssues.length === 0,
      metrics.validationIssues.length === 0
        ? '0 问题'
        : `${metrics.validationIssues.length} 问题：${metrics.validationIssues[0]?.code ?? ''}`,
      '0 问题',
    ),
  )

  const nonQuadFaces = stats === null ? 0 : stats.faceCount - stats.quadCount
  checks.push(
    check(
      'no-face-loss',
      '不丢面（输出面数 = 后端自报面数）',
      metrics.rawFaceCount !== null && metrics.faceLoss === 0,
      metrics.rawFaceCount === null
        ? '后端未上报原始面数'
        : `${stats?.faceCount ?? 0} / ${metrics.rawFaceCount}（差 ${metrics.faceLoss}）`,
      '差 0',
    ),
  )
  checks.push(
    check(
      'keep-non-quads',
      '非四边面被保留（三角/五边/六边计数一致）',
      metrics.rawNonQuadFaceCount !== null && nonQuadFaces === metrics.rawNonQuadFaceCount,
      metrics.rawNonQuadFaceCount === null
        ? '后端未上报非四边面数'
        : `${nonQuadFaces} / ${metrics.rawNonQuadFaceCount}`,
      '相等',
    ),
  )

  if (kind === 'closed') {
    checks.push(
      check(
        'watertight',
        '闭合输入水密（boundaryEdges=0 且流形）',
        stats !== null && stats.boundaryEdges === 0 && stats.nonManifoldEdges === 0,
        stats === null
          ? 'n/a'
          : `边界 ${stats.boundaryEdges} / 非流形 ${stats.nonManifoldEdges} / 朝向不一致 ${stats.inconsistentEdges}`,
        '边界 0、非流形 0',
      ),
    )
  } else {
    checks.push(
      check(
        'boundary-length',
        '开放输入边界总长偏差（相对包围盒对角线）',
        metrics.boundaryDeviation <= thresholds.maxOpenBoundaryDeviation,
        `${formatPercent(metrics.boundaryDeviation)}（${metrics.boundaryEdgeLength.toFixed(3)} / ${metrics.inputBoundaryEdgeLength.toFixed(3)} m）`,
        `≤ ${formatPercent(thresholds.maxOpenBoundaryDeviation)}`,
      ),
    )
  }

  checks.push(
    check(
      'quad-ratio',
      '四边覆盖率 quadRatio',
      metrics.quadRatio >= thresholds.minQuadRatio,
      formatPercent(metrics.quadRatio),
      `≥ ${formatPercent(thresholds.minQuadRatio)}`,
    ),
  )
  checks.push(
    check(
      'singularities',
      '内部奇异点比例（价数 ≠ 4）',
      metrics.irregularInteriorRatio <= thresholds.maxIrregularInteriorRatio,
      formatPercent(metrics.irregularInteriorRatio),
      `≤ ${formatPercent(thresholds.maxIrregularInteriorRatio)}`,
    ),
  )
  checks.push(
    check(
      'target-count',
      '目标面数偏差',
      metrics.targetDeviation <= thresholds.maxTargetDeviation,
      `${formatPercent(metrics.targetDeviation)}（${metrics.stats?.quadCount ?? 0} / ${metrics.requestedQuadCount}）`,
      `≤ ${formatPercent(thresholds.maxTargetDeviation)}`,
    ),
  )
  checks.push(
    check(
      'edge-length',
      '平均边长相对目标偏差',
      metrics.edgeLengthDeviation <= thresholds.maxEdgeLengthDeviation,
      `${formatPercent(metrics.edgeLengthDeviation)}（${metrics.meanEdgeLength.toFixed(4)} / ${metrics.targetEdgeLength.toFixed(4)} m）`,
      `≤ ${formatPercent(thresholds.maxEdgeLengthDeviation)}`,
    ),
  )

  if (kind === 'closed') {
    checks.push(
      check(
        'volume',
        '闭合体体积误差',
        metrics.volumeError <= thresholds.maxClosedVolumeError,
        `${formatPercent(metrics.volumeError)}（${metrics.volume.toFixed(4)} / ${metrics.inputVolume.toFixed(4)} m³）`,
        `≤ ${formatPercent(thresholds.maxClosedVolumeError)}`,
      ),
    )
  } else {
    checks.push(
      check(
        'area',
        '开放面片面积误差',
        metrics.areaError <= thresholds.maxOpenAreaError,
        `${formatPercent(metrics.areaError)}（${metrics.area.toFixed(4)} / ${metrics.inputArea.toFixed(4)} m²）`,
        `≤ ${formatPercent(thresholds.maxOpenAreaError)}`,
      ),
    )
  }

  // 面大小越界单独报：validateQuadMesh 只给第一条问题码，报告里要能看到是
  // “有 7 边面”还是“索引越界”。
  const oversizeFaces = metrics.faceSizeHistogram
    .filter((bucket) => bucket.size > QUAD_MESH_MAX_FACE_SIZE)
    .reduce((sum, bucket) => sum + bucket.count, 0)
  checks.push(
    check(
      'face-size',
      `面大小上限（≤${QUAD_MESH_MAX_FACE_SIZE} 边）`,
      oversizeFaces === 0,
      `${oversizeFaces} 个越界面`,
      '0 个',
    ),
  )

  return { pass: checks.every((item) => item.pass), checks }
}

/**
 * 判断两次输出是否逐位一致（确定性门槛）。
 *
 * 比较 Float32 位模式而不是容差：AutoRemesher 单线程 wasm 在相同输入下应当是
 * 确定性的，出现差异说明有未声明的时间/随机源，不能当“数值噪声”放过去。
 */
export function sameQuadMesh(first: QuadMeshData, second: QuadMeshData): boolean {
  if (first.positions.length !== second.positions.length) return false
  if (first.faceOffsets.length !== second.faceOffsets.length) return false
  if (first.faceVertices.length !== second.faceVertices.length) return false
  const firstPositions = new Uint32Array(first.positions.buffer, first.positions.byteOffset, first.positions.length)
  const secondPositions = new Uint32Array(second.positions.buffer, second.positions.byteOffset, second.positions.length)
  for (let index = 0; index < firstPositions.length; index += 1) {
    if (firstPositions[index] !== secondPositions[index]) return false
  }
  for (let index = 0; index < first.faceOffsets.length; index += 1) {
    if (first.faceOffsets[index] !== second.faceOffsets[index]) return false
  }
  for (let index = 0; index < first.faceVertices.length; index += 1) {
    if (first.faceVertices[index] !== second.faceVertices[index]) return false
  }
  return true
}

/**
 * 把四边网格写成保留 n-gon 的 OBJ 文本（探针目视核对用）。
 *
 * 只写 `v` / `f`（n-gon 顶点列表），不写法线/UV；不是产品导出器，也不改变
 * 文档层任何东西。
 */
export function writePolygonObj(mesh: QuadMeshData, comment = 'P260 quad probe'): string {
  const lines = [`# ${comment}`]
  const vertexCount = Math.floor(mesh.positions.length / 3)
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = mesh.positions[vertex * 3] ?? 0
    const y = mesh.positions[vertex * 3 + 1] ?? 0
    const z = mesh.positions[vertex * 3 + 2] ?? 0
    lines.push(`v ${x.toPrecision(9)} ${y.toPrecision(9)} ${z.toPrecision(9)}`)
  }
  const faceCount = mesh.faceOffsets.length - 1
  for (let face = 0; face < faceCount; face += 1) {
    const start = mesh.faceOffsets[face] ?? 0
    const end = mesh.faceOffsets[face + 1] ?? start
    const corners: number[] = []
    for (let index = start; index < end; index += 1) {
      const vertex = mesh.faceVertices[index]
      if (vertex !== undefined) corners.push(vertex + 1)
    }
    if (corners.length >= 3) lines.push(`f ${corners.join(' ')}`)
  }
  return `${lines.join('\n')}\n`
}
