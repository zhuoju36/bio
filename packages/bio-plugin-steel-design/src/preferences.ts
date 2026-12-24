/**
 * 首选项的默认值与**畸形输入校验**。
 *
 * 契约（AGENTS §3）：`validate*` 面对缺字段、`null`、`NaN`、未知枚举时
 * 必须**报问题并继续**，不能抛 TypeError——用户打开一个坏 sidecar 时
 * 需要看到「哪一格坏了」，而不是一个崩掉的界面。
 *
 * 默认值的依据（必须可解释，不能是「常见值」）：
 *
 *  - `Kx = Ky = 1.0`：两端铰接、无侧移的基准长度系数；
 *  - `Lx/Ly/Lz = null`：取构件几何长度（SAP2000 里 L 留空即几何长度）；
 *  - `defaultCb = 1.0`：均匀弯曲假定；有端弯矩时用户可在覆盖项里给 Cb；
 *  - `βmx/βmy/βtx = null`：按 GB 50017-2017 式 8.2.1-5 / 8.2.1-12
 *    由端弯矩自动计算；
 *  - `sectionClass = 'auto'`：按表 3.5.1 的宽厚比自动判定；
 *  - `stabilityCurveX/Y = 'auto'`：按截面形式给**保守**默认
 *    （H 强轴 b、弱轴 c；箱形 b；圆管 a），因为首版不知道构件是热轧还是焊接；
 *  - `seismicGrade = '非抗震'`：默认不做抗震构造限值（GB 50011 8.3.2 / JGJ 99 7.4.1）；
    用户明确选了抗震等级才套构造限值——默认给「四级」会让非抗震算例意外超限；
  - `dcLimit = 1.0`：规范承载力极限；用户可比规范更严（0.5–1.0），不能更松；
 *  - `considerSeismic = true`：有地震组合时按 GB 55002 表 4.0.7 折减；
 *  - `highRise = false`：非高层默认不追加 JGJ 99 的构造限值。
 */

import {
  DESIGN_SECTION_SHAPES,
  MEMBER_ROLES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  SECTION_CLASSES,
  STABILITY_CURVES,
  STEEL_CODE_VERSION,
  STEEL_GRADES,
  STRUCTURAL_SYSTEMS,
} from './types.ts'
import type {
  DesignFieldSource,
  DesignFields,
  DesignGroup,
  MemberOverrides,
  MemberRoleChoice,
  ResolvedField,
  ResolvedMemberDesign,
  SeismicCategory,
  SeismicGrade,
  SectionClass,
  StabilityCurve,
  SteelGrade,
  SteelPreferences,
  SteelSectionSpec,
  StructuralSystem,
} from './types.ts'

/** 默认首选项。每次返回新对象，调用方可以安全修改副本。 */
export function defaultPreferences(): SteelPreferences {
  return {
    codeVersion: STEEL_CODE_VERSION,
    structuralSystem: '框架',
    seismicCategory: '丙类',
    seismicGrade: '非抗震',
    defaultKx: 1,
    defaultKy: 1,
    defaultKz: 1,
    defaultLx: null,
    defaultLy: null,
    defaultLz: null,
    defaultCb: 1,
    defaultBetaMx: null,
    defaultBetaMy: null,
    defaultBetaT: null,
    sectionClass: 'auto',
    stabilityCurveX: 'auto',
    stabilityCurveY: 'auto',
    dcLimit: 1,
    considerSeismic: true,
    highRise: false,
  }
}

