/**
 * 四边重网格质量报告（P288 / M4c）。
 *
 * 为什么单独一个模块：命令/HTTP/AI 与验收都需要同一份“结果到底怎么样”，
 * 而 P260 的探针指标（四边覆盖率、奇异点、边界、面积/体积偏差、耗时）与
 * 探针门槛是**两次不同的判断**——这里只做报告，不拿门槛拒绝产品结果：
 *
 *  - 用户决策（p288）：保留 QuadRemesh，契约是 `targetEdgeLength`，**不承诺**
 *    目标面数；因此“目标面数偏差”只是参考数字，不是失败判据；
 *  - 真正会拒绝的闸门（输入三角数 / 预估耗时 / 预估内存）在
 *    `quad-autoremesher.ts` 里，早于后端调用；本模块对已经跑完的结果只报数。
 *
 * 指标口径复用 `quad-probe.ts` 的 `measureQuadProbe`（P260 同一套测量），
 * 避免“产品一套、探针一套”漂移。四边覆盖率 / 奇异点始终从 `quadMeshStats`
 * 取，面积/体积来自扇形三角化后的三角网格（仅作几何量，不冒充四边拓扑）。
 */

import { meshError } from './errors.ts'
import { checkWatertight, computeArea } from './geometry.ts'
import { measureQuadProbe } from './quad-probe.ts'
import type { QuadRemeshPlan } from './quad.ts'
import type { QuadMeshData } from './quad.ts'
import type { MeshData } from './types.ts'

/**
 * 质量参考线（**报告用**，不是拒绝条件）。
 *
 * 数值来自 P252 §11 / P260 §8 的门槛，保留同一组常量是为了报告能与探针报告
 * 对照；p288 起“目标面数”不再是合同，所以这里没有 target-deviation 检查。
 * 产品是否接受一次结果由用户看报告决定，服务端不会因为质量项不达标丢结果。
 */
export const QUAD_REMESH_QUALITY_REFERENCE = Object.freeze({
  /** 四边面占比下限（quad-dominant 的最低要求）。 */
  minQuadRatio: 0.9,
  /** 内部奇异点（价数 ≠ 4）占比上限。 */
  maxIrregularInteriorRatio: 0.05,
  /** 平均边长相对目标边长的偏差上限。 */
  maxEdgeLengthDeviation: 0.2,
  /** 闭合输入：体积偏差上限。 */
  maxVolumeErrorClosed: 0.02,
  /** 面积偏差上限（报告用；闭合体不以面积为准）。 */
  maxAreaError: 0.05,
  /** 开放输入：边界总长偏差 / 对角线上限。 */
  maxBoundaryDeviation: 0.01,
} as const)

/** 一条质量参考检查（只用于展示，不拒绝结果）。 */
export interface QuadRemeshQualityCheck {
  readonly id: string
  readonly label: string
  readonly pass: boolean
  readonly actual: number
  readonly limit: number
  /** 计数类指标（边界边）用整数展示；比例类都是 0–1。 */
  readonly unit: 'ratio' | 'count'
}

/** 一次四边重网格的质量报告（JSON 友好，可直接回 HTTP / 进 AI 结果）。 */
export interface QuadRemeshQualityReport {
  readonly backend: string
  readonly elapsedMs: number
  /** 实际采用的目标边长（米）；按面数换算时是换算值。 */
  readonly targetEdgeLength: number
  /** 由面积与目标边长估算的目标四边形数（不是合同）。 */
  readonly targetQuadCount: number
  /** 输入是否闭合（决定用“边界边”还是“边界偏差”做参考检查）。 */
  readonly inputWatertight: boolean
  readonly vertexCount: number
  readonly faceCount: number
  readonly quadCount: number
  readonly triangleCount: number
  readonly nGonCount: number
  /** 四边覆盖率 = quadCount / faceCount。 */
  readonly quadRatio: number
  readonly faceSizeHistogram: readonly { readonly size: number; readonly count: number }[]
  readonly interiorVertexCount: number
  readonly irregularInteriorVertices: number
  /** 内部奇异点占比 = irregularInteriorVertices / interiorVertexCount。 */
  readonly irregularInteriorRatio: number
  readonly boundaryEdges: number
  readonly boundaryEdgeLength: number
  readonly inputBoundaryEdgeLength: number
  /** 闭合输入：非流形边数；开放输入同样统计。 */
  readonly nonManifoldEdges: number
  readonly manifold: boolean
  readonly watertight: boolean
  readonly meanEdgeLength: number
  /** 平均边长相对目标边长的偏差（0–1+）。 */
  readonly edgeLengthDeviation: number
  /** 实际四边数相对“按面积估算的目标数”的偏差（仅参考，不是合同）。 */
  readonly targetDeviation: number
  readonly area: number
  readonly inputArea: number
  readonly areaError: number
  readonly volume: number
  readonly inputVolume: number
  readonly volumeError: number
  /** `faceCount - 后端自报面数`；非 0 表示后端丢面。 */
  readonly faceLoss: number
  readonly checks: readonly QuadRemeshQualityCheck[]
}

