/**
 * AutoRemesher wasm 四边重网格后端（P288 / M4c 最小产品）。
 *
 * 与 P260 探针的关系：**同一份自建 binding、同一个 pinned commit**，但这里
 * 是产品后端，不是探针：
 *  - 输入是三角 `MeshData`，输出是完整多边形 `QuadMeshData`（3–6 边面全部保留，
 *    不丢面——丢非四边面会让闭合输入被“挖洞”）；
 *  - 契约是 `targetEdgeLength`（用户决策）：`targetQuadCount` 只是面积换算的
 *    估算值，**不承诺**；
 *  - 真正会拒绝的闸门（超大输入 / 预估耗时 / 预估内存）在调 wasm 之前；
 *    跑完后再按实际耗时拒绝超时结果，失败不返回半份结果。
 *
 * 本模块不 import Node 内置模块、不自己加载 wasm：wasm 模块由部署侧（demo
 * server / 验收脚本）从 `BIO_QUADREMESH_WASM` 或 `/tmp` 路径装载后注入。
 * 找不到 wasm 时由调用方禁用能力并返回 `mesh-unavailable`，本模块不伪造后端。
 */

import { meshError, messageOf } from './errors.ts'
import { createQuadRemeshQualityReport, quadRemeshQualityWarnings } from './quad-quality.ts'
import {
  DEFAULT_QUAD_REMESH_MAX_QUADS,
  planQuadRemesh,
  quadMeshStats,
  validateQuadMesh,
} from './quad.ts'
import type {
  QuadMeshData,
  QuadMeshStats,
  QuadRemeshBackend,
  QuadRemeshOptions,
  QuadRemeshPlan,
  QuadRemeshResult,
} from './quad.ts'
import type { QuadRemeshQualityReport } from './quad-quality.ts'
import type { MeshData } from './types.ts'

/** 后端标识：与 binding 自报的 `backend` 字段同一口径。 */
export const AUTOREMESHER_WASM_BACKEND = 'autoremesher-wasm@4a49f82'

/**
 * wasm binding 的 JS 形态。
 *
 * 参数顺序与 `packages/bio-mesh/probe/bindings.cpp` 的 `remesh()` 一致：
 * 位置（Float64 视图）、三角索引、目标三角数、缩放、模型类型（0=organic、
 * 1=hard-surface）、梯度自适应、锐边角、各向异性、平滑法线角。缺省/未设置
 * 一律传 `NaN`（binding 用 NaN 表示 unset）。
 */
export interface AutoRemesherWasmModule {
  remesh(
    positions: Float64Array,
    indices: Uint32Array,
    targetTriangleCount: number,
    scaling: number,
    modelType: number,
    gradientAdaptivity: number,
    sharpEdgeDegrees: number,
    anisotropy: number,
    smoothNormalDegrees: number,
  ): unknown
}

/**
 * 闸门常量（可被部署侧覆盖）。
 *
 * 数值依据 P260 实测（单线程 wasm）：
 *  - 100k 四边外推 ≈ 212 s，即约 **2.12 ms / 目标四边**；20 s 预算对应约 9.4k
 *    目标四边，覆盖 P260 的 1k–4k 生产密度；
 *  - 100k 三角预算那次 RSS 784 MB，wasm 常驻 128 MB；按“每目标四边约
 *    6.6 KB”估（(784−128) MB / 100k），512 MB 上限对应约 58k 目标四边；
 *  - 输入三角 200k 是单线程 wasm 的保守上限：再大时 16 MB 文档网格本身也接近
 *    上限（P179），且预估耗时必然先超。
 *
 * 这些是**拒绝闸门**，不是质量门槛；质量只报告（见 `quad-quality.ts`）。
 */
export interface QuadRemeshLimits {
  readonly maxInputTriangles: number
  readonly maxTargetQuads: number
  readonly maxDurationMs: number
  readonly maxEstimatedBytes: number
  /** 预估斜率：每目标四边的毫秒数（P260 实测）。 */
  readonly msPerTargetQuad: number
  /** 预估斜率：每目标四边的字节数（P260 实测 RSS 拟合）。 */
  readonly bytesPerTargetQuad: number
}

export const DEFAULT_QUAD_REMESH_LIMITS: QuadRemeshLimits = Object.freeze({
  maxInputTriangles: 200_000,
  maxTargetQuads: 20_000,
  maxDurationMs: 20_000,
  maxEstimatedBytes: 512 * 1024 * 1024,
  msPerTargetQuad: 2.12,
  bytesPerTargetQuad: 6_600,
})

/** 一个目标被闸门拒绝时的预估/实测数字。 */
export interface QuadRemeshCostEstimate {
  readonly inputTriangles: number
  readonly targetQuadCount: number
  readonly estimatedMs: number
  readonly estimatedBytes: number
  /** 空数组 = 通过；非空时调用方必须在调 wasm 之前拒绝。 */
  readonly failures: readonly string[]
}

