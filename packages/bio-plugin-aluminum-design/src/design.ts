/**
 * 设计站编排：读结构模型 + 分析结果 + 组合 → 逐构件/逐站/逐组合按
 * **GB 50429-2007** 验算铝合金框架构件。
 *
 * 只读 `analysis.result()` 的最近一次成功求解，**不求解**；运行验算只能由
 * 用户在 Ribbon 点击触发（HTTP `/api/aluminum/run`），AI 工具不暴露本入口。
 * 结果绑定 `AnalysisRun.inputHash`，文档/结果一变即失效。
 *
 * 首版范围（入口显式拒绝）：只做 `kind==='frame'`、常数截面、beta=0、
 * 两结点单元、双轴对称 H/箱形/圆管、全截面有效（表 5.2.1）的非焊接构件；
 * 其余整根或整站跳过并给原因。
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
  Point3,
  ProjectDocumentV8,
  SolveResult,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { momentFactorsOf, runChecksForStation } from './checks.ts'
import type { CheckContext, CheckMember, MomentFactorSet, StationForces as CheckStationForces } from './checks.ts'
import {
  aluminumStrength,
  formatThicknessRange,
  ALUMINUM_ELASTIC_MODULUS,
  ALUMINUM_POISSON_RATIO,
  ALUMINUM_STRENGTH_SOURCE,
  ALUMINUM_SHEAR_MODULUS,
} from './materials.ts'
import type { AluminumStrength } from './materials.ts'
import { normalizeAluminumGrade } from './materials.ts'
import { resolveMemberDesign } from './preferences.ts'
import { computeDesignSection, isSectionFailure, sectionSpecOfDocument } from './sections.ts'
import type { DesignSectionGeometry } from './sections.ts'
import {
  combinationLineLoads,
  envelopeAmplitudeAt,
  envelopeAmplitudeEnds,
  envelopeCornerStationForces,
  sampleStationForces,
  sectionForcesFromTuple,
  splitEnvelopeEndForceTuple,
} from './stations.ts'
import type { SamplingOutcome, SectionEndForces } from './stations.ts'
import {
  ALUMINUM_CODE_VERSION_LABEL,
} from './types.ts'
import type {
  AluminumCheckResult,
  AluminumDesignResult,
  AluminumDesignSummary,
  AluminumGrade,
  AluminumMemberResult,
  AluminumSectionSpec,
  AluminumSidecar,
  AluminumStationResult,
  CheckStatus,
  DesignFields,
  GoverningCheck,
  HardeningClass,
  SkippedMember,
  StationCombinationResult,
} from './types.ts'
import { plasticDevelopmentFactors } from './stability.ts'

/** `analysis.result()` 的最小结构。 */
export interface AluminumAnalysisRun {
  readonly inputHash: string
  readonly result: SolveResult
}

/** 派生模型的最小结构。 */
export interface AluminumDerivedModel {
  readonly model: AnalysisModel
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
}

/** 本插件对结构编排服务的窄依赖（四个只读方法，绝不调用 run()）。 */
export interface AluminumAnalysisPort {
  document(): ProjectDocumentV8
  result(): AluminumAnalysisRun | undefined
  /** 按需合成当前组合后的临时结果；缺省时退回 `result()`（旧宿主/测试替身）。 */
  resultWithCombinations?(): AluminumAnalysisRun | undefined
  derivedModel(): AluminumDerivedModel | undefined
}

export interface RunDesignOptions {
  readonly memberIds?: readonly number[]
  readonly combinationNames?: readonly string[]
}

export class AluminumDesignError extends Error {
  override readonly name = 'AluminumDesignError'
}

interface MemberContext {
  readonly member: DocumentMemberV8
  readonly points: readonly [Point3, Point3]
  readonly name: string
  readonly role: 'column' | 'beam'
  readonly section: DesignSectionGeometry
  readonly strength: AluminumStrength
  readonly gradeName: AluminumGrade
  readonly hardening: HardeningClass
  readonly elasticModulus: number
  readonly shearModulus: number
  readonly resolved: ReturnType<typeof resolveMemberDesign>
  readonly l0x: number
  readonly l0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly warnings: string[]
}

type EndForceTable = ReadonlyMap<number, ArrayLike<number>>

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

/** v8：材料由截面 parts 承载；取参考材料。 */
function findMaterial(index: DocumentIndex, member: DocumentMemberV8): StructMaterial | undefined {
  const section = findFrameSection(index, member)
  if (section === undefined || section.parts.length === 0) return undefined
  const referenceId = section.composite?.referenceMaterialId ?? section.parts[0]!.materialId
  return index.materialById.get(referenceId)
}

