/**
 * 钢结构设计**服务面**（`ctx.steelDesign`）。
 *
 * 职责边界：
 *
 *  - 读写插件自有 sidecar（按文档 guid）；
 *  - 首选项 / 设计组 / 构件覆盖项的增删改与三层继承解析；
 *  - 调用 {@link runSteelDesign} 做一次验算（只在用户点「运行验算」时由 HTTP 调）；
 *  - 结果缓存与**过期判定**（绑定求解 inputHash）；
 *  - 报告导出。
 *
 * **不求解**：服务面没有 `runAnalysis`，也不调用 `ctx.structAnalysis.run()`。
 * AI 工具只读（`tools.ts`），运行验算只能由用户界面触发。
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { availableCombinationNames, canonicalizeIr } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import {
  memberSummaries,
  resultOverviewOf,
  runSteelDesign,
  runSteelDesignCompact,
  SteelDesignError,
} from './design.ts'
import { buildSteelVerificationFlow } from './flow.ts'
import type { RunDesignOptions, SteelAnalysisPort } from './design.ts'
import {
  buildSteelMemberQuery,
  buildSteelQuery,
  normalizeLimit,
  normalizeOffset,
  normalizeView,
} from './query.ts'
import type {
  SteelMemberDetail,
  SteelMemberQueryFilters,
  SteelMemberQueryResult,
  SteelQueryOptions,
  SteelQueryResult,
} from './query.ts'
import { DEFAULT_REPORT_UNITS, buildReport } from './report.ts'
import type { ReportUnits } from './report.ts'
import type { ReportFormat } from './report.ts'
import { readSidecar, writeSidecar } from './sidecar.ts'
import {
  defaultPreferences,
  resolveMemberDesign,
  validateDesignFields,
  validateGroup,
  validatePreferences,
} from './preferences.ts'
import type {
  DesignFields,
  DesignGroup,
  ResolvedMemberDesign,
  SteelDesignResult,
  SteelDesignResultOverview,
  SteelMemberResult,
  SteelPreferences,
  SteelSidecar,
  SteelStateSnapshot,
} from './types.ts'

/** 服务构造选项。 */
export interface SteelDesignServiceOptions {
  readonly analysis: SteelAnalysisPort
  /** sidecar 根目录；省略时按 `BIO_DATA_DIR` → `~/.bio`。 */
  readonly dataDir?: string
  /** 测试注入时钟。 */
  readonly now?: () => Date
}

/** 结果缓存。 */
interface CachedResult {
  readonly documentGuid: string
  readonly inputHash: string
  /**
   * 设计输入指纹（sidecar 三层参数 + 文档里的牌号/截面/构件）。
   *
   * 只看 `inputHash` 不够：钢结构设计读的 `material.name`（牌号）与
   * `frameSections` / `members` 是文档数据，而分析 IR 只带 E、截面尺寸等求解
   * 需要的量——把 Q355 改成 Q235（E 相同）可能**不改变** `inputHash`，旧验算
   * 结果却会继续被 `result()` 当成有效。sidecar 的 preferences/groups/
   * memberOverrides 更完全不进分析 IR，改 K/L/β/D-C/抗震等级/分组后同样必须过期。
   *
   * 用 SHA-256 + `canonicalizeIr`（对象键排序、数字规范）而不是 JSON.stringify：
   * 同一份输入的不同键序必须得到同一个指纹，否则保存一次 sidecar 就会误判过期。
   */
  readonly designKey: string
  readonly result: SteelDesignResult
  /** HTTP 轻量结果：只带构件控制项，避免每次 state 都重新映射全量明细。 */
  readonly overview: SteelDesignResultOverview
  /** 本次运行的原始范围（详情按需重算要沿用同样的组合子集）。 */
  readonly runOptions: RunDesignOptions
}

/** 详情重算缓存上限：只缓存最近看过的少数构件，不随模型规模增长。 */
const DETAIL_CACHE_LIMIT = 32

