/**
 * 首选项的默认值与**畸形输入校验**。
 *
 * 契约（AGENTS §3）：`validate*` 面对缺字段、`null`、`NaN`、未知枚举时
 * 必须**报问题并继续**，不能抛 TypeError——用户打开一个坏 sidecar 时
 * 需要看到「哪一格坏了」，而不是一个崩掉的界面。
 *
 * 默认值的依据（必须可解释，不是「常见值」）：
 *
 *  - 混凝土 C30：GB 50010-2010 表 4.1.4 的常用强度等级，fc=14.3MPa；
 *  - 纵筋/箍筋 HRB400：GB 50010-2010 表 4.2.3-1，fy=360MPa；
 *  - 保护层 25mm：一类环境梁柱 20mm 以上，取 25mm 给施工误差留余量；
 *  - as = 40mm：保护层 25 + 箍筋 8 + 纵筋半直径约 10，常见单层配筋；
 *  - 默认纵筋配筋率 1.0%：梁/柱常用经济配筋率，仅作为 D/C 的**假定配筋**，
 *    不是规范值；实际配筋以结果表 `As` 为准；
 *  - 默认箍筋面积配筋率 0.30%：ρsv = Asv/(b·s)，对应柱体积配箍率约 0.6%–0.8%
 *    的常见构造量级（梁箍筋也按同一面积比假定）；
 *  - 抗震等级「非抗震」：默认不套 GB/T 50011 的抗震构造限值；用户明确
 *    选了抗震等级才套——默认给「四级」会让非抗震算例意外超限；
 *  - D/C 限值 1.0：规范承载力极限；用户可比规范更严（0.5–1.0），不能更松；
 *  - 考虑抗震调整 true：有地震组合时按 GB/T 50011 表 5.4.2 乘 γRE；
 *  - 高层 false：非高层默认不追加 JGJ 3-2010 的构造限值。
 */

import {
  CONCRETE_GRADES,
  REBAR_GRADES,
  SEISMIC_CATEGORIES,
  SEISMIC_GRADES,
  STRUCTURAL_SYSTEMS,
  CONCRETE_CODE_VERSION,
} from './types.ts'
import type {
  ConcreteGrade,
  ConcretePreferences,
  ConcreteSectionSpec,
  DesignFieldSource,
  DesignFields,
  DesignGroup,
  MemberOverrides,
  RebarGrade,
  ResolvedField,
  ResolvedMemberDesign,
  SeismicCategory,
  SeismicGrade,
  StructuralSystem,
} from './types.ts'

