/**
 * 首选项默认值与**畸形输入校验**。
 *
 * 契约：`validate*` 面对缺字段、`null`、`NaN`、未知枚举时必须**报问题并继续**，
 * 不能抛 TypeError——用户打开一个坏 sidecar 时需要看到「哪一格坏了」，而不是
 * 一个崩掉的界面。
 *
 * 默认值的依据（必须可解释）：
 *  - `gradeGroup='A'`：与材料库 TC17/TC15/TC13/TC11 的 E（表 4.3.1-3 A 组）一致；
 *  - `serviceCondition='indoor'`：正常室内条件（表 4.3.9-1 基准 1.0/1.0）；
 *  - `workingLife='50'`：设计使用年限 50 年（表 4.3.9-2 系数 1.0）；
 *  - `moisture='air-dry'`：气干材（4.3.2-3 湿材折减不启用）；
 *  - `applySizeAdjustment=true`：4.3.2-2 短边 ≥150mm 的 10% 提高（规范允许）；
 *  - `memberCategory='main'`：受压构件按表 4.3.17 主要构件限值 120 从严；
 *  - `deflectionCategory='floor-joist'`：一般框架梁按楼盖梁/搁栅 l/250；
 *  - `defaultKx=defaultKy=1.0`、`defaultLx=defaultLy=null`：两端铰接基准；
 *  - `defaultLeFactor=1.0`：表 5.2.2-2 简支等端弯矩 le=1.00lu（最不利基准）；
 *  - `defaultLateralBracing='none'`：仅 h/b≤4 取 φl=1，否则按 5.2.2 计算；
 *  - `defaultInitialEccentricityRatio=0.05`：5.3.2 不能确定 e0 时的规范默认 0.05h；
 *  - `dcLimit=1.0`：规范承载力极限；
 *  - `considerSeismic=true`：地震组合按表 4.2.10 折减。
 */

import {
  DEFLECTION_CATEGORIES,
  LATERAL_BRACING,
  MEMBER_CATEGORIES,
  MOISTURE_CONDITIONS,
  SERVICE_CONDITIONS,
  TIMBER_CODE_VERSION,
  TIMBER_GROUPS,
  WORKING_LIVES,
} from './types.ts'
import type {
  DeflectionCategory,
  DesignFieldSource,
  DesignFields,
  DesignGroup,
  LateralBracing,
  MemberCategory,
  MemberOverrides,
  MoistureCondition,
  ResolvedField,
  ResolvedMemberDesign,
  ServiceCondition,
  TimberGroup,
  TimberPreferences,
  TimberSectionSpec,
  WorkingLife,
} from './types.ts'

/** 默认首选项。每次返回新对象。 */
export function defaultPreferences(): TimberPreferences {
  return {
    codeVersion: TIMBER_CODE_VERSION,
    gradeGroup: 'A',
    serviceCondition: 'indoor',
    workingLife: '50',
    moisture: 'air-dry',
    applySizeAdjustment: true,
    memberCategory: 'main',
    deflectionCategory: 'floor-joist',
    defaultKx: 1,
    defaultKy: 1,
    defaultLx: null,
    defaultLy: null,
    defaultLeFactor: 1,
    defaultLateralBracing: 'none',
    defaultInitialEccentricityRatio: 0.05,
    dcLimit: 1,
    considerSeismic: true,
  }
}

