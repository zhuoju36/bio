/**
 * 文档校验 —— 返回**校验报告**，不抛异常。
 *
 * 与 `validateAnalysisModel` 同一风格：错误码稳定、文案可操作。
 * **本函数承诺不抛异常**：外部文档（磁盘 / 网络 / 手改）可能缺字段或字段类型
 * 完全不对。顶层容器与关键嵌套对象先做形状检查，缺字段报 `document-malformed`
 * 后**继续**，让用户一次看到全部问题（含 ADR-0017 §五 的"只读打开"）。
 *
 * 两个级别：
 *  - `error`：文档自相矛盾或本程序无法解释，计算前必须修正；
 *  - `warning`：可以继续看，但结果可能不是用户以为的那份
 *    （约定版本不同、未知枚举、分组种类不认识、项目声明的特化没装、
 *    被工况引用的未实现荷载种类——文档能打开、能改，但求解会被派生层拒绝）。
 */

import { validateValue } from '@zhuoju36/bio-core'
import type { ValueSpec } from '@zhuoju36/bio-core'

import {
  ANALYSIS_TYPES,
  CONVENTIONS,
  FORMAT_VERSION,
  LOAD_CASE_KINDS,
  LOAD_COMBINATION_KINDS,
  LOAD_DIRECTIONS,
  MATERIAL_KINDS,
  MAX_MODAL_COUNT,
  MEMBER_BEHAVIORS,
  MEMBER_ENDS,
  MEMBER_KINDS,
  NODE_SNAP_TOLERANCE,
  NOT_IMPLEMENTED_PATTERN_KINDS,
  SHELL_THICKNESS_PARAM,
  SPECTRUM_METHODS,
  SUPPORT_PRESETS,
  SUPPORT_PRESET_FIXED,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_KINDS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_STATION_MAX,
  TAPER_TOTAL_SEGMENTS_MAX,
  isShellMemberKind,
  isTimeSeriesKind,
  nodeKey,
} from './document.ts'
import type {
  DefinitionOrigin,
  DocumentLink,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  DocumentStage,
  Group,
  Load,
  LoadFactor,
  LoadPattern,
  LoadPatternRef,
  MaterialDef,
  MemberEnd,
  NodalLoad,
  NotImplementedPatternKind,
  Point3,
  ProjectDocument,
  SectionDef,
  Support,
  TemperatureLoad,
} from './document.ts'
// 库来源去重与导入去重必须是**同一份判定**：两处各写一份，迟早会漂移成
// "校验器说没改、导入却认为改过"，于是文档里多出一条看不出原因的重复定义。
// 这两个函数住在 `libraries.ts`（库契约），这里直接复用。
import { sameMaterialPhysics, sameSectionDefinition } from './libraries.ts'
// 形状参数表、主轴转角区间与"能不能算"的判定必须与派生层**同一份实现**：
// 校验器说"参数齐全"、派生却算不出来（或反过来），用户会看到自相矛盾的报告。
import {
  PRINCIPAL_ANGLE_RANGE,
  SINGLE_MATERIAL_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
  isValidPrincipalAngle,
} from './section-shapes.ts'
import type { SectionParamSpec } from './section-shapes.ts'
import type { StructSpecializationRegistry } from './specialization.ts'

/**
 * 内置形状注册表（只用于校验）。
 *
 * 参数表从 `section-shapes.ts` 来，不在这里另写一份——
 * 校验口径与派生公式漂移的代价是"文档检查通过、求解时才报缺参数"。
 */
const BUILTIN_SECTION_SHAPES = createBuiltinSectionShapeRegistry()

/** 问题级别。 */
export type DocumentIssueSeverity = 'error' | 'warning'

/** 一条文档校验问题。 */
export interface DocumentIssue {
  /** 稳定的机器可读错误码，便于 CI 门禁与自动化处理。 */
  readonly code: string
  /** 给人看的、可操作的说明：缺什么、为什么、怎么补。 */
  readonly message: string
  readonly severity: DocumentIssueSeverity
  /** 相关对象：实体 id、字段路径或特化 id。 */
  readonly subject?: string | number
}

/**
 * 校验报告。
 *
 * `ok` 只表示**没有 error 级问题**；warning 是降级信息（缺插件、约定版本旧），
 * 不阻止按只读方式打开（ADR-0017 §五）。与 `validateAnalysisModel` 的
 * `{ ok, issues }` 同形，但 `ok` 的两级别语义按文档层定义。
 */
export interface DocumentValidationReport {
  readonly ok: boolean
  readonly issues: readonly DocumentIssue[]
}

/**
 * 校验需要的注册表。
 *
 * 只含特化注册表：文档层不引用指标，指标匹配发生在验算前（ADR-0018 §四），
 * 不属于"文档是否自洽"的问题。传空注册表是合法的，效果就是"什么都没装"，
 * 此时所有分组种类都会按降级报告。
 */
export interface DocumentRegistries {
  readonly specializations: StructSpecializationRegistry
}

type AddIssue = (
  code: string,
  message: string,
  severity: DocumentIssueSeverity,
  subject?: string | number,
) => void

/** 结点荷载的六个分量键；顺序固定，便于稳定报错。 */
const NODAL_COMPONENT_KEYS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz'] as const

/** 截面特性的必需项：给出 `properties` 时四项必须齐全且为正。 */
const SECTION_PROPERTY_REQUIRED = ['A', 'Iu', 'Iv', 'J'] as const

/** 组合截面分区角色的运行时清单（与 `CompositePartRole` 对应；拼错只影响表述）。 */
const COMPOSITE_PART_ROLES = ['steel', 'concrete', 'liner', 'other'] as const

/**
 * 每种未实现 kind 的降级理由：前半句说明为什么不能当外力，后半句给出出路。
 *
 * 这里是**warning** 而不是 error：文案仍要完整（用户需要知道为什么、能怎么改），
 * 但不能把文档挡在门外——若校验层报 error，`StructModelStore.from()` 会拒绝打开，
 * 用户就永远进不了界面把 kind 改成 `dead`。真正的"算不了"由派生层拒绝
 * （`derive.ts` 的 `pattern-kind-not-derivable`）。
 *
 * 文案必须**可操作**：只说"不支持"等于把用户卡在原地。
 */
const NOT_IMPLEMENTED_PATTERN_KIND_REASONS: Record<NotImplementedPatternKind, string> = {
  prestress:
    '预应力需要初应变 / 索单元来建立；当前内核没有这两种机制，按外力施加会得到错误的轴力与挠度。' +
    '若要做预应力效应，请先按等效结点力折算并注明折算依据，或用 dead 样式（明确知道自己在做什么）',
  moving:
    '移动荷载需要影响线 / 移动荷载工况（按位置求包络）；当前内核没有实现，' +
    '按某个静力位置施加会漏掉最不利位置。请把控制位置的等效效应写成 dead 样式并注明该位置就是控制工况，' +
    '不要留一个叫 moving 的样式让程序按恒载算',
}

/**
 * 只能施加**等效**荷载、没有专用机制的 kind。
 *
 * 地震作用可以用 `NodalLoad` 手动施加（如底部剪力法），但程序没有反应谱 /
 * 时程地面运动，不能假装已经算出了地震作用；所以只报 warning，不是 error。
 */
const EQUIVALENT_ONLY_PATTERN_KINDS = ['seismic'] as const

/** 同一工况里落在同一物理结点的结点荷载。 */
interface NodalLoadGroup {
  readonly point: Point3
  readonly entries: { readonly member: number; readonly end: MemberEnd }[]
  readonly total: {
    fx: number
    fy: number
    fz: number
    mx: number
    my: number
    mz: number
  }
}

/** 同一物理结点上的支座。 */
interface SupportGroup {
  readonly point: Point3
  readonly entries: { readonly id: number; readonly member: number; readonly end: MemberEnd }[]
}

/** 材料/截面库条目的分组。 */
interface LibraryGroup<T> {
  readonly libraryId: string
  readonly entryId: string
  readonly entries: T[]
}

/* ──────────────────────────── 运行时形状守卫 ──────────────────────────── */

/**
 * 是否为普通对象（排除 null / 数组）。
 *
 * 外部文档不可信：`target: null`、`components: null` 在类型上是合法的
 * （类型只约束正确输入），运行时必须自己挡，否则一个字段整份校验就崩。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

/** 三维坐标：3 个有限数值。 */
function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => isFiniteNumber(component))
  )
}

/** 枚举值守卫：运行时值不在白名单里就报"未知枚举"，而不是按默认值猜。 */
function includesValue<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && allowed.some((candidate) => candidate === value)
}

/**
 * 把不可信的标量安全地变成字符串——**任何情况下都不抛**。
 *
 * `String(value)` 与模板插值都会走 `ToPrimitive`；JSON 可表示的
 * `{"toString":null}`、`Object.create(null)`、循环对象都可能让它抛 TypeError。
 * 校验器承诺不抛异常，所以所有拼进 message / path 的未知值都必须经过这里。
 */
function formatScalar(value: unknown): string {
  try {
    return String(value)
  } catch {
    // 继续尝试不依赖 ToPrimitive 的形式。
  }
  try {
    return Object.prototype.toString.call(value)
  } catch {
    // 极端对象（被 Proxy / getter 破坏）也不能让校验崩掉。
  }
  return typeof value
}

/**
 * 一个值的可读形式；`undefined` 直接写出来，避免 JSON.stringify 返回 undefined。
 *
 * 非有限数值（NaN / ±Infinity）必须单独处理：`JSON.stringify` 把它们都序列化成
 * 字符串 `"null"`，消息里就成了 `q=null`。用户会去查"是不是字段缺失"，而真正的
 * 问题是数值非法——诊断信息不能把人引到错误的方向。数值相关的消息一律走这里，
 * 不要在调用点各修一遍。
 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' && !Number.isFinite(value)) return formatScalar(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / toJSON 抛错：退回标量格式化。
  }
  return formatScalar(value)
}

/**
 * 文档层反应谱设置的逐项校验（畸形输入只报问题，不抛异常）。
 *
 * 与 IR 层的 `checkResponseSpectrumOptions` 同口径，但错误码/路径按文档层命名。
 * 两边都要有：文档层在**打开时**给用户可操作的修正指引，IR 层还要挡住
 * 绕过派生的调用方——只做一处，另一条路径就会静默放行。
 */
function checkDocumentResponseSpectrum(
  config: Readonly<Record<string, unknown>>,
  add: AddIssue,
): void {
  const path = 'analysisConfig.responseSpectrum'
  const method = config['method']
  if (!(SPECTRUM_METHODS as readonly unknown[]).includes(method)) {
    add(
      'analysis-response-spectrum-method-invalid',
      `组合方法 method=${describeValue(method)} 不支持：只接受 'SRSS'、'CQC'、'ABS'。`,
      'error',
      `${path}.method`,
    )
  }
  const dampingRatio = config['dampingRatio']
  if (dampingRatio !== undefined) {
    if (
      !isFiniteNumber(dampingRatio) ||
      dampingRatio < 0 ||
      dampingRatio >= 1
    ) {
      add(
        'analysis-response-spectrum-damping-invalid',
        `CQC 阻尼比 dampingRatio=${describeValue(dampingRatio)} 非法：` +
          '必须是 0 ≤ ζ < 1 的有限数（缺省 0.05）；ζ ≥ 1 没有物理意义。',
        'error',
        `${path}.dampingRatio`,
      )
    } else if (method !== 'CQC') {
      add(
        'analysis-response-spectrum-damping-unused',
        `组合方法是 ${typeof method === 'string' ? method : '（未给）'}，但给了 dampingRatio：` +
          '模态阻尼比只参与 CQC 的相关系数计算，SRSS / ABS 不使用它，本次结果不受影响。',
        'warning',
        `${path}.dampingRatio`,
      )
    }
  }
  const targetMassRatio = config['targetMassRatio']
  if (targetMassRatio !== undefined) {
    if (
      !isFiniteNumber(targetMassRatio) ||
      targetMassRatio <= 0 ||
      targetMassRatio > 1
    ) {
      add(
        'analysis-response-spectrum-target-invalid',
        `累计质量参与比目标 targetMassRatio=${describeValue(targetMassRatio)} 非法：` +
          '必须是 0 < 目标 ≤ 1 的有限数（缺省 0.9）。',
        'error',
        `${path}.targetMassRatio`,
      )
    }
  }
  const maxModes = config['maxModes']
  if (
    maxModes !== undefined &&
    (typeof maxModes !== 'number' || !Number.isInteger(maxModes) || maxModes < 1)
  ) {
    add(
      'analysis-response-spectrum-max-modes-invalid',
      `maxModes=${describeValue(maxModes)} 非法：必须是 ≥ 1 的整数。`,
      'error',
      `${path}.maxModes`,
    )
  }

  const directions = config['directions']
  if (!Array.isArray(directions)) {
    add(
      'analysis-response-spectrum-directions-invalid',
      `directions=${describeValue(directions)} 非法：必须是数组 ` +
        '[{ dir: 0|1|2（X/Y/Z）, spectrum: { points, kind, interpolation? }, factor? }]；' +
        '平台不内置任何规范谱，至少要给一个方向的谱。',
      'error',
      `${path}.directions`,
    )
    return
  }
  if (directions.length === 0) {
    add(
      'analysis-response-spectrum-directions-empty',
      `directions 是空数组：反应谱分析至少要有一条谱（由用户或规范插件提供）。`,
      'error',
      `${path}.directions`,
    )
    return
  }
  const seen = new Set<number>()
  for (let index = 0; index < directions.length; index++) {
    const entry: unknown = directions[index]
    const entryPath = `${path}.directions[${index}]`
    if (!isRecord(entry)) {
      add(
        'analysis-response-spectrum-direction-invalid',
        `${entryPath} 必须是对象 { dir, spectrum, factor? }（实际 ${describeValue(entry)}）。`,
        'error',
        entryPath,
      )
      continue
    }
    const dir = entry['dir']
    if (typeof dir !== 'number' || (dir !== 0 && dir !== 1 && dir !== 2)) {
      add(
        'analysis-response-spectrum-dir-invalid',
        `${entryPath}.dir=${describeValue(dir)} 非法：只接受 0（X）/ 1（Y）/ 2（Z）。`,
        'error',
        `${entryPath}.dir`,
      )
    } else if (seen.has(dir)) {
      add(
        'analysis-response-spectrum-dir-duplicate',
        `方向 ${['X', 'Y', 'Z'][dir]} 出现了多条谱（${entryPath} 重复）：` +
          '同一方向的多个谱既不是叠加也不是取大，请合并成一条或分两次分析。',
        'error',
        `${entryPath}.dir`,
      )
    } else {
      seen.add(dir)
    }
    const factor = entry['factor']
    if (factor !== undefined && (!isFiniteNumber(factor))) {
      add(
        'analysis-response-spectrum-factor-invalid',
        `${entryPath}.factor=${describeValue(factor)} 非法：多方向合成系数必须是有限数。`,
        'error',
        `${entryPath}.factor`,
      )
    }
    checkDocumentSpectrumSpec(entry['spectrum'], `${entryPath}.spectrum`, add)
  }
}

/** 文档层单条谱数据的合法性（点列 / 量纲 / 插值方式）。 */
function checkDocumentSpectrumSpec(raw: unknown, path: string, add: AddIssue): void {
  if (!isRecord(raw)) {
    add(
      'analysis-response-spectrum-spec-invalid',
      `${path} 必须是对象 { points, kind, interpolation? }（实际 ${describeValue(raw)}）。`,
      'error',
      path,
    )
    return
  }
  const kind = raw['kind']
  if (kind !== 'acceleration' && kind !== 'displacement') {
    add(
      'analysis-response-spectrum-kind-invalid',
      `${path}.kind=${describeValue(kind)} 非法：只接受 'acceleration'（伪加速度谱，m/s²）` +
        '或 \'displacement\'（位移谱，m）。量纲判断错会让响应差一个 ω² 因子。',
      'error',
      `${path}.kind`,
    )
  }
  const interpolation = raw['interpolation']
  if (
    interpolation !== undefined &&
    interpolation !== 'linear' &&
    interpolation !== 'log-log'
  ) {
    add(
      'analysis-response-spectrum-interpolation-invalid',
      `${path}.interpolation=${describeValue(interpolation)} 非法：只接受 'linear' 或 'log-log'（缺省 linear）。`,
      'error',
      `${path}.interpolation`,
    )
  }
  const effectiveInterpolation = interpolation === 'log-log' ? 'log-log' : 'linear'
  const points = raw['points']
  if (!Array.isArray(points) || points.length === 0) {
    add(
      'analysis-response-spectrum-points-invalid',
      `${path}.points 必须是非空数组（实际 ${describeValue(points)}）：` +
        '至少一个 { period（s）, value } 数据点。',
      'error',
      `${path}.points`,
    )
    return
  }
  let previousPeriod: number | undefined
  let positivityReported = false
  for (let index = 0; index < points.length; index++) {
    const point: unknown = points[index]
    const pointPath = `${path}.points[${index}]`
    if (!isRecord(point)) {
      add(
        'analysis-response-spectrum-point-invalid',
        `${pointPath} 必须是对象 { period, value }（实际 ${describeValue(point)}）。`,
        'error',
        pointPath,
      )
      continue
    }
    const period = point['period']
    if (typeof period !== 'number' || !Number.isFinite(period) || period < 0) {
      add(
        'analysis-response-spectrum-period-invalid',
        `${pointPath}.period=${describeValue(period)} 非法：必须是 ≥ 0 的有限数（单位 s）。`,
        'error',
        `${pointPath}.period`,
      )
    } else {
      if (previousPeriod !== undefined && !(period > previousPeriod)) {
        add(
          'analysis-response-spectrum-period-order',
          `${path}.points 的周期必须严格升序：${pointPath}.period=${String(period)} ` +
            `不大于前一个 ${String(previousPeriod)}。乱序点列会让同一周期落在不同插值区间。`,
          'error',
          `${pointPath}.period`,
        )
      }
      previousPeriod = period
      if (effectiveInterpolation === 'log-log' && !(period > 0) && !positivityReported) {
        positivityReported = true
        add(
          'analysis-response-spectrum-log-log-period',
          `${path} 使用 log-log 插值，但 ${pointPath}.period=${String(period)}：` +
            '对数插值要求周期 > 0。若谱在 T=0 处有值（如 PGA），请显式写 interpolation: \'linear\'。',
          'error',
          `${pointPath}.period`,
        )
      }
    }
    const value = point['value']
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      add(
        'analysis-response-spectrum-value-invalid',
        `${pointPath}.value=${describeValue(value)} 非法：谱值是幅值，必须是有限非负数。`,
        'error',
        `${pointPath}.value`,
      )
    } else if (
      effectiveInterpolation === 'log-log' &&
      !(value > 0) &&
      !positivityReported
    ) {
      positivityReported = true
      add(
        'analysis-response-spectrum-log-log-value',
        `${path} 使用 log-log 插值，但 ${pointPath}.value=${String(value)}：` +
          '对数插值要求谱值 > 0。请换一组点列，或显式写 interpolation: \'linear\'。',
        'error',
        `${pointPath}.value`,
      )
    }
  }
}

/**
 * 读取顶层数组；缺字段/类型不对时报告并返回空数组继续。
 *
 * 断言说明：这里只排除 `null` 与非对象元素。字段级合法性由后续 check
 * 逐项报告，且所有字段访问都有守卫，所以不会因为缺字段抛异常。
 */