/** 默认首选项。每次返回新对象，调用方可以安全修改副本。 */
export function defaultPreferences(): ConcretePreferences {
  return {
    codeVersion: CONCRETE_CODE_VERSION,
    structuralSystem: '框架',
    seismicCategory: '丙类',
    seismicGrade: '非抗震',
    concreteGrade: 'C30',
    longitudinalGrade: 'HRB400',
    stirrupGrade: 'HRB400',
    coverMm: 25,
    defaultAsMm: 40,
    defaultLongitudinalRatio: 1.0,
    defaultStirrupRatio: 0.3,
    dcLimit: 1.0,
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

/** 校验首选项；坏的字段逐个回退到默认值并记录问题。 */
export function validatePreferences(value: unknown): ValidationResult<ConcretePreferences> {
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
  const concreteGrade = readEnum<ConcreteGrade>(
    value,
    'concreteGrade',
    CONCRETE_GRADES,
    defaults.concreteGrade,
    issues,
    '首选项',
  )
  const longitudinalGrade = readEnum<RebarGrade>(
    value,
    'longitudinalGrade',
    REBAR_GRADES,
    defaults.longitudinalGrade,
    issues,
    '首选项',
  )
  const stirrupGrade = readEnum<RebarGrade>(
    value,
    'stirrupGrade',
    REBAR_GRADES,
    defaults.stirrupGrade,
    issues,
    '首选项',
  )
  const codeVersion =
    value['codeVersion'] === undefined
      ? (issues.push('首选项.codeVersion 缺省，已固定为 GB 50010-2010（2015年版）'), CONCRETE_CODE_VERSION)
      : value['codeVersion'] === CONCRETE_CODE_VERSION
        ? CONCRETE_CODE_VERSION
        : (issues.push(
            `首选项.codeVersion = ${describe(value['codeVersion'])} 不是本插件实现的 ` +
              'GB 50010-2010（2015年版），已固定为该版本',
          ),
          CONCRETE_CODE_VERSION)
  return {
    value: {
      codeVersion,
      structuralSystem,
      seismicCategory,
      seismicGrade,
      concreteGrade,
      longitudinalGrade,
      stirrupGrade,
      coverMm: readFiniteNumber(value, 'coverMm', defaults.coverMm, issues, '首选项', { min: 10, max: 100 }),
      defaultAsMm: readFiniteNumber(value, 'defaultAsMm', defaults.defaultAsMm, issues, '首选项', {
        min: 10,
        max: 300,
      }),
      defaultLongitudinalRatio: readFiniteNumber(
        value,
        'defaultLongitudinalRatio',
        defaults.defaultLongitudinalRatio,
        issues,
        '首选项',
        { min: 0.2, max: 5 },
      ),
      defaultStirrupRatio: readFiniteNumber(
        value,
        'defaultStirrupRatio',
        defaults.defaultStirrupRatio,
        issues,
        '首选项',
        { min: 0.02, max: 1.5 },
      ),
      dcLimit: readFiniteNumber(value, 'dcLimit', defaults.dcLimit, issues, '首选项', {
        min: 0.5,
        max: 1,
      }),
      considerSeismic: readBoolean(value, 'considerSeismic', defaults.considerSeismic, issues, '首选项'),
      highRise: readBoolean(value, 'highRise', defaults.highRise, issues, '首选项'),
    },
    issues,
    repaired: issues.length > 0,
  }
}

/* ───────────────────────── 设计组 / 覆盖项校验 ───────────────────────── */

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
  for (const key of ['b', 'h'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (raw === null) {
      fields[key] = null
      continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 5) {
      issues.push(`${label}.${key} 必须是 (0, 5] 米内的有限数或 null（自动），实际 ${describe(raw)}；已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  for (const key of ['as', 'coverMm'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (raw === null) {
      fields[key] = null
      continue
    }
    const min = key === 'as' ? 10 : 10
    const max = key === 'as' ? 300 : 100
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
      issues.push(`${label}.${key} 必须在 ${min}–${max} mm 内或 null（自动），实际 ${describe(raw)}；已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  for (const key of ['concreteGrade', 'longitudinalGrade', 'stirrupGrade'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (raw === null) {
      fields[key] = null
      continue
    }
    const allowed: readonly string[] =
      key === 'concreteGrade' ? CONCRETE_GRADES : REBAR_GRADES
    if (typeof raw !== 'string' || !allowed.includes(raw)) {
      issues.push(`${label}.${key} 不是已知取值（${describe(raw)}；可用 ${allowed.join(' / ')}），已忽略`)
      repaired = true
      continue
    }
    if (key === 'concreteGrade') fields.concreteGrade = raw as ConcreteGrade
    else if (key === 'longitudinalGrade') fields.longitudinalGrade = raw as RebarGrade
    else fields.stirrupGrade = raw as RebarGrade
  }
  for (const key of ['seismicGrade'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || !(SEISMIC_GRADES as readonly string[]).includes(raw)) {
      issues.push(`${label}.${key} 不是已知取值（${describe(raw)}；可用 ${SEISMIC_GRADES.join(' / ')}），已忽略`)
      repaired = true
      continue
    }
    fields.seismicGrade = raw as SeismicGrade
  }
  if (Object.hasOwn(value, 'dcLimit')) {
    const raw = value['dcLimit']
    if (raw === null || raw === undefined) {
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
  readonly defaultOf: (preferences: ConcretePreferences, documentSection: ConcreteSectionSpec | null) => unknown
  readonly fromFields: (fields: DesignFields) => unknown
}

const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { field: 'b', label: '截面宽度 b（m）', defaultOf: (_p, s) => s?.b ?? null, fromFields: (f) => f.b },
  { field: 'h', label: '截面高度 h（m）', defaultOf: (_p, s) => s?.h ?? null, fromFields: (f) => f.h },
  { field: 'as', label: 'as（mm）', defaultOf: (p) => p.defaultAsMm, fromFields: (f) => f.as },
  { field: 'coverMm', label: '保护层（mm）', defaultOf: (p) => p.coverMm, fromFields: (f) => f.coverMm },
  {
    field: 'concreteGrade',
    label: '混凝土等级',
    defaultOf: (p) => p.concreteGrade,
    fromFields: (f) => f.concreteGrade,
  },
  {
    field: 'longitudinalGrade',
    label: '纵筋牌号',
    defaultOf: (p) => p.longitudinalGrade,
    fromFields: (f) => f.longitudinalGrade,
  },
  {
    field: 'stirrupGrade',
    label: '箍筋牌号',
    defaultOf: (p) => p.stirrupGrade,
    fromFields: (f) => f.stirrupGrade,
  },
  {
    field: 'seismicGrade',
    label: '抗震等级',
    defaultOf: (p) => p.seismicGrade,
    fromFields: (f) => f.seismicGrade,
  },
  { field: 'dcLimit', label: 'D/C 限值', defaultOf: (p) => p.dcLimit, fromFields: (f) => f.dcLimit },
]

function valueAt(
  definition: FieldDefinition,
  preferences: ConcretePreferences,
  documentSection: ConcreteSectionSpec | null,
  group: DesignFields | undefined,
  override: DesignFields | undefined,
): { readonly defaultValue: unknown; readonly groupValue: unknown; readonly overrideValue: unknown } {
  const defaultValue = definition.defaultOf(preferences, documentSection)
  const groupValue = group === undefined ? undefined : definition.fromFields(group)
  const overrideValue = override === undefined ? undefined : definition.fromFields(override)
  return { defaultValue, groupValue, overrideValue }
}

/**
 * 按「构件覆盖 > 设计组 > 首选项」逐字段解析一个构件的设计参数。
 *
 * 逐字段而不是整组替换：用户只改 b/h 时，其余字段仍应跟随首选项，
 * 否则一次覆盖会把所有默认值全部冻结（之后改首选项不再生效）。
 *
 * `documentSection` 是文档里的矩形 b/h（没有则为 null）；覆盖项的 b/h 优先。
 */
export function resolveMemberDesign(
  memberId: number,
  preferences: ConcretePreferences,
  groups: readonly DesignGroup[],
  memberOverrides: MemberOverrides,
  documentSection: ConcreteSectionSpec | null,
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
      documentSection,
      groupFields,
      overrideFields,
    )
    // 覆盖层的值若存在（键存在）就生效；null 是「显式恢复自动」：b/h 回落
    // 文档截面，as/cover/等级回落首选项。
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
  const numberOrNull = (key: string): number | null => {
    const value = effective[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }
  return {
    memberId,
    ...(group === undefined ? {} : { groupId: group.id, groupName: group.name }),
    b: numberOrNull('b'),
    h: numberOrNull('h'),
    asMm: numberOrNull('as') ?? preferences.defaultAsMm,
    coverMm: numberOrNull('coverMm') ?? preferences.coverMm,
    concreteGrade: (effective['concreteGrade'] as ConcreteGrade | null) ?? preferences.concreteGrade,
    longitudinalGrade:
      (effective['longitudinalGrade'] as RebarGrade | null) ?? preferences.longitudinalGrade,
    stirrupGrade: (effective['stirrupGrade'] as RebarGrade | null) ?? preferences.stirrupGrade,
    seismicGrade: (effective['seismicGrade'] as SeismicGrade | null) ?? preferences.seismicGrade,
    dcLimit: numberOrNull('dcLimit') ?? preferences.dcLimit,
    sources,
    fields,
  }
}

/** 混凝土等级数字（C30 → 30），用于 C60 以上调整。 */
export function concreteGradeNumber(grade: ConcreteGrade): number {
  return Number.parseInt(grade.slice(1), 10)
}

/** 钢筋牌号是否 HRB400 系（JGJ 3-2010 6.4.3-1 注 2 的 -0.1 调整）。 */
export function isHrb400(grade: RebarGrade): boolean {
  return grade === 'HRB400'
}

/** 由文档截面对象生成 `ConcreteSectionSpec`；非矩形返回 null。 */
/**
 * v8 截面 → 混凝土设计用的矩形规格。
 *
 * 只认**均匀单 part 的 rect**；组合截面（SRC/CFST）与其它形状返回 null
 * （显式不支持，由调用方给出可读原因，不按矩形近似）。
 */
export function rectSpecOfSection(section: {
  readonly kind?: string
  readonly parts?: readonly { readonly shape?: string; readonly width?: number; readonly height?: number }[]
} | undefined): ConcreteSectionSpec | null {
  if (section === undefined || section.kind !== 'uniform' || section.parts === undefined) return null
  if (section.parts.length !== 1) return null
  const part = section.parts[0]
  if (part === undefined || part.shape !== 'rect') return null
  const b = part.width
  const h = part.height
  if (typeof b !== 'number' || typeof h !== 'number' || !(b > 0) || !(h > 0)) return null
  return { shape: 'rect', b, h }
}

export function rectSpecOfDocumentParams(
  shape: string | undefined,
  params: Readonly<Record<string, number>> | undefined,
): ConcreteSectionSpec | null {
  if (shape !== 'rect' || params === undefined) return null
  const b = params['b']
  const h = params['h']
  if (typeof b !== 'number' || typeof h !== 'number' || !(b > 0) || !(h > 0)) return null
  return { shape: 'rect', b, h }
}