/** 校验结果：可用值 + 问题清单（永远返回，不抛）。 */
export interface ValidationResult<T> {
  readonly value: T
  readonly issues: readonly string[]
  /** 是否对原值做了修复（缺字段/非法值被默认值替代）。 */
  readonly repaired: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readFiniteNumber(
  raw: Record<string, unknown>,
  key: string,
  fallback: number,
  issues: string[],
  label: string,
  options: { readonly min?: number; readonly max?: number } = {},
): number {
  const value = raw[key]
  if (value === undefined) {
    issues.push(`${label}.${key} 缺省，已用默认值 ${fallback}`)
    return fallback
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(`${label}.${key} 不是有限数值（${describe(value)}），已用默认值 ${fallback}`)
    return fallback
  }
  if (options.min !== undefined && value < options.min) {
    issues.push(`${label}.${key} = ${value} 小于下限 ${options.min}，已用默认值 ${fallback}`)
    return fallback
  }
  if (options.max !== undefined && value > options.max) {
    issues.push(`${label}.${key} = ${value} 大于上限 ${options.max}，已用默认值 ${fallback}`)
    return fallback
  }
  return value
}

function readNullableNumber(
  raw: Record<string, unknown>,
  key: string,
  fallback: number | null,
  issues: string[],
  label: string,
): number | null {
  const value = raw[key]
  if (value === undefined) {
    issues.push(`${label}.${key} 缺省，已用默认值 ${fallback === null ? '自动' : fallback}`)
    return fallback
  }
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    issues.push(
      `${label}.${key} 必须是正有限数或 null（自动），实际 ${describe(value)}；已用默认值 ` +
        `${fallback === null ? '自动' : fallback}`,
    )
    return fallback
  }
  return value
}

function readEnum<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T,
  issues: string[],
  label: string,
): T {
  const value = raw[key]
  if (value === undefined) {
    issues.push(`${label}.${key} 缺省，已用默认值 ${fallback}`)
    return fallback
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    issues.push(
      `${label}.${key} 不是已知取值（${describe(value)}；可用 ${allowed.join(' / ')}），` +
        `已用默认值 ${fallback}`,
    )
    return fallback
  }
  return value as T
}

function readBoolean(
  raw: Record<string, unknown>,
  key: string,
  fallback: boolean,
  issues: string[],
  label: string,
): boolean {
  const value = raw[key]
  if (value === undefined) {
    issues.push(`${label}.${key} 缺省，已用默认值 ${String(fallback)}`)
    return fallback
  }
  if (typeof value !== 'boolean') {
    issues.push(`${label}.${key} 不是布尔值（${describe(value)}），已用默认值 ${String(fallback)}`)
    return fallback
  }
  return value
}

/** 一个值的可读描述（不 JSON.stringify 循环引用，也不把 `undefined` 印成空）。 */
export function describe(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : `非有限数 ${String(value)}`
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `数组(${value.length})`
  if (typeof value === 'object') return '对象'
  return String(value)
}

