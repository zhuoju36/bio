/**
 * 木材强度设计值表与使用条件调整 —— **GB 50005-2017 表 4.3.1-3、4.3.2、
 * 表 4.3.9-1、表 4.3.9-2**。
 *
 * 数值以 N/mm² 录入，读取时乘 1e6 转 Pa。表 4.3.1-3 的 `TC17/TC15/TC13/TC11`
 * 分 A/B 两组（表 4.3.1-1 按树种分组）：
 *
 * | 强度等级 | 组别 | fm | fc | ft | fv | E |
 * |---|---|---|---|---|---|---|
 * | TC17 | A / B | 17 / 17 | 16 / 15 | 10 / 9.5 | 1.7 / 1.6 | 10000 / 10000 |
 * | TC15 | A / B | 15 / 15 | 13 / 12 | 9.0 / 9.0 | 1.6 / 1.5 | 10000 / 10000 |
 * | TC13 | A / B | 13 / 13 | 12 / 10 | 8.5 / 8.0 | 1.5 / 1.4 | 10000 / 9000 |
 * | TC11 | A / B | 11 / 11 | 10 / 10 | 7.5 / 7.0 | 1.4 / 1.2 | 9000 / 9000 |
 *
 * 说明（必须进入报告/结果）：
 *  - 设计强度已按规范隐含了抗力分项系数；本插件不再另乘材料分项系数；
 *  - 材料 `design.ft0/fc0/fm/fv`（kPa）存在时，按字段覆盖表值；
 *  - 表 4.3.1-3 的 E 是弹性模量设计值；本插件分析用材料 `elastic.E`（等效
 *    各向同性，用户口径），挠度验算用同一 E 乘 4.3.2/4.3.9 的调整系数；
 *  - `TC13 B` 的 E=9000 N/mm² 与材料库默认（A 组 10000）不同；本插件不强行
 *    改写材料 E，若工程采用 B 组，请同时在材料里给对应的 E，报告中会列明。
 *
 * 本插件**不 import** `bio-plugin-norm-cn` 或 `bio-plugin-library-cn`：设计插件
 * 必须自带一份可独立核对的规范数据。
 */

import type { TimberGrade, TimberGroup, ServiceCondition, WorkingLife, MoistureCondition } from './types.ts'

const MPA = 1_000_000

/** 一行木材设计值：抗弯 fm、顺纹抗压 fc、顺纹抗拉 ft、顺纹抗剪 fv、弹性模量 E（N/mm²）。 */
interface TimberGradeRow {
  readonly grade: TimberGrade
  readonly group: TimberGroup
  readonly fm: number
  readonly fc: number
  readonly ft: number
  readonly fv: number
  readonly E: number
}

const ROWS: readonly TimberGradeRow[] = [
  { grade: 'TC17', group: 'A', fm: 17, fc: 16, ft: 10, fv: 1.7, E: 10000 },
  { grade: 'TC17', group: 'B', fm: 17, fc: 15, ft: 9.5, fv: 1.6, E: 10000 },
  { grade: 'TC15', group: 'A', fm: 15, fc: 13, ft: 9.0, fv: 1.6, E: 10000 },
  { grade: 'TC15', group: 'B', fm: 15, fc: 12, ft: 9.0, fv: 1.5, E: 10000 },
  { grade: 'TC13', group: 'A', fm: 13, fc: 12, ft: 8.5, fv: 1.5, E: 10000 },
  { grade: 'TC13', group: 'B', fm: 13, fc: 10, ft: 8.0, fv: 1.4, E: 9000 },
  { grade: 'TC11', group: 'A', fm: 11, fc: 10, ft: 7.5, fv: 1.4, E: 9000 },
  { grade: 'TC11', group: 'B', fm: 11, fc: 10, ft: 7.0, fv: 1.2, E: 9000 },
]

/** 表 4.3.1-3 的出处（写进结果 inputs 与报告）。 */
export const TIMBER_STRENGTH_SOURCE =
  'GB 50005-2017 表 4.3.1-3 方木、原木等木材的强度设计值和弹性模量（TC17/TC15/TC13/TC11，A/B 组）'

