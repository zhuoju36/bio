/**
 * 反应谱结果（`SolveResult.cases[name].responseSpectrum`）→ **JSON 安全形状**。
 *
 * 本文件是 RSA 结果的唯一传输序列化实现（ADR-0075）。`/api/solve` 与
 * `/api/struct/state` 都通过 `serializeSolveResult` 调用它，禁止再写第二份。
 *
 * ## 契约要点
 *
 *  - 域字段名原样保留：`method` / `dampingRatio` / `modesUsed` /
 *    `massRatioByDir` / `targetMassRatio` / `periodRange` / `byDirection` /
 *    `combined`（位移幅值）/ `directionalFactors` / `warnings`；
 *  - `amplitude` 必须存在：逐方向与多方向合成各一份。没有能力或覆盖不完整时
 *    给空量 + `omissions`，**不能**用缺字段表示"没有"，更不能补零；
 *  - 端力幅值统一字段名 `endForces`（带 `bases/types` 的 CSR 表），不用
 *    `localEndForces` 别名；反力用 `reactions`（全长 ndof 数组）+ `reactionDofs`
 *    / `omittedReactionDofs`（全局 DOF 下标列表）；
 *  - 新增力/反力幅值表沿用 **2,000,000 标量**上限：超限时整量省略（所有方向 +
 *    合成），保留位移与元数据并在 `omissions` 写明原因，禁止截断半张表。
 *  - 旧版本持久化结果缺少 `amplitude` 时**不**补零：序列化输出空量 + 明确
 *    "请重新求解"的 `omissions`。
 */