/** 校验首选项；坏的字段逐个回退到默认值并记录问题。 */
export function validatePreferences(value: unknown): ValidationResult<SteelPreferences> {
  const defaults = defaultPreferences()
  if (!isRecord(value)) {
    return {
      value: defaults,
      issues: [`首选项不是对象（${describe(value)}），已全部采用默认值`],
      repaired: true,
    }
  }
  const issues: string[] = []
  const structuralSystem = readEnum<StructuralSystem>(
    value,
    'structuralSystem',
    STRUCTURAL_SYSTEMS,
    defaults.structuralSystem,
    issues,
    '首选项',
  )
  const seismicCategory = readEnum<SeismicCategory>(
    value,
    'seismicCategory',
    SEISMIC_CATEGORIES,
    defaults.seismicCategory,
    issues,
    '首选项',
  )
  const seismicGrade = readEnum<SeismicGrade>(
    value,
    'seismicGrade',
    SEISMIC_GRADES,
    defaults.seismicGrade,
    issues,
    '首选项',
  )
  const sectionClass = readEnum<SectionClass | 'auto'>(
    value,
    'sectionClass',
    [...SECTION_CLASSES, 'auto'] as const,
    defaults.sectionClass,
    issues,
    '首选项',
  )
  const stabilityCurveX = readEnum<StabilityCurve | 'auto'>(
    value,
    'stabilityCurveX',
    [...STABILITY_CURVES, 'auto'] as const,
    defaults.stabilityCurveX,
    issues,
    '首选项',
  )
  const stabilityCurveY = readEnum<StabilityCurve | 'auto'>(
    value,
    'stabilityCurveY',
    [...STABILITY_CURVES, 'auto'] as const,
    defaults.stabilityCurveY,
    issues,
    '首选项',
  )
  const codeVersion =
    value['codeVersion'] === undefined
      ? (issues.push('首选项.codeVersion 缺省，已固定为 GB 50017-2017'), STEEL_CODE_VERSION)
      : value['codeVersion'] === STEEL_CODE_VERSION
        ? STEEL_CODE_VERSION
        : (issues.push(
            `首选项.codeVersion = ${describe(value['codeVersion'])} 不是本插件实现的 ` +
              'GB 50017-2017，已固定为该版本',
          ),
          STEEL_CODE_VERSION)
  const considerSeismic = readBoolean(value, 'considerSeismic', defaults.considerSeismic, issues, '首选项')
  const highRise = readBoolean(value, 'highRise', defaults.highRise, issues, '首选项')
  return {
    value: {
      codeVersion,
      structuralSystem,
      seismicCategory,
      seismicGrade,
      defaultKx: readFiniteNumber(value, 'defaultKx', defaults.defaultKx, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultKy: readFiniteNumber(value, 'defaultKy', defaults.defaultKy, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultKz: readFiniteNumber(value, 'defaultKz', defaults.defaultKz, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultLx: readNullableNumber(value, 'defaultLx', defaults.defaultLx, issues, '首选项'),
      defaultLy: readNullableNumber(value, 'defaultLy', defaults.defaultLy, issues, '首选项'),
      defaultLz: readNullableNumber(value, 'defaultLz', defaults.defaultLz, issues, '首选项'),
      defaultCb: readFiniteNumber(value, 'defaultCb', defaults.defaultCb, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultBetaMx: readNullableNumber(value, 'defaultBetaMx', defaults.defaultBetaMx, issues, '首选项'),
      defaultBetaMy: readNullableNumber(value, 'defaultBetaMy', defaults.defaultBetaMy, issues, '首选项'),
      defaultBetaT: readNullableNumber(value, 'defaultBetaT', defaults.defaultBetaT, issues, '首选项'),
      sectionClass,
      stabilityCurveX,
      stabilityCurveY,
      dcLimit: readFiniteNumber(value, 'dcLimit', defaults.dcLimit, issues, '首选项', {
        min: 0.5,
        max: 1,
      }),
      considerSeismic,
      highRise,
    },
    issues,
    repaired: issues.length > 0,
  }
}

/* ───────────────────────── 设计组 / 覆盖项校验 ───────────────────────── */

function validateSectionSpec(value: unknown, label: string, issues: string[]): SteelSectionSpec | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) {
    issues.push(`${label} 不是对象（${describe(value)}），已忽略`)
    return null
  }
  const shape = value['shape']
  if (typeof shape !== 'string' || !(DESIGN_SECTION_SHAPES as readonly string[]).includes(shape)) {
    issues.push(
      `${label}.shape 不是已知形状（${describe(shape)}；可用 ${DESIGN_SECTION_SHAPES.join(' / ')}），已忽略`,
    )
    return null
  }
  const rawParams = value['params']
  if (!isRecord(rawParams)) {
    issues.push(`${label}.params 不是对象（${describe(rawParams)}），已忽略`)
    return null
  }
  const params: Record<string, number> = {}
  for (const [key, raw] of Object.entries(rawParams)) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      issues.push(`${label}.params.${key} 必须是正有限数（实际 ${describe(raw)}），已忽略该截面`)
      return null
    }
    params[key] = raw
  }
  return {
    shape: shape as SteelSectionSpec['shape'],
    params,
  }
}

