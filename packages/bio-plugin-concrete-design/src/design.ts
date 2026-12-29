/**
 * 设计站编排：**读结构模型 + 分析结果 + 组合 → 逐构件/逐站/逐组合验算**。
 *
 * ## 只读公开结果，不求解
 *
 * 本模块接收一个窄接口 {@link ConcreteAnalysisPort}（由插件在
 * `ctx.structAnalysis` 上取 document/result/derivedModel），**不调用 `run()`**：
 * 运行验算只能由用户点 Ribbon「运行验算」触发（HTTP `/api/concrete/run`），
 * AI 工具不暴露本入口（任务硬约束）。
 *
 * ## 结果绑定
 *
 * 结果与 `AnalysisRun.inputHash` 绑定：文档/荷载/组合一变，
 * `analysis.result()` 会返回 `undefined`（工作台的过期判定），本模块随即抛
 * 可操作错误。不拿旧结果凑合。
 *
 * ## 首版范围（入口显式拒绝，不静默近似）
 *
 *  - 只做 `kind === 'frame'` 的两结点构件；
 *  - 截面只做文档 `shape: 'rect'` 或覆盖项 b/h；圆形、型钢混凝土、T/I 形、
 *    箱形、组合截面一律整根跳过并给原因；
 *  - 材料必须是 `kind: 'concrete'`；
 *  - 梁只做单向受弯/受剪：弱轴弯矩或弱轴剪力超过强轴 5% 的梁站显式
 *    skipped；柱双向受剪按 6.3.12/6.3.1 对强轴、弱轴分别验算
 *    （弱轴用 h×(b−as)、λ 用对应方向 M/V/h0），不再因弱轴剪力整站 skipped；
 *  - 柱双向偏压按 6.2.21 Nikitin 近似式做承载力复核（不再整站跳过），
 *    D/C=NDesign/Nu、不反算所需 As；梁双向受弯/双向受剪仍 skipped；
 *  - 柱构件级 P-δ 按 6.2.3/6.2.4 的 Cm-ηns 放大 Mx/My（强轴、弱轴分别），
 *    放大系数与一阶内力写入各站 6.2.17/6.2.21 的 inputs；轴压力/轴压比仍用
 *    未放大的 N。体系侧移 P-Δ（附录 B）不在构件级处理，列入 systemChecks；
 *  - 梁轴力为显著拉力、柱轴力为拉/零 skipped；
 *  - 节点、抗扭、疲劳、裂缝、挠度、预应力、型钢混凝土列入 systemChecks。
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

import { foldChecks, runChecksForStation, systemChecks } from './checks.ts'
import type { CheckMember, StationForces, StationOutcome } from './checks.ts'
import { secondOrderForColumn } from './secondOrder.ts'
import type { SecondOrderApplication } from './secondOrder.ts'
import {
  beamMaxAreaByXiB,
  beamMaxLongitudinalRatio,
  beamMinLongitudinalRatio,
  beamStirrupLimits,
  columnMaxLongitudinalRatio,
  columnMinLongitudinalRatio,
  columnStirrupLimits,
} from './codes.ts'
import type { CheckStatus, ConcreteCheckResult } from './types.ts'
import {
  alpha1Of,
  beta1Of,
  concreteStrength,
  epsilonCuOf,
  rebarStrength,
  xiBOf,
} from './materials.ts'
import type { ConcreteStrength, RebarStrength } from './materials.ts'
import {
  concreteGradeNumber,
  isHrb400,
  rectSpecOfSection,
  resolveMemberDesign,
} from './preferences.ts'
import { recommendLongitudinalBars, recommendStirrups } from './recommend.ts'
import { resolveRectSection, withEffectiveDepth } from './sections.ts'
import type { RectSection, SectionOutcome } from './sections.ts'
import { detectSeismicCombination } from './seismic.ts'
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
import type {
  BarRecommendation,
  ConcreteDesignResult,
  ConcreteDesignSummary,
  ConcreteMemberResult,
  ConcreteMemberSummary,
  ConcretePreferences,
  ConcreteSidecar,
  ConcreteSkipCategory,
  ConcreteSkipReasonCount,
  ConcreteStationResult,
  DesignFields,
  GoverningCheck,
  SeismicGrade,
  SkippedMember,
  StationCombinationResult,
  StirrupRecommendation,
} from './types.ts'

/** `analysis.result()` 的最小结构（不 import workbench 的类型，保持解耦）。 */
export interface ConcreteAnalysisRun {
  readonly inputHash: string
  readonly result: SolveResult
}

/** 派生模型的最小结构。 */
export interface ConcreteDerivedModel {
  readonly model: AnalysisModel
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
}

/**
 * 本插件对结构编排服务的**窄依赖**。
 *
 * 用结构化类型而不是 `StructAnalysisService`：插件只需要四个只读方法，
 * 依赖整张服务面会把插件与工作台的演进绑死；更重要的是——不 import
 * workbench 包，基础结构包就不可能反向 import 本插件（解耦硬约束）。
 */
export interface ConcreteAnalysisPort {
  document(): ProjectDocumentV8
  result(): ConcreteAnalysisRun | undefined
  /** 按需合成当前组合后的临时结果；缺省时退回 `result()`（旧宿主/测试替身）。 */
  resultWithCombinations?(): ConcreteAnalysisRun | undefined
  derivedModel(): ConcreteDerivedModel | undefined
}

/** 一次验算的可选参数。 */
export interface RunDesignOptions {
  /** 只验算这些构件（缺省 = 全部 frame 构件）。 */
  readonly memberIds?: readonly number[]
  /** 只验算这些组合（缺省 = 文档全部组合）。 */
  readonly combinationNames?: readonly string[]
}

/** 验算入口失败：可操作错误。 */
export class ConcreteDesignError extends Error {
  override readonly name = 'ConcreteDesignError'
}

/** 单构件上下文（与组合无关）。 */
interface MemberContext {
  readonly member: DocumentMemberV8
  /** 两端点（米）；由 v7 的 `member.joints` + `joints[].coords` 解析一次。 */
  readonly points: readonly [Point3, Point3]
  readonly name: string
  readonly role: 'beam' | 'column'
  readonly section: RectSection
  readonly documentSection: DocumentFrameSection | undefined
  readonly concrete: ConcreteStrength
  readonly rebar: RebarStrength
  readonly stirrup: RebarStrength
  readonly resolved: ReturnType<typeof resolveMemberDesign>
  readonly seismicGrade: SeismicGrade
  readonly dcLimit: number
  readonly highRise: boolean
  readonly structuralSystem: ConcretePreferences['structuralSystem']
  readonly warnings: readonly string[]
}

/** 组合的端力表：elementId → 12 元组。 */
type EndForceTable = ReadonlyMap<number, ArrayLike<number>>

/**
 * v7 文档里 joint id → 坐标（唯一几何来源）。
 *
 * 插件内部只需要"构件两端点的坐标"，不再持有 v6 的 `member.points`；
 * 这是**插件内的局部适配**（ADR-0056 D4），不是产品层的 v6 投影。
 */
