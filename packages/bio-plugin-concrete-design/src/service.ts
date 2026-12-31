/**
 * 混凝土设计**服务面**（`ctx.concreteDesign`）。
 *
 * 职责边界：
 *
 *  - 读写插件自有 sidecar（按文档 guid）；
 *  - 首选项 / 设计组 / 构件覆盖项的增删改与三层继承解析；
 *  - 调用 {@link runConcreteDesign} 做一次验算（只在用户点「运行验算」时由 HTTP 调）；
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

import { memberSummaries, runConcreteDesign, ConcreteDesignError } from './design.ts'
import type { ConcreteAnalysisPort, RunDesignOptions } from './design.ts'
import {
  buildConcreteMemberQuery,
  buildConcreteQuery,
  normalizeLimit,
  normalizeOffset,
  normalizeView,
} from './query.ts'
import { buildConcreteVerificationFlow } from './flow.ts'
import { resultOverviewOf } from './overview.ts'
import type {
  ConcreteMemberDetail,
  ConcreteMemberQueryFilters,
  ConcreteMemberQueryResult,
  ConcreteQueryOptions,
  ConcreteQueryResult,
} from './query.ts'
import { buildReport, DEFAULT_REPORT_UNITS } from './report.ts'
import type { ReportFormat, ReportFile, ReportUnits } from './report.ts'
import { readSidecar, writeSidecar } from './sidecar.ts'
import {
  defaultPreferences,
  rectSpecOfSection,
  resolveMemberDesign,
  validateDesignFields,
  validateGroup,
  validatePreferences,
} from './preferences.ts'
import type {
  ConcreteDesignResult,
  ConcretePreferences,
  ConcreteSidecar,
  ConcreteStateSnapshot,
  ConcreteStateSummarySnapshot,
  DesignFields,
  DesignGroup,
  ResolvedMemberDesign,
} from './types.ts'
import { findFrameSection } from './sections.ts'

/** 服务构造选项。 */
export interface ConcreteDesignServiceOptions {
  readonly analysis: ConcreteAnalysisPort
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
   * 与钢结构同口径：设计参数（混凝土/钢筋强度、保护层、配筋率、D/C 限值、
   * 设计组、构件覆盖项）不进求解 `inputHash`，但会改变验算结论。只看
   * `inputHash` 会让"改了参数后的旧结果"继续被当成有效——D/C 云图与入口
   * 禁用态都必须以这份指纹为准。
   */
  readonly designKey: string
  readonly result: ConcreteDesignResult
}

/** 设计输入指纹：sidecar 三层参数 + 文档里影响验算的牌号/截面/构件定义。 */
function designKeyOf(document: ProjectDocumentV8, state: ConcreteSidecar): string {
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
  readonly state: ConcreteStateSnapshot
  readonly path: string
}

/**
 * 混凝土设计服务。
 *
 * 不继承 cordis `Service`：由 `index.ts` 的插件类持有并 `ctx.provide` 出去，
 * 这样纯 Node 测试可以直接 `new ConcreteDesignService({analysis})`，不需要宿主。
 */
export class ConcreteDesignService {
  readonly #analysis: ConcreteAnalysisPort
  readonly #dataDir: string
  readonly #now: () => Date
  #cachedState: { readonly guid: string; readonly state: ConcreteSidecar; readonly issues: readonly string[] } | undefined
  #cachedResult: CachedResult | undefined

