/**
 * 大文档工具：`struct.get_document_sample` / `struct.get_document_stats` /
 * `struct.query_document`。
 *
 * ## 为什么把"读文档"拆成三件
 *
 * `struct.get_document` 是"一页摘要"：适合小模型，但对 9800 构件 / 5000 条荷载
 * 的文档，模型真正需要的是先看**规模**（sample）、再看**分布与异常**（stats），
 * 最后按特征**定位少量对象**（query）。三者都只返回少量样本 + 总数，任何一条
 * 都不会把整份文档塞进上下文。
 *
 * ## v7：joints 是唯一几何来源
 *
 * 文档模型是 v7（ADR-0056）：`joints[]` 存坐标，构件只存 `joints`（joint id
 * 的有序数组），支座锚 `joint`，编组节点成员是 `jointIds`，刚性连接用
 * `master` / `slave`。三个工具都直接消费 `ProjectDocumentV8`，不再经过 v6
 * 投影；`query_document` 的 `joints` 集合是取坐标与 joint id 的入口。
 *
 * ## 阈值由谁执行
 *
 * `get_document` 在 tools 层拒绝超过阈值的大文档；sample/stats/query 不拒绝——
 * 它们本身就是为"看不完"设计的。阈值常量与判断放在 `get-document.ts`，避免
 * 两个地方各写一套数字。
 *
 * ## 纯函数边界
 *
 * 本文件的 summarize 函数不读时钟、不碰 DOM、不调求解；只有 tool 的 `execute`
 * 读一次 `analysis.document()`（深副本）与 `documentIssues()`。畸形文档按
 * "跳过坏条目并计数"处理，不抛 TypeError。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type {
  DocumentIssue,
  MemberKindV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import type { StructToolDeps } from './tools.ts'
import {
  documentCounts,
  documentScale,
  jointSummary,
  memberSummary,
} from './get-document.ts'
import type {
  DocumentCounts,
  DocumentScale,
  JointSummary,
  MemberSummary,
} from './get-document.ts'

/** 样本条数默认值 / 上限：始终只回"前 N 个"，不随文档规模放大。 */
export const SAMPLE_COUNT_DEFAULT = 10
export const SAMPLE_COUNT_MAX = 20

/** query 的一页默认值 / 上限。 */
export const QUERY_LIMIT_DEFAULT = 50
export const QUERY_LIMIT_MAX = 200

/** 样本块允许的类型（字段特征说明用）。 */
export const SAMPLE_FIELDS = Object.freeze({
  joints: ['id', 'coords', 'name', 'support', 'csys'],
  members: ['id', 'kind', 'name', 'sectionId', 'joints', 'interiorJoints', 'surfaceBehavior'],
  patterns: ['id', 'name', 'kind', 'selfWeightMultiplier', 'loads'],
  cases: ['name', 'type', 'loads', 'spec', 'continuesFrom'],
  combinations: ['name', 'kind', 'category', 'responseSpectrumRule', 'factors'],
  materials: ['id', 'name', 'kind', 'grade', 'E', 'nu', 'density', 'alpha'],
  frameSections: ['id', 'name', 'family', 'kind', 'parts'],
  surfaceSections: ['id', 'name', 'family', 'thickness', 'parts'],
  supports: ['joint', 'preset', 'fixed'],
  groups: ['id', 'name', 'kind', 'jointIds', 'attributes'],
  rigidLinks: ['id', 'name', 'master', 'slave', 'dofs'],
} as const)

/** 样本的规范值。 */
export interface DocumentSample {
  readonly guid: string
  readonly name: string
  readonly formatVersion: number
  readonly units: string
  readonly scale: DocumentScale
  readonly counts: DocumentCounts
  readonly fields: typeof SAMPLE_FIELDS
  readonly samples: {
    readonly joints: readonly JointSummary[]
    readonly members: readonly MemberSummary[]
    readonly patterns: readonly {
      readonly id: number
      readonly name: string
      readonly kind: string
      readonly count: number
      readonly selfWeightMultiplier?: number
    }[]
    readonly cases: readonly { readonly name: string; readonly type: string; readonly patternCount: number }[]
    readonly combinations: readonly {
      readonly name: string
      readonly kind: string
      readonly category?: string
      readonly responseSpectrumRule?: string
      readonly factorCount: number
    }[]
    readonly materials: readonly {
      readonly id: string
      readonly name: string
      readonly kind: string
      readonly grade?: string
    }[]
    readonly frameSections: readonly {
      readonly id: string
      readonly name: string
      readonly family: 'frame'
      readonly kind: string
      readonly partCount: number
      readonly parts: readonly string[]
    }[]
    readonly surfaceSections: readonly {
      readonly id: string
      readonly name: string
      readonly family: 'surface'
      readonly thickness: number
    }[]
  }
  readonly loadScale: {
    readonly total: number
    readonly byKind: Readonly<Record<string, number>>
    readonly byPattern: readonly {
      readonly id: number
      readonly name: string
      readonly kind: string
      readonly count: number
    }[]
    readonly largestPatternCount: number
  }
  readonly hint: string
}

