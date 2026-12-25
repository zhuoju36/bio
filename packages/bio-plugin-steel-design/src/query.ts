/**
 * 钢结构结果的**轻量查询层**（P333）。
 *
 * 为什么不再让对话框拉 `GET /api/steel/state`：state 携带整份 `result`
 * （每根构件 × 每站 × 每组合 × 每条判据）。上万构件时一次响应几十 MB，
 * 打开对话框就把主线程卡住。结果对话框现在只在用户点「查询」后调用
 * `/api/steel/query`，服务端在**已缓存的验算结果**上做交集筛选、分页、
 * 统计聚合，返回一页行（默认 200，最多 500）+ 聚合数字。
 *
 * 本模块是纯函数：不读文件、不碰 HTTP，服务面只负责把当前结果与文档状态
 * 传进来。这样「六个筛选维度取交集」「统计口径」「分位数」都能在
 * `node --test` 里直接钉住。
 *
 * ## 筛选语义（全部 AND）
 *
 * | 维度 | 取值 |
 * |---|---|
 * | 构件范围 | `all`（全部构件）/ `selected`（调用方给出的当前选中构件 id） |
 * | 材料 | 构件牌号（钢） |
 * | 截面 | `sectionLabel` |
 * | 编组 | 设计组名；未编组统一为「（未编组）」 |
 * | 状态 | `pass` / `fail` / `skipped` |
 * | 组合 | 控制组合名（控制项）或逐站行的组合名 |
 * | 搜索 | 构件名/id、判据 id/label、条文、组合、截面、材料 |
 *
 * 「控制项」与「结果表」共用同一套筛选；控制项每根构件一行，结果表
 * 每站×组合一行。统计只对**控制项**口径（每构件一个包络 D/C）聚合，
 * 与 D/C 云图、`summary.maxDc` 同一口径。
 */

import { isOutOfDomainDc } from './design.ts'
import type {
  CheckStatus,
  DesignGroup,
  SteelCheckResult,
  SteelDesignResult,
  SteelDesignSummary,
  SteelMemberResult,
  SteelMemberSummary,
  SkippedMember,
} from './types.ts'
import type { SteelVerificationFlow } from './flow.ts'

/** 查询视图。 */
export const STEEL_QUERY_VIEWS = ['filters', 'governing', 'stations', 'stats', 'system'] as const
export type SteelQueryView = (typeof STEEL_QUERY_VIEWS)[number]

/** 默认页大小；与客户端分页控件一致。 */
export const STEEL_QUERY_DEFAULT_LIMIT = 200

/** 单页上限：再大就失去"轻量"的意义。 */
export const STEEL_QUERY_MAX_LIMIT = 500

/** 统计散点/柱状图最多带多少点（统计数字本身仍覆盖全部筛选结果）。 */
export const STEEL_STATS_POINT_LIMIT = 2000

/** 未编组的统一显示名（筛选值与展示都用它）。 */
export const STEEL_UNGROUPED_LABEL = '（未编组）'

/** 直方图分桶边界：0–1.5 每 0.2 一桶，最后一桶上不封顶。 */
export const STEEL_HISTOGRAM_EDGES: readonly number[] = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.5]

/** 六个筛选维度 + 搜索。 */
export interface SteelQueryFilters {
  readonly memberScope?: 'all' | 'selected'
  /** 「当前选中构件」的 id；memberScope='selected' 且为空时结果为空（如实）。 */
  readonly memberIds?: readonly number[]
  readonly material?: string
  readonly section?: string
  readonly group?: string
  readonly status?: string
  readonly combination?: string
  readonly query?: string
}

/** 查询参数。 */
export interface SteelQueryOptions extends SteelQueryFilters {
  readonly view?: SteelQueryView
  readonly offset?: number
  readonly limit?: number
}

/** 控制项行（每根构件一行）。 */
export interface SteelGoverningRow {
  readonly memberId: number
  readonly name: string
  readonly section: string
  readonly material: string
  readonly group: string
  readonly sectionClass: string
  readonly lambdaX: number | null
  readonly lambdaY: number | null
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
}

/** 逐站行（每站×组合一行）。 */
export interface SteelStationRow {
  readonly memberId: number
  readonly name: string
  readonly section: string
  readonly material: string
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
  readonly Vy: number
  readonly Vz: number
  /** 扭矩（N·m；首版无分布扭矩）。 */
  readonly T: number
  readonly dc: number | null
  readonly checkId: string | null
  readonly checkLabel: string | null
  readonly provision: string | null
  readonly status: CheckStatus
  readonly seismic: boolean
  readonly gammaRE: number
}