/** 设计输入指纹：sidecar 三层参数 + 文档里影响验算的牌号/截面/构件定义。 */
function designKeyOf(document: ProjectDocumentV8, state: SteelSidecar): string {
  return createHash('sha256')
    .update(
      canonicalizeIr({
        preferences: state.preferences,
        groups: state.groups,
        memberOverrides: state.memberOverrides,
        materials: document.materials,
        frameSections: document.frameSections,
        members: document.members,
        loadCombinations: document.loadCombinations,
      }),
    )
    .digest('hex')
}

/** 一次参数写入的返回。 */
export interface StateMutation {
  readonly state: SteelStateSnapshot
  readonly path: string
}

/**
 * 钢结构设计服务。
 *
 * 不继承 cordis `Service`：由 `index.ts` 的插件类持有并 `ctx.provide` 出去，
 * 这样纯 Node 测试可以直接 `new SteelDesignService({analysis})`，不需要宿主。
 */
export class SteelDesignService {
  readonly #analysis: SteelAnalysisPort
  readonly #dataDir: string
  readonly #now: () => Date
  #cachedState: { readonly guid: string; readonly state: SteelSidecar; readonly issues: readonly string[] } | undefined
  #cachedResult: CachedResult | undefined
  /** 详情按需重算的 LRU（键含 inputHash + 设计指纹 + 构件 id）。 */
  readonly #detailCache = new Map<string, SteelMemberResult>()

  constructor(options: SteelDesignServiceOptions) {
    this.#analysis = options.analysis
    this.#dataDir = resolveDataDir(options.dataDir)
    this.#now = options.now ?? (() => new Date())
  }

  /** sidecar 根目录（诊断/验收用）。 */
  get dataDir(): string {
    return this.#dataDir
  }

  /** 当前文档 guid；未打开文档时抛可操作错误。 */
  documentGuid(): string {
    return this.#document().guid
  }