/** 构造质量报告；`stats` 必须是已经校验过的四边网格统计。 */
export interface QuadRemeshQualityInput {
  readonly input: MeshData
  readonly output: QuadMeshData
  readonly plan: QuadRemeshPlan
  readonly backend: string
  readonly elapsedMs: number
  /** 后端自报的原始多边形面数（binding 的 faceCount）；缺省无法检查丢面。 */
  readonly rawFaceCount?: number | null
  /** 后端自报的非四边形面数；用于在报告里确认“n-gon 被保留”。 */
  readonly rawNonQuadFaceCount?: number | null
}

/**
 * 生成产品质量报告。
 *
 * 对结构已经合法的结果不抛异常；`measureQuadProbe` 的 `validationIssues` 在
 * 这里应为空（调用方先用 `validateQuadMesh` 守住），为空时拓扑/几何指标完整。
 */
export function createQuadRemeshQualityReport(
  input: QuadRemeshQualityInput,
): QuadRemeshQualityReport {
  const metrics = measureQuadProbe({
    input: input.input,
    output: input.output,
    backend: input.backend,
    requestedQuadCount: input.plan.targetQuadCount,
    targetTriangleCount: input.plan.targetQuadCount * 2,
    targetEdgeLength: input.plan.targetEdgeLength,
    elapsedMs: input.elapsedMs,
    ...(input.rawFaceCount === undefined || input.rawFaceCount === null
      ? {}
      : { rawFaceCount: input.rawFaceCount }),
    ...(input.rawNonQuadFaceCount === undefined || input.rawNonQuadFaceCount === null
      ? {}
      : { rawNonQuadFaceCount: input.rawNonQuadFaceCount }),
  })
  const stats = metrics.stats
  if (stats === null) {
    throw meshError(
      'mesh-operation-failed',
      '四边网格结构不合法，无法生成质量报告',
      'quadMesh',
    )
  }
  const inputWatertight = checkWatertight(input.input).watertight
  const reference = QUAD_REMESH_QUALITY_REFERENCE

  const checks: QuadRemeshQualityCheck[] = []
  checks.push({
    id: 'quad-coverage',
    label: '四边覆盖率',
    pass: metrics.quadRatio >= reference.minQuadRatio,
    actual: metrics.quadRatio,
    limit: reference.minQuadRatio,
    unit: 'ratio',
  })
  checks.push({
    id: 'irregular-interior',
    label: '内部奇异点占比',
    pass: metrics.irregularInteriorRatio <= reference.maxIrregularInteriorRatio,
    actual: metrics.irregularInteriorRatio,
    limit: reference.maxIrregularInteriorRatio,
    unit: 'ratio',
  })
  checks.push({
    id: 'edge-length',
    label: '平均边长偏差',
    pass: metrics.edgeLengthDeviation <= reference.maxEdgeLengthDeviation,
    actual: metrics.edgeLengthDeviation,
    limit: reference.maxEdgeLengthDeviation,
    unit: 'ratio',
  })
  if (inputWatertight) {
    // 闭合输入：边界边/非流形边必须是 0，否则“补洞”会把几何挖开。
    checks.push({
      id: 'watertight',
      label: '闭合输出边界/非流形边',
      pass: metrics.stats?.watertight === true,
      actual: (metrics.stats?.boundaryEdges ?? 0) + (metrics.stats?.nonManifoldEdges ?? 0),
      limit: 0,
      unit: 'count',
    })
    checks.push({
      id: 'volume',
      label: '体积偏差',
      pass: metrics.volumeError <= reference.maxVolumeErrorClosed,
      actual: metrics.volumeError,
      limit: reference.maxVolumeErrorClosed,
      unit: 'ratio',
    })
  } else {
    checks.push({
      id: 'boundary',
      label: '边界总长偏差（/对角线）',
      pass: metrics.boundaryDeviation <= reference.maxBoundaryDeviation,
      actual: metrics.boundaryDeviation,
      limit: reference.maxBoundaryDeviation,
      unit: 'ratio',
    })
    checks.push({
      id: 'area',
      label: '面积偏差',
      pass: metrics.areaError <= reference.maxAreaError,
      actual: metrics.areaError,
      limit: reference.maxAreaError,
      unit: 'ratio',
    })
  }

  return {
    backend: input.backend,
    elapsedMs: input.elapsedMs,
    targetEdgeLength: input.plan.targetEdgeLength,
    targetQuadCount: input.plan.targetQuadCount,
    inputWatertight,
    vertexCount: stats.vertexCount,
    faceCount: stats.faceCount,
    quadCount: stats.quadCount,
    triangleCount: stats.triangleCount,
    nGonCount: stats.nGonCount,
    quadRatio: metrics.quadRatio,
    faceSizeHistogram: metrics.faceSizeHistogram,
    interiorVertexCount: stats.interiorVertexCount,
    irregularInteriorVertices: stats.irregularInteriorVertices,
    irregularInteriorRatio: metrics.irregularInteriorRatio,
    boundaryEdges: stats.boundaryEdges,
    boundaryEdgeLength: metrics.boundaryEdgeLength,
    inputBoundaryEdgeLength: metrics.inputBoundaryEdgeLength,
    nonManifoldEdges: stats.nonManifoldEdges,
    manifold: stats.manifold,
    watertight: stats.watertight,
    meanEdgeLength: metrics.meanEdgeLength,
    edgeLengthDeviation: metrics.edgeLengthDeviation,
    targetDeviation: metrics.targetDeviation,
    area: metrics.area,
    inputArea: metrics.inputArea,
    areaError: metrics.areaError,
    volume: metrics.volume,
    inputVolume: metrics.inputVolume,
    volumeError: metrics.volumeError,
    faceLoss: metrics.faceLoss,
    checks,
  }
}

