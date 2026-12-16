/**
 * 受压板件全截面有效判定 —— **GB 50429-2007 5.2.1、表 5.2.1-1、表 5.2.1-2**。
 *
 * GB 50429 没有 S1–S5 分级，而是给出「全部有效」的宽厚比限值；超过限值时应
 * 按第 5.2.3 条有效厚度法、5.4 节有效截面计算承载力。本插件首版**只实现
 * 全截面有效**：超过限值的站/组合显式跳过并说明需要有效厚度法（不按毛截面
 * 冒算，也不套钢规 S 级）。
 *
 * 限值（非焊接；本插件不接收焊接 HAZ 参数，因此仅用「非焊接」列）：
 *
 * ```text
 * 加劲板件、中间加劲板件： 弱硬化 21.5ε√(ηk')  强硬化 17ε√(ηk')
 * 非加劲板件、边缘加劲板件：弱硬化 6ε√(ηk')    强硬化 5ε√(ηk')
 * 圆管 D/t：                弱硬化 50(240/f0.2) 强硬化 35(240/f0.2)
 * ε = √(240/f0.2)，η = 1（无加劲肋），k' = k/4（加劲板件，k 按 5.2.5）
 * ```
 *
 * 对 H 形翼缘按非加劲板件、均匀受压（k'=1）保守判定；对 H/箱形腹板按
 * 加劲板件、由同一站的轴力/强轴弯矩算 ψ 后判定；箱形翼缘按加劲板件、均匀
 * 受压保守判定（弱轴弯矩引起的翼缘应力梯度对限值有利，取均匀偏安全）。
 */

import type { DesignSectionShape, HardeningClass } from './types.ts'

/** 用于分类的应力状态（Pa；压为正）。 */
export interface StressState {
  readonly sigmaMax: number
  readonly sigmaMin: number
}

export interface PlateClassificationInput {
  readonly shape: DesignSectionShape
  readonly hardening: HardeningClass
  /** 名义屈服强度 f0.2（Pa，附录 A 标准值）。 */
  readonly f02: number
  readonly flangeRatio?: number
  readonly webRatio?: number
  readonly diameterRatio?: number
  /** 同一站的应力状态；`sigmaMax` 为最大压应力（压为正）。 */
  readonly stress: StressState
}

/** 单个板件的判定结果。 */
export interface PlateCheck {
  readonly plate: 'flange' | 'web' | 'tube'
  readonly kind: 'stiffened' | 'unstiffened' | 'tube'
  readonly ratio: number
  readonly limit: number
  /** 板件换算柔度系数 ψ（腹板）；翼缘/圆管不适用。 */
  readonly psi?: number
  /** 局部稳定系数 k（加劲腹板）；未用到时缺省。 */
  readonly k?: number
  readonly passed: boolean
}

export interface PlateClassification {
  readonly fullyEffective: boolean
  /** ε = √(240/f0.2)。 */
  readonly epsilon: number
  readonly plates: readonly PlateCheck[]
  /** 控制板件。 */
  readonly governing?: PlateCheck
  /** 不满足时的可操作原因。 */
  readonly reason?: string
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 加劲板件局部稳定系数 k（5.2.5-1 ~ -3）。
 *
 * ψ = σmin/σmax（压为正）。
 */
export function stiffenedPlateK(psi: number): number {
  if (psi > 0) return 8.2 / (psi + 1.05)
  if (psi >= -1) return 7.81 - 6.29 * psi + 9.78 * psi * psi
  return 5.98 * (1 - psi) ** 2
}

/** 受压板件全截面有效判定。 */
export function classifyPlates(input: PlateClassificationInput): PlateClassification {
  const f02 = input.f02
  const epsilon = Number.isFinite(f02) && f02 > 0 ? Math.sqrt((240e6) / f02) : Number.NaN
  const weak = input.hardening === 'weak'
  const plates: PlateCheck[] = []
  const add = (plate: PlateCheck): void => {
    plates.push(plate)
  }
  const failure = (governing: PlateCheck | undefined, reason: string): PlateClassification => ({
    fullyEffective: false,
    epsilon,
    plates,
    ...(governing === undefined ? {} : { governing }),
    reason,
  })
  if (!Number.isFinite(epsilon)) {
    return failure(undefined, `f0.2=${String(f02)} Pa 非法，无法按表 5.2.1-1 计算 ε`)
  }
  const sigmaMax = input.stress.sigmaMax
  const sigmaMin = input.stress.sigmaMin
  if (!Number.isFinite(sigmaMax) || !Number.isFinite(sigmaMin)) {
    return failure(undefined, '站应力不是有限数，无法判定受压板件是否全截面有效')
  }

  if (sigmaMax <= 0) {
    // 全截面受拉：没有受压板件，局部屈曲不控制。
    return { fullyEffective: true, epsilon, plates }
  }

  if (input.shape === 'ring') {
    const ratio = input.diameterRatio
    if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
      return failure(undefined, '圆管径厚比 D/t 缺失或非法，无法按表 5.2.1-2 判定')
    }
    const factor = weak ? 50 : 35
    const limit = factor * (240e6 / f02)
    const check: PlateCheck = { plate: 'tube', kind: 'tube', ratio, limit, passed: ratio <= limit }
    add(check)
    return check.passed
      ? { fullyEffective: true, epsilon, plates, governing: check }
      : failure(
          check,
          `圆管 D/t=${ratio.toFixed(2)} 超过表 5.2.1-2 的全截面有效限值 ${limit.toFixed(2)}` +
            `（${weak ? '弱' : '强'}硬化、非焊接）。超过限值需按 5.2.3 有效厚度法计算有效截面，` +
            '本插件首版未实现，已跳过该站/组合，不按毛截面计算。',
        )
  }

