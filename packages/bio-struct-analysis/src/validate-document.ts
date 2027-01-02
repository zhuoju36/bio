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

import { validateValue } from '@building-in-one/bio-core'
import type { ValueSpec } from '@building-in-one/bio-core'

import { CASE_TYPE_LABELS } from './case-graph.ts'
// 工况类型 → 求解能力类型（`solution: 'p-delta'` 与共旋路径的区分只此一份）。
// 构件级能力边界（端部释放 / beta / offsets）必须按**实际求解路径**判，
// 不能笼统地按"工况 type 是 nonlinear-static"一刀切。
import { caseAnalysisType } from './model.ts'
import {
  documentResponseSpectrumCaseDirections,
  responseSpectrumRuleIssues,
} from './combination-response-spectrum-rule.ts'
import type { AnalysisCase } from './model.ts'

import {
  SURFACE_LOAD_TRANSFER_METHODS,
  CASE_TYPES,
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  isCombinationCategory,
  isCombinationResponseSpectrumRule,
  CONVENTIONS,
  DEFAULT_SURFACE_BEHAVIOR,
  DISPLACEMENT_COMPONENT_KEYS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  GROUND_MOTION_DOFS,
  isMemberJointCountValid,
  isMemberKindV7,
  LINK_DOFS,
  LINK_PROPERTY_TYPES,
  MEMBER_KINDS_V7,
  memberJointCountsOf,
  SECTION_PART_SHAPES,
  SECTION_ROLES,
  STRUCT_MATERIAL_KINDS,
  NONLINEAR_SOLUTIONS,
  NONLINEARITY_MODES,
  isNonlinearityMode,
  LOAD_CASE_KINDS,
  LOAD_DIRECTIONS,
  MATERIAL_KINDS,
  MAX_MODAL_COUNT,
  MAX_MODAL_ITER,
  MAX_MODAL_SUBSPACE_EXTRA,
  MAX_TIME_SERIES_POINTS,
  MEMBER_ENDS,
  MEMBER_KINDS,
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  NODE_SNAP_TOLERANCE,
  NOT_IMPLEMENTED_PATTERN_KINDS,
  SHELL_THICKNESS_PARAM,
  SURFACE_BEHAVIORS,
  LOCAL_AXES_TOLERANCE,
  SUPPORT_PRESETS,
  supportPresetFixed,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_KINDS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_STATION_MAX,
  TAPER_TOTAL_SEGMENTS_MAX,
  RIGID_LINK_DOFS_ALL,
  SOLID_VERTEX_COUNTS,
  defaultRigidLinkDofs,
  isGroundMotionDof,
  isCaseType,
  isCableKind,
  isFrameKind,
  groupMembershipOf,
  isGroupColor,
  isGroupMembership,
  isNotImplementedCaseType,
  isSolidKind,
  isSurfaceBehavior,
  isSurfaceKind,
  isLocalAxesShape,
  isTimeSeriesKind,
  memberAnchorKindAt,
  memberAnchorPoints,
  nodeKey,
  rigidLinkDofList,
  solidElementTypeForVertexCount,
  solidSignedVolume,
  solidVolumeIssue,
  localAxesResiduals,
  sectionCategoryOfMemberKind,
  surfaceBehaviorOf,
  surfaceCornerCount,
} from './document.ts'
import type {
  CaseType,
  DefinitionOrigin,
  DocumentLink,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  DocumentRigidLink,
  FacePressureLoad,
  Group,
  Load,
  LoadPattern,
  MaterialDef,
  MassSourceDef,
  ResponseSpectrumDef,
  MemberEnd,
  NotImplementedPatternKind,
  Point3,
  ProjectDocument,
  FrameSectionDef,
  SurfaceSectionDef,
  StrainLoad,
  SurfaceStrainLoad,
  Support,
  TemperatureLoad,
  DisplacementLoad,
  DocumentMemberV8,
  DocumentRigidLinkV7,
  FrameSection,
  CableSection,
  GroupV7,
  Joint,
  JointSupport,
  LinkPropertyDef,
  LoadPatternV7,
  LocalAxes,
  ProjectDocumentV8,
  SectionPart,
  StructAxis,
  StructMaterial,
  SolidSection,
  SurfaceSection,
  TimeFunction,
} from './document.ts'
// 轴线的 id / 曲线判据必须与 store 写入口**同一份实现**：两处各写一遍会漂移成
// "打开说合法、编辑又说坏"，而轴线错误码是 ADR-0070 的稳定契约。
import { validateAxes } from './axis.ts'
// 面压力的"面编号合法范围"必须与**派生 / IR 校验 / 适配层**同一份实现：
// 三处各写一份 `count === 8 ? 6 : 4` 迟早漂移成"文档接受面 5、内核报越界"。
import { solidFaceCountOf } from './element-types.ts'
// 时程函数的波形规则必须与编辑端点 / 派生层**同一份实现**：三处各写一遍必然
// 漂移成"界面能存、校验说坏、派生又按另一套算"。
import { inspectTimeFunctionWaveform } from './time-functions.ts'
// 质量源的单条定义校验必须与 store 写入口**同一份实现**：两处各写一遍必然
// 漂移成"界面能存、打开文档才报坏"。
import { massSourceDefinitionIssues } from './mass-sources.ts'
import { jointMassIssues } from './joint-mass.ts'
// 命名反应谱的单条定义校验 / 引用解析必须与派生层、编辑端点**同一份实现**：
// 三处各写一遍必然漂移成"界面能存、打开说坏、派生按另一套算"。
import { responseSpectrumDefinitionIssues } from './response-spectra.ts'
// 端部释放的写法/机构规则必须与 IR 校验、派生**同一份实现**：
// 三处各写一遍必然漂移成"文档说合法、IR 说机构"。
import { parseReleaseEnd, releaseMechanismIssues } from './releases.ts'
import {
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  describeSurfacePlanarity,
  inspectSurface,
  surfacePlanarity,
  surfacePlanarityExceedsModelingTolerance,
  surfacePlanarityExceedsSolverTolerance,
} from './surface-quality.ts'
import type { ReleaseDof } from './model.ts'
// 库来源去重与导入去重必须是**同一份判定**：两处各写一份，迟早会漂移成
// "校验器说没改、导入却认为改过"，于是文档里多出一条看不出原因的重复定义。
// 这两个函数住在 `libraries.ts`（库契约），这里直接复用。
import { sameLegacyMaterialPhysics, sameLegacySectionDefinition } from './libraries.ts'
// 形状参数表、主轴转角区间与"能不能算"的判定必须与派生层**同一份实现**：
// 校验器说"参数齐全"、派生却算不出来（或反过来），用户会看到自相矛盾的报告。
import {
  PRINCIPAL_ANGLE_RANGE,
  SINGLE_MATERIAL_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
  isValidPrincipalAngle,
} from './section-shapes.ts'
import type { SectionParamSpec } from './section-shapes.ts'
import { StructSpecializationRegistry } from './specialization.ts'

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
const SECTION_PROPERTY_REQUIRED = ['A', 'Iv', 'Iw', 'J'] as const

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
  readonly entries: string[]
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
 * `spec.directions[].spectrum` 的合法性（与顶层 `spec.spectrum` 同一套口径）。
 *
 * 为什么方向谱要单独校验：`directions[].spectrum` 曾是校验盲区——文档校验
 * 只查 `dir` / `factor`，省略或写错谱都能 0 error 通过，真正求解前才在 IR
 * 校验报 `undefined`（见 B-04）。这里把两种已存在的文档写法都接住：
 *  - IR 形状 `{ points, kind: 'acceleration' | 'displacement', interpolation? }`
 *    （`SpectrumDirectionInput` 的类型定义，新文档推荐）；
 *  - legacy 文档内联谱 `{ kind: 'inline', valueKind, points, interpolation? }`
 *    （与顶层 `spec.spectrum` 同形；派生转 IR 时由 `model.ts` 规范化）。
 *
 * `reference` 指向具名谱函数（谱函数注册表尚未落地）：方向谱在派生层没有
 * 解析入口，这里直接报 error，避免"校验通过、求解才发现解析不了"。
 */
function checkDirectionSpectrum(
  raw: unknown,
  path: string,
  subject: string,
  add: AddIssue,
): void {
  if (!isRecord(raw)) {
    add(
      'case-spectrum-invalid',
      `${path} 必须是对象：{ points, kind: 'acceleration'|'displacement', interpolation? }，` +
        `或 legacy 内联谱 { kind: 'inline', valueKind, points }（实际 ${describeValue(raw)}）。`,
      'error',
      subject,
    )
    return
  }
  const kind = raw['kind']
  if (kind === 'acceleration' || kind === 'displacement') {
    checkDocumentSpectrumSpec(raw, path, add)
    return
  }
  if (kind === 'inline') {
    const valueKind: unknown = raw['valueKind']
    if (valueKind !== 'acceleration' && valueKind !== 'displacement') {
      add(
        'case-spectrum-invalid',
        `${path}.valueKind=${describeValue(valueKind)} 非法：只接受 'acceleration'（伪加速度谱，m/s²）` +
          "或 'displacement'（位移谱，m）。量纲判断错会让响应差一个 ω² 因子。",
        'error',
        subject,
      )
      return
    }
    checkDocumentSpectrumSpec(
      { points: raw['points'], kind: valueKind, interpolation: raw['interpolation'] },
      path,
      add,
    )
    return
  }
  if (kind === 'reference') {
    const name: unknown = raw['name']
    if (typeof name !== 'string' || name.trim().length === 0) {
      add(
        'case-spectrum-invalid',
        `${path}.name 必须是非空谱函数名（谱函数注册表按它解析）。`,
        'error',
        subject,
      )
      return
    }
    add(
      'case-spectrum-direction-reference-unsupported',
      `${path} 引用具名谱函数 ${JSON.stringify(name)}，但谱函数注册表尚未落地，` +
        '方向谱在求解前无法解析。请把该方向写成内联点列 ' +
        "{ points, kind: 'acceleration' | 'displacement', interpolation? }，" +
        '或删除该方向的 spectrum，让它继承顶层 spec.spectrumId 的命名谱' +
        '（legacy v6 文档可继承顶层 inline spec.spectrum）。',
      'error',
      subject,
    )
    return
  }
  add(
    'case-spectrum-invalid',
    `${path}.kind=${describeValue(kind)} 非法：只接受 'acceleration' / 'displacement'` +
      "（IR 谱形状）或 legacy 'inline' 内联谱。",
    'error',
    subject,
  )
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
  // 体块的 points 可以省略：锚点回退到 vertices[0] / vertices[last]（ADR-0030 D2）。
  // 与派生层共用 `memberAnchorPoints`，避免"校验按 points、派生按 vertices"分裂。
  const points = memberAnchorPoints(member)
  if (points === undefined) return undefined
  const point = end === 'i' ? points[0] : points[points.length - 1]
  return isPoint3(point) ? point : undefined
}

/**
 * 面角点的运行时守卫：**3 或 4** 个合法三维点。
 *
 * 三角面（3 点）是 P6.2 新增的合法形状（ADR-0038）；5 个及以上既不是三角面
 * 也不是四角面，必须让校验器报 `member-corners-missing`——按"最近的形状"
 * 硬塞会改变面积与刚度。
 */
function isSurfaceCorners(
  value: unknown,
): value is readonly [Point3, Point3, Point3] | readonly [Point3, Point3, Point3, Point3] {
  return (
    Array.isArray(value) &&
    (value.length === 3 || value.length === 4) &&
    value.every((point) => isPoint3(point))
  )
}

/**
 * 体块顶点的逐项检查（ADR-0030 D2）。
 *
 * 五条判据对应五种真实错误：
 *  - 缺 / 不是数组 → `member-vertices-required`：体块的几何来源是 vertices，
 *    没有它派生不出单元；`points` 只是可省略的锚点，不能当几何用。
 *  - 点数不是 4 / 8 → `member-vertices-count-invalid`：4 → tet4、8 → hex8；
 *    楔形 6 / 二次单元 10 都不在 P5.1，不能按"最近的点数"猜。
 *  - 某点不是 3 个有限数 → `member-vertices-invalid`：NaN 会污染刚度矩阵。
 *  - 两点在结点容差内重合 → `member-vertices-duplicate`：派生会合并成同一结点。
 *  - 体积为零或负 → `member-vertices-degenerate`：零 = 共面 / 共线；负 = 顺序反了
 *    （右手法则），必须点名正确顺序。
 *
 * 另外核对显式 `points` 与首末顶点一致：体块的端点锚点（支座 / 结点荷载）
 * 必须落在真实单元结点上，两份几何各说各话时锚点会落空。
 */
function checkMemberVertices(
  member: DocumentMember,
  add: (
    code: string,
    message: string,
    severity: 'error' | 'warning',
    subject?: string | number,
  ) => void,
): void {
  const raw: unknown = member.vertices
  if (raw === undefined) {
    add(
      'member-vertices-required',
      `构件 ${formatScalar(member.id)}（solid）缺少 vertices（体块顶点，米）：` +
        'solid 必须给出 **4 个**顶点（四面体 tet4）或 **8 个**顶点（六面体 hex8），顺序即内核结点顺序。' +
        'points 只有两个锚点、推不出体积几何（那是面的口径）。' +
        '请补上 vertices，或把该构件改回 frame / surface。',
      'error',
      member.id,
    )
    return
  }
  if (!Array.isArray(raw)) {
    add(
      'member-vertices-count-invalid',
      `构件 ${formatScalar(member.id)}（solid）的 vertices 必须是数组（实际 ${describeValue(raw)}）：` +
        '4 个顶点 → tet4，8 个顶点 → hex8，每个顶点是 3 个有限数值（米）。',
      'error',
      member.id,
    )
    return
  }
  const count = raw.length
  if (!(SOLID_VERTEX_COUNTS as readonly number[]).includes(count)) {
    add(
      'member-vertices-count-invalid',
      `构件 ${formatScalar(member.id)}（solid）的顶点个数是 ${formatScalar(count)}，` +
        `但实体单元只接受 ${SOLID_VERTEX_COUNTS.join(' 或 ')} 个：4 个 → tet4（四面体），8 个 → hex8（六面体）。` +
        '楔形（6 结点）与二次单元（hex20 / tet10）不在 P5.1，不要按最近的点数硬塞；' +
        '请补齐 / 删减顶点，或改用能表达该几何的单元。',
      'error',
      member.id,
    )
    return
  }
  const badIndex = raw.findIndex((point) => !isPoint3(point))
  if (badIndex >= 0) {
    add(
      'member-vertices-invalid',
      `构件 ${formatScalar(member.id)}（solid）的第 ${formatScalar(badIndex + 1)} 个顶点必须是 3 个有限数值（米），` +
        `实际 ${describeValue(raw[badIndex])}；缺分量 / NaN / Infinity 会让刚度矩阵变成 NaN。`,
      'error',
      member.id,
    )
    return
  }
  const vertices = raw as readonly Point3[]

  let duplicate: readonly [number, number] | undefined
  for (let i = 0; i < vertices.length && duplicate === undefined; i += 1) {
    for (let j = i + 1; j < vertices.length; j += 1) {
      const a = vertices[i]
      const b = vertices[j]
      if (a !== undefined && b !== undefined && nodeKey(a) === nodeKey(b)) {
        duplicate = [i, j]
        break
      }
    }
  }
  if (duplicate !== undefined) {
    const [i, j] = duplicate
    add(
      'member-vertices-duplicate',
      `构件 ${formatScalar(member.id)}（solid）的第 ${formatScalar(i + 1)} 个与第 ${formatScalar(j + 1)} 个顶点` +
        `在结点合并容差（${NODE_SNAP_TOLERANCE} m）内重合；派生会把它们合并成同一结点，单元退化（零体积）。` +
        '请检查顶点坐标与顺序——同一个结点不能在单元里出现两次。',
      'error',
      member.id,
    )
    return
  }

  const volumeIssue = solidVolumeIssue(vertices)
  if (volumeIssue !== undefined) {
    const ordered =
      count === 8
        ? 'hex8 的顺序：底面 1-2-3-4 自外法向看逆时针，顶面 5-6-7-8 与底面同名结点沿厚度方向一一对应'
        : 'tet4 的顺序：基面 1-2-3 自顶点 4 看逆时针（基面外法向背离顶点 4），顶点 4 与基面构成右手四面体'
    const volume = solidSignedVolume(vertices)
    add(
      'member-vertices-degenerate',
      `构件 ${formatScalar(member.id)}（solid，${formatScalar(count)} 点）的顶点几何退化：` +
        (volumeIssue === 'inverted'
          ? `有符号体积为负（${formatScalar(volume ?? Number.NaN)} m³）——结点顺序反了（左手系）。`
          : `有符号体积为零或近零（${formatScalar(volume ?? Number.NaN)} m³）——四点共面 / 八点共线或重合。`) +
        'femrs 对 Jacobian 取绝对值、不会报错，但结果不可解释。' +
        `请按右手法则重排：${ordered}。`,
      'error',
      member.id,
    )
    return
  }

  // 显式 points 与首末顶点一致（缺省时锚点由 vertices 推出，不必检查）。
  if (member.points !== undefined && Array.isArray(member.points)) {
    if (member.points.length !== 2) {
      add(
        'member-points-invalid',
        `构件 ${formatScalar(member.id)}（solid）显式给出 points 时必须是**恰好 2 个**锚点` +
          `（i = vertices[0]、j = vertices[last]），实际 ${formatScalar(member.points.length)} 个；` +
          '体块的几何来源是 vertices，points 只是支座 / 结点荷载的锚点。' +
          '请删到 2 个，或省略 points（锚点会自动取首末顶点）。',
        'error',
        member.id,
      )
    } else {
      const first = member.points[0]
      const last = member.points[1]
      const anchorFirst = vertices[0]
      const anchorLast = vertices[vertices.length - 1]
      if (
        isPoint3(first) &&
        isPoint3(last) &&
        anchorFirst !== undefined &&
        anchorLast !== undefined &&
        (nodeKey(first) !== nodeKey(anchorFirst) || nodeKey(last) !== nodeKey(anchorLast))
      ) {
        add(
          'member-points-vertices-mismatch',
          `构件 ${formatScalar(member.id)}（solid）的 points 与 vertices 不一致：` +
            `points 首点 ${formatPoint(first)} 应等于 vertices[0] ${formatPoint(anchorFirst)}，` +
            `points 末点 ${formatPoint(last)} 应等于 vertices[${formatScalar(vertices.length - 1)}] ` +
            `${formatPoint(anchorLast)}（结点容差 ${NODE_SNAP_TOLERANCE} m）。` +
            '体块单元结点来自 vertices，而支座 / 结点荷载按 points 找结点；' +
            '两份几何各说各话时锚点会落空。请把 points 改成首末顶点，或直接省略 points。',
          'error',
          member.id,
        )
      }
    }
  }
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
function hasAnyComponent(components: Readonly<Record<string, unknown>>): boolean {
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
  section: FrameSectionDef,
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
          '分区来自外部文档，不能假设它一定符合 FrameSectionDef.parts 的类型。',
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
interface LoadMaterialInfo {
  readonly id: string | number
  readonly name: unknown
  readonly alphaT?: number
  readonly density?: number
}

interface ContentLoadContext {
  readonly memberIds: ReadonlySet<number>
  readonly memberById: ReadonlyMap<number, DocumentMember>
  readonly skipNonPositiveMemberMissing?: boolean
  readonly resolveThermalMaterials: (memberId: number) => readonly LoadMaterialInfo[]
  readonly solidVertexCountOf: (member: DocumentMember) => number | undefined
  readonly resolveNodalAnchor?: (
    load: Record<string, unknown>,
    owner: string,
    subject: number,
    add: AddIssue,
  ) =>
    | {
        readonly point: Point3
        readonly entryLabel: string
        readonly axes?: LocalAxes
      }
    | undefined
  readonly resolveDisplacementLabel?: (
    load: Record<string, unknown>,
    owner: string,
    subject: number,
    add: AddIssue,
  ) => string
}

function rotateComponentsToGlobal(
  components: Record<string, unknown>,
  axes: LocalAxes,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...components }
  const rotateTriple = (keys: readonly [string, string, string]): void => {
    const present = keys.map((key) => components[key]).filter((value) => value !== undefined)
    if (present.length === 0 || !present.every(isFiniteNumber)) return
    const values = keys.map((key) => {
      const value = components[key]
      return isFiniteNumber(value) ? value : 0
    }) as [number, number, number]
    const [cx, cy, cz] = values
    const global: readonly [number, number, number] = [
      cx * axes.x[0] + cy * axes.y[0] + cz * axes.z[0],
      cx * axes.x[1] + cy * axes.y[1] + cz * axes.z[1],
      cx * axes.x[2] + cy * axes.y[2] + cz * axes.z[2],
    ]
    for (const [index, key] of keys.entries()) next[key] = global[index]
  }
  rotateTriple(['fx', 'fy', 'fz'])
  rotateTriple(['mx', 'my', 'mz'])
  return next
}

const SURFACE_LOAD_TARGETS = ['shell', 'frames', 'joints'] as const
const SURFACE_LOAD_DISTRIBUTIONS = ['one-way', 'two-way', 'auto'] as const

/**
 * 面荷载的导荷目标 / 分布（ADR-0077）。
 *
 * 这里只校验**字段本身**可解释；某个面的 geometry / 支撑 / 分析类型是否允许
 * 该目标由派生层按实际模型判断。`target='shell'` + `behavior='none'` 是明显
 * 自相矛盾，在文档层就报，避免到求解前才失败。
 */
function checkSurfaceTransfer(
  load: Record<string, unknown>,
  owner: string,
  memberById: ReadonlyMap<number, DocumentMember>,
  subject: number,
  add: AddIssue,
): void {
  const rawTransfer: unknown = load['transfer']
  if (rawTransfer === undefined) return
  const fail = (message: string): void => {
    add('surface-load-transfer-invalid', `${owner} 的 ${message}`, 'error', subject)
  }
  if (!isRecord(rawTransfer)) {
    fail(
      `面荷载 transfer=${describeValue(rawTransfer)} 不是对象；应为 ` +
        `{ target: '${SURFACE_LOAD_TARGETS.join("' | '")}', distribution?: '${SURFACE_LOAD_DISTRIBUTIONS.join("' | '")}' }。`,
    )
    return
  }
  const target: unknown = rawTransfer['target']
  if (typeof target !== 'string' || !(SURFACE_LOAD_TARGETS as readonly string[]).includes(target)) {
    fail(
      `面荷载 transfer.target=${describeValue(target)} 无效；可用值：${SURFACE_LOAD_TARGETS.join(' / ')}。`,
    )
    return
  }
  const rawMethod: unknown = rawTransfer['method']
  if (rawMethod !== undefined) {
    if (typeof rawMethod !== 'string' || !(SURFACE_LOAD_TRANSFER_METHODS as readonly string[]).includes(rawMethod)) {
      fail(
        `面荷载 transfer.method=${describeValue(rawMethod)} 无效；` +
          `可用值：${SURFACE_LOAD_TRANSFER_METHODS.join(' / ')}。`,
      )
      return
    }
    if (rawMethod === 'u2f' && target === 'shell') {
      fail(
        `面荷载 transfer.method='u2f' 与 target='shell' 冲突：` +
          "U2F 是节点等效导荷（面压力折算到结构节点），请把 target 设为 'frames' 或改用普通到壳荷载。",
      )
      return
    }
  }
  const rawDistribution: unknown = rawTransfer['distribution']
  if (rawDistribution !== undefined) {
    if (
      typeof rawDistribution !== 'string' ||
      !(SURFACE_LOAD_DISTRIBUTIONS as readonly string[]).includes(rawDistribution)
    ) {
      fail(
        `面荷载 transfer.distribution=${describeValue(rawDistribution)} 无效；` +
          `可用值：${SURFACE_LOAD_DISTRIBUTIONS.join(' / ')}。`,
      )
    } else if (target !== 'frames') {
      fail(
        `面荷载 transfer.target='${target}' 不接受 distribution='${rawDistribution}'：` +
          "只有到框架的导荷才分单向 / 双向；到壳或到角点节点直接施加，不按板带分配。",
      )
    }
  }
  const memberId = load['member']
  if (
    target === 'shell' &&
    typeof memberId === 'number' &&
    memberById.get(memberId)?.kind === 'surface'
  ) {
    const member = memberById.get(memberId)
    const surface = member?.surface
    if (isRecord(surface) && surface['behavior'] === 'none') {
      fail(
        `面荷载 transfer.target='shell' 作用在只导荷虚面 ${String(memberId)}（surface.behavior='none'）上：` +
          '该面没有壳 / 板 / 膜单元，荷载无处施加。请把目标改成 frames / joints，或先把面改成参与刚度的行为。',
      )
    }
  }
}

function checkLoads(
  owner: string,
  loads: readonly Load[],
  context: ContentLoadContext,
  subject: number,
  add: AddIssue,
): void {
  const { memberIds, memberById } = context
  const nodalGroups = new Map<string, NodalLoadGroup>()
  /** 本样式里是否出现温度 / 应变 / 外力荷载（用于"混用"warning）。 */
  let hasTemperature = false
  let hasStrain = false
  let hasExternal = false
  for (const [loadIndex, load] of loads.entries()) {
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
    // `ignored` 只允许出现在温度 / 应变荷载上；它是**显式**的"不参与计算"，
    // 不是把错误自动降级。字段本身仍要可读、数值仍要合法；被忽略的仅是
    // "目标单元 / 分析类型能不能承受这条荷载"的能力判定。警告让用户始终
    // 知道有一条荷载没有进入结果；设计验算不再因该 warning 被禁用。
    const rawIgnored: unknown = rawLoad['ignored']
    if (rawIgnored !== undefined && typeof rawIgnored !== 'boolean') {
      add(
        'load-ignored-invalid',
        `${owner} 第 ${loadIndex + 1} 条荷载的 ignored=${describeValue(rawIgnored)} 必须是布尔值；` +
          '`true` 表示显式忽略，缺省 / `false` 表示正常参与计算。',
        'error',
        subject,
      )
    }
    const ignored = rawIgnored === true
    if (ignored && load.kind !== 'temperature' && load.kind !== 'strain') {
      add(
        'load-ignored-unsupported',
        `${owner} 第 ${loadIndex + 1} 条 ${describeValue(load.kind)} 荷载设置了 ignored=true；` +
          '目前只有温度荷载与应变荷载支持显式忽略。其它荷载请直接删除 / 修改目标，' +
          '不要让它们留在文档里。',
        'error',
        subject,
      )
    }
    if (ignored && (load.kind === 'temperature' || load.kind === 'strain')) {
      add(
        load.kind === 'temperature' ? 'temperature-load-ignored' : 'strain-load-ignored',
        `${owner} 第 ${loadIndex + 1} 条${load.kind === 'temperature' ? '温度' : '应变'}荷载` +
          `（构件 ${formatScalar(load.member)}）设置了 ignored=true：` +
          '该条荷载不参与任何工况，派生会跳过它；它仍保存在文档中，' +
          '取消忽略后重新参与计算。设计验算不再因本条被禁用；结果会少算这条荷载，请确认是否接受。',
        'warning',
        subject,
      )
    }
    // 只有点 / 线 / 面荷载有方向字段。温度 / 应变 / 强制位移 / 面压力的方向
    // 由各自语义决定（温差正负、初应变、面编号），文档里出现 direction 时
    // 它不会生效——静默忽略会让用户以为"选了重力方向"，必须点名。
    const strayDirection: unknown = rawLoad['direction']
    if (
      strayDirection !== undefined &&
      load.kind !== 'nodal' &&
      load.kind !== 'line' &&
      load.kind !== 'surface'
    ) {
      add(
        'load-direction-kind-unsupported',
        `${owner} 的 ${describeValue(load.kind)} 荷载给了 direction=${describeValue(strayDirection)}：` +
          '方向字段只适用于结点 / 线 / 面荷载（gravity 也只对这三种有意义）；' +
          '温度 / 应变 / 强制位移 / 面压力的方向由各自语义决定，不读 direction。请删除该字段。',
        'error',
        subject,
      )
    }
    if (load.kind === 'temperature') {
      // ignored 的荷载不参与计算，也不应触发"温度 + 外力混用"这类基于
      // 实际参与荷载的提示；字段本身仍按正常规则校验。
      if (!ignored) hasTemperature = true
      checkTemperatureLoad(
        load,
        owner,
        memberIds,
        memberById,
        context.resolveThermalMaterials,
        subject,
        add,
        context.skipNonPositiveMemberMissing,
      )
      continue
    }
    if (load.kind === 'strain') {
      if (!ignored) hasStrain = true
      checkStrainLoad(
        load,
        owner,
        memberIds,
        memberById,
        subject,
        add,
        context.skipNonPositiveMemberMissing,
        ignored,
      )
      continue
    }
    if (load.kind === 'displacement') {
      checkDisplacementLoad(load, owner, context, subject, add)
      continue
    }
    if (load.kind === 'line' || load.kind === 'surface') {
      hasExternal = true
      const checkMissingMember =
        !context.skipNonPositiveMemberMissing ||
        (typeof load.member === 'number' && Number.isInteger(load.member) && load.member > 0)
      if (checkMissingMember && !memberIds.has(load.member)) {
        add(
          'load-member-missing',
          `${owner} 的荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
            '请修正引用，否则这组荷载会被静默丢掉。',
          'error',
          subject,
        )
      }
      const rawDirection: string = load.direction
      if (
        rawDirection === 'local-x' ||
        rawDirection === 'local-y' ||
        rawDirection === 'local-z'
      ) {
        add(
          'load-direction-unknown',
          `${owner} 的荷载使用了已废弃的局部方向 ${describeValue(load.direction)}（bio/v1）；` +
            `bio/v2（SAP2000 局部轴）已统一改为 ${LOAD_DIRECTIONS.slice(0, 3).join(' / ')}，不再兼容旧字面量。` +
            `可用值：${LOAD_DIRECTIONS.join(' / ')}。`,
          'error',
          subject,
        )
      } else if (!includesValue(LOAD_DIRECTIONS, load.direction)) {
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
      // 只对线荷载读 q2（面荷载是均布压力，没有两端集度）。缺省 = 均布，
      // 所以只有显式给出时才校验——旧文档因此逐位不变。
      if (load.kind === 'line') {
        const q2: unknown = load.q2
        if (q2 !== undefined && !isFiniteNumber(q2)) {
          add(
            'load-magnitude-invalid',
            `${owner} 的线荷载 j 端集度 q2=${describeValue(q2)} 必须是有限数值；` +
              'NaN / Infinity 会一路流进求解。缺省 q2 表示均布，请省略该字段或给出有限值。',
            'error',
            subject,
          )
        }
      }
      if (load.kind === 'surface') {
        checkSurfaceTransfer(
          rawLoad as unknown as Record<string, unknown>,
          owner,
          memberById,
          subject,
          add,
        )
      }
      continue
    }
    if (load.kind === 'face-pressure') {
      hasExternal = true
      checkFacePressureLoad(
        load,
        owner,
        memberIds,
        memberById,
        context.solidVertexCountOf,
        subject,
        add,
        context.skipNonPositiveMemberMissing,
      )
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

    const nodalAnchorDesc =
      context.resolveNodalAnchor === undefined
        ? `在构件 ${formatScalar(load.member)} 的 ${formatScalar(load.end)} 端`
        : `在结点 ${formatScalar(rawLoad['joint'])}`

    // 结点荷载有两种形式：分量（components）与重力方向（direction: 'gravity'
    // + q）。先判形式，再统一折成六个分量供下游的"全零 / 冲突"检查用。
    const rawDirection: unknown = load.direction
    const rawMagnitude: unknown = load.q
    let components: Record<string, unknown>
    if (rawDirection !== undefined) {
      if (rawDirection !== 'gravity') {
        add(
          'nodal-load-direction-unsupported',
          `${owner} 的结点荷载方向 ${describeValue(rawDirection)} 不被支持；` +
            '结点荷载的方向只有 gravity（力向量 = q × (0,0,-1)）。' +
            '要显式指定三个分量请改用 components（fx / fy / fz / mx / my / mz）。',
          'error',
          subject,
        )
        continue
      }
      if (load.components !== undefined) {
        add(
          'nodal-load-form-conflict',
          `${owner} 的结点荷载同时给了 components 与 direction: gravity：` +
            '两种形式互斥（一个写三分量、一个由重力方向派生），同时存在时无法判定以哪个为准。' +
            '请只保留一种。',
          'error',
          subject,
        )
        continue
      }
      if (!isFiniteNumber(rawMagnitude)) {
        add(
          'nodal-load-magnitude-invalid',
          `${owner} 的重力结点荷载 q=${describeValue(rawMagnitude)} 必须是有限数值（N）；` +
            'NaN / Infinity 会污染整个工况的结果。',
          'error',
          subject,
        )
        continue
      }
      if (rawMagnitude === 0) {
        add(
          'nodal-load-empty',
          `${owner} 的重力结点荷载 q=0：这条荷载不产生任何作用，` +
            '却会以"已施加"的身份留在模型里。请给出非零集度，或删除这条荷载。',
          'error',
          subject,
        )
        continue
      }
      // q > 0 向下：力向量 = q × GRAVITY_VECTOR = (0, 0, −q)。
      components = { fz: -rawMagnitude }
    } else {
      if (rawMagnitude !== undefined) {
        add(
          'nodal-load-magnitude-invalid',
          `${owner} 的结点荷载给了 q=${describeValue(rawMagnitude)} 但没有 direction：` +
            'q 只在 direction: gravity 时有意义；分量形式请写 components，' +
            '重力形式请同时写 direction: gravity 与 q（q > 0 向下）。',
          'error',
          subject,
        )
        continue
      }
      if (!isRecord(load.components)) {
        add(
          'document-malformed',
          `${owner} ${nodalAnchorDesc}声明了` +
            '结点荷载，但缺少 components（或不是对象）；已跳过该条荷载。' +
            '重力方向请写 { direction: "gravity", q }（q > 0 向下）。',
          'error',
          subject,
        )
        continue
      }
      components = load.components
    }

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

    let point: Point3
    let entryLabel: string
    let globalComponents = components
    if (context.resolveNodalAnchor !== undefined) {
      const resolved = context.resolveNodalAnchor(rawLoad, owner, subject, add)
      if (!hasAnyComponent(components)) {
        add(
          'nodal-load-empty',
          `${owner} ${nodalAnchorDesc}声明了结点荷载，` +
            '但六个分量全为空或全零；这条荷载不会产生任何作用，请补上分量或删除它。',
          'error',
          subject,
        )
      }
      if (resolved === undefined) continue
      point = resolved.point
      entryLabel = resolved.entryLabel
      if (resolved.axes !== undefined && rawDirection === undefined) {
        globalComponents = rotateComponentsToGlobal(components, resolved.axes)
      }
    } else {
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

      const resolvedPoint = endpointPoint(member, load.end)
      if (!resolvedPoint) {
        add(
          'load-endpoint-missing',
          `${owner} 的结点荷载锚定在构件 ${formatScalar(member.id)} 的 ${formatScalar(load.end)} 端，` +
            '但该构件没有合法控制点、无法定位端点；请先修正构件几何。',
          'error',
          member.id,
        )
        continue
      }
      point = resolvedPoint
      entryLabel = `(构件 ${formatScalar(load.member)}, ${formatScalar(load.end)} 端)`

      if (!hasAnyComponent(components)) {
        add(
          'nodal-load-empty',
          `${owner} 在构件 ${formatScalar(member.id)} 的 ${formatScalar(load.end)} 端声明了结点荷载，` +
            '但六个分量全为空或全零；这条荷载不会产生任何作用，请补上分量或删除它。',
          'error',
          subject,
        )
      }
    }

    // 同一样式里，端点坐标量化到同一结点键的多条声明合并为一组；
    // 跨样式/跨工况重复（恒载一条、活载一条）是正常用法，不在此列。
    const key = nodeKey(point)
    const existing = nodalGroups.get(key)
    if (existing) {
      existing.entries.push(entryLabel)
      existing.total.fx += finiteOrZero(globalComponents.fx)
      existing.total.fy += finiteOrZero(globalComponents.fy)
      existing.total.fz += finiteOrZero(globalComponents.fz)
      existing.total.mx += finiteOrZero(globalComponents.mx)
      existing.total.my += finiteOrZero(globalComponents.my)
      existing.total.mz += finiteOrZero(globalComponents.mz)
    } else {
      nodalGroups.set(key, {
        point,
        entries: [entryLabel],
        total: {
          fx: finiteOrZero(globalComponents.fx),
          fy: finiteOrZero(globalComponents.fy),
          fz: finiteOrZero(globalComponents.fz),
          mx: finiteOrZero(globalComponents.mx),
          my: finiteOrZero(globalComponents.my),
          mz: finiteOrZero(globalComponents.mz),
        },
      })
    }
  }

  for (const group of nodalGroups.values()) {
    if (group.entries.length <= 1) continue
    const endpoints = group.entries.join('、')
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

  // 约束应变（温度 / 应变）与外力在**同一样式**里混用：可以算（线性叠加），
  // 但结果同时含两者。这是 warning 而不是 error——分开查看 / 分开组合是用户的
  // 合法选择，只是必须明说"这条工况的结果不是纯温度 / 纯应变、也不是纯外力"。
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
  if (hasStrain && hasExternal) {
    add(
      'pattern-strain-mixed-with-forces',
      `${owner} 同时含有应变荷载与结点 / 线 / 面荷载：应变按**初始应变（约束应变）**派生、` +
        '外力按常规荷载派生，两者会**线性叠加**进同一工况结果。' +
        '这通常是合法的组合（例如预应力 + 使用荷载），但"只改应变"或"只改外力"都会影响' +
        '同一份结果；若要分开查看，请把应变与外力拆成两个样式（再各建工况 / 组合）。',
      'warning',
      subject,
    )
  }
}

/**
 * 单条**应变荷载**的字段校验（文档层）。
 *
 * 应变荷载有两种形态，共用 `kind: 'strain'`、**二选一**：
 *  - frame 标量：`{ kind: 'strain', member, eps0 }`（沿杆长均匀，无应力应变）；
 *  - 面 / 壳三分量：`{ kind: 'strain', member, eps: [εx, εy, γxy] }`
 *    （膜内初始应变，分量在**壳单元局部轴**、无量纲）。
 *
 * 只判断"字段本身是否可解释"：
 *  - 目标构件存在；`eps0` 只能给框架（`frame`），`eps` 只能给面（`surface`）；
 *  - 面形态的目标不能是"只导荷面"（不派生单元）或**纯弯板**（`behavior: 'plate'`，
 *    没有膜自由度，内核 `setElementInitialStrain2D` 显式拒绝）；壳 / 纯膜都支持；
 *  - 数值必须是有限数且至少一个非零（0 不产生任何作用）。
 *
 * 两种形态同时给出 / 都没给都是 error：判别式只有这两个字段，缺一个就无法
 * 判断"这条荷载施加的是什么"，不能靠猜（猜错会让预应力变成另一类作用）。
 *
 * "这个单元类型 / 分析类型能不能算"（共旋 / 塑性铰 / 非线性 / 阶段）留给派生层
 * 与 IR 校验：那需要派生规则与求解路径，文档层没有这个上下文。
 *
 * **重复规则**：同一样式内对同一构件的多条应变荷载不在文档层合并 / 拒绝，
 * 与温度荷载同口径——重复是**跨样式、跨工况**都可能发生的（同一构件在恒载
 * 样式与预应力样式里各一条），文档层只看"单条是否可解释"。派生层按展开后的
 * 单元判重：同一工况同一单元两条 → 显式失败（内核是覆盖语义）。
 */
function checkStrainLoad(
  load: StrainLoad | SurfaceStrainLoad,
  owner: string,
  memberIds: ReadonlySet<number>,
  memberById: ReadonlyMap<number, DocumentMember>,
  subject: number,
  add: AddIssue,
  skipNonPositiveMemberMissing = false,
  ignored = false,
): void {
  // 运行时可能来自手改 JSON：用记录访问，缺字段 / null 也走"报问题并继续"，
  // 不靠类型断言（断言在坏数据上会读出 undefined 再当场抛 TypeError）。
  const raw = load as unknown as Record<string, unknown>
  const hasEps0 = raw['eps0'] !== undefined
  const hasEps = raw['eps'] !== undefined
  const memberLabel = `构件 ${formatScalar(load.member)}`

  if (hasEps0 && hasEps) {
    add(
      'strain-form-conflict',
      `${owner} 的${memberLabel}应变荷载同时给了 eps0 与 eps：两种形态互斥` +
        '（eps0 = 杆系标量、eps = 面内三分量），同时存在时无法判断该施加哪一种。' +
        '请只保留一种：梁 / 柱用 eps0，壳 / 板 / 膜用 eps。',
      'error',
      subject,
    )
  } else if (!hasEps0 && !hasEps) {
    add(
      'strain-form-missing',
      `${owner} 的${memberLabel}应变荷载既没有 eps0 也没有 eps：` +
        '梁 / 柱的均匀初始应变请给 eps0（无量纲标量），' +
        '壳 / 板 / 膜的面内初始应变请给 eps = [εx, εy, γxy]（无量纲，壳单元局部轴）。',
      'error',
      subject,
    )
  }

  const checkMissingMember =
    !skipNonPositiveMemberMissing ||
    (typeof load.member === 'number' && Number.isInteger(load.member) && load.member > 0)
  if (checkMissingMember && !memberIds.has(load.member)) {
    add(
      'load-member-missing',
      `${owner} 的应变荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
        '请修正引用，否则这组荷载会被静默丢掉。',
      'error',
      subject,
    )
  } else if (hasEps) {
    // ignored 只跳过"目标行为能不能承受"的能力判定；eps 的形状 / 有限性 /
    // 非零仍在下面照常校验。取消忽略后目标能力检查会重新生效。
    if (!ignored) {
      checkSurfaceStrainTarget(load, owner, memberLabel, memberById, subject, add)
    }
  } else if (hasEps0) {
    const member = memberById.get(load.member)
    if (
      !ignored &&
      member !== undefined &&
      member.kind !== 'frame' &&
      String(member.kind) !== 'cable'
    ) {
      add(
        'strain-member-not-frame',
        `${owner} 的${memberLabel}应变荷载给了标量 eps0，只能施加在框架构件（frame）上，` +
          `该构件是 ${formatScalar(member.kind)}：内核 setElementInitialStrain 只对 ` +
          'Frame2D / Frame3D / Truss / Cable 实现；壳 / 板 / 膜的初始应变要用三分量 ' +
          'eps（setElementInitialStrain2D）。请改选一根梁 / 柱 / 索，或改用 eps；' +
          '派生时会自动忽略这条不适用的荷载并给出警告。',
        'warning',
        subject,
      )
    }
  }

  if (hasEps) {
    checkSurfaceStrainComponents(raw['eps'], owner, memberLabel, subject, add)
  } else if (hasEps0) {
    const eps0 = raw['eps0']
    if (!isFiniteNumber(eps0)) {
      add(
        'strain-eps0-invalid',
        `${owner} 的${memberLabel}应变荷载 eps0=${describeValue(eps0)} 必须是有限数值（无量纲）；` +
          'NaN / Infinity 会一路流进求解，让整条工况结果变成 NaN。',
        'error',
        subject,
      )
    } else if (eps0 === 0) {
      add(
        'strain-empty',
        `${owner} 的${memberLabel}应变荷载 eps0 是 0：这条荷载不产生任何约束应变，` +
          '却会以"已施加"的身份进入模型。请给出非零应变（负值 = 预张），或删除该条荷载。',
        'error',
        subject,
      )
    }
  }
}

/** 面形态应变荷载（`eps`）的目标构件判定：只接受真正的膜 / 壳面。 */
function checkSurfaceStrainTarget(
  load: StrainLoad | SurfaceStrainLoad,
  owner: string,
  memberLabel: string,
  memberById: ReadonlyMap<number, DocumentMember>,
  subject: number,
  add: AddIssue,
): void {
  const member = memberById.get(load.member)
  if (member === undefined || !isSurfaceKind(member.kind)) {
    add(
      'strain-surface-kind-invalid',
      `${owner} 的${memberLabel}应变荷载给了 eps（面内三分量），只能施加在面构件（surface）上，` +
        `该构件是 ${formatScalar(member?.kind)}：面内初始应变作用在壳 / 膜的膜自由度上，` +
        '梁 / 柱 / 体块没有这种状态量。请改选一块壳 / 板 / 膜，或对梁 / 柱改用 eps0；' +
        '派生时会自动忽略这条不适用的荷载并给出警告。',
      'warning',
      subject,
    )
    return
  }
  const behavior = surfaceBehaviorOf(member)
  if (behavior === 'plate') {
      add(
        'strain-surface-plate-unsupported',
        `${owner} 的${memberLabel}应变荷载的目标是纯弯板（surface.behavior = plate，` +
          '派生为 plate4 / plate3）：纯弯板**没有膜自由度**，内核 setElementInitialStrain2D ' +
          '对它显式拒绝。请把该面的刚度行为改成 shell（壳）或 membrane（纯膜），' +
          '或对别的构件施加应变；派生时会自动忽略这条不适用的荷载并给出警告。',
        'warning',
        subject,
      )
    return
  }
  if (behavior === 'none') {
      add(
        'strain-surface-none-unsupported',
        `${owner} 的${memberLabel}应变荷载的目标是只导荷面（surface.behavior = none）：` +
          '它不派生任何单元，面内初始应变没有承载它的单元。' +
          '请把该面改成 shell / membrane，或从该工况删除这条应变；' +
          '派生时会自动忽略这条不适用的荷载并给出警告。',
        'warning',
        subject,
      )
  }
}

/** 面形态应变荷载的分量判定：恰好 3 个有限数、至少一个非零。 */
function checkSurfaceStrainComponents(
  eps: unknown,
  owner: string,
  memberLabel: string,
  subject: number,
  add: AddIssue,
): void {
  if (!Array.isArray(eps) || eps.length !== 3) {
    add(
      'strain-eps-invalid',
      `${owner} 的${memberLabel}应变荷载 eps=${describeValue(eps)} 必须是 3 个分量 ` +
        '[εx, εy, γxy]（无量纲，壳单元局部轴）；' +
        '少给分量会让某个方向静默取 0，多给的分量不会被读取。',
      'error',
      subject,
    )
    return
  }
  const badIndex = eps.findIndex((value) => !isFiniteNumber(value))
  if (badIndex >= 0) {
    add(
      'strain-eps-invalid',
      `${owner} 的${memberLabel}应变荷载 eps 第 ${badIndex + 1} 个分量=${describeValue(eps[badIndex])} ` +
        '必须是有限数值（无量纲）；NaN / Infinity 会让整条工况结果变成 NaN。',
      'error',
      subject,
    )
    return
  }
  if (eps.every((value) => value === 0)) {
    add(
      'strain-eps-empty',
      `${owner} 的${memberLabel}应变荷载 eps 三个分量全是 0：这条荷载不产生任何约束应变，` +
        '却会以"已施加"的身份进入模型。请给出非零分量，或删除该条荷载。',
      'error',
      subject,
    )
  }
}

/**
 * 单条**强制节点位移**（`DisplacementLoad`）的字段校验（文档层）。
 *
 * 只判断"字段本身是否可解释"：
 *  - 目标构件存在，且种类是**框架**（frame）；面 / 体块的角点自由度语义不同，
 *    不混用（与结点荷载允许面不同：结点力落在平动自由度上，而位移还要碰转动）；
 *  - `end` 是 `i` / `j`，且端点几何可定位（没有控制点无法映射到结点）；
 *  - `components` 是对象，六个分量都是有限数，至少一个非零。
 *
 * "能不能算 / 哪个分析类型支持 / 与弹簧冲突"留给派生层与 IR 校验：那需要
 * 派生结点号、模型自由度与求解路径，文档层没有这些上下文。
 *
 * **重复规则**：同一样式内同一结点 / 自由度的多条位移**合法**（按系数线性
 * 累加），不在文档层判冲突——与结点荷载的 `nodal-load-conflict` 不同：
 * 位移是线性边条件，0.01 + 0.005 = 0.015 m 有明确物理意义。
 */
function checkDisplacementLoad(
  load: DisplacementLoad,
  owner: string,
  context: ContentLoadContext,
  subject: number,
  add: AddIssue,
): void {
  const { memberIds, memberById } = context
  let memberLabel: string
  if (context.resolveDisplacementLabel !== undefined) {
    memberLabel = context.resolveDisplacementLabel(
      load as unknown as Record<string, unknown>,
      owner,
      subject,
      add,
    )
  } else {
    memberLabel = `构件 ${formatScalar(load.member)}`
    if (!memberIds.has(load.member)) {
      add(
        'load-member-missing',
        `${owner} 的强制节点位移引用了不存在的构件 ${formatScalar(load.member)}；` +
          '请修正引用，否则这条位移会被静默丢掉。',
        'error',
        subject,
      )
    } else {
      const member = memberById.get(load.member)
      if (member !== undefined && member.kind !== 'frame') {
        add(
          'displacement-load-not-frame',
          `${owner} 的${memberLabel}强制节点位移只能施加在框架构件（frame）的端点上，` +
            `该构件是 ${formatScalar(member.kind)}：壳 / 体块的角点自由度语义与 frame 的` +
            '全局平动 / 转动不同，混用会得到"看着在约束、方向却错了"的结果。' +
            '请改选一根梁 / 柱，或改用面 / 体块自己的边界条件（暂不支持）。',
          'error',
          subject,
        )
      }
    }

    const endKnown = includesValue(MEMBER_ENDS, load.end)
    if (!endKnown) {
      add(
        'load-end-invalid',
        `${owner} 的强制节点位移端部 ${describeValue(load.end)} 不被本程序识别；` +
          `可用值：${MEMBER_ENDS.join(' / ')}（i = 第一个控制点，j = 最后一个控制点）。`,
        'warning',
        subject,
      )
    } else {
      const member = memberById.get(load.member)
      if (member !== undefined && endpointPoint(member, load.end) === undefined) {
        add(
          'load-endpoint-missing',
          `${owner} 的强制节点位移锚定在${memberLabel}的 ${formatScalar(load.end)} 端，` +
            '但该构件没有合法控制点、无法定位端点；请先修正构件几何。',
          'error',
          subject,
        )
      }
    }
  }

  const components: unknown = load.components
  if (!isRecord(components)) {
    add(
      'displacement-load-components-invalid',
      `${owner} 的${memberLabel}强制节点位移缺少 components（或不是对象）；` +
        '请按 { ux, uy, uz, rx, ry, rz } 给出全局位移分量（平动 m、转动 rad）。',
      'error',
      subject,
    )
    return
  }

  let componentsInvalid = false
  let hasNonZero = false
  for (const key of DISPLACEMENT_COMPONENT_KEYS) {
    const value = components[key]
    if (value === undefined) continue
    if (!isFiniteNumber(value)) {
      add(
        'displacement-load-component-invalid',
        `${owner} 的${memberLabel}强制节点位移分量 ${key}=${describeValue(value)} 不是有限数值；` +
          'NaN / Infinity 会让整条工况的位移结果变成 NaN。',
        'error',
        subject,
      )
      componentsInvalid = true
      continue
    }
    if (value !== 0) hasNonZero = true
  }
  if (componentsInvalid) return
  if (!hasNonZero) {
    add(
      'displacement-load-empty',
      `${owner} 的${memberLabel}强制节点位移六个分量全为空或全零：` +
        '这条荷载不产生任何作用，却会以"已施加"的身份进入模型。' +
        '请给出至少一个非零位移，或删除该条荷载。',
      'error',
      subject,
    )
  }
}

/**
 * 单条**实体面压力荷载**的字段校验（文档层，P5.2 / ADR-0040）。
 *
 * 只判断"字段本身是否可解释、目标是否可能是体块"：
 *  - `member` 必须存在、且必须是 `kind === 'solid'`（面 / 框架没有"实体面"）；
 *  - `face` 必须是整数且在**该体块顶点数**对应的范围内（8 点 → 1–6、4 点 → 1–4）；
 *  - `q` 必须是有限数（0 允许但无作用，见下）。
 *
 * 顶点数是"体块会派生为 hex8 还是 tet4"的**唯一**文档层依据；顶点本身畸形时
 * 由 `checkMemberVertices` 报，这里不重复报面范围（没有可靠的面数可判）。
 *
 * `q = 0` 不报错：它与"不施加"等价，但推导出的 0 可能来自样式系数 ×0 的叠加，
 * 逐条报错会误伤"按工况系数缩放"的正常用法；派生层在合并后按 `q === 0` 跳过
 * （不写进 IR，也不会让"净压力为零"看起来像施压）。
 *
 * 面压力**只在静力路径施加**（线性 / 非线性静力 / 弧长）；模态不消费静力荷载，
 * 由派生层与 IR 校验按分析类型显式拒绝，不在文档层（文档层看不到工况引用关系）。
 */
function checkFacePressureLoad(
  load: FacePressureLoad,
  owner: string,
  memberIds: ReadonlySet<number>,
  memberById: ReadonlyMap<number, DocumentMember>,
  solidVertexCountOf: (member: DocumentMember) => number | undefined,
  subject: number,
  add: AddIssue,
  skipNonPositiveMemberMissing = false,
): void {
  const memberLabel = `构件 ${formatScalar(load.member)}`

  const face = load.face
  const checkMissingMember =
    !skipNonPositiveMemberMissing ||
    (typeof load.member === 'number' && Number.isInteger(load.member) && load.member > 0)
  if (checkMissingMember && !memberIds.has(load.member)) {
    add(
      'load-member-missing',
      `${owner} 的实体面压力荷载引用了不存在的构件 ${formatScalar(load.member)}；` +
        '请修正引用，否则这组荷载会被静默丢掉。',
      'error',
      subject,
    )
  }

  if (!isFiniteNumber(load.q)) {
    add(
      'face-pressure-q-invalid',
      `${owner} 的${memberLabel}实体面压力 q=${describeValue(load.q)} 必须是有限数值（N/m²）；` +
        'NaN / Infinity 会一路流进内力向量，让整条工况结果变成 NaN。',
      'error',
      subject,
    )
  }

  const member = memberById.get(load.member)
  if (member === undefined) return

  if (!isSolidKind(member.kind)) {
    add(
      'face-pressure-member-not-solid',
      `${owner} 的实体面压力作用在${memberLabel}（${String(member.kind)}）上：` +
        '面压力只能作用于体块（solid）。板 / 墙的面荷载请用「面荷载」（kind: surface，' +
        '按方向投影到壳的局部系）；框架没有"面"。',
      'error',
      member.id,
    )
    return
  }

  const vertexCount = solidVertexCountOf(member)
  if (vertexCount === undefined) return // 顶点缺失由 member-vertices-required / member-joints-missing 报
  const solidType = solidElementTypeForVertexCount(vertexCount)
  const faceCount = solidType === undefined ? undefined : solidFaceCountOf(solidType)
  if (faceCount === undefined) return // 顶点数非法由 member-vertices-count-invalid / member-joints-count-invalid 报

  if (!Number.isInteger(face)) {
    add(
      'face-pressure-face-invalid',
      `${owner} 的${memberLabel}实体面压力面编号 face=${describeValue(face)} 必须是整数；` +
        `可用面编号：1–${faceCount}（${solidType}，见 ADR-0040 的面编号表）。`,
      'error',
      member.id,
    )
    return
  }
  if (face < 1 || face > faceCount) {
    add(
      'face-pressure-face-invalid',
      `${owner} 的${memberLabel}实体面压力面编号 face=${formatScalar(face)} 越界：` +
        `该体块有 ${vertexCount} 个顶点 → 派生为 ${solidType}，合法面编号是 1–${faceCount}。` +
        '面编号从 1 开始、结点顺序满足右手定则指向外法向（见 ADR-0040）。',
      'error',
      member.id,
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
  resolveThermalMaterials: (memberId: number) => readonly LoadMaterialInfo[],
  subject: number,
  add: AddIssue,
  skipNonPositiveMemberMissing = false,
): void {
  const memberLabel = `构件 ${formatScalar(load.member)}`
  const checkMissingMember =
    !skipNonPositiveMemberMissing ||
    (typeof load.member === 'number' && Number.isInteger(load.member) && load.member > 0)
  if (checkMissingMember && !memberIds.has(load.member)) {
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

  // 实体（solid）只支持**均匀升温**：三维体没有唯一的"方向 / 截面高度"来定义
  // 温度梯度（内核 setElementTemperature 对实体报 INVALID_MODEL）。文档层先拦，
  // 用户改文档时就能看到；派生 / IR 校验 / 适配层再各挡一次。
  const gradientValue = load.dtGradient
  if (
    load.member !== undefined &&
    memberById.get(load.member) !== undefined &&
    isSolidKind(memberById.get(load.member)?.kind) &&
    isFiniteNumber(gradientValue) &&
    gradientValue !== 0
  ) {
    add(
      'temperature-solid-gradient-unsupported',
      `${owner} 的${memberLabel}温度荷载给了温度梯度 dtGradient=${describeValue(gradientValue)} K：` +
        '体块（solid）只支持**均匀升温**——实体温度是 `ε0 = α·Δt·[1,1,1,0,0,0]`，' +
        '没有"沿截面高度"的梯度定义（内核明确拒绝非零梯度）。' +
        '请把 dtGradient 改成 0（或缺省），只保留 dtUniform；' +
        '需要沿厚度的温度梯度请改用壳 / 板单元；' +
        '派生时会自动忽略这条不适用的温度荷载并给出警告。',
      'warning',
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
  const resolvedMaterials = resolveThermalMaterials(load.member)
  if (resolvedMaterials.length === 0) return

  if (alpha === undefined) {
    for (const material of resolvedMaterials) {
      if (material.alphaT === undefined) {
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
    }
    return
  }
  if (resolvedMaterials.length === 1) {
    const materialAlpha = resolvedMaterials[0]?.alphaT
    const materialAlphaValid =
      materialAlpha !== undefined && isFiniteNumber(materialAlpha) && materialAlpha > 0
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
 * 刚性连接端点落在哪类**文档实体**上（决定默认掩码与"转动是否有意义"）。
 *
 * 判据与派生层"坐标 → 派生结点"同一套 `nodeKey` 容差：
 *  - `solid`：体块的**任一顶点**（或 `points` 回退锚点）；
 *  - `frame`：框架的 `points` 首末点；
 *  - `surface`：面的角点；
 *  - `link`：一条 Link 的两端坐标（Link 也产生派生结点）；
 *  - `unknown`：不落在任何会派生结点的实体上（派生时会找不到结点 → error）。
 */
type RigidLinkAnchorKind = 'solid' | 'frame' | 'surface' | 'link' | 'unknown'

/**
 * 刚性连接端点落在哪类**文档实体**上。
 *
 * 构件锚点（体块顶点 / 框架端点 / 面角点）由契约的
 * {@link memberAnchorKindAt} 判定（与派生同一套 `nodeKey` 容差）；
 * 这里再补一类 `link`——Link 的两端也会产生派生结点，刚性连接可以接到它上面。
 */
function rigidLinkAnchorKindOf(
  point: Point3,
  members: readonly DocumentMember[],
  links: readonly DocumentLink[],
): RigidLinkAnchorKind {
  const key = nodeKey(point)
  for (const link of links) {
    const positions: unknown = link.positions
    if (!Array.isArray(positions)) continue
    for (const position of positions) {
      if (isPoint3(position) && nodeKey(position) === key) return 'link'
    }
  }
  return memberAnchorKindAt(point, members)
}

/**
 * 校验**刚性连接**（P5.2 / ADR-0040）。
 *
 * | 问题 | 后果 | 级别 |
 * |---|---|---|
 * | 条目不是对象 / 缺 id | 无法定位、无法引用 | error |
 * | `positions` 不是两个三维有限点 | 派生 `nodeKey` 得到 `NaN`，坏坐标会并成同一结点 | error |
 * | 两坐标落在同一结点（容差内） | 自连接 `u = u` 无作用；**共结点即刚接**，不需要再写刚性连接 | error |
 * | `dofs` 不是 1–63 的整数（位 0–5） | 未知位会被静默截断或内核报错 | error |
 * | 端点不落在任何构件端点 / 体块顶点 / Link 端 | 派生找不到结点，MPC 无的放矢 | error |
 * | 实体-框架连接显式包含转动位 | 实体没有转动刚度，**不传递弯矩**（不报错但须提示） | warning |
 *
 * ## 为什么自连接是 error（与 Link 的 warning 不同）
 *
 * Link 是弹簧：同结点自连接的刚度贡献为零，但内核接受、不影响其它自由度，
 * 所以只提示。刚性连接是**约束**：`u_slave = u_master` 在同一自由度上恒成立，
 * 对结果没有任何作用，却会让用户误以为"已经刚接"。两段框架共用结点本来就
 * 是刚接（派生按坐标合并），写一条同坐标刚性连接只说明用户对结点合并的理解
 * 有问题——报 error 并指出"共结点即刚接"才是可操作的反馈。
 *
 * ## 默认掩码
 *
 * `dofs` 省略时按端点类型定（{@link defaultRigidLinkDofs}）：任一端是实体 → 3 平动，
 * 否则 6 自由度。这里同时把**有效掩码**写进提示信息，用户不必去猜"省省略到底是几"。
 */
function checkRigidLinks(
  rawLinks: readonly unknown[],
  members: readonly DocumentMember[],
  links: readonly DocumentLink[],
  add: AddIssue,
): void {
  for (const link of rawLinks) {
    if (!isRecord(link)) {
      add(
        'rigid-link-malformed',
        `刚性连接条目必须是对象（实际 ${describeValue(link)}）；无法读取 id / positions / dofs，已跳过该条。`,
        'error',
      )
      continue
    }
    const linkId: unknown = link['id']
    const subject = typeof linkId === 'number' ? linkId : undefined

    const positions: unknown = link['positions']
    let ends: readonly [Point3, Point3] | undefined
    if (!Array.isArray(positions) || positions.length !== 2) {
      add(
        'rigid-link-positions-invalid',
        `刚性连接 ${formatScalar(linkId)} 的 positions 必须是**两个**坐标（每个 [x,y,z]，米）；` +
          `实际 ${describeValue(positions)}。刚性连接用坐标对表达两端（文档层结点是派生产物）。`,
        'error',
        subject,
      )
    } else {
      const first: unknown = positions[0]
      const second: unknown = positions[1]
      if (!isPoint3(first) || !isPoint3(second)) {
        add(
          'rigid-link-positions-invalid',
          `刚性连接 ${formatScalar(linkId)} 的坐标必须是 3 个有限数（米）：` +
            `实际 ${describeValue(!isPoint3(first) ? first : second)}；` +
            'NaN / Infinity 会让结点合并键失真，多个坏坐标会并成同一个结点。',
          'error',
          subject,
        )
      } else {
        ends = [first, second]
      }
    }

    let mask: number | undefined
    let maskExplicit = false
    if (Object.hasOwn(link, 'dofs') && link['dofs'] !== undefined) {
      const dofs = rigidLinkDofList(link['dofs'])
      if (dofs === undefined) {
        add(
          'rigid-link-dofs-invalid',
          `刚性连接 ${formatScalar(linkId)} 的 dofs=${describeValue(link['dofs'])} 非法：` +
            '必须是 1–63 的整数（6 位掩码，bit0 = uX … bit5 = θZ，至少一位、不能有越界位）。' +
            `可用写法：${String(RIGID_LINK_DOFS_ALL)}（6 自由度）/ ${String(
              defaultRigidLinkDofs(true),
            )}（只平动）。`,
          'error',
          subject,
        )
      } else {
        maskExplicit = true
        mask = 0
        for (const dof of dofs) mask |= 1 << dof
      }
    }

    if (ends === undefined) {
      // 坐标形状坏了：无法判断自连接 / 端点类型，剩余的检查跳过这条。
      continue
    }
    const [p1, p2] = ends
    if (nodeKey(p1) === nodeKey(p2)) {
      add(
        'rigid-link-self-connection',
        `刚性连接 ${formatScalar(linkId)} 的两个坐标落在同一个结点（默认容差 ${NODE_SNAP_TOLERANCE} m）：` +
          '`u = u` 恒成立，对结果没有任何作用。**两段框架/构件共用结点本来就是刚接**' +
          '（派生按坐标合并结点），不需要再写一条刚性连接；' +
          '要给"错开的两个结点"做刚接，请让两个坐标的间距大于结点容差（例如 1 mm）。',
        'error',
        subject,
      )
      continue
    }

    const kindFirst = rigidLinkAnchorKindOf(p1, members, links)
    const kindSecond = rigidLinkAnchorKindOf(p2, members, links)
    for (const [index, kind] of [kindFirst, kindSecond].entries()) {
      if (kind !== 'unknown') continue
      add(
        'rigid-link-anchor-missing',
        `刚性连接 ${formatScalar(linkId)} 的第 ${formatScalar(index + 1)} 个端点 ` +
          `${formatPoint(index === 0 ? p1 : p2)} 不落在任何能派生结点的实体上：` +
          '文档层结点是派生产物，刚性连接的两端必须是构件端点 / 体块顶点 / Link 端点。' +
          '请把端点移到已有构件上（或先建构件），派生不会为孤立的刚性连接端点新建结点。',
        'error',
        subject,
      )
    }

    const touchesSolid = kindFirst === 'solid' || kindSecond === 'solid'
    const effectiveMask = mask ?? defaultRigidLinkDofs(touchesSolid)
    if (maskExplicit && touchesSolid && (effectiveMask & 0b111000) !== 0) {
      add(
        'rigid-link-solid-rotation-not-transferred',
        `刚性连接 ${formatScalar(linkId)} 有一端落在体块（实体）上，却显式绑定了转动自由度 ` +
          `（dofs=${String(effectiveMask)} 含 bit3–5）：实体结点没有转动刚度，` +
          '把它的转动与框架转动绑在一起**不会传递弯矩**，仍等价于铰接。' +
          '若本意是"看起来刚接"，请改成只绑平动（dofs=' +
          `${String(defaultRigidLinkDofs(true))}），或改用多点运动学 MPC ` +
          '（θ = (u_a − u_b)/h，把框架转角写成两个实体结点平动的组合）。',
        'warning',
        subject,
      )
    }
  }
}

/**
 * 校验编组的**节点成员**（`Group.nodeRefs`，P7.4）。
 *
 * 结点在文档层没有实体，节点成员按坐标引用（见 `Group.nodeRefs` 与 ADR-0042）。
 * 口径：
 *
 * | 问题 | 级别 | 理由 |
 * |---|---|---|
 * | 不是坐标数组 / 某项不是 3 个有限数 | error | 无法定位到任何结点 |
 * | 两项按 `nodeKey` 落在同一结点（重复引用） | error | 集合语义，重复会让"节点数"数两次 |
 * | 未按 (x,y,z) 字典序排列 | error | 写入路径会归一，非规范顺序让等价组出现两种 JSON |
 * | 挂在 `resolved` 组上 | error | resolved 组的成员由特化规则派生，不能有第二套显式来源 |
 * | 派生结点 / 孤立结点里找不到 | **warning** | 几何改了不该让文档打不开；面板显示"其中 M 悬空" |
 *
 * 全部"报问题并继续"：条目来自手改 JSON 时可能是 `null` / 字符串，
 * 校验器不能抛 TypeError（AGENTS §3）。
 *
 * @param group 分组（只读；用于取 id / name 与 nodeRefs）
 * @param membership 已读出的 membership 原值（缺省 / 非法都要能判）
 * @param derivedNodeKeys 文档几何锚点 + 孤立结点的 `nodeKey` 集合
 */
function checkGroupNodeRefs(
  group: Group,
  membership: unknown,
  derivedNodeKeys: ReadonlySet<string>,
  add: AddIssue,
): void {
  const label = `编组 ${formatScalar(group.id)}（${formatScalar(group.name)}）`
  if (membership !== 'explicit') {
    add(
      'group-node-refs-not-explicit',
      `${label} 带有 nodeRefs（节点成员），但它的 membership=${describeValue(membership)}` +
        '（缺省 = resolved，成员由特化规则派生）。节点成员只允许出现在 membership: explicit 的' +
        '通用编组上：resolved 组的成员归属是派生规则，再叠一套按坐标的显式成员会让"这个组里有谁"' +
        '出现两种答案。请改用显式编组，或删除 nodeRefs。',
      'error',
      group.id,
    )
  }
  const raw: unknown = group.nodeRefs
  if (!Array.isArray(raw)) {
    add(
      'group-node-refs-invalid',
      `${label} 的 nodeRefs=${describeValue(raw)} 非法：必须是坐标数组（每个 [x, y, z]，米）。`,
      'error',
      group.id,
    )
    return
  }
  if (raw.length === 0) return
  const keys: string[] = []
  const points: { readonly point: Point3; readonly key: string }[] = []
  let broken = false
  for (const [index, entry] of raw.entries()) {
    if (!isPoint3(entry)) {
      add(
        'group-node-refs-invalid',
        `${label} 的 nodeRefs[${formatScalar(index)}]=${describeValue(entry)} 不是 3 个有限数（米）；` +
          '结点按坐标引用，坐标必须能落到一个真实位置（坐标可以为 0，负坐标也合法）。',
        'error',
        group.id,
      )
      broken = true
      continue
    }
    const key = nodeKey(entry)
    if (keys.includes(key)) {
      add(
        'group-node-refs-duplicate',
        `${label} 的 nodeRefs 里 ${formatPoint(entry)} 与前面的条目落在同一位置` +
          `（结点容差 ${NODE_SNAP_TOLERANCE} m）：成员关系是集合，重复项会让"节点数"被数两次。`,
        'error',
        group.id,
      )
      broken = true
      continue
    }
    keys.push(key)
    points.push({ point: entry, key })
  }
  if (broken) return
  const sorted = [...points].sort(
    (left, right) =>
      left.point[0] - right.point[0] ||
      left.point[1] - right.point[1] ||
      left.point[2] - right.point[2],
  )
  if (sorted.some((entry, index) => entry.key !== points[index]?.key)) {
    add(
      'group-node-refs-unsorted',
      `${label} 的 nodeRefs 未按 (x, y, z) 字典序排列：写入路径会量化后排序，` +
        '非规范顺序会让等价的组出现两种 JSON（撤销 / diff 误报改动）。' +
        `请写成 ${sorted.map((entry) => formatPoint(entry.point)).join('、')}。`,
      'error',
      group.id,
    )
  }
  for (const entry of points) {
    if (derivedNodeKeys.has(entry.key)) continue
    add(
      'group-node-ref-dangling',
      `${label} 引用的节点 ${formatPoint(entry.point)} 在当前几何里找不到` +
        '（构件端点 / 板墙角点 / 体块顶点 / 连接端点 / 孤立结点都没有这个坐标）。' +
        '这不会阻止打开或编辑文档；几何改动后请删除或重新加入该节点引用。' +
        '施工阶段不能使用含节点成员的组（会显式拒绝）。',
      'warning',
      group.id,
    )
  }
}

/**
 * 校验**孤立结点**（`ProjectDocument.isolatedNodes`）。
 *
 * 这个字段是 3D 点画的锚点，不是分析实体，所以检查口径与构件/支座不同：
 *
 * | 问题 | 后果 | 级别 |
 * |---|---|---|
 * | 不是 3 个有限数 | 无法作为吸附/画点锚点，`nodeKey` 得到 `NaN` | error |
 * | 与另一个孤立结点同坐标（`nodeKey` 容差内） | 只是重复点，无物理意义 | warning |
 * | 与某个构件端点重合 | 该点已被构件端点取代，派生结点以构件为准 | warning |
 *
 * 全部是"报问题并继续"：条目来自手改 JSON 时可能是 `null` / 字符串 / 下标越界，
 * 校验器不能抛 TypeError（AGENTS §3）。坐标重合**不报 error** 是有意为之——
 * 重复点不会让模型算错，只说明用户该删掉一个；报 error 会把文档挡在门外，
 * 而用户正需要进来删它。
 *
 * @param rawNodes **未过滤**的原始条目（畸形条目也要能报 `node-malformed`）
 * @param members 文档构件（取 `points` 首末点作为端点，与派生 `i`/`j` 同口径）
 */
function checkIsolatedNodes(
  rawNodes: readonly unknown[],
  members: readonly DocumentMember[],
  add: AddIssue,
): void {
  /** 坐标 → 第一次出现的下标（用于重复点提示）。 */
  const seen = new Map<string, number>()
  /** 构件端点坐标 → `构件 #id 的 i/j 端`（用于"已被端点取代"提示）。 */
  const endpoints = new Map<string, string>()
  for (const member of members) {
    const points: unknown = member.points
    if (!Array.isArray(points) || points.length === 0) continue
    const first: unknown = points[0]
    const last: unknown = points[points.length - 1]
    if (isPoint3(first)) endpoints.set(nodeKey(first), `构件 ${formatScalar(member.id)} 的 i 端`)
    if (isPoint3(last)) endpoints.set(nodeKey(last), `构件 ${formatScalar(member.id)} 的 j 端`)
  }

  for (const [index, entry] of rawNodes.entries()) {
    if (!isPoint3(entry)) {
      add(
        'node-malformed',
        `isolatedNodes[${formatScalar(index)}]=${describeValue(entry)} 不是 3 个有限数（米）；` +
          '已跳过该条。孤立结点是点画锚点，坐标必须是有限的 [x, y, z]。',
        'error',
        `isolatedNodes[${index}]`,
      )
      continue
    }
    const key = nodeKey(entry)
    const duplicate = seen.get(key)
    if (duplicate !== undefined) {
      add(
        'node-duplicate',
        `孤立结点 ${formatPoint(entry)} 与 isolatedNodes[${formatScalar(duplicate)}] 落在同一位置` +
          `（结点容差 ${NODE_SNAP_TOLERANCE} m）：重复点没有意义，删掉一个即可（不阻断编辑与派生）。`,
        'warning',
        `isolatedNodes[${index}]`,
      )
    } else {
      seen.set(key, index)
    }
    const endpoint = endpoints.get(key)
    if (endpoint !== undefined) {
      add(
        'node-coincides-with-endpoint',
        `孤立结点 ${formatPoint(entry)} 与${endpoint}重合：该位置已经由构件端点形成结点，` +
          '这个孤立结点已被取代、不会被派生，建议删除（不阻断编辑与派生）。',
        'warning',
        `isolatedNodes[${index}]`,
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
  const frameMember = isFrameKind(member.kind)
  const nonlinear = analysisType === 'nonlinear-static'

  if (!frameMember) {
    add(
      'member-plastic-hinge-not-applicable',
      `${label} 声明了 plasticHinge（集中塑性铰），但塑性铰只对框架（kind=frame）有意义：` +
        '面派生 shell4 或只导荷，体块派生 hex8 / tet4（响应中不读取 plasticHinge），都没有集中塑性铰。' +
        '静默忽略会让用户以为那根构件已经设了铰，实际按弹性算。请删除 plasticHinge，' +
        '或把构件改成 frame。',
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
 * 构件是否是"只导荷的面"（`surface.behavior = 'none'`）：不派生单元、不参与刚度。
 *
 * 文档层多处（自重密度、阶段激活、时程目标）都要按它区分；集中一份判定，
 * 避免各处把 `surface.behavior` 的解释写两遍而漂移。
 */
function isLoadOnlyDocumentMember(member: DocumentMember): boolean {
  return isSurfaceKind(member.kind) && surfaceBehaviorOf(member) === 'none'
}

/** 虚面导荷切分用的边几何（与 derive.ts 的 `FaceEdge` 同形，多带单位轴）。 */
interface LoadOnlySplitEdge {
  readonly start: Point3
  readonly end: Point3
  readonly length: number
  readonly axis: readonly [number, number, number]
}

interface LoadOnlyFrameCoverEntry {
  readonly id: number
  readonly points: readonly [Point3, Point3]
  readonly min: Point3
  readonly max: Point3
}

interface LoadOnlyFrameCoverGrid {
  readonly entries: readonly LoadOnlyFrameCoverEntry[]
  readonly allIndices: readonly number[]
  readonly cells: ReadonlyMap<string, readonly number[]>
  readonly always: readonly number[]
  readonly cellSize: number
  readonly origin: Point3
  readonly gridUsable: boolean
}

// 与派生层 `FrameCoverIndex`（B-02）一致的空间索引上限：索引只用于包围盒预筛，
// 超限退回全量扫描，判定结果不受影响。
const LOAD_ONLY_COVER_MAX_CELLS_PER_ENTRY = 512
const LOAD_ONLY_COVER_MAX_QUERY_CELLS = 4096
const LOAD_ONLY_COVER_MAX_INSERTIONS = 200_000

/**
 * 为双向/单向导荷面切分预检构建边梁包围盒网格。
 *
 * 背景：`doubleDirectionLoadOnlySplitMembers` 对每一个被引用面的每条边都要找覆盖
 * 该边的框架构件。大模型（例如上万根梁 + 数千条双向面荷载）若对每条边都遍历全部
 * 杆件，内层复杂度是 O(虚面数 × 边数 × 全部杆件数)，单次文档校验可跑到 2~3 分钟
 * 并占满主线程；派生层早已用 `FrameCoverIndex` 解决了同一问题。
 */
function buildLoadOnlyFrameCoverGrid(entries: readonly LoadOnlyFrameCoverEntry[]): LoadOnlyFrameCoverGrid {
  const allIndices = entries.map((_, index) => index)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  let longestSpan = 0
  for (const entry of entries) {
    minX = Math.min(minX, entry.min[0])
    minY = Math.min(minY, entry.min[1])
    minZ = Math.min(minZ, entry.min[2])
    maxX = Math.max(maxX, entry.max[0])
    maxY = Math.max(maxY, entry.max[1])
    maxZ = Math.max(maxZ, entry.max[2])
    longestSpan = Math.max(
      longestSpan,
      entry.max[0] - entry.min[0],
      entry.max[1] - entry.min[1],
      entry.max[2] - entry.min[2],
    )
  }

  let gridUsable = false
  let cellSize = 0
  let origin: Point3 = [0, 0, 0]
  const cells = new Map<string, number[]>()
  let always: number[] = []
  if (entries.length > 0) {
    const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ)
    if (Number.isFinite(extent) && extent > 0) {
      cellSize = extent / Math.cbrt(Math.max(entries.length, 1))
      const longestCell = longestSpan / 8
      if (longestCell > cellSize) cellSize = longestCell
      if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
        cellSize = Math.max(extent, longestSpan, 1)
      }
      origin = [minX, minY, minZ]
      gridUsable = true
    }
  }

  if (gridUsable) {
    let insertions = 0
    for (const [index, entry] of entries.entries()) {
      const ix0 = Math.floor((entry.min[0] - origin[0]) / cellSize)
      const iy0 = Math.floor((entry.min[1] - origin[1]) / cellSize)
      const iz0 = Math.floor((entry.min[2] - origin[2]) / cellSize)
      const ix1 = Math.floor((entry.max[0] - origin[0]) / cellSize)
      const iy1 = Math.floor((entry.max[1] - origin[1]) / cellSize)
      const iz1 = Math.floor((entry.max[2] - origin[2]) / cellSize)
      const cellCount = (ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1)
      if (!Number.isFinite(cellCount) || cellCount > LOAD_ONLY_COVER_MAX_CELLS_PER_ENTRY) {
        always.push(index)
        continue
      }
      insertions += cellCount
      if (insertions > LOAD_ONLY_COVER_MAX_INSERTIONS) {
        return {
          entries,
          allIndices,
          cells: new Map(),
          always: [],
          cellSize,
          origin,
          gridUsable: false,
        }
      }
      for (let ix = ix0; ix <= ix1; ix += 1) {
        for (let iy = iy0; iy <= iy1; iy += 1) {
          for (let iz = iz0; iz <= iz1; iz += 1) {
            const key = `${String(ix)},${String(iy)},${String(iz)}`
            const bucket = cells.get(key)
            if (bucket === undefined) cells.set(key, [index])
            else bucket.push(index)
          }
        }
      }
    }
  }

  return { entries, allIndices, cells, always, cellSize, origin, gridUsable }
}

/** 查询与边包围盒（外扩 `2 × tolerance`）可能重叠的候选下标（升序 = 原插入顺序）。 */
function loadOnlyFrameCoverCandidateIndices(
  grid: LoadOnlyFrameCoverGrid,
  edge: LoadOnlySplitEdge,
  tolerance: number,
): readonly number[] {
  const start = edge.start
  const end = edge.end
  const finiteEdge =
    Number.isFinite(edge.length) &&
    edge.length > 0 &&
    Number.isFinite(tolerance) &&
    tolerance >= 0 &&
    Number.isFinite(start[0]) &&
    Number.isFinite(start[1]) &&
    Number.isFinite(start[2]) &&
    Number.isFinite(end[0]) &&
    Number.isFinite(end[1]) &&
    Number.isFinite(end[2])
  if (!grid.gridUsable || !finiteEdge) return grid.allIndices

  const pad = 2 * tolerance
  const ox = grid.origin[0]
  const oy = grid.origin[1]
  const oz = grid.origin[2]
  const ix0 = Math.floor((Math.min(start[0], end[0]) - pad - ox) / grid.cellSize)
  const iy0 = Math.floor((Math.min(start[1], end[1]) - pad - oy) / grid.cellSize)
  const iz0 = Math.floor((Math.min(start[2], end[2]) - pad - oz) / grid.cellSize)
  const ix1 = Math.floor((Math.max(start[0], end[0]) + pad - ox) / grid.cellSize)
  const iy1 = Math.floor((Math.max(start[1], end[1]) + pad - oy) / grid.cellSize)
  const iz1 = Math.floor((Math.max(start[2], end[2]) + pad - oz) / grid.cellSize)
  const cellCount = (ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1)
  if (!Number.isFinite(cellCount) || !(cellCount > 0) || cellCount > LOAD_ONLY_COVER_MAX_QUERY_CELLS) {
    return grid.allIndices
  }

  const selected = new Set<number>()
  for (const index of grid.always) selected.add(index)
  for (let ix = ix0; ix <= ix1; ix += 1) {
    for (let iy = iy0; iy <= iy1; iy += 1) {
      for (let iz = iz0; iz <= iz1; iz += 1) {
        const bucket = grid.cells.get(`${String(ix)},${String(iy)},${String(iz)}`)
        if (bucket === undefined) continue
        for (const candidate of bucket) selected.add(candidate)
      }
    }
  }
  return [...selected].sort((left, right) => left - right)
}

/** 与原先 `addEdgeSplits` 内联 `project` 完全相同的算术顺序（不每次分配闭包）。 */
function projectParamOnLoadOnlyEdge(
  point: Point3,
  edge: LoadOnlySplitEdge,
  tolerance: number,
  tTolerance: number,
): number | undefined {
  const dx = point[0] - edge.start[0]
  const dy = point[1] - edge.start[1]
  const dz = point[2] - edge.start[2]
  const along = dx * edge.axis[0] + dy * edge.axis[1] + dz * edge.axis[2]
  const perpendicularDistance = Math.hypot(
    dx - along * edge.axis[0],
    dy - along * edge.axis[1],
    dz - along * edge.axis[2],
  )
  if (perpendicularDistance > tolerance) return undefined
  const t = along / edge.length
  if (t < -tTolerance || t > 1 + tTolerance) return undefined
  return t
}

/** 按角点顺序造边；退化（零长度 / 非有限）返回 `undefined`（由其它校验项报错）。 */
function loadOnlyFaceEdges(corners: readonly Point3[]): readonly LoadOnlySplitEdge[] | undefined {
  const count = corners.length
  if (count !== 3 && count !== 4) return undefined
  const edges: LoadOnlySplitEdge[] = []
  for (let index = 0; index < count; index += 1) {
    const start = corners[index]
    const end = corners[(index + 1) % count]
    if (start === undefined || end === undefined) return undefined
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const dz = end[2] - start[2]
    const length = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(length) || length <= 0) return undefined
    edges.push({ start, end, length, axis: [dx / length, dy / length, dz / length] })
  }
  return edges
}

/**
 * 单向（`distribution:'one-way'`）虚面各边的内部折点参数。
 *
 * 必须与 `derive.ts` 的 `oneWayTransferProfiles` 同口径：沿面局部 1 轴（`u`）
 * 的条带法会在**其它角点的局部 `v` 坐标落在该边 `v` 区间内**时切一个折点
 * （例如梯形长边在 t=0.75 处被切成两段）。矩形 / 部分三角形的角点 `v` 只有
 * 两个端点值，自然没有内部折点。这里复刻同一套判定：
 *  - 局部轴取 `surfacePlanarity` 的 `e1` 与 `e3 × e1`（与 derive 完全一致）；
 *  - `|Δv| ≤ 1e-12` 的边（平行于局部 `u`）不产生单向条带，跳过；
 *  - 只保留 0 < t < 1 的折点；角点 `v` 在边区间容差内（1e-12）才计入；
 *  - 四边形要求凸（派生对凹四边形显式失败）；非平面 / 退化面跳过，
 *    由派生与其它校验项报错，校验器不抢着报第二条噪音。
 *
 * @returns 每条边上的内部折点参数（按角点边顺序）；整面不可判定时 `undefined`
 */
function oneWayInternalSplitParams(
  corners: readonly Point3[],
  edges: readonly LoadOnlySplitEdge[],
): readonly (readonly number[])[] | undefined {
  const planarity = surfacePlanarity(corners)
  if (planarity === undefined) return undefined
  if (surfacePlanarityExceedsSolverTolerance(planarity)) return undefined
  const origin = corners[0]
  if (origin === undefined) return undefined
  const u = planarity.e1
  const w = planarity.e3
  const v: readonly [number, number, number] = [
    w[1] * u[2] - w[2] * u[1],
    w[2] * u[0] - w[0] * u[2],
    w[0] * u[1] - w[1] * u[0],
  ]
  const projected = corners.map((point) => {
    const dx = point[0] - origin[0]
    const dy = point[1] - origin[1]
    const dz = point[2] - origin[2]
    return [
      dx * u[0] + dy * u[1] + dz * u[2],
      dx * v[0] + dy * v[1] + dz * v[2],
    ] as const
  })
  // 凸性：与 derive.transferCorners 同一判据（四角面转角异号即非凸）。
  if (projected.length === 4) {
    const [p0, p1, p2] = corners
    if (p0 === undefined || p1 === undefined || p2 === undefined) return undefined
    const scale =
      Math.hypot(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]) *
      Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2])
    const tolerance2d = Math.max(scale, 1) * 1e-12
    let sign = 0
    for (let index = 0; index < projected.length; index += 1) {
      const a = projected[index]
      const b = projected[(index + 1) % projected.length]
      const c = projected[(index + 2) % projected.length]
      if (a === undefined || b === undefined || c === undefined) continue
      const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      if (Math.abs(turn) <= tolerance2d) continue
      const current = Math.sign(turn)
      if (sign === 0) sign = current
      else if (current !== sign) return undefined
    }
  }

  const tolerance = 1e-12
  const params: number[][] = []
  for (let edgeIndex = 0; edgeIndex < corners.length; edgeIndex += 1) {
    const edge = edges[edgeIndex]
    const start = projected[edgeIndex]
    const end = projected[(edgeIndex + 1) % projected.length]
    if (edge === undefined || start === undefined || end === undefined) {
      params.push([])
      continue
    }
    const deltaV = end[1] - start[1]
    // 平行于局部 u 的边不承担单向条带（derive 同样跳过）。
    if (Math.abs(deltaV) <= tolerance || !(edge.length > 0)) {
      params.push([])
      continue
    }
    const vMin = Math.min(start[1], end[1])
    const vMax = Math.max(start[1], end[1])
    const ts = new Set<number>()
    for (const point of projected) {
      if (point[1] < vMin - tolerance || point[1] > vMax + tolerance) continue
      const t = (point[1] - start[1]) / deltaV
      if (t > 0 && t < 1) ts.add(t)
    }
    params.push([...ts].sort((left, right) => left - right))
  }
  return params
}

/**
 * 虚面导荷（双向 / 单向）会在哪些框架构件上**切分**（构件 id 集合）。
 *
 * ## 为什么校验器也要知道
 *
 * 构件级 `segments`（沿杆长等分 N 段）与"虚面导荷按 45° 屈服线折点切段"是
 * 两种互斥的分段机制：叠加会让段数相乘、荷载图式与截面离散同时失真。
 * 本期的契约是 **fail-closed**：同时出现直接 error，不静默丢段。
 *
 * ## 为什么与 derive.ts 各写一份
 *
 * 依赖方向是 `bio-struct-model` → `bio-struct-analysis`（契约包不能反向依赖
 * 派生实现）。校验器必须在派生之前给出可操作的文档问题，因此这里只复刻
 * **判定所必需**的一段：矩形双向板的边长比 + 45° 折点、以及单向条带法
 * （含非矩形凸面）的内部折点落在哪些覆盖构件内。
 * 它与 `derive.ts` 的 `planLoadOnlySplits` 口径一致：
 *
 *  - 只看被**工况引用的样式**里的面荷载（未被引用的样式不参与派生）；
 *  - 目标为 `frames` 的双向（含旧 `auto`）矩形虚面按 45° 屈服线切分；
 *  - 显式 `one-way` 按面局部条带法切分（梯形等非矩形凸面也会有内部折点）；
 *  - 折点 ∈ {0,1} 端点不计；与端点落在结点容差内的折点也不计；
 *  - 覆盖件 = 两端都落在该边直线与线段范围内的 frame 构件。
 *
 * 非矩形双向面的一般几何（三角形形心 / 四边形最近边划分）暂未在这里复刻：
 * 原口径只覆盖矩形双向板，改动范围限制在单向补齐，避免悄悄改变既有判定。
 * 无法判定的面（非平面 / 退化 / 非凸四边形 / 角点数不为 3 或 4）在这里跳过，
 * 由派生与其它校验项显式报错，校验器不抢着报第二条噪音。与派生实际切分计划
 * 的跨包对照测试必须放在 `bio-struct-model` 侧（依赖方向：model 依赖 analysis）；
 * 本包的测试只锁定文档校验侧的判定，不包含该对照。
 *
 * @returns 会被虚面导荷折点切段的 frame 构件 id
 */
function doubleDirectionLoadOnlySplitMembers<
  TMember extends { readonly id: number; readonly kind: unknown },
>(
  members: readonly TMember[],
  patterns: readonly { readonly name?: unknown; readonly loads?: unknown }[],
  loadCases: readonly DocumentLoadCase[],
  memberPointsOf: (member: TMember) => unknown = (member) =>
    (member as unknown as DocumentMember).points,
  memberCornersOf: (member: TMember) => unknown = (member) =>
    (member as unknown as DocumentMember).corners,
): ReadonlySet<number> {
  const tolerance = NODE_SNAP_TOLERANCE
  const memberById = new Map<number, TMember>()
  for (const member of members) {
    if (Number.isInteger(member.id) && !memberById.has(member.id)) memberById.set(member.id, member)
  }

  // v4/v5 工况按**样式名**引用；重名时首个生效（与派生 indexPatterns 同口径）。
  const patternByName = new Map<string, { readonly name?: unknown; readonly loads?: unknown }>()
  for (const pattern of patterns) {
    if (!isRecord(pattern)) continue
    const name: unknown = pattern['name']
    if (typeof name !== 'string' || patternByName.has(name)) continue
    patternByName.set(name, pattern)
  }

  /**
   * 真正被工况引用、目标为 `frames`、可能切分边梁的面 id → 分配模式。
   *
   * 顶层与施工阶段的样式引用同口径；`target='shell' / 'joints'` 不切分边梁。
   * `auto` 矩形沿用旧自动单 / 双向，显式 `two-way` 即使 b/a≥2 也不退回单向；
   * 显式 `one-way` 也必须纳入——梯形等非矩形凸面按条带法会在边内部产生折点
   * （例如 t=0.75），不纳入就会出现"派生切段、校验说 segments 不冲突"。
   */
  const referencedFaces = new Map<number, Set<'auto' | 'two-way' | 'one-way'>>()
  const refSources: { readonly refs: unknown }[] = []
  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) continue
    if (Array.isArray(loadCase['loads'])) refSources.push({ refs: loadCase['loads'] })
    if (loadCase['type'] === 'staged-construction') {
      const spec: unknown = loadCase['spec']
      if (isRecord(spec) && Array.isArray(spec['stages'])) {
        for (const stage of spec['stages'] as readonly unknown[]) {
          if (isRecord(stage) && Array.isArray(stage['loads'])) {
            refSources.push({ refs: stage['loads'] })
          }
        }
      }
    }
  }
  // 同一样式被多个工况 / 施工阶段重复引用时只扫描一次：切分计划只取决于
  // 唯一被引用的虚面几何与分配模式，重复引用不应重复遍历样式内全部荷载。
  const referencedPatternNames = new Set<string>()
  for (const source of refSources) {
    for (const ref of source.refs as readonly unknown[]) {
      if (!isRecord(ref)) continue
      const patternName: unknown = ref['pattern']
      if (typeof patternName === 'string') referencedPatternNames.add(patternName)
    }
  }
  for (const patternName of referencedPatternNames) {
    const pattern = patternByName.get(patternName)
    if (pattern === undefined) continue
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) continue
    for (const load of loads) {
      if (!isRecord(load) || load['kind'] !== 'surface') continue
      const memberId: unknown = load['member']
      if (typeof memberId !== 'number' || !Number.isInteger(memberId)) continue
      const face = memberById.get(memberId)
      if (face === undefined) continue
      const transfer: unknown = load['transfer']
      // U2F 节点等效导荷直接把面压力折算成承载节点力，不切分周边梁、不走包边导荷预检（ADR-0098）。
      if (isRecord(transfer) && transfer['method'] === 'u2f') continue
      let targetFrames: boolean
      if (isRecord(transfer)) {
        targetFrames = transfer['target'] === 'frames'
      } else if (transfer === undefined) {
        targetFrames = isLoadOnlyDocumentMember(face as unknown as DocumentMember)
      } else {
        continue
      }
      if (!targetFrames) continue
      const distribution = isRecord(transfer) ? transfer['distribution'] : undefined
      const mode =
        distribution === 'two-way' ? 'two-way' : distribution === 'one-way' ? 'one-way' : 'auto'
      const modes = referencedFaces.get(memberId) ?? new Set<'auto' | 'two-way' | 'one-way'>()
      modes.add(mode)
      referencedFaces.set(memberId, modes)
    }
  }

  const split = new Set<number>()
  const frameMembers: LoadOnlyFrameCoverEntry[] = []
  for (const member of members) {
    if (!isFrameKind(member.kind)) continue
    const points: unknown = memberPointsOf(member)
    if (!Array.isArray(points) || points.length !== 2) continue
    const first: unknown = points[0]
    const last: unknown = points[1]
    if (!isPoint3(first) || !isPoint3(last)) continue
    frameMembers.push({
      id: member.id,
      points: [first, last],
      min: [Math.min(first[0], last[0]), Math.min(first[1], last[1]), Math.min(first[2], last[2])],
      max: [Math.max(first[0], last[0]), Math.max(first[1], last[1]), Math.max(first[2], last[2])],
    })
  }
  if (frameMembers.length === 0) return split
  const coverGrid = buildLoadOnlyFrameCoverGrid(frameMembers)

  /**
   * 把一条边上的内部折点参数落到**覆盖它的框架构件**上。
   *
   * 与 derive.planLoadOnlySplits 的两段判定一致：先按 `projectOnEdge` 把构件
   * 两端投到边上（垂直距离 ≤ 结点容差、参数在 [0,1] 容差内），再把折点参数
   * `t` 按构件自身的 `from→to` 映射成 `u`；落在构件端点容差内的折点会并成
   * 同一个结点，提前丢弃（否则会算出一个零长度单元）。
   */
  const addEdgeSplits = (edge: LoadOnlySplitEdge, inner: readonly number[]): void => {
    if (inner.length === 0) return
    // 空间预筛候选保持升序（原 `frameMembers` 顺序），只可能多选、由下方精确判定
    // 拒绝，不可能漏选：能通过两端 `project` 的端点必落在边包围盒外扩 2×tolerance 内。
    const indices = loadOnlyFrameCoverCandidateIndices(coverGrid, edge, tolerance)
    const tTolerance = tolerance / edge.length
    for (const index of indices) {
      const member = frameMembers[index]
      if (member === undefined) continue
      const points = member.points
      const first = points[0]
      const last = points[1]
      if (first === undefined || last === undefined) continue
      const firstParam = projectParamOnLoadOnlyEdge(first, edge, tolerance, tTolerance)
      const lastParam = projectParamOnLoadOnlyEdge(last, edge, tolerance, tTolerance)
      if (firstParam === undefined || lastParam === undefined) continue
      const from = Math.max(0, Math.min(1, firstParam))
      const to = Math.max(0, Math.min(1, lastParam))
      const span = to - from
      if (span === 0) continue
      const coveredLength = edge.length * Math.abs(span)
      const uTolerance = tolerance / coveredLength
      for (const t of inner) {
        const u = (t - from) / span
        if (u <= uTolerance || u >= 1 - uTolerance) continue
        split.add(member.id)
      }
    }
  }

  for (const [faceId, modes] of referencedFaces) {
    const face = memberById.get(faceId)
    if (face === undefined) continue
    const rawCorners: unknown = memberCornersOf(face)
    if (!Array.isArray(rawCorners)) continue
    const cornerList: unknown[] = rawCorners
    if (cornerList.length !== 3 && cornerList.length !== 4) continue
    if (!cornerList.every(isPoint3)) continue
    const corners = cornerList as readonly Point3[]
    const edges = loadOnlyFaceEdges(corners)
    if (edges === undefined) continue

    // 显式 one-way：按条带法的真实几何取内部折点。即便 face 是矩形（通常无内部
    // 折点）也走同一套判定，避免"矩形=无折点"的拍脑袋假设在梯形上失效。
    if (modes.has('one-way')) {
      const params = oneWayInternalSplitParams(corners, edges)
      if (params !== undefined) {
        for (const [index, inner] of params.entries()) {
          const edge = edges[index]
          if (edge !== undefined) addEdgeSplits(edge, inner)
        }
      }
    }

    // auto / two-way：矩形沿用 45° 屈服线；三角形与非矩形凸四边形走与 derive.twoWayTransferProfiles
    // 同源的几何折点提取，消除文档校验器与派生层在非矩形双向板上的口径分叉（ADR-0079 A-22）。
    if (!modes.has('auto') && !modes.has('two-way')) continue

    const twoWayGeneral = (): void => {
      const origin = corners[0]
      const firstEdge = edges[0]
      if (origin === undefined || firstEdge === undefined) return
      const u = firstEdge.axis
      // 平面法向 w 与面内正交轴 v
      let w: Point3 | undefined
      for (let idx = 2; idx < corners.length; idx += 1) {
        const candidate = corners[idx]
        if (candidate === undefined) continue
        const dx = candidate[0] - origin[0]
        const dy = candidate[1] - origin[1]
        const dz = candidate[2] - origin[2]
        const cx = u[1] * dz - u[2] * dy
        const cy = u[2] * dx - u[0] * dz
        const cz = u[0] * dy - u[1] * dx
        const len = Math.hypot(cx, cy, cz)
        if (len > 1e-12) {
          w = [cx / len, cy / len, cz / len]
          break
        }
      }
      if (w === undefined) return
      const v: Point3 = [
        w[1] * u[2] - w[2] * u[1],
        w[2] * u[0] - w[0] * u[2],
        w[0] * u[1] - w[1] * u[0],
      ]
      const pts2: readonly (readonly [number, number])[] = corners.map((corner) => {
        const dx = corner[0] - origin[0]
        const dy = corner[1] - origin[1]
        const dz = corner[2] - origin[2]
        return [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]] as const
      })
      if (pts2.length === 3) {
        const cx = (pts2[0]![0] + pts2[1]![0] + pts2[2]![0]) / 3
        const cy = (pts2[0]![1] + pts2[1]![1] + pts2[2]![1]) / 3
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
          const edge = edges[edgeIndex]
          const s = pts2[edgeIndex]
          const e = pts2[(edgeIndex + 1) % 3]
          if (edge === undefined || s === undefined || e === undefined) continue
          const dx = e[0] - s[0]
          const dy = e[1] - s[1]
          const len2 = dx * dx + dy * dy
          if (!(len2 > 0)) continue
          const tG = ((cx - s[0]) * dx + (cy - s[1]) * dy) / len2
          if (tG > 1e-12 && tG < 1 - 1e-12) addEdgeSplits(edge, [tG])
        }
        return
      }
      let area2 = 0
      for (let i = 0; i < pts2.length; i += 1) {
        const a = pts2[i]!
        const b = pts2[(i + 1) % pts2.length]!
        area2 += a[0] * b[1] - a[1] * b[0]
      }
      const orient = area2 >= 0 ? 1 : -1
      const normals: (readonly [number, number])[] = pts2.map((s, i) => {
        const e = pts2[(i + 1) % pts2.length]!
        const dx = e[0] - s[0]
        const dy = e[1] - s[1]
        const len = Math.hypot(dx, dy)
        return len === 0 ? ([0, 0] as const) : ([(-dy / len) * orient, (dx / len) * orient] as const)
      })
      const clipHalf = (
        poly: readonly (readonly [number, number])[],
        a: number,
        b: number,
        c: number,
      ): (readonly [number, number])[] => {
        const out: (readonly [number, number])[] = []
        for (let i = 0; i < poly.length; i += 1) {
          const cur = poly[i]!
          const prev = poly[(i + poly.length - 1) % poly.length]!
          const cv = a * cur[0] + b * cur[1] + c
          const pv = a * prev[0] + b * prev[1] + c
          const ci = cv <= 1e-12
          const pi = pv <= 1e-12
          if (ci !== pi) {
            const denom = pv - cv
            if (Math.abs(denom) > 1e-18) {
              const f = pv / denom
              out.push([prev[0] + (cur[0] - prev[0]) * f, prev[1] + (cur[1] - prev[1]) * f] as const)
            }
          }
          if (ci) out.push(cur)
        }
        return out
      }
      for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
        const edge = edges[edgeIndex]
        const s = pts2[edgeIndex]
        const e = pts2[(edgeIndex + 1) % pts2.length]
        const nE = normals[edgeIndex]
        if (edge === undefined || s === undefined || e === undefined || nE === undefined) continue
        let cell: (readonly [number, number])[] = pts2.map((p) => [p[0], p[1]] as const)
        for (let otherIndex = 0; otherIndex < pts2.length; otherIndex += 1) {
          if (otherIndex === edgeIndex) continue
          const oS = pts2[otherIndex]!
          const nF = normals[otherIndex]!
          const a = nE[0] - nF[0]
          const b = nE[1] - nF[1]
          const c = -nE[0] * s[0] - nE[1] * s[1] + nF[0] * oS[0] + nF[1] * oS[1]
          cell = clipHalf(cell, a, b, c)
          if (cell.length === 0) break
        }
        if (cell.length < 3) continue
        const dx = e[0] - s[0]
        const dy = e[1] - s[1]
        const len2 = dx * dx + dy * dy
        if (!(len2 > 0)) continue
        const inner: number[] = []
        for (const vertex of cell) {
          const t = ((vertex[0] - s[0]) * dx + (vertex[1] - s[1]) * dy) / len2
          if (t > 1e-12 && t < 1 - 1e-12 && !inner.some((existing) => Math.abs(existing - t) <= 1e-9)) {
            inner.push(t)
          }
        }
        if (inner.length > 0) addEdgeSplits(edge, inner)
      }
    }

    if (edges.length !== 4) {
      twoWayGeneral()
      continue
    }
    const [e0, e1, e2, e3] = edges
    if (e0 === undefined || e1 === undefined || e2 === undefined || e3 === undefined) continue

    // 矩形判定 + 短边 a / 长边 b（与 derive.faceShortLongAxes 同一公式）。
    if (Math.abs(e0.length - e2.length) > tolerance || Math.abs(e1.length - e3.length) > tolerance) {
      twoWayGeneral()
      continue
    }
    const perpendicular = Math.abs(
      e0.axis[0] * e1.axis[0] + e0.axis[1] * e1.axis[1] + e0.axis[2] * e1.axis[2],
    )
    if (perpendicular > tolerance / Math.max(e0.length, e1.length)) {
      twoWayGeneral()
      continue
    }
    const pairA = (e0.length + e2.length) / 2
    const pairB = (e1.length + e3.length) / 2
    const a = Math.min(pairA, pairB)
    const b = Math.max(pairA, pairB)
    // 旧的自动单向（b/a ≥ 2）：长边均布、短边为 0，派生不切分 → 与 segments 不冲突。
    // 显式 two-way 不再自动切单向，因此即使 b/a ≥ 2 也继续检查折点。
    if (!modes.has('two-way') && b >= 2 * a) continue

    const shortEdges = pairA <= pairB ? [0, 2] : [1, 3]
    const longEdges = pairA <= pairB ? [1, 3] : [0, 2]
    for (const [index, edge] of edges.entries()) {
      // 折点参数：长边 0→peak→…→0（正方形退化为单峰）；短边一个跨中峰。
      // 与 derive.edgeLoadProfile 的 ats.slice(1, -1) 同一组内点。
      let inner: readonly number[]
      if (longEdges.includes(index)) {
        const t1 = a / (2 * b)
        const t2 = 1 - t1
        inner = t1 < t2 ? [t1, t2] : [t1]
      } else if (shortEdges.includes(index)) {
        inner = [0.5]
      } else {
        continue
      }
      addEdgeSplits(edge, inner)
    }
  }
  return split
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
interface DocumentAnalysisHeader {
  readonly analysisConfig: Record<string, unknown> | undefined
  readonly discretization: Record<string, unknown> | undefined
  readonly declaredCaseTypes: ReadonlySet<CaseType>
  readonly releaseFailClosedPath: 'nonlinear' | 'staged' | undefined
  readonly analysisType: string
}

function inspectDocumentAnalysisHeader(
  doc: Readonly<Record<string, unknown>>,
  loadCases: readonly DocumentLoadCase[],
  add: AddIssue,
): DocumentAnalysisHeader {
  // v4 的 analysisConfig 只剩**与具体分析无关**的公共设置（离散化 / 假设）：
  // 分析类型、阶数、谱、积分参数都随工况走（ADR-0024 §1）。
  const analysisConfig = isRecord(doc['analysisConfig']) ? doc['analysisConfig'] : undefined
  if (analysisConfig === undefined) {
    add(
      'document-malformed',
      '文档缺少 analysisConfig（分析设置）；离散化与假定是输入哈希的一部分，' +
        '缺失时结果不可复现。已跳过分析设置检查，其余问题仍会列出。',
      'error',
      'analysisConfig',
    )
  }
  const discretization =
    analysisConfig !== undefined && isRecord(analysisConfig['discretization'])
      ? analysisConfig['discretization']
      : undefined
  if (analysisConfig !== undefined && discretization === undefined) {
    add(
      'document-malformed',
      '文档的 analysisConfig.discretization 必须是对象；已跳过离散化检查，其余问题仍会列出。',
      'error',
      'analysisConfig.discretization',
    )
  }
  if (analysisConfig !== undefined && !isRecord(analysisConfig['assumptions'])) {
    add(
      'document-malformed',
      '文档的 analysisConfig.assumptions 必须是对象（刚性楼板 / 平截面 / 板面内刚度）；' +
        '已跳过假定检查，其余问题仍会列出。',
      'error',
      'analysisConfig.assumptions',
    )
  }
  // 构件级"非线性 / 共旋单元"检查需要模型级的代表类型：v4 里类型按工况，
  // 只要**任一**工况是非线性静力，塑性铰 / beta / offsets 的兼容性就按非线性口径查。
  const declaredCaseTypes = new Set<CaseType>()
  /**
   * 会把端部释放 fail-closed 的路径（按**实际求解路径**判，不按工况 type 一刀切）：
   *  - 共旋单元：`solution: 'standard'` 的 nonlinear-static 与 arc-length；
   *  - 施工阶段：staged 建模器没有铰参数。
   *
   * P-Δ（`solution: 'p-delta'`）与位移控制用的是**线性 frame3d**，释放入口存在；
   * 混合释放由内核 fail-closed（IR 层也有对应说明），文档层不重复拒绝。
   */
  let releaseFailClosedPath: 'nonlinear' | 'staged' | undefined
  for (const loadCase of loadCases) {
    const type: unknown = loadCase['type']
    if (!includesValue(CASE_TYPES, type)) continue
    declaredCaseTypes.add(type)
    if (type === 'staged-construction') {
      releaseFailClosedPath = 'staged'
      continue
    }
    try {
      // 断言说明：上面已确认 type 是合法 CaseType；这里只读 type/solution，
      // spec 的完整形状由本函数后面的工况参数检查负责。畸形 spec 会抛，
      // 落到 catch——不猜"多半是 linear"，静默放行释放才是危险方向。
      const path = caseAnalysisType(loadCase as unknown as AnalysisCase)
      if (
        (path === 'nonlinear-static' || path === 'arc-length') &&
        releaseFailClosedPath === undefined
      ) {
        releaseFailClosedPath = 'nonlinear'
      }
    } catch {
      // spec 畸形：工况参数检查会报 error；这里不抢先失败。
    }
  }
  const analysisType: string =
    declaredCaseTypes.has('nonlinear-static') ? 'nonlinear-static' : 'linear'

  // ── 单位制 ──────────────────────────────────────────────────────
  if (doc['units'] !== 'SI') {
    add(
      'units-unsupported',
      `文档单位制为 ${formatScalar(doc['units'])}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级，必须先换算或迁移。',
      'error',
      'units',
    )
  }

  // ── 符号约定 ────────────────────────────────────────────────────
  const conventionsMismatch = checkConventionsMismatch(doc['conventions'])
  if (conventionsMismatch !== undefined) {
    add('conventions-mismatch', conventionsMismatch.message, conventionsMismatch.severity, 'conventions')
  }

  return {
    analysisConfig,
    discretization,
    declaredCaseTypes,
    releaseFailClosedPath,
    analysisType,
  }
}

function checkNamedDefsAndCollectNames(
  timeFunctions: readonly TimeFunction[],
  massSources: readonly MassSourceDef[],
  responseSpectra: readonly ResponseSpectrumDef[],
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[],
  add: AddIssue,
): {
  readonly timeFunctionByName: ReadonlyMap<string, TimeFunction>
  readonly massSourceNames: ReadonlySet<string>
  readonly responseSpectrumById: ReadonlyMap<number, ResponseSpectrumDef>
} {
  // ── 时程函数：id / 名字唯一 + 波形参数 ─────────────────────────────
  collectIds<TimeFunction>(
    timeFunctions,
    'time-function-duplicate',
    'time-function-id-invalid',
    '时程函数',
    add,
  )
  checkTimeFunctionDefinitions(timeFunctions, add)
  // ── 质量源：id / 名字唯一 + 荷载样式 / 附加质量引用 ─────────────────
  collectIds<MassSourceDef>(
    massSources,
    'mass-source-duplicate',
    'mass-source-id-invalid',
    '质量源',
    add,
  )
  // ── 命名反应谱：id / 名字唯一 + 点列 / 阻尼 / 单位 ─────────────────
  collectIds<ResponseSpectrumDef>(
    responseSpectra,
    'response-spectrum-duplicate',
    'response-spectrum-id-invalid',
    '反应谱',
    add,
  )
  checkResponseSpectrumDefinitions(responseSpectra, add)
  // ── 工况 / 组合的**名字**唯一（v4 没有实体 id，名字就是身份键） ────
  const caseNames = new Set<string>()
  for (const [index, loadCase] of loadCases.entries()) {
    const name: unknown = loadCase['name']
    if (typeof name !== 'string' || name.trim().length === 0) {
      add(
        'case-name-invalid',
        `loadCases[${index}].name 必须是非空字符串（实际 ${describeValue(name)}）；` +
          '工况名是依赖图、组合与结果的索引键，不能缺。',
        'error',
        `loadCases[${index}]`,
      )
      continue
    }
    if (caseNames.has(name)) {
      add(
        'case-name-duplicate',
        `荷载工况名 ${JSON.stringify(name)} 重复；工况名是结果与依赖图的键，` +
          '重名会让两条工况在求解与组合中静默合并成一条。请改名。',
        'error',
        name,
      )
    }
    caseNames.add(name)
  }
  const combinationNames = new Set<string>()
  for (const [index, combination] of loadCombinations.entries()) {
    const name: unknown = combination['name']
    if (typeof name !== 'string' || name.trim().length === 0) {
      add(
        'combination-name-invalid',
        `loadCombinations[${index}].name 必须是非空字符串（实际 ${describeValue(name)}）。`,
        'error',
        `loadCombinations[${index}]`,
      )
      continue
    }
    if (combinationNames.has(name)) {
      add(
        'combination-name-duplicate',
        `荷载组合名 ${JSON.stringify(name)} 重复；组合名是结果的索引键，重名会互相覆盖。`,
        'error',
        name,
      )
    }
    combinationNames.add(name)
    if (caseNames.has(name)) {
      add(
        'case-combination-name-clash',
        `荷载组合名 ${JSON.stringify(name)} 与一条荷载工况重名；依赖图、状态表与结果都按名字索引，` +
          '重名让"这条结果属于工况还是组合"无法判断。请改名，使两类名字不相交。',
        'error',
        name,
      )
    }
  }

  const timeFunctionByName = new Map<string, TimeFunction>()
  for (const timeFunction of timeFunctions) {
    const name: unknown = timeFunction['name']
    if (typeof name !== 'string' || name.length === 0) continue
    if (!timeFunctionByName.has(name)) timeFunctionByName.set(name, timeFunction)
  }
  const massSourceNames = new Set<string>()
  for (const massSource of massSources) {
    const name: unknown = massSource['name']
    if (typeof name === 'string' && name.length > 0) massSourceNames.add(name)
  }
  const responseSpectrumById = new Map<number, ResponseSpectrumDef>()
  for (const spectrum of responseSpectra) {
    const id: unknown = spectrum['id']
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    if (!responseSpectrumById.has(id)) responseSpectrumById.set(id, spectrum)
  }
  return { timeFunctionByName, massSourceNames, responseSpectrumById }
}

function checkPatternsAndCollectReferences(
  patterns: readonly LoadPattern[],
  loadCases: readonly DocumentLoadCase[],
  loadContext: ContentLoadContext,
  add: AddIssue,
  options?: { readonly skipLoadsMalformed?: boolean },
): {
  readonly patternIdByName: ReadonlyMap<string, number>
  readonly patternByName: ReadonlyMap<string, LoadPattern>
  readonly referencingCaseNames: ReadonlyMap<number, readonly string[]>
  readonly selfWeightPatterns: readonly LoadPattern[]
  readonly patternLoadKinds: ReadonlyMap<number, { temperature: boolean; strain: boolean; external: boolean }>
} {
  const patternIdByName = new Map<string, number>()
  for (const pattern of patterns) {
    const name: unknown = pattern['name']
    const id: unknown = pattern['id']
    if (typeof name !== 'string' || typeof id !== 'number') continue
    if (!Number.isInteger(id) || id <= 0) continue
    if (!patternIdByName.has(name)) patternIdByName.set(name, id)
  }
  const patternByName = new Map<string, LoadPattern>()
  for (const pattern of patterns) {
    const name: unknown = pattern['name']
    if (typeof name !== 'string' || name.length === 0) continue
    if (!patternByName.has(name)) patternByName.set(name, pattern)
  }
  const referencedPatternIds = new Set<number>()
  const caseReferencedPatternIds = new Set<number>()
  const referencingCaseNames = new Map<number, string[]>()
  const noteCaseReference = (refs: unknown, caseName: string): void => {
    if (!Array.isArray(refs)) return
    for (const ref of refs) {
      if (!isRecord(ref)) continue
      const patternName: unknown = ref['pattern']
      if (typeof patternName !== 'string') continue
      const patternId = patternIdByName.get(patternName)
      if (patternId === undefined) continue
      referencedPatternIds.add(patternId)
      caseReferencedPatternIds.add(patternId)
      const names = referencingCaseNames.get(patternId)
      if (names === undefined) referencingCaseNames.set(patternId, [caseName])
      else names.push(caseName)
    }
  }
  const noteStageReference = (refs: unknown): void => {
    if (!Array.isArray(refs)) return
    for (const ref of refs) {
      if (!isRecord(ref)) continue
      const patternName: unknown = ref['pattern']
      if (typeof patternName !== 'string') continue
      const patternId = patternIdByName.get(patternName)
      if (patternId !== undefined) referencedPatternIds.add(patternId)
    }
  }
  for (const loadCase of loadCases) {
    const caseName = formatScalar(loadCase['name'])
    noteCaseReference(loadCase['loads'], caseName)
    const spec: unknown = loadCase['spec']
    if (loadCase['type'] !== 'staged-construction' || !isRecord(spec)) continue
    const stages: unknown = spec['stages']
    if (!Array.isArray(stages)) continue
    for (const stage of stages) {
      if (isRecord(stage)) noteStageReference(stage['loads'])
    }
  }

  const selfWeightPatterns: LoadPattern[] = []
  const patternLoadKinds = new Map<
    number,
    { temperature: boolean; strain: boolean; external: boolean }
  >()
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
      const referencingCases = referencingCaseNames.get(pattern.id)
      const refLabels: string[] = []
      if (referencingCases !== undefined) refLabels.push(`工况 ${referencingCases.join('、')}`)
      const caseLabel = refLabels.length === 0 ? '工况 / 施工阶段' : refLabels.join('、')
      if (includesValue(NOT_IMPLEMENTED_PATTERN_KINDS, pattern.kind)) {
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
        selfWeightPatterns.push(pattern)
      }
    }

    let loads: readonly Load[]
    if (options?.skipLoadsMalformed && !Array.isArray(pattern.loads)) {
      loads = []
    } else {
      loads = arrayOf<Load>(pattern.loads, `patterns[${formatScalar(pattern.id)}].loads`, add)
      checkLoads(label, loads, loadContext, pattern.id, add)
    }

    const loadKinds = { temperature: false, strain: false, external: false }
    for (const load of loads) {
      if (!isRecord(load)) continue
      // 显式忽略的温度 / 应变荷载不参与任何工况：不要让它们把样式误判成
      // "含温度 / 含应变"，否则工况类型校验会基于并未施加的荷载报问题。
      if (load['ignored'] === true && (load.kind === 'temperature' || load.kind === 'strain')) {
        continue
      }
      if (load.kind === 'temperature') loadKinds.temperature = true
      else if (load.kind === 'strain') loadKinds.strain = true
      else if (load.kind === 'nodal' || load.kind === 'line' || load.kind === 'surface') {
        loadKinds.external = true
      }
    }
    if (Number.isInteger(pattern.id)) patternLoadKinds.set(pattern.id, loadKinds)
  }

  return {
    patternIdByName,
    patternByName,
    referencingCaseNames,
    selfWeightPatterns,
    patternLoadKinds,
  }
}

function checkMemberSurfaceBehaviorFields(
  member: Readonly<Record<string, unknown>>,
  memberId: number,
  kind: unknown,
  cornerCount: number | undefined,
  add: AddIssue,
): { readonly surfaceBehavior: typeof DEFAULT_SURFACE_BEHAVIOR | 'plate' | 'membrane' | 'none'; readonly loadOnly: boolean } {
  const rawSurface: unknown = member['surface']
  let surfaceBehavior = DEFAULT_SURFACE_BEHAVIOR
  if (rawSurface !== undefined) {
    if (!isSurfaceKind(kind)) {
      add(
        'member-surface-behavior-not-applicable',
        `构件 ${formatScalar(memberId)} 的种类是 ${formatScalar(kind)}，却给出了 surface（面的刚度行为）；` +
          'surface 只对 kind=surface 有意义。框架 / 体块没有"壳/板/膜/只导荷"这种刚度行为，' +
          '静默忽略会让用户以为行为已经生效。请删除 surface，或把 kind 改成 surface。',
        'error',
        memberId,
      )
    } else if (!isRecord(rawSurface)) {
      add(
        'member-surface-behavior-invalid',
        `构件 ${formatScalar(memberId)}（surface）的 surface 必须是对象 ` +
          '`{ behavior?: \'shell\' | \'plate\' | \'membrane\' | \'none\' }`；' +
          `实际 ${describeValue(rawSurface)}。省略 = behavior: shell。`,
        'error',
        memberId,
      )
    } else {
      const behavior: unknown = rawSurface['behavior']
      if (behavior === undefined) {
        surfaceBehavior = DEFAULT_SURFACE_BEHAVIOR
      } else if (!isSurfaceBehavior(behavior)) {
        add(
          'member-surface-behavior-unknown',
          `构件 ${formatScalar(memberId)}（surface）的 surface.behavior=` +
            `${describeValue(behavior)} 不被本程序识别；可用值：${SURFACE_BEHAVIORS.join(' / ')}` +
            '（省略 = shell）。behavior 决定面派生什么单元（或只导荷），未知值不能被静默当成默认值。',
          'error',
          memberId,
        )
        surfaceBehavior = DEFAULT_SURFACE_BEHAVIOR
      } else {
        surfaceBehavior = behavior
      }
    }
  }
  if (Object.hasOwn(member, 'behavior')) {
    const legacyBehavior = member['behavior']
    add(
      'member-behavior-removed',
      `构件 ${formatScalar(memberId)}（${formatScalar(kind)}）仍带 v4 的 behavior=` +
        `${describeValue(legacyBehavior)}；` +
        "v5 删除了该字段（load-only 并入 surface.behavior = 'none'）。" +
        '请把它改成 surface（surface.behavior = none）；v4 文档不再支持打开，静默丢弃会丢掉"只导荷"的意图。',
      'warning',
      memberId,
    )
  }
  const loadOnly = isSurfaceKind(kind) && surfaceBehavior === 'none'
  return { surfaceBehavior, loadOnly }
}

function checkSurfaceGeometryQuality(
  memberId: number,
  kind: unknown,
  corners: readonly Point3[],
  surfaceBehavior: string,
  add: AddIssue,
  includePlanarity = true,
): void {
  const quality = inspectSurface(corners, { nodeTolerance: NODE_SNAP_TOLERANCE })
  for (const pathology of quality.pathologies) {
    const code =
      pathology.code === 'duplicate-corners'
        ? 'member-corners-duplicate'
        : pathology.code === 'degenerate-area'
          ? 'member-corners-degenerate'
          : pathology.code === 'self-intersecting'
            ? 'member-corners-self-intersecting'
            : pathology.code === 'extreme-corner-angle'
              ? 'member-corners-extreme-angle'
              : 'member-corners-extreme-edge-ratio'
    add(
      code,
      `构件 ${formatScalar(memberId)}（${formatScalar(kind)}）的 ${pathology.message}`,
      pathology.severity,
      memberId,
    )
  }
  // 已经报了重复 / 零面积 / 自交时，平面度在退化几何上没有意义，不再叠加。
  if (includePlanarity && !quality.fatal && corners.length === 4) {
    const planarity = quality.planarity
    if (planarity !== undefined) {
      const purePlate = surfaceBehavior === 'plate' || surfaceBehavior === 'membrane'
      const projector = !purePlate
      if (surfacePlanarityExceedsSolverTolerance(planarity)) {
        add(
          'member-corners-non-planar',
          `构件 ${formatScalar(memberId)}（${formatScalar(kind)}）的四个 corners 不共面：` +
            `${describeSurfacePlanarity(planarity)} > ` +
            `${SURFACE_SOLVER_PLANARITY_TOLERANCE.toExponential(0)}` +
            (projector
              ? '（壳 warning 阈值，与派生 / femrs 纯板膜同口径）。' +
                (surfaceBehavior === 'none'
                  ? '只导荷面不派生单元，但导荷的四条边与 45° 屈服线按角点投影到同一平面，' +
                    '翘曲会让分配只是近似。请把四个角点放到同一工作平面。'
                  : 'femrs 的平壳按对角线叉积定法向、把结点投影到自己的局部平面，翘曲会被抹平；' +
                    '这是近似，不是曲面壳。若有意为之请确认建模假定，否则修正角点。')
              : '（纯板 / 纯膜上限，femrs 报 [INCLINED_SURFACE_NOT_SUPPORTED]）。' +
                '纯板 / 纯膜的方向约束按面法向定义，翘曲面没有单一法向，派生会报 ' +
                'surface-warped-unsupported；它们也不会像完整壳那样投影。' +
                '请改用 shell 或细分网格。'),
          projector ? 'warning' : 'error',
          memberId,
        )
      } else if (purePlate && surfacePlanarityExceedsModelingTolerance(planarity)) {
        add(
          'member-corners-non-planar',
          `构件 ${formatScalar(memberId)}（${formatScalar(kind)}）的四个 corners 不共面：` +
            `${describeSurfacePlanarity(planarity)} 超过建模容差 ` +
            `${SURFACE_MODELING_PLANARITY_TOLERANCE.toExponential(0)}，但在派生 / 内核容差 ` +
            `${SURFACE_SOLVER_PLANARITY_TOLERANCE.toExponential(0)} 之内：既有模型仍可打开、可求解；` +
            '新建或改角点会被编辑入口拒绝。请把四个角点放到同一工作平面上。',
          'warning',
          memberId,
        )
      }
    }
  }
}

function checkMemberBehavioralAttributes(
  member: DocumentMember,
  analysisType: string,
  releaseFailClosedPath: 'nonlinear' | 'staged' | undefined,
  loadOnlySplitMemberIds: ReadonlySet<number>,
  add: AddIssue,
  checkTaperStationSectionId?: (stationSectionId: unknown, label: string, memberId: number) => void,
): void {
  // ── 端部释放（releases）──────────────────────────────────────
  const memberReleaseSubject = {
    codePrefix: 'member-release',
    subject: `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）`,
  }
  const rawReleases: unknown = member.releases
  if (rawReleases !== undefined && rawReleases !== null) {
    if (!isRecord(rawReleases)) {
      add(
        'member-release-invalid',
        `${memberReleaseSubject.subject} 的 releases 必须是对象 ` +
          '`{ i?: [...], j?: [...] }`（每端 6 个可用分量 du/dv/dw/ru/rv/rw）；' +
          `实际 ${describeValue(rawReleases)}。请修正该字段，或删除它（缺省 = 两端刚接）。`,
        'error',
        member.id,
      )
    } else {
      const releasedByEnd = new Map<'i' | 'j', readonly ReleaseDof[]>()
      let hasAnyRelease = false
      for (const end of ['i', 'j'] as const) {
        const parsed = parseReleaseEnd(rawReleases[end], end, memberReleaseSubject)
        for (const issue of parsed.issues) add(issue.code, issue.message, 'error', member.id)
        releasedByEnd.set(end, parsed.dofs)
        hasAnyRelease = hasAnyRelease || parsed.present
      }
      if (hasAnyRelease && !isFrameKind(member.kind)) {
        add(
          'member-release-type-unsupported',
          `${memberReleaseSubject.subject} 带了端部释放，但该构件种类没有端部释放入口；` +
            '端部释放只支持框架（kind=frame）——面派生 shell4 或只导荷，体块派生 hex8 / tet4，' +
            '都没有"构件端部"这种语义。' +
            '静默忽略会让用户以为铰接已经生效，实际仍按刚接计算、多出本不存在的弯矩。' +
            '请删除 releases，或把 kind 改为 frame。',
          'error',
          member.id,
        )
      }
      if (hasAnyRelease && isFrameKind(member.kind)) {
        for (const issue of releaseMechanismIssues(
          releasedByEnd.get('i') ?? [],
          releasedByEnd.get('j') ?? [],
          memberReleaseSubject,
        )) {
          add(issue.code, issue.message, 'error', member.id)
        }
      }
      if (hasAnyRelease && releaseFailClosedPath !== undefined) {
        const path =
          releaseFailClosedPath === 'staged'
            ? '施工阶段分析（staged-construction）'
            : '几何非线性分析（nonlinear-static / arc-length）'
        add(
          'member-release-in-nonlinear',
          `${memberReleaseSubject.subject} 带端部释放，但本次是${path}：` +
            '共旋 / 塑性铰 / 阶段化单元都没有端部释放参数，释放会改变单元的刚体模式与' +
            '安装构形采样，内核没有表达它的地方。' +
            '请改用 linear 分析（释放可用），或把铰接处拆开——在铰的位置新增两个结点、' +
            '坐标**错开大于结点容差**（默认 1e-6 m），两结点间用 Link 单元连接。' +
            '注意：**同坐标的两个结点会被派生合并**，不能表达铰。' +
            '不会静默按刚接计算——那会多出本不存在的弯矩。',
          'error',
          member.id,
        )
      }
    }
  }

  // ── 变截面（taper）──────────────────────────────────────────
  if (member.taper !== undefined) {
    if (!isFrameKind(member.kind)) {
      add(
        'member-taper-not-applicable',
        `构件 ${formatScalar(member.id)} 的种类是 ${formatScalar(member.kind)}，却声明了 taper（变截面）；` +
          '变截面只对框架（kind=frame）有意义——面派生 shell4，没有"沿杆长变截面"，' +
          '体块按顶点给出的常刚度单元、没有变截面语义。' +
          '静默忽略这个字段会让用户以为变截面已经生效，实际整根构件仍按常截面算。' +
          '请把 kind 改成 frame，或删除 taper。',
        'error',
        member.id,
      )
    }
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

        let previousAt: number | undefined
        for (const [index, station] of stations.entries()) {
          const label = `构件 ${formatScalar(member.id)} 的 taper.stations[${formatScalar(index)}]`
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
          if (checkTaperStationSectionId !== undefined) {
            checkTaperStationSectionId(station['sectionId'], label, member.id)
          }
        }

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

  // ── 构件级细分段数（segments）───────────────────────────────────
  if (member.segments !== undefined) {
    const rawSegments: unknown = member.segments
    if (
      typeof rawSegments !== 'number' ||
      !Number.isInteger(rawSegments) ||
      rawSegments < MEMBER_SEGMENTS_MIN ||
      rawSegments > MEMBER_SEGMENTS_MAX
    ) {
      add(
        'member-segments-invalid',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 segments=${describeValue(rawSegments)} 非法：` +
          `必须是 ${formatScalar(MEMBER_SEGMENTS_MIN)}–${formatScalar(MEMBER_SEGMENTS_MAX)} 的整数` +
          '（沿杆长等分的段数）。0 / 负数 / 小数 / NaN 会让派生出的结点与单元数失去意义；' +
          '不需要细分时请删除该字段（缺省 = 1）。',
        'error',
        member.id,
      )
    } else {
      if (!isFrameKind(member.kind)) {
        add(
          'member-segments-not-applicable',
          `构件 ${formatScalar(member.id)} 的种类是 ${formatScalar(member.kind)}，却声明了 segments（构件级细分段数）；` +
            '沿杆长等分只对框架（kind=frame）有意义——面派生 shell4 或只导荷、体块是常刚度单元（几何由 vertices 决定）。' +
            '静默忽略这个字段会让用户以为细分已经生效。请把 kind 改成 frame，或删除 segments。',
          'error',
          member.id,
        )
      } else if (rawSegments > 1) {
        if (member.taper !== undefined) {
          add(
            'member-segments-taper-conflict',
            `构件 ${formatScalar(member.id)} 同时声明了 segments=${formatScalar(rawSegments)} 与 taper（变截面）：` +
              '变截面已按桩号 + taperSegments 自动细分，本期不支持再叠加构件级细分' +
              '（叠加会把段数相乘、让截面阶梯与端部释放/偏心落点错位）。' +
              '请先只保留一种：删除 segments，或删除 taper 后再用 segments 做常截面细分。',
            'error',
            member.id,
          )
        }
        if (loadOnlySplitMemberIds.has(member.id)) {
          add(
            'member-segments-load-only-split-conflict',
            `构件 ${formatScalar(member.id)} 同时声明了 segments=${formatScalar(rawSegments)}，` +
              '却参与虚面导荷切分（双向板 45° 屈服线 / 单向条带法的内部折点会把构件切成多段）：' +
              '虚面导荷已自带分段，本期不支持再叠加构件级细分' +
              '（叠加会让段数相乘、荷载折点与单元边界错位）。' +
              '请先只保留一种：删除 segments（让虚面按折点切分），' +
              '或让这块虚面改由其它构件承担导荷后再细分这根梁。',
            'error',
            member.id,
          )
        }
      }
    }
  }

  // ── 截面朝向（beta）、塑性铰与端部刚臂偏移（offsets）────────────
  const nonlinearAnalysis =
    analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  const nonlinearLabel =
    analysisType === 'arc-length'
      ? '弧长法分析（arc-length）'
      : '几何非线性分析（nonlinear-static）'
  const plasticHingeActive = checkMemberPlasticHinge(member, analysisType, add)
  if (member.beta !== undefined) {
    if (!isFrameKind(member.kind) && (member.kind as string) !== 'link') {
      add(
        'member-beta-not-applicable',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）给出了 beta（绕自身轴转角），` +
          '但只有框架与 Link 有"绕杆轴 / 局部 1 轴转"的语义；面的朝向由四个角点的顺序决定，' +
          '体块的朝向由 vertices 的结点顺序决定。' +
          '静默忽略会让用户以为截面已经转过。请改用 corners 的顺序表达朝向，或删除 beta。',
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
    } else if (
      member.beta !== 0 &&
      nonlinearAnalysis &&
      !plasticHingeActive &&
      isFrameKind(member.kind)
    ) {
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
    if (!isFrameKind(member.kind)) {
      add(
        'member-offsets-not-applicable',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）给出了 offsets（端部刚臂偏移），` +
          '但只有框架有"构件端面相对节点"的刚臂语义；静默忽略会让用户以为偏心已经生效。' +
          '请删除 offsets（面的几何与偏心由 corners 表达）。',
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
}

function checkEntityGroupIds(
  entityId: number,
  rawGroupIds: unknown,
  label: string,
  codePrefix: 'member' | 'link',
  duplicateSubjectNoun: string,
  groupById: ReadonlyMap<number, Group>,
  add: AddIssue,
): void {
  if (rawGroupIds === undefined) return
  if (!Array.isArray(rawGroupIds)) {
    add(
      `${codePrefix}-group-ids-invalid`,
      `${label} 的 groupIds=${describeValue(rawGroupIds)} 非法：必须是通用编组 id 的正整数数组；` +
        '省略 = 不属于任何通用编组。',
      'error',
      entityId,
    )
    return
  }
  const ids: number[] = []
  let broken = false
  for (const [index, candidate] of rawGroupIds.entries()) {
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate <= 0) {
      add(
        `${codePrefix}-group-ids-invalid`,
        `${label} 的 groupIds[${index}]=${describeValue(candidate)} 不是正整数：` +
          '编组 id 是文档内唯一的正整数，0 / 负数 / 小数 / 字符串都无法定位到组。',
        'error',
        entityId,
      )
      broken = true
      continue
    }
    if (ids.includes(candidate)) {
      add(
        `${codePrefix}-group-ids-duplicate`,
        `${label} 的 groupIds 里编组 ${candidate} 出现了不止一次：` +
          `成员关系是集合，重复项会让"组里有几${duplicateSubjectNoun}"被数两次。`,
        'error',
        entityId,
      )
      broken = true
      continue
    }
    ids.push(candidate)
  }
  if (broken) return
  const sorted = [...ids].sort((a, b) => a - b)
  if (sorted.some((id, index) => id !== ids[index])) {
    add(
      `${codePrefix}-group-ids-unsorted`,
      `${label} 的 groupIds 未按升序排列（${ids.join(', ')}）：` +
        '写入路径会归一成升序，手改 / 外部工具写出的非规范顺序会让等价模型出现两种 JSON。' +
        `请写成 ${sorted.join(', ')}。`,
      'error',
      entityId,
    )
  }
  for (const groupId of ids) {
    const group = groupById.get(groupId)
    if (group === undefined) {
      add(
        `${codePrefix}-group-missing`,
        `${label} 引用了不存在的通用编组 ${groupId}：` +
          `可能在删组时没有清掉${codePrefix === 'link' ? '连接' : '成员'}的 groupIds（store.removeGroup 会自动清理），` +
          '或文档被手工改过。请把该 id 从 groupIds 移除，或重建这个组。',
        'error',
        entityId,
      )
      continue
    }
    if (group.membership !== 'explicit') {
      add(
        `${codePrefix}-group-not-explicit`,
        `${label} 引用了分组 ${groupId}（${formatScalar(group.name)}），但该组的 ` +
          `membership=${describeValue(group.membership)}（缺省 = resolved，成员由特化规则派生）；` +
          '显式成员只能挂到 membership: explicit 的通用编组。请改用通用编组，' +
          '或删除这个引用。',
        'error',
        entityId,
      )
    }
  }
}

function checkGroupsAndEntityGroupIds(
  groups: readonly Group[],
  groupIds: ReadonlySet<number>,
  specializations: readonly string[],
  registries: DocumentRegistries,
  derivedNodeKeys: ReadonlySet<string>,
  members: readonly { readonly id: number; readonly kind: unknown; readonly groupIds?: unknown }[],
  links: readonly DocumentLink[],
  add: AddIssue,
): void {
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
    const membership: unknown = group.membership
    if (membership !== undefined && !isGroupMembership(membership)) {
      add(
        'group-membership-invalid',
        `分组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的 membership=${describeValue(membership)} 非法：` +
          '只接受 explicit（用户显式选择集）或 resolved（成员由特化规则派生）；' +
          '省略 = resolved（旧文档行为）。' +
          '非法值会让"成员到底存在哪里"产生两种解释。',
        'error',
        group.id,
      )
    }
    if (group.nodeRefs !== undefined) {
      checkGroupNodeRefs(group, membership, derivedNodeKeys, add)
    }
    if (membership === 'explicit') {
      if (!isRecord(group.attributes)) {
        add(
          'group-attributes-invalid',
          `显式编组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的 attributes ` +
            `必须是对象（可空），实际 ${describeValue(group.attributes)}；` +
            '通用层不解释它的字段，但必须能原样存取。',
          'error',
          group.id,
        )
      } else if (group.attributes['color'] !== undefined) {
        const color: unknown = group.attributes['color']
        if (!isGroupColor(color)) {
          add(
            'group-color-invalid',
            `显式编组 ${formatScalar(group.id)}（${formatScalar(group.name)}）的 attributes.color=` +
              `${describeValue(color)} 非法：必须是 6 位十六进制的 \`#rrggbb\`（大小写均可，例如 ` +
              '`#rrggbb` 形式）。3 位缩写 / 带 alpha 的 8 位 / 颜色名都不接受——它们会让同一份文档里的' +
              '颜色有两种序列化。颜色只影响显示（树色块 / 视口按组着色），不影响分析与结果；' +
              '请修正颜色或删除该键（删除 = 该组不参与按组着色）。',
            'error',
            group.id,
          )
        }
      }
    } else if (!spec) {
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
      const attributeSpec: ValueSpec = { type: 'object', properties: spec.attributes }
      const result = validateValue(attributeSpec, group.attributes)
      if (!result.ok) {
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

  for (const member of members) {
    if (member.kind === 'link') {
      checkEntityGroupIds(member.id, member.groupIds, `连接 ${formatScalar(member.id)}`, 'link', '条连接', groupById, add)
    } else {
      checkEntityGroupIds(member.id, member.groupIds, `构件 ${formatScalar(member.id)}`, 'member', '根', groupById, add)
    }
  }
  for (const link of links) {
    checkEntityGroupIds(link.id, link.groupIds, `连接 ${formatScalar(link.id)}`, 'link', '条连接', groupById, add)
  }
}

function checkLoadCasesCombinationsAndGravity<
  TMember extends { readonly id: number; readonly kind: unknown },
>(
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[],
  declaredCaseTypes: ReadonlySet<CaseType>,
  patternIdByName: ReadonlyMap<string, number>,
  patternByName: ReadonlyMap<string, LoadPattern>,
  patternLoadKinds: ReadonlyMap<number, { temperature: boolean; strain: boolean; external: boolean }>,
  timeFunctionByName: ReadonlyMap<string, TimeFunction>,
  massSourceNames: ReadonlySet<string>,
  responseSpectrumById: ReadonlyMap<number, ResponseSpectrumDef>,
  memberByIdForTimeSeries: ReadonlyMap<number, DocumentMember>,
  stagedMemberById: ReadonlyMap<number, DocumentMember>,
  groupByIdForStages: ReadonlyMap<number, Group>,
  memberIdsByGroup: ReadonlyMap<number, readonly number[]>,
  linkIdsByGroup: ReadonlyMap<number, readonly number[]>,
  selfWeightPatterns: readonly LoadPattern[],
  referencingCaseNames: ReadonlyMap<number, readonly string[]>,
  allMembers: readonly TMember[],
  gravityMaterialsOfMember: (member: TMember) => readonly LoadMaterialInfo[],
  add: AddIssue,
): void {
  const caseByName = new Map<string, DocumentLoadCase>()
  for (const loadCase of loadCases) {
    const name: unknown = loadCase['name']
    if (typeof name !== 'string' || name.length === 0 || caseByName.has(name)) continue
    caseByName.set(name, loadCase)
  }

  for (const loadCase of loadCases) {
    const rawName: unknown = loadCase['name']
    const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : '(未命名工况)'
    const caseLabel = `荷载工况 ${JSON.stringify(name)}`
    const subject: string = name

    const type: unknown = loadCase['type']
    if (!includesValue(CASE_TYPES, type)) {
      add(
        'case-type-unknown',
        `${caseLabel} 的类型 ${describeValue(type)} 不被本程序识别；` +
          `可用类型：${CASE_TYPES.join(' / ')}。请升级程序或修正该值。`,
        'error',
        subject,
      )
      continue
    }
    if (isNotImplementedCaseType(type)) {
      add(
        'case-type-not-implemented',
        `${caseLabel} 的类型 ${type}（${CASE_TYPE_LABELS[type]}）已声明但**尚未实现**：` +
          '文档可以保存与打开，但运行分析时会被 `validateForAnalysis` 拒绝。' +
          '请不要用它出正式结果——把"没实现"静默当成静力算，是最危险的一类错误。',
        'warning',
        subject,
      )
    }

    const rawSpec: unknown = loadCase['spec']
    if (!isRecord(rawSpec)) {
      add(
        'case-spec-missing',
        `${caseLabel} 缺少 spec（${type} 的专属参数）；每种工况类型都有必填参数，` +
          '请按该类型的 spec 补齐（例如 modal 需要 numModes / method，质量源 massSourceName 可选）。',
        'error',
        subject,
      )
    } else if (rawSpec['type'] !== type) {
      add(
        'case-spec-type-mismatch',
        `${caseLabel} 的类型是 ${type}，但 spec.type 是 ${describeValue(rawSpec['type'])}；` +
          '两处必须一致——工况类型决定求解路径，spec.type 决定读哪些参数，不一致时无法判断该信哪个。',
        'error',
        subject,
      )
    } else {
      checkCaseSpec(
        loadCase,
        rawSpec,
        caseLabel,
        subject,
        caseByName,
        massSourceNames,
        responseSpectrumById,
        add,
      )
    }

    let refCount = 0
    const rawLoads: unknown = loadCase['loads']
    if (rawLoads !== undefined) {
      if (!Array.isArray(rawLoads)) {
        add(
          'document-malformed',
          `${caseLabel} 的 loads 必须是数组（实际 ${describeValue(rawLoads)}）：` +
            '每项是 { pattern: 样式名, factor?: 系数 }；已跳过引用检查。',
          'error',
          subject,
        )
      } else {
        refCount = rawLoads.length
        const seenPatterns = new Set<string>()
        for (const [index, ref] of rawLoads.entries()) {
          checkCaseLoadRef(ref, `${caseLabel} 的 loads[${index}]`, subject, patternIdByName, add)
          if (isRecord(ref) && typeof ref['pattern'] === 'string') {
            if (seenPatterns.has(ref['pattern'])) {
              add(
                'case-pattern-duplicate',
                `${caseLabel} 重复引用样式 ${JSON.stringify(ref['pattern'])}；` +
                  '同一工况里同一批荷载会被**静默相加**，请合并成一条引用（系数相加）或删掉多余的一条。',
                'error',
                subject,
              )
            }
            seenPatterns.add(ref['pattern'])
          }
        }
      }
    }

    if (Array.isArray(rawLoads) && rawLoads.length > 0) {
      const temperaturePatterns: string[] = []
      const strainPatterns: string[] = []
      const externalPatterns: string[] = []
      for (const ref of rawLoads) {
        if (!isRecord(ref) || typeof ref['pattern'] !== 'string') continue
        const patternName = ref['pattern']
        const patternId = patternIdByName.get(patternName)
        if (patternId === undefined) continue
        const kinds = patternLoadKinds.get(patternId)
        if (kinds === undefined) continue
        if (kinds.temperature) temperaturePatterns.push(patternName)
        else if (kinds.strain) strainPatterns.push(patternName)
        else if (kinds.external) externalPatterns.push(patternName)
      }
      if (temperaturePatterns.length > 0 && externalPatterns.length > 0) {
        add(
          'case-temperature-mixed-with-forces',
          `${caseLabel} 同时引用了含温度荷载的样式（${temperaturePatterns.join('、')}）与` +
            `含结点 / 线 / 面荷载的样式（${externalPatterns.join('、')}）：` +
            '结果会同时包含温度效应与外力（线性叠加）。这通常是合法的组合，' +
            '但请确认这是本意；若要分开查看，请拆成两条工况 / 组合。',
          'warning',
          subject,
        )
      }
      if (strainPatterns.length > 0 && externalPatterns.length > 0) {
        add(
          'case-strain-mixed-with-forces',
          `${caseLabel} 同时引用了含应变荷载的样式（${strainPatterns.join('、')}）与` +
            `含结点 / 线 / 面荷载的样式（${externalPatterns.join('、')}）：` +
            '结果会同时包含初始应变（预应力）与外力（线性叠加）。这通常是合法的组合，' +
            '但请确认这是本意；若要分开查看，请拆成两条工况 / 组合。',
          'warning',
          subject,
        )
      }
    }

    const legacyFields = ['patterns', 'kind', 'gravity'].filter((field) => field in loadCase)
    if (legacyFields.length > 0) {
      add(
        'loadcase-legacy-field',
        `${caseLabel} 仍带有 v3 的 ${legacyFields.join(' / ')} 字段；v4 的工况只引用样式名（loads），` +
          '荷载、种类与自重系数都在荷载样式上。这些旧字段**不会**参与派生；' +
          '请把 patterns 改写成 loads: [{ pattern: 样式名, factor }]，并删除 kind / gravity。',
        'warning',
        subject,
      )
    }

    const rawTimeSeries: unknown = isRecord(rawSpec) ? rawSpec['loads'] : undefined
    const timeSeriesCount =
      type === 'time-history'
        ? checkDocumentTimeSeries(rawTimeSeries, caseLabel, subject, memberByIdForTimeSeries, add)
        : 0
    const declaredGroundMotion =
      type === 'time-history' && isRecord(rawSpec) && rawSpec['groundMotion'] !== undefined
    const functionInputs =
      type === 'time-history' && isRecord(rawSpec)
        ? checkTimeHistoryFunctionInputs(
            rawSpec,
            caseLabel,
            subject,
            patternByName,
            timeFunctionByName,
            add,
          )
        : undefined
    const declaredFunctionLoads = (functionInputs?.loadCount ?? 0) > 0
    const declaredFunctionGroundMotion = functionInputs?.groundMotionDeclared === true
    if (
      type === 'time-history' &&
      refCount === 0 &&
      timeSeriesCount === 0 &&
      !declaredGroundMotion &&
      !declaredFunctionLoads &&
      !declaredFunctionGroundMotion
    ) {
      add(
        'case-loads-empty',
        `${caseLabel} 是时程工况，但没有任何激励：既没有「样式 + 时程函数」的时程荷载` +
          '（spec.timeHistoryLoads）、也没有地面加速度函数（spec.groundMotionFunction）；' +
          'legacy 的 spec.loads / spec.groundMotion 也没有给。' +
          '没有外载就解不出时程响应（自由振动或全零）。请至少给一条激励。',
        'error',
        subject,
      )
    }
    if (
      type === 'time-history' &&
      refCount > 0 &&
      (timeSeriesCount > 0 ||
        declaredGroundMotion ||
        declaredFunctionLoads ||
        declaredFunctionGroundMotion)
    ) {
      add(
        'case-patterns-in-time-history',
        `${caseLabel} 同时给了静态样式引用（loads）与时程输入` +
          '（spec.loads / spec.groundMotion / spec.timeHistoryLoads / spec.groundMotionFunction）：' +
          '时程分析只按时间序列激励施加，静态样式展开出的荷载会被**忽略**' +
          '（不叠加、也不报错）。请删除 loads——新式时程荷载通过 spec.timeHistoryLoads 引用样式。',
        'warning',
        subject,
      )
    }
    if ((type === 'linear-static' || type === 'nonlinear-static') && refCount === 0) {
      add(
        'case-loads-empty',
        `${caseLabel} 没有引用任何荷载样式（loads 为空）；空工况算出来是零，` +
          '却会以"已求解"的身份出现在结果里。要么删除该工况，要么补上参与计算的样式。',
        'error',
        subject,
      )
    }

    if (type === 'staged-construction') {
      for (const other of loadCases) {
        if (other === loadCase) continue
        const otherType: unknown = other['type']
        if (otherType === 'staged-construction' || otherType === 'linear-static') continue
        // 标准 nonlinear-static 是"非线性阶段化"的类型选择器：阶段仍由
        // `staged-construction` 驱动，但 `primaryAnalysisTypeOf(fullModel)` 看到
        // 它后才会走内核 solve_staged_nonlinear。arc-length / p-delta 虽然也写在
        // nonlinear-static 工况上，但不是阶段支持的求解路径，仍按"其它分析主体"拒绝。
        let otherPath: string | undefined
        try {
          otherPath = caseAnalysisType(other as unknown as AnalysisCase)
        } catch {
          otherPath = undefined
        }
        const isStandardNonlinear = otherType === 'nonlinear-static' && otherPath === 'nonlinear-static'
        if (isStandardNonlinear) continue
        const forbidden =
          otherType === 'nonlinear-static' ||
          otherType === 'modal' ||
          otherType === 'buckling' ||
          otherType === 'time-history' ||
          otherType === 'response-spectrum'
        if (!forbidden) continue
        add(
          'stage-analysis-type-unsupported',
          `${caseLabel} 是施工阶段工况，但文档里还有 ` +
            `${String(otherType)}${otherPath === undefined || otherPath === otherType ? '' : `（${otherPath}）`} 工况；` +
            '施工阶段只能与一个标准的 nonlinear-static 工况共存（用后者选择非线性阶段，' +
            '由内核 staged 入口推进）；arc-length / p-delta 等其它分析主体与阶段混在同一个模型里，' +
            '结果归属无法解释。请把分析分开做，或删除其中一类工况。',
          'error',
          subject,
        )
        break
      }
    }

    checkCaseContinuation(loadCase, caseLabel, subject, caseByName, add)

    if (type === 'staged-construction') {
      checkStagedConstructionCase(
        loadCase,
        caseLabel,
        subject,
        stagedMemberById,
        groupByIdForStages,
        memberIdsByGroup,
        linkIdsByGroup,
        add,
      )
    }
  }

  reportContinuationCycles(loadCases, caseByName, add)

  if (selfWeightPatterns.length > 0) {
    const gravityLabels = selfWeightPatterns
      .map((pattern) => {
        const cases = referencingCaseNames.get(pattern.id) ?? []
        return (
          `${formatScalar(pattern.name)}（selfWeightMultiplier=${formatScalar(pattern.selfWeightMultiplier)}` +
          `${cases.length > 0 ? `，被工况 ${cases.join('、')} 引用` : ''}）`
        )
      })
      .join('、')
    const checkedMaterials = new Set<string | number>()
    for (const member of allMembers) {
      for (const material of gravityMaterialsOfMember(member)) {
        if (checkedMaterials.has(material.id)) continue
        checkedMaterials.add(material.id)
        if (material.density !== undefined) continue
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
  }

  for (const [index, combination] of loadCombinations.entries()) {
    const combinationName =
      typeof combination.name === 'string' && combination.name.length > 0
        ? combination.name
        : `loadCombinations[${index}]`
    const label = `荷载组合 ${JSON.stringify(combinationName)}`
    const subject: string = combinationName

    if (!includesValue(COMBINATION_KINDS, combination.kind)) {
      add(
        'combination-kind-unknown',
        `${label} 的种类 ${describeValue(combination.kind)} 不被本程序识别；` +
          `可用值：${COMBINATION_KINDS.join(' / ')}。` +
          'v4 的组合种类是**数学**种类（怎么叠加），不是规范的"基本 / 标准"分类。',
        'error',
        subject,
      )
    }

    const category: unknown = combination.category
    if (category !== undefined && !isCombinationCategory(category)) {
      add(
        'combination-category-unknown',
        `${label} 的规范类别 ${describeValue(category)} 不被本程序识别；` +
          `可用值：${COMBINATION_CATEGORIES.join(' / ')}（或省略表示未分类）。` +
          '规范类别与叠加方式是两件事：前者是"基本/标准/频遇/准永久/其它"，后者是"怎么相加"。',
        'error',
        subject,
      )
    }

    const responseSpectrumRule: unknown = combination.responseSpectrumRule
    if (
      responseSpectrumRule !== undefined &&
      !isCombinationResponseSpectrumRule(responseSpectrumRule)
    ) {
      add(
        'combination-response-spectrum-rule-unknown',
        `${label} 的 responseSpectrumRule=${describeValue(responseSpectrumRule)} 不被本程序识别；` +
          '可用值：linear-sum-abs（缺省，L1 幅值和）/ srss / srss-0.85（双向 0.85 SRSS，' +
          '要求恰好两个单水平方向 RSA 来源）。省略即保持既有 L1 行为。',
        'error',
        subject,
      )
    }

    const factors: unknown = combination.factors
    if (!isRecord(factors)) {
      add(
        'combination-factors-malformed',
        `${label} 的 factors 必须是"工况名 → 系数"的对象（实际 ${describeValue(factors)}）；` +
          '至少一项，否则组合算出来是零。',
        'error',
        subject,
      )
      continue
    }
    const entries = Object.entries(factors)
    if (entries.length === 0) {
      add(
        'combination-factors-empty',
        `${label} 的 factors 是空对象；空组合会在结果里静默消失（或以全零出现）。` +
          '请至少给一条工况，或删除该组合。',
        'error',
        subject,
      )
    }
    for (const [caseName, factor] of entries) {
      const referenced = caseByName.get(caseName)
      if (referenced === undefined) {
        add(
          'combination-case-missing',
          `${label} 引用了不存在的荷载工况 ${JSON.stringify(caseName)}；` +
            `组合按工况名绑定，现有可能的工况：${
              [...caseByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'
            }。请修正或删除该项。`,
          'error',
          subject,
        )
        continue
      }
      if (!isFiniteNumber(factor)) {
        add(
          'combination-factor-invalid',
          `${label} 对工况 ${JSON.stringify(caseName)} 的系数 ${describeValue(factor)} 不是有限数值；` +
            'NaN / Infinity 会让整条组合结果失效。',
          'error',
          subject,
        )
      }

      const referencedType = referenced.type
      // ADR-0075：当前只允许 RSA 参与 linear-add。absolute-add / envelope / srss
      // 引用 RSA 的语义未定义，显式 error，避免导出看似合理却无定义的包络。
      if (referencedType === 'response-spectrum' && combination.kind !== 'linear-add') {
        add(
          'combination-response-spectrum-not-linear-add',
          `${label} 是 ${combination.kind}，但引用了反应谱工况 ${JSON.stringify(caseName)}：` +
            '当前只允许反应谱参与 linear-add 组合（min = S − R、max = S + R）；' +
            'absolute-add / envelope / srss 引用 RSA 的语义尚未定义。' +
            '请改用 linear-add，或从该组合里移除反应谱工况。',
          'error',
          subject,
        )
      }
      if (
        combination.kind === 'linear-add' &&
        (referencedType === 'nonlinear-static' || referencedType === 'time-history')
      ) {
        add(
          'combination-linear-add-nonlinear',
          `${label} 是 linear-add（线性叠加），但引用了${CASE_TYPE_LABELS[referencedType]}工况 ` +
            `${JSON.stringify(caseName)}；非线性 / 时程结果不能按系数叠加——叠加在物理上无效。` +
            '请改用 envelope / absolute-add 取包络，或把两个工况改写成串联（continuesFrom）。',
          'error',
          subject,
        )
      }
      if (
        combination.kind === 'srss' &&
        referencedType !== 'modal' &&
        referencedType !== 'response-spectrum'
      ) {
        add(
          'combination-srss-non-conservative',
          `${label} 是 srss（平方和开方），但引用了${CASE_TYPE_LABELS[referencedType]}工况 ` +
            `${JSON.stringify(caseName)}；srss 只对模态结果有意义，` +
            '对静力工况取平方和会得到没有物理意义的数。请改用 linear-add / envelope，或改引用模态工况。',
          'error',
          subject,
        )
      }
    }

    // 组合级 RSA 合成规则：枚举已在上方报过；其余（kind / 无 RSA / 0.85 的
    // 来源数与方向）用共享判定，与 IR 校验、store 写入口和运行时同口径。
    if (
      responseSpectrumRule === undefined ||
      isCombinationResponseSpectrumRule(responseSpectrumRule)
    ) {
      const spectrumSources = entries.flatMap(([caseName, factor]) => {
        const referenced = caseByName.get(caseName)
        if (referenced === undefined || referenced.type !== 'response-spectrum') return []
        return [
          {
            name: caseName,
            ...(typeof factor === 'number' ? { factor } : {}),
            directions: documentResponseSpectrumCaseDirections(referenced.spec),
          },
        ]
      })
      for (const issue of responseSpectrumRuleIssues(
        combinationName,
        combination.kind,
        responseSpectrumRule,
        spectrumSources,
      )) {
        add(issue.code, issue.message, 'error', subject)
      }
    }
  }
}

function checkDocumentConfigAndSpecializations(
  analysisConfig: Record<string, unknown> | undefined,
  discretization: Record<string, unknown> | undefined,
  loadCases: readonly DocumentLoadCase[],
  specializations: readonly string[],
  registries: DocumentRegistries,
  add: AddIssue,
): void {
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

  if (discretization !== undefined) {
    if (Object.hasOwn(discretization, 'segmentsPerMember')) {
      add(
        'analysis-segments-per-member-removed',
        `离散化设置 segmentsPerMember=${describeValue(discretization['segmentsPerMember'])} ` +
          '已从 v5 删除：构件细分将是**构件级**设置（后续任务实现），模型级字段既不生效、' +
          '也不参与派生或 inputHash。请删除该键。',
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
    const assumptions = analysisConfig['assumptions']
    if (isRecord(assumptions) && assumptions['rigidDiaphragm'] === true) {
      const hasStaged = loadCases.some((loadCase) => loadCase.type === 'staged-construction')
      if (hasStaged) {
        add(
          'stage-with-rigid-diaphragm',
          '文档既有施工阶段、又开了 analysisConfig.assumptions.rigidDiaphragm；' +
            '刚性隔板（MPC）只能在楼板浇筑之后生效，活动集必须随阶段变化，' +
            '而内核当前没有实现它。请关闭 rigidDiaphragm，或删除施工阶段。',
          'error',
          'analysisConfig.assumptions.rigidDiaphragm',
        )
      }
    }
    if (isRecord(assumptions)) {
      for (const key of ['rigidDiaphragm', 'planeSection', 'slabInplaneStiffness'] as const) {
        if (typeof assumptions[key] !== 'boolean') {
          add(
            'analysis-assumptions-invalid',
            `分析假定 assumptions.${key}=${describeValue(assumptions[key])} 必须是布尔值；` +
              '假定是结论的一部分，缺失时无法写进计算书。',
            'error',
            `analysisConfig.assumptions.${key}`,
          )
        }
      }
    }
  }
}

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

  // ── 格式版本：v6 校验器只认**坐标形状合同的版本号** ─────────────────
  // 打开路径已只接受当前版本 v10（v9 经迁移入口升级，v8 及更早拒绝）；
  // 这里的 v6 形状是**内存里的中间形状**（v7 → 只读投影、最小模型构造），
  // 不来自文件。校验器不做迁移，保持纯只读；格式不对就直接返回。
  if (doc.formatVersion !== FORMAT_VERSION_COORDINATE) {
    add(
      'format-version-unsupported',
      `文档格式版本 ${formatScalar(doc.formatVersion)} 不受支持（坐标中间形状只认 v${FORMAT_VERSION_COORDINATE}）。` +
        `持久化文件打开路径只接受 v${FORMAT_VERSION}（ADR-0021），` +
        `v9 需经迁移入口升级到 v${FORMAT_VERSION}，v8 及更早版本已不再支持打开。`,
      'error',
      'formatVersion',
    )
    return report()
  }

  // ── 顶层容器：缺字段报 document-malformed 后继续，其余问题照样列出 ──
  const members = arrayOf<DocumentMember>(doc.members, 'members', add)
  // 框架截面与面截面是**两个独立集合**（ADR-0045）：缺失/非数组各自报
  // document-malformed 后继续，其余问题照样列出。
  const frameSections = arrayOf<FrameSectionDef>(doc.frameSections, 'frameSections', add)
  const surfaceSections = arrayOf<SurfaceSectionDef>(doc.surfaceSections, 'surfaceSections', add)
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
  // `rigidLinks` 同样是**可选**字段（P5.2 / ADR-0040）：缺省 = 没有刚性连接，
  // 旧文档逐位不变；显式给了 `null` / 标量仍是坏数据。与 links 同口径保留
  // **未过滤**原始条目，让 checkRigidLinks 对 `null` / 字符串报 `rigid-link-malformed`。
  const rawRigidLinks =
    doc.rigidLinks === undefined ? [] : arrayOf<unknown>(doc.rigidLinks, 'rigidLinks', add)
  const rigidLinks = rawRigidLinks.filter((link): link is DocumentRigidLink => isRecord(link))
  // `isolatedNodes` 同样是**可选**字段；显式给了 `null` / 标量仍是坏数据。
  // 这里不用 `arrayOf`：它的元素契约是"对象"，而本字段的元素是 `[x,y,z]` 数组，
  // 交给 checkIsolatedNodes 逐条报 `node-malformed` 才能指出是第几条坏。
  let rawIsolatedNodes: readonly unknown[] = []
  if (doc.isolatedNodes !== undefined) {
    if (Array.isArray(doc.isolatedNodes)) {
      rawIsolatedNodes = doc.isolatedNodes
    } else {
      add(
        'document-malformed',
        `文档字段 isolatedNodes 必须是孤立结点坐标数组（每个 [x, y, z]，米），` +
          `实际 ${describeValue(doc.isolatedNodes)}；已跳过该字段，其余问题仍会列出。`,
        'error',
        'isolatedNodes',
      )
    }
  }
  const patterns = arrayOf<LoadPattern>(doc.patterns, 'patterns', add)
  // `timeFunctions` 是**可选**字段（本字段引入之前的文档没有它）：缺省 = 没有
  // 时程函数，旧文档的 legacy 内联波形照常可算。显式给了非数组仍是坏数据。
  const timeFunctions =
    doc.timeFunctions === undefined
      ? []
      : arrayOf<TimeFunction>(doc.timeFunctions, 'timeFunctions', add)
  // `massSources` 同样是**可选**字段：旧文档没有它，缺省 = 只有材料密度质量。
  const massSources =
    doc.massSources === undefined
      ? []
      : arrayOf<MassSourceDef>(doc.massSources, 'massSources', add)
  // `responseSpectra` 同样是**可选**字段：缺省 = 没有命名谱；v7 只接受
  // `spec.spectrumId` 引用，legacy 内联谱由 v8 校验器显式拒绝。
  const responseSpectra =
    doc.responseSpectra === undefined
      ? []
      : arrayOf<ResponseSpectrumDef>(doc.responseSpectra, 'responseSpectra', add)
  const loadCases = arrayOf<DocumentLoadCase>(doc.loadCases, 'loadCases', add)
  const loadCombinations = arrayOf<DocumentLoadCombination>(
    doc.loadCombinations,
    'loadCombinations',
    add,
  )
  const specializations = stringArray(doc.specializations, 'specializations', add)
  const {
    analysisConfig,
    discretization,
    declaredCaseTypes,
    releaseFailClosedPath,
    analysisType,
  } = inspectDocumentAnalysisHeader(doc as unknown as Record<string, unknown>, loadCases, add)

  // ── id 高水位线 ─────────────────────────────────────────────────
  const maxId = maxEntityId([
    members,
    frameSections,
    surfaceSections,
    materials,
    groups,
    supports,
    links,
    patterns,
    timeFunctions,
    massSources,
    responseSpectra,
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
  // 两类截面**共享 id 空间**：`sectionId` 只有一个数字，分不开框架/面，
  // 所以重复检查必须跨越两个集合（ADR-0045）。同一个数字在两类里各出现一次
  // 也报 `section-duplicate` —— 否则构件引用指向哪一条无法判断。
  const frameSectionIds = collectIds<FrameSectionDef>(
    frameSections,
    'section-duplicate',
    'section-id-invalid',
    '框架截面',
    add,
  )
  const sectionIds = new Set<number>(frameSectionIds)
  const surfaceSectionIds = new Set<number>()
  for (const [index, surfaceSection] of surfaceSections.entries()) {
    const id: unknown = surfaceSection['id']
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      add(
        'section-id-invalid',
        `面截面[${index}] 的 id=${describeValue(id)} 不是正整数；` +
          '截面 id 跨框架/面两类共享，删除不复用。',
        'error',
        typeof id === 'number' ? id : `surfaceSections[${index}]`,
      )
      continue
    }
    if (sectionIds.has(id)) {
      add(
        'section-duplicate',
        `截面 id ${id} 在 frameSections 与 surfaceSections（或面截面内部）重复；` +
          '两类截面共享 id 空间，同一个数字只能属于一条定义，否则构件的 sectionId 无法判断指向哪一条。',
        'error',
        id,
      )
      continue
    }
    sectionIds.add(id)
    surfaceSectionIds.add(id)
  }
  const materialIds = collectIds<MaterialDef>(
    materials,
    'material-duplicate',
    'material-id-invalid',
    '材料',
    add,
  )
  const groupIds = collectIds<Group>(groups, 'group-duplicate', 'group-id-invalid', '分组', add)
  collectIds<Support>(supports, 'support-duplicate', 'support-id-invalid', '支座', add)
  collectIds<LoadPattern>(
    patterns,
    'pattern-duplicate',
    'pattern-id-invalid',
    '荷载样式',
    add,
  )
  const { timeFunctionByName, massSourceNames, responseSpectrumById } =
    checkNamedDefsAndCollectNames(
      timeFunctions,
      massSources,
      responseSpectra,
      loadCases,
      loadCombinations,
      add,
    )
  // Link 与其它实体共用文档级 `nextId`，但**按集合分别查重**——与构件/截面/材料
  // 的既有 id 空间约定一致：引用字段本身带类型（`member` / `sectionId` / Link id
  // 不会出现在同一个字段里），跨类同号不造成引用歧义。
  collectIds<DocumentLink>(links, 'link-duplicate', 'link-id-invalid', 'Link', add)
  collectIds<DocumentRigidLink>(
    rigidLinks,
    'rigid-link-duplicate',
    'rigid-link-id-invalid',
    '刚性连接',
    add,
  )

  const materialById = new Map<number, MaterialDef>()
  for (const material of materials) materialById.set(material.id, material)
  const memberById = new Map<number, DocumentMember>()
  for (const member of members) memberById.set(member.id, member)

  // ── 显式编组（ADR-0035）：施工阶段按组激活 / 拆除的展开依据 ─────────
  //
  // 成员关系只存构件一侧（`DocumentMember.groupIds`），这里按"当前文档"算一份
  // 组 → 成员的反向索引，供阶段校验展开。它是**校验期视图**，不写回文档、不
  // 另存第二份真值；派生层会用同一份 `member.groupIds` 再展开一次（ADR-0036）。
  const groupByIdForStages = new Map<number, Group>()
  for (const group of groups) {
    if (!isRecord(group)) continue
    const id: unknown = group.id
    if (typeof id !== 'number' || !Number.isInteger(id)) continue
    groupByIdForStages.set(id, group)
  }
  const memberIdsByGroup = new Map<number, number[]>()
  for (const member of members) {
    if (!isRecord(member)) continue
    const rawGroupIds: unknown = member.groupIds
    if (!Array.isArray(rawGroupIds)) continue
    const memberId: unknown = member.id
    if (typeof memberId !== 'number' || !Number.isInteger(memberId)) continue
    for (const groupId of rawGroupIds) {
      if (typeof groupId !== 'number' || !Number.isInteger(groupId)) continue
      const list = memberIdsByGroup.get(groupId)
      if (list === undefined) memberIdsByGroup.set(groupId, [memberId])
      else list.push(memberId)
    }
  }
  // 连接一侧同构（P7.4）：成员关系同样只存对象侧，这里算一份反向索引供
  // 阶段校验点名"这个组还含几条连接"。只用于校验报告，不写回文档。
  const linkIdsByGroup = new Map<number, number[]>()
  for (const link of links) {
    if (!isRecord(link)) continue
    const rawGroupIds: unknown = link.groupIds
    if (!Array.isArray(rawGroupIds)) continue
    const linkId: unknown = link.id
    if (typeof linkId !== 'number' || !Number.isInteger(linkId)) continue
    for (const groupId of rawGroupIds) {
      if (typeof groupId !== 'number' || !Number.isInteger(groupId)) continue
      const list = linkIdsByGroup.get(groupId)
      if (list === undefined) linkIdsByGroup.set(groupId, [linkId])
      else list.push(linkId)
    }
  }
  // 派生结点锚点集合（nodeRefs 的悬空判据）：文档几何里所有可能形成结点
  // 的坐标，加上孤立结点锚点。
  //
  // 刻意**不**包含变截面 / 构件细分 / 双向板导荷切分等在派生期插值出来的
  // 中间结点：那些结点在文档里没有坐标可引用，属于"派生内部构造"。这也是
  // 误报**过宽**而不是过窄的方向吗？——不，它会让"引用一个中间结点"报
  // 悬空。但界面能选中的结点行也只来自同一份文档几何（P7.4 的口径），
  // 用户没有入口写出这种引用；写出来只可能是手改文档，报悬空并给出改法
  // 比静默接受更安全。
  const derivedNodeKeys = new Set<string>()
  const collectDerivedKeys = (point: unknown): void => {
    if (isPoint3(point)) derivedNodeKeys.add(nodeKey(point))
  }
  for (const member of members) {
    if (!isRecord(member)) continue
    for (const point of Array.isArray(member.points) ? member.points : []) collectDerivedKeys(point)
    for (const point of Array.isArray(member.corners) ? member.corners : []) collectDerivedKeys(point)
    if (member.kind === 'solid') {
      for (const point of Array.isArray(member.vertices) ? member.vertices : []) {
        collectDerivedKeys(point)
      }
    }
  }
  for (const link of links) {
    if (!isRecord(link)) continue
    for (const point of Array.isArray(link.positions) ? link.positions : []) collectDerivedKeys(point)
  }
  for (const rigidLink of rigidLinks) {
    if (!isRecord(rigidLink)) continue
    for (const point of Array.isArray(rigidLink.positions) ? rigidLink.positions : []) {
      collectDerivedKeys(point)
    }
  }
  for (const point of rawIsolatedNodes) collectDerivedKeys(point)

  const loadContext: ContentLoadContext = {
    memberIds,
    memberById,
    resolveThermalMaterials: (memberId) => {
      const member = memberById.get(memberId)
      if (member === undefined || member.materialId === undefined) return []
      const material = materialById.get(member.materialId)
      return material === undefined ? [] : [material]
    },
    solidVertexCountOf: (member) =>
      Array.isArray(member.vertices) ? member.vertices.length : undefined,
  }
  const patternByNamePreliminary = new Map<string, LoadPattern>()
  for (const pattern of patterns) {
    const name: unknown = pattern['name']
    if (typeof name === 'string' && name.length > 0 && !patternByNamePreliminary.has(name)) {
      patternByNamePreliminary.set(name, pattern)
    }
  }
  checkMassSourceDefinitions(massSources, patternByNamePreliminary, add)
  const {
    patternIdByName,
    patternByName,
    referencingCaseNames,
    selfWeightPatterns,
    patternLoadKinds,
  } = checkPatternsAndCollectReferences(patterns, loadCases, loadContext, add)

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
      if (!isFiniteNumber(material.density) || material.density < 0) {
        add(
          'material-density-invalid',
          `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的密度 density=${formatScalar(material.density)} ` +
            '必须是非负数（kg/m³）；0 表示显式无质量 / 无自重，负值会让自重反向。',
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
    // P5.2b：J2 本构参数。**给出时才校验**——普通弹性材料不需要 fy，
    // 否则所有材料都被迫提供与自身分析无关的参数。
    if (material.fy !== undefined && (!isFiniteNumber(material.fy) || material.fy <= 0)) {
      add(
        'material-fy-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的屈服强度 ` +
          `fy=${formatScalar(material.fy)} 必须是正的有限数（Pa）；J2 材料非线性用它作为` +
          '初始屈服面。不想做材料非线性分析时请删除该字段（不填不会强制）。',
        'error',
        material.id,
      )
    }
    if (
      material.hardening !== undefined &&
      (!isFiniteNumber(material.hardening) || material.hardening < 0)
    ) {
      add(
        'material-hardening-invalid',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）的等向硬化模量 ` +
          `hardening=${formatScalar(material.hardening)} 必须是有限的非负数（Pa）；` +
          '缺省 0 = 理想塑性。负硬化会让屈服面随塑性应变收缩（软化），本期未定义。',
        'error',
        material.id,
      )
    }
    if (
      material.fy === undefined &&
      material.hardening !== undefined &&
      material.hardening > 0
    ) {
      add(
        'material-hardening-without-fy',
        `材料 ${formatScalar(material.name)}（id ${formatScalar(material.id)}）给了硬化模量 ` +
          `hardening=${formatScalar(material.hardening)} 却没有屈服强度 fy：` +
          '屈服面 q ≤ fy + H·εp 没有起点，J2 单元无法构造。请补 fy，或删除 hardening。',
        'warning',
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
      if (sameLegacyMaterialPhysics(firstMaterial, material)) continue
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

  // ── 截面：两套独立校验（框架截面 / 面截面，ADR-0045）──────────────
  // 拆成两个集合后，用途由**存放位置**决定：没有 `kind`，也没有"按引用推断"。
  // 这正是本任务的目的——编辑期把面截面挂到框架构件上是**类型/端点拒绝**的，
  // 不会等到求解才失败。
  //
  // 这里仍然要知道"哪些面截面被参与刚度的面引用"：只导荷面（behavior = none）
  // 不派生单元、不需要厚度，其余面（shell/plate/membrane）必须有正厚度。
  const structuralSurfaceSectionIds = new Set<number>()
  for (const member of members) {
    if (typeof member.sectionId !== 'number') continue
    if (!isSurfaceKind(member.kind)) continue
    // 未知 behavior 会在构件循环里报 error；这里保守地按 shell 要求厚度，
    // 免得"坏 behavior 恰好绕过了只有面才需要的检查"。
    if (surfaceBehaviorOf(member) !== 'none') structuralSurfaceSectionIds.add(member.sectionId)
  }

  // ── 框架截面：形状 / 参数 / 主轴转角 / 特性 ───────────────────────
  // 校验器**不调用** compute：compute 遇到几何矛盾会抛错，而本函数承诺不抛异常。
  // 这里只查"公式能不能拿到参数"（形状已知、必填项齐全且为正），
  // 几何自相矛盾（如腹板净高 ≤ 0）留给派生显式失败——那时才知道具体是什么形状。
  for (const section of frameSections) {
    const label = `框架截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）`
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
    // 有 properties 时形状只是个标签：派生走显式特性、不看参数。这种文档仍然能算，
    // 所以未知形状只报 warning；没有 properties 时未知形状等于"这条截面算不出来"，
    // 必须是 error，否则用户拿着一个"校验通过"的文档在求解时才炸。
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
            : '没有 properties 时无法按形状计算截面特性（A/Iu/Iv/J），派生会失败；请改正形状或直接给出 properties。'),
        computable ? 'warning' : 'error',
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
        const missing = Object.entries(spec.params)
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
        // 框架截面只认形状参数表里的键。`thickness` 是面截面的口径，
        // 出现在这里说明用户把面截面该有的数据填到了框架截面——提醒他改集合。
        const unknown = Object.keys(params).filter((key) => !Object.hasOwn(spec.params, key))
        if (unknown.length > 0) {
          add(
            'section-params-unknown',
            `${label} 的 params 里有形状 ${spec.kind} 不认识的键：${unknown.join(' / ')}；` +
              `该形状可用参数：${Object.keys(spec.params).join(' / ')}。` +
              (unknown.includes(SHELL_THICKNESS_PARAM)
                ? '若这是面构件用的厚度，请新建一条**面截面**（surfaceSections）并把构件改指向它。'
                : '拼错的键会被公式忽略（然后以"缺必需参数"报出来），请对照参数表改正。'),
            'warning',
            section.id,
          )
        }
      }

      // 轮廓只对"按形状算特性"有意义。
      if (spec.kind === 'polygon') {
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
          '斜主轴组合截面（例如非对称 SRC）的换算需要同时给惯性积 Ivw，本期不支持；' +
          '请改用 FrameSectionDef.properties 直接给出按几何轴折算后的 A/Iv/Iw/J。',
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
          '缺失或不是正数；给出 properties 时 A/Iv/Iw/J 必须齐全且 > 0，' +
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

  // ── 面截面：只有厚度口径 ────────────────────────────────────────
  // 面截面没有形状、没有 properties、没有主轴：派生只读 `params.thickness`
  // （膜刚度 E·t、弯曲刚度 E·t³/(12(1−ν²))）。这里不查任何形状参数——那不是
  // "可选"，而是**不属于面截面**（ADR-0045）。
  for (const section of surfaceSections) {
    const label = `面截面 ${formatScalar(section.name)}（id ${formatScalar(section.id)}）`
    const originIssue = originProblem(section.origin)
    if (originIssue !== undefined) {
      add(
        'section-origin-invalid',
        `${label} 的 origin 不合法：` +
          `${originIssue}；该来源会被当成无来源，ADR-0019 的溯源与去重会被静默绕过。`,
        'warning',
        section.id,
      )
    }

    const params: unknown = section.params
    const structural = structuralSurfaceSectionIds.has(section.id)
    if (!isRecord(params)) {
      // 只导荷面不派生单元、不需要厚度；其余面缺 params 等于没有厚度。
      if (structural) {
        add(
          'section-thickness-missing',
          `${label} 的 params 不是对象（实际 ${describeValue(section.params)}），取不到壳厚度；` +
            `参与刚度的面截面需要 params.${SHELL_THICKNESS_PARAM}（米）。`,
          'error',
          section.id,
        )
      } else {
        add(
          'section-params-invalid',
          `${label} 的 params 必须是对象（面截面只认 ${SHELL_THICKNESS_PARAM}，单位米）。`,
          'error',
          section.id,
        )
      }
      continue
    }

    const thickness = params[SHELL_THICKNESS_PARAM]
    if (thickness === undefined) {
      // 只有**参与刚度**的面才必须给厚度；只导荷面不派生单元。
      if (structural) {
        add(
          'section-thickness-missing',
          `${label} 被参与刚度的面构件引用（派生 shell4），但 params 缺少 ${SHELL_THICKNESS_PARAM}；` +
            '面截面需要显式厚度（米）。不要用形状的 b/h 推厚度——那是另一类截面。' +
            '若该面只做导荷（不参与刚度），请把构件的 surface.behavior 改成 none，它就不需要厚度。',
          'error',
          section.id,
        )
      }
    } else if (!isFiniteNumber(thickness) || thickness <= 0) {
      add(
        'section-thickness-invalid',
        `${label} 的 params.${SHELL_THICKNESS_PARAM}=${describeValue(thickness)} 非法：` +
          '壳厚度必须是正的有限数（米）；零/负/NaN 会让膜刚度与弯曲刚度退化或变号。',
        'error',
        section.id,
      )
    }

    // 面截面只认 thickness：还有别的键说明用户把框架截面的形状参数抄了过来，
    // 这些键不参与计算（静默忽略比报错危险），必须提示。
    const extra = Object.keys(params).filter((key) => key !== SHELL_THICKNESS_PARAM)
    if (extra.length > 0) {
      add(
        'section-params-unknown',
        `${label} 的 params 里有多余的键：${extra.join(' / ')}；` +
          `面截面只使用 ${SHELL_THICKNESS_PARAM}（米），其它键不参与计算。` +
          '需要按形状计算刚度请新建一条**框架截面**（frameSections）。',
        'warning',
        section.id,
      )
    }
  }

  // ── 截面库来源去重 / 冲突（与材料同一套规则；面截面没有形状可比） ──
  const sectionLibraryGroups = new Map<string, LibraryGroup<FrameSectionDef>>()
  for (const section of frameSections) {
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
      if (sameLegacySectionDefinition(firstSection, section)) continue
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
  // 双向板虚面导荷会在周边梁上切段（45° 屈服线折点）。这个集合与 `segments`
  // 互斥：两者叠加会让段数相乘、荷载图式与离散同时失真（本期 fail-closed）。
  // 必须在构件循环前算好——它要读工况引用的样式荷载。
  const loadOnlySplitMemberIds = doubleDirectionLoadOnlySplitMembers(members, patterns, loadCases)
  for (const member of members) {
    const kindKnown = includesValue(MEMBER_KINDS, member.kind)
    if (!kindKnown) {
      add(
        'member-kind-unknown',
        `构件 ${formatScalar(member.id)} 的种类 ${describeValue(member.kind)} 不被本程序识别；` +
          `可用值：${MEMBER_KINDS.join(' / ')}。` +
          '旧版本（v4）的 kind 不再支持读取；校验器只认新值；' +
          '若这是手改的文档，请改成几何维度（框架 / 面 / 体块）。',
        'warning',
        member.id,
      )
    }

    const cornerCount = isSurfaceKind(member.kind)
      ? surfaceCornerCount(member.corners)
      : undefined
    const { surfaceBehavior, loadOnly } = checkMemberSurfaceBehaviorFields(
      member as unknown as Readonly<Record<string, unknown>>,
      member.id,
      member.kind,
      cornerCount,
      add,
    )

    checkMemberBehavioralAttributes(
      member,
      analysisType,
      releaseFailClosedPath,
      loadOnlySplitMemberIds,
      add,
      (stationSectionId, label, memberId) => {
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
            memberId,
          )
        } else if (!frameSectionIds.has(stationSectionId)) {
          // 变截面只对一维构件有意义，桩号只能引用**框架截面**。
          // 若这个 id 其实是一条面截面，文案要点明——用户看不出两个集合的差别。
          add(
            'frame-section-missing',
            `${label} 引用了不存在的框架截面 ${formatScalar(stationSectionId)}；` +
              (surfaceSectionIds.has(stationSectionId)
                ? '该 id 是面截面（surfaceSections），变截面桩号只能引用框架截面（frameSections）。'
                : '请先在框架截面定义中补上它，或把该桩号改引用到已有截面。'),
            'error',
            memberId,
          )
        }
      },
    )

    // 几何：至少两个控制点、每点 3 个有限分量、端点不重合。
    // 这些条件派生层会直接抛错，文档层不该放行——否则用户点了"运行分析"才炸。
    //
    // 体块是唯一例外：它的几何来源是 `vertices`，`points` 只是可省略的构件端点
    // 锚点（ADR-0030 D2）。省略时锚点由 vertices[0]/vertices[last] 推出，
    // 因此这里不要求 points；**显式给出时**仍按控制点规则检查（并在下面
    // 单独核对"恰好两个且与首末顶点重合"）。
    const solidAnchorsOmitted = isSolidKind(member.kind) && member.points === undefined
    if (solidAnchorsOmitted) {
      // 省略 = 合法；锚点合法性由 member-vertices-* 那一组检查负责。
    } else if (!Array.isArray(member.points)) {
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

    // ── 面的角点（三角面 3 个 / 四角面 4 个）────────────────────────
    // 面单元需要 3 / 4 个结点，而 points 契约只有两个角点；corners 是唯一几何
    // 来源（不用"宽度方向"推——那隐含矩形假设）。这里的检查口径与 `derive.ts` 的
    // `surfaceCorners` 保持一致：文档层先报出来，用户不必等点"运行分析"才看到。
    //
    // surface.behavior = 'none' 的面同样需要 corners：它不派生单元，但导荷要由
    // 3 / 4 个角点定义边，才能把面荷载换算到周边框架或角点上。所以检查保留，只是文案不同。
    if (isSurfaceKind(member.kind)) {
      if (Array.isArray(member.points) && member.points.length >= 2 && member.points.length !== 2) {
        add(
          'member-points-invalid',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）的 points 表示两个**锚点角点**，` +
            `${loadOnly ? '只导荷面也要求' : '派生为面单元时也要求'}恰好 2 个，实际 ${formatScalar(member.points.length)}；` +
            `角点请写在 corners 上（沿周边顺序），不要塞进 points。`,
          'error',
          member.id,
        )
      }

      const corners = member.corners
      if (!isSurfaceCorners(corners)) {
        add(
          'member-corners-missing',
          loadOnly
            ? `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）声明了 surface.behavior='none'（只导荷面），` +
                `但缺少 3 或 4 个角点 corners（沿周边顺序的三维点，米；实际 ${describeValue(corners)}）；` +
                '导荷需要用 3 / 4 个角点定义边、把面荷载换算成周边梁的线荷载或角点力，' +
                'points 只有两个角点推不出其余角点。请显式给出 corners，或把 behavior 改回 shell / plate / membrane。'
            : `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）派生为面单元需要 3 或 4 个角点 corners` +
                `（沿周边顺序，米；实际 ${describeValue(corners)}）：3 个 → shell3 / plate3 / membrane3（三角面），` +
                '4 个 → shell4 / plate4 / membrane4（四角面）。' +
                'points 只有两个角点，不能靠"宽度方向"推出其余角点——那会隐含面必为矩形的假设。',
          'error',
          member.id,
        )
      } else {
        // 锚点 = corners[0] 与 corners[2]：四角面是"对角角点"（P1 起的既有口径，
        // 旧文档逐位不变），三角面的 corners[2] 恰好是最后一个角点。同一条公式。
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
              `points 末点 ${formatPoint(lastPoint)} 应等于 corners[2] ` +
              `${formatPoint(corners[2])}（结点容差 ${NODE_SNAP_TOLERANCE} m）。` +
              (loadOnly
                ? '虚面导荷的边来自 corners，而构件端点锚点按 points 找结点；两份几何各说各话时锚点会落空。'
                : '面单元结点来自 corners，而构件端点锚点按 points 找结点；两份几何各说各话时支座/荷载会锚到不存在的结点上。') +
              '请把 points 改成首末角点。',
            'error',
            member.id,
          )
        }

        checkSurfaceGeometryQuality(member.id, member.kind, corners, surfaceBehavior, add)
      }
    } else if (member.corners !== undefined) {
      add(
        'member-corners-ignored',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）带了 corners，但它只对面` +
          '（派生为 shell4 或只导荷）有意义，派生不会使用这组角点；' +
          '若它其实是块面，请把 kind 改成 surface，否则请删除 corners。',
        'warning',
        member.id,
      )
    }

    // ── 体块的顶点（4 → tet4 / 8 → hex8，ADR-0030 D2）────────────────
    // 体块的几何来源只有 vertices；顺序就是内核结点顺序，写反会得到负体积
    // （femrs 对 Jacobian 取绝对值，不会报错，结果却不可解释），所以文档层
    // 必须把"缺、点数不对、重合、体积非正"逐条报出来。
    if (isSolidKind(member.kind)) {
      checkMemberVertices(member, add)
    } else if (member.vertices !== undefined) {
      add(
        'member-vertices-ignored',
        `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）带了 vertices（体块顶点），` +
          '但 vertices 只对 kind=solid 有意义：框架的几何是 points，面的几何是 corners，' +
          '派生不会使用这组顶点。若它其实是体块，请把 kind 改成 solid；否则请删除 vertices。',
        'warning',
        member.id,
      )
    }

    // 体块不引用截面：它的刚度只由材料 E/ν 与顶点几何决定，没有"截面特性"。
    // 静默忽略一个 sectionId 会让用户以为改了截面就能改体块刚度。
    if (isSolidKind(member.kind) && member.sectionId !== undefined) {
      add(
        'member-section-ignored',
        `构件 ${formatScalar(member.id)}（solid）带了 sectionId=${formatScalar(member.sectionId)}，` +
          '但体块的刚度只由材料（E / ν / density）与 vertices 几何决定，派生不会读取截面；' +
          '请删除 sectionId，或确认它只是建模时的临时引用。',
        'warning',
        member.id,
      )
    }

    // 引用按构件 `kind` 解析到对应集合（ADR-0045）：框架 → frameSections，
    // 面 → surfaceSections，solid 不引用截面（上面已报 member-section-ignored）。
    // 引用到另一个集合的 id 也算悬空——这正是拆分要暴露的错误：它一定是
    // "把面截面挂到了框架构件上"，必须在编辑期（打开文档）就报出来。
    if (member.sectionId !== undefined) {
      const category = sectionCategoryOfMemberKind(member.kind)
      if (category === 'frame' && !frameSectionIds.has(member.sectionId)) {
        add(
          'frame-section-missing',
          `构件 ${formatScalar(member.id)}（frame）引用了不存在的框架截面 ${formatScalar(member.sectionId)}；` +
            (surfaceSectionIds.has(member.sectionId)
              ? '该 id 是面截面（surfaceSections），框架构件只能引用框架截面；' +
                '请改引用到 frameSections 里的截面，或把构件改成面构件（并确认几何）。'
              : '请先在框架截面定义中补上它，或改引用到已有截面（批量改截面正是引用化的目的）。'),
          'error',
          member.id,
        )
      } else if (category === 'surface' && !surfaceSectionIds.has(member.sectionId)) {
        add(
          'surface-section-missing',
          `构件 ${formatScalar(member.id)}（${formatScalar(member.kind)}）引用了不存在的面截面 ` +
            `${formatScalar(member.sectionId)}；` +
            (frameSectionIds.has(member.sectionId)
              ? '该 id 是框架截面（frameSections），面构件只能引用面截面；' +
                '请新建一条面截面（只有厚度）并改指向它。'
              : '请先在面截面定义中补上它，或改引用到已有截面。'),
          'error',
          member.id,
        )
      }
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
  // 纯板 / 纯膜 + 用户局部轴互斥（P4.2）：倾斜纯板 / 纯膜的结点局部基由内核按
  // 面法向自动生成，用户 axes 会与它冲突（内核 NOT_IMPLEMENTED，不静默覆盖）。
  // 这里先算一遍"哪些面会派生纯板 / 纯膜"，支座循环里逐条报出。
  const plateMembraneMemberIds = members
    .filter((member) => {
      if (!isSurfaceKind(member.kind)) return false
      const surface: unknown = member.surface
      if (!isRecord(surface)) return false
      const behavior: unknown = surface['behavior']
      return behavior === 'plate' || behavior === 'membrane'
    })
    .map((member) => member.id)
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

    // 力学字段（预设 / 掩码 / 弹簧 / 沉降 / 自定义空支座）与 v7 共用同一份
    // 实现：两套锚点（构件端点 / 结点）只有标签与 subject 不同，规则必须一致，
    // 否则同一个掩码会在 v6 放过、v7 拒收（或反过来）。
    checkSupportMechanics(support, `支座 ${formatScalar(support.id)}`, support.id, add)

    // ── 局部坐标轴（ADR-0027）：形状 → 单位 → 正交 → 右手 ────────
    // 顺序是判据的一部分：形状不对时长度 / 点积 / 行列式可能是 NaN，而任何与
    // NaN 的比较都是 false——先算几何会把坏轴基"静默放行"。
    // 容差见 `LOCAL_AXES_TOLERANCE`（1e-9，与 femrs 内核同口径）：
    // 单位 / 正交是 `> 容差` 才报错，行列式是 `≤ 容差` 即视为非右手。
    // 局部轴改变 `fixed` / `springs` / `settlement` 的解释方向，所以这里的每条
    // 都是 error：方向错一个角度，反力大小可能看不出异常而方向已经错了。
    const rawAxes: unknown = support.axes
    if (rawAxes !== undefined) {
      if (plateMembraneMemberIds.length > 0) {
        // 与形状校验分开报：形状再对，axes 与纯板 / 纯膜的自动局部基也互斥。
        add(
          'support-axes-plate-membrane-unsupported',
          `支座 ${formatScalar(support.id)} 带局部坐标轴（axes），但文档里有纯板 / 纯膜面` +
            `（构件 ${plateMembraneMemberIds.slice(0, 5).map((id) => formatScalar(id)).join('、')}` +
            `${plateMembraneMemberIds.length > 5 ? ' 等' : ''}）：` +
            '内核自动局部基与用户结点局部轴互斥；请去掉 axes 或改用 shell。' +
            '倾斜纯板 / 纯膜的结点局部基由内核按面法向自动生成（无需输入、结果里以 ' +
            'autoLocalAxes 透出），用户 axes 会与它冲突（内核报 NOT_IMPLEMENTED，' +
            '不会静默覆盖任意一套）。需要斜向支座时请把方向分解到全局分量，' +
            '或把该面改成 shell（完整壳支持倾斜面、且不与自动基冲突）。',
          'error',
          support.id,
        )
      }
      if (!isLocalAxesShape(rawAxes)) {
        add(
          'support-axes-invalid',
          `支座 ${formatScalar(support.id)} 的 axes 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
            `（局部 x/y/z 轴在全局中的方向余弦）；实际 ${describeValue(rawAxes)}。` +
            '形状不对就无法确定约束方向，请补齐三个分量或删掉 axes（缺省 = 全局轴）。',
          'error',
          support.id,
        )
      } else {
        const residuals = localAxesResiduals(rawAxes)
        const axisNames = ['x', 'y', 'z'] as const
        const nonUnit = axisNames
          .map((name, index) => ({ name, norm: residuals.norms[index] ?? Number.NaN }))
          .filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
        if (nonUnit.length > 0) {
          add(
            'support-axes-not-unit',
            `支座 ${formatScalar(support.id)} 的局部轴基不是单位基：` +
              nonUnit
                .map(
                  (row) =>
                    `${row.name} 行长度 ${formatNumber(row.norm)}（判据 |‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。方向余弦必须归一化：未归一化的轴会把约束 / 弹簧刚度按长度比例' +
              '放大或缩小，结果看似算完、量值已偏。请把每行除以自身长度（同时保持右手性）。',
            'error',
            support.id,
          )
        }

        const pairNames = ['x·y', 'y·z', 'z·x'] as const
        const nonOrthogonal = pairNames
          .map((pair, index) => ({ pair, dot: residuals.dots[index] ?? Number.NaN }))
          .filter((row) => Math.abs(row.dot) > LOCAL_AXES_TOLERANCE)
        if (nonOrthogonal.length > 0) {
          add(
            'support-axes-not-orthogonal',
            `支座 ${formatScalar(support.id)} 的局部轴基不是正交基：` +
              nonOrthogonal
                .map(
                  (row) =>
                    `${row.pair} = ${formatNumber(row.dot)}（判据 |dot| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。局部轴必须两两垂直：不正交时三个局部自由度会互相耦合，' +
              '而约束仍逐分量施加，同一组位移在两层解释不同。请重新构造右手正交基。',
            'error',
            support.id,
          )
        }

        if (residuals.determinant <= LOCAL_AXES_TOLERANCE) {
          add(
            'support-axes-left-handed',
            `支座 ${formatScalar(support.id)} 的局部轴基不是右手基：det = ${formatNumber(residuals.determinant)}` +
              `（判据 det ≤ ${LOCAL_AXES_TOLERANCE}；右手单位基应为 +1，左手为 −1，退化为 0）。` +
              '左手基会把局部 y 轴方向翻 180°，转动约束与弯矩反力的符号随之反号。' +
              '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
            'error',
            support.id,
          )
        }
      }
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

  // ── 刚性连接（P5.2 / ADR-0040）：坐标、掩码、自连接、端点类型与默认掩码 ──
  checkRigidLinks(rawRigidLinks, members, links, add)

  // ── 孤立结点：点画锚点的形状与重复/被端点取代提示 ─────────────────
  checkIsolatedNodes(rawIsolatedNodes, members, add)

  checkLoadCasesCombinationsAndGravity(
    loadCases,
    loadCombinations,
    declaredCaseTypes,
    patternIdByName,
    patternByName,
    patternLoadKinds,
    timeFunctionByName,
    massSourceNames,
    responseSpectrumById,
    memberById,
    memberById,
    groupByIdForStages,
    memberIdsByGroup,
    linkIdsByGroup,
    selfWeightPatterns,
    referencingCaseNames,
    members,
    (member) => {
      if (isLoadOnlyDocumentMember(member) || member.materialId === undefined) return []
      const material = materialById.get(member.materialId)
      return material === undefined ? [] : [material]
    },
    add,
  )

  checkGroupsAndEntityGroupIds(
    groups,
    groupIds,
    specializations,
    registries,
    derivedNodeKeys,
    members,
    links,
    add,
  )

  checkDocumentConfigAndSpecializations(
    analysisConfig,
    discretization,
    loadCases,
    specializations,
    registries,
    add,
  )

  return report()
}

/* ─────────────── v4 工况：专属参数 / 引用 / 续算（ADR-0024） ─────────────── */

/** 工况类型的中文标签（错误文案统一从这里取，避免各写一遍）。 */
function caseTypeLabel(type: CaseType): string {
  return CASE_TYPE_LABELS[type]
}

/** `numModes` 类的正整数上限检查（模态 / 屈曲 / 非线性步数共用）。 */
function checkPositiveIntegerField(
  value: unknown,
  path: string,
  label: string,
  subject: string,
  add: AddIssue,
  maximum?: number,
): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    add(
      'case-field-invalid',
      `${label} 的 ${path}=${describeValue(value)} 必须是 ≥ 1 的整数。`,
      'error',
      subject,
    )
    return
  }
  if (maximum !== undefined && value > maximum) {
    add(
      'case-field-invalid',
      `${label} 的 ${path}=${String(value)} 超过上限 ${String(maximum)}。` +
        '上限的作用是挡住"手滑填 10000"把一次求解变成几分钟 / 几 GB，而不是替用户判断够不够。',
      'error',
      subject,
    )
  }
}

/** `tolerance` 类的"正的有限数"检查。 */
function checkPositiveNumberField(
  value: unknown,
  path: string,
  label: string,
  subject: string,
  add: AddIssue,
): void {
  if (!isFiniteNumber(value) || value <= 0) {
    add(
      'case-field-invalid',
      `${label} 的 ${path}=${describeValue(value)} 必须是正的有限数。`,
      'error',
      subject,
    )
  }
}

/**
 * 校验一条 `case.loads[]` 引用（R7）。
 *
 * 引用按**样式名**：名字必须存在；系数必须有限且非零（0 = 不引用，会在结果里
 * 静默消失）。与派生同口径——派生遇到悬空引用会抛 `case-pattern-missing`，
 * 校验层必须先给出可操作的说明。
 */
function checkCaseLoadRef(
  ref: unknown,
  label: string,
  subject: string,
  patternIdByName: ReadonlyMap<string, number>,
  add: AddIssue,
): void {
  if (!isRecord(ref)) {
    add(
      'document-malformed',
      `${label} 必须是对象 { pattern: 样式名, factor?: 系数 }（实际 ${describeValue(ref)}）。`,
      'error',
      subject,
    )
    return
  }
  const pattern: unknown = ref['pattern']
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    add(
      'case-pattern-missing',
      `${label}.pattern 必须是荷载样式名（实际 ${describeValue(pattern)}）；` +
        'v4 按名字引用样式，不能用样式 id。',
      'error',
      subject,
    )
  } else if (!patternIdByName.has(pattern)) {
    const available = [...patternIdByName.keys()]
    add(
      'case-pattern-missing',
      `${label} 引用了不存在的荷载样式 ${JSON.stringify(pattern)}；` +
        (available.length > 0
          ? `现有样式：${available.map((name) => JSON.stringify(name)).join('、')}。`
          : '文档里还没有任何荷载样式，请先建样式。'),
      'error',
      subject,
    )
  }
  const factor: unknown = ref['factor']
  if (factor !== undefined) {
    if (!isFiniteNumber(factor)) {
      add(
        'case-pattern-factor-invalid',
        `${label}.factor=${describeValue(factor)} 必须是有限数；NaN / Infinity 会污染整条工况的结果。`,
        'error',
        subject,
      )
    } else if (factor === 0) {
      add(
        'case-pattern-factor-invalid',
        `${label}.factor 是 0；系数 0 等于不引用该样式，它会在结果里静默消失。` +
          '要排除该样式请删除这条引用。',
        'error',
        subject,
      )
    }
  }
}

/**
 * 按工况类型校验专属参数（R4 / R5）。
 *
 * `spec` 已经过"是对象且 `spec.type === case.type`"的检查，但字段值仍按
 * 运行时数据对待：缺字段、类型不对、未知枚举都**报问题并继续**，不抛异常。
 */
function checkCaseSpec(
  loadCase: DocumentLoadCase,
  spec: Readonly<Record<string, unknown>>,
  caseLabel: string,
  subject: string,
  caseByName: ReadonlyMap<string, DocumentLoadCase>,
  massSourceNames: ReadonlySet<string>,
  responseSpectrumById: ReadonlyMap<number, ResponseSpectrumDef>,
  add: AddIssue,
): void {
  /**
   * 命名质量源引用检查：给了就必须存在。
   *
   * 与 legacy `massSource` 的互斥由各分支自己报（反应谱没有 legacy 字段）。
   * 质量源只对动力分析有意义，所以这里只在 modal / time-history /
   * response-spectrum 三个类型里调用。
   */
  const checkMassSourceName = (): void => {
    const rawName: unknown = spec['massSourceName']
    if (rawName === undefined) return
    if (typeof rawName !== 'string' || rawName.trim().length === 0) {
      add(
        'mass-source-name-invalid',
        `${caseLabel} 的 spec.massSourceName 必须是非空字符串（实际 ${describeValue(rawName)}）；` +
          '它引用文档里一条命名质量源，空名字无法定位。',
        'error',
        subject,
      )
      return
    }
    if (!massSourceNames.has(rawName)) {
      const available = [...massSourceNames]
      add(
        'mass-source-not-found',
        `${caseLabel} 的质量源 ${JSON.stringify(rawName)} 不存在；` +
          (available.length > 0
            ? `现有质量源：${available.map((name) => JSON.stringify(name)).join('、')}。`
            : '文档里还没有任何命名质量源（请在「定义 → 质量源…」里新建）。'),
        'error',
        subject,
      )
    }
  }
  // 质量源只对需要质量矩阵的分析有意义；其它类型给出可操作的 warning
  // （不是静默忽略——用户会以为"设了质量源"对静力/屈曲有影响）。
  if (
    loadCase.type !== 'modal' &&
    loadCase.type !== 'time-history' &&
    loadCase.type !== 'response-spectrum' &&
    spec['massSourceName'] !== undefined
  ) {
    add(
      'masssource-not-applicable',
      `${caseLabel}（${caseTypeLabel(loadCase.type)}）给了 spec.massSourceName：` +
        '质量源只影响需要质量矩阵的分析（模态 / 时程 / 反应谱），对静力 / 屈曲结果没有任何作用。',
      'warning',
      subject,
    )
  }
  /** legacy `massSource` 与命名源的互斥。 */
  const checkMassSourceExclusive = (): void => {
    if (spec['massSourceName'] === undefined) return
    if (spec['massSource'] === undefined) return
    add(
      'mass-source-conflict',
      `${caseLabel} 同时给了 spec.massSource（legacy）与 spec.massSourceName（命名源）；` +
        '两套质量源并存时"按哪个算"无法从文档看出来。请只保留一种：' +
        '旧文档的 legacy 语义固定为材料密度质量，新文档请用 massSourceName。',
      'error',
      subject,
    )
  }
  const requireCaseOfType = (
    rawCase: unknown,
    field: string,
    allowedTypes: readonly CaseType[],
  ): void => {
    if (typeof rawCase !== 'string' || rawCase.trim().length === 0) {
      add(
        'case-reference-missing',
        `${caseLabel} 的 ${field} 必须是非空工况名（实际 ${describeValue(rawCase)}）。`,
        'error',
        subject,
      )
      return
    }
    const referenced = caseByName.get(rawCase)
    if (referenced === undefined) {
      const available = [...caseByName.keys()]
      add(
        'case-reference-missing',
        `${caseLabel} 的 ${field} 指向不存在的工况 ${JSON.stringify(rawCase)}；` +
          (available.length > 0
            ? `现有工况：${available.map((name) => JSON.stringify(name)).join('、')}。`
            : '文档里还没有任何工况。'),
        'error',
        subject,
      )
      return
    }
    if (!allowedTypes.includes(referenced.type)) {
      add(
        'case-reference-type-invalid',
        `${caseLabel} 的 ${field} 指向工况 ${JSON.stringify(rawCase)}，但它的类型是 ` +
          `${referenced.type}（${caseTypeLabel(referenced.type)}）；` +
          `这里要求类型为 ${allowedTypes.map((type) => `${type}（${caseTypeLabel(type)}）`).join(' / ')}。`,
        'error',
        subject,
      )
    }
  }

  switch (loadCase.type) {
    case 'linear-static':
      return

    case 'nonlinear-static': {
      checkPositiveIntegerField(spec['numSteps'], 'spec.numSteps', caseLabel, subject, add)
      checkPositiveNumberField(spec['tolerance'], 'spec.tolerance', caseLabel, subject, add)
      checkPositiveIntegerField(
        spec['maxIterations'],
        'spec.maxIterations',
        caseLabel,
        subject,
        add,
      )
      const loadApplication: unknown = spec['loadApplication']
      if (loadApplication !== 'full' && loadApplication !== 'incremental') {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.loadApplication=${describeValue(loadApplication)} 非法；` +
            "只接受 'full'（一次给全部荷载）或 'incremental'（荷载是相对前置工况的增量）。",
          'error',
          subject,
        )
      }
      checkNonlinearSolution(spec, caseLabel, subject, add)
      // P5.2b：非线性类型。缺省 geometric（旧文档不变）；material 只与
      // standard / arc-length 组合——P-Δ / 位移控制没有实体 J2 入口。
      const nonlinearity: unknown = spec['nonlinearity']
      if (nonlinearity !== undefined && !isNonlinearityMode(nonlinearity)) {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.nonlinearity=${describeValue(nonlinearity)} 非法；` +
            `只接受 ${NONLINEARITY_MODES.join(' / ')}（缺省 geometric = 几何非线性）。` +
            "material = 实体 J2 材料非线性（派生 hex8-j2，要求材料 fy）。",
          'error',
          subject,
        )
      } else if (nonlinearity === 'material') {
        const solution: unknown = spec['solution']
        const path = solution === undefined ? 'standard' : solution
        if (path !== 'standard' && path !== 'arc-length') {
          add(
            'case-material-nonlinearity-unsupported-path',
            `${caseLabel} 声明了 nonlinearity='material'（材料非线性），但求解策略是 ` +
              `${describeValue(path)}：材料非线性只在**力控制 Newton（standard）**与` +
              '**弧长法（arc-length）**内核入口上接通；P-Δ / 位移控制没有 J2 实体入口。' +
              "请把 solution 改成 'standard' 或 'arc-length'，或把 nonlinearity 改回 geometric。",
            'error',
            subject,
          )
        }
      }
      return
    }

    case 'modal': {
      checkPositiveIntegerField(
        spec['numModes'],
        'spec.numModes',
        caseLabel,
        subject,
        add,
        MAX_MODAL_COUNT,
      )
      // B-06：模态子空间迭代的三个收敛参数可选；给了就必须是合法数值，
      // 否则内核会按"永远不收敛 / 第一轮就收敛"的判据跑出一份看起来正常的
      // 结果。缺省值由内核 / DEFAULT_MODAL_OPTIONS 决定，不在校验层补写。
      if (spec['tolerance'] !== undefined) {
        checkPositiveNumberField(spec['tolerance'], 'spec.tolerance', caseLabel, subject, add)
      }
      if (spec['maxIter'] !== undefined) {
        checkPositiveIntegerField(
          spec['maxIter'],
          'spec.maxIter',
          caseLabel,
          subject,
          add,
          MAX_MODAL_ITER,
        )
      }
      const subspaceExtra: unknown = spec['subspaceExtra']
      if (
        subspaceExtra !== undefined &&
        (typeof subspaceExtra !== 'number' ||
          !Number.isInteger(subspaceExtra) ||
          subspaceExtra < 0 ||
          subspaceExtra > MAX_MODAL_SUBSPACE_EXTRA)
      ) {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.subspaceExtra=${describeValue(subspaceExtra)} ` +
            `必须是 0–${MAX_MODAL_SUBSPACE_EXTRA} 的整数（子空间额外维数 p = q + extra；` +
            '0 表示不加维数，负数 / 小数 / NaN / 超过上限都不接受）。',
          'error',
          subject,
        )
      }
      // 只接受 camelCase 的字段名；snake_case 写法会被当成未知字段静默丢掉，
      // 用户以为参数生效、实际仍走内核默认。这里显式拒绝并给出正确拼写。
      for (const [wrong, right] of [
        ['subspace_extra', 'subspaceExtra'],
        ['max_iter', 'maxIter'],
      ] as const) {
        if (spec[wrong] !== undefined) {
          add(
            'case-field-invalid',
            `${caseLabel} 的 spec.${wrong} 是未知字段；请改用 spec.${right}（camelCase）。` +
              '未知字段不会生效，模态求解会继续用内核默认值。',
            'error',
            subject,
          )
        }
      }
      const massSource: unknown = spec['massSource']
      if (
        massSource !== undefined &&
        massSource !== 'dead' &&
        massSource !== 'dead+live'
      ) {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.massSource=${describeValue(massSource)} 非法；` +
            "只接受 'dead'（仅恒载）或 'dead+live'（恒载 + 活载）。" +
            '⚠️ 这是 legacy 语义：两者都只取材料密度质量（dead+live 也不额外转质量）；' +
            '要真正改变质量矩阵请用 spec.massSourceName 引用命名质量源。',
          'error',
          subject,
        )
      }
      checkMassSourceExclusive()
      checkMassSourceName()
      const method: unknown = spec['method']
      if (method !== 'eigen' && method !== 'ritz') {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.method=${describeValue(method)} 非法；只接受 'eigen' 或 'ritz'。`,
          'error',
          subject,
        )
      }
      return
    }

    case 'response-spectrum': {
      requireCaseOfType(spec['modalCase'], 'spec.modalCase', ['modal'])
      // 反应谱的模态收敛参数由所引用 modalCase 继承；写在本工况 spec 上
      // 不会生效。静默忽略会让"我明明改了容差"变成最难查的一类问题。
      for (const field of [
        'tolerance',
        'maxIter',
        'subspaceExtra',
        'max_iter',
        'subspace_extra',
      ] as const) {
        if (spec[field] !== undefined) {
          add(
            'case-field-invalid',
            `${caseLabel} 的 spec.${field} 不会生效：反应谱不重复声明模态收敛参数，` +
              '请把它写到所引用 modalCase 的 spec 上（反应谱会继承同一组参数）。',
            'error',
            subject,
          )
        }
      }
      checkMassSourceName()
      const combination: unknown = spec['combination']
      if (combination !== 'cqc' && combination !== 'srss' && combination !== 'abs') {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.combination=${describeValue(combination)} 非法；` +
            "只接受 'cqc' / 'srss' / 'abs'。",
          'error',
          subject,
        )
      }
      const damping: unknown = spec['damping']
      if (!isFiniteNumber(damping) || damping < 0 || damping >= 1) {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.damping=${describeValue(damping)} 非法：` +
            '必须是 0 ≤ ζ < 1 的有限数（CQC 的相关性系数用它；ζ ≥ 1 没有物理意义）。',
          'error',
          subject,
        )
      }
      // 谱输入有两种形态（互斥）：
      //  - 新式 `spec.spectrumId`：引用文档 responseSpectra 里的一条命名谱；
      //  - legacy `spec.spectrum`：内联点列 / 具名谱函数引用（旧文档，打开时迁移）。
      const spectrumId: unknown = spec['spectrumId']
      const spectrum: unknown = spec['spectrum']
      // 方向省略 `spectrum` 时能继承的顶层谱来源：
      //  - 新式 `spec.spectrumId`（v8 文档唯一接受的写法）；
      //  - legacy v6 文档的顶层 inline `spec.spectrum`：派生转 IR 时
      //    `analysisOptionsOf` 会把它作为 inline 谱补进方向。校验器必须
      //    与模型层同口径，否则 v6 兼容文档会"校验拒绝、派生能算"。
      // `reference` 谱函数在派生层无法解析，不作为可继承来源。
      const hasInheritableSpectrumSource =
        spectrumId !== undefined || (isRecord(spectrum) && spectrum['kind'] === 'inline')
      if (spectrumId !== undefined && spectrum !== undefined) {
        add(
          'case-spectrum-conflict',
          `${caseLabel} 同时给了 spec.spectrumId（命名谱引用）与 spec.spectrum（legacy 内联谱）；` +
            '两者互斥，无法判断按哪条谱计算。请删除 spec.spectrum，只保留 spectrumId。',
          'error',
          subject,
        )
      } else if (spectrumId !== undefined) {
        if (
          typeof spectrumId !== 'number' ||
          !Number.isInteger(spectrumId) ||
          spectrumId <= 0
        ) {
          add(
            'case-spectrum-id-invalid',
            `${caseLabel} 的 spec.spectrumId=${describeValue(spectrumId)} 非法：` +
              '必须是正整数（命名谱定义里的 id）。',
            'error',
            subject,
          )
        } else if (!responseSpectrumById.has(spectrumId)) {
          const available = [...responseSpectrumById.values()]
            .map((item) => `「${String(item['name'] ?? '')}」（id ${String(item['id'])}）`)
            .join('、')
          add(
            'case-spectrum-not-found',
            `${caseLabel} 引用的命名反应谱 id ${spectrumId} 不存在；` +
              (available === ''
                ? '文档里还没有任何命名谱（请在「定义 → 反应谱」里新建）。'
                : `现有谱：${available}。`) +
              '求解不会按空谱 / 默认谱继续——缺谱必须显式修正。',
            'error',
            subject,
          )
        }
      } else if (!isRecord(spectrum)) {
        add(
          'case-spectrum-missing',
          `${caseLabel} 缺少 spec.spectrumId（命名谱引用）：请到「定义 → 反应谱」新建一条谱，` +
            '再在工况里选择它。平台不内置任何规范谱，不会替你挑一条后继续算。' +
            '（legacy 内联 spec.spectrum 仍可读，打开时会被迁移为命名谱。）',
          'error',
          subject,
        )
      } else if (spectrum['kind'] === 'reference') {
        const name: unknown = spectrum['name']
        if (typeof name !== 'string' || name.trim().length === 0) {
          add(
            'case-spectrum-invalid',
            `${caseLabel} 的 spec.spectrum.name 必须是非空谱函数名（P2 注册表按它解析）。`,
            'error',
            subject,
          )
        }
      } else if (spectrum['kind'] === 'inline') {
        const valueKind: unknown = spectrum['valueKind']
        if (valueKind !== 'acceleration' && valueKind !== 'displacement') {
          add(
            'case-spectrum-invalid',
            `${caseLabel} 的 spec.spectrum.valueKind=${describeValue(valueKind)} 非法；` +
              "只接受 'acceleration'（伪加速度谱，m/s²）或 'displacement'（位移谱，m）。" +
              '量纲判断错会让响应差一个 ω² 因子。',
            'error',
            subject,
          )
          return
        }
        // 复用既有的点列检查（升序 / 有限非负 / log-log 正值），只把字段名映射过去。
        checkDocumentSpectrumSpec(
          {
            points: spectrum['points'],
            kind: valueKind,
            interpolation: spectrum['interpolation'],
          },
          `${caseLabel} 的 spec.spectrum`,
          add,
        )
      } else {
        add(
          'case-spectrum-invalid',
          `${caseLabel} 的 spec.spectrum.kind=${describeValue(spectrum['kind'])} 非法；` +
            "只接受 'inline' 或 'reference'。",
          'error',
          subject,
        )
      }
      const directions: unknown = spec['directions']
      if (directions !== undefined) {
        if (!Array.isArray(directions)) {
          add(
            'case-spectrum-invalid',
            `${caseLabel} 的 spec.directions 必须是数组 [{ dir: 0|1|2, spectrum, factor? }]。`,
            'error',
            subject,
          )
        } else if (directions.length === 0) {
          add(
            'case-spectrum-directions-empty',
            `${caseLabel} 的 spec.directions 是空数组：至少给一条方向谱；` +
              '只想算 X 向请整段省略 directions，不要写空数组。' +
              '空数组在 IR 校验 / 求解阶段会被拒绝，这里提前报出来。',
            'error',
            subject,
          )
        } else {
          const seenDirections = new Set<number>()
          for (const [index, entry] of directions.entries()) {
            if (!isRecord(entry)) {
              add(
                'case-spectrum-invalid',
                `${caseLabel} 的 spec.directions[${index}] 必须是对象。`,
                'error',
                subject,
              )
              continue
            }
            const dir: unknown = entry['dir']
            if (dir !== 0 && dir !== 1 && dir !== 2) {
              add(
                'case-spectrum-invalid',
                `${caseLabel} 的 spec.directions[${index}].dir=${describeValue(dir)} 非法；` +
                  '只接受 0（X）/ 1（Y）/ 2（Z）。',
                'error',
                subject,
              )
            } else if (seenDirections.has(dir)) {
              add(
                'case-spectrum-invalid',
                `${caseLabel} 的方向 ${['X', 'Y', 'Z'][dir]} 出现了多条谱：` +
                  '同一方向的多个谱既不是叠加也不是取大，请合并成一条。',
                'error',
                subject,
              )
            } else {
              seenDirections.add(dir)
            }
            const factor: unknown = entry['factor']
            if (factor !== undefined && !isFiniteNumber(factor)) {
              add(
                'case-spectrum-invalid',
                `${caseLabel} 的 spec.directions[${index}].factor=${describeValue(factor)} 必须是有限数。`,
                'error',
                subject,
              )
            } else if (isFiniteNumber(factor) && factor < 0) {
              add(
                'case-spectrum-factor-negative',
                `${caseLabel} 的 spec.directions[${index}].factor=${String(factor)} 非法：` +
                  '反应谱结果按正幅值合成，多方向合成系数必须 ≥ 0（ADR-0075）。' +
                  '如需方向性 ± 包络，请建立含该 RSA 工况的 linear-add 组合。',
                'error',
                subject,
              )
            }
            // 方向谱：给了就必须是合法形状；省略时只有在顶层有可继承的谱来源
            // （`spec.spectrumId` 或 legacy v6 顶层 inline `spec.spectrum`）才允许，
            // 由派生转 IR 时补全。两者都没有就必须报 error——否则文档校验 0 error、
            // 求解前 IR 才报 undefined。
            const entrySpectrum: unknown = entry['spectrum']
            if (entrySpectrum === undefined) {
              if (!hasInheritableSpectrumSource) {
                add(
                  'case-spectrum-direction-missing',
                  `${caseLabel} 的 spec.directions[${index}] 没有 spectrum，工况也没有可继承的 ` +
                    '顶层谱来源（spec.spectrumId 命名谱，或 legacy v6 的顶层 inline spec.spectrum）：' +
                    '无法确定该方向用哪条谱。' +
                    '请给该方向写内联谱 { points, kind, interpolation? }，或给顶层 ' +
                    'spec.spectrumId（到「定义 → 反应谱」选一条命名谱）让省略 spectrum 的方向继承它；' +
                    'legacy v6 文档也可用顶层 inline spec.spectrum 兜底。' +
                    '若只想算 X 向，请整段省略 directions。',
                  'error',
                  subject,
                )
              }
            } else {
              checkDirectionSpectrum(
                entrySpectrum,
                `${caseLabel} 的 spec.directions[${index}].spectrum`,
                subject,
                add,
              )
            }
          }
        }
      }
      return
    }

    case 'buckling': {
      checkPositiveIntegerField(
        spec['numModes'],
        'spec.numModes',
        caseLabel,
        subject,
        add,
        MAX_MODAL_COUNT,
      )
      requireCaseOfType(spec['referenceCase'], 'spec.referenceCase', [
        'linear-static',
        'nonlinear-static',
      ])
      return
    }

    case 'time-history': {
      checkMassSourceName()
      const linearity: unknown = spec['linearity']
      if (linearity !== 'linear' && linearity !== 'nonlinear') {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.linearity=${describeValue(linearity)} 非法；` +
            "只接受 'linear'（从零开始、禁止续算）或 'nonlinear'（可续算）。",
          'error',
          subject,
        )
      }
      const method: unknown = spec['method']
      if (method !== 'modal' && method !== 'direct') {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.method=${describeValue(method)} 非法；只接受 'modal' 或 'direct'。`,
          'error',
          subject,
        )
      } else if (method === 'modal') {
        // 模态叠加必须给出提供振型的模态工况（R4）。
        requireCaseOfType(spec['modalCase'], 'spec.modalCase', ['modal'])
      } else if (spec['modalCase'] !== undefined) {
        add(
          'case-field-invalid',
          `${caseLabel} 用直接积分（method: 'direct'）但给了 spec.modalCase；` +
            '直接积分不使用振型，请删除该字段（留着会让人以为用了模态叠加）。',
          'error',
          subject,
        )
      }
      const dt: unknown = spec['dt']
      if (!isFiniteNumber(dt) || dt <= 0) {
        add(
          'case-field-invalid',
          `${caseLabel} 的 spec.dt=${describeValue(dt)} 非法：时间步长必须是正的有限数（s）。`,
          'error',
          subject,
        )
      }
      checkPositiveIntegerField(spec['steps'], 'spec.steps', caseLabel, subject, add)
      const rayleigh: unknown = spec['rayleigh']
      if (rayleigh !== undefined) {
        const pair = Array.isArray(rayleigh) ? rayleigh : undefined
        if (
          pair === undefined ||
          pair.length !== 2 ||
          !isFiniteNumber(pair[0]) ||
          !isFiniteNumber(pair[1]) ||
          pair[0] < 0 ||
          pair[1] < 0
        ) {
          add(
            'case-field-invalid',
            `${caseLabel} 的 spec.rayleigh=${describeValue(rayleigh)} 非法：` +
              '必须是 [α, β] 两个非负有限数（C = αM + βK）。',
            'error',
            subject,
          )
        }
      }
      // 地面运动（ADR-0026 §②）：方向、波形、表格规则与时间序列荷载同一套，
      // 但单位是 m/s²；这里只报字段问题，不判"无密度"（材料可能之后补）。
      checkDocumentGroundMotion(spec, caseLabel, subject, add)
      return
    }

    case 'staged-construction': {
      // 阶段序列由 checkStagedConstructionCase 单独检查（需要构件表）。
      const stages: unknown = spec['stages']
      if (!Array.isArray(stages) || stages.length === 0) {
        add(
          'case-stages-empty',
          `${caseLabel} 是施工阶段工况，但 spec.stages 必须是非空数组（实际 ${describeValue(stages)}）。`,
          'error',
          subject,
        )
      }
      return
    }

    case 'hyperstatic': {
      requireCaseOfType(spec['fromCase'], 'spec.fromCase', [
        'linear-static',
        'nonlinear-static',
        'staged-construction',
        'time-history',
      ])
      return
    }

    case 'moving-load': {
      const referenceCase: unknown = spec['referenceCase']
      if (referenceCase !== undefined) {
        requireCaseOfType(referenceCase, 'spec.referenceCase', [
          'linear-static',
          'nonlinear-static',
        ])
      }
      return
    }

    case 'steady-state': {
      const from: unknown = spec['frequencyFrom']
      const to: unknown = spec['frequencyTo']
      const count: unknown = spec['frequencyCount']
      if (from !== undefined && (!isFiniteNumber(from) || from < 0)) {
        add('case-field-invalid', `${caseLabel} 的 spec.frequencyFrom 必须是 ≥ 0 的有限数（Hz）。`, 'error', subject)
      }
      if (to !== undefined && (!isFiniteNumber(to) || to <= 0)) {
        add('case-field-invalid', `${caseLabel} 的 spec.frequencyTo 必须是正的有限数（Hz）。`, 'error', subject)
      }
      if (isFiniteNumber(from) && isFiniteNumber(to) && from > to) {
        add('case-field-invalid', `${caseLabel} 的频段非法：frequencyFrom=${String(from)} 大于 frequencyTo=${String(to)}。`, 'error', subject)
      }
      if (count !== undefined) {
        checkPositiveIntegerField(count, 'spec.frequencyCount', caseLabel, subject, add)
      }
      return
    }

    case 'psd': {
      const modalCase: unknown = spec['modalCase']
      if (modalCase !== undefined) {
        requireCaseOfType(modalCase, 'spec.modalCase', ['modal'])
      }
      return
    }
  }
}

/**
 * 非线性静力的求解策略与策略参数（P1 增补）。
 *
 * 策略本身是**已实现能力**（内核 pdelta.rs / arclength.rs / 位移控制），所以
 * 未知策略是 error；参数块只在对应策略下有意义，给了别的策略时给 warning
 * （文档仍能算，但参数不会生效，绝不能让用户以为它生效了）。
 */
function checkNonlinearSolution(
  spec: Readonly<Record<string, unknown>>,
  caseLabel: string,
  subject: string,
  add: AddIssue,
): void {
  const solution = spec['solution']
  const effective: string =
    solution === undefined ? 'standard' : typeof solution === 'string' ? solution : ''
  if (solution !== undefined && !(NONLINEAR_SOLUTIONS as readonly unknown[]).includes(solution)) {
    add(
      'case-field-invalid',
      `${caseLabel} 的 spec.solution=${describeValue(solution)} 非法；` +
        `可用值：${NONLINEAR_SOLUTIONS.join(' / ')}。`,
      'error',
      subject,
    )
  }

  const pDelta: unknown = spec['pDelta']
  if (pDelta !== undefined) {
    if (!isRecord(pDelta)) {
      add(
        'case-field-invalid',
        `${caseLabel} 的 spec.pDelta 必须是对象 { maxIterations, tolerance }。`,
        'error',
        subject,
      )
    } else {
      checkPositiveIntegerField(
        pDelta['maxIterations'],
        'spec.pDelta.maxIterations',
        caseLabel,
        subject,
        add,
      )
      checkPositiveNumberField(
        pDelta['tolerance'],
        'spec.pDelta.tolerance',
        caseLabel,
        subject,
        add,
      )
    }
    if (effective !== 'p-delta') {
      add(
        'case-solution-param-unused',
        `${caseLabel} 的 spec.pDelta 只在 solution: 'p-delta' 时生效（当前是 ${describeValue(solution)}）；` +
          '本次分析会忽略它。请删除该字段，或把 solution 改成 p-delta。',
        'warning',
        subject,
      )
    }
  }

  const arcLength: unknown = spec['arcLength']
  if (arcLength !== undefined) {
    if (!isRecord(arcLength)) {
      add(
        'case-field-invalid',
        `${caseLabel} 的 spec.arcLength 必须是对象 { steps, maxIterations, tolerance, firstLambda }。`,
        'error',
        subject,
      )
    } else {
      checkPositiveIntegerField(arcLength['steps'], 'spec.arcLength.steps', caseLabel, subject, add)
      checkPositiveIntegerField(
        arcLength['maxIterations'],
        'spec.arcLength.maxIterations',
        caseLabel,
        subject,
        add,
      )
      checkPositiveNumberField(
        arcLength['tolerance'],
        'spec.arcLength.tolerance',
        caseLabel,
        subject,
        add,
      )
      checkPositiveNumberField(
        arcLength['firstLambda'],
        'spec.arcLength.firstLambda',
        caseLabel,
        subject,
        add,
      )
    }
    if (effective !== 'arc-length') {
      add(
        'case-solution-param-unused',
        `${caseLabel} 的 spec.arcLength 只在 solution: 'arc-length' 时生效（当前是 ${describeValue(solution)}）；` +
          '本次分析会忽略它。',
        'warning',
        subject,
      )
    }
  }

  const displacementControl: unknown = spec['displacementControl']
  if (displacementControl !== undefined) {
    if (!isRecord(displacementControl)) {
      add(
        'case-field-invalid',
        `${caseLabel} 的 spec.displacementControl 必须是对象 { targetDisplacement, steps }。`,
        'error',
        subject,
      )
    } else {
      checkPositiveNumberField(
        displacementControl['targetDisplacement'],
        'spec.displacementControl.targetDisplacement',
        caseLabel,
        subject,
        add,
      )
      checkPositiveIntegerField(
        displacementControl['steps'],
        'spec.displacementControl.steps',
        caseLabel,
        subject,
        add,
      )
    }
    if (effective !== 'displacement-control') {
      add(
        'case-solution-param-unused',
        `${caseLabel} 的 spec.displacementControl 只在 solution: 'displacement-control' 时生效` +
          `（当前是 ${describeValue(solution)}）；本次分析会忽略它。`,
        'warning',
        subject,
      )
    }
  }
}

/**
 * 续算合法性（ADR-0024 §3，R2 / R3）。
 *
 * 允许的续算对只有：
 *  - 非线性静力 ↔ 非线性静力/直接积分时程：任意串联；
 *  - 直接积分时程 ↔ 直接积分时程：任意串联；
 *  - FNA（模态叠加时程）只能接**同一 `modalCase`** 的 FNA；
 *  - 线性静力 / 线性时程：**禁止** `continuesFrom`（线性从零开始）；
 *  - 模态 / 屈曲 / 反应谱 / 施工阶段：没有"从某工况末态续算"的语义 → error。
 */
function checkCaseContinuation(
  loadCase: DocumentLoadCase,
  caseLabel: string,
  subject: string,
  caseByName: ReadonlyMap<string, DocumentLoadCase>,
  add: AddIssue,
): void {
  const continuesFrom: unknown = loadCase['continuesFrom']
  if (continuesFrom === undefined) return
  if (typeof continuesFrom !== 'string' || continuesFrom.trim().length === 0) {
    add(
      'case-continues-from-invalid',
      `${caseLabel} 的 continuesFrom=${describeValue(continuesFrom)} 必须是非空工况名，或整个省略（= 从零开始）。`,
      'error',
      subject,
    )
    return
  }
  if (continuesFrom === loadCase.name) {
    add(
      'case-continues-from-self',
      `${caseLabel} 的 continuesFrom 指向自己；自指让这条工况永远无法确定初始状态。请删除该字段（从零开始）。`,
      'error',
      subject,
    )
    return
  }
  const predecessor = caseByName.get(continuesFrom)
  if (predecessor === undefined) {
    add(
      'case-continues-from-missing',
      `${caseLabel} 的 continuesFrom 指向不存在的工况 ${JSON.stringify(continuesFrom)}；` +
        '续算必须继承一条**真实存在**的工况末态，否则初始条件无从确定。',
      'error',
      subject,
    )
    return
  }

  const selfClass = continuationClassOf(loadCase)
  const predecessorClass = continuationClassOf(predecessor)
  if (selfClass === 'linear-th') {
    add(
      'case-continues-from-linear-time-history',
      `${caseLabel} 是**线性**时程（spec.linearity: 'linear'），却给了 continuesFrom；` +
        '线性时程从零状态开始，禁止续算（ADR-0024 §3：续算必须显式选择非线性）。' +
        "要继承前置状态，请把 spec.linearity 改成 'nonlinear'（模态叠加即 FNA）。",
      'error',
      subject,
    )
    return
  }
  // p-Δ / 弧长 / 位移控制：每一步都是"一次加载到参考荷载"的终态，没有"在既有状态上
  // 继续加载"的语义（弧长法的 λ 甚至是路径上的未知量）。让它们参与续算只能靠
  // "把末态当初始位移重新加载"——那是暖启动，不是续算（ADR-0024 §3）。
  if (isNonIncrementalNonlinearSolution(loadCase)) {
    add(
      'case-continues-from-not-allowed',
      `${caseLabel} 是${caseTypeLabel(loadCase.type)}（solution: ` +
        `${String(loadCase.type === 'nonlinear-static' ? loadCase.spec.solution : undefined)}），` +
        '它的末态是"一次加载到参考荷载"的终态，不是可继续加载的增量状态，因此不能声明续算；' +
        '前置工况用它做续算起点同样没有意义（ADR-0024 §3）。' +
        '请改用 solution: \'standard\' 的非线性静力链，或删除 continuesFrom。',
      'error',
      subject,
    )
    return
  }
  if (isNonIncrementalNonlinearSolution(predecessor)) {
    add(
      'case-continues-from-type-incompatible',
      `${caseLabel} 不能从工况 ${JSON.stringify(continuesFrom)} 续算：前置的 ` +
        `${caseTypeLabel(predecessor.type)} 是"一次加载到参考荷载"的终态（p-Δ / 弧长 / 位移控制），` +
        '没有可继承的增量状态（ADR-0024 §3）。请把前置改成 standard 解的非线性静力工况。',
      'error',
      subject,
    )
    return
  }
  if (selfClass === 'linear') {
    // P4：**线性静力 ↔ 线性静力**是合法的续算链：每一步都是"累计荷载下的一次线性
    // 求解"，与"一次加载到终态"在数学上等价（叠加原理），而且这正是内核没有
    // "线性阶段"入口时唯一正确的表达方式。前置必须也是线性静力——从非线性末态
    // 线性续算需要该状态的切线刚度与内力向量，内核没有这个入口。
    if (predecessorClass === 'linear') return
    add(
      'case-continues-from-type-incompatible',
      `${caseLabel} 是线性静力，但前置 ${JSON.stringify(continuesFrom)} 是` +
        `${caseTypeLabel(predecessor.type)}：线性静力只能从**线性静力**续算` +
        '（荷载累加 + 一次线性求解，与一次加载逐位等价）；' +
        '非线性末态的切线刚度 / 内力向量没有线性续算入口（ADR-0024 §3）。' +
        '请把前置改成线性静力，或把本条改成同类的非线性续算。',
      'error',
      subject,
    )
    return
  }
  if (selfClass === undefined) {
    add(
      'case-continues-from-not-allowed',
      `${caseLabel} 是${caseTypeLabel(loadCase.type)}，它没有"从某工况末态续算"的语义；` +
        '只有线性静力 / 非线性静力 / 直接积分时程可以续算（ADR-0024 §3）。请删除 continuesFrom。',
      'error',
      subject,
    )
    return
  }
  if (
    predecessorClass === undefined ||
    (predecessorClass !== 'nonlinear' && predecessorClass !== 'nonlinear-th')
  ) {
    add(
      'case-continues-from-type-incompatible',
      `${caseLabel}（${caseTypeLabel(loadCase.type)}）不能从工况 ` +
        `${JSON.stringify(continuesFrom)}（${caseTypeLabel(predecessor.type)}）续算：` +
        '续算要求前置工况也是非线性静力或直接积分时程（模态 / 屈曲 / 反应谱 / 施工阶段的状态不能传递；' +
        '线性静力只有线性静力能接）。',
      'error',
      subject,
    )
    return
  }
  // FNA：模态叠加时程只能接同一模态工况的 FNA。
  if (selfClass === 'nonlinear-th' && loadCase.type === 'time-history' && loadCase.spec.method === 'modal') {
    if (predecessor.type !== 'time-history' || predecessor.spec.method !== 'modal') {
      add(
        'case-continues-from-fna-mismatch',
        `${caseLabel} 是 FNA（模态叠加时程），但前置工况 ${JSON.stringify(continuesFrom)} ` +
          '不是模态叠加时程；FNA 只能接同一模态工况的 FNA（ADR-0024 §3）。',
        'error',
        subject,
      )
      return
    }
    const selfModal = loadCase.spec.modalCase
    const predecessorModal = predecessor.spec.modalCase
    if (selfModal !== predecessorModal) {
      add(
        'case-continues-from-fna-mismatch',
        `${caseLabel} 的 modalCase=${describeValue(selfModal)} 与前置 FNA 工况 ` +
          `${JSON.stringify(continuesFrom)} 的 modalCase=${describeValue(predecessorModal)} 不一致；` +
          'FNA 只能接**同一模态工况**的 FNA（振型基底不同，状态无法传递）。',
        'error',
        subject,
      )
    }
  }
}

/**
 * `nonlinear-static` 里**不是**增量状态推进的解法：p-Δ / 弧长 / 位移控制。
 *
 * 它们都是"一次加载到参考荷载"的终态（弧长法的载荷因子甚至是路径上的未知量），
 * 没有"在既有状态上继续加载"的语义，所以不能作为续算链的端点（ADR-0024 §3）。
 */
function isNonIncrementalNonlinearSolution(loadCase: DocumentLoadCase): boolean {
  if (loadCase.type !== 'nonlinear-static') return false
  return (loadCase.spec.solution ?? 'standard') !== 'standard'
}

/**
 * 续算链的分类；`undefined` = 该工况类型不能作为续算端点。
 *
 * 线性 / 非线性由 `spec.linearity` **显式**给出（ADR-0024 §3）：
 *  - `'linear'`：从零开始，禁止续算；
 *  - `'nonlinear'`：可续算；模态叠加时即 FNA，只能接同一 `modalCase` 的 FNA。
 */
function continuationClassOf(
  loadCase: DocumentLoadCase,
): 'linear' | 'nonlinear' | 'linear-th' | 'nonlinear-th' | undefined {
  switch (loadCase.type) {
    case 'linear-static':
      return 'linear'
    case 'nonlinear-static':
      return 'nonlinear'
    case 'time-history':
      // 由**显式** linearity 决定（ADR-0024 §3）：线性时程禁止续算，
      // 非线性时程（含 FNA）可以续算。不再靠"是否带 continuesFrom"猜。
      return loadCase.spec.linearity === 'linear' ? 'linear-th' : 'nonlinear-th'
    default:
      return undefined
  }
}

/** 续算成环检查（R2）：环上每条工况各报一次。 */
function reportContinuationCycles(
  loadCases: readonly DocumentLoadCase[],
  caseByName: ReadonlyMap<string, DocumentLoadCase>,
  add: AddIssue,
): void {
  const visiting = new Set<string>()
  const done = new Set<string>()
  const reported = new Set<string>()
  const path: string[] = []

  const visit = (name: string): void => {
    if (done.has(name)) return
    if (visiting.has(name)) {
      const start = path.indexOf(name)
      if (start !== -1) {
        const cycle = path.slice(start)
        for (const member of cycle) {
          if (reported.has(member)) continue
          reported.add(member)
          const label = cycle.join(' → ')
          add(
            'case-continues-from-cycle',
            `荷载工况 ${JSON.stringify(member)} 位于续算环上（${label} → ${cycle[0] ?? ''}）；` +
              '环意味着没有任何一条能确定初始状态，必须断开其中一条 continuesFrom（从零开始）。',
            'error',
            member,
          )
        }
      }
      return
    }
    visiting.add(name)
    path.push(name)
    const loadCase = caseByName.get(name)
    const next: unknown = loadCase?.['continuesFrom']
    if (typeof next === 'string' && next.length > 0 && caseByName.has(next)) {
      visit(next)
    }
    path.pop()
    visiting.delete(name)
    done.add(name)
  }

  for (const loadCase of loadCases) {
    const name: unknown = loadCase['name']
    if (typeof name === 'string' && name.length > 0) visit(name)
  }
}

/**
 * 施工阶段工况的阶段序列检查（R5 的 stage 部分）。
 *
 * 与 v3 的阶段检查相比刻意**不**在这里做"每根构件必须恰好激活一次"这类
 * 依赖分析口径的强约束：阶段荷载与激活顺序的完整校验属于 P2/P4（单元出生与
 * 状态传递），本期先保证形状、引用与顺序自洽，避免把 P2 才有的错误语义
 * 写死在校验里。
 */
function checkStagedConstructionCase(
  loadCase: DocumentLoadCase,
  caseLabel: string,
  subject: string,
  memberById: ReadonlyMap<number, DocumentMember>,
  groupById: ReadonlyMap<number, Group>,
  memberIdsByGroup: ReadonlyMap<number, readonly number[]>,
  linkIdsByGroup: ReadonlyMap<number, readonly number[]>,
  add: AddIssue,
): void {
  if (loadCase.type !== 'staged-construction') return
  const stages = loadCase.spec.stages
  if (!Array.isArray(stages) || stages.length === 0) {
    // spec 形状检查里已报 case-stages-empty；这里不再重复。
    return
  }
  const stageNames = new Set<string>()
  /** 构件 id → 激活它的阶段名与来源（显式 / 编组）。 */
  const activatedBy = new Map<number, { readonly stage: string; readonly sources: readonly string[] }>()
  /** 构件 id → 已拆除。 */
  const deactivated = new Set<number>()

  /** 组 id → 可读标签（错误消息必须点名到人看得懂的组名）。 */
  const groupLabelOf = (groupId: number): string => {
    const group = groupById.get(groupId)
    const name = isRecord(group) && typeof group.name === 'string' ? group.name : '?'
    return `编组 ${groupId}（${name}）`
  }

  /** 构件来源后缀：`（来自编组 3（屋面组））`；没有来源时为空串。 */
  const sourceSuffix = (sources: readonly string[] | undefined): string => {
    if (sources === undefined || sources.length === 0) return ''
    return `（来自 ${sources.join('、')}）`
  }

  for (const [index, stage] of stages.entries()) {
    const label = `${caseLabel} 的第 ${index + 1} 个阶段`
    if (!isRecord(stage)) {
      add('stage-malformed', `${label} 必须是对象（实际 ${describeValue(stage)}）。`, 'error', subject)
      continue
    }
    const stageName: unknown = stage['name']
    if (typeof stageName !== 'string' || stageName.trim().length === 0) {
      add(
        'stage-name-invalid',
        `${label} 的 name 必须是非空字符串（阶段名是阶段结果的键）。`,
        'error',
        subject,
      )
    } else if (stageNames.has(stageName)) {
      add(
        'stage-name-duplicate',
        `${caseLabel} 的阶段名 ${JSON.stringify(stageName)} 重复；阶段名是阶段结果的键，重名会互相覆盖。`,
        'error',
        subject,
      )
    } else {
      stageNames.add(stageName)
    }
    const stageLabel = typeof stageName === 'string' ? JSON.stringify(stageName) : `${index + 1}`

    /**
     * 构件 id 列表的读取（`activates` / `deactivates`）。
     *
     * 返回**原始顺序**（含重复）：重复激活的错误仍由下面的跨阶段循环报出，
     * 这里不替调用方去重——去重会让"同一根构件写了两遍"从 error 变成静默接受。
     */
    const readMemberList = (field: 'activates' | 'deactivates'): readonly number[] => {
      const raw: unknown = stage[field]
      if (raw === undefined) return []
      if (!Array.isArray(raw)) {
        add(
          'stage-members-malformed',
          `${label} 的 ${field} 必须是构件 id 数组（实际 ${describeValue(raw)}）。`,
          'error',
          subject,
        )
        return []
      }
      return raw.filter((value): value is number => {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          add(
            'stage-member-id-invalid',
            `${label} 的 ${field} 含非法构件 id ${describeValue(value)}：必须是正整数（文档层构件 id）。`,
            'error',
            subject,
          )
          return false
        }
        const member = memberById.get(value)
        if (member === undefined) {
          add(
            'stage-member-missing',
            `${label} 的 ${field} 引用了不存在的构件 ${String(value)}；阶段的激活 / 拆除只能按文档里真实存在的构件 id。`,
            'error',
            subject,
          )
          return false
        }
        if (field === 'activates' && isLoadOnlyDocumentMember(member)) {
          add(
            'stage-member-not-structural',
            `${label} 激活了 ${String(value)}（${member.kind}），但它的 surface.behavior 是 none（只导荷面）：` +
              '它不派生单元，没有可激活的刚度。请从 activates 里删掉它。',
            'error',
            subject,
          )
          return false
        }
        return true
      })
    }

    /**
     * 显式编组引用的读取与展开（ADR-0035 / ADR-0036）。
     *
     * - 未知组 / `resolved` 组 / 空组一律 error：静默当空集会让"这一阶段装了什么"
     *   与用户选的分组脱节；
     * - 展开结果只用于**本次校验**：文档里不存展开后的成员列表，派生期按当前
     *   `member.groupIds` 再展开一次（单一真相源，避免"组改了、阶段没改"）。
     */
    const readGroupList = (
      field: 'activateGroups' | 'deactivateGroups',
    ): {
      readonly groupIds: readonly number[]
      readonly members: readonly number[]
      readonly groups: readonly { readonly id: number; readonly label: string; readonly memberIds: readonly number[] }[]
    } => {
      const raw: unknown = stage[field]
      if (raw === undefined) return { groupIds: [], members: [], groups: [] }
      if (!Array.isArray(raw)) {
        add(
          'stage-groups-malformed',
          `${label} 的 ${field} 必须是显式编组 id 数组（实际 ${describeValue(raw)}）。`,
          'error',
          subject,
        )
        return { groupIds: [], members: [], groups: [] }
      }
      const groupIds: number[] = []
      const members: number[] = []
      const groups: { id: number; label: string; memberIds: readonly number[] }[] = []
      const seenGroups = new Set<number>()
      const seenMembers = new Set<number>()
      for (const value of raw) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          add(
            'stage-group-id-invalid',
            `${label} 的 ${field} 含非法编组 id ${describeValue(value)}：必须是正整数（通用编组的 id）。`,
            'error',
            subject,
          )
          continue
        }
        if (seenGroups.has(value)) continue
        seenGroups.add(value)
        const group = groupById.get(value)
        if (group === undefined) {
          add(
            'stage-group-missing',
            `${label} 的 ${field} 引用了不存在的显式编组 ${value}；` +
              '组可能已被删除（store 会清掉成员的 groupIds），或文档被手工改过。' +
              '请重建该组，或把这一项从阶段里删掉。',
            'error',
            subject,
          )
          continue
        }
        const groupLabel = groupLabelOf(value)
        if (groupMembershipOf(group) !== 'explicit') {
          add(
            'stage-group-not-explicit',
            `${label} 的 ${field} 引用了 ${groupLabel}，但该组的 membership=` +
              `${describeValue(group.membership)}（缺省 = resolved，成员由特化规则派生）。` +
              '施工阶段按组激活 / 拆除只接受 membership: explicit 的通用编组：特化分组的归属是' +
              '派生规则（ADR-0035），同一份文档在不同插件 / 几何下会算出不同集合，不能当显式集合。' +
              '请改用通用编组，或把成员直接写成构件 id。',
            'error',
            subject,
          )
          continue
        }
        const rawMemberIds = memberIdsByGroup.get(value) ?? []
        // 施工阶段只能激活**构件**：连接与节点引用不是可激活的单元（P7.4）。
        // 静默忽略它们会让"这一阶段装了这个组"与用户看到的成员数脱节——
        // 所以显式拒绝，并点名组与成员类型计数（用户据此拆组）。
        const linkCount = linkIdsByGroup.get(value)?.length ?? 0
        const rawJointIds = (group as unknown as Readonly<Record<string, unknown>>)['jointIds']
        const nodeCount = Array.isArray(rawJointIds)
          ? rawJointIds.length
          : Array.isArray(group.nodeRefs)
            ? group.nodeRefs.length
            : 0
        if (linkCount > 0 || nodeCount > 0) {
          const action = field === 'activateGroups' ? '激活' : '拆除'
          add(
            'stage-group-non-member-references',
            `${label} 通过 ${groupLabel} ${action}，但该组含 构件 ${rawMemberIds.length} 个 / ` +
              `连接 ${linkCount} 条 / 节点引用 ${nodeCount} 个；施工阶段按组只展开**构件**` +
              '（连接与节点不是可激活的单元，也不参与分阶段装配）。' +
              '请把该组拆成只含构件的组，或改用构件 id（activates / deactivates）直接写。',
            'error',
            subject,
          )
        }
        // 悬空 groupIds 由 `member-group-missing` 单独报；这里只展开真实存在的构件。
        const groupMemberIds = rawMemberIds.filter((memberId) => memberById.has(memberId))
        if (groupMemberIds.length === 0) {
          add(
            'stage-group-empty',
            `${label} 的 ${field} 引用了 ${groupLabel}，但该组没有成员：` +
              '空组展开成空集，阶段会静默少激活 / 少拆除一批构件。' +
              '请先给该组加构件（编组对话框的「加入编组」，或构件属性里的编组），再把它写进施工阶段。',
            'error',
            subject,
          )
          continue
        }
        // 展开后允许杆系（框架 / 桁架 / 索）与线性壳（Shell3 / Shell4）；实体
        // 没有阶段装配路径（`staged_supported = false`）。这是**派生前置**的
        // fail-closed，不是等求解时才由内核抛一条没有上下文的 NOT_IMPLEMENTED。
        const nonTwoNode = groupMemberIds.filter((memberId) => {
          const member = memberById.get(memberId)
          return (
            member !== undefined &&
            !isFrameKind(member.kind) &&
            !isCableKind(member.kind) &&
            !isSurfaceKind(member.kind)
          )
        })
        if (nonTwoNode.length > 0) {
          const details = nonTwoNode
            .map((memberId) => {
              const member = memberById.get(memberId)
              return `构件 ${memberId}（${member?.kind ?? '?'}）`
            })
            .join('、')
          const action = field === 'activateGroups' ? '激活' : '拆除'
          add(
            'stage-group-non-2node',
            `${label} 通过 ${groupLabel} ${action} ${details}，但施工阶段只支持` +
              '2 结点单元（框架 / 桁架 / 索）与线性壳（Shell3 / Shell4）；实体（体块构件）' +
              '的阶段化仍没有内核装配路径（staged_supported = false）。' +
              '改法：① 把实体从该编组移出，按组分步只覆盖杆件 / 壳；' +
              '② 改用一次成型（删掉施工阶段做一次性分析）；③ 等实体的阶段化。',
            'error',
            subject,
          )
          // 仍然把成员并入展开集：后续的跨阶段 / 激活拆除检查能看到它们，
          // 不会因为"这里提前跳过"而把一个更具体的错误掩盖成"空阶段"。
        }
        groupIds.push(value)
        groups.push({ id: value, label: groupLabel, memberIds: groupMemberIds })
        for (const memberId of groupMemberIds) {
          if (!seenMembers.has(memberId)) {
            seenMembers.add(memberId)
            members.push(memberId)
          }
        }
      }
      return { groupIds, members, groups }
    }

    const activatesExplicit = readMemberList('activates')
    const deactivatesExplicit = readMemberList('deactivates')
    const activateGroups = readGroupList('activateGroups')
    const deactivateGroups = readGroupList('deactivateGroups')

    /** 构件 id → 来自哪些编组（错误消息用）。同组成员只记一次。 */
    const memberSources = new Map<number, string[]>()
    for (const group of [...activateGroups.groups, ...deactivateGroups.groups]) {
      for (const memberId of group.memberIds) {
        const list = memberSources.get(memberId)
        if (list === undefined) memberSources.set(memberId, [group.label])
        else if (!list.includes(group.label)) list.push(group.label)
      }
    }

    // 并集：手写 id 在前（保留原始顺序与重复，交给下面的重复检查），
    // 编组展开的成员在后且去重（同组成员只加一次；与手写 id 重叠不报重复——
    // "组里的构件又手写了一遍"是同一个集合的两种表达，不是重复激活）。
    const explicitActivateSet = new Set(activatesExplicit)
    const activates = [
      ...activatesExplicit,
      ...activateGroups.members.filter((memberId) => !explicitActivateSet.has(memberId)),
    ]
    const explicitDeactivateSet = new Set(deactivatesExplicit)
    const deactivates = [
      ...deactivatesExplicit,
      ...deactivateGroups.members.filter((memberId) => !explicitDeactivateSet.has(memberId)),
    ]

    // 同一阶段同时激活与拆除：集合冲突没有先后语义（阶段内没有"按语句顺序"），
    // 必须显式失败，不能靠"谁先出现"决定结果。
    const deactivateSet = new Set(deactivates)
    const both = [...new Set(activates)].filter((memberId) => deactivateSet.has(memberId))
    if (both.length > 0) {
      add(
        'stage-member-both',
        `${label} 同时激活与拆除了构件 ${both.join('、')}` +
          `${sourceSuffix(memberSources.get(both[0] ?? 0))}；` +
          '同一阶段内的激活 / 拆除没有先后顺序（阶段只写增量集合），同一构件不能既装又拆。' +
          '请把它拆成两个阶段，或删掉其中一边。',
        'error',
        subject,
      )
    }

    for (const memberId of activates) {
      const sources = memberSources.get(memberId) ?? []
      if (deactivated.has(memberId)) {
        add(
          'stage-activate-deactivated-member',
          `${label} 重新激活了构件 ${String(memberId)}${sourceSuffix(sources)}，但它在更早的阶段已被拆除；` +
            'v4 的工况步不支持"拆了再装"（那需要新的无应力构形与材料状态重置）。',
          'error',
          subject,
        )
      }
      const previous = activatedBy.get(memberId)
      if (previous !== undefined) {
        add(
          'stage-member-duplicate',
          `${label} 重复激活构件 ${String(memberId)}（已在阶段 ${previous.stage} 激活` +
            `${previous.sources.length > 0 ? `，来自 ${previous.sources.join('、')}` : ''}）` +
            `${sources.length > 0 ? `；本次来自 ${sources.join('、')}` : ''}；` +
            '同一构件只能激活一次，重复激活会让"这一阶段新增了什么"无法判断。',
          'error',
          subject,
        )
      } else {
        activatedBy.set(memberId, { stage: stageLabel, sources })
      }
    }
    for (const memberId of deactivates) {
      const sources = memberSources.get(memberId) ?? []
      if (!activatedBy.has(memberId)) {
        add(
          'stage-deactivate-inactive-member',
          `${label} 拆除了构件 ${String(memberId)}${sourceSuffix(sources)}，但它还没有被任何阶段激活；` +
            '拆除一个不存在的刚度没有语义。',
          'error',
          subject,
        )
      }
      deactivated.add(memberId)
    }
    if (index === 0 && activates.length === 0) {
      add(
        'stage-first-empty',
        `${caseLabel} 的第 1 个阶段没有激活任何构件；没有初始结构的施工阶段没有意义` +
          '（第 2 阶段起可以是纯加载阶段）。',
        'error',
        subject,
      )
    }
    const loads: unknown = stage['loads']
    if (loads !== undefined && !Array.isArray(loads)) {
      add(
        'document-malformed',
        `${label} 的 loads 必须是荷载样式引用数组（实际 ${describeValue(loads)}）。`,
        'error',
        subject,
      )
    }
  }
}

/**
 * 分析期**支持**的续算端点类型（P4 落地范围）。
 *
 * 与 `checkCaseContinuation` 的判定同源而不是各写一份：文档级的"类型配对"规则
 * 决定一条链能不能建，分析级的这个问题只回答"这一类工况本身有没有续算入口"。
 * 时程续算（含 FNA）不在这里——它需要瞬态状态跨分析传递（ADR-0024 §3 允许，
 * 内核未实现）。p-Δ / 弧长 / 位移控制的续算在文档级就被拒绝，走到这里时
 * 还带 continuesFrom 说明文档本身有问题，同样不放行。
 */
function isSupportedContinuationCase(loadCase: Record<string, unknown>): boolean {
  const type: unknown = loadCase['type']
  if (type === 'linear-static') return true
  if (type !== 'nonlinear-static') return false
  const spec: unknown = loadCase['spec']
  const solution = isRecord(spec) ? spec['solution'] : undefined
  return solution === undefined || solution === 'standard'
}

/**
 * **分析级**校验（ADR-0024 §1：保存允许、分析拒绝）。
 *
 * 在 {@link validateProjectDocument} 之上追加两类**只在"要算"时才成立**的拒绝：
 *
 *  1. `NOT_IMPLEMENTED` 工况类型（moving-load / steady-state / psd / hyperstatic）：
 *     声明与保存是合法的，求解没有实现——拒绝而不是静默降级成静力；
 *  2. 续算链：内核对**静力增量续算**（`linear-static` ↔ `linear-static`、
 *     `nonlinear-static` standard ↔ 同类）已有工况步入口（P4，ADR-0024 §5），
 *     分析期放行；时程续算（需要瞬态状态传递）仍是 NOT_IMPLEMENTED——
 *     放行一个算不出来的链，等于让用户在运行期才撞见"算不了"；
 *  3. 施工阶段的 `deactivates`（单元拆除）：内核 staged 入口只支持活动集单调增长，
 *     没有单元移除与被拆构件的状态处理。
 *
 * 文档级问题与这里的问题合并返回（用户一次看到全部）；`ok` 仍只表示没有 error。
 */
export function validateForAnalysis(
  document: ProjectDocument | ProjectDocumentV8,
  registries: DocumentRegistries,
): DocumentValidationReport {
  // v8 文档直接读原生结构（members[].joints / solidSections / materials），
  // 不再经 toV6View 整份克隆构件与节点；v6 文档仍保留给构造 / 分析级规则夹具。
  const isV8 = (document as { readonly formatVersion?: unknown }).formatVersion === FORMAT_VERSION
  const doc = document as unknown
  const issues: DocumentIssue[] = isV8
    ? [...validateDocumentForOpen(document as ProjectDocumentV8, registries)]
    : [...validateProjectDocument(document as ProjectDocument, registries).issues]
  const add: AddIssue = (code, message, severity, subject) => {
    issues.push(subject === undefined ? { code, message, severity } : { code, message, severity, subject })
  }

  if (!isRecord(doc)) {
    return { ok: false, issues }
  }
  const loadCases: unknown = doc['loadCases']
  if (!Array.isArray(loadCases)) {
    return { ok: !issues.some((issue) => issue.severity === 'error'), issues }
  }

  // 体块的分析路径门禁（ADR-0030 D5）：P5.1 只交付线性静力 + 模态。
  // 放在文档级"要算"的入口，用户在点运行前就能看到，而不是等派生 / 求解才失败。
  const rawMembers: unknown = doc['members']
  const solidMembers: unknown[] = Array.isArray(rawMembers)
    ? rawMembers.filter((member) => isRecord(member) && isSolidKind(member['kind']))
    : []
  const hasSolid = solidMembers.length > 0
  /**
   * 体块的顶点数分布（P5.2）：4 点 → `tet4`（**没有**几何非线性版本），
   * 8 点 → `hex8`（非线性下派生 `hex8-tl`）。顶点数非法时不在本函数报
   * （`member-vertices-count-invalid` 已报），这里只按合法点数控替代方案。
   */
  const solidVertexCounts = solidMembers
    .map((member) => {
      const record = member as Record<string, unknown>
      const vertexList: unknown = isV8 ? record['joints'] : record['vertices']
      return Array.isArray(vertexList) ? vertexList.length : undefined
    })
    .filter((count): count is number => count === 4 || count === 8)
  const hasTet4Solid = solidVertexCounts.includes(4)

  // 纯板 / 纯膜面（P4.2）：分析路径gate 与实体同一立场——文档级在"点运行前"报。
  const plateMembraneMembers: unknown[] = Array.isArray(rawMembers)
    ? rawMembers.filter((member) => {
        if (!isRecord(member) || !isSurfaceKind(member['kind'])) return false
        const surface: unknown = member['surface']
        if (!isRecord(surface)) return false
        const behavior: unknown = surface['behavior']
        return behavior === 'plate' || behavior === 'membrane'
      })
    : []
  const hasPlateMembrane = plateMembraneMembers.length > 0
  // 张拉膜（P4-B）：**只有** nonlinear-static（standard）一条分析路径。
  const tensionMembraneMembers: unknown[] = Array.isArray(rawMembers)
    ? rawMembers.filter((member) => {
        if (!isRecord(member) || !isSurfaceKind(member['kind'])) return false
        return surfaceBehaviorOf(member as { readonly kind: unknown; readonly surface?: unknown }) ===
          'tension-membrane'
      })
    : []
  const hasTensionMembrane = tensionMembraneMembers.length > 0
  /** 本模型里出现过的实体分析路径（modal 与几何非线性共用同一份单元表）。 */
  let solidHasModalCase = false
  let solidHasGeometricCase = false
  /** 本模型里声明了材料非线性（`spec.nonlinearity === 'material'`）的工况。 */
  const materialNonlinearCases: { readonly name: string; readonly type: unknown }[] = []
  /** 非实体结构构件（框架 / 面）：材料非线性本期只支持实体，出现即拒绝。 */
  const nonSolidStructuralMembers: unknown[] = Array.isArray(rawMembers)
    ? rawMembers.filter(
        (member) => isRecord(member) && (isFrameKind(member['kind']) || isSurfaceKind(member['kind'])),
      )
    : []

  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) continue
    const rawName: unknown = loadCase['name']
    const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : '(未命名工况)'
    const caseLabel = `荷载工况 ${JSON.stringify(name)}`

    const type: unknown = loadCase['type']
    if (isNotImplementedCaseType(type)) {
      add(
        'case-type-not-implemented-analysis',
        `${caseLabel} 的类型 ${type}（${CASE_TYPE_LABELS[type]}）尚未实现，不能参与分析；` +
          '文档可以保存，但任何求解都必须显式拒绝——静默降级成静力会给出答非所问的结果。',
        'error',
        name,
      )
    }

    if (hasSolid) {
      // P5.2 的实体路径（ADR-0040 §2），P5.2b 增加材料非线性（ADR-0049）：
      //   线性静力 / 模态：线性实体（hex8 / tet4）；
      //   几何非线性静力 / 弧长：8 点六面体 → hex8-tl；
      //   材料非线性静力 / 弧长：8 点六面体 → hex8-j2（要求材料 fy > 0）；
      //   屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段：任何实体都没有装配路径。
      const spec = type === 'nonlinear-static' && isRecord(loadCase['spec']) ? loadCase['spec'] : undefined
      const solution = spec === undefined ? undefined : (spec['solution'] ?? 'standard')
      const nonlinearity = spec === undefined ? undefined : spec['nonlinearity']
      const materialPath = type === 'nonlinear-static' && nonlinearity === 'material'
      if (type === 'modal') solidHasModalCase = true
      const geometricPath =
        type === 'nonlinear-static' &&
        !materialPath &&
        (solution === 'standard' || solution === 'arc-length')
      if (geometricPath) solidHasGeometricCase = true
      if (materialPath) {
        materialNonlinearCases.push({ name, type })
      }

      if (type === 'linear-static') {
        // 线性实体与 hex8-tl 都能解；材料非线性与线性工况混用时由下面的
        // "同一份单元表"检查拒绝（hex8-j2 没有线性静力入口）。
      } else if (type === 'modal') {
        // 模态只接受线性实体；hex8-tl / hex8-j2 出现在模态的拒绝由"混用"检查兜底。
      } else if (materialPath) {
        if (solution !== 'standard' && solution !== 'arc-length') {
          add(
            'case-material-nonlinearity-unsupported-path',
            `${caseLabel} 声明了材料非线性（nonlinearity='material'），但求解策略是 ` +
              `${String(solution)}：材料非线性只在力控制 Newton（standard）与弧长法` +
              '（arc-length）上接通，P-Δ / 位移控制没有 J2 实体入口。' +
              "请把 solution 改成 'standard' / 'arc-length'，或把 nonlinearity 改回 geometric。",
            'error',
            name,
          )
        } else if (hasTet4Solid) {
          add(
            'solid-tet4-material-nonlinear-unsupported',
            `${caseLabel} 是材料非线性，但模型里有 4 顶点体块（派生 tet4）：` +
              '材料非线性实体只有**六面体**版本（hex8-j2），四面体没有 J2 单元。' +
              '请把该体块改成 8 顶点六面体，或把该工况改成 linear-static / 几何非线性。',
            'error',
            name,
          )
        }
      } else if (geometricPath) {
        if (hasTet4Solid) {
          add(
            'solid-tet4-nonlinear-unsupported',
            `${caseLabel} 是非线性静力 / 弧长，但模型里有 4 顶点体块（派生 tet4）：` +
              '几何非线性实体只有**六面体**版本（hex8-tl），四面体没有 TL 单元。' +
              '请把该体块改成 8 顶点六面体，或把该工况改成 linear-static。',
            'error',
            name,
          )
        }
      } else {
        add(
          'solid-analysis-unsupported',
          `${caseLabel} 的分析类型是 ${String(type)}${solution === undefined ? '' : `（solution=${String(solution)}）`}，` +
            '但模型里有体块（solid）构件：实体（P5.2 / P5.2b）只支持**线性静力 / 模态**与' +
            '**非线性静力 / 弧长**（几何非线性 → hex8-tl；材料非线性 → hex8-j2）。' +
            '屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段都没有实体装配路径。' +
            '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
            '请把该工况改成 linear-static / nonlinear-static（standard 或 arc-length）/ modal，' +
            '或先把体块构件移出该分析路径。',
          'error',
          name,
        )
      }
    } else if (
      type === 'nonlinear-static' &&
      isRecord(loadCase['spec']) &&
      loadCase['spec']['nonlinearity'] === 'material'
    ) {
      // 材料非线性必须有实体：框架 / 面 / 空模型一律显式拒绝，不猜。
      add(
        'solid-material-nonlinear-requires-solid',
        `${caseLabel} 声明了材料非线性（nonlinearity='material'），但模型里没有体块（solid）构件：` +
          '本期只交付实体 J2（hex8-j2）。框架 / 面的材料非线性（分布塑性 / 纤维截面）未实现；' +
          '请添加体块，或把非线性类型改回「几何」，或改用线性静力。',
        'error',
        name,
      )
    }

    if (hasPlateMembrane) {
      // 纯板 / 纯膜的可用路径只有两条：linear / modal（线性单元）与
      // nonlinear-static（standard / arc-length，共旋单元）。其余一律 fail-closed，
      // 并点名替代方案（线性 / 非线性，或改用 shell）。
      const solution =
        type === 'nonlinear-static' && isRecord(loadCase['spec'])
          ? ((loadCase['spec']['solution'] ?? 'standard') as unknown)
          : undefined
      const geometricPath =
        type === 'nonlinear-static' && (solution === undefined || solution === 'standard' || solution === 'arc-length')
      const supported =
        type === 'linear-static' || type === 'modal' || geometricPath
      if (!supported) {
        add(
          'surface-behavior-analysis-unsupported',
          `${caseLabel} 的分析类型是 ${String(type)}${solution === undefined ? '' : `（solution=${String(solution)}）`}，` +
            '但模型里有纯板 / 纯膜面：纯板 / 纯膜只支持 **linear / modal**（线性 plate4 / membrane4）' +
            '与 **nonlinear-static（standard / arc-length）**（共旋 plate4-corotational / ' +
            'membrane4-corotational）。屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段都没有纯板膜的装配路径；' +
            '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
            '请把该工况改成 linear-static / modal / nonlinear-static（standard 或 arc-length），' +
            '或把这些面的行为改回 shell。',
          'error',
          name,
        )
      }
    }

    if (hasTensionMembrane) {
      // 张拉膜：只允许几何非线性静力（力控制 standard）。弧长法也不行
      // （内核张拉膜只接在力控制 Newton 路径上，见 Model::ensure_no_tension_membrane）。
      const solution =
        type === 'nonlinear-static' && isRecord(loadCase['spec'])
          ? ((loadCase['spec']['solution'] ?? 'standard') as unknown)
          : undefined
      const supported =
        type === 'nonlinear-static' && (solution === undefined || solution === 'standard')
      if (!supported) {
        add(
          'surface-tension-membrane-analysis-unsupported',
          `${caseLabel} 的分析类型是 ${String(type)}${solution === undefined ? '' : `（solution=${String(solution)}）`}，` +
            '但模型里有张拉膜（surface.behavior = tension-membrane）：张拉膜的"张紧 ⇄ 松弛"' +
            '切换与预张力释放只在**几何非线性静力**（nonlinear-static，standard）的 Newton ' +
            '路径上追踪。线性 / 模态 / 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 / 弧长都没有这条' +
            '状态机，按线弹单元凑合求解会得到看起来正常、实际不追踪松弛的结果。' +
            '请把该工况改成 nonlinear-static（standard）；' +
            '需要线性小变形膜请把行为改成 membrane（membrane4 / membrane4-corotational）。',
          'error',
          name,
        )
      }
    }

    const continuesFrom: unknown = loadCase['continuesFrom']
    if (typeof continuesFrom === 'string' && continuesFrom.length > 0) {
      // P4：静力增量续算已落地（ADR-0024 §5），分析与执行都走 `solveChain`。
      // 仍不支持的是**时程续算**（需要瞬态状态传递，内核的瞬态积分不含状态更新）
      // 以及 p-Δ / 弧长 / 位移控制（不是增量状态，文档级校验已拒绝）。
      if (!isSupportedContinuationCase(loadCase)) {
        add(
          'case-continuation-not-implemented',
          `${caseLabel} 使用 continuesFrom（从 ${JSON.stringify(continuesFrom)} 的末态续算），` +
            '但这一类续算目前没有内核入口：静力增量续算（线性静力 / 非线性静力的 standard 解）' +
            '已经落地，而**时程续算**需要瞬态状态（位移 / 速度 / 材料状态）跨分析传递，' +
            '内核的瞬态积分还不含状态更新。**显式拒绝**而不是用静力近似——' +
            '只传刚度不传材料状态会算错而看起来正常。请删除 continuesFrom，或改用静力续算链。',
          'error',
          name,
        )
      }
    }

    if (type === 'staged-construction' && isRecord(loadCase['spec'])) {
      const stages: unknown = loadCase['spec']['stages']
      if (Array.isArray(stages)) {
        for (const stage of stages) {
          if (!isRecord(stage)) continue
          const deactivates: unknown = stage['deactivates']
          const deactivateGroups: unknown = stage['deactivateGroups']
          const hasDeactivates =
            (Array.isArray(deactivates) && deactivates.length > 0) ||
            (Array.isArray(deactivateGroups) && deactivateGroups.length > 0)
          if (hasDeactivates) {
            const groupNote =
              Array.isArray(deactivateGroups) && deactivateGroups.length > 0
                ? `（deactivateGroups = ${deactivateGroups.join('、')} 展开后同样是单元拆除）`
                : ''
            add(
              'case-stage-deactivation-not-implemented',
              `${caseLabel} 的阶段 ${JSON.stringify(stage['name'])} 声明了 deactivates / deactivateGroups` +
                `${groupNote}（单元拆除），但内核的 staged 入口只支持"活动集单调增长"` +
                '（拆除 / 钝化报 INVALID_MODEL），没有单元移除与被拆构件的状态处理。' +
                '请删掉拆除（把拆除后的结构建成独立的工况 / 模型）。',
              'error',
              name,
            )
          }
        }
      }
    }
  }

  // 刚性连接（MPC）只在内核的**静力线性**装配里生效：模态 / 屈曲 / 时程 /
  // 反应谱 / P-Δ / 非线性 / 弧长 / 施工阶段都没有 MPC 入口。文档级按**工况**
  // 报出来，用户在点运行前就知道哪条工况不能用刚性连接（而不是求解时才失败）。
  const rigidLinks = Array.isArray(doc['rigidLinks'])
    ? doc['rigidLinks'].filter((entry) => isRecord(entry))
    : []
  if (rigidLinks.length > 0) {
    for (const loadCase of loadCases) {
      if (!isRecord(loadCase)) continue
      const rawName: unknown = loadCase['name']
      const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : '(未命名工况)'
      let path: string
      try {
        path = caseAnalysisType(loadCase as unknown as AnalysisCase)
      } catch {
        continue // 畸形 spec 已由工况参数检查报告
      }
      if (path === 'linear') continue
      add(
        'rigid-link-analysis-unsupported',
        `荷载工况 ${JSON.stringify(name)} 的分析类型是 ${path}，但文档里有 ${rigidLinks.length} 条` +
          '刚性连接（MPC）：内核 addMPC 只在**静力线性**装配里生效，其余路径没有对应的' +
          '约束一致化。请把该工况改成 linear-static，或删除刚性连接（删掉后两端按铰接传力）。' +
          '注意：同一份文档里可以同时有线性与其它工况，但**只有线性工况**能用刚性连接。',
        'error',
        name,
      )
    }
  }

  // 材料非线性（P5.2b / ADR-0049）的模型级约束：一份模型只有**一张单元表**，
  // 材料非线性会把 8 顶点体块全部派生为 hex8-j2；hex8-j2 只有非线性静力 /
  // 弧长入口，也不能与 hex8-tl（几何+材料耦合未做）共用。
  if (materialNonlinearCases.length > 0) {
    if (nonSolidStructuralMembers.length > 0) {
      add(
        'solid-material-nonlinear-member-kind-unsupported',
        `模型里有 ${nonSolidStructuralMembers.length} 个框架 / 面构件，同时工况 ` +
          `${materialNonlinearCases
            .slice(0, 3)
            .map((entry) => JSON.stringify(entry.name))
            .join('、')} 声明了材料非线性（nonlinearity='material'）：` +
          '本期材料非线性**只有实体 J2（hex8-j2）**，框架 / 面没有分布塑性 / 纤维截面。' +
          '请把这些构件移出模型，或把非线性类型改回「几何」（共旋梁柱 / 壳），或改用线性静力。',
        'error',
        'members',
      )
    }
    if (hasSolid && solidHasGeometricCase) {
      add(
        'solid-material-geometric-mixed',
        '模型里同时有**几何非线性**（缺省 nonlinearity=' +
          "'geometric'）与**材料非线性**（nonlinearity='material'）工况：几何非线性把 8 顶点" +
          '体块派生为 hex8-tl，材料非线性派生为 hex8-j2，而几何 + 材料耦合（hex8_tl + ' +
          'hex8_j2 混用）本期未实现，内核也会显式拒绝。一份模型只有一张单元表，' +
          '请把这些工况拆成两份模型（一份几何非线性、一份材料非线性），或统一改成同一种。',
        'error',
        'loadCases',
      )
    }
    // 其它工况（线性静力 / 模态 / 时程 / 反应谱 / 屈曲 / 阶段 / 几何非线性…）
    // 与材料非线性共用单元表时，hex8-j2 没有对应入口——必须在运行前拒绝，
    // 而不是等求解器报"单元类型不支持"（用户看不出是工况混用造成的）。
    const materialCaseNames = new Set(materialNonlinearCases.map((entry) => entry.name))
    const otherCases = loadCases.filter(
      (entry) =>
        isRecord(entry) &&
        typeof entry['name'] === 'string' &&
        !materialCaseNames.has(entry['name']) &&
        isCaseType(entry['type']),
    )
    if (otherCases.length > 0) {
      add(
        'solid-material-nonlinear-mixed-analysis',
        `模型里同时有材料非线性工况（${materialNonlinearCases
          .slice(0, 3)
          .map((entry) => JSON.stringify(entry.name))
          .join('、')}）与其它工况（${otherCases
          .slice(0, 3)
          .map((entry) => `${JSON.stringify(entry['name'])}（${String(entry['type'])}）`)
          .join('、')}）：一份模型只有一张单元表，材料非线性会把 8 顶点体块全部派生为 ` +
          'hex8-j2，而 hex8-j2 只有非线性静力 / 弧长入口（线性静力 / 模态 / 时程 / 反应谱 / ' +
          '屈曲 / 施工阶段 / 几何非线性都没有）。请把材料非线性工况单独建成一份模型，' +
          '或把其它工况改成本模型内的材料非线性工况。',
        'error',
        'loadCases',
      )
    }
    // 材料 fy：只在被 J2 实体引用时要求（未引用不强制，避免所有材料被迫填）。
    const materialById = new Map<string | number, Record<string, unknown>>()
    const materialsRaw: unknown = doc['materials']
    if (Array.isArray(materialsRaw)) {
      for (const material of materialsRaw) {
        if (!isRecord(material)) continue
        const matId: unknown = material['id']
        if (isV8 && typeof matId === 'string') {
          materialById.set(matId, material)
        } else if (!isV8 && typeof matId === 'number') {
          materialById.set(matId, material)
        }
      }
    }
    const solidMaterialBySectionId = new Map<string, string>()
    if (isV8 && Array.isArray(doc['solidSections'])) {
      for (const section of doc['solidSections']) {
        if (
          isRecord(section) &&
          typeof section['id'] === 'string' &&
          typeof section['materialId'] === 'string'
        ) {
          solidMaterialBySectionId.set(section['id'], section['materialId'])
        }
      }
    }
    const reportedMissing = new Set<string | number>()
    for (const member of solidMembers) {
      const m = member as { readonly sectionId?: unknown; readonly materialId?: unknown }
      const materialId: string | number | undefined = isV8
        ? typeof m.sectionId === 'string'
          ? solidMaterialBySectionId.get(m.sectionId)
          : undefined
        : typeof m.materialId === 'number' && Number.isInteger(m.materialId)
          ? m.materialId
          : undefined
      if (materialId === undefined || reportedMissing.has(materialId)) continue
      const material = materialById.get(materialId)
      if (material === undefined) continue // 悬空材料引用由通用校验报
      const design = isRecord(material['design']) ? material['design'] : undefined
      const fy = isV8 ? design?.['fy'] : material['fy']
      if (typeof fy === 'number' && Number.isFinite(fy) && fy > 0) continue
      reportedMissing.add(materialId)
      add(
        'solid-material-nonlinear-fy-missing',
        `材料 ${formatScalar(material['name'])}（id ${materialId}）没有有效的屈服强度 fy：` +
          '本模型的工况声明了材料非线性（nonlinearity=\'material\'），该材料被实体引用，' +
          'J2 单元需要 fy 作为初始屈服面。请在材料定义里填 fy（MPa，文档层存 Pa）；' +
          '派生不做猜测——缺失时不会退回理想弹塑性或几何非线性。',
        'error',
        materialId,
      )
    }
  }

  // 模态与几何非线性**共用同一份单元表**：有几何非线性工况时 8 顶点体块会派生
  // hex8-tl，而 hex8-tl 没有模态路径（无 TL 一致质量）。这种混合模型必须在
  // 文档层就拒绝——让用户拆成两份模型，而不是等派生出 hex8-tl 后模态报一条
  // "单元类型不支持"的错（那条错会指向单元类型，用户却不知道是自己混了工况）。
  if (hasSolid && solidHasModalCase && solidHasGeometricCase) {
    add(
      'solid-modal-nonlinear-model-mixed',
      '模型里同时有**模态**工况与**几何非线性**（nonlinear-static / arc-length）工况，' +
        '而 8 顶点体块在几何非线性下会派生 hex8-tl——hex8-tl 没有模态路径' +
        '（内核没有 TL 一致质量 / 预应力模态）。一份模型只有一张单元表，' +
        '不能在同一个体块上同时满足两种离散。' +
        '请把模态与几何非线性拆成两份模型，或把模态工况改成线性静力。',
      'error',
      'loadCases',
    )
  }

  return { ok: !issues.some((issue) => issue.severity === 'error'), issues }
}

/**
 * 可用构件的可读清单（错误文案里列出"能填哪些"，而不是只说"找不到"）。
 *
 * 上限 12 个：一份 100 构件的模型把编号全列出来会把错误消息淹掉，而用户真正
 * 需要的只是"这些 id 是合法的"。超过上限时给出总数。
 */
function describeAvailableMembers(memberById: ReadonlyMap<number, DocumentMember>): string {
  const ids = [...memberById.keys()].sort((a, b) => a - b)
  if (ids.length === 0) return '（文档里没有任何构件）'
  const shown = ids.slice(0, 12).map((id) => {
    const kind = memberById.get(id)?.kind
    return `#${id}${typeof kind === 'string' ? ` ${kind}` : ''}`
  })
  const more = ids.length > shown.length ? ` …（共 ${ids.length} 个构件）` : ''
  return `${shown.join('、')}${more}`
}

/**
 * 表格波形各错误码（时程荷载与地面运动共用一套规则、各自的码）。
 *
 * 分成两组而不是加前缀拼串：错误码是**机器可读的稳定标识**（工具表 / 测试 /
 * 界面按它分支），拼接出来的码会在改名时静默失配。
 */
interface TablePointCodes {
  readonly missing: string
  readonly tooFew: string
  readonly order: string
  readonly invalid: string
  readonly tooMany: string
}

const TIMESERIES_TABLE_CODES: TablePointCodes = {
  missing: 'timeseries-points-missing',
  tooFew: 'timeseries-points-too-few',
  order: 'timeseries-points-order',
  invalid: 'timeseries-points-invalid',
  tooMany: 'timeseries-points-too-many',
}

const GROUNDMOTION_TABLE_CODES: TablePointCodes = {
  missing: 'groundmotion-points-missing',
  tooFew: 'groundmotion-points-too-few',
  order: 'groundmotion-points-order',
  invalid: 'groundmotion-points-invalid',
  tooMany: 'groundmotion-points-too-many',
}

/**
 * 表格采样点（`points: { t, a }[]`）的校验（ADR-0026 §①）。
 *
 * 返回 `true` 表示形状可用（≥ 2 点、时间严格递增、全部有限、未超上限）。
 * 逐条规则都单独报码：用户需要知道"是少了点、还是时间没排好"，因为修法不同。
 *
 * **时间非递增只报第一处**：后面每一对都会接着逆序，把同一类问题刷屏 100 条
 * 只会淹没真正要改的那一处。
 */
function checkTablePoints(
  points: unknown,
  label: string,
  subject: string,
  add: AddIssue,
  codes: TablePointCodes,
): boolean {
  if (points === undefined) {
    add(
      codes.missing,
      `${label} 是 table（表格）波形，但缺少 points（采样点）：` +
        '请给出至少 2 个 { t, a } 采样点，t 单位 s 且严格递增，a 单位随用途。',
      'error',
      subject,
    )
    return false
  }
  if (!Array.isArray(points)) {
    add(
      codes.missing,
      `${label} 的 points 必须是数组（实际 ${describeValue(points)}）：` +
        '每一项是 { t: 时刻(s), a: 幅值 }。',
      'error',
      subject,
    )
    return false
  }
  if (points.length < 2) {
    add(
      codes.tooFew,
      `${label} 的 points 只有 ${points.length} 点：表格波形至少需要 2 个采样点` +
        '（少于 2 点无法定义插值区间）。',
      'error',
      subject,
    )
    return false
  }
  if (points.length > MAX_TIME_SERIES_POINTS) {
    add(
      codes.tooMany,
      `${label} 的 points 有 ${points.length} 点，超过上限 ${MAX_TIME_SERIES_POINTS} 点：` +
        '表格逐点跨 wasm 边界传给内核，请先**重采样**到更少的点（例如按分析步长取包络），' +
        '而不是截断——截断会让分析窗内的波形静默变成另一段。',
      'error',
      subject,
    )
    return false
  }
  let previous: number | undefined
  for (const [index, point] of points.entries()) {
    if (!isRecord(point)) {
      add(
        codes.invalid,
        `${label} 的 points 第 ${index + 1} 点不是对象（实际 ${describeValue(point)}）：` +
          '每点应为 { t, a }。',
        'error',
        subject,
      )
      continue
    }
    const t: unknown = point['t']
    const a: unknown = point['a']
    if (!isFiniteNumber(t)) {
      add(
        codes.invalid,
        `${label} 的 points 第 ${index + 1} 点的 t=${describeValue(t)} 不是有限数` +
          '（单位 s，必须递增）。',
        'error',
        subject,
      )
    }
    if (!isFiniteNumber(a)) {
      add(
        codes.invalid,
        `${label} 的 points 第 ${index + 1} 点的 a=${describeValue(a)} 不是有限数：` +
          'NaN / Infinity 会让整条位移历史变成 NaN，内核不会报错。',
        'error',
        subject,
      )
    }
    if (!isFiniteNumber(t)) continue
    if (previous !== undefined && t <= previous) {
      add(
        codes.order,
        `${label} 的 points 时间必须严格递增：第 ${index + 1} 点 t=${formatScalar(t)} ` +
          `不大于第 ${index} 点 t=${formatScalar(previous)}（第一处逆序）。` +
          '请按 t 升序重排，并删除重复时刻。',
        'error',
        subject,
      )
      // 只报第一处；后面的点不参与后续比较（否则每个相邻对都报一次）。
      break
    }
    previous = t
  }
  return true
}

/**
 * 命名质量源的**定义级**校验：名字唯一 + 单条定义内容。
 *
 * 单条内容（自重开关、样式可转质量、附加质量 6 分量）由
 * {@link massSourceDefinitionIssues} 统一实现——与 store 的写入口共用一份，
 * 不会出现"界面能存、打开才报坏"的两套标准。这里只补**跨条目**的名字唯一性。
 */
function checkMassSourceDefinitions(
  massSources: readonly MassSourceDef[],
  patternByName: ReadonlyMap<string, LoadPattern>,
  add: AddIssue,
): void {
  const context = { patternByName }
  const names = new Set<string>()
  massSources.forEach((massSource, index) => {
    const rawName: unknown = massSource['name']
    const name = typeof rawName === 'string' ? rawName : ''
    const label =
      name === '' ? `质量源 massSources[${index}]` : `质量源 ${JSON.stringify(name)}`
    const subject = name === '' ? `massSources[${index}]` : name
    if (name.trim() === '') {
      add(
        'mass-source-name-invalid',
        `massSources[${index}].name 必须是非空字符串（实际 ${describeValue(rawName)}）；` +
          '工况按名字引用质量源，名字缺失等于无法被引用。',
        'error',
        subject,
      )
    } else if (names.has(name)) {
      add(
        'mass-source-name-duplicate',
        `质量源名 ${JSON.stringify(name)} 重复；工况按名字引用质量源，` +
          '重名会让"引用的是哪一条"变成不确定。请改名。',
        'error',
        subject,
      )
    } else {
      names.add(name)
    }
    for (const issue of massSourceDefinitionIssues(massSource, label, `massSources[${index}]`, context)) {
      add(issue.code, issue.message, 'error', subject)
    }
  })
}

/**
 * 时程函数的**定义级**校验：id / 名字唯一与可读性 + 波形参数。
 *
 * 波形规则不在这里重写：{@link inspectTimeFunctionWaveform} 是文档校验、
 * 编辑端点与派生层共用的唯一实现。
 */
function checkTimeFunctionDefinitions(functions: readonly TimeFunction[], add: AddIssue): void {
  const names = new Set<string>()
  functions.forEach((timeFunction, index) => {
    const rawName: unknown = timeFunction['name']
    const name = typeof rawName === 'string' ? rawName : ''
    const label =
      name === ''
        ? `时程函数 timeFunctions[${index}]`
        : `时程函数 ${JSON.stringify(name)}`
    const subject = name === '' ? `timeFunctions[${index}]` : name
    if (name.trim() === '') {
      add(
        'time-function-name-invalid',
        `timeFunctions[${index}].name 必须是非空字符串（实际 ${describeValue(rawName)}）；` +
          '工况按名字引用时程函数，名字缺失等于无法被引用。',
        'error',
        subject,
      )
    } else if (names.has(name)) {
      add(
        'time-function-name-duplicate',
        `时程函数名 ${JSON.stringify(name)} 重复；工况按名字引用函数，` +
          '重名会让"引用的是哪条波形"变成不确定。请改名。',
        'error',
        subject,
      )
    } else {
      names.add(name)
    }

    const note: unknown = timeFunction['note']
    if (note !== undefined && typeof note !== 'string') {
      add(
        'time-function-note-invalid',
        `${label} 的 note=${describeValue(note)} 必须是字符串（备注不参与计算）；请修正或删除。`,
        'warning',
        subject,
      )
    }

    const inspected = inspectTimeFunctionWaveform(
      timeFunction,
      label,
      `timeFunctions[${index}]`,
    )
    for (const issue of inspected.issues) {
      add(issue.code, issue.message, 'error', subject)
    }
  })
}

/**
 * 命名反应谱定义：名字唯一 + 单条内容（点列 / 阻尼 / 单位 / 插值）。
 *
 * 引用（工况的 `spec.spectrumId`）不在这里查：调用方持有 id → 定义表，
 * 在工况循环里报 `case-spectrum-not-found` / `case-spectrum-id-invalid`。
 */
function checkResponseSpectrumDefinitions(
  spectra: readonly ResponseSpectrumDef[],
  add: AddIssue,
): void {
  const names = new Set<string>()
  spectra.forEach((spectrum, index) => {
    const rawName: unknown = spectrum['name']
    const name = typeof rawName === 'string' ? rawName : ''
    const label =
      name === ''
        ? `反应谱 responseSpectra[${index}]`
        : `反应谱 ${JSON.stringify(name)}`
    const subject = name === '' ? `responseSpectra[${index}]` : name
    if (name.trim() !== '') {
      if (names.has(name)) {
        add(
          'response-spectrum-name-duplicate',
          `反应谱名 ${JSON.stringify(name)} 重复；谱名是列表与报告里唯一的可读标识，` +
            '重名会让用户与报告无法指认是哪一条。请改名。',
          'error',
          subject,
        )
      } else {
        names.add(name)
      }
    }
    for (const issue of responseSpectrumDefinitionIssues(
      spectrum,
      label,
      `responseSpectra[${index}]`,
    )) {
      add(issue.code, issue.message, 'error', subject)
    }
  })
}

/** `timeHistoryLoads` / `groundMotionFunction` 的检查结果（主循环用它判空激励）。 */
interface TimeHistoryFunctionInputs {
  /** 声明的时程荷载条数（含非法条目：只要声明了就不该再报"没有激励"）。 */
  readonly loadCount: number
  /** 是否声明了地面加速度函数（合法性由本函数自己的问题码表达）。 */
  readonly groundMotionDeclared: boolean
}

/**
 * 时程工况新式输入（「样式 + 函数」）的校验。
 *
 * 与 legacy `spec.loads` / `spec.groundMotion` **互斥**：同一工况同时给新旧字段
 * 会让同一批荷载被施加两次（内联一次、函数一次），结果直接错，所以是 error。
 *
 * 样式只支持节点荷载：线 / 面 / 温度 / 应变 / 强制位移一旦出现在被引用的样式里，
 * 就显式报错并点名是哪种——静默忽略会得到"看起来算完、实际偏小"的结果。
 */
function checkTimeHistoryFunctionInputs(
  spec: Readonly<Record<string, unknown>>,
  caseLabel: string,
  subject: string,
  patternByName: ReadonlyMap<string, LoadPattern>,
  timeFunctionByName: ReadonlyMap<string, TimeFunction>,
  add: AddIssue,
): TimeHistoryFunctionInputs {
  const rawLoads: unknown = spec['timeHistoryLoads']
  const rawGroundMotion: unknown = spec['groundMotionFunction']
  const hasLegacy = spec['loads'] !== undefined || spec['groundMotion'] !== undefined
  const hasFunctionInputs = rawLoads !== undefined || rawGroundMotion !== undefined
  if (hasLegacy && hasFunctionInputs) {
    add(
      'case-time-history-input-mode-mixed',
      `${caseLabel} 同时给了 legacy 逐点输入（spec.loads / spec.groundMotion）与` +
        '新式「样式 + 函数」输入（spec.timeHistoryLoads / spec.groundMotionFunction）：' +
        '两套输入会让同一批激励被**施加两次**，时程结果直接错。' +
        '请二选一：新文档用样式 + 函数（推荐），旧文档要保留逐点定义就先清除新式字段。',
      'error',
      subject,
    )
  }

  /** 参与系数：缺省 1；显式给出时必须是有限非零数（0 等于不施加，会静默消失）。 */
  const checkScale = (value: unknown, path: string): void => {
    if (value === undefined) return
    if (!isFiniteNumber(value) || value === 0) {
      add(
        'time-history-scale-invalid',
        `${caseLabel} 的 ${path}=${describeValue(value)} 非法：系数必须是有限的非零数` +
          '（缺省 1；0 等于不施加该荷载，会在结果里静默消失）。',
        'error',
        subject,
      )
    }
  }

  let loadCount = 0
  if (rawLoads !== undefined) {
    const label = `${caseLabel} 的 spec.timeHistoryLoads`
    if (!Array.isArray(rawLoads)) {
      add(
        'time-history-loads-invalid',
        `${label} 必须是数组（实际 ${describeValue(rawLoads)}）：` +
          '每项是 { pattern: 荷载样式名, function: 时程函数名, scale?: 系数 }。',
        'error',
        subject,
      )
    } else {
      loadCount = rawLoads.length
      rawLoads.forEach((entry, index) => {
        const rowLabel = `${label} 第 ${index + 1} 项`
        if (!isRecord(entry)) {
          add(
            'time-history-load-invalid',
            `${rowLabel} 必须是对象（实际 ${describeValue(entry)}）：` +
              '应为 { pattern, function, scale? }。',
            'error',
            subject,
          )
          return
        }
        const patternName: unknown = entry['pattern']
        let pattern: LoadPattern | undefined
        if (typeof patternName !== 'string' || patternName.trim() === '') {
          add(
            'time-history-pattern-missing',
            `${rowLabel} 缺少非空字符串 pattern（荷载样式名）；` +
              `现有样式：${[...patternByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'}。`,
            'error',
            subject,
          )
        } else {
          pattern = patternByName.get(patternName)
          if (pattern === undefined) {
            add(
              'time-history-pattern-missing',
              `${rowLabel} 引用了不存在的荷载样式 ${JSON.stringify(patternName)}；` +
                '工况按名字绑定样式，样式被删掉 / 改名后必须同步修正。' +
                `现有样式：${[...patternByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'}。`,
              'error',
              subject,
            )
          }
        }

        const functionName: unknown = entry['function']
        if (typeof functionName !== 'string' || functionName.trim() === '') {
          add(
            'time-history-function-missing',
            `${rowLabel} 缺少非空字符串 function（时程函数名）；` +
              `现有函数：${[...timeFunctionByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空，请先在「定义 → 时程函数…」新建）'}。`,
            'error',
            subject,
          )
        } else if (!timeFunctionByName.has(functionName)) {
          add(
            'time-history-function-missing',
            `${rowLabel} 引用了不存在的时程函数 ${JSON.stringify(functionName)}；` +
              '工况按名字绑定函数，函数被删掉 / 改名后必须同步修正。' +
              `现有函数：${[...timeFunctionByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'}。`,
            'error',
            subject,
          )
        }
        checkScale(entry['scale'], `timeHistoryLoads[${index}].scale`)

        if (pattern !== undefined) {
          const patternLabel =
            `${rowLabel} 引用的荷载样式 ${JSON.stringify(typeof patternName === 'string' ? patternName : '?')}`
          checkTimeHistoryPatternNodesOnly(pattern, patternLabel, subject, add)
        }
      })
    }
  }

  let groundMotionDeclared = false
  if (rawGroundMotion !== undefined) {
    groundMotionDeclared = true
    const label = `${caseLabel} 的 spec.groundMotionFunction`
    if (!isRecord(rawGroundMotion)) {
      add(
        'groundmotion-function-invalid',
        `${label} 必须是对象（实际 ${describeValue(rawGroundMotion)}）：` +
          "应为 { dof: 'UX' | 'UY' | 'UZ', function: 时程函数名, scale?: 系数 }。",
        'error',
        subject,
      )
    } else {
      const dof: unknown = rawGroundMotion['dof']
      if (!isGroundMotionDof(dof)) {
        add(
          'groundmotion-function-dof-invalid',
          `${label} 的 dof=${describeValue(dof)} 非法：只支持平动方向 ` +
            `${GROUND_MOTION_DOFS.join(' / ')}（X / Y / Z 向基底加速度）；` +
            '转动地面运动没有工程含义。',
          'error',
          subject,
        )
      }
      const functionName: unknown = rawGroundMotion['function']
      if (typeof functionName !== 'string' || functionName.trim() === '') {
        add(
          'groundmotion-function-missing',
          `${label} 缺少非空字符串 function（时程函数名）；` +
            `现有函数：${[...timeFunctionByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'}。`,
          'error',
          subject,
        )
      } else if (!timeFunctionByName.has(functionName)) {
        add(
          'groundmotion-function-missing',
          `${label} 引用了不存在的时程函数 ${JSON.stringify(functionName)}；` +
            `现有函数：${[...timeFunctionByName.keys()].map((name) => JSON.stringify(name)).join('、') || '（空）'}。`,
          'error',
          subject,
        )
      }
      checkScale(rawGroundMotion['scale'], 'groundMotionFunction.scale')
    }
  }

  return { loadCount, groundMotionDeclared }
}

/**
 * 被时程荷载引用的样式必须**只含节点荷载**。
 *
 * 线 / 面 / 温度 / 应变 / 强制位移没有"结点自由度上的时间函数"这一对应物；
 * 静默忽略会让用户以为满荷载的工况其实只施加了一部分。错误消息点名具体种类，
 * 用户才知道该拆样式还是换输入方式。
 */
function checkTimeHistoryPatternNodesOnly(
  pattern: LoadPattern,
  patternLabel: string,
  subject: string,
  add: AddIssue,
): void {
  const loads: unknown = pattern['loads']
  if (!Array.isArray(loads)) {
    add(
      'time-history-pattern-loads-invalid',
      `${patternLabel} 的 loads 必须是数组（实际 ${describeValue(loads)}）；` +
        '无法判断其中是否只有节点荷载。',
      'error',
      subject,
    )
    return
  }
  const unsupported = new Set<string>()
  let nodalCount = 0
  for (const load of loads) {
    if (!isRecord(load)) continue
    const kind: unknown = load['kind']
    if (kind === 'nodal') {
      nodalCount += 1
    } else if (typeof kind === 'string' && kind.length > 0) {
      unsupported.add(kind)
    }
  }
  if (unsupported.size > 0) {
    add(
      'time-history-pattern-kind-unsupported',
      `${patternLabel} 含 ${[...unsupported].join(' / ')} 荷载；` +
        '时程荷载暂只支持**节点荷载**样式。请把时程荷载拆到只含 nodal 荷载的样式上，' +
        '或把这些荷载改写成等效节点时程荷载（目前不做自动等效，避免静默近似）。',
      'error',
      subject,
    )
  } else if (nodalCount === 0) {
    add(
      'time-history-pattern-no-nodal',
      `${patternLabel} 里没有节点荷载（loads 为空或只有其它种类）：` +
        '该样式不会产生任何时程外力。请补上 NodalLoad，或换一个含节点荷载的样式。',
      'error',
      subject,
    )
  }
}

/**
 * 时程工况的**地面运动**（`spec.groundMotion`）校验（ADR-0026 §②）。
 *
 * 返回 `true` 表示工况**声明了**地面运动（无论合法性）——调用方用它决定
 * "没有外载"是否成立：地面运动本身就是激励，合法与否由这里的问题码表达，
 * 不该再叠一条"没有荷载"的误导性错误。
 *
 * 单位固定为 **m/s²**（基底加速度），不是 N / N·m；波形规则与时间序列荷载同一套。
 */
function checkDocumentGroundMotion(
  spec: unknown,
  caseLabel: string,
  subject: string,
  add: AddIssue,
): boolean {
  const raw: unknown = isRecord(spec) ? spec['groundMotion'] : undefined
  if (raw === undefined) return false
  const label = `${caseLabel} 的 spec.groundMotion`
  if (!isRecord(raw)) {
    add(
      'groundmotion-invalid',
      `${label} 必须是对象（实际 ${describeValue(raw)}）：` +
        "应为 { dof: 'UX' | 'UY' | 'UZ', kind: 'const' | 'linear' | 'trig' | 'table', ... }。",
      'error',
      subject,
    )
    return true
  }

  const dof: unknown = raw['dof']
  if (!isGroundMotionDof(dof)) {
    add(
      'groundmotion-dof-invalid',
      `${label} 的 dof=${describeValue(dof)} 非法：只支持平动方向 ` +
        `${GROUND_MOTION_DOFS.join(' / ')}（X / Y / Z 向基底加速度）。` +
        '转动地面运动没有工程含义，内核会显式拒绝，文档层也不接受。',
      'error',
      subject,
    )
  }

  const kind: unknown = raw['kind']
  if (!isTimeSeriesKind(kind)) {
    add(
      'groundmotion-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 非法：可用值 const（常量）、` +
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）、table（离散表格，用 points）。',
      'error',
      subject,
    )
    return true
  }

  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => raw[field] !== undefined)
    if (mixed.length > 0) {
      add(
        'groundmotion-table-params',
        `${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}：` +
          '表格波形只按 points 求值，a/b/c 会被忽略。请删除 a/b/c 以免误导。',
        'error',
        subject,
      )
    }
    checkTablePoints(raw['points'], label, subject, add, GROUNDMOTION_TABLE_CODES)
    return true
  }

  // 闭式波形：points 没有意义
  if (raw['points'] !== undefined) {
    add(
      'groundmotion-points-unexpected',
      `${label} 的 kind=${kind} 不是 table，却给了 points：` +
        "闭式波形（const / linear / trig）不使用采样点，points 会被忽略。" +
        "请改用 kind: 'table'，或删除 points。",
      'error',
      subject,
    )
  }

  const a: unknown = raw['a']
  if (!isFiniteNumber(a)) {
    add(
      'groundmotion-a-invalid',
      `${label} 是 ${kind}（闭式波形），但 a=${describeValue(a)} 不是有限数：` +
        '地面运动的 a 是**基底加速度（m/s²）**，const / linear / trig 都必须给出。',
      'error',
      subject,
    )
  }
  const b: unknown = raw['b']
  if (kind === 'trig') {
    if (!isFiniteNumber(b) || b <= 0) {
      add(
        'groundmotion-period-invalid',
        `${label} 是 trig（简谐）地面运动，但周期 b=${describeValue(b)} 不是正数：` +
          '简谐时程 a·sin(2πt/b + c) 的周期必须 > 0（单位 s），否则没有定义的时程。',
        'error',
        subject,
      )
    }
  } else if (b !== undefined && !isFiniteNumber(b)) {
    add(
      'groundmotion-slope-invalid',
      `${label} 是 ${kind} 波形，但 b=${describeValue(b)} 不是有限数；缺省为 0。`,
      'error',
      subject,
    )
  }
  const c: unknown = raw['c']
  if (c !== undefined && !isFiniteNumber(c)) {
    add(
      'groundmotion-phase-invalid',
      `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      'error',
      subject,
    )
  }
  return true
}

/**
 * 时程荷载（`spec.loads`）的校验。
 *
 * **施加点必须是构件端点（`target`）**：`node` 是派生值，增删构件后会指向
 * 另一个结点——那不是可以静默接受的近似。旧文档（只有 `node`）报
 * `timeseries-target-missing` error，提示改成 `{ target: { member, end } }`；
 * 派生层仍保留 `node` 的回退读法，但**校验不放过它**（界面/校验一律要求 target）。
 *
 * 返回条目数：调用方用它区分"声明了时程荷载"与"没有外载"。
 */
function checkDocumentTimeSeries(
  raw: unknown,
  caseLabel: string,
  subject: string,
  memberById: ReadonlyMap<number, DocumentMember>,
  add: AddIssue,
): number {
  if (raw === undefined) return 0
  if (!Array.isArray(raw)) {
    add(
      'document-malformed',
      `${caseLabel} 的 spec.loads 必须是时间序列荷载数组（实际 ${describeValue(raw)}）：` +
        '每一项是 { target: { member, end }, dof, kind: "const" | "linear" | "trig" | "table", ' +
        'a?, b?, c?, points? }（table 用 points）；已跳过时程荷载检查。',
      'error',
      subject,
    )
    return 0
  }
  raw.forEach((entry, index) => {
    checkDocumentTimeSeriesEntry(entry, index, caseLabel, subject, memberById, add)
  })
  return raw.length
}

/** 单条时间序列荷载的字段校验；`entry` 来自外部 JSON，必须按 unknown 处理。 */
function checkDocumentTimeSeriesEntry(
  entry: unknown,
  index: number,
  caseLabel: string,
  subject: string,
  memberById: ReadonlyMap<number, DocumentMember>,
  add: AddIssue,
): void {
  const label = `${caseLabel} 的 spec.loads 第 ${index} 项`
  if (!isRecord(entry)) {
    add(
      'document-malformed',
      `${label} 必须是对象（实际 ${describeValue(entry)}）：` +
        '每项应为 { target: { member, end }, dof, kind, a?, b?, c?, points? }。',
      'error',
      subject,
    )
    return
  }

  // ── 施加点：必须是构件端点 ────────────────────────────────────
  const target = entry['target']
  if (target === undefined) {
    const node = entry['node']
    add(
      'timeseries-target-missing',
      `${label} 缺少 target（施加点）：` +
        (node === undefined
          ? '请给出 { target: { member: 构件 id, end: "i" | "j" }, ... }。'
          : `它只有 node=${describeValue(node)}——那是**派生后**的分析结点号，` +
            '增删构件后会悄悄指向另一个结点。请改成构件端点 ' +
            '{ target: { member: 构件 id, end: "i" | "j" } }。') +
        `可用构件：${describeAvailableMembers(memberById)}。`,
      'error',
      subject,
    )
  } else if (!isRecord(target)) {
    add(
      'document-malformed',
      `${label} 的 target 必须是对象（实际 ${describeValue(target)}）：` +
        '应为 { member: 构件 id, end: "i" | "j" }。',
      'error',
      subject,
    )
  } else {
    const member = target['member']
    const end = target['end']
    const referencedMember = typeof member === 'number' ? memberById.get(member) : undefined
    if (typeof member !== 'number' || !Number.isInteger(member) || member <= 0) {
      add(
        'timeseries-target-member-invalid',
        `${label} 的 target.member=${describeValue(member)} 不是正整数构件 id；` +
          `请改成已有构件的编号。可用构件：${describeAvailableMembers(memberById)}。`,
        'error',
        subject,
      )
    } else if (!memberById.has(member)) {
      add(
        'timeseries-target-member-missing',
        `${label} 的施加点引用不存在的构件 ${formatScalar(member)}；` +
          '时程荷载锚在构件端点上（ADR-0017 §七），请修正引用。' +
          `可用构件：${describeAvailableMembers(memberById)}。`,
        'error',
        subject,
      )
    } else if (!includesValue(MEMBER_ENDS, end)) {
      add(
        'timeseries-target-end-invalid',
        `${label} 的 target.end=${describeValue(end)} 不被识别；` +
          `可用值：${MEMBER_ENDS.join(' / ')}（i = 第一个控制点，j = 最后一个控制点）。`,
        'error',
        subject,
      )
    } else if (referencedMember !== undefined && isLoadOnlyDocumentMember(referencedMember)) {
      add(
        'timeseries-target-load-only',
        `${label} 的施加点落在只导荷面（surface.behavior = none，构件 ${formatScalar(member)}）上：` +
          '它不参与刚度、不派生单元，时程荷载没有可作用的结点。' +
          '请把施加点改到周边框架的端点，或把该构件的 surface.behavior 改成 shell。',
        'error',
        subject,
      )
    }
  }

  // `node` 在新文档里只是"上一次解析到的结点号"备忘：值坏了不影响计算，
  // 但也不能悄悄忽略——用户会以为它还在起作用。
  const node = entry['node']
  if (target !== undefined && node !== undefined) {
    if (typeof node !== 'number' || !Number.isInteger(node) || node <= 0) {
      add(
        'timeseries-node-invalid',
        `${label} 的 node=${describeValue(node)} 不是正整数；它只作为"上次解析到的结点号"` +
          '备忘使用，施加点以 target 为准。请删除该字段或修正它。',
        'warning',
        subject,
      )
    }
  }

  const dof = entry['dof']
  if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0 || dof > 5) {
    add(
      'timeseries-dof-invalid',
      `${label} 的 dof=${describeValue(dof)} 非法：必须是 0…5 的整数（uX/uY/uZ/θX/θY/θZ）。` +
        '超过模型每结点自由度数时，派生会再显式失败一次。',
      'error',
      subject,
    )
  }
  const kind = entry['kind']
  if (!isTimeSeriesKind(kind)) {
    add(
      'timeseries-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 非法：可用值 const（常量）、` +
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）、table（离散表格，用 points）。',
      'error',
      subject,
    )
  }
  // 表格波形（ADR-0026 §①）：只按 points 求值，闭式参数 a/b/c 不参与。
  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => entry[field] !== undefined)
    if (mixed.length > 0) {
      add(
        'timeseries-table-params',
        `${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}：` +
          'table 波形不看 a/b/c，请删除以免误导（表格只按 points 线性插值，区间外取端点值）。',
        'error',
        subject,
      )
    }
    checkTablePoints(entry['points'], label, subject, add, TIMESERIES_TABLE_CODES)
    return
  }
  // 非 table 却给了 points：闭式波形不使用采样点，静默忽略会让用户以为表格生效了。
  if (entry['points'] !== undefined) {
    add(
      'timeseries-points-unexpected',
      `${label} 的 kind=${describeValue(kind)} 不是 table，却给了 points：` +
        '闭式波形（const / linear / trig）不使用采样点，points 会被忽略。' +
        "请改用 kind: 'table'，或删除 points。",
      'error',
      subject,
    )
  }
  const a = entry['a']
  if (!isFiniteNumber(a)) {
    add(
      'timeseries-a-invalid',
      `${label} 的 a=${describeValue(a)} 必须是有限数（N 或 N·m，随自由度）：` +
        '它是常量值 / 线性初值 / 简谐幅值；NaN / Infinity 会让整条位移历史变成 NaN。',
      'error',
      subject,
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
        subject,
      )
    }
  } else if (b !== undefined && !isFiniteNumber(b)) {
    add(
      'timeseries-slope-invalid',
      `${label} 是 linear（线性）荷载，但斜率 b=${describeValue(b)} 不是有限数；缺省为 0。`,
      'error',
      subject,
    )
  }
  const c = entry['c']
  if (c !== undefined && !isFiniteNumber(c)) {
    add(
      'timeseries-phase-invalid',
      `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      'error',
      subject,
    )
  }
}

/** 6 个有限分量的向量（弹簧刚度 / 沉降共用）。 */
function isSpringVector(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => isFiniteNumber(component))
  )
}

/**
 * **支座力学字段**的共享校验（预设 / 掩码 / 弹簧 / 沉降 / 自定义空支座）。
 *
 * v6 `Support`（挂在构件端点上）与 v7 `JointSupport`（挂在结点上）的力学语义
 * 逐项相同——ADR-0057 只把锚点从"支座实体"搬成"结点属性"。两套校验器**必须**
 * 复用同一份实现：各写一遍迟早漂移成"v6 放过、v7 拒收"（或反过来），用户无法
 * 判断该信哪一层。
 *
 * 标签与 subject 由调用方给：v6 是「支座 7」+ 支座 id；v7 是「结点 3 的支座」+
 * joint id（ADR-0057 §7 要求 subject = joint id）。错误码一律 `support-*`：
 * 规则本身没变，变的只是锚点。
 */
function checkSupportMechanics(
  support: JointSupport,
  label: string,
  subject: number | undefined,
  add: AddIssue,
): void {
  const rawPreset: unknown = support.preset
  const presetKnown = includesValue(SUPPORT_PRESETS, rawPreset)
  if (!presetKnown) {
    add(
      'support-preset-unknown',
      `${label}：预设 ${describeValue(rawPreset)} 不被本程序识别；` +
        `可用值：${SUPPORT_PRESETS.join(' / ')}。请升级程序或修正该值。`,
      'warning',
      subject,
    )
  }

  // `custom` 没有预设默认掩码：六个自由度由 `fixed` 显式给出。
  // 这是"预设 ↔ 掩码唯一映射"规则的唯一例外（见 `Support` / `JointSupport` 契约）。
  const presetIsCustom = presetKnown && rawPreset === 'custom'

  const fixed = support.fixed
  if (fixed !== undefined) {
    if (!Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
      add(
        'support-mask-out-of-range',
        `${label}：固定掩码 ${formatScalar(fixed)} 超出 6 位范围（0–63）；` +
          '6 个自由度之外没有位可固定，越界掩码会被当作别的自由度解释。',
        'error',
        subject,
      )
    } else if (presetKnown && !presetIsCustom) {
      const expected = supportPresetFixed(support.preset)
      if (fixed !== expected) {
        add(
          'support-mask-preset-mismatch',
          `${label}：预设是 ${formatScalar(support.preset)}，按唯一映射应为 ${expected ?? 0}` +
            `（0b${(expected ?? 0).toString(2).padStart(6, '0')}），实际 fixed=${formatScalar(fixed)}` +
            `（0b${fixed.toString(2).padStart(6, '0')}）；两套真相会让派生结果取决于读哪一边，` +
            '请改正掩码或改预设。',
          'error',
          subject,
        )
      }
    }
  }

  // 有效固定掩码：给了 fixed 以它为准，否则按预设的唯一映射解析。
  // 下面的"约束 + 弹簧"冲突检查要用它——`preset: 'pinned'` 本身就意味着
  // 三个平动被固定，只看显式 `fixed` 会漏掉未写掩码的支座。
  const effectiveFixed =
    fixed !== undefined
      ? Number.isInteger(fixed) && fixed >= 0 && fixed <= 0b111111
        ? fixed
        : undefined
      : presetKnown
        ? supportPresetFixed(support.preset)
        : undefined

  const springs = support.springs
  if (springs !== undefined) {
    if (!isSpringVector(springs)) {
      add(
        'support-springs-invalid',
        `${label}：弹簧刚度必须是 6 个有限数值（N/m、N·m/rad）；非法值会污染刚度矩阵。`,
        'error',
        subject,
      )
    } else if (springs.some((stiffness) => stiffness < 0)) {
      add(
        'support-springs-negative',
        `${label}：弹簧刚度 ${describeValue(springs)} 含负值：` +
          '负刚度会让结构自激失稳、刚度矩阵非正定，刚度分量必须 ≥ 0。' +
          '若本意是让该自由度自由，请填 0（0 = 不连接，不是无穷大刚度）。',
        'error',
        subject,
      )
    } else if (support.preset === 'spring' && springs.every((stiffness) => stiffness === 0)) {
      add(
        'support-springs-missing',
        `${label}：预设是弹性（spring），但 springs 的 6 个分量全为 0：` +
          '六向都不连接等于一个什么都不约束的空支座（模型可能奇异）。' +
          '请给至少一个有刚度的分量，或把预设改为固定类。',
        'error',
        subject,
      )
    }
  } else if (support.preset === 'spring') {
    add(
      'support-springs-missing',
      `${label}：预设是弹性（spring），但没有给出弹簧刚度；` +
        '请补 6 个分量，或把预设改为不带刚度的形式。',
      'error',
      subject,
    )
  }

  const settlement = support.settlement
  const settlementValid = settlement !== undefined && isSpringVector(settlement)
  if (settlement !== undefined && !settlementValid) {
    add(
      'support-settlement-invalid',
      `${label}：沉降必须是 6 个有限数值（平动 m、转动 rad）；` +
        '非法值会变成无法解释的强制位移。' +
        '注意符号：结点没有局部基时值沿该分量的**全局正方向**，' +
        '有局部基时沿对应**局部轴的正方向**——向下沉降 δ（全局 Z 向上、无局部基）请写 -δ，' +
        '派生不会替用户翻转符号。',
      'error',
      subject,
    )
  }

  // 自定义预设的空掩码 / 空模型：`custom` 的意义就是显式给出约束组合，
  // `fixed: 0` 且没有正弹簧 / 非零沉降等于一个什么都不约束的空支座
  // （求解时模型可能奇异）。这里报 error 而不是让派生在求解时抛 `support-empty`。
  if (presetIsCustom) {
    if (fixed === undefined) {
      add(
        'support-custom-mask-missing',
        `${label}：预设是自定义（custom），但没有给出 fixed 掩码：` +
          '自定义预设没有默认映射，必须显式写出 6 个自由度里哪些被固定（0–63 整数）。' +
          '如果只想加弹簧，请写 fixed: 0 并给出非零弹簧刚度；如果只想固定部分自由度，' +
          '请按 [uX,uY,uZ,rX,rY,rZ] 位序给出掩码（例如只固定 uX 与 rZ = 33）。',
        'error',
        subject,
      )
    } else if (
      Number.isInteger(fixed) &&
      fixed >= 0 &&
      fixed <= 0b111111 &&
      fixed === 0 &&
      !(springs !== undefined && isSpringVector(springs) && springs.some((value) => value > 0)) &&
      !(
        settlement !== undefined &&
        isSpringVector(settlement) &&
        settlement.some((value) => value !== 0)
      )
    ) {
      add(
        'support-custom-empty',
        `${label}：预设是自定义（custom），但 fixed=0 且没有正弹簧 / 非零沉降：` +
          '不约束任何自由度，等于一个空支座（求解时会被当成没有约束，模型可能奇异）。' +
          '请至少勾选一个自由度（fixed > 0），或给出至少一个正弹簧刚度 / 非零沉降。',
        'error',
        subject,
      )
    }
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
        `${label}在${conflicts.join('、')}上既约束又加弹簧：` +
          '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL），' +
          '请二选一。同一结点的不同自由度可以分别固定 / 加弹簧，' +
          '例如 pinned + 转动弹簧（半刚性支座）是允许的。',
        'error',
        subject,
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
    support.preset !== 'custom' &&
    springs !== undefined &&
    isSpringVector(springs) &&
    springs.some((stiffness) => stiffness !== 0)
  ) {
    add(
      'support-springs-with-fixed-preset',
      `${label}：预设是 ${formatScalar(support.preset)}（固定类），` +
        '却又给了非零弹簧刚度：未被固定掩码约束的自由度上弹簧会生效；' +
        '若本意是固定支座，请删除 springs；若本意是半刚性支座，可保留，' +
        '但请确认弹簧只落在未固定的自由度上（同一自由度两者都有会报 support-springs-conflict）。',
      'warning',
      subject,
    )
  }
}

/* ═══════════════════════════════════════════════════════════════════════
 * v8 校验：joints 一等实体 + 材料对象 / 截面 parts 组合
 *
 * 独立函数而不是给 v6 校验器加分支：v6 校验器所有几何检查都直接读
 * `member.points / corners / vertices`，在同一个函数里再叠一套"joints 引用"
 * 会把两套形状判断混在一个 8000 行函数里，任一处早退都会让另一套漏检。
 * v8 的检查覆盖引用层 / 拓扑规则 / 材料与 parts；荷载 / 工况等剩余内容规则
 * 仍由 `toV6View` 投影后跑 v6 校验器兜住（见 `document-v8.test.ts` 的对拍）。
 *
 * **承诺不抛异常**：外部 v8 文档与 v6 一样可能缺字段 / 是 null / 含 NaN。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 点到线段的最近点参数与距离（三维）；线段退化为点时返回 `undefined`。 */
function pointOnSegmentResidual(
  point: Point3,
  start: Point3,
  end: Point3,
): { readonly t: number; readonly distance: number } | undefined {
  const abx = end[0] - start[0]
  const aby = end[1] - start[1]
  const abz = end[2] - start[2]
  const lengthSq = abx * abx + aby * aby + abz * abz
  if (!(lengthSq > 0)) return undefined
  const apx = point[0] - start[0]
  const apy = point[1] - start[1]
  const apz = point[2] - start[2]
  // 未截断的 t 用于判"在不在段内 / 与端点重合"；截到 [0,1] 后算到线段的距离。
  const t = (apx * abx + apy * aby + apz * abz) / lengthSq
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = apx - abx * clamped
  const dy = apy - aby * clamped
  const dz = apz - abz * clamped
  return { t, distance: Math.hypot(dx, dy, dz) }
}

/** v7 构件所有 joint 的坐标；任一条引用缺失/畸形时返回 `undefined`。 */
function memberJointCoords(
  member: DocumentMemberV8,
  jointById: ReadonlyMap<number, Point3>,
): readonly Point3[] | undefined {
  const raw: unknown = member.joints
  if (!Array.isArray(raw)) return undefined
  const coords: Point3[] = []
  for (const entry of raw) {
    if (typeof entry !== 'number' || !Number.isInteger(entry)) return undefined
    const point = jointById.get(entry)
    if (point === undefined) return undefined
    coords.push(point)
  }
  return coords
}

/* ═══════════════════════════════════════════════════════════════════════
 * v8 材料 / 截面 parts 校验（ADR-0059）
 *
 * 与 v6 的 `MaterialDef` / `FrameSectionDef` 校验**互不复用**：v6 的截面只有
 * shape + params，v8 的截面是 parts 组合；把两套口径塞进一个函数，任何一处
 * "先按 shape 早退"都会让 parts 规则漏检。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 几何尺寸必须是有限正数；不是就报 `code` 并返回 false。 */
function checkPositiveDimension(
  value: unknown,
  code: string,
  label: string,
  subject: string,
  add: AddIssue,
): boolean {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return true
  add(
    code,
    `${label} 必须是有限正数，实际 ${describeValue(value)}；` +
      '0 / 负数 / NaN 会让后续的刚度或质量派生静默失效，必须显式拒绝。',
    'error',
    subject,
  )
  return false
}

/**
 * v8 材料单位量级防呆表（ADR-0059；B-11）。
 *
 * 文档层材料用**工程单位**：`elastic.E` 与 `design` 强度是 **kPa**，
 * `elastic.density` 是重度 **kN/m³**（不是质量密度 kg/m³）。这两条与文档顶层
 * `units: 'SI'` 的直觉相反，误填后模型仍能算通、结果整体差 1～2 个数量级——
 * 最危险的一类无声错误。这里只拦**数量级明确错了**的值：
 *  - E ≥ 1e9 kPa（比任何工程材料高一到三个数量级，几乎一定是按 Pa 填的）；
 *  - density 落在该 kind 的 kg/m³ 区间（例如混凝土 1500～9000）；
 *  - design 强度达到该 kind 的 Pa 量级阈值（例如钢 fy=3.55e8 而非 3.55e5）。
 *
 * 范围刻意收窄：`other` 完全不检查；合法工程材料（含高强混凝土 / 高强钢 /
 * 硬木）都远低于这些阈值；E 低于 1e9 但量级偏大的值不报，避免误伤非常规材料。
 */
interface MaterialUnitGuard {
  /** 该 kind 的 E 在 kPa 下的常见量级（只用于提示）。 */
  readonly eTypicalKpa: string
  /** density 误按 kg/m³ 填入时会落到的区间（识别用）。 */
  readonly densityKgPerM3Range: readonly [number, number]
  /** 该 kind 的正确重度参考（kN/m³，只用于提示）。 */
  readonly densityTypicalKnm3: number
  /** design 强度疑似按 Pa 填入的阈值（kPa）。 */
  readonly designStrengthPaSuspectKpa: number
  /** 该 kind 的 design 强度常见量级（kPa，只用于提示）。 */
  readonly designStrengthTypicalKpa: string
}

const MATERIAL_UNIT_GUARDS: Readonly<
  Record<Exclude<StructMaterial['kind'], 'other'>, MaterialUnitGuard>
> = {
  concrete: {
    eTypicalKpa: '约 2.0e7～4.5e7（C20～C80）',
    densityKgPerM3Range: [1500, 9000],
    densityTypicalKnm3: 25,
    designStrengthPaSuspectKpa: 1e6,
    designStrengthTypicalKpa: '约 1e3～1e5',
  },
  steel: {
    eTypicalKpa: '约 2.0e8～2.1e8',
    densityKgPerM3Range: [6000, 9000],
    densityTypicalKnm3: 78.5,
    designStrengthPaSuspectKpa: 1e7,
    designStrengthTypicalKpa: '约 2e5～1e6',
  },
  rebar: {
    eTypicalKpa: '约 2.0e8～2.1e8',
    densityKgPerM3Range: [6000, 9000],
    densityTypicalKnm3: 78.5,
    designStrengthPaSuspectKpa: 1e7,
    designStrengthTypicalKpa: '约 2e5～1e6',
  },
  aluminum: {
    eTypicalKpa: '约 7.0e7',
    densityKgPerM3Range: [2000, 3600],
    densityTypicalKnm3: 27,
    designStrengthPaSuspectKpa: 1e7,
    designStrengthTypicalKpa: '约 1e5～5e5',
  },
  timber: {
    eTypicalKpa: '约 9e6～1.2e7',
    densityKgPerM3Range: [300, 1200],
    densityTypicalKnm3: 5,
    designStrengthPaSuspectKpa: 1e6,
    designStrengthTypicalKpa: '约 1e3～1e5',
  },
}

/** 单位防呆用的材料种类标签（只用于错误文案）。 */
const MATERIAL_KIND_UNIT_LABELS: Readonly<
  Record<Exclude<StructMaterial['kind'], 'other'>, string>
> = {
  concrete: '混凝土',
  steel: '钢材',
  rebar: '钢筋',
  aluminum: '铝合金',
  timber: '木材',
}

/** E 疑似按 Pa 填入的阈值：kPa 下任何工程材料都不可能达到 1 TPa（=1e9 kPa）。 */
const MATERIAL_ELASTIC_PA_SCALE_KPA = 1e9

/** design 强度疑似按 Pa 填入的固定字段清单（与 `StructMaterial['design']` 同步）。 */
const MATERIAL_DESIGN_STRENGTH_KEYS = [
  'fc',
  'ft',
  'fy',
  'fu',
  'fcu',
  'ft0',
  'fc0',
  'fm',
  'fv',
] as const

/** 取某材料种类对应的单位防呆配置；`other` / 未知种类返回 `undefined`（不误伤）。 */
function materialUnitGuardOf(
  kind: unknown,
): { readonly guard: MaterialUnitGuard; readonly kindLabel: string } | undefined {
  if (
    kind !== 'concrete' &&
    kind !== 'steel' &&
    kind !== 'rebar' &&
    kind !== 'aluminum' &&
    kind !== 'timber'
  ) {
    return undefined
  }
  return { guard: MATERIAL_UNIT_GUARDS[kind], kindLabel: MATERIAL_KIND_UNIT_LABELS[kind] }
}

/** 检查 v8 材料对象（ADR-0059 §1）。 */
function checkStructMaterial(
  material: StructMaterial,
  index: number,
  add: AddIssue,
): void {
  const label = `材料 ${JSON.stringify(material['name'] ?? '')}（materials[${index}]）`
  const subjectBase = `materials[${index}]`
  if (typeof material['name'] !== 'string' || material['name'].length === 0) {
    add('material-name-invalid', `${label} 的 name 必须是非空字符串。`, 'error', `${subjectBase}.name`)
  }
  const kind: unknown = material['kind']
  if (!includesValue(STRUCT_MATERIAL_KINDS, kind)) {
    add(
      'material-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 不是 v8 已知材料种类（${STRUCT_MATERIAL_KINDS.join(' / ')}）。`,
      'error',
      `${subjectBase}.kind`,
    )
  }
  const unitProfile = materialUnitGuardOf(kind)

  const elastic: unknown = material['elastic']
  if (!isRecord(elastic)) {
    add(
      'material-elastic-invalid',
      `${label} 缺少 elastic 对象（E / nu / density）；材料没有弹性常数就无法派生刚度。`,
      'error',
      `${subjectBase}.elastic`,
    )
  } else {
    checkPositiveDimension(elastic['E'], 'material-elastic-invalid', `${label} 的 elastic.E`, `${subjectBase}.elastic.E`, add)
    const nu: unknown = elastic['nu']
    if (typeof nu !== 'number' || !Number.isFinite(nu) || !(nu > -1 && nu < 0.5)) {
      add(
        'material-elastic-invalid',
        `${label} 的 elastic.nu=${describeValue(nu)} 必须是 (−1, 0.5) 内的有限数；` +
          'ν = 0.5 会让体积模量无穷大，ν ≤ −1 在三维各向同性材料里不成立。',
        'error',
        `${subjectBase}.elastic.nu`,
      )
    }
    const density: unknown = elastic['density']
    if (typeof density !== 'number' || !Number.isFinite(density) || density < 0) {
      add(
        'material-elastic-invalid',
        `${label} 的 elastic.density 必须是非负有限数（kN/m³），实际 ${describeValue(density)}；` +
          '0 表示显式无质量 / 无自重，负值会让自重反向。',
        'error',
        `${subjectBase}.elastic.density`,
      )
    }
    // 量级防呆：只在数值本身合法（有限、正）时判断，避免与上面的
    // `material-elastic-invalid` 重复刷屏。E 的阈值对全部 kind 都是 1e9 kPa
    // （1 TPa），density 按 kind 各自的 kg/m³ 区间识别。
    if (unitProfile !== undefined) {
      const { guard, kindLabel } = unitProfile
      if (
        typeof elastic['E'] === 'number' &&
        Number.isFinite(elastic['E']) &&
        elastic['E'] >= MATERIAL_ELASTIC_PA_SCALE_KPA
      ) {
        const E = elastic['E']
        add(
          'material-elastic-E-pa-suspect',
          `${label} 的 elastic.E=${formatNumber(E)} 疑似按 Pa 填入：文档层 E 的单位是 kPa` +
            `（ADR-0059，${kindLabel}常见量级 ${guard.eTypicalKpa} kPa）。` +
            `请改为 ${formatNumber(E / 1000)} kPa（Pa ÷ 1000）；否则刚度 / 位移约差 1000 倍、` +
            '周期约差 √1000 倍（约 31.6 倍），不同材料间相对刚度变化还会改变内力重分布。',
          'error',
          `${subjectBase}.elastic.E`,
        )
      }
      const densityValue = elastic['density']
      if (
        typeof densityValue === 'number' &&
        Number.isFinite(densityValue) &&
        densityValue >= guard.densityKgPerM3Range[0] &&
        densityValue <= guard.densityKgPerM3Range[1]
      ) {
        const suggested = (densityValue * 9.80665) / 1000
        add(
          'material-elastic-density-kg-suspect',
          `${label} 的 elastic.density=${formatNumber(densityValue)} 疑似按 kg/m³（质量密度）填入：` +
            `文档层 density 的单位是 kN/m³（重度，ADR-0059），${kindLabel}常见重度约 ` +
            `${formatNumber(guard.densityTypicalKnm3)} kN/m³。若该值确实是 kg/m³，换算后约为 ` +
            `${formatNumber(suggested)} kN/m³（质量密度 × 9.80665 ÷ 1000）；` +
            '当前数值会让按 kN/m³ 解释的自重 / 质量高出约两个数量级（几十到数百倍）。',
          'error',
          `${subjectBase}.elastic.density`,
        )
      }
    }
    const alpha: unknown = elastic['alpha']
    if (alpha !== undefined && (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0)) {
      add(
        'material-elastic-invalid',
        `${label} 的 elastic.alpha=${describeValue(alpha)} 必须是有限非负数（1/℃）。`,
        'error',
        `${subjectBase}.elastic.alpha`,
      )
    }
  }

  const design: unknown = material['design']
  if (design !== undefined) {
    if (!isRecord(design)) {
      add(
        'material-design-invalid',
        `${label} 的 design 必须是对象（fc / ft / fy / fu / fcu / ft0 / fc0 / fm / fv，单位 kPa）。`,
        'error',
        `${subjectBase}.design`,
      )
    } else {
      for (const key of MATERIAL_DESIGN_STRENGTH_KEYS) {
        const value: unknown = design[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          add(
            'material-design-invalid',
            `${label} 的 design.${key}=${describeValue(value)} 必须是有限非负数（kPa）。`,
            'error',
            `${subjectBase}.design.${key}`,
          )
        } else if (
          value > 0 &&
          unitProfile !== undefined &&
          value >= unitProfile.guard.designStrengthPaSuspectKpa
        ) {
          add(
            'material-design-strength-pa-suspect',
            `${label} 的 design.${key}=${formatNumber(value)} 疑似按 Pa 填入：design 强度的单位是 kPa` +
              `（ADR-0059，${unitProfile.kindLabel}常见量级 ${unitProfile.guard.designStrengthTypicalKpa} kPa）。` +
              `请改为 ${formatNumber(value / 1000)} kPa（Pa ÷ 1000）；` +
              '否则规范验算会用到放大约 1000 倍的强度。',
            'error',
            `${subjectBase}.design.${key}`,
          )
        }
      }
    }
  }

  const constitutive: unknown = material['constitutive']
  if (constitutive !== undefined) {
    if (!isRecord(constitutive)) {
      add(
        'material-constitutive-invalid',
        `${label} 的 constitutive 必须是对象（kind + params）。`,
        'error',
        `${subjectBase}.constitutive`,
      )
    } else {
      const constitutiveKind: unknown = constitutive['kind']
      if (
        constitutiveKind !== 'elastic' &&
        constitutiveKind !== 'plastic' &&
        constitutiveKind !== 'damage' &&
        constitutiveKind !== 'confined-concrete'
      ) {
        add(
          'material-constitutive-invalid',
          `${label} 的 constitutive.kind=${describeValue(constitutiveKind)} 不是 ` +
            'elastic / plastic / damage / confined-concrete 之一。',
          'error',
          `${subjectBase}.constitutive.kind`,
        )
      }
      const params: unknown = constitutive['params']
      if (params !== undefined) {
        if (!isRecord(params)) {
          add(
            'material-constitutive-invalid',
            `${label} 的 constitutive.params 必须是数值对象。`,
            'error',
            `${subjectBase}.constitutive.params`,
          )
        } else {
          for (const [key, value] of Object.entries(params)) {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              add(
                'material-constitutive-invalid',
                `${label} 的 constitutive.params.${key}=${describeValue(value)} 必须是有限数。`,
                'error',
                `${subjectBase}.constitutive.params.${key}`,
              )
            }
          }
        }
      }
    }
  }

  if (material['color'] !== undefined && typeof material['color'] !== 'string') {
    add('material-color-invalid', `${label} 的 color 必须是字符串。`, 'error', `${subjectBase}.color`)
  }
  // 牌号：v8 把它作为规范强度映射的键（钢/混设计按 grade 查表），空串或
  // 非字符串都让"按牌号查强度"静默退化成"没有牌号"。
  const grade: unknown = material['grade']
  if (grade !== undefined && (typeof grade !== 'string' || grade.trim().length === 0)) {
    add(
      'material-grade-invalid',
      `${label} 的 grade=${describeValue(grade)} 必须是非空字符串（如 C30 / Q355 / HRB400）；` +
        '设计规范按它查强度设计值，空串会让牌号静默消失。',
      'error',
      `${subjectBase}.grade`,
    )
  }
  const originIssue = originProblem(material['origin'])
  if (originIssue !== undefined) {
    add(
      'material-origin-invalid',
      `${label} 的 origin 不合法：${originIssue}；该来源会被当成无来源，` +
        'ADR-0019 的溯源与从库导入去重会被静默绕过。',
      'error',
      `${subjectBase}.origin`,
    )
  }
}

/** role → 允许的材料 kind（ADR-0059「校验」）；`other` 不限制。 */
const ROLE_ALLOWED_MATERIAL_KINDS: Readonly<Record<string, readonly string[]>> = {
  concrete: ['concrete'],
  steel: ['steel'],
  tube: ['steel'],
  rebar: ['rebar'],
}

/** 检查一个 v8 截面 part（几何 / 材料引用 / 角色兼容 / 钢筋位置）。 */
function checkSectionPart(
  part: SectionPart,
  sectionLabel: string,
  partPath: string,
  materialById: ReadonlyMap<string, StructMaterial>,
  add: AddIssue,
): void {
  const label = `${sectionLabel} 的 ${partPath}`
  const id: unknown = part['id']
  if (typeof id !== 'string' || id.length === 0) {
    add('part-id-invalid', `${label} 的 id=${describeValue(id)} 必须是非空字符串（如 part-1）。`, 'error', `${partPath}.id`)
  }
  const role: unknown = part['role']
  if (!includesValue(SECTION_ROLES, role)) {
    add(
      'part-role-invalid',
      `${label} 的 role=${describeValue(role)} 不是 ${SECTION_ROLES.join(' / ')} 之一。`,
      'error',
      `${partPath}.role`,
    )
  }

  const materialId: unknown = part['materialId']
  if (typeof materialId !== 'string' || materialId.length === 0) {
    add(
      'part-material-missing',
      `${label} 的 materialId=${describeValue(materialId)} 必须是非空字符串且指向 materials 里的材料。`,
      'error',
      `${partPath}.materialId`,
    )
  } else {
    const material = materialById.get(materialId)
    if (material === undefined) {
      add(
        'part-material-missing',
        `${label} 引用了不存在的材料 ${JSON.stringify(materialId)}；` +
          `可用材料：${[...materialById.keys()].join(' / ') || '（空）'}。`,
        'error',
        `${partPath}.materialId`,
      )
    } else if (typeof role === 'string') {
      const allowed = ROLE_ALLOWED_MATERIAL_KINDS[role]
      const materialKind: unknown = material['kind']
      if (allowed !== undefined && !allowed.includes(materialKind as string)) {
        add(
          'part-role-material-mismatch',
          `${label} 的 role=${role} 只能引用 ${allowed.join(' / ')} 材料；` +
            `materialId=${JSON.stringify(materialId)} 指向的材料 kind=${describeValue(materialKind)}。` +
            'SRC / CFST 的验算按 role 取材料强度，角色与材料错配会让验算取错强度。',
          'error',
          `${partPath}.materialId`,
        )
      }
    }
  }

  const shape: unknown = part['shape']
  if (!includesValue(SECTION_PART_SHAPES, shape)) {
    if (shape === 'polygon') {
      // v7 的自定义轮廓：v8 阶段**明确不支持**，不静默当矩形 / 箱形。
      // 轮廓点列没有对应的 part 字段；静默丢弃会让"看起来建了异形截面、
      // 实际按别的形状算"同时成立。
      add(
        'part-polygon-unsupported',
        `${label} 的 shape 是 'polygon'（v7 自定义轮廓）：v8 当前不支持 polygon part，` +
          '不会静默按矩形 / 箱形处理。请改用 rect / circle / 管 / H / T / 槽 / 角 / Z / 箱形等已注册 part 形状，' +
          '或在设计插件里显式给出截面特性。',
        'error',
        `${partPath}.shape`,
      )
      return
    }
    add(
      'part-shape-invalid',
      `${label} 的 shape=${describeValue(shape)} 不是 ${SECTION_PART_SHAPES.join(' / ')} 之一。`,
      'error',
      `${partPath}.shape`,
    )
    return
  }

  const geometry = part as unknown as Record<string, unknown>
  switch (shape) {
    case 'rect':
      checkPositiveDimension(geometry['width'], 'part-geometry-invalid', `${label} 的 width`, `${partPath}.width`, add)
      checkPositiveDimension(geometry['height'], 'part-geometry-invalid', `${label} 的 height`, `${partPath}.height`, add)
      break
    case 'circle':
      checkPositiveDimension(geometry['diameter'], 'part-geometry-invalid', `${label} 的 diameter`, `${partPath}.diameter`, add)
      break
    case 'circle-tube':
    case 'rect-tube': {
      const outer = geometry['outer']
      const thickness = geometry['thickness']
      const outerOk = checkPositiveDimension(outer, 'part-geometry-invalid', `${label} 的 outer`, `${partPath}.outer`, add)
      const thicknessOk = checkPositiveDimension(
        thickness,
        'part-geometry-invalid',
        `${label} 的 thickness`,
        `${partPath}.thickness`,
        add,
      )
      if (shape === 'rect-tube' && geometry['height'] !== undefined) {
        checkPositiveDimension(geometry['height'], 'part-geometry-invalid', `${label} 的 height`, `${partPath}.height`, add)
      }
      if (outerOk && thicknessOk && typeof outer === 'number' && typeof thickness === 'number') {
        if (!(thickness < outer / 2)) {
          add(
            'part-geometry-invalid',
            `${label} 的 thickness=${thickness} 必须小于 outer/2=${outer / 2}（否则管壁相交，几何不成立）。`,
            'error',
            `${partPath}.thickness`,
          )
        }
      }
      break
    }
    case 'I': {
      // v10 不等翼缘：六个尺寸全部必填 / 有限正数，且满足几何约束
      // （flangeWidth / bottomFlangeWidth ≥ webThickness，腹板净高 > 0）。
      // 上翼缘沿用 flangeWidth / flangeThickness（= SAP t2 / tf），下翼缘是
      // bottomFlangeWidth / bottomFlangeThickness（= SAP t2b / tfb）。
      const heightOk = checkPositiveDimension(geometry['height'], 'part-geometry-invalid', `${label} 的 height`, `${partPath}.height`, add)
      const flangeWidthOk = checkPositiveDimension(geometry['flangeWidth'], 'part-geometry-invalid', `${label} 的 flangeWidth`, `${partPath}.flangeWidth`, add)
      const webThicknessOk = checkPositiveDimension(geometry['webThickness'], 'part-geometry-invalid', `${label} 的 webThickness`, `${partPath}.webThickness`, add)
      const flangeThicknessOk = checkPositiveDimension(geometry['flangeThickness'], 'part-geometry-invalid', `${label} 的 flangeThickness`, `${partPath}.flangeThickness`, add)
      const bottomFlangeWidthOk = checkPositiveDimension(
        geometry['bottomFlangeWidth'],
        'part-geometry-invalid',
        `${label} 的 bottomFlangeWidth`,
        `${partPath}.bottomFlangeWidth`,
        add,
      )
      const bottomFlangeThicknessOk = checkPositiveDimension(
        geometry['bottomFlangeThickness'],
        'part-geometry-invalid',
        `${label} 的 bottomFlangeThickness`,
        `${partPath}.bottomFlangeThickness`,
        add,
      )
      if (flangeWidthOk && webThicknessOk) {
        const flangeWidth = geometry['flangeWidth'] as number
        const webThickness = geometry['webThickness'] as number
        if (!(flangeWidth >= webThickness)) {
          add(
            'part-geometry-invalid',
            `${label} 的 flangeWidth=${flangeWidth} 必须不小于 webThickness=${webThickness}：` +
              '上翼缘伸不出腹板，翼缘宽厚比与面积都会失去几何意义。',
            'error',
            `${partPath}.flangeWidth`,
          )
        }
      }
      if (bottomFlangeWidthOk && webThicknessOk) {
        const bottomFlangeWidth = geometry['bottomFlangeWidth'] as number
        const webThickness = geometry['webThickness'] as number
        if (!(bottomFlangeWidth >= webThickness)) {
          add(
            'part-geometry-invalid',
            `${label} 的 bottomFlangeWidth=${bottomFlangeWidth} 必须不小于 webThickness=${webThickness}：` +
              '下翼缘伸不出腹板，翼缘宽厚比与面积都会失去几何意义。',
            'error',
            `${partPath}.bottomFlangeWidth`,
          )
        }
      }
      if (heightOk && flangeThicknessOk && bottomFlangeThicknessOk) {
        const height = geometry['height'] as number
        const flangeThickness = geometry['flangeThickness'] as number
        const bottomFlangeThickness = geometry['bottomFlangeThickness'] as number
        const webNet = height - flangeThickness - bottomFlangeThickness
        if (!(webNet > 0)) {
          add(
            'part-geometry-invalid',
            `${label} 的腹板净高 h − tf − tfb=${webNet} 必须大于 0：` +
              '上、下翼缘厚度之和达到 / 超过截面高，腹板净高为 0 / 负，几何不成立（翼缘与腹板交叠）。',
            'error',
            `${partPath}.bottomFlangeThickness`,
          )
        }
      }
      break
    }
    case 'tee':
    case 'channel':
    case 'zed': {
      // 三种"翼缘 + 腹板"形状的参数键一致（height / flangeWidth / webThickness /
      // flangeThickness）；差别只在**翼缘板件数**：tee 一片、channel/zed 两片。
      const heightOk = checkPositiveDimension(geometry['height'], 'part-geometry-invalid', `${label} 的 height`, `${partPath}.height`, add)
      const flangeOk = checkPositiveDimension(geometry['flangeWidth'], 'part-geometry-invalid', `${label} 的 flangeWidth`, `${partPath}.flangeWidth`, add)
      const webOk = checkPositiveDimension(geometry['webThickness'], 'part-geometry-invalid', `${label} 的 webThickness`, `${partPath}.webThickness`, add)
      const flangeThicknessOk = checkPositiveDimension(geometry['flangeThickness'], 'part-geometry-invalid', `${label} 的 flangeThickness`, `${partPath}.flangeThickness`, add)
      if (heightOk && flangeThicknessOk) {
        const height = geometry['height'] as number
        const flangeThickness = geometry['flangeThickness'] as number
        const webNet = shape === 'tee' ? height - flangeThickness : height - 2 * flangeThickness
        if (!(webNet > 0)) {
          add(
            'part-geometry-invalid',
            `${label} 的 ${shape === 'tee' ? 'h − tf' : 'h − 2·tf'}=${webNet} 必须大于 0：` +
              '翼缘厚度超过截面高，腹板净高为 0 / 负，几何不成立（翼缘与腹板交叠）。',
            'error',
            `${partPath}.flangeThickness`,
          )
        }
      }
      if (flangeOk && webOk) {
        const flangeWidth = geometry['flangeWidth'] as number
        const webThickness = geometry['webThickness'] as number
        if (!(flangeWidth >= webThickness)) {
          add(
            'part-geometry-invalid',
            `${label} 的 flangeWidth=${flangeWidth} 必须不小于 webThickness=${webThickness}：` +
              '翼缘伸不出腹板，翼缘宽厚比与面积都会失去几何意义。',
            'error',
            `${partPath}.flangeWidth`,
          )
        }
      }
      break
    }
    case 'angle': {
      const legAOk = checkPositiveDimension(geometry['legA'], 'part-geometry-invalid', `${label} 的 legA`, `${partPath}.legA`, add)
      const legBOk = checkPositiveDimension(geometry['legB'], 'part-geometry-invalid', `${label} 的 legB`, `${partPath}.legB`, add)
      const thicknessOk = checkPositiveDimension(geometry['thickness'], 'part-geometry-invalid', `${label} 的 thickness`, `${partPath}.thickness`, add)
      if (legAOk && legBOk && thicknessOk) {
        const legA = geometry['legA'] as number
        const legB = geometry['legB'] as number
        const thickness = geometry['thickness'] as number
        if (!(thickness <= legA && thickness <= legB)) {
          add(
            'part-geometry-invalid',
            `${label} 的 thickness=${thickness} 必须不大于两条肢长（legA=${legA}、legB=${legB}）：` +
              '肢厚超过肢长时两肢交叠，L 形轮廓不成立。',
            'error',
            `${partPath}.thickness`,
          )
        }
      }
      break
    }
    case 'box': {
      const widthOk = checkPositiveDimension(geometry['width'], 'part-geometry-invalid', `${label} 的 width`, `${partPath}.width`, add)
      const heightOk = checkPositiveDimension(geometry['height'], 'part-geometry-invalid', `${label} 的 height`, `${partPath}.height`, add)
      const wallOk = checkPositiveDimension(geometry['wallThickness'], 'part-geometry-invalid', `${label} 的 wallThickness`, `${partPath}.wallThickness`, add)
      if (widthOk && heightOk && wallOk) {
        const width = geometry['width'] as number
        const height = geometry['height'] as number
        const wall = geometry['wallThickness'] as number
        if (!(wall < Math.min(width, height) / 2)) {
          add(
            'part-geometry-invalid',
            `${label} 的 wallThickness=${wall} 必须小于 min(width, height)/2（否则壁板相交）。`,
            'error',
            `${partPath}.wallThickness`,
          )
        }
      }
      break
    }
    case 'general': {
      // 通用截面直接以显式特性为准；A/J/Iv/Iw 是刚度必需项。
      checkPositiveDimension(geometry['A'], 'part-geometry-invalid', `${label} 的 A`, `${partPath}.A`, add)
      checkPositiveDimension(geometry['Iv'], 'part-geometry-invalid', `${label} 的 Iv`, `${partPath}.Iv`, add)
      checkPositiveDimension(geometry['Iw'], 'part-geometry-invalid', `${label} 的 Iw`, `${partPath}.Iw`, add)
      checkPositiveDimension(geometry['J'], 'part-geometry-invalid', `${label} 的 J`, `${partPath}.J`, add)
      for (const field of ['Asv', 'Asw', 'Wv', 'Ww', 'WplV', 'WplW', 'gammaV', 'gammaW', 'h'] as const) {
        const value = geometry[field]
        if (value === undefined) continue
        checkPositiveDimension(
          value,
          'part-geometry-invalid',
          `${label} 的 ${field}`,
          `${partPath}.${field}`,
          add,
        )
      }
      break
    }
    case 'rebar-layer': {
      checkPositiveDimension(geometry['barDiameter'], 'part-geometry-invalid', `${label} 的 barDiameter`, `${partPath}.barDiameter`, add)
      const barCount: unknown = geometry['barCount']
      let barCountOk = false
      if (typeof barCount === 'number' && Number.isInteger(barCount) && barCount > 0) {
        barCountOk = true
      } else {
        add(
          'part-geometry-invalid',
          `${label} 的 barCount=${describeValue(barCount)} 必须是正整数。`,
          'error',
          `${partPath}.barCount`,
        )
      }
      const positions: unknown = geometry['positions']
      if (!Array.isArray(positions)) {
        add(
          'part-rebar-positions-invalid',
          `${label} 的 positions 必须是坐标数组；每根钢筋一个 [y, z]。`,
          'error',
          `${partPath}.positions`,
        )
      } else {
        for (const [positionIndex, position] of positions.entries()) {
          if (
            !Array.isArray(position) ||
            position.length !== 2 ||
            !isFiniteNumber(position[0]) ||
            !isFiniteNumber(position[1])
          ) {
            add(
              'part-rebar-positions-invalid',
              `${label} 的 positions[${positionIndex}]=${describeValue(position)} 必须是两个有限数 [y, z]（米）。`,
              'error',
              `${partPath}.positions[${positionIndex}]`,
            )
          }
        }
        if (barCountOk && positions.length !== (barCount as number)) {
          add(
            'part-rebar-positions-invalid',
            `${label} 的 positions.length=${positions.length} 必须等于 barCount=${barCount as number}；` +
              '位置少一个，钢筋面积就少一份。',
            'error',
            `${partPath}.positions`,
          )
        }
      }
      break
    }
    default:
      break
  }

  const offset: unknown = part['offset']
  if (offset !== undefined) {
    if (
      !Array.isArray(offset) ||
      offset.length !== 2 ||
      !isFiniteNumber(offset[0]) ||
      !isFiniteNumber(offset[1])
    ) {
      add(
        'part-offset-invalid',
        `${label} 的 offset=${describeValue(offset)} 必须是两个有限数 [y, z]（米）。`,
        'error',
        `${partPath}.offset`,
      )
    }
  }

  const fiber: unknown = part['fiber']
  if (fiber !== undefined) {
    if (!isRecord(fiber)) {
      add('part-fiber-invalid', `${label} 的 fiber 必须是对象（nY / nZ）。`, 'error', `${partPath}.fiber`)
    } else {
      for (const key of ['nY', 'nZ'] as const) {
        const value: unknown = fiber[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
          add(
            'part-fiber-invalid',
            `${label} 的 fiber.${key}=${describeValue(value)} 必须是正整数。`,
            'error',
            `${partPath}.fiber.${key}`,
          )
        }
      }
    }
  }
}

/** 检查一条 frame 截面的 parts 组合（ADR-0059 §2 / 「校验」）。 */
function checkFrameSection(
  section: FrameSection,
  index: number,
  materialById: ReadonlyMap<string, StructMaterial>,
  add: AddIssue,
): void {
  const label = `框架截面 ${JSON.stringify(section['name'] ?? '')}（frameSections[${index}]）`
  if (typeof section['name'] !== 'string' || section['name'].length === 0) {
    add('section-name-invalid', `${label} 的 name 必须是非空字符串。`, 'error', `frameSections[${index}].name`)
  }
  if (section['family'] !== 'frame') {
    add(
      'section-family-invalid',
      `${label} 的 family=${describeValue(section['family'])} 必须是 'frame'（面截面请放 surfaceSections）。`,
      'error',
      `frameSections[${index}].family`,
    )
  }
  const kind: unknown = section['kind']
  if (kind !== 'uniform' && kind !== 'composite') {
    add(
      'section-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 必须是 uniform / composite。`,
      'error',
      `frameSections[${index}].kind`,
    )
    return
  }
  const originIssue = originProblem(section['origin'])
  if (originIssue !== undefined) {
    add(
      'section-origin-invalid',
      `${label} 的 origin 不合法：${originIssue}；该来源会被当成无来源，` +
        'ADR-0019 的溯源与从库导入去重会被静默绕过。',
      'error',
      `frameSections[${index}].origin`,
    )
  }

  const parts: unknown = section['parts']
  if (!Array.isArray(parts)) {
    add('section-parts-invalid', `${label} 的 parts 必须是数组。`, 'error', `frameSections[${index}].parts`)
    return
  }
  if (parts.length === 0) {
    add(
      'section-parts-invalid',
      `${label} 的 parts 不能为空：v8 截面必须由至少一个 part 组成（几何即 part）。`,
      'error',
      `frameSections[${index}].parts`,
    )
    return
  }

  const partIds = new Set<string>()
  for (const [partIndex, part] of parts.entries()) {
    if (!isRecord(part)) {
      add(
        'part-malformed',
        `${label} 的 parts[${partIndex}] 必须是对象（id / role / materialId / shape / 几何）。`,
        'error',
        `frameSections[${index}].parts[${partIndex}]`,
      )
      continue
    }
    const partId: unknown = part['id']
    if (typeof partId === 'string' && partId.length > 0) {
      if (partIds.has(partId)) {
        add(
          'part-duplicate',
          `${label} 的 part id=${JSON.stringify(partId)} 重复；part id 必须在**截面内**唯一（验算 / 纤维映射按它定位）。`,
          'error',
          `frameSections[${index}].parts[${partIndex}].id`,
        )
      }
      partIds.add(partId)
    }
    checkSectionPart(
      part as unknown as SectionPart,
      label,
      `frameSections[${index}].parts[${partIndex}]`,
      materialById,
      add,
    )
  }

  if (kind === 'uniform') {
    if (parts.length !== 1) {
      add(
        'section-parts-count-invalid',
        `${label} 是 uniform 截面，但 parts 有 ${parts.length} 个；uniform 必须**恰好 1 个** part。` +
          '多材料分区请改 kind = composite 并给出 composite 元信息。',
        'error',
        `frameSections[${index}].parts`,
      )
    }
    if (section['composite'] !== undefined) {
      add(
        'section-composite-meta-not-applicable',
        `${label} 是 uniform 截面，却给了 composite 元信息；composite 只对 kind='composite' 有意义。`,
        'warning',
        `frameSections[${index}].composite`,
      )
    }
    return
  }

  // composite
  if (parts.length < 2) {
    add(
      'section-parts-count-invalid',
      `${label} 是 composite 截面，但 parts 只有 ${parts.length} 个；composite 必须 ≥ 2 个 part。`,
      'error',
      `frameSections[${index}].parts`,
    )
  }
  const composite: unknown = section['composite']
  if (composite === undefined) {
    add(
      'section-composite-meta-missing',
      `${label} 是 composite 截面，但缺少 composite 元信息（type = SRC / CFST）；` +
        '没有它无法决定换算截面的参考材料与规范验算口径。',
      'error',
      `frameSections[${index}].composite`,
    )
    return
  }
  if (!isRecord(composite)) {
    add(
      'section-composite-meta-invalid',
      `${label} 的 composite 必须是对象（type / referenceMaterialId / code / confinement / slip）。`,
      'error',
      `frameSections[${index}].composite`,
    )
    return
  }
  const type: unknown = composite['type']
  if (type !== 'SRC' && type !== 'CFST') {
    add(
      'section-composite-meta-invalid',
      `${label} 的 composite.type=${describeValue(type)} 必须是 SRC / CFST。`,
      'error',
      `frameSections[${index}].composite.type`,
    )
    return
  }
  const referenceMaterialId: unknown = composite['referenceMaterialId']
  if (referenceMaterialId === undefined) {
    // 字段省略是类型契约允许的（缺省 = parts[0].materialId），但"换算基准"会
    // 改变 EA = E_ref·A_eq / EI = E_ref·I_eq 的数值，必须让人看得见这次用了
    // 哪一块材料当基准；不给 warning 的话，用户以为"没填 = 没基准"。
    add(
      'section-reference-material-defaulted',
      `${label} 未给 composite.referenceMaterialId：派生按 parts[0].materialId 作为换算基准 E_ref。` +
        'SRC / CFST 的 EA = E_ref·A_eq、EI = E_ref·I_eq 都随这个基准变化' +
        '（E_ref·A_eq 本身与基准无关）；若这不是你要的基准（例如想以钢材为基准），' +
        '请显式给出 referenceMaterialId。',
      'warning',
      `frameSections[${index}].composite.referenceMaterialId`,
    )
  } else if (
    typeof referenceMaterialId !== 'string' ||
    !materialById.has(referenceMaterialId)
  ) {
    add(
      'section-reference-material-missing',
      `${label} 的 composite.referenceMaterialId=${describeValue(referenceMaterialId)} 不存在；` +
        `可用材料：${[...materialById.keys()].join(' / ') || '（空）'}。`,
      'error',
      `frameSections[${index}].composite.referenceMaterialId`,
    )
  }
  for (const key of ['code', 'confinement', 'slip'] as const) {
    const value: unknown = composite[key]
    if (value !== undefined && typeof value !== 'string') {
      add(
        'section-composite-meta-invalid',
        `${label} 的 composite.${key} 必须是字符串。`,
        'error',
        `frameSections[${index}].composite.${key}`,
      )
    }
  }

  // type 与 parts 构成一致：SRC 至少 concrete + steel（+ rebar 可选）；
  // CFST 至少 tube + concrete。
  const roles = new Set<string>()
  for (const part of parts) {
    if (isRecord(part) && typeof part['role'] === 'string') roles.add(part['role'])
  }
  const has = (role: string): boolean => roles.has(role)
  const required: readonly string[] =
    type === 'SRC' ? ['concrete', 'steel'] : type === 'CFST' ? ['tube', 'concrete'] : []
  for (const role of required) {
    if (!has(role)) {
      add(
        'section-composite-composition-invalid',
        `${label} 的 composite.type=${type} 要求至少一个 role=${role} 的 part；` +
          `实际 roles：${[...roles].join(' / ') || '（空）'}。` +
          (type === 'SRC'
            ? 'SRC 至少要有混凝土 + 型钢（纵筋可选）。'
            : 'CFST 至少要有钢管（role=tube）+ 核心混凝土。'),
        'error',
        `frameSections[${index}].composite.type`,
      )
    }
  }
}

/** 检查一条 surface 截面（恰好 1 个 rect / circle part；thickness 与几何一致）。 */
function checkSurfaceSection(
  section: SurfaceSection,
  index: number,
  materialById: ReadonlyMap<string, StructMaterial>,
  add: AddIssue,
): void {
  const label = `面截面 ${JSON.stringify(section['name'] ?? '')}（surfaceSections[${index}]）`
  if (typeof section['name'] !== 'string' || section['name'].length === 0) {
    add('section-name-invalid', `${label} 的 name 必须是非空字符串。`, 'error', `surfaceSections[${index}].name`)
  }
  if (section['family'] !== 'surface') {
    add(
      'section-family-invalid',
      `${label} 的 family=${describeValue(section['family'])} 必须是 'surface'（框架截面请放 frameSections）。`,
      'error',
      `surfaceSections[${index}].family`,
    )
  }
  if (section['kind'] !== 'uniform') {
    add(
      'section-kind-invalid',
      `${label} 的 kind=${describeValue(section['kind'])} 必须是 'uniform'；面截面没有组合类型。`,
      'error',
      `surfaceSections[${index}].kind`,
    )
  }

  const parts: unknown = section['parts']
  if (!Array.isArray(parts)) {
    add('section-parts-invalid', `${label} 的 parts 必须是数组。`, 'error', `surfaceSections[${index}].parts`)
    return
  }
  if (parts.length !== 1) {
    add(
      'section-parts-count-invalid',
      `${label} 的 parts 有 ${parts.length} 个，面截面必须**恰好 1 个** rect / circle part。`,
      'error',
      `surfaceSections[${index}].parts`,
    )
    return
  }
  const part = parts[0]
  if (!isRecord(part)) {
    add(
      'part-malformed',
      `${label} 的 parts[0] 必须是对象（id / role / materialId / shape / 几何）。`,
      'error',
      `surfaceSections[${index}].parts[0]`,
    )
    return
  }
  const shape: unknown = part['shape']
  if (shape !== 'rect' && shape !== 'circle') {
    add(
      'surface-part-shape-invalid',
      `${label} 的 part shape=${describeValue(shape)} 必须是 rect / circle；` +
        '面截面只用 part 几何表达厚度，圆管 / 工字钢之类的框架形状没有面刚度语义。',
      'error',
      `surfaceSections[${index}].parts[0].shape`,
    )
    return
  }
  checkSectionPart(
    part as unknown as SectionPart,
    label,
    `surfaceSections[${index}].parts[0]`,
    materialById,
    add,
  )

  const thickness: unknown = section['thickness']
  if (!checkPositiveDimension(
    thickness,
    'surface-thickness-invalid',
    `${label} 的 thickness`,
    `surfaceSections[${index}].thickness`,
    add,
  )) {
    return
  }
  // ── 张拉膜预张力（P4-B）：prestrainX / prestrainY ─────────────
  //
  // 口径（与内核 TensionMembrane4 一致）：面内**无应力应变**、无量纲、
  // **负值 = 预张**、必须 > −1。非有限值会让只拉判据恒为 false（元素永远松弛，
  // 结果全 0 却不报错），所以在这里显式拦下。
  for (const key of ['prestrainX', 'prestrainY'] as const) {
    const raw: unknown = section[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      add(
        'surface-prestrain-invalid',
        `${label} 的 ${key}=${describeValue(raw)} 非法：张拉膜预张力是面内**无应力应变**` +
          '（无量纲有限数，负值 = 预张）。',
        'error',
        `surfaceSections[${index}].${key}`,
      )
    } else if (raw <= -1) {
      add(
        'surface-prestrain-invalid',
        `${label} 的 ${key}=${String(raw)} 必须 > −1：初始应变 −1 对应零尺寸的` +
          '无应力构形，张拉膜无法定义。',
        'error',
        `surfaceSections[${index}].${key}`,
      )
    }
  }

  const t = thickness as number
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9)
  if (shape === 'rect') {
    const width: unknown = part['width']
    const height: unknown = part['height']
    const matches =
      (typeof width === 'number' && near(t, width)) ||
      (typeof height === 'number' && near(t, height))
    if (!matches) {
      add(
        'surface-thickness-mismatch',
        `${label} 的 thickness=${t} 必须等于 rect part 的 width 或 height` +
          `（实际 width=${describeValue(width)}, height=${describeValue(height)}）；` +
          '面刚度 E·t / E·t³ 只认这一个厚度，两者不一致会让"显示厚度"与"计算厚度"分裂。',
        'error',
        `surfaceSections[${index}].thickness`,
      )
    }
  } else {
    const diameter: unknown = part['diameter']
    if (typeof diameter === 'number' && !near(t, diameter)) {
      add(
        'surface-thickness-mismatch',
        `${label} 的 thickness=${t} 必须等于 circle part 的 diameter=${diameter}；` +
          '两者不一致会让"显示厚度"与"计算厚度"分裂。',
        'error',
        `surfaceSections[${index}].thickness`,
      )
    }
  }
}

/**
 * 检查一条体块截面（{@link SolidSection}）：只有材料来源，没有几何 / 截面特性。
 *
 * 为什么体块要有这一族：v8 删掉了 `member.materialId`，而体块的刚度只由
 * 材料 E/ν 与 `vertices` 几何决定——没有材料引用就取不到 E。`FrameSection` /
 * `SurfaceSection` 都不服务体块（前者的 A/Iu/Iv 对三维实体没有意义，后者只表达
 * 厚度），所以单列 `family: 'solid'`。校验只查"引用得到材料"。
 */
function checkSolidSection(
  section: SolidSection,
  index: number,
  materialById: ReadonlyMap<string, StructMaterial>,
  add: AddIssue,
): void {
  const label = `体块截面 ${JSON.stringify(section['name'] ?? '')}（solidSections[${index}]）`
  if (typeof section['name'] !== 'string' || section['name'].length === 0) {
    add('section-name-invalid', `${label} 的 name 必须是非空字符串。`, 'error', `solidSections[${index}].name`)
  }
  if (section['family'] !== 'solid') {
    add(
      'section-family-invalid',
      `${label} 的 family=${describeValue(section['family'])} 必须是 'solid'` +
        '（框架 / 面截面请放 frameSections / surfaceSections）。',
      'error',
      `solidSections[${index}].family`,
    )
  }
  const materialId: unknown = section['materialId']
  if (typeof materialId !== 'string' || materialId.length === 0) {
    add(
      'section-material-missing',
      `${label} 的 materialId=${describeValue(materialId)} 必须是非空字符串且指向 materials 里的材料；` +
        '体块没有截面特性，E / ν / density 全部来自这条材料引用。',
      'error',
      `solidSections[${index}].materialId`,
    )
    return
  }
  if (!materialById.has(materialId)) {
    add(
      'section-material-missing',
      `${label} 引用了不存在的材料 ${JSON.stringify(materialId)}；` +
        `可用材料：${[...materialById.keys()].join(' / ') || '（空）'}。` +
        '请补上材料定义或改引用，否则体块派生拿不到 E。',
      'error',
      `solidSections[${index}].materialId`,
    )
  }
}

/**
 * 检查一条索截面（{@link CableSection}）：材料 + 面积，**没有 I / J**。
 *
 * 索只承受轴力（`EA/L`），面积是唯一的几何量；预应变是构件级属性，不进截面。
 * 这里查三件事：`family` 正确、`materialId` 引用得到材料、`area` 是正的有限数。
 * 引用不到材料时派生拿不到 E，必须在打开文档时就报，而不是等求解。
 */
function checkCableSection(
  section: CableSection,
  index: number,
  materialById: ReadonlyMap<string, StructMaterial>,
  add: AddIssue,
): void {
  const label = `索截面 ${JSON.stringify(section['name'] ?? '')}（cableSections[${index}]）`
  if (typeof section['name'] !== 'string' || section['name'].length === 0) {
    add('section-name-invalid', `${label} 的 name 必须是非空字符串。`, 'error', `cableSections[${index}].name`)
  }
  if (section['family'] !== 'cable') {
    add(
      'section-family-invalid',
      `${label} 的 family=${describeValue(section['family'])} 必须是 'cable'` +
        '（框架 / 面 / 体块截面请放 frameSections / surfaceSections / solidSections）。',
      'error',
      `cableSections[${index}].family`,
    )
  }
  const materialId: unknown = section['materialId']
  if (typeof materialId !== 'string' || materialId.length === 0) {
    add(
      'section-material-missing',
      `${label} 的 materialId=${describeValue(materialId)} 必须是非空字符串且指向 materials 里的材料；` +
        '索的 E / density 全部来自这条材料引用。',
      'error',
      `cableSections[${index}].materialId`,
    )
  } else if (!materialById.has(materialId)) {
    add(
      'section-material-missing',
      `${label} 引用了不存在的材料 ${JSON.stringify(materialId)}；` +
        `可用材料：${[...materialById.keys()].join(' / ') || '（空）'}。` +
        '请补上材料定义或改引用，否则索派生拿不到 E。',
      'error',
      `cableSections[${index}].materialId`,
    )
  }
  const area: unknown = section['area']
  if (typeof area !== 'number' || !Number.isFinite(area) || !(area > 0)) {
    add(
      'section-area-invalid',
      `${label} 的 area=${describeValue(area)} 必须是正的有限数（m²，存 SI）；` +
        '面积为 0 / 负数会让轴向刚度 EA/L 退化或反向。界面按 mm² / cm² 输入，' +
        '换算只发生在界面层，文档里必须是 m²。',
      'error',
      `cableSections[${index}].area`,
    )
  }
  // 索截面**不接受** I / J / 框架几何字段：存在说明用户（或旧工具）把框架截面
  // 塞进了 cableSections。静默忽略会让"填了 I 却不能抗弯"变成无声的误算。
  for (const key of ['parts', 'thickness', 'kind'] as const) {
    if (Object.hasOwn(section as unknown as object, key)) {
      add(
        'cable-section-field-not-applicable',
        `${label} 带了 ${key}=${describeValue((section as unknown as Record<string, unknown>)[key])}：` +
          '索截面只有 materialId + area（无 I / J / parts / thickness）；' +
          '静默忽略会让用户以为这些字段生效。请删除，或改用框架截面（但索构件不能引用框架截面）。',
        'error',
        `cableSections[${index}].${key}`,
      )
    }
  }
}

/**
 * 校验**当前版本（v10）文档**（joints 一等实体 + 材料对象 / 截面 parts 组合 +
 * Link 属性库 / 工字型不等翼缘）。
 *
 * 检查范围（对应 ADR-0059 P1 的 Gate）：
 *  - 引用完整性：members / 荷载 / groups / rigidLinks 引用的 joint 必须存在，
 *    joint id 不得重复；支座是结点属性（`joints[].support`，ADR-0057），
 *    局部轴是 `joints[].csys`；
 *  - 支座 / 局部轴：力学规则与 v6 同一份实现（`support-*`，subject = joint id）；
 *    `csys` 形状 / 单位 / 正交 / 右手（`joint-csys-*`）；仍带 `supports` 字段
 *    的文档直接报 `joint-support-attribute-required`（绝不静默忽略）；
 *  - 节点荷载 / 强制位移不得带任何位置键（`*-load-position-removed`）；
 *  - 构件拓扑：frame 2、surface 3|4、solid 4|6|8、link 2；零长构件；
 *    面退化 / 共线 / 自交；体块体积非正；
 *  - **v8 材料 / 截面**：材料 id 唯一、kind 合法、elastic 数值有限；part 非空、
 *    id 截面内唯一、role↔材料 kind 兼容、几何正数、钢筋位置数 = 根数；
 *    uniform 恰好 1 个 part、composite ≥2 个且 type 与构成一致；
 *    surface 恰好 1 个 rect/circle part 且 thickness 与几何一致；
 *    构件 `sectionId` 必须存在且 family 匹配；
 *  - `interiorJoints`：引用存在、落在直线段上（1 µm 容差）、按 t 严格递增、
 *    不与端点重合；
 *  - 双 id 水位线：`nextJointId` / `nextId` 都不得小于已用最大 id + 1。
 *
 * 错误码刻意与 v6 对齐（`member-degenerate` / `member-corners-*` /
 * `member-vertices-degenerate`），新概念才用新码（`*-joint-missing`）。
 *
 * @returns `{ ok, issues }`；`ok` 表示没有 error 级问题。
 */
function memberMaterialInfosV8(
  member: DocumentMemberV8,
  materialById: ReadonlyMap<string, StructMaterial>,
  frameSectionById: ReadonlyMap<string, FrameSection>,
  surfaceSectionById: ReadonlyMap<string, SurfaceSection>,
  solidSectionById: ReadonlyMap<string, SolidSection>,
  cableSectionById: ReadonlyMap<string, CableSection>,
): readonly LoadMaterialInfo[] {
  const kind: unknown = member['kind']
  if (kind === 'link') return []
  const rawSurface: unknown = member['surface']
  if (kind === 'surface' && isRecord(rawSurface) && rawSurface['behavior'] === 'none') {
    return []
  }
  const sectionId: unknown = member['sectionId']
  if (typeof sectionId !== 'string' || sectionId.length === 0) return []
  const toInfo = (materialId: unknown): LoadMaterialInfo | undefined => {
    if (typeof materialId !== 'string' || materialId.length === 0) return undefined
    const mat = materialById.get(materialId)
    if (mat === undefined) return undefined
    const elastic: unknown = mat['elastic']
    return {
      id: mat.id,
      name: mat.name,
      ...(isRecord(elastic) && typeof elastic['alpha'] === 'number'
        ? { alphaT: elastic['alpha'] }
        : {}),
      ...(isRecord(elastic) && typeof elastic['density'] === 'number'
        ? { density: elastic['density'] }
        : {}),
    }
  }
  const collectParts = (parts: unknown): readonly LoadMaterialInfo[] => {
    if (!Array.isArray(parts)) return []
    const result: LoadMaterialInfo[] = []
    const seen = new Set<string>()
    for (const part of parts) {
      if (!isRecord(part)) continue
      const matId: unknown = part['materialId']
      if (typeof matId !== 'string' || seen.has(matId)) continue
      seen.add(matId)
      const info = toInfo(matId)
      if (info !== undefined) result.push(info)
    }
    return result
  }
  if (kind === 'frame') return collectParts(frameSectionById.get(sectionId)?.parts)
  if (kind === 'surface') return collectParts(surfaceSectionById.get(sectionId)?.parts)
  if (kind === 'solid') {
    const info = toInfo(solidSectionById.get(sectionId)?.materialId)
    return info === undefined ? [] : [info]
  }
  if (isCableKind(kind)) {
    const info = toInfo(cableSectionById.get(sectionId)?.materialId)
    return info === undefined ? [] : [info]
  }
  return []
}

/* ═══════════════════════════════════════════════════════════════════════
 * v10 Link 属性库校验（ADR-0100）
 *
 * 一条 Link 属性是「类型 + 6 个局部自由度的方向属性 +（按类型）耦合矩阵 /
 * 频变矩阵」。校验按**定义级**（`linkProperties` 的条目）和**引用级**
 * （构件 `linkPropertyId`）两层做：定义级把每一条能报的问题报全，引用级只查
 * 引用是否存在。所有字段访问都有守卫——畸形文档不会抛 TypeError。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 有限数（或按范围要求的有限数）检查；`undefined` 视为未给出，由 `required` 决定。 */
function checkLinkScalar(
  value: unknown,
  label: string,
  subject: string,
  add: AddIssue,
  rule: { readonly kind: 'finite' | 'nonnegative' | 'positive'; readonly required?: boolean },
): boolean {
  if (value === undefined) {
    if (rule.required === true) {
      add('link-property-value-invalid', `${label} 必填，实际 undefined。`, 'error', subject)
      return false
    }
    return true
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    add(
      'link-property-value-invalid',
      `${label}=${describeValue(value)} 必须是有限数。`,
      'error',
      subject,
    )
    return false
  }
  if (rule.kind === 'nonnegative' && value < 0) {
    add('link-property-value-invalid', `${label}=${value} 必须 ≥ 0。`, 'error', subject)
    return false
  }
  if (rule.kind === 'positive' && !(value > 0)) {
    add('link-property-value-invalid', `${label}=${value} 必须 > 0。`, 'error', subject)
    return false
  }
  return true
}

/** 可选布尔字段。 */
function checkLinkBoolean(
  value: unknown,
  label: string,
  subject: string,
  add: AddIssue,
): boolean {
  if (value === undefined) return true
  if (typeof value !== 'boolean') {
    add('link-property-value-invalid', `${label}=${describeValue(value)} 必须是布尔值。`, 'error', subject)
    return false
  }
  return true
}

/**
 * 一条 Link 曲线的点列：非空、每点 `{displacement, force}` 有限、位移严格升序。
 * 返回点数；形状非法时返回 `undefined`（已经报错）。
 */
function checkLinkCurve(
  value: unknown,
  label: string,
  subject: string,
  add: AddIssue,
): number | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    add(
      'link-property-curve-invalid',
      `${label} 必须是非空点列 [{ displacement, force }, …]（位移严格升序），实际 ${describeValue(value)}。`,
      'error',
      subject,
    )
    return undefined
  }
  let previous: number | undefined
  let valid = true
  for (const [pointIndex, point] of value.entries()) {
    const pointLabel = `${label}[${pointIndex}]`
    if (!isRecord(point)) {
      add(
        'link-property-curve-invalid',
        `${pointLabel}=${describeValue(point)} 必须是 { displacement, force } 对象。`,
        'error',
        `${subject}[${pointIndex}]`,
      )
      valid = false
      continue
    }
    const displacement: unknown = point['displacement']
    const force: unknown = point['force']
    if (!isFiniteNumber(displacement) || !isFiniteNumber(force)) {
      add(
        'link-property-curve-invalid',
        `${pointLabel} 的 displacement=${describeValue(displacement)}、force=${describeValue(force)} 必须都是有限数。`,
        'error',
        `${subject}[${pointIndex}]`,
      )
      valid = false
      continue
    }
    if (previous !== undefined && !(displacement > previous)) {
      add(
        'link-property-curve-invalid',
        `${pointLabel} 的 displacement=${displacement} 没有严格大于前一点 ${previous}：` +
          '曲线位移必须严格升序，否则力-位移映射不是单值函数。',
        'error',
        `${subject}[${pointIndex}]`,
      )
      valid = false
    }
    previous = displacement
  }
  return valid ? value.length : undefined
}

/**
 * 6×6 对称矩阵（行主序 36 个数）：长度 / 有限 / 对称逐项检查。
 * 对称判据用相对容差 1e-9（与局部轴容差同量级），避免把浮点舍入差异当错误。
 */
function checkLinkMatrix(
  value: unknown,
  label: string,
  subject: string,
  add: AddIssue,
): boolean {
  if (!Array.isArray(value) || value.length !== 36) {
    add(
      'link-property-matrix-invalid',
      `${label} 必须是 6×6 行主序的 36 个数，实际 ${describeValue(value)}。`,
      'error',
      subject,
    )
    return false
  }
  const nonFinite = value.findIndex((entry) => !isFiniteNumber(entry))
  if (nonFinite >= 0) {
    add(
      'link-property-matrix-nonfinite',
      `${label}[${nonFinite}]=${describeValue(value[nonFinite])} 不是有限数；NaN / Infinity 会污染整体刚度。`,
      'error',
      subject,
    )
    return false
  }
  const matrix = value as readonly number[]
  for (let row = 0; row < 6; row += 1) {
    for (let column = row + 1; column < 6; column += 1) {
      const a = matrix[row * 6 + column] ?? 0
      const b = matrix[column * 6 + row] ?? 0
      if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) {
        add(
          'link-property-matrix-asymmetric',
          `${label} 不对称：第 (${row + 1},${column + 1}) 项 ${a} ≠ 第 (${column + 1},${row + 1}) 项 ${b}；` +
            '6×6 耦合矩阵必须对称（K = Kᵀ）。',
          'error',
          subject,
        )
        return false
      }
    }
  }
  return true
}

/** 频变属性：频率严格升序，每个频率的刚度 / 阻尼都是 36 项对称矩阵。 */
function checkLinkFrequencyDependent(
  value: unknown,
  label: string,
  subject: string,
  add: AddIssue,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    add(
      'link-property-frequency-invalid',
      `${label} 必须是 { frequencies, stiffness, damping } 对象，实际 ${describeValue(value)}。`,
      'error',
      subject,
    )
    return
  }
  const frequencies: unknown = value['frequencies']
  if (!Array.isArray(frequencies) || frequencies.length === 0) {
    add(
      'link-property-frequency-invalid',
      `${label}.frequencies 必须是非空频率数组（Hz，严格升序），实际 ${describeValue(frequencies)}。`,
      'error',
      `${subject}.frequencies`,
    )
    return
  }
  let previous: number | undefined
  for (const [index, frequency] of frequencies.entries()) {
    if (!isFiniteNumber(frequency) || frequency < 0) {
      add(
        'link-property-frequency-invalid',
        `${label}.frequencies[${index}]=${describeValue(frequency)} 必须是非负有限数（Hz）。`,
        'error',
        `${subject}.frequencies[${index}]`,
      )
      continue
    }
    if (previous !== undefined && !(frequency > previous)) {
      add(
        'link-property-frequency-invalid',
        `${label}.frequencies[${index}]=${frequency} 没有严格大于前一个频率 ${previous}：频率必须严格升序。`,
        'error',
        `${subject}.frequencies[${index}]`,
      )
    }
    previous = frequency
  }
  const count = frequencies.length
  for (const key of ['stiffness', 'damping'] as const) {
    const rows: unknown = value[key]
    if (!Array.isArray(rows) || rows.length !== count) {
      add(
        'link-property-frequency-invalid',
        `${label}.${key} 必须是长度为 ${count} 的数组（每个频率一个 6×6 矩阵），实际 ${describeValue(rows)}。`,
        'error',
        `${subject}.${key}`,
      )
      continue
    }
    for (const [index, row] of rows.entries()) {
      checkLinkMatrix(
        row,
        `${label}.${key}[${index}]`,
        `${subject}.${key}[${index}]`,
        add,
      )
    }
  }
}

/**
 * Link 显式局部轴：`{ x, y }` 各 3 个有限数、非零、且不平行（z = x × y 不为零）。
 * 正交化由内核完成；文档层只拦"轴退化 / 平行"这种无法确定局部基的输入。
 */
function checkLinkLocalAxes(
  value: unknown,
  label: string,
  subject: string | number | undefined,
  add: AddIssue,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    add(
      'member-link-axes-invalid',
      `${label}=${describeValue(value)} 必须是 { x: [x,y,z], y: [x,y,z] } 对象。`,
      'error',
      subject,
    )
    return
  }
  const x: unknown = value['x']
  const y: unknown = value['y']
  if (!isPoint3(x) || !isPoint3(y)) {
    add(
      'member-link-axes-invalid',
      `${label} 的 x / y 必须是 3 个有限数（方向向量）；实际 x=${describeValue(x)}、y=${describeValue(y)}。`,
      'error',
      subject,
    )
    return
  }
  const normX = Math.hypot(x[0], x[1], x[2])
  const normY = Math.hypot(y[0], y[1], y[2])
  if (!(normX > 0) || !(normY > 0)) {
    add(
      'member-link-axes-invalid',
      `${label} 的 x / y 必须是非零方向向量；实际 |x|=${formatNumber(normX)}、|y|=${formatNumber(normY)}。`,
      'error',
      subject,
    )
    return
  }
  const crossX = x[1] * y[2] - x[2] * y[1]
  const crossY = x[2] * y[0] - x[0] * y[2]
  const crossZ = x[0] * y[1] - x[1] * y[0]
  const crossNorm = Math.hypot(crossX, crossY, crossZ)
  if (!(crossNorm > LOCAL_AXES_TOLERANCE * normX * normY)) {
    add(
      'member-link-axes-invalid',
      `${label} 的 x 与 y 平行（|x×y|/(|x||y|)=${formatNumber(crossNorm / (normX * normY))}）：` +
        '无法确定局部 z = x × y 的方向。请给出两个不共线的方向向量。',
      'error',
      subject,
    )
  }
}

/**
 * 校验顶层 `linkProperties`，返回 id → 定义（第一个合法定义生效，供构件引用检查）。
 * 这会报告所有定义级问题，不因某条定义坏了就跳过其它条目。
 */
function checkLinkPropertyDefinitions(
  definitions: readonly unknown[],
  add: AddIssue,
): ReadonlyMap<string, LinkPropertyDef> {
  const byId = new Map<string, LinkPropertyDef>()
  const definedIds = new Set<string>()
  const definedNames = new Set<string>()
  for (const [index, rawDefinition] of definitions.entries()) {
    const definitionLabel = `Link 属性[${index}]`
    const definitionSubject = `linkProperties[${index}]`
    if (!isRecord(rawDefinition)) {
      add(
        'link-property-invalid',
        `${definitionLabel} 必须是对象，实际 ${describeValue(rawDefinition)}；已跳过该条。`,
        'error',
        definitionSubject,
      )
      continue
    }
    const id: unknown = rawDefinition['id']
    if (typeof id !== 'string' || id.length === 0) {
      add(
        'link-property-id-invalid',
        `${definitionLabel} 的 id=${describeValue(id)} 必须是非空字符串（如 linkprop-1）。`,
        'error',
        `${definitionSubject}.id`,
      )
    } else {
      if (definedIds.has(id)) {
        add(
          'link-property-id-duplicate',
          `Link 属性 id=${JSON.stringify(id)} 重复；id 必须文档内唯一。`,
          'error',
          `${definitionSubject}.id`,
        )
      } else {
        definedIds.add(id)
        byId.set(id, rawDefinition as unknown as LinkPropertyDef)
      }
    }
    const name: unknown = rawDefinition['name']
    if (typeof name !== 'string' || name.length === 0) {
      add(
        'link-property-name-invalid',
        `${definitionLabel} 的 name=${describeValue(name)} 必须是非空字符串。`,
        'error',
        `${definitionSubject}.name`,
      )
    } else if (definedNames.has(name)) {
      add(
        'link-property-name-duplicate',
        `Link 属性 name=${JSON.stringify(name)} 重复；name 必须文档内唯一。`,
        'error',
        `${definitionSubject}.name`,
      )
    } else {
      definedNames.add(name)
    }

    const label = `${definitionLabel}（${JSON.stringify(id)}）`
    const type: unknown = rawDefinition['type']
    const typeValid = includesValue(LINK_PROPERTY_TYPES, type)
    if (!typeValid) {
      add(
        'link-property-type-invalid',
        `${label} 的 type=${describeValue(type)} 不是 ${LINK_PROPERTY_TYPES.join(' / ')} 之一。`,
        'error',
        `${definitionSubject}.type`,
      )
    }

    // ── 顶层通用数值字段 ──────────────────────────────────────────
    checkLinkScalar(rawDefinition['mass'], `${label} 的 mass`, `${definitionSubject}.mass`, add, {
      kind: 'nonnegative',
    })
    checkLinkScalar(rawDefinition['weight'], `${label} 的 weight`, `${definitionSubject}.weight`, add, {
      kind: 'nonnegative',
    })
    checkLinkScalar(
      rawDefinition['defLength'],
      `${label} 的 defLength`,
      `${definitionSubject}.defLength`,
      add,
      { kind: 'positive' },
    )
    checkLinkScalar(
      rawDefinition['defArea'],
      `${label} 的 defArea`,
      `${definitionSubject}.defArea`,
      add,
      { kind: 'positive' },
    )
    const rotInertia: unknown = rawDefinition['rotInertia']
    if (rotInertia !== undefined) {
      if (
        !Array.isArray(rotInertia) ||
        rotInertia.length !== 3 ||
        !rotInertia.every((component) => isFiniteNumber(component) && component >= 0)
      ) {
        add(
          'link-property-value-invalid',
          `${label} 的 rotInertia=${describeValue(rotInertia)} 必须是 3 个非负有限数 [rx, ry, rz]（kg·m²）。`,
          'error',
          `${definitionSubject}.rotInertia`,
        )
      }
    }
    const pDelta: unknown = rawDefinition['pDelta']
    if (pDelta !== undefined) {
      if (
        !Array.isArray(pDelta) ||
        pDelta.length !== 4 ||
        !pDelta.every((component) => isFiniteNumber(component))
      ) {
        add(
          'link-property-value-invalid',
          `${label} 的 pDelta=${describeValue(pDelta)} 必须是 4 个有限数 [PDM2I, PDM2J, PDM3I, PDM3J]。`,
          'error',
          `${definitionSubject}.pDelta`,
        )
      }
    }

    // ── 方向属性 ────────────────────────────────────────────────
    const rawDirections: unknown = rawDefinition['directions']
    let directionCount = 0
    if (!isRecord(rawDirections)) {
      add(
        'link-property-direction-invalid',
        `${label} 的 directions=${describeValue(rawDirections)} 必须是按 ${LINK_DOFS.join(' / ')} 索引的对象。`,
        'error',
        `${definitionSubject}.directions`,
      )
    } else {
      for (const key of Object.keys(rawDirections)) {
        if (!(LINK_DOFS as readonly string[]).includes(key)) {
          add(
            'link-property-direction-invalid',
            `${label} 的 directions 含未知自由度 ${JSON.stringify(key)}；只能是 ${LINK_DOFS.join(' / ')}。`,
            'error',
            `${definitionSubject}.directions.${key}`,
          )
        }
      }
      for (const dof of LINK_DOFS) {
        const rawDirection: unknown = rawDirections[dof]
        if (rawDirection === undefined) continue
        directionCount += 1
        const directionLabel = `${label} 的 directions.${dof}`
        const directionSubject = `${definitionSubject}.directions.${dof}`
        if (!isRecord(rawDirection)) {
          add(
            'link-property-direction-invalid',
            `${directionLabel}=${describeValue(rawDirection)} 必须是对象。`,
            'error',
            directionSubject,
          )
          continue
        }
        const effectiveStiffness: unknown = rawDirection['effectiveStiffness']
        if (!isFiniteNumber(effectiveStiffness) || effectiveStiffness < 0) {
          add(
            'link-property-direction-invalid',
            `${directionLabel}.effectiveStiffness=${describeValue(effectiveStiffness)} 必填且必须是非负有限数。`,
            'error',
            `${directionSubject}.effectiveStiffness`,
          )
        }
        checkLinkScalar(
          rawDirection['effectiveDamping'],
          `${directionLabel}.effectiveDamping`,
          `${directionSubject}.effectiveDamping`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkBoolean(
          rawDirection['fixed'],
          `${directionLabel}.fixed`,
          `${directionSubject}.fixed`,
          add,
        )
        checkLinkBoolean(
          rawDirection['nonlinear'],
          `${directionLabel}.nonlinear`,
          `${directionSubject}.nonlinear`,
          add,
        )
        checkLinkScalar(
          rawDirection['stiffness'],
          `${directionLabel}.stiffness`,
          `${directionSubject}.stiffness`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['damping'],
          `${directionLabel}.damping`,
          `${directionSubject}.damping`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['dampingExponent'],
          `${directionLabel}.dampingExponent`,
          `${directionSubject}.dampingExponent`,
          add,
          { kind: 'positive' },
        )
        const rawCurve: unknown = rawDirection['curve']
        const curveCount =
          rawCurve === undefined
            ? undefined
            : checkLinkCurve(rawCurve, `${directionLabel}.curve`, `${directionSubject}.curve`, add)
        const hysteresis: unknown = rawDirection['hysteresis']
        if (
          hysteresis !== undefined &&
          !includesValue(['kinematic', 'takeda', 'pivot'] as const, hysteresis)
        ) {
          add(
            'link-property-value-invalid',
            `${directionLabel}.hysteresis=${describeValue(hysteresis)} 必须是 kinematic / takeda / pivot 之一。`,
            'error',
            `${directionSubject}.hysteresis`,
          )
        }
        checkLinkScalar(
          rawDirection['opening'],
          `${directionLabel}.opening`,
          `${directionSubject}.opening`,
          add,
          { kind: 'finite' },
        )
        checkLinkScalar(
          rawDirection['yieldStrength'],
          `${directionLabel}.yieldStrength`,
          `${directionSubject}.yieldStrength`,
          add,
          { kind: 'positive' },
        )
        checkLinkScalar(
          rawDirection['postYieldStiffnessRatio'],
          `${directionLabel}.postYieldStiffnessRatio`,
          `${directionSubject}.postYieldStiffnessRatio`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['yieldExponent'],
          `${directionLabel}.yieldExponent`,
          `${directionSubject}.yieldExponent`,
          add,
          { kind: 'positive' },
        )
        checkLinkScalar(
          rawDirection['stiffnessDegradation'],
          `${directionLabel}.stiffnessDegradation`,
          `${directionSubject}.stiffnessDegradation`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['strengthDegradation'],
          `${directionLabel}.strengthDegradation`,
          `${directionSubject}.strengthDegradation`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['radius'],
          `${directionLabel}.radius`,
          `${directionSubject}.radius`,
          add,
          { kind: 'positive' },
        )
        checkLinkScalar(
          rawDirection['frictionCoefficientSlow'],
          `${directionLabel}.frictionCoefficientSlow`,
          `${directionSubject}.frictionCoefficientSlow`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['frictionCoefficientFast'],
          `${directionLabel}.frictionCoefficientFast`,
          `${directionSubject}.frictionCoefficientFast`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['rateParameter'],
          `${directionLabel}.rateParameter`,
          `${directionSubject}.rateParameter`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkBoolean(
          rawDirection['uplift'],
          `${directionLabel}.uplift`,
          `${directionSubject}.uplift`,
          add,
        )
        checkLinkScalar(
          rawDirection['upliftClearance'],
          `${directionLabel}.upliftClearance`,
          `${directionSubject}.upliftClearance`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['tensionStiffness'],
          `${directionLabel}.tensionStiffness`,
          `${directionSubject}.tensionStiffness`,
          add,
          { kind: 'nonnegative' },
        )
        checkLinkScalar(
          rawDirection['tensionYieldStrength'],
          `${directionLabel}.tensionYieldStrength`,
          `${directionSubject}.tensionYieldStrength`,
          add,
          { kind: 'positive' },
        )

        // 按类型的**关键字段存在性**要求（给出稳定错误码，不静默按缺省 0 算）。
        const requireDirectionField = (
          field: string,
          reason: string,
          check: (value: unknown) => boolean,
        ): void => {
          const fieldValue: unknown = rawDirection[field]
          if (fieldValue === undefined) {
            add(
              'link-property-type-field-missing',
              `${directionLabel} 缺少 ${field}：${reason}`,
              'error',
              `${directionSubject}.${field}`,
            )
            return
          }
          if (!check(fieldValue)) {
            add(
              'link-property-value-invalid',
              `${directionLabel}.${field}=${describeValue(fieldValue)} 不满足 ${typeValid ? (type as string) : '该'} 类型的取值范围。`,
              'error',
              `${directionSubject}.${field}`,
            )
          }
        }
        const hasExplicitNonlinearDirection = Object.values(rawDirections).some(
          (entry) =>
            isRecord(entry) &&
            entry['fixed'] !== true &&
            entry['nonlinear'] === true,
        )
        const requiresTypeFields =
          rawDirection['fixed'] !== true &&
          rawDirection['nonlinear'] !== false &&
          (rawDirection['nonlinear'] === true || !hasExplicitNonlinearDirection)
        if (typeValid && requiresTypeFields) {
          switch (type) {
            case 'multi-linear-elastic':
            case 'multi-linear-plastic':
              if (rawCurve === undefined) {
                add(
                  'link-property-type-field-missing',
                  `${directionLabel} 缺少 curve：${type} 需要至少 2 个点的位移-力曲线。`,
                  'error',
                  `${directionSubject}.curve`,
                )
              } else if (curveCount !== undefined && curveCount < 2) {
                add(
                  'link-property-curve-invalid',
                  `${directionLabel}.curve 只有 ${curveCount} 个点：${type} 至少需要 2 个点。`,
                  'error',
                  `${directionSubject}.curve`,
                )
              }
              break
            case 'gap':
            case 'hook':
              requireDirectionField(
                'stiffness',
                `${type} 需要非线性刚度 stiffness（初始/弹性刚度 k）`,
                (value) => isFiniteNumber(value) && value >= 0,
              )
              requireDirectionField(
                'opening',
                `${type} 需要初始开口 opening（U: m；R: rad）`,
                (value) => isFiniteNumber(value),
              )
              break
            case 'damper':
              requireDirectionField(
                'damping',
                'damper 需要黏滞系数 damping',
                (value) => isFiniteNumber(value) && value >= 0,
              )
              break
            case 'plastic-wen':
              requireDirectionField(
                'yieldStrength',
                'plastic-wen 需要屈服强度 yieldStrength（>0）',
                (value) => isFiniteNumber(value) && value > 0,
              )
              break
            case 'rubber-isolator':
            case 'high-damping-rubber-isolator':
              if (rawDirection['nonlinear'] === true) {
                requireDirectionField(
                  'yieldStrength',
                  `${type} 非线性方向需要屈服强度 yieldStrength（>0）`,
                  (value) => isFiniteNumber(value) && value > 0,
                )
              }
              break
            case 'friction-isolator':
            case 'tc-friction-isolator':
              // U1 为竖向承载方向，水平剪切方向才要求摩擦摆半径与摩擦系数
              if (dof !== 'U1' || !hasExplicitNonlinearDirection) {
                requireDirectionField(
                  'radius',
                  `${type} 需要摩擦摆半径 radius（>0）`,
                  (value) => isFiniteNumber(value) && value > 0,
                )
                if (
                  rawDirection['frictionCoefficientSlow'] === undefined &&
                  rawDirection['frictionCoefficientFast'] === undefined
                ) {
                  add(
                    'link-property-type-field-missing',
                    `${directionLabel} 缺少 frictionCoefficientSlow / frictionCoefficientFast：` +
                      `${type} 至少需要一个摩擦系数。`,
                    'error',
                    `${directionSubject}.frictionCoefficientSlow`,
                  )
                }
              }
              break
            default:
              break
          }
        }
      }
      if (directionCount === 0 && type !== 'coupled-linear') {
        add(
          'link-property-direction-invalid',
          `${label} 的 directions 为空：除 coupled-linear（用耦合矩阵）外，` +
            'Link 属性至少需要在一个自由度上给出方向属性。',
          'error',
          `${definitionSubject}.directions`,
        )
      }
    }

    // ── 耦合矩阵 / 频变属性 ─────────────────────────────────────
    const coupledStiffness: unknown = rawDefinition['coupledStiffness']
    const coupledDamping: unknown = rawDefinition['coupledDamping']
    if (typeValid && type !== 'coupled-linear' && coupledStiffness !== undefined) {
      add(
        'link-property-field-not-applicable',
        `${label} 的类型是 ${type}，不应提供 coupledStiffness：6×6 耦合刚度矩阵仅适用于 coupled-linear。`,
        'error',
        `${definitionSubject}.coupledStiffness`,
      )
    } else if (typeValid && type === 'coupled-linear' && coupledStiffness === undefined) {
      add(
        'link-property-type-field-missing',
        `${label} 缺少 coupledStiffness：coupled-linear 需要 6×6 对称刚度矩阵（36 个数）。`,
        'error',
        `${definitionSubject}.coupledStiffness`,
      )
    } else if (coupledStiffness !== undefined) {
      checkLinkMatrix(
        coupledStiffness,
        `${label} 的 coupledStiffness`,
        `${definitionSubject}.coupledStiffness`,
        add,
      )
    }
    if (typeValid && type !== 'coupled-linear' && coupledDamping !== undefined) {
      add(
        'link-property-field-not-applicable',
        `${label} 的类型是 ${type}，不应提供 coupledDamping：6×6 耦合阻尼矩阵仅适用于 coupled-linear。`,
        'error',
        `${definitionSubject}.coupledDamping`,
      )
    } else if (coupledDamping !== undefined) {
      checkLinkMatrix(
        coupledDamping,
        `${label} 的 coupledDamping`,
        `${definitionSubject}.coupledDamping`,
        add,
      )
    }
    checkLinkFrequencyDependent(
      rawDefinition['frequencyDependent'],
      `${label} 的 frequencyDependent`,
      `${definitionSubject}.frequencyDependent`,
      add,
    )

    // linear 类型：六个方向的有效刚度与有效阻尼不能全为 0（且没有 fixed 方向），
    // 否则等于"什么都不连接"；仅允许有效刚度 / 有效阻尼 / fixed，不认未使用的非线性 stiffness。
    if (typeValid && type === 'linear' && isRecord(rawDirections)) {
      let anyConnected = false
      for (const dof of LINK_DOFS) {
        const rawDirection: unknown = rawDirections[dof]
        if (!isRecord(rawDirection)) continue
        const effectiveStiffness: unknown = rawDirection['effectiveStiffness']
        if (isFiniteNumber(effectiveStiffness) && effectiveStiffness > 0) anyConnected = true
        const effectiveDamping: unknown = rawDirection['effectiveDamping']
        if (isFiniteNumber(effectiveDamping) && effectiveDamping > 0) anyConnected = true
        if (rawDirection['fixed'] === true) anyConnected = true
      }
      if (!anyConnected) {
        add(
          'link-property-stiffness-all-zero',
          `${label} 是 linear 类型但六个方向的有效刚度与有效阻尼全为 0（也没有 fixed 方向）：` +
            '等于建了一条什么都不连接的 Link。请至少给一个方向非零刚度或阻尼。',
          'error',
          definitionSubject,
        )
      }
    }
  }
  return byId
}

export function validateProjectDocumentV8(
  doc: ProjectDocumentV8,
  registries: DocumentRegistries = { specializations: new StructSpecializationRegistry() },
  options?: DocumentValidationOptions,
): DocumentValidationReport {
  return validateProjectDocumentV8Core(doc, registries, false, options?.deferLoadTransferGeometry === true)
}

/** `deferLoadTransferGeometry` 只用于编辑期快速校验（ADR-0097）；默认 false 保持完整校验。 */
export interface DocumentValidationOptions {
  readonly deferLoadTransferGeometry?: boolean
}

function validateProjectDocumentV8Core(
  doc: ProjectDocumentV8,
  registries: DocumentRegistries,
  includeContent: boolean,
  deferLoadTransferGeometry = false,
): DocumentValidationReport {
  const issues: DocumentIssue[] = []
  const add: AddIssue = (code, message, severity, subject) => {
    issues.push(subject === undefined ? { code, message, severity } : { code, message, severity, subject })
  }
  const report = (): DocumentValidationReport => ({
    ok: !issues.some((issue) => issue.severity === 'error'),
    issues,
  })

  if (!isRecord(doc)) {
    add('document-malformed', '文档根必须是对象；已拒绝继续解释。', 'error')
    return report()
  }
  // **硬门禁**：仍带 `supports` 字段（哪怕空数组）就是旧写法的文档。静默忽略
  // 会让"文件里明明有支座"与"算出来没有约束"同时成立——约束被悄悄丢掉，
  // 结果偏小却不报错。ADR-0057 明确要求显式拒绝。
  if (Object.hasOwn(doc as unknown as object, 'supports')) {
    add(
      'joint-support-attribute-required',
      '文档仍带 supports 字段：支座已改为结点属性（joints[].support），局部轴是 joint.csys。' +
        '校验器**不会**静默忽略旧字段——那会让约束悄悄消失。' +
        '请把每条支座的 preset / fixed / springs / settlement 写到它锚定结点的 support 上，' +
        '把 axes 写到该结点的 csys 上（删除独立支座数组）。',
      'error',
      'supports',
    )
  }
  if (doc.formatVersion !== FORMAT_VERSION) {
    const declaredVersion: unknown = doc.formatVersion
    add(
      'format-version-unsupported',
      `文档格式版本 ${formatScalar(declaredVersion)} 不是 v${FORMAT_VERSION}；` +
        `本程序只接受 v${FORMAT_VERSION}。` +
        (declaredVersion === 9
          ? 'v9 文档需先经迁移入口 migrateDocumentToCurrent / upgradeV9ToV10 单向无损迁移到 v10 再校验。'
          : 'v8 及更早文件已废弃、不做迁移（ADR-0021：SAP2000 u/v/w 对齐）。') +
        `请按 v${FORMAT_VERSION}（conventions=${CONVENTIONS}）重建文档后再打开。`,
      'error',
      'formatVersion',
    )
    return report()
  }
  const conventionsMismatch = checkConventionsMismatch(doc.conventions)
  if (conventionsMismatch !== undefined) {
    add('conventions-mismatch', conventionsMismatch.message, conventionsMismatch.severity, 'conventions')
  }

  const joints = arrayOf<Joint>(doc.joints, 'joints', add)
  const members = arrayOf<DocumentMemberV8>(doc.members, 'members', add)
  const groups = arrayOf<GroupV7>(doc.groups, 'groups', add)
  const patterns = arrayOf<LoadPatternV7>(doc.patterns, 'patterns', add)
  const frameSections = arrayOf<FrameSection>(doc.frameSections, 'frameSections', add)
  const surfaceSections = arrayOf<SurfaceSection>(doc.surfaceSections, 'surfaceSections', add)
  const solidSections = arrayOf<SolidSection>(doc.solidSections, 'solidSections', add)
  const cableSections = arrayOf<CableSection>(doc.cableSections, 'cableSections', add)
  const materials = arrayOf<StructMaterial>(doc.materials, 'materials', add)
  // Link 属性库是 v10 新增的**可选**顶层字段：缺省 = 没有属性定义（旧文档零迁移）。
  // 条目形状与其它顶层集合同口径（非数组 / 非对象 → `document-malformed`），
  // 字段级规则交给 `checkLinkPropertyDefinitions`。
  const linkProperties =
    doc.linkProperties === undefined
      ? []
      : arrayOf<LinkPropertyDef>(doc.linkProperties, 'linkProperties', add)
  const linkPropertyById = checkLinkPropertyDefinitions(linkProperties, add)
  // 轴线是可选字段：缺省 = 没有轴线（旧文档零迁移）。条目形状在这里与其它
  // 顶层集合同口径（非对象 / 非数组 → `document-malformed`），身份与曲线判据
  // 交给 `axis.ts`（与 store 写入口共用同一份实现）。
  const axes = doc.axes === undefined ? [] : arrayOf<StructAxis>(doc.axes, 'axes', add)
  const timeFunctions =
    doc.timeFunctions === undefined ? [] : arrayOf<TimeFunction>(doc.timeFunctions, 'timeFunctions', add)
  const massSources =
    doc.massSources === undefined ? [] : arrayOf<MassSourceDef>(doc.massSources, 'massSources', add)
  const responseSpectra =
    doc.responseSpectra === undefined
      ? []
      : arrayOf<ResponseSpectrumDef>(doc.responseSpectra, 'responseSpectra', add)
  const loadCases = includeContent
    ? arrayOf<DocumentLoadCase>(doc.loadCases, 'loadCases', add)
    : []
  const loadCombinations = includeContent
    ? arrayOf<DocumentLoadCombination>(doc.loadCombinations, 'loadCombinations', add)
    : []
  const specializations = includeContent
    ? stringArray(doc.specializations, 'specializations', add)
    : []
  const header: DocumentAnalysisHeader = includeContent
    ? inspectDocumentAnalysisHeader(doc as unknown as Record<string, unknown>, loadCases, add)
    : {
        analysisConfig: undefined,
        discretization: undefined,
        declaredCaseTypes: new Set<CaseType>(),
        releaseFailClosedPath: undefined,
        analysisType: 'linear',
      }
  const {
    analysisConfig,
    discretization,
    declaredCaseTypes,
    releaseFailClosedPath,
    analysisType,
  } = header
  // `rigidLinks` 是可选字段；显式 `null` / 标量仍是坏数据。保留未过滤条目，
  // 让下面的逐条检查对 `null` 报问题而不是抛 TypeError。
  const rawRigidLinks =
    doc.rigidLinks === undefined ? [] : arrayOf<unknown>(doc.rigidLinks, 'rigidLinks', add)
  const rigidLinks = rawRigidLinks.filter((entry): entry is DocumentRigidLinkV7 => isRecord(entry))

  // ── 反应谱工况：只接受命名谱引用（`spec.spectrumId`）──────────────
  // legacy 内联谱（`spec.spectrum`）曾在打开时被自动迁移成命名谱；迁移层删除后
  // 不再接受——静默换算会让"文档里存着一种谱、求解按另一种谱算"。
  // 同时给了 spectrumId 与 spectrum 的冲突留给 v6 内容规则报
  // `case-spectrum-conflict`，这里只拦"只有内联谱"的 v8 文档。
  if (Array.isArray(doc.loadCases)) {
    for (const [index, loadCase] of doc.loadCases.entries()) {
      if (!isRecord(loadCase) || loadCase['type'] !== 'response-spectrum') continue
      const spec: unknown = loadCase['spec']
      if (!isRecord(spec) || spec['spectrumId'] !== undefined) continue
      if (!Object.hasOwn(spec, 'spectrum')) continue
      const rawName: unknown = loadCase['name']
      const caseName = typeof rawName === 'string' ? rawName : `loadCases[${index}]`
      add(
        'case-spectrum-legacy-unsupported',
        `工况 ${JSON.stringify(caseName)} 的 spec.spectrum 是 v6 的 legacy 内联谱；` +
          'v8 文档只接受 spec.spectrumId 引用命名谱。请在「定义 → 反应谱」新建一条谱、' +
          '把点列 / 插值 / 量纲原样搬过去，再让工况改引用 spectrumId' +
          '（v7 不再支持打开时自动迁移）。',
        'error',
        caseName,
      )
    }
  }

  // ── 纯板 / 纯膜面清单：结点局部轴与内核自动局部基互斥的判据 ─────
  // 与 v6 的 `support-axes-plate-membrane-unsupported` 同一判据，只是数据源
  // 从"支座 axes"改成"结点 csys"（ADR-0057 §7）。先扫一遍构件，下面逐 joint 用。
  const plateMembraneMemberIds: number[] = []
  for (const member of members) {
    if (member['kind'] !== 'surface') continue
    const surface: unknown = member['surface']
    if (!isRecord(surface)) continue
    const behavior: unknown = surface['behavior']
    if (behavior !== 'plate' && behavior !== 'membrane') continue
    const memberId: unknown = member['id']
    if (typeof memberId === 'number') plateMembraneMemberIds.push(memberId)
  }

  // ── joints：id 唯一、坐标有限、支座属性 / 局部坐标系 ────────────
  const jointById = new Map<number, Point3>()
  const jointAxesById = new Map<number, LocalAxes>()
  for (const [index, joint] of joints.entries()) {
    const id: unknown = joint['id']
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      add(
        'joint-id-invalid',
        `结点[${formatScalar(index)}] 的 id=${describeValue(id)} 不是正整数；` +
          'joint id 是 v7 的身份键（构件 / 支座 / 荷载 / 编组都按它引用），删除不复用。',
        'error',
        `joints[${index}]`,
      )
      continue
    }
    const coords: unknown = joint['coords']
    if (!isPoint3(coords)) {
      add(
        'joint-coords-invalid',
        `结点 ${id} 的 coords=${describeValue(coords)} 不是 3 个有限数（米）；` +
          'NaN / Infinity 会污染整张刚度矩阵，孤立结点也会吸附到不可用的位置。',
        'error',
        id,
      )
      continue
    }
    if (jointById.has(id)) {
      add(
        'joint-duplicate',
        `joint id ${id} 重复；构件 / 支座 / 荷载都按 joint id 引用，` +
          '重复编号会让锚点静默指向其中一个结点。请改成文档内唯一编号。',
        'error',
        id,
      )
      continue
    }
    jointById.set(id, coords)

    // ── 结点局部坐标系（ADR-0057 §2）：形状 → 单位 → 正交 → 右手 ──
    // 顺序是判据的一部分：形状不对时长度 / 点积 / 行列式可能是 NaN，而任何与
    // NaN 的比较都是 false——先算几何会把坏轴基**静默放行**。几何判据与 v6 的
    // `support-axes-*` 共用同一份 `localAxesResiduals` + `LOCAL_AXES_TOLERANCE`：
    // 两层用不同容差会出现"文档通过、内核拒绝"。
    const rawCsys: unknown = joint['csys']
    if (rawCsys !== undefined) {
      if (plateMembraneMemberIds.length > 0) {
        add(
          'joint-csys-plate-membrane-unsupported',
          `结点 ${id} 带局部坐标系（csys），但文档里有纯板 / 纯膜面` +
            `（构件 ${plateMembraneMemberIds.slice(0, 5).map((memberId) => formatScalar(memberId)).join('、')}` +
            `${plateMembraneMemberIds.length > 5 ? ' 等' : ''}）：` +
            '内核自动局部基与用户结点局部轴互斥；请去掉该结点的 csys 或改用 shell。' +
            '倾斜纯板 / 纯膜的结点局部基由内核按面法向自动生成（无需输入、结果里以 ' +
            'autoLocalAxes 透出），用户 csys 会与它冲突（内核报 NOT_IMPLEMENTED，' +
            '不会静默覆盖任意一套）。需要斜向支座时请把方向分解到全局分量，' +
            '或把该面改成 shell（完整壳支持倾斜面、且不与自动基冲突）。',
          'error',
          id,
        )
      }
      if (!isLocalAxesShape(rawCsys)) {
        add(
          'joint-csys-invalid',
          `结点 ${id} 的局部坐标系 csys 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
            `（局部 x/y/z 轴在全局中的方向余弦）；实际 ${describeValue(rawCsys)}。` +
            '形状不对就无法确定支座 / 节点荷载 / 强制位移的分量方向，' +
            '请补齐三个分量或删掉 csys（缺省 = 全局轴）。',
          'error',
          id,
        )
      } else {
        jointAxesById.set(id, rawCsys)
        const residuals = localAxesResiduals(rawCsys)
        const axisNames = ['x', 'y', 'z'] as const
        const nonUnit = axisNames
          .map((name, axisIndex) => ({ name, norm: residuals.norms[axisIndex] ?? Number.NaN }))
          .filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
        if (nonUnit.length > 0) {
          add(
            'joint-csys-not-unit',
            `结点 ${id} 的局部坐标轴基不是单位基：` +
              nonUnit
                .map(
                  (row) =>
                    `${row.name} 行长度 ${formatNumber(row.norm)}（判据 |‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。方向余弦必须归一化：未归一化的轴会把约束 / 弹簧刚度 / 荷载按长度比例' +
              '放大或缩小，结果看似算完、量值已偏。请把每行除以自身长度（同时保持右手性）。',
            'error',
            id,
          )
        }
        const pairNames = ['x·y', 'y·z', 'z·x'] as const
        const nonOrthogonal = pairNames
          .map((pair, pairIndex) => ({ pair, dot: residuals.dots[pairIndex] ?? Number.NaN }))
          .filter((row) => Math.abs(row.dot) > LOCAL_AXES_TOLERANCE)
        if (nonOrthogonal.length > 0) {
          add(
            'joint-csys-not-orthogonal',
            `结点 ${id} 的局部坐标轴基不是正交基：` +
              nonOrthogonal
                .map(
                  (row) =>
                    `${row.pair} = ${formatNumber(row.dot)}（判据 |dot| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。局部轴必须两两垂直：不正交时三个局部自由度会互相耦合，' +
              '而约束仍逐分量施加，同一组位移在两层解释不同。请重新构造右手正交基。',
            'error',
            id,
          )
        }
        if (residuals.determinant <= LOCAL_AXES_TOLERANCE) {
          add(
            'joint-csys-left-handed',
            `结点 ${id} 的局部坐标轴基不是右手基：det = ${formatNumber(residuals.determinant)}` +
              `（判据 det ≤ ${LOCAL_AXES_TOLERANCE}；右手单位基应为 +1，左手为 −1，退化为 0）。` +
              '左手基会把局部 y 轴方向翻 180°，转动约束 / 弯矩荷载的符号随之反号。' +
              '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
            'error',
            id,
          )
        }
      }
    }

    // ── 结点支座（ADR-0057 §1）：力学规则与 v6 完全同一份实现 ─────
    // 写入口已经拒绝旧 `supports` 数组（见函数开头的硬门禁）；这里逐结点校验
    // `support`，subject 用 joint id，文案改成"结点 N 的支座…"。
    const rawSupport: unknown = joint['support']
    if (rawSupport !== undefined) {
      if (!isRecord(rawSupport)) {
        add(
          'joint-support-invalid',
          `结点 ${id} 的 support=${describeValue(rawSupport)} 不是对象；` +
            '支座是结点属性，必须是 { preset, fixed?, springs?, settlement? }。' +
            '形状不对就无法确定约束，请补齐或删掉 support（缺省 = 自由结点）。',
          'error',
          id,
        )
      } else {
        checkSupportMechanics(rawSupport as unknown as JointSupport, `结点 ${id} 的支座`, id, add)
      }
    }

    // ── 结点附加质量：与支座 / 弹簧同属结点属性 ──────────────────────
    // 6 分量、有限非负、至少一个非零；与 store 写入口 / IR 校验共用
    // `jointMassIssues`，不在这里另写一套。
    const rawJointMass: unknown = joint['mass']
    if (rawJointMass !== undefined) {
      for (const massIssue of jointMassIssues(rawJointMass, `结点 ${id} `, `joints[${index}].mass`)) {
        add(massIssue.code, massIssue.message, 'error', id)
      }
    }
  }

  // ── members：拓扑计数、引用、退化几何 ───────────────────────────
  collectIds<DocumentMemberV8>(members, 'member-duplicate', 'member-id-invalid', '构件', add)
  const memberById = new Map<number, DocumentMemberV8>()
  for (const member of members) {
    const id: unknown = member['id']
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    if (!memberById.has(id)) memberById.set(id, member)
  }

  // ── v8 材料对象：id 唯一 + kind / elastic / design / constitutive ──
  //
  // 材料是唯一存放 E / ν / ρ / α / design / constitutive 的地方（ADR-0059 §1），
  // 所以定义级规则必须在打开边界一次报全，不能等派生时才发现材料缺 E。
  const materialById = new Map<string, StructMaterial>()
  for (const [index, material] of materials.entries()) {
    const materialId: unknown = material['id']
    if (typeof materialId !== 'string' || materialId.length === 0) {
      add(
        'material-id-invalid',
        `材料[${index}] 的 id=${describeValue(materialId)} 必须是非空字符串（如 mat-1）。`,
        'error',
        `materials[${index}].id`,
      )
      continue
    }
    if (materialById.has(materialId)) {
      add(
        'material-duplicate',
        `材料 id=${JSON.stringify(materialId)} 重复；材料 id 必须文档内唯一。`,
        'error',
        `materials[${index}].id`,
      )
      continue
    }
    materialById.set(materialId, material)
  }
  for (const [index, material] of materials.entries()) {
    checkStructMaterial(material, index, add)
  }

  // ── v8 截面定义：frame / surface / solid / cable 各自校验，id 共享一个空间 ────
  //
  // 引用字段只有一个字符串 id（`member.sectionId`），各族截面各自编号会让同一个
  // id 指向两条定义，所以合并查重（与 v6 ADR-0045 的口径一致）。
  const allSectionIds = new Set<string>()
  const frameSectionIds = new Set<string>()
  for (const [index, section] of frameSections.entries()) {
    const sectionId: unknown = section['id']
    if (typeof sectionId !== 'string' || sectionId.length === 0) {
      add(
        'section-id-invalid',
        `框架截面[${index}] 的 id=${describeValue(sectionId)} 必须是非空字符串（如 sec-1）。`,
        'error',
        `frameSections[${index}].id`,
      )
    } else {
      if (allSectionIds.has(sectionId)) {
        add(
          'section-duplicate',
          `截面 id=${JSON.stringify(sectionId)} 在 frameSections / surfaceSections / solidSections / cableSections 里重复；` +
            '构件只有一个 sectionId，同一个 id 不能同时指向两条定义。',
          'error',
          `frameSections[${index}].id`,
        )
      }
      allSectionIds.add(sectionId)
      frameSectionIds.add(sectionId)
    }
    checkFrameSection(section, index, materialById, add)
  }
  const surfaceSectionIds = new Set<string>()
  for (const [index, section] of surfaceSections.entries()) {
    const sectionId: unknown = section['id']
    if (typeof sectionId !== 'string' || sectionId.length === 0) {
      add(
        'section-id-invalid',
        `面截面[${index}] 的 id=${describeValue(sectionId)} 必须是非空字符串（如 sec-1）。`,
        'error',
        `surfaceSections[${index}].id`,
      )
    } else {
      if (allSectionIds.has(sectionId)) {
        add(
          'section-duplicate',
          `截面 id=${JSON.stringify(sectionId)} 在 frameSections / surfaceSections / solidSections / cableSections 里重复；` +
            '构件只有一个 sectionId，同一个 id 不能同时指向两条定义。',
          'error',
          `surfaceSections[${index}].id`,
        )
      }
      allSectionIds.add(sectionId)
      surfaceSectionIds.add(sectionId)
    }
    checkSurfaceSection(section, index, materialById, add)
  }
  // ── v8 体块截面：family / materialId（体块没有 A/I 特性，只有材料来源）──
  const solidSectionIds = new Set<string>()
  for (const [index, section] of solidSections.entries()) {
    const sectionId: unknown = section['id']
    if (typeof sectionId !== 'string' || sectionId.length === 0) {
      add(
        'section-id-invalid',
        `体块截面[${index}] 的 id=${describeValue(sectionId)} 必须是非空字符串（如 sec-1）。`,
        'error',
        `solidSections[${index}].id`,
      )
    } else {
      if (allSectionIds.has(sectionId)) {
        add(
          'section-duplicate',
          `截面 id=${JSON.stringify(sectionId)} 在 frameSections / surfaceSections / solidSections / cableSections 里重复；` +
            '构件只有一个 sectionId，同一个 id 不能同时指向两条定义。',
          'error',
          `solidSections[${index}].id`,
        )
      }
      allSectionIds.add(sectionId)
      solidSectionIds.add(sectionId)
    }
    checkSolidSection(section, index, materialById, add)
  }
  // ── v8 索截面：family / materialId / area（无 I / J）──────────────
  const cableSectionIds = new Set<string>()
  for (const [index, section] of cableSections.entries()) {
    const sectionId: unknown = section['id']
    if (typeof sectionId !== 'string' || sectionId.length === 0) {
      add(
        'section-id-invalid',
        `索截面[${index}] 的 id=${describeValue(sectionId)} 必须是非空字符串（如 sec-1）。`,
        'error',
        `cableSections[${index}].id`,
      )
    } else {
      if (allSectionIds.has(sectionId)) {
        add(
          'section-duplicate',
          `截面 id=${JSON.stringify(sectionId)} 在 frameSections / surfaceSections / solidSections / cableSections 里重复；` +
            '构件只有一个 sectionId，同一个 id 不能同时指向两条定义。',
          'error',
          `cableSections[${index}].id`,
        )
      }
      allSectionIds.add(sectionId)
      cableSectionIds.add(sectionId)
    }
    checkCableSection(section, index, materialById, add)
  }

  // 截面按 id 索引：供温度 / 自重查材料属性与张拉膜交叉校验。
  const frameSectionById = new Map<string, FrameSection>()
  for (const section of frameSections) {
    const sectionId: unknown = section['id']
    if (typeof sectionId === 'string' && sectionId.length > 0 && !frameSectionById.has(sectionId)) {
      frameSectionById.set(sectionId, section)
    }
  }
  const surfaceSectionById = new Map<string, SurfaceSection>()
  for (const section of surfaceSections) {
    const sectionId: unknown = section['id']
    if (typeof sectionId === 'string' && sectionId.length > 0 && !surfaceSectionById.has(sectionId)) {
      surfaceSectionById.set(sectionId, section)
    }
  }
  const solidSectionById = new Map<string, SolidSection>()
  for (const section of solidSections) {
    const sectionId: unknown = section['id']
    if (typeof sectionId === 'string' && sectionId.length > 0 && !solidSectionById.has(sectionId)) {
      solidSectionById.set(sectionId, section)
    }
  }
  const cableSectionById = new Map<string, CableSection>()
  for (const section of cableSections) {
    const sectionId: unknown = section['id']
    if (typeof sectionId === 'string' && sectionId.length > 0 && !cableSectionById.has(sectionId)) {
      cableSectionById.set(sectionId, section)
    }
  }

  const loadOnlySplitMemberIds = includeContent && !deferLoadTransferGeometry
    ? doubleDirectionLoadOnlySplitMembers(
        members,
        patterns,
        loadCases,
        (member) => memberJointCoords(member, jointById),
        (member) => memberJointCoords(member, jointById),
      )
    : new Set<number>()

  for (const member of members) {
    const id: unknown = member['id']
    const label = `构件 ${formatScalar(id)}（${formatScalar(member['kind'])}）`
    const kind: unknown = member['kind']
    if (!isMemberKindV7(kind)) {
      add(
        'member-kind-unknown',
        `${label} 的 kind=${describeValue(kind)} 不是 v7 已知构件种类（${MEMBER_KIND_LIST}）；` +
          '未知种类无法决定几何个数与派生方式，请改成 frame / surface / solid / link / cable。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
      continue
    }
    const rawJoints: unknown = member['joints']
    if (!Array.isArray(rawJoints)) {
      add(
        'member-joints-missing',
        `${label} 缺少 joints（构件拓扑引用数组）；v7 的几何唯一来源是 ProjectDocumentV8.joints，` +
          `构件只存引用。${kind === 'frame' || kind === 'link' || kind === 'cable' ? '2' : kind === 'surface' ? '3 或 4' : '4 / 6 / 8'} ` +
          '个 joint id 按几何顺序写出。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
      continue
    }
    if (!isMemberJointCountValid(kind, rawJoints.length)) {
      add(
        'member-joints-count-invalid',
        `${label} 的 joints 个数是 ${formatScalar(rawJoints.length)}，` +
          `但 ${kind} 只接受 ${memberJointCountsOf(kind).join(' / ')} 个；` +
          '个数决定派生单元类型（frame3d / cable / shell3|4 / tet4|hex8 / link），不能静默按最近的形状解释。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
    }
    // ── v10 Link 构件字段（ADR-0100）：属性引用 / 局部轴 / 落地标志 ──
    // 这些字段只在 link 上存在；其它构件带了会被静默忽略，所以显式拒绝。
    const rawLinkPropertyId: unknown = member['linkPropertyId']
    const rawLinkAxes: unknown = member['linkAxes']
    const rawLinkGround: unknown = member['linkGround']
    if (kind !== 'link') {
      if (rawLinkPropertyId !== undefined) {
        add(
          'member-link-property-not-applicable',
          `${label} 带了 linkPropertyId=${describeValue(rawLinkPropertyId)}，但只有 link 构件引用 Link 属性。` +
            '静默忽略会让用户以为属性已生效。请删除该字段，或把构件改成 link。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
      if (rawLinkAxes !== undefined) {
        add(
          'member-link-axes-not-applicable',
          `${label} 带了 linkAxes，但只有 link 构件有显式局部轴字段。` +
            '框架的截面朝向请用 beta，面 / 体块的朝向由结点顺序决定。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
      if (rawLinkGround !== undefined) {
        add(
          'member-link-ground-not-applicable',
          `${label} 带了 linkGround=${describeValue(rawLinkGround)}，但只有 link 构件有落地（j 端接地）语义。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
    } else {
      if (rawLinkGround !== undefined && typeof rawLinkGround !== 'boolean') {
        add(
          'member-link-ground-invalid',
          `${label} 的 linkGround=${describeValue(rawLinkGround)} 必须是布尔值。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
      if (rawJoints.length === 1) {
        if (rawLinkGround !== true) {
          add(
            'member-link-ground-required',
            `${label} 只有 1 个 joint，但 linkGround 不是 true：1 个 joint 的 Link 表示 j 端接地，` +
              '必须显式写 linkGround=true。若你要的是两结点连接，请补上第二个 joint。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      } else if (rawJoints.length === 2 && rawLinkGround === true) {
        add(
          'member-link-ground-not-applicable',
          `${label} 有 2 个 joint 却写了 linkGround=true：linkGround 只用于 1 个 joint 的落地 Link` +
            '（此时 j 端自动接地）。请删除 linkGround，或删掉 j 端 joint 并保留 i 端。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
      if (rawLinkPropertyId !== undefined) {
        if (typeof rawLinkPropertyId !== 'string' || rawLinkPropertyId.length === 0) {
          add(
            'member-link-property-invalid',
            `${label} 的 linkPropertyId=${describeValue(rawLinkPropertyId)} 必须是非空字符串（linkProperties[].id）。`,
            'error',
            typeof id === 'number' ? id : undefined,
          )
        } else if (!linkPropertyById.has(rawLinkPropertyId)) {
          add(
            'member-link-property-missing',
            `${label} 引用了不存在的 Link 属性 ${JSON.stringify(rawLinkPropertyId)}；` +
              `可用属性：${[...linkPropertyById.keys()].join(' / ') || '（空）'}。` +
              '请先在 linkProperties 里补上它，或改引用到已有属性。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
      checkLinkLocalAxes(
        rawLinkAxes,
        `构件 ${formatScalar(id)} 的 linkAxes`,
        typeof id === 'number' ? id : undefined,
        add,
      )
      // 契约 §1 第 4 条：linkPropertyId 与旧 stiffness 并存时以 linkPropertyId 为准，
      // 忽略 stiffness 并给 warning（不升 error，保持旧构造 / 测试可迁移）。
      if (rawLinkPropertyId !== undefined && member['stiffness'] !== undefined) {
        add(
          'member-link-property-stiffness-ignored',
          `${label} 同时给了 linkPropertyId 与 stiffness：以 linkPropertyId 为准，` +
            'stiffness 将被忽略（规范写盘只保留 linkPropertyId + linkProperties）。',
          'warning',
          typeof id === 'number' ? id : undefined,
        )
      }
    }
    const refs: number[] = []
    let referencesBroken = false
    for (const [index, entry] of rawJoints.entries()) {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
        add(
          'member-joint-invalid',
          `${label} 的 joints[${index}]=${describeValue(entry)} 不是正整数 joint id；` +
            '请检查几何引用是否被手改成字符串 / 浮点数。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        referencesBroken = true
        continue
      }
      if (!jointById.has(entry)) {
        add(
          'member-joint-missing',
          `${label} 引用的 joint ${entry} 不存在；请先创建该结点（或把引用改成已存在的 joint id）。` +
            '构件几何只由 joints 表提供，悬空引用会让派生拿不到坐标。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        referencesBroken = true
      }
      refs.push(entry)
    }

    // 同一构件内重复引用同一个 joint = 零长度单元 / 退化面。
    // Link 是例外：它的两端引用同一个 joint 是**自连接**，v6 文档允许、迁移会
    // 产生（同坐标端点合并成同一个 joint）、派生也能算（只是警告刚度贡献为零）。
    // 这里跟迁移 / 派生同口径：warning `link-self-connection`，不判 error。
    const selfConnectedLink =
      kind === 'link' &&
      refs.length === 2 &&
      refs[0] !== undefined &&
      refs[0] === refs[1] &&
      jointById.has(refs[0])
    if (new Set(refs).size !== refs.length && !selfConnectedLink) {
      add(
        'member-joint-duplicate',
        `${label} 的 joints 里出现重复的 joint id（${refs.join(', ')}）：` +
          '同一个结点不能在单元里出现两次，否则会得到零长度单元或零面积面。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
      referencesBroken = true
    } else if (selfConnectedLink) {
      add(
        'link-self-connection',
        `${label} 的两端是同一个 joint ${refs[0]}（自连接）：` +
          '内核接受这种连接，但六个刚度分量落在同一结点、对刚度矩阵没有贡献。' +
          '零长度连接需要两个身份不同、坐标可重合的 joint（splitJoint 可拆出这种结点）；' +
          '若只是想把两个重合位置连起来，请先拆成两个 joint。',
        'warning',
        typeof id === 'number' ? id : undefined,
      )
    }

    const coords = memberJointCoords(member, jointById)
    if (!referencesBroken && coords !== undefined) {
      if (kind === 'frame' || kind === 'cable') {
        const first = coords[0]
        const last = coords[coords.length - 1]
        if (
          first !== undefined &&
          last !== undefined &&
          nodeKey(first, NODE_SNAP_TOLERANCE) === nodeKey(last, NODE_SNAP_TOLERANCE)
        ) {
          add(
            'member-degenerate',
            `${label} 两端 joint 的坐标 ${formatPoint(first)} 与 ${formatPoint(last)} 在结点容差` +
              `（${NODE_SNAP_TOLERANCE} m）内重合；派生会得到零长度单元。请修正结点坐标或引用。`,
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
      if (kind === 'surface' && (coords.length === 3 || coords.length === 4)) {
        const rawSurface: unknown = member['surface']
        const surfaceBehavior =
          isRecord(rawSurface) && isSurfaceBehavior(rawSurface['behavior'])
            ? rawSurface['behavior']
            : DEFAULT_SURFACE_BEHAVIOR
        if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
          checkSurfaceGeometryQuality(id, kind, coords, surfaceBehavior, add, includeContent)
        }
      }
      if (kind === 'solid' && coords.length !== 6) {
        // 6 点是计划 §3 预留的楔形顶点数：当前派生层没有 wedge 单元，
        // 这里只校验个数（上面的 count 检查），不假装能算体积。
        const volume = solidSignedVolume(coords)
        if (volume === undefined || !(volume > 0)) {
          add(
            'member-vertices-degenerate',
            `${label} 的体块几何退化` +
              (volume === undefined
                ? '（顶点数或坐标不满足 tet4 / hex8 的定义）'
                : volume <= 0
                  ? '（有符号体积 ≤ 0：顶点顺序反了或共面 / 共线）'
                  : '') +
              '。femrs 对 Jacobian 取绝对值、不会报错，但结果不可解释；' +
              '请按右手法则重排顶点（tet4 基面 1-2-3 自顶点 4 看逆时针；hex8 底面自外法向看逆时针）。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
      if (kind === 'link') {
        const hasLinkPropertyId = member['linkPropertyId'] !== undefined
        const stiffness: unknown = member['stiffness']
        if (!hasLinkPropertyId) {
          if (!isSpringVector(stiffness)) {
            add(
              'member-stiffness-invalid',
              `${label} 既没有 linkPropertyId，也没有合法的 6 分量刚度 stiffness（N/m、N·m/rad）；` +
                'v10 的 link 必须有 linkPropertyId（引用 linkProperties）' +
                '或 6 个有限非负对角刚度的兼容简写，否则它既不是弹簧也不是构件。',
              'error',
              typeof id === 'number' ? id : undefined,
            )
          } else {
            const values = stiffness as readonly number[]
            if (values.some((component) => component < 0)) {
              add(
                'member-stiffness-negative',
                `${label} 的 stiffness 含负分量（${values.join(', ')}）：负刚度会让结构自激失稳，` +
                  '不能当作"很软的弹簧"放过。请改成非负刚度。',
                'error',
                typeof id === 'number' ? id : undefined,
              )
            } else if (values.every((component) => component === 0)) {
              add(
                'member-stiffness-all-zero',
                `${label} 的 stiffness 六个分量全为 0：等于建了一条什么都不连接的 Link。` +
                  '请至少给一个方向非零刚度，或改用 linkPropertyId 引用 Link 属性。',
                'error',
                typeof id === 'number' ? id : undefined,
              )
            }
          }
        }
      }
    }

    // ── 截面引用：存在性 + family 匹配（ADR-0059 §3 / P1-B 体块缺口）───
    //
    // v8 构件**没有 materialId**：frame / surface 的材料在截面 parts 里，
    // solid 的材料在 `SolidSection.materialId`、cable 的在 `CableSection.materialId` 里。
    // 所以这里只查 sectionId；
    // 截面内部的材料引用由定义级 `part-material-missing` / `section-material-missing`
    // 报。缺 sectionId 时派生拿不到 E（只导荷面除外），不能静默放行。
    const sectionId: unknown = member['sectionId']
    const memberIdNum = typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : undefined
    const { loadOnly } =
      includeContent && memberIdNum !== undefined
        ? checkMemberSurfaceBehaviorFields(
            member as unknown as Readonly<Record<string, unknown>>,
            memberIdNum,
            kind,
            isSurfaceKind(kind) ? rawJoints.length : undefined,
            add,
          )
        : {
            loadOnly:
              kind === 'surface' &&
              isRecord(member['surface']) &&
              member['surface']['behavior'] === 'none',
          }
    /** 该构件种类读取哪一族截面；link 不读。 */
    const sectionFamilyOfKind =
      kind === 'frame'
        ? ('frame' as const)
        : kind === 'surface'
          ? ('surface' as const)
          : kind === 'solid'
            ? ('solid' as const)
            : isCableKind(kind)
              ? ('cable' as const)
              : undefined
    if (sectionId === undefined) {
      // 变截面构件的截面由 taper.stations 的每个桩号各自给出；顶层 sectionId
      // 本来就不是必需字段。此时没有 sectionId 不等于"没有截面"，不能再报
      // member-section-missing，否则合法的 taper-only 构件永远打不开。
      if (sectionFamilyOfKind !== undefined && !loadOnly && member['taper'] === undefined) {
        add(
          'member-section-missing',
          `${label} 没有 sectionId；v8 的构件不再有 materialId，E / ν / ρ 全部来自` +
            `截面（${sectionFamilyOfKind === 'solid'
              ? 'solidSections 的 materialId'
              : sectionFamilyOfKind === 'cable'
                ? 'cableSections 的 materialId'
                : '截面 parts 引用的材料'}）。` +
            '没有截面就取不到 E，派生 / 求解会失败。' +
            '请在截面对话框建一条截面并指定给构件。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
    } else if (typeof sectionId !== 'string' || sectionId.length === 0) {
      add(
        'member-section-id-invalid',
        `${label} 的 sectionId=${describeValue(sectionId)} 必须是非空字符串（如 sec-1）；` +
          'v8 的截面 id 是字符串，v7 的数字 id 已不再接受（ADR-0059）。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
    } else if (sectionFamilyOfKind === undefined) {
      // link 的刚度只由 6 个对角刚度分量决定，没有截面特性；静默忽略一个
      // sectionId 会让用户以为"改截面就能改刚度"。
      add(
        'member-section-ignored',
        `${label} 带了 sectionId=${JSON.stringify(sectionId)}，但 link 不读取截面：` +
          'link 的刚度只由 6 个对角刚度分量决定，没有截面特性。' +
          '请删除 sectionId，或把构件改成会读截面的 frame / surface / solid / cable。',
        'warning',
        typeof id === 'number' ? id : undefined,
      )
    } else {
      // 存在性 + **family 必须匹配**：引用到另一族（frame↔surface↔solid↔cable）也算
      // 悬空——那一定是"把面截面挂到了框架构件上"之类的错，必须在打开时暴露。
      const familySets: Readonly<
        Record<'frame' | 'surface' | 'solid' | 'cable', ReadonlySet<string>>
      > = {
        frame: frameSectionIds,
        surface: surfaceSectionIds,
        solid: solidSectionIds,
        cable: cableSectionIds,
      }
      const own = familySets[sectionFamilyOfKind]
      const familyLabels = {
        frame: '框架截面',
        surface: '面截面',
        solid: '体块截面',
        cable: '索截面',
      } as const
      const familyCollections = {
        frame: 'frameSections',
        surface: 'surfaceSections',
        solid: 'solidSections',
        cable: 'cableSections',
      } as const
      if (!own.has(sectionId)) {
        const otherFamily = (['frame', 'surface', 'solid', 'cable'] as const).find(
          (family) => family !== sectionFamilyOfKind && familySets[family].has(sectionId),
        )
        if (otherFamily !== undefined) {
          add(
            'section-kind-mismatch',
            `${label} 引用的截面 ${JSON.stringify(sectionId)} 属于另一族（` +
              `${familyLabels[otherFamily]} ${familyCollections[otherFamily]}）：` +
              (sectionFamilyOfKind === 'frame'
                ? '框架构件只能引用框架截面（面截面只有厚度、体块截面没有 A / Iy / Iz / J）。'
                : sectionFamilyOfKind === 'surface'
                  ? '面构件只能引用面截面（框架截面的 parts 不能当板厚用，体块截面也没有厚度）。'
                  : sectionFamilyOfKind === 'cable'
                    ? '索构件只能引用索截面（cableSections：材料 + 面积，没有 I / J）。' +
                      '框架截面的 A / I / J 对索没有意义，索也不会因此获得抗弯刚度。'
                    : '体块构件只能引用体块截面（solidSections：唯一作用是指向材料；' +
                      '框架 / 面截面的 A/Iu/Iv 或厚度对三维实体没有意义）。') +
              `请新建一条${familyLabels[sectionFamilyOfKind]}并改指向它，或把构件改成另一类（并确认几何）。`,
            'error',
            typeof id === 'number' ? id : undefined,
          )
        } else {
          add(
            'member-section-missing',
            `${label} 引用了不存在的${familyLabels[sectionFamilyOfKind]} ${JSON.stringify(sectionId)}；` +
              `请先在 ${familyCollections[sectionFamilyOfKind]} 里补上它，或改引用到已有截面` +
              '（批量改截面正是引用化的目的）。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
    }

    // ── 张拉膜预张力与面行为的交叉校验（P4-B）────────────────────
    //
    // `prestrainX/Y` 只有 `behavior = 'tension-membrane'` 会读；其它行为（shell /
    // plate / membrane）引用带预张力的截面时，静默忽略会让"设了预张力"与
    // "实际零预张"同时成立。反过来，张拉膜引用了**没有**预张力的截面是合法的
    // （预张力 0 = 无预应力，只拉判据照常工作）。
    if (sectionFamilyOfKind === 'surface' && typeof sectionId === 'string') {
      const referenced = surfaceSectionById.get(sectionId)
      if (referenced !== undefined) {
        const hasPrestrain =
          (referenced.prestrainX !== undefined && referenced.prestrainX !== 0) ||
          (referenced.prestrainY !== undefined && referenced.prestrainY !== 0)
        const behavior = member['surface'] === undefined ? 'shell' : surfaceBehaviorOf(member)
        if (hasPrestrain && behavior !== 'tension-membrane') {
          add(
            'surface-prestrain-requires-tension-membrane',
            `${label} 的面刚度行为是 ${behavior}，但它引用的面截面 ` +
              `${JSON.stringify(referenced.name)}（${JSON.stringify(sectionId)}）带 prestrainX / prestrainY` +
              '（张拉膜预张力）。预张力只对 behavior=tension-membrane 生效：壳 / 板 / 普通膜' +
              '读不到它，静默忽略会让用户以为设置了预张力、实际按零预张计算。' +
              '请把该面的行为改成 tension-membrane（P4-B），或清掉该截面的预张力字段。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
        if (behavior === 'tension-membrane') {
          // 材料种类：混凝土 / 钢筋不可能是张拉膜（会把 E/ν 当膜材用，结果看似
          // 正常、实际把脆性材料当织物）。钢 / 铝 / other 都允许（钢箔、铝箔、
          // 涂层织物都归 other）。这里只拦"明显不是膜"的两类。
          const part = Array.isArray(referenced.parts) ? referenced.parts[0] : undefined
          const materialId = isRecord(part) ? part['materialId'] : undefined
          const material =
            typeof materialId === 'string' ? materialById.get(materialId) : undefined
          if (
            material !== undefined &&
            (material.kind === 'concrete' || material.kind === 'rebar' || material.kind === 'timber')
          ) {
            add(
              'surface-tension-membrane-material-kind',
              `${label} 的面刚度行为是 tension-membrane（张拉膜），但它引用的面截面 ` +
                `${JSON.stringify(referenced.name)}（${JSON.stringify(sectionId)}）的材料 ` +
                `${JSON.stringify(material.name ?? material.id)} 是 ${material.kind}：` +
                '张拉膜必须是**受拉膜材**（涂层织物 / 钢箔 / 铝箔等，材料 kind 用 other 或 steel / aluminum）；' +
                '混凝土 / 钢筋不能当膜材用——它们的 E / ν 会被原样当作膜刚度，结果看似正常、实际把脆性材料当织物。' +
                '请新建一条膜材材料并改截面引用。',
              'error',
              typeof id === 'number' ? id : undefined,
            )
          }
          // 预张力为 0 的张拉膜**没有横向刚度**（平膜的面外刚度只来自预张力
          // 几何刚度）：风压 / 自重工况会变成机构，求解报不收敛。这里给 warning
          // 而不是 error——用户可能只做面内加载，或暂时还没填预张力。
          const hasPrestrain =
            (referenced.prestrainX !== undefined && referenced.prestrainX !== 0) ||
            (referenced.prestrainY !== undefined && referenced.prestrainY !== 0)
          if (!hasPrestrain) {
            add(
              'surface-tension-membrane-no-prestrain',
              `${label} 是张拉膜（tension-membrane），但面截面 ${JSON.stringify(referenced.name)}` +
                '（' +
                JSON.stringify(sectionId) +
                '）的预张应变 prestrainX / prestrainY 都是 0：平膜的面外（横向）刚度**只来自预张力**' +
                '几何刚度，无预张时风压 / 自重会把膜压成机构（非线性静力不收敛）。' +
                '请在截面里填预张应变（负值 = 预张，例如 −0.01 = 1% 预张），' +
                '或确认该面只承受面内荷载。',
              'warning',
              typeof id === 'number' ? id : undefined,
            )
          }
          if (rawJoints.length === 3) {
            add(
              'surface-tension-membrane-triangle-unsupported',
              `${label} 是三角面（3 个角点），但张拉膜只实现了**四边形** TL 膜` +
                '（内核 tension-membrane4，4 结点）：三角张拉膜尚未实现。' +
                '请把该面补成 4 个角点（或细分成四边形网格）；不要把它改成 membrane / shell' +
                '——那会按双向线弹算，丢掉只拉与预张力语义。',
              'error',
              typeof id === 'number' ? id : undefined,
            )
          }
        }
      }
    }

    // ── 索构件：框架专属字段互斥 + 预应变边界（P4-A）─────────────
    //
    // 索只有 A + E + ε0：没有 I/J（不传弯矩 / 扭矩）、没有释放 / 刚臂 /
    // 变截面 / 塑性铰 / 分段 / 转角（这些字段的力学含义在索上不存在）。
    // 静默忽略会让用户以为"给了释放所以两端铰接""给了 I 所以能抗弯"，
    // 而求解器只会算一根只受拉的二力杆。所以逐项显式报错。
    const cableForbiddenFields = [
      ['releases', '端部释放'],
      ['offsets', '端部刚臂偏移'],
      ['taper', '变截面'],
      ['taperSegments', '变截面分段'],
      ['segments', '构件级细分'],
      ['beta', '绕自身轴转角'],
      ['plasticHinge', '塑性铰'],
      ['surface', '面的刚度行为'],
      ['interiorJoints', '内部连接点'],
      ['stiffness', '连接刚度'],
    ] as const
    if (isCableKind(kind)) {
      for (const [key, what] of cableForbiddenFields) {
        if (!Object.hasOwn(member as unknown as object, key)) continue
        add(
          'cable-field-not-applicable',
          `${label} 带了 ${key}（${what}）：索只受拉、不传递弯矩 / 扭矩 / 剪力，` +
            '也没有端部释放、刚臂、变截面、塑性铰这些框架专属语义。' +
            '这些字段在索上不会被解释——请删除，或把构件改成 frame（那会按梁柱算）。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
      }
      const prestrain: unknown = member['prestrain']
      if (prestrain !== undefined) {
        if (typeof prestrain !== 'number' || !Number.isFinite(prestrain)) {
          add(
            'cable-prestrain-invalid',
            `${label} 的 prestrain=${describeValue(prestrain)} 必须是有限数（无应力应变 ε0，无量纲）；` +
              '负值 = 预张，正值 = 预压（会立即松弛）。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        } else if (!(prestrain > -1)) {
          add(
            'cable-prestrain-out-of-range',
            `${label} 的 prestrain=${String(prestrain)} 必须 > −1：无应力长度 L0·(1+ε0) ` +
              '在 ε0 ≤ −1 时为 0 或负，索无法定义。预张通常取 −0.001 ~ −0.01。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
    } else if (Object.hasOwn(member as unknown as object, 'prestrain')) {
      add(
        'prestrain-not-applicable',
        `${label} 带了 prestrain=${describeValue(
          (member as unknown as Record<string, unknown>)['prestrain'],
        )}：预应变只对 kind=cable 有意义（索的均匀初始应变）。` +
          '框架 / 面 / 体块 / link 不读它；静默忽略会让用户以为预应力已经施加。请删除，或改用应变荷载。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
    }

    // 变截面桩号也只引用**框架截面**（v8 id 为字符串）。
    const taper: unknown = member['taper']
    if (isRecord(taper) && Array.isArray(taper['stations'])) {
      for (const [index, station] of taper['stations'].entries()) {
        if (!isRecord(station)) continue
        const stationSectionId: unknown = station['sectionId']
        const stationLabel = `构件 ${formatScalar(id)} 的 taper.stations[${formatScalar(index)}]`
        if (typeof stationSectionId !== 'string' || stationSectionId.length === 0) {
          add(
            'member-taper-station-section-invalid',
            `${stationLabel} 的 sectionId=${describeValue(stationSectionId)} 必须是非空字符串` +
              '（如 sec-1）；v8 的截面 id 是字符串。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
          continue
        }
        if (frameSectionIds.has(stationSectionId)) continue
        if (
          surfaceSectionIds.has(stationSectionId) ||
          solidSectionIds.has(stationSectionId) ||
          cableSectionIds.has(stationSectionId)
        ) {
          add(
            'section-kind-mismatch',
            `${stationLabel} 引用的是${
              surfaceSectionIds.has(stationSectionId)
                ? '面截面'
                : solidSectionIds.has(stationSectionId)
                  ? '体块截面'
                  : '索截面'
            } ` +
              `${JSON.stringify(stationSectionId)}：变截面桩号只能引用框架截面（frameSections），` +
              '面 / 体块 / 索截面派生不出 A / Iy / Iz / J。请改引用到已有框架截面。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        } else {
          add(
            'member-section-missing',
            `${stationLabel} 引用了不存在的框架截面 ${JSON.stringify(stationSectionId)}；` +
              '请先在框架截面定义中补上它，或把该桩号改引用到已有截面。',
            'error',
            typeof id === 'number' ? id : undefined,
          )
        }
      }
    }

    if (includeContent && !isCableKind(kind) && memberIdNum !== undefined) {
      checkMemberBehavioralAttributes(
        member as unknown as DocumentMember,
        analysisType,
        releaseFailClosedPath,
        loadOnlySplitMemberIds,
        add,
      )
    }

    // ── interiorJoints：T 形 / 中段交点 ─────────────────────────
    const rawInterior: unknown = member['interiorJoints']
    if (rawInterior === undefined) continue
    if (kind !== 'frame') {
      add(
        'member-interior-joints-unsupported',
        `${label} 带了 interiorJoints，但内部连接点只对 frame 有"沿杆长参数 t"的语义；` +
          '面 / 体块 / link / 索没有可切分的直线段（索是单单元、不做 T 形接头）。请删除该字段，或把构件改成 frame。',
        'error',
        typeof id === 'number' ? id : undefined,
      )
      continue
    }
    if (!Array.isArray(rawInterior)) {
      add(
        'member-interior-joints-invalid',
        `${label} 的 interiorJoints=${describeValue(rawInterior)} 必须是 joint id 数组（按 i→j 顺序）。`,
        'error',
        typeof id === 'number' ? id : undefined,
      )
      continue
    }
    const start = coords?.[0]
    const end = coords?.[coords.length - 1]
    if (start === undefined || end === undefined) continue
    let previousT = -Infinity
    for (const [index, entry] of rawInterior.entries()) {
      const at = `interiorJoints[${index}]`
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
        add(
          'member-interior-joint-invalid',
          `${label} 的 ${at}=${describeValue(entry)} 不是正整数 joint id。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      const point = jointById.get(entry)
      if (point === undefined) {
        add(
          'member-interior-joint-missing',
          `${label} 的 ${at} 引用的 joint ${entry} 不存在；内部连接点必须是一个已存在的 joint。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      if (refs.includes(entry)) {
        add(
          'member-interior-joint-at-endpoint',
          `${label} 的 ${at} 引用的 joint ${entry} 已经是构件端点；` +
            '内部连接点必须落在两端之间，否则等于把构件缩成 0 长度。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      const residual = pointOnSegmentResidual(point, start, end)
      if (residual === undefined) continue
      const nearEndpoint =
        Math.hypot(point[0] - start[0], point[1] - start[1], point[2] - start[2]) <=
          NODE_SNAP_TOLERANCE ||
        Math.hypot(point[0] - end[0], point[1] - end[1], point[2] - end[2]) <= NODE_SNAP_TOLERANCE
      if (nearEndpoint || residual.t <= 0 || residual.t >= 1) {
        add(
          'member-interior-joint-at-endpoint',
          `${label} 的 ${at}（joint ${entry}，${formatPoint(point)}）落在构件端点上` +
            `（参数 t=${residual.t.toPrecision(6)}）；内部连接点必须严格在两端之间。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      if (!(residual.distance <= NODE_SNAP_TOLERANCE)) {
        add(
          'member-interior-joint-not-on-member',
          `${label} 的 ${at}（joint ${entry}，${formatPoint(point)}）不在构件直线段上：` +
            `到线段的距离 ${residual.distance.toExponential(3)} m 超过容差 ${NODE_SNAP_TOLERANCE} m。` +
            '内部连接点必须落在 i→j 的直线上（将来的折线 / 曲线构件再放宽）。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      if (!(residual.t > previousT)) {
        add(
          'member-interior-joint-unsorted',
          `${label} 的 ${at} 参数 t=${residual.t.toPrecision(6)} 没有严格大于前一个内部连接点` +
            `（t=${previousT === -Infinity ? '−∞' : previousT.toPrecision(6)}）；` +
            '内部连接点必须按 i→j 顺序保存：派生按 t 切分单元，乱序会让单元边界不稳定，' +
            '等价模型也会得到两个不同的 JSON。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        continue
      }
      previousT = residual.t
    }
  }

  // 支座不再是独立实体数组：`support-*` / `joint-csys-*` 已在上面的 joints
  // 循环里逐结点报出（subject = joint id）。旧 `supports[]` 的读取与 id 唯一性
  // 检查随之删除——字段本身由函数开头的硬门禁拒绝。

  // ── groups：jointIds 引用与规范化 + 层级/种类/成员 groupIds ──────
  const groupIds = collectIds<GroupV7>(groups, 'group-duplicate', 'group-id-invalid', '分组', add)
  for (const group of groups) {
    const id: unknown = group['id']
    const label = `编组 ${formatScalar(id)}（${formatScalar(group['name'])}）`
    const raw: unknown = group['jointIds']
    if (raw === undefined) continue
    if (!Array.isArray(raw)) {
      add(
        'group-joint-ids-invalid',
        `${label} 的 jointIds=${describeValue(raw)} 必须是 joint id 数组。`,
        'error',
        typeof id === 'number' ? id : undefined,
      )
      continue
    }
    const seen = new Set<number>()
    let previous = -Infinity
    let broken = false
    for (const [index, entry] of raw.entries()) {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
        add(
          'group-joint-ids-invalid',
          `${label} 的 jointIds[${index}]=${describeValue(entry)} 不是正整数 joint id。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
        broken = true
        continue
      }
      if (!jointById.has(entry)) {
        add(
          'group-joint-missing',
          `${label} 的 jointIds 引用不存在的 joint ${entry}；` +
            'v6 的坐标引用已改成 joint id，悬空引用不再只是"几何改了"的 warning，而是坏引用。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        broken = true
        continue
      }
      if (seen.has(entry)) {
        add(
          'group-joint-ids-duplicate',
          `${label} 的 jointIds 里 joint ${entry} 重复：成员关系是集合，重复项会让节点数被数两次。`,
          'error',
          typeof id === 'number' ? id : undefined,
        )
        broken = true
        continue
      }
      seen.add(entry)
      if (!(entry > previous)) {
        add(
          'group-joint-ids-unsorted',
          `${label} 的 jointIds 未按升序排列（${raw.join(', ')}）：写入路径会排序，` +
            '非规范顺序会让等价的组出现两种 JSON（撤销 / diff 误报改动）。',
          'error',
          typeof id === 'number' ? id : undefined,
        )
        broken = true
      }
      previous = entry
    }
    if (broken) continue
  }

  // ── 荷载锚点：nodal / displacement → joint；其余 → member ─────
  collectIds<LoadPatternV7>(patterns, 'pattern-duplicate', 'pattern-id-invalid', '荷载样式', add)
  for (const pattern of patterns) {
    const patternLabel = `荷载样式 ${formatScalar(pattern['id'])}`
    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      add(
        'pattern-loads-invalid',
        `${patternLabel} 的 loads=${describeValue(rawLoads)} 必须是荷载数组。`,
        'error',
        typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
      )
      continue
    }
    for (const [index, rawLoad] of rawLoads.entries()) {
      if (!isRecord(rawLoad)) {
        add(
          'load-malformed',
          `${patternLabel} 的 loads[${index}] 必须是对象；已跳过该条。`,
          'error',
          typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
        )
        continue
      }
      const loadLabel = `${patternLabel} 的 loads[${index}]`
      const kind: unknown = rawLoad['kind']
      if (kind === 'nodal' || kind === 'displacement') {
        // **去位置硬门禁**（ADR-0057 §1）：节点荷载 / 强制位移作用在结点上，
        // 没有"构件 + 端部 / 参数位置"的概念。带着这些键的文档一律拒绝——
        // 静默忽略会让用户以为位置语义生效，或在迁移时把锚点算到错误结点。
        const positionKeys = ['member', 'end', 'at', 't', 'position'] as const
        const presentKeys = positionKeys.filter((key) => Object.hasOwn(rawLoad, key))
        if (presentKeys.length > 0) {
          add(
            kind === 'nodal' ? 'nodal-load-position-removed' : 'displacement-load-position-removed',
            `${loadLabel}（${formatScalar(kind)}）带了位置键 ${presentKeys.join(' / ')}：` +
              '节点荷载 / 强制位移没有位置概念，只锚 joint——v7 起任何 member / end / at / t / position ' +
              '语义都不存在。请删除这些键，并把施加位置改成 joint（结点编号）。',
            'error',
            typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
          )
        }
        const joint: unknown = rawLoad['joint']
        if (typeof joint !== 'number' || !Number.isInteger(joint) || joint <= 0) {
          add(
            'load-joint-invalid',
            `${loadLabel}（${formatScalar(kind)}）的 joint=${describeValue(joint)} 不是正整数 joint id；` +
              'v7 的结点荷载 / 强制位移必须锚在结点上。',
            'error',
            typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
          )
        } else if (!jointById.has(joint)) {
          add(
            'load-joint-missing',
            `${loadLabel}（${formatScalar(kind)}）锚定的 joint ${joint} 不存在；` +
              '荷载会落空（派生时找不到施加结点）。',
            'error',
            typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
          )
        }
      } else if (
        kind === 'line' ||
        kind === 'surface' ||
        kind === 'temperature' ||
        kind === 'strain' ||
        kind === 'face-pressure'
      ) {
        const member: unknown = rawLoad['member']
        if (typeof member !== 'number' || !Number.isInteger(member) || member <= 0) {
          add(
            'load-member-invalid',
            `${loadLabel}（${formatScalar(kind)}）的 member=${describeValue(member)} 不是正整数构件 id。`,
            'error',
            typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
          )
        } else if (!includeContent && !memberById.has(member)) {
          add(
            'load-member-missing',
            `${loadLabel}（${formatScalar(kind)}）引用的构件 ${member} 不存在；` +
              '线 / 面 / 温度 / 应变 / 实体面压力仍锚在构件上，悬空引用会让荷载静默丢失。',
            'error',
            typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
          )
        }
      } else {
        add(
          'load-kind-unknown',
          `${loadLabel} 的 kind=${describeValue(kind)} 不是 v7 已知荷载种类。`,
          'error',
          typeof pattern['id'] === 'number' ? pattern['id'] : undefined,
        )
      }
    }
  }

  if (includeContent) {
    // ── 命名定义 / 工况与组合名唯一 ─────────────────────────────────
    const { timeFunctionByName, massSourceNames, responseSpectrumById } =
      checkNamedDefsAndCollectNames(
        timeFunctions,
        massSources,
        responseSpectra,
        loadCases,
        loadCombinations,
        add,
      )

    // ── 样式、质量源、荷载内容、工况、组合、编组与分析设置 ─────────────
    const v8MemberIds = new Set(memberById.keys())
    const v8MemberViewById = memberById as unknown as ReadonlyMap<number, DocumentMember>
    const patternByNamePreliminary = new Map<string, LoadPattern>()
    for (const pattern of patterns) {
      const name: unknown = pattern['name']
      if (typeof name === 'string' && name.length > 0 && !patternByNamePreliminary.has(name)) {
        patternByNamePreliminary.set(name, pattern as unknown as LoadPattern)
      }
    }
    checkMassSourceDefinitions(massSources, patternByNamePreliminary, add)

    const loadContextV8: ContentLoadContext = {
      memberIds: v8MemberIds,
      memberById: v8MemberViewById,
      skipNonPositiveMemberMissing: true,
      resolveThermalMaterials: (memberId) => {
        const member = memberById.get(memberId)
        return member === undefined
          ? []
          : memberMaterialInfosV8(
              member,
              materialById,
              frameSectionById,
              surfaceSectionById,
              solidSectionById,
              cableSectionById,
            )
      },
      solidVertexCountOf: (member) => {
        const rawJoints: unknown = (member as unknown as Readonly<Record<string, unknown>>)['joints']
        return Array.isArray(rawJoints) ? rawJoints.length : undefined
      },
      resolveNodalAnchor: (rawLoad) => {
        const jointId: unknown = rawLoad['joint']
        if (typeof jointId !== 'number' || !Number.isInteger(jointId) || jointId <= 0) {
          return undefined
        }
        const point = jointById.get(jointId)
        if (point === undefined) return undefined
        const axes = jointAxesById.get(jointId)
        return {
          point,
          entryLabel: `结点 ${jointId}`,
          ...(axes === undefined ? {} : { axes }),
        }
      },
      resolveDisplacementLabel: (rawLoad) => `结点 ${formatScalar(rawLoad['joint'])}`,
    }
    const {
      patternIdByName,
      patternByName,
      referencingCaseNames,
      selfWeightPatterns,
      patternLoadKinds,
    } = checkPatternsAndCollectReferences(
      patterns as unknown as readonly LoadPattern[],
      loadCases,
      loadContextV8,
      add,
      { skipLoadsMalformed: true },
    )

    const structuralMemberById = new Map<number, DocumentMember>()
    const groupByIdForStages = new Map<number, Group>()
    for (const group of groups) {
      const gid: unknown = group['id']
      if (typeof gid === 'number' && Number.isInteger(gid)) {
        groupByIdForStages.set(gid, group as unknown as Group)
      }
    }
    const memberIdsByGroup = new Map<number, number[]>()
    const linkIdsByGroup = new Map<number, number[]>()
    for (const member of members) {
      const mid: unknown = member['id']
      if (typeof mid !== 'number' || !Number.isInteger(mid) || mid <= 0) continue
      if (member['kind'] !== 'link') {
        structuralMemberById.set(mid, member as unknown as DocumentMember)
      }
      const rawGroupIds: unknown = member['groupIds']
      if (!Array.isArray(rawGroupIds)) continue
      const targetMap = member['kind'] === 'link' ? linkIdsByGroup : memberIdsByGroup
      for (const gid of rawGroupIds) {
        if (typeof gid !== 'number' || !Number.isInteger(gid)) continue
        const list = targetMap.get(gid)
        if (list === undefined) targetMap.set(gid, [mid])
        else list.push(mid)
      }
    }
    const derivedNodeKeys = new Set<string>()
    for (const point of jointById.values()) {
      derivedNodeKeys.add(nodeKey(point))
    }

    checkLoadCasesCombinationsAndGravity(
      loadCases,
      loadCombinations,
      declaredCaseTypes,
      patternIdByName,
      patternByName,
      patternLoadKinds,
      timeFunctionByName,
      massSourceNames,
      responseSpectrumById,
      v8MemberViewById,
      structuralMemberById,
      groupByIdForStages,
      memberIdsByGroup,
      linkIdsByGroup,
      selfWeightPatterns,
      referencingCaseNames,
      members,
      (member) =>
        memberMaterialInfosV8(
          member,
          materialById,
          frameSectionById,
          surfaceSectionById,
          solidSectionById,
          cableSectionById,
        ),
      add,
    )

    checkGroupsAndEntityGroupIds(
      groups as unknown as readonly Group[],
      groupIds,
      specializations,
      registries,
      derivedNodeKeys,
      members,
      [],
      add,
    )

    checkDocumentConfigAndSpecializations(
      analysisConfig,
      discretization,
      loadCases,
      specializations,
      registries,
      add,
    )
  }

  // ── rigidLinks：两端 joint 存在、落在构件上且不同 ───────────────
  //
  // "落在构件上"不是 v7 的新语义，而是派生层的实际能力边界：v7 派生为
  // 构件端点 / 顶点 / Link 端点 / 内部连接点登记分析结点（joint id 即结点 id），
  // 但不会为一个只被刚性连接引用的 joint 造结点——那样 MPC 两端都没有刚度，
  // 等于没连。v6 校验器曾用坐标版本的 `rigid-link-anchor-missing` 报这条；
  // 编辑预检切到 v7 后必须在这里保留，否则"平移子集让锚点悬空"会被放行，
  // 直到下一次派生才以 `joinNodes.get(joint) === undefined` 失败。
  const memberAnchoredJointIds = new Set<number>()
  for (const member of members) {
    const memberJoints: unknown = member['joints']
    if (Array.isArray(memberJoints)) {
      for (const entry of memberJoints) {
        if (typeof entry === 'number' && Number.isInteger(entry) && jointById.has(entry)) {
          memberAnchoredJointIds.add(entry)
        }
      }
    }
    const interiorJoints: unknown = member['interiorJoints']
    if (Array.isArray(interiorJoints)) {
      for (const entry of interiorJoints) {
        if (typeof entry === 'number' && Number.isInteger(entry) && jointById.has(entry)) {
          memberAnchoredJointIds.add(entry)
        }
      }
    }
  }
  const rigidLinkIds = new Set<number>()
  for (const [index, link] of rawRigidLinks.entries()) {
    if (!isRecord(link)) {
      add(
        'rigid-link-malformed',
        `rigidLinks[${index}] 必须是对象；已跳过该条。`,
        'error',
        `rigidLinks[${index}]`,
      )
      continue
    }
    const id: unknown = link['id']
    const label = `刚性连接 ${formatScalar(id)}`
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      add(
        'rigid-link-id-invalid',
        `rigidLinks[${index}] 的 id=${describeValue(id)} 不是正整数。`,
        'error',
        `rigidLinks[${index}]`,
      )
      continue
    }
    if (rigidLinkIds.has(id)) {
      add('rigid-link-duplicate', `刚性连接 id ${id} 重复。`, 'error', id)
      continue
    }
    rigidLinkIds.add(id)
    const master: unknown = link['master']
    const slave: unknown = link['slave']
    for (const [role, value] of [
      ['master', master],
      ['slave', slave],
    ] as const) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        add(
          'rigid-link-joint-invalid',
          `${label} 的 ${role}=${describeValue(value)} 不是正整数 joint id。`,
          'error',
          id,
        )
      } else if (!jointById.has(value)) {
        add(
          'rigid-link-joint-missing',
          `${label} 的 ${role} 引用的 joint ${value} 不存在；刚性连接会落空。`,
          'error',
          id,
        )
      } else if (!memberAnchoredJointIds.has(value)) {
        add(
          'rigid-link-anchor-missing',
          `${label} 的 ${role} 引用的 joint ${value} 不是任何构件的端点 / 内部连接点；` +
            '派生只为构件端点、体块顶点、Link 端点与内部连接点登记分析结点，' +
            '孤立的 joint 没有结点可供 MPC 约束（两端都没有刚度，等于没连）。' +
            '请把刚性连接锚到已有构件上，或补一根连到该 joint 的构件。',
          'error',
          id,
        )
      }
    }
    if (
      typeof master === 'number' &&
      typeof slave === 'number' &&
      Number.isInteger(master) &&
      Number.isInteger(slave) &&
      master === slave
    ) {
      add(
        'rigid-link-self',
        `${label} 的两端是同一个 joint ${master}：自连接（u = u）没有意义，` +
          '实现会把 slave 方程替换成恒等式、什么也约束不住。',
        'error',
        id,
      )
    }
  }

  // ── 一等轴线对象（ADR-0070 M0）────────────────────────────────
  // 轴线不参与派生 / 求解，但打开时必须校验：坏几何会让视口 / 捕捉拿到不可用
  // 的曲线，静默丢弃又会让用户以为文件里还有这条线。因此与 joints / members
  // 走同一条错误路径——任何 error 都拒绝整份文档（`ok = false`）。
  for (const issue of validateAxes(axes, doc.nextAxisId)) {
    add(issue.code, issue.message, 'error', issue.subject)
  }

  // ── 双水位线 ──────────────────────────────────────────────────
  let maxJointId = 0
  for (const id of jointById.keys()) maxJointId = Math.max(maxJointId, id)
  if (!Number.isInteger(doc.nextJointId) || doc.nextJointId < 1) {
    add(
      'next-joint-id-invalid',
      `joint 计数器 nextJointId=${formatScalar(doc.nextJointId)} 必须是 ≥1 的整数；` +
        '它与 nextId 是两个独立水位线（§7.0 D1），非法值会让后续结点编号撞号。',
      'error',
      'nextJointId',
    )
  } else if (maxJointId > 0 && doc.nextJointId <= maxJointId) {
    add(
      'next-joint-id-too-small',
      `joint 计数器 nextJointId=${formatScalar(doc.nextJointId)} 不大于现有最大 joint id ${maxJointId}；` +
        `请把它提到 ${maxJointId + 1} 以上。删除结点时不要回退这个计数器。`,
      'error',
      'nextJointId',
    )
  }

  // v8 的截面 / 材料 id 是字符串，不参与数字水位线 `nextId`（它只给构件 /
  // 编组 / 荷载样式等数字实体发号）。
  const maxEntity = maxEntityId([
    members,
    groups,
    patterns,
    timeFunctions,
    massSources,
    responseSpectra,
    rigidLinks,
  ])
  if (!Number.isInteger(doc.nextId) || doc.nextId < 1) {
    add(
      'next-id-invalid',
      `实体 id 计数器 nextId=${formatScalar(doc.nextId)} 必须是 ≥1 的整数；` +
        '非法值会让后续分配撞号。',
      'error',
      'nextId',
    )
  } else if (maxEntity > 0 && doc.nextId <= maxEntity) {
    add(
      'next-id-too-small',
      `实体 id 计数器 nextId=${formatScalar(doc.nextId)} 不大于现有最大实体 id ${maxEntity}；` +
        `请把它提到 ${maxEntity + 1} 以上。构件 / 连接 / 组 / 截面 / 材料共用这一条水位线（支座不再是独立实体）。`,
      'error',
      'nextId',
    )
  }

  return report()
}

/** Check `conventions` header against `CONVENTIONS` (`bio/v2`); `bio/v1` is rejected with `error`. */
function checkConventionsMismatch(
  value: unknown,
): { readonly severity: 'error' | 'warning'; readonly message: string } | undefined {
  if (value === CONVENTIONS) return undefined
  const isLegacyV1 = value === 'bio/v1'
  return {
    severity: isLegacyV1 ? 'error' : 'warning',
    message: isLegacyV1
      ? `文档约定版本 ${formatScalar(value)} 已废弃（ADR-0021：不再兼容 bio/v1）；` +
          `当前约定为 ${CONVENTIONS}（SAP2000 u/v/w 局部轴体系），请按 v9 重建文档。`
      : `文档约定版本为 ${formatScalar(value)}，当前为 ${CONVENTIONS}；` +
          '坐标系、局部轴与正负号定义可能不同，结果不能与当前版本混用或对比。' +
          '请先按约定升级流程迁移文档，再参与计算。',
  }
}

/** v7 构件种类清单（拼进消息；只在运行期读取，避免消息里手写漏一种）。 */
const MEMBER_KIND_LIST = MEMBER_KINDS_V7.join(' / ')


/**
 * **打开路径**的文档校验：**只接受 v10**，返回全部问题，本身不抛异常。
 *
 * v9 → v10 的迁移由 `upgradeV9ToV10` / `migrateDocumentToCurrent` 在调用
 * 本函数之前完成；本函数不做迁移。读到 v9 / v8 及更早版本直接报
 * `format-version-unsupported`（绝不按当前结构"猜着读"）。
 *
 * 为什么打开时还要跑 v6 内容规则：
 *  - v8 校验器覆盖 joints / 拓扑 / 引用完整性 / 材料 / 截面 parts；荷载、工况、
 *    组合、定义级规则等剩余**内容层**规则仍只有 v6 实现。打开一份 v8 文档时
 *    两个都要跑，否则"v8 直接读盘"会绕开一半校验。
 *  - v8 → v6 的投影（{@link toV6View}）只在**打开这个数据边界**发生一次；它是
 *    校验用的内部投影，**不投影 v8 的截面 / 材料定义**（由 v8 校验器自己校验），
 *    不是显示 / 编辑路径，也不从包公开出口导出（测试走 `test-only` 子路径）。
 *  - 合并后按 signature 去重：同一处错误两个校验器都会报，不能让 issue 数翻倍。
 *    截面 / 材料引用已由 v8 接管，v6 投影里对应的旧错误码直接丢弃，避免同一处
 *    问题在清单里出现两次（错误码不同，signature 去重接不住）。
 *
 * @param document 运行时可能是畸形对象；本函数对畸形输入"报问题并继续"，不抛 TypeError。
 */
export function validateDocumentForOpen(
  document: ProjectDocumentV8,
  registries: DocumentRegistries = { specializations: new StructSpecializationRegistry() },
  options?: DocumentValidationOptions,
): readonly DocumentIssue[] {
  if (!isRecord(document) || document.formatVersion !== FORMAT_VERSION) {
    const declaredVersion: unknown = (document as { readonly formatVersion?: unknown }).formatVersion
    return [
      {
        code: 'format-version-unsupported',
        severity: 'error',
        message:
          `文档格式版本 ${describeValue(declaredVersion)} ` +
          `不受支持：打开只接受 v${FORMAT_VERSION}。` +
          (declaredVersion === 9
            ? 'v9 文档需先经迁移入口 migrateDocumentToCurrent / upgradeV9ToV10 单向无损迁移到 v10。'
            : 'v8 及更早文件不做迁移（ADR-0021）。') +
          `请按 v${FORMAT_VERSION}（conventions=${CONVENTIONS}）重建文档后再打开。`,
        subject: 'formatVersion',
      },
    ]
  }
  return validateProjectDocumentV8Core(
    document,
    registries,
    true,
    options?.deferLoadTransferGeometry === true,
  ).issues
}
