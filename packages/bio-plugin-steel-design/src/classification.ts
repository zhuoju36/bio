/**
 * 截面板件宽厚比等级 S1–S5 —— **GB 50017-2017 表 3.5.1**。
 *
 * 表 3.5.1 的限值以 `εk = √(235/fy)` 为单位（注 1）。本模块把表按
 * 「构件类型（压弯框架柱 / 受弯梁）× 截面形式 × 板件」硬编码，并明确
 * **首版范围**：
 *
 *  - S1–S4：按表 3.5.1 判定；S4 是弹性截面，可用（γ 取 1.0，且需满足
 *    8.4.1「不出现局部失稳」的 S4 限值——本模块的 S4 判定就是这条限值）；
 *  - S5：需要按 8.4.2 有效截面法计算承载力，**首版显式拒绝**（不是静默按
 *    全截面算，那会把薄壁截面算得偏不安全）。
 *
 * 圆管与箱形翼缘的 S5 栏在表里是「—」：超过 S4 就是规范未给 S5 限值，
 * 同样归入「首版拒绝」。
 *
 * ## α0
 *
 * 压弯构件腹板限值依赖参数
 *
 * ```text
 * α0 = (σmax − σmin) / σmax
 * ```
 *
 * `σmax / σmin` 是腹板计算高度两边缘的压应力（压为正、拉为负）。
 * 纯弯时 α0 = 2，纯压时 α0 = 0。本模块用同一站的 N/Mx/My 现算，
 * 而不是给一个固定 2.0——后者对受压为主的柱会**放大**腹板限值（不保守）。
 */

import type { DesignSectionShape, SectionClass } from './types.ts'

/** 构件类型：压弯框架柱 / 受弯梁。 */
export type MemberRole = 'column' | 'beam'

/** 用于分类的应力状态（Pa；压为正）。 */
export interface StressState {
  readonly sigmaMax: number
  readonly sigmaMin: number
}

/** 分类输入。 */
export interface ClassifySectionInput {
  /** 设计截面形状；分类公式只对 H / 箱形 / 圆管实现（其余形状返回可读错误）。 */
  readonly shape: DesignSectionShape
  readonly role: MemberRole
  readonly flangeRatio?: number
  readonly webRatio?: number
  readonly diameterRatio?: number
  /** 钢号修正系数 εk。 */
  readonly epsilonK: number
  /** 应力状态；缺省按纯弯 α0=2。 */
  readonly stress?: StressState
}

/** 分类结果。 */
export interface SectionClassification {
  readonly sectionClass: SectionClass
  readonly alpha0: number
  /** 控制板件（翼缘 / 腹板 / 径厚比）。 */
  readonly governing: 'flange' | 'web' | 'diameter'
  /** 控制比值（无量纲，原始宽厚比）。 */
  readonly ratio: number
  /** 控制限值（无量纲，已乘 εk）。 */
  readonly limit: number
  /** 每一级限值（原始宽厚比，已乘 εk）；缺省 = 该级无定义。 */
  readonly limits: readonly (number | undefined)[]
  /** 各级翼缘限值（原始宽厚比，已乘 εk）；缺省 = 该级无定义。 */
  readonly flangeLimits?: readonly (number | undefined)[]
  /** 各级腹板限值（原始宽厚比，已乘 εk）；缺省 = 该级无定义。 */
  readonly webLimits?: readonly (number | undefined)[]
  /** S5 时的说明（规范未给限值 / 需有效截面法）。 */
  readonly note?: string
}

/** H 型钢（压弯柱）翼缘外伸宽厚比限值（S1–S5 的系数，乘 εk）。 */
const H_FLANGE = [9, 11, 13, 15, 20] as const
/** H 型钢（受弯梁）翼缘外伸宽厚比限值。 */
const H_BEAM_FLANGE = [9, 11, 13, 15, 20] as const
/** H 型钢（受弯梁）腹板高厚比限值。 */
const H_BEAM_WEB = [65, 72, 93, 124, 250] as const
/** 箱形（压弯柱）翼缘（壁板间）宽厚比限值；S5 无定义。 */
const BOX_COLUMN_FLANGE = [30, 35, 40, 45, undefined] as const
/** 箱形（受弯梁）翼缘（壁板间）宽厚比限值；S5 无定义。 */
const BOX_BEAM_FLANGE = [25, 32, 37, 42, undefined] as const
/** 圆管径厚比限值（乘 εk²）；S5 无定义。 */
const RING_DIAMETER = [50, 70, 90, 100, undefined] as const

/** 压弯柱 H/箱形腹板高厚比限值的 α0 幂次项。 */
function columnWebLimit(index: 0 | 1 | 2 | 3 | 4, alpha0: number): number | undefined {
  if (index === 4) return 250
  const table: readonly (readonly [number, number, number])[] = [
    [33, 13, 1.3],
    [38, 13, 1.39],
    [40, 18, 1.5],
    [45, 25, 1.66],
  ]
  const row = table[index]
  if (row === undefined) return undefined
  return row[0] + row[1] * alpha0 ** row[2]
}

/** 由应力状态算 α0；没有压应力时返回 2（纯弯上界，保守取大限值需谨慎，见文件头）。 */
export function alpha0Of(stress: StressState | undefined): number {
  if (stress === undefined) return 2
  const { sigmaMax, sigmaMin } = stress
  if (!Number.isFinite(sigmaMax) || !Number.isFinite(sigmaMin)) return 2
  if (sigmaMax <= 0) return 2
  const value = (sigmaMax - sigmaMin) / sigmaMax
  // α0 的物理区间：纯压 0、纯弯 2；数值噪声可能给出略超出，夹到 [0, 2]。
  return Math.min(2, Math.max(0, value))
}