function asArray<T>(value: readonly T[] | undefined | null): readonly T[] {
  return Array.isArray(value) ? value : []
}

/** 非负整数参数归一；坏值退回默认。 */
function pageCount(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return fallback
  return Math.min(value, max)
}

/** 文档样本（计数 + 前 N 个样本 + 字段特征 + 规模）。 */
export function sampleDocument(
  document: ProjectDocumentV8,
  options: { readonly count?: number } = {},
): DocumentSample {
  const count = pageCount(options.count, SAMPLE_COUNT_DEFAULT, SAMPLE_COUNT_MAX)
  const patterns = asArray(document.patterns)
  const byKind: Record<string, number> = {}
  const byPattern = []
  for (const pattern of patterns) {
    const loads = asArray(pattern?.loads)
    byKind[String(pattern?.kind ?? '?')] = (byKind[String(pattern?.kind ?? '?')] ?? 0) + loads.length
    byPattern.push({
      id: typeof pattern?.id === 'number' ? pattern.id : 0,
      name: typeof pattern?.name === 'string' ? pattern.name : '',
      kind: typeof pattern?.kind === 'string' ? pattern.kind : '?',
      count: loads.length,
    })
  }
  const scale = documentScale(document)
  return {
    guid: document.guid,
    name: document.name,
    formatVersion: document.formatVersion,
    units: document.units,
    scale,
    counts: documentCounts(document),
    fields: SAMPLE_FIELDS,
    samples: {
      joints: asArray(document.joints)
        .slice(0, count)
        .map(jointSummary)
        .filter((joint): joint is JointSummary => joint !== undefined),
      members: asArray(document.members).slice(0, count).map(memberSummary),
      patterns: patterns.slice(0, count).map((pattern) => ({
        id: typeof pattern?.id === 'number' ? pattern.id : 0,
        name: typeof pattern?.name === 'string' ? pattern.name : '',
        kind: typeof pattern?.kind === 'string' ? pattern.kind : '?',
        count: asArray(pattern?.loads).length,
        ...(typeof pattern?.selfWeightMultiplier === 'number'
          ? { selfWeightMultiplier: pattern.selfWeightMultiplier }
          : {}),
      })),
      cases: asArray(document.loadCases)
        .slice(0, count)
        .map((loadCase) => ({
          name: typeof loadCase?.name === 'string' ? loadCase.name : '',
          type: typeof loadCase?.type === 'string' ? loadCase.type : '?',
          patternCount: asArray(loadCase?.loads).length,
        })),
      combinations: asArray(document.loadCombinations)
        .slice(0, count)
        .map((combination) => ({
          name: typeof combination?.name === 'string' ? combination.name : '',
          kind: typeof combination?.kind === 'string' ? combination.kind : '?',
          ...(typeof combination?.category === 'string' ? { category: combination.category } : {}),
          ...(typeof combination?.responseSpectrumRule === 'string'
            ? { responseSpectrumRule: combination.responseSpectrumRule }
            : {}),
          factorCount:
            combination?.factors !== null &&
            combination?.factors !== undefined &&
            typeof combination.factors === 'object' &&
            !Array.isArray(combination.factors)
              ? Object.keys(combination.factors).length
              : 0,
        })),
      materials: asArray(document.materials).slice(0, count).map((material) => ({
        id: typeof material?.id === 'string' ? material.id : '',
        name: typeof material?.name === 'string' ? material.name : '',
        kind: typeof material?.kind === 'string' ? material.kind : '?',
        ...(typeof material?.grade === 'string' ? { grade: material.grade } : {}),
      })),
      frameSections: asArray(document.frameSections).slice(0, count).map((section) => ({
        id: typeof section?.id === 'string' ? section.id : '',
        name: typeof section?.name === 'string' ? section.name : '',
        family: 'frame' as const,
        kind: typeof section?.kind === 'string' ? section.kind : '?',
        partCount: asArray(section?.parts).length,
        parts: asArray(section?.parts).map((part) =>
          typeof part?.shape === 'string' ? part.shape : '?',
        ),
      })),
      surfaceSections: asArray(document.surfaceSections).slice(0, count).map((section) => ({
        id: typeof section?.id === 'string' ? section.id : '',
        name: typeof section?.name === 'string' ? section.name : '',
        family: 'surface' as const,
        thickness: typeof section?.thickness === 'number' ? section.thickness : 0,
      })),
    },
    loadScale: {
      total: scale.loads,
      byKind,
      byPattern,
      largestPatternCount: byPattern.reduce((max, item) => Math.max(max, item.count), 0),
    },
    hint:
      '这是样本，不是全量：先用 counts/loadScale 判断规模，再用 struct.query_document 按 kind/sectionId/patternId 等特征筛选；' +
      '要改定义/构件/节点前，用 struct.list_definitions / struct.get_member / struct.list_joints 取真实 id。',
  }
}

