/**
 * 混凝土/普通钢筋材料强度与截面计算系数 —— **规范对材料的解读**。
 *
 * 文档层的 `MaterialDef` 只有 `E/nu/density/alphaT`：同一个 C30 在 GB 与 EN
 * 下强度不同，钢筋 `fy` 还随牌号变化，把强度钉进材料定义等于把规范钉进数据。
 * 本文件是插件里唯一提供 `fc/ft/fy/fyv` 的地方；公式模块与判据都从这里取数。
 *
 * ## 数值来源（改数之前必须核对原表）
 *
 *  - 混凝土：GB 50010-2010（2015 年版）**表 4.1.4-1**（轴心抗压强度设计值
 *    `fc`）与**表 4.1.4-2**（轴心抗拉强度设计值 `ft`），C20–C60；材料分项
 *    系数 γc = 1.40 已含在表值里，这里不再除。
 *  - 普通钢筋：GB 50010-2010 **表 4.2.3-1**（抗拉/抗压强度设计值 `fy`）与
 *    **表 4.2.5**（弹性模量 `Es`）：HPB300 fy=270 MPa、Es=2.10×10^5 MPa；
 *    HRB400 fy=360 MPa、Es=2.00×10^5 MPa；HRB500 fy=435 MPa、
 *    Es=2.00×10^5 MPa。
 *  - 系数 `α1` / `β1`：GB 50010-2010 **6.2.6**；`βc`：**6.3.1**；
 *    `εcu`：**6.2.1-5**；`ξb`：**6.2.7-1**。
 *
 * ## 单位
 *
 * 全部 SI（Pa、m）。规范表以 N/mm² 给出，本文件只在表里写 N/mm²、读取时
 * 乘 1e6；文档层禁止混入工程单位（一处 mm 会让全模型的量级差 1000 倍且不报错）。
 *
 * ## 查不到就 `undefined`，不猜
 *
 * 等级/牌号不在表里一律返回 `undefined`，由调用方给出可操作的 `skipped`
 * 原因。`Q345` 与 `Q355` 差 10 MPa 是真实差异，猜错会让配筋偏大或偏小，
 * 而结果看起来完全正常；混凝土 `C65` 不在表内也不向 C60 靠。
 */

import { CONCRETE_GRADES, REBAR_GRADES } from './types.ts'
import type { ConcreteGrade, RebarGrade } from './types.ts'

const MPA = 1_000_000

/** 混凝土强度设计值的一行。 */
export interface ConcreteStrength {
  readonly grade: ConcreteGrade
  /** 轴心抗压强度设计值 `fc`（Pa），已含 γc = 1.40。 */
  readonly fc: number
  /** 轴心抗拉强度设计值 `ft`（Pa），已含 γc = 1.40。 */
  readonly ft: number
  /** 立方体抗压强度标准值 `fcu,k`（MPa）；用于 α1/β1/βc/εcu 插值。 */
  readonly fcuK: number
}

/** 普通钢筋强度设计值的一行。 */
export interface RebarStrength {
  readonly grade: RebarGrade
  /** 抗拉/抗压强度设计值 `fy`（Pa）。 */
  readonly fy: number
  /** 屈服强度标准值 `fyk`（MPa）；用于 GB/T 50011 表 6.3.7-1 注 2 的调整。 */
  readonly fyk: number
  /** 弹性模量 `Es`（Pa）。 */
  readonly Es: number
}

/** 混凝土表出处（写进计算书与判据 inputs）。 */
export const CONCRETE_STRENGTH_SOURCE = 'GB 50010-2010 表 4.1.4-1（fc）/ 表 4.1.4-2（ft）'

/** 钢筋表出处。 */
export const REBAR_STRENGTH_SOURCE = 'GB 50010-2010 表 4.2.3-1（fy）/ 表 4.2.5（Es）'

/** 混凝土表（N/mm²，按等级升序）。 */
const CONCRETE_ROWS: readonly { readonly grade: ConcreteGrade; readonly fc: number; readonly ft: number; readonly fcuK: number }[] = [
  { grade: 'C20', fc: 9.6, ft: 1.10, fcuK: 20 },
  { grade: 'C25', fc: 11.9, ft: 1.27, fcuK: 25 },
  { grade: 'C30', fc: 14.3, ft: 1.43, fcuK: 30 },
  { grade: 'C35', fc: 16.7, ft: 1.57, fcuK: 35 },
  { grade: 'C40', fc: 19.1, ft: 1.71, fcuK: 40 },
  { grade: 'C45', fc: 21.1, ft: 1.80, fcuK: 45 },
  { grade: 'C50', fc: 23.1, ft: 1.89, fcuK: 50 },
  { grade: 'C55', fc: 25.3, ft: 1.96, fcuK: 55 },
  { grade: 'C60', fc: 27.5, ft: 2.04, fcuK: 60 },
]

const CONCRETE_BY_GRADE: ReadonlyMap<string, ConcreteStrength> = new Map(
  CONCRETE_ROWS.map((row) => [
    row.grade,
    { grade: row.grade, fc: row.fc * MPA, ft: row.ft * MPA, fcuK: row.fcuK },
  ]),
)

/** 钢筋表（N/mm²；HPB300 的 Es 为 2.10e5，其余 2.00e5）。 */
const REBAR_ROWS: readonly { readonly grade: RebarGrade; readonly fy: number; readonly fyk: number; readonly Es: number }[] = [
  { grade: 'HPB300', fy: 270, fyk: 300, Es: 210_000 },
  { grade: 'HRB400', fy: 360, fyk: 400, Es: 200_000 },
  { grade: 'HRB500', fy: 435, fyk: 500, Es: 200_000 },
]