/** 一条基准强度结果。 */
export interface TimberStrength {
  readonly grade: TimberGrade
  readonly group: TimberGroup
  /** 顺纹抗拉强度设计值 ft（Pa）。 */
  readonly ft0: number
  /** 顺纹抗压及承压强度设计值 fc（Pa）。 */
  readonly fc0: number
  /** 抗弯强度设计值 fm（Pa）。 */
  readonly fm: number
  /** 顺纹抗剪强度设计值 fv（Pa）。 */
  readonly fv: number
  /** 表 4.3.1-3 的弹性模量设计值（Pa）。 */
  readonly E: number
}

/** 查表 4.3.1-3；未知等级/组别返回 undefined（不猜）。 */
export function timberStrength(grade: TimberGrade, group: TimberGroup): TimberStrength | undefined {
  const row = ROWS.find((candidate) => candidate.grade === grade && candidate.group === group)
  if (row === undefined) return undefined
  return {
    grade: row.grade,
    group: row.group,
    ft0: row.ft * MPA,
    fc0: row.fc * MPA,
    fm: row.fm * MPA,
    fv: row.fv * MPA,
    E: row.E * MPA,
  }
}

/** 表 4.3.1-3 里收录的强度等级（供界面下拉与错误消息列可用值）。 */
export function listTimberGrades(): readonly TimberGrade[] {
  return ['TC17', 'TC15', 'TC13', 'TC11']
}

/** 按强度等级匹配的树种组（A/B）。 */
export function listTimberGroups(): readonly TimberGroup[] {
  return ['A', 'B']
}

/** 表 4.3.1-3 的弹性模量设计值（Pa）；材料缺 E 时的缺省依据。 */
export function timberTableElasticModulus(grade: TimberGrade, group: TimberGroup): number | undefined {
  return timberStrength(grade, group)?.E
}

/**
 * 木材强度等级规范化：接受 `TC17` / `tc17` / `TC17B`（组别后缀只用来方便
 * 粘贴，不改变本插件的组别来源——组别以首选项/覆盖项为准）。
 * 不认识的返回 undefined（不猜）。
 */
export function normalizeTimberGrade(raw: string): TimberGrade | undefined {
  const text = raw.trim().toUpperCase().replace(/\s+/g, '')
  const matched = /^TC(17|15|13|11)[AB]?$/.exec(text)
  if (matched === null) return undefined
  const grade = `TC${matched[1]}` as TimberGrade
  return (listTimberGrades() as readonly string[]).includes(grade) ? grade : undefined
}

/** 使用地点的调整系数（表 4.3.9-1）。 */
export interface AdjustmentFactor {
  readonly strength: number
  readonly modulus: number
  readonly label: string
}

const SERVICE_FACTORS: Readonly<Record<ServiceCondition, AdjustmentFactor>> = {
  indoor: { strength: 1, modulus: 1, label: '正常室内条件（基准，系数 1.0/1.0）' },
  outdoor: { strength: 0.9, modulus: 0.85, label: '露天环境（0.9/0.85）' },
  'high-temperature': {
    strength: 0.8,
    modulus: 0.8,
    label: '长期生产性高温环境、木材表面温度 40–50℃（0.8/0.8）',
  },
  'permanent-load': {
    strength: 0.8,
    modulus: 0.8,
    label: '按恒荷载验算时（0.8/0.8；4.1.6 荷载持续作用时间要求）',
  },
  'timber-structure': { strength: 0.9, modulus: 1.0, label: '用于木构筑物时（0.9/1.0）' },
  'construction-short-term': {
    strength: 1.2,
    modulus: 1.0,
    label: '施工和维修时的短暂情况（1.2/1.0）',
  },
}

/** 表 4.3.9-1 的调整系数（强度/弹性模量）。 */
export function serviceConditionFactors(condition: ServiceCondition): AdjustmentFactor {
  return SERVICE_FACTORS[condition]
}

const LIFE_FACTORS: Readonly<Record<WorkingLife, AdjustmentFactor>> = {
  '5': { strength: 1.1, modulus: 1.1, label: '设计使用年限 5 年（1.10/1.10）' },
  '25': { strength: 1.05, modulus: 1.05, label: '设计使用年限 25 年（1.05/1.05）' },
  '50': { strength: 1.0, modulus: 1.0, label: '设计使用年限 50 年（1.00/1.00）' },
  '100': { strength: 0.9, modulus: 0.9, label: '设计使用年限 100 年及以上（0.90/0.90）' },
}

