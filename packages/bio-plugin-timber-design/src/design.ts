/**
 * 木结构设计站编排：**读结构模型 + 分析结果 + 组合 → 逐构件/逐站/逐组合验算**。
 *
 * ## 只读公开结果，不求解
 *
 * 本模块接收一个窄接口 {@link TimberAnalysisPort}（由插件在 `ctx.structAnalysis`
 * 上取 document/result/derivedModel），**不调用 `run()`**：运行验算只能由用户点
 * Ribbon 按钮触发（HTTP `/api/timber/run`），AI 工具不暴露本入口。
 *
 * ## 结果绑定
 *
 * 结果与 `AnalysisRun.inputHash` 绑定：文档/荷载/组合一变，`analysis.result()`
 * 返回 `undefined`（工作台的过期判定），本模块随即抛可操作错误。
 *
 * ## 首版范围（入口显式拒绝，不静默近似）
 *
 *  - 只做 `kind === 'frame'` 的构件；
 *  - 只做矩形实木（方木）均匀单 part 截面；组合截面、非矩形、变截面（taper）、
 *    `beta ≠ 0`、非 timber 材料、未知等级一律整根跳过并给原因；
 *  - 连接/防火/振动/蠕变/胶合木/CLT/非矩形/二阶/双向压弯等显式不适用
 *    （见 `checks.ts` 的 `systemChecks` 与 `notes`）。
 */

import {
  createSpanLoadIndex,
  frameAxes,
  isEnvelopeCaseResult,
  localBasisEndForces,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  DocumentMemberV8,
  FrameSection as DocumentFrameSection,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  deflectionCheck,
  runChecksForStation,
  skippedDeflectionCheck,
  systemChecks,
} from './checks.ts'
import type { CheckContext, TimberCheckMember, StationForces as CheckStationForces } from './checks.ts'
import { maxRelativeDeflection } from './deflection.ts'
import type { DeflectionSegment } from './deflection.ts'
import {
  TIMBER_ADJUSTMENT_SOURCE,
  TIMBER_STRENGTH_SOURCE,
  normalizeTimberGrade,
  timberAdjustmentFactors,
  timberStrength,
} from './materials.ts'
import { resolveMemberDesign } from './preferences.ts'
import { computeDesignSection, isSectionFailure, sectionSpecOfDocument } from './sections.ts'
import type { TimberSectionGeometry } from './sections.ts'
import { detectSeismicCombination } from './seismic.ts'
import {
  compressionStabilityCoefficient,
  lateralStabilityCoefficient,
  lateralStabilityTakesUnity,
  lateralSlenderness,
} from './stability.ts'
import {
  combinationLineLoads,
  envelopeAmplitudeAt,
  envelopeAmplitudeEnds,
  envelopeCornerStationForces,
  sampleStationForces,
  sectionForcesFromTuple,
  splitEnvelopeEndForceTuple,
} from './stations.ts'
import type { SamplingOutcome, SectionEndForces, DistributedLineLoad } from './stations.ts'
import { deflectionLimitDenominator } from './deflection.ts'
import type {
  CheckStatus,
  DesignFields,
  GoverningCheck,
  SkippedMember,
  TimberCheckResult,
  TimberDesignResult,
  TimberDesignSummary,
  TimberGrade,
  TimberMemberCombinationCheck,
  TimberMemberResult,
  TimberMemberSummary,
  TimberSectionSpec,
  TimberSidecar,
  TimberStrengthSource,
  TimberStationResult,
  StationCombinationResult,
} from './types.ts'

/** `analysis.result()` 的最小结构（不 import workbench 的类型，保持解耦）。 */
export interface TimberAnalysisRun {
  readonly inputHash: string
  readonly result: SolveResult
}

/** 派生模型的最小结构。 */
export interface TimberDerivedModel {
  readonly model: AnalysisModel
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
}

/** 本插件对结构编排服务的窄依赖（只读四个方法，不求解）。 */
export interface TimberAnalysisPort {
  document(): ProjectDocumentV8
  result(): TimberAnalysisRun | undefined
  /** 按需合成当前组合后的临时结果；缺省时退回 `result()`（旧宿主/测试替身）。 */
  resultWithCombinations?(): TimberAnalysisRun | undefined
  derivedModel(): TimberDerivedModel | undefined
}

/** 一次验算的可选参数。 */
export interface RunDesignOptions {
  /** 只验算这些构件（缺省 = 全部 frame 构件）。 */
  readonly memberIds?: readonly number[]
  /** 只验算这些组合（缺省 = 文档全部组合）。 */
  readonly combinationNames?: readonly string[]
}

/** 验算入口失败：可操作错误。 */
export class TimberDesignError extends Error {
  override readonly name = 'TimberDesignError'
}

/** 单构件上下文（与组合无关）。 */
interface MemberContext {
  readonly member: DocumentMemberV8
  readonly points: readonly [Point3, Point3]
  readonly name: string
  readonly role: 'column' | 'beam'
  readonly section: TimberSectionGeometry
  readonly grade: TimberGrade
  readonly gradeGroup: 'A' | 'B'
  readonly strengthBase: { ft0: number; fc0: number; fm: number; fv: number }
  readonly strengthSource: TimberStrengthSource
  readonly strengthBasis: string
  readonly adjustments: ReturnType<typeof timberAdjustmentFactors>
  readonly elasticModulus: number
  readonly designElasticModulus: number
  readonly ft0: number
  readonly fc0: number
  readonly fm: number
  readonly fv: number
  readonly resolved: ReturnType<typeof resolveMemberDesign>
  readonly l0x: number
  readonly l0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly phiX: number
  readonly phiY: number
  readonly strongAxis: 'w' | 'v'
  readonly strongDepth: number
  readonly strongWidth: number
  readonly le: number
  readonly lambdaB: number
  readonly phiL: number
  readonly lateralSupportSatisfies5_2_3: boolean
  readonly warnings: string[]
}

/** 组合的端力表：elementId → 12 元组。 */
type EndForceTable = ReadonlyMap<number, ArrayLike<number>>

/**
 * v7/v8 文档里 joint id → 坐标（唯一几何来源）。
 */
type JointCoordinates = ReadonlyMap<number, Point3>

function jointCoordinatesOf(document: ProjectDocumentV8): JointCoordinates {
  const coords = new Map<number, Point3>()
  if (!Array.isArray(document.joints)) return coords
  for (const joint of document.joints) coords.set(joint.id, joint.coords)
  return coords
}

/** 构件两端点坐标；拓扑不是恰好两个 joint 或引用悬空时返回 `undefined`。 */
function memberEndPointsOf(
  coords: JointCoordinates,
  member: DocumentMemberV8,
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(member.joints) || member.joints.length !== 2) return undefined
  const startJoint = member.joints[0]
  const endJoint = member.joints[1]
  if (startJoint === undefined || endJoint === undefined) return undefined
  const start = coords.get(startJoint)
  const end = coords.get(endJoint)
  return start === undefined || end === undefined ? undefined : [start, end]
}

/** 文档级索引：截面 / 材料按 id 只建一次（重复 id 保留第一个）。 */
interface DocumentIndex {
  readonly sectionById: ReadonlyMap<string, DocumentFrameSection>
  readonly materialById: ReadonlyMap<string, StructMaterial>
}

function indexDocument(document: ProjectDocumentV8): DocumentIndex {
  const sectionById = new Map<string, DocumentFrameSection>()
  for (const section of document.frameSections) {
    if (!sectionById.has(section.id)) sectionById.set(section.id, section)
  }
  const materialById = new Map<string, StructMaterial>()
  for (const material of document.materials) {
    if (!materialById.has(material.id)) materialById.set(material.id, material)
  }
  return { sectionById, materialById }
}

function findFrameSection(index: DocumentIndex, member: DocumentMemberV8): DocumentFrameSection | undefined {
  if (member.sectionId === undefined) return undefined
  return index.sectionById.get(member.sectionId)
}

function findMaterial(index: DocumentIndex, member: DocumentMemberV8): StructMaterial | undefined {
  const section = findFrameSection(index, member)
  if (section === undefined || section.parts.length === 0) return undefined
  const referenceId = section.composite?.referenceMaterialId ?? section.parts[0]!.materialId
  return index.materialById.get(referenceId)
}

function lengthOfPoints(points: readonly [Point3, Point3] | undefined): number | undefined {
  if (points === undefined) return undefined
  const [a, b] = points
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return Number.isFinite(length) && length > 0 ? length : undefined
}

