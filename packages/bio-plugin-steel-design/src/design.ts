/**
 * 设计站编排：**读结构模型 + 分析结果 + 组合 → 逐构件/逐站/逐组合验算**。
 *
 * ## 只读公开结果，不求解
 *
 * 本模块接收一个窄接口 {@link SteelAnalysisPort}（由插件在 `ctx.structAnalysis`
 * 上取 document/result/derivedModel），**不调用 `run()`**：
 * 运行验算只能由用户点 Ribbon 按钮触发（HTTP `/api/steel/run`），AI 工具
 * 不暴露本入口（任务硬约束）。
 *
 * ## 结果绑定
 *
 * 结果与 `AnalysisRun.inputHash` 绑定：文档/荷载/组合一变，`analysis.result()`
 * 会返回 `undefined`（工作台的过期判定），本模块随即抛可操作错误。不拿旧结果
 * 凑合——这正是 ADR-0017 §一 禁止的「过期结果冒充有效」。
 *
 * ## 首版范围（入口显式拒绝，不静默近似）
 *
 *  - 只做 `kind === 'frame'` 的构件；
 *  - 只做双轴对称截面（H / 箱形 / 方管 / 圆管），`beta ≠ 0`、变截面（taper）、
 *    单轴对称、显式 S5 截面、非钢材料、未知牌号一律整根跳过并给原因；自动分类
 *    S5 的轴心角色仍按第 7 章验算（见 evaluateBranch），不短接；
 *  - 节点/连接、抗剪/抗扭/疲劳/冷弯/二阶/性能化不在本模块（见 `checks.ts` 文件头）。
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

import { classifySection } from './classification.ts'
import type { SectionClassification } from './classification.ts'
import {
  driftNotice,
  momentFactorsOf,
  runChecksForStation,
} from './checks.ts'
import type { CheckContext, CheckMember, MomentFactorSet, StationForces as CheckStationForces } from './checks.ts'
import { epsilonK, formatThicknessRange, steelStrength, STEEL_ELASTIC_MODULUS, STEEL_STRENGTH_SOURCE } from './materials.ts'
import type { SteelStrength } from './materials.ts'
import { normalizeSteelGrade, resolveMemberDesign } from './preferences.ts'
import { computeDesignSection, isSectionFailure, sectionSpecOfDocument } from './sections.ts'
import type { DesignSectionGeometry } from './sections.ts'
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
  CheckStatus,
  CombinationGoverningCheck,
  DesignFields,
  DesignSectionShape,
  GoverningCheck,
  MemberRole,
  MemberRoleChoice,
  SectionClass,
  SkippedMember,
  StabilityCurve,
  SteelDesignResult,
  SteelDesignResultOverview,
  SteelDesignSummary,
  SteelMemberResult,
  SteelResultMemberOverview,
  SteelSectionSpec,
  StationCombinationResult,
  SteelCheckResult,
  SteelStationResult,
  SteelSidecar,
} from './types.ts'

/** `analysis.result()` 的最小结构（不 import workbench 的类型，保持解耦）。 */
export interface SteelAnalysisRun {
  readonly inputHash: string
  readonly result: SolveResult
}