/* ─────────────────────────── stats ─────────────────────────── */

/** 一条异常分组（按 code 聚合，示例最多 5 条）。 */
export interface AnomalyGroup {
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly count: number
  readonly sample: readonly string[]
}

/** 文档统计 + 异常。 */
export interface DocumentStats {
  readonly counts: DocumentCounts
  readonly scale: DocumentScale
  readonly members: {
    readonly byKind: Readonly<Record<MemberKindV7, number>>
    readonly length: { readonly min: number; readonly max: number; readonly total: number }
    readonly zeroLength: number
    readonly missingSection: number
    readonly missingMaterial: number
    readonly bbox: {
      readonly min: readonly [number, number, number]
      readonly max: readonly [number, number, number]
    } | null
  }
  readonly loads: {
    readonly total: number
    readonly byKind: Readonly<Record<string, number>>
    readonly byDirection: Readonly<Record<string, number>>
    readonly byPattern: readonly { readonly id: number; readonly name: string; readonly kind: string; readonly count: number }[]
    readonly qRange: { readonly min: number; readonly max: number } | null
  }
  readonly cases: {
    readonly byType: Readonly<Record<string, number>>
    readonly duplicateNames: readonly string[]
    readonly missingPatternRefs: number
  }
  readonly combinations: {
    readonly byKind: Readonly<Record<string, number>>
    readonly byCategory: Readonly<Record<string, number>>
    readonly byResponseSpectrumRule: Readonly<Record<string, number>>
    readonly duplicateNames: readonly string[]
    readonly missingCaseRefs: number
    readonly factorRange: { readonly min: number; readonly max: number } | null
  }
  readonly materials: {
    readonly byKind: Readonly<Record<string, number>>
    readonly duplicateNames: readonly string[]
  }
  readonly sections: {
    readonly frameByShape: Readonly<Record<string, number>>
    readonly surface: number
    readonly duplicateNames: readonly string[]
  }
  readonly issues: {
    readonly total: number
    readonly errorCount: number
    readonly warningCount: number
    readonly byCode: readonly AnomalyGroup[]
  }
  readonly anomalies: readonly AnomalyGroup[]
  readonly hint: string
}

function countBy(values: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

function duplicateNamesOf(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicated = new Set<string>()
  for (const value of values) {
    if (value === '') continue
    if (seen.has(value)) duplicated.add(value)
    else seen.add(value)
  }
  return [...duplicated].sort()
}

function issueGroups(issues: readonly DocumentIssue[]): AnomalyGroup[] {
  const grouped = new Map<string, { severity: 'error' | 'warning'; count: number; sample: string[] }>()
  for (const issue of issues) {
    if (issue === null || typeof issue !== 'object') continue
    const severity = issue.severity === 'warning' ? 'warning' : 'error'
    const code = typeof issue.code === 'string' && issue.code !== '' ? issue.code : 'unknown'
    const entry = grouped.get(code)
    if (entry === undefined) {
      grouped.set(code, { severity, count: 1, sample: [issue.message ?? ''] })
    } else {
      entry.count += 1
      if (entry.sample.length < 5) entry.sample.push(issue.message ?? '')
    }
  }
  return [...grouped.entries()]
    .map(([code, value]) => ({ code, severity: value.severity, count: value.count, sample: value.sample }))
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code))
}

/** joint id → 坐标；坏条目跳过（统计只回答"能读到什么"）。 */
function jointCoordsById(document: ProjectDocumentV8): ReadonlyMap<number, readonly [number, number, number]> {
  const out = new Map<number, readonly [number, number, number]>()
  for (const joint of asArray(document.joints)) {
    const summary = jointSummary(joint)
    if (summary !== undefined && !out.has(summary.id)) out.set(summary.id, summary.coords)
  }
  return out
}

/** 构件长度：frame 取两端 joint 坐标距离；面/体块/连接没有单一长度，按 0 计。 */
function frameLength(
  member: ProjectDocumentV8['members'][number],
  coords: ReadonlyMap<number, readonly [number, number, number]>,
): number {
  if (member?.kind !== 'frame') return 0
  const joints = asArray(member.joints)
  const start = typeof joints[0] === 'number' ? coords.get(joints[0]) : undefined
  const end = typeof joints[1] === 'number' ? coords.get(joints[1]) : undefined
  if (start === undefined || end === undefined) return 0
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const dz = end[2] - start[2]
  if (![dx, dy, dz].every(Number.isFinite)) return 0
  return Math.hypot(dx, dy, dz)
}