type JointCoordinates = ReadonlyMap<number, Point3>

function jointCoordinatesOf(document: ProjectDocumentV8): JointCoordinates {
  const coords = new Map<number, Point3>()
  if (!Array.isArray(document.joints)) return coords
  for (const joint of document.joints) coords.set(joint.id, joint.coords)
  return coords
}

function memberEndPointsOf(
  coords: JointCoordinates,
  member: DocumentMemberV8,
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(member.joints) || member.joints.length !== 2) return undefined
  const start = coords.get(member.joints[0])
  const end = coords.get(member.joints[1])
  return start === undefined || end === undefined ? undefined : [start, end]
}

function lengthOfPoints(points: readonly [Point3, Point3] | undefined): number | undefined {
  if (points === undefined) return undefined
  const [a, b] = points
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return Number.isFinite(length) && length > 0 ? length : undefined
}

function roleOf(coords: JointCoordinates, member: DocumentMemberV8): 'column' | 'beam' {
  const points = memberEndPointsOf(coords, member)
  if (points === undefined) return 'beam'
  const [a, b] = points
  const dz = Math.abs(b[2] - a[2])
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return length > 0 && dz / length >= 0.9 ? 'column' : 'beam'
}

type SectionResolution =
  | { readonly ok: true; readonly section: DesignSectionGeometry }
  | { readonly ok: false; readonly reason: string }

type SectionCache = Map<string, SectionResolution>

function sectionSpecKey(spec: { readonly shape: string; readonly params: Readonly<Record<string, number>> }): string {
  const params = Object.entries(spec.params)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('&')
  return `${spec.shape}|${params}`
}

function resolveSection(
  documentSection: DocumentFrameSection | undefined,
  override: AluminumSectionSpec | null,
  cache: SectionCache,
): SectionResolution {
  if (override === null && documentSection === undefined) {
    return {
      ok: false,
      reason:
        '构件没有引用框架截面（sectionId 缺失或指向不存在的截面），覆盖项也没有指定设计截面；' +
        '请先指定截面，或在铝合金设计组的「设计截面」覆盖项里给出。',
    }
  }
  const spec = override ?? sectionSpecOfDocument(documentSection!)
  if (isSectionFailure(spec)) return { ok: false, reason: spec.reason }
  const key = sectionSpecKey(spec)
  const cached = cache.get(key)
  if (cached !== undefined) return cached
  const computed = computeDesignSection(spec)
  const resolution: SectionResolution = computed.ok
    ? { ok: true, section: computed }
    : { ok: false, reason: computed.reason }
  cache.set(key, resolution)
  return resolution
}

/** 解析材料 → 牌号、f/f0.2、E、G。 */
function resolveAluminum(
  material: StructMaterial | undefined,
): {
  readonly ok: true
  readonly grade: AluminumGrade
  readonly E: number
  readonly nu: number
  readonly warnings: readonly string[]
} | { readonly ok: false; readonly reason: string } {
  if (material === undefined) {
    return {
      ok: false,
      reason:
        '构件引用的截面不存在或其 parts 没有可解析的材料；v8 的材料由截面 parts 承载（构件没有 materialId）。请先给截面指定铝合金材料。',
    }
  }
  if (material.kind !== 'aluminum') {
    return {
      ok: false,
      reason:
        `材料「${material.name}」的类型是 ${JSON.stringify(material.kind)}，不是 aluminum；` +
        'GB 50429-2007 验算只适用于铝合金构件。',
    }
  }
  const grade = typeof material.grade === 'string' ? normalizeAluminumGrade(material.grade) : undefined
  if (grade === undefined) {
    return {
      ok: false,
      reason:
        `材料「${material.name}」没有首版支持的铝合金牌号/状态（grade）：` +
        '首版只收录 6061-T4/T6、6063-T5/T6、6082-T4/T6。' +
        'v8 材料请把牌号写进 `grade` 字段（如 `6061-T6`）；未收录的牌号不按近似猜。',
    }
  }
  const warnings: string[] = []
  const rawE = typeof material.elastic?.E === 'number' ? material.elastic.E * 1000 : Number.NaN
  const E =
    Number.isFinite(rawE) && rawE > 0
      ? rawE
      : (warnings.push(`材料「${material.name}」缺有效 elastic.E，按 GB 50429-2007 表 4.3.7 取 7.0e10 Pa`),
        ALUMINUM_ELASTIC_MODULUS)
  const rawNu = typeof material.elastic?.nu === 'number' && Number.isFinite(material.elastic.nu) && material.elastic.nu > 0
    ? material.elastic.nu
    : (warnings.push(`材料「${material.name}」缺有效 elastic.nu，按 GB 50429-2007 表 4.3.7 取 0.3`),
      ALUMINUM_POISSON_RATIO)
  return { ok: true, grade, E, nu: rawNu, warnings }
}

