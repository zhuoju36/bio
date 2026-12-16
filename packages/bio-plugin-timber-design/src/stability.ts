/**
 * 木材稳定系数 —— **GB 50005-2017 5.1.4（轴心受压 φ）与 5.2.2/5.2.3（受弯
 * 侧向稳定 φl）**。
 *
 * ## 轴心受压稳定系数 φ（5.1.4）
 *
 * ```text
 * λc = cc·√(β·Ek/fck)                                (5.1.4-1)
 * λ  = l0/i                                          (5.1.4-2)
 * λ > λc：  φ = ac·π²·β·Ek/(λ²·fck)                  (5.1.4-3)
 * λ ≤ λc：  φ = 1/(1 + λ²·fck/(bc·π²·β·Ek))          (5.1.4-4)
 * ```
 *
 * 表 5.1.4 的方木原木系数（本插件仅方木原木，规格材/胶合木不适用）：
 *
 * | 等级 | ac | bc | cc | β | Ek/fck |
 * |---|---|---|---|---|---|
 * | TC15、TC17（含 TB20，本插件不支持） | 0.92 | 1.96 | 4.13 | 1.00 | 330 |
 * | TC11、TC13（含 TB11/13/15/17） | 0.95 | 1.43 | 5.28 | 1.00 | 300 |
 *
 * 公式只用比值 `Ek/fck`（表 5.1.4 直接给出），因此不需要另行查附录 E 的
 * 绝对标准值；改动时请先核对表 5.1.4 与该表列值。
 *
 * ## 受弯侧向稳定系数 φl（5.2.2）
 *
 * ```text
 * λm = cm·√(β·Ek/fmk)                                (5.2.2-1)
 * λB = √(le·h/b²)                                    (5.2.2-2)
 * λB > λm： φl = am·β·Ek/(λB²·fmk)                   (5.2.2-3)
 * λB ≤ λm： φl = 1/(1 + λB²·fmk/(bm·β·Ek))           (5.2.2-4)
 * ```
 *
 * 注意 5.2.2-3 / 5.2.2-4 没有 π²（与 5.1.4 不同），这是规范原文口径。
 * 表 5.2.2-1 方木原木：am=0.7、bm=4.9、cm=0.9、β=1.00、Ek/fmk=220。
 * `λB` 不应大于 50（5.2.2 定义），超限由 `checks.ts` 显式跳过并给原因。
 *
 * ## 5.2.3 的 φl=1 条件
 *
 * 两个支座处有防止侧向位移和侧倾的侧向支承，且截面高宽比与侧向支承满足：
 *  - h/b ≤ 4：中间未设侧向支承；
 *  - 4 < h/b ≤ 5：有类似檩条的侧向支承；
 *  - 5 < h/b ≤ 6.5：受压边缘固定在密铺板/间距 ≤610mm 的搁栅上；
 *  - 6.5 < h/b ≤ 7.5：同上 + 横隔板间隔 ≤ 8h；
 *  - 7.5 < h/b ≤ 9：上下边缘均有连续侧向约束。
 *
 * 用户通过首选项/覆盖项的「侧向支承条件」声明实际做法；声明满足时取 φl=1，
 * 否则按 5.2.2 计算。
 */

import type { LateralBracing, TimberGrade } from './types.ts'

/** 轴心受压稳定系数参数（表 5.1.4，方木原木）。 */
export interface CompressionStabilityParams {
  readonly ac: number
  readonly bc: number
  readonly cc: number
  readonly beta: number
  /** 表 5.1.4 给出的 Ek/fck。 */
  readonly ekOverFck: number
  readonly gradeFamily: 'TC17/TC15' | 'TC13/TC11'
}

/** 表 5.1.4 的方木原木系数（按强度等级分两组）。 */
export function compressionStabilityParams(grade: TimberGrade): CompressionStabilityParams {
  if (grade === 'TC17' || grade === 'TC15') {
    return { ac: 0.92, bc: 1.96, cc: 4.13, beta: 1, ekOverFck: 330, gradeFamily: 'TC17/TC15' }
  }
  return { ac: 0.95, bc: 1.43, cc: 5.28, beta: 1, ekOverFck: 300, gradeFamily: 'TC13/TC11' }
}

/** 5.1.4-1 的临界长细比 λc。 */
export function compressionCriticalSlenderness(grade: TimberGrade): number {
  const params = compressionStabilityParams(grade)
  return params.cc * Math.sqrt(params.beta * params.ekOverFck)
}

/**
 * 轴心受压稳定系数 φ（5.1.4）。
 *
 * @param lambda 长细比 λ=l0/i（无量纲，>0；0 返回 1）
 * @param grade 强度等级（决定表 5.1.4 的系数）
 */