  const maxCompression = sigmaMax
  // 腹板 ψ：只用轴力与强轴弯矩（弱轴弯矩沿高度近似均匀，已计入压应力上界）。
  const psi = clamp(sigmaMin / maxCompression, -10, 1)
  const k = stiffenedPlateK(psi)
  const kPrime = k / 4

  if (input.shape === 'h') {
    const flange = input.flangeRatio
    const web = input.webRatio
    if (flange === undefined || !Number.isFinite(flange) || flange <= 0) {
      return failure(undefined, 'H 形翼缘宽厚比缺失或非法，无法判定')
    }
    if (web === undefined || !Number.isFinite(web) || web <= 0) {
      return failure(undefined, 'H 形腹板高厚比缺失或非法，无法判定')
    }
    const flangeLimit = (weak ? 6 : 5) * epsilon
    const flangeCheck: PlateCheck = {
      plate: 'flange',
      kind: 'unstiffened',
      ratio: flange,
      limit: flangeLimit,
      passed: flange <= flangeLimit,
    }
    add(flangeCheck)
    const webLimit = (weak ? 21.5 : 17) * epsilon * Math.sqrt(kPrime)
    const webCheck: PlateCheck = {
      plate: 'web',
      kind: 'stiffened',
      ratio: web,
      limit: webLimit,
      psi,
      k,
      passed: web <= webLimit,
    }
    add(webCheck)
    if (!flangeCheck.passed || !webCheck.passed) {
      const bad = !flangeCheck.passed ? flangeCheck : webCheck
      const name = bad.plate === 'flange' ? 'H 形翼缘 b/t' : 'H 形腹板 h0/tw'
      return failure(
        bad,
        `${name}=${bad.ratio.toFixed(2)} 超过表 5.2.1-1 的全截面有效限值 ${bad.limit.toFixed(2)}` +
          `（${weak ? '弱' : '强'}硬化、非焊接；ε=${epsilon.toFixed(3)}` +
          (bad.plate === 'web' ? `，ψ=${psi.toFixed(3)}，k'=${kPrime.toFixed(3)}` : '') +
          '）。超过限值需按 5.2.3 有效厚度法计算有效截面，本插件首版未实现，已跳过该站/组合，不按毛截面计算。',
      )
    }
    return { fullyEffective: true, epsilon, plates, governing: flangeCheck.ratio / flangeCheck.limit >= webCheck.ratio / webCheck.limit ? flangeCheck : webCheck }
  }

  // box
  const flange = input.flangeRatio
  const web = input.webRatio
  if (flange === undefined || !Number.isFinite(flange) || flange <= 0) {
    return failure(undefined, '箱形翼缘宽厚比缺失或非法，无法判定')
  }
  if (web === undefined || !Number.isFinite(web) || web <= 0) {
    return failure(undefined, '箱形腹板高厚比缺失或非法，无法判定')
  }
  const flangeLimit = (weak ? 21.5 : 17) * epsilon
  const flangeCheck: PlateCheck = {
    plate: 'flange',
    kind: 'stiffened',
    ratio: flange,
    limit: flangeLimit,
    passed: flange <= flangeLimit,
  }
  add(flangeCheck)
  const webLimit = (weak ? 21.5 : 17) * epsilon * Math.sqrt(kPrime)
  const webCheck: PlateCheck = {
    plate: 'web',
    kind: 'stiffened',
    ratio: web,
    limit: webLimit,
    psi,
    k,
    passed: web <= webLimit,
  }
  add(webCheck)
  if (!flangeCheck.passed || !webCheck.passed) {
    const bad = !flangeCheck.passed ? flangeCheck : webCheck
    const name = bad.plate === 'flange' ? '箱形翼缘 b/t' : '箱形腹板 h0/tw'
    return failure(
      bad,
      `${name}=${bad.ratio.toFixed(2)} 超过表 5.2.1-1 的全截面有效限值 ${bad.limit.toFixed(2)}` +
        `（${weak ? '弱' : '强'}硬化、非焊接；ε=${epsilon.toFixed(3)}` +
        (bad.plate === 'web' ? `，ψ=${psi.toFixed(3)}，k'=${kPrime.toFixed(3)}` : '') +
        '）。超过限值需按 5.2.3 有效厚度法计算有效截面，本插件首版未实现，已跳过该站/组合，不按毛截面计算。',
    )
  }
  return { fullyEffective: true, epsilon, plates, governing: flangeCheck.ratio / flangeCheck.limit >= webCheck.ratio / webCheck.limit ? flangeCheck : webCheck }
}
