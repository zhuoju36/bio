/**
 * 首选项默认值与畸形输入校验。
 *
 * 契约：`validate*` 面对缺字段、null、NaN、未知枚举时必须报问题并继续，
 * 不能抛 TypeError——坏 sidecar 要给用户看「哪一格坏了」。
 *
 * 默认值依据（GB 50429-2007）：
 *  - Kx=Ky=1.0：两端铰接、无侧移基准长度系数；
 *  - Lx/Ly=null：取构件几何长度；
 *  - defaultBeta1=1.0：附录 C 的临界弯矩修正系数缺省取均匀弯曲保守值；
 *  - betaMx/betaMy=1.0：首版默认取 1.0（偏保守，避免对悬臂/未考虑二阶的框架误用 8.2.1-2 的自动折减）；
 *    用户可在覆盖项里显式设为 null 触发按端弯矩自动（仅适用于两端支承/无侧移框架柱）；
 *  - dcLimit=1.0：规范承载力极限，用户可比规范更严。
 */

import { DESIGN_SECTION_SHAPES, ALUMINUM_CODE_VERSION } from './types.ts'
import type {
  AluminumPreferences,
  AluminumSectionSpec,
  DesignFieldSource,
  DesignFields,
  DesignGroup,
  MemberOverrides,
  ResolvedField,
  ResolvedMemberDesign,
} from './types.ts'

/** 默认首选项。每次返回新对象。 */
export function defaultPreferences(): AluminumPreferences {
  return {
    codeVersion: ALUMINUM_CODE_VERSION,
    defaultKx: 1,
    defaultKy: 1,
    defaultLx: null,
    defaultLy: null,
    defaultBeta1: 1,
    defaultBetaMx: 1,
    defaultBetaMy: 1,
    dcLimit: 1,
  }
}