export function compressionStabilityCoefficient(lambda: number, grade: TimberGrade): number {
  if (!Number.isFinite(lambda) || lambda < 0) {
    throw new Error(`轴心受压稳定系数需要非负有限的长细比 λ，实际 ${String(lambda)}`)
  }
  if (lambda === 0) return 1
  const params = compressionStabilityParams(grade)
  const lambdaC = params.cc * Math.sqrt(params.beta * params.ekOverFck)
  if (lambda > lambdaC) {
    return (params.ac * Math.PI ** 2 * params.beta * params.ekOverFck) / lambda ** 2
  }
  return 1 / (1 + (lambda ** 2) / (params.bc * Math.PI ** 2 * params.beta * params.ekOverFck))
}

/** 受弯侧向稳定参数（表 5.2.2-1，方木原木）。 */
export interface LateralStabilityParams {
  readonly am: number
  readonly bm: number
  readonly cm: number
  readonly beta: number
  /** 表 5.2.2-1 给出的 Ek/fmk。 */
  readonly ekOverFmk: number
}

/** 表 5.2.2-1 的方木原木系数（TC17/TC15/TC13/TC11 同表值）。 */
export function lateralStabilityParams(): LateralStabilityParams {
  return { am: 0.7, bm: 4.9, cm: 0.9, beta: 1, ekOverFmk: 220 }
}

/** 5.2.2-1 的临界长细比 λm。 */
export function lateralCriticalSlenderness(): number {
  const params = lateralStabilityParams()
  return params.cm * Math.sqrt(params.beta * params.ekOverFmk)
}

/** 5.2.2-2 的受弯长细比 λB = √(le·h/b²)。 */
export function lateralSlenderness(le: number, h: number, b: number): number {
  if (![le, h, b].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error(`受弯长细比 λB 需要正的 le/h/b，实际 le=${String(le)}, h=${String(h)}, b=${String(b)}`)
  }
  return Math.sqrt((le * h) / (b * b))
}

/**
 * 受弯侧向稳定系数 φl（5.2.2）。
 *
 * @param lambdaB 受弯长细比 λB（5.2.2-2）；0 返回 1
 */
export function lateralStabilityCoefficient(lambdaB: number): number {
  if (!Number.isFinite(lambdaB) || lambdaB < 0) {
    throw new Error(`受弯侧向稳定系数需要非负有限的 λB，实际 ${String(lambdaB)}`)
  }
  if (lambdaB === 0) return 1
  const params = lateralStabilityParams()
  const lambdaM = params.cm * Math.sqrt(params.beta * params.ekOverFmk)
  if (lambdaB > lambdaM) {
    return (params.am * params.beta * params.ekOverFmk) / lambdaB ** 2
  }
  return 1 / (1 + (lambdaB ** 2) / (params.bm * params.beta * params.ekOverFmk))
}

/**
 * 5.2.3 的 φl=1 判定：给定截面高宽比与侧向支承条件，是否满足取 φl=1 的
 * 构造条件（两个支座处均已有防止侧向位移和侧倾的支承是前提，由用户声明）。
 */
export function lateralStabilityTakesUnity(hOverB: number, bracing: LateralBracing): boolean {
  if (!Number.isFinite(hOverB) || hOverB <= 0) return false
  // 5.2.3-1：h/b ≤ 4 时中间未设侧向支承也满足。
  if (hOverB <= 4) return true
  switch (bracing) {
    case 'none':
      return false
    case 'purlins':
      return hOverB <= 5
    case 'sheathing':
      return hOverB <= 6.5
    case 'sheathing-diaphragm':
      return hOverB <= 7.5
    case 'edges-fixed':
      return hOverB <= 9
    default:
      return false
  }
}

/** 侧向支承条件的中文说明（报告用）。 */
export const LATERAL_BRACING_LABELS: Readonly<Record<LateralBracing, string>> = {
  none: '无中间侧向支承（仅 h/b ≤ 4 时可取 φl=1）',
  purlins: '有类似檩条的侧向支承（4 < h/b ≤ 5 可 φl=1）',
  sheathing: '受压边缘固定在密铺板/间距 ≤610mm 搁栅上（5 < h/b ≤ 6.5 可 φl=1）',
  'sheathing-diaphragm': '同上 + 横隔板间隔 ≤8h（6.5 < h/b ≤ 7.5 可 φl=1）',
  'edges-fixed': '上下边缘均有连续侧向约束（7.5 < h/b ≤ 9 可 φl=1）',
}

/** λB 的规范上限（5.2.2 定义：不应大于 50）。 */
export const LATERAL_SLENDERNESS_LIMIT = 50

/** 受弯长细比上限的展示文案。 */
export const LATERAL_SLENDERNESS_LIMIT_NOTE = 'GB 50005-2017 5.2.2：受弯构件长细比 λB 不应大于 50'