/** 统计点（散点/柱状图用；按控制项口径）。 */
export interface SteelDcPoint {
  readonly memberId: number
  readonly name: string
  readonly dc: number
  readonly status: CheckStatus
  readonly group: string
  readonly section: string
}

/** 直方图桶；`to === null` 表示上不封顶。 */
export interface SteelHistogramBin {
  readonly from: number
  readonly to: number | null
  readonly count: number
}

/** D/C 统计特征。 */
export interface SteelDcStats {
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
  readonly histogram: readonly SteelHistogramBin[]
  readonly points: readonly SteelDcPoint[]
  readonly pointsTruncated: boolean
}

/** 筛选下拉的候选值（从完整结果算，不受当前筛选影响，用户才能放宽条件）。 */
export interface SteelQueryFacets {
  readonly materials: readonly string[]
  readonly sections: readonly string[]
  readonly groups: readonly string[]
  readonly statuses: readonly string[]
  readonly combinations: readonly string[]
}

/** 查询响应。 */
export interface SteelQueryResult {
  readonly view: SteelQueryView
  readonly documentGuid: string
  readonly documentName: string
  readonly resultReady: boolean
  readonly resultStale: boolean
  readonly generatedAt: string | null
  readonly summary: SteelDesignSummary | null
  readonly facets: SteelQueryFacets
  /** 当前文档的构件数（不是验算结果里的构件数；无结果时也能显示规模）。 */
  readonly memberCount: number
  readonly rows: readonly (SteelGoverningRow | SteelStationRow)[]
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly stats: SteelDcStats | null
  readonly systemChecks: readonly SteelCheckResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly notes: readonly string[]
  readonly issues: readonly string[]
}

/** 构件详情（行点击 → 计算过程对话框）。 */
export interface SteelMemberDetail {
  readonly documentGuid: string
  readonly documentName: string
  readonly memberId: number
  readonly resultReady: boolean
  readonly resultStale: boolean
  readonly generatedAt: string | null
  readonly summary: SteelDesignSummary | null
  /** 三层继承后的设计参数（sidecar 权威）。 */
  readonly design: object
  /** 验算结果里的构件；没有结果/被整根跳过时为 null。 */
  readonly member: SteelMemberResult | null
  /**
   * 文档层的构件摘要（id/名称/文档截面/材料/长度）。
   *
   * P340：计算过程对话框的「截面/材料/长度」标签页在没有验算结果时也要能
   * 展示这些**输入侧**信息；结果构件里的数值（A/W/λ 等）仍只在 `member` 中。
   */
  readonly memberSummary: SteelMemberSummary | null
  readonly skipped: SkippedMember | null
  /** 完整验算流程图 + 实际路径；没有构件结果时为 null。 */
  readonly flow: SteelVerificationFlow | null
  /**
   * 单构件详情按需重算失败的原因；`null` = 未尝试或重算成功。
   *
   * 与「构件不在结果里 / 被整根跳过」（`member === null` 且 `recomputeError === null`）
   * 区分：重算失败是服务端/模型状态问题，不是"该构件没有验算结果"。
   */
  readonly recomputeError: string | null
}

/** 视图归一化：未知值按 `filters`（只给元数据，绝不默认拉全量行）。 */
export function normalizeView(value: unknown): SteelQueryView {
  return typeof value === 'string' && (STEEL_QUERY_VIEWS as readonly string[]).includes(value)
    ? (value as SteelQueryView)
    : 'filters'
}

/** 页大小归一化：非法/负数回默认，超过上限夹到上限。 */
export function normalizeLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return STEEL_QUERY_DEFAULT_LIMIT
  return Math.min(STEEL_QUERY_MAX_LIMIT, Math.floor(value))
}

/** 偏移量归一化：非法/负数回 0。 */
export function normalizeOffset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

/** 构件所属编组名（未编组统一显示名）。 */
export function groupLabelOf(member: { readonly groupName?: string }): string {
  return typeof member.groupName === 'string' && member.groupName !== ''
    ? member.groupName
    : STEEL_UNGROUPED_LABEL
}

/** 控制项行。 */
export function governingRowOf(member: SteelMemberResult): SteelGoverningRow {
  const governing = member.governing
  return {
    memberId: member.memberId,
    name: member.name,
    section: member.sectionLabel,
    material: member.grade,
    group: groupLabelOf(member),
    sectionClass: member.sectionClass,
    lambdaX: finiteOrNull(member.lambdaX),
    lambdaY: finiteOrNull(member.lambdaY),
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
    status:
      governing === null
        ? 'skipped'
        : governing.status === undefined
          ? rowStatus(governing.dc)
          : governing.status,
  }
}

