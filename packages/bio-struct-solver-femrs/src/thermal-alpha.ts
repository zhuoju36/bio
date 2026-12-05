/**
 * 双线膨胀系数（轴向 / 弯曲）→ 内核单 α 的**唯一**换算实现。
 *
 * femrs 的 `setElementTemperature(id, dtUniform, dtGradient, alpha)` 只有一个 α，
 * frame3d 的均匀 / 梯度温度效应都乘它：
 *
 * ```text
 *   均匀项（轴力）    N = EA·α·Δt
 *   梯度项（弯矩）    M = EI·α·ΔT/h
 * ```
 *
 * 组合截面（SRC / CFST）的两个等效 α 一般不同（A 权重 / I 权重），但温度效应
 * 对 α 与温差都**线性**，所以可以用"单 α + 缩放温差"精确表达：
 *
 *  - 两者都非零：内核取 `α_ax`，梯度按 `ΔT_eff = ΔT·(α_bend/α_ax)` 缩放；
 *    `EI·α_ax·ΔT_eff = EI·α_bend·ΔT`。
 *  - `α_ax = 0` 而梯度非零：内核取 `α_bend`，均匀温差置 0（`α_ax·Δt = 0`）。
 *  - `α_bend = 0`：梯度效应为零，梯度温差置 0，内核取 `α_ax`。
 *  - 两者都为 0：温度荷载整体为零，`skip = true`，**不调用内核**。
 *
 * 0 走的是显式分支，绝不做 `0/0`；缩放后非有限数显式失败，不把 Infinity / NaN
 * 交给内核。
 *
 * ## 为什么放在适配层（不是派生层 / 内核）
 *
 * 派生层负责"物理上两个等效 α 各是多少"（组合截面权重），适配层负责
 * "内核只有一个 α 时怎么等价表达"；内核不改。换算只有这一份实现，避免
 * 派生层与适配层各写一套、长期漂移。
 */
import type { ElementTemperature } from '@building-in-one/bio-struct-analysis'

/** 一次温度荷载下发给内核的**单 α + 缩放温差**。 */
export interface ThermalScaling {
  /** 温度效应整体为零（两个 α 都是 0，或温差都是 0）：不要调用内核。 */
  readonly skip: boolean
  /** 交给内核的线膨胀系数（恒为非负；`skip` 时为 0 但不会被使用）。 */
  readonly alpha: number
  /** 交给内核的均匀升温（已按双 α 规则换算）。 */
  readonly dtUniform: number
  /** 交给内核的温度梯度（已按双 α 规则换算）。 */
  readonly dtGradient: number
}

/** `resolveThermalScaling` 只读这几个字段，方便单测/链式累加复用。 */
export type ThermalLoadFields = Pick<
  ElementTemperature,
  'element' | 'dtUniform' | 'dtGradient' | 'alpha' | 'alphaAxial' | 'alphaBending'
>

/** 双 α 的一个分量：有限、非负；0 表示该分量没有热应变。 */
function requireComponentAlpha(value: number, name: 'alphaAxial' | 'alphaBending', element: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `temperature-alpha-invalid: 单元 ${element} 的 ${name}=${String(value)} 必须是非负的有限数（1/K）：` +
        '0 表示该分量没有热应变，负值 / NaN / Infinity 不成立。',
    )
  }
  return value
}

/**
 * 温度荷载的**有效双 α**：`alphaAxial` / `alphaBending` 缺省都取 `alpha`
 * （单 α 兼容旧 IR）。返回的轴向 / 弯曲 α 都是有限非负数。
 */
export function effectiveThermalAlphas(
  thermal: Pick<ElementTemperature, 'element' | 'alpha' | 'alphaAxial' | 'alphaBending'>,
): { readonly axial: number; readonly bending: number } {
  return {
    axial: requireComponentAlpha(thermal.alphaAxial ?? thermal.alpha, 'alphaAxial', thermal.element),
    bending: requireComponentAlpha(
      thermal.alphaBending ?? thermal.alpha,
      'alphaBending',
      thermal.element,
    ),
  }
}

/**
 * 把 IR 的双 α 温度荷载换算成内核能接受的**单 α + 缩放温差**。
 *
 * 返回 `skip = true` 时调用方必须**不调用** `setElementTemperature` / 实体温度
 * 入口：此时温度效应为零（两个 α 都为 0，或温差都为 0），调用内核反而会让
 * `α = 0` 撞上内核的正 α 校验。
 */
export function resolveThermalScaling(thermal: ThermalLoadFields): ThermalScaling {
  const { axial, bending } = effectiveThermalAlphas(thermal)
  const dtUniform = thermal.dtUniform
  const dtGradient = thermal.dtGradient ?? 0
  if (!Number.isFinite(dtUniform) || !Number.isFinite(dtGradient)) {
    throw new Error(
      `temperature-dt-invalid: 单元 ${thermal.element} 的 dtUniform=${String(dtUniform)}、` +
        `dtGradient=${String(dtGradient)} 必须是有限数值（K）。`,
    )
  }
  const skip: ThermalScaling = { skip: true, alpha: 0, dtUniform: 0, dtGradient: 0 }
  const hasUniform = dtUniform !== 0
  const hasGradient = dtGradient !== 0
  if (!hasUniform && !hasGradient) return skip
  // 两个分量都没有热应变：整条温度荷载为零。
  if (axial === 0 && bending === 0) return skip

  // 只有均匀项：弯曲 α 无关；α_ax = 0 时均匀项整体为零。
  if (!hasGradient) {
    if (axial === 0) return skip
    return { skip: false, alpha: axial, dtUniform, dtGradient: 0 }
  }
  // 只有梯度项：轴向 α 无关；α_bend = 0 时梯度项整体为零。
  if (!hasUniform) {
    if (bending === 0) return skip
    return { skip: false, alpha: bending, dtUniform: 0, dtGradient }
  }
  // 均匀 + 梯度同时存在。
  if (axial === 0) {
    // α_ax = 0：均匀温度不产生热应变，改用弯曲 α 表达梯度。
    return { skip: false, alpha: bending, dtUniform: 0, dtGradient }
  }
  if (bending === 0) {
    // α_bend = 0：梯度不产生曲率，只保留均匀项。
    return { skip: false, alpha: axial, dtUniform, dtGradient: 0 }
  }
  // 两者都非零：内核 α = α_ax，梯度按 α_bend/α_ax 缩放（温度效应线性）。
  const scaledGradient = dtGradient * (bending / axial)
  if (!Number.isFinite(scaledGradient)) {
    throw new Error(
      `temperature-alpha-scale-overflow: 单元 ${thermal.element} 的温度梯度按双 α 缩放后不是有限数值` +
        `（ΔT=${String(dtGradient)}、α_ax=${String(axial)}、α_bend=${String(bending)}）。` +
        '两个等效 α 相差过大（或温差极大），超出双精度可表达范围；请检查组合截面各分区的 α。',
    )
  }
  return { skip: false, alpha: axial, dtUniform, dtGradient: scaledGradient }
}