function arrayOf<T>(value: unknown, path: string, add: AddIssue): readonly T[] {
  if (!Array.isArray(value)) {
    add(
      'document-malformed',
      `文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '已按空数组继续，其余问题仍会列出。',
      'error',
      path,
    )
    return []
  }
  const valid: T[] = []
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) {
      add(
        'document-malformed',
        `文档字段 ${path}[${index}] 必须是对象；已跳过该条目，其余问题仍会列出。`,
        'error',
        `${path}[${index}]`,
      )
      continue
    }
    valid.push(item as T)
  }
  return valid
}

/** 读取字符串数组；缺字段/类型不对时报告并返回空数组继续。 */
function stringArray(value: unknown, path: string, add: AddIssue): readonly string[] {
  if (!Array.isArray(value)) {
    add(
      'document-malformed',
      `文档字段 ${path} 必须是字符串数组（实际 ${describeValue(value)}）；已按空数组继续。`,
      'error',
      path,
    )
    return []
  }
  const valid: string[] = []
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string') {
      add(
        'document-malformed',
        `文档字段 ${path}[${index}] 必须是字符串（实际 ${describeValue(item)}）；已跳过该条目。`,
        'error',
        `${path}[${index}]`,
      )
      continue
    }
    valid.push(item)
  }
  return valid
}

/* ────────────────────────────── 结构辅助 ────────────────────────────── */

/**
 * 收集一类实体的 id，报告非法值与重复。
 *
 * id 只在**同一类实体**内要求唯一：引用字段本身带类型
 * （`member.sectionId` 只会在截面里找），跨类同号不构成歧义。
 * 实际分配用文档级的单一 `nextId`，所以正常文档也不会跨类重号。
 */
function collectIds<T extends { readonly id: number }>(
  entities: readonly T[],
  duplicateCode: string,
  invalidCode: string,
  label: string,
  add: AddIssue,
): Set<number> {
  const ids = new Set<number>()
  for (const entity of entities) {
    if (!Number.isInteger(entity.id) || entity.id <= 0) {
      add(
        invalidCode,
        `${label} id 必须是正整数，实际 ${describeValue(entity.id)}；` +
          '非正/非整数 id 会让引用与 nextId 高水位都不可靠。',
        'error',
        entity.id,
      )
      continue
    }
    if (ids.has(entity.id)) {
      add(duplicateCode, `${label} id 重复: ${entity.id}`, 'error', entity.id)
    }
    ids.add(entity.id)
  }
  return ids
}

/** 文档中已发出的最大实体 id（忽略非法 id；没有任何实体时为 0）。 */
function maxEntityId(collections: readonly (readonly { readonly id: number }[])[]): number {
  let max = 0
  for (const collection of collections) {
    for (const entity of collection) {
      if (Number.isInteger(entity.id) && entity.id > max) max = entity.id
    }
  }
  return max
}

/** 坐标的可读形式（米），用于问题说明。 */
function formatPoint(point: Point3): string {
  return `(${point[0]}, ${point[1]}, ${point[2]}) m`
}

/** 构件端点坐标（米）；构件没有合法控制点时返回 undefined。 */
function endpointPoint(member: DocumentMember, end: MemberEnd): Point3 | undefined {
  if (!Array.isArray(member.points)) return undefined
  const point = end === 'i' ? member.points[0] : member.points[member.points.length - 1]
  return isPoint3(point) ? point : undefined
}

/** 四角点的运行时守卫：恰好 4 个合法三维点。 */
function isCorners4(value: unknown): value is readonly [Point3, Point3, Point3, Point3] {
  return Array.isArray(value) && value.length === 4 && value.every((point) => isPoint3(point))
}

/** 向量差（`a − b`）。 */
function sub3(a: Point3, b: Point3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** 叉积。 */
function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/**
 * 四边形的 Newell 法向量（未归一化，`|N| = 2×面积`）。
 *
 * 以首点为原点做差：大坐标下直接算 `Σ p_i × p_{i+1}` 会有相消误差，
 * 而平移不改变闭合多边形的 Newell 和。
 */
function quadNormal(
  corners: readonly [Point3, Point3, Point3, Point3],
): [number, number, number] {
  const origin = corners[0]
  let nx = 0
  let ny = 0
  let nz = 0
  for (const [index, corner] of corners.entries()) {
    const next = corners[(index + 1) % corners.length]
    if (next === undefined) continue
    const a = sub3(corner, origin)
    const b = sub3(next, origin)
    const c = cross3(a, b)
    nx += c[0]
    ny += c[1]
    nz += c[2]
  }
  return [nx, ny, nz]
}

/** 数值的紧凑显示；`toPrecision` 用来消掉浮点累加尾差。 */
function formatNumber(value: number): string {
  return String(Number(value.toPrecision(6)))
}

function formatTriple(x: number, y: number, z: number): string {
  return `(${formatNumber(x)}, ${formatNumber(y)}, ${formatNumber(z)})`
}

/** 安全取分量的数值：非法值已单独报告，这里只负责求和。 */
function finiteOrZero(value: unknown): number {
  return isFiniteNumber(value) ? value : 0
}

/** 结点荷载是否至少有一个**有限且非零**的分量。 */
function hasAnyComponent(components: NodalLoad['components']): boolean {
  return NODAL_COMPONENT_KEYS.some((key) => {
    const value = components[key]
    return isFiniteNumber(value) && value !== 0
  })
}

/**
 * 读取库来源；不是 `library` 时返回 undefined（手填 / 字段不合法）。
 *
 * 只用于溯源与去重；字段缺失时按"没有来源"处理，不阻止打开。
 */
function libraryOrigin(origin: DefinitionOrigin | undefined): {
  readonly libraryId: string
  readonly libraryVersion: string
  readonly entryId: string
} | undefined {
  if (!isRecord(origin) || origin['kind'] !== 'library') return undefined
  const libraryId = origin['libraryId']
  const libraryVersion = origin['libraryVersion']
  const entryId = origin['entryId']
  if (!isString(libraryId) || !isString(libraryVersion) || !isString(entryId)) return undefined
  return { libraryId, libraryVersion, entryId }
}

/**
 * 检查 origin 的形状；合法返回 undefined，非法返回可操作原因。
 *
 * origin 不驱动计算，但把它静默当成"无来源"会让 ADR-0019 的去重与溯源
 * 被绕过（看起来像手填，其实是从库导入的残损记录）——所以报 warning。
 */
function originProblem(origin: unknown): string | undefined {
  if (origin === undefined) return undefined
  if (!isRecord(origin)) return 'origin 必须是对象'
  if (origin['kind'] === 'manual') {
    const note = origin['note']
    return note === undefined || typeof note === 'string'
      ? undefined
      : 'manual 的 note 必须是字符串'
  }
  if (origin['kind'] === 'library') {
    if (!isString(origin['libraryId'])) return 'library 缺少 libraryId（字符串）'
    if (!isString(origin['libraryVersion'])) return 'library 缺少 libraryVersion（字符串）'
    if (!isString(origin['entryId'])) return 'library 缺少 entryId（字符串）'
    return undefined
  }
  return "origin.kind 必须是 'manual' 或 'library'"
}

/**
 * 组合截面**分区**的参数校验。
 *
 * 与单材料截面的参数校验同一口径（形状参数表来自 `section-shapes.ts`），
 * 但**必须单独走一遍**：分区的参数在 `part.params` 里，主循环那套只校验
 * `section.params`。这里同样**不调用** `compute`（校验器承诺不抛异常），
 * 只查"分区形状公式能不能拿到参数"。
 */
function checkCompositePartParams(
  partLabel: string,
  spec: { readonly kind: string; readonly params: Readonly<Record<string, SectionParamSpec>> },
  params: unknown,
  subject: number,
  add: AddIssue,
): void {
  if (!isRecord(params)) {
    add(
      'section-part-params-invalid',
      `${partLabel} 的 params 必须是对象（键名由形状 ${spec.kind} 决定，单位米）；` +
        '分区没有尺寸就算不出 A/Iu/Iv，组合截面也无从折算。',
      'error',
      subject,
    )
    return
  }
  const missing = Object.entries(spec.params)
    .filter(([key, meta]) => meta.required && !isFiniteNumber(params[key]))
    .map(([key, meta]) => `${key}（${meta.label}）`)
  if (missing.length > 0) {
    add(
      'section-part-params-missing',
      `${partLabel} 是形状 ${spec.kind}，但 params 缺少必需参数：${missing.join(' / ')}。` +
        '单位是米；请补上这些尺寸，分区特性由该形状自己的公式算。',
      'error',
      subject,
    )
  }
  const nonPositive = Object.entries(spec.params)
    .filter(
      ([key]) =>
        params[key] !== undefined && !(isFiniteNumber(params[key]) && params[key] > 0),
    )
    .map(([key]) => key)
  if (nonPositive.length > 0) {
    add(
      'section-part-params-invalid',
      `${partLabel} 的 params 中 ${nonPositive.join(' / ')} 不是正的有限数；` +
        '尺寸为 0/负/NaN 会让分区特性（乃至整张刚度矩阵）失去物理意义。请改正这些参数（米）。',
      'error',
      subject,
    )
  }
  const unknown = Object.keys(params).filter((key) => !Object.hasOwn(spec.params, key))
  if (unknown.length > 0) {
    add(
      'section-part-params-unknown',
      `${partLabel} 的 params 里有形状 ${spec.kind} 不认识的键：${unknown.join(' / ')}；` +
        `该形状可用参数：${Object.keys(spec.params).join(' / ')}。拼错的键会被公式忽略。`,
      'warning',
      subject,
    )
  }
}

/**
 * 组合截面分区校验（`shape === 'composite'`）。
 *
 * 契约（任务 T15 期 1）：
 *  - `parts` 必须存在、是数组、至少 2 个分区；
 *  - 每个分区的 `materialId` 必须指向文档里存在的材料；
 *  - 分区形状必须是**非 composite** 的已注册单材料形状（不允许嵌套）；
 *  - 分区的 `params` 按该形状的参数表校验（缺失/非正/拼错键）；
 *  - `offset` 给出时必须是两个有限数（米）。
 *
 * 级别口径与单材料截面一致：**结构性问题**（缺分区、材料悬空、嵌套）一律 error
 * ——它们会让派生算不出来或算出另一套截面；拼错的参数键只 warning
 * （分区可能本来就不需要该键，且已打开的老文档不应该因为多个字段就打不开）。
 *
 * 本函数**不调用 compute**：compute 遇到几何自相矛盾会抛错，而 `validateProjectDocument`
 * 承诺面对畸形文档只报问题、不抛异常。几何矛盾留给派生显式失败。
 */
function checkCompositeParts(
  section: SectionDef,
  materialIds: ReadonlySet<number>,
  add: AddIssue,
): void {
  const label = `截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）`
  const parts: unknown = section.parts
  if (!Array.isArray(parts)) {
    add(
      'section-parts-missing',
      `${label} 的形状是 composite，但 parts ` +
        `${parts === undefined ? '缺失' : `不是数组（实际 ${describeValue(parts)}）`}；` +
        '组合截面必须给出至少 2 个分区（每块：materialId / shape / params，单位米），' +
        '否则派生拿不到任何几何。单块截面请直接用对应形状（rect / ring / h …）。',
      'error',
      section.id,
    )
    return
  }
  if (parts.length < 2) {
    add(
      'section-parts-too-few',
      `${label} 的形状是 composite，但只有 ${parts.length} 个分区；` +
        '组合截面至少要 2 块不同几何/材料的分区。只有一块时请直接用该形状的单材料截面' +
        '（单材料形状已经能算 A/Iu/Iv/J，不需要换算）。',
      'error',
      section.id,
    )
  }

  for (const [index, part] of parts.entries()) {
    const partLabel = `${label} 的第 ${index + 1} 个分区`
    if (!isRecord(part)) {
      add(
        'section-part-invalid',
        `${partLabel} 必须是对象（含 materialId / shape / params），实际 ${describeValue(part)}；` +
          '分区来自外部文档，不能假设它一定符合 SectionDef.parts 的类型。',
        'error',
        section.id,
      )
      continue
    }

    const materialId = part['materialId']
    if (!Number.isInteger(materialId) || !isFiniteNumber(materialId) || materialId <= 0) {
      add(
        'section-part-material-invalid',
        `${partLabel} 的 materialId=${describeValue(materialId)} 必须是正整数；` +
          '分区靠它查材料 E 算模量比 n = E_i / E_ref，id 非法时整条组合截面无从折算。',
        'error',
        section.id,
      )
    } else if (!materialIds.has(materialId)) {
      add(
        'section-part-material-missing',
        `${partLabel} 引用了不存在的材料 ${describeValue(materialId)}：文档里没有这个材料定义。` +
          '请补上 MaterialDef（或在材料库里导入一条）并让分区引用它，' +
          '否则派生取不到 E、算不出模量比 n。',
        'error',
        section.id,
      )
    }

    const role = part['role']
    if (role !== undefined && !includesValue(COMPOSITE_PART_ROLES, role)) {
      add(
        'section-part-role-invalid',
        `${partLabel} 的 role=${describeValue(role)} 无法识别；` +
          `可用角色：${COMPOSITE_PART_ROLES.join(' / ')}。` +
          '角色只影响验算取用与计算书表述（不参与刚度），派生会按 other 处理。',
        'warning',
        section.id,
      )
    }

    const offset = part['offset']
    if (offset !== undefined) {
      const validOffset =
        Array.isArray(offset) && offset.length === 2 && offset.every((value) => isFiniteNumber(value))
      if (!validOffset) {
        add(
          'section-part-offset-invalid',
          `${partLabel} 的 offset 必须是 2 个有限数值 [Δb, Δh]（米，分区形心相对截面参考点），` +
            `实际 ${describeValue(offset)}；偏移为 NaN / Infinity 会让组合形心与平行轴项一起失去意义。`,
          'error',
          section.id,
        )
      }
    }

    const partShape = part['shape']
    if (partShape === 'composite') {
      add(
        'section-part-nested-composite',
        `${partLabel} 的 shape 是 composite：**不允许嵌套复合截面**。` +
          '嵌套会让"参考材料"套娃（内层按哪个 E_ref 折算？），换算截面的一次性折算不变式也不再成立。' +
          '请把内层分区摊平到外层 parts 里。',
        'error',
        section.id,
      )
      continue
    }
    const partSpec =
      typeof partShape === 'string' ? BUILTIN_SECTION_SHAPES.get(partShape) : undefined
    if (partSpec === undefined) {
      add(
        'section-part-shape-unknown',
        `${partLabel} 的形状 ${describeValue(partShape)} 没有内置计算公式；` +
          `分区只能使用单材料形状：${SINGLE_MATERIAL_SHAPE_KINDS.join(' / ')}。` +
          '组合截面不允许嵌套（不要再用 composite），也不允许引用未登记的自定义形状。',
        'error',
        section.id,
      )
      continue
    }

    checkCompositePartParams(partLabel, partSpec, part['params'], section.id, add)

    // polygon 分区的轮廓与顶层 `outline` 同一口径：点列放不进 params。
    if (partSpec.kind === 'polygon') {
      const outline = part['outline']
      if (!Array.isArray(outline) || outline.length < 3) {
        add(
          'section-part-outline-invalid',
          `${partLabel} 是形状 polygon，但 outline 不是至少 3 个点的数组（米，逆时针）；` +
            '轮廓点写在分区的 outline 字段，`params` 放不下点列。没有轮廓就算不出分区面积与惯性矩。',
          'error',
          section.id,
        )
      } else {
        const badIndex = outline.findIndex(
          (point: unknown) =>
            !Array.isArray(point) ||
            point.length !== 2 ||
            !point.every((value) => isFiniteNumber(value)),
        )
        if (badIndex >= 0) {
          add(
            'section-part-outline-invalid',
            `${partLabel} 的 outline 第 ${badIndex + 1} 个点不是 2 个有限数值（米）；` +
              'NaN / Infinity 会污染整张刚度矩阵。',
            'error',
            section.id,
          )
        }
      }
    }
  }
}

/**
 * 校验一组荷载（荷载样式持有的那一组）。
 *
 * v1 的荷载挂在工况上，v2 挂在样式上；**校验规则完全不变**，只是
 * 报告的"主人"从工况换成样式。同一 `loads` 数组只在这里校验一次，
 * 不随引用它的工况数量重复报同一处问题。
 *
 * 冲突检测的范围是**一个样式内**：同一物理结点上两条声明会被派生静默相加，
 * 必须在派生前列出。跨样式/跨工况在同一结点施荷是正常用法（恒载一条、风载一条），
 * 不在此列——但同一工况展开后若两个样式撞在同一结点，派生会显式失败。
 */
function checkLoads(
  owner: string,
  loads: readonly Load[],
  memberIds: ReadonlySet<number>,
  memberById: ReadonlyMap<number, DocumentMember>,
  materialById: ReadonlyMap<number, MaterialDef>,
  subject: number,
  add: AddIssue,
): void {
  const nodalGroups = new Map<string, NodalLoadGroup>()
  /** 本样式里是否出现温度荷载 / 外力荷载（用于"混用"warning）。 */
  let hasTemperature = false
  let hasExternal = false
  for (const load of loads) {
    // 运行时可能来自新版本或手改 JSON：`null` / 字符串不是荷载对象。
    // 不先守卫的话，下一行的 `load.kind` 会抛 TypeError——校验器承诺"报问题并继续"。
    const rawLoad: unknown = load
    if (!isRecord(rawLoad)) {
      add(
        'document-malformed',
        `${owner} 的荷载条目不是对象（实际 ${describeValue(rawLoad)}）；` +
          '已跳过该条荷载，其余问题仍会列出。',
        'error',
        subject,
      )
      continue
    }
    if (load.kind === 'temperature') {
      hasTemperature = true
      checkTemperatureLoad(load, owner, memberIds, memberById, materialById, subject, add)
      continue
    }
    if (load.kind === 'line' || load.kind === 'surface') {
      hasExternal = true
      if (!memberIds.has(load.member)) {
        add(
          'load-member-missing',
          `${owner} 的荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
            '请修正引用，否则这组荷载会被静默丢掉。',
          'error',
          subject,
        )
      }
      if (!includesValue(LOAD_DIRECTIONS, load.direction)) {
        add(
          'load-direction-unknown',
          `${owner} 的荷载方向 ${describeValue(load.direction)} 不被本程序识别；` +
            `可用值：${LOAD_DIRECTIONS.join(' / ')}。`,
          'warning',
          subject,
        )
      }
      if (!isFiniteNumber(load.q)) {
        add(
          'load-magnitude-invalid',
          `${owner} 的荷载集度 q=${describeValue(load.q)} 必须是有限数值；` +
            'NaN / Infinity 会一路流进求解。',
          'error',
          subject,
        )
      }
      continue
    }

    // 静态类型这里只剩 NodalLoad，但运行时可能来自更新版本的未知 kind。
    const rawKind: unknown = load.kind
    if (rawKind !== 'nodal') {
      add(
        'document-malformed',
        `${owner} 的荷载种类 ${describeValue(rawKind)} 不被本程序识别；` +
          '已跳过该条荷载，其余问题仍会列出。',
        'error',
        subject,
      )
      continue
    }
    hasExternal = true

    if (!isRecord(load.components)) {
      add(
        'document-malformed',
        `${owner} 在构件 ${formatScalar(load.member)} 的 ${formatScalar(load.end)} 端声明了` +
          '结点荷载，但缺少 components（或不是对象）；已跳过该条荷载。',
        'error',
        subject,
      )
      continue
    }
    const components = load.components

    let componentsInvalid = false
    for (const key of NODAL_COMPONENT_KEYS) {
      const value = components[key]
      if (value !== undefined && !isFiniteNumber(value)) {
        add(
          'nodal-load-component-invalid',
          `${owner} 的结点荷载分量 ${key}=${describeValue(value)} 不是有限数值；` +
            'NaN / Infinity 会污染整个工况的结果。',
          'error',
          subject,
        )
        componentsInvalid = true
      }
    }
    if (componentsInvalid) continue

    const member = memberById.get(load.member)
    if (!member) {
      add(
        'load-member-missing',
        `${owner} 的结点荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
          '请修正引用，否则这组荷载会被静默丢掉。',
        'error',
        subject,
      )
      continue
    }

    const endKnown = includesValue(MEMBER_ENDS, load.end)
    if (!endKnown) {
      add(
        'load-end-invalid',
        `${owner} 的结点荷载端部 ${describeValue(load.end)} 不被本程序识别；` +
          `可用值：${MEMBER_ENDS.join(' / ')}。`,
        'warning',
        subject,
      )
      continue
    }

    const point = endpointPoint(member, load.end)
    if (!point) {
      add(
        'load-endpoint-missing',
        `${owner} 的结点荷载锚定在构件 ${formatScalar(member.id)} 的 ${formatScalar(load.end)} 端，` +
          '但该构件没有合法控制点、无法定位端点；请先修正构件几何。',
        'error',
        member.id,
      )
      continue
    }

    if (!hasAnyComponent(components)) {
      add(
        'nodal-load-empty',
        `${owner} 在构件 ${formatScalar(member.id)} 的 ${formatScalar(load.end)} 端声明了结点荷载，` +
          '但六个分量全为空或全零；这条荷载不会产生任何作用，请补上分量或删除它。',
        'error',
        subject,
      )
    }

    // 同一样式里，端点坐标量化到同一结点键的多条声明合并为一组；
    // 跨样式/跨工况重复（恒载一条、活载一条）是正常用法，不在此列。
    const key = nodeKey(point)
    const existing = nodalGroups.get(key)
    if (existing) {
      existing.entries.push({ member: load.member, end: load.end })
      existing.total.fx += finiteOrZero(components.fx)
      existing.total.fy += finiteOrZero(components.fy)
      existing.total.fz += finiteOrZero(components.fz)
      existing.total.mx += finiteOrZero(components.mx)
      existing.total.my += finiteOrZero(components.my)
      existing.total.mz += finiteOrZero(components.mz)
    } else {
      nodalGroups.set(key, {
        point,
        entries: [{ member: load.member, end: load.end }],
        total: {
          fx: finiteOrZero(components.fx),
          fy: finiteOrZero(components.fy),
          fz: finiteOrZero(components.fz),
          mx: finiteOrZero(components.mx),
          my: finiteOrZero(components.my),
          mz: finiteOrZero(components.mz),
        },
      })
    }
  }

  for (const group of nodalGroups.values()) {
    if (group.entries.length <= 1) continue
    const endpoints = group.entries
      .map((entry) => `(构件 ${formatScalar(entry.member)}, ${formatScalar(entry.end)} 端)`)
      .join('、')
    add(
      'nodal-load-conflict',
      `${owner} 在结点 ${formatPoint(group.point)} 有多处结点荷载声明` +
        `（${endpoints}）；合并后的合力 ${formatTriple(group.total.fx, group.total.fy, group.total.fz)} N、` +
        `合力矩 ${formatTriple(group.total.mx, group.total.my, group.total.mz)} N·m。` +
        '校验器负责在派生前列出冲突；派生遇到冲突必须显式失败，不能静默累加。' +
        '请显式合并成一条，或删除多余的声明。',
      'error',
      subject,
    )
  }

  // 温度与外力在**同一样式**里混用：可以算（两者线性叠加），但结果同时含两者。
  // 这是 warning 而不是 error——分开查看 / 分开组合是用户的合法选择，
  // 只是必须明说"这条工况的结果不是纯温度、也不是纯外力"。
  if (hasTemperature && hasExternal) {
    add(
      'pattern-temperature-mixed-with-forces',
      `${owner} 同时含有温度荷载与结点 / 线 / 面荷载：温度按**约束应变**派生、` +
        '外力按常规荷载派生，两者会**线性叠加**进同一工况结果。' +
        '这通常是合法的组合，但"只改温度"或"只改外力"都会影响同一份结果；' +
        '若要分开查看，请把温度与外力拆成两个样式（再各建工况 / 组合）。',
      'warning',
      subject,
    )
  }
}

/**
 * 单条**温度荷载**的字段校验（文档层）。
 *
 * 只判断"字段本身是否可解释"：
 *  - `dtUniform` / `dtGradient` 必须是有限数；
 *  - `alpha`（若给出）必须是正的有限数；
 *  - 两者不能同时为 0（这条荷载不产生任何作用）；
 *  - `alpha` 缺省时，构件材料必须有 `alphaT`（否则派生没有可用的 α，不猜）。
 *
 * "这个截面 / 单元能不能承受温度"（截面高度、局部轴、壳 / 杆）留给派生层——
 * 那需要截面几何与派生规则，文档层没有这个上下文；在这里猜会与派生分叉。
 */
function checkTemperatureLoad(
  load: TemperatureLoad,
  owner: string,
  memberIds: ReadonlySet<number>,
  memberById: ReadonlyMap<number, DocumentMember>,
  materialById: ReadonlyMap<number, MaterialDef>,
  subject: number,
  add: AddIssue,
): void {
  const memberLabel = `构件 ${formatScalar(load.member)}`
  if (!memberIds.has(load.member)) {
    add(
      'load-member-missing',
      `${owner} 的温度荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
        '请修正引用，否则这组荷载会被静默丢掉。',
      'error',
      subject,
    )
  }

  const dtUniform = load.dtUniform
  const dtUniformValid = isFiniteNumber(dtUniform)
  if (!dtUniformValid) {
    add(
      'temperature-dt-invalid',
      `${owner} 的${memberLabel}温度荷载 dtUniform=${describeValue(dtUniform)} 必须是有限数值（K）；` +
        'NaN / Infinity 会一路流进求解，让整条工况结果变成 NaN。',
      'error',
      subject,
    )
  }
  const dtGradient = load.dtGradient
  const dtGradientValid = dtGradient === undefined || isFiniteNumber(dtGradient)
  if (!dtGradientValid) {
    add(
      'temperature-dt-invalid',
      `${owner} 的${memberLabel}温度荷载 dtGradient=${describeValue(dtGradient)} 必须是有限数值（K）；` +
        '梯度为 NaN / Infinity 会让自由曲率与热弯矩失去意义。',
      'error',
      subject,
    )
  }
  if (dtUniformValid && dtGradientValid && dtUniform === 0 && (dtGradient ?? 0) === 0) {
    add(
      'temperature-empty',
      `${owner} 的${memberLabel}温度荷载 dtUniform 与 dtGradient 都是 0：` +
        '这条荷载不产生任何约束应变，却会以"施加了温度"的身份进入模型。' +
        '请给出非零升温或梯度，或删除该条荷载。',
      'error',
      subject,
    )
  }

  const alpha = load.alpha
  if (alpha !== undefined && (!isFiniteNumber(alpha) || alpha <= 0)) {
    add(
      'temperature-alpha-invalid',
      `${owner} 的${memberLabel}温度荷载 alpha=${describeValue(alpha)} 必须是正的有限数（1/K）；` +
        'α ≤ 0 表示温度不产生应变或反向应变，物理上不成立。',
      'error',
      subject,
    )
  }

  // α 缺省链：荷载显式值 → 构件材料 alphaT → 显式失败（不猜）。
  // 材料/构件引用悬空由其它检查报告；这里只在**能解析到材料**时判断缺省链。
  if (!memberIds.has(load.member)) return
  const member = memberById.get(load.member)
  if (member === undefined || member.materialId === undefined) return
  const material = materialById.get(member.materialId)
  if (material === undefined) return

  const materialAlpha = material.alphaT
  const materialAlphaValid =
    materialAlpha !== undefined && isFiniteNumber(materialAlpha) && materialAlpha > 0
  if (alpha === undefined) {
    if (materialAlpha === undefined) {
      add(
        'temperature-alpha-missing',
        `${owner} 的${memberLabel}温度荷载没有给出 alpha，而构件材料 ` +
          `${formatScalar(material.name)}（id ${formatScalar(material.id)}）也没有 alphaT：` +
          '派生没有可用的线膨胀系数，**不猜一个值**。' +
          '请在荷载里给 alpha，或在材料定义里补 alphaT（1/K）。',
        'error',
        subject,
      )
    }
    // 材料 alphaT 非法时 material-alphaT-invalid 已经在材料段报告；这里不重复。
    return
  }
  if (materialAlphaValid && Math.abs(alpha - materialAlpha) / materialAlpha > 1e-9) {
    add(
      'temperature-alpha-overridden',
      `${owner} 的${memberLabel}温度荷载显式 alpha=${formatScalar(alpha)} 与构件材料的 ` +
        `alphaT=${formatScalar(materialAlpha)} 不同：派生**以荷载值为准**（荷载级覆盖材料级）。` +
        '若不是有意覆盖，请删除荷载的 alpha 或改回材料值。',
      'warning',
      subject,
    )
  }
}

/**
 * 校验 Link（两结点线性连接）的坐标与刚度。
 *
 * 这里查的是**能不能派生出一个有物理意义、且内核会接受**的 Link：
 *
 * | 问题 | 后果 | 级别 |
 * |---|---|---|
 * | 坐标不是 3 个有限数 | 派生 `nodeKey` 得到 `NaN,NaN,NaN`，所有坏坐标会并成同一结点 | error |
 * | 刚度不是 6 个有限数 / 含负值 | 负刚度自激失稳；`NaN` 让整体矩阵 NaN | error |
 * | 六个刚度全为 0 | 什么也不连接，等于没建；且会让相关自由度矩阵奇异 | error |
 * | 两端坐标量化到同一结点 | 内核允许 `addLink(n, n, ...)`，但**刚度贡献为零**（四个项互相抵消） | warning（说明它不生效） |
 *
 * 负刚度/非有限刚度分成两个码而不是一个：`link-stiffness-negative` 是工程上
 * "写错符号"，`link-stiffness-nonfinite` 是数据坏了，修法不同。
 *
 * 本函数同样遵守"不抛异常"的承诺：Link 可能来自手改 JSON，字段可能是
 * `null` / 标量 / 下标越界。所有访问都先做形状检查。
 */
function checkLinks(
  links: readonly unknown[],
  add: AddIssue,
): void {
  for (const link of links) {
    // 非对象的 Link（`null` / 字符串 / 数组）先报形状，继续看下一个。
    if (!isRecord(link)) {
      add(
        'link-malformed',
        `Link 条目必须是对象（实际 ${describeValue(link)}）；无法读取 id / positions / stiffness，已跳过该条。`,
        'error',
      )
      continue
    }
    // id 的正整数/重复已由 collectIds 统一检查；这里需要 id 给问题定位。
    const linkId: unknown = link['id']

    // ── positions：两个三维有限坐标 ────────────────────────────────
    const positions: unknown = link['positions']
    if (!Array.isArray(positions) || positions.length !== 2) {
      add(
        'link-positions-invalid',
        `Link ${formatScalar(linkId)} 的 positions 必须是**两个**坐标，每个 [x,y,z]（米）；` +
          `实际 ${describeValue(positions)}。Link 用坐标对表达两个端点（文档层结点是派生产物，没有可引用的结点 id）。`,
        'error',
        typeof linkId === 'number' ? linkId : undefined,
      )
    } else {
      const badIndex = positions.findIndex((point: unknown) => !isPoint3(point))
      if (badIndex >= 0) {
        add(
          'link-positions-invalid',
          `Link ${formatScalar(linkId)} 的第 ${formatScalar(badIndex + 1)} 个坐标 ` +
            `${describeValue(positions[badIndex])} 不是 3 个有限数（米）：` +
            'NaN / Infinity 会让结点合并键失真，多个坏坐标会并成同一个结点。',
          'error',
          typeof linkId === 'number' ? linkId : undefined,
        )
      } else {
        // 形状已确认，取出两个坐标做"自连接"提示。断言安全：isPoint3 已确认。
        const p1 = positions[0] as Point3
        const p2 = positions[1] as Point3
        if (nodeKey(p1) === nodeKey(p2)) {
          add(
            'link-self-connection',
            `Link ${formatScalar(linkId)} 的两个坐标落进同一个结点（默认容差 ${NODE_SNAP_TOLERANCE} m）。` +
              '内核接受这种"同结点自连接"，但它的四个刚度项在同一自由度上互相抵消，**刚度贡献为零**，' +
              '求解时相关自由度可能报 MATRIX_SINGULAR。' +
              '零长度半刚性连接需要两个身份不同、坐标可重合的结点，当前文档层表达不了——' +
              '请让两个坐标错开一个大于容差的距离（例如 1 mm；内核不使用坐标，结果与零长度一致）。',
            'warning',
            typeof linkId === 'number' ? linkId : undefined,
          )
        }
      }
    }

    // ── stiffness：6 个有限非负刚度，且不能全 0 ────────────────────
    const stiffness: unknown = link['stiffness']
    if (!Array.isArray(stiffness) || stiffness.length !== 6) {
      add(
        'link-stiffness-invalid',
        `Link ${formatScalar(linkId)} 的 stiffness 必须恰好是 6 个数 ` +
          '（k1..k3 平动 N/m、k4..k6 转动 N·m/rad；0 = 该分量不连接）；' +
          `实际 ${describeValue(stiffness)}。`,
        'error',
        typeof linkId === 'number' ? linkId : undefined,
      )
      continue
    }
    // 先报非有限，再报负值：NaN 与 -1 是两类错误，修法不同（坏数据 vs 写错符号）。
    const nonFinite = stiffness.findIndex((value: unknown) => !Number.isFinite(value))
    if (nonFinite >= 0) {
      add(
        'link-stiffness-nonfinite',
        `Link ${formatScalar(linkId)} 的第 ${formatScalar(nonFinite + 1)} 个刚度 ` +
          `${formatScalar(stiffness[nonFinite])} 不是有限数：NaN / Infinity 会让整体刚度矩阵变成 NaN 或无穷。` +
          '请改成有限非负数（0 = 该分量不连接）。',
        'error',
        typeof linkId === 'number' ? linkId : undefined,
      )
      continue
    }
    const negative = stiffness.findIndex(
      (value: unknown) => typeof value === 'number' && value < 0,
    )
    if (negative >= 0) {
      add(
        'link-stiffness-negative',
        `Link ${formatScalar(linkId)} 的第 ${formatScalar(negative + 1)} 个刚度为负 ` +
          `(${formatScalar(stiffness[negative])})：负刚度会让结构自激失稳（负刚度方向"越推越走"），` +
          '内核 `addLink` 也会直接报 INVALID_MODEL。Link 的 6 个刚度必须非负。',
        'error',
        typeof linkId === 'number' ? linkId : undefined,
      )
      continue
    }
    if (stiffness.every((value: unknown) => value === 0)) {
      add(
        'link-stiffness-all-zero',
        `Link ${formatScalar(linkId)} 的 6 个刚度全是 0：它不连接任何自由度，等于没建；` +
          '"k = 0" 表示该分量**不连接**（不是无穷大刚度），六个都不连接就没有任何作用。' +
          '请至少给一个非零刚度，或删除这个 Link。',
        'error',
        typeof linkId === 'number' ? linkId : undefined,
      )
    }
  }
}