/** 校验一组覆盖字段；非法字段被丢弃并记问题。 */
export function validateDesignFields(
  value: unknown,
  label: string,
  issues: string[],
): { readonly fields: DesignFields; readonly repaired: boolean } {
  if (value === null || value === undefined) return { fields: {}, repaired: false }
  if (!isRecord(value)) {
    issues.push(`${label} 不是对象（${describe(value)}），已忽略`)
    return { fields: {}, repaired: true }
  }
  const fields: { -readonly [K in keyof DesignFields]: DesignFields[K] } = {}
  let repaired = false
  const numberKeys = ['Kx', 'Ky', 'Kz', 'Cb'] as const
  for (const key of numberKeys) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      issues.push(`${label}.${key} 不是有限数值（${describe(raw)}），已忽略`)
      repaired = true
      continue
    }
    const min = key === 'Cb' ? 0.1 : 0.1
    const max = key === 'Cb' ? 10 : 10
    if (raw < min || raw > max) {
      issues.push(`${label}.${key} = ${raw} 越界（${min}–${max}），已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  const nullableKeys = ['Lx', 'Ly', 'Lz', 'Cm', 'betaMx', 'betaMy', 'betaT'] as const
  for (const key of nullableKeys) {
    const raw = value[key]
    if (raw === undefined) continue
    if (raw === null) {
      fields[key] = null
      continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      issues.push(`${label}.${key} 必须是正有限数或 null（自动），实际 ${describe(raw)}；已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  const enumKeys = [
    ['sectionClass', [...SECTION_CLASSES, 'auto']],
    ['stabilityCurveX', [...STABILITY_CURVES, 'auto']],
    ['stabilityCurveY', [...STABILITY_CURVES, 'auto']],
    ['seismicGrade', [...SEISMIC_GRADES]],
    ['memberRole', [...MEMBER_ROLES, 'auto']],
  ] as const
  for (const [key, allowed] of enumKeys) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || !(allowed as readonly string[]).includes(raw)) {
      issues.push(`${label}.${key} 不是已知取值（${describe(raw)}；可用 ${allowed.join(' / ')}），已忽略`)
      repaired = true
      continue
    }
    if (key === 'sectionClass') fields.sectionClass = raw as SectionClass | 'auto'
    else if (key === 'stabilityCurveX') fields.stabilityCurveX = raw as StabilityCurve | 'auto'
    else if (key === 'stabilityCurveY') fields.stabilityCurveY = raw as StabilityCurve | 'auto'
    else if (key === 'memberRole') fields.memberRole = raw as MemberRoleChoice
    else fields.seismicGrade = raw as SeismicGrade
  }
  if (Object.hasOwn(value, 'designSection')) {
    const section = validateSectionSpec(value['designSection'], `${label}.designSection`, issues)
    if (value['designSection'] === null) fields.designSection = null
    else if (section !== null) fields.designSection = section
    else repaired = true
  }
  if (Object.hasOwn(value, 'dcLimit')) {
    const raw = value['dcLimit']
    if (raw === null || raw === undefined) {
      // dcLimit 不允许 null（它没有「自动」语义）；显式 null 视为非法。
      issues.push(`${label}.dcLimit 不能为 null（它没有自动语义），已忽略`)
      repaired = true
    } else if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0.5 || raw > 1) {
      issues.push(`${label}.dcLimit = ${describe(raw)} 越界（0.5–1.0），已忽略`)
      repaired = true
    } else {
      fields.dcLimit = raw
    }
  }
  return { fields, repaired }
}

/** 校验一个设计组；id/名称非法时丢弃整组。 */
export function validateGroup(value: unknown, index: number, issues: string[]): DesignGroup | null {
  const label = `设计组[${index}]`
  if (!isRecord(value)) {
    issues.push(`${label} 不是对象（${describe(value)}），已忽略`)
    return null
  }
  const id = value['id']
  if (typeof id !== 'string' || id.trim() === '') {
    issues.push(`${label}.id 必须是非空字符串（实际 ${describe(id)}），已忽略整组`)
    return null
  }
  const name = value['name']
  if (typeof name !== 'string' || name.trim() === '') {
    issues.push(`${label}.name 必须是非空字符串（实际 ${describe(name)}），已忽略整组`)
    return null
  }
  const rawMembers = value['memberIds']
  if (!Array.isArray(rawMembers)) {
    issues.push(`${label}.memberIds 必须是数组（实际 ${describe(rawMembers)}），已忽略整组`)
    return null
  }
  const memberIds: number[] = []
  for (const raw of rawMembers) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
      issues.push(`${label}.memberIds 含非法构件 id ${describe(raw)}（必须是正整数），已忽略该 id`)
      continue
    }
    if (!memberIds.includes(raw)) memberIds.push(raw)
  }
  const rawOverrides = value['overrides']
  const overrides: Record<string, DesignFields> = {}
  if (rawOverrides !== undefined && rawOverrides !== null) {
    if (!isRecord(rawOverrides)) {
      issues.push(`${label}.overrides 不是对象（${describe(rawOverrides)}），按空覆盖处理`)
    } else {
      for (const [memberId, fields] of Object.entries(rawOverrides)) {
        if (!/^[1-9]\d*$/.test(memberId)) {
          issues.push(`${label}.overrides 的键 ${JSON.stringify(memberId)} 不是正整数构件 id，已忽略`)
          continue
        }
        const validated = validateDesignFields(fields, `${label}.overrides.${memberId}`, issues)
        overrides[memberId] = validated.fields
      }
    }
  }
  return { id, name, memberIds, overrides }
}

