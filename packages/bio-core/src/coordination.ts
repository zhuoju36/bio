import { createDisposable } from './disposable.ts'
import type { Disposable } from './disposable.ts'
import type { Guid } from './identity.ts'
import type { BBox, Discipline, DisciplineModel, DisciplineRef, ElementRecord, GeometryRef } from './model.ts'

/** 问题的严重程度。 */
export type IssueSeverity = 'blocker' | 'major' | 'minor' | 'info'

/** 问题的处置状态。 */
export type IssueStatus = 'open' | 'acknowledged' | 'resolved' | 'dismissed'

/**
 * 一个协调问题（冲突）。
 *
 * 例如"暖通管道与结构梁几何碰撞"、"房间净高不足"。
 */
export interface Issue {
  /** 确定性 id：同一规则 + 同一组对象 → 同一 id。重复运行不会产生重复条目。 */
  readonly id: string
  /** 规则标识，如 `mep.pipe.beam-clash`。 */
  readonly rule: string
  readonly severity: IssueSeverity
  readonly status: IssueStatus
  /** 参与冲突的对象，跨专业。 */
  readonly subjects: readonly DisciplineRef[]
  /** 冲突位置（若可定位）。 */
  readonly location?: BBox
  readonly detail: string
  /** ISO-8601 时间戳。 */
  readonly detectedAt: string
  /** 检出该问题的检查器标识（含版本）。 */
  readonly detectedBy: string
}

/** 协调检查的范围。 */
export interface CoordScope {
  /** 限定楼层；未指定表示全项目。 */
  readonly storeys?: readonly Guid[]
  /** 限定空间范围。 */
  readonly bbox?: BBox
}

/**
 * 参与协调的专业。
 *
 * 每个专业模型插件向协调服务注册一个 contributor，
 * 协调服务据此在**各专业模型之间**做交叉检查。
 */
export interface Contributor {
  readonly discipline: Discipline
  readonly model: DisciplineModel
  /**
   * 提供某规则下的候选对象（粗筛）。
   *
   * 检查器先取候选集，再对少量候选做精确几何判定——
   * 全量两两比较在任何真实项目规模下都不可行。
   */
  candidates(rule: string, scope: CoordScope): readonly ElementRecord[]
  /** 取精确几何（用于相交判定）。 */
  geometry(guid: Guid): GeometryRef | undefined
}

/** 一个跨专业冲突检查规则。 */
export interface Checker {
  /** 规则标识，全局唯一。 */
  readonly rule: string
  readonly severity: IssueSeverity
  readonly description: string
  check(scope: CoordScope, contributors: readonly Contributor[]): readonly Issue[]
}

/** 问题列表的过滤条件。 */
export interface IssueFilter {
  readonly status?: IssueStatus
  readonly severity?: IssueSeverity
  readonly rule?: string
  readonly discipline?: Discipline
}

/** 协调服务。平台的核心价值所在。 */
export interface CoordinationService {
  registerContributor(contributor: Contributor): Disposable
  registerChecker(checker: Checker): Disposable
  /** 运行全部检查器，返回本次检出的问题。 */
  run(scope: CoordScope): readonly Issue[]
  /** 查询已知问题。 */
  list(filter?: IssueFilter): readonly Issue[]
  /** 更新问题状态。 */
  setStatus(id: string, status: IssueStatus): void
}

/**
 * 生成确定性的问题 id。
 *
 * 同一规则作用于同一组对象时 id 相同——这让重复运行协调检查成为**幂等**操作，
 * 已确认（acknowledged）的问题不会因为重新检查而"复活"。
 */
export function makeIssueId(rule: string, subjects: readonly DisciplineRef[]): string {
  const key = subjects
    .map((s) => `${s.discipline}:${s.guid}`)
    .sort()
    .join('|')
  return `${rule}@${fnv1a(key)}`
}

/** FNV-1a 32 位哈希，用于生成短且稳定的 id 后缀。 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * 协调服务的内存实现。
 *
 * 状态迁移规则：`run()` 只**新增**问题，不重置已有问题的状态；
 * 已消失的问题标记为 `resolved`，保持历史可追溯。
 */
export class CoordinationServiceImpl implements CoordinationService {
  readonly #contributors = new Map<Discipline, Contributor>()
  readonly #checkers = new Map<string, Checker>()
  readonly #issues = new Map<string, Issue>()

  registerContributor(contributor: Contributor): Disposable {
    this.#contributors.set(contributor.discipline, contributor)
    return createDisposable(() => {
      if (this.#contributors.get(contributor.discipline) === contributor) {
        this.#contributors.delete(contributor.discipline)
      }
    })
  }

  registerChecker(checker: Checker): Disposable {
    this.#checkers.set(checker.rule, checker)
    return createDisposable(() => {
      if (this.#checkers.get(checker.rule) === checker) {
        this.#checkers.delete(checker.rule)
      }
    })
  }

  run(scope: CoordScope): readonly Issue[] {
    const contributors = [...this.#contributors.values()]
    const detected: Issue[] = []
    const now = new Date().toISOString()

    for (const checker of this.#checkers.values()) {
      for (const issue of checker.check(scope, contributors)) {
        detected.push({
          ...issue,
          detectedAt: issue.detectedAt || now,
          status: 'open',
        })
      }
    }

    const seen = new Set<string>()
    for (const issue of detected) {
      seen.add(issue.id)
      const existing = this.#issues.get(issue.id)
      // 保留已有的人工处置状态：重复运行不应把已确认的问题重新打开
      this.#issues.set(issue.id, existing ? { ...issue, status: existing.status } : issue)
    }

    // 本轮未再检出的问题标记为已解决（保留历史，不删除）
    for (const [id, issue] of this.#issues) {
      if (!seen.has(id) && issue.status !== 'resolved' && issue.status !== 'dismissed') {
        this.#issues.set(id, { ...issue, status: 'resolved' })
      }
    }

    return detected
  }

  list(filter?: IssueFilter): readonly Issue[] {
    let items = [...this.#issues.values()]
    if (filter?.status) items = items.filter((i) => i.status === filter.status)
    if (filter?.severity) items = items.filter((i) => i.severity === filter.severity)
    if (filter?.rule) items = items.filter((i) => i.rule === filter.rule)
    if (filter?.discipline) {
      items = items.filter((i) => i.subjects.some((s) => s.discipline === filter.discipline))
    }
    return items
  }

  setStatus(id: string, status: IssueStatus): void {
    const issue = this.#issues.get(id)
    if (!issue) throw new Error(`未知的问题 id: ${id}`)
    this.#issues.set(id, { ...issue, status })
  }
}