/** 文档统计（范围 + 引用完整性 + issues 聚合）。 */
export function statsDocument(
  document: ProjectDocumentV8,
  issues: readonly DocumentIssue[] = [],
): DocumentStats {
  const members = asArray(document.members)
  const sectionIds = new Set<string>()
  for (const section of [
    ...asArray(document.frameSections),
    ...asArray(document.surfaceSections),
    ...asArray(document.solidSections),
  ]) {
    if (typeof section?.id === 'string') sectionIds.add(section.id)
  }
  const materialIds = new Set<string>()
  for (const material of asArray(document.materials)) {
    if (typeof material?.id === 'string') materialIds.add(material.id)
  }
  const sectionById = new Map<string, ProjectDocumentV8['frameSections'][number] | ProjectDocumentV8['surfaceSections'][number] | ProjectDocumentV8['solidSections'][number]>()
  for (const section of [
    ...asArray(document.frameSections),
    ...asArray(document.surfaceSections),
    ...asArray(document.solidSections),
  ]) {
    if (typeof section?.id === 'string') sectionById.set(section.id, section)
  }
  const coords = jointCoordsById(document)

  const memberKinds: Record<MemberKindV7, number> = { frame: 0, surface: 0, solid: 0, link: 0, cable: 0 }
  let minLength = Number.POSITIVE_INFINITY
  let maxLength = 0
  let totalLength = 0
  let zeroLength = 0
  let missingSection = 0
  let missingMaterial = 0

  for (const member of members) {
    if (member !== null && typeof member === 'object' && member.kind in memberKinds) {
      memberKinds[member.kind] += 1
    }
    const length = frameLength(member, coords)
    if (member?.kind === 'frame') {
      minLength = Math.min(minLength, length)
      maxLength = Math.max(maxLength, length)
      totalLength += length
      if (length <= 1e-9) zeroLength += 1
    }
    // Link 没有截面 / 材料（ADR-0056 D1），不能把它算成"缺引用"。
    if (member?.kind !== 'link') {
      const sectionId = member?.sectionId
      if (typeof sectionId !== 'string' || !sectionIds.has(sectionId)) {
        // 截面不存在时材料引用也解析不了；两条计数都算"缺引用"，让统计与实际
        // 派生失败原因一致（比只报 missingSection 少一次误导）。
        missingSection += 1
        missingMaterial += 1
        continue
      }
      // v8：材料由截面 parts / solid.materialId 承载；构件没有 materialId。
      const section = sectionById.get(sectionId)
      const partMaterialIds =
        section === undefined
          ? []
          : 'parts' in section
            ? section.parts.map((part) => part.materialId)
            : [section.materialId]
      if (partMaterialIds.some((id) => !materialIds.has(id))) missingMaterial += 1
    }
  }

  // 包围盒用 joints（唯一几何来源）而不是构件坐标：孤立 joint 也算文档范围。
  let minPoint: [number, number, number] | null = null
  let maxPoint: [number, number, number] | null = null
  for (const point of coords.values()) {
    if (minPoint === null) minPoint = [point[0], point[1], point[2]]
    else {
      minPoint[0] = Math.min(minPoint[0], point[0])
      minPoint[1] = Math.min(minPoint[1], point[1])
      minPoint[2] = Math.min(minPoint[2], point[2])
    }
    if (maxPoint === null) maxPoint = [point[0], point[1], point[2]]
    else {
      maxPoint[0] = Math.max(maxPoint[0], point[0])
      maxPoint[1] = Math.max(maxPoint[1], point[1])
      maxPoint[2] = Math.max(maxPoint[2], point[2])
    }
  }

  const patterns = asArray(document.patterns)
  const patternNames = new Set<string>()
  const byKind: Record<string, number> = {}
  const byDirection: Record<string, number> = {}
  let minQ: number | null = null
  let maxQ: number | null = null
  for (const pattern of patterns) {
    if (typeof pattern?.name === 'string') patternNames.add(pattern.name)
    for (const load of asArray(pattern?.loads)) {
      if (load === null || typeof load !== 'object') continue
      // Load 是判别联合，不同 kind 的字段集不同；这里只按运行时字段统计，
      // 先收窄成记录再读，避免为每个 kind 各写一条分支。
      const record = load as unknown as Record<string, unknown>
      const kind = typeof record['kind'] === 'string' ? record['kind'] : '?'
      byKind[kind] = (byKind[kind] ?? 0) + 1
      if (typeof record['direction'] === 'string') {
        byDirection[record['direction']] = (byDirection[record['direction']] ?? 0) + 1
      }
      const q = typeof record['q'] === 'number' && Number.isFinite(record['q']) ? record['q'] : undefined
      if (q !== undefined) {
        minQ = minQ === null ? q : Math.min(minQ, q)
        maxQ = maxQ === null ? q : Math.max(maxQ, q)
      }
    }
  }
  const loadByPattern = patterns.map((pattern) => ({
    id: typeof pattern?.id === 'number' ? pattern.id : 0,
    name: typeof pattern?.name === 'string' ? pattern.name : '',
    kind: typeof pattern?.kind === 'string' ? pattern.kind : '?',
    count: asArray(pattern?.loads).length,
  }))

  const cases = asArray(document.loadCases)
  let missingPatternRefs = 0
  for (const loadCase of cases) {
    for (const ref of asArray(loadCase?.loads)) {
      if (ref === null || typeof ref !== 'object') continue
      const name = typeof ref.pattern === 'string' ? ref.pattern : ''
      if (!patternNames.has(name)) missingPatternRefs += 1
    }
  }

  const combinations = asArray(document.loadCombinations)
  const caseNames = new Set<string>()
  for (const loadCase of cases) {
    if (typeof loadCase?.name === 'string') caseNames.add(loadCase.name)
  }
  let missingCaseRefs = 0
  let minFactor: number | null = null
  let maxFactor: number | null = null
  const combinationKinds: string[] = []
  const combinationCategories: string[] = []
  const combinationRules: string[] = []
  for (const combination of combinations) {
    if (combination === null || typeof combination !== 'object') continue
    combinationKinds.push(typeof combination.kind === 'string' ? combination.kind : '?')
    if (typeof combination.category === 'string') combinationCategories.push(combination.category)
    if (typeof combination.responseSpectrumRule === 'string') {
      combinationRules.push(combination.responseSpectrumRule)
    }
    const factors = combination.factors
    if (factors === null || factors === undefined || typeof factors !== 'object' || Array.isArray(factors)) continue
    for (const [caseName, rawFactor] of Object.entries(factors)) {
      if (!caseNames.has(caseName)) missingCaseRefs += 1
      if (typeof rawFactor === 'number' && Number.isFinite(rawFactor)) {
        minFactor = minFactor === null ? rawFactor : Math.min(minFactor, rawFactor)
        maxFactor = maxFactor === null ? rawFactor : Math.max(maxFactor, rawFactor)
      }
    }
  }

  const materials = asArray(document.materials)
  const frameSections = asArray(document.frameSections)
  const surfaceSections = asArray(document.surfaceSections)
  const groupedIssues = issueGroups(issues)
  const errorCount = issues.filter((issue) => issue?.severity === 'error').length
  const warningCount = issues.filter((issue) => issue?.severity === 'warning').length

  return {
    counts: documentCounts(document),
    scale: documentScale(document),
    members: {
      byKind: memberKinds,
      length: {
        min: Number.isFinite(minLength) ? minLength : 0,
        max: maxLength,
        total: totalLength,
      },
      zeroLength,
      missingSection,
      missingMaterial,
      bbox: minPoint === null || maxPoint === null ? null : { min: minPoint, max: maxPoint },
    },
    loads: {
      total: loadByPattern.reduce((sum, item) => sum + item.count, 0),
      byKind,
      byDirection,
      byPattern: loadByPattern,
      qRange: minQ === null || maxQ === null ? null : { min: minQ, max: maxQ },
    },
    cases: {
      byType: countBy(cases.map((item) => (typeof item?.type === 'string' ? item.type : '?'))),
      duplicateNames: duplicateNamesOf(cases.map((item) => (typeof item?.name === 'string' ? item.name : ''))),
      missingPatternRefs,
    },
    combinations: {
      byKind: countBy(combinationKinds),
      byCategory: countBy(combinationCategories),
      byResponseSpectrumRule: countBy(combinationRules),
      duplicateNames: duplicateNamesOf(
        combinations.map((item) => (typeof item?.name === 'string' ? item.name : '')),
      ),
      missingCaseRefs,
      factorRange: minFactor === null || maxFactor === null ? null : { min: minFactor, max: maxFactor },
    },
    materials: {
      byKind: countBy(materials.map((item) => (typeof item?.kind === 'string' ? item.kind : '?'))),
      duplicateNames: duplicateNamesOf(
        materials.map((item) => (typeof item?.name === 'string' ? item.name : '')),
      ),
    },
    sections: {
      frameByShape: countBy(
        frameSections.flatMap((item) =>
          asArray(item?.parts).map((part) => (typeof part?.shape === 'string' ? part.shape : '?')),
        ),
      ),
      surface: surfaceSections.length,
      duplicateNames: duplicateNamesOf(
        [...frameSections, ...surfaceSections].map((item) =>
          typeof item?.name === 'string' ? item.name : '',
        ),
      ),
    },
    issues: {
      total: issues.length,
      errorCount,
      warningCount,
      byCode: groupedIssues,
    },
    anomalies: groupedIssues,
    hint:
      '这里只有分组计数、范围与异常样例，没有逐对象清单。需要定位对象时用 struct.query_document 或 struct.get_member / struct.list_joints / struct.list_loads；' +
      '恢复被截断的异常明细用 struct.validate。',
  }
}