function endForcesOf(caseResult: CaseResult): { readonly table?: EndForceTable; readonly reason?: string } {
  const local = localBasisEndForces(caseResult)
  if (local.table === undefined) return { reason: local.missing ?? '求解结果没有局部端力' }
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
  for (const element of model.elements) if (!elementById.has(element.id)) elementById.set(element.id, element)
  const nodeById = new Map<number, AnalysisModel['nodes'][number]>()
  for (const node of model.nodes) if (!nodeById.has(node.id)) nodeById.set(node.id, node)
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
  if (element === undefined) return { ok: false, reason: `派生模型里找不到单元 ${elementId}` }
  if (element.nodes.length !== 2) {
    return {
      ok: false,
      reason: `单元 ${elementId} 有 ${element.nodes.length} 个结点；铝合金设计首版只支持两结点 frame3d 单元`,
    }
  }
  const [ni, nj] = element.nodes
  const nodeI = nodeById.get(ni!)
  const nodeJ = nodeById.get(nj!)
  if (nodeI === undefined || nodeJ === undefined) return { ok: false, reason: `单元 ${elementId} 引用的结点不在派生模型里` }
  const length = Math.hypot(
    nodeJ.coords[0] - nodeI.coords[0],
    nodeJ.coords[1] - nodeI.coords[1],
    nodeJ.coords[2] - nodeI.coords[2],
  )
  if (!Number.isFinite(length) || length <= 0) return { ok: false, reason: `单元 ${elementId} 长度非法（${String(length)}）` }
  try {
    return { ok: true, axes: frameAxes(nodeI.coords, nodeJ.coords), length }
  } catch (error) {
    return {
      ok: false,
      reason: `单元 ${elementId} 无法构造局部轴：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

function checkMemberAt(context: MemberContext, grade: AluminumGrade): CheckMember {
  return {
    memberId: context.member.id,
    name: context.name,
    role: context.role,
    shape: context.section.shape,
    section: context.section,
    grade,
    strength: context.strength,
    hardening: context.hardening,
    elasticModulus: context.elasticModulus,
    shearModulus: context.shearModulus,
    Kx: context.resolved.Kx,
    Ky: context.resolved.Ky,
    L0x: context.l0x,
    L0y: context.l0y,
    lambdaX: context.lambdaX,
    lambdaY: context.lambdaY,
    beta1: context.resolved.beta1,
    betaMx: context.resolved.betaMx,
    betaMy: context.resolved.betaMy,
    dcLimit: context.resolved.dcLimit,
    length: lengthOfPoints(context.points) ?? 0,
  }
}

/**
 * ADR-0076 §1.3：包络组合下 βm 依赖端弯矩比，不能从非平衡 min/max 分支反推；
 * 取保守值 1.0（用户覆盖值优先）。
 */
function conservativeEnvelopeMomentFactors(context: MemberContext): MomentFactorSet {
  return {
    mx: context.resolved.betaMx ?? 1,
    my: context.resolved.betaMy ?? 1,
    source:
      '包络组合（S±R）：βm 取保守值 1.0（用户覆盖值优先）；' +
      '不从非平衡 min/max 分支的端弯矩比反推',
  }
}

function prepareMember(
  index: DocumentIndex,
  coords: JointCoordinates,
  member: DocumentMemberV8,
  state: AluminumSidecar,
  warnings: string[],
  sectionCache: SectionCache,
): { readonly ok: true; readonly context: MemberContext } | { readonly ok: false; readonly reason: string } {
  if (member.kind !== 'frame') {
    return { ok: false, reason: `构件 ${member.id} 不是框架构件（kind=${member.kind}），铝合金设计只做一维框架构件` }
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
        `构件 ${member.id} 的截面转角 beta=${member.beta} rad ≠ 0：首版无法仅从分析结果确定截面强/弱轴与局部端力的投影关系，` +
        '无法给出可信的 Mx/My。请把 beta 改回 0，或等后续版本支持斜主轴投影。',
    }
  }
  if (member.taper !== undefined) {
    return { ok: false, reason: `构件 ${member.id} 是变截面（taper）：首版不验算变截面构件的稳定（截面属性沿杆长变化）。` }
  }
  const length = lengthOfPoints(points)
  if (length === undefined) return { ok: false, reason: `构件 ${member.id} 的几何长度非法（两端重合或坐标非有限）` }
  const resolved = resolveMemberDesign(member.id, state.preferences, state.groups, state.memberOverrides)
  const documentSection = findFrameSection(index, member)
  const sectionResult = resolveSection(documentSection, resolved.designSection, sectionCache)
  if (!sectionResult.ok) return { ok: false, reason: `构件 ${member.id}：${sectionResult.reason}` }
  if (sectionResult.section.sectionForm !== 'doubly-symmetric') {
    return {
      ok: false,
      reason:
        `构件 ${member.id}：设计截面「${sectionResult.section.label}」不是双轴对称截面` +
        (sectionResult.section.sectionForm === 'single-symmetric' ? '（单轴对称，含上下翼缘不等的 H 截面）' : '') +
        '；GB 50429-2007 首版只实现双轴对称 H/箱形/圆管，已显式跳过，不会用上翼缘冒充全截面。',
    }
  }
  const material = findMaterial(index, member)
  const aluminum = resolveAluminum(material)
  if (!aluminum.ok) return { ok: false, reason: `构件 ${member.id}：${aluminum.reason}` }
  warnings.push(...aluminum.warnings)
  const strength = aluminumStrength(aluminum.grade, sectionResult.section.thicknessMm)
  if (strength === undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id}：设计截面厚度 ${sectionResult.section.thicknessMm.toFixed(2)} mm 超出 ` +
        `GB 50429-2007 表 4.3.4 对 ${aluminum.grade} 的厚度范围（${formatThicknessRange([0, Number.POSITIVE_INFINITY])}）。`,
    }
  }
  if (material?.design?.fy !== undefined && Number.isFinite(material.design.fy)) {
    const fyPa = material.design.fy * 1000
    if (fyPa > 0 && Math.abs(fyPa - strength.f02) / strength.f02 > 0.02) {
      warnings.push(
        `材料「${material.name}」的 design.fy=${(fyPa / 1e6).toFixed(0)} MPa 与 GB 50429-2007 附录 A 的 f0.2=` +
          `${(strength.f02 / 1e6).toFixed(0)} MPa 不一致；本插件按规范表值取值，请在材料库核对牌号/状态。`,
      )
    }
  }
  const role = roleOf(coords, member)
  const l0x = resolved.Kx * (resolved.Lx > 0 ? resolved.Lx : length)
  const l0y = resolved.Ky * (resolved.Ly > 0 ? resolved.Ly : length)
  if (!Number.isFinite(l0x) || l0x <= 0 || !Number.isFinite(l0y) || l0y <= 0) {
    return { ok: false, reason: `构件 ${member.id} 的计算长度非法（l0x=${l0x}，l0y=${l0y}）` }
  }
  const lambdaX = l0x / sectionResult.section.ix
  const lambdaY = l0y / sectionResult.section.iy
  if (!Number.isFinite(lambdaX) || !Number.isFinite(lambdaY)) {
    return { ok: false, reason: `构件 ${member.id} 的长细比不是有限数` }
  }
  const shearModulus = ALUMINUM_SHEAR_MODULUS
  warnings.push(
    '本构件按非焊接（挤压/轧制型材、无焊接热影响区）验算；如为焊接构件，本结果不适用（首版未实现 GB 50429-2007 5.3 热影响区折减）。',
  )
  if (Math.abs(aluminum.E - ALUMINUM_ELASTIC_MODULUS) / ALUMINUM_ELASTIC_MODULUS > 0.05) {
    warnings.push(
      `材料「${material?.name ?? member.id}」的 elastic.E=${(aluminum.E / 1e9).toFixed(2)} GPa 偏离 GB 50429-2007 表 4.3.7 的 70 GPa 超过 5%；` +
        '本插件按材料 E 计算稳定与临界弯矩，请在材料库核对。',
    )
  }
  return {
    ok: true,
    context: {
      member,
      points,
      name: member.name ?? `构件 ${member.id}`,
      role,
      section: sectionResult.section,
      strength,
      gradeName: aluminum.grade,
      hardening: strength.hardening,
      elasticModulus: aluminum.E,
      shearModulus,
      resolved,
      l0x,
      l0y,
      lambdaX,
      lambdaY,
      warnings,
    },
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

interface CombinationContext {
  readonly beta: MomentFactorSet
  readonly hasSpanLoad: boolean
  readonly warnings: readonly string[]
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

/** 一个组合的一支采样结果（全部算完才提交）。 */
interface AluminumBranchSampling {
  readonly evaluation: CombinationEvaluation
  readonly elementSamples: {
    readonly elementId: number
    readonly sample: Extract<SamplingOutcome, { ok: true }>
    readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
    readonly length: number
  }[]
  readonly hasSpanLoad: boolean
  readonly beta: MomentFactorSet
}

/** 一个站、一支（普通组合或包络的一支）的现有验算结果。 */
interface AluminumBranchOutcome {
  readonly branch: EnvelopeBranchName | undefined
  readonly forces: StationForceRecord
  readonly checks: readonly AluminumCheckResult[]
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
  candidates: readonly { readonly branch: EnvelopeBranchName; readonly check: AluminumCheckResult }[],
): { readonly branch: EnvelopeBranchName; readonly check: AluminumCheckResult } {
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

function withEnvelopeBranch(
  check: AluminumCheckResult,
  name: string,
  branch: EnvelopeBranchName,
  candidates: readonly {
    readonly branch: EnvelopeBranchName
    readonly check: AluminumCheckResult
    readonly forces: StationForceRecord
  }[],
): AluminumCheckResult {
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
          N: candidate.forces.N,
          Mx: candidate.forces.Mx,
          My: candidate.forces.My,
          Vy: candidate.forces.Vy,
          Vz: candidate.forces.Vz,
        })),
      },
    },
  }
}