type JointCoordinates = ReadonlyMap<number, Point3>

function jointCoordinatesOf(document: ProjectDocumentV8): JointCoordinates {
  const coords = new Map<number, Point3>()
  // 运行时文档可能来自手改 JSON：`joints` 不是数组时退化成"没有几何"，
  // 由 `memberEndPointsOf` 返回 undefined 并由调用方报可操作原因，不抛 TypeError。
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

function lengthOfPoints(points: readonly [Point3, Point3] | undefined): number | undefined {
  if (points === undefined) return undefined
  const [a, b] = points
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return Number.isFinite(length) && length > 0 ? length : undefined
}

function roleOf(points: readonly [Point3, Point3]): 'column' | 'beam' {
  const [a, b] = points
  const dz = Math.abs(b[2] - a[2])
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return length > 0 && dz / length >= 0.9 ? 'column' : 'beam'
}

/**
 * 文档级索引：截面 / 材料按 id 只建一次。
 *
 * 原实现逐构件 `frameSections.find` / `materials.find`，10k 构件时是 10⁸ 次
 * 比较的 O(N²) 扫描。重复 id 保留**第一个**，与 `Array.prototype.find` 一致。
 */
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

/** v8：材料由截面 parts 承载（构件没有 materialId）；取参考材料。 */
function findMaterial(index: DocumentIndex, member: DocumentMemberV8): StructMaterial | undefined {
  const section = findFrameSection(index, member)
  if (section === undefined || section.parts.length === 0) return undefined
  const referenceId =
    section.composite?.referenceMaterialId ?? section.parts[0]!.materialId
  return index.materialById.get(referenceId)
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

/**
 * 端力单元几何缓存：`elementId → {axes, length}`。
 *
 * 同一单元在不同组合下几何完全相同；原实现每组合都做 `elements.find` +
 * 两次 `nodes.find` 并重算 `frameAxes`。按 id 建映射（重复 id 保留第一个，
 * 同 `Array.find`）后只算一次。
 */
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
      reason: `单元 ${elementId} 有 ${element.nodes.length} 个结点；混凝土设计首版只支持两结点 frame3d 单元`,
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

/** 由文档截面 / 覆盖字段解析设计截面。 */
function resolveSection(
  documentSection: DocumentFrameSection | undefined,
  fields: DesignFields,
  hasExplicitBH: boolean,
): SectionOutcome {
  return resolveRectSection(
    documentSection,
    hasExplicitBH ? { b: fields.b ?? null, h: fields.h ?? null } : undefined,
  )
}

/** 单构件入口检查：任何不满足范围的项都返回原因（整根跳过）。 */
function prepareMember(
  index: DocumentIndex,
  coords: JointCoordinates,
  member: DocumentMemberV8,
  state: ConcreteSidecar,
): { readonly ok: true; readonly context: MemberContext } | { readonly ok: false; readonly reason: string } {
  if (member.kind !== 'frame') {
    return { ok: false, reason: `构件 ${member.id} 不是框架构件（kind=${member.kind}），混凝土设计只做一维框架构件` }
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
        `构件 ${member.id} 的截面转角 beta=${member.beta} rad ≠ 0：首版无法仅从分析结果确定截面强/弱轴` +
        '与局部端力的投影关系，无法给出可信的 Mx/My。请把 beta 改回 0。',
    }
  }
  if (member.taper !== undefined) {
    return { ok: false, reason: `构件 ${member.id} 是变截面（taper）：首版不验算变截面构件（截面属性沿杆长变化）。` }
  }
  const length = lengthOfPoints(points)
  if (length === undefined) {
    return { ok: false, reason: `构件 ${member.id} 的几何长度非法（两端重合或坐标非有限）` }
  }
  const documentSection = findFrameSection(index, member)
  const documentRect = rectSpecOfSection(documentSection)
  const resolved = resolveMemberDesign(
    member.id,
    state.preferences,
    state.groups,
    state.memberOverrides,
    documentRect,
  )
  // b/h 是否来自覆盖/组：源是 preference 表示"用文档截面"；null 是显式自动，
  // 也回落到文档截面。只覆盖 b 或只覆盖 h 时，另一个用文档值补齐。
  const explicitB = resolved.sources['b'] !== 'preference' && resolved.b !== null
  const explicitH = resolved.sources['h'] !== 'preference' && resolved.h !== null
  const hasExplicitBH = explicitB || explicitH
  const overrideFields = hasExplicitBH
    ? { b: resolved.b ?? documentRect?.b ?? null, h: resolved.h ?? documentRect?.h ?? null }
    : undefined
  const sectionOutcome = resolveSection(documentSection, overrideFields ?? {}, hasExplicitBH)
  if (!sectionOutcome.ok) return { ok: false, reason: `构件 ${member.id}：${sectionOutcome.reason}` }
  const withDepth = withEffectiveDepth(sectionOutcome.section, resolved.asMm)
  if (!withDepth.ok) return { ok: false, reason: `构件 ${member.id}：${withDepth.reason}` }
  const material = findMaterial(index, member)
  if (material === undefined) {
    return {
      ok: false,
      reason: '构件引用的截面不存在或其 parts 没有可解析的材料；v8 的材料由截面 parts 承载（构件没有 materialId）。请先给截面指定混凝土材料。',
    }
  }
  if (material.kind !== 'concrete') {
    return {
      ok: false,
      reason:
        `材料「${material.name}」的类型是 ${JSON.stringify(material.kind)}，不是 concrete；` +
        '混凝土设计只适用于钢筋混凝土构件；钢结构请用钢结构设计插件。',
    }
  }
  const concrete = concreteStrength(resolved.concreteGrade)
  if (concrete === undefined) {
    return {
      ok: false,
      reason:
        `混凝土等级 ${JSON.stringify(resolved.concreteGrade)} 不在 GB 50010-2010 表 4.1.4 的 ` +
        'C20–C60 范围内；请在首选项/覆盖项里选择表内等级（不猜、不向 C60 靠）。',
    }
  }
  const rebar = rebarStrength(resolved.longitudinalGrade)
  if (rebar === undefined) {
    return {
      ok: false,
      reason:
        `纵筋牌号 ${JSON.stringify(resolved.longitudinalGrade)} 不在首版支持的 HPB300/HRB400/HRB500 内；` +
        '请在首选项/覆盖项里选择表内牌号（HRB335 等首版不收录）。',
    }
  }
  const stirrup = rebarStrength(resolved.stirrupGrade)
  if (stirrup === undefined) {
    return {
      ok: false,
      reason:
        `箍筋牌号 ${JSON.stringify(resolved.stirrupGrade)} 不在首版支持的 HPB300/HRB400/HRB500 内。`,
    }
  }
  const warnings: string[] = []
  // v8 材料的规范牌号在 `grade`（ADR-0059 §1）；不从材料名解析。
  const materialGrade = /^C\d+$/i.exec((material.grade ?? '').trim())
  if (materialGrade !== null && materialGrade[0].toUpperCase() !== resolved.concreteGrade) {
    warnings.push(
      `材料的 grade「${material.grade ?? ''}」与首选项/覆盖项的混凝土等级 ${resolved.concreteGrade} 不一致；` +
        '强度按首选项/覆盖项取值（文档材料只用于识别是否混凝土）。',
    )
  }
  if (resolved.sources['b'] !== 'preference' || resolved.sources['h'] !== 'preference') {
    warnings.push('截面 b/h 来自设计组/构件覆盖项，与文档截面不同；分析结果仍按文档截面。')
  }
  if (resolved.seismicGrade !== '非抗震') {
    warnings.push(
      '角柱/框支柱未识别：柱最小配筋率按 GB/T 50011-2010 表 6.3.7-1 中柱/边柱取值；' +
        '若为角柱/框支柱，应按角柱行提高。',
    )
  }
  if (state.preferences.highRise) {
    warnings.push('高层开关已打开：柱构造限值按 GB/T 50011-2010 与 JGJ 3-2010 取较严者。')
  }
  return {
    ok: true,
    context: {
      member,
      points,
      name: member.name ?? `构件 ${member.id}`,
      role: roleOf(points),
      section: withDepth.section,
      documentSection,
      concrete,
      rebar,
      stirrup,
      resolved,
      seismicGrade: resolved.seismicGrade,
      dcLimit: resolved.dcLimit,
      highRise: state.preferences.highRise,
      structuralSystem: state.preferences.structuralSystem,
      warnings,
    },
  }
}

/** 一个构件的站记录（在组合循环里累积）。 */
interface StationRecord {
  readonly station: number
  readonly ratio: number
  readonly byCombination: Map<string, StationForces>
}

/** 组合上下文。 */
interface CombinationContext {
  readonly seismic: { readonly hasSeismic: boolean; readonly basis: readonly string[] }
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
interface ConcreteBranchSampling {
  readonly evaluation: CombinationEvaluation
  /** 柱构件级 Cm-ηns 放大结果；梁/无需二阶路径缺省。 */
  readonly secondOrder?: SecondOrderApplication
  readonly elementSamples: {
    readonly elementId: number
    readonly sample: Extract<SamplingOutcome, { ok: true }>
    readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
    readonly length: number
  }[]
}

/** 一个站、一支（普通组合或包络的一支）的现有验算结果。 */
interface ConcreteBranchOutcome {
  readonly branch: EnvelopeBranchName | undefined
  readonly forces: StationForces
  readonly outcome: StationOutcome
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
  candidates: readonly { readonly branch: EnvelopeBranchName; readonly check: ConcreteCheckResult }[],
): { readonly branch: EnvelopeBranchName; readonly check: ConcreteCheckResult } {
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
  check: ConcreteCheckResult,
  name: string,
  branch: EnvelopeBranchName,
  candidates: readonly {
    readonly branch: EnvelopeBranchName
    readonly check: ConcreteCheckResult
    readonly forces: StationForces
  }[],
): ConcreteCheckResult {
  return {
    ...check,
    envelopeBranch: branch,
    inputs: {
      ...check.inputs,
      envelope: {
        combination: name,
        governingBranch: branch,
        branches: candidates.map((candidate) => {
          const secondOrder = candidate.forces.secondOrder
          return {
            branch: candidate.branch,
            status: candidate.check.status,
            dc: candidate.check.dc,
            N: candidate.forces.N,
            Mx: candidate.forces.Mx,
            My: candidate.forces.My,
            MxFirstOrder:
              secondOrder === undefined
                ? candidate.forces.Mx
                : candidate.forces.Mx / secondOrder.strong.factor,
            MyFirstOrder:
              secondOrder === undefined
                ? candidate.forces.My
                : candidate.forces.My / secondOrder.weak.factor,
            Vy: candidate.forces.Vy,
            Vz: candidate.forces.Vz,
          }
        }),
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
  outcomes: readonly ConcreteBranchOutcome[],
): {
  readonly checks: readonly ConcreteCheckResult[]
  readonly governing: ConcreteBranchOutcome & { readonly branch: EnvelopeBranchName }
} {
  const envelopeOutcomes = outcomes.filter(
    (outcome): outcome is ConcreteBranchOutcome & { readonly branch: EnvelopeBranchName } =>
      outcome.branch !== undefined,
  )
  if (envelopeOutcomes.length === 0) {
    throw new Error(`组合「${name}」没有 min/max 分支：无法按包络合并。`)
  }
  // 控制支按「失败 > 跳过 > 通过」的整体严重度选择；同档取较大 D/C。
  // 不能只看 D/C：一支跳过（D/C 为 null）而另一支通过时，跳过支才是主导支。
  const outcomeSeverity = (outcome: ConcreteBranchOutcome): number => {
    // 分支整体结论：有 fail → fail；有实质 pass/fail 时按 pass 计
    // （非适用性 skipped 不能把该分支整体降成 skipped）；只有 skipped 且
    // 没有任何实质结论时才是 skipped。这样「一支只能 skipped、另一支通过」
    // 时 skipped 支优先，而两支都有实质结论时仍按 D/C 比较。
    let hasSubstantive = false
    let hasSkipped = false
    for (const check of outcome.outcome.checks) {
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
      readonly check: ConcreteCheckResult
      readonly forces: StationForces
    }[]
  >()
  for (const outcome of envelopeOutcomes) {
    for (const check of outcome.outcome.checks) {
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

/** 把柱构件级 Cm-ηns 放大系数乘到站弯矩上，并保留一阶/系数快照。 */
function withSecondOrder(
  forces: StationForces,
  secondOrder: SecondOrderApplication | undefined,
): StationForces {
  if (secondOrder === undefined) return forces
  return {
    ...forces,
    Mx: forces.Mx * secondOrder.strong.factor,
    My: forces.My * secondOrder.weak.factor,
    secondOrder,
  }
}

function maxNullable(values: readonly (number | null)[]): number | null {
  let result: number | null = null
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue
    if (result === null || value > result) result = value
  }
  return result
}

/** 原因分类的显示名。 */
const SKIP_REASON_LABELS: Readonly<Record<ConcreteSkipCategory, string>> = {
  biaxial: '双向受力（梁双向受弯 / 梁双向受剪）',
  'second-order': '二阶效应（构件 P-δ 已实现；体系 P-Δ 未实现）',
  'column-tension': '柱轴力为拉/零',
  'beam-axial-tension': '梁轴力显著（偏心受拉）',
  'unsupported-section': '截面不适用（非矩形 / 组合截面等）',
  'unsupported-material': '材料不适用（非混凝土 / 等级或牌号不支持）',
  'unsupported-member': '构件不适用（非框架 / 几何 / beta / 变截面等）',
  'missing-elements': '缺少派生 frame3d 单元',
  'no-forces': '缺少可用内力',
  'check-error': '判据编排异常',
  other: '其他',
}

/** 排序：先按受影响构件数降序，再按固定分类顺序。 */
const SKIP_REASON_ORDER: readonly ConcreteSkipCategory[] = [
  'biaxial',
  'second-order',
  'column-tension',
  'beam-axial-tension',
  'check-error',
  'unsupported-section',
  'unsupported-material',
  'unsupported-member',
  'missing-elements',
  'no-forces',
  'other',
]

/** 把整根跳过原因归入摘要分类（顺序重要：二阶效应优先于"缺少内力"）。 */
function skipCategoryOfReason(reason: string): ConcreteSkipCategory {
  if (/二阶效应|长细比|Cm-ηns|6\.2\.3/.test(reason)) return 'second-order'
  if (/双向受力|双向偏压|双向受弯/.test(reason)) return 'biaxial'
  if (/不是混凝土|材料|混凝土等级|纵筋牌号|箍筋牌号|material/i.test(reason)) return 'unsupported-material'
  if (/不是框架构件|joints|beta=|变截面|taper|几何长度/.test(reason)) return 'unsupported-member'
  if (/矩形|截面|圆形|箱形|组合截面|polygon|shape|h0|as 必须/.test(reason)) return 'unsupported-section'
  if (/没有派生出 frame3d 单元|派生模型里找不到单元/.test(reason)) return 'missing-elements'
  if (/没有任何组合能给出|没有局部端力|没有求解结果/.test(reason)) return 'no-forces'
  if (/判据编排/.test(reason)) return 'check-error'
  return 'other'
}

/** 判据 id → 摘要原因分类；只收会让人"没有得到结论"的跳过。 */
const CHECK_SKIP_CATEGORIES: Readonly<Record<string, ConcreteSkipCategory>> = {
  'concrete.biaxial': 'biaxial',
  'gb50010-2010.6.2.21': 'biaxial',
  'concrete.column-tension': 'column-tension',
  'concrete.beam-axial-tension': 'beam-axial-tension',
  'concrete.check-error': 'check-error',
}

/**
 * 汇总"为什么没有得到结果"（按受影响构件数）。
 *
 * 来源：
 *  - 整根跳过（`skippedMembers`）：按原因文本归类；
 *  - 构件内判据级跳过：`concrete.biaxial` / 柱/梁受拉 / 判据编排异常；
 *  - 构件 warnings 里由二阶效应/长细比产生的组合失败原因。
 *
 * 非抗震"判据不适用"这类跳过不计入本表（它们不是无结果），仍计入
 * `summary.skipCount`。
 */
function computeSkipReasons(
  members: readonly ConcreteMemberResult[],
  skippedMembers: readonly SkippedMember[],
): ConcreteSkipReasonCount[] {
  const buckets = new Map<
    ConcreteSkipCategory,
    { readonly memberIds: Set<number>; checkCount: number; reason: string }
  >()
  const add = (
    category: ConcreteSkipCategory,
    memberId: number,
    reason: string,
    checkCount = 0,
  ): void => {
    let bucket = buckets.get(category)
    if (bucket === undefined) {
      bucket = { memberIds: new Set<number>(), checkCount: 0, reason: '' }
      buckets.set(category, bucket)
    }
    bucket.memberIds.add(memberId)
    bucket.checkCount += checkCount
    if (bucket.reason === '' && reason.trim() !== '') bucket.reason = reason
  }
  for (const skipped of skippedMembers) {
    add(skipCategoryOfReason(skipped.reason), skipped.memberId, skipped.reason)
  }
  for (const member of members) {
    for (const station of member.stations) {
      for (const combination of station.combinations) {
        for (const check of combination.checks) {
          if (check.status !== 'skipped') continue
          const category = CHECK_SKIP_CATEGORIES[check.id]
          if (category === undefined) continue
          add(category, member.memberId, check.reason ?? check.label, 1)
        }
      }
    }
    for (const warning of member.warnings) {
      if (!/二阶效应|长细比|Cm-ηns/.test(warning)) continue
      add('second-order', member.memberId, warning)
    }
  }
  return [...buckets.entries()]
    .map(([category, bucket]) => ({
      category,
      label: SKIP_REASON_LABELS[category],
      memberCount: bucket.memberIds.size,
      ...(bucket.checkCount > 0 ? { checkCount: bucket.checkCount } : {}),
      reason: bucket.reason === '' ? SKIP_REASON_LABELS[category] : bucket.reason,
    }))
    .sort((left, right) => {
      if (right.memberCount !== left.memberCount) return right.memberCount - left.memberCount
      return SKIP_REASON_ORDER.indexOf(left.category) - SKIP_REASON_ORDER.indexOf(right.category)
    })
}

/** 汇总。 */
function summarize(
  members: readonly ConcreteMemberResult[],
  combinationCount: number,
  skippedMembers: readonly SkippedMember[],
): ConcreteDesignSummary {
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
          if (check.dc !== null && (maxDc === null || check.dc > maxDc)) {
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
    skippedMemberCount: skippedMembers.length,
    noResultMemberCount: members.filter((member) => member.governing === null).length,
    skipReasons: computeSkipReasons(members, skippedMembers),
  }
}

/** 控制项（取 D/C 最大的 check）。 */
function governingOf(
  memberId: number,
  station: number,
  ratio: number,
  combination: string,
  seismic: boolean,
  gammaRE: number,
  check: ConcreteCheckResult,
  resultKind: 'static' | 'envelope' = 'static',
  envelopeBranch?: EnvelopeBranchName,
): GoverningCheck {
  return {
    memberId,
    station,
    ratio,
    combination,
    combinationKind: resultKind,
    ...(envelopeBranch === undefined ? {} : { envelopeBranch }),
    checkId: check.id,
    checkLabel: check.label,
    provision: check.provision,
    dc: check.dc ?? 0,
    demand: { value: check.demand ?? Number.NaN },
    capacity: { value: check.capacity ?? Number.NaN },
    seismic,
    gammaRE,
  }
}

/** 由包络所需面积给出纵筋/箍筋建议。 */
function recommendationsOf(input: {
  readonly context: MemberContext
  readonly maxAsMm2: number
  readonly maxAsvPerM: number
}): {
  readonly longitudinalBars: BarRecommendation | null
  readonly stirrups: StirrupRecommendation | null
  readonly warnings: readonly string[]
} {
  const { context, maxAsMm2, maxAsvPerM } = input
  const warnings: string[] = []
  const bMm = context.section.b * 1000
  const hMm = context.section.h * 1000
  const bars = recommendLongitudinalBars({
    role: context.role,
    asRequiredMm2: maxAsMm2,
    bMm,
    hMm,
    coverMm: context.resolved.coverMm,
  })
  if (bars === null && maxAsMm2 > 0) {
    warnings.push(
      `纵筋建议：单层/周边布置放不下 ${maxAsMm2.toFixed(0)} mm²（净间距不足）；` +
        '首版不做双层/并筋，请加大截面或人工布置。',
    )
  }
  const longDia = bars?.diameterMm ?? 20
  const limits =
    context.role === 'beam'
      ? beamStirrupLimits({
          grade: context.seismicGrade,
          hMm,
          longitudinalDiameterMm: longDia,
          vExceedsConcrete: true,
        })
      : columnStirrupLimits({
          grade: context.seismicGrade,
          shortSideMm: Math.min(bMm, hMm),
          longitudinalDiameterMm: longDia,
        })
  const stirrups = recommendStirrups({
    asvPerSRequired: maxAsvPerM,
    bMm,
    maxSpacingMm: limits.maxSpacingMm,
    minDiameterMm: limits.minDiameterMm,
    role: context.role,
  })
  if (stirrups === null && maxAsvPerM > 0) {
    warnings.push(
      `箍筋建议：按 Asv/s=${maxAsvPerM.toFixed(4)} m²/m 与最大间距 ${limits.maxSpacingMm.toFixed(0)} mm ` +
        '找不到满足的方案（间距会小于 50mm）；请加大截面或调整箍筋牌号/肢数。',
    )
  }
  return { longitudinalBars: bars, stirrups, warnings }
}

/**
 * 跑一次设计验算。
 *
 * @throws {@link ConcreteDesignError} 未打开文档 / 没有有效求解结果 / 没有组合 /
 *         派生模型缺失 / 没有任何可验算构件（每种都给可操作原因）。
 */
export function runConcreteDesign(
  analysis: ConcreteAnalysisPort,
  state: ConcreteSidecar,
  options: RunDesignOptions = {},
): ConcreteDesignResult {
  let document: ProjectDocumentV8
  try {
    document = analysis.document()
  } catch (error) {
    throw new ConcreteDesignError(
      '混凝土验算需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
    )
  }
  const run = analysis.resultWithCombinations?.() ?? analysis.result()
  if (run === undefined) {
    throw new ConcreteDesignError(
      '没有可用的求解结果（或结果已过期）：混凝土验算读的是**分析结果的内力**，' +
        '请先在「分析」页运行求解；模型修改后结果会失效，必须重新求解。' +
        '本插件不会替你求解，也不会用旧结果凑合。',
    )
  }
  const derived = analysis.derivedModel()
  if (derived === undefined) {
    throw new ConcreteDesignError(
      '当前文档派不出可分析模型（可能被标记为只能编辑、或存在 error 级校验问题）；' +
        '混凝土验算需要派生后的 frame3d 单元与端力。请先修复文档并重新求解。',
    )
  }
  if (derived.model.dofs !== 6) {
    throw new ConcreteDesignError(
      `派生模型的每结点自由度是 ${derived.model.dofs}，混凝土梁柱验算需要 6 自由度三维刚架。`,
    )
  }
  const allCombinations = document.loadCombinations.map((combination) => combination.name)
  const requested =
    options.combinationNames === undefined
      ? allCombinations
      : allCombinations.filter((name) => options.combinationNames?.includes(name))
  if (requested.length === 0) {
    throw new ConcreteDesignError(
      '文档没有荷载组合（或请求的组合都不在文档里）：混凝土设计按组合包络出 D/C，' +
        '请先在「定义 → 荷载组合」里定义组合，或生成规范组合。',
    )
  }
  const warnings: string[] = []
  const seismicMap = new Map<string, { readonly hasSeismic: boolean; readonly basis: readonly string[] }>()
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
    throw new ConcreteDesignError(
      '文档里没有可验算的框架构件（kind=frame）：混凝土设计只做一维框架梁/柱；' +
        '面/体块构件请用对应规范或后续版本。',
    )
  }
  const documentIndex = indexDocument(document)
  const jointCoords = jointCoordinatesOf(document)
  // 端力表按组合只建一次（原先每构件每组合都重建一张全模型 Map）。
  //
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
  // 单元几何（长度 + 局部轴）只算一次；同一单元在不同组合下完全相同。
  const geometryOf = elementGeometryIndex(derived.model)
  const spanLoadIndex = createSpanLoadIndex(document, derived.model)
  const skippedMembers: SkippedMember[] = []
  const members: ConcreteMemberResult[] = []
  for (const member of frameMembers) {
    const prepared = prepareMember(documentIndex, jointCoords, member, state)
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
    const memberLength = lengthOfPoints(prepared.context.points)
    const stationRecords = new Map<string, StationRecord>()
    const comboContexts = new Map<string, CombinationContext>()
    const comboFailures: string[] = []
    for (const combinationName of requested) {
      const source = combinationSources.get(combinationName)
      if (source === undefined) continue
      // 先把该组合**所有支**采样并做适用性检查；任一支失败整条组合跳过。
      const branchSamples: ConcreteBranchSampling[] = []
      let failure: string | undefined
      if (source.kind === 'envelope') {
        // ADR-0076 §1：min/max 是逐分量 S±R，不是静力平衡状态；只在 S 上采样，
        // 再把非负幅值 R 叠加成 N 的两个控制角点。柱二阶系数依赖端弯矩比，
        // 包络下按最不利 M1/M2=+1 保守计算（见下方），不拿非平衡分支反推。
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
          const meanElementSamples: ConcreteBranchSampling['elementSamples'] = []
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
            const amplitudeEnds = envelopeAmplitudeEnds(split.split.radius)
            meanElementSamples.push({ elementId, sample, end, length: geometry.length })
            amplitudeEndsByElement.push(amplitudeEnds)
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
              let secondOrder: SecondOrderApplication | undefined
              if (context.role === 'column') {
                const firstEntry = elementSamples[0]
                const lastEntry = elementSamples[elementSamples.length - 1]
                const startStation =
                  firstEntry === undefined ? undefined : firstEntry.sample.stations[0]
                const endStation =
                  lastEntry === undefined
                    ? undefined
                    : lastEntry.sample.stations[lastEntry.sample.stations.length - 1]
                if (startStation === undefined || endStation === undefined) {
                  failure = `组合 ${combinationName}${branchSuffix(evaluation.branch)}：包络分支没有可用端部站`
                  break
                }
                // 包络下 M1/M2 的符号/比值不唯一；按最不利单曲率 +1 保守取
                // （M1=M2=各支端弯矩绝对值最大者），压力取该分支端部最大受压值；
                // 若存在横向跨间荷载，同步传入 hasSpanLoad 与沿杆最大弯矩以防低估。
                let m2x = Math.max(Math.abs(startStation.Mx), Math.abs(endStation.Mx))
                let m2y = Math.max(Math.abs(startStation.My), Math.abs(endStation.My))
                let hasStrongSpanLoad = false
                let hasWeakSpanLoad = false
                for (const entry of elementSamples) {
                  const load = entry.sample.inferredLoad
                  if (Math.abs(load.qv1) > 1e-9 || Math.abs(load.qv2) > 1e-9) hasStrongSpanLoad = true
                  if (Math.abs(load.qw1) > 1e-9 || Math.abs(load.qw2) > 1e-9) hasWeakSpanLoad = true
                  for (const station of entry.sample.stations) {
                    if (Math.abs(station.Mx) > m2x) m2x = Math.abs(station.Mx)
                    if (Math.abs(station.My) > m2y) m2y = Math.abs(station.My)
                  }
                }
                const outcome = secondOrderForColumn({
                  N: Math.max(0, -startStation.N, -endStation.N),
                  strong: {
                    M1: m2x,
                    M2: m2x,
                    ...(hasStrongSpanLoad ? { hasSpanLoad: true, maxSpanMoment: m2x } : {}),
                  },
                  weak: {
                    M1: m2y,
                    M2: m2y,
                    ...(hasWeakSpanLoad ? { hasSpanLoad: true, maxSpanMoment: m2y } : {}),
                  },
                  b: context.section.b,
                  h: context.section.h,
                  as: context.resolved.asMm / 1000,
                  lc: memberLength ?? 0,
                  fc: context.concrete.fc,
                  basis: 'envelope-conservative',
                })
                if (!outcome.ok) {
                  failure = `组合 ${combinationName}${branchSuffix(evaluation.branch)}：${outcome.reason}`
                  break
                }
                secondOrder = outcome.application
              }
              branchSamples.push({
                evaluation,
                elementSamples,
                ...(secondOrder === undefined ? {} : { secondOrder }),
              })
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
        const elementSamples: ConcreteBranchSampling['elementSamples'] = []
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
          elementSamples.push({ elementId, sample, end, length: geometry.length })
        }
        if (branchFailure !== undefined) {
          failure = `组合 ${combinationName}${suffix}：${branchFailure}`
          break
        }
        const first = elementSamples[0]
        const last = elementSamples[elementSamples.length - 1]
        if (first === undefined || last === undefined) {
          failure = `组合 ${combinationName}${suffix}：构件没有可用单元`
          break
        }
        // 柱构件级 P-δ（GB 50010-2010 6.2.3/6.2.4）：强轴取端弯矩 Mw、弱轴取
        // Mv；M1/M2 同号（单曲率）为正、异号（双曲率）为负，由 secondOrder.ts
        // 归一化并按两主轴分别判定豁免/放大。轴压力按两端最大受压值取。
        let secondOrder: SecondOrderApplication | undefined
        if (context.role === 'column') {
          let maxAbsMx = Math.max(Math.abs(first.end.i.Mw), Math.abs(last.end.j.Mw))
          let maxAbsMy = Math.max(Math.abs(first.end.i.Mv), Math.abs(last.end.j.Mv))
          let hasStrongSpanLoad = false
          let hasWeakSpanLoad = false
          for (const entry of elementSamples) {
            const load = entry.sample.inferredLoad
            if (Math.abs(load.qv1) > 1e-9 || Math.abs(load.qv2) > 1e-9) hasStrongSpanLoad = true
            if (Math.abs(load.qw1) > 1e-9 || Math.abs(load.qw2) > 1e-9) hasWeakSpanLoad = true
            for (const station of entry.sample.stations) {
              if (Math.abs(station.Mx) > maxAbsMx) maxAbsMx = Math.abs(station.Mx)
              if (Math.abs(station.My) > maxAbsMy) maxAbsMy = Math.abs(station.My)
            }
          }
          const outcome = secondOrderForColumn({
            N: Math.max(0, -first.end.i.N, -last.end.j.N),
            strong: {
              M1: first.end.i.Mw,
              M2: last.end.j.Mw,
              ...(hasStrongSpanLoad ? { hasSpanLoad: true, maxSpanMoment: maxAbsMx } : {}),
            },
            weak: {
              M1: first.end.i.Mv,
              M2: last.end.j.Mv,
              ...(hasWeakSpanLoad ? { hasSpanLoad: true, maxSpanMoment: maxAbsMy } : {}),
            },
            b: context.section.b,
            h: context.section.h,
            as: context.resolved.asMm / 1000,
            lc: memberLength ?? 0,
            fc: context.concrete.fc,
            basis: 'static',
          })
          if (!outcome.ok) {
            failure = `组合 ${combinationName}${suffix}：${outcome.reason}`
            break
          }
          secondOrder = outcome.application
        }
        branchSamples.push({
          evaluation,
          elementSamples,
          ...(secondOrder === undefined ? {} : { secondOrder }),
        })
      }
      }
      if (failure !== undefined) {
        comboFailures.push(failure)
        continue
      }
      for (const branch of branchSamples) {
        const { evaluation } = branch
        comboContexts.set(evaluation.key, {
          seismic: seismicMap.get(combinationName) ?? { hasSeismic: false, basis: [] },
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
            const designForces = withSecondOrder(stationForces, branch.secondOrder)
            record.byCombination.set(evaluation.key, {
              ...designForces,
              station: absolute,
              ratio,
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
          (comboFailures.length === 0
            ? '未知原因'
            : comboFailures.slice(0, 3).join('；')),
      })
      continue
    }
    const checkMember: CheckMember = {
      memberId: member.id,
      name: context.name,
      role: context.role,
      sectionLabel: context.section.label,
      b: context.section.b,
      h: context.section.h,
      h0: context.section.h0,
      asMm: context.resolved.asMm,
      coverMm: context.resolved.coverMm,
      concrete: context.concrete,
      rebar: context.rebar,
      stirrup: context.stirrup,
      seismicGrade: context.seismicGrade,
      structuralSystem: context.structuralSystem,
      highRise: context.highRise,
      dcLimit: context.dcLimit,
      defaultLongitudinalRatio: state.preferences.defaultLongitudinalRatio,
      defaultStirrupRatio: state.preferences.defaultStirrupRatio,
    }
    const stationResults: ConcreteStationResult[] = []
    let governing: GoverningCheck | null = null
    let maxAsMm2 = 0
    let maxAsvPerM = 0
    for (const record of [...stationRecords.values()].sort((a, b) => a.station - b.station)) {
      const combinationResults: StationCombinationResult[] = []
      for (const combinationName of requested) {
        const source = combinationSources.get(combinationName)
        if (source === undefined) continue
        const outcomes: ConcreteBranchOutcome[] = []
        let missing = false
        for (const evaluation of source.evaluations) {
          const forces = record.byCombination.get(evaluation.key)
          const comboContext = comboContexts.get(evaluation.key)
          if (forces === undefined || comboContext === undefined) {
            missing = true
            break
          }
          const outcome = runChecksForStation({
            member: checkMember,
            forces,
            combination: combinationName,
            seismic: comboContext.seismic.hasSeismic,
            considerSeismic: state.preferences.considerSeismic,
          })
          const folded = foldChecks(outcome.checks)
          outcomes.push({
            branch: evaluation.branch,
            forces,
            outcome,
            dc: folded.dc,
            governingCheckId: folded.governingCheckId,
          })
        }
        if (missing || outcomes.length === 0) continue
        if (source.kind === 'static') {
          const branch = outcomes[0]!
          const comboContext = comboContexts.get(source.evaluations[0]!.key)!
          combinationResults.push({
            combination: combinationName,
            combinationKind: 'static',
            seismic: comboContext.seismic.hasSeismic,
            gammaRE: branch.outcome.gammaRE,
            N: branch.forces.N,
            Mx: branch.forces.Mx,
            My: branch.forces.My,
            Vz: branch.forces.Vz,
            Vy: branch.forces.Vy,
            asRequired: branch.outcome.asRequired,
            asRequiredTotal: branch.outcome.asRequiredTotal,
            asvRequired: branch.outcome.asvRequired,
            rho: branch.outcome.rho,
            checks: branch.outcome.checks,
            dc: branch.dc,
            governingCheckId: branch.governingCheckId,
          })
          for (const check of branch.outcome.checks) {
            if (check.dc === null || !Number.isFinite(check.dc)) continue
            if (governing === null || check.dc > governing.dc) {
              governing = governingOf(
                member.id,
                branch.forces.station,
                branch.forces.ratio,
                combinationName,
                comboContext.seismic.hasSeismic,
                branch.outcome.gammaRE,
                check,
                'static',
              )
            }
          }
          // 仅在组合确实产出后用最终结果更新构件级所需配筋（不提前按分支写）。
          if (branch.outcome.asRequiredTotal !== null && Number.isFinite(branch.outcome.asRequiredTotal)) {
            maxAsMm2 = Math.max(maxAsMm2, branch.outcome.asRequiredTotal * 1e6)
          }
          if (branch.outcome.asvRequired !== null && Number.isFinite(branch.outcome.asvRequired)) {
            maxAsvPerM = Math.max(maxAsvPerM, branch.outcome.asvRequired)
          }
          continue
        }
        const merged = mergeEnvelopeChecks(combinationName, outcomes)
        const chosen = merged.governing
        const chosenContext =
          comboContexts.get(
            source.evaluations.find((evaluation) => evaluation.branch === chosen.branch)?.key ??
              source.evaluations[0]!.key,
          ) ?? comboContexts.get(source.evaluations[0]!.key)!
        const folded = foldChecks(merged.checks)
        const mergedAsRequiredTotal = maxNullable(outcomes.map((branch) => branch.outcome.asRequiredTotal))
        const mergedAsvRequired = maxNullable(outcomes.map((branch) => branch.outcome.asvRequired))
        combinationResults.push({
          combination: combinationName,
          combinationKind: 'envelope',
          envelopeBranch: chosen.branch,
          seismic: chosenContext.seismic.hasSeismic,
          gammaRE: chosen.outcome.gammaRE,
          N: chosen.forces.N,
          Mx: chosen.forces.Mx,
          My: chosen.forces.My,
          Vz: chosen.forces.Vz,
          Vy: chosen.forces.Vy,
          asRequired: maxNullable(outcomes.map((branch) => branch.outcome.asRequired)),
          asRequiredTotal: mergedAsRequiredTotal,
          asvRequired: mergedAsvRequired,
          rho: maxNullable(outcomes.map((branch) => branch.outcome.rho)),
          checks: merged.checks,
          dc: folded.dc,
          governingCheckId: folded.governingCheckId,
        })
        // 包络的最终配筋取合并后（两支最大值）的结果，不提前按支累计。
        if (mergedAsRequiredTotal !== null && Number.isFinite(mergedAsRequiredTotal)) {
          maxAsMm2 = Math.max(maxAsMm2, mergedAsRequiredTotal * 1e6)
        }
        if (mergedAsvRequired !== null && Number.isFinite(mergedAsvRequired)) {
          maxAsvPerM = Math.max(maxAsvPerM, mergedAsvRequired)
        }
        for (const check of merged.checks) {
          if (check.dc === null || !Number.isFinite(check.dc)) continue
          if (governing === null || check.dc > governing.dc) {
            const branchOutcome = outcomes.find(
              (outcome) => outcome.branch === check.envelopeBranch,
            )
            governing = governingOf(
              member.id,
              chosen.forces.station,
              chosen.forces.ratio,
              combinationName,
              chosenContext.seismic.hasSeismic,
              branchOutcome?.outcome.gammaRE ?? 1,
              check,
              'envelope',
              check.envelopeBranch,
            )
          }
        }
      }
      stationResults.push({
        station: record.station,
        ratio: record.ratio,
        combinations: combinationResults,
      })
    }
    const recommendation = recommendationsOf({ context, maxAsMm2, maxAsvPerM })
    const finalWarnings = [...context.warnings, ...recommendation.warnings]
    for (const failure of comboFailures) finalWarnings.push(failure)
    const rhoMin =
      context.role === 'beam'
        ? beamMinLongitudinalRatio(context.seismicGrade, context.concrete.ft, context.rebar.fy)
        : columnMinLongitudinalRatio({
            grade: context.seismicGrade,
            fyk: context.rebar.fyk,
            concreteGradeNumber: concreteGradeNumber(context.concrete.grade),
            structuralSystem: context.structuralSystem,
            highRise: context.highRise,
            steelIsHrb400: isHrb400(context.rebar.grade),
          })
    const rhoMax =
      context.role === 'beam'
        ? (beamMaxLongitudinalRatio(context.seismicGrade) ??
          (beamMaxAreaByXiB(
            alpha1Of(context.concrete.fcuK),
            context.concrete.fc,
            context.section.b,
            xiBOf(
              context.rebar.fy,
              context.rebar.Es,
              epsilonCuOf(context.concrete.fcuK),
              beta1Of(context.concrete.fcuK),
            ),
            context.section.h0,
            context.rebar.fy,
          ) /
            (context.section.b * context.section.h0)) *
            100)
        : columnMaxLongitudinalRatio(context.seismicGrade)
    members.push({
      memberId: member.id,
      name: context.name,
      ...(context.resolved.groupName === undefined ? {} : { groupName: context.resolved.groupName }),
      role: context.role,
      points: [
        [context.points[0][0], context.points[0][1], context.points[0][2]],
        [context.points[1][0], context.points[1][1], context.points[1][2]],
      ],
      sectionLabel: context.section.label,
      b: context.section.b,
      h: context.section.h,
      h0: context.section.h0,
      asMm: context.resolved.asMm,
      coverMm: context.resolved.coverMm,
      concreteGrade: context.concrete.grade,
      fc: context.concrete.fc,
      ft: context.concrete.ft,
      longitudinalGrade: context.rebar.grade,
      fy: context.rebar.fy,
      stirrupGrade: context.stirrup.grade,
      fyv: context.stirrup.fy,
      seismicGrade: context.seismicGrade,
      rhoMin,
      rhoMax,
      longitudinalBars: recommendation.longitudinalBars,
      stirrups: recommendation.stirrups,
      governing,
      stations: stationResults,
      warnings: finalWarnings,
    })
  }
  if (members.length === 0) {
    throw new ConcreteDesignError(
      '没有构件通过首版适用范围（全部被跳过）：' +
        skippedMembers.map((entry) => `构件 ${entry.memberId}：${entry.reason}`).join('；') +
        '。请修正材料/截面/beta/变截面等，或等后续版本实现。',
    )
  }
  const summary = summarize(members, requested.length, skippedMembers)
  const notes = [
    '规范依据：GB 50010-2010（2015年版）6.2.10（梁抗弯）、6.2.17（柱对称偏压）、' +
      '6.2.3/6.2.4（柱 P-δ 二阶效应 Cm-ηns）、6.2.21（双向偏压 Nikitin 近似）、' +
      '6.3.1/6.3.4/6.3.12（受剪）、6.2.6/6.2.7（α1/β1/ξb）、8.5.1（最小配筋率）、' +
      '9.2/9.3（梁柱构造）；GB 55008-2021 4.4.2/4.4.6/4.4.8/4.4.9（强制底线）；' +
      'GB/T 50011-2010（2024年版）6.3.3/6.3.4/6.3.6/6.3.7/6.3.8/6.3.9 与表 5.4.2（γRE）；' +
      'JGJ 3-2010 6.3.2/6.4.2/6.4.3/6.4.4/6.4.7（高层构造，首选项打开时）。',
    `求解结果绑定：inputHash=${run.inputHash}；结果只读当前工作台的最近一次成功求解，不重新求解。`,
    '设计参数存插件 sidecar（按文档 guid），基础文档 schema/版本未改；禁用本插件后基础建模/分析/结果不受影响。',
    'D/C 口径：需求/能力。正截面/斜截面用**首选项默认配筋率作为假定实配**，' +
      '因此 D/C>1 表示默认配筋率不够或截面不足；实际配筋以结果表所需 As/Asv-s 为准。' +
      '最小配筋率判据的能力也取假定实配，计算配筋低于 ρmin 时按 ρmin 控制并在 inputs.minGoverns 标记。' +
      '柱双向偏压（6.2.21）是**承载力复核**：D/C=NDesign/Nu，asRequired/asRequiredTotal 为 null，' +
      '不是 As 需求比；最小/最大配筋率仍按假定实配与限值比较。',
    '抗震调整：只在组合被识别为含地震作用且首选项「考虑抗震调整」打开时乘 γRE；' +
      '梁受弯 0.75、柱偏压（轴压比<0.15）0.75/（≥0.15）0.80、受剪 0.85（GB/T 50011-2010 表 5.4.2）。',
    '首版范围：矩形梁/矩形柱，单筋梁抗弯、对称配筋柱偏心受压、矩形截面受剪（柱含强/弱轴双向受剪）、' +
      '最小/最大配筋率、直径/间距、抗震等级调整；柱双向偏压按 6.2.21 做承载力复核；' +
      '柱构件级 P-δ 按 6.2.3/6.2.4 的 Cm-ηns 放大设计弯矩；' +
      '梁轴力只允许小值（>0.1fcA 的拉力显式跳过）。',
    '柱二阶效应：同一主轴方向同时满足 μ≤0.9、M1/M2≤0.9 且 lc/i≤34−12(M1/M2) 时不放大；' +
      '否则按 6.2.4 对强轴/弱轴分别计算 Cm·ηns 并乘到 Mx/My 上，放大系数与一阶内力写入 ' +
      '6.2.17/6.2.21 判据的 inputs.secondOrder；轴压力、轴压比仍用未放大的 N。' +
      '包络组合 M1/M2 不唯一，按最不利单曲率 +1、各支最大压力与最不利端弯矩保守计算。',
    '柱双向偏压：按 6.2.21 的 Nu=1/(1/Nux+1/Nuy−1/Nu0) 以假定实配 As 复核，' +
      'Nu0=fc·A+fy·As,total（6.2.15 取等号，不计 φ 与 0.9），Nux/Nuy 按 6.2.17 在固定 e0 下反算；' +
      '不反算所需 As（asRequired/asRequiredTotal=null）。',
    '未验算项（显式不适用）：圆形/型钢混凝土/预应力/组合截面、T/I 形、梁双向受弯/双向受剪、' +
      '柱双向偏拉、体系侧移二阶效应（P-Δ，附录 B）、节点/锚固、' +
      '抗扭/抗冲切/局部受压、疲劳、裂缝/挠度、板/墙/基础、非线性分析。',
    '保护层下限按一类环境梁柱 20mm 取值（首版不采集环境类别）；实际工程应按 GB 50010-2010 表 8.2.1 核对。' +
      '角柱/框支柱未识别，柱最小配筋率按中柱/边柱取值。',
    '受剪：梁按一般受弯构件 αcv=0.7（集中荷载独立梁的 1.75/(λ+1) 未单独识别，0.7 对 λ≥1.5 偏安全）；' +
      '柱按 6.3.12，强轴用 (b,h0)、弱轴用 (h,b−as)，λ 分别取对应方向 M/(V·h0) 并夹到 1–3、N 取 ≤0.3fcA；' +
      '同配箍筋取两方向较大 Asv/s，6.3.1 受剪截面限制取两方向更严者。',
    ...(envelopeCombinationNames.length === 0
      ? []
      : [
          '包络组合（ADR-0075）：' +
            envelopeCombinationNames.map((name) => `「${name}」`).join('、') +
            ' 是含反应谱的 linear-add 逐分量 S±R 包络（ADR-0076）。本插件在原始 12 元组上拆 ' +
            'S=(min+max)/2、R=(max-min)/2，只对静力均值 S 做跨内平衡采样与闭合检查，' +
            '再叠加非负幅值 R 形成 N∈{S_N−R_N, S_N+R_N} 的控制角点（弯矩/剪力取 |S|+R），' +
            '逐站/逐判据取更不利的一支（失败 > 跳过 > 通过；同档取较大 D/C），所需 As / Asv-s 取合并后的最大值；' +
            '柱二阶效应在包络下按最不利 M1/M2=+1、各支最大压力与最不利端弯矩保守计算，' +
            '系数与一阶项写入判据 inputs.secondOrder，不再整条跳过；' +
            '任一支配置缺失时整条组合显式跳过并写入 warnings，不补零、不拿另一支顶替。' +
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
        member.stations.some((station) =>
          station.combinations.some((combination) => combination.combination === name),
        ),
      ),
    ),
    systemChecks: systemChecks(),
    notes,
  }
}

/** 构件摘要（`GET /api/concrete/state` 用；不依赖求解结果）。 */
export function memberSummaries(
  document: ProjectDocumentV8,
  state: ConcreteSidecar,
): readonly ConcreteMemberSummary[] {
  const result: ConcreteMemberSummary[] = []
  const index = indexDocument(document)
  const coords = jointCoordinatesOf(document)
  for (const member of document.members) {
    if (member.kind !== 'frame') continue
    const documentSection = findFrameSection(index, member)
    const documentRect = rectSpecOfSection(documentSection)
    const resolved = resolveMemberDesign(
      member.id,
      state.preferences,
      state.groups,
      state.memberOverrides,
      documentRect,
    )
    const material = findMaterial(index, member)
    result.push({
      id: member.id,
      name: member.name ?? `构件 ${member.id}`,
      kind: member.kind,
      sectionName: documentSection?.name ?? null,
      materialName: material?.name ?? null,
      length: lengthOfPoints(memberEndPointsOf(coords, member)) ?? 0,
      ...(resolved.groupId === undefined ? {} : { groupId: resolved.groupId }),
      ...(resolved.groupName === undefined ? {} : { groupName: resolved.groupName }),
    })
  }
  return result.sort((a, b) => a.id - b.id)
}

/** 供服务层判断结果是否过期：结果 inputHash 与当前求解是否一致。 */
export function inputHashOf(analysis: ConcreteAnalysisPort): string | undefined {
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
