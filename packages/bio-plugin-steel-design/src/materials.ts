/**
 * 钢材强度设计值表 —— **GB 50017-2017 表 4.4.1**（含 2019-07 勘误）。
 *
 * 数值来源与 `bio-plugin-norm-cn/src/strengths.ts` 同表；本插件**不 import**
 * 那个包：规范验算插件可以禁用，钢结构设计插件必须自带一份可独立核对的数据
 * （任务书要求插件独立）。表值以 N/mm² 录入，读取时乘 1e6 转 Pa。
 *
 * 厚度分档（表 4.4.1）：
 *  - Q235：≤16 / >16–40 / >40–100；
 *  - Q355/Q390/Q420：≤16 / >16–40 / >40–63 / >63–100。
 *
 * 首版只收录 Q235/Q355/Q390/Q420（任务书范围）；Q345 旧牌号按**不猜**处理：
 * 它不在首版列表里，调用方会得到「牌号未知」的显式拒绝。旧图纸需要 Q345 时
 * 请把材料改名为 Q355（GB/T 1591-2018 已以 Q355 取代 Q345；强度差 10 MPa
 * 的 `fy` 不能靠近似匹配猜）。
 */

import type { SteelGrade } from './types.ts'

const MPA = 1_000_000

/** 一行钢表：上限厚度（mm）+ fy / f / fv（N/mm²）。分档左开右闭。 */
interface SteelRow {
  readonly maxThicknessMm: number
  readonly fy: number
  readonly f: number
  readonly fv: number
}

const ROWS: Readonly<Record<SteelGrade, readonly SteelRow[]>> = {
  Q235: [
    { maxThicknessMm: 16, fy: 235, f: 215, fv: 125 },
    { maxThicknessMm: 40, fy: 225, f: 205, fv: 120 },
    { maxThicknessMm: 100, fy: 215, f: 200, fv: 115 },
  ],
  Q355: [
    { maxThicknessMm: 16, fy: 355, f: 305, fv: 175 },
    { maxThicknessMm: 40, fy: 345, f: 295, fv: 170 },
    { maxThicknessMm: 63, fy: 335, f: 290, fv: 165 },
    { maxThicknessMm: 100, fy: 315, f: 270, fv: 155 },
  ],
  Q390: [
    { maxThicknessMm: 16, fy: 390, f: 345, fv: 200 },
    { maxThicknessMm: 40, fy: 370, f: 330, fv: 190 },
    { maxThicknessMm: 63, fy: 350, f: 310, fv: 180 },
    { maxThicknessMm: 100, fy: 330, f: 295, fv: 170 },
  ],
  Q420: [
    { maxThicknessMm: 16, fy: 420, f: 375, fv: 215 },
    { maxThicknessMm: 40, fy: 400, f: 355, fv: 205 },
    { maxThicknessMm: 63, fy: 380, f: 320, fv: 185 },
    { maxThicknessMm: 100, fy: 360, f: 305, fv: 175 },
  ],
}

/** 表 4.4.1 的出处（写进结果 inputs 与报告）。 */
export const STEEL_STRENGTH_SOURCE =
  'GB 50017-2017 表 4.4.1（2019-07 勘误：Q345→Q355，fy 相应 +10 MPa；f/fv 不变）'

/** 钢材弹性模量（Pa）：GB 50017-2017 表 4.4.2，E = 206000 N/mm²。 */
export const STEEL_ELASTIC_MODULUS = 2.06e11

/** 钢材泊松比：表 4.4.2，ν = 0.3。 */
export const STEEL_POISSON_RATIO = 0.3

/** 一条强度结果。 */
export interface SteelStrength {
  readonly grade: SteelGrade
  /** 屈服强度 fy（Pa）。 */
  readonly fy: number
  /** 抗拉/抗压/抗弯强度设计值 f（Pa）。 */
  readonly f: number
  /** 抗剪强度设计值 fv（Pa）。 */
  readonly fv: number
  /** 适用的厚度区间（mm，左开右闭，首档下界 0）。 */
  readonly thicknessRange: readonly [number, number]
  /** 规范表里实际采用的厚度（mm）。 */
  readonly thicknessMm: number
}

/**
 * 查表 4.4.1。
 *
 * @returns 牌号未知或厚度超出表范围时 `undefined`——**不猜**近似档位。
 */
export function steelStrength(grade: SteelGrade, thicknessMm: number): SteelStrength | undefined {
  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0 || thicknessMm > 100) return undefined
  const rows = ROWS[grade]
  let lower = 0
  for (const row of rows) {
    if (thicknessMm <= row.maxThicknessMm) {
      return {
        grade,
        fy: row.fy * MPA,
        f: row.f * MPA,
        fv: row.fv * MPA,
        thicknessRange: [lower, row.maxThicknessMm],
        thicknessMm,
      }
    }
    lower = row.maxThicknessMm
  }
  return undefined
}

/** 表里收录的牌号（供界面下拉与错误消息列可用值）。 */
export function listSteelGrades(): readonly SteelGrade[] {
  return Object.keys(ROWS) as SteelGrade[]
}

/**
 * 钢号修正系数 εk = √(235/fy)，其中 fy 用**表 4.4.1 的屈服强度**（N/mm²）。
 *
 * 表 3.5.1 注 1 的口径是「235 与钢材牌号中屈服点数值的比值」，因此对
 * Q355 的 >16–40 档取 εk = √(235/345)，不是固定 √(235/355)。
 * 这与「按牌号名算」只差 1–2%，但宽厚比限值会直接乘它，必须按实际厚度档。
 */
export function epsilonK(fyPa: number): number {
  if (!Number.isFinite(fyPa) || fyPa <= 0) {
    throw new Error(`钢号修正系数 εk 需要正的 fy（Pa），实际 ${String(fyPa)}`)
  }
  return Math.sqrt((235 * MPA) / fyPa)
}

/** 厚度档的展示文本。 */
export function formatThicknessRange(range: readonly [number, number]): string {
  return `>${range[0]}–${range[1]} mm`
}