/**
 * 包络组合逐判据合并：同一判据在 min/max 两支各算一次，取更不利的一支。
 * 两支判据 id 集合不同时取并集，各判据保留其实际算过的那一支。
 */
function mergeEnvelopeChecks(
  name: string,
  outcomes: readonly AluminumBranchOutcome[],
): {
  readonly checks: readonly AluminumCheckResult[]
  readonly governing: AluminumBranchOutcome & { readonly branch: EnvelopeBranchName }
} {
  const envelopeOutcomes = outcomes.filter(
    (outcome): outcome is AluminumBranchOutcome & { readonly branch: EnvelopeBranchName } =>
      outcome.branch !== undefined,
  )
  if (envelopeOutcomes.length === 0) {
    throw new Error(`组合「${name}」没有 min/max 分支：无法按包络合并。`)
  }
  // 控制支按「失败 > 跳过 > 通过」的整体严重度选择；同档取较大 D/C。
  // 不能只看 D/C：一支跳过（D/C 为 null）而另一支通过时，跳过支才是主导支。
  const outcomeSeverity = (outcome: AluminumBranchOutcome): number => {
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
  const order: string[] = []
  const groups = new Map<
    string,
    {
      readonly branch: EnvelopeBranchName
      readonly check: AluminumCheckResult
      readonly forces: StationForceRecord
    }[]
  >()
  for (const outcome of envelopeOutcomes) {
    for (const check of outcome.checks) {
      let group = groups.get(check.id)
      if (group === undefined) {
        group = []
        groups.set(check.id, group)
        order.push(check.id)
      }
      group.push({ branch: outcome.branch, check, forces: outcome.forces })
    }
  }
  const checks = order.map((id) => {
    const group = groups.get(id)!
    const chosen = chooseWorseCheck(group)
    return withEnvelopeBranch(chosen.check, name, chosen.branch, group)
  })
  return { checks, governing }
}

function summarize(members: readonly AluminumMemberResult[], combinationCount: number): AluminumDesignSummary {
  let checkCount = 0
  let passCount = 0
  let failCount = 0
  let skipCount = 0
  let stationCount = 0
  let maxDc: number | null = null
  let maxDcMemberId: number | null = null
  let maxDcCombination: string | null = null
  for (const member of members) {
    for (const station of member.stations) {
      stationCount++
      for (const combination of station.combinations) {
        for (const check of combination.checks) {
          checkCount++
          if (check.status === 'pass') passCount++
          else if (check.status === 'fail') failCount++
          else skipCount++
          if (check.dc !== null && Number.isFinite(check.dc) && (maxDc === null || check.dc > maxDc)) {
            maxDc = check.dc
            maxDcMemberId = member.memberId
            maxDcCombination = combination.combination
          }
        }
      }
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

function foldChecks(checks: readonly AluminumCheckResult[]): {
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

function deformationNotice(): AluminumCheckResult {
  return {
    id: 'gb50429-2007.4.4.1-deformation',
    label: '正常使用极限状态变形（体系/构件挠度）',
    provision: 'GB 50429-2007 4.4.1',
    mandatory: ['GB 50429-2007 4.1.3'],
    status: 'skipped',
    dc: null,
    inputs: {},
    reason:
      '4.4.1 的受弯构件挠度容许值与框架柱顶水平位移属正常使用极限状态，需要按荷载标准值/体系刚度验算；' +
      '本插件首版只做承载能力极限状态的构件 D/C，不改用分析组合的内力/位移凑限值，明确 skipped。' +
      '请在结构分析结果层另行验算（受弯构件挠度容许值见 GB 50429-2007 表 4.4.1）。',
  }
}

/** 跑一次设计验算。 */
export function runAluminumDesign(
  analysis: AluminumAnalysisPort,
  state: AluminumSidecar,
  options: RunDesignOptions = {},
): AluminumDesignResult {
  let document: ProjectDocumentV8
  try {
    document = analysis.document()
  } catch (error) {
    throw new AluminumDesignError(
      '铝合金验算需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
    )
  }
  const run = analysis.resultWithCombinations?.() ?? analysis.result()
  if (run === undefined) {
    throw new AluminumDesignError(
      '没有可用的求解结果（或结果已过期）：铝合金验算读的是分析结果的内力，' +
        '请先在「分析」页运行求解；模型修改后结果会失效，必须重新求解。本插件不会替你求解，也不会用旧结果凑合。',
    )
  }
  const derived = analysis.derivedModel()
  if (derived === undefined) {
    throw new AluminumDesignError(
      '当前文档派不出可分析模型（可能被标记为只能编辑、或存在 error 级校验问题）；' +
        '铝合金验算需要派生后的 frame3d 单元与端力。请先修复文档并重新求解。',
    )
  }
  if (derived.model.dofs !== 6) {
    throw new AluminumDesignError(
      `派生模型的每结点自由度是 ${derived.model.dofs}，铝合金构件的压弯/拉弯验算需要 6 自由度三维刚架。`,
    )
  }
  const allCombinations = document.loadCombinations.map((combination) => combination.name)
  const requested =
    options.combinationNames === undefined
      ? allCombinations
      : allCombinations.filter((name) => options.combinationNames?.includes(name))
  if (requested.length === 0) {
    throw new AluminumDesignError(
      '文档没有荷载组合（或请求的组合都不在文档里）：铝合金设计按组合包络出 D/C，' +
        '请先在「定义 → 荷载组合」里定义组合，或生成规范组合。',
    )
  }
  const frameMembers = document.members
    .filter((member) => member.kind === 'frame')
    .filter((member) => options.memberIds === undefined || options.memberIds.includes(member.id))
    .sort((a, b) => a.id - b.id)
  if (frameMembers.length === 0) {
    throw new AluminumDesignError(
      '文档里没有可验算的框架构件（kind=frame）：铝合金设计只做一维框架构件；面/体块构件请用对应规范或后续版本。',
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
  const sectionCache: SectionCache = new Map()
  const skippedMembers: SkippedMember[] = []
  const members: AluminumMemberResult[] = []
  for (const member of frameMembers) {
    const memberWarnings: string[] = []
    const prepared = prepareMember(documentIndex, jointCoords, member, state, memberWarnings, sectionCache)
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
        reason: `构件 ${member.id} 没有派生出 frame3d 单元，无法取端力。`,
      })
      continue
    }
    const memberLength = lengthOfPoints(context.points)
    const stationRecords = new Map<string, StationRecord>()
    const comboContexts = new Map<string, CombinationContext>()
    const comboFailures: string[] = []
    for (const combinationName of requested) {
      const source = combinationSources.get(combinationName)
      if (source === undefined) continue
      // 先把该组合**所有支**都采样完；任一支失败就整条组合跳过，不拿成功支顶替。
      const branchSamples: AluminumBranchSampling[] = []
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
          const meanElementSamples: AluminumBranchSampling['elementSamples'] = []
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
            const sample = sampleStationForces({ length: geometry.length, endForces: end, load: loads.load, warnings: loads.warnings })
            if (!sample.ok) {
              branchFailure = `单元 ${elementId}：${sample.reason}`
              break
            }
            meanElementSamples.push({ elementId, sample, end, length: geometry.length })
            amplitudeEndsByElement.push(envelopeAmplitudeEnds(split.split.radius))
          }
          if (branchFailure !== undefined) {
            failure = `组合 ${combinationName}：${branchFailure}`
          } else if (meanElementSamples.length === 0) {
            failure = `组合 ${combinationName}：构件没有可用单元`
          } else {
            const hasSpanLoad = meanElementSamples.some((entry) => entry.sample.hasSpanLoad)
            const beta = conservativeEnvelopeMomentFactors(context)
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
              branchSamples.push({ evaluation, elementSamples, hasSpanLoad, beta })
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
          const elementSamples: AluminumBranchSampling['elementSamples'] = []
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
            const sample = sampleStationForces({ length: geometry.length, endForces: end, load: loads.load, warnings: loads.warnings })
            if (!sample.ok) {
              branchFailure = `单元 ${elementId}：${sample.reason}`
              break
            }
            elementSamples.push({ elementId, sample, end, length: geometry.length })
          }
          if (branchFailure !== undefined) {
            failure = `组合 ${combinationName}${suffix}：${branchFailure}`
            break
          }
          if (elementSamples.length === 0) {
            failure = `组合 ${combinationName}${suffix}：构件没有可用单元`
            break
          }
          const first = elementSamples[0]!
          const last = elementSamples[elementSamples.length - 1]!
          const hasSpanLoad = elementSamples.some((entry) => entry.sample.hasSpanLoad)
          const beta = momentFactorsOf({
            mxi: first.end.i.Mw,
            mxj: last.end.j.Mw,
            myi: first.end.i.Mv,
            myj: last.end.j.Mv,
            betaMx: context.resolved.betaMx,
            betaMy: context.resolved.betaMy,
            hasSpanLoad,
          })
          branchSamples.push({ evaluation, elementSamples, hasSpanLoad, beta })
        }
      }
      if (failure !== undefined) {
        comboFailures.push(failure)
        continue
      }
      for (const branch of branchSamples) {
        const { evaluation } = branch
        comboContexts.set(evaluation.key, {
          beta: branch.beta,
          hasSpanLoad: branch.hasSpanLoad,
          warnings: branch.elementSamples.flatMap((entry) => entry.sample.warnings),
        })
        let offset = 0
        for (const entry of branch.elementSamples) {
          for (const stationForces of entry.sample.stations) {
            const absolute = offset + stationForces.station
            const ratio = absolute / (memberLength ?? absolute)
            const key = absolute.toFixed(6)
            let record = stationRecords.get(key)
            if (record === undefined) {
              record = { station: absolute, ratio, byCombination: new Map() }
              stationRecords.set(key, record)
            }
            record.byCombination.set(evaluation.key, {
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
    const stationResults: AluminumStationResult[] = []
    let governing: GoverningCheck | null = null
    const checkMember = checkMemberAt(context, context.gradeName)
    for (const record of [...stationRecords.values()].sort((a, b) => a.station - b.station)) {
      const combinationResults: StationCombinationResult[] = []
      for (const combinationName of requested) {
        const source = combinationSources.get(combinationName)
        if (source === undefined) continue
        const outcomes: AluminumBranchOutcome[] = []
        let missing = false
        for (const evaluation of source.evaluations) {
          const forces = record.byCombination.get(evaluation.key)
          const comboContext = comboContexts.get(evaluation.key)
          if (forces === undefined || comboContext === undefined) {
            missing = true
            break
          }
          const checkContext: CheckContext = {
            member: checkMember,
            forces: {
              station: forces.station,
              ratio: forces.ratio,
              N: forces.N,
              Mx: forces.Mx,
              My: forces.My,
              Vy: forces.Vy,
              Vz: forces.Vz,
            },
            beta: comboContext.beta,
            combination: combinationName,
            spanLoadKind: comboContext.hasSpanLoad ? 'uniform' : 'none',
          }
          const checks = runChecksForStation(checkContext)
          const folded = foldChecks(checks)
          outcomes.push({
            branch: evaluation.branch,
            forces,
            checks,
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
            }
          }
        }
      }
      stationResults.push({ station: record.station, ratio: record.ratio, combinations: combinationResults })
    }
    const finalWarnings = [...memberWarnings]
    for (const failure of comboFailures) finalWarnings.push(failure)
    for (const combination of comboContexts.values()) {
      for (const warning of combination.warnings) finalWarnings.push(warning)
    }
    const { gammaX, gammaY } = plasticDevelopmentFactors(context.section.shape, context.hardening)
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
      grade: context.gradeName,
      hardening: context.hardening,
      thicknessMm: context.section.thicknessMm,
      f02: context.strength.f02,
      f: context.strength.f,
      A: context.section.A,
      Wx: context.section.Wx,
      Wy: context.section.Wy,
      ix: context.section.ix,
      iy: context.section.iy,
      length: memberLength ?? 0,
      lambdaX: context.lambdaX,
      lambdaY: context.lambdaY,
      l0x: context.l0x,
      l0y: context.l0y,
      gammaX,
      gammaY,
      governing,
      stations: stationResults,
      warnings: finalWarnings,
    })
  }
  if (members.length === 0) {
    throw new AluminumDesignError(
      '没有构件通过首版适用范围（全部被跳过）：' +
        skippedMembers.map((entry) => `构件 ${entry.memberId}：${entry.reason}`).join('；') +
        '。请修正材料/截面/beta/变截面等，或等后续版本实现。',
    )
  }
  const summary = summarize(members, requested.length)
  const notes = [
    `规范依据：${ALUMINUM_CODE_VERSION_LABEL}（现行）。强度设计值表 4.3.4 / 附录 A；受弯 6.1.1、6.2.2 / 附录 C；` +
      '轴心受力 7.1.1、7.1.2、7.2.1 / 附录 B；拉弯与压弯 8.1.1、8.2.1、8.2.2；受压板件全截面有效 5.2.1 / 表 5.2.1-1、表 5.2.1-2。' +
      '本插件**不复用** GB 50017-2017 的钢材抗力公式。',
    '物理性能：GB 50429-2007 表 4.3.7，E=70000 N/mm²、ν=0.3、G=27000 N/mm²；若材料对象提供了 E/ν，则按材料值计算并记录。',
    '强度设计值：铝合金材料强度设计值按表 4.3.4；6082 按 4.3.4 条文说明由附录 A 表 A-2 的 f0.2 导出（见 materials.ts）。',
    `求解结果绑定：inputHash=${run.inputHash}；结果只读当前工作台的最近一次成功求解，不重新求解。`,
    '设计参数存插件 sidecar（按文档 guid），基础文档 schema/版本未改；禁用本插件后基础建模/分析/结果不受影响。',
    `首版范围：${ALUMINUM_STRENGTH_SOURCE}；只做 H/箱形/方管/圆管、双轴对称、常截面、beta=0、两结点单元、非焊接、全截面有效。`,
    '未验算项（显式不适用）：节点/连接（焊缝、螺栓、节点板、节点域）、热影响区、抗剪/抗扭/疲劳/冷弯、' +
      '直接分析法二阶、性能化设计、单轴对称/斜主轴/变截面/组合截面、板件超全截面有效限值的 5.2.3 有效厚度法、' +
      'H 形双向压弯 8.2.2（缺 φby）、层间位移/挠度等正常使用极限状态。',
    '强度验算按毛截面（Aen=A、Wen=W）；有螺栓孔等净截面削弱时必须另行按净截面复核。',
    '稳定计算按非焊接、无焊接热影响区（ηhaz=1）；板件全截面有效（ηe=1）。焊接构件须另行按 5.3 热影响区折减。',
    '抗震承载力调整（γRE）与抗震构造宽厚比未在首版实现；需抗震设计的项目应按 GB 50011 / GB 55002 及相关规范另行复核。',
    '梁整体稳定按跨间无侧向支承（ly=lω=几何长度）、荷载作用于剪心、β1 缺省 1.0；有侧向支承时请在覆盖项里按表 C-2 给出 β1。',
    ...(envelopeCombinationNames.length === 0
      ? []
      : [
          '包络组合（ADR-0075）：' +
            envelopeCombinationNames.map((name) => `「${name}」`).join('、') +
            ' 是含反应谱的 linear-add 逐分量 S±R 包络（ADR-0076）。本插件在原始 12 元组上拆 ' +
            'S=(min+max)/2、R=(max-min)/2，只对静力均值 S 做跨内平衡采样与闭合检查，' +
            '再叠加非负幅值 R 形成 N∈{S_N−R_N, S_N+R_N} 的控制角点（弯矩/剪力取 |S|+R），' +
            '逐站/逐判据取更不利的一支（失败 > 跳过 > 通过；同档取较大 D/C）；βm 取保守值 1.0，' +
            '不从非平衡分支反推。任一支端力缺失时整条组合显式跳过并写入 warnings，不补零、不拿另一支顶替。' +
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
      members.some((member) =>
        member.stations.some((station) => station.combinations.some((combination) => combination.combination === name)),
      ),
    ),
    systemChecks: [deformationNotice()],
    notes,
  }
}

/** 构件摘要（`GET /api/aluminum/state` 用；不依赖求解结果）。 */
export function memberSummaries(
  document: ProjectDocumentV8,
  state: AluminumSidecar,
): readonly import('./types.ts').AluminumMemberSummary[] {
  const result: import('./types.ts').AluminumMemberSummary[] = []
  const index = indexDocument(document)
  const coords = jointCoordinatesOf(document)
  for (const member of document.members) {
    if (member.kind !== 'frame') continue
    const resolved = resolveMemberDesign(member.id, state.preferences, state.groups, state.memberOverrides)
    const section = findFrameSection(index, member)
    const material = findMaterial(index, member)
    const length = lengthOfPoints(memberEndPointsOf(coords, member)) ?? 0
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
export function inputHashOf(analysis: AluminumAnalysisPort): string | undefined {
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

/** 导出给测试：合并 DesignFields。 */
export function mergeDesignFields(base: DesignFields, over: DesignFields): DesignFields {
  return { ...base, ...over }
}