/**
 * 构件的集中塑性铰（{@link DocumentMember.plasticHinge}）检查。
 *
 * 返回值表示"本次分析里塑性铰会**真正生效**"（梁柱 + `nonlinear-static`）。
 * 生效时共旋单元的 `beta` / `offsets` 错误文案不再适用（那时派生的是
 * `frame3d-plastic`，不是共旋单元），由本函数给出针对性错误、调用方跳过通用文案；
 * 不生效时 `beta` / `offsets` 对普通单元完全合法，不能误报。
 *
 * ## 为什么容量非正也要报 error
 *
 * 内核把 `my/mz ≤ 0` 解释为"该铰不屈服"（`capacities[a] > 0` 才参与屈服判断），
 * 所以 0 不是"立即屈服"。但在文档层，"不设铰"已经有**省略该端**这一种明确写法，
 * 用 0 表达同一件事会让计算书/界面无法区分"设计者写了 0"与"漏填"；而且
 * 一旦上游把 0 当成容量的字面值传给别的求解器，就会立刻屈服。因此文档层
 * 只接受正的有限容量，"不屈服"请省略该端（派生把它写成 `Infinity`）。
 *
 * ## 只在 nonlinear-static 下生效
 *
 * 其它分析类型下字段不参与派生，报 warning 而不是 error：那份文档仍然能打开、
 * 能按线性算（塑性铰被忽略这一事实会进派生警告，而不是被静默吞掉）。
 */
function checkMemberPlasticHinge(
  member: DocumentMember,
  analysisType: unknown,
  add: AddIssue,
): boolean {
  const raw: unknown = member.plasticHinge
  if (raw === undefined) return false

  const label = `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）`
  const frameMember = member.kind === 'beam' || member.kind === 'column'
  const nonlinear = analysisType === 'nonlinear-static'

  if (!frameMember) {
    add(
      'member-plastic-hinge-not-applicable',
      `${label} 声明了 plasticHinge（集中塑性铰），但塑性铰只对梁 / 柱有意义：` +
        '板 / 墙派生 shell4，壳单元没有集中塑性铰，支撑 / 桁架杆的默认派生规则也不支持。' +
        '静默忽略会让用户以为那根构件已经设了铰，实际按弹性算。请删除 plasticHinge，' +
        '或把构件改成梁 / 柱。',
      'error',
      member.id,
    )
    return false
  }

  if (!isRecord(raw)) {
    add(
      'member-plastic-hinge-invalid',
      `${label} 的 plasticHinge 必须是对象 ` +
        '`{ i?: { my, mz }, j?: { my, mz }, alpha? }`（my/mz 为 N·m 的塑性弯矩容量）；' +
        `实际 ${describeValue(raw)}。两端都可省略（省略 = 该端不设铰）。`,
      'error',
      member.id,
    )
    return nonlinear
  }

  let declaredEnd = false
  for (const end of ['i', 'j'] as const) {
    const value: unknown = raw[end]
    if (value === undefined) continue
    declaredEnd = true
    if (!isRecord(value)) {
      add(
        'member-plastic-hinge-invalid',
        `${label} 的 plasticHinge.${end} 必须是对象 ` +
          '`{ my: number, mz: number }`（N·m，绕局部 y / z 的塑性弯矩容量）；' +
          `实际 ${describeValue(value)}。`,
        'error',
        member.id,
      )
      continue
    }
    for (const axis of ['my', 'mz'] as const) {
      const capacity: unknown = value[axis]
      if (typeof capacity !== 'number' || !Number.isFinite(capacity) || capacity <= 0) {
        add(
          'member-plastic-hinge-capacity-invalid',
          `${label} 的 plasticHinge.${end}.${axis}=${describeValue(capacity)} 非法：` +
            '塑性弯矩容量必须是**正的有限数**（N·m，M_y = W_pl·f_y）。' +
            'NaN / 0 / 负数都无法表达一个有效的屈服面；不设铰请省略该端的 plasticHinge 字段' +
            '（派生会把它写成容量无穷大 = 永不屈服）。',
          'error',
          member.id,
        )
      }
    }
  }

  const alpha: unknown = raw['alpha']
  if (
    alpha !== undefined &&
    (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha >= 0.5)
  ) {
    add(
      'member-plastic-hinge-alpha-invalid',
      `${label} 的 plasticHinge.alpha=${describeValue(alpha)} 非法：` +
        '硬化比 α 必须在 [0, 0.5) 内（屈服后刚度 H = α·K_e）。' +
        '0 = 理想弹塑（内核用 1e-6 残余硬化避免机构切线奇异），0.02–0.05 是工程常用值；' +
        '≥ 0.5 意味着屈服后刚度超过弹性刚度，物理上不成立。',
      'error',
      member.id,
    )
  }

  if (!declaredEnd) {
    add(
      'member-plastic-hinge-empty',
      `${label} 的 plasticHinge 两端都没有给出容量（i / j 都省略）：` +
        '派生出的 4 个铰容量都会是无穷大（永不屈服），模型只是走了非线性塑性路径、' +
        '结果与纯弹性一致。若是漏填请至少给一端容量；若确实只要纯弹性，' +
        '请删除 plasticHinge（普通 frame3d 就行，计算量也小）。',
      'warning',
      member.id,
    )
  }

  if (!nonlinear) {
    add(
      'member-plastic-hinge-unused',
      analysisType === 'arc-length'
        ? `${label} 声明了 plasticHinge，但分析类型是 arc-length（弧长法）：` +
          '弧长法派生的是**共旋单元**（几何非线性），该分析类型**不会用塑性铰**——' +
          '集中塑性铰单元是**小位移**材料非线性，内核只把它接在 solveNonlinear 的 ' +
          'Newton 路径上，弧长入口没有对应的塑性状态量。本次派生按共旋单元计算，' +
          '塑性铰被忽略。若需要材料非线性，请改用 nonlinear-static；' +
          '若只是要跟踪后屈曲路径，请删除 plasticHinge。'
        : `${label} 声明了 plasticHinge，但分析类型是 ` +
          `${analysisType === undefined ? 'linear（缺省）' : formatScalar(analysisType)}，` +
          '塑性铰只在 nonlinear-static（材料/几何非线性静力）下生效：本次派生会走普通单元、' +
          '塑性铰被忽略。请把 analysisConfig.type 改成 nonlinear-static，或删除 plasticHinge。',
      'warning',
      member.id,
    )
    // beta / offsets / taper 对普通单元合法；塑性铰既然不生效，就不按它的边界误报。
    return false
  }

  // ── 生效时的组合约束（内核 frame3d_plastic 显式不支持）──────────────
  if (
    typeof member.beta === 'number' &&
    Number.isFinite(member.beta) &&
    member.beta !== 0
  ) {
    add(
      'member-plastic-hinge-beta',
      `${label} 在 nonlinear-static 下同时给了 plasticHinge 与 beta=${formatScalar(member.beta)}：` +
        'beta ≠ 0 会让派生写出非零惯性积 Iyz，而内核集中塑性铰只做主轴弯曲' +
        '（`frame3d_plastic` 对 Iyz ≠ 0 报 NOT_IMPLEMENTED）。' +
        '请把 beta 取 0（截面主轴与几何轴重合），或删除 plasticHinge 改用线性分析。',
      'error',
      member.id,
    )
  }
  if (isRecord(member.offsets) && hasNonzeroOffset(member.offsets)) {
    add(
      'member-plastic-hinge-offsets',
      `${label} 在 nonlinear-static 下同时给了 plasticHinge 与非零 offsets（端部刚臂偏移）：` +
        '内核集中塑性铰没有刚臂偏移入口（wasm `addFrame3DPlastic` 不暴露，内核报 NOT_IMPLEMENTED）。' +
        '请在偏移点建节点（此时 offsets 为 0，模型完全精确），或删除 plasticHinge。',
      'error',
      member.id,
    )
  }
  if (member.taper !== undefined) {
    add(
      'member-plastic-hinge-taper',
      `${label} 在 nonlinear-static 下同时给了 plasticHinge 与 taper（变截面）：` +
        '变截面派生会把构件切成多段常截面单元，而塑性铰容量只定义在整根构件的两端；' +
        '细分后每个段端都会多出一个文档里没有的铰，容量无处安放。' +
        '请把构件按桩号手工拆成多根常截面构件、分别给塑性铰（这也是内核推荐的变截面塑性铰做法），' +
        '或删除 taper。',
      'error',
      member.id,
    )
  }
  return true
}

/** `offsets` 里是否有非零分量（只看形状合法的端点；坏形状由 offsets 检查负责）。 */
function hasNonzeroOffset(offsets: Readonly<Record<string, unknown>>): boolean {
  return (['i', 'j'] as const).some((end) => {
    const point: unknown = offsets[end]
    return isPoint3(point) && point.some((component) => component !== 0)
  })
}

/**
 * 校验结构项目文档的自洽性。
 *
 * 检查范围：格式与约定版本、顶层/嵌套形状、id 正整数与分配水位、引用完整性、
 * 材料物理参数与库来源、截面特性、构件几何、支座锚点/预设/掩码、
 * 荷载样式的种类/自重系数/荷载、工况的样式引用（非空/悬空/系数/重复）、
 * 结点荷载冲突、数值有限性、未知枚举、自重缺材料参数、分组 attributes、特化装配。
 *
 * @param doc 待校验文档；可以是运行时读入的、类型系统之外的畸形对象
 * @param registries 当前 profile 已装配的特化；未装配不是错误，
 *        会被报告为 `warning`，项目仍可只读打开
 * @returns `{ ok, issues }`；`ok` 表示没有 error 级问题。**本函数不抛异常**
 */