const REBAR_BY_GRADE: ReadonlyMap<string, RebarStrength> = new Map(
  REBAR_ROWS.map((row) => [
    row.grade,
    { grade: row.grade, fy: row.fy * MPA, fyk: row.fyk, Es: row.Es * MPA },
  ]),
)

/** 把用户写的混凝土等级规范化（大小写/空格不敏感）；不在表内返回 undefined。 */
export function normalizeConcreteGrade(raw: string): ConcreteGrade | undefined {
  const text = raw.trim().toUpperCase().replace(/\s+/g, '')
  return (CONCRETE_GRADES as readonly string[]).includes(text) ? (text as ConcreteGrade) : undefined
}

/**
 * 把用户写的钢筋牌号规范化。
 *
 * 接受 `HRB400` / `hrb400` / `HRB400E`（抗震钢筋后缀 E 不影响强度设计值）；
 * 不认识的返回 undefined（不猜）。`HRB335` 不在首版表内，显式拒绝。
 */
export function normalizeRebarGrade(raw: string): RebarGrade | undefined {
  const text = raw.trim().toUpperCase().replace(/\s+/g, '')
  const matched = /^(HPB|HRB|HRBF)(300|400|500)(E)?$/.exec(text)
  if (matched === null) return undefined
  const grade = `${matched[1] === 'HPB' ? 'HPB' : 'HRB'}${matched[2]}` as RebarGrade
  return (REBAR_GRADES as readonly string[]).includes(grade) ? grade : undefined
}

/** 查混凝土强度设计值；等级未知返回 undefined（不猜）。 */
export function concreteStrength(grade: string): ConcreteStrength | undefined {
  const normalized = normalizeConcreteGrade(grade)
  return normalized === undefined ? undefined : CONCRETE_BY_GRADE.get(normalized)
}

/** 查普通钢筋强度设计值；牌号未知返回 undefined（不猜）。 */
export function rebarStrength(grade: string): RebarStrength | undefined {
  const normalized = normalizeRebarGrade(grade)
  return normalized === undefined ? undefined : REBAR_BY_GRADE.get(normalized)
}

/** 列出全部混凝土等级（升序）。 */
export function listConcreteGrades(): readonly ConcreteGrade[] {
  return CONCRETE_GRADES
}

/** 列出全部钢筋牌号（升序）。 */
export function listRebarGrades(): readonly RebarGrade[] {
  return REBAR_GRADES
}

/**
 * `α1`：等效矩形应力图应力系数（GB 50010-2010 6.2.6）。
 *
 * C50 及以下 1.0，C80 0.94，其间线性内插（本插件只到 C60）。
 */
export function alpha1Of(fcuK: number): number {
  if (!Number.isFinite(fcuK)) return Number.NaN
  if (fcuK <= 50) return 1.0
  if (fcuK >= 80) return 0.94
  return 1.0 - ((fcuK - 50) / 30) * 0.06
}

/** `β1`：等效矩形应力图高度系数（GB 50010-2010 6.2.6）。 */
export function beta1Of(fcuK: number): number {
  if (!Number.isFinite(fcuK)) return Number.NaN
  if (fcuK <= 50) return 0.8
  if (fcuK >= 80) return 0.74
  return 0.8 - ((fcuK - 50) / 30) * 0.06
}

/**
 * `βc`：混凝土强度影响系数（GB 50010-2010 6.3.1）。
 *
 * C50 及以下 1.0，C80 0.8，其间线性内插。
 */
export function betaCOf(fcuK: number): number {
  if (!Number.isFinite(fcuK)) return Number.NaN
  if (fcuK <= 50) return 1.0
  if (fcuK >= 80) return 0.8
  return 1.0 - ((fcuK - 50) / 30) * 0.2
}

/**
 * `εcu`：非均匀受压时混凝土极限压应变（GB 50010-2010 6.2.1-5）。
 *
 * `εcu = 0.0033 − (fcu,k − 50)×10^−5`，大于 0.0033 时取 0.0033。
 * 首版只到 C60，因此 C20–C50 取 0.0033、C55 取 0.00325、C60 取 0.0032。
 */
export function epsilonCuOf(fcuK: number): number {
  if (!Number.isFinite(fcuK)) return Number.NaN
  const value = 0.0033 - Math.max(0, fcuK - 50) * 1e-5
  return Math.min(0.0033, Math.max(0.002, value))
}

/**
 * `ξb`：相对界限受压区高度（GB 50010-2010 6.2.7-1，有屈服点普通钢筋）。
 *
 * `ξb = β1 / (1 + fy/(Es·εcu))`。
 */
export function xiBOf(fy: number, Es: number, epsilonCu: number, beta1: number): number {
  if (![fy, Es, epsilonCu, beta1].every((value) => Number.isFinite(value))) return Number.NaN
  if (Es <= 0 || epsilonCu <= 0) return Number.NaN
  return beta1 / (1 + fy / (Es * epsilonCu))
}

/**
 * 混凝土保护层最小厚度（mm）的保守下限。
 *
 * GB 50010-2010 表 8.2.1 按环境类别与构件类型分档（一类环境梁柱 20mm、
 * 板墙 15mm；二 a 梁柱 25mm 等）。首版不采集环境类别，取**一类环境梁柱
 * 20mm** 作为下限；用户给更小保护层时判据失败并提示"环境类别需人工核对"。
 */
export const MIN_COVER_MM = 20