/** 校验结果：可用值 + 问题清单（永远返回，不抛）。 */
export interface ValidationResult<T> {
  readonly value: T
  readonly issues: readonly string[]
  readonly repaired: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 一个值的可读描述（不 JSON.stringify 循环引用，也不把 undefined 印成空）。 */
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

/** 校验首选项；坏的字段逐个回退到默认值并记录问题。 */
export function validatePreferences(value: unknown): ValidationResult<TimberPreferences> {
  const defaults = defaultPreferences()
  if (!isRecord(value)) {
    return {
      value: defaults,
      issues: [`首选项不是对象（${describe(value)}），已全部采用默认值`],
      repaired: true,
    }
  }
  const issues: string[] = []
  const gradeGroup = readEnum<TimberGroup>(
    value,
    'gradeGroup',
    TIMBER_GROUPS,
    defaults.gradeGroup,
    issues,
    '首选项',
  )
  const serviceCondition = readEnum<ServiceCondition>(
    value,
    'serviceCondition',
    SERVICE_CONDITIONS,
    defaults.serviceCondition,
    issues,
    '首选项',
  )
  const workingLife = readEnum<WorkingLife>(
    value,
    'workingLife',
    WORKING_LIVES,
    defaults.workingLife,
    issues,
    '首选项',
  )
  const moisture = readEnum<MoistureCondition>(
    value,
    'moisture',
    MOISTURE_CONDITIONS,
    defaults.moisture,
    issues,
    '首选项',
  )
  const memberCategory = readEnum<MemberCategory>(
    value,
    'memberCategory',
    MEMBER_CATEGORIES,
    defaults.memberCategory,
    issues,
    '首选项',
  )
  const deflectionCategory = readEnum<DeflectionCategory>(
    value,
    'deflectionCategory',
    DEFLECTION_CATEGORIES,
    defaults.deflectionCategory,
    issues,
    '首选项',
  )
  const lateralBracing = readEnum<LateralBracing>(
    value,
    'defaultLateralBracing',
    LATERAL_BRACING,
    defaults.defaultLateralBracing,
    issues,
    '首选项',
  )
  const codeVersion =
    value['codeVersion'] === undefined
      ? (issues.push('首选项.codeVersion 缺省，已固定为 GB 50005-2017'), TIMBER_CODE_VERSION)
      : value['codeVersion'] === TIMBER_CODE_VERSION
        ? TIMBER_CODE_VERSION
        : (issues.push(
            `首选项.codeVersion = ${describe(value['codeVersion'])} 不是本插件实现的 ` +
              'GB 50005-2017，已固定为该版本',
          ),
          TIMBER_CODE_VERSION)
  return {
    value: {
      codeVersion,
      gradeGroup,
      serviceCondition,
      workingLife,
      moisture,
      applySizeAdjustment: readBoolean(value, 'applySizeAdjustment', defaults.applySizeAdjustment, issues, '首选项'),
      memberCategory,
      deflectionCategory,
      defaultKx: readFiniteNumber(value, 'defaultKx', defaults.defaultKx, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultKy: readFiniteNumber(value, 'defaultKy', defaults.defaultKy, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultLx: readNullableNumber(value, 'defaultLx', defaults.defaultLx, issues, '首选项'),
      defaultLy: readNullableNumber(value, 'defaultLy', defaults.defaultLy, issues, '首选项'),
      defaultLeFactor: readFiniteNumber(value, 'defaultLeFactor', defaults.defaultLeFactor, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultLateralBracing: lateralBracing,
      defaultInitialEccentricityRatio: readFiniteNumber(
        value,
        'defaultInitialEccentricityRatio',
        defaults.defaultInitialEccentricityRatio,
        issues,
        '首选项',
        { min: 0, max: 1 },
      ),
      dcLimit: readFiniteNumber(value, 'dcLimit', defaults.dcLimit, issues, '首选项', {
        min: 0.5,
        max: 1,
      }),
      considerSeismic: readBoolean(value, 'considerSeismic', defaults.considerSeismic, issues, '首选项'),
    },
    issues,
    repaired: issues.length > 0,
  }
}

/* ───────────────────────── 设计组 / 覆盖项校验 ───────────────────────── */

function validateSectionSpec(value: unknown, label: string, issues: string[]): TimberSectionSpec | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) {
    issues.push(`${label} 不是对象（${describe(value)}），已忽略`)
    return null
  }
  const shape = value['shape']
  if (shape !== 'rect') {
    issues.push(
      `${label}.shape 不是首版支持的形状（${describe(shape)}；只用 rect 矩形），已忽略`,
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
  if (params['b'] === undefined || params['h'] === undefined) {
    issues.push(`${label}.params 需要 b 与 h（米），已忽略该截面`)
    return null
  }
  return { shape: 'rect', params }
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
  const numberKeys = [
    { key: 'Kx' as const, min: 0.1, max: 10 },
    { key: 'Ky' as const, min: 0.1, max: 10 },
    { key: 'leFactor' as const, min: 0.1, max: 10 },
    { key: 'initialEccentricityRatio' as const, min: 0, max: 1 },
  ]
  for (const { key, min, max } of numberKeys) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
      issues.push(`${label}.${key} 必须是 ${min}–${max} 的有限数（实际 ${describe(raw)}），已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  for (const key of ['Lx', 'Ly'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (raw === null) {
      fields[key] = null
      continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      issues.push(`${label}.${key} 必须是正有限数或 null（取几何长度），实际 ${describe(raw)}；已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  const enumKeys = [
    ['lateralBracing', LATERAL_BRACING],
    ['gradeGroup', TIMBER_GROUPS],
    ['memberCategory', MEMBER_CATEGORIES],
    ['deflectionCategory', DEFLECTION_CATEGORIES],
  ] as const
  for (const [key, allowed] of enumKeys) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || !(allowed as readonly string[]).includes(raw)) {
      issues.push(`${label}.${key} 不是已知取值（${describe(raw)}；可用 ${allowed.join(' / ')}），已忽略`)
      repaired = true
      continue
    }
    if (key === 'lateralBracing') fields.lateralBracing = raw as LateralBracing
    else if (key === 'gradeGroup') fields.gradeGroup = raw as TimberGroup
    else if (key === 'memberCategory') fields.memberCategory = raw as MemberCategory
    else fields.deflectionCategory = raw as DeflectionCategory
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
  readonly defaultOf: (preferences: TimberPreferences) => unknown
  readonly fromFields: (fields: DesignFields) => unknown
}

const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { field: 'Kx', label: 'Kx（强轴计算长度系数）', defaultOf: (p) => p.defaultKx, fromFields: (f) => f.Kx },
  { field: 'Ky', label: 'Ky（弱轴计算长度系数）', defaultOf: (p) => p.defaultKy, fromFields: (f) => f.Ky },
  { field: 'Lx', label: 'Lx（强轴计算长度 m）', defaultOf: (p) => p.defaultLx, fromFields: (f) => f.Lx },
  { field: 'Ly', label: 'Ly（弱轴计算长度 m）', defaultOf: (p) => p.defaultLy, fromFields: (f) => f.Ly },
  {
    field: 'leFactor',
    label: '受弯侧向计算长度系数 le/lu',
    defaultOf: (p) => p.defaultLeFactor,
    fromFields: (f) => f.leFactor,
  },
  {
    field: 'lateralBracing',
    label: '受弯侧向支承条件（5.2.3）',
    defaultOf: (p) => p.defaultLateralBracing,
    fromFields: (f) => f.lateralBracing,
  },
  {
    field: 'gradeGroup',
    label: '强度等级组别（表 4.3.1-3）',
    defaultOf: (p) => p.gradeGroup,
    fromFields: (f) => f.gradeGroup,
  },
  {
    field: 'memberCategory',
    label: '受压构件类别（表 4.3.17）',
    defaultOf: (p) => p.memberCategory,
    fromFields: (f) => f.memberCategory,
  },
  {
    field: 'deflectionCategory',
    label: '挠度限值类别（表 4.3.15）',
    defaultOf: (p) => p.deflectionCategory,
    fromFields: (f) => f.deflectionCategory,
  },
  {
    field: 'initialEccentricityRatio',
    label: '压弯初始偏心距 e0/h（5.3.2）',
    defaultOf: (p) => p.defaultInitialEccentricityRatio,
    fromFields: (f) => f.initialEccentricityRatio,
  },
  {
    field: 'designSection',
    label: '设计截面（矩形 b/h，米）',
    defaultOf: () => null,
    fromFields: (f) => f.designSection,
  },
  { field: 'dcLimit', label: 'D/C 限值', defaultOf: (p) => p.dcLimit, fromFields: (f) => f.dcLimit },
]

function valueAt(
  definition: FieldDefinition,
  preferences: TimberPreferences,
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
 * 逐字段而不是整组替换。
 */
export function resolveMemberDesign(
  memberId: number,
  preferences: TimberPreferences,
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
  const lengthOf = (key: string): number =>
    typeof effective[key] === 'number' && Number.isFinite(effective[key] as number)
      ? (effective[key] as number)
      : 0
  return {
    memberId,
    ...(group === undefined ? {} : { groupId: group.id, groupName: group.name }),
    Kx: effective['Kx'] as number,
    Ky: effective['Ky'] as number,
    Lx: lengthOf('Lx'),
    Ly: lengthOf('Ly'),
    leFactor: effective['leFactor'] as number,
    lateralBracing: effective['lateralBracing'] as LateralBracing,
    gradeGroup: effective['gradeGroup'] as TimberGroup,
    memberCategory: effective['memberCategory'] as MemberCategory,
    deflectionCategory: effective['deflectionCategory'] as DeflectionCategory,
    initialEccentricityRatio: effective['initialEccentricityRatio'] as number,
    designSection: (effective['designSection'] as TimberSectionSpec | null) ?? null,
    dcLimit: effective['dcLimit'] as number,
    sources,
    fields,
  }
}

/** 等级规范化的再导出（工具/界面用）。 */
export { normalizeTimberGrade } from './materials.ts'