/* ─────────────────────────── query ─────────────────────────── */

export const QUERY_COLLECTIONS = [
  'members',
  'joints',
  'loads',
  'patterns',
  'cases',
  'combinations',
  'materials',
  'frame-sections',
  'surface-sections',
  'supports',
  'rigid-links',
] as const
export type QueryCollection = (typeof QUERY_COLLECTIONS)[number]

/** query 的规范参数。 */
export interface QueryDocumentOptions {
  readonly collection: QueryCollection
  readonly limit?: number
  readonly offset?: number
  readonly where?: Readonly<Record<string, unknown>>
  readonly sortBy?: string
  readonly order?: 'asc' | 'desc'
}

/** query 的一页结果。 */
export interface QueryDocumentResult {
  readonly collection: QueryCollection
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly returned: number
  readonly hasMore: boolean
  readonly items: readonly unknown[]
  readonly hint: string
}

function isCollection(value: unknown): value is QueryCollection {
  return typeof value === 'string' && (QUERY_COLLECTIONS as readonly string[]).includes(value)
}

function limitOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return QUERY_LIMIT_DEFAULT
  return Math.min(value, QUERY_LIMIT_MAX)
}

function offsetOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return 0
  return value
}

/** 扁平化一条荷载：`patternId/patternName/loadIndex` 是定位键；节点荷载另给 `joint`。 */
function flattenLoads(document: ProjectDocumentV8): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []
  const patterns = asArray(document.patterns)
  for (const pattern of patterns) {
    const patternId = typeof pattern?.id === 'number' ? pattern.id : 0
    const patternName = typeof pattern?.name === 'string' ? pattern.name : ''
    const loads = asArray(pattern?.loads)
    for (let index = 0; index < loads.length; index += 1) {
      const load = loads[index]
      if (load === null || typeof load !== 'object') continue
      const record = load as unknown as Record<string, unknown>
      rows.push({
        patternId,
        patternName,
        loadIndex: index,
        kind: typeof record['kind'] === 'string' ? record['kind'] : '?',
        ...(typeof record['member'] === 'number' ? { member: record['member'] } : {}),
        ...(typeof record['joint'] === 'number' ? { joint: record['joint'] } : {}),
        ...(typeof record['direction'] === 'string' ? { direction: record['direction'] } : {}),
        load,
      })
    }
  }
  return rows
}