  #document(): ProjectDocumentV8 {
    try {
      return this.#analysis.document()
    } catch (error) {
      throw new SteelDesignError(
        '钢结构设计需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
      )
    }
  }

  /** 读取/刷新当前文档的 sidecar 状态。 */
  #state(): { readonly state: SteelSidecar; readonly issues: readonly string[] } {
    const guid = this.#document().guid
    const cachedState = this.#cachedState
    if (cachedState !== undefined && cachedState.guid === guid) {
      return { state: cachedState.state, issues: cachedState.issues }
    }
    const read = readSidecar(guid, { dataDir: this.#dataDir, warn: (message) => console.warn(message) })
    const next = { guid, state: cloneSidecar(read.sidecar), issues: read.issues }
    this.#cachedState = next
    return { state: next.state, issues: next.issues }
  }

  /** 保存状态（内存 + 磁盘；先写盘成功再更新内存，避免“界面已改、重启丢失”）。 */
  #save(next: SteelSidecar): string {
    const written = writeSidecar(next, { dataDir: this.#dataDir }, this.#now().toISOString())
    this.#cachedState = { guid: written.documentGuid, state: cloneSidecar(written), issues: [] }
    return `${this.#dataDir}/steel-design/${written.documentGuid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`
  }

  /** `GET /api/steel/state` 的载荷。 */
  snapshot(): SteelStateSnapshot {
    const document = this.#document()
    const { state, issues } = this.#state()
    // `analysis.result()` 在工作台里已经做了过期判定：文档/荷载/组合一变就
    // 返回 undefined。所以“有没有可验算的求解结果”就是这一个判断，不能只看
    // 是否曾经求解过（P331 的「运行验算」禁用态依赖它）。
    const analysis = this.#analysis.result()
    const currentHash = analysis?.inputHash
    const currentDesignKey = designKeyOf(document, state)
    const cached = this.#cachedResult
    const valid =
      cached !== undefined &&
      cached.documentGuid === document.guid &&
      currentHash === cached.inputHash &&
      cached.designKey === currentDesignKey
    const result = valid ? cached.overview : null
    return {
      documentGuid: document.guid,
      documentName: document.name,
      formatVersion: state.formatVersion,
      preferences: state.preferences,
      groups: state.groups,
      memberOverrides: state.memberOverrides,
      members: memberSummaries(document, state),
      combinations: availableCombinationNames(document.loadCombinations, analysis?.result),
      analysisReady: analysis !== undefined,
      result,
      resultStale: cached !== undefined && !valid,
      issues,
    }
  }

  /** 最近一次成功验算的 HTTP 轻量结果（未过期时）。 */
  overview(): SteelDesignResultOverview | null {
    return this.snapshot().result
  }

  /** 最近一次成功验算的**紧凑内部结果**（未过期时；查询/报告/详情使用）。 */
  result(): SteelDesignResult | null {
    const document = this.#document()
    const { state } = this.#state()
    const currentHash = this.#analysis.result()?.inputHash
    const cached = this.#cachedResult
    if (
      cached === undefined ||
      cached.documentGuid !== document.guid ||
      cached.inputHash !== currentHash ||
      cached.designKey !== designKeyOf(document, state)
    ) {
      return null
    }
    return cached.result
  }

  /**
   * 结果对话框的**轻量查询**（P333）。
   *
   * 只在用户点「查询」后由 HTTP 调用；不返回整份 `result`，只返回一页行 +
   * 聚合/候选值。默认 `view=filters` 只给元数据，不加载任何构件/结果表行。
   */
  query(options: SteelQueryOptions = {}): SteelQueryResult {
    const snapshot = this.snapshot()
    const view = normalizeView(options.view)
    return buildSteelQuery({
      view,
      documentGuid: snapshot.documentGuid,
      documentName: snapshot.documentName,
      // 查询要站×组合行；内部紧凑结果仍保留它们（只是不带判据明细），
      // 而 snapshot().result 是纯控制项摘要（B-13）。
      result: this.result(),
      resultStale: snapshot.resultStale,
      members: snapshot.members,
      issues: snapshot.issues,
      filters: {
        ...(options.memberScope === undefined ? {} : { memberScope: options.memberScope }),
        ...(options.memberIds === undefined ? {} : { memberIds: options.memberIds }),
        ...(options.material === undefined ? {} : { material: options.material }),
        ...(options.section === undefined ? {} : { section: options.section }),
        ...(options.group === undefined ? {} : { group: options.group }),
        ...(options.status === undefined ? {} : { status: options.status }),
        ...(options.combination === undefined ? {} : { combination: options.combination }),
        ...(options.query === undefined ? {} : { query: options.query }),
      },
      ...(options.memberIds === undefined ? {} : { memberIds: options.memberIds }),
      offset: normalizeOffset(options.offset),
      limit: normalizeLimit(options.limit),
    })
  }

  /**
   * 设计组构件选择器的**轻量查询**（P340）。
   *
   * 与结果查询分开：`view=filters` 只返回候选值/构件总数（打开设计组对话框
   * 用），`view=rows` 才按材料/截面/编组/搜索分页返回构件行。响应里没有
   * `result`、没有每构件站/组合/判据，避免上万构件时把对话框灌满。
   */
  members(options: SteelMemberQueryFilters & {
    readonly view?: 'filters' | 'rows'
    readonly offset?: number
    readonly limit?: number
  } = {}): SteelMemberQueryResult {
    const snapshot = this.snapshot()
    return buildSteelMemberQuery({
      documentGuid: snapshot.documentGuid,
      documentName: snapshot.documentName,
      members: snapshot.members,
      groups: snapshot.groups,
      view: options.view === 'rows' ? 'rows' : 'filters',
      filters: {
        ...(options.material === undefined ? {} : { material: options.material }),
        ...(options.section === undefined ? {} : { section: options.section }),
        ...(options.group === undefined ? {} : { group: options.group }),
        ...(options.query === undefined ? {} : { query: options.query }),
        ...(options.ids === undefined ? {} : { ids: options.ids }),
      },
      offset: normalizeOffset(options.offset),
      limit: normalizeLimit(options.limit),
    })
  }

  /**
   * 单个构件的**计算过程详情**（行点击）。
   *
   * 只返回一根构件：三层继承后的设计参数 + 结果里的站/组合/判据。数据不足
   * （没跑验算、整根跳过）时如实返回 `member=null` 与原因，不编造步骤。
   */
  detail(memberId: number): SteelMemberDetail {
    const snapshot = this.snapshot()
    const design = this.resolveMember(memberId)
    // 常驻的是紧凑结果（没有逐判据明细）。详情只针对一根构件，按需重算
    // 并放进有上限的 LRU；语义与旧版「打开结果里的该构件」一致。
    const result = this.result()
    const compactMember = result?.members.find((candidate) => candidate.memberId === memberId) ?? null
    const recomputed =
      compactMember === null ? { member: null, error: null } : this.#fullMemberOf(memberId)
    const member = recomputed.member
    const summary = snapshot.members.find((candidate) => candidate.id === memberId) ?? null
    const skipped = result?.skippedMembers.find((candidate) => candidate.memberId === memberId) ?? null
    return {
      documentGuid: snapshot.documentGuid,
      documentName: snapshot.documentName,
      memberId,
      resultReady: result !== null,
      resultStale: snapshot.resultStale,
      generatedAt: result === null ? null : result.generatedAt,
      summary: result === null ? null : result.summary,
      design,
      member,
      memberSummary: summary,
      skipped,
      flow: member === null ? null : buildSteelVerificationFlow(member, design, member.length),
      recomputeError: recomputed.error,
    }
  }

  /**
   * 详情用：按单根构件重算完整判据（带 LRU 上限）。
   *
   * 失败交回明确原因，不吞成 `member: null`——否则前端会把"重算失败"
   * 误显示成"该构件没有验算结果"。
   */
  #fullMemberOf(memberId: number): {
    readonly member: SteelMemberResult | null
    readonly error: string | null
  } {
    const cached = this.#cachedResult
    if (cached === undefined) {
      return { member: null, error: '没有可用的验算结果缓存，无法按需重算该构件。' }
    }
    const key = `${cached.inputHash}|${cached.designKey}|${memberId}`
    const hit = this.#detailCache.get(key)
    if (hit !== undefined) {
      // 命中后移到队尾（Map 插入顺序即 LRU 顺序）。
      this.#detailCache.delete(key)
      this.#detailCache.set(key, hit)
      return { member: hit, error: null }
    }
    const { state } = this.#state()
    let full: SteelDesignResult
    try {
      full = runSteelDesign(this.#analysis, state, {
        ...cached.runOptions,
        memberIds: [memberId],
        // 单根构件重算不触发全量保护（用户已经看过该构件的结果）。
        allowLarge: true,
      })
    } catch (error) {
      return {
        member: null,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    const member = full.members.find((candidate) => candidate.memberId === memberId) ?? null
    if (member === null) {
      return {
        member: null,
        error: `构件 ${memberId} 未能在当前求解结果上重算出完整判据（可能已不满足首版适用范围）。`,
      }
    }
    this.#detailCache.set(key, member)
    while (this.#detailCache.size > DETAIL_CACHE_LIMIT) {
      const oldest = this.#detailCache.keys().next().value
      if (oldest === undefined) break
      this.#detailCache.delete(oldest)
    }
    return { member, error: null }
  }

  /** 更新首选项（整份或部分字段；合并后校验）。 */
  updatePreferences(patch: Partial<SteelPreferences>): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    const merged = { ...state.preferences, ...patch }
    const validated = validatePreferences(merged)
    if (validated.issues.length > 0) {
      throw new SteelDesignError(`首选项校验失败：${validated.issues.join('；')}`)
    }
    const path = this.#save({
      ...state,
      documentGuid: document.guid,
      preferences: validated.value,
    })
    return { state: this.snapshot(), path }
  }

  /** 恢复默认首选项（设计组/覆盖项不动）。 */
  resetPreferences(): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    const path = this.#save({
      ...state,
      documentGuid: document.guid,
      preferences: defaultPreferences(),
    })
    return { state: this.snapshot(), path }
  }

  /** 新建/更新设计组（按 id 覆盖）。 */
  saveGroup(input: unknown): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    const issues: string[] = []
    const group = validateGroup(input, state.groups.length, issues)
    if (group === null) throw new SteelDesignError(`设计组校验失败：${issues.join('；')}`)
    const missing = group.memberIds.filter(
      (memberId) => !document.members.some((member) => member.id === memberId),
    )
    if (missing.length > 0) {
      throw new SteelDesignError(
        `设计组「${group.name}」引用了不存在的构件 ${missing.join('、')}；请从组里移除后再保存。`,
      )
    }
    const groups = state.groups.some((candidate) => candidate.id === group.id)
      ? state.groups.map((candidate) => (candidate.id === group.id ? group : candidate))
      : [...state.groups, group]
    // 一个构件只允许属于一个设计组：从其它组移除（与读盘校验同一条规则）。
    const cleaned = groups.map((candidate) => {
      if (candidate.id === group.id) return candidate
      const memberIds = candidate.memberIds.filter((memberId) => !group.memberIds.includes(memberId))
      return memberIds.length === candidate.memberIds.length ? candidate : { ...candidate, memberIds }
    })
    const path = this.#save({ ...state, documentGuid: document.guid, groups: cleaned })
    return { state: this.snapshot(), path }
  }

  /** 删除设计组（组内覆盖项一并消失；构件覆盖项不受影响）。 */
  deleteGroup(groupId: string): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    if (!state.groups.some((group) => group.id === groupId)) {
      throw new SteelDesignError(`设计组 ${JSON.stringify(groupId)} 不存在`)
    }
    const path = this.#save({
      ...state,
      documentGuid: document.guid,
      groups: state.groups.filter((group) => group.id !== groupId),
    })
    return { state: this.snapshot(), path }
  }

  /** 设置一个构件的覆盖字段（只合并给出的字段；`null` = 显式恢复自动）。 */
  setMemberOverride(memberId: number, patch: unknown): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    if (!document.members.some((member) => member.id === memberId)) {
      throw new SteelDesignError(`构件 ${memberId} 不存在`)
    }
    const issues: string[] = []
    const validated = validateDesignFields(patch, `构件 ${memberId} 覆盖项`, issues)
    if (issues.length > 0) throw new SteelDesignError(`构件覆盖项校验失败：${issues.join('；')}`)
    const previous = state.memberOverrides[String(memberId)] ?? {}
    const merged = mergeFields(previous, validated.fields)
    const memberOverrides = { ...state.memberOverrides }
    if (Object.keys(merged).length === 0) delete memberOverrides[String(memberId)]
    else memberOverrides[String(memberId)] = merged
    const path = this.#save({ ...state, documentGuid: document.guid, memberOverrides })
    return { state: this.snapshot(), path }
  }

  /** 清除一个构件的某个覆盖字段（恢复继承）。 */
  clearMemberOverrideField(memberId: number, field: keyof DesignFields): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    const current = state.memberOverrides[String(memberId)]
    if (current === undefined) {
      throw new SteelDesignError(`构件 ${memberId} 没有覆盖项，无需清除`)
    }
    const next: Record<string, unknown> = { ...current }
    if (!Object.hasOwn(next, field)) {
      throw new SteelDesignError(`构件 ${memberId} 没有覆盖字段 ${String(field)}，无需清除`)
    }
    delete next[field]
    const memberOverrides = { ...state.memberOverrides }
    if (Object.keys(next).length === 0) delete memberOverrides[String(memberId)]
    else memberOverrides[String(memberId)] = next as DesignFields
    const path = this.#save({ ...state, documentGuid: document.guid, memberOverrides })
    return { state: this.snapshot(), path }
  }

  /** 清除一个构件的全部覆盖项。 */
  clearMemberOverride(memberId: number): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    if (state.memberOverrides[String(memberId)] === undefined) {
      throw new SteelDesignError(`构件 ${memberId} 没有覆盖项，无需清除`)
    }
    const memberOverrides = { ...state.memberOverrides }
    delete memberOverrides[String(memberId)]
    const path = this.#save({ ...state, documentGuid: document.guid, memberOverrides })
    return { state: this.snapshot(), path }
  }

  /** 解析一个构件的三层继承（UI 表格用）。 */
  resolveMember(memberId: number): ResolvedMemberDesign {
    const document = this.#document()
    const { state } = this.#state()
    if (!document.members.some((member) => member.id === memberId)) {
      throw new SteelDesignError(`构件 ${memberId} 不存在`)
    }
    return resolveMemberDesign(memberId, state.preferences, state.groups, state.memberOverrides)
  }

  /**
   * **运行验算**（用户点击触发）。
   *
   * 只读最近一次成功求解的结果；不调用求解器。结果按 `inputHash` +
   * **设计输入指纹**缓存：改 sidecar（K/L/β/D-C/抗震等级/分组）或改文档牌号/
   * 截面/构件后 `result()` 返回 null（过期），不会拿旧 D/C 凑合。
   */
  run(options: RunDesignOptions = {}): SteelDesignResult {
    const document = this.#document()
    const { state } = this.#state()
    // 默认路径逐构件折叠：不把全部构件×站×组合的完整判据/inputs 常驻内存（B-13）。
    const result = runSteelDesignCompact(this.#analysis, state, options)
    this.#cachedResult = {
      documentGuid: document.guid,
      inputHash: result.inputHash,
      designKey: designKeyOf(document, state),
      result,
      overview: resultOverviewOf(result),
      runOptions: { ...options },
    }
    // 新结果是新身份；旧详情缓存即使键不同也不该继续占内存。
    this.#detailCache.clear()
    return result
  }

  /**
   * 导出报告（csv / markdown / html）。
   *
   * `units` 是**报告显示单位**（力 + 长度；应力/弯矩自动派生）；省略 = kN-m，
   * 与引入单位系统前的导出逐字一致。只影响导出文本，结果数据仍是 SI。
   */
  report(
    format: ReportFormat,
    units: ReportUnits = DEFAULT_REPORT_UNITS,
  ): { readonly format: ReportFormat; readonly filename: string; readonly content: string; readonly mime: string } {
    const result = this.result()
    if (result === null) {
      throw new SteelDesignError(
        '没有可导出的验算结果（未运行或已过期）；请先点「运行验算」，模型/结果变化后需重新运行。',
      )
    }
    return buildReport(result, format, units)
  }

  /** 设计组列表（只读）。 */
  groups(): readonly DesignGroup[] {
    return this.#state().state.groups
  }

  /** 当前首选项（只读）。 */
  preferences(): SteelPreferences {
    return this.#state().state.preferences
  }

  /** 当前 sidecar 校验问题（只读）。 */
  issues(): readonly string[] {
    return this.#state().issues
  }
}