/** 表 4.3.9-2 的调整系数（按设计使用年限）。 */
export function workingLifeFactors(life: WorkingLife): AdjustmentFactor {
  return LIFE_FACTORS[life]
}

/** 4.3.2-3 湿材（含水率 >25%）对弹性模量的折减系数。 */
export function moistureModulusFactor(moisture: MoistureCondition): number {
  return moisture === 'wet' ? 0.9 : 1
}

/** 4.3.2-2 矩形截面短边 ≥150 mm 时强度设计值可提高 10% 的门槛（m）。 */
export const SHORT_SIDE_SIZE_ADJUSTMENT_MM = 150

/** 4.3.2-2 的强度提高系数。 */
export const SHORT_SIDE_STRENGTH_FACTOR = 1.1

/**
 * 计算强度/弹性模量调整系数（4.3.2 + 4.3.9-1 + 4.3.9-2）。
 *
 * @param options.shortSideM 矩形短边（m）；用于 4.3.2-2 的 150mm 门槛
 * @param options.applySizeAdjustment 是否采用 4.3.2-2 的 10% 可选项
 * @param options.serviceCondition 表 4.3.9-1 使用条件
 * @param options.workingLife 表 4.3.9-2 设计使用年限
 * @param options.moisture 4.3.2-3 含水率条件
 */
export function timberAdjustmentFactors(options: {
  readonly shortSideM: number
  readonly applySizeAdjustment: boolean
  readonly serviceCondition: ServiceCondition
  readonly workingLife: WorkingLife
  readonly moisture: MoistureCondition
}): {
  readonly sizeFactor: number
  readonly serviceStrengthFactor: number
  readonly serviceModulusFactor: number
  readonly lifeStrengthFactor: number
  readonly lifeModulusFactor: number
  readonly moistureModulusFactor: number
  readonly strengthFactor: number
  readonly modulusFactor: number
  readonly details: readonly string[]
} {
  const sizeFactor =
    options.applySizeAdjustment && options.shortSideM * 1000 >= SHORT_SIDE_SIZE_ADJUSTMENT_MM
      ? SHORT_SIDE_STRENGTH_FACTOR
      : 1
  const service = serviceConditionFactors(options.serviceCondition)
  const life = workingLifeFactors(options.workingLife)
  const moisture = moistureModulusFactor(options.moisture)
  const strengthFactor = sizeFactor * service.strength * life.strength
  const modulusFactor = service.modulus * life.modulus * moisture
  const details = [
    `表 4.3.1-3 基准设计值`,
    sizeFactor === 1
      ? options.applySizeAdjustment
        ? `4.3.2-2 短边 ${(options.shortSideM * 1000).toFixed(0)} mm < 150 mm：不提高强度`
        : '4.3.2-2 尺寸调整：首选项关闭（不提高强度）'
      : `4.3.2-2 短边 ${(options.shortSideM * 1000).toFixed(0)} mm ≥ 150 mm：强度 ×${sizeFactor.toFixed(2)}`,
    `表 4.3.9-1 ${service.label}：强度 ×${service.strength.toFixed(2)}、E ×${service.modulus.toFixed(2)}`,
    `表 4.3.9-2 ${life.label}：强度 ×${life.strength.toFixed(2)}、E ×${life.modulus.toFixed(2)}`,
    `4.3.2-3 含水率：${options.moisture === 'wet' ? '湿材（含水率 >25%），E ×0.90；未按落叶松折减 fm（树种未知）' : '气干材，不折减 E'}`,
  ]
  return {
    sizeFactor,
    serviceStrengthFactor: service.strength,
    serviceModulusFactor: service.modulus,
    lifeStrengthFactor: life.strength,
    lifeModulusFactor: life.modulus,
    moistureModulusFactor: moisture,
    strengthFactor,
    modulusFactor,
    details,
  }
}

/** 规范对强度调整的条文出处（报告用）。 */
export const TIMBER_ADJUSTMENT_SOURCE =
  'GB 50005-2017 4.3.2（尺寸/含水率）、4.3.9-1（使用条件）、4.3.9-2（设计使用年限）、4.1.6（荷载持续作用时间）'