/** 逐站行（站×组合）。 */
export function stationRowsOf(member: SteelMemberResult): SteelStationRow[] {
  const rows: SteelStationRow[] = []
  for (const station of member.stations ?? []) {
    for (const combination of station.combinations ?? []) {
      const governing = governingCheckOf(combination)
      rows.push({
        memberId: member.memberId,
        name: member.name,
        section: member.sectionLabel,
        material: member.grade,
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
        Vy: combination.Vy,
        Vz: combination.Vz,
        T: combination.T,
        dc: governing === null ? null : finiteOrNull(governing.dc),
        checkId: governing === null ? null : governing.id,
        checkLabel: governing === null ? null : governing.label,
        provision: governing === null ? null : governing.provision,
        status:
          governing === null
            ? 'skipped'
            : governing.status === undefined
              ? rowStatus(governing.dc)
              : governing.status,
        seismic: combination.seismic === true,
        gammaRE: combination.gammaRE,
      })
    }
  }
  return rows
}

/** 所有控制项行（未筛选，按结果里的构件顺序）。 */
export function governingRowsOf(result: SteelDesignResult | null): SteelGoverningRow[] {
  if (result === null || !Array.isArray(result.members)) return []
  return result.members.map((member) => governingRowOf(member))
}

/** 所有逐站行（未筛选）。 */
export function stationRowsOfResult(result: SteelDesignResult | null): SteelStationRow[] {
  if (result === null || !Array.isArray(result.members)) return []
  return result.members.flatMap((member) => stationRowsOf(member))
}

/**
 * 六个维度取交集 + 搜索。
 *
 * @param rows 控制项行或逐站行
 * @param filters 查询过滤条件
 * @param memberIds 当前选中构件 id（仅 `memberScope='selected'` 时使用）
 */