function lengthOf(coords: JointCoordinates, member: DocumentMemberV8): number | undefined {
  return lengthOfPoints(memberEndPointsOf(coords, member))
}

function roleOf(coords: JointCoordinates, member: DocumentMemberV8): 'column' | 'beam' {
  const points = memberEndPointsOf(coords, member)
  if (points === undefined) return 'beam'
  const [a, b] = points
  const dz = Math.abs(b[2] - a[2])
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return length > 0 && dz / length >= 0.9 ? 'column' : 'beam'
}

/** 从结果里取逐单元局部端力表。 */
function endForcesOf(caseResult: CaseResult): { readonly table?: EndForceTable; readonly reason?: string } {
  const local = localBasisEndForces(caseResult)
  if (local.table === undefined) {
    return { reason: local.missing ?? '求解结果没有局部端力' }
  }
  const table = new Map<number, ArrayLike<number>>()
  const { values, offsets, elementIds } = local.table
  for (let index = 0; index < elementIds.length; index++) {
    const start = offsets[index]
    const end = offsets[index + 1]
    if (start === undefined || end === undefined) continue
    table.set(elementIds[index]!, values.subarray(start, end))
  }
  return { table }
}

type ElementGeometryOutcome =
  | { readonly ok: true; readonly axes: ReturnType<typeof frameAxes>; readonly length: number }
  | { readonly ok: false; readonly reason: string }

function elementGeometryIndex(model: AnalysisModel): (elementId: number) => ElementGeometryOutcome {
  const elementById = new Map<number, AnalysisModel['elements'][number]>()
  for (const element of model.elements) {
    if (!elementById.has(element.id)) elementById.set(element.id, element)
  }
  const nodeById = new Map<number, AnalysisModel['nodes'][number]>()
  for (const node of model.nodes) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node)
  }
  const cache = new Map<number, ElementGeometryOutcome>()
  return (elementId: number): ElementGeometryOutcome => {
    const cached = cache.get(elementId)
    if (cached !== undefined) return cached
    const computed = elementGeometryOf(elementId, elementById, nodeById)
    cache.set(elementId, computed)
    return computed
  }
}

