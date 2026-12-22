/**
 * 非线性静力结果（`NonlinearOutcome`）的**逐荷载步位移** → JSON 安全形状。
 *
 * 内核 `NonlinearResult::step_history` 已经保存每个收敛增量步的荷载因子与总
 * 位移；但旧传输只给最终构形，界面只能显示"变形（终态）"。本模块按工况名
 * 把这组数据交给 `serialized-result.ts` 放进对应工况的 `stepHistory`，与
 * 键空间：一个有多个非线性工况的模型不会只暴露第一条。
 *
 * 体积保护沿用时间程的 2e6 标量上限：`Σ(每步位移长度)` 超过上限时不下发
 * `steps`，只保留 `stepCount` + `truncated` + 可读原因；界面退回最终构形并
 * 显示原因，不把几千步的全位移塞进 JSON。
 *
 * 缺省语义：没有内核逐荷载步数据（旧内核 / 旧原生侧车 / 续算链阶段入口）时，
 * 这张表里**不出现**该工况，绝不用请求的 `loadSteps` 或最终构形伪造多步。
 */

import type { SolveResult } from '@building-in-one/bio-struct-analysis'

/** 逐荷载步位移标量总量上限（与 `TIME_HISTORY_MAX_SCALARS` 同值）。 */
export const NONLINEAR_STEPS_MAX_SCALARS = 2_000_000

/** 一个成功收敛的非线性荷载步。 */
export interface SerializedNonlinearStep {
  /** 该步的荷载因子 λ。 */
  readonly loadFactor: number
  /** 该步的 Newton 迭代次数（与内核 `step_iterations[i]` 同源）。 */
  readonly iterations: number
  /** 该步收敛后的总自由度位移（与最终结果同宽）。 */
  readonly displacements: readonly number[]
}

/** 一条非线性工况的逐荷载步结果。 */
export interface SerializedNonlinearSteps {
  /** 内核保存的收敛增量步总数。 */
  readonly stepCount: number
  /** 逐荷载步位移；体积保护触发时缺省。 */
  readonly steps?: readonly SerializedNonlinearStep[]
  /** `true` = 内核给了逐步结果，但本次响应因体积限制没有传。 */
  readonly truncated?: boolean
  /** 为什么没传（只在 `truncated: true` 时出现）。 */
  readonly truncatedReason?: string
}

/** 按工况名索引的非线性逐荷载步结果表。 */
export type SerializedNonlinearStepsMap = Readonly<Record<string, SerializedNonlinearSteps>>

/**
 * 从求解结果提取全部非线性逐荷载步结果。
 *
 * 只消费 `kind === 'nonlinear'` 的工况；`arc-length` / `p-delta` / 施工阶段等
 * 其它非线性类型目前不导出同一形状的逐步位移，不在本表里伪造。
 *
 * @param options.maxScalars 测试注入的体积上限；生产用 {@link NONLINEAR_STEPS_MAX_SCALARS}
 */
export function serializeNonlinearSteps(
  result: SolveResult,
  options: { readonly maxScalars?: number } = {},
): SerializedNonlinearStepsMap | undefined {
  const maxScalars =
    options.maxScalars !== undefined && Number.isFinite(options.maxScalars) && options.maxScalars >= 0
      ? options.maxScalars
      : NONLINEAR_STEPS_MAX_SCALARS
  // 工况名是用户可写数据；用无原型对象防止 `__proto__` 键污染。
  const out: Record<string, SerializedNonlinearSteps> = Object.create(
    null,
  ) as Record<string, SerializedNonlinearSteps>
  for (const [name, outcome] of Object.entries(result.cases)) {
    if (typeof name !== 'string' || name === '') continue
    if (outcome.kind !== 'nonlinear') continue
    const steps = outcome.nonlinear.stepHistory
    if (!Array.isArray(steps) || steps.length === 0) continue
    let scalars = 0
    for (const step of steps) {
      scalars += step.displacements.length
    }
    if (scalars > maxScalars) {
      out[name] = {
        stepCount: steps.length,
        truncated: true,
        truncatedReason: `非线性逐荷载步位移共 ${scalars} 个数，超过体积上限 ${maxScalars}，未下发（只显示最终构形）`,
      }
      continue
    }
    out[name] = {
      stepCount: steps.length,
      steps: steps.map((step) => ({
        loadFactor: step.loadFactor,
        iterations: step.iterations,
        displacements: Array.from(step.displacements),
      })),
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}