import type {
  ElementLocalEndForces,
  SpectrumAmplitude,
  SpectrumAmplitudeEndForces,
  SpectrumAmplitudeOmission,
  SpectrumDirectionOutcome,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'

import type { SolvedLocalEndForces } from './end-forces.ts'
import { endForcesOf } from './end-forces.ts'

/**
 * 反应谱幅值端力 / 反力表的标量上限（按量分别累计所有方向 + 多方向合成）。
 *
 * 与振型 / 时程 / 非线性步的 2e6 来自同一"顺手带一份结果"的取舍；超限整量省略，
 * 而不是截断前一半后伪装成完整包络。
 */
export const SPECTRUM_AMPLITUDE_MAX_SCALARS = 2_000_000

/** 一条幅值缺项的可序列化形状（quantity 保持 kebab-case）。 */
export interface SerializedSpectrumAmplitudeOmission {
  readonly quantity: 'end-forces' | 'reactions'
  readonly reason: string
  /** 某类单元无法恢复时的单元 id。 */
  readonly elementId?: number
  /** 某类单元无法恢复时的单元类型。 */
  readonly type?: string
}

/** 反应谱正幅值端力/反力的可序列化形状。 */
export interface SerializedSpectrumAmplitude {
  /** 端力幅值表；缺省 = 未提供（原因见 `omissions`）。 */
  readonly endForces?: SolvedLocalEndForces
  /** 支座反力幅值（长度 = 总自由度数；只有 `reactionDofs` 有效）。 */
  readonly reactions?: readonly number[]
  /** 有有效反力结果的约束 DOF 全局下标。 */
  readonly reactionDofs?: readonly number[]
  /** 被显式省略的约束 DOF 全局下标（这些位置在 reactions 中为占位 0）。 */
  readonly omittedReactionDofs?: readonly number[]
  /** 未提供的量及原因；空数组 = 完整。 */
  readonly omissions: readonly SerializedSpectrumAmplitudeOmission[]
}

/** 一个反应谱方向的可序列化形状。 */
export interface SerializedSpectrumDirectionOutcome {
  readonly dir: 0 | 1 | 2
  readonly factor: number
  readonly modesUsed: number
  readonly massRatio: number
  readonly spectrumMax: number
  readonly modalResponses: readonly number[]
  readonly combinedScalar: number
  readonly combos: readonly number[]
  readonly maxDisplacement: number
  readonly amplitude: SerializedSpectrumAmplitude
}

/** 反应谱结果的可序列化形状。 */
export interface SerializedSpectrumOutcome {
  readonly method: 'SRSS' | 'CQC' | 'ABS'
  readonly dampingRatio: number
  readonly modesUsed: number
  readonly massRatioByDir: readonly number[]
  readonly targetMassRatio: number
  readonly periodRange: { readonly min: number; readonly max: number }
  readonly byDirection: readonly SerializedSpectrumDirectionOutcome[]
  /** 多方向合成位移幅值（m）。 */
  readonly combined: readonly number[]
  readonly directionalFactors: readonly {
    readonly dir: 0 | 1 | 2
    readonly factor: number
  }[]
  readonly warnings: readonly string[]
  readonly amplitude: SerializedSpectrumAmplitude
}

function serializeOmission(
  omission: SpectrumAmplitudeOmission,
): SerializedSpectrumAmplitudeOmission {
  return {
    quantity: omission.quantity,
    reason: omission.reason,
    ...(omission.elementId === undefined ? {} : { elementId: omission.elementId }),
    ...(omission.type === undefined ? {} : { type: omission.type }),
  }
}

function serializeAmplitudeWithoutData(
  omissionReason: (quantity: 'end-forces' | 'reactions') => string,
): SerializedSpectrumAmplitude {
  return {
    omissions: [
      { quantity: 'end-forces', reason: omissionReason('end-forces') },
      { quantity: 'reactions', reason: omissionReason('reactions') },
    ],
  }
}

/** 幅值端力表的标量数（只计 values；offsets/ids/bases/types 是布局元数据）。 */
function endForceScalarCount(table: SpectrumAmplitudeEndForces | undefined): number {
  return table === undefined ? 0 : table.values.length
}

/** 反力幅值的标量数。 */
function reactionScalarCount(reactions: Float64Array | undefined): number {
  return reactions === undefined ? 0 : reactions.length
}

function asLegacyAmplitude(
  amplitude: SpectrumAmplitude | undefined,
): { readonly amplitude: SpectrumAmplitude | undefined; readonly legacy: boolean } {
  // 旧版本结果没有 amplitude（类型上现在是必填，运行时仍可能缺）。缺省不能当
  // "完整且为空"；交给调用方写明确的重新求解提示。
  if (amplitude === undefined) return { amplitude: undefined, legacy: true }
  return { amplitude, legacy: false }
}

/**
 * 反应谱结果 → JSON 安全形状。
 *
 * @param outcome 求解器给出的 `SpectrumOutcome`（可能是旧版本持久化结果，运行时
 *                缺 `amplitude` —— 会显式转成需重算的 omissions，不补零。）
 */
export function serializeSpectrumOutcome(outcome: SpectrumOutcome): SerializedSpectrumOutcome {
  const raw = outcome as unknown as {
    readonly amplitude?: SpectrumAmplitude
    readonly byDirection?: readonly SpectrumDirectionOutcome[]
  }
  const rawDirections = raw.byDirection ?? outcome.byDirection
  const directionAmplitudes = rawDirections.map((direction) => {
    const amplitude = (direction as unknown as { readonly amplitude?: SpectrumAmplitude }).amplitude
    return asLegacyAmplitude(
      amplitude,
    )
  })
  const topLegacy = asLegacyAmplitude(
    raw.amplitude,
  )

  // 体积保护：按"量"累计逐方向 + 多方向合成的全部标量；超限整量省略。
  let endForceScalars = topLegacy.legacy
    ? 0
    : endForceScalarCount(topLegacy.amplitude?.endForces)
  let reactionScalars = topLegacy.legacy
    ? 0
    : reactionScalarCount(topLegacy.amplitude?.reactions)
  for (const entry of directionAmplitudes) {
    if (entry.legacy) continue
    endForceScalars += endForceScalarCount(entry.amplitude?.endForces)
    reactionScalars += reactionScalarCount(entry.amplitude?.reactions)
  }
  const endForcesOversized = endForceScalars > SPECTRUM_AMPLITUDE_MAX_SCALARS
  const reactionsOversized = reactionScalars > SPECTRUM_AMPLITUDE_MAX_SCALARS
  const oversizeOmissions: SerializedSpectrumAmplitudeOmission[] = []
  if (endForcesOversized) {
    oversizeOmissions.push({
      quantity: 'end-forces',
      reason:
        `端力幅值表共 ${endForceScalars} 个标量，超过上限 ${SPECTRUM_AMPLITUDE_MAX_SCALARS}；` +
        '整量省略（不截断），位移幅值与元数据仍保留。',
    })
  }
  if (reactionsOversized) {
    oversizeOmissions.push({
      quantity: 'reactions',
      reason:
        `支座反力幅值表共 ${reactionScalars} 个标量，超过上限 ${SPECTRUM_AMPLITUDE_MAX_SCALARS}；` +
        '整量省略（不截断），位移幅值与元数据仍保留。',
    })
  }

  const serializeAmplitude = (
    amplitude: SpectrumAmplitude | undefined,
    legacy: boolean,
  ): SerializedSpectrumAmplitude => {
    if (amplitude === undefined || legacy) {
      const base = serializeAmplitudeWithoutData(
        () =>
          '该反应谱结果由旧版本生成，缺少正幅值端力/反力字段；请重新求解以生成完整结果。',
      )
      return {
        ...base,
        omissions: [...base.omissions, ...oversizeOmissions],
      }
    }
    const omissions: SerializedSpectrumAmplitudeOmission[] = [
      ...amplitude.omissions.map(serializeOmission),
      ...oversizeOmissions,
    ]
    const endForces =
      !endForcesOversized && amplitude.endForces !== undefined
        ? endForcesOf(amplitude.endForces as unknown as ElementLocalEndForces)
        : undefined
    // 冻结契约：amplitude 必须存在，缺量必须带 omissions；不能让"缺字段"表示没有。
    if (
      endForces === undefined &&
      !omissions.some((item) => item.quantity === 'end-forces')
    ) {
      omissions.push({
        quantity: 'end-forces',
        reason: '该反应谱结果未提供正幅值端力（内核未恢复或旧结果缺字段）；不会按 0 补。',
      })
    }
    if (
      (reactionsOversized || amplitude.reactions === undefined) &&
      !omissions.some((item) => item.quantity === 'reactions')
    ) {
      omissions.push({
        quantity: 'reactions',
        reason: '该反应谱结果未提供正幅值支座反力（内核未恢复或旧结果缺字段）；不会按 0 补。',
      })
    }
    return {
      ...(endForces === undefined ? {} : { endForces }),
      ...(reactionsOversized || amplitude.reactions === undefined
        ? {}
        : { reactions: Array.from(amplitude.reactions) }),
      // 反力整量省略时，覆盖它范围的 DOF 清单也一并不下发：否则消费方会看到
      // "有 reactionDofs 却没有 reactions"的半截契约。
      ...(reactionsOversized || amplitude.reactionDofs === undefined
        ? {}
        : { reactionDofs: Array.from(amplitude.reactionDofs) }),
      ...(reactionsOversized || amplitude.omittedReactionDofs === undefined
        ? {}
        : { omittedReactionDofs: Array.from(amplitude.omittedReactionDofs) }),
      omissions,
    }
  }

  const byDirection = rawDirections.map((direction, index): SerializedSpectrumDirectionOutcome => {
    const entry = directionAmplitudes[index]
    return {
      dir: direction.dir,
      factor: direction.factor,
      modesUsed: direction.modesUsed,
      massRatio: direction.massRatio,
      spectrumMax: direction.spectrumMax,
      modalResponses: Array.from(direction.modalResponses),
      combinedScalar: direction.combinedScalar,
      combos: Array.from(direction.combos),
      maxDisplacement: direction.maxDisplacement,
      amplitude: serializeAmplitude(entry?.amplitude, entry?.legacy ?? true),
    }
  })

  return {
    method: outcome.method,
    dampingRatio: outcome.dampingRatio,
    modesUsed: outcome.modesUsed,
    massRatioByDir: Array.from(outcome.massRatioByDir),
    targetMassRatio: outcome.targetMassRatio,
    periodRange: {
      min: outcome.periodRange.min,
      max: outcome.periodRange.max,
    },
    byDirection,
    combined: Array.from(outcome.combined),
    directionalFactors: outcome.directionalFactors.map((entry) => ({
      dir: entry.dir,
      factor: entry.factor,
    })),
    warnings: Array.from(outcome.warnings),
    amplitude: serializeAmplitude(topLegacy.amplitude, topLegacy.legacy),
  }
}