/**
 * 用「同一级里所有板件都满足」的口径判定等级。
 *
 * 表 3.5.1 的等级是**截面**的属性：翼缘与腹板必须同时达到同一级；
 * 取两者更不利者（等级数字更大）。
 */
export function classifySection(input: ClassifySectionInput): SectionClassification | { readonly error: string } {
  if (!Number.isFinite(input.epsilonK) || input.epsilonK <= 0) {
    return { error: `εk 必须是正的有限数，实际 ${String(input.epsilonK)}` }
  }
  if (input.shape !== 'h' && input.shape !== 'box' && input.shape !== 'ring') {
    return {
      error:
        `截面形状 ${JSON.stringify(input.shape)} 的板件分类未实现：` +
        'GB 50017-2017 表 3.5.1 首版只实现 H 形、箱形、圆管的宽厚比分级；' +
        'T 形 / 槽钢 / 角钢 / Z 形不按 H 形限值凑分类。',
    }
  }
  const ek = input.epsilonK
  const alpha0 = alpha0Of(input.stress)
  if (input.shape === 'ring') {
    if (input.diameterRatio === undefined || !Number.isFinite(input.diameterRatio) || input.diameterRatio <= 0) {
      return { error: '圆管径厚比 D/t 缺失或非法，无法判定截面分类' }
    }
    const limits = RING_DIAMETER.map((value) => (value === undefined ? undefined : value * ek * ek))
    const ratio = input.diameterRatio
    for (let index = 0; index < 4; index++) {
      const limit = limits[index]
      if (limit !== undefined && ratio <= limit) {
        return {
          sectionClass: (['S1', 'S2', 'S3', 'S4'] as const)[index] as SectionClass,
          alpha0,
          governing: 'diameter',
          ratio,
          limit,
          limits,
        }
      }
    }
    return {
      sectionClass: 'S5',
      alpha0,
      governing: 'diameter',
      ratio,
      limit: limits[3] ?? 0,
      limits,
      note: '圆管径厚比超过表 3.5.1 的 S4 限值；表里 S5 栏为「—」，首版按 S5 拒绝',
    }
  }

  const isBox = input.shape === 'box'
  const flangeRatio = input.flangeRatio
  const webRatio = input.webRatio
  if (flangeRatio === undefined || !Number.isFinite(flangeRatio) || flangeRatio <= 0) {
    return { error: '翼缘宽厚比缺失或非法，无法判定截面分类' }
  }
  if (webRatio === undefined || !Number.isFinite(webRatio) || webRatio <= 0) {
    return { error: '腹板高厚比缺失或非法，无法判定截面分类' }
  }
  const flangeLimits = isBox
    ? input.role === 'column'
      ? BOX_COLUMN_FLANGE
      : BOX_BEAM_FLANGE
    : input.role === 'column'
      ? H_FLANGE
      : H_BEAM_FLANGE
  const webLimits: (number | undefined)[] = []
  for (let index = 0; index < 5; index++) {
    if (input.role === 'column') {
      const value = columnWebLimit(index as 0 | 1 | 2 | 3 | 4, alpha0)
      webLimits.push(value === undefined ? undefined : value * ek)
    } else {
      // 注 3：箱形梁腹板限值可按 H 形腹板采用。
      const value = H_BEAM_WEB[index]
      webLimits.push(value === undefined ? undefined : value * ek)
    }
  }
  const flangeScaled = flangeLimits.map((value) => (value === undefined ? undefined : value * ek))
  for (let index = 0; index < 4; index++) {
    const flangeLimit = flangeScaled[index]
    const webLimit = webLimits[index]
    if (flangeLimit === undefined || webLimit === undefined) continue
    if (flangeRatio <= flangeLimit && webRatio <= webLimit) {
      return {
        sectionClass: (['S1', 'S2', 'S3', 'S4'] as const)[index] as SectionClass,
        alpha0,
        governing: flangeRatio / flangeLimit >= webRatio / webLimit ? 'flange' : 'web',
        ratio: flangeRatio / flangeLimit >= webRatio / webLimit ? flangeRatio : webRatio,
        limit: flangeRatio / flangeLimit >= webRatio / webLimit ? flangeLimit : webLimit,
        limits: flangeScaled,
        flangeLimits: flangeScaled,
        webLimits,
      }
    }
  }
  const flangeS5 = flangeScaled[4]
  const webS5 = webLimits[4]
  if (
    flangeS5 !== undefined &&
    webS5 !== undefined &&
    flangeRatio <= flangeS5 &&
    webRatio <= webS5
  ) {
    return {
      sectionClass: 'S5',
      alpha0,
      governing: flangeRatio / flangeS5 >= webRatio / webS5 ? 'flange' : 'web',
      ratio: flangeRatio / flangeS5 >= webRatio / webS5 ? flangeRatio : webRatio,
      limit: flangeRatio / flangeS5 >= webRatio / webS5 ? flangeS5 : webS5,
      limits: flangeScaled,
      flangeLimits: flangeScaled,
      webLimits,
      note: 'S5 需按 GB 50017-2017 8.4.2 有效截面法计算；首版显式拒绝',
    }
  }
  return {
    sectionClass: 'S5',
    alpha0,
    governing: 'flange',
    ratio: flangeRatio,
    limit: flangeScaled[4] ?? 0,
    limits: flangeScaled,
    flangeLimits: flangeScaled,
    webLimits,
    note: '宽厚比超过表 3.5.1 的 S5 限值（或该截面形式无 S5 限值），首版显式拒绝',
  }
}