export function filterQueryRows<T extends SteelGoverningRow | SteelStationRow>(
  rows: readonly T[],
  filters: SteelQueryFilters,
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

/** 筛选候选值：从完整结果算，保持首次出现顺序。 */
export function facetsOf(result: SteelDesignResult | null): SteelQueryFacets {
  if (result === null || !Array.isArray(result.members)) {
    return { materials: [], sections: [], groups: [], statuses: [], combinations: [] }
  }
  const materials = new Set<string>()
  const sections = new Set<string>()
  const groups = new Set<string>()
  const statuses = new Set<string>()
  for (const member of result.members) {
    materials.add(member.grade)
    sections.add(member.sectionLabel)
    groups.add(groupLabelOf(member))
    const governing = member.governing
    statuses.add(
      governing === null
        ? 'skipped'
        : governing.status === undefined
          ? rowStatus(governing.dc)
          : governing.status,
    )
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
export const STEEL_MEMBER_QUERY_DEFAULT_LIMIT = 200
/** 设计组构件行的单页上限。 */
export const STEEL_MEMBER_QUERY_MAX_LIMIT = 500

/** 设计组构件行：只带选择/分页需要的字段，不含验算结果。 */
export interface SteelMemberRow {
  readonly id: number
  readonly name: string
  readonly kind: string
  readonly section: string
  readonly material: string
  readonly length: number
  readonly group: string
}

/** 构件筛选下拉的候选值（从文档全部构件算，不受当前筛选影响）。 */
export interface SteelMemberFacets {
  readonly materials: readonly string[]
  readonly sections: readonly string[]
  readonly groups: readonly string[]
}

/** 构件查询的筛选/分页参数。 */
export interface SteelMemberQueryFilters {
  readonly material?: string
  readonly section?: string
  readonly group?: string
  readonly query?: string
  /** 按 id 精确取行（载入已有设计组时让已选构件保持可见）。 */
  readonly ids?: readonly number[]
}

/** 构件查询响应：`view=filters` 时只给候选值/总数，`rows` 为空。 */
export interface SteelMemberQueryResult {
  readonly documentGuid: string
  readonly documentName: string
  readonly memberCount: number
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly view: 'filters' | 'rows'
  readonly rows: readonly SteelMemberRow[]
  readonly facets: SteelMemberFacets
  /** 设计组列表（打开/保存后刷新左侧“已有设计组”用；不含构件摘要）。 */
  readonly groups: readonly DesignGroup[]
}

/** 构件摘要 → 一行（缺字段统一显示 `—`，不猜）。 */
export function memberRowOf(member: SteelMemberSummary): SteelMemberRow {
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

/** 材料/截面/编组候选值：从**文档全部构件**算，保持首次出现顺序。 */
export function memberFacetsOf(rows: readonly SteelMemberRow[]): SteelMemberFacets {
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

/** 构件行筛选：材料/截面/编组/搜索取交集；`ids` 给定时只保留这些 id。 */
export function filterMemberRows(
  rows: readonly SteelMemberRow[],
  filters: SteelMemberQueryFilters,
): SteelMemberRow[] {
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

/** 构件查询的完整响应（纯函数；HTTP 层只做参数解析）。 */
export function buildSteelMemberQuery(input: {
  readonly documentGuid: string
  readonly documentName: string
  readonly members: readonly SteelMemberSummary[]
  readonly groups: readonly DesignGroup[]
  readonly view: 'filters' | 'rows'
  readonly filters: SteelMemberQueryFilters
  readonly offset: number
  readonly limit: number
}): SteelMemberQueryResult {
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

/**
 * 控制项口径的 D/C 统计。
 *
 * 只统计**有有限 D/C** 的控制项；`skipped`（无可用判据）计入 `count` 但不
 * 参与均值/分位数（不把缺失当 0）。`overLimitCount` 严格 `dc > 1`。
 */
export function dcStatsOf(rows: readonly SteelGoverningRow[]): SteelDcStats {
  const values: number[] = []
  const points: SteelDcPoint[] = []
  let overLimitCount = 0
  for (const row of rows) {
    if (typeof row.dc !== 'number' || isOutOfDomainDc(row.dc)) continue
    values.push(row.dc)
    if (row.dc > 1) overLimitCount += 1
    if (points.length < STEEL_STATS_POINT_LIMIT) {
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

/** 构建完整查询响应。 */
export function buildSteelQuery(input: {
  readonly view: SteelQueryView
  readonly documentGuid: string
  readonly documentName: string
  readonly result: SteelDesignResult | null
  readonly resultStale: boolean
  readonly members: readonly SteelMemberSummary[]
  readonly issues: readonly string[]
  readonly filters: SteelQueryFilters
  /** 当前选中构件 id（仅 `filters.memberScope='selected'` 时使用）。 */
  readonly memberIds?: readonly number[]
  readonly offset: number
  readonly limit: number
}): SteelQueryResult {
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

function haystackOf(row: SteelGoverningRow | SteelStationRow): string {
  return [
    String(row.memberId),
    row.name,
    row.section,
    row.material,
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
function memberHaystackOf(row: SteelMemberRow): string {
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
  readonly checks?: readonly {
    readonly dc: number | null
    readonly id?: string
    readonly label?: string
    readonly provision?: string
    readonly status?: CheckStatus
  }[]
  readonly governingCheck?: {
    readonly dc: number | null
    readonly id: string
    readonly label: string
    readonly provision: string
    readonly status: CheckStatus
  }
}): {
  readonly dc: number | null
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly status?: CheckStatus
} | null {
  // 紧凑结果（B-13）没有 checks，只有控制判据摘要。
  if (combination.governingCheck !== undefined) {
    const compact = combination.governingCheck
    return {
      dc: compact.dc,
      id: compact.id,
      label: compact.label,
      provision: compact.provision,
      status: compact.status,
    }
  }
  let best: {
    readonly dc: number | null
    readonly id: string
    readonly label: string
    readonly provision: string
    readonly status?: CheckStatus
  } | null = null
  for (const check of combination.checks ?? []) {
    if (typeof check.dc !== 'number' || !Number.isFinite(check.dc)) continue
    if (best === null || check.dc > (best.dc ?? -Infinity)) {
      best = {
        dc: check.dc,
        id: check.id ?? '',
        label: check.label ?? '',
        provision: check.provision ?? '',
        ...(check.status === undefined ? {} : { status: check.status }),
      }
    }
  }
  return best
}

/** 分位数（线性插值，与常见统计软件 type-7 一致）。 */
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
export function histogramOf(sortedValues: readonly number[]): SteelHistogramBin[] {
  const bins: SteelHistogramBin[] = []
  for (let index = 0; index < STEEL_HISTOGRAM_EDGES.length; index += 1) {
    const from = STEEL_HISTOGRAM_EDGES[index] ?? 0
    const to = index + 1 < STEEL_HISTOGRAM_EDGES.length ? STEEL_HISTOGRAM_EDGES[index + 1] ?? null : null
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
