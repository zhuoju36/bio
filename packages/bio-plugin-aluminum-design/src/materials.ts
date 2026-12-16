/**
 * 铝合金材料表 —— **GB 50429-2007 表 4.3.4、附录 A 表 A-2、表 4.3.7**。
 *
 * 只收录可独立核对的牌号/状态；未收录者显式拒绝。设计强度 f 以 N/mm² 录入，
 * 读取时乘 1e6 转 Pa。f0.2 是稳定曲线（附录 B/C）与板件全截面有效判定
 * （表 5.2.1-1 的 ε = √(240/f0.2)）所用的名义屈服强度标准值。
 */

import { ALUMINUM_GRADES } from './types.ts'
import type { AluminumGrade, HardeningClass } from './types.ts'

const MPA = 1_000_000

/** 一条表值：厚度上限、f（抗拉/抗压/抗弯）、fv（抗剪）、f0.2（名义屈服）。 */
interface GradeRow {
  readonly maxThicknessMm: number
  readonly f: number
  readonly fv: number
  readonly f02: number
}

/**
 * 表 4.3.4 直接列出的牌号/状态。厚度分档按表 4.3.4 执行。
 * 6061-T4/T6 与 6063-T5/T6 在表 4.3.4 中为「所有厚度」；f0.2 取附录 A-2
 * （挤压管/型材）的标准值：6061 T4=110、T6=240；6063 T5=110、T6=180。
 */
const TABLE_4_3_4: Readonly<Record<string, readonly GradeRow[]>> = {
  '6061-T4': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 90, fv: 55, f02: 110 }],
  '6061-T6': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 200, fv: 115, f02: 240 }],
  '6063-T5': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 90, fv: 55, f02: 110 }],
  '6063-T6': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 150, fv: 85, f02: 180 }],
}

/**
 * 6082-T4/T6：表 4.3.4 未列，按 4.3.4 条条文说明由附录 A 表 A-2 导出：
 *   f0.2：6082-T4 = 110 MPa，T6 = 260 MPa；
 *   f = f0.2 / 1.2 取 5 的整数倍 → T4: 110/1.2 = 91.7 → 90；T6: 260/1.2 = 216.7 → 215；
 *   fv = f / √3 取 5 的整数倍 → T4: 90/√3 = 52.0 → 50；T6: 215/√3 = 124.1 → 125。
 * 若项目采用不同产品标准，应在材料库中改牌号/状态或等待后续版本支持自定义
 * 附录 A 材料，本插件不按材料名猜。
 */
const DERIVED_6082: Readonly<Record<string, readonly GradeRow[]>> = {
  '6082-T4': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 90, fv: 50, f02: 110 }],
  '6082-T6': [{ maxThicknessMm: Number.POSITIVE_INFINITY, f: 215, fv: 125, f02: 260 }],
}

const ROWS: Readonly<Record<AluminumGrade, readonly GradeRow[]>> = {
  ...(TABLE_4_3_4 as Record<AluminumGrade, readonly GradeRow[]>),
  ...(DERIVED_6082 as Record<AluminumGrade, readonly GradeRow[]>),
}

/** 表值出处（写进结果 inputs 与报告）。 */
export const ALUMINUM_STRENGTH_SOURCE =
  'GB 50429-2007 表 4.3.4（6061/6063）；6082 按 4.3.4 条文说明由附录 A 表 A-2 导出'

/** 弹性模量（Pa）：GB 50429-2007 表 4.3.7，E = 70000 N/mm²。 */
export const ALUMINUM_ELASTIC_MODULUS = 7.0e10

/** 剪变模量（Pa）：表 4.3.7，G = 27000 N/mm²。 */
export const ALUMINUM_SHEAR_MODULUS = 2.7e10

/** 泊松比：表 4.3.7，ν = 0.3。 */
export const ALUMINUM_POISSON_RATIO = 0.3

/** 线膨胀系数（1/℃）：表 4.3.7，α = 23×10⁻⁶。 */
export const ALUMINUM_THERMAL_EXPANSION = 23e-6

/** 质量密度（kg/m³）：表 4.3.7，ρ = 2700。 */
export const ALUMINUM_DENSITY = 2700

/** 一条查表结果。 */
export interface AluminumStrength {
  readonly grade: AluminumGrade
  /** 抗拉、抗压和抗弯强度设计值 f（Pa）。 */
  readonly f: number
  /** 抗剪强度设计值 fv（Pa）。 */
  readonly fv: number
  /** 名义屈服强度 f0.2（Pa）。 */
  readonly f02: number
  readonly thicknessRange: readonly [number, number]
  readonly thicknessMm: number
  /** 硬化类别：T6 弱硬化，其余强硬化。 */
  readonly hardening: HardeningClass
  readonly source: string
}

/**
 * 查表。
 *
 * @returns 未知牌号、状态或厚度超出表范围时 `undefined`（不猜近似档位）。
 */
export function aluminumStrength(
  grade: AluminumGrade,
  thicknessMm: number,
): AluminumStrength | undefined {
  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) return undefined
  const rows = ROWS[grade]
  if (rows === undefined) return undefined
  let lower = 0
  for (const row of rows) {
    if (thicknessMm <= row.maxThicknessMm) {
      return {
        grade,
        f: row.f * MPA,
        fv: row.fv * MPA,
        f02: row.f02 * MPA,
        thicknessRange: [lower, row.maxThicknessMm],
        thicknessMm,
        hardening: hardeningOf(grade),
        source: ALUMINUM_STRENGTH_SOURCE,
      }
    }
    lower = row.maxThicknessMm
  }
  return undefined
}

/** 硬化类别：状态为 T6 → 弱硬化；其余 → 强硬化（GB 50429-2007 2.1.8/2.1.9）。 */
export function hardeningOf(grade: AluminumGrade): HardeningClass {
  return grade.endsWith('-T6') ? 'weak' : 'strong'
}

/** 表里收录的牌号/状态（供界面下拉与错误消息）。 */
export function listAluminumGrades(): readonly AluminumGrade[] {
  return Object.keys(ROWS) as AluminumGrade[]
}

/**
 * 将材料 `grade` 字段规范化为受支持的牌号/状态。
 *
 * 接受 `6061-T6`、`6061T6`、`6061 T6`（大小写不敏感）；不解析附带质量等级
 * 或产品标准后缀。无法识别返回 `undefined`。
 */
export function normalizeAluminumGrade(raw: string): AluminumGrade | undefined {
  const compact = raw.trim().toUpperCase().replace(/\s+/g, '')
  const match = /^(\d{4}[A-Z]?)-?(T\d+)$/.exec(compact)
  if (match === null) return undefined
  const candidate = `${match[1]}-${match[2]}`
  return (ALUMINUM_GRADES as readonly string[]).includes(candidate)
    ? (candidate as AluminumGrade)
    : undefined
}

/** 厚度档展示。 */
export function formatThicknessRange(range: readonly [number, number]): string {
  if (!Number.isFinite(range[1])) return '所有厚度'
  return range[0] === 0 ? `≤${range[1]} mm` : `>${range[0]}–${range[1]} mm`
}
