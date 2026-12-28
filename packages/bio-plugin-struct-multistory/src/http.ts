/**
 * 多高层的 **HTTP 路由**（ADR-0085 §4）：`/api/struct/multistory/*`。
 *
 * 由插件在装载时注册到 `ctx.bio.http`，卸载时自动移除；未安装多高层 Addon
 * 时路由不存在（不是"存在但 404"）。请求处理只做 HTTP 适配：读 query、调
 * 纯函数 / `storeyEditRequest`、写 JSON；写操作与 AI 工具共用同一条
 * `service.edit()` 单事务、一步撤销。
 *
 * 锁定态 422 `model-locked`、求解中 409、撤销记账由宿主在统一分发层处理
 * （插件拿不到宿主 `DocumentSession`，不在插件里另造一份锁/历史）。
 *
 * ```text
 * GET  /api/struct/multistory/storeys          → { ok:true, storeys:[…] }
 * POST /api/struct/multistory/storeys          → { ok:true, action, updated, created, groupIds, notes, storeys }
 * GET  /api/struct/multistory/metrics?caseName=&format=csv
 *                                              → { ok:true, stale, analysisBlocked, report, csv? }
 * ```
 */

import type { HttpRouteRequest, HttpRouteResponse, HttpRouteDescriptor } from '@building-in-one/bio-sdk'
import type { AnalysisModel, SolveResult } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import { storeyMetricsCsv, storeyMetricsReport } from './metrics.ts'
import { storeyEditRequest, storeyListRequest } from './service.ts'

const EMPTY_MODEL: AnalysisModel = { dofs: 6, nodes: [], elements: [] }
const EMPTY_RESULT: SolveResult = {
  cases: {},
  combinations: {},
  statuses: {},
  problems: {},
  provenance: {
    solverId: 'none',
    solverVersion: '0.0.0',
    inputHash: '',
    elementTypes: [],
    timestamp: '1970-01-01T00:00:00.000Z',
  },
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failure(status: number, issues: readonly { readonly code: string; readonly message: string; readonly field: string }[]): HttpRouteResponse {
  return { status, json: { ok: false, issues } }
}

function methodNotAllowed(allowed: string): HttpRouteResponse {
  return {
    status: 405,
    json: {
      ok: false,
      error: {
        code: 'method-not-allowed',
        message: `该接口只接受 ${allowed}。`,
        field: 'method',
      },
    },
  }
}

/** 读取当前服务；拿不到时给可操作错误（装配切换 / 无工作台）。 */
function resolveService(
  service: () => StructAnalysisService | undefined,
): { readonly ok: true; readonly service: StructAnalysisService } | { readonly ok: false; readonly response: HttpRouteResponse } {
  let resolved: StructAnalysisService | undefined
  try {
    resolved = service()
  } catch {
    resolved = undefined
  }
  if (resolved === undefined) {
    return {
      ok: false,
      response: {
        status: 503,
        json: {
          ok: false,
          error: {
            code: 'capability-missing',
            message:
              '当前 profile 没有结构工作台（bio-plugin-struct-workbench），无法处理多高层请求。',
            field: 'document',
          },
        },
      },
    }
  }
  return { ok: true, service: resolved }
}

/** 处理一条多高层 HTTP 请求（纯适配，无状态）。 */
export function handleMultistoryHttp(
  service: () => StructAnalysisService | undefined,
  req: HttpRouteRequest,
): HttpRouteResponse {
  const isStoreys = req.pathname === '/api/struct/multistory/storeys'
  const isMetrics = req.pathname === '/api/struct/multistory/metrics'
  if (!isStoreys && !isMetrics) {
    return {
      status: 404,
      json: {
        ok: false,
        error: {
          code: 'route-not-found',
          message:
            `接口不存在：${req.pathname}。` +
            '/api/struct/multistory 只提供 GET/POST /storeys 与 GET /metrics。',
        },
      },
    }
  }
  const resolved = resolveService(service)
  if (!resolved.ok) return resolved.response
  const analysis = resolved.service

  if (isStoreys) {
    if (req.method === 'GET') {
      const listed = storeyListRequest(analysis)
      if (!listed.ok) return failure(400, listed.issues)
      return {
        status: 200,
        json: { ok: true, storeys: listed.storeys, explicitGroups: listed.explicitGroups },
      }
    }
    if (req.method === 'POST') {
      const outcome = storeyEditRequest(analysis, req.body)
      if (!outcome.ok) return failure(400, outcome.issues)
      return { status: 200, json: outcome }
    }
    return methodNotAllowed('GET / POST')
  }

  if (req.method !== 'GET') return methodNotAllowed('GET')
  let doc: ReturnType<StructAnalysisService['document']>
  try {
    doc = analysis.document()
  } catch (error) {
    return failure(400, [
      {
        code: 'storey-no-document',
        message: `当前没有打开的结构文档：${errorText(error)}请先打开或新建一个结构项目。`,
        field: 'document',
      },
    ])
  }
  let model: AnalysisModel = EMPTY_MODEL
  try {
    model = analysis.derivedModel()?.model ?? EMPTY_MODEL
  } catch {
    model = EMPTY_MODEL
  }
  let result: SolveResult = EMPTY_RESULT
  try {
    result = analysis.result()?.result ?? EMPTY_RESULT
  } catch {
    result = EMPTY_RESULT
  }
  let report = storeyMetricsReport(doc, model, result)
  const caseName = req.search.get('caseName')?.trim()
  if (caseName !== undefined && caseName !== '') {
    report = {
      ...report,
      cases: report.cases.filter(
        (entry) => entry.name === caseName || entry.name.startsWith(`${caseName}（`),
      ),
    }
  }
  let stale = false
  let analysisBlocked = false
  try {
    stale = analysis.stale === true
  } catch {
    stale = false
  }
  try {
    analysisBlocked = analysis.analysisBlocked() === true
  } catch {
    analysisBlocked = false
  }
  const format = req.search.get('format')
  if (format === 'csv') {
    return {
      status: 200,
      json: {
        ok: true,
        stale,
        analysisBlocked,
        format: 'csv',
        csv: storeyMetricsCsv(report),
        report,
      },
    }
  }
  return {
    status: 200,
    json: {
      ok: true,
      stale,
      analysisBlocked,
      report,
      notes: report.notes,
    },
  }
}

/** 注册描述符：一个前缀覆盖 storeys / metrics。 */
export function createMultistoryHttpRoute(
  service: () => StructAnalysisService | undefined,
): HttpRouteDescriptor {
  return {
    prefixes: ['/api/struct/multistory'],
    invalidJsonError: {
      code: 'multistory-invalid-json',
      message: '请求体不是合法 JSON；需要 {"action":"set","assignments":[…]} 或 {"action":"propose"}。',
      field: 'body',
    },
    handle: (req) => handleMultistoryHttp(service, req),
  }
}