function valueOf(item: unknown, field: string): unknown {
  return item !== null && typeof item === 'object'
    ? (item as Record<string, unknown>)[field]
    : undefined
}

/** 字段筛选：`where` 里的键按相等比较；`nameContains` 是子串（不区分大小写）。 */
function matches(item: unknown, where: Readonly<Record<string, unknown>> | undefined): boolean {
  if (where === undefined) return true
  for (const [key, expected] of Object.entries(where)) {
    if (key === 'nameContains') continue
    if (valueOf(item, key) !== expected) return false
  }
  const needle = typeof where['nameContains'] === 'string' ? where['nameContains'].toLowerCase() : ''
  if (needle !== '') {
    const name = valueOf(item, 'name') ?? valueOf(item, 'patternName')
    if (typeof name !== 'string' || !name.toLowerCase().includes(needle)) return false
  }
  return true
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'string' && typeof right === 'string') return left.localeCompare(right)
  if (left === undefined) return right === undefined ? 0 : 1
  if (right === undefined) return -1
  return String(left).localeCompare(String(right))
}

/**
 * 在文档里按集合 + 筛选 + 排序 + 分页取一页。
 *
 * 不返回整份数组：`items` 永远 ≤ `limit`；`total` 才是筛选后的总数。集合名
 * 不认识 / 参数畸形时退回默认值并继续，不抛异常（工具层要让模型能修参数）。
 */
