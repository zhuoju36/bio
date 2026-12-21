/**
 * 混凝土设计结果的**轻量查询层**（P333）。
 *
 * 与钢结构的 `query.ts` 同一职责：结果对话框只在用户点「查询」后调用
 * `/api/concrete/query`，服务端在已缓存结果上做六维交集筛选、分页与 D/C
 * 统计聚合，**不再把整份 result 灌给浏览器**（上万构件会卡死对话框）。
 *
 * 口径与钢结构一致：
 *
 * | 维度 | 取值 |
 * |---|---|
 * | 构件范围 | `all` / `selected`（当前选中构件 id） |
 * | 材料 | 混凝土强度等级（`C30` 等） |
 * | 截面 | `sectionLabel`（矩形柱 500×500 等） |
 * | 编组 | 设计组名；未编组统一「（未编组）」 |
 * | 状态 | `pass` / `fail` / `skipped` |
 * | 组合 | 控制组合 / 逐站行组合 |
 * | 搜索 | 构件名/id、判据 id/label、条文、组合、截面、材料 |
 */

import type {
  CheckStatus,
  ConcreteCheckResult,
  ConcreteDesignResult,
  ConcreteDesignSummary,
  ConcreteMemberResult,
  ConcreteMemberSummary,
  DesignGroup,
  SkippedMember,
} from './types.ts'
import type { ConcreteVerificationFlow } from './flow.ts'

/** 查询视图。 */
export const CONCRETE_QUERY_VIEWS = ['filters', 'governing', 'stations', 'stats', 'system'] as const
export type ConcreteQueryView = (typeof CONCRETE_QUERY_VIEWS)[number]

/** 默认页大小。 */
export const CONCRETE_QUERY_DEFAULT_LIMIT = 200

/** 单页上限。 */
export const CONCRETE_QUERY_MAX_LIMIT = 500

/** 统计图最多带多少点。 */
export const CONCRETE_STATS_POINT_LIMIT = 2000

/** 未编组统一显示名。 */
export const CONCRETE_UNGROUPED_LABEL = '（未编组）'

/** 直方图分桶边界。 */
export const CONCRETE_HISTOGRAM_EDGES: readonly number[] = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.5]

/** 六维筛选 + 搜索。 */
export interface ConcreteQueryFilters {
  readonly memberScope?: 'all' | 'selected'
  readonly memberIds?: readonly number[]
  readonly material?: string
  readonly section?: string
  readonly group?: string
  readonly status?: string
  readonly combination?: string
  readonly query?: string
}

/** 查询参数。 */
export interface ConcreteQueryOptions extends ConcreteQueryFilters {
  readonly view?: ConcreteQueryView
  readonly offset?: number
  readonly limit?: number
}