/** 校验构件覆盖项表。 */
export function validateMemberOverrides(value: unknown): ValidationResult<MemberOverrides> {
  if (value === null || value === undefined) return { value: {}, issues: [], repaired: false }
  if (!isRecord(value)) {
    return {
      value: {},
      issues: [`构件覆盖项不是对象（${describe(value)}），已按空覆盖处理`],
      repaired: true,
    }
  }
  const issues: string[] = []
  const overrides: Record<string, DesignFields> = {}
  for (const [memberId, fields] of Object.entries(value)) {
    if (!/^[1-9]\d*$/.test(memberId)) {
      issues.push(`构件覆盖项的键 ${JSON.stringify(memberId)} 不是正整数构件 id，已忽略`)
      continue
    }
    const validated = validateDesignFields(fields, `构件覆盖项.${memberId}`, issues)
    overrides[memberId] = validated.fields
  }
  return { value: overrides, issues, repaired: issues.length > 0 }
}

/* ───────────────────────────── 解析继承 ───────────────────────────── */

interface FieldDefinition {
  readonly field: string
  readonly label: string
  readonly defaultOf: (preferences: SteelPreferences) => unknown
  readonly fromFields: (fields: DesignFields) => unknown
}

const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { field: 'Kx', label: 'Kx（强轴计算长度系数）', defaultOf: (p) => p.defaultKx, fromFields: (f) => f.Kx },
  { field: 'Ky', label: 'Ky（弱轴计算长度系数）', defaultOf: (p) => p.defaultKy, fromFields: (f) => f.Ky },
  { field: 'Kz', label: 'Kz（扭转计算长度系数）', defaultOf: (p) => p.defaultKz, fromFields: (f) => f.Kz },
  { field: 'Lx', label: 'Lx（强轴计算长度 m）', defaultOf: (p) => p.defaultLx, fromFields: (f) => f.Lx },
  { field: 'Ly', label: 'Ly（弱轴计算长度 m）', defaultOf: (p) => p.defaultLy, fromFields: (f) => f.Ly },
  { field: 'Lz', label: 'Lz（扭转计算长度 m）', defaultOf: (p) => p.defaultLz, fromFields: (f) => f.Lz },
  { field: 'Cb', label: 'Cb（φb 等效弯矩系数）', defaultOf: (p) => p.defaultCb, fromFields: (f) => f.Cb },
  { field: 'Cm', label: 'Cm（βm 备用值）', defaultOf: () => null, fromFields: (f) => f.Cm },
  { field: 'betaMx', label: 'βmx', defaultOf: (p) => p.defaultBetaMx, fromFields: (f) => f.betaMx },
  { field: 'betaMy', label: 'βmy', defaultOf: (p) => p.defaultBetaMy, fromFields: (f) => f.betaMy },
  { field: 'betaT', label: 'βtx', defaultOf: (p) => p.defaultBetaT, fromFields: (f) => f.betaT },
  {
    field: 'sectionClass',
    label: '截面分类 S1–S5',
    defaultOf: (p) => p.sectionClass,
    fromFields: (f) => f.sectionClass,
  },
  {
    field: 'stabilityCurveX',
    label: '稳定曲线（强轴）',
    defaultOf: (p) => p.stabilityCurveX,
    fromFields: (f) => f.stabilityCurveX,
  },
  {
    field: 'stabilityCurveY',
    label: '稳定曲线（弱轴）',
    defaultOf: (p) => p.stabilityCurveY,
    fromFields: (f) => f.stabilityCurveY,
  },
  {
    field: 'designSection',
    label: '设计截面',
    defaultOf: () => null,
    fromFields: (f) => f.designSection,
  },
  {
    field: 'seismicGrade',
    label: '抗震等级',
    defaultOf: (p) => p.seismicGrade,
    fromFields: (f) => f.seismicGrade,
  },
  {
    field: 'memberRole',
    label: '受力角色（梁/柱/弦杆/支撑）',
    defaultOf: () => 'auto' satisfies MemberRoleChoice,
    fromFields: (f) => f.memberRole,
  },
  { field: 'dcLimit', label: 'D/C 限值', defaultOf: (p) => p.dcLimit, fromFields: (f) => f.dcLimit },
]