/** sidecar 根目录解析：配置 > BIO_DATA_DIR > ~/.bio。 */
function resolveDataDir(configured: string | undefined): string {
  if (configured !== undefined && configured.trim() !== '') return resolve(configured)
  const fromEnv = process.env['BIO_DATA_DIR']
  if (fromEnv !== undefined && fromEnv.trim() !== '') return resolve(fromEnv)
  return join(homedir(), '.bio')
}

/** 深拷贝 sidecar（避免调用方改到缓存）。 */
function cloneSidecar(state: SteelSidecar): SteelSidecar {
  return {
    formatVersion: state.formatVersion,
    documentGuid: state.documentGuid,
    preferences: { ...state.preferences },
    groups: state.groups.map((group) => ({
      id: group.id,
      name: group.name,
      memberIds: [...group.memberIds],
      overrides: Object.fromEntries(
        Object.entries(group.overrides).map(([memberId, fields]) => [memberId, { ...fields }]),
      ),
    })),
    memberOverrides: Object.fromEntries(
      Object.entries(state.memberOverrides).map(([memberId, fields]) => [memberId, { ...fields }]),
    ),
    updatedAt: state.updatedAt,
  }
}

/** 合并覆盖字段：null 是有效值（显式恢复自动），不能被 `??` 吞掉。 */
function mergeFields(base: DesignFields, over: DesignFields): DesignFields {
  return { ...base, ...over }
}