/** 控制项行。 */
export interface ConcreteGoverningRow {
  readonly memberId: number
  readonly name: string
  readonly role: 'beam' | 'column'
  readonly section: string
  readonly material: string
  readonly longitudinalGrade: string
  readonly stirrupGrade: string
  readonly group: string
  readonly station: number | null
  readonly combination: string | null
  /** 结果分支语义（ADR-0075）；缺省按普通静力组合读取。 */
  readonly combinationKind?: 'static' | 'envelope'
  /** 包络组合的来源分支（min/max）；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  readonly checkId: string | null
  readonly checkLabel: string | null
  readonly provision: string | null
  readonly dc: number | null
  readonly status: CheckStatus
  readonly longitudinalNote: string
  readonly stirrupNote: string
}

/** 逐站行。 */
export interface ConcreteStationRow {
  readonly memberId: number
  readonly name: string
  readonly role: 'beam' | 'column'
  readonly section: string
  readonly material: string
  readonly longitudinalGrade: string
  readonly group: string
  readonly station: number
  readonly ratio: number
  readonly combination: string
  /** 结果分支语义（ADR-0075）；缺省按普通静力组合读取。 */
  readonly combinationKind?: 'static' | 'envelope'
  /** 包络组合的来源分支（min/max）；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vz: number
  readonly asRequired: number | null
  readonly asRequiredTotal: number | null
  readonly asvRequired: number | null
  readonly rho: number | null
  readonly dc: number | null
  readonly checkId: string | null
  readonly checkLabel: string | null
  readonly provision: string | null
  readonly status: CheckStatus
  readonly seismic: boolean
  readonly gammaRE: number
}

/** 统计点。 */
export interface ConcreteDcPoint {
  readonly memberId: number
  readonly name: string
  readonly dc: number
  readonly status: CheckStatus
  readonly group: string
  readonly section: string
}

/** 直方图桶。 */
export interface ConcreteHistogramBin {
  readonly from: number
  readonly to: number | null
  readonly count: number
}

/** D/C 统计特征。 */
export interface ConcreteDcStats {
  readonly count: number
  readonly checkedCount: number
  readonly mean: number | null
  readonly min: number | null
  readonly max: number | null
  readonly overLimitCount: number
  readonly overLimitRatio: number | null
  readonly quantiles: {
    readonly p50: number | null
    readonly p75: number | null
    readonly p90: number | null
    readonly p95: number | null
    readonly p99: number | null
  }
  readonly histogram: readonly ConcreteHistogramBin[]
  readonly points: readonly ConcreteDcPoint[]
  readonly pointsTruncated: boolean
}

/** 候选值。 */
export interface ConcreteQueryFacets {
  readonly materials: readonly string[]
  readonly sections: readonly string[]
  readonly groups: readonly string[]
  readonly statuses: readonly string[]
  readonly combinations: readonly string[]
}

/** 查询响应。 */
export interface ConcreteQueryResult {
  readonly view: ConcreteQueryView
  readonly documentGuid: string
  readonly documentName: string
  readonly resultReady: boolean
  readonly resultStale: boolean
  readonly generatedAt: string | null
  readonly summary: ConcreteDesignSummary | null
  readonly facets: ConcreteQueryFacets
  readonly memberCount: number
  readonly rows: readonly (ConcreteGoverningRow | ConcreteStationRow)[]
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly stats: ConcreteDcStats | null
  readonly systemChecks: readonly ConcreteCheckResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly notes: readonly string[]
  readonly issues: readonly string[]
}

/** 构件详情。 */
export interface ConcreteMemberDetail {
  readonly documentGuid: string
  readonly documentName: string
  readonly memberId: number
  readonly resultReady: boolean
  readonly resultStale: boolean
  readonly generatedAt: string | null
  readonly summary: ConcreteDesignSummary | null
  readonly design: object
  readonly member: ConcreteMemberResult | null
  /**
   * 文档层的构件摘要（id/名称/文档截面/材料/长度）。
   *
   * P340：没有验算结果时「截面/材料/长度」标签页仍要能显示输入侧信息；
   * 结果构件里的 b/h/配筋等仍只在 `member` 中。
   */
  readonly memberSummary: ConcreteMemberSummary | null
  readonly skipped: SkippedMember | null
  /** 完整验算流程图 + 实际路径；没有构件结果时为 null。 */
  readonly flow: ConcreteVerificationFlow | null
}

/** 视图归一化。 */
export function normalizeView(value: unknown): ConcreteQueryView {
  return typeof value === 'string' && (CONCRETE_QUERY_VIEWS as readonly string[]).includes(value)
    ? (value as ConcreteQueryView)
    : 'filters'
}

/** 页大小归一化。 */
export function normalizeLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return CONCRETE_QUERY_DEFAULT_LIMIT
  return Math.min(CONCRETE_QUERY_MAX_LIMIT, Math.floor(value))
}

/** 偏移量归一化。 */
export function normalizeOffset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

/** 编组显示名。 */
export function groupLabelOf(member: { readonly groupName?: string }): string {
  return typeof member.groupName === 'string' && member.groupName !== ''
    ? member.groupName
    : CONCRETE_UNGROUPED_LABEL
}

/** 控制项行。 */
export function governingRowOf(member: ConcreteMemberResult): ConcreteGoverningRow {
  const governing = member.governing
  return {
    memberId: member.memberId,
    name: member.name,
    role: member.role,
    section: member.sectionLabel,
    material: member.concreteGrade,
    longitudinalGrade: member.longitudinalGrade,
    stirrupGrade: member.stirrupGrade,
    group: groupLabelOf(member),
    station: governing === null ? null : finiteOrNull(governing.station),
    combination: governing === null ? null : governing.combination,
    ...(governing === null || governing.combinationKind === undefined
      ? {}
      : { combinationKind: governing.combinationKind }),
    ...(governing === null || governing.envelopeBranch === undefined
      ? {}
      : { envelopeBranch: governing.envelopeBranch }),
    checkId: governing === null ? null : governing.checkId,
    checkLabel: governing === null ? null : governing.checkLabel,
    provision: governing === null ? null : governing.provision,
    dc: governing === null ? null : finiteOrNull(governing.dc),
    status: rowStatus(governing === null ? null : governing.dc),
    longitudinalNote: member.longitudinalBars?.note ?? '—',
    stirrupNote: member.stirrups?.note ?? '—',
  }
}

/** 逐站行。 */
export function stationRowsOf(member: ConcreteMemberResult): ConcreteStationRow[] {
  const rows: ConcreteStationRow[] = []
  for (const station of member.stations ?? []) {
    for (const combination of station.combinations ?? []) {
      const governing = governingCheckOf(combination)
      rows.push({
        memberId: member.memberId,
        name: member.name,
        role: member.role,
        section: member.sectionLabel,
        material: member.concreteGrade,
        longitudinalGrade: member.longitudinalGrade,
        group: groupLabelOf(member),
        station: station.station,
        ratio: station.ratio,
        combination: combination.combination,
        ...(combination.combinationKind === undefined
          ? {}
          : { combinationKind: combination.combinationKind }),
        ...(combination.envelopeBranch === undefined
          ? {}
          : { envelopeBranch: combination.envelopeBranch }),
        N: combination.N,
        Mx: combination.Mx,
        My: combination.My,
        Vz: combination.Vz,
        asRequired: combination.asRequired,
        asRequiredTotal: combination.asRequiredTotal,
        asvRequired: combination.asvRequired,
        rho: combination.rho,
        dc: governing === null ? null : finiteOrNull(governing.dc),
        checkId: governing === null ? null : governing.id,
        checkLabel: governing === null ? null : governing.label,
        provision: governing === null ? null : governing.provision,
        status: rowStatus(governing === null ? null : governing.dc),
        seismic: combination.seismic === true,
        gammaRE: combination.gammaRE,
      })
    }
  }
  return rows
}

/** 控制项全量。 */
export function governingRowsOf(result: ConcreteDesignResult | null): ConcreteGoverningRow[] {
  if (result === null || !Array.isArray(result.members)) return []
  return result.members.map((member) => governingRowOf(member))
}

/** 逐站全量。 */
export function stationRowsOfResult(result: ConcreteDesignResult | null): ConcreteStationRow[] {
  if (result === null || !Array.isArray(result.members)) return []
  return result.members.flatMap((member) => stationRowsOf(member))
}

/** 六维交集 + 搜索。 */
export function filterQueryRows<T extends ConcreteGoverningRow | ConcreteStationRow>(
  rows: readonly T[],
  filters: ConcreteQueryFilters,
  memberIds: readonly number[] = [],
): T[] {
  const selected = new Set(Array.isArray(memberIds) ? memberIds : [])
  const scope = filters.memberScope === 'selected' ? 'selected' : 'all'
  const material = textFilter(filters.material)
  const section = textFilter(filters.section)
  const group = textFilter(filters.group)
  const status = textFilter(filters.status)
  const combination = textFilter(filters.combination)
  const query = textFilter(filters.query)
  return rows.filter((row) => {
    if (scope === 'selected' && !selected.has(row.memberId)) return false
    if (material !== null && row.material !== material) return false
    if (section !== null && row.section !== section) return false
    if (group !== null && row.group !== group) return false
    if (status !== null && row.status !== status) return false
    if (combination !== null && row.combination !== combination) return false
    if (query !== null && !haystackOf(row).includes(query)) return false
    return true
  })
}

/** 候选值。 */
export function facetsOf(result: ConcreteDesignResult | null): ConcreteQueryFacets {
  if (result === null || !Array.isArray(result.members)) {
    return { materials: [], sections: [], groups: [], statuses: [], combinations: [] }
  }
  const materials = new Set<string>()
  const sections = new Set<string>()
  const groups = new Set<string>()
  const statuses = new Set<string>()
  for (const member of result.members) {
    materials.add(member.concreteGrade)
    sections.add(member.sectionLabel)
    groups.add(groupLabelOf(member))
    const governing = member.governing
    statuses.add(rowStatus(governing === null ? null : governing.dc))
  }
  return {
    materials: [...materials],
    sections: [...sections],
    groups: [...groups],
    statuses: orderStatuses([...statuses]),
    combinations: Array.isArray(result.combinations) ? [...result.combinations] : [],
  }
}

/* ─────────────────────── 设计组构件轻量查询（P340） ─────────────────────── */

/** 设计组构件行的默认页大小。 */
export const CONCRETE_MEMBER_QUERY_DEFAULT_LIMIT = 200
/** 设计组构件行的单页上限。 */
export const CONCRETE_MEMBER_QUERY_MAX_LIMIT = 500

/** 设计组构件行：只带选择/分页需要的字段，不含验算结果。 */
export interface ConcreteMemberRow {
  readonly id: number
  readonly name: string
  readonly kind: string
  readonly section: string
  readonly material: string
  readonly length: number
  readonly group: string
}

/** 构件筛选下拉的候选值。 */
export interface ConcreteMemberFacets {
  readonly materials: readonly string[]
  readonly sections: readonly string[]
  readonly groups: readonly string[]
}

/** 构件查询的筛选/分页参数。 */
export interface ConcreteMemberQueryFilters {
  readonly material?: string
  readonly section?: string
  readonly group?: string
  readonly query?: string
  readonly ids?: readonly number[]
}

/** 构件查询响应。 */
export interface ConcreteMemberQueryResult {
  readonly documentGuid: string
  readonly documentName: string
  readonly memberCount: number
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly view: 'filters' | 'rows'
  readonly rows: readonly ConcreteMemberRow[]
  readonly facets: ConcreteMemberFacets
  /** 设计组列表（打开/保存后刷新“已有设计组”用；不含构件摘要）。 */
  readonly groups: readonly DesignGroup[]
}

/** 构件摘要 → 一行。 */
export function memberRowOf(member: ConcreteMemberSummary): ConcreteMemberRow {
  return {
    id: member.id,
    name: member.name,
    kind: member.kind,
    section: member.sectionName ?? '—',
    material: member.materialName ?? '—',
    length: member.length,
    group: groupLabelOf(member),
  }
}

/** 材料/截面/编组候选值。 */
export function memberFacetsOf(rows: readonly ConcreteMemberRow[]): ConcreteMemberFacets {
  const materials = new Set<string>()
  const sections = new Set<string>()
  const groups = new Set<string>()
  for (const row of rows) {
    if (row.material !== '—') materials.add(row.material)
    if (row.section !== '—') sections.add(row.section)
    groups.add(row.group)
  }
  return { materials: [...materials], sections: [...sections], groups: [...groups] }
}

/** 构件行筛选（材料/截面/编组/搜索/ids 取交集）。 */
export function filterMemberRows(
  rows: readonly ConcreteMemberRow[],
  filters: ConcreteMemberQueryFilters,
): ConcreteMemberRow[] {
  const material = textFilter(filters.material)
  const section = textFilter(filters.section)
  const group = textFilter(filters.group)
  const query = textFilter(filters.query)
  const ids = Array.isArray(filters.ids) && filters.ids.length > 0 ? new Set(filters.ids) : null
  return rows.filter((row) => {
    if (ids !== null && !ids.has(row.id)) return false
    if (material !== null && row.material !== material) return false
    if (section !== null && row.section !== section) return false
    if (group !== null && row.group !== group) return false
    if (query !== null && !memberHaystackOf(row).includes(query)) return false
    return true
  })
}

/** 构件查询的完整响应（纯函数）。 */
export function buildConcreteMemberQuery(input: {
  readonly documentGuid: string
  readonly documentName: string
  readonly members: readonly ConcreteMemberSummary[]
  readonly groups: readonly DesignGroup[]
  readonly view: 'filters' | 'rows'
  readonly filters: ConcreteMemberQueryFilters
  readonly offset: number
  readonly limit: number
}): ConcreteMemberQueryResult {
  const allRows = input.members.map((member) => memberRowOf(member))
  const filtered = filterMemberRows(allRows, input.filters)
  const total = filtered.length
  const offset = input.view === 'filters' ? 0 : Math.min(input.offset, total)
  return {
    documentGuid: input.documentGuid,
    documentName: input.documentName,
    memberCount: allRows.length,
    total,
    offset,
    limit: input.limit,
    view: input.view,
    rows: input.view === 'filters' ? [] : filtered.slice(offset, offset + input.limit),
    facets: memberFacetsOf(allRows),
    groups: input.groups,
  }
}

/** 控制项口径 D/C 统计。 */
export function dcStatsOf(rows: readonly ConcreteGoverningRow[]): ConcreteDcStats {
  const values: number[] = []
  const points: ConcreteDcPoint[] = []
  let overLimitCount = 0
  for (const row of rows) {
    if (typeof row.dc !== 'number' || !Number.isFinite(row.dc)) continue
    values.push(row.dc)
    if (row.dc > 1) overLimitCount += 1
    if (points.length < CONCRETE_STATS_POINT_LIMIT) {
      points.push({
        memberId: row.memberId,
        name: row.name,
        dc: row.dc,
        status: row.status,
        group: row.group,
        section: row.section,
      })
    }
  }
  if (values.length === 0) {
    return {
      count: rows.length,
      checkedCount: 0,
      mean: null,
      min: null,
      max: null,
      overLimitCount: 0,
      overLimitRatio: null,
      quantiles: { p50: null, p75: null, p90: null, p95: null, p99: null },
      histogram: histogramOf([]),
      points: [],
      pointsTruncated: false,
    }
  }
  values.sort((left, right) => left - right)
  const sum = values.reduce((total, value) => total + value, 0)
  return {
    count: rows.length,
    checkedCount: values.length,
    mean: round(sum / values.length),
    min: round(values[0] ?? 0),
    max: round(values[values.length - 1] ?? 0),
    overLimitCount,
    overLimitRatio: round(overLimitCount / values.length),
    quantiles: {
      p50: percentile(values, 50),
      p75: percentile(values, 75),
      p90: percentile(values, 90),
      p95: percentile(values, 95),
      p99: percentile(values, 99),
    },
    histogram: histogramOf(values),
    points,
    pointsTruncated: values.length > points.length,
  }
}

/** 构建查询响应。 */
export function buildConcreteQuery(input: {
  readonly view: ConcreteQueryView
  readonly documentGuid: string
  readonly documentName: string
  readonly result: ConcreteDesignResult | null
  readonly resultStale: boolean
  readonly members: readonly ConcreteMemberSummary[]
  readonly issues: readonly string[]
  readonly filters: ConcreteQueryFilters
  readonly memberIds?: readonly number[]
  readonly offset: number
  readonly limit: number
}): ConcreteQueryResult {
  const result = input.result
  const facets = facetsOf(result)
  const base = {
    view: input.view,
    documentGuid: input.documentGuid,
    documentName: input.documentName,
    resultReady: result !== null,
    resultStale: input.resultStale,
    generatedAt: result === null ? null : result.generatedAt,
    summary: result === null ? null : result.summary,
    facets,
    memberCount: input.members.length,
    issues: input.issues,
  }

  if (input.view === 'filters') {
    return {
      ...base,
      rows: [],
      total: result === null ? 0 : result.members.length,
      offset: 0,
      limit: input.limit,
      stats: null,
      systemChecks: [],
      skippedMembers: [],
      notes: [],
    }
  }
  if (input.view === 'system') {
    return {
      ...base,
      rows: [],
      total: 0,
      offset: 0,
      limit: input.limit,
      stats: null,
      systemChecks: result === null ? [] : [...result.systemChecks],
      skippedMembers: result === null ? [] : [...result.skippedMembers],
      notes: result === null ? [] : [...result.notes],
    }
  }
  if (input.view === 'stats') {
    const governing = filterQueryRows(governingRowsOf(result), input.filters, input.memberIds ?? [])
    return {
      ...base,
      rows: [],
      total: governing.length,
      offset: 0,
      limit: input.limit,
      stats: dcStatsOf(governing),
      systemChecks: [],
      skippedMembers: [],
      notes: [],
    }
  }
  const rows =
    input.view === 'stations'
      ? filterQueryRows(stationRowsOfResult(result), input.filters, input.memberIds ?? [])
      : filterQueryRows(governingRowsOf(result), input.filters, input.memberIds ?? [])
  const total = rows.length
  const offset = Math.min(input.offset, total)
  return {
    ...base,
    rows: rows.slice(offset, offset + input.limit),
    total,
    offset,
    limit: input.limit,
    stats: null,
    systemChecks: [],
    skippedMembers: [],
    notes: [],
  }
}

/* ────────────────────────────── 内部 ────────────────────────────── */

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function textFilter(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

function haystackOf(row: ConcreteGoverningRow | ConcreteStationRow): string {
  return [
    String(row.memberId),
    row.name,
    row.section,
    row.material,
    row.longitudinalGrade,
    row.group,
    row.checkId ?? '',
    row.checkLabel ?? '',
    row.provision ?? '',
    row.combination ?? '',
  ]
    .join(' ')
    .toLowerCase()
}

/** 构件行搜索：构件号/名称/类型/截面/材料/编组。 */
function memberHaystackOf(row: ConcreteMemberRow): string {
  return [String(row.id), row.name, row.kind, row.section, row.material, row.group]
    .join(' ')
    .toLowerCase()
}

function rowStatus(dc: number | null): CheckStatus {
  if (dc === null) return 'skipped'
  return dc > 1 ? 'fail' : 'pass'
}

function orderStatuses(statuses: readonly string[]): string[] {
  const order = ['fail', 'pass', 'skipped']
  return order.filter((status) => statuses.includes(status))
}

function governingCheckOf(combination: {
  readonly checks?: readonly { readonly dc: number | null }[]
}): { readonly dc: number | null; readonly id: string; readonly label: string; readonly provision: string } | null {
  let best: { readonly dc: number | null; readonly id: string; readonly label: string; readonly provision: string } | null = null
  for (const check of combination.checks ?? []) {
    if (typeof check.dc !== 'number' || !Number.isFinite(check.dc)) continue
    if (best === null || check.dc > (best.dc ?? -Infinity)) {
      best = {
        dc: check.dc,
        id: (check as { readonly id?: string }).id ?? '',
        label: (check as { readonly label?: string }).label ?? '',
        provision: (check as { readonly provision?: string }).provision ?? '',
      }
    }
  }
  return best
}

/** 分位数（线性插值）。 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return round(sorted[0] ?? 0)
  const rank = ((sorted.length - 1) * p) / 100
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const weight = rank - lower
  const a = sorted[lower] ?? 0
  const b = sorted[upper] ?? a
  return round(a + (b - a) * weight)
}

/** 直方图分桶。 */
export function histogramOf(sortedValues: readonly number[]): ConcreteHistogramBin[] {
  const bins: ConcreteHistogramBin[] = []
  for (let index = 0; index < CONCRETE_HISTOGRAM_EDGES.length; index += 1) {
    const from = CONCRETE_HISTOGRAM_EDGES[index] ?? 0
    const to = index + 1 < CONCRETE_HISTOGRAM_EDGES.length ? CONCRETE_HISTOGRAM_EDGES[index + 1] ?? null : null
    let count = 0
    for (const value of sortedValues) {
      if (value < from) continue
      if (to !== null && value >= to) continue
      count += 1
    }
    bins.push({ from, to, count })
  }
  return bins
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}