/** 按目标规划估算耗时/内存并给出拒绝原因（纯函数，wasm 之前）。 */
export function estimateQuadRemeshCost(
  input: MeshData,
  plan: QuadRemeshPlan,
  limits: QuadRemeshLimits = DEFAULT_QUAD_REMESH_LIMITS,
): QuadRemeshCostEstimate {
  const inputTriangles = Math.floor(input.indices.length / 3)
  const targetQuadCount = plan.targetQuadCount
  const estimatedMs = targetQuadCount * limits.msPerTargetQuad
  const estimatedBytes = 128 * 1024 * 1024 + targetQuadCount * limits.bytesPerTargetQuad
  const failures: string[] = []
  if (inputTriangles > limits.maxInputTriangles) {
    failures.push(
      `输入 ${inputTriangles} 个三角超过上限 ${limits.maxInputTriangles}；` +
        '请先减面或拆成多个网格',
    )
  }
  if (targetQuadCount > limits.maxTargetQuads) {
    failures.push(
      `目标约 ${targetQuadCount} 个四边形超过上限 ${limits.maxTargetQuads}；` +
        '请放大目标边长（更粗）',
    )
  }
  if (estimatedMs > limits.maxDurationMs) {
    failures.push(
      `预估耗时 ${Math.round(estimatedMs)} ms 超过预算 ${limits.maxDurationMs} ms` +
        `（约 ${limits.msPerTargetQuad} ms/目标四边，单线程 wasm）`,
    )
  }
  if (estimatedBytes > limits.maxEstimatedBytes) {
    failures.push(
      `预估内存 ${Math.round(estimatedBytes / (1024 * 1024))} MB 超过上限 ` +
        `${Math.round(limits.maxEstimatedBytes / (1024 * 1024))} MB`,
    )
  }
  return { inputTriangles, targetQuadCount, estimatedMs, estimatedBytes, failures }
}

/** 默认时钟：优先 `performance.now()`（Node ≥16 / 浏览器都有），否则 `Date.now()`。 */
function defaultNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance
  if (perf !== undefined && typeof perf.now === 'function') return perf.now()
  return Date.now()
}

/** binding 返回值的形态校验结果。 */
interface RawQuadRemeshOutput {
  readonly quadMesh: QuadMeshData
  readonly rawFaceCount: number | null
  readonly rawNonQuadFaceCount: number | null
  readonly backend: string
}

function readRawOutput(raw: unknown): RawQuadRemeshOutput {
  if (raw === null || typeof raw !== 'object') {
    throw meshError('mesh-operation-failed', 'AutoRemesher 返回空结果')
  }
  const record = raw as {
    positions?: unknown
    faceOffsets?: unknown
    faceVertices?: unknown
    faceCount?: unknown
    nonQuadFaceCount?: unknown
    backend?: unknown
  }
  if (
    !(record.positions instanceof Float32Array) ||
    !(record.faceOffsets instanceof Uint32Array) ||
    !(record.faceVertices instanceof Uint32Array)
  ) {
    throw meshError(
      'mesh-operation-failed',
      'AutoRemesher binding 返回类型不对：需要 positions/faceOffsets/faceVertices 三个 TypedArray',
    )
  }
  return {
    quadMesh: {
      positions: record.positions,
      faceOffsets: record.faceOffsets,
      faceVertices: record.faceVertices,
    },
    rawFaceCount: Number.isFinite(record.faceCount) ? (record.faceCount as number) : null,
    rawNonQuadFaceCount: Number.isFinite(record.nonQuadFaceCount)
      ? (record.nonQuadFaceCount as number)
      : null,
    backend:
      typeof record.backend === 'string' && record.backend !== ''
        ? record.backend
        : AUTOREMESHER_WASM_BACKEND,
  }
}

/** 后端构造参数。 */
export interface CreateAutoRemesherQuadBackendOptions {
  /** 已装载的 embind 模块（由部署侧从 wasm 产物创建）。 */
  readonly module: AutoRemesherWasmModule
  /** 闸门覆盖；缺省 {@link DEFAULT_QUAD_REMESH_LIMITS}。 */
  readonly limits?: Partial<QuadRemeshLimits>
  /** 计时注入（测试用）；缺省 performance.now / Date.now。 */
  readonly now?: () => number
}

/** 后端结果 + 质量报告（服务端/验收共用；`QuadRemeshResult` 的超集）。 */
export interface AutoRemesherQuadRemeshResult extends QuadRemeshResult {
  readonly quality: QuadRemeshQualityReport
  readonly stats: QuadMeshStats
}

