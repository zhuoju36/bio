/**
 * `struct.run` 经 AI 工具网关调用时的**求解后端接入**（B-12① / 审计修订）。
 *
 * 为什么不能在网关里直接执行 `struct.run` 的工具体：那个工具调用的是主线程
 * `ctx.structAnalysis.run()`，绕过了 `/api/solve` 用的 worker / sidecar 求解后端、
 * 并发 409、取消与结果落盘。开关打开后把这条路留在主线程，等于给 AI 开了一条
 * 与用户求解不一致的旁路（主线程阻塞、无法取消、重启后结果丢失）。
 *
 * 本模块把工具调用接到**同一条求解管线**：
 *
 *   prepare（严格打开 / 校验工况引用） → 启动后端 → 等结果 → adoptRun 合并 →
 *   落盘 → 返回本批次结果给工具层生成摘要
 *
 * 并发守卫与取消挂在 HTTP 层（与 `/api/solve` 相同的 `respondSolveInProgress` /
 * `response.on('close')`）。`solverId` 是旧工具参数，但后端协议没有这个入口：
 * 这里显式拒绝（不静默换成自动选择），避免"指定了求解器却悄悄换了另一个"。
 */

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { PreparedSolveRequest } from './solve.ts'
import type { SolveBackendJob } from './solve-backend.ts'

/** 接入后端所需的依赖（由 HTTP 层注入，测试可替换）。 */
export interface SolveToolBackendDeps {
  readonly service: StructAnalysisService
  /** 把当前文档交给求解请求准备链（与 `/api/solve` 共用 prepareSolveRequest）。 */
  readonly prepare: (
    document: ProjectDocumentV8,
    caseName: string | undefined,
  ) => PreparedSolveRequest
  /** 启动正式求解后端（worker / sidecar）。 */
  readonly start: (prepared: PreparedSolveRequest) => SolveBackendJob
  /** 结果落盘（与 `/api/solve` 同一个持久化门面）。 */
  readonly persist: (run: AnalysisRun) => Promise<unknown>
  /** 启动后回调（HTTP 层据此挂"客户端断开 → 取消后台求解"）。 */
  readonly onJob?: (job: SolveBackendJob) => void
  /** 拿到 run 后回调（HTTP 层据此更新最近一次求解口径 / 缓存兼容性）。 */
  readonly onRun?: (run: AnalysisRun) => void
}

/** 一次工具求解的结果：成功带本批次 run 与合并后的缓存结果；失败带可读原因。 */
export type SolveToolBackendResult =
  | { readonly ok: true; readonly run: AnalysisRun; readonly adopted: AnalysisRun }
  | { readonly ok: false; readonly message: string }

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '未知错误'
  }
}

/**
 * 走正式求解后端执行一次 `struct.run` 工具请求。
 *
 * 返回的 `run` 只含本批次（与 workbench.run 的返回契约一致）；`adopted` 是
 * `adoptRun` 合并同一 inputHash 旧工况后的结果，已落盘。组合按需派生，不写入
 * `adopted` 的主结果槽。
 */
export async function runSolveToolViaBackend(
  deps: SolveToolBackendDeps,
  args: Readonly<Record<string, unknown>>,
): Promise<SolveToolBackendResult> {
  const solverId = args['solverId']
  if (solverId !== undefined && typeof solverId !== 'string') {
    return { ok: false, message: 'struct.run: 参数 solverId 必须是字符串或省略。' }
  }
  if (typeof solverId === 'string' && solverId !== '') {
    return {
      ok: false,
      message:
        '经工具网关的 struct.run 走标准求解后端（worker/sidecar），不支持 solverId 对拍覆盖：' +
        '请省略 solverId 让编排层自动选择；需要指定求解器时由用户走工作台 / 求解端点。' +
        '（不会静默换成自动选择的另一个求解器。）',
    }
  }
  const rawCaseName = args['caseName']
  if (rawCaseName !== undefined && typeof rawCaseName !== 'string') {
    return { ok: false, message: 'struct.run: 参数 caseName 必须是字符串或省略。' }
  }
  const caseName = typeof rawCaseName === 'string' && rawCaseName !== '' ? rawCaseName : undefined

  let prepared: PreparedSolveRequest
  try {
    const document = deps.service.document()
    prepared = deps.prepare(document, caseName)
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }

  let job: SolveBackendJob
  try {
    job = deps.start(prepared)
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
  deps.onJob?.(job)

  try {
    const run = await job.promise
    deps.onRun?.(run)
    const adopted = deps.service.adoptRun(run)
    await deps.persist(adopted)
    return { ok: true, run, adopted }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

/**
 * 给 `struct.run` 工具体一个**只读视图**：`run()` 直接返回已由后端算出的结果，
 * 其余只读查询（`stale` 等）仍委托给真实工作台。
 *
 * 这样工具层生成摘要（cases / 模态 / 反应谱 / envelopes …）用的是同一份后端
 * 结果，而不是再在主线程重算一遍——既避免双算，也保证摘要与落盘结果同源。
 * 工具体还读 `resultWithCombinations()`：求解只产工况，摘要前按需合成组合；
 * 真实工作台提供该能力时用它，旧服务 / 测试替身退回预计算 run。视图只声明
 * 这几项只读能力是刻意的，避免工具层把别的写入口误用到这个替身上。
 */
export function solveToolAnalysisView(
  service: StructAnalysisService,
  run: AnalysisRun,
): StructAnalysisService {
  // 断言说明：只给工具体真正读的两项；若未来工具体多读字段，类型检查/运行时
  // 会暴露（这里不是假装实现了完整服务面）。
  return {
    run: async () => run,
    runSummary: () => service.runSummary?.(),
    resultWithCombinations: () => service.resultWithCombinations?.() ?? run,
    get stale() {
      return service.stale
    },
  } as unknown as StructAnalysisService
}