export function queryDocument(
  document: ProjectDocumentV8,
  options: QueryDocumentOptions,
): QueryDocumentResult {
  const collection = isCollection(options.collection) ? options.collection : 'members'
  const limit = limitOf(options.limit)
  const offset = offsetOf(options.offset)
  const where = options.where !== undefined && options.where !== null && typeof options.where === 'object'
    ? options.where
    : undefined

  let rows: readonly unknown[]
  switch (collection) {
    case 'members':
      rows = asArray(document.members).map(memberSummary)
      break
    case 'joints':
      rows = asArray(document.joints)
        .map(jointSummary)
        .filter((joint): joint is JointSummary => joint !== undefined)
      break
    case 'loads':
      rows = flattenLoads(document)
      break
    case 'patterns':
      rows = asArray(document.patterns).map((pattern) => ({
        id: typeof pattern?.id === 'number' ? pattern.id : 0,
        name: typeof pattern?.name === 'string' ? pattern.name : '',
        kind: typeof pattern?.kind === 'string' ? pattern.kind : '?',
        loadCount: asArray(pattern?.loads).length,
        ...(typeof pattern?.selfWeightMultiplier === 'number'
          ? { selfWeightMultiplier: pattern.selfWeightMultiplier }
          : {}),
      }))
      break
    case 'cases':
      rows = asArray(document.loadCases).map((loadCase) => ({
        name: typeof loadCase?.name === 'string' ? loadCase.name : '',
        type: typeof loadCase?.type === 'string' ? loadCase.type : '?',
        patternCount: asArray(loadCase?.loads).length,
        ...(typeof loadCase?.continuesFrom === 'string'
          ? { continuesFrom: loadCase.continuesFrom }
          : {}),
      }))
      break
    case 'combinations':
      rows = asArray(document.loadCombinations).map((combination) => ({
        name: typeof combination?.name === 'string' ? combination.name : '',
        kind: typeof combination?.kind === 'string' ? combination.kind : '?',
        ...(typeof combination?.category === 'string' ? { category: combination.category } : {}),
        ...(typeof combination?.responseSpectrumRule === 'string'
          ? { responseSpectrumRule: combination.responseSpectrumRule }
          : {}),
        factorCount:
          combination?.factors !== null &&
          combination?.factors !== undefined &&
          typeof combination.factors === 'object' &&
          !Array.isArray(combination.factors)
            ? Object.keys(combination.factors).length
            : 0,
      }))
      break
    case 'materials':
      rows = asArray(document.materials).map((material) => ({
        id: typeof material?.id === 'string' ? material.id : '',
        name: typeof material?.name === 'string' ? material.name : '',
        kind: typeof material?.kind === 'string' ? material.kind : '?',
        ...(typeof material?.grade === 'string' ? { grade: material.grade } : {}),
        E: typeof material?.elastic?.E === 'number' ? material.elastic.E : 0,
      }))
      break
    case 'frame-sections':
      rows = asArray(document.frameSections).map((section) => ({
        id: typeof section?.id === 'string' ? section.id : '',
        name: typeof section?.name === 'string' ? section.name : '',
        family: 'frame',
        kind: typeof section?.kind === 'string' ? section.kind : '?',
        partCount: asArray(section?.parts).length,
        parts: asArray(section?.parts).map((part) =>
          typeof part?.shape === 'string' ? part.shape : '?',
        ),
      }))
      break
    case 'surface-sections':
      rows = asArray(document.surfaceSections).map((section) => ({
        id: typeof section?.id === 'string' ? section.id : '',
        name: typeof section?.name === 'string' ? section.name : '',
        family: 'surface',
        thickness: typeof section?.thickness === 'number' ? section.thickness : 0,
      }))
      break
    case 'supports':
      // 支座是结点属性（ADR-0057）：一行 = 一个带支座的结点，没有支座 id。
      rows = asArray(document.joints)
        .filter((joint) => joint !== null && typeof joint === 'object' && joint.support !== undefined)
        .map((joint) => {
          const support = joint.support!
          return {
            joint: joint.id,
            preset: typeof support.preset === 'string' ? support.preset : '?',
            ...(typeof support.fixed === 'number' ? { fixed: support.fixed } : {}),
          }
        })
      break
    case 'rigid-links':
      rows = asArray(document.rigidLinks).map((link) => ({
        id: typeof link?.id === 'number' ? link.id : 0,
        ...(typeof link?.name === 'string' ? { name: link.name } : {}),
        master: link?.master,
        slave: link?.slave,
        ...(typeof link?.dofs === 'number' ? { dofs: link.dofs } : {}),
      }))
      break
  }

  const filtered = rows.filter((item) => matches(item, where))
  const sortBy = typeof options.sortBy === 'string' && options.sortBy !== '' ? options.sortBy : undefined
  if (sortBy !== undefined) {
    filtered.sort((left, right) => compare(valueOf(left, sortBy), valueOf(right, sortBy)))
    if (options.order === 'desc') filtered.reverse()
  }
  const slice = filtered.slice(offset, offset + limit)
  return {
    collection,
    total: filtered.length,
    offset,
    limit,
    returned: slice.length,
    hasMore: offset + slice.length < filtered.length,
    items: slice,
    hint:
      '一页样本，不是全量。继续读下一页用 offset；按特征缩小范围用 where（如 { kind:"frame", sectionId:3 }）；' +
      'joint 的 id 与坐标用 collection:"joints" 取，不要循环拉完整份文档。',
  }
}

/* ─────────────────────────── 工具 ─────────────────────────── */

function safeIssues(analysis: StructToolDeps['analysis']): readonly DocumentIssue[] {
  try {
    return analysis.documentIssues()
  } catch {
    return []
  }
}

/** 读当前 v7 文档（`document()` 已是唯一出口；未打开时抛可操作错误）。 */
function documentOf(deps: StructToolDeps): ProjectDocumentV8 {
  return deps.analysis.document()
}