/** 本后端的 SPI 形态：`remesh` 的返回比 `QuadRemeshBackend` 多一份质量报告。 */
export type AutoRemesherQuadRemeshBackend = Omit<QuadRemeshBackend, 'remesh'> & {
  remesh(input: MeshData, options: QuadRemeshOptions): Promise<AutoRemesherQuadRemeshResult>
}

/**
 * 创建 AutoRemesher wasm 后端。
 *
 * 失败一律抛 `MeshKernelError`（HTTP/客户端按 code 归一化）：
 *  - `mesh-invalid-parameter`：网格/参数不合法（由 `planQuadRemesh` 判）；
 *  - `mesh-operation-failed`：闸门拒绝、wasm 抛错/空结果、输出结构不合法、
 *    实测耗时超时。
 */
export function createAutoRemesherQuadBackend(
  options: CreateAutoRemesherQuadBackendOptions,
): AutoRemesherQuadRemeshBackend {
  const module = options.module
  const limits: QuadRemeshLimits = { ...DEFAULT_QUAD_REMESH_LIMITS, ...options.limits }
  const now = options.now ?? defaultNow

  async function remesh(
    input: MeshData,
    remeshOptions: QuadRemeshOptions,
  ): Promise<AutoRemesherQuadRemeshResult> {
    // planQuadRemesh 先做网格结构与参数校验；非法输入不会进 wasm。
    const plan = planQuadRemesh(input, remeshOptions)

    const budget = Math.min(
      limits.maxTargetQuads,
      remeshOptions.maxQuads ?? DEFAULT_QUAD_REMESH_MAX_QUADS,
    )
    if (plan.targetQuadCount > budget) {
      throw meshError(
        'mesh-operation-failed',
        `目标约 ${plan.targetQuadCount} 个四边形超过预算 ${budget}；请放大目标边长（更粗）`,
        'targetEdgeLength',
      )
    }
    const estimate = estimateQuadRemeshCost(input, plan, limits)
    if (estimate.failures.length > 0) {
      throw meshError(
        'mesh-operation-failed',
        `四边重网格被闸门拒绝：${estimate.failures.join('；')}`,
        'targetEdgeLength',
      )
    }

    const positions = Float64Array.from(input.positions)
    const indices = Uint32Array.from(input.indices)
    // 目标三角数按上游 CLI 口径 = 2 × 目标四边形数；hard-surface 适合建筑构件。
    const targetTriangleCount = Math.max(4, plan.targetQuadCount * 2)
    const started = now()
    let raw: unknown
    try {
      raw = module.remesh(
        positions,
        indices,
        targetTriangleCount,
        Number.NaN,
        1,
        Number.NaN,
        Number.NaN,
        Number.NaN,
        Number.NaN,
      )
    } catch (error) {
      throw meshError(
        'mesh-operation-failed',
        `AutoRemesher 执行失败：${messageOf(error)}`,
      )
    }
    const elapsedMs = now() - started
    if (elapsedMs > limits.maxDurationMs) {
      throw meshError(
        'mesh-operation-failed',
        `四边重网格耗时 ${Math.round(elapsedMs)} ms 超过预算 ${limits.maxDurationMs} ms，` +
          '结果已拒绝（未写文档）；请放大目标边长后重试',
        'targetEdgeLength',
      )
    }

    const output = readRawOutput(raw)
    const issues = validateQuadMesh(output.quadMesh)
    const firstIssue = issues[0]
    if (firstIssue !== undefined) {
      throw meshError(
        'mesh-operation-failed',
        `后端返回的四边网格结构不合法：${firstIssue.message}`,
        firstIssue.field,
      )
    }
    const stats = quadMeshStats(output.quadMesh)
    if (stats.faceCount === 0) {
      throw meshError(
        'mesh-operation-failed',
        `AutoRemesher 返回 0 个面：目标边长 ${plan.targetEdgeLength.toFixed(4)} m ` +
          `（约 ${plan.targetQuadCount} 个四边形）可能过于粗糙；请调小目标边长后重试`,
        'targetEdgeLength',
      )
    }

    const quality = createQuadRemeshQualityReport({
      input,
      output: output.quadMesh,
      plan,
      backend: output.backend,
      elapsedMs,
      rawFaceCount: output.rawFaceCount,
      rawNonQuadFaceCount: output.rawNonQuadFaceCount,
    })
    const warnings = [...plan.warnings, ...quadRemeshQualityWarnings(quality)]
    if (estimate.estimatedMs > limits.maxDurationMs * 0.75) {
      warnings.push(
        `实际耗时 ${Math.round(elapsedMs)} ms 已接近预算 ${limits.maxDurationMs} ms`,
      )
    }

    return {
      quadMesh: output.quadMesh,
      stats,
      backend: output.backend,
      targetQuadCount: plan.targetQuadCount,
      targetEdgeLength: plan.targetEdgeLength,
      warnings,
      quality,
    }
  }

  return { id: AUTOREMESHER_WASM_BACKEND, remesh }
}