function valueAt(
  definition: FieldDefinition,
  preferences: SteelPreferences,
  group: DesignFields | undefined,
  override: DesignFields | undefined,
): { readonly defaultValue: unknown; readonly groupValue: unknown; readonly overrideValue: unknown } {
  const defaultValue = definition.defaultOf(preferences)
  const groupValue = group === undefined ? undefined : definition.fromFields(group)
  const overrideValue = override === undefined ? undefined : definition.fromFields(override)
  return { defaultValue, groupValue, overrideValue }
}

/**
 * 按「构件覆盖 > 设计组 > 首选项」逐字段解析一个构件的设计参数。
 *
 * 逐字段而不是整组替换：用户只改 Kx 时，其余字段仍应跟随首选项，
 * 否则一次覆盖会把 10 个默认值全部冻结（之后改首选项不再生效）。
 */
export function resolveMemberDesign(
  memberId: number,
  preferences: SteelPreferences,
  groups: readonly DesignGroup[],
  memberOverrides: MemberOverrides,
): ResolvedMemberDesign {
  const group = groups.find((candidate) => candidate.memberIds.includes(memberId))
  const groupFields = group?.overrides[String(memberId)] ?? {}
  const overrideFields = memberOverrides[String(memberId)] ?? {}
  const sources: Record<string, DesignFieldSource> = {}
  const fields: ResolvedField<unknown>[] = []
  const effective: Record<string, unknown> = {}
  for (const definition of FIELD_DEFINITIONS) {
    const { defaultValue, groupValue, overrideValue } = valueAt(
      definition,
      preferences,
      groupFields,
      overrideFields,
    )
    // 覆盖层的值若存在（键存在）就生效；null 是「显式恢复自动」，对数值字段
    // 表示 auto，对 sectionClass/curve 与 'auto' 等价。
    const hasOverride = Object.hasOwn(overrideFields, definition.field)
    const hasGroup = Object.hasOwn(groupFields, definition.field)
    const effectiveValue = hasOverride ? overrideValue : hasGroup ? groupValue : defaultValue
    const source: DesignFieldSource = hasOverride ? 'override' : hasGroup ? 'group' : 'preference'
    sources[definition.field] = source
    effective[definition.field] = effectiveValue
    fields.push({
      field: definition.field,
      label: definition.label,
      defaultValue,
      groupValue,
      overrideValue,
      effectiveValue,
      source,
    })
  }
  const lengthOf = (key: string): number | null =>
    typeof effective[key] === 'number' && Number.isFinite(effective[key] as number)
      ? (effective[key] as number)
      : null
  return {
    memberId,
    ...(group === undefined ? {} : { groupId: group.id, groupName: group.name }),
    Kx: effective['Kx'] as number,
    Ky: effective['Ky'] as number,
    Kz: effective['Kz'] as number,
    Lx: lengthOf('Lx') ?? 0,
    Ly: lengthOf('Ly') ?? 0,
    Lz: lengthOf('Lz') ?? 0,
    Cb: effective['Cb'] as number,
    Cm: (effective['Cm'] as number | null) ?? null,
    betaMx: (effective['betaMx'] as number | null) ?? null,
    betaMy: (effective['betaMy'] as number | null) ?? null,
    betaT: (effective['betaT'] as number | null) ?? null,
    sectionClass: effective['sectionClass'] as SectionClass | 'auto',
    stabilityCurveX: effective['stabilityCurveX'] as StabilityCurve | 'auto',
    stabilityCurveY: effective['stabilityCurveY'] as StabilityCurve | 'auto',
    designSection: (effective['designSection'] as SteelSectionSpec | null) ?? null,
    seismicGrade: effective['seismicGrade'] as SeismicGrade,
    dcLimit: effective['dcLimit'] as number,
    memberRole: (effective['memberRole'] as MemberRoleChoice | null) ?? 'auto',
    sources,
    fields,
  }
}

/** 钢材牌号规范化：接受 `Q355` / `q355` / `Q355B`；不认识的返回 undefined（不猜）。 */
export function normalizeSteelGrade(raw: string): SteelGrade | undefined {
  const text = raw.trim().toUpperCase().replace(/\s+/g, '')
  const matched = /^Q(235|355|390|420)[A-E]?$/.exec(text)
  if (matched === null) return undefined
  const grade = `Q${matched[1]}` as SteelGrade
  return (STEEL_GRADES as readonly string[]).includes(grade) ? grade : undefined
}