/** `struct.get_document_sample`：计数 + 前 N 个样本 + 字段特征。 */
export function getDocumentSampleTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.get_document_sample',
    impact: 'read',
    execution: 'server',
    description:
      '看文档规模与前 N 个样本（默认 10、上限 20）：各类计数、节点 joint / 构件 / 样式 / 工况 / 组合样本、字段特征、荷载与组合规模。' +
      '大文档**先调它**，不要直接 struct.get_document（超过 500 构件 / 1000 荷载会被拒绝）。' +
      '它不返回全量对象，也不返回求解结果。',
    parameters: {
      count: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: SAMPLE_COUNT_MAX,
        description: `每类返回几个样本，缺省 ${SAMPLE_COUNT_DEFAULT}，上限 ${SAMPLE_COUNT_MAX}`,
      },
    },
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: true },
      render: (_args, value) => {
        const sample = value as DocumentSample
        return [
          {
            type: 'text',
            text:
              `文档规模：${sample.counts.joints} 个节点 joint / ${sample.counts.members} 构件 / ` +
              `${sample.counts.loads} 荷载 / ${sample.counts.cases} 工况 / ${sample.counts.combinations} 组合；` +
              `样本每类最多 ${SAMPLE_COUNT_DEFAULT} 个（不是全量）。`,
          },
        ]
      },
    },
    execute(args) {
      return sampleDocument(
        documentOf(deps),
        args.count === undefined ? {} : { count: args.count },
      )
    },
  })
}

/** `struct.get_document_stats`：分组计数、范围、异常。 */
export function getDocumentStatsTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.get_document_stats',
    impact: 'read',
    execution: 'server',
    description:
      '按类型统计当前文档：joint 数 / 构件 byKind（含 link） / 长度范围 / 包围盒 / 缺截面材料、' +
      '荷载 byKind/方向/样式与 q 范围、工况按类型与缺失引用、组合按种类与缺失工况、材料/截面重复名，' +
      '以及 issues 按 code 聚合的异常。' +
      '大文档用它看分布与异常样例；逐对象定位用 struct.query_document。只读，不返回求解结果。',
    parameters: {},
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: true },
      render: (_args, value) => {
        const stats = value as DocumentStats
        return [
          {
            type: 'text',
            text:
              `文档统计：${stats.counts.joints} 个节点 / ${stats.counts.members} 构件 / ${stats.loads.total} 荷载；` +
              `异常 ${stats.issues.errorCount} error / ${stats.issues.warningCount} warning。`,
          },
        ]
      },
    },
    execute() {
      const analysis = deps.analysis
      return statsDocument(documentOf(deps), safeIssues(analysis))
    },
  })
}

/** `struct.query_document`：筛选 / 排序 / 分页取一页。 */
export function queryDocumentTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.query_document',
    impact: 'read',
    execution: 'server',
    description:
      '按集合筛选/排序/分页读取少量对象：collection = members / joints / loads / patterns / cases / combinations / ' +
      'materials / frame-sections / surface-sections / supports / rigid-links。' +
      'nodes 是 **joints**：返回 {id, coords}，是取 joint id 与坐标的主入口。' +
      'where 按字段相等筛选（如 {kind:"frame"}），nameContains 按名字子串；结果只返回一页（默认 50、上限 200）与总数。' +
      '这是大文档定位对象的主入口，不要用 struct.get_document 读整份。',
    parameters: {
      collection: {
        type: 'string',
        required: true,
        enum: QUERY_COLLECTIONS,
        description: '要查的集合',
      },
      limit: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: QUERY_LIMIT_MAX,
        description: `本页条数，缺省 ${QUERY_LIMIT_DEFAULT}，上限 ${QUERY_LIMIT_MAX}`,
      },
      offset: {
        type: 'number',
        integer: true,
        minimum: 0,
        description: '跳过前多少条，缺省 0',
      },
      where: {
        type: 'object',
        properties: {},
        additionalProperties: true,
        description:
          '筛选条件（字段相等），例如 {kind:"frame", sectionId:3}；nameContains 为名字子串（不区分大小写）。',
      },
      sortBy: { type: 'string', description: '排序字段，例如 id / name / kind / member / count' },
      order: { type: 'string', enum: ['asc', 'desc'], description: '排序方向，缺省 asc' },
    },
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: true },
      render: (_args, value) => {
        const page = value as QueryDocumentResult
        return [
          {
            type: 'text',
            text: `${page.collection}：共 ${page.total} 条，本页 ${page.returned} 条（offset ${page.offset}）。`,
          },
        ]
      },
    },
    execute(args) {
      return queryDocument(documentOf(deps), {
        collection: args.collection,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.offset === undefined ? {} : { offset: args.offset }),
        ...(args.where === undefined ? {} : { where: args.where }),
        ...(args.sortBy === undefined ? {} : { sortBy: args.sortBy }),
        ...(args.order === undefined ? {} : { order: args.order }),
      })
    },
  })
}