/** 派生模型的最小结构。 */
export interface SteelDerivedModel {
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
export interface SteelAnalysisPort {
  document(): ProjectDocumentV8
  result(): SteelAnalysisRun | undefined
  /** 按需合成当前组合后的临时结果；缺省时退回 `result()`（旧宿主/测试替身）。 */
  resultWithCombinations?(): SteelAnalysisRun | undefined
  derivedModel(): SteelDerivedModel | undefined
}

/** 一次验算的可选参数。 */
export interface RunDesignOptions {
  /** 只验算这些构件（缺省 = 全部 frame 构件）。 */
  readonly memberIds?: readonly number[]
  /** 只验算这些组合（缺省 = 文档全部组合）。 */
  readonly combinationNames?: readonly string[]
  /**
   * 显式确认超出默认范围的**全量运行**（B-13）。
   *
   * 默认请求在「构件数 × 组合数」超过 {@link STEEL_DEFAULT_MAX_SCOPE_UNITS}
   * 时返回可操作的 413，而不是硬算到 OOM。只有用户明确要求全量时才传 true。
   */
  readonly allowLarge?: boolean
}

/** 验算入口失败：可操作错误。 */
export class SteelDesignError extends Error {
  override readonly name = 'SteelDesignError'
}

/**
 * 默认范围上限：**站 × 组合**（B-13，审计修订）。
 *
 * 只有构件数×组合数不够——每根构件沿杆长有多个站位（默认每单元 7 站），
 * 真正的结果行数是 Σ(构件站数) × 组合数。4277 根 × 45 组合 × 约 7 站
 * ≈ 135 万，远超该值；默认 Ribbon 必须引导用户选择构件或分批组合，而不是
 * 让一次点击阻塞主线程、占用数 GB 内存。
 * 这个上限是**输入规模**的上限，不是按结果字节猜的；它不禁止显式全量。
 */
export const STEEL_DEFAULT_MAX_SCOPE_UNITS = 500_000

/** 每个 frame3d 单元的默认采样站数（端部 + 5 内点；与 stations.ts 一致）。 */
const STATIONS_PER_ELEMENT = 7

/** 范围超限：HTTP 映射 413，带可操作的收窄方式。 */
export class SteelDesignScopeError extends SteelDesignError {
  readonly code = 'steel-scope-too-large'
  readonly status = 413
}

/** 越界哨兵判定（B-14）：非有限或 ≥1e12 的 D/C 不参与 maxDc。 */
export function isOutOfDomainDc(value: number | null | undefined): boolean {
  return typeof value === 'number' && (!Number.isFinite(value) || value >= 1e12)
}

/** 单构件上下文（与组合无关）。 */
interface MemberContext {
  readonly member: DocumentMemberV8
  /** 两端点（米）；由 v7 的 `member.joints` + `joints[].coords` 解析一次。 */
  readonly points: readonly [Point3, Point3]
  readonly name: string
  readonly role: MemberRole
  /** 覆盖字段原始取值（auto / 显式），供自动判定与提示。 */
  readonly roleChoice: MemberRoleChoice
  readonly section: DesignSectionGeometry
  readonly strength: SteelStrength
  readonly gradeName: string
  readonly elasticModulus: number
  readonly resolved: ReturnType<typeof resolveMemberDesign>
  readonly l0x: number
  readonly l0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly curveX: StabilityCurve
  readonly curveY: StabilityCurve
  readonly highRise: boolean
  readonly warnings: string[]
}

/** 组合的端力表：elementId → 12 元组。 */
type EndForceTable = ReadonlyMap<number, ArrayLike<number>>

const SECTION_ORDER: readonly SectionClass[] = ['S1', 'S2', 'S3', 'S4', 'S5']

function worseClass(a: SectionClass, b: SectionClass): SectionClass {
  return SECTION_ORDER.indexOf(a) >= SECTION_ORDER.indexOf(b) ? a : b
}

function defaultCurves(
  shape: DesignSectionShape,
  geometry: DesignSectionGeometry,
  warnings: string[],
): { readonly x: StabilityCurve; readonly y: StabilityCurve } {
  if (shape === 'tee' || shape === 'channel' || shape === 'angle' || shape === 'zed') {
    // 调用方（prepareMember）已在解析截面后显式跳过这四种形状；走到这里说明
    // 校验顺序被改坏了。宁可抛错，也不按 H 形默认曲线给一个看似正常的 D/C。
    throw new Error(
      `内部错误：截面形状 ${JSON.stringify(shape)} 不在双轴对称稳定曲线适用范围，` +
        '应在 prepareMember 里被显式跳过。请报告这个缺陷。',
    )
  }
  if (shape === 'ring') return { x: 'a', y: 'a' }
  if (shape === 'box') {
    // GB 50017-2017 表 7.2.1-2：焊接箱形截面壁板宽厚比 >20 → b 类；≤20 → c 类。
    const wide = Math.max(geometry.flangeRatio ?? 0, geometry.webRatio ?? 0) > 20
    warnings.push(
      wide
        ? '稳定曲线默认 b 类（箱形壁板宽厚比 >20，GB 50017-2017 表 7.2.1-2）；请按实际焊接/轧制工艺核对'
        : '稳定曲线默认 c 类（箱形壁板宽厚比 ≤20，GB 50017-2017 表 7.2.1-2）；请按实际工艺核对',
    )
    return wide ? { x: 'b', y: 'b' } : { x: 'c', y: 'c' }
  }
  warnings.push(
    'H 型钢稳定曲线默认强轴 b、弱轴 c（GB 50017-2017 表 7.2.1：焊接/轧制与翼缘切边方式不同会变 a/b/c/d）；' +
      '请在首选项或构件覆盖项里按实际工艺核对',
  )
  return { x: 'b', y: 'c' }
}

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

/**
 * 文档级索引：截面 / 材料按 id 只建一次。
 *
 * 验算入口原先是「每构件 `document.frameSections.find` / `materials.find`」，
 * 10k 构件时是 10⁸ 次比较的 O(N²) 扫描——与内力/判据无关的纯查找开销。
 * 重复 id 时保留**第一个**，与 `Array.prototype.find` 的语义逐位一致。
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

function lengthOfPoints(points: readonly [Point3, Point3] | undefined): number | undefined {
  if (points === undefined) return undefined
  const [a, b] = points
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return Number.isFinite(length) && length > 0 ? length : undefined
}

function lengthOf(coords: JointCoordinates, member: DocumentMemberV8): number | undefined {
  return lengthOfPoints(memberEndPointsOf(coords, member))
}

function geometryRoleOf(points: readonly [Point3, Point3] | undefined): 'column' | 'beam' {
  if (points === undefined) return 'beam'
  const [a, b] = points
  const dz = Math.abs(b[2] - a[2])
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  return length > 0 && dz / length >= 0.9 ? 'column' : 'beam'
}

/** 构件是否明显斜向（可能是桁架腹杆/支撑）——用于给自动角色提示。 */
function isDiagonal(points: readonly [Point3, Point3] | undefined): boolean {
  if (points === undefined) return false
  const [a, b] = points
  const dz = Math.abs(b[2] - a[2])
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  if (!(length > 0)) return false
  const ratio = dz / length
  return ratio > 0.2 && ratio < 0.9
}

/** 截面解析结果（缓存里也只存这一份只读数据）。 */
type SectionResolution =
  | { readonly ok: true; readonly section: DesignSectionGeometry }
  | { readonly ok: false; readonly reason: string }

/**
 * 设计截面缓存：同一 `{shape, params}` 只算一次几何特性。
 *
 * `computeDesignSection` 对 H 型钢要按 2000 条切片算塑性模量
 * （`section-shapes.ts` 的 `plasticModulusBySlices`）——同一份截面被 10k 根
 * 构件复用时，逐构件重算会占掉将近一半的验算时间。键由 `shape + 全参数`
 * 规范化得到，返回的对象只读且不随构件变化。
 */
type SectionCache = Map<string, SectionResolution>

function sectionSpecKey(spec: { readonly shape: string; readonly params: Readonly<Record<string, number>> }): string {
  const params = Object.entries(spec.params)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('&')
  return `${spec.shape}|${params}`
}

/** 由文档截面 / 覆盖截面解析设计截面（带缓存）。 */
function resolveSection(
  documentSection: DocumentFrameSection | undefined,
  override: SteelSectionSpec | null,
  cache: SectionCache,
): SectionResolution {
  if (override === null && documentSection === undefined) {
    return {
      ok: false,
      reason:
        '构件没有引用框架截面（sectionId 缺失或指向不存在的截面），覆盖项也没有指定设计截面；' +
        '请先指定截面，或在钢结构设计组的「设计截面」覆盖项里给出。',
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

/** 解析材料 → 牌号、fy/f、E。 */
function resolveSteel(
  material: StructMaterial | undefined,
): { readonly ok: true; readonly strength: SteelStrength; readonly grade: string; readonly E: number; readonly warnings: readonly string[] } | { readonly ok: false; readonly reason: string } {
  if (material === undefined) {
    return {
      ok: false,
      reason: '构件引用的截面不存在或其 parts 没有可解析的材料；v8 的材料由截面 parts 承载（构件没有 materialId）。请先给截面指定钢结构材料。',
    }
  }
  if (material.kind !== 'steel') {
    return {
      ok: false,
      reason:
        `材料「${material.name}」的类型是 ${JSON.stringify(material.kind)}，不是 steel；` +
        'GB 50017-2017 压弯/拉弯验算只适用于钢结构构件。混凝土构件请用混凝土规范插件。',
    }
  }
  // v8 材料对象有独立的 grade（ADR-0059 §1）；不从材料名解析牌号。
  const grade = typeof material.grade === 'string' ? normalizeSteelGrade(material.grade) : undefined
  if (grade === undefined) {
    return {
      ok: false,
      reason:
        `材料「${material.name}」没有首版支持的钢材牌号（grade）：` +
        '首版只收录 Q235 / Q355 / Q390 / Q420（可写 Q355B 这类质量等级后缀）。' +
        'v8 材料请把牌号写进 `grade` 字段；Q345 旧牌号请改为 Q355' +
        '（GB/T 1591-2018 已取代；fy 差 10 MPa 不能猜）。',
    }
  }
  const warnings: string[] = []
  // 设计截面尚未解析，厚度未知；这里先查 ≤16 mm 档，真正强度在构件入口按
  // 设计截面厚度重查。为了让 resolveSteel 自洽，调用方会再调 steelStrength。
  const first = steelStrength(grade, 16)
  if (first === undefined) {
    return { ok: false, reason: `牌号 ${grade} 在表 4.4.1 里查不到` }
  }
  // v8 的 elastic.E 是 kPa；设计内部一律 Pa。
  const rawE = typeof material.elastic?.E === 'number' ? material.elastic.E * 1000 : Number.NaN
  const E =
    Number.isFinite(rawE) && rawE > 0
      ? rawE
      : (warnings.push(`材料「${material.name}」缺有效 elastic.E，按 GB 50017-2017 表 4.4.2 取 2.06e11 Pa`),
        STEEL_ELASTIC_MODULUS)
  return { ok: true, strength: first, grade, E, warnings }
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
 * 原实现每次取端力都用 `model.elements.find` + 两次 `model.nodes.find`，并且
 * `frameAxes` 也每组合重算一遍——同一根构件、同一单元在不同组合下几何完全
 * 相同。按单元 id 建映射（重复 id 保留第一个，同 `Array.find`）后只算一次。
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
      reason: `单元 ${elementId} 有 ${element.nodes.length} 个结点；钢结构设计首版只支持两结点 frame3d 单元`,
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

/** 由站应力状态判定截面等级。 */
function classificationAt(
  shape: DesignSectionShape,
  role: MemberRole,
  section: DesignSectionGeometry,
  strength: SteelStrength,
  forces: CheckStationForces,
): SectionClassification | { readonly error: string } {
  const ek = epsilonK(strength.fy)
  const bending = Math.abs(forces.Mx) / section.Wx + Math.abs(forces.My) / section.Wy
  const axial = -forces.N / section.A
  const sigmaMax = axial + bending
  const sigmaMin = axial - bending
  return classifySection({
    shape,
    // 表 3.5.1 只区分「压弯柱 / 受弯梁」；轴心角色按柱（受压为主）的
    // 板件限值分类，不拿梁的限值放宽容许宽厚比。
    role: role === 'beam' ? 'beam' : 'column',
    ...(section.flangeRatio === undefined ? {} : { flangeRatio: section.flangeRatio }),
    ...(section.webRatio === undefined ? {} : { webRatio: section.webRatio }),
    ...(section.diameterRatio === undefined ? {} : { diameterRatio: section.diameterRatio }),
    epsilonK: ek,
    stress: { sigmaMax, sigmaMin },
  })
}

function isClassificationError(
  value: SectionClassification | { readonly error: string },
): value is { readonly error: string } {
  return 'error' in value
}

/** 构造站级 CheckMember（截面分类随站变化；其余字段复用）。 */
function checkMemberAt(
  context: MemberContext,
  sectionClass: SectionClass,
): CheckMember {
  return {
    memberId: context.member.id,
    name: context.name,
    role: context.role,
    shape: context.section.shape,
    section: context.section,
    grade: context.gradeName,
    strength: context.strength,
    elasticModulus: context.elasticModulus,
    sectionClass,
    curveX: context.curveX,
    curveY: context.curveY,
    Kx: context.resolved.Kx,
    Ky: context.resolved.Ky,
    L0x: context.l0x,
    L0y: context.l0y,
    lambdaX: context.lambdaX,
    lambdaY: context.lambdaY,
    Cb: context.resolved.Cb,
    betaMx: context.resolved.betaMx,
    betaMy: context.resolved.betaMy,
    betaT: context.resolved.betaT,
    seismicGrade: context.resolved.seismicGrade,
    dcLimit: context.resolved.dcLimit,
    highRise: context.highRise,
    length: lengthOfPoints(context.points) ?? 0,
  }
}

/**
 * ADR-0076 §1.3：包络组合下 βmx / βmy / βtx / βty 依赖端弯矩比，
 * 而 min/max 支不是单一受力状态，不能拿非平衡分支反推 β。
 * 这里按最不利取值 1.0（用户覆盖值优先）；有跨间荷载时 8.2.1-7 的 β < 1
 * 也不再据非平衡端弯矩取更小值，宁可保守。
 */
function conservativeEnvelopeMomentFactors(context: MemberContext): MomentFactorSet {
  const betaMx = context.resolved.betaMx ?? 1
  const betaMy = context.resolved.betaMy ?? 1
  const betaT = context.resolved.betaT ?? 1
  return {
    mx: betaMx,
    my: betaMy,
    tx: betaT,
    ty: betaT,
    source:
      '包络组合（S±R）：βmx/βmy/βtx/βty 取保守值 1.0（用户覆盖值优先）；' +
      '不从非平衡 min/max 分支的端弯矩比反推',
  }
}

/** 单构件入口检查：任何不满足范围的项都返回原因（整根跳过）。 */
function prepareMember(
  index: DocumentIndex,
  coords: JointCoordinates,
  member: DocumentMemberV8,
  state: SteelSidecar,
  warnings: string[],
  highRise: boolean,
  sectionCache: SectionCache,
): { readonly ok: true; readonly context: MemberContext } | { readonly ok: false; readonly reason: string } {
  if (member.kind !== 'frame') {
    return { ok: false, reason: `构件 ${member.id} 不是框架构件（kind=${member.kind}），钢结构设计只做一维框架构件` }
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
        '与局部端力的投影关系，无法给出可信的 Mx/My。请把 beta 改回 0，或等后续版本支持斜主轴投影。',
    }
  }
  if (member.taper !== undefined) {
    return {
      ok: false,
      reason: `构件 ${member.id} 是变截面（taper）：首版不验算变截面构件的压弯稳定（截面属性沿杆长变化）。`,
    }
  }
  const length = lengthOfPoints(points)
  if (length === undefined) {
    return { ok: false, reason: `构件 ${member.id} 的几何长度非法（两端重合或坐标非有限）` }
  }
  const resolved = resolveMemberDesign(member.id, state.preferences, state.groups, state.memberOverrides)
  const documentSection = findFrameSection(index, member)
  const sectionResult = resolveSection(documentSection, resolved.designSection, sectionCache)
  if (!sectionResult.ok) return { ok: false, reason: `构件 ${member.id}：${sectionResult.reason}` }
  if (sectionResult.section.sectionForm !== 'doubly-symmetric') {
    return {
      ok: false,
      reason:
        `构件 ${member.id}：设计截面「${sectionResult.section.label}」的形状 ${JSON.stringify(
          sectionResult.section.shape,
        )} 是` +
        (sectionResult.section.sectionForm === 'single-symmetric' ? '单轴对称' : '无对称轴（斜主轴）') +
        '截面。GB 50017-2017 首版的截面分类（表 3.5.1）、压弯稳定（8.2.5）与抗震构造宽厚比（8.3.2）' +
        '只对双轴对称截面（H / 箱形 / 圆管）实现；本插件显式跳过，不按 H 形公式凑一个 D/C。' +
        '（不等翼缘的 H 型钢也会按真实上下翼缘算几何特性后在此显式跳过，不会用上翼缘冒充全截面。）' +
        '请用覆盖项改选双轴对称设计截面，或等单轴对称补充验算（8.2.1-4）落地。',
    }
  }
  const material = findMaterial(index, member)
  const steel = resolveSteel(material)
  if (!steel.ok) return { ok: false, reason: `构件 ${member.id}：${steel.reason}` }
  warnings.push(...steel.warnings)
  const strength = steelStrength(steel.strength.grade, sectionResult.section.thicknessMm)
  if (strength === undefined) {
    return {
      ok: false,
      reason:
        `构件 ${member.id}：设计截面厚度 ${sectionResult.section.thicknessMm.toFixed(2)} mm 超出 ` +
        `GB 50017-2017 表 4.4.1 的范围（${formatThicknessRange(steel.strength.thicknessRange)} 等档位）。`,
    }
  }
  if (resolved.sectionClass === 'S5') {
    return {
      ok: false,
      reason:
        `构件 ${member.id}：覆盖项指定截面分类 S5。S5 需按 GB 50017-2017 8.4.2 有效截面法计算，` +
        '首版未实现；请改用 S1–S4 截面，或等后续版本。',
    }
  }
  const roleChoice: MemberRoleChoice = resolved.memberRole
  const geometryRole = geometryRoleOf(points)
  const role: MemberRole = roleChoice === 'auto' ? geometryRole : roleChoice
  if (roleChoice === 'auto' && role === 'beam' && isDiagonal(points)) {
    warnings.push(
      '斜向构件按梁（第 8 章压弯）验算；若它是桁架腹杆/支撑，请在构件覆盖项或设计组把 memberRole ' +
        '设为 brace/chord，否则会套用梁的侧向稳定与抗震构造公式（B-14）。',
    )
  }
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
  const defaults = defaultCurves(sectionResult.section.shape, sectionResult.section, warnings)
  const curveX = resolved.stabilityCurveX === 'auto' ? defaults.x : resolved.stabilityCurveX
  const curveY = resolved.stabilityCurveY === 'auto' ? defaults.y : resolved.stabilityCurveY
  if (highRise) warnings.push('高层开关已打开：追加 JGJ 99-2015 柱长细比与层间位移提示（层间位移首版 skipped）')
  return {
    ok: true,
    context: {
      member,
      points,
      name: member.name ?? `构件 ${member.id}`,
      role,
      roleChoice,
      section: sectionResult.section,
      strength,
      gradeName: steel.grade,
      elasticModulus: steel.E,
      resolved: { ...resolved, seismicGrade: resolved.seismicGrade },
      l0x,
      l0y,
      lambdaX,
      lambdaY,
      curveX,
      curveY,
      highRise,
      warnings,
    },
  }
}

/** 一个构件的站记录（在组合循环里累积）。 */
interface StationForceRecord extends CheckStationForces {
  /** 扭矩只做计算过程展示，不参与首版 GB 50017 承载力判据。 */
  readonly T: number
}

interface StationRecord {
  readonly station: number
  readonly ratio: number
  readonly byCombination: Map<string, StationForceRecord>
}

/** 组合上下文。 */
interface CombinationContext {
  readonly beta: MomentFactorSet
  readonly hasSpanLoad: boolean
  readonly seismic: { readonly hasSeismic: boolean; readonly basis: readonly string[] }
  /** 组合的整根警告（采样失败原因等）。 */
  readonly warnings: readonly string[]
}

/** ADR-0075：含反应谱包络组合里的来源分支。 */
type EnvelopeBranchName = 'min' | 'max'

/**
 * 一次组合验算的输入来源：普通组合一条；包络组合 min/max 两条。
 *
 * `key` 是内部结果键：普通组合就是组合名；包络分支用 `组合名\u0000min|max`，
 * 避免同一站上两支互相覆盖。对外输出仍只按组合名出一条（取最不利）。
 */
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

/** 一个组合的一支采样结果（全部算完才提交，避免半支成功污染站记录）。 */
interface SteelBranchSampling {
  readonly evaluation: CombinationEvaluation
  readonly elementSamples: {
    readonly elementId: number
    readonly sample: Extract<SamplingOutcome, { ok: true }>
    readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
    readonly length: number
  }[]
  readonly first: { readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces } }
  readonly last: { readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces } }
  readonly hasSpanLoad: boolean
  readonly beta: MomentFactorSet
}

/** 一个站、一支（普通组合或包络的一支）的验算结果。 */
interface SteelBranchOutcome {
  readonly branch: EnvelopeBranchName | undefined
  readonly forces: StationForceRecord
  readonly checks: readonly SteelCheckResult[]
  readonly gammaRE: number
  readonly dc: number | null
  readonly governingCheckId: string | null
  /** 该支因分类错误 / S5 只有一条显式跳过，不能拿另一支的通过结论顶替。 */
  readonly shortCircuit: boolean
}

function branchSuffix(branch: EnvelopeBranchName | undefined): string {
  return branch === undefined ? '' : `（${branch} 支）`
}

/** 结果「更不利」的确定性排序：失败 > 跳过 > 通过；同档取较大 D/C。 */
function checkSeverity(status: CheckStatus): number {
  return status === 'fail' ? 2 : status === 'skipped' ? 1 : 0
}

function chooseWorseCheck(
  candidates: readonly { readonly branch: EnvelopeBranchName; readonly check: SteelCheckResult }[],
): { readonly branch: EnvelopeBranchName; readonly check: SteelCheckResult } {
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
  check: SteelCheckResult,
  name: string,
  branch: EnvelopeBranchName,
  candidates: readonly {
    readonly branch: EnvelopeBranchName
    readonly check: SteelCheckResult
    readonly forces: StationForceRecord
  }[],
): SteelCheckResult {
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
 *
 * 某一支短路（S5 / 分类错误）时，只保留该支的显式跳过结论；不拿另一支的
 * 通过结论补位。两支判据 id 集合不同（例如一支受拉、一支受压）时取并集，
 * 各判据保留其实际算过的那一支。
 */
function mergeEnvelopeChecks(
  name: string,
  outcomes: readonly SteelBranchOutcome[],
): {
  readonly checks: readonly SteelCheckResult[]
  readonly governing: SteelBranchOutcome & { readonly branch: EnvelopeBranchName }
} {
  const envelopeOutcomes = outcomes.filter(
    (outcome): outcome is SteelBranchOutcome & { readonly branch: EnvelopeBranchName } =>
      outcome.branch !== undefined,
  )
  if (envelopeOutcomes.length === 0) {
    // 只有包络组合会调用本函数；走到这里说明调用方破坏了契约。
    throw new Error(`组合「${name}」没有 min/max 分支：无法按包络合并。`)
  }
  // 控制支按「失败 > 跳过 > 通过」的整体严重度选择；同档取 D/C 较大的一支，
  // 并列取先出现的 min（确定性）。不能只看 D/C：一支被短路（如 S5 显式跳过、
  // D/C 为 null）而另一支通过时，跳过支才是主导支，不能用通过支顶替其结论。
  const outcomeSeverity = (outcome: SteelBranchOutcome): number => {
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
    if (
      (candidate.dc ?? Number.NEGATIVE_INFINITY) > (governing.dc ?? Number.NEGATIVE_INFINITY)
    ) {
      governing = candidate
    }
  }
  // 两支的判据都保留（取并集）：一支短路/跳过时，另一支的失败或通过仍然真实，
  // 不能因为保留跳过结论就把失败结论丢掉。
  const contributing = envelopeOutcomes
  const order: string[] = []
  const groups = new Map<
    string,
    {
      readonly branch: EnvelopeBranchName
      readonly check: SteelCheckResult
      readonly forces: StationForceRecord
    }[]
  >()
  for (const outcome of contributing) {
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

/** 汇总累加器：按构件逐根累加，避免先保留全部完整结果再汇总（B-13）。 */
interface SummaryAccumulator {
  readonly combinationCount: number
  stationCount: number
  checkCount: number
  passCount: number
  failCount: number
  skipCount: number
  outOfDomainCount: number
  memberCount: number
  checkedMemberCount: number
  passedMemberCount: number
  failedMemberCount: number
  maxDc: number | null
  maxDcMemberId: number | null
  maxDcCombination: string | null
}

function createSummaryAccumulator(combinationCount: number): SummaryAccumulator {
  return {
    combinationCount,
    stationCount: 0,
    checkCount: 0,
    passCount: 0,
    failCount: 0,
    skipCount: 0,
    outOfDomainCount: 0,
    memberCount: 0,
    checkedMemberCount: 0,
    passedMemberCount: 0,
    failedMemberCount: 0,
    maxDc: null,
    maxDcMemberId: null,
    maxDcCombination: null,
  }
}

/** 累加一根完整构件结果（**必须在折叠成紧凑结果之前**调用，才看得到全部判据）。 */
function accumulateMemberSummary(acc: SummaryAccumulator, member: SteelMemberResult): void {
  acc.memberCount += 1
  let failedMember = false
  for (const station of member.stations) {
    acc.stationCount += 1
    for (const combination of station.combinations) {
      for (const check of combination.checks) {
        acc.checkCount += 1
        if (check.status === 'pass') acc.passCount += 1
        else if (check.status === 'fail') {
          acc.failCount += 1
          failedMember = true
        } else acc.skipCount += 1
        // 越界哨兵（Number.MAX_VALUE / Infinity / 非有限）不参与 maxDc，
        // 单独计数（B-14）。显式 outOfDomain 的跳过判据也计入。
        if (check.outOfDomain === true || isOutOfDomainDc(check.dc)) {
          acc.outOfDomainCount += 1
          continue
        }
        if (check.dc !== null && Number.isFinite(check.dc)) {
          if (acc.maxDc === null || check.dc > acc.maxDc) {
            acc.maxDc = check.dc
            acc.maxDcMemberId = member.memberId
            acc.maxDcCombination = combination.combination
          }
        }
      }
    }
  }
  if (member.governing !== null) acc.checkedMemberCount += 1
  if (failedMember) acc.failedMemberCount += 1
  else if (member.governing !== null) acc.passedMemberCount += 1
}

function finishSummary(acc: SummaryAccumulator): SteelDesignSummary {
  return {
    memberCount: acc.memberCount,
    checkedMemberCount: acc.checkedMemberCount,
    passedMemberCount: acc.passedMemberCount,
    failedMemberCount: acc.failedMemberCount,
    failedCheckEntryCount: acc.failCount,
    stationCount: acc.stationCount,
    combinationCount: acc.combinationCount,
    checkCount: acc.checkCount,
    passCount: acc.passCount,
    failCount: acc.failCount,
    skipCount: acc.skipCount,
    outOfDomainCount: acc.outOfDomainCount,
    maxDc: acc.maxDc,
    maxDcMemberId: acc.maxDcMemberId,
    maxDcCombination: acc.maxDcCombination,
  }
}

/** 对完整构件列表求汇总（测试与需要一次性汇总的调用方使用）。 */
export function summarizeMemberResults(
  members: readonly SteelMemberResult[],
  combinationCount: number,
): SteelDesignSummary {
  const acc = createSummaryAccumulator(combinationCount)
  for (const member of members) accumulateMemberSummary(acc, member)
  return finishSummary(acc)
}

/** 紧凑结果共享的空判据数组（避免为每行分配一个空数组）。 */
const EMPTY_CHECKS: readonly SteelCheckResult[] = Object.freeze([])

/** 从完整组合记录里取出控制判据摘要（与查询的「最大有限 D/C」同口径）。 */
function governingCheckOfCombination(
  combination: StationCombinationResult,
): CombinationGoverningCheck | undefined {
  let best: SteelCheckResult | undefined
  for (const check of combination.checks) {
    if (typeof check.dc !== 'number' || !Number.isFinite(check.dc)) continue
    if (best === undefined || (best.dc !== null && check.dc > (best.dc ?? Number.NEGATIVE_INFINITY))) {
      best = check
    }
  }
  if (best === undefined) return undefined
  return {
    id: best.id,
    label: best.label,
    provision: best.provision,
    status: best.status,
    dc: best.dc,
  }
}

/**
 * 把一根完整构件结果折叠成紧凑结果（B-13）。
 *
 * 去掉每个站×组合的全部判据对象与 `inputs`（数 GB 的来源），只保留：
 *  - 构件元数据 / 控制项；
 *  - 站×组合的内力、D/C、控制判据摘要。
 *
 * `/api/steel/query` 的结果表、`/api/steel/report` 都只依赖这些字段；
 * 逐判据明细由 `/api/steel/detail` 按单根构件重算（见 service.ts）。
 */
function compactMember(member: SteelMemberResult): SteelMemberResult {
  return {
    ...member,
    stations: member.stations.map((station) => ({
      ...station,
      combinations: station.combinations.map((combination) => {
        const governing = governingCheckOfCombination(combination)
        return {
          ...combination,
          checks: EMPTY_CHECKS,
          ...(governing === undefined ? {} : { governingCheck: governing }),
        }
      }),
    })),
  }
}

/** 完整结果 → HTTP 轻量结果（只带构件控制项，不含站×组合明细）。 */
export function resultOverviewOf(result: SteelDesignResult): SteelDesignResultOverview {
  const members: SteelResultMemberOverview[] = result.members.map((member) => ({
    memberId: member.memberId,
    name: member.name,
    ...(member.groupName === undefined ? {} : { groupName: member.groupName }),
    role: member.role,
    sectionLabel: member.sectionLabel,
    grade: member.grade,
    sectionClass: member.sectionClass,
    lambdaX: member.lambdaX,
    lambdaY: member.lambdaY,
    points: member.points,
    governing: member.governing,
    warnings: member.warnings,
  }))
  return {
    documentGuid: result.documentGuid,
    inputHash: result.inputHash,
    generatedAt: result.generatedAt,
    preferences: result.preferences,
    summary: result.summary,
    combinations: result.combinations,
    systemChecks: result.systemChecks,
    skippedMembers: result.skippedMembers,
    notes: result.notes,
    members,
  }
}

/** 把一个站/组合的 checks 折成 D/C 与控制判据。 */
function foldChecks(
  checks: readonly import('./types.ts').SteelCheckResult[],
): { readonly dc: number | null; readonly governingCheckId: string | null } {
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

/**
 * 跑一次设计验算（完整结果）。
 *
 * 直接调用方（测试/详情重算）拿到完整逐站×组合×判据；HTTP 服务面用
 * {@link runSteelDesignCompact}，不把完整结果常驻内存（B-13）。
 *
 * @throws {@link SteelDesignError} 未打开文档 / 没有有效求解结果 / 没有组合 /
 *         派生模型缺失 / 没有任何可验算构件（每种都给可操作原因）；
 *         {@link SteelDesignScopeError} 默认范围超限（可用 `allowLarge` 显式全量）。
 */
export function runSteelDesign(
  analysis: SteelAnalysisPort,
  state: SteelSidecar,
  options: RunDesignOptions = {},
): SteelDesignResult {
  return runSteelDesignInternal(analysis, state, options, false)
}

/**
 * 紧凑结果版本（B-13，服务面默认使用）。
 *
 * 计算过程逐构件折叠：任何时刻只保留一根完整构件 + 已折叠的构件摘要，
 * 不会为全部构件×站×组合长期保留完整 `checks`/`inputs`。
 */
export function runSteelDesignCompact(
  analysis: SteelAnalysisPort,
  state: SteelSidecar,
  options: RunDesignOptions = {},
): SteelDesignResult {
  return runSteelDesignInternal(analysis, state, options, true)
}

function runSteelDesignInternal(
  analysis: SteelAnalysisPort,
  state: SteelSidecar,
  options: RunDesignOptions,
  compact: boolean,
): SteelDesignResult {
  let document: ProjectDocumentV8
  try {
    document = analysis.document()
  } catch (error) {
    throw new SteelDesignError(
      '钢结构验算需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
    )
  }
  const run = analysis.resultWithCombinations?.() ?? analysis.result()
  if (run === undefined) {
    throw new SteelDesignError(
      '没有可用的求解结果（或结果已过期）：钢结构验算读的是**分析结果的内力**，' +
        '请先在「分析」页运行求解；模型修改后结果会失效，必须重新求解。' +
        '本插件不会替你求解，也不会用旧结果凑合。',
    )
  }
  const derived = analysis.derivedModel()
  if (derived === undefined) {
    throw new SteelDesignError(
      '当前文档派不出可分析模型（可能被标记为只能编辑、或存在 error 级校验问题）；' +
        '钢结构验算需要派生后的 frame3d 单元与端力。请先修复文档并重新求解。',
    )
  }
  if (derived.model.dofs !== 6) {
    throw new SteelDesignError(
      `派生模型的每结点自由度是 ${derived.model.dofs}，钢结构压弯/拉弯验算需要 6 自由度三维刚架。`,
    )
  }
  const allCombinations = document.loadCombinations.map((combination) => combination.name)
  const requested =
    options.combinationNames === undefined
      ? allCombinations
      : allCombinations.filter((name) => options.combinationNames?.includes(name))
  if (requested.length === 0) {
    throw new SteelDesignError(
      '文档没有荷载组合（或请求的组合都不在文档里）：钢结构设计按组合包络出 D/C，' +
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
    throw new SteelDesignError(
      '文档里没有可验算的框架构件（kind=frame）：钢结构设计只做一维框架构件；' +
        '面/体块构件请用对应规范或后续版本。',
    )
  }
  // 默认范围保护（B-13）：估算「站 × 组合」规模，超限时返回可操作的 413，
  // 不把整模型一次硬算到内存耗尽。全量入口是显式 allowLarge（见 RunDesignOptions）。
  const stationEstimate = frameMembers.reduce((total, member) => {
    const elementIds = derived.memberToElements.get(member.id)
    const elementCount = elementIds !== undefined && elementIds.length > 0 ? elementIds.length : 1
    return total + elementCount * STATIONS_PER_ELEMENT
  }, 0)
  const scopeUnits = stationEstimate * requested.length
  if (options.allowLarge !== true && scopeUnits > STEEL_DEFAULT_MAX_SCOPE_UNITS) {
    throw new SteelDesignScopeError(
      `本次验算范围过大：${frameMembers.length} 根构件（约 ${stationEstimate} 个站）× ${requested.length} 条组合 = ` +
        `${scopeUnits} 个站-组合，超过默认上限 ${STEEL_DEFAULT_MAX_SCOPE_UNITS}。为避免服务端内存/主线程被占满，` +
        '默认运行没有继续。可选：① 在三维视口选中要验算的构件后重试（请求 memberIds，只算选中构件）；' +
        '② 用 combinationNames 分批验算组合；' +
        '③ 若确需全量，显式传 allowLarge:true（会占用大量内存与时间，可能阻塞其它请求）。',
    )
  }
  const highRise = state.preferences.highRise
  const documentIndex = indexDocument(document)
  const jointCoords = jointCoordinatesOf(document)
  // 端力表按组合只建一次（原先每构件每组合都重建一张全模型 Map，10k 构件
  // × 100 组合是 10⁹ 级插入）。这里不改变表的语义与顺序，只把重复工作提到
  // 构件循环外；同一组合的失败原因也只解析一次。
  //
  // ADR-0075/0076：含反应谱的 linear-add 组合是逐分量 S±R 包络。这里保留
  // min/max 两支端力表，后续在原始 12 元组上拆 S=(min+max)/2、R=(max-min)/2；
  // 只对 S 做跨内平衡采样，再叠加 R 形成 N 的两个控制角点。
  // 任一支缺表都整条组合不可用（不拿另一支顶替）。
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
  const sectionCache: SectionCache = new Map()
  const skippedMembers: SkippedMember[] = []
  const members: SteelMemberResult[] = []
  const summaryAcc = createSummaryAccumulator(requested.length)
  for (const member of frameMembers) {
    const memberWarnings: string[] = []
    const prepared = prepareMember(documentIndex, jointCoords, member, state, memberWarnings, highRise, sectionCache)
    if (!prepared.ok) {
      skippedMembers.push({ memberId: member.id, name: member.name ?? `构件 ${member.id}`, reason: prepared.reason })
      continue
    }
    let context = prepared.context
    const elementIds = derived.memberToElements.get(member.id)
    if (elementIds === undefined || elementIds.length === 0) {
      skippedMembers.push({
        memberId: member.id,
        name: context.name,
        reason: `构件 ${member.id} 没有派生出 frame3d 单元（可能被其它派生规则排除），无法取端力。`,
      })
      continue
    }
    const memberLength = lengthOf(jointCoords, member)
    const stationRecords = new Map<string, StationRecord>()
    const comboContexts = new Map<string, CombinationContext>()
    const comboFailures: string[] = []
    for (const combinationName of requested) {
      const source = combinationSources.get(combinationName)
      if (source === undefined) continue
      // 先把该组合**所有支**都采样完；任一支失败就整条组合跳过，不拿成功支顶替。
      const branchSamples: SteelBranchSampling[] = []
      let failure: string | undefined
      if (source.kind === 'envelope') {
        // ADR-0076 §1：包络组合的 min/max 端力是逐分量 S±R，不是静力平衡状态。
        // 只在静力均值 S 上做跨内平衡采样/闭合检查，再把非负幅值 R 叠加成
        // N 的 min/max 两个控制角点；不把 min/max 原始元组送进闭合检查。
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
          const meanElementSamples: SteelBranchSampling['elementSamples'] = []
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
            meanElementSamples.push({ elementId, sample, end, length: geometry.length })
            amplitudeEndsByElement.push(envelopeAmplitudeEnds(split.split.radius))
          }
          if (branchFailure !== undefined) {
            failure = `组合 ${combinationName}：${branchFailure}`
          } else {
            const first = meanElementSamples[0]
            const last = meanElementSamples[meanElementSamples.length - 1]
            if (first === undefined || last === undefined) {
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
                branchSamples.push({ evaluation, elementSamples, first, last, hasSpanLoad, beta })
              }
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
          const elementSamples: SteelBranchSampling['elementSamples'] = []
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
              // 组合语义不支持线荷载还原：显式跳过该组合，不把非线性的端力组合
              // 与线性累加的线荷载拼成一条假平衡曲线。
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
          const hasSpanLoad = elementSamples.some((entry) => entry.sample.hasSpanLoad)
          const nCompression = Math.max(0, -first.end.i.N, -last.end.j.N)
          const eulerX = nCompression > 0 ? (Math.PI * Math.PI * context.elasticModulus * context.section.A) / (1.1 * context.lambdaX * context.lambdaX) : Number.POSITIVE_INFINITY
          const eulerY = nCompression > 0 ? (Math.PI * Math.PI * context.elasticModulus * context.section.A) / (1.1 * context.lambdaY * context.lambdaY) : Number.POSITIVE_INFINITY
          const beta = momentFactorsOf({
            mxi: first.end.i.Mw,
            mxj: last.end.j.Mw,
            myi: first.end.i.Mv,
            myj: last.end.j.Mv,
            betaMx: context.resolved.betaMx ?? context.resolved.Cm,
            betaMy: context.resolved.betaMy ?? context.resolved.Cm,
            betaT: context.resolved.betaT,
            hasSpanLoad,
            nRatioX: Number.isFinite(eulerX) ? nCompression / eulerX : 0,
            nRatioY: Number.isFinite(eulerY) ? nCompression / eulerY : 0,
          })
          branchSamples.push({ evaluation, elementSamples, first, last, hasSpanLoad, beta })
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
    // 自动角色判定（B-14）：几何上不是柱的构件，如果全组合内力都呈明显
    // 轴心受力（弯曲应力不超过轴向应力的 5%），按桁架弦杆/支撑验算，避免
    // 水平弦杆/斜腹杆被当成受弯梁套用侧向稳定与梁的抗震构造公式。
    // 显式 memberRole 永远优先；这里只在 auto 时做，并在 warnings 里说明。
    if (context.roleChoice === 'auto' && context.role === 'beam') {
      // 必须逐（站、组合）判定：任一方位/组合是弯曲主导，就不能把它当轴心
      // 构件（跨组合取最大值会把"纯轴组合+弯曲主导组合"误判为轴心，B-14）。
      let sawSignificantAxial = false
      let allAxial = true
      for (const record of stationRecords.values()) {
        for (const forces of record.byCombination.values()) {
          const axialStress = Math.abs(forces.N) / context.section.A
          const bendingStress =
            Math.abs(forces.Mx) / context.section.Wx + Math.abs(forces.My) / context.section.Wy
          const axialRatio = axialStress / context.strength.f
          if (axialRatio > 0.02) sawSignificantAxial = true
          // 与 checks.ts:1187 同口径：加入 1e-9 Pa 绝对噪声底限，避免零力/数值舍入噪声误判为受弯。
          if (bendingStress > 1e-9 && bendingStress > 0.05 * axialStress) {
            allAxial = false
            break
          }
        }
        if (!allAxial) break
      }
      if (allAxial && sawSignificantAxial) {
        const axialRole: MemberRole = isDiagonal(context.points) ? 'brace' : 'chord'
        context = { ...context, role: axialRole }
        memberWarnings.push(
          `受力角色自动判定为 ${axialRole === 'brace' ? '支撑/腹杆' : '桁架弦杆'}：` +
            '每个站/组合的弯曲应力均不超过轴向应力的 5%，且至少一组存在可观的轴力，' +
            '按 GB 50017 轴心受力构件（7.1.1 / 7.2.1 / 7.3.1 / 7.4.6）验算。' +
            '如判定不符合实际，请在构件覆盖项/设计组设置 memberRole（auto/column/beam/chord/brace）。',
        )
      }
    }
    const stationResults: SteelStationResult[] = []
    let memberClass: SectionClass = context.resolved.sectionClass === 'auto' ? 'S1' : context.resolved.sectionClass
    let governing: GoverningCheck | null = null
    // 一支的现有验算逻辑（截面分类 → 判据），包络组合对 min/max 各调用一次。
    const evaluateBranch = (
      combinationName: string,
      forces: StationForceRecord,
      comboContext: CombinationContext,
      branch: EnvelopeBranchName | undefined,
    ): SteelBranchOutcome => {
      let stationClass: SectionClass
      if (context.resolved.sectionClass !== 'auto') {
        stationClass = context.resolved.sectionClass
      } else {
        const classification = classificationAt(
          context.section.shape,
          context.role,
          context.section,
          context.strength,
          forces,
        )
        if (isClassificationError(classification)) {
          return {
            branch,
            forces,
            checks: [
              {
                id: 'gb50017-2017.3.5.1',
                label: '截面分类',
                provision: 'GB 50017-2017 3.5.1 / 表 3.5.1',
                mandatory: [],
                status: 'skipped',
                dc: null,
                inputs: { combination: combinationName },
                reason: `截面分类失败：${classification.error}`,
              },
            ],
            gammaRE: 1,
            dc: null,
            governingCheckId: null,
            shortCircuit: true,
          }
        }
        stationClass = classification.sectionClass
      }
      memberClass = worseClass(memberClass, stationClass)
      // 轴心角色（弦杆/支撑）不因表 3.5.1 的 S5 分类短接 7.x 检查：
      // 表 3.5.1 的压弯柱/受弯梁限值不直接决定轴心构件的局部稳定，
      // 7.3.1 / 7.4.6 才是轴心构件的适用判据（B-14 审计修订）。
      const axialRole = context.role === 'chord' || context.role === 'brace'
      // 例外只对"纯轴心站"：若该站弯矩不可忽略（>5% 轴向应力），即使角色
      // 是 chord/brace 也不能绕过 S5 的有效截面要求进入 8.x 按全截面算。
      const bendingStress =
        Math.abs(forces.Mx) / context.section.Wx + Math.abs(forces.My) / context.section.Wy
      const axialStress = Math.abs(forces.N) / context.section.A
      const hasSignificantBending = bendingStress > 1e-9 && bendingStress > 0.05 * axialStress
      const axialStationNeedsS5 = axialRole && !hasSignificantBending
      if (stationClass === 'S5' && !axialStationNeedsS5) {
        return {
          branch,
          forces,
          checks: [
            {
              id: 'gb50017-2017.8.4.1',
              label: '截面分类 S5',
              provision: 'GB 50017-2017 8.4.1 / 8.4.2',
              mandatory: ['GB 55006-2021 4.1.2'],
              status: 'skipped',
              dc: null,
              inputs: { combination: combinationName, sectionClass: stationClass },
              reason:
                '截面宽厚比达到 S5：GB 50017-2017 8.4.2 要求用有效截面法计算承载力，' +
                '首版未实现；已显式跳过该站，不按全截面算（那会偏不安全）。',
            },
          ],
          gammaRE: 1,
          dc: null,
          governingCheckId: null,
          shortCircuit: true,
        }
      }
      const checkMember = checkMemberAt(context, stationClass)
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
        seismic: comboContext.seismic.hasSeismic,
        considerSeismic: state.preferences.considerSeismic,
        spanLoadKind: comboContext.hasSpanLoad ? 'uniform' : 'none',
      }
      const checks = runChecksForStation(checkContext)
      const folded = foldChecks(checks)
      return {
        branch,
        forces,
        checks,
        gammaRE: checks[0]?.inputs['gammaRE'] === undefined ? 1 : Number(checks[0].inputs['gammaRE']),
        dc: folded.dc,
        governingCheckId: folded.governingCheckId,
        shortCircuit: false,
      }
    }
    for (const record of [...stationRecords.values()].sort((a, b) => a.station - b.station)) {
      const combinationResults: StationCombinationResult[] = []
      for (const combinationName of requested) {
        const source = combinationSources.get(combinationName)
        if (source === undefined) continue
        const outcomes: SteelBranchOutcome[] = []
        let missing = false
        for (const evaluation of source.evaluations) {
          const forces = record.byCombination.get(evaluation.key)
          const comboContext = comboContexts.get(evaluation.key)
          if (forces === undefined || comboContext === undefined) {
            missing = true
            break
          }
          outcomes.push(evaluateBranch(combinationName, forces, comboContext, evaluation.branch))
        }
        if (missing || outcomes.length === 0) continue
        if (source.kind === 'static') {
          const outcome = outcomes[0]!
          const comboContext = comboContexts.get(source.evaluations[0]!.key)!
          combinationResults.push({
            combination: combinationName,
            combinationKind: 'static',
            seismic: comboContext.seismic.hasSeismic,
            gammaRE: outcome.gammaRE,
            N: outcome.forces.N,
            Mx: outcome.forces.Mx,
            My: outcome.forces.My,
            Vy: outcome.forces.Vy,
            Vz: outcome.forces.Vz,
            T: outcome.forces.T,
            checks: outcome.checks,
            dc: outcome.dc,
            governingCheckId: outcome.governingCheckId,
          })
          for (const check of outcome.checks) {
            if (check.dc === null || check.outOfDomain === true || isOutOfDomainDc(check.dc)) continue
            if (governing === null || check.dc > governing.dc) {
              governing = {
                memberId: member.id,
                station: outcome.forces.station,
                ratio: outcome.forces.ratio,
                combination: combinationName,
                combinationKind: 'static',
                checkId: check.id,
                checkLabel: check.label,
                provision: check.provision,
                status: check.status,
                dc: check.dc,
                demand: { value: check.demand ?? Number.NaN },
                capacity: { value: check.capacity ?? Number.NaN },
                seismic: comboContext.seismic.hasSeismic,
                gammaRE: outcome.gammaRE,
              }
            }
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
        combinationResults.push({
          combination: combinationName,
          combinationKind: 'envelope',
          envelopeBranch: chosen.branch,
          seismic: chosenContext.seismic.hasSeismic,
          gammaRE: chosen.gammaRE,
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
          if (check.dc === null || check.outOfDomain === true || isOutOfDomainDc(check.dc)) continue
          if (governing === null || check.dc > governing.dc) {
            const branchOutcome = outcomes.find(
              (outcome) => outcome.branch === check.envelopeBranch,
            )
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
              status: check.status,
              dc: check.dc,
              demand: { value: check.demand ?? Number.NaN },
              capacity: { value: check.capacity ?? Number.NaN },
              seismic: chosenContext.seismic.hasSeismic,
              gammaRE: branchOutcome?.gammaRE ?? 1,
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
    const finalWarnings = [...memberWarnings]
    for (const failure of comboFailures) finalWarnings.push(failure)
    const memberResult: SteelMemberResult = {
      memberId: member.id,
      name: context.name,
      ...(context.resolved.groupName === undefined ? {} : { groupName: context.resolved.groupName }),
      points: [
        [context.points[0][0], context.points[0][1], context.points[0][2]],
        [context.points[1][0], context.points[1][1], context.points[1][2]],
      ],
      shape: context.section.shape,
      sectionLabel: context.section.label,
      role: context.role,
      grade: context.gradeName as import('./types.ts').SteelGrade,
      thicknessMm: context.section.thicknessMm,
      fy: context.strength.fy,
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
      sectionClass: memberClass,
      curveX: context.curveX,
      curveY: context.curveY,
      governing,
      stations: stationResults,
      warnings: finalWarnings,
    }
    // 汇总必须在折叠前累加，紧凑结果里看不到非控制判据（B-13/B-14）。
    accumulateMemberSummary(summaryAcc, memberResult)
    members.push(compact ? compactMember(memberResult) : memberResult)
  }
  if (members.length === 0) {
    throw new SteelDesignError(
      '没有构件通过首版适用范围（全部被跳过）：' +
        skippedMembers.map((entry) => `构件 ${entry.memberId}：${entry.reason}`).join('；') +
        '。请修正材料/截面/beta/变截面等，或等后续版本实现。',
    )
  }
  const summary = finishSummary(summaryAcc)
  const systemChecks = [driftNotice(highRise)]
  const notes = [
    `规范依据：GB 50017-2017（含 2019-07 勘误）表 4.4.1 强度、第 8 章压弯/拉弯；` +
      'GB 55006-2021 4.1.1/4.1.2/4.1.5/4.1.6 强制底线；GB 55002-2021 4.0.5/表 4.0.7 与 GB 50011-2010 表 5.4.2 的 γRE；' +
      'JGJ 99-2015 7.3.9/7.4.1（高层/抗震构造）；GB 50009-2012 只作为荷载组合来源（本插件不重新组合）。',
    `求解结果绑定：inputHash=${run.inputHash}；结果只读当前工作台的最近一次成功求解，不重新求解。`,
    '设计参数存插件 sidecar（按文档 guid），基础文档 schema/版本未改；禁用本插件后基础建模/分析/结果不受影响。',
    `首版范围：${STEEL_STRENGTH_SOURCE}；只做 H/箱形/方管/圆管、双轴对称、常截面、beta=0；` +
      'S1–S4 可用；压弯/受弯构件 S5 显式拒绝（需 8.4.2 有效截面法）；轴心角色（chord/brace）' +
      '自动分类 S5 仅展示分类、仍按 7.x 验算；纯轴心不套 8.x，显著弯矩仍补 8.x（并保留 S5 的 8.4.x 处理）。',
    '未验算项（显式不适用）：节点/连接、抗剪/抗扭/疲劳、冷弯、直接分析法二阶、性能化设计、' +
      '圆管双向压弯 8.2.4、单轴对称 8.2.1-4、变截面；层间位移为体系级，单列为 systemChecks skipped。',
    '强度验算按毛截面（An=A、Wn=W）；有螺栓孔等净截面削弱时必须另行按净截面复核（GB 55006-2021 4.1.5）。',
    '抗震调整：只在组合被识别为含地震作用且首选项「考虑抗震调整」打开时乘 γRE；' +
      '稳定取 0.80、强度取 0.75（两本规范不一致时取更严者），依据写在每条判据 inputs 里。',
    '抗震构造宽厚比（GB 50011-2010 8.3.2）只在含地震作用的组合里施加；梁腹板限值随轴压比' +
      '降到 ≤0 时已超出表 8.3.2 公式适用域，显式 skipped 并记 outOfDomain，不用哨兵 D/C 硬判 fail。',
    '受力角色：column/beam 按 GB 50017 第 8 章压弯/拉弯；chord/brace 按轴心受力构件（7.1.1 / 7.2.1 / 7.3.1 / 7.4.6）。' +
      'auto 先按几何判柱/梁，若每个站/组合的弯曲应力均不超过轴向应力的 5% 且至少一组轴力可观，' +
      '则自动判为弦杆/支撑并写入 warnings；可在设计组或构件覆盖项用 memberRole 显式指定。' +
      '轴心角色不因表 3.5.1 的 S5 分类短接 7.x 检查。',
    '7.4.6 未覆盖：跨度≥60m 桁架的受压弦杆/端压杆/直接承受动力荷载的受压腹杆，其长细比不宜大于 120；' +
      '首版没有跨度/桁架类型数据，chord 统一按 150、brace 按 200（利用率≤50% 可按条注取 200），需另行复核。',
    ...(envelopeCombinationNames.length === 0
      ? []
      : [
          '包络组合（ADR-0075）：' +
            envelopeCombinationNames.map((name) => `「${name}」`).join('、') +
            ' 是含反应谱的 linear-add 逐分量 S±R 包络（ADR-0076）。本插件在原始 12 元组上拆 ' +
            'S=(min+max)/2、R=(max-min)/2，只对静力均值 S 做跨内平衡采样与闭合检查，' +
            '再叠加非负幅值 R 形成 N∈{S_N−R_N, S_N+R_N} 的控制角点（弯矩/剪力取 |S|+R），' +
            '逐站/逐判据按失败 > 跳过 > 通过取更不利支（同档取较大 D/C）；βm 取保守值 1.0，' +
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
    combinations: requested.filter((name) => members.some((member) =>
      member.stations.some((station) => station.combinations.some((combination) => combination.combination === name)),
    )),
    systemChecks,
    notes,
  }
}

/** 构件摘要（`GET /api/steel/state` 用；不依赖求解结果）。 */
export function memberSummaries(
  document: ProjectDocumentV8,
  state: SteelSidecar,
): readonly import('./types.ts').SteelMemberSummary[] {
  const result: import('./types.ts').SteelMemberSummary[] = []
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
export function inputHashOf(analysis: SteelAnalysisPort): string | undefined {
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
export function mergeDesignFields(
  base: DesignFields,
  over: DesignFields,
): DesignFields {
  return { ...base, ...over }
}