export function validateProjectDocument(
  doc: ProjectDocument,
  registries: DocumentRegistries,
): DocumentValidationReport {
  const issues: DocumentIssue[] = []
  const add: AddIssue = (code, message, severity, subject) => {
    issues.push(subject === undefined ? { code, message, severity } : { code, message, severity, subject })
  }
  const report = (): DocumentValidationReport => ({
    ok: !issues.some((issue) => issue.severity === 'error'),
    issues,
  })

  // ── 顶层形状：外部文档可能是 null / 缺字段，先挡再继续 ──────────────
  if (!isRecord(doc)) {
    add('document-malformed', '文档根必须是对象；已拒绝继续解释，避免空指针崩掉整个打开流程。', 'error')
    return report()
  }

  // ── 格式版本：支持不了就立即拒绝，不按当前结构猜着读 ────────────────
  // v2 → v3 的唯一变更是可选的 `documentStages`。旧读取方（v2）不认识它，
  // 会**静默按一次性分析算**——那正是 ADR-0022 要消灭的静默降级，所以
  // v3 文档必须在这里被显式拒绝，而不是"读进来能跑就行"。
  if (doc.formatVersion !== FORMAT_VERSION) {
    const isLegacyV1 = doc.formatVersion === 1
    const isLegacyV2 = doc.formatVersion === 2
    add(
      'format-version-unsupported',
      `文档格式版本 ${formatScalar(doc.formatVersion)} 不受支持（本程序支持 ${FORMAT_VERSION}）；` +
        '已拒绝解释，避免按错误结构读取数据后仍然算出结果。' +
        (isLegacyV1
          ? '这是 v1 文档：荷载工况直接持有 kind / gravity / loads。' +
            '请用 `migrateDocumentV1ToV2(doc)` 迁移——它会为每个工况生成同名、同 kind、' +
            '同自重系数、同荷载的荷载样式，工况改为按系数引用；迁移不会丢掉任何荷载。'
          : isLegacyV2
            ? '这是 v2 文档：没有施工阶段字段（documentStages 是 v3 才有的）。' +
              '请用 `migrateDocumentV2ToV3(doc)` 迁移——只升版本号、不换算任何数据' +
              '（阶段是可选字段，缺省 = 不分阶段，语义与 v2 相同）。'
            : '请升级程序，或用对应版本迁移函数升级文档' +
              '（v1 → 当前版本用 `migrateDocumentV1ToV2`，v2 → v3 用 `migrateDocumentV2ToV3`）。'),
      'error',
      'formatVersion',
    )
    return report()
  }

  // ── 顶层容器：缺字段报 document-malformed 后继续，其余问题照样列出 ──
  const members = arrayOf<DocumentMember>(doc.members, 'members', add)
  const sections = arrayOf<SectionDef>(doc.sections, 'sections', add)
  const materials = arrayOf<MaterialDef>(doc.materials, 'materials', add)
  const groups = arrayOf<Group>(doc.groups, 'groups', add)
  const supports = arrayOf<Support>(doc.supports, 'supports', add)
  // `links` 是**可选**字段：本字段引入之前的文档没有它，缺省 = 没有 Link。
  // 但显式给了 `null` / 标量仍要报 malformed——那不是"没有"，是坏数据。
  //
  // 这里保留**未过滤**的原始条目：`null` / 字符串也要由 checkLinks 报
  // `link-malformed`，而 id 查重/高水位只能对对象条目做（对 `null` 读 `.id`
  // 会抛 TypeError，违反"校验器不抛异常"的承诺）。
  const rawLinks = doc.links === undefined ? [] : arrayOf<unknown>(doc.links, 'links', add)
  const links = rawLinks.filter((link): link is DocumentLink => isRecord(link))
  const patterns = arrayOf<LoadPattern>(doc.patterns, 'patterns', add)
  const loadCases = arrayOf<DocumentLoadCase>(doc.loadCases, 'loadCases', add)
  const loadCombinations = arrayOf<DocumentLoadCombination>(
    doc.loadCombinations,
    'loadCombinations',
    add,
  )
  // 施工阶段是**可选**字段（ADR-0022）：缺省 / 空数组 = 不分阶段，旧语义逐位不变。
  // 显式给了 `null` / 标量仍要报 malformed——那不是"没有阶段"，是坏数据。
  // 条目的字段级合法性由后面的 `checkDocumentStages` 逐项报告（且不抛异常）。
  const documentStages =
    doc.documentStages === undefined
      ? undefined
      : arrayOf<DocumentStage>(doc.documentStages, 'documentStages', add)
  const specializations = stringArray(doc.specializations, 'specializations', add)
  const analysisConfig = isRecord(doc.analysisConfig) ? doc.analysisConfig : undefined
  if (analysisConfig === undefined) {
    add(
      'document-malformed',
      '文档缺少 analysisConfig（分析设置）；离散化参数是输入哈希的一部分，' +
        '缺失时结果不可复现。已跳过分析设置检查，其余问题仍会列出。',
      'error',
      'analysisConfig',
    )
  }
  const discretization =
    analysisConfig !== undefined && isRecord(analysisConfig['discretization'])
      ? analysisConfig['discretization']
      : undefined
  // 分析类型在构件循环里就要用（`beta` / `offsets` 与共旋单元不兼容），
  // 所以在循环之前取出；类型本身是否合法由后面的专项检查负责，这里只读不判。
  const analysisType = analysisConfig?.['type']
  if (analysisConfig !== undefined && discretization === undefined) {
    add(
      'document-malformed',
      '文档的 analysisConfig.discretization 必须是对象；已跳过离散化检查，其余问题仍会列出。',
      'error',
      'analysisConfig.discretization',
    )
  }

  // ── 单位制 ──────────────────────────────────────────────────────
  if (doc.units !== 'SI') {
    add(
      'units-unsupported',
      `文档单位制为 ${formatScalar(doc.units)}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级，必须先换算或迁移。',
      'error',
      'units',
    )
  }

  // ── 符号约定 ────────────────────────────────────────────────────
  if (doc.conventions !== CONVENTIONS) {
    add(
      'conventions-mismatch',
      `文档约定版本为 ${formatScalar(doc.conventions)}，当前为 ${CONVENTIONS}；` +
        '坐标系、局部轴与正负号定义可能不同，结果不能与当前版本混用或对比。' +
        '请先按约定升级流程迁移文档，再参与计算。',
      'warning',
      'conventions',
    )
  }

  // ── id 高水位线 ─────────────────────────────────────────────────
  const maxId = maxEntityId([
    members,
    sections,
    materials,
    groups,
    supports,
    links,
    patterns,
    loadCases,
    loadCombinations,
  ])
  if (!Number.isInteger(doc.nextId) || doc.nextId < 1) {
    add(
      'next-id-invalid',
      `id 计数器 nextId=${formatScalar(doc.nextId)} 必须是 ≥1 的整数；` +
        '它决定下一个实体编号，非法值会让后续分配撞号。',
      'error',
      'nextId',
    )
  } else if (maxId > 0 && doc.nextId <= maxId) {
    add(
      'next-id-too-small',
      `id 计数器 nextId=${formatScalar(doc.nextId)} 不大于现有最大实体 id ${maxId}；据此分配可能发出已删除的编号，` +
        '模型的旧引用（如 member:12）会指向新创建的对象。' +
        `请把 nextId 提到 ${maxId + 1} 以上；删除实体时不要回退这个计数器。`,
      'error',
      'nextId',
    )
  }

  // ── id 正整数与重复 ─────────────────────────────────────────────
  const memberIds = collectIds<DocumentMember>(
    members,
    'member-duplicate',
    'member-id-invalid',
    '构件',
    add,
  )
  const sectionIds = collectIds<SectionDef>(
    sections,
    'section-duplicate',
    'section-id-invalid',
    '截面',
    add,
  )
  const materialIds = collectIds<MaterialDef>(
    materials,
    'material-duplicate',
    'material-id-invalid',
    '材料',
    add,
  )
  const groupIds = collectIds<Group>(groups, 'group-duplicate', 'group-id-invalid', '分组', add)
  collectIds<Support>(supports, 'support-duplicate', 'support-id-invalid', '支座', add)
  const patternIds = collectIds<LoadPattern>(
    patterns,
    'pattern-duplicate',
    'pattern-id-invalid',
    '荷载样式',
    add,
  )
  const caseIds = collectIds<DocumentLoadCase>(
    loadCases,
    'loadcase-duplicate',
    'loadcase-id-invalid',
    '荷载工况',
    add,
  )
  collectIds<DocumentLoadCombination>(
    loadCombinations,
    'combination-duplicate',
    'combination-id-invalid',
    '荷载组合',
    add,
  )
  // Link 与其它实体共用文档级 `nextId`，但**按集合分别查重**——与构件/截面/材料
  // 的既有 id 空间约定一致：引用字段本身带类型（`member` / `sectionId` / Link id
  // 不会出现在同一个字段里），跨类同号不造成引用歧义。
  collectIds<DocumentLink>(links, 'link-duplicate', 'link-id-invalid', 'Link', add)

  const materialById = new Map<number, MaterialDef>()
  for (const material of materials) materialById.set(material.id, material)
  const memberById = new Map<number, DocumentMember>()
  for (const member of members) memberById.set(member.id, member)

  // ── 被工况 / 施工阶段引用的样式（自重判定口径） ───────────────────
  // 派生展开两类引用：`loadCases[].patterns`（使用阶段工况）与
  // `documentStages[].loads`（施工阶段增量荷载，ADR-0022 §五）。
  // "是否启用自重"必须与派生同口径：一个还没被任何工况 / 阶段引用的自重样式
  // 不会施加任何自重，若按它的系数去要求 density，就会拒绝打开一份派生其实
  // 完全正常的文档。
  //
  // 但两类引用的**作用范围不同**：使用阶段工况的自重作用于全模型，阶段自重的
  // 作用范围是本阶段新增构件（见后面的 `stage-selfweight-no-density`），
  // 所以"被谁引用"要分开记——把阶段引用混进全模型口径会误报"缺少 density"。
  const referencedPatternIds = new Set<number>()
  /** 只被使用阶段工况引用的样式 id（全模型自重口径）。 */
  const caseReferencedPatternIds = new Set<number>()
  /** patternId → 引用它的工况名（用于在错误消息里点名，便于用户定位）。 */
  const referencingCaseNames = new Map<number, string[]>()
  /** patternId → 引用它的**阶段名**（阶段自重的错误消息里点名阶段）。 */
  const referencingStageNames = new Map<number, string[]>()
  for (const loadCase of loadCases) {
    if (!Array.isArray(loadCase.patterns)) continue
    for (const ref of loadCase.patterns) {
      if (!isRecord(ref)) continue
      const patternId: unknown = ref['patternId']
      // 非正整数的引用由后面的 case-pattern-missing 报告；这里只收集可用的 id。
      if (typeof patternId !== 'number' || !Number.isInteger(patternId) || patternId <= 0) continue
      referencedPatternIds.add(patternId)
      caseReferencedPatternIds.add(patternId)
      const caseName = formatScalar(loadCase.name)
      const names = referencingCaseNames.get(patternId)
      if (names === undefined) referencingCaseNames.set(patternId, [caseName])
      else names.push(caseName)
    }
  }
  // 阶段引用在**形状检查之前**粗略收集：非数组 / 畸形条目留给
  // `checkDocumentStages` 报 stage-* 问题，这里只把"可用的 id"并入引用集合，
  // 让"被引用的未实现种类"与"自重样式是否被引用"的判定与派生同口径。
  for (const stage of documentStages ?? []) {
    if (!isRecord(stage) || !Array.isArray(stage.loads)) continue
    for (const ref of stage.loads) {
      if (!isRecord(ref)) continue
      const patternId: unknown = ref['patternId']
      if (typeof patternId !== 'number' || !Number.isInteger(patternId) || patternId <= 0) continue
      referencedPatternIds.add(patternId)
      const stageName = formatScalar(stage.name)
      const names = referencingStageNames.get(patternId)
      if (names === undefined) referencingStageNames.set(patternId, [stageName])
      else names.push(stageName)
    }
  }

  // ── 荷载样式：种类、自重系数、荷载 ───────────────────────────────
  // 样式的 `loads` 是**唯一**存放荷载的地方（v1 的工况荷载已迁到这里）；
  // 工况只存引用。自重相关的材料检查也以样式为准。
  const selfWeightPatterns: LoadPattern[] = []
  /**
   * 样式 id → 该样式的荷载构成（温度 / 外力）。
   *
   * 工况级"温度与外力混用"warning 需要它：温度与外力分别在两个样式里、
   * 被同一工况引用时，结果同样会线性叠加，用户有权被告知。
   */
  const patternLoadKinds = new Map<number, { temperature: boolean; external: boolean }>()
  for (const pattern of patterns) {
    const label = `荷载样式 ${formatScalar(pattern.name)}（id ${formatScalar(pattern.id)}）`
    if (!isString(pattern.name) || pattern.name.length === 0) {
      add(
        'pattern-name-invalid',
        `${label} 缺少名字（name 必须是非空字符串）；名字用于在工况引用与报告里指认样式，` +
          '请补一个可区分的名字。',
        'error',
        pattern.id,
      )
    }
    if (!includesValue(LOAD_CASE_KINDS, pattern.kind)) {
      add(
        'pattern-kind-unknown',
        `${label} 的种类 ${describeValue(pattern.kind)} 不被本程序识别；` +
          `可用值：${LOAD_CASE_KINDS.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        pattern.id,
      )
    } else if (referencedPatternIds.has(pattern.id)) {
      // 只有**被工况 / 施工阶段引用**的样式才检查：未被引用的样式不进入派生，
      // 先建样式、后接工况是正常编辑流程，拦下来只会让正在编辑的文档打不开。
      // 阶段引用（ADR-0022 §五）与工况引用走同一套拦截口径——只在阶段里被引用
      // 的未实现种类同样必须被看见，否则"施工阶段引用了预应力样式"会被静默放过。
      const referencingCases = referencingCaseNames.get(pattern.id)
      const referencingStages = referencingStageNames.get(pattern.id)
      const refLabels: string[] = []
      if (referencingCases !== undefined) refLabels.push(`工况 ${referencingCases.join('、')}`)
      if (referencingStages !== undefined) refLabels.push(`施工阶段 ${referencingStages.join('、')}`)
      const caseLabel = refLabels.length === 0 ? '工况 / 施工阶段' : refLabels.join('、')
      if (includesValue(NOT_IMPLEMENTED_PATTERN_KINDS, pattern.kind)) {
        // **warning 而不是 error**：这条问题的修复方式是把 kind 改成 `dead`，
        // 而修复必须先打开文档。校验层报 error 会被 `StructModelStore.from()` 的
        // `assertConsistent` 汇总抛掉，用户永远进不了界面去改——"要修文档必须先打开"。
        // 真正的"算不了"落在派生层（`derive.ts` 的 `pattern-kind-not-derivable`），
        // 那里与文档能否打开无关。
        add(
          'pattern-kind-not-implemented',
          `${label} 的种类 ${pattern.kind} 被${caseLabel}引用，但` +
            `${NOT_IMPLEMENTED_PATTERN_KIND_REASONS[pattern.kind]}。` +
            '该文档仍可打开与编辑；但任何求解都会被派生层拒绝' +
            '（这不是"能否算"的提示，而是"当前算不了"）。',
          'warning',
          pattern.id,
        )
      } else if (includesValue(EQUIVALENT_ONLY_PATTERN_KINDS, pattern.kind)) {
        add(
          'pattern-kind-seismic-manual-only',
          `${label} 的种类 ${pattern.kind} 被${caseLabel}引用；` +
            '地震作用没有反应谱 / 时程地面运动，当前只能手动施加等效地震力' +
            '（例如按底部剪力法算出各层水平力后写成 NodalLoad）。' +
            '若该样式的荷载就是等效地震力，可以继续计算，但请注明方法与依据；' +
            '若期望程序自动生成地震作用，当前版本做不到。',
          'warning',
          pattern.id,
        )
      }
    }

    const multiplier = pattern.selfWeightMultiplier
    if (multiplier !== undefined) {
      if (!isFiniteNumber(multiplier) || multiplier < 0) {
        add(
          'pattern-self-weight-invalid',
          `${label} 的自重系数 selfWeightMultiplier=${describeValue(multiplier)} ` +
            '必须是有限且 ≥ 0 的数值；负值会让自重反向，NaN / Infinity 会让整条工况失去意义。' +
            '不施加自重请删除该字段或置 0。',
          'error',
          pattern.id,
        )
      } else if (multiplier !== 0 && caseReferencedPatternIds.has(pattern.id)) {
        // 只有被**使用阶段工况**引用的样式才进入全模型自重口径（与派生同口径）。
        // 只被施工阶段引用的自重样式走 `stage-selfweight-no-density`：它的作用
        // 范围是本阶段新增构件，要求全模型材料都有 density 会误伤合法文档。
        selfWeightPatterns.push(pattern)
      }
    }

    // loads 是数组的形状检查放在这里：它不是"可选集合"，缺了就是文档坏了。
    const loads = arrayOf<Load>(
      pattern.loads,
      `patterns[${formatScalar(pattern.id)}].loads`,
      add,
    )
    checkLoads(label, loads, memberIds, memberById, materialById, pattern.id, add)

    // 记录本样式的荷载构成（与 checkLoads 同口径：畸形条目不参与判断）。
    const loadKinds = { temperature: false, external: false }
    for (const load of loads) {
      if (!isRecord(load)) continue
      if (load.kind === 'temperature') loadKinds.temperature = true
      else if (load.kind === 'nodal' || load.kind === 'line' || load.kind === 'surface') {
        loadKinds.external = true
      }
    }
    if (Number.isInteger(pattern.id)) patternLoadKinds.set(pattern.id, loadKinds)
  }

  // ── 材料物理参数 ───────────────────────────────────────────────
  // 材料只存自身物理属性；强度归规范验算插件（见 MaterialDef 的注释）。
  for (const material of materials) {
    if (!includesValue(MATERIAL_KINDS, material.kind)) {
      add(
        'material-kind-unknown',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的种类 ${describeValue(material.kind)} 不被本程序识别；` +
          `可用值：${MATERIAL_KINDS.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        material.id,
      )
    }
    const originIssue = originProblem(material.origin)
    if (originIssue !== undefined) {
      add(
        'material-origin-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的 origin 不合法：` +
          `${originIssue}；该来源会被当成无来源，ADR-0019 的溯源与去重会被静默绕过。` +
          '请改成 { kind: \'manual\' } 或 { kind: \'library\', libraryId, libraryVersion, entryId }。',
        'warning',
        material.id,
      )
    }
    if (!isFiniteNumber(material.E) || material.E <= 0) {
      add(
        'material-E-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的弹性模量 E=${formatScalar(material.E)} ` +
          '必须是正数（Pa）；没有 E 的材料无法参与刚度计算。',
        'error',
        material.id,
      )
    }
    if (
      material.nu !== undefined &&
      (!isFiniteNumber(material.nu) || material.nu <= 0 || material.nu >= 0.5)
    ) {
      add(
        'material-poisson-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的泊松比 nu=${formatScalar(material.nu)} ` +
          '必须在 (0, 0.5) 内；越界会让刚度矩阵失去物理意义。',
        'error',
        material.id,
      )
    }
    if (material.density !== undefined) {
      if (!isFiniteNumber(material.density) || material.density <= 0) {
        add(
          'material-density-invalid',
          `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的密度 density=${formatScalar(material.density)} ` +
            '必须是正数（kg/m³）；非正密度会让自重与质量源静默变成 0。',
          'error',
          material.id,
        )
      }
    }
    if (
      material.alphaT !== undefined &&
      (!isFiniteNumber(material.alphaT) || material.alphaT <= 0)
    ) {
      add(
        'material-alphaT-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的线膨胀系数 ` +
          `alphaT=${formatScalar(material.alphaT)} 必须是正数（1/K）；温度作用会用到它。`,
        'error',
        material.id,
      )
    }
  }

  // ── 材料库来源去重 / 冲突（ADR-0019 §三） ────────────────────────
  // 导入即快照：同一库条目、同一版本、同一套物理量视为正常复用；
  // 版本不同与物理量被改过分开报告——前者未必是手工修改，不能混为一谈。
  const materialLibraryGroups = new Map<string, LibraryGroup<MaterialDef>>()
  for (const material of materials) {
    const origin = libraryOrigin(material.origin)
    if (!origin) continue
    const key = `${origin.libraryId}\u0000${origin.entryId}`
    const group = materialLibraryGroups.get(key)
    if (group) group.entries.push(material)
    else {
      materialLibraryGroups.set(key, {
        libraryId: origin.libraryId,
        entryId: origin.entryId,
        entries: [material],
      })
    }
  }
  for (const group of materialLibraryGroups.values()) {
    const [firstMaterial] = group.entries
    if (!firstMaterial) continue
    const firstOrigin = libraryOrigin(firstMaterial.origin)
    if (!firstOrigin) continue
    for (const material of group.entries.slice(1)) {
      const origin = libraryOrigin(material.origin)
      if (!origin) continue
      if (origin.libraryVersion !== firstOrigin.libraryVersion) {
        add(
          'material-origin-version-mismatch',
          `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）与材料 ${formatScalar(firstMaterial.name)}` +
            `（id ${formatScalar(firstMaterial.id)}）来自同一材料库条目（${formatScalar(group.libraryId)} / ${formatScalar(group.entryId)}），` +
            `但库版本不同（${formatScalar(origin.libraryVersion)} vs ${formatScalar(firstOrigin.libraryVersion)}）。` +
            '库升级可能改变数值，这不一定是手工修改；请确认以哪一版为准，或从同一版库重新导入。',
          'warning',
          material.id,
        )
        continue
      }
      if (sameMaterialPhysics(firstMaterial, material)) continue
      add(
        'material-origin-modified',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）与材料 ${formatScalar(firstMaterial.name)}` +
          `（id ${formatScalar(firstMaterial.id)}）来自同一材料库条目（${formatScalar(group.libraryId)} / ${formatScalar(group.entryId)}），` +
          '该材料来自库，但物理量（E/nu/density/alphaT）已被手工修改；' +
          '若是有意覆盖请保留并确认，否则请恢复为库中的值，或重新从该库导入。',
        'warning',
        material.id,
      )
    }
  }

  // ── 截面用途：壳（板/墙）还是杆件 ───────────────────────────────
  // 同一个截面被两种用途引用时，参数要求不同：
  //  - 板/墙（壳）：需要 `params.thickness`（壳厚）；**不需要**形状的 b/h——
  //    壳只用厚度，不按形状算 A/Iu/Iv/J；
  //  - 梁/柱等（杆件）：需要形状参数（或 properties）算 A/Iu/Iv/J。
  // 用途来自构件引用而不是截面自身字段：截面定义里没有"我是板截面"这种话，
  // 硬造一个字段就等于让用户维护两份真相。
  //
  // `behavior: 'load-only'` 的虚面不派生壳，所以**不要求**壳厚；但它仍按"板/墙
  // 截面"对待（不要求形状 b/h）——虚面不参与刚度，截面只是溯源信息。因此这里
  // 分成两个集合：`shellSectionIds` 用于"形状参数豁免"的口径，
  // `structuralShellSectionIds` 只装真正要派生 shell4 的板/墙，用于壳厚检查。
  const shellSectionIds = new Set<number>()
  const structuralShellSectionIds = new Set<number>()
  const frameSectionIds = new Set<number>()
  for (const member of members) {
    if (typeof member.sectionId !== 'number') continue
    if (isShellMemberKind(member.kind)) {
      shellSectionIds.add(member.sectionId)
      // 未知 behavior 会在构件循环里报 error；这里保守地按 structural 要求壳厚，
      // 免得"坏 behavior 恰好绕过了只有壳才需要的检查"。
      if (member.behavior !== 'load-only') structuralShellSectionIds.add(member.sectionId)
    } else {
      frameSectionIds.add(member.sectionId)
    }
  }

  // ── 截面：形状 / 参数 / 主轴转角 / 特性 ────────────────────────
  // 校验器**不调用** compute：compute 遇到几何矛盾会抛错，而本函数承诺不抛异常。
  // 这里只查"公式能不能拿到参数"（形状已知、必填项齐全且为正），
  // 几何自相矛盾（如腹板净高 ≤ 0）留给派生显式失败——那时才知道具体是什么形状。
  for (const section of sections) {
    const label = `截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）`
    const originIssue = originProblem(section.origin)
    if (originIssue !== undefined) {
      add(
        'section-origin-invalid',
        `${label} 的 origin 不合法：` +
          `${originIssue}；该来源会被当成无来源，ADR-0019 的溯源与去重会被静默绕过。` +
          '请改成 { kind: \'manual\' } 或 { kind: \'library\', libraryId, libraryVersion, entryId }。',
        'warning',
        section.id,
      )
    }

    const properties = section.properties
    const shape = section.shape
    const spec = typeof shape === 'string' ? BUILTIN_SECTION_SHAPES.get(shape) : undefined
    const usesShell = shellSectionIds.has(section.id)
    const usesFrame = frameSectionIds.has(section.id)
    // 只有**参与刚度**的板/墙才派生 shell4、才需要壳厚；load-only 虚面不派生单元，
    // 壳厚对它没有意义（它只按 corners 定边导荷）。
    const needsShellThickness = structuralShellSectionIds.has(section.id)
    // 只被板/墙引用的截面按**壳口径**检查：需要 params.thickness，
    // 不需要形状的 b/h（壳不按形状算 A/Iu/Iv/J，也不看 properties）。
    // 被杆件引用、或谁都没引用时，保持原有形状参数检查——那两种情形下
    // 文档作者仍可能拿它去算杆件截面，不能因为"暂时没人用"放宽。
    const needsShapeParams = usesFrame || !usesShell
    const shellOnly = usesShell && !usesFrame
    // 有 properties 时形状只是个标签：派生走显式特性、不看参数。这种文档仍然能算，
    // 所以未知形状只报 warning；没有 properties 时未知形状等于"这条截面算不出来"，
    // 必须是 error，否则用户拿着一个"校验通过"的文档在求解时才炸。
    // 例外：只被板/墙引用的截面——壳只用 params.thickness，形状名不影响能不能算。
    if (spec === undefined) {
      const computable = properties !== undefined && isRecord(properties)
      add(
        'section-shape-unknown',
        `${label} 的形状 ${describeValue(shape)} 不被本程序识别；` +
          `可用形状：${BUILTIN_SECTION_SHAPES.list()
            .map((candidate) => candidate.kind)
            .join(' / ')}。` +
          (computable
            ? '该截面给出了 properties，仍可按显式特性计算；但形状名可能来自更新版本的文档，请升级程序或改正该值。'
            : shellOnly
              ? '该截面只被板/墙引用，壳派生只用 params.thickness、不按形状算特性，所以仍可计算；' +
                '但形状名可能来自更新版本的文档，请升级程序或改正该值。'
              : '没有 properties 时无法按形状计算截面特性（A/Iu/Iv/J），派生会失败；请改正形状或直接给出 properties。'),
        computable || shellOnly ? 'warning' : 'error',
        section.id,
      )
    }

    // 组合截面：几何在 `parts` 里，不在 `params`。校验**与 properties 无关**——
    // 契约要求 composite 必有 parts（否则"看起来像组合截面"却没有构成），
    // 哪怕用户另给了 properties 也要把分区结构查一遍。
    if (spec?.kind === 'composite') {
      checkCompositeParts(section, materialIds, add)

      // composite 没有任何标量参数：把尺寸填进 params 是最常见的误用。
      const compositeParams = section.params
      if (isRecord(compositeParams) && Object.keys(compositeParams).length > 0) {
        add(
          'section-composite-params-ignored',
          `${label} 是组合截面，但 params 里有 ${Object.keys(compositeParams).join(' / ')}：` +
            '组合截面的尺寸在 parts（每个分区各自的 params），顶层 params 不参与计算。' +
            '把尺寸填在顶层会被静默忽略——请移到对应分区的 params 里。',
          'warning',
          section.id,
        )
      }
    } else if (section.parts !== undefined) {
      // 非 composite 却给了 parts：分区不会被派生使用，用户却以为它在算。
      add(
        'section-parts-unexpected',
        `${label} 的形状是 ${describeValue(shape)}，却给出了 parts；` +
          'parts 只用于 shape === \'composite\'，其它形状的派生只按单材料公式计算，' +
          '这些分区会被**静默忽略**。要算组合截面请把 shape 改成 composite，否则请删除 parts。',
        'error',
        section.id,
      )
    }

    // 板 / 墙截面的壳厚度：与 properties 无关（壳不用 A/Iu/Iv/J），必须显式给出。
    // 口径与 `derive.ts` 的 `shellThickness` 一致——缺失就在打开文档时报出来，
    // 而不是等点了"运行分析"才炸。
    //
    // **只对 behavior !== 'load-only' 的板/墙要求**：虚面不派生壳，按 task 的
    // 语义它"只做荷载传递"，没有壳厚可言。同一个截面同时被结构板与虚面引用时
    // （structuralShellSectionIds 命中）仍要求壳厚——那是结构板的真实需求。
    if (needsShellThickness) {
      const params: unknown = section.params
      if (isRecord(params)) {
        const thickness = params[SHELL_THICKNESS_PARAM]
        if (thickness === undefined) {
          add(
            'section-thickness-missing',
            `${label} 被行为为 structural 的板/墙构件引用（参与刚度、派生 shell4），但 params 缺少 ${SHELL_THICKNESS_PARAM}；` +
              '壳单元需要显式壳厚度（米）。' +
              '不要用形状的 b/h 推厚度——那隐含"板/墙必为矩形"的假设，对梯形墙/带洞口板就错了。' +
              '若该板只做导荷（不参与刚度），请把构件的 behavior 改成 load-only，它就不需要壳厚。',
            'error',
            section.id,
          )
        } else if (!isFiniteNumber(thickness) || thickness <= 0) {
          add(
            'section-thickness-invalid',
            `${label} 的 params.${SHELL_THICKNESS_PARAM}=${describeValue(thickness)} 非法：` +
              '壳厚度必须是正的有限数（米）；零/负/NaN 会让膜刚度与弯曲刚度退化或变号。',
            'error',
            section.id,
          )
        }
      } else if (properties !== undefined) {
        // params 不是对象、且没有 properties 时，下面的 section-params-invalid 已报；
        // 有 properties（跳过形状参数检查）时这里补一条壳厚度缺失。
        add(
          'section-thickness-missing',
          `${label} 的 params 不是对象（实际 ${describeValue(section.params)}），取不到壳厚度；` +
            `行为为 structural 的板/墙截面需要 params.${SHELL_THICKNESS_PARAM}（米）。`,
          'error',
          section.id,
        )
      }
    }

    // 参数校验只在"按形状算"（没有 properties）时做：properties 是权威值，
    // 参数不参与计算；一份给了 properties 的老文档不该因为 params 缺键就打不开。
    if (spec !== undefined && spec.kind !== 'composite' && properties === undefined) {
      const params = section.params
      if (!isRecord(params)) {
        add(
          'section-params-invalid',
          `${label} 的 params 必须是对象（键名由形状 ${spec.kind} 决定，单位米）；` +
            '没有 properties 时派生只能按 params 计算，缺参数就算不出截面特性。',
          'error',
          section.id,
        )
      } else {
        // 只被板/墙引用的截面不要求形状尺寸：壳只用厚度。
        const missing = !needsShapeParams
          ? []
          : Object.entries(spec.params)
              .filter(([key, meta]) => meta.required && !isFiniteNumber(params[key]))
              .map(([key, meta]) => `${key}（${meta.label}）`)
        if (missing.length > 0) {
          add(
            'section-params-missing',
            `${label} 是形状 ${spec.kind}（${spec.label}），但 params 缺少必需参数：${missing.join(' / ')}。` +
              `单位是米；请补上这些尺寸，或直接给出 properties（A/Iu/Iv/J）。` +
              '派生不猜截面尺寸。',
            'error',
            section.id,
          )
        }
        const nonPositive = Object.entries(spec.params)
          .filter(([key]) => params[key] !== undefined && !(isFiniteNumber(params[key]) && params[key] > 0))
          .map(([key]) => key)
        if (nonPositive.length > 0) {
          add(
            'section-params-invalid',
            `${label} 的 params 中 ${nonPositive.join(' / ')} 不是正的有限数；` +
              '尺寸为 0/负/NaN 会让刚度矩阵失去物理意义。请改正这些参数（米）。',
            'error',
            section.id,
          )
        }
        // `thickness` 是壳的附加契约键（见 document.ts 的 SHELL_THICKNESS_PARAM），
        // 被板/墙引用的截面允许它；其它形状不认识的键仍是"拼错"信号。
        const unknown = Object.keys(params).filter(
          (key) => !Object.hasOwn(spec.params, key) && !(usesShell && key === SHELL_THICKNESS_PARAM),
        )
        if (unknown.length > 0) {
          add(
            'section-params-unknown',
            `${label} 的 params 里有形状 ${spec.kind} 不认识的键：${unknown.join(' / ')}；` +
              `该形状可用参数：${Object.keys(spec.params).join(' / ')}。` +
              '拼错的键会被公式忽略（然后以"缺必需参数"报出来），请对照参数表改正。',
            'warning',
            section.id,
          )
        }
      }

      // 轮廓只对"按形状算特性"有意义：壳只用厚度，不需要 polygon 的轮廓点。
      if (spec.kind === 'polygon' && needsShapeParams) {
        const outline = section.outline
        if (!Array.isArray(outline) || outline.length < 3) {
          add(
            'section-outline-invalid',
            `${label} 是形状 polygon，但 outline 不是至少 3 个点的数组（米，逆时针）；` +
              '轮廓点放在顶层 outline 字段，`params` 放不下点列。没有轮廓就算不出面积与惯性矩。',
            'error',
            section.id,
          )
        } else {
          const badIndex = outline.findIndex(
            (point: unknown) =>
              !Array.isArray(point) ||
              point.length !== 2 ||
              !point.every((value) => isFiniteNumber(value)),
          )
          if (badIndex >= 0) {
            add(
              'section-outline-invalid',
              `${label} 的 outline 第 ${badIndex + 1} 个点不是 2 个有限数值（米）；` +
                'NaN / Infinity 会污染整张刚度矩阵。',
              'error',
              section.id,
            )
          }
        }
      }
    }

    // 主轴转角与 properties 无关：它描述的是"截面相对几何轴转了多少"，
    // 显式特性路径同样要把它带进求解（否则弯曲刚度分配到错误方向）。
    if (section.principalAngle !== undefined && !isValidPrincipalAngle(section.principalAngle)) {
      add(
        'section-principal-angle-invalid',
        `${label} 的 principalAngle=${formatScalar(section.principalAngle)} 非法：` +
          `必须是有限数且在 ${PRINCIPAL_ANGLE_RANGE} 内（弧度，主轴相对 b 轴的转角）。` +
          '常见的两种错法是把角度当弧度填，和把 −π/2、π/2 之外的值当成合法区间；' +
          '角钢/冷弯 Z 形的主轴确实是斜的，填错会让弯曲刚度静默分配到错误方向。',
        'error',
        section.id,
      )
    }

    // 组合截面本期假定双轴对称：换算公式按"主轴与几何轴重合"推导，
    // 斜主轴（Iuv ≠ 0）没有输出位置。限制在换算公式本身——适配层自 v15 起
    // 已能消费非零主轴（派生写 Iy/Iz/Iyz），所以不要把原因说成"适配层不支持"。
    if (
      spec?.kind === 'composite' &&
      section.principalAngle !== undefined &&
      section.principalAngle !== 0
    ) {
      add(
        'section-composite-principal-angle',
        `${label} 是组合截面，本期假定双轴对称，principalAngle 必须为 0（实际 ` +
          `${formatScalar(section.principalAngle)} 弧度）。` +
          '斜主轴组合截面（例如非对称 SRC）的换算需要同时给惯性积 Iuv，本期不支持；' +
          '请改用 SectionDef.properties 直接给出按几何轴折算后的 A/Iu/Iv/J。',
        'error',
        section.id,
      )
    }

    if (properties === undefined) continue
    if (!isRecord(properties)) {
      add(
        'document-malformed',
        `${label} 的 properties 必须是对象；已跳过特性检查。`,
        'error',
        section.id,
      )
      continue
    }
    const invalid = SECTION_PROPERTY_REQUIRED.filter((key) => {
      const value = properties[key]
      return !isFiniteNumber(value) || value <= 0
    })
    if (invalid.length > 0) {
      add(
        'section-properties-invalid',
        `${label} 的 properties 中 ${invalid.join(' / ')} ` +
          '缺失或不是正数；给出 properties 时 A/Iu/Iv/J 必须齐全且 > 0，' +
          '否则刚度矩阵无据可依。',
        'error',
        section.id,
      )
    }
    // `properties.h` 只服务温度梯度（不进刚度矩阵），给出时仍必须是正的有限数：
    // 0 / 负数 / NaN 会让 `κ = α·ΔT/h` 变成无穷大或反向，温度内力失去意义。
    const explicitHeight = properties['h']
    if (
      explicitHeight !== undefined &&
      (!isFiniteNumber(explicitHeight) || explicitHeight <= 0)
    ) {
      add(
        'section-properties-h-invalid',
        `${label} 的 properties.h=${describeValue(explicitHeight)} 必须是正的有限数（m）；` +
          '它是温度梯度用的截面高度，0 / 负数 / NaN 会让热曲率发散或反向。' +
          '不参与温度梯度时请删除该键。',
        'error',
        section.id,
      )
    }
  }

  // ── 截面库来源去重 / 冲突（与材料同一套规则） ───────────────────
  const sectionLibraryGroups = new Map<string, LibraryGroup<SectionDef>>()
  for (const section of sections) {
    const origin = libraryOrigin(section.origin)
    if (!origin) continue
    const key = `${origin.libraryId}\u0000${origin.entryId}`
    const group = sectionLibraryGroups.get(key)
    if (group) group.entries.push(section)
    else {
      sectionLibraryGroups.set(key, {
        libraryId: origin.libraryId,
        entryId: origin.entryId,
        entries: [section],
      })
    }
  }
  for (const group of sectionLibraryGroups.values()) {
    const [firstSection] = group.entries
    if (!firstSection) continue
    const firstOrigin = libraryOrigin(firstSection.origin)
    if (!firstOrigin) continue
    for (const section of group.entries.slice(1)) {
      const origin = libraryOrigin(section.origin)
      if (!origin) continue
      if (origin.libraryVersion !== firstOrigin.libraryVersion) {
        add(
          'section-origin-version-mismatch',
          `截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）与截面 ${formatScalar(firstSection.name)}` +
            `（id ${formatScalar(firstSection.id)}）来自同一截面库条目（${formatScalar(group.libraryId)} / ${formatScalar(group.entryId)}），` +
            `但库版本不同（${formatScalar(origin.libraryVersion)} vs ${formatScalar(firstOrigin.libraryVersion)}）。` +
            '库升级可能改变截面参数，这不一定是手工修改；请确认以哪一版为准，或从同一版库重新导入。',
          'warning',
          section.id,
        )
        continue
      }
      if (sameSectionDefinition(firstSection, section)) continue
      add(
        'section-origin-modified',
        `截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）与截面 ${formatScalar(firstSection.name)}` +
          `（id ${formatScalar(firstSection.id)}）来自同一截面库条目（${formatScalar(group.libraryId)} / ${formatScalar(group.entryId)}），` +
          '该截面来自库，但形状/参数/特性已被手工修改；' +
          '若是有意覆盖请保留并确认，否则请恢复为库中的值，或重新从该库导入。',
        'warning',
        section.id,
      )
    }
  }

  // ── 构件：种类、几何、引用 ──────────────────────────────────────
  for (const member of members) {
    if (!includesValue(MEMBER_KINDS, member.kind)) {
      add(
        'member-kind-unknown',
        `构件 ${formatScalar(member.id)} 的种类 ${describeValue(member.kind)} 不被本程序识别；` +
          `可用值：${MEMBER_KINDS.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        member.id,
      )
    }

    // ── 构件的刚度行为（behavior）─────────────────────────────────
    // 缺省 = structural；未知值必须是 error：派生会把未知值显式拒绝，
    // 而"只读打开"时用户需要先看到是哪条字段坏了。
    // 注意用 undefined 判定而不是 `??`：运行时可能来自新版本文档。
    if (member.behavior !== undefined && !includesValue(MEMBER_BEHAVIORS, member.behavior)) {
      add(
        'member-behavior-unknown',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 behavior=` +
          `${describeValue(member.behavior)} 不被本程序识别；可用值：${MEMBER_BEHAVIORS.join(' / ')}` +
          '（省略 = structural）。behavior 决定构件是否参与刚度，未知值不能被静默当成默认值。',
        'error',
        member.id,
      )
    }
    // 杆件没有"虚面"概念：静默忽略会让用户以为这块"板"的荷载已经传给周边梁，
    // 实际它仍会派生为 frame3d，结果看起来正常却少了一整块导荷。
    if (member.behavior === 'load-only' && !isShellMemberKind(member.kind)) {
      add(
        'member-behavior-not-applicable',
        `构件 ${formatScalar(member.id)} 的种类是 ${formatScalar(member.kind)}，却声明 behavior='load-only'；` +
          'load-only（虚面）只对板 / 墙（slab / wall）有意义——杆件没有"面"，' +
          '静默忽略这个字段会让用户以为它的荷载已经按导荷规则传下去了。' +
          '请把 kind 改成 slab / wall，或删除 behavior（省略 = structural）。',
        'error',
        member.id,
      )
    }
    // 虚面不派生单元：不需要 E / 材料密度 / 壳厚。后面的材料与自重检查要按它区分，
    // 否则"只做导荷的板"会被要求补一个参与不了任何计算的 materialId。
    const loadOnly = member.behavior === 'load-only'

    // ── 变截面（taper）──────────────────────────────────────────
    // 与 behavior 同一口径：字段一旦给出就必须能被完整解释。未知 kind、坏桩号
    // 一律报出来——"变截面没生效、实际按常截面算"是最危险的一类静默降级：
    // 结果看起来正常，却整根构件刚度都不对。
    if (member.taper !== undefined) {
      // 只有梁 / 柱有"沿杆长变截面"的语义：板 / 墙派生 shell4（面没有杆长），
      // 支撑 / 桁架杆需要只受轴力的单元（变截面还涉及轴向刚度的阶梯化，本期未接）。
      if (member.kind !== 'beam' && member.kind !== 'column') {
        add(
          'member-taper-not-applicable',
          `构件 ${formatScalar(member.id)} 的种类是 ${formatScalar(member.kind)}，却声明了 taper（变截面）；` +
            '变截面只对梁 / 柱（beam / column）有意义——板 / 墙派生 shell4，' +
            '没有"沿杆长变截面"，支撑 / 桁架杆的变截面本期不支持。' +
            '静默忽略这个字段会让用户以为变截面已经生效，实际整根构件仍按常截面算。' +
            '请把 kind 改成 beam / column，或删除 taper。',
          'error',
          member.id,
        )
      }
      // taper 优先：sectionId 在派生时被完全忽略。这是 warning 而不是 error，
      // 因为"变截面 + 一个默认截面"是过渡期（刚从常截面改过来）的常见写法，
      // 结果并不错；但必须让用户知道那个引用没有生效。
      if (member.sectionId !== undefined) {
        add(
          'member-taper-section-conflict',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）同时给出了 taper 与 sectionId=${formatScalar(member.sectionId)}；` +
            '派生以 taper 为准，sectionId 被**忽略**。若那是有意保留的默认截面，请确认；' +
            '否则请删除 sectionId——留着一个不生效的引用，会让"改这个截面为什么没变化"变成一个隐形问题。',
          'warning',
          member.id,
        )
      }

      const taper: unknown = member.taper
      if (!isRecord(taper)) {
        add(
          'document-malformed',
          `构件 ${formatScalar(member.id)} 的 taper 必须是对象（实际 ${describeValue(taper)}）；` +
            '已跳过变截面检查，请按 `{ kind, stations }` 补上。',
          'error',
          member.id,
        )
      } else {
        const taperKind: unknown = taper['kind']
        if (!includesValue(TAPER_KINDS, taperKind)) {
          add(
            'member-taper-kind-unknown',
            `构件 ${formatScalar(member.id)} 的 taper.kind=${describeValue(taperKind)} 不被本程序识别；` +
              `可用值：${TAPER_KINDS.join(' / ')}（linear：桩号间线性插值；stepped：取下侧桩号的截面）。` +
              '未知插值方式不能被静默当成 linear——那会把阶梯截面算成渐变截面。',
            'error',
            member.id,
          )
        }

        const stations: unknown = taper['stations']
        if (!Array.isArray(stations)) {
          add(
            'member-taper-stations-invalid',
            `构件 ${formatScalar(member.id)} 的 taper.stations 必须是数组（实际 ${describeValue(stations)}）；` +
              '变截面至少需要 2 个桩号（含 at=0 与 at=1）。',
            'error',
            member.id,
          )
        } else {
          if (stations.length < 2) {
            add(
              'member-taper-stations-invalid',
              `构件 ${formatScalar(member.id)} 的 taper.stations 只有 ${formatScalar(stations.length)} 个桩号，` +
                '少于 2 个；变截面至少要给出两端（at=0 与 at=1）的截面。',
              'error',
              member.id,
            )
          } else if (stations.length > TAPER_STATION_MAX) {
            // 只限"每两桩号之间的份数"挡不住总段数：桩号数本身无上限时，
            // 64 × 64 份的组合照样能把一根构件推到上千个单元。桩号数单独设一道上限。
            add(
              'member-taper-stations-too-many',
              `构件 ${formatScalar(member.id)} 的 taper.stations 有 ${formatScalar(stations.length)} 个桩号，` +
                `超过上限 ${formatScalar(TAPER_STATION_MAX)} 个；总段数 =（桩号数 − 1）× 每两桩号份数，` +
                '桩号过多会让单元数与自由度失去工程意义。' +
                '变截面只需要在截面变化处给桩号，桩号之间本来就是线性插值 / 阶梯化。',
              'error',
              member.id,
            )
          }

          // 逐桩号检查。任一桩号坏掉时把 `previousAt` 清空：拿一个非法值与
          // 后一个合法值比大小只会产生一串派生的噪音错误。
          let previousAt: number | undefined
          for (const [index, station] of stations.entries()) {
            const label =
              `构件 ${formatScalar(member.id)} 的 taper.stations[${formatScalar(index)}]`
            if (!isRecord(station)) {
              add(
                'document-malformed',
                `${label} 必须是桩号对象（实际 ${describeValue(station)}）；` +
                  '已跳过该桩号，请按 `{ at, sectionId }` 补上。',
                'error',
                member.id,
              )
              previousAt = undefined
              continue
            }
            const at: unknown = station['at']
            // at 必须是 [0,1] 内的有限归一化位置：非有限值会污染后续插值，
            // 越界值只能靠外推得到截面——外推在端部没有物理依据。
            if (!isFiniteNumber(at) || at < 0 || at > 1) {
              add(
                'member-taper-station-at-invalid',
                `${label} 的 at=${describeValue(at)} 非法：必须是 [0, 1] 内的有限数` +
                  '（0 = i 端，1 = j 端）。NaN / Infinity 会让整根构件的截面失去意义，' +
                  '越界值则只能靠外推取截面，端部没有这种依据。',
                'error',
                member.id,
              )
              previousAt = undefined
            } else {
              if (previousAt !== undefined) {
                if (at === previousAt) {
                  add(
                    'member-taper-station-at-duplicate',
                    `${label} 的 at=${formatScalar(at)} 与前一个桩号重复；同一位置有两个截面时` +
                      '"用哪一个"不确定，派生不做"取后一个"这类隐式规则。请合并成一个桩号。',
                    'error',
                    member.id,
                  )
                } else if (at < previousAt) {
                  add(
                    'member-taper-stations-order',
                    `${label} 的 at=${formatScalar(at)} 小于前一个桩号 at=${formatScalar(previousAt)}；` +
                      'stations 必须按 at 严格升序（沿 i→j 方向），否则分段会重叠或倒序。',
                    'error',
                    member.id,
                  )
                }
              }
              previousAt = at
            }

            const stationSectionId: unknown = station['sectionId']
            if (
              typeof stationSectionId !== 'number' ||
              !Number.isInteger(stationSectionId) ||
              stationSectionId <= 0
            ) {
              add(
                'member-taper-station-section-invalid',
                `${label} 的 sectionId=${describeValue(stationSectionId)} 不是正整数；` +
                  '桩号必须引用文档里已有的截面定义编号。',
                'error',
                member.id,
              )
            } else if (!sectionIds.has(stationSectionId)) {
              // 复用既有的 `section-missing`：外部按 code 分派时不必新增一个分支，
              // 文案里点明是"哪个桩号"引用悬空。
              add(
                'section-missing',
                `${label} 引用了不存在的截面 ${formatScalar(stationSectionId)}；` +
                  '请先在截面定义中补上它，或把该桩号改引用到已有截面。',
                'error',
                member.id,
              )
            }
          }

          // 两端桩号必须**精确**是 0 / 1。不允许近似：at=1e-9 会派生出一段
          // 长度 ~1e-9·L 的退化单元，刚度矩阵病态而结果"看起来正常"。
          const firstStation = stations[0]
          const lastStation = stations[stations.length - 1]
          const firstAt = isRecord(firstStation) ? firstStation['at'] : undefined
          const lastAt = isRecord(lastStation) ? lastStation['at'] : undefined
          if (isFiniteNumber(firstAt) && firstAt !== 0) {
            add(
              'member-taper-stations-endpoints',
              `构件 ${formatScalar(member.id)} 的 taper.stations 未包含 at=0（i 端）的桩号：` +
                `首个桩号 at=${formatScalar(firstAt)}。缺端部桩号时 i 端截面只能靠外推猜测，` +
                '派生不替用户选一种外推规则；请补上 at=0 的桩号。',
              'error',
              member.id,
            )
          }
          if (isFiniteNumber(lastAt) && lastAt !== 1) {
            add(
              'member-taper-stations-endpoints',
              `构件 ${formatScalar(member.id)} 的 taper.stations 未包含 at=1（j 端）的桩号：` +
                `末个桩号 at=${formatScalar(lastAt)}。缺端部桩号时 j 端截面只能靠外推猜测，` +
                '派生不替用户选一种外推规则；请补上 at=1 的桩号。',
              'error',
              member.id,
            )
          }
        }
      }
    }

    if (member.taperSegments !== undefined) {
      if (
        typeof member.taperSegments !== 'number' ||
        !Number.isInteger(member.taperSegments) ||
        member.taperSegments < TAPER_MIN_SEGMENTS ||
        member.taperSegments > TAPER_MAX_SEGMENTS
      ) {
        add(
          'member-taper-segments-invalid',
          `构件 ${formatScalar(member.id)} 的 taperSegments=${describeValue(member.taperSegments)} 非法：` +
            `必须是 ${TAPER_MIN_SEGMENTS}–${TAPER_MAX_SEGMENTS} 的整数（每两个桩号之间的细分份数）。` +
            '0 / 负数 / 小数会让段数失去意义；它是**每两桩号之间**的份数，' +
            '总段数还受桩号数与总段数上限（' +
            `${formatScalar(TAPER_STATION_MAX)} 桩号 / ${formatScalar(TAPER_TOTAL_SEGMENTS_MAX)} 段）约束。`,
          'error',
          member.id,
        )
      } else if (member.taper === undefined) {
        // 没有 taper 时它不参与任何计算：报 warning 而不是静默忽略，
        // 否则"我明明设了 16 份，结果却没变"会无从排查。
        add(
          'member-taper-segments-without-taper',
          `构件 ${formatScalar(member.id)} 给出了 taperSegments=${formatScalar(member.taperSegments)}，` +
            '但没有 taper（变截面定义）：该字段只在变截面构件的细分上生效，当前不参与任何计算。' +
            '请补上 taper，或删除这个不生效的字段。',
          'warning',
          member.id,
        )
      }
    }

    // 总段数上限：总段数 =（桩号数 − 1）× 每两桩号份数。两条分项上限的乘积
    // （64 桩号 × 64 份 = 4096 段）仍可把一根构件推到数千单元，所以总段数单独
    // 再挡一道。桩号 / 份数自身非法时上面的用例已报错，这里不重复级联。
    if (member.taper !== undefined && isRecord(member.taper)) {
      const stations: unknown = member.taper['stations']
      if (Array.isArray(stations) && stations.length >= 2) {
        const rawSegments: unknown = member.taperSegments
        const segmentsPerInterval =
          rawSegments === undefined
            ? TAPER_DEFAULT_SEGMENTS
            : typeof rawSegments === 'number' &&
                Number.isInteger(rawSegments) &&
                rawSegments >= TAPER_MIN_SEGMENTS &&
                rawSegments <= TAPER_MAX_SEGMENTS
              ? rawSegments
              : undefined
        // 份数非法 → undefined：上面已报 member-taper-segments-invalid，不再派生一条噪音。
        const totalSegments =
          segmentsPerInterval === undefined ? undefined : (stations.length - 1) * segmentsPerInterval
        if (totalSegments !== undefined && totalSegments > TAPER_TOTAL_SEGMENTS_MAX) {
          add(
            'member-taper-total-segments-exceeded',
            `构件 ${formatScalar(member.id)} 的变截面细分总段数 ${formatScalar(totalSegments)}` +
              `（（${formatScalar(stations.length)} 桩号 − 1）× ${formatScalar(segmentsPerInterval)} 份）` +
              `超过上限 ${formatScalar(TAPER_TOTAL_SEGMENTS_MAX)} 段；每段都会派生一个单元与结点，` +
              '总段数失控会把"能不能算"退化成内存问题。' +
              '请在截面变化处给桩号并降低 taperSegments，而不是靠堆桩号 / 份数提高精度。',
            'error',
            member.id,
          )
        }
      }
    }

    // ── 截面朝向（beta）与端部刚臂偏移（offsets）────────────────────
    // 两者都**影响求解结果**（beta 改变强轴方向、offsets 改变传力位置），
    // 所以运行时值一旦给出就必须能被完整解释；坏值与"用在板/墙上"都是 error。
    // 与几何非线性不兼容的原因见字段 JSDoc：共旋单元没有 Iyz 耦合、也没有刚臂。
    // 弧长法同样派生共旋单元，因此边界相同；文案要写清是哪条路径（见 nonlinearLabel）。
    const nonlinearAnalysis =
      analysisType === 'nonlinear-static' || analysisType === 'arc-length'
    const nonlinearLabel =
      analysisType === 'arc-length'
        ? '弧长法分析（arc-length）'
        : '几何非线性分析（nonlinear-static）'
    // 塑性铰：形状 / 取值 / 适用构件 / 分析类型 / 与 beta·offsets·taper 的冲突。
    // 它同时告诉下面两段"本次派生的是 frame3d-plastic 还是共旋单元"：
    // 塑性铰生效时 beta/offsets 的通用共旋文案会指错对象（不是共旋单元的问题），
    // 所以由塑性铰检查给出针对性错误，这里跳过通用错误。
    const plasticHingeActive = checkMemberPlasticHinge(member, analysisType, add)
    if (member.beta !== undefined) {
      if (isShellMemberKind(member.kind)) {
        add(
          'member-beta-on-shell',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）给出了 beta（绕自身轴转角），` +
            '但板 / 墙的朝向由四个角点的顺序决定，没有"绕杆轴转"的自由度；' +
            '静默忽略会让用户以为板已经转过。请改用 corners 的顺序表达朝向，或删除 beta。',
          'error',
          member.id,
        )
      } else if (!isFiniteNumber(member.beta)) {
        add(
          'member-beta-invalid',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 beta=${describeValue(member.beta)} 非法：` +
            '必须是有限数（弧度，右手定则、正方向 i→j）；NaN / Infinity 会让截面刚度变成 NaN。' +
            '常见错法是把角度当弧度填（90° 应写 1.5707963267948966）。',
          'error',
          member.id,
        )
      } else if (member.beta !== 0 && nonlinearAnalysis && !plasticHingeActive) {
        add(
          'member-beta-nonlinear',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）在${nonlinearLabel}下给出了 beta=${formatScalar(member.beta)}；` +
            '共旋单元不支持惯性积耦合：beta ≠ 0 会派生出台 Iyz ≠ 0，内核会报 NOT_IMPLEMENTED。' +
            '请改用 linear 分析，或把 beta 取 0（不要指望它被静默忽略——那会改变强轴方向）。',
          'error',
          member.id,
        )
      }
    }
    if (member.offsets !== undefined) {
      const offsets: unknown = member.offsets
      if (isShellMemberKind(member.kind)) {
        add(
          'member-offsets-on-shell',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）给出了 offsets（端部刚臂偏移），` +
            '但板 / 墙没有"构件端面相对节点"的刚臂语义；静默忽略会让用户以为偏心已经生效。' +
            '请删除 offsets（板 / 墙的几何与偏心由 corners 表达）。',
          'error',
          member.id,
        )
      } else if (!isRecord(offsets)) {
        add(
          'member-offsets-invalid',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 offsets 必须是对象 ` +
            '`{ i?: [x,y,z], j?: [x,y,z] }`（米，全局坐标）；' +
            `实际 ${describeValue(offsets)}。请修正该字段，或删除它（缺省 = 控制点即端面）。`,
          'error',
          member.id,
        )
      } else {
        let invalidEnd: 'i' | 'j' | undefined
        let invalidValue: unknown
        for (const end of ['i', 'j'] as const) {
          const value: unknown = offsets[end]
          if (value === undefined) continue
          if (!isPoint3(value)) {
            invalidEnd = end
            invalidValue = value
            break
          }
        }
        if (invalidEnd !== undefined) {
          add(
            'member-offsets-invalid',
            `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 offsets.${invalidEnd}=` +
              `${describeValue(invalidValue)} 非法：必须是 3 个有限数值（米，全局坐标）；` +
              '缺分量 / NaN / Infinity 会让刚臂变换矩阵变成 NaN。' +
              '请补齐该端偏移，或删除该端（缺省 = 该端控制点即端面）。',
            'error',
            member.id,
          )
        } else {
          const nonzero = (['i', 'j'] as const).some((end) => {
            const point: unknown = offsets[end]
            return isPoint3(point) && point.some((component) => component !== 0)
          })
          if (nonzero && nonlinearAnalysis && !plasticHingeActive) {
            add(
              'member-offsets-nonlinear',
              `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）在${nonlinearLabel}下给出了非零 offsets；` +
                '共旋单元不支持端部刚臂偏移（内核报 NOT_IMPLEMENTED），且刚臂运动学与共旋构形叠加没有定义。' +
                '请在偏移点建节点（此时 offsets 为 0，模型完全精确），或改用 linear 分析。',
              'error',
              member.id,
            )
          }
        }
      }
    }

    // 几何：至少两个控制点、每点 3 个有限分量、端点不重合。
    // 这些条件派生层会直接抛错，文档层不该放行——否则用户点了"运行分析"才炸。
    if (!Array.isArray(member.points)) {
      add(
        'document-malformed',
        `构件 ${formatScalar(member.id)} 的 points 必须是数组；已跳过几何检查。`,
        'error',
        member.id,
      )
    } else if (member.points.length < 2) {
      add(
        'member-points-invalid',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）至少需要 2 个控制点，实际 ${formatScalar(member.points.length)}；` +
          '派生时会因无法形成单元而失败。',
        'error',
        member.id,
      )
    } else {
      const badIndex = member.points.findIndex((point) => !isPoint3(point))
      if (badIndex >= 0) {
        add(
          'member-points-invalid',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的第 ${formatScalar(badIndex + 1)} 个控制点必须是 3 个有限数值（米）；` +
            'NaN / 缺分量的坐标会污染整张刚度矩阵。',
          'error',
          member.id,
        )
      } else {
        const firstPoint = member.points[0]
        const lastPoint = member.points[member.points.length - 1]
        if (
          firstPoint !== undefined &&
          lastPoint !== undefined &&
          nodeKey(firstPoint) === nodeKey(lastPoint)
        ) {
          add(
            'member-degenerate',
            `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的两个端点 ${formatPoint(firstPoint)} 与 ` +
              `${formatPoint(lastPoint)} 在结点合并容差（${NODE_SNAP_TOLERANCE} m）内重合；` +
              '派生会得到零长度单元。请修正控制点。',
            'error',
            member.id,
          )
        }
      }
    }

    // ── 板 / 墙的四角点（壳单元 4 个结点 / 虚面导荷的四条边）─────────
    // 壳需要 4 个结点，而 points 契约只有两个角点；corners 是唯一几何来源
    // （不用"宽度方向"推——那隐含矩形假设）。这里的检查口径与 `derive.ts` 的
    // `shellCorners` 保持一致：文档层先报出来，用户不必等点"运行分析"才看到。
    //
    // load-only 虚面同样需要 corners：它不派生壳，但导荷要由四个角点定义四条边，
    // 才能把面荷载换算到周边梁上。所以检查保留，只是文案不同。
    if (isShellMemberKind(member.kind)) {
      if (Array.isArray(member.points) && member.points.length >= 2 && member.points.length !== 2) {
        add(
          'member-points-invalid',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 points 表示两个**对角角点**，` +
            `${loadOnly ? '虚面导荷也要求' : '派生为 shell4 时也要求'}恰好 2 个，实际 ${formatScalar(member.points.length)}；` +
            `四个角点请写在 corners 上（沿周边顺序），不要塞进 points。`,
          'error',
          member.id,
        )
      }

      const corners = member.corners
      if (!isCorners4(corners)) {
        add(
          'member-corners-missing',
          loadOnly
            ? `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）声明了 behavior='load-only'（虚面导荷），` +
                `但缺少 4 个角点 corners（沿周边顺序的 4 个三维点，米；实际 ${describeValue(corners)}）；` +
                '导荷需要用四个角点定义四条边、把面荷载换算成周边梁的线荷载，' +
                'points 只有两个对角点推不出另外两个。请显式给出 corners，或把 behavior 改回 structural。'
            : `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）派生为 shell4 需要 4 个角点 corners` +
                `（沿周边顺序的 4 个三维点，米；实际 ${describeValue(corners)}）；` +
                'points 只有两个角点，不能靠"宽度方向"推出另外两个——那会隐含板/墙必为矩形的假设。',
          'error',
          member.id,
        )
      } else {
        const firstPoint = endpointPoint(member, 'i')
        const lastPoint = endpointPoint(member, 'j')
        if (
          firstPoint !== undefined &&
          lastPoint !== undefined &&
          (nodeKey(firstPoint) !== nodeKey(corners[0]) ||
            nodeKey(lastPoint) !== nodeKey(corners[2]))
        ) {
          add(
            'member-corners-inconsistent',
            `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 points 与 corners 不一致：` +
              `points 首点 ${formatPoint(firstPoint)} 应等于 corners[0] ${formatPoint(corners[0])}，` +
              `points 末点 ${formatPoint(lastPoint)} 应等于 corners[2] ${formatPoint(corners[2])}` +
              `（结点容差 ${NODE_SNAP_TOLERANCE} m）。` +
              (loadOnly
                ? '虚面导荷的边来自 corners，而构件端点锚点按 points 找结点；两份几何各说各话时锚点会落空。'
                : '壳结点来自 corners，而构件端点锚点按 points 找结点；两份几何各说各话时支座/荷载会锚到不存在的结点上。') +
              '请把 points 改成对角角点。',
            'error',
            member.id,
          )
        }

        const duplicateEdge = corners.findIndex((corner, index) => {
          const next = corners[(index + 1) % corners.length]
          return next !== undefined && nodeKey(corner) === nodeKey(next)
        })
        const normal = quadNormal(corners)
        const doubleArea = Math.hypot(normal[0], normal[1], normal[2])
        if (duplicateEdge >= 0) {
          add(
            'member-corners-degenerate',
            `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 corners 第 ` +
              `${formatScalar(duplicateEdge + 1)} 个与第 ${formatScalar(((duplicateEdge + 1) % 4) + 1)} 个角点` +
              `在结点容差（${NODE_SNAP_TOLERANCE} m）内重合；派生会把它们合并成同一结点，壳单元退化。`,
            'error',
            member.id,
          )
        } else if (!Number.isFinite(doubleArea) || doubleArea === 0) {
          add(
            'member-corners-degenerate',
            `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的四个 corners 共线或面积为零` +
              `（2×面积 = ${formatScalar(doubleArea)}）；壳单元的雅可比会为零，内核必然拒绝。`,
            'error',
            member.id,
          )
        } else {
          // 共面性：四个角点到平面（过 corners[0]、法向为 Newell 法向）的距离。
          // 容差取"结点容差"与"面积的 1e-6 平方根"的较大者——大板上 CAD 尾差
          // 不应被当成翘曲，而小板上 1 µm 的翘曲也不该放过。
          const planeTolerance = Math.max(NODE_SNAP_TOLERANCE, 1e-6 * Math.sqrt(doubleArea))
          const offPlane = corners
            .map((corner, index) => {
              const delta = sub3(corner, corners[0])
              const distance = Math.abs(
                (delta[0] * normal[0] + delta[1] * normal[1] + delta[2] * normal[2]) / doubleArea,
              )
              return { index, distance }
            })
            .filter((entry) => entry.distance > planeTolerance)
          if (offPlane.length > 0) {
            const farthest = offPlane.reduce((a, b) => (a.distance >= b.distance ? a : b))
            add(
              'member-corners-non-planar',
              `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的四个 corners 不共面：` +
                `第 ${formatScalar(farthest.index + 1)} 个角点离平面 ${formatScalar(farthest.distance)} m` +
                `（容差 ${formatScalar(planeTolerance)} m）。` +
                'femrs 的平壳按对角线叉积定法向、把结点投影到自己的局部平面，翘曲会被抹平；' +
                '这是近似，不是曲面壳。若有意为之请确认建模假定，否则修正角点。',
              'warning',
              member.id,
            )
          }
        }
      }
    } else if (member.corners !== undefined) {
      add(
        'member-corners-ignored',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）带了 corners，但它只对板/墙` +
          '（派生为 shell4）有意义，派生不会使用这组角点；' +
          '若它其实是块板，请把 kind 改成 slab / wall，否则请删除 corners。',
        'warning',
        member.id,
      )
    }

    if (member.sectionId !== undefined && !sectionIds.has(member.sectionId)) {
      add(
        'section-missing',
        `构件 ${formatScalar(member.id)} 引用了不存在的截面 ${formatScalar(member.sectionId)}；` +
          '请先在截面定义中补上它，或改引用到已有截面（批量改截面正是引用化的目的）。',
        'error',
        member.id,
      )
    }
    if (member.materialId === undefined) {
      // 虚面不派生单元，不需要 E / 密度——没有 materialId 不是问题。
      if (loadOnly) continue
      const gravityEnabled = selfWeightPatterns.length > 0
      add(
        'member-material-missing',
        `构件 ${formatScalar(member.id)} 没有 materialId；派生时取不到 E，求解会失败。` +
          (gravityEnabled
            ? `且样式 ${selfWeightPatterns.map((pattern) => formatScalar(pattern.name)).join('、')} ` +
              '启用了自重（selfWeightMultiplier ≠ 0），缺少材料密度会让自重变成 0。'
            : '请为构件指定材料定义。'),
        gravityEnabled ? 'error' : 'warning',
        member.id,
      )
    } else if (!materialIds.has(member.materialId)) {
      add(
        'material-missing',
        `构件 ${formatScalar(member.id)} 引用了不存在的材料 ${formatScalar(member.materialId)}；` +
          '请补上材料定义或改引用，否则派生时拿不到 E 与容重。',
        'error',
        member.id,
      )
    }
  }

  // ── 支座：目标、预设、掩码、弹簧、按物理结点合并 ─────────────────
  const supportGroups = new Map<string, SupportGroup>()
  for (const support of supports) {
    const target = support.target
    if (!isRecord(target)) {
      add(
        'document-malformed',
        `支座 ${formatScalar(support.id)} 缺少 target 或 target 不是对象；已跳过锚点检查，` +
          '请补上 `{ kind: \'member-end\', member, end }`。',
        'error',
        support.id,
      )
    } else {
      const targetKind: unknown = target.kind
      if (targetKind !== 'member-end') {
        add(
          'support-target-unknown',
          `支座 ${formatScalar(support.id)} 的锚定目标种类 ${describeValue(targetKind)} 不被本程序识别；` +
            '请升级程序后再解释该支座，当前无法确认它约束的是哪个构件。',
          'warning',
          support.id,
        )
      } else {
        const endKnown = includesValue(MEMBER_ENDS, target.end)
        if (!endKnown) {
          add(
            'support-end-invalid',
            `支座 ${formatScalar(support.id)} 的构件端部 end=${describeValue(target.end)} 不被本程序识别；` +
              `可用值：${MEMBER_ENDS.join(' / ')}。`,
            'warning',
            support.id,
          )
        }
        if (!Number.isInteger(target.member) || target.member <= 0) {
          add(
            'support-member-missing',
            `支座 ${formatScalar(support.id)} 的构件引用 ${describeValue(target.member)} 不是正整数 id；` +
              `请改成已有构件的编号（${MEMBER_ENDS.join(' / ')} 端）。`,
            'error',
            support.id,
          )
        } else if (!memberIds.has(target.member)) {
          add(
            'support-member-missing',
            `支座 ${formatScalar(support.id)} 锚定在不存在的构件 ${formatScalar(target.member)} 的 ${formatScalar(target.end)} 端；` +
              '支座必须锚在构件端点上（ADR-0017 §七），请修正引用。',
            'error',
            support.id,
          )
        } else if (endKnown) {
          const member = memberById.get(target.member)
          const point = member === undefined ? undefined : endpointPoint(member, target.end)
          if (point === undefined) {
            // 构件几何问题已由 member-points-invalid / member-degenerate 报告，
            // 这里不重复报同一根构件。
          } else {
            const key = nodeKey(point)
            const group = supportGroups.get(key)
            if (group) group.entries.push({ id: support.id, member: target.member, end: target.end })
            else {
              supportGroups.set(key, {
                point,
                entries: [{ id: support.id, member: target.member, end: target.end }],
              })
            }
          }
        }
      }
    }

    const rawPreset: unknown = support.preset
    const presetKnown = includesValue(SUPPORT_PRESETS, rawPreset)
    if (!presetKnown) {
      add(
        'support-preset-unknown',
        `支座 ${formatScalar(support.id)} 的预设 ${describeValue(rawPreset)} 不被本程序识别；` +
          `可用值：${SUPPORT_PRESETS.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        support.id,
      )
    }

    const fixed = support.fixed
    if (fixed !== undefined) {
      if (!Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
        add(
          'support-mask-out-of-range',
          `支座 ${formatScalar(support.id)} 的固定掩码 ${formatScalar(fixed)} 超出 6 位范围（0–63）；` +
            '6 个自由度之外没有位可固定，越界掩码会被当作别的自由度解释。',
          'error',
          support.id,
        )
      } else if (presetKnown) {
        const expected = SUPPORT_PRESET_FIXED[support.preset]
        if (fixed !== expected) {
          add(
            'support-mask-preset-mismatch',
            `支座 ${formatScalar(support.id)} 的预设是 ${formatScalar(support.preset)}，按唯一映射应为 ${expected}` +
              `（0b${expected.toString(2).padStart(6, '0')}），实际 fixed=${formatScalar(fixed)}` +
              `（0b${fixed.toString(2).padStart(6, '0')}）；两套真相会让派生结果取决于读哪一边，` +
              '请改正掩码或改预设。',
            'error',
            support.id,
          )
        }
      }
    }

    // 有效固定掩码：给了 fixed 以它为准，否则按预设的唯一映射解析。
    // 下面的"约束 + 弹簧"冲突检查要用它——`preset: 'pinned'` 本身就意味着
    // 三个平动被固定，只看 `support.fixed` 会漏掉未显式写掩码的支座。
    const effectiveFixed =
      fixed !== undefined
        ? Number.isInteger(fixed) && fixed >= 0 && fixed <= 0b111111
          ? fixed
          : undefined
        : presetKnown
          ? SUPPORT_PRESET_FIXED[support.preset]
          : undefined

    const springs = support.springs
    if (springs !== undefined) {
      if (!isSpringVector(springs)) {
        add(
          'support-springs-invalid',
          `支座 ${formatScalar(support.id)} 的弹簧刚度必须是 6 个有限数值（N/m、N·m/rad）；` +
            '非法值会污染刚度矩阵。',
          'error',
          support.id,
        )
      } else if (springs.some((stiffness) => stiffness < 0)) {
        add(
          'support-springs-negative',
          `支座 ${formatScalar(support.id)} 的弹簧刚度 ${describeValue(springs)} 含负值：` +
            '负刚度会让结构自激失稳、刚度矩阵非正定，刚度分量必须 ≥ 0。' +
            '若本意是让该自由度自由，请填 0（0 = 不连接，不是无穷大刚度）。',
          'error',
          support.id,
        )
      } else if (support.preset === 'spring' && springs.every((stiffness) => stiffness === 0)) {
        add(
          'support-springs-missing',
          `支座 ${formatScalar(support.id)} 的预设是弹性（spring），但 springs 的 6 个分量全为 0：` +
            '六向都不连接等于一个什么都不约束的空支座（模型可能奇异）。' +
            '请给至少一个有刚度的分量，或把预设改为固定类。',
          'error',
          support.id,
        )
      }
    } else if (support.preset === 'spring') {
      add(
        'support-springs-missing',
        `支座 ${formatScalar(support.id)} 的预设是弹性（spring），但没有给出弹簧刚度；` +
          '请补 6 个分量，或把预设改为不带刚度的形式。',
        'error',
        support.id,
      )
    }

    const settlement = support.settlement
    const settlementValid = settlement !== undefined && isSpringVector(settlement)
    if (settlement !== undefined && !settlementValid) {
      add(
        'support-settlement-invalid',
        `支座 ${formatScalar(support.id)} 的沉降必须是 6 个有限数值（平动 m、转动 rad）；` +
          '非法值会变成无法解释的强制位移。' +
          '注意符号：值沿该分量的**全局正方向**——向下沉降 δ（全局 Z 向上）请写 -δ，' +
          '派生不会替用户翻转符号。',
        'error',
        support.id,
      )
    }

    // 同一自由度既约束（fixed 位为 1，或非零沉降）又带非零弹簧 → 物理矛盾。
    // 与 femrs 内核同口径（`INVALID_MODEL`），但必须**打开文档就报**：
    // 等到求解才失败会把"文档写错"表现成"软件算不了"。
    if (springs !== undefined && isSpringVector(springs) && effectiveFixed !== undefined) {
      const conflicts: string[] = []
      for (let dof = 0; dof < 6; dof++) {
        const constrainedByMask = ((effectiveFixed >> dof) & 1) === 1
        const constrainedBySettlement =
          settlement !== undefined &&
          isSpringVector(settlement) &&
          (settlement[dof] ?? 0) !== 0
        const stiffness = springs[dof] ?? 0
        if ((constrainedByMask || constrainedBySettlement) && stiffness !== 0) {
          const sources: string[] = []
          if (constrainedByMask) sources.push('固定掩码')
          if (constrainedBySettlement) sources.push('沉降')
          conflicts.push(
            `自由度 ${dof}（被${sources.join(' + ')}约束，弹簧 k=${formatScalar(stiffness)}）`,
          )
        }
      }
      if (conflicts.length > 0) {
        add(
          'support-springs-conflict',
          `支座 ${formatScalar(support.id)} 在${conflicts.join('、')}上既约束又加弹簧：` +
            '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL），' +
            '请二选一。同一结点的不同自由度可以分别固定 / 加弹簧，' +
            '例如 pinned + 转动弹簧（半刚性支座）是允许的。',
          'error',
          support.id,
        )
      }
    }

    // 非 spring 预设给了非零弹簧：**warning 而不是 error**。
    // 理由：约束与弹簧可以落在同一结点的**不同自由度**上（如 pinned 固定三个平动、
    // 转动自由度给弹簧 = 半刚性支座），这是内核支持且工程上常见的组合，
    // 一刀切报错会把它禁掉。真正矛盾的情况（同一自由度两者都有）已由上面的
    // `support-springs-conflict` 报 error。这里只提示"预设与刚度可能意图不一致"。
    if (
      support.preset !== 'spring' &&
      springs !== undefined &&
      isSpringVector(springs) &&
      springs.some((stiffness) => stiffness !== 0)
    ) {
      add(
        'support-springs-with-fixed-preset',
        `支座 ${formatScalar(support.id)} 的预设是 ${formatScalar(support.preset)}（固定类），` +
          '却又给了非零弹簧刚度：未被固定掩码约束的自由度上弹簧会生效；' +
          '若本意是固定支座，请删除 springs；若本意是半刚性支座，可保留，' +
          '但请确认弹簧只落在未固定的自由度上（同一自由度两者都有会报 support-springs-conflict）。',
        'warning',
        support.id,
      )
    }
  }

  // 同一物理结点上多个支座 → 冲突（与结点荷载同一套坐标键）。
  for (const group of supportGroups.values()) {
    if (group.entries.length <= 1) continue
    const entries = group.entries
      .map((entry) => `(构件 ${formatScalar(entry.member)}, ${formatScalar(entry.end)} 端 / 支座 ${formatScalar(entry.id)})`)
      .join('、')
    add(
      'support-target-duplicate',
      `结点 ${formatPoint(group.point)} 上有多个支座声明：${entries}；` +
        '派生后它们约束同一个结点，必须报冲突，不能静默取其一（ADR-0017 §七）。' +
        '请删掉多余支座，或把它们的预设合并成一个。',
      'error',
      group.entries[1]?.id,
    )
  }

  // ── Link：坐标、刚度、自连接提示 ─────────────────────────────────
  checkLinks(rawLinks, add)

  // ── 工况：样式引用 ───────────────────────────────────────────────
  for (const loadCase of loadCases) {
    const caseLabel = `荷载工况 ${formatScalar(loadCase.name)}（id ${formatScalar(loadCase.id)}）`

    // v1 的字段出现在 v2 文档里：既不当作"没填"，也不静默忽略——
    // 静默忽略会让用户以为荷载还在，而派生只看 patterns。报 warning 并点名迁移函数。
    const legacyFields = ['loads', 'kind', 'gravity'].filter((field) => field in loadCase)
    if (legacyFields.length > 0) {
      add(
        'loadcase-legacy-field',
        `${caseLabel} 仍带有 v1 的 ${legacyFields.join(' / ')} 字段；` +
          'v2 里荷载、种类与自重系数属于荷载样式，工况只引用样式。' +
          '这些旧字段**不会**参与派生；请用 `migrateDocumentV1ToV2` 把工况迁移成样式。',
        'warning',
        loadCase.id,
      )
    }

    const refs = arrayOf<LoadPatternRef>(
      loadCase.patterns,
      `loadCases[${formatScalar(loadCase.id)}].patterns`,
      add,
    )
    // 时程荷载：先收集，再决定"patterns 为空"是不是错误。
    const timeSeriesCount = checkDocumentTimeSeries(loadCase, caseLabel, add)
    const declaredType = analysisConfig?.['type']
    if (timeSeriesCount > 0) {
      if (declaredType !== 'time-history') {
        // 与 IR 校验同口径：这份荷载不会被施加，但文档本身仍能按原类型求解，
        // 所以是 warning——用户需要看到的是"它没生效"，而不是"打不开"。
        add(
          'loadcase-timeseries-unused',
          `${caseLabel} 给了 timeSeries，但分析类型是 ` +
            `${typeof declaredType === 'string' ? declaredType : 'linear（缺省）'}：` +
            '时间序列荷载只在 time-history 分析中施加，本次分析不会用到它。' +
            '若要做时程分析，请把 analysisConfig.type 改成 time-history 并补上 timeHistory 积分参数。',
          'warning',
          loadCase.id,
        )
      } else if (refs.length > 0) {
        // 时程分析只按 timeSeries 施加外载：patterns 展开出的静态 forces /
        // elementLoads 会被求解器忽略。结果仍然可解释（用户知道静态值被忽略），
        // 所以不拦，但绝不静默。
        add(
          'loadcase-patterns-in-time-history',
          `${caseLabel} 同时给了 patterns 与 timeSeries：时程分析只按时间序列荷载施加，` +
            'patterns 展开出的静态荷载（IR 的 forces / elementLoads）会被**忽略**（不叠加、也不报错）。' +
            '请删除 patterns（这一工况可以只给 timeSeries），或把静态荷载改写成 const 类型的时间序列荷载。',
          'warning',
          loadCase.id,
        )
      }
    }
    if (refs.length === 0 && timeSeriesCount === 0) {
      add(
        'case-patterns-empty',
        `${caseLabel} 没有引用任何荷载样式（patterns 为空）；空工况算出来是零，` +
          '却会以"已求解"的身份出现在结果里。要么删除该工况，要么补上参与计算的样式；' +
          '时程工况也可以用 timeSeries 直接给出时间序列荷载（此时 patterns 允许为空）。',
        'error',
        loadCase.id,
      )
    }

    const seenPatterns = new Set<number>()
    for (const ref of refs) {
      const patternId = ref.patternId
      if (!Number.isInteger(patternId) || patternId <= 0) {
        add(
          'case-pattern-missing',
          `${caseLabel} 的样式引用 patternId=${describeValue(patternId)} 不是正整数；` +
            '请改成已有样式的编号' +
            (patterns.length > 0
              ? `（当前样式：${patterns
                  .map((pattern) => `${formatScalar(pattern.id)} ${formatScalar(pattern.name)}`)
                  .join('、')}）`
              : '（文档里还没有任何样式）') +
            '。',
          'error',
          loadCase.id,
        )
      } else if (!patternIds.has(patternId)) {
        add(
          'case-pattern-missing',
          `${caseLabel} 引用了不存在的荷载样式 id ${patternId}；` +
            '工况按 id 绑定样式，样式被删掉后工况必须同步修正，否则这项引用会被静默忽略。',
          'error',
          loadCase.id,
        )
      }

      const factor = ref.factor
      if (factor !== undefined) {
        if (!isFiniteNumber(factor)) {
          add(
            'case-pattern-factor-invalid',
            `${caseLabel} 对样式 ${formatScalar(patternId)} 的参与系数 ` +
              `factor=${describeValue(factor)} 不是有限数值；NaN / Infinity 会污染整条工况的结果。`,
            'error',
            loadCase.id,
          )
        } else if (factor === 0) {
          add(
            'case-pattern-factor-invalid',
            `${caseLabel} 对样式 ${formatScalar(patternId)} 的参与系数是 0；系数 0 等于不引用该样式，` +
              '它会在结果里静默消失。要排除该样式请删除这条引用。',
            'error',
            loadCase.id,
          )
        }
      }

      if (seenPatterns.has(patternId)) {
        add(
          'case-pattern-duplicate',
          `${caseLabel} 重复引用样式 ${formatScalar(patternId)}；同一工况里同一批荷载会被**静默相加**，` +
            '请合并成一条引用（系数相加）或删掉多余的一条。',
          'error',
          loadCase.id,
        )
      }
      seenPatterns.add(patternId)
    }

    // 温度与外力**跨样式**混在同一工况：结果会线性叠加，允许，但必须明说。
    // 同一样式内的混用已由 checkLoads 的 pattern-temperature-mixed-with-forces 报告；
    // 这里只报"温度只在某些样式、外力只在另一些样式"的情形，避免重复刷屏。
    const temperaturePatterns: string[] = []
    const externalPatterns: string[] = []
    for (const ref of refs) {
      const kinds = patternLoadKinds.get(ref.patternId)
      if (kinds === undefined) continue
      const pattern = patterns.find((candidate) => candidate.id === ref.patternId)
      const name = pattern === undefined ? formatScalar(ref.patternId) : formatScalar(pattern.name)
      if (kinds.temperature && !kinds.external) temperaturePatterns.push(name)
      else if (kinds.external && !kinds.temperature) externalPatterns.push(name)
    }
    if (temperaturePatterns.length > 0 && externalPatterns.length > 0) {
      add(
        'case-temperature-mixed-with-forces',
        `${caseLabel} 同时引用了含温度荷载的样式（${temperaturePatterns.join('、')}）与` +
          `含结点 / 线 / 面荷载的样式（${externalPatterns.join('、')}）：` +
          '结果会同时包含温度效应与外力（线性叠加）。这通常是合法的组合，' +
          '但请确认这是本意；若要分开查看，请拆成两条工况 / 组合。',
        'warning',
        loadCase.id,
      )
    }
  }

  // ── 施工阶段（ADR-0022） ─────────────────────────────────────────
  // 放在工况 / 自重之后、组合之前：它要复用已收集的 `patternIds`、样式荷载与
  // 材料表；阶段自重的密度检查也用它自己的作用范围（本阶段新增构件），
  // 与上面全模型口径的自重检查是**两条独立的检查**，互不替代。
  const stageIds =
    documentStages === undefined
      ? new Set<number>()
      : checkDocumentStages(documentStages, {
          members,
          patterns,
          patternIds,
          materialById,
          supports,
          links,
          analysisConfig,
          add,
        })

  // ── 自重 → 材料密度 ─────────────────────────────────────────────
  // 内核在 density 缺失时把自重当 0（`Frame3D` 的默认密度就是 0），
  // 结果会"看起来正常"却整体偏小。文档层能查出来，就必须在这里拦下。
  if (selfWeightPatterns.length > 0) {
    // 消息里同时点名"哪个工况引用了它"：v2 的自重系数在样式上，只说样式名，
    // 用户还得自己翻工况才能确认它到底参不参与计算。
    const gravityLabels = selfWeightPatterns
      .map((pattern) => {
        const cases = referencingCaseNames.get(pattern.id) ?? []
        return (
          `${formatScalar(pattern.name)}（selfWeightMultiplier=${formatScalar(pattern.selfWeightMultiplier)}` +
          `${cases.length > 0 ? `，被工况 ${cases.join('、')} 引用` : ''}）`
        )
      })
      .join('、')
    const checkedMaterials = new Set<number>()
    for (const member of members) {
      // 虚面不派生单元、不产生自重，不需要 density（它的自重若需要请显式写面荷载）。
      if (member.behavior === 'load-only') continue
      if (member.materialId === undefined || checkedMaterials.has(member.materialId)) continue
      checkedMaterials.add(member.materialId)
      const material = materialById.get(member.materialId)
      // 悬空材料引用已由 material-missing 报告；非法 density 已由
      // material-density-invalid 报告，这里只查"缺失"这一种。
      if (!material || material.density !== undefined) continue
      add(
        'gravity-without-density',
        `荷载样式 ${gravityLabels} 启用了自重（selfWeightMultiplier ≠ 0），` +
          `但被构件引用的材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）缺少 density；` +
          '派生后自重将为 0，而结果看起来正常。' +
          '请补上质量密度（kg/m³），或把不施加自重的样式 selfWeightMultiplier 置 0。',
        'error',
        material.id,
      )
    }
  }

  // ── 组合 → 工况 ─────────────────────────────────────────────────
  for (const combination of loadCombinations) {
    if (!includesValue(LOAD_COMBINATION_KINDS, combination.kind)) {
      add(
        'combination-kind-unknown',
        `荷载组合 ${formatScalar(combination.name)}（id ${formatScalar(combination.id)}）的种类 ` +
          `${describeValue(combination.kind)} 不被本程序识别；` +
          `可用值：${LOAD_COMBINATION_KINDS.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        combination.id,
      )
    }
    const factors = arrayOf<LoadFactor>(
      combination.factors,
      `loadCombinations[${formatScalar(combination.id)}].factors`,
      add,
    )
    const seenCases = new Set<number>()
    for (const factor of factors) {
      if (!caseIds.has(factor.caseId)) {
        // 组合按**使用阶段工况**定义（ADR-0022 §五）：阶段结果分属不同刚度状态，
        // 按系数加权没有物理意义。文档里没有"组合引用阶段"的字段（`LoadFactor`
        // 只有 `caseId`），所以这里不会出现"阶段被组合引用"这种合法写法；
        // 但 id 是同一个空间，用户可能把阶段 id 写成 caseId——那时要明说是哪一类
        // 对象，否则"工况不存在"会把人引向错误方向。
        add(
          'combination-case-missing',
          `荷载组合 ${formatScalar(combination.name)} 引用了不存在的荷载工况 id ${formatScalar(factor.caseId)}；` +
            (stageIds.has(factor.caseId)
              ? '该 id 是**施工阶段**，不是使用阶段工况：阶段结果分属不同刚度状态，' +
                '不进组合（ADR-0022 §五），组合只能引用 `loadCases` 里的使用阶段工况。' +
                '请把组合系数指向一个使用阶段工况，阶段结果通过阶段运行单独查看。'
              : '组合系数按工况 id 绑定，工况被删掉后组合必须同步修正，否则这一项会被静默忽略。'),
          'error',
          combination.id,
        )
      }
      if (!isFiniteNumber(factor.factor)) {
        add(
          'combination-factor-invalid',
          `荷载组合 ${formatScalar(combination.name)} 对工况 ${formatScalar(factor.caseId)} 的系数 ` +
            `${describeValue(factor.factor)} 不是有限数值；NaN 会让整条组合结果失效。`,
          'error',
          combination.id,
        )
      }
      if (seenCases.has(factor.caseId)) {
        add(
          'combination-factor-duplicate',
          `荷载组合 ${formatScalar(combination.name)} 对工况 ${formatScalar(factor.caseId)} 重复给出系数；` +
            '后一条会静默覆盖前一条，必须只保留一条。',
          'error',
          combination.id,
        )
      }
      seenCases.add(factor.caseId)
    }
  }

  // ── 分组：父引用、成环、种类与 attributes ───────────────────────
  // 项目声明了但当前 profile 没装的插件：用于把"该装配谁"写进分组种类的降级提示。
  const missingSpecializations = specializations.filter(
    (id) => !registries.specializations.has(id),
  )
  const groupById = new Map<number, Group>()
  for (const group of groups) {
    groupById.set(group.id, group)
    if (group.parentId !== undefined && !groupIds.has(group.parentId)) {
      add(
        'group-parent-missing',
        `分组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的父分组 ${formatScalar(group.parentId)} 不存在；` +
          '模型树的层级无法建立，请修正 parentId。',
        'error',
        group.id,
      )
    }
    if (group.order !== undefined && !isFiniteNumber(group.order)) {
      add(
        'group-order-invalid',
        `分组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的排序值 order=${describeValue(group.order)} 必须是有限数值；` +
          'NaN 会让模型树排序不可预测。',
        'error',
        group.id,
      )
    }

    const spec = registries.specializations.findGroupKind(group.kind)
    if (!spec) {
      const known = registries.specializations.groupKinds().map((kind) => kind.kind)
      add(
        'group-kind-unknown',
        `分组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的分组种类 \`${formatScalar(group.kind)}\` 未在当前 profile 注册；` +
          '无法解析它的成员，也无法解释 attributes。' +
          '需要装配提供该种类分组的特化插件' +
          `${
            missingSpecializations.length > 0
              ? `（项目声明但未装配：${missingSpecializations.join('、')}）`
              : '（项目未声明提供该种类的特化，请检查装配或项目声明）'
          }；` +
          (known.length > 0 ? `当前已装配的分组种类：${known.join('、')}。` : '当前未装配任何分组种类。') +
          '数据本身仍可只读查看，不会丢失。',
        'warning',
        group.id,
      )
    } else {
      // 只校验已注册的种类：未注册时连字段含义都不知道，报降级就够（上一分支）。
      // 不设 `additionalProperties: false`：旧插件读新文档时应保留未声明字段并报告，
      // 而不是因为多了一个字段就拒绝打开（ADR-0017 §五 的降级语义）。
      const attributeSpec: ValueSpec = { type: 'object', properties: spec.attributes }
      const result = validateValue(attributeSpec, group.attributes)
      if (!result.ok) {
        // validateValue 的根路径固定叫“参数”；这里根是 attributes，换掉更可读。
        const details = result.issues.map((issue) => issue.replace(/^参数/, 'attributes'))
        add(
          'group-attributes-invalid',
          `分组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的 attributes 不符合分组种类` +
            ` \`${formatScalar(group.kind)}\`（${formatScalar(spec.label)}）的声明：${details.join('；')}。` +
            '请修正属性值，或让特化插件补上字段说明。',
          'error',
          group.id,
        )
      }
    }
  }

  // 父链成环：模型树无法展开，且遍历会死循环；每个环只报一次。
  const reportedCycles = new Set<number>()
  for (const group of groups) {
    const path: number[] = []
    const onPath = new Set<number>()
    let current: Group | undefined = group
    while (current) {
      if (onPath.has(current.id)) {
        const cycle = path.slice(path.indexOf(current.id))
        for (const id of cycle) {
          if (reportedCycles.has(id)) continue
          reportedCycles.add(id)
          add(
            'group-parent-cycle',
            `分组 ${formatScalar(id)} 的 parentId 父链成环（${[...cycle, current.id].map(formatScalar).join(' → ')}）；` +
              '模型树无法展开，请修正 parentId。',
            'error',
            id,
          )
        }
        break
      }
      onPath.add(current.id)
      path.push(current.id)
      current = current.parentId === undefined ? undefined : groupById.get(current.parentId)
    }
  }

  // ── 项目声明的特化是否已装配 ────────────────────────────────────
  for (const id of specializations) {
    if (registries.specializations.has(id)) continue
    add(
      'specialization-missing',
      `项目声明需要特化 \`${formatScalar(id)}\`，当前 profile 未装配；` +
        '该特化提供的分组种类、荷载生成与指标将不可用。' +
        '项目可按只读方式打开（数据不会丢失）；请装配对应特化插件后重新打开以完整解析。',
      'warning',
      id,
    )
  }

  // ── 分析设置 ────────────────────────────────────────────────────
  if (analysisConfig !== undefined) {
    if (!includesValue(ANALYSIS_TYPES, analysisConfig['type'])) {
      add(
        'analysis-type-unknown',
        `分析类型 ${describeValue(analysisConfig['type'])} 不被本程序识别；` +
          `可用值：${ANALYSIS_TYPES.join(' / ')}。请升级程序或修正该值。`,
        'warning',
        'analysisConfig.type',
      )
    }
  }
  if (discretization !== undefined) {
    const segments = discretization['segmentsPerMember']
    if (!Number.isInteger(segments) || typeof segments !== 'number' || segments < 1) {
      add(
        'analysis-segments-invalid',
        `离散化设置 segmentsPerMember=${describeValue(segments)} 必须是 ≥1 的整数；` +
          '非法值会让"每构件几段"无法定义（本字段当前尚未参与派生，见下一条 warning）。',
        'error',
        'analysisConfig.discretization.segmentsPerMember',
      )
    } else if (segments > 1) {
      // 如实说明：校验器曾经写"它直接进入 inputHash"，但派生层至今仍按每构件
      // 1 段派生（变截面构件按桩号细分）。让它看起来生效，比不支持更危险。
      add(
        'analysis-segments-not-applied',
        `离散化设置 segmentsPerMember=${String(segments)} 已写入文档，但当前版本派生层` +
          '仍按每构件 1 段计算（变截面构件按桩号细分）：该设置**不参与派生、不影响结果**，' +
          '也不会改变 inputHash。需要按分段出结果时，请把构件拆成多根（或等派生层实现细分）。',
        'warning',
        'analysisConfig.discretization.segmentsPerMember',
      )
    }
    const shellTargetSize = discretization['shellTargetSize']
    if (
      shellTargetSize !== undefined &&
      (!isFiniteNumber(shellTargetSize) || shellTargetSize <= 0)
    ) {
      add(
        'analysis-shell-size-invalid',
        `离散化设置 shellTargetSize=${describeValue(shellTargetSize)} 必须是正数（米）；` +
          '网格尺寸直接影响壳的内力，非法值会让结果不可复现。',
        'error',
        'analysisConfig.discretization.shellTargetSize',
      )
    }
  }
  if (analysisConfig !== undefined) {
    // ── 质量源：类型错误报 error；`dead+live` 目前只是**存着** ────────
    // 派生层只按材料密度形成质量，活载没有折算成质量。写"已生效"会让用户
    // 以为模态周期考虑了活载，所以对非缺省值给出显式 warning。
    const massSource = analysisConfig['massSource']
    if (massSource !== undefined) {
      if (massSource !== 'dead' && massSource !== 'dead+live') {
        add(
          'analysis-mass-source-invalid',
          `质量源 massSource=${describeValue(massSource)} 不被本程序识别；` +
            '可用值：dead（仅恒载）/ dead+live（恒载 + 活载）。请修正该值。',
          'error',
          'analysisConfig.massSource',
        )
      } else if (massSource === 'dead+live') {
        add(
          'analysis-mass-source-not-applied',
          '质量源 dead+live 已写入文档，但当前版本派生层只按材料密度形成质量' +
            '（活载尚未折算为质量）：该设置**不参与派生、不影响结果**，也不会改变 inputHash。' +
            '因此模态分析会少掉活载那部分质量，周期可能偏短；需要计入活载质量时请等待派生层实现。',
          'warning',
          'analysisConfig.massSource',
        )
      }
    }

    const declaredType = analysisConfig['type']

    // ── 模态阶数（analysisConfig.modal.numModes） ──────────────────
    const modalSettings = analysisConfig['modal']
    if (modalSettings !== undefined) {
      if (!isRecord(modalSettings)) {
        add(
          'document-malformed',
          '文档的 analysisConfig.modal 必须是对象 { numModes: 正整数 }；已跳过模态设置检查。',
          'error',
          'analysisConfig.modal',
        )
      } else {
        const numModes = modalSettings['numModes']
        if (
          typeof numModes !== 'number' ||
          !Number.isInteger(numModes) ||
          numModes < 1 ||
          numModes > MAX_MODAL_COUNT
        ) {
          add(
            'analysis-modal-num-modes-invalid',
            `模态阶数 modal.numModes=${describeValue(numModes)} 非法：必须是 1…${String(MAX_MODAL_COUNT)} 的整数；` +
              '0 / 负数 / 小数 / 过大都无法定义"提取几阶"（阶数会进 IR 与 inputHash）。',
            'error',
            'analysisConfig.modal.numModes',
          )
        }
        if (declaredType !== 'modal') {
          add(
            'analysis-modal-not-applied',
            `分析类型是 ${describeValue(declaredType)}，analysisConfig.modal 保存了但本次不生效：` +
              '只有 type="modal" 时才会使用模态阶数。请确认分析类型是否选错，' +
              '或删除该设置以免误以为已经按模态计算。',
            'warning',
            'analysisConfig.modal',
          )
        }
      }
    }

    // ── 屈曲阶数与参考工况（analysisConfig.buckling） ───────────────
    const bucklingSettings = analysisConfig['buckling']
    if (bucklingSettings !== undefined) {
      if (!isRecord(bucklingSettings)) {
        add(
          'document-malformed',
          '文档的 analysisConfig.buckling 必须是对象 { numModes: 正整数, referenceCase?: 工况名 }；' +
            '已跳过屈曲设置检查。',
          'error',
          'analysisConfig.buckling',
        )
      } else {
        const numModes = bucklingSettings['numModes']
        if (
          typeof numModes !== 'number' ||
          !Number.isInteger(numModes) ||
          numModes < 1 ||
          numModes > MAX_MODAL_COUNT
        ) {
          add(
            'analysis-buckling-num-modes-invalid',
            `屈曲阶数 buckling.numModes=${describeValue(numModes)} 非法：必须是 1…${String(MAX_MODAL_COUNT)} 的整数；` +
              '0 / 负数 / 小数 / 过大都无法定义"提取几阶"（阶数会进 IR 与 inputHash）。',
            'error',
            'analysisConfig.buckling.numModes',
          )
        }
        const referenceCase = bucklingSettings['referenceCase']
        if (referenceCase !== undefined) {
          if (typeof referenceCase !== 'string' || referenceCase === '') {
            add(
              'analysis-buckling-reference-case-invalid',
              `屈曲参考工况 buckling.referenceCase=${describeValue(referenceCase)} 非法：必须是非空工况名；` +
                '没有参考工况时请删除该字段，而不是写空字符串。',
              'error',
              'analysisConfig.buckling.referenceCase',
            )
          } else {
            const names = new Set(
              loadCases
                .map((loadCase) => (isRecord(loadCase) ? loadCase['name'] : undefined))
                .filter((name): name is string => typeof name === 'string' && name !== ''),
            )
            if (!names.has(referenceCase)) {
              add(
                'buckling-reference-case-missing',
                `屈曲参考工况 ${JSON.stringify(referenceCase)} 不存在于文档的荷载工况` +
                  (names.size === 0
                    ? '（文档没有任何荷载工况）'
                    : `（现有：${[...names].map((name) => JSON.stringify(name)).join('、')}）`) +
                  '；屈曲因子 = 临界荷载 ÷ 参考工况荷载，参考工况不存在就无法定义临界荷载。' +
                  '请改成现有工况之一，或删除该设置。',
                'error',
                'analysisConfig.buckling.referenceCase',
              )
            }
          }
        }
        if (declaredType !== 'buckling') {
          add(
            'analysis-buckling-not-applied',
            `分析类型是 ${describeValue(declaredType)}，analysisConfig.buckling 保存了但本次不生效：` +
              '只有 type="buckling" 时才会使用屈曲阶数与参考工况。请确认分析类型是否选错，' +
              '或删除该设置以免误以为已经按屈曲计算。',
            'warning',
            'analysisConfig.buckling',
          )
        }
      }
    }
  }
  if (analysisConfig !== undefined) {
    const convergence = analysisConfig['convergence']
    if (convergence !== undefined) {
      if (!isRecord(convergence)) {
        add(
          'document-malformed',
          '文档的 analysisConfig.convergence 必须是对象；已跳过收敛检查。',
          'error',
          'analysisConfig.convergence',
        )
      } else {
        const tolerance = convergence['tolerance']
        if (tolerance !== undefined && (!isFiniteNumber(tolerance) || tolerance <= 0)) {
          add(
            'analysis-tolerance-invalid',
            `收敛容差 tolerance=${describeValue(tolerance)} 必须是正数；` +
              '非正容差会让非线性迭代永不收敛或立即假收敛。',
            'error',
            'analysisConfig.convergence.tolerance',
          )
        }
      }
    }
  }

  // ── 时程分析：积分参数 + 时间序列荷载 ──────────────────────────
  // 时程分析没有"缺省参数"可退：步长与步数决定结果，必须由文档显式给出；
  // 也没有"缺省荷载"可退：至少要有一条工况带 timeSeries，否则内核的瞬态
  // 求解没有外载入口（模型级 addPattern 一个都没有）。两条都报 error——
  // 少了任何一条，"运行分析"只会得到一条静力题的暂态过程或一个空载荷解。
  if (analysisConfig !== undefined) {
    const declaredType = analysisConfig['type']
    const timeHistory = analysisConfig['timeHistory']
    if (declaredType === 'time-history') {
      if (timeHistory === undefined) {
        add(
          'analysis-time-history-missing',
          '分析类型是 time-history，但 analysisConfig.timeHistory 缺失：时程分析必须给出时间步长与步数' +
            '（{ dt（s，> 0）, steps（≥ 1 的整数）, rayleighMass?, rayleighStiffness? }）。' +
            '没有积分参数就没有可执行的积分，不会替你猜一组默认值后继续算。',
          'error',
          'analysisConfig.timeHistory',
        )
      } else if (!isRecord(timeHistory)) {
        add(
          'document-malformed',
          '文档的 analysisConfig.timeHistory 必须是对象；已跳过积分参数检查。',
          'error',
          'analysisConfig.timeHistory',
        )
      } else {
        const dt = timeHistory['dt']
        if (!isFiniteNumber(dt) || dt <= 0) {
          add(
            'analysis-time-history-dt-invalid',
            `时程积分参数 dt=${describeValue(dt)} 非法：必须是正的有限数（单位 s）；` +
              '步长为 0 / 负数 / NaN 时积分没有定义。',
            'error',
            'analysisConfig.timeHistory.dt',
          )
        }
        const steps = timeHistory['steps']
        if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) {
          add(
            'analysis-time-history-steps-invalid',
            `时程积分参数 steps=${describeValue(steps)} 非法：必须是 ≥ 1 的整数；` +
              '步数决定总时长（dt × steps），0 / 小数 / NaN 会让时程长度失去意义。',
            'error',
            'analysisConfig.timeHistory.steps',
          )
        }
        // Rayleigh 系数直接乘进阻尼矩阵：非有限或负系数会让整条历史变成 NaN / 自激。
        for (const key of ['rayleighMass', 'rayleighStiffness'] as const) {
          const value = timeHistory[key]
          if (value !== undefined && (!isFiniteNumber(value) || value < 0)) {
            add(
              'analysis-time-history-rayleigh-invalid',
              `时程积分参数 ${key}=${describeValue(value)} 非法：必须是有限且 ≥ 0 的 Rayleigh 阻尼系数` +
                '（C = αM + βK）；非有限值会让位移历史变成 NaN，负阻尼会自激放大。',
              'error',
              `analysisConfig.timeHistory.${key}`,
            )
          }
        }
      }
      if (!loadCases.some((loadCase) => hasTimeSeriesLoads(loadCase))) {
        add(
          'time-history-without-timeseries',
          '分析类型是 time-history，但没有任何荷载工况带时间序列荷载（timeSeries）：' +
            '时程分析需要时间序列荷载，内核的瞬态求解只接受 addPattern 的结点时程，' +
            '没有 timeSeries 就没有外载（解出来是自由振动或全零）。' +
            '请在至少一条工况上给出 timeSeries = [{ node, dof, kind, a, b?, c? }]。',
          'error',
          'analysisConfig.type',
        )
      }
    } else if (timeHistory !== undefined && includesValue(ANALYSIS_TYPES, declaredType)) {
      // 类型是已知的、但不是时程：这些参数不会被任何求解路径读取。
      // warning 而不是 error：文档仍可打开与求解，只是参数无意义。
      add(
        'analysis-time-history-unused',
        `分析类型是 ${String(declaredType)}，但仍给出了 analysisConfig.timeHistory；` +
          '时程积分参数只在 time-history 分析中使用，本次分析会忽略它们。' +
          '请删除该字段，或把分析类型改成 time-history。',
        'warning',
        'analysisConfig.timeHistory',
      )
    }
  }

  // ── 反应谱：组合设置 + 谱数据 ─────────────────────────────────
  // 谱是**用户/规范插件给的数据**（平台不内置规范谱），所以这里检查的是
  // "这份数据自洽吗"：点列升序、数值有限、log-log 下的正周期/正谱值、
  // 方向不重复。坏谱不会让求解崩溃，只会让插值在某个周期区间给出错误数值，
  // 而错误数值看起来完全正常——必须在打开文档时就报出来。
  if (analysisConfig !== undefined) {
    const declaredType = analysisConfig['type']
    const responseSpectrum = analysisConfig['responseSpectrum']
    if (declaredType === 'response-spectrum') {
      if (responseSpectrum === undefined) {
        add(
          'analysis-response-spectrum-missing',
          '分析类型是 response-spectrum，但 analysisConfig.responseSpectrum 缺失：' +
            '反应谱分析必须给出组合方法（SRSS / CQC / ABS）与至少一个方向的谱数据' +
            '（{ method, directions: [{ dir, spectrum, factor? }], dampingRatio?, maxModes?, targetMassRatio? }）。' +
            '谱由用户或规范插件提供——本平台不内置任何规范谱，不会替你挑一条后继续算。',
          'error',
          'analysisConfig.responseSpectrum',
        )
      } else if (!isRecord(responseSpectrum)) {
        add(
          'analysis-response-spectrum-invalid',
          `analysisConfig.responseSpectrum=${describeValue(responseSpectrum)} 非法：必须是对象 ` +
            '{ method, directions, dampingRatio?, maxModes?, targetMassRatio? }。',
          'error',
          'analysisConfig.responseSpectrum',
        )
      } else {
        checkDocumentResponseSpectrum(responseSpectrum, add)
      }
    } else if (
      responseSpectrum !== undefined &&
      includesValue(ANALYSIS_TYPES, declaredType)
    ) {
      // 参数不会被任何求解路径读取。warning 而不是 error：文档仍能打开与求解。
      add(
        'analysis-response-spectrum-unused',
        `分析类型是 ${String(declaredType)}，但仍给出了 analysisConfig.responseSpectrum；` +
          '谱数据与组合方法只在 response-spectrum 分析中使用，本次分析会忽略它们。' +
          '请删除该字段，或把分析类型改成 response-spectrum。',
        'warning',
        'analysisConfig.responseSpectrum',
      )
    }
  }

  // ── P-Δ（二阶）迭代参数 ────────────────────────────────────────
  // 参数直接改变求解结果（maxIter 决定是否提前放弃、tolerance 决定收敛到哪一轮），
  // 且会随派生写进 IR / inputHash，所以坏值必须在打开文档时就报出来。
  // 整个字段缺省**合法**：缺省值由 IR 契约给出（20 / 1e-6），与内核缺省同口径；
  // 为"没特别要求"报错会逼用户抄一遍缺省值。
  if (analysisConfig !== undefined) {
    const declaredType = analysisConfig['type']
    const pDelta = analysisConfig['pDelta']
    const typeKnown = includesValue(ANALYSIS_TYPES, declaredType)
    if (pDelta !== undefined && pDelta !== null) {
      if (!isRecord(pDelta)) {
        add(
          'analysis-pdelta-invalid',
          `analysisConfig.pDelta=${describeValue(pDelta)} 非法：必须是对象 ` +
            '{ maxIter?（≥ 1 的整数）, tolerance?（正的有限数） }，或整个省略以使用缺省值。',
          'error',
          'analysisConfig.pDelta',
        )
      } else {
        const maxIter = pDelta['maxIter']
        if (
          maxIter !== undefined &&
          (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1)
        ) {
          add(
            'analysis-pdelta-max-iter-invalid',
            `P-Δ 迭代参数 maxIter=${describeValue(maxIter)} 非法：必须是 ≥ 1 的整数；` +
              '0 / 负数 / 小数 / NaN 都无法定义几何刚度回代的轮数。',
            'error',
            'analysisConfig.pDelta.maxIter',
          )
        }
        const tolerance = pDelta['tolerance']
        if (
          tolerance !== undefined &&
          (!isFiniteNumber(tolerance) || tolerance <= 0)
        ) {
          add(
            'analysis-pdelta-tolerance-invalid',
            `P-Δ 迭代参数 tolerance=${describeValue(tolerance)} 非法：必须是正的有限数` +
              '（位移相对收敛容差）；0 / 负数 / NaN / Infinity 会让收敛判据失效。',
            'error',
            'analysisConfig.pDelta.tolerance',
          )
        }
      }
      // 类型是已知的、但不是 p-delta：参数不会被任何求解路径读取。
      // warning 而不是 error：文档仍可打开与求解，只是参数无意义。
      if (typeKnown && declaredType !== 'p-delta') {
        add(
          'analysis-pdelta-unused',
          `分析类型是 ${String(declaredType)}，但仍给出了 analysisConfig.pDelta；` +
            'P-Δ 迭代参数只在 p-delta 分析中使用，本次分析会忽略它们。' +
            '请删除该字段，或把分析类型改成 p-delta。',
          'warning',
          'analysisConfig.pDelta',
        )
      }
    }
  }

  // ── 弧长法路径参数 ──────────────────────────────────────────────
  // 与 P-Δ 同一立场：四项直接改变路径（步数决定追多远、psi 决定首步 Δλ），
  // 会随派生写进 IR / inputHash，坏值必须在打开文档时就报出来。
  // 整个字段缺省**合法**：缺省值由 IR 契约给出（100 / 50 / 1e-8 / 0.1）。
  // ⚠️ 非法值在内核里会被**静默退回缺省**（`max_steps = 0 → 100` 等），
  // 用户以为改过的参数实际没生效——所以这里必须是 error，不能只报 warning。
  if (analysisConfig !== undefined) {
    const declaredType = analysisConfig['type']
    const arcLength = analysisConfig['arcLength']
    const typeKnown = includesValue(ANALYSIS_TYPES, declaredType)
    if (arcLength !== undefined && arcLength !== null) {
      if (!isRecord(arcLength)) {
        add(
          'analysis-arc-length-invalid',
          `analysisConfig.arcLength=${describeValue(arcLength)} 非法：必须是对象 ` +
            '{ maxSteps?（≥ 1 的整数）, maxIter?（≥ 1 的整数）, tolerance?（正的有限数）, ' +
            'psi?（正的有限数） }，或整个省略以使用缺省值（100 / 50 / 1e-8 / 0.1）。',
          'error',
          'analysisConfig.arcLength',
        )
      } else {
        const maxSteps = arcLength['maxSteps']
        if (
          maxSteps !== undefined &&
          (typeof maxSteps !== 'number' || !Number.isInteger(maxSteps) || maxSteps < 1)
        ) {
          add(
            'analysis-arc-length-max-steps-invalid',
            `弧长法参数 maxSteps=${describeValue(maxSteps)} 非法：必须是 ≥ 1 的整数；` +
              '它是最多走多少个路径点，0 / 负数 / 小数 / NaN 会让内核静默退回缺省 100。',
            'error',
            'analysisConfig.arcLength.maxSteps',
          )
        }
        const maxIter = arcLength['maxIter']
        if (
          maxIter !== undefined &&
          (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1)
        ) {
          add(
            'analysis-arc-length-max-iter-invalid',
            `弧长法参数 maxIter=${describeValue(maxIter)} 非法：必须是 ≥ 1 的整数；` +
              '它是每个路径点的 Newton 迭代上限，0 / 负数 / 小数 / NaN 无法定义迭代。',
            'error',
            'analysisConfig.arcLength.maxIter',
          )
        }
        const tolerance = arcLength['tolerance']
        if (tolerance !== undefined && (!isFiniteNumber(tolerance) || tolerance <= 0)) {
          add(
            'analysis-arc-length-tolerance-invalid',
            `弧长法参数 tolerance=${describeValue(tolerance)} 非法：必须是正的有限数` +
              '（每个路径点的残差相对容差）；0 / 负数 / NaN / Infinity 会让收敛判据失效。',
            'error',
            'analysisConfig.arcLength.tolerance',
          )
        }
        const psi = arcLength['psi']
        if (psi !== undefined && (!isFiniteNumber(psi) || psi <= 0)) {
          add(
            'analysis-arc-length-psi-invalid',
            `弧长法参数 psi=${describeValue(psi)} 非法：必须是正的有限数（首个增量步的载荷因子，` +
              '经验值 0.05–0.2）；0 / 负数 / NaN 会被内核静默当作缺省 0.1。',
            'error',
            'analysisConfig.arcLength.psi',
          )
        }
      }
      // 类型是已知的、但不是 arc-length：参数不会被任何求解路径读取。
      if (typeKnown && declaredType !== 'arc-length') {
        add(
          'analysis-arc-length-unused',
          `分析类型是 ${String(declaredType)}，但仍给出了 analysisConfig.arcLength；` +
            '弧长法路径参数只在 arc-length 分析中使用，本次分析会忽略它们。' +
            '请删除该字段，或把分析类型改成 arc-length。',
          'warning',
          'analysisConfig.arcLength',
        )
      }
    }
  }

  return report()
}

/**
 * `checkDocumentStages` 需要的已解析上下文。
 *
 * 全部来自 `validateProjectDocument` 已经读出的集合：这里**不重新**解析文档，
 * 避免两套口径（例如"构件是否存在""样式是否已解析"）分叉。
 */
interface StageCheckContext {
  readonly members: readonly DocumentMember[]
  readonly patterns: readonly LoadPattern[]
  readonly patternIds: ReadonlySet<number>
  readonly materialById: ReadonlyMap<number, MaterialDef>
  readonly supports: readonly Support[]
  readonly links: readonly DocumentLink[]
  readonly analysisConfig: Readonly<Record<string, unknown>> | undefined
  readonly add: AddIssue
}

/**
 * 施工阶段（`ProjectDocument.documentStages`）的**文档层**校验 —— ADR-0022 §一/§四/§七。
 *
 * 阶段是文档里的一份"施工计划"，它引用构件与荷载样式；凡是"引用悬空 / 重复 /
 * 漏分配 / 与 v1 能力冲突"的写法都在这里显式报出，**不做任何自动修补**
 * （ADR-0022 §一⑥：自动挪动会让"我删了这个阶段它怎么自己跑到上一个阶段去了"
 * 无法解释）。
 *
 * 错误码（任务 T1 的契约；`stage-first-activates-empty` 等 ADR 早期命名统一为
 * 下面的 `stage-<实体>-<问题>` 形式）：
 *
 * | code | 级别 | 含义 |
 * |---|---|---|
 * | `stage-id-invalid` | error | id 不是正整数 |
 * | `stage-id-duplicate` | error | 同一 id 出现在两个阶段 |
 * | `stage-name-empty` | error | 阶段名为空 |
 * | `stage-name-duplicate` | error | 阶段名重复（结果是按名字索引的） |
 * | `stage-empty-activates` | error | 第 1 阶段没有激活任何构件 |
 * | `stage-member-missing` | error | 激活的构件 id 不存在 / 非法 |
 * | `stage-member-duplicate` | error | 同一构件在两个阶段（或同阶段两次）激活 |
 * | `stage-member-not-structural` | error | 激活了 `load-only` 虚面（它没有单元） |
 * | `stage-member-unassigned` | error | 结构构件没有被任何阶段激活（分阶段后它永远不会建） |
 * | `stage-pattern-missing` | error | 荷载样式引用悬空 / 非法 |
 * | `stage-pattern-duplicate` | error | 同一阶段重复引用同一样式（会被静默相加） |
 * | `stage-pattern-factor-invalid` | error | 系数非有限 / 为 0 |
 * | `stage-load-inactive-member` | error | 阶段荷载落在该阶段仍未激活的构件上 |
 * | `stage-shell-member` | error | 板 / 墙（壳）放在第 2 阶段及以后（v1 要求壳第 1 阶段激活） |
 * | `stage-support-inactive` | error | 支座锚固构件不在第 1 阶段激活（v1 支座不变） |
 * | `stage-settlement` | error | 有非零支座沉降（"在某一阶段施加强制位移"v1 不支持） |
 * | `stage-link-inactive` | error | Link 结点不是第 1 阶段活动构件提供的结点 |
 * | `stage-with-rigid-diaphragm` | error | 阶段 + `rigidDiaphragm: true`（MPC 阶段化未实现，v1 拒绝） |
 * | `stage-analysis-type-unsupported` | error | 阶段 + 无阶段语义的分析类型（只支持 linear / nonlinear-static） |
 * | `stage-nonlinear-shell-unsupported` | error | 阶段 + nonlinear-static + 板 / 墙（内核不支持壳的阶段化） |
 * | `stage-nonlinear-link-unsupported` | error | 阶段 + nonlinear-static + Link（内核不支持 Link 的阶段化） |
 * | `stage-nonlinear-spring-unsupported` | error | 阶段 + nonlinear-static + 节点弹簧（内核只接受零位移约束） |
 * | `stage-selfweight-no-density` | error | 阶段自重作用到的构件材料缺 `density`（内核会静默按 0 算） |
 * | `stage-empty` | error | 后续阶段既不激活构件也不加载（没有任何作用） |
 * | `stage-selfweight-no-members` | warning | 阶段引用了自重样式但本阶段没有新增构件（自重是空操作） |
 *
 * 不属于本函数的两类检查：
 *  - **未实现种类**（`prestress` / `moving`）：沿用既有两级处理——文档层在样式
 *    循环里报 warning（阶段引用已并入"被引用样式"集合），派生层报 error；
 *  - **阶段孤岛**（`stage-island`）：依赖几何 / 单元派生，文档层看不到，由
 *    `derive.ts` 显式拒绝。
 *
 * 返回**合法的阶段 id 集合**：组合校验用它把"组合误引施工阶段"与"工况被删掉"
 * 区分开，给出可操作的提示。
 *
 * 本函数**不抛异常**（与整个校验器同一承诺）：`documentStages` 来自磁盘 / 手改
 * JSON，字段可能是 `null` / 字符串 / 非数组，一律报问题并继续。
 */
function checkDocumentStages(
  stages: readonly DocumentStage[],
  ctx: StageCheckContext,
): ReadonlySet<number> {
  const { add } = ctx
  const stageIds = new Set<number>()
  if (stages.length === 0) return stageIds

  const memberById = new Map<number, DocumentMember>()
  for (const member of ctx.members) {
    // 重复 id 已由 `collectIds` 报 member-duplicate；这里按"首个生效"建索引，
    // 与派生层的 `memberById` 同口径，避免校验与派生指向不同构件。
    if (!memberById.has(member.id)) memberById.set(member.id, member)
  }
  const patternById = new Map<number, LoadPattern>()
  for (const pattern of ctx.patterns) {
    if (!patternById.has(pattern.id)) patternById.set(pattern.id, pattern)
  }

  const stageNames = new Set<string>()
  /** 构件 id → 激活它的阶段序号（1-based）；重复激活在这里被发现。 */
  const memberStage = new Map<number, number>()
  /** 每个阶段累计已激活构件（含本阶段）；阶段 k 的荷载只作用于 E_k。 */
  const activeCumulative: Set<number>[] = []
  /** 第 1 阶段激活的构件 id；支座 / Link 的阶段约束只认它们。 */
  const stageOneMembers = new Set<number>()
  for (const [index, stage] of stages.entries()) {
    const position = index + 1
    const rawId: unknown = stage.id
    const rawName: unknown = stage.name
    const nameText = typeof rawName === 'string' && rawName.length > 0 ? rawName : `#${position}`
    const idText = typeof rawId === 'number' ? String(rawId) : describeValue(rawId)
    const label = `施工阶段 ${nameText}（id ${idText}，第 ${position} 个）`

    // ── id / name ────────────────────────────────────────────────
    if (typeof rawId !== 'number' || !Number.isInteger(rawId) || rawId <= 0) {
      add(
        'stage-id-invalid',
        `${label} 的 id=${describeValue(rawId)} 不是正整数；` +
          '阶段 id 与其它实体共用 `nextId` 空间，非正/非整数 id 会让外部引用与结果标注都不可靠。',
        'error',
        `documentStages[${index}].id`,
      )
    } else if (stageIds.has(rawId)) {
      add(
        'stage-id-duplicate',
        `施工阶段 id ${rawId} 重复；阶段 id 是身份（结果与外部引用的键），` +
          '重复会让它们静默指向其中一个。请改成文档内唯一编号（删除不回收编号）。',
        'error',
        rawId,
      )
    } else {
      stageIds.add(rawId)
    }
    if (typeof rawName !== 'string' || rawName.length === 0) {
      add(
        'stage-name-empty',
        `${label} 缺少名字（name 必须是非空字符串）；阶段名是**阶段结果的键**` +
          '（阶段子模型的增量工况名），没有名字就无法把结果对应回阶段。',
        'error',
        `documentStages[${index}].name`,
      )
    } else if (stageNames.has(rawName)) {
      add(
        'stage-name-duplicate',
        `施工阶段名 ${JSON.stringify(rawName)} 重复；结果按名字索引，` +
          '重名会让两个阶段的结果静默合并 / 覆盖成一个。请改成可区分的名字。',
        'error',
        rawName,
      )
    } else {
      stageNames.add(rawName)
    }

    // ── activates：引用、重复、结构性与壳限制 ─────────────────────
    const rawActivates: unknown = stage.activates
    const stageMembers: number[] = []
    if (!Array.isArray(rawActivates)) {
      add(
        'document-malformed',
        `${label} 的 activates 必须是构件 id 数组（实际 ${describeValue(rawActivates)}）；` +
          '已跳过该阶段的激活集合检查，其余问题仍会列出。',
        'error',
        `documentStages[${index}].activates`,
      )
    } else {
      for (const rawMemberId of rawActivates as readonly unknown[]) {
        if (
          typeof rawMemberId !== 'number' ||
          !Number.isInteger(rawMemberId) ||
          rawMemberId <= 0
        ) {
          add(
            'stage-member-missing',
            `${label} 的 activates 含非法构件 id ${describeValue(rawMemberId)}：必须是正整数；` +
              '非正/非整数 id 无法对应到构件。',
            'error',
            `documentStages[${index}].activates`,
          )
          continue
        }
        const member = memberById.get(rawMemberId)
        if (member === undefined) {
          add(
            'stage-member-missing',
            `${label} 引用了不存在的构件 id ${rawMemberId}；` +
              '阶段按 id 绑定构件，构件被删掉后阶段必须同步修正（不会自动挪到别的阶段）。',
            'error',
            rawMemberId,
          )
          continue
        }
        if (member.behavior === 'load-only') {
          add(
            'stage-member-not-structural',
            `${label} 试图激活构件 ${rawMemberId}（${member.kind}），但它是 load-only 虚面：` +
              '虚面不派生单元、不参与刚度，没有"激活"可言，它的面荷载照样按导荷规则落到' +
              '周边构件上。请把它从 activates 里删掉（虚面不需要也不应该被激活）。',
            'error',
            rawMemberId,
          )
          continue
        }
        if (stageMembers.includes(rawMemberId)) {
          add(
            'stage-member-duplicate',
            `${label} 重复列出构件 ${rawMemberId}；` +
              '同一阶段的激活集合是**集合**语义，重复不会让刚度翻倍，只会让"它是不是分两次建"无法解释。',
            'error',
            rawMemberId,
          )
          continue
        }
        const owningStage = memberStage.get(rawMemberId)
        if (owningStage !== undefined) {
          add(
            'stage-member-duplicate',
            `构件 ${rawMemberId} 同时出现在第 ${owningStage} 个与第 ${position} 个施工阶段；` +
              '一个构件只能在一个阶段激活一次（第 k 阶段激活 = 从第 k 阶段起存在），' +
              '重复激活会让"它到底属于哪个阶段"没有唯一答案。',
            'error',
            rawMemberId,
          )
          continue
        }
        // v1 只支持杆系构件阶段化：板 / 墙（壳）必须第 1 阶段激活。
        // 理由（ADR-0022 §七"不做"）：新壳片的无应力安装构形需要"边界刚体拟合"，
        // 比杆件复杂；半实现的壳阶段化会给出"看起来正常、实际少了安装变形"的壳内力。
        if (position > 1 && isShellMemberKind(member.kind)) {
          add(
            'stage-shell-member',
            `构件 ${rawMemberId}（${member.kind}）是板 / 墙（派生壳单元），却被放在第 ${position} 个施工阶段；` +
              'v1 不支持壳的阶段化（新壳片的无应力安装构形需要边界刚体拟合，尚未实现）。' +
              '请把板 / 墙移到第 1 个施工阶段，或把它们移出阶段计划（仅做使用阶段分析）。',
            'error',
            rawMemberId,
          )
        }
        stageMembers.push(rawMemberId)
        memberStage.set(rawMemberId, position)
        if (position === 1) stageOneMembers.add(rawMemberId)
      }
    }
    // 第 1 阶段必须激活至少一根构件：没有已建结构，后续阶段也无从"接上去"。
    if (position === 1 && Array.isArray(rawActivates) && rawActivates.length === 0) {
      add(
        'stage-empty-activates',
        `${label} 没有激活任何构件；第 1 个施工阶段必须至少激活一根构件` +
          '（后续阶段可以是纯加载阶段，第 1 阶段不行：没有已建结构就没有可施工的起点）。',
        'error',
        `documentStages[${index}].activates`,
      )
    }

    // ── loads：样式引用、系数、自重作用范围 ─────────────────────
    const rawLoads: unknown = stage.loads
    const stagePatternIds: number[] = []
    let stageGravity = 0
    if (!Array.isArray(rawLoads)) {
      add(
        'document-malformed',
        `${label} 的 loads 必须是荷载样式引用数组（实际 ${describeValue(rawLoads)}）；` +
          '已跳过该阶段的荷载检查，其余问题仍会列出。',
        'error',
        `documentStages[${index}].loads`,
      )
    } else {
      for (const rawRef of rawLoads as readonly unknown[]) {
        if (!isRecord(rawRef)) {
          add(
            'document-malformed',
            `${label} 的 loads 里有一条不是对象（实际 ${describeValue(rawRef)}）；` +
              '已跳过该条，其余问题仍会列出。',
            'error',
            `documentStages[${index}].loads`,
          )
          continue
        }
        const rawPatternId: unknown = rawRef['patternId']
        if (
          typeof rawPatternId !== 'number' ||
          !Number.isInteger(rawPatternId) ||
          rawPatternId <= 0 ||
          !ctx.patternIds.has(rawPatternId)
        ) {
          add(
            'stage-pattern-missing',
            `${label} 引用了不存在的荷载样式 id ${describeValue(rawPatternId)}；` +
              '阶段按 id 绑定样式（引用而非复制），悬空引用会被静默忽略、少算一片荷载。' +
              `请改成已有样式的编号${ctx.patterns.length === 0 ? '（文档里还没有任何样式）' : ''}。`,
            'error',
            `documentStages[${index}].loads`,
          )
          continue
        }
        const rawFactor: unknown = rawRef['factor']
        const factor = rawFactor === undefined ? 1 : rawFactor
        let factorUsable = true
        if (typeof factor !== 'number' || !Number.isFinite(factor)) {
          add(
            'stage-pattern-factor-invalid',
            `${label} 对样式 ${rawPatternId} 的参与系数 factor=${describeValue(factor)} ` +
              '不是有限数值；NaN / Infinity 会污染整条阶段工况的结果。',
            'error',
            `documentStages[${index}].loads`,
          )
          factorUsable = false
        } else if (factor === 0) {
          add(
            'stage-pattern-factor-invalid',
            `${label} 对样式 ${rawPatternId} 的参与系数是 0；` +
              '系数 0 等于不引用该样式，它会在结果里静默消失。要排除该样式请删除这条引用。',
            'error',
            `documentStages[${index}].loads`,
          )
          factorUsable = false
        }
        if (stagePatternIds.includes(rawPatternId)) {
          add(
            'stage-pattern-duplicate',
            `${label} 重复引用样式 ${rawPatternId}；同一阶段的同一批荷载会被**静默相加**，` +
              '请合并成一条引用（系数相加）或删掉多余的一条。',
            'error',
            `documentStages[${index}].loads`,
          )
          continue
        }
        stagePatternIds.push(rawPatternId)
        const pattern = patternById.get(rawPatternId)
        if (pattern !== undefined && factorUsable) {
          // 自重系数按 ADR-0020 的口径累加：Σ(selfWeightMultiplier × 系数)。
          stageGravity += (pattern.selfWeightMultiplier ?? 0) * (factor as number)
        }
      }
    }

    // 后续阶段的空阶段：既不激活构件也不加载 —— 它没有任何作用，
    // 却会让阶段序列多一步、结果多一份"什么都没发生"的记录。
    if (
      position > 1 &&
      Array.isArray(rawActivates) &&
      Array.isArray(rawLoads) &&
      stageMembers.length === 0 &&
      stagePatternIds.length === 0
    ) {
      add(
        'stage-empty',
        `${label} 既不激活任何构件、也没有引用任何荷载样式；` +
          '它不会改变模型或荷载，却会让阶段序列多一个空步。请删除该阶段，或补上它要激活的构件 / 施加的荷载。',
        'error',
        `documentStages[${index}]`,
      )
    }

    // ── 累计激活集 + 阶段荷载必须落在已激活构件上 ───────────────
    const activeSoFar = new Set(activeCumulative[index - 1] ?? [])
    for (const memberId of stageMembers) activeSoFar.add(memberId)
    activeCumulative.push(activeSoFar)

    const reportedInactiveMembers = new Set<number>()
    for (const patternId of stagePatternIds) {
      const pattern = patternById.get(patternId)
      if (pattern === undefined || !Array.isArray(pattern.loads)) continue
      for (const rawLoad of pattern.loads as readonly unknown[]) {
        if (!isRecord(rawLoad)) continue
        const rawMember: unknown = rawLoad['member']
        if (
          typeof rawMember !== 'number' ||
          !Number.isInteger(rawMember) ||
          rawMember <= 0
        ) {
          continue // 荷载本身的形状 / 悬空引用由 checkLoads 报
        }
        if (reportedInactiveMembers.has(rawMember)) continue
        const member = memberById.get(rawMember)
        if (member === undefined) continue // 悬空引用由 checkLoads 报
        // 虚面不派生单元：它的面荷载按导荷规则落到周边构件上，那些构件是否
        // 已激活由派生期按"阶段工况引用的单元必须存在"再挡一道。
        if (member.behavior === 'load-only') continue
        if (!activeSoFar.has(rawMember)) {
          reportedInactiveMembers.add(rawMember)
          add(
            'stage-load-inactive-member',
            `${label} 引用的样式里有荷载作用在构件 ${rawMember}（${member.kind}）上，` +
              `但该构件到第 ${position} 个阶段仍未激活；这份荷载会作用在"尚不存在的结构"上，` +
              '阶段解无法解释。请把该荷载样式移到构件激活的阶段之后，或把构件提前激活。',
            'error',
            rawMember,
          )
        }
      }
    }

    // ── 阶段自重的密度要求（作用范围 = 本阶段新增构件） ──────────
    if (Number.isFinite(stageGravity) && stageGravity !== 0) {
      if (stageMembers.length === 0) {
        add(
          'stage-selfweight-no-members',
          `${label} 引用了自重样式（本阶段自重系数 Σ=${formatScalar(stageGravity)}），` +
            '但本阶段没有新激活任何构件：阶段自重只作用于本阶段新增构件，' +
            '这份自重不会加到任何地方（是空操作）。若本意是给已建结构加自重，' +
            '请把该样式放到那些构件被激活的阶段。',
          'warning',
          `documentStages[${index}].loads`,
        )
      }
      const checkedMaterials = new Set<number>()
      for (const memberId of stageMembers) {
        const member = memberById.get(memberId)
        if (member === undefined || member.materialId === undefined) continue
        if (checkedMaterials.has(member.materialId)) continue
        checkedMaterials.add(member.materialId)
        const material = ctx.materialById.get(member.materialId)
        // 悬空材料引用由 material-missing 报；非法 density 由
        // material-density-invalid 报，这里只查"缺失"这一种。
        if (material === undefined || material.density !== undefined) continue
        add(
          'stage-selfweight-no-density',
          `${label} 要求施加自重（Σ selfWeightMultiplier × 系数 = ${formatScalar(stageGravity)}），` +
            `但本阶段新增构件的材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）缺少 density；` +
            'femrs 内核在 density 缺失时把自重当 0，结果会看起来正常却整体偏小。' +
            '请补上质量密度（kg/m³），或把不施加自重的样式 selfWeightMultiplier 置 0。',
          'error',
          material.id,
        )
      }
    }
  }

  // ── 每个结构构件必须恰好在一个阶段激活一次 ──────────────────────
  // 漏分配的构件在阶段模型里**永远不会出现**：它有两端、有截面，但一次也没进过
  // 刚度矩阵，结果里也没有它的内力——这比报错危险（用户以为它在算）。
  for (const member of ctx.members) {
    if (member.behavior === 'load-only') continue
    if (memberStage.has(member.id)) continue
    add(
      'stage-member-unassigned',
      `构件 ${member.id}（${member.kind}）没有被任何施工阶段激活；` +
        '文档一旦分阶段，最终模型就不会再"自动包含"它——它一次也不会进入刚度矩阵，' +
        '结果里也不会有它的内力。请把它加到某个阶段的 activates 里。',
      'error',
      member.id,
    )
  }

  // ── 分析类型：阶段化只支持 linear / nonlinear-static ──────────────
  // 线性的逐阶段增量重解由编排层完成（T2）；非线性的"增量续算 + 单元出生 +
  // 状态跨阶段"由内核 `solve_staged_nonlinear` 提供（T3，femrs
  // `solveStagedNonlinear`）。其余分析类型都**没有阶段语义**：
  // p-Δ / 弧长 / 模态 / 屈曲 / 时程 / 反应谱 的结果都不对应"某一阶段末的状态"，
  // 拿阶段顺序去驱动它们会得到一个看起来完整、实际无法解释的结果。
  const rawType: unknown = ctx.analysisConfig?.['type']
  const stagedAnalysisType = includesValue(ANALYSIS_TYPES, rawType) ? rawType : undefined
  /** 阶段 + 非线性静力：唯一"内核已提供阶段语义"的非线性类型。 */
  const stagedNonlinear = stagedAnalysisType === 'nonlinear-static'
  if (stagedAnalysisType !== undefined && stagedAnalysisType !== 'linear' && !stagedNonlinear) {
    add(
      'stage-analysis-type-unsupported',
      `文档声明了 ${stages.length} 个施工阶段，但分析类型是 ${stagedAnalysisType}；` +
        '阶段化只支持 linear（逐阶段线性增量，T2）与 nonlinear-static' +
        '（内核 solve_staged_nonlinear：增量续算 + 单元出生 + 状态跨阶段，T3）。' +
        `${stagedAnalysisType} 没有阶段语义——它的结果不对应"某一阶段末的状态"，` +
        '按阶段顺序驱动只会得到一份无法解释的结果。' +
        '请把 analysisConfig.type 改成 linear / nonlinear-static，' +
        '或删除 documentStages 做一次性分析。',
      'error',
      'analysisConfig.type',
    )
  }
  if (stagedNonlinear) {
    checkStagedNonlinearSupport({
      add,
      members: ctx.members,
      supports: ctx.supports,
      links: ctx.links,
    })
  }

  // ── 刚性隔板：MPC 活动集必须随阶段变化，v1 显式拒绝 ─────────────
  // ADR-0022 §五：隔板只能在楼板浇筑之后生效；把未激活结点绑进 MPC 会得到
  // 一个"约束了不存在结点"的模型。当前内核也没有实现 rigidDiaphragm，
  // 静默按全模型隔板算比报错更危险。
  const assumptions: unknown = ctx.analysisConfig?.['assumptions']
  if (isRecord(assumptions) && assumptions['rigidDiaphragm'] === true) {
    add(
      'stage-with-rigid-diaphragm',
      '文档既是施工阶段、又开了 analysisConfig.assumptions.rigidDiaphragm；' +
        '刚性隔板（MPC）只能在楼板浇筑之后生效，活动集必须随阶段变化，' +
        '而内核当前没有实现它。v1 显式拒绝，不静默按全模型隔板计算。' +
        '请关闭 rigidDiaphragm，或删除 documentStages。',
      'error',
      'analysisConfig.assumptions.rigidDiaphragm',
    )
  }

  // ── 支座：v1 全部在第 1 阶段生效，且不允许沉降 ──────────────────
  for (const support of ctx.supports) {
    const target: unknown = support.target
    if (isRecord(target) && target['kind'] === 'member-end') {
      const rawMember: unknown = target['member']
      if (
        typeof rawMember === 'number' &&
        Number.isInteger(rawMember) &&
        !stageOneMembers.has(rawMember)
      ) {
        add(
          'stage-support-inactive',
          `支座 ${formatScalar(support.id)} 锚固在构件 ${rawMember} 上，但该构件不在第 1 个施工阶段激活；` +
            '施工临时支座、支座拆除与体系转换都不在 v1（ADR-0022 §七），' +
            '所以支座必须从第 1 阶段就生效：请把锚固构件放到第 1 阶段，或删除该支座。',
          'error',
          support.id,
        )
      }
    }
    const rawSettlement: unknown = support.settlement
    if (
      Array.isArray(rawSettlement) &&
      (rawSettlement as readonly unknown[]).some((value) => typeof value === 'number' && value !== 0)
    ) {
      add(
        'stage-settlement',
        `支座 ${formatScalar(support.id)} 给出了非零沉降；` +
          '沉降是"在某一阶段施加的强制位移"，必须阶段化才能算对，而 v1 不支持' +
          '支座变化 / 强制位移的阶段化（ADR-0022 §七）。' +
          '请把沉降置 0，或删除 documentStages 做一次性分析。',
        'error',
        support.id,
      )
    }
  }

  // ── Link：结点必须由第 1 阶段的活动构件提供 ─────────────────────
  // Link 不是构件、没有 activates 入口（ADR-0022 §五）；它的结点靠坐标与
  // 已有构件结点合并，因此必须能在第 1 阶段的几何里找到，否则阶段 1 子模型会
  // 出现一个"没有刚度、只连着 Link"的孤立结点，线性求解直接奇异。
  if (ctx.links.length > 0) {
    const stageOneNodeKeys = new Set<string>()
    for (const member of ctx.members) {
      if (!stageOneMembers.has(member.id)) continue
      const points: unknown = member.points
      if (Array.isArray(points)) {
        for (const point of points as readonly unknown[]) {
          if (isPoint3(point)) stageOneNodeKeys.add(nodeKey(point, NODE_SNAP_TOLERANCE))
        }
      }
      const corners: unknown = member.corners
      if (Array.isArray(corners)) {
        for (const point of corners as readonly unknown[]) {
          if (isPoint3(point)) stageOneNodeKeys.add(nodeKey(point, NODE_SNAP_TOLERANCE))
        }
      }
    }
    for (const link of ctx.links) {
      const positions: unknown = link.positions
      // 形状 / 刚度非法由 checkLinks 报，这里只做阶段可达性判断。
      if (!Array.isArray(positions) || positions.length !== 2) continue
      const [first, second] = positions as readonly unknown[]
      const pair = [first, second]
      if (
        pair.every(
          (point) =>
            isPoint3(point) && stageOneNodeKeys.has(nodeKey(point, NODE_SNAP_TOLERANCE)),
        )
      ) {
        continue
      }
      add(
        'stage-link-inactive',
        `Link ${formatScalar(link.id)} 的端点坐标不是由第 1 个施工阶段的活动构件提供的结点；` +
          'Link 没有 activates 入口，v1 要求它从第 1 阶段起生效（ADR-0022 §五），' +
          '否则第 1 阶段子模型会出现一个只有 Link、没有构件刚度的孤立结点，线性求解会奇异。' +
          '请让两个端点都落在第 1 阶段活动构件的端点上，或删除该 Link。',
        'error',
        link.id,
      )
    }
  }

  return stageIds
}

/**
 * 阶段 + `nonlinear-static` 的**支路校验**（T3）。
 *
 * 为什么单独一个函数而不是散在 `checkDocumentStages` 里：这些条件只在**非线性
 * 阶段**下成立——同一个文档把分析类型改成 `linear` 时，壳（第 1 阶段）/ Link /
 * 节点弹簧都是**合法**的（T2 的线性阶段化支持它们）。混进各阶段的主循环会让
 * "哪条规则属于哪条分析路径"看不出来。
 *
 * 能力边界来自内核实读（`femrs/crates/fem-core/src/staged.rs` §5「已知局限」）：
 *
 * | 对象 | 内核 | 结论 |
 * |---|---|---|
 * | 壳（`Shell4` / `Shell4Corotational`） | `NOT_IMPLEMENTED`（`u_act` 涉及翘曲法向） | 报错 |
 * | `Link` | `NOT_IMPLEMENTED` | 报错 |
 * | 节点弹簧支座 | `NOT_IMPLEMENTED`（`build_stage` 只调 `fix`） | 报错 |
 * | MPC / 刚性楼板 | `NOT_IMPLEMENTED` | 已有 `stage-with-rigid-diaphragm` |
 * | 非零沉降 / 支座移动 | `NOT_IMPLEMENTED` | 已有 `stage-settlement` |
 * | 拆除 / 钝化（活动集收缩） | `INVALID_MODEL` | **文档层表达不了**（构件只能激活一次，
 *   活动集只增不减），由派生 / 求解器的单调性检查兜底 |
 * | 阶段自重 | 需要单元密度（`beginStage(gravity)` → `self_weight`） | 见下 |
 *
 * **阶段自重不在这里拦**：`derived` 把 `gravity` + `gravityElements` 写在阶段增量
 * 工况上，适配层把它翻成内核的 `beginStage(gravity·g)`（语义 = 只作用于本阶段新增
 * 单元）。当前 femrs 产物在 wasm 边界上还没给阶段建模器传 `density`，因此那份自重
 * 会**算成 0**——这是内核构建产物的缺口（femrs 侧修复中），不是文档错误；等产物
 * 带上 `density` 参数后同一条链路直接生效。适配层对这个缺口的处理写在自己的
 * JSDoc 里（不在文档校验里报，避免"文档没问题却开不了分析"）。
 */
function checkStagedNonlinearSupport(args: {
  readonly add: AddIssue
  readonly members: readonly DocumentMember[]
  readonly supports: readonly Support[]
  readonly links: readonly DocumentLink[]
}): void {
  const { add } = args

  // ── 壳：非线性阶段不支持任何阶段的壳 ─────────────────────────────
  // 线性阶段允许"壳在第 1 阶段激活"（T2）；非线性阶段连这一档都不能放宽：
  // 内核给新壳片的安装构形（含法向翘曲）还没设计，`solve_staged_nonlinear`
  // 对壳直接 NOT_IMPLEMENTED。
  for (const member of args.members) {
    if (!isShellMemberKind(member.kind)) continue
    add(
      'stage-nonlinear-shell-unsupported',
      `构件 ${member.id}（${member.kind}）是板 / 墙（派生壳单元），但本次是` +
        `「施工阶段 + nonlinear-static」；**内核已支持非线性阶段，但不支持壳的阶段化**` +
        '（新壳片的无应力安装构形要连法向翘曲一起定，内核还没设计，' +
        '`solve_staged_nonlinear` 对壳直接 NOT_IMPLEMENTED）。' +
        '改法二选一：①把 analysisConfig.type 改回 linear（此时板 / 墙必须放在第 1 个阶段）；' +
        '②删除 documentStages，对整体模型做一次性非线性分析。壳的非线性阶段化需要等后续版本。',
      'error',
      member.id,
    )
  }

  // ── Link：非线性阶段不支持 ──────────────────────────────────────
  for (const link of args.links) {
    add(
      'stage-nonlinear-link-unsupported',
      `Link ${formatScalar(link.id)} 连接的是两个结点，但本次是「施工阶段 + nonlinear-static」；` +
        '**内核已支持非线性阶段，但不支持 Link 的阶段化**（Link 没有"出生构形"，' +
        '`solve_staged_nonlinear` 对它直接 NOT_IMPLEMENTED）。' +
        '改法二选一：①把 analysisConfig.type 改回 linear；' +
        '②删除 Link，用刚性梁 / 桁架单元显式建模。',
      'error',
      link.id,
    )
  }

  // ── 节点弹簧：非线性阶段不支持 ─────────────────────────────────
  for (const support of args.supports) {
    const springs = support.springs
    if (!Array.isArray(springs)) continue
    if (!springs.some((stiffness) => typeof stiffness === 'number' && stiffness !== 0)) continue
    add(
      'stage-nonlinear-spring-unsupported',
      `支座 ${formatScalar(support.id)} 带节点弹簧刚度 ${describeValue(springs)}，但本次是` +
        '「施工阶段 + nonlinear-static」；**内核已支持非线性阶段，但不支持节点弹簧的阶段化**' +
        '（`solve_staged_nonlinear` 的阶段装配只接受零位移约束，弹簧直接 NOT_IMPLEMENTED）。' +
        '改法：把分析类型改回 linear（线性阶段化支持弹簧），' +
        '或把弹簧支座换成显式的 Link / 杆单元后重试。',
      'error',
      support.id,
    )
  }
}

/**
 * 文档层的时间序列荷载校验。
 *
 * 返回**有效的条目数**，供"patterns 为空是否合法"与"至少一条工况带时程荷载"判定。
 * 与 IR 校验同口径（`validate.ts` 的 `checkTimeSeriesEntry`），但文案面向文档作者：
 * 这里查不出"结点是否存在"——文档层没有结点实体，结点号由派生合并几何得到，
 * 存在性由派生（`deriveLoadCases`）在落到 IR 时再校验。
 *
 * 任何坏条目都只报问题并继续，不抛异常（本文件的整体承诺）。
 */
function checkDocumentTimeSeries(
  loadCase: DocumentLoadCase,
  caseLabel: string,
  add: AddIssue,
): number {
  const raw: unknown = loadCase.timeSeries
  if (raw === undefined) return 0
  if (!Array.isArray(raw)) {
    add(
      'document-malformed',
      `${caseLabel} 的 timeSeries 必须是数组（实际 ${describeValue(raw)}）：` +
        '每一项是 { node, dof, kind: "const" | "linear" | "trig", a, b?, c? }；已跳过时程荷载检查。',
      'error',
      loadCase.id,
    )
    return 0
  }
  raw.forEach((entry, index) => {
    checkDocumentTimeSeriesEntry(entry, index, caseLabel, loadCase.id, add)
  })
  return raw.length
}

/** 单条时间序列荷载的字段校验；`entry` 来自外部 JSON，必须按 unknown 处理。 */
function checkDocumentTimeSeriesEntry(
  entry: unknown,
  index: number,
  caseLabel: string,
  caseId: number,
  add: AddIssue,
): void {
  const label = `${caseLabel} 的 timeSeries 第 ${index} 项`
  if (!isRecord(entry)) {
    add(
      'document-malformed',
      `${label} 必须是对象（实际 ${describeValue(entry)}）：` +
        '每项应为 { node, dof, kind, a, b?, c? }。',
      'error',
      caseId,
    )
    return
  }
  const node = entry['node']
  if (typeof node !== 'number' || !Number.isInteger(node) || node <= 0) {
    add(
      'timeseries-node-invalid',
      `${label} 的 node=${describeValue(node)} 非法：必须是正整数（派生后分析模型的结点编号，从 1 开始）。`,
      'error',
      caseId,
    )
  }
  const dof = entry['dof']
  if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0 || dof > 5) {
    add(
      'timeseries-dof-invalid',
      `${label} 的 dof=${describeValue(dof)} 非法：必须是 0…5 的整数（uX/uY/uZ/θX/θY/θZ）。` +
        '超过模型每结点自由度数时，派生会再显式失败一次。',
      'error',
      caseId,
    )
  }
  const kind = entry['kind']
  if (!isTimeSeriesKind(kind)) {
    add(
      'timeseries-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 非法：可用值 const（常量）、` +
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）。',
      'error',
      caseId,
    )
  }
  const a = entry['a']
  if (!isFiniteNumber(a)) {
    add(
      'timeseries-a-invalid',
      `${label} 的 a=${describeValue(a)} 必须是有限数（N 或 N·m，随自由度）：` +
        '它是常量值 / 线性初值 / 简谐幅值；NaN / Infinity 会让整条位移历史变成 NaN。',
      'error',
      caseId,
    )
  }
  const b = entry['b']
  if (kind === 'trig') {
    if (!isFiniteNumber(b) || b <= 0) {
      add(
        'timeseries-period-invalid',
        `${label} 是 trig（简谐）荷载，但周期 b=${describeValue(b)} 不是正数：` +
          '简谐时程 a·sin(2πt/b + c) 的周期必须 > 0（单位 s），否则没有定义的时程。',
        'error',
        caseId,
      )
    }
  } else if (b !== undefined && !isFiniteNumber(b)) {
    add(
      'timeseries-slope-invalid',
      `${label} 是 linear（线性）荷载，但斜率 b=${describeValue(b)} 不是有限数；缺省为 0。`,
      'error',
      caseId,
    )
  }
  const c = entry['c']
  if (c !== undefined && !isFiniteNumber(c)) {
    add(
      'timeseries-phase-invalid',
      `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      'error',
      caseId,
    )
  }
}

/** 工况是否声明了**非空**时间序列荷载（空数组不算"带时程荷载"）。 */
function hasTimeSeriesLoads(loadCase: DocumentLoadCase): boolean {
  const raw: unknown = loadCase.timeSeries
  return Array.isArray(raw) && raw.length > 0
}

/** 6 个有限分量的向量（弹簧刚度 / 沉降共用）。 */
function isSpringVector(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => isFiniteNumber(component))
  )
}