/**
 * 报告里值得对用户直说的一句提示（不合格项 + 丢面）。
 *
 * 不做“自动判定失败”：p288 的契约只承诺目标边长与四边主导，质量数字交给人看。
 * 返回空数组表示所有参考线都通过。
 */
export function quadRemeshQualityWarnings(report: QuadRemeshQualityReport): string[] {
  const warnings: string[] = []
  for (const check of report.checks) {
    if (check.pass) continue
    const actual =
      check.unit === 'count'
        ? `${check.actual}`
        : `${(check.actual * 100).toFixed(2)}%`
    const limit =
      check.unit === 'count' ? `${check.limit}` : `${(check.limit * 100).toFixed(2)}%`
    warnings.push(`质量参考超线：${check.label} ${actual}（参考线 ${limit}）`)
  }
  if (report.faceLoss !== 0) {
    warnings.push(`后端面数与输出不一致：丢面 ${report.faceLoss}`)
  }
  if (report.nGonCount > 0) {
    warnings.push(`保留 ${report.nGonCount} 个多边面（3/5/6 边），三角渲染时按扇形展开`)
  }
  return warnings
}

/** 输入面积（平方米）；导出给服务端计时/预估复用，避免重复三角化。 */
export function quadRemeshInputArea(input: MeshData): number {
  return computeArea(input)
}
