/**
 * 工程量统计的只读 HTTP 路由（ADR-0105）。
 *
 * ```text
 * GET /api/struct/quantity-takeoff?view=summary|details|both
 *       &groupId=&format=json|csv
 * ```
 *
 * - JSON 缺省 `view=both`，返回 summary / totals / details / skipped / meta / facets；
 * - `format=csv` 返回 UTF-8 BOM 的 CSV 字节（`view=details` 为明细；否则按组汇总）；
 * - 可选 `sink=path&path=` 由宿主统一文件 I/O 层处理，路由本身不写盘。
 */
import type {
  HttpRouteDescriptor,
  HttpRouteRequest,
  HttpRouteResponse,
} from '@building-in-one/bio-sdk'
import type { MaterialTakeoffAnalysisPort } from '@building-in-one/bio-plugin-struct-material-takeoff'

import { quantityTakeoffCsv, quantityTakeoffCsvFileName } from './csv.ts'
import type { QuantityTakeoffCsvView } from './csv.ts'
import { readQuantityTakeoff } from './quantity.ts'
import type {
  QuantityTakeoffFilters,
  QuantityTakeoffIssue,
} from './quantity.ts'

export const QUANTITY_TAKEOFF_ENDPOINT = '/api/struct/quantity-takeoff'

export type QuantityTakeoffView = 'summary' | 'details' | 'both'
export type QuantityTakeoffFormat = 'json' | 'csv'

export interface QuantityTakeoffHttpOptions {
  readonly now?: () => string
}

function issue(code: string, message: string, field: string): QuantityTakeoffIssue {
  return { code, message, field }
}

function invalid(status: number, issues: readonly QuantityTakeoffIssue[]): HttpRouteResponse {
  const first = issues[0] ?? issue('quantity-takeoff-invalid', '请求参数无效。', 'request')
  return {
    status,
    json: {
      ok: false,
      issues,
      error: { code: first.code, message: first.message, field: first.field },
    },
  }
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

function parseView(
  raw: string | null,
): { readonly ok: true; readonly view: QuantityTakeoffView } | { readonly ok: false; readonly issue: QuantityTakeoffIssue } {
  if (raw === null || raw.trim() === '' || raw.trim() === 'both') return { ok: true, view: 'both' }
  const value = raw.trim()
  if (value === 'summary') return { ok: true, view: 'summary' }
  if (value === 'detail' || value === 'details') return { ok: true, view: 'details' }
  return {
    ok: false,
    issue: issue(
      'quantity-takeoff-filter-invalid',
      `view=${JSON.stringify(raw)} 非法；可用值：summary / details / both。`,
      'view',
    ),
  }
}

function parseFormat(
  raw: string | null,
): { readonly ok: true; readonly format: QuantityTakeoffFormat } | { readonly ok: false; readonly issue: QuantityTakeoffIssue } {
  if (raw === null || raw.trim() === '' || raw.trim() === 'json') return { ok: true, format: 'json' }
  const value = raw.trim()
  if (value === 'csv') return { ok: true, format: 'csv' }
  return {
    ok: false,
    issue: issue(
      'quantity-takeoff-filter-invalid',
      `format=${JSON.stringify(raw)} 非法；可用值：json / csv。`,
      'format',
    ),
  }
}

function parseFilters(
  search: URLSearchParams,
): { readonly ok: true; readonly filters: QuantityTakeoffFilters } | { readonly ok: false; readonly issues: readonly QuantityTakeoffIssue[] } {
  const rawGroupId = search.get('groupId')
  if (rawGroupId === null || rawGroupId.trim() === '' || rawGroupId.trim() === 'all') {
    return { ok: true, filters: {} }
  }
  const value = Number(rawGroupId)
  if (!Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      issues: [
        issue(
          'quantity-takeoff-filter-invalid',
          `groupId=${JSON.stringify(rawGroupId)} 必须是正整数（当前文档的编组 id），或省略 / all 表示全部。`,
          'groupId',
        ),
      ],
    }
  }
  return { ok: true, filters: { groupId: value } }
}

export function handleQuantityTakeoffHttp(
  analysis: MaterialTakeoffAnalysisPort | undefined,
  req: HttpRouteRequest,
  options: QuantityTakeoffHttpOptions = {},
): HttpRouteResponse {
  if (req.pathname !== QUANTITY_TAKEOFF_ENDPOINT) {
    return {
      status: 404,
      json: {
        ok: false,
        error: {
          code: 'route-not-found',
          message: `接口不存在：${req.pathname}；工程量统计只提供 GET ${QUANTITY_TAKEOFF_ENDPOINT}。`,
        },
      },
    }
  }
  if (req.method !== 'GET') return methodNotAllowed('GET')

  const viewParsed = parseView(req.search.get('view'))
  if (!viewParsed.ok) return invalid(400, [viewParsed.issue])
  const formatParsed = parseFormat(req.search.get('format'))
  if (!formatParsed.ok) return invalid(400, [formatParsed.issue])
  const filtersParsed = parseFilters(req.search)
  if (!filtersParsed.ok) return invalid(400, filtersParsed.issues)

  const generatedAt = options.now?.() ?? new Date().toISOString()
  const outcome = readQuantityTakeoff(analysis, filtersParsed.filters, { generatedAt })
  if (!outcome.ok) return invalid(outcome.status, outcome.issues)
  const result = outcome.result

  if (formatParsed.format === 'csv') {
    const csvView: QuantityTakeoffCsvView = viewParsed.view === 'details' ? 'details' : 'summary'
    const csv = quantityTakeoffCsv(result, csvView)
    return {
      status: 200,
      binary: new TextEncoder().encode(csv),
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${quantityTakeoffCsvFileName(csvView)}"`,
        'cache-control': 'no-store',
      },
    }
  }

  const body: Record<string, unknown> = {
    ok: true,
    format: 'json',
    view: viewParsed.view,
    totals: result.totals,
    skipped: result.skipped,
    meta: result.meta,
    facets: result.facets,
    total: { summary: result.summary.length, details: result.details.length },
  }
  if (viewParsed.view !== 'details') body['summary'] = result.summary
  if (viewParsed.view !== 'summary') body['details'] = result.details
  return { status: 200, json: body }
}

export function createQuantityTakeoffHttpRoute(
  analysis: () => MaterialTakeoffAnalysisPort | undefined,
  options: QuantityTakeoffHttpOptions = {},
): HttpRouteDescriptor {
  return {
    prefixes: [QUANTITY_TAKEOFF_ENDPOINT],
    invalidJsonError: {
      code: 'quantity-takeoff-invalid-json',
      message: '请求体不是合法 JSON；工程量统计接口只读且只接受 GET 查询参数。',
      field: 'body',
    },
    handle: (req) => handleQuantityTakeoffHttp(analysis(), req, options),
  }
}