export interface ValidationResult<T> {
  readonly value: T
  readonly issues: readonly string[]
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

/** 可读值描述（不 JSON.stringify 循环引用）。 */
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

/** 校验首选项；坏字段逐个回退默认值并记录问题。 */
export function validatePreferences(value: unknown): ValidationResult<AluminumPreferences> {
  const defaults = defaultPreferences()
  if (!isRecord(value)) {
    return {
      value: defaults,
      issues: [`首选项不是对象（${describe(value)}），已全部采用默认值`],
      repaired: true,
    }
  }
  const issues: string[] = []
  const codeVersion =
    value['codeVersion'] === undefined
      ? (issues.push('首选项.codeVersion 缺省，已固定为 GB 50429-2007'), ALUMINUM_CODE_VERSION)
      : value['codeVersion'] === ALUMINUM_CODE_VERSION
        ? ALUMINUM_CODE_VERSION
        : (issues.push(
            `首选项.codeVersion = ${describe(value['codeVersion'])} 不是本插件实现的 GB 50429-2007，已固定为该版本`,
          ),
          ALUMINUM_CODE_VERSION)
  return {
    value: {
      codeVersion,
      defaultKx: readFiniteNumber(value, 'defaultKx', defaults.defaultKx, issues, '首选项', { min: 0.1, max: 10 }),
      defaultKy: readFiniteNumber(value, 'defaultKy', defaults.defaultKy, issues, '首选项', { min: 0.1, max: 10 }),
      defaultLx: readNullableNumber(value, 'defaultLx', defaults.defaultLx, issues, '首选项'),
      defaultLy: readNullableNumber(value, 'defaultLy', defaults.defaultLy, issues, '首选项'),
      defaultBeta1: readFiniteNumber(value, 'defaultBeta1', defaults.defaultBeta1, issues, '首选项', {
        min: 0.1,
        max: 10,
      }),
      defaultBetaMx: readNullableNumber(value, 'defaultBetaMx', defaults.defaultBetaMx, issues, '首选项'),
      defaultBetaMy: readNullableNumber(value, 'defaultBetaMy', defaults.defaultBetaMy, issues, '首选项'),
      dcLimit: readFiniteNumber(value, 'dcLimit', defaults.dcLimit, issues, '首选项', { min: 0.5, max: 1 }),
    },
    issues,
    repaired: issues.length > 0,
  }
}

/* ───────────────────────── 设计组 / 覆盖项校验 ───────────────────────── */

function validateSectionSpec(value: unknown, label: string, issues: string[]): AluminumSectionSpec | null {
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
  return { shape: shape as AluminumSectionSpec['shape'], params }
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
  for (const key of ['Kx', 'Ky', 'beta1'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      issues.push(`${label}.${key} 不是有限数值（${describe(raw)}），已忽略`)
      repaired = true
      continue
    }
    if (raw < 0.1 || raw > 10) {
      issues.push(`${label}.${key} = ${raw} 越界（0.1–10），已忽略`)
      repaired = true
      continue
    }
    fields[key] = raw
  }
  for (const key of ['Lx', 'Ly', 'betaMx', 'betaMy'] as const) {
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
    return { value: {}, issues: [`构件覆盖项不是对象（${describe(value)}），已按空覆盖处理`], repaired: true }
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
  readonly defaultOf: (preferences: AluminumPreferences) => unknown
  readonly fromFields: (fields: DesignFields) => unknown
}

const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { field: 'Kx', label: 'Kx（强轴计算长度系数）', defaultOf: (p) => p.defaultKx, fromFields: (f) => f.Kx },
  { field: 'Ky', label: 'Ky（弱轴计算长度系数）', defaultOf: (p) => p.defaultKy, fromFields: (f) => f.Ky },
  { field: 'Lx', label: 'Lx（强轴计算长度 m）', defaultOf: (p) => p.defaultLx, fromFields: (f) => f.Lx },
  { field: 'Ly', label: 'Ly（弱轴计算长度 m）', defaultOf: (p) => p.defaultLy, fromFields: (f) => f.Ly },
  { field: 'beta1', label: 'β1（梁整体稳定临界弯矩修正系数）', defaultOf: (p) => p.defaultBeta1, fromFields: (f) => f.beta1 },
  { field: 'betaMx', label: 'βmx', defaultOf: (p) => p.defaultBetaMx, fromFields: (f) => f.betaMx },
  { field: 'betaMy', label: 'βmy', defaultOf: (p) => p.defaultBetaMy, fromFields: (f) => f.betaMy },
  { field: 'designSection', label: '设计截面', defaultOf: () => null, fromFields: (f) => f.designSection },
  { field: 'dcLimit', label: 'D/C 限值', defaultOf: (p) => p.dcLimit, fromFields: (f) => f.dcLimit },
]

/**
 * 按「构件覆盖 > 设计组 > 首选项」逐字段解析。
 * null 是「显式恢复自动」，对数值字段表示 auto。
 */
export function resolveMemberDesign(
  memberId: number,
  preferences: AluminumPreferences,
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
    const defaultValue = definition.defaultOf(preferences)
    const groupValue = group === undefined ? undefined : definition.fromFields(groupFields)
    const overrideValue = memberOverrides[String(memberId)] === undefined ? undefined : definition.fromFields(overrideFields)
    const hasOverride = Object.hasOwn(overrideFields, definition.field)
    const hasGroup = Object.hasOwn(groupFields, definition.field)
    const effectiveValue = hasOverride ? overrideValue : hasGroup ? groupValue : defaultValue
    const source: DesignFieldSource = hasOverride ? 'override' : hasGroup ? 'group' : 'preference'
    sources[definition.field] = source
    effective[definition.field] = effectiveValue
    fields.push({ field: definition.field, label: definition.label, defaultValue, groupValue, overrideValue, effectiveValue, source })
  }
  const nullableNumber = (key: string): number | null =>
    typeof effective[key] === 'number' && Number.isFinite(effective[key] as number) && (effective[key] as number) > 0
      ? (effective[key] as number)
      : null
  return {
    memberId,
    ...(group === undefined ? {} : { groupId: group.id, groupName: group.name }),
    Kx: effective['Kx'] as number,
    Ky: effective['Ky'] as number,
    Lx: nullableNumber('Lx') ?? 0,
    Ly: nullableNumber('Ly') ?? 0,
    beta1: effective['beta1'] as number,
    betaMx: nullableNumber('betaMx'),
    betaMy: nullableNumber('betaMy'),
    designSection: (effective['designSection'] as AluminumSectionSpec | null) ?? null,
    dcLimit: effective['dcLimit'] as number,
    sources,
    fields,
  }
}