function elementGeometryOf(
  elementId: number,
  elementById: ReadonlyMap<number, AnalysisModel['elements'][number]>,
  nodeById: ReadonlyMap<number, AnalysisModel['nodes'][number]>,
): ElementGeometryOutcome {
  const element = elementById.get(elementId)
  if (element === undefined) {
    return { ok: false, reason: `派生模型里找不到单元 ${elementId}` }
  }
  if (element.nodes.length !== 2) {
    return {
      ok: false,
      reason: `单元 ${elementId} 有 ${element.nodes.length} 个结点；木结构设计首版只支持两结点 frame3d 单元`,
    }
  }
  const [ni, nj] = element.nodes
  if (ni === undefined || nj === undefined) {
    return { ok: false, reason: `单元 ${elementId} 的结点编号不完整` }
  }
  const nodeI = nodeById.get(ni)
  const nodeJ = nodeById.get(nj)
  if (nodeI === undefined || nodeJ === undefined) {
    return { ok: false, reason: `单元 ${elementId} 引用的结点不在派生模型里` }
  }
  const length = Math.hypot(
    nodeJ.coords[0] - nodeI.coords[0],
    nodeJ.coords[1] - nodeI.coords[1],
    nodeJ.coords[2] - nodeI.coords[2],
  )
  if (!Number.isFinite(length) || length <= 0) {
    return { ok: false, reason: `单元 ${elementId} 长度非法（${String(length)}）` }
  }
  try {
    return { ok: true, axes: frameAxes(nodeI.coords, nodeJ.coords), length }
  } catch (error) {
    return {
      ok: false,
      reason: `单元 ${elementId} 无法构造局部轴：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * 材料 → 强度等级 / 设计强度 / E。
 *
 * 显式覆盖：材料 `design.ft0/fc0/fm/fv`（kPa）按字段覆盖表值；
 * 未覆盖的字段按强度等级与组别查表 4.3.1-3。
 */
function resolveTimberMaterial(
  material: StructMaterial | undefined,
  gradeGroup: 'A' | 'B',
  warnings: string[],
): {
  readonly ok: true
  readonly grade: TimberGrade
  readonly strengthBase: { ft0: number; fc0: number; fm: number; fv: number }
  readonly strengthSource: TimberStrengthSource
  readonly strengthBasis: string
  readonly elasticModulus: number
} | { readonly ok: false; readonly reason: string } {
  if (material === undefined) {
    return {
      ok: false,
      reason:
        '构件引用的截面不存在或其 parts 没有可解析的材料；v8 的材料由截面 parts 承载（构件没有 materialId）。请先给截面指定木材材料。',
    }
  }
  if (material.kind !== 'timber') {
    return {
      ok: false,
      reason:
        `材料「${material.name}」的类型是 ${JSON.stringify(material.kind)}，不是 timber；` +
        'GB 50005-2017 木结构验算只适用于木材构件。',
    }
  }
  const grade = typeof material.grade === 'string' ? normalizeTimberGrade(material.grade) : undefined
  if (grade === undefined) {
    return {
      ok: false,
      reason:
        `材料「${material.name}」没有首版支持的木材强度等级（grade）：` +
        '首版只收录 TC17 / TC15 / TC13 / TC11（可写 TC17B 这类组别后缀）。请把强度等级写进材料的 `grade` 字段。',
    }
  }
  const table = timberStrength(grade, gradeGroup)
  if (table === undefined) {
    return { ok: false, reason: `强度等级 ${grade}、${gradeGroup} 组在 GB 50005-2017 表 4.3.1-3 里查不到` }
  }
  const design = material.design
  const read = (
    key: 'ft0' | 'fc0' | 'fm' | 'fv',
  ): { readonly value: number; readonly source: 'grade' | 'material' } => {
    const raw = design?.[key]
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return { value: raw * 1000, source: 'material' }
    }
    if (raw !== undefined) {
      warnings.push(
        `材料「${material.name}」的 design.${key}=${String(raw)} 不是正的有限数（kPa），已回退到表 4.3.1-3 的 ${grade} ${gradeGroup} 组值`,
      )
    }
    return { value: table[key], source: 'grade' }
  }
  const ft0 = read('ft0')
  const fc0 = read('fc0')
  const fm = read('fm')
  const fv = read('fv')
  const source: TimberStrengthSource = {
    ft0: ft0.source,
    fc0: fc0.source,
    fm: fm.source,
    fv: fv.source,
  }
  const materialKeys = (['ft0', 'fc0', 'fm', 'fv'] as const).filter((key) => source[key] === 'material')
  const strengthBasis =
    materialKeys.length === 0
      ? `${TIMBER_STRENGTH_SOURCE}：${grade} ${gradeGroup} 组`
      : materialKeys.length === 4
        ? `材料「${material.name}」design 显式值（ft0/fc0/fm/fv，kPa→Pa）`
        : `${materialKeys.join('/')} 取材料「${material.name}」design 显式值；其余按 ${TIMBER_STRENGTH_SOURCE}：${grade} ${gradeGroup} 组`

  const rawE = typeof material.elastic?.E === 'number' ? material.elastic.E * 1000 : Number.NaN
  const elasticModulus =
    Number.isFinite(rawE) && rawE > 0
      ? rawE
      : (warnings.push(
          `材料「${material.name}」缺有效 elastic.E，按 GB 50005-2017 表 4.3.1-3 的 ${grade} ${gradeGroup} 组 E 取 ${table.E} Pa`,
        ),
        table.E)
  return {
    ok: true,
    grade,
    strengthBase: { ft0: ft0.value, fc0: fc0.value, fm: fm.value, fv: fv.value },
    strengthSource: source,
    strengthBasis,
    elasticModulus,
  }
}

/** 单构件入口检查：任何不满足范围的项都返回原因（整根跳过）。 */
function prepareMember(
  index: DocumentIndex,
  coords: JointCoordinates,
  member: DocumentMemberV8,
  state: TimberSidecar,
  warnings: string[],
): { readonly ok: true; readonly context: MemberContext } | { readonly ok: false; readonly reason: string } {
  if (member.kind !== 'frame') {
    return { ok: false, reason: `构件 ${member.id} 不是框架构件（kind=${member.kind}），木结构设计只做一维框架构件` }
  }
  const points = memberEndPointsOf(coords, member)
  if (points === undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 的 joints（${member.joints.join(', ')}）不是两个有效结点；框架构件必须恰好引用两个存在的 joint`,
    }
  }
  if (member.beta !== undefined && Math.abs(member.beta) > 1e-12) {
    return {
      ok: false,
      reason:
        `构件 ${member.id} 的截面转角 beta=${member.beta} rad ≠ 0：首版无法仅从分析结果确定矩形截面的主轴投影关系，` +
        '无法给出可信的 Mx/My。请把 beta 改回 0，或等后续版本支持斜主轴投影。',
    }
  }
  if (member.taper !== undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 是变截面（taper）：首版不验算变截面构件的强度/稳定（截面属性沿杆长变化）。`,
    }
  }
  const length = lengthOfPoints(points)
  if (length === undefined) {
    return { ok: false, reason: `构件 ${member.id} 的几何长度非法（两端重合或坐标非有限）` }
  }
  const resolved = resolveMemberDesign(member.id, state.preferences, state.groups, state.memberOverrides)
  const documentSection = findFrameSection(index, member)
  const override = resolved.designSection
  let spec: TimberSectionSpec
  if (documentSection !== undefined) {
    // 建模截面本身必须受支持：即使给了设计截面覆盖，也不把组合/非矩形截面
    // 悄悄当成矩形实木（分析刚度仍来自原截面，验算口径会与模型脱节）。
    const documentSpec = sectionSpecOfDocument(documentSection)
    if (isSectionFailure(documentSpec)) {
      return { ok: false, reason: `构件 ${member.id}：${documentSpec.reason}` }
    }
    spec = override ?? documentSpec
  } else if (override !== null) {
    spec = override
  } else {
    return {
      ok: false,
      reason:
        '构件没有引用框架截面（sectionId 缺失或指向不存在的截面），覆盖项也没有指定设计截面；' +
        '请先指定矩形实木截面，或在木结构设计组的「设计截面」覆盖项里给出 {shape:"rect",params:{b,h}}。',
    }
  }
  const section = computeDesignSection(spec)
  if (!section.ok) {
    return { ok: false, reason: `构件 ${member.id}：${section.reason}` }
  }
  const material = findMaterial(index, member)
  const resolvedMaterial = resolveTimberMaterial(material, resolved.gradeGroup, warnings)
  if (!resolvedMaterial.ok) {
    return { ok: false, reason: `构件 ${member.id}：${resolvedMaterial.reason}` }
  }
  const adjustments = timberAdjustmentFactors({
    shortSideM: section.shortSide,
    applySizeAdjustment: state.preferences.applySizeAdjustment,
    serviceCondition: state.preferences.serviceCondition,
    workingLife: state.preferences.workingLife,
    moisture: state.preferences.moisture,
  })
  const ft0 = resolvedMaterial.strengthBase.ft0 * adjustments.strengthFactor
  const fc0 = resolvedMaterial.strengthBase.fc0 * adjustments.strengthFactor
  const fm = resolvedMaterial.strengthBase.fm * adjustments.strengthFactor
  const fv = resolvedMaterial.strengthBase.fv * adjustments.strengthFactor
  if (![ft0, fc0, fm, fv].every((value) => Number.isFinite(value) && value > 0)) {
    return { ok: false, reason: `构件 ${member.id}：调整后的设计强度不是有限正数` }
  }
  const designElasticModulus = resolvedMaterial.elasticModulus * adjustments.modulusFactor
  if (!Number.isFinite(designElasticModulus) || designElasticModulus <= 0) {
    return { ok: false, reason: `构件 ${member.id}：调整后的弹性模量不是有限正数` }
  }
  const l0x = resolved.Kx * (resolved.Lx > 0 ? resolved.Lx : length)
  const l0y = resolved.Ky * (resolved.Ly > 0 ? resolved.Ly : length)
  if (!Number.isFinite(l0x) || l0x <= 0 || !Number.isFinite(l0y) || l0y <= 0) {
    return { ok: false, reason: `构件 ${member.id} 的计算长度非法（l0x=${l0x}，l0y=${l0y}）` }
  }
  const lambdaX = l0x / section.ix
  const lambdaY = l0y / section.iy
  if (!Number.isFinite(lambdaX) || !Number.isFinite(lambdaY)) {
    return { ok: false, reason: `构件 ${member.id} 的长细比不是有限数` }
  }
  const phiX = compressionStabilityCoefficient(lambdaX, resolvedMaterial.grade)
  const phiY = compressionStabilityCoefficient(lambdaY, resolvedMaterial.grade)
  const strongAxis = section.Ix >= section.Iy ? ('w' as const) : ('v' as const)
  const strongDepth = strongAxis === 'w' ? section.h : section.b
  const strongWidth = strongAxis === 'w' ? section.b : section.h
  const lateralSupportSatisfies5_2_3 = lateralStabilityTakesUnity(
    strongDepth / strongWidth,
    resolved.lateralBracing,
  )
  const le = resolved.leFactor * length
  const lambdaB = lateralSlenderness(le, strongDepth, strongWidth)
  const phiL = lateralSupportSatisfies5_2_3
    ? 1
    : lateralStabilityCoefficient(lambdaB)
  if (![phiX, phiY, phiL].every((value) => Number.isFinite(value) && value > 0)) {
    return { ok: false, reason: `构件 ${member.id} 的稳定系数不是有限正数` }
  }
  const role = roleOf(coords, member)
  return {
    ok: true,
    context: {
      member,
      points,
      name: member.name ?? `构件 ${member.id}`,
      role,
      section,
      grade: resolvedMaterial.grade,
      gradeGroup: resolved.gradeGroup,
      strengthBase: resolvedMaterial.strengthBase,
      strengthSource: resolvedMaterial.strengthSource,
      strengthBasis: resolvedMaterial.strengthBasis,
      adjustments,
      elasticModulus: resolvedMaterial.elasticModulus,
      designElasticModulus,
      ft0,
      fc0,
      fm,
      fv,
      resolved,
      l0x,
      l0y,
      lambdaX,
      lambdaY,
      phiX,
      phiY,
      strongAxis,
      strongDepth,
      strongWidth,
      le,
      lambdaB,
      phiL,
      lateralSupportSatisfies5_2_3,
      warnings,
    },
  }
}

/** 构造站级 CheckMember。 */
function checkMemberAt(context: MemberContext): TimberCheckMember {
  return {
    memberId: context.member.id,
    name: context.name,
    grade: context.grade,
    gradeGroup: context.gradeGroup,
    sectionLabel: context.section.label,
    b: context.section.b,
    h: context.section.h,
    A: context.section.A,
    Wx: context.section.Wx,
    Wy: context.section.Wy,
    Ix: context.section.Ix,
    Iy: context.section.Iy,
    ix: context.section.ix,
    iy: context.section.iy,
    length: lengthOfPoints(context.points) ?? 0,
    l0x: context.l0x,
    l0y: context.l0y,
    lambdaX: context.lambdaX,
    lambdaY: context.lambdaY,
    phiX: context.phiX,
    phiY: context.phiY,
    strongAxis: context.strongAxis,
    strongDepth: context.strongDepth,
    strongWidth: context.strongWidth,
    le: context.le,
    lambdaB: context.lambdaB,
    phiL: context.phiL,
    lateralBracing: context.resolved.lateralBracing,
    lateralSupportSatisfies5_2_3: context.lateralSupportSatisfies5_2_3,
    elasticModulus: context.elasticModulus,
    designElasticModulus: context.designElasticModulus,
    ft0: context.ft0,
    fc0: context.fc0,
    fm: context.fm,
    fv: context.fv,
    memberCategory: context.resolved.memberCategory,
    deflectionCategory: context.resolved.deflectionCategory,
    initialEccentricityRatio: context.resolved.initialEccentricityRatio,
    dcLimit: context.resolved.dcLimit,
  }
}

interface StationForceRecord extends CheckStationForces {
  readonly T: number
}

interface StationRecord {
  readonly station: number
  readonly ratio: number
  readonly byCombination: Map<string, StationForceRecord>
}

/** ADR-0075：含反应谱包络组合里的来源分支。 */
type EnvelopeBranchName = 'min' | 'max'

/** 一次组合验算的来源：普通组合一条；包络组合 min/max 两条。 */
interface CombinationEvaluation {
  readonly combination: string
  readonly branch?: EnvelopeBranchName
  readonly key: string
  readonly table?: EndForceTable
  readonly reason?: string
}

interface CombinationSource {
  readonly kind: 'static' | 'envelope'
  readonly evaluations: readonly CombinationEvaluation[]
}

interface TimberElementSample {
  readonly elementId: number
  readonly sample: Extract<SamplingOutcome, { ok: true }>
  readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
  readonly length: number
  readonly load: DistributedLineLoad
}

/** 一个组合的一支采样结果（全部算完才提交）。 */
interface TimberBranchSampling {
  readonly evaluation: CombinationEvaluation
  readonly elementSamples: TimberElementSample[]
}

/** 一个站、一支的现有验算结果。 */
interface TimberBranchOutcome {
  readonly branch: EnvelopeBranchName | undefined
  readonly forces: StationForceRecord
  readonly checks: readonly TimberCheckResult[]
  readonly gammaRE: number
  readonly dc: number | null
  readonly governingCheckId: string | null
}

function branchSuffix(branch: EnvelopeBranchName | undefined): string {
  return branch === undefined ? '' : `（${branch} 支）`
}

/** 结果「更不利」的确定性排序：失败 > 跳过 > 通过；同档取较大 D/C。 */
function checkSeverity(status: CheckStatus): number {
  return status === 'fail' ? 2 : status === 'skipped' ? 1 : 0
}

function chooseWorseCheck(
  candidates: readonly { readonly branch: EnvelopeBranchName; readonly check: TimberCheckResult }[],
): { readonly branch: EnvelopeBranchName; readonly check: TimberCheckResult } {
  let best = candidates[0]!
  for (const candidate of candidates.slice(1)) {
    const rank = checkSeverity(candidate.check.status) - checkSeverity(best.check.status)
    if (rank > 0) {
      best = candidate
      continue
    }
    if (rank < 0) continue
    if (
      candidate.check.dc !== null &&
      (best.check.dc === null || candidate.check.dc > best.check.dc)
    ) {
      best = candidate
    }
  }
  return best
}

interface EnvelopeCheckCandidate {
  readonly branch: EnvelopeBranchName
  readonly check: TimberCheckResult
  readonly forces?: StationForceRecord
}

function withEnvelopeBranch(
  check: TimberCheckResult,
  name: string,
  branch: EnvelopeBranchName,
  candidates: readonly EnvelopeCheckCandidate[],
): TimberCheckResult {
  return {
    ...check,
    envelopeBranch: branch,
    inputs: {
      ...check.inputs,
      envelope: {
        combination: name,
        governingBranch: branch,
        branches: candidates.map((candidate) => ({
          branch: candidate.branch,
          status: candidate.check.status,
          dc: candidate.check.dc,
          ...(candidate.forces === undefined
            ? {}
            : {
                forces: {
                  N: candidate.forces.N,
                  Mx: candidate.forces.Mx,
                  My: candidate.forces.My,
                  Vy: candidate.forces.Vy,
                  Vz: candidate.forces.Vz,
                },
              }),
        })),
      },
    },
  }
}

/** 逐判据合并 min/max 两支：同一判据取更不利者，并写入分支溯源。 */
function mergeEnvelopeCheckLists(
  name: string,
  branches: readonly {
    readonly branch: EnvelopeBranchName
    readonly checks: readonly TimberCheckResult[]
    readonly forces?: StationForceRecord
  }[],
): readonly TimberCheckResult[] {
  const order: string[] = []
  const groups = new Map<string, EnvelopeCheckCandidate[]>()
  for (const branch of branches) {
    for (const check of branch.checks) {
      let group = groups.get(check.id)
      if (group === undefined) {
        group = []
        groups.set(check.id, group)
        order.push(check.id)
      }
      group.push({
        branch: branch.branch,
        check,
        ...(branch.forces === undefined ? {} : { forces: branch.forces }),
      })
    }
  }
  return order.map((id) => {
    const group = groups.get(id)!
    const chosen = chooseWorseCheck(group)
    return withEnvelopeBranch(chosen.check, name, chosen.branch, group)
  })
}

/** 包络组合逐判据合并：同一判据在 min/max 两支各算一次，取更不利的一支。 */
function mergeEnvelopeChecks(
  name: string,
  outcomes: readonly TimberBranchOutcome[],
): {
  readonly checks: readonly TimberCheckResult[]
  readonly governing: TimberBranchOutcome & { readonly branch: EnvelopeBranchName }
} {
  const envelopeOutcomes = outcomes.filter(
    (outcome): outcome is TimberBranchOutcome & { readonly branch: EnvelopeBranchName } =>
      outcome.branch !== undefined,
  )
  if (envelopeOutcomes.length === 0) {
    throw new Error(`组合「${name}」没有 min/max 分支：无法按包络合并。`)
  }
  // 控制支按「失败 > 跳过 > 通过」的整体严重度选择；同档取较大 D/C。
  // 不能只看 D/C：一支跳过（D/C 为 null）而另一支通过时，跳过支才是主导支。
  const outcomeSeverity = (outcome: TimberBranchOutcome): number => {
    // 分支整体结论：有 fail → fail；有实质 pass/fail 时按 pass 计
    // （非适用性 skipped 不能把该分支整体降成 skipped）；只有 skipped 且
    // 没有任何实质结论时才是 skipped。这样「一支只能 skipped、另一支通过」
    // 时 skipped 支优先，而两支都有实质结论时仍按 D/C 比较。
    let hasSubstantive = false
    let hasSkipped = false
    for (const check of outcome.checks) {
      if (check.status === 'fail') return 2
      if (check.status === 'pass') hasSubstantive = true
      else if (check.status === 'skipped') hasSkipped = true
    }
    return !hasSubstantive && hasSkipped ? 1 : 0
  }
  let governing = envelopeOutcomes[0]!
  for (const candidate of envelopeOutcomes.slice(1)) {
    const rank = outcomeSeverity(candidate) - outcomeSeverity(governing)
    if (rank > 0) {
      governing = candidate
      continue
    }
    if (rank < 0) continue
    if ((candidate.dc ?? Number.NEGATIVE_INFINITY) > (governing.dc ?? Number.NEGATIVE_INFINITY)) {
      governing = candidate
    }
  }
  const checks = mergeEnvelopeCheckLists(
    name,
    envelopeOutcomes.map((outcome) => ({
      branch: outcome.branch,
      checks: outcome.checks,
      forces: outcome.forces,
    })),
  )
  return { checks, governing }
}

/** 汇总（含构件级判据）。 */
function summarize(
  members: readonly TimberMemberResult[],
  combinationCount: number,
): TimberDesignSummary {
  let checkCount = 0
  let passCount = 0
  let failCount = 0
  let skipCount = 0
  let stationCount = 0
  let maxDc: number | null = null
  let maxDcMemberId: number | null = null
  let maxDcCombination: string | null = null
  const count = (check: TimberCheckResult, combination: string, memberId: number): void => {
    checkCount++
    if (check.status === 'pass') passCount++
    else if (check.status === 'fail') failCount++
    else skipCount++
    if (check.dc !== null && (maxDc === null || check.dc > maxDc)) {
      maxDc = check.dc
      maxDcMemberId = memberId
      maxDcCombination = combination
    }
  }
  for (const member of members) {
    for (const station of member.stations) {
      stationCount++
      for (const combination of station.combinations) {
        for (const check of combination.checks) count(check, combination.combination, member.memberId)
      }
    }
    for (const memberCheck of member.memberChecks) {
      for (const check of memberCheck.checks) count(check, memberCheck.combination, member.memberId)
    }
  }
  return {
    memberCount: members.length,
    checkedMemberCount: members.filter((member) => member.governing !== null).length,
    stationCount,
    combinationCount,
    checkCount,
    passCount,
    failCount,
    skipCount,
    maxDc,
    maxDcMemberId,
    maxDcCombination,
  }
}

/** 把一个站/组合（或构件级）的 checks 折成 D/C 与控制判据。 */
function foldChecks(checks: readonly TimberCheckResult[]): {
  readonly dc: number | null
  readonly governingCheckId: string | null
} {
  let dc: number | null = null
  let governingCheckId: string | null = null
  for (const check of checks) {
    if (check.dc === null || !Number.isFinite(check.dc)) continue
    if (dc === null || check.dc > dc) {
      dc = check.dc
      governingCheckId = check.id
    }
  }
  return { dc, governingCheckId }
}

/** 从一组判据里取实际采用的 γRE（首个有限值；没有则 1）。 */
function gammaOf(checks: readonly TimberCheckResult[]): number {
  let best: number | null = null
  let bestDc = -1
  for (const check of checks) {
    const raw = check.inputs['gammaRE']
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    const dc = check.dc ?? -1
    if (dc > bestDc) {
      best = raw
      bestDc = dc
    }
  }
  return best ?? 1
}

/** 端点内力 → 检查用段输入（挠度用）。 */
function deflectionSegmentsOf(
  samples: readonly {
    readonly length: number
    readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
    readonly load: DistributedLineLoad
  }[],
): readonly DeflectionSegment[] {
  return samples.map((sample) => ({
    length: sample.length,
    end: sample.end,
    load: sample.load,
  }))
}

/**
 * 跑一次设计验算。
 *
 * @throws {@link TimberDesignError} 未打开文档 / 没有有效求解结果 / 没有组合 /
 *         派生模型缺失 / 没有任何可验算构件（每种都给可操作原因）。
 */
export function runTimberDesign(
  analysis: TimberAnalysisPort,
  state: TimberSidecar,
  options: RunDesignOptions = {},
): TimberDesignResult {
  let document: ProjectDocumentV8
  try {
    document = analysis.document()
  } catch (error) {
    throw new TimberDesignError(
      '木结构验算需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
    )
  }
  const run = analysis.resultWithCombinations?.() ?? analysis.result()
  if (run === undefined) {
    throw new TimberDesignError(
      '没有可用的求解结果（或结果已过期）：木结构验算读的是**分析结果的内力**，' +
        '请先在「分析」页运行求解；模型修改后结果会失效，必须重新求解。' +
        '本插件不会替你求解，也不会用旧结果凑合。',
    )
  }
  const derived = analysis.derivedModel()
  if (derived === undefined) {
    throw new TimberDesignError(
      '当前文档派不出可分析模型（可能被标记为只能编辑、或存在 error 级校验问题）；' +
        '木结构验算需要派生后的 frame3d 单元与端力。请先修复文档并重新求解。',
    )
  }
  if (derived.model.dofs !== 6) {
    throw new TimberDesignError(
      `派生模型的每结点自由度是 ${derived.model.dofs}，木结构构件验算需要 6 自由度三维刚架。`,
    )
  }
  const allCombinations = document.loadCombinations.map((combination) => combination.name)
  const requested =
    options.combinationNames === undefined
      ? allCombinations
      : allCombinations.filter((name) => options.combinationNames?.includes(name))
  if (requested.length === 0) {
    throw new TimberDesignError(
      '文档没有荷载组合（或请求的组合都不在文档里）：木结构设计按组合包络出 D/C，' +
        '请先在「定义 → 荷载组合」里定义组合，或生成规范组合。',
    )
  }
  const warnings: string[] = []
  const seismicMap: Map<string, { readonly hasSeismic: boolean; readonly basis: readonly string[] }> = new Map()
  for (const name of requested) {
    const detected = detectSeismicCombination(document, name)
    seismicMap.set(name, detected)
    if (detected.hasSeismic) warnings.push(`组合 ${name} 含地震作用：${detected.basis.join('；')}`)
  }
  const frameMembers = document.members
    .filter((member) => member.kind === 'frame')
    .filter((member) => options.memberIds === undefined || options.memberIds.includes(member.id))
    .sort((a, b) => a.id - b.id)
  if (frameMembers.length === 0) {
    throw new TimberDesignError(
      '文档里没有可验算的框架构件（kind=frame）：木结构设计只做一维框架构件；' +
        '面/体块构件请用对应规范或后续版本。',
    )
  }
  const documentIndex = indexDocument(document)
  const jointCoords = jointCoordinatesOf(document)
  // ADR-0075/0076：含反应谱的 linear-add 组合是逐分量 S±R 包络；这里保留
  // min/max 两支端力表，后续拆 S/R，只对 S 做跨内平衡采样，再叠加 R 形成
  // N 的两个控制角点。任一支缺表都整条组合不可用（不拿另一支顶替）。
  const combinationSources = new Map<string, CombinationSource>()
  for (const combinationName of requested) {
    const caseResult = run.result.combinations[combinationName]
    if (caseResult === undefined) {
      combinationSources.set(combinationName, {
        kind: 'static',
        evaluations: [
          {
            combination: combinationName,
            key: combinationName,
            reason: `组合 ${combinationName} 没有求解结果（可能被跳过）`,
          },
        ],
      })
      continue
    }
    if (isEnvelopeCaseResult(caseResult)) {
      const evaluations: CombinationEvaluation[] = []
      for (const branch of ['min', 'max'] as const) {
        const forcesResult = endForcesOf(caseResult[branch])
        evaluations.push({
          combination: combinationName,
          branch,
          key: `${combinationName}\u0000${branch}`,
          ...(forcesResult.table === undefined
            ? {
                reason:
                  `含反应谱包络组合的 ${branch} 支缺少局部端力：` +
                  `${forcesResult.reason ?? '没有局部端力'}（不按 0 补）`,
              }
            : { table: forcesResult.table }),
        })
      }
      combinationSources.set(combinationName, { kind: 'envelope', evaluations })
      continue
    }
    const forcesResult = endForcesOf(caseResult)
    combinationSources.set(combinationName, {
      kind: 'static',
      evaluations: [
        forcesResult.table === undefined
          ? {
              combination: combinationName,
              key: combinationName,
              reason: `组合 ${combinationName}：${forcesResult.reason ?? '没有局部端力'}`,
            }
          : { combination: combinationName, key: combinationName, table: forcesResult.table },
      ],
    })
  }
  const envelopeCombinationNames = requested.filter(
    (name) => combinationSources.get(name)?.kind === 'envelope',
  )
  const geometryOf = elementGeometryIndex(derived.model)
  const spanLoadIndex = createSpanLoadIndex(document, derived.model)
  const characteristicNames = new Set(
    document.loadCombinations
      .filter((combination) => combination.category === 'characteristic')
      .map((combination) => combination.name),
  )
  const skippedMembers: SkippedMember[] = []
  const members: TimberMemberResult[] = []
  for (const member of frameMembers) {
    const memberWarnings: string[] = []
    const prepared = prepareMember(documentIndex, jointCoords, member, state, memberWarnings)
    if (!prepared.ok) {
      skippedMembers.push({ memberId: member.id, name: member.name ?? `构件 ${member.id}`, reason: prepared.reason })
      continue
    }
    const context = prepared.context
    const elementIds = derived.memberToElements.get(member.id)
    if (elementIds === undefined || elementIds.length === 0) {
      skippedMembers.push({
        memberId: member.id,
        name: context.name,
        reason: `构件 ${member.id} 没有派生出 frame3d 单元（可能被其它派生规则排除），无法取端力。`,
      })
      continue
    }
    const memberLength = lengthOfPoints(context.points) ?? 0
    const stationRecords = new Map<string, StationRecord>()
    const comboFailures: string[] = []
    const memberCheckRecords = new Map<string, TimberMemberCombinationCheck>()
    for (const combinationName of requested) {
      const source = combinationSources.get(combinationName)
      if (source === undefined) continue
      // 先把该组合**所有支**都采样完；任一支失败就整条组合跳过，不拿成功支顶替。
      const branchSamples: TimberBranchSampling[] = []
      let failure: string | undefined
      if (source.kind === 'envelope') {
        // ADR-0076 §1：min/max 是逐分量 S±R，不是静力平衡状态；只在 S 上采样，
        // 再把非负幅值 R 叠加成 N 的两个控制角点。
        const minEvaluation = source.evaluations.find((evaluation) => evaluation.branch === 'min')
        const maxEvaluation = source.evaluations.find((evaluation) => evaluation.branch === 'max')
        const missing =
          minEvaluation === undefined
            ? { suffix: '（min 支）', reason: '缺少 min 支端力表' }
            : maxEvaluation === undefined
              ? { suffix: '（max 支）', reason: '缺少 max 支端力表' }
              : minEvaluation.table === undefined
                ? { suffix: '（min 支）', reason: minEvaluation.reason ?? '缺少局部端力' }
                : maxEvaluation.table === undefined
                  ? { suffix: '（max 支）', reason: maxEvaluation.reason ?? '缺少局部端力' }
                  : undefined
        if (
          missing !== undefined ||
          minEvaluation?.table === undefined ||
          maxEvaluation?.table === undefined
        ) {
          failure = `组合 ${combinationName}${missing?.suffix ?? ''}：${missing?.reason ?? '包络分支缺少局部端力'}`
        } else {
          const meanTable = minEvaluation.table
          const maxTable = maxEvaluation.table
          const meanElementSamples: TimberElementSample[] = []
          const amplitudeEndsByElement: ReturnType<typeof envelopeAmplitudeEnds>[] = []
          let branchFailure: string | undefined
          for (const elementId of elementIds) {
            const minTuple = meanTable.get(elementId)
            const maxTuple = maxTable.get(elementId)
            if (minTuple === undefined || maxTuple === undefined) {
              branchFailure =
                `单元 ${elementId} 在包络 ${minTuple === undefined ? 'min' : 'max'} 支没有局部端力` +
                '（可能是壳/桁架单元或结果缺段）'
              break
            }
            const split = splitEnvelopeEndForceTuple(minTuple, maxTuple)
            if (!split.ok) {
              branchFailure = `单元 ${elementId}：${split.reason}`
              break
            }
            let end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
            try {
              end = {
                i: sectionForcesFromTuple(split.split.mean, 'i'),
                j: sectionForcesFromTuple(split.split.mean, 'j'),
              }
            } catch (error) {
              branchFailure = `单元 ${elementId} 端力元组非法：${error instanceof Error ? error.message : String(error)}`
              break
            }
            const geometry = geometryOf(elementId)
            if (!geometry.ok) {
              branchFailure = geometry.reason
              break
            }
            const loads = combinationLineLoads(document, derived.model, elementId, combinationName, spanLoadIndex)
            if (loads.failure !== undefined) {
              branchFailure = loads.failure
              break
            }
            const sample = sampleStationForces({
              length: geometry.length,
              endForces: end,
              load: loads.load,
              warnings: loads.warnings,
            })
            if (!sample.ok) {
              branchFailure = `单元 ${elementId}：${sample.reason}`
              break
            }
            meanElementSamples.push({ elementId, sample, end, length: geometry.length, load: sample.inferredLoad })
            amplitudeEndsByElement.push(envelopeAmplitudeEnds(split.split.radius))
          }
          if (branchFailure !== undefined) {
            failure = `组合 ${combinationName}：${branchFailure}`
          } else if (meanElementSamples.length === 0) {
            failure = `组合 ${combinationName}：构件没有可用单元`
          } else {
            for (const evaluation of [minEvaluation, maxEvaluation]) {
              const elementSamples = meanElementSamples.map((entry, index) => {
                const amplitudeEnds = amplitudeEndsByElement[index]
                if (amplitudeEnds === undefined) {
                  throw new Error('内部错误：包络幅值端点与单元采样没有一一对应')
                }
                return {
                  ...entry,
                  sample: {
                    ...entry.sample,
                    stations: entry.sample.stations.map((stationForces) =>
                      envelopeCornerStationForces({
                        mean: stationForces,
                        amplitude: envelopeAmplitudeAt(amplitudeEnds, stationForces.ratio),
                        branch: evaluation.branch!,
                      }),
                    ),
                  },
                }
              })
              branchSamples.push({ evaluation, elementSamples })
            }
          }
        }
      } else {
        for (const evaluation of source.evaluations) {
          const suffix = branchSuffix(evaluation.branch)
          if (evaluation.table === undefined) {
            failure = `组合 ${combinationName}${suffix}：${evaluation.reason ?? '没有局部端力'}`
            break
          }
          const elementSamples: TimberElementSample[] = []
          let branchFailure: string | undefined
          for (const elementId of elementIds) {
            const tuple = evaluation.table.get(elementId)
            if (tuple === undefined) {
              branchFailure = `单元 ${elementId} 没有局部端力（可能是壳/桁架单元或结果缺段）`
              break
            }
            let end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
            try {
              end = { i: sectionForcesFromTuple(tuple, 'i'), j: sectionForcesFromTuple(tuple, 'j') }
            } catch (error) {
              branchFailure = `单元 ${elementId} 端力元组非法：${error instanceof Error ? error.message : String(error)}`
              break
            }
            const geometry = geometryOf(elementId)
            if (!geometry.ok) {
              branchFailure = geometry.reason
              break
            }
            const loads = combinationLineLoads(document, derived.model, elementId, combinationName, spanLoadIndex)
            if (loads.failure !== undefined) {
              branchFailure = loads.failure
              break
            }
            const sample = sampleStationForces({
              length: geometry.length,
              endForces: end,
              load: loads.load,
              warnings: loads.warnings,
            })
            if (!sample.ok) {
              branchFailure = `单元 ${elementId}：${sample.reason}`
              break
            }
            elementSamples.push({ elementId, sample, end, length: geometry.length, load: sample.inferredLoad })
          }
          if (branchFailure !== undefined) {
            failure = `组合 ${combinationName}${suffix}：${branchFailure}`
            break
          }
          branchSamples.push({ evaluation, elementSamples })
        }
      }
      if (failure !== undefined) {
        comboFailures.push(failure)
        continue
      }
      for (const branch of branchSamples) {
        let offset = 0
        for (const entry of branch.elementSamples) {
          for (const stationForces of entry.sample.stations) {
            const absolute = offset + stationForces.station
            const ratio = absolute / (memberLength || absolute)
            const key = absolute.toFixed(6)
            let record = stationRecords.get(key)
            if (record === undefined) {
              record = { station: absolute, ratio, byCombination: new Map() }
              stationRecords.set(key, record)
            }
            record.byCombination.set(branch.evaluation.key, {
              station: absolute,
              ratio,
              N: stationForces.N,
              Mx: stationForces.Mx,
              My: stationForces.My,
              Vy: stationForces.Vy,
              Vz: stationForces.Vz,
              T: stationForces.T,
            })
          }
          offset += entry.length
        }
      }
      // 服务性验算：仅标准组合；构件级。柱类构件（近竖向）不按受弯构件 5.2.9 检查。
      // 包络组合的挠度需按各振型/弯矩幅值积分，而 R 的跨内分布未知；按 ADR-0076
      // §1.3 显式跳过，不拿非平衡 min/max 分支或 S±R 角点做曲率积分。
      if (characteristicNames.has(combinationName)) {
        const branchChecks: {
          readonly branch: EnvelopeBranchName | undefined
          readonly check: TimberCheckResult
        }[] = []
        for (const branch of branchSamples) {
          const suffix = branchSuffix(branch.evaluation.branch)
          let deflectionCheckResult: TimberCheckResult
          if (source.kind === 'envelope') {
            branchChecks.push({
              branch: branch.evaluation.branch,
              check: skippedDeflectionCheck(
                checkMemberAt(context),
                combinationName,
                '含反应谱包络组合的挠度需要按各振型/弯矩幅值做曲率积分，而包络结果只提供端力幅值、' +
                  '无法恢复 R 的跨内分布；按 ADR-0076 §1.3 显式跳过，不拿非平衡 min/max 分支或 ' +
                  'S±R 角点积分（那会低估或扭曲挠度）。请在标准组合/逐工况下验算挠度。',
              ),
            })
            continue
          }
          if (context.role === 'column') {
            deflectionCheckResult = skippedDeflectionCheck(
              checkMemberAt(context),
              combinationName,
              '柱类构件（轴线接近竖向）不按受弯构件 5.2.9 验算挠度；' +
                `其侧移/层间位移属体系级，首版不验算${suffix}。`,
            )
          } else {
            const deflection = maxRelativeDeflection({
              segments: deflectionSegmentsOf(branch.elementSamples),
              E: context.designElasticModulus,
              Ix: context.section.Ix,
              Iy: context.section.Iy,
            })
            if (!deflection.ok) {
              deflectionCheckResult = skippedDeflectionCheck(
                checkMemberAt(context),
                combinationName,
                `挠度曲率积分失败${suffix}：${deflection.reason}`,
              )
            } else {
              const denominator = deflectionLimitDenominator(context.resolved.deflectionCategory, memberLength)
              const limit = memberLength / denominator
              deflectionCheckResult = deflectionCheck({
                member: checkMemberAt(context),
                combination: combinationName,
                maxTotal: deflection.maxTotal,
                maxStrong: deflection.maxStrong,
                maxWeak: deflection.maxWeak,
                maxAt: deflection.maxAt,
                denominator,
                limit,
                seismic: seismicMap.get(combinationName)?.hasSeismic ?? false,
              })
            }
          }
          branchChecks.push({ branch: branch.evaluation.branch, check: deflectionCheckResult })
        }
        if (source.kind === 'envelope') {
          const envelopeBranches = branchChecks.filter(
            (entry): entry is { readonly branch: EnvelopeBranchName; readonly check: TimberCheckResult } =>
              entry.branch !== undefined,
          )
          const envelopeChecks = mergeEnvelopeCheckLists(
            combinationName,
            envelopeBranches.map((entry) => ({ branch: entry.branch, checks: [entry.check] })),
          )
          const chosen = chooseWorseCheck(envelopeBranches)
          const folded = foldChecks(envelopeChecks)
          memberCheckRecords.set(combinationName, {
            combination: combinationName,
            combinationKind: 'envelope',
            envelopeBranch: chosen.branch,
            seismic: seismicMap.get(combinationName)?.hasSeismic ?? false,
            gammaRE: 1,
            checks: envelopeChecks,
            dc: folded.dc,
            governingCheckId: folded.governingCheckId,
          })
        } else {
          const deflectionCheckResult = branchChecks[0]!.check
          const folded = foldChecks([deflectionCheckResult])
          memberCheckRecords.set(combinationName, {
            combination: combinationName,
            combinationKind: 'static',
            seismic: seismicMap.get(combinationName)?.hasSeismic ?? false,
            gammaRE: 1,
            checks: [deflectionCheckResult],
            dc: folded.dc,
            governingCheckId: folded.governingCheckId,
          })
        }
      }
    }
    if (stationRecords.size === 0) {
      skippedMembers.push({
        memberId: member.id,
        name: context.name,
        reason:
          '没有任何组合能给出可用的沿杆长内力：' +
          (comboFailures.length === 0 ? '未知原因' : comboFailures.slice(0, 3).join('；')),
      })
      continue
    }
    const stationResults: TimberStationResult[] = []
    let governing: GoverningCheck | null = null
    for (const record of [...stationRecords.values()].sort((a, b) => a.station - b.station)) {
      const combinationResults: StationCombinationResult[] = []
      for (const combinationName of requested) {
        const source = combinationSources.get(combinationName)
        if (source === undefined) continue
        const seismic = seismicMap.get(combinationName)?.hasSeismic ?? false
        const outcomes: TimberBranchOutcome[] = []
        let missing = false
        for (const evaluation of source.evaluations) {
          const forces = record.byCombination.get(evaluation.key)
          if (forces === undefined) {
            missing = true
            break
          }
          const checkContext: CheckContext = {
            member: checkMemberAt(context),
            forces: {
              station: forces.station,
              ratio: forces.ratio,
              N: forces.N,
              Mx: forces.Mx,
              My: forces.My,
              Vy: forces.Vy,
              Vz: forces.Vz,
            },
            combination: combinationName,
            seismic,
            considerSeismic: state.preferences.considerSeismic,
          }
          const checks = runChecksForStation(checkContext)
          const folded = foldChecks(checks)
          outcomes.push({
            branch: evaluation.branch,
            forces,
            checks,
            gammaRE: gammaOf(checks),
            dc: folded.dc,
            governingCheckId: folded.governingCheckId,
          })
        }
        if (missing || outcomes.length === 0) continue
        if (source.kind === 'static') {
          const branch = outcomes[0]!
          combinationResults.push({
            combination: combinationName,
            combinationKind: 'static',
            seismic,
            gammaRE: branch.gammaRE,
            N: branch.forces.N,
            Mx: branch.forces.Mx,
            My: branch.forces.My,
            Vy: branch.forces.Vy,
            Vz: branch.forces.Vz,
            T: branch.forces.T,
            checks: branch.checks,
            dc: branch.dc,
            governingCheckId: branch.governingCheckId,
          })
          for (const check of branch.checks) {
            if (check.dc === null || !Number.isFinite(check.dc)) continue
            if (governing === null || check.dc > governing.dc) {
              governing = {
                memberId: member.id,
                station: branch.forces.station,
                ratio: branch.forces.ratio,
                combination: combinationName,
                combinationKind: 'static',
                checkId: check.id,
                checkLabel: check.label,
                provision: check.provision,
                dc: check.dc,
                demand: { value: check.demand ?? Number.NaN },
                capacity: { value: check.capacity ?? Number.NaN },
                seismic,
                gammaRE: gammaOf([check]),
              }
            }
          }
          continue
        }
        const merged = mergeEnvelopeChecks(combinationName, outcomes)
        const chosen = merged.governing
        const folded = foldChecks(merged.checks)
        combinationResults.push({
          combination: combinationName,
          combinationKind: 'envelope',
          envelopeBranch: chosen.branch,
          seismic,
          gammaRE: gammaOf(merged.checks),
          N: chosen.forces.N,
          Mx: chosen.forces.Mx,
          My: chosen.forces.My,
          Vy: chosen.forces.Vy,
          Vz: chosen.forces.Vz,
          T: chosen.forces.T,
          checks: merged.checks,
          dc: folded.dc,
          governingCheckId: folded.governingCheckId,
        })
        for (const check of merged.checks) {
          if (check.dc === null || !Number.isFinite(check.dc)) continue
          if (governing === null || check.dc > governing.dc) {
            governing = {
              memberId: member.id,
              station: chosen.forces.station,
              ratio: chosen.forces.ratio,
              combination: combinationName,
              combinationKind: 'envelope',
              ...(check.envelopeBranch === undefined
                ? {}
                : { envelopeBranch: check.envelopeBranch }),
              checkId: check.id,
              checkLabel: check.label,
              provision: check.provision,
              dc: check.dc,
              demand: { value: check.demand ?? Number.NaN },
              capacity: { value: check.capacity ?? Number.NaN },
              seismic,
              gammaRE: gammaOf([check]),
            }
          }
        }
      }
      stationResults.push({
        station: record.station,
        ratio: record.ratio,
        combinations: combinationResults,
      })
    }
    // 构件级判据（挠度）参与控制项比较。
    const memberChecks = [...memberCheckRecords.values()]
    for (const memberCheck of memberChecks) {
      for (const check of memberCheck.checks) {
        if (check.dc === null || !Number.isFinite(check.dc)) continue
        if (governing === null || check.dc > governing.dc) {
          const rawAt = check.inputs['maxAt']
          const at = typeof rawAt === 'number' && Number.isFinite(rawAt) ? rawAt : 0
          governing = {
            memberId: member.id,
            station: at,
            ratio: memberLength > 0 ? at / memberLength : 0,
            combination: memberCheck.combination,
            combinationKind: memberCheck.combinationKind ?? 'static',
            ...(check.envelopeBranch === undefined
              ? {}
              : { envelopeBranch: check.envelopeBranch }),
            checkId: check.id,
            checkLabel: check.label,
            provision: check.provision,
            dc: check.dc,
            demand: { value: check.demand ?? Number.NaN },
            capacity: { value: check.capacity ?? Number.NaN },
            seismic: memberCheck.seismic,
            gammaRE: memberCheck.gammaRE,
          }
        }
      }
    }
    const finalWarnings = [...memberWarnings]
    for (const failure of comboFailures) finalWarnings.push(failure)
    members.push({
      memberId: member.id,
      name: context.name,
      ...(context.resolved.groupName === undefined ? {} : { groupName: context.resolved.groupName }),
      points: [
        [context.points[0][0], context.points[0][1], context.points[0][2]],
        [context.points[1][0], context.points[1][1], context.points[1][2]],
      ],
      shape: context.section.shape,
      sectionLabel: context.section.label,
      grade: context.grade,
      gradeGroup: context.gradeGroup,
      b: context.section.b,
      h: context.section.h,
      A: context.section.A,
      Wx: context.section.Wx,
      Wy: context.section.Wy,
      Ix: context.section.Ix,
      Iy: context.section.Iy,
      ix: context.section.ix,
      iy: context.section.iy,
      length: memberLength,
      lambdaX: context.lambdaX,
      lambdaY: context.lambdaY,
      phiX: context.phiX,
      phiY: context.phiY,
      l0x: context.l0x,
      l0y: context.l0y,
      le: context.le,
      lambdaB: context.lambdaB,
      phiL: context.phiL,
      lateralBracing: context.resolved.lateralBracing,
      lateralSupportSatisfies5_2_3: context.lateralSupportSatisfies5_2_3,
      elasticModulus: context.elasticModulus,
      designElasticModulus: context.designElasticModulus,
      ft0: context.ft0,
      fc0: context.fc0,
      fm: context.fm,
      fv: context.fv,
      strengthBase: context.strengthBase,
      strengthSource: context.strengthSource,
      strengthBasis: context.strengthBasis,
      adjustments: context.adjustments,
      governing,
      stations: stationResults,
      memberChecks,
      warnings: finalWarnings,
    })
  }
  if (members.length === 0) {
    throw new TimberDesignError(
      '没有构件通过首版适用范围（全部被跳过）：' +
        skippedMembers.map((entry) => `构件 ${entry.memberId}：${entry.reason}`).join('；') +
        '。请修正材料/截面/beta/变截面等，或等后续版本实现。',
    )
  }
  const summary = summarize(members, requested.length)
  const notices: TimberCheckResult[] = [...systemChecks()]
  if (characteristicNames.size === 0) {
    notices.push({
      id: 'gb50005-2017.5.2.9',
      label: '受弯挠度（标准组合）',
      provision: 'GB 50005-2017 5.2.9',
      mandatory: [],
      status: 'skipped',
      dc: null,
      inputs: { characteristicCombinations: 0 },
      reason:
        '文档中没有 category="characteristic"（标准组合）的荷载组合；5.2.9 的挠度验算按标准组合，' +
        '首版不对基本/准永久组合做挠度检查。请先定义标准组合，或由设计人员另行复核。',
    })
  }
  const notes = [
    `规范依据：GB 50005-2017《木结构设计标准》第 4.3 节（强度设计指标与调整）、第 5 章（构件计算）；` +
      `${TIMBER_STRENGTH_SOURCE}；${TIMBER_ADJUSTMENT_SOURCE}；` +
      '地震组合的承载力抗震调整系数按表 4.2.10（柱、梁 0.80；偏拉、受剪 0.85）。',
    `强度设计值来源：按强度等级与 A/B 组查表 4.3.1-3；材料 design.ft0/fc0/fm/fv（kPa）显式给出时按字段覆盖。` +
      ` 本项目首选项：组别 ${state.preferences.gradeGroup}、使用条件 ${state.preferences.serviceCondition}、` +
      `设计使用年限 ${state.preferences.workingLife} 年、含水率 ${state.preferences.moisture}、` +
      `尺寸调整 ${state.preferences.applySizeAdjustment ? '启用' : '关闭'}。`,
    `求解结果绑定：inputHash=${run.inputHash}；结果只读当前工作台的最近一次成功求解，不重新求解。`,
    '设计参数存插件 sidecar（按文档 guid），基础文档 schema/版本未改；禁用本插件后基础建模/分析/结果不受影响。',
    '首版范围：只做 kind=frame、矩形实木（方木）均匀单 part 截面、beta=0、常截面；' +
      '组合截面、非矩形（圆/工/箱/T/槽/角/Z/polygon）、变截面（taper）与 beta≠0 整根跳过并给原因。',
    '等效各向同性 E：弹性分析与挠度均采用材料 elastic.E（用户口径）；稳定系数按 GB 50005-2017 表 5.1.4/5.2.2-1 的 Ek/fck、Ek/fmk 比值计算，' +
      '不把等效 E 当成木材正交各向异性的证明。',
    `注意：材料 elastic.E 是分析与挠度的唯一 E 来源；若采用 B 组（尤其 TC13 B，表 4.3.1-3 的 E=9000 N/mm²，` +
      `而材料库默认 TC13 为 10000 N/mm²），请在材料中同步 E——本插件不擅自改写材料 E。`,
    '净截面：首版按毛截面（An=A、Wn=W）；有螺栓孔、齿槽、缺口等削弱时须另行按净截面/5.1.3 复核。',
    '荷载持续作用时间：按 4.1.6 与表 4.3.9-1 的「按恒荷载验算时」0.8 处理（需在首选项选择对应使用条件）；' +
      '普通使用条件下不额外乘 K_DOL；雨雪风等 4.3.10 的调整仅适用于规格材/胶合木/进口结构材，本插件不适用。',
    '未采用的调整（首版范围，显式不适用）：4.3.2-1 原木未切削 +15%（首版非原木）；' +
      '4.3.2-3 落叶松 fm×0.9（树种未知，仅对 E 乘湿材系数）；4.3.9-3~5 / 4.3.10 规格材、胶合木、进口结构材；' +
      '4.3.20 刻痕加压防腐折减；4.3.13 横纹抗拉取 fv/3（首版不验算横纹受拉）。',
    '抗震调整：仅在组合被识别为含地震作用且首选项「考虑抗震调整」打开时采用；' +
      'γRE 按表 4.2.10：柱、梁 0.80，各类构件（偏拉、受剪）0.85；依据写在每条判据 inputs 里。',
    '受弯侧向稳定：按 5.2.2/5.2.3；φl 由首选项/覆盖项的侧向支承条件与 le 系数确定；λB≤50，超限显式跳过。' +
      '压弯 5.3 只对单向弯曲生成；双向压弯显式跳过。',
    '挠度：只在 category="characteristic" 的标准组合上验算；按分析弯矩曲率积分求构件相对挠度（以端弦线为零），' +
      '不含支座位移/整体侧移与长期蠕变；柱类构件不按受弯构件 5.2.9 验算；双向按 5.2.10-2 合成。',
    '未验算项（显式不适用，见「体系/限制」）：连接/紧固件（第 6 章）、防火（第 10 章）、楼盖振动（附录 Q）、' +
      '长期变形/蠕变、胶合木/CLT/规格材专项、非矩形截面、二阶效应、双向压弯（5.3）、切口/局部承压（5.2.6–5.2.8）、扭转。',
    ...(envelopeCombinationNames.length === 0
      ? []
      : [
          '包络组合（ADR-0075）：' +
            envelopeCombinationNames.map((name) => `「${name}」`).join('、') +
            ' 是含反应谱的 linear-add 逐分量 S±R 包络（ADR-0076）。本插件在原始 12 元组上拆 ' +
            'S=(min+max)/2、R=(max-min)/2，只对静力均值 S 做跨内平衡采样与闭合检查，' +
            '再叠加非负幅值 R 形成 N∈{S_N−R_N, S_N+R_N} 的控制角点（弯矩/剪力取 |S|+R），' +
            '逐站/逐判据取更不利的一支（失败 > 跳过 > 通过；同档取较大 D/C）。标准组合挠度需按各振型/' +
            '弯矩幅值积分，包络下 R 的跨内分布未知，按 ADR-0076 §1.3 显式跳过并说明，不拿非平衡分支积分。' +
            '任一支端力缺失时整条组合显式跳过并写入 warnings，不补零、不拿另一支顶替。' +
            '结果中用 combinationKind="envelope" 与 envelopeBranch 标明包络语义；它不代表某个单一真实受力状态。',
        ]),
  ]
  return {
    documentGuid: document.guid,
    inputHash: run.inputHash,
    generatedAt: new Date().toISOString(),
    preferences: state.preferences,
    members,
    skippedMembers,
    summary,
    combinations: requested.filter((name) =>
      members.some(
        (member) =>
          member.stations.some((station) =>
            station.combinations.some((combination) => combination.combination === name),
          ) ||
          member.memberChecks.some((check) => check.combination === name),
      ),
    ),
    systemChecks: notices,
    notes,
  }
}

/** 构件摘要（`GET /api/timber/state` 用；不依赖求解结果）。 */
export function memberSummaries(
  document: ProjectDocumentV8,
  state: TimberSidecar,
): readonly TimberMemberSummary[] {
  const result: TimberMemberSummary[] = []
  const index = indexDocument(document)
  const coords = jointCoordinatesOf(document)
  for (const member of document.members) {
    if (member.kind !== 'frame') continue
    const resolved = resolveMemberDesign(member.id, state.preferences, state.groups, state.memberOverrides)
    const section = findFrameSection(index, member)
    const material = findMaterial(index, member)
    const length = lengthOf(coords, member) ?? 0
    result.push({
      id: member.id,
      name: member.name ?? `构件 ${member.id}`,
      kind: member.kind,
      sectionName: section?.name ?? null,
      materialName: material?.name ?? null,
      length,
      ...(resolved.groupId === undefined ? {} : { groupId: resolved.groupId }),
      ...(resolved.groupName === undefined ? {} : { groupName: resolved.groupName }),
    })
  }
  return result.sort((a, b) => a.id - b.id)
}

/** 供服务层判断结果是否过期：结果 inputHash 与当前求解是否一致。 */
export function inputHashOf(analysis: TimberAnalysisPort): string | undefined {
  try {
    return analysis.result()?.inputHash
  } catch {
    return undefined
  }
}

/** 导出给测试：判断某个判据是否可作为控制项。 */
export function isControlling(status: CheckStatus, dc: number | null): boolean {
  return status !== 'skipped' && dc !== null && Number.isFinite(dc)
}

/** 导出给测试：把一组 DesignFields 合并成覆盖值（后写覆盖前写）。 */
export function mergeDesignFields(base: DesignFields, over: DesignFields): DesignFields {
  return { ...base, ...over }
}
