/**
 * `POST /api/struct/case-results` 的**响应构造**：删除单条工况的结果。
 *
 * ## 为什么单独一个端点
 *
 * 工况结果不是文档内容，不能走 `edit()`（那会进撤销栈、发 document-changed，
 * 而"删结果"不是一次文档编辑）。它改的是工作台缓存里的 `AnalysisRun`：删掉
 * 指定工况的结果项，并按依赖图**级联**失效下游（ADR-0024 §2 规则 4）。
 * 级联只能由服务端做——依赖图从派生 IR 推导，浏览器拿不到。
 *
 * ## 为什么必须有这个端点
 *
 * ADR-0024 §2 的状态机里，"删结果"是一个用户动作（SAP 的 Delete Results）：
 * 用户想验证"改了前置之后下游重算"就必须能先把下游结果清掉。没有它，界面只能
 * 整份重算，失去"逐条验证依赖"的能力。
 *
 * ## 与 HTTP 的分工
 *
 * 本文件不碰 `IncomingMessage`：只把请求体翻成服务调用、把异常折成可操作的
 * `{ code, message, field }`。HTTP 层负责状态码（200 / 400 / 503）与 JSON。
 */

import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

/** 一条错误（与荷载编辑端点同形，客户端可以共用一套显示逻辑）。 */
export interface CaseResultError {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 删除结果的成功返回。 */
export interface CaseResultsRemoved {
  readonly ok: true
  readonly action: 'remove'
  /** 实际请求删除的工况名（去重后）。 */
  readonly caseNames: readonly string[]
  /** 删除后的状态表（界面可立刻重画徽标，不必等快照重读）。 */
  readonly statuses: Readonly<Record<string, string>>
}

/** 删除结果的失败返回。 */
export interface CaseResultsFailure {
  readonly ok: false
  readonly error: CaseResultError
}

function fail(code: string, message: string, field: string): CaseResultsFailure {
  return { ok: false, error: { code, message, field } }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 解析成功的返回值（与失败共用 `ok` 判别）。 */
export interface ParsedCaseResults {
  readonly ok: true
  readonly caseNames: readonly string[]
}

/**
 * 只解析请求体，不调用服务。
 *
 * P150 起接线要先删/重写持久化文件、成功后再删内存结果，所以"解析"与"执行"
 * 必须能分开；HTTP 层拿解析结果去走带事务顺序的接线，而
 * {@link caseResultsRequest} 仍是"解析 + 直接调用服务"的旧入口（单测与不需要
 * 持久化的调用方继续用）。
 *
 * 两种写法都接受：
 * ```json
 * { "action": "remove", "caseName": "恒载" }
 * { "action": "remove", "caseNames": ["恒载", "风载"] }
 * ```
 * 批量形式是为"删整条链的结果"准备的；单条形式是右键菜单的最小请求。
 */
export function parseCaseResultsRequest(payload: unknown): ParsedCaseResults | CaseResultsFailure {
  if (!isRecord(payload)) return fail('request-invalid', '请求体必须是 JSON 对象。', 'body')
  const action = payload['action']
  if (action !== 'remove') {
    return fail(
      'action-invalid',
      `action=${JSON.stringify(action)} 不受支持；当前只支持 remove（删除工况结果）。`,
      'action',
    )
  }
  const names: string[] = []
  const single = payload['caseName']
  if (typeof single === 'string' && single.trim() !== '') names.push(single.trim())
  const many = payload['caseNames']
  if (many !== undefined) {
    if (!Array.isArray(many)) {
      return fail('invalid-case-names', 'caseNames 必须是工况名数组。', 'caseNames')
    }
    for (const [index, raw] of many.entries()) {
      if (typeof raw !== 'string' || raw.trim() === '') {
        return fail(
          'invalid-case-names',
          `caseNames[${index}] 必须是非空工况名（实际 ${JSON.stringify(raw)}）。`,
          `caseNames[${index}]`,
        )
      }
      names.push(raw.trim())
    }
  }
  if (names.length === 0) {
    return fail(
      'case-name-missing',
      '缺少 caseName / caseNames：删除结果必须指明是哪条工况。',
      'caseName',
    )
  }
  return { ok: true, caseNames: names }
}

/**
 * 把服务异常翻成可操作错误（HTTP 层与带持久化的接线共用这一份分类）。
 *
 * 分类只做**可操作性**区分：没有结果 / 已过期 / 没算过 / 其它。字段定位里
 * `result-stale` 指向 `result`（是结果过期，不是工况名写错）。
 */
export function caseResultsFailureOf(error: unknown): CaseResultsFailure {
  const message = messageOf(error)
  const code = message.includes('没有结果可删除')
    ? 'case-result-missing'
    : message.includes('已过期')
      ? 'result-stale'
      : message.includes('还没有成功求解')
        ? 'no-result'
        : 'case-result-invalid'
  return fail(code, message, code === 'result-stale' ? 'result' : 'caseName')
}

/** 删除成功响应：把服务返回的状态表带回去（界面立刻重画徽标）。 */
export function caseResultsSuccess(
  caseNames: readonly string[],
  run: Pick<AnalysisRun, 'result'>,
): CaseResultsRemoved {
  return {
    ok: true,
    action: 'remove',
    caseNames,
    statuses: Object.fromEntries(
      Object.entries(run.result.statuses ?? {}).map(([name, status]) => [name, String(status)]),
    ),
  }
}

/**
 * 解析请求体并**直接**调用服务（P150 之前的入口）。
 *
 * 不带持久化事务：需要"先删/重写结果文件、成功后再删内存"的接线请用
 * `result-persistence.ts` 的 `deleteCaseResults`（它复用同一份解析与错误分类）。
 */
export function caseResultsRequest(
  service: Pick<StructAnalysisService, 'deleteCaseResults'>,
  payload: unknown,
): CaseResultsRemoved | CaseResultsFailure {
  const parsed = parseCaseResultsRequest(payload)
  if (!parsed.ok) return parsed
  try {
    return caseResultsSuccess(parsed.caseNames, service.deleteCaseResults(parsed.caseNames))
  } catch (error) {
    return caseResultsFailureOf(error)
  }
}
