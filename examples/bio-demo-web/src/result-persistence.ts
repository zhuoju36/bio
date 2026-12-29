/**
 * 结果持久化的**接线层**（P150）：把 `result-store.ts` 的纯文件操作接到工作台
 * 服务面，并钉住几条不可让步的顺序 / 一致性规则。
 *
 * ## 为什么要独立一层
 *
 * `result-store.ts` 只回答"怎么安全地读写一个文件"；本层回答"什么时候写、
 * 写失败时内存要不要回滚"。后者是**用户可见的语义**，必须能脱离 HTTP 与真实
 * 求解器单测（假 service + 临时目录），所以不塞进 `server.ts` 的路由里。
 *
 * ## 顺序契约（P150 增补：解锁删除结果必须内存 + 磁盘一起删）
 *
 * - **清空结果** `/api/struct/results/clear`：先删当前 inputHash 的持久文件，
 *   成功后才清内存。删文件失败 → 返回 500，**不清内存、不动模型锁**；客户端
 *   的解锁流程因此保持锁定（见 `model-lock.js`：清结果失败不调解锁接口）。
 *   内存清空失败（极少见）→ 把刚删的文件按清空前的 run 写回，保持两边一致。
 * - **删除单/多工况**：先删当前持久文件，成功后才删内存结果；再用删除后的
 *   `service.result()` 重新落盘（没有剩余结果就只删）。保存失败 → 回滚内存到
 *   删除前（`adoptRun(previous)`，同一 inputHash 所以合法）并尽力把旧文件写回，
 *   返回 500。任何失败路径都不允许"内存删了、磁盘还在"——否则重启会把用户
 *   已经删掉的工况重新变出来。
 *
 * ## 写盘失败不影响求解
 *
 * `/api/solve` 的保存失败只记 warning 并返回 `{ saved: false }`：求解本身已经
 * 成功，结果仍在内存与响应里；持久化是"重启后还能看到"的增强，不能反过来
 * 把一次成功求解变成失败。但**清空/删除**是用户明确要求删东西，写失败必须
 * 如实返回失败，不能静默当作已删。
 *
 * ## 串行化
 *
 * 结果文件是"读旧 → 合并 → 写回"的读改写。求解保存、清空、删工况可能在不同
 * 路由里交错触发，同一 guid/hash 的两个并发读改写会丢结果。这里用一个进程内
 * Promise 队列表把本层的所有磁盘操作串起来（服务端同一时刻只解一次，队列
 * 长度实际很小）。
 */

import { hashCaseAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { caseResultsFailureOf } from './case-results.ts'
import type { CaseResultsFailure } from './case-results.ts'
import { clearResultsRequest } from './clear-results.ts'
import type { ClearResultsFailure, ClearResultsSuccess } from './clear-results.ts'
import {
  deleteRun,
  loadRun,
  pruneResults,
  saveRunFragment,
} from './result-store.ts'
import type { PruneResultsReport, ResultQuota, SaveRunResult } from './result-store.ts'

/**
 * 本层对工作台服务的最小依赖。
 *
 * 用结构化类型而不是整个 `StructAnalysisService`：测试可以只实现这四个方法，
 * 不用构造一份真工作台。`derivedModel()` 的返回可以带更多字段（真实的
 * `fingerprint` / `memberToElements`），结构兼容。
 */
export interface ResultPersistenceService {
  document(): ProjectDocumentV8
  derivedModel(): { readonly model: AnalysisModel } | undefined
  result(): AnalysisRun | undefined
  adoptRun(run: AnalysisRun): AnalysisRun
  /**
   * 可选：当前文档的持久化结果绑定（guid + inputHash）。
   *
   * 提供时优先使用；它与 `derivedModel()` / `hashCaseAnalysisModel()` 同源（只含
   * 工况输入，不含组合定义），但会把哈希写进工作台的 revision 缓存，随后的
   * `adoptRun` 可直接命中，避免同一份大模型在打开路径上被完整哈希两次。
   * 不提供时退回旧路径。
   */
  resultCacheBinding?(): { readonly guid: string; readonly inputHash: string } | undefined
}

/** 写一次求解结果的返回。失败时 `saved:false` + 可读原因，**不抛**。 */
export interface PersistRunOutcome {
  readonly saved: boolean
  readonly path?: string
  readonly bytes?: number
  readonly error?: string
}

/** 清空结果的返回（HTTP 层按 `status` 决定状态码）。 */
export type ClearResultsOutcome =
  | (ClearResultsSuccess & { readonly status: 200 })
  | (ClearResultsFailure & { readonly status: 400 | 500 })

/** 删除工况结果成功：带回删除后的 run（HTTP 层用它的状态表重画徽标）。 */
export interface CaseResultsDeleted {
  readonly ok: true
  readonly run: AnalysisRun
  readonly status: 200
}

/** 删除工况结果的返回；失败时 400 = 请求/服务拒绝，500 = 持久化失败。 */
export type DeleteCaseResultsOutcome =
  | CaseResultsDeleted
  | (CaseResultsFailure & { readonly status: 400 | 500 })

/** 测试注入点：生产代码不传，使用真实文件实现。 */
export interface ResultPersistenceDeps {
  readonly loadRun: typeof loadRun
  readonly saveRunFragment: typeof saveRunFragment
  readonly deleteRun: typeof deleteRun
  readonly pruneResults: typeof pruneResults
}

/** 工厂选项。`resultsRoot` 由宿主传入（`BIO_RESULTS_DIR` 或 `<DATA_DIR>/struct-results`）。 */
export interface ResultPersistenceOptions {
  readonly resultsRoot: string
  readonly quota?: Partial<ResultQuota> | undefined
  readonly warn?: ((message: string) => void) | undefined
  /**
   * 采纳持久化结果前的**口径兼容性期望**（当前实际/期望的后端与内核版本）。
   *
   * 缺省（返回 `undefined`）= 不做额外检查，保持既有恢复语义。当前调用方在
   * 本进程内已经解过至少一次时，用最近一次求解的 provenance 作为期望；跨后端
   * （wasm ↔ native）或内核版本不同即视为"口径不同/已过期"，不静默采纳。
   * 这里**不**把 backend/kernelVersion 加进 inputHash（那是 IR 哈希的契约）。
   */
  readonly cacheExpectation?: (() => CachedResultExpectation | undefined) | undefined
  /**
   * 仅供测试：注入失败/探测调用顺序的实现。生产路径不传，避免多一套可配置面。
   */
  readonly deps?: Partial<ResultPersistenceDeps> | undefined
}

/** 采纳缓存时比对的口径（来自当前实际后端 / 内核版本）。 */
export interface CachedResultExpectation {
  readonly backend?: 'wasm' | 'native' | 'remote'
  readonly kernelVersion?: string
}

export interface CachedResultCompatibility {
  readonly compatible: boolean
  readonly reason?: string
}

/**
 * 结果缓存与当前口径的兼容性（纯函数，便于单测）。
 *
 * 只做最低要求的检查：缓存 provenance 的 `backend` / `kernelVersion` 与当前期望
 * 不一致时判为不兼容（口径不同，应提示重算）；缺少字段时不臆断（保持旧缓存可恢复）。
 */
export function cachedResultCompatibility(
  run: AnalysisRun,
  expectation: CachedResultExpectation | undefined,
): CachedResultCompatibility {
  if (expectation === undefined) return { compatible: true }
  const provenance = run.result.provenance
  if (expectation.backend !== undefined && provenance.backend !== expectation.backend) {
    return {
      compatible: false,
      reason:
        `缓存结果由 ${provenance.backend ?? '未知'} 后端计算，当前后端为 ${expectation.backend}：` +
        '口径不同（已过期），不静默复用；请重新求解。',
    }
  }
  if (
    expectation.kernelVersion !== undefined &&
    provenance.kernelVersion !== undefined &&
    provenance.kernelVersion !== expectation.kernelVersion
  ) {
    return {
      compatible: false,
      reason:
        `缓存结果的内核版本 ${provenance.kernelVersion} 与当前 ${expectation.kernelVersion} 不同：` +
        '口径不同（已过期），不静默复用；请重新求解。',
    }
  }
  return { compatible: true }
}

/** 接线后的结果持久化门面。 */
export interface ResultPersistence {
  /** 求解成功后保存（保存失败只 warning，不改变求解结果）。 */
  persistSolvedRun(service: ResultPersistenceService, run: AnalysisRun): Promise<PersistRunOutcome>
  /** 打开成功后按当前派生 hash 恢复；没有文件 / 坏文件 / 过期都是 null。 */
  restoreForOpen(service: ResultPersistenceService): Promise<AnalysisRun | null>
  /** 清空结果：先删磁盘文件、成功后再清内存。 */
  clearResults(
    service: ResultPersistenceService & Pick<StructAnalysisService, 'clearResults'>,
  ): Promise<ClearResultsOutcome>
  /** 删除工况结果：先删磁盘、再删内存、再按剩余结果重写；失败回滚。 */
  deleteCaseResults(
    service: ResultPersistenceService & Pick<StructAnalysisService, 'deleteCaseResults'>,
    caseNames: readonly string[],
  ): Promise<DeleteCaseResultsOutcome>
  /** 按配额清一次旧文件（启动时调用；写后也会调用）。 */
  prune(): Promise<PruneResultsReport>
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 当前文档的 guid；未打开 / 读不到返回 undefined（不是异常控制流）。 */
function documentGuidOf(service: Pick<ResultPersistenceService, 'document'>): string | undefined {
  try {
    const guid = service.document().guid
    return typeof guid === 'string' && guid !== '' ? guid : undefined
  } catch {
    return undefined
  }
}

/**
 * 当前"文档 guid + 派生输入哈希"。
 *
 * 与工作台 `result()` 的判据同源：`inputHash = hashCaseAnalysisModel(derivedModel().model)`。
 * 工作台若提供 `resultCacheBinding()`，优先用它（同一判据，但哈希进入工作台
 * 的 revision 缓存，`adoptRun` 不再重复计算）；否则按原路径现算。
 * 派生失败 / 分析被禁止时返回 undefined——此时没有可持久化/可恢复的输入，
 * 静默跳过是正确语义（打开坏文档不能因为结果缓存而失败）。
 */
function analysisSnapshotOf(
  service: Pick<
    ResultPersistenceService,
    'document' | 'derivedModel' | 'resultCacheBinding'
  >,
): { readonly guid: string; readonly inputHash: string } | undefined {
  try {
    if (typeof service.resultCacheBinding === 'function') {
      return service.resultCacheBinding()
    }
    const guid = service.document().guid
    const derived = service.derivedModel()
    if (derived === undefined) return undefined
    return { guid, inputHash: hashCaseAnalysisModel(derived.model) }
  } catch {
    return undefined
  }
}

/** "这份 run 还有结果内容吗"——只有 statuses 全是 not-run 不算有结果。 */
function hasResultPayload(run: AnalysisRun): boolean {
  const cases = run.result.cases ?? {}
  const combinations = run.result.combinations ?? {}
  return Object.keys(cases).length > 0 || Object.keys(combinations).length > 0
}

/**
 * 创建接线门面。
 *
 * 队列是**每个门面独立**的：测试可以并发跑多个临时目录，互不阻塞。
 */
export function createResultPersistence(options: ResultPersistenceOptions): ResultPersistence {
  const resultsRoot = options.resultsRoot
  const warn = options.warn ?? ((message: string) => console.warn(`[bio-demo] ${message}`))
  const deps: ResultPersistenceDeps = {
    loadRun: options.deps?.loadRun ?? loadRun,
    saveRunFragment: options.deps?.saveRunFragment ?? saveRunFragment,
    deleteRun: options.deps?.deleteRun ?? deleteRun,
    pruneResults: options.deps?.pruneResults ?? pruneResults,
  }

  let tail: Promise<unknown> = Promise.resolve()
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    // 前一个任务失败不能阻断后一个：then 的成功/失败分支都接到同一任务上，
    // 队列尾只吞掉结果本身，错误仍原样交给各自的调用方。
    const next = tail.then(task, task)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async function pruneQuietly(): Promise<void> {
    try {
      await deps.pruneResults(resultsRoot, {
        ...(options.quota?.keepHashesPerGuid === undefined
          ? {}
          : { keepHashesPerGuid: options.quota.keepHashesPerGuid }),
        ...(options.quota?.maxTotalBytes === undefined
          ? {}
          : { maxTotalBytes: options.quota.maxTotalBytes }),
        warn,
      })
    } catch (error) {
      // GC 失败不是保存失败：文件已经安全写入，配额只是上限。
      warn(`清理旧结果缓存失败（不影响本次保存）：${messageOf(error)}`)
    }
  }

  /** 尽力把一份 run 写回磁盘（失败只 warning）。回滚路径用。 */
  async function restoreFileBestEffort(
    guid: string,
    run: AnalysisRun,
    reason: string,
  ): Promise<void> {
    try {
      await deps.saveRunFragment({ resultsRoot, guid, run, warn })
    } catch (error) {
      warn(`${reason}时写回旧结果文件失败：${messageOf(error)}`)
    }
  }

  return {
    async persistSolvedRun(service, run) {
      return enqueue(async () => {
        const guid = documentGuidOf(service)
        if (guid === undefined) {
          // 求解成功但读不到文档 guid：只可能是服务在请求期间被换掉（profile
          // 切换）。不把求解响应变成失败，只记 warning。
          const message = '求解结果未持久化：读不到当前文档 guid（服务可能已切换）。'
          warn(message)
          return { saved: false, error: message }
        }
        try {
          const saved: SaveRunResult = await deps.saveRunFragment({
            resultsRoot,
            guid,
            run,
            warn,
          })
          await pruneQuietly()
          return { saved: true, path: saved.path, bytes: saved.bytes }
        } catch (error) {
          const message = messageOf(error)
          warn(`保存求解结果失败（不影响本次求解响应）：${message}`)
          return { saved: false, error: message }
        }
      })
    },

    async restoreForOpen(service) {
      return enqueue(async () => {
        const snapshot = analysisSnapshotOf(service)
        if (snapshot === undefined) return null
        const loaded = await deps.loadRun(resultsRoot, snapshot.guid, snapshot.inputHash, {
          warn,
        })
        if (loaded === null) return null
        const compatibility = cachedResultCompatibility(
          loaded,
          options.cacheExpectation?.(),
        )
        if (!compatibility.compatible) {
          warn(`不恢复缓存结果：${compatibility.reason ?? '口径不兼容。'}`)
          return null
        }
        try {
          // adoptRun 会再比一次 inputHash（同源判据）；这里恢复的正是当前
          // 派生结果，所以合法。失败只 warning：打开不能因为缓存而失败。
          service.adoptRun(loaded)
          return loaded
        } catch (error) {
          warn(`恢复求解结果失败（不影响打开）：${messageOf(error)}`)
          return null
        }
      })
    },

    async clearResults(service) {
      return enqueue(async () => {
        const snapshot = analysisSnapshotOf(service)
        const previous = (() => {
          try {
            return service.result()
          } catch {
            return undefined
          }
        })()
        // 1. 先删持久文件：删除失败 → 内存的结果与锁状态保持不动。
        if (snapshot !== undefined) {
          try {
            await deps.deleteRun(resultsRoot, snapshot.guid, snapshot.inputHash)
          } catch (error) {
            const message = messageOf(error)
            warn(`清空结果失败：无法删除持久化结果文件，内存结果与锁定状态保持不变：${message}`)
            return {
              ok: false as const,
              status: 500 as const,
              error: {
                code: 'result-persist-failed',
                message:
                  `删除持久化结果失败：${message}。` +
                  '内存中的结果与模型锁定状态保持不变（解锁未完成）；请修复结果目录权限后重试。',
                field: 'result',
              },
            }
          }
        }
        // 2. 再清内存（clearResultsRequest 不会抛，失败折成 { ok:false }）。
        const cleared = clearResultsRequest(service)
        if (!cleared.ok) {
          // 内存清空没成功：把刚删的文件按清空前的 run 写回，避免"内存还在、
          // 磁盘已没"的半删状态。写回失败只能如实 warning（下一次写会覆盖）。
          if (snapshot !== undefined && previous !== undefined) {
            await restoreFileBestEffort(snapshot.guid, previous, '清空结果失败回滚')
          }
          return { ...cleared, status: 400 as const }
        }
        return { ...cleared, status: 200 as const }
      })
    },

    async deleteCaseResults(service, caseNames) {
      return enqueue(async () => {
        const snapshot = analysisSnapshotOf(service)
        const previous = (() => {
          try {
            return service.result()
          } catch {
            return undefined
          }
        })()
        // 1. 先删当前 hash 的持久文件：失败 → 内存完全不动。
        if (snapshot !== undefined) {
          try {
            await deps.deleteRun(resultsRoot, snapshot.guid, snapshot.inputHash)
          } catch (error) {
            const message = messageOf(error)
            warn(`删除工况结果失败：无法删除持久化结果文件，内存结果保持不变：${message}`)
            return {
              ok: false as const,
              status: 500 as const,
              error: {
                code: 'result-persist-failed',
                message:
                  `删除持久化结果失败：${message}。` +
                  '内存中的结果保持不变（本次没有删掉任何工况）；请修复结果目录权限后重试。',
                field: 'result',
              },
            }
          }
        }
        // 2. 删内存（级联规则只在工作台实现一份）。
        let run: AnalysisRun
        try {
          run = service.deleteCaseResults(caseNames)
        } catch (error) {
          // 服务拒绝（工况不存在 / 没结果 / 已过期）：把文件按删除前状态写回。
          if (snapshot !== undefined && previous !== undefined) {
            await restoreFileBestEffort(snapshot.guid, previous, '删除工况结果失败回滚')
          }
          return { ...caseResultsFailureOf(error), status: 400 as const }
        }
        if (snapshot === undefined) {
          // 没有可分析输入就没有持久文件可写；内存已删，返回成功（磁盘本来
          // 就没有当前 hash 的文件）。
          return { ok: true as const, run, status: 200 as const }
        }
        // 3. 按删除后的结果重写；没有剩余结果就保持"只删不写"。
        if (!hasResultPayload(run)) {
          return { ok: true as const, run, status: 200 as const }
        }
        try {
          await deps.saveRunFragment({ resultsRoot, guid: snapshot.guid, run, warn })
        } catch (error) {
          const message = messageOf(error)
          // 内存删除已经发生：回滚到删除前的 run（同一 hash，adoptRun 合法），
          // 再尽力把旧文件写回。做不到时仍返回失败，绝不报告"已删成功"。
          if (previous !== undefined) {
            try {
              service.adoptRun(previous)
            } catch (rollbackError) {
              warn(`删除工况结果失败后回滚内存失败：${messageOf(rollbackError)}`)
            }
            await restoreFileBestEffort(snapshot.guid, previous, '删除工况结果失败回滚')
          }
          warn(`删除工况结果失败：删除后的结果无法写回磁盘，已回滚内存：${message}`)
          return {
            ok: false as const,
            status: 500 as const,
            error: {
              code: 'result-persist-failed',
              message:
                `删除结果已撤销：删除后的结果无法写回磁盘（${message}）。` +
                '内存结果已回滚，磁盘与内存保持删除前的状态；请修复结果目录权限后重试。',
              field: 'result',
            },
          }
        }
        return { ok: true as const, run, status: 200 as const }
      })
    },

    async prune() {
      return enqueue(async () => {
        try {
          return await deps.pruneResults(resultsRoot, {
            ...(options.quota?.keepHashesPerGuid === undefined
              ? {}
              : { keepHashesPerGuid: options.quota.keepHashesPerGuid }),
            ...(options.quota?.maxTotalBytes === undefined
              ? {}
              : { maxTotalBytes: options.quota.maxTotalBytes }),
            warn,
          })
        } catch (error) {
          warn(`启动时清理旧结果缓存失败：${messageOf(error)}`)
          return { deleted: [], freedBytes: 0, keptBytes: 0, keptHashes: 0 }
        }
      })
    },
  }
}