  constructor(options: ConcreteDesignServiceOptions) {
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
      throw new ConcreteDesignError(
        '混凝土设计需要先打开结构文档：' + (error instanceof Error ? error.message : String(error)),
      )
    }
  }

  /** 读取/刷新当前文档的 sidecar 状态。 */
  #state(): { readonly state: ConcreteSidecar; readonly issues: readonly string[] } {
    const guid = this.#document().guid
    if (this.#cachedState?.guid === guid) {
      return { state: this.#cachedState.state, issues: this.#cachedState.issues }
    }
    const read = readSidecar(guid, { dataDir: this.#dataDir, warn: (message) => console.warn(message) })
    this.#cachedState = { guid, state: cloneSidecar(read.sidecar), issues: read.issues }
    return { state: this.#cachedState.state, issues: this.#cachedState.issues }
  }

  /** 保存状态（内存 + 磁盘；先写盘成功再更新内存，避免“界面已改、重启丢失”）。 */
  #save(next: ConcreteSidecar): string {
    const written = writeSidecar(next, { dataDir: this.#dataDir }, this.#now().toISOString())
    this.#cachedState = { guid: written.documentGuid, state: cloneSidecar(written), issues: [] }
    return `${this.#dataDir}/concrete-design/${written.documentGuid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`
  }

  /** 文档里的矩形截面（给 resolveMember 用）。 */
  #documentRect(document: ProjectDocumentV8, memberId: number) {
    const member = document.members.find((candidate) => candidate.id === memberId)
    if (member === undefined) return null
    const section = findFrameSection(document, member)
    return rectSpecOfSection(section)
  }

  /** `GET /api/concrete/state` 的载荷。 */
  snapshot(): ConcreteStateSnapshot {
    const document = this.#document()
    const { state, issues } = this.#state()
    // `analysis.result()` 在工作台里已经做了过期判定：文档/荷载/组合一变就
    // 返回 undefined。所以“有没有可验算的求解结果”就是这一个判断（P331）。
    const analysis = this.#analysis.result()
    const currentHash = analysis?.inputHash
    const currentDesignKey = designKeyOf(document, state)
    const cached = this.#cachedResult
    const result =
      cached !== undefined &&
      cached.documentGuid === document.guid &&
      currentHash === cached.inputHash &&
      cached.designKey === currentDesignKey
        ? cached.result
        : null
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
      resultStale: cached !== undefined && result === null,
      issues,
    }
  }

  /**
   * `GET /api/concrete/state?view=summary` / 紧凑 `run` 用的状态快照：
   * 与 {@link snapshot} 同形，但 `result` 换成摘要视图（不含逐站明细）。
   *
   * 旧消费者继续用 {@link snapshot}（`/state` 默认）即可拿完整结果；
   * 大模型 UI 应走摘要视图，明细再按构件取 `/detail`。
   */
  snapshotSummary(): ConcreteStateSummarySnapshot {
    const snapshot = this.snapshot()
    return {
      ...snapshot,
      result: snapshot.result === null ? null : resultOverviewOf(snapshot.result),
    }
  }

  /** 最近一次成功验算（未过期时）。 */
  result(): ConcreteDesignResult | null {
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
   * 结果对话框的**轻量查询**（P333）：只在用户点「查询」后调用，
   * 默认 `view=filters` 只给候选值/规模，不返回构件/结果表行。
   */
  query(options: ConcreteQueryOptions = {}): ConcreteQueryResult {
    const snapshot = this.snapshot()
    return buildConcreteQuery({
      view: normalizeView(options.view),
      documentGuid: snapshot.documentGuid,
      documentName: snapshot.documentName,
      result: snapshot.result,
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
   * `view=filters` 只给候选值/构件总数；`view=rows` 才按材料/截面/编组/搜索
   * 分页返回构件行，响应里没有 result，避免打开设计组对话框就灌全量构件。
   */
  members(options: ConcreteMemberQueryFilters & {
    readonly view?: 'filters' | 'rows'
    readonly offset?: number
    readonly limit?: number
  } = {}): ConcreteMemberQueryResult {
    const snapshot = this.snapshot()
    return buildConcreteMemberQuery({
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
   * 单个构件的计算过程详情。数据不足时如实返回 `member=null` 与原因，
   * 由客户端明确说明"算不了/未参与"，不编造步骤。
   */
  detail(memberId: number): ConcreteMemberDetail {
    const snapshot = this.snapshot()
    const design = this.resolveMember(memberId)
    const result = snapshot.result
    const member = result?.members.find((candidate) => candidate.memberId === memberId) ?? null
    const memberSummary = snapshot.members.find((candidate) => candidate.id === memberId) ?? null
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
      memberSummary,
      skipped,
      flow: member === null ? null : buildConcreteVerificationFlow(member, design),
    }
  }

  /** 更新首选项（整份或部分字段；合并后校验）。 */
  updatePreferences(patch: Partial<ConcretePreferences>): StateMutation {
    const document = this.#document()
    const { state } = this.#state()
    const merged = { ...state.preferences, ...patch }
    const validated = validatePreferences(merged)
    if (validated.issues.length > 0) {
      throw new ConcreteDesignError(`首选项校验失败：${validated.issues.join('；')}`)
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
    if (group === null) throw new ConcreteDesignError(`设计组校验失败：${issues.join('；')}`)
    const missing = group.memberIds.filter(
      (memberId) => !document.members.some((member) => member.id === memberId),
    )
    if (missing.length > 0) {
      throw new ConcreteDesignError(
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
      throw new ConcreteDesignError(`设计组 ${JSON.stringify(groupId)} 不存在`)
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
      throw new ConcreteDesignError(`构件 ${memberId} 不存在`)
    }
    const issues: string[] = []
    const validated = validateDesignFields(patch, `构件 ${memberId} 覆盖项`, issues)
    if (issues.length > 0) throw new ConcreteDesignError(`构件覆盖项校验失败：${issues.join('；')}`)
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
      throw new ConcreteDesignError(`构件 ${memberId} 没有覆盖项，无需清除`)
    }
    const next: Record<string, unknown> = { ...current }
    if (!Object.hasOwn(next, field)) {
      throw new ConcreteDesignError(`构件 ${memberId} 没有覆盖字段 ${String(field)}，无需清除`)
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
      throw new ConcreteDesignError(`构件 ${memberId} 没有覆盖项，无需清除`)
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
      throw new ConcreteDesignError(`构件 ${memberId} 不存在`)
    }
    return resolveMemberDesign(
      memberId,
      state.preferences,
      state.groups,
      state.memberOverrides,
      this.#documentRect(document, memberId),
    )
  }

  /**
   * **运行验算**（用户点击触发）。
   *
   * 只读最近一次成功求解的结果；不调用求解器。结果按 `inputHash` 缓存，
   * 文档/结果变化后 `result()` 返回 null（过期）。
   */
  run(options: RunDesignOptions = {}): ConcreteDesignResult {
    const document = this.#document()
    const { state } = this.#state()
    const result = runConcreteDesign(this.#analysis, state, options)
    this.#cachedResult = {
      documentGuid: document.guid,
      inputHash: result.inputHash,
      designKey: designKeyOf(document, state),
      result,
    }
    return result
  }

  /** 导出报告（csv / markdown / html）。 */
  report(format: ReportFormat, units: ReportUnits = DEFAULT_REPORT_UNITS): ReportFile {
    const result = this.result()
    if (result === null) {
      throw new ConcreteDesignError(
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
  preferences(): ConcretePreferences {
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
function cloneSidecar(state: ConcreteSidecar): ConcreteSidecar {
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
